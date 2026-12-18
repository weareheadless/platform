import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ResearchAssessmentReceipt } from "@/components/content-job-research-assessment-receipt";
import {
  claimManualOccurrence,
  createContentJob,
  readContentJobRuns,
  type ContentJob,
} from "@/lib/content-jobs";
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
  RESEARCH_ASSESSMENT_RECEIPT_QUERY_PARAM,
  loadResearchAssessmentReceipt,
  researchAssessmentReceiptHref,
  type ResearchAssessmentReceiptLoadResult,
} from "@/lib/content-job-research-assessment-receipt";
import { RESEARCH_ASSESSMENT_JOB_SUMMARY_STATUSES } from "@/lib/content-job-research-assessment-summary";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

const ADDITIVE_SQL = readFileSync(
  fileURLToPath(new URL("./fixtures/research-assessment-run-columns.sql", import.meta.url)),
  "utf8",
);
const TENANT = "t_api_fixture";
const OTHER_TENANT = "other_tenant";
const SITE = "s_api_fixture";
const NOW_MS = Date.parse("2027-04-05T10:00:00Z");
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
const FORBIDDEN_OUTPUT = /\b(draft|verified|approved|published|publish)\b/i;
const UNAVAILABLE_HTML =
  '<section class="ops-facts" aria-label="Editorial research assessment"><h2>Editorial research assessment</h2><p class="ops-muted">This assessment receipt is not available.</p></section>';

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

