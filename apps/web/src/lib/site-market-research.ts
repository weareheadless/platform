/**
 * The latest finished weekly market research for one CrawlSEO site.
 *
 * This is the app-to-app read behind `GET /api/internal/platform/sites/:siteId/market-research`.
 * It never starts research and never writes: the platform's own `market_research` ledger names
 * the run, the evidence provider's `/v1/research-runs/:id` read supplies the stored result, and
 * this module projects only the original sources and findings after checking both identities
 * and the run's lifecycle against each other.
 *
 * A site that is not uniquely mapped, a mapping whose customer has another site bound, and a
 * latest finished run older than the shared eight-day freshness window are all the same 404.
 * A provider failure or a document that disagrees with the ledger is a 502 (unavailable), never
 * a partial body and never a silently dropped source or finding.
 */
import type { D1Database } from "./d1";
import { MARKET_RESEARCH_FRESH_MS, type ResearchResultRead } from "./evidence-client";

const MAX_SITE_ID = 120;
const MAX_IDENTIFIER = 120;
const MAX_SOURCES = 200;
const MAX_FINDINGS = 500;
const MAX_SOURCE_IDS = 200;
const MAX_URL = 2000;
const MAX_TITLE = 500;
const MAX_EXCERPT = 2000;
const MAX_STATEMENT = 2000;
const MAX_TIMESTAMP = 64;
const IDENTIFIER_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const SHA256_RE = /^sha256:[0-9a-f]{64}$/;
const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

export type SiteMarketResearchStatus = "completed" | "completed_with_gaps";

export type SiteMarketResearchSource = {
  sourceId: string;
  url: string;
  title: string | null;
  excerpt: string;
  publishedAt: string | null;
  contentHash: string;
};

export type SiteMarketResearchFinding = {
  findingId: string;
  statement: string;
  sourceIds: string[];
};

export type SiteMarketResearchBody = {
  siteId: string;
  runId: string;
  finishedAt: string;
  status: SiteMarketResearchStatus;
  sources: SiteMarketResearchSource[];
  findings: SiteMarketResearchFinding[];
};

export type MarketResearchRunReader = {
  readResearchResult(runId: string, tenantId: string): Promise<ResearchResultRead>;
};

export type SiteMarketResearchResult =
  | { state: "ok"; body: SiteMarketResearchBody }
  /** No unique mapping, no fresh finished row, or an ambiguous reverse mapping. */
  | { state: "not-found" }
  /** Provider unreachable/refused, or its document is not the exact finished run we asked for. */
  | { state: "unavailable"; reason: "fetch_failed" | "mismatch" | "invalid_document" };

type ResearchRow = {
  weekKey: string;
  evidenceRunId: string | null;
  status: string;
  finishedAt: string | null;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_IDENTIFIER && IDENTIFIER_RE.test(value);
}

function isTimestamp(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_TIMESTAMP &&
    TIMESTAMP_RE.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_URL) return false;
  if (value.trim() !== value || CONTROL_RE.test(value)) return false;
  try {
    const url = new URL(value);
    // A source URL is a public citation, never a carrier for credentials.
    return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password;
  } catch {
    return false;
  }
}

function nullableBoundedString(value: unknown, max: number): value is string | null {
  return value === null || (typeof value === "string" && value.length <= max);
}

/**
 * Validate one provider document against the ledger row that named it, then keep only the
 * original source and finding fields this route promises.
 */
export function projectMarketResearchDocument(input: {
  document: unknown;
  siteId: string;
  tenantId: string;
  runId: string;
  status: SiteMarketResearchStatus;
  finishedAt: string;
}): SiteMarketResearchBody | null {
  const document = asRecord(input.document);
  if (!document) return null;
  if (document.schemaVersion !== "research-run/1" || document.kind !== "research_result") return null;
  if (document.runId !== input.runId) return null;
  if (document.tenantId !== input.tenantId) return null;
  if (document.siteId !== input.siteId) return null;
  if (document.purpose !== "market") return null;
  if (document.status !== input.status) return null;
  if (document.finishedAt !== input.finishedAt) return null;

  if (!Array.isArray(document.sources) || document.sources.length > MAX_SOURCES) return null;
  if (!Array.isArray(document.findings) || document.findings.length > MAX_FINDINGS) return null;

  const sources: SiteMarketResearchSource[] = [];
  const sourceIds = new Set<string>();
  for (const raw of document.sources) {
    const source = asRecord(raw);
    if (!source) return null;
    if (!isIdentifier(source.sourceId) || sourceIds.has(source.sourceId)) return null;
    if (!isHttpUrl(source.url)) return null;
    if (!nullableBoundedString(source.title, MAX_TITLE)) return null;
    if (typeof source.excerpt !== "string" || source.excerpt.length > MAX_EXCERPT) return null;
    if (source.publishedAt !== null && !isTimestamp(source.publishedAt)) return null;
    if (typeof source.contentHash !== "string" || !SHA256_RE.test(source.contentHash)) return null;
    sourceIds.add(source.sourceId);
    sources.push({
      sourceId: source.sourceId,
      url: source.url,
      title: source.title,
      excerpt: source.excerpt,
      publishedAt: source.publishedAt,
      contentHash: source.contentHash,
    });
  }

  const findings: SiteMarketResearchFinding[] = [];
  const findingIds = new Set<string>();
  for (const raw of document.findings) {
    const finding = asRecord(raw);
    if (!finding) return null;
    if (!isIdentifier(finding.findingId) || findingIds.has(finding.findingId)) return null;
    if (
      typeof finding.statement !== "string" ||
      finding.statement.length === 0 ||
      finding.statement.length > MAX_STATEMENT
    ) {
      return null;
    }
    if (!Array.isArray(finding.sourceIds) || finding.sourceIds.length === 0 || finding.sourceIds.length > MAX_SOURCE_IDS) {
      return null;
    }
    const cited: string[] = [];
    const citedSet = new Set<string>();
    for (const sourceId of finding.sourceIds) {
      if (!isIdentifier(sourceId) || !sourceIds.has(sourceId) || citedSet.has(sourceId)) return null;
      citedSet.add(sourceId);
      cited.push(sourceId);
    }
    findingIds.add(finding.findingId);
    findings.push({ findingId: finding.findingId, statement: finding.statement, sourceIds: cited });
  }

  return {
    siteId: input.siteId,
    runId: input.runId,
    finishedAt: input.finishedAt,
    status: input.status,
    sources,
    findings,
  };
}

