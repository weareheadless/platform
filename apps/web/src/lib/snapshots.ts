/**
 * Whole-site snapshots. A snapshot is one JSON file: every entry's live data (pages, theme,
 * code…), the menus and the settings. Restoring writes each entry back and publishes it,
 * takes offline what wasn't live then, and resets menus and settings. A snapshot of the
 * current state is taken first, so a restore can itself be restored.
 */
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { siteApi, type SigningJwk } from "@platform/sites";

import type { D1Database } from "./d1";
import { all, first } from "./db";
import { requireSetting } from "./env";
import { siteMcpToken, type SiteRow } from "./sites";

type Bucket = {
  put(key: string, value: string, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  get(key: string): Promise<{ text(): Promise<string> } | null>;
};

export type SnapshotRow = { id: string; object_key: string; reason: string; size: number; author: string; created_at: string };

type SnapshotEntry = { collection: string; id: string; slug: string | null; status: string; data: Record<string, unknown> | null };
type SnapshotFile = {
  version: 1;
  siteId: string;
  takenAt: string;
  entries: SnapshotEntry[];
  menus: { name: string; locale?: string; items: unknown[] }[];
  settings: Record<string, unknown>;
};

/** Collections a snapshot covers: everything the owner's site is made of. */
const COLLECTIONS = ["pages", "theme", "code"];
const MENU_ITEM_KEYS = ["label", "type", "referenceCollection", "referenceId", "customUrl", "target", "titleAttr", "cssClasses", "children"];

async function bucket(): Promise<Bucket> {
  const { env } = await getCloudflareContext({ async: true });
  const found = (env as unknown as { SITE_SNAPSHOTS?: Bucket }).SITE_SNAPSHOTS;
  if (!found) throw new Error("The SITE_SNAPSHOTS binding is missing");
  return found;
}

async function jwk(): Promise<SigningJwk> {
  return JSON.parse(await requireSetting("SITE_SIGNING_JWK")) as SigningJwk;
}

async function mcpCall(site: SiteRow, token: string, name: string, args: Record<string, unknown>): Promise<any> {
  const response = await fetch(`${site.url}/_emdash/api/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: crypto.randomUUID(), method: "tools/call", params: { name, arguments: args } }),
  });
  const raw = await response.text();
  const line = raw.split("\n").find((l) => l.startsWith("data:"));
  const message = JSON.parse(line ? line.slice(5) : raw) as { result?: { content?: { text?: string }[]; isError?: boolean }; error?: { message: string } };
  const text = (message.result?.content ?? []).map((part) => part.text ?? "").join("\n");
  if (message.error || message.result?.isError) throw new Error(`${name}: ${message.error?.message ?? text.slice(0, 200)}`);
  return JSON.parse(text);
}

type Item = {
  id: string;
  slug?: string | null;
  status: string;
  data?: Record<string, unknown>;
  liveData?: Record<string, unknown> | null;
  liveRevisionId?: string | null;
  draftRevisionId?: string | null;
};

/** What is live: EmDash sends liveData only while a draft is pending; otherwise data is the live version. */
function liveOf(item: Item): Record<string, unknown> | null {
  if (item.status !== "published") return null;
  return item.liveData ?? (item.draftRevisionId ? null : (item.data ?? null));
}

async function readLive(site: SiteRow, key: SigningJwk, token: string): Promise<SnapshotFile> {
  const entries: SnapshotEntry[] = [];
  for (const collection of COLLECTIONS) {
    let cursor: string | undefined;
    do {
      const page = await siteApi<{ items: { id: string }[]; nextCursor?: string }>(
        site.id,
        key,
        `/_emdash/api/content/${collection}?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      ).catch(() => ({ items: [] as { id: string }[], nextCursor: undefined }));
      for (const { id } of page.items) {
        const got = await siteApi<{ item: Item }>(site.id, key, `/_emdash/api/content/${collection}/${id}`);
        const item = got.item;
        const data = liveOf(item);
        if (item.status === "published" && !data) throw new Error(`Could not read the live version of ${collection}/${item.slug ?? item.id}`);
        entries.push({ collection, id: item.id, slug: item.slug ?? null, status: item.status, data });
      }
      cursor = page.nextCursor;
    } while (cursor);
  }
  const menuList = (await mcpCall(site, token, "menu_list", {})) as { name: string; locale?: string }[];
  const menus = [];
  for (const menu of menuList) {
    const full = (await mcpCall(site, token, "menu_get", { name: menu.name, ...(menu.locale ? { locale: menu.locale } : {}) })) as { items?: Record<string, unknown>[] };
    menus.push({ name: menu.name, locale: menu.locale, items: (full.items ?? []).map(cleanMenuItem) });
  }
  const settings = (await mcpCall(site, token, "settings_get", {})) as Record<string, unknown>;
  return { version: 1, siteId: site.id, takenAt: new Date().toISOString(), entries, menus, settings };
}

