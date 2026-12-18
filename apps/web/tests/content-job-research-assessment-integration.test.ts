import { describe, expect, it } from "vitest";

import {
  approveContentJobArtifact,
  claimManualOccurrence,
  createContentJob,
  dispatchContentJob,
  openHold,
  queueMessage,
  readContentJobRun,
  recoverExpiredExecutions,
  rescheduleContentJob,
  resumeGenerationObservation,
  retryContentJobDelivery,
  runContentJob,
  setContentJobState,
  sweepContentJobs,
  type ContentJob,
  type ContentJobMessage,
  type ContentJobRun,
} from "@/lib/content-jobs";
import { destinationAuthorised } from "@/lib/content-destinations";
import { readContentJobMapping } from "@/lib/content-job-mapping";
import { isoInstant } from "@/lib/content-job-schedule";
import { genericRunMarkersSql, isAssessmentRun } from "@/lib/content-job-run-markers";
import {
  RESEARCH_ASSESSMENT_LEASE_MS,
  RESEARCH_ASSESSMENT_RESULT_SCHEMA,
  admitResearchAssessmentRun,
  beginResearchAssessmentAttempt,
  readResearchAssessmentRunForCustomer,
  recordResearchAssessmentResult,
  type ResearchAssessmentProviderAssignment,
  type ResearchAssessmentRunRecord,
} from "@/lib/content-job-research-assessment";
import { CmsDestination, FakeEditorial, FakeProvider, depsFor } from "./fixtures/content-jobs-fakes";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";
import type { D1Database } from "@/lib/d1";

/**
 * Platform integration proof for mixed ordinary and assessment runs sharing the content-job
 * ledger. Generic claim, recovery sweep, executor, approval, delivery reconciliation and
 * observation resume use only ordinary pre-0062 stage/occurrence markers for exclusion and
 * never invoke assessment dependencies, generation, queue sends or mutations.
 */

const TENANT = "t_api_fixture";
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

function mixedDatabase(): ReturnType<typeof testDatabase> {
  const fixture = testDatabase();
  seedTenant(fixture.sqlite, TENANT, SITE);
  return fixture;
}

function plainDatabase(): ReturnType<typeof testDatabase> {
  const fixture = testDatabase({ beforeMigration: "0062_content_job_research_assessment.sql" });
  seedTenant(fixture.sqlite, TENANT, SITE);
  return fixture;
}

async function makeJob(
  database: D1Database,
  overrides: Partial<Parameters<typeof createContentJob>[1]> = {},
): Promise<ContentJob> {
  return createContentJob(
    database,
    {
      customerId: TENANT,
      contentKind: "article",
      instruction: "Write an article about the winter menu",
      destinationRef: SITE,
      locales: ["en"],
      createdBy: "fixture-owner",
      ...overrides,
    },
    NOW_MS,
  );
}

async function admitAssessmentRun(
  database: D1Database,
  job: ContentJob,
  requestId: string,
  leaseOwner: string,
): Promise<ResearchAssessmentRunRecord> {
  const admitted = await admitResearchAssessmentRun(
    database,
    {
      requestId,
      ownerId: TENANT,
      jobId: job.id,
      definitionRevision: job.revision,
      siteId: SITE,
      leaseOwner,
      providerAssignment: PROVIDER_ASSIGNMENT,
      assignmentDigest: ASSIGNMENT_DIGEST,
    },
    NOW_MS,
  );
  expect(admitted.status).toBe("claimed");
  return admitted.record;
}

async function beginAssessmentRun(
  database: D1Database,
  job: ContentJob,
  run: ContentJobRun,
  leaseOwner: string,
): Promise<ResearchAssessmentRunRecord> {
  const begun = await beginResearchAssessmentAttempt(
    database,
    {
      customerId: TENANT,
      jobId: job.id,
      runId: run.id,
      leaseOwner,
      attempt: run.attempt,
      leaseExpiresAt: run.leaseExpiresAt ?? "",
    },
    () => (NOW_MS),
  );
  expect(begun.state).toBe("started");
  if (begun.state !== "started") throw new Error("assessment begin did not start");
  return begun.record;
}

