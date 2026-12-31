import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const mocks = vi.hoisted(() => ({
  access: vi.fn(), bindings: vi.fn(), list: vi.fn(), brief: vi.fn(),
  action: vi.fn(), site: vi.fn(), counts: vi.fn(), items: vi.fn(), analytics: vi.fn(),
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
vi.mock("@/lib/db", () => ({
  db: vi.fn(async () => ({
    prepare: (sql: string) => ({ bind: () => ({ first: async () => ({ name: "Sample Studio", domain: "sample.example" }),
      all: async () => ({ results: sql.includes("FROM sites") ? [{ id: "sample-site", domain: "sample.example" }] : [] }) }) }),
  })),
}));
vi.mock("@/lib/views", () => ({ readBindings: mocks.bindings }));
vi.mock("@/lib/scoped-analytics", () => ({
  scopedAnalytics: async () => [await mocks.analytics(), null],
  ScopedAnalyticsError: class extends Error {},
}));
vi.mock("@/lib/crawlseo", () => ({
  readPlanBoard: async () => ({ board: null }), CrawlSeoHttpError: class extends Error {},
  listOpportunities: mocks.list, readBrief: mocks.brief, readAnalytics: mocks.analytics,
  platformOf: () => "Hosted website", CrawlSeoNotConfigured: class extends Error {},
}));
vi.mock("@/lib/autopilot-log", () => ({ readAction: mocks.action }));
vi.mock("@/lib/sites", () => ({
  readSiteForPage: mocks.site,
  listSitesForSwitcher: async () => [{ id: "sample-site", domain: "sample.example", status: "ready" }],
}));
vi.mock("@/lib/content", async (load) => {
  const actual = await load<typeof import("../src/lib/content")>();
  return { ...actual, countItems: mocks.counts, readItems: mocks.items };
});
vi.mock("@/components/action-button", () => ({
  ActionButton: ({ label }: { label: string }) => <button className="btn btn-small" type="button">{label}</button>,
}));
vi.mock("../src/app/c/[customerId]/opportunities/[opportunityId]/copy-prompt", () => ({
  CopyPrompt: () => <button type="button">Copy instructions</button>,
}));
vi.mock("../src/app/c/[customerId]/opportunities/implement-action", () => ({ implementIdeaAction: vi.fn() }));
vi.mock("@platform/prompt", () => ({ renderAgentPrompt: () => "Manual implementation notes for the developer." }));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => React.createElement("a", props, children),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  notFound: () => {
    throw new Error("not found");
  },
}));

import SeoPage from "../src/app/c/[customerId]/seo/page";
import OpportunityPage from "../src/app/c/[customerId]/opportunities/[opportunityId]/page";
import AnalyticsPage from "../src/app/c/[customerId]/analytics/page";
import ContentPage from "../src/app/c/[customerId]/content/page";
import { ItemCard } from "../src/components/item-card";
import type { Item } from "../src/lib/content";

