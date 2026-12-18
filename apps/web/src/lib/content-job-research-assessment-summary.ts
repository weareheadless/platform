/**
 * Isolated tenant-scoped Jobs research-assessment summary read model.
 *
 * NOT wired to generation, jobs, scheduler, Worker or queue behavior. The existing Jobs
 * job-detail route uses only the isolated receipt loader
 * (`content-job-research-assessment-receipt.ts`) for a read-only `?assessment=<executionId>`
 * query; ordinary job pages and generic run loaders are unchanged.
 * It reads only through `readResearchAssessmentRunForCustomer` from the isolated persistence
 * module, samples the trusted clock after that read, and returns a minimal allowlisted
 * plain-language status. Editorial owns the assessment decisions; shared research data does not
 * recommend content. It never exposes persisted intent, dispatch/lease credentials, evidence,
 * provider/Editorial data, raw reason codes, internal JSON or tokens, and never implies a draft
 * was created, verified, approved or published.
 */
import type { D1Database } from "./d1";
import { RESEARCH_ASSESSMENT_DECISIONS } from "./editorial-research-assessment-client";
import {
  RESEARCH_ASSESSMENT_CLAIMED_STAGE,
  RESEARCH_ASSESSMENT_HELD_STAGE,
  RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
  RESEARCH_ASSESSMENT_INTERRUPTED_REASON_CODE,
  RESEARCH_ASSESSMENT_INTERRUPTED_STAGE,
  RESEARCH_ASSESSMENT_RECONCILIATION_STAGE,
  RESEARCH_ASSESSMENT_RECOVERY_EXHAUSTED_REASON_CODE,
  readResearchAssessmentRunForCustomer,
  type ResearchAssessmentRunRecord,
} from "./content-job-research-assessment";

export const RESEARCH_ASSESSMENT_JOB_SUMMARY_STATUSES = [
  "queued",
  "assessing",
  "dispatch_failed",
  "recovery_exhausted",
  "reconciliation_required",
  "interrupted",
  "new",
  "update_existing",
  "skip",
  "needs_reporting",
  "hold",
] as const;

export type ResearchAssessmentJobSummaryStatus =
  (typeof RESEARCH_ASSESSMENT_JOB_SUMMARY_STATUSES)[number];

export type ResearchAssessmentJobSummary = {
  status: ResearchAssessmentJobSummaryStatus;
  title: string;
  detail: string;
};

export type ResearchAssessmentJobSummaryReadResult =
  | { state: "available"; summary: ResearchAssessmentJobSummary }
  | { state: "rejected"; reason: "not_found" | "inconsistent_state" };

const SUMMARY_COPY: Readonly<
  Record<ResearchAssessmentJobSummaryStatus, { title: string; detail: string }>
> = {
  queued: {
    title: "Queued",
    detail: "The Editorial research assessment is waiting to start.",
  },
  assessing: {
    title: "Assessing",
    detail: "The Editorial research assessment is in progress.",
  },
  dispatch_failed: {
    title: "Not started",
    detail:
      "The Editorial research assessment could not be queued and was not run. No recommendation is available.",
  },
  recovery_exhausted: {
    title: "Not started",
    detail:
      "The Editorial research assessment could not be started and was not run. No recommendation is available.",
  },
  reconciliation_required: {
    title: "Interrupted",
    detail:
      "The Editorial research assessment was interrupted and needs reconciliation. No recommendation is available yet.",
  },
  interrupted: {
    title: "Interrupted",
    detail:
      "The Editorial research assessment was interrupted before a recommendation was recorded. No recommendation is available.",
  },
  new: {
    title: "Editorial suggests new content",
    detail: "Editorial's research assessment suggests new coverage for this topic.",
  },
  update_existing: {
    title: "Editorial suggests an update",
    detail: "Editorial's research assessment suggests updating existing content.",
  },
  skip: {
    title: "Editorial suggests no action",
    detail: "Editorial's research assessment recommends no editorial action for this topic.",
  },
  needs_reporting: {
    title: "Editorial needs more information",
    detail: "Editorial needs more information before it can make a research assessment decision.",
  },
  hold: {
    title: "Editorial needs review",
    detail: "Editorial's research assessment needs a person to review it.",
  },
};

const ALLOWED_DECISIONS: ReadonlySet<string> = new Set(RESEARCH_ASSESSMENT_DECISIONS);

function summaryFor(status: ResearchAssessmentJobSummaryStatus): ResearchAssessmentJobSummary {
  const copy = SUMMARY_COPY[status];
  return { status, title: copy.title, detail: copy.detail };
}

