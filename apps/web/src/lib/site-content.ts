/**
 * Answer the front's development content contract for one platform site.
 *
 * The tenant container's dev server — and a held review's production build — renders the site's
 * own front source against the site's own EmDash content. The container holds no CMS token, so the
 * dashboard reads the live published content with the site's stored webmaster token and answers
 * `content-v1` or `content-v2` calls from it. Nothing is written, and no copy of content is frozen:
 * every call reads the live CMS, so an edit there shows on the next reload.
 *
 * `content-v1` is answered from the live published content body (`buildReviewContent`), the same
 * reader and body assembly a review once froze. `content-v2` answers `site`, `entries`, `entry`
 * and `translations` directly from the site's EmDash REST/MCP reads with the v2 contract's locale,
 * indexed-filter, ordering, cursor and withdrawn semantics (see docs/CONTENT-V2.md).
 */
import {
  siteApi,
  SiteApiError,
  type SigningJwk,
} from "@platform/sites";

import type { D1Database } from "./d1";
import { buildReviewContent, type ReviewContentBody } from "./review-content";
import { contentApiPath } from "./site-publish";
import { mcpCall, signingJwk } from "./snapshots";
import { siteMcpToken, type SiteRow } from "./sites";

export class SiteContentError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = "SiteContentError";
  }
}

const fail = (status: number, code: string): never => {
  throw new SiteContentError(status, code);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const text = (value: unknown, max = 200): string =>
  typeof value === "string" && value.trim() && value.length <= max ? value.trim() : "";

export type ContentContract = "content-v1" | "content-v2";

export type SiteContentCall = { contract: ContentContract; fn: string; args: Record<string, unknown> };

/** Validate the wire call: the contract, the functions it allows, and bounded arguments. */
export function readSiteContentCall(raw: unknown): SiteContentCall {
  if (!isRecord(raw)) return fail(400, "invalid_request");
  const contractRaw = raw.contract === undefined || raw.contract === null || raw.contract === "" ? "content-v1" : raw.contract;
  if (contractRaw !== "content-v1" && contractRaw !== "content-v2") return fail(400, "unsupported_contract");
  const contract: ContentContract = contractRaw;
  const fn = text(raw.fn, 40);
  if (!fn) return fail(400, "invalid_call");
  if (raw.args !== undefined && !isRecord(raw.args)) return fail(400, "invalid_args");
  const args = isRecord(raw.args) ? raw.args : {};
  if (contract === "content-v2") {
    if (!["site", "entries", "entry", "translations"].includes(fn)) return fail(400, "unknown_function");
    if (fn === "site") {
      const menus = args.menus;
      if (menus !== undefined && menus !== "all") {
        if (!Array.isArray(menus) || menus.length > 100 || menus.some((name) => !text(name, 200))) {
          return fail(400, "invalid_args");
        }
      }
    }
    return { contract, fn, args };
  }
  if (fn === "site") {
    const menus = args.menus;
    if (menus !== undefined && menus !== "all") {
      if (!Array.isArray(menus) || menus.length > 100 || menus.some((name) => !text(name, 200))) {
        return fail(400, "invalid_args");
      }
    }
  } else if (fn === "entry") {
    if (!text(args.collection, 120) || !text(args.slug, 500)) return fail(400, "invalid_args");
  } else if (fn === "entries") {
    if (!text(args.collection, 120)) return fail(400, "invalid_args");
    if (args.limit !== undefined && (typeof args.limit !== "number" || !Number.isInteger(args.limit) || args.limit < 1 || args.limit > 500)) {
      return fail(400, "invalid_args");
    }
    if (args.order !== undefined && args.order !== "asc" && args.order !== "desc") return fail(400, "invalid_args");
    if (args.orderBy !== undefined) {
      if (!isRecord(args.orderBy) || (args.orderBy.published_at !== undefined && args.orderBy.published_at !== "asc" && args.orderBy.published_at !== "desc")) {
        return fail(400, "invalid_args");
      }
    }
  } else {
    return fail(400, "unknown_function");
  }
  return { contract, fn, args };
}

/** Answer one content-v1 call from the site's published content body. */
export function contentAnswer(body: ReviewContentBody, call: SiteContentCall): Record<string, unknown> {
  const args = call.args ?? {};
  if (call.fn === "site") {
    const wanted = args.menus ?? [];
    const names = wanted === "all" ? Object.keys(body.menus) : (wanted as string[]);
    return {
      settings: body.settings,
      menus: Object.fromEntries(names.map((name) => [name, body.menus[name] ?? null])),
    };
  }
  if (call.fn === "entry") {
    const collection = String(args.collection);
    const slug = String(args.slug);
    const entries = body.entries[collection] ?? [];
    const found = entries.find((entry) => entry?.data?.slug === slug) ?? null;
    return { entry: found ? { id: found.id, data: found.data } : null };
  }
  const collection = String(args.collection);
  const list = [...(body.entries[collection] ?? [])];
  const orderBy = isRecord(args.orderBy) ? args.orderBy.published_at : undefined;
  const order = args.order ?? orderBy ?? "desc";
  list.sort(
    (a, b) =>
      String(a?.data?.published_at ?? "").localeCompare(String(b?.data?.published_at ?? "")) *
      (order === "asc" ? 1 : -1),
  );
  const limit = typeof args.limit === "number" ? args.limit : list.length;
  return { entries: list.slice(0, limit).map((entry) => ({ id: entry.id, data: entry.data })) };
}

// --- content-v2: live EmDash reads with the v2 contract's exact semantics -----------------------

const LOCALE_RE = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i;
const IDENT_RE = /^[a-z][a-z0-9_]*$/;
const MAX_LIMIT = 100;
const MAX_OFFSET_SCAN = 10_000;
const SYSTEM_ORDER: Record<string, string> = {
  published_at: "publishedAt",
  publishedAt: "publishedAt",
  created_at: "createdAt",
  createdAt: "createdAt",
  updated_at: "updatedAt",
  updatedAt: "updatedAt",
  slug: "slug",
  locale: "locale",
};

type JsonObject = Record<string, unknown>;
type SiteLocales = { locales: string[]; defaultLocale: string };
type SchemaInfo = { indexed: Set<string>; hasWithdrawn: boolean };

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value === undefined ? {} : value)) as T;

