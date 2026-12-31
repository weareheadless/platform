import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  provisioning: vi.fn(),
  sites: vi.fn(),
  ownedReadySite: vi.fn(),
  analytics: vi.fn(),
  scope: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ requireAccess: mocks.access }));
vi.mock("@/lib/db", () => ({ db: async () => ({
  prepare: (sql: string) => ({
    bind: (...args: string[]) => {
      if (sql.includes("FROM tenant_provisioning")) return { all: () => mocks.provisioning(...args) };
      if (sql.includes("WHERE id = ? AND customer_id = ? AND status = 'ready'")) return { first: () => mocks.ownedReadySite(...args) };
      if (sql.includes("WHERE customer_id = ? AND status = 'ready'")) return { all: () => mocks.sites(...args) };
      throw new Error(`Unexpected query: ${sql}`);
    },
  }),
}) }));
vi.mock("@/lib/crawlseo", () => ({
  crawlseoGet: mocks.scope,
  readAnalytics: async (projectId: string, period: { startDate: string; endDate: string }, siteRef: string) =>
    ({ requestedPeriod: period, ...await mocks.analytics(projectId, period, siteRef) }),
  // The page tells a refusal (a state of the connection) from an outage; the test needs the
  // same class the page imports, so the mock carries it rather than the module.
  CrawlSeoHttpError: class CrawlSeoHttpError extends Error {
    status: number;
    path: string;
    constructor(status: number, path: string) {
      super(`CrawlSEO ${path} returned ${status}`);
      this.status = status;
      this.path = path;
    }
    get refused() {
      return this.status >= 400 && this.status < 500 && this.status !== 429;
    }
  },
}));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => React.createElement("a", props, children),
}));

import AnalyticsPage from "../src/app/c/[customerId]/analytics/page";

function fixture(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: "1.0",
    projectId: "test-project",
    siteId: "site-1",
    ga4: {
      status: "available",
      propertyId: "properties/123",
      observedAt: "2026-12-05T08:00:00.000Z",
      coverage: { startDate: "2026-11-28", endDate: "2026-12-04" },
      data: { current_week: { sessions: 49, activeUsers: 42, screenPageViews: 59 } },
      history: {
        coverage: { startDate: "2026-09-06", endDate: "2026-12-04", days: 90 },
        daily: [
          { date: "2026-11-27", sessions: 3, activeUsers: 3, screenPageViews: 5, eventCount: 6 },
          { date: "2026-11-28", sessions: 4, activeUsers: 4, screenPageViews: 6, eventCount: 7 },
        ],
        pages: [{ path: "/", views: 40, sessions: 30 }],
        channels: [{ channel: "Direct", sessions: 398, users: 330, engagementRate: 0.3 }],
        devices: [{ device: "desktop", sessions: 20, users: 18 }],
        countries: [{ country: "Belgium", sessions: 12, users: 10 }],
        events: [{ event: "page_view", count: 60 }],
      },
      connection: { status: "connected", lastSuccessfulAt: null, errorCode: null },
      latestSync: { status: "completed", observedAt: "2026-12-05T08:00:00.000Z", errorCode: null },
    },
    gsc: {
      status: "available",
      propertyId: "sc-domain:example.test",
      observedAt: "2026-12-05T08:00:00.000Z",
      coverage: { startDate: "2026-11-10", endDate: "2026-12-08" },
      queries: [
        { query: "ghent houseplants", date: "2026-11-27", clicks: 4, impressions: 40, ctr: 0.1, position: 3.2, device: "DESKTOP", country: "bel" },
      ],
      pages: [
        { url: "https://example.test/plants", date: "2026-11-27", clicks: 4, impressions: 40, ctr: 0.1, position: 3.2 },
        { url: "https://example.test/plants", date: "2026-11-28", clicks: 6, impressions: 60, ctr: 0.1, position: 3.4 },
      ],
      rowCount: { queries: 1, pages: 2 },
      truncation: { queries: 0, pages: 0 },
      connection: { status: "connected", lastSuccessfulAt: null, errorCode: null },
      latestSync: { status: "completed", observedAt: "2026-12-05T08:00:00.000Z", errorCode: null },
    },
    ...overrides,
  };
}

