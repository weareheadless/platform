import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const fixtures = vi.hoisted(() => {
  const job = {
    id: "job-a", customerId: "business-a", contentKind: "article", state: "active",
    instruction: "Write a note", locales: ["en"],
    schedule: { kind: "recurring", cron: "0 9 * * 1", timezone: "UTC", onceAt: null },
  };
  return {
    job,
    listJobs: vi.fn(async () => [job]),
    readJob: vi.fn(async () => job),
    readItems: vi.fn(async () => []),
  };
});

vi.mock("@/lib/auth", () => ({ requireAccess: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: async () => "read-only fixture" }));
vi.mock("@/lib/market-research", () => ({
  readLatestMarketResearch: vi.fn(),
  marketResearchLine: () => "No research",
}));
vi.mock("@/lib/content", () => ({
  countItems: async () => ({ published: 80 }),
  readItems: fixtures.readItems,
}));
vi.mock("@/lib/content-jobs", () => ({
  CONTENT_KINDS: ["article"],
  countContentJobs: async () => ({ total: 80, byState: {}, byKind: {} }),
  listContentJobs: fixtures.listJobs,
  readContentJob: fixtures.readJob,
  countContentJobRuns: async () => 60,
  readContentJobRuns: async () => [{
    id: "run-a", generationKey: "generation-a", createdAt: "2026-12-28T09:00:00Z",
    trigger: "manual", stage: "prepare", outcome: "held", reasonCode: "owner_facts_unconfirmed",
  }],
  latestActionNeeded: () => null,
  plainJobReason: () => null,
}));
vi.mock("../src/app/c/[customerId]/jobs/actions", () => ({
  approveContentJobArtifactAction: vi.fn(),
  createWeeklyArticleDraftAction: vi.fn(),
  keepWaitingOnEditorialAction: vi.fn(),
  pauseContentJobAction: vi.fn(),
  reconcileContentJobDeliveryAction: vi.fn(),
  rescheduleContentJobAction: vi.fn(),
  resumeContentJobAction: vi.fn(),
  runContentJobNowAction: vi.fn(),
  toggleContentJobScheduleAction: vi.fn(),
}));

import ContentPage from "../src/app/c/[customerId]/content/page";
import JobDetailPage from "../src/app/c/[customerId]/jobs/[jobId]/page";
import JobsPage from "../src/app/c/[customerId]/jobs/page";

function links(html: string) {
  return [...html.matchAll(/href="([^"]+)"/g)].map(([, href]) => new URL(href!.replaceAll("&amp;", "&"), "https://fixture.test"));
}

function getFormValues(html: string) {
  return [...html.matchAll(/<form\b[^>]*method="get"[^>]*>(.*?)<\/form>/gs)].map(([, body]) =>
    [...body!.matchAll(/<input\b[^>]*name="marketingSite"[^>]*>/g)].map(([input]) => input.match(/value="([^"]*)"/)?.[1]),
  );
}

