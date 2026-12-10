/**
 * Publish, undo and discard on a hosted site: one call to the site's own EmDash each, plus
 * our record of it. We never hold the content; the site keeps every revision.
 */
import { siteApi, type SigningJwk } from "@platform/sites";

import type { D1Database } from "./d1";
import { all, first } from "./db";
import { requireSetting } from "./env";
import type { SiteRow } from "./sites";

export type PublishEvent = {
  id: string;
  collection: string;
  entry_id: string;
  title: string;
  action: "publish" | "undo" | "discard";
  live_before: string | null;
  reverses: string | null;
  author: string;
  created_at: string;
};

type Entry = { id: string; status: string; liveRevisionId: string | null; draftRevisionId: string | null };

async function jwk(): Promise<SigningJwk> {
  return JSON.parse(await requireSetting("SITE_SIGNING_JWK")) as SigningJwk;
}

const path = (collection: string, id: string, rest = "") => `/_emdash/api/content/${encodeURIComponent(collection)}/${encodeURIComponent(id)}${rest}`;

async function readEntry(site: SiteRow, key: SigningJwk, collection: string, id: string): Promise<Entry> {
  const got = await siteApi<{ item?: Entry }>(site.id, key, path(collection, id));
  return got.item ?? (got as unknown as Entry);
}

/** An entry as the CMS holds it: the words the site serves now, and the draft waiting behind them. */
export type EntryView = {
  /** What the live site shows (null when this item has never been published). */
  live: Record<string, unknown> | null;
  /** The version a publish would put live. */
  draft: Record<string, unknown> | null;
  liveRevision: string | null;
  draftRevision: string | null;
  title: string | null;
};

export async function readEntryView(site: SiteRow, collection: string, id: string): Promise<EntryView> {
  const key = await jwk();
  const got = await siteApi<{ item?: Entry & { data?: Record<string, unknown> | null; liveData?: Record<string, unknown> | null; title?: string | null } }>(
    site.id,
    key,
    path(collection, id),
  );
  const item = (got.item ?? got) as Entry & { data?: Record<string, unknown> | null; liveData?: Record<string, unknown> | null; title?: string | null };
  /* EmDash sends liveData only while a draft is pending; otherwise data is the live version and
     there is nothing waiting to publish. */
  const draft = item.data ?? null;
  const live = item.status === "published" ? (item.liveData ?? (item.draftRevisionId ? null : draft)) : null;
  const name = (draft?.title ?? item.title) as unknown;
  return {
    live,
    draft,
    liveRevision: item.liveRevisionId ?? null,
    draftRevision: item.draftRevisionId ?? null,
    title: typeof name === "string" ? name : null,
  };
}

async function record(database: D1Database, site: SiteRow, event: Omit<PublishEvent, "id" | "created_at"> & { live_after: string | null }) {
  const id = crypto.randomUUID();
  await database
    .prepare(
      "INSERT INTO site_publishes (id, site_id, collection, entry_id, title, action, live_before, live_after, reverses, author, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
    )
    .bind(id, site.id, event.collection, event.entry_id, event.title, event.action, event.live_before, event.live_after, event.reverses, event.author, new Date().toISOString())
    .run();
  return id;
}

export async function publishEntry(database: D1Database, site: SiteRow, collection: string, entryId: string, title: string, author: string) {
  const key = await jwk();
  const before = await readEntry(site, key, collection, entryId);
  const liveBefore = before.status === "published" ? before.liveRevisionId : null;
  await siteApi(site.id, key, path(collection, entryId, "/publish"), { method: "POST", body: "{}" });
  const after = await readEntry(site, key, collection, entryId);
  await record(database, site, { collection, entry_id: entryId, title, action: "publish", live_before: liveBefore, live_after: after.liveRevisionId, reverses: null, author });
}

/** Put back what was live before a publish, or take a page that was never live offline. */
export async function undoPublish(database: D1Database, site: SiteRow, publishId: string, author: string) {
  const event = await first<PublishEvent>(database.prepare("SELECT * FROM site_publishes WHERE id = ?1 AND site_id = ?2 AND action = 'publish'").bind(publishId, site.id));
  if (!event) throw new Error("That change was not found");
  const key = await jwk();
  if (event.live_before) {
    await siteApi(site.id, key, `/_emdash/api/revisions/${encodeURIComponent(event.live_before)}/restore`, { method: "POST", body: "{}" });
    await siteApi(site.id, key, path(event.collection, event.entry_id, "/publish"), { method: "POST", body: "{}" });
  } else {
    await siteApi(site.id, key, path(event.collection, event.entry_id, "/unpublish"), { method: "POST", body: "{}" });
  }
  const after = await readEntry(site, key, event.collection, event.entry_id);
  await record(database, site, {
    collection: event.collection,
    entry_id: event.entry_id,
    title: event.title,
    action: "undo",
    live_before: null,
    live_after: after.status === "published" ? after.liveRevisionId : null,
    reverses: event.id,
    author,
  });
}

export async function discardDraft(database: D1Database, site: SiteRow, collection: string, entryId: string, title: string, author: string) {
  const key = await jwk();
  await siteApi(site.id, key, path(collection, entryId, "/discard-draft"), { method: "POST", body: "{}" });
  await record(database, site, { collection, entry_id: entryId, title, action: "discard", live_before: null, live_after: null, reverses: null, author });
}

export async function readPublishes(database: D1Database, siteId: string): Promise<PublishEvent[]> {
  return all<PublishEvent>(
    database
      .prepare("SELECT id, collection, entry_id, title, action, live_before, reverses, author, created_at FROM site_publishes WHERE site_id = ?1 ORDER BY created_at DESC LIMIT 200")
      .bind(siteId),
  );
}
