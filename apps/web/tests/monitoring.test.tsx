import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  database: null as unknown,
  access: vi.fn(),
  lanes: vi.fn(),
  attention: vi.fn(),
  customer: vi.fn(),
  bindings: vi.fn(),
  items: vi.fn(),
  setting: vi.fn(),
}));

class NotFoundError extends Error {}

vi.mock("@/lib/auth", () => ({ requireAccess: mocks.access }));
vi.mock("@/lib/env", () => ({ setting: mocks.setting }));
vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return { ...actual, db: vi.fn(async () => mocks.database) };
});
vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new NotFoundError("not found");
  }),
  useRouter: () => ({ refresh: () => undefined }),
}));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
}));
vi.mock("@/lib/views", () => ({
  readLanes: mocks.lanes,
  readAttention: mocks.attention,
  readCustomer: mocks.customer,
  readBindings: mocks.bindings,
}));
vi.mock("@/lib/content", () => ({ readItems: mocks.items }));
vi.mock("@/lib/crawlseo", () => ({ listOpportunities: vi.fn(async () => ({ items: [] })) }));
vi.mock("@/components/item-card", () => ({ ItemCard: ({ item }: { item: { title: string } }) => <article>{item.title}</article> }));
vi.mock("../src/app/c/[customerId]/jobs/actions", () => ({
  approveContentJobArtifactAction: vi.fn(),
  keepWaitingOnEditorialAction: vi.fn(),
  pauseContentJobAction: vi.fn(),
  reconcileContentJobDeliveryAction: vi.fn(),
  resumeContentJobAction: vi.fn(),
  runContentJobNowAction: vi.fn(),
}));

import MonitoringPage from "../src/app/c/[customerId]/monitoring/page";
import OverviewPage from "../src/app/c/[customerId]/overview/page";
import JobDetailPage from "../src/app/c/[customerId]/jobs/[jobId]/page";
import { createContentJob, claimManualOccurrence } from "@/lib/content-jobs";
import type { D1Database } from "@/lib/d1";
import { timeAgo } from "@/lib/format";
import { readAgencyMonitoring, readWriterAccounts } from "@/lib/monitoring";
import { seedBinding, seedCustomer, testDatabase } from "./fixtures/fake-d1";
import type Database from "better-sqlite3";

