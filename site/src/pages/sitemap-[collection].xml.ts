/**
 * The per-collection sitemap, with the request's own origin on every absolute URL and the home
 * page listed at the site root.
 *
 * Two engine quirks, both fixed in the output rather than by forking the handler:
 *  - EmDash builds a page's URL from the collection's `url_pattern` ("/{slug}"), so the home page
 *    comes out as "/home". The front serves it at "/" (and 301s "/home" to "/"), so the sitemap
 *    must say so too — a sitemap that points at a redirect is a soft signal, not the page.
 *  - EmDash builds absolute URLs from its configured site URL (the platform address), so a site
 *    served on its owner's domain listed the platform address. See lib/public-origin.ts.
 *
 * Defining this route also stops EmDash injecting its own (see `hasUserDefinedPublicRoute` in
 * the integration). Only the pages collection gets the home rewrite; a post that happens to live
 * at "/home" is left alone.
 *
 * Multi-locale sites: when the published `site_settings` entry configures more than one locale,
 * this wraps the same published/indexable rows with per-locale URLs and `xhtml:link` alternates
 * from translation groups (lib/sitemap-i18n.ts). Single-locale sites (including every existing
 * site) take the original delegation path unchanged, byte for byte.
 */
import type { APIRoute } from "astro";
import { GET as sitemap } from "emdash/internal/routes/sitemap-_collection_.xml";

import { rewriteSitemapOrigin } from "../lib/public-origin";
import { getSiteLocales, isMultilingual } from "../lib/site-locales";
import { generateMultilingualSitemap, parseCollectionSitemapName } from "../lib/sitemap-i18n";

export const prerender = false;

const xmlNotFound = (body: string) => new Response(body, { status: 404, headers: { "Content-Type": "application/xml" } });

export const GET: APIRoute = async (context) => {
	const name = String((context.params as { collection?: string }).collection ?? "");
	const db = (context.locals as { emdash?: { db?: unknown } } | undefined)?.emdash?.db as Parameters<typeof getSiteLocales>[0] | undefined;
	if (db) {
		const locales = await getSiteLocales(db);
		if (isMultilingual(locales)) {
			const parsed = parseCollectionSitemapName(name);
			if (!parsed) return xmlNotFound("<!-- Sitemap not found -->");
			const xml = await generateMultilingualSitemap(db, { ...parsed, origin: context.url.origin }, locales);
			if (xml === null) return xmlNotFound("<!-- Collection not found or empty -->");
			return new Response(xml, {
				status: 200,
				headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600" },
			});
		}
	}

	const response = await (sitemap as unknown as (input: unknown) => Promise<Response>)(context);
	if (response.status !== 200) return response;
	let xml = rewriteSitemapOrigin(await response.text(), context.url.origin);
	const collection = name.replace(/-\d+$/, "");
	if (collection === "pages") xml = xml.replace(/(<loc>[^<]*?)\/home(<\/loc>)/g, "$1/$2");
	return new Response(xml, { status: 200, headers: response.headers });
};
