/**
 * What the front's code imports as "emdash": content calls over the engine's contract, and
 * pure helpers copied into the front at its build (so they never change under it).
 *
 * Aligned with the released platform front kit (`front/src/kit/emdash.ts`):
 *  - `content-v1` (the default): the original calls and shapes, unchanged.
 *  - `content-v2`: locale, indexed-field filters, ordering, cursor/offset pages, entry locale and
 *    translation groups. Existing templates still see a familiar entry (`entry.id` is the slug,
 *    `entry.data.id` is the row id); the v2 additions are also on the entry itself
 *    (`slug`, `rowId`, `locale`, `translationGroup`) and empty pages carry `nextCursor`,
 *    `hasMore` and the resolved `locale`.
 */
import { IS_CONTENT_V2, siteOnce, v1 } from "./engine.ts";
import { parseSiteLocales, type SiteLocales } from "../kit/locales.ts";

export { getContentSeo, getSeoMeta } from "./copied/seo/index.ts";
export { sanitizeHref } from "./copied/utils/url.ts";
/** Decode a URI-encoded slug parameter (EmDash 1.7.0's decodeSlug). */
export function decodeSlug(raw: string | undefined): string | undefined {
	if (!raw) return undefined;
	let slug: string;
	try {
		slug = decodeURIComponent(raw);
	} catch {
		return undefined;
	}
	return slug.includes("\0") ? undefined : slug;
}

export type SiteSettings = Record<string, any> & { title?: string; tagline?: string; logo?: { url: string; alt?: string; width?: number; height?: number }; seo?: { titleSeparator?: string }; staging?: boolean };
export type ContentEntry<T = Record<string, any>> = {
	id: string;
	slug?: string;
	rowId?: string;
	locale?: string;
	translationGroup?: string;
	data: T;
	edit: Record<string, any>;
};
export type MenuItem = { id?: string; label: string; url: string; target?: string | null; cssClasses?: string | null; children?: MenuItem[] };
export type Menu = { name: string; label?: string; items: MenuItem[] };

export type Condition =
	| string
	| number
	| boolean
	| null
	| (string | number | boolean)[]
	| { gt?: string | number; gte?: string | number; lt?: string | number; lte?: string | number };
export type Where = Record<string, Condition>;
export type OrderBy = Record<string, "asc" | "desc">;

export type CollectionOptions = {
	limit?: number;
	orderBy?: OrderBy;
	/** v2 only: entries not in this locale resolve the omitted locale to the site's default. */
	locale?: string;
	/** v2 only: filters over indexed fields (equality, array for IN, or gt/gte/lt/lte bounds). */
	where?: Where;
	/** v2 only: opaque cursor from a previous `nextCursor`. */
	cursor?: string;
	/** v2 only: rows to skip (numbered pages); cannot be combined with `cursor`. */
	offset?: number;
	/** v2 only: return these custom field slugs (plus fields needed for filtering/ordering). */
	fields?: string[];
};
export type EntryOptions = { /** v2 only: defaults to the site's default locale. */ locale?: string };
export type ContentTranslation = { id: string; locale: string; slug: string | null };

/** The front has no inline editing: every edit annotation is empty. */
const edit = new Proxy({}, { get: () => ({}) });
const entryOf = <T>(raw: { id: string; data: T } | null): ContentEntry<T> | null => (raw ? { ...raw, edit } : null);
type RawV2Entry<T> = { id: string; slug: string; locale: string; translationGroup: string; data: T };
const v2EntryOf = <T>(raw: RawV2Entry<T> | null): ContentEntry<T> | null =>
	raw
		? {
				id: raw.slug,
				slug: raw.slug,
				rowId: raw.id,
				locale: raw.locale,
				translationGroup: raw.translationGroup,
				data: { ...raw.data, id: raw.id, locale: raw.locale, translationGroup: raw.translationGroup } as T,
				edit,
			}
		: null;
const NO_HINT = {};

const V2_ONLY = (method: string, option: string) =>
	`${method} option "${option}" requires content contract v2: declare "contentContract": "content-v2" in the front's package.json and rebuild it`;