function cleanMenuItem(item: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of MENU_ITEM_KEYS) {
    const value = item[key];
    if (value === null || value === undefined || value === "") continue;
    out[key] = key === "children" && Array.isArray(value) ? value.map((child) => cleanMenuItem(child as Record<string, unknown>)) : value;
  }
  return out;
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Save the live site as a snapshot, unless it is identical to the last one. */
export async function takeSnapshot(database: D1Database, site: SiteRow, reason: string, author: string): Promise<void> {
  const token = await siteMcpToken(database, site.id);
  if (!token) throw new Error("This site has no webmaster token");
  const file = await readLive(site, await jwk(), token);
  const { takenAt: _takenAt, ...comparable } = file;
  const hash = await sha256(JSON.stringify(comparable));
  const last = await first<{ hash: string }>(database.prepare("SELECT hash FROM site_snapshots WHERE site_id = ?1 ORDER BY created_at DESC LIMIT 1").bind(site.id));
  if (last?.hash === hash) return;
  const body = JSON.stringify(file, null, 2);
  const key = `${site.id}/${file.takenAt.replace(/[:.]/g, "-")}.json`;
  await (await bucket()).put(key, body, { httpMetadata: { contentType: "application/json" } });
  await database
    .prepare("INSERT INTO site_snapshots (id, site_id, object_key, reason, hash, size, author, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)")
    .bind(crypto.randomUUID(), site.id, key, reason, hash, body.length, author, file.takenAt)
    .run();
}

export async function readSnapshots(database: D1Database, siteId: string): Promise<SnapshotRow[]> {
  return all<SnapshotRow>(
    database.prepare("SELECT id, object_key, reason, size, author, created_at FROM site_snapshots WHERE site_id = ?1 ORDER BY created_at DESC").bind(siteId),
  );
}

export async function snapshotFile(database: D1Database, siteId: string, snapshotId: string): Promise<{ row: SnapshotRow; body: string } | null> {
  const row = await first<SnapshotRow>(
    database.prepare("SELECT id, object_key, reason, size, author, created_at FROM site_snapshots WHERE id = ?1 AND site_id = ?2").bind(snapshotId, siteId),
  );
  if (!row) return null;
  const object = await (await bucket()).get(row.object_key);
  return object ? { row, body: await object.text() } : null;
}

/** Restores a snapshot. Returns what it could not restore (entries the file has no content for). */
export async function restoreSnapshot(database: D1Database, site: SiteRow, snapshotId: string, author: string): Promise<string[]> {
  const found = await snapshotFile(database, site.id, snapshotId);
  if (!found) throw new Error("That saved version was not found");
  const file = JSON.parse(found.body) as SnapshotFile;
  await takeSnapshot(database, site, `Before restoring the version from ${found.row.created_at.slice(0, 16).replace("T", " ")}`, author);

  const key = await jwk();
  const token = (await siteMcpToken(database, site.id))!;
  const wanted = new Map(file.entries.map((entry) => [`${entry.collection}:${entry.id}`, entry]));
  const now = await readLive(site, key, token);
  const skipped: string[] = [];
  for (const entry of now.entries) {
    const then = wanted.get(`${entry.collection}:${entry.id}`);
    const path = `/_emdash/api/content/${entry.collection}/${entry.id}`;
    if (then?.status === "published") {
      if (!then.data) {
        // An old snapshot without this entry's content: leave it as it is, and say so.
        skipped.push(then.slug ?? then.id);
        continue;
      }
      if (entry.status === "published" && JSON.stringify(then.data) === JSON.stringify(entry.data)) continue;
      const current = await siteApi<{ _rev?: string }>(site.id, key, path);
      await siteApi(site.id, key, path, { method: "PUT", body: JSON.stringify({ data: then.data, _rev: current._rev }) });
      await siteApi(site.id, key, `${path}/publish`, { method: "POST", body: "{}" });
    } else if (entry.status === "published") {
      // Explicitly not live in the saved version, or created after it: take it offline.
      await siteApi(site.id, key, `${path}/unpublish`, { method: "POST", body: "{}" });
    }
  }
  for (const menu of file.menus) {
    await mcpCall(site, token, "menu_set_items", { name: menu.name, ...(menu.locale ? { locale: menu.locale } : {}), items: menu.items });
  }
  const { title, tagline } = file.settings as { title?: string; tagline?: string };
  await mcpCall(site, token, "settings_update", { ...(title !== undefined ? { title } : {}), ...(tagline !== undefined ? { tagline } : {}) });
  return skipped;
}
