import { beforeEach, describe, expect, it, vi } from "vitest";

import type { D1Database, D1PreparedStatement } from "@/lib/d1";

const env = vi.hoisted(() => new Map<string, string>());
const state = vi.hoisted(() => ({ database: null as unknown, deleteOrganization: vi.fn() }));

vi.mock("@clerk/nextjs/server", () => ({
  clerkClient: async () => ({ organizations: { deleteOrganization: state.deleteOrganization } }),
}));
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

import { DELETE as opsDelete, GET as opsGet, POST as opsPost } from "@/app/api/ops/tenant-provision/route";
import { sweepTenantProvisioning as sweepForDeployTest } from "@/lib/tenant-provisioning";
import { readProjectCredential, recordProjectCredential } from "@/lib/project-credentials";
import { deleteSiteForCustomer } from "@/lib/site-deletion";
import {
  backoffMs,
  checkGoogleConnect,
  deleteCustomer,
  DeprovisionRefused,
  EditorialDeleteRefused,
  deprovisionTenant,
  ensureTenantProvisioned,
  planTenantProvisioning,
  processDueTenantProvisioning,
  publicSiteUrl,
  readSiteGoogleCheck,
  readTenantProvisioning,
  requestSiteProvisioning,
  sweepTenantProvisioning,
} from "@/lib/tenant-provisioning";
import type Database from "better-sqlite3";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

/**
 * A raw `bindings` row. Provisioning is tested against the rows as they stand, including the
 * legacy CrawlSEO bindings an account carried before migration 0072, so this does not go through
 * the shared fixture's translation of CrawlSEO bindings into provisioning steps.
 */
function seedBinding(sqlite: Database.Database, customerId: string, system: string, value: string): void {
  sqlite.prepare("INSERT INTO bindings (customer_id, system, value) VALUES (?, ?, ?)").run(customerId, system, value);
}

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
  state.deleteOrganization.mockReset();
  state.deleteOrganization.mockResolvedValue({});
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
  it("provisions the CrawlSEO project and site, seals the credential under the account and writes no bindings, idempotently", async () => {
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

    // No CrawlSEO id is copied into bindings: the steps are the record, and the credential is
    // kept under the account.
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM bindings WHERE customer_id = 'cust-a'").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT customer_id FROM project_credentials WHERE project_id = 'proj-1'").get()).toEqual({ customer_id: "cust-a" });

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

  it("reissues a lost credential when CrawlSEO already has the platform project but no credential row or binding exists", async () => {
    // No local binding: the PUT resolves the existing platform project and asks for a reissue
    // because no credential row exists either.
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
    sqlite
      .prepare(
        "INSERT INTO tenant_provisioning (customer_id, step, state, attempts, updated_at) VALUES ('cust-a', 'crawlseo_project', 'done', 1, '2026-12-01T00:00:00Z')",
      )
      .run();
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
    // last_error is a plain reason string; the structured result is in detail.
    expect(stored.row?.lastError).toBe("Search Console: property does not belong to the site's domain");
    expect(JSON.parse(stored.row?.detail ?? "{}")).toMatchObject({ gsc: { status: "refused" }, ga4: { status: "granted" } });
    expect(stored.result?.gsc?.status).toBe("refused");
    expect(stored.result?.ga4?.status).toBe("granted");

    // Granted on both marks the step done.
    handler = () => ({ body: { gsc: { status: "granted" }, ga4: { status: "granted" } } });
    const granted = await checkGoogleConnect(database, "cust-a", "site-a", {
      gscProperty: "sc-domain:fixture.test",
      ga4Property: "123456",
    });
    expect(granted.state).toBe("done");
    const storedGranted = await readSiteGoogleCheck(database, "cust-a", "site-a");
    expect(storedGranted.row?.state).toBe("done");
    expect(storedGranted.row?.lastError).toBeNull();
    expect(storedGranted.result?.gsc?.status).toBe("granted");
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
    }, null, "cust-a");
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
    // Both legacy CrawlSEO bindings (until migration 0072 removes them fleet-wide).
    expect(result.bindingsRemoved).toBe(2);
    expect(result.credentialsRemoved).toBe(1);
    // crawlseo_project plus the site's own `site_deleted:` record from its deletion.
    expect(result.provisioningRemoved).toBe(2);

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
    env.set("GITHUB_CODE_TOKEN", "fixture-github-token");
    const database = state.database as Parameters<typeof deleteSiteForCustomer>[0];
    await deleteSiteForCustomer(database, "cust-a", "site-a");
    expect(calls.some((call) => call.method === "DELETE" && call.url.endsWith("/tenants/cust-a/sites/site-a"))).toBe(true);
    const archive = calls.find((call) => call.url === "https://api.github.com/repos/weareheadless/site-a-site");
    expect(archive).toMatchObject({ method: "PATCH", body: { archived: true } });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM bindings WHERE customer_id = 'cust-a' AND system = 'crawlseo_site'").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT step, state, last_error AS lastError, detail FROM tenant_provisioning WHERE customer_id = 'cust-a'").all()).toEqual([
      { step: "site_deleted:site-a", state: "done", lastError: null, detail: JSON.stringify({ crawlseo: "deleted", repo: "archived" }) },
    ]);
    expect(sqlite.prepare("SELECT customer_id FROM ingest_site_deletions WHERE site_id = 'site-a'").get()).toEqual({ customer_id: "cust-a" });
  });

  it("removes the site's profile, intake, staged-bytes rows and keeps the account profile and its ingest evidence", async () => {
    seedSite("site-a", { provider: "wix", url: "https://www.wix.fixture.test" });
    sqlite.prepare("INSERT INTO business_profiles (id, customer_id, site_id, created_at, updated_at) VALUES ('bp-site', 'cust-a', 'site-a', 'x', 'x')").run();
    sqlite.prepare("INSERT INTO business_profiles (id, customer_id, site_id, created_at, updated_at) VALUES ('bp-account', 'cust-a', NULL, 'x', 'x')").run();
    sqlite.prepare("INSERT INTO intake_messages (id, profile_id, role, body) VALUES ('m1', 'bp-site', 'owner', 'hi')").run();
    sqlite.prepare("INSERT INTO site_staged_bytes (site_id, bytes, updated_at) VALUES ('site-a', 10, 'x')").run();
    sqlite
      .prepare(
        "INSERT INTO ingest_records (site_id, source, external_id, revision, semantic_hash, content_hash, state_json, observed_at, accepted_at) VALUES ('site-a', 's', 'e', 1, 'h', 'h', '{}', 'x', 'x')",
      )
      .run();
    const database = state.database as Parameters<typeof deleteSiteForCustomer>[0];
    await deleteSiteForCustomer(database, "cust-a", "site-a");
    expect(sqlite.prepare("SELECT id FROM business_profiles").all()).toEqual([{ id: "bp-account" }]);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM intake_messages").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM site_staged_bytes").get()).toEqual({ n: 0 });
    // Evidence stays citable until the retention sweep purges it (and its R2 payload) 90 days on.
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM ingest_records WHERE site_id = 'site-a'").get()).toEqual({ n: 1 });
    expect(sqlite.prepare("SELECT customer_id FROM ingest_site_deletions WHERE site_id = 'site-a'").get()).toEqual({ customer_id: "cust-a" });
  });

  it("records a failed CrawlSEO delete and a missing repository on the deletion row", async () => {
    seedSite("site-a", { provider: "wix", url: "https://www.wix.fixture.test" });
    // CrawlSEO holds the site when its provisioning step is done; no binding is involved.
    sqlite
      .prepare(
        "INSERT INTO tenant_provisioning (customer_id, step, state, attempts, updated_at) VALUES ('cust-a', 'crawlseo_site:site-a', 'done', 1, '2026-12-01T00:00:00Z')",
      )
      .run();
    env.set("GITHUB_CODE_TOKEN", "fixture-github-token");
    handler = (call) => (call.url.includes("api.github.com") ? { status: 404 } : call.method === "DELETE" ? { status: 503 } : { body: {} });
    const database = state.database as Parameters<typeof deleteSiteForCustomer>[0];
    await deleteSiteForCustomer(database, "cust-a", "site-a");
    const row = sqlite.prepare("SELECT state, last_error AS lastError, detail FROM tenant_provisioning WHERE customer_id = 'cust-a' AND step = 'site_deleted:site-a'").get() as {
      state: string;
      lastError: string;
      detail: string;
    };
    expect(row.state).toBe("failed");
    expect(row.lastError).toMatch(/^crawlseo: /);
    expect(JSON.parse(row.detail)).toEqual({ crawlseo: "failed", repo: "absent" });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM sites WHERE id = 'site-a'").get()).toEqual({ n: 0 });
  });
});

