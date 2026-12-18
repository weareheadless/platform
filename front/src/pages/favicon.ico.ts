/**
 * Local preview favicon at the conventional `/favicon.ico` URL. The composed site Worker serves
 * the front's own icon (`/_front/favicon.svg`) here the same way; this keeps `astro dev` honest.
 */
import type { APIRoute } from "astro";
import svg from "../../public/_front/favicon.svg?raw";

export const prerender = false;

export const GET: APIRoute = async () =>
	new Response(svg, {
		status: 200,
		headers: { "content-type": "image/svg+xml; charset=utf-8", "cache-control": "public, max-age=86400" },
	});
