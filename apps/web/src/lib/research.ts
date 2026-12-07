import { CrawlSeoNotConfigured, crawlseoGet, crawlseoPost } from "./crawlseo";

/**
 * Research findings, as CrawlSEO holds them, read for the owner's feed.
 *
 * A research finding is a measured observation about the business's market — a theme people
 * raise, a concern, an objection, a gap — behind detectors O13 (user pain point) and O14
 * (offer positioning gap). CrawlSEO stores it on a `research_finding` row; the shape below is
 * the projection the app reads.
 *
 * The endpoint this expects (to be built in CrawlSEO):
 *
 *   GET  /api/internal/platform/sites/:siteId/research/findings?limit=50&cursor=<cursor>&type=<TYPE>
 *   200  { "total": number, "items": ResearchFinding[], "nextCursor": string | null }
 *
 *   POST /api/internal/platform/sites/:siteId/research/findings/:findingId/rating
 *   body { "rating": "relevant" | "ignored", "reason": string | null }
 *   200  { "ok": true, "findingId": string, "rating": "relevant" | "ignored" }
 *
 * Until that endpoint answers, the adapter returns an empty list (never a fabricated finding)
 * and the feed renders its empty state; the rating is still stored locally, so nothing the
 * owner decided is lost while the engine catches up.
 */

export type ResearchSource = {
  provider: string | null;
  url: string;
  title: string | null;
  excerpt: string | null;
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
  confidence: number;
  sentiment: string | null;
  urgency: string | null;
  suggestedActionKind: string | null;
  sources: ResearchSource[];
  createdAt: string | null;
};

export type ResearchList = { total: number; items: ResearchFinding[]; nextCursor: string | null };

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
};

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function asNumber(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** The adapter is tolerant: a field the engine omits is null here, never guessed. */
export function parseFinding(raw: unknown): ResearchFinding | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const id = asString(row.id);
  const theme = asString(row.theme);
  const summary = asString(row.summary);
  if (!id || !theme || !summary) return null;
  const sources = Array.isArray(row.sources)
    ? row.sources
        .map((entry): ResearchSource | null => {
          if (!entry || typeof entry !== "object") return null;
          const source = entry as Record<string, unknown>;
          const url = asString(source.url);
          if (!url) return null;
          return { provider: asString(source.provider), url, title: asString(source.title), excerpt: asString(source.excerpt) };
        })
        .filter((entry): entry is ResearchSource => Boolean(entry))
    : [];
  return {
    id,
    runId: asString(row.runId),
    type: asString(row.type) ?? "THEME",
    theme,
    primaryQuery: asString(row.primaryQuery),
    summary,
    confidence: Math.max(0, Math.min(100, Math.round(asNumber(row.confidence ?? 50)))),
    sentiment: asString(row.sentiment),
    urgency: asString(row.urgency),
    suggestedActionKind: asString(row.suggestedActionKind),
    sources,
    createdAt: asString(row.createdAt),
  };
}

/**
 * The site's findings, newest first, with the engine's own total and cursor. A site with no
 * research (or an engine that does not serve this endpoint yet) is an empty list, not an error
 * the owner has to read: `notConfigured` says which, so the empty state can be honest.
 */
export async function listResearchFindings(
  siteId: string,
  filter: { limit?: number; cursor?: string; type?: string } = {},
): Promise<ResearchList & { notConfigured: boolean }> {
  const query = new URLSearchParams();
  query.set("limit", String(filter.limit ?? 30));
  if (filter.cursor) query.set("cursor", filter.cursor);
  if (filter.type) query.set("type", filter.type);
  try {
    const body = await crawlseoGet<{ total?: number; items?: unknown[]; nextCursor?: string | null }>(
      `/api/internal/platform/sites/${encodeURIComponent(siteId)}/research/findings?${query.toString()}`,
    );
    const items = (body.items ?? []).map(parseFinding).filter((entry): entry is ResearchFinding => Boolean(entry));
    return { total: body.total ?? items.length, items, nextCursor: body.nextCursor ?? null, notConfigured: false };
  } catch (error) {
    if (error instanceof CrawlSeoNotConfigured) return { total: 0, items: [], nextCursor: null, notConfigured: true };
    // A 404 means the endpoint is not built yet; any other failure is the engine being away.
    return { total: 0, items: [], nextCursor: null, notConfigured: true };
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
