/**
 * Development-only content integration.
 *
 * The front reads content through the one contract it declares in package.json
 * (`contentContract`, copied into every build) and nothing else (src/kit/engine.ts).
 * In the composed Worker the engine is attached in process. In a workspace's development
 * sandbox there is no engine and no database, so the dev runtime gets a transport supplied by
 * the workspace, outside Git, and this integration turns it into the server-only virtual module
 * `virtual:wh-review-content` that `engineFor()` falls back to in development.
 *
 * Two transports, both development-only:
 *
 *  - WH_PLATFORM_CONTENT_URL, the platform content route to ask (with WH_PLATFORM_SITE_ID and
 *    WH_PLATFORM_SITE_REPO). The platform company's dev server and a held review's production
 *    build render against the site's own EmDash content through the tenant gateway, which
 *    asserts the tenant and site; the container holds no CMS token. Each content call is
 *    forwarded over HTTP with the front's declared `contract` (`content-v1` or `content-v2`),
 *    so edits in the CMS show on the next reload. Nothing is frozen or restored for a preview.
 *  - WH_REVIEW_SNAPSHOT, the absolute path of a JSON content snapshot (the Wix workspace
 *    preview). It is read in Node each time the module is loaded and inlined into the dev module
 *    graph, so the dev runtime (workerd or Node, depending on the adapter) never touches the
 *    filesystem and nothing is reachable over HTTP. The module is served to the browser by Vite's
 *    module URL, so the dev server refuses that URL; without that, the whole snapshot would be
 *    one request away.
 *
 * A platform URL wins when both are set: its server renders the live site's own published content.
 *
 * For the snapshot lane the workspace starts this server and freezes the review's content
 * afterwards, so the snapshot usually arrives late: the path is watched, and a snapshot that
 * appears or changes is read on the next request instead of only at start-up. A platform
 * preview never receives a snapshot file.
 *
 * A production build never imports this file: astro.config.mjs registers it, it no-ops unless
 * `astro dev` is the command, and no snapshot means no fixture, no reader and no fallback.
 * Imported only by astro.config.mjs; never by page, layout, component or kit code.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import type { AstroIntegration } from "astro";

const VIRTUAL = "virtual:wh-review-content";
const RESOLVED = `\0${VIRTUAL}`;

/**
 * The answers of `content-v1` (package.json `contentContract`; served by
 * site/src/pages/wh-content-v1.ts): `site` (settings and the
 * requested menus, "all" being every menu), `entry` (one entry of a collection by slug),
 * `entries` (a collection, optionally limited and ordered by published_at), and 400 for anything
 * else. Response shapes are the contract's: { settings, menus }, { entry }, { entries }.
 */
const READER = `
const json = (body, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const plain = (entry) => (entry ? { id: entry.id, data: JSON.parse(JSON.stringify(entry.data)) } : null);
export default async function engine(request) {
	const call = await request.json();
	switch (call.fn) {
		case "site": {
			const wanted = call.args?.menus ?? [];
			const menus = fixture.menus ?? {};
			const names = wanted === "all" ? Object.keys(menus) : wanted;
			return json({ settings: JSON.parse(JSON.stringify(fixture.settings ?? {})), menus: Object.fromEntries(names.map((name) => [name, menus[name] ?? null])) });
		}
		case "entry": {
			const entries = fixture.entries?.[call.args.collection] ?? [];
			return json({ entry: plain(entries.find((entry) => entry?.data?.slug === call.args.slug) ?? null) });
		}
		case "entries": {
			const list = [...(fixture.entries?.[call.args.collection] ?? [])];
			const order = call.args.order ?? call.args.orderBy?.published_at ?? "desc";
			list.sort((a, b) => String(a?.data?.published_at ?? "").localeCompare(String(b?.data?.published_at ?? "")) * (order === "asc" ? 1 : -1));
			return json({ entries: list.slice(0, call.args.limit ?? list.length).map(plain) });
		}
		default:
			return json({ error: "unknown function" }, 400);
	}
}
`;

/**
 * The answers of `content-v2` over the same review snapshot, matching site/src/pages/wh-content-v2.ts:
 * `site` adds the parsed site locales and default locale; `entries` filters one locale by indexed
 * fields (`where`), orders by one field and pages with cursor/offset; `entry` returns the v2
 * envelope; `translations` lists published variants of a translation group. Snapshot entries keep
 * the review body's shape ({ id, data } with slug/published_at in data) and may also carry
 * `slug`, `locale`, `translation_group`/`translationGroup` and `status` at the top level (or in
 * data); an entry without status is published. Fields a snapshot does not carry cannot be known
 * to the dev reader, so it allows any valid field slug instead of checking the CMS index schema.
 */
