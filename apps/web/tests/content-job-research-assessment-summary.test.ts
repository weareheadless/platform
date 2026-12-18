import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  claimManualOccurrence,
  createContentJob,
  type ContentJob,
} from "@/lib/content-jobs";
import { isoInstant } from "@/lib/content-job-schedule";
import type { D1Database, D1PreparedStatement } from "@/lib/d1";
import {
  RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
  RESEARCH_ASSESSMENT_INTERRUPTED_REASON_CODE,
  RESEARCH_ASSESSMENT_INTERRUPTED_STAGE,
  RESEARCH_ASSESSMENT_LEASE_MS,
  RESEARCH_ASSESSMENT_RECONCILIATION_REASON_CODE,
  RESEARCH_ASSESSMENT_RECONCILIATION_STAGE,
  RESEARCH_ASSESSMENT_RESULT_SCHEMA,
  RESEARCH_ASSESSMENT_RESULT_REASON_CODE,
  admitResearchAssessmentRun,
  beginResearchAssessmentAttempt,
  interruptResearchAssessmentRun,
  markResearchAssessmentDispatchUnavailable,
  recordResearchAssessmentResult,
  type AdmitResearchAssessmentRunInput,
  type ResearchAssessmentProviderAssignment,
  type ResearchAssessmentResult,
  type ResearchAssessmentRunRecord,
} from "@/lib/content-job-research-assessment";
import {
  RESEARCH_ASSESSMENT_JOB_SUMMARY_STATUSES,
  readResearchAssessmentJobSummary,
  type ResearchAssessmentJobSummaryStatus,
} from "@/lib/content-job-research-assessment-summary";
import {
  RESEARCH_ASSESSMENT_MAX_ATTEMPTS,
  RESEARCH_ASSESSMENT_RECOVERY_EXHAUSTED_REASON_CODE,
  recoverExpiredResearchAssessments,
  type ResearchAssessmentLeaseRotationDiagnostic,
} from "@/lib/content-job-research-assessment-recovery";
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
const FINDING_VALUE =
  "Cinderport berthing fee rises to £56 per metre per day from 1 May 2027.";
