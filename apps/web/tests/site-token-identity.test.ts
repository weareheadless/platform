import { createHash } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ sitesCloudflare: vi.fn() }));
vi.mock("@/lib/sites", () => ({ sitesCloudflare: mocks.sitesCloudflare }));

import { assertManagedTokenIdentity, MANAGED_TOKEN_NAME, TokenIdentityError } from "@/lib/site-token-identity";

/**
 * A fixture token in EmDash's issued shape: `ec_pat_` plus 32 bytes as base64url, no padding.
 * Its digest is computed independently below with node:crypto, so the fixture is checked
 * against the platform's own algorithm rather than against the module under test.
 */
const TOKEN = "ec_pat_AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
const OTHER_TOKEN = "ec_pat_AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh9";
const SITE_ID = "fixture";
const DATABASE = { uuid: "db-fixture", name: `wh-site-${SITE_ID}` };

type Call = { method: string; path: string; body?: { sql?: string; params?: unknown[] } };

function digestInNode(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("base64url");
}

/** A Cloudflare stand-in: database list, then one D1 query answered by `rows` (or thrown). */
function cloudflare(database: { uuid: string; name: string } | null, rows: unknown[] | Error) {
  const calls: Call[] = [];
  const call = async (method: string, path: string, body?: Call["body"]) => {
    calls.push({ method, path, body });
    if (method === "GET" && path.startsWith("/d1/database?")) return database ? [database] : [];
    if (method === "POST" && database && path === `/d1/database/${database.uuid}/query`) {
      if (rows instanceof Error) throw rows;
      return [{ success: true, results: rows }];
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  return { cf: { call }, calls };
}

async function rejects(code: string, token = TOKEN, expectedId = "token-managed", rows: unknown[] | Error = [{ id: expectedId }]) {
  mocks.sitesCloudflare.mockResolvedValue(cloudflare(DATABASE, rows).cf);
  const error = await assertManagedTokenIdentity(SITE_ID, token, expectedId).then(() => null, (caught: unknown) => caught);
  expect(error).toBeInstanceOf(TokenIdentityError);
  expect((error as TokenIdentityError).code).toBe(code);
  expect((error as Error).message).toBe(`site token identity: ${code}`);
  return error as Error;
}

describe("site token identity against the site's own D1", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });
  it("reads one row by digest and the managed name and accepts the reported id", async () => {
    const { cf, calls } = cloudflare(DATABASE, [{ id: "token-managed" }]);
    mocks.sitesCloudflare.mockResolvedValue(cf);
    await expect(assertManagedTokenIdentity(SITE_ID, TOKEN, "token-managed")).resolves.toBeUndefined();
    expect(calls.map((entry) => `${entry.method} ${entry.path}`)).toEqual([
      `GET /d1/database?name=${DATABASE.name}&per_page=100`,
      `POST /d1/database/${DATABASE.uuid}/query`,
    ]);
    const query = calls[1]!.body!;
    expect(query.sql).toBe("SELECT id FROM _emdash_api_tokens WHERE token_hash=? AND name=?");
    expect(query.params).toEqual([digestInNode(TOKEN), MANAGED_TOKEN_NAME]);
    // The fixture digest agrees with node's own SHA-256 of the token's UTF-8 bytes.
    expect(query.params![0]).toBe(createHash("sha256").update(TOKEN, "utf8").digest("base64url"));
    // Nothing but the digest leaves the app: the token itself is never a parameter.
    expect(query.params).not.toContain(TOKEN);
  });
  it("requires a successful D1 result even if a row was returned", async () => {
    mocks.sitesCloudflare.mockResolvedValue({ call: vi.fn().mockResolvedValueOnce([DATABASE])
      .mockResolvedValueOnce([{ success: false, results: [{ id: "token-managed" }] }]) });
    await expect(assertManagedTokenIdentity(SITE_ID, TOKEN, "token-managed")).rejects.toMatchObject({ code: "lookup_failed" });
  });
  it("refuses a same-prefix token whose database row is a different id", async () => {
    // EmDash shows only four characters after the type, so these two tokens look alike in a
    // listing; only the row whose hash is theirs may pass.
    expect(OTHER_TOKEN.slice(0, 11)).toBe(TOKEN.slice(0, 11));
    const error = await rejects("mismatch", TOKEN, "token-managed", [{ id: "token-same-prefix-other" }]);
    expect(error.message).not.toContain("token-managed");
    expect(error.message).not.toContain("token-same-prefix-other");
    expect(error.message).not.toContain("ec_pat_");
  });
  it("refuses a token with no row under the managed name", async () => {
    const error = await rejects("absent", TOKEN, "token-managed", []);
    expect(error.message).not.toContain(TOKEN.slice(7));
  });
  it("refuses more than one row for the same digest", async () => {
    await rejects("ambiguous", TOKEN, "token-managed", [{ id: "token-managed" }, { id: "token-managed" }]);
  });
  it("refuses malformed input before reading anything", async () => {
    await rejects("malformed", "ec_pat_short", "token-managed");
    await rejects("malformed", TOKEN, "");
    expect(mocks.sitesCloudflare).not.toHaveBeenCalled();
  });
  it("refuses a site with no database of its own", async () => {
    mocks.sitesCloudflare.mockResolvedValue(cloudflare(null, []).cf);
    const error = await assertManagedTokenIdentity(SITE_ID, TOKEN, "token-managed").catch((caught: unknown) => caught);
    expect((error as TokenIdentityError).code).toBe("no_database");
  });
  it("refuses a failed read without forwarding its error", async () => {
    const error = await rejects("lookup_failed", TOKEN, "token-managed", new Error(`D1 said ${TOKEN}`));
    expect(error.message).not.toContain("D1 said");
  });
});
