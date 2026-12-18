/**
 * Isolated scoped loader and URL helper for a read-only Jobs research-assessment receipt.
 *
 * NOT wired: no page, route, action, Worker or shared entrypoint imports this module. It is
 * intended for the existing job-detail route to call later when the `?assessment=<executionId>`
 * query names one execution. The caller must pass the already authorized owner id (never the
 * `"all"` operator view); this module explicitly re-checks that the job belongs to that owner,
 * that the exact execution belongs to that job, and then returns only the allowlisted summary
 * from `content-job-research-assessment-summary.ts`. It never falls back to the latest run,
 * makes no external service call, and maps missing/foreign/rejected IDs to one indistinguishable
 * unavailable result without exposing raw reasons or internal identifiers.
 */
import { readContentJob, readContentJobRunForCustomer } from "./content-jobs";
import type { D1Database } from "./d1";
import {
  readResearchAssessmentJobSummary,
  type ResearchAssessmentJobSummary,
} from "./content-job-research-assessment-summary";

export const RESEARCH_ASSESSMENT_RECEIPT_QUERY_PARAM = "assessment" as const;

export type ResearchAssessmentReceiptLoadResult =
  | { state: "available"; summary: ResearchAssessmentJobSummary }
  | { state: "unavailable" };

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
 * Load one authorized owner's read-only assessment receipt for an exact job execution.
 *
 * - Rejects `"all"`, empty ids, an owner that does not own the job, a missing job, or an
 *   execution that does not belong to that exact job as `unavailable` without a reason.
 * - Uses only the summary reader and its fail-closed state checks; never selects the latest run.
 * - The trusted clock is passed through to the summary reader and sampled after its scoped read.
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

  const job = await readContentJob(database, ownerId, jobId);
  if (!job || job.id !== jobId || job.customerId !== ownerId) {
    return { state: "unavailable" };
  }

  const execution = await readContentJobRunForCustomer(database, ownerId, jobId, executionId);
  if (!execution || execution.id !== executionId || execution.jobId !== jobId) {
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
}
