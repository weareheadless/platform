import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  db: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ requireAccess: mocks.access }));
vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return { ...actual, db: mocks.db };
});
vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("not found");
  }),
  useRouter: () => ({ refresh: () => undefined }),
}));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
}));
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

import JobsPage from "../src/app/c/[customerId]/jobs/page";
import JobDetailPage from "../src/app/c/[customerId]/jobs/[jobId]/page";
import {
  claimManualOccurrence,
  countContentJobRuns,
  countOrdinaryContentJobRuns,
  createContentJob,
  listContentJobs,
  readContentJobRuns,
  readOrdinaryContentJobRuns,
  type ContentJob,
  type ContentJobRun,
} from "@/lib/content-jobs";
import { isoInstant } from "@/lib/content-job-schedule";
import {
  RESEARCH_ASSESSMENT_RESULT_SCHEMA,
  admitResearchAssessmentRun,
  beginResearchAssessmentAttempt,
  recordResearchAssessmentResult,
  type AdmitResearchAssessmentRunInput,
  type ResearchAssessmentProviderAssignment,
  type ResearchAssessmentResult,
  type ResearchAssessmentRunRecord,
} from "@/lib/content-job-research-assessment";
import {
  latestResearchAssessmentReceiptHref,
  researchAssessmentReceiptHref,
} from "@/lib/content-job-research-assessment-receipt";
import type { D1Database, D1PreparedStatement, D1Result } from "@/lib/d1";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

const TENANT = "tenant-a";
const OTHER_TENANT = "tenant-b";
const SITE = "fixture-site";
const OTHER_SITE = "other-site";
const BASE_MS = Date.parse("2027-04-05T10:00:00Z");
const MINUTE_MS = 60_000;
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
const RESULT: ResearchAssessmentResult = {
  schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
  decision: "skip",
  reason: "skip_coverage_current",
};

function assessmentDatabase(): ReturnType<typeof testDatabase> {
  const fixture = testDatabase();
  seedTenant(fixture.sqlite, TENANT, SITE);
  seedTenant(fixture.sqlite, OTHER_TENANT, OTHER_SITE);
  return fixture;
}

function plainDatabase(): ReturnType<typeof testDatabase> {
  const fixture = testDatabase({ beforeMigration: "0062_content_job_research_assessment.sql" });
  seedTenant(fixture.sqlite, TENANT, SITE);
  seedTenant(fixture.sqlite, OTHER_TENANT, OTHER_SITE);
  return fixture;
}

async function createManualJob(
  database: D1Database,
  overrides: Partial<Parameters<typeof createContentJob>[1]> = {},
): Promise<ContentJob> {
  return createContentJob(
    database,
    {
      customerId: TENANT,
      contentKind: "article",
      instruction: "Write the winter menu article",
      subject: "The winter menu",
      destinationRef: SITE,
      locales: ["en"],
      createdBy: "fixture-owner",
      ...overrides,
    },
    BASE_MS,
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

async function admitAssessment(
  database: D1Database,
  job: ContentJob,
  requestId: string,
  leaseOwner: string,
  nowMs: number,
): Promise<ResearchAssessmentRunRecord> {
  const admitted = await admitResearchAssessmentRun(
    database,
    admissionInput(job, requestId, leaseOwner),
    nowMs,
  );
  expect(admitted.status).toBe("claimed");
  return admitted.record;
}

async function recordAssessment(
  database: D1Database,
  job: ContentJob,
  requestId: string,
  leaseOwner: string,
  nowMs: number,
  result: ResearchAssessmentResult = RESULT,
): Promise<ResearchAssessmentRunRecord> {
  const record = await admitAssessment(database, job, requestId, leaseOwner, nowMs);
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
    () => (nowMs),
  );
  if (begun.state !== "started") throw new Error("assessment begin did not start");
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
    () => (nowMs),
  );
  if (recorded.state !== "recorded") throw new Error("assessment result was not recorded");
  return recorded.record;
}

