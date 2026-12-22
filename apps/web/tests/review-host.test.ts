import type Database from "better-sqlite3";
import type { D1Database } from "@/lib/d1";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A held review's host is a random capability in the dispatch host map.
 *
 * The label has 80 bits, the map points at one tenant and one staged revision, entries expire
 * after 30 minutes and are refreshed on reuse, and the reverse key lets promotion/supersession
 * delete both entries. No site may be given an id shaped like a review label.
 */

const state = vi.hoisted(() => ({
  database: null as unknown as D1Database,
  kv: new Map<string, string>(),
  puts: [] as { key: string; value: string; ttl: number | null }[],
  deletes: [] as string[],
}));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => null,
}));

const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");

function kvKey(url: URL): string {
  const after = url.pathname.split("/values/")[1] ?? "";
  return decodeURIComponent(after);
}

beforeEach(() => {
  state.kv.clear();
  state.puts = [];
  state.deletes = [];
  process.env.CLOUDFLARE_ACCOUNT_ID = "a".repeat(32);
  process.env.CLOUDFLARE_SITES_TOKEN = "sites-token";
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.hostname !== "api.cloudflare.com") return new Response("unexpected fetch", { status: 500 });
    const key = kvKey(url);
    if (method === "GET") {
      const value = state.kv.get(key);
      return value === undefined
        ? new Response("not found", { status: 404 })
        : new Response(value, { status: 200, headers: { "content-type": "text/plain" } });
    }
    if (method === "PUT") {
      const value = typeof init?.body === "string" ? init.body : "";
      const ttlRaw = url.searchParams.get("expiration_ttl");
      const ttl = ttlRaw === null ? null : Number(ttlRaw);
      state.kv.set(key, value);
      state.puts.push({ key, value, ttl });
      return new Response(JSON.stringify({ success: true, result: null }), { status: 200 });
    }
    if (method === "DELETE") {
      state.kv.delete(key);
      state.deletes.push(key);
      return new Response(JSON.stringify({ success: true, result: null }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.CLOUDFLARE_ACCOUNT_ID;
  delete process.env.CLOUDFLARE_SITES_TOKEN;
});

describe("review host labels and the host map", () => {
  it("mints a 17-character capability label and writes both keys with a 30-minute expiry", async () => {
    const { mintReviewLabel, prepareReviewHost, REVIEW_HOST_LABEL, REVIEW_HOST_TTL_SECONDS } = await import("@/lib/review-host");
    const minted = mintReviewLabel();
    expect(minted).toMatch(REVIEW_HOST_LABEL);
    expect(minted).toHaveLength(17);
    expect(new Set(Array.from({ length: 20 }, () => mintReviewLabel())).size).toBe(20);

    const identity = "rev-24556d3374a8";
    const host = await prepareReviewHost("review-1", "workspace-astrid", identity);
    const label = host.split(".")[0]!;
    expect(host).toBe(`${label}.weareheadless.site`);
    expect(label).toMatch(REVIEW_HOST_LABEL);
    expect(state.kv.get(host)).toBe(`review:workspace-astrid:${identity}`);
    expect(state.kv.get("review-host:review-1")).toBe(label);
    expect(state.puts).toHaveLength(2);
    for (const put of state.puts) expect(put.ttl).toBe(REVIEW_HOST_TTL_SECONDS);
    expect(REVIEW_HOST_TTL_SECONDS).toBe(1800);
  });

  it("reuses the label already minted for the same review and refreshes both expiries", async () => {
    const { prepareReviewHost } = await import("@/lib/review-host");
    const identity = "rev-24556d3374a8";
    const first = await prepareReviewHost("review-reuse", "workspace-astrid", identity);
    state.puts = [];
    const second = await prepareReviewHost("review-reuse", "workspace-astrid", identity);
    expect(second).toBe(first);
    expect(state.puts.map((put) => put.key).sort()).toEqual(
      [first, "review-host:review-reuse"].sort(),
    );
    expect(state.puts.every((put) => put.ttl === 1800)).toBe(true);
  });

  it("replaces a recorded label whose host key points at something else", async () => {
    const { prepareReviewHost } = await import("@/lib/review-host");
    const identity = "rev-24556d3374a8";
    const oldLabel = "raaaaaaaaaaaaaaaa";
    state.kv.set(`review-host:review-collision`, oldLabel);
    state.kv.set(`${oldLabel}.weareheadless.site`, "review:other:rev-000000000000");
    const host = await prepareReviewHost("review-collision", "workspace-astrid", identity);
    expect(host).not.toBe(`${oldLabel}.weareheadless.site`);
    expect(state.kv.get(host)).toBe(`review:workspace-astrid:${identity}`);
    expect(state.kv.get("review-host:review-collision")).toBe(host.split(".")[0]);
  });

  it("deletes both the host key and the reverse key, and tolerates a missing review", async () => {
    const { forgetReviewHost, prepareReviewHost } = await import("@/lib/review-host");
    const host = await prepareReviewHost("review-delete", "workspace-astrid", "rev-24556d3374a8");
    await forgetReviewHost("review-delete");
    expect(state.kv.has(host)).toBe(false);
    expect(state.kv.has("review-host:review-delete")).toBe(false);
    expect(state.deletes.sort()).toEqual([host, "review-host:review-delete"].sort());
    await expect(forgetReviewHost("review-delete")).resolves.toBeUndefined();
    await expect(forgetReviewHost("")).resolves.toBeUndefined();
  });

  it("reserves a label shaped id from every site and leaves normal ids alone", async () => {
    const { siteNames } = await import("@platform/sites");
    expect(() => siteNames(`r${"a".repeat(16)}`)).toThrow(/invalid site id/);
    expect(() => siteNames(`r${"a".repeat(24)}`)).toThrow(/invalid site id/);
    expect(siteNames("astrid-rincon-6b89").url).toBe("https://astrid-rincon-6b89.weareheadless.site");
    expect(siteNames("r-site-a").script).toBe("wh-site-r-site-a");
  });
});


describe("working host labels and the host map", () => {
  it("mints a 17-character working label and writes tenant/site mapping with a 30-minute expiry", async () => {
    const { mintWorkingLabel, prepareWorkingHost, WORKING_HOST_LABEL, REVIEW_HOST_TTL_SECONDS } = await import("@/lib/review-host");
    const minted = mintWorkingLabel();
    expect(minted).toMatch(WORKING_HOST_LABEL);
    expect(minted).not.toMatch(/^r/);
    expect(new Set(Array.from({ length: 20 }, () => mintWorkingLabel())).size).toBe(20);
    const host = await prepareWorkingHost("site-a", "workspace-astrid");
    const label = host.split(".")[0]!;
    expect(host).toBe(`${label}.weareheadless.site`);
    expect(label).toMatch(WORKING_HOST_LABEL);
    expect(state.kv.get(host)).toBe("working:workspace-astrid:site-a");
    expect(state.kv.get("working-host:site-a")).toBe(label);
    expect(state.puts).toHaveLength(2);
    for (const put of state.puts) expect(put.ttl).toBe(REVIEW_HOST_TTL_SECONDS);
  });

  it("reuses a site's working label, replaces a collision, and deletes both keys", async () => {
    const { forgetWorkingHost, prepareWorkingHost } = await import("@/lib/review-host");
    const first = await prepareWorkingHost("site-a", "workspace-astrid");
    state.puts = [];
    const second = await prepareWorkingHost("site-a", "workspace-astrid");
    expect(second).toBe(first);
    expect(state.puts.map((put) => put.key).sort()).toEqual([first, "working-host:site-a"].sort());

    state.kv.set("working-host:site-a", "waaaaaaaaaaaaaaaa");
    state.kv.set("waaaaaaaaaaaaaaaa.weareheadless.site", "working:other-tenant:other-site");
    const fresh = await prepareWorkingHost("site-a", "workspace-astrid");
    expect(fresh).not.toBe("waaaaaaaaaaaaaaaa.weareheadless.site");
    expect(state.kv.get(fresh)).toBe("working:workspace-astrid:site-a");
    await forgetWorkingHost("site-a");
    expect(state.kv.has(fresh)).toBe(false);
    expect(state.kv.has("working-host:site-a")).toBe(false);
    await expect(forgetWorkingHost("")).resolves.toBeUndefined();
  });

  it("reserves a working-shaped label from every site", async () => {
    const { siteNames } = await import("@platform/sites");
    expect(() => siteNames(`w${"a".repeat(16)}`)).toThrow(/invalid site id/);
    expect(siteNames("wa-site").url).toBe("https://wa-site.weareheadless.site");
  });
});

describe("host cleanup on review lifecycle", () => {
  let sqlite: Database.Database;

  beforeEach(() => {
    const made = testDatabase();
    sqlite = made.sqlite;
    seedTenant(sqlite, "tenant-a");
    sqlite
      .prepare("INSERT INTO sites (id, customer_id, url, status, provider, code_repo) VALUES ('site-a', 'tenant-a', 'https://site.test', 'ready', 'emdash', 'owner/site')")
      .run();
    state.database = made.database;
  });

  it("deletes the host when the review is published", async () => {
    const { freezeReview, settleReview } = await import("@/lib/site-reviews");
    const { prepareReviewHost } = await import("@/lib/review-host");
    const site = { id: "site-a", customer_id: "tenant-a", provider: "emdash", code_repo: "owner/site" } as never;
    const identity = "rev-24556d3374a8";
    const review = await freezeReview(state.database as never, site, {
      message: "Held review",
      proposalId: "proposal-1",
      identity,
      baseCommit: "ce362c864135a2ac4476a3c0c0c2c04bfb71afd3",
      tree: "65b9d00080d8e77cf233ea99a9f67f443d93ed03",
      author: "owner",
      content: { contract: "content-v1", digest: "", body: { settings: {}, menus: {}, entries: {} } },
    });
    const host = await prepareReviewHost(review.id, "tenant-a", identity);
    expect(state.kv.has(host)).toBe(true);

    await settleReview(state.database as never, review.id, "published");
    expect(state.kv.has(host)).toBe(false);
    expect(state.kv.has(`review-host:${review.id}`)).toBe(false);
  });

  it("deletes the host of a review superseded by a newer freeze", async () => {
    const { freezeReview } = await import("@/lib/site-reviews");
    const { prepareReviewHost } = await import("@/lib/review-host");
    const site = { id: "site-a", customer_id: "tenant-a", provider: "emdash", code_repo: "owner/site" } as never;
    const identity = "rev-111122223333";
    const input = {
      message: "Held review",
      proposalId: "proposal-2",
      identity,
      baseCommit: "ce362c864135a2ac4476a3c0c0c2c04bfb71afd3",
      tree: "65b9d00080d8e77cf233ea99a9f67f443d93ed03",
      author: "owner",
    };
    const older = await freezeReview(state.database as never, site, {
      ...input,
      content: { contract: "content-v1", digest: "", body: { settings: { title: "Older" }, menus: {}, entries: {} } },
    });
    const host = await prepareReviewHost(older.id, "tenant-a", identity);
    expect(state.kv.has(host)).toBe(true);

    const newer = await freezeReview(state.database as never, site, {
      ...input,
      content: { contract: "content-v1", digest: "", body: { settings: { title: "Newer" }, menus: {}, entries: {} } },
    });
    expect(newer.id).not.toBe(older.id);
    expect(state.kv.has(host)).toBe(false);
    expect(state.kv.has(`review-host:${older.id}`)).toBe(false);
  });
});


describe("host cleanup when a change closes", () => {
  it("deletes the host when a pending change is withdrawn", async () => {
    const { createPending, withdrawPending } = await import("@/lib/site-pending");
    const { freezeReview } = await import("@/lib/site-reviews");
    const { prepareReviewHost } = await import("@/lib/review-host");
    const { seedTenant, testDatabase: makeDatabase } = await import("./fixtures/fake-d1");
    const made = makeDatabase();
    const sqlite = made.sqlite;
    seedTenant(sqlite, "tenant-a2");
    sqlite
      .prepare("INSERT INTO sites (id, customer_id, url, status, provider, code_repo) VALUES ('site-a2', 'tenant-a2', 'https://site.test', 'ready', 'emdash', 'owner/site')")
      .run();
    const site = { id: "site-a2", customer_id: "tenant-a2", provider: "emdash", code_repo: "owner/site" } as never;
    const pending = await createPending(made.database, site, "Change", [], "owner");
    const identity = "rev-24556d3374a8";
    const review = await freezeReview(made.database, site, {
      message: "Change",
      changeId: pending.id,
      identity,
      baseCommit: "ce362c864135a2ac4476a3c0c0c2c04bfb71afd3",
      tree: "65b9d00080d8e77cf233ea99a9f67f443d93ed03",
      author: "owner",
      content: { contract: "content-v1", digest: "", body: { settings: {}, menus: {}, entries: {} } },
    });
    const host = await prepareReviewHost(review.id, "tenant-a2", identity);
    expect(state.kv.has(host)).toBe(true);
    await withdrawPending(made.database, site, pending.id);
    expect(state.kv.has(host)).toBe(false);
    expect(state.kv.has(`review-host:${review.id}`)).toBe(false);
  });
});
