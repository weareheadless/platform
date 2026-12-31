import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import ContentPage from "@/app/c/[customerId]/cms/page";
import AutopilotPage from "@/app/c/[customerId]/autopilot/page";
import ConnectSitePage from "@/app/c/[customerId]/site/connect/page";
import { readAction, readActions } from "@/lib/autopilot-log";
import { GET } from "@/app/c/[customerId]/editor/route";
import { SiteChoice } from "@/components/site-choice";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const mocks = vi.hoisted(() => ({ db: vi.fn(), requireAccess: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (location: string) => { throw Object.assign(new Error("redirect"), { location }); },
  notFound: () => { throw new Error("not found"); },
}));
vi.mock("@/lib/auth", () => ({ requireAccess: mocks.requireAccess }));
vi.mock("@/lib/db", async (original) => ({
  ...await original<typeof import("@/lib/db")>(),
  db: mocks.db,
}));

const customerId = "business-a";
const otherCustomerId = "business-b";
const origin = "https://dashboard.example.test";
const account = `/c/${customerId}`;
let fixture: ReturnType<typeof testDatabase>;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("React", React);
  fixture = testDatabase();
  seedCustomer(fixture.sqlite, customerId);
  seedCustomer(fixture.sqlite, otherCustomerId);
  mocks.db.mockResolvedValue(fixture.database);
  mocks.requireAccess.mockResolvedValue({});
});

afterEach(() => {
  fixture.sqlite.close();
  vi.unstubAllGlobals();
});

