/**
 * Retention purge for the ingestion ledger (docs/INGESTION-API.md §9).
 *
 * - Accepted revision evidence (`ingest_records`, `ingest_events`, their R2 payload objects)
 *   and media provenance (`ingest_media`): kept for the site's life; 90 days after a recorded
 *   site deletion (`ingest_site_deletions`) they are purged.
 * - Raw batch envelopes, batch rows and per-item result rows: kept 13 months for
 *   idempotency/audit, then purged. A failed batch (no accepted evidence; status `failed`) is a
 *   failed/rejected raw body and is purged after 90 days.
 * - Site-bucket intake bytes (14 days) remain in `sweepIngestIntake`; unreferenced media in
 *   `sweepIngestMediaGc`.
 *
 * The values are shell constants for every tenant; nothing is per-tenant config. `dryRun`
 * returns the same selection counts without deleting any row or object.
 */
import type { D1Database } from "../d1";
import { deleteEvidenceKey } from "./evidence";
import { iso } from "./store";

export const ACCEPTED_EVIDENCE_AFTER_DELETION_DAYS = 90;
export const BATCH_BODY_RETENTION_MONTHS = 13;
export const FAILED_BATCH_RETENTION_DAYS = 90;

const DAY_MS = 24 * 60 * 60 * 1000;

export type IngestRetentionDeps = {
  now?: () => number;
  dryRun?: boolean;
};

export type IngestRetentionCounts = {
  deletedSites: number;
  evidenceRecords: number;
  evidenceEvents: number;
  evidenceKeys: number;
  mediaRows: number;
  batchBodies: number;
  batchItems: number;
  failedBatches: number;
  failedBatchItems: number;
  failedBatchKeys: number;
};

export type IngestRetentionResult = {
  dryRun: boolean;
  at: string;
  cutoffs: {
    deletedSiteEvidenceBefore: string;
    batchBodiesBefore: string;
    failedBatchesBefore: string;
  };
  selected: IngestRetentionCounts;
  removed: IngestRetentionCounts;
  failures: number;
};

function emptyCounts(): IngestRetentionCounts {
  return {
    deletedSites: 0,
    evidenceRecords: 0,
    evidenceEvents: 0,
    evidenceKeys: 0,
    mediaRows: 0,
    batchBodies: 0,
    batchItems: 0,
    failedBatches: 0,
    failedBatchItems: 0,
    failedBatchKeys: 0,
  };
}

function monthsBefore(ms: number, months: number): number {
  const date = new Date(ms);
  date.setUTCMonth(date.getUTCMonth() - months);
  return date.getTime();
}

async function deleteEvidenceKeys(keys: string[]): Promise<number> {
  let failures = 0;
  for (const key of keys) {
    try {
      await deleteEvidenceKey(key);
    } catch (error) {
      failures += 1;
      console.error("[ingest-retention] delete evidence", key, error instanceof Error ? error.message : error);
    }
  }
  return failures;
}

