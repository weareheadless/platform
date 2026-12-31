import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import CustomerIndex from "@/app/c/[customerId]/page";
import FeedPage from "@/app/c/[customerId]/feed/page";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const mocks = vi.hoisted(() => ({
  db: vi.fn(),
  requireAccess: vi.fn(),
  renderLiveToday: vi.fn(),
  yourSite: vi.fn(),
  readDesigns: vi.fn(),
  readAttention: vi.fn(),
  readCustomers: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  redirect: (location: string) => { throw Object.assign(new Error("redirect"), { location }); },
  notFound: () => { throw new Error("not found"); },
}));
vi.mock("@/lib/auth", () => ({ requireAccess: mocks.requireAccess }));
vi.mock("@/lib/db", async (original) => ({
  ...await original<typeof import("@/lib/db")>(),
  db: mocks.db,
}));
vi.mock("@/lib/sites", async (original) => ({
  ...await original<typeof import("@/lib/sites")>(),
  readDesigns: mocks.readDesigns,
}));
vi.mock("@/lib/views", () => ({ readAttention: mocks.readAttention, readCustomers: mocks.readCustomers }));
vi.mock("@/components/owner-today", () => ({ renderLiveToday: mocks.renderLiveToday }));
vi.mock("@/components/your-site", () => ({ YourSite: mocks.yourSite }));
vi.mock("@/components/customer-directory", () => ({ CustomerDirectory: () => null }));

const owner = "business-a";
const foreign = "business-b";
const session = { sub: "viewer", customerId: owner };
type Query = Record<string, string | string[] | undefined>;

function route(query: Query = {}, customerId = owner) {
  return { params: Promise.resolve({ customerId }), searchParams: Promise.resolve(query) };
}

describe("business root redirect", () => {
  it.each([
    [undefined, ""],
    ["site/a&b", "?siteId=site%2Fa%26b"],
    ["", "?siteId="],
    [["site-a", "", "site-a"], "?siteId=site-a&siteId=&siteId=site-a"],
  ] as const)("preserves siteId %j and nothing else", async (siteId, suffix) => {
    await expect(CustomerIndex(route({
      siteId: typeof siteId === "string" || siteId === undefined ? siteId : [...siteId],
      filter: "numbers",
      marketingSite: "site-b",
    }))).rejects.toMatchObject({ location: `/c/${owner}/feed${suffix}` });
  });

  it("keeps the operator root unscoped", async () => {
    await expect(CustomerIndex(route({ siteId: "site-a" }, "all")))
      .rejects.toMatchObject({ location: "/c/all/feed" });
  });
});

