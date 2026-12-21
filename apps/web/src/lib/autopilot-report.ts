/**
 * Report settled Implement-it work back to CrawlSEO.
 *
 * CrawlSEO is the backend that owns the opportunity; the platform only did the work on the
 * site. When an Implement-it turn settles as `verified` or `corrected` the work is delivered
 * to CrawlSEO; when it settles as `implemented` (the second look could not be made) it is
 * reported in progress, so CrawlSEO knows the change landed but is not confirmed. An
 * `unresolved` turn reports nothing: the change is not done.
 *
 * The report carries only what the platform did — its own identity, whether the change was
 * content on its own site or an external connector change, the page, the turn's own summary
 * and an idempotency key per idea_run. It contains no SEO reasoning or status decisions.
 */
import { reportOpportunityWork, type ReportedWork } from "./crawlseo";
import type { D1Database } from "./d1";
import { first } from "./db";
import type { SiteRow } from "./sites";
import { readBindings } from "./views";

/** How the platform identifies itself to CrawlSEO's execution intake. */
export const PLATFORM_EXECUTOR_ID = "weareheadless";

export type ReportedState = "implemented" | "verified" | "corrected" | "unresolved";

export type ReportOutcome =
  | { reported: true; result: ReportedWork }
  | { reported: false; reason: "not-reportable" | "not-connected" | "missing-run" | "failed"; detail?: string };

/** Which CrawlSEO status a settled turn reports. Unresolved is not a delivery. */
export function deliveryStatusFor(state: ReportedState): "delivered" | "in_progress" | null {
  if (state === "verified" || state === "corrected") return "delivered";
  if (state === "implemented") return "in_progress";
  return null;
}

/**
 * What kind of change the platform made: content in the site we host, or external through a
 * connector whose system is the site's own. A change with no page locator is external, because
 * CrawlSEO will not accept a content delivery it cannot point at.
 */
export function workKindFor(
  site: Pick<SiteRow, "provider">,
  deployedUrl: string | null,
): "content" | "external" {
  if (!deployedUrl) return "external";
  return site.provider === "wix" ? "external" : "content";
}

function withScheme(value: string): string {
  return /^https?:\/\//i.test(value) ? value : `https://${value}`;
}

/** The page the change is about, absolute when it can be read, else null. */
export function deployedUrlFor(
  pageUrl: string | null | undefined,
  site: Pick<SiteRow, "domain" | "url">,
): string | null {
  const base = site.domain ? withScheme(site.domain) : site.url;
  const raw = pageUrl?.trim();
  if (raw) {
    try {
      // An absolute page URL is already the page; a path is resolved against this site.
      const resolved = /^https?:\/\//i.test(raw) ? new URL(raw) : new URL(raw.startsWith("/") ? raw : `/${raw}`, base);
      if (resolved.protocol === "https:" || resolved.protocol === "http:") return resolved.toString();
    } catch {
      /* fall through to the site's own address */
    }
  }
  if (!base) return null;
  try {
    const root = new URL(withScheme(base));
    if (root.protocol === "https:" || root.protocol === "http:") return root.toString();
  } catch {
    /* not a URL we can report as a locator */
  }
  return null;
}

async function opportunityOfRun(database: D1Database, runId: string): Promise<{ opportunity_id: string; title: string } | null> {
  return first<{ opportunity_id: string; title: string }>(
    database.prepare("SELECT opportunity_id, title FROM idea_runs WHERE id = ?1").bind(runId),
  );
}

export async function reportSettledWork(input: {
  database: D1Database;
  customerId: string;
  runId: string;
  site: Pick<SiteRow, "id" | "provider" | "domain" | "url">;
  state: ReportedState;
  reason: string | null;
  instruction: string;
  title?: string | null;
  pageUrl?: string | null;
}): Promise<ReportOutcome> {
  const status = deliveryStatusFor(input.state);
  if (!status) return { reported: false, reason: "not-reportable" };

  try {
    const bindings = await readBindings(input.database, input.customerId);
    const projectId = bindings.find((binding) => binding.system === "crawlseo_project")?.value;
    const siteId = bindings.find((binding) => binding.system === "crawlseo_site")?.value;
    if (!projectId) return { reported: false, reason: "not-connected" };

    const run = await opportunityOfRun(input.database, input.runId);
    if (!run) return { reported: false, reason: "missing-run" };

    const deployedUrl = deployedUrlFor(input.pageUrl, input.site);
    const workKind = workKindFor(input.site, deployedUrl);
    const note = (input.reason?.trim() || input.instruction.trim() || input.title?.trim() || input.state).slice(0, 2000);

    const result = await reportOpportunityWork(projectId, run.opportunity_id, {
      ...(siteId ? { siteId } : {}),
      executorId: PLATFORM_EXECUTOR_ID,
      workKind,
      status,
      note,
      ...(deployedUrl ? { deployedUrl } : {}),
      // One settled idea_run reports at most one execution, however often this is retried.
      idempotencyKey: `weareheadless:idea_run:${input.runId}`,
    });
    return { reported: true, result };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error("[autopilot] could not report the settled work to CrawlSEO", detail);
    return { reported: false, reason: "failed", detail };
  }
}
