/**
 * Isolated, unregistered executor for a manual research-assessment run.
 *
 * NOT wired: no route, Worker, queue consumer, scheduler, existing executor or shared entrypoint
 * imports this module. It connects the isolated persistence module with the existing
 * market-intelligence provider client and the existing Editorial research-assessment client
 * through its real `assess({ tenantId, runId, handoff })` method only.
 *
 * Flow for a claimed delivery:
 *   1. read the customer-scoped durable intent/dispatch/result record for the captured queue
 *      message execution id and verify the frozen job/owner/revision binding;
 *   2. independently read the full expected provider assignment through injected trusted reads,
 *      validate it strictly, verify identity/profile pins and compare the canonical digest of the
 *      complete assignment (question, time, constraints, profile, identity, scope, purpose)
 *      against the immutable intent pin — rejecting missing/invalid/swapped same-ID mappings
 *      before any begin CAS or external call;
 *   3. read the fresh injected clock and run the begin CAS claimed -> inflight before any I/O;
 *   4. perform the validated two-GET provider read;
 *   5. compare the validated handoff companion status/digest with the trusted immutable provider
 *      read receipt;
 *   6. re-read the scoped run with a fresh clock and require it still to be running at the pinned
 *      inflight stage with unchanged dispatch credentials and an unexpired lease, so expiry or
 *      recovery during the GETs produces zero Editorial POST;
 *   7. call the actual Editorial client `assess({ tenantId, runId, handoff })` exactly once — no
 *      lookup is passed in the request or client input; Editorial's resolver obtains its trusted
 *      lookup independently from Platform's producer;
 *   8. validate the returned assessment tenant/run, read the fresh injected clock again and
 *      persist the dedicated bounded result under the owner/attempt/expiry/stage fence;
 *   9. post-begin failures (provider/Editorial failures, malformed or drifted receipts/responses)
 *      atomically self-interrupt the still-live pinned dispatch into the distinct terminal-held
 *      `research_assessment_interrupted` state with fixed safe detail, cleared lease and null
 *      result, without exposing failure details, retrying or recording a recommendation; a stale
 *      or recovered lease, expiry, terminal row or lost write fence is never overwritten and
 *      remains for ambiguity recovery;
 *  10. duplicates, terminal replays and pre-start/post-start recovery are handled without
 *      repeating a POST or generation.
 */
import { z } from "zod";

import type { D1Database } from "./d1";
import {
  RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
  RESEARCH_ASSESSMENT_RESULT_SCHEMA,
  beginResearchAssessmentAttempt,
  holdAmbiguousResearchAssessmentRun,
  interruptResearchAssessmentRun,
  readResearchAssessmentRunForCustomer,
  recordResearchAssessmentResult,
  type ResearchAssessmentDispatch,
  type ResearchAssessmentResult,
  type ResearchAssessmentRunRecord,
} from "./content-job-research-assessment";
import { readContentJobRun, type ContentJobMessage } from "./content-jobs";
import {
  parseMarketIntelligenceExpectedAssignment,
  type HttpMarketIntelligenceClient,
  type MarketIntelligenceExpectedAssignment,
} from "./market-intelligence";
import type { MarketIntelligenceEditorialHandoff } from "./market-intelligence-editorial-handoff";
import type { HttpEditorialResearchAssessmentClient } from "./editorial-research-assessment-client";

export type ResearchAssessmentMappingScope = {
  ownerId: string;
  jobId: string;
  executionId: string;
  definitionRevision: number;
  siteId: string;
  assignmentId: string;
  providerRunId: string;
  profileId: string;
  profileRevision: number;
  profileHash: string;
  topicIdentity: string;
};

export type ResearchAssessmentTrustedReads = {
  /**
   * Independently scoped trusted read of the full expected provider assignment mapping. Returns
   * null when no mapping exists; the executor strictly validates it and verifies its canonical
   * digest against the immutable durable intent pin before any begin CAS or external call.
   */
  readAssignmentMapping(scope: ResearchAssessmentMappingScope): Promise<unknown | null>;
  /**
   * Immutable stored validated provider read receipt for the run. The executor compares the
   * validated handoff companion status/digest with this receipt before any Editorial POST.
   */
  readProviderReadReceipt(scope: {
    tenantId: string;
    siteId: string;
    runId: string;
  }): Promise<unknown | null>;
};