function site(id: string, { customer = customerId, status = "ready", created = "2026-12-01T00:00:00Z" } = {}) {
  fixture.sqlite.prepare("INSERT INTO sites (id, customer_id, url, status, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(id, customer, `https://${id}.example.test`, status, created);
}

function params(customer = customerId) {
  return { params: Promise.resolve({ customerId: customer }) };
}

function cms(siteId?: string | string[], customer = customerId) {
  return ContentPage({ ...params(customer), searchParams: Promise.resolve({ siteId }) });
}

function editor(query = "", customer = customerId) {
  return GET(new Request(`${origin}/c/${customer}/editor${query}`), params(customer));
}

function expectRedirect(response: Response, path: string) {
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe(`${origin}${path}`);
}

describe("account Content and editor site selection", () => {
  it("lists existing websites at onboarding without treating one as the account default", async () => {
    site("older");
    site("newer");
    site("foreign", { customer: otherCustomerId });
    const html = renderToStaticMarkup(await ConnectSitePage({ ...params(), searchParams: Promise.resolve({}) }));
    expect(html).toContain("/site/older/edit");
    expect(html).toContain("/site/newer/edit");
    expect(html).not.toContain("foreign");
    expect(html).not.toContain("clientSecret");
  });

  it("filters automation before the limit, fences steps and keeps account-wide actions separate", async () => {
    site("older");
    site("newer");
    fixture.sqlite.prepare("INSERT INTO tenant_provisioning (customer_id,step,state,updated_at) VALUES (?, 'crawlseo_project', 'done', '2026-12-01')").run(customerId);
    const run = fixture.sqlite.prepare("INSERT INTO idea_runs (id,customer_id,site_id,opportunity_id,title,verdict) VALUES (?,?,?,'idea',?,'refused')");
    run.run("old", customerId, "older", "Selected action");
    run.run("new", customerId, "newer", "Sibling action");
    const step = fixture.sqlite.prepare("INSERT INTO autopilot_steps (id,run_id,customer_id,site_id,kind,detail) VALUES (?,'old',?,?,'checked',?)");
    step.run("valid", customerId, "older", "Selected step");
    step.run("sibling", customerId, "newer", "Sibling step");
    step.run("foreign", otherCustomerId, "older", "Foreign step");
    expect((await readActions(fixture.database, customerId, 1, "older")).map(row => row.id)).toEqual(["old"]);
    const detail = await readAction(fixture.database, customerId, "idea", "older");
    expect(detail?.id).toBe("old");
    expect(detail?.steps?.map(step => step.detail)).toEqual(["Selected step"]);
    expect(await readAction(fixture.database, otherCustomerId, "idea", "older")).toBeNull();
    const history = async (siteId: string | string[]) => renderToStaticMarkup(await AutopilotPage({
      ...params(), searchParams: Promise.resolve({ siteId, ran: "verified" }),
    }));
    const html = await history("older");
    expect(html).toContain("Selected action");
    expect(html).toContain("Selected step");
    expect(html).not.toMatch(/Sibling|Foreign|Run it now|It made the change/);
    expect(html).toContain("/autopilot?siteId=older&amp;filter=failed");
    expect(html).toContain("/opportunities/idea?marketingSite=older");
    for (const id of ["", "older ", "foreign", ["older", "older"]]) {
      const refused = await history(id);
      expect(refused).toContain("Choose a website");
      expect(refused).not.toMatch(/Selected action|Sibling action|Run it now/);
    }
  });

  it("opens the exact older site rather than the newest site", async () => {
    site("older");
    site("newer", { created: "2026-12-02T00:00:00Z" });
    await expect(cms("older")).rejects.toMatchObject({ location: `${account}/site/older/cms` });
    expectRedirect(await editor("?siteId=older&other=ignore"), `${account}/site/older/editor`);
    expect(mocks.requireAccess.mock.calls).toEqual([[customerId], [customerId]]);
  });

  it("opens the sole owned site only when there is no explicit selection", async () => {
    site("only");
    site("foreign", { customer: otherCustomerId });
    await expect(ContentPage(params())).rejects.toMatchObject({ location: `${account}/site/only/cms` });
    expectRedirect(await editor(), `${account}/site/only/editor`);
  });

  it.each([
    { label: "foreign", raw: "siteId=foreign", siteId: "foreign" },
    { label: "empty", raw: "siteId=", siteId: "" },
    { label: "padded", raw: "siteId=+only+", siteId: " only " },
    { label: "repeated", raw: "siteId=only&siteId=only", siteId: ["only", "only"] },
  ])("refuses a $label selection even with a sole owned site", async ({ raw, siteId }) => {
    site("only");
    site("foreign", { customer: otherCustomerId });
    const response = await editor(`?${raw}&other=ignore`);
    expectRedirect(response, `${account}/cms?${raw}`);
    const inputs = new URL(response.headers.get("location")!).searchParams.getAll("siteId");
    const forwarded = inputs.length > 1 ? inputs : inputs[0];
    expect(forwarded).toEqual(siteId);
    expect(await cms(forwarded)).toMatchObject({
      type: SiteChoice,
      props: { customerId, section: "cms", sites: [expect.objectContaining({ id: "only" })] },
    });
  });

  it("offers only owned websites when no site is selected on a multi-site account", async () => {
    site("older");
    site("building", { status: "creating", created: "2026-12-02T00:00:00Z" });
    site("foreign", { customer: otherCustomerId });
    expectRedirect(await editor("?other=ignore"), `${account}/cms`);
    expect(await cms()).toMatchObject({
      type: SiteChoice,
      props: { customerId, section: "cms", sites: [
        expect.objectContaining({ id: "older" }),
        expect.objectContaining({ id: "building", status: "creating" }),
      ] },
    });
  });

  it("keeps the existing response for an explicitly selected site that is not ready", async () => {
    site("building", { status: "creating" });
    site("ready");
    await expect(cms("building")).rejects.toMatchObject({ location: `${account}/site/building/cms` });
    expectRedirect(await editor("?siteId=building"), `${account}/opportunities`);
  });

  it("preserves the empty state for a site-free account without a selection", async () => {
    site("foreign", { customer: otherCustomerId });
    expect(renderToStaticMarkup(await cms())).toContain(`${account}/site/new`);
    expectRedirect(await editor(), `${account}/opportunities`);
    expectRedirect(await editor("?siteId=foreign"), `${account}/cms?siteId=foreign`);
    await expect(cms("foreign")).rejects.toThrow("not found");
  });

  it("preserves unscoped operator flows without loading site inventory", async () => {
    expect(renderToStaticMarkup(await cms(["only", "only"], "all"))).toContain("Choose a customer to see their content.");
    expectRedirect(await editor("?siteId=only", "all"), "/c/all/opportunities");
    expect(mocks.requireAccess.mock.calls).toEqual([["all"], ["all"]]);
    expect(mocks.db).not.toHaveBeenCalled();
  });
});
