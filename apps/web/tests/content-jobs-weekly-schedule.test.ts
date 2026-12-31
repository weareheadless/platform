import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  redirects: [] as string[],
  revalidated: [] as string[],
  requireAccess: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  redirect: (target: string) => {
    state.redirects.push(target);
    throw new Error(`NEXT_REDIRECT:${target}`);
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: (path: string) => state.revalidated.push(path) }));
vi.mock("@/lib/auth", () => ({ requireAccess: state.requireAccess }));
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));

import {
  approveContentJobArtifactAction,
  createWeeklyArticleDraftAction,
  keepWaitingOnEditorialAction,
  pauseContentJobAction,
  reconcileContentJobDeliveryAction,
  rescheduleContentJobAction,
  resumeContentJobAction,
  runContentJobNowAction,
  toggleContentJobScheduleAction,
} from "../src/app/c/[customerId]/jobs/actions";
import { claimManualOccurrence, createContentJob, readContentJob } from "@/lib/content-jobs";
import type { D1Database } from "@/lib/d1";
import { FIXED_NOW } from "./fixtures/content-jobs-fakes";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

function weeklyForm(): FormData {
  const form = new FormData();
  form.set("day", "1");
  form.set("time", "09:00");
  form.set("timezone", "Europe/Madrid");
  form.set("locales", "en, es");
  form.set("instruction", "Write a weekly article about the seasonal menu.");
  form.set("submissionId", "fixture-submission");
  return form;
}

const returnValues = ["", " site + & ", "site-a", "site-a"];

function withReturnValues(form = new FormData()): FormData {
  for (const value of returnValues) form.append("marketingSite", value);
  return form;
}

function redirectParams(target: string): URLSearchParams {
  return new URL(target, "https://fixture.test").searchParams;
}

async function redirected(run: () => Promise<void>): Promise<string> {
  try {
    await run();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.startsWith("NEXT_REDIRECT:")) return message.slice("NEXT_REDIRECT:".length);
    throw error;
  }
  throw new Error("expected a redirect");
}

