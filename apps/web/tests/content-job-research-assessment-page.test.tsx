import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  db: vi.fn(),
  database: null as unknown,
}));

vi.mock("@/lib/auth", () => ({ requireAccess: mocks.access }));
vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return { ...actual, db: mocks.db };
});
vi.mock("../src/app/c/[customerId]/jobs/actions", () => ({
  runContentJobNowAction: vi.fn(),
  pauseContentJobAction: vi.fn(),
  resumeContentJobAction: vi.fn(),
  approveContentJobArtifactAction: vi.fn(),
  reconcileContentJobDeliveryAction: vi.fn(),
  toggleContentJobScheduleAction: vi.fn(),
  rescheduleContentJobAction: vi.fn(),
  createWeeklyArticleDraftAction: vi.fn(),
  keepWaitingOnEditorialAction: vi.fn(),
}));
vi.mock("@/components/refresh-while", () => ({
  RefreshWhile: ({ ms }: { ms?: number }) =>
    React.createElement("span", { "data-refresh-while": String(ms ?? "") }),
}));

import JobDetailPage from "../src/app/c/[customerId]/jobs/[jobId]/page";
import {
  claimManualOccurrence,
  createContentJob,
  readContentJobRuns,
  type ContentJob,
} from "@/lib/content-jobs";
import {
  RESEARCH_ASSESSMENT_LEASE_MS,
  RESEARCH_ASSESSMENT_RESULT_SCHEMA,
  admitResearchAssessmentRun,
  beginResearchAssessmentAttempt,
  interruptResearchAssessmentRun,
  recordResearchAssessmentResult,
  type AdmitResearchAssessmentRunInput,
  type ResearchAssessmentProviderAssignment,
  type ResearchAssessmentResult,
  type ResearchAssessmentRunRecord,
} from "@/lib/content-job-research-assessment";
import {
  RESEARCH_ASSESSMENT_MAX_ATTEMPTS,
  recoverExpiredResearchAssessments,
} from "@/lib/content-job-research-assessment-recovery";
import type { D1Database } from "@/lib/d1";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

const TENANT = "tenant-a";
const OTHER_TENANT = "tenant-b";
const SITE = "fixture-site";
const OTHER_SITE = "other-site";
const NOW_MS = Date.now();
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
const FINDING_VALUE = "Cinderport berthing fee rises to £56 per metre per day from 1 May 2027.";
const FORBIDDEN_OUTPUT = /\b(draft|verified|approved|published|publish)\b/i;
const UNAVAILABLE_PAGE =
  '<div class="ops-workspace"><section class="ops-facts" aria-label="Editorial research assessment"><h2>Editorial research assessment</h2><p class="ops-muted">This assessment receipt is not available.</p></section></div>';

function assessmentDatabase(): ReturnType<typeof testDatabase> {
  const fixture = testDatabase();
  return fixture;
}

function seedTwoTenants(sqlite: ReturnType<typeof testDatabase>["sqlite"]): void {
  seedTenant(sqlite, TENANT, SITE);
  seedTenant(sqlite, OTHER_TENANT, OTHER_SITE);
}

