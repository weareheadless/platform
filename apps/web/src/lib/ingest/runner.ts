/**
 * Ingestion business logic: submission, dry run, reconcile, the batch worker and the media
 * worker. Routes and queue jobs are thin shells over these functions.
 */
import type { D1Database } from "../d1";
import { readSiteById, type SiteRow } from "../sites";
import { sha256Hex, semanticItemHash, contentHashOf, canonicalJson, cloneJson, isRecord } from "./canonical";
import { evidenceKeys, putEvidenceJson, putEvidenceText, getEvidenceText } from "./evidence";
import { fetchMediaBytes } from "./media-fetch";
import {
  IngestLimitError,
  IngestValidationError,
  buildReplaceState,
  emptyCaptureCounts,
  emptyCoverageCounts,
  evaluateMediaEntry,
  isCoverEligible,
  mediaUrlProblem,
  mergePatchState,
  parseBatchEnvelope,
  parseItem,
  parseReconcileItem,
  type MediaDecision,
} from "./schema";
import {
  callerForSite,
  listingIdentityConflict,
  listingWriteWarningsForItem,
  loadSitePlaceIdentifiers,
  UNKNOWN_PLACE_ID_WARNING,
  uploadMediaToSite,
  writeListingToSite,
  type AdoptedLegacyRows,
  type CallTool,
  type ListingIdentityCache,
  type ListingWriteMode,
  type MediaRowMap,
  SiteWriteError,
} from "./site-writer";
import { getIntake, listIntake, deleteIntake } from "./site-storage";
import {
  batchItemRow,
  cmsRowsOfRecord,
  claimBatchLease,
  finishBatch,
  findBatchByKey,
  getCurrentRecord,
  getRecordAtRevision,
  insertBatch,
  insertEvent,
  insertRecord,
  iso,
  latestItemOutcome,
  claimMediaUpload,
  markMediaAttempt,
  markMediaDeleted,
  markMediaRejected,
  markMediaUploaded,
  parseBatchCounts,
  parseJson,
  readBatch,
  readBatchItems,
  readMediaRow,
  refreshBatchCounts,
  releaseBatchLease,
  resetMediaForRetry,
  stateOfRecord,
  updateBatchItemMedia,
  updateRecordCmsJson,
  uploadedMediaRows,
  upsertBatchItem,
  upsertMediaPending,
  type BatchItemRow,
  type BatchRow,
  type RecordRow,
} from "./store";
import { sourceFromRow } from "./auth";
import type {
  BatchCountsJson,
  BatchMode,
  BatchStatus,
  IngestSource,
  ItemMediaResult,
  ListingState,
  MediaEntry,
  MediaResult,
  UsageBasis,
} from "./types";
import type { CaptureBasis } from "./types";

export type IngestJob =
  | { kind: "ingest-batch"; siteId: string; batchId: string }
  | {
      kind: "ingest-media";
      siteId: string;
      batchId: string;
      itemIndex: number;
      externalId: string;
      revision: number;
    };

export type RunnerDeps = {
  now?: () => number;
  enqueue?: (job: IngestJob, options?: { delaySeconds?: number }) => Promise<unknown>;
  caller?: (database: D1Database, site: SiteRow) => Promise<CallTool>;
  fetch?: typeof fetch;
  /** Report retention candidates without deleting (used by the internal dry-run route). */
  dryRun?: boolean;
};

function nowOf(deps: RunnerDeps): number {
  return deps.now ? deps.now() : Date.now();
}

/** 24-hour media retry window and exponential backoff (seconds). */
export const MEDIA_RETRY_WINDOW_MS = 24 * 60 * 60 * 1000;
/** D1 lease held by one upload worker for a sha; concurrent jobs for the same image defer. */
export const MEDIA_UPLOAD_LEASE_MS = 20 * 1000;
const MEDIA_BACKOFF_SECONDS = [60, 300, 900, 3600, 14400, 43200];

const dryRunHits = new Map<string, number[]>();

function checkDryRunRate(source: string, nowMs: number): boolean {
  const cutoff = nowMs - 60 * 60 * 1000;
  const hits = (dryRunHits.get(source) ?? []).filter((at) => at > cutoff);
  if (hits.length >= 60) {
    dryRunHits.set(source, hits);
    return false;
  }
  hits.push(nowMs);
  dryRunHits.set(source, hits);
  return true;
}

export async function bodyHashOfParsed(parsed: unknown): Promise<string> {
  return sha256Hex(canonicalJson(parsed));
}

export async function sourceByKey(database: D1Database, source: string): Promise<IngestSource | null> {
  const row = await database
    .prepare(
      `SELECT source, token_sha256, allowed_tenants_json, media_allow_hosts_json, scopes_json, status
         FROM ingest_sources WHERE source = ?1`,
    )
    .bind(source)
    .first<Record<string, unknown>>();
  return row ? sourceFromRow(row) : null;
}

export function batchSummary(row: BatchRow): Record<string, unknown> {
  const counts = parseBatchCounts(row);
  return {
    batchId: row.id,
    siteId: row.site_id,
    source: row.source,
    mode: row.mode,
    bodyHash: row.body_hash,
    status: row.status,
    counts,
    coverage: counts.coverage,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
    location: `/api/ingest/v1/sites/${row.site_id}/batches/${row.id}`,
  };
}

export function batchItemResult(row: BatchItemRow): Record<string, unknown> {
  return {
    index: row.item_index,
    externalId: row.external_id,
    revision: row.revision,
    outcome: row.outcome,
    reason: row.reason,
    semanticHash: row.semantic_hash,
    contentHash: row.content_hash,
    writtenRevision: row.written_revision,
    ...(row.current_revision !== null ? { currentRevision: row.current_revision } : {}),
    ...(row.current_semantic_hash !== null ? { currentSemanticHash: row.current_semantic_hash } : {}),
    cms: parseJson<unknown>(row.cms_json, null),
    media: parseJson<unknown>(row.media_json, null),
    warnings: parseJson<string[]>(row.warnings_json, []),
    error: row.error,
  };
}

// ---------------------------------------------------------------------------
// Media planning / coverage helpers
// ---------------------------------------------------------------------------

type EntryPlan = {
  section: "media" | "construction";
  index: number;
  entry: MediaEntry;
  decision: MediaDecision;
};

function planMedia(state: ListingState, source: Pick<IngestSource, "mediaAllowHosts">): EntryPlan[] {
  const plans: EntryPlan[] = [];
  state.media.forEach((entry, index) => {
    plans.push({ section: "media", index, entry, decision: evaluateMediaEntry(entry, "media", source) });
  });
  state.constructionUpdates.forEach((entry, index) => {
    plans.push({ section: "construction", index, entry, decision: evaluateMediaEntry(entry, "construction", source) });
  });
  return plans;
}

type CoverageDetail = {
  withCover: boolean;
  usageBasis?: UsageBasis;
  captureBasis?: CaptureBasis;
  coverReason: string | null;
};

function coverDetail(state: ListingState, plans: EntryPlan[], mediaRows: MediaRowMap): CoverageDetail {
  const coverIndex = state.coverIndex;
  if (coverIndex === null || !Number.isInteger(coverIndex) || coverIndex < 0 || coverIndex >= state.media.length) {
    return { withCover: false, coverReason: null };
  }
  const entry = state.media[coverIndex]!;
  const plan = plans.find((item) => item.section === "media" && item.index === coverIndex);
  const eligible = Boolean(plan?.decision.ok) && isCoverEligible(entry);
  if (!eligible) return { withCover: false, coverReason: "cover_index_not_cover_eligible" };
  const uploaded = mediaRows[entry.sha256];
  if (!uploaded) return { withCover: false, coverReason: null };
  const usageBasis = (plan!.decision as { ok: true; provenance: { basis: UsageBasis } }).provenance.basis;
  const captureBasis = entry.captured_at_basis as CaptureBasis;
  return { withCover: true, usageBasis, captureBasis, coverReason: null };
}

type PreparedMedia = {
  results: MediaResult[];
  mediaRows: MediaRowMap;
  needsJob: boolean;
  cover: CoverageDetail;
};

