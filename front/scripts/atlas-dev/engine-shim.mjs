/**
 * Local-only stand-in for the engine, for previewing the Atlas design against a deployed
 * site's REST content without touching that site.
 *
 * The front calls the engine in process (`globalThis[Symbol.for("weareheadless:engine")]`);
 * in production the composed Worker puts EmDash there. For `astro dev` this shim answers the
 * published content-v1 and content-v2 contracts over the upstream REST rows:
 *  - content-v2 responses match platform docs/CONTENT-V2.md: `site` carries `locales` and
 *    `defaultLocale`; `entries` returns `{ entries: [{ id, slug, locale, translationGroup,
 *    data }], nextCursor, hasMore, locale }`; `entry` returns `{ entry, locale }` in that
 *    locale only (no implicit fallback); `translations` lists published variants. `count` is
 *    not a published function and answers HTTP 400 unknown function.
 *  - projection-only shaping (upstream REST lacks published envelopes/translation_group, the
 *    separate fx collection, synthetic map datasets and default en/es site locales) lives in
 *    `projection-v2.mjs`, never in the production front.
 *
 * Read-only: the shim issues GETs, never a write.
 */
import {
	normalizeLocale,
	parseProjectionSiteLocales,
	projectionDatasets,
	toPublishedEnvelope,
} from "./projection-v2.mjs";

const ENGINE = Symbol.for("weareheadless:engine");

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const fail = (message, status = 400) => json({ error: message }, status);
const contentError = (message, status = 400) => {
	const error = new Error(message);
	error.status = status;
	error.isContentError = true;
	return error;
};

