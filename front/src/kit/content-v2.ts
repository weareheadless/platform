/**
 * The front's door to content contract v2 (locale-aware reads, filters, ordering, pages) and
 * the v2 shapes a design works with. Nothing here changes how an existing page renders: the
 * kit's own "emdash" export still reads v1, so a design that wants structured, bilingual
 * collections asks for this module explicitly.
 *
 * The engine is attached to this Worker in process; no request goes over the network.
 */
const ENGINE = Symbol.for("weareheadless:engine");
type EngineFetch = (request: Request) => Promise<Response>;

/** Call content contract v2 on the engine beside this Worker. */
export async function v2<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
	const engine = (globalThis as Record<symbol, EngineFetch | undefined>)[ENGINE];
	if (!engine) throw new Error("The engine is not attached to this Worker");
	const response = await engine(new Request("https://engine.internal/wh-content-v2", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fn, args }) }));
	if (!response.ok) throw new Error(`content v2 ${fn}: ${response.status} ${await response.text()}`);
	return (await response.json()) as T;
}

/** A filter value the contract accepts: equality, IN, or a range. */
export type Condition = string | number | boolean | (string | number | boolean)[] | { gt?: string | number; gte?: string | number; lt?: string | number; lte?: string | number };
export type Where = Record<string, Condition>;
export type Order = Record<string, "asc" | "desc">;

export type V2Entry<T = Record<string, unknown>> = { id: string; data: T };
/** Every published variant of an entry, the one just read included, for hreflang links. */
export type V2Translation = { locale: string; slug: string };
export type V2EntryResult<T = Record<string, unknown>> = { entry: V2Entry<T> | null; fallbackLocale: string | null; translations: V2Translation[] };
export type V2Page<T = Record<string, unknown>> = { entries: V2Entry<T>[]; nextCursor: string | null; locale: string | null };
export type V2Site = { settings: Record<string, unknown>; menus: Record<string, unknown>; locale: string | null };

/** The site's settings and every menu, in one locale. */
export function site(locale?: string): Promise<V2Site> {
	return v2<V2Site>("site", { menus: "all", ...(locale ? { locale } : {}) });
}

/** One entry by slug; a missing translation answers the fallback and names it. */
export function entry<T = Record<string, unknown>>(collection: string, slug: string, locale?: string): Promise<V2EntryResult<T>> {
	return v2<V2EntryResult<T>>("entry", { collection, slug, ...(locale ? { locale } : {}) });
}

/** One page of entries, filtered and ordered; pass `nextCursor` back as `cursor` for more. */
export function entries<T = Record<string, unknown>>(collection: string, options: { locale?: string; where?: Where; orderBy?: Order; limit?: number; cursor?: string } = {}): Promise<V2Page<T>> {
	return v2<V2Page<T>>("entries", { collection, ...options });
}

/** How many entries match, counted in the database. */
export async function count(collection: string, options: { locale?: string; where?: Where } = {}): Promise<number> {
	return (await v2<{ count: number }>("count", { collection, ...options })).count;
}

/**
 * Whether this Worker's engine serves v2. A front is only paired with an engine whose
 * release lists the contract (packages/sites/src/release.ts), so this is a guard for a
 * design that runs before the engine attaches, not a version probe.
 */
export function attached(): boolean {
	return (globalThis as Record<symbol, EngineFetch | undefined>)[ENGINE] !== undefined;
}
