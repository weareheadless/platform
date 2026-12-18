/**
 * Low-level Atlas access to the published content-v2 contract, aligned with
 * `/home/admin/headless-platform/docs/CONTENT-V2.md` and the released platform front kit.
 *
 * The engine route implements only `site`, `entries`, `entry` and `translations`; there is no
 * `count` function. `entry` resolves the slug in the requested locale only and never falls back;
 * fallback/translation grouping is the caller's job through `translations`. The contract endpoint
 * is chosen by the build's declared `contentContract` via `./engine.ts`, not hard-coded here.
 *
 * Atlas's own data layer reads through the released-kit surface in `emdash.ts`; this module stays
 * as the explicit `emdash/content-v2` adapter with the published envelopes.
 */
import { IS_CONTENT_V2, v1 as contractCall } from "./engine.ts";

/** A filter value the contract accepts: equality, IN, or a range. */
export type Condition = string | number | boolean | null | (string | number | boolean)[] | { gt?: string | number; gte?: string | number; lt?: string | number; lte?: string | number };
export type Where = Record<string, Condition>;
export type Order = Record<string, "asc" | "desc">;

/** The published engine row envelope: `data` holds custom fields only. */
export type V2Entry<T = Record<string, unknown>> = {
	id: string;
	slug: string;
	locale: string;
	translationGroup: string;
	data: T;
};
export type V2Translation = { id: string; locale: string; slug: string | null };
export type V2EntryResult<T = Record<string, unknown>> = { entry: V2Entry<T> | null; locale: string };
export type V2Page<T = Record<string, unknown>> = { entries: V2Entry<T>[]; nextCursor: string | null; hasMore: boolean; locale: string };
export type V2Site = { settings: Record<string, unknown>; menus: Record<string, unknown>; locales: string[]; defaultLocale: string };
export type V2TranslationsResult = { translationGroup: string | null; translations: V2Translation[] };

function requireV2(fn: string) {
	if (!IS_CONTENT_V2) throw new Error(`content-v2 ${fn} requires content contract v2: declare "contentContract": "content-v2" in the front's package.json and rebuild it`);
}

/** The site's settings, every menu, and its published locale configuration. */
export function site(locale?: string): Promise<V2Site> {
	requireV2("site");
	return contractCall<V2Site>("site", { menus: "all", ...(locale ? { locale } : {}) });
}

/** One entry by slug in exactly the resolved locale; missing answers `{ entry: null, locale }`. */
export function entry<T = Record<string, unknown>>(collection: string, slug: string, locale?: string): Promise<V2EntryResult<T>> {
	requireV2("entry");
	return contractCall<V2EntryResult<T>>("entry", { collection, slug, ...(locale ? { locale } : {}) });
}

/** One page of entries in one locale; pass `nextCursor` back as `cursor` until `hasMore` is false. */
export function entries<T = Record<string, unknown>>(collection: string, options: { locale?: string; where?: Where; orderBy?: Order; limit?: number; cursor?: string; offset?: number } = {}): Promise<V2Page<T>> {
	requireV2("entries");
	return contractCall<V2Page<T>>("entries", { collection, ...options });
}

/** Published locale variants of one entry (`id` is a row id or a slug). */
export function translations(collection: string, id: string): Promise<V2TranslationsResult> {
	requireV2("translations");
	return contractCall<V2TranslationsResult>("translations", { collection, id });
}

/** Whether this Worker has an attached engine handle (not a contract version probe). */
export function attached(): boolean {
	return (globalThis as Record<symbol, unknown>)[Symbol.for("weareheadless:engine")] !== undefined;
}
