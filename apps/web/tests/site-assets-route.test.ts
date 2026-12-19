import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { blake3RawId, type SigningJwk } from "@platform/sites";

const env = vi.hoisted(() => new Map<string, string>());
type AuthState = null | { ok: boolean; status?: number; message?: string; claims?: { sub: string } };
const state = vi.hoisted(() => ({
  database: null as unknown,
  auth: null as AuthState,
  scopes: [] as (string | undefined)[],
}));
const objects = vi.hoisted(() => new Map<string, Uint8Array>());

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
  verifyGatewayRequest: async (_request: Request, scope?: string) => {
    state.scopes.push(scope);
    return state.auth!;
  },
}));

import { HEAD, PUT } from "@/app/api/internal/site-assets/[siteId]/[blake3]/route";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const ACCOUNT = "a56e5e6ad51b52baa84d4c88a26c2161";
const BUCKET = "wh-site-site-1-media";
let jwkText: string;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const exported = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as Record<string, unknown>;
  const jwk = { ...exported, kid: "route-test-kid" } as unknown as SigningJwk;
  jwkText = JSON.stringify(jwk);
});

let sqlite: ReturnType<typeof testDatabase>["sqlite"];
let database: ReturnType<typeof testDatabase>["database"];

function seedSite(options: { hosting?: string; customer?: string } = {}): void {
  seedCustomer(sqlite, options.customer ?? "cust-1");
  sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, external_ref, code_repo, created_at, updated_at) VALUES ('site-1', ?, 'Fixture', 'https://site-1.weareheadless.site', 'ready', 'emdash', ?, NULL, 'weareheadless/site-1-site', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
    )
    .run(options.customer ?? "cust-1", options.hosting ?? "platform");
}

function fakeFetch(): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.hostname !== "api.cloudflare.com") throw new Error(`unexpected host ${url.hostname}`);
    const base = `/client/v4/accounts/${ACCOUNT}/r2/buckets/${BUCKET}/objects`;
    if (url.pathname === base && (init?.method ?? "GET").toUpperCase() === "GET") {
      const prefix = url.searchParams.get("prefix") ?? "";
      const result = [...objects.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => ({ key, size: value.byteLength, last_modified: new Date().toISOString() }));
      return Response.json({ success: true, result, result_info: { is_truncated: false } });
    }
    if (url.pathname.startsWith(`${base}/`)) {
      const key = url.pathname
        .slice(base.length + 1)
        .split("/")
        .map((part) => decodeURIComponent(part))
        .join("/");
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "PUT") {
        const body = init?.body;
        const bytes =
          body instanceof Uint8Array
            ? body
            : typeof body === "string"
              ? new TextEncoder().encode(body)
              : new Uint8Array(await new Response(body as BodyInit).arrayBuffer());
        objects.set(key, bytes);
        return Response.json({ success: true, result: {} });
      }
      const value = objects.get(key);
      if (method === "GET") return value ? new Response(new TextDecoder().decode(value), { status: 200 }) : new Response(null, { status: 404 });
      if (method === "HEAD") {
        return value ? new Response(null, { status: 200, headers: { "content-length": String(value.byteLength) } }) : new Response(null, { status: 404 });
      }
      if (method === "DELETE") {
        objects.delete(key);
        return new Response(null, { status: 200 });
      }
    }
    throw new Error(`unexpected request ${url}`);
  }) as typeof fetch;
}

function callRoute(
  handler: typeof HEAD | typeof PUT,
  options: { siteId?: string; blake3: string; method: string; body?: Uint8Array; headers?: Record<string, string> },
): Promise<Response> {
  return handler(
    new Request(`https://platform.test/api/internal/site-assets/${options.siteId ?? "site-1"}/${options.blake3}`, {
      method: options.method,
      headers: options.headers,
      ...(options.body ? { body: options.body } : {}),
    }),
    { params: Promise.resolve({ siteId: options.siteId ?? "site-1", blake3: options.blake3 }) },
  );
}

beforeEach(() => {
  const made = testDatabase();
  sqlite = made.sqlite;
  database = made.database;
  state.database = database;
  state.auth = { ok: true, claims: { sub: "cust-1" } };
  state.scopes = [];
  objects.clear();
  env.clear();
  env.set("CLOUDFLARE_ACCOUNT_ID", ACCOUNT);
  env.set("CLOUDFLARE_SITES_TOKEN", "cf-sites-fixture");
  env.set("SITE_SIGNING_JWK", jwkText);
  vi.stubGlobal("fetch", fakeFetch());
});

