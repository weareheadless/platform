import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderLiveToday } from "@/components/owner-today";
import { daysOf, windowsForRange } from "@/lib/analytics-windows";
import type { SearchAnalytics } from "@/lib/crawlseo";
import { readDashboardFacts } from "@/lib/dashboard-context";
import { scopedAnalytics } from "@/lib/scoped-analytics";
import type { Session } from "@/lib/session";
import type { SiteRow } from "@/lib/sites";
import { readBriefing } from "@/lib/turn-briefing";
import { seedCrawlseo, seedTenant, testDatabase } from "./fixtures/fake-d1";

const mocks = vi.hoisted(() => ({ scope: vi.fn(), analytics: vi.fn(), board: vi.fn() }));

vi.mock("@/lib/crawlseo", () => ({
  crawlseoGet: mocks.scope,
  readAnalytics: mocks.analytics,
  listOpportunities: mocks.board,
}));
vi.mock("next/headers", () => ({ cookies: async () => new Map() }));
vi.mock("@/components/feed", () => ({
  FeedView: ({ pulse }: { pulse: { clicks: number; sessions: number } | null }) =>
    pulse ? `Pulse: ${pulse.clicks} clicks; ${pulse.sessions} sessions` : "No pulse",
}));
vi.mock("@/components/marketing-conversation-entry", () => ({
  MarketingConversationEntry: () => null, ownerQuestions: () => [], needsOwner: () => false,
}));
vi.mock("@/components/owner-today-hide", () => ({ HiddenNotes: () => null, TodayAlertRow: () => null }));
vi.mock("@/components/record-cta", () => ({ RecordCta: () => null }));
vi.mock("@/lib/auth", () => ({ readMarketingOwner: async () => false, requireAccess: async () => ({ sub: "owner" }) }));
vi.mock("@/lib/feed-load", async (original) => ({
  ...await original<typeof import("@/lib/feed-load")>(),
  loadFeed: async () => ({ projectId: "platform:tenant-a", entries: [], ratings: [], research: [] }),
}));
vi.mock("@/lib/marketing-conversation", () => ({ readMarketingQuestions: async () => [] }));
vi.mock("@/lib/marketing-priorities", () => ({ readPriorities: async () => "unavailable" }));
vi.mock("@/lib/specialist-turns", () => ({ readQuestionResponses: async () => ({}) }));

const customerId = "tenant-a";
const siteId = "site-a";
const projectRef = `platform:${customerId}`;
const siteRef = `${projectRef}:${siteId}`;
const native = { business: customerId, project: "native-project", site: "native-a" };

function setup() {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, customerId);
  for (const id of [siteId, "site-b"]) {
    sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES (?, ?, ?, 'ready')")
      .run(id, customerId, `https://${id}.example.test`);
  }
  seedCrawlseo(sqlite, customerId, [siteId, "site-b"]);
  const today = async () => renderToStaticMarkup(await renderLiveToday({
    database, customerId, site: { id: siteId, name: "Site A" } as SiteRow,
    session: { sub: "owner" } as Session, query: {},
  }));
  return { database, sqlite, today };
}

