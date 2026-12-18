import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  claimManualOccurrence,
  createContentJob,
  queueMessage,
  readContentJobRun,
  runContentJob,
  type ContentJob,
  type ContentJobMessage,
} from "@/lib/content-jobs";
import { isoInstant } from "@/lib/content-job-schedule";
import {
  RESEARCH_ASSESSMENT_LEASE_MS,
  RESEARCH_ASSESSMENT_OCCURRENCE_PREFIX,
  RESEARCH_ASSESSMENT_RESULT_SCHEMA,
  admitResearchAssessmentRun,
  beginResearchAssessmentAttempt,
  readResearchAssessmentRunForCustomer,
  recordResearchAssessmentResult,
  type AdmitResearchAssessmentRunInput,
  type ResearchAssessmentProviderAssignment,
  type ResearchAssessmentResult,
  type ResearchAssessmentRunRecord,
} from "@/lib/content-job-research-assessment";
import type { ResearchAssessmentExecutorDeps } from "@/lib/content-job-research-assessment-executor";
import {
  routeContentJobMessage,
  type ContentJobQueueRouterDeps,
  type ContentJobQueueRouterOutcome,
} from "@/lib/content-job-queue-router";
import {
  recoverExpiredResearchAssessments,
  type ResearchAssessmentLeaseRotationDiagnostic,
} from "@/lib/content-job-research-assessment-recovery";
import {
  CmsDestination,
  FakeEditorial,
  FakeProvider,
  FIXED_NOW,
  depsFor,
} from "./fixtures/content-jobs-fakes";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

const ADDITIVE_SQL = readFileSync(
  fileURLToPath(new URL("./fixtures/research-assessment-run-columns.sql", import.meta.url)),
  "utf8",
);
const TENANT = "t_api_fixture";
const OTHER_TENANT = "other_tenant";
const SITE = "s_api_fixture";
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
const VALID_RESULT: ResearchAssessmentResult = {
  schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
  decision: "skip",
  reason: "skip_coverage_current",
};

type SpyCounts = {
  generic: number;
  provider: number;
  editorial: number;
  assignmentReads: number;
  receiptReads: number;
};

function assessmentDatabase(): ReturnType<typeof testDatabase> {
  const fixture = testDatabase();
  fixture.sqlite.exec(ADDITIVE_SQL);
  return fixture;
}

function seedTwoTenants(sqlite: ReturnType<typeof testDatabase>["sqlite"]): void {
  seedTenant(sqlite, TENANT, SITE);
  seedTenant(sqlite, OTHER_TENANT, "s_other_site");
}

