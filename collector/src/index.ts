import type { RunDraft, RunInput } from "@platform/contracts/ingest";

import { loadConfig, sinceDate } from "./config";
import { collectAll, type Source } from "./index.helpers";
import { articleReportSource } from "./sources/article-report";
import { ciceroPublicationsSource } from "./sources/cicero";
import { crawlseoJobsSource } from "./sources/crawlseo-jobs";
import { editorialSource } from "./sources/editorial";
import { newsletterSource } from "./sources/newsletter";
import { socialJournalSource } from "./sources/social-journal";

const LIVE_WORKER = 4;

async function post(ingestUrl: string, token: string, source: string, runs: RunDraft[]): Promise<void> {
  const response = await fetch(ingestUrl, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ source, runs }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`ingest ${source} returned ${response.status}: ${body.slice(0, 400)}`);
  }
  const result = (await response.json()) as { upserted: number; unmapped: number };
  console.log(`  ${source}: sent ${result.upserted}, unmapped ${result.unmapped}`);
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

export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  const config = loadConfig(argv);
  const since = sinceDate(config);

  const sources: Source[] = [
    crawlseoJobsSource(config.crawlseoUrl, config.platformInternalToken),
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

  for (const group of groups) {
    if (group.runs.length === 0) continue;
    await post(config.ingestUrl, config.ingestToken, group.source, group.runs);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
