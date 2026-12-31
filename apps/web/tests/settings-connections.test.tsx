import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const state = vi.hoisted(() => ({ database: null as unknown, rows: [] as unknown[] }));

vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/auth", () => ({ requireAccess: async () => ({ role: "customer" }), readCustomerIdentity: async () => null }));
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
vi.mock("@/lib/crawlseo", () => ({ crawlseoConfigured: async () => false, readSiteContext: async () => null }));
vi.mock("@/lib/owner-context", () => ({ readDraftBrandscript: async () => null }));
vi.mock("@/lib/plain", () => ({ LANES: {}, friendlySchedule: (value: string | null) => value }));
vi.mock("@/lib/views", () => ({ readBindings: async () => [] }));
vi.mock("@/lib/tenant-provisioning", () => ({ readTenantProvisioning: async () => state.rows }));
vi.mock("@/lib/crawlseo-refs", () => ({ readCrawlseoRefs: async () => ({ site: () => null }) }));
vi.mock("@/components/icon", () => ({ Icon: () => <span aria-hidden="true" /> }));
vi.mock("@/components/record-cta", () => ({ RecordCta: () => null }));
vi.mock("@/components/brandscript-form", () => ({ BrandscriptForm: () => null }));
vi.mock("@/components/profile-form", () => ({ ProfileForm: () => null }));

import SettingsPage from "@/app/c/[customerId]/settings/page";

const CUSTOMER = "connections-account";
const render = async () => renderToStaticMarkup(await SettingsPage({ params: Promise.resolve({ customerId: CUSTOMER }) }));

describe("Settings connections", () => {
  let sqlite: ReturnType<typeof testDatabase>["sqlite"];

  beforeEach(() => {
    const made = testDatabase();
    sqlite = made.sqlite;
    state.database = made.database;
    state.rows = [];
    seedCustomer(sqlite, CUSTOMER);
  });

  it("says there is nothing to connect when the account has no site", async () => {
    const html = await render();
    expect(html).toContain('id="connections"');
    expect(html).toContain("no site yet");
    expect(html).not.toContain("Connected<");
  });

  it("shows each property's recorded check, its date, and the way to check again", async () => {
    sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES ('site-a', ?, 'https://www.example.com', 'ready')").run(CUSTOMER);
    state.rows = [{
      customerId: CUSTOMER,
      step: "google:site-a",
      state: "blocked",
      attempts: 1,
      lastError: "GA4: not a viewer",
      detail: JSON.stringify({ gsc: { status: "granted" }, ga4: { status: "refused", reason: "not a viewer" } }),
      nextAttemptAt: null,
      updatedAt: "2026-12-20T10:00:00Z",
    }];
    const html = await render();
    expect(html).toContain("Connected</span>");
    expect(html).toContain("Refused</span>");
    expect(html).toContain("not a viewer");
    expect(html).toContain("Last access check 20 Dec 2026.");
    expect(html).toContain('href="/c/connections-account/site/site-a/settings"');
    expect(html).toContain("Check access again");
    expect(html).toContain('href="/c/connections-account/analytics#coverage"');
  });

  it("never claims a connection when no check was recorded", async () => {
    sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES ('site-a', ?, 'https://www.example.com', 'ready')").run(CUSTOMER);
    const html = await render();
    expect(html).toContain("Not checked");
    expect(html).not.toContain("Connected</span>");
    expect(html).toContain("Connect Google");
  });
});