const READER_V2 = `
const json = (body, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const fail = (message, status = 400) => json({ error: message }, status);
const contentError = (message, status = 400) => {
	const error = new Error(message);
	error.status = status;
	error.isContentError = true;
	return error;
};
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const clone = (value) => JSON.parse(JSON.stringify(value === undefined ? {} : value));
const text = (value) => (typeof value === "string" && value.trim() ? value.trim() : null);
const firstValue = (...values) => {
	for (const value of values) if (value !== undefined && value !== null && value !== "") return value;
	return null;
};
const LOCALE_RE = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i;
const IDENT_RE = /^[a-z][a-z0-9_]*$/;
const normalizeLocale = (value) => {
	if (typeof value !== "string") return null;
	const code = value.trim().toLowerCase();
	return LOCALE_RE.test(code) ? code : null;
};
function parseLocaleList(value) {
	let raw = value;
	if (typeof raw === "string") {
		const rawText = raw.trim();
		if (!rawText) return [];
		try {
			raw = JSON.parse(rawText);
		} catch {
			return [];
		}
	}
	if (!Array.isArray(raw)) return [];
	const out = [];
	for (const item of raw) {
		const candidate = typeof item === "string" ? item : isRecord(item) ? (item.locale !== undefined ? item.locale : item.code) : undefined;
		const code = normalizeLocale(candidate);
		if (code && !out.includes(code)) out.push(code);
	}
	return out;
}
function siteLocales() {
	const settings = isRecord(fixture.settings) ? fixture.settings : {};
	const rawLocales = settings.locales !== undefined ? settings.locales : fixture.locales;
	const rawDefault =
		settings.default_locale !== undefined
			? settings.default_locale
			: settings.defaultLocale !== undefined
				? settings.defaultLocale
				: fixture.default_locale !== undefined
					? fixture.default_locale
					: fixture.defaultLocale;
	const raw = parseLocaleList(rawLocales);
	const explicit = normalizeLocale(rawDefault);
	let locales = raw;
	if (locales.length === 0) locales = explicit ? [explicit] : ["en"];
	let defaultLocale = explicit;
	if (!defaultLocale) defaultLocale = locales.includes("en") ? "en" : locales[0];
	else if (!locales.includes(defaultLocale)) locales = [defaultLocale, ...locales];
	return { locales, defaultLocale };
}
const siteConfig = siteLocales();
function collectionEntries(collection) {
	const maps = isRecord(fixture.entries) ? fixture.entries : {};
	const list = Array.isArray(maps[collection]) ? maps[collection] : [];
	const rows = [];
	for (const entry of list) {
		if (!isRecord(entry)) continue;
		const data = isRecord(entry.data) ? entry.data : {};
		const slug = text(entry.slug) || text(data.slug) || null;
		const id = text(entry.id) || text(data.id) || slug || "";
		if (!id) continue;
		const locale = normalizeLocale(entry.locale) || normalizeLocale(data.locale) || siteConfig.defaultLocale;
		const translationGroup =
			text(entry.translationGroup) ||
			text(entry.translation_group) ||
			text(data.translationGroup) ||
			text(data.translation_group) ||
			id;
		const status = (text(entry.status) || text(data.status) || "published").toLowerCase();
		rows.push({
			id,
			slug: slug || id,
			locale,
			translationGroup,
			status,
			data,
			publishedAt: firstValue(entry.published_at, entry.publishedAt, data.published_at, data.publishedAt),
			createdAt: firstValue(entry.created_at, entry.createdAt, data.created_at, data.createdAt),
			updatedAt: firstValue(entry.updated_at, entry.updatedAt, data.updated_at, data.updatedAt),
		});
	}
	return rows;
}
const published = (rows) => rows.filter((row) => row.status === "published");
function checkCollection(value) {
	if (typeof value !== "string" || !IDENT_RE.test(value)) throw contentError("collection is required");
	return value;
}
function resolveLocale(requested, site) {
	if (requested === undefined || requested === null || requested === "") return site.defaultLocale;
	const code = normalizeLocale(requested);
	if (!code) throw contentError("invalid locale: " + JSON.stringify(requested));
	return code;
}
function fieldValue(row, field) {
	return Object.prototype.hasOwnProperty.call(row.data, field) ? row.data[field] : null;
}
function compareScalars(left, right) {
	if (typeof left === "number" && typeof right === "number") return left === right ? 0 : left < right ? -1 : 1;
	if (typeof left === "string" && typeof right === "string") return left === right ? 0 : left < right ? -1 : 1;
	return null;
}
function filterRows(rows, where) {
	if (where === undefined) return rows;
	if (!isRecord(where)) throw contentError("where must be an object");
	const tests = [];
	for (const [field, condition] of Object.entries(where)) {
		if (!IDENT_RE.test(field)) throw contentError('cannot filter by "' + field + '": invalid field');
		if (condition === null || typeof condition === "string" || typeof condition === "number" || typeof condition === "boolean") {
			const wanted = condition;
			tests.push((row) => {
				const value = fieldValue(row, field);
				return wanted === null ? value === null || value === undefined : value === wanted;
			});
			continue;
		}
		if (Array.isArray(condition)) {
			if (condition.length === 0 || condition.some((item) => typeof item !== "string" && typeof item !== "number" && typeof item !== "boolean")) {
				throw contentError('filter values for "' + field + '" must be a non-empty array of scalars');
			}
			const wanted = condition;
			tests.push((row) => wanted.includes(fieldValue(row, field)));
			continue;
		}
		if (isRecord(condition)) {
			const bounds = {};
			for (const [operator, value] of Object.entries(condition)) {
				if (operator !== "gt" && operator !== "gte" && operator !== "lt" && operator !== "lte") {
					throw contentError('filter operator "' + operator + '" for "' + field + '" must be gt, gte, lt or lte');
				}
				if (value !== undefined) {
					if (typeof value !== "string" && typeof value !== "number") {
						throw contentError('filter bound "' + operator + '" for "' + field + '" must be a string or number');
					}
					bounds[operator] = value;
				}
			}
			if (Object.keys(bounds).length === 0) throw contentError('range filter for "' + field + '" needs a bound');
			tests.push((row) => {
				const value = fieldValue(row, field);
				if (typeof value !== "string" && typeof value !== "number") return false;
				for (const operator of ["gt", "gte", "lt", "lte"]) {
					const bound = bounds[operator];
					if (bound === undefined) continue;
					const compared = compareScalars(value, bound);
					if (compared === null) return false;
					if (operator === "gt" && !(compared > 0)) return false;
					if (operator === "gte" && !(compared >= 0)) return false;
					if (operator === "lt" && !(compared < 0)) return false;
					if (operator === "lte" && !(compared <= 0)) return false;
				}
				return true;
			});
			continue;
		}
		throw contentError('invalid filter for "' + field + '"');
	}
	return rows.filter((row) => tests.every((test) => test(row)));
}
const SYSTEM_ORDER = {
	published_at: "publishedAt",
	publishedAt: "publishedAt",
	created_at: "createdAt",
	createdAt: "createdAt",
	updated_at: "updatedAt",
	updatedAt: "updatedAt",
	slug: "slug",
	locale: "locale",
};
function orderOf(orderBy) {
	if (orderBy === undefined) return { field: "createdAt", direction: "desc" };
	if (!isRecord(orderBy)) throw contentError("orderBy must be an object");
	const entries = Object.entries(orderBy);
	if (entries.length === 0) return { field: "createdAt", direction: "desc" };
	if (entries.length > 1) throw contentError("orderBy takes exactly one field");
	const [field, direction] = entries[0];
	if (direction !== "asc" && direction !== "desc") throw contentError('orderBy "' + field + '" must be "asc" or "desc"');
	if (Object.prototype.hasOwnProperty.call(SYSTEM_ORDER, field)) return { field: SYSTEM_ORDER[field], direction };
	if (!IDENT_RE.test(field)) throw contentError('cannot order by "' + field + '": invalid field');
	return { field, direction };
}
function rowValue(row, field) {
	if (field === "publishedAt") return row.publishedAt;
	if (field === "createdAt") return row.createdAt !== null ? row.createdAt : row.publishedAt;
	if (field === "updatedAt") return row.updatedAt;
	if (field === "slug") return row.slug;
	if (field === "locale") return row.locale;
	const value = fieldValue(row, field);
	return value === undefined ? null : value;
}
function compareNullable(left, right) {
	const leftNull = left === null || left === undefined;
	const rightNull = right === null || right === undefined;
	if (leftNull || rightNull) return leftNull && rightNull ? 0 : leftNull ? -1 : 1;
	if (typeof left === "number" && typeof right === "number") return left === right ? 0 : left < right ? -1 : 1;
	if (typeof left === "boolean" && typeof right === "boolean") return Number(left) - Number(right);
	const a = String(left);
	const b = String(right);
	return a === b ? 0 : a < b ? -1 : 1;
}
function compareRows(left, right, order) {
	const compared = compareNullable(rowValue(left, order.field), rowValue(right, order.field));
	if (compared !== 0) return order.direction === "asc" ? compared : -compared;
	if (left.id === right.id) return 0;
	return (left.id < right.id ? -1 : 1) * (order.direction === "asc" ? 1 : -1);
}
function toBase64(value) {
	const bytes = new TextEncoder().encode(value);
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).split("+").join("-").split("/").join("_").replace(/=+$/, "");
}
function fromBase64(value) {
	let normalized = value.split("-").join("+").split("_").join("/");
	while (normalized.length % 4) normalized += "=";
	const binary = atob(normalized);
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
	return new TextDecoder().decode(bytes);
}
function encodeCursor(order, row) {
	return toBase64(JSON.stringify({ version: 1, field: order.field, direction: order.direction, value: rowValue(row, order.field), id: row.id }));
}
function decodeCursor(cursor, order) {
	if (typeof cursor !== "string" || cursor.length === 0 || cursor.length > 4096) throw contentError("Invalid pagination cursor");
	let parsed;
	try {
		parsed = JSON.parse(fromBase64(cursor));
	} catch {
		throw contentError("Invalid pagination cursor");
	}
	if (
		!isRecord(parsed) ||
		parsed.version !== 1 ||
		parsed.field !== order.field ||
		parsed.direction !== order.direction ||
		typeof parsed.id !== "string"
	) {
		throw contentError("Invalid pagination cursor");
	}
	const value = parsed.value;
	if (!(value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean")) {
		throw contentError("Invalid pagination cursor");
	}
	return { value, id: parsed.id };
}
function afterCursor(row, order, cursor) {
	const compared = compareNullable(rowValue(row, order.field), cursor.value);
	if (compared !== 0) return order.direction === "asc" ? compared > 0 : compared < 0;
	if (row.id === cursor.id) return false;
	return order.direction === "asc" ? row.id > cursor.id : row.id < cursor.id;
}
function envelope(row) {
	return { id: row.id, slug: row.slug, locale: row.locale, translationGroup: row.translationGroup, data: clone(row.data) };
}
function checkLimit(value) {
	if (value === undefined) return 50;
	if (!Number.isInteger(value) || value < 1 || value > 100) throw contentError("limit must be an integer from 1 to 100");
	return value;
}
export default async function engine(request) {
	let call;
	try {
		call = await request.json();
	} catch {
		return fail("invalid JSON body");
	}
	if (!isRecord(call) || typeof call.fn !== "string") return fail("unknown function");
	const args = isRecord(call.args) ? call.args : {};
	try {
		switch (call.fn) {
			case "site": {
				const wanted = args.menus === undefined ? [] : args.menus;
				const menus = isRecord(fixture.menus) ? fixture.menus : {};
				const names = wanted === "all" ? Object.keys(menus) : Array.isArray(wanted) ? wanted : [];
				return json({
					settings: clone(fixture.settings === undefined ? {} : fixture.settings),
					menus: Object.fromEntries(names.map((name) => [name, menus[name] === undefined ? null : menus[name]])),
					locales: siteConfig.locales,
					defaultLocale: siteConfig.defaultLocale,
				});
			}
			case "entries": {
				const locale = resolveLocale(args.locale, siteConfig);
				const collection = checkCollection(args.collection);
				const limit = checkLimit(args.limit);
				if (args.offset !== undefined && (!Number.isInteger(args.offset) || args.offset < 0)) {
					throw contentError("offset must be a non-negative integer");
				}
				if (args.cursor !== undefined && typeof args.cursor !== "string") {
					throw contentError("cursor must be a string from a previous nextCursor");
				}
				if (args.cursor !== undefined && args.offset !== undefined) throw contentError("cursor and offset cannot be combined");
				const order = orderOf(args.orderBy);
				const cursor = args.cursor !== undefined ? decodeCursor(args.cursor, order) : null;
				let rows = published(collectionEntries(collection)).filter((row) => row.locale === locale);
				rows = filterRows(rows, args.where);
				rows = rows.slice().sort((left, right) => compareRows(left, right, order));
				if (cursor) rows = rows.filter((row) => afterCursor(row, order, cursor));
				const start = args.offset === undefined ? 0 : args.offset;
				const page = rows.slice(start, start + limit);
				const hasMore = rows.length > start + limit;
				const nextCursor = hasMore && page.length > 0 ? encodeCursor(order, page[page.length - 1]) : null;
				return json({ entries: page.map(envelope), nextCursor, hasMore, locale });
			}
			case "entry": {
				const locale = resolveLocale(args.locale, siteConfig);
				const collection = checkCollection(args.collection);
				if (typeof args.slug !== "string" || args.slug.trim() === "" || args.slug.length > 512) {
					throw contentError("slug is required");
				}
				const row = published(collectionEntries(collection)).find((item) => item.locale === locale && item.slug === args.slug);
				return json({ entry: row ? envelope(row) : null, locale });
			}
			case "translations": {
				const collection = checkCollection(args.collection);
				if (typeof args.id !== "string" || args.id.trim() === "") throw contentError("id is required");
				const rows = published(collectionEntries(collection));
				let source = rows.find((item) => item.id === args.id) || null;
				if (!source) {
					const wantedLocales = [siteConfig.defaultLocale, ...siteConfig.locales];
					for (const locale of wantedLocales) {
						const found = rows.find((item) => item.locale === locale && item.slug === args.id);
						if (found) {
							source = found;
							break;
						}
					}
				}
				if (!source) return json({ translationGroup: null, translations: [] });
				const group = source.translationGroup || source.id;
				const translations = rows
					.filter((item) => item.translationGroup === group)
					.map((item) => ({ id: item.id, locale: item.locale, slug: item.slug }))
					.sort((left, right) => {
						if (left.locale !== right.locale) return left.locale < right.locale ? -1 : 1;
						if (left.id === right.id) return 0;
						return left.id < right.id ? -1 : 1;
					});
				return json({ translationGroup: group, translations });
			}
			default:
				return fail("unknown function");
		}
	} catch (error) {
		const status = error && error.isContentError ? error.status : 500;
		return fail(error instanceof Error ? error.message : String(error), status);
	}
}
`;

