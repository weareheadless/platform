/**
 * A site that already exists on Wix Headless, reached through Wix's own APIs.
 *
 * The credential is the project's headless OAuth client (`client_credentials`): a token lives
 * four hours and is minted again on demand, so a background run needs nobody present and there
 * is no refresh token to lose. It belongs to one project, so it is stored per connection, never
 * platform-wide.
 *
 * What this connector can and cannot do is a fact about where the site keeps its content, not a
 * setting: a headless site renders its pages from code, so page text and structure are a build
 * and a release (`wix build` / `wix release`), while everything the site reads from Wix — CMS
 * items, blog posts, media, per-item SEO tags — is a data write that is live as soon as it is
 * written. `WIX_CAPABILITIES` says so once, and the tools and the prompts read it from there.
 */
import type { D1Database } from "../d1";
import { first } from "../db";
import { openSecret } from "../sites";

const API = "https://www.wixapis.com";
const CALL_MS = 20_000;

export type WixCredential = { clientId: string; clientSecret: string; siteRef: string };

export type WixCapabilities = {
  pages: "read";
  pageCopy: "deploy";
  content: ["cms", "blog", "media"];
  itemSeo: true;
  siteText: false;
  codeRead: true;
  pageSeo: false;
  publish: "release";
  verify: "http";
  snapshot: "own-writes";
};

/** The one place the limits are stated; the prompt and the autopilot read this. */
export const WIX_CAPABILITIES: WixCapabilities = {
  pages: "read",
  pageCopy: "deploy",
  content: ["cms", "blog", "media"],
  itemSeo: true,
  siteText: false,
  codeRead: true,
  pageSeo: false,
  publish: "release",
  verify: "http",
  snapshot: "own-writes",
};

// --- The token -----------------------------------------------------------------------------

/**
 * Minted tokens, by API base and client id, kept for the isolate's life and renewed a minute
 * early. The base is part of the key so a test stub's token is never reused against Wix.
 */
const tokens = new Map<string, { token: string; expiresAt: number }>();

export class WixError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
  /** A credential that no longer works, as opposed to a call that failed. */
  get isAuth(): boolean {
    return this.status === 401 || this.status === 403;
  }
}

export type WixAppToken = { token: string; expiresAt: string };

/**
 * Mint one `client_credentials` app token from the sealed headless client and return its expiry.
 * The form-urlencoded token endpoint needs no instance id; the client alone identifies the site.
 */
