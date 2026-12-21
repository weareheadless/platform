/** D1 persistence helpers for the ingestion ledger, evidence records and media metadata. */
import type { D1Database, D1PreparedStatement } from "../d1";
import { isRecord } from "./canonical";
import type {
  BatchCountsJson,
  BatchMode,
  BatchStatus,
  ItemMediaResult,
  ListingState,
} from "./types";
import { emptyCoverageCounts, emptyCaptureCounts } from "./schema";

export const BATCH_LEASE_MS = 10 * 60 * 1000;

export type BatchRow = {
  id: string;
  source: string;
  site_id: string;
  customer_id: string;
  mode: BatchMode;
  body_hash: string;
  body_r2_key: string | null;
  body_bytes: number | null;
  status: BatchStatus;
  counts_json: string;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  lease_owner: string | null;
  lease_expires_at: string | null;
  attempts: number;
};

export type BatchItemRow = {
  batch_id: string;
  item_index: number;
  external_id: string;
  revision: number;
  semantic_hash: string | null;
  content_hash: string | null;
  outcome: string;
  reason: string | null;
  written_revision: number | null;
  current_revision: number | null;
  current_semantic_hash: string | null;
  cms_json: string | null;
  media_json: string | null;
  coverage_json: string | null;
  warnings_json: string | null;
  error: string | null;
  retry_count: number;
  created_at: string;
  updated_at: string;
};

export type RecordRow = {
  site_id: string;
  source: string;
  external_id: string;
  revision: number;
  semantic_hash: string;
  content_hash: string;
  state_json: string;
  cms_json: string | null;
  observed_at: string;
  accepted_at: string;
  availability: string | null;
  withdrawn: number;
  withdrawn_at: string | null;
  replacement_source_id: string | null;
  payload_r2_key: string | null;
};

export type MediaRow = {
  site_id: string;
  source: string;
  sha256: string;
  mime: string | null;
  bytes: number | null;
  width: number | null;
  height: number | null;
  filename: string | null;
  source_page: string | null;
  captured_at: string | null;
  captured_at_basis: string | null;
  usage_provenance_json: string | null;
  alt_json: string | null;
  caption_json: string | null;
  media_id: string | null;
  storage_key: string | null;
  status: "pending" | "uploaded" | "rejected" | "failed" | "deleted";
  attempts: number;
  first_seen_at: string;
  last_referenced_at: string | null;
  last_attempt_at: string | null;
  next_attempt_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
};

export function iso(date: Date | number = new Date()): string {
  return new Date(date).toISOString();
}

export function parseJson<T>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

export function parseBatchCounts(row: Pick<BatchRow, "counts_json">): BatchCountsJson {
  const raw = parseJson<Partial<BatchCountsJson>>(row.counts_json, {});
  const coverage = raw.coverage
    ? {
        ...raw.coverage,
        unknownPlaceId: raw.coverage.unknownPlaceId ?? 0,
        locationDowngrade: raw.coverage.locationDowngrade ?? 0,
        fieldClearedOnAdopt: raw.coverage.fieldClearedOnAdopt ?? 0,
      }
    : {
        listings: 0,
        withCover: 0,
        awaitingPhotos: 0,
        unknownPlaceId: 0,
        locationDowngrade: 0,
        fieldClearedOnAdopt: 0,
        withCoverByBasis: { usage: emptyCoverageCounts(), capturedAt: emptyCaptureCounts() },
      };
  return {
    received: raw.received ?? 0,
    accepted: raw.accepted ?? 0,
    noop: raw.noop ?? 0,
    stale: raw.stale ?? 0,
    conflict: raw.conflict ?? 0,
    invalid: raw.invalid ?? 0,
    withdrawn: raw.withdrawn ?? 0,
    media_pending: raw.media_pending ?? 0,
    media_failed: raw.media_failed ?? 0,
    coverage,
  };
}

export async function readBatch(database: D1Database, batchId: string): Promise<BatchRow | null> {
  return database.prepare("SELECT * FROM ingest_batches WHERE id = ?1").bind(batchId).first<BatchRow>();
}

