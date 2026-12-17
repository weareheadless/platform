import { beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => new Map<string, string>());
const state = vi.hoisted(() => ({ database: null as unknown }));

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

import { readProjectCredential, recordProjectCredential } from "@/lib/project-credentials";
import { deleteSiteForCustomer } from "@/lib/site-deletion";
import {
  backoffMs,
  checkGoogleConnect,
  DeprovisionRefused,
  deprovisionTenant,
  ensureTenantProvisioned,
  processDueTenantProvisioning,
  readSiteGoogleCheck,
  readTenantProvisioning,
  requestSiteProvisioning,
  sweepTenantProvisioning,
} from "@/lib/tenant-provisioning";
import { seedBinding, seedCustomer, testDatabase } from "./fixtures/fake-d1";

const OPS_KEY_NEW = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64url");
const OPS_KEY_OLD = Buffer.from("fedcba9876543210fedcba9876543210").toString("base64url");
const BASE = "https://crawlseo.test/crawlseo";
const ISO = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

type Call = { url: string; method: string; body: unknown; headers: Record<string, string> };

let sqlite: ReturnType<typeof testDatabase>["sqlite"];
let calls: Call[];
let handler: (call: Call) => { status?: number; body?: unknown };

beforeEach(() => {
  const made = testDatabase();
  sqlite = made.sqlite;
  state.database = made.database;
  env.clear();
  env.set("CRAWLSEO_URL", BASE);
  env.set("PLATFORM_INTERNAL_TOKEN", "fixture-platform-token");
  env.set("SITE_TOKEN_KEY_STORE", OPS_KEY_NEW);
  env.set("SITE_TOKEN_KEY", OPS_KEY_OLD);
  calls = [];
  handler = () => ({ body: {} });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const call: Call = {
        url,
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
        headers: (init?.headers ?? {}) as Record<string, string>,
      };
      calls.push(call);
      const answer = handler(call);
      return new Response(JSON.stringify(answer.body ?? {}), {
        status: answer.status ?? 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  seedCustomer(sqlite, "cust-a");
  sqlite.prepare("UPDATE customers SET name = ? WHERE id = ?").run("Fixture Co", "cust-a");
});

function seedSite(id: string, overrides: Partial<{ provider: string; url: string; domain: string | null; domain_status: string | null; status: string; name: string }> = {}) {
  sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, domain, domain_status) VALUES (?, 'cust-a', ?, ?, ?, ?, ?, ?)",
    )
    .run(
      id,
      overrides.name ?? "Fixture Site",
      overrides.url ?? `https://${id}.weareheadless.site`,
      overrides.status ?? "ready",
      overrides.provider ?? "emdash",
      overrides.domain ?? null,
      overrides.domain_status ?? null,
    );
}

