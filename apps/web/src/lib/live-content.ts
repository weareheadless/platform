/**
 * A site's published content, in the `content-v1` shape the front reads.
 *
 * The workspace's dev server and a held review's production build have no engine and no
 * database, so the platform content route (`./site-content.ts`) answers their `content-v1` calls
 * from this body. It is read live on every call: published entries only, never a draft, and
 * nothing is stored.
 *
 * The body is deterministic: entries keep the API's own collection order, collections and menus
 * are keyed by name, menu items keep their own order, with no timestamps and no request ids.
 */
import { siteApi, type SigningJwk } from "@platform/sites";

import type { D1Database } from "./d1";
import { readLive, readMenus, signingJwk, type SnapshotFile } from "./snapshots";
import { siteMcpToken, type SiteRow } from "./sites";

/** One menu as the front reads it: named, and its items in the order it stores them. */
export type LiveMenuItem = {
  id: string;
  label: string;
  url: string;
  target?: string;
  titleAttr?: string;
  cssClasses?: string;
  children?: LiveMenuItem[];
};
export type LiveMenuBody = { name: string; label?: string; items: LiveMenuItem[] };

/** The front's content, keyed the way it asks for it: a collection, then an entry's id. */
export type LiveContentBody = {
  settings: Record<string, unknown>;
  menus: Record<string, LiveMenuBody>;
  entries: Record<string, { id: string; data: Record<string, unknown> }[]>;
};

type BodyEntry = {
  collection: string;
  id: string;
  slug?: string | null;
  publishedAt?: string | null;
  data: Record<string, unknown>;
};

type BodyMenu = { name: string; label?: string; locale?: string; items: Record<string, unknown>[] };

/** Every collection the public front can read. */
const LIVE_COLLECTIONS = ["pages", "products", "posts", "faqs", "testimonials", "theme", "code"];

const textOf = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

/** The published entries of a live read; a draft carries no live data and is left out. */
function publishedEntries(live: SnapshotFile): BodyEntry[] {
  const entries: BodyEntry[] = [];
  for (const entry of live.entries) {
    if (entry.status !== "published" || !entry.data) continue;
    entries.push({ collection: entry.collection, id: entry.id, slug: entry.slug, publishedAt: entry.publishedAt, data: entry.data });
  }
  return entries;
}

/**
 * One entry's `data`, carrying the two fields the front resolves by: a detail route finds an entry
 * by `data.slug`, and a list orders by `data.published_at`. EmDash states both at the top level.
 */
function entryData(entry: BodyEntry): Record<string, unknown> {
  const data: Record<string, unknown> = { ...entry.data };
  const slug = textOf(entry.slug) ?? textOf(data.slug);
  if (slug) data.slug = slug;
  const publishedAt = textOf(entry.publishedAt) ?? textOf(data.published_at);
  if (publishedAt) data.published_at = publishedAt;
  return data;
}

/**
 * A menu item's link, from a custom URL or a reference resolved through the collection's own
 * `url_pattern`. A target that is not published, a collection without a pattern, or a token this
 * cannot fill gives no link rather than a guessed route.
 */
function linkOf(
  item: Record<string, unknown>,
  slugs: ReadonlyMap<string, string>,
  patterns: ReadonlyMap<string, string>,
): string | null {
  if (item.type === "custom") return textOf(item.customUrl);
  const collection = textOf(item.referenceCollection);
  const id = textOf(item.referenceId);
  if (!collection || !id) return null;
  const slug = slugs.get(`${collection}:${id}`);
  const pattern = patterns.get(collection);
  if (!slug || !pattern) return null;
  const url = pattern.replaceAll("{slug}", encodeURIComponent(slug)).replaceAll("{id}", encodeURIComponent(id));
  return url.includes("{") ? null : url;
}

