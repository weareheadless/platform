/**
 * Isolated, unregistered manual admission service for research-assessment runs.
 *
 * NOT wired: no route, action, Worker, scheduler, queue consumer or shared entrypoint imports this
 * module. It accepts only an authorized customer context, a job id and a request id. The trusted
 * provider assignment is resolved through an injected scoped resolver for that exact customer,
 * job, definition revision and destination/site; the canonical assignment digest is derived
 * internally from the strict expected assignment. Admission uses the existing persistence
 * admission primitive. Dispatch uses an isolated assessment-specific send path with the existing
 * `content-job/1` message contract and an assessment-only `queue_unavailable` CAS that never
 * overwrites begun/completed/re-leased work or logs raw send errors.
 *
 * The service returns the exact read-only receipt link without waiting for execution. Replaying
 * the same request returns the original occurrence without resolving changed mappings or sending
 * another queue message. A confirmed dispatch failure is reported truthfully from the durable held
 * row; CAS loss or readback failure returns a truthful unconfirmed state with the original receipt
 * link and never claims failure or falls back to generation.
 */
import { z } from "zod";

import type { D1Database } from "./d1";
import {
  queueMessage,
  readContentJob,
  type ContentJobSend,
} from "./content-jobs";
import {
  RESEARCH_ASSESSMENT_CLAIMED_STAGE,
  RESEARCH_ASSESSMENT_OCCURRENCE_PREFIX,
  RESEARCH_ASSESSMENT_QUEUE_UNAVAILABLE_REASON_CODE,
  ResearchAssessmentPersistenceError,
  admitResearchAssessmentRun,
  markResearchAssessmentDispatchUnavailable,
  readResearchAssessmentRunForCustomer,
  type ResearchAssessmentProviderAssignment,
  type ResearchAssessmentRunRecord,
} from "./content-job-research-assessment";
import { canonicalExpectedAssignmentDigest } from "./content-job-research-assessment-executor";
import { researchAssessmentReceiptHref } from "./content-job-research-assessment-receipt";
import {
  parseMarketIntelligenceExpectedAssignment,
  type MarketIntelligenceExpectedAssignment,
} from "./market-intelligence";

const boundedIdentifier = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const boundedTopicIdentity = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const sha256Schema = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const profileRevisionSchema = z.number().int().min(1).max(1_000_000_000);

const RESOLVED_CANDIDATE_KEYS = [
  "assignmentId",
  "definitionRevision",
  "expectedAssignment",
  "jobId",
  "profileHash",
  "profileId",
  "profileRevision",
  "runId",
  "siteId",
  "tenantId",
  "topicIdentity",
].sort();

export type AuthorizedCustomerContext = {
  /** The authorized owner id from the route/session; never `"all"`. */
  customerId: string;
};

export type ResearchAssessmentAssignmentResolutionScope = {
  customerId: string;
  jobId: string;
  definitionRevision: number;
  siteId: string;
};

export type ManualResearchAssessmentAdmissionDeps = {
  /**
   * Injected trusted assignment resolution scoped to this customer/job. It returns one candidate
   * (or an array of candidates; zero is missing and more than one is ambiguous).
   */
  resolveAssignment(scope: ResearchAssessmentAssignmentResolutionScope): Promise<unknown>;
  /** Injected existing queue send for the dispatch primitive; null models no queue configured. */
  send: ContentJobSend | null;
  /** Fresh clock for admission/dispatch; defaults to `Date.now`. */
  now?: () => number;
};

export type RequestManualResearchAssessmentInput = {
  database: D1Database;
  authorizedCustomer: AuthorizedCustomerContext;
  jobId: string;
  requestId: string;
};

export type ManualAssessmentAdmissionReceipt = {
  ownerId: string;
  jobId: string;
  executionId: string;
  href: string;
};

