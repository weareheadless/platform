/**
 * Bounded, live-ready admission for scheduled article drafts with no destination.
 *
 * This only claims due occurrences for the existing `queue_v1` executor. It inserts and advances
 * one slot in a single D1 batch per candidate, leaves recovery to the caller, and reuses the
 * existing content_jobs/content_job_runs tables without any schema change.
 */
import type { D1Database, D1PreparedStatement, D1Value } from "./d1";
import {
  JOB_COLUMNS,
  dispatchContentJob,
  frozenDefinition,
  generationKeyFor,
  jobFromRow,
  openHold,
  readContentJobRun,
  type ContentJob,
  type ContentJobRun,
  type ContentJobSend,
  type JobRow,
} from "./content-jobs";
import { DUE_LATENESS_MS, isoInstant, nextOccurrenceAt } from "./content-job-schedule";
import { genericRunMarkersSql } from "./content-job-run-markers";

export const SCHEDULED_DRAFT_PAGE_SIZE = 20;
export const SCHEDULED_DRAFT_PAGES_PER_MINUTE = 2;
export const SCHEDULED_DRAFT_MAX_PER_MINUTE = SCHEDULED_DRAFT_PAGE_SIZE * SCHEDULED_DRAFT_PAGES_PER_MINUTE;
const MINUTE_MS = 60_000;
const LEASE_MS = 10 * 60_000;

/** Kept in step with the blocking hold set used by `openHold` in content-jobs.ts. */
const BLOCKING_HOLD_CODES = [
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
  "submission_changed",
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
];
const BLOCKING_HOLD_SQL = BLOCKING_HOLD_CODES.map((code) => `'${code}'`).join(", ");

const ELIGIBLE_JOB = `j.state = 'active'
  AND j.content_kind = 'article'
  AND j.delivery = 'draft'
  AND j.destination_ref = ''
  AND j.schedule_kind IN ('once', 'recurring')`;

const ELIGIBLE_JOB_FOR_UPDATE = `content_kind = 'article'
  AND delivery = 'draft'
  AND destination_ref = ''
  AND schedule_kind IN ('once', 'recurring')`;

const LATEST_NON_MISSED_RUN = `SELECT r.id FROM content_job_runs r
  WHERE r.job_id = j.id AND r.outcome != 'missed'
    AND ${genericRunMarkersSql("r")}
  ORDER BY r.created_at DESC, r.id DESC
  LIMIT 1`;

const HOLD_EXISTS_GUARD = `EXISTS (
  SELECT 1 FROM content_job_runs h
  WHERE h.id = (${LATEST_NON_MISSED_RUN})
    AND ${genericRunMarkersSql("h")}
    AND h.outcome = 'held'
    AND h.reason_code IN (${BLOCKING_HOLD_SQL})
)`;

const HOLD_MATCHES_GUARD = `EXISTS (
  SELECT 1 FROM content_job_runs h
  WHERE h.id = (${LATEST_NON_MISSED_RUN})
    AND ${genericRunMarkersSql("h")}
    AND h.outcome = 'held'
    AND h.reason_code = ?
)`;

const OCCURRENCE_EXISTS_FOR_UPDATE = `EXISTS (
  SELECT 1 FROM content_job_runs r
  WHERE r.job_id = content_jobs.id
    AND r.definition_revision = content_jobs.revision
    AND r.occurrence_key = 'slot:' || content_jobs.next_due_at
    AND ${genericRunMarkersSql("r")}
)`;

export type ScheduledDraftSweepCounts = {
  claimed: number;
  missed: number;
  blocked: number;
  dispatchFailed: number;
};

type CandidateRow = JobRow;

type Admission =
  | { status: "claimed"; run: ContentJobRun; leaseOwner: string; customerId: string; dispatchFailed: boolean }
  | { status: "missed"; customerId: string }
  | { status: "blocked"; customerId: string }
  | { status: "none"; customerId: string };

