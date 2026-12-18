/**
 * Isolated, unregistered bounded recovery service for manual research-assessment runs.
 *
 * NOT wired: no route, action, Worker, scheduler, queue consumer or shared content-job recovery
 * imports this module. It scans at most a bounded page of expired assessment-marked rows using
 * only ordinary migrated columns, then trusts only the stored frozen job binding and immutable
 * assessment intent to decide what may happen:
 *
 * - An expired, never-started `research_assessment_claimed` row (no pinned dispatch, no result)
 *   is re-leased with one atomic expired-lease CAS and re-enqueued through the existing
 *   assessment dispatch fence (`content-job/1` message + assessment-specific dispatch failure
 *   CAS). Attempts are bounded; reaching the bound writes a truthful terminal failed state with
 *   no send, approval, generation or delivery. A lost queue acknowledgement or send failure is
 *   never reported as a confirmed failure unless the assessment dispatch-failure CAS succeeds.
 * - An expired in-flight row is ambiguous and is never re-enqueued and never calls a provider or
 *   Editorial client. One atomic expired-lease CAS mints fresh recovery credentials, then the
 *   existing `holdAmbiguousResearchAssessmentRun` fence terminalizes it directly as
 *   reconciliation-required using those explicit credentials.
 * - Conflicting/malformed markers, missing/invalid stored intent or dispatch, invalid leases,
 *   cross-tenant binding drift and failed CAS races fail closed without send or mutation.
 * - Ordinary runs (both markers absent) and unexpired rows are never selected or changed.
 *
 * Every outcome is derived from the persisted row; no credential, intent, job or tenant is
 * supplied by a caller. A crash after lease rotation leaves the row recoverable under its
 * rotated lease, so a later sweep rotates again and finishes recovery or exhaustion.
 */
import type { D1Database } from "./d1";
import {
  queueMessage,
  type ContentJobMessage,
  type ContentJobSend,
} from "./content-jobs";
import {
  RESEARCH_ASSESSMENT_OCCURRENCE_PREFIX,
  RESEARCH_ASSESSMENT_STAGE_PREFIX,
} from "./content-job-run-markers";
import { isoInstant } from "./content-job-schedule";
import {
  RESEARCH_ASSESSMENT_ARTIFACT_COLUMNS_NULL_SQL,
  RESEARCH_ASSESSMENT_CLAIMED_STAGE,
  RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
  RESEARCH_ASSESSMENT_LEASE_MS,
  RESEARCH_ASSESSMENT_RECOVERY_EXHAUSTED_REASON_CODE,
  holdAmbiguousResearchAssessmentRun,
  markResearchAssessmentDispatchUnavailable,
  readResearchAssessmentRunForCustomer,
  type ResearchAssessmentRunRecord,
} from "./content-job-research-assessment";

export const RESEARCH_ASSESSMENT_RECOVERY_BATCH = 10;
export const RESEARCH_ASSESSMENT_RECOVERY_MAX_BATCH = 50;
export const RESEARCH_ASSESSMENT_MAX_ATTEMPTS = 5;
export const RESEARCH_ASSESSMENT_RECOVERY_OWNER_PREFIX = "recover:" as const;

export { RESEARCH_ASSESSMENT_RECOVERY_EXHAUSTED_REASON_CODE };

const EXHAUSTED_REASON_DETAIL =
  "The research assessment stopped before it began after repeated recovery attempts. No generation, approval or delivery was attempted.";

const boundedIdentifierPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

export type RecoverExpiredResearchAssessmentsInput = {
  database: D1Database;
  /** Bounded candidate limit; default 10 and maximum 50. */
  limit?: number;
};

/**
 * Opaque keyset continuation token. It encodes the last processed row's raw SQL TEXT
 * `updated_at` and `id` values for the next page's strict `(updated_at, id) >` comparison. Callers
 * must pass it back unchanged; it is never interpreted as a trusted timestamp, identifier,
 * authority or mutation target.
 */
export type ResearchAssessmentRecoveryCursor = string;

