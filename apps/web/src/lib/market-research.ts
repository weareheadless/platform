/**
 * Weekly market research: one shared run per customer per ISO week.
 *
 * The platform's scheduled sweep admits customers, not content jobs: jobs only pin whatever
 * finished market research the provider already has. A row is inserted before the provider is
 * called and the provider's idempotency key is `market:<customer>:<week>`, so a lost start
 * response is replayed safely instead of starting a second paid run. A customer whose owner
 * profile is absent or has no topic/service falls back to the site's CrawlSEO context
 * (`crawler_assumed`, unconfirmed context only); with neither source the week is recorded as
 * skipped, and re-checked once the profile changes or a transient site-context read succeeds.
 */
import { readSiteContext } from "./crawlseo";
import { all, first } from "./db";
import type { D1Database } from "./d1";
import { isoInstant } from "./content-job-schedule";
import { readProfile } from "./profile";
import { crawlseoSiteOf } from "./views";
import type {
  ResearchReadResult,
  ResearchRequestPayload,
  ResearchStartResult,
} from "./evidence-client";

const DAY_MS = 24 * 60 * 60 * 1000;
export const MARKET_RESEARCH_ADMIT_LIMIT = 5;
export const MARKET_RESEARCH_POLL_LIMIT = 10;
export const MARKET_RESEARCH_POLL_STALE_MS = 2 * 60 * 1000;
export const MARKET_RESEARCH_TIMEOUT_MS = 2 * 60 * 60 * 1000;
/** The one fleet-wide research ceiling, the same for every customer. */
export const MARKET_RESEARCH_BUDGET = { maxSources: 30, maxCostUsd: 1, maxWallSeconds: 900 } as const;
const RESEARCH_WINDOW_MS = 7 * DAY_MS;

export type MarketResearchStatus =
  | "requested"
  | "running"
  | "completed"
  | "completed_with_gaps"
  | "failed"
  | "skipped";

export type MarketResearchScopeSource = "owner" | "crawler_assumed";

export type MarketResearchRow = {
  customerId: string;
  weekKey: string;
  evidenceRunId: string | null;
  status: MarketResearchStatus;
  reason: string | null;
  requestedAt: string;
  checkedAt: string;
  finishedAt: string | null;
  scopeSource: MarketResearchScopeSource | null;
};

export interface MarketResearchProvider {
  startResearch(input: ResearchRequestPayload): Promise<ResearchStartResult>;
  readResearch(runId: string): Promise<ResearchReadResult>;
}

export type MarketResearchSweepResult = {
  weekKey: string;
  admitted: number;
  started: number;
  skipped: number;
  startFailed: number;
  polled: number;
  replayed: number;
  completed: number;
  failed: number;
};

const ROW_COLUMNS = `customer_id AS customerId, week_key AS weekKey, evidence_run_id AS evidenceRunId,
  status, reason, requested_at AS requestedAt, checked_at AS checkedAt, finished_at AS finishedAt,
  scope_source AS scopeSource`;

/** The ISO week key of the Monday 00:00 UTC containing `nowMs`, e.g. `2026-W51`. */
export function currentWeekKey(nowMs: number): string {
  const date = new Date(nowMs);
  const diff = (date.getUTCDay() + 6) % 7;
  const monday = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - diff);
  const thursday = monday + 3 * DAY_MS;
  const year = new Date(thursday).getUTCFullYear();
  const jan4 = Date.UTC(year, 0, 4);
  const firstMonday = jan4 - ((new Date(jan4).getUTCDay() + 6) % 7) * DAY_MS;
  const week = Math.floor((monday - firstMonday) / (7 * DAY_MS)) + 1;
  return `${year}-W${String(week).padStart(2, "0")}`;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function cleanTopics(values: string[]): string[] {
  const seen = new Set<string>();
  const topics: string[] = [];
  for (const value of values) {
    const cleaned = String(value).replace(/\s+/g, " ").trim().slice(0, 200);
    const key = cleaned.toLowerCase();
    if (!cleaned || seen.has(key)) continue;
    seen.add(key);
    topics.push(cleaned);
    if (topics.length >= 20) break;
  }
  return topics;
}

