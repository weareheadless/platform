/**
 * Test-only isolated acceptance consumer for the Platform Jobs -> research assessment rehearsal.
 *
 * This is NOT production runtime code and is never imported by the Worker, routes or jobs. It
 * performs one guarded assessment attempt against an already claimed `content_job_runs` row:
 *
 * 1. fence the execution, definition revision, stage, lease owner/expiry and owning customer;
 * 2. resolve the immutable execution scope + expected assignment from the injected test-only
 *    scoped binding store, validating tenant/site/provider-run and original claim identity against
 *    the frozen job/run rather than trusting a caller-passed expected assignment;
 * 3. for a fresh `claimed` delivery, atomically CAS `claimed -> assessing` before any provider,
 *    lookup or Editorial call, so simultaneous same-message deliveries cannot both proceed;
 * 4. for an `assessing` delivery:
 *    - reject a same-owner duplicate while its lease is live (`delivery_in_progress`);
 *    - reject a message whose owner is not the current lease owner (`lease_mismatch`, stale worker);
 *    - on an authoritative fresh re-lease (attempt advanced and owner changed from the immutable
 *      original claim), terminalize the ambiguous execution as `reconciliation_required` with a
 *      guarded CAS, without retrying the assessment POST or touching generation/delivery;
 * 5. read the validated provider handoff through the real Platform market-intelligence client
 *    (exactly its two provider GETs);
 * 6. resolve the trusted Editorial context through Platform's `research-assessment-lookup/1`
 *    producer JSON (passed separately from the assessment POST);
 * 7. submit exactly one authenticated assessment POST through the injected Editorial boundary;
 * 8. persist only a bounded safe recommendation on a terminal held run using the existing
 *    generic run hold fields (`stage`, `outcome`, `reason_code`, `reason_detail`, `finished_at`,
 *    lease release) with a guarded UPDATE conditional on `stage = 'assessing'`, the original
 *    attempt/lease owner/expiry and a fresh clock reading still before that expiry. It never
 *    writes the artifact `assessment` column, evidence counts, outputs, draft/approval or delivery
 *    fields.
 *
 * The real `runContentJob` is deliberately not called: its next stages would proceed to evidence
 * manifest composition and Editorial generation/draft/delivery. A stale, duplicate or expired
 * delivery is rejected before any provider, lookup or Editorial call and before any row update. If
 * a call fails or the lease expires after the CAS, the row remains `running` at `assessing` with
 * its lease for Platform recovery to re-lease. This helper never retries the POST or forges a
 * successful assessment; an expired in-flight attempt is ambiguous until an authoritative fresh
 * re-lease reconciles it as reconciliation-required.
 */
import {
  readContentJob,
  readContentJobRun,
  readContentJobRunForCustomer,
  type ContentJobMessage,
  type ContentJobRun,
} from "@/lib/content-jobs";
import { isoInstant } from "@/lib/content-job-schedule";
import type { D1Database } from "@/lib/d1";
import type {
  EditorialResearchAssessmentResult,
  ResearchAssessmentDecision,
} from "@/lib/editorial-research-assessment-client";
import type {
  PlatformResearchAssessmentLookup,
  ResearchAssessmentLookupResponse,
} from "@/lib/editorial-research-assessment-lookup";
import type { HttpMarketIntelligenceClient } from "@/lib/market-intelligence";
import type { MarketIntelligenceEditorialHandoff } from "@/lib/market-intelligence-editorial-handoff";
import type { IsolatedExecutionAssignmentStore } from "./editorial_research_assessment_binding_store";

export const ISOLATED_ASSESSMENT_STAGE = "research_assessed" as const;
export const ISOLATED_ASSESSING_STAGE = "assessing" as const;
export const ISOLATED_RECONCILIATION_STAGE = "reconciliation_required" as const;
export const ISOLATED_RECONCILIATION_REASON_CODE =
  "research_assessment_reconciliation_required" as const;
export const ISOLATED_RECONCILIATION_REASON_DETAIL =
  "An in-flight research assessment delivery expired and was re-leased. Reconciliation is required; no assessment retry, generation, approval or delivery was attempted." as const;

export type IsolatedEditorialAssessmentBoundary = {
  assess(input: {
    tenantId: string;
    runId: string;
    handoff: MarketIntelligenceEditorialHandoff;
    lookup: ResearchAssessmentLookupResponse;
  }): Promise<EditorialResearchAssessmentResult>;
};

export type IsolatedAssessmentRejection =
  | "execution_missing"
  | "definition_mismatch"
  | "customer_mismatch"
  | "revision_mismatch"
  | "terminal"
  | "stage_mismatch"
  | "lease_mismatch"
  | "lease_expired"
  | "binding_missing"
  | "binding_mismatch"
  | "delivery_in_progress"
  | "recovery_not_authoritative"
  | "fence_lost";

