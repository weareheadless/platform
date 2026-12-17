import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => new Map<string, string>());

vi.mock("@/lib/env", () => ({
  setting: async (name: string) => env.get(name),
  requireSetting: async (name: string) => {
    const value = env.get(name);
    if (!value) throw new Error(`${name} is not configured`);
    return value;
  },
}));

import { openSecretValue } from "@/lib/sealed-secrets";
import { putTenantCredential, readTenantCredentialSecret } from "@/lib/tenant-credentials";
import {
  clearWixCliTokenCache,
  issueWixCliToken,
  parseWixCliSessionInput,
  WIX_CLI_CLIENT_ID,
  WIX_CLI_KIND,
  WIX_CLI_PROVIDER,
  type WixCliSessionSecret,
} from "@/lib/wix-cli-session";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const KEY = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
const USER_ID = "11111111-2222-4333-8444-555555555555";
const REFRESH_OLD = "wix-cli-refresh-token-old-0123456789";
const REFRESH_NEW = "wix-cli-refresh-token-new-9876543210";

let sqlite: ReturnType<typeof testDatabase>["sqlite"];
let database: ReturnType<typeof testDatabase>["database"];

beforeEach(() => {
  const made = testDatabase();
  database = made.database;
  sqlite = made.sqlite;
  env.clear();
  env.set("SITE_TOKEN_KEY_STORE", KEY);
  clearWixCliTokenCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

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

async function seedSession(refreshToken = REFRESH_OLD): Promise<void> {
  await putTenantCredential(database, {
    customerId: "cust-1",
    provider: WIX_CLI_PROVIDER,
    kind: WIX_CLI_KIND,
    secret: { refreshToken, userInfo: { userId: USER_ID, email: "owner@example.test" } } satisfies WixCliSessionSecret,
  });
}

function stubMint(responses: Array<{ status?: number; body: Record<string, unknown> }>): Array<{ url: string; body: unknown; headers: Headers }> {
  const calls: Array<{ url: string; body: unknown; headers: Headers }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: String(input),
        body: init?.body ? JSON.parse(String(init.body)) : null,
        headers: new Headers(init?.headers),
      });
      const next = responses[Math.min(calls.length - 1, responses.length - 1)]!;
      return new Response(JSON.stringify(next.body), { status: next.status ?? 200, headers: { "content-type": "application/json" } });
    }),
  );
  return calls;
}