async function prepareItemMedia(
  database: D1Database,
  siteId: string,
  source: IngestSource,
  state: ListingState,
  nowMs: number,
): Promise<PreparedMedia> {
  const plans = planMedia(state, source);
  const results: MediaResult[] = [];
  let needsJob = false;
  for (const plan of plans) {
    const entry = plan.entry;
    if (!plan.decision.ok) {
      results.push({ order: entry.order, sha256: entry.sha256, outcome: "rejected", reason: plan.decision.reason });
      continue;
    }
    const before = await readMediaRow(database, siteId, source.source, entry.sha256);
    const alreadyUploaded = before?.status === "uploaded" && Boolean(before.media_id) && Boolean(before.storage_key);
    await upsertMediaPending(database, {
      siteId,
      source: source.source,
      sha256: entry.sha256,
      mime: entry.mime,
      width: entry.width,
      height: entry.height,
      filename: null,
      sourcePage: entry.source_page,
      capturedAt: entry.captured_at,
      capturedAtBasis: entry.captured_at_basis,
      usageProvenance: plan.decision.entry.usage_provenance,
      alt: entry.alt,
      caption: entry.caption,
      nowMs,
    });
    if (alreadyUploaded) {
      results.push({
        order: entry.order,
        sha256: entry.sha256,
        outcome: "already_present",
        reason: null,
        mediaId: before!.media_id ?? undefined,
        storageKey: before!.storage_key ?? undefined,
      });
    } else {
      needsJob = true;
      results.push({ order: entry.order, sha256: entry.sha256, outcome: "pending", reason: null });
    }
  }
  const mediaRows = await uploadedMediaRows(database, siteId, source.source);
  const cover = coverDetail(state, plans, mediaRows);
  return { results, mediaRows, needsJob, cover };
}

function mediaResultOf(prepared: PreparedMedia, needsJob: boolean): ItemMediaResult {
  return {
    status: needsJob ? "pending" : "complete",
    results: prepared.results,
  };
}

// ---------------------------------------------------------------------------
// Replacement verification and overwrite diff
// ---------------------------------------------------------------------------

async function verifiedReplacement(
  database: D1Database,
  siteId: string,
  source: string,
  externalId: string,
  replacement: string | null | undefined,
): Promise<string | null> {
  if (!replacement || replacement === externalId) return null;
  const target = await getCurrentRecord(database, siteId, source, replacement);
  if (!target || target.withdrawn !== 0) return null;
  return replacement;
}

function collectChangedPaths(previous: unknown, next: unknown, prefix: string, out: string[], depth = 0): void {
  if (out.length >= 200 || depth > 8) return;
  if (previous === next) return;
  if (Array.isArray(previous) && Array.isArray(next)) {
    if (JSON.stringify(previous) !== JSON.stringify(next)) out.push(prefix);
    return;
  }
  if (isRecord(previous) && isRecord(next)) {
    const keys = new Set([...Object.keys(previous), ...Object.keys(next)]);
    for (const key of keys) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (!(key in previous) || !(key in next)) {
        out.push(path);
        continue;
      }
      collectChangedPaths(previous[key], next[key], path, out, depth + 1);
    }
    return;
  }
  out.push(prefix || "$");
}

function overwritePaths(previous: ListingState | null, next: ListingState): string[] {
  if (!previous) return [];
  const paths: string[] = [];
  for (const key of ["withdrawn", "replacementSourceId", "facts", "copy", "media", "coverIndex", "constructionUpdates"] as const) {
    collectChangedPaths(previous[key], next[key], key, paths);
  }
  return paths;
}

// ---------------------------------------------------------------------------
// Dry run
// ---------------------------------------------------------------------------

export type DryRunReceipt = {
  index: number;
  externalId: string;
  outcome: "accepted" | "noop" | "stale" | "conflict" | "invalid" | "withdrawn";
  wouldWriteRevision: number | null;
  semanticHash: string | null;
  reason: string | null;
  warnings: string[];
  media: { order: number; sha256: string; outcome: "accepted" | "rejected"; reason: string | null }[];
};

function cachedPlaceIndex(getCall: () => Promise<CallTool>): () => Promise<Set<string> | null> {
  let pending: Promise<Set<string> | null> | null = null;
  return () => {
    if (!pending) {
      pending = getCall()
        .then((call) => loadSitePlaceIdentifiers(call))
        .catch(() => null);
    }
    return pending;
  };
}

async function placeIdWarnings(
  state: ListingState,
  placeIndex: () => Promise<Set<string> | null>,
): Promise<string[]> {
  const placeId = state.facts.placeId;
  if (typeof placeId !== "string" || !placeId.trim()) return [];
  const identifiers = await placeIndex();
  if (identifiers === null) return [];
  return identifiers.has(placeId.trim()) ? [] : [UNKNOWN_PLACE_ID_WARNING];
}

function metadataOfRaw(raw: unknown): { externalId: string; revision: number } {
  if (!isRecord(raw)) return { externalId: "", revision: 0 };
  const externalId = typeof raw.externalId === "string" ? raw.externalId.slice(0, 200) : "";
  const revision = typeof raw.revision === "number" && Number.isInteger(raw.revision) && raw.revision > 0 ? raw.revision : 0;
  return { externalId, revision };
}

function mediaReceipts(state: ListingState, source: Pick<IngestSource, "mediaAllowHosts">): DryRunReceipt["media"] {
  const plans = planMedia(state, source);
  return plans.map((plan) =>
    plan.decision.ok
      ? { order: plan.entry.order, sha256: plan.entry.sha256, outcome: "accepted" as const, reason: null }
      : { order: plan.entry.order, sha256: plan.entry.sha256, outcome: "rejected" as const, reason: plan.decision.reason },
  );
}

function titleProblem(state: ListingState, previousRows: Record<string, string> | null): string | null {
  const locales = new Set<string>([...Object.keys(previousRows ?? {}), ...Object.keys(state.copy)]);
  if (!locales.size) return "title_required";
  for (const locale of locales) {
    const title = state.copy[locale]?.title;
    if (typeof title !== "string" || !title.trim()) return "title_required";
  }
  return null;
}

