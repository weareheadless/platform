/**
 * Generic withdrawn-listing gate (step 11, docs/INGESTION-API.md §6.3 and §10).
 *
 * A published row with `withdrawn = true` is a tombstone: the site answers HTTP 410 for its
 * detail URL, in the request's locale, with a small localized page and a link to its town/place
 * page. It never redirects. The gate runs in the composed Worker before the front so a
 * tombstone answers 410 rather than the front's 404, and only for a collection detail route the
 * front declares in `/_front/front-routes.json`. Every other request — including every site
 * with no collection declaration, or a site whose schema predates the additive `withdrawn`
 * column — falls through untouched, so public pages stay byte-identical.
 */
import { loadStagedManifest } from "./staged.mjs";

const FRONT_ROUTES_ASSET = "/_front/front-routes.json";
const STAGED_BLOB_PREFIX = "assets/";
const COLLECTION_NAME_RE = /^[a-z][a-z0-9_]*$/;
const PATH_PATTERN_RE = /\{([^{}]*)\}/g;

const manifestCache = new Map();

/** Drop cached manifests (tests; a fresh front version changes the cache key anyway). */
export function clearWithdrawnGateCache() {
	manifestCache.clear();
}

function routePath(value) {
	return typeof value === "string" && value.startsWith("/") && !value.startsWith("//") && !/[?#\s]/.test(value) && !value.split("/").includes("..");
}

function parseCollections(input) {
	if (!input || typeof input !== "object" || Array.isArray(input)) return null;
	const collections = {};
	for (const [collection, raw] of Object.entries(input)) {
		if (!COLLECTION_NAME_RE.test(collection) || !raw || typeof raw !== "object" || Array.isArray(raw)) return null;
		const patterns = {};
		for (const [locale, pattern] of Object.entries(raw)) {
			// `require` is the collection's publish requirement (sitemap filtering), not a locale.
			if (locale === "require") {
				if (!Array.isArray(pattern)) return null;
				continue;
			}
			if (typeof locale !== "string" || !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(locale)) return null;
			if (!routePath(pattern) || !pattern.includes("{slug}")) return null;
			patterns[locale.toLowerCase()] = pattern;
		}
		if (Object.keys(patterns).length === 0) return null;
		collections[collection] = patterns;
	}
	return Object.keys(collections).length ? collections : null;
}

async function readManifest(request, env) {
	const cacheKey = `${env?.SITE_ID ?? ""}:${env?.FRONT_VERSION ?? ""}`;
	if (manifestCache.has(cacheKey)) return manifestCache.get(cacheKey);
	let collections = null;
	let found = false;
	if (env?.ASSETS) {
		try {
			const response = await env.ASSETS.fetch(new Request(new URL(FRONT_ROUTES_ASSET, request.url), { method: "GET" }));
			if (response.status === 200) {
				found = true;
				collections = parseCollections((await response.json())?.collections);
			} else {
				await response.body?.cancel?.();
				if (response.status === 404) found = true;
			}
		} catch {
			// fall through to the staged release
		}
	}
	if (!found && env?.MEDIA) {
		try {
			const staged = await loadStagedManifest(env);
			const entry = staged?.byPath?.get(FRONT_ROUTES_ASSET);
			if (entry) {
				const object = await env.MEDIA.get(`${STAGED_BLOB_PREFIX}${entry.id}`);
				if (object) {
					found = true;
					collections = parseCollections(JSON.parse(await object.text())?.collections);
				}
			}
		} catch {
			collections = null;
		}
	}
	const result = { collections };
	// A definitive answer (a manifest was read, or the asset answered 404) is stable for this
	// front version. A transient read error is not cached, so the next request tries again.
	if (found || !env?.ASSETS) manifestCache.set(cacheKey, result);
	return result;
}

function parseLocalesRow(row) {
	const readList = (value) => {
		let raw = value;
		if (typeof raw === "string") {
			try {
				raw = JSON.parse(raw);
			} catch {
				return [];
			}
		}
		if (!Array.isArray(raw)) return [];
		const seen = [];
		for (const item of raw) {
			if (typeof item !== "string") continue;
			const locale = item.trim().toLowerCase();
			if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(locale) || seen.includes(locale)) continue;
			seen.push(locale);
		}
		return seen;
	};
	const locales = readList(row?.locales);
	let defaultLocale = typeof row?.default_locale === "string" ? row.default_locale.trim().toLowerCase() : "";
	if (defaultLocale && !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(defaultLocale)) defaultLocale = "";
	if (!locales.length) {
		if (defaultLocale) locales.push(defaultLocale);
		else locales.push("en");
	}
	if (!defaultLocale) defaultLocale = locales.includes("en") ? "en" : locales[0];
	if (!locales.includes(defaultLocale)) locales.unshift(defaultLocale);
	return { locales, defaultLocale };
}

async function readSiteLocales(db) {
	try {
		const row = await db
			.prepare(
				"SELECT locales, default_locale FROM ec_site_settings WHERE slug = 'settings' AND status = 'published' AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1",
			)
			.first();
		return parseLocalesRow(row);
	} catch {
		return { locales: ["en"], defaultLocale: "en" };
	}
}

