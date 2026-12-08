import { db, nowIso } from "./db";

/**
 * Another service's answer, reused for a short while.
 *
 * The platform reads CrawlSEO from several places on one page view — the feed's board, a
 * brief per decision, the ready count — and those reads are the slowest thing a render does.
 * A cache keyed by the request path means the second reader in a page, and the next page in
 * the same minute, cost nothing.
 *
 * The rule is that a caller declares how long its answer may be reused, and nothing here
 * decides freshness for it: the board may be a minute old, a brief may be a minute old, a
 * site's profile may be ten. A cache that guessed would show the owner a decision that no
 * longer exists. On a miss the read is made and the answer stored; a failed store is not a
 * failed read.
 */
const PRUNE_EVERY = 50;
let writes = 0;

export async function cached<T>(key: string, ttlSeconds: number, load: () => Promise<T>): Promise<T> {
  const database = await db();
  let body: string | null = null;
  try {
    const row = await database
      .prepare("SELECT body, fetched_at FROM integration_cache WHERE key = ?1")
      .bind(key)
      .first<{ body: string; fetched_at: string }>();
    if (row && Date.now() - Date.parse(row.fetched_at) < ttlSeconds * 1000) body = row.body;
  } catch {
    // A cache that cannot be read is a cache that is not there.
  }
  if (body !== null) {
    try {
      return JSON.parse(body) as T;
    } catch {
      // A corrupt row is a miss, not an error.
    }
  }

  const value = await load();
  try {
    await database
      .prepare(
        "INSERT INTO integration_cache (key, body, fetched_at) VALUES (?1, ?2, ?3) " +
          "ON CONFLICT(key) DO UPDATE SET body = excluded.body, fetched_at = excluded.fetched_at",
      )
      .bind(key, JSON.stringify(value), nowIso())
      .run();
    writes += 1;
    // Keys carry cursors, so the table grows with use. Every so often, drop what no read
    // could still want; a day is far longer than any TTL here.
    if (writes % PRUNE_EVERY === 0) {
      await database
        .prepare("DELETE FROM integration_cache WHERE fetched_at < ?1")
        .bind(new Date(Date.now() - 86_400_000).toISOString().replace(/\.\d{3}Z$/, "Z"))
        .run()
        .catch(() => undefined);
    }
  } catch {
    // Storing is best effort: the answer is already in hand.
  }
  return value;
}