async function html(customerId = "test-account", days?: string, siteId?: string | string[]) {
  return renderToStaticMarkup(await AnalyticsPage({
    params: Promise.resolve({ customerId }), searchParams: Promise.resolve({ days, siteId }),
  }));
}

describe("analytics measurement view", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal("React", React);
    mocks.sites.mockResolvedValue({ results: [{ id: "dashboard-site", domain: "example.test", url: "https://example.test" }] });
    mocks.ownedReadySite.mockResolvedValue({ id: "dashboard-site" });
    mocks.provisioning.mockResolvedValue({ results: [
      { step: "crawlseo_project", state: "done" },
      { step: "crawlseo_site:dashboard-site", state: "done" },
    ] });
    mocks.scope.mockResolvedValue({ business: "test-account", project: "test-project", site: "site-1" });
    mocks.analytics.mockResolvedValue(fixture());
  });

  it("authorizes the account before reading its mapped project", async () => {
    await html("test-account", "7");
    expect(mocks.access).toHaveBeenCalledWith("test-account");
    expect(mocks.access.mock.invocationCallOrder[0]).toBeLessThan(mocks.sites.mock.invocationCallOrder[0]!);
    expect(mocks.ownedReadySite.mock.calls).toEqual([["dashboard-site", "test-account"], ["dashboard-site", "test-account"]]);
    expect(mocks.scope.mock.calls).toEqual(Array(2).fill([
      "/api/internal/platform/projects/platform%3Atest-account/strategy/scope?siteId=platform%3Atest-account%3Adashboard-site",
    ]));
    expect(mocks.analytics).toHaveBeenCalledTimes(2);
    expect(mocks.scope.mock.invocationCallOrder[0]).toBeLessThan(mocks.analytics.mock.invocationCallOrder[0]!);
    expect(mocks.scope.mock.invocationCallOrder[1]).toBeGreaterThan(mocks.analytics.mock.invocationCallOrder[1]!);
    expect(mocks.analytics.mock.calls.map(([project]) => project)).toEqual(["platform:test-account", "platform:test-account"]);
  });

  it("never substitutes a project when no mapping exists", async () => {
    mocks.provisioning.mockResolvedValue({ results: [{ step: "crawlseo_project", state: "done" }] });
    const result = await html();
    expect(result).toContain("Search data is not connected");
    expect(result).toContain('href="/c/test-account/site/dashboard-site/settings"');
    expect(result).toContain('/analytics?days=7&amp;siteId=dashboard-site');
    expect(mocks.scope).not.toHaveBeenCalled();
    expect(mocks.analytics).not.toHaveBeenCalled();
  });

  it("does not mix tenants on the all-customer screen", async () => {
    expect(await html("all")).toContain("Choose a customer");
    expect(mocks.sites).not.toHaveBeenCalled();
    expect(mocks.analytics).not.toHaveBeenCalled();
  });

  it("rejects ambiguous, repeated, blank, and foreign website selections before consulting CrawlSEO", async () => {
    mocks.sites.mockResolvedValue({ results: [
      { id: "dashboard-site", domain: "example.test" }, { id: "sibling-site", domain: "sibling.test" },
    ] });
    for (const siteId of [undefined, ["dashboard-site", "dashboard-site"], "", "foreign-site"]) {
      expect(await html("test-account", "28", siteId)).toContain("Choose a website");
    }
    expect(mocks.scope).not.toHaveBeenCalled();
    expect(mocks.analytics).not.toHaveBeenCalled();
    mocks.ownedReadySite.mockResolvedValue({ id: "sibling-site" });
    mocks.provisioning.mockResolvedValue({ results: [
      { step: "crawlseo_project", state: "done" },
      { step: "crawlseo_site:dashboard-site", state: "done" },
      { step: "crawlseo_site:sibling-site", state: "done" },
    ] });
    mocks.scope.mockResolvedValue({ business: "test-account", project: "test-project", site: "native-sibling" });
    mocks.analytics.mockResolvedValue(fixture({ siteId: "native-sibling" }));
    const result = await html("test-account", "28", "sibling-site");
    expect(mocks.ownedReadySite).toHaveBeenCalledWith("sibling-site", "test-account");
    expect(mocks.scope).toHaveBeenCalledWith(
      "/api/internal/platform/projects/platform%3Atest-account/strategy/scope?siteId=platform%3Atest-account%3Asibling-site",
    );
    expect(result).toContain("sibling.test");
    expect(mocks.analytics.mock.calls.map(call => call[2])).toEqual(Array(2).fill("platform:test-account:sibling-site"));
    expect(result).not.toContain("example.test");
    expect(result).toContain('/analytics?days=7&amp;siteId=sibling-site');
    expect(result).toContain("ghent houseplants");
  });

  it("does not fetch analytics if the scope resolver names a foreign business", async () => {
    mocks.scope.mockResolvedValue({ business: "foreign", project: "test-project", site: "site-1" });
    expect(await html()).toContain("could be verified");
    expect(mocks.analytics).not.toHaveBeenCalled();
  });

  it.each([
    ["selected site's scope", true, { siteId: "oldest-sibling" }],
    ["comparison project's scope", false, { projectId: "foreign-project" }],
    ["selected dates", true, { requestedPeriod: { startDate: "2026-11-02", endDate: "2026-11-28" } }],
    ["comparison dates", false, { requestedPeriod: { startDate: "2026-10-01", endDate: "2026-10-28" } }],
  ])("withholds measurements when the API returns the wrong %s", async (_label, selected, overrides) => {
    mocks.analytics.mockResolvedValueOnce(selected ? fixture(overrides) : fixture())
      .mockResolvedValueOnce(selected ? fixture() : fixture(overrides));
    const result = await html();
    expect(result).toContain("Measurements could not be read");
    expect(result).not.toContain("ghent houseplants");
  });

  it("rechecks native and local mappings before displaying either read", async () => {
    mocks.scope.mockResolvedValueOnce({ business: "test-account", project: "test-project", site: "site-1" })
      .mockResolvedValueOnce({ business: "test-account", project: "test-project", site: "site-2" });
    let result = await html();
    expect(result).toContain("Measurements could not be read");
    expect(result).not.toContain("ghent houseplants");

    mocks.provisioning.mockResolvedValueOnce({ results: [
      { step: "crawlseo_project", state: "done" }, { step: "crawlseo_site:dashboard-site", state: "done" },
    ] }).mockResolvedValueOnce({ results: [] });
    result = await html();
    expect(result).toContain("Measurements could not be read");
    expect(result).not.toContain("ghent houseplants");
  });

  it("reports a failed read instead of drawing zero traffic", async () => {
    mocks.analytics.mockRejectedValue(new Error("unavailable"));
    const result = await html();
    expect(result).toContain("Measurements could not be read");
    expect(result).toContain("Nothing has been replaced with a zero or an estimate");
  });

  it("names a refusal as unverifiable rather than a verified disconnection or a reload", async () => {
    const { CrawlSeoHttpError } = await import("@/lib/crawlseo");
    mocks.analytics.mockRejectedValue(new CrawlSeoHttpError(409, "/api/internal/platform/projects/p/analytics"));
    const result = await html();
    expect(result).toContain("could be verified for this website and reporting window");
    expect(result).not.toContain("not connected for this site yet");
    expect(result).toContain("Nothing has been replaced with a zero or an estimate");
    expect(result).not.toContain("Reload to try again");
    expect(result).not.toContain("did not answer");
  });

  it("keeps rankings and selected-site links visible without inventing missing search totals", async () => {
    const result = await html("test-account", "28");
    for (const label of ["Clicks", "Impressions", "CTR", "Average position"]) {
      expect(result).toContain(`${label}</span><b>—</b>`);
    }
    expect(result).toContain("<td>10</td><td>100</td>");
    expect(result).toContain("Search window totals are not available.");
    expect(result).toContain("ghent houseplants");
    expect(result).toContain("/plants");
    expect(result).toContain("Search coverage");
    expect(result).toContain('href="/c/test-account/analytics?days=7&amp;siteId=dashboard-site"');
    expect(result).toContain('href="/c/test-account/site/dashboard-site/leads"');
    expect(result).toContain('href="/c/test-account/site/dashboard-site/edit"');
    expect(result).toContain('href="/c/test-account/site/dashboard-site/settings"');
    expect(result).toContain('href="/c/test-account/marketing?siteId=dashboard-site&amp;view=opportunities"');
    expect(result).toContain('href="/c/test-account/marketing?siteId=dashboard-site&amp;view=investigations&amp;role=market"');
  });

  it("shows the window's own total, not the sum of the bounded ranking", async () => {
    // The bug this pins: Susi MacDonald's 28 days held 216 clicks over 3,084 page rows, the read
    // took the newest 500 rows, and the page showed their 32 clicks as the month's total.
    const base = fixture();
    mocks.analytics.mockReset();
    mocks.analytics.mockResolvedValue({
      ...base,
      gsc: {
        ...base.gsc,
        totals: { clicks: 216, impressions: 15937, position: 12.4 },
        daily: [{ date: "2026-11-27", clicks: 5, impressions: 600 }],
        terms: { queries: { shown: 1, total: 1093 }, pages: { shown: 2, total: 397 } },
        devices: [{ device: "MOBILE", clicks: 12, impressions: 900 }],
        countries: [{ country: "usa", clicks: 9, impressions: 700 }],
      },
    });
    const result = await html("test-account", "28");
    expect(result).toContain("216");
    expect(result).toContain("15,937");
    expect(result).toContain("top 1 of 1,093");
    expect(result).toContain("top 2 of 397");
    // The ranked rows themselves still add up to 10; the total above is not their sum.
    expect(result).toContain("ghent houseplants");
  });

  it("computes a change only when both windows are fully recorded and carry the source's totals", async () => {
    // 7 days ending 8 Dec against 25 Nov – 1 Dec; Search coverage 10 Nov – 8 Dec holds both.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-09T12:00:00Z"));
    try {
      const now = fixture();
      const before = fixture();
      now.gsc = { ...now.gsc, totals: { clicks: 10, impressions: 100, position: 3 } } as typeof now.gsc;
      before.gsc = { ...before.gsc, totals: { clicks: 2, impressions: 20, position: 4 } } as typeof before.gsc;
      mocks.analytics.mockReset();
      mocks.analytics.mockResolvedValueOnce(now).mockResolvedValueOnce(before);
      const result = await html("test-account", "7");
      expect(mocks.analytics.mock.calls[0]![1]).toEqual({ startDate: "2026-12-02", endDate: "2026-12-08" });
      expect(mocks.analytics.mock.calls[1]![1]).toEqual({ startDate: "2026-11-25", endDate: "2026-12-01" });
      expect(result).toContain('aria-label="up 400.0 per cent against 25 Nov – 1 Dec"');
      expect(result).toContain("400.0%");
      expect(result).toContain("Selected · 2 Dec – 8 Dec");
      expect(result).toContain("Compared with · 25 Nov – 1 Dec");
    } finally {
      vi.useRealTimers();
    }
  });

  it("makes no change claim from ranked rows, a partly recorded window or an unread comparison", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-09T12:00:00Z"));
    try {
      // Ranked rows only: the old 400% from summing the top of each window is not a fact.
      const previous = fixture();
      previous.gsc.pages = [{ url: "https://example.test/plants", date: "2026-11-27", clicks: 2, impressions: 20, ctr: 0.1, position: 4 }];
      mocks.analytics.mockReset();
      mocks.analytics.mockResolvedValueOnce(fixture()).mockResolvedValueOnce(previous);
      let result = await html("test-account", "7");
      expect(result).not.toContain("per cent against 25 Nov – 1 Dec");
      expect(result).toContain("Only ranked rows were read");

      // 28 days from 11 Nov: Search coverage begins 10 Nov, so the comparison window holds 1 recorded day.
      const now = fixture();
      now.gsc = { ...now.gsc, totals: { clicks: 10, impressions: 100, position: 3 } } as typeof now.gsc;
      mocks.analytics.mockReset();
      mocks.analytics.mockResolvedValueOnce(now).mockResolvedValueOnce({ ...now });
      result = await html("test-account", "28");
      expect(result).not.toContain("per cent against 14 Oct – 10 Nov");
      expect(result).toContain("Comparison period has 1 of 28 days recorded. No comparison made.");

      // An unread comparison is never a zero baseline.
      mocks.analytics.mockReset();
      mocks.analytics.mockResolvedValueOnce(now).mockRejectedValueOnce(new Error("down"));
      result = await html("test-account", "7");
      expect(result).not.toContain("per cent against 25 Nov – 1 Dec");
      expect(result).toContain("The comparison period could not be read");
      expect(result).toContain("Not read");
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves days the source has not recorded as gaps and says how many are recorded", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-12T12:00:00Z"));
    try {
      // 7 days ending 11 Dec; Search coverage ends 8 Dec, so 3 days are not recorded.
      const now = fixture();
      now.gsc = { ...now.gsc, totals: { clicks: 1, impressions: 9, position: 5 }, daily: [{ date: "2026-12-05", clicks: 1, impressions: 9 }] } as typeof now.gsc;
      mocks.analytics.mockReset();
      mocks.analytics.mockResolvedValue(now);
      let result = await html("test-account", "7");
      expect(result).toContain("Search Console</b> 4 of 7 days recorded");
      expect(result).toContain("Only 4 of 7 days recorded. No comparison made.");
      expect(result).toContain("Shaded days were not recorded (3)");
      expect(result).not.toContain("no daily line is drawn");
      // Analytics history ends 4 Dec: its window ends there and is compared with the 7 days before.
      expect(result).toContain("Analytics reads 28 Nov – 4 Dec");
      expect(result).toContain("the comparison window is 21 Nov – 27 Nov");

      // An older read with ranked rows only draws no daily line rather than a partial one.
      mocks.analytics.mockReset();
      mocks.analytics.mockResolvedValue(fixture());
      result = await html("test-account", "7");
      expect(result).toContain("no daily line is drawn");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not use either Search Console read's coverage to certify the other", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-09T12:00:00Z"));
    try {
      const base = fixture();
      const daily = [{ date: "2026-12-02", clicks: 10, impressions: 100 }];
      const gsc = { ...base.gsc, totals: { clicks: 10, impressions: 100, position: 3 }, daily };
      mocks.analytics
        .mockResolvedValueOnce({ ...base, gsc: { ...gsc, coverage: { startDate: "2026-11-25", endDate: "2026-12-07" } } })
        .mockResolvedValueOnce({ ...base, gsc: { ...gsc, coverage: { startDate: "2026-11-26", endDate: "2026-12-08" } } });
      const result = await html("test-account", "7");
      expect(result).toContain("Search Console</b> 6 of 7 days recorded");
      expect(result).toContain("Search Console 6 of 7 days recorded");
      expect(result).toContain("Clicks: 10 clicks over 7 days, 1 days not recorded.");
      expect(result).not.toContain("per cent against 25 Nov – 1 Dec");
    } finally {
      vi.useRealTimers();
    }
  });

  it("counts only covered GA4 daily values, keeping a real zero and leaving missing metrics and dates as gaps", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-09T12:00:00Z"));
    try {
      const base = fixture();
      const history = base.ga4.history;
      mocks.analytics.mockResolvedValueOnce({
        ...base,
        ga4: { ...base.ga4, history: {
          ...history,
          coverage: { startDate: "2026-11-29", endDate: "2026-12-04", days: 6 },
          daily: [
            { date: "2026-11-28", sessions: 90, activeUsers: 90, screenPageViews: 90, eventCount: 90 },
            { date: "2026-11-29", sessions: 0, activeUsers: 0, screenPageViews: 0, eventCount: 0 },
            { date: "2026-11-30", activeUsers: 3, screenPageViews: 4, eventCount: 5 },
          ],
        } },
      }).mockResolvedValueOnce({
        ...base,
        ga4: { ...base.ga4, history: { ...history, daily: [
          ...history.daily,
          { date: "2026-12-01", sessions: 88, activeUsers: 88, screenPageViews: 88, eventCount: 88 },
        ] } },
      });
      const result = await html("test-account", "7");
      expect(result).toContain('Sessions</span><b>0</b><span class="ws-delta" data-tone="muted">Only 1 of 7 days recorded');
      expect(result).toContain('Active user-days</span><b>3</b><span class="ws-delta" data-tone="muted">Only 2 of 7 days recorded');
      expect(result).toContain("Sessions: 0 sessions over 7 days, 6 days not recorded.");
      expect(result).toContain("Google Analytics 21 Nov – 27 Nov · 1 of 7 days recorded");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not pass off a measured week as daily values for an empty GA4 series", async () => {
    const base = fixture();
    mocks.analytics.mockResolvedValue({
      ...base, ga4: { ...base.ga4, history: { ...base.ga4.history, daily: [] } },
    });
    let result = await html("test-account", "7");
    expect(result).toContain("Sessions</span><b>—</b>");
    expect(result).toContain("Sessions: no recorded days over 7 days");

    mocks.analytics.mockResolvedValue({ ...base, ga4: { ...base.ga4, history: null } });
    result = await html("test-account", "7");
    expect(result).toContain("Sessions</span><b>49</b>");
    expect(result).toContain("On-site · latest week");
    expect(result).toContain("Only the latest measured week was read, not this window.");
  });

  it("compares shifted GA4 windows only when their respective histories actually cover each value", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-09T12:00:00Z"));
    try {
      const base = fixture();
      const week = (dates: string[], sessions: number) => dates.map((date) =>
        ({ date: `2026-${date}`, sessions, activeUsers: sessions, screenPageViews: sessions, eventCount: sessions }));
      const priorDays = week(["11-21", "11-22", "11-23", "11-24", "11-25", "11-26", "11-27"], 1);
      const selectedDays = week(["11-28", "11-29", "11-30", "12-01", "12-02", "12-03", "12-04"], 2);
      const withDaily = (daily: typeof priorDays, startDate = "2026-09-06") => ({
        ...base, ga4: { ...base.ga4, history: {
          ...base.ga4.history, daily, coverage: { ...base.ga4.history.coverage, startDate },
        } },
      });
      const now = withDaily([...priorDays, ...selectedDays]);
      mocks.analytics.mockResolvedValueOnce(now).mockResolvedValueOnce(withDaily(priorDays.slice(1)));
      let result = await html("test-account", "7");
      expect(result).toMatch(/Sessions<\/span><b>14<\/b>.*?Comparison period has 6 of 7 days recorded/);
      expect(result).not.toContain("per cent against 21 Nov – 27 Nov");

      mocks.analytics.mockResolvedValueOnce(now).mockResolvedValueOnce(withDaily(priorDays, "2026-11-22"));
      result = await html("test-account", "7");
      expect(result).toContain("Google Analytics 21 Nov – 27 Nov · 6 of 7 days recorded");
      expect(result).not.toContain("per cent against 21 Nov – 27 Nov");

      mocks.analytics.mockResolvedValueOnce(now).mockResolvedValueOnce(withDaily(priorDays));
      result = await html("test-account", "7");
      expect(result).toMatch(/Sessions<\/span><b>14<\/b>.*?aria-label="up 100.0 per cent against 21 Nov – 27 Nov"/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps an unconnected source empty and says why", async () => {
    const base = fixture();
    mocks.analytics.mockResolvedValue({
      ...base,
      gsc: { ...base.gsc, status: "missing", totals: { clicks: 0, impressions: 0, position: null }, daily: [],
        queries: [], pages: [], connection: { status: "unconnected", lastSuccessfulAt: null, errorCode: null } },
      ga4: { ...base.ga4, status: "missing", history: null, connection: { status: "unconnected", lastSuccessfulAt: null, errorCode: null } },
    });
    const result = await html("test-account", "7");
    expect(result).toContain("Search Console is not connected");
    expect(result).toContain("Google Analytics is not connected");
    expect(result).toContain("No measured days in this window yet");
    expect(result).toMatch(/Clicks<\/span><b>—<\/b>/);
    expect(result).toMatch(/Sessions<\/span><b>—<\/b>/);
    expect(result).not.toContain("0 queries");
  });

  it("shows a measured zero when an empty Search Console window has verified coverage", async () => {
    const base = fixture();
    mocks.analytics.mockResolvedValue({
      ...base,
      gsc: { ...base.gsc, status: "missing", totals: { clicks: 0, impressions: 0, position: null }, daily: [],
        queries: [], pages: [], coverage: { startDate: "2020-01-01", endDate: "2099-01-01" } },
    });
    const result = await html("test-account", "7");
    expect(result).toMatch(/Clicks<\/span><b>0<\/b>/);
    expect(result).toContain("Search Console</b> 7 of 7 days recorded");
  });
});
