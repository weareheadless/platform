import { createHash } from "node:crypto";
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

import { POST } from "@/app/api/internal/wix-token/route";
import { sealSecretValue } from "@/lib/sealed-secrets";
import { clearWixTokenCache } from "@/lib/wix-token";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const GATEWAY = "gateway-token-fixture";
const SECRET = "wix-client-secret-fixture-never-print";
const KEY = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");

type KeyPair = { privateJwk: JsonWebKey & { kid: string }; publicJwk: JsonWebKey & { kid: string } };
let keys: KeyPair;
let sqlite: ReturnType<typeof testDatabase>["sqlite"];
let wixCalls: Array<{ url: string; method: string; contentType: string; body: string }> = [];
let tokenCounter = 0;

function b64url(value: string | Uint8Array): string {
  return Buffer.from(value).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function keyMaterial(jwk: JsonWebKey & { kid?: string; alg?: string; key_ops?: string[]; ext?: boolean; use?: string }) {
  const { kid: _kid, alg: _alg, key_ops: _ops, ext: _ext, use: _use, ...material } = jwk;
  return material;
}

async function newKey(): Promise<KeyPair> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const kid = "platform-key-1";
  return {
    privateJwk: { ...((await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey), kid },
    publicJwk: { ...((await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey), kid },
  };
}

async function assertion(overrides: Record<string, unknown> = {}, signWith: KeyPair = keys): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: "https://app.weareheadless.com",
    sub: "customer-1",
    aud: "platform",
    scope: "read",
    iat: now,
    exp: now + 300,
    jti: "jti-1",
    editorial_tenant: "customer-1",
    crawlseo_projects: [],
    crawlseo_sites: [],
    ...overrides,
  };
  const header = b64url(JSON.stringify({ alg: "ES256", kid: signWith.privateJwk.kid }));
  const payload = b64url(JSON.stringify(claims));
  const key = await crypto.subtle.importKey("jwk", keyMaterial(signWith.privateJwk), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(new Uint8Array(signature))}`;
}

function request(body: unknown = {}, options: { bearer?: string | null; assertion?: string | null } = {}): Request {
  const headers: Record<string, string> = {};
  const bearer = options.bearer === undefined ? GATEWAY : options.bearer;
  if (bearer !== null) headers.authorization = `Bearer ${bearer}`;
  const assertionValue = options.assertion === undefined ? "SIGN" : options.assertion;
  if (assertionValue !== null) headers["x-tenant-assertion"] = assertionValue === "SIGN" ? "" : assertionValue;
  return new Request("https://platform.test/api/internal/wix-token", {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function post(body: unknown = {}, options: { bearer?: string | null; assertion?: string | null } = {}): Promise<Response> {
  const assertionValue =
    options.assertion === undefined
      ? await assertion({ sub: (body as { customerId?: string }).customerId ?? "customer-1" })
      : options.assertion;
  const built = request(body, { ...options, assertion: assertionValue });
  return POST(built);
}

async function seedSite(input: {
  customerId?: string;
  siteId: string;
  externalRef?: string | null;
  clientId?: string;
  status?: string;
  config?: Record<string, unknown>;
}): Promise<void> {
  const customerId = input.customerId ?? "customer-1";
  sqlite
    .prepare(
      "INSERT OR IGNORE INTO customers (id, name) VALUES (?, ?)",
    )
    .run(customerId, `Fixture ${customerId}`);
  sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, external_ref, created_at, updated_at) VALUES (?, ?, 'Fixture Wix', 'https://www.fixture.test', 'ready', 'wix', ?, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
    )
    .run(input.siteId, customerId, input.externalRef ?? null);
  if (input.status !== "none") {
    const sealed = await sealSecretValue(JSON.stringify({ clientId: input.clientId ?? "client-1", clientSecret: SECRET }));
    sqlite
      .prepare(
        "INSERT INTO site_connections (site_id, provider, credential, secret_sealed, site_ref, status, connected_at, config_json) VALUES (?, 'wix', 'headless-client', ?, ?, ?, '2026-12-01T00:00:00Z', ?)",
      )
      .run(input.siteId, sealed, input.clientId ?? "client-1", input.status ?? "active", JSON.stringify(input.config ?? {}));
  }
}

beforeEach(async () => {
  const made = testDatabase();
  sqlite = made.sqlite;
  state.database = made.database;
  env.clear();
  keys = await newKey();
  env.set("GATEWAY_ASSERTION_TOKEN", GATEWAY);
  env.set("PLATFORM_INTERNAL_TOKEN", "platform-token");
  env.set("TENANT_ASSERTION_JWK", JSON.stringify(keys.privateJwk));
  env.set("SITE_TOKEN_KEY_STORE", KEY);
  clearWixTokenCache();
  wixCalls = [];
  tokenCounter = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      wixCalls.push({
        url,
        method: init?.method ?? "GET",
        contentType: new Headers(init?.headers).get("content-type") ?? "",
        body: typeof init?.body === "string" ? init.body : String(init?.body ?? ""),
      });
      tokenCounter += 1;
      return new Response(JSON.stringify({ access_token: `app-token-${tokenCounter}`, expires_in: 14_400 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("POST /api/internal/wix-token", () => {
  it("refuses a missing bearer, wrong bearer, missing or invalid assertion, wrong audience/scope", async () => {
    await seedSite({ siteId: "site-1" });
    expect((await POST(request({}, { bearer: null, assertion: null }))).status).toBe(401);
    expect((await POST(request({}, { bearer: "wrong", assertion: await assertion() }))).status).toBe(403);
    expect((await POST(request({}, { assertion: null }))).status).toBe(401);
    expect((await POST(request({}, { assertion: "not-a-jwt" }))).status).toBe(401);
    expect((await POST(request({}, { assertion: await assertion({ aud: "editorial" }) }))).status).toBe(401);
    expect((await POST(request({}, { assertion: await assertion({ iss: "https://elsewhere.test" }) }))).status).toBe(401);
    const expired = Math.floor(Date.now() / 1000) - 120;
    expect((await POST(request({}, { assertion: await assertion({ exp: expired }) }))).status).toBe(401);
    const otherKey = await newKey();
    expect((await POST(request({}, { assertion: await assertion({}, otherKey) }))).status).toBe(401);
    expect((await POST(request({}, { assertion: await assertion({ scope: "write" }) }))).status).toBe(403);
    expect(wixCalls).toHaveLength(0);
  });

  it("mints a form-urlencoded client_credentials token for the customer's only Wix site and caches it per site", async () => {
    await seedSite({ siteId: "site-1", externalRef: "wix-site-1" });
    const first = await post();
    expect(first.status).toBe(200);
    const body = (await first.json()) as { token: string; expiresAt: string; wixSiteId: string };
    expect(body.token).toBe("app-token-1");
    expect(body.wixSiteId).toBe("wix-site-1");
    expect(Date.parse(body.expiresAt) - Date.now()).toBeGreaterThan(14_390_000);
    expect(JSON.stringify(body)).not.toContain(SECRET);

    expect(wixCalls).toHaveLength(1);
    expect(wixCalls[0]).toMatchObject({ url: "https://www.wixapis.com/oauth2/token", method: "POST" });
    expect(wixCalls[0]!.contentType).toContain("application/x-www-form-urlencoded");
    const params = new URLSearchParams(wixCalls[0]!.body);
    expect(params.get("grant_type")).toBe("client_credentials");
    expect(params.get("client_id")).toBe("client-1");
    expect(params.get("client_secret")).toBe(SECRET);
    expect(params.has("instance_id")).toBe(false);

    const second = await post();
    expect(second.status).toBe(200);
    expect(((await second.json()) as { token: string }).token).toBe("app-token-1");
    expect(wixCalls).toHaveLength(1);
  });

  it("refreshes the cached token once it is within five minutes of expiry", async () => {
    await seedSite({ siteId: "site-1", externalRef: "wix-site-1" });
    const base = Date.now();
    expect(((await (await post()).json()) as { token: string }).token).toBe("app-token-1");
    expect(wixCalls).toHaveLength(1);

    // Still more than five minutes before the 4-hour expiry: the cached token is reused.
    const stillValid = vi.spyOn(Date, "now").mockReturnValue(base + (14_400 - 301) * 1000);
    expect(((await (await post()).json()) as { token: string }).token).toBe("app-token-1");
    expect(wixCalls).toHaveLength(1);

    // Inside the five-minute window before expiry: mint a fresh token.
    stillValid.mockReturnValue(base + (14_400 - 299) * 1000);
    expect(((await (await post()).json()) as { token: string }).token).toBe("app-token-2");
    expect(wixCalls).toHaveLength(2);
    stillValid.mockRestore();
  });

  it("uses a named site when given and refuses a customer's ambiguous Wix sites without one", async () => {
    await seedSite({ siteId: "site-a", externalRef: "wix-a", clientId: "client-a" });
    await seedSite({ siteId: "site-b", externalRef: "wix-b", clientId: "client-b" });

    const ambiguous = await post();
    expect(ambiguous.status).toBe(409);
    expect(await ambiguous.json()).toEqual({ error: "wix_site_required" });
    expect(wixCalls).toHaveLength(0);

    const named = await post({ siteId: "site-b" });
    expect(named.status).toBe(200);
    const body = (await named.json()) as { token: string; wixSiteId: string };
    expect(body.wixSiteId).toBe("wix-b");
    const params = new URLSearchParams(wixCalls[0]!.body);
    expect(params.get("client_id")).toBe("client-b");

    // The other site still mints its own token rather than sharing the cache entry.
    const other = await post({ siteId: "site-a" });
    expect(other.status).toBe(200);
    expect(((await other.json()) as { wixSiteId: string }).wixSiteId).toBe("wix-a");
    expect(wixCalls).toHaveLength(2);
  });

  it("answers 404 no_wix_connection for no Wix site, a revoked connection, or another customer's site", async () => {
    seedCustomer(sqlite, "customer-1");
    seedCustomer(sqlite, "customer-2");

    expect((await post()).status).toBe(404);
    expect(await (await post()).json()).toEqual({ error: "no_wix_connection" });

    await seedSite({ siteId: "site-revoked", status: "revoked" });
    expect((await post()).status).toBe(404);

    await seedSite({ customerId: "customer-2", siteId: "site-other" });
    expect((await post()).status).toBe(404);
    expect((await post({ siteId: "site-other" })).status).toBe(404);
    expect(wixCalls).toHaveLength(0);
  });

  it("falls back to the configured Wix site id and never leaks the secret when minting fails", async () => {
    await seedSite({ siteId: "site-1", externalRef: null, config: { wixSiteId: "wix-from-config" } });
    const ok = await post();
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { wixSiteId: string }).wixSiteId).toBe("wix-from-config");

    clearWixTokenCache();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ message: `bad secret ${SECRET}` }), { status: 401, headers: { "content-type": "application/json" } })),
    );
    const failed = await post();
    expect(failed.status).toBe(502);
    const text = await failed.text();
    expect(JSON.parse(text)).toEqual({ error: "wix_token_failed" });
    expect(text).not.toContain(SECRET);
  });

  it("returns 400 for an invalid siteId body value", async () => {
    await seedSite({ siteId: "site-1" });
    const response = await post({ siteId: 42 });
    expect(response.status).toBe(400);
    expect(wixCalls).toHaveLength(0);
  });

  it("hashes nothing of the secret into the response", async () => {
    await seedSite({ siteId: "site-1", externalRef: "wix-site-1" });
    const text = await (await post()).text();
    const sha = createHash("sha256").update(SECRET).digest("hex");
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(sha);
  });
});