/** One menu: its items as a tree, in stored order, with each item's link resolved. */
function menuOf(menu: BodyMenu, slugs: ReadonlyMap<string, string>, patterns: ReadonlyMap<string, string>): LiveMenuBody {
  const children = new Map<string | null, Record<string, unknown>[]>();
  for (const item of menu.items) {
    const parent = textOf(item.parentId);
    children.set(parent, [...(children.get(parent) ?? []), item]);
  }
  const build = (parent: string | null): LiveMenuItem[] =>
    (children.get(parent) ?? []).flatMap((item) => {
      const id = textOf(item.id);
      const url = linkOf(item, slugs, patterns);
      if (!id || !url) return [];
      const kids = build(id);
      return [
        {
          id,
          label: textOf(item.label) ?? "",
          url,
          ...(textOf(item.target) ? { target: textOf(item.target)! } : {}),
          ...(textOf(item.titleAttr) ? { titleAttr: textOf(item.titleAttr)! } : {}),
          ...(textOf(item.cssClasses) ? { cssClasses: textOf(item.cssClasses)! } : {}),
          ...(kids.length ? { children: kids } : {}),
        },
      ];
    });
  const items = build(null);
  const label = textOf(menu.label);
  return { name: menu.name, ...(label ? { label } : {}), items };
}

/**
 * The body. Each collection keeps the API's listing order (`published_at` desc), which is the
 * order the list page draws; an entry's `id` is its slug, which is what the front links by.
 * Two locales of one menu share one slot, so the later locale in a fixed order wins.
 */
function buildBody(settings: Record<string, unknown>, menus: readonly BodyMenu[], entries: readonly BodyEntry[], patterns: ReadonlyMap<string, string>): LiveContentBody {
  const slugs = new Map<string, string>();
  for (const entry of entries) {
    const slug = entry.slug ?? textOf(entry.data.slug);
    if (slug) slugs.set(`${entry.collection}:${entry.id}`, slug);
  }
  const byCollection = new Map<string, { id: string; data: Record<string, unknown> }[]>();
  for (const entry of entries) {
    const list = byCollection.get(entry.collection) ?? [];
    const slug = textOf(entry.slug) ?? textOf(entry.data.slug);
    list.push({ id: slug ?? entry.id, data: entryData(entry) });
    byCollection.set(entry.collection, list);
  }
  const entriesBody: LiveContentBody["entries"] = {};
  for (const collection of [...byCollection.keys()].sort()) entriesBody[collection] = byCollection.get(collection) ?? [];
  const menusBody: LiveContentBody["menus"] = {};
  const ordered = [...menus].sort((a, b) => a.name.localeCompare(b.name) || (a.locale ?? "").localeCompare(b.locale ?? ""));
  for (const menu of ordered) menusBody[menu.name] = menuOf(menu, slugs, patterns);
  return { settings, menus: menusBody, entries: entriesBody };
}

/** The collection URL patterns the site stores, which turn a reference into its own route. */
async function patternsOf(siteId: string, key: SigningJwk): Promise<Map<string, string>> {
  const listed = await siteApi<{ items?: { slug?: string; urlPattern?: string | null }[] }>(siteId, key, "/_emdash/api/schema/collections");
  const patterns = new Map<string, string>();
  for (const collection of listed.items ?? []) {
    if (collection.slug && collection.urlPattern) patterns.set(collection.slug, collection.urlPattern);
  }
  return patterns;
}

/**
 * The site's published content, read live through the existing authenticated reads.
 *
 * A connected site (a repository this platform builds, with a CMS it does not host) has no EmDash
 * API to read, so it gets a valid empty body beside its own title.
 */
export async function readLiveContent(
  database: D1Database,
  site: SiteRow,
  options: { menusLocale?: string } = {},
): Promise<LiveContentBody> {
  if (!site.code_repo) throw new Error("This site has no repository, so there is no front to read content for.");
  if (site.provider !== "emdash") return { settings: { title: site.name ?? "" }, menus: {}, entries: {} };
  const token = await siteMcpToken(database, site.id);
  if (!token) throw new Error("This site has no webmaster token, so its content cannot be read.");
  const key = await signingJwk();
  const [live, menus, patterns] = await Promise.all([
    readLive(site, key, token, LIVE_COLLECTIONS),
    readMenus(site, token, options.menusLocale),
    patternsOf(site.id, key),
  ]);
  return buildBody(live.settings, menus, publishedEntries(live), patterns);
}
