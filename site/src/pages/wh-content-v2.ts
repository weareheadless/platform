/**
 * The content contract, version 2: version 1's answers, plus locale-aware reads, field
 * filters, ordering and cursor pagination for the structured collections an external
 * pipeline writes into a site (listings, places, signals, lists, datasets).
 *
 * Version 1 never changes meaning: this is its own version beside it, and a front names
 * the one it reads (its manifest's `contract`). Only the composed Worker calls either
 * contract, in process; neither is reachable from outside (compose/main.mjs).
 *
 * Published content only, plain JSON: what any visitor already sees. Import contract and
 * field-by-field notes: docs/CONTENT-V2.md.
 */
import type { APIRoute } from "astro";
import { ContentRepository, getEmDashCollection, getEmDashEntry, getMenu, getMenus, getSiteSettings, getTranslations, SchemaRegistry } from "emdash";

export const prerender = false;

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

/** The largest page a caller may ask for. */
const MAX_LIMIT = 100;
/** Sort keys that need no per-collection lookup: EmDash's system columns. */
const SYSTEM_ORDER = new Set(["publishedAt", "createdAt", "updatedAt", "slug", "locale", "published_at", "created_at", "updated_at"]);

/** An entry as plain data: what the front renders, without EmDash's editing helpers. */
function plain(entry: { id: string; data: Record<string, unknown> } | null | undefined) {
	if (!entry) return null;
	return { id: entry.id, data: JSON.parse(JSON.stringify(entry.data)) as Record<string, unknown> };
}

/**
 * A filter value, as `getEmDashCollection` accepts it: a scalar for equality, an array
 * for IN, an object of bounds for a range.
 */
type Condition = string | number | boolean | (string | number | boolean)[] | { gt?: string | number; gte?: string | number; lt?: string | number; lte?: string | number };
type Where = Record<string, Condition>;
type Order = Record<string, "asc" | "desc">;

type Call =
	/** Settings and the named menus, in `locale`; menus "all" = every menu of the site. */
	| { fn: "site"; args: { menus?: string[] | "all"; locale?: string } }
	/** One entry by slug; a missing translation answers the fallback locale and says which. */
	| { fn: "entry"; args: { collection: string; slug: string; locale?: string } }
	/** A filtered, ordered page of entries; `cursor` walks to the next page. */
	| { fn: "entries"; args: { collection: string; locale?: string; where?: Where; orderBy?: Order; limit?: number; cursor?: string } }
	/** How many entries match, counted in the database rather than by paging. */
	| { fn: "count"; args: { collection: string; locale?: string; where?: Where } };

export const POST: APIRoute = async ({ request }) => {
	let call: Call;
	try {
		call = (await request.json()) as Call;
	} catch {
		return json({ error: "invalid JSON body" }, 400);
	}
	if (!call || typeof call !== "object" || typeof call.fn !== "string") return json({ error: "unknown function" }, 400);

	try {
		switch (call.fn) {
			case "site": return await site(call.args ?? {});
			case "entry": return await entry(call.args);
			case "entries": return await entries(call.args);
			case "count": return await count(call.args);
			default: return json({ error: "unknown function" }, 400);
		}
	} catch (error) {
		// An unknown collection, field, filter value or cursor is the caller's mistake.
		return json({ error: error instanceof Error ? error.message : String(error) }, 400);
	}
};

async function site(args: { menus?: string[] | "all"; locale?: string }) {
	const wanted = args.menus ?? [];
	const names = wanted === "all" ? (await getMenus({ locale: args.locale })).map((menu) => menu.name) : wanted;
	const options = args.locale ? { locale: args.locale } : {};
	const [settings, ...menus] = await Promise.all([
		getSiteSettings(),
		...names.map((name) => getMenu(name, options).catch(() => null)),
	]);
	return json({
		settings: JSON.parse(JSON.stringify(settings ?? {})),
		menus: Object.fromEntries(names.map((name, index) => [name, menus[index] == null ? null : JSON.parse(JSON.stringify(menus[index]))])),
		locale: args.locale ?? null,
	});
}

/**
 * One entry. A requested locale with no published row answers the fallback and names it in
 * `fallbackLocale`; `translations` lists every published variant so a caller can emit
 * hreflang, the entry it just read included.
 *
 * The row's database id (`data.id`) is the ULID that identifies the translation group.
 * The entry's public id may carry a locale prefix (`es/foo`); getTranslations resolves by
 * either, but reading `data.id` keeps it independent of the prefixing rule.
 */
