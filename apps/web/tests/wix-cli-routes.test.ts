import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => new Map<string, string>());
const state = vi.hoisted(() => ({ database: null as unknown, auth: null as null | { ok: boolean; status?: number; message?: string; claims?: { sub: string } } }));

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
vi.mock("@/lib/tenant-gateway-auth", () => ({
  verifyGatewayRequest: async () => state.auth!,
}));

import { POST as internalPost } from "@/app/api/internal/wix-cli-api-key/route";
import { POST as opsPost } from "@/app/api/ops/wix-cli-api-key/route";
import { openSecretValue } from "@/lib/sealed-secrets";
import { readTenantCredentialSecret } from "@/lib/tenant-credentials";
import { WIX_CLI_KIND, WIX_CLI_PROVIDER, type WixCliApiKeySecret } from "@/lib/wix-cli-api-key";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const KEY = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
const OPS = "ops-token-fixture";
const CLI_KEY = "wix-cli-api-key-fixture-0123456789";
const ACCOUNT_ID = "11111111-2222-4333-8444-555555555555";
const ACCOUNT_OWNER = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

let sqlite: ReturnType<typeof testDatabase>["sqlite"];
let database: ReturnType<typeof testDatabase>["database"];

function seedSite(): void {
  seedCustomer(sqlite, "cust-1");
  sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, external_ref, created_at, updated_at) VALUES ('site-1', 'cust-1', 'Fixture', 'https://fixture.test', 'ready', 'wix', 'wix-site-1', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
    )
    .run();
  sqlite
    .prepare(
      "INSERT INTO site_connections (site_id, provider, credential, secret_sealed, site_ref, status, connected_at, config_json) VALUES ('site-1', 'wix', 'headless-client', 'sealed', 'client-1', 'active', '2026-12-01T00:00:00Z', ?)",
    )
    .run(JSON.stringify({ appId: "app-1" }));
}

function stubVerify(ok = true): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      new Response(
        JSON.stringify(
          ok
            ? { account: { slug: "owner@example.test", accountId: ACCOUNT_ID, accountOwner: ACCOUNT_OWNER } }
            : { details: { applicationError: { code: "48876" } } },
        ),
        { status: ok ? 200 : 428, headers: { "content-type": "application/json" } },
      ),
    ),
  );
}

beforeEach(() => {
  const made = testDatabase();
  database = made.database;
  sqlite = made.sqlite;
  state.database = database;
  state.auth = { ok: true, claims: { sub: "cust-1" } };
  env.clear();
  env.set("OPS_TOKEN", OPS);
  env.set("SITE_TOKEN_KEY_STORE", KEY);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function opsRequest(body: unknown, token = OPS): Request {
  return new Request("https://platform.test/api/ops/wix-cli-api-key", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/ops/wix-cli-api-key", () => {
  it("verifies the key on save, stores the sealed secret, mirrors accountId and returns a fingerprint only", async () => {
    seedSite();
    stubVerify(true);
    const response = await opsPost(opsRequest({ customerId: "cust-1", key: CLI_KEY, accountId: ACCOUNT_ID }));
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain(CLI_KEY);
    expect(JSON.parse(text)).toEqual({
      customerId: "cust-1",
      provider: "wix",
      kind: "cli_api_key",
      status: "active",
      verifiedAt: expect.any(String),
      lastError: null,
      fingerprint: expect.stringMatching(/^[0-9a-f]{16}$/),
    });
    const stored = await readTenantCredentialSecret<WixCliApiKeySecret>(database, "cust-1", WIX_CLI_PROVIDER, WIX_CLI_KIND);
    expect(stored?.secret).toEqual({ key: CLI_KEY, accountId: ACCOUNT_ID });
    const raw = sqlite.prepare("SELECT secret_sealed FROM tenant_credentials WHERE customer_id = 'cust-1'").get() as { secret_sealed: string };
    expect(raw.secret_sealed).not.toContain(CLI_KEY);
    expect(await openSecretValue(raw.secret_sealed)).toContain(CLI_KEY);
    const connection = sqlite.prepare("SELECT config_json FROM site_connections WHERE site_id = 'site-1'").get() as { config_json: string };
    expect(JSON.parse(connection.config_json)).toEqual({ appId: "app-1", accountId: ACCOUNT_ID });
  });

  it("stores a refused key blocked with last_error and names the reason without the key", async () => {
    seedSite();
    stubVerify(false);
    const response = await opsPost(opsRequest({ customerId: "cust-1", key: CLI_KEY, accountId: ACCOUNT_ID }));
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain(CLI_KEY);
    const body = JSON.parse(text) as Record<string, unknown>;
    expect(body.status).toBe("blocked");
    expect(body.lastError).toBe("invalid_api_key");
    expect(body.verifiedAt).toBeNull();
    const stored = await readTenantCredentialSecret<WixCliApiKeySecret>(database, "cust-1", WIX_CLI_PROVIDER, WIX_CLI_KIND);
    expect(stored?.row.status).toBe("blocked");
    expect(stored?.row.lastError).toBe("invalid_api_key");
  });

  it("refuses malformed bodies, unknown fields, missing customers and a wrong ops token", async () => {
    seedSite();
    expect((await opsPost(opsRequest({ customerId: "cust-1", key: CLI_KEY, accountId: ACCOUNT_ID }, "wrong"))).status).toBe(403);
    for (const extra of [{ accessToken: "x" }, { refreshToken: "x" }, { siteTokens: {} }]) {
      const response = await opsPost(opsRequest({ customerId: "cust-1", key: CLI_KEY, accountId: ACCOUNT_ID, ...extra }));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "unexpected_field" });
    }
    const bad = await opsPost(opsRequest({ customerId: "cust-1", key: "", accountId: ACCOUNT_ID }));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "invalid_key" });
    const missing = await opsPost(opsRequest({ customerId: "cust-missing", key: CLI_KEY, accountId: ACCOUNT_ID }));
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "no_such_customer" });
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM tenant_credentials").get() as { n: number }).n).toBe(0);
  });
});

describe("POST /api/internal/wix-cli-api-key", () => {
  it("returns the stored key, accountId and tenant site id to the authenticated gateway", async () => {
    seedSite();
    stubVerify(true);
    await opsPost(opsRequest({ customerId: "cust-1", key: CLI_KEY, accountId: ACCOUNT_ID }));
    const response = await internalPost(
      new Request("https://platform.test/api/internal/wix-cli-api-key", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ key: CLI_KEY, accountId: ACCOUNT_ID, wixSiteId: "wix-site-1" });
  });

  it("refuses an unauthenticated gateway request before reading any credential", async () => {
    seedSite();
    state.auth = { ok: false, status: 401, message: "Unauthorized" };
    const response = await internalPost(
      new Request("https://platform.test/api/internal/wix-cli-api-key", { method: "POST", body: "{}" }),
    );
    expect(response.status).toBe(401);
  });

  it("reports a missing or blocked credential without leaking anything", async () => {
    seedSite();
    const none = await internalPost(new Request("https://platform.test/api/internal/wix-cli-api-key", { method: "POST", body: "{}" }));
    expect(none.status).toBe(404);
    expect(await none.json()).toEqual({ error: "no_cli_api_key" });

    stubVerify(false);
    await opsPost(opsRequest({ customerId: "cust-1", key: CLI_KEY, accountId: ACCOUNT_ID }));
    const blocked = await internalPost(new Request("https://platform.test/api/internal/wix-cli-api-key", { method: "POST", body: "{}" }));
    expect(blocked.status).toBe(403);
    expect(await blocked.json()).toEqual({ error: "cli_api_key_blocked" });
  });
});
