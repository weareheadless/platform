import { cached } from "./cache";
import { CrawlSeoHttpError, CrawlSeoNotConfigured, crawlseoGet, crawlseoPost } from "./crawlseo";

/**
 * Research findings, as CrawlSEO holds them, read for the owner's feed and market research.
 *
 * A research finding is a measured observation about the business's market — a theme people
 * raise, a concern, an objection, a gap — behind detectors O13 (user pain point) and O14
 * (offer positioning gap). CrawlSEO stores it on a `research_finding` row; the shape below is
 * the projection the app reads.
 *
 * What it reads (CrawlSEO):
 *
 *   GET  /api/internal/platform/sites/:siteId/research/findings?limit=50&cursor=<cursor>&type=<TYPE>
 *   GET  /api/internal/platform/sites/:siteId/research/findings?market=1&id=<findingId>
 *   200  { "total": number, "items": ResearchFinding[], "nextCursor": string | null }
 *
 * The market view also includes news items (`type: "NEWS"`) and may carry a market run's
 * implication, lens, completion time, linked opportunity, site verification and dated sources.
 *
 * The rating is the app's own record (`research_ratings`, lib/ratings.ts) and is forwarded to
 * CrawlSEO best effort. The engine has no rating store yet; a failed forward changes nothing the
 * owner decided, and the next rating tries again.
 *
 * A 404 (no endpoint, or a site with no mapping) is an honest empty list. Any other failure is
 * the engine being away, which `failed` says instead of pretending research is not configured.
 */

/** How long a page of findings may be reused when the engine is slow to answer. */
const STALE_RESEARCH = 6 * 60 * 60;

export type ResearchSource = {
  provider: string | null;
  url: string;
  title: string | null;
  excerpt: string | null;
  publishedAt?: string | null;
};

export type ResearchVerification = {
  status: string | null;
  reason: string | null;
};

export type ResearchFinding = {
  id: string;
  runId: string | null;
  type: string;
  /** What the finding is about, in the owner's words ("Delivery times in Riviera Maya"). */
  theme: string;
  /** The search phrase the finding wants validated, when it names one. */
  primaryQuery: string | null;
  summary: string;
  confidence: number | null;
  sentiment: string | null;
  urgency: string | null;
  suggestedActionKind: string | null;
  sources: ResearchSource[];
  createdAt: string | null;
  /** Why this finding matters to the business, when the engine wrote one. */
  implication?: string | null;
  /** The research lens that produced it (voice, offer, competitor, risk, ...). */
  lens?: string | null;
  /** When the research run completed, when the record carries it. */
  runCompletedAt?: string | null;
  /** The board opportunity this finding was linked to. */
  opportunityId?: string | null;
  /** The engine's check of the finding against the live site, when one was made. */
  verification?: ResearchVerification | null;
};

export type ResearchList = {
  total: number;
  items: ResearchFinding[];
  nextCursor: string | null;
  /** The endpoint is not built or not mapped: there is nothing to show and nothing is wrong. */
  notConfigured: boolean;
  /** The engine was asked and did not answer: an empty list is not "nothing found". */
  failed: boolean;
};

