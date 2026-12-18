import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

import {
  approveContentJobArtifact,
  claimManualOccurrence,
  createContentJob,
  dispatchContentJob,
  isContentJobMessage,
  listContentJobs,
  queueMessage,
  readContentJobRunForCustomer,
  recoverExpiredExecutions,
  runContentJob,
  type ContentJob,
  type ContentJobMessage,
} from "@/lib/content-jobs";
import { isoInstant } from "@/lib/content-job-schedule";
import type { D1Database, D1PreparedStatement } from "@/lib/d1";
import {
  RESEARCH_ASSESSMENT_CLAIMED_STAGE,
  RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
  RESEARCH_ASSESSMENT_HELD_STAGE,
  RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
  RESEARCH_ASSESSMENT_INTENT_SCHEMA,
  RESEARCH_ASSESSMENT_INTERRUPTED_REASON_CODE,
  RESEARCH_ASSESSMENT_INTERRUPTED_STAGE,
  RESEARCH_ASSESSMENT_LEASE_MS,
  RESEARCH_ASSESSMENT_OCCURRENCE_PREFIX,
  RESEARCH_ASSESSMENT_RECONCILIATION_REASON_CODE,
  RESEARCH_ASSESSMENT_RECONCILIATION_STAGE,
  RESEARCH_ASSESSMENT_RESULT_REASON_CODE,
  RESEARCH_ASSESSMENT_RESULT_SCHEMA,
  admitResearchAssessmentRun,
  beginResearchAssessmentAttempt,
  holdAmbiguousResearchAssessmentRun,
  interruptResearchAssessmentRun,
  readResearchAssessmentRunForCustomer,
  recordResearchAssessmentResult,
  type AdmitResearchAssessmentRunInput,
  type ResearchAssessmentProviderAssignment,
  type ResearchAssessmentResult,
} from "@/lib/content-job-research-assessment";
import {
  recoverExpiredResearchAssessments,
  type ResearchAssessmentLeaseRotationDiagnostic,
} from "@/lib/content-job-research-assessment-recovery";
import { CmsDestination, FakeEditorial, FakeProvider, depsFor } from "./fixtures/content-jobs-fakes";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * Disposable D1 proof for the isolated opt-in research-assessment persistence module.
 *
 * This is not a migration and is not wired to any route, Worker, queue consumer, scheduler or
 * executor. Proposed additive columns/triggers live only in
 * `tests/fixtures/research-assessment-run-columns.sql` and are applied to an in-memory SQLite
 * database after the real migrations. Existing content-job executor, queue, claim and recovery
 * behavior is exercised read-only, never activated or sent to a live queue.
 */

const ADDITIVE_SQL = readFileSync(
  fileURLToPath(new URL("./fixtures/research-assessment-run-columns.sql", import.meta.url)),
  "utf8",
);
const TENANT = "t_api_fixture";
const OTHER_TENANT = "other_tenant";
const SITE = "s_api_fixture";
const NOW_MS = Date.parse("2027-04-05T10:00:00Z");
const NOW = isoInstant(NOW_MS);
const LEASE_EXPIRES_AT = isoInstant(NOW_MS + RESEARCH_ASSESSMENT_LEASE_MS);
const LEASE_EXPIRED_MS = NOW_MS + RESEARCH_ASSESSMENT_LEASE_MS + 1;
const RECOVERY_NOW_MS = LEASE_EXPIRED_MS + 30_000;
const REQUEST_ID = "req-001";
const OWNER = "assessment-owner-1";
const ASSIGNMENT_DIGEST = `sha256:${"a".repeat(64)}`;
const RESULT: ResearchAssessmentResult = {
  schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
  decision: "skip",
  reason: "skip_coverage_current",
};
const PRE_START_RESULT: ResearchAssessmentResult = {
  schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
  decision: "new",
  reason: "new_topic_uncovered",
};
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
const FINDING_VALUE = "Cinderport berthing fee rises to £56 per metre per day from 1 May 2027.";

function assessmentDatabase(): ReturnType<typeof testDatabase> {
  const fixture = testDatabase();
  fixture.sqlite.exec(ADDITIVE_SQL);
  return fixture;
}

function seedTwoTenants(sqlite: ReturnType<typeof testDatabase>["sqlite"]): void {
  seedTenant(sqlite, TENANT, SITE);
  seedTenant(sqlite, OTHER_TENANT, "s_other_site");
}

/**
 * Delays exactly the final awaited scoped assessment-row read, records every SQL call, and runs
 * `onDelayed` while that read is pending. Tests use it to advance the trusted clock to exact lease
 * expiry during the read and assert no mutation, CAS, or follow-up read runs afterwards.
 */
function delayedFinalAssessmentReadDatabase(
  database: D1Database,
  onDelayed: () => Promise<void>,
): { database: D1Database; events: string[] } {
  const events: string[] = [];
  let delayed = false;
  const wrap = (statement: D1PreparedStatement, query: string): D1PreparedStatement => ({
    bind(...values) {
      return wrap(statement.bind(...values), query);
    },
    async first<T = Record<string, unknown>>() {
      events.push(`first:${query}`);
      if (!delayed && query.includes("research_assessment_intent_json AS intentJson")) {
        delayed = true;
        await onDelayed();
        events.push("delayed");
      }
      return statement.first<T>();
    },
    all<T = Record<string, unknown>>() {
      events.push(`all:${query}`);
      return statement.all<T>();
    },
    run() {
      events.push(`run:${query}`);
      return statement.run();
    },
  });
  return {
    events,
    database: {
      prepare(query) {
        return wrap(database.prepare(query), query);
      },
      batch(statements) {
        events.push("batch");
        return database.batch(statements);
      },
    },
  };
}

