import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  claimManualOccurrence,
  createContentJob,
  readContentJobRun,
  readContentJobRuns,
  type ContentJob,
  type ContentJobMessage,
} from "@/lib/content-jobs";
import { isoInstant } from "@/lib/content-job-schedule";
import {
  RESEARCH_ASSESSMENT_CLAIMED_STAGE,
  RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
  RESEARCH_ASSESSMENT_HELD_STAGE,
  RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
  RESEARCH_ASSESSMENT_INTENT_SCHEMA,
  RESEARCH_ASSESSMENT_LEASE_MS,
  RESEARCH_ASSESSMENT_OCCURRENCE_PREFIX,
  RESEARCH_ASSESSMENT_RESULT_SCHEMA,
  admitResearchAssessmentRun,
  beginResearchAssessmentAttempt,
  readResearchAssessmentRunForCustomer,
  recordResearchAssessmentResult,
  type ResearchAssessmentProviderAssignment,
  type ResearchAssessmentRunRecord,
} from "@/lib/content-job-research-assessment";
import { routeContentJobMessage } from "@/lib/content-job-queue-router";
import type { D1Database, D1PreparedStatement } from "@/lib/d1";
import {
  canonicalExpectedAssignmentDigest,
  type ResearchAssessmentTrustedReads,
} from "@/lib/content-job-research-assessment-executor";
import {
  requestManualResearchAssessmentAdmission,
  type ManualResearchAssessmentAdmissionDeps,
  type ResearchAssessmentAssignmentResolutionScope,
} from "@/lib/content-job-research-assessment-admission";
import { loadResearchAssessmentReceipt } from "@/lib/content-job-research-assessment-receipt";
import { parseMarketIntelligenceExpectedAssignment } from "@/lib/market-intelligence";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

const FIXTURE_DIR = fileURLToPath(new URL("./fixtures/research-api", import.meta.url));
const ADDITIVE_SQL = readFileSync(
  fileURLToPath(new URL("./fixtures/research-assessment-run-columns.sql", import.meta.url)),
  "utf8",
);
const TENANT = "t_api_fixture";
const OTHER_TENANT = "other_tenant";
const SITE = "s_api_fixture";
const OTHER_SITE = "s_other_site";
const NOW_MS = Date.parse("2027-04-05T10:00:00Z");
const QUESTION =
  "What changed in Cinderport inner harbour commercial berthing fees for independent cargo barge operators from May 2027, and what should they budget for?";
const INDEPENDENT_RUN_ID = "run_api_fixture_findings_independent_provenance";
const PROFILE_ID = "p_cinderport_desk";
const PROFILE_REVISION = 4;
const PROFILE_HASH = "sha256:a1c07953f5df8cab7a662e75146056db112353fd48c48898be85f3ef4ed427d9";
const ASSIGNMENT_ID = "post_api_fixture_independent";
const TOPIC_IDENTITY = "cinderport:inner-harbour-berthing-fees:2027";
const PROVIDER_ASSIGNMENT: ResearchAssessmentProviderAssignment = {
  assignmentId: ASSIGNMENT_ID,
  tenantId: TENANT,
  siteId: SITE,
  runId: INDEPENDENT_RUN_ID,
  profileId: PROFILE_ID,
  profileRevision: PROFILE_REVISION,
  profileHash: PROFILE_HASH,
  topicIdentity: TOPIC_IDENTITY,
};

type Fixture = {
  companion: { body: { assignment: unknown } };
};

function assessmentDatabase(): ReturnType<typeof testDatabase> {
  const fixture = testDatabase();
  fixture.sqlite.exec(ADDITIVE_SQL);
  return fixture;
}

function seedTwoTenants(sqlite: ReturnType<typeof testDatabase>["sqlite"]): void {
  seedTenant(sqlite, TENANT, SITE);
  seedTenant(sqlite, OTHER_TENANT, OTHER_SITE);
}

function loadFixture(): Fixture {
  return JSON.parse(
    readFileSync(`${FIXTURE_DIR}/findings_independent_provenance.json`, "utf8"),
  ) as Fixture;
}

function expectedFor(fixture: Fixture): Record<string, unknown> {
  return structuredClone(
    (fixture.companion.body as { assignment: Record<string, unknown> }).assignment,
  );
}

function parsedExpected(fixture: Fixture) {
  const parsed = parseMarketIntelligenceExpectedAssignment(expectedFor(fixture));
  if (!parsed.ok) throw new Error(parsed.detail);
  return parsed.expected;
}

