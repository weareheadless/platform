/**
 * Design-owned routes.
 *
 * A design may ship `routes.json` (a list of `{ "path": "/listings/[slug]", "page": "Listing" }`)
 * and the page components those entries name in `pages/<page>.astro`. The front has one
 * catch-all page that asks the active design first and only then falls back to the `pages`
 * collection, so a design can own a whole data-led site without a route file per design
 * outside its own folder, and a design that ships no routes behaves exactly as before.
 *
 * A design page receives `{ locale, params, path }`. Locale is `en` (unprefixed) or `es`
 * (under `/es`), matching the engine's i18n.
 */
import type { AstroComponentFactory } from "astro/runtime/server/index.js";

export type DesignRoute = { path: string; page: string };
export type DesignRouteMatch = { Component: AstroComponentFactory; params: Record<string, string>; locale: string; path: string };

const manifests = import.meta.glob<DesignRoute[]>("./*/routes.json", { eager: true, import: "default" });
const pages = import.meta.glob<AstroComponentFactory>("./*/pages/*.astro", { eager: true, import: "default" });

const LOCALE_PREFIX = "es";

/** The locale a public path is in, and the path with that prefix removed. */
export function localeOf(pathname: string): { locale: string; path: string } {
	const clean = pathname.replace(/\/+$/, "") || "/";
	if (clean === `/${LOCALE_PREFIX}`) return { locale: LOCALE_PREFIX, path: "/" };
	if (clean.startsWith(`/${LOCALE_PREFIX}/`)) return { locale: LOCALE_PREFIX, path: clean.slice(LOCALE_PREFIX.length + 1) };
	return { locale: "en", path: clean };
}

/** Every route of a design, in the order its manifest declares them. */
export function routesOf(designId: string | null | undefined): DesignRoute[] {
	return designId ? (manifests[`./${designId}/routes.json`] ?? []) : [];
}

/** The design page for a public path, or null when this design does not own it. */
export function designPageFor(designId: string | null | undefined, pathname: string): DesignRouteMatch | null {
	if (!designId) return null;
	const { locale, path } = localeOf(pathname);
	const segments = path === "/" ? [] : path.split("/").filter(Boolean);
	for (const route of routesOf(designId)) {
		const pattern = route.path.split("/").filter(Boolean);
		if (pattern.length !== segments.length) continue;
		const params: Record<string, string> = {};
		let ok = true;
		for (let index = 0; index < pattern.length; index += 1) {
			const part = pattern[index]!;
			const value = segments[index]!;
			if (part.startsWith("[") && part.endsWith("]")) {
				if (!value) ok = false;
				else params[part.slice(1, -1)] = decodeURIComponent(value);
			} else if (part !== value) {
				ok = false;
			}
			if (!ok) break;
		}
		if (!ok) continue;
		const Component = pages[`./${designId}/pages/${route.page}.astro`];
		if (Component) return { Component, params, locale, path };
	}
	return null;
}

/** The public address of a design page in a locale (`/es` prefix for Spanish). */
export function localeHref(path: string, locale: string): string {
	if (locale === "en") return path;
	return path === "/" ? `/${LOCALE_PREFIX}` : `/${LOCALE_PREFIX}${path}`;
}

/** A design's own not-found page, when it ships one (`pages/NotFound.astro`). */
export function notFoundPageOf(designId: string | null | undefined): AstroComponentFactory | null {
	return designId ? (pages[`./${designId}/pages/NotFound.astro`] ?? null) : null;
}

/** The other locale's address for the same page, for the header's language switch. */
export function otherLocale(locale: string): string {
	return locale === "en" ? LOCALE_PREFIX : "en";
}