async function seedApprovableOrdinaryRun(
  database: D1Database,
  job: ContentJob,
  nowMs = BASE_MS,
  requestId = "ordinary-approvable",
): Promise<ContentJobRun> {
  const claimed = await claimManualOccurrence(database, job.customerId, job.id, {
    requestId,
    now: nowMs,
  });
  expect(claimed?.created).toBe(true);
  if (!claimed) throw new Error("ordinary claim did not create a run");
  const now = isoInstant(nowMs);
  await database
    .prepare(
      `UPDATE content_job_runs
          SET outcome = 'held', stage = 'artifact_verified', reason_code = 'approval_required',
              reason_detail = 'The draft is ready; approve it before it goes to the site.',
              assessment = 'verified', artifact_hash = ?2, editorial_post_id = 'post-ui-1',
              locale_outputs_json = '[]', finished_at = ?3, updated_at = ?3
        WHERE id = ?1`,
    )
    .bind(claimed.run.id, `sha256:${"a".repeat(64)}`, now)
    .run();
  return (await readContentJobRuns(database, job.id, { limit: 10 })).find(
    (run) => run.id === claimed.run.id,
  )!;
}

async function renderJobs(database: D1Database, searchParams: Record<string, string> = {}) {
  mocks.db.mockResolvedValue(database);
  return renderToStaticMarkup(
    await JobsPage({
      params: Promise.resolve({ customerId: TENANT }),
      searchParams: Promise.resolve(searchParams),
    }),
  );
}

async function renderDetail(
  database: D1Database,
  jobId: string,
  searchParams: Record<string, string> = {},
  customerId = TENANT,
) {
  mocks.db.mockResolvedValue(database);
  return renderToStaticMarkup(
    await JobDetailPage({
      params: Promise.resolve({ customerId, jobId }),
      searchParams: Promise.resolve(searchParams),
    }),
  );
}

function expectNoRawAssessment(html: string, extraForbidden: string[] = []): void {
  expect(html).not.toContain("research_assessment");
  expect(html).not.toMatch(/research assessment result recorded/i);
  expect(html).not.toContain("Research assessment result recorded as held");
  expect(html).not.toContain("skip_coverage_current");
  expect(html).not.toContain("providerAssignment");
  expect(html).not.toContain("assignmentDigest");
  expect(html).not.toContain("leaseOwner");
  expect(html).not.toContain("leaseExpiresAt");
  for (const value of extraForbidden) expect(html).not.toContain(value);
}

