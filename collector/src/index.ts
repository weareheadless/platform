import type { RunDraft, RunInput } from "@platform/contracts/ingest";
import { pathToFileURL } from "node:url";

import { loadConfig, sinceDate } from "./config";
import { collectAll, type Source } from "./index.helpers";
import { articleReportSource } from "./sources/article-report";
import { ciceroPublicationsSource } from "./sources/cicero";
import { crawlseoJobsSource } from "./sources/crawlseo-jobs";
import { editorialSource } from "./sources/editorial";
import { newsletterSource } from "./sources/newsletter";
import { socialJournalSource } from "./sources/social-journal";
import type { ContentItemDraft } from "@platform/contracts/content";
import { readCiceroContent } from "./content/cicero";
import { readEditorialContent } from "./content/editorial";
import { readNewsletterContent } from "./content/newsletter";
import { pullNewsletterActions } from "./newsletter-actions";

const LIVE_WORKER = 4;
const BATCH_SIZE = 300;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function postBatch(
  url: string,
  token: string,
  body: { source: string; runs?: RunDraft[]; items?: ContentItemDraft[] },
  label: string,
): Promise<void> {
  const response = await fetch(url, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`${label} returned ${response.status}: ${text.slice(0, 400)}`);
  }
  const result = (await response.json()) as { upserted: number; unmapped: number };
  console.log(`  ${label}: sent ${result.upserted}, unmapped ${result.unmapped}`);
}

export async function post(ingestUrl: string, token: string, source: string, runs: RunDraft[]): Promise<void> {
  let firstError: Error | null = null;
  for (let index = 0; index < runs.length; index += BATCH_SIZE) {
    const batch = runs.slice(index, index + BATCH_SIZE);
    try {
      await postBatch(ingestUrl, token, { source, runs: batch }, source);
    } catch (error) {
      const message = errorMessage(error);
      console.error(`  ${source}: batch ${index / BATCH_SIZE + 1} FAILED: ${message}`);
      firstError ??= new Error(message);
    }
  }
  if (firstError) throw firstError;
}

/** A HEAD without redirects: a fact about the URL, not a verdict on the run. */
async function checkArtifact(artifact: RunInput["artifacts"][number]): Promise<void> {
  if (!artifact.url) return;
  try {
    const response = await fetch(artifact.url, {
      method: "HEAD",
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
      headers: { "user-agent": "headless-collector" },
    });
    artifact.liveStatus = response.status;
    artifact.liveLocation = response.headers.get("location");
    artifact.checkedAt = new Date().toISOString();
  } catch {
    // An unreachable URL gets no status: unknown is the honest answer, and the previous
    // check is kept on the ledger because the ingest never overwrites a value with null.
  }
}

/** Check every URL artifact of the last `liveCheckDays`, a few at a time. */
async function checkLive(runs: RunDraft[], since: Date): Promise<void> {
  const candidates = runs.filter(
    (run) => (run.artifacts ?? []).some((artifact) => artifact.url) && (!run.startedAt || Date.parse(run.startedAt) >= since.getTime()),
  );
  for (let index = 0; index < candidates.length; index += LIVE_WORKER) {
    const slice = candidates.slice(index, index + LIVE_WORKER);
    await Promise.all(slice.flatMap((run) => (run.artifacts ?? []).filter((artifact) => artifact.url).map(checkArtifact)));
  }
}

export async function postItems(ingestUrl: string, token: string, source: string, items: ContentItemDraft[]): Promise<void> {
  const url = ingestUrl.replace(/\/runs$/, "/items");
  let firstError: Error | null = null;
  for (let index = 0; index < items.length; index += BATCH_SIZE) {
    const batch = items.slice(index, index + BATCH_SIZE);
    try {
      await postBatch(url, token, { source, items: batch }, `items ${source}`);
    } catch (error) {
      const message = errorMessage(error);
      console.error(`  items ${source}: batch ${index / BATCH_SIZE + 1} FAILED: ${message}`);
      firstError ??= new Error(message);
    }
  }
  if (firstError) throw firstError;
}

