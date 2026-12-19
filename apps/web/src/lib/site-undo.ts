/**
 * Undoing a turn on a connected site.
 *
 * A Wix site has no whole-site snapshot, so the connector records every write it makes in
 * `site_writes` with the value it replaced. This turns those rows back into calls: the fields the
 * change set, with the values they had, and the publish state the item was in. Only the fields the
 * change touched are sent back — the rest of the item is left alone — and system fields are never
 * sent, because the provider owns them.
 *
 * An undo is itself recorded as a write, so a history of saves is one table and an undo can be
 * audited like anything else.
 */
import type { D1Database } from "./d1";

import { all, first } from "./db";
import { wixConnection, wixPublishItem, wixUnpublishItem, wixUpdate } from "./connectors/wix-headless";
import type { SiteRow } from "./sites";

export type WriteRow = {
  id: string;
  kind: string;
  target: string;
  before_json: string | null;
  after_json: string | null;
  published: number;
  created_at: string;
  author?: string | null;
};

export type UndoStep =
  | { op: "update"; collection: string; id: string; data: Record<string, unknown> }
  | { op: "publish"; collection: string; id: string }
  | { op: "unpublish"; collection: string; id: string };

/** Fields the provider owns; sending them back is a refusal, not an undo. */
const SYSTEM = /^_|^(createdDate|updatedDate|lastPublishedDate|revision|owner)$/;

/** `collection:id` — the id keeps anything after the first colon. */
function split(target: string): { collection: string; id: string } | null {
  const at = target.indexOf(":");
  if (at < 1) return null;
  return { collection: target.slice(0, at), id: target.slice(at + 1) };
}

/**
 * What has to be called to put things back, newest change first, so two changes to one field end
 * on the value that was there before the first of them.
 */
export function undoPlan(rows: WriteRow[]): UndoStep[] {
  const steps: UndoStep[] = [];
  for (const row of [...rows].reverse()) {
    const target = split(row.target);
    if (!target) continue;
    if (row.kind === "cms-create") {
      // Undoing a creation takes it off the site rather than deleting it.
      steps.push({ op: "unpublish", ...target });
      continue;
    }
    if (row.kind !== "cms-item") continue;
    let data: Record<string, unknown> | null = null;
    if (row.before_json) {
      try {
        const before = JSON.parse(row.before_json) as unknown;
        if (before && typeof before === "object" && !Array.isArray(before)) {
          data = Object.fromEntries(Object.entries(before as Record<string, unknown>).filter(([key]) => !SYSTEM.test(key)));
        }
      } catch {
        data = null;
      }
    }
    if (data && Object.keys(data).length) {
      steps.push({ op: "update", ...target, data });
      continue;
    }
    /* A publish or unpublish is recorded with no previous value and one marker: `published`.
       Anything else with nothing to put back (an item that could not be read before the change)
       is not reversible, and says so by staying out of the plan. */
    let marker = false;
    try {
      const after = row.after_json ? (JSON.parse(row.after_json) as Record<string, unknown>) : null;
      marker = Boolean(after && typeof after === "object" && Object.keys(after).length === 1 && "published" in after);
    } catch {
      marker = false;
    }
    if (marker) steps.push({ op: row.published ? "unpublish" : "publish", ...target });
  }
  return steps;
}

export async function readWrites(database: D1Database, siteId: string, ids: string[]): Promise<WriteRow[]> {
  if (!ids.length) return [];
  const marks = ids.map((_, index) => `?${index + 2}`).join(", ");
  return all<WriteRow>(
    database
      .prepare(`SELECT id, kind, target, before_json, after_json, published, created_at FROM site_writes WHERE site_id = ?1 AND id IN (${marks}) ORDER BY created_at, rowid`)
      .bind(siteId, ...ids),
  );
}

export type Apply = (step: UndoStep, site: SiteRow, database: D1Database) => Promise<void>;

/** The real calls, behind a seam so the plan can be tested without touching a site. */
async function applyTo(step: UndoStep, site: SiteRow, database: D1Database): Promise<void> {
  const connection = await wixConnection(database, site.id);
  if (!connection) throw new Error("This site's Wix connection is missing, so nothing can be put back.");
  if (step.op === "update") await wixUpdate(connection.credential, step.collection, step.id, step.data);
  else if (step.op === "publish") await wixPublishItem(connection.credential, step.collection, step.id);
  else await wixUnpublishItem(connection.credential, step.collection, step.id);
}

/**
 * Put back what one change wrote. Returns the writes it reversed (empty when there was nothing to
 * reverse) and the ledger ids of the reversal itself, so a caller can offer "undo the undo".
 */
export async function revertWrites(
  database: D1Database,
  site: SiteRow,
  ids: string[],
  author: string,
  apply: Apply = applyTo,
): Promise<{ count: number; reversed: string[] }> {
  const rows = await readWrites(database, site.id, ids);
  const steps = undoPlan(rows);
  for (const step of steps) await apply(step, site, database);
  /* The undo is a write of its own: the same ledger, so the history reads as one story and the
     undo can be undone. */
  const reversed: string[] = [];
  for (const row of rows) {
    const id = crypto.randomUUID();
    reversed.push(id);
    await database
      .prepare(
        "INSERT INTO site_writes (id, site_id, connector, kind, target, before_json, after_json, published, author, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
      )
      .bind(
        id,
        site.id,
        "wix",
        row.kind,
        row.target,
        row.after_json,
        row.before_json,
        // A publish is reversed into an unpublish; a field edit keeps the item as it was.
        row.before_json ? row.published : row.published ? 0 : 1,
        author,
        new Date().toISOString(),
      )
      .run();
  }
  return { count: steps.length, reversed };
}

/** The message's undo point, if it has one. */
export async function readUndoPoint(database: D1Database, siteId: string, messageId: string): Promise<string[]> {
  const row = await first<{ undo_writes: string | null }>(
    database.prepare("SELECT undo_writes FROM chat_messages WHERE id = ?1 AND site_id = ?2").bind(messageId, siteId),
  );
  if (!row?.undo_writes) return [];
  try {
    const ids = JSON.parse(row.undo_writes) as unknown;
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}
