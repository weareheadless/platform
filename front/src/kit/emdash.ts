/**
 * What the front's code imports as "emdash": content calls over the engine's contract, and
 * pure helpers copied into the front at its build (so they never change under it).
 */
import { v1 } from "./engine";

export { getContentSeo, getSeoMeta } from "./copied/seo/index";
export { sanitizeHref } from "./copied/utils/url";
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
export type ContentEntry<T = Record<string, any>> = { id: string; data: T; edit: Record<string, any> };
export type MenuItem = { id?: string; label: string; url: string; target?: string | null; cssClasses?: string | null; children?: MenuItem[] };
export type Menu = { name: string; label?: string; items: MenuItem[] };

/** The front has no inline editing: every edit annotation is empty. */
const edit = new Proxy({}, { get: () => ({}) });
const entryOf = <T>(raw: { id: string; data: T } | null): ContentEntry<T> | null => (raw ? { ...raw, edit } : null);
const NO_HINT = {};

export async function getSiteSettings(): Promise<SiteSettings> {
	return (await v1<{ settings: SiteSettings }>("site", { menus: [] })).settings;
}
export async function getSiteSettingsWithCacheHint() {
	return { data: await getSiteSettings(), cacheHint: NO_HINT };
}
export async function getMenuWithCacheHint(name: string) {
	const { menus } = await v1<{ menus: Record<string, Menu | null> }>("site", { menus: [name] });
	return { data: menus[name] ?? null, cacheHint: NO_HINT };
}
export async function getEmDashEntry<T = Record<string, any>>(collection: string, slug: string) {
	const { entry } = await v1<{ entry: { id: string; data: T } | null }>("entry", { collection, slug });
	return { entry: entryOf(entry), error: undefined, cacheHint: NO_HINT };
}
export async function getEmDashCollection<T = Record<string, any>>(collection: string, options: { limit?: number; orderBy?: Record<string, "asc" | "desc"> } = {}) {
	const order = options.orderBy ? Object.values(options.orderBy)[0] : "desc";
	const { entries } = await v1<{ entries: { id: string; data: T }[] }>("entries", { collection, limit: options.limit, order });
	return { entries: entries.map((entry) => entryOf(entry)!), error: undefined, cacheHint: NO_HINT };
}