/** A dev server with no snapshot still boots; its first content read says why it cannot answer. */
const UNCONFIGURED = `
export default async function engine() {
	throw new Error("The development content reader has no content source: set WH_REVIEW_SNAPSHOT to the review's JSON snapshot or WH_PLATFORM_CONTENT_URL to the platform content route before starting the dev server.");
}
`;

/**
 * The development reader that asks the platform content route for each call of the front's
 * declared contract.
 *
 * The route is reached through the tenant gateway, which asserts this tenant and the site; the
 * module carries only the non-secret site id, repository and contract the request is pinned to.
 * Nothing is cached here: the route reads the site's live published EmDash content, so a CMS edit
 * or a fresh reload is answered on the next call.
 */
export function platformSource(input: { url: string; siteId: string; repository: string; contract?: string }): string {
	const contract = input.contract ?? "content-v1";
	return `/* WH_DEV_PLATFORM_MARKER */
const url = ${JSON.stringify(input.url)};
const siteId = ${JSON.stringify(input.siteId)};
const repository = ${JSON.stringify(input.repository)};
const contract = ${JSON.stringify(contract)};
export default async function engine(request) {
	const call = await request.json();
	const response = await fetch(url, {
		method: "POST",
		headers: { "content-type": "application/json", accept: "application/json" },
		body: JSON.stringify({ siteId, repository, contract, fn: call?.fn, args: call?.args ?? {} }),
	});
	if (!response.ok) {
		const detail = (await response.text().catch(() => "")).slice(0, 300);
		throw new Error(\`\${contract} \${call?.fn ?? "?"}: \${response.status} \${detail}\`);
	}
	return response;
}
`;
}

