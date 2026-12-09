import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  database: null as unknown,
  jobId: "" as string,
}));

vi.mock("@/lib/auth", () => ({ requireAccess: vi.fn(async () => ({ role: "operator", sub: "fixture-owner" })) }));
vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return { ...actual, db: vi.fn(async () => mocks.database) };
});
vi.mock("../src/app/c/[customerId]/jobs/actions", () => ({
  runContentJobNowAction: vi.fn(),
  pauseContentJobAction: vi.fn(),
  resumeContentJobAction: vi.fn(),
  approveContentJobArtifactAction: vi.fn(),
  reconcileContentJobDeliveryAction: vi.fn(),
}));

import JobsPage from "../src/app/c/[customerId]/jobs/page";
import JobDetailPage from "../src/app/c/[customerId]/jobs/[jobId]/page";
import { claimManualOccurrence, createContentJob, runContentJob } from "@/lib/content-jobs";
import { CmsDestination, FakeEditorial, FakeProvider, depsFor, FIXED_NOW } from "./fixtures/content-jobs-fakes";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * The two screens read the same records as the executor: a job shows its request, schedule and
 * latest outcome; the detail shows the hold in plain words and offers Run now, pause and the
 * execution history. The markup is checked without a browser.
 */

describe("jobs screens", () => {
  beforeEach(async () => {
    const { database, sqlite } = testDatabase();
    seedTenant(sqlite, "tenant-a");
    const job = await createContentJob(
      database,
      {
        customerId: "tenant-a",
        contentKind: "article",
        instruction: "Write an article about the winter menu",
        subject: "The winter menu",
        destinationRef: "fixture-site",
        locales: ["en"],
        createdBy: "fixture-owner",
      },
      FIXED_NOW,
    );
    const claimed = await claimManualOccurrence(database, "tenant-a", job.id, { requestId: "ui-1", now: FIXED_NOW });
    // No destination is wired in this slice, so the run holds honestly.
    await runContentJob(
      database,
      { kind: "content-job", version: 1, executionId: claimed!.run.id, definitionRevision: claimed!.run.definitionRevision, leaseOwner: claimed!.run.leaseOwner ?? "" },
      { ...depsFor({ destination: new CmsDestination(), editorial: new FakeEditorial(), provider: new FakeProvider() }), destinationFor: async () => null },
      FIXED_NOW,
    );
    mocks.database = database;
    mocks.jobId = job.id;
  });

  it("lists the job with its schedule, latest outcome and what it needs", async () => {
    const html = renderToStaticMarkup(await JobsPage({
      params: Promise.resolve({ customerId: "tenant-a" }),
      searchParams: Promise.resolve({}),
    }));
    expect(html).toContain("Jobs");
    expect(html).toContain("The winter menu");
    expect(html).toContain("Article");
    expect(html).toContain("Only when you run it");
    expect(html).toContain("Waiting on you");
    expect(html).toContain("destination needs setup");
  });

  it("shows the detail, the plain hold and the controls", async () => {
    const html = renderToStaticMarkup(await JobDetailPage({
      params: Promise.resolve({ customerId: "tenant-a", jobId: mocks.jobId }),
      searchParams: Promise.resolve({}),
    }));
    expect(html).toContain("Write an article about the winter menu");
    expect(html).toContain("Run now");
    expect(html).toContain("Pause schedule");
    expect(html).toContain("Executions");
    expect(html).toContain("destination needs setup");
    expect(html).not.toContain("stack");
  });
});