describe("tenant provisioning state machine", () => {
  it("provisions the CrawlSEO project and site, seals the credential and writes bindings idempotently", async () => {
    seedSite("site-a");
    handler = (call) => {
      if (call.method === "PUT" && call.url.endsWith("/tenants/cust-a")) {
        return {
          body: {
            projectId: "proj-1",
            workspaceId: "ws-1",
            created: true,
            credential: { token: "cseo_fixture_token", prefix: "cseo_", scopes: ["document:read", "document:write"] },
          },
        };
      }
      if (call.method === "PUT" && call.url.endsWith("/tenants/cust-a/sites/site-a")) {
        return { body: { siteId: "crawl-site-1", created: true, crawlQueued: true, vitalsQueued: true } };
      }
      return { body: {} };
    };
    const database = state.database as Parameters<typeof ensureTenantProvisioned>[0];
    const rows = await ensureTenantProvisioned(database, "cust-a");
    expect(rows.map((row) => [row.step, row.state])).toEqual([
      ["crawlseo_project", "done"],
      ["crawlseo_site:site-a", "done"],
    ]);

    // Project call uses the platform token and the customer name.
    const projectCall = calls.find((call) => call.url === `${BASE}/api/internal/platform/tenants/cust-a`)!;
    expect(projectCall.method).toBe("PUT");
    expect(projectCall.body).toEqual({ name: "Fixture Co" });
    expect(projectCall.headers.authorization).toBe("Bearer fixture-platform-token");

    // Site call uses the platform site URL and the dashboard site id as the ref.
    const siteCall = calls.find((call) => call.url.endsWith("/tenants/cust-a/sites/site-a"))!;
    expect(siteCall.body).toMatchObject({ url: "https://site-a.weareheadless.site", name: "Fixture Site" });

    // Bindings.
    const bindings = sqlite.prepare("SELECT system, value, note FROM bindings WHERE customer_id = 'cust-a' ORDER BY system").all() as {
      system: string;
      value: string;
      note: string | null;
    }[];
    expect(bindings).toEqual([
      { system: "crawlseo_project", value: "proj-1", note: "CrawlSEO project" },
      { system: "crawlseo_site", value: "crawl-site-1", note: "site:site-a" },
    ]);

    // Credential is sealed: no plaintext column value, openable through the reader.
    const stored = sqlite.prepare("SELECT token, token_sealed FROM project_credentials WHERE project_id = 'proj-1'").get() as {
      token: string | null;
      token_sealed: string;
    };
    expect(stored.token).toBeNull();
    expect(stored.token_sealed).not.toContain("cseo_fixture_token");
    expect((await readProjectCredential(database, "proj-1"))?.token).toBe("cseo_fixture_token");

    // Running ensure again changes nothing and makes no CrawlSEO call.
    const before = calls.length;
    const again = await ensureTenantProvisioned(database, "cust-a");
    expect(again.every((row) => row.state === "done")).toBe(true);
    expect(calls.length).toBe(before);
  });

  it("reissues a lost credential when the project already exists without a credential row", async () => {
    seedBinding(sqlite, "cust-a", "crawlseo_project", "proj-existing");
    handler = (call) => {
      if (call.method === "PUT" && call.url.endsWith("/tenants/cust-a?reissue=1")) {
        return {
          body: {
            projectId: "proj-existing",
            workspaceId: "ws-existing",
            created: false,
            credential: { token: "cseo_reissued_token", prefix: "cseo_", scopes: ["document:read", "document:write"] },
          },
        };
      }
      if (call.method === "PUT" && call.url.endsWith("/tenants/cust-a")) {
        return { body: { projectId: "proj-existing", workspaceId: "ws-existing", created: false } };
      }
      return { body: {} };
    };
    const database = state.database as Parameters<typeof ensureTenantProvisioned>[0];
    const rows = await ensureTenantProvisioned(database, "cust-a");
    expect(rows.find((row) => row.step === "crawlseo_project")?.state).toBe("done");
    expect(calls.map((call) => call.url)).toEqual([
      `${BASE}/api/internal/platform/tenants/cust-a`,
      `${BASE}/api/internal/platform/tenants/cust-a?reissue=1`,
    ]);
    expect((await readProjectCredential(database, "proj-existing"))?.token).toBe("cseo_reissued_token");
  });

  it("uses a verified custom domain, the platform URL or the connected Wix domain as the site URL", async () => {
    seedBinding(sqlite, "cust-a", "crawlseo_project", "proj-1");
    seedSite("site-domain", { domain: "shop.fixture.test", domain_status: "active" });
    seedSite("site-wix", { provider: "wix", url: "https://www.wix.fixture.test/" });
    sqlite
      .prepare(
        "INSERT INTO tenant_provisioning (customer_id, step, state, attempts, updated_at) VALUES ('cust-a', 'crawlseo_project', 'done', 1, '2026-12-01T00:00:00Z')",
      )
      .run();
    handler = (call) => {
      if (call.method === "PUT" && call.url.includes("/sites/site-domain")) {
        return { body: { siteId: "crawl-domain", created: true, crawlQueued: true, vitalsQueued: false } };
      }
      if (call.method === "PUT" && call.url.includes("/sites/site-wix")) {
        return { body: { siteId: "crawl-wix", created: true, crawlQueued: true, vitalsQueued: false } };
      }
      return { body: {} };
    };
    const database = state.database as Parameters<typeof ensureTenantProvisioned>[0];
    await ensureTenantProvisioned(database, "cust-a");
    expect(calls.find((call) => call.url.includes("/sites/site-domain"))?.body).toMatchObject({ url: "https://shop.fixture.test" });
    expect(calls.find((call) => call.url.includes("/sites/site-wix"))?.body).toMatchObject({ url: "https://www.wix.fixture.test" });
  });

  it("retries transient failures with exponential backoff capped at one hour", async () => {
    const T0 = Date.parse("2026-12-17T10:00:00Z");
    sqlite
      .prepare(
        "INSERT INTO tenant_provisioning (customer_id, step, state, attempts, next_attempt_at, updated_at) VALUES ('cust-a', 'crawlseo_project', 'pending', 0, NULL, ?)",
      )
      .run(ISO(T0 - 1000));
    handler = () => ({ status: 500, body: { error: "temporary outage" } });
    const database = state.database as Parameters<typeof processDueTenantProvisioning>[0];
    await processDueTenantProvisioning(database, "cust-a", { nowMs: T0 });
    let row = (await readTenantProvisioning(database, "cust-a"))[0]!;
    expect(row.state).toBe("failed");
    expect(row.attempts).toBe(1);
    expect(row.nextAttemptAt).toBe(ISO(T0 + 60_000));
    expect(row.lastError).toContain("500");

    // Not due before next_attempt_at: no call.
    const callsBefore = calls.length;
    await processDueTenantProvisioning(database, "cust-a", { nowMs: T0 + 59_000 });
    expect(calls.length).toBe(callsBefore);
    // Due: attempts increments and the next wait doubles.
    await processDueTenantProvisioning(database, "cust-a", { nowMs: T0 + 61_000 });
    row = (await readTenantProvisioning(database, "cust-a"))[0]!;
    expect(row.attempts).toBe(2);
    expect(row.nextAttemptAt).toBe(ISO(T0 + 61_000 + 120_000));
    expect(calls.length).toBe(callsBefore + 1);

    // Cap at one hour.
    expect(backoffMs(1)).toBe(60_000);
    expect(backoffMs(2)).toBe(120_000);
    expect(backoffMs(7)).toBe(60 * 60_000);
    expect(backoffMs(50)).toBe(60 * 60_000);
  });

  it("marks a 409 host refusal blocked, without retry", async () => {
    seedBinding(sqlite, "cust-a", "crawlseo_project", "proj-1");
    seedSite("site-a");
    sqlite
      .prepare(
        "INSERT INTO tenant_provisioning (customer_id, step, state, attempts, updated_at) VALUES ('cust-a', 'crawlseo_project', 'done', 1, '2026-12-01T00:00:00Z')",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO tenant_provisioning (customer_id, step, state, attempts, next_attempt_at, updated_at) VALUES ('cust-a', 'crawlseo_site:site-a', 'pending', 0, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
      )
      .run();
    handler = () => ({ status: 409, body: { error: "host owned by another tenant" } });
    const database = state.database as Parameters<typeof processDueTenantProvisioning>[0];
    const nowMs = Date.parse("2026-12-17T10:00:00Z");
    await processDueTenantProvisioning(database, "cust-a", { nowMs });
    const row = (await readTenantProvisioning(database, "cust-a")).find((entry) => entry.step === "crawlseo_site:site-a")!;
    expect(row.state).toBe("blocked");
    expect(row.attempts).toBe(1);
    expect(row.nextAttemptAt).toBeNull();
    expect(row.lastError).toContain("409");
    const count = calls.length;
    await processDueTenantProvisioning(database, "cust-a", { nowMs: nowMs + 3_600_000 });
    expect(calls.length).toBe(count);
    // The sweep does not pick a blocked row.
    await sweepTenantProvisioning(database, nowMs + 3_600_000, 10);
    expect(calls.length).toBe(count);
  });

  it("sweeps due rows only", async () => {
    sqlite
      .prepare(
        "INSERT INTO tenant_provisioning (customer_id, step, state, attempts, next_attempt_at, updated_at) VALUES ('cust-a', 'crawlseo_project', 'failed', 1, '2026-12-17T11:00:00Z', '2026-12-17T10:00:00Z')",
      )
      .run();
    seedCustomer(sqlite, "cust-b");
    sqlite.prepare("UPDATE customers SET name = ? WHERE id = ?").run("Fixture B", "cust-b");
    sqlite
      .prepare(
        "INSERT INTO tenant_provisioning (customer_id, step, state, attempts, next_attempt_at, updated_at) VALUES ('cust-b', 'crawlseo_project', 'pending', 0, '2026-12-17T10:00:00Z', '2026-12-17T10:00:00Z')",
      )
      .run();
    handler = () => ({
      body: {
        projectId: "proj-b",
        workspaceId: "ws-b",
        created: true,
        credential: { token: "cseo_b_token", prefix: "cseo_", scopes: ["document:read"] },
      },
    });
    const database = state.database as Parameters<typeof sweepTenantProvisioning>[0];
    const result = await sweepTenantProvisioning(database, Date.parse("2026-12-17T10:30:00Z"), 10);
    expect(result.customers).toBe(1);
    expect(calls.map((call) => call.url)).toEqual([`${BASE}/api/internal/platform/tenants/cust-b`]);
    expect((await readTenantProvisioning(database, "cust-b"))[0]?.state).toBe("done");
  });
});

describe("Google connect", () => {
  it("records granted and refused properties on google:<siteId> without auto retry", async () => {
    seedSite("site-a");
    seedBinding(sqlite, "cust-a", "crawlseo_project", "proj-1");
    handler = () => ({
      body: {
        gsc: { status: "refused", reason: "property does not belong to the site's domain" },
        ga4: { status: "granted" },
      },
    });
    const database = state.database as Parameters<typeof checkGoogleConnect>[0];
    const outcome = await checkGoogleConnect(database, "cust-a", "site-a", {
      gscProperty: "sc-domain:other.test",
      ga4Property: "123456",
    });
    expect(outcome.state).toBe("blocked");
    expect(outcome.gsc).toEqual({ status: "refused", reason: "property does not belong to the site's domain" });
    expect(outcome.ga4).toEqual({ status: "granted" });
    const call = calls[0]!;
    expect(call.method).toBe("POST");
    expect(call.url).toBe(`${BASE}/api/internal/platform/tenants/cust-a/sites/site-a/google`);
    expect(call.body).toEqual({ gscProperty: "sc-domain:other.test", ga4Property: "123456" });
    const stored = await readSiteGoogleCheck(database, "cust-a", "site-a");
    expect(stored.row?.state).toBe("blocked");
    expect(stored.result?.gsc?.status).toBe("refused");
    expect(stored.result?.ga4?.status).toBe("granted");

    // Granted on both marks the step done.
    handler = () => ({ body: { gsc: { status: "granted" }, ga4: { status: "granted" } } });
    const granted = await checkGoogleConnect(database, "cust-a", "site-a", {
      gscProperty: "sc-domain:fixture.test",
      ga4Property: "123456",
    });
    expect(granted.state).toBe("done");
    expect((await readSiteGoogleCheck(database, "cust-a", "site-a")).row?.state).toBe("done");
  });
});

describe("deprovision", () => {
  it("refuses a customer with an active subscription", async () => {
    sqlite
      .prepare(
        "INSERT INTO subscriptions (id, site_id, customer_id, stripe_customer_id, status, updated_at) VALUES ('sub-1', NULL, 'cust-a', 'cus_1', 'active', '2026-12-01T00:00:00Z')",
      )
      .run();
    const database = state.database as Parameters<typeof deprovisionTenant>[0];
    await expect(deprovisionTenant(database, "cust-a")).rejects.toBeInstanceOf(DeprovisionRefused);
    expect(calls).toHaveLength(0);
  });

  it("retires CrawlSEO, removes bindings, credentials, provisioning rows and sites, keeping the customer row", async () => {
    seedBinding(sqlite, "cust-a", "crawlseo_project", "proj-1");
    seedBinding(sqlite, "cust-a", "crawlseo_site", "crawl-1");
    seedBinding(sqlite, "cust-a", "editorial_tenant", "cust-a");
    seedSite("site-a", { provider: "wix", url: "https://www.wix.fixture.test" });
    const database = state.database as Parameters<typeof deprovisionTenant>[0];
    await recordProjectCredential(database, {
      projectId: "proj-1",
      workspaceId: "ws-1",
      token: "cseo_fixture_token",
      scopes: ["document:read"],
      issuedAt: "2026-12-01T00:00:00Z",
    });
    sqlite
      .prepare(
        "INSERT INTO tenant_provisioning (customer_id, step, state, attempts, updated_at) VALUES ('cust-a', 'crawlseo_project', 'done', 1, '2026-12-01T00:00:00Z')",
      )
      .run();
    sqlite
      .prepare("INSERT INTO market_research (customer_id, week_key, evidence_run_id, status, requested_at, checked_at) VALUES ('cust-a', '2026-W50', NULL, 'skipped', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')")
      .run({});
    handler = (call) => {
      if (call.method === "DELETE" && call.url.endsWith("/tenants/cust-a")) {
        return { body: { retired: { project: 1, sites: 1, credentials: 1, grants: 0 } } };
      }
      if (call.method === "DELETE" && call.url.includes("/sites/")) return { status: 404, body: { error: "not found" } };
      return { body: {} };
    };

    const result = await deprovisionTenant(database, "cust-a");
    expect(result.crawlseo).toEqual({ project: 1, sites: 1, credentials: 1, grants: 0 });
    expect(calls[0]).toMatchObject({ method: "DELETE", url: `${BASE}/api/internal/platform/tenants/cust-a` });
    expect(result.sitesDeleted).toBe(1);
    expect(result.bindingsRemoved).toBe(1);
    expect(result.credentialsRemoved).toBe(1);
    expect(result.provisioningRemoved).toBe(1);

    const bindings = sqlite.prepare("SELECT system FROM bindings WHERE customer_id = 'cust-a'").all() as { system: string }[];
    expect(bindings.map((row) => row.system)).toEqual(["editorial_tenant"]);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM sites WHERE customer_id = 'cust-a'").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM project_credentials").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM tenant_provisioning WHERE customer_id = 'cust-a'").get()).toEqual({ n: 0 });
    // No customer deletion exists: deprovision leaves the customer row and history in place.
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM customers WHERE id = 'cust-a'").get()).toEqual({ n: 1 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM market_research WHERE customer_id = 'cust-a'").get()).toEqual({ n: 1 });
  });
});

