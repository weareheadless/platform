import { beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => new Map<string, string>());
const state = vi.hoisted(() => ({ database: null as unknown, wixReadiness: vi.fn() }));

vi.mock("@/lib/env", () => ({
  setting: async (name: string) => env.get(name),
  requireSetting: async (name: string) => {
    const value = env.get(name);
    if (!value) throw new Error(`${name} is not configured`);
    return value;
  },
  config: async () => Object.fromEntries(env),
}));
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
vi.mock("@clerk/nextjs/server", () => ({
  clerkClient: async () => ({
    organizations: {
      getOrganization: async ({ organizationId }: { organizationId: string }) => ({ name: `Fixture ${organizationId}` }),
    },
  }),
}));
vi.mock("@/lib/connectors/wix-headless", () => ({
  wixReadiness: state.wixReadiness,
  markVerified: vi.fn(async () => undefined),
}));
vi.mock("@/lib/sites", () => ({
  newSiteId: async () => "wixsiteslug",
  sealSecret: async (value: string) => `sealed:${value.length}`,
  sitesCloudflare: async () => ({ call: vi.fn() }),
}));
vi.mock("@platform/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@platform/sites")>()),
  connectDomain: vi.fn(async (cf: unknown, siteId: string, hostname: string) => ({ id: `domain-${siteId}`, hostname, status: "active", records: [], problems: [] })),
  domainState: vi.fn(async () => ({ id: "domain-1", hostname: "shop.fixture.test", status: "active", records: [], problems: [] })),
  disconnectDomain: vi.fn(async () => undefined),
  normalizeHostname: (input: string) => {
    const host = input.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "").toLowerCase();
    return host.includes(".") ? { hostname: host } : { error: "not a hostname" };
  },
}));

import { customerForOrganization } from "@/lib/accounts";
import { connectSiteDomain } from "@/lib/domain";
import { connectWixSite } from "@/lib/site-connect";
import { testDatabase } from "./fixtures/fake-d1";
import type { SiteRow } from "@/lib/sites";

let sqlite: ReturnType<typeof testDatabase>["sqlite"];

beforeEach(() => {
  const made = testDatabase();
  sqlite = made.sqlite;
  state.database = made.database;
  env.clear();
  env.set("CRAWLSEO_URL", "https://crawlseo.test/crawlseo");
  env.set("PLATFORM_INTERNAL_TOKEN", "fixture-platform-token");
  env.set("SITE_TOKEN_KEY_STORE", Buffer.from("0123456789abcdef0123456789abcdef").toString("base64url"));
  state.wixReadiness.mockReset();
});

function steps(customerId: string): { step: string; state: string }[] {
  return sqlite.prepare("SELECT step, state FROM tenant_provisioning WHERE customer_id = ? ORDER BY step").all(customerId) as {
    step: string;
    state: string;
  }[];
}

describe("tenant provisioning hooks", () => {
  it("queues the project step when a customer is created", async () => {
    const customerId = await customerForOrganization("org_fixture_1");
    expect(steps(customerId)).toEqual([{ step: "crawlseo_project", state: "pending" }]);
  });

  it("queues the project and site steps when a Wix site connects", async () => {
    sqlite.prepare("INSERT INTO customers (id, name) VALUES ('cust-a', 'Fixture Co')").run();
    state.wixReadiness.mockResolvedValue({
      siteName: "Fixture Wix",
      liveStatus: 200,
      pages: 1,
      collections: [],
      posts: 0,
      liveTitle: "Fixture",
    });
    const result = await connectWixSite({
      database: state.database as Parameters<typeof connectWixSite>[0]["database"],
      customerId: "cust-a",
      url: "https://www.wix.fixture.test",
      clientId: "client-id-fixture",
      clientSecret: "client-secret-fixture",
      connectedBy: "fixture-user",
    });
    expect(result.siteId).toBe("wixsiteslug");
    expect(steps("cust-a")).toEqual([
      { step: "crawlseo_project", state: "pending" },
      { step: "crawlseo_site:wixsiteslug", state: "pending" },
    ]);
    const site = sqlite.prepare("SELECT url, provider FROM sites WHERE id = 'wixsiteslug'").get() as { url: string; provider: string };
    expect(site).toEqual({ url: "https://www.wix.fixture.test", provider: "wix" });
  });

  it("queues the site step again when a domain connects", async () => {
    sqlite.prepare("INSERT INTO customers (id, name) VALUES ('cust-a', 'Fixture Co')").run();
    sqlite
      .prepare(
        "INSERT INTO sites (id, customer_id, name, url, status, provider) VALUES ('site-a', 'cust-a', 'Fixture', 'https://site-a.weareheadless.site', 'ready', 'emdash')",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO tenant_provisioning (customer_id, step, state, attempts, updated_at) VALUES ('cust-a', 'crawlseo_project', 'done', 1, '2026-12-01T00:00:00Z')",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO tenant_provisioning (customer_id, step, state, attempts, updated_at) VALUES ('cust-a', 'crawlseo_site:site-a', 'done', 1, '2026-12-01T00:00:00Z')",
      )
      .run();
    const site = sqlite.prepare("SELECT * FROM sites WHERE id = 'site-a'").get() as SiteRow;
    const result = await connectSiteDomain(
      state.database as Parameters<typeof connectSiteDomain>[0],
      site,
      "shop.fixture.test",
    );
    expect(result.state?.status).toBe("active");
    expect(steps("cust-a")).toEqual([
      { step: "crawlseo_project", state: "done" },
      { step: "crawlseo_site:site-a", state: "pending" },
    ]);
    const stored = sqlite.prepare("SELECT domain, domain_status FROM sites WHERE id = 'site-a'").get() as {
      domain: string;
      domain_status: string;
    };
    expect(stored).toEqual({ domain: "shop.fixture.test", domain_status: "active" });
  });
});
