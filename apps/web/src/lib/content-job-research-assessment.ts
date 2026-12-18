/**
 * Isolated opt-in persistence for manual Editorial research-assessment executions.
 *
 * NOT wired: no route, Worker, queue consumer, scheduler, shared content-job executor, action or
 * existing entrypoint imports this module. Only the isolated unregistered assessment executor
 * (`content-job-research-assessment-executor.ts`) and the isolated Jobs summary read model
 * (`content-job-research-assessment-summary.ts`) import it for the offline proof. The additive
 * columns and immutable/write-once triggers it uses live in the single numbered migration
 * `migrations/0062_content_job_research_assessment.sql`; they are not applied remotely and no
 * runtime wiring or activation exists.
 *
 * It reuses the existing content_jobs/content_job_runs ledger and job identity. Admission inserts
 * one manual-only run with its immutable assessment intent JSON in the same statement, at the
 * non-generation stage `research_assessment_claimed` and with a dedicated namespaced occurrence
 * key. Before any I/O, one atomic begin CAS moves `claimed -> research_assessment_inflight` and
 * pins the actual dispatch owner/attempt/expiry in write-once dispatch metadata separate from
 * initial admission. Only that actual inflight attempt/owner/expiry can complete, including after
 * a safe pre-start re-lease. A post-begin failure can atomically self-interrupt the still-live
 * pinned dispatch into the distinct terminal-held `research_assessment_interrupted` state with
 * cleared lease, unchanged attempt/dispatch and null result. Post-start recovery remains ambiguous
 * and is only terminalized as reconciliation-required with explicit recovery lease credentials.
 * No result is approval, evidence verification, draft projection or delivery, and no provider
 * report or secret is stored.
 */
import { z } from "zod";

import type { D1Database, D1Result } from "./d1";
import {
  RESEARCH_ASSESSMENT_DECISIONS,
  type ResearchAssessmentDecision,
} from "./editorial-research-assessment-client";
import {
  frozenDefinition,
  generationKeyFor,
  readContentJob,
  readContentJobRunForCustomer,
  type ContentJobRun,
} from "./content-jobs";
import { isoInstant } from "./content-job-schedule";

export const RESEARCH_ASSESSMENT_INTENT_SCHEMA = "platform-research-assessment-intent/1" as const;
export const RESEARCH_ASSESSMENT_DISPATCH_SCHEMA =
  "platform-research-assessment-dispatch/1" as const;
export const RESEARCH_ASSESSMENT_RESULT_SCHEMA = "platform-research-assessment-result/1" as const;
export const RESEARCH_ASSESSMENT_CLAIMED_STAGE = "research_assessment_claimed" as const;
export const RESEARCH_ASSESSMENT_INFLIGHT_STAGE = "research_assessment_inflight" as const;
export const RESEARCH_ASSESSMENT_HELD_STAGE = "research_assessment_held" as const;
export const RESEARCH_ASSESSMENT_INTERRUPTED_STAGE = "research_assessment_interrupted" as const;
export const RESEARCH_ASSESSMENT_RECONCILIATION_STAGE =
  "research_assessment_reconciliation_required" as const;
export const RESEARCH_ASSESSMENT_OCCURRENCE_PREFIX = "research_assessment:" as const;
export const RESEARCH_ASSESSMENT_RESULT_REASON_CODE = "research_assessment_result_recorded" as const;
export const RESEARCH_ASSESSMENT_INTERRUPTED_REASON_CODE =
  "research_assessment_interrupted" as const;
export const RESEARCH_ASSESSMENT_RECONCILIATION_REASON_CODE =
  "research_assessment_reconciliation_required" as const;
export const RESEARCH_ASSESSMENT_QUEUE_UNAVAILABLE_REASON_CODE = "queue_unavailable" as const;
export const RESEARCH_ASSESSMENT_RECOVERY_EXHAUSTED_REASON_CODE = "attempts_exhausted" as const;
export const RESEARCH_ASSESSMENT_LEASE_MS = 10 * 60_000;

const MAX_INTENT_JSON_BYTES = 4_096;
const MAX_DISPATCH_JSON_BYTES = 512;
const MAX_RESULT_JSON_BYTES = 512;
const RESULT_REASON_DETAIL =
  "Research assessment result recorded as held. No generation, approval or delivery was attempted.";
const DISPATCH_UNAVAILABLE_REASON_DETAIL =
  "The research assessment could not be queued to run. No generation, approval or delivery was attempted.";
const RECONCILIATION_REASON_DETAIL =
  "An in-flight research assessment delivery expired and was re-leased. Reconciliation is required; no assessment result was recorded and no generation, approval or delivery was attempted.";
const INTERRUPTED_REASON_DETAIL =
  "The research assessment stopped after it began and before a result was recorded. No recommendation was recorded and no generation, approval or delivery was attempted.";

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

const providerAssignmentSchema = z.strictObject({
  assignmentId: boundedIdentifier,
  tenantId: boundedIdentifier,
  siteId: boundedIdentifier,
  runId: boundedIdentifier,
  profileId: boundedIdentifier,
  profileRevision: z.number().int().min(1).max(1_000_000_000),
  profileHash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  topicIdentity: boundedTopicIdentity,
});

const admissionInputSchema = z.strictObject({
  requestId: boundedIdentifier,
  ownerId: boundedIdentifier,
  jobId: boundedIdentifier,
  definitionRevision: z.number().int().min(1).max(1_000_000_000),
  siteId: boundedIdentifier,
  /** Proposed dispatch identity for the initial insert only; replays do not rewrite it. */
  leaseOwner: boundedIdentifier,
  providerAssignment: providerAssignmentSchema,
  /** Canonical SHA-256 digest of the complete expected provider assignment. */
  assignmentDigest: sha256Schema,
});

const intentSchema = z.strictObject({
  schemaVersion: z.literal(RESEARCH_ASSESSMENT_INTENT_SCHEMA),
  ownerId: boundedIdentifier,
  jobId: boundedIdentifier,
  definitionRevision: z.number().int().min(1).max(1_000_000_000),
  siteId: boundedIdentifier,
  providerAssignment: providerAssignmentSchema,
  assignmentDigest: sha256Schema,
});

const dispatchSchema = z.strictObject({
  schemaVersion: z.literal(RESEARCH_ASSESSMENT_DISPATCH_SCHEMA),
  leaseOwner: boundedIdentifier,
  attempt: z.number().int().min(1).max(1_000_000_000),
  leaseExpiresAt: z.string().min(1).max(40),
});

