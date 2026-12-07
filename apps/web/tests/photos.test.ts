import { beforeEach, describe, expect, it } from "vitest";

import type { D1Database } from "@/lib/d1";
import {
  enqueuePhotoDownload,
  flushPhotoDownloads,
  matchCatalog,
  normalizePhotoQuery,
  PHOTO_DOWNLOADS_PER_RUN,
  queryIsFresh,
  readQuery,
  savePhotos,
  saveQuery,
  type DownloadDeliver,
} from "@/lib/photos";

/**
 * The shared photo catalogue: query normalization and freshness, the word-overlap fallback, and
 * the download queue's one-request-per-(site, photo) rule. The Unsplash API itself is not called.
 */

/** The minimum of D1 the photo code touches, in memory. */
class FakeD1 {
  catalog = new Map<string, Record<string, unknown>>();
  queries = new Map<string, { photo_ids: string; fetched_at: string }>();
  downloads = new Map<string, { id: string; site_id: string; photo_id: string; download_location: string; status: string; attempts: number; error: string | null; updated_at: string }>();

  prepare(sql: string) {
    const self = this;
    const run = async (binds: unknown[]) => {
      if (sql.includes("INSERT INTO photo_catalog")) {
        const [id, raw, width, height, color, blur_hash, description, alt, tags, photographer, photographer_username, photographer_url, download_location] = binds as string[];
        self.catalog.set(String(id), { id, raw, width, height, color, blur_hash, description, alt, tags, photographer, photographer_username, photographer_url, download_location } as Record<string, unknown>);
        return { success: true, results: [], meta: { changes: 1 } };
      }
      if (sql.includes("INSERT INTO photo_queries")) {
        const [query, orientation, photo_ids, fetched_at] = binds as string[];
        self.queries.set(`${query}|${orientation}`, { photo_ids, fetched_at } as { photo_ids: string; fetched_at: string });
        return { success: true, results: [], meta: { changes: 1 } };
      }
      if (sql.includes("INSERT INTO photo_downloads")) {
        const [id, site_id, photo_id, download_location, updated_at] = binds as string[];
        const key = `${site_id}|${photo_id}`;
        if (self.downloads.has(key)) return { success: true, results: [], meta: { changes: 0 } };
        self.downloads.set(key, { id, site_id, photo_id, download_location, status: "queued", attempts: 0, error: null, updated_at } as { id: string; site_id: string; photo_id: string; download_location: string; status: string; attempts: number; error: string | null; updated_at: string });
        return { success: true, results: [], meta: { changes: 1 } };
      }
      if (sql.includes("UPDATE photo_downloads")) {
        const [id, status, error, updated_at] = binds as (string | null)[];
        for (const entry of self.downloads.values()) {
          if (entry.id === id) {
            entry.status = String(status);
            entry.attempts += 1;
            entry.error = error ?? null;
            entry.updated_at = String(updated_at);
          }
        }
        return { success: true, results: [], meta: { changes: 1 } };
      }
      return { success: true, results: [], meta: { changes: 0 } };
    };
    const first = async (binds: unknown[]) => {
      if (sql.includes("FROM photo_queries")) return self.queries.get(`${binds[0]}|${binds[1]}`) ?? null;
      if (sql.includes("FROM photo_catalog") && sql.includes("WHERE id = ")) return self.catalog.get(String(binds[0])) ?? null;
      if (sql.includes("FROM photo_downloads") && sql.includes("site_id = ")) {
        return self.downloads.get(`${binds[0]}|${binds[1]}`) ?? null;
      }
      return null;
    };
    const all = async (binds: unknown[]) => {
      if (sql.includes("FROM photo_catalog") && sql.includes("IN (")) {
        const results = (binds as string[]).map((id) => self.catalog.get(id)).filter(Boolean);
        return { success: true, results, meta: {} };
      }
      if (sql.includes("FROM photo_catalog") && sql.includes("LIKE")) {
        const words = (binds as string[]).map((pattern) => pattern.replace(/%/g, ""));
        const results = [...self.catalog.values()].filter((entry) => {
          const haystack = [entry.description, entry.alt, entry.tags].join(" ").toLowerCase();
          return words.some((word) => haystack.includes(word));
        });
        return { success: true, results, meta: {} };
      }
      if (sql.includes("FROM photo_downloads") && sql.includes("status = 'queued'")) {
        const limit = Number(binds[0] ?? PHOTO_DOWNLOADS_PER_RUN);
        const results = [...self.downloads.values()].filter((entry) => entry.status === "queued").slice(0, limit);
        return { success: true, results, meta: {} };
      }
      return { success: true, results: [], meta: {} };
    };
    return {
      bind: (...binds: unknown[]) => ({ first: () => first(binds), run: () => run(binds), all: () => all(binds) }),
    };
  }