function questionFor(input: {
  name: string | null;
  market: string | null;
  audience: string | null;
  services: string[];
  topics: string[];
}): string {
  const audience = input.audience?.trim() || "this business's customers";
  const services = input.services.map((item) => item.trim()).filter(Boolean).slice(0, 5);
  const topics = input.topics.map((item) => item.trim()).filter(Boolean).slice(0, 8);
  const subject = topics.slice(0, 5).join(", ") || services.join(", ") || "this business's market";
  const market = input.market?.trim();
  const base = `What changed this week in ${subject} that matters to ${audience}${market ? ` in ${market}` : ""}? Include notable news, developments, and anything customers are asking about.`;
  const context: string[] = [];
  if (input.name?.trim()) context.push(`business: ${input.name.trim()}`);
  if (services.length) context.push(`services: ${services.join(", ")}`);
  if (topics.length) context.push(`topics: ${topics.join(", ")}`);
  const full = context.length ? `${base} Context — ${context.join("; ")}.` : base;
  return full.slice(0, 2000);
}

type BuildResult =
  | {
      ok: true;
      payload: ResearchRequestPayload;
      profileRevision: number;
      scopeSource: MarketResearchScopeSource;
    }
  | { ok: false; reason: string; profileRevision: number | null };

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && Boolean(item.trim()))
    : [];
}