async function recordOnly(
  database: ReturnType<typeof testDatabase>["database"],
  job: ContentJob,
  requestId: string,
  leaseOwner: string,
  result: ResearchAssessmentResult,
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

function htmlText(value: string): string {
  return value.replaceAll("'", "&#x27;");
}

function expectSafeReceiptMarkup(html: string, forbiddenExact: string[] = []): void {
  expect(html).not.toMatch(FORBIDDEN_OUTPUT);
  expect(html).not.toContain("<form");
  expect(html).not.toContain("<button");
  expect(html).not.toContain("<input");
  expect(html).not.toContain("<select");
  expect(html).not.toContain("<textarea");
  expect(html).not.toContain("Run now");
  expect(html).not.toContain("Approve");
  expect(html).not.toContain("Start a new");
  expect(html).not.toContain("research_assessment");
  expect(html).not.toContain("providerAssignment");
  expect(html).not.toContain("assignmentDigest");
  expect(html).not.toContain("leaseOwner");
  expect(html).not.toContain("leaseExpiresAt");
  expect(html).not.toContain("schemaVersion");
  expect(html).not.toContain("skip_coverage_current");
  expect(html).not.toContain("provider-secret-token");
  expect(html).not.toContain(FINDING_VALUE);
  for (const value of forbiddenExact) expect(html).not.toContain(value);
}

function parseReceiptHref(href: string): {
  ownerId: string;
  jobId: string;
  executionId: string;
} {
  const url = new URL(href, "https://platform.test");
  const path = url.pathname.split("/").filter(Boolean);
  expect(path[0]).toBe("c");
  expect(path[2]).toBe("jobs");
  return {
    ownerId: decodeURIComponent(path[1] ?? ""),
    jobId: decodeURIComponent(path[3] ?? ""),
    executionId: url.searchParams.get(RESEARCH_ASSESSMENT_RECEIPT_QUERY_PARAM) ?? "",
  };
}

describe("isolated research assessment Jobs receipt", () => {
  it("builds an exact execution link and renders queued before any calls with read-only Jobs markup", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const job = await createManualJob(database);
    const admitted = await admitOnly(database, job, "receipt-queued", "receipt-owner-1");
    const runId = admitted.run.id;

    const href = researchAssessmentReceiptHref(TENANT, job.id, runId);
    expect(href).toBe(`/c/${TENANT}/jobs/${job.id}?assessment=${runId}`);
    const link = parseReceiptHref(href);
    expect(link).toEqual({ ownerId: TENANT, jobId: job.id, executionId: runId });

    const receipt = await loadResearchAssessmentReceipt(
      database,
      link.ownerId,
      link.jobId,
      link.executionId,
      () => NOW_MS,
    );
    expect(receipt).toEqual({
      state: "available",
      summary: {
        status: "queued",
        title: "Queued",
        detail: "The Editorial research assessment is waiting to start.",
      },
    });
    if (receipt.state !== "available") return;
    expect(Object.keys(receipt.summary).sort()).toEqual(["detail", "status", "title"]);
    expect(RESEARCH_ASSESSMENT_JOB_SUMMARY_STATUSES).toContain(receipt.summary.status);

    const html = renderToStaticMarkup(<ResearchAssessmentReceipt receipt={receipt} />);
    expect(html).toContain('class="ops-facts"');
    expect(html).toContain('class="ops-section-title"');
    expect(html).toContain('class="ops-status"');
    expect(html).toContain("Queued");
    expect(html).toContain("The Editorial research assessment is waiting to start.");
    expectSafeReceiptMarkup(html, [TENANT, SITE, job.id, runId, "receipt-owner-1", job.instruction]);
  });

  it("keeps showing the exact execution's Editorial recommendation when a newer run exists", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const job = await createManualJob(database);
    const completed = await recordOnly(database, job, "receipt-old", "receipt-owner-old", {
      schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
      decision: "skip",
      reason: "skip_coverage_current",
    });
    const newer = await admitOnly(
      database,
      job,
      "receipt-newer",
      "receipt-owner-newer",
      NOW_MS + 60_000,
    );
    const latest = (await readContentJobRuns(database, job.id, { limit: 1 }))[0];
    expect(latest?.id).toBe(newer.run.id);
    expect(newer.run.id).not.toBe(completed.run.id);

    const oldHref = researchAssessmentReceiptHref(TENANT, job.id, completed.run.id);
    const oldLink = parseReceiptHref(oldHref);
    const oldReceipt = await loadResearchAssessmentReceipt(
      database,
      oldLink.ownerId,
      oldLink.jobId,
      oldLink.executionId,
      () => NOW_MS,
    );
    expect(oldReceipt).toEqual({
      state: "available",
      summary: {
        status: "skip",
        title: "Editorial suggests no action",
        detail: "Editorial's research assessment recommends no editorial action for this topic.",
      },
    });
    const oldHtml = renderToStaticMarkup(<ResearchAssessmentReceipt receipt={oldReceipt} />);
    expect(oldHtml).toContain("Editorial suggests no action");
    expect(oldHtml).toContain(
      htmlText("Editorial's research assessment recommends no editorial action for this topic."),
    );
    expect(oldHtml).not.toContain("Queued");
    expectSafeReceiptMarkup(oldHtml, [job.id, completed.run.id, newer.run.id, TENANT]);

    const newerReceipt = await loadResearchAssessmentReceipt(
      database,
      TENANT,
      job.id,
      newer.run.id,
      () => NOW_MS + 60_000,
    );
    expect(newerReceipt).toEqual({
      state: "available",
      summary: {
        status: "queued",
        title: "Queued",
        detail: "The Editorial research assessment is waiting to start.",
      },
    });
  });

  it("denies cross-tenant, wrong-job, missing, foreign and inconsistent ids with one indistinguishable unavailable receipt", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const job = await createManualJob(database);
    const run = await admitOnly(database, job, "receipt-scope", "receipt-owner-scope");
    const otherJob = await createManualJob(database);
    const otherRun = await admitOnly(database, otherJob, "receipt-other-job", "receipt-owner-other");
    const otherTenantJob = await createManualJob(database, OTHER_TENANT, "s_other_site");

    const genericJob = await createManualJob(database);
    const generic = await claimManualOccurrence(database, TENANT, genericJob.id, {
      requestId: "receipt-generic",
      now: NOW_MS,
    });
    expect(generic?.created).toBe(true);

    const inconsistent = await admitOnly(database, job, "receipt-inconsistent", "receipt-owner-bad");
    await database
      .prepare("UPDATE content_job_runs SET stage = 'research_assessed' WHERE id = ?1")
      .bind(inconsistent.run.id)
      .run();

    const cases: Array<{
      label: string;
      result: ResearchAssessmentReceiptLoadResult;
      forbidden: string[];
    }> = [
      {
        label: "foreign tenant reads the owner's job/run",
        result: await loadResearchAssessmentReceipt(
          database,
          OTHER_TENANT,
          job.id,
          run.run.id,
          () => NOW_MS,
        ),
        forbidden: [OTHER_TENANT, job.id, run.run.id],
      },
      {
        label: "operator all view is not an authorized owner",
        result: await loadResearchAssessmentReceipt(database, "all", job.id, run.run.id, () => NOW_MS),
        forbidden: ["all", job.id, run.run.id],
      },
      {
        label: "owner reading another tenant's job",
        result: await loadResearchAssessmentReceipt(
          database,
          TENANT,
          otherTenantJob.id,
          run.run.id,
          () => NOW_MS,
        ),
        forbidden: [TENANT, otherTenantJob.id, run.run.id],
      },
      {
        label: "wrong job id",
        result: await loadResearchAssessmentReceipt(
          database,
          TENANT,
          otherJob.id,
          run.run.id,
          () => NOW_MS,
        ),
        forbidden: [TENANT, otherJob.id, run.run.id],
      },
      {
        label: "exact execution from another job",
        result: await loadResearchAssessmentReceipt(
          database,
          TENANT,
          job.id,
          otherRun.run.id,
          () => NOW_MS,
        ),
        forbidden: [TENANT, job.id, otherRun.run.id],
      },
      {
        label: "missing execution id",
        result: await loadResearchAssessmentReceipt(
          database,
          TENANT,
          job.id,
          "not-a-real-execution",
          () => NOW_MS,
        ),
        forbidden: ["not-a-real-execution", job.id],
      },
      {
        label: "empty execution id",
        result: await loadResearchAssessmentReceipt(database, TENANT, job.id, "", () => NOW_MS),
        forbidden: [job.id],
      },
      {
        label: "non-assessment execution",
        result: await loadResearchAssessmentReceipt(
          database,
          TENANT,
          genericJob.id,
          generic?.run.id ?? "",
          () => NOW_MS,
        ),
        forbidden: [genericJob.id, generic?.run.id ?? ""],
      },
      {
        label: "inconsistent persisted assessment state",
        result: await loadResearchAssessmentReceipt(
          database,
          TENANT,
          job.id,
          inconsistent.run.id,
          () => NOW_MS,
        ),
        forbidden: [job.id, inconsistent.run.id, "research_assessed"],
      },
    ];

    for (const entry of cases) {
      expect(entry.result, entry.label).toEqual({ state: "unavailable" });
      const html = renderToStaticMarkup(<ResearchAssessmentReceipt receipt={entry.result} />);
      expect(html, entry.label).toBe(UNAVAILABLE_HTML);
      expect(html, entry.label).not.toMatch(/not found|forbidden|exists|invalid|tenant/i);
      expectSafeReceiptMarkup(html, entry.forbidden);
    }

    const allowed = await loadResearchAssessmentReceipt(
      database,
      TENANT,
      job.id,
      run.run.id,
      () => NOW_MS,
    );
    expect(allowed).toEqual({
      state: "available",
      summary: {
        status: "queued",
        title: "Queued",
        detail: "The Editorial research assessment is waiting to start.",
      },
    });
  });

  it("renders every allowlisted status with fixed read-only copy and no controls or internal data", () => {
    const cases = [
      {
        status: "queued",
        tone: "unknown",
        title: "Queued",
        detail: "The Editorial research assessment is waiting to start.",
      },
      {
        status: "assessing",
        tone: "running",
        title: "Assessing",
        detail: "The Editorial research assessment is in progress.",
      },
      {
        status: "dispatch_failed",
        tone: "failed",
        title: "Not started",
        detail:
          "The Editorial research assessment could not be queued and was not run. No recommendation is available.",
      },
      {
        status: "recovery_exhausted",
        tone: "failed",
        title: "Not started",
        detail:
          "The Editorial research assessment could not be started and was not run. No recommendation is available.",
      },
      {
        status: "reconciliation_required",
        tone: "waiting_human",
        title: "Interrupted",
        detail:
          "The Editorial research assessment was interrupted and needs reconciliation. No recommendation is available yet.",
      },
      {
        status: "interrupted",
        tone: "failed",
        title: "Interrupted",
        detail:
          "The Editorial research assessment was interrupted before a recommendation was recorded. No recommendation is available.",
      },
      {
        status: "new",
        tone: "succeeded",
        title: "Editorial suggests new content",
        detail: "Editorial's research assessment suggests new coverage for this topic.",
      },
      {
        status: "update_existing",
        tone: "succeeded",
        title: "Editorial suggests an update",
        detail: "Editorial's research assessment suggests updating existing content.",
      },
      {
        status: "skip",
        tone: "succeeded",
        title: "Editorial suggests no action",
        detail: "Editorial's research assessment recommends no editorial action for this topic.",
      },
      {
        status: "needs_reporting",
        tone: "waiting_human",
        title: "Editorial needs more information",
        detail:
          "Editorial needs more information before it can make a research assessment decision.",
      },
      {
        status: "hold",
        tone: "waiting_human",
        title: "Editorial needs review",
        detail: "Editorial's research assessment needs a person to review it.",
      },
    ] as const;

    expect(cases.map((entry) => entry.status)).toEqual([...RESEARCH_ASSESSMENT_JOB_SUMMARY_STATUSES]);
    for (const entry of cases) {
      const html = renderToStaticMarkup(
        <ResearchAssessmentReceipt
          receipt={{
            state: "available",
            summary: { status: entry.status, title: entry.title, detail: entry.detail },
          }}
        />,
      );
      expect(html).toContain(entry.title);
      expect(html).toContain(htmlText(entry.detail));
      expect(html).toContain(`data-status="${entry.tone}"`);
      expectSafeReceiptMarkup(html);
    }
  });
});
