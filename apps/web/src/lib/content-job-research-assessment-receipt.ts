/**
 * Isolated scoped loader and URL helper for a read-only Jobs research-assessment receipt.
 *
 * Read-only job-detail query support: the existing Jobs job-detail page imports the exact
 * execution receipt loader for `?assessment=<executionId>` after `requireAccess`, plus a separate
 * owner-scoped latest-link helper for discoverability on the generic detail path. Nothing here
 * activates jobs, scheduler, Worker or queue behavior. The exact loader requires the authorized
 * owner id (never the `"all"` operator view), re-checks that the job and exact execution belong to
 * that owner and that the execution carries an assessment stage before reading proposed additive
 * columns, and returns only the allowlisted summary from
 * `content-job-research-assessment-summary.ts`. It never falls back to the latest run, makes no
 * external service call, and maps missing/foreign/rejected IDs or any read failure to one
 * indistinguishable unavailable result without exposing raw reasons or internal identifiers. The
 * latest-link helper itself uses only ordinary marker columns, requires both markers and an owner
 * match, and returns no link on conflict or failure.
 */
import { readContentJob, readContentJobRunForCustomer } from "./content-jobs";
import type { D1Database } from "./d1";
import {
  RESEARCH_ASSESSMENT_OCCURRENCE_PREFIX,
  RESEARCH_ASSESSMENT_STAGE_PREFIX,
} from "./content-job-run-markers";
import {
  RESEARCH_ASSESSMENT_CLAIMED_STAGE,
  RESEARCH_ASSESSMENT_HELD_STAGE,
  RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
  RESEARCH_ASSESSMENT_INTERRUPTED_STAGE,
  RESEARCH_ASSESSMENT_RECONCILIATION_STAGE,
} from "./content-job-research-assessment";
import {
  readResearchAssessmentJobSummary,
  type ResearchAssessmentJobSummary,
} from "./content-job-research-assessment-summary";

export const RESEARCH_ASSESSMENT_RECEIPT_QUERY_PARAM = "assessment" as const;

export type ResearchAssessmentReceiptLoadResult =
  | { state: "available"; summary: ResearchAssessmentJobSummary }
  | { state: "unavailable" };

const ASSESSMENT_STAGES: ReadonlySet<string> = new Set([
  RESEARCH_ASSESSMENT_CLAIMED_STAGE,
  RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
  RESEARCH_ASSESSMENT_HELD_STAGE,
  RESEARCH_ASSESSMENT_INTERRUPTED_STAGE,
  RESEARCH_ASSESSMENT_RECONCILIATION_STAGE,
]);

/**
 * Build the job-detail link for one exact assessment execution.
 *
 * The assessment parameter is part of the URL, not a latest-run lookup. Missing or foreign ids
 * still render the same unavailable receipt because the loader fails closed.
 */
export function researchAssessmentReceiptHref(
  ownerId: string,
  jobId: string,
  executionId: string,
): string {
  const path = `/c/${encodeURIComponent(ownerId)}/jobs/${encodeURIComponent(jobId)}`;
  return `${path}?${RESEARCH_ASSESSMENT_RECEIPT_QUERY_PARAM}=${encodeURIComponent(executionId)}`;
}

/**
 * Build one authorized owner-scoped link to the latest assessment execution for a job.
 *
 * Read-only and fail-closed: uses only ordinary `stage`/`occurrence_key` columns (so a
 * pre-migration database works), requires the job and latest marker row to belong to `ownerId`,
 * requires both assessment markers plus a known assessment stage (conflicting markers return
 * null), and performs at most one query. It never loads per-run summaries or exposes raw
 * internal fields; the link leads to the existing exact-execution receipt branch.
 */
export async function latestResearchAssessmentReceiptHref(
  database: D1Database,
  ownerId: string,
  jobId: string,
): Promise<string | null> {
  if (
    typeof ownerId !== "string" ||
    !ownerId ||
    ownerId === "all" ||
    typeof jobId !== "string" ||
    !jobId
  ) {
    return null;
  }
  try {
    const row = await database
      .prepare(
        `SELECT r.id AS runId, r.stage, r.occurrence_key AS occurrenceKey
           FROM content_job_runs r
           JOIN content_jobs j ON j.id = r.job_id
          WHERE r.job_id = ?1
            AND j.customer_id = ?2
            AND (r.stage GLOB ?3 OR r.occurrence_key GLOB ?4)
          ORDER BY r.created_at DESC, r.id DESC
          LIMIT 1`,
      )
      .bind(
        jobId,
        ownerId,
        `${RESEARCH_ASSESSMENT_STAGE_PREFIX}*`,
        `${RESEARCH_ASSESSMENT_OCCURRENCE_PREFIX}*`,
      )
      .first<{ runId: string; stage: string; occurrenceKey: string }>();
    if (!row) return null;
    const stageMarker = row.stage.startsWith(RESEARCH_ASSESSMENT_STAGE_PREFIX);
    const occurrenceMarker = row.occurrenceKey.startsWith(RESEARCH_ASSESSMENT_OCCURRENCE_PREFIX);
    if (!stageMarker || !occurrenceMarker || !ASSESSMENT_STAGES.has(row.stage)) return null;
    return researchAssessmentReceiptHref(ownerId, jobId, row.runId);
  } catch {
    return null;
  }
}

/**
 * Load one authorized owner's read-only assessment receipt for an exact job execution.
 *
 * - Rejects `"all"`, empty ids, an owner that does not own the job, a missing job, or an
 *   execution that does not belong to that exact job as `unavailable` without a reason.
 * - Checks the already-read execution's ordinary `stage` before the summary reader touches the
 *   proposed additive assessment columns, so a pre-migration database with ordinary jobs/runs
 *   fails closed without a missing-column exception.
 * - Uses only the summary reader and its fail-closed state checks; never selects the latest run.
 * - Catches read failures and returns the same `unavailable` result; no exception leaks to the
 *   page. The trusted clock is passed through to the summary reader and sampled after its read.
 */
export async function loadResearchAssessmentReceipt(
  database: D1Database,
  ownerId: string,
  jobId: string,
  executionId: string | null | undefined,
  now: () => number = () => Date.now(),
): Promise<ResearchAssessmentReceiptLoadResult> {
  if (
    typeof ownerId !== "string" ||
    !ownerId ||
    ownerId === "all" ||
    typeof jobId !== "string" ||
    !jobId ||
    typeof executionId !== "string" ||
    !executionId
  ) {
    return { state: "unavailable" };
  }

  try {
    const job = await readContentJob(database, ownerId, jobId);
    if (!job || job.id !== jobId || job.customerId !== ownerId) {
      return { state: "unavailable" };
    }

    const execution = await readContentJobRunForCustomer(database, ownerId, jobId, executionId);
    if (!execution || execution.id !== executionId || execution.jobId !== jobId) {
      return { state: "unavailable" };
    }
    if (!ASSESSMENT_STAGES.has(execution.stage)) {
      // Ordinary pre-migration runs are not assessment executions; never query proposed columns.
      return { state: "unavailable" };
    }

    const summary = await readResearchAssessmentJobSummary(
      database,
      ownerId,
      jobId,
      executionId,
      now,
    );
    if (summary.state !== "available") return { state: "unavailable" };
    return { state: "available", summary: summary.summary };
  } catch {
    return { state: "unavailable" };
  }
}