export async function sweepIngestRetention(
  database: D1Database,
  deps: IngestRetentionDeps = {},
): Promise<IngestRetentionResult> {
  const nowMs = deps.now ? deps.now() : Date.now();
  const dryRun = deps.dryRun === true;
  const evidenceCutoff = iso(nowMs - ACCEPTED_EVIDENCE_AFTER_DELETION_DAYS * DAY_MS);
  const failedCutoff = iso(nowMs - FAILED_BATCH_RETENTION_DAYS * DAY_MS);
  const batchCutoff = iso(monthsBefore(nowMs, BATCH_BODY_RETENTION_MONTHS));
  const selected = emptyCounts();
  const removed = emptyCounts();
  let failures = 0;

  // 1. Accepted evidence and media provenance of sites deleted at least 90 days ago.
  const deletedSites = await database
    .prepare(
      `SELECT d.site_id, d.customer_id, d.deleted_at
         FROM ingest_site_deletions d
         LEFT JOIN sites s ON s.id = d.site_id
        WHERE s.id IS NULL AND d.deleted_at < ?1
        ORDER BY d.deleted_at ASC`,
    )
    .bind(evidenceCutoff)
    .all<{ site_id: string; customer_id: string; deleted_at: string }>();
  for (const site of deletedSites.results ?? []) {
    const records = await database
      .prepare("SELECT payload_r2_key FROM ingest_records WHERE site_id = ?1")
      .bind(site.site_id)
      .all<{ payload_r2_key: string | null }>();
    const events = await database
      .prepare("SELECT payload_r2_key FROM ingest_events WHERE site_id = ?1")
      .bind(site.site_id)
      .all<{ payload_r2_key: string | null }>();
    const media = await database
      .prepare("SELECT COUNT(*) AS n FROM ingest_media WHERE site_id = ?1")
      .bind(site.site_id)
      .first<{ n: number }>();
    const recordKeys = records.results ?? [];
    const eventKeys = events.results ?? [];
    const keys = [
      ...new Set(
        [...recordKeys, ...eventKeys]
          .map((row) => row.payload_r2_key)
          .filter((key): key is string => typeof key === "string" && key.length > 0),
      ),
    ];
    selected.deletedSites += 1;
    selected.evidenceRecords += recordKeys.length;
    selected.evidenceEvents += eventKeys.length;
    selected.evidenceKeys += keys.length;
    selected.mediaRows += media?.n ?? 0;
    if (dryRun) continue;
    const keyFailures = keys.length ? await deleteEvidenceKeys(keys) : 0;
    if (keyFailures > 0) {
      failures += keyFailures;
      continue;
    }
    try {
      await database.batch([
        database.prepare("DELETE FROM ingest_events WHERE site_id = ?1").bind(site.site_id),
        database.prepare("DELETE FROM ingest_records WHERE site_id = ?1").bind(site.site_id),
        database.prepare("DELETE FROM ingest_media WHERE site_id = ?1").bind(site.site_id),
        // The deletion tombstone exists only so the 90-day window and tenant citation can be
        // resolved while evidence remains; once purged there is nothing left to resolve.
        database.prepare("DELETE FROM ingest_site_deletions WHERE site_id = ?1").bind(site.site_id),
      ]);
      removed.deletedSites += 1;
      removed.evidenceRecords += recordKeys.length;
      removed.evidenceEvents += eventKeys.length;
      removed.evidenceKeys += keys.length;
      removed.mediaRows += media?.n ?? 0;
    } catch (error) {
      failures += 1;
      console.error("[ingest-retention] delete site evidence", site.site_id, error instanceof Error ? error.message : error);
    }
  }

  // 2. Failed/rejected raw batch bodies (status failed: nothing accepted) after 90 days.
  const failedBatches = await database
    .prepare("SELECT id, body_r2_key FROM ingest_batches WHERE status = 'failed' AND created_at < ?1 ORDER BY created_at ASC")
    .bind(failedCutoff)
    .all<{ id: string; body_r2_key: string | null }>();
  for (const batch of failedBatches.results ?? []) {
    const items = await database
      .prepare("SELECT COUNT(*) AS n FROM ingest_batch_items WHERE batch_id = ?1")
      .bind(batch.id)
      .first<{ n: number }>();
    const itemCount = items?.n ?? 0;
    const keyCount = batch.body_r2_key ? 1 : 0;
    selected.failedBatches += 1;
    selected.failedBatchItems += itemCount;
    selected.failedBatchKeys += keyCount;
    if (dryRun) continue;
    const keyFailures = batch.body_r2_key ? await deleteEvidenceKeys([batch.body_r2_key]) : 0;
    if (keyFailures > 0) {
      failures += keyFailures;
      continue;
    }
    try {
      await database.batch([
        database.prepare("DELETE FROM ingest_batch_items WHERE batch_id = ?1").bind(batch.id),
        database.prepare("DELETE FROM ingest_batches WHERE id = ?1").bind(batch.id),
      ]);
      removed.failedBatches += 1;
      removed.failedBatchItems += itemCount;
      removed.failedBatchKeys += keyCount;
    } catch (error) {
      failures += 1;
      console.error("[ingest-retention] delete failed batch", batch.id, error instanceof Error ? error.message : error);
    }
  }

  // 3. All other batch rows, envelopes and per-item results after 13 months.
  const oldBatches = await database
    .prepare("SELECT id, body_r2_key FROM ingest_batches WHERE status != 'failed' AND created_at < ?1 ORDER BY created_at ASC")
    .bind(batchCutoff)
    .all<{ id: string; body_r2_key: string | null }>();
  for (const batch of oldBatches.results ?? []) {
    const items = await database
      .prepare("SELECT COUNT(*) AS n FROM ingest_batch_items WHERE batch_id = ?1")
      .bind(batch.id)
      .first<{ n: number }>();
    const itemCount = items?.n ?? 0;
    const keyCount = batch.body_r2_key ? 1 : 0;
    selected.batchBodies += 1;
    selected.batchItems += itemCount;
    if (dryRun) continue;
    const keyFailures = batch.body_r2_key ? await deleteEvidenceKeys([batch.body_r2_key]) : 0;
    if (keyFailures > 0) {
      failures += keyFailures;
      continue;
    }
    try {
      await database.batch([
        database.prepare("DELETE FROM ingest_batch_items WHERE batch_id = ?1").bind(batch.id),
        database.prepare("DELETE FROM ingest_batches WHERE id = ?1").bind(batch.id),
      ]);
      removed.batchBodies += 1;
      removed.batchItems += itemCount;
    } catch (error) {
      failures += 1;
      console.error("[ingest-retention] delete batch", batch.id, error instanceof Error ? error.message : error);
    }
  }

  return {
    dryRun,
    at: iso(nowMs),
    cutoffs: {
      deletedSiteEvidenceBefore: evidenceCutoff,
      batchBodiesBefore: batchCutoff,
      failedBatchesBefore: failedCutoff,
    },
    selected,
    removed,
    failures,
  };
}