function mappedDeps(
  database: D1Database,
  destination = new CmsDestination(),
  provider = new FakeProvider(),
  editorial = new FakeEditorial(),
) {
  const deps = depsFor({ destination, provider, editorial });
  return {
    ...deps,
    destinationFor: async (customerId: string, target: Parameters<typeof deps.destinationFor>[1]) =>
      (await destinationAuthorised(database, customerId, target.reference)) ? destination : null,
    mappingFor: (customerId: string, destinationRef: string) =>
      readContentJobMapping(database, customerId, destinationRef),
  };
}

function messageFor(run: ContentJobRun): ContentJobMessage {
  return queueMessage(run, run.leaseOwner ?? "");
}

async function drive(
  database: D1Database,
  runId: string,
  deps: ReturnType<typeof mappedDeps>,
  nowMs = NOW_MS,
) {
  let run = (await readContentJobRun(database, runId))!;
  let result = await runContentJob(database, messageFor(run), deps, nowMs);
  for (let index = 0; index < 4 && result.state === "running"; index += 1) {
    run = (await readContentJobRun(database, runId))!;
    result = await runContentJob(database, messageFor(run), deps, nowMs);
  }
  return result;
}

describe("research-assessment exclusions from generic content-job paths", () => {
  it("shares an alias-safe marker predicate that excludes either assessment marker", () => {
    expect(genericRunMarkersSql()).toBe(
      "stage NOT GLOB 'research_assessment_*' AND occurrence_key NOT GLOB 'research_assessment:*'",
    );
    expect(genericRunMarkersSql("r2")).toBe(
      "r2.stage NOT GLOB 'research_assessment_*' AND r2.occurrence_key NOT GLOB 'research_assessment:*'",
    );
    expect(() => genericRunMarkersSql("r; drop table content_job_runs")).toThrow(RangeError);
    expect(isAssessmentRun({ stage: "research_assessment_held", occurrenceKey: "manual:x" })).toBe(true);
    expect(isAssessmentRun({ stage: "claimed", occurrenceKey: "research_assessment:x" })).toBe(true);
    expect(isAssessmentRun({ stage: "claimed", occurrenceKey: "manual:x" })).toBe(false);
  });

  it("generic dispatch refuses assessment rows by either marker with zero sends and no dispatch-failure mutation", async () => {
    const { database, sqlite } = mixedDatabase();
    const job = await makeJob(database);
    const assessment = await admitAssessmentRun(
      database,
      job,
      "req-dispatch-guard",
      "assessment-dispatch-owner",
    );
    const before = await readResearchAssessmentRunForCustomer(
      database,
      TENANT,
      job.id,
      assessment.run.id,
    );
    const sent: ContentJobMessage[] = [];
    expect(
      await dispatchContentJob(
        database,
        assessment.run,
        assessment.run.leaseOwner ?? "",
        async (message) => {
          sent.push(message);
        },
        NOW_MS,
      ),
    ).toBe("failed");
    expect(sent).toEqual([]);
    expect(
      await dispatchContentJob(
        database,
        assessment.run,
        assessment.run.leaseOwner ?? "",
        null,
        NOW_MS,
      ),
    ).toBe("failed");
    expect(
      await readResearchAssessmentRunForCustomer(database, TENANT, job.id, assessment.run.id),
    ).toEqual(before);

    // A missing persisted row fails closed with zero sends rather than dispatching an unverified claim.
    const missingJob = await makeJob(database);
    const missingClaim = await claimManualOccurrence(database, TENANT, missingJob.id, {
      requestId: "missing-dispatch-row",
      now: NOW_MS,
    });
    expect(missingClaim?.created).toBe(true);
    if (!missingClaim) return;
    sqlite.prepare("DELETE FROM content_job_runs WHERE id = ?").run(missingClaim.run.id);
    const missingSent: ContentJobMessage[] = [];
    expect(
      await dispatchContentJob(
        database,
        missingClaim.run,
        missingClaim.run.leaseOwner ?? "",
        async (message) => {
          missingSent.push(message);
        },
        NOW_MS,
      ),
    ).toBe("failed");
    expect(
      await dispatchContentJob(
        database,
        missingClaim.run,
        missingClaim.run.leaseOwner ?? "",
        null,
        NOW_MS,
      ),
    ).toBe("failed");
    expect(missingSent).toEqual([]);
    expect(await readContentJobRun(database, missingClaim.run.id)).toBeNull();

    // A forged ordinary copy of an assessment row cannot send or be mutated either.
    const forged = {
      ...assessment.run,
      stage: "claimed",
      occurrenceKey: "manual:forged-assessment",
    };
    const forgedSent: ContentJobMessage[] = [];
    expect(
      await dispatchContentJob(
        database,
        forged,
        forged.leaseOwner ?? "",
        async (message) => {
          forgedSent.push(message);
        },
        NOW_MS,
      ),
    ).toBe("failed");
    expect(
      await dispatchContentJob(database, forged, forged.leaseOwner ?? "", null, NOW_MS),
    ).toBe("failed");
    expect(forgedSent).toEqual([]);
    expect(
      await readResearchAssessmentRunForCustomer(database, TENANT, job.id, assessment.run.id),
    ).toEqual(before);

    // Either marker alone is refused too, including the dispatched-message and failure paths.
    for (const [requestId, update] of [
      ["req-dispatch-stage-only", "UPDATE content_job_runs SET occurrence_key = 'manual:not-assessment' WHERE id = ?"],
      ["req-dispatch-occurrence-only", "UPDATE content_job_runs SET stage = 'claimed' WHERE id = ?"],
    ] as const) {
      const markerJob = await makeJob(database);
      const markerRun = await admitAssessmentRun(
        database,
        markerJob,
        requestId,
        `${requestId}-owner`,
      );
      sqlite.prepare(update).run(markerRun.run.id);
      const markerBefore = await readResearchAssessmentRunForCustomer(
        database,
        TENANT,
        markerJob.id,
        markerRun.run.id,
      );
      const markerSent: ContentJobMessage[] = [];
      expect(
        await dispatchContentJob(
          database,
          markerRun.run,
          markerRun.run.leaseOwner ?? "",
          async (message) => {
            markerSent.push(message);
          },
          NOW_MS,
        ),
      ).toBe("failed");
      expect(
        await dispatchContentJob(
          database,
          markerRun.run,
          markerRun.run.leaseOwner ?? "",
          null,
          NOW_MS,
        ),
      ).toBe("failed");
      expect(markerSent).toEqual([]);
      expect(
        await readResearchAssessmentRunForCustomer(
          database,
          TENANT,
          markerJob.id,
          markerRun.run.id,
        ),
      ).toEqual(markerBefore);
    }
  });

  it("generic manual claim excludes assessment stage or occurrence markers and preserves ordinary reuse", async () => {
    const { database, sqlite } = mixedDatabase();
    const job = await makeJob(database);
    const assessment = await admitAssessmentRun(database, job, "req-claim", "assessment-claim-owner");

    const claimed = await claimManualOccurrence(database, TENANT, job.id, { now: NOW_MS });
    expect(claimed?.created).toBe(true);
    expect(claimed?.run.id).not.toBe(assessment.run.id);
    expect(claimed?.run.stage).toBe("claimed");
    expect(claimed?.run.occurrenceKey).toMatch(/^manual:/);
    const second = await claimManualOccurrence(database, TENANT, job.id, { now: NOW_MS });
    expect(second?.created).toBe(false);
    expect(second?.run.id).toBe(claimed?.run.id);
    expect(
      await readResearchAssessmentRunForCustomer(database, TENANT, job.id, assessment.run.id),
    ).toEqual(assessment);

    // Stage marker alone (ordinary occurrence key) is still excluded.
    const stageOnlyJob = await makeJob(database);
    const stageOnly = await admitAssessmentRun(
      database,
      stageOnlyJob,
      "req-stage-only",
      "assessment-stage-owner",
    );
    sqlite
      .prepare("UPDATE content_job_runs SET occurrence_key = 'manual:not-assessment' WHERE id = ?")
      .run(stageOnly.run.id);
    const stageOnlyClaim = await claimManualOccurrence(database, TENANT, stageOnlyJob.id, {
      now: NOW_MS,
    });
    expect(stageOnlyClaim?.created).toBe(true);
    expect(stageOnlyClaim?.run.id).not.toBe(stageOnly.run.id);
    expect(stageOnlyClaim?.run.occurrenceKey).toMatch(/^manual:/);

    // Occurrence marker alone (ordinary stage) is still excluded.
    const occurrenceOnlyJob = await makeJob(database);
    const occurrenceOnly = await admitAssessmentRun(
      database,
      occurrenceOnlyJob,
      "req-occurrence-only",
      "assessment-occurrence-owner",
    );
    sqlite
      .prepare("UPDATE content_job_runs SET stage = 'claimed' WHERE id = ?")
      .run(occurrenceOnly.run.id);
    const occurrenceOnlyClaim = await claimManualOccurrence(database, TENANT, occurrenceOnlyJob.id, {
      now: NOW_MS,
    });
    expect(occurrenceOnlyClaim?.created).toBe(true);
    expect(occurrenceOnlyClaim?.run.id).not.toBe(occurrenceOnly.run.id);
    expect(occurrenceOnlyClaim?.run.occurrenceKey).toMatch(/^manual:/);
  });

  it("generic sweep recovers and enqueues ordinary expired runs but neither re-leases nor enqueues assessments", async () => {
    const { database, sqlite } = mixedDatabase();
    const ordinaryJob = await makeJob(database);
    const ordinary = await claimManualOccurrence(database, TENANT, ordinaryJob.id, {
      requestId: "ordinary-sweep",
      now: NOW_MS,
    });
    expect(ordinary?.created).toBe(true);
    if (!ordinary) return;

    const claimedJob = await makeJob(database);
    const claimedAssessment = await admitAssessmentRun(
      database,
      claimedJob,
      "req-sweep-claimed",
      "assessment-claimed-owner",
    );
    sqlite
      .prepare("UPDATE content_job_runs SET attempt = 5 WHERE id = ?")
      .run(claimedAssessment.run.id);
    const claimedBefore = await readResearchAssessmentRunForCustomer(
      database,
      TENANT,
      claimedJob.id,
      claimedAssessment.run.id,
    );
    expect(claimedBefore?.run.attempt).toBe(5);

    const inflightJob = await makeJob(database);
    const inflightAdmitted = await admitAssessmentRun(
      database,
      inflightJob,
      "req-sweep-inflight",
      "assessment-inflight-owner",
    );
    const inflightBefore = await beginAssessmentRun(
      database,
      inflightJob,
      inflightAdmitted.run,
      "assessment-inflight-owner",
    );

    const sent: ContentJobMessage[] = [];
    const swept = await sweepContentJobs(
      database,
      async (message) => {
        sent.push(message);
      },
      RECOVERY_NOW_MS,
    );
    expect(swept.recovered).toBe(1);
    expect(swept.dispatchFailed).toBe(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.executionId).toBe(ordinary.run.id);
    expect(sent[0]!.leaseOwner).toMatch(/^recover:/);
    expect(sent[0]!.executionId).not.toBe(claimedAssessment.run.id);
    expect(sent[0]!.executionId).not.toBe(inflightBefore.run.id);

    const recoveredOrdinary = await readContentJobRun(database, ordinary.run.id);
    expect(recoveredOrdinary).toMatchObject({
      id: ordinary.run.id,
      outcome: "running",
      attempt: 2,
      leaseOwner: sent[0]!.leaseOwner,
      stage: "claimed",
    });
    expect(
      await readResearchAssessmentRunForCustomer(
        database,
        TENANT,
        claimedJob.id,
        claimedAssessment.run.id,
      ),
    ).toEqual(claimedBefore);
    expect(
      await readResearchAssessmentRunForCustomer(
        database,
        TENANT,
        inflightJob.id,
        inflightBefore.run.id,
      ),
    ).toEqual(inflightBefore);
    expect(
      sqlite
        .prepare("SELECT outcome, reason_code AS reasonCode, lease_owner AS leaseOwner, attempt FROM content_job_runs WHERE id = ?")
        .get(claimedAssessment.run.id),
    ).toEqual({
      outcome: "running",
      reasonCode: null,
      leaseOwner: "assessment-claimed-owner",
      attempt: 5,
    });
  });

  it("ordinary open-hold checks ignore assessment runs so earlier generic blockers remain visible", async () => {
    const { database, sqlite } = mixedDatabase();
    const job = await makeJob(database);
    const generic = await claimManualOccurrence(database, TENANT, job.id, {
      requestId: "ordinary-blocker",
      now: NOW_MS,
    });
    expect(generic?.created).toBe(true);
    if (!generic) return;
    sqlite
      .prepare(
        `UPDATE content_job_runs
            SET outcome = 'held', reason_code = 'approval_required',
                created_at = '2027-04-05T09:00:00.000Z', finished_at = ?,
                lease_owner = NULL, lease_expires_at = NULL
          WHERE id = ?`,
      )
      .run(isoInstant(NOW_MS), generic.run.id);
    const assessment = await admitAssessmentRun(
      database,
      job,
      "req-open-hold",
      "assessment-open-hold-owner",
    );
    sqlite
      .prepare("UPDATE content_job_runs SET created_at = '2027-04-05T10:00:00.000Z' WHERE id = ?")
      .run(assessment.run.id);

    expect(await openHold(database, job.id)).toBe("approval_required");
  });

  it("generic execution, approval, delivery reconciliation and observation resume cannot mutate assessment runs", async () => {
    const { database, sqlite } = mixedDatabase();
    const job = await makeJob(database);
    const admitted = await admitAssessmentRun(
      database,
      job,
      "req-executor-guard",
      "assessment-executor-owner",
    );
    const destination = new CmsDestination();
    const provider = new FakeProvider();
    const editorial = new FakeEditorial();
    const deps = mappedDeps(database, destination, provider, editorial);
    const message = messageFor(admitted.run);

    const claimedRun = await runContentJob(database, message, deps, NOW_MS);
    expect(claimedRun.state).toBe("running");
    expect(destination.writeCalls).toBe(0);
    expect(destination.readCalls).toBe(0);
    expect(provider.composeCalls).toBe(0);
    expect(editorial.submitCalls).toHaveLength(0);
    expect(editorial.observeCalls).toBe(0);
    expect(
      await readResearchAssessmentRunForCustomer(database, TENANT, job.id, admitted.run.id),
    ).toEqual(admitted);

    const begun = await beginAssessmentRun(
      database,
      job,
      admitted.run,
      "assessment-executor-owner",
    );
    const inflightRun = await runContentJob(database, message, deps, NOW_MS);
    expect(inflightRun.state).toBe("running");
    expect(destination.writeCalls).toBe(0);
    expect(provider.composeCalls).toBe(0);
    expect(editorial.submitCalls).toHaveLength(0);
    expect(editorial.observeCalls).toBe(0);
    expect(
      await readResearchAssessmentRunForCustomer(database, TENANT, job.id, admitted.run.id),
    ).toEqual(begun);

    // Even forged approvable-looking assessment rows are excluded before any Editorial check.
    const approvalJob = await makeJob(database);
    const approvalRun = await admitAssessmentRun(
      database,
      approvalJob,
      "req-approval-guard",
      "assessment-approval-owner",
    );
    sqlite
      .prepare(
        `UPDATE content_job_runs
            SET outcome = 'held', artifact_hash = ?, assessment = 'verified',
                editorial_post_id = 'post-forged', submission_tenant = ?,
                submission_digest = ?, locale_outputs_json = '[]',
                approval_hash = NULL, approval_actor = NULL
          WHERE id = ?`,
      )
      .run(
        `sha256:${"f".repeat(64)}`,
        TENANT,
        `sha256:${"f".repeat(64)}`,
        approvalRun.run.id,
      );
    const approvalBefore = await readContentJobRun(database, approvalRun.run.id);
    const approvalEditorial = new FakeEditorial();
    const approval = await approveContentJobArtifact(
      database,
      TENANT,
      approvalJob.id,
      approvalRun.run.id,
      "actor",
      { editorial: approvalEditorial, nowMs: NOW_MS },
    );
    expect(approval).toEqual({ error: "run_not_approvable" });
    expect(approvalEditorial.observeCalls).toBe(0);
    expect(await readContentJobRun(database, approvalRun.run.id)).toEqual(approvalBefore);

    // Delivery reconciliation refuses an assessment row even if it looks delivery-unknown.
    const reconcileJob = await makeJob(database);
    const reconcileRun = await admitAssessmentRun(
      database,
      reconcileJob,
      "req-reconcile-guard",
      "assessment-reconcile-owner",
    );
    sqlite
      .prepare(
        `UPDATE content_job_runs
            SET outcome = 'delivery_unknown', stage = 'delivery_unknown',
                reason_code = 'delivery_write_unknown', lease_owner = NULL,
                lease_expires_at = NULL
          WHERE id = ?`,
      )
      .run(reconcileRun.run.id);
    const reconcileBefore = await readResearchAssessmentRunForCustomer(
      database,
      TENANT,
      reconcileJob.id,
      reconcileRun.run.id,
    );
    expect(
      await retryContentJobDelivery(database, TENANT, reconcileJob.id, reconcileRun.run.id, NOW_MS),
    ).toEqual({ error: "nothing_to_reconcile" });
    expect(
      await readResearchAssessmentRunForCustomer(
        database,
        TENANT,
        reconcileJob.id,
        reconcileRun.run.id,
      ),
    ).toEqual(reconcileBefore);

    // Observation resume refuses an assessment row even with a failed post-bearing shape.
    const resumeJob = await makeJob(database);
    const resumeRun = await admitAssessmentRun(
      database,
      resumeJob,
      "req-resume-guard",
      "assessment-resume-owner",
    );
    sqlite
      .prepare(
        `UPDATE content_job_runs
            SET outcome = 'failed', reason_code = 'generation_incomplete',
                editorial_post_id = 'post-resume-forged', lease_owner = NULL,
                lease_expires_at = NULL
          WHERE id = ?`,
      )
      .run(resumeRun.run.id);
    const resumeBefore = await readResearchAssessmentRunForCustomer(
      database,
      TENANT,
      resumeJob.id,
      resumeRun.run.id,
    );
    expect(
      await resumeGenerationObservation(database, resumeRun.run.id, NOW_MS),
    ).toBeNull();
    expect(
      await readResearchAssessmentRunForCustomer(
        database,
        TENANT,
        resumeJob.id,
        resumeRun.run.id,
      ),
    ).toEqual(resumeBefore);
  });

  it("preserves ordinary manual claim, execution and completion alongside assessment runs", async () => {
    const { database } = mixedDatabase();
    const ordinaryJob = await makeJob(database);
    const assessmentJob = await makeJob(database);
    const assessment = await admitAssessmentRun(
      database,
      assessmentJob,
      "req-mixed-ordinary",
      "assessment-mixed-owner",
    );
    const first = await claimManualOccurrence(database, TENANT, ordinaryJob.id, {
      requestId: "ordinary-mixed",
      now: NOW_MS,
    });
    expect(first?.created).toBe(true);
    if (!first) return;
    const second = await claimManualOccurrence(database, TENANT, ordinaryJob.id, {
      requestId: "ordinary-mixed",
      now: NOW_MS,
    });
    expect(second?.created).toBe(false);
    expect(second?.run.id).toBe(first.run.id);

    const destination = new CmsDestination();
    const provider = new FakeProvider();
    const editorial = new FakeEditorial();
    const result = await drive(
      database,
      first.run.id,
      mappedDeps(database, destination, provider, editorial),
    );
    expect(result.state).toBe("succeeded");
    expect(destination.writeCalls).toBe(1);
    expect(editorial.submitCalls).toHaveLength(1);
    expect(provider.composeCalls).toBe(1);
    expect((await readContentJobRun(database, first.run.id))?.outcome).toBe("succeeded");
    expect(
      await readResearchAssessmentRunForCustomer(
        database,
        TENANT,
        assessmentJob.id,
        assessment.run.id,
      ),
    ).toEqual(assessment);
  });

  it("keeps job-level pause, resume and schedule edits available without mutating assessment runs", async () => {
    const { database } = mixedDatabase();
    const job = await makeJob(database);
    const assessment = await admitAssessmentRun(
      database,
      job,
      "req-job-actions",
      "assessment-job-actions-owner",
    );

    const paused = await setContentJobState(database, TENANT, job.id, "paused", NOW_MS + 1_000);
    expect(paused).toMatchObject({ id: job.id, state: "paused", revision: job.revision + 1 });
    expect(
      await readResearchAssessmentRunForCustomer(database, TENANT, job.id, assessment.run.id),
    ).toEqual(assessment);

    const resumed = await setContentJobState(database, TENANT, job.id, "active", NOW_MS + 2_000);
    expect(resumed).toMatchObject({ id: job.id, state: "active", revision: job.revision + 2 });
    expect(
      await readResearchAssessmentRunForCustomer(database, TENANT, job.id, assessment.run.id),
    ).toEqual(assessment);

    const rescheduled = await rescheduleContentJob(
      database,
      TENANT,
      job.id,
      { schedule: { kind: "recurring", timezone: "UTC", cron: "0 9 * * 1" } },
      NOW_MS + 3_000,
    );
    expect(rescheduled).toMatchObject({
      id: job.id,
      state: "active",
      revision: job.revision + 3,
      schedule: { kind: "recurring", timezone: "UTC", cron: "0 9 * * 1" },
    });
    expect(
      await readResearchAssessmentRunForCustomer(database, TENANT, job.id, assessment.run.id),
    ).toEqual(assessment);
  });

  it("preserves ordinary pre-0062 claim, recovery and execution without assessment columns", async () => {
    const { database, sqlite } = plainDatabase();
    expect(
      (sqlite.prepare("PRAGMA table_info(content_job_runs)").all() as { name: string }[]).some(
        (column) => column.name.startsWith("research_assessment_"),
      ),
    ).toBe(false);
    const job = await makeJob(database);
    const claimed = await claimManualOccurrence(database, TENANT, job.id, {
      requestId: "plain-request",
      now: NOW_MS,
    });
    expect(claimed?.created).toBe(true);
    if (!claimed) return;
    expect(claimed.run.stage).toBe("claimed");

    const recovered = await recoverExpiredExecutions(database, LEASE_EXPIRED_MS);
    expect(recovered).toHaveLength(1);
    expect(recovered[0]!.run.id).toBe(claimed.run.id);
    expect(recovered[0]!.run.attempt).toBe(2);
    expect(recovered[0]!.leaseOwner).toMatch(/^recover:/);

    const destination = new CmsDestination();
    const provider = new FakeProvider();
    const editorial = new FakeEditorial();
    const result = await drive(
      database,
      recovered[0]!.run.id,
      mappedDeps(database, destination, provider, editorial),
      LEASE_EXPIRED_MS,
    );
    expect(result.state).toBe("succeeded");
    expect(destination.writeCalls).toBe(1);
    expect(editorial.submitCalls).toHaveLength(1);
    expect(provider.composeCalls).toBe(1);
    expect(await readContentJobRun(database, recovered[0]!.run.id)).toMatchObject({
      id: claimed.run.id,
      outcome: "succeeded",
      attempt: 2,
    });
  });
});
