import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

import {
  claimManualOccurrence,
  createContentJob,
  queueMessage,
  recoverExpiredExecutions,
  type ContentJob,
  type ContentJobMessage,
  type ContentJobSend,
} from "@/lib/content-jobs";
import { isoInstant } from "@/lib/content-job-schedule";
import {
  RESEARCH_ASSESSMENT_CLAIMED_STAGE,
  RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
  RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
  RESEARCH_ASSESSMENT_LEASE_MS,
  RESEARCH_ASSESSMENT_RECONCILIATION_REASON_CODE,
  RESEARCH_ASSESSMENT_RECONCILIATION_STAGE,
  RESEARCH_ASSESSMENT_RESULT_SCHEMA,
  admitResearchAssessmentRun,
  beginResearchAssessmentAttempt,
  readResearchAssessmentRunForCustomer,
  recordResearchAssessmentResult,
  type AdmitResearchAssessmentRunInput,
  type ResearchAssessmentProviderAssignment,
} from "@/lib/content-job-research-assessment";
import {
  RESEARCH_ASSESSMENT_MAX_ATTEMPTS,
  RESEARCH_ASSESSMENT_RECOVERY_BATCH,
  RESEARCH_ASSESSMENT_RECOVERY_EXHAUSTED_REASON_CODE,
  RESEARCH_ASSESSMENT_RECOVERY_MAX_BATCH,
  recoverExpiredResearchAssessments,
  recoverExpiredResearchAssessmentsPage,
  type ResearchAssessmentRecoveryOutcome,
} from "@/lib/content-job-research-assessment-recovery";
import { executeResearchAssessmentRun } from "@/lib/content-job-research-assessment-executor";
import {
  RESEARCH_ASSESSMENT_JOB_SUMMARY_STATUSES,
  readResearchAssessmentJobSummary,
} from "@/lib/content-job-research-assessment-summary";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

const ADDITIVE_SQL = readFileSync(
  fileURLToPath(new URL("./fixtures/research-assessment-run-columns.sql", import.meta.url)),
  "utf8",
);
const TENANT = "t_api_fixture";
const OTHER_TENANT = "other_tenant";
const SITE = "s_api_fixture";
const OTHER_SITE = "s_other_site";
const NOW_MS = Date.parse("2027-04-05T10:00:00Z");
const LEASE_EXPIRED_MS = NOW_MS + RESEARCH_ASSESSMENT_LEASE_MS + 1;
const RECOVERY_NOW_MS = LEASE_EXPIRED_MS + 30_000;
const ASSIGNMENT_DIGEST = `sha256:${"a".repeat(64)}`;
const PROVIDER_ASSIGNMENT: ResearchAssessmentProviderAssignment = {
  assignmentId: "post_api_fixture_independent",
  tenantId: TENANT,
  siteId: SITE,
  runId: "run_api_fixture_findings_independent_provenance",
  profileId: "p_cinderport_desk",
  profileRevision: 4,
  profileHash: "sha256:a1c07953f5df8cab7a662e75146056db112353fd48c48898be85f3ef4ed427d9",
  topicIdentity: "cinderport:inner-harbour-berthing-fees:2027",
};

function assessmentDatabase(): ReturnType<typeof testDatabase> {
  const fixture = testDatabase();
  fixture.sqlite.exec(ADDITIVE_SQL);
  seedTenant(fixture.sqlite, TENANT, SITE);
  seedTenant(fixture.sqlite, OTHER_TENANT, OTHER_SITE);
  return fixture;
}

function plainDatabase(): ReturnType<typeof testDatabase> {
  const fixture = testDatabase();
  seedTenant(fixture.sqlite, TENANT, SITE);
  seedTenant(fixture.sqlite, OTHER_TENANT, OTHER_SITE);
  return fixture;
}

async function createManualJob(
  database: ReturnType<typeof testDatabase>["database"],
  overrides: {
    customerId?: string;
    instruction?: string;
    destinationRef?: string;
  } = {},
): Promise<ContentJob> {
  const customerId = overrides.customerId ?? TENANT;
  const destinationRef =
    overrides.destinationRef ?? (customerId === TENANT ? SITE : OTHER_SITE);
  return createContentJob(
    database,
    {
      customerId,
      contentKind: "article",
      instruction: overrides.instruction ?? "Write the fixture assessment article.",
      subject: "Cinderport inner harbour berthing fees",
      locales: ["en"],
      destinationRef,
      target: null,
      schedule: null,
      delivery: "draft",
      createdBy: "fixture-owner",
    },
    NOW_MS,
  );
}

function admissionInput(
  job: ContentJob,
  overrides: {
    requestId?: string;
    leaseOwner?: string;
  } = {},
): AdmitResearchAssessmentRunInput {
  const siteId = job.destinationRef;
  return {
    requestId: overrides.requestId ?? "req-recovery-001",
    ownerId: job.customerId,
    jobId: job.id,
    definitionRevision: job.revision,
    siteId,
    leaseOwner: overrides.leaseOwner ?? "assessment-owner-1",
    providerAssignment: {
      ...PROVIDER_ASSIGNMENT,
      tenantId: job.customerId,
      siteId,
    },
    assignmentDigest: ASSIGNMENT_DIGEST,
  };
}

async function admitClaimed(
  database: ReturnType<typeof testDatabase>["database"],
  job: ContentJob,
  requestId: string,
  leaseOwner = `assessment-owner-${requestId}`,
) {
  const admitted = await admitResearchAssessmentRun(
    database,
    admissionInput(job, { requestId, leaseOwner }),
    NOW_MS,
  );
  return admitted.record;
}

async function beginRun(
  database: ReturnType<typeof testDatabase>["database"],
  job: ContentJob,
  runId: string,
  leaseOwner: string,
  leaseExpiresAt: string,
  nowMs = NOW_MS,
) {
  return beginResearchAssessmentAttempt(
    database,
    {
      customerId: job.customerId,
      jobId: job.id,
      runId,
      leaseOwner,
      attempt: 1,
      leaseExpiresAt,
    },
    () => (nowMs),
  );
}

