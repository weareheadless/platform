import { describe, expect, it } from "vitest";

import { readContentJobMapping } from "@/lib/content-job-mapping";
import { crawlseoRefsFrom, parseCrawlseoRef } from "@/lib/crawlseo-refs";
import { seedBinding, seedCrawlseo, seedCustomer, seedProfile, seedTenant, testDatabase } from "./fixtures/fake-d1";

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
    sqlite.prepare("DELETE FROM bindings WHERE customer_id = 'cust-1' AND system = 'editorial_tenant'").run();
    seedBinding(sqlite, "cust-1", "wix_site", "site-row-1");
    seedCrawlseo(sqlite, "cust-1", ["site-row-1"]);

    const result = await readContentJobMapping(database, "cust-1", "site-row-1");
    expect(result).toEqual({
      state: "ok",
      mapping: {
        tenantId: "cust-1",
        editorialTenant: "site-editorial",
        siteId: "platform:cust-1:site-row-1",
        projectId: "platform:cust-1",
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
    // No site registered: CrawlSEO is reached at project level.
    expect(result.mapping.siteId).toBe("platform:cust-1");
    expect(result.mapping.projectId).toBe("platform:cust-1");
    expect(result.mapping.destinationSiteId).toBe("platform:cust-1");
  });

  it("holds with editorial_tenant_unmapped when no Editorial tenant is issued", async () => {
    const { database, sqlite } = setup();
    sqlite.prepare("DELETE FROM bindings WHERE customer_id = 'cust-1' AND system = 'editorial_tenant'").run();
    expect(await readContentJobMapping(database, "cust-1", "site-1")).toMatchObject({
      state: "missing",
      code: "editorial_tenant_unmapped",
    });
  });

  it("holds with destination_not_mapped when CrawlSEO does not hold the project", async () => {
    const { database, sqlite } = setup();
    sqlite.prepare("DELETE FROM tenant_provisioning WHERE customer_id = 'cust-1'").run();
    const result = await readContentJobMapping(database, "cust-1", "site-1");
    expect(result.state).toBe("missing");
    if (result.state !== "missing") return;
    expect(result.code).toBe("destination_not_mapped");
    expect(result.detail).toContain("project");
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

  it("resolves the referenced site's own ref when a customer has several sites, and holds an unreferenced target", async () => {
    const { database, sqlite } = setup();
    sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES ('site-1', 'cust-1', 'https://one.fixture.invalid', 'ready')").run();
    sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES ('site-2', 'cust-1', 'https://two.fixture.invalid', 'ready')").run();
    seedCrawlseo(sqlite, "cust-1", ["site-1", "site-2"]);

    const first = await readContentJobMapping(database, "cust-1", "site-1");
    expect(first.state).toBe("ok");
    if (first.state === "ok") expect(first.mapping.siteId).toBe("platform:cust-1:site-1");
    const second = await readContentJobMapping(database, "cust-1", "site-2");
    expect(second.state).toBe("ok");
    if (second.state === "ok") expect(second.mapping.siteId).toBe("platform:cust-1:site-2");
    // An unreferenced target stays a hold: ambiguity is never resolved by picking a row.
    expect(await readContentJobMapping(database, "cust-1", "")).toMatchObject({
      state: "missing",
      code: "destination_not_mapped",
    });
  });
});

describe("CrawlSEO refs", () => {
  const done = (step: string) => ({ step, state: "done" });

  it("names nothing until the project step is done", () => {
    const refs = crawlseoRefsFrom("cust", [{ step: "crawlseo_project", state: "failed" }]);
    expect(refs.project).toBeNull();
    expect(refs.site("site-1")).toBeNull();
  });

  it("reaches an account with no registered site at project level", () => {
    const refs = crawlseoRefsFrom("cust", [done("crawlseo_project")]);
    expect(refs.project).toBe("platform:cust");
    expect(refs.site(null)).toBe("platform:cust");
    expect(refs.site("unregistered")).toBe("platform:cust");
  });

  it("names each registered site by its own ref and never picks one of several", () => {
    const refs = crawlseoRefsFrom("cust", [done("crawlseo_project"), done("crawlseo_site:one"), done("crawlseo_site:two")]);
    expect(refs.site("one")).toBe("platform:cust:one");
    expect(refs.site("two")).toBe("platform:cust:two");
    expect(refs.site("three")).toBeNull();
    expect(refs.site(null)).toBeNull();
    const single = crawlseoRefsFrom("cust", [done("crawlseo_project"), done("crawlseo_site:one")]);
    expect(single.site(null)).toBe("platform:cust:one");
  });

  it("parses only platform refs", () => {
    expect(parseCrawlseoRef("platform:cust")).toEqual({ customerId: "cust", siteId: null });
    expect(parseCrawlseoRef("platform:cust:site-1")).toEqual({ customerId: "cust", siteId: "site-1" });
    expect(parseCrawlseoRef("cmwanrc5u003toy8b2ywewcvr")).toBeNull();
    expect(parseCrawlseoRef("platform:")).toBeNull();
    expect(parseCrawlseoRef("platform:cust:")).toBeNull();
  });
});
