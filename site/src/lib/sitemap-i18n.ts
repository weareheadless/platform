/**
 * CMS sitemap hreflang for a multi-locale site.
 *
 * EmDash's sitemap route emits hreflang only when Astro's global i18n config is enabled, which
 * cannot be done per site or per request (the config is read at engine build time and is shared
 * by every site). A site's locales live in its own published `site_settings` entry instead, so
 * this helper renders the per-collection sitemap from the same published, indexable rows when
 * the site configures more than one locale.
 *
 * Single-locale sites (including every site without locale fields yet) are not handled here at
 * all: the wrapper delegates to EmDash's own route untouched, so their output stays
 * byte-identical. The custom output mirrors EmDash's own rules:
 *   - published, non-deleted, non-noindex rows with a slug, ordered by id, 2,000 per page;
 *   - the collection's `url_pattern` with `{slug}`, `{id}` and date tokens;
 *   - the default locale unprefixed, every other configured locale under `/<locale>`;
 *   - rows in a locale the site did not configure are omitted, including from alternates;
 *   - alternates come from `translation_group` and include the entry itself; `x-default`
 *     points at the default-locale sibling when the group has one.
 */
import { sql, type Kysely } from "kysely";

import type { SiteLocales } from "./site-locales.ts";

export const SITEMAP_PAGE_SIZE = 2000;

const SITEMAP_NAME_RE = /^([a-z][a-z0-9_]*)(?:-([2-9]|[1-9]\d{1,5}))?$/;

/** `{collection}` for page 1, `{collection}-{n}` for page n from 2 up (same rule as EmDash). */
export function parseCollectionSitemapName(name: string): { collection: string; page: number } | null {
	const match = SITEMAP_NAME_RE.exec(name);
	const collection = match?.[1];
	if (!match || !collection) return null;
	return { collection, page: match[2] ? Number(match[2]) : 1 };
}

type SitemapRow = {
	id: string;
	slug: string | null;
	updated_at: string;
	published_at: string | null;
	locale: string;
	translation_group: string | null;
	seo_image: string | null;
	seo_updated_at: string | null;
};

type LinedRow = {
	id: string;
	slug: string;
	locale: string;
	groupKey: string;
	translationGroup: string | null;
	lastmod: string;
	publishedAt: string | null;
	image: string | null;
};

// The same normalisation EmDash applies before a sitemap writes W3C Datetime.
const TZ_SUFFIX_RE = /([zZ]|[+-]\d{2}(:?\d{2})?)$/;

function toW3CDate(value: string): string {
	if (!value) return value;
	let normalized = value.trim();
	if (normalized.includes(" ") && !normalized.includes("T")) normalized = normalized.replace(" ", "T");
	if (!TZ_SUFFIX_RE.test(normalized)) normalized += "Z";
	const parsed = Date.parse(normalized);
	return Number.isNaN(parsed) ? value : new Date(parsed).toISOString();
}

function latestModification(contentUpdatedAt: string, seoUpdatedAt: string | null): string {
	const content = toW3CDate(contentUpdatedAt);
	const seo = seoUpdatedAt ? toW3CDate(seoUpdatedAt) : null;
	return seo && Date.parse(seo) > Date.parse(content) ? seo : content;
}

const AMP_RE = /&/g;
const LT_RE = /</g;
const GT_RE = />/g;
const QUOT_RE = /"/g;
const APOS_RE = /'/g;

function escapeXml(str: string): string {
	return str.replace(AMP_RE, "&amp;").replace(LT_RE, "&lt;").replace(GT_RE, "&gt;").replace(QUOT_RE, "&quot;").replace(APOS_RE, "&apos;");
}

const DATE_TOKEN = /\{(year|month|day|hour|minute|second)\}/g;
const OFFSETLESS_DATETIME = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/;
const REPEATED_SLASHES = /\/{2,}/g;
const pad2 = (n: number) => String(n).padStart(2, "0");

function parseUtcDate(date: string): Date {
	const offsetless = OFFSETLESS_DATETIME.exec(date);
	return new Date(offsetless ? `${offsetless[1]}T${offsetless[2]}Z` : date);
}

function applyDateTokens(path: string, date: string | null): string {
	if (!date) return path;
	const d = parseUtcDate(date);
	if (Number.isNaN(d.getTime())) return path;
	const parts: Record<string, string> = {
		year: String(d.getUTCFullYear()),
		month: pad2(d.getUTCMonth() + 1),
		day: pad2(d.getUTCDate()),
		hour: pad2(d.getUTCHours()),
		minute: pad2(d.getUTCMinutes()),
		second: pad2(d.getUTCSeconds()),
	};
	return path.replace(DATE_TOKEN, (match, key: string) => parts[key] ?? match);
}

/** EmDash's `interpolateUrlPattern` for one row (before locale prefix). */
export function contentRoutePath(pattern: string | null, collection: string, slug: string, id: string, date: string | null): string {
	let path = (pattern ?? `/${encodeURIComponent(collection)}/{slug}`)
		.replaceAll("{slug}", encodeURIComponent(slug))
		.replaceAll("{id}", encodeURIComponent(id));
	path = applyDateTokens(path, date);
	path = path.replace(REPEATED_SLASHES, "/");
	if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
	if (!path.startsWith("/")) path = `/${path}`;
	return path;
}

function localizedPath(path: string, locale: string, defaultLocale: string): string {
	if (locale === defaultLocale) return path;
	const prefixed = `/${locale}${path === "/" ? "" : path}`;
	return prefixed === "" ? "/" : prefixed.replace(REPEATED_SLASHES, "/");
}