describe("worker-hosted site provisioning and deletion", () => {
  it("uses the site's own recorded URL for CrawlSEO and queues no platform steps", async () => {
    seedCustomer(sqlite, "cust-w");
    sqlite
      .prepare(
        "INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, created_at, updated_at) VALUES ('site-w', 'cust-w', 'Worker', 'https://alaguillotine.com/', 'ready', 'worker', 'worker', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
      )
      .run();
    expect(
      publicSiteUrl({
        id: "site-w",
        url: "https://alaguillotine.com/",
        provider: "worker",
        domain: null,
        domain_status: null,
      }),
    ).toBe("https://alaguillotine.com");
    const { requestPlatformSiteProvisioning } = await import("@/lib/tenant-provisioning");
    const database = state.database as Parameters<typeof requestPlatformSiteProvisioning>[0];
    await requestPlatformSiteProvisioning(database, "cust-w", "site-w");
    expect(await readTenantProvisioning(database, "cust-w")).toEqual([]);
  });

  it("deletes a registered worker site's rows without calling Cloudflare deleteSite", async () => {
    seedCustomer(sqlite, "cust-w");
    sqlite
      .prepare(
        "INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, created_at, updated_at) VALUES ('site-w', 'cust-w', 'Worker', 'https://alaguillotine.com', 'ready', 'worker', 'worker', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
      )
      .run();
    const database = state.database as Parameters<typeof deleteSiteForCustomer>[0];
    await deleteSiteForCustomer(database, "cust-w", "site-w");
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM sites WHERE id = 'site-w'").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT customer_id FROM ingest_site_deletions WHERE site_id = 'site-w'").get()).toEqual({ customer_id: "cust-w" });
    expect(calls.some((call) => call.url.includes("api.cloudflare.com") && call.method === "DELETE")).toBe(false);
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


describe("deleteCustomer", () => {
  function seedDeletable(customerId: string) {
    seedCustomer(sqlite, customerId);
    seedBinding(sqlite, customerId, "clerk_org", "org_fixture_1");
    seedBinding(sqlite, customerId, "editorial_tenant", customerId);
    seedBinding(sqlite, customerId, "crawlseo_project", "proj-1");
    seedBinding(sqlite, customerId, "crawlseo_site", "crawl-1");
    sqlite.prepare("UPDATE bindings SET note = 'site:site-1' WHERE customer_id = ? AND system = 'crawlseo_site'").run(customerId);
    sqlite
      .prepare("INSERT INTO sites (id, customer_id, name, url, status, provider) VALUES ('site-1', ?, 'Fixture', 'https://www.wix.fixture.test', 'ready', 'wix')")
      .run(customerId);
    sqlite
      .prepare("INSERT INTO site_connections (site_id, provider, credential, secret_sealed, site_ref, status, connected_at) VALUES ('site-1', 'wix', 'headless-client', 'sealed', 'ref-1', 'active', '2026-12-01T00:00:00Z')")
      .run();
    sqlite.prepare("INSERT INTO site_agents (site_id, base_url, token, created_at, updated_at) VALUES ('site-1', 'https://agent.test', 'secret', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')").run();
    sqlite.prepare("INSERT INTO site_writes (id, site_id, connector, kind, target, published, created_at) VALUES ('w1', 'site-1', 'wix', 'write', 'x', 0, '2026-12-01T00:00:00Z')").run();
    sqlite.prepare("INSERT INTO site_releases (id, site_id, repo, branch, sha, state, created_at) VALUES ('r1', 'site-1', 'o/r', 'main', 'abc', 'succeeded', '2026-12-01T00:00:00Z')").run();
    sqlite.prepare("INSERT INTO site_reviews (id, site_id, customer_id, status, created_at) VALUES ('rev1', 'site-1', ?, 'frozen', '2026-12-01T00:00:00Z')").run(customerId);
    sqlite.prepare("INSERT INTO publish_operations (id, site_id, customer_id, status, created_at) VALUES ('po1', 'site-1', ?, 'succeeded', '2026-12-01T00:00:00Z')").run(customerId);
    sqlite.prepare("INSERT INTO code_proposals (id, site_id, customer_id, message, branch, url, files_json, status, created_at) VALUES ('cp1', 'site-1', ?, 'm', 'change-1', 'https://example.test/pr/1', '[]', 'open', '2026-12-01T00:00:00Z')").run(customerId);
    sqlite.prepare("INSERT INTO pending_changes (id, site_id, customer_id, message, calls_json, status, created_at) VALUES ('pc1', 'site-1', ?, 'm', '[]', 'pending', '2026-12-01T00:00:00Z')").run(customerId);
    sqlite.prepare("INSERT INTO photo_downloads (id, site_id, photo_id, download_location, status, attempts, created_at, updated_at) VALUES ('pd1', 'site-1', 'p1', 'loc', 'sent', 1, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')").run();
    sqlite.prepare("INSERT INTO feed_stories (site_id, week_start, text, created_at) VALUES ('site-1', '2026-12-01', 'story', '2026-12-01T00:00:00Z')").run();
    sqlite.prepare("INSERT INTO hub_runs (id, site_id, event_type, ref, ability, status, created_at, updated_at) VALUES ('hr1', 'site-1', 'e', 'r', 'a', 'sent', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')").run();
    sqlite.prepare("INSERT INTO research_ratings (id, site_id, finding_id, rating, created_at, updated_at) VALUES ('rr1', 'site-1', 'f1', 'relevant', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')").run();
    sqlite.prepare("INSERT INTO site_domains_bought (domain_name, site_id, customer_id, status, created_at, updated_at) VALUES ('fixture.test', 'site-1', ?, 'connected', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')").run(customerId);
    sqlite.prepare("INSERT INTO subscriptions (id, site_id, customer_id, stripe_customer_id, status, updated_at) VALUES ('sub-1', 'site-1', ?, 'cus_1', 'canceled', '2026-12-01T00:00:00Z')").run(customerId);
    sqlite.prepare("INSERT INTO business_profiles (id, customer_id, status, created_at, updated_at) VALUES ('bp-1', ?, 'ready', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')").run(customerId);
    sqlite.prepare("INSERT INTO intake_messages (id, profile_id, role, body, created_at) VALUES ('im1', 'bp-1', 'owner', 'hi', '2026-12-01T00:00:00Z')").run();
    sqlite.prepare("INSERT INTO market_research (customer_id, week_key, status, requested_at, checked_at) VALUES (?, '2026-W50', 'skipped', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')").run(customerId);
    sqlite.prepare("INSERT INTO content_jobs (id, customer_id, content_kind, instruction, locales_json, destination_ref, schedule_kind, timezone, delivery, state, revision, created_by, created_at, updated_at) VALUES ('cj1', ?, 'article', 'Write', '[\"en\"]', '', 'manual', 'UTC', 'draft', 'active', 1, 'operator', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')").run(customerId);
    sqlite.prepare("INSERT INTO content_job_runs (id, job_id, definition_revision, definition_json, occurrence_key, trigger, stage, outcome, attempt, generation_key, created_at, updated_at) VALUES ('cjr1', 'cj1', 1, '{}', 'k', 'manual', 'done', 'succeeded', 1, 'g1', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')").run();
    sqlite.prepare("INSERT INTO runs (id, customer_id, customer_key, lane_id, stage, status, started_at, trigger, source, source_ref, observed_at) VALUES ('run1', ?, 'site-1', 'website', 'done', 'succeeded', '2026-12-01T00:00:00Z', 'manual', 'crawlseo', 'ref-1', '2026-12-01T00:00:00Z')").run(customerId);
    sqlite.prepare("INSERT INTO run_artifacts (run_id, artifact_key, kind, checked_at) VALUES ('run1', 'a1', 'report', '2026-12-01T00:00:00Z')").run();
    sqlite.prepare("INSERT INTO items (id, customer_id, customer_key, lane_id, kind, state, source, source_ref, happened_at, observed_at) VALUES ('it1', ?, 'site-1', 'website', 'article', 'published', 'crawlseo', 'ref-1', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')").run(customerId);
    sqlite.prepare("INSERT INTO idea_runs (id, customer_id, site_id, opportunity_id, title, verdict, instruction, created_at) VALUES ('ir1', ?, 'site-1', 'opp', 't', 'accepted', 'i', '2026-12-01T00:00:00Z')").run(customerId);
    sqlite.prepare("INSERT INTO autopilot_steps (id, run_id, customer_id, site_id, kind, detail, created_at) VALUES ('as1', 'run1', ?, 'site-1', 'sent', 'd', '2026-12-01T00:00:00Z')").run(customerId);
    sqlite.prepare("INSERT INTO autopilot_locks (customer_id, locked_at) VALUES (?, '2026-12-01T00:00:00Z')").run(customerId);
    sqlite.prepare("INSERT INTO model_usage (id, customer_id, purpose, model, input_tokens, output_tokens, created_at) VALUES ('mu1', ?, 'p', 'm', 1, 1, '2026-12-01T00:00:00Z')").run(customerId);
    sqlite.prepare("INSERT INTO instruction_revisions (customer_id, lane_id, revision, body, author, created_at) VALUES (?, 'website', 1, 'b', 'operator', '2026-12-01T00:00:00Z')").run(customerId);
    sqlite.prepare("INSERT INTO project_credentials (project_id, workspace_id, token, scopes_json, issued_at, customer_id) VALUES ('proj-1', 'ws-1', 'cseo_plain', '[\"document:read\"]', '2026-12-01T00:00:00Z', ?)").run(customerId);
    sqlite.prepare("INSERT INTO tenant_provisioning (customer_id, step, state, attempts, updated_at) VALUES (?, 'crawlseo_project', 'done', 1, '2026-12-01T00:00:00Z')").run(customerId);
  }

  it("dry-runs per-table counts and Editorial post count, then apply removes every D1 row and the Clerk organization", async () => {
    env.set("EDITORIAL_URL", "https://editorial.test");
    env.set("EDITORIAL_TOKEN", "fixture-editorial-token");
    seedDeletable("cust-del");
    handler = (call) => {
      if (call.method === "DELETE" && call.url.startsWith("https://editorial.test/v1/tenants/cust-del")) {
        return { body: { posts: 2, jobs: 1, artifacts: 2, events: 3, receipts: 2, artifact_files: 4 } };
      }
      return { body: {} };
    };
    const database = state.database as Parameters<typeof deleteCustomer>[0];
    const dry = await deleteCustomer(database, "cust-del");
    expect(dry.dryRun).toBe(true);
    expect(dry.counts).toMatchObject({
      customers: 1,
      bindings: 4,
      business_profiles: 1,
      intake_messages: 1,
      market_research: 1,
      content_jobs: 1,
      content_job_runs: 1,
      project_credentials: 1,
      tenant_provisioning: 1,
      sites: 1,
      site_connections: 1,
      site_agents: 1,
      site_writes: 1,
      site_releases: 1,
      site_reviews: 1,
      publish_operations: 1,
      code_proposals: 1,
      pending_changes: 1,
      photo_downloads: 1,
      feed_stories: 1,
      hub_runs: 1,
      research_ratings: 1,
      site_domains_bought: 1,
      subscriptions: 1,
      items: 1,
      runs: 1,
      run_artifacts: 1,
      idea_runs: 1,
      autopilot_steps: 1,
      autopilot_locks: 1,
      model_usage: 1,
      instruction_revisions: 1,
    });
    expect(dry.sites).toEqual(["site-1"]);
    expect(dry.clerkOrganization).toEqual({ id: "org_fixture_1", deleted: false });
    expect(dry.editorial.counts).toEqual([
      {
        tenant: "cust-del",
        configured: true,
        applied: false,
        counts: { posts: 2, jobs: 1, artifacts: 2, events: 3, receipts: 2, artifact_files: 4 },
        error: null,
        status: 200,
      },
    ]);
    expect(dry.editorial.note).toContain("Editorial DELETE /v1/tenants/{tenant}");
    expect(
      calls.some(
        (call) =>
          call.method === "DELETE" &&
          call.url === "https://editorial.test/v1/tenants/cust-del",
      ),
    ).toBe(true);
    expect(calls.some((call) => call.url.includes("apply=1"))).toBe(false);
    expect(state.deleteOrganization).not.toHaveBeenCalled();
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM customers WHERE id = 'cust-del'").get()).toEqual({ n: 1 });

    const applied = await deleteCustomer(database, "cust-del", { apply: true });
    expect(applied.dryRun).toBe(false);
    expect(applied.editorial.counts[0]).toMatchObject({ tenant: "cust-del", applied: true, error: null });
    expect(
      calls.some(
        (call) =>
          call.method === "DELETE" &&
          call.url === "https://editorial.test/v1/tenants/cust-del?apply=1",
      ),
    ).toBe(true);
    expect(applied.clerkOrganization).toEqual({ id: "org_fixture_1", deleted: true });
    expect(state.deleteOrganization).toHaveBeenCalledWith("org_fixture_1");
    for (const table of [
      "bindings",
      "business_profiles",
      "intake_messages",
      "market_research",
      "content_jobs",
      "content_job_runs",
      "project_credentials",
      "tenant_provisioning",
      "sites",
      "site_connections",
      "site_agents",
      "site_writes",
      "site_releases",
      "site_reviews",
      "publish_operations",
      "code_proposals",
      "pending_changes",
      "photo_downloads",
      "feed_stories",
      "hub_runs",
      "site_uptime",
      "research_ratings",
      "site_domains_bought",
      "subscriptions",
      "items",
      "runs",
      "run_artifacts",
      "idea_runs",
      "autopilot_steps",
      "autopilot_locks",
      "model_usage",
      "instruction_revisions",
    ]) {
      const row = sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
      expect(row.n, table).toBe(0);
    }
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM customers WHERE id = 'cust-del'").get()).toEqual({ n: 0 });
  });

  it("counts and deletes integration_cache rows under a 100-character prefix without a long LIKE pattern", async () => {
    env.set("EDITORIAL_URL", "https://editorial.test");
    env.set("EDITORIAL_TOKEN", "fixture-editorial-token");
    const customerId = `cust-${"p".repeat(84)}_`;
    // The cache key names the project by the platform's URL-encoded ref, `platform%3A<customerId>`.
    const projectId = encodeURIComponent(`platform:${customerId}`);
    expect(projectId).toHaveLength(101);
    seedCustomer(sqlite, customerId);
    seedBinding(sqlite, customerId, "editorial_tenant", customerId);
    const prefix = `crawlseo:/api/internal/platform/projects/${projectId}/`;
    const insertCache = sqlite.prepare("INSERT INTO integration_cache (key, body, fetched_at) VALUES (?, '{}', '2026-12-01T00:00:00Z')");
    insertCache.run(`${prefix}overview`);
    insertCache.run(`${prefix}analytics?window=30`);
    // A sibling project sharing the prefix up to its last character, and an unrelated project.
    insertCache.run(`crawlseo:/api/internal/platform/projects/${projectId}x/overview`);
    insertCache.run("crawlseo:/api/internal/platform/projects/other-project/overview");
    handler = (call) => {
      if (call.method === "DELETE" && call.url.startsWith(`https://editorial.test/v1/tenants/${customerId}`)) {
        return { body: { posts: 0 } };
      }
      return { body: {} };
    };

    // D1 rejects LIKE patterns beyond ~56 characters with SQLITE_ERROR 7500.
    const guarded = (database: D1Database): D1Database => {
      const wrap = (statement: D1PreparedStatement, query: string): D1PreparedStatement => ({
        bind: (...values) => {
          if (/\bLIKE\b/i.test(query) && values.some((value) => typeof value === "string" && value.length >= 56)) {
            throw new Error("D1_ERROR: LIKE or GLOB pattern too complex: SQLITE_ERROR");
          }
          return wrap(statement.bind(...values), query);
        },
        first: () => statement.first(),
        all: () => statement.all(),
        run: () => statement.run(),
      });
      return {
        prepare: (query) => wrap(database.prepare(query), query),
        batch: (statements) => database.batch(statements),
      };
    };
    const database = guarded(state.database as D1Database);

    const dry = await deleteCustomer(database, customerId);
    expect(dry.counts.integration_cache).toBe(2);
    expect(dry.counts.customers).toBe(1);

    const applied = await deleteCustomer(database, customerId, { apply: true });
    expect(applied.dryRun).toBe(false);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM integration_cache WHERE substr(key, 1, ?) = ?").get(prefix, prefix)).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT key FROM integration_cache ORDER BY key").all()).toEqual([
      { key: "crawlseo:/api/internal/platform/projects/other-project/overview" },
      { key: `crawlseo:/api/internal/platform/projects/${projectId}x/overview` },
    ]);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM customers WHERE id = ?").get(customerId)).toEqual({ n: 0 });
  });

  it("refuses to delete a customer with an active subscription", async () => {
    seedDeletable("cust-del");
    sqlite.prepare("UPDATE subscriptions SET status = 'active' WHERE customer_id = 'cust-del'").run();
    const database = state.database as Parameters<typeof deleteCustomer>[0];
    await expect(deleteCustomer(database, "cust-del", { apply: true })).rejects.toBeInstanceOf(DeprovisionRefused);
    expect(state.deleteOrganization).not.toHaveBeenCalled();
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM customers WHERE id = 'cust-del'").get()).toEqual({ n: 1 });
  });

  it("asks Stripe about a subscription row: refuses while live or unconfirmed, deletes once Stripe says canceled", async () => {
    seedDeletable("cust-del");
    env.set("STRIPE_SECRET_KEY", "sk_test_fixture");
    sqlite.prepare("UPDATE subscriptions SET stripe_subscription_id = 'sub_live' WHERE customer_id = 'cust-del'").run();
    const database = state.database as Parameters<typeof deleteCustomer>[0];
    const stripeAnswer = { status: 200, body: { status: "active" } as unknown };
    handler = (call) => (call.url.startsWith("https://api.stripe.com/v1/subscriptions/sub_live") ? stripeAnswer : { body: {} });
    await expect(deleteCustomer(database, "cust-del", { apply: true })).rejects.toBeInstanceOf(DeprovisionRefused);
    stripeAnswer.status = 500;
    stripeAnswer.body = { error: { message: "down" } };
    await expect(deleteCustomer(database, "cust-del", { apply: true })).rejects.toBeInstanceOf(DeprovisionRefused);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM customers WHERE id = 'cust-del'").get()).toEqual({ n: 1 });
    stripeAnswer.status = 200;
    stripeAnswer.body = { status: "canceled" };
    await deleteCustomer(database, "cust-del", { apply: true });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM subscriptions WHERE customer_id = 'cust-del'").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM customers WHERE id = 'cust-del'").get()).toEqual({ n: 0 });
  });

  it("ops DELETE returns 500 with the failing step and a secret-free reason", async () => {
    env.set("OPS_TOKEN", "fixture-ops-token");
    seedBinding(sqlite, "cust-a", "crawlseo_project", "proj-1");
    handler = (call) => {
      if (call.method === "DELETE" && call.url.endsWith("/tenants/cust-a")) {
        return { status: 500, body: { error: "upstream exploded Bearer super-secret-token-value" } };
      }
      return { body: {} };
    };
    const response = await opsDelete(
      new Request("https://platform.test/api/ops/tenant-provision?customerId=cust-a", {
        method: "DELETE",
        headers: { authorization: "Bearer fixture-ops-token" },
      }),
    );
    expect(response.status).toBe(500);
    const body = (await response.json()) as { error: string; step: string; reason: string };
    expect(body.error).toBe("deprovision_failed");
    expect(body.step).toBe("crawlseo_retire");
    expect(body.reason).toContain("500");
    expect(JSON.stringify(body)).not.toContain("super-secret-token-value");
  });

  it("aborts apply on an Editorial 409 before deleting any dashboard row or Clerk organization", async () => {
    env.set("EDITORIAL_URL", "https://editorial.test");
    env.set("EDITORIAL_TOKEN", "fixture-editorial-token");
    seedDeletable("cust-del");
    handler = (call) => {
      if (call.method === "DELETE" && call.url.startsWith("https://editorial.test/v1/tenants/cust-del")) {
        return { status: 409, body: { error: "tenant 'cust-del' has 2 post(s) in an active state", active_posts: 2 } };
      }
      return { body: {} };
    };
    const database = state.database as Parameters<typeof deleteCustomer>[0];
    const dry = await deleteCustomer(database, "cust-del");
    expect(dry.dryRun).toBe(true);
    expect(dry.editorial.counts[0]).toMatchObject({ tenant: "cust-del", error: expect.stringContaining("2 post"), status: 409 });
    await expect(deleteCustomer(database, "cust-del", { apply: true })).rejects.toBeInstanceOf(EditorialDeleteRefused);
    expect(state.deleteOrganization).not.toHaveBeenCalled();
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM customers WHERE id = 'cust-del'").get()).toEqual({ n: 1 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM site_agents").get()).toEqual({ n: 1 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM bindings WHERE customer_id = 'cust-del'").get()).toEqual({ n: 4 });
  });

  it("ops DELETE ?deleteCustomer=1 is dry-run by default and apply=1 runs deprovision + deleteCustomer", async () => {
    env.set("OPS_TOKEN", "fixture-ops-token");
    env.set("EDITORIAL_URL", "https://editorial.test");
    env.set("EDITORIAL_TOKEN", "fixture-editorial-token");
    seedDeletable("cust-ops");
    handler = (call) => {
      if (call.method === "DELETE" && call.url.startsWith("https://editorial.test/v1/tenants/cust-ops")) {
        return { body: { posts: 1, jobs: 0, artifacts: 1, events: 1, receipts: 1, artifact_files: 2 } };
      }
      if (call.method === "DELETE" && call.url.endsWith("/tenants/cust-ops")) {
        return { body: { retired: { project: 1, sites: 1, credentials: 1, grants: 0 } } };
      }
      if (call.method === "DELETE" && call.url.includes("/sites/")) return { status: 404, body: { error: "not found" } };
      return { body: {} };
    };
    const auth = { authorization: "Bearer fixture-ops-token" };
    const dryResponse = await opsDelete(
      new Request("https://platform.test/api/ops/tenant-provision?customerId=cust-ops&deleteCustomer=1", { method: "DELETE", headers: auth }),
    );
    expect(dryResponse.status).toBe(200);
    const dry = (await dryResponse.json()) as {
      dryRun: boolean;
      counts: Record<string, number>;
      editorial: { counts: { counts: Record<string, number> | null }[] };
    };
    expect(dry.dryRun).toBe(true);
    expect(dry.counts.business_profiles).toBe(1);
    expect(dry.editorial.counts[0]?.counts?.posts).toBe(1);
    // No destructive call in dry-run: Editorial is asked to count only, and nothing is deleted.
    expect(calls.some((call) => call.url.includes("apply=1"))).toBe(false);
    expect(calls.some((call) => call.method === "DELETE" && call.url.includes("crawlseo.test"))).toBe(false);
    expect(state.deleteOrganization).not.toHaveBeenCalled();

    const applyResponse = await opsDelete(
      new Request("https://platform.test/api/ops/tenant-provision?customerId=cust-ops&deleteCustomer=1&apply=1", {
        method: "DELETE",
        headers: auth,
      }),
    );
    expect(applyResponse.status).toBe(200);
    const applied = (await applyResponse.json()) as {
      dryRun: boolean;
      counts: Record<string, number>;
      deprovision: { sitesDeleted: number };
      clerkOrganization: { deleted: boolean } | null;
    };
    expect(applied.dryRun).toBe(false);
    expect(applied.counts.customers).toBe(1);
    expect(applied.deprovision.sitesDeleted).toBe(1);
    expect(applied.clerkOrganization?.deleted).toBe(true);
    const editorialApplyIndex = calls.findIndex(
      (call) => call.method === "DELETE" && call.url === "https://editorial.test/v1/tenants/cust-ops?apply=1",
    );
    const deprovisionIndex = calls.findIndex(
      (call) => call.method === "DELETE" && call.url.endsWith("/tenants/cust-ops") && call.url.includes("crawlseo.test"),
    );
    expect(editorialApplyIndex).toBeGreaterThanOrEqual(0);
    expect(deprovisionIndex).toBeGreaterThan(editorialApplyIndex);
    expect(state.deleteOrganization).toHaveBeenCalledWith("org_fixture_1");
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM customers WHERE id = 'cust-ops'").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM business_profiles WHERE customer_id = 'cust-ops'").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM site_agents").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM bindings WHERE customer_id = 'cust-ops'").get()).toEqual({ n: 0 });
  });

  it("ops DELETE apply returns 409 on Editorial active posts without deprovisioning or deleting dashboard rows", async () => {
    env.set("OPS_TOKEN", "fixture-ops-token");
    env.set("EDITORIAL_URL", "https://editorial.test");
    env.set("EDITORIAL_TOKEN", "fixture-editorial-token");
    seedDeletable("cust-ops");
    handler = (call) => {
      if (call.method === "DELETE" && call.url.startsWith("https://editorial.test/v1/tenants/cust-ops")) {
        return { status: 409, body: { error: "tenant 'cust-ops' has 1 post(s) in an active state", active_posts: 1 } };
      }
      return { body: {} };
    };
    const response = await opsDelete(
      new Request("https://platform.test/api/ops/tenant-provision?customerId=cust-ops&deleteCustomer=1&apply=1", {
        method: "DELETE",
        headers: { authorization: "Bearer fixture-ops-token" },
      }),
    );
    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: string; activePosts: number };
    expect(body).toMatchObject({ error: "editorial_active_posts", activePosts: 1 });
    expect(calls.some((call) => call.url.includes("crawlseo.test"))).toBe(false);
    expect(state.deleteOrganization).not.toHaveBeenCalled();
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM customers WHERE id = 'cust-ops'").get()).toEqual({ n: 1 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM site_agents").get()).toEqual({ n: 1 });
  });
});


