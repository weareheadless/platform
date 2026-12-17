import { createPublicKey, verify as nodeVerify, type JsonWebKey as NodeJsonWebKey } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ set: new Map<string, string>() }));
vi.mock("@/lib/env", () => ({
  setting: async (name: string) => env.set.get(name),
  requireSetting: async (name: string) => {
    const value = env.set.get(name);
    if (!value) throw new Error(`${name} is not configured`);
    return value;
  },
}));

import { POST } from "@/app/api/internal/tenant-assertions/route";
import { GET as jwksRoute } from "@/app/.well-known/tenant-assertions/jwks.json/route";
import { seedBinding, seedCustomer, testDatabase } from "./fixtures/fake-d1";
import type { TestD1 } from "./fixtures/fake-d1";

const mocks = vi.hoisted(() => ({ database: null as TestD1 | null }));
vi.mock("@/lib/db", () => ({
  db: async () => mocks.database,
  first: async (statement: { first: () => Promise<unknown> }) => statement.first(),
  all: async (statement: { all: () => Promise<{ results: unknown[] }> }) => (await statement.all()).results,
}));

const TOKEN = "gateway-assertion-token";

type Pair = { privateJwk: Record<string, unknown>; publicJwk: Record<string, unknown> };

async function newKey(kid: string): Promise<Pair> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const privateJwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as Record<string, unknown>;
  const publicJwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as Record<string, unknown>;
  return { privateJwk: { ...privateJwk, kid }, publicJwk: { ...publicJwk, kid } };
}