export type ResearchAssessmentExecutorDeps = {
  provider: Pick<HttpMarketIntelligenceClient, "readCompletedRunForEditorial">;
  /** The real Editorial client method; it accepts only tenantId, runId and the validated handoff. */
  editorial: Pick<HttpEditorialResearchAssessmentClient, "assess">;
  trustedReads: ResearchAssessmentTrustedReads;
  /** Fresh injected clock read immediately before begin, post-GET fence and result write. */
  now: () => number;
};

export type ResearchAssessmentRecoveryLease = {
  leaseOwner: string;
  attempt: number;
  leaseExpiresAt: string;
};

export type ExecuteResearchAssessmentInput = {
  database: D1Database;
  customerId: string;
  message: ContentJobMessage;
  /**
   * Explicit expected recovery lease for a post-start re-leased inflight delivery. Never inferred
   * from the current row; a post-start recovery delivery without it is rejected without calls.
   */
  recoveryLease?: ResearchAssessmentRecoveryLease;
};

export type ExecuteResearchAssessmentOutcome =
  | { state: "held"; record: ResearchAssessmentRunRecord }
  | { state: "reconciliation_required"; record: ResearchAssessmentRunRecord }
  | { state: "rejected"; reason: string }
  | { state: "failed"; reason: string };

/**
 * Canonical JSON: object keys sorted recursively, arrays preserved in order, no whitespace. The
 * digest covers the complete validated expected assignment including question, time, constraints,
 * profile, identity, scope and purpose.
 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function canonicalExpectedAssignmentDigest(raw: unknown): Promise<string> {
  const parsed = parseMarketIntelligenceExpectedAssignment(raw);
  if (!parsed.ok) throw new TypeError(parsed.detail);
  return `sha256:${await sha256Hex(canonicalJson(parsed.expected))}`;
}

const receiptIdentifierSchema = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const receiptSha256Schema = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const trustedProviderReadReceiptSchema = z.strictObject({
  tenantId: receiptIdentifierSchema,
  siteId: receiptIdentifierSchema,
  runId: receiptIdentifierSchema,
  assignmentId: receiptIdentifierSchema,
  question: z
    .string()
    .min(1)
    .max(2000)
    .refine((value) => value.trim().length > 0, { message: "nonblank" }),
  profileRevision: z.number().int().min(1),
  profileHash: receiptSha256Schema,
  companion: z.discriminatedUnion("status", [
    z.strictObject({ status: z.literal("present"), digest: receiptSha256Schema }),
    z.strictObject({ status: z.literal("missing"), digest: z.null() }),
  ]),
});

function definitionBindingOf(definitionJson: string): {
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

type MappingVerification =
  | { ok: true; expected: MarketIntelligenceExpectedAssignment }
  | { ok: false; state: "rejected" | "failed"; reason: string };

async function verifyFullAssignmentMapping(
  record: ResearchAssessmentRunRecord,
  reads: ResearchAssessmentTrustedReads,
): Promise<MappingVerification> {
  const { intent } = record;
  const pins = intent.providerAssignment;
  let raw: unknown | null;
  try {
    raw = await reads.readAssignmentMapping({
      ownerId: intent.ownerId,
      jobId: intent.jobId,
      executionId: record.run.id,
      definitionRevision: intent.definitionRevision,
      siteId: intent.siteId,
      assignmentId: pins.assignmentId,
      providerRunId: pins.runId,
      profileId: pins.profileId,
      profileRevision: pins.profileRevision,
      profileHash: pins.profileHash,
      topicIdentity: pins.topicIdentity,
    });
  } catch {
    return { ok: false, state: "failed", reason: "assignment_mapping_unavailable" };
  }
  if (raw === null || raw === undefined) {
    return { ok: false, state: "rejected", reason: "assignment_mapping_missing" };
  }
  const parsed = parseMarketIntelligenceExpectedAssignment(raw);
  if (!parsed.ok) {
    return { ok: false, state: "rejected", reason: "assignment_mapping_invalid" };
  }
  const expected = parsed.expected;
  if (
    expected.identity.tenantId !== intent.ownerId ||
    expected.identity.siteId !== intent.siteId ||
    expected.identity.runId !== pins.runId ||
    expected.profile.revision !== pins.profileRevision ||
    expected.profile.hash !== pins.profileHash
  ) {
    return { ok: false, state: "rejected", reason: "assignment_binding_mismatch" };
  }
  const digest = await canonicalExpectedAssignmentDigest(expected);
  if (digest !== intent.assignmentDigest) {
    return { ok: false, state: "rejected", reason: "assignment_digest_mismatch" };
  }
  return { ok: true, expected };
}

type ReceiptComparison =
  | { ok: true }
  | { ok: false; state: "rejected" | "failed"; reason: string };

async function compareTrustedProviderReceipt(
  record: ResearchAssessmentRunRecord,
  expected: MarketIntelligenceExpectedAssignment,
  handoff: MarketIntelligenceEditorialHandoff,
  reads: ResearchAssessmentTrustedReads,
): Promise<ReceiptComparison> {
  const { intent } = record;
  const pins = intent.providerAssignment;
  let raw: unknown | null;
  try {
    raw = await reads.readProviderReadReceipt({
      tenantId: intent.ownerId,
      siteId: intent.siteId,
      runId: pins.runId,
    });
  } catch {
    return { ok: false, state: "failed", reason: "provider_receipt_unavailable" };
  }
  if (raw === null || raw === undefined) {
    return { ok: false, state: "failed", reason: "provider_receipt_unavailable" };
  }
  const parsed = trustedProviderReadReceiptSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, state: "rejected", reason: "provider_receipt_invalid" };
  }
  const receipt = parsed.data;
  if (
    receipt.tenantId !== intent.ownerId ||
    receipt.siteId !== intent.siteId ||
    receipt.runId !== pins.runId ||
    receipt.assignmentId !== pins.assignmentId ||
    receipt.question !== expected.question ||
    receipt.profileRevision !== pins.profileRevision ||
    receipt.profileHash !== pins.profileHash
  ) {
    return { ok: false, state: "rejected", reason: "provider_receipt_invalid" };
  }

  const companionStatus =
    handoff.companionResponse.status === 200
      ? "present"
      : handoff.companionResponse.status === 404
        ? "missing"
        : null;
  if (companionStatus === null) {
    return { ok: false, state: "rejected", reason: "provider_receipt_mismatch" };
  }
  const companionDigest = companionStatus === "present" ? handoff.envelopeDigest : null;
  if (companionStatus === "present") {
    if (typeof companionDigest !== "string" || !receiptSha256Schema.safeParse(companionDigest).success) {
      return { ok: false, state: "rejected", reason: "provider_receipt_mismatch" };
    }
    if (receipt.companion.status !== "present" || receipt.companion.digest !== companionDigest) {
      return { ok: false, state: "rejected", reason: "provider_receipt_mismatch" };
    }
    return { ok: true };
  }
  if (
    companionDigest !== null ||
    receipt.companion.status !== "missing" ||
    receipt.companion.digest !== null
  ) {
    return { ok: false, state: "rejected", reason: "provider_receipt_mismatch" };
  }
  return { ok: true };
}

type PostGetFence =
  | { ok: true; record: ResearchAssessmentRunRecord }
  | { ok: false; reason: string };

async function recheckInflightBeforeEditorial(
  database: D1Database,
  customerId: string,
  begun: ResearchAssessmentRunRecord,
  deps: ResearchAssessmentExecutorDeps,
): Promise<PostGetFence> {
  const pinned = begun.dispatch;
  if (!pinned) return { ok: false, reason: "dispatch_missing" };
  const latest = await readResearchAssessmentRunForCustomer(
    database,
    customerId,
    begun.run.jobId,
    begun.run.id,
  );
  if (!latest) return { ok: false, reason: "not_found" };
  if (latest.result !== null || latest.run.outcome !== "running") {
    return { ok: false, reason: "already_terminal" };
  }
  if (latest.run.stage !== RESEARCH_ASSESSMENT_INFLIGHT_STAGE) {
    return { ok: false, reason: "stage_mismatch" };
  }
  const currentDispatch = latest.dispatch;
  if (!currentDispatch) return { ok: false, reason: "dispatch_missing" };
  if (
    currentDispatch.schemaVersion !== pinned.schemaVersion ||
    currentDispatch.leaseOwner !== pinned.leaseOwner ||
    currentDispatch.attempt !== pinned.attempt ||
    currentDispatch.leaseExpiresAt !== pinned.leaseExpiresAt
  ) {
    return { ok: false, reason: "dispatch_mismatch" };
  }
  if (latest.run.leaseOwner !== pinned.leaseOwner || latest.run.leaseOwner !== begun.run.leaseOwner) {
    return { ok: false, reason: "owner_mismatch" };
  }
  if (latest.run.attempt !== pinned.attempt || latest.run.attempt !== begun.run.attempt) {
    return { ok: false, reason: "attempt_mismatch" };
  }
  if (
    !latest.run.leaseExpiresAt ||
    latest.run.leaseExpiresAt !== pinned.leaseExpiresAt ||
    latest.run.leaseExpiresAt !== begun.run.leaseExpiresAt
  ) {
    return { ok: false, reason: "lease_mismatch" };
  }
  // Sample the clock after the last awaited scoped read, immediately before synchronous expiry
  // validation, so time advancing during the read cannot authorize an Editorial POST.
  const nowMs = deps.now();
  if (!Number.isFinite(nowMs)) return { ok: false, reason: "lease_expired" };
  const expiresAt = Date.parse(latest.run.leaseExpiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= nowMs) {
    return { ok: false, reason: "lease_expired" };
  }
  return { ok: true, record: latest };
}

function dispatchOf(record: ResearchAssessmentRunRecord): ResearchAssessmentDispatch | null {
  return record.dispatch;
}

/**
 * Best-effort atomic self-interrupt for one post-begin failure. The persistence CAS itself owns
 * every safety fence (live exact pinned dispatch, unexpired lease, unchanged intent/dispatch,
 * null result, null artifact fields); a lost fence is intentionally left intact for ambiguity
 * recovery. No failure detail, provider/Editorial text, token or exception message is persisted
 * or logged, and the original safe failure outcome is preserved.
 */