function errorOf(response: Response): Promise<string> {
  return response.json().then((body: { error?: string }) => body.error ?? "");
}

describe("/api/internal/site-assets/:siteId/:blake3", () => {
  it("HEAD answers presence with a read scope and needs no grant", async () => {
    seedSite();
    const bytes = new TextEncoder().encode("present blob");
    const id = blake3RawId(bytes);
    const absent = await callRoute(HEAD, { blake3: id, method: "HEAD" });
    expect(absent.status).toBe(404);

    objects.set(`assets/${id}`, bytes);
    objects.set(`assets-meta/${id}.json`, new TextEncoder().encode(JSON.stringify({ id, size: bytes.byteLength, uploadedAt: "now" })));
    const present = await callRoute(HEAD, { blake3: id, method: "HEAD" });
    expect(present.status).toBe(200);
    expect(present.headers.get("x-asset-size")).toBe(String(bytes.byteLength));
    expect(state.scopes).toEqual(["read", "read"]);
  });

  it("PUT streams a valid blob under write scope and refuses a mismatched hash", async () => {
    seedSite();
    const bytes = new TextEncoder().encode("routed blob bytes");
    const id = blake3RawId(bytes);
    const ok = await callRoute(PUT, {
      blake3: id,
      method: "PUT",
      body: bytes,
      headers: { "content-length": String(bytes.byteLength) },
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true, id, size: bytes.byteLength });
    expect(objects.get(`assets/${id}`)).toEqual(bytes);
    expect(objects.has(`assets-meta/${id}.json`)).toBe(true);
    expect(state.scopes).toEqual(["write"]);

    const wrong = new TextEncoder().encode("not the same bytes");
    const mismatch = await callRoute(PUT, {
      blake3: blake3RawId(bytes),
      method: "PUT",
      body: wrong,
      headers: { "content-length": String(wrong.byteLength) },
    });
    // The id is already present now, so a repeat PUT answers alreadyPresent; a fresh id mismatch fails.
    expect(mismatch.status).toBe(200);
    const otherBytes = new TextEncoder().encode("some other expected blob");
    const otherId = blake3RawId(otherBytes);
    const bad = await callRoute(PUT, {
      blake3: otherId,
      method: "PUT",
      body: wrong,
      headers: { "content-length": String(wrong.byteLength) },
    });
    expect(bad.status).toBe(422);
    expect(await errorOf(bad)).toBe("hash_mismatch");
  });

  it("refuses another tenant's site, a non-platform site, a truncated hash and an unauthorized caller", async () => {
    seedSite();
    seedCustomer(sqlite, "cust-2");
    sqlite
      .prepare(
        "INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, external_ref, code_repo, created_at, updated_at) VALUES ('site-2', 'cust-2', 'Other', 'https://site-2.weareheadless.site', 'ready', 'emdash', 'platform', NULL, 'weareheadless/site-2-site', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, external_ref, code_repo, created_at, updated_at) VALUES ('site-wix', 'cust-1', 'Wix', 'https://wix.test', 'ready', 'wix', 'wix', NULL, NULL, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
      )
      .run();
    const bytes = new TextEncoder().encode("x");
    const id = blake3RawId(bytes);

    const absent = await callRoute(HEAD, { siteId: "site-1", blake3: id, method: "HEAD" });
    expect(absent.status).toBe(404);
    state.auth = { ok: true, claims: { sub: "cust-2" } };
    const foreign = await callRoute(HEAD, { siteId: "site-1", blake3: id, method: "HEAD" });
    expect(foreign.status).toBe(404);
    expect(await errorOf(foreign)).toBe("unknown_site");

    state.auth = { ok: true, claims: { sub: "cust-1" } };
    const wix = await callRoute(HEAD, { siteId: "site-wix", blake3: id, method: "HEAD" });
    expect(wix.status).toBe(404);
    expect(await errorOf(wix)).toBe("unknown_site");

    const truncated = await callRoute(HEAD, { blake3: id.slice(0, 32), method: "HEAD" });
    expect(truncated.status).toBe(400);
    expect(await errorOf(truncated)).toBe("invalid_id");

    state.auth = { ok: false, status: 401, message: "Unauthorized" };
    const unauthorized = await callRoute(PUT, { blake3: id, method: "PUT", body: bytes });
    expect(unauthorized.status).toBe(401);
  });
});