function buildSeoImageUrl(imageRef: string, origin: string): string {
	if (/^https?:\/\//i.test(imageRef)) return imageRef;
	if (imageRef.startsWith("//")) return imageRef;
	const base = origin.replace(/\/+$/, "");
	if (imageRef.startsWith("/")) return `${base}${imageRef}`;
	return `${base}/_emdash/api/media/file/${imageRef}`;
}

async function loadRows(db: Kysely<unknown>, collection: string): Promise<SitemapRow[] | null> {
	try {
		const collectionRow = await sql<{ slug: string; url_pattern: string | null }>`
			SELECT slug, url_pattern
			FROM _emdash_collections
			WHERE slug = ${collection} AND has_seo = 1 AND routable = 1
			LIMIT 1
		`.execute(db);
		if (collectionRow.rows.length === 0) return null;
		const table = `ec_${collection}`;
		const rows = await sql<SitemapRow>`
			SELECT c.id, c.slug, c.updated_at, c.published_at, c.locale, c.translation_group,
				s.seo_image, s.updated_at AS seo_updated_at
			FROM ${sql.ref(table)} c
			LEFT JOIN _emdash_seo s
				ON s.collection = ${collection}
				AND s.content_id = c.id
			WHERE c.status = 'published'
				AND c.deleted_at IS NULL
				AND c.slug IS NOT NULL
				AND TRIM(c.slug) <> ''
				AND (s.seo_no_index IS NULL OR s.seo_no_index = 0)
			ORDER BY c.id ASC
		`.execute(db);
		return rows.rows;
	} catch {
		return null;
	}
}

/**
 * Render one per-collection sitemap page for a multi-locale site. Null when the collection is
 * missing, not routable/SEO-enabled, has no rows on this page, or the page name is invalid.
 */
export async function generateMultilingualSitemap(
	db: Kysely<unknown>,
	options: { collection: string; page: number; origin: string },
	site: SiteLocales,
): Promise<string | null> {
	if (site.locales.length <= 1) return null;
	const { collection, page, origin } = options;
	if (!/^[a-z][a-z0-9_]*$/.test(collection) || !Number.isInteger(page) || page < 1) return null;
	const collectionRow = await sql<{ slug: string; url_pattern: string | null }>`
		SELECT slug, url_pattern
		FROM _emdash_collections
		WHERE slug = ${collection} AND has_seo = 1 AND routable = 1
		LIMIT 1
	`.execute(db).catch(() => null);
	if (!collectionRow || collectionRow.rows.length === 0) return null;
	const pattern = collectionRow.rows[0]!.url_pattern;
	const rawRows = await loadRows(db, collection);
	if (!rawRows) return null;

	const localeSet = new Set(site.locales);
	const rows: LinedRow[] = [];
	for (const row of rawRows) {
		const locale = (row.locale ?? "").trim().toLowerCase();
		if (!localeSet.has(locale)) continue; // locale not configured for this site: omit row and alternates
		rows.push({
			id: row.id,
			slug: row.slug ?? row.id,
			locale,
			groupKey: row.translation_group ?? `id:${row.id}`,
			translationGroup: row.translation_group,
			lastmod: latestModification(row.updated_at, row.seo_updated_at),
			publishedAt: row.published_at ?? null,
			image: row.seo_image ?? null,
		});
	}
	// Same order as the engine's query: by row id, so edits do not move rows between pages.
	rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	const pageRows = rows.slice((page - 1) * SITEMAP_PAGE_SIZE, page * SITEMAP_PAGE_SIZE);
	if (pageRows.length === 0) return null;

	const groups = new Map<string, LinedRow[]>();
	for (const row of rows) {
		const list = groups.get(row.groupKey);
		if (list) list.push(row);
		else groups.set(row.groupKey, [row]);
	}
	const localeRank = new Map(site.locales.map((locale, index) => [locale, index]));
	const siteOrigin = origin.replace(/\/+$/, "");
	// The front serves the home page entry at the site root, not /home (same rewrite as the
	// single-locale wrapper).
	const pathOf = (row: LinedRow) => {
		const path = contentRoutePath(pattern, collection, row.slug, row.id, row.publishedAt);
		const rootPath = collection === "pages" && path === "/home" ? "/" : path;
		return localizedPath(rootPath, row.locale, site.defaultLocale);
	};
	const urlOf = (row: LinedRow) => `${siteOrigin}${pathOf(row)}`;

	const lines: string[] = [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">',
	];
	for (const row of pageRows) {
		lines.push("  <url>");
		lines.push(`    <loc>${escapeXml(urlOf(row))}</loc>`);
		lines.push(`    <lastmod>${escapeXml(row.lastmod)}</lastmod>`);
		if (row.image) {
			lines.push("    <image:image>");
			lines.push(`      <image:loc>${escapeXml(buildSeoImageUrl(row.image, siteOrigin))}</image:loc>`);
			lines.push("    </image:image>");
		}
		const siblings = (groups.get(row.groupKey) ?? [row]).slice().sort((a, b) => {
			const rank = (localeRank.get(a.locale) ?? Number.MAX_SAFE_INTEGER) - (localeRank.get(b.locale) ?? Number.MAX_SAFE_INTEGER);
			return rank !== 0 ? rank : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
		});
		for (const sibling of siblings) {
			lines.push(`    <xhtml:link rel="alternate" hreflang="${escapeXml(sibling.locale)}" href="${escapeXml(urlOf(sibling))}" />`);
		}
		const xDefault = siblings.find((sibling) => sibling.locale === site.defaultLocale);
		if (xDefault) {
			lines.push(`    <xhtml:link rel="alternate" hreflang="x-default" href="${escapeXml(urlOf(xDefault))}" />`);
		}
		lines.push("  </url>");
	}
	lines.push("</urlset>");
	return lines.join("\n");
}
