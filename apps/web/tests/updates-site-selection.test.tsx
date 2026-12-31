import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import UpdatesPage from "@/app/c/[customerId]/updates/page";
import type { ComponentProps } from "react";
import type { MarketResearch } from "@/components/market-research";
import { saveRating } from "@/lib/ratings";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const mocks = vi.hoisted(() => ({
  db: vi.fn(),
  requireAccess: vi.fn(),
  loadFeed: vi.fn(),
  marketPage: vi.fn(),
  marketResearch: vi.fn((_props: ComponentProps<typeof MarketResearch>) => null),
}));

vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not found"); } }));
vi.mock("@/lib/auth", () => ({ requireAccess: mocks.requireAccess }));
vi.mock("@/lib/db", async (original) => ({ ...await original<typeof import("@/lib/db")>(), db: mocks.db }));
vi.mock("@/lib/feed-load", () => ({ loadFeed: mocks.loadFeed }));
vi.mock("@/app/c/[customerId]/updates/market-page", () => ({ marketPage: mocks.marketPage }));
vi.mock("@/components/market-research", () => ({ MarketResearch: mocks.marketResearch }));

const owner = "business-a";
const foreign = "business-b";
const first = { items: [], total: 0, nextCursor: null, notConfigured: false, failed: false };
type Query = Record<string, string | string[] | undefined>;

function route(query: Query = {}, customerId = owner) {
  return { params: Promise.resolve({ customerId }), searchParams: Promise.resolve(query) };
}

describe("Updates route site selection", () => {
  let fixture: ReturnType<typeof testDatabase>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("React", React);
    fixture = testDatabase();
    seedCustomer(fixture.sqlite, owner);
    seedCustomer(fixture.sqlite, foreign);
    mocks.db.mockResolvedValue(fixture.database);
    mocks.marketPage.mockResolvedValue(first);
    mocks.loadFeed.mockResolvedValue({ entries: [], crawlseoError: null, researchFailed: false });
  });

  afterEach(() => {
    fixture.sqlite.close();
    vi.unstubAllGlobals();
  });

  function site(id: string, customerId = owner, created = "2026-12-01T00:00:00Z") {
    fixture.sqlite.prepare("INSERT INTO sites (id, customer_id, url, status, created_at) VALUES (?, ?, ?, 'ready', ?)")
      .run(id, customerId, `https://${id}.example.test`, created);
  }

  it.each([
    ["missing among siblings", {}],
    ["unknown", { siteId: "unknown" }],
    ["foreign", { siteId: "foreign" }],
    ["empty despite a legacy selection", { siteId: "", marketingSite: "older" }],
    ["padded", { siteId: " older " }],
    ["repeated", { siteId: ["older", "older"], marketingSite: "older" }],
    ["foreign legacy", { marketingSite: "foreign" }],
    ["repeated legacy", { marketingSite: ["older", "newer"] }],
  ] satisfies [string, Query][])("asks for an owned choice when the selection is %s", async (_reason, query) => {
    site("older");
    site("newer");
    site("foreign", foreign);
    const prepare = vi.spyOn(fixture.database, "prepare");
    const html = renderToStaticMarkup(await UpdatesPage(route(query)));
    expect(html).toContain("Choose a website");
    for (const id of ["older", "newer"]) expect(html).toContain(`href="/c/${owner}/updates?siteId=${id}"`);
    expect(html).not.toContain("foreign");
    expect(prepare).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("FROM sites s JOIN customers c"));
    expect(mocks.loadFeed).not.toHaveBeenCalled();
    expect(mocks.marketPage).not.toHaveBeenCalled();
  });

  it("loads activity for the explicit older site, not the newer site or legacy parameter", async () => {
    site("older");
    site("newer", owner, "2026-12-02T00:00:00Z");
    const html = renderToStaticMarkup(await UpdatesPage(route({ kind: "activity", siteId: "older", marketingSite: "newer" })));
    expect(mocks.requireAccess).toHaveBeenCalledWith(owner);
    expect(mocks.loadFeed).toHaveBeenCalledExactlyOnceWith(fixture.database, owner, expect.objectContaining({ id: "older" }), { briefs: 0 });
    expect(mocks.marketPage).not.toHaveBeenCalled();
    expect(html).toContain(`href="/c/${owner}/updates?kind=search&amp;siteId=older"`);
  });

  it("uses a legacy selection for site ratings without narrowing market evidence", async () => {
    site("older");
    site("newer", owner, "2026-12-02T00:00:00Z");
    await saveRating(fixture.database, "older", "shared-finding", "relevant", null);
    await saveRating(fixture.database, "newer", "shared-finding", "ignored", null);

    for (const [query, id, rating] of [
      [{ marketingSite: "older" }, "older", "relevant"],
      [{ siteId: "newer", marketingSite: "older" }, "newer", "ignored"],
    ] as const) {
      mocks.marketPage.mockClear();
      renderToStaticMarkup(await UpdatesPage(route({ ...query, kind: "research", write: "unavailable" })));
      expect(mocks.marketPage).toHaveBeenCalledExactlyOnceWith(fixture.database, owner);
      expect(mocks.marketResearch.mock.lastCall?.[0]).toMatchObject({
        siteId: id, first, ratings: [{ findingId: "shared-finding", rating }], writeFailed: true,
      });
    }
    expect(mocks.loadFeed).not.toHaveBeenCalled();
  });

  it("defaults to a sole site but does not replace a bad explicit selection", async () => {
    site("only");
    expect(renderToStaticMarkup(await UpdatesPage(route({ siteId: "unknown" })))).toContain("Choose a website");
    expect(mocks.marketPage).not.toHaveBeenCalled();
    renderToStaticMarkup(await UpdatesPage(route()));
    expect(mocks.marketResearch.mock.lastCall?.[0].siteId).toBe("only");
  });

  it("keeps the first-site experience without reading activity, research or ratings", async () => {
    const prepare = vi.spyOn(fixture.database, "prepare");
    const html = renderToStaticMarkup(await UpdatesPage(route()));
    expect(html).toContain("A site comes first.");
    expect(html).toContain(`href="/c/${owner}/site/new"`);
    expect(prepare).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("FROM sites s JOIN customers c"));
    expect(mocks.marketPage).not.toHaveBeenCalled();
    expect(mocks.loadFeed).not.toHaveBeenCalled();
  });
});
