/**
 * Reads of a hosted site's live state through its own API: every entry's live data, the menus
 * and the settings. Read only: the platform never writes CMS items (whole-site snapshots and
 * their restore were retired).
 */
import { siteApi, SiteApiError, type SigningJwk } from "@platform/sites";

import { requireSetting } from "./env";
import type { SiteRow } from "./sites";
import { contentApiPath, contentPathSegment } from "./site-publish";

export type LiveEntry = {
  collection: string;
  id: string;
  slug: string | null;
  /* The item's own publication time, stated at the top level by the API. The review's reader
     orders an `entries` read by `data.published_at`, so `readLive` has to carry it beside the
     entry for the review to put it where the front looks. */
  publishedAt: string | null;
  status: string;
  data: Record<string, unknown> | null;
};
export type LiveSite = {
  version: 1;
  siteId: string;
  takenAt: string;
  entries: LiveEntry[];
  menus: { name: string; locale?: string; items: unknown[] }[];
  settings: Record<string, unknown>;
};

/** The collections the owner's site itself is made of: what `readLive` reads by default. */
const COLLECTIONS = ["pages", "theme", "code"];
const MENU_ITEM_KEYS = ["label", "type", "referenceCollection", "referenceId", "customUrl", "target", "titleAttr", "cssClasses", "children"];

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
 * collection and id, the parent each hangs from). The live content route wants the shape the
 * front draws, which is not the same (`lib/live-content.ts` resolves it). The read is here, once.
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
 *  `collections` is the set read: the site's own structure by default, while a review of a
 *  document also wants the collections its pages list, so the caller names them and this stays
 *  the one reader. */
export async function readLive(
  site: SiteRow,
  key: SigningJwk,
  token: string,
  collections: readonly string[] = COLLECTIONS,
): Promise<LiveSite> {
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
      listed.flat().map(async ({ collection, id }): Promise<LiveEntry> => {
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