async function createManualJob(
  database: ReturnType<typeof testDatabase>["database"],
  instruction = "Write the fixture assessment article.",
): Promise<ContentJob> {
  return createContentJob(
    database,
    {
      customerId: TENANT,
      contentKind: "article",
      instruction,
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
  overrides: {
    requestId?: string;
    ownerId?: string;
    definitionRevision?: number;
    siteId?: string;
    leaseOwner?: string;
    providerAssignment?: Partial<ResearchAssessmentProviderAssignment>;
    assignmentDigest?: string;
  } = {},
): AdmitResearchAssessmentRunInput {
  return {
    requestId: overrides.requestId ?? REQUEST_ID,
    ownerId: overrides.ownerId ?? TENANT,
    jobId: job.id,
    definitionRevision: overrides.definitionRevision ?? job.revision,
    siteId: overrides.siteId ?? SITE,
    leaseOwner: overrides.leaseOwner ?? OWNER,
    providerAssignment: {
      ...PROVIDER_ASSIGNMENT,
      ...overrides.providerAssignment,
    },
    assignmentDigest: overrides.assignmentDigest ?? ASSIGNMENT_DIGEST,
  };
}

function expectNoArtifactOrDeliveryFields(run: {
  assessment: unknown;
  editorialEvidenceJson: unknown;
  editorialPostId: unknown;
  artifactHash: unknown;
  localeOutputsJson: unknown;
  providerManifestId: unknown;
  providerManifestHash: unknown;
  providerManifestItemCount: unknown;
  providerGapsJson: unknown;
  submissionTenant: unknown;
  submissionDigest: unknown;
  approvalHash: unknown;
  approvalActor: unknown;
  deliveryOperationKey: unknown;
  externalEntryId: unknown;
  externalRevision: unknown;
  deliveryReceipt: unknown;
}): void {
  expect(run.assessment).toBeNull();
  expect(run.editorialEvidenceJson).toBeNull();
  expect(run.editorialPostId).toBeNull();
  expect(run.artifactHash).toBeNull();
  expect(run.localeOutputsJson).toBeNull();
  expect(run.providerManifestId).toBeNull();
  expect(run.providerManifestHash).toBeNull();
  expect(run.providerManifestItemCount).toBeNull();
  expect(run.providerGapsJson).toBeNull();
  expect(run.submissionTenant).toBeNull();
  expect(run.submissionDigest).toBeNull();
  expect(run.approvalHash).toBeNull();
  expect(run.approvalActor).toBeNull();
  expect(run.deliveryOperationKey).toBeNull();
  expect(run.externalEntryId).toBeNull();
  expect(run.externalRevision).toBeNull();
  expect(run.deliveryReceipt).toBeNull();
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

describe("isolated research assessment persistence", () => {
  it("admits a manual-only assessment run atomically with immutable bounded intent on the existing job ledger, replays identically with a new proposed owner, and scopes conflicts by customer", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const job = await createManualJob(database);
    const input = admissionInput(job);

    const admitted = await admitResearchAssessmentRun(database, input, NOW_MS);
    expect(admitted.status).toBe("claimed");
    const { run, intent, dispatch, result } = admitted.record;
    expect(dispatch).toBeNull();
    expect(run).toMatchObject({
      jobId: job.id,
      definitionRevision: job.revision,
      trigger: "manual",
      stage: RESEARCH_ASSESSMENT_CLAIMED_STAGE,
      outcome: "running",
      occurrenceKey: `${RESEARCH_ASSESSMENT_OCCURRENCE_PREFIX}${REQUEST_ID}`,
      attempt: 1,
      leaseOwner: OWNER,
      leaseExpiresAt: LEASE_EXPIRES_AT,
      reasonCode: null,
      reasonDetail: null,
      finishedAt: null,
    });
    expect(result).toBeNull();
    expect(intent).toEqual({
      schemaVersion: RESEARCH_ASSESSMENT_INTENT_SCHEMA,
      ownerId: TENANT,
      jobId: job.id,
      definitionRevision: job.revision,
      siteId: SITE,
      providerAssignment: PROVIDER_ASSIGNMENT,
      assignmentDigest: ASSIGNMENT_DIGEST,
    });
    expectNoArtifactOrDeliveryFields(run);

    // Existing job identity is reused; there is no parallel assessment job/ledger table.
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM content_jobs").get()).toEqual({ n: 1 });
    expect(sqlite.prepare("SELECT job_id AS jobId FROM content_job_runs WHERE id = ?").get(run.id)).toEqual({
      jobId: job.id,
    });
    expect(
      sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%assessment%'")
        .all(),
    ).toEqual([]);

    const raw = sqlite
      .prepare(
        "SELECT research_assessment_intent_json AS intentJson, research_assessment_dispatch_json AS dispatchJson, research_assessment_result_json AS resultJson FROM content_job_runs WHERE id = ?",
      )
      .get(run.id) as { intentJson: string; dispatchJson: string | null; resultJson: string | null };
    expect(raw.dispatchJson).toBeNull();
    expect(raw.resultJson).toBeNull();
    expect(byteLength(raw.intentJson)).toBeLessThanOrEqual(4096);
    const intentBody = JSON.parse(raw.intentJson) as Record<string, unknown>;
    expect(Object.keys(intentBody).sort()).toEqual([
      "assignmentDigest",
      "definitionRevision",
      "jobId",
      "ownerId",
      "providerAssignment",
      "schemaVersion",
      "siteId",
    ]);
    expect(Object.keys(intentBody.providerAssignment as Record<string, unknown>).sort()).toEqual([
      "assignmentId",
      "profileHash",
      "profileId",
      "profileRevision",
      "runId",
      "siteId",
      "tenantId",
      "topicIdentity",
    ]);
    expect(raw.intentJson).not.toContain("Write the fixture assessment article.");
    expect(raw.intentJson).not.toContain(FINDING_VALUE);
    expect(raw.intentJson).not.toContain("provider-secret-token");
    expect(raw.intentJson).not.toMatch(/"report"|"findings"|"secret"|"token"/i);

    // Immutable intent is enforced by the proposed additive SQL as well as the module.
    expect(() =>
      sqlite
        .prepare("UPDATE content_job_runs SET research_assessment_intent_json = ? WHERE id = ?")
        .run("{}", run.id),
    ).toThrow(/research_assessment_intent_immutable/);

    // Existing readers remain scoped to the owning customer.
    expect(await readContentJobRunForCustomer(database, TENANT, job.id, run.id)).toEqual(run);
    expect(await readContentJobRunForCustomer(database, OTHER_TENANT, job.id, run.id)).toBeNull();
    expect(await readResearchAssessmentRunForCustomer(database, TENANT, job.id, run.id)).toEqual(
      admitted.record,
    );
    expect(await readResearchAssessmentRunForCustomer(database, OTHER_TENANT, job.id, run.id)).toBeNull();

    // Assessment rows carry the existing generic queue message shape, but are sent by the
    // assessment-specific path. Generic dispatchContentJob refuses them before any send/mutation.
    const message = queueMessage(run, run.leaseOwner ?? "");
    expect(message).toEqual({
      kind: "content-job",
      version: 1,
      executionId: run.id,
      definitionRevision: job.revision,
      leaseOwner: OWNER,
    });
    expect(isContentJobMessage(message)).toBe(true);
    const sent: ContentJobMessage[] = [];
    expect(
      await dispatchContentJob(
        database,
        run,
        run.leaseOwner ?? "",
        async (queued) => {
          sent.push(queued);
        },
        NOW_MS,
      ),
    ).toBe("failed");
    expect(sent).toEqual([]);
    expect(await readResearchAssessmentRunForCustomer(database, TENANT, job.id, run.id)).toEqual(
      admitted.record,
    );

    // Same request replays the existing occurrence, including with a new proposed leaseOwner;
    // the original lease/dispatch is not rewritten.
    const replayed = await admitResearchAssessmentRun(database, input, NOW_MS + 5_000);
    expect(replayed.status).toBe("replayed");
    expect(replayed.record.run.id).toBe(run.id);
    expect(replayed.record.run.leaseExpiresAt).toBe(LEASE_EXPIRES_AT);
    expect(replayed.record.intent).toEqual(intent);
    const replayedNewOwner = await admitResearchAssessmentRun(
      database,
      admissionInput(job, { leaseOwner: "new-proposed-owner" }),
      NOW_MS + 6_000,
    );
    expect(replayedNewOwner.status).toBe("replayed");
    expect(replayedNewOwner.record.run.id).toBe(run.id);
    expect(replayedNewOwner.record.run.leaseOwner).toBe(OWNER);
    expect(replayedNewOwner.record.dispatch).toBeNull();
    expect(replayedNewOwner.record.intent).toEqual(intent);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM content_job_runs").get()).toEqual({ n: 1 });

    // Conflicting trusted identity or pins for the same customer-scoped occurrence reject.
    const conflicts: Array<[string, AdmitResearchAssessmentRunInput]> = [
      ["provider run", admissionInput(job, { providerAssignment: { runId: "run_other" } })],
      ["provider profile pin", admissionInput(job, { providerAssignment: { profileRevision: 5 } })],
      [
        "assignment digest",
        admissionInput(job, { assignmentDigest: `sha256:${"b".repeat(64)}` }),
      ],
      [
        "site identity",
        admissionInput(job, { siteId: "s_other_site", providerAssignment: { siteId: "s_other_site" } }),
      ],
    ];
    for (const [label, conflicting] of conflicts) {
      await expect(admitResearchAssessmentRun(database, conflicting, NOW_MS), label).rejects.toMatchObject({
        name: "ResearchAssessmentPersistenceError",
        code: "assessment_request_conflict",
      });
    }
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM content_job_runs").get()).toEqual({ n: 1 });
    expect(await readResearchAssessmentRunForCustomer(database, TENANT, job.id, run.id)).toEqual(
      admitted.record,
    );

    // Existing lookup is customer-scoped before exposure: another customer's request for the
    // same job/request id is not told that this occurrence exists.
    await expect(
      admitResearchAssessmentRun(
        database,
        admissionInput(job, {
          ownerId: OTHER_TENANT,
          providerAssignment: { tenantId: OTHER_TENANT },
        }),
        NOW_MS,
      ),
    ).rejects.toMatchObject({ code: "assessment_job_not_found" });

    // Trusted binding and schema bounds reject bad new requests before any row exists.
    await expect(
      admitResearchAssessmentRun(
        database,
        admissionInput(job, {
          requestId: "req-binding",
          providerAssignment: { tenantId: OTHER_TENANT },
        }),
        NOW_MS,
      ),
    ).rejects.toMatchObject({ code: "assessment_binding_mismatch" });
    const withReport = {
      ...admissionInput(job, { requestId: "req-extra" }),
      report: { findings: [FINDING_VALUE] },
    };
    await expect(admitResearchAssessmentRun(database, withReport, NOW_MS)).rejects.toMatchObject({
      code: "invalid_assessment_request",
    });
    const withSecret = {
      ...admissionInput(job, { requestId: "req-extra" }),
      providerAssignment: { ...PROVIDER_ASSIGNMENT, token: "provider-secret-token" },
    };
    await expect(admitResearchAssessmentRun(database, withSecret, NOW_MS)).rejects.toMatchObject({
      code: "invalid_assessment_request",
    });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM content_job_runs").get()).toEqual({ n: 1 });

    // Manual-only: a scheduled job is not eligible for an assessment run.
    const scheduled = await createContentJob(
      database,
      {
        customerId: TENANT,
        contentKind: "article",
        instruction: "A scheduled job cannot carry a manual assessment run.",
        subject: null,
        locales: ["en"],
        destinationRef: SITE,
        target: null,
        schedule: { kind: "recurring", timezone: "UTC", cron: "0 9 * * 1", onceAt: null },
        delivery: "draft",
        createdBy: "fixture-owner",
      },
      NOW_MS,
    );
    await expect(
      admitResearchAssessmentRun(
        database,
        admissionInput(scheduled, { requestId: "req-scheduled" }),
        NOW_MS,
      ),
    ).rejects.toMatchObject({
      code: "assessment_job_not_eligible",
    });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM content_job_runs").get()).toEqual({ n: 1 });
  });

  it("begins inflight with a single-winner CAS and only lets the pinned inflight dispatch complete", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const job = await createManualJob(database);
    const admitted = await admitResearchAssessmentRun(database, admissionInput(job), NOW_MS);
    const { run } = admitted.record;
    const beginInput = {
      customerId: TENANT,
      jobId: job.id,
      runId: run.id,
      leaseOwner: OWNER,
      attempt: 1,
      leaseExpiresAt: LEASE_EXPIRES_AT,
    };
    const baseWrite = {
      customerId: TENANT,
      jobId: job.id,
      runId: run.id,
      leaseOwner: OWNER,
      attempt: 1,
      leaseExpiresAt: LEASE_EXPIRES_AT,
      result: RESULT,
    };

    // Direct result writes from claimed are rejected, even with matching lease credentials.
    expect(await recordResearchAssessmentResult(database, baseWrite, () => (NOW_MS))).toEqual({
      state: "rejected",
      reason: "stage_mismatch",
    });

    // Decision/reason combinations mirror Editorial client rules; invalid pairs fail validation.
    const invalidResults: ResearchAssessmentResult[] = [
      { ...RESULT, decision: "new", reason: "skip_coverage_current" },
      { ...RESULT, decision: "update_existing", reason: "new_topic_uncovered" },
      { ...RESULT, decision: "skip", reason: "new_topic_uncovered" },
      { ...RESULT, decision: "needs_reporting", reason: "unknown_actionable_reason" },
      { ...RESULT, reason: "UPPER_CASE" },
    ];
    for (const invalid of invalidResults) {
      await expect(
        recordResearchAssessmentResult(database, { ...baseWrite, result: invalid }, () => (NOW_MS)),
      ).rejects.toMatchObject({ code: "invalid_assessment_result" });
    }
    const invalidWithReport = {
      ...baseWrite,
      result: { ...RESULT, findings: [FINDING_VALUE] },
    };
    await expect(
      recordResearchAssessmentResult(
        database,
        invalidWithReport as unknown as typeof baseWrite,
        () => (NOW_MS),
      ),
    ).rejects.toMatchObject({ code: "invalid_assessment_result" });
    expect(await readResearchAssessmentRunForCustomer(database, TENANT, job.id, run.id)).toEqual(
      admitted.record,
    );

    const begun = await beginResearchAssessmentAttempt(database, beginInput, () => (NOW_MS));
    expect(begun.state).toBe("started");
    if (begun.state !== "started") return;
    const pinnedDispatch = {
      schemaVersion: RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
      leaseOwner: OWNER,
      attempt: 1,
      leaseExpiresAt: LEASE_EXPIRES_AT,
    };
    expect(begun.record.dispatch).toEqual(pinnedDispatch);
    expect(begun.record.result).toBeNull();
    expect(begun.record.intent).toEqual(admitted.record.intent);
    expect(begun.record.run).toMatchObject({
      outcome: "running",
      stage: RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
      leaseOwner: OWNER,
      attempt: 1,
      leaseExpiresAt: LEASE_EXPIRES_AT,
    });
    expect(await readResearchAssessmentRunForCustomer(database, TENANT, job.id, run.id)).toEqual(
      begun.record,
    );

    // Single winner: a duplicate begin on the inflight run is rejected without touching metadata.
    expect(await beginResearchAssessmentAttempt(database, beginInput, () => (NOW_MS))).toEqual({
      state: "rejected",
      reason: "delivery_in_progress",
    });
    expect(
      sqlite
        .prepare("SELECT research_assessment_dispatch_json AS d FROM content_job_runs WHERE id = ?")
        .get(run.id),
    ).toEqual({
      d: JSON.stringify(pinnedDispatch),
    });
    expect(() =>
      sqlite
        .prepare("UPDATE content_job_runs SET research_assessment_dispatch_json = ? WHERE id = ?")
        .run("{}", run.id),
    ).toThrow(/research_assessment_dispatch_immutable/);

    // Result write fence: owner, attempt, exact expiry, expired clock and stage.
    const rejected = await Promise.all([
      recordResearchAssessmentResult(database, { ...baseWrite, leaseOwner: "other-owner" }, () => (NOW_MS)),
      recordResearchAssessmentResult(database, { ...baseWrite, attempt: 2 }, () => (NOW_MS)),
      recordResearchAssessmentResult(
        database,
        { ...baseWrite, leaseExpiresAt: isoInstant(NOW_MS + 1_000) },
        () => (NOW_MS),
      ),
      recordResearchAssessmentResult(
        database,
        baseWrite,
        () => (NOW_MS + RESEARCH_ASSESSMENT_LEASE_MS + 1_000),
      ),
    ]);
    expect(rejected).toEqual([
      { state: "rejected", reason: "owner_mismatch" },
      { state: "rejected", reason: "attempt_mismatch" },
      { state: "rejected", reason: "lease_mismatch" },
      { state: "rejected", reason: "lease_expired" },
    ]);
    sqlite.prepare("UPDATE content_job_runs SET stage = 'claimed' WHERE id = ?").run(run.id);
    expect(await recordResearchAssessmentResult(database, baseWrite, () => (NOW_MS))).toEqual({
      state: "rejected",
      reason: "stage_mismatch",
    });
    sqlite.prepare("UPDATE content_job_runs SET stage = ? WHERE id = ?").run(
      RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
      run.id,
    );

    const beforeValid = await readResearchAssessmentRunForCustomer(database, TENANT, job.id, run.id);
    expect(beforeValid?.result).toBeNull();
    expectNoArtifactOrDeliveryFields(beforeValid!.run);

    const recorded = await recordResearchAssessmentResult(database, baseWrite, () => (NOW_MS));
    expect(recorded.state).toBe("recorded");
    if (recorded.state !== "recorded") return;
    expect(recorded.record.result).toEqual(RESULT);
    expect(recorded.record.intent).toEqual(admitted.record.intent);
    expect(recorded.record.dispatch).toEqual(pinnedDispatch);
    expect(recorded.record.run).toMatchObject({
      outcome: "held",
      stage: RESEARCH_ASSESSMENT_HELD_STAGE,
      reasonCode: RESEARCH_ASSESSMENT_RESULT_REASON_CODE,
      finishedAt: NOW,
      leaseOwner: null,
      leaseExpiresAt: null,
      attempt: 1,
    });
    expect(recorded.record.run.outcome).not.toBe("succeeded");
    expectNoArtifactOrDeliveryFields(recorded.record.run);
    expect(await readResearchAssessmentRunForCustomer(database, TENANT, job.id, run.id)).toEqual(
      recorded.record,
    );
    expect(await readResearchAssessmentRunForCustomer(database, OTHER_TENANT, job.id, run.id)).toBeNull();
    expect(await listContentJobs(database, { customerId: TENANT, limit: 10 })).toEqual([
      expect.objectContaining({
        id: job.id,
        latestOutcome: null,
        latestStage: null,
        latestReasonCode: null,
      }),
    ]);

    const raw = sqlite
      .prepare(
        "SELECT research_assessment_result_json AS resultJson, research_assessment_intent_json AS intentJson, research_assessment_dispatch_json AS dispatchJson, stage, outcome, assessment, editorial_evidence_json AS evidence, approval_hash AS approvalHash, external_entry_id AS externalEntryId FROM content_job_runs WHERE id = ?",
      )
      .get(run.id) as {
      resultJson: string;
      intentJson: string;
      dispatchJson: string;
      stage: string;
      outcome: string;
      assessment: string | null;
      evidence: string | null;
      approvalHash: string | null;
      externalEntryId: string | null;
    };
    expect(byteLength(raw.resultJson)).toBeLessThanOrEqual(512);
    expect(Object.keys(JSON.parse(raw.resultJson) as Record<string, unknown>).sort()).toEqual([
      "decision",
      "reason",
      "schemaVersion",
    ]);
    expect(raw.resultJson).not.toContain(FINDING_VALUE);
    expect(raw.resultJson).not.toMatch(/"report"|"findings"|"secret"|"token"/i);
    expect(raw).toMatchObject({
      stage: RESEARCH_ASSESSMENT_HELD_STAGE,
      outcome: "held",
      assessment: null,
      evidence: null,
      approvalHash: null,
      externalEntryId: null,
    });
    expect(JSON.parse(raw.dispatchJson)).toEqual(pinnedDispatch);
    expect(raw.intentJson).toBe(
      JSON.stringify({
        schemaVersion: RESEARCH_ASSESSMENT_INTENT_SCHEMA,
        ownerId: TENANT,
        jobId: job.id,
        definitionRevision: job.revision,
        siteId: SITE,
        providerAssignment: PROVIDER_ASSIGNMENT,
        assignmentDigest: ASSIGNMENT_DIGEST,
      }),
    );

    expect(await recordResearchAssessmentResult(database, baseWrite, () => (NOW_MS))).toEqual({
      state: "rejected",
      reason: "already_terminal",
    });
    expect(() =>
      sqlite
        .prepare("UPDATE content_job_runs SET research_assessment_result_json = ? WHERE id = ?")
        .run('{"schemaVersion":"tampered"}', run.id),
    ).toThrow(/research_assessment_result_immutable/);
    expect(await readResearchAssessmentRunForCustomer(database, TENANT, job.id, run.id)).toEqual(
      recorded.record,
    );
  });

  it("self-interrupts only a live pinned dispatch into distinct held interruption with cleared lease and null result", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const job = await createManualJob(database);
    const admitted = await admitResearchAssessmentRun(database, admissionInput(job), NOW_MS);
    const { run, intent } = admitted.record;
    const interruptInput = {
      customerId: TENANT,
      jobId: job.id,
      runId: run.id,
      leaseOwner: OWNER,
      attempt: 1,
      leaseExpiresAt: LEASE_EXPIRES_AT,
    };

    // A never-started run cannot self-interrupt; only an actual begun inflight attempt can.
    expect(await interruptResearchAssessmentRun(database, interruptInput, () => (NOW_MS))).toEqual({
      state: "rejected",
      reason: "stage_mismatch",
    });
    expect(await readResearchAssessmentRunForCustomer(database, TENANT, job.id, run.id)).toEqual(
      admitted.record,
    );

    const begun = await beginResearchAssessmentAttempt(
      database,
      {
        customerId: TENANT,
        jobId: job.id,
        runId: run.id,
        leaseOwner: OWNER,
        attempt: 1,
        leaseExpiresAt: LEASE_EXPIRES_AT,
      },
      () => (NOW_MS),
    );
    expect(begun.state).toBe("started");
    if (begun.state !== "started") return;
    const pinnedDispatch = begun.record.dispatch;

    // Stale/wrong credentials, foreign scope and expiry all lose without mutating the live row.
    expect(
      await interruptResearchAssessmentRun(
        database,
        { ...interruptInput, customerId: OTHER_TENANT },
        () => (NOW_MS),
      ),
    ).toEqual({ state: "rejected", reason: "not_found" });
    expect(
      await interruptResearchAssessmentRun(
        database,
        { ...interruptInput, leaseOwner: "other-owner" },
        () => (NOW_MS),
      ),
    ).toEqual({ state: "rejected", reason: "owner_mismatch" });
    expect(
      await interruptResearchAssessmentRun(database, { ...interruptInput, attempt: 2 }, () => (NOW_MS)),
    ).toEqual({ state: "rejected", reason: "attempt_mismatch" });
    expect(
      await interruptResearchAssessmentRun(
        database,
        { ...interruptInput, leaseExpiresAt: isoInstant(NOW_MS + 1_000) },
        () => (NOW_MS),
      ),
    ).toEqual({ state: "rejected", reason: "lease_mismatch" });
    expect(
      await interruptResearchAssessmentRun(database, interruptInput, () => (LEASE_EXPIRED_MS)),
    ).toEqual({ state: "rejected", reason: "lease_expired" });
    expect(await readResearchAssessmentRunForCustomer(database, TENANT, job.id, run.id)).toEqual(
      begun.record,
    );

    const interrupted = await interruptResearchAssessmentRun(database, interruptInput, () => (NOW_MS));
    expect(interrupted.state).toBe("interrupted");
    if (interrupted.state !== "interrupted") return;
    expect(interrupted.record.result).toBeNull();
    expect(interrupted.record.dispatch).toEqual(pinnedDispatch);
    expect(interrupted.record.intent).toEqual(intent);
    expect(interrupted.record.run).toMatchObject({
      outcome: "held",
      stage: RESEARCH_ASSESSMENT_INTERRUPTED_STAGE,
      reasonCode: RESEARCH_ASSESSMENT_INTERRUPTED_REASON_CODE,
      finishedAt: NOW,
      leaseOwner: null,
      leaseExpiresAt: null,
      attempt: 1,
    });
    expect(interrupted.record.run.reasonDetail).toContain("No recommendation was recorded");
    expect(interrupted.record.run.reasonDetail).not.toContain(FINDING_VALUE);
    expectNoArtifactOrDeliveryFields(interrupted.record.run);
    expect(await readResearchAssessmentRunForCustomer(database, TENANT, job.id, run.id)).toEqual(
      interrupted.record,
    );
    expect(await readResearchAssessmentRunForCustomer(database, OTHER_TENANT, job.id, run.id)).toBeNull();

    // Replay/duplicate interruption, a stale completion and bounded recovery make no change.
    expect(await interruptResearchAssessmentRun(database, interruptInput, () => (NOW_MS))).toEqual({
      state: "rejected",
      reason: "already_terminal",
    });
    expect(
      await recordResearchAssessmentResult(
        database,
        { ...interruptInput, result: RESULT },
        () => (NOW_MS),
      ),
    ).toEqual({ state: "rejected", reason: "already_terminal" });
    expect(
      await recoverExpiredResearchAssessments(
        { database },
        { send: async () => undefined, now: () => LEASE_EXPIRED_MS },
      ),
    ).toEqual([]);
    expect(
      sqlite.prepare("SELECT research_assessment_result_json AS r FROM content_job_runs WHERE id = ?").get(run.id),
    ).toEqual({ r: null });
    expect(await readResearchAssessmentRunForCustomer(database, TENANT, job.id, run.id)).toEqual(
      interrupted.record,
    );
  });

  it("preserves recovered in-flight, terminal result and concurrent interruption fences without overwriting", async () => {
    // A recovered/re-leased inflight row keeps its ambiguity semantics and never self-interrupts.
    {
      const { database, sqlite } = assessmentDatabase();
      seedTwoTenants(sqlite);
      const job = await createManualJob(database);
      const admitted = await admitResearchAssessmentRun(
        database,
        admissionInput(job, { requestId: "req-interrupt-recovered", leaseOwner: "assessment-owner-6" }),
        NOW_MS,
      );
      const begun = await beginResearchAssessmentAttempt(
        database,
        {
          customerId: TENANT,
          jobId: job.id,
          runId: admitted.record.run.id,
          leaseOwner: "assessment-owner-6",
          attempt: 1,
          leaseExpiresAt: LEASE_EXPIRES_AT,
        },
        () => (NOW_MS),
      );
      expect(begun.state).toBe("started");
      let rotated: ResearchAssessmentLeaseRotationDiagnostic | null = null;
      const crashed = await recoverExpiredResearchAssessments(
        { database },
        {
          send: async () => undefined,
          now: () => LEASE_EXPIRED_MS,
          afterLeaseRotation: (entry) => {
            rotated = entry;
            throw new Error("simulated crash after rotation");
          },
        },
      );
      expect(crashed).toEqual([
        expect.objectContaining({ runId: admitted.record.run.id, state: "skipped", reason: "persist_failed" }),
      ]);
      expect(rotated).not.toBeNull();
      if (!rotated) return;
      const recoveryLease = rotated as ResearchAssessmentLeaseRotationDiagnostic;
      const before = await readResearchAssessmentRunForCustomer(
        database,
        TENANT,
        job.id,
        admitted.record.run.id,
      );
      expect(
        await interruptResearchAssessmentRun(
          database,
          {
            customerId: TENANT,
            jobId: job.id,
            runId: admitted.record.run.id,
            leaseOwner: "assessment-owner-6",
            attempt: 1,
            leaseExpiresAt: LEASE_EXPIRES_AT,
          },
          () => (RECOVERY_NOW_MS),
        ),
      ).toEqual({ state: "rejected", reason: "owner_mismatch" });
      expect(
        await interruptResearchAssessmentRun(
          database,
          {
            customerId: TENANT,
            jobId: job.id,
            runId: admitted.record.run.id,
            leaseOwner: recoveryLease.leaseOwner,
            attempt: recoveryLease.attempt,
            leaseExpiresAt: recoveryLease.leaseExpiresAt,
          },
          () => (RECOVERY_NOW_MS),
        ),
      ).toEqual({ state: "rejected", reason: "owner_mismatch" });
      expect(
        await readResearchAssessmentRunForCustomer(database, TENANT, job.id, admitted.record.run.id),
      ).toEqual(before);

      const held = await holdAmbiguousResearchAssessmentRun(
        database,
        {
          customerId: TENANT,
          jobId: job.id,
          runId: admitted.record.run.id,
          recoveryLeaseOwner: recoveryLease.leaseOwner,
          recoveryAttempt: recoveryLease.attempt,
          recoveryLeaseExpiresAt: recoveryLease.leaseExpiresAt,
        },
        () => (RECOVERY_NOW_MS),
      );
      expect(held.state).toBe("held");
      if (held.state !== "held") return;
      expect(
        await interruptResearchAssessmentRun(
          database,
          {
            customerId: TENANT,
            jobId: job.id,
            runId: admitted.record.run.id,
            leaseOwner: recoveryLease.leaseOwner,
            attempt: recoveryLease.attempt,
            leaseExpiresAt: recoveryLease.leaseExpiresAt,
          },
          () => (RECOVERY_NOW_MS),
        ),
      ).toEqual({ state: "rejected", reason: "already_terminal" });
      expect(
        await readResearchAssessmentRunForCustomer(database, TENANT, job.id, admitted.record.run.id),
      ).toEqual(held.record);
    }

    // A recorded recommendation is terminal and never overwritten by an interruption.
    {
      const { database, sqlite } = assessmentDatabase();
      seedTwoTenants(sqlite);
      const job = await createManualJob(database);
      const admitted = await admitResearchAssessmentRun(
        database,
        admissionInput(job, { requestId: "req-interrupt-terminal", leaseOwner: "assessment-owner-7" }),
        NOW_MS,
      );
      const begun = await beginResearchAssessmentAttempt(
        database,
        {
          customerId: TENANT,
          jobId: job.id,
          runId: admitted.record.run.id,
          leaseOwner: "assessment-owner-7",
          attempt: 1,
          leaseExpiresAt: LEASE_EXPIRES_AT,
        },
        () => (NOW_MS),
      );
      expect(begun.state).toBe("started");
      const written = await recordResearchAssessmentResult(
        database,
        {
          customerId: TENANT,
          jobId: job.id,
          runId: admitted.record.run.id,
          leaseOwner: "assessment-owner-7",
          attempt: 1,
          leaseExpiresAt: LEASE_EXPIRES_AT,
          result: RESULT,
        },
        () => (NOW_MS),
      );
      expect(written.state).toBe("recorded");
      if (written.state !== "recorded") return;
      expect(
        await interruptResearchAssessmentRun(
          database,
          {
            customerId: TENANT,
            jobId: job.id,
            runId: admitted.record.run.id,
            leaseOwner: "assessment-owner-7",
            attempt: 1,
            leaseExpiresAt: LEASE_EXPIRES_AT,
          },
          () => (NOW_MS),
        ),
      ).toEqual({ state: "rejected", reason: "already_terminal" });
      expect(
        await readResearchAssessmentRunForCustomer(database, TENANT, job.id, admitted.record.run.id),
      ).toEqual(written.record);
    }

    // Concurrent interruption and completion have one winner and never persist both.
    {
      const { database, sqlite } = assessmentDatabase();
      seedTwoTenants(sqlite);
      const job = await createManualJob(database);
      const admitted = await admitResearchAssessmentRun(
        database,
        admissionInput(job, { requestId: "req-interrupt-race", leaseOwner: "assessment-owner-8" }),
        NOW_MS,
      );
      const begun = await beginResearchAssessmentAttempt(
        database,
        {
          customerId: TENANT,
          jobId: job.id,
          runId: admitted.record.run.id,
          leaseOwner: "assessment-owner-8",
          attempt: 1,
          leaseExpiresAt: LEASE_EXPIRES_AT,
        },
        () => (NOW_MS),
      );
      expect(begun.state).toBe("started");
      const credentials = {
        customerId: TENANT,
        jobId: job.id,
        runId: admitted.record.run.id,
        leaseOwner: "assessment-owner-8",
        attempt: 1,
        leaseExpiresAt: LEASE_EXPIRES_AT,
      };
      const raced = await Promise.all([
        interruptResearchAssessmentRun(database, credentials, () => (NOW_MS)),
        recordResearchAssessmentResult(
          database,
          { ...credentials, result: RESULT },
          () => (NOW_MS),
        ),
      ]);
      expect(
        raced.filter((entry) => entry.state === "interrupted" || entry.state === "recorded"),
      ).toHaveLength(1);
      const final = await readResearchAssessmentRunForCustomer(
        database,
        TENANT,
        job.id,
        admitted.record.run.id,
      );
      const interruptedWon = raced[0]?.state === "interrupted";
      if (interruptedWon) {
        expect(final?.run.stage).toBe(RESEARCH_ASSESSMENT_INTERRUPTED_STAGE);
        expect(final?.result).toBeNull();
      } else {
        expect(final?.run.stage).toBe(RESEARCH_ASSESSMENT_HELD_STAGE);
        expect(final?.result).toEqual(RESULT);
      }
      expect(final?.run.outcome).toBe("held");
      expectNoArtifactOrDeliveryFields(final!.run);
    }
  });

  it("samples each trusted clock only after its final awaited read and rejects exact expiry with zero mutation or further calls", async () => {
    const expectRejectedAtExactExpiry = (
      outcome: unknown,
      events: string[],
      clockReads: number[],
      expiryMs: number,
    ): void => {
      expect(outcome).toEqual({ state: "rejected", reason: "lease_expired" });
      expect(clockReads).toEqual([expiryMs]);
      expect(events.filter((event) => event === "delayed")).toHaveLength(1);
      expect(events.at(-1)).toBe("delayed");
      expect(events.filter((event) => event.startsWith("run:"))).toEqual([]);
      expect(events).not.toContain("batch");
      const delayedIndex = events.indexOf("delayed");
      expect(events.slice(delayedIndex + 1)).toEqual([]);
    };

    // 1. begin: the claimed lease expires at exactly the delayed row read.
    {
      const { database, sqlite } = assessmentDatabase();
      seedTwoTenants(sqlite);
      const job = await createManualJob(database);
      const admitted = await admitResearchAssessmentRun(database, admissionInput(job), NOW_MS);
      const before = await readResearchAssessmentRunForCustomer(
        database,
        TENANT,
        job.id,
        admitted.record.run.id,
      );
      const expiryMs = Date.parse(LEASE_EXPIRES_AT);
      let currentNow = NOW_MS;
      const clockReads: number[] = [];
      const delayed = delayedFinalAssessmentReadDatabase(database, async () => {
        currentNow = expiryMs;
      });
      const outcome = await beginResearchAssessmentAttempt(
        delayed.database,
        {
          customerId: TENANT,
          jobId: job.id,
          runId: admitted.record.run.id,
          leaseOwner: OWNER,
          attempt: 1,
          leaseExpiresAt: LEASE_EXPIRES_AT,
        },
        () => {
          clockReads.push(currentNow);
          return currentNow;
        },
      );
      expectRejectedAtExactExpiry(outcome, delayed.events, clockReads, expiryMs);
      expect(
        await readResearchAssessmentRunForCustomer(database, TENANT, job.id, admitted.record.run.id),
      ).toEqual(before);
    }

    // 2. record result: the pinned inflight lease expires at exactly the delayed row read.
    {
      const { database, sqlite } = assessmentDatabase();
      seedTwoTenants(sqlite);
      const job = await createManualJob(database);
      const admitted = await admitResearchAssessmentRun(database, admissionInput(job), NOW_MS);
      const begun = await beginResearchAssessmentAttempt(
        database,
        {
          customerId: TENANT,
          jobId: job.id,
          runId: admitted.record.run.id,
          leaseOwner: OWNER,
          attempt: 1,
          leaseExpiresAt: LEASE_EXPIRES_AT,
        },
        () => NOW_MS,
      );
      expect(begun.state).toBe("started");
      if (begun.state !== "started") return;
      const before = await readResearchAssessmentRunForCustomer(
        database,
        TENANT,
        job.id,
        admitted.record.run.id,
      );
      const expiryMs = Date.parse(LEASE_EXPIRES_AT);
      let currentNow = NOW_MS;
      const clockReads: number[] = [];
      const delayed = delayedFinalAssessmentReadDatabase(database, async () => {
        currentNow = expiryMs;
      });
      const outcome = await recordResearchAssessmentResult(
        delayed.database,
        {
          customerId: TENANT,
          jobId: job.id,
          runId: admitted.record.run.id,
          leaseOwner: OWNER,
          attempt: 1,
          leaseExpiresAt: LEASE_EXPIRES_AT,
          result: RESULT,
        },
        () => {
          clockReads.push(currentNow);
          return currentNow;
        },
      );
      expectRejectedAtExactExpiry(outcome, delayed.events, clockReads, expiryMs);
      expect(
        await readResearchAssessmentRunForCustomer(database, TENANT, job.id, admitted.record.run.id),
      ).toEqual(before);
    }

    // 3. interrupt: the pinned inflight lease expires at exactly the delayed row read.
    {
      const { database, sqlite } = assessmentDatabase();
      seedTwoTenants(sqlite);
      const job = await createManualJob(database);
      const admitted = await admitResearchAssessmentRun(database, admissionInput(job), NOW_MS);
      const begun = await beginResearchAssessmentAttempt(
        database,
        {
          customerId: TENANT,
          jobId: job.id,
          runId: admitted.record.run.id,
          leaseOwner: OWNER,
          attempt: 1,
          leaseExpiresAt: LEASE_EXPIRES_AT,
        },
        () => NOW_MS,
      );
      expect(begun.state).toBe("started");
      if (begun.state !== "started") return;
      const before = await readResearchAssessmentRunForCustomer(
        database,
        TENANT,
        job.id,
        admitted.record.run.id,
      );
      const expiryMs = Date.parse(LEASE_EXPIRES_AT);
      let currentNow = NOW_MS;
      const clockReads: number[] = [];
      const delayed = delayedFinalAssessmentReadDatabase(database, async () => {
        currentNow = expiryMs;
      });
      const outcome = await interruptResearchAssessmentRun(
        delayed.database,
        {
          customerId: TENANT,
          jobId: job.id,
          runId: admitted.record.run.id,
          leaseOwner: OWNER,
          attempt: 1,
          leaseExpiresAt: LEASE_EXPIRES_AT,
        },
        () => {
          clockReads.push(currentNow);
          return currentNow;
        },
      );
      expectRejectedAtExactExpiry(outcome, delayed.events, clockReads, expiryMs);
      expect(
        await readResearchAssessmentRunForCustomer(database, TENANT, job.id, admitted.record.run.id),
      ).toEqual(before);
    }

    // 4. hold ambiguous: the authoritative recovery lease expires at exactly the delayed read.
    {
      const { database, sqlite } = assessmentDatabase();
      seedTwoTenants(sqlite);
      const job = await createManualJob(database);
      const admitted = await admitResearchAssessmentRun(
        database,
        admissionInput(job, { requestId: "req-clock-hold", leaseOwner: "clock-owner-hold" }),
        NOW_MS,
      );
      const begun = await beginResearchAssessmentAttempt(
        database,
        {
          customerId: TENANT,
          jobId: job.id,
          runId: admitted.record.run.id,
          leaseOwner: "clock-owner-hold",
          attempt: 1,
          leaseExpiresAt: LEASE_EXPIRES_AT,
        },
        () => NOW_MS,
      );
      expect(begun.state).toBe("started");
      let rotated: ResearchAssessmentLeaseRotationDiagnostic | null = null;
      const crashed = await recoverExpiredResearchAssessments(
        { database },
        {
          send: async () => undefined,
          now: () => LEASE_EXPIRED_MS,
          afterLeaseRotation: (entry) => {
            rotated = entry;
            throw new Error("simulated crash after rotation");
          },
        },
      );
      expect(crashed).toEqual([
        expect.objectContaining({
          runId: admitted.record.run.id,
          state: "skipped",
          reason: "persist_failed",
        }),
      ]);
      expect(rotated).not.toBeNull();
      if (!rotated) return;
      const recoveryLease = rotated as ResearchAssessmentLeaseRotationDiagnostic;
      const before = await readResearchAssessmentRunForCustomer(
        database,
        TENANT,
        job.id,
        admitted.record.run.id,
      );
      const expiryMs = Date.parse(recoveryLease.leaseExpiresAt);
      let currentNow = RECOVERY_NOW_MS;
      const clockReads: number[] = [];
      const delayed = delayedFinalAssessmentReadDatabase(database, async () => {
        currentNow = expiryMs;
      });
      const outcome = await holdAmbiguousResearchAssessmentRun(
        delayed.database,
        {
          customerId: TENANT,
          jobId: job.id,
          runId: admitted.record.run.id,
          recoveryLeaseOwner: recoveryLease.leaseOwner,
          recoveryAttempt: recoveryLease.attempt,
          recoveryLeaseExpiresAt: recoveryLease.leaseExpiresAt,
        },
        () => {
          clockReads.push(currentNow);
          return currentNow;
        },
      );
      expectRejectedAtExactExpiry(outcome, delayed.events, clockReads, expiryMs);
      expect(
        await readResearchAssessmentRunForCustomer(database, TENANT, job.id, admitted.record.run.id),
      ).toEqual(before);
    }
  });

  it("treats pre-start re-lease as safe: begins and completes only with the replacement dispatch credentials", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const job = await createManualJob(database);
    const admitted = await admitResearchAssessmentRun(
      database,
      admissionInput(job, { requestId: "req-pre-start", leaseOwner: "assessment-owner-2" }),
      NOW_MS,
    );
    const { run, intent } = admitted.record;
    expect(admitted.record.dispatch).toBeNull();

    // Direct result from claimed fails; never-started lease recovery is not an ambiguous hold.
    expect(
      await recordResearchAssessmentResult(
        database,
        {
          customerId: TENANT,
          jobId: job.id,
          runId: run.id,
          leaseOwner: "assessment-owner-2",
          attempt: 1,
          leaseExpiresAt: LEASE_EXPIRES_AT,
          result: PRE_START_RESULT,
        },
        () => (NOW_MS),
      ),
    ).toEqual({ state: "rejected", reason: "stage_mismatch" });

    // Generic recovery excludes assessment runs; the bounded assessment recovery service requeues
    // the expired never-started claimed run with one atomic lease CAS.
    const genericRecovered = await recoverExpiredExecutions(database, LEASE_EXPIRED_MS);
    expect(genericRecovered).toEqual([]);
    expect(
      await readResearchAssessmentRunForCustomer(database, TENANT, job.id, run.id),
    ).toEqual(admitted.record);
    const sent: ContentJobMessage[] = [];
    const recoveryOutcomes = await recoverExpiredResearchAssessments(
      { database },
      {
        send: async (message) => {
          sent.push(message);
        },
        now: () => LEASE_EXPIRED_MS,
      },
    );
    expect(recoveryOutcomes).toHaveLength(1);
    const recoveryOutcome = recoveryOutcomes[0]!;
    expect(recoveryOutcome.state).toBe("requeued");
    if (recoveryOutcome.state !== "requeued") return;
    const recoveredOwner = recoveryOutcome.leaseOwner;
    const recoveredLeaseExpiresAt = recoveryOutcome.record.run.leaseExpiresAt ?? "";
    expect(recoveredOwner).toMatch(/^recover:/);
    expect(sent).toEqual([queueMessage(recoveryOutcome.record.run, recoveredOwner)]);
    expect(recoveryOutcome.record.run).toMatchObject({
      id: run.id,
      stage: RESEARCH_ASSESSMENT_CLAIMED_STAGE,
      outcome: "running",
      attempt: 2,
    });
    const afterRecovery = await readResearchAssessmentRunForCustomer(database, TENANT, job.id, run.id);
    expect(afterRecovery?.intent).toEqual(intent);
    expect(afterRecovery?.dispatch).toBeNull();
    expect(afterRecovery?.result).toBeNull();
    expect(
      await holdAmbiguousResearchAssessmentRun(
        database,
        {
          customerId: TENANT,
          jobId: job.id,
          runId: run.id,
          recoveryLeaseOwner: recoveredOwner,
          recoveryAttempt: 2,
          recoveryLeaseExpiresAt: recoveredLeaseExpiresAt,
        },
        () => (RECOVERY_NOW_MS),
      ),
    ).toEqual({ state: "rejected", reason: "stage_mismatch" });

    // Re-leased claimed run still cannot complete directly with replacement credentials.
    expect(
      await recordResearchAssessmentResult(
        database,
        {
          customerId: TENANT,
          jobId: job.id,
          runId: run.id,
          leaseOwner: recoveredOwner,
          attempt: 2,
          leaseExpiresAt: recoveredLeaseExpiresAt,
          result: PRE_START_RESULT,
        },
        () => (RECOVERY_NOW_MS),
      ),
    ).toEqual({ state: "rejected", reason: "stage_mismatch" });

    // Stale original owner cannot begin the re-leased claimed run.
    expect(
      await beginResearchAssessmentAttempt(
        database,
        {
          customerId: TENANT,
          jobId: job.id,
          runId: run.id,
          leaseOwner: "assessment-owner-2",
          attempt: 1,
          leaseExpiresAt: LEASE_EXPIRES_AT,
        },
        () => (RECOVERY_NOW_MS),
      ),
    ).toEqual({ state: "rejected", reason: "owner_mismatch" });

    const begun = await beginResearchAssessmentAttempt(
      database,
      {
        customerId: TENANT,
        jobId: job.id,
        runId: run.id,
        leaseOwner: recoveredOwner,
        attempt: 2,
        leaseExpiresAt: recoveredLeaseExpiresAt,
      },
      () => (RECOVERY_NOW_MS),
    );
    expect(begun.state).toBe("started");
    if (begun.state !== "started") return;
    expect(begun.record.dispatch).toEqual({
      schemaVersion: RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
      leaseOwner: recoveredOwner,
      attempt: 2,
      leaseExpiresAt: recoveredLeaseExpiresAt,
    });
    expect(begun.record.run.stage).toBe(RESEARCH_ASSESSMENT_INFLIGHT_STAGE);

    // Stale original credentials cannot complete the newly begun replacement dispatch.
    expect(
      await recordResearchAssessmentResult(
        database,
        {
          customerId: TENANT,
          jobId: job.id,
          runId: run.id,
          leaseOwner: "assessment-owner-2",
          attempt: 1,
          leaseExpiresAt: LEASE_EXPIRES_AT,
          result: PRE_START_RESULT,
        },
        () => (RECOVERY_NOW_MS),
      ),
    ).toEqual({ state: "rejected", reason: "owner_mismatch" });

    const recorded = await recordResearchAssessmentResult(
      database,
      {
        customerId: TENANT,
        jobId: job.id,
        runId: run.id,
        leaseOwner: recoveredOwner,
        attempt: 2,
        leaseExpiresAt: recoveredLeaseExpiresAt,
        result: PRE_START_RESULT,
      },
      () => (RECOVERY_NOW_MS),
    );
    expect(recorded.state).toBe("recorded");
    if (recorded.state !== "recorded") return;
    expect(recorded.record.result).toEqual(PRE_START_RESULT);
    expect(recorded.record.dispatch).toEqual(begun.record.dispatch);
    expect(recorded.record.run).toMatchObject({
      outcome: "held",
      stage: RESEARCH_ASSESSMENT_HELD_STAGE,
      reasonCode: RESEARCH_ASSESSMENT_RESULT_REASON_CODE,
      attempt: 2,
      finishedAt: isoInstant(RECOVERY_NOW_MS),
      leaseOwner: null,
      leaseExpiresAt: null,
    });
    expect(recorded.record.run.outcome).not.toBe("succeeded");
    expectNoArtifactOrDeliveryFields(recorded.record.run);
    expect(
      sqlite
        .prepare("SELECT COUNT(*) AS n FROM content_job_runs WHERE job_id = ?")
        .get(job.id),
    ).toEqual({ n: 1 });
  });

  it("rejects stale completions including replacement credentials and reconciles only post-start recovery with the explicit recovery lease", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const job = await createManualJob(database);
    const admitted = await admitResearchAssessmentRun(
      database,
      admissionInput(job, { requestId: "req-post-start", leaseOwner: "assessment-owner-3" }),
      NOW_MS,
    );
    const { run, intent } = admitted.record;
    const begun = await beginResearchAssessmentAttempt(
      database,
      {
        customerId: TENANT,
        jobId: job.id,
        runId: run.id,
        leaseOwner: "assessment-owner-3",
        attempt: 1,
        leaseExpiresAt: LEASE_EXPIRES_AT,
      },
      () => (NOW_MS),
    );
    expect(begun.state).toBe("started");
    if (begun.state !== "started") return;
    const pinnedDispatch = begun.record.dispatch;
    expect(pinnedDispatch).not.toBeNull();

    const genericRecovered = await recoverExpiredExecutions(database, LEASE_EXPIRED_MS);
    expect(genericRecovered).toEqual([]);
    expect(
      await readResearchAssessmentRunForCustomer(database, TENANT, job.id, run.id),
    ).toEqual(begun.record);
    // Crash immediately after the assessment recovery CAS rotates the expired inflight lease.
    // The row is re-leased, pending direct reconciliation, with no queue send or external call.
    let rotated: ResearchAssessmentLeaseRotationDiagnostic | null = null;
    const crashedSend = vi.fn();
    const crashedOutcomes = await recoverExpiredResearchAssessments(
      { database },
      {
        send: crashedSend,
        now: () => LEASE_EXPIRED_MS,
        afterLeaseRotation: (entry) => {
          rotated = entry;
          throw new Error("simulated crash after lease rotation");
        },
      },
    );
    expect(crashedSend).not.toHaveBeenCalled();
    expect(crashedOutcomes).toEqual([
      expect.objectContaining({ runId: run.id, state: "skipped", reason: "persist_failed" }),
    ]);
    expect(rotated).not.toBeNull();
    if (!rotated) return;
    const recoveryLease = rotated as ResearchAssessmentLeaseRotationDiagnostic;
    const recoveryOwner = recoveryLease.leaseOwner;
    const recoveryLeaseExpiresAt = recoveryLease.leaseExpiresAt;
    expect(recoveryOwner).toMatch(/^recover:/);
    expect(recoveryOwner).not.toBe("assessment-owner-3");
    expect(recoveryLease).toMatchObject({
      stage: "inflight",
      attempt: 2,
    });
    const afterRecovery = await readResearchAssessmentRunForCustomer(database, TENANT, job.id, run.id);
    expect(afterRecovery?.run).toMatchObject({
      id: run.id,
      stage: RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
      outcome: "running",
      attempt: 2,
    });
    expect(afterRecovery?.dispatch).toEqual(pinnedDispatch);
    expect(afterRecovery?.result).toBeNull();
    expect(afterRecovery?.intent).toEqual(intent);

    // Original worker's stale completion: pinned dispatch matches input but current lease moved.
    expect(
      await recordResearchAssessmentResult(
        database,
        {
          customerId: TENANT,
          jobId: job.id,
          runId: run.id,
          leaseOwner: "assessment-owner-3",
          attempt: 1,
          leaseExpiresAt: LEASE_EXPIRES_AT,
          result: RESULT,
        },
        () => (RECOVERY_NOW_MS),
      ),
    ).toEqual({ state: "rejected", reason: "owner_mismatch" });

    // Completion with the replacement recovery credentials matches the current row but was
    // never the actual begin dispatch, so it cannot complete.
    expect(
      await recordResearchAssessmentResult(
        database,
        {
          customerId: TENANT,
          jobId: job.id,
          runId: run.id,
          leaseOwner: recoveryOwner,
          attempt: 2,
          leaseExpiresAt: recoveryLeaseExpiresAt,
          result: RESULT,
        },
        () => (RECOVERY_NOW_MS),
      ),
    ).toEqual({ state: "rejected", reason: "owner_mismatch" });

    // Reconciliation requires explicit recovery lease credentials, not inferred current-row ones.
    expect(
      await holdAmbiguousResearchAssessmentRun(
        database,
        {
          customerId: TENANT,
          jobId: job.id,
          runId: run.id,
          recoveryLeaseOwner: "assessment-owner-3",
          recoveryAttempt: 1,
          recoveryLeaseExpiresAt: LEASE_EXPIRES_AT,
        },
        () => (RECOVERY_NOW_MS),
      ),
    ).toEqual({ state: "rejected", reason: "owner_mismatch" });
    expect(
      await holdAmbiguousResearchAssessmentRun(
        database,
        {
          customerId: TENANT,
          jobId: job.id,
          runId: run.id,
          recoveryLeaseOwner: recoveryOwner,
          recoveryAttempt: 2,
          recoveryLeaseExpiresAt: isoInstant(RECOVERY_NOW_MS + 1_000),
        },
        () => (RECOVERY_NOW_MS),
      ),
    ).toEqual({ state: "rejected", reason: "lease_mismatch" });
    expect(
      await holdAmbiguousResearchAssessmentRun(
        database,
        {
          customerId: TENANT,
          jobId: job.id,
          runId: run.id,
          recoveryLeaseOwner: recoveryOwner,
          recoveryAttempt: 2,
          recoveryLeaseExpiresAt: recoveryLeaseExpiresAt,
        },
        () => (Date.parse(recoveryLeaseExpiresAt) + 1),
      ),
    ).toEqual({ state: "rejected", reason: "lease_expired" });
    expect(await readResearchAssessmentRunForCustomer(database, TENANT, job.id, run.id)).toEqual(
      afterRecovery,
    );

    const held = await holdAmbiguousResearchAssessmentRun(
      database,
      {
        customerId: TENANT,
        jobId: job.id,
        runId: run.id,
        recoveryLeaseOwner: recoveryOwner,
        recoveryAttempt: 2,
        recoveryLeaseExpiresAt: recoveryLeaseExpiresAt,
      },
      () => (RECOVERY_NOW_MS),
    );
    expect(held.state).toBe("held");
    if (held.state !== "held") return;
    expect(held.record.result).toBeNull();
    expect(held.record.intent).toEqual(intent);
    expect(held.record.dispatch).toEqual(pinnedDispatch);
    expect(held.record.run).toMatchObject({
      outcome: "held",
      stage: RESEARCH_ASSESSMENT_RECONCILIATION_STAGE,
      reasonCode: RESEARCH_ASSESSMENT_RECONCILIATION_REASON_CODE,
      finishedAt: isoInstant(RECOVERY_NOW_MS),
      leaseOwner: null,
      leaseExpiresAt: null,
      attempt: 2,
    });
    expect(held.record.run.reasonDetail).toContain("Reconciliation is required");
    expect(held.record.run.reasonDetail).not.toContain(FINDING_VALUE);
    expectNoArtifactOrDeliveryFields(held.record.run);

    expect(await readResearchAssessmentRunForCustomer(database, TENANT, job.id, run.id)).toEqual(
      held.record,
    );
    expect(await readResearchAssessmentRunForCustomer(database, OTHER_TENANT, job.id, run.id)).toBeNull();
    expect(await listContentJobs(database, { customerId: TENANT, limit: 10 })).toEqual([
      expect.objectContaining({
        id: job.id,
        latestOutcome: null,
        latestStage: null,
        latestReasonCode: null,
      }),
    ]);

    // Replaying the hold or a stale completion after terminal reconciliation changes nothing.
    expect(
      await holdAmbiguousResearchAssessmentRun(
        database,
        {
          customerId: TENANT,
          jobId: job.id,
          runId: run.id,
          recoveryLeaseOwner: recoveryOwner,
          recoveryAttempt: 2,
          recoveryLeaseExpiresAt: recoveryLeaseExpiresAt,
        },
        () => (RECOVERY_NOW_MS),
      ),
    ).toEqual({ state: "rejected", reason: "already_terminal" });
    expect(
      await recordResearchAssessmentResult(
        database,
        {
          customerId: TENANT,
          jobId: job.id,
          runId: run.id,
          leaseOwner: recoveryOwner,
          attempt: 2,
          leaseExpiresAt: recoveryLeaseExpiresAt,
          result: RESULT,
        },
        () => (RECOVERY_NOW_MS),
      ),
    ).toEqual({ state: "rejected", reason: "already_terminal" });
    expect(await readResearchAssessmentRunForCustomer(database, TENANT, job.id, run.id)).toEqual(
      held.record,
    );
    expect(
      sqlite.prepare("SELECT research_assessment_result_json AS r FROM content_job_runs WHERE id = ?").get(run.id),
    ).toEqual({ r: null });
  });

  it("has one begin winner under concurrent deliveries", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const job = await createManualJob(database);
    const admitted = await admitResearchAssessmentRun(
      database,
      admissionInput(job, { requestId: "req-race", leaseOwner: "assessment-owner-4" }),
      NOW_MS,
    );
    const { run } = admitted.record;
    const beginInput = {
      customerId: TENANT,
      jobId: job.id,
      runId: run.id,
      leaseOwner: "assessment-owner-4",
      attempt: 1,
      leaseExpiresAt: LEASE_EXPIRES_AT,
    };
    const results = await Promise.all([
      beginResearchAssessmentAttempt(database, beginInput, () => (NOW_MS)),
      beginResearchAssessmentAttempt(database, beginInput, () => (NOW_MS)),
    ]);
    expect(results.map((result) => result.state).sort()).toEqual(["rejected", "started"]);
    const winner = results.find((result) => result.state === "started");
    const loser = results.find((result) => result.state === "rejected");
    expect(winner).toBeDefined();
    expect(loser).toBeDefined();
    if (!winner || winner.state !== "started" || !loser || loser.state !== "rejected") return;
    expect(["delivery_in_progress", "fence_lost"]).toContain(loser.reason);
    expect(winner.record.dispatch).toEqual({
      schemaVersion: RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
      leaseOwner: "assessment-owner-4",
      attempt: 1,
      leaseExpiresAt: LEASE_EXPIRES_AT,
    });
    expect(winner.record.run.stage).toBe(RESEARCH_ASSESSMENT_INFLIGHT_STAGE);
    expect(winner.record.result).toBeNull();
    expect(await readResearchAssessmentRunForCustomer(database, TENANT, job.id, run.id)).toEqual(
      winner.record,
    );
    expect(
      sqlite.prepare("SELECT COUNT(*) AS n FROM content_job_runs WHERE job_id = ?").get(job.id),
    ).toEqual({ n: 1 });
  });

  it("keeps assessment runs out of generic manual claim, approval, delivery and generation", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const job = await createManualJob(database);
    const admitted = await admitResearchAssessmentRun(
      database,
      admissionInput(job, { requestId: "req-generic", leaseOwner: "assessment-owner-5" }),
      NOW_MS,
    );
    const { run } = admitted.record;
    const destination = new CmsDestination();
    const provider = new FakeProvider();
    const editorial = new FakeEditorial();
    const deps = depsFor({ destination, provider, editorial, now: () => NOW_MS });

    // Generic executor excludes the assessment row before any external call or mutation.
    const message = queueMessage(run, run.leaseOwner ?? "");
    const executed = await runContentJob(database, message, deps, NOW_MS);
    expect(executed.state).toBe("running");
    expect(destination.writeCalls).toBe(0);
    expect(destination.readCalls).toBe(0);
    expect(provider.composeCalls).toBe(0);
    expect(editorial.submitCalls).toHaveLength(0);
    expect(editorial.observeCalls).toBe(0);
    expect(await readResearchAssessmentRunForCustomer(database, TENANT, job.id, run.id)).toEqual(
      admitted.record,
    );

    // Approval excludes the assessment row before any Editorial check or update.
    const approval = await approveContentJobArtifact(database, TENANT, job.id, run.id, "actor", NOW_MS);
    expect(approval).toEqual({ error: "run_not_approvable" });
    expect(
      sqlite
        .prepare("SELECT approval_hash AS h, approval_actor AS a, assessment, outcome FROM content_job_runs WHERE id = ?")
        .get(run.id),
    ).toEqual({ h: null, a: null, assessment: null, outcome: "running" });

    // Generic manual claim ignores the active assessment run and creates a generic occurrence.
    const genericClaim = await claimManualOccurrence(database, TENANT, job.id, { now: NOW_MS });
    expect(genericClaim?.created).toBe(true);
    expect(genericClaim?.run.id).not.toBe(run.id);
    expect(genericClaim?.run.stage).toBe("claimed");
    expect(genericClaim?.run.occurrenceKey).toMatch(/^manual:/);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM content_job_runs").get()).toEqual({ n: 2 });

    const begun = await beginResearchAssessmentAttempt(
      database,
      {
        customerId: TENANT,
        jobId: job.id,
        runId: run.id,
        leaseOwner: "assessment-owner-5",
        attempt: 1,
        leaseExpiresAt: LEASE_EXPIRES_AT,
      },
      () => (NOW_MS),
    );
    expect(begun.state).toBe("started");
    const inflightExecution = await runContentJob(database, message, deps, NOW_MS);
    expect(inflightExecution.state).toBe("running");
    expect(destination.writeCalls).toBe(0);
    expect(provider.composeCalls).toBe(0);
    expect(editorial.submitCalls).toHaveLength(0);
    expect(editorial.observeCalls).toBe(0);

    const recorded = await recordResearchAssessmentResult(
      database,
      {
        customerId: TENANT,
        jobId: job.id,
        runId: run.id,
        leaseOwner: "assessment-owner-5",
        attempt: 1,
        leaseExpiresAt: LEASE_EXPIRES_AT,
        result: RESULT,
      },
      () => (NOW_MS),
    );
    expect(recorded.state).toBe("recorded");

    // Even a terminal assessment hold is excluded from approval by its markers.
    const approvalAfterHold = await approveContentJobArtifact(database, TENANT, job.id, run.id, "actor", NOW_MS);
    expect(approvalAfterHold).toEqual({ error: "run_not_approvable" });

    // A terminal assessment hold is returned as-is by the generic executor, with no calls.
    const afterTerminal = await runContentJob(database, message, deps, NOW_MS);
    expect(afterTerminal.state).toBe("held");
    expect(destination.writeCalls).toBe(0);
    expect(destination.readCalls).toBe(0);
    expect(provider.composeCalls).toBe(0);
    expect(editorial.submitCalls).toHaveLength(0);
    expect(editorial.observeCalls).toBe(0);
    if (recorded.state === "recorded") {
      expectNoArtifactOrDeliveryFields(recorded.record.run);
    }
  });
});