function normalizeLocale(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const code = value.trim().toLowerCase();
  return LOCALE_RE.test(code) ? code : null;
}

function parseLocaleList(value: unknown): string[] {
  let raw = value;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try {
      raw = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const entry of raw) {
    const candidate =
      typeof entry === "string" ? entry : isRecord(entry) ? (entry.locale !== undefined ? entry.locale : entry.code) : undefined;
    const code = normalizeLocale(candidate);
    if (code && !out.includes(code)) out.push(code);
  }
  return out;
}

/** Parse the published `site_settings` row's locale fields exactly like site-locales.ts. */
function parseSiteLocales(data: Record<string, unknown> | null): SiteLocales {
  const rawLocales = parseLocaleList(data?.locales);
  const explicit = normalizeLocale(data?.default_locale ?? data?.defaultLocale);
  let locales = rawLocales;
  if (locales.length === 0) locales = explicit ? [explicit] : ["en"];
  let defaultLocale = explicit;
  if (!defaultLocale || !locales.includes(defaultLocale)) {
    if (!defaultLocale) defaultLocale = locales.includes("en") ? "en" : locales[0]!;
    else if (!locales.includes(defaultLocale)) locales = [defaultLocale, ...locales];
  }
  if (!locales.includes(defaultLocale)) locales = [defaultLocale, ...locales];
  return { locales, defaultLocale };
}

function resolveLocale(requested: unknown, site: SiteLocales): string {
  if (requested === undefined || requested === null || requested === "") return site.defaultLocale;
  const code = normalizeLocale(requested);
  if (!code) fail(400, `invalid locale: ${JSON.stringify(requested)}`);
  return code!;
}

function collectionOf(args: Record<string, unknown>): string {
  const collection = args.collection;
  if (typeof collection !== "string" || !IDENT_RE.test(collection)) fail(400, "collection is required");
  return collection as string;
}

