import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import AccountLeadsPage from "@/app/c/[customerId]/leads/page";
import WebsiteTab from "@/app/c/[customerId]/website/page";
import { SiteChoice } from "@/components/site-choice";
import { YourSite } from "@/components/your-site";
import { seedBinding, seedCustomer, testDatabase } from "./fixtures/fake-d1";

const mocks = vi.hoisted(() => ({ db: vi.fn(), requireAccess: vi.fn(), readDesigns: vi.fn() }));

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
vi.mock("@/components/site-choice", () => ({ SiteChoice: () => null }));
vi.mock("@/components/your-site", () => ({ YourSite: () => <p>First-site onboarding</p> }));

const customerId = "business-a";
const otherCustomerId = "business-b";
type SiteParam = string | string[] | undefined;

function route(siteId?: SiteParam, customer = customerId) {
  return { params: Promise.resolve({ customerId: customer }), searchParams: Promise.resolve({ siteId }) };
}

let fixture: ReturnType<typeof testDatabase>;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("React", React);
  fixture = testDatabase();
  seedCustomer(fixture.sqlite, customerId);
  seedCustomer(fixture.sqlite, otherCustomerId);
  mocks.db.mockResolvedValue(fixture.database);
  mocks.requireAccess.mockResolvedValue({});
  mocks.readDesigns.mockResolvedValue({});
});

afterEach(() => {
  fixture.sqlite.close();
  vi.unstubAllGlobals();
});

function site(id: string, { customer = customerId, status = "ready", created = "2026-12-01T00:00:00Z" } = {}) {
  fixture.sqlite.prepare("INSERT INTO sites (id, customer_id, url, status, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(id, customer, `https://${encodeURIComponent(id)}.example.test`, status, created);
}

describe.each([
  { section: "website", page: WebsiteTab, destination: "edit" },
  { section: "leads", page: AccountLeadsPage, destination: "leads" },
])("$section account site resolver", ({ section, page, destination }) => {
  it("redirects to the exact selected older site instead of the newest site", async () => {
    site("older");
    site("newer", { created: "2026-12-02T00:00:00Z" });
    await expect(page(route("older"))).rejects.toMatchObject({ location: `/c/${customerId}/site/older/${destination}` });
    expect(mocks.requireAccess).toHaveBeenCalledExactlyOnceWith(customerId);
  });

  it("redirects a sole eligible site when searchParams are absent", async () => {
    site("building", { status: "creating" });
    site("foreign", { customer: otherCustomerId });
    await expect(page({ params: Promise.resolve({ customerId }) }))
      .rejects.toMatchObject({ location: `/c/${customerId}/site/building/${destination}` });
  });

  it.each([
    ["missing", undefined],
    ["unknown", "unknown"],
    ["foreign", "foreign"],
    ["empty", ""],
    ["padded", " ready "],
    ["repeated", ["ready", "ready"]],
  ] satisfies [string, SiteParam][])("offers only owned switcher sites for a %s siteId", async (_reason, siteId) => {
    site("ready");
    site("building", { status: "creating", created: "2026-12-02T00:00:00Z" });
    site("foreign", { customer: otherCustomerId });
    expect(await page(route(siteId))).toMatchObject({
      type: SiteChoice,
      props: {
        customerId, section,
        sites: [expect.objectContaining({ id: "ready" }), expect.objectContaining({ id: "building" })],
      },
    });
  });

  it("does not redirect to the sole site after an invalid explicit selection", async () => {
    site("only");
    expect(await page(route("unknown"))).toMatchObject({
      type: SiteChoice, props: { customerId, section, sites: [expect.objectContaining({ id: "only" })] },
    });
  });

  it("offers first-site onboarding only when a real zero-site account has no selection", async () => {
    site("foreign", { customer: otherCustomerId });
    await expect(page(route("foreign"))).rejects.toThrow("not found");
    await expect(page(route(undefined, "unknown-business"))).rejects.toThrow("not found");
    expect(renderToStaticMarkup(await page(route()))).toContain("First-site onboarding");
  });

  it("keeps the operator screen unscoped", async () => {
    expect(renderToStaticMarkup(await page(route(["a", "b"], "all")))).toContain("Choose a customer at the top");
    expect(mocks.requireAccess).toHaveBeenCalledExactlyOnceWith("all");
    expect(mocks.db).not.toHaveBeenCalled();
  });
});

it.each(["wix_site", "platform"])("preserves Website's %s externally managed fallback", async (system) => {
  seedBinding(fixture.sqlite, customerId, system, "external-site");
  const html = renderToStaticMarkup(await WebsiteTab(route()));
  expect(html).toContain("This site is managed elsewhere");
  expect(html).toContain(`/c/${customerId}/site/connect`);
  expect(html).not.toContain("First-site onboarding");
  await expect(WebsiteTab(route("unknown"))).rejects.toThrow("not found");
});

it("keeps the account name and available designs on Leads onboarding", async () => {
  expect(await AccountLeadsPage(route())).toMatchObject({
    type: YourSite,
    props: { customerId, customerName: `Fixture ${customerId}`, site: null, designs: {} },
  });
});
