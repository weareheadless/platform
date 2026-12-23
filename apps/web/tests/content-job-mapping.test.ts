import { describe, expect, it } from "vitest";

import { readContentJobMapping } from "@/lib/content-job-mapping";
import { seedBinding, seedCustomer, seedProfile, seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * The mapping resolver: every value is an issued record, and an absent one is a coded hold.
 * The customer id is never promoted into any of the three fields.
 */

function setup() {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "cust-1", "site-1");
  return { database, sqlite };
}

describe("content job mapping", () => {
  it("reads the site connection's own Editorial tenant and destination id", async () => {
    const { database, sqlite } = setup();
    sqlite
      .prepare(
        `INSERT INTO sites (id, customer_id, url, status) VALUES ('site-row-1', 'cust-1', 'https://fixture.invalid', 'ready')`,
      )
      .run();
    sqlite.prepare("UPDATE sites SET domain = 'fixture.invalid' WHERE id = 'site-row-1'").run();
    sqlite
      .prepare(
        `INSERT INTO site_connections (site_id, provider, credential, secret_sealed, site_ref, status, connected_at)
         VALUES ('site-row-1', 'wix', 'headless-client', 'sealed', 'wix-meta-site-1', 'active', '2026-12-01T00:00:00Z')`,
      )
      .run();
    sqlite.prepare("UPDATE site_connections SET editorial_tenant = 'site-editorial' WHERE site_id = 'site-row-1'").run();
    sqlite.prepare("DELETE FROM bindings WHERE customer_id = 'cust-1' AND system IN ('crawlseo_site','crawlseo_project','editorial_tenant')").run();
    seedBinding(sqlite, "cust-1", "wix_site", "site-row-1");
    seedBinding(sqlite, "cust-1", "crawlseo_site", "crawl-site-1");
    seedBinding(sqlite, "cust-1", "crawlseo_project", "crawl-project-1");

    const result = await readContentJobMapping(database, "cust-1", "site-row-1");
    expect(result).toEqual({
      state: "ok",
      mapping: {
        tenantId: "cust-1",
        editorialTenant: "site-editorial",
        siteId: "crawl-site-1",
        projectId: "crawl-project-1",
        destinationSiteId: "wix-meta-site-1",
        domain: "fixture.invalid",
      },
    });
  });

  it("falls back to the customer-level issued Editorial binding", async () => {
    const { database } = setup();
    const result = await readContentJobMapping(database, "cust-1", "site-1");
    expect(result.state).toBe("ok");
    if (result.state !== "ok") return;
    expect(result.mapping.editorialTenant).toBe("site-1-editorial");
    expect(result.mapping.editorialTenant).not.toBe("cust-1");
    expect(result.mapping.siteId).toBe("site-1-crawl");
    expect(result.mapping.projectId).toBe("site-1-project");
    expect(result.mapping.destinationSiteId).toBe("site-1-crawl");
  });

  it("holds with editorial_tenant_unmapped when no Editorial tenant is issued", async () => {
    const { database, sqlite } = setup();
    sqlite.prepare("DELETE FROM bindings WHERE customer_id = 'cust-1' AND system = 'editorial_tenant'").run();
    expect(await readContentJobMapping(database, "cust-1", "site-1")).toMatchObject({
      state: "missing",
      code: "editorial_tenant_unmapped",
    });
  });

  it("holds with destination_not_mapped when the site or project mapping is absent", async () => {
    for (const system of ["crawlseo_site", "crawlseo_project"]) {
      const { database, sqlite } = setup();
      sqlite.prepare("DELETE FROM bindings WHERE customer_id = 'cust-1' AND system = ?").run(system);
      const result = await readContentJobMapping(database, "cust-1", "site-1");
      expect(result.state).toBe("missing");
      if (result.state !== "missing") return;
      expect(result.code).toBe("destination_not_mapped");
      expect(result.detail).toContain(system === "crawlseo_site" ? "site" : "project");
    }
  });

  it("does not accept another account's reference", async () => {
    const { database, sqlite } = setup();
    seedCustomer(sqlite, "cust-2");
    seedProfile(sqlite, "cust-2");
    expect(await readContentJobMapping(database, "cust-2", "site-1")).toMatchObject({
      state: "missing",
      code: "destination_not_mapped",
    });
  });

  it("refuses two CrawlSEO site mappings rather than taking the first", async () => {
    const { database, sqlite } = setup();
    seedBinding(sqlite, "cust-1", "crawlseo_site", "crawl-site-2");
    expect(await readContentJobMapping(database, "cust-1", "site-1")).toMatchObject({
      state: "missing",
      code: "destination_not_mapped",
    });
  });

  it("resolves the referenced site's own binding when a customer has several sites", async () => {
    const { database, sqlite } = setup();
    sqlite.prepare("DELETE FROM bindings WHERE customer_id = 'cust-1' AND system = 'crawlseo_site'").run();
    sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES ('site-1', 'cust-1', 'https://one.fixture.invalid', 'ready')").run();
    sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES ('site-2', 'cust-1', 'https://two.fixture.invalid', 'ready')").run();
    sqlite.prepare("INSERT INTO bindings (customer_id, system, value, note) VALUES ('cust-1', 'crawlseo_site', 'crawl-site-1', 'site:site-1')").run();
    sqlite.prepare("INSERT INTO bindings (customer_id, system, value, note) VALUES ('cust-1', 'crawlseo_site', 'crawl-site-2', 'site:site-2')").run();

    const first = await readContentJobMapping(database, "cust-1", "site-1");
    expect(first.state).toBe("ok");
    if (first.state === "ok") expect(first.mapping.siteId).toBe("crawl-site-1");
    const second = await readContentJobMapping(database, "cust-1", "site-2");
    expect(second.state).toBe("ok");
    if (second.state === "ok") expect(second.mapping.siteId).toBe("crawl-site-2");
    // An unreferenced target stays a hold: ambiguity is never resolved by picking a row.
    expect(await readContentJobMapping(database, "cust-1", "")).toMatchObject({
      state: "missing",
      code: "destination_not_mapped",
    });
  });
});

describe("crawlseoSiteOf", () => {
  const binding = (value: string, note: string | null) => ({ system: "crawlseo_site", value, note });
  it("resolves each of two sites under one customer to its own noted binding", async () => {
    const { crawlseoSiteOf } = await import("@/lib/views");
    const bindings = [binding("crawl-one", "site:site-one"), binding("crawl-two", "site:site-two")];
    expect(crawlseoSiteOf(bindings, "site-one")).toBe("crawl-one");
    expect(crawlseoSiteOf(bindings, "site-two")).toBe("crawl-two");
    expect(crawlseoSiteOf(bindings, "site-three")).toBeNull();
    expect(crawlseoSiteOf(bindings, null)).toBeNull();
  });
  it("accepts a legacy binding with no note only when it is the customer's only one", async () => {
    const { crawlseoSiteOf } = await import("@/lib/views");
    expect(crawlseoSiteOf([binding("legacy", null)], "site-one")).toBe("legacy");
    expect(crawlseoSiteOf([binding("legacy", null), binding("crawl-two", "site:site-two")], "site-one")).toBeNull();
  });
});