/**
 * A snapshot that cannot be read yet (the workspace writes content after it starts the server)
 * still has to boot and still has to say why in one sentence, so the reader is served with the
 * sentence rather than the module load failing: a request sees the reason, not a stack trace.
 */
const FAILURE = (message: string) => `
const message = ${JSON.stringify(message)};
export default async function engine() {
	const error = new Error(message);
	error.stack = message;
	throw error;
}
`;

/** Read and parse the review's snapshot, naming the path in the one sentence a failure shows. */
function readSnapshot(path: string): unknown {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : "";
		const reason = code === "ENOENT" ? "the file does not exist yet (ENOENT: no such file or directory)" : error instanceof Error ? error.message : String(error);
		throw new Error(`The development content reader cannot read the review snapshot at ${path}: ${reason}`);
	}
}

function fixtureSource(snapshot: unknown, contract: string): string {
	return `/* WH_DEV_FIXTURE_MARKER */\nconst fixture = ${JSON.stringify(snapshot)};\n${contract === "content-v2" ? READER_V2 : READER}`;
}

/**
 * The paths a development server refuses before anything else can answer them.
 *
 * A review is drawn by an `astro dev` whose root *is* the revision's own snapshot, and the review's
 * content is written to `.review/content.json` inside that root. Vite serves a file under its root
 * by URL when it is asked for one, and nothing in its defaults treats a dot directory as private.
 * So the dev server is the one process standing between the snapshot on disk and any HTTP client
 * that can reach the port, and this is where that process says no: the review is the owner's
 * unpublished words, and a request for it is a request for a file, never for a page.
 *
 * The rule is by *segment*, because `/blog/.env` is the same leak as `/.env`; on every decoded form
 * of the path, because `/%2e%65nv` is the same request as `/.env`; and it covers `node_modules`
 * (dependency source and manifests, which never belong to a rendered page) and a Windows-style
 * path (`\` separators, a drive letter), which no route serves and some clients send.
 *
 * One `node_modules` path is not refused: Vite's pre-bundled dependency output,
 * `/node_modules/.vite/deps/…`. The browser is *meant* to fetch it — `src/designs/_shared/
 * motion-kit.ts` imports `gsap` and `lenis` and Vite rewrites those imports to those URLs — and it
 * is generated code, not the snapshot's own files. Refusing it took the animation off a review of a
 * design that uses motion (measured). The allowance is exactly that prefix: `node_modules` anywhere
 * else, a `.vite` path outside `deps`, and the `deps` directory itself are all still refused.
 *
 * It lives in this file rather than beside it because `astro.config.mjs` imports this one, and a
 * second local module in the config's own graph makes Astro load the config through Vite's module
 * runner — which is closed by the time `astro:build:done` runs, so the content-contract hook's
 * `import("node:fs/promises")` then fails and the build exits non-zero. It imports nothing, so the
 * unit test beside the check script holds the same predicate the server applies, not a copy.
 */