function consistentStatus(
  record: ResearchAssessmentRunRecord,
  nowMs: number,
): ResearchAssessmentJobSummaryStatus | null {
  const { run, dispatch, result } = record;

  if (run.stage === RESEARCH_ASSESSMENT_CLAIMED_STAGE) {
    if (
      run.outcome === "held" &&
      run.reasonCode === "queue_unavailable" &&
      run.finishedAt !== null &&
      Number.isFinite(Date.parse(run.finishedAt)) &&
      run.leaseOwner === null &&
      run.leaseExpiresAt === null &&
      result === null &&
      dispatch === null
    ) {
      // The assessment-specific dispatch-failure CAS marks an unqueued claimed run as
      // held/queue_unavailable before any worker begins. It is a truthful terminal non-start,
      // never queued or assessing. Generic dispatchContentJob refuses assessment rows entirely.
      return "dispatch_failed";
    }
    if (
      run.outcome === "failed" &&
      run.reasonCode === RESEARCH_ASSESSMENT_RECOVERY_EXHAUSTED_REASON_CODE &&
      run.finishedAt !== null &&
      Number.isFinite(Date.parse(run.finishedAt)) &&
      run.leaseOwner === null &&
      run.leaseExpiresAt === null &&
      result === null &&
      dispatch === null
    ) {
      // Bounded recovery exhausted a never-started claimed run. This is a truthful fixed
      // "Not started" terminal state, never queued, assessing, succeeded or a recommendation.
      return "recovery_exhausted";
    }
    // A pre-start run can be expired while waiting for pickup and still remains queued.
    if (run.outcome !== "running" || result !== null || dispatch !== null) return null;
    return "queued";
  }

  if (run.stage === RESEARCH_ASSESSMENT_INFLIGHT_STAGE) {
    if (run.outcome !== "running" || result !== null || !dispatch) return null;
    if (
      run.leaseOwner === null ||
      !run.leaseExpiresAt ||
      !Number.isFinite(Date.parse(run.leaseExpiresAt))
    ) {
      return null;
    }
    const leaseExpiresAtMs = Date.parse(run.leaseExpiresAt);
    const activeDispatch =
      run.leaseOwner === dispatch.leaseOwner &&
      run.attempt === dispatch.attempt &&
      run.leaseExpiresAt === dispatch.leaseExpiresAt;
    if (activeDispatch) {
      return leaseExpiresAtMs <= nowMs ? "reconciliation_required" : "assessing";
    }
    const recoveredPendingReconciliation =
      run.leaseOwner !== dispatch.leaseOwner && run.attempt > dispatch.attempt;
    return recoveredPendingReconciliation ? "reconciliation_required" : null;
  }

  if (run.stage === RESEARCH_ASSESSMENT_RECONCILIATION_STAGE) {
    if (
      run.outcome !== "held" ||
      result !== null ||
      !dispatch ||
      run.attempt <= dispatch.attempt ||
      run.leaseOwner !== null ||
      run.leaseExpiresAt !== null
    ) {
      return null;
    }
    return "reconciliation_required";
  }

  if (run.stage === RESEARCH_ASSESSMENT_INTERRUPTED_STAGE) {
    if (
      run.outcome !== "held" ||
      result !== null ||
      !dispatch ||
      run.attempt !== dispatch.attempt ||
      run.leaseOwner !== null ||
      run.leaseExpiresAt !== null ||
      run.reasonCode !== RESEARCH_ASSESSMENT_INTERRUPTED_REASON_CODE ||
      run.finishedAt === null ||
      !Number.isFinite(Date.parse(run.finishedAt))
    ) {
      return null;
    }
    return "interrupted";
  }

  if (run.stage === RESEARCH_ASSESSMENT_HELD_STAGE) {
    if (
      run.outcome !== "held" ||
      result === null ||
      !dispatch ||
      run.attempt !== dispatch.attempt ||
      run.leaseOwner !== null ||
      run.leaseExpiresAt !== null ||
      !ALLOWED_DECISIONS.has(result.decision)
    ) {
      return null;
    }
    return result.decision;
  }

  return null;
}

/**
 * Read one tenant-scoped plain-language assessment summary for the Jobs job-detail route.
 *
 * - Wrong customer, wrong job/run, missing run or non-assessment run returns rejected
 *   `not_found` without exposing whether the run exists elsewhere.
 * - Any unexpected stage/outcome/result/dispatch combination fails closed as rejected
 *   `inconsistent_state`.
 * - Available summaries contain only an allowlisted status and fixed plain-language copy.
 */
export async function readResearchAssessmentJobSummary(
  database: D1Database,
  customerId: string,
  jobId: string,
  runId: string,
  now: () => number = () => Date.now(),
): Promise<ResearchAssessmentJobSummaryReadResult> {
  if (!customerId || !jobId || !runId) {
    return { state: "rejected", reason: "not_found" };
  }
  const record = await readResearchAssessmentRunForCustomer(
    database,
    customerId,
    jobId,
    runId,
  );
  if (!record) return { state: "rejected", reason: "not_found" };
  if (
    record.intent.ownerId !== customerId ||
    record.intent.jobId !== jobId ||
    record.run.jobId !== jobId
  ) {
    return { state: "rejected", reason: "not_found" };
  }
  // Sample the trusted clock after the awaited scoped read, then apply expiry synchronously.
  let nowMs: number;
  try {
    nowMs = now();
  } catch {
    return { state: "rejected", reason: "inconsistent_state" };
  }
  if (!Number.isFinite(nowMs)) {
    return { state: "rejected", reason: "inconsistent_state" };
  }
  const status = consistentStatus(record, nowMs);
  if (!status) return { state: "rejected", reason: "inconsistent_state" };
  return { state: "available", summary: summaryFor(status) };
}
