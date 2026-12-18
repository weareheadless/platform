/**
 * The front inlines every component's CSS on every page (`build.inlineStylesheets: "always"`,
 * one SSR entry), so a page that a design owns still carries the default template's block,
 * portable-text and page CSS — about 55 KB it never uses. The design's own stylesheet is
 * injected separately and its pages use no Astro-scoped `<style>` blocks, so on a route the
 * active design owns the scoped bundle is dead weight and is removed here.
 *
 * This is a front-wide rule, identical for every site and tenant: a route the active design
 * owns ships the design's CSS, a route it does not own keeps the template's. Nothing is
 * inferred per site, and a design that needs a scoped style block simply keeps it (the check
 * is per tag: only a tag that contains Astro's scope attribute is dropped).
 *
 * Per-site locale resolution is also established before rendering: the site's published
 * `locales`/`defaultLocale` come from its own content (`site()`), and the request's locale and
 * route path are recorded in `locals` for pages, designs and SEO alternates. A rewrite (for
 * example a missing entry rewriting to `/404`) re-enters middleware with the locale already
 * recorded, so the localized NotFound page keeps the original request's language.
 */
import { defineMiddleware } from "astro:middleware";
import { designPageFor } from "./designs/router";
import { getSite } from "./kit/emdash";
import { localeRoute, type SiteLocales } from "./kit/locales";

/** Astro's scope attribute is on every selector of a component's own style block. */
const ASTRO_SCOPE = "[data-astro-cid";

type FrontLocals = {
	siteLocales?: SiteLocales;
	locale?: string;
	localeRouteUnsupported?: boolean;
};

export const onRequest = defineMiddleware(async (context, next) => {
	const locals = context.locals as unknown as FrontLocals;
	if (!locals.siteLocales) {
		const site = await getSite();
		locals.siteLocales = { locales: site.locales, defaultLocale: site.defaultLocale };
		const route = localeRoute(context.url.pathname, locals.siteLocales);
		locals.locale = route.locale;
		locals.localeRouteUnsupported = route.unsupportedDefaultPrefix;
	}
	const response = await next();
	if (!(response.headers.get("content-type") ?? "").includes("text/html")) return response;

	const html = await response.text();
	const design = /<html[^>]*\bdata-design="([^"]+)"/.exec(html)?.[1];
	// Only a route the design owns: a products or blog page on a design site still uses the
	// template's blocks and keeps their CSS.
	if (!design || !designPageFor(design, context.url.pathname, locals.siteLocales)) {
		return new Response(html, { status: response.status, headers: response.headers });
	}

	const purged = html.replace(/<style[^>]*>[\s\S]*?<\/style>/g, (tag) => (tag.includes(ASTRO_SCOPE) ? "" : tag));
	if (purged === html) return new Response(html, { status: response.status, headers: response.headers });

	const headers = new Headers(response.headers);
	headers.delete("content-length");
	return new Response(purged, { status: response.status, headers });
});