function throwingExecutorDeps() {
  return {
    provider: {
      readCompletedRunForEditorial: vi.fn(async () => {
        throw new Error("provider must not be called");
      }),
    },
    editorial: {
      assess: vi.fn(async () => {
        throw new Error("editorial must not be called");
      }),
    },
    trustedReads: {
      readAssignmentMapping: vi.fn(async () => {
        throw new Error("trusted read must not be called");
      }),
      readProviderReadReceipt: vi.fn(async () => {
        throw new Error("trusted read must not be called");
      }),
    },
    now: () => RECOVERY_NOW_MS,
  };
}

describe("isolated bounded research-assessment recovery service", () => {
  it("requeues an expired never-started claimed run with one atomic CAS and trusted stored intent, fencing the late original", async () => {
    const { database, sqlite } = assessmentDatabase();
    const job = await createManualJob(database);
    const admitted = await admitClaimed(database, job, "req-requeue");
    const sent: ContentJobMessage[] = [];
    const send: ContentJobSend = async (message) => {
      sent.push(message);
    };

    const outcomes = await recoverExpiredResearchAssessments(
      { database },
      { send, now: () => LEASE_EXPIRED_MS },
    );
    expect(outcomes).toHaveLength(1);
    const outcome = outcomes[0]!;
    expect(outcome.state).toBe("requeued");
    if (outcome.state !== "requeued") return;
    expect(outcome.record.run).toMatchObject({
      id: admitted.run.id,
      stage: RESEARCH_ASSESSMENT_CLAIMED_STAGE,
      outcome: "running",
      attempt: 2,
      leaseOwner: outcome.leaseOwner,
      leaseExpiresAt: isoInstant(LEASE_EXPIRED_MS + RESEARCH_ASSESSMENT_LEASE_MS),
    });
    expect(outcome.leaseOwner).toMatch(/^recover:/);
    expect(outcome.record.intent).toEqual(admitted.intent);
    expect(outcome.record.dispatch).toBeNull();
    expect(outcome.record.result).toBeNull();
    expect(sent).toEqual([outcome.message]);
    expect(sent[0]).toEqual({
      kind: "content-job",
      version: 1,
      executionId: admitted.run.id,
      definitionRevision: admitted.run.definitionRevision,
      leaseOwner: outcome.leaseOwner,
    });

    // The original delivery sees the rotated lease and makes zero external/trusted calls.
    const lateOriginal = await executeResearchAssessmentRun(
      {
        database,
        customerId: TENANT,
        message: queueMessage(admitted.run, "assessment-owner-req-requeue"),
      },
      throwingExecutorDeps(),
    );
    expect(lateOriginal).toEqual({ state: "rejected", reason: "lease_mismatch" });

    // The stale original completion is also rejected and the rotated row remains intact.
    expect(
      await recordResearchAssessmentResult(
        database,
        {
          customerId: TENANT,
          jobId: job.id,
          runId: admitted.run.id,
          leaseOwner: "assessment-owner-req-requeue",
          attempt: 1,
          leaseExpiresAt: isoInstant(NOW_MS + RESEARCH_ASSESSMENT_LEASE_MS),
          result: {
            schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
            decision: "skip",
            reason: "skip_coverage_current",
          },
        },
        () => (RECOVERY_NOW_MS),
      ),
    ).toEqual({ state: "rejected", reason: "stage_mismatch" });
    expect(
      await readResearchAssessmentRunForCustomer(database, TENANT, job.id, admitted.run.id),
    ).toEqual(outcome.record);
    expect(
      sqlite.prepare("SELECT outcome, lease_owner FROM content_job_runs WHERE id = ?").get(admitted.run.id),
    ).toEqual({ outcome: "running", lease_owner: outcome.leaseOwner });
  });

  it("keeps candidate scanning bounded and writes a truthful terminal failure when claimed recovery attempts are exhausted without sending", async () => {
    const { database } = assessmentDatabase();
    const jobA = await createManualJob(database, { instruction: "Bounded A" });
    const jobB = await createManualJob(database, { instruction: "Bounded B" });
    const runA = await admitClaimed(database, jobA, "req-bound-a");
    const runB = await admitClaimed(database, jobB, "req-bound-b");
    const sent: ContentJobMessage[] = [];
    const send: ContentJobSend = async (message) => {
      sent.push(message);
    };

    const firstPage = await recoverExpiredResearchAssessments(
      { database, limit: 1 },
      { send, now: () => LEASE_EXPIRED_MS },
    );
    expect(firstPage).toHaveLength(1);
    expect(firstPage[0]!.state).toBe("requeued");
    expect(sent).toHaveLength(1);
    const secondPage = await recoverExpiredResearchAssessments(
      { database, limit: 1 },
      { send, now: () => LEASE_EXPIRED_MS },
    );
    expect(secondPage).toHaveLength(1);
    expect(secondPage[0]!.state).toBe("requeued");
    expect(sent).toHaveLength(2);
    expect(new Set(sent.map((message) => message.executionId))).toEqual(
      new Set([runA.run.id, runB.run.id]),
    );
    expect(await recoverExpiredResearchAssessments({ database }, { send, now: () => LEASE_EXPIRED_MS })).toEqual([]);
    await expect(
      recoverExpiredResearchAssessments({ database, limit: 0 }, { send, now: () => LEASE_EXPIRED_MS }),
    ).rejects.toThrow(RangeError);
    await expect(
      recoverExpiredResearchAssessments(
        { database, limit: RESEARCH_ASSESSMENT_RECOVERY_MAX_BATCH + 1 },
        { send, now: () => LEASE_EXPIRED_MS },
      ),
    ).rejects.toThrow(RangeError);
    expect(RESEARCH_ASSESSMENT_RECOVERY_BATCH).toBeLessThanOrEqual(
      RESEARCH_ASSESSMENT_RECOVERY_MAX_BATCH,
    );

    // Exhaustion is a truthful terminal failed state, never succeeded/held/draft or sent.
    const exhaustedJob = await createManualJob(database, { instruction: "Exhausted" });
    const exhaustedRun = await admitClaimed(database, exhaustedJob, "req-exhausted");
    database.sqlite
      .prepare("UPDATE content_job_runs SET attempt = ? WHERE id = ?")
      .run(RESEARCH_ASSESSMENT_MAX_ATTEMPTS, exhaustedRun.run.id);
    sent.length = 0;
    const exhaustedOutcomes = await recoverExpiredResearchAssessments(
      { database },
      { send, now: () => LEASE_EXPIRED_MS },
    );
    const exhausted = exhaustedOutcomes.find((entry) => entry.runId === exhaustedRun.run.id);
    expect(exhausted?.state).toBe("exhausted");
    if (!exhausted || exhausted.state !== "exhausted") return;
    expect(sent).toEqual([]);
    expect(exhausted.record).toMatchObject({
      run: {
        id: exhaustedRun.run.id,
        stage: RESEARCH_ASSESSMENT_CLAIMED_STAGE,
        outcome: "failed",
        reasonCode: RESEARCH_ASSESSMENT_RECOVERY_EXHAUSTED_REASON_CODE,
        attempt: RESEARCH_ASSESSMENT_MAX_ATTEMPTS,
        leaseOwner: null,
        leaseExpiresAt: null,
        finishedAt: isoInstant(LEASE_EXPIRED_MS),
      },
      dispatch: null,
      result: null,
    });
    expect(exhausted.record.run.reasonDetail).toContain("No generation, approval or delivery");
    expect(exhausted.record.intent).toEqual(exhaustedRun.intent);
    expect(
      await executeResearchAssessmentRun(
        {
          database,
          customerId: TENANT,
          message: queueMessage(exhaustedRun.run, "assessment-owner-req-exhausted"),
        },
        throwingExecutorDeps(),
      ),
    ).toEqual({ state: "rejected", reason: "terminal" });
  });

  it("handles lost queue acknowledgements through the existing assessment dispatch fence without overwriting begun work", async () => {
    const { database } = assessmentDatabase();
    const failedJob = await createManualJob(database, { instruction: "Lost ack before begin" });
    const failedRun = await admitClaimed(database, failedJob, "req-lost-before");
    const sentBefore: ContentJobMessage[] = [];
    const failedOutcomes = await recoverExpiredResearchAssessments(
      { database },
      {
        send: async (message) => {
          sentBefore.push(message);
          throw new Error("queue unavailable");
        },
        now: () => LEASE_EXPIRED_MS,
      },
    );
    expect(sentBefore).toHaveLength(1);
    const failed = failedOutcomes[0]!;
    expect(failed.state).toBe("dispatch_failed");
    if (failed.state !== "dispatch_failed") return;
    expect(failed.record).toMatchObject({
      run: {
        id: failedRun.run.id,
        stage: RESEARCH_ASSESSMENT_CLAIMED_STAGE,
        outcome: "held",
        reasonCode: "queue_unavailable",
        attempt: 2,
        leaseOwner: null,
        leaseExpiresAt: null,
        finishedAt: isoInstant(LEASE_EXPIRED_MS),
      },
      dispatch: null,
      result: null,
    });
    expect(
      await executeResearchAssessmentRun(
        { database, customerId: TENANT, message: sentBefore[0]! },
        throwingExecutorDeps(),
      ),
    ).toEqual({ state: "rejected", reason: "terminal" });

    // A send that begins work and then loses its acknowledgement must preserve the begun row.
    const begunJob = await createManualJob(database, { instruction: "Lost ack after begin" });
    const begunRun = await admitClaimed(database, begunJob, "req-lost-after");
    const sentAfter: ContentJobMessage[] = [];
    const afterOutcomes = await recoverExpiredResearchAssessments(
      { database },
      {
        send: async (message) => {
          sentAfter.push(message);
          const begun = await beginResearchAssessmentAttempt(
            database,
            {
              customerId: TENANT,
              jobId: begunJob.id,
              runId: message.executionId,
              leaseOwner: message.leaseOwner,
              attempt: 2,
              leaseExpiresAt: isoInstant(LEASE_EXPIRED_MS + RESEARCH_ASSESSMENT_LEASE_MS),
            },
            () => (LEASE_EXPIRED_MS),
          );
          expect(begun.state).toBe("started");
          throw new Error("queue acknowledgement lost after begin");
        },
        now: () => LEASE_EXPIRED_MS,
      },
    );
    expect(sentAfter).toHaveLength(1);
    const unconfirmed = afterOutcomes[0]!;
    expect(unconfirmed.state).toBe("requeue_unconfirmed");
    if (unconfirmed.state !== "requeue_unconfirmed") return;
    expect(unconfirmed.record).toMatchObject({
      run: {
        id: begunRun.run.id,
        stage: RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
        outcome: "running",
        attempt: 2,
        leaseOwner: unconfirmed.leaseOwner,
        leaseExpiresAt: unconfirmed.leaseExpiresAt,
      },
      dispatch: {
        schemaVersion: RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
        leaseOwner: unconfirmed.leaseOwner,
        attempt: 2,
        leaseExpiresAt: unconfirmed.leaseExpiresAt,
      },
      result: null,
    });
    expect(
      await readResearchAssessmentRunForCustomer(database, TENANT, begunJob.id, begunRun.run.id),
    ).toEqual(unconfirmed.record);

    // A send that begins and completes work before losing its acknowledgement is also preserved.
    const completedJob = await createManualJob(database, { instruction: "Lost ack after complete" });
    const completedRun = await admitClaimed(database, completedJob, "req-lost-complete");
    const sentComplete: ContentJobMessage[] = [];
    const completeOutcomes = await recoverExpiredResearchAssessments(
      { database },
      {
        send: async (message) => {
          sentComplete.push(message);
          const begun = await beginResearchAssessmentAttempt(
            database,
            {
              customerId: TENANT,
              jobId: completedJob.id,
              runId: message.executionId,
              leaseOwner: message.leaseOwner,
              attempt: 2,
              leaseExpiresAt: isoInstant(LEASE_EXPIRED_MS + RESEARCH_ASSESSMENT_LEASE_MS),
            },
            () => (LEASE_EXPIRED_MS),
          );
          expect(begun.state).toBe("started");
          const recorded = await recordResearchAssessmentResult(
            database,
            {
              customerId: TENANT,
              jobId: completedJob.id,
              runId: message.executionId,
              leaseOwner: message.leaseOwner,
              attempt: 2,
              leaseExpiresAt: isoInstant(LEASE_EXPIRED_MS + RESEARCH_ASSESSMENT_LEASE_MS),
              result: {
                schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
                decision: "skip",
                reason: "skip_coverage_current",
              },
            },
            () => (LEASE_EXPIRED_MS),
          );
          expect(recorded.state).toBe("recorded");
          throw new Error("queue acknowledgement lost after completion");
        },
        now: () => LEASE_EXPIRED_MS,
      },
    );
    expect(sentComplete).toHaveLength(1);
    const completeUnconfirmed = completeOutcomes[0]!;
    expect(completeUnconfirmed.state).toBe("requeue_unconfirmed");
    if (completeUnconfirmed.state !== "requeue_unconfirmed") return;
    expect(completeUnconfirmed.record).toMatchObject({
      run: { id: completedRun.run.id, outcome: "held", reasonCode: "research_assessment_result_recorded" },
      result: { schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA, decision: "skip", reason: "skip_coverage_current" },
    });
    expect(
      await readResearchAssessmentRunForCustomer(database, TENANT, completedJob.id, completedRun.run.id),
    ).toEqual(completeUnconfirmed.record);
  });

  it("reconciles an expired inflight run directly with fresh recovery credentials and no send, external call or result", async () => {
    const { database } = assessmentDatabase();
    const job = await createManualJob(database, { instruction: "Inflight recovery" });
    const admitted = await admitClaimed(database, job, "req-inflight");
    const begun = await beginRun(
      database,
      job,
      admitted.run.id,
      "assessment-owner-req-inflight",
      isoInstant(NOW_MS + RESEARCH_ASSESSMENT_LEASE_MS),
    );
    expect(begun.state).toBe("started");
    if (begun.state !== "started") return;
    const send = vi.fn(async () => {
      throw new Error("inflight recovery must not enqueue");
    });

    const outcomes = await recoverExpiredResearchAssessments(
      { database },
      { send, now: () => LEASE_EXPIRED_MS },
    );
    expect(send).not.toHaveBeenCalled();
    expect(outcomes).toHaveLength(1);
    const outcome = outcomes[0]!;
    expect(outcome.state).toBe("reconciled");
    if (outcome.state !== "reconciled") return;
    expect(outcome.recoveryLease.leaseOwner).toMatch(/^recover:/);
    expect(outcome.recoveryLease.attempt).toBe(2);
    expect(outcome.record).toMatchObject({
      run: {
        id: admitted.run.id,
        stage: RESEARCH_ASSESSMENT_RECONCILIATION_STAGE,
        outcome: "held",
        reasonCode: RESEARCH_ASSESSMENT_RECONCILIATION_REASON_CODE,
        attempt: 2,
        leaseOwner: null,
        leaseExpiresAt: null,
        finishedAt: isoInstant(LEASE_EXPIRED_MS),
      },
      dispatch: begun.record.dispatch,
      result: null,
    });
    expect(outcome.record.intent).toEqual(admitted.intent);
    expect(await readResearchAssessmentRunForCustomer(database, OTHER_TENANT, job.id, admitted.run.id)).toBeNull();

    // Late original delivery and completion make zero external calls and cannot change terminal state.
    const lateOriginal = await executeResearchAssessmentRun(
      {
        database,
        customerId: TENANT,
        message: queueMessage(admitted.run, "assessment-owner-req-inflight"),
      },
      throwingExecutorDeps(),
    );
    expect(lateOriginal).toEqual({ state: "rejected", reason: "terminal" });
    expect(
      await recordResearchAssessmentResult(
        database,
        {
          customerId: TENANT,
          jobId: job.id,
          runId: admitted.run.id,
          leaseOwner: "assessment-owner-req-inflight",
          attempt: 1,
          leaseExpiresAt: isoInstant(NOW_MS + RESEARCH_ASSESSMENT_LEASE_MS),
          result: {
            schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
            decision: "skip",
            reason: "skip_coverage_current",
          },
        },
        () => (RECOVERY_NOW_MS),
      ),
    ).toEqual({ state: "rejected", reason: "already_terminal" });
    expect(
      await readResearchAssessmentRunForCustomer(database, TENANT, job.id, admitted.run.id),
    ).toEqual(outcome.record);

    const summary = await readResearchAssessmentJobSummary(
      database,
      TENANT,
      job.id,
      admitted.run.id,
      () => RECOVERY_NOW_MS,
    );
    expect(summary).toMatchObject({ state: "available", summary: { status: "reconciliation_required" } });
    if (summary.state === "available") {
      expect(RESEARCH_ASSESSMENT_JOB_SUMMARY_STATUSES).toContain(summary.summary.status);
    }
  });

  it("lets only one concurrent sweep win the expired-lease CAS for claimed and inflight rows", async () => {
    const { database } = assessmentDatabase();
    const claimedJob = await createManualJob(database, { instruction: "Concurrent claimed" });
    const claimedRun = await admitClaimed(database, claimedJob, "req-concurrent-claimed");
    const sent: ContentJobMessage[] = [];
    const send: ContentJobSend = async (message) => {
      sent.push(message);
    };
    const claimedSweeps = await Promise.all([
      recoverExpiredResearchAssessments({ database }, { send, now: () => LEASE_EXPIRED_MS }),
      recoverExpiredResearchAssessments({ database }, { send, now: () => LEASE_EXPIRED_MS }),
    ]);
    const claimedOutcomes = claimedSweeps.flat();
    expect(claimedOutcomes.filter((entry) => entry.state === "requeued")).toHaveLength(1);
    expect(claimedOutcomes.filter((entry) => entry.state === "skipped")).toEqual([
      expect.objectContaining({ runId: claimedRun.run.id, state: "skipped", reason: "fence_lost" }),
    ]);
    expect(sent).toHaveLength(1);
    expect(
      (await readResearchAssessmentRunForCustomer(database, TENANT, claimedJob.id, claimedRun.run.id))
        ?.run.attempt,
    ).toBe(2);

    const inflightJob = await createManualJob(database, { instruction: "Concurrent inflight" });
    const inflightAdmitted = await admitClaimed(database, inflightJob, "req-concurrent-inflight");
    const begun = await beginRun(
      database,
      inflightJob,
      inflightAdmitted.run.id,
      "assessment-owner-req-concurrent-inflight",
      isoInstant(NOW_MS + RESEARCH_ASSESSMENT_LEASE_MS),
    );
    expect(begun.state).toBe("started");
    if (begun.state !== "started") return;
    const inflightSend = vi.fn(async () => undefined);
    const inflightSweeps = await Promise.all([
      recoverExpiredResearchAssessments(
        { database },
        { send: inflightSend, now: () => RECOVERY_NOW_MS },
      ),
      recoverExpiredResearchAssessments(
        { database },
        { send: inflightSend, now: () => RECOVERY_NOW_MS },
      ),
    ]);
    const inflightOutcomes = inflightSweeps.flat();
    expect(inflightOutcomes.filter((entry) => entry.state === "reconciled")).toHaveLength(1);
    expect(inflightOutcomes.filter((entry) => entry.state === "skipped")).toEqual([
      expect.objectContaining({
        runId: inflightAdmitted.run.id,
        state: "skipped",
        reason: "fence_lost",
      }),
    ]);
    expect(inflightSend).not.toHaveBeenCalled();
    expect(
      await readResearchAssessmentRunForCustomer(database, TENANT, inflightJob.id, inflightAdmitted.run.id),
    ).toMatchObject({
      run: {
        stage: RESEARCH_ASSESSMENT_RECONCILIATION_STAGE,
        outcome: "held",
        attempt: 2,
        leaseOwner: null,
      },
    });
  });

  it("recovers from a crash after lease rotation for both claimed and inflight rows on the next bounded sweep", async () => {
    const { database } = assessmentDatabase();
    const claimedJob = await createManualJob(database, { instruction: "Crash after claimed rotation" });
    const claimedRun = await admitClaimed(database, claimedJob, "req-crash-claimed");
    const sent: ContentJobMessage[] = [];
    const send: ContentJobSend = async (message) => {
      sent.push(message);
    };
    const rotations: string[] = [];
    const crashedClaimed = await recoverExpiredResearchAssessments(
      { database },
      {
        send,
        now: () => LEASE_EXPIRED_MS,
        afterLeaseRotation: ({ stage, leaseOwner }) => {
          rotations.push(stage);
          if (stage === "claimed") throw new Error("simulated crash after claimed rotation");
          expect(leaseOwner).toMatch(/^recover:/);
        },
      },
    );
    expect(rotations).toEqual(["claimed"]);
    expect(sent).toEqual([]);
    expect(crashedClaimed).toEqual([
      expect.objectContaining({ runId: claimedRun.run.id, state: "skipped", reason: "persist_failed" }),
    ]);
    const afterCrash = await readResearchAssessmentRunForCustomer(
      database,
      TENANT,
      claimedJob.id,
      claimedRun.run.id,
    );
    expect(afterCrash).toMatchObject({
      run: {
        stage: RESEARCH_ASSESSMENT_CLAIMED_STAGE,
        outcome: "running",
        attempt: 2,
      },
      dispatch: null,
      result: null,
    });
    const crashLeaseExpiry = afterCrash?.run.leaseExpiresAt ?? "";
    const nextSweepAt = Date.parse(crashLeaseExpiry) + 1;
    expect(nextSweepAt).toBeGreaterThan(RECOVERY_NOW_MS);
    const second = await recoverExpiredResearchAssessments(
      { database },
      { send, now: () => nextSweepAt },
    );
    const recoveredClaimed = second.find((entry) => entry.runId === claimedRun.run.id);
    expect(recoveredClaimed?.state).toBe("requeued");
    if (recoveredClaimed?.state === "requeued") {
      expect(recoveredClaimed.attempt).toBe(3);
      expect(sent).toHaveLength(1);
    }

    const inflightJob = await createManualJob(database, { instruction: "Crash after inflight rotation" });
    const inflightAdmitted = await admitClaimed(database, inflightJob, "req-crash-inflight");
    const begun = await beginRun(
      database,
      inflightJob,
      inflightAdmitted.run.id,
      "assessment-owner-req-crash-inflight",
      isoInstant(NOW_MS + RESEARCH_ASSESSMENT_LEASE_MS),
    );
    expect(begun.state).toBe("started");
    if (begun.state !== "started") return;
    const inflightSend = vi.fn(async () => undefined);
    const crashedInflight = await recoverExpiredResearchAssessments(
      { database },
      {
        send: inflightSend,
        now: () => LEASE_EXPIRED_MS,
        afterLeaseRotation: ({ stage }) => {
          if (stage === "inflight") throw new Error("simulated crash after inflight rotation");
        },
      },
    );
    expect(inflightSend).not.toHaveBeenCalled();
    expect(crashedInflight).toEqual([
      expect.objectContaining({
        runId: inflightAdmitted.run.id,
        state: "skipped",
        reason: "persist_failed",
      }),
    ]);
    const reLeased = await readResearchAssessmentRunForCustomer(
      database,
      TENANT,
      inflightJob.id,
      inflightAdmitted.run.id,
    );
    expect(reLeased).toMatchObject({
      run: {
        stage: RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
        outcome: "running",
        attempt: 2,
        leaseOwner: expect.stringMatching(/^recover:/),
      },
      dispatch: begun.record.dispatch,
      result: null,
    });
    const summaryPending = await readResearchAssessmentJobSummary(
      database,
      TENANT,
      inflightJob.id,
      inflightAdmitted.run.id,
      () => (Date.parse(reLeased?.run.leaseExpiresAt ?? "") || 0) + 1,
    );
    expect(summaryPending).toMatchObject({
      state: "available",
      summary: { status: "reconciliation_required" },
    });
    const reLeaseExpiryMs = Date.parse(reLeased?.run.leaseExpiresAt ?? "");
    expect(Number.isFinite(reLeaseExpiryMs)).toBe(true);
    const reconciled = await recoverExpiredResearchAssessments(
      { database },
      { send: inflightSend, now: () => reLeaseExpiryMs + 1 },
    );
    expect(inflightSend).not.toHaveBeenCalled();
    const final = reconciled.find((entry) => entry.runId === inflightAdmitted.run.id);
    expect(final?.state).toBe("reconciled");
    if (final?.state !== "reconciled") return;
    expect(final.record.run).toMatchObject({
      stage: RESEARCH_ASSESSMENT_RECONCILIATION_STAGE,
      outcome: "held",
      attempt: 3,
      leaseOwner: null,
      leaseExpiresAt: null,
    });
  });

  it("fails closed on malformed markers, invalid stored intent/binding/lease and leaves ordinary/pre-migration runs untouched", async () => {
    const { database, sqlite } = assessmentDatabase();
    const testJob = await createManualJob(database, { instruction: "Malformed cases" });
    const good = await admitClaimed(database, testJob, "req-good");

    // Invalid intent JSON (disposable test drops only the local fixture trigger).
    const badIntentJob = await createManualJob(database, { instruction: "Bad intent" });
    const badIntent = await admitClaimed(database, badIntentJob, "req-bad-intent");
    sqlite.exec("DROP TRIGGER content_job_runs_research_assessment_intent_immutable");
    sqlite
      .prepare("UPDATE content_job_runs SET research_assessment_intent_json = ? WHERE id = ?")
      .run('{"schemaVersion":"not-an-assessment-intent"}', badIntent.run.id);

    // Frozen definition binding drift: owner token differs from the stored job/tenant.
    const badBindingJob = await createManualJob(database, { instruction: "Bad binding" });
    const badBinding = await admitClaimed(database, badBindingJob, "req-bad-binding");
    const driftedDefinition = JSON.parse(badBinding.run.definitionJson) as Record<string, unknown>;
    driftedDefinition.customerId = OTHER_TENANT;
    sqlite
      .prepare("UPDATE content_job_runs SET definition_json = ? WHERE id = ?")
      .run(JSON.stringify(driftedDefinition), badBinding.run.id);

    // Malformed lease snapshot (missing owner) is expired by timestamp but not recoverable.
    const badLeaseJob = await createManualJob(database, { instruction: "Bad lease" });
    const badLease = await admitClaimed(database, badLeaseJob, "req-bad-lease");
    sqlite
      .prepare("UPDATE content_job_runs SET lease_owner = NULL WHERE id = ?")
      .run(badLease.run.id);

    const malformedSend = vi.fn(async () => undefined);
    const malformedOutcomes = await recoverExpiredResearchAssessments(
      { database },
      { send: malformedSend, now: () => LEASE_EXPIRED_MS },
    );
    expect(malformedSend).toHaveBeenCalledTimes(1);
    expect(malformedSend).toHaveBeenCalledWith(
      expect.objectContaining({ executionId: good.run.id }),
    );
    const outcomeById = new Map(malformedOutcomes.map((entry) => [entry.runId, entry]));
    expect(outcomeById.get(badIntent.run.id)).toMatchObject({ state: "skipped", reason: "invalid_intent" });
    expect(outcomeById.get(badBinding.run.id)).toMatchObject({ state: "skipped", reason: "invalid_intent" });
    expect(outcomeById.get(badLease.run.id)).toMatchObject({ state: "skipped", reason: "invalid_lease" });
    expect(outcomeById.get(good.run.id)).toMatchObject({ state: "requeued" });
    expect(
      await readResearchAssessmentRunForCustomer(database, TENANT, badIntentJob.id, badIntent.run.id),
    ).toBeNull();
    expect(
      await readResearchAssessmentRunForCustomer(database, TENANT, badBindingJob.id, badBinding.run.id),
    ).toBeNull();
    expect(
      sqlite
        .prepare("SELECT outcome, lease_owner, attempt FROM content_job_runs WHERE id = ?")
        .get(badLease.run.id),
    ).toEqual({ outcome: "running", lease_owner: null, attempt: 1 });

    // Pre-migration database: ordinary runs and conflicting assessment markers are handled without
    // ever querying proposed assessment columns or sending/mutating.
    const plain = plainDatabase();
    const ordinaryJob = await createManualJob(plain.database, { instruction: "Ordinary pre-migration" });
    const ordinaryClaim = await claimManualOccurrence(plain.database, TENANT, ordinaryJob.id, {
      requestId: "ordinary-pre-migration",
      now: NOW_MS,
    });
    expect(ordinaryClaim?.created).toBe(true);
    if (!ordinaryClaim) return;
    plain.sqlite
      .prepare("UPDATE content_job_runs SET lease_expires_at = ? WHERE id = ?")
      .run(isoInstant(LEASE_EXPIRED_MS), ordinaryClaim.run.id);

    const stageOnlyJob = await createManualJob(plain.database, { instruction: "Stage only marker" });
    const stageOnly = await claimManualOccurrence(plain.database, TENANT, stageOnlyJob.id, {
      requestId: "stage-only",
      now: NOW_MS,
    });
    expect(stageOnly?.created).toBe(true);
    if (!stageOnly) return;
    plain.sqlite
      .prepare("UPDATE content_job_runs SET stage = ?, lease_expires_at = ? WHERE id = ?")
      .run(RESEARCH_ASSESSMENT_CLAIMED_STAGE, isoInstant(LEASE_EXPIRED_MS), stageOnly.run.id);

    const occurrenceOnlyJob = await createManualJob(plain.database, {
      instruction: "Occurrence only marker",
    });
    const occurrenceOnly = await claimManualOccurrence(plain.database, TENANT, occurrenceOnlyJob.id, {
      requestId: "occurrence-only",
      now: NOW_MS,
    });
    expect(occurrenceOnly?.created).toBe(true);
    if (!occurrenceOnly) return;
    plain.sqlite
      .prepare("UPDATE content_job_runs SET occurrence_key = ?, lease_expires_at = ? WHERE id = ?")
      .run("research_assessment:forged", isoInstant(LEASE_EXPIRED_MS), occurrenceOnly.run.id);

    const plainSend = vi.fn(async () => undefined);
    const plainOutcomes = await recoverExpiredResearchAssessments(
      { database: plain.database },
      { send: plainSend, now: () => LEASE_EXPIRED_MS },
    );
    expect(plainSend).not.toHaveBeenCalled();
    expect(plainOutcomes).toHaveLength(2);
    expect(new Map(plainOutcomes.map((entry) => [entry.runId, entry]))).toEqual(
      new Map([
        [stageOnly.run.id, { state: "skipped", runId: stageOnly.run.id, reason: "marker_conflict" }],
        [
          occurrenceOnly.run.id,
          { state: "skipped", runId: occurrenceOnly.run.id, reason: "marker_conflict" },
        ],
      ]),
    );
    expect(
      plain.sqlite
        .prepare("SELECT stage, outcome, lease_owner, attempt FROM content_job_runs WHERE id = ?")
        .get(stageOnly.run.id),
    ).toEqual({
      stage: RESEARCH_ASSESSMENT_CLAIMED_STAGE,
      outcome: "running",
      lease_owner: stageOnly.run.leaseOwner,
      attempt: stageOnly.run.attempt,
    });
    expect(
      plain.sqlite
        .prepare("SELECT stage, occurrence_key, lease_owner, attempt FROM content_job_runs WHERE id = ?")
        .get(occurrenceOnly.run.id),
    ).toEqual({
      stage: occurrenceOnly.run.stage,
      occurrence_key: "research_assessment:forged",
      lease_owner: occurrenceOnly.run.leaseOwner,
      attempt: occurrenceOnly.run.attempt,
    });
    expect(
      plain.sqlite
        .prepare("SELECT stage, occurrence_key, lease_owner, attempt, outcome FROM content_job_runs WHERE id = ?")
        .get(ordinaryClaim.run.id),
    ).toEqual({
      stage: ordinaryClaim.run.stage,
      occurrence_key: ordinaryClaim.run.occurrenceKey,
      lease_owner: ordinaryClaim.run.leaseOwner,
      attempt: ordinaryClaim.run.attempt,
      outcome: ordinaryClaim.run.outcome,
    });
    // Generic recovery still owns expired ordinary runs and never touches assessment rows.
    const genericRecovered = await recoverExpiredExecutions(plain.database, LEASE_EXPIRED_MS);
    expect(genericRecovered.map((entry) => entry.run.id)).toEqual([ordinaryClaim.run.id]);
  });

  it("advances bounded keyset pages past a full malformed page to another tenant and wraps to newly inserted earlier rows", async () => {
    const { database, sqlite } = assessmentDatabase();
    const malformedJobA = await createManualJob(database, { instruction: "Malformed page A" });
    const malformedJobB = await createManualJob(database, { instruction: "Malformed page B" });
    const makeMalformed = async (
      job: ContentJob,
      requestId: string,
      stage: string,
      occurrenceKey: string,
      updatedAt: string,
    ): Promise<string> => {
      const claimed = await claimManualOccurrence(database, TENANT, job.id, {
        requestId,
        now: NOW_MS,
      });
      expect(claimed?.created).toBe(true);
      if (!claimed) throw new Error("fixture claim missing");
      sqlite
        .prepare(
          `UPDATE content_job_runs
              SET stage = ?, occurrence_key = ?, lease_expires_at = ?, updated_at = ?
            WHERE id = ?`,
        )
        .run(
          stage,
          occurrenceKey,
          isoInstant(LEASE_EXPIRED_MS),
          updatedAt,
          claimed.run.id,
        );
      return claimed.run.id;
    };
    const malformedA = await makeMalformed(
      malformedJobA,
      "malformed-page-a",
      RESEARCH_ASSESSMENT_CLAIMED_STAGE,
      "manual:malformed-a",
      "2027-04-05T09:00:00Z",
    );
    const malformedB = await makeMalformed(
      malformedJobB,
      "malformed-page-b",
      "claimed",
      "research_assessment:malformed-b",
      "2027-04-05T09:01:00Z",
    );

    const otherJob = await createManualJob(database, {
      customerId: OTHER_TENANT,
      instruction: "Other tenant reached after malformed page",
    });
    const other = await admitClaimed(database, otherJob, "req-other-after-malformed");
    const sent: ContentJobMessage[] = [];
    const send: ContentJobSend = async (message) => {
      sent.push(message);
    };

    // First full page contains only skipped malformed rows, with a keyset cursor after them.
    const firstPage = await recoverExpiredResearchAssessmentsPage(
      { database, limit: 2 },
      { send, now: () => LEASE_EXPIRED_MS },
    );
    expect(firstPage.wrap).toBe(false);
    expect(firstPage.nextCursor).toEqual(expect.any(String));
    expect(firstPage.outcomes).toEqual([
      expect.objectContaining({
        runId: malformedA,
        state: "skipped",
        reason: "marker_conflict",
      }),
      expect.objectContaining({
        runId: malformedB,
        state: "skipped",
        reason: "marker_conflict",
      }),
    ]);
    expect(sent).toEqual([]);
    expect(
      await readResearchAssessmentRunForCustomer(database, OTHER_TENANT, otherJob.id, other.run.id),
    ).toEqual(other);

    // The next call continues strictly after the malformed rows and reaches the other tenant.
    const secondPage = await recoverExpiredResearchAssessmentsPage(
      { database, limit: 2, cursor: firstPage.nextCursor },
      { send, now: () => LEASE_EXPIRED_MS },
    );
    expect(secondPage.wrap).toBe(true);
    expect(secondPage.nextCursor).toBeNull();
    expect(secondPage.outcomes).toEqual([
      expect.objectContaining({
        state: "requeued",
        ownerId: OTHER_TENANT,
        jobId: otherJob.id,
        runId: other.run.id,
      }),
    ]);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.executionId).toBe(other.run.id);

    // A newly inserted run earlier than the old first cursor is reached after wrapping to null.
    const earlyJob = await createManualJob(database, { instruction: "New earlier run after wrap" });
    const early = await admitResearchAssessmentRun(
      database,
      admissionInput(earlyJob, {
        requestId: "req-new-earlier-after-wrap",
        leaseOwner: "early-owner",
      }),
      NOW_MS - 2 * 60 * 60_000,
    );
    expect(early.status).toBe("claimed");
    sent.length = 0;
    const wrappedPage = await recoverExpiredResearchAssessmentsPage(
      { database, limit: 2, cursor: secondPage.nextCursor },
      { send, now: () => LEASE_EXPIRED_MS },
    );
    expect(wrappedPage.wrap).toBe(false);
    expect(wrappedPage.nextCursor).toEqual(expect.any(String));
    expect(wrappedPage.outcomes.map((entry) => entry.runId)).toEqual([
      early.record.run.id,
      malformedA,
    ]);
    expect(wrappedPage.outcomes[0]).toMatchObject({
      state: "requeued",
      runId: early.record.run.id,
    });
    expect(sent.map((message) => message.executionId)).toEqual([early.record.run.id]);

    await expect(
      recoverExpiredResearchAssessmentsPage(
        {
          database,
          cursor: "not-a-recovery-cursor",
        },
        { send, now: () => LEASE_EXPIRED_MS },
      ),
    ).rejects.toThrow(RangeError);
  });

  it("roundtrips an opaque continuation when the page-boundary row has a malformed updated_at and overlong id before a later tenant", async () => {
    const { database, sqlite } = assessmentDatabase();
    const boundaryJob = await createManualJob(database, { instruction: "Malformed boundary keys" });
    const claimed = await claimManualOccurrence(database, TENANT, boundaryJob.id, {
      requestId: "malformed-boundary-keys",
      now: NOW_MS,
    });
    expect(claimed?.created).toBe(true);
    if (!claimed) return;
    const longId = `malformed-boundary-${"x".repeat(300)}`;
    sqlite
      .prepare(
        `UPDATE content_job_runs
            SET id = ?, stage = ?, occurrence_key = ?, lease_expires_at = ?, updated_at = ?
          WHERE id = ?`,
      )
      .run(
        longId,
        RESEARCH_ASSESSMENT_CLAIMED_STAGE,
        "manual:malformed-boundary",
        isoInstant(LEASE_EXPIRED_MS),
        "0000-not-a-date",
        claimed.run.id,
      );

    const laterJob = await createManualJob(database, {
      customerId: OTHER_TENANT,
      instruction: "Later tenant after malformed key boundary",
    });
    const later = await admitClaimed(database, laterJob, "req-later-after-bad-keys");
    const sent: ContentJobMessage[] = [];
    const send: ContentJobSend = async (message) => {
      sent.push(message);
    };

    const firstPage = await recoverExpiredResearchAssessmentsPage(
      { database, limit: 1 },
      { send, now: () => LEASE_EXPIRED_MS },
    );
    expect(firstPage.wrap).toBe(false);
    expect(firstPage.nextCursor).toEqual(expect.any(String));
    expect(firstPage.outcomes).toEqual([
      expect.objectContaining({
        runId: longId,
        state: "skipped",
        reason: "marker_conflict",
      }),
    ]);
    expect(sent).toEqual([]);

    // The malformed timestamp and >120-char id must not make the returned continuation invalid.
    const secondPage = await recoverExpiredResearchAssessmentsPage(
      { database, limit: 2, cursor: firstPage.nextCursor },
      { send, now: () => LEASE_EXPIRED_MS },
    );
    expect(secondPage.wrap).toBe(true);
    expect(secondPage.nextCursor).toBeNull();
    expect(secondPage.outcomes).toEqual([
      expect.objectContaining({
        state: "requeued",
        ownerId: OTHER_TENANT,
        jobId: laterJob.id,
        runId: later.run.id,
      }),
    ]);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.executionId).toBe(later.run.id);

    await expect(
      recoverExpiredResearchAssessmentsPage(
        { database, cursor: JSON.stringify(["0000-not-a-date", longId]) },
        { send, now: () => LEASE_EXPIRED_MS },
      ),
    ).rejects.toThrow(RangeError);
  });

  it("recovers each tenant's assessment only through its own stored binding and never crosses tenant scope", async () => {
    const { database } = assessmentDatabase();
    const jobA = await createManualJob(database, { customerId: TENANT, instruction: "Tenant A" });
    const jobB = await createManualJob(database, {
      customerId: OTHER_TENANT,
      instruction: "Tenant B",
    });
    const runA = await admitClaimed(database, jobA, "req-tenant-a");
    const runB = await admitClaimed(database, jobB, "req-tenant-b");
    const sent: ContentJobMessage[] = [];
    const send: ContentJobSend = async (message) => {
      sent.push(message);
    };

    const outcomes = await recoverExpiredResearchAssessments(
      { database },
      { send, now: () => LEASE_EXPIRED_MS },
    );
    expect(outcomes.map((entry) => entry.state).sort()).toEqual(["requeued", "requeued"]);
    expect(new Set(sent.map((message) => message.executionId))).toEqual(
      new Set([runA.run.id, runB.run.id]),
    );
    const storedA = await readResearchAssessmentRunForCustomer(database, TENANT, jobA.id, runA.run.id);
    const storedB = await readResearchAssessmentRunForCustomer(
      database,
      OTHER_TENANT,
      jobB.id,
      runB.run.id,
    );
    expect(storedA?.intent.ownerId).toBe(TENANT);
    expect(storedB?.intent.ownerId).toBe(OTHER_TENANT);
    expect(await readResearchAssessmentRunForCustomer(database, OTHER_TENANT, jobA.id, runA.run.id)).toBeNull();
    expect(await readResearchAssessmentRunForCustomer(database, TENANT, jobB.id, runB.run.id)).toBeNull();

    // A row whose job ownership changed is not recovered under either tenant.
    const driftedJob = await createManualJob(database, { customerId: TENANT, instruction: "Drift" });
    const drifted = await admitClaimed(database, driftedJob, "req-tenant-drift");
    database.sqlite
      .prepare("UPDATE content_jobs SET customer_id = ? WHERE id = ?")
      .run(OTHER_TENANT, driftedJob.id);
    const driftedOutcomes = await recoverExpiredResearchAssessments(
      { database },
      { send, now: () => LEASE_EXPIRED_MS },
    );
    expect(
      driftedOutcomes.find((entry: ResearchAssessmentRecoveryOutcome) => entry.runId === drifted.run.id),
    ).toMatchObject({ state: "skipped", reason: "invalid_intent" });
    expect(sent.map((message) => message.executionId)).not.toContain(drifted.run.id);
    expect(await readResearchAssessmentRunForCustomer(database, TENANT, driftedJob.id, drifted.run.id)).toBeNull();
    expect(
      await readResearchAssessmentRunForCustomer(database, OTHER_TENANT, driftedJob.id, drifted.run.id),
    ).toBeNull();
  });
});