  async batch(statements: { run: () => Promise<unknown> }[]) {
    const results = [];
    for (const statement of statements) results.push(await statement.run());
    return results;
  }
}

const db = () => new FakeD1() as unknown as D1Database;

const photo = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  raw: `https://images.unsplash.com/${id}`,
  width: 4000,
  height: 6000,
  color: "#cccccc",
  blurHash: null,
  description: "A tidy living room with plants",
  alt: "A tidy living room with plants",
  tags: ["living room", "tidy"],
  photographer: "Ada Lovelace",
  photographerUrl: "https://unsplash.com/@ada",
  photoUrl: "https://unsplash.com/photos/abc",
  downloadLocation: `https://api.unsplash.com/photos/${id}/download`,
  ...extra,
});

describe("normalizePhotoQuery", () => {
  it("lowercases, strips accents and collapses whitespace", () => {
    expect(normalizePhotoQuery("  Café   ARTISANAL ")).toBe("cafe artisanal");
  });

  it("is the fact in every language: case, accents and whitespace only", () => {
    expect(normalizePhotoQuery("Sourdough  Bread")).toBe("sourdough bread");
    expect(normalizePhotoQuery("sourdough bread")).toBe("sourdough bread");
  });
});

describe("queryIsFresh", () => {
  const now = Date.parse("2026-06-01T00:00:00Z");
  it("is fresh inside the 30-day window and stale after it", () => {
    expect(queryIsFresh("2026-05-20T00:00:00Z", now)).toBe(true);
    expect(queryIsFresh("2026-04-01T00:00:00Z", now)).toBe(false);
  });
  it("treats an unparseable timestamp as stale", () => {
    expect(queryIsFresh("not a date", now)).toBe(false);
  });
});

describe("the query cache", () => {
  it("returns a stored search's ids, and null once it is older than the TTL", async () => {
    const database = db() as unknown as FakeD1;
    await saveQuery(database as unknown as D1Database, "Tidy Living Room", "landscape", ["p1", "p2"]);
    expect(await readQuery(database as unknown as D1Database, "tidy   living room", "landscape")).toEqual(["p1", "p2"]);
    database.queries.set("tidy living room|landscape", { photo_ids: '["p1","p2"]', fetched_at: "2020-01-01T00:00:00Z" });
    expect(await readQuery(database as unknown as D1Database, "tidy living room", "landscape")).toBeNull();
  });
});

describe("the catalogue fallback", () => {
  it("matches descriptions and tags by word overlap when the API is rate-limited", async () => {
    const database = db() as unknown as D1Database;
    await savePhotos(database, [photo("p1"), photo("p2", { description: "A cat on a sofa", alt: "A cat on a sofa", tags: ["cat"] })]);
    const matched = await matchCatalog(database, "living room plants");
    expect(matched.map((entry) => entry.id)).toEqual(["p1"]);
    expect(await matchCatalog(database, "nothing here")).toEqual([]);
  });
});