export async function dryRunBatch(
  database: D1Database,
  source: IngestSource,
  site: SiteRow,
  envelope: { mode: BatchMode; items: unknown[]; sentAt: string },
  bodyHash: string,
  deps: Pick<RunnerDeps, "caller"> = {},
): Promise<Record<string, unknown>> {
  const mode = envelope.mode as Exclude<BatchMode, "reconcile">;
  const receipts: DryRunReceipt[] = [];
  let callPromise: Promise<CallTool> | null = null;
  const getCall = (): Promise<CallTool> => {
    if (!callPromise) callPromise = callerFor(database, site, deps as RunnerDeps);
    return callPromise;
  };
  const placeIndex = cachedPlaceIndex(getCall);
  const identityCache: ListingIdentityCache = new Map();
  for (const [index, raw] of envelope.items.entries()) {
    const meta = metadataOfRaw(raw);
    try {
      const parsed = parseItem(raw, mode);
      const semanticHash = await semanticItemHash(parsed.declared);
      const current = await getCurrentRecord(database, site.id, source.source, parsed.externalId);
      if (parsed.tombstone) {
        if (!current) {
          receipts.push({ index, externalId: parsed.externalId, outcome: "invalid", wouldWriteRevision: null, semanticHash, reason: "item_not_found", warnings: [], media: [] });
          continue;
        }
        const receipt = compareRevision(parsed.revision, semanticHash, current, "withdrawn");
        receipts.push({
          index,
          externalId: parsed.externalId,
          outcome: receipt.outcome === "accepted" ? "withdrawn" : receipt.outcome,
          wouldWriteRevision: receipt.outcome === "accepted" ? parsed.revision : null,
          semanticHash,
          reason: receipt.reason,
          warnings: [],
          media: [],
        });
        continue;
      }
      const currentState = current ? stateOfRecord(current) : null;
      const state = mode === "patch" ? mergePatchState(currentState, parsed) : buildReplaceState(parsed);
      if (mode === "patch" && !current) {
        receipts.push({ index, externalId: parsed.externalId, outcome: "invalid", wouldWriteRevision: null, semanticHash, reason: "item_not_found", warnings: [], media: [] });
        continue;
      }
      const titleError = titleProblem(state, current ? cmsRowsOfRecord(current) : null);
      if (titleError) {
        receipts.push({ index, externalId: parsed.externalId, outcome: "invalid", wouldWriteRevision: null, semanticHash, reason: titleError, warnings: [], media: [] });
        continue;
      }
      const comparison = compareRevision(parsed.revision, semanticHash, current);
      let rowWarnings: string[] = [];
      if (comparison.outcome === "accepted") {
        const previousRows = current ? cmsRowsOfRecord(current) : null;
        const locales = [...new Set([...Object.keys(previousRows ?? {}), ...Object.keys(state.copy)])].sort((a, b) =>
          a === "en" ? -1 : b === "en" ? 1 : a === "es" ? -1 : b === "es" ? 1 : a.localeCompare(b),
        );
        let conflict: SiteWriteError | null = null;
        try {
          conflict = await listingIdentityConflict(
            await getCall(),
            parsed.externalId,
            source.source,
            locales,
            previousRows,
            identityCache,
          );
        } catch {
          // Dry run stays advisory if the site's listing read is unavailable.
          conflict = null;
        }
        if (conflict) {
          receipts.push({
            index,
            externalId: parsed.externalId,
            outcome: "conflict",
            wouldWriteRevision: null,
            semanticHash,
            reason: mapSiteWriteError(conflict),
            warnings: [],
            media: mediaReceipts(state, source),
          });
          continue;
        }
        try {
          rowWarnings = await listingWriteWarningsForItem(await getCall(), state, {
            source,
            previousRows,
            mode: mode === "patch" ? "patch" : mode === "backfill" ? "backfill" : "replace",
            identityCache,
          });
        } catch {
          // Warnings are advisory; an unreadable site row never fails a dry run.
          rowWarnings = [];
        }
      }
      const warnings = comparison.outcome === "accepted" ? [...rowWarnings, ...(await placeIdWarnings(state, placeIndex))] : [];
      receipts.push({
        index,
        externalId: parsed.externalId,
        outcome: comparison.outcome,
        wouldWriteRevision: comparison.outcome === "accepted" ? parsed.revision : null,
        semanticHash,
        reason: comparison.reason,
        warnings,
        media: mediaReceipts(state, source),
      });
    } catch (error) {
      const reason = error instanceof IngestValidationError ? error.reason : "invalid_item";
      receipts.push({
        index,
        externalId: meta.externalId,
        outcome: "invalid",
        wouldWriteRevision: null,
        semanticHash: null,
        reason,
        warnings: [],
        media: [],
      });
    }
  }
  return {
    dryRun: true,
    siteId: site.id,
    source: source.source,
    mode: envelope.mode,
    bodyHash,
    items: receipts,
  };
}

function compareRevision(
  revision: number,
  semanticHash: string,
  current: RecordRow | null,
  acceptedOutcome: "accepted" | "withdrawn" = "accepted",
): { outcome: "accepted" | "withdrawn" | "noop" | "stale" | "conflict"; reason: string | null } {
  if (!current) return { outcome: acceptedOutcome, reason: null };
  if (revision < current.revision) return { outcome: "stale", reason: `current_revision:${current.revision}` };
  if (revision === current.revision) {
    if (semanticHash === current.semantic_hash) return { outcome: "noop", reason: null };
    return { outcome: "conflict", reason: `current_revision:${current.revision}` };
  }
  return { outcome: acceptedOutcome, reason: null };
}

// ---------------------------------------------------------------------------
// Reconcile
// ---------------------------------------------------------------------------

export async function reconcileBatch(
  database: D1Database,
  source: IngestSource,
  site: SiteRow,
  envelope: { items: unknown[] },
  nowMs: number,
): Promise<Record<string, unknown>> {
  const digestItems: { externalId: string; revision: number; semanticHash: string }[] = [];
  for (const raw of envelope.items) {
    const parsed = parseReconcileItem(raw);
    if (parsed.semanticHash) {
      digestItems.push(parsed);
    } else {
      // A full listing without media/copy is accepted and hashed the same way as its item.
      const item = parseItem(raw, "replace");
      digestItems.push({
        externalId: item.externalId,
        revision: item.revision,
        semanticHash: await semanticItemHash(item.declared),
      });
    }
  }
  const report = {
    siteId: site.id,
    source: source.source,
    generatedAt: iso(nowMs),
    counts: { digestItems: digestItems.length, platformItems: 0, matching: 0, missing: 0, stale: 0, ahead: 0, extra: 0 },
    missing: [] as { externalId: string; revision: number }[],
    stale: [] as { externalId: string; digestRevision: number; platformRevision: number }[],
    ahead: [] as { externalId: string; digestRevision: number; platformRevision: number }[],
    extra: [] as { externalId: string; platformRevision: number; availability: string | null }[],
  };
  const digestMap = new Map(digestItems.map((item) => [item.externalId, item]));
  for (const item of digestItems) {
    const current = await getCurrentRecord(database, site.id, source.source, item.externalId);
    if (!current) {
      report.missing.push({ externalId: item.externalId, revision: item.revision });
    } else if (item.revision > current.revision) {
      report.stale.push({ externalId: item.externalId, digestRevision: item.revision, platformRevision: current.revision });
    } else if (item.revision < current.revision) {
      report.ahead.push({ externalId: item.externalId, digestRevision: item.revision, platformRevision: current.revision });
    } else if (item.semanticHash !== current.semantic_hash) {
      report.stale.push({ externalId: item.externalId, digestRevision: item.revision, platformRevision: current.revision });
    } else {
      report.counts.matching += 1;
    }
  }
  const platformLatest = await database
    .prepare(
      `SELECT r.external_id, r.revision, r.availability
         FROM ingest_records r
        WHERE r.site_id = ?1 AND r.source = ?2
          AND r.revision = (
            SELECT MAX(r2.revision) FROM ingest_records r2
             WHERE r2.site_id = r.site_id AND r2.source = r.source AND r2.external_id = r.external_id
          )`,
    )
    .bind(site.id, source.source)
    .all<{ external_id: string; revision: number; availability: string | null }>();
  for (const row of platformLatest.results ?? []) {
    report.counts.platformItems += 1;
    if (!digestMap.has(row.external_id)) {
      report.extra.push({
        externalId: row.external_id,
        platformRevision: row.revision,
        availability: row.availability,
      });
    }
  }
  report.counts.missing = report.missing.length;
  report.counts.stale = report.stale.length;
  report.counts.ahead = report.ahead.length;
  report.counts.extra = report.extra.length;
  return { report };
}

// ---------------------------------------------------------------------------
// Submit batch
// ---------------------------------------------------------------------------

export class IngestRateLimitError extends Error {
  constructor(
    readonly reason: string,
    readonly retryAfterSeconds: number,
  ) {
    super(reason);
    this.name = "IngestRateLimitError";
  }
}

export async function checkBatchRate(
  database: D1Database,
  siteId: string,
  source: string,
  mode: BatchMode,
  nowMs: number,
): Promise<void> {
  if (mode === "reconcile") return;
  if (mode === "backfill") {
    const active = await database
      .prepare("SELECT COUNT(*) AS n FROM ingest_batches WHERE site_id = ?1 AND source = ?2 AND mode = 'backfill' AND status IN ('queued', 'processing')")
      .bind(siteId, source)
      .first<{ n: number }>();
    if ((active?.n ?? 0) >= 1) throw new IngestRateLimitError("backfill_in_progress", 60);
  }
  const cutoff = iso(nowMs - 60 * 60 * 1000);
  const limit = mode === "backfill" ? 4 : 1;
  const rows = await database
    .prepare(
      mode === "backfill"
        ? "SELECT created_at FROM ingest_batches WHERE site_id = ?1 AND source = ?2 AND mode = 'backfill' AND created_at >= ?3 ORDER BY created_at ASC"
        : "SELECT created_at FROM ingest_batches WHERE site_id = ?1 AND source = ?2 AND mode IN ('replace', 'patch') AND created_at >= ?3 ORDER BY created_at ASC",
    )
    .bind(siteId, source, cutoff)
    .all<{ created_at: string }>();
  const list = rows.results ?? [];
  if (list.length >= limit) {
    const oldest = Date.parse(list[0]!.created_at);
    const retryAfter = Math.max(1, Math.ceil((oldest + 60 * 60 * 1000 - nowMs) / 1000));
    throw new IngestRateLimitError(mode === "backfill" ? "backfill_rate_limited" : "rate_limited", retryAfter);
  }
}

