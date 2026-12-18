import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => new Map<string, string>());
const state = vi.hoisted(() => ({ database: null as unknown }));

vi.mock("@/lib/env", () => ({
  setting: async (name: string) => env.get(name) ?? null,
  requireSetting: async (name: string) => {
    const value = env.get(name);
    if (!value) throw new Error(`${name} is not configured`);
    return value;
  },
}));
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));

import { POST as registerWorker } from "@/app/api/ops/site-register-worker/route";
import { resolveAgentToken } from "@/lib/site-agent-api";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const OPS = "ops-token-fixture";
const KEY = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
const ACCOUNT = "804e0000000000000000000000000000";
const D1 = "830aa6e6-d1bb-4cfa-98cf-b7c8e5284755";

let sqlite: ReturnType<typeof testDatabase>["sqlite"];
let database: ReturnType<typeof testDatabase>["database"];

function body(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    customerId: "cust-1",
    siteId: "alaguillotine",
    name: "Alaguillotine",
    url: "https://alaguillotine.com",
    domains: ["alaguillotine.com", "fuckyouelon.net"],
    codeRepo: "weareheadless/alaguillotine",
    workerScript: "alaguillotine",
    cloudflareAccountId: ACCOUNT,
    d1DatabaseId: D1,
    ...overrides,
  };
}

function request(payload: unknown, token: string | null = OPS): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  return new Request("https://platform.test/api/ops/site-register-worker", {
    method: "POST",
    headers,
    body: typeof payload === "string" ? payload : JSON.stringify(payload),
  });
}

function siteRows() {
  return sqlite.prepare("SELECT * FROM sites WHERE id = 'alaguillotine'").get() as Record<string, unknown> | undefined;
}

function connectionRows() {
  return sqlite.prepare("SELECT * FROM site_connections WHERE site_id = 'alaguillotine'").all() as Record<string, unknown>[];
}

function agentRows() {
  return sqlite.prepare("SELECT * FROM site_agents WHERE site_id = 'alaguillotine'").all() as Record<string, unknown>[];
}