export async function mintWixAppToken(
  credential: Pick<WixCredential, "clientId" | "clientSecret">,
  baseUrl: string = API,
): Promise<WixAppToken> {
  const base = baseUrl.replace(/\/$/, "");
  const response = await fetch(`${base}/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: credential.clientId,
      client_secret: credential.clientSecret,
    }),
    signal: AbortSignal.timeout(CALL_MS),
  });
  const text = await response.text();
  if (!response.ok) throw new WixError(`Wix refused the credentials (${response.status})`, response.status, text.slice(0, 200));
  const parsed = JSON.parse(text) as { access_token?: string; expires_in?: number };
  if (!parsed.access_token) throw new WixError("Wix returned no token", response.status, text.slice(0, 200));
  const seconds = typeof parsed.expires_in === "number" && Number.isFinite(parsed.expires_in) && parsed.expires_in > 0 ? parsed.expires_in : 14_400;
  return { token: parsed.access_token, expiresAt: new Date(Date.now() + seconds * 1000).toISOString() };
}

async function token(credential: WixCredential, baseUrl: string): Promise<string> {
  const cacheKey = `${baseUrl}|${credential.clientId}`;
  const cached = tokens.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.token;
  const minted = await mintWixAppToken(credential, baseUrl);
  const ttl = Math.max(60, Math.floor((Date.parse(minted.expiresAt) - Date.now()) / 1000) - 60);
  tokens.set(cacheKey, { token: minted.token, expiresAt: Date.now() + ttl * 1000 });
  return minted.token;
}

/**
 * One Wix API call against a named base. Production always uses `wixApi` below; the base is
 * explicit so a client test can point the same credential flow at a local stub.
 */
export async function wixApiAt(
  baseUrl: string,
  credential: WixCredential,
  path: string,
  init: { method?: string; body?: unknown; search?: string; headers?: Record<string, string> } = {},
): Promise<any> {
  const base = baseUrl.replace(/\/$/, "");
  const run = async (): Promise<Response> => {
    const url = new URL(`${base}${path}`);
    if (init.search) url.search = init.search;
    return fetch(url, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers: { authorization: await token(credential, base), "content-type": "application/json", ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(CALL_MS),
    });
  };
  let response = await run();
  if (response.status === 401) {
    tokens.delete(`${base}|${credential.clientId}`);
    response = await run();
  }
  const text = await response.text();
  if (!response.ok) {
    let code: string | undefined;
    try {
      code = (JSON.parse(text) as { details?: { applicationError?: { code?: string } } }).details?.applicationError?.code;
    } catch {
      /* a non-JSON error is still an error */
    }
    throw new WixError(`${path} failed: ${response.status} ${text.slice(0, 240)}`, response.status, code);
  }
  return text ? JSON.parse(text) : {};
}

/** One Wix API call. The token is minted on demand; a 401 drops the cache and retries once. */
export async function wixApi(
  credential: WixCredential,
  path: string,
  init: { method?: string; body?: unknown; search?: string; headers?: Record<string, string> } = {},
): Promise<any> {
  return wixApiAt(API, credential, path, init);
}

// --- Reading the site ----------------------------------------------------------------------

export type WixPage = { url: string; path: string };

/** The site's published URLs: its sitemap index, then the sitemaps it points at. */
export async function wixPages(siteUrl: string): Promise<WixPage[]> {
  const base = new URL(siteUrl);
  const seen = new Set<string>();
  const pages: WixPage[] = [];
  const read = async (url: string): Promise<string[]> => {
    const response = await fetch(url, { signal: AbortSignal.timeout(CALL_MS), headers: { "user-agent": "WeAreHeadless/1.0" } });
    if (!response.ok) return [];
    const xml = await response.text();
    return [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((match) => match[1]!);
  };
  const index = await read(new URL("/sitemap.xml", base).toString());
  const sitemaps = index.filter((url) => url.endsWith(".xml")).slice(0, 6);
  const direct = index.filter((url) => !url.endsWith(".xml"));
  // A headless site may serve its own sitemap as well as Wix's index; both are the site's pages.
  const own = await read(new URL("/sitemaps/site.xml", base).toString()).catch(() => []);
  for (const url of [...direct, ...own]) {
    if (seen.has(url)) continue;
    seen.add(url);
    try {
      const parsed = new URL(url);
      pages.push({ url, path: parsed.pathname });
    } catch {
      /* not a URL, not a page */
    }
  }
  for (const sitemap of sitemaps) {
    for (const url of await read(sitemap).catch(() => [])) {
      if (seen.has(url)) continue;
      seen.add(url);
      try {
        pages.push({ url, path: new URL(url).pathname });
      } catch {
        /* not a URL, not a page */
      }
    }
  }
  return pages;
}

export type RenderedPage = { url: string; status: number; title: string; description: string | null; text: string; jsonLd: number };

/** A rendered page, read the way a crawler sees it. That is also how a change is verified. */
export async function wixReadPage(url: string, cap = 24_000): Promise<RenderedPage> {
  const response = await fetch(url, { signal: AbortSignal.timeout(CALL_MS), headers: { "user-agent": "WeAreHeadless/1.0" } });
  const html = await response.text();
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/\s+/g, " ").trim() ?? "";
  const description = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i)?.[1]?.trim() ?? null;
  const jsonLd = [...html.matchAll(/<script[^>]+application\/ld\+json[^>]*>/gi)].length;
  const body = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
  return { url, status: response.status, title, description, text: body.slice(0, cap), jsonLd };
}

// --- CMS -----------------------------------------------------------------------------------

export type CmsItem = { id: string; data: Record<string, unknown> };

export async function wixCollections(credential: WixCredential): Promise<{ id: string; displayName: string; count: number | null }[]> {
  const listed = await wixApi(credential, "/wix-data/v2/collections", { search: "paging.limit=100" });
  const collections = (listed.collections ?? []) as { id?: string; _id?: string; displayName?: string }[];
  return collections
    .map((collection) => ({
      id: String(collection.id ?? collection._id ?? ""),
      displayName: String(collection.displayName ?? collection.id ?? ""),
      count: null,
    }))
    .filter((collection) => collection.id);
}

export async function wixQuery(credential: WixCredential, collection: string, options: { limit?: number; filter?: Record<string, unknown> } = {}): Promise<CmsItem[]> {
  const items: CmsItem[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 5; page += 1) {
    const query: Record<string, unknown> = { cursorPaging: { limit: Math.min(options.limit ?? 50, 100) } };
    if (cursor) (query.cursorPaging as Record<string, unknown>).cursor = cursor;
    if (options.filter) query.filter = options.filter;
    const payload = await wixApi(credential, "/wix-data/v2/items/query", { body: { dataCollectionId: collection, query } });
    items.push(...((payload.dataItems ?? []) as { id: string; data?: Record<string, unknown> }[]).map((item) => ({ id: item.id, data: item.data ?? {} })));
    cursor = payload.pagingMetadata?.cursors?.next;
    if (!payload.pagingMetadata?.hasNext || items.length >= (options.limit ?? 50)) break;
  }
  return items.slice(0, options.limit ?? 50);
}

export async function wixGet(credential: WixCredential, collection: string, id: string): Promise<CmsItem> {
  const payload = await wixApi(credential, `/wix-data/v2/items/${encodeURIComponent(id)}`, { method: "GET", search: `dataCollectionId=${encodeURIComponent(collection)}` });
  const item = payload.dataItem as { id: string; data?: Record<string, unknown> } | undefined;
  if (!item) throw new WixError(`No item ${id} in ${collection}`, 404);
  return { id: item.id, data: item.data ?? {} };
}

export async function wixCreate(credential: WixCredential, collection: string, data: Record<string, unknown>): Promise<CmsItem> {
  const payload = await wixApi(credential, "/wix-data/v2/items", { body: { dataCollectionId: collection, dataItem: { data } } });
  const item = payload.dataItem as { id: string; data?: Record<string, unknown> } | undefined;
  if (!item) throw new WixError("Wix created nothing", 500);
  return { id: item.id, data: item.data ?? data };
}

/**
 * The PATCH body Wix Data accepts for "change these fields, keep the rest".
 *
 * Wix's item patch is not a data payload: it takes one modification per field, each naming its
 * action and carrying the new value inside that action's options. Sending `dataItem` here (the
 * shape the insert call takes) is refused with "Validation failed", which is how every CMS
 * update failed against the live API until the real body was tried (2026-12-09).
 */
export function fieldModifications(data: Record<string, unknown>): { fieldPath: string; action: "SET_FIELD"; setFieldOptions: { value: unknown } }[] {
  return Object.entries(data).map(([fieldPath, value]) => ({ fieldPath, action: "SET_FIELD" as const, setFieldOptions: { value } }));
}

export async function wixUpdate(credential: WixCredential, collection: string, id: string, data: Record<string, unknown>): Promise<CmsItem> {
  const modifications = fieldModifications(data);
  if (!modifications.length) throw new WixError("Nothing to update: no fields were sent", 400);
  const payload = await wixApi(credential, `/wix-data/v2/items/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: { dataCollectionId: collection, patch: { dataItemId: id, fieldModifications: modifications } },
  });
  const item = payload.dataItem as { id: string; data?: Record<string, unknown> } | undefined;
  return { id: item?.id ?? id, data: item?.data ?? data };
}