export type SubmitContext = {
  database: D1Database;
  source: IngestSource;
  site: SiteRow;
  envelope: { apiVersion: number; mode: BatchMode; sentAt: string; dryRun: boolean; items: unknown[] };
  rawText: string;
  bodyHash: string;
  bodyBytes: number;
  dryRunQuery: boolean;
  deps: RunnerDeps;
};

export async function submitBatch(context: SubmitContext): Promise<{ status: number; body: Record<string, unknown> }> {
  const { database, source, site, envelope, rawText, bodyHash, bodyBytes, deps } = context;
  const nowMs = nowOf(deps);
  if (envelope.mode === "reconcile") {
    const report = await reconcileBatch(database, source, site, envelope, nowMs);
    return { status: 200, body: report };
  }
  if (envelope.dryRun || context.dryRunQuery) {
    if (!checkDryRunRate(source.source, nowMs)) {
      return { status: 429, body: { error: "dry_run_rate_limited", retryAfter: 60 } };
    }
    const receipts = await dryRunBatch(database, source, site, envelope, bodyHash, deps);
    return { status: 200, body: receipts };
  }
  const existing = await findBatchByKey(database, site.id, source.source, envelope.mode, bodyHash);
  if (existing) return { status: 200, body: batchSummary(existing) };

  await checkBatchRate(database, site.id, source.source, envelope.mode, nowMs);

  const batchId = `ing_${crypto.randomUUID().replace(/-/g, "")}`;
  const keys = evidenceKeys(site.id, source.source);
  const bodyKey = keys.batch(batchId);
  await putEvidenceText(bodyKey, rawText);
  const createdAt = iso(nowMs);
  const row: BatchRow = {
    id: batchId,
    source: source.source,
    site_id: site.id,
    customer_id: site.customer_id,
    mode: envelope.mode,
    body_hash: bodyHash,
    body_r2_key: bodyKey,
    body_bytes: bodyBytes,
    status: "queued",
    counts_json: JSON.stringify({
      received: envelope.items.length,
      accepted: 0,
      noop: 0,
      stale: 0,
      conflict: 0,
      invalid: 0,
      withdrawn: 0,
      media_pending: 0,
      media_failed: 0,
      coverage: {
        listings: 0,
        withCover: 0,
        awaitingPhotos: 0,
        unknownPlaceId: 0,
        locationDowngrade: 0,
        fieldClearedOnAdopt: 0,
        withCoverByBasis: { usage: emptyCoverageCounts(), capturedAt: emptyCaptureCounts() },
      },
    }),
    created_at: createdAt,
    updated_at: createdAt,
    completed_at: null,
    lease_owner: null,
    lease_expires_at: null,
    attempts: 0,
  };
  try {
    await insertBatch(database, row);
  } catch (error) {
    const replay = await findBatchByKey(database, site.id, source.source, envelope.mode, bodyHash);
    if (replay) return { status: 200, body: batchSummary(replay) };
    throw error;
  }
  if (deps.enqueue) {
    await deps.enqueue({ kind: "ingest-batch", siteId: site.id, batchId });
  }
  return {
    status: 202,
    body: {
      batchId,
      siteId: site.id,
      source: source.source,
      mode: envelope.mode,
      bodyHash,
      status: "queued",
      counts: { received: envelope.items.length },
      location: `/api/ingest/v1/sites/${site.id}/batches/${batchId}`,
    },
  };
}

// ---------------------------------------------------------------------------
// Batch worker
// ---------------------------------------------------------------------------

function errorReason(error: unknown, fallback: string): string {
  if (error instanceof IngestValidationError) return error.reason;
  return fallback;
}

async function callerFor(database: D1Database, site: SiteRow, deps: RunnerDeps): Promise<CallTool> {
  if (deps.caller) return deps.caller(database, site);
  return callerForSite(database, site);
}

const SITE_WRITE_CONFLICT_CODES = new Set(["OTHER_SOURCE_CONFLICT", "LEGACY_ROW_AMBIGUOUS", "IDENTITY_CONFLICT"]);

function isSiteWriteConflict(error: SiteWriteError): boolean {
  return SITE_WRITE_CONFLICT_CODES.has(error.code.toUpperCase());
}

function mapSiteWriteError(error: SiteWriteError): string {
  const code = error.code.toUpperCase();
  if (code === "OTHER_SOURCE_CONFLICT") return "other_source_conflict";
  if (code === "LEGACY_ROW_AMBIGUOUS") return "legacy_row_ambiguous";
  if (code === "IDENTITY_CONFLICT") return "identity_conflict";
  if (code === "ITEM_NOT_FOUND") return "item_not_found";
  if (code === "TITLE_REQUIRED") return "title_required";
  if (code === "NO_SITE_TOKEN") return "site_token_missing";
  return "cms_write_failed";
}

async function evidenceForAccepted(
  siteId: string,
  source: string,
  state: ListingState,
  semanticHash: string,
  contentHash: string,
  parsedDeclared: Record<string, unknown>,
  meta: {
    revision: number;
    observedAt: string;
    acceptedAt: string;
    availability: string | null;
    withdrawnAt: string | null;
    replacementSourceId: string | null;
    adoptedLegacyRow?: AdoptedLegacyRows;
  },
): Promise<string> {
  const keys = evidenceKeys(siteId, source);
  const year = meta.acceptedAt.slice(0, 4);
  const month = meta.acceptedAt.slice(5, 7);
  const key = keys.revision(year, month, semanticHash);
  await putEvidenceJson(key, {
    schemaVersion: 1,
    siteId,
    source,
    externalId: state.externalId,
    revision: meta.revision,
    semanticHash,
    contentHash,
    observedAt: meta.observedAt,
    acceptedAt: meta.acceptedAt,
    availability: meta.availability,
    withdrawn: state.withdrawn,
    withdrawnAt: meta.withdrawnAt,
    replacementSourceId: meta.replacementSourceId,
    ...(meta.adoptedLegacyRow && Object.keys(meta.adoptedLegacyRow).length
      ? { adopted_legacy_row: meta.adoptedLegacyRow }
      : {}),
    state,
    declared: parsedDeclared,
  });
  return key;
}

