import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  readBindings: vi.fn(),
  readPlanBoard: vi.fn(),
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

import { SeoPlanBoard } from "@/components/seo-plan-board";
import type {
  CrawlseoPlanBoardCard,
  CrawlseoPlanBoardTask,
  CrawlseoPlanCardView,
  CrawlseoPlanItemView,
} from "@/lib/crawlseo";
import SeoPage from "@/app/c/[customerId]/seo/page";
import { decidePlanItemAction } from "@/app/c/[customerId]/seo/plan-actions";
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

function evidenceCard(id: string, overrides: Partial<CrawlseoPlanCardView> = {}): CrawlseoPlanCardView {
  return {
    id,
    title: "Rewrite the opening",
    summary: "The page answers the wrong query.",
    type: "O3_content_gap",
    status: "detected",
    placement: "job",
    state: "attached",
    jobSlug: "first",
    segment: "alpha",
    targetUrl: "https://example.test/a",
    targetPath: "/a",
    actionKind: "update",
    step: "ranks",
    question: null,
    duplicateOf: null,
    mergedCardIds: [],
    flags: [],
    expiresAt: null,
    reasons: [],
    ...overrides,
  };
}

function taskFor(itemValue: CrawlseoPlanItemView, overrides: Partial<CrawlseoPlanBoardTask> = {}): CrawlseoPlanBoardTask {
  return {
    key: itemValue.key,
    cardKey: `job:${itemValue.jobSlug ?? "first"}`,
    planItemId: itemValue.id,
    item: itemValue,
    jobSlug: itemValue.jobSlug,
    segment: itemValue.segment,
    step: "ranks",
    stepTitle: "Ranks",
    actionType: "improve_ranking",
    lane: "editorial",
    state: "proposed",
    stateLabel: "Proposed",
    title: "Improve the page so it ranks",
    action: "The page is not ranking for the searches this job is about yet.",
    who: "an editorial brief updates the page; you confirm it before it goes live.",
    doneWhen: "The pages rank for the searches this job is about (checked in Search Console). 2 left.",
    progress: null,
    question: null,
    evidence: [],
    pages: itemValue.pages,
    ownerAction: "Improve the page so it ranks for the searches this job is about.",
    ownerDoneWhen: "The pages rank for the searches this job is about",
    ownerMeasureLabel: "Not-ranking pages",
    doneCheckPlain: "Done when the pages rank. 2 left.",
    doneCheck: null,
    open: true,
    opportunityOnly: false,
    opportunityIds: [],
    ...overrides,
  };
}

function card(key: string, title: string, itemValue: CrawlseoPlanItemView, extra: Partial<CrawlseoPlanBoardCard> = {}): CrawlseoPlanBoardCard {
  const task = taskFor(itemValue);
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
    hubTitle: "A page",
    hubPath: "/a",
    newPage: false,
    pagePaths: ["/a"],
    steps: [],
    activeStep: null,
    task,
    progress: [
      { key: "findable", title: "Can be found", state: "done" },
      { key: "exists", title: "Has a page", state: "done" },
      { key: "right_audience", title: "Right audience", state: "done" },
      { key: "leads_to_offer", title: "Leads to contact", state: "done" },
      { key: "ranks", title: "Ranks", state: "current" },
    ],
    open: true,
    status: "open",
    items: [itemValue],
    thisMonth: false,
    thisMonthWhy: null,
    ...extra,
  };
}

