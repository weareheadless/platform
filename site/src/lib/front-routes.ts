/**
 * The front's own pages and collection URL shapes, declared by the site's front build.
 *
 * A front repository may declare the public pages its source owns in `front-routes.json`; its
 * build copies that file to `/_front/front-routes.json`. EmDash's sitemap only knows entries in
 * the CMS, so without this the engine's `/sitemap.xml` omits every hand-written page. The engine
 * reads the manifest from the site's own assets and serves `/sitemap-front.xml` beside the
 * collection sitemaps; the index links it only when the manifest exists.
 *
 * The same manifest declares the URL shape of CMS collections whose pages the front serves
 * itself (`collections`: collection -> locale -> pattern with a `{slug}` placeholder). EmDash's
 * per-collection sitemap only lists collections that are `routable` and SEO-enabled, and builds
 * their URLs from the collection's `url_pattern` in the CMS; a front that serves e.g. `places` at
 * `/towns/{slug}` from its own route file cannot express that in the CMS. The declaration is
 * front code, so it lives here; the engine prefers it over the schema pattern (lib/sitemap-i18n.ts).
 * A manifest without `collections` leaves every collection sitemap byte-identical.
 */

export type FrontRoute = { path: string; alternates?: Record<string, string> };
/**
 * One collection's unprefixed URL pattern per locale, e.g. `{ "en": "/towns/{slug}" }`, plus an
 * optional publish requirement: field slugs that must be non-null for a row's URL to exist.
 */
export type FrontCollectionPatterns = {
	[locale: string]: string | string[] | undefined;
	require?: string[];
};
export type FrontRoutesManifest = {
	version: 1;
	routes: FrontRoute[];
	collections?: Record<string, FrontCollectionPatterns>;
};

import { readStagedAssetText, type StagedEnvLike } from "./staged-assets.ts";

export const FRONT_ROUTES_ASSET = "/_front/front-routes.json";
export const FRONT_SITEMAP_PATH = "/sitemap-front.xml";

/** Collection slugs the CMS can serve (same rule as the engine's table names). */
export const COLLECTION_NAME_RE = /^[a-z][a-z0-9_]*$/;
/** Field slugs a publish requirement may name (same rule as the collection's columns). */
export const FIELD_SLUG_RE = /^[a-z][a-z0-9_]*$/;
/** Locale codes a declaration may key on (`en`, `es`, `pt-br`). */
export const DECLARED_LOCALE_RE = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i;
/** Placeholders `contentRoutePath` fills (lib/sitemap-i18n.ts). */
const PATTERN_TOKENS = new Set(["slug", "id", "year", "month", "day", "hour", "minute", "second"]);
const PATTERN_TOKEN_RE = /\{([^{}]*)\}/g;
const STRAY_BRACE_RE = /[{}]/;