describe("site deletion hook", () => {
  it("deletes the CrawlSEO site, its binding and provisioning rows", async () => {
    seedBinding(sqlite, "cust-a", "crawlseo_site", "crawl-1");
    sqlite.prepare("UPDATE bindings SET note = 'site:site-a' WHERE customer_id = 'cust-a'").run();
    seedSite("site-a", { provider: "wix", url: "https://www.wix.fixture.test" });
    sqlite
      .prepare(
        "INSERT INTO tenant_provisioning (customer_id, step, state, attempts, updated_at) VALUES ('cust-a', 'crawlseo_site:site-a', 'done', 1, '2026-12-01T00:00:00Z')",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO tenant_provisioning (customer_id, step, state, attempts, updated_at) VALUES ('cust-a', 'google:site-a', 'done', 1, '2026-12-01T00:00:00Z')",
      )
      .run();
    handler = () => ({ body: {} });
    const database = state.database as Parameters<typeof deleteSiteForCustomer>[0];
    await deleteSiteForCustomer(database, "cust-a", "site-a");
    expect(calls.some((call) => call.method === "DELETE" && call.url.endsWith("/tenants/cust-a/sites/site-a"))).toBe(true);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM bindings WHERE customer_id = 'cust-a' AND system = 'crawlseo_site'").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM tenant_provisioning WHERE customer_id = 'cust-a'").get()).toEqual({ n: 0 });
  });
});

