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
  issueWixCliApiKey,
  parseWixCliApiKeyInput,
  saveWixCliApiKey,
  verifyWixCliApiKey,
  WIX_CLI_ACCOUNT_URL,
  WIX_CLI_KIND,
  WIX_CLI_PROVIDER,
  type WixCliApiKeySecret,
} from "@/lib/wix-cli-api-key";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const KEY = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
const ACCOUNT_ID = "11111111-2222-4333-8444-555555555555";
const ACCOUNT_OWNER = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const CLI_KEY = "wix-cli-api-key-fixture-0123456789";

let sqlite: ReturnType<typeof testDatabase>["sqlite"];
let database: ReturnType<typeof testDatabase>["database"];

beforeEach(() => {
  const made = testDatabase();
  database = made.database;
  sqlite = made.sqlite;
  env.clear();
  env.set("SITE_TOKEN_KEY_STORE", KEY);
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
    .run(JSON.stringify({ appId: "app-1", contactFormId: "form-1" }));
}

async function seedCredential(overrides: { key?: string; accountId?: string } = {}): Promise<void> {
  await putTenantCredential(database, {
    customerId: "cust-1",
    provider: WIX_CLI_PROVIDER,
    kind: WIX_CLI_KIND,
    secret: { key: overrides.key ?? CLI_KEY, accountId: overrides.accountId ?? ACCOUNT_ID } satisfies WixCliApiKeySecret,
  });
}

function stubVerify(responses: Array<{ status?: number; body: unknown }>): Array<{ url: string; method: string; authorization: string | null; accept: string | null }> {
  const calls: Array<{ url: string; method: string; authorization: string | null; accept: string | null }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: String(input),
        method: init?.method ?? "GET",
        authorization: headers.get("authorization"),
        accept: headers.get("accept"),
      });
      const next = responses[Math.min(calls.length - 1, responses.length - 1)]!;
      return new Response(JSON.stringify(next.body), {
        status: next.status ?? 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  return calls;
}

describe("the sealed Wix CLI API key", () => {
  it("parses only key and accountId, with a UUID account id", () => {
    expect(parseWixCliApiKeyInput({ key: CLI_KEY, accountId: ACCOUNT_ID })).toEqual({
      ok: true,
      value: { key: CLI_KEY, accountId: ACCOUNT_ID },
    });
    expect(parseWixCliApiKeyInput({ key: "", accountId: ACCOUNT_ID })).toEqual({ ok: false, error: "invalid_key" });
    expect(parseWixCliApiKeyInput({ key: CLI_KEY, accountId: "not-a-uuid" })).toEqual({ ok: false, error: "invalid_account_id" });
    expect(parseWixCliApiKeyInput({ key: CLI_KEY, accountId: ACCOUNT_ID, refreshToken: "x" })).toEqual({
      ok: false,
      error: "unexpected_field",
    });
    expect(parseWixCliApiKeyInput([])).toEqual({ ok: false, error: "bad_request" });
  });

  it("verifies with the CLI's raw-key my_account call and checks the accountId matches", async () => {
    const calls = stubVerify([
      { body: { account: { slug: "owner@example.test", accountId: ACCOUNT_ID, accountOwner: ACCOUNT_OWNER } } },
    ]);
    expect(await verifyWixCliApiKey({ key: CLI_KEY, accountId: ACCOUNT_ID })).toEqual({ ok: true });
    expect(calls).toEqual([
      { url: WIX_CLI_ACCOUNT_URL, method: "GET", authorization: CLI_KEY, accept: "application/json" },
    ]);
    expect(WIX_CLI_ACCOUNT_URL).toBe("https://manage.wix.com/_api/account-server/v1/accounts/my_account");

    const mismatch = stubVerify([
      { body: { account: { slug: "owner@example.test", accountId: "99999999-2222-4333-8444-555555555555", accountOwner: ACCOUNT_OWNER } } },
    ]);
    expect(await verifyWixCliApiKey({ key: CLI_KEY, accountId: ACCOUNT_ID })).toEqual({
      ok: false,
      error: "account_mismatch",
      status: 200,
    });
    expect(mismatch).toHaveLength(1);

    stubVerify([{ status: 428, body: { details: { applicationError: { code: "48876" } } } }]);
    expect(await verifyWixCliApiKey({ key: CLI_KEY, accountId: ACCOUNT_ID })).toEqual({
      ok: false,
      error: "invalid_api_key",
      status: 428,
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("no network");
      }),
    );
    expect(await verifyWixCliApiKey({ key: CLI_KEY, accountId: ACCOUNT_ID })).toEqual({
      ok: false,
      error: "verify_unreachable",
      status: null,
    });
  });

  it("saves an active sealed key and mirrors the account id into the connection config", async () => {
    seedSite();
    stubVerify([{ body: { account: { slug: "owner@example.test", accountId: ACCOUNT_ID, accountOwner: ACCOUNT_OWNER } } }]);
    const saved = await saveWixCliApiKey({ database, customerId: "cust-1", key: CLI_KEY, accountId: ACCOUNT_ID, connectedBy: "owner-1" });
    expect(saved.verify).toEqual({ ok: true });
    expect(saved.record.status).toBe("active");
    expect(saved.record.verifiedAt).toBeTruthy();
    expect(saved.record.lastError).toBeNull();

    const stored = await readTenantCredentialSecret<WixCliApiKeySecret>(database, "cust-1", WIX_CLI_PROVIDER, WIX_CLI_KIND);
    expect(stored?.secret).toEqual({ key: CLI_KEY, accountId: ACCOUNT_ID });
    const raw = sqlite.prepare("SELECT secret_sealed FROM tenant_credentials WHERE customer_id = 'cust-1'").get() as { secret_sealed: string };
    expect(raw.secret_sealed).not.toContain(CLI_KEY);
    expect(await openSecretValue(raw.secret_sealed)).toContain(CLI_KEY);

    const connection = sqlite.prepare("SELECT config_json FROM site_connections WHERE site_id = 'site-1'").get() as { config_json: string };
    expect(JSON.parse(connection.config_json)).toEqual({ appId: "app-1", contactFormId: "form-1", accountId: ACCOUNT_ID });
  });

  it("stores a refused key as blocked with last_error and does not mirror it into the connection config", async () => {
    seedSite();
    stubVerify([{ status: 428, body: { details: { applicationError: { code: "48876" } } } }]);
    const saved = await saveWixCliApiKey({ database, customerId: "cust-1", key: CLI_KEY, accountId: ACCOUNT_ID });
    expect(saved.verify).toEqual({ ok: false, error: "invalid_api_key", status: 428 });
    expect(saved.record.status).toBe("blocked");
    expect(saved.record.verifiedAt).toBeNull();
    expect(saved.record.lastError).toBe("invalid_api_key");
    const connection = sqlite.prepare("SELECT config_json FROM site_connections WHERE site_id = 'site-1'").get() as { config_json: string };
    expect(JSON.parse(connection.config_json)).toEqual({ appId: "app-1", contactFormId: "form-1" });
    expect(JSON.stringify(saved)).not.toContain(CLI_KEY);
  });

  it("issues the active key with the tenant site id and refuses missing, blocked or ambiguous ones", async () => {
    seedSite();
    expect(await issueWixCliApiKey(database, "cust-1")).toEqual({ ok: false, status: 404, error: "no_cli_api_key" });
    await seedCredential();
    expect(await issueWixCliApiKey(database, "cust-1")).toEqual({
      ok: true,
      body: { key: CLI_KEY, accountId: ACCOUNT_ID, wixSiteId: "wix-site-1" },
    });

    sqlite
      .prepare("UPDATE tenant_credentials SET status = 'blocked', last_error = 'invalid_api_key' WHERE customer_id = 'cust-1'")
      .run();
    expect(await issueWixCliApiKey(database, "cust-1")).toEqual({ ok: false, status: 403, error: "cli_api_key_blocked" });

    sqlite.prepare("UPDATE tenant_credentials SET status = 'active', last_error = NULL WHERE customer_id = 'cust-1'").run();
    sqlite
      .prepare(
        "INSERT INTO sites (id, customer_id, name, url, status, provider, external_ref, created_at, updated_at) VALUES ('site-2', 'cust-1', 'Second', 'https://two.test', 'ready', 'wix', 'wix-site-2', '2026-12-02T00:00:00Z', '2026-12-02T00:00:00Z')",
      )
      .run();
    expect(await issueWixCliApiKey(database, "cust-1")).toEqual({ ok: false, status: 409, error: "wix_site_required" });

    sqlite.prepare("DELETE FROM sites WHERE id = 'site-1'").run();
    sqlite.prepare("DELETE FROM site_connections WHERE site_id = 'site-2'").run();
    sqlite.prepare("UPDATE sites SET provider = 'emdash' WHERE id = 'site-2'").run();
    expect(await issueWixCliApiKey(database, "cust-1")).toEqual({ ok: false, status: 404, error: "no_wix_connection" });
  });
});