function stringField(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * The market run needs only the tenant (the customer id) and the CrawlSEO site id, which is
 * optional. It has no Editorial or project involvement, so a missing Editorial tenant must not
 * skip it; only an ambiguous site mapping cannot be given one honest site.
 */
async function readMarketSiteId(
  database: D1Database,
  customerId: string,
): Promise<{ ok: true; siteId: string | null } | { ok: false; reason: string }> {
  const bindings = await all<{ system: string; value: string; note: string | null }>(
    database
      .prepare("SELECT system, value, note FROM bindings WHERE customer_id = ?1 AND system = 'crawlseo_site' ORDER BY value")
      .bind(customerId),
  );
  if (bindings.length === 1) {
    const value = bindings[0]!.value.trim();
    return { ok: true, siteId: value ? value : null };
  }
  if (!bindings.length) return { ok: true, siteId: null };
  // Several sites, each mapped by its note: the research is about the site the owner's newest
  // profile belongs to, among the sites the customer still has.
  const named = await first<{ siteId: string }>(
    database
      .prepare(
        `SELECT p.site_id AS siteId FROM business_profiles p
           JOIN sites s ON s.id = p.site_id AND s.customer_id = p.customer_id
          WHERE p.customer_id = ?1 ORDER BY p.created_at DESC LIMIT 1`,
      )
      .bind(customerId),
  );
  const siteId = crawlseoSiteOf(bindings, named?.siteId);
  if (!siteId) return { ok: false, reason: "more than one crawlseo_site mapping and none for the profile's site" };
  return { ok: true, siteId };
}

/** The CrawlSEO site id this customer's market research is about, or null when it has none. */
export async function marketResearchSiteId(database: D1Database, customerId: string): Promise<string | null> {
  const site = await readMarketSiteId(database, customerId);
  return site.ok ? site.siteId : null;
}

async function buildRequest(
  database: D1Database,
  customerId: string,
  weekKey: string,
  nowMs: number,
): Promise<BuildResult> {
  const profile = await readProfile(database, customerId);
  // The owner's record is the declaration; the row is never invented from a crawl. A profile
  // that is absent or has no topics/services uses the site's CrawlSEO context instead, marked
  // as unconfirmed (`crawler_assumed`) on the market_research row. Provenance stays out of the
  // provider wire contract, whose `context` is a strict { profileRevision, profileHash } object.
  const profileRevision = Math.max(1, profile?.revision ?? 0);
  const skippedRevision = profile ? profileRevision : null;
  const site = await readMarketSiteId(database, customerId);
  if (!site.ok) return { ok: false, reason: site.reason, profileRevision: skippedRevision };

  let scopeSource: MarketResearchScopeSource = "owner";
  let name: string | null = profile?.name ?? null;
  let audience: string | null = profile?.audience ?? null;
  let market: string | null = (profile?.market ?? "").trim() || null;
  let services: string[] = profile?.services ?? [];
  let rawLanguage = (profile?.language ?? "").trim().toLowerCase();
  // A market run needs at least one topic: the owner's declared topics, else what they offer.
  let topics = profile ? cleanTopics(profile.topics) : [];
  if (!topics.length && profile) topics = cleanTopics(profile.services);

  if (!topics.length) {
    scopeSource = "crawler_assumed";
    if (!site.siteId) {
      return { ok: false, reason: "no crawlseo_site mapping", profileRevision: skippedRevision };
    }
    let context: Awaited<ReturnType<typeof readSiteContext>>;
    try {
      context = await readSiteContext(site.siteId);
    } catch {
      // A transient read failure is recorded as a skip that the next tick reconsiders.
      return { ok: false, reason: "site context unavailable", profileRevision: skippedRevision };
    }
    if (!context || typeof context !== "object") {
      return { ok: false, reason: "site context unavailable", profileRevision: skippedRevision };
    }
    const crawlerServices = cleanTopics(stringList(context.services));
    topics = cleanTopics(stringList(context.topics));
    if (!topics.length) topics = crawlerServices;
    if (!topics.length) {
      return {
        ok: false,
        reason: "no topics in business profile or site context",
        profileRevision: skippedRevision,
      };
    }
    const crawlerLanguage = stringField(context.language)?.toLowerCase() ?? null;
    rawLanguage = crawlerLanguage || rawLanguage || "en";
    // The site-context read carries `country`; also accept market/location if the endpoint
    // grows them, so the location context is never dropped when present.
    const contextRecord = context as unknown as Record<string, unknown>;
    const crawlerMarket =
      stringField(contextRecord.market) ??
      stringField(contextRecord.location) ??
      stringField(context.country);
    market = crawlerMarket ?? market;
    services = crawlerServices.length ? crawlerServices : services;
    audience = audience ?? stringField(context.audience);
  }

  const languages = [rawLanguage || "en"];
  const usedFields = {
    name,
    language: rawLanguage || "en",
    audience,
    market,
    services,
    topics,
  };
  const profileHash = `sha256:${await sha256Hex(JSON.stringify(usedFields))}`;
  const payload: ResearchRequestPayload = {
    schemaVersion: "research-run/1",
    kind: "research_request",
    tenantId: customerId,
    siteId: site.siteId,
    purpose: "market",
    question: questionFor({
      name,
      market,
      audience,
      services,
      topics,
    }),
    scope: {
      market,
      city: null,
      neighborhoods: [],
      topics,
      languages,
      window: { from: isoInstant(nowMs - RESEARCH_WINDOW_MS), to: isoInstant(nowMs) },
      geography: null,
    },
    context: {
      profileRevision,
      profileHash,
    },
    budget: { ...MARKET_RESEARCH_BUDGET },
    idempotencyKey: `market:${customerId}:${weekKey}`,
    requestedBy: { appId: "headless-platform", runId: null, actionId: null },
  };
  return { ok: true, payload, profileRevision, scopeSource };
}

function mapProviderStatus(status: string): MarketResearchStatus {
  switch (status) {
    case "completed":
      return "completed";
    case "completed_with_gaps":
      return "completed_with_gaps";
    case "failed":
    case "cancelled":
      return "failed";
    case "running":
      return "running";
    case "queued":
    case "requested":
    default:
      return "requested";
  }
}

function isTerminal(status: MarketResearchStatus): boolean {
  return status === "completed" || status === "completed_with_gaps" || status === "failed";
}

const RETRYABLE_START_FAILURES = new Set([
  "evidence_timeout",
  "evidence_unreachable",
  "evidence_provider_failed",
]);

const ACTIVE_WHERE = `WHERE customer_id = ?1 AND week_key = ?2 AND status IN ('requested', 'running')`;

async function insertRow(
  database: D1Database,
  input: {
    customerId: string;
    weekKey: string;
    status: "requested" | "skipped";
    reason: string | null;
    profileRevision: number | null;
    scopeSource: MarketResearchScopeSource | null;
    nowIso: string;
  },
): Promise<boolean> {
  const finishedAt = input.status === "skipped" ? input.nowIso : null;
  const result = await database
    .prepare(
      `INSERT INTO market_research
        (customer_id, week_key, evidence_run_id, status, reason, requested_at, checked_at, finished_at, profile_revision, scope_source)
       VALUES (?1, ?2, NULL, ?3, ?4, ?5, ?5, ?6, ?7, ?8)
       ON CONFLICT (customer_id, week_key) DO NOTHING`,
    )
    .bind(
      input.customerId,
      input.weekKey,
      input.status,
      input.reason,
      input.nowIso,
      finishedAt,
      input.profileRevision,
      input.scopeSource,
    )
    .run();
  return (result.meta.changes ?? 0) > 0;
}

/** Re-record a skipped row after its profile changed, guarded by the checked_at that made it eligible. */
async function updateSkippedRow(
  database: D1Database,
  input: {
    customerId: string;
    weekKey: string;
    previousCheckedAt: string;
    reason: string;
    profileRevision: number | null;
    scopeSource: MarketResearchScopeSource | null;
    nowIso: string;
  },
): Promise<boolean> {
  const result = await database
    .prepare(
      `UPDATE market_research
          SET status = 'skipped', evidence_run_id = NULL, reason = ?4, requested_at = ?5,
              checked_at = ?5, finished_at = ?5, profile_revision = ?6, scope_source = ?7
        WHERE customer_id = ?1 AND week_key = ?2 AND status = 'skipped' AND checked_at = ?3`,
    )
    .bind(
      input.customerId,
      input.weekKey,
      input.previousCheckedAt,
      input.reason,
      input.nowIso,
      input.profileRevision,
      input.scopeSource,
    )
    .run();
  return (result.meta.changes ?? 0) > 0;
}

/** Turn an eligible skipped row into a requested row before the provider call. */
async function claimSkippedRow(
  database: D1Database,
  input: {
    customerId: string;
    weekKey: string;
    previousCheckedAt: string;
    profileRevision: number;
    scopeSource: MarketResearchScopeSource;
    nowIso: string;
  },
): Promise<boolean> {
  const result = await database
    .prepare(
      `UPDATE market_research
          SET status = 'requested', evidence_run_id = NULL, reason = NULL, requested_at = ?4,
              checked_at = ?4, finished_at = NULL, profile_revision = ?5, scope_source = ?6
        WHERE customer_id = ?1 AND week_key = ?2 AND status = 'skipped' AND checked_at = ?3`,
    )
    .bind(
      input.customerId,
      input.weekKey,
      input.previousCheckedAt,
      input.nowIso,
      input.profileRevision,
      input.scopeSource,
    )
    .run();
  return (result.meta.changes ?? 0) > 0;
}

async function markStarted(
  database: D1Database,
  row: { customerId: string; weekKey: string },
  result: Extract<ResearchStartResult, { state: "ok" }>,
  nowIso: string,
): Promise<MarketResearchStatus> {
  const status = mapProviderStatus(result.status);
  const reason = result.status === "cancelled" ? "cancelled" : status === "failed" ? "research run failed" : null;
  const finishedAt = isTerminal(status) ? nowIso : null;
  await database
    .prepare(
      `UPDATE market_research
          SET evidence_run_id = ?3, status = ?4, reason = ?5, checked_at = ?6, finished_at = ?7
        ${ACTIVE_WHERE}`,
    )
    .bind(row.customerId, row.weekKey, result.runId, status, reason, nowIso, finishedAt)
    .run();
  return status;
}

async function markStartFailure(
  database: D1Database,
  row: { customerId: string; weekKey: string },
  result: Extract<ResearchStartResult, { state: "failed" }>,
  nowIso: string,
): Promise<"retry" | "failed"> {
  const reason = result.detail || result.code;
  if (RETRYABLE_START_FAILURES.has(result.code)) {
    await database
      .prepare(
        `UPDATE market_research SET reason = ?3, checked_at = ?4 ${ACTIVE_WHERE}`,
      )
      .bind(row.customerId, row.weekKey, reason, nowIso)
      .run();
    return "retry";
  }
  await database
    .prepare(
      `UPDATE market_research
          SET status = 'failed', reason = ?3, checked_at = ?4, finished_at = ?4
        ${ACTIVE_WHERE}`,
    )
    .bind(row.customerId, row.weekKey, reason, nowIso)
    .run();
  return "failed";
}

async function admitCustomers(
  database: D1Database,
  provider: MarketResearchProvider,
  weekKey: string,
  nowMs: number,
  counts: MarketResearchSweepResult,
): Promise<void> {
  const nowIso = isoInstant(nowMs);
  const candidates = await all<{ customerId: string; previousCheckedAt: string | null }>(
    database
      .prepare(
        `SELECT c.id AS customerId, m.checked_at AS previousCheckedAt
           FROM customers c
           LEFT JOIN market_research m
             ON m.customer_id = c.id AND m.week_key = ?1
           LEFT JOIN business_profiles p
             ON p.id = (
               SELECT p2.id FROM business_profiles p2
                WHERE p2.customer_id = c.id
                ORDER BY p2.created_at DESC
                LIMIT 1
             )
          WHERE m.customer_id IS NULL
             OR (
               m.status = 'skipped'
               AND (
                 (
                   m.reason = 'no business profile'
                   AND (
                     p.id IS NOT NULL
                     OR EXISTS (
                       SELECT 1 FROM bindings b
                        WHERE b.customer_id = c.id AND b.system = 'crawlseo_site'
                     )
                   )
                 )
                 OR (
                   m.reason = 'site context unavailable'
                   AND EXISTS (
                     SELECT 1 FROM bindings b
                      WHERE b.customer_id = c.id AND b.system = 'crawlseo_site'
                   )
                 )
                 OR (
                   p.id IS NOT NULL
                   AND (
                     p.updated_at > m.checked_at
                     OR p.created_at > m.checked_at
                     OR (m.profile_revision IS NOT NULL AND p.revision <> m.profile_revision)
                   )
                 )
               )
             )
          ORDER BY COALESCE(
            (SELECT MAX(m2.requested_at) FROM market_research m2 WHERE m2.customer_id = c.id),
            ''
          ) ASC,
          c.id ASC
          LIMIT ?2`,
      )
      .bind(weekKey, MARKET_RESEARCH_ADMIT_LIMIT),
  );
  for (const candidate of candidates) {
    counts.admitted += 1;
    const built = await buildRequest(database, candidate.customerId, weekKey, nowMs);
    if (!built.ok) {
      const recorded = candidate.previousCheckedAt === null
        ? await insertRow(database, {
            customerId: candidate.customerId,
            weekKey,
            status: "skipped",
            reason: built.reason,
            profileRevision: built.profileRevision,
            scopeSource: null,
            nowIso,
          })
        : await updateSkippedRow(database, {
            customerId: candidate.customerId,
            weekKey,
            previousCheckedAt: candidate.previousCheckedAt,
            reason: built.reason,
            profileRevision: built.profileRevision,
            scopeSource: null,
            nowIso,
          });
      if (recorded) counts.skipped += 1;
      continue;
    }
    const claimed = candidate.previousCheckedAt === null
      ? await insertRow(database, {
          customerId: candidate.customerId,
          weekKey,
          status: "requested",
          reason: null,
          profileRevision: built.profileRevision,
          scopeSource: built.scopeSource,
          nowIso,
        })
      : await claimSkippedRow(database, {
          customerId: candidate.customerId,
          weekKey,
          previousCheckedAt: candidate.previousCheckedAt,
          profileRevision: built.profileRevision,
          scopeSource: built.scopeSource,
          nowIso,
        });
    if (!claimed) continue;
    const started = await provider.startResearch(built.payload);
    if (started.state === "ok") {
      const status = await markStarted(database, { customerId: candidate.customerId, weekKey }, started, nowIso);
      counts.started += 1;
      if (status === "completed" || status === "completed_with_gaps") counts.completed += 1;
      if (status === "failed") counts.failed += 1;
    } else {
      const outcome = await markStartFailure(database, { customerId: candidate.customerId, weekKey }, started, nowIso);
      counts.startFailed += 1;
      if (outcome === "failed") counts.failed += 1;
    }
  }
}

async function pollActive(
  database: D1Database,
  provider: MarketResearchProvider,
  nowMs: number,
  counts: MarketResearchSweepResult,
): Promise<void> {
  const nowIso = isoInstant(nowMs);
  const staleBefore = isoInstant(nowMs - MARKET_RESEARCH_POLL_STALE_MS);
  const rows = await all<MarketResearchRow>(
    database
      .prepare(
        `SELECT ${ROW_COLUMNS} FROM market_research
          WHERE status IN ('requested', 'running') AND checked_at <= ?1
          ORDER BY checked_at ASC, customer_id ASC, week_key ASC
          LIMIT ?2`,
      )
      .bind(staleBefore, MARKET_RESEARCH_POLL_LIMIT),
  );
  for (const row of rows) {
    if (nowMs - Date.parse(row.requestedAt) >= MARKET_RESEARCH_TIMEOUT_MS) {
      await database
        .prepare(
          `UPDATE market_research
              SET status = 'failed', reason = 'timed out after 2 hours', checked_at = ?3, finished_at = ?3
            ${ACTIVE_WHERE}`,
        )
        .bind(row.customerId, row.weekKey, nowIso)
        .run();
      counts.failed += 1;
      continue;
    }

    if (!row.evidenceRunId) {
      // The start response was lost or the provider was unreachable. Replay the same
      // idempotency key; the provider returns the run it already recorded for the week.
      counts.replayed += 1;
      const built = await buildRequest(database, row.customerId, row.weekKey, nowMs);
      if (!built.ok) {
        await database
          .prepare(`UPDATE market_research SET reason = ?3, checked_at = ?4 ${ACTIVE_WHERE}`)
          .bind(row.customerId, row.weekKey, built.reason, nowIso)
          .run();
        continue;
      }
      const started = await provider.startResearch(built.payload);
      if (started.state === "ok") {
        const status = await markStarted(database, row, started, nowIso);
        if (status === "completed" || status === "completed_with_gaps") counts.completed += 1;
        if (status === "failed") counts.failed += 1;
      } else {
        const outcome = await markStartFailure(database, row, started, nowIso);
        if (outcome === "failed") counts.failed += 1;
      }
      continue;
    }

    counts.polled += 1;
    const read = await provider.readResearch(row.evidenceRunId);
    if (read.state === "failed") {
      await database
        .prepare(`UPDATE market_research SET reason = ?3, checked_at = ?4 ${ACTIVE_WHERE}`)
        .bind(row.customerId, row.weekKey, read.detail || read.code, nowIso)
        .run();
      continue;
    }
    const status = mapProviderStatus(read.status);
    let reason: string | null = null;
    if (status === "failed") {
      reason = read.error?.message || read.error?.code || (read.status === "cancelled" ? "cancelled" : "research run failed");
    } else if (status === "requested" || status === "running") {
      reason = read.error?.code ?? null;
    }
    const finishedAt = isTerminal(status) ? read.finishedAt ?? nowIso : null;
    await database
      .prepare(
        `UPDATE market_research
            SET status = ?3, reason = ?4, checked_at = ?5, finished_at = ?6
          ${ACTIVE_WHERE}`,
      )
      .bind(row.customerId, row.weekKey, status, reason, nowIso, finishedAt)
      .run();
    if (status === "completed" || status === "completed_with_gaps") counts.completed += 1;
    if (status === "failed") counts.failed += 1;
  }
}

/**
 * One bounded sweep: admit up to five unserved customers for this ISO week, then poll up to ten
 * active rows last checked at least two minutes ago. Never throws for one customer's provider
 * failure; errors are recorded on that customer's row.
 */
export async function sweepMarketResearch(
  database: D1Database,
  provider: MarketResearchProvider,
  nowMs: number = Date.now(),
): Promise<MarketResearchSweepResult> {
  if (!Number.isFinite(nowMs)) throw new RangeError("nowMs must be a finite UTC instant in milliseconds");
  const weekKey = currentWeekKey(nowMs);
  const counts: MarketResearchSweepResult = {
    weekKey,
    admitted: 0,
    started: 0,
    skipped: 0,
    startFailed: 0,
    polled: 0,
    replayed: 0,
    completed: 0,
    failed: 0,
  };
  await admitCustomers(database, provider, weekKey, nowMs, counts);
  await pollActive(database, provider, nowMs, counts);
  return counts;
}

export async function readLatestMarketResearch(
  database: D1Database,
  customerId: string,
): Promise<MarketResearchRow | null> {
  const row = await first<MarketResearchRow>(
    database
      .prepare(
        `SELECT ${ROW_COLUMNS} FROM market_research
          WHERE customer_id = ?1
          ORDER BY week_key DESC
          LIMIT 1`,
      )
      .bind(customerId),
  );
  return row ?? null;
}

function shortInstant(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toISOString().replace("T", " ").slice(0, 16) + "Z";
}

/** The one plain line the Jobs page shows for this customer's week. */
export function marketResearchLine(row: MarketResearchRow | null, nowMs: number = Date.now()): string {
  if (!row || row.weekKey !== currentWeekKey(nowMs)) return "not yet run this week";
  switch (row.status) {
    case "completed":
    case "completed_with_gaps":
      return `finished ${shortInstant(row.finishedAt ?? row.requestedAt)}`;
    case "requested":
    case "running":
      return `running since ${shortInstant(row.requestedAt)}`;
    case "skipped":
      return `skipped: ${row.reason ?? "no reason recorded"}`;
    case "failed":
      return `failed: ${row.reason ?? "unknown failure"}`;
  }
}