export type IsolatedAssessmentOutcome =
  | {
      state: "held";
      run: ContentJobRun;
      recommendation: { decision: ResearchAssessmentDecision; reason: string };
    }
  | { state: "reconciliation_required"; run: ContentJobRun }
  | { state: "rejected"; reason: IsolatedAssessmentRejection }
  | {
      state: "failed";
      reason:
        | "provider_not_validated"
        | "lookup_unavailable"
        | "lookup_mismatch"
        | "assessment_unavailable"
        | "persist_failed";
    };

export type IsolatedAssessmentConsumerInput = {
  database: D1Database;
  customerId: string;
  message: ContentJobMessage;
  /** Injected clock, read fresh at claim/CAS, recovery reconciliation and completion. */
  now: () => number;
  provider: Pick<HttpMarketIntelligenceClient, "readCompletedRunForEditorial">;
  /** Trusted immutable execution -> assignment bindings, scoped by customer/job/execution/revision. */
  assignments: IsolatedExecutionAssignmentStore;
  lookup: PlatformResearchAssessmentLookup;
  editorial: IsolatedEditorialAssessmentBoundary;
  /** Diagnostic only: lets a test simulate a concurrent lease change or clock advance before persist. */
  beforePersist?: () => void | Promise<void>;
};

function frozenIdentityOf(
  definitionJson: string,
): {
  jobId: string;
  customerId: string;
  definitionRevision: number;
  destinationRef: string;
} | null {
  try {
    const parsed = JSON.parse(definitionJson) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (
      typeof record.jobId !== "string" ||
      typeof record.customerId !== "string" ||
      typeof record.definitionRevision !== "number" ||
      !Number.isInteger(record.definitionRevision) ||
      typeof record.destinationRef !== "string"
    ) {
      return null;
    }
    return {
      jobId: record.jobId,
      customerId: record.customerId,
      definitionRevision: record.definitionRevision,
      destinationRef: record.destinationRef,
    };
  } catch {
    return null;
  }
}

const ARTIFACT_COLUMNS_NULL = `assessment IS NULL AND editorial_evidence_json IS NULL
  AND editorial_post_id IS NULL AND artifact_hash IS NULL
  AND context_revision IS NULL
  AND provider_manifest_id IS NULL AND provider_manifest_hash IS NULL
  AND provider_manifest_item_count IS NULL AND provider_gaps_json IS NULL
  AND submission_tenant IS NULL AND submission_digest IS NULL
  AND locale_outputs_json IS NULL AND destination_schema_json IS NULL
  AND approval_hash IS NULL AND approval_actor IS NULL
  AND delivery_operation_key IS NULL AND external_entry_id IS NULL
  AND external_revision IS NULL AND delivery_receipt IS NULL`;

