import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  renderedAction: vi.fn(),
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
  ActionButton: ({ action, label }: { action: () => Promise<void>; label: string }) => {
    mocks.renderedAction(label, action);
    return <form action={action}><button type="submit">{label}</button></form>;
  },
}));
vi.mock("@/components/seo-preview", () => ({
  SeoPreview: ({ detailHref }: { detailHref: string }) => <a href={detailHref}>Preview idea</a>,
}));
vi.mock("@/components/seo-board", () => ({
  SeoRow: ({ row, focusHref, detailHref }: { row: { title: string }; focusHref: string; detailHref: string }) =>
    <div><a href={focusHref}>{row.title}</a><a href={detailHref}>Open idea</a></div>,
}));

import { SeoPlanBoard } from "@/components/seo-plan-board";
import { CrawlSeoHttpError } from "@/lib/crawlseo";
import type {
  CrawlseoPlanBoardCard,
  CrawlseoPlanBoardItem,
  CrawlseoPlanItemView,
} from "@/lib/crawlseo";
import SeoPage from "@/app/c/[customerId]/seo/page";
import { decidePlanItemAction } from "@/app/c/[customerId]/seo/plan-actions";
import { seedCrawlseo, seedCustomer, testDatabase } from "./fixtures/fake-d1";

type Board = Parameters<typeof SeoPlanBoard>[0]["board"];
type Query = Awaited<Parameters<typeof SeoPage>[0]["searchParams"]>;
const customerId = "fixture-account";
const projectRef = `platform:${customerId}`;
const planSite = { siteId: "site-1", siteRef: `${projectRef}:site-1` };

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

async function renderPage(query: Query = {}) {
  return renderToStaticMarkup(
    await SeoPage({ params: Promise.resolve({ customerId }), searchParams: Promise.resolve(query) }),
  );
}

let state: ReturnType<typeof testDatabase>;

function addSite(siteId: string, date = "2026-12-01", owner = customerId) {
  state.sqlite.prepare("INSERT INTO sites (id, customer_id, url, status, created_at) VALUES (?, ?, ?, 'ready', ?)")
    .run(siteId, owner, `https://${siteId}.example.test`, date);
}

beforeEach(() => {
  vi.resetAllMocks();
  state = testDatabase();
  seedCustomer(state.sqlite, customerId);
  seedCrawlseo(state.sqlite, customerId, [planSite.siteId]);
  addSite(planSite.siteId);
  mocks.access.mockResolvedValue({ sub: "owner-1", role: "customer", customerId, name: "Owner Name" });
  mocks.readPlanBoard.mockResolvedValue({ siteId: "site_1", domain: "example.test", retiredAt: null, board: fixtureBoard() });
  mocks.listOpportunities.mockResolvedValue({ total: 0, items: [], nextCursor: null });
  mocks.readBrief.mockResolvedValue(null);
  mocks.decidePlanItem.mockResolvedValue({ ok: true, item: { id: "item-1", key: "k", status: "accepted", decidedBy: "Owner Name", decidedAt: "2026-12-24T00:00:00.000Z" } });
  mocks.redirect.mockImplementation((url: string) => {
    throw new Error(`redirect:${url}`);
  });
});

afterEach(() => state.sqlite.close());

