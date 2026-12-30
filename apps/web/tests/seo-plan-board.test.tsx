import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  readBindings: vi.fn(),
  readPlanBoard: vi.fn(),
  listOpportunities: vi.fn(),
  readBrief: vi.fn(),
  decidePlanItem: vi.fn(),
  revalidatePath: vi.fn(),
  redirect: vi.fn(),
}));

vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/auth", () => ({ requireAccess: mocks.access }));
vi.mock("@/lib/views", () => ({ readBindings: mocks.readBindings }));
vi.mock("@/lib/crawlseo", () => {
  class CrawlSeoNotConfigured extends Error {}
  class CrawlSeoHttpError extends Error {
    constructor(readonly status: number, readonly path: string) {
      super(`CrawlSEO ${path} returned ${status}`);
    }
    get refused() {
      return true;
    }
  }
  return {
    CrawlSeoNotConfigured,
    CrawlSeoHttpError,
    readPlanBoard: mocks.readPlanBoard,
    listOpportunities: mocks.listOpportunities,
    readBrief: mocks.readBrief,
    decidePlanItem: mocks.decidePlanItem,
  };
});
vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return { ...actual, db: async () => state.database };
});
vi.mock("@/components/action-button", () => ({
  ActionButton: ({ action, label }: { action: () => Promise<void>; label: string }) => (
    <form action={action}>
      <button type="submit">{label}</button>
    </form>
  ),
}));
vi.mock("@/components/seo-preview", () => ({ SeoPreview: () => null }));
vi.mock("@/components/seo-board", () => ({ SeoRow: ({ row }: { row: { title: string } }) => <div>{row.title}</div> }));

import { SeoPlanBoard } from "@/components/seo-plan-board";
import { CrawlSeoHttpError } from "@/lib/crawlseo";
import type {
  CrawlseoPlanBoardCard,
  CrawlseoPlanBoardItem,
  CrawlseoPlanItemView,
} from "@/lib/crawlseo";
import SeoPage from "@/app/c/[customerId]/seo/page";
import { writeArticleAction } from "@/app/c/[customerId]/opportunities/write-article-action";
import { decidePlanItemAction } from "@/app/c/[customerId]/seo/plan-actions";
import { resolveDashboardSiteSelection } from "@/lib/dashboard-site-selection";
import { seedCrawlseo, seedCustomer, testDatabase } from "./fixtures/fake-d1";

type Board = Parameters<typeof SeoPlanBoard>[0]["board"];

function item({ key, ...overrides }: Record<string, unknown> & { key: string }): CrawlseoPlanItemView {
  const jobSlug = key.includes(":job:") ? key.split(":job:")[1]! : null;
  return {
    id: `id-${key}`,
    key,
    hole: "not_ranking",
    source: "hole",
    segment: "alpha",
    segmentName: "Alpha buyers",
    role: "offer",
    targetUrl: null,
    newPage: false,
    jobSlug,
    pages: [{ url: "https://example.test/a", path: "/a", job: jobSlug }],
    measure: "not_ranking_pages",
    measureLabel: "Not-ranking pages (action metrics)",
    baseline: { value: 2, window: { start: "2026-12-24", end: "2026-12-24" }, source: "crawl:c1" },
    currentValue: 2,
    doneWhen: "0 not-ranking pages",
    status: "proposed",
    decidedBy: null,
    decidedAt: null,
    ...overrides,
  } as CrawlseoPlanItemView;
}

function entry(itemValue: CrawlseoPlanItemView): CrawlseoPlanBoardItem {
  return {
    item: itemValue,
    step: "ranks",
    actionType: "improve_ranking",
    ownerAction: "Improve the page so it ranks for the searches this job is about.",
    ownerDoneWhen: "None of these pages are left as ranking problems",
    ownerMeasureLabel: "Pages not ranking yet",
    doneCheckPlain: "Done when none of these pages are left as ranking problems. Now: 2; when added: 2.",
    doneCheck: {
      measure: itemValue.measure,
      measureLabel: itemValue.measureLabel,
      doneWhen: itemValue.doneWhen,
      currentValue: itemValue.currentValue,
      baseline: itemValue.baseline,
      passes: false,
    },
    open: true,
  };
}

