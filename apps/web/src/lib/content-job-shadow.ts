/**
 * Read-only preview of what the content-job sweep would do at one explicit UTC instant.
 *
 * This module never claims, holds, misses, recovers or dispatches anything. It mirrors the
 * read-only decisions and SQL ordering of `claimDueOccurrences`, `openHold` and
 * `recoverExpiredExecutions` so a dry run can expose prospective claims, holds, late slots and
 * recoveries without mutating D1 or starting generation.
 *
 * Precedence for a due slot mirrors the live sweep:
 * - a slot late by more than the 15-minute grace is `missed`;
 * - otherwise an open blocking hold makes it `blocked`;
 * - otherwise it is `claim_new` or `claim_existing`, depending on whether the current
 *   `(job_id, definition_revision, occurrence_key)` already has a run row.
 *
 * Precedence for an expired running execution mirrors recovery:
 * - attempt exhaustion makes it `exhausted`, except a submitted Editorial observation;
 * - a missing or archived job makes it `skipped`;
 * - otherwise it is `recoverable`.
 *
 * The result is advisory only. It must never be passed as authorization to execute, and a
 * bounded page is not a total: each list returns only its page, `hasMore` from one extra row,
 * and the age of the oldest eligible row in that list's scan order.
 */
import type { D1Database } from "./d1";
import { DUE_LATENESS_MS, isoInstant } from "./content-job-schedule";
import { genericRunMarkersSql } from "./content-job-run-markers";

/** Defaults match `claimDueOccurrences` / `recoverExpiredExecutions` in `content-jobs.ts`. */
export const SHADOW_DUE_LIMIT = 20;
export const SHADOW_RECOVERY_LIMIT = 10;
export const SHADOW_MAX_ATTEMPTS = 5;

/**
 * Kept in step with the live sweep's blocking hold set. A hold outside this set is visible but
 * does not block the next scheduled occurrence.
 */
const BLOCKING_HOLDS = new Set([
  "owner_facts_missing",
  "owner_facts_unconfirmed",
  "evidence_gap",
  "evidence_empty",
  "destination_setup_required",
  "destination_not_mapped",
  "editorial_tenant_unmapped",
  "editorial_auth",
  "editorial_invalid_brief",
  "generation_key_conflict",
  "destination_schema_unsupported",
  "destination_draft_unsupported",
  "destination_publish_unsupported",
  "destination_revision_conflict",
  "artifact_unassessed",
  "artifact_held",
  "artifact_changed",
  "artifact_not_verifiable",
  "artifact_pending",
  "evidence_unavailable",
  "locale_not_delivered",
  "destination_locale_unmapped",
  "approval_required",
  "approval_stale",
  "blocked_by_open_hold",
]);

export type DuePreviewDecision = "missed" | "blocked" | "claim_existing" | "claim_new";
export type RecoveryPreviewDecision = "exhausted" | "skipped" | "recoverable";

export type ContentSweepDueItem = {
  jobId: string;
  revision: number;
  dueAt: string;
  decision: DuePreviewDecision;
};

export type ContentSweepRecoveryItem = {
  runId: string;
  decision: RecoveryPreviewDecision;
};

export type ContentSweepPreviewList<T> = {
  items: T[];
  hasMore: boolean;
  /** First row in the list's scan order, or null when the eligible result set is empty. */
  oldestAt: string | null;
  /** `nowMs - oldestAt`, or null when the list is empty or its timestamp is unreadable. */
  oldestAgeMs: number | null;
};

export type ContentSweepPreview = {
  due: ContentSweepPreviewList<ContentSweepDueItem>;
  recovery: ContentSweepPreviewList<ContentSweepRecoveryItem>;
};

export type ContentSweepPreviewLimits = {
  due?: number;
  recovery?: number;
};

export function decideDueSlot(input: {
  late: boolean;
  blocker: string | null;
  occurrenceExists: boolean;
}): DuePreviewDecision {
  if (input.late) return "missed";
  if (input.blocker) return "blocked";
  return input.occurrenceExists ? "claim_existing" : "claim_new";
}

export function decideRecovery(input: {
  attempt: number;
  stage: string;
  editorialPostId: string | null;
  /** Null means the job row is missing in the preview's read-only lookup. */
  jobState: string | null;
}): RecoveryPreviewDecision {
  const observingEditorial = input.stage === "generation_submitted" && Boolean(input.editorialPostId);
  if (input.attempt >= SHADOW_MAX_ATTEMPTS && !observingEditorial) return "exhausted";
  if (input.jobState === null || input.jobState === "archived") return "skipped";
  return "recoverable";
}