describe("existing customer rollout (adoption and preview)", () => {
  it("deploying changes nothing for an existing customer: the sweep does not create or run rows", async () => {
    const database = state.database as Parameters<typeof sweepForDeployTest>[0];
    seedBinding(sqlite, "cust-a", "crawlseo_project", "proj-legacy");
    seedBinding(sqlite, "cust-a", "crawlseo_site", "site-legacy");
    seedSite("site-a");
    const result = await sweepForDeployTest(database, Date.now() + 60_000, 25);
    expect(result).toEqual({ customers: 0, steps: 0, failed: 0 });
    expect(calls).toHaveLength(0);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM tenant_provisioning WHERE customer_id = 'cust-a'").get()).toEqual({ n: 0 });
  });

  it("keeps an existing project and site through the idempotent PUTs, keeping the stored credential row", async () => {
    seedBinding(sqlite, "cust-a", "crawlseo_project", "proj-legacy");
    seedBinding(sqlite, "cust-a", "crawlseo_site", "site-legacy");
    seedSite("site-a");
    sqlite
      .prepare("INSERT INTO project_credentials (project_id, workspace_id, token, scopes_json, issued_at) VALUES ('proj-legacy', 'ws-legacy', 'cseo_legacy_keep', '[\"document:read\"]', '2026-12-01T00:00:00Z')")
      .run();
    handler = (call) => {
      if (call.method === "PUT" && call.url.endsWith("/tenants/cust-a")) {
        return { body: { projectId: "proj-legacy", workspaceId: "ws-legacy", created: false, adopted: true } };
      }
      if (call.method === "PUT" && call.url.endsWith("/tenants/cust-a/sites/site-a")) {
        return { body: { siteId: "site-legacy", created: false, crawlQueued: false, vitalsQueued: false } };
      }
      return { body: {} };
    };
    const database = state.database as Parameters<typeof ensureTenantProvisioned>[0];
    const rows = await ensureTenantProvisioned(database, "cust-a");
    // The tenant PUT names the account only (CrawlSEO finds `platform:<customerId>`); the site PUT
    // is always made (CrawlSEO adopts by host). A legacy binding is neither read nor rewritten.
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      `PUT ${BASE}/api/internal/platform/tenants/cust-a`,
      `PUT ${BASE}/api/internal/platform/tenants/cust-a/sites/site-a`,
    ]);
    expect(calls[0]!.body).toEqual({ name: "Fixture Co" });
    expect(calls[1]!.body).toMatchObject({ url: "https://site-a.weareheadless.site", name: "Fixture Site" });
    expect(rows.map((row) => [row.step, row.state, row.detail])).toEqual([
      ["crawlseo_project", "done", JSON.stringify({ adopted: "proj-legacy" })],
      ["crawlseo_site:site-a", "done", null],
    ]);
    const bindings = sqlite.prepare("SELECT system, value, note FROM bindings WHERE customer_id = 'cust-a' ORDER BY system").all();
    expect(bindings).toEqual([
      { system: "crawlseo_project", value: "proj-legacy", note: null },
      { system: "crawlseo_site", value: "site-legacy", note: null },
    ]);
    // The stored credential row is preserved untouched (the reseal route migrates it); no reissue.
    expect(sqlite.prepare("SELECT token, token_sealed FROM project_credentials WHERE project_id = 'proj-legacy'").get()).toEqual({
      token: "cseo_legacy_keep",
      token_sealed: null,
    });
    // A second ensure is a no-op and calls nothing.
    await ensureTenantProvisioned(database, "cust-a");
    expect(calls).toHaveLength(2);
  });

  it("blocks the project step with CrawlSEO's reason when the tenant PUT conflicts (409)", async () => {
    seedBinding(sqlite, "cust-a", "crawlseo_project", "proj-legacy");
    seedSite("site-a");
    handler = (call) => {
      if (call.method === "PUT" && call.url.endsWith("/tenants/cust-a")) {
        return { status: 409, body: { error: "Project proj-legacy is already linked to another workspace" } };
      }
      return { body: {} };
    };
    const database = state.database as Parameters<typeof ensureTenantProvisioned>[0];
    const rows = await ensureTenantProvisioned(database, "cust-a");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toEqual({ name: "Fixture Co" });
    const project = rows.find((row) => row.step === "crawlseo_project")!;
    expect(project.state).toBe("blocked");
    expect(project.attempts).toBe(1);
    expect(project.nextAttemptAt).toBeNull();
    expect(project.lastError).toContain("409");
    expect(project.lastError).toContain("Project proj-legacy is already linked to another workspace");
    const site = rows.find((row) => row.step === "crawlseo_site:site-a")!;
    expect(site.state).toBe("pending");
  });

  it("runs every site of a multi-site account through the idempotent PUT and writes no binding", async () => {
    seedCustomer(sqlite, "cust-multi");
    seedBinding(sqlite, "cust-multi", "crawlseo_project", "proj-1");
    seedBinding(sqlite, "cust-multi", "crawlseo_site", "crawl-1");
    sqlite
      .prepare("INSERT INTO project_credentials (project_id, workspace_id, token, scopes_json, issued_at) VALUES ('proj-1', 'ws-1', 'cseo_multi_keep', '[\"document:read\"]', '2026-12-01T00:00:00Z')")
      .run();
    sqlite.prepare("UPDATE bindings SET note = 'site:site-1' WHERE customer_id = 'cust-multi' AND value = 'crawl-1'").run();
    sqlite
      .prepare("INSERT INTO sites (id, customer_id, name, url, status, provider) VALUES ('site-1', 'cust-multi', 'One', 'https://one.weareheadless.site', 'ready', 'emdash')")
      .run();
    sqlite
      .prepare("INSERT INTO sites (id, customer_id, name, url, status, provider) VALUES ('site-2', 'cust-multi', 'Two', 'https://two.weareheadless.site', 'ready', 'emdash')")
      .run();
    handler = (call) => {
      if (call.method === "PUT" && call.url.endsWith("/tenants/cust-multi")) {
        return { body: { projectId: "proj-1", workspaceId: "ws-1", created: false, adopted: true } };
      }
      if (call.method === "PUT" && call.url.includes("/sites/site-1")) {
        return { body: { siteId: "crawl-1", created: false, crawlQueued: false, vitalsQueued: false } };
      }
      if (call.method === "PUT" && call.url.includes("/sites/site-2")) {
        return { body: { siteId: "crawl-2", created: true, crawlQueued: true, vitalsQueued: false } };
      }
      return { body: {} };
    };
    const database = state.database as Parameters<typeof ensureTenantProvisioned>[0];
    const plan = await planTenantProvisioning(database, "cust-multi");
    // Every step runs the idempotent PUT: CrawlSEO keeps what it already holds for the account.
    expect(plan?.steps.map((step) => [step.step, step.action, step.adoptedId])).toEqual([
      ["crawlseo_project", "run", null],
      ["crawlseo_site:site-1", "run", null],
      ["crawlseo_site:site-2", "run", null],
    ]);
    const rows = await ensureTenantProvisioned(database, "cust-multi");
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      `PUT ${BASE}/api/internal/platform/tenants/cust-multi`,
      `PUT ${BASE}/api/internal/platform/tenants/cust-multi/sites/site-1`,
      `PUT ${BASE}/api/internal/platform/tenants/cust-multi/sites/site-2`,
    ]);
    expect(calls[0]!.body).toEqual({ name: "Fixture cust-multi" });
    expect(rows.find((row) => row.step === "crawlseo_project")?.detail).toBe(JSON.stringify({ adopted: "proj-1" }));
    expect(rows.find((row) => row.step === "crawlseo_site:site-1")?.state).toBe("done");
    expect(rows.find((row) => row.step === "crawlseo_site:site-1")?.detail).toBeNull();
    expect(rows.find((row) => row.step === "crawlseo_site:site-2")?.state).toBe("done");
    expect(rows.find((row) => row.step === "crawlseo_site:site-2")?.detail).toBeNull();
    // No binding is written for the new site; the legacy one is left for migration 0072.
    const siteBindings = sqlite
      .prepare("SELECT value, note FROM bindings WHERE customer_id = 'cust-multi' AND system = 'crawlseo_site' ORDER BY value")
      .all();
    expect(siteBindings).toEqual([{ value: "crawl-1", note: "site:site-1" }]);
  });

  it("POST ?dryRun=1 previews adopt/run steps per customer without writing or calling CrawlSEO", async () => {
    env.set("OPS_TOKEN", "fixture-ops-token");
    seedBinding(sqlite, "cust-a", "crawlseo_project", "proj-legacy");
    seedBinding(sqlite, "cust-a", "crawlseo_site", "site-legacy");
    seedSite("site-a");
    const response = await opsPost(
      new Request("https://platform.test/api/ops/tenant-provision?dryRun=1", {
        method: "POST",
        headers: { authorization: "Bearer fixture-ops-token", "content-type": "application/json" },
        body: JSON.stringify({ customerId: "cust-a" }),
      }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      dryRun: boolean;
      customerId: string;
      steps: { step: string; action: string; adoptedId: string | null; reason: string }[];
    };
    expect(body.dryRun).toBe(true);
    expect(body.customerId).toBe("cust-a");
    expect(body.steps.map((step) => [step.step, step.action, step.adoptedId])).toEqual([
      ["crawlseo_project", "run", null],
      ["crawlseo_site:site-a", "run", null],
    ]);
    expect(calls).toHaveLength(0);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM tenant_provisioning WHERE customer_id = 'cust-a'").get()).toEqual({ n: 0 });
  });

  it("GET ?all=1 lists every active customer's adopted and missing steps without writing", async () => {
    env.set("OPS_TOKEN", "fixture-ops-token");
    seedBinding(sqlite, "cust-a", "crawlseo_project", "proj-legacy");
    seedBinding(sqlite, "cust-a", "crawlseo_site", "site-legacy");
    seedSite("site-a");
    seedCustomer(sqlite, "cust-new");
    sqlite.prepare("UPDATE customers SET name = 'New Fixture' WHERE id = 'cust-new'").run();
    sqlite
      .prepare("INSERT INTO sites (id, customer_id, name, url, status, provider) VALUES ('site-new', 'cust-new', 'New', 'https://new.weareheadless.site', 'ready', 'emdash')")
      .run();
    const response = await opsGet(
      new Request("https://platform.test/api/ops/tenant-provision?all=1", {
        method: "GET",
        headers: { authorization: "Bearer fixture-ops-token" },
      }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      dryRun: boolean;
      customers: { customerId: string; steps: { step: string; action: string; adoptedId: string | null }[] }[];
    };
    expect(body.dryRun).toBe(true);
    const old = body.customers.find((entry) => entry.customerId === "cust-a")!;
    expect(old.steps.map((step) => [step.step, step.action, step.adoptedId])).toEqual([
      ["crawlseo_project", "run", null],
      ["crawlseo_site:site-a", "run", null],
    ]);
    const fresh = body.customers.find((entry) => entry.customerId === "cust-new")!;
    expect(fresh.steps.map((step) => [step.step, step.action])).toEqual([
      ["crawlseo_project", "run"],
      ["crawlseo_site:site-new", "run"],
    ]);
    expect(calls).toHaveLength(0);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM tenant_provisioning").get()).toEqual({ n: 0 });
  });
});