export async function runIngestBatchJob(
  database: D1Database,
  batchId: string,
  deps: RunnerDeps = {},
): Promise<void> {
  const batch = await readBatch(database, batchId);
  if (!batch) return;
  const owner = `batch_${crypto.randomUUID()}`;
  const nowMs = nowOf(deps);
  if (!(await claimBatchLease(database, batchId, owner, nowMs))) return;
  try {
    const source = await sourceByKey(database, batch.source);
    const site = await readSiteById(database, batch.site_id);
    if (!source || !site) {
      const counts = parseBatchCounts(batch);
      await finishBatch(database, batchId, "failed", counts, nowOf(deps));
      return;
    }
    const rawText = batch.body_r2_key ? await getEvidenceText(batch.body_r2_key) : null;
    if (!rawText) throw new Error("batch body evidence missing");
    let envelope: { mode: BatchMode; items: unknown[]; sentAt: string };
    try {
      const parsedRaw = JSON.parse(rawText) as unknown;
      const parsed = parseBatchEnvelope(parsedRaw);
      envelope = { mode: parsed.mode, items: parsed.items, sentAt: parsed.sentAt };
    } catch (error) {
      const counts = parseBatchCounts(batch);
      counts.invalid = counts.received;
      await finishBatch(database, batchId, "failed", counts, nowOf(deps));
      return;
    }
    const existing = new Map<number, BatchItemRow>();
    for (const item of await readBatchItems(database, batchId)) existing.set(item.item_index, item);
    const mode = envelope.mode as Exclude<BatchMode, "reconcile">;
    const newlyEnqueued = new Set<number>();
    let call: CallTool | null = null;
    const getCall = async (): Promise<CallTool> => {
      if (!call) call = await callerFor(database, site, deps);
      return call;
    };
    const placeIndex = cachedPlaceIndex(getCall);
    const identityCache: ListingIdentityCache = new Map();
    const writeMode: ListingWriteMode = mode === "patch" ? "patch" : mode === "backfill" ? "backfill" : "replace";

    for (const [index, raw] of envelope.items.entries()) {
      if (existing.has(index)) continue;
      const meta = metadataOfRaw(raw);
      const itemNowMs = nowOf(deps);
      let parsed;
      try {
        parsed = parseItem(raw, mode);
      } catch (error) {
        const reason = errorReason(error, "invalid_item");
        await upsertBatchItem(database, {
          batchId,
          index,
          externalId: meta.externalId,
          revision: meta.revision,
          outcome: "invalid",
          reason,
          error: error instanceof Error ? error.message : null,
          nowMs: itemNowMs,
        });
        continue;
      }
      const semanticHash = await semanticItemHash(parsed.declared);
      const current = await getCurrentRecord(database, batch.site_id, source.source, parsed.externalId);
      const currentState = current ? stateOfRecord(current) : null;

      if (parsed.tombstone) {
        const comparison = compareRevision(parsed.revision, semanticHash, current);
        if (comparison.outcome !== "accepted") {
          await upsertBatchItem(database, {
            batchId,
            index,
            externalId: parsed.externalId,
            revision: parsed.revision,
            semanticHash,
            outcome: comparison.outcome,
            reason: comparison.reason,
            currentRevision: current?.revision ?? null,
            currentSemanticHash: current?.semantic_hash ?? null,
            nowMs: itemNowMs,
          });
          continue;
        }
        if (!current || !currentState) {
          await upsertBatchItem(database, {
            batchId,
            index,
            externalId: parsed.externalId,
            revision: parsed.revision,
            semanticHash,
            outcome: "invalid",
            reason: "item_not_found",
            nowMs: itemNowMs,
          });
          continue;
        }
        const state = cloneJson(currentState);
        state.externalId = parsed.externalId;
        state.revision = parsed.revision;
        state.withdrawn = true;
        state.replacementSourceId = await verifiedReplacement(
          database,
          batch.site_id,
          source.source,
          parsed.externalId,
          parsed.replacementSourceId ?? null,
        );
        const acceptedAt = iso(itemNowMs);
        const contentHash = await contentHashOf(state);
        let cms: { listingId: string; rows: Record<string, string>; adoptions?: AdoptedLegacyRows };
        try {
          cms = await writeListingToSite(await getCall(), state, {
            source,
            mediaRows: await uploadedMediaRows(database, batch.site_id, source.source),
            previousRows: current ? cmsRowsOfRecord(current) : null,
            tombstone: true,
            withdrawnAt: acceptedAt,
            mode: writeMode,
          });
        } catch (error) {
          if (error instanceof SiteWriteError) {
            await upsertBatchItem(database, {
              batchId,
              index,
              externalId: parsed.externalId,
              revision: parsed.revision,
              semanticHash,
              contentHash,
              outcome: "invalid",
              reason: mapSiteWriteError(error),
              error: error.message,
              nowMs: itemNowMs,
            });
            continue;
          }
          throw error;
        }
        const payloadKey = await evidenceForAccepted(
          batch.site_id,
          source.source,
          state,
          semanticHash,
          contentHash,
          parsed.declared,
          {
            revision: parsed.revision,
            observedAt: envelope.sentAt,
            acceptedAt,
            availability: state.facts.availability,
            withdrawnAt: acceptedAt,
            replacementSourceId: state.replacementSourceId,
          },
        );
        await insertRecord(database, {
          site_id: batch.site_id,
          source: source.source,
          external_id: parsed.externalId,
          revision: parsed.revision,
          semantic_hash: semanticHash,
          content_hash: contentHash,
          state_json: JSON.stringify(state),
          cms_json: JSON.stringify(cms),
          observed_at: envelope.sentAt,
          accepted_at: acceptedAt,
          availability: state.facts.availability,
          withdrawn: 1,
          withdrawn_at: acceptedAt,
          replacement_source_id: state.replacementSourceId,
          payload_r2_key: payloadKey,
        });
        await insertEvent(database, {
          siteId: batch.site_id,
          source: source.source,
          externalId: parsed.externalId,
          revision: parsed.revision,
          semanticHash,
          contentHash,
          event: "withdrawn",
          availability: state.facts.availability,
          observedAt: envelope.sentAt,
          acceptedAt,
          payloadR2Key: payloadKey,
          detail: { previousRevision: current.revision, previousSemanticHash: current.semantic_hash },
        });
        await upsertBatchItem(database, {
          batchId,
          index,
          externalId: parsed.externalId,
          revision: parsed.revision,
          semanticHash,
          contentHash,
          outcome: "withdrawn",
          reason: null,
          writtenRevision: parsed.revision,
          currentRevision: current.revision,
          currentSemanticHash: current.semantic_hash,
          cms,
          media: { status: "complete", results: [] },
          coverage: { withCover: false },
          nowMs: itemNowMs,
        });
        continue;
      }

      let state: ListingState;
      try {
        state = mode === "patch" ? mergePatchState(currentState, parsed) : buildReplaceState(parsed);
      } catch (error) {
        const reason = errorReason(error, "invalid_item");
        await upsertBatchItem(database, {
          batchId,
          index,
          externalId: parsed.externalId,
          revision: parsed.revision,
          semanticHash,
          outcome: "invalid",
          reason,
          error: error instanceof Error ? error.message : null,
          nowMs: itemNowMs,
        });
        continue;
      }
      if (mode === "patch" && !current) {
        await upsertBatchItem(database, {
          batchId,
          index,
          externalId: parsed.externalId,
          revision: parsed.revision,
          semanticHash,
          outcome: "invalid",
          reason: "item_not_found",
          nowMs: itemNowMs,
        });
        continue;
      }
      const titleError = titleProblem(state, current ? cmsRowsOfRecord(current) : null);
      if (titleError) {
        await upsertBatchItem(database, {
          batchId,
          index,
          externalId: parsed.externalId,
          revision: parsed.revision,
          semanticHash,
          outcome: "invalid",
          reason: titleError,
          nowMs: itemNowMs,
        });
        continue;
      }
      if (state.replacementSourceId) {
        state.replacementSourceId = await verifiedReplacement(
          database,
          batch.site_id,
          source.source,
          parsed.externalId,
          state.replacementSourceId,
        );
      }
      const comparison = compareRevision(parsed.revision, semanticHash, current);
      if (comparison.outcome !== "accepted") {
        await upsertBatchItem(database, {
          batchId,
          index,
          externalId: parsed.externalId,
          revision: parsed.revision,
          semanticHash,
          outcome: comparison.outcome,
          reason: comparison.reason,
          currentRevision: current?.revision ?? null,
          currentSemanticHash: current?.semantic_hash ?? null,
          nowMs: itemNowMs,
        });
        continue;
      }

      const prepared = await prepareItemMedia(database, batch.site_id, source, state, itemNowMs);
      const mediaResult = mediaResultOf(prepared, prepared.needsJob);
      let cms: { listingId: string; rows: Record<string, string>; adoptions?: AdoptedLegacyRows; warnings?: string[] };
      try {
        cms = await writeListingToSite(await getCall(), state, {
          source,
          mediaRows: prepared.mediaRows,
          previousRows: current ? cmsRowsOfRecord(current) : null,
          tombstone: false,
          withdrawnAt: null,
          mode: writeMode,
          presentFacts: mode === "patch" ? (parsed.facts ? parsed.facts.value : undefined) : undefined,
          identityCache,
        });
      } catch (error) {
        if (error instanceof SiteWriteError) {
          await upsertBatchItem(database, {
            batchId,
            index,
            externalId: parsed.externalId,
            revision: parsed.revision,
            semanticHash,
            outcome: isSiteWriteConflict(error) ? "conflict" : "invalid",
            reason: mapSiteWriteError(error),
            error: error.message,
            nowMs: itemNowMs,
          });
          continue;
        }
        throw error;
      }
      const acceptedAt = iso(itemNowMs);
      const contentHash = await contentHashOf(state);
      const payloadKey = await evidenceForAccepted(
        batch.site_id,
        source.source,
        state,
        semanticHash,
        contentHash,
        parsed.declared,
        {
          revision: parsed.revision,
          observedAt: envelope.sentAt,
          acceptedAt,
          availability: state.facts.availability,
          withdrawnAt: null,
          replacementSourceId: state.replacementSourceId,
          adoptedLegacyRow: cms.adoptions,
        },
      );
      await insertRecord(database, {
        site_id: batch.site_id,
        source: source.source,
        external_id: parsed.externalId,
        revision: parsed.revision,
        semantic_hash: semanticHash,
        content_hash: contentHash,
        state_json: JSON.stringify(state),
        cms_json: JSON.stringify(cms),
        observed_at: envelope.sentAt,
        accepted_at: acceptedAt,
        availability: state.facts.availability,
        withdrawn: 0,
        withdrawn_at: null,
        replacement_source_id: state.replacementSourceId,
        payload_r2_key: payloadKey,
      });
      const eventType = current ? (current.withdrawn ? "restored" : "overwritten") : "accepted";
      const adoptedLegacyRow = cms.adoptions && Object.keys(cms.adoptions).length ? cms.adoptions : undefined;
      await insertEvent(database, {
        siteId: batch.site_id,
        source: source.source,
        externalId: parsed.externalId,
        revision: parsed.revision,
        semanticHash,
        contentHash,
        event: eventType,
        availability: state.facts.availability,
        observedAt: envelope.sentAt,
        acceptedAt,
        payloadR2Key: payloadKey,
        detail: current
          ? {
              previousRevision: current.revision,
              previousSemanticHash: current.semantic_hash,
              overwrittenFields: overwritePaths(currentState, state),
              replacementSourceId: state.replacementSourceId,
              ...(adoptedLegacyRow ? { adopted_legacy_row: adoptedLegacyRow } : {}),
            }
          : {
              replacementSourceId: state.replacementSourceId,
              ...(adoptedLegacyRow ? { adopted_legacy_row: adoptedLegacyRow } : {}),
            },
      });
      const warnings = [...(cms.warnings ?? []), ...(await placeIdWarnings(state, placeIndex))];
      await upsertBatchItem(database, {
        batchId,
        index,
        externalId: parsed.externalId,
        revision: parsed.revision,
        semanticHash,
        contentHash,
        outcome: "accepted",
        reason: prepared.cover.coverReason,
        warnings,
        writtenRevision: parsed.revision,
        currentRevision: current?.revision ?? null,
        currentSemanticHash: current?.semantic_hash ?? null,
        cms,
        media: mediaResult,
        coverage: prepared.cover,
        nowMs: itemNowMs,
      });
      if (prepared.needsJob && deps.enqueue) {
        newlyEnqueued.add(index);
        await deps.enqueue({
          kind: "ingest-media",
          siteId: batch.site_id,
          batchId,
          itemIndex: index,
          externalId: parsed.externalId,
          revision: parsed.revision,
        });
      }
    }

    // Resume: accepted rows with pending media that have not been enqueued in this run.
    const allItems = await readBatchItems(database, batchId);
    if (deps.enqueue) {
      for (const item of allItems) {
        if (newlyEnqueued.has(item.item_index)) continue;
        if (item.outcome !== "accepted") continue;
        const media = parseJson<ItemMediaResult | null>(item.media_json, null);
        if (media?.status !== "pending" && media?.status !== "partial") continue;
        await deps.enqueue({
          kind: "ingest-media",
          siteId: batch.site_id,
          batchId,
          itemIndex: item.item_index,
          externalId: item.external_id,
          revision: item.written_revision ?? item.revision,
        });
      }
    }
    await refreshBatchCounts(database, batchId, { nowMs: nowOf(deps), completed: true });
  } catch (error) {
    await releaseBatchLease(database, batchId, nowOf(deps));
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Media worker
// ---------------------------------------------------------------------------

function retryDelayMs(attempts: number, retryAfterSeconds?: number): number {
  const base = MEDIA_BACKOFF_SECONDS[Math.min(attempts, MEDIA_BACKOFF_SECONDS.length - 1)]! * 1000;
  if (retryAfterSeconds !== undefined && Number.isFinite(retryAfterSeconds)) {
    return Math.max(base, retryAfterSeconds * 1000);
  }
  return base;
}

function mediaRowKey(section: "media" | "construction", index: number): string {
  return `${section}:${index}`;
}

export async function runIngestMediaJob(
  database: D1Database,
  job: Extract<IngestJob, { kind: "ingest-media" }>,
  deps: RunnerDeps = {},
): Promise<void> {
  const batch = await readBatch(database, job.batchId);
  if (!batch) return;
  const item = await batchItemRow(database, job.batchId, job.itemIndex);
  if (!item) return;
  if (item.outcome !== "accepted" && item.outcome !== "media_failed") return;
  const record = await getRecordAtRevision(database, job.siteId, batch.source, job.externalId, job.revision);
  if (!record) return;
  const state = stateOfRecord(record);
  if (state.withdrawn) return;
  const source = await sourceByKey(database, batch.source);
  const site = await readSiteById(database, job.siteId);
  if (!source || !site) return;
  const plans = planMedia(state, source);
  const results = new Map<string, MediaResult>();
  let pendingCount = 0;
  let failedCount = 0;
  let nextDelayMs: number | null = null;
  let call: CallTool | null = null;
  const getCall = async (): Promise<CallTool> => {
    if (!call) call = await callerFor(database, site, deps);
    return call;
  };
  const fetcher = deps.fetch ?? fetch;

  for (const plan of plans) {
    const key = mediaRowKey(plan.section, plan.index);
    const entry = plan.entry;
    if (!plan.decision.ok) {
      results.set(key, { order: entry.order, sha256: entry.sha256, outcome: "rejected", reason: plan.decision.reason });
      continue;
    }
    const row = await readMediaRow(database, job.siteId, source.source, entry.sha256);
    if (!row) {
      results.set(key, { order: entry.order, sha256: entry.sha256, outcome: "rejected", reason: "media_original_missing" });
      continue;
    }
    if (row.status === "uploaded" && row.media_id && row.storage_key) {
      results.set(key, {
        order: entry.order,
        sha256: entry.sha256,
        outcome: "already_present",
        reason: null,
        mediaId: row.media_id,
        storageKey: row.storage_key,
      });
      continue;
    }
    if (row.status === "rejected") {
      results.set(key, { order: entry.order, sha256: entry.sha256, outcome: "rejected", reason: row.last_error ?? "media_rejected" });
      continue;
    }
    if (row.status === "failed") {
      failedCount += 1;
      results.set(key, { order: entry.order, sha256: entry.sha256, outcome: "failed", reason: row.last_error ?? "media_failed" });
      continue;
    }
    const nowMs = nowOf(deps);
    if (row.next_attempt_at) {
      const nextAt = Date.parse(row.next_attempt_at);
      if (Number.isFinite(nextAt) && nextAt > nowMs) {
        pendingCount += 1;
        const delay = nextAt - nowMs;
        nextDelayMs = nextDelayMs === null ? delay : Math.min(nextDelayMs, delay);
        results.set(key, { order: entry.order, sha256: entry.sha256, outcome: "pending", reason: row.last_error ?? null });
        continue;
      }
    }
    const firstSeen = Date.parse(row.first_seen_at || row.created_at);
    const deadline = Number.isFinite(firstSeen) ? firstSeen + MEDIA_RETRY_WINDOW_MS : Number.POSITIVE_INFINITY;
    if (Number.isFinite(firstSeen) && nowMs >= deadline) {
      await markMediaRejected(database, job.siteId, source.source, entry.sha256, "retry_window_exhausted", nowMs, "failed");
      failedCount += 1;
      results.set(key, { order: entry.order, sha256: entry.sha256, outcome: "failed", reason: "retry_window_exhausted" });
      continue;
    }
    if (!(await claimMediaUpload(database, job.siteId, source.source, entry.sha256, nowMs, MEDIA_UPLOAD_LEASE_MS))) {
      // Another worker is uploading this sha (or it just finished/failed): inspect the fresh row.
      const current = await readMediaRow(database, job.siteId, source.source, entry.sha256);
      if (current?.status === "uploaded" && current.media_id && current.storage_key) {
        results.set(key, {
          order: entry.order,
          sha256: entry.sha256,
          outcome: "already_present",
          reason: null,
          mediaId: current.media_id,
          storageKey: current.storage_key,
        });
        continue;
      }
      if (current?.status === "rejected") {
        results.set(key, { order: entry.order, sha256: entry.sha256, outcome: "rejected", reason: current.last_error ?? "media_rejected" });
        continue;
      }
      if (current?.status === "failed") {
        failedCount += 1;
        results.set(key, { order: entry.order, sha256: entry.sha256, outcome: "failed", reason: current.last_error ?? "media_failed" });
        continue;
      }
      const leaseAt = current?.next_attempt_at ? Date.parse(current.next_attempt_at) : Number.NaN;
      const waitMs = Number.isFinite(leaseAt) ? Math.max(1000, leaseAt - nowMs) : 1000;
      pendingCount += 1;
      nextDelayMs = nextDelayMs === null ? waitMs : Math.min(nextDelayMs, waitMs);
      results.set(key, { order: entry.order, sha256: entry.sha256, outcome: "pending", reason: current?.last_error ?? null });
      continue;
    }

    let bytes: Uint8Array;
    let actualMime: string;
    let transientFailure: { reason: string; retryAfterSeconds?: number } | null = null;
    if (entry.url !== null) {
      const fetched = await fetchMediaBytes(entry.url, source, fetcher);
      if (!fetched.ok) {
        if (fetched.permanent) {
          await markMediaRejected(database, job.siteId, source.source, entry.sha256, fetched.reason, nowMs);
          results.set(key, { order: entry.order, sha256: entry.sha256, outcome: "rejected", reason: fetched.reason });
          continue;
        }
        transientFailure = { reason: fetched.reason, retryAfterSeconds: fetched.retryAfterSeconds };
        bytes = new Uint8Array();
        actualMime = entry.mime ?? "";
      } else {
        bytes = fetched.bytes;
        actualMime = fetched.mime;
      }
    } else {
      let intake: Uint8Array | null;
      try {
        intake = await getIntake(job.siteId, entry.sha256);
      } catch (error) {
        transientFailure = { reason: error instanceof Error ? error.message : "media_intake_unavailable" };
        intake = null;
      }
      if (transientFailure) {
        bytes = new Uint8Array();
        actualMime = entry.mime ?? "";
      } else if (!intake) {
        await markMediaRejected(database, job.siteId, source.source, entry.sha256, "media_original_missing", nowMs);
        results.set(key, { order: entry.order, sha256: entry.sha256, outcome: "rejected", reason: "media_original_missing" });
        continue;
      } else {
        bytes = intake;
        actualMime = entry.mime ?? "image/webp";
      }
    }

    if (!transientFailure) {
      const digest = await sha256Hex(bytes);
      if (digest !== entry.sha256) {
        await markMediaRejected(database, job.siteId, source.source, entry.sha256, "media_hash_mismatch", nowMs);
        results.set(key, { order: entry.order, sha256: entry.sha256, outcome: "rejected", reason: "media_hash_mismatch" });
        continue;
      }
      try {
        const uploaded = await uploadMediaToSite(await getCall(), bytes, {
          sha256: entry.sha256,
          url: entry.url,
          mime: actualMime,
        });
        await markMediaUploaded(database, job.siteId, source.source, entry.sha256, {
          mediaId: uploaded.mediaId,
          storageKey: uploaded.storageKey,
          mime: uploaded.mime,
          bytes: bytes.byteLength,
          width: uploaded.width ?? entry.width,
          height: uploaded.height ?? entry.height,
          filename: uploaded.filename,
          nowMs,
        });
        results.set(key, {
          order: entry.order,
          sha256: entry.sha256,
          outcome: uploaded.deduplicated ? "already_present" : "uploaded",
          reason: null,
          mediaId: uploaded.mediaId,
          storageKey: uploaded.storageKey,
        });
      } catch (error) {
        transientFailure = {
          reason: error instanceof Error ? `media_upload_failed:${error.message}` : "media_upload_failed",
        };
      }
    }

    if (transientFailure) {
      const delay = retryDelayMs(row.attempts, transientFailure.retryAfterSeconds);
      // Retries continue up to the 24-hour deadline; the final attempt is scheduled at the
      // deadline and the next run (at/after it) records media_failed.
      const scheduledAt = Number.isFinite(deadline) ? Math.min(nowMs + delay, deadline) : nowMs + delay;
      const effectiveDelay = Math.max(1, scheduledAt - nowMs);
      await markMediaAttempt(database, job.siteId, source.source, entry.sha256, transientFailure.reason, iso(scheduledAt), nowMs);
      pendingCount += 1;
      nextDelayMs = nextDelayMs === null ? effectiveDelay : Math.min(nextDelayMs, effectiveDelay);
      results.set(key, { order: entry.order, sha256: entry.sha256, outcome: "pending", reason: transientFailure.reason });
    }
  }

  const orderedResults = plans.map((plan) => results.get(mediaRowKey(plan.section, plan.index))!).filter(Boolean);
  const mediaStatus: ItemMediaResult["status"] =
    pendingCount > 0 ? "pending" : failedCount > 0 ? "failed" : "complete";
  const media: ItemMediaResult = { status: mediaStatus, results: orderedResults };
  const uploadedMap = await uploadedMediaRows(database, job.siteId, source.source);
  const cover = coverDetail(state, plans, uploadedMap);
  const nextOutcome = failedCount > 0 && pendingCount === 0 ? "media_failed" : "accepted";
  await updateBatchItemMedia(database, job.batchId, job.itemIndex, {
    outcome: nextOutcome,
    reason: cover.coverReason,
    media,
    coverage: cover,
    nowMs: nowOf(deps),
  });

  // Attach uploaded media to the live listing when this revision is still the latest.
  const latest = await getCurrentRecord(database, job.siteId, source.source, job.externalId);
  if (latest && latest.revision === job.revision && !state.withdrawn) {
    try {
      const cms = await writeListingToSite(await getCall(), state, {
        source,
        mediaRows: uploadedMap,
        previousRows: cmsRowsOfRecord(latest) ?? cmsRowsOfRecord(record),
        tombstone: false,
        withdrawnAt: null,
        mode: batch.mode === "patch" ? "patch" : batch.mode === "backfill" ? "backfill" : "replace",
      });
      await updateRecordCmsJson(database, job.siteId, source.source, job.externalId, job.revision, cms);
    } catch (error) {
      console.error("[ingest-media] attach failed", error instanceof Error ? error.message : error);
      throw error;
    }
  }
  const terminal = batch.status === "completed" || batch.status === "partial" || batch.status === "failed";
  await refreshBatchCounts(database, job.batchId, { nowMs: nowOf(deps), completed: terminal });
  if (pendingCount > 0 && deps.enqueue && nextDelayMs !== null) {
    await deps.enqueue(
      {
        kind: "ingest-media",
        siteId: job.siteId,
        batchId: job.batchId,
        itemIndex: job.itemIndex,
        externalId: job.externalId,
        revision: job.revision,
      },
      { delaySeconds: Math.max(1, Math.ceil(nextDelayMs / 1000)) },
    );
  }
}

// ---------------------------------------------------------------------------
// Retry endpoint and read helpers
// ---------------------------------------------------------------------------

export async function retryBatchMedia(
  database: D1Database,
  site: SiteRow,
  source: IngestSource,
  batchId: string,
  deps: RunnerDeps = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const batch = await readBatch(database, batchId);
  if (!batch || batch.site_id !== site.id || batch.source !== source.source) {
    return { status: 404, body: { error: "batch_not_found" } };
  }
  const nowMs = nowOf(deps);
  const items = await readBatchItems(database, batchId);
  const retried: number[] = [];
  for (const item of items) {
    if (item.outcome !== "accepted" && item.outcome !== "media_failed") continue;
    const media = parseJson<ItemMediaResult | null>(item.media_json, null);
    if (!media || (!media.results.some((result) => result.outcome === "failed") && media.status !== "failed")) continue;
    if (item.retry_count >= 3) continue;
    for (const result of media.results) {
      if (result.outcome === "failed") {
        await resetMediaForRetry(database, site.id, source.source, result.sha256, nowMs);
      }
    }
    const nextResults = media.results.map((result) =>
      result.outcome === "failed" ? { ...result, outcome: "pending" as const, reason: null } : result,
    );
    await database
      .prepare("UPDATE ingest_batch_items SET retry_count = retry_count + 1, updated_at = ?3 WHERE batch_id = ?1 AND item_index = ?2")
      .bind(batchId, item.item_index, iso(nowMs))
      .run();
    await updateBatchItemMedia(database, batchId, item.item_index, {
      outcome: "accepted",
      reason: item.reason,
      media: { status: "pending", results: nextResults },
      nowMs,
    });
    retried.push(item.item_index);
    if (deps.enqueue) {
      await deps.enqueue({
        kind: "ingest-media",
        siteId: site.id,
        batchId,
        itemIndex: item.item_index,
        externalId: item.external_id,
        revision: item.written_revision ?? item.revision,
      });
    }
  }
  if (retried.length) await refreshBatchCounts(database, batchId, { nowMs });
  return { status: 202, body: { ok: true, batchId, retried: retried.length, items: retried } };
}

export async function readItemState(
  database: D1Database,
  site: SiteRow,
  source: IngestSource,
  externalId: string,
): Promise<Record<string, unknown> | null> {
  const record = await getCurrentRecord(database, site.id, source.source, externalId);
  if (!record) return null;
  const lastOutcome = await latestItemOutcome(database, site.id, source.source, externalId);
  return {
    externalId: record.external_id,
    revision: record.revision,
    semanticHash: record.semantic_hash,
    availability: record.availability,
    withdrawn: record.withdrawn === 1,
    replacementSourceId: record.replacement_source_id,
    updatedAt: record.accepted_at,
    lastOutcome,
  };
}

export function encodeItemCursor(itemIndex: number): string {
  return Buffer.from(String(itemIndex), "utf8").toString("base64url");
}

/** Decode an opaque cursor; null when malformed. */
export function decodeItemCursor(cursor: string): number | null {
  if (!/^[A-Za-z0-9_-]+$/.test(cursor)) return null;
  const text = Buffer.from(cursor, "base64url").toString("utf8");
  if (!/^(?:0|[1-9][0-9]*)$/.test(text)) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : null;
}

export async function listBatchItemsPaged(
  database: D1Database,
  batchId: string,
  afterIndex: number,
  limit: number,
): Promise<{ items: Record<string, unknown>[]; nextCursor: string | null; hasMore: boolean }> {
  const rows = await database
    .prepare("SELECT * FROM ingest_batch_items WHERE batch_id = ?1 AND item_index > ?2 ORDER BY item_index ASC LIMIT ?3")
    .bind(batchId, afterIndex, limit + 1)
    .all<BatchItemRow>();
  const all = rows.results ?? [];
  const hasMore = all.length > limit;
  const page = all.slice(0, limit);
  const lastIndex = page.length ? page[page.length - 1]!.item_index : afterIndex;
  return {
    items: page.map(batchItemResult),
    nextCursor: hasMore ? encodeItemCursor(lastIndex) : null,
    hasMore,
  };
}

// ---------------------------------------------------------------------------
// Sweeps
// ---------------------------------------------------------------------------

export async function sweepIngestBatches(
  database: D1Database,
  deps: RunnerDeps = {},
): Promise<{ requeued: number }> {
  const nowMs = nowOf(deps);
  const expired = await database
    .prepare(
      `UPDATE ingest_batches
          SET status = 'queued', lease_owner = NULL, lease_expires_at = NULL, updated_at = ?1
        WHERE status = 'processing' AND lease_expires_at IS NOT NULL AND lease_expires_at < ?1
        RETURNING id, site_id`,
    )
    .bind(iso(nowMs))
    .all<{ id: string; site_id: string }>();
  let requeued = 0;
  for (const row of expired.results ?? []) {
    if (deps.enqueue) {
      await deps.enqueue({ kind: "ingest-batch", siteId: row.site_id, batchId: row.id });
      requeued += 1;
    }
  }
  return { requeued };
}

export async function sweepIngestIntake(
  database: D1Database,
  deps: RunnerDeps = {},
): Promise<{ sites: number; candidates: number; deleted: number; failures: number }> {
  const nowMs = nowOf(deps);
  const cutoff = nowMs - 14 * 24 * 60 * 60 * 1000;
  const dryRun = deps.dryRun === true;
  const sites = await database
    .prepare("SELECT id FROM sites WHERE status != 'failed'")
    .all<{ id: string }>();
  const siteRows = sites.results ?? [];
  let candidates = 0;
  let deleted = 0;
  let failures = 0;
  for (const row of siteRows) {
    try {
      const objects = await listIntake(row.id);
      for (const object of objects) {
        if (object.uploadedMs > 0 && object.uploadedMs < cutoff) {
          candidates += 1;
          if (dryRun) continue;
          const removed = await deleteIntake(row.id, object.sha256);
          if (removed) deleted += 1;
        }
      }
    } catch (error) {
      failures += 1;
      console.error("[ingest-gc] intake", row.id, error instanceof Error ? error.message : error);
    }
  }
  return { sites: siteRows.length, candidates, deleted, failures };
}

function referencedHashes(state: ListingState): Set<string> {
  const wanted = new Set<string>();
  for (const entry of state.media) wanted.add(entry.sha256);
  for (const entry of state.constructionUpdates) wanted.add(entry.sha256);
  return wanted;
}

export async function sweepIngestMediaGc(
  database: D1Database,
  deps: RunnerDeps = {},
): Promise<{ sites: number; deleted: number; failures: number }> {
  const nowMs = nowOf(deps);
  const cutoff = iso(nowMs - 14 * 24 * 60 * 60 * 1000);
  const rows = await database
    .prepare(
      `SELECT * FROM ingest_media
        WHERE status = 'uploaded'
          AND COALESCE(last_referenced_at, created_at) < ?1`,
    )
    .bind(cutoff)
    .all<{
      site_id: string;
      source: string;
      sha256: string;
      media_id: string | null;
    }>();
  let deleted = 0;
  let failures = 0;
  const siteCache = new Map<string, SiteRow | null>();
  const callCache = new Map<string, CallTool | null>();
  for (const row of rows.results ?? []) {
    try {
      if (!row.media_id) continue;
      const site = siteCache.has(row.site_id) ? siteCache.get(row.site_id)! : await readSiteById(database, row.site_id);
      siteCache.set(row.site_id, site);
      if (!site) continue;
      const references = await database
        .prepare(
          `SELECT state_json FROM ingest_records r
            WHERE site_id = ?1 AND source = ?2
              AND revision = (
                SELECT MAX(r2.revision) FROM ingest_records r2
                 WHERE r2.site_id = r.site_id AND r2.source = r.source AND r2.external_id = r.external_id
              )`,
        )
        .bind(row.site_id, row.source)
        .all<{ state_json: string }>();
      let stillReferenced = false;
      for (const record of references.results ?? []) {
        if (referencedHashes(stateOfRecord(record)).has(row.sha256)) {
          stillReferenced = true;
          break;
        }
      }
      if (stillReferenced) continue;
      let call = callCache.get(row.site_id) ?? null;
      if (!call) {
        call = await callerFor(database, site, deps);
        callCache.set(row.site_id, call);
      }
      try {
        await call("media_delete", { id: row.media_id });
      } catch (error) {
        const code = error instanceof SiteWriteError ? error.code.toUpperCase() : "";
        if (!["NOT_FOUND", "MEDIA_NOT_FOUND"].includes(code)) throw error;
      }
      await markMediaDeleted(database, row.site_id, row.source, row.sha256, nowMs);
      deleted += 1;
    } catch (error) {
      failures += 1;
      console.error("[ingest-gc] media", row.site_id, row.sha256.slice(0, 12), error instanceof Error ? error.message : error);
    }
  }
  return { sites: siteCache.size, deleted, failures };
}
