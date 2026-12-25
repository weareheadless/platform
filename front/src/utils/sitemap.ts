/**
 * Front-local sitemap generation matching the platform engine's published output rules:
 * request-origin URLs, the default locale unprefixed and other configured locales under
 * `/<locale>`, published rows only, translation-group siblings as `xhtml:link` alternates
 * (including self) plus `x-default` for the default-locale sibling, and the front's declared
 * static routes served as `/sitemap-front.xml`.
 */
import { getEmDashCollection } from "../kit/emdash.ts";
import { isThinListing, normalizeListing } from "../designs/atlas/lib/model.ts";
import { localizedPath, type SiteLocales } from "../kit/locales.ts";

export const SITEMAP_PAGE_SIZE = 2000;
export const FRONT_SITEMAP_PATH = "/sitemap-front.xml";

/**
 * Collections the Atlas front routes publicly, with the path pattern each renders at.
 *
 * This map is a statement of the same declaration `front/front-routes.json` carries under
 * `collections` (the engine's sitemap reads that file); keep the two in sync. The patterns are
 * site-relative and unprefixed — localized paths add `/<locale>`, as the standard requires.
 */
export const SITEMAP_COLLECTIONS: Record<string, string> = {
	listings: "/listings/{slug}",
	places: "/towns/{slug}",
};

export type FrontRoute = { path: string; alternates?: Record<string, string> };
export type FrontRoutesManifest = { version: 1; routes: FrontRoute[] };

export function escapeXml(value: string): string {
	return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[character]!);
}

function absolute(origin: string, path: string): string {
	return `${origin.replace(/\/+$/, "")}${path}`;
}

