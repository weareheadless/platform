/**
 * The per-collection sitemap, with the home page listed at the site root.
 *
 * EmDash builds a page's URL from the collection's `url_pattern` ("/{slug}"), so the home page
 * comes out as "/home" in the sitemap. The front serves it at "/" (and 301s "/home" to "/"), so
 * the sitemap must say so too — a sitemap that points at a redirect is a soft signal, not the
 * page. This route delegates to EmDash's own handler and rewrites that one entry; defining it
 * also stops EmDash injecting its own (see `hasUserDefinedPublicRoute` in the integration).
 *
 * Only the pages collection is touched; a post that happens to live at "/home" is left alone.
 */
import type { APIRoute } from "astro";
import { GET as sitemap } from "emdash/internal/routes/sitemap-_collection_.xml";

export const prerender = false;

export const GET: APIRoute = async (context) => {
	const response = await (sitemap as unknown as (input: unknown) => Promise<Response>)(context);
	if (response.status !== 200) return response;
	const collection = String((context.params as { collection?: string }).collection ?? "").replace(/-\d+$/, "");
	if (collection !== "pages") return response;
	const xml = (await response.text()).replace(/(<loc>[^<]*?)\/home(<\/loc>)/g, "$1/$2");
	return new Response(xml, { status: 200, headers: response.headers });
};