/**
 * Resolve the one customer that owns this site id and confirm the customer owns no other
 * `crawlseo_site` mapping. Both halves must be unique; anything else is absent for this read.
 */
async function resolveSiteOwner(database: D1Database, siteId: string): Promise<{ customerId: string } | null> {
  if (!siteId || siteId.length > MAX_SITE_ID) return null;
  const forward = (
    await database
      .prepare("SELECT customer_id AS customerId FROM bindings WHERE system = 'crawlseo_site' AND value = ?1")
      .bind(siteId)
      .all<{ customerId: string }>()
  ).results;
  if (forward.length !== 1 || !forward[0]?.customerId) return null;
  const customerId = forward[0].customerId;
  const reverse = (
    await database
      .prepare("SELECT value FROM bindings WHERE customer_id = ?1 AND system = 'crawlseo_site' ORDER BY value")
      .bind(customerId)
      .all<{ value: string }>()
  ).results;
  if (reverse.length !== 1 || reverse[0]?.value !== siteId) return null;
  return { customerId };
}

/**
 * The newest finished market row at most eight days old. `finished_at`, not `checked_at`, is the
 * freshness clock: the sweep stores the provider's finish time when it first reads a completed
 * run, and a later poll cannot make an old result new again.
 */
async function newestFreshRow(
  database: D1Database,
  customerId: string,
  nowMs: number,
): Promise<{ runId: string; status: SiteMarketResearchStatus; finishedAt: string } | null> {
  const rows = (
    await database
      .prepare(
        `SELECT week_key AS weekKey, evidence_run_id AS evidenceRunId, status, finished_at AS finishedAt
           FROM market_research
          WHERE customer_id = ?1
            AND status IN ('completed', 'completed_with_gaps')
            AND evidence_run_id IS NOT NULL
            AND finished_at IS NOT NULL`,
      )
      .bind(customerId)
      .all<ResearchRow>()
  ).results;
  const cutoff = nowMs - MARKET_RESEARCH_FRESH_MS;
  let newest: { runId: string; status: SiteMarketResearchStatus; finishedAt: string; at: number; weekKey: string } | null = null;
  for (const row of rows) {
    if (row.status !== "completed" && row.status !== "completed_with_gaps") continue;
    const runId = typeof row.evidenceRunId === "string" ? row.evidenceRunId : "";
    if (!runId || runId.trim() !== runId) continue;
    if (!isTimestamp(row.finishedAt)) continue;
    const at = Date.parse(row.finishedAt);
    if (!Number.isFinite(at) || at < cutoff) continue;
    if (
      !newest ||
      at > newest.at ||
      (at === newest.at && row.weekKey > newest.weekKey)
    ) {
      newest = {
        runId,
        status: row.status,
        finishedAt: row.finishedAt,
        at,
        weekKey: row.weekKey,
      };
    }
  }
  if (!newest) return null;
  // Copy only the public parts; `weekKey` stays local.
  return { runId: newest.runId, status: newest.status, finishedAt: newest.finishedAt };
}

export async function readSiteMarketResearch(
  database: D1Database,
  siteId: string,
  provider: MarketResearchRunReader,
  nowMs: number = Date.now(),
): Promise<SiteMarketResearchResult> {
  const owner = await resolveSiteOwner(database, siteId);
  if (!owner) return { state: "not-found" };

  const row = await newestFreshRow(database, owner.customerId, nowMs);
  if (!row) return { state: "not-found" };

  const read = await provider.readResearchResult(row.runId, owner.customerId);
  if (read.state !== "ok") return { state: "unavailable", reason: "fetch_failed" };

  const body = projectMarketResearchDocument({
    document: read.document,
    siteId,
    tenantId: owner.customerId,
    runId: row.runId,
    status: row.status,
    finishedAt: row.finishedAt,
  });
  if (!body) return { state: "unavailable", reason: "mismatch" };
  return { state: "ok", body };
}