let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  const made = testDatabase();
  sqlite = made.sqlite;
  state.database = made.database;
  env.clear();
  env.set("OPS_TOKEN", OPS);
  env.set("SITE_TOKEN_KEY_STORE", KEY);
  seedCustomer(sqlite, "cust-1");
  seedCustomer(sqlite, "cust-2");
  fetchSpy = vi.fn(async () => {
    throw new Error("no external call is allowed from registration");
  });
  vi.stubGlobal("fetch", fetchSpy);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST /api/ops/site-register-worker", () => {
  it("refuses missing or wrong OPS_TOKEN and malformed JSON", async () => {
    expect((await registerWorker(request(body(), null))).status).toBe(403);
    expect((await registerWorker(request(body(), "wrong"))).status).toBe(403);
    expect((await registerWorker(request("{not json"))).status).toBe(400);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM sites").get()).toEqual({ n: 0 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("refuses unknown fields without echoing their value, and validates every input", async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ apiToken: "leaked-secret-value" }, "unexpected_field"],
      [{ customerId: "" }, "customerId_required"],
      [{ siteId: "Bad_ID" }, "invalid_site_id"],
      [{ url: "http://alaguillotine.com" }, "invalid_url"],
      [{ url: "https://alaguillotine.com/path" }, "invalid_url"],
      [{ url: "https://user:pass@alaguillotine.com" }, "invalid_url"],
      [{ codeRepo: "alaguillotine" }, "invalid_code_repo"],
      [{ codeRepo: "weareheadless/alaguillotine.git" }, "invalid_code_repo"],
      [{ workerScript: "bad script" }, "invalid_worker_script"],
      [{ cloudflareAccountId: "short" }, "invalid_cloudflare_account_id"],
      [{ d1DatabaseId: "not-a-uuid" }, "invalid_d1_database_id"],
      [{ domain: "https://alaguillotine.com" }, "invalid_domain"],
      [{ domains: "alaguillotine.com" }, "invalid_domains"],
      [{ domains: ["alaguillotine.com", "bad domain"] }, "invalid_domains"],
      [{ branch: "-bad" }, "invalid_branch"],
      [{ branch: "main..other" }, "invalid_branch"],
      [{ name: " " }, "invalid_name"],
    ];
    for (const [override, error] of cases) {
      const response = await registerWorker(request(body(override)));
      expect(response.status, error).toBe(400);
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({ error });
      expect(text).not.toContain("leaked-secret-value");
    }
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM sites").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM site_agents").get()).toEqual({ n: 0 });
  });

  it("reports a dry run without writing rows or calling any external service", async () => {
    const response = await registerWorker(request(body({ dryRun: true })));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      dryRun: true,
      customerId: "cust-1",
      siteId: "alaguillotine",
      name: "Alaguillotine",
      url: "https://alaguillotine.com",
      domain: "alaguillotine.com",
      domains: ["alaguillotine.com", "fuckyouelon.net"],
      codeRepo: "weareheadless/alaguillotine",
      hosting: "worker",
      branch: "main",
      worker: { script: "alaguillotine", accountId: ACCOUNT, d1DatabaseId: D1 },
      siteExists: false,
      connectionExists: false,
      workspaceConfigured: false,
      action: "create",
    });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM sites").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM site_connections").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM site_agents").get()).toEqual({ n: 0 });
    expect(fetchSpy).not.toHaveBeenCalled();

    const missing = await registerWorker(request(body({ customerId: "missing", dryRun: true })));
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "no_such_customer" });
  });

  it("registers the site, its non-secret worker config and a sealed workspace row", async () => {
    const response = await registerWorker(request(body()));
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain("token");
    const answer = JSON.parse(text) as Record<string, any>;
    expect(answer).toMatchObject({
      dryRun: false,
      customerId: "cust-1",
      siteId: "alaguillotine",
      name: "Alaguillotine",
      url: "https://alaguillotine.com",
      domain: "alaguillotine.com",
      domains: ["alaguillotine.com", "fuckyouelon.net"],
      codeRepo: "weareheadless/alaguillotine",
      hosting: "worker",
      branch: "main",
      worker: { script: "alaguillotine", accountId: ACCOUNT, d1DatabaseId: D1 },
      connection: { provider: "worker", siteRef: "alaguillotine", status: "active", created: true },
      siteCreated: true,
    });
    expect(answer.workspace).toMatchObject({ workspaceId: "alaguillotine", created: true });
    expect(answer.workspace.baseUrl).toMatch(/^https:\/\//);

    const site = siteRows()!;
    expect(site).toMatchObject({
      id: "alaguillotine",
      customer_id: "cust-1",
      name: "Alaguillotine",
      url: "https://alaguillotine.com",
      status: "ready",
      provider: "worker",
      hosting: "worker",
      domain: "alaguillotine.com",
      domain_status: "active",
      code_repo: "weareheadless/alaguillotine",
      step: null,
      error: null,
    });

    const connections = connectionRows();
    expect(connections).toHaveLength(1);
    expect(connections[0]!).toMatchObject({
      site_id: "alaguillotine",
      provider: "worker",
      credential: "none",
      secret_sealed: "",
      site_ref: "alaguillotine",
      status: "active",
      connected_by: "ops",
      last_error: null,
    });
    expect(JSON.parse(String(connections[0]!.config_json))).toEqual({
      workerScript: "alaguillotine",
      cloudflareAccountId: ACCOUNT,
      d1DatabaseId: D1,
      domains: ["alaguillotine.com", "fuckyouelon.net"],
      branch: "main",
    });

    const agents = agentRows();
    expect(agents).toHaveLength(1);
    expect(agents[0]!).toMatchObject({ site_id: "alaguillotine", workspace_id: "alaguillotine" });
    expect(agents[0]!.token).toBeNull();
    expect(String(agents[0]!.token_sealed)).not.toContain("token");
    expect(await resolveAgentToken(String(agents[0]!.token_sealed), null)).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("is idempotent: a repeat keeps one site row, one connection and the same workspace bearer", async () => {
    const first = await registerWorker(request(body()));
    expect(first.status).toBe(200);
    const firstAnswer = (await first.json()) as Record<string, any>;
    const firstAgent = agentRows()[0]!;
    const second = await registerWorker(request(body()));
    expect(second.status).toBe(200);
    const secondAnswer = (await second.json()) as Record<string, any>;
    expect(secondAnswer.siteCreated).toBe(false);
    expect(secondAnswer.connection.created).toBe(false);
    expect(secondAnswer.workspace).toMatchObject({ workspaceId: "alaguillotine", created: false });
    expect(secondAnswer.workspace.baseUrl).toBe(firstAnswer.workspace.baseUrl);
    expect(agentRows()).toHaveLength(1);
    expect(agentRows()[0]!.token_sealed).toBe(firstAgent!.token_sealed);
    expect(siteRows()).toMatchObject({ provider: "worker", hosting: "worker", code_repo: "weareheadless/alaguillotine" });
    expect(connectionRows()).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("updates an existing worker-hosted site and preserves the workspace and domain id when unchanged", async () => {
    const first = await registerWorker(request(body()));
    expect(first.status).toBe(200);
    const agentBefore = agentRows()[0]!;
    sqlite.prepare("UPDATE sites SET domain_id = 'hostname-1' WHERE id = 'alaguillotine'").run();

    const renamed = await registerWorker(request(body({ name: "Alaguillotine Site", domain: "alaguillotine.com" })));
    expect(renamed.status).toBe(200);
    expect((await renamed.json()) as Record<string, any>).toMatchObject({ siteCreated: false, name: "Alaguillotine Site" });
    expect(siteRows()).toMatchObject({ name: "Alaguillotine Site", provider: "worker", domain: "alaguillotine.com", domain_id: "hostname-1" });
    expect(agentRows()[0]!.token_sealed).toBe(agentBefore!.token_sealed);

    const moved = await registerWorker(
      request(body({ url: "https://fuckyouelon.net", domain: "fuckyouelon.net", domains: ["fuckyouelon.net"] })),
    );
    expect(moved.status).toBe(200);
    expect(siteRows()).toMatchObject({
      url: "https://fuckyouelon.net",
      domain: "fuckyouelon.net",
      domain_status: "active",
      domain_id: null,
    });
    const config = JSON.parse(String(connectionRows()[0]!.config_json));
    expect(config.domains).toEqual(["fuckyouelon.net"]);
  });

  it("uses the supplied primary domain and keeps every distinct domain", async () => {
    const response = await registerWorker(
      request(
        body({
          url: "https://alaguillotine.weareheadless.workers.dev",
          domain: "alaguillotine.com",
          domains: ["fuckyouelon.net", "alaguillotine.com"],
          branch: "release",
        }),
      ),
    );
    expect(response.status).toBe(200);
    const answer = (await response.json()) as Record<string, any>;
    expect(answer).toMatchObject({
      url: "https://alaguillotine.weareheadless.workers.dev",
      domain: "alaguillotine.com",
      domains: ["alaguillotine.com", "alaguillotine.weareheadless.workers.dev", "fuckyouelon.net"],
      branch: "release",
    });
    expect(JSON.parse(String(connectionRows()[0]!.config_json)).branch).toBe("release");
  });

  it("refuses conflicts without overwriting another customer's site, another connector or another worker", async () => {
    sqlite
      .prepare(
        "INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, created_at, updated_at) VALUES ('taken', 'cust-2', 'Taken', 'https://taken.example', 'ready', 'wix', 'wix', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
      )
      .run();
    expect((await registerWorker(request(body({ siteId: "taken" })))).status).toBe(409);

    sqlite
      .prepare(
        "INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, created_at, updated_at) VALUES ('platform-site', 'cust-1', 'Platform', 'https://platform.example', 'ready', 'emdash', 'platform', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
      )
      .run();
    expect((await registerWorker(request(body({ siteId: "platform-site" })))).status).toBe(409);

    sqlite
      .prepare(
        "INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, created_at, updated_at) VALUES ('wix-worker', 'cust-1', 'Worker', 'https://wixworker.example', 'ready', 'emdash', 'worker', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO site_connections (site_id, provider, credential, secret_sealed, site_ref, status, connected_at) VALUES ('wix-worker', 'wix', 'headless-client', '', 'client-1', 'active', '2026-12-01T00:00:00Z')",
      )
      .run();
    const connectionConflict = await registerWorker(request(body({ siteId: "wix-worker" })));
    expect(connectionConflict.status).toBe(409);
    expect(await connectionConflict.json()).toEqual({ error: "connection_conflict" });
    expect(
      sqlite.prepare("SELECT provider FROM site_connections WHERE site_id = 'wix-worker'").get(),
    ).toEqual({ provider: "wix" });

    const first = await registerWorker(request(body()));
    expect(first.status).toBe(200);
    const duplicateWorker = await registerWorker(request(body({ siteId: "alaguillotine-two" })));
    expect(duplicateWorker.status).toBe(409);
    expect(await duplicateWorker.json()).toEqual({ error: "worker_already_registered" });
    expect(siteRows()).toMatchObject({ customer_id: "cust-1" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