const routePath = (value: unknown): value is string =>
	typeof value === "string" && value.startsWith("/") && !value.startsWith("//") && !/[?#\s]/.test(value) && !value.split("/").includes("..");

/**
 * A collection URL pattern: a site-relative path with a `{slug}` placeholder and no locale
 * prefix (the engine adds `/<locale>` for non-default locales). A locale may declare a
 * translated segment (`/propiedades/{slug}`) — the prefix rule still applies.
 */
export function isCollectionPattern(value: unknown): value is string {
	if (typeof value !== "string" || !routePath(value)) return false;
	if (value.length > 1 && value.endsWith("/")) return false;
	let slug = false;
	for (const match of value.matchAll(PATTERN_TOKEN_RE)) {
		if (!PATTERN_TOKENS.has(match[1]!)) return false;
		if (match[1] === "slug") slug = true;
	}
	if (!slug) return false;
	return !STRAY_BRACE_RE.test(value.replace(PATTERN_TOKEN_RE, ""));
}

/** Parse the manifest's `collections` map; `undefined` when absent/empty, `null` when malformed. */
function parseCollections(input: unknown): Record<string, FrontCollectionPatterns> | null | undefined {
	if (input === undefined) return undefined;
	if (!input || typeof input !== "object" || Array.isArray(input)) return null;
	const collections: Record<string, FrontCollectionPatterns> = {};
	for (const [collection, rawPatterns] of Object.entries(input as Record<string, unknown>)) {
		if (!COLLECTION_NAME_RE.test(collection)) return null;
		if (!rawPatterns || typeof rawPatterns !== "object" || Array.isArray(rawPatterns)) return null;
		const patterns: FrontCollectionPatterns = {};
		let localeCount = 0;
		for (const [locale, pattern] of Object.entries(rawPatterns as Record<string, unknown>)) {
			if (locale === "require") {
				if (!Array.isArray(pattern) || !pattern.every((field) => typeof field === "string" && FIELD_SLUG_RE.test(field))) return null;
				patterns.require = [...pattern];
				continue;
			}
			if (!DECLARED_LOCALE_RE.test(locale) || !isCollectionPattern(pattern)) return null;
			patterns[locale.toLowerCase()] = pattern;
			localeCount += 1;
		}
		if (localeCount === 0) return null;
		collections[collection] = patterns;
	}
	return Object.keys(collections).length ? collections : undefined;
}

/** Parse and validate the manifest; null when it is absent or malformed. */
export function parseFrontRoutes(input: unknown): FrontRoutesManifest | null {
	if (!input || typeof input !== "object" || (input as { version?: unknown }).version !== 1) return null;
	const rawRoutes = (input as { routes?: unknown }).routes;
	if (!Array.isArray(rawRoutes)) return null;
	const routes: FrontRoute[] = [];
	const paths = new Set<string>();
	for (const entry of rawRoutes) {
		if (!entry || typeof entry !== "object") return null;
		const raw = entry as { path?: unknown; alternates?: unknown };
		if (!routePath(raw.path) || paths.has(raw.path)) return null;
		paths.add(raw.path);
		const route: FrontRoute = { path: raw.path };
		if (raw.alternates !== undefined) {
			if (!raw.alternates || typeof raw.alternates !== "object" || Array.isArray(raw.alternates)) return null;
			const alternates: Record<string, string> = {};
			for (const [lang, href] of Object.entries(raw.alternates as Record<string, unknown>)) {
				if (!/^(?:x-default|[a-z]{2,3}(?:-[a-z0-9]{2,8})*)$/i.test(lang) || !routePath(href)) return null;
				alternates[lang] = href;
			}
			if (Object.keys(alternates).length) route.alternates = alternates;
		}
		routes.push(route);
	}
	for (const route of routes) {
		for (const href of Object.values(route.alternates ?? {})) {
			if (!paths.has(href)) return null;
		}
	}
	const collections = parseCollections((input as { collections?: unknown }).collections);
	if (collections === null) return null;
	return collections ? { version: 1, routes, collections } : { version: 1, routes };
}

/** Read the manifest from the site's own static assets or staged release; null when no front build declared one. */
export async function loadFrontRoutes(
	env: ({ ASSETS?: { fetch: (input: Request) => Promise<Response> } } & StagedEnvLike) | undefined,
	requestUrl: string,
): Promise<FrontRoutesManifest | null> {
	if (env?.ASSETS) {
		try {
			const response = await env.ASSETS.fetch(new Request(new URL(FRONT_ROUTES_ASSET, requestUrl), { method: "GET" }));
			if (response.status === 200) return parseFrontRoutes(await response.json());
			await response.body?.cancel?.();
		} catch (error) {
			console.error("[front-routes] could not read", FRONT_ROUTES_ASSET, error);
		}
	}
	const text = await readStagedAssetText(env, FRONT_ROUTES_ASSET);
	if (text === null) return null;
	try {
		return parseFrontRoutes(JSON.parse(text));
	} catch (error) {
		console.error("[front-routes] could not parse staged", FRONT_ROUTES_ASSET, error);
		return null;
	}
}

/** The patterns declared for one collection, or null when the front declared none. */
export function collectionPatterns(
	collections: FrontRoutesManifest["collections"] | null | undefined,
	collection: string,
): FrontCollectionPatterns | null {
	const patterns = collections?.[collection];
	return patterns && Object.keys(patterns).length ? patterns : null;
}

/** The patterns a front declared for one collection, or null when it declared none. */
export function declaredCollection(
	manifest: FrontRoutesManifest | null | undefined,
	collection: string,
): FrontCollectionPatterns | null {
	return collectionPatterns(manifest?.collections, collection);
}

/**
 * The pattern to use for a row in `locale`: the row's own locale, then the site's default locale
 * (a front that translates the route path declares that locale's pattern), else null. The
 * returned path is unprefixed; callers add `/<locale>` for non-default locales.
 */
export function declaredPattern(
	patterns: FrontCollectionPatterns | null | undefined,
	locale: string,
	defaultLocale: string,
): string | null {
	if (!patterns) return null;
	const own = patterns[locale];
	if (typeof own === "string") return own;
	const fallback = patterns[defaultLocale];
	return typeof fallback === "string" ? fallback : null;
}

/** Field slugs a collection declaration requires to be non-null before its URLs are listed. */
export function collectionRequirements(patterns: FrontCollectionPatterns | null | undefined): string[] {
	const required = patterns?.require;
	if (!Array.isArray(required)) return [];
	return required.filter((field): field is string => typeof field === "string");
}

/** One child sitemap the index must list for a front-declared collection. */
export type CollectionSitemapEntry = { collection: string; page: number; lastmod: string };

function escapeXml(value: string): string {
	return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[character]!);
}