const decisionSchema = z.enum(RESEARCH_ASSESSMENT_DECISIONS);

/**
 * Mirrors Editorial client decision/reason consistency without editing shared code. The client
 * helper is category-scoped and not exported; a persisted result without a handoff category
 * accepts the union of client-valid pairs: `hold` with any bounded safe reason, plus the exact
 * actionable reasons for `new`, `update_existing`, `skip` and `needs_reporting`.
 */
const FINDINGS_ACTIONABLE_REASONS: Partial<
  Record<ResearchAssessmentDecision, ReadonlySet<string>>
> = {
  new: new Set(["new_topic_uncovered"]),
  update_existing: new Set(["update_existing_missing_facts", "update_existing_fact_differs"]),
  skip: new Set(["skip_coverage_current"]),
  needs_reporting: new Set([
    "ambiguous_target",
    "contradictory_coverage",
    "contradictory_reporting",
    "contradictory_requirements",
    "cross_tenant_input",
    "duplicate_observation_id",
    "fact_scope_mismatch",
    "inconsistent_provenance_root",
    "ineligible_source",
    "insufficient_independent_provenance",
    "invalid_authority",
    "invalid_fact",
    "invalid_identity",
    "invalid_required_fact_ownership",
    "invalid_scope",
    "incorrect_authority",
    "missing_passage_refs",
    "missing_provenance_root",
    "missing_reporting",
    "missing_required_facts",
    "missing_source_identity",
    "missing_topic_identity",
    "scope_mismatch",
    "snapshot_mismatch",
    "stale_reporting",
    "target_revision_mismatch",
    "target_topic_mismatch",
    "unknown_coverage",
    "unknown_target",
  ]),
};

function isConsistentDecisionReason(
  decision: ResearchAssessmentDecision,
  reason: string,
): boolean {
  if (decision === "hold") return true;
  if (decision === "skip") {
    return reason === "skip_coverage_current" || reason === "no_material_change";
  }
  return FINDINGS_ACTIONABLE_REASONS[decision]?.has(reason) ?? false;
}

const assessmentResultSchema = z
  .strictObject({
    schemaVersion: z.literal(RESEARCH_ASSESSMENT_RESULT_SCHEMA),
    decision: decisionSchema,
    reason: z
      .string()
      .min(1)
      .max(120)
      .regex(/^[a-z][a-z0-9_]{0,119}$/),
  })
  .superRefine((value, context) => {
    if (!isConsistentDecisionReason(value.decision, value.reason)) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "inconsistent_decision_reason" });
    }
  });

const beginInputSchema = z.strictObject({
  customerId: boundedIdentifier,
  jobId: boundedIdentifier,
  runId: boundedIdentifier,
  leaseOwner: boundedIdentifier,
  attempt: z.number().int().min(1).max(1_000_000_000),
  leaseExpiresAt: z.string().min(1).max(40),
});

const resultWriteInputSchema = z.strictObject({
  customerId: boundedIdentifier,
  jobId: boundedIdentifier,
  runId: boundedIdentifier,
  leaseOwner: boundedIdentifier,
  attempt: z.number().int().min(1).max(1_000_000_000),
  leaseExpiresAt: z.string().min(1).max(40),
  result: assessmentResultSchema,
});

const interruptInputSchema = z.strictObject({
  customerId: boundedIdentifier,
  jobId: boundedIdentifier,
  runId: boundedIdentifier,
  leaseOwner: boundedIdentifier,
  attempt: z.number().int().min(1).max(1_000_000_000),
  leaseExpiresAt: z.string().min(1).max(40),
});

const dispatchUnavailableInputSchema = z.strictObject({
  customerId: boundedIdentifier,
  jobId: boundedIdentifier,
  runId: boundedIdentifier,
  definitionRevision: z.number().int().min(1).max(1_000_000_000),
  leaseOwner: boundedIdentifier,
  attempt: z.number().int().min(1).max(1_000_000_000),
  leaseExpiresAt: z.string().min(1).max(40),
});

const holdInputSchema = z.strictObject({
  customerId: boundedIdentifier,
  jobId: boundedIdentifier,
  runId: boundedIdentifier,
  /** Explicit expected recovery lease credentials; never inferred from the current row. */
  recoveryLeaseOwner: boundedIdentifier,
  recoveryAttempt: z.number().int().min(1).max(1_000_000_000),
  recoveryLeaseExpiresAt: z.string().min(1).max(40),
});

export type ResearchAssessmentProviderAssignment = z.infer<typeof providerAssignmentSchema>;
export type AdmitResearchAssessmentRunInput = z.infer<typeof admissionInputSchema>;
export type ResearchAssessmentIntent = z.infer<typeof intentSchema>;
export type ResearchAssessmentDispatch = z.infer<typeof dispatchSchema>;
export type ResearchAssessmentResult = z.infer<typeof assessmentResultSchema>;
export type BeginResearchAssessmentAttemptInput = z.infer<typeof beginInputSchema>;
export type RecordResearchAssessmentResultInput = z.infer<typeof resultWriteInputSchema>;
export type InterruptResearchAssessmentRunInput = z.infer<typeof interruptInputSchema>;
export type MarkResearchAssessmentDispatchUnavailableInput = z.infer<
  typeof dispatchUnavailableInputSchema
>;
export type HoldAmbiguousResearchAssessmentInput = z.infer<typeof holdInputSchema>;

export type ResearchAssessmentRunRecord = {
  run: ContentJobRun;
  intent: ResearchAssessmentIntent;
  dispatch: ResearchAssessmentDispatch | null;
  result: ResearchAssessmentResult | null;
};

export type AdmitResearchAssessmentRunResult = {
  status: "claimed" | "replayed";
  record: ResearchAssessmentRunRecord;
};

export type BeginResearchAssessmentAttemptOutcome =
  | { state: "started"; record: ResearchAssessmentRunRecord }
  | {
      state: "rejected";
      reason:
        | "not_found"
        | "already_terminal"
        | "stage_mismatch"
        | "delivery_in_progress"
        | "dispatch_already_pinned"
        | "owner_mismatch"
        | "attempt_mismatch"
        | "lease_mismatch"
        | "lease_expired"
        | "fence_lost"
        | "persist_failed";
    };

