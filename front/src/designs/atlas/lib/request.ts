/** Per-request presentation choices: the unit switch (cookie), the locale, and link targets. */
import type { AstroGlobal } from "astro";
import type { Locale, Units } from "./model";
import { localeHref } from "../../router";

/** The requested locale from the page path (`/es` is Spanish). */
export function localeFor(Astro: AstroGlobal): Locale {
	return Astro.url.pathname === "/es" || Astro.url.pathname.startsWith("/es/") ? "es" : "en";
}

/**
 * USD/ft² or MXN/m²: the switch is a link with `?units=`, stored in a cookie so it follows
 * the reader across pages. With neither, English opens USD and Spanish MXN.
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

/** The same page in both locales, for hreflang. */
export function alternatesFor(Astro: AstroGlobal, locale: Locale) {
	const { pathname } = Astro.url;
	const bare = locale === "es" ? pathname.replace(/^\/es/, "") || "/" : pathname;
	return [
		{ locale: "en", href: `${Astro.url.origin}${bare}` },
		{ locale: "es", href: `${Astro.url.origin}${bare === "/" ? "/es" : `/es${bare}`}` },
	];
}

export { localeHref };