export async function getSiteSettings(): Promise<SiteSettings> {
	return (await siteOnce<{ settings: SiteSettings }>()).settings;
}

/**
 * The site's published configuration: settings, menus and its locale setup. `site()` is the one
 * published content-v2 call that answers per-site locales/default_locale; when a site has no
 * published locale configuration the kit falls back to English only, matching the engine.
 */
export async function getSite(): Promise<{ settings: SiteSettings; menus: Record<string, Menu | null>; locales: string[]; defaultLocale: string }> {
	const raw = (await siteOnce<Record<string, any>>()) ?? {};
	const parsed: SiteLocales = parseSiteLocales({
		locales: raw.locales ?? raw.settings?.locales,
		defaultLocale: raw.defaultLocale ?? raw.default_locale ?? raw.settings?.default_locale ?? raw.settings?.defaultLocale,
	});
	return {
		settings: raw.settings ?? {},
		menus: raw.menus ?? {},
		locales: parsed.locales,
		defaultLocale: parsed.defaultLocale,
	};
}
export async function getSiteSettingsWithCacheHint() {
	return { data: await getSiteSettings(), cacheHint: NO_HINT };
}
export async function getMenuWithCacheHint(name: string) {
	const { menus } = await siteOnce<{ menus: Record<string, Menu | null> }>();
	return { data: menus[name] ?? null, cacheHint: NO_HINT };
}

export async function getEmDashEntry<T = Record<string, any>>(collection: string, slug: string, options: EntryOptions = {}) {
	if (IS_CONTENT_V2) {
		const { entry } = await v1<{ entry: RawV2Entry<T> | null }>("entry", { collection, slug, ...(options.locale !== undefined ? { locale: options.locale } : {}) });
		return { entry: v2EntryOf(entry), error: undefined, cacheHint: NO_HINT };
	}
	if (options.locale !== undefined) throw new Error(V2_ONLY("getEmDashEntry", "locale"));
	const { entry } = await v1<{ entry: { id: string; data: T } | null }>("entry", { collection, slug });
	return { entry: entryOf(entry), error: undefined, cacheHint: NO_HINT };
}

export async function getEmDashCollection<T = Record<string, any>>(collection: string, options: CollectionOptions = {}) {
	if (IS_CONTENT_V2) {
		const args: Record<string, unknown> = { collection };
		for (const key of ["locale", "where", "orderBy", "limit", "cursor", "offset", "fields"] as const) {
			if (options[key] !== undefined) args[key] = options[key];
		}
		const result = await v1<{ entries: RawV2Entry<T>[]; nextCursor: string | null; hasMore: boolean; locale: string }>("entries", args);
		return {
			entries: result.entries.map((entry) => v2EntryOf(entry)!),
			nextCursor: result.nextCursor,
			hasMore: result.hasMore,
			locale: result.locale,
			error: undefined,
			cacheHint: NO_HINT,
		};
	}
	for (const option of ["locale", "where", "cursor", "offset", "fields"] as const) {
		if (options[option] !== undefined) throw new Error(V2_ONLY("getEmDashCollection", option));
	}
	const order = options.orderBy ? Object.values(options.orderBy)[0] : "desc";
	const { entries } = await v1<{ entries: { id: string; data: T }[] }>("entries", { collection, limit: options.limit, order });
	return { entries: entries.map((entry) => entryOf(entry)!), error: undefined, cacheHint: NO_HINT };
}

/**
 * Published locale variants of one entry (`id` is the row id from `entry.data.id`, or its slug),
 * sorted by locale. Available only to a front built for content-v2.
 */
export async function getTranslations(collection: string, id: string) {
	if (!IS_CONTENT_V2) throw new Error('getTranslations requires content contract v2: declare "contentContract": "content-v2" in the front\'s package.json and rebuild it');
	const result = await v1<{ translationGroup: string | null; translations: ContentTranslation[] }>("translations", { collection, id });
	return { translationGroup: result.translationGroup, translations: result.translations, error: undefined };
}