export type RecordResearchAssessmentResultOutcome =
  | { state: "recorded"; record: ResearchAssessmentRunRecord }
  | {
      state: "rejected";
      reason:
        | "not_found"
        | "already_terminal"
        | "stage_mismatch"
        | "dispatch_missing"
        | "owner_mismatch"
        | "attempt_mismatch"
        | "lease_mismatch"
        | "lease_expired"
        | "fence_lost"
        | "persist_failed";
    };

export type InterruptResearchAssessmentRunOutcome =
  | { state: "interrupted"; record: ResearchAssessmentRunRecord }
  | {
      state: "rejected";
      reason:
        | "not_found"
        | "already_terminal"
        | "stage_mismatch"
        | "dispatch_missing"
        | "owner_mismatch"
        | "attempt_mismatch"
        | "lease_mismatch"
        | "lease_expired"
        | "fence_lost"
        | "persist_failed";
    };

export type MarkResearchAssessmentDispatchUnavailableOutcome =
  | { state: "held"; record: ResearchAssessmentRunRecord }
  | { state: "rejected"; reason: "fence_lost" | "persist_failed" };

export type HoldAmbiguousResearchAssessmentOutcome =
  | { state: "held"; record: ResearchAssessmentRunRecord }
  | {
      state: "rejected";
      reason:
        | "not_found"
        | "already_terminal"
        | "stage_mismatch"
        | "dispatch_missing"
        | "owner_mismatch"
        | "attempt_mismatch"
        | "lease_mismatch"
        | "lease_expired"
        | "recovery_not_authoritative"
        | "fence_lost"
        | "persist_failed";
    };

export class ResearchAssessmentPersistenceError extends Error {
  constructor(readonly code: string, message?: string) {
    super(message ?? code);
    this.name = "ResearchAssessmentPersistenceError";
  }
}

/** Shared guard: assessment runs never own generation, evidence, artifact, approval or delivery. */
export const RESEARCH_ASSESSMENT_ARTIFACT_COLUMNS_NULL_SQL = `assessment IS NULL AND editorial_evidence_json IS NULL
  AND editorial_post_id IS NULL AND artifact_hash IS NULL
  AND context_revision IS NULL
  AND provider_manifest_id IS NULL AND provider_manifest_hash IS NULL
  AND provider_manifest_item_count IS NULL AND provider_gaps_json IS NULL
  AND submission_tenant IS NULL AND submission_digest IS NULL
  AND locale_outputs_json IS NULL AND destination_schema_json IS NULL
  AND approval_hash IS NULL AND approval_actor IS NULL
  AND delivery_operation_key IS NULL AND external_entry_id IS NULL
  AND external_revision IS NULL AND delivery_receipt IS NULL`;

const ARTIFACT_COLUMNS_NULL = RESEARCH_ASSESSMENT_ARTIFACT_COLUMNS_NULL_SQL;

function byteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

function assertFiniteNow(nowMs: number): void {
  if (!Number.isFinite(nowMs)) {
    throw new RangeError("nowMs must be a finite UTC instant in milliseconds");
  }
}

function readTrustedNow(now: () => number): number {
  const nowMs = now();
  assertFiniteNow(nowMs);
  return nowMs;
}

function serializeIntent(intent: ResearchAssessmentIntent): string {
  const assignment = intent.providerAssignment;
  return JSON.stringify({
    schemaVersion: RESEARCH_ASSESSMENT_INTENT_SCHEMA,
    ownerId: intent.ownerId,
    jobId: intent.jobId,
    definitionRevision: intent.definitionRevision,
    siteId: intent.siteId,
    providerAssignment: {
      assignmentId: assignment.assignmentId,
      tenantId: assignment.tenantId,
      siteId: assignment.siteId,
      runId: assignment.runId,
      profileId: assignment.profileId,
      profileRevision: assignment.profileRevision,
      profileHash: assignment.profileHash,
      topicIdentity: assignment.topicIdentity,
    },
    assignmentDigest: intent.assignmentDigest,
  });
}

function serializeDispatch(dispatch: ResearchAssessmentDispatch): string {
  return JSON.stringify({
    schemaVersion: RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
    leaseOwner: dispatch.leaseOwner,
    attempt: dispatch.attempt,
    leaseExpiresAt: dispatch.leaseExpiresAt,
  });
}

function serializeResult(result: ResearchAssessmentResult): string {
  return JSON.stringify({
    schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
    decision: result.decision,
    reason: result.reason,
  });
}