/** Facebook answers every anonymous HEAD with a login redirect, which says nothing about the post. */
const UNCHECKABLE = /(^|\.)facebook\.com$/;

async function checkItemLink(item: ContentItemDraft): Promise<void> {
  if (!item.linkUrl || item.state !== "published") return;
  try {
    if (UNCHECKABLE.test(new URL(item.linkUrl).hostname)) return;
    const response = await fetch(item.linkUrl, {
      method: "HEAD",
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
      headers: { "user-agent": "headless-collector" },
    });
    item.linkStatus = response.status;
    item.linkLocation = response.headers.get("location");
  } catch {
    // Unreachable: no status, and the ledger keeps the previous one.
  }
}

async function collectContent(config: ReturnType<typeof loadConfig>): Promise<void> {
  const since = new Date(Date.now() - config.contentDays * 86_400_000);
  const groups: { source: string; read: () => Promise<ContentItemDraft[]> }[] = [
    { source: "cicero", read: () => readCiceroContent(config.ciceroBrandsDir, config.ciceroMediaBase, since) },
    ...config.editorialDbs.map((entry) => ({ source: entry.source, read: async () => readEditorialContent(entry.path, since) })),
    {
      source: "mcp:newsletter",
      read: () => readNewsletterContent(config.newsletterDbPath, config.newsletterHubspotPortal, config.newsletterHubspotEnv, since),
    },
  ];
  for (const group of groups) {
    let items: ContentItemDraft[];
    try {
      items = await group.read();
    } catch (error) {
      console.error(`  items ${group.source}: FAILED: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    try {
      for (let index = 0; index < items.length; index += LIVE_WORKER) {
        await Promise.all(items.slice(index, index + LIVE_WORKER).map(checkItemLink));
      }
      if (items.length) await postItems(config.ingestUrl, config.ingestToken, group.source, items);
    } catch (error) {
      console.error(`  items ${group.source}: FAILED: ${errorMessage(error)}`);
    }
  }
}

export async function postGroups(
  ingestUrl: string,
  token: string,
  groups: { source: string; runs: RunDraft[] }[],
): Promise<void> {
  for (const group of groups) {
    if (group.runs.length === 0) continue;
    try {
      await post(ingestUrl, token, group.source, group.runs);
    } catch (error) {
      // A failed source post must not stop the sources that follow, including the article
      // report and the content items. Its own failed run is still posted when it can be.
      console.error(`  ${group.source}: POST FAILED: ${errorMessage(error)}`);
    }
  }
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  const config = loadConfig(argv);
  const since = sinceDate(config);

  const sources: Source[] = [
    crawlseoJobsSource(config.crawlseoUrl, config.crawlseoToken),
    socialJournalSource(config.socialUnit),
    ciceroPublicationsSource(config.ciceroBrandsDir),
    ...config.editorialDbs.map((entry) => editorialSource(entry.source, entry.path)),
    articleReportSource(config.articleReportPath, config.articleReportCustomerKey),
    newsletterSource(config.newsletterDbPath, config.newsletterHubspotPortal),
  ];

  const groups = await collectAll(sources, since);
  const total = groups.reduce((sum, group) => sum + group.runs.length, 0);
  console.log(`collector: ${total} runs from ${sources.length} sources since ${since.toISOString()}`);
  for (const group of groups) {
    console.log(`  ${group.source}: ${group.runs.length}${group.error ? ` — FAILED: ${group.error}` : ""}`);
  }

  if (config.liveCheckDays > 0) {
    const liveSince = new Date(Date.now() - config.liveCheckDays * 86_400_000);
    await checkLive(
      groups.flatMap((group) => group.runs),
      liveSince,
    );
  }

  await postGroups(config.ingestUrl, config.ingestToken, groups);

  // The owner's newsletter picks are applied on this pull, before the content readback, with the
  // composer's own HubSpot token. Nothing here publishes or sends an email.
  await pullNewsletterActions(config);

  await collectContent(config);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