export type RecoverExpiredResearchAssessmentsPageInput =
  RecoverExpiredResearchAssessmentsInput & {
    /**
     * Keyset continuation from the previous page's `nextCursor`. Omit or pass null on the first
     * page and after a page returns `nextCursor: null` to wrap back to the beginning.
     */
    cursor?: ResearchAssessmentRecoveryCursor | null;
  };

export type ResearchAssessmentRecoveryPage = {
  /** Outcomes for the selected bounded keyset page only. */
  outcomes: ResearchAssessmentRecoveryOutcome[];
  /**
   * Opaque cursor for the next page call. Null when this page reached the end (fewer than `limit`
   * rows were returned or none followed the supplied cursor); the next call must omit/null the
   * cursor to wrap to the first page.
   */
  nextCursor: ResearchAssessmentRecoveryCursor | null;
  /** True when this page reached the end and the caller should wrap to the first page next. */
  wrap: boolean;
};

/** Explicit credentials minted by one expired-lease CAS and passed unchanged to reconciliation. */
export type ResearchAssessmentRecoveryLease = {
  leaseOwner: string;
  attempt: number;
  leaseExpiresAt: string;
};

export type ResearchAssessmentLeaseRotationDiagnostic = {
  runId: string;
  ownerId: string;
  jobId: string;
  stage: "claimed" | "inflight";
  leaseOwner: string;
  attempt: number;
  leaseExpiresAt: string;
};

export type ResearchAssessmentRecoveryDeps = {
  /** Existing queue send, used only to requeue an expired never-started claimed run. */
  send: ContentJobSend | null;
  /** Fresh trusted clock; defaults to `Date.now`. */
  now?: () => number;
  /** Diagnostics only: tests inject a crash after a persisted lease rotation. */
  afterLeaseRotation?: (entry: ResearchAssessmentLeaseRotationDiagnostic) => void | Promise<void>;
};

export type ResearchAssessmentRecoverySkipReason =
  | "marker_conflict"
  | "invalid_intent"
  | "invalid_lease"
  | "inconsistent_state"
  | "not_expired"
  | "fence_lost"
  | "lease_expired"
  | "persist_failed";

type RecoveryBase = {
  ownerId: string;
  jobId: string;
  runId: string;
  record: ResearchAssessmentRunRecord;
};

export type ResearchAssessmentRecoveryOutcome =
  | (RecoveryBase & {
      state: "requeued";
      leaseOwner: string;
      attempt: number;
      leaseExpiresAt: string;
      message: ContentJobMessage;
    })
  | {
      state: "requeue_unconfirmed";
      ownerId: string;
      jobId: string;
      runId: string;
      record: ResearchAssessmentRunRecord | null;
      leaseOwner: string;
      attempt: number;
      leaseExpiresAt: string;
    }
  | (RecoveryBase & {
      state: "dispatch_failed";
      leaseOwner: string;
      attempt: number;
      leaseExpiresAt: string;
    })
  | (RecoveryBase & {
      state: "reconciled";
      recoveryLease: ResearchAssessmentRecoveryLease;
    })
  | (RecoveryBase & { state: "exhausted" })
  | {
      state: "skipped";
      runId: string;
      ownerId?: string;
      jobId?: string;
      reason: ResearchAssessmentRecoverySkipReason;
    };

type ExpiredCandidate = {
  id: string;
  jobId: string;
  definitionRevision: number;
  definitionJson: string;
  occurrenceKey: string;
  stage: string;
  outcome: string;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  attempt: number;
  updatedAt: string;
};

type DefinitionBinding = {
  jobId: string;
  customerId: string;
  definitionRevision: number;
  destinationRef: string;
};

function assertFiniteNow(nowMs: number): void {
  if (!Number.isFinite(nowMs)) {
    throw new RangeError("now must be a finite UTC instant in milliseconds");
  }
}

function readNow(deps: ResearchAssessmentRecoveryDeps): number {
  const nowMs = (deps.now ?? Date.now)();
  assertFiniteNow(nowMs);
  return nowMs;
}