export const RESEARCH_TYPE_LABEL: Record<string, string> = {
  THEME: "A theme people raise",
  QUESTION: "A question people ask",
  CONCERN: "A concern",
  OBJECTION: "An objection",
  TREND: "A trend",
  MISCONCEPTION: "Something people get wrong",
  CONTENT_GAP: "Something missing from your pages",
  POSITIONING_GAP: "A gap in how you present yourself",
  COMPETITOR_GAP: "Something a competitor does that you don't",
  NEWS: "News",
};

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asNumber(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** Only absolute HTTP(S) links are safe to present to the owner as a source. */
export function isSafeHttpUrl(value: unknown): value is string {
  const raw = asString(value);
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function safeHttpUrl(value: unknown): string | null {
  const raw = asString(value);
  return raw && isSafeHttpUrl(raw) ? raw : null;
}

function parseSource(entry: unknown): ResearchSource | null {
  const source = asObject(entry);
  if (!source) return null;
  const url = safeHttpUrl(source.url);
  if (!url) return null;
  return {
    provider: asString(source.provider),
    url,
    title: asString(source.title),
    excerpt: asString(source.excerpt),
    publishedAt: asString(source.publishedAt),
  };
}

function parseVerification(raw: unknown): ResearchVerification | null {
  const verification = asObject(raw);
  if (!verification) return null;
  const status = asString(verification.status);
  const reason = asString(verification.reason);
  return status || reason ? { status, reason } : null;
}

/** The adapter is tolerant: a field the engine omits is null here, never guessed. */
export function parseFinding(raw: unknown): ResearchFinding | null {
  const row = asObject(raw);
  if (!row) return null;
  const id = asString(row.id);
  const rawType = asString(row.type);
  const type = rawType ?? "THEME";
  // News items may name their headline and body with news fields; only fall back for NEWS.
  const theme = asString(row.theme) ?? (type === "NEWS" ? asString(row.title) : null);
  const summary = asString(row.summary)
    ?? (type === "NEWS" ? asString(row.takeaway) ?? asString(row.excerpt) ?? theme : null);
  if (!id || !theme || !summary) return null;

  let sources = Array.isArray(row.sources)
    ? row.sources.map(parseSource).filter((entry): entry is ResearchSource => Boolean(entry))
    : [];
  if (!sources.length && type === "NEWS") {
    const url = safeHttpUrl(row.url);
    if (url) {
      sources = [{
        provider: asString(row.publisher) ?? asString(row.provider),
        url,
        title: asString(row.title) ?? theme,
        excerpt: asString(row.excerpt) ?? asString(row.takeaway),
        publishedAt: asString(row.publishedAt),
      }];
    }
  }

  const assessment = asObject(row.assessment);
  const assessmentOpportunity = asObject(assessment?.opportunity);
  const opportunity = asObject(row.opportunity);
  const run = asObject(row.run);

  return {
    id,
    runId: asString(row.runId),
    type,
    theme,
    primaryQuery: asString(row.primaryQuery),
    summary,
    confidence: row.confidence == null || !String(row.confidence).trim() || !Number.isFinite(Number(row.confidence))
      ? null : Math.max(0, Math.min(100, Math.round(asNumber(row.confidence)))),
    sentiment: asString(row.sentiment),
    urgency: asString(row.urgency),
    suggestedActionKind: asString(row.suggestedActionKind),
    sources,
    createdAt: asString(row.createdAt),
    implication: asString(row.implication),
    lens: asString(row.lens),
    runCompletedAt: asString(row.runCompletedAt) ?? asString(run?.completedAt),
    opportunityId: asString(row.opportunityId) ?? asString(opportunity?.id) ?? asString(assessmentOpportunity?.id),
    verification: parseVerification(row.verification),
  };
}

export type ResearchFindingsFilter = {
  limit?: number;
  cursor?: string;
  type?: string;
  /** Read the market research window, including news items, from CrawlSEO. */
  market?: boolean;
  /** Read one exact item by id (finds news beyond the first page, too). */
  id?: string;
};

/**
 * The site's findings, newest first, with the engine's own total and cursor. A site with no
 * research (or an engine that does not serve this endpoint yet) is an empty list, not an error
 * the owner has to read: `notConfigured` says which, so the empty state can be honest.
 */
export async function listResearchFindings(
  siteId: string,
  filter: ResearchFindingsFilter = {},
): Promise<ResearchList> {
  const query = new URLSearchParams();
  query.set("limit", String(filter.limit ?? 30));
  if (filter.cursor) query.set("cursor", filter.cursor);
  if (filter.type) query.set("type", filter.type);
  if (filter.market) query.set("market", "1");
  if (filter.id) query.set("id", filter.id);
  const empty = { total: 0, items: [] as ResearchFinding[], nextCursor: null };
  try {
    const path = `/api/internal/platform/sites/${encodeURIComponent(siteId)}/research/findings?${query.toString()}`;
    /* A research run lands weekly, so the same findings are read on every page view for days.
       Reuse them like the board (a minute fresh, six hours at worst), so the engine's half second
       is not added to every Today. */
    const load = () => crawlseoGet<{ total?: number; items?: unknown[]; nextCursor?: string | null }>(path);
    // A decision must never use a stale copy of a removed or disputed finding.
    const body = filter.id ? await load() : await cached(`crawlseo:${path}`, 60, load, STALE_RESEARCH);
    const items = (body.items ?? []).map(parseFinding).filter((entry): entry is ResearchFinding => Boolean(entry));
    return { total: body.total ?? items.length, items, nextCursor: body.nextCursor ?? null, notConfigured: false, failed: false };
  } catch (error) {
    /* A 404 means the endpoint is not built or this site is not mapped: an empty state that is
       true. Anything else — a 500, a timeout — is the engine failing to answer, and saying
       "not connected" there would hide an outage behind a configuration statement. */
    const missing = error instanceof CrawlSeoNotConfigured || (error instanceof CrawlSeoHttpError && error.status === 404);
    return { ...empty, notConfigured: missing, failed: !missing };
  }
}

/** Tell CrawlSEO what the owner decided. Best effort: the local rating is the record. */
export async function forwardRating(
  siteId: string,
  findingId: string,
  rating: "relevant" | "ignored",
  reason: string | null,
): Promise<boolean> {
  try {
    await crawlseoPost(
      `/api/internal/platform/sites/${encodeURIComponent(siteId)}/research/findings/${encodeURIComponent(findingId)}/rating`,
      { rating, reason },
    );
    return true;
  } catch {
    return false;
  }
}
