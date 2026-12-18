/**
 * The sitemap index, with the request's own origin on every `<loc>`.
 *
 * EmDash builds those URLs from its configured site URL (the platform address), so a site served
 * on its owner's domain listed the platform address. This delegates to EmDash's own handler and
 * rewrites the origin in its output; defining the route also stops EmDash injecting its own (see
 * `hasUserDefinedPublicRoute` in the integration). See lib/public-origin.ts.
 */
import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { GET as sitemapIndex } from "emdash/internal/routes/sitemap.xml";

import { addFrontSitemapToIndex, loadFrontRoutes } from "../lib/front-routes";
import { rewriteSitemapOrigin } from "../lib/public-origin";

export const prerender = false;

export const GET: APIRoute = async (context) => {
	const response = await (sitemapIndex as unknown as (input: unknown) => Promise<Response>)(context);
	if (response.status !== 200) return response;
	const xml = await response.text();
	let output = rewriteSitemapOrigin(xml, context.url.origin);
	const assets = (env as unknown as { ASSETS?: { fetch: (input: Request) => Promise<Response> } }).ASSETS;
	const manifest = await loadFrontRoutes(assets, context.request.url);
	if (manifest) output = addFrontSitemapToIndex(output, context.url.origin);
	return new Response(output, { status: 200, headers: response.headers });
};