function parseDefinitionBinding(definitionJson: string): DefinitionBinding | null {
  try {
    const parsed = JSON.parse(definitionJson) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (
      typeof record.jobId !== "string" ||
      !record.jobId ||
      typeof record.customerId !== "string" ||
      !record.customerId ||
      record.customerId === "all" ||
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

function validIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= 120 &&
    boundedIdentifierPattern.test(value)
  );
}

function validLeaseSnapshot(record: ResearchAssessmentRunRecord): {
  leaseOwner: string;
  leaseExpiresAt: string;
  leaseExpiresAtMs: number;
} | null {
  const { leaseOwner, leaseExpiresAt, attempt } = record.run;
  if (
    !validIdentifier(leaseOwner) ||
    typeof leaseExpiresAt !== "string" ||
    !leaseExpiresAt ||
    !Number.isInteger(attempt) ||
    attempt < 1
  ) {
    return null;
  }
  const leaseExpiresAtMs = Date.parse(leaseExpiresAt);
  if (!Number.isFinite(leaseExpiresAtMs)) return null;
  return { leaseOwner, leaseExpiresAt, leaseExpiresAtMs };
}

function skip(
  candidate: ExpiredCandidate,
  reason: ResearchAssessmentRecoverySkipReason,
  binding?: { ownerId: string; jobId: string },
): ResearchAssessmentRecoveryOutcome {
  return {
    state: "skipped",
    runId: candidate.id,
    ...(binding ? { ownerId: binding.ownerId, jobId: binding.jobId } : {}),
    reason,
  };
}

async function readLatestRecord(
  database: D1Database,
  ownerId: string,
  jobId: string,
  runId: string,
): Promise<ResearchAssessmentRunRecord | null> {
  try {
    return await readResearchAssessmentRunForCustomer(database, ownerId, jobId, runId);
  } catch {
    return null;
  }
}

async function recoverOne(
  database: D1Database,
  candidate: ExpiredCandidate,
  deps: ResearchAssessmentRecoveryDeps,
): Promise<ResearchAssessmentRecoveryOutcome> {
  const stageMarker =
    typeof candidate.stage === "string" &&
    candidate.stage.startsWith(RESEARCH_ASSESSMENT_STAGE_PREFIX);
  const occurrenceMarker =
    typeof candidate.occurrenceKey === "string" &&
    candidate.occurrenceKey.startsWith(RESEARCH_ASSESSMENT_OCCURRENCE_PREFIX);
  if (!stageMarker || !occurrenceMarker) {
    return skip(candidate, "marker_conflict");
  }

  const binding = parseDefinitionBinding(candidate.definitionJson);
  if (
    !binding ||
    !validIdentifier(binding.customerId) ||
    !validIdentifier(binding.jobId) ||
    binding.jobId !== candidate.jobId ||
    binding.definitionRevision !== candidate.definitionRevision
  ) {
    return skip(candidate, "invalid_intent");
  }
  const scope = { ownerId: binding.customerId, jobId: binding.jobId };

  const record = await readResearchAssessmentRunForCustomer(
    database,
    binding.customerId,
    candidate.jobId,
    candidate.id,
  );
  if (!record) return skip(candidate, "invalid_intent", scope);
  if (
    record.run.id !== candidate.id ||
    record.run.jobId !== candidate.jobId ||
    record.run.definitionRevision !== candidate.definitionRevision ||
    record.intent.ownerId !== binding.customerId ||
    record.intent.jobId !== binding.jobId ||
    record.intent.definitionRevision !== binding.definitionRevision ||
    record.intent.siteId !== binding.destinationRef
  ) {
    return skip(candidate, "invalid_intent", scope);
  }
  if (record.run.outcome !== "running" || record.result !== null) {
    return skip(candidate, "inconsistent_state", scope);
  }

  const lease = validLeaseSnapshot(record);
  if (!lease) return skip(candidate, "invalid_lease", scope);
  const nowMs = readNow(deps);
  if (lease.leaseExpiresAtMs > nowMs) return skip(candidate, "not_expired", scope);
  const nowIso = isoInstant(nowMs);
  const leaseExpiresAt = isoInstant(nowMs + RESEARCH_ASSESSMENT_LEASE_MS);
  const recoveryOwner = `${RESEARCH_ASSESSMENT_RECOVERY_OWNER_PREFIX}${crypto.randomUUID()}`;
  const recoveryAttempt = record.run.attempt + 1;

  if (record.run.stage === RESEARCH_ASSESSMENT_CLAIMED_STAGE) {
    if (record.dispatch !== null) return skip(candidate, "inconsistent_state", scope);

    if (record.run.attempt >= RESEARCH_ASSESSMENT_MAX_ATTEMPTS) {
      const exhausted = await database
        .prepare(
          `UPDATE content_job_runs
              SET outcome = 'failed', reason_code = ?1, reason_detail = ?2,
                  finished_at = ?3, lease_owner = NULL, lease_expires_at = NULL, updated_at = ?3
            WHERE id = ?4 AND job_id = ?5 AND definition_revision = ?6
              AND outcome = 'running' AND stage = ?7
              AND occurrence_key GLOB ?8
              AND lease_owner IS ?9 AND attempt = ?10 AND lease_expires_at = ?11
              AND lease_expires_at <= ?3
              AND research_assessment_intent_json IS NOT NULL
              AND research_assessment_dispatch_json IS NULL
              AND research_assessment_result_json IS NULL
              AND EXISTS (
                SELECT 1 FROM content_jobs j
                 WHERE j.id = content_job_runs.job_id AND j.customer_id = ?12
              )
              AND ${RESEARCH_ASSESSMENT_ARTIFACT_COLUMNS_NULL_SQL}`,
        )
        .bind(
          RESEARCH_ASSESSMENT_RECOVERY_EXHAUSTED_REASON_CODE,
          EXHAUSTED_REASON_DETAIL,
          nowIso,
          record.run.id,
          candidate.jobId,
          record.run.definitionRevision,
          RESEARCH_ASSESSMENT_CLAIMED_STAGE,
          `${RESEARCH_ASSESSMENT_OCCURRENCE_PREFIX}*`,
          lease.leaseOwner,
          record.run.attempt,
          lease.leaseExpiresAt,
          binding.customerId,
        )
        .run();
      if ((exhausted.meta.changes ?? 0) !== 1) return skip(candidate, "fence_lost", scope);
      const stored = await readLatestRecord(
        database,
        binding.customerId,
        candidate.jobId,
        record.run.id,
      );
      if (
        !stored ||
        stored.run.outcome !== "failed" ||
        stored.run.reasonCode !== RESEARCH_ASSESSMENT_RECOVERY_EXHAUSTED_REASON_CODE ||
        stored.run.leaseOwner !== null ||
        stored.run.leaseExpiresAt !== null ||
        stored.dispatch !== null ||
        stored.result !== null
      ) {
        return skip(candidate, "persist_failed", scope);
      }
      return {
        state: "exhausted",
        ownerId: binding.customerId,
        jobId: candidate.jobId,
        runId: record.run.id,
        record: stored,
      };
    }

    const rotated = await database
      .prepare(
        `UPDATE content_job_runs
            SET lease_owner = ?1, lease_expires_at = ?2, attempt = attempt + 1, updated_at = ?3
          WHERE id = ?4 AND job_id = ?5 AND definition_revision = ?6
            AND outcome = 'running' AND stage = ?7
            AND occurrence_key GLOB ?8
            AND lease_owner IS ?9 AND attempt = ?10 AND lease_expires_at = ?11
            AND lease_expires_at <= ?3
            AND research_assessment_intent_json IS NOT NULL
            AND research_assessment_dispatch_json IS NULL
            AND research_assessment_result_json IS NULL
            AND EXISTS (
              SELECT 1 FROM content_jobs j
               WHERE j.id = content_job_runs.job_id AND j.customer_id = ?12
            )
            AND ${RESEARCH_ASSESSMENT_ARTIFACT_COLUMNS_NULL_SQL}`,
      )
      .bind(
        recoveryOwner,
        leaseExpiresAt,
        nowIso,
        record.run.id,
        candidate.jobId,
        record.run.definitionRevision,
        RESEARCH_ASSESSMENT_CLAIMED_STAGE,
        `${RESEARCH_ASSESSMENT_OCCURRENCE_PREFIX}*`,
        lease.leaseOwner,
        record.run.attempt,
        lease.leaseExpiresAt,
        binding.customerId,
      )
      .run();
    if ((rotated.meta.changes ?? 0) !== 1) return skip(candidate, "fence_lost", scope);

    await deps.afterLeaseRotation?.({
      runId: record.run.id,
      ownerId: binding.customerId,
      jobId: candidate.jobId,
      stage: "claimed",
      leaseOwner: recoveryOwner,
      attempt: recoveryAttempt,
      leaseExpiresAt,
    });

    const rotatedRecord = await readLatestRecord(
      database,
      binding.customerId,
      candidate.jobId,
      record.run.id,
    );
    if (
      !rotatedRecord ||
      rotatedRecord.run.stage !== RESEARCH_ASSESSMENT_CLAIMED_STAGE ||
      rotatedRecord.run.outcome !== "running" ||
      rotatedRecord.run.leaseOwner !== recoveryOwner ||
      rotatedRecord.run.attempt !== recoveryAttempt ||
      rotatedRecord.run.leaseExpiresAt !== leaseExpiresAt ||
      rotatedRecord.dispatch !== null ||
      rotatedRecord.result !== null
    ) {
      // Leave the rotated lease in place for a later sweep; never claim failure or send blindly.
      return skip(candidate, "persist_failed", scope);
    }

    const message = queueMessage(rotatedRecord.run, recoveryOwner);
    let sendFailed = false;
    if (!deps.send) {
      sendFailed = true;
    } else {
      try {
        await deps.send(message);
      } catch {
        sendFailed = true;
      }
    }

    if (sendFailed) {
      let marked: Awaited<ReturnType<typeof markResearchAssessmentDispatchUnavailable>> | null;
      try {
        const markNowMs = readNow(deps);
        marked = await markResearchAssessmentDispatchUnavailable(
          database,
          {
            customerId: binding.customerId,
            jobId: candidate.jobId,
            runId: record.run.id,
            definitionRevision: record.run.definitionRevision,
            leaseOwner: recoveryOwner,
            attempt: recoveryAttempt,
            leaseExpiresAt,
          },
          markNowMs,
        );
      } catch {
        marked = null;
      }
      if (marked?.state === "held") {
        return {
          state: "dispatch_failed",
          ownerId: binding.customerId,
          jobId: candidate.jobId,
          runId: record.run.id,
          record: marked.record,
          leaseOwner: recoveryOwner,
          attempt: recoveryAttempt,
          leaseExpiresAt,
        };
      }
      const latest = await readLatestRecord(
        database,
        binding.customerId,
        candidate.jobId,
        record.run.id,
      );
      return {
        state: "requeue_unconfirmed",
        ownerId: binding.customerId,
        jobId: candidate.jobId,
        runId: record.run.id,
        record: latest ?? rotatedRecord,
        leaseOwner: recoveryOwner,
        attempt: recoveryAttempt,
        leaseExpiresAt,
      };
    }

    const afterSend = await readLatestRecord(
      database,
      binding.customerId,
      candidate.jobId,
      record.run.id,
    );
    return {
      state: "requeued",
      ownerId: binding.customerId,
      jobId: candidate.jobId,
      runId: record.run.id,
      record: afterSend ?? rotatedRecord,
      leaseOwner: recoveryOwner,
      attempt: recoveryAttempt,
      leaseExpiresAt,
      message,
    };
  }

  if (record.run.stage === RESEARCH_ASSESSMENT_INFLIGHT_STAGE) {
    if (record.dispatch === null) return skip(candidate, "inconsistent_state", scope);

    const rotated = await database
      .prepare(
        `UPDATE content_job_runs
            SET lease_owner = ?1, lease_expires_at = ?2, attempt = attempt + 1, updated_at = ?3
          WHERE id = ?4 AND job_id = ?5 AND definition_revision = ?6
            AND outcome = 'running' AND stage = ?7
            AND occurrence_key GLOB ?8
            AND lease_owner IS ?9 AND attempt = ?10 AND lease_expires_at = ?11
            AND lease_expires_at <= ?3
            AND research_assessment_intent_json IS NOT NULL
            AND research_assessment_dispatch_json IS NOT NULL
            AND research_assessment_result_json IS NULL
            AND EXISTS (
              SELECT 1 FROM content_jobs j
               WHERE j.id = content_job_runs.job_id AND j.customer_id = ?12
            )
            AND ${RESEARCH_ASSESSMENT_ARTIFACT_COLUMNS_NULL_SQL}`,
      )
      .bind(
        recoveryOwner,
        leaseExpiresAt,
        nowIso,
        record.run.id,
        candidate.jobId,
        record.run.definitionRevision,
        RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
        `${RESEARCH_ASSESSMENT_OCCURRENCE_PREFIX}*`,
        lease.leaseOwner,
        record.run.attempt,
        lease.leaseExpiresAt,
        binding.customerId,
      )
      .run();
    if ((rotated.meta.changes ?? 0) !== 1) return skip(candidate, "fence_lost", scope);

    await deps.afterLeaseRotation?.({
      runId: record.run.id,
      ownerId: binding.customerId,
      jobId: candidate.jobId,
      stage: "inflight",
      leaseOwner: recoveryOwner,
      attempt: recoveryAttempt,
      leaseExpiresAt,
    });

    let held: Awaited<ReturnType<typeof holdAmbiguousResearchAssessmentRun>>;
    try {
      held = await holdAmbiguousResearchAssessmentRun(
        database,
        {
          customerId: binding.customerId,
          jobId: candidate.jobId,
          runId: record.run.id,
          recoveryLeaseOwner: recoveryOwner,
          recoveryAttempt,
          recoveryLeaseExpiresAt: leaseExpiresAt,
        },
        () => readNow(deps),
      );
    } catch {
      return skip(candidate, "persist_failed", scope);
    }
    if (held.state !== "held") {
      return skip(
        candidate,
        held.reason === "lease_expired"
          ? "lease_expired"
          : held.reason === "persist_failed"
            ? "persist_failed"
            : "fence_lost",
        scope,
      );
    }
    return {
      state: "reconciled",
      ownerId: binding.customerId,
      jobId: candidate.jobId,
      runId: record.run.id,
      record: held.record,
      recoveryLease: {
        leaseOwner: recoveryOwner,
        attempt: recoveryAttempt,
        leaseExpiresAt,
      },
    };
  }

  return skip(candidate, "inconsistent_state", scope);
}

const RECOVERY_CURSOR_PREFIX = "ra1:" as const;

function encodeCursor(updatedAt: string, runId: string): ResearchAssessmentRecoveryCursor {
  // Preserve raw SQL TEXT key values exactly (including malformed timestamps, empty strings and
  // arbitrarily long ids). The token is opaque and only used for keyset comparison predicates.
  return `${RECOVERY_CURSOR_PREFIX}${JSON.stringify([updatedAt, runId])}`;
}

function parseCursor(cursor: unknown): { updatedAt: string; runId: string } | null {
  if (cursor === null || cursor === undefined) return null;
  if (
    typeof cursor !== "string" ||
    cursor.length === 0 ||
    !cursor.startsWith(RECOVERY_CURSOR_PREFIX)
  ) {
    throw new RangeError("invalid recovery cursor");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(cursor.slice(RECOVERY_CURSOR_PREFIX.length)) as unknown;
  } catch {
    throw new RangeError("invalid recovery cursor");
  }
  // Type checks align only with the SQL TEXT keys; values stay opaque and are never parsed as
  // dates, identifiers, limits, authorization or mutation targets.
  if (
    !Array.isArray(parsed) ||
    parsed.length !== 2 ||
    typeof parsed[0] !== "string" ||
    typeof parsed[1] !== "string"
  ) {
    throw new RangeError("invalid recovery cursor");
  }
  return { updatedAt: parsed[0], runId: parsed[1] };
}

/**
 * Recover one bounded keyset page of expired research-assessment runs.
 *
 * Candidate selection is governed only by stored ordinary marker/outcome/lease columns; all
 * authority comes from the stored frozen definition and immutable intent. Rows are ordered by
 * `(updated_at, id)` and the optional opaque cursor continues strictly after the raw SQL TEXT
 * keys of the last processed row, so malformed rows can never pin the scan to the first page. Each
 * call executes one bounded query and one bounded processing pass (no internal loops over pages).
 * A short or empty page returns `nextCursor: null` and `wrap: true`; the sweep caller must wrap to
 * the first page on its next call and persist the cursor durably at registration so consecutive
 * ticks advance instead of restarting at page one.
 *
 * In-flight rows are reconciled directly without queue send; claimed rows are re-leased and
 * re-enqueued only while attempts remain.
 */
export async function recoverExpiredResearchAssessmentsPage(
  input: RecoverExpiredResearchAssessmentsPageInput,
  deps: ResearchAssessmentRecoveryDeps,
): Promise<ResearchAssessmentRecoveryPage> {
  const limit = input.limit ?? RESEARCH_ASSESSMENT_RECOVERY_BATCH;
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > RESEARCH_ASSESSMENT_RECOVERY_MAX_BATCH
  ) {
    throw new RangeError(
      `limit must be an integer between 1 and ${RESEARCH_ASSESSMENT_RECOVERY_MAX_BATCH}`,
    );
  }
  const cursor = parseCursor(input.cursor);
  const initialNowMs = readNow(deps);
  const nowIso = isoInstant(initialNowMs);
  const stageGlob = `${RESEARCH_ASSESSMENT_STAGE_PREFIX}*`;
  const occurrenceGlob = `${RESEARCH_ASSESSMENT_OCCURRENCE_PREFIX}*`;
  const candidates = cursor
    ? await input.database
        .prepare(
          `SELECT r.id, r.job_id AS jobId, r.definition_revision AS definitionRevision,
                  r.definition_json AS definitionJson, r.occurrence_key AS occurrenceKey,
                  r.stage, r.outcome, r.lease_owner AS leaseOwner,
                  r.lease_expires_at AS leaseExpiresAt, r.attempt, r.updated_at AS updatedAt
             FROM content_job_runs r
            WHERE r.outcome = 'running'
              AND (r.lease_expires_at IS NULL OR r.lease_expires_at <= ?1)
              AND (r.stage GLOB ?2 OR r.occurrence_key GLOB ?3)
              AND (r.updated_at > ?4 OR (r.updated_at = ?4 AND r.id > ?5))
            ORDER BY r.updated_at, r.id
            LIMIT ?6`,
        )
        .bind(nowIso, stageGlob, occurrenceGlob, cursor.updatedAt, cursor.runId, limit)
        .all<ExpiredCandidate>()
    : await input.database
        .prepare(
          `SELECT r.id, r.job_id AS jobId, r.definition_revision AS definitionRevision,
                  r.definition_json AS definitionJson, r.occurrence_key AS occurrenceKey,
                  r.stage, r.outcome, r.lease_owner AS leaseOwner,
                  r.lease_expires_at AS leaseExpiresAt, r.attempt, r.updated_at AS updatedAt
             FROM content_job_runs r
            WHERE r.outcome = 'running'
              AND (r.lease_expires_at IS NULL OR r.lease_expires_at <= ?1)
              AND (r.stage GLOB ?2 OR r.occurrence_key GLOB ?3)
            ORDER BY r.updated_at, r.id
            LIMIT ?4`,
        )
        .bind(nowIso, stageGlob, occurrenceGlob, limit)
        .all<ExpiredCandidate>();

  const rows = candidates.results;
  const outcomes: ResearchAssessmentRecoveryOutcome[] = [];
  for (const candidate of rows) {
    try {
      outcomes.push(await recoverOne(input.database, candidate, deps));
    } catch {
      outcomes.push(skip(candidate, "persist_failed"));
    }
  }
  const last = rows[rows.length - 1];
  const fullPage = rows.length === limit;
  return {
    outcomes,
    nextCursor: fullPage && last ? encodeCursor(last.updatedAt, last.id) : null,
    wrap: !fullPage,
  };
}

/**
 * Compatibility first-page helper. Returns the outcomes for the first bounded page only; sweep
 * callers that must advance past malformed pages should use `recoverExpiredResearchAssessmentsPage`
 * and persist its cursor.
 */
export async function recoverExpiredResearchAssessments(
  input: RecoverExpiredResearchAssessmentsInput,
  deps: ResearchAssessmentRecoveryDeps,
): Promise<ResearchAssessmentRecoveryOutcome[]> {
  const page = await recoverExpiredResearchAssessmentsPage(input, deps);
  return page.outcomes;
}