function slugOf(args: Record<string, unknown>): string {
  const slug = args.slug;
  if (typeof slug !== "string" || slug.trim() === "" || slug.length > 512) fail(400, "slug is required");
  return slug as string;
}

function idOf(args: Record<string, unknown>): string {
  const id = args.id;
  if (typeof id !== "string" || id.trim() === "") fail(400, "id is required");
  return id as string;
}

function limitOf(args: Record<string, unknown>): number {
  if (args.limit === undefined) return 50;
  const limit = args.limit;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    fail(400, `limit must be an integer from 1 to ${MAX_LIMIT}`);
  }
  return limit as number;
}

function listPage(raw: unknown): { items: JsonObject[]; nextCursor: string | null } {
  if (!isRecord(raw)) throw new Error("the site content API returned a non-object");
  const items = Array.isArray(raw.items) ? raw.items.filter(isRecord) : [];
  const nextCursor = typeof raw.nextCursor === "string" && raw.nextCursor ? raw.nextCursor : null;
  return { items, nextCursor };
}

function publishedData(item: JsonObject): JsonObject | null {
  if (item.status !== undefined && item.status !== "published") return null;
  if (isRecord(item.liveData)) return item.liveData;
  if (isRecord(item.data)) return item.data;
  return null;
}

function translationGroupOf(item: JsonObject): string {
  return (
    text(item.translationGroup, 200) ||
    text(item.translation_group, 200) ||
    text(item.id, 200)
  );
}

function itemLocale(item: JsonObject, fallback: string): string {
  return normalizeLocale(item.locale) ?? fallback;
}

function isWithdrawn(item: JsonObject): boolean {
  const data = publishedData(item);
  const value = data?.withdrawn;
  return value === true || value === 1 || value === "1";
}

function v2EntryOf(item: JsonObject, fallbackLocale: string): Record<string, unknown> | null {
  const id = text(item.id, 500);
  if (!id) return null;
  const data = publishedData(item);
  if (!data) return null;
  const slug = typeof item.slug === "string" ? item.slug : id;
  return {
    id,
    slug,
    locale: itemLocale(item, fallbackLocale),
    translationGroup: translationGroupOf(item),
    data: clone(data),
  };
}

function siteApiText(error: SiteApiError): string {
  const raw = error.message;
  const bracket = raw.indexOf("{");
  if (bracket >= 0) {
    try {
      const parsed = JSON.parse(raw.slice(bracket)) as { error?: { message?: unknown; code?: unknown } };
      const message = typeof parsed.error?.message === "string" ? parsed.error.message.trim() : "";
      if (message) return message.slice(0, 300);
    } catch {
      // Fall through to the transport's own line.
    }
  }
  return raw.slice(0, 300);
}

function upstream(error: unknown): never {
  if (error instanceof SiteContentError) throw error;
  if (error instanceof SiteApiError) {
    if (error.status === 400) throw new SiteContentError(400, siteApiText(error));
    throw new SiteContentError(502, `site content API refused the read (${error.status}): ${siteApiText(error).slice(0, 200)}`);
  }
  throw new SiteContentError(502, error instanceof Error ? error.message.slice(0, 200) : "site content unavailable");
}

async function apiRead<T>(site: SiteRow, key: SigningJwk, path: string): Promise<T> {
  try {
    return await siteApi<T>(site.id, key, path);
  } catch (error) {
    if (error instanceof SiteContentError) throw error;
    if (error instanceof SiteApiError) {
      if (error.status === 400) throw new SiteContentError(400, siteApiText(error));
      throw new SiteContentError(
        error.status === 404 ? 404 : 502,
        error.status === 404 ? `content not found: ${path}` : `site content API refused the read (${error.status}): ${siteApiText(error).slice(0, 200)}`,
      );
    }
    return upstream(error);
  }
}