describe("SEO plan board", () => {
  it("shows an empty board for a project awaiting its first site", async () => {
    state.sqlite.prepare("DELETE FROM sites").run();
    state.sqlite.prepare("DELETE FROM tenant_provisioning WHERE step LIKE 'crawlseo_site:%'").run();
    mocks.readPlanBoard.mockRejectedValueOnce(new CrawlSeoHttpError(404, "/internal/path"));
    const html = await renderPage();
    expect(mocks.readPlanBoard).toHaveBeenCalledWith(projectRef);
    expect(html).toContain("No CrawlSEO site is connected");
    expect(html).not.toContain("Try again");
    expect(html).not.toContain("/internal/path");
  });

  it("renders a legacy project board read-only, and never posts an unpinned legacy decision", async () => {
    state.sqlite.prepare("DELETE FROM sites").run();
    state.sqlite.prepare("DELETE FROM tenant_provisioning WHERE step LIKE 'crawlseo_site:%'").run();
    expect(await renderPage()).toContain("This project plan is read-only.");
    expect(mocks.readPlanBoard).toHaveBeenCalledExactlyOnceWith(projectRef);
    expect(mocks.renderedAction).not.toHaveBeenCalled();
    addSite("new");
    seedCrawlseo(state.sqlite, customerId, ["new"]);
    // An old client cannot turn a project board decision into one for the new sole website.
    await expect(decidePlanItemAction(customerId, null as never, "item-1", "accepted"))
      .rejects.toThrow("redirect:/c/fixture-account/seo?plan_notice=no-site");
    expect(mocks.decidePlanItem).not.toHaveBeenCalled();
  });

  it("does not treat a website hidden from the switcher as a zero-website project", async () => {
    state.sqlite.prepare("UPDATE customers SET status = 'retired' WHERE id = ?").run(customerId);
    state.sqlite.prepare("DELETE FROM tenant_provisioning WHERE step LIKE 'crawlseo_site:%'").run();
    await renderPage();
    expect(mocks.readPlanBoard).not.toHaveBeenCalled();
  });

  it("does not follow an orphaned named registration after the last website is deleted", async () => {
    state.sqlite.prepare("DELETE FROM sites").run();
    await renderPage();
    expect(mocks.readPlanBoard).not.toHaveBeenCalled();
  });

  it.each([404, 503])("keeps registered site errors visible without exposing internal paths (%i)", async status => {
    mocks.readPlanBoard.mockRejectedValueOnce(new CrawlSeoHttpError(status, "/internal/path"));
    const html = await renderPage();
    expect(html).toContain("load your plan board");
    expect(html).not.toContain("/internal/path");
  });
  it("renders CrawlSEO's board in its order and plain words, with accept and dismiss actions", () => {
    const board = fixtureBoard();
    const html = renderToStaticMarkup(<SeoPlanBoard customerId={customerId} board={board} planSite={planSite} />);
    expect(html).toContain("Board");
    expect(html).toContain("This month");
    expect(html).toContain("First job title");
    expect(html).toContain("Second job title");
    expect(html).toContain("Rest job title");
    expect(html).toContain("Finished job title");
    expect(html).toContain("Outside the plan");
    expect(html.indexOf("First job title")).toBeLessThan(html.indexOf("Second job title"));
    expect(html.indexOf("Second job title")).toBeLessThan(html.indexOf("Rest of the board"));
    expect(html).toContain("Ranks in search");
    expect(html).toContain("What to do:");
    expect(html).toContain("Done when none of these pages are left as ranking problems.");
    expect(html).toContain("Now: 2 · When added: 2 · What is counted: Pages not ranking yet");
    expect(html).toContain("Travellers looking for a hospital.");
    expect(html).toContain("Accept");
    expect(html).toContain("Dismiss");
    expect(html).toContain("Details for agents");
  });

  it("shows the no-story prompt pointing to WAH Settings", () => {
    const html = renderToStaticMarkup(
      <SeoPlanBoard
        customerId={customerId}
        planSite={planSite}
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
    expect(html).toContain('href="/c/fixture-account/settings?siteId=site-1#brandscript-heading"');
    expect(html).toContain("Open WAH Settings: Your customers and story");
  });

  it("renders the board on the SEO page for the tenant's site ref", async () => {
    const html = await renderPage();
    expect(mocks.readPlanBoard).toHaveBeenCalledExactlyOnceWith(planSite.siteRef);
    expect(html).toContain("First job title");
    expect(html).toContain("Second job title");
    expect(html.indexOf("First job title")).toBeLessThan(html.indexOf("Second job title"));
  });

  it.each([{ marketingSite: "site-1" }, { siteId: "site-1", marketingSite: "newer" }])(
    "pins the older selected sibling and preserves scope in links (%j)", async query => {
      addSite("newer", "2026-12-02");
      seedCrawlseo(state.sqlite, customerId, ["newer"]);
      mocks.listOpportunities.mockResolvedValue({
        total: 1, items: [{ id: "idea", title: "Project finding", type: "technical", status: "detected" }], nextCursor: "next",
      });
      const html = await renderPage(query);
      expect(mocks.readPlanBoard).toHaveBeenCalledExactlyOnceWith(planSite.siteRef);
      expect(mocks.listOpportunities).toHaveBeenCalledWith(projectRef, expect.anything());
      expect(mocks.readBrief).toHaveBeenCalledWith(projectRef, "idea");
      expect(html).toContain("Plan for https://site-1.example.test");
      expect(html).toContain("Project-wide recommendations");
      for (const query of ["view=ready", "focus=idea", "cursor=next", "sort="]) {
        expect(html).toContain(`/seo?marketingSite=site-1&amp;${query}`);
      }
      expect(html.match(/\/opportunities\/idea\?marketingSite=site-1&amp;kind=technical/g)).toHaveLength(2);
      const accept = mocks.renderedAction.mock.calls.find(([label]) => label === "Accept")![1];
      const outsideDismiss = mocks.renderedAction.mock.calls.filter(([label]) => label === "Dismiss").at(-1)![1];
      await accept();
      await outsideDismiss();
      expect(mocks.decidePlanItem.mock.calls).toEqual([
        [planSite.siteRef, "id-not_ranking:job:first", "accepted", "Owner Name"],
        [planSite.siteRef, "id-off_story:https://example.test/hospitals", "dismissed", "Owner Name"],
      ]);
      expect(mocks.revalidatePath).toHaveBeenCalledWith("/c/fixture-account/seo");
    },
  );

  it.each([
    {}, { siteId: "foreign" }, { siteId: "", marketingSite: "site-1" }, { siteId: "site-1 " },
    { siteId: ["site-1", "site-1"] }, { marketingSite: ["site-1", "newer"] },
  ])("shows owned choices without reading CrawlSEO on an invalid or ambiguous request (%j)", async query => {
    addSite("newer");
    seedCustomer(state.sqlite, "other-account");
    addSite("foreign", "2026-12-02", "other-account");
    const html = await renderPage(query);
    expect(html).toContain("Choose a website");
    expect(html).toContain("/seo?siteId=site-1");
    expect(html).toContain("/seo?siteId=newer");
    expect(html).not.toContain("foreign");
    for (const call of [mocks.readPlanBoard, mocks.listOpportunities, mocks.readBrief, mocks.renderedAction]) {
      expect(call).not.toHaveBeenCalled();
    }
  });

  it("does not use a legacy project board for an explicit selection with no websites", async () => {
    state.sqlite.prepare("DELETE FROM sites").run();
    state.sqlite.prepare("DELETE FROM tenant_provisioning WHERE step LIKE 'crawlseo_site:%'").run();
    expect(await renderPage({ marketingSite: planSite.siteId })).toContain("Choose a website");
    expect(mocks.readPlanBoard).not.toHaveBeenCalled();
    expect(mocks.listOpportunities).not.toHaveBeenCalled();
  });

  it.each([false, true])("requires completed registration for the selected website (registered sibling: %s)", async sibling => {
    state.sqlite.prepare("UPDATE tenant_provisioning SET state = 'pending' WHERE step LIKE 'crawlseo_site:%'").run();
    if (sibling) {
      addSite("newer");
      seedCrawlseo(state.sqlite, customerId, ["newer"]);
    }
    expect(await renderPage(sibling ? { siteId: planSite.siteId } : {})).toContain("No CrawlSEO site is connected for this website");
    expect(mocks.readPlanBoard).not.toHaveBeenCalled();
    expect(mocks.renderedAction).not.toHaveBeenCalled();
    expect(mocks.listOpportunities).toHaveBeenCalledWith(projectRef, expect.anything());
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

  it.each(["deleted", "moved to another customer", "registration removed", "registration changed"])("refuses a rendered action when its website is %s", async change => {
    await renderPage();
    const accept = mocks.renderedAction.mock.calls.find(([label]) => label === "Accept")![1];
    if (change === "deleted") state.sqlite.prepare("DELETE FROM sites WHERE id = ?").run(planSite.siteId);
    if (change === "moved to another customer") {
      seedCustomer(state.sqlite, "other-account");
      state.sqlite.prepare("UPDATE sites SET customer_id = ? WHERE id = ?").run("other-account", planSite.siteId);
    }
    if (change === "registration removed") state.sqlite.prepare("DELETE FROM tenant_provisioning WHERE step = ?").run(`crawlseo_site:${planSite.siteId}`);
    if (change === "registration changed") {
      state.sqlite.prepare("UPDATE tenant_provisioning SET state = 'pending' WHERE step = ?").run(`crawlseo_site:${planSite.siteId}`);
      addSite("replacement");
      seedCrawlseo(state.sqlite, customerId, ["replacement"]);
    }
    await expect(accept()).rejects.toThrow("redirect:/c/fixture-account/seo?marketingSite=site-1&plan_notice=no-site");
    expect(mocks.decidePlanItem).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it.each([
    [null, "item-1", "accepted"],
    [{ ...planSite, siteId: "" }, "item-1", "accepted"],
    [{ ...planSite, siteId: ["site-1"] }, "item-1", "accepted"],
    [{ ...planSite, siteRef: projectRef }, "item-1", "accepted"],
    [{ ...planSite, siteRef: `${projectRef}:newer` }, "item-1", "accepted"],
    [planSite, " ", "accepted"],
    [planSite, "item-1", "done"],
  ])("refuses malformed or mismatched decision args (%j, %s, %s)", async (target, itemId, decision) => {
    await expect(decidePlanItemAction(customerId, target as never, itemId, decision as never))
      .rejects.toThrow("plan_notice=no-site");
    expect(mocks.decidePlanItem).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("redirects with a notice when CrawlSEO refuses the decision", async () => {
    mocks.decidePlanItem.mockRejectedValue(new Error("CrawlSEO refused"));
    await expect(decidePlanItemAction(customerId, planSite, "item-1", "accepted")).rejects.toThrow(
      "redirect:/c/fixture-account/seo?marketingSite=site-1&plan_notice=refused",
    );
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});