/** Every form of a URL path, decoded as far as it will go: an encoded dot is still a dot. */
function forms(path: string): string[] | null {
	const seen = [path];
	let current = path;
	for (let round = 0; round < 3; round += 1) {
		let next: string;
		try {
			next = decodeURIComponent(current);
		} catch {
			// A path that cannot be decoded cannot be shown to be safe, and is refused as such.
			return null;
		}
		if (seen.includes(next)) break;
		seen.push(next);
		current = next;
	}
	return seen;
}

/**
 * A path's segments, with Vite's pre-bundled dependency output taken out: the one dot-led
 * `node_modules` path the browser is meant to fetch, and the reason this rule cannot simply refuse
 * every dot-led segment. A `node_modules` segment must be followed by `.vite`, then `deps`, then a
 * file for that to apply; anything else keeps its segments and is refused below.
 */
function segmentsOutsideViteDeps(form: string): string[] {
	/* `public/.well-known/` is a path a site really serves — `security.txt`, the app-association
	   files a phone reads — so a leading `.well-known` is a route, not one of the snapshot's own
	   dotfiles. Only the leading one, and only that name: a dot-led segment anywhere else is still
	   the review, the clone or an environment file. */
	const route = form.replace(/^\/?\.well-known(?=\/|$)/, "");
	const segments = route.split("/");
	const kept: string[] = [];
	for (let index = 0; index < segments.length; index += 1) {
		const bundled =
			segments[index] === "node_modules" && segments[index + 1] === ".vite" && segments[index + 2] === "deps" && (segments[index + 3] ?? "") !== "";
		if (bundled) {
			index += 2;
			continue;
		}
		kept.push(segments[index]!);
	}
	return kept;
}

