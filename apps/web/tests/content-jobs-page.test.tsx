import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  database: null as unknown,
  sqlite: null as unknown,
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
  toggleContentJobScheduleAction: vi.fn(),
  rescheduleContentJobAction: vi.fn(),
  createWeeklyArticleDraftAction: vi.fn(),
}));

import JobsPage from "../src/app/c/[customerId]/jobs/page";
import JobDetailPage from "../src/app/c/[customerId]/jobs/[jobId]/page";
import { claimManualOccurrence, createContentJob, runContentJob, setContentJobState } from "@/lib/content-jobs";
import type { D1Database } from "@/lib/d1";
import { CmsDestination, FakeEditorial, FakeProvider, depsFor, FIXED_NOW } from "./fixtures/content-jobs-fakes";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

function postReturnValues(html: string, button: string): string[][] {
  return [...html.matchAll(/<form\b([^>]*)>(.*?)<\/form>/gs)]
    .filter(([, attrs, body]) => !attrs!.includes('method="get"') && body!.includes(`>${button}</button>`))
    .map(([, , body]) => [...body!.matchAll(/name="marketingSite" value="([^"]*)"/g)].map(([, value]) => value!));
}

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
    mocks.sqlite = sqlite;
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
      searchParams: Promise.resolve({ siteId: ["", "site-a", "site-a"] }),
    }));
    expect(html).toContain("Write an article about the winter menu");
    expect(html).toContain("Run now");
    expect(html).toContain("Pause schedule");
    expect(html).toContain("Executions");
    expect(html).toContain("destination needs setup");
    expect(html).not.toContain("stack");
    expect(postReturnValues(html, "Run now")).toEqual([["", "site-a", "site-a"]]);
    expect(postReturnValues(html, "Pause schedule")).toEqual([["", "site-a", "site-a"]]);

    const fleet = renderToStaticMarkup(await JobDetailPage({
      params: Promise.resolve({ customerId: "all", jobId: mocks.jobId }),
      searchParams: Promise.resolve({ marketingSite: "site-a" }),
    }));
    expect(postReturnValues(fleet, "Run now")).toEqual([[]]);
  });

  it("shows a successful execution's detail as a Result without inventing a coded reason", async () => {
    const sqlite = mocks.sqlite as ReturnType<typeof testDatabase>["sqlite"];
    sqlite
      .prepare(
        "UPDATE content_job_runs SET outcome = 'succeeded', reason_code = NULL, reason_detail = 'Artifact made; this job has no destination.' WHERE job_id = ?",
      )
      .run(mocks.jobId);
    const html = renderToStaticMarkup(await JobDetailPage({
      params: Promise.resolve({ customerId: "tenant-a", jobId: mocks.jobId }),
      searchParams: Promise.resolve({}),
    }));
    expect(html).toContain("<h2>Result</h2>");
    expect(html).toContain("Artifact made; this job has no destination.");
    expect(html).not.toContain("A coded reason was recorded.");
    expect(html).not.toContain("What happened");
  });

  it("lists the scheduled jobs with their cadence and a switch, and keeps manual jobs out", async () => {
    const database = mocks.database as D1Database;
    await createContentJob(
      database,
      {
        customerId: "tenant-a",
        contentKind: "article",
        instruction: "Write a weekly article about the market",
        subject: "Weekly market note",
        destinationRef: "fixture-site",
        locales: ["en"],
        createdBy: "fixture-owner",
        schedule: { kind: "recurring", timezone: "Europe/Madrid", cron: "0 9 * * 1" },
      },
      FIXED_NOW,
    );
    const html = renderToStaticMarkup(await JobsPage({
      params: Promise.resolve({ customerId: "tenant-a" }),
      searchParams: Promise.resolve({ view: "schedules", marketingSite: "site-a" }),
    }));
    expect(html).toContain("Schedules");
    expect(html).toContain("Weekly market note");
    expect(html).toContain("Monday at 09:00 (Europe/Madrid)");
    // The switch is the point of the screen: one click turns the schedule off without opening it.
    expect(html).toContain("Turn off");
    expect(postReturnValues(html, "Turn off")).toEqual([["site-a"], ["site-a"]]);
    // A manual job has no schedule to switch, so it is not listed here.
    expect(html).not.toContain("Write an article about the winter menu");
  });

  it("edits a repeating cadence from the Schedules view, previewing the next three runs", async () => {
    const database = mocks.database as D1Database;
    const job = await createContentJob(
      database,
      {
        customerId: "tenant-a",
        contentKind: "article",
        instruction: "Write a fortnightly round-up",
        subject: "Fortnightly round-up",
        destinationRef: "fixture-site",
        locales: ["en"],
        createdBy: "fixture-owner",
        schedule: { kind: "recurring", timezone: "Europe/Madrid", cron: "0 9 * * 1" },
      },
      FIXED_NOW,
    );
    const list = renderToStaticMarkup(await JobsPage({
      params: Promise.resolve({ customerId: "tenant-a" }),
      searchParams: Promise.resolve({ view: "schedules" }),
    }));
    expect(list).toContain("Edit cadence");

    // Preview is a GET: the same calculation the sweep runs, on the draft expression.
    const preview = renderToStaticMarkup(await JobsPage({
      params: Promise.resolve({ customerId: "tenant-a" }),
      searchParams: Promise.resolve({ view: "schedules", edit: job.id, cron: "0 9 * * 1", timezone: "Europe/Madrid", marketingSite: "site-a" }),
    }));
    expect(preview).toContain("Next three runs");
    expect(preview).toContain("Save cadence");
    expect(postReturnValues(preview, "Save cadence")).toEqual([["site-a"]]);
    expect(preview).toContain("09:00 (Europe/Madrid)");
    expect(preview.split("<time ").length - 1).toBe(3);

    const refused = renderToStaticMarkup(await JobsPage({
      params: Promise.resolve({ customerId: "tenant-a" }),
      searchParams: Promise.resolve({ view: "schedules", edit: job.id, cron: "0 9 * *", timezone: "Europe/Madrid" }),
    }));
    expect(refused).toContain("That cadence cannot be used");
    expect(refused).toContain("five fields");
    expect(refused).not.toContain("Save cadence");
  });

  it("offers a weekly article draft form on Schedules and previews its next runs", async () => {
    const list = renderToStaticMarkup(await JobsPage({
      params: Promise.resolve({ customerId: "tenant-a" }),
      searchParams: Promise.resolve({ view: "schedules" }),
    }));
    expect(list).toContain("Schedule a weekly article draft");
    expect(list).toContain('name="day"');
    expect(list).toContain('name="time"');
    expect(list).toContain('name="timezone"');
    expect(list).toContain('name="locales"');
    expect(list).toContain('name="instruction"');
    expect(list).toContain("Preview next runs");
    expect(list).not.toContain("Save weekly draft");

    const preview = renderToStaticMarkup(await JobsPage({
      params: Promise.resolve({ customerId: "tenant-a" }),
      searchParams: Promise.resolve({
        view: "schedules",
        day: "1",
        time: "09:00",
        timezone: "Europe/Madrid",
        locales: "en, es",
        instruction: "Write a weekly note for the owner",
        marketingSite: "site-a",
      }),
    }));
    expect(preview).toContain("Next run");
    expect(preview).toContain("Next three runs");
    expect(preview).toContain("Monday");
    expect(preview).toContain("09:00 (Europe/Madrid)");
    expect(preview).toContain("Save weekly draft");
    expect(postReturnValues(preview, "Save weekly draft")).toEqual([["site-a"]]);
    expect(preview).toContain("Draft only");

    const refused = renderToStaticMarkup(await JobsPage({
      params: Promise.resolve({ customerId: "tenant-a" }),
      searchParams: Promise.resolve({
        view: "schedules",
        day: "1",
        time: "09:00",
        timezone: "Mars/Olympus_Mons",
        locales: "en",
        instruction: "Write a weekly note for the owner",
      }),
    }));
    expect(refused).toContain("That weekly schedule cannot be used");
    expect(refused).toContain("timezone");
    expect(refused).not.toContain("Save weekly draft");
  });

  it("does not offer the weekly draft form on the fleet view", async () => {
    const html = renderToStaticMarkup(await JobsPage({
      params: Promise.resolve({ customerId: "all" }),
      searchParams: Promise.resolve({ view: "schedules" }),
    }));
    expect(html).not.toContain("Schedule a weekly article draft");
  });

  it("offers to turn a paused schedule back on", async () => {
    const database = mocks.database as D1Database;
    const job = await createContentJob(
      database,
      {
        customerId: "tenant-a",
        contentKind: "newsletter",
        instruction: "Send the weekly note",
        subject: "Weekly note",
        destinationRef: "fixture-site",
        locales: ["en"],
        createdBy: "fixture-owner",
        schedule: { kind: "recurring", timezone: "Europe/Madrid", cron: "0 9 * * 5" },
      },
      FIXED_NOW,
    );
    await setContentJobState(database, "tenant-a", job.id, "paused");
    const html = renderToStaticMarkup(await JobsPage({
      params: Promise.resolve({ customerId: "tenant-a" }),
      searchParams: Promise.resolve({ view: "schedules" }),
    }));
    expect(html).toContain("Turn on");
    expect(html).toContain("1 off");
  });
});
