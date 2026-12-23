/**
 * Whole-site snapshots. A snapshot is one JSON file: every entry's live data (pages, theme,
 * code…), the menus and the settings. Restoring writes each entry back and publishes it,
 * takes offline what wasn't live then, and resets menus and settings. A snapshot of the
 * current state is taken first, so a restore can itself be restored.
 */
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { siteApi, SiteApiError, type SigningJwk } from "@platform/sites";

import type { D1Database } from "./d1";
import { all, first } from "./db";
import { requireSetting } from "./env";
import { siteMcpToken, type SiteRow } from "./sites";
import { PublishVerificationError, contentApiPath, contentPathSegment } from "./site-publish";

type Bucket = {
  put(key: string, value: string, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  get(key: string): Promise<{ text(): Promise<string> } | null>;
  delete(key: string): Promise<unknown>;
};

export type SnapshotRow = { id: string; object_key: string; reason: string; size: number; author: string; created_at: string };

export type SnapshotEntry = {
  collection: string;
  id: string;
  slug: string | null;
  /* The item's own publication time, stated at the top level by the API. The review's reader
     orders an `entries` read by `data.published_at`, so `readLive` has to carry it beside the
     entry for the review to put it where the front looks. A restore snapshot ignores it. */
  publishedAt: string | null;
  status: string;
  data: Record<string, unknown> | null;
};
export type SnapshotFile = {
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

/** The key the site API reads are signed with, for the readers that reuse `readLive`. */
export async function signingJwk(): Promise<SigningJwk> {
  return jwk();
}

export async function mcpCall(site: SiteRow, token: string, name: string, args: Record<string, unknown>): Promise<any> {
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
  published_at?: string | null;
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

/**
 * The site's menus, as its own menu tools state them: the name and label of each menu and its
 * items exactly as the site stores them (a custom item's `customUrl`, a reference item's
 * collection and id, the parent each hangs from).
 *
 * A restore snapshot wants that stored shape back; the live content route wants the shape the front
 * draws, and the two are not the same (`lib/live-content.ts` resolves it). The read itself is here,
 * once.
 */
export type LiveMenu = { name: string; label?: string; locale?: string; items: Record<string, unknown>[] };

export async function readMenus(site: SiteRow, token: string, locale?: string): Promise<LiveMenu[]> {
  const wanted = typeof locale === "string" && locale.trim() ? locale.trim() : undefined;
  const menuList = (await mcpCall(site, token, "menu_list", wanted ? { locale: wanted } : {})) as {
    name: string;
    label?: string;
    locale?: string;
  }[];
  return Promise.all(
    menuList.map(async (menu) => {
      const full = (await mcpCall(site, token, "menu_get", {
        name: menu.name,
        ...(wanted ? { locale: wanted } : menu.locale ? { locale: menu.locale } : {}),
      })) as { items?: Record<string, unknown>[] };
      return { name: menu.name, label: menu.label, locale: menu.locale, items: full.items ?? [] };
    }),
  );
}

/**
 * One page of a collection's entries.
 *
 * A collection this site does not have answers 404 (EmDash's own `COLLECTION_NOT_FOUND`), and that
 * is the only answer treated as "absent": the review simply has nothing to list there, and an
 * empty collection stays empty. Every other refusal or transport failure is propagated — turning a
 * 500, a 403 or a dropped connection into `items: []` would freeze a review with the site's content
 * missing and present it as published content.
 */
async function listCollection(
  site: SiteRow,
  key: SigningJwk,
  collection: string,
  cursor: string | undefined,
): Promise<{ items: { id: string }[]; nextCursor?: string }> {
  try {
    return await siteApi<{ items: { id: string }[]; nextCursor?: string }>(
      site.id,
      key,
      `/_emdash/api/content/${contentPathSegment(collection, "collection")}?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
    );
  } catch (error) {
    if (error instanceof SiteApiError && error.status === 404) return { items: [], nextCursor: undefined };
    throw error;
  }
}

/** Read the whole live site. Every read is independent, so they all run at once.
 *
 *  `collections` is the set read; a restore snapshot wants the site's own structure, while a
 *  review of a document also wants the collections its pages list, so the caller names them and
 *  this stays the one reader. */
export async function readLive(
  site: SiteRow,
  key: SigningJwk,
  token: string,
  collections: readonly string[] = COLLECTIONS,
): Promise<SnapshotFile> {
  const listed = await Promise.all(
    collections.map(async (collection) => {
      const ids: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await listCollection(site, key, collection, cursor);
        ids.push(...page.items.map((item) => item.id));
        cursor = page.nextCursor;
      } while (cursor);
      return ids.map((id) => ({ collection, id }));
    }),
  );
  const [entries, menus, settings] = await Promise.all([
    Promise.all(
      listed.flat().map(async ({ collection, id }): Promise<SnapshotEntry> => {
        const { item } = await siteApi<{ item: Item }>(site.id, key, contentApiPath(collection, id));
        const data = liveOf(item);
        if (item.status === "published" && !data) throw new Error(`Could not read the live version of ${collection}/${item.slug ?? item.id}`);
        return {
          collection,
          id: item.id,
          slug: item.slug ?? null,
          publishedAt: typeof item.published_at === "string" ? item.published_at : null,
          status: item.status,
          data,
        };
      }),
    ),
    (async () =>
      (await readMenus(site, token)).map((menu) => ({
        name: menu.name,
        locale: menu.locale,
        items: menu.items.map(cleanMenuItem),
      })))(),
    mcpCall(site, token, "settings_get", {}) as Promise<Record<string, unknown>>,
  ]);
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

/**
 * Save the live site as a snapshot, unless it is identical to the last one. Returns what it
 * read, so a restore doesn't read the site a second time.
 */
export async function takeSnapshot(database: D1Database, site: SiteRow, reason: string, author: string): Promise<SnapshotFile & { snapshotId: string | null }> {
  const token = await siteMcpToken(database, site.id);
  if (!token) throw new Error("This site has no webmaster token");
  const file = await readLive(site, await jwk(), token);
  const { takenAt: _takenAt, ...comparable } = file;
  const hash = await sha256(JSON.stringify(comparable));
  const last = await first<{ id: string; hash: string }>(database.prepare("SELECT id, hash FROM site_snapshots WHERE site_id = ?1 ORDER BY created_at DESC LIMIT 1").bind(site.id));
  if (last?.hash === hash) return { ...file, snapshotId: last.id };
  const body = JSON.stringify(file, null, 2);
  const snapshotId = crypto.randomUUID();
  const key = `${site.id}/${file.takenAt.replace(/[:.]/g, "-")}.json`;
  await (await bucket()).put(key, body, { httpMetadata: { contentType: "application/json" } });
  await database
    .prepare("INSERT INTO site_snapshots (id, site_id, object_key, reason, hash, size, author, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)")
    .bind(snapshotId, site.id, key, reason, hash, body.length, author, file.takenAt)
    .run();
  return { ...file, snapshotId };
}

export async function readSnapshots(database: D1Database, siteId: string): Promise<SnapshotRow[]> {
  return all<SnapshotRow>(
    database.prepare("SELECT id, object_key, reason, size, author, created_at FROM site_snapshots WHERE site_id = ?1 ORDER BY created_at DESC").bind(siteId),
  );
}

/**
 * Delete a site's snapshot files from the bucket, before its rows go. Best effort: the caller is
 * deleting the site, so a bucket that cannot be reached or an object that will not delete is
 * logged and left, never fatal. Reads the keys first, so it must run before the rows are removed.
 */
export async function deleteSnapshotObjects(database: D1Database, siteId: string): Promise<void> {
  const rows = await all<{ object_key: string }>(database.prepare("SELECT object_key FROM site_snapshots WHERE site_id = ?1").bind(siteId));
  if (!rows.length) return;
  try {
    const store = await bucket();
    await Promise.all(
      rows.map((row) => store.delete(row.object_key).catch((error) => console.error("[snapshots] delete object", row.object_key, error))),
    );
  } catch (error) {
    console.error("[snapshots] could not reach the snapshots bucket to delete a site's files", siteId, error);
  }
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
  // The snapshot of the current state is also what the restore compares against.
  const now = await takeSnapshot(database, site, `Before restoring the version from ${found.row.created_at.slice(0, 16).replace("T", " ")}`, author);

  const key = await jwk();
  const token = (await siteMcpToken(database, site.id))!;
  const wanted = new Map(file.entries.map((entry) => [`${entry.collection}:${entry.id}`, entry]));
  const skipped: string[] = [];
  // Entries, menus and settings are independent: each that differs is written, all at once.
  const entryWrites = now.entries.map(async (entry) => {
    const then = wanted.get(`${entry.collection}:${entry.id}`);
    const path = contentApiPath(entry.collection, entry.id);
    if (then?.status === "published") {
      if (!then.data) {
        // An old snapshot without this entry's content: leave it as it is, and say so.
        skipped.push(then.slug ?? entry.id);
        return;
      }
      if (entry.status === "published" && JSON.stringify(then.data) === JSON.stringify(entry.data)) return;
      const current = await siteApi<{ _rev?: string }>(site.id, key, path);
      if (typeof current?._rev !== "string" || current._rev.trim().length === 0) {
        throw new Error("The site did not return a revision token for this entry, so it was not restored.");
      }
      const updated = await siteApi<{ item?: Item; _rev?: string }>(site.id, key, path, {
        method: "PUT",
        body: JSON.stringify({ data: then.data, _rev: current._rev }),
      });
      if (typeof updated?._rev !== "string" || updated._rev.trim().length === 0) {
        throw new Error("The site did not return a revision token after saving this entry, so it was not published.");
      }
      const published = await siteApi<{ item?: Item; _rev?: string }>(site.id, key, `${path}/publish`, {
        method: "POST",
        body: JSON.stringify({ _rev: updated._rev }),
      });
      const expectedDraft = updated.item?.draftRevisionId ?? null;
      if (expectedDraft && published?.item && published.item.liveRevisionId !== expectedDraft) {
        throw new PublishVerificationError(
          `The restored entry was not published at the restored draft revision (live is ${published.item.liveRevisionId ?? "missing"}).`,
        );
      }
    } else if (entry.status === "published") {
      // Explicitly not live in the saved version, or created after it: take it offline.
      const current = await siteApi<{ _rev?: string }>(site.id, key, path);
      if (typeof current?._rev !== "string" || current._rev.trim().length === 0) {
        throw new Error("The site did not return a revision token for this entry, so it was not taken offline.");
      }
      await siteApi(site.id, key, `${path}/unpublish`, { method: "POST", body: JSON.stringify({ _rev: current._rev }) });
    }
  });
  const nowMenus = new Map(now.menus.map((menu) => [`${menu.name}:${menu.locale ?? ""}`, JSON.stringify(menu.items)]));
  const menuWrites = file.menus
    .filter((menu) => nowMenus.get(`${menu.name}:${menu.locale ?? ""}`) !== JSON.stringify(menu.items))
    .map((menu) => mcpCall(site, token, "menu_set_items", { name: menu.name, ...(menu.locale ? { locale: menu.locale } : {}), items: menu.items }));
  const { title, tagline } = file.settings as { title?: string; tagline?: string };
  const current = now.settings as { title?: string; tagline?: string };
  const settingsWrite =
    (title !== undefined && title !== current.title) || (tagline !== undefined && tagline !== current.tagline)
      ? mcpCall(site, token, "settings_update", { ...(title !== undefined ? { title } : {}), ...(tagline !== undefined ? { tagline } : {}) })
      : Promise.resolve();
  await Promise.all([...entryWrites, ...menuWrites, settingsWrite]);
  return skipped;
}