/**
 * One filesystem root a `/@fs/` module URL may name, and which bookkeeping rules apply inside it.
 *
 * `snapshot` is the revision snapshot (or the working checkout); `deps_node_modules` is the
 * snapshot's resolved dependency tree; `deps_root` is the tenant's `agent-node-modules` directory
 * when the dependency tree is a sibling of the snapshots. These mirror the workspace's own preview
 * boundary (`_allowed_fs_roots` / `_dependency_relative_refused`): the browser needs Vite's module
 * graph through `/@fs/`, and a review's own `.review`, `.git` or dependency bookkeeping must stay
 * refused even when it lives beneath an allowed root.
 */
export type PreviewRoot = { path: string; kind: "snapshot" | "deps_root" | "deps_node_modules" };

const BOOKKEEPING_NAMES = new Set([".review", ".git", ".astro", ".wix", ".wrangler", ".cache", "_live", "revision.json"]);

function reservedSegment(segment: string): boolean {
	return BOOKKEEPING_NAMES.has(segment) || segment.startsWith(".env") || segment.endsWith(".log");
}

/** The roots this dev server may serve `/@fs/` URLs from, derived from its own working tree. */
export function devPreviewRoots(base: string = process.cwd()): PreviewRoot[] {
	const roots: PreviewRoot[] = [];
	const seen = new Set<string>();
	const add = (path: string, kind: PreviewRoot["kind"]) => {
		const normalized = resolve(path).replace(/\/+$/, "");
		if (!normalized || normalized === "/" || seen.has(normalized)) return;
		seen.add(normalized);
		roots.push({ path: normalized, kind });
	};
	add(base, "snapshot");
	try {
		add(realpathSync(base), "snapshot");
	} catch {
		// A base that does not exist has no resolved spelling; the lexical root still applies.
	}
	const modules = resolve(base, "node_modules");
	if (existsSync(modules)) {
		let real = modules;
		try {
			real = realpathSync(modules);
		} catch {
			// Keep the lexical path if the link cannot be resolved.
		}
		add(modules, "deps_node_modules");
		if (real !== modules) add(real, "deps_node_modules");
		/* The tenant's dependency directory is a sibling of `agent-revisions`, never an arbitrary
		   parent such as a home directory: only that named directory is added as a root. */
		const parent = dirname(real);
		if (basename(parent) === "agent-node-modules" && parent !== "/" && !parent.startsWith(resolve(base) + "/")) {
			add(parent, "deps_root");
			try {
				add(realpathSync(parent), "deps_root");
			} catch {
				// The real node_modules path above already grants the dependency files.
			}
		}
	}
	return roots.sort((left, right) => right.path.length - left.path.length);
}