function parseIntentJson(json: string): ResearchAssessmentIntent | null {
  try {
    const parsed = intentSchema.safeParse(JSON.parse(json) as unknown);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function parseDispatchJson(json: string): ResearchAssessmentDispatch | null {
  try {
    const parsed = dispatchSchema.safeParse(JSON.parse(json) as unknown);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function parseResultJson(json: string): ResearchAssessmentResult | null {
  try {
    const parsed = assessmentResultSchema.safeParse(JSON.parse(json) as unknown);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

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

function buildIntent(parsed: z.infer<typeof admissionInputSchema>): {
  intent: ResearchAssessmentIntent;
  intentJson: string;
} {
  const assignment = parsed.providerAssignment;
  const intent: ResearchAssessmentIntent = {
    schemaVersion: RESEARCH_ASSESSMENT_INTENT_SCHEMA,
    ownerId: parsed.ownerId,
    jobId: parsed.jobId,
    definitionRevision: parsed.definitionRevision,
    siteId: parsed.siteId,
    providerAssignment: {
      assignmentId: assignment.assignmentId,
      tenantId: assignment.tenantId,
      siteId: assignment.siteId,
      runId: assignment.runId,
      profileId: assignment.profileId,
      profileRevision: assignment.profileRevision,
      profileHash: assignment.profileHash,
      topicIdentity: assignment.topicIdentity,
    },
    assignmentDigest: parsed.assignmentDigest,
  };
  const intentJson = serializeIntent(intent);
  if (byteLength(intentJson) > MAX_INTENT_JSON_BYTES) {
    throw new ResearchAssessmentPersistenceError("assessment_intent_too_large");
  }
  return { intent, intentJson };
}

function parseAdmissionInput(input: unknown): z.infer<typeof admissionInputSchema> {
  const parsed = admissionInputSchema.safeParse(input);
  if (!parsed.success) throw new ResearchAssessmentPersistenceError("invalid_assessment_request");
  return parsed.data;
}

function parseBeginInput(input: unknown): z.infer<typeof beginInputSchema> {
  const parsed = beginInputSchema.safeParse(input);
  if (!parsed.success) throw new ResearchAssessmentPersistenceError("invalid_assessment_begin");
  return parsed.data;
}

function parseResultWriteInput(input: unknown): z.infer<typeof resultWriteInputSchema> {
  const parsed = resultWriteInputSchema.safeParse(input);
  if (!parsed.success) throw new ResearchAssessmentPersistenceError("invalid_assessment_result");
  return parsed.data;
}

function parseHoldInput(input: unknown): z.infer<typeof holdInputSchema> {
  const parsed = holdInputSchema.safeParse(input);
  if (!parsed.success) throw new ResearchAssessmentPersistenceError("invalid_assessment_hold");
  return parsed.data;
}

async function findOccurrenceForCustomer(
  database: D1Database,
  customerId: string,
  jobId: string,
  definitionRevision: number,
  occurrenceKey: string,
): Promise<{ id: string; intentJson: string | null } | null> {
  return database
    .prepare(
      `SELECT r.id, r.research_assessment_intent_json AS intentJson
         FROM content_job_runs r
         JOIN content_jobs j ON j.id = r.job_id
        WHERE r.job_id = ?1
          AND r.definition_revision = ?2
          AND r.occurrence_key = ?3
          AND j.customer_id = ?4`,
    )
    .bind(jobId, definitionRevision, occurrenceKey, customerId)
    .first<{ id: string; intentJson: string | null }>();
}

/**
 * Admit one manual-only assessment run for an existing Platform job. The occurrence key is
 * namespaced and unique per (job, definition revision), so the same trusted request replay returns
 * the existing occurrence — even when the caller proposes a new leaseOwner. Existing lookup is
 * scoped by customer before any conflict is exposed; changed trusted identity/pins for the same
 * scoped occurrence is a conflict.
 */
export async function admitResearchAssessmentRun(
  database: D1Database,
  input: AdmitResearchAssessmentRunInput,
  nowMs: number = Date.now(),
): Promise<AdmitResearchAssessmentRunResult> {
  assertFiniteNow(nowMs);
  const parsed = parseAdmissionInput(input);
  const { intent, intentJson } = buildIntent(parsed);
  const occurrenceKey = `${RESEARCH_ASSESSMENT_OCCURRENCE_PREFIX}${parsed.requestId}`;

  const existing = await findOccurrenceForCustomer(
    database,
    parsed.ownerId,
    parsed.jobId,
    parsed.definitionRevision,
    occurrenceKey,
  );
  if (existing) {
    if (existing.intentJson !== intentJson) {
      throw new ResearchAssessmentPersistenceError("assessment_request_conflict");
    }
    const record = await readResearchAssessmentRunForCustomer(
      database,
      parsed.ownerId,
      parsed.jobId,
      existing.id,
    );
    if (!record) throw new ResearchAssessmentPersistenceError("assessment_persist_failed");
    return { status: "replayed", record };
  }

  if (
    parsed.providerAssignment.tenantId !== parsed.ownerId ||
    parsed.providerAssignment.siteId !== parsed.siteId
  ) {
    throw new ResearchAssessmentPersistenceError("assessment_binding_mismatch");
  }

  const job = await readContentJob(database, parsed.ownerId, parsed.jobId);
  if (!job) throw new ResearchAssessmentPersistenceError("assessment_job_not_found");
  if (job.state !== "active" || job.schedule.kind !== "manual") {
    throw new ResearchAssessmentPersistenceError("assessment_job_not_eligible");
  }
  if (
    job.customerId !== parsed.ownerId ||
    job.revision !== parsed.definitionRevision ||
    job.destinationRef !== parsed.siteId
  ) {
    throw new ResearchAssessmentPersistenceError("assessment_binding_mismatch");
  }

  const runId = crypto.randomUUID();
  const nowIso = isoInstant(nowMs);
  const leaseExpiresAt = isoInstant(nowMs + RESEARCH_ASSESSMENT_LEASE_MS);
  const definitionJson = JSON.stringify(frozenDefinition(job));
  const generationKey = await generationKeyFor(job.id, job.revision, occurrenceKey);
  const inserted = await database
    .prepare(
      `INSERT INTO content_job_runs
        (id, job_id, definition_revision, definition_json, occurrence_key, trigger, stage, outcome,
         lease_owner, lease_expires_at, attempt, generation_key, created_at, updated_at,
         research_assessment_intent_json)
       SELECT ?1, j.id, j.revision, ?2, ?3, 'manual', ?4, 'running',
              ?5, ?6, 1, ?7, ?8, ?8, ?9
         FROM content_jobs j
        WHERE j.id = ?10
          AND j.customer_id = ?11
          AND j.revision = ?12
          AND j.destination_ref = ?13
          AND j.state = 'active'
          AND j.schedule_kind = 'manual'
       ON CONFLICT (job_id, definition_revision, occurrence_key) DO NOTHING`,
    )
    .bind(
      runId,
      definitionJson,
      occurrenceKey,
      RESEARCH_ASSESSMENT_CLAIMED_STAGE,
      parsed.leaseOwner,
      leaseExpiresAt,
      generationKey,
      nowIso,
      intentJson,
      job.id,
      parsed.ownerId,
      parsed.definitionRevision,
      parsed.siteId,
    )
    .run();

  if ((inserted.meta.changes ?? 0) !== 1) {
    const raced = await findOccurrenceForCustomer(
      database,
      parsed.ownerId,
      parsed.jobId,
      parsed.definitionRevision,
      occurrenceKey,
    );
    if (raced) {
      if (raced.intentJson !== intentJson) {
        throw new ResearchAssessmentPersistenceError("assessment_request_conflict");
      }
      const record = await readResearchAssessmentRunForCustomer(
        database,
        parsed.ownerId,
        parsed.jobId,
        raced.id,
      );
      if (!record) throw new ResearchAssessmentPersistenceError("assessment_persist_failed");
      return { status: "replayed", record };
    }
    throw new ResearchAssessmentPersistenceError("assessment_binding_mismatch");
  }

  const record = await readResearchAssessmentRunForCustomer(
    database,
    parsed.ownerId,
    parsed.jobId,
    runId,
  );
  if (!record) throw new ResearchAssessmentPersistenceError("assessment_persist_failed");
  return { status: "claimed", record };
}

/** Customer-scoped readback of one assessment run, its intent, dispatch metadata and result. */
export async function readResearchAssessmentRunForCustomer(
  database: D1Database,
  customerId: string,
  jobId: string,
  runId: string,
): Promise<ResearchAssessmentRunRecord | null> {
  const run = await readContentJobRunForCustomer(database, customerId, jobId, runId);
  if (!run) return null;
  const row = await database
    .prepare(
      `SELECT research_assessment_intent_json AS intentJson,
              research_assessment_dispatch_json AS dispatchJson,
              research_assessment_result_json AS resultJson
         FROM content_job_runs
        WHERE id = ?1 AND job_id = ?2`,
    )
    .bind(runId, jobId)
    .first<{ intentJson: string | null; dispatchJson: string | null; resultJson: string | null }>();
  if (!row?.intentJson) return null;
  const intent = parseIntentJson(row.intentJson);
  if (!intent) return null;
  const binding = definitionBindingOf(run.definitionJson);
  if (
    !binding ||
    intent.ownerId !== customerId ||
    intent.jobId !== jobId ||
    intent.definitionRevision !== run.definitionRevision ||
    binding.jobId !== jobId ||
    binding.customerId !== customerId ||
    binding.definitionRevision !== run.definitionRevision ||
    binding.destinationRef !== intent.siteId
  ) {
    return null;
  }
  let dispatch: ResearchAssessmentDispatch | null = null;
  if (row.dispatchJson !== null) {
    dispatch = parseDispatchJson(row.dispatchJson);
    if (!dispatch) return null;
  }
  let result: ResearchAssessmentResult | null = null;
  if (row.resultJson !== null) {
    result = parseResultJson(row.resultJson);
    if (!result) return null;
  }
  return { run, intent, dispatch, result };
}

/**
 * Atomic begin CAS: `research_assessment_claimed -> research_assessment_inflight` before any I/O.
 * The single winner pins the actual dispatch owner/attempt/expiry in write-once dispatch metadata
 * separate from initial admission. Pre-start recovery is still at `claimed`, so a fresh owner/
 * attempt can safely begin; a live duplicate or already-inflight delivery is rejected.
 */
export async function beginResearchAssessmentAttempt(
  database: D1Database,
  input: BeginResearchAssessmentAttemptInput,
  now: () => number = Date.now,
): Promise<BeginResearchAssessmentAttemptOutcome> {
  const parsed = parseBeginInput(input);
  const record = await readResearchAssessmentRunForCustomer(
    database,
    parsed.customerId,
    parsed.jobId,
    parsed.runId,
  );
  // Sample the trusted clock only after the awaited scoped read, immediately before synchronous
  // validation and CAS, so time advancing during the read cannot authorize a stale mutation.
  const nowMs = readTrustedNow(now);
  if (!record) return { state: "rejected", reason: "not_found" };
  if (record.result !== null || record.run.outcome !== "running") {
    return { state: "rejected", reason: "already_terminal" };
  }
  if (record.run.stage === RESEARCH_ASSESSMENT_INFLIGHT_STAGE) {
    return { state: "rejected", reason: "delivery_in_progress" };
  }
  if (record.run.stage !== RESEARCH_ASSESSMENT_CLAIMED_STAGE) {
    return { state: "rejected", reason: "stage_mismatch" };
  }
  if (record.dispatch !== null) {
    return { state: "rejected", reason: "dispatch_already_pinned" };
  }
  if (record.run.leaseOwner !== parsed.leaseOwner) {
    return { state: "rejected", reason: "owner_mismatch" };
  }
  if (record.run.attempt !== parsed.attempt) {
    return { state: "rejected", reason: "attempt_mismatch" };
  }
  if (!record.run.leaseExpiresAt || record.run.leaseExpiresAt !== parsed.leaseExpiresAt) {
    return { state: "rejected", reason: "lease_mismatch" };
  }
  if (
    !Number.isFinite(Date.parse(record.run.leaseExpiresAt)) ||
    Date.parse(record.run.leaseExpiresAt) <= nowMs
  ) {
    return { state: "rejected", reason: "lease_expired" };
  }

  const dispatch: ResearchAssessmentDispatch = {
    schemaVersion: RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
    leaseOwner: parsed.leaseOwner,
    attempt: parsed.attempt,
    leaseExpiresAt: parsed.leaseExpiresAt,
  };
  const dispatchJson = serializeDispatch(dispatch);
  if (byteLength(dispatchJson) > MAX_DISPATCH_JSON_BYTES) {
    throw new ResearchAssessmentPersistenceError("assessment_dispatch_too_large");
  }
  const nowIso = isoInstant(nowMs);
  const updated = await database
    .prepare(
      `UPDATE content_job_runs
          SET stage = ?1, research_assessment_dispatch_json = ?2, updated_at = ?3
        WHERE id = ?4 AND job_id = ?5 AND definition_revision = ?6
          AND outcome = 'running' AND stage = ?7
          AND lease_owner = ?8 AND attempt = ?9
          AND lease_expires_at = ?10 AND lease_expires_at > ?3
          AND research_assessment_intent_json IS NOT NULL
          AND research_assessment_dispatch_json IS NULL
          AND research_assessment_result_json IS NULL
          AND EXISTS (
            SELECT 1 FROM content_jobs j
             WHERE j.id = content_job_runs.job_id AND j.customer_id = ?11
          )
          AND ${ARTIFACT_COLUMNS_NULL}`,
    )
    .bind(
      RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
      dispatchJson,
      nowIso,
      record.run.id,
      parsed.jobId,
      record.run.definitionRevision,
      RESEARCH_ASSESSMENT_CLAIMED_STAGE,
      parsed.leaseOwner,
      parsed.attempt,
      parsed.leaseExpiresAt,
      parsed.customerId,
    )
    .run();
  if ((updated.meta.changes ?? 0) !== 1) {
    const latest = await readResearchAssessmentRunForCustomer(
      database,
      parsed.customerId,
      parsed.jobId,
      parsed.runId,
    );
    if (!latest) return { state: "rejected", reason: "not_found" };
    if (latest.result !== null || latest.run.outcome !== "running") {
      return { state: "rejected", reason: "already_terminal" };
    }
    if (latest.run.stage === RESEARCH_ASSESSMENT_INFLIGHT_STAGE) {
      return { state: "rejected", reason: "delivery_in_progress" };
    }
    return { state: "rejected", reason: "fence_lost" };
  }
  const stored = await readResearchAssessmentRunForCustomer(
    database,
    parsed.customerId,
    parsed.jobId,
    parsed.runId,
  );
  if (!stored) return { state: "rejected", reason: "persist_failed" };
  return { state: "started", record: stored };
}

/**
 * Record one bounded terminal assessment result. Only the actual inflight dispatch (pinned owner/
 * attempt/expiry in write-once dispatch metadata) on an unexpired live `research_assessment_inflight`
 * run can complete it. A direct claimed/re-leased-claimed attempt, a stale original completion, or
 * a completion using replacement recovery credentials that were never dispatched are rejected.
 */
export async function recordResearchAssessmentResult(
  database: D1Database,
  input: RecordResearchAssessmentResultInput,
  now: () => number = Date.now,
): Promise<RecordResearchAssessmentResultOutcome> {
  const parsed = parseResultWriteInput(input);
  const result: ResearchAssessmentResult = {
    schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
    decision: parsed.result.decision,
    reason: parsed.result.reason,
  };
  const resultJson = serializeResult(result);
  if (byteLength(resultJson) > MAX_RESULT_JSON_BYTES) {
    throw new ResearchAssessmentPersistenceError("assessment_result_too_large");
  }

  const record = await readResearchAssessmentRunForCustomer(
    database,
    parsed.customerId,
    parsed.jobId,
    parsed.runId,
  );
  // Sample the trusted clock only after the awaited scoped read, immediately before synchronous
  // validation and CAS, so time advancing during the read cannot authorize a stale mutation.
  const nowMs = readTrustedNow(now);
  if (!record) return { state: "rejected", reason: "not_found" };
  if (record.result !== null || record.run.outcome !== "running") {
    return { state: "rejected", reason: "already_terminal" };
  }
  if (record.run.stage !== RESEARCH_ASSESSMENT_INFLIGHT_STAGE) {
    return { state: "rejected", reason: "stage_mismatch" };
  }
  if (record.dispatch === null) {
    return { state: "rejected", reason: "dispatch_missing" };
  }
  const dispatch = record.dispatch;
  if (
    parsed.leaseOwner !== dispatch.leaseOwner ||
    record.run.leaseOwner !== dispatch.leaseOwner
  ) {
    return { state: "rejected", reason: "owner_mismatch" };
  }
  if (parsed.attempt !== dispatch.attempt || record.run.attempt !== dispatch.attempt) {
    return { state: "rejected", reason: "attempt_mismatch" };
  }
  if (
    parsed.leaseExpiresAt !== dispatch.leaseExpiresAt ||
    !record.run.leaseExpiresAt ||
    record.run.leaseExpiresAt !== dispatch.leaseExpiresAt
  ) {
    return { state: "rejected", reason: "lease_mismatch" };
  }
  if (
    !Number.isFinite(Date.parse(dispatch.leaseExpiresAt)) ||
    Date.parse(dispatch.leaseExpiresAt) <= nowMs
  ) {
    return { state: "rejected", reason: "lease_expired" };
  }

  const dispatchJson = serializeDispatch(dispatch);
  const nowIso = isoInstant(nowMs);
  const updated = await database
    .prepare(
      `UPDATE content_job_runs
          SET research_assessment_result_json = ?1,
              stage = ?2, outcome = 'held', reason_code = ?3, reason_detail = ?4,
              finished_at = ?5, lease_owner = NULL, lease_expires_at = NULL, updated_at = ?5
        WHERE id = ?6 AND job_id = ?7 AND definition_revision = ?8
          AND outcome = 'running' AND stage = ?9
          AND lease_owner = ?10 AND attempt = ?11
          AND lease_expires_at = ?12 AND lease_expires_at > ?5
          AND research_assessment_intent_json IS NOT NULL
          AND research_assessment_dispatch_json = ?13
          AND research_assessment_result_json IS NULL
          AND EXISTS (
            SELECT 1 FROM content_jobs j
             WHERE j.id = content_job_runs.job_id AND j.customer_id = ?14
          )
          AND ${ARTIFACT_COLUMNS_NULL}`,
    )
    .bind(
      resultJson,
      RESEARCH_ASSESSMENT_HELD_STAGE,
      RESEARCH_ASSESSMENT_RESULT_REASON_CODE,
      RESULT_REASON_DETAIL,
      nowIso,
      record.run.id,
      parsed.jobId,
      record.run.definitionRevision,
      RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
      parsed.leaseOwner,
      parsed.attempt,
      parsed.leaseExpiresAt,
      dispatchJson,
      parsed.customerId,
    )
    .run();
  if ((updated.meta.changes ?? 0) !== 1) {
    return { state: "rejected", reason: "fence_lost" };
  }
  const stored = await readResearchAssessmentRunForCustomer(
    database,
    parsed.customerId,
    parsed.jobId,
    parsed.runId,
  );
  if (!stored || !stored.result) return { state: "rejected", reason: "persist_failed" };
  return { state: "recorded", record: stored };
}

/**
 * Self-interrupt one live pinned post-begin failure into a distinct terminal-held state.
 *
 * Only the current live `research_assessment_inflight` row whose lease owner/attempt/expiry still
 * exactly equal the write-once pinned dispatch and the supplied credentials, with a fresh clock
 * strictly before that expiry, can move to `research_assessment_interrupted` / `held`. The row
 * keeps its pinned dispatch, attempt number and immutable intent unchanged; result JSON stays
 * `NULL`; lease, outcome/reason fields and finished timestamp are written atomically with the
 * fixed bounded interruption detail (never a caller or failure detail). A stale original owner,
 * a recovered/re-leased inflight row, an expired lease, a terminal result or an already-held row
 * loses the fence without overwriting anything, preserving ambiguity recovery semantics.
 */
export async function interruptResearchAssessmentRun(
  database: D1Database,
  input: InterruptResearchAssessmentRunInput,
  now: () => number = Date.now,
): Promise<InterruptResearchAssessmentRunOutcome> {
  const parsed = interruptInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new ResearchAssessmentPersistenceError("invalid_assessment_interrupt");
  }
  const data = parsed.data;
  const record = await readResearchAssessmentRunForCustomer(
    database,
    data.customerId,
    data.jobId,
    data.runId,
  );
  // Sample the trusted clock only after the awaited scoped read, immediately before synchronous
  // validation and CAS, so time advancing during the read cannot authorize a stale mutation.
  const nowMs = readTrustedNow(now);
  if (!record) return { state: "rejected", reason: "not_found" };
  if (record.result !== null || record.run.outcome !== "running") {
    return { state: "rejected", reason: "already_terminal" };
  }
  if (record.run.stage !== RESEARCH_ASSESSMENT_INFLIGHT_STAGE) {
    return { state: "rejected", reason: "stage_mismatch" };
  }
  if (record.dispatch === null) {
    return { state: "rejected", reason: "dispatch_missing" };
  }
  const dispatch = record.dispatch;
  if (data.leaseOwner !== dispatch.leaseOwner || record.run.leaseOwner !== dispatch.leaseOwner) {
    return { state: "rejected", reason: "owner_mismatch" };
  }
  if (data.attempt !== dispatch.attempt || record.run.attempt !== dispatch.attempt) {
    return { state: "rejected", reason: "attempt_mismatch" };
  }
  if (
    data.leaseExpiresAt !== dispatch.leaseExpiresAt ||
    !record.run.leaseExpiresAt ||
    record.run.leaseExpiresAt !== dispatch.leaseExpiresAt
  ) {
    return { state: "rejected", reason: "lease_mismatch" };
  }
  if (
    !Number.isFinite(Date.parse(dispatch.leaseExpiresAt)) ||
    Date.parse(dispatch.leaseExpiresAt) <= nowMs
  ) {
    return { state: "rejected", reason: "lease_expired" };
  }

  const dispatchJson = serializeDispatch(dispatch);
  const nowIso = isoInstant(nowMs);
  let updated: D1Result;
  try {
    updated = await database
      .prepare(
        `UPDATE content_job_runs
            SET stage = ?1, outcome = 'held', reason_code = ?2, reason_detail = ?3,
                finished_at = ?4, lease_owner = NULL, lease_expires_at = NULL, updated_at = ?4
          WHERE id = ?5 AND job_id = ?6 AND definition_revision = ?7
            AND outcome = 'running' AND stage = ?8
            AND lease_owner = ?9 AND attempt = ?10
            AND lease_expires_at = ?11 AND lease_expires_at > ?4
            AND research_assessment_intent_json IS NOT NULL
            AND research_assessment_dispatch_json = ?12
            AND research_assessment_result_json IS NULL
            AND EXISTS (
              SELECT 1 FROM content_jobs j
               WHERE j.id = content_job_runs.job_id AND j.customer_id = ?13
            )
            AND ${ARTIFACT_COLUMNS_NULL}`,
      )
      .bind(
        RESEARCH_ASSESSMENT_INTERRUPTED_STAGE,
        RESEARCH_ASSESSMENT_INTERRUPTED_REASON_CODE,
        INTERRUPTED_REASON_DETAIL,
        nowIso,
        record.run.id,
        data.jobId,
        record.run.definitionRevision,
        RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
        data.leaseOwner,
        data.attempt,
        data.leaseExpiresAt,
        dispatchJson,
        data.customerId,
      )
      .run();
  } catch {
    return { state: "rejected", reason: "persist_failed" };
  }
  if ((updated.meta.changes ?? 0) !== 1) {
    return { state: "rejected", reason: "fence_lost" };
  }
  let stored: ResearchAssessmentRunRecord | null;
  try {
    stored = await readResearchAssessmentRunForCustomer(
      database,
      data.customerId,
      data.jobId,
      data.runId,
    );
  } catch {
    return { state: "rejected", reason: "persist_failed" };
  }
  if (
    !stored ||
    stored.result !== null ||
    stored.dispatch === null ||
    stored.run.stage !== RESEARCH_ASSESSMENT_INTERRUPTED_STAGE ||
    stored.run.outcome !== "held" ||
    stored.run.reasonCode !== RESEARCH_ASSESSMENT_INTERRUPTED_REASON_CODE ||
    stored.run.finishedAt !== nowIso ||
    stored.run.leaseOwner !== null ||
    stored.run.leaseExpiresAt !== null ||
    stored.run.attempt !== dispatch.attempt ||
    stored.dispatch.leaseOwner !== dispatch.leaseOwner ||
    stored.dispatch.attempt !== dispatch.attempt ||
    stored.dispatch.leaseExpiresAt !== dispatch.leaseExpiresAt
  ) {
    return { state: "rejected", reason: "persist_failed" };
  }
  return { state: "interrupted", record: stored };
}

/**
 * Assessment-specific dispatch-failure CAS. Unlike the generic content-job dispatch failure, this
 * only marks `queue_unavailable` when the exact originally admitted lease/attempt is still at the
 * non-generation claimed stage with no pinned dispatch and no result. A consumer that already
 * began or completed the run, a recovery re-lease, or any readback failure is never overwritten
 * and never reported as a confirmed failure.
 */
export async function markResearchAssessmentDispatchUnavailable(
  database: D1Database,
  input: MarkResearchAssessmentDispatchUnavailableInput,
  nowMs: number = Date.now(),
): Promise<MarkResearchAssessmentDispatchUnavailableOutcome> {
  assertFiniteNow(nowMs);
  const parsed = dispatchUnavailableInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new ResearchAssessmentPersistenceError("invalid_assessment_dispatch_unavailable");
  }
  const data = parsed.data;
  const nowIso = isoInstant(nowMs);
  let updated: D1Result;
  try {
    updated = await database
      .prepare(
        `UPDATE content_job_runs
            SET outcome = 'held', reason_code = ?1, reason_detail = ?2,
                finished_at = ?3, lease_owner = NULL, lease_expires_at = NULL, updated_at = ?3
          WHERE id = ?4 AND job_id = ?5 AND definition_revision = ?6
            AND outcome = 'running' AND stage = ?7
            AND lease_owner = ?8 AND attempt = ?9 AND lease_expires_at = ?10
            AND research_assessment_intent_json IS NOT NULL
            AND research_assessment_dispatch_json IS NULL
            AND research_assessment_result_json IS NULL
            AND EXISTS (
              SELECT 1 FROM content_jobs j
               WHERE j.id = content_job_runs.job_id AND j.customer_id = ?11
            )
            AND ${ARTIFACT_COLUMNS_NULL}`,
      )
      .bind(
        RESEARCH_ASSESSMENT_QUEUE_UNAVAILABLE_REASON_CODE,
        DISPATCH_UNAVAILABLE_REASON_DETAIL,
        nowIso,
        data.runId,
        data.jobId,
        data.definitionRevision,
        RESEARCH_ASSESSMENT_CLAIMED_STAGE,
        data.leaseOwner,
        data.attempt,
        data.leaseExpiresAt,
        data.customerId,
      )
      .run();
  } catch {
    return { state: "rejected", reason: "persist_failed" };
  }
  if ((updated.meta.changes ?? 0) !== 1) {
    return { state: "rejected", reason: "fence_lost" };
  }
  let stored: ResearchAssessmentRunRecord | null;
  try {
    stored = await readResearchAssessmentRunForCustomer(
      database,
      data.customerId,
      data.jobId,
      data.runId,
    );
  } catch {
    return { state: "rejected", reason: "persist_failed" };
  }
  if (
    !stored ||
    stored.dispatch !== null ||
    stored.result !== null ||
    stored.run.stage !== RESEARCH_ASSESSMENT_CLAIMED_STAGE ||
    stored.run.outcome !== "held" ||
    stored.run.reasonCode !== RESEARCH_ASSESSMENT_QUEUE_UNAVAILABLE_REASON_CODE ||
    stored.run.leaseOwner !== null ||
    stored.run.leaseExpiresAt !== null
  ) {
    return { state: "rejected", reason: "persist_failed" };
  }
  return { state: "held", record: stored };
}

/**
 * Terminalize an expired post-start in-flight assessment as reconciliation-required. It requires
 * `stage = research_assessment_inflight`, an existing pinned dispatch, an authoritative fresh
 * re-lease whose owner changed and attempt advanced from that actual dispatch, and the caller's
 * explicit recovery lease credentials (not inferred from the current row). No provider, lookup,
 * Editorial or generation call is made and no result is written. Pre-start re-leased `claimed`
 * runs are not ambiguous and reject `stage_mismatch`.
 */
export async function holdAmbiguousResearchAssessmentRun(
  database: D1Database,
  input: HoldAmbiguousResearchAssessmentInput,
  now: () => number = Date.now,
): Promise<HoldAmbiguousResearchAssessmentOutcome> {
  const parsed = parseHoldInput(input);
  const record = await readResearchAssessmentRunForCustomer(
    database,
    parsed.customerId,
    parsed.jobId,
    parsed.runId,
  );
  // Sample the trusted clock only after the awaited scoped read, immediately before synchronous
  // validation and CAS, so time advancing during the read cannot authorize a stale mutation.
  const nowMs = readTrustedNow(now);
  if (!record) return { state: "rejected", reason: "not_found" };
  if (record.result !== null || record.run.outcome !== "running") {
    return { state: "rejected", reason: "already_terminal" };
  }
  if (record.run.stage !== RESEARCH_ASSESSMENT_INFLIGHT_STAGE) {
    return { state: "rejected", reason: "stage_mismatch" };
  }
  if (record.dispatch === null) {
    return { state: "rejected", reason: "dispatch_missing" };
  }
  const dispatch = record.dispatch;
  if (record.run.leaseOwner !== parsed.recoveryLeaseOwner) {
    return { state: "rejected", reason: "owner_mismatch" };
  }
  if (record.run.attempt !== parsed.recoveryAttempt) {
    return { state: "rejected", reason: "attempt_mismatch" };
  }
  if (
    !record.run.leaseExpiresAt ||
    record.run.leaseExpiresAt !== parsed.recoveryLeaseExpiresAt
  ) {
    return { state: "rejected", reason: "lease_mismatch" };
  }
  if (
    !Number.isFinite(Date.parse(parsed.recoveryLeaseExpiresAt)) ||
    Date.parse(parsed.recoveryLeaseExpiresAt) <= nowMs
  ) {
    return { state: "rejected", reason: "lease_expired" };
  }
  if (
    !record.run.leaseOwner ||
    parsed.recoveryAttempt <= dispatch.attempt ||
    parsed.recoveryLeaseOwner === dispatch.leaseOwner
  ) {
    return { state: "rejected", reason: "recovery_not_authoritative" };
  }

  const dispatchJson = serializeDispatch(dispatch);
  const nowIso = isoInstant(nowMs);
  const updated = await database
    .prepare(
      `UPDATE content_job_runs
          SET stage = ?1, outcome = 'held', reason_code = ?2, reason_detail = ?3,
              finished_at = ?4, lease_owner = NULL, lease_expires_at = NULL, updated_at = ?4
        WHERE id = ?5 AND job_id = ?6 AND definition_revision = ?7
          AND outcome = 'running' AND stage = ?8
          AND lease_owner = ?9 AND lease_owner <> ?10
          AND attempt = ?11 AND attempt > ?12
          AND lease_expires_at = ?13 AND lease_expires_at > ?4
          AND research_assessment_intent_json IS NOT NULL
          AND research_assessment_dispatch_json = ?14
          AND research_assessment_result_json IS NULL
          AND EXISTS (
            SELECT 1 FROM content_jobs j
             WHERE j.id = content_job_runs.job_id AND j.customer_id = ?15
          )
          AND ${ARTIFACT_COLUMNS_NULL}`,
    )
    .bind(
      RESEARCH_ASSESSMENT_RECONCILIATION_STAGE,
      RESEARCH_ASSESSMENT_RECONCILIATION_REASON_CODE,
      RECONCILIATION_REASON_DETAIL,
      nowIso,
      record.run.id,
      parsed.jobId,
      record.run.definitionRevision,
      RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
      parsed.recoveryLeaseOwner,
      dispatch.leaseOwner,
      parsed.recoveryAttempt,
      dispatch.attempt,
      parsed.recoveryLeaseExpiresAt,
      dispatchJson,
      parsed.customerId,
    )
    .run();
  if ((updated.meta.changes ?? 0) !== 1) {
    return { state: "rejected", reason: "fence_lost" };
  }
  const stored = await readResearchAssessmentRunForCustomer(
    database,
    parsed.customerId,
    parsed.jobId,
    parsed.runId,
  );
  if (!stored) return { state: "rejected", reason: "persist_failed" };
  return { state: "held", record: stored };
}
