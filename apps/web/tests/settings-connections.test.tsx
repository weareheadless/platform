import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const state = vi.hoisted(() => ({
  database: null as unknown,
  role: "customer",
  configured: vi.fn(async () => true),
  readContext: vi.fn(async (siteRef: string) => ({ audience: `Audience for ${siteRef}` })),
}));

vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/auth", () => ({ requireAccess: async () => ({ role: state.role }), readCustomerIdentity: async () => null }));
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
vi.mock("@/lib/crawlseo", () => ({ crawlseoConfigured: state.configured, readSiteContext: state.readContext }));
vi.mock("@/lib/owner-context", () => ({ readDraftBrandscript: async () => null }));
vi.mock("@/lib/plain", () => ({ LANES: {}, friendlySchedule: (value: string | null) => value }));
vi.mock("@/components/icon", () => ({ Icon: () => <span aria-hidden="true" /> }));
vi.mock("@/components/record-cta", () => ({ RecordCta: () => null }));
vi.mock("@/components/brandscript-form", () => ({ BrandscriptForm: () => null }));
vi.mock("@/components/profile-form", () => ({ ProfileForm: () => null }));

import SettingsPage from "@/app/c/[customerId]/settings/page";

const CUSTOMER = "connections-account";
const render = async (query?: Record<string, string | string[] | undefined>) =>
  renderToStaticMarkup(await SettingsPage({
    params: Promise.resolve({ customerId: CUSTOMER }),
    searchParams: query ? Promise.resolve(query) : undefined,
  }));