async function createManualJob(
  database: ReturnType<typeof testDatabase>["database"],
  ownerId = TENANT,
  siteId = SITE,
): Promise<ContentJob> {
  return createContentJob(
    database,
    {
      customerId: ownerId,
      contentKind: "article",
      instruction: "Write the fixture assessment article.",
      subject: "Cinderport inner harbour berthing fees",
      locales: ["en"],
      destinationRef: siteId,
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
  requestId: string,
  leaseOwner: string,
): AdmitResearchAssessmentRunInput {
  return {
    requestId,
    ownerId: job.customerId,
    jobId: job.id,
    definitionRevision: job.revision,
    siteId: job.destinationRef,
    leaseOwner,
    providerAssignment: {
      ...PROVIDER_ASSIGNMENT,
      tenantId: job.customerId,
      siteId: job.destinationRef,
    },
    assignmentDigest: ASSIGNMENT_DIGEST,
  };
}

async function admitOnly(
  database: ReturnType<typeof testDatabase>["database"],
  job: ContentJob,
  requestId: string,
  leaseOwner: string,
  nowMs = NOW_MS,
): Promise<ResearchAssessmentRunRecord> {
  const admitted = await admitResearchAssessmentRun(
    database,
    admissionInput(job, requestId, leaseOwner),
    nowMs,
  );
  expect(admitted.status).toBe("claimed");
  return admitted.record;
}

async function beginOnly(
  database: ReturnType<typeof testDatabase>["database"],
  job: ContentJob,
  requestId: string,
  leaseOwner: string,
): Promise<ResearchAssessmentRunRecord> {
  const record = await admitOnly(database, job, requestId, leaseOwner);
  const begun = await beginResearchAssessmentAttempt(
    database,
    {
      customerId: job.customerId,
      jobId: job.id,
      runId: record.run.id,
      leaseOwner,
      attempt: record.run.attempt,
      leaseExpiresAt: record.run.leaseExpiresAt ?? "",
    },
    () => (NOW_MS),
  );
  if (begun.state !== "started") throw new Error("fixture begin did not start");
  return begun.record;
}

async function recordOnly(
  database: ReturnType<typeof testDatabase>["database"],
  job: ContentJob,
  requestId: string,
  leaseOwner: string,
  result: ResearchAssessmentResult,
): Promise<ResearchAssessmentRunRecord> {
  const record = await beginOnly(database, job, requestId, leaseOwner);
  const recorded = await recordResearchAssessmentResult(
    database,
    {
      customerId: job.customerId,
      jobId: job.id,
      runId: record.run.id,
      leaseOwner,
      attempt: record.run.attempt,
      leaseExpiresAt: record.run.leaseExpiresAt ?? "",
      result,
    },
    () => (NOW_MS),
  );
  if (recorded.state !== "recorded") throw new Error("fixture result was not recorded");
  return recorded.record;
}

function capturedMessage(
  run: ResearchAssessmentRunRecord["run"],
  leaseOwner: string,
): ContentJobMessage {
  return queueMessage(run, leaseOwner);
}

function assessmentDepsFor(counts: SpyCounts, nowMs = NOW_MS): ResearchAssessmentExecutorDeps {
  return {
    provider: {
      async readCompletedRunForEditorial() {
        counts.provider += 1;
        throw new Error("provider must not be called");
      },
    },
    editorial: {
      async assess() {
        counts.editorial += 1;
        throw new Error("editorial must not be called");
      },
    },
    trustedReads: {
      async readAssignmentMapping() {
        counts.assignmentReads += 1;
        throw new Error("assignment mapping must not be called");
      },
      async readProviderReadReceipt() {
        counts.receiptReads += 1;
        throw new Error("provider receipt must not be called");
      },
    },
    now: () => nowMs,
  };
}

function routerDepsFor(
  counts: SpyCounts,
  nowMs = NOW_MS,
  onGeneric?: ContentJobQueueRouterDeps["genericExecutor"],
): ContentJobQueueRouterDeps {
  return {
    assessment: assessmentDepsFor(counts, nowMs),
    genericExecutor: async (database, message, routeNowMs) => {
      counts.generic += 1;
      if (onGeneric) return onGeneric(database, message, routeNowMs);
      return { state: "not_running", run: null };
    },
    now: () => nowMs,
  };
}

function expectNoCalls(counts: SpyCounts): void {
  expect(counts).toEqual({
    generic: 0,
    provider: 0,
    editorial: 0,
    assignmentReads: 0,
    receiptReads: 0,
  });
}

function expectRejected(
  outcome: ContentJobQueueRouterOutcome,
  reason: Extract<ContentJobQueueRouterOutcome, { route: "rejected" }>["reason"],
): void {
  expect(outcome).toEqual({ route: "rejected", reason });
}

describe("isolated content-job queue router", () => {
  it("fails closed on malformed messages, missing rows, stale revisions, malformed definitions and missing jobs without calling an executor", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const counts: SpyCounts = {
      generic: 0,
      provider: 0,
      editorial: 0,
      assignmentReads: 0,
      receiptReads: 0,
    };
    const deps = routerDepsFor(counts);

    expectRejected(
      await routeContentJobMessage({ database, message: null }, deps),
      "malformed_message",
    );
    expectRejected(
      await routeContentJobMessage(
        { database, message: { kind: "site-create", siteId: "site-1" } },
        deps,
      ),
      "malformed_message",
    );
    const job = await createManualJob(database);
    const admitted = await admitOnly(database, job, "router-bad", "router-owner");
    const message = await capturedMessage(admitted.run, "router-owner");

    expectRejected(
      await routeContentJobMessage(
        { database, message: { ...message, leaseOwner: "" } },
        deps,
      ),
      "malformed_message",
    );
    expectRejected(
      await routeContentJobMessage(
        { database, message: { ...message, executionId: "missing-execution" } },
        deps,
      ),
      "not_found",
    );
    expectRejected(
      await routeContentJobMessage(
        {
          database,
          message: { ...message, definitionRevision: message.definitionRevision + 1 },
        },
        deps,
      ),
      "stale_message",
    );
    expectNoCalls(counts);

    const invalidDefinitionJob = await createManualJob(database);
    const invalidDefinition = await admitOnly(
      database,
      invalidDefinitionJob,
      "router-invalid-definition",
      "router-owner",
    );
    await database
      .prepare("UPDATE content_job_runs SET definition_json = '{}' WHERE id = ?1")
      .bind(invalidDefinition.run.id)
      .run();
    expectRejected(
      await routeContentJobMessage(
        {
          database,
          message: await capturedMessage(invalidDefinition.run, "router-owner"),
        },
        deps,
      ),
      "invalid_run_definition",
    );

    const missingJob = await admitOnly(database, job, "router-missing-job", "router-owner");
    const missingJobDefinition = JSON.parse(missingJob.run.definitionJson) as Record<
      string,
      unknown
    >;
    await database
      .prepare("UPDATE content_job_runs SET definition_json = ?1 WHERE id = ?2")
      .bind(
        JSON.stringify({ ...missingJobDefinition, customerId: "missing-owner" }),
        missingJob.run.id,
      )
      .run();
    expectRejected(
      await routeContentJobMessage(
        {
          database,
          message: await capturedMessage(missingJob.run, "router-owner"),
        },
        deps,
      ),
      "job_missing",
    );
    expectNoCalls(counts);
  });

  it("fails closed when assessment stage and occurrence markers conflict in either direction", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const counts: SpyCounts = {
      generic: 0,
      provider: 0,
      editorial: 0,
      assignmentReads: 0,
      receiptReads: 0,
    };
    const deps = routerDepsFor(counts);

    const assessmentJob = await createManualJob(database);
    const assessmentRun = await admitOnly(
      database,
      assessmentJob,
      "router-conflict-assessment",
      "router-owner",
    );
    await database
      .prepare("UPDATE content_job_runs SET occurrence_key = 'manual:not-assessment' WHERE id = ?1")
      .bind(assessmentRun.run.id)
      .run();
    expectRejected(
      await routeContentJobMessage(
        {
          database,
          message: await capturedMessage(assessmentRun.run, "router-owner"),
        },
        deps,
      ),
      "assessment_marker_conflict",
    );

    const genericJob = await createManualJob(database);
    const claimed = await claimManualOccurrence(database, TENANT, genericJob.id, {
      requestId: "router-conflict-generic",
      now: NOW_MS,
    });
    expect(claimed?.created).toBe(true);
    if (!claimed) return;
    await database
      .prepare("UPDATE content_job_runs SET occurrence_key = ?1 WHERE id = ?2")
      .bind(`${RESEARCH_ASSESSMENT_OCCURRENCE_PREFIX}conflict`, claimed.run.id)
      .run();
    expectRejected(
      await routeContentJobMessage(
        {
          database,
          message: await capturedMessage(claimed.run, claimed.run.leaseOwner ?? ""),
        },
        deps,
      ),
      "assessment_marker_conflict",
    );
    expectNoCalls(counts);
  });

  it("routes from authoritative stored rows and ignores any extra message fields that try to select a route", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const counts: SpyCounts = {
      generic: 0,
      provider: 0,
      editorial: 0,
      assignmentReads: 0,
      receiptReads: 0,
    };
    const deps = routerDepsFor(counts, NOW_MS, async (db, routedMessage) => ({
      state: "held",
      run: (await readContentJobRun(db, routedMessage.executionId))!,
    }));

    const assessmentJob = await createManualJob(database);
    const completed = await recordOnly(
      database,
      assessmentJob,
      "router-authoritative-assessment",
      "router-owner",
      VALID_RESULT,
    );
    const assessmentMessage = await capturedMessage(completed.run, "router-owner");
    const assessmentRouted = await routeContentJobMessage(
      {
        database,
        message: {
          ...assessmentMessage,
          route: "generation",
          assessment: false,
          assessmentIntent: false,
        },
      },
      deps,
    );
    expect(assessmentRouted).toEqual({
      route: "assessment",
      outcome: { state: "rejected", reason: "terminal" },
    });
    expect(counts.generic).toBe(0);

    const genericJob = await createManualJob(database);
    const genericClaimed = await claimManualOccurrence(database, TENANT, genericJob.id, {
      requestId: "router-authoritative-generic",
      now: NOW_MS,
    });
    expect(genericClaimed?.created).toBe(true);
    if (!genericClaimed) return;
    const genericMessage = await capturedMessage(genericClaimed.run,
      genericClaimed.run.leaseOwner ?? "",
    );
    const genericRouted = await routeContentJobMessage(
      {
        database,
        message: {
          ...genericMessage,
          route: "assessment",
          assessment: true,
          assessmentIntent: true,
        },
      },
      deps,
    );
    expect(genericRouted).toEqual({
      route: "generation",
      outcome: {
        state: "held",
        run: genericClaimed.run,
      },
    });
    expect(counts.generic).toBe(1);
    expect(counts.provider).toBe(0);
    expect(counts.editorial).toBe(0);
    expect(counts.assignmentReads).toBe(0);
    expect(counts.receiptReads).toBe(0);
  });

  it("routes ordinary pre-migration runs through the injected generic executor without touching proposed columns", async () => {
    const { database, sqlite } = testDatabase();
    seedTenant(sqlite, TENANT, SITE);
    const counts: SpyCounts = {
      generic: 0,
      provider: 0,
      editorial: 0,
      assignmentReads: 0,
      receiptReads: 0,
    };
    const job = await createContentJob(
      database,
      {
        customerId: TENANT,
        contentKind: "article",
        instruction: "Write the ordinary fixture article.",
        subject: "Ordinary fixture article",
        locales: ["en"],
        destinationRef: SITE,
        target: null,
        schedule: null,
        delivery: "draft",
        createdBy: "fixture-owner",
      },
      FIXED_NOW,
    );
    const claimed = await claimManualOccurrence(database, TENANT, job.id, {
      requestId: "router-pre-migration",
      now: FIXED_NOW,
    });
    expect(claimed?.created).toBe(true);
    if (!claimed) return;
    const message = capturedMessage(claimed.run, claimed.run.leaseOwner ?? "");
    const destination = new CmsDestination();
    const provider = new FakeProvider();
    const editorial = new FakeEditorial();
    const genericDeps = depsFor({ destination, provider, editorial, now: () => FIXED_NOW });
    const routed = await routeContentJobMessage(
      { database, message },
      routerDepsFor(counts, FIXED_NOW, async (db, queuedMessage, nowMs) => {
        expect(queuedMessage).toEqual(message);
        expect(nowMs).toBe(FIXED_NOW);
        return runContentJob(db, queuedMessage, genericDeps, nowMs);
      }),
    );
    expect(routed.route).toBe("generation");
    if (routed.route !== "generation") return;
    expect(routed.outcome.state).toBe("succeeded");
    expect(counts.generic).toBe(1);
    expect(counts.provider).toBe(0);
    expect(counts.editorial).toBe(0);
    expect(counts.assignmentReads).toBe(0);
    expect(counts.receiptReads).toBe(0);
    expect((await readContentJobRun(database, claimed.run.id))?.outcome).toBe("succeeded");
    expect(destination.writeCalls).toBe(1);
    expect(provider.composeCalls).toBe(1);
    expect(editorial.submitCalls).toHaveLength(1);
  });

  it("keeps zero generic calls for assessment live duplicates, terminal duplicates, malformed and stale deliveries", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const counts: SpyCounts = {
      generic: 0,
      provider: 0,
      editorial: 0,
      assignmentReads: 0,
      receiptReads: 0,
    };
    const deps = routerDepsFor(counts);

    const liveJob = await createManualJob(database);
    const inflight = await beginOnly(database, liveJob, "router-live", "router-live-owner");
    const liveMessage = await capturedMessage(inflight.run, "router-live-owner");
    expect(
      await routeContentJobMessage({ database, message: liveMessage }, deps),
    ).toEqual({
      route: "assessment",
      outcome: { state: "rejected", reason: "delivery_in_progress" },
    });
    expectRejected(
      await routeContentJobMessage(
        { database, message: { ...liveMessage, leaseOwner: "" } },
        deps,
      ),
      "malformed_message",
    );
    expectRejected(
      await routeContentJobMessage(
        {
          database,
          message: { ...liveMessage, definitionRevision: liveMessage.definitionRevision + 1 },
        },
        deps,
      ),
      "stale_message",
    );
    expectNoCalls(counts);

    const terminalJob = await createManualJob(database);
    const completed = await recordOnly(
      database,
      terminalJob,
      "router-terminal",
      "router-terminal-owner",
      VALID_RESULT,
    );
    const terminalMessage = await capturedMessage(completed.run,
      "router-terminal-owner",
    );
    expect(
      await routeContentJobMessage({ database, message: terminalMessage }, deps),
    ).toEqual({
      route: "assessment",
      outcome: { state: "rejected", reason: "terminal" },
    });
    expectNoCalls(counts);
  });

  it("preserves explicit recovery credentials for a recovered post-start assessment and rejects stale deliveries without generic calls", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const counts: SpyCounts = {
      generic: 0,
      provider: 0,
      editorial: 0,
      assignmentReads: 0,
      receiptReads: 0,
    };
    const job = await createManualJob(database);
    const inflight = await beginOnly(database, job, "router-recovered", "router-recovery-owner");
    const originalMessage = capturedMessage(inflight.run, "router-recovery-owner");
    // Stage the crash-after-rotation state: the bounded service rotates the expired inflight lease
    // then dies before direct reconciliation, leaving explicit recovery credentials to route.
    let rotated: ResearchAssessmentLeaseRotationDiagnostic | null = null;
    const crashed = await recoverExpiredResearchAssessments(
      { database },
      {
        send: async () => undefined,
        now: () => LEASE_EXPIRED_MS,
        afterLeaseRotation: (entry) => {
          rotated = entry;
          throw new Error("simulated crash after lease rotation");
        },
      },
    );
    expect(crashed).toEqual([
      expect.objectContaining({ runId: inflight.run.id, state: "skipped", reason: "persist_failed" }),
    ]);
    expect(rotated).not.toBeNull();
    if (!rotated) return;
    const recoveryLease = rotated as ResearchAssessmentLeaseRotationDiagnostic;
    const recoveredOwner = recoveryLease.leaseOwner;
    const recoveredAttempt = recoveryLease.attempt;
    const recoveredLeaseExpiresAt = recoveryLease.leaseExpiresAt;
    const recoveredMessage = capturedMessage(inflight.run, recoveredOwner);
    const deps = routerDepsFor(counts, RECOVERY_NOW_MS);

    expect(
      await routeContentJobMessage({ database, message: recoveredMessage }, deps),
    ).toEqual({
      route: "assessment",
      outcome: { state: "rejected", reason: "recovery_lease_required" },
    });
    expect(
      await routeContentJobMessage(
        {
          database,
          message: recoveredMessage,
          recoveryLease: {
            leaseOwner: recoveredOwner,
            attempt: recoveredAttempt + 1,
            leaseExpiresAt: recoveredLeaseExpiresAt,
          },
        },
        deps,
      ),
    ).toEqual({
      route: "assessment",
      outcome: { state: "rejected", reason: "attempt_mismatch" },
    });
    expect(
      await routeContentJobMessage(
        {
          database,
          message: originalMessage,
          recoveryLease: {
            leaseOwner: recoveredOwner,
            attempt: recoveredAttempt,
            leaseExpiresAt: recoveredLeaseExpiresAt,
          },
        },
        deps,
      ),
    ).toEqual({
      route: "assessment",
      outcome: { state: "rejected", reason: "lease_mismatch" },
    });
    expectNoCalls(counts);

    const reconciled = await routeContentJobMessage(
      {
        database,
        message: recoveredMessage,
        recoveryLease: {
          leaseOwner: recoveredOwner,
          attempt: recoveredAttempt,
          leaseExpiresAt: recoveredLeaseExpiresAt,
        },
      },
      deps,
    );
    expect(reconciled.route).toBe("assessment");
    if (reconciled.route !== "assessment") return;
    expect(reconciled.outcome.state).toBe("reconciliation_required");
    if (reconciled.outcome.state !== "reconciliation_required") return;
    expect(reconciled.outcome.record.run).toMatchObject({
      id: inflight.run.id,
      outcome: "held",
      stage: "research_assessment_reconciliation_required",
      attempt: recoveredAttempt,
      leaseOwner: null,
      leaseExpiresAt: null,
    });
    expect(reconciled.outcome.record.result).toBeNull();
    expectNoCalls(counts);
    expect(
      await readResearchAssessmentRunForCustomer(
        database,
        TENANT,
        job.id,
        inflight.run.id,
      ),
    ).toEqual(reconciled.outcome.record);
  });
});