export async function wixPublishItem(credential: WixCredential, collection: string, id: string): Promise<void> {
  await wixApi(credential, "/wix-data/v2/items/publish", { body: { dataCollectionId: collection, dataItemId: id } });
}

export async function wixUnpublishItem(credential: WixCredential, collection: string, id: string): Promise<void> {
  await wixApi(credential, "/wix-data/v2/items/unpublish", { body: { dataCollectionId: collection, dataItemId: id } });
}

// --- Blog ----------------------------------------------------------------------------------

export async function wixPosts(credential: WixCredential, options: { limit?: number } = {}): Promise<{ id: string; title: string; slug: string | null; status: string | null; excerpt: string | null }[]> {
  const payload = await wixApi(credential, "/blog/v3/posts/query", {
    body: { query: { cursorPaging: { limit: Math.min(options.limit ?? 50, 100) } }, fieldsets: ["URL", "EXCERPT"] },
  });
  return ((payload.posts ?? []) as any[]).map((post) => ({
    id: String(post.id ?? ""),
    title: String(post.title ?? ""),
    slug: post.slug ? String(post.slug) : null,
    status: post.status ? String(post.status) : null,
    excerpt: post.excerpt ? String(post.excerpt).slice(0, 240) : null,
  }));
}

// --- Media ---------------------------------------------------------------------------------