function card(key: string, title: string, itemValue: CrawlseoPlanItemView, extra: Record<string, unknown> = {}): CrawlseoPlanBoardCard {
  const step = {
    key: "ranks",
    title: "Ranks in search",
    actionType: "improve_ranking",
    ownerAction: "Improve the page so it ranks for the searches this job is about.",
    open: true,
    items: [entry(itemValue)],
  };
  return {
    key,
    kind: "job",
    title,
    subtitle: "People want this",
    jobSlug: key.replace(/^job:/, ""),
    jobStatement: "People want this",
    segment: "alpha",
    segmentName: "Alpha buyers",
    role: "offer",
    targetUrl: "/a",
    newPage: false,
    pagePaths: ["/a"],
    steps: [step],
    activeStep: step,
    otherSteps: [],
    open: true,
    status: "open",
    items: [itemValue],
    opportunities: [],
    thisMonth: false,
    thisMonthWhy: null,
    ...extra,
  } as CrawlseoPlanBoardCard;
}

function fixtureBoard(overrides: Partial<Board> = {}): Board {
  const first = card("job:first", "First job title", item({ key: "not_ranking:job:first" }), {
    thisMonth: true,
    thisMonthWhy: "One of the first open jobs in plan order for Alpha buyers.",
  });
  const second = card("job:second", "Second job title", item({ key: "not_ranking:job:second" }));
  const rest = card("job:rest", "Rest job title", item({ key: "not_ranking:job:rest" }));
  const finished = card("job:finished", "Finished job title", item({ key: "not_ranking:job:finished", status: "done" }), {
    activeStep: null,
    otherSteps: [first.steps[0]!],
    steps: [first.steps[0]!],
    open: false,
    status: "done",
  });
  const outside = item({
    key: "off_story:https://example.test/hospitals",
    hole: "off_story",
    segment: null,
    segmentName: null,
    targetUrl: "https://example.test/hospitals",
    jobSlug: null,
    pages: [{ url: "https://example.test/hospitals", path: "/hospitals", status: "off_story", reason: "Travellers looking for a hospital." }],
    measure: "off_story_clicks_28d",
    doneWhen: "The page is no longer outside the plan, or it has been removed from the site",
  });
  return {
    reason: null,
    reasonCode: null,
    cards: [first, second, rest, finished],
    thisMonth: [first, second],
    rest: [rest],
    finished: [finished],
    outside: [outside],
    outsideCards: [],
    linkCoverage: { pagesWithSegments: 10, complete: 8, linksNotStored: 1, linksOutsideCrawl: 1 },
    meta: {},
    storySegments: [{ key: "alpha", name: "Alpha buyers" }],
    jobs: [],
    generatedAt: "2026-12-24T00:00:00.000Z",
    ...overrides,
  };
}

async function renderPage(board: Board) {
  mocks.readPlanBoard.mockResolvedValue({ siteId: "site_1", domain: "example.test", retiredAt: null, board });
  mocks.listOpportunities.mockResolvedValue({ total: 0, items: [], nextCursor: null });
  return renderToStaticMarkup(
    await SeoPage({ params: Promise.resolve({ customerId: "fixture-account" }), searchParams: Promise.resolve({}) }),
  );
}

let state: ReturnType<typeof testDatabase>;

beforeEach(() => {
  vi.clearAllMocks();
  state = testDatabase();
  seedCustomer(state.sqlite, "fixture-account");
  seedCrawlseo(state.sqlite, "fixture-account", ["site-1"]);
  mocks.access.mockResolvedValue({ sub: "owner-1", role: "customer", customerId: "fixture-account", name: "Owner Name" });
  mocks.readBindings.mockResolvedValue([]);
  mocks.readBrief.mockResolvedValue(null);
  mocks.decidePlanItem.mockResolvedValue({ ok: true, item: { id: "item-1", key: "k", status: "accepted", decidedBy: "Owner Name", decidedAt: "2026-12-24T00:00:00.000Z" } });
  mocks.redirect.mockImplementation((url: string) => {
    throw new Error(`redirect:${url}`);
  });
});