async function entry(args: { collection: string; slug: string; locale?: string }) {
	const { collection, slug, locale } = args;
	if (!isName(collection)) return json({ error: "collection is required" }, 400);
	if (!slug || typeof slug !== "string") return json({ error: "slug is required" }, 400);

	const { entry: found, error, fallbackLocale } = await getEmDashEntry(collection as never, slug, locale ? { locale } : undefined);
	if (error) return json({ error: String(error) }, 400);
	if (!found) return json({ entry: null, fallbackLocale: null, translations: [] });

	const data = found.data as Record<string, unknown>;
	const id = typeof data.id === "string" ? data.id : found.id;
	const { translations } = await getTranslations(collection, id);
	return json({
		entry: plain(found as never),
		fallbackLocale: fallbackLocale ?? null,
		translations: (translations ?? []).filter((variant) => variant.status === "published").map((variant) => ({ locale: variant.locale, slug: variant.slug })),
	});
}

async function entries(args: { collection: string; locale?: string; where?: Where; orderBy?: Order; limit?: number; cursor?: string }) {
	const { collection, locale, where, orderBy, cursor } = args;
	if (!isName(collection)) return json({ error: "collection is required" }, 400);
	if (args.limit !== undefined && (!Number.isFinite(args.limit) || args.limit < 1)) return json({ error: `limit must be 1..${MAX_LIMIT}` }, 400);
	if (cursor !== undefined && typeof cursor !== "string") return json({ error: "cursor must be a string from a previous nextCursor" }, 400);
	await assertQueryable(collection, where, orderBy);

	const { entries: found, error, nextCursor } = await getEmDashCollection(collection as never, {
		...(args.limit ? { limit: Math.min(Math.trunc(args.limit), MAX_LIMIT) } : {}),
		...(cursor ? { cursor } : {}),
		...(where && Object.keys(where).length ? { where } : {}),
		...(orderBy && Object.keys(orderBy).length ? { orderBy } : {}),
		...(locale ? { locale } : {}),
	} as never);
	if (error) return json({ error: String(error) }, 400);
	return json({ entries: ((found ?? []) as never[]).map((one) => plain(one)), nextCursor: nextCursor ?? null, locale: locale ?? null });
}

/**
 * Count matching entries without paging them. getEmDashCollection reports no total, so this
 * counts through the content repository the REST list route uses: one COUNT over the same
 * filters, not a full read.
 */
async function count(args: { collection: string; locale?: string; where?: Where }) {
	const { collection, locale, where } = args;
	if (!isName(collection)) return json({ error: "collection is required" }, 400);
	await assertQueryable(collection, where);

	const db = await database();
	const total = await new ContentRepository(db).count(collection, {
		status: "published",
		...(locale ? { locale } : {}),
		// The repository speaks {in: [...]}; the contract speaks an array for IN.
		...(where && Object.keys(where).length ? { fieldFilters: Object.fromEntries(Object.entries(where).map(([field, value]) => [field, Array.isArray(value) ? { in: value } : value])) as never } : {}),
	} as never);
	return json({ count: total, locale: locale ?? null });
}

const isName = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 63;

/**
 * Reject what the database would answer wrongly or not at all: an unknown collection, a
 * field that is not indexed, or a direction other than asc/desc. EmDash serves `where` and
 * `orderBy` only from indexed fields, and an unknown one would answer unfiltered.
 */
async function assertQueryable(collection: string, where?: Where, orderBy?: Order) {
	const registry = new SchemaRegistry(await database());
	const info = await registry.getCollectionWithFields(collection).catch(() => null);
	if (!info) throw new Error(`unknown collection: ${collection}`);
	const indexed = new Set((info.fields ?? []).filter((field) => field.indexed).map((field) => field.slug));
	const known = (key: string) => SYSTEM_ORDER.has(key) || indexed.has(key);
	for (const key of Object.keys(where ?? {})) if (!known(key)) throw new Error(`cannot filter "${collection}" by "${key}": unknown or not indexed`);
	for (const [key, direction] of Object.entries(orderBy ?? {})) {
		if (!known(key)) throw new Error(`cannot order "${collection}" by "${key}": unknown or not indexed`);
		if (direction !== "asc" && direction !== "desc") throw new Error(`orderBy "${key}" must be "asc" or "desc"`);
	}
}

/** The database the request is already using (EmDash caches one per isolate). */
async function database() {
	const { getDb } = await import("emdash/runtime");
	return (await getDb()) as never;
}