async function createManualJob(
  database: D1Database,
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
  database: D1Database,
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
  database: D1Database,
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
  database: D1Database,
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

async function renderJobPage(
  database: D1Database,
  customerId: string,
  jobId: string,
  searchParams: Record<string, string | string[] | undefined> = {},
): Promise<string> {
  mocks.database = database;
  mocks.db.mockResolvedValue(database);
  return renderToStaticMarkup(
    await JobDetailPage({
      params: Promise.resolve({ customerId, jobId }),
      searchParams: Promise.resolve(searchParams),
    }),
  );
}

function expectReceiptOnlyMarkup(
  html: string,
  forbiddenExact: Array<string | undefined> = [],
): void {
  expect(html).not.toMatch(FORBIDDEN_OUTPUT);
  expect(html).not.toContain("<form");
  expect(html).not.toContain("<button");
  expect(html).not.toContain("<a ");
  expect(html).not.toContain("<input");
  expect(html).not.toContain("<select");
  expect(html).not.toContain("<textarea");
  for (const generic of [
    "Run now",
    "Running now",
    "Start a new draft",
    "Pause schedule",
    "Resume schedule",
    "Approve this draft",
    "Approve and deliver",
    "Keep waiting",
    "Check delivery",
    "Executions",
    "Artifacts and receipts",
    "Job definition",
  ]) {
    expect(html).not.toContain(generic);
  }
  for (const value of [
    "providerAssignment",
    "assignmentDigest",
    "leaseOwner",
    "leaseExpiresAt",
    "schemaVersion",
    "research_assessment",
    "skip_coverage_current",
    "provider-secret-token",
    FINDING_VALUE,
  ]) {
    expect(html).not.toContain(value);
  }
  for (const value of forbiddenExact) {
    if (value) expect(html).not.toContain(value);
  }
}

describe("Jobs job-detail assessment receipt query", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.access.mockResolvedValue({ role: "operator", sub: "fixture-owner" });
  });

  it("renders exact queued and assessing receipts through the actual page and shows RefreshWhile only while waiting", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const queuedJob = await createManualJob(database);
    const queued = await admitOnly(database, queuedJob, "page-queued", "page-owner-queued");
    const assessingJob = await createManualJob(database);
    const assessing = await beginOnly(
      database,
      assessingJob,
      "page-assessing",
      "page-owner-assessing",
    );

    const queuedHtml = await renderJobPage(database, TENANT, queuedJob.id, {
      assessment: queued.run.id,
    });
    expect(queuedHtml).toContain('class="ops-facts"');
    expect(queuedHtml).toContain('class="ops-status"');
    expect(queuedHtml).toContain("Queued");
    expect(queuedHtml).toContain("The Editorial research assessment is waiting to start.");
    expect(queuedHtml).toContain('data-refresh-while="10000"');
    expectReceiptOnlyMarkup(queuedHtml, [
      TENANT,
      SITE,
      queuedJob.id,
      queued.run.id,
      "page-owner-queued",
      queuedJob.instruction,
    ]);

    const assessingHtml = await renderJobPage(database, TENANT, assessingJob.id, {
      assessment: assessing.run.id,
    });
    expect(assessingHtml).toContain("Assessing");
    expect(assessingHtml).toContain("The Editorial research assessment is in progress.");
    expect(assessingHtml).toContain('data-refresh-while="10000"');
    expectReceiptOnlyMarkup(assessingHtml, [
      TENANT,
      SITE,
      assessingJob.id,
      assessing.run.id,
      "page-owner-assessing",
      assessingJob.instruction,
    ]);
  });

  it("renders the exact completed Editorial recommendation through the actual page despite a newer run, without refresh or generic controls", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const job = await createManualJob(database);
    const completed = await recordOnly(database, job, "page-completed", "page-owner-completed", {
      schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
      decision: "skip",
      reason: "skip_coverage_current",
    });
    const newer = await admitOnly(
      database,
      job,
      "page-newer",
      "page-owner-newer",
      NOW_MS + 60_000,
    );
    expect((await readContentJobRuns(database, job.id, { limit: 1 }))[0]?.id).toBe(newer.run.id);

    const completedHtml = await renderJobPage(database, TENANT, job.id, {
      assessment: completed.run.id,
    });
    expect(completedHtml).toContain("Editorial suggests no action");
    expect(completedHtml).toContain(
      "Editorial&#x27;s research assessment recommends no editorial action for this topic.",
    );
    expect(completedHtml).not.toContain("Queued");
    expect(completedHtml).not.toContain("data-refresh-while");
    expectReceiptOnlyMarkup(completedHtml, [
      TENANT,
      SITE,
      job.id,
      completed.run.id,
      newer.run.id,
      "page-owner-completed",
      "page-owner-newer",
      job.instruction,
    ]);

    const newerHtml = await renderJobPage(database, TENANT, job.id, {
      assessment: newer.run.id,
    });
    expect(newerHtml).toContain("Queued");
    expect(newerHtml).toContain('data-refresh-while="10000"');
    expect(newerHtml).not.toContain("Editorial suggests no action");
  });

  it("renders the exact self-interrupted held run as fixed Interrupted without refresh, retry or recommendation", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const job = await createManualJob(database);
    const begun = await beginOnly(database, job, "page-interrupted", "page-owner-interrupted");
    const interrupted = await interruptResearchAssessmentRun(
      database,
      {
        customerId: TENANT,
        jobId: job.id,
        runId: begun.run.id,
        leaseOwner: "page-owner-interrupted",
        attempt: begun.run.attempt,
        leaseExpiresAt: begun.run.leaseExpiresAt ?? "",
      },
      () => (NOW_MS),
    );
    expect(interrupted.state).toBe("interrupted");
    if (interrupted.state !== "interrupted") return;

    const html = await renderJobPage(database, TENANT, job.id, {
      assessment: interrupted.record.run.id,
    });
    expect(html).toContain("Interrupted");
    expect(html).toContain(
      "The Editorial research assessment was interrupted before a recommendation was recorded. No recommendation is available.",
    );
    expect(html).not.toContain("Assessing");
    expect(html).not.toContain("Queued");
    expect(html).not.toContain("Editorial suggests");
    expect(html).not.toContain("data-refresh-while");
    expect(html).not.toContain("Run now");
    expect(html).not.toContain("Approve");
    expectReceiptOnlyMarkup(html, [
      TENANT,
      SITE,
      job.id,
      interrupted.record.run.id,
      "page-owner-interrupted",
      interrupted.record.run.stage,
      interrupted.record.run.reasonCode ?? "",
      interrupted.record.run.reasonDetail ?? "",
    ]);
  });

  it("renders the exact exhausted claimed run as fixed Not started without refresh and fails closed on malformed exhausted states", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const recoveryNowMs = NOW_MS + RESEARCH_ASSESSMENT_LEASE_MS + 1;
    const dispatchJson = JSON.stringify({
      schemaVersion: "platform-research-assessment-dispatch/1",
      leaseOwner: "page-exhausted-owner",
      attempt: 1,
      leaseExpiresAt: new Date(NOW_MS + RESEARCH_ASSESSMENT_LEASE_MS).toISOString(),
    });
    const resultJson = JSON.stringify({
      schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
      decision: "skip",
      reason: "skip_coverage_current",
    });
    const createExhausted = async (requestId: string) => {
      const job = await createManualJob(database);
      const record = await admitOnly(database, job, requestId, `page-owner-${requestId}`);
      sqlite
        .prepare("UPDATE content_job_runs SET attempt = ? WHERE id = ?")
        .run(RESEARCH_ASSESSMENT_MAX_ATTEMPTS, record.run.id);
      const outcomes = await recoverExpiredResearchAssessments(
        { database },
        {
          send: async () => {
            throw new Error("exhausted run must not send");
          },
          now: () => recoveryNowMs,
        },
      );
      const outcome = outcomes.find((entry) => entry.runId === record.run.id);
      expect(outcome?.state).toBe("exhausted");
      if (!outcome || outcome.state !== "exhausted") throw new Error("fixture not exhausted");
      return { job, record: outcome.record };
    };

    const valid = await createExhausted("page-exhausted");
    const validHtml = await renderJobPage(database, TENANT, valid.job.id, {
      assessment: valid.record.run.id,
    });
    expect(validHtml).toContain("Not started");
    expect(validHtml).toContain(
      "The Editorial research assessment could not be started and was not run. No recommendation is available.",
    );
    expect(validHtml).not.toContain("data-refresh-while");
    expect(validHtml).not.toContain("Queued");
    expect(validHtml).not.toContain("Assessing");
    expect(validHtml).not.toContain("attempts_exhausted");
    expect(validHtml).not.toContain("research_assessment_claimed");
    expect(validHtml).not.toContain("recovery_exhausted");
    expectReceiptOnlyMarkup(validHtml, [
      TENANT,
      SITE,
      valid.job.id,
      valid.record.run.id,
      valid.record.run.reasonCode ?? "",
      valid.record.run.stage,
      valid.record.run.leaseOwner ?? "",
      "attempts_exhausted",
    ]);

    const malformedCases: Array<{ label: string; apply: (runId: string) => void }> = [
      {
        label: "non-null lease owner",
        apply: (runId) => {
          sqlite
            .prepare("UPDATE content_job_runs SET lease_owner = 'rogue-owner' WHERE id = ?")
            .run(runId);
        },
      },
      {
        label: "non-null lease expiry",
        apply: (runId) => {
          sqlite
            .prepare("UPDATE content_job_runs SET lease_expires_at = ? WHERE id = ?")
            .run("2099-01-01T00:00:00.000Z", runId);
        },
      },
      {
        label: "pinned dispatch present",
        apply: (runId) => {
          sqlite
            .prepare(
              "UPDATE content_job_runs SET research_assessment_dispatch_json = ? WHERE id = ?",
            )
            .run(dispatchJson, runId);
        },
      },
      {
        label: "result present",
        apply: (runId) => {
          sqlite
            .prepare("UPDATE content_job_runs SET research_assessment_result_json = ? WHERE id = ?")
            .run(resultJson, runId);
        },
      },
      {
        label: "wrong outcome",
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
        label: "missing finished timestamp",
        apply: (runId) => {
          sqlite.prepare("UPDATE content_job_runs SET finished_at = NULL WHERE id = ?").run(runId);
        },
      },
      {
        label: "wrong stage",
        apply: (runId) => {
          sqlite
            .prepare("UPDATE content_job_runs SET stage = 'research_assessment_inflight' WHERE id = ?")
            .run(runId);
        },
      },
    ];
    for (const [index, entry] of malformedCases.entries()) {
      const malformed = await createExhausted(`page-exhausted-bad-${index}`);
      entry.apply(malformed.record.run.id);
      const html = await renderJobPage(database, TENANT, malformed.job.id, {
        assessment: malformed.record.run.id,
      });
      expect(html, entry.label).toBe(UNAVAILABLE_PAGE);
      expect(html, entry.label).not.toContain("data-refresh-while");
      expectReceiptOnlyMarkup(html, [
        malformed.job.id,
        malformed.record.run.id,
        malformed.record.run.reasonCode ?? "",
        "attempts_exhausted",
      ]);
    }
  });

  it("rejects ambiguous arrays, empty, all, missing and foreign ids uniformly through the page without generic controls", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const job = await createManualJob(database);
    const run = await admitOnly(database, job, "page-scope", "page-owner-scope");
    const otherJob = await createManualJob(database, OTHER_TENANT, OTHER_SITE);
    const otherRun = await admitOnly(database, otherJob, "page-other", "page-owner-other");

    const cases: Array<{
      label: string;
      customerId: string;
      jobId: string;
      searchParams: Record<string, string | string[] | undefined>;
      forbidden: Array<string | undefined>;
    }> = [
      {
        label: "ambiguous array",
        customerId: TENANT,
        jobId: job.id,
        searchParams: { assessment: [run.run.id, otherRun.run.id] },
        forbidden: [run.run.id, otherRun.run.id, job.id],
      },
      {
        label: "empty assessment",
        customerId: TENANT,
        jobId: job.id,
        searchParams: { assessment: "" },
        forbidden: [job.id, run.run.id],
      },
      {
        label: "all owner view",
        customerId: "all",
        jobId: job.id,
        searchParams: { assessment: run.run.id },
        forbidden: ["all", job.id, run.run.id],
      },
      {
        label: "missing execution",
        customerId: TENANT,
        jobId: job.id,
        searchParams: { assessment: "missing-execution" },
        forbidden: ["missing-execution", job.id, run.run.id],
      },
      {
        label: "foreign tenant execution on the owner's job",
        customerId: TENANT,
        jobId: job.id,
        searchParams: { assessment: otherRun.run.id },
        forbidden: [TENANT, OTHER_TENANT, job.id, otherRun.run.id, run.run.id],
      },
      {
        label: "owner execution on another tenant's job",
        customerId: OTHER_TENANT,
        jobId: otherJob.id,
        searchParams: { assessment: run.run.id },
        forbidden: [TENANT, OTHER_TENANT, otherJob.id, run.run.id, otherRun.run.id],
      },
    ];

    for (const entry of cases) {
      const html = await renderJobPage(
        database,
        entry.customerId,
        entry.jobId,
        entry.searchParams,
      );
      expect(html, entry.label).toBe(UNAVAILABLE_PAGE);
      expect(html, entry.label).not.toMatch(/not found|forbidden|exists|invalid|tenant/i);
      expect(html, entry.label).not.toContain("data-refresh-while");
      expectReceiptOnlyMarkup(html, entry.forbidden);
    }

    const allowedHtml = await renderJobPage(database, TENANT, job.id, {
      assessment: run.run.id,
    });
    expect(allowedHtml).toContain("Queued");
    expect(allowedHtml).not.toContain("This assessment receipt is not available.");
  });

  it("rejects unauthorized access before any database read", async () => {
    mocks.access.mockRejectedValueOnce(new Error("access denied"));
    mocks.db.mockClear();

    await expect(
      JobDetailPage({
        params: Promise.resolve({ customerId: TENANT, jobId: "job-id" }),
        searchParams: Promise.resolve({ assessment: "execution-id" }),
      }),
    ).rejects.toThrow("access denied");
    expect(mocks.access).toHaveBeenCalledWith(TENANT);
    expect(mocks.db).not.toHaveBeenCalled();
  });

  it("keeps ordinary routes working on a pre-0062 database and fails closed for assessment queries without exceptions", async () => {
    const { database, sqlite } = testDatabase({ beforeMigration: "0062_content_job_research_assessment.sql" });
    expect(
      (sqlite.prepare("PRAGMA table_info(content_job_runs)").all() as { name: string }[]).some(
        (column) => column.name.startsWith("research_assessment_"),
      ),
    ).toBe(false);
    seedTenant(sqlite, TENANT, SITE);
    const job = await createManualJob(database);
    const claimed = await claimManualOccurrence(database, TENANT, job.id, {
      requestId: "page-generic",
      now: NOW_MS,
    });
    expect(claimed?.created).toBe(true);
    const executionId = claimed?.run.id ?? "";

    const ordinaryHtml = await renderJobPage(database, TENANT, job.id);
    expect(ordinaryHtml).toContain("Write the fixture assessment article.");
    expect(ordinaryHtml).toContain("Running now…");
    expect(ordinaryHtml).toContain("Pause schedule");
    expect(ordinaryHtml).toContain("Executions");
    expect(ordinaryHtml).toContain("Job definition");
    expect(ordinaryHtml).not.toContain("This assessment receipt is not available.");

    const assessedHtml = await renderJobPage(database, TENANT, job.id, {
      assessment: executionId,
    });
    expect(assessedHtml).toBe(UNAVAILABLE_PAGE);
    expect(assessedHtml).not.toContain("data-refresh-while");
    expectReceiptOnlyMarkup(assessedHtml, [job.id, executionId, job.instruction]);

    const missingHtml = await renderJobPage(database, TENANT, job.id, {
      assessment: "missing-execution",
    });
    expect(missingHtml).toBe(UNAVAILABLE_PAGE);
    expectReceiptOnlyMarkup(missingHtml, [job.id, "missing-execution", job.instruction]);
  });
});