export type ManualAssessmentAdmissionRejectReason =
  | "invalid_input"
  | "invalid_authorized_customer"
  | "job_not_found"
  | "job_not_eligible"
  | "existing_request_invalid"
  | "assignment_missing"
  | "assignment_ambiguous"
  | "assignment_unavailable"
  | "assignment_invalid"
  | "assignment_tenant_mismatch"
  | "assignment_job_mismatch"
  | "assignment_revision_mismatch"
  | "assignment_site_mismatch"
  | "assignment_profile_mismatch"
  | "assignment_topic_invalid"
  | "request_conflict"
  | "admission_rejected"
  | "persistence_failed";

type AdmissionSuccessBase = {
  receipt: ManualAssessmentAdmissionReceipt;
  record: ResearchAssessmentRunRecord;
};

export type ManualResearchAssessmentAdmissionOutcome =
  | (AdmissionSuccessBase & {
      state: "queued";
      status: "claimed";
      dispatch: "queued";
    })
  | (AdmissionSuccessBase & {
      state: "dispatch_failed";
      status: "claimed" | "replayed";
      dispatch: "failed";
    })
  | (AdmissionSuccessBase & {
      state: "replayed";
      status: "replayed";
      dispatch: "not_sent";
    })
  | {
      state: "dispatch_unconfirmed";
      status: "claimed" | "replayed";
      dispatch: "unconfirmed";
      receipt: ManualAssessmentAdmissionReceipt;
      record: ResearchAssessmentRunRecord | null;
    }
  | { state: "rejected"; reason: ManualAssessmentAdmissionRejectReason };

function receiptForRun(
  customerId: string,
  jobId: string,
  executionId: string,
): ManualAssessmentAdmissionReceipt {
  return {
    ownerId: customerId,
    jobId,
    executionId,
    href: researchAssessmentReceiptHref(customerId, jobId, executionId),
  };
}

function receiptFor(
  customerId: string,
  jobId: string,
  record: ResearchAssessmentRunRecord,
): ManualAssessmentAdmissionReceipt {
  return receiptForRun(customerId, jobId, record.run.id);
}

function isDurableDispatchFailure(record: ResearchAssessmentRunRecord): boolean {
  return (
    record.run.stage === RESEARCH_ASSESSMENT_CLAIMED_STAGE &&
    record.run.outcome === "held" &&
    record.run.reasonCode === RESEARCH_ASSESSMENT_QUEUE_UNAVAILABLE_REASON_CODE &&
    record.run.finishedAt !== null &&
    Number.isFinite(Date.parse(record.run.finishedAt)) &&
    record.run.leaseOwner === null &&
    record.run.leaseExpiresAt === null &&
    record.dispatch === null &&
    record.result === null
  );
}

function dispatchUnconfirmedOutcome(
  customerId: string,
  jobId: string,
  executionId: string,
  status: "claimed" | "replayed",
  record: ResearchAssessmentRunRecord | null,
): ManualResearchAssessmentAdmissionOutcome {
  return {
    state: "dispatch_unconfirmed",
    status,
    dispatch: "unconfirmed",
    receipt: receiptForRun(customerId, jobId, executionId),
    record,
  };
}

function replayOutcome(
  customerId: string,
  jobId: string,
  record: ResearchAssessmentRunRecord,
): ManualResearchAssessmentAdmissionOutcome {
  const receipt = receiptFor(customerId, jobId, record);
  if (isDurableDispatchFailure(record)) {
    return {
      state: "dispatch_failed",
      status: "replayed",
      dispatch: "failed",
      receipt,
      record,
    };
  }
  return {
    state: "replayed",
    status: "replayed",
    dispatch: "not_sent",
    receipt,
    record,
  };
}

function reject(reason: ManualAssessmentAdmissionRejectReason): ManualResearchAssessmentAdmissionOutcome {
  return { state: "rejected", reason };
}

async function existingRunForRequest(
  database: D1Database,
  customerId: string,
  jobId: string,
  definitionRevision: number,
  occurrenceKey: string,
): Promise<string | null> {
  const row = await database
    .prepare(
      `SELECT r.id
         FROM content_job_runs r
         JOIN content_jobs j ON j.id = r.job_id
        WHERE r.job_id = ?1
          AND r.definition_revision = ?2
          AND r.occurrence_key = ?3
          AND j.customer_id = ?4`,
    )
    .bind(jobId, definitionRevision, occurrenceKey, customerId)
    .first<{ id: string }>();
  return row?.id ?? null;
}