function sanitizeRoutePath(value: unknown): string | null {
	return typeof value === "string" && value.startsWith("/") && !value.startsWith("//") && !/[?#\s]/.test(value) && !value.split("/").includes("..") ? value : null;
}

export function parseFrontRoutes(input: unknown): FrontRoutesManifest | null {
	if (!input || typeof input !== "object" || (input as { version?: unknown }).version !== 1) return null;
	const rawRoutes = (input as { routes?: unknown }).routes;
	if (!Array.isArray(rawRoutes)) return null;
	const routes: FrontRoute[] = [];
	const seen = new Set<string>();
	for (const entry of rawRoutes) {
		if (!entry || typeof entry !== "object") return null;
		const path = sanitizeRoutePath((entry as { path?: unknown }).path);
		if (!path || seen.has(path)) return null;
		seen.add(path);
		const route: FrontRoute = { path };
		const rawAlternates = (entry as { alternates?: unknown }).alternates;
		if (rawAlternates !== undefined) {
			if (!rawAlternates || typeof rawAlternates !== "object" || Array.isArray(rawAlternates)) return null;
			const alternates: Record<string, string> = {};
			for (const [lang, href] of Object.entries(rawAlternates as Record<string, unknown>)) {
				const target = sanitizeRoutePath(href);
				if (!/^(?:x-default|[a-z]{2,3}(?:-[a-z0-9]{2,8})*)$/i.test(lang) || !target) return null;
				alternates[lang] = target;
			}
			if (Object.keys(alternates).length) route.alternates = alternates;
		}
		routes.push(route);
	}
	for (const route of routes) {
		for (const href of Object.values(route.alternates ?? {})) if (!seen.has(href)) return null;
	}
	return { version: 1, routes };
}

export function renderFrontSitemap(manifest: FrontRoutesManifest, origin: string): string {
	const lines = [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
	];
	for (const route of manifest.routes) {
		lines.push("  <url>");
		lines.push(`    <loc>${escapeXml(absolute(origin, route.path))}</loc>`);
		for (const [lang, href] of Object.entries(route.alternates ?? {})) {
			lines.push(`    <xhtml:link rel="alternate" hreflang="${escapeXml(lang)}" href="${escapeXml(absolute(origin, href))}"/>`);
		}
		lines.push("  </url>");
	}
	lines.push("</urlset>", "");
	return lines.join("\n");
}

export function parseCollectionSitemapName(name: string): { collection: string; page: number } | null {
	const match = /^([a-z][a-z0-9_]*)(?:-([2-9]|[1-9]\d{1,5}))?$/.exec(name);
	if (!match) return null;
	return { collection: match[1]!, page: match[2] ? Number(match[2]) : 1 };
}

type SitemapRow = {
	id: string;
	slug: string;
	locale: string;
	group: string;
	lastmod: string | null;
	data: Record<string, unknown>;
};

const TZ_SUFFIX_RE = /([zZ]|[+-]\d{2}(:?\d{2})?)$/;

export function toW3CDate(value: unknown): string | null {
	if (typeof value !== "string" || !value.trim()) return null;
	let normalized = value.trim();
	if (normalized.includes(" ") && !normalized.includes("T")) normalized = normalized.replace(" ", "T");
	if (!TZ_SUFFIX_RE.test(normalized)) normalized += "Z";
	const parsed = Date.parse(normalized);
	return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

type RawSitemapRow = { id: string; slug: string; locale: string; translationGroup?: string; data: Record<string, unknown> };
const TTL_CACHE = new Map<string, { at: number; rows: Promise<RawSitemapRow[]> }>();
const TTL_MS = 20_000;
const HANDLE_IDS = new WeakMap<object, number>();
let nextHandleId = 1;
function handleKey(handle: unknown): string {
	if ((typeof handle === "object" && handle !== null) || typeof handle === "function") {
		const object = handle as object;
		let id = HANDLE_IDS.get(object);
		if (!id) {
			id = nextHandleId++;
			HANDLE_IDS.set(object, id);
		}
		return `h${id}`;
	}
	return String(handle);
}

/** Read every published row of a collection in each configured locale (cursor pagination). */
async function readRows(collection: string, locales: string[]) {
	const handle = (globalThis as Record<symbol, unknown>)[Symbol.for("weareheadless:engine")] ?? "static";
	const key = `${handleKey(handle)}\u0000${collection}\u0000${locales.join(",")}`;
	const cached = TTL_CACHE.get(key);
	if (cached && cached.at && Date.now() - cached.at < TTL_MS) return cached.rows;
	const promise = (async () => {
		const rows: { id: string; slug: string; locale: string; translationGroup?: string; data: Record<string, unknown> }[] = [];
		for (const locale of locales) {
			const seenCursors = new Set<string>();
			let cursor: string | undefined;
			for (let page = 0; ; page += 1) {
				const answer = await getEmDashCollection<Record<string, unknown>>(collection, {
					locale,
					limit: 100,
					...(cursor !== undefined ? { cursor } : {}),
				});
				rows.push(...((answer.entries ?? []) as unknown as { id?: string; rowId?: string; slug?: string; locale?: string; translationGroup?: string; data?: Record<string, unknown> }[]).map((row) => ({
					id: String(row.rowId ?? row.id ?? row.slug ?? ""),
					slug: String(row.slug ?? ""),
					locale: String(row.locale ?? locale),
					translationGroup: row.translationGroup,
					data: (row.data ?? {}) as Record<string, unknown>,
				})));
				const hasMore = answer.hasMore === true;
				const next = answer.nextCursor ?? null;
				if (!hasMore) {
					if (next) throw new Error(`content-v2 ${collection} (${locale}) has nextCursor without hasMore`);
					break;
				}
				if (!next) throw new Error(`content-v2 ${collection} (${locale}) hasMore=true without nextCursor`);
				if (seenCursors.has(next)) throw new Error(`content-v2 ${collection} (${locale}) repeated nextCursor`);
				seenCursors.add(next);
				cursor = next;
				if (page > 10_000) throw new Error(`content-v2 ${collection} (${locale}) exceeded page guard`);
			}
		}
		return rows;
	})();
	TTL_CACHE.set(key, { at: Date.now(), rows: promise });
	return promise;
}

export async function collectionSitemapData(collection: string, site: SiteLocales): Promise<{ pages: number; rows: SitemapRow[]; lastmods: string[] }> {
	const pattern = SITEMAP_COLLECTIONS[collection];
	if (!pattern) throw new Error(`unknown public collection ${collection}`);
	const localeSet = new Set(site.locales);
	const raw = await readRows(collection, site.locales);
	const rows: SitemapRow[] = [];
	for (const row of raw) {
		const locale = row.locale.trim().toLowerCase();
		if (!localeSet.has(locale) || !row.slug.trim()) continue;
		if (collection === "listings") {
			// Withdrawn tombstones and held no-cover step-11 rows never belong in a public sitemap.
			const normalized = normalizeListing(row.data, row.slug, true, locale as "en" | "es");
			if (normalized.withdrawn || normalized.held || isThinListing(normalized)) continue;
		}
		const group = row.translationGroup || `id:${row.id}`;
		const lastmod = toW3CDate(row.data.updated_from_source_at ?? row.data.updatedAt ?? row.data.updated_at ?? row.data.at ?? null);
		rows.push({ id: row.id, slug: row.slug, locale, group, lastmod, data: row.data });
	}
	rows.sort((a, b) => site.locales.indexOf(a.locale) - site.locales.indexOf(b.locale) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	const pages = Math.max(1, Math.ceil(rows.length / SITEMAP_PAGE_SIZE));
	return { pages, rows, lastmods: rows.map((row) => row.lastmod).filter((value): value is string => Boolean(value)) };
}

export function renderCollectionSitemapPage(collection: string, rows: SitemapRow[], allRows: SitemapRow[], origin: string, site: SiteLocales): string | null {
	const pattern = SITEMAP_COLLECTIONS[collection];
	if (!pattern) return null;
	const localeRank = new Map(site.locales.map((locale, index) => [locale, index]));
	const groups = new Map<string, SitemapRow[]>();
	for (const row of allRows) {
		const list = groups.get(row.group) ?? [];
		list.push(row);
		groups.set(row.group, list);
	}
	const pathOf = (row: SitemapRow) => localizedPath(pattern.replaceAll("{slug}", encodeURIComponent(row.slug)), row.locale, site);
	const urlOf = (row: SitemapRow) => absolute(origin, pathOf(row));
	const lines = [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
	];
	for (const row of rows) {
		lines.push("  <url>");
		lines.push(`    <loc>${escapeXml(urlOf(row))}</loc>`);
		if (row.lastmod) lines.push(`    <lastmod>${escapeXml(row.lastmod)}</lastmod>`);
		const siblings = (groups.get(row.group) ?? [row]).slice().sort((a, b) => {
			const rank = (localeRank.get(a.locale) ?? Number.MAX_SAFE_INTEGER) - (localeRank.get(b.locale) ?? Number.MAX_SAFE_INTEGER);
			return rank !== 0 ? rank : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
		});
		for (const sibling of siblings) {
			lines.push(`    <xhtml:link rel="alternate" hreflang="${escapeXml(sibling.locale)}" href="${escapeXml(urlOf(sibling))}" />`);
		}
		const xDefault = siblings.find((sibling) => sibling.locale === site.defaultLocale);
		if (xDefault) lines.push(`    <xhtml:link rel="alternate" hreflang="x-default" href="${escapeXml(urlOf(xDefault))}" />`);
		lines.push("  </url>");
	}
	lines.push("</urlset>", "");
	return lines.join("\n");
}

export function renderSitemapIndex(origin: string, collections: { collection: string; pages: number; lastmods: string[] }[], hasFront: boolean): string {
	const lines = [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
	];
	const pushEntry = (loc: string, lastmod?: string | null) => {
		lines.push("  <sitemap>");
		lines.push(`    <loc>${escapeXml(loc)}</loc>`);
		if (lastmod) lines.push(`    <lastmod>${escapeXml(lastmod)}</lastmod>`);
		lines.push("  </sitemap>");
	};
	if (hasFront) pushEntry(absolute(origin, FRONT_SITEMAP_PATH));
	for (const entry of collections) {
		const latest = entry.lastmods.length ? entry.lastmods.slice().sort().at(-1) : null;
		for (let page = 1; page <= entry.pages; page += 1) {
			pushEntry(absolute(origin, `/sitemap-${entry.collection}${page === 1 ? "" : `-${page}`}.xml`), latest ?? null);
		}
	}
	lines.push("</sitemapindex>", "");
	return lines.join("\n");
}