describe("requestSiteProvisioning", () => {
  it("queues a site step again after it was done (domain change) and leaves a running claim alone", async () => {
    seedBinding(sqlite, "cust-a", "crawlseo_project", "proj-1");
    seedSite("site-a");
    sqlite
      .prepare(
        "INSERT INTO tenant_provisioning (customer_id, step, state, attempts, last_error, next_attempt_at, updated_at) VALUES ('cust-a', 'crawlseo_project', 'done', 1, NULL, NULL, '2026-12-01T00:00:00Z')",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO tenant_provisioning (customer_id, step, state, attempts, last_error, next_attempt_at, updated_at) VALUES ('cust-a', 'crawlseo_site:site-a', 'done', 1, NULL, NULL, '2026-12-01T00:00:00Z')",
      )
      .run();
    const database = state.database as Parameters<typeof requestSiteProvisioning>[0];
    await requestSiteProvisioning(database, "cust-a", "site-a");
    let row = (await readTenantProvisioning(database, "cust-a")).find((entry) => entry.step === "crawlseo_site:site-a")!;
    expect(row.state).toBe("pending");
    expect(row.attempts).toBe(0);
    // Simulate a live claim: a second change must not steal it.
    sqlite.prepare("UPDATE tenant_provisioning SET state = 'running', updated_at = ? WHERE customer_id = 'cust-a' AND step = 'crawlseo_site:site-a'").run(new Date().toISOString());
    await requestSiteProvisioning(database, "cust-a", "site-a");
    row = (await readTenantProvisioning(database, "cust-a")).find((entry) => entry.step === "crawlseo_site:site-a")!;
    expect(row.state).toBe("running");
  });
});