type ResolvedCandidate = {
  providerAssignment: ResearchAssessmentProviderAssignment;
  expected: MarketIntelligenceExpectedAssignment;
};

async function resolveStrictCandidate(
  raw: unknown,
  authorizedCustomerId: string,
  requestedJobId: string,
  definitionRevision: number,
  siteId: string,
):
  Promise<
    | { ok: true; candidate: ResolvedCandidate }
    | { ok: false; reason: ManualAssessmentAdmissionRejectReason }
  > {
  let entry: unknown;
  if (Array.isArray(raw)) {
    if (raw.length === 0) return { ok: false, reason: "assignment_missing" };
    if (raw.length > 1) return { ok: false, reason: "assignment_ambiguous" };
    entry = raw[0];
  } else if (raw === null || raw === undefined) {
    return { ok: false, reason: "assignment_missing" };
  } else {
    entry = raw;
  }
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    return { ok: false, reason: "assignment_invalid" };
  }
  const record = entry as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  if (
    keys.length !== RESOLVED_CANDIDATE_KEYS.length ||
    keys.some((key, index) => key !== RESOLVED_CANDIDATE_KEYS[index])
  ) {
    return { ok: false, reason: "assignment_invalid" };
  }

  const expectedParsed = parseMarketIntelligenceExpectedAssignment(record.expectedAssignment);
  if (!expectedParsed.ok) return { ok: false, reason: "assignment_invalid" };
  const expected = expectedParsed.expected;

  const assignmentId = boundedIdentifier.safeParse(record.assignmentId);
  const tenantId = boundedIdentifier.safeParse(record.tenantId);
  const candidateJobId = boundedIdentifier.safeParse(record.jobId);
  const candidateDefinitionRevision = profileRevisionSchema.safeParse(record.definitionRevision);
  const candidateSiteId = boundedIdentifier.safeParse(record.siteId);
  const runId = boundedIdentifier.safeParse(record.runId);
  const profileId = boundedIdentifier.safeParse(record.profileId);
  const profileRevision = profileRevisionSchema.safeParse(record.profileRevision);
  const profileHash = sha256Schema.safeParse(record.profileHash);
  const topicIdentity = boundedTopicIdentity.safeParse(record.topicIdentity);

  if (
    !assignmentId.success ||
    !tenantId.success ||
    !candidateJobId.success ||
    !candidateSiteId.success ||
    !runId.success ||
    !profileId.success
  ) {
    return { ok: false, reason: "assignment_invalid" };
  }
  if (!candidateDefinitionRevision.success) {
    return { ok: false, reason: "assignment_invalid" };
  }
  if (!topicIdentity.success) return { ok: false, reason: "assignment_topic_invalid" };
  if (!profileRevision.success || !profileHash.success) {
    return { ok: false, reason: "assignment_profile_mismatch" };
  }

  if (
    tenantId.data !== authorizedCustomerId ||
    expected.identity.tenantId !== authorizedCustomerId
  ) {
    return { ok: false, reason: "assignment_tenant_mismatch" };
  }
  if (candidateJobId.data !== requestedJobId) {
    return { ok: false, reason: "assignment_job_mismatch" };
  }
  if (candidateDefinitionRevision.data !== definitionRevision) {
    return { ok: false, reason: "assignment_revision_mismatch" };
  }
  if (candidateSiteId.data !== siteId || expected.identity.siteId !== siteId) {
    return { ok: false, reason: "assignment_site_mismatch" };
  }
  if (expected.identity.runId !== runId.data) {
    return { ok: false, reason: "assignment_invalid" };
  }
  if (
    expected.profile.revision !== profileRevision.data ||
    expected.profile.hash !== profileHash.data
  ) {
    return { ok: false, reason: "assignment_profile_mismatch" };
  }

  return {
    ok: true,
    candidate: {
      expected,
      providerAssignment: {
        assignmentId: assignmentId.data,
        tenantId: expected.identity.tenantId,
        siteId: candidateSiteId.data,
        runId: expected.identity.runId,
        profileId: profileId.data,
        profileRevision: expected.profile.revision,
        profileHash: expected.profile.hash,
        topicIdentity: topicIdentity.data,
      },
    },
  };
}