describe("business-wide Marketing return navigation", () => {
  const customerId = "business-a";
  const params = Promise.resolve({ customerId });
  const jobParams = Promise.resolve({ customerId, jobId: fixtures.job.id });
  const invalid = ["", " padded ", "padded"];

  it("carries raw canonical values on Jobs tabs, filters, pagination and both detail links without narrowing reads", async () => {
    const html = renderToStaticMarkup(await JobsPage({
      params, searchParams: Promise.resolve({ siteId: invalid, marketingSite: "ignored", kind: "article", page: "2" }),
    }));
    const urls = links(html);
    expect(urls.filter((url) => url.pathname.endsWith("/job-a"))).toHaveLength(2);
    expect(urls.some((url) => url.searchParams.get("view") === "schedules")).toBe(true);
    expect(urls.some((url) => url.searchParams.get("state") === "paused")).toBe(true);
    expect(urls.some((url) => url.searchParams.get("page") === "3")).toBe(true);
    expect(urls.map((url) => url.searchParams.getAll("marketingSite"))).toEqual(urls.map(() => invalid));
    expect(urls.every((url) => !url.searchParams.has("siteId"))).toBe(true);
    expect(getFormValues(html)).toEqual([invalid]);
    expect(fixtures.listJobs).toHaveBeenLastCalledWith("read-only fixture", {
      customerId, contentKind: "article", state: undefined, scheduledOnly: false, limit: 25, offset: 25,
    });
  });

  it("keeps legacy values on schedule editing, cancellation, previews and the saved-job link", async () => {
    const scope = { view: "schedules", marketingSite: "site-a" };
    const list = renderToStaticMarkup(await JobsPage({
      params, searchParams: Promise.resolve({ ...scope, saved: "1", job: fixtures.job.id }),
    }));
    expect(getFormValues(list)).toEqual([["site-a"], ["site-a"]]);
    expect(links(list).find((url) => url.searchParams.has("edit"))?.searchParams.get("marketingSite")).toBe("site-a");
    expect(list).toContain('href="/c/business-a/jobs/job-a?marketingSite=site-a">Open the job');

    const editor = renderToStaticMarkup(await JobsPage({
      params, searchParams: Promise.resolve({ ...scope, edit: fixtures.job.id, page: "2" }),
    }));
    expect(getFormValues(editor)).toEqual([["site-a"], ["site-a"], ["site-a"]]);
    expect(editor).toContain('href="/c/business-a/jobs?view=schedules&amp;page=2&amp;marketingSite=site-a">Cancel');
  });

  it("carries return values on detail back and execution pagination but uses siteId for same-customer Settings", async () => {
    const html = renderToStaticMarkup(await JobDetailPage({
      params: jobParams, searchParams: Promise.resolve({ page: "2", marketingSite: invalid }),
    }));
    const urls = links(html);
    const jobLinks = urls.filter((url) => url.pathname.includes("/jobs"));
    expect(jobLinks.map((url) => url.searchParams.get("page"))).toEqual([null, "1", "3"]);
    expect(jobLinks.map((url) => url.searchParams.getAll("marketingSite"))).toEqual([invalid, invalid, invalid]);
    expect(urls.find((url) => url.pathname.endsWith("/settings"))?.searchParams.getAll("siteId")).toEqual(invalid);
    expect(fixtures.readJob).toHaveBeenLastCalledWith("read-only fixture", customerId, fixtures.job.id);
  });

  it("keeps an explicit empty siteId instead of falling back on Content tabs, channels and pagination", async () => {
    const html = renderToStaticMarkup(await ContentPage({
      params, searchParams: Promise.resolve({ view: "published", page: "2", siteId: "", marketingSite: "ignored" }),
    }));
    const urls = links(html);
    expect(urls.some((url) => url.searchParams.get("lane") === "social")).toBe(true);
    expect(urls.some((url) => url.searchParams.get("page") === "3")).toBe(true);
    expect(urls.map((url) => url.searchParams.getAll("marketingSite"))).toEqual(urls.map(() => [""]));
    expect(fixtures.readItems).toHaveBeenLastCalledWith("read-only fixture", {
      customerId, states: ["published"], lane: undefined, limit: 24, offset: 24, priority: false,
    });
  });

  it("drops return context on operator all, including the cross-customer Settings link", async () => {
    const all = Promise.resolve({ customerId: "all" });
    const searchParams = Promise.resolve({ page: "2", marketingSite: "site-a" });
    const outputs = await Promise.all([
      JobsPage({ params: all, searchParams }),
      ContentPage({ params: all, searchParams }),
      JobDetailPage({ params: Promise.resolve({ customerId: "all", jobId: fixtures.job.id }), searchParams }),
    ]);
    for (const output of outputs) {
      const html = renderToStaticMarkup(output);
      expect(html).not.toMatch(/marketingSite|siteId/);
    }
    expect(renderToStaticMarkup(outputs[2])).toContain('href="/c/business-a/settings"');
  });
});
