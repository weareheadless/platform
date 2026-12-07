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
 */
import type { APIRoute } from "astro";
import { GET as sitemap } from "emdash/internal/routes/sitemap-_collection_.xml";

import { rewriteSitemapOrigin } from "../lib/public-origin";

export const prerender = false;

export const GET: APIRoute = async (context) => {
	const response = await (sitemap as unknown as (input: unknown) => Promise<Response>)(context);
	if (response.status !== 200) return response;
	let xml = rewriteSitemapOrigin(await response.text(), context.url.origin);
	const collection = String((context.params as { collection?: string }).collection ?? "").replace(/-\d+$/, "");
	if (collection === "pages") xml = xml.replace(/(<loc>[^<]*?)\/home(<\/loc>)/g, "$1/$2");
	return new Response(xml, { status: 200, headers: response.headers });
};