function candidateFor(
  fixture: Fixture,
  job: ContentJob,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    assignmentId: ASSIGNMENT_ID,
    jobId: job.id,
    definitionRevision: job.revision,
    tenantId: TENANT,
    siteId: SITE,
    runId: INDEPENDENT_RUN_ID,
    profileId: PROFILE_ID,
    profileRevision: PROFILE_REVISION,
    profileHash: PROFILE_HASH,
    topicIdentity: TOPIC_IDENTITY,
    expectedAssignment: expectedFor(fixture),
    ...overrides,
  };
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
      instruction: QUESTION,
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

function admissionDeps(input: {
  resolution: unknown | (() => Promise<unknown>);
  scopes?: ResearchAssessmentAssignmentResolutionScope[];
  sent?: ContentJobMessage[];
  send?: ManualResearchAssessmentAdmissionDeps["send"];
  now?: () => number;
}): ManualResearchAssessmentAdmissionDeps {
  return {
    resolveAssignment: async (scope) => {
      input.scopes?.push(scope);
      if (typeof input.resolution === "function") {
        return (input.resolution as () => Promise<unknown>)();
      }
      return input.resolution;
    },
    send:
      input.send !== undefined
        ? input.send
        : async (message) => {
            input.sent?.push(message);
          },
    now: input.now ?? (() => NOW_MS),
  };
}

function expectNoAssessmentRuns(sqlite: ReturnType<typeof testDatabase>["sqlite"]): void {
  expect(
    sqlite
      .prepare("SELECT COUNT(*) AS n FROM content_job_runs WHERE occurrence_key LIKE ?")
      .get(`${RESEARCH_ASSESSMENT_OCCURRENCE_PREFIX}%`),
  ).toEqual({ n: 0 });
}

function readFailingDatabase(database: D1Database, shouldFail: () => boolean): D1Database {
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement => ({
    bind(...values) {
      return wrap(statement.bind(...values));
    },
    async first<T = Record<string, unknown>>() {
      if (shouldFail()) throw new Error("simulated assessment read failure");
      return statement.first<T>();
    },
    async all<T = Record<string, unknown>>() {
      if (shouldFail()) throw new Error("simulated assessment read failure");
      return statement.all<T>();
    },
    run() {
      return statement.run();
    },
  });
  return {
    prepare(query) {
      return wrap(database.prepare(query));
    },
    batch(statements) {
      return database.batch(statements);
    },
  };
}