describe("generic Jobs list/detail with isolated research assessment runs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.access.mockResolvedValue({ role: "operator", sub: "fixture-owner" });
  });

  it("keeps the ordinary list latest and approval controls when a newer assessment run exists", async () => {
    const { database, sqlite } = assessmentDatabase();
    const job = await createManualJob(database);
    const ordinary = await seedApprovableOrdinaryRun(database, job);
    const assessment = await recordAssessment(
      database,
      job,
      "ui-newer-assessment",
      "ui-assessment-owner",
      BASE_MS + MINUTE_MS,
    );

    // Other reader contracts still return the complete ledger in newest-first order.
    const allRuns = await readContentJobRuns(database, job.id, { limit: 10 });
    expect(allRuns.map((run) => run.id)).toEqual([assessment.run.id, ordinary.id]);
    expect(await countContentJobRuns(database, job.id)).toBe(2);
    expect((await readOrdinaryContentJobRuns(database, job.id, { limit: 10 })).map((run) => run.id)).toEqual([
      ordinary.id,
    ]);
    expect(await countOrdinaryContentJobRuns(database, job.id)).toBe(1);

    const listed = await listContentJobs(database, { customerId: TENANT, limit: 10 });
    expect(listed).toEqual([
      expect.objectContaining({
        id: job.id,
        latestOutcome: "held",
        latestStage: "artifact_verified",
        latestReasonCode: "approval_required",
      }),
    ]);
    const listHtml = await renderJobs(database);
    expect(listHtml).toContain("The winter menu");
    expect(listHtml).toContain("Waiting on you");
    expect(listHtml).toContain("The draft is ready; approve it before it goes to the site.");
    expectNoRawAssessment(listHtml);

    const detailHtml = await renderDetail(database, job.id);
    expect(detailHtml).toContain("Approve this draft for delivery");
    expect(detailHtml).toContain("Approve and deliver");
    expect(detailHtml).toContain("Editorial research assessment");
    expect(detailHtml).toContain(
      `href="/c/${TENANT}/jobs/${job.id}?assessment=${assessment.run.id}"`,
    );
    expect(detailHtml).toContain("View assessment receipt");
    expect(detailHtml).toContain("artifact_verified");
    expect(detailHtml).not.toContain(">Editorial suggests no action<");
    expectNoRawAssessment(detailHtml, [
      `>${assessment.run.id}<`,
      "This assessment receipt is not available.",
    ]);
  });

  it("renders an assessment-only job without raw assessment internals or generic approval controls", async () => {
    const { database, sqlite } = assessmentDatabase();
    const job = await createManualJob(database);
    const assessment = await recordAssessment(
      database,
      job,
      "ui-assessment-only",
      "ui-assessment-owner-only",
      BASE_MS,
    );

    expect(await countOrdinaryContentJobRuns(database, job.id)).toBe(0);
    expect(await countContentJobRuns(database, job.id)).toBe(1);
    const listed = await listContentJobs(database, { customerId: TENANT, limit: 10 });
    expect(listed[0]).toMatchObject({
      id: job.id,
      latestOutcome: null,
      latestStage: null,
      latestReasonCode: null,
    });

    const listHtml = await renderJobs(database);
    expect(listHtml).toContain("The winter menu");
    expect(listHtml).toContain("Not run");
    expect(listHtml).toContain("Not run yet");
    expectNoRawAssessment(listHtml);

    const detailHtml = await renderDetail(database, job.id);
    expect(detailHtml).toContain("Editorial research assessment");
    expect(detailHtml).toContain(
      `href="/c/${TENANT}/jobs/${job.id}?assessment=${assessment.run.id}"`,
    );
    expect(detailHtml).toContain("View assessment receipt");
    expect(detailHtml).toContain("This job has not run yet.");
    expect(detailHtml).not.toContain("Approve and deliver");
    expect(detailHtml).not.toContain("Approve this draft for delivery");
    expectNoRawAssessment(detailHtml, [
      `>${assessment.run.id}<`,
      "skip_coverage_current",
      "Editorial suggests no action",
    ]);
  });

  it("paginates ordinary history and counts before assessment rows and uses no per-row assessment lookup", async () => {
    const { database, sqlite } = assessmentDatabase();
    const job = await createManualJob(database);
    for (let index = 0; index < 21; index += 1) {
      const claimed = await claimManualOccurrence(database, TENANT, job.id, {
        requestId: `ui-pagination-${String(index).padStart(2, "0")}`,
        now: BASE_MS + index * MINUTE_MS,
      });
      expect(claimed?.created).toBe(true);
      if (!claimed) return;
      const at = isoInstant(BASE_MS + index * MINUTE_MS);
      sqlite
        .prepare(
          `UPDATE content_job_runs
              SET outcome = 'succeeded', stage = ?, reason_code = NULL, finished_at = ?, updated_at = ?
            WHERE id = ?`,
        )
        .run(`ordinary_stage_${String(index).padStart(2, "0")}`, at, at, claimed.run.id);
    }
    const firstAssessment = await recordAssessment(
      database,
      job,
      "ui-pagination-assessment-1",
      "ui-pagination-owner-1",
      BASE_MS + 10 * MINUTE_MS + 30_000,
    );
    const latestAssessment = await recordAssessment(
      database,
      job,
      "ui-pagination-assessment-2",
      "ui-pagination-owner-2",
      BASE_MS + 30 * MINUTE_MS,
    );

    expect(await countContentJobRuns(database, job.id)).toBe(23);
    expect(await countOrdinaryContentJobRuns(database, job.id)).toBe(21);
    expect(await readContentJobRuns(database, job.id, { limit: 3 })).toHaveLength(3);
    expect(
      (await readOrdinaryContentJobRuns(database, job.id, { limit: 20, offset: 0 })).map(
        (run) => run.stage,
      )[0],
    ).toBe("ordinary_stage_20");
    expect(
      (await readOrdinaryContentJobRuns(database, job.id, { limit: 20, offset: 20 })).map(
        (run) => run.stage,
      ),
    ).toEqual(["ordinary_stage_00"]);

    let prepareCalls = 0;
    const countedDatabase: D1Database = {
      prepare(query: string): D1PreparedStatement {
        prepareCalls += 1;
        return database.prepare(query);
      },
      batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
        return database.batch<T>(statements);
      },
    };
    const page1 = await renderDetail(countedDatabase, job.id, { page: "1" });
    expect(prepareCalls).toBeLessThanOrEqual(5);
    expect(page1).toContain("ordinary_stage_20");
    expect(page1).toContain("ordinary_stage_01");
    expect(page1).not.toContain("ordinary_stage_00");
    expect(page1).toContain("Page 1 of 2");
    expect(page1).toContain("Next →");
    expect(page1).toContain(
      `href="/c/${TENANT}/jobs/${job.id}?assessment=${latestAssessment.run.id}"`,
    );
    expect(page1).not.toContain(
      `href="/c/${TENANT}/jobs/${job.id}?assessment=${firstAssessment.run.id}"`,
    );
    expectNoRawAssessment(page1, [firstAssessment.run.id, `>${latestAssessment.run.id}<`]);

    const page2 = await renderDetail(database, job.id, { page: "2" });
    expect(page2).toContain("ordinary_stage_00");
    expect(page2).not.toContain("ordinary_stage_20");
    expect(page2).toContain("Page 2 of 2");
    expect(page2).toContain("← Previous");
    expect(page2).toContain(
      `href="/c/${TENANT}/jobs/${job.id}?assessment=${latestAssessment.run.id}"`,
    );
    expectNoRawAssessment(page2, [firstAssessment.run.id, `>${latestAssessment.run.id}<`]);
  });

  it("keeps list and detail rendering working on a pre-0062 database without assessment columns", async () => {
    const { database, sqlite } = plainDatabase();
    expect(
      (sqlite.prepare("PRAGMA table_info(content_job_runs)").all() as { name: string }[]).some(
        (column) => column.name.startsWith("research_assessment_"),
      ),
    ).toBe(false);
    const job = await createManualJob(database);
    await seedApprovableOrdinaryRun(database, job);

    const listHtml = await renderJobs(database);
    expect(listHtml).toContain("The winter menu");
    expect(listHtml).toContain("Waiting on you");
    expect(listHtml).toContain("The draft is ready; approve it before it goes to the site.");
    expect(listHtml).not.toContain("Editorial research assessment");

    const detailHtml = await renderDetail(database, job.id);
    expect(detailHtml).toContain("Approve and deliver");
    expect(detailHtml).toContain("Job definition");
    expect(detailHtml).toContain("Executions");
    expect(detailHtml).not.toContain("Editorial research assessment");
    expect(detailHtml).not.toContain("?assessment=");
    expect(await latestResearchAssessmentReceiptHref(database, TENANT, job.id)).toBeNull();
  });

  it("fails closed on conflicting assessment markers and scopes the latest link to the owning job", async () => {
    const { database, sqlite } = assessmentDatabase();
    const job = await createManualJob(database);
    await seedApprovableOrdinaryRun(database, job);
    const assessment = await recordAssessment(
      database,
      job,
      "ui-scope-assessment",
      "ui-scope-owner",
      BASE_MS + MINUTE_MS,
    );

    const expectedHref = researchAssessmentReceiptHref(TENANT, job.id, assessment.run.id);
    expect(await latestResearchAssessmentReceiptHref(database, TENANT, job.id)).toBe(expectedHref);

    // The operator-wide /all detail page must not run owner-only assessment discovery.
    const allScopeDatabase: D1Database = {
      prepare(query: string) {
        if (query.includes("JOIN content_jobs j ON j.id = r.job_id")) {
          throw new Error("assessment discovery must not run for all scope");
        }
        return database.prepare(query);
      },
      batch(statements) {
        return database.batch(statements);
      },
    };
    const allScopeDetail = await renderDetail(allScopeDatabase, job.id, {}, "all");
    expect(allScopeDetail).toContain("Approve and deliver");
    expect(allScopeDetail).not.toContain("Editorial research assessment");
    expect(allScopeDetail).not.toContain("?assessment=");
    expectNoRawAssessment(allScopeDetail, [expectedHref]);
    expect(await latestResearchAssessmentReceiptHref(database, OTHER_TENANT, job.id)).toBeNull();
    expect(await latestResearchAssessmentReceiptHref(database, "all", job.id)).toBeNull();
    expect(await latestResearchAssessmentReceiptHref(database, TENANT, "missing-job")).toBeNull();
    expect(await latestResearchAssessmentReceiptHref(database, TENANT, job.id)).toBe(expectedHref);
    const failingDatabase: D1Database = {
      prepare() {
        throw new Error("fixture read failure");
      },
      batch() {
        throw new Error("fixture read failure");
      },
    };
    expect(await latestResearchAssessmentReceiptHref(failingDatabase, TENANT, job.id)).toBeNull();

    // One scoped statement only, regardless of how many ordinary runs belong to the job.
    let prepares = 0;
    const countedDatabase: D1Database = {
      prepare(query: string) {
        prepares += 1;
        return database.prepare(query);
      },
      batch(statements) {
        return database.batch(statements);
      },
    };
    expect(await latestResearchAssessmentReceiptHref(countedDatabase, TENANT, job.id)).toBe(
      expectedHref,
    );
    expect(prepares).toBe(1);

    // Stage-only marker on the newest marker row fails closed: no link and no raw stage/output.
    sqlite
      .prepare("UPDATE content_job_runs SET occurrence_key = 'manual:conflict' WHERE id = ?")
      .run(assessment.run.id);
    expect(await latestResearchAssessmentReceiptHref(database, TENANT, job.id)).toBeNull();
    const conflictDetail = await renderDetail(database, job.id);
    expect(conflictDetail).not.toContain("Editorial research assessment");
    expect(conflictDetail).not.toContain("?assessment=");
    expectNoRawAssessment(conflictDetail);

    // Occurrence-only marker also fails closed and stays out of ordinary history.
    const occurrenceOnlyJob = await createManualJob(database, {
      instruction: "Occurrence marker only job",
      subject: "Occurrence marker only",
    });
    const claimed = await claimManualOccurrence(database, TENANT, occurrenceOnlyJob.id, {
      requestId: "ui-occurrence-only",
      now: BASE_MS + 2 * MINUTE_MS,
    });
    expect(claimed?.created).toBe(true);
    if (!claimed) return;
    sqlite
      .prepare("UPDATE content_job_runs SET stage = 'claimed', occurrence_key = 'research_assessment:req-only' WHERE id = ?")
      .run(claimed.run.id);
    expect(
      await latestResearchAssessmentReceiptHref(database, TENANT, occurrenceOnlyJob.id),
    ).toBeNull();
    const occurrenceOnlyDetail = await renderDetail(database, occurrenceOnlyJob.id);
    expect(occurrenceOnlyDetail).not.toContain("Editorial research assessment");
    expect(occurrenceOnlyDetail).not.toContain("?assessment=");
    expectNoRawAssessment(occurrenceOnlyDetail);
  });
});