describe("Settings connections", () => {
  let sqlite: ReturnType<typeof testDatabase>["sqlite"];

  function site(id: string, customerId = CUSTOMER) {
    sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES (?, ?, ?, 'ready')")
      .run(id, customerId, `https://${id}.example.com`);
  }

  function step(key: string, state: string, error: string | null = null, detail: unknown = null) {
    sqlite.prepare("INSERT INTO tenant_provisioning (customer_id, step, state, last_error, detail, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(CUSTOMER, key, state, error, detail === null ? null : JSON.stringify(detail), "2026-12-20T10:00:00Z");
  }

  beforeEach(() => {
    const made = testDatabase();
    sqlite = made.sqlite;
    state.database = made.database;
    state.role = "customer";
    vi.clearAllMocks();
    seedCustomer(sqlite, CUSTOMER);
  });

  it("says there is nothing to connect when the account has no site", async () => {
    step("crawlseo_project", "done");
    step("google:old-site", "failed", "Stale site error");
    const html = await render();
    expect(html).toContain('id="connections"');
    expect(html).toContain("no site yet");
    expect(html).not.toContain("Connected<");
    expect(html).not.toContain("Stale site error");
    expect(html).toContain("There is no website to show SEO context for yet.");
    expect(state.configured).not.toHaveBeenCalled();
    expect(state.readContext).not.toHaveBeenCalled();
  });

  it("shows each property's recorded check, its date, and the way to check again", async () => {
    site("site-a");
    step("crawlseo_project", "done");
    step("crawlseo_site:site-a", "done");
    step("google:site-a", "blocked", "GA4: not a viewer", {
      gsc: { status: "granted" }, ga4: { status: "refused", reason: "not a viewer" },
    });
    const html = await render();
    expect(html).toContain("Connected</span>");
    expect(html).toContain("Refused</span>");
    expect(html).toContain("not a viewer");
    expect(html).toContain("Last access check 20 Dec 2026.");
    expect(html).toContain('href="/c/connections-account/site/site-a/settings"');
    expect(html).toContain("Check access again");
    expect(html).toContain('href="/c/connections-account/analytics?siteId=site-a#coverage"');
    expect(state.readContext).toHaveBeenCalledExactlyOnceWith(`platform:${CUSTOMER}:site-a`);
  });

  it("never claims a connection when no check was recorded", async () => {
    site("site-a");
    const html = await render();
    expect(html).toContain("Not checked");
    expect(html).not.toContain("Connected</span>");
    expect(html).toContain("Connect Google");
  });

  it("uses only the requested website for status, context and links", async () => {
    site("site-a");
    site("site-b");
    step("crawlseo_project", "done");
    for (const id of ["site-a", "site-b"]) {
      step(`crawlseo_site:${id}`, "done");
      step(`google:${id}`, "blocked", `Google issue for ${id}`);
      step(`site_repo:${id}`, "failed", `Repo issue for ${id}`);
    }
    const html = await render({ siteId: "site-b" });
    expect(html).toContain("Google issue for site-b");
    expect(html).toContain("Repo issue for site-b");
    expect(html).toContain(`Audience for platform:${CUSTOMER}:site-b`);
    expect(html).toContain('href="/c/connections-account/site/site-b/settings"');
    expect(html).toContain('href="/c/connections-account/analytics?siteId=site-b#coverage"');
    expect(html).not.toContain("site-a");
    expect(state.readContext).toHaveBeenCalledExactlyOnceWith(`platform:${CUSTOMER}:site-b`);
  });

  it.each([
    ["no selection", undefined],
    ["empty selection", ""],
    ["padded selection", " site-a "],
    ["repeated selection", ["site-a", "site-a"]],
    ["conflicting selection", ["site-a", "site-b"]],
    ["unknown selection", "other-site"],
    ["foreign selection", "site-foreign"],
  ] as const)("offers only owned websites with %s and keeps account controls", async (_name, id) => {
    seedCustomer(sqlite, "another-account");
    site("site-foreign", "another-account");
    site("site-a");
    site("site-b");
    step("crawlseo_project", "done");
    step("crawlseo_site:site-a", "done");
    step("google:site-a", "blocked", "Private site error");
    const html = await render({ siteId: typeof id === "string" ? id : id ? [...id] : undefined, marketingOwner: "designated" });
    const connections = html.slice(html.indexOf('id="connections"'), html.indexOf('id="marketing-owner"'));
    expect(connections).toContain("Choose a website");
    expect(connections).toContain('href="/c/connections-account/settings?siteId=site-a"');
    expect(connections).toContain('href="/c/connections-account/settings?siteId=site-b"');
    expect(html).not.toContain("site-foreign");
    expect(html).not.toContain("Private site error");
    expect(html).not.toContain("Last access check");
    expect(html).not.toContain("Not checked");
    expect(html).not.toContain("/site/site-");
    expect(html).not.toContain("analytics?siteId=");
    expect(html).toContain("Choose a website under Connections to see its SEO context.");
    expect(html).toContain("Business profile");
    expect(html).toContain("Marketing owner designated.");
    expect(state.configured).not.toHaveBeenCalled();
    expect(state.readContext).not.toHaveBeenCalled();
  });

  it("does not let a generic site query or an invalid explicit query select a site", async () => {
    site("site-a");
    site("site-b");
    expect(await render({ site: "site-a" })).toContain("Choose a website");
    sqlite.prepare("DELETE FROM sites WHERE id = 'site-b'").run();
    const html = await render({ siteId: "site-b" });
    expect(html).toContain("Choose a website");
    expect(html).not.toContain("/site/site-a/settings");
  });

  it("does not fall back to project or sibling context for an unmapped selection", async () => {
    site("site-a");
    site("site-b");
    step("crawlseo_project", "done");
    step("crawlseo_site:site-a", "pending");
    const query = { siteId: "site-a" };
    expect(await render(query)).toContain("This website does not have a recorded CrawlSEO connection yet.");
    step("crawlseo_site:site-b", "done");
    expect(await render(query)).toContain("This website does not have a recorded CrawlSEO connection yet.");
    expect(state.configured).not.toHaveBeenCalled();
    expect(state.readContext).not.toHaveBeenCalled();
  });

  it("reports configured-mapping failures as unavailable rather than missing context", async () => {
    site("site-a");
    step("crawlseo_project", "done");
    step("crawlseo_site:site-a", "done");
    state.configured.mockResolvedValueOnce(false);
    expect(await render()).toContain("load this just now");
    expect(state.readContext).not.toHaveBeenCalled();
    state.readContext.mockRejectedValueOnce(new Error("Upstream failure"));
    const html = await render();
    expect(html).toContain("load this just now");
    expect(html).not.toContain("Upstream failure");
  });

  it("keeps operator account diagnostics without listing unscoped website bindings", async () => {
    state.role = "operator";
    site("site-a");
    site("site-b");
    const insert = sqlite.prepare("INSERT INTO bindings (customer_id, system, value) VALUES (?, ?, ?)");
    insert.run(CUSTOMER, "editorial_tenant", "account-editorial-id");
    insert.run(CUSTOMER, "wix_site", "unscoped-wix-id");
    insert.run(CUSTOMER, "crawlseo_site", "unscoped-seo-id");
    const html = await render();
    expect(html).toContain("account-editorial-id");
    expect(html).not.toContain("unscoped-wix-id");
    expect(html).not.toContain("unscoped-seo-id");
  });
});