async function schemaFields(site: SiteRow, key: SigningJwk, collection: string): Promise<SchemaInfo> {
  if (!IDENT_RE.test(collection)) fail(400, "collection is required");
  let answer: { items?: unknown[] };
  try {
    answer = await siteApi<{ items?: unknown[] }>(
      site.id,
      key,
      `/_emdash/api/schema/collections/${encodeURIComponent(collection)}/fields`,
    );
  } catch (error) {
    if (error instanceof SiteApiError && error.status === 404) fail(400, `unknown collection: ${collection}`);
    return upstream(error);
  }
  const indexed = new Set<string>();
  let hasWithdrawn = false;
  for (const raw of Array.isArray(answer.items) ? answer.items : []) {
    if (!isRecord(raw)) continue;
    const slug = text(raw.slug, 128);
    if (!slug) continue;
    if (slug === "withdrawn") hasWithdrawn = true;
    if (raw.indexed === true || raw.indexed === 1) indexed.add(slug);
  }
  return { indexed, hasWithdrawn };
}

async function readPublishedSiteSettings(site: SiteRow, key: SigningJwk): Promise<Record<string, unknown> | null> {
  try {
    const rows: JsonObject[] = [];
    let cursor: string | null = null;
    let rounds = 0;
    do {
      const query = `status=published&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const page = listPage(await apiRead<unknown>(site, key, `/_emdash/api/content/site_settings?${query}`));
      rows.push(...page.items);
      cursor = page.nextCursor;
      rounds += 1;
    } while (cursor && rounds < 20);
    const settingsRows = rows
      .filter((row) => row.slug === "settings")
      .filter((row) => row.status === undefined || row.status === "published")
      .sort((a, b) => {
        const leftUpdated = String(a.updatedAt ?? a.updated_at ?? "");
        const rightUpdated = String(b.updatedAt ?? b.updated_at ?? "");
        if (leftUpdated !== rightUpdated) return rightUpdated.localeCompare(leftUpdated);
        const leftLocale = String(a.locale ?? "");
        const rightLocale = String(b.locale ?? "");
        if (leftLocale !== rightLocale) return leftLocale.localeCompare(rightLocale);
        return String(a.id ?? "").localeCompare(String(b.id ?? ""));
      });
    const data = settingsRows[0] ? publishedData(settingsRows[0]) : null;
    return data && isRecord(data) ? data : null;
  } catch {
    // site-locales.ts answers the defaults when the settings table/row is absent or unreadable.
    return null;
  }
}

function buildFieldFilters(
  collection: string,
  where: unknown,
  indexed: Set<string>,
  hasWithdrawn: boolean,
): Record<string, unknown> {
  const filters: Record<string, unknown> = {};
  if (where !== undefined) {
    if (!isRecord(where)) fail(400, "where must be an object");
    for (const [field, condition] of Object.entries(where as JsonObject)) {
      if (!IDENT_RE.test(field)) fail(400, `cannot filter by "${field}": invalid field`);
      if (!indexed.has(field)) fail(400, `cannot filter "${collection}" by "${field}": unknown or not indexed`);
      if (
        condition === null ||
        typeof condition === "string" ||
        typeof condition === "number" ||
        typeof condition === "boolean"
      ) {
        filters[field] = condition;
        continue;
      }
      if (Array.isArray(condition)) {
        if (
          condition.length === 0 ||
          condition.some((item) => typeof item !== "string" && typeof item !== "number" && typeof item !== "boolean")
        ) {
          fail(400, `filter values for "${field}" must be a non-empty array of scalars`);
        }
        filters[field] = { in: condition };
        continue;
      }
      if (isRecord(condition)) {
        const range: Record<string, unknown> = {};
        for (const [operator, value] of Object.entries(condition)) {
          if (!["gt", "gte", "lt", "lte"].includes(operator)) {
            fail(400, `filter operator "${operator}" for "${field}" must be gt, gte, lt or lte`);
          }
          if (value !== undefined) {
            if (typeof value !== "string" && typeof value !== "number") {
              fail(400, `filter bound "${operator}" for "${field}" must be a string or number`);
            }
            range[operator!] = value;
          }
        }
        if (Object.keys(range).length === 0) fail(400, `range filter for "${field}" needs a bound`);
        filters[field] = range;
        continue;
      }
      fail(400, `invalid filter for "${field}"`);
    }
  }
  if (hasWithdrawn) filters.withdrawn = false;
  return filters;
}

function orderOf(orderBy: unknown, collection: string, indexed: Set<string>): { field: string; direction: "asc" | "desc" } {
  if (orderBy === undefined) return { field: "createdAt", direction: "desc" };
  if (!isRecord(orderBy)) fail(400, "orderBy must be an object");
  const entries = Object.entries(orderBy as JsonObject);
  if (entries.length === 0) return { field: "createdAt", direction: "desc" };
  if (entries.length > 1) fail(400, "orderBy takes exactly one field");
  const [field, direction] = entries[0]!;
  if (direction !== "asc" && direction !== "desc") fail(400, `orderBy "${field}" must be "asc" or "desc"`);
  const orderDirection = direction as "asc" | "desc";
  if (Object.prototype.hasOwnProperty.call(SYSTEM_ORDER, field)) {
    return { field: SYSTEM_ORDER[field]!, direction: orderDirection };
  }
  if (!IDENT_RE.test(field)) fail(400, `cannot order by "${field}": invalid field`);
  if (!indexed.has(field)) fail(400, `cannot order "${collection}" by "${field}": unknown or not indexed`);
  return { field, direction: orderDirection };
}

type EntryQuery = {
  collection: string;
  locale: string;
  filters: Record<string, unknown>;
  order: { field: string; direction: "asc" | "desc" };
  limit: number;
  cursor?: string;
  offset?: number;
};

async function fetchEntriesPage(
  site: SiteRow,
  key: SigningJwk,
  query: EntryQuery,
  limit: number,
  cursor: string | undefined,
): Promise<{ items: JsonObject[]; nextCursor: string | null }> {
  const search = new URLSearchParams();
  search.set("status", "published");
  search.set("locale", query.locale);
  search.set("limit", String(limit));
  search.set("orderBy", query.order.field);
  search.set("order", query.order.direction);
  if (cursor) search.set("cursor", cursor);
  if (Object.keys(query.filters).length > 0) search.set("fieldFilters", JSON.stringify(query.filters));
  try {
    const answer = await siteApi<unknown>(
      site.id,
      key,
      `/_emdash/api/content/${encodeURIComponent(query.collection)}?${search.toString()}`,
    );
    return listPage(answer);
  } catch (error) {
    if (error instanceof SiteApiError && error.status === 400) {
      throw new SiteContentError(400, siteApiText(error));
    }
    return upstream(error);
  }
}

async function entriesV2(
  site: SiteRow,
  key: SigningJwk,
  args: Record<string, unknown>,
  locales: SiteLocales,
): Promise<Record<string, unknown>> {
  const locale = resolveLocale(args.locale, locales);
  const collection = collectionOf(args);
  const info = await schemaFields(site, key, collection);
  const filters = buildFieldFilters(collection, args.where, info.indexed, info.hasWithdrawn);
  const order = orderOf(args.orderBy, collection, info.indexed);
  const limit = limitOf(args);
  if (args.cursor !== undefined && typeof args.cursor !== "string") fail(400, "cursor must be a string from a previous nextCursor");
  if (args.cursor !== undefined && args.offset !== undefined) fail(400, "cursor and offset cannot be combined");
  if (args.offset !== undefined && (typeof args.offset !== "number" || !Number.isInteger(args.offset) || args.offset < 0)) {
    fail(400, "offset must be a non-negative integer");
  }
  const query: EntryQuery = {
    collection,
    locale,
    filters,
    order,
    limit,
    ...(args.cursor !== undefined ? { cursor: args.cursor as string } : {}),
    ...(args.offset !== undefined ? { offset: args.offset as number } : {}),
  };
  const map = (items: JsonObject[]) =>
    items
      .map((item) => v2EntryOf(item, locale))
      .filter((entry): entry is Record<string, unknown> => entry !== null);

  if (args.offset !== undefined) {
    const offset = args.offset as number;
    if (offset + limit > MAX_OFFSET_SCAN) fail(400, "offset is too large");
    const entries: Record<string, unknown>[] = [];
    let skipped = 0;
    let cursor: string | undefined;
    let rounds = 0;
    while (entries.length < limit && rounds < 200) {
      const page = await fetchEntriesPage(site, key, query, MAX_LIMIT, cursor);
      if (page.items.length === 0) break;
      for (const item of page.items) {
        if (skipped < offset) {
          skipped += 1;
          continue;
        }
        const entry = v2EntryOf(item, locale);
        if (entry) entries.push(entry);
        if (entries.length >= limit) break;
      }
      cursor = page.nextCursor ?? undefined;
      rounds += 1;
      if (!cursor) break;
    }
    // The engine's offset page comes from one limited query: it carries no next cursor.
    return { entries: entries.slice(0, limit), nextCursor: null, hasMore: false, locale };
  }

  const page = await fetchEntriesPage(site, key, query, limit, args.cursor as string | undefined);
  const entries = map(page.items);
  const nextCursor = page.nextCursor;
  return { entries, nextCursor, hasMore: nextCursor !== null, locale };
}

async function getContentItem(
  site: SiteRow,
  key: SigningJwk,
  collection: string,
  identifier: string,
  locale?: string,
): Promise<JsonObject | null> {
  const path = `${contentApiPath(collection, identifier)}${locale ? `?locale=${encodeURIComponent(locale)}` : ""}`;
  try {
    const answer = await siteApi<unknown>(site.id, key, path);
    if (!isRecord(answer)) return null;
    const wrapped = isRecord(answer.item) ? answer.item : answer;
    return isRecord(wrapped) ? wrapped : null;
  } catch (error) {
    if (error instanceof SiteApiError && error.status === 404) return null;
    return upstream(error);
  }
}

function sameLocale(item: JsonObject, locale: string): boolean {
  if (item.locale === undefined || item.locale === null) return true;
  return normalizeLocale(item.locale) === locale;
}

async function entryV2(
  site: SiteRow,
  key: SigningJwk,
  args: Record<string, unknown>,
  locales: SiteLocales,
): Promise<Record<string, unknown>> {
  const locale = resolveLocale(args.locale, locales);
  const collection = collectionOf(args);
  const slug = slugOf(args);
  await schemaFields(site, key, collection);
  const item = await getContentItem(site, key, collection, slug, locale);
  if (!item || item.status !== "published" || item.slug !== slug || !sameLocale(item, locale)) {
    return { entry: null, locale };
  }
  const entry = v2EntryOf(item, locale);
  return { entry, locale };
}

async function translationsV2(
  site: SiteRow,
  key: SigningJwk,
  args: Record<string, unknown>,
  locales: SiteLocales,
): Promise<Record<string, unknown>> {
  const collection = collectionOf(args);
  const id = idOf(args);
  const info = await schemaFields(site, key, collection);
  let source: JsonObject | null = await getContentItem(site, key, collection, id);
  if (source && (source.id !== id || source.status !== "published" || isWithdrawn(source))) source = null;
  if (!source) {
    for (const locale of [...new Set([locales.defaultLocale, ...locales.locales])]) {
      const candidate = await getContentItem(site, key, collection, id, locale);
      if (
        candidate &&
        candidate.slug === id &&
        candidate.status === "published" &&
        sameLocale(candidate, locale) &&
        !isWithdrawn(candidate)
      ) {
        source = candidate;
        break;
      }
    }
  }
  if (!source) return { translationGroup: null, translations: [] };
  const sourceId = text(source.id, 500);
  if (!sourceId) return { translationGroup: null, translations: [] };
  const group = translationGroupOf(source) || sourceId;
  let listed: JsonObject[] = [];
  try {
    const answer = await siteApi<unknown>(site.id, key, contentApiPath(collection, sourceId, "/translations"));
    if (isRecord(answer) && Array.isArray(answer.translations)) listed = answer.translations.filter(isRecord);
  } catch (error) {
    if (!(error instanceof SiteApiError && error.status === 404)) return upstream(error);
  }
  const byId = new Map<string, { id: string; locale: string; slug: string | null }>();
  const keep = async (row: JsonObject) => {
    const rowId = text(row.id, 500);
    if (!rowId) return;
    if (row.status !== undefined && row.status !== "published") return;
    if (info.hasWithdrawn && rowId !== sourceId) {
      const full = await getContentItem(site, key, collection, rowId);
      if (!full || full.status !== "published" || isWithdrawn(full)) return;
    } else if (info.hasWithdrawn && isWithdrawn(source)) {
      return;
    }
    byId.set(rowId, {
      id: rowId,
      locale: itemLocale(row, locales.defaultLocale),
      slug: typeof row.slug === "string" ? row.slug : null,
    });
  };
  for (const row of listed) await keep(row);
  if (!byId.has(sourceId) && !isWithdrawn(source)) {
    byId.set(sourceId, {
      id: sourceId,
      locale: itemLocale(source, locales.defaultLocale),
      slug: typeof source.slug === "string" ? source.slug : null,
    });
  }
  const translations = [...byId.values()].sort((left, right) => {
    if (left.locale !== right.locale) return left.locale < right.locale ? -1 : 1;
    if (left.id === right.id) return 0;
    return left.id < right.id ? -1 : 1;
  });
  return { translationGroup: group, translations };
}

async function siteV2(
  database: D1Database,
  site: SiteRow,
  token: string,
  key: SigningJwk,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const settingsRaw = await mcpCall(site, token, "settings_get", {});
  const settings = isRecord(settingsRaw) ? settingsRaw : {};
  const locales = parseSiteLocales(await readPublishedSiteSettings(site, key));
  const wanted = args.menus === undefined ? [] : args.menus;
  let menus: Record<string, unknown> = {};
  if (wanted === "all" || (Array.isArray(wanted) && wanted.length > 0)) {
    const locale = typeof args.locale === "string" && args.locale.trim() ? args.locale.trim() : undefined;
    const content = await buildReviewContent(database, site, { menusLocale: locale });
    const all = content.body.menus;
    const names = wanted === "all" ? Object.keys(all) : (wanted as string[]);
    menus = Object.fromEntries(names.map((name) => [name, all[name] ?? null]));
  }
  return { settings, menus, locales: locales.locales, defaultLocale: locales.defaultLocale };
}

async function answerContentV2(
  database: D1Database,
  site: SiteRow,
  call: SiteContentCall,
): Promise<Record<string, unknown>> {
  const token = await siteMcpToken(database, site.id);
  if (!token) fail(502, "site_content_unavailable");
  let key: SigningJwk;
  try {
    key = await signingJwk();
  } catch (error) {
    console.error("[site-content]", error instanceof Error ? error.message : "failed to load signing key");
    return fail(502, "site_content_unavailable");
  }
  const args = call.args ?? {};
  if (call.fn === "site") return siteV2(database, site, token!, key, args);
  const locales = parseSiteLocales(await readPublishedSiteSettings(site, key));
  let answer: Record<string, unknown>;
  try {
    if (call.fn === "entries") answer = await entriesV2(site, key, args, locales);
    else if (call.fn === "entry") answer = await entryV2(site, key, args, locales);
    else if (call.fn === "translations") answer = await translationsV2(site, key, args, locales);
    else return fail(400, "unknown_function");
  } catch (error) {
    if (error instanceof SiteContentError) throw error;
    if (error instanceof SiteApiError) return upstream(error);
    console.error("[site-content]", error instanceof Error ? error.message : "failed");
    return fail(502, "site_content_unavailable");
  }
  return answer;
}

/**
 * Read one site's published content and answer the call.
 *
 * Refuses anything but a platform-hosted site with its repository mapped: the content route is
 * for a workspace editing that site's front, and the repository in the request is checked against
 * the site row by the route before this is called.
 */
export async function answerSiteContent(
  database: D1Database,
  site: SiteRow,
  raw: unknown,
): Promise<Record<string, unknown>> {
  if (!site.code_repo) return fail(404, "unknown_site");
  const call = readSiteContentCall(raw);
  if (call.contract === "content-v2") return answerContentV2(database, site, call);
  let content;
  try {
    content = await buildReviewContent(database, site);
  } catch (error) {
    console.error("[site-content]", error instanceof Error ? error.message : "failed");
    return fail(502, "site_content_unavailable");
  }
  return contentAnswer(content.body, call);
}
