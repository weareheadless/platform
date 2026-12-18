import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => new Map<string, string>());
const state = vi.hoisted(() => ({ database: null as unknown }));

vi.mock("@/lib/env", () => ({
  setting: async (name: string) => env.get(name),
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

import { POST as dryRunPost } from "@/app/api/ops/publish-dry-run/route";
import { readPublishGrant } from "@/lib/publish-grants";
import { sealSecretValue } from "@/lib/sealed-secrets";
import { putTenantCredential } from "@/lib/tenant-credentials";
import { WIX_CLI_KIND, WIX_CLI_PROVIDER } from "@/lib/wix-cli-api-key";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const OPS = "ops-token-fixture";
const KEY = Buffer.from("00112233445566778899aabbccddeeff").toString("base64");
const COMMIT = "3f786850e387550fdab836ed7e6dc881de23001b";
const ACCOUNT_ID = "11111111-2222-4333-8444-555555555555";

let sqlite: ReturnType<typeof testDatabase>["sqlite"];
let database: ReturnType<typeof testDatabase>["database"];

function request(body: unknown, token: string | null = OPS): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  return new Request("https://platform.test/api/ops/publish-dry-run", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

async function seedWixWorkspaceSite(options: { appId?: string; cliKey?: boolean } = {}): Promise<void> {
  sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, external_ref, code_repo, created_at, updated_at) VALUES ('site-1', 'cust-1', 'Fixture Wix', 'https://www.site.fixture', 'ready', 'wix', 'wix-site-1', 'weareheadless/fixture-site', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
    )
    .run();
  sqlite
    .prepare(
      "INSERT INTO site_agents (site_id, workspace_id, base_url, token, token_sealed, conversation_id, created_at, updated_at) VALUES ('site-1', 'ws-1', 'https://workspace.invalid/v1/workspace', NULL, ?, NULL, 'now', 'now')",
    )
    .run(await sealSecretValue("tenant-workspace-bearer-token"));
  sqlite
    .prepare(
      "INSERT INTO site_connections (site_id, provider, credential, secret_sealed, site_ref, status, connected_at, config_json) VALUES ('site-1', 'wix', 'headless-client', 'sealed', 'client-a', 'active', '2026-12-01T00:00:00Z', ?)",
    )
    .run(JSON.stringify(options.appId === undefined ? { appId: "app-tenant-a" } : options.appId ? { appId: options.appId } : {}));
  if (options.cliKey !== false) {
    await putTenantCredential(database, {
      customerId: "cust-1",
      provider: WIX_CLI_PROVIDER,
      kind: WIX_CLI_KIND,
      secret: { key: "wix-cli-api-key-fixture-0123456789", accountId: ACCOUNT_ID },
    });
  }
}

beforeEach(() => {
  const made = testDatabase();
  database = made.database;
  sqlite = made.sqlite;
  state.database = database;
  env.clear();
  env.set("OPS_TOKEN", OPS);
  env.set("SITE_TOKEN_KEY_STORE", KEY);
  seedCustomer(sqlite, "cust-1");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST /api/ops/publish-dry-run", () => {
  it("refuses missing or wrong OPS_TOKEN", async () => {
    await seedWixWorkspaceSite();
    expect((await dryRunPost(request({ customerId: "cust-1", commit: COMMIT }, null))).status).toBe(403);
    expect((await dryRunPost(request({ customerId: "cust-1", commit: COMMIT }, "wrong"))).status).toBe(403);
  });

  it("only accepts customerId and commit; dryRun cannot be requested or switched off", async () => {
    await seedWixWorkspaceSite();
    for (const body of [
      { customerId: "cust-1", commit: COMMIT, dryRun: false },
      { customerId: "cust-1", commit: COMMIT, dryRun: true },
      { customerId: "cust-1", commit: "not-a-sha" },
      { customerId: "missing", commit: COMMIT },
    ]) {
      const response = await dryRunPost(request(body));
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
    }
    expect(sqlite.prepare("SELECT count(*) AS n FROM publish_grants").get()).toEqual({ n: 0 });
  });

  it("refuses a customer whose site is not a Wix workspace with an active CLI key and app id", async () => {
    await seedWixWorkspaceSite({ appId: "" });
    expect((await dryRunPost(request({ customerId: "cust-1", commit: COMMIT }))).status).toBe(409);
    sqlite.prepare("UPDATE site_connections SET config_json = ?").run(JSON.stringify({ appId: "app-tenant-a" }));
    sqlite.prepare("UPDATE tenant_credentials SET status = 'revoked'").run();
    expect((await dryRunPost(request({ customerId: "cust-1", commit: COMMIT }))).status).toBe(409);
    expect(sqlite.prepare("SELECT count(*) AS n FROM publish_grants").get()).toEqual({ n: 0 });
  });

  it("allows a platform workspace site without a Wix app id or CLI key", async () => {
    sqlite
      .prepare(
        "INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, code_repo, created_at, updated_at) VALUES ('site-p', 'cust-1', 'Fixture Platform', 'https://site-p.weareheadless.site', 'ready', 'emdash', 'platform', 'weareheadless/site-p-site', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO site_agents (site_id, workspace_id, base_url, token, token_sealed, conversation_id, created_at, updated_at) VALUES ('site-p', 'site-p', 'https://workspace.invalid/v1/workspace', NULL, ?, NULL, 'now', 'now')",
      )
      .run(await sealSecretValue("platform-workspace-bearer-token"));
    let called: { url: string; body: { grant: { id: string; dryRun: boolean }; siteId: string; repository: string } } | null = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body));
        called = { url: String(input), body };
        return new Response(
          JSON.stringify({ accepted: true, grantId: body.grant.id, commit: body.grant.commit, dryRun: body.grant.dryRun }),
          { status: 202, headers: { "content-type": "application/json" } },
        );
      }),
    );
    const response = await dryRunPost(request({ customerId: "cust-1", commit: COMMIT }));
    expect(response.status).toBe(202);
    expect((await response.json()) as unknown).toMatchObject({
      accepted: true,
      dryRun: true,
      siteId: "site-p",
      commit: COMMIT,
    });
    expect(called!.url).toBe("https://workspace.invalid/v1/workspace/publish");
    expect(called!.body.siteId).toBe("site-p");
    expect(called!.body.grant.dryRun).toBe(true);
    const grant = await readPublishGrant(database, (called!.body.grant as { id: string }).id);
    expect(grant).toMatchObject({ siteId: "site-p", dryRun: true, status: "issued" });
  });

  it("refuses a worker site without its script and account id before issuing a grant", async () => {
    sqlite
      .prepare(
        "INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, code_repo, created_at, updated_at) VALUES ('site-w', 'cust-1', 'Fixture Worker', 'https://alaguillotine.com', 'ready', 'emdash', 'worker', 'weareheadless/alaguillotine', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO site_agents (site_id, workspace_id, base_url, token, token_sealed, conversation_id, created_at, updated_at) VALUES ('site-w', 'alaguillotine', 'https://workspace.invalid/v1/workspace', NULL, ?, NULL, 'now', 'now')",
      )
      .run(await sealSecretValue("worker-workspace-bearer-token"));
    sqlite
      .prepare(
        "INSERT INTO site_connections (site_id, provider, credential, secret_sealed, site_ref, status, connected_at, config_json) VALUES ('site-w', 'emdash', 'worker-config', '', 'worker-config', 'active', '2026-12-01T00:00:00Z', ?)",
      )
      .run(JSON.stringify({}));
    const refused = await dryRunPost(request({ customerId: "cust-1", commit: COMMIT }));
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: "worker_not_configured" });
    expect(sqlite.prepare("SELECT count(*) AS n FROM publish_grants").get()).toEqual({ n: 0 });

    sqlite
      .prepare("UPDATE site_connections SET config_json = ? WHERE site_id = 'site-w'")
      .run(
        JSON.stringify({
          workerScript: "alaguillotine",
          cloudflareAccountId: "804e0000000000000000000000000000",
          d1DatabaseId: "830aa6e6-d1bb-4cfa-98cf-b7c8e5284755",
        }),
      );
    let called = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        called = true;
        return new Response(JSON.stringify({ accepted: true }), { status: 202, headers: { "content-type": "application/json" } });
      }),
    );
    // requestContainerPublish parses the coordinator answer; an accepted response without a grantId is fine.
    const allowed = await dryRunPost(request({ customerId: "cust-1", commit: COMMIT }));
    expect(allowed.status).toBe(202);
    expect(called).toBe(true);
  });

  it("issues a dry-run grant and calls the coordinator without creating a release row", async () => {
    await seedWixWorkspaceSite();
    let called: { url: string; body: { grant: { id: string; tenant: string; commit: string; dryRun: boolean }; siteId: string } } | null = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body));
        called = { url: String(input), body };
        return new Response(
          JSON.stringify({ accepted: true, grantId: body.grant.id, commit: body.grant.commit, dryRun: body.grant.dryRun }),
          { status: 202, headers: { "content-type": "application/json" } },
        );
      }),
    );
    const response = await dryRunPost(request({ customerId: "cust-1", commit: COMMIT }));
    expect(response.status).toBe(202);
    const answer = (await response.json()) as { accepted: boolean; grantId: string; dryRun: boolean; siteId: string; commit: string };
    expect(answer).toMatchObject({ accepted: true, dryRun: true, siteId: "site-1", commit: COMMIT });
    expect(called).not.toBeNull();
    expect(called!.url).toBe("https://workspace.invalid/v1/workspace/publish");
    expect(called!.body.grant).toMatchObject({ tenant: "cust-1", commit: COMMIT, dryRun: true });
    expect(called!.body.grant.id).toBe(answer.grantId);
    expect(called!.body.siteId).toBe("site-1");
    const grant = await readPublishGrant(database, answer.grantId);
    expect(grant).toMatchObject({ status: "issued", tenant: "cust-1", siteId: "site-1", commit: COMMIT, dryRun: true, releaseId: null });
    expect(sqlite.prepare("SELECT count(*) AS n FROM site_releases").get()).toEqual({ n: 0 });
  });
});
