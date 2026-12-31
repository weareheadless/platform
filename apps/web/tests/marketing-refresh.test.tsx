import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MarketingBrief } from "@/components/marketing/MarketingBrief";
import { renderLiveToday } from "@/components/owner-today";
import { CrawlSeoHttpError } from "@/lib/crawlseo";
import { loadMarketingWorkspace } from "@/lib/marketing-load";
import type { Session } from "@/lib/session";
import type { SiteRow } from "@/lib/sites";
import { seedCrawlseo, seedTenant, testDatabase } from "./fixtures/fake-d1";

const get = vi.hoisted(() => vi.fn());
vi.mock("@/lib/crawlseo", async original => ({
  ...await original<typeof import("@/lib/crawlseo")>(), crawlseoGet: get,
}));
vi.mock("next/headers", () => ({ cookies: async () => new Map() }));
vi.mock("@/lib/auth", () => ({ readMarketingOwner: async () => true, requireAccess: async () => ({ sub: "owner" }) }));
vi.mock("@/lib/feed-load", async original => ({
  ...await original<typeof import("@/lib/feed-load")>(),
  loadFeed: async () => ({ entries: [], ratings: [], research: [] }),
}));
vi.mock("@/lib/research", () => ({ listResearchFindings: async () => null }));
vi.mock("@/lib/specialist-turns", () => ({ readQuestionResponses: async () => ({}) }));
vi.mock("@/components/record-cta", () => ({ RecordCta: () => null }));
vi.mock("@/components/feed", () => ({
  FeedView: ({ marketingConversation, afterDecision, marketingQuestionCount }: {
    marketingConversation: React.ReactNode; afterDecision: React.ReactNode; marketingQuestionCount: number;
  }) => <div data-waiting={marketingQuestionCount}>{marketingConversation}{afterDecision}</div>,
}));

const customerId = "business", siteId = "website";
const scope = { business: customerId, project: "P", site: "S" };
const path = "/api/internal/platform/projects/platform%3Abusiness/strategy";
const query = "?siteId=platform%3Abusiness%3Awebsite";
const viewer = { actorId: "owner", canAccess: async () => true, canDecide: async () => false };
const ctx = { customerId, siteId, siteName: "Site", base: "/c/business", returnScope: "?marketingSite=website",
  questions: [], owner: true, responses: {} };
const refresh = { state: "failed", cutoff: "2026-12-28T00:00:00Z", attemptedAt: "2026-12-29T06:00:00Z", attempt: 1 };
const first = { scope, status: "failed", planRevision: 0, items: [], questions: [], refresh };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-30T00:00:00Z"));
  get.mockReset();
});
afterEach(() => vi.useRealTimers());

// Stub transport only for the strategy read. Both workspaces must resolve and recheck
// the exact website via D1 and the remote scope around the read.
async function render(response: unknown) {
  const { database, sqlite } = testDatabase();
  try {
    seedTenant(sqlite, customerId);
    for (const id of [siteId, "sibling"]) {
      sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES (?, ?, ?, 'ready')")
        .run(id, customerId, `https://${id}.example.test`);
    }
    seedCrawlseo(sqlite, customerId, [siteId, "sibling"]);
    get.mockImplementation(async url => {
      if (url === `${path}/scope${query}`) return scope;
      if (url !== path + query) throw Error("Unexpected request");
      if (response instanceof Error) throw response;
      return response;
    });
    const data = await loadMarketingWorkspace(database, viewer, customerId, siteId);
    const marketing = renderToStaticMarkup(<MarketingBrief ctx={ctx} data={data} />);
    const today = renderToStaticMarkup(await renderLiveToday({ database, customerId, query: {},
      site: { id: siteId, name: "Site" } as SiteRow, session: { sub: viewer.actorId } as Session }));
    return { today, marketing, review: data.review };
  } finally {
    sqlite.close();
  }
}

it.each([["failed", "failed"], ["unreviewed", "started"]])("reads the first %s review through both workspace loaders", async (status, state) => {
  const { today, marketing, review } = await render({ ...first, status, refresh: { ...refresh, state } });
  expect(get.mock.calls.map(([url]) => url)).toEqual(Array(2).fill([`${path}/scope${query}`, path + query, `${path}/scope${query}`]).flat());
  expect(review.kind).toBe(status);
  for (const html of [today, marketing]) {
    expect(html).toContain(`Marketing review attempt ${state} on 29 Dec 2026`);
    expect(html).not.toMatch(/No review connected|>Answer<|in progress/);
  }
  expect(today).toContain('href="/c/business/marketing?siteId=website#mk-work-title"');
  expect(marketing).toContain('id="mk-work-title"');
});

it.each([
  [undefined, false],
  [{ ...refresh, cutoff: "2026-12-28T00:00:00.00010Z" }, false],
  [{ ...refresh, cutoff: "2026-12-28T00:00:00.00011Z" }, true],
  [{ ...refresh, attemptedAt: "2026-12-30T00:00:00.00001Z" }, false],
  [{ ...refresh, cutoff: "2026-12-29T06:00:00.00001Z" }, false],
  [{ ...refresh, attemptedAt: "2026-12-29T06:00Z" }, false],
] as const)("keeps a completed review and shows only a later, valid attempt (%j)", async (metadata, visible) => {
  const { today, marketing, review } = await render({ ...first, status: "reviewed",
    cutoff: "2026-12-28T00:00:00.0001Z", refresh: metadata });
  expect(review.kind).toBe("reviewed");
  for (const html of [today, marketing]) expect(html.includes("Marketing review attempt")).toBe(visible);
});

it("keeps the earlier owner question actionable and counts only independent proposals on Today", async () => {
  const cutoff = "2026-12-21T00:00:00Z";
  const item = { id: "one", revision: 1, planRevision: 0, cutoff, cycle: "assessment:week",
    status: "proposed", objective: "Check demand", reasoning: "Compare enquiries", dependsOn: [],
    proposal: { title: "Test opening hours", case: "Demand rose", change: "Try Saturday", uncertainty: "Short window",
      measure: "Enquiries", observation: "More visits", ownerRole: "Check staffing", sources: ["analytics:1"] } };
  const { today, marketing } = await render({ ...first, status: "reviewed", cutoff,
    items: [item, { ...item, id: "two", status: "conditional", dependsOn: ["staff"] }],
    questions: [{ question: "Can the team cover Saturdays?", revision: 1, baseRevision: 0, status: "open",
      fact: "staff", requests: [{ opportunity: "two", opportunityRevision: 1 }] }] });
  for (const html of [today, marketing]) {
    expect(html).toContain("Marketing review attempt failed");
    expect(html).toContain("Can the team cover Saturdays?");
    expect(html).toContain(">Answer</button>");
  }
  expect(today).toContain('data-waiting="1"');
  expect(today).toContain("Earlier review: 1 proposal");
});

it.each([
  [new CrawlSeoHttpError(503, path), "unavailable", "Marketing review could not be read"],
  [new CrawlSeoHttpError(404, path), "unconnected", "No review connected"],
  [{ ...first, scope: { ...scope, site: "sibling" } }, "unconnected", "No review connected"],
] as const)("withholds attempt data on a refused or missing read (%s)", async (response, kind, label) => {
  const { today, marketing, review } = await render(response);
  expect(review.kind).toBe(kind);
  expect(today).toContain(label);
  expect(today + marketing).not.toContain("Marketing review attempt");
});