async function interruptLiveFailure(
  database: D1Database,
  customerId: string,
  record: ResearchAssessmentRunRecord,
  deps: ResearchAssessmentExecutorDeps,
): Promise<void> {
  const dispatch = dispatchOf(record);
  if (!dispatch) return;
  try {
    await interruptResearchAssessmentRun(
      database,
      {
        customerId,
        jobId: record.run.jobId,
        runId: record.run.id,
        leaseOwner: dispatch.leaseOwner,
        attempt: dispatch.attempt,
        leaseExpiresAt: dispatch.leaseExpiresAt,
      },
      () => deps.now(),
    );
  } catch {
    // Best-effort safe stop: the persistence primitive samples the trusted clock only after its
    // own awaited read; invalid clock output or a lost fence never masks the failure outcome.
  }
}

async function finishAssessment(
  database: D1Database,
  customerId: string,
  record: ResearchAssessmentRunRecord,
  expected: MarketIntelligenceExpectedAssignment,
  deps: ResearchAssessmentExecutorDeps,
): Promise<ExecuteResearchAssessmentOutcome> {
  const dispatch = dispatchOf(record);
  if (!dispatch) return { state: "rejected", reason: "dispatch_missing" };
  const selfInterrupt = (): Promise<void> =>
    interruptLiveFailure(database, customerId, record, deps);
  let read: Awaited<ReturnType<HttpMarketIntelligenceClient["readCompletedRunForEditorial"]>>;
  try {
    read = await deps.provider.readCompletedRunForEditorial(expected);
  } catch {
    await selfInterrupt();
    return { state: "failed", reason: "provider_unavailable" };
  }
  if (read.state !== "validated" || !read.handoff) {
    await selfInterrupt();
    return { state: "failed", reason: "provider_not_validated" };
  }
  const receipt = await compareTrustedProviderReceipt(
    record,
    expected,
    read.handoff,
    deps.trustedReads,
  );
  if (!receipt.ok) {
    await selfInterrupt();
    return { state: receipt.state, reason: receipt.reason };
  }
  const fence = await recheckInflightBeforeEditorial(database, customerId, record, deps);
  if (!fence.ok) return { state: "rejected", reason: fence.reason };

  const intended = record.intent.providerAssignment;
  let assessed: Awaited<ReturnType<HttpEditorialResearchAssessmentClient["assess"]>>;
  try {
    assessed = await deps.editorial.assess({
      tenantId: intended.tenantId,
      runId: intended.runId,
      handoff: read.handoff,
    });
  } catch {
    await selfInterrupt();
    return { state: "failed", reason: "editorial_unavailable" };
  }
  if (assessed.state !== "assessed") {
    await selfInterrupt();
    return { state: "failed", reason: "editorial_unavailable" };
  }
  if (
    assessed.assessment.tenantId !== intended.tenantId ||
    assessed.assessment.runId !== intended.runId
  ) {
    await selfInterrupt();
    return { state: "failed", reason: "editorial_scope_mismatch" };
  }
  const result: ResearchAssessmentResult = {
    schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
    decision: assessed.assessment.decision,
    reason: assessed.assessment.reason,
  };
  let recorded: Awaited<ReturnType<typeof recordResearchAssessmentResult>>;
  try {
    recorded = await recordResearchAssessmentResult(
      database,
      {
        customerId,
        jobId: record.run.jobId,
        runId: record.run.id,
        leaseOwner: dispatch.leaseOwner,
        attempt: dispatch.attempt,
        leaseExpiresAt: dispatch.leaseExpiresAt,
        result,
      },
      () => deps.now(),
    );
  } catch (error) {
    if (error instanceof RangeError) return { state: "rejected", reason: "lease_expired" };
    throw error;
  }
  if (recorded.state !== "recorded") return { state: "rejected", reason: recorded.reason };
  return { state: "held", record: recorded.record };
}