describe("download notifications", () => {
  beforeEach(() => {
    process.env.UNSPLASH_ACCESS_KEY = "test-key";
  });

  it("queues a (site, photo) pair once, however often it is used", async () => {
    const database = db() as unknown as FakeD1;
    await enqueuePhotoDownload(database as unknown as D1Database, "site-1", "p1", "https://api.unsplash.com/photos/p1/download");
    await enqueuePhotoDownload(database as unknown as D1Database, "site-1", "p1", "https://api.unsplash.com/photos/p1/download");
    await enqueuePhotoDownload(database as unknown as D1Database, "site-2", "p1", "https://api.unsplash.com/photos/p1/download");
    expect(database.downloads.size).toBe(2);
  });

  it("sends each queued pair once and never again", async () => {
    const database = db() as unknown as D1Database;
    const sent: string[] = [];
    const deliver: DownloadDeliver = async (_key, url) => {
      sent.push(url);
      return { ok: true };
    };
    await enqueuePhotoDownload(database, "site-1", "p1", "https://api.unsplash.com/photos/p1/download");
    await enqueuePhotoDownload(database, "site-1", "p2", "https://api.unsplash.com/photos/p2/download");

    expect(await flushPhotoDownloads(database, deliver)).toEqual({ sent: 2, queued: 0 });
    expect(sent).toHaveLength(2);

    expect(await flushPhotoDownloads(database, deliver)).toEqual({ sent: 0, queued: 0 });
    expect(sent).toHaveLength(2);
  });

  it("leaves a refused pair queued for a later run", async () => {
    const database = db() as unknown as D1Database;
    let allow = false;
    const deliver: DownloadDeliver = async () => (allow ? { ok: true } : { ok: false, error: "HTTP 403" });
    await enqueuePhotoDownload(database, "site-1", "p1", "https://api.unsplash.com/photos/p1/download");

    expect(await flushPhotoDownloads(database, deliver)).toEqual({ sent: 0, queued: 1 });
    allow = true;
    expect(await flushPhotoDownloads(database, deliver)).toEqual({ sent: 1, queued: 0 });
  });

  it("aborts the rest of the batch when the library rate-limits, leaving them queued", async () => {
    const fake = db() as unknown as FakeD1;
    const database = fake as unknown as D1Database;
    await enqueuePhotoDownload(database, "site-1", "p1", "u1");
    await enqueuePhotoDownload(database, "site-1", "p2", "u2");
    await enqueuePhotoDownload(database, "site-1", "p3", "u3");
    // The first entry is refused for the rate limit; the other two only answer if not aborted.
    const deliver: DownloadDeliver = (_key, url, signal) =>
      url === "u1"
        ? Promise.resolve({ ok: false, error: "HTTP 429", rateLimited: true })
        : new Promise((resolve) => {
            const timer = setTimeout(() => resolve({ ok: true }), 2000);
            signal?.addEventListener("abort", () => {
              clearTimeout(timer);
              resolve({ ok: false, error: "aborted" });
            });
          });
    expect(await flushPhotoDownloads(database, deliver)).toEqual({ sent: 0, queued: 3 });
    expect([...fake.downloads.values()].every((entry) => entry.status === "queued")).toBe(true);
  });
});

/**
 * A wrong photo is worse than none: the fallback may only return a photo that really carries the
 * query. The cleaning direction's own set is in the catalogue, so a dentist query must not pull
 * its bathroom photo just because both say "clean room".
 */
describe("the catalogue fallback's relevance", () => {
  const bathroom = () =>
    photo("photo-1718894070114-6de0e98449a2", {
      description: "Clean bathroom with a white round sink, marble counter and light wood cabinet",
      alt: "Clean bathroom with a white round sink, marble counter and light wood cabinet",
      tags: ["bathroom", "sink", "clean", "detail", "room", "tidy", "surfaces"],
    });
  const rye = () =>
    photo("rye-1", {
      description: "Sliced rye bread loaf on a wooden board",
      alt: "Sliced rye bread loaf on a wooden board",
      tags: ["rye", "bread", "loaf", "sourdough", "wooden"],
    });

  it("does not match a dentist query to the cleaning set's bathroom photo", async () => {
    const database = db() as unknown as D1Database;
    await savePhotos(database, [bathroom()]);
    // "clean", "room", "light", "white" are filler: dental and treatment carry the query, and the
    // bathroom carries neither.
    expect(await matchCatalog(database, "dental treatment room daylight")).toEqual([]);
    // Only "sink" overlaps, and one word is not enough.
    expect(await matchCatalog(database, "dental hygiene toothbrush clean sink morning light")).toEqual([]);
  });

  it("matches a rye bread query to a rye bread photo", async () => {
    const database = db() as unknown as D1Database;
    await savePhotos(database, [bathroom(), rye()]);
    expect((await matchCatalog(database, "rye bread loaf")).map((entry) => entry.id)).toEqual(["rye-1"]);
  });

  it("needs at least two meaningful words, covering at least half the query", async () => {
    const database = db() as unknown as D1Database;
    await savePhotos(database, [rye()]);
    expect(await matchCatalog(database, "sourdough")).toEqual([]); // one word is never enough
    expect((await matchCatalog(database, "rye bread on a wooden board")).map((entry) => entry.id)).toEqual(["rye-1"]); // half
    expect(await matchCatalog(database, "rye tomatoes basil")).toEqual([]); // one of three is less than half
  });

  it("returns nothing for a query of filler words only", async () => {
    const database = db() as unknown as D1Database;
    await savePhotos(database, [bathroom()]);
    expect(await matchCatalog(database, "close up light clean room")).toEqual([]);
  });
});