describe("exact-site Analytics reads for Today and Website turns", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal("React", React);
    mocks.scope.mockResolvedValue(native);
    mocks.board.mockResolvedValue({ items: [] });
    mocks.analytics.mockImplementation(async (_project, requestedPeriod) => ({
      projectId: native.project,
      siteId: native.site,
      requestedPeriod,
      gsc: {
        status: "available", coverage: requestedPeriod, pages: [], queries: [],
        totals: { clicks: 61, impressions: 4210, position: 6.4 },
      },
      ga4: {
        status: "available", data: { current_week: { sessions: 412 } },
        history: {
          coverage: requestedPeriod,
          daily: daysOf({ start: requestedPeriod.startDate, end: requestedPeriod.endDate })
            .map((date) => ({ date, sessions: 1 })),
        },
      },
    }));
  });

  it("requests one period for the explicit site in all three surfaces", async () => {
    const { database, today } = setup();
    const { current } = windowsForRange(28);
    expect(await today()).toContain("Pulse: 61 clicks");
    expect((await readDashboardFacts(database, customerId, siteId)).traffic)
      .toMatchObject({ state: "read", clicks: 61, sessions: 28 });
    expect(await readBriefing(database, customerId, siteId)).toContain("Traffic, last 28 days: 28 sessions");
    expect(mocks.analytics.mock.calls).toEqual(Array(3).fill([
      projectRef, { startDate: current.start, endDate: current.end }, siteRef,
    ]));
    expect(mocks.scope).toHaveBeenCalledTimes(6);
  });

  it.each([
    ["a sibling site", { siteId: "native-b" }],
    ["a different period", { requestedPeriod: { startDate: "2026-10-01", endDate: "2026-10-28" } }],
  ])("never publishes measurements for %s even if CrawlSEO replies successfully", async (_label, override) => {
    const { database, today } = setup();
    const selected = mocks.analytics.getMockImplementation()!;
    mocks.analytics.mockImplementation(async (...args) => ({ ...await selected(...args), ...override }));
    expect(await today()).toContain("No pulse");
    expect((await readDashboardFacts(database, customerId, siteId)).traffic).toEqual({ state: "unreadable" });
    const briefing = await readBriefing(database, customerId, siteId);
    expect(briefing).toContain("Traffic: the numbers could not be read");
    expect(briefing).not.toContain("last 28 days:");
  });

  it.each<[string, (read: SearchAnalytics) => void]>([
    ["only ranked GSC rows instead of totals", (read) => {
      read.gsc.totals = undefined;
      read.gsc.queries = [{ query: "fixture", clicks: 9, impressions: 88, ctr: 0.1, position: 5 }];
    }],
    ["partial GSC coverage", (read) => { read.gsc.coverage = { ...read.requestedPeriod, endDate: read.requestedPeriod.startDate }; }],
    ["partial GA4 coverage", (read) => {
      read.ga4.history!.coverage = { ...read.requestedPeriod, endDate: read.requestedPeriod.startDate, days: 1 };
    }],
    ["only weekly GA4 data", (read) => { read.ga4.history = null; }],
    ["a missing GA4 day despite reported coverage", (read) => { read.ga4.history!.daily!.pop(); }],
    ["an invalid GA4 daily value", (read) => { read.ga4.history!.daily![0]!.sessions = NaN; }],
  ])("withholds full-window totals when the response has %s", async (_label, change) => {
    const { database, today } = setup();
    const selected = mocks.analytics.getMockImplementation()!;
    mocks.analytics.mockImplementation(async (...args) => {
      const read = await selected(...args);
      change(read);
      return read;
    });
    expect(await today()).toContain("No pulse");
    expect((await readDashboardFacts(database, customerId, siteId)).traffic).toEqual({ state: "unreadable" });
    const briefing = await readBriefing(database, customerId, siteId);
    expect(briefing).toContain("Traffic: the numbers could not be read");
    expect(briefing).not.toContain("last 28 days:");
  });

  it("reports a measured zero when GSC has full coverage and GA4 has explicit zero days", async () => {
    const { database, today } = setup();
    const selected = mocks.analytics.getMockImplementation()!;
    mocks.analytics.mockImplementation(async (...args) => {
      const read: SearchAnalytics = await selected(...args);
      read.gsc.status = "missing"; // The source reports no rows, not a missing sync.
      read.gsc.connection = { status: "connected", lastSuccessfulAt: null, errorCode: null };
      read.gsc.totals = { clicks: 0, impressions: 0, position: null };
      for (const day of read.ga4.history!.daily!) day.sessions = 0;
      return read;
    });
    expect(await today()).toContain("Pulse: 0 clicks; 0 sessions");
    expect((await readDashboardFacts(database, customerId, siteId)).traffic)
      .toMatchObject({ state: "read", clicks: 0, impressions: 0, sessions: 0 });
    expect(await readBriefing(database, customerId, siteId)).toContain("0 sessions; 0 clicks from 0 impressions");
  });

  it("does not default to a project or its only registered sibling when context or mapping is missing", async () => {
    const { database, sqlite, today } = setup();
    sqlite.prepare("DELETE FROM tenant_provisioning WHERE step = ?").run(`crawlseo_site:${siteId}`);
    expect(await today()).toContain("No pulse");
    expect((await readDashboardFacts(database, customerId, siteId)).traffic).toEqual({ state: "not-connected" });
    expect((await readDashboardFacts(database, customerId)).traffic).toEqual({ state: "unreadable" });
    for (const id of [siteId, undefined]) {
      const briefing = await readBriefing(database, customerId, id);
      expect(briefing).toContain("Traffic: the numbers could not be read");
      expect(briefing).toContain("Search board: nothing is open on it.");
    }
    expect(mocks.board).toHaveBeenCalledWith(projectRef, { open: true, limit: 25 });
    expect(mocks.scope).not.toHaveBeenCalled();
    expect(mocks.analytics).not.toHaveBeenCalled();
  });

  it("rechecks scope before exposing a single-period measurement", async () => {
    const { database } = setup();
    mocks.scope.mockResolvedValueOnce(native).mockResolvedValueOnce({ ...native, site: "native-b" });
    await expect(scopedAnalytics(database, customerId, siteId, windowsForRange(28).current))
      .rejects.toMatchObject({ reason: "scope" });
    expect(mocks.analytics).toHaveBeenCalledTimes(1);
    expect(mocks.scope.mock.invocationCallOrder[0]).toBeLessThan(mocks.analytics.mock.invocationCallOrder[0]!);
    expect(mocks.scope.mock.invocationCallOrder[1]).toBeGreaterThan(mocks.analytics.mock.invocationCallOrder[0]!);
  });
});
