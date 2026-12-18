import type { ResearchAssessmentReceiptLoadResult } from "@/lib/content-job-research-assessment-receipt";
import type { ResearchAssessmentJobSummaryStatus } from "@/lib/content-job-research-assessment-summary";

/**
 * Read-only server-rendered Editorial research-assessment receipt.
 *
 * Uses the existing Jobs `ops-*` surfaces: a plain `ops-facts` panel with the allowlisted status
 * badge and fixed summary copy. It deliberately has no forms, buttons, links or generation,
 * approval or delivery controls, and it never renders execution ids, job ids, lease/assignment
 * data, raw reason codes or internal JSON. Missing and foreign ids produce the same neutral
 * unavailable panel.
 */
const STATUS_TONE: Readonly<Record<ResearchAssessmentJobSummaryStatus, string>> = {
  queued: "unknown",
  assessing: "running",
  dispatch_failed: "failed",
  recovery_exhausted: "failed",
  reconciliation_required: "waiting_human",
  interrupted: "failed",
  new: "succeeded",
  update_existing: "succeeded",
  skip: "succeeded",
  needs_reporting: "waiting_human",
  hold: "waiting_human",
};

export function ResearchAssessmentReceipt({
  receipt,
}: {
  receipt: ResearchAssessmentReceiptLoadResult;
}) {
  if (receipt.state !== "available") {
    return (
      <section className="ops-facts" aria-label="Editorial research assessment">
        <h2>Editorial research assessment</h2>
        <p className="ops-muted">This assessment receipt is not available.</p>
      </section>
    );
  }

  const { summary } = receipt;
  return (
    <section className="ops-facts" aria-label="Editorial research assessment">
      <div className="ops-section-title">
        <h2>Editorial research assessment</h2>
        <span className="ops-status" data-status={STATUS_TONE[summary.status]}>
          {summary.title}
        </span>
      </div>
      <p>{summary.detail}</p>
    </section>
  );
}