export function createShim({ site, token, pack, poiLayers = [], marineFixture = null, localUpdatesFixture = null, title, tagline, logo, favicon, staging = true }) {
	const base = site.replace(/\/+$/, "");
	const headers = {
		authorization: `Bearer ${token}`,
		"x-emdash-request": "1",
		accept: "application/json",
		"user-agent": "atlas-dev-shim",
	};

	async function api(path) {
		const response = await fetch(`${base}${path}`, { headers });
		const text = await response.text();
		let body = null;
		try {
			body = text ? JSON.parse(text) : null;
		} catch {
			body = null;
		}
		return { status: response.status, body };
	}

	const rawCache = new Map();
	async function rawRows(collection, locale) {
		const key = `${collection}\u0000${locale}`;
		if (!rawCache.has(key)) {
			const promise = (async () => {
				const items = [];
				for (let page = 1; page <= 1000; page += 1) {
					const query = new URLSearchParams({ limit: "100", page: String(page), locale });
					const { status, body } = await api(`/_emdash/api/content/${collection}?${query}`);
					if (status === 404) break;
					if (status !== 200 || !body?.success) throw new Error(`projection ${collection}: ${status} ${JSON.stringify(body)?.slice(0, 200)}`);
					const batch = body.data?.items ?? [];
					items.push(...batch);
					const total = Number(body.data?.total ?? items.length);
					if (!batch.length || items.length >= total || batch.length < 100) break;
				}
				return items;
			})();
			rawCache.set(key, promise);
		}
		return rawCache.get(key);
	}

	let localesPromise = null;
	async function siteConfig() {
		if (!localesPromise) {
			localesPromise = rawRows("site_settings", "en")
				.then((rows) => parseProjectionSiteLocales(rows))
				.catch(() => parseProjectionSiteLocales([]));
		}
		return localesPromise;
	}

	function resolveLocale(requested, config) {
		if (requested === undefined || requested === null || requested === "") return config.defaultLocale;
		const code = normalizeLocale(requested);
		if (!code) throw contentError(`invalid locale: ${JSON.stringify(requested)}`);
		return code;
	}

	const envelopeCache = new Map();
	async function collectionRows(collection, locale) {
		const key = `${collection}\u0000${locale}`;
		if (!envelopeCache.has(key)) {
			const promise = (async () => {
				const live = (await rawRows(collection, locale)).map((row) => toPublishedEnvelope(collection, row, locale));
				if (collection !== "datasets") return live;
				const fxRows = await rawRows("fx", locale).catch(() => []);
				const synthetic = projectionDatasets({ fxRows, poiLayers, marineFixture, localUpdatesFixture }, locale);
				const liveSlugs = new Set(live.map((row) => row.slug));
				return [...live, ...synthetic.filter((row) => !liveSlugs.has(row.slug))];
			})();
			envelopeCache.set(key, promise);
		}
		return envelopeCache.get(key);
	}

	const themeData = () => ({ design: "atlas", motion: "calm", ...(pack.theme ?? {}) });
	function themeEnvelope(locale) {
		return { id: "theme-site", slug: "site", locale, translationGroup: "theme-site", data: JSON.parse(JSON.stringify(themeData())) };
	}

	function devMedia(key, spec) {
		if (!spec) return {};
		const [url, width, height] = spec.split(",");
		return { [key]: { url, width: Number(width) || undefined, height: Number(height) || undefined, contentType: url.endsWith(".svg") ? "image/svg+xml" : url.endsWith(".png") ? "image/png" : undefined } };
	}

	function settingsAnswer(locale) {
		return {
			settings: {
				title: title ?? process.env.WH_DEV_TITLE ?? pack.title ?? "Atlas",
				tagline: tagline ?? process.env.WH_DEV_TAGLINE ?? pack.tagline ?? "",
				seo: { titleSeparator: "—" },
				// Local preview is a preview, not a launched site: the platform starts sites in
				// staging (`noindex, nofollow`) until the launch step clears it. Set WH_DEV_STAGING=0
				// only on a disposable local run to prove the launched (indexable) head.
				staging,
				// Optional preview identity: WH_DEV_LOGO / WH_DEV_FAVICON as "url,width,height".
				...devMedia("logo", logo),
				...devMedia("favicon", favicon),
			},
			menus: Object.fromEntries((pack.menus ?? []).map((menu) => [menu.name, menu])),
			locale,
		};
	}

	function fieldValue(row, field) {
		if (field === "slug") return row.slug;
		if (field === "locale") return row.locale;
		if (Object.prototype.hasOwnProperty.call(row.data ?? {}, field)) return row.data[field];
		return null;
	}
	function matchesWhere(row, where) {
		if (!where) return true;
		return Object.entries(where).every(([field, condition]) => {
			const actual = fieldValue(row, field);
			if (condition === null) return actual === null || actual === undefined;
			if (Array.isArray(condition)) return condition.includes(actual);
			if (typeof condition === "object") {
				if ("gt" in condition && !(actual > condition.gt)) return false;
				if ("gte" in condition && !(actual >= condition.gte)) return false;
				if ("lt" in condition && !(actual < condition.lt)) return false;
				if ("lte" in condition && !(actual <= condition.lte)) return false;
				return true;
			}
			return actual === condition;
		});
	}
	function sortRows(rows, orderBy) {
		const entry = Object.entries(orderBy ?? {})[0];
		if (!entry) return rows;
		const [field, direction] = entry;
		const factor = direction === "desc" ? -1 : 1;
		return [...rows].sort((left, right) => {
			const a = fieldValue(left, field);
			const b = fieldValue(right, field);
			if (a === b) return left.id < right.id ? -factor : left.id > right.id ? factor : 0;
			if (a === null || a === undefined) return 1;
			if (b === null || b === undefined) return -1;
			return a < b ? -factor : factor;
		});
	}
	const encodeCursor = (offset) => Buffer.from(JSON.stringify({ v: 1, offset }), "utf8").toString("base64url");
	function decodeCursor(cursor) {
		try {
			const parsed = JSON.parse(Buffer.from(String(cursor), "base64url").toString("utf8"));
			if (!parsed || parsed.v !== 1 || !Number.isInteger(parsed.offset) || parsed.offset < 0) throw new Error("bad cursor");
			return parsed.offset;
		} catch {
			throw contentError("Invalid pagination cursor");
		}
	}

	async function v2(call) {
		const args = call.args && typeof call.args === "object" ? call.args : {};
		const config = await siteConfig();
		switch (call.fn) {
			case "site": {
				const locale = args.locale === undefined ? null : resolveLocale(args.locale, config);
				const baseSite = settingsAnswer(locale);
				return { settings: baseSite.settings, menus: baseSite.menus, locales: config.locales, defaultLocale: config.defaultLocale };
			}
			case "entries": {
				const locale = resolveLocale(args.locale, config);
				const collection = args.collection;
				if (typeof collection !== "string" || !/^[a-z][a-z0-9_]*$/.test(collection)) throw contentError("collection is required");
				const limit = args.limit === undefined ? 50 : args.limit;
				if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw contentError("limit must be an integer from 1 to 100");
				if (args.cursor !== undefined && typeof args.cursor !== "string") throw contentError("cursor must be a string from a previous nextCursor");
				if (args.cursor !== undefined && args.offset !== undefined) throw contentError("cursor and offset cannot be combined");
				if (args.offset !== undefined && (!Number.isInteger(args.offset) || args.offset < 0)) throw contentError("offset must be a non-negative integer");
				if (args.orderBy !== undefined && (typeof args.orderBy !== "object" || args.orderBy === null || Array.isArray(args.orderBy) || Object.keys(args.orderBy).length > 1)) throw contentError("orderBy takes exactly one field");
				let rows = await collectionRows(collection, locale);
				if (collection === "theme" && rows.length === 0 && locale === config.defaultLocale) rows = [themeEnvelope(locale)];
				rows = rows.filter((row) => row.locale === locale && matchesWhere(row, args.where));
				if (args.orderBy !== undefined) rows = sortRows(rows, args.orderBy);
				const start = args.cursor !== undefined ? decodeCursor(args.cursor) : args.offset ?? 0;
				let page = rows.slice(start, start + limit);
				const hasMore = rows.length > start + limit;
				// content-v2 field projection: the engine returns only the requested custom fields
				// (plus fields needed for where/orderBy); the envelope id/slug/locale/group remain.
				if (args.fields !== undefined) {
					if (
						!Array.isArray(args.fields) ||
						args.fields.length === 0 ||
						args.fields.length > 200 ||
						args.fields.some((field) => typeof field !== "string" || !field.trim()) ||
						new Set(args.fields).size !== args.fields.length
					) {
						throw contentError("fields must be a non-empty array of unique declared field slugs (maximum 200)");
					}
					const keep = new Set(args.fields);
					for (const key of Object.keys(args.where ?? {})) keep.add(key);
					for (const key of Object.keys(args.orderBy ?? {})) keep.add(key);
					page = page.map((row) => ({
						...row,
						data: Object.fromEntries(Object.entries(row.data ?? {}).filter(([key]) => keep.has(key))),
					}));
				}
				return { entries: page, nextCursor: hasMore ? encodeCursor(start + limit) : null, hasMore, locale };
			}
			case "entry": {
				const locale = resolveLocale(args.locale, config);
				const collection = args.collection;
				if (typeof collection !== "string" || !/^[a-z][a-z0-9_]*$/.test(collection)) throw contentError("collection is required");
				if (typeof args.slug !== "string" || args.slug.trim() === "") throw contentError("slug is required");
				if (collection === "theme") {
					return { entry: args.slug === "site" && locale === config.defaultLocale ? themeEnvelope(locale) : null, locale };
				}
				if (collection === "code") return { entry: null, locale };
				const rows = await collectionRows(collection, locale);
				const found = rows.find((row) => row.locale === locale && row.slug === args.slug) ?? null;
				return { entry: found, locale };
			}
			case "translations": {
				const collection = args.collection;
				if (typeof collection !== "string" || !/^[a-z][a-z0-9_]*$/.test(collection)) throw contentError("collection is required");
				if (typeof args.id !== "string" || args.id.trim() === "") throw contentError("id is required");
				const locales = [config.defaultLocale, ...config.locales.filter((code) => code !== config.defaultLocale)];
				const rows = (await Promise.all(locales.map((code) => collectionRows(collection, code)))).flat();
				let source = rows.find((row) => row.id === args.id) ?? null;
				if (!source) {
					for (const code of locales) {
						const found = rows.find((row) => row.locale === code && row.slug === args.id);
						if (found) { source = found; break; }
					}
				}
				if (!source) return { translationGroup: null, translations: [] };
				const group = source.translationGroup || source.id;
				const translations = rows
					.filter((row) => (row.translationGroup || row.id) === group)
					.map((row) => ({ id: row.id, locale: row.locale, slug: row.slug }))
					.sort((a, b) => a.locale !== b.locale ? (a.locale < b.locale ? -1 : 1) : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
				return { translationGroup: group, translations };
			}
			default:
				throw contentError("unknown function");
		}
	}

	async function v1(call) {
		const args = call.args && typeof call.args === "object" ? call.args : {};
		if (call.fn === "site") {
			const { settings, menus } = settingsAnswer(null);
			return { settings, menus };
		}
		if (call.fn === "entries") {
			const config = await siteConfig();
			const rows = await collectionRows(args.collection, config.defaultLocale);
			const limit = Number.isInteger(args.limit) ? Math.max(1, Math.min(100, args.limit)) : 100;
			return { entries: rows.slice(0, limit).map((row) => ({ id: row.slug, data: row.data })) };
		}
		if (call.fn === "entry") {
			const config = await siteConfig();
			if (args.collection === "theme") return { entry: args.slug === "site" ? { id: "site", data: themeData() } : null };
			if (args.collection === "code") return { entry: null };
			const rows = await collectionRows(args.collection, config.defaultLocale);
			const found = rows.find((row) => row.slug === args.slug);
			return { entry: found ? { id: found.slug, data: found.data } : null };
		}
		throw contentError("unknown function");
	}

	async function handle(request) {
		let call;
		try {
			call = await request.json();
		} catch {
			return fail("invalid JSON body");
		}
		if (!call || typeof call.fn !== "string") return fail("unknown function");
		const isV2 = new URL(request.url).pathname.endsWith("/wh-content-v2");
		try {
			return json(await (isV2 ? v2(call) : v1(call)));
		} catch (error) {
			const status = error && error.isContentError ? error.status : 500;
			return fail(error instanceof Error ? error.message : String(error), status);
		}
	}

	return { handle, base };
}

export function installShim(shim) {
	globalThis[ENGINE] = shim.handle;
}

export { ENGINE };