export async function consumeResearchAssessment(
  input: IsolatedAssessmentConsumerInput,
): Promise<IsolatedAssessmentOutcome> {
  const { database, customerId, message } = input;
  const run = await readContentJobRun(database, message.executionId);
  if (!run) return { state: "rejected", reason: "execution_missing" };

  const frozen = frozenIdentityOf(run.definitionJson);
  if (!frozen || frozen.jobId !== run.jobId || frozen.definitionRevision !== run.definitionRevision) {
    return { state: "rejected", reason: "definition_mismatch" };
  }
  if (frozen.customerId !== customerId) {
    return { state: "rejected", reason: "customer_mismatch" };
  }
  const job = await readContentJob(database, customerId, run.jobId);
  if (!job || job.customerId !== customerId) {
    return { state: "rejected", reason: "customer_mismatch" };
  }
  if (job.destinationRef !== frozen.destinationRef) {
    return { state: "rejected", reason: "definition_mismatch" };
  }
  if (
    message.definitionRevision !== run.definitionRevision ||
    frozen.definitionRevision !== run.definitionRevision
  ) {
    return { state: "rejected", reason: "revision_mismatch" };
  }
  if (run.outcome !== "running") return { state: "rejected", reason: "terminal" };
  if (run.stage !== "claimed" && run.stage !== "assessing") {
    return { state: "rejected", reason: "stage_mismatch" };
  }
  if (!run.leaseOwner || run.leaseOwner !== message.leaseOwner) {
    return { state: "rejected", reason: "lease_mismatch" };
  }
  if (!run.leaseExpiresAt || !Number.isFinite(Date.parse(run.leaseExpiresAt))) {
    return { state: "rejected", reason: "lease_expired" };
  }

  const binding = await input.assignments.read({
    customerId,
    jobId: run.jobId,
    executionId: run.id,
    definitionRevision: run.definitionRevision,
  });
  if (!binding) return { state: "rejected", reason: "binding_missing" };
  const scope = binding.scope;
  if (
    scope.customerId !== customerId ||
    scope.jobId !== run.jobId ||
    scope.executionId !== run.id ||
    scope.definitionRevision !== run.definitionRevision ||
    !scope.siteId ||
    scope.siteId !== job.destinationRef ||
    scope.siteId !== frozen.destinationRef ||
    !scope.providerRunId ||
    !scope.originalLeaseOwner ||
    !Number.isInteger(scope.originalAttempt) ||
    scope.originalAttempt < 1
  ) {
    return { state: "rejected", reason: "binding_mismatch" };
  }
  const expectedAssignment = binding.expectedAssignment;
  const identity = expectedAssignment?.identity;
  if (
    !identity ||
    identity.tenantId !== scope.customerId ||
    identity.siteId !== scope.siteId ||
    identity.runId !== scope.providerRunId
  ) {
    return { state: "rejected", reason: "binding_mismatch" };
  }

  if (run.stage === "assessing") {
    const reconcileNowMs = input.now();
    if (!Number.isFinite(reconcileNowMs)) {
      return { state: "rejected", reason: "lease_expired" };
    }
    if (Date.parse(run.leaseExpiresAt) <= reconcileNowMs) {
      return { state: "rejected", reason: "lease_expired" };
    }
    const sameOriginalLease =
      run.leaseOwner === scope.originalLeaseOwner && run.attempt === scope.originalAttempt;
    if (sameOriginalLease) {
      return { state: "rejected", reason: "delivery_in_progress" };
    }
    const authoritativeReLease =
      run.attempt > scope.originalAttempt && run.leaseOwner !== scope.originalLeaseOwner;
    if (!authoritativeReLease) {
      return { state: "rejected", reason: "recovery_not_authoritative" };
    }

    // An expired in-flight assessment is ambiguous. On an authoritative fresh re-lease, close it
    // as reconciliation-required with a guarded CAS; never retry the POST or touch generation.
    const reconcileNow = isoInstant(reconcileNowMs);
    const reconciled = await database
      .prepare(
        `UPDATE content_job_runs
            SET stage = ?1, outcome = 'held', reason_code = ?2, reason_detail = ?3,
                finished_at = ?4, lease_owner = NULL, lease_expires_at = NULL, updated_at = ?4
          WHERE id = ?5 AND job_id = ?6 AND definition_revision = ?7
            AND outcome = 'running' AND stage = ?8
            AND lease_owner = ?9 AND lease_owner <> ?10
            AND attempt = ?11 AND attempt > ?12
            AND lease_expires_at = ?13 AND lease_expires_at > ?4
            AND definition_json = ?14
            AND EXISTS (
              SELECT 1 FROM content_jobs j
               WHERE j.id = content_job_runs.job_id AND j.customer_id = ?15
            )
            AND ${ARTIFACT_COLUMNS_NULL}`,
      )
      .bind(
        ISOLATED_RECONCILIATION_STAGE,
        ISOLATED_RECONCILIATION_REASON_CODE,
        ISOLATED_RECONCILIATION_REASON_DETAIL,
        reconcileNow,
        run.id,
        run.jobId,
        run.definitionRevision,
        ISOLATED_ASSESSING_STAGE,
        message.leaseOwner,
        scope.originalLeaseOwner,
        run.attempt,
        scope.originalAttempt,
        run.leaseExpiresAt,
        run.definitionJson,
        customerId,
      )
      .run();
    if ((reconciled.meta.changes ?? 0) !== 1) {
      if (Date.parse(run.leaseExpiresAt) <= reconcileNowMs) {
        return { state: "rejected", reason: "lease_expired" };
      }
      return { state: "rejected", reason: "fence_lost" };
    }
    const stored = await readContentJobRunForCustomer(database, customerId, run.jobId, run.id);
    if (!stored) return { state: "failed", reason: "persist_failed" };
    return { state: "reconciliation_required", run: stored };
  }

  if (run.attempt !== scope.originalAttempt || run.leaseOwner !== scope.originalLeaseOwner) {
    return { state: "rejected", reason: "binding_mismatch" };
  }

  const claimNowMs = input.now();
  if (!Number.isFinite(claimNowMs)) return { state: "rejected", reason: "lease_expired" };
  if (Date.parse(run.leaseExpiresAt) <= claimNowMs) {
    return { state: "rejected", reason: "lease_expired" };
  }

  // Atomic claimed -> assessing CAS. Only one delivery of the same message can win, and it wins
  // before any external call. The lease owner, attempt and expiry are not changed here.
  const claimNow = isoInstant(claimNowMs);
  const claimed = await database
    .prepare(
      `UPDATE content_job_runs
          SET stage = ?1, updated_at = ?2
        WHERE id = ?3 AND job_id = ?4 AND definition_revision = ?5
          AND lease_owner = ?6 AND attempt = ?7 AND outcome = 'running' AND stage = 'claimed'
          AND lease_expires_at = ?8 AND lease_expires_at > ?2
          AND definition_json = ?9
          AND EXISTS (
            SELECT 1 FROM content_jobs j
             WHERE j.id = content_job_runs.job_id AND j.customer_id = ?10
          )
          AND ${ARTIFACT_COLUMNS_NULL}`,
    )
    .bind(
      ISOLATED_ASSESSING_STAGE,
      claimNow,
      run.id,
      run.jobId,
      run.definitionRevision,
      message.leaseOwner,
      scope.originalAttempt,
      run.leaseExpiresAt,
      run.definitionJson,
      customerId,
    )
    .run();
  if ((claimed.meta.changes ?? 0) !== 1) {
    return { state: "rejected", reason: "fence_lost" };
  }

  const read = await input.provider.readCompletedRunForEditorial(expectedAssignment);
  if (read.state !== "validated" || !read.handoff) {
    return { state: "failed", reason: "provider_not_validated" };
  }
  const tenantId = identity.tenantId;
  const runId = identity.runId;

  let lookup: ResearchAssessmentLookupResponse | null;
  try {
    lookup = await input.lookup(tenantId, runId);
  } catch {
    return { state: "failed", reason: "lookup_unavailable" };
  }
  if (!lookup) return { state: "failed", reason: "lookup_unavailable" };
  if (
    lookup.tenantId !== tenantId ||
    lookup.runId !== runId ||
    lookup.siteId !== identity.siteId
  ) {
    return { state: "failed", reason: "lookup_mismatch" };
  }

  let assessed: EditorialResearchAssessmentResult;
  try {
    assessed = await input.editorial.assess({
      tenantId,
      runId,
      handoff: read.handoff,
      lookup,
    });
  } catch {
    return { state: "failed", reason: "assessment_unavailable" };
  }
  if (assessed.state !== "assessed") {
    return { state: "failed", reason: "assessment_unavailable" };
  }
  const recommendation = {
    decision: assessed.assessment.decision,
    reason: assessed.assessment.reason,
  };

  if (input.beforePersist) await input.beforePersist();

  // Fresh clock reading at completion; the guarded UPDATE requires the original attempt and lease
  // to still be owned by this delivery and unexpired at this instant.
  const persistNowMs = input.now();
  if (!Number.isFinite(persistNowMs)) {
    return { state: "rejected", reason: "lease_expired" };
  }
  const persistNow = isoInstant(persistNowMs);
  const reasonCode = `research_assessment_${recommendation.decision}`;
  const reasonDetail = `Editorial research assessment recommends ${recommendation.decision} (${recommendation.reason}). No generation, approval or delivery was attempted.`;
  const updated = await database
    .prepare(
      `UPDATE content_job_runs
          SET stage = 'research_assessed', outcome = 'held', reason_code = ?1, reason_detail = ?2,
              finished_at = ?3, lease_owner = NULL, lease_expires_at = NULL, updated_at = ?3
        WHERE id = ?4 AND job_id = ?5 AND definition_revision = ?6
          AND lease_owner = ?7 AND attempt = ?8
          AND outcome = 'running' AND stage = ?9
          AND lease_expires_at = ?10 AND lease_expires_at > ?3
          AND definition_json = ?11
          AND EXISTS (
            SELECT 1 FROM content_jobs j
             WHERE j.id = content_job_runs.job_id AND j.customer_id = ?12
          )
          AND ${ARTIFACT_COLUMNS_NULL}`,
    )
    .bind(
      reasonCode,
      reasonDetail,
      persistNow,
      run.id,
      run.jobId,
      run.definitionRevision,
      message.leaseOwner,
      scope.originalAttempt,
      ISOLATED_ASSESSING_STAGE,
      run.leaseExpiresAt,
      run.definitionJson,
      customerId,
    )
    .run();
  if ((updated.meta.changes ?? 0) !== 1) {
    if (Date.parse(run.leaseExpiresAt) <= persistNowMs) {
      return { state: "rejected", reason: "lease_expired" };
    }
    return { state: "rejected", reason: "fence_lost" };
  }
  const stored = await readContentJobRunForCustomer(database, customerId, run.jobId, run.id);
  if (!stored) return { state: "failed", reason: "persist_failed" };
  return { state: "held", run: stored, recommendation };
}