const rec = {
  id: "sample-finding", title: "Clarify the service page for local searches",
  summary: "Searchers are finding this page, but its offer is not clear in the result.",
  status: "detected", type: "content", pageUrl: "https://sample.example/services",
  newPage: false, action: "Rewrite the opening to name the service and service area.",
  successMeasure: "The page title and opening describe the actual service.", decisionReady: true,
  evidenceClass: "measured", score: 76, queries: ["local service sample"],
};
const sampleBrief = {
  ...rec, rationale: "The supplied search rows show relevant local demand.",
  pageQueries: [
    { query: "local service sample", impressions: 128, clicks: 7, position: 8.4 },
    { query: "sample service near me", impressions: 61, clicks: 0, position: null },
  ],
  pageQueryCount: 5, pageQueryWindowDays: 28, pageQueriesSupplied: 2,
  queries: ["local service sample"], executions: [],
};
const post: Item = {
  id: "sample-post", customerId: "sample-account", customerName: "Sample Studio",
  laneId: "social", kind: "social_post", state: "needs_you", title: "A quieter morning routine",
  body: "A small sample caption about taking a little more time in the morning. This is fixture copy, not a live post. We made room to pause, enjoy the quiet and start the day with a little intention. The original caption remains complete in this sample fixture so the Read all disclosure can be inspected without changing how real posts are stored or published.",
  mediaUrl: null, mediaKind: null, linkUrl: "https://sample.example/services", linkStatus: 404,
  linkLocation: null, actionUrl: null, reason: "Needs a final review before it can be scheduled.",
  channel: "Instagram", locale: "en", happenedAt: "2026-12-07T10:00:00Z", notes: [],
};
const mediaPost: Item = {
  ...post, id: "sample-media-post", state: "published", title: "The studio, in natural light",
  mediaUrl: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 800 500'%3E%3Crect width='800' height='500' fill='%23b7a991'/%3E%3Cpath d='M0 390 240 170l130 130 100-95 330 295H0Z' fill='%234b635a'/%3E%3Ccircle cx='610' cy='120' r='55' fill='%23f1e3bd'/%3E%3C/svg%3E", channel: "Instagram",
  body: "A sample published caption paired with real-media layout treatment. The media URL is illustrative.",
  reason: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  mocks.bindings.mockResolvedValue([{ system: "crawlseo_project", value: "sample-project" }]);
  mocks.list.mockResolvedValue({ items: [rec], total: 1, nextCursor: null });
  mocks.brief.mockResolvedValue(sampleBrief);
  mocks.action.mockResolvedValue({
    created_at: "2026-12-07T10:00:00.000Z", verdict: "held", reason: "The service area needs confirmation.",
    question: "Which nearby towns should this include?", status: "held", verification: null,
  });
  mocks.site.mockResolvedValue({ id: "sample-site", status: "ready", domain: "sample.example" });
  mocks.counts.mockResolvedValue({ needs_you: 1, published: 1, ready: 0 });
  mocks.items.mockResolvedValue([post, mediaPost]);
  mocks.analytics.mockResolvedValue({
    requestedPeriod: { startDate: "2026-11-01", endDate: "2026-11-28" },
    ga4: {
      status: "available", propertyId: "properties/123", observedAt: "2026-12-05T08:00:00.000Z",
      coverage: { startDate: "2026-11-28", endDate: "2026-12-04" },
      data: { current_week: { sessions: 12, activeUsers: 9, screenPageViews: 20 } },
      history: { coverage: { startDate: "2026-09-06", endDate: "2026-12-04", days: 90 },
        daily: [{ date: "2026-11-28", sessions: 4, activeUsers: 3, screenPageViews: 6, eventCount: 8 }] },
      connection: { status: "connected", lastSuccessfulAt: null, errorCode: null },
      latestSync: { status: "completed", observedAt: "2026-12-05T08:00:00.000Z", errorCode: null },
    },
    gsc: {
      status: "available", propertyId: "sc-domain:sample.example", observedAt: "2026-12-05T08:00:00.000Z",
      coverage: { startDate: "2026-11-10", endDate: "2026-12-08" },
      queries: [{ query: "local service sample", date: "2026-11-28", clicks: 7, impressions: 128, ctr: 0.05, position: 8.4, device: "DESKTOP", country: "bel" }],
      pages: [{ url: "https://sample.example/services", date: "2026-11-28", clicks: 7, impressions: 128, ctr: 0.05, position: 8.4 }],
      rowCount: { queries: 1, pages: 1 }, truncation: { queries: 0, pages: 0 },
      connection: { status: "connected", lastSuccessfulAt: null, errorCode: null },
      latestSync: { status: "completed", observedAt: "2026-12-05T08:00:00.000Z", errorCode: null },
    },
  });
});

async function markup(node: React.ReactNode) {
  return renderToStaticMarkup(<div className="shell owner-workspace"><div className="stage"><main><div className="page">{node}</div></main></div></div>);
}
async function seo() {
  return markup(await SeoPage({ params: Promise.resolve({ customerId: "sample-account" }), searchParams: Promise.resolve({}) }));
}
async function opportunity() {
  return markup(await OpportunityPage({
    params: Promise.resolve({ customerId: "sample-account", opportunityId: "sample-finding" }),
    searchParams: Promise.resolve({ kind: "content", evidence: "measured" }),
  }));
}
async function analytics() {
  return markup(await AnalyticsPage({ params: Promise.resolve({ customerId: "sample-account" }), searchParams: Promise.resolve({}) }));
}
async function posts() {
  const page = await ContentPage({ params: Promise.resolve({ customerId: "sample-account" }), searchParams: Promise.resolve({}) });
  return markup(page);
}

