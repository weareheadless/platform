import { describe, expect, it, vi } from "vitest";

import { daysOf } from "@/lib/analytics-windows";
import type { OpportunityRow, SearchAnalytics } from "@/lib/crawlseo";
import { briefingText, evidenceLine, readBriefing, seoBrief, trafficBrief } from "@/lib/turn-briefing";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

vi.mock("@/lib/crawlseo", () => ({
  listOpportunities: async () => { throw new Error("unavailable"); },
}));

/**
 * What the assistant knows about the business before it answers.
 *
 * The owner asked for the whole picture, not the site alone: the search board with its measured
 * evidence, the traffic window, and what has actually been sent out. The rule that matters is that
 * every line is a record or an admission — a failed read is never a zero, and a number is never
 * filled in.
 */

function row(over: Partial<OpportunityRow>): OpportunityRow {
  return {
    id: "opp-1",
    title: "Riviera Maya real estate competes with a stronger page",
    status: "open",
    type: "content",
    pageUrl: "/riviera-maya-real-estate",
    newPage: false,
    action: null,
    successMeasure: null,
    decisionReady: true,
    evidenceClass: "measured",
    score: 78,
    ...over,
  } as OpportunityRow;
}

const measured = row({
  id: "a",
  title: "Riviera Maya — thin page",
  evidence: { query: "riviera maya real estate", impressions: 4210, clicks: 61, position: 6.4, windowDays: 28 },
});
const technical = row({
  id: "b",
  title: "Missing canonical on /blog",
  evidenceClass: "technical",
  score: 40,
  decisionReady: false,
});
const guess = row({ id: "c", title: "A hunch", evidenceClass: "hypothesis", score: null, decisionReady: false });

const window = { start: "2026-11-12", end: "2026-12-09" };
const analytics: SearchAnalytics = {
  schemaVersion: "1",
  projectId: "p",
  siteId: "s",
  requestedPeriod: { startDate: "2026-11-12", endDate: "2026-12-09" },
  ga4: {
    status: "available",
    propertyId: "g",
    observedAt: "2026-12-09T00:00:00Z",
    coverage: { startDate: "2026-11-12", endDate: "2026-12-09" },
    data: {
      current_week: { sessions: 412 } as never,
      previous_week: { sessions: 368 } as never,
      top_pages: [{ path: "/riviera-maya-real-estate", views: 910 }],
    },
    history: {
      coverage: { startDate: "2026-11-12", endDate: "2026-12-09", days: 28 },
      daily: daysOf(window).map((date) => ({ date, sessions: 15 })),
      pages: [{ path: "/riviera-maya-real-estate", views: 1010, sessions: 420 }],
    },
    connection: { status: "ok", lastSuccessfulAt: null, errorCode: null },
    latestSync: { status: "ok", observedAt: null, errorCode: null },
  },
  gsc: {
    status: "available",
    propertyId: "w",
    observedAt: null,
    coverage: { startDate: "2026-11-12", endDate: "2026-12-09" },
    totals: { clicks: 61, impressions: 4210, position: 6.4 },
    queries: [{ query: "riviera maya real estate", clicks: 61, impressions: 4210, ctr: 0.014, position: 6.4 }],
    pages: [],
  },
} as unknown as SearchAnalytics;

describe("the business briefing", () => {
  it("ranks the board by evidence, Now before Next, and names what was measured", () => {
    const brief = seoBrief([guess, technical, measured], { byStatus: { open: 12, done: 3 } });
    expect(brief.rows.map((entry) => entry.title)).toEqual(["Riviera Maya — thin page", "Missing canonical on /blog", "A hunch"]);
    expect(brief.rows[0]?.evidence).toBe('61 clicks from 4,210 impressions at position 6.4 for "riviera maya real estate" over 28 days');
    expect(brief.rows[1]?.evidence).toContain("technical finding");
    expect(brief.rows[2]?.evidence).toContain("nothing measured in search");
    expect(brief.now).toBe(1);
    expect(brief.open).toBe(15);
  });

  it("uses daily sessions and window rankings, not the weekly snapshot", () => {
    const brief = trafficBrief(analytics, window)!;
    expect(brief.sessions).toBe(420);
    expect(brief.clicks).toBe(61);
    expect(brief.topPage).toEqual({ path: "/riviera-maya-real-estate", views: 1010 });
    expect(brief.topQuery).toEqual({ query: "riviera maya real estate", clicks: 61 });
    expect(brief.windowDays).toBe(28);
  });

  it("excludes days and page rankings from a wider GA4 snapshot", () => {
    const history = analytics.ga4.history!;
    const wider = { ...history, coverage: { ...history.coverage, startDate: "2026-11-11", days: 29 },
      daily: [{ ...history.daily![0]!, date: "2026-11-11", sessions: 999 }, ...history.daily!] };
    expect(trafficBrief({ ...analytics, ga4: { ...analytics.ga4, history: wider } }, window))
      .toMatchObject({ sessions: 420, topPage: null });
  });

  it("says a number it did not read, instead of a zero", () => {
    const brief = trafficBrief({ ...analytics, ga4: { ...analytics.ga4, status: "missing" } }, window);
    expect(brief).toBeNull();
    const text = briefingText({ seo: null, traffic: null, social: null, missing: ["seo", "traffic"] });
    expect(text).toContain("could not be read just now");
    expect(text).not.toMatch(/\b0 sessions\b/);
    expect(text).toContain("never estimate");
  });

  it("writes the block the turn reads", () => {
    const text = briefingText({
      seo: seoBrief([technical, measured], { byStatus: { open: 15 } }),
      traffic: trafficBrief(analytics, window),
      social: [{ subject: "New listing in Aldea Zama", kind: "social", at: new Date().toISOString() }],
      missing: [],
    });
    expect(text).toContain("THE REST OF THE BUSINESS AS THIS TURN STARTS");
    expect(text).toContain("1) Now — Riviera Maya — thin page");
    expect(text).toContain("Traffic, last 28 days: 420 sessions");
    expect(text).not.toContain("week before");
    expect(text).toContain("busiest page /riviera-maya-real-estate (1,010 views)");
    expect(text).toContain('a social post — "New listing in Aldea Zama" just now');
    expect(text).toContain("do not invent a figure");
  });

  it("says a read it could not make, and an account with nothing connected", async () => {
    /* A mapped project with an unreadable board must not be shown as zero. */
    const { database, sqlite } = testDatabase();
    seedTenant(sqlite, "tenant-a");
    const unreadable = await readBriefing(database, "tenant-a");
    expect(unreadable).toContain("could not be read just now");
    expect(unreadable).toContain("nothing has been delivered yet");

    sqlite.prepare("DELETE FROM tenant_provisioning WHERE customer_id = 'tenant-a' AND step LIKE 'crawlseo%'").run();
    const none = await readBriefing(database, "tenant-a");
    expect(none).toContain("no search project is connected");
  });

  it("never invents a measurement for a finding nothing measured", () => {
    expect(evidenceLine(row({ evidenceClass: null }))).toBe("no evidence recorded");
    expect(evidenceLine(row({ evidenceClass: "estimated" }))).toContain("not measured");
  });
});