describe("SEO plan board", () => {
  it("checks the draft site again and keeps it when a brief is unavailable", async () => {
    for (const id of ["site-1", "site-2"]) {
      state.sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES (?, ?, ?, ?)").run(id, "fixture-account", `https://${id}.test`, "ready");
    }
    for (const id of [undefined, "foreign", "site-2"]) {
      await expect(writeArticleAction("fixture-account", "idea", id)).rejects.toThrow("redirect:/c/fixture-account/seo?");
    }
    expect(mocks.readBrief).not.toHaveBeenCalled();
    await expect(writeArticleAction("fixture-account", "idea", "site-1")).rejects.toThrow("notice=no-brief&siteId=site-1");
    expect(mocks.readBrief).toHaveBeenCalledWith("platform:fixture-account", "idea", "platform:fixture-account:site-1");
    expect(resolveDashboardSiteSelection(["site-1"], ["site-1", "site-1"]).ok).toBe(false);
    expect(resolveDashboardSiteSelection(["site-1"], " ").ok).toBe(false);
  });
  it("requires a choice when multiple dashboard sites exist and carries a valid choice through SEO links", async () => {
    seedCrawlseo(state.sqlite, "fixture-account", ["site-2"]);
    state.sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES (?, ?, ?, ?)").run("site-1", "fixture-account", "https://one.test", "ready");
    state.sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES (?, ?, ?, ?)").run("site-2", "fixture-account", "https://two.test", "ready");
    const noChoiceHtml = await renderPage(fixtureBoard());
    expect(noChoiceHtml).toContain("Choose a site before viewing or changing its SEO plan.");
    expect(noChoiceHtml).toContain("one.test");
    expect(mocks.readPlanBoard).not.toHaveBeenCalled();
    expect(mocks.listOpportunities).not.toHaveBeenCalled();

    mocks.listOpportunities.mockResolvedValue({ total: 0, items: [], nextCursor: "next/page" });
    const selectedHtml = renderToStaticMarkup(await SeoPage({
      params: Promise.resolve({ customerId: "fixture-account" }),
      searchParams: Promise.resolve({ siteId: "site-2" }),
    }));
    expect(mocks.readPlanBoard).toHaveBeenCalledWith("platform:fixture-account:site-2");
    expect(mocks.listOpportunities).toHaveBeenCalledWith("platform:fixture-account", expect.objectContaining({
      siteId: "platform:fixture-account:site-2",
    }));
    expect(selectedHtml).toContain("siteId=site-2");
    expect(selectedHtml).toContain("siteId=site-2&amp;cursor=next%2Fpage");
  });

  it("rejects unknown and ambiguous selections without falling back", async () => {
    seedCrawlseo(state.sqlite, "fixture-account", ["site-2"]);
    state.sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES (?, ?, ?, ?)").run("site-1", "fixture-account", "https://one.test", "ready");
    state.sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES (?, ?, ?, ?)").run("site-2", "fixture-account", "https://two.test", "ready");
    const html = renderToStaticMarkup(await SeoPage({
      params: Promise.resolve({ customerId: "fixture-account" }),
      searchParams: Promise.resolve({ siteId: "somebody-elses-site" }),
    }));
    expect(html).toContain("That site is not available for this customer.");
    expect(mocks.readPlanBoard).not.toHaveBeenCalled();
    expect(mocks.listOpportunities).not.toHaveBeenCalled();
    expect(resolveDashboardSiteSelection(["site-1", "site-2"])).toEqual({ ok: false, reason: "ambiguous" });
    expect(resolveDashboardSiteSelection(["site-1", "site-2"], "unknown")).toEqual({ ok: false, reason: "unknown" });
  });

  it("shows an empty board for a project awaiting its first site", async () => {
    state.sqlite.prepare("DELETE FROM tenant_provisioning WHERE step LIKE 'crawlseo_site:%'").run();
    mocks.readPlanBoard.mockRejectedValueOnce(new CrawlSeoHttpError(404, "/internal/path"));
    const html = await renderPage(fixtureBoard());
    expect(mocks.readPlanBoard).toHaveBeenCalledWith("platform:fixture-account");
    expect(html).toContain("No CrawlSEO site is connected");
    expect(html).not.toContain("Try again");
    expect(html).not.toContain("/internal/path");
  });

  it.each([404, 503])("keeps registered site errors visible without exposing internal paths (%i)", async status => {
    mocks.readPlanBoard.mockRejectedValueOnce(new CrawlSeoHttpError(status, "/internal/path"));
    const html = await renderPage(fixtureBoard());
    expect(html).toContain("load your plan board");
    expect(html).not.toContain("/internal/path");
  });
  it("renders CrawlSEO's board in its order and plain words, with accept and dismiss actions", () => {
    const board = fixtureBoard();
    const html = renderToStaticMarkup(<SeoPlanBoard customerId="fixture-account" board={board} />);
    expect(html).toContain("Board");
    expect(html).toContain("No validated monthly review");
    expect(html).not.toContain("first open jobs");
    expect(html).toContain("First job title");
    expect(html).toContain("Second job title");
    expect(html).toContain("Rest job title");
    expect(html).toContain("Finished job title");
    expect(html).toContain("Outside the plan");
    expect(html.indexOf("First job title")).toBeLessThan(html.indexOf("Second job title"));
    expect(html.indexOf("Second job title")).toBeLessThan(html.indexOf("Rest job title"));
    expect(html).toContain("Ranks in search");
    expect(html).toContain("What to do:");
    expect(html).toContain("Done when none of these pages are left as ranking problems.");
    expect(html).toContain("Now: 2 · When added: 2 · What is counted: Pages not ranking yet");
    expect(html).toContain("Travellers looking for a hospital.");
    expect(html).toContain("Accept");
    expect(html).toContain("Dismiss");
    expect(html).toContain("Details for agents");
  });

  it("links only actionable, current interventions and displays missing evidence", () => {
    const board = fixtureBoard({ review: {
      reviewId: "review", cutoff: "2026-12-20", legacy: false, diagnosis: null,
      initiatives: [{
        id: "i", title: "Check availability", outcome: "Clearer terms", priority: "This week",
        doneWhen: "Published", successMeasure: "Enquiries", reviewDate: "2027-01-20",
        legacy: false, decision: "pending", decisionReason: null,
        interventions: [{
          targetPage: "/terms", disposition: "implement", change: "Clarify", question: null,
          opportunityId: "action-1", rationale: null, missingFacts: ["Capacity"], measure: "Requests",
        }],
      }],
    } });
    const render = () => renderToStaticMarkup(<SeoPlanBoard customerId="fixture-account" localSiteId="site/a" board={board} />);
    expect(render()).toContain("/opportunities/action-1?siteId=site%2Fa");
    expect(render()).toContain("Still unknown: Capacity");
    board.reviewStatus = "failed";
    expect(render()).toContain("The latest monthly review failed.");
    expect(render()).not.toContain("/opportunities/action-1");
    board.reviewStatus = "valid";
    board.review!.legacy = true;
    expect(render()).not.toContain("/opportunities/action-1");
    board.review!.legacy = false;
    board.review!.initiatives[0]!.decision = "parked";
    expect(render()).not.toContain("/opportunities/action-1");
  });

  it("shows a hold separately from open jobs", () => {
    const board = fixtureBoard({ review: {
      reviewId: "review", cutoff: "2026-12-20", legacy: false, initiatives: [],
      diagnosis: { happened: "Coverage changed.", cause: "Wait for comparable data." },
      lastMonthVerdict: "Too early to tell.", notNow: [{ idea: "New guide", reason: "Demand unclear." }],
    } });
    const html = renderToStaticMarkup(<SeoPlanBoard customerId="fixture-account" board={board} />);
    expect(html).toContain("No new work proposed.");
    expect(html).toContain("Wait for comparable data.");
    expect(html).toContain("Last month: Too early to tell.");
    expect(html).toContain("Deferred: New guide · Demand unclear.");
    expect(html).toContain("Open jobs");
  });

  it("shows the no-story prompt pointing to WAH Settings", () => {
    const html = renderToStaticMarkup(
      <SeoPlanBoard
        customerId="fixture-account"
        board={fixtureBoard({
          reason: "No trusted story: the owner has not accepted a story in Settings, so no plan is proposed",
          reasonCode: "no_trusted_story",
          cards: [],
          thisMonth: [],
          rest: [],
          finished: [],
          outside: [],
        })}
      />,
    );
    expect(html).toContain("Your story is not accepted yet");
    expect(html).toContain("Accept your story in WAH Settings to build the plan. Until then CrawlSEO proposes no plan.");
    expect(html).toContain('href="/c/fixture-account/settings#brandscript-heading"');
    expect(html).toContain("Open WAH Settings: Your customers and story");
  });

  it("renders the board on the SEO page for the tenant's site ref", async () => {
    const html = await renderPage(fixtureBoard());
    expect(mocks.readPlanBoard).toHaveBeenCalledWith("platform:fixture-account:site-1");
    expect(html).toContain("First job title");
    expect(html).toContain("Second job title");
    expect(html.indexOf("First job title")).toBeLessThan(html.indexOf("Second job title"));
  });

  it("keeps the board visible when the recommendation list cannot be read", async () => {
    mocks.readPlanBoard.mockResolvedValue({ siteId: "site_1", domain: "example.test", retiredAt: null, board: fixtureBoard() });
    mocks.listOpportunities.mockRejectedValue(new Error("offline"));
    const html = renderToStaticMarkup(
      await SeoPage({ params: Promise.resolve({ customerId: "fixture-account" }), searchParams: Promise.resolve({}) }),
    );
    expect(html).toContain("First job title");
    expect(html).toContain("We couldn&#x27;t load your search data just now.");
  });

  it("sends accept and dismiss to CrawlSEO for the tenant's site ref", async () => {
    await decidePlanItemAction("fixture-account", "item-1", "accepted");
    expect(mocks.decidePlanItem).toHaveBeenCalledWith(
      "platform:fixture-account:site-1",
      "item-1",
      "accepted",
      "Owner Name",
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/c/fixture-account/seo");

    await decidePlanItemAction("fixture-account", "item-1", "dismissed");
    expect(mocks.decidePlanItem).toHaveBeenLastCalledWith(
      "platform:fixture-account:site-1",
      "item-1",
      "dismissed",
      "Owner Name",
    );
  });

  it("uses the explicitly selected owned site for a plan decision and refuses ambiguity", async () => {
    seedCrawlseo(state.sqlite, "fixture-account", ["site-2"]);
    state.sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES (?, ?, ?, ?)").run("site-1", "fixture-account", "https://one.test", "ready");
    state.sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES (?, ?, ?, ?)").run("site-2", "fixture-account", "https://two.test", "ready");
    await decidePlanItemAction("fixture-account", "item-1", "accepted", "site-2");
    expect(mocks.decidePlanItem).toHaveBeenCalledWith("platform:fixture-account:site-2", "item-1", "accepted", "Owner Name");
    await expect(decidePlanItemAction("fixture-account", "item-1", "accepted")).rejects.toThrow(
      "redirect:/c/fixture-account/seo?plan_notice=select-site",
    );
    expect(mocks.decidePlanItem).toHaveBeenCalledTimes(1);
  });

  it("does not send a decision for an unknown site and keeps the selection on a refusal redirect", async () => {
    seedCrawlseo(state.sqlite, "fixture-account", ["site-2"]);
    state.sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES (?, ?, ?, ?)").run("site-2", "fixture-account", "https://two.test", "ready");
    await expect(decidePlanItemAction("fixture-account", "item-1", "accepted", "foreign-site")).rejects.toThrow(
      "redirect:/c/fixture-account/seo?plan_notice=select-site",
    );
    expect(mocks.decidePlanItem).not.toHaveBeenCalled();

    mocks.decidePlanItem.mockRejectedValueOnce(new Error("unavailable"));
    await expect(decidePlanItemAction("fixture-account", "item-1", "accepted", "site-2")).rejects.toThrow(
      "redirect:/c/fixture-account/seo?plan_notice=refused&siteId=site-2",
    );
    expect(mocks.decidePlanItem).toHaveBeenCalledWith("platform:fixture-account:site-2", "item-1", "accepted", "Owner Name");
  });

  it("redirects with a notice when CrawlSEO refuses the decision", async () => {
    mocks.decidePlanItem.mockRejectedValue(new Error("CrawlSEO refused"));
    await expect(decidePlanItemAction("fixture-account", "item-1", "accepted")).rejects.toThrow(
      "redirect:/c/fixture-account/seo?plan_notice=refused",
    );
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});