const NOW = Date.parse("2026-12-15T12:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

async function seedFixture(sqlite: Database.Database, database: D1Database, now = NOW) {
  seedCustomer(sqlite, "customer-a");
  seedCustomer(sqlite, "customer-b");
  seedCustomer(sqlite, "customer-c");
  seedCustomer(sqlite, "customer-d");
  seedCustomer(sqlite, "customer-retired");
  sqlite.prepare("UPDATE customers SET name = ? WHERE id = ?").run("Alpha Studio", "customer-a");
  sqlite.prepare("UPDATE customers SET name = ? WHERE id = ?").run("Beta Studio", "customer-b");
  sqlite.prepare("UPDATE customers SET name = ? WHERE id = ?").run("Gamma Studio", "customer-c");
  sqlite.prepare("UPDATE customers SET name = ? WHERE id = ?").run("Delta Studio", "customer-d");
  sqlite.prepare("UPDATE customers SET name = ?, status = 'retired' WHERE id = ?").run("Old Studio", "customer-retired");

  seedBinding(sqlite, "customer-a", "crawlseo_project", "project-a");
  seedBinding(sqlite, "customer-b", "crawlseo_project", "project-b");
  seedBinding(sqlite, "customer-d", "crawlseo_project", "project-d");

  const market = sqlite.prepare(
    `INSERT INTO market_research
       (customer_id, week_key, evidence_run_id, status, reason, requested_at, checked_at, finished_at, profile_revision, scope_source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  market.run("customer-a", "2026-W50", "old-run", "completed", null, iso(now - 7 * 86_400_000), iso(now - 7 * 86_400_000 + 300_000), iso(now - 7 * 86_400_000 + 600_000), 1, "owner");
  market.run("customer-a", "2026-W51", "new-run", "completed_with_gaps", null, iso(now - 2 * 3_600_000), iso(now - 2 * 3_600_000 + 300_000), iso(now - 2 * 3_600_000 + 1_200_000), 1, "owner");
  market.run("customer-b", "2026-W51", null, "skipped", "add what you offer or the topics you cover in Settings", iso(now - 3_600_000), iso(now - 3_600_000), iso(now - 3_600_000), 1, null);
  market.run("customer-d", "2026-W51", "crawler-run", "completed", null, iso(now - 1_800_000), iso(now - 1_800_000 + 300_000), iso(now - 1_800_000 + 600_000), 1, "crawler_assumed");

  const firstJob = await createContentJob(
    database,
    {
      customerId: "customer-a",
      contentKind: "article",
      instruction: "Write the weekly market note",
      subject: "Weekly market note",
      destinationRef: "",
      locales: ["en"],
      createdBy: "operator",
      schedule: { kind: "recurring", timezone: "UTC", cron: "0 9 * * *" },
    },
    now,
  );
  await createContentJob(
    database,
    {
      customerId: "customer-a",
      contentKind: "newsletter",
      instruction: "Send a later issue",
      subject: "Later issue",
      destinationRef: "",
      locales: ["en"],
      createdBy: "operator",
      schedule: { kind: "recurring", timezone: "UTC", cron: "0 9 20 * *" },
    },
    now,
  );
  const claimed = await claimManualOccurrence(database, "customer-a", firstJob.id, { requestId: "req-a", now });
  sqlite
    .prepare("UPDATE content_job_runs SET outcome = 'succeeded', stage = 'delivered', finished_at = ? WHERE id = ?")
    .run(iso(now + 120_000), claimed!.run.id);

  const secondJob = await createContentJob(
    database,
    {
      customerId: "customer-b",
      contentKind: "social",
      instruction: "Share the winter opening hours",
      destinationRef: "",
      locales: ["en"],
      createdBy: "operator",
    },
    now,
  );
  const claimedSecond = await claimManualOccurrence(database, "customer-b", secondJob.id, { requestId: "req-b", now: now + 60_000 });
  sqlite
    .prepare("UPDATE content_job_runs SET outcome = 'failed', stage = 'generation', reason_code = 'attempts_exhausted', reason_detail = 'The job kept stopping before it finished.', finished_at = ? WHERE id = ?")
    .run(iso(now + 180_000), claimedSecond!.run.id);

  const runInsert = sqlite.prepare(
    `INSERT INTO runs
       (id, customer_id, customer_key, lane_id, stage, status, started_at, finished_at, trigger, summary, error_code, error_detail, source, source_ref, observed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  runInsert.run("run-a-ok", "customer-a", "wix_site:a", "website", "crawl", "succeeded", iso(now - 900_000), iso(now - 840_000), "schedule", "Crawl finished", null, null, "crawlseo", "a-ok", iso(now - 600_000));
  runInsert.run("run-a-old", "customer-a", "wix_site:a", "social", "cycle", "stalled", iso(now - 3 * 86_400_000), null, "schedule", "Stopped updating", "STALLED", "no heartbeat", "cicero", "a-old", iso(now - 3 * 86_400_000 + 600_000));
  runInsert.run("run-a-fail", "customer-a", "wix_site:a", "articles", "crawl", "failed", iso(now - 2 * 3_600_000), iso(now - 2 * 3_600_000 + 60_000), "schedule", "Crawl failed on 3 pages", "CRAWL_TIMEOUT", "timed out", "crawlseo", "a-fail", iso(now - 2 * 3_600_000 + 120_000));
  runInsert.run("run-b-fail", "customer-b", "wix_site:b", "website", "crawl", "stalled", iso(now - 5 * 3_600_000), null, "schedule", "Stopped updating", "STALLED", null, "crawlseo", "b-fail", iso(now - 4 * 3_600_000));
  runInsert.run("run-retired", "customer-retired", "wix_site:old", "website", "crawl", "failed", iso(now - 3_600_000), null, "schedule", "Old failure", "OLD", null, "crawlseo", "old-fail", iso(now - 3_400_000));

  const cache = sqlite.prepare("INSERT INTO integration_cache (key, body, fetched_at) VALUES (?, ?, ?)");
  cache.run(
    "crawlseo:/api/internal/platform/projects/platform%3Acustomer-a/analytics?startDate=2026-12-01&endDate=2026-12-07",
    JSON.stringify({ gsc: { observedAt: iso(now - 4 * 3_600_000) }, ga4: { observedAt: iso(now - 5 * 3_600_000) } }),
    iso(now - 3 * 3_600_000),
  );
  cache.run(
    "crawlseo:/api/internal/platform/projects/platform%3Acustomer-a/analytics?startDate=2026-12-08&endDate=2026-12-14",
    JSON.stringify({ gsc: { observedAt: iso(now - 1_200_000) }, ga4: { observedAt: iso(now - 5 * 3_600_000) } }),
    iso(now - 1_200_000),
  );
  cache.run(
    "crawlseo:/api/internal/platform/projects/platform%3Acustomer-b/analytics?startDate=2026-12-01&endDate=2026-12-07",
    JSON.stringify({ gsc: { observedAt: iso(now - 2 * 3_600_000) }, ga4: { observedAt: iso(now - 2 * 3_600_000) } }),
    iso(now - 2 * 3_600_000),
  );
  cache.run(
    "crawlseo:/api/internal/platform/projects/platform%3Acustomer-b/analytics?startDate=2026-12-08&endDate=2026-12-14",
    "{not valid json",
    iso(now - 3_600_000),
  );
  cache.run("crawlseo:/api/internal/platform/projects/project-x/board", JSON.stringify({ observedAt: iso(now) }), iso(now));

  return { firstJob, secondJob };
}

describe("agency monitoring read model", () => {
  it("reads writer accounts with the Editorial bearer token and validates the response", async () => {
    const setting = vi.fn(async (name: string) => name === "EDITORIAL_URL" ? "https://editorial.test/" : "writer-secret");
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      items: [{ name: "opencode", model: "hidden-model", state: "ok", httpStatus: null, at: null }],
    }), { status: 200 }));
    await expect(readWriterAccounts({ setting, fetch })).resolves.toEqual({
      items: [{ name: "opencode", state: "ok", httpStatus: null, at: null }],
    });
    expect(fetch).toHaveBeenCalledWith("https://editorial.test/v1/writers", expect.objectContaining({
      headers: { authorization: "Bearer writer-secret", accept: "application/json" },
    }));
  });

  it.each([
    ["HTTP 503", async () => new Response("", { status: 503 })],
    ["timed out", async () => { throw new DOMException("deadline", "TimeoutError"); }],
    ["invalid response", async () => new Response("{bad", { status: 200 })],
  ])("reports %s from Editorial", async (reason, fetch) => {
    const setting = async (name: string) => name === "EDITORIAL_URL" ? "https://editorial.test" : "token";
    await expect(readWriterAccounts({ setting, fetch: fetch as typeof globalThis.fetch })).resolves.toEqual({ error: reason });
  });

  it("returns one row per active customer with latest research, jobs, failures and D1 freshness", async () => {
    const { database, sqlite } = testDatabase();
    const { firstJob, secondJob } = await seedFixture(sqlite, database);
    const monitoring = await readAgencyMonitoring(database, NOW);

    expect(monitoring.rows.map((row) => row.customerName)).toEqual(["Alpha Studio", "Beta Studio", "Delta Studio", "Gamma Studio"]);
    expect(monitoring.collectorLastAt).toBe(iso(NOW - 600_000));
    expect(monitoring.analyticsLastAt).toBe(iso(NOW - 1_200_000));

    const alpha = monitoring.rows.find((row) => row.customerId === "customer-a")!;
    expect(alpha.marketResearch).toMatchObject({
      weekKey: "2026-W51",
      status: "completed_with_gaps",
      evidenceRunId: "new-run",
      time: iso(NOW - 2 * 3_600_000 + 1_200_000),
    });
    expect(alpha.jobRun).toMatchObject({
      jobId: firstJob.id,
      outcome: "succeeded",
      reasonCode: null,
      subject: "Weekly market note",
    });
    expect(alpha.nextRun).toMatchObject({
      jobId: firstJob.id,
      nextDueAt: "2026-12-16T09:00:00Z",
    });
    expect(alpha.failures14d).toBe(2);
    expect(alpha.latestFailure).toMatchObject({
      runId: "run-a-fail",
      lane: "articles",
      stage: "crawl",
      status: "failed",
      errorCode: "CRAWL_TIMEOUT",
    });
    expect(alpha.freshness.collectorAt).toBe(iso(NOW - 600_000));
    expect(alpha.freshness.analytics).toEqual({
      state: "cached",
      fetchedAt: iso(NOW - 1_200_000),
      ga4ObservedAt: iso(NOW - 5 * 3_600_000),
      gscObservedAt: iso(NOW - 1_200_000),
    });

    const beta = monitoring.rows.find((row) => row.customerId === "customer-b")!;
    expect(beta.marketResearch).toMatchObject({
      weekKey: "2026-W51",
      status: "skipped",
      reason: "add what you offer or the topics you cover in Settings",
    });
    expect(beta.jobRun).toMatchObject({
      jobId: secondJob.id,
      outcome: "failed",
      reasonCode: "attempts_exhausted",
    });
    expect(beta.nextRun).toBeNull();
    expect(beta.failures14d).toBe(1);
    expect(beta.latestFailure).toMatchObject({ runId: "run-b-fail", status: "stalled" });
    expect(beta.freshness.analytics).toEqual({
      state: "cached",
      fetchedAt: iso(NOW - 3_600_000),
      ga4ObservedAt: null,
      gscObservedAt: null,
    });

    const gamma = monitoring.rows.find((row) => row.customerId === "customer-c")!;
    expect(gamma.marketResearch).toBeNull();
    expect(gamma.jobRun).toBeNull();
    expect(gamma.nextRun).toBeNull();
    expect(gamma.failures14d).toBe(0);
    expect(gamma.latestFailure).toBeNull();
    expect(gamma.freshness).toEqual({ collectorAt: null, analytics: { state: "not-connected" } });

    const delta = monitoring.rows.find((row) => row.customerId === "customer-d")!;
    expect(delta.freshness.analytics).toEqual({ state: "not-cached" });
    expect(delta.marketResearch).toMatchObject({ status: "completed", scopeSource: "crawler_assumed" });
  });

  it("reads only exact analytics cache endpoints within the literal project prefix", async () => {
    const { database, sqlite } = testDatabase();
    seedCustomer(sqlite, "customer-a");
    seedCustomer(sqlite, "customer-b");
    seedCustomer(sqlite, "customer-c");
    seedBinding(sqlite, "customer-a", "crawlseo_project", "project-a");
    seedBinding(sqlite, "customer-b", "crawlseo_project", "project-b");
    seedBinding(sqlite, "customer-c", "crawlseo_project", "project/encoded");

    const cache = sqlite.prepare("INSERT INTO integration_cache (key, body, fetched_at) VALUES (?, ?, ?)");
    const body = (observedAt: string) => JSON.stringify({
      ga4: { observedAt },
      gsc: { observedAt },
    });
    cache.run(
      "crawlseo:/api/internal/platform/projects/platform%3Acustomer-a/analytics?startDate=2026-12-08&endDate=2026-12-14",
      body("2026-12-15T08:00:00Z"),
      iso(NOW - 3_600_000),
    );
    cache.run(
      "crawlseo:/api/internal/platform/projects/platform%3Acustomer-b/analytics?startDate=2026-12-08&endDate=2026-12-14",
      body("2026-12-15T09:00:00Z"),
      iso(NOW - 1_800_000),
    );
    cache.run(
      "crawlseo:/api/internal/platform/projects/platform%3Acustomer-c/analytics?startDate=2026-12-08&endDate=2026-12-14",
      body("2026-12-15T07:00:00Z"),
      iso(NOW - 7_200_000),
    );

    for (const key of [
      "crawlseo:/api/internal/platform/projects/platform%3Acustomer-a/analytics",
      "crawlseo:/api/internal/platform/projects/platform%3Acustomer-a/analytics-export?startDate=2026-12-08&endDate=2026-12-14",
      "crawlseo:/api/internal/platform/projects/platform%3Acustomer-a/extra/analytics?startDate=2026-12-08&endDate=2026-12-14",
      "crawlseo:/api/internal/platform/projects/platform:customer-c/x/analytics?startDate=2026-12-08&endDate=2026-12-14",
      "crawlseo:/api/internal/platform/projects0/project-a/analytics?startDate=2026-12-08&endDate=2026-12-14",
      "crawlseo:/api/internal/platform/other/projects/platform%3Acustomer-a/analytics?startDate=2026-12-08&endDate=2026-12-14",
    ]) {
      cache.run(key, body("2026-12-15T12:00:00Z"), iso(NOW));
    }

    const monitoring = await readAgencyMonitoring(database, NOW);
    const analyticsOf = (customerId: string) =>
      monitoring.rows.find((row) => row.customerId === customerId)!.freshness.analytics;

    expect(analyticsOf("customer-a")).toEqual({
      state: "cached",
      fetchedAt: iso(NOW - 3_600_000),
      ga4ObservedAt: "2026-12-15T08:00:00Z",
      gscObservedAt: "2026-12-15T08:00:00Z",
    });
    expect(analyticsOf("customer-b")).toEqual({
      state: "cached",
      fetchedAt: iso(NOW - 1_800_000),
      ga4ObservedAt: "2026-12-15T09:00:00Z",
      gscObservedAt: "2026-12-15T09:00:00Z",
    });
    expect(analyticsOf("customer-c")).toEqual({
      state: "cached",
      fetchedAt: iso(NOW - 7_200_000),
      ga4ObservedAt: "2026-12-15T07:00:00Z",
      gscObservedAt: "2026-12-15T07:00:00Z",
    });
    expect(monitoring.analyticsLastAt).toBe(iso(NOW - 1_800_000));
  });

  it("shows only repeated site failures and exhausted recent lead deliveries", async () => {
    const { database, sqlite } = testDatabase();
    seedCustomer(sqlite, "customer-a");
    sqlite.prepare("INSERT INTO sites (id,customer_id,status,url) VALUES ('site-a','customer-a','ready','https://alpha.test')").run();
    sqlite.prepare("INSERT INTO site_uptime (site_id,url,checked_at,status,error,failures,down_since) VALUES ('site-a','https://alpha.test','2026-12-15T11:00:00Z',503,'HTTP 503',1,'2026-12-15T10:00:00Z')").run();
    let result = await readAgencyMonitoring(database, NOW);
    expect(result.rows[0]!.sitesDown).toEqual([]);
    sqlite.prepare("UPDATE site_uptime SET failures=2").run();
    const insert = sqlite.prepare("INSERT INTO hub_runs (id,site_id,event_type,ref,ability,status,error,attempts,updated_at) VALUES (?,?,?,?,?,'failed',?,?,?)");
    insert.run("old", "site-a", "form.submitted", "1", "mail.deliver:ack", "old error", 3, iso(NOW - 15 * 86_400_000));
    insert.run("retrying", "site-a", "form.submitted", "2", "mail.deliver", "retry", 2, iso(NOW));
    insert.run("latest", "site-a", "form.submitted", "3", "mail.deliver:ack", "bad address", 3, iso(NOW - 1000));
    result = await readAgencyMonitoring(database, NOW);
    expect(result.rows[0]!.sitesDown).toMatchObject([{ siteId: "site-a", status: 503 }]);
    expect(result.rows[0]!.leadsGaveUp14d).toBe(1);
    expect(result.rows[0]!.latestLeadGaveUp).toMatchObject({ ability: "mail.deliver:ack", error: "bad address" });
  });
});

