/**
 * What changed on a connected site, and one button per change to put it back.
 *
 * `site_writes` has recorded every connector write since the connector was built: the fields it
 * changed, the values they held, and whether it published. Undo used to read only the current
 * turn's list, so a change made before that list existed had no button at all. This reads the
 * ledger itself, groups the writes a turn made into one entry, and says what each entry did.
 */
import type { D1Database } from "./d1";

import { all } from "./db";
import type { WriteRow } from "./site-undo";

export type HistoryEdit = { label: string; before: string; after: string };

export type HistoryEntry = {
  /** The newest write in the entry. */
  at: string;
  author: string | null;
  /** The writes to reverse, in the order they were made. */
  ids: string[];
  edits: HistoryEdit[];
};

/** Fields the provider owns; they never show as a change the owner made. */
const SYSTEM = /^_|^(createdDate|updatedDate|lastPublishedDate|revision|owner|id)$/;

const show = (value: unknown): string => {
  if (value === undefined || value === null) return "";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 160 ? `${text.slice(0, 157)}…` : text;
};

function parse(value: string | null): Record<string, unknown> | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function target(target: string): string {
  const at = target.indexOf(":");
  return at > 0 ? target.slice(0, at) : target;
}

/** One row's effect, in the owner's words. */
export function describeWrite(row: WriteRow): HistoryEdit[] {
  const collection = target(row.target);
  const before = parse(row.before_json);
  const after = parse(row.after_json);
  if (row.kind === "cms-create") return [{ label: `New item in ${collection}`, before: "", after: after ? show(after.name ?? after.title ?? after.label ?? "added") : "added" }];
  if (!after) return [{ label: `${collection} item`, before: show(before), after: "removed" }];

  /* The ledger records what the call sent, so the fields it names are the change. A key the call
     did not send was not touched, however the full item before it looked. */
  const keys = Object.keys(after).filter((key) => !SYSTEM.test(key));
  const edits: HistoryEdit[] = [];
  for (const key of keys) {
    const was = before?.[key];
    const is = after[key];
    if (row.before_json && JSON.stringify(was) === JSON.stringify(is)) continue;
    // A publish is recorded as its own one-key marker.
    if (key === "published") {
      edits.push({ label: collection, before: was ? "published" : "not published", after: is ? "published" : "not published" });
      continue;
    }
    edits.push({ label: `${collection} · ${key}`, before: show(was), after: show(is) });
  }
  return edits;
}

/** The last changes on a site, newest first, one entry per turn. */
export async function readHistory(database: D1Database, siteId: string, limit = 20): Promise<HistoryEntry[]> {
  const rows = await all<WriteRow>(
    database
      .prepare("SELECT id, kind, target, before_json, after_json, published, created_at, author FROM site_writes WHERE site_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 300")
      .bind(siteId),
  );
  const entries: HistoryEntry[] = [];
  for (const row of rows) {
    const previous = entries.at(-1);
    const gap = previous ? Date.parse(previous.at) - Date.parse(row.created_at) : Infinity;
    const sameTurn = previous && gap >= 0 && gap < 180_000 && previous.author === (row.author ?? null);
    if (sameTurn) {
      previous.ids.push(row.id);
      // Rows come newest first inside a turn, so the edits are prepended to read in order.
      previous.edits.unshift(...describeWrite(row));
      continue;
    }
    entries.push({ at: row.created_at, author: row.author ?? null, ids: [row.id], edits: describeWrite(row) });
    if (entries.length >= limit) break;
  }
  return entries;
}

/** The change to offer as "Undo last change": the most recent one that can be reversed. */
export async function lastChange(database: D1Database, siteId: string): Promise<HistoryEntry | null> {
  const [entry] = await readHistory(database, siteId, 1);
  return entry ?? null;
}