const VALID_RESULT_JSON = JSON.stringify({
  schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
  decision: "skip",
  reason: "skip_coverage_current",
});
const VALID_DISPATCH_JSON = JSON.stringify({
  schemaVersion: RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
  leaseOwner: "pinned-owner",
  attempt: 1,
  leaseExpiresAt: isoInstant(NOW_MS + RESEARCH_ASSESSMENT_LEASE_MS),
});
const FORBIDDEN_OUTPUT = /\b(draft|verified|approved|published|publish)\b/i;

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
): Promise<ContentJob> {
  return createContentJob(
    database,
    {
      customerId: TENANT,
      contentKind: "article",
      instruction: "Write the fixture assessment article.",
      subject: "Cinderport inner harbour berthing fees",
      locales: ["en"],
      destinationRef: SITE,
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
    ownerId: TENANT,
    jobId: job.id,
    definitionRevision: job.revision,
    siteId: SITE,
    leaseOwner,
    providerAssignment: PROVIDER_ASSIGNMENT,
    assignmentDigest: ASSIGNMENT_DIGEST,
  };
}

async function admitOnly(
  database: ReturnType<typeof testDatabase>["database"],
  job: ContentJob,
  requestId: string,
  leaseOwner: string,
): Promise<ResearchAssessmentRunRecord> {
  const admitted = await admitResearchAssessmentRun(
    database,
    admissionInput(job, requestId, leaseOwner),
    NOW_MS,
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
      customerId: TENANT,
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
      customerId: TENANT,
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

function expectSafePlainSummary(summary: unknown, forbiddenExact: string[] = []): void {
  const serialized = JSON.stringify(summary);
  expect(serialized).not.toMatch(FORBIDDEN_OUTPUT);
  expect(serialized).not.toContain("intent");
  expect(serialized).not.toContain("providerAssignment");
  expect(serialized).not.toContain("assignmentDigest");
  expect(serialized).not.toContain("leaseOwner");
  expect(serialized).not.toContain("leaseExpiresAt");
  expect(serialized).not.toContain("schemaVersion");
  expect(serialized).not.toContain("research_assessment");
  expect(serialized).not.toContain("sha256");
  expect(serialized).not.toContain("provider-secret-token");
  expect(serialized).not.toContain(FINDING_VALUE);
  for (const value of forbiddenExact) expect(serialized).not.toContain(value);
}

function recordingFirstDatabase(database: D1Database, events: string[]): D1Database {
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement => ({
    bind(...values) {
      return wrap(statement.bind(...values));
    },
    async first<T = Record<string, unknown>>() {
      const result = await statement.first<T>();
      events.push("read");
      return result;
    },
    all<T = Record<string, unknown>>() {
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

describe("isolated research assessment Jobs summary read model", () => {
  it("returns allowlisted queued and assessing summaries and rejects wrong customer, job, run or non-assessment runs", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const job = await createManualJob(database);
    const admitted = await admitOnly(database, job, "summary-queued", "summary-owner-1");
    const runId = admitted.run.id;

    const queued = await readResearchAssessmentJobSummary(
      database,
      TENANT,
      job.id,
      runId,
      () => NOW_MS,
    );
    expect(queued).toEqual({
      state: "available",
      summary: {
        status: "queued",
        title: "Queued",
        detail: "The Editorial research assessment is waiting to start.",
      },
    });
    if (queued.state !== "available") return;
    expect(
      await readResearchAssessmentJobSummary(
        database,
        TENANT,
        job.id,
        runId,
        () => LEASE_EXPIRED_MS,
      ),
    ).toEqual(queued);
    expect(Object.keys(queued.summary).sort()).toEqual(["detail", "status", "title"]);
    expect(RESEARCH_ASSESSMENT_JOB_SUMMARY_STATUSES).toContain(queued.summary.status);
    expectSafePlainSummary(queued, ["summary-owner-1", job.instruction]);

    expect(
      await readResearchAssessmentJobSummary(database, OTHER_TENANT, job.id, runId, () => NOW_MS),
    ).toEqual({
      state: "rejected",
      reason: "not_found",
    });
    expect(
      await readResearchAssessmentJobSummary(database, TENANT, "other-job", runId, () => NOW_MS),
    ).toEqual({
      state: "rejected",
      reason: "not_found",
    });
    expect(
      await readResearchAssessmentJobSummary(database, TENANT, job.id, "other-run", () => NOW_MS),
    ).toEqual({
      state: "rejected",
      reason: "not_found",
    });
    expect(
      await readResearchAssessmentJobSummary(database, TENANT, job.id, "", () => NOW_MS),
    ).toEqual({
      state: "rejected",
      reason: "not_found",
    });

    const begun = await beginOnly(database, job, "summary-assessing", "summary-owner-2");
    const assessing = await readResearchAssessmentJobSummary(
      database,
      TENANT,
      job.id,
      begun.run.id,
      () => NOW_MS,
    );
    expect(assessing).toEqual({
      state: "available",
      summary: {
        status: "assessing",
        title: "Assessing",
        detail: "The Editorial research assessment is in progress.",
      },
    });
    if (assessing.state === "available") {
      expectSafePlainSummary(assessing, ["summary-owner-2", "pinned-owner"]);
    }

    const genericJob = await createManualJob(database);
    const generic = await claimManualOccurrence(database, TENANT, genericJob.id, {
      requestId: "summary-generic",
      now: NOW_MS,
    });
    expect(generic?.created).toBe(true);
    expect(
      await readResearchAssessmentJobSummary(
        database,
        TENANT,
        genericJob.id,
        generic?.run.id ?? "",
        () => NOW_MS,
      ),
    ).toEqual({ state: "rejected", reason: "not_found" });
  });

  it("returns interrupted/reconciliation for re-leased inflight and explicit reconciliation runs", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const job = await createManualJob(database);
    const begun = await beginOnly(database, job, "summary-reconcile", "summary-owner-3");
    const expectedInterrupted = {
      status: "reconciliation_required",
      title: "Interrupted",
      detail:
        "The Editorial research assessment was interrupted and needs reconciliation. No recommendation is available yet.",
    } satisfies {
      status: ResearchAssessmentJobSummaryStatus;
      title: string;
      detail: string;
    };

    // Crash after the recovery lease CAS leaves a re-leased inflight row that reads as interrupted.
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
      expect.objectContaining({ runId: begun.run.id, state: "skipped", reason: "persist_failed" }),
    ]);
    expect(rotated).not.toBeNull();
    if (!rotated) return;
    const recoveryLease = rotated as ResearchAssessmentLeaseRotationDiagnostic;
    const recoveryOwner = recoveryLease.leaseOwner;
    const recoveryLeaseExpiresAt = recoveryLease.leaseExpiresAt;
    const pending = await readResearchAssessmentJobSummary(
      database,
      TENANT,
      job.id,
      begun.run.id,
      () => RECOVERY_NOW_MS,
    );
    expect(pending).toEqual({ state: "available", summary: expectedInterrupted });
    if (pending.state === "available") {
      expectSafePlainSummary(pending, [recoveryOwner, "summary-owner-3", "pinned-owner"]);
    }

    // The next bounded sweep directly reconciles the expired re-leased inflight row.
    const reconciledAt = Date.parse(recoveryLeaseExpiresAt) + 1;
    const reconciled = await recoverExpiredResearchAssessments(
      { database },
      {
        send: async () => {
          throw new Error("inflight reconciliation must not enqueue");
        },
        now: () => reconciledAt,
      },
    );
    expect(reconciled).toEqual([
      expect.objectContaining({ runId: begun.run.id, state: "reconciled" }),
    ]);
    const explicit = await readResearchAssessmentJobSummary(
      database,
      TENANT,
      job.id,
      begun.run.id,
      () => reconciledAt,
    );
    expect(explicit).toEqual({ state: "available", summary: expectedInterrupted });
    if (explicit.state === "available") {
      expectSafePlainSummary(explicit, [
        recoveryOwner,
        RECOVERY_NOW_MS.toString(),
        reconciledAt.toString(),
        RESEARCH_ASSESSMENT_RECONCILIATION_REASON_CODE,
        RESEARCH_ASSESSMENT_RECONCILIATION_STAGE,
      ]);
    }
    expect(
      await readResearchAssessmentJobSummary(
        database,
        TENANT,
        job.id,
        begun.run.id,
        () => reconciledAt,
      ),
    ).toEqual(explicit);
  });

  it("returns fixed Interrupted only for the exact self-interrupted held state and fails closed on malformed variants", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const job = await createManualJob(database);
    const created = await beginOnly(database, job, "summary-interrupted", "summary-owner-i");
    const interrupted = await interruptResearchAssessmentRun(
      database,
      {
        customerId: TENANT,
        jobId: job.id,
        runId: created.run.id,
        leaseOwner: "summary-owner-i",
        attempt: created.run.attempt,
        leaseExpiresAt: created.run.leaseExpiresAt ?? "",
      },
      () => (NOW_MS),
    );
    expect(interrupted.state).toBe("interrupted");
    const read = await readResearchAssessmentJobSummary(
      database,
      TENANT,
      job.id,
      created.run.id,
      () => NOW_MS,
    );
    expect(read).toEqual({
      state: "available",
      summary: {
        status: "interrupted",
        title: "Interrupted",
        detail:
          "The Editorial research assessment was interrupted before a recommendation was recorded. No recommendation is available.",
      },
    });
    expect(RESEARCH_ASSESSMENT_JOB_SUMMARY_STATUSES).toContain("interrupted");
    if (read.state === "available") {
      expectSafePlainSummary(read, [
        "summary-owner-i",
        job.id,
        created.run.id,
        RESEARCH_ASSESSMENT_INTERRUPTED_STAGE,
        RESEARCH_ASSESSMENT_INTERRUPTED_REASON_CODE,
      ]);
      expect(JSON.stringify(read)).not.toMatch(/refresh|retry|recommendation is available yet/i);
    }

    const createInterrupted = async (requestId: string) => {
      const owner = `summary-owner-${requestId}`;
      const record = await beginOnly(database, job, requestId, owner);
      const outcome = await interruptResearchAssessmentRun(
        database,
        {
          customerId: TENANT,
          jobId: job.id,
          runId: record.run.id,
          leaseOwner: owner,
          attempt: record.run.attempt,
          leaseExpiresAt: record.run.leaseExpiresAt ?? "",
        },
        () => (NOW_MS),
      );
      if (outcome.state !== "interrupted") throw new Error("fixture interruption failed");
      return outcome.record;
    };
    const malformed: Array<{ label: string; apply: (runId: string) => void }> = [
      {
        label: "uncleared lease owner",
        apply: (runId) => {
          database
            .prepare("UPDATE content_job_runs SET lease_owner = 'leftover-owner' WHERE id = ?1")
            .bind(runId)
            .run();
        },
      },
      {
        label: "uncleared lease expiry",
        apply: (runId) => {
          database
            .prepare("UPDATE content_job_runs SET lease_expires_at = ?1 WHERE id = ?2")
            .bind(isoInstant(NOW_MS + 1_000), runId)
            .run();
        },
      },
      {
        label: "result present",
        apply: (runId) => {
          database
            .prepare("UPDATE content_job_runs SET research_assessment_result_json = ?1 WHERE id = ?2")
            .bind(VALID_RESULT_JSON, runId)
            .run();
        },
      },
      {
        label: "advanced recovery attempt",
        apply: (runId) => {
          database
            .prepare("UPDATE content_job_runs SET attempt = attempt + 1 WHERE id = ?1")
            .bind(runId)
            .run();
        },
      },
      {
        label: "running outcome",
        apply: (runId) => {
          database
            .prepare("UPDATE content_job_runs SET outcome = 'running' WHERE id = ?1")
            .bind(runId)
            .run();
        },
      },
      {
        label: "failed outcome",
        apply: (runId) => {
          database
            .prepare("UPDATE content_job_runs SET outcome = 'failed' WHERE id = ?1")
            .bind(runId)
            .run();
        },
      },
      {
        label: "wrong reason code",
        apply: (runId) => {
          database
            .prepare("UPDATE content_job_runs SET reason_code = ?1 WHERE id = ?2")
            .bind(RESEARCH_ASSESSMENT_RECONCILIATION_REASON_CODE, runId)
            .run();
        },
      },
      {
        label: "missing finished timestamp",
        apply: (runId) => {
          database
            .prepare("UPDATE content_job_runs SET finished_at = NULL WHERE id = ?1")
            .bind(runId)
            .run();
        },
      },
      {
        label: "wrong stage",
        apply: (runId) => {
          database
            .prepare("UPDATE content_job_runs SET stage = ?1 WHERE id = ?2")
            .bind(RESEARCH_ASSESSMENT_RECONCILIATION_STAGE, runId)
            .run();
        },
      },
    ];
    for (const [index, entry] of malformed.entries()) {
      const record = await createInterrupted(`summary-interrupted-bad-${index}`);
      entry.apply(record.run.id);
      expect(
        await readResearchAssessmentJobSummary(
          database,
          TENANT,
          job.id,
          record.run.id,
          () => NOW_MS,
        ),
        entry.label,
      ).toEqual({ state: "rejected", reason: "inconsistent_state" });
    }
  });

  it("maps every result decision to its allowlisted plain-language connection without echoing raw reason or internal data", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const job = await createManualJob(database);
    const cases: Array<{
      decision: ResearchAssessmentResult["decision"];
      reason: string;
      title: string;
      detail: string;
    }> = [
      {
        decision: "new",
        reason: "new_topic_uncovered",
        title: "Editorial suggests new content",
        detail: "Editorial's research assessment suggests new coverage for this topic.",
      },
      {
        decision: "update_existing",
        reason: "update_existing_missing_facts",
        title: "Editorial suggests an update",
        detail: "Editorial's research assessment suggests updating existing content.",
      },
      {
        decision: "skip",
        reason: "skip_coverage_current",
        title: "Editorial suggests no action",
        detail: "Editorial's research assessment recommends no editorial action for this topic.",
      },
      {
        decision: "needs_reporting",
        reason: "missing_reporting",
        title: "Editorial needs more information",
        detail: "Editorial needs more information before it can make a research assessment decision.",
      },
      {
        decision: "hold",
        reason: "manual_review",
        title: "Editorial needs review",
        detail: "Editorial's research assessment needs a person to review it.",
      },
    ];

    for (const entry of cases) {
      const leaseOwner = `summary-result-${entry.decision}`;
      const record = await recordOnly(
        database,
        job,
        `summary-${entry.decision}`,
        leaseOwner,
        {
          schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
          decision: entry.decision,
          reason: entry.reason,
        },
      );
      const read = await readResearchAssessmentJobSummary(
        database,
        TENANT,
        job.id,
        record.run.id,
        () => NOW_MS,
      );
      expect(read).toEqual({
        state: "available",
        summary: {
          status: entry.decision,
          title: entry.title,
          detail: entry.detail,
        },
      });
      if (read.state !== "available") return;
      expect(RESEARCH_ASSESSMENT_JOB_SUMMARY_STATUSES).toContain(read.summary.status);
      expectSafePlainSummary(read, [
        entry.reason,
        leaseOwner,
        "pinned-owner",
        RESEARCH_ASSESSMENT_RESULT_REASON_CODE,
        PROVIDER_ASSIGNMENT.assignmentId,
        PROVIDER_ASSIGNMENT.runId,
        PROVIDER_ASSIGNMENT.profileId,
        PROVIDER_ASSIGNMENT.profileHash,
        ASSIGNMENT_DIGEST,
      ]);
    }
  });

  it("returns the fixed dispatch_failed summary for the exact assessment dispatch failure CAS", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const job = await createManualJob(database);
    const record = await admitOnly(database, job, "summary-dispatch-failed", "summary-owner-df");
    const marked = await markResearchAssessmentDispatchUnavailable(
      database,
      {
        customerId: TENANT,
        jobId: job.id,
        runId: record.run.id,
        definitionRevision: record.run.definitionRevision,
        leaseOwner: record.run.leaseOwner ?? "",
        attempt: record.run.attempt,
        leaseExpiresAt: record.run.leaseExpiresAt ?? "",
      },
      NOW_MS,
    );
    expect(marked.state).toBe("held");

    const read = await readResearchAssessmentJobSummary(
      database,
      TENANT,
      job.id,
      record.run.id,
      () => NOW_MS,
    );
    expect(read).toEqual({
      state: "available",
      summary: {
        status: "dispatch_failed",
        title: "Not started",
        detail:
          "The Editorial research assessment could not be queued and was not run. No recommendation is available.",
      },
    });
    expectSafePlainSummary(read, [job.instruction, record.run.leaseOwner ?? ""]);
  });

  it("returns fixed Not started only for the exact exhausted claimed state and fails closed on malformed exhausted variants", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const job = await createManualJob(database);
    const record = await admitOnly(database, job, "summary-exhausted", "summary-owner-exhausted");
    sqlite
      .prepare("UPDATE content_job_runs SET attempt = ? WHERE id = ?")
      .run(RESEARCH_ASSESSMENT_MAX_ATTEMPTS, record.run.id);
    const outcomes = await recoverExpiredResearchAssessments(
      { database },
      {
        send: async () => {
          throw new Error("exhausted run must not send");
        },
        now: () => LEASE_EXPIRED_MS,
      },
    );
    expect(outcomes).toEqual([
      expect.objectContaining({ runId: record.run.id, state: "exhausted" }),
    ]);

    const read = await readResearchAssessmentJobSummary(
      database,
      TENANT,
      job.id,
      record.run.id,
      () => LEASE_EXPIRED_MS,
    );
    expect(read).toEqual({
      state: "available",
      summary: {
        status: "recovery_exhausted",
        title: "Not started",
        detail:
          "The Editorial research assessment could not be started and was not run. No recommendation is available.",
      },
    });
    if (read.state === "available") {
      expect(RESEARCH_ASSESSMENT_JOB_SUMMARY_STATUSES).toContain(read.summary.status);
      expectSafePlainSummary(read, [
        RESEARCH_ASSESSMENT_RECOVERY_EXHAUSTED_REASON_CODE,
        record.run.id,
        record.run.leaseOwner ?? "",
        record.intent.ownerId,
      ]);
    }

    const createExhausted = async (requestId: string, leaseOwner: string) => {
      const variantJob = await createManualJob(database);
      const admitted = await admitOnly(database, variantJob, requestId, leaseOwner);
      sqlite
        .prepare("UPDATE content_job_runs SET attempt = ? WHERE id = ?")
        .run(RESEARCH_ASSESSMENT_MAX_ATTEMPTS, admitted.run.id);
      const variantOutcomes = await recoverExpiredResearchAssessments(
        { database },
        { send: async () => undefined, now: () => LEASE_EXPIRED_MS },
      );
      const exhausted = variantOutcomes.find((entry) => entry.runId === admitted.run.id);
      expect(exhausted?.state).toBe("exhausted");
      return { job: variantJob, record: admitted };
    };
    const variants: Array<{ label: string; apply: (runId: string) => void }> = [
      {
        label: "held outcome",
        apply: (runId) => {
          sqlite.prepare("UPDATE content_job_runs SET outcome = 'held' WHERE id = ?").run(runId);
        },
      },
      {
        label: "wrong reason code",
        apply: (runId) => {
          sqlite
            .prepare("UPDATE content_job_runs SET reason_code = 'queue_unavailable' WHERE id = ?")
            .run(runId);
        },
      },
      {
        label: "lease owner still present",
        apply: (runId) => {
          sqlite
            .prepare("UPDATE content_job_runs SET lease_owner = 'rogue-owner' WHERE id = ?")
            .run(runId);
        },
      },
      {
        label: "lease expiry still present",
        apply: (runId) => {
          sqlite
            .prepare("UPDATE content_job_runs SET lease_expires_at = ? WHERE id = ?")
            .run(isoInstant(LEASE_EXPIRED_MS + RESEARCH_ASSESSMENT_LEASE_MS), runId);
        },
      },
      {
        label: "pinned dispatch present",
        apply: (runId) => {
          sqlite
            .prepare(
              "UPDATE content_job_runs SET research_assessment_dispatch_json = ? WHERE id = ?",
            )
            .run(VALID_DISPATCH_JSON, runId);
        },
      },
      {
        label: "result present",
        apply: (runId) => {
          sqlite
            .prepare("UPDATE content_job_runs SET research_assessment_result_json = ? WHERE id = ?")
            .run(VALID_RESULT_JSON, runId);
        },
      },
      {
        label: "missing finished timestamp",
        apply: (runId) => {
          sqlite.prepare("UPDATE content_job_runs SET finished_at = NULL WHERE id = ?").run(runId);
        },
      },
      {
        label: "invalid finished timestamp",
        apply: (runId) => {
          sqlite
            .prepare("UPDATE content_job_runs SET finished_at = 'not-a-date' WHERE id = ?")
            .run(runId);
        },
      },
      {
        label: "inflight stage with failed outcome",
        apply: (runId) => {
          sqlite
            .prepare("UPDATE content_job_runs SET stage = ? WHERE id = ?")
            .run(RESEARCH_ASSESSMENT_RECONCILIATION_STAGE, runId);
        },
      },
    ];
    for (const [index, variant] of variants.entries()) {
      const fixture = await createExhausted(
        `summary-exhausted-bad-${index}`,
        `summary-owner-bad-${index}`,
      );
      variant.apply(fixture.record.run.id);
      const badRead = await readResearchAssessmentJobSummary(
        database,
        TENANT,
        fixture.job.id,
        fixture.record.run.id,
        () => LEASE_EXPIRED_MS,
      );
      expect(badRead, variant.label).toEqual({ state: "rejected", reason: "inconsistent_state" });
    }
  });

  it("fails closed on inconsistent stage, outcome, result or dispatch combinations", async () => {
    const variants: Array<{
      label: string;
      prepare: (
        database: ReturnType<typeof testDatabase>["database"],
        job: ContentJob,
      ) => Promise<string>;
    }> = [
      {
        label: "claimed with a result",
        prepare: async (database, job) => {
          const record = await admitOnly(database, job, "bad-claimed-result", "owner-a");
          await database
            .prepare(
              "UPDATE content_job_runs SET research_assessment_result_json = ?1 WHERE id = ?2",
            )
            .bind(VALID_RESULT_JSON, record.run.id)
            .run();
          return record.run.id;
        },
      },
      {
        label: "claimed with held outcome",
        prepare: async (database, job) => {
          const record = await admitOnly(database, job, "bad-claimed-outcome", "owner-b");
          await database
            .prepare("UPDATE content_job_runs SET outcome = 'held' WHERE id = ?1")
            .bind(record.run.id)
            .run();
          return record.run.id;
        },
      },
      {
        label: "claimed with pinned dispatch",
        prepare: async (database, job) => {
          const record = await admitOnly(database, job, "bad-claimed-dispatch", "owner-c");
          await database
            .prepare(
              "UPDATE content_job_runs SET research_assessment_dispatch_json = ?1 WHERE id = ?2",
            )
            .bind(VALID_DISPATCH_JSON, record.run.id)
            .run();
          return record.run.id;
        },
      },
      {
        label: "inflight with a result",
        prepare: async (database, job) => {
          const record = await beginOnly(database, job, "bad-inflight-result", "owner-d");
          await database
            .prepare(
              "UPDATE content_job_runs SET research_assessment_result_json = ?1 WHERE id = ?2",
            )
            .bind(VALID_RESULT_JSON, record.run.id)
            .run();
          return record.run.id;
        },
      },
      {
        label: "inflight with failed outcome",
        prepare: async (database, job) => {
          const record = await beginOnly(database, job, "bad-inflight-outcome", "owner-e");
          await database
            .prepare("UPDATE content_job_runs SET outcome = 'failed' WHERE id = ?1")
            .bind(record.run.id)
            .run();
          return record.run.id;
        },
      },
      {
        label: "inflight with lease drift that is not an authoritative recovery",
        prepare: async (database, job) => {
          const record = await beginOnly(database, job, "bad-inflight-lease", "owner-f");
          await database
            .prepare("UPDATE content_job_runs SET lease_owner = 'rogue-owner' WHERE id = ?1")
            .bind(record.run.id)
            .run();
          return record.run.id;
        },
      },
      {
        label: "held stage without a result",
        prepare: async (database, job) => {
          const record = await beginOnly(database, job, "bad-held-null", "owner-g");
          await database
            .prepare(
              "UPDATE content_job_runs SET stage = 'research_assessment_held', outcome = 'held' WHERE id = ?1",
            )
            .bind(record.run.id)
            .run();
          return record.run.id;
        },
      },
      {
        label: "held result with failed outcome",
        prepare: async (database, job) => {
          const record = await recordOnly(database, job, "bad-result-outcome", "owner-h", {
            schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
            decision: "skip",
            reason: "skip_coverage_current",
          });
          await database
            .prepare("UPDATE content_job_runs SET outcome = 'failed' WHERE id = ?1")
            .bind(record.run.id)
            .run();
          return record.run.id;
        },
      },
      {
        label: "reconciliation stage with a result",
        prepare: async (database, job) => {
          const record = await beginOnly(database, job, "bad-reconcile-result", "owner-i");
          await database
            .prepare(
              `UPDATE content_job_runs
                  SET research_assessment_result_json = ?1,
                      stage = 'research_assessment_reconciliation_required',
                      outcome = 'held', attempt = 2
                WHERE id = ?2`,
            )
            .bind(VALID_RESULT_JSON, record.run.id)
            .run();
          return record.run.id;
        },
      },
      {
        label: "unknown stage",
        prepare: async (database, job) => {
          const record = await admitOnly(database, job, "bad-unknown-stage", "owner-j");
          await database
            .prepare("UPDATE content_job_runs SET stage = 'research_assessed' WHERE id = ?1")
            .bind(record.run.id)
            .run();
          return record.run.id;
        },
      },
    ];

    for (const variant of variants) {
      const { database, sqlite } = assessmentDatabase();
      seedTwoTenants(sqlite);
      const job = await createManualJob(database);
      const runId = await variant.prepare(database, job);
      expect(
        await readResearchAssessmentJobSummary(
          database,
          TENANT,
          job.id,
          runId,
          () => NOW_MS,
        ),
        variant.label,
      ).toEqual({ state: "rejected", reason: "inconsistent_state" });
    }
  });

  it("samples the trusted clock after the scoped read and applies exact expiry, malformed lease and uncleared terminal rules", async () => {
    {
      const { database, sqlite } = assessmentDatabase();
      seedTwoTenants(sqlite);
      const job = await createManualJob(database);
      const begun = await beginOnly(database, job, "summary-boundary", "boundary-owner");
      const leaseExpiresAt = begun.run.leaseExpiresAt ?? "";
      const expiryMs = Date.parse(leaseExpiresAt);
      expect(Number.isFinite(expiryMs)).toBe(true);

      const before = await readResearchAssessmentJobSummary(
        database,
        TENANT,
        job.id,
        begun.run.id,
        () => expiryMs - 1,
      );
      expect(before).toEqual({
        state: "available",
        summary: {
          status: "assessing",
          title: "Assessing",
          detail: "The Editorial research assessment is in progress.",
        },
      });
      const atBoundary = await readResearchAssessmentJobSummary(
        database,
        TENANT,
        job.id,
        begun.run.id,
        () => expiryMs,
      );
      const expectedInterrupted = {
        status: "reconciliation_required",
        title: "Interrupted",
        detail:
          "The Editorial research assessment was interrupted and needs reconciliation. No recommendation is available yet.",
      };
      expect(atBoundary).toEqual({ state: "available", summary: expectedInterrupted });
      expect(
        await readResearchAssessmentJobSummary(
          database,
          TENANT,
          job.id,
          begun.run.id,
          () => expiryMs + 1,
        ),
      ).toEqual({ state: "available", summary: expectedInterrupted });

      const events: string[] = [];
      const ordered = await readResearchAssessmentJobSummary(
        recordingFirstDatabase(database, events),
        TENANT,
        job.id,
        begun.run.id,
        () => {
          events.push("clock");
          return expiryMs - 1;
        },
      );
      expect(ordered.state).toBe("available");
      expect(events.length).toBeGreaterThan(1);
      expect(events.at(-1)).toBe("clock");
      expect(events.slice(0, -1).every((event) => event === "read")).toBe(true);
    }

    {
      const { database, sqlite } = assessmentDatabase();
      seedTwoTenants(sqlite);
      const job = await createManualJob(database);
      const admitted = await admitOnly(database, job, "summary-malformed", "malformed-owner");
      const malformedDispatch = JSON.stringify({
        schemaVersion: RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
        leaseOwner: "malformed-owner",
        attempt: 1,
        leaseExpiresAt: "not-a-timestamp",
      });
      await database
        .prepare(
          `UPDATE content_job_runs
              SET stage = 'research_assessment_inflight',
                  lease_expires_at = 'not-a-timestamp',
                  research_assessment_dispatch_json = ?1
            WHERE id = ?2`,
        )
        .bind(malformedDispatch, admitted.run.id)
        .run();
      expect(
        await readResearchAssessmentJobSummary(
          database,
          TENANT,
          job.id,
          admitted.run.id,
          () => NOW_MS,
        ),
      ).toEqual({ state: "rejected", reason: "inconsistent_state" });
    }

    {
      const { database, sqlite } = assessmentDatabase();
      seedTwoTenants(sqlite);
      const job = await createManualJob(database);
      const record = await recordOnly(database, job, "summary-uncleared-held", "uncleared-owner", {
        schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
        decision: "skip",
        reason: "skip_coverage_current",
      });
      await database
        .prepare(
          "UPDATE content_job_runs SET lease_owner = 'leftover-owner', lease_expires_at = ?1 WHERE id = ?2",
        )
        .bind(isoInstant(NOW_MS + RESEARCH_ASSESSMENT_LEASE_MS), record.run.id)
        .run();
      expect(
        await readResearchAssessmentJobSummary(database, TENANT, job.id, record.run.id, () => NOW_MS),
      ).toEqual({ state: "rejected", reason: "inconsistent_state" });
    }

    {
      const { database, sqlite } = assessmentDatabase();
      seedTwoTenants(sqlite);
      const job = await createManualJob(database);
      const begun = await beginOnly(database, job, "summary-uncleared-reconcile", "reconcile-owner");
      await database
        .prepare(
          `UPDATE content_job_runs
              SET stage = 'research_assessment_reconciliation_required',
                  outcome = 'held', attempt = 2
            WHERE id = ?1`,
        )
        .bind(begun.run.id)
        .run();
      expect(
        await readResearchAssessmentJobSummary(
          database,
          TENANT,
          job.id,
          begun.run.id,
          () => NOW_MS,
        ),
      ).toEqual({ state: "rejected", reason: "inconsistent_state" });
    }
  });
});
