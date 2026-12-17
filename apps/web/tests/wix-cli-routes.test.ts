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

import { POST as tokenPost } from "@/app/api/internal/wix-cli-token/route";
import { POST as sessionPost } from "@/app/api/ops/wix-cli-session/route";
import { openSecretValue } from "@/lib/sealed-secrets";
import { readTenantCredentialSecret } from "@/lib/tenant-credentials";
import { clearWixCliTokenCache, type WixCliSessionSecret } from "@/lib/wix-cli-session";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const KEY = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
const OPS = "ops-token-fixture";
const REFRESH = "wix-cli-refresh-token-fixture-0123456789";
const USER_ID = "11111111-2222-4333-8444-555555555555";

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

beforeEach(() => {
  const made = testDatabase();
  database = made.database;
  sqlite = made.sqlite;
  state.database = database;
  state.auth = { ok: true, claims: { sub: "cust-1" } };
  env.clear();
  env.set("OPS_TOKEN", OPS);
  env.set("SITE_TOKEN_KEY_STORE", KEY);
  clearWixCliTokenCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST /api/internal/wix-cli-token", () => {
  it("returns the minted access token and never the refresh token", async () => {
    seedSite();
    await sessionPost(
      new Request("https://platform.test/api/ops/wix-cli-session", {
        method: "POST",
        headers: { authorization: `Bearer ${OPS}`, "content-type": "application/json" },
        body: JSON.stringify({ customerId: "cust-1", refreshToken: REFRESH, userInfo: { userId: USER_ID, email: "owner@example.test" } }),
      }),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ access_token: "access-route-1", refresh_token: REFRESH, expires_in: 14400 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    const response = await tokenPost(
      new Request("https://platform.test/api/internal/wix-cli-token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const text = await response.text();
    expect(text).not.toContain(REFRESH);
    const body = JSON.parse(text) as { token: string; expiresAt: string; wixSiteId: string };
    expect(body.token).toBe("access-route-1");
    expect(body.wixSiteId).toBe("wix-site-1");
  });

  it("refuses an unauthenticated gateway request before minting anything", async () => {
    state.auth = { ok: false, status: 401, message: "Unauthorized" };
    vi.stubGlobal("fetch", vi.fn(async () => assert_never()));
    const response = await tokenPost(new Request("https://platform.test/api/internal/wix-cli-token", { method: "POST", body: "{}" }));
    expect(response.status).toBe(401);
  });
});

function assert_never(): never {
  throw new Error("fetch must not be called");
}

describe("POST /api/ops/wix-cli-session", () => {
  it("accepts only refreshToken and userInfo, seals them and returns a fingerprint only", async () => {
    seedSite();
    const response = await sessionPost(
      new Request("https://platform.test/api/ops/wix-cli-session", {
        method: "POST",
        headers: { authorization: `Bearer ${OPS}`, "content-type": "application/json" },
        body: JSON.stringify({
          customerId: "cust-1",
          refreshToken: REFRESH,
          userInfo: { userId: USER_ID, email: "owner@example.test" },
        }),
      }),
    );
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain(REFRESH);
    expect(JSON.parse(text)).toEqual({
      customerId: "cust-1",
      provider: "wix",
      kind: "cli_session",
      fingerprint: expect.stringMatching(/^[0-9a-f]{16}$/),
    });
    const stored = await readTenantCredentialSecret<WixCliSessionSecret>(database, "cust-1", "wix", "cli_session");
    expect(stored?.secret).toEqual({
      refreshToken: REFRESH,
      userInfo: { userId: USER_ID, email: "owner@example.test" },
    });
    const raw = sqlite.prepare("SELECT secret_sealed FROM tenant_credentials WHERE customer_id = 'cust-1'").get() as { secret_sealed: string };
    expect(raw.secret_sealed).not.toContain(REFRESH);
    expect(await openSecretValue(raw.secret_sealed)).toContain(REFRESH);
  });

  it("refuses extra fields such as an access token or expiry", async () => {
    seedSite();
    for (const extra of [{ accessToken: "secret-access" }, { expiresIn: 14400 }, { siteTokens: { a: "b" } }]) {
      const response = await sessionPost(
        new Request("https://platform.test/api/ops/wix-cli-session", {
          method: "POST",
          headers: { authorization: `Bearer ${OPS}`, "content-type": "application/json" },
          body: JSON.stringify({
            customerId: "cust-1",
            refreshToken: REFRESH,
            userInfo: { userId: USER_ID, email: "owner@example.test" },
            ...extra,
          }),
        }),
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "unexpected_field" });
    }
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM tenant_credentials").get() as { n: number }).n).toBe(0);
  });

  it("refuses a missing or wrong ops token", async () => {
    seedSite();
    const response = await sessionPost(
      new Request("https://platform.test/api/ops/wix-cli-session", {
        method: "POST",
        headers: { authorization: "Bearer wrong", "content-type": "application/json" },
        body: JSON.stringify({ customerId: "cust-1", refreshToken: REFRESH, userInfo: { userId: USER_ID, email: "a@b.test" } }),
      }),
    );
    expect(response.status).toBe(403);
  });
});
