/**
 * The front's own static pages: `/sitemap-front.xml`.
 *
 * The list comes from the front build's `/_front/front-routes.json` manifest (written by the
 * site's `front-routes.json`), never from a list kept here: the front repository knows which
 * pages it serves and which URLs are translations of each other. Absolute URLs use the request's
 * own origin, like the collection sitemaps (`lib/public-origin.ts`).
 */
import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";

import { loadFrontRoutes, renderFrontSitemap } from "../lib/front-routes";

export const prerender = false;

export const GET: APIRoute = async ({ request }) => {
	const assets = (env as unknown as { ASSETS?: { fetch: (input: Request) => Promise<Response> } }).ASSETS;
	const manifest = await loadFrontRoutes(assets, request.url);
	if (!manifest) return new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
	return new Response(renderFrontSitemap(manifest, new URL(request.url).origin), {
		status: 200,
		headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "no-store" },
	});
};