function fixtureBoard(overrides: Partial<Board> = {}): Board {
  const firstItem = item({
    key: "unlinked_product:job:first",
    hole: "unlinked_product",
    pages: [
      { url: "https://example.test/amares", path: "/amares", title: "Amares", pageType: "product", job: "first", reason: "not linked from your A page" },
      { url: "https://example.test/duna", path: "/duna", title: "Duna", pageType: "product", job: "first", reason: "not linked from your A page" },
    ],
  });
  const firstTask = taskFor(firstItem, {
    step: "findable",
    stepTitle: "Can be found",
    actionType: "make_findable",
    lane: "site_agent",
    title: "Link two listings from your A page",
    action: "Amares and Duna are live, but your A page doesn't link to them, so visitors and Google can't reach them from it.",
    who: "the site agent adds the links; you check them before they go live.",
    doneWhen: "Both listings are linked (checked by the next crawl). 2 left.",
    evidence: [
      {
        keeper: evidenceCard("keeper", { flags: ["no longer reproduced"] }),
        duplicates: [evidenceCard("dup", { state: "duplicate", duplicateOf: "keeper" })],
      },
    ],
    opportunityIds: ["keeper", "dup"],
  });
  const first = card("job:first", "First job title", firstItem, {
    task: firstTask,
    thisMonth: true,
    thisMonthWhy: "1,833 searches in the last 28 days, the most for your top customer group.",
  });
  const second = card("job:second", "Second job title", item({ key: "not_ranking:job:second" }));
  const rest = card("job:rest", "Rest job title", item({ key: "not_ranking:job:rest" }));
  const finished = card("job:finished", "Finished job title", item({ key: "not_ranking:job:finished", status: "done" }), {
    task: null,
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
    sections: [
      { segment: "alpha", segmentName: "Alpha buyers", cards: [first, second, rest] },
    ],
    thisMonth: [first],
    rest: [second, rest],
    finished: [finished],
    outside: [outside],
    outsideCards: [
      {
        keeper: evidenceCard("outside-keeper", {
          title: "Update the rental page",
          placement: "outside",
          state: "outside",
          reasons: ["target page is off story: rental searches serve no segment"],
        }),
        duplicates: [],
      },
    ],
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
  mocks.decidePlanItem.mockResolvedValue({ ok: true, item: { id: "item-1", key: "k", status: "accepted", decidedBy: "Owner Name", decidedAt: "2026-12-24T00:00:00.000Z" } });
  mocks.redirect.mockImplementation((url: string) => {
    throw new Error(`redirect:${url}`);
  });
});

describe("SEO plan board", () => {
  it("renders CrawlSEO's one task per job in plan order, with progress, evidence and Approve / Not this", () => {
    const html = renderToStaticMarkup(<SeoPlanBoard customerId="fixture-account" board={fixtureBoard()} />);
    expect(html).toContain("Board");
    expect(html).toContain("Alpha buyers");
    expect(html).toContain("This month");
    expect(html).toContain("1,833 searches in the last 28 days, the most for your top customer group.");
    expect(html).toContain("Your page:");
    expect(html).toContain("/a");
    expect(html).toContain("First job title");
    expect(html).toContain("Second job title");
    expect(html).toContain("Rest job title");
    expect(html.indexOf("First job title")).toBeLessThan(html.indexOf("Second job title"));
    expect(html.indexOf("Second job title")).toBeLessThan(html.indexOf("Rest job title"));
    expect(html).toContain("Next: Link two listings from your A page");
    expect(html).toContain("Who does it:");
    expect(html).toContain("the site agent adds the links; you check them before they go live.");
    expect(html).toContain("Done when:");
    expect(html).toContain("Both listings are linked (checked by the next crawl). 2 left.");
    expect(html).toContain("Can be found");
    expect(html).toContain("Has a page");
    expect(html).toContain("Right audience");
    expect(html).toContain("Leads to contact");
    expect(html).toContain("Ranks");
    expect(html).toContain("Evidence");
    expect(html).toContain("Rewrite the opening");
    expect(html).toContain("The page answers the wrong query.");
    expect(html).toContain("1 duplicate folded under this one");
    expect(html).toContain("Approve");
    expect(html).toContain("Not this");
    expect(html).toContain("Done");
    expect(html).toContain("Finished job title");
    expect(html).toContain("Not for your customers");
    expect(html).toContain("Travellers looking for a hospital.");
    expect(html).toContain("Update the rental page");
    // Old owner-facing noise is gone.
    expect(html).not.toContain("Details for agents");
    expect(html).not.toContain("Other steps");
    expect(html).not.toContain("Open opportunities for this job");
    expect(html).not.toContain("Link check:");
    expect(html).not.toContain("What is counted");
    expect(html).not.toContain("When added");
    expect(html).not.toContain("Accepting records");
    expect(html).not.toContain("Accept the initiative");
  });

  it("shows the no-story prompt pointing to WAH Settings", () => {
    const html = renderToStaticMarkup(
      <SeoPlanBoard
        customerId="fixture-account"
        board={fixtureBoard({
          reason: "No trusted story: the owner has not accepted a story in Settings, so no plan is proposed",
          reasonCode: "no_trusted_story",
          cards: [],
          sections: [],
          thisMonth: [],
          rest: [],
          finished: [],
          outside: [],
          outsideCards: [],
        })}
      />,
    );
    expect(html).toContain("Your story is not accepted yet");
    expect(html).toContain("Accept your story in WAH Settings to build the plan. Until then CrawlSEO proposes no plan.");
    expect(html).toContain('href="/c/fixture-account/settings#brandscript-heading"');
    expect(html).toContain("Open WAH Settings: Your customers and story");
  });

  it("renders the board on the SEO page for the tenant's site ref and no old recommendation list", async () => {
    const html = await renderPage(fixtureBoard());
    expect(mocks.readPlanBoard).toHaveBeenCalledWith("platform:fixture-account:site-1");
    expect(html).toContain("First job title");
    expect(html).toContain("Second job title");
    expect(html.indexOf("First job title")).toBeLessThan(html.indexOf("Second job title"));
    expect(html).not.toContain("Sort: Priority");
    expect(html).not.toContain("Recommendations");
    expect(html).not.toContain("ready</span>");
  });

  it("shows the board error when the plan board cannot be read", async () => {
    mocks.readPlanBoard.mockRejectedValue(new Error("offline"));
    const html = renderToStaticMarkup(
      await SeoPage({ params: Promise.resolve({ customerId: "fixture-account" }), searchParams: Promise.resolve({}) }),
    );
    expect(html).toContain("We couldn&#x27;t load your plan board just now.");
  });

  it("sends Approve and Not this to CrawlSEO for the tenant's site ref", async () => {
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

  it("sends an opportunity-only task decision with its card key and opportunity ids", async () => {
    const target = { cardKey: "job:second", opportunityIds: ["card-1"] };
    await decidePlanItemAction("fixture-account", target, "accepted");
    expect(mocks.decidePlanItem).toHaveBeenCalledWith(
      "platform:fixture-account:site-1",
      target,
      "accepted",
      "Owner Name",
    );
  });

  it("redirects with a notice when CrawlSEO refuses the decision", async () => {
    mocks.decidePlanItem.mockRejectedValue(new Error("CrawlSEO refused"));
    await expect(decidePlanItemAction("fixture-account", "item-1", "accepted")).rejects.toThrow(
      "redirect:/c/fixture-account/seo?plan_notice=refused",
    );
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});