describe("the sealed Wix CLI session", () => {
  it("stores only the account refresh token and userInfo, refusing every other field", () => {
    const good = parseWixCliSessionInput({
      customerId: "cust-1",
      refreshToken: REFRESH_OLD,
      userInfo: { userId: USER_ID, email: "owner@example.test" },
      connectedBy: "ops",
    });
    expect(good).toEqual({
      ok: true,
      value: { refreshToken: REFRESH_OLD, userInfo: { userId: USER_ID, email: "owner@example.test" } },
    });
    for (const extra of [
      { accessToken: "an-access-token" },
      { expiresIn: 14400 },
      { issuedAt: 1 },
      { siteTokens: { "wix-site-1": "secret" } },
    ]) {
      expect(parseWixCliSessionInput({ refreshToken: REFRESH_OLD, userInfo: { userId: USER_ID, email: "owner@example.test" }, ...extra })).toEqual({
        ok: false,
        error: "unexpected_field",
      });
    }
    expect(
      parseWixCliSessionInput({
        refreshToken: REFRESH_OLD,
        userInfo: { userId: USER_ID, email: "owner@example.test", extra: "x" },
      }),
    ).toEqual({ ok: false, error: "unexpected_user_info_field" });
    expect(parseWixCliSessionInput({ refreshToken: "", userInfo: { userId: USER_ID, email: "owner@example.test" } })).toEqual({
      ok: false,
      error: "invalid_refresh_token",
    });
    expect(parseWixCliSessionInput({ refreshToken: REFRESH_OLD, userInfo: { userId: "not-uuid", email: "a@b.test" } })).toEqual({
      ok: false,
      error: "invalid_user_info",
    });
  });

  it("mints a site token with the CLI client id and persists a rotated refresh token", async () => {
    seedSite();
    await seedSession();
    const calls = stubMint([
      { body: { access_token: "access-1", refresh_token: REFRESH_NEW, expires_in: 14400 } },
    ]);
    const result = await issueWixCliToken(database, "cust-1");
    expect(result).toEqual({
      ok: true,
      body: { token: "access-1", expiresAt: expect.any(String), wixSiteId: "wix-site-1" },
    });
    expect(JSON.stringify(result)).not.toContain(REFRESH_OLD);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://manage.wix.com/oauth2/token");
    expect(calls[0]!.body).toEqual({
      clientId: WIX_CLI_CLIENT_ID,
      grantType: "refresh_token",
      refreshToken: REFRESH_OLD,
      siteId: "wix-site-1",
    });
    const stored = await readTenantCredentialSecret<WixCliSessionSecret>(database, "cust-1", WIX_CLI_PROVIDER, WIX_CLI_KIND);
    expect(stored?.secret).toEqual({
      refreshToken: REFRESH_NEW,
      userInfo: { userId: USER_ID, email: "owner@example.test" },
    });
    const raw = sqlite.prepare("SELECT secret_sealed FROM tenant_credentials WHERE customer_id = 'cust-1'").get() as { secret_sealed: string };
    expect(raw.secret_sealed).not.toContain(REFRESH_NEW);
    expect(await openSecretValue(raw.secret_sealed)).toContain(REFRESH_NEW);

    // The access token is cached until five minutes before expiry: a second call does not refresh.
    const again = await issueWixCliToken(database, "cust-1");
    expect(again.ok && (again as { ok: true; body: { token: string } }).body.token).toBe("access-1");
    expect(calls).toHaveLength(1);
  });

  it("runs only one refresh at a time per tenant and shares its answer", async () => {
    seedSite();
    await seedSession();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let count = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        count += 1;
        await gate;
        return new Response(JSON.stringify({ access_token: "access-shared", refresh_token: REFRESH_OLD, expires_in: 14400 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }),
    );
    const one = issueWixCliToken(database, "cust-1");
    const two = issueWixCliToken(database, "cust-1");
    release();
    const [first, second] = await Promise.all([one, two]);
    expect(first.ok && second.ok).toBe(true);
    expect(first.ok && (first as { ok: true; body: { token: string } }).body.token).toBe("access-shared");
    expect(second.ok && (second as { ok: true; body: { token: string } }).body.token).toBe("access-shared");
    expect(count).toBe(1);
  });

  it("fails closed when another writer rotated the refresh token first", async () => {
    seedSite();
    await seedSession();
    stubMint([{ body: { access_token: "access-stale", refresh_token: REFRESH_NEW, expires_in: 14400 } }]);
    // Simulate a concurrent rotation landing after this call read the old sealed row.
    const originalFetch = vi.fn(async () => {
      await putTenantCredential(database, {
        customerId: "cust-1",
        provider: WIX_CLI_PROVIDER,
        kind: WIX_CLI_KIND,
        secret: { refreshToken: "rotated-elsewhere-0000000000", userInfo: { userId: USER_ID, email: "owner@example.test" } },
      });
      return new Response(JSON.stringify({ access_token: "access-stale", refresh_token: REFRESH_NEW, expires_in: 14400 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", originalFetch);
    const result = await issueWixCliToken(database, "cust-1");
    expect(result).toEqual({ ok: false, status: 502, error: "wix_cli_token_failed" });
    const stored = await readTenantCredentialSecret<WixCliSessionSecret>(database, "cust-1", WIX_CLI_PROVIDER, WIX_CLI_KIND);
    expect(stored?.secret.refreshToken).toBe("rotated-elsewhere-0000000000");
  });

  it("refuses when the tenant has no CLI session or no Wix site connection", async () => {
    seedSite();
    expect(await issueWixCliToken(database, "cust-1")).toEqual({ ok: false, status: 404, error: "no_cli_session" });
    await seedSession();
    sqlite.prepare("DELETE FROM sites WHERE id = 'site-1'").run();
    expect(await issueWixCliToken(database, "cust-1")).toEqual({ ok: false, status: 404, error: "no_wix_connection" });
  });
});
