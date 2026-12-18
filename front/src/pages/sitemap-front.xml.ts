import type { APIRoute } from "astro";
import frontRoutes from "../../front-routes.json";
import { parseFrontRoutes, renderFrontSitemap } from "../utils/sitemap";

export const prerender = false;

export const GET: APIRoute = async ({ request }) => {
	const manifest = parseFrontRoutes(frontRoutes);
	if (!manifest) return new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
	const origin = new URL(request.url).origin;
	return new Response(renderFrontSitemap(manifest, origin), {
		status: 200,
		headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "no-store" },
	});
};