/**
 * Admit and dispatch one manual research-assessment request for an authorized customer, job and
 * request id only. Returns the exact read-only receipt link immediately after dispatch queuing.
 */
export async function requestManualResearchAssessmentAdmission(
  input: RequestManualResearchAssessmentInput,
  deps: ManualResearchAssessmentAdmissionDeps,
): Promise<ManualResearchAssessmentAdmissionOutcome> {
  const { database, authorizedCustomer, jobId, requestId } = input;

  if (!authorizedCustomer || typeof authorizedCustomer !== "object") {
    return reject("invalid_authorized_customer");
  }
  const customerId = authorizedCustomer.customerId;
  if (
    typeof customerId !== "string" ||
    !boundedIdentifier.safeParse(customerId).success ||
    customerId === "all"
  ) {
    return reject("invalid_authorized_customer");
  }
  if (
    typeof jobId !== "string" ||
    !boundedIdentifier.safeParse(jobId).success ||
    typeof requestId !== "string" ||
    !boundedIdentifier.safeParse(requestId).success
  ) {
    return reject("invalid_input");
  }

  let job: Awaited<ReturnType<typeof readContentJob>>;
  try {
    job = await readContentJob(database, customerId, jobId);
  } catch {
    return reject("admission_rejected");
  }
  if (!job || job.id !== jobId || job.customerId !== customerId) {
    return reject("job_not_found");
  }

  const occurrenceKey = `${RESEARCH_ASSESSMENT_OCCURRENCE_PREFIX}${requestId}`;
  let existingId: string | null;
  try {
    existingId = await existingRunForRequest(
      database,
      customerId,
      job.id,
      job.revision,
      occurrenceKey,
    );
  } catch {
    return reject("admission_rejected");
  }
  if (existingId) {
    let existingRecord: ResearchAssessmentRunRecord | null;
    try {
      existingRecord = await readResearchAssessmentRunForCustomer(
        database,
        customerId,
        job.id,
        existingId,
      );
    } catch {
      // The scoped occurrence id is already known; never lose the receipt link on a read outage.
      return dispatchUnconfirmedOutcome(customerId, job.id, existingId, "replayed", null);
    }
    if (!existingRecord) return reject("existing_request_invalid");
    return replayOutcome(customerId, job.id, existingRecord);
  }

  if (job.state !== "active" || job.schedule.kind !== "manual" || !job.destinationRef) {
    return reject("job_not_eligible");
  }

  let resolved: unknown;
  try {
    resolved = await deps.resolveAssignment({
      customerId,
      jobId: job.id,
      definitionRevision: job.revision,
      siteId: job.destinationRef,
    });
  } catch {
    return reject("assignment_unavailable");
  }
  const candidateResult = await resolveStrictCandidate(
    resolved,
    customerId,
    job.id,
    job.revision,
    job.destinationRef,
  );
  if (!candidateResult.ok) return reject(candidateResult.reason);
  const { providerAssignment, expected } = candidateResult.candidate;

  let assignmentDigest: string;
  try {
    assignmentDigest = await canonicalExpectedAssignmentDigest(expected);
  } catch {
    return reject("assignment_invalid");
  }

  let nowMs: number;
  try {
    nowMs = (deps.now ?? Date.now)();
  } catch {
    return reject("admission_rejected");
  }
  if (!Number.isFinite(nowMs)) return reject("invalid_input");
  const leaseOwner = `assessment:${crypto.randomUUID()}`;

  let admitted: Awaited<ReturnType<typeof admitResearchAssessmentRun>>;
  try {
    admitted = await admitResearchAssessmentRun(
      database,
      {
        requestId,
        ownerId: customerId,
        jobId: job.id,
        definitionRevision: job.revision,
        siteId: job.destinationRef,
        leaseOwner,
        providerAssignment,
        assignmentDigest,
      },
      nowMs,
    );
  } catch (error) {
    if (error instanceof ResearchAssessmentPersistenceError) {
      if (error.code === "assessment_request_conflict") {
        return reject("request_conflict");
      }
      if (error.code === "assessment_job_not_found") return reject("job_not_found");
      if (error.code === "assessment_job_not_eligible") return reject("job_not_eligible");
      if (error.code !== "assessment_persist_failed") return reject("admission_rejected");
    }
    // The insert may have committed before a post-insert readback failed. Recover the exact
    // scoped occurrence id so the caller still receives a truthful unconfirmed receipt link.
    let recoveredId: string | null = null;
    try {
      recoveredId = await existingRunForRequest(
        database,
        customerId,
        job.id,
        job.revision,
        occurrenceKey,
      );
    } catch {
      recoveredId = null;
    }
    if (!recoveredId) return reject("admission_rejected");
    let recoveredRecord: ResearchAssessmentRunRecord | null = null;
    try {
      recoveredRecord = await readResearchAssessmentRunForCustomer(
        database,
        customerId,
        job.id,
        recoveredId,
      );
    } catch {
      recoveredRecord = null;
    }
    return dispatchUnconfirmedOutcome(
      customerId,
      job.id,
      recoveredId,
      "claimed",
      recoveredRecord,
    );
  }

  if (admitted.status === "replayed") {
    return replayOutcome(customerId, job.id, admitted.record);
  }

  const run = admitted.record.run;
  const originalLeaseOwner = run.leaseOwner ?? leaseOwner;
  const receipt = receiptFor(customerId, job.id, admitted.record);
  let sendFailed = false;
  if (!deps.send) {
    sendFailed = true;
  } else {
    try {
      // Existing `content-job/1` message contract only; no generic dispatch or raw error log.
      await deps.send(queueMessage(run, originalLeaseOwner));
    } catch {
      sendFailed = true;
    }
  }

  if (sendFailed) {
    let marked: Awaited<ReturnType<typeof markResearchAssessmentDispatchUnavailable>> | null;
    try {
      marked = run.leaseExpiresAt
        ? await markResearchAssessmentDispatchUnavailable(
            database,
            {
              customerId,
              jobId: job.id,
              runId: run.id,
              definitionRevision: job.revision,
              leaseOwner: originalLeaseOwner,
              attempt: run.attempt,
              leaseExpiresAt: run.leaseExpiresAt,
            },
            nowMs,
          )
        : null;
    } catch {
      marked = null;
    }
    if (marked?.state === "held") {
      return {
        state: "dispatch_failed",
        status: "claimed",
        dispatch: "failed",
        receipt: receiptFor(customerId, job.id, marked.record),
        record: marked.record,
      };
    }
    // CAS lost or readback failed: never claim failure or overwrite begun/completed work.
    let latest: ResearchAssessmentRunRecord | null = null;
    try {
      latest = await readResearchAssessmentRunForCustomer(
        database,
        customerId,
        job.id,
        run.id,
      );
    } catch {
      latest = null;
    }
    return dispatchUnconfirmedOutcome(
      customerId,
      job.id,
      run.id,
      "claimed",
      latest ?? admitted.record,
    );
  }

  let durable: ResearchAssessmentRunRecord | null = null;
  try {
    durable = await readResearchAssessmentRunForCustomer(
      database,
      customerId,
      job.id,
      run.id,
    );
  } catch {
    durable = null;
  }
  if (!durable) {
    // Post-insert read failed; preserve the original receipt from the admitted row.
    return dispatchUnconfirmedOutcome(
      customerId,
      job.id,
      run.id,
      "claimed",
      admitted.record,
    );
  }
  return {
    state: "queued",
    status: "claimed",
    dispatch: "queued",
    receipt: receiptFor(customerId, job.id, durable),
    record: durable,
  };
}