describe("platform site provisioning steps", () => {
  it("queues site_repo and workspace steps only for a platform site and runs them idempotently", async () => {
    const customerId = "cust-plat";
    seedCustomer(sqlite, customerId);
    sqlite.prepare("UPDATE customers SET name = ? WHERE id = ?").run("Platform Co", customerId);
    sqlite
      .prepare(
        "INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, created_at, updated_at) VALUES ('site-plat', ?, 'Platform', 'https://site-plat.weareheadless.site', 'ready', 'emdash', 'platform', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
      )
      .run(customerId);
    sqlite
      .prepare(
        "INSERT INTO tenant_provisioning (customer_id, step, state, attempts, updated_at) VALUES (?, 'crawlseo_project', 'done', 1, '2026-12-01T00:00:00Z')",
      )
      .run(customerId);

    const { requestPlatformSiteProvisioning } = await import("@/lib/tenant-provisioning");
    const database = state.database as Parameters<typeof requestPlatformSiteProvisioning>[0];
    await requestPlatformSiteProvisioning(database, customerId, "site-plat");
    expect((await readTenantProvisioning(database, customerId)).map((row) => row.step)).toEqual([
      "crawlseo_project",
      "crawlseo_site:site-plat",
      "site_repo:site-plat",
      "workspace:site-plat",
    ]);

    env.set("GITHUB_CODE_TOKEN", "github-code-fixture");
    env.set("GITHUB_PLATFORM_REPO", "weareheadless/platform");
    const calls: Array<{ method: string; path: string }> = [];
    const platformEntry = { path: "package.json", mode: "100644", type: "blob", sha: "a".repeat(40) };
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input));
        const method = (init?.method ?? "GET").toUpperCase();
        const path = url.pathname;
        calls.push({ method, path });
        if (url.hostname === "crawlseo.test") {
          if (method === "PUT" && path.endsWith("/tenants/cust-plat/sites/site-plat")) {
            return json({ siteId: "crawl-plat", created: true, crawlQueued: true, vitalsQueued: false });
          }
          return json({});
        }
        if (method === "GET" && path === "/repos/weareheadless/platform/git/ref/heads/main") return json({ object: { sha: "b".repeat(40) } });
        if (method === "GET" && path === `/repos/weareheadless/platform/git/commits/${"b".repeat(40)}`) return json({ tree: { sha: "c".repeat(40) } });
        if (method === "GET" && path === `/repos/weareheadless/platform/git/trees/${"c".repeat(40)}`) return json({ tree: [{ path: "front", type: "tree", sha: "d".repeat(40) }] });
        if (method === "GET" && path === `/repos/weareheadless/platform/git/trees/${"d".repeat(40)}`) return json({ truncated: false, tree: [platformEntry] });
        if (method === "GET" && path.startsWith("/repos/weareheadless/platform/git/blobs/")) return new Response("export {}", { status: 200 });
        if (method === "GET" && path === "/repos/weareheadless/site-plat-site") return json({ message: "Not Found" }, 404);
        if (method === "POST" && path === "/orgs/weareheadless/repos") return json({ full_name: "weareheadless/site-plat-site", private: true }, 201);
        if (method === "PUT" && path === "/repos/weareheadless/site-plat-site/contents/.wh-initialize") return json({ commit: { sha: "2".repeat(40) } }, 201);
        if (method === "POST" && path === "/graphql") return json({ data: { createCommitOnBranch: { commit: { oid: "3".repeat(40) } } } });
        if (method === "PATCH" && path === "/repos/weareheadless/site-plat-site") return json({ default_branch: "main" });
        if (method === "GET" && path === "/repos/weareheadless/site-plat-site/git/ref/heads/main") return json({ message: "Not Found" }, 404);
        return json({ body: {} });
      }),
    );

    const builder = (await import("@/lib/tenant-provisioning")).ensureTenantProvisioned;
    const rows = await builder(database, customerId);
    const byStep = new Map(rows.map((row) => [row.step, row]));
    expect(byStep.get("crawlseo_site:site-plat")?.state).toBe("done");
    expect(byStep.get("site_repo:site-plat")?.state).toBe("done");
    expect(byStep.get("workspace:site-plat")?.state).toBe("done");
    expect(JSON.parse(byStep.get("site_repo:site-plat")?.detail ?? "{}")).toMatchObject({
      repository: "weareheadless/site-plat-site",
      templateBasis: "default",
    });
    expect(sqlite.prepare("SELECT code_repo FROM sites WHERE id = 'site-plat'").get()).toEqual({ code_repo: "weareheadless/site-plat-site" });
    const agent = sqlite.prepare("SELECT workspace_id, token, token_sealed FROM site_agents WHERE site_id = 'site-plat'").get() as {
      workspace_id: string;
      token: string | null;
      token_sealed: string;
    };
    expect(agent.workspace_id).toBe("site-plat");
    expect(agent.token).toBeNull();
    expect(agent.token_sealed).not.toContain("token");

    // Re-running does no further external work.
    const before = calls.length;
    const again = await builder(database, customerId);
    expect(again.every((row) => row.state === "done")).toBe(true);
    expect(calls.length).toBe(before);
  });

  it("does not queue platform steps for a Wix site", async () => {
    seedCustomer(sqlite, "cust-w");
    sqlite
      .prepare(
        "INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, created_at, updated_at) VALUES ('site-w', 'cust-w', 'Wix', 'https://www.wix.test', 'ready', 'wix', 'wix', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
      )
      .run();
    const { requestPlatformSiteProvisioning } = await import("@/lib/tenant-provisioning");
    const database = state.database as Parameters<typeof requestPlatformSiteProvisioning>[0];
    await requestPlatformSiteProvisioning(database, "cust-w", "site-w");
    const steps = (await readTenantProvisioning(database, "cust-w")).map((row) => row.step);
    expect(steps).toEqual([]);
  });
});