function insideRoot(path: string, root: string): boolean {
	return path === root || path.startsWith(`${root}/`);
}

/** Whether the relative path inside an allowed root is still a refused bookkeeping/dot path. */
function refusesRootRelative(relative: string, kind: PreviewRoot["kind"]): boolean {
	const parts = relative ? relative.split("/") : [];
	let index = 0;
	let inDependencies = kind === "deps_node_modules";
	if (kind === "snapshot") {
		if (parts[0] === "node_modules") {
			inDependencies = true;
			index = 1;
		}
	} else if (kind === "deps_root") {
		if (parts[0] === "node_modules" || parts[0] === ".vite") {
			inDependencies = true;
			index = 1;
		} else {
			return true;
		}
	}
	for (let at = index; at < parts.length; at += 1) {
		const segment = parts[at]!;
		if (segment === "." || segment === ".." || segment === "") return true;
		if (reservedSegment(segment)) return true;
		if (segment === "node_modules") {
			if (!inDependencies) return true;
			continue;
		}
		if (segment === ".vite") {
			if (!inDependencies) return true;
			continue;
		}
		if (segment.startsWith(".")) {
			if (kind === "snapshot" && at === 0 && !inDependencies && segment === ".well-known") continue;
			return true;
		}
	}
	return false;
}

/** Whether an `/@fs/` request target is outside every root or inside refused bookkeeping. */
function refusesFsPath(form: string, roots: readonly PreviewRoot[]): boolean {
	if (!form.startsWith("/@fs/")) return true;
	const target = form.slice("/@fs".length);
	if (!target.startsWith("/") || target.startsWith("//") || target.includes("//")) return true;
	const segments = target.split("/").filter(Boolean);
	if (segments.length === 0 || segments.some((segment) => segment === "." || segment === "..")) return true;
	const normalized = `/${segments.join("/")}`;
	let matched: { root: PreviewRoot; relative: string } | null = null;
	for (const root of roots) {
		if (!insideRoot(normalized, root.path)) continue;
		matched = { root, relative: normalized.slice(root.path.length).replace(/^\/+/, "") };
		break;
	}
	if (!matched || refusesRootRelative(matched.relative, matched.root.kind)) return true;
	/* On disk, a symlink inside an allowed root must not lead back out of every allowed root. */
	if (existsSync(normalized)) {
		let real: string;
		try {
			real = realpathSync(normalized);
		} catch {
			return true;
		}
		if (!roots.some((root) => insideRoot(real, root.path))) return true;
	}
	return false;
}

