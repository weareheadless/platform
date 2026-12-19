import { getCloudflareContext } from "@opennextjs/cloudflare";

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
 *
 * An answer just past its reuse window is served at once and refreshed behind the response.
 * That is what keeps a slow or briefly unreachable service from being the page's latency:
 * a quarter of a second of freshness is not worth four seconds of waiting.
 */
const PRUNE_EVERY = 50;
let writes = 0;

type CacheRow = { body: string; fetched_at: string };

function parse<T>(body: string): T | null {
  try {
    return JSON.parse(body) as T;
  } catch {
    return null;
  }
}

/** Whether the other end understood the request and refused it, so repeating changes nothing. */
function refused(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" && status >= 400 && status < 500 && status !== 429;
}

async function remember<T>(database: Awaited<ReturnType<typeof db>>, key: string, value: T): Promise<void> {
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
}

async function forget(database: Awaited<ReturnType<typeof db>>, key: string): Promise<void> {
  // A refusal is a state that changed — the project is gone, or is not connected. The next
  // reader must ask again instead of being served the rows that state replaced.
  await database.prepare("DELETE FROM integration_cache WHERE key = ?1").bind(key).run().catch(() => undefined);
}

/**
 * Let the work finish after the response. Without a Worker context — a test, a plain call —
 * it is simply left to run; either way its failure never reaches the reader.
 */
async function afterResponse(work: Promise<unknown>): Promise<void> {
  const settled = work.catch(() => undefined);
  try {
    const { ctx } = await getCloudflareContext({ async: true });
    ctx.waitUntil(settled);
  } catch {
    void settled;
  }
}

export async function cached<T>(
  key: string,
  ttlSeconds: number,
  load: () => Promise<T>,
  /**
   * How much older than its TTL an answer may be. Past the TTL and inside this window it is
   * shown at once and refreshed behind the response; past the window the caller's load decides.
   * Zero means the caller would rather fail than show an older answer.
   */
  staleSeconds = 0,
): Promise<T> {
  const database = await db();
  let row: CacheRow | null = null;
  try {
    row = await database
      .prepare("SELECT body, fetched_at FROM integration_cache WHERE key = ?1")
      .bind(key)
      .first<CacheRow>();
  } catch {
    // A cache that cannot be read is a cache that is not there.
  }
  const age = row ? Date.now() - Date.parse(row.fetched_at) : Number.POSITIVE_INFINITY;
  if (row && age < ttlSeconds * 1000) {
    const fresh = parse<T>(row.body);
    if (fresh !== null) return fresh;
  }

  if (row && staleSeconds > 0 && age < staleSeconds * 1000) {
    const last = parse<T>(row.body);
    if (last !== null) {
      // Serve what was measured and bring it up to date behind the response.
      await afterResponse(
        load()
          .then((value) => remember(database, key, value))
          .catch((error) => (refused(error) ? forget(database, key) : undefined)),
      );
      return last;
    }
  }

  const value = await load();
  await remember(database, key, value);
  return value;
}