function request(body: unknown, token: string | null = TOKEN): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  return new Request("https://platform.test/api/internal/tenant-assertions", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function decode(token: string): { header: Record<string, unknown>; claims: Record<string, unknown>; signed: Buffer; signature: Buffer } {
  const [headerPart, payloadPart, signaturePart] = token.split(".") as [string, string, string];
  return {
    header: JSON.parse(Buffer.from(headerPart, "base64url").toString("utf8")) as Record<string, unknown>,
    claims: JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8")) as Record<string, unknown>,
    signed: Buffer.from(`${headerPart}.${payloadPart}`),
    signature: Buffer.from(signaturePart, "base64url"),
  };
}

let sqlite: ReturnType<typeof testDatabase>["sqlite"];
let key: Pair;

beforeEach(async () => {
  const made = testDatabase();
  sqlite = made.sqlite;
  mocks.database = made.database;
  key = await newKey("tenant-key-1");
  env.set.clear();
  env.set.set("GATEWAY_ASSERTION_TOKEN", TOKEN);
  env.set.set("TENANT_ASSERTION_JWK", JSON.stringify(key.privateJwk));
});

afterEach(() => {
  env.set.clear();
});

describe("POST /api/internal/tenant-assertions", () => {
  it("mints an ES256 assertion with the contract claims and tenant mappings", async () => {
    seedCustomer(sqlite, "cust-1");
    seedBinding(sqlite, "cust-1", "editorial_tenant", "ed-tenant-1");
    seedBinding(sqlite, "cust-1", "crawlseo_project", "project-a");
    seedBinding(sqlite, "cust-1", "crawlseo_project", "project-b");
    seedBinding(sqlite, "cust-1", "crawlseo_site", "site-a");

    const response = await POST(request({ customerId: "cust-1", audience: "editorial", scope: ["read", "write"] }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store, max-age=0");
    const body = (await response.json()) as { assertion: string; expiresAt: string };

    const { header, claims, signed, signature } = decode(body.assertion);
    expect(header).toEqual({ alg: "ES256", kid: "tenant-key-1" });
    expect(Object.keys(claims).sort()).toEqual([
      "aud",
      "crawlseo_projects",
      "crawlseo_sites",
      "editorial_tenant",
      "exp",
      "iat",
      "iss",
      "jti",
      "scope",
      "sub",
    ]);
    expect(claims).toMatchObject({
      iss: "https://app.weareheadless.com",
      sub: "cust-1",
      aud: "editorial",
      scope: "read write",
      editorial_tenant: "ed-tenant-1",
      crawlseo_projects: ["project-a", "project-b"],
      crawlseo_sites: ["site-a"],
    });
    expect((claims.exp as number) - (claims.iat as number)).toBe(300);
    expect(body.expiresAt).toBe(new Date((claims.exp as number) * 1000).toISOString());
    expect(String(claims.jti)).toMatch(/^[0-9a-f-]{36}$/);

    const publicKey = createPublicKey({ key: key.publicJwk as unknown as NodeJsonWebKey, format: "jwk" });
    expect(nodeVerify("sha256", signed, { key: publicKey, dsaEncoding: "ieee-p1363" }, signature)).toBe(true);
  });

  it("uses a site connection's explicit Editorial tenant ahead of the customer binding", async () => {
    seedCustomer(sqlite, "cust-1");
    seedBinding(sqlite, "cust-1", "editorial_tenant", "ed-binding");
    sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES ('site-row-1', 'cust-1', 'https://fixture.invalid', 'ready')").run();
    sqlite
      .prepare(
        `INSERT INTO site_connections (site_id, provider, credential, secret_sealed, site_ref, status, connected_at)
         VALUES ('site-row-1', 'wix', 'headless-client', 'sealed', 'wix-site-1', 'active', '2026-12-01T00:00:00Z')`,
      )
      .run();
    sqlite.prepare("UPDATE site_connections SET editorial_tenant = 'ed-site' WHERE site_id = 'site-row-1'").run();

    const response = await POST(request({ customerId: "cust-1", audience: "editorial", scope: ["read"] }));
    const body = (await response.json()) as { assertion: string };
    const { claims } = decode(body.assertion);
    expect(claims.editorial_tenant).toBe("ed-site");
    expect(claims.scope).toBe("read");
  });

  it("answers 404 for an unknown or inactive customer", async () => {
    expect((await POST(request({ customerId: "nobody", audience: "editorial", scope: ["read"] }))).status).toBe(404);
    seedCustomer(sqlite, "retired");
    sqlite.prepare("UPDATE customers SET status = 'retired' WHERE id = 'retired'").run();
    expect((await POST(request({ customerId: "retired", audience: "editorial", scope: ["read"] }))).status).toBe(404);
  });

  it("answers 401 for a missing or wrong token", async () => {
    seedCustomer(sqlite, "cust-1");
    expect((await POST(request({ customerId: "cust-1", audience: "editorial", scope: ["read"] }, null))).status).toBe(401);
    expect((await POST(request({ customerId: "cust-1", audience: "editorial", scope: ["read"] }, "wrong"))).status).toBe(401);
  });

  it("answers 400 for an invalid body", async () => {
    seedCustomer(sqlite, "cust-1");
    const invalid = [
      "{not json",
      {},
      { customerId: "cust-1", audience: "other", scope: ["read"] },
      { customerId: "cust-1", audience: "editorial", scope: ["write"] },
      { customerId: "cust-1", audience: "editorial", scope: ["read", "publish"] },
      { customerId: "cust-1", audience: "editorial", scope: [] },
      { customerId: "cust-1", audience: "editorial", scope: ["read"], extra: true },
      { customerId: "", audience: "editorial", scope: ["read"] },
    ];
    for (const body of invalid) {
      expect((await POST(request(body))).status).toBe(400);
    }
  });
});

describe("GET /.well-known/tenant-assertions/jwks.json", () => {
  it("publishes the public keys, never the private half, and a cache header", async () => {
    const response = await jwksRoute();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=600");
    const body = (await response.json()) as { keys: Record<string, unknown>[] };
    expect(body.keys).toHaveLength(1);
    expect(body.keys[0]).toMatchObject({ kty: "EC", crv: "P-256", kid: "tenant-key-1", x: key.publicJwk.x, y: key.publicJwk.y });
    expect(body.keys[0]).not.toHaveProperty("d");
  });

  it("includes a public-only previous key during a rotation", async () => {
    const previous = await newKey("tenant-key-0");
    const publicOnly = { ...previous.publicJwk };
    delete publicOnly.d;
    env.set.set("TENANT_ASSERTION_JWK_PREVIOUS", JSON.stringify(publicOnly));
    const response = await jwksRoute();
    expect(response.status).toBe(200);
    const body = (await response.json()) as { keys: Record<string, unknown>[] };
    expect(body.keys.map((entry) => entry.kid)).toEqual(["tenant-key-1", "tenant-key-0"]);
    expect(body.keys[1]).toMatchObject({ x: previous.publicJwk.x, y: previous.publicJwk.y });
    expect(body.keys[1]).not.toHaveProperty("d");
  });

  it("still refuses a public-only current signing key", async () => {
    const publicOnly = { ...key.publicJwk };
    delete publicOnly.d;
    env.set.set("TENANT_ASSERTION_JWK", JSON.stringify(publicOnly));
    const response = await jwksRoute();
    expect(response.status).toBe(500);
  });
});