/** Whether a request URL names a path the development server must refuse (404, no body). */
export function refusesDevRequest(rawUrl: string | undefined | null, roots: readonly PreviewRoot[] = []): boolean {
	if (!rawUrl) return false;
	// Only the path is the question: a dot-led *segment* after `?` or `#` is a query value.
	const path = rawUrl.split(/[?#]/)[0] ?? "";
	const decoded = forms(path);
	if (!decoded) return true;
	return decoded.some((form) => {
		// A backslash separates path segments for a Windows client and is never part of a URL path.
		if (form.includes("\\")) return true;
		// `C:/srv/site/.env` is a filesystem path, not a route.
		if (/^\/?[A-Za-z]:(\/|\\|$)/.test(form)) return true;
		if (form === "/@fs" || form.startsWith("/@fs/")) return refusesFsPath(form, roots);
		return segmentsOutsideViteDeps(form).some((segment) => segment.startsWith(".") || segment === "node_modules");
	});
}

export default function devContent(contract: string): AstroIntegration {
	return {
		name: "wh-dev-content",
		hooks: {
			"astro:config:setup": ({ command, updateConfig, logger }) => {
				// The only condition: a build has the engine attached and must have no reader at all.
				if (command !== "dev") return;
				const snapshot = process.env.WH_REVIEW_SNAPSHOT;
				const platformUrl = process.env.WH_PLATFORM_CONTENT_URL;
				const platformSiteId = process.env.WH_PLATFORM_SITE_ID ?? "";
				const platformRepository = process.env.WH_PLATFORM_SITE_REPO ?? "";
				logger.info(
					platformUrl
						? `development content (${contract}) from ${platformUrl}`
						: snapshot
							? `development content (${contract}) from ${snapshot}`
							: `development content (${contract}): WH_REVIEW_SNAPSHOT is not set`,
				);
				updateConfig({
					vite: {
						plugins: [
							{
								name: "wh-dev-content:virtual",
								resolveId(id) {
									return id === VIRTUAL ? RESOLVED : undefined;
								},
								load(id) {
									if (id !== RESOLVED) return undefined;
									// Read on every module load, so an invalidated module gets the snapshot as it
									// is now: the file can appear, or change, long after this server started.
									if (platformUrl) {
										if (!platformSiteId || !platformRepository) {
											return FAILURE(
												"The platform development content reader has no site id or repository: WH_PLATFORM_SITE_ID and WH_PLATFORM_SITE_REPO must be set.",
											);
										}
										return platformSource({ url: platformUrl, siteId: platformSiteId, repository: platformRepository, contract });
									}
									if (!snapshot) return UNCONFIGURED;
									try {
										return fixtureSource(readSnapshot(snapshot), contract);
									} catch (error) {
										return FAILURE(error instanceof Error ? error.message : String(error));
									}
								},
							},
							{
								// The snapshot is written outside the project and usually after this server
								// starts, so nothing would ever re-run `load`. Watch it and, on a change of
								// that exact path, invalidate the module and reload the page: the workspace
								// freezes a review's content while the dev server is already running.
								name: "wh-dev-content:watch-snapshot",
								configureServer(server) {
									if (!snapshot || platformUrl) return;
									const file = resolve(snapshot);
									/* chokidar never reports a path it was pointed at before it existed, and it
									   cannot watch a directory that is not there. The snapshot usually arrives late,
									   and its parent can arrive late with it (a `.review` directory a fresh
									   checkout does not have yet), so watch the nearest ancestor that exists now
									   and the file itself once it exists. The exact-path filter in `reload` is what
									   keeps everything else that ancestor reports out. */
									const watched = new Set<string>();
									const watch = (path: string) => {
										if (watched.has(path)) return;
										watched.add(path);
										server.watcher.add(path);
									};
									const arm = () => {
										let directory = dirname(file);
										for (;;) {
											if (existsSync(directory)) {
												watch(directory);
												break;
											}
											const parent = dirname(directory);
											if (parent === directory) break;
											directory = parent;
										}
										if (existsSync(file)) watch(file);
									};
									arm();
									const reload = (changed: string) => {
										if (resolve(changed) !== file) return;
										// The file (or the last missing directory) exists from this event on: watch it
										// itself too, so later changes are seen even if the ancestor stops reporting.
										arm();
										// A hard invalidation drops the transform result and the SSR module, so
										// the next request re-runs `load` above and reads the file again.
										for (const environment of Object.values(server.environments)) {
											const stale = environment.moduleGraph.getModuleById(RESOLVED);
											if (stale) environment.moduleGraph.invalidateModule(stale);
										}
										server.ws.send({ type: "full-reload" });
										logger.info(`development content: ${file} changed, reloaded`);
									};
									server.watcher.on("add", reload);
									server.watcher.on("change", reload);
									server.httpServer?.once("close", () => {
										server.watcher.off("add", reload);
										server.watcher.off("change", reload);
									});
								},
							},
							{
								/* A review's root is the revision snapshot, and the review's content is
								   written *inside* it (`.review/content.json`): the owner's unpublished
								   words, one HTTP request away from any client that can reach this port,
								   because Vite serves a file under its root by URL when asked for one.
								   Nothing on a page is ever a dot-led segment, a `node_modules` segment or
								   a Windows path — except Vite's pre-bundled dependency output, which is
								   generated code the browser must be able to fetch — so this refuses
								   those before Vite's own static and file serving can answer, with 404
								   and no body — not a directory listing, not a file, and not a sentence
								   that confirms the path exists. `enforce: "pre"` keeps this ahead of the
								   server's own middlewares, which are installed after every
								   configureServer hook returns. */
								name: "wh-dev-content:deny-files",
								enforce: "pre",
								configureServer(server) {
									const roots = devPreviewRoots();
									server.middlewares.use((req, res, next) => {
										if (!refusesDevRequest(req.url, roots)) return next();
										res.statusCode = 404;
										res.end();
									});
								},
							},
							{
								// Vite serves any resolved module source by URL
								// (`/@id/__x00__virtual:wh-review-content` answers 200 with the whole
								// snapshot in it). The development reader must never be browser-visible,
								// so the dev server refuses its own module id before Vite's middlewares.
								name: "wh-dev-content:deny-source",
								configureServer(server) {
									server.middlewares.use((req, res, next) => {
										const url = decodeURIComponent(req.url ?? "");
										if (url.includes(VIRTUAL)) {
											res.statusCode = 404;
											res.end("Not found");
											return;
										}
										next();
									});
								},
							},
						],
					},
				});
			},
		},
	};
}