/** How many scheduled draft slots this minute already holds in the run ledger. */
async function usedBudgetThisMinute(database: D1Database, nowMs: number): Promise<number> {
  const minuteStart = Math.floor(nowMs / MINUTE_MS) * MINUTE_MS;
  const row = await database
    .prepare(
      `SELECT COUNT(*) AS n
         FROM content_job_runs r
         JOIN content_jobs j ON j.id = r.job_id
        WHERE r.trigger = 'schedule'
          AND r.created_at >= ?
          AND r.created_at < ?
          AND r.created_at <= ?
          AND ${genericRunMarkersSql("r")}
          AND j.content_kind = 'article'
          AND j.delivery = 'draft'
          AND j.destination_ref = ''
          AND j.schedule_kind IN ('once', 'recurring')`,
    )
    .bind(isoInstant(minuteStart), isoInstant(minuteStart + MINUTE_MS), isoInstant(nowMs))
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/**
 * The customer immediately before the rotation start. A committed scheduled run is the durable
 * cursor; when none exists yet, the current minute provides a deterministic starting rotation.
 */
async function derivePreviousCustomer(database: D1Database, nowMs: number, nowIso: string): Promise<string | null> {
  const last = await database
    .prepare(
      `SELECT j.customer_id AS customerId
         FROM content_job_runs r
         JOIN content_jobs j ON j.id = r.job_id
        WHERE r.trigger = 'schedule'
          AND r.created_at <= ?
          AND ${genericRunMarkersSql("r")}
          AND j.content_kind = 'article'
          AND j.delivery = 'draft'
          AND j.destination_ref = ''
          AND j.schedule_kind IN ('once', 'recurring')
        ORDER BY r.created_at DESC, r.rowid DESC
        LIMIT 1`,
    )
    .bind(nowIso)
    .first<{ customerId: string }>();
  if (last?.customerId) return last.customerId;

  const customers = await database
    .prepare(
      `SELECT DISTINCT j.customer_id AS customerId
         FROM content_jobs j
        WHERE ${ELIGIBLE_JOB}
          AND j.next_due_at IS NOT NULL
          AND j.next_due_at <= ?
        ORDER BY j.customer_id`,
    )
    .bind(nowIso)
    .all<{ customerId: string }>();
  const ids = customers.results;
  if (ids.length === 0) return null;
  const tick = Math.floor(nowMs / MINUTE_MS);
  const start = ((tick % ids.length) + ids.length) % ids.length;
  return ids[(start - 1 + ids.length) % ids.length]?.customerId ?? null;
}

async function selectCandidates(
  database: D1Database,
  nowIso: string,
  afterCustomer: string | null,
  limit: number,
): Promise<CandidateRow[]> {
  const result = await database
    .prepare(
      `WITH ranked AS (
         SELECT ${JOB_COLUMNS},
                ROW_NUMBER() OVER (
                  PARTITION BY j.customer_id
                  ORDER BY j.next_due_at, j.id
                ) AS customerRank
           FROM content_jobs j
          WHERE ${ELIGIBLE_JOB}
            AND j.next_due_at IS NOT NULL
            AND j.next_due_at <= ?
       )
       SELECT * FROM ranked
        ORDER BY nextDueAt,
                 customerRank,
                 CASE WHEN ? IS NOT NULL AND customerId <= ? THEN 1 ELSE 0 END,
                 customerId,
                 id
        LIMIT ?`,
    )
    .bind(nowIso, afterCustomer, afterCustomer, limit)
    .all<CandidateRow>();
  return result.results;
}

function updateScheduleStatement(
  database: D1Database,
  input: {
    job: ContentJob;
    dueAt: string;
    runId: string;
    nextDue: string | null;
    nowIso: string;
    countMissed: boolean;
  },
): D1PreparedStatement {
  const { job, dueAt, runId, nextDue, nowIso, countMissed } = input;
  if (countMissed) {
    return database
      .prepare(
        `UPDATE content_jobs
            SET next_due_at = ?,
                missed_slots = missed_slots + CASE
                  WHEN EXISTS (SELECT 1 FROM content_job_runs n WHERE n.id = ?) THEN 1 ELSE 0
                END,
                updated_at = ?
          WHERE id = ?
            AND state = 'active'
            AND ${ELIGIBLE_JOB_FOR_UPDATE}
            AND revision = ?
            AND next_due_at = ?
            AND ${OCCURRENCE_EXISTS_FOR_UPDATE}`,
      )
      .bind(nextDue, runId, nowIso, job.id, job.revision, dueAt);
  }
  return database
    .prepare(
      `UPDATE content_jobs
          SET next_due_at = ?,
              updated_at = ?
        WHERE id = ?
          AND state = 'active'
          AND ${ELIGIBLE_JOB_FOR_UPDATE}
          AND revision = ?
          AND next_due_at = ?
          AND ${OCCURRENCE_EXISTS_FOR_UPDATE}`,
    )
    .bind(nextDue, nowIso, job.id, job.revision, dueAt);
}

async function admitSlot(
  database: D1Database,
  job: ContentJob,
  send: ContentJobSend,
  nowMs: number,
  nowIso: string,
): Promise<Admission> {
  const dueAt = job.nextDueAt;
  const customerId = job.customerId;
  if (!dueAt) return { status: "none", customerId };
  const dueMs = Date.parse(dueAt);
  if (!Number.isFinite(dueMs)) return { status: "none", customerId };

  const late = nowMs - dueMs > DUE_LATENESS_MS;
  const blocker = late ? null : await openHold(database, job.id);
  const outcome = late ? "missed" : blocker ? "held" : "running";
  const reasonCode = late ? "slot_missed" : blocker ? "blocked_by_open_hold" : null;
  const reasonDetail = blocker ? `Open hold: ${blocker}` : null;
  const occurrenceKey = `slot:${dueAt}`;
  const runId = crypto.randomUUID();
  const generationKey = await generationKeyFor(job.id, job.revision, occurrenceKey);
  const definitionJson = JSON.stringify(frozenDefinition(job));
  const owner = outcome === "running" ? `slot:${crypto.randomUUID()}` : null;
  const leaseExpiresAt = owner ? isoInstant(nowMs + LEASE_MS) : null;
  const finishedAt = outcome === "running" ? null : nowIso;
  const next = nextOccurrenceAt(job.schedule, outcome === "running" ? dueMs : nowMs);
  const nextDue = next === null ? null : isoInstant(next);

  const values: D1Value[] = [
    runId,
    definitionJson,
    occurrenceKey,
    outcome,
    reasonCode,
    reasonDetail,
    owner,
    leaseExpiresAt,
    generationKey,
    nowIso,
    nowIso,
    finishedAt,
    job.id,
    job.revision,
    dueAt,
    nowIso,
  ];

  let holdGuard = "";
  if (outcome === "running") {
    holdGuard = `AND NOT ${HOLD_EXISTS_GUARD}`;
  } else if (outcome === "held") {
    holdGuard = `AND ${HOLD_MATCHES_GUARD}`;
    values.push(blocker);
  }

  const insertRun = database
    .prepare(
      `INSERT INTO content_job_runs
        (id, job_id, definition_revision, definition_json, occurrence_key, trigger, stage, outcome,
         reason_code, reason_detail, lease_owner, lease_expires_at, attempt, generation_key,
         created_at, updated_at, finished_at)
       SELECT ?, j.id, j.revision, ?, ?, 'schedule', 'claimed', ?, ?, ?, ?, ?, 1, ?, ?, ?, ?
         FROM content_jobs j
        WHERE j.id = ?
          AND ${ELIGIBLE_JOB}
          AND j.revision = ?
          AND j.next_due_at = ?
          AND j.next_due_at IS NOT NULL
          AND j.next_due_at <= ?
          ${holdGuard}
       ON CONFLICT (job_id, definition_revision, occurrence_key) DO NOTHING`,
    )
    .bind(...values);

  const advance = updateScheduleStatement(database, {
    job,
    dueAt,
    runId,
    nextDue,
    nowIso,
    countMissed: outcome === "missed",
  });

  const results = await database.batch([insertRun, advance]);
  const inserted = (results[0]?.meta.changes ?? 0) > 0;
  const advanced = (results[1]?.meta.changes ?? 0) > 0;

  if (!inserted) return { status: "none", customerId };
  if (outcome === "missed") return { status: "missed", customerId };
  if (outcome === "held") return { status: "blocked", customerId };
  if (!advanced || !owner) return { status: "none", customerId };

  const run = await readContentJobRun(database, runId);
  if (!run) return { status: "none", customerId };
  const dispatchFailed = (await dispatchContentJob(database, run, owner, send, nowMs)) === "failed";
  return { status: "claimed", run, leaseOwner: owner, customerId, dispatchFailed };
}

/**
 * Admit at most two pages of twenty scheduled draft slots for this UTC minute, then enqueue the
 * claimed occurrences through the existing queue_v1 dispatcher. Recovery is deliberately not run.
 */
export async function sweepScheduledDrafts(
  database: D1Database,
  send: ContentJobSend,
  nowMs: number,
): Promise<ScheduledDraftSweepCounts> {
  if (!Number.isFinite(nowMs)) throw new RangeError("nowMs must be a finite UTC instant in milliseconds");
  const nowIso = isoInstant(nowMs);
  const counts: ScheduledDraftSweepCounts = { claimed: 0, missed: 0, blocked: 0, dispatchFailed: 0 };
  const used = await usedBudgetThisMinute(database, nowMs);
  let budget = Math.max(0, SCHEDULED_DRAFT_MAX_PER_MINUTE - used);

  let afterCustomer: string | null | undefined;
  for (let page = 0; page < SCHEDULED_DRAFT_PAGES_PER_MINUTE && budget > 0; page += 1) {
    const limit = Math.min(SCHEDULED_DRAFT_PAGE_SIZE, budget);
    if (afterCustomer === undefined) afterCustomer = await derivePreviousCustomer(database, nowMs, nowIso);
    const rows = await selectCandidates(database, nowIso, afterCustomer, limit);
    if (rows.length === 0) break;

    let lastInsertedCustomer: string | null = null;
    for (const row of rows) {
      const job = jobFromRow(row);
      const admission = await admitSlot(database, job, send, nowMs, nowIso);
      if (admission.status === "none") continue;
      lastInsertedCustomer = admission.customerId;
      if (admission.status === "claimed") {
        counts.claimed += 1;
        if (admission.dispatchFailed) counts.dispatchFailed += 1;
      } else if (admission.status === "missed") {
        counts.missed += 1;
      } else {
        counts.blocked += 1;
      }
    }
    budget -= rows.length;
    if (lastInsertedCustomer !== null) afterCustomer = lastInsertedCustomer;
    if (rows.length < limit) break;
  }
  return counts;
}