describe("weekly article draft schedules", () => {
  beforeEach(() => {
    const { database, sqlite } = testDatabase();
    seedTenant(sqlite, "tenant-a");
    seedTenant(sqlite, "tenant-b", "fixture-site-b");
    state.database = database;
    state.redirects.length = 0;
    state.revalidated.length = 0;
    state.requireAccess.mockReset();
    state.requireAccess.mockImplementation(async (customerId: string) => {
      if (customerId === "tenant-b") throw new Error("forbidden");
      return { sub: "fixture-owner", role: "operator" };
    });
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("records a draft-only weekly article schedule with no destination and no immediate run", async () => {
    const target = await redirected(() => createWeeklyArticleDraftAction("tenant-a", withReturnValues(weeklyForm())));
    expect(target).toContain("/c/tenant-a/jobs?view=schedules&saved=1&job=");
    expect(redirectParams(target).getAll("marketingSite")).toEqual(returnValues);

    const database = state.database;
    const jobs = await database.prepare("SELECT * FROM content_jobs WHERE customer_id = 'tenant-a'").all<Record<string, unknown>>();
    expect(jobs.results).toHaveLength(1);
    const job = jobs.results[0]!;
    expect(job.content_kind).toBe("article");
    expect(job.delivery).toBe("draft");
    expect(job.destination_ref).toBe("");
    expect(job.target_json).toBeNull();
    expect(job.schedule_kind).toBe("recurring");
    expect(job.cron).toBe("0 9 * * 1");
    expect(job.timezone).toBe("Europe/Madrid");
    expect(job.locales_json).toBe('["en","es"]');
    expect(job.instruction).toBe("Write a weekly article about the seasonal menu.");
    expect(job.created_by).toBe("fixture-owner");
    expect(job.state).toBe("active");
    expect(job.next_due_at).toBe("2026-12-14T08:00:00Z");
    const runs = await database.prepare("SELECT COUNT(*) AS n FROM content_job_runs").first<{ n: number }>();
    expect(runs?.n).toBe(0);
    expect(state.revalidated).toContain("/c/tenant-a/jobs");
  });

  it("creates only one job for a duplicate double submit", async () => {
    const first = weeklyForm();
    const second = weeklyForm();
    const targets = await Promise.all([
      redirected(() => createWeeklyArticleDraftAction("tenant-a", first)),
      redirected(() => createWeeklyArticleDraftAction("tenant-a", second)),
    ]);
    expect(targets[0]).toBe(targets[1]);
    const sequential = await redirected(() => createWeeklyArticleDraftAction("tenant-a", weeklyForm()));
    expect(sequential).toBe(targets[0]);
    const jobs = await state.database.prepare("SELECT COUNT(*) AS n FROM content_jobs").first<{ n: number }>();
    expect(jobs?.n).toBe(1);
  });

  it("refuses the fleet view and never creates a job there", async () => {
    const target = await redirected(() => createWeeklyArticleDraftAction("all", withReturnValues(weeklyForm())));
    expect(target).toBe("/c/all/jobs?view=schedules");
    const jobs = await state.database.prepare("SELECT COUNT(*) AS n FROM content_jobs").first<{ n: number }>();
    expect(jobs?.n).toBe(0);
  });

  it("returns a refused schedule with its values and no job", async () => {
    const form = withReturnValues(weeklyForm());
    form.set("timezone", "Mars/Olympus_Mons");
    const target = await redirected(() => createWeeklyArticleDraftAction("tenant-a", form));
    expect(target).toContain("/c/tenant-a/jobs?");
    expect(target).toContain("view=schedules");
    expect(target).toContain("error=");
    expect(target).toContain("day=1");
    expect(target).toContain("timezone=Mars");
    expect(redirectParams(target).getAll("marketingSite")).toEqual(returnValues);
    const jobs = await state.database.prepare("SELECT COUNT(*) AS n FROM content_jobs").first<{ n: number }>();
    expect(jobs?.n).toBe(0);
  });

  it("checks the owner's access on the existing schedule actions", async () => {
    const database = state.database;
    const job = await createContentJob(
      database,
      {
        customerId: "tenant-a",
        contentKind: "article",
        instruction: "Write an existing scheduled article",
        locales: ["en"],
        destinationRef: "",
        schedule: { kind: "recurring", timezone: "UTC", cron: "0 9 * * 1" },
        createdBy: "fixture-owner",
      },
      FIXED_NOW,
    );

    await expect(toggleContentJobScheduleAction("tenant-a", "tenant-b", job.id, "paused")).rejects.toThrow("forbidden");
    const afterToggle = await readContentJob(database, "tenant-a", job.id);
    expect(afterToggle?.state).toBe("active");

    const form = new FormData();
    form.set("cron", "0 10 * * 2");
    form.set("timezone", "UTC");
    await expect(rescheduleContentJobAction("tenant-a", "tenant-b", job.id, 1, form)).rejects.toThrow("forbidden");
    const afterReschedule = await readContentJob(database, "tenant-a", job.id);
    expect(afterReschedule?.schedule.cron).toBe("0 9 * * 1");

    const target = await redirected(() => toggleContentJobScheduleAction("tenant-a", "tenant-a", job.id, "paused"));
    expect(target).toBe("/c/tenant-a/jobs?view=schedules");
    const paused = await readContentJob(database, "tenant-a", job.id);
    expect(paused?.state).toBe("paused");

    const switched = await redirected(() => toggleContentJobScheduleAction("tenant-a", "tenant-a", job.id, "active", withReturnValues()));
    expect(redirectParams(switched).getAll("marketingSite")).toEqual(returnValues);
    const fleet = await redirected(() => toggleContentJobScheduleAction("all", "tenant-a", job.id, "paused", withReturnValues()));
    expect(fleet).toBe("/c/all/jobs?view=schedules");
    state.requireAccess.mockResolvedValue({ sub: "fixture-owner", role: "operator" });
    const otherList = await redirected(() => toggleContentJobScheduleAction("tenant-b", "tenant-a", job.id, "active", withReturnValues()));
    expect(otherList).toBe("/c/tenant-b/jobs?view=schedules");
  });

  it("carries the schedule editor values alongside context on success and refusal", async () => {
    const created = redirectParams(await redirected(() => createWeeklyArticleDraftAction("tenant-a", weeklyForm())));
    const jobId = created.get("job")!;
    const form = withReturnValues();
    form.set("timezone", "UTC");
    for (const [cron, status] of [["0 10 * * 2", "saved"], ["bad cron", "error"]] as const) {
      form.set("cron", cron);
      const query = redirectParams(await redirected(() => rescheduleContentJobAction("tenant-a", "tenant-a", jobId, 2, form)));
      expect(query.get("view")).toBe("schedules");
      expect(query.get("edit")).toBe(jobId);
      expect(query.get("page")).toBe("2");
      expect(query.has(status)).toBe(true);
      expect(query.getAll("marketingSite")).toEqual(returnValues);
      if (status === "error") expect(query.get("cron")).toBe(cron);
    }
    const fleet = await redirected(() => rescheduleContentJobAction("all", "tenant-a", jobId, 2, form));
    expect(redirectParams(fleet).has("marketingSite")).toBe(false);
  });

  it("carries context on job detail transitions without changing failure destinations", async () => {
    const created = redirectParams(await redirected(() => createWeeklyArticleDraftAction("tenant-a", weeklyForm())));
    const jobId = created.get("job")!;
    const jobPath = `/c/tenant-a/jobs/${jobId}`;
    const form = withReturnValues();
    // An already active execution exercises the success redirect without dispatching anything.
    await claimManualOccurrence(state.database, "tenant-a", jobId);
    const transitions: [() => Promise<void>, string, Record<string, string>][] = [
      [() => pauseContentJobAction("tenant-a", jobId, form), jobPath, {}],
      [() => resumeContentJobAction("tenant-a", jobId, form), jobPath, {}],
      [() => runContentJobNowAction("tenant-a", jobId, form), jobPath, {}],
      [() => runContentJobNowAction("tenant-a", "missing", form), "/c/tenant-a/jobs", {}],
      [() => approveContentJobArtifactAction("tenant-a", jobId, "missing", form), jobPath, { approval: "run_not_found" }],
      [() => reconcileContentJobDeliveryAction("tenant-a", jobId, "missing", form), jobPath, { approval: "run_not_found" }],
      [() => keepWaitingOnEditorialAction("tenant-a", jobId, "missing", form), jobPath, { waiting: "not_possible" }],
    ];
    for (const [run, pathname, params] of transitions) {
      const url = new URL(await redirected(run), "https://fixture.test");
      expect(url.pathname).toBe(pathname);
      expect(url.searchParams.getAll("marketingSite")).toEqual(returnValues);
      for (const [key, value] of Object.entries(params)) expect(url.searchParams.get(key)).toBe(value);
    }
  });
});