describe("isolated manual research-assessment admission service", () => {
  it("resolves the trusted scoped assignment, derives the digest internally, admits and dispatches once, and returns the exact receipt link without execution", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const fixture = loadFixture();
    const job = await createManualJob(database);
    const scopes: ResearchAssessmentAssignmentResolutionScope[] = [];
    const sent: ContentJobMessage[] = [];

    const outcome = await requestManualResearchAssessmentAdmission(
      {
        database,
        authorizedCustomer: { customerId: TENANT },
        jobId: job.id,
        requestId: "service-success",
      },
      admissionDeps({
        resolution: [candidateFor(fixture, job)],
        scopes,
        sent,
      }),
    );

    expect(outcome.state).toBe("queued");
    if (outcome.state !== "queued") return;
    expect(outcome.status).toBe("claimed");
    expect(outcome.dispatch).toBe("queued");
    expect(scopes).toEqual([
      {
        customerId: TENANT,
        jobId: job.id,
        definitionRevision: job.revision,
        siteId: SITE,
      },
    ]);
    expect(sent).toHaveLength(1);
    const runId = outcome.record.run.id;
    expect(outcome.receipt).toEqual({
      ownerId: TENANT,
      jobId: job.id,
      executionId: runId,
      href: `/c/${TENANT}/jobs/${job.id}?assessment=${runId}`,
    });
    expect(sent[0]).toEqual({
      kind: "content-job",
      version: 1,
      executionId: runId,
      definitionRevision: job.revision,
      leaseOwner: outcome.record.run.leaseOwner,
    });
    expect(outcome.record.run).toMatchObject({
      id: runId,
      jobId: job.id,
      definitionRevision: job.revision,
      trigger: "manual",
      stage: RESEARCH_ASSESSMENT_CLAIMED_STAGE,
      outcome: "running",
      attempt: 1,
      leaseOwner: expect.stringMatching(/^assessment:/),
      leaseExpiresAt: isoInstant(NOW_MS + RESEARCH_ASSESSMENT_LEASE_MS),
      finishedAt: null,
    });
    expect(sent[0]!.leaseOwner).toBe(outcome.record.run.leaseOwner);
    expect(outcome.record.intent).toEqual({
      schemaVersion: RESEARCH_ASSESSMENT_INTENT_SCHEMA,
      ownerId: TENANT,
      jobId: job.id,
      definitionRevision: job.revision,
      siteId: SITE,
      providerAssignment: PROVIDER_ASSIGNMENT,
      assignmentDigest: await canonicalExpectedAssignmentDigest(parsedExpected(fixture)),
    });
    expect(outcome.record.dispatch).toBeNull();
    expect(outcome.record.result).toBeNull();
    expect(await readContentJobRun(database, runId)).toEqual(outcome.record.run);
    expect(await readContentJobRuns(database, job.id, { limit: 10 })).toHaveLength(1);

    const receipt = await loadResearchAssessmentReceipt(
      database,
      TENANT,
      job.id,
      runId,
      () => NOW_MS,
    );
    expect(receipt.state).toBe("available");
    if (receipt.state === "available") {
      expect(receipt.summary.status).toBe("queued");
    }
  });

  it("replays the original request across mapping changes without resolving again or sending another dispatch", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const fixture = loadFixture();
    const job = await createManualJob(database);
    const scopes: ResearchAssessmentAssignmentResolutionScope[] = [];
    const sent: ContentJobMessage[] = [];
    const firstDeps = admissionDeps({
      resolution: [candidateFor(fixture, job)],
      scopes,
      sent,
    });
    const input = {
      database,
      authorizedCustomer: { customerId: TENANT },
      jobId: job.id,
      requestId: "service-replay",
    };

    const first = await requestManualResearchAssessmentAdmission(input, firstDeps);
    expect(first.state).toBe("queued");
    if (first.state !== "queued") return;
    const original = first.record;
    const changedExpected = expectedFor(fixture);
    changedExpected.question = "A changed provider assignment after admission.";
    let replayResolverCalls = 0;

    const replay = await requestManualResearchAssessmentAdmission(input, {
      resolveAssignment: async () => {
        replayResolverCalls += 1;
        return [
          candidateFor(fixture, job, {
            expectedAssignment: changedExpected,
            profileRevision: PROFILE_REVISION + 1,
          }),
        ];
      },
      send: async (message) => {
        sent.push(message);
      },
      now: () => NOW_MS + 60_000,
    });

    expect(replay.state).toBe("replayed");
    if (replay.state !== "replayed") return;
    expect(replay.status).toBe("replayed");
    expect(replay.dispatch).toBe("not_sent");
    expect(replay.receipt).toEqual(first.receipt);
    expect(replay.record).toEqual(original);
    expect(replayResolverCalls).toBe(0);
    expect(scopes).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect(
      await readResearchAssessmentRunForCustomer(database, TENANT, job.id, original.run.id),
    ).toEqual(original);
  });

  it("rejects missing, ambiguous, unavailable, malformed and wrong tenant/site/profile/topic resolutions without admission or dispatch", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const fixture = loadFixture();
    const job = await createManualJob(database);
    const otherJob = await createManualJob(database);
    const baseExpected = expectedFor(fixture);
    const wrongTenantExpected = expectedFor(fixture);
    (wrongTenantExpected.identity as Record<string, unknown>).tenantId = OTHER_TENANT;
    const wrongSiteExpected = expectedFor(fixture);
    (wrongSiteExpected.identity as Record<string, unknown>).siteId = OTHER_SITE;
    const nonMarketExpected = expectedFor(fixture);
    nonMarketExpected.purpose = "article";

    const cases: Array<{
      label: string;
      resolution: unknown | (() => Promise<unknown>);
      reason: string;
    }> = [
      { label: "missing null", resolution: null, reason: "assignment_missing" },
      { label: "missing empty", resolution: [], reason: "assignment_missing" },
      {
        label: "ambiguous",
        resolution: [candidateFor(fixture, job), candidateFor(fixture, job)],
        reason: "assignment_ambiguous",
      },
      {
        label: "resolver throws",
        resolution: async () => {
          throw new Error("trusted resolver outage");
        },
        reason: "assignment_unavailable",
      },
      {
        label: "malformed strict assignment",
        resolution: [candidateFor(fixture, job, { expectedAssignment: nonMarketExpected })],
        reason: "assignment_invalid",
      },
      {
        label: "caller-injected digest field",
        resolution: [
          {
            ...candidateFor(fixture, job),
            assignmentDigest: `sha256:${"b".repeat(64)}`,
          },
        ],
        reason: "assignment_invalid",
      },
      {
        label: "wrong tenant",
        resolution: [
          candidateFor(fixture, job, {
            tenantId: OTHER_TENANT,
            expectedAssignment: wrongTenantExpected,
          }),
        ],
        reason: "assignment_tenant_mismatch",
      },
      {
        label: "wrong site",
        resolution: [
          candidateFor(fixture, job, {
            siteId: OTHER_SITE,
            expectedAssignment: wrongSiteExpected,
          }),
        ],
        reason: "assignment_site_mismatch",
      },
      {
        label: "same-site cross-job swap",
        resolution: [candidateFor(fixture, job, { jobId: otherJob.id })],
        reason: "assignment_job_mismatch",
      },
      {
        label: "wrong definition revision",
        resolution: [
          candidateFor(fixture, job, { definitionRevision: job.revision + 1 }),
        ],
        reason: "assignment_revision_mismatch",
      },
      {
        label: "wrong profile",
        resolution: [candidateFor(fixture, job, { profileRevision: PROFILE_REVISION + 1 })],
        reason: "assignment_profile_mismatch",
      },
      {
        label: "wrong topic",
        resolution: [candidateFor(fixture, job, { topicIdentity: "bad topic!" })],
        reason: "assignment_topic_invalid",
      },
    ];

    const sent: ContentJobMessage[] = [];
    for (const [index, entry] of cases.entries()) {
      const outcome = await requestManualResearchAssessmentAdmission(
        {
          database,
          authorizedCustomer: { customerId: TENANT },
          jobId: job.id,
          requestId: `service-reject-${index}`,
        },
        admissionDeps({ resolution: entry.resolution, sent }),
      );
      expect(outcome, entry.label).toEqual({ state: "rejected", reason: entry.reason });
    }
    expect(sent).toEqual([]);
    expectNoAssessmentRuns(sqlite);
    expect(baseExpected).toEqual(expectedFor(fixture));
  });

  it("rejects invalid authorized context, foreign jobs, ineligible jobs and invalid request ids without resolution or dispatch", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const fixture = loadFixture();
    const foreignJob = await createManualJob(database, OTHER_TENANT, OTHER_SITE);
    const pausedJob = await createManualJob(database);
    await database
      .prepare("UPDATE content_jobs SET state = 'paused' WHERE id = ?1")
      .bind(pausedJob.id)
      .run();
    const scheduledJob = await createContentJob(
      database,
      {
        customerId: TENANT,
        contentKind: "article",
        instruction: QUESTION,
        subject: "Scheduled fixture",
        destinationRef: SITE,
        locales: ["en"],
        createdBy: "fixture-owner",
        schedule: { kind: "recurring", timezone: "UTC", cron: "0 9 * * 1" },
      },
      NOW_MS,
    );
    const scopes: ResearchAssessmentAssignmentResolutionScope[] = [];
    const sent: ContentJobMessage[] = [];
    const deps = admissionDeps({
      resolution: [candidateFor(fixture, pausedJob)],
      scopes,
      sent,
    });

    const cases: Array<{
      label: string;
      input: Parameters<typeof requestManualResearchAssessmentAdmission>[0];
      reason: string;
    }> = [
      {
        label: "all owner",
        input: {
          database,
          authorizedCustomer: { customerId: "all" },
          jobId: pausedJob.id,
          requestId: "scope-all",
        },
        reason: "invalid_authorized_customer",
      },
      {
        label: "empty owner",
        input: {
          database,
          authorizedCustomer: { customerId: "" },
          jobId: pausedJob.id,
          requestId: "scope-empty",
        },
        reason: "invalid_authorized_customer",
      },
      {
        label: "foreign job",
        input: {
          database,
          authorizedCustomer: { customerId: TENANT },
          jobId: foreignJob.id,
          requestId: "scope-foreign",
        },
        reason: "job_not_found",
      },
      {
        label: "paused job",
        input: {
          database,
          authorizedCustomer: { customerId: TENANT },
          jobId: pausedJob.id,
          requestId: "scope-paused",
        },
        reason: "job_not_eligible",
      },
      {
        label: "scheduled job",
        input: {
          database,
          authorizedCustomer: { customerId: TENANT },
          jobId: scheduledJob.id,
          requestId: "scope-scheduled",
        },
        reason: "job_not_eligible",
      },
      {
        label: "invalid request id",
        input: {
          database,
          authorizedCustomer: { customerId: TENANT },
          jobId: pausedJob.id,
          requestId: "bad request!",
        },
        reason: "invalid_input",
      },
    ];

    for (const entry of cases) {
      const outcome = await requestManualResearchAssessmentAdmission(entry.input, deps);
      expect(outcome, entry.label).toEqual({ state: "rejected", reason: entry.reason });
    }
    expect(scopes).toEqual([]);
    expect(sent).toEqual([]);
    expectNoAssessmentRuns(sqlite);
  });

  it("reports dispatch failure truthfully from the durable held row, does not generate, and replay does not send again", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const fixture = loadFixture();
    const job = await createManualJob(database);
    const scopes: ResearchAssessmentAssignmentResolutionScope[] = [];
    let sendAttempts = 0;
    const input = {
      database,
      authorizedCustomer: { customerId: TENANT },
      jobId: job.id,
      requestId: "service-dispatch-failed",
    };
    const failingDeps: ManualResearchAssessmentAdmissionDeps = {
      resolveAssignment: async (scope) => {
        scopes.push(scope);
        return [candidateFor(fixture, job)];
      },
      send: async () => {
        sendAttempts += 1;
        throw new Error("captured queue send failed");
      },
      now: () => NOW_MS,
    };

    const outcome = await requestManualResearchAssessmentAdmission(input, failingDeps);
    expect(outcome.state).toBe("dispatch_failed");
    if (outcome.state !== "dispatch_failed") return;
    expect(outcome.status).toBe("claimed");
    expect(outcome.dispatch).toBe("failed");
    expect(sendAttempts).toBe(1);
    expect(scopes).toHaveLength(1);
    const runId = outcome.record.run.id;
    expect(outcome.receipt).toEqual({
      ownerId: TENANT,
      jobId: job.id,
      executionId: runId,
      href: `/c/${TENANT}/jobs/${job.id}?assessment=${runId}`,
    });
    expect(outcome.record.run).toMatchObject({
      id: runId,
      outcome: "held",
      stage: RESEARCH_ASSESSMENT_CLAIMED_STAGE,
      reasonCode: "queue_unavailable",
      finishedAt: isoInstant(NOW_MS),
      leaseOwner: null,
      leaseExpiresAt: null,
    });
    expect(outcome.record.intent.providerAssignment).toEqual(PROVIDER_ASSIGNMENT);
    expect(outcome.record.intent.assignmentDigest).toBe(
      await canonicalExpectedAssignmentDigest(parsedExpected(fixture)),
    );
    expect(outcome.record.dispatch).toBeNull();
    expect(outcome.record.result).toBeNull();
    expect(outcome.record.run.artifactHash).toBeNull();
    expect(outcome.record.run.approvalHash).toBeNull();
    expect(outcome.record.run.externalEntryId).toBeNull();
    expect(await readContentJobRuns(database, job.id, { limit: 10 })).toHaveLength(1);

    const failedReceipt = await loadResearchAssessmentReceipt(
      database,
      TENANT,
      job.id,
      runId,
      () => NOW_MS,
    );
    expect(failedReceipt).toEqual({
      state: "available",
      summary: {
        status: "dispatch_failed",
        title: "Not started",
        detail:
          "The Editorial research assessment could not be queued and was not run. No recommendation is available.",
      },
    });

    let replayResolverCalls = 0;
    const replay = await requestManualResearchAssessmentAdmission(input, {
      resolveAssignment: async () => {
        replayResolverCalls += 1;
        throw new Error("mapping changed or unavailable");
      },
      send: async () => {
        sendAttempts += 1;
      },
      now: () => NOW_MS + 60_000,
    });
    expect(replay.state).toBe("dispatch_failed");
    if (replay.state !== "dispatch_failed") return;
    expect(replay.status).toBe("replayed");
    expect(replay.dispatch).toBe("failed");
    expect(replay.receipt).toEqual(outcome.receipt);
    expect(replay.record).toEqual(outcome.record);
    expect(replayResolverCalls).toBe(0);
    expect(scopes).toHaveLength(1);
    expect(sendAttempts).toBe(1);
    expect(
      await readResearchAssessmentRunForCustomer(database, TENANT, job.id, runId),
    ).toEqual(outcome.record);
  });

  it("treats missing queue configuration as a truthful durable dispatch failure", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const fixture = loadFixture();
    const job = await createManualJob(database);
    const outcome = await requestManualResearchAssessmentAdmission(
      {
        database,
        authorizedCustomer: { customerId: TENANT },
        jobId: job.id,
        requestId: "service-no-queue",
      },
      admissionDeps({ resolution: [candidateFor(fixture, job)], send: null }),
    );
    expect(outcome.state).toBe("dispatch_failed");
    if (outcome.state !== "dispatch_failed") return;
    expect(outcome.status).toBe("claimed");
    expect(outcome.dispatch).toBe("failed");
    expect(outcome.record.run.reasonCode).toBe("queue_unavailable");
    expect(outcome.record.result).toBeNull();
    expect(
      await loadResearchAssessmentReceipt(database, TENANT, job.id, outcome.record.run.id, () => NOW_MS),
    ).toEqual({
      state: "available",
      summary: expect.objectContaining({ status: "dispatch_failed", title: "Not started" }),
    });
  });

  it("returns dispatch_unconfirmed with the original receipt when send begins work then throws", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const fixture = loadFixture();
    const job = await createManualJob(database);
    const sent: ContentJobMessage[] = [];

    const outcome = await requestManualResearchAssessmentAdmission(
      {
        database,
        authorizedCustomer: { customerId: TENANT },
        jobId: job.id,
        requestId: "service-begin-then-throw",
      },
      {
        resolveAssignment: async () => [candidateFor(fixture, job)],
        send: async (message) => {
          sent.push(message);
          const begun = await beginResearchAssessmentAttempt(
            database,
            {
              customerId: TENANT,
              jobId: job.id,
              runId: message.executionId,
              leaseOwner: message.leaseOwner,
              attempt: 1,
              leaseExpiresAt: isoInstant(NOW_MS + RESEARCH_ASSESSMENT_LEASE_MS),
            },
            () => (NOW_MS),
          );
          expect(begun.state).toBe("started");
          throw new Error("queue acknowledgement failed after consumer began");
        },
        now: () => NOW_MS,
      },
    );

    expect(sent).toHaveLength(1);
    const runId = sent[0]!.executionId;
    expect(outcome.state).toBe("dispatch_unconfirmed");
    if (outcome.state !== "dispatch_unconfirmed") return;
    expect(outcome.status).toBe("claimed");
    expect(outcome.dispatch).toBe("unconfirmed");
    expect(outcome.receipt).toEqual({
      ownerId: TENANT,
      jobId: job.id,
      executionId: runId,
      href: `/c/${TENANT}/jobs/${job.id}?assessment=${runId}`,
    });
    expect(outcome.record?.run.stage).toBe(RESEARCH_ASSESSMENT_INFLIGHT_STAGE);
    const stored = await readResearchAssessmentRunForCustomer(database, TENANT, job.id, runId);
    expect(stored).toMatchObject({
      run: {
        id: runId,
        stage: RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
        outcome: "running",
        reasonCode: null,
        leaseOwner: sent[0]!.leaseOwner,
      },
      dispatch: {
        leaseOwner: sent[0]!.leaseOwner,
        attempt: 1,
        leaseExpiresAt: isoInstant(NOW_MS + RESEARCH_ASSESSMENT_LEASE_MS),
      },
      result: null,
    });
    expect(outcome.record).toEqual(stored);
    expect(
      await loadResearchAssessmentReceipt(database, TENANT, job.id, runId, () => NOW_MS),
    ).toMatchObject({ state: "available", summary: { status: "assessing" } });
  });

  it("returns dispatch_unconfirmed and preserves completion when send completes work then throws", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const fixture = loadFixture();
    const job = await createManualJob(database);
    const sent: ContentJobMessage[] = [];

    const outcome = await requestManualResearchAssessmentAdmission(
      {
        database,
        authorizedCustomer: { customerId: TENANT },
        jobId: job.id,
        requestId: "service-complete-then-throw",
      },
      {
        resolveAssignment: async () => [candidateFor(fixture, job)],
        send: async (message) => {
          sent.push(message);
          const begun = await beginResearchAssessmentAttempt(
            database,
            {
              customerId: TENANT,
              jobId: job.id,
              runId: message.executionId,
              leaseOwner: message.leaseOwner,
              attempt: 1,
              leaseExpiresAt: isoInstant(NOW_MS + RESEARCH_ASSESSMENT_LEASE_MS),
            },
            () => (NOW_MS),
          );
          expect(begun.state).toBe("started");
          const recorded = await recordResearchAssessmentResult(
            database,
            {
              customerId: TENANT,
              jobId: job.id,
              runId: message.executionId,
              leaseOwner: message.leaseOwner,
              attempt: 1,
              leaseExpiresAt: isoInstant(NOW_MS + RESEARCH_ASSESSMENT_LEASE_MS),
              result: {
                schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
                decision: "skip",
                reason: "skip_coverage_current",
              },
            },
            () => (NOW_MS),
          );
          expect(recorded.state).toBe("recorded");
          throw new Error("queue acknowledgement failed after consumer completed");
        },
        now: () => NOW_MS,
      },
    );

    expect(sent).toHaveLength(1);
    const runId = sent[0]!.executionId;
    expect(outcome.state).toBe("dispatch_unconfirmed");
    if (outcome.state !== "dispatch_unconfirmed") return;
    expect(outcome.dispatch).toBe("unconfirmed");
    expect(outcome.receipt).toEqual({
      ownerId: TENANT,
      jobId: job.id,
      executionId: runId,
      href: `/c/${TENANT}/jobs/${job.id}?assessment=${runId}`,
    });
    const stored = await readResearchAssessmentRunForCustomer(database, TENANT, job.id, runId);
    expect(stored).toMatchObject({
      run: {
        id: runId,
        stage: RESEARCH_ASSESSMENT_HELD_STAGE,
        outcome: "held",
        leaseOwner: null,
        leaseExpiresAt: null,
      },
      result: {
        schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
        decision: "skip",
        reason: "skip_coverage_current",
      },
    });
    expect(outcome.record).toEqual(stored);
    await expect(
      loadResearchAssessmentReceipt(database, TENANT, job.id, runId, () => NOW_MS),
    ).resolves.toEqual({
      state: "available",
      summary: {
        status: "skip",
        title: "Editorial suggests no action",
        detail: "Editorial's research assessment recommends no editorial action for this topic.",
      },
    });
  });

  it("rejects a late queue delivery after a confirmed dispatch failure as terminal with zero executor or generic calls", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const fixture = loadFixture();
    const job = await createManualJob(database);
    const sent: ContentJobMessage[] = [];

    const outcome = await requestManualResearchAssessmentAdmission(
      {
        database,
        authorizedCustomer: { customerId: TENANT },
        jobId: job.id,
        requestId: "service-late-after-failure",
      },
      {
        resolveAssignment: async () => [candidateFor(fixture, job)],
        send: async (message) => {
          sent.push(message);
          throw new Error("queue unavailable");
        },
        now: () => NOW_MS,
      },
    );
    expect(outcome.state).toBe("dispatch_failed");
    if (outcome.state !== "dispatch_failed") return;
    expect(sent).toHaveLength(1);
    const failedRecord = outcome.record;
    const runId = failedRecord.run.id;

    let genericCalls = 0;
    let providerCalls = 0;
    let editorialCalls = 0;
    let trustedReadCalls = 0;
    const routed = await routeContentJobMessage(
      { database, message: sent[0]! },
      {
        assessment: {
          provider: {
            readCompletedRunForEditorial: async () => {
              providerCalls += 1;
              throw new Error("provider must not be called for terminal assessment");
            },
          },
          editorial: {
            assess: async () => {
              editorialCalls += 1;
              throw new Error("editorial must not be called for terminal assessment");
            },
          },
          trustedReads: {
            readAssignmentMapping: async () => {
              trustedReadCalls += 1;
              throw new Error("trusted read must not be called for terminal assessment");
            },
            readProviderReadReceipt: async () => {
              trustedReadCalls += 1;
              throw new Error("trusted read must not be called for terminal assessment");
            },
          },
          now: () => NOW_MS + 1,
        },
        genericExecutor: async () => {
          genericCalls += 1;
          throw new Error("generic executor must not be called for assessment failure");
        },
        now: () => NOW_MS + 1,
      },
    );

    expect(routed).toEqual({
      route: "assessment",
      outcome: { state: "rejected", reason: "terminal" },
    });
    expect({ genericCalls, providerCalls, editorialCalls, trustedReadCalls }).toEqual({
      genericCalls: 0,
      providerCalls: 0,
      editorialCalls: 0,
      trustedReadCalls: 0,
    });
    expect(
      await readResearchAssessmentRunForCustomer(database, TENANT, job.id, runId),
    ).toEqual(failedRecord);
    expect(
      await loadResearchAssessmentReceipt(database, TENANT, job.id, runId, () => NOW_MS),
    ).toMatchObject({ state: "available", summary: { status: "dispatch_failed" } });
  });

  it("keeps the original receipt with an unconfirmed state when post-insert readback fails after queued send", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const fixture = loadFixture();
    const job = await createManualJob(database);
    const sent: ContentJobMessage[] = [];
    let failReads = false;
    const wrapped = readFailingDatabase(database, () => failReads);

    const outcome = await requestManualResearchAssessmentAdmission(
      {
        database: wrapped,
        authorizedCustomer: { customerId: TENANT },
        jobId: job.id,
        requestId: "service-read-fail-after-send",
      },
      {
        resolveAssignment: async () => [candidateFor(fixture, job)],
        send: async (message) => {
          sent.push(message);
          failReads = true;
        },
        now: () => NOW_MS,
      },
    );

    expect(sent).toHaveLength(1);
    const runId = sent[0]!.executionId;
    expect(outcome.state).toBe("dispatch_unconfirmed");
    if (outcome.state !== "dispatch_unconfirmed") return;
    expect(outcome.status).toBe("claimed");
    expect(outcome.dispatch).toBe("unconfirmed");
    expect(outcome.receipt).toEqual({
      ownerId: TENANT,
      jobId: job.id,
      executionId: runId,
      href: `/c/${TENANT}/jobs/${job.id}?assessment=${runId}`,
    });
    expect(outcome.record).toMatchObject({
      run: { id: runId, stage: RESEARCH_ASSESSMENT_CLAIMED_STAGE, outcome: "running" },
      dispatch: null,
      result: null,
    });

    failReads = false;
    expect(
      await readResearchAssessmentRunForCustomer(database, TENANT, job.id, runId),
    ).toMatchObject({
      run: { id: runId, stage: RESEARCH_ASSESSMENT_CLAIMED_STAGE, outcome: "running" },
      dispatch: null,
      result: null,
    });
    expect(
      await loadResearchAssessmentReceipt(database, TENANT, job.id, runId, () => NOW_MS),
    ).toMatchObject({ state: "available", summary: { status: "queued" } });
  });

  it("does not claim confirmed failure or lose the receipt when the failure CAS readback fails", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const fixture = loadFixture();
    const job = await createManualJob(database);
    const sent: ContentJobMessage[] = [];
    let failReads = false;
    const wrapped = readFailingDatabase(database, () => failReads);

    const outcome = await requestManualResearchAssessmentAdmission(
      {
        database: wrapped,
        authorizedCustomer: { customerId: TENANT },
        jobId: job.id,
        requestId: "service-read-fail-after-cas",
      },
      {
        resolveAssignment: async () => [candidateFor(fixture, job)],
        send: async (message) => {
          sent.push(message);
          failReads = true;
          throw new Error("queue send failed and readback is unavailable");
        },
        now: () => NOW_MS,
      },
    );

    expect(sent).toHaveLength(1);
    const runId = sent[0]!.executionId;
    expect(outcome.state).toBe("dispatch_unconfirmed");
    if (outcome.state !== "dispatch_unconfirmed") return;
    expect(outcome.status).toBe("claimed");
    expect(outcome.dispatch).toBe("unconfirmed");
    expect(outcome.receipt).toEqual({
      ownerId: TENANT,
      jobId: job.id,
      executionId: runId,
      href: `/c/${TENANT}/jobs/${job.id}?assessment=${runId}`,
    });
    expect(outcome.record).toMatchObject({
      run: { id: runId, stage: RESEARCH_ASSESSMENT_CLAIMED_STAGE, outcome: "running" },
      dispatch: null,
      result: null,
    });

    failReads = false;
    expect(
      await readResearchAssessmentRunForCustomer(database, TENANT, job.id, runId),
    ).toMatchObject({
      run: {
        id: runId,
        stage: RESEARCH_ASSESSMENT_CLAIMED_STAGE,
        outcome: "held",
        reasonCode: "queue_unavailable",
        leaseOwner: null,
        leaseExpiresAt: null,
      },
      dispatch: null,
      result: null,
    });
    expect(
      await loadResearchAssessmentReceipt(database, TENANT, job.id, runId, () => NOW_MS),
    ).toMatchObject({ state: "available", summary: { status: "dispatch_failed" } });
  });
});