async function handleInflightDelivery(
  input: ExecuteResearchAssessmentInput,
  record: ResearchAssessmentRunRecord,
  deps: ResearchAssessmentExecutorDeps,
): Promise<ExecuteResearchAssessmentOutcome> {
  const dispatch = record.dispatch;
  if (!dispatch) return { state: "rejected", reason: "dispatch_missing" };
  const currentMatchesDispatch =
    record.run.leaseOwner === dispatch.leaseOwner &&
    record.run.attempt === dispatch.attempt &&
    record.run.leaseExpiresAt === dispatch.leaseExpiresAt;

  if (!currentMatchesDispatch) {
    // Post-start recovery: reconcile only with explicit recovery credentials; never infer them
    // from the current row and never repeat provider/Editorial calls.
    const recoveryLease = input.recoveryLease;
    if (!recoveryLease) return { state: "rejected", reason: "recovery_lease_required" };
    if (recoveryLease.leaseOwner !== input.message.leaseOwner) {
      return { state: "rejected", reason: "lease_mismatch" };
    }
    let held: Awaited<ReturnType<typeof holdAmbiguousResearchAssessmentRun>>;
    try {
      held = await holdAmbiguousResearchAssessmentRun(
        input.database,
        {
          customerId: input.customerId,
          jobId: record.run.jobId,
          runId: record.run.id,
          recoveryLeaseOwner: recoveryLease.leaseOwner,
          recoveryAttempt: recoveryLease.attempt,
          recoveryLeaseExpiresAt: recoveryLease.leaseExpiresAt,
        },
        () => deps.now(),
      );
    } catch (error) {
      if (error instanceof RangeError) return { state: "rejected", reason: "lease_expired" };
      throw error;
    }
    if (held.state === "held") return { state: "reconciliation_required", record: held.record };
    return { state: "rejected", reason: held.reason };
  }

  // Same pinned dispatch as the current row. Only a live duplicate of that dispatch can arrive
  // here; reject it before any external call. If expired, leave recovery to re-lease.
  if (!record.run.leaseOwner || record.run.leaseOwner !== input.message.leaseOwner) {
    return { state: "rejected", reason: "lease_mismatch" };
  }
  const duplicateNowMs = deps.now();
  if (!Number.isFinite(duplicateNowMs)) return { state: "rejected", reason: "lease_expired" };
  if (
    !record.run.leaseExpiresAt ||
    !Number.isFinite(Date.parse(record.run.leaseExpiresAt)) ||
    Date.parse(record.run.leaseExpiresAt) <= duplicateNowMs
  ) {
    return { state: "rejected", reason: "lease_expired" };
  }
  return { state: "rejected", reason: "delivery_in_progress" };
}