describe("agency monitoring page", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    mocks.setting.mockResolvedValue(undefined);
    // The page reads the 14-day failure window from the clock; the fixture is written at NOW.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const { database, sqlite } = testDatabase();
    await seedFixture(sqlite, database);
    sqlite.prepare("INSERT INTO sites (id,customer_id,status,url) VALUES ('monitor-site','customer-a','ready','https://alpha.test')").run();
    sqlite.prepare("INSERT INTO site_uptime (site_id,url,checked_at,status,error,failures,down_since) VALUES ('monitor-site','https://alpha.test','2026-12-15T11:00:00Z',503,'HTTP 503',2,'2026-12-15T10:00:00Z')").run();
    sqlite.prepare("INSERT INTO hub_runs (id,site_id,event_type,ref,ability,status,error,attempts,updated_at) VALUES ('lead-fail','monitor-site','form.submitted','ref','mail.deliver:ack','failed','bad address',3,?)").run(iso(NOW - 1000));
    mocks.database = database;
    mocks.access.mockResolvedValue({ role: "operator", sub: "operator" });
    mocks.lanes.mockResolvedValue([]);
    mocks.attention.mockResolvedValue([]);
    mocks.customer.mockResolvedValue({ id: "customer-a", name: "Alpha Studio", domain: "alpha.test" });
    mocks.bindings.mockResolvedValue([]);
    mocks.items.mockResolvedValue([]);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is operator-only and lives only in the all-customers scope", async () => {
    mocks.access.mockResolvedValueOnce({ role: "customer", customerId: "customer-a", sub: "customer" });
    await expect(
      MonitoringPage({ params: Promise.resolve({ customerId: "all" }) }),
    ).rejects.toBeInstanceOf(NotFoundError);

    mocks.access.mockResolvedValueOnce({ role: "customer", customerId: "customer-a", sub: "customer" });
    await expect(
      MonitoringPage({ params: Promise.resolve({ customerId: "customer-a" }) }),
    ).rejects.toBeInstanceOf(NotFoundError);

    mocks.access.mockResolvedValueOnce({ role: "operator", sub: "operator" });
    await expect(
      MonitoringPage({ params: Promise.resolve({ customerId: "customer-a" }) }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("renders one monitoring row per active customer with detail links", async () => {
    const html = renderToStaticMarkup(await MonitoringPage({ params: Promise.resolve({ customerId: "all" }) }));
    expect(html).toContain("Agency monitoring");
    expect(html).toContain("Alpha Studio");
    expect(html).toContain("Beta Studio");
    expect(html).toContain("Gamma Studio");
    expect(html).toContain("Delta Studio");
    expect(html).not.toContain("Old Studio");
    expect(html).toContain("Completed with gaps");
    expect(html).toContain("Gaps: reported");
    expect(html).toContain("topics from site crawl (unconfirmed)");
    expect(html).toContain("Weekly market note");
    expect(html).toContain("Next run:");
    expect(html).toContain("/c/customer-a/jobs/");
    expect(html).toContain("/c/customer-a/runs/run-a-fail");
    expect(html).toContain("2 flagged / 14 d");
    expect(html).toContain("GA4:");
    expect(html).toContain("GSC:");
    expect(html).toContain("2026-12-15 07:00Z");
    expect(html).toContain("2026-12-15 11:40Z");
    expect(html).toContain("not recorded");
    expect(html).toContain("No cached read");
    expect(html).toContain("All sites up");
    expect(html).toContain("https://alpha.test");
    expect(html).toContain("visitor confirmation");
    expect(html).toContain("1 lead deliveries gave up / 14 d");
    expect(html).toContain("Not connected");
    expect(html).toContain("/c/customer-a/overview");
    expect(html).toContain("/c/customer-a/analytics");
  });

  it("renders exhausted and unknown writer accounts with status", async () => {
    mocks.setting.mockImplementation(async (name: string) => name === "EDITORIAL_URL" ? "https://editorial.test" : "token");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ items: [
      { name: "writer-a", model: "private-model", state: "exhausted", httpStatus: 402, at: "2026-12-15T11:55:00Z" },
      { name: "writer-b", model: "private-model", state: "unknown", httpStatus: null, at: null },
    ] }), { status: 200 })) as typeof fetch);
    try {
      const html = renderToStaticMarkup(await MonitoringPage({ params: Promise.resolve({ customerId: "all" }) }));
      expect(html).toContain('data-status="failed">writer-a out of credit (HTTP 402)');
      expect(html).toContain("writer-b not used yet");
      expect(html).not.toContain("private-model");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    ["HTTP 503", async () => new Response("", { status: 503 })],
    ["timed out", async () => { throw new DOMException("deadline", "TimeoutError"); }],
    ["invalid response", async () => new Response("bad", { status: 200 })],
  ])("shows Editorial did not answer (%s)", async (reason, fetch) => {
    mocks.setting.mockImplementation(async (name: string) => name === "EDITORIAL_URL" ? "https://editorial.test" : "token");
    vi.stubGlobal("fetch", fetch);
    try {
      const html = renderToStaticMarkup(await MonitoringPage({ params: Promise.resolve({ customerId: "all" }) }));
      expect(html).toContain(`Writer accounts: Editorial did not answer (${reason})`);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("links agency monitoring from the all-customers overview only", async () => {
    const all = renderToStaticMarkup(await OverviewPage({ params: Promise.resolve({ customerId: "all" }) }));
    expect(all).toContain("/c/all/monitoring");
    expect(all).toContain("Agency monitoring");

    const one = renderToStaticMarkup(await OverviewPage({ params: Promise.resolve({ customerId: "customer-a" }) }));
    expect(one).not.toContain("/c/all/monitoring");
  });
});

describe("job date formatter", () => {
  it("labels future next runs as upcoming instead of just now", () => {
    expect(timeAgo("2026-12-15T12:30:00Z", NOW)).toBe("in 30 min");
    expect(timeAgo("2026-12-15T15:00:00Z", NOW)).toBe("in 3 h");
    expect(timeAgo("2026-12-18T12:00:00Z", NOW)).toBe("in 3 d");
    expect(timeAgo("2026-12-15T12:00:20Z", NOW)).toBe("in under a minute");
    expect(timeAgo("2026-12-15T11:55:00Z", NOW)).toBe("5 min ago");
    expect(timeAgo("never-parsed", NOW)).toBe("unknown");
    expect(timeAgo(null, NOW)).toBe("never");
  });

  it("shows a future next run correctly on the Jobs detail page", async () => {
    const { database, sqlite } = testDatabase();
    const { firstJob } = await seedFixture(sqlite, database);
    const future = new Date(Date.now() + 4 * 3_600_000).toISOString();
    sqlite.prepare("UPDATE content_jobs SET next_due_at = ? WHERE id = ?").run(future, firstJob.id);
    mocks.database = database;
    mocks.access.mockResolvedValue({ role: "operator", sub: "operator" });

    const html = renderToStaticMarkup(await JobDetailPage({
      params: Promise.resolve({ customerId: "customer-a", jobId: firstJob.id }),
      searchParams: Promise.resolve({}),
    }));
    expect(html).toContain("Next run");
    expect(html).toContain("in 4 h");
    expect(html).not.toContain("just now");
  });
});
