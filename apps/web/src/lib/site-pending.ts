/**
 * A change prepared on a connected site, waiting for the owner.
 *
 * A connector call that would change the live CMS is recorded here instead of being made: the
 * tool and its arguments, the strings it would change, and the values those fields hold now. The
 * owner looks at the sketch, and only then are the calls replayed — in order, through the same
 * connector, so each one still lands in `site_writes` and Undo keeps working.
 *
 * The record is per turn, because a turn is what the owner sees and what Undo reverses. A newer
 * preparation supersedes an older one: two prepared changes to the same words cannot both be
 * approved in a sane order.
 */
import type { D1Database } from "./d1";

import { all, first, nowIso } from "./db";
import { connectorFor, type HeldCall } from "./site-connector";
import { wixConnection, wixGet } from "./connectors/wix-headless";
import type { PreviewPatch } from "./code-preview";
import type { SiteRow } from "./sites";

export type PendingStatus = "pending" | "applied" | "withdrawn" | "superseded" | "stale";

export type PendingChange = {
  id: string;
  site_id: string;
  customer_id: string;
  message: string;
  calls: HeldCall[];
  status: PendingStatus;
  author: string | null;
  created_at: string;
  applied_at: string | null;
};

type Row = {
  id: string;
  site_id: string;
  customer_id: string;
  message: string;
  calls_json: string;
  status: PendingStatus;
  author: string | null;
  created_at: string;
  applied_at: string | null;
};

function show(row: Row): PendingChange {
  let calls: HeldCall[] = [];
  try {
    const parsed = JSON.parse(row.calls_json) as unknown;
    if (Array.isArray(parsed)) calls = parsed as HeldCall[];
  } catch {
    calls = [];
  }
  return { ...row, calls };
}

/** One line naming what would change, for the page and the chat card. */
export function describeCalls(calls: HeldCall[]): string {
  const parts: string[] = [];
  for (const call of calls) {
    const collection = String(call.args.collection ?? "");
    if (call.tool === "content_update") {
      const data = (call.args.data ?? {}) as Record<string, unknown>;
      const expect = call.expect ?? {};
      const fields = Object.keys(data);
      const first_ = fields[0];
      const before = first_ !== undefined ? expect[first_] : undefined;
      const after = first_ !== undefined ? data[first_] : undefined;
      const detail =
        typeof before === "string" && typeof after === "string"
          ? `${first_}: “${before}” → “${after}”`
          : fields.length
            ? fields.join(", ")
            : "fields";
      parts.push(`${collection} ${detail}`);
    } else if (call.tool === "content_create") {
      parts.push(`New item in ${collection}`);
    } else if (call.tool === "content_publish") {
      parts.push(`Publish in ${collection}`);
    } else if (call.tool === "content_unpublish") {
      parts.push(`Unpublish in ${collection}`);
    }
  }
  const line = parts.join("; ");
  return line.length > 180 ? `${line.slice(0, 177)}…` : line || "A change to your content";
}

/** The sketch, when the change substitutes words that are on the page. */
export function pendingSketch(change: PendingChange): PreviewPatch | null {
  const html = change.calls.flatMap((call) => call.swaps ?? []).slice(0, 12);
  return html.length ? { html } : null;
}

/**
 * Record a turn's prepared calls. An older preparation for the same site is superseded: it was
 * never applied, and leaving two open would let the owner approve the wrong one.
 */
export async function createPending(
  database: D1Database,
  site: SiteRow,
  message: string,
  calls: HeldCall[],
  author: string | null,
): Promise<PendingChange> {
  const id = crypto.randomUUID();
  const created_at = nowIso();
  await database
    .prepare("UPDATE pending_changes SET status = 'superseded' WHERE site_id = ?1 AND status = 'pending'")
    .bind(site.id)
    .run();
  await database
    .prepare(
      "INSERT INTO pending_changes (id, site_id, customer_id, message, calls_json, status, author, created_at) VALUES (?1, ?2, ?3, ?4, ?5, 'pending', ?6, ?7)",
    )
    .bind(id, site.id, site.customer_id, message, JSON.stringify(calls), author, created_at)
    .run();
  return { id, site_id: site.id, customer_id: site.customer_id, message, calls, status: "pending", author, created_at, applied_at: null };
}

export async function readPending(database: D1Database, id: string): Promise<PendingChange | null> {
  const row = await first<Row>(database.prepare("SELECT * FROM pending_changes WHERE id = ?1").bind(id));
  return row ? show(row) : null;
}

/** The change waiting for this customer right now, if any: what the editor opens on. */
export async function latestPending(database: D1Database, customerId: string): Promise<PendingChange | null> {
  const row = await first<Row>(
    database
      .prepare("SELECT * FROM pending_changes WHERE customer_id = ?1 AND status = 'pending' ORDER BY created_at DESC LIMIT 1")
      .bind(customerId),
  );
  return row ? show(row) : null;
}

async function setStatus(database: D1Database, id: string, status: PendingStatus, applied = false): Promise<void> {
  await database
    .prepare(`UPDATE pending_changes SET status = ?2${applied ? ", applied_at = ?3" : ""} WHERE id = ?1`)
    .bind(...(applied ? [id, status, nowIso()] : [id, status]))
    .run();
}

/**
 * The owner approved it. The calls are replayed in the order the turn made them, so a create whose
 * id a later update needs still works, and every one of them writes its own ledger row. The fields
 * are checked against the values that were on the site when this was prepared: if somebody changed
 * them since, applying this would silently overwrite that, so it refuses and says so.
 */
export async function applyPending(
  database: D1Database,
  site: SiteRow,
  id: string,
  author: string,
): Promise<{ writes: string[] }> {
  const change = await readPending(database, id);
  if (!change || change.site_id !== site.id) throw new Error("That change is not on this site");
  if (change.status !== "pending") throw new Error(`That change is ${change.status}, so there is nothing to approve`);

  const connection = site.provider === "wix" ? await wixConnection(database, site.id) : null;
  for (const call of change.calls) {
    if (!call.expect || !connection) continue;
    const current = await wixGet(connection.credential, String(call.args.collection), String(call.args.id)).catch(() => null);
    for (const [field, value] of Object.entries(call.expect)) {
      if (JSON.stringify((current?.data as Record<string, unknown> | undefined)?.[field]) !== JSON.stringify(value)) {
        await setStatus(database, id, "stale");
        throw new Error("The site changed since this was prepared. Ask for the change again and it will be drawn from what is there now.");
      }
    }
  }

  const writes: string[] = [];
  const connector = await connectorFor(database, site, { onWrite: (writeId) => writes.push(writeId) });
  for (const call of change.calls) {
    try {
      await connector.call(call.tool, call.args);
    } catch (error) {
      await setStatus(database, id, "pending");
      throw error;
    }
  }
  await setStatus(database, id, "applied", true);
  return { writes };
}

/** Nothing was sent to the provider, so withdrawing is only a status. */
export async function withdrawPending(database: D1Database, site: SiteRow, id: string): Promise<void> {
  const change = await readPending(database, id);
  if (!change || change.site_id !== site.id) throw new Error("That change is not on this site");
  if (change.status !== "pending") return;
  await setStatus(database, id, "withdrawn");
}

/** Every prepared change for a site, newest first: the start of the saves history. */
export async function readPendingHistory(database: D1Database, siteId: string, limit = 20): Promise<PendingChange[]> {
  const rows = await all<Row>(
    database.prepare("SELECT * FROM pending_changes WHERE site_id = ?1 ORDER BY created_at DESC LIMIT ?2").bind(siteId, limit),
  );
  return rows.map(show);
}