describe("evidence and editorial workspace layouts", () => {
  it("renders SEO as a scanable evidence-first board, not a six-column table", async () => {
    const html = await seo();
    expect(html).toContain("Clarify the service page");
    expect(html).toContain("Measured");
    expect(html).toContain("Now");
    expect(html).toContain("Measured · 1 query");
    expect(html).toContain("Why it was flagged");
    expect(html).toContain("Measured now");
    expect(html).toContain("Do this");
    expect(html).toContain("Open full recommendation");
    expect(html).toContain("Editor destination: <strong>sample.example</strong>");
    expect(html).toContain("Send to site editor");
    expect(html).not.toContain("reco-head");
    expect(html).not.toContain("No score");
  });
  it("withholds preview Send for ambiguous, sibling, changed or unavailable destinations", async () => {
    for (const site of [null, { id: "sibling", status: "ready" }, { id: "sample-site", status: "creating" }]) {
      mocks.site.mockResolvedValueOnce(site);
      expect(await seo()).not.toContain("Send to site editor");
    }
    mocks.brief.mockResolvedValueOnce({ ...sampleBrief, pageUrl: "https://other.example/" });
    expect(await seo()).not.toContain("Send to site editor");
    mocks.brief.mockRejectedValueOnce(new Error("offline"));
    expect(await seo()).not.toContain("Send to site editor");
  });
  it("tells one recommendation as do this, why, proof, next", async () => {
    const html = await opportunity();
    expect(html.indexOf("Clarify the service page")).toBeLessThan(html.indexOf("Do this"));
    expect(html).toContain("Send to site editor");
    expect(html).toContain("Waiting on you");
    expect(html).toContain("Measured now");
    expect(html).toContain("Why it was flagged");
    expect(html).toContain("What we&#x27;ll see");
    expect(html).toContain("See all 5 queries");
    expect(html).toContain("What happens next");
    expect(html).toContain("Instructions for a developer");
    expect(html).not.toContain("Check and send to site editor");
    expect(html).not.toContain("The proposed work");
  });
  it("shows measured Analytics with query, page and on-site detail", async () => {
    const html = await analytics();
    expect(html).toContain("Search performance");
    expect(html).toContain("local service sample");
    expect(html).toContain("128");
    expect(html).toContain("Sessions");
    expect(html).toContain("Search coverage");
    expect(html).toContain("Nothing is estimated or filled in");
  });
  it("uses a typographic treatment for text-only posts and actual media when supplied", async () => {
    const html = await posts();
    expect(html).toContain("A quieter morning routine");
    expect(html).toContain("The studio, in natural light");
    expect(html).toContain("A sample published caption");
    expect(html).toContain("data:image/svg+xml");
    expect(html).toContain("This link is broken");
    expect(html).toContain("Read all");
    expect(html).toContain('class="item-text"');
    expect(html).toContain('class="more">Read all</span>');
    expect(html).not.toContain("item-band");
  });
  it("exports sample-only component fixtures for desktop and mobile browser review", async () => {
    const dir = process.env.WORKSPACE_VISUAL_DIR;
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    const repo = resolve(import.meta.dirname, "..");
    const cssFiles: Array<[string, string]> = [
      ["globals.css", resolve(repo, "src/app/globals.css")],
      ["workspace-system.css", resolve(repo, "src/app/workspace-system.css")],
      ["evidence-workspace.css", resolve(repo, "src/app/c/[customerId]/seo/evidence-workspace.css")],
    ];
    for (const [name, source] of cssFiles) {
      const target = resolve(dir, name);
      if (!existsSync(target)) symlinkSync(source, target);
    }
    const fixtures = [
      ["seo", await seo()], ["opportunity", await opportunity()],
      ["analytics", await analytics()], ["posts", await posts()],
    ] as const;
    for (const [name, body] of fixtures) {
      writeFileSync(resolve(dir, `${name}.html`), `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${name} · sample fixture</title><link rel="stylesheet" href="/globals.css"><link rel="stylesheet" href="/workspace-system.css"><link rel="stylesheet" href="/evidence-workspace.css"></head><body><p style="margin:1rem;color:#aeb8c7;font:14px sans-serif">SAMPLE DATA · component fixture, not a live account</p>${body}</body></html>`);
    }
  });
});