describe("Today route site selection", () => {
  let fixture: ReturnType<typeof testDatabase>;

  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal("React", React);
    fixture = testDatabase();
    seedCustomer(fixture.sqlite, owner);
    seedCustomer(fixture.sqlite, foreign);
    mocks.db.mockResolvedValue(fixture.database);
    mocks.requireAccess.mockResolvedValue(session);
    mocks.renderLiveToday.mockResolvedValue(<p>Today data</p>);
    mocks.yourSite.mockReturnValue(<p>Onboarding</p>);
    mocks.readDesigns.mockResolvedValue({});
  });

  afterEach(() => {
    fixture.sqlite.close();
    vi.unstubAllGlobals();
  });

  function site(id: string, status = "ready", customerId = owner, created = "2026-12-01T00:00:00Z") {
    fixture.sqlite.prepare("INSERT INTO sites (id, customer_id, url, status, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(id, customerId, `https://${id}.example.test`, status, created);
  }

  function expectNoTodayOrOnboarding() {
    expect(mocks.renderLiveToday).not.toHaveBeenCalled();
    expect(mocks.yourSite).not.toHaveBeenCalled();
    expect(mocks.readDesigns).not.toHaveBeenCalled();
  }

  it("opens the selected older site and preserves Today filters and action notices", async () => {
    site("older");
    site("newer", "ready", owner, "2026-12-02T00:00:00Z");
    const query = {
      siteId: "older", filter: "numbers", actionItem: "item", actionResult: "applied",
      actionState: "done", newsletterGroup: "week", newsletterResult: "picked",
      newsletterState: "ready", write: "unavailable", code: "finding-missing",
    };
    expect(renderToStaticMarkup(await FeedPage(route(query)))).toContain("Today data");
    expect(mocks.requireAccess).toHaveBeenCalledWith(owner);
    expect(mocks.renderLiveToday).toHaveBeenCalledExactlyOnceWith({
      database: fixture.database, session, customerId: owner, site: expect.objectContaining({ id: "older" }), query,
    });
  });

  it.each([
    ["missing on a multi-site business", undefined],
    ["unknown", "unknown"],
    ["foreign", "foreign"],
    ["empty", ""],
    ["whitespace-only", " "],
    ["padded", " ready "],
    ["repeated", ["ready", "ready"]],
  ] satisfies [string, Query["siteId"]][])("refuses %s selection before any detail reads", async (_reason, siteId) => {
    site("ready");
    site("provisioning", "creating"); // Both count: Today offers every site shown in the switcher.
    site("foreign", "ready", foreign);
    const prepare = vi.spyOn(fixture.database, "prepare");
    const html = renderToStaticMarkup(await FeedPage(route({ siteId, actionItem: "old-receipt" })));
    expect(html).toContain("Choose a website");
    expect(html).toContain(`href="/c/${owner}/feed?siteId=ready"`);
    expect(html).toContain(`href="/c/${owner}/feed?siteId=provisioning"`);
    expect(html).not.toMatch(/foreign|old-receipt/);
    expect(prepare).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("FROM sites s JOIN customers c"));
    expectNoTodayOrOnboarding();
  });

  it("does not fall back to a sibling or onboarding if the selected site disappears", async () => {
    site("selected");
    site("sibling");
    const prepare = fixture.database.prepare.bind(fixture.database);
    const reads = vi.spyOn(fixture.database, "prepare").mockImplementation((sql) => {
      if (sql.includes("FROM sites WHERE id")) {
        fixture.sqlite.prepare("DELETE FROM sites WHERE id = ?").run("selected");
      }
      return prepare(sql);
    });
    await expect(FeedPage(route({ siteId: "selected" }))).rejects.toThrow("not found");
    expect(reads).toHaveBeenCalledTimes(2);
    expectNoTodayOrOnboarding();
  });

  it("defaults to a sole ready site", async () => {
    site("only");
    await FeedPage(route());
    expect(mocks.renderLiveToday).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      site: expect.objectContaining({ id: "only" }),
    }));
  });

  it.each([undefined, "building"])("keeps single-site provisioning with siteId %j", async (siteId) => {
    site("building", "creating");
    expect(renderToStaticMarkup(await FeedPage(route({ siteId })))).toContain("Onboarding");
    expect(mocks.yourSite.mock.calls[0]?.[0].site).toMatchObject({ id: "building" });
    expect(mocks.renderLiveToday).not.toHaveBeenCalled();
  });

  it("offers onboarding only for a genuine zero-site business without a selection", async () => {
    site("foreign", "ready", foreign);
    await expect(FeedPage(route({ siteId: "foreign" }))).rejects.toThrow("not found");
    expectNoTodayOrOnboarding();
    expect(renderToStaticMarkup(await FeedPage(route()))).toContain("Onboarding");
    expect(mocks.yourSite.mock.calls[0]?.[0].site).toBeNull();
  });

  it("does not show a retired business's site or treat it as a new business", async () => {
    site("retired-site");
    fixture.sqlite.prepare("UPDATE customers SET status = 'retired' WHERE id = ?").run(owner);
    await expect(FeedPage(route({ siteId: "retired-site" }))).rejects.toThrow("not found");
    await expect(FeedPage(route())).rejects.toThrow("not found");
    expectNoTodayOrOnboarding();
  });

  it("keeps the operator attention feed independent of site selection", async () => {
    mocks.requireAccess.mockResolvedValue({ sub: "operator", role: "operator" });
    mocks.readAttention.mockResolvedValue([]);
    mocks.readCustomers.mockResolvedValue([]);
    const prepare = vi.spyOn(fixture.database, "prepare");
    expect(renderToStaticMarkup(await FeedPage(route({ siteId: ["a", "b"] }, "all")))).toContain("Needs us");
    expect(mocks.requireAccess).toHaveBeenCalledWith("all");
    expect(mocks.readAttention).toHaveBeenCalledExactlyOnceWith(fixture.database, null);
    expect(mocks.readCustomers).toHaveBeenCalledExactlyOnceWith(fixture.database);
    expect(prepare).not.toHaveBeenCalled();
    expectNoTodayOrOnboarding();
  });
});