function patternMatch(pattern, pathname) {
	let source = "^";
	let last = 0;
	let hasSlug = false;
	for (const match of pattern.matchAll(PATH_PATTERN_RE)) {
		source += pattern.slice(last, match.index).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		const token = match[1];
		if (token === "slug") {
			hasSlug = true;
			source += "([^/]+)";
		} else if (token === "id" || token === "year" || token === "month" || token === "day" || token === "hour" || token === "minute" || token === "second") {
			source += "([^/]+)";
		} else {
			return null;
		}
		last = match.index + match[0].length;
	}
	if (!hasSlug) return null;
	source += pattern.slice(last).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$";
	const matched = new RegExp(source).exec(pathname);
	if (!matched) return null;
	try {
		return decodeURIComponent(matched[1]);
	} catch {
		return matched[1];
	}
}

function localizedPath(path, locale, defaultLocale) {
	if (locale === defaultLocale) return path;
	const prefixed = `/${locale}${path === "/" ? "" : path}`;
	return prefixed.replace(/\/{2,}/g, "/");
}

function findDetailRoute(collections, pathname, site) {
	for (const [collection, patterns] of Object.entries(collections)) {
		for (const locale of site.locales) {
			let candidate = null;
			if (locale === site.defaultLocale) candidate = pathname;
			else if (pathname.startsWith(`/${locale}/`)) candidate = pathname.slice(locale.length + 1);
			if (!candidate) continue;
			const pattern = patterns[locale] ?? patterns[site.defaultLocale];
			if (!pattern) continue;
			const slug = patternMatch(pattern, candidate);
			if (slug) return { collection, slug, locale };
		}
	}
	return null;
}

function escapeHtml(value) {
	return String(value)
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

const COPY = {
	en: { title: "No longer listed", heading: "No longer listed", body: "This listing is no longer available." },
	es: { title: "Ya no está publicado", heading: "Ya no está publicado", body: "Este listado ya no está disponible." },
};

function townHref(collections, site, locale, townSlug) {
	if (!townSlug) return null;
	const places = collections.places ?? null;
	const pattern = places?.[locale] ?? places?.[site.defaultLocale] ?? "/towns/{slug}";
	const path = pattern
		.replaceAll("{slug}", encodeURIComponent(townSlug))
		.replaceAll("{id}", encodeURIComponent(townSlug))
		.replace(/\/{2,}/g, "/");
	return localizedPath(path, locale, site.defaultLocale);
}

async function placeTitle(db, townSlug, locale) {
	try {
		const row = await db
			.prepare("SELECT title FROM ec_places WHERE slug = ? AND locale = ? AND status = 'published' AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1")
			.bind(townSlug, locale)
			.first();
		return typeof row?.title === "string" && row.title.trim() ? row.title.trim() : null;
	} catch {
		return null;
	}
}

function withdrawnPage({ locale, town, href, method }) {
	const copy = COPY[locale] ?? COPY.en;
	const lang = locale === "es" ? "es" : locale.split("-")[0] || "en";
	const link = href
		? `<p><a href="${escapeHtml(href)}">${escapeHtml(locale === "es" ? `Ver ${town}` : `View ${town}`)}</a></p>`
		: "";
	const html = `<!doctype html>
<html lang="${escapeHtml(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(copy.title)}</title>
</head>
<body>
<main>
<h1>${escapeHtml(copy.heading)}</h1>
<p>${escapeHtml(copy.body)}</p>
${link}
</main>
</body>
</html>
`;
	return new Response(method === "HEAD" ? null : html, {
		status: 410,
		headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
	});
}

/**
 * Answer 410 when `request` names a declared collection detail route whose published row is a
 * withdrawn tombstone; return null so the Worker continues to the front otherwise.
 */
export async function handleWithdrawnGate(request, env) {
	const method = request.method.toUpperCase();
	if (method !== "GET" && method !== "HEAD") return null;
	if (!env?.DB) return null;
	const url = new URL(request.url);
	const manifest = await readManifest(request, env);
	if (!manifest.collections) return null;
	const site = await readSiteLocales(env.DB);
	const match = findDetailRoute(manifest.collections, url.pathname, site);
	if (!match) return null;
	const table = `ec_${match.collection}`;
	if (!COLLECTION_NAME_RE.test(match.collection)) return null;
	let row;
	try {
		row = await env.DB.prepare(
			`SELECT town_slug FROM ${table} WHERE slug = ? AND locale = ? AND status = 'published' AND deleted_at IS NULL AND withdrawn = 1 LIMIT 1`,
		)
			.bind(match.slug, match.locale)
			.first();
	} catch {
		// No withdrawn column yet (a site before schema sync) or no such table: not a tombstone.
		return null;
	}
	if (!row) return null;
	const townSlug = typeof row.town_slug === "string" ? row.town_slug : null;
	const title = townSlug ? await placeTitle(env.DB, townSlug, match.locale) : null;
	const town = title ?? (townSlug ? townSlug.replaceAll("-", " ") : "");
	const href = townHref(manifest.collections, site, match.locale, townSlug);
	return withdrawnPage({ locale: match.locale, town, href, method });
}
