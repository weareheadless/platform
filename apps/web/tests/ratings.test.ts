import { describe, expect, it } from "vitest";

import type { D1Database } from "@/lib/d1";
import { isRating, mattersPanel, readRating, readRatings, saveRating } from "@/lib/ratings";
import type { ResearchFinding } from "@/lib/research";

/**
 * The rating store is the owner's judgement, kept locally so it survives an engine that is
 * away. These tests pin the upsert (one row per finding), the reads, and the panel the feed
 * shows back to the owner.
 */

/** The minimum of D1 the store touches, in memory, keyed the way the unique index is. */
class RatingsD1 {
  rows = new Map<string, { site: string; finding: string; rating: string; reason: string | null; updatedAt: string }>();
  prepare(sql: string) {
    const binds: unknown[] = [];
    const statement = {
      bind: (...values: unknown[]) => {
        binds.push(...values);
        return statement;
      },
      first: async () => {
        if (sql.includes("FROM research_ratings")) {
          const row = this.rows.get(`${binds[0]}|${binds[1]}`);
          return row ? { findingId: row.finding, rating: row.rating, reason: row.reason, updatedAt: row.updatedAt } : null;
        }
        return null;
      },
      run: async () => {
        if (sql.includes("INSERT INTO research_ratings")) {
          const site = String(binds[1]);
          const finding = String(binds[2]);
          this.rows.set(`${site}|${finding}`, {
            site,
            finding,
            rating: String(binds[3]),
            reason: binds[4] === null || binds[4] === undefined ? null : String(binds[4]),
            updatedAt: String(binds[5]),
          });
          return { success: true, results: [], meta: { changes: 1 } };
        }
        return { success: true, results: [], meta: { changes: 0 } };
      },
      all: async () => {
        if (sql.includes("FROM research_ratings")) {
          const site = String(binds[0]);
          const results = [...this.rows.values()]
            .filter((row) => row.site === site)
            .map((row) => ({ findingId: row.finding, rating: row.rating, reason: row.reason, updatedAt: row.updatedAt }));
          return { success: true, results, meta: {} };
        }
        return { success: true, results: [], meta: {} };
      },
    };
    return statement;
  }
}

const db = () => new RatingsD1() as unknown as D1Database;

const finding = (id: string, theme: string): ResearchFinding => ({
  id,
  runId: null,
  type: "CONCERN",
  theme,
  primaryQuery: null,
  summary: "A finding with enough words to be real.",
  confidence: 60,
  sentiment: null,
  urgency: null,
  suggestedActionKind: null,
  sources: [],
  createdAt: "2026-12-01T00:00:00Z",
});

describe("the rating store", () => {
  it("stores a rating and reads it back", async () => {
    const database = db();
    await saveRating(database, "site-1", "find-1", "relevant", "This is exactly our customer.");
    const rows = await readRatings(database, "site-1");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ findingId: "find-1", rating: "relevant", reason: "This is exactly our customer." });
    expect(await readRating(database, "site-1", "find-1")).toMatchObject({ rating: "relevant" });
  });

  it("keeps one row per finding: rating again replaces the last judgement", async () => {
    const database = db();
    await saveRating(database, "site-1", "find-1", "relevant", null);
    await saveRating(database, "site-1", "find-1", "ignored", "Not our market.");
    const rows = await readRatings(database, "site-1");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ rating: "ignored", reason: "Not our market." });
  });

  it("does not let one site see another's ratings", async () => {
    const database = db();
    await saveRating(database, "site-1", "find-1", "relevant", null);
    expect(await readRatings(database, "site-2")).toHaveLength(0);
  });
});

describe("what we now know matters", () => {
  it("names the themes the owner marked relevant and set aside", () => {
    const panel = mattersPanel(
      [
        { findingId: "find-1", rating: "relevant", reason: null, updatedAt: "2026-12-02T00:00:00Z" },
        { findingId: "find-2", rating: "ignored", reason: null, updatedAt: "2026-12-01T00:00:00Z" },
      ],
      [finding("find-1", "Delivery times worry people"), finding("find-2", "A competitor's prices")],
    );
    expect(panel.matters).toEqual(["Delivery times worry people"]);
    expect(panel.ignored).toEqual(["A competitor's prices"]);
  });

  it("leaves out a rating it cannot name rather than showing an id", () => {
    const panel = mattersPanel([{ findingId: "gone", rating: "relevant", reason: null, updatedAt: "2026-12-02T00:00:00Z" }], [finding("find-1", "Kept")]);
    expect(panel.matters).toEqual([]);
  });
});

describe("rating values", () => {
  it("accepts only relevant or ignored", () => {
    expect(isRating("relevant")).toBe(true);
    expect(isRating("ignored")).toBe(true);
    expect(isRating("maybe")).toBe(false);
    expect(isRating(undefined)).toBe(false);
  });
});