function limitOf(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${name} limit must be a non-negative integer`);
  }
  return value;
}

function ageMs(nowMs: number, at: string | null): number | null {
  if (at === null) return null;
  const parsed = Date.parse(at);
  return Number.isFinite(parsed) ? nowMs - parsed : null;
}

type DueJobRow = { jobId: string; revision: number; dueAt: string };
type RecentRunRow = { outcome: string; reasonCode: string | null };
type ExistingRunRow = { present: number };
type RecoveryRunRow = {
  runId: string;
  jobId: string;
  stage: string;
  editorialPostId: string | null;
  attempt: number;
  updatedAt: string;
};
type JobStateRow = { state: string };

/**
 * Preview one bounded sweep page without writing anything.
 *
 * `nowMs` is an explicit UTC instant in milliseconds. `limits.due` and `limits.recovery` default
 * to the production bounds (20 due, 10 recovery). Each list fetches one extra row to report
 * `hasMore`, so the page size never becomes a silent total.
 */
export async function previewContentSweep(
  database: D1Database,
  nowMs: number,
  limits: ContentSweepPreviewLimits = {},
): Promise<ContentSweepPreview> {
  if (!Number.isFinite(nowMs)) throw new RangeError("nowMs must be a finite UTC instant in milliseconds");
  const dueLimit = limitOf(limits.due, SHADOW_DUE_LIMIT, "due");
  const recoveryLimit = limitOf(limits.recovery, SHADOW_RECOVERY_LIMIT, "recovery");
  const now = isoInstant(nowMs);

  // Mirrors claimDueOccurrences' due scan, including ORDER BY next_due_at without inventing a
  // tie-breaker the live sweep does not use.
  const dueRows = (
    await database
      .prepare(
        `SELECT j.id AS jobId, j.revision AS revision, j.next_due_at AS dueAt
           FROM content_jobs j
          WHERE j.state = 'active' AND j.next_due_at IS NOT NULL AND j.next_due_at <= ?1
          ORDER BY j.next_due_at LIMIT ?2`,
      )
      .bind(now, dueLimit + 1)
      .all<DueJobRow>()
  ).results;

  const dueItems: ContentSweepDueItem[] = [];
  for (const row of dueRows.slice(0, dueLimit)) {
    const dueMs = Date.parse(row.dueAt);
    if (!Number.isFinite(dueMs)) continue;
    const late = nowMs - dueMs > DUE_LATENESS_MS;
    let decision: DuePreviewDecision;
    if (late) {
      decision = decideDueSlot({ late: true, blocker: null, occurrenceExists: false });
    } else {
      const latest = await database
        .prepare(
          `SELECT r.outcome, r.reason_code AS reasonCode
             FROM content_job_runs r
            WHERE r.job_id = ?1 AND r.outcome != 'missed'
              AND ${genericRunMarkersSql("r")}
            ORDER BY r.created_at DESC, r.id DESC LIMIT 1`,
        )
        .bind(row.jobId)
        .first<RecentRunRow>();
      const blocker =
        latest?.outcome === "held" && latest.reasonCode && BLOCKING_HOLDS.has(latest.reasonCode)
          ? latest.reasonCode
          : null;
      if (blocker) {
        decision = decideDueSlot({ late: false, blocker, occurrenceExists: false });
      } else {
        const existing = await database
          .prepare(
            `SELECT 1 AS present FROM content_job_runs
              WHERE job_id = ?1 AND definition_revision = ?2 AND occurrence_key = ?3 LIMIT 1`,
          )
          .bind(row.jobId, row.revision, `slot:${row.dueAt}`)
          .first<ExistingRunRow>();
        decision = decideDueSlot({ late: false, blocker: null, occurrenceExists: existing !== null });
      }
    }
    dueItems.push({ jobId: row.jobId, revision: row.revision, dueAt: row.dueAt, decision });
  }

  // Mirrors recoverExpiredExecutions' scan and ordering.
  const recoveryRows = (
    await database
      .prepare(
        `SELECT r.id AS runId, r.job_id AS jobId, r.stage,
                r.editorial_post_id AS editorialPostId,
                r.attempt, r.updated_at AS updatedAt
           FROM content_job_runs r
          WHERE r.outcome = 'running' AND (r.lease_expires_at IS NULL OR r.lease_expires_at <= ?1)
            AND ${genericRunMarkersSql("r")}
          ORDER BY r.updated_at LIMIT ?2`,
      )
      .bind(now, recoveryLimit + 1)
      .all<RecoveryRunRow>()
  ).results;

  const recoveryItems: ContentSweepRecoveryItem[] = [];
  for (const row of recoveryRows.slice(0, recoveryLimit)) {
    const observingEditorial = row.stage === "generation_submitted" && Boolean(row.editorialPostId);
    let jobState: string | null = null;
    // The live recovery path checks and writes attempt exhaustion before it reads the job.
    if (!(row.attempt >= SHADOW_MAX_ATTEMPTS && !observingEditorial)) {
      const job = await database
        .prepare("SELECT state FROM content_jobs WHERE id = ?1")
        .bind(row.jobId)
        .first<JobStateRow>();
      jobState = job?.state ?? null;
    }
    recoveryItems.push({
      runId: row.runId,
      decision: decideRecovery({
        attempt: row.attempt,
        stage: row.stage,
        editorialPostId: row.editorialPostId,
        jobState,
      }),
    });
  }

  const oldestDueAt = dueRows[0]?.dueAt ?? null;
  const oldestRecoveryAt = recoveryRows[0]?.updatedAt ?? null;
  return {
    due: {
      items: dueItems,
      hasMore: dueRows.length > dueLimit,
      oldestAt: oldestDueAt,
      oldestAgeMs: ageMs(nowMs, oldestDueAt),
    },
    recovery: {
      items: recoveryItems,
      hasMore: recoveryRows.length > recoveryLimit,
      oldestAt: oldestRecoveryAt,
      oldestAgeMs: ageMs(nowMs, oldestRecoveryAt),
    },
  };
}
