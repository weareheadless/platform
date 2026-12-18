/**
 * Design-owned routes.
 *
 * A design may ship `routes.json` (a list of `{ "path": "/listings/[slug]", "page": "Listing" }`)
 * and the page components those entries name in `pages/<page>.astro`. The front has one
 * catch-all page that asks the active design first and only then falls back to the `pages`
 * collection, so a design can own a whole data-led site without a route file per design
 * outside its own folder, and a design that ships no routes behaves exactly as before.
 *
 * A design page receives `{ locale, params, path, resolved }`. Locale comes from the site's
 * published locales (default unprefixed, other configured locales under `/<locale>`), matching
 * the engine's per-site i18n. Dynamic routes (`[param]`) are resolved by the design's optional
 * `resolve.ts` in the top-level page frontmatter, before any output is streamed: the resolver
 * returns the data (or `null` when there is no such entry) and throws on read errors.
 */
import type { AstroComponentFactory } from "astro/runtime/server/index.js";
import { localizedPath, localeRoute as resolveLocaleRoute, parseSiteLocales, stripLocalePath, type SiteLocales } from "../kit/locales.ts";

export type DesignRoute = { path: string; page: string };
export type DesignRouteMatch = {
	Component: AstroComponentFactory;
	page: string;
	params: Record<string, string>;
	locale: string;
	path: string;
	/** True when the manifest route has a `[param]` segment that must resolve before render. */
	dynamic: boolean;
};
export type DesignRouteContext = {
	page: string;
	params: Record<string, string>;
	path: string;
	locale: string;
	url: URL;
	site: SiteLocales;
};
export type DesignResolver = (context: DesignRouteContext) => Promise<unknown> | unknown;

const manifests = import.meta.glob<DesignRoute[]>("./*/routes.json", { eager: true, import: "default" });
const pages = import.meta.glob<AstroComponentFactory>("./*/pages/*.astro", { eager: true, import: "default" });
const resolvers = import.meta.glob<{ resolveRoute?: DesignResolver }>("./*/resolve.ts", { eager: true });

const SITE_FALLBACK = parseSiteLocales(null);

/** The locale a public path is in, and the path with that prefix removed. */
export function localeOf(pathname: string, site: SiteLocales = SITE_FALLBACK): { locale: string; path: string } {
	const route = resolveLocaleRoute(pathname, site);
	return { locale: route.locale, path: route.path };
}

/** Every route of a design, in the order its manifest declares them. */
export function routesOf(designId: string | null | undefined): DesignRoute[] {
	return designId ? (manifests[`./${designId}/routes.json`] ?? []) : [];
}

/** The design page for a public path, or null when this design does not own it. */
export function designPageFor(designId: string | null | undefined, pathname: string, site: SiteLocales = SITE_FALLBACK): DesignRouteMatch | null {
	if (!designId) return null;
	const route = resolveLocaleRoute(pathname, site);
	if (route.unsupportedDefaultPrefix) return null;
	const { locale, path } = route;
	const segments = path === "/" ? [] : path.split("/").filter(Boolean);
	for (const entry of routesOf(designId)) {
		const pattern = entry.path.split("/").filter(Boolean);
		if (pattern.length !== segments.length) continue;
		const params: Record<string, string> = {};
		let ok = true;
		let dynamic = false;
		for (let index = 0; index < pattern.length; index += 1) {
			const part = pattern[index]!;
			const value = segments[index]!;
			if (part.startsWith("[") && part.endsWith("]")) {
				if (!value) ok = false;
				else {
					try {
						params[part.slice(1, -1)] = decodeURIComponent(value);
					} catch {
						ok = false;
					}
					dynamic = true;
				}
			} else if (part !== value) {
				ok = false;
			}
			if (!ok) break;
		}
		if (!ok) continue;
		const Component = pages[`./${designId}/pages/${entry.page}.astro`];
		if (Component) return { Component, page: entry.page, params, locale, path, dynamic };
	}
	return null;
}

/**
 * Resolve a matched design route's dynamic entry before the response starts. Returns `null`
 * only when the design says there is no such published entry; read errors propagate.
 */
export async function resolveDesignRoute(designId: string, match: DesignRouteMatch, url: URL, site: SiteLocales): Promise<unknown> {
	if (!match.dynamic) return undefined;
	const resolver = resolvers[`./${designId}/resolve.ts`]?.resolveRoute;
	if (!resolver) return undefined;
	return resolver({ page: match.page, params: match.params, path: match.path, locale: match.locale, url, site });
}

/** The public address of a design page in a locale (`/<locale>` for non-default locales). */
export function localeHref(path: string, locale: string, site: SiteLocales = SITE_FALLBACK): string {
	return localizedPath(path, locale, site);
}

/** The same helper bound to the request's site locales, for Astro components. */
export function localeHrefFor(Astro: { locals?: Record<string, any> }, path: string, locale: string): string {
	const site = (Astro?.locals as { siteLocales?: SiteLocales } | undefined)?.siteLocales ?? SITE_FALLBACK;
	return localeHref(path, locale, site);
}

/** Resolve a pathname to its locale and unprefixed route path. */
export function localeRoutePath(pathname: string, site: SiteLocales = SITE_FALLBACK) {
	return resolveLocaleRoute(pathname, site);
}

/** Remove the current locale prefix from a request pathname. */
export function routePathOf(pathname: string, locale: string, site: SiteLocales = SITE_FALLBACK): string {
	return stripLocalePath(pathname, locale, site);
}

/** A design's own not-found page, when it ships one (`pages/NotFound.astro`). */
export function notFoundPageOf(designId: string | null | undefined): AstroComponentFactory | null {
	return designId ? (pages[`./${designId}/pages/NotFound.astro`] ?? null) : null;
}

/** The other locale's code for a two-locale site; kept for existing callers. */
export function otherLocale(locale: string, site: SiteLocales = SITE_FALLBACK): string {
	return site.locales.find((code) => code !== locale) ?? locale;
}
