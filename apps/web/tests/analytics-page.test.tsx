import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  bindings: vi.fn(),
  analytics: vi.fn(),
  first: vi.fn(),
}));

vi.mock("@/lib/crawlseo-refs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/crawlseo-refs")>();
  const { stepsFromBindings } = await import("./fixtures/crawlseo-refs-mock");
  return {
    ...actual,
    readCrawlseoRefs: async (database: unknown, customerId: string) =>
      actual.crawlseoRefsFrom(customerId, stepsFromBindings(await mocks.bindings(database as never, customerId))),
  };
});
vi.mock("@/lib/auth", () => ({ requireAccess: mocks.access }));
vi.mock("@/lib/db", () => ({ db: vi.fn(async () => ({ prepare: () => ({ bind: () => ({ first: mocks.first }) }) })) }));
vi.mock("@/lib/views", () => ({ readBindings: mocks.bindings }));
vi.mock("@/lib/crawlseo", () => ({
  readAnalytics: mocks.analytics,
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
    requestedPeriod: { startDate: "2026-11-01", endDate: "2026-11-28" },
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

async function html(customerId = "test-account", days?: string) {
  return renderToStaticMarkup(await AnalyticsPage({
    params: Promise.resolve({ customerId }), searchParams: Promise.resolve({ days }),
  }));
}

describe("analytics measurement view", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("React", React);
    mocks.first.mockResolvedValue({ domain: "https://example.test" });
    mocks.bindings.mockResolvedValue([{ system: "crawlseo_project", value: "test-project" }]);
    mocks.analytics.mockResolvedValue(fixture());
  });

  it("authorizes the account before reading its mapped project", async () => {
    await html("test-account", "7");
    expect(mocks.access).toHaveBeenCalledWith("test-account");
    expect(mocks.analytics).toHaveBeenCalledTimes(2);
    expect(mocks.analytics.mock.calls[0]![0]).toBe("platform:test-account");
  });

  it("never substitutes a project when no mapping exists", async () => {
    mocks.bindings.mockResolvedValue([]);
    expect(await html()).toContain("Search data is not connected");
    expect(mocks.analytics).not.toHaveBeenCalled();
  });

  it("does not mix tenants on the all-customer screen", async () => {
    expect(await html("all")).toContain("Choose a customer");
    expect(mocks.bindings).not.toHaveBeenCalled();
    expect(mocks.analytics).not.toHaveBeenCalled();
  });

  it("reports a failed read instead of drawing zero traffic", async () => {
    mocks.analytics.mockRejectedValue(new Error("unavailable"));
    const result = await html();
    expect(result).toContain("Measurements could not be read");
    expect(result).toContain("Nothing has been replaced with a zero or an estimate");
  });

  it("names a refusal as a connection that is not there, and never as a reload", async () => {
    const { CrawlSeoHttpError } = await import("@/lib/crawlseo");
    mocks.analytics.mockRejectedValue(new CrawlSeoHttpError(409, "/api/internal/platform/projects/p/analytics"));
    const result = await html();
    expect(result).toContain("not connected for this site yet");
    expect(result).toContain("Nothing has been replaced with a zero or an estimate");
    expect(result).not.toContain("Reload to try again");
    expect(result).not.toContain("did not answer");
  });

  it("renders search totals, query and page rows, and the measured window", async () => {
    const result = await html("test-account", "28");
    expect(result).toContain("10");
    expect(result).toContain("100");
    expect(result).toContain("ghent houseplants");
    expect(result).toContain("/plants");
    expect(result).toContain("Search coverage");
    expect(result).toContain("analytics?days=7");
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
      expect(result).toContain("compared with 21 Nov – 27 Nov");

      // An older read with ranked rows only draws no daily line rather than a partial one.
      mocks.analytics.mockReset();
      mocks.analytics.mockResolvedValue(fixture());
      result = await html("test-account", "7");
      expect(result).toContain("no daily line is drawn");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps an unconnected source empty and says why", async () => {
    const base = fixture();
    mocks.analytics.mockResolvedValue({
      ...base,
      gsc: { ...base.gsc, status: "missing", queries: [], pages: [], connection: { status: "unconnected", lastSuccessfulAt: null, errorCode: null } },
      ga4: { ...base.ga4, status: "missing", history: null, connection: { status: "unconnected", lastSuccessfulAt: null, errorCode: null } },
    });
    const result = await html();
    expect(result).toContain("Search Console is not connected");
    expect(result).toContain("Google Analytics is not connected");
    expect(result).toContain("No measured days in this window yet");
  });
});
