/**
 * The per-site staged-bytes counter (`site_staged_bytes`).
 *
 * The staging quota needs "how many bytes are staged for this site". Answering that with a
 * listing of `assets/` cost two paginated R2 calls per uploaded blob — the dominant cost of a
 * large publish and the reason the account ran into the store's rate limit. The counter is
 * added to on each successful staging write and reset to the exact listing by the batch presence
 * call and by the retention pass, so drift is bounded and self-healing.
 */
import type { D1Database } from "./d1";

/** ISO timestamp, second precision, UTC — the shape every table stores. */
function nowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** The recorded staged bytes, or null when this site has no counter row yet. */
export async function readStagedBytes(database: D1Database, siteId: string): Promise<number | null> {
  const row = await database
    .prepare("SELECT bytes FROM site_staged_bytes WHERE site_id = ?")
    .bind(siteId)
    .first<{ bytes: number }>();
  if (!row) return null;
  const bytes = Number(row.bytes);
  return Number.isFinite(bytes) && bytes >= 0 ? bytes : null;
}

/** Set the counter to an exact listing. */
export async function writeStagedBytes(database: D1Database, siteId: string, bytes: number): Promise<number> {
  const value = Math.max(0, Math.trunc(Number.isFinite(bytes) ? bytes : 0));
  await database
    .prepare(
      `INSERT INTO site_staged_bytes (site_id, bytes, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(site_id) DO UPDATE SET bytes = excluded.bytes, updated_at = excluded.updated_at`,
    )
    .bind(siteId, value, nowIso())
    .run();
  return value;
}

/** Add one staged blob (or remove a rejected one) and return the running total. */
export async function addStagedBytes(database: D1Database, siteId: string, bytes: number): Promise<number> {
  const delta = Math.trunc(Number.isFinite(bytes) ? bytes : 0);
  const row = await database
    .prepare(
      `INSERT INTO site_staged_bytes (site_id, bytes, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(site_id) DO UPDATE
         SET bytes = MAX(0, site_staged_bytes.bytes + excluded.bytes), updated_at = excluded.updated_at
       RETURNING bytes`,
    )
    .bind(siteId, delta, nowIso())
    .first<{ bytes: number }>();
  const total = Number(row?.bytes);
  return Number.isFinite(total) && total >= 0 ? total : delta;
}
