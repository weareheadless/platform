/** Per-request presentation choices: the unit switch (cookie), the locale, and link targets. */
import type { AstroGlobal } from "astro";
import type { Locale, Units } from "./model";
import { localeHref, routePathOf } from "../../router";
import { parseSiteLocales, stripLocalePath, type SiteLocales } from "../../../kit/locales";

const SITE_FALLBACK = parseSiteLocales(null);

/** The request's published site locale configuration (set by middleware from `site()`). */
export function siteLocalesFor(Astro: AstroGlobal): SiteLocales {
	return (Astro.locals as { siteLocales?: SiteLocales } | undefined)?.siteLocales ?? SITE_FALLBACK;
}

/** The requested locale for this request: configured default unprefixed, others `/<locale>`. */
export function localeFor(Astro: AstroGlobal): Locale {
	const fromRoute = (Astro.locals as { locale?: string } | undefined)?.locale;
	if (fromRoute) return fromRoute as Locale;
	return siteLocalesFor(Astro).defaultLocale as Locale;
}

/**
 * USD/ft² or MXN/m²: the switch is a link with `?units=`, stored in a cookie so it follows
 * the reader across pages. With neither, English opens USD and Spanish opens MXN.
 */
export function unitsFor(Astro: AstroGlobal, locale: Locale): Units {
	const query = Astro.url.searchParams.get("units");
	if (query === "usd" || query === "mxn") {
		Astro.cookies.set("atlas_units", query, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" });
		return query;
	}
	const cookie = Astro.cookies.get("atlas_units")?.value;
	if (cookie === "usd" || cookie === "mxn") return cookie;
	return locale === "es" ? "mxn" : "usd";
}

/**
 * The same page in every configured locale, for hreflang: localized slugs when `pathFor` is
 * given (a listing/town with published translated slugs), otherwise the current path in each
 * locale. The default locale is unprefixed, and `x-default` names the default-locale URL.
 */
export function alternatesFor(
	Astro: AstroGlobal,
	locale: Locale,
	options: { siteLocales?: SiteLocales; pathFor?: (locale: string) => string } = {},
): { locale: string; href: string }[] {
	const site = options.siteLocales ?? siteLocalesFor(Astro);
	const basePath = stripLocalePath(Astro.url.pathname, locale, site);
	const origin = Astro.url.origin;
	const links = site.locales.map((code) => {
		const path = options.pathFor ? options.pathFor(code) : localeHref(basePath, code, site);
		return { locale: code, href: `${origin}${path}` };
	});
	const fallback = links.find((link) => link.locale === site.defaultLocale) ?? links[0];
	if (fallback) links.push({ locale: "x-default", href: fallback.href });
	return links;
}

export { localeHref };