export async function wixMedia(credential: WixCredential, limit = 24): Promise<{ id: string; filename: string; url: string | null }[]> {
  const payload = await wixApi(credential, "/site-media/v1/files", { search: `paging.limit=${Math.min(limit, 100)}&paging.offset=0` });
  return ((payload.files ?? []) as any[]).map((file) => ({
    id: String(file.id ?? ""),
    filename: String(file.displayName ?? file.filename ?? ""),
    url: file.url ? String(file.url) : null,
  }));
}

// --- Connection ----------------------------------------------------------------------------

export type WixConnection = { credential: WixCredential; status: string; siteRef: string };

/** The stored connection for a site, with its secret opened. Null when there is none. */
export async function wixConnection(database: D1Database, siteId: string): Promise<WixConnection | null> {
  const row = await first<{ credential: string; secret_sealed: string; site_ref: string; status: string }>(
    database.prepare("SELECT credential, secret_sealed, site_ref, status FROM site_connections WHERE site_id = ?1").bind(siteId),
  );
  if (!row || row.status === "revoked") return null;
  let parsed: { clientId?: string; clientSecret?: string };
  try {
    parsed = JSON.parse(await openSecret(row.secret_sealed)) as { clientId?: string; clientSecret?: string };
  } catch (error) {
    console.error("[wix] cannot open the stored secret", siteId, error);
    return null;
  }
  if (!parsed.clientId || !parsed.clientSecret) return null;
  return { credential: { clientId: parsed.clientId, clientSecret: parsed.clientSecret, siteRef: row.site_ref }, status: row.status, siteRef: row.site_ref };
}

/** Record a call that failed on the credential itself, so Settings can say "reconnect". */
export async function markBlocked(database: D1Database, siteId: string, error: unknown): Promise<void> {
  await database
    .prepare("UPDATE site_connections SET status = 'blocked', last_error = ?2, last_error_at = ?3 WHERE site_id = ?1")
    .bind(siteId, String(error).slice(0, 300), new Date().toISOString())
    .run();
}

export async function markVerified(database: D1Database, siteId: string): Promise<void> {
  await database
    .prepare("UPDATE site_connections SET status = 'active', verified_at = ?2, last_error = NULL, last_error_at = NULL WHERE site_id = ?1 AND status != 'revoked'")
    .bind(siteId, new Date().toISOString())
    .run();
}

/**
 * What a connect screen proves before it saves anything: the credential mints a token, the
 * project answers, and the live site is the one the owner typed.
 */
export async function wixReadiness(credential: WixCredential, siteUrl: string): Promise<{
  siteName: string;
  /** The Wix site id the properties answer names, when it names one. */
  siteId?: string;
  collections: { id: string; displayName: string }[];
  posts: number;
  pages: number;
  liveStatus: number;
  liveTitle: string;
}> {
  const [properties, collections, posts, pages, live] = await Promise.all([
    wixApi(credential, "/site-properties/v4/properties", { method: "GET" }).catch(() => ({})),

    wixCollections(credential).catch(() => []),
    wixPosts(credential, { limit: 100 }).catch(() => []),
    wixPages(siteUrl).catch(() => []),
    wixReadPage(siteUrl, 0).catch(() => null),
  ]);
  // The API answers { version, properties: { siteDisplayName, … } }; the name is inside.
  const props = ((properties as { properties?: Record<string, unknown> }).properties ?? properties) as {
    siteDisplayName?: unknown;
    metaSiteId?: unknown;
    siteId?: unknown;
    id?: unknown;
  };
  const rawSiteId = props.metaSiteId ?? props.siteId ?? props.id;
  const siteId = typeof rawSiteId === "string" && rawSiteId.trim() ? rawSiteId.trim() : undefined;
  return {
    siteName: String(props.siteDisplayName ?? ""),
    ...(siteId ? { siteId } : {}),
    collections: collections.map((collection) => ({ id: collection.id, displayName: collection.displayName })),
    posts: posts.length,
    pages: pages.length,
    liveStatus: live?.status ?? 0,
    liveTitle: live?.title ?? "",
  };
}