export async function findBatchByKey(
  database: D1Database,
  siteId: string,
  source: string,
  mode: BatchMode,
  bodyHash: string,
): Promise<BatchRow | null> {
  return database
    .prepare("SELECT * FROM ingest_batches WHERE site_id = ?1 AND source = ?2 AND mode = ?3 AND body_hash = ?4")
    .bind(siteId, source, mode, bodyHash)
    .first<BatchRow>();
}

export async function insertBatch(database: D1Database, row: BatchRow): Promise<void> {
  await database
    .prepare(
      `INSERT INTO ingest_batches
         (id, source, site_id, customer_id, mode, body_hash, body_r2_key, body_bytes, status,
          counts_json, created_at, updated_at, completed_at, lease_owner, lease_expires_at, attempts)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)`,
    )
    .bind(
      row.id,
      row.source,
      row.site_id,
      row.customer_id,
      row.mode,
      row.body_hash,
      row.body_r2_key,
      row.body_bytes,
      row.status,
      row.counts_json,
      row.created_at,
      row.updated_at,
      row.completed_at,
      row.lease_owner,
      row.lease_expires_at,
      row.attempts,
    )
    .run();
}

export async function claimBatchLease(database: D1Database, batchId: string, owner: string, nowMs: number): Promise<boolean> {
  const now = iso(nowMs);
  const expires = iso(nowMs + BATCH_LEASE_MS);
  const result = await database
    .prepare(
      `UPDATE ingest_batches
          SET status = 'processing', lease_owner = ?2, lease_expires_at = ?3,
              attempts = attempts + 1, updated_at = ?4
        WHERE id = ?1 AND status IN ('queued', 'processing')
          AND (lease_expires_at IS NULL OR lease_expires_at < ?4)`,
    )
    .bind(batchId, owner, expires, now)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

export async function releaseBatchLease(database: D1Database, batchId: string, nowMs: number): Promise<void> {
  await database
    .prepare("UPDATE ingest_batches SET status = 'queued', lease_owner = NULL, lease_expires_at = NULL, updated_at = ?2 WHERE id = ?1 AND status = 'processing'")
    .bind(batchId, iso(nowMs))
    .run();
}

export async function finishBatch(
  database: D1Database,
  batchId: string,
  status: BatchStatus,
  counts: BatchCountsJson,
  nowMs: number,
): Promise<void> {
  const now = iso(nowMs);
  await database
    .prepare(
      `UPDATE ingest_batches
          SET status = ?2, counts_json = ?3, completed_at = ?4, lease_owner = NULL,
              lease_expires_at = NULL, updated_at = ?4
        WHERE id = ?1`,
    )
    .bind(batchId, status, JSON.stringify(counts), now)
    .run();
}

export async function sweepExpiredBatchLeases(database: D1Database, nowMs: number): Promise<{ batchId: string; siteId: string }[]> {
  const now = iso(nowMs);
  const rows = await database
    .prepare(
      `UPDATE ingest_batches
          SET status = 'queued', lease_owner = NULL, lease_expires_at = NULL, updated_at = ?1
        WHERE status = 'processing' AND lease_expires_at IS NOT NULL AND lease_expires_at < ?1
        RETURNING id, site_id`,
    )
    .bind(now)
    .all<{ id: string; site_id: string }>();
  return (rows.results ?? []).map((row) => ({ batchId: row.id, siteId: row.site_id }));
}

export async function readBatchItems(database: D1Database, batchId: string): Promise<BatchItemRow[]> {
  const rows = await database
    .prepare("SELECT * FROM ingest_batch_items WHERE batch_id = ?1 ORDER BY item_index ASC")
    .bind(batchId)
    .all<BatchItemRow>();
  return rows.results ?? [];
}

export type BatchItemWrite = {
  batchId: string;
  index: number;
  externalId: string;
  revision: number;
  semanticHash?: string | null;
  contentHash?: string | null;
  outcome: string;
  reason?: string | null;
  writtenRevision?: number | null;
  currentRevision?: number | null;
  currentSemanticHash?: string | null;
  cms?: unknown;
  media?: ItemMediaResult | null;
  coverage?: unknown;
  warnings?: string[] | null;
  error?: string | null;
  nowMs?: number;
};

export async function upsertBatchItem(database: D1Database, item: BatchItemWrite): Promise<void> {
  const now = iso(item.nowMs ?? Date.now());
  await database
    .prepare(
      `INSERT INTO ingest_batch_items
         (batch_id, item_index, external_id, revision, semantic_hash, content_hash, outcome, reason,
          written_revision, current_revision, current_semantic_hash, cms_json, media_json,
          coverage_json, warnings_json, error, retry_count, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, 0, ?17, ?17)
       ON CONFLICT(batch_id, item_index) DO UPDATE SET
         external_id = excluded.external_id,
         revision = excluded.revision,
         semantic_hash = excluded.semantic_hash,
         content_hash = excluded.content_hash,
         outcome = excluded.outcome,
         reason = excluded.reason,
         written_revision = excluded.written_revision,
         current_revision = excluded.current_revision,
         current_semantic_hash = excluded.current_semantic_hash,
         cms_json = excluded.cms_json,
         media_json = excluded.media_json,
         coverage_json = excluded.coverage_json,
         warnings_json = excluded.warnings_json,
         error = excluded.error,
         updated_at = excluded.updated_at`,
    )
    .bind(
      item.batchId,
      item.index,
      item.externalId,
      item.revision,
      item.semanticHash ?? null,
      item.contentHash ?? null,
      item.outcome,
      item.reason ?? null,
      item.writtenRevision ?? null,
      item.currentRevision ?? null,
      item.currentSemanticHash ?? null,
      item.cms === undefined ? null : JSON.stringify(item.cms),
      item.media === undefined || item.media === null ? null : JSON.stringify(item.media),
      item.coverage === undefined ? null : JSON.stringify(item.coverage),
      item.warnings === undefined || item.warnings === null ? null : JSON.stringify(item.warnings),
      item.error ?? null,
      now,
    )
    .run();
}

export async function updateBatchItemMedia(
  database: D1Database,
  batchId: string,
  index: number,
  patch: {
    outcome?: string;
    reason?: string | null;
    media: ItemMediaResult;
    coverage?: unknown;
    nowMs?: number;
  },
): Promise<void> {
  const now = iso(patch.nowMs ?? Date.now());
  await database
    .prepare(
      `UPDATE ingest_batch_items
          SET outcome = COALESCE(?3, outcome), reason = ?4, media_json = ?5,
              coverage_json = COALESCE(?6, coverage_json), updated_at = ?7
        WHERE batch_id = ?1 AND item_index = ?2`,
    )
    .bind(
      batchId,
      index,
      patch.outcome ?? null,
      patch.reason ?? null,
      JSON.stringify(patch.media),
      patch.coverage === undefined ? null : JSON.stringify(patch.coverage),
      now,
    )
    .run();
}

export async function getCurrentRecord(
  database: D1Database,
  siteId: string,
  source: string,
  externalId: string,
): Promise<RecordRow | null> {
  return database
    .prepare(
      `SELECT * FROM ingest_records
        WHERE site_id = ?1 AND source = ?2 AND external_id = ?3
        ORDER BY revision DESC LIMIT 1`,
    )
    .bind(siteId, source, externalId)
    .first<RecordRow>();
}

export async function getRecordAtRevision(
  database: D1Database,
  siteId: string,
  source: string,
  externalId: string,
  revision: number,
): Promise<RecordRow | null> {
  return database
    .prepare("SELECT * FROM ingest_records WHERE site_id = ?1 AND source = ?2 AND external_id = ?3 AND revision = ?4")
    .bind(siteId, source, externalId, revision)
    .first<RecordRow>();
}

export function stateOfRecord(row: Pick<RecordRow, "state_json">): ListingState {
  const parsed = JSON.parse(row.state_json) as ListingState;
  return parsed;
}

export function cmsRowsOfRecord(row: Pick<RecordRow, "cms_json">): Record<string, string> | null {
  const parsed = parseJson<unknown>(row.cms_json, null);
  if (!isRecord(parsed)) return null;
  const rows = isRecord(parsed.rows) ? parsed.rows : parsed;
  const out: Record<string, string> = {};
  for (const [locale, value] of Object.entries(rows)) {
    if (typeof value === "string" && value) out[locale] = value;
  }
  return Object.keys(out).length ? out : null;
}

export async function insertRecord(database: D1Database, row: RecordRow): Promise<void> {
  await database
    .prepare(
      `INSERT INTO ingest_records
         (site_id, source, external_id, revision, semantic_hash, content_hash, state_json, cms_json,
          observed_at, accepted_at, availability, withdrawn, withdrawn_at, replacement_source_id,
          payload_r2_key)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)`,
    )
    .bind(
      row.site_id,
      row.source,
      row.external_id,
      row.revision,
      row.semantic_hash,
      row.content_hash,
      row.state_json,
      row.cms_json,
      row.observed_at,
      row.accepted_at,
      row.availability,
      row.withdrawn,
      row.withdrawn_at,
      row.replacement_source_id,
      row.payload_r2_key,
    )
    .run();
}

export async function insertEvent(
  database: D1Database,
  event: {
    id?: string;
    siteId: string;
    source: string;
    externalId: string;
    revision: number;
    semanticHash: string;
    contentHash: string;
    event: "accepted" | "withdrawn" | "restored" | "overwritten";
    availability: string | null;
    observedAt: string;
    acceptedAt: string;
    payloadR2Key: string | null;
    detail?: unknown;
  },
): Promise<void> {
  await database
    .prepare(
      `INSERT INTO ingest_events
         (id, site_id, source, external_id, revision, semantic_hash, content_hash, event,
          availability, observed_at, accepted_at, payload_r2_key, detail_json)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)`,
    )
    .bind(
      event.id ?? `evt_${crypto.randomUUID().replace(/-/g, "")}`,
      event.siteId,
      event.source,
      event.externalId,
      event.revision,
      event.semanticHash,
      event.contentHash,
      event.event,
      event.availability,
      event.observedAt,
      event.acceptedAt,
      event.payloadR2Key,
      event.detail === undefined ? null : JSON.stringify(event.detail),
    )
    .run();
}

export async function readMediaRow(
  database: D1Database,
  siteId: string,
  source: string,
  sha256: string,
): Promise<MediaRow | null> {
  return database
    .prepare("SELECT * FROM ingest_media WHERE site_id = ?1 AND source = ?2 AND sha256 = ?3")
    .bind(siteId, source, sha256)
    .first<MediaRow>();
}

export async function uploadedMediaRows(
  database: D1Database,
  siteId: string,
  source: string,
): Promise<Record<string, { mediaId: string; storageKey: string; mime: string; filename: string; width: number | null; height: number | null }>> {
  const rows = await database
    .prepare("SELECT * FROM ingest_media WHERE site_id = ?1 AND source = ?2 AND status = 'uploaded'")
    .bind(siteId, source)
    .all<MediaRow>();
  const out: Record<string, { mediaId: string; storageKey: string; mime: string; filename: string; width: number | null; height: number | null }> = {};
  for (const row of rows.results ?? []) {
    if (!row.media_id || !row.storage_key) continue;
    out[row.sha256] = {
      mediaId: row.media_id,
      storageKey: row.storage_key,
      mime: row.mime ?? "image/webp",
      filename: row.filename ?? `${row.sha256.slice(0, 16)}.webp`,
      width: row.width,
      height: row.height,
    };
  }
  return out;
}

export async function upsertMediaPending(
  database: D1Database,
  row: {
    siteId: string;
    source: string;
    sha256: string;
    mime: string | null;
    width: number | null;
    height: number | null;
    filename: string | null;
    sourcePage: string | null;
    capturedAt: string | null;
    capturedAtBasis: string | null;
    usageProvenance: unknown;
    alt: unknown;
    caption: unknown;
    nowMs: number;
  },
): Promise<MediaRow> {
  const now = iso(row.nowMs);
  await database
    .prepare(
      `INSERT INTO ingest_media
         (site_id, source, sha256, mime, width, height, filename, source_page, captured_at,
          captured_at_basis, usage_provenance_json, alt_json, caption_json, status, attempts,
          first_seen_at, last_referenced_at, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 'pending', 0, ?14, ?14, ?14, ?14)
       ON CONFLICT(site_id, source, sha256) DO UPDATE SET
         mime = COALESCE(excluded.mime, ingest_media.mime),
         width = COALESCE(excluded.width, ingest_media.width),
         height = COALESCE(excluded.height, ingest_media.height),
         filename = COALESCE(excluded.filename, ingest_media.filename),
         source_page = excluded.source_page,
         captured_at = excluded.captured_at,
         captured_at_basis = excluded.captured_at_basis,
         usage_provenance_json = excluded.usage_provenance_json,
         alt_json = excluded.alt_json,
         caption_json = excluded.caption_json,
         status = CASE WHEN ingest_media.status = 'uploaded' THEN 'uploaded' ELSE 'pending' END,
         attempts = CASE WHEN ingest_media.status = 'uploaded' THEN ingest_media.attempts ELSE 0 END,
         first_seen_at = CASE WHEN ingest_media.status = 'uploaded' THEN ingest_media.first_seen_at ELSE excluded.first_seen_at END,
         last_attempt_at = CASE WHEN ingest_media.status = 'uploaded' THEN ingest_media.last_attempt_at ELSE NULL END,
         next_attempt_at = CASE WHEN ingest_media.status = 'uploaded' THEN ingest_media.next_attempt_at ELSE NULL END,
         last_error = CASE WHEN ingest_media.status = 'uploaded' THEN ingest_media.last_error ELSE NULL END,
         last_referenced_at = excluded.last_referenced_at,
         updated_at = excluded.updated_at`,
    )
    .bind(
      row.siteId,
      row.source,
      row.sha256,
      row.mime,
      row.width,
      row.height,
      row.filename,
      row.sourcePage,
      row.capturedAt,
      row.capturedAtBasis,
      row.usageProvenance === null ? null : JSON.stringify(row.usageProvenance),
      row.alt === null || row.alt === undefined ? null : JSON.stringify(row.alt),
      row.caption === null || row.caption === undefined ? null : JSON.stringify(row.caption),
      now,
    )
    .run();
  const stored = await readMediaRow(database, row.siteId, row.source, row.sha256);
  if (!stored) throw new Error("ingest_media row disappeared after upsert");
  return stored;
}

/**
 * Claim a pending media row for one upload attempt. `next_attempt_at` doubles as a short lease:
 * a second worker job for the same sha (two listings referencing the same image) sees the future
 * lease and re-enqueues instead of calling EmDash `media_upload` concurrently, which could create
 * two library rows because EmDash's content-hash dedupe is a read-then-create.
 */
export async function claimMediaUpload(
  database: D1Database,
  siteId: string,
  source: string,
  sha256: string,
  nowMs: number,
  leaseMs: number,
): Promise<boolean> {
  const now = iso(nowMs);
  const leaseUntil = iso(nowMs + leaseMs);
  const result = await database
    .prepare(
      `UPDATE ingest_media
          SET next_attempt_at = ?4, updated_at = ?5
        WHERE site_id = ?1 AND source = ?2 AND sha256 = ?3
          AND status = 'pending'
          AND (next_attempt_at IS NULL OR next_attempt_at <= ?5)`,
    )
    .bind(siteId, source, sha256, leaseUntil, now)
    .run();
  return (result.meta?.changes ?? 0) === 1;
}

export async function markMediaUploaded(
  database: D1Database,
  siteId: string,
  source: string,
  sha256: string,
  result: { mediaId: string; storageKey: string; mime: string; bytes: number; width: number | null; height: number | null; filename: string; nowMs: number },
): Promise<void> {
  const now = iso(result.nowMs);
  await database
    .prepare(
      `UPDATE ingest_media
          SET status = 'uploaded', media_id = ?4, storage_key = ?5, mime = ?6, bytes = ?7,
              width = COALESCE(?8, width), height = COALESCE(?9, height), filename = ?10,
              attempts = attempts + 1, last_attempt_at = ?11, last_referenced_at = ?11,
              next_attempt_at = NULL, last_error = NULL, updated_at = ?11
        WHERE site_id = ?1 AND source = ?2 AND sha256 = ?3`,
    )
    .bind(
      siteId,
      source,
      sha256,
      result.mediaId,
      result.storageKey,
      result.mime,
      result.bytes,
      result.width,
      result.height,
      result.filename,
      now,
    )
    .run();
}

export async function markMediaRejected(
  database: D1Database,
  siteId: string,
  source: string,
  sha256: string,
  reason: string,
  nowMs: number,
  status: "rejected" | "failed" = "rejected",
): Promise<void> {
  const now = iso(nowMs);
  await database
    .prepare(
      `UPDATE ingest_media
          SET status = ?4, last_error = ?5, last_attempt_at = ?6, attempts = attempts + 1,
              next_attempt_at = NULL, updated_at = ?6
        WHERE site_id = ?1 AND source = ?2 AND sha256 = ?3`,
    )
    .bind(siteId, source, sha256, status, reason.slice(0, 500), now)
    .run();
}

export async function markMediaAttempt(
  database: D1Database,
  siteId: string,
  source: string,
  sha256: string,
  reason: string,
  nextAttemptAt: string | null,
  nowMs: number,
): Promise<void> {
  const now = iso(nowMs);
  await database
    .prepare(
      `UPDATE ingest_media
          SET attempts = attempts + 1, last_attempt_at = ?4, last_error = ?5,
              next_attempt_at = ?6, updated_at = ?4
        WHERE site_id = ?1 AND source = ?2 AND sha256 = ?3`,
    )
    .bind(siteId, source, sha256, now, reason.slice(0, 500), nextAttemptAt)
    .run();
}

export async function resetMediaForRetry(database: D1Database, siteId: string, source: string, sha256: string, nowMs: number): Promise<void> {
  const now = iso(nowMs);
  await database
    .prepare(
      `UPDATE ingest_media
          SET status = 'pending', attempts = 0, next_attempt_at = ?4, last_error = NULL,
              first_seen_at = ?4, last_referenced_at = ?4, updated_at = ?4
        WHERE site_id = ?1 AND source = ?2 AND sha256 = ?3 AND status IN ('failed', 'rejected', 'pending')`,
    )
    .bind(siteId, source, sha256, now)
    .run();
}

export async function updateRecordCmsJson(
  database: D1Database,
  siteId: string,
  source: string,
  externalId: string,
  revision: number,
  cms: unknown,
): Promise<void> {
  await database
    .prepare("UPDATE ingest_records SET cms_json = ?5 WHERE site_id = ?1 AND source = ?2 AND external_id = ?3 AND revision = ?4")
    .bind(siteId, source, externalId, revision, JSON.stringify(cms))
    .run();
}

export async function markMediaDeleted(database: D1Database, siteId: string, source: string, sha256: string, nowMs: number): Promise<void> {
  await database
    .prepare("UPDATE ingest_media SET status = 'deleted', updated_at = ?4 WHERE site_id = ?1 AND source = ?2 AND sha256 = ?3")
    .bind(siteId, source, sha256, iso(nowMs))
    .run();
}

/** Recompute batch counts and coverage from persisted item rows, then update the batch. */
export async function refreshBatchCounts(
  database: D1Database,
  batchId: string,
  options: { nowMs?: number; status?: BatchStatus; completed?: boolean } = {},
): Promise<BatchCountsJson> {
  const items = await readBatchItems(database, batchId);
  const counts: BatchCountsJson = {
    received: items.length,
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
  };
  for (const item of items) {
    switch (item.outcome) {
      case "accepted":
      case "noop":
      case "stale":
      case "conflict":
      case "invalid":
      case "withdrawn":
        counts[item.outcome] += 1;
        break;
      default:
        break;
    }
    const media = parseJson<ItemMediaResult | null>(item.media_json, null);
    if (item.outcome === "accepted" || item.outcome === "media_failed") {
      if (media?.status === "pending" || media?.status === "partial") counts.media_pending += 1;
      if (media?.status === "failed") counts.media_failed += 1;
      counts.coverage.listings += 1;
      const warnings = parseJson<string[]>(item.warnings_json, []);
      if (warnings.includes("unknown_place_id")) counts.coverage.unknownPlaceId += 1;
      if (warnings.includes("location_downgrade")) counts.coverage.locationDowngrade += 1;
      if (warnings.some((warning) => warning === "field_cleared_on_adopt" || warning.startsWith("field_cleared_on_adopt:"))) {
        counts.coverage.fieldClearedOnAdopt += 1;
      }
      const cov = parseJson<{
        withCover?: boolean;
        usageBasis?: keyof typeof counts.coverage.withCoverByBasis.usage;
        captureBasis?: keyof typeof counts.coverage.withCoverByBasis.capturedAt;
      } | null>(item.coverage_json, null);
      if (cov?.withCover) {
        counts.coverage.withCover += 1;
        if (cov.usageBasis) counts.coverage.withCoverByBasis.usage[cov.usageBasis] += 1;
        if (cov.captureBasis) counts.coverage.withCoverByBasis.capturedAt[cov.captureBasis] += 1;
      } else {
        counts.coverage.awaitingPhotos += 1;
      }
    }
  }
  const nowMs = options.nowMs ?? Date.now();
  if (options.completed) {
    let status: BatchStatus = options.status ?? "completed";
    if (!options.status) {
      if (counts.invalid > 0 && counts.accepted === 0 && counts.withdrawn === 0) status = "failed";
      else if (counts.invalid > 0 || counts.media_failed > 0) status = "partial";
      else status = "completed";
    }
    await finishBatch(database, batchId, status, counts, nowMs);
  } else {
    await database
      .prepare("UPDATE ingest_batches SET counts_json = ?2, updated_at = ?3 WHERE id = ?1")
      .bind(batchId, JSON.stringify(counts), iso(nowMs))
      .run();
  }
  return counts;
}

export async function batchItemRow(
  database: D1Database,
  batchId: string,
  index: number,
): Promise<BatchItemRow | null> {
  return database
    .prepare("SELECT * FROM ingest_batch_items WHERE batch_id = ?1 AND item_index = ?2")
    .bind(batchId, index)
    .first<BatchItemRow>();
}

/** SQL helper kept for tests that seed a source row. */
export async function seedIngestSource(
  database: D1Database,
  source: {
    source: string;
    token: string;
    allowedTenants: string[];
    mediaAllowHosts: string[];
    scopes: string[];
    status?: "active" | "revoked";
  },
  nowMs = Date.now(),
): Promise<string> {
  const { sha256Hex } = await import("./canonical");
  const digest = await sha256Hex(source.token);
  await database
    .prepare(
      `INSERT INTO ingest_sources
         (source, token_sha256, allowed_tenants_json, media_allow_hosts_json, scopes_json, status, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)
       ON CONFLICT(source) DO UPDATE SET
         token_sha256 = excluded.token_sha256,
         allowed_tenants_json = excluded.allowed_tenants_json,
         media_allow_hosts_json = excluded.media_allow_hosts_json,
         scopes_json = excluded.scopes_json,
         status = excluded.status,
         updated_at = excluded.updated_at`,
    )
    .bind(
      source.source,
      digest,
      JSON.stringify(source.allowedTenants),
      JSON.stringify(source.mediaAllowHosts),
      JSON.stringify(source.scopes),
      source.status ?? "active",
      iso(nowMs),
    )
    .run();
  return digest;
}

export async function latestItemOutcome(
  database: D1Database,
  siteId: string,
  source: string,
  externalId: string,
): Promise<string | null> {
  const row = await database
    .prepare(
      `SELECT i.outcome FROM ingest_batch_items i
         JOIN ingest_batches b ON b.id = i.batch_id
        WHERE b.site_id = ?1 AND b.source = ?2 AND i.external_id = ?3
        ORDER BY i.created_at DESC, i.item_index DESC LIMIT 1`,
    )
    .bind(siteId, source, externalId)
    .first<{ outcome: string }>();
  return row?.outcome ?? null;
}

export function asStatement(database: D1Database, sql: string): D1PreparedStatement {
  return database.prepare(sql);
}