/**
 * Execute (or safely reconcile/duplicate-reject) one captured queue delivery for an assessment
 * run. No generation, approval, draft or delivery path is ever invoked.
 */
export async function executeResearchAssessmentRun(
  input: ExecuteResearchAssessmentInput,
  deps: ResearchAssessmentExecutorDeps,
): Promise<ExecuteResearchAssessmentOutcome> {
  const { database, customerId, message } = input;
  const rawRun = await readContentJobRun(database, message.executionId);
  if (!rawRun) return { state: "rejected", reason: "not_found" };
  if (rawRun.definitionRevision !== message.definitionRevision) {
    return { state: "rejected", reason: "message_revision_mismatch" };
  }
  const frozen = definitionBindingOf(rawRun.definitionJson);
  if (
    !frozen ||
    frozen.jobId !== rawRun.jobId ||
    frozen.customerId !== customerId ||
    frozen.definitionRevision !== rawRun.definitionRevision
  ) {
    return { state: "rejected", reason: "customer_mismatch" };
  }
  const record = await readResearchAssessmentRunForCustomer(
    database,
    customerId,
    rawRun.jobId,
    rawRun.id,
  );
  if (!record) return { state: "rejected", reason: "intent_missing" };
  if (
    record.intent.ownerId !== customerId ||
    record.intent.jobId !== rawRun.jobId ||
    record.intent.definitionRevision !== rawRun.definitionRevision
  ) {
    return { state: "rejected", reason: "assignment_binding_mismatch" };
  }
  if (record.run.outcome !== "running" || record.result !== null) {
    return { state: "rejected", reason: "terminal" };
  }
  if (record.run.stage === RESEARCH_ASSESSMENT_INFLIGHT_STAGE) {
    return handleInflightDelivery(input, record, deps);
  }
  if (record.run.stage !== "research_assessment_claimed") {
    return { state: "rejected", reason: "stage_mismatch" };
  }
  if (!record.run.leaseOwner || record.run.leaseOwner !== message.leaseOwner) {
    return { state: "rejected", reason: "lease_mismatch" };
  }

  const mapping = await verifyFullAssignmentMapping(record, deps.trustedReads);
  if (!mapping.ok) return { state: mapping.state, reason: mapping.reason };

  if (!record.run.leaseExpiresAt) return { state: "rejected", reason: "lease_expired" };
  let begun: Awaited<ReturnType<typeof beginResearchAssessmentAttempt>>;
  try {
    begun = await beginResearchAssessmentAttempt(
      database,
      {
        customerId,
        jobId: record.run.jobId,
        runId: record.run.id,
        leaseOwner: message.leaseOwner,
        attempt: record.run.attempt,
        leaseExpiresAt: record.run.leaseExpiresAt,
      },
      () => deps.now(),
    );
  } catch (error) {
    if (error instanceof RangeError) return { state: "rejected", reason: "lease_expired" };
    throw error;
  }
  if (begun.state !== "started") return { state: "rejected", reason: begun.reason };
  return finishAssessment(database, customerId, begun.record, mapping.expected, deps);
}