function absolute(origin: string, path: string): string {
	return `${origin.replace(/\/+$/, "")}${path}`;
}

/** `/sitemap-front.xml`: every route the front declared, with its hreflang alternates. */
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

/** Add the front sitemap to a sitemap index, leaving it byte-identical when there is no manifest. */
export function addFrontSitemapToIndex(xml: string, origin: string): string {
	const loc = absolute(origin, FRONT_SITEMAP_PATH);
	if (xml.includes(`<loc>${escapeXml(loc)}</loc>`)) return xml;
	if (!/<sitemapindex\b/i.test(xml)) return xml;
	const insertAt = xml.toLowerCase().lastIndexOf("</sitemapindex>");
	if (insertAt < 0) return xml;
	const entry = `  <sitemap>\n    <loc>${escapeXml(loc)}</loc>\n  </sitemap>\n`;
	return `${xml.slice(0, insertAt)}${entry}${xml.slice(insertAt)}`;
}

/**
 * Add the child sitemaps of front-declared collections to a sitemap index. An entry already
 * listed by EmDash (a collection that is also routable and SEO-enabled) is left alone, so the
 * index never lists a URL twice and an index with nothing to add stays byte-identical.
 */
export function addCollectionSitemapsToIndex(xml: string, origin: string, entries: CollectionSitemapEntry[]): string {
	if (!entries.length) return xml;
	if (!/<sitemapindex\b/i.test(xml)) return xml;
	const insertAt = xml.toLowerCase().lastIndexOf("</sitemapindex>");
	if (insertAt < 0) return xml;
	let added = "";
	for (const { collection, page, lastmod } of entries) {
		const suffix = page <= 1 ? "" : `-${page}`;
		const loc = absolute(origin, `/sitemap-${encodeURIComponent(collection)}${suffix}.xml`);
		if (xml.includes(`<loc>${escapeXml(loc)}</loc>`) || added.includes(`<loc>${escapeXml(loc)}</loc>`)) continue;
		added += `  <sitemap>\n    <loc>${escapeXml(loc)}</loc>\n    <lastmod>${escapeXml(lastmod)}</lastmod>\n  </sitemap>\n`;
	}
	if (!added) return xml;
	return `${xml.slice(0, insertAt)}${added}${xml.slice(insertAt)}`;
}
