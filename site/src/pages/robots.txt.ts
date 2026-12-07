/**
 * robots.txt, with the request's own origin on its `Sitemap:` line.
 *
 * EmDash builds that URL from its configured site URL (the platform address), so a site served
 * on its owner's domain advertised the platform address. This delegates to EmDash's own handler
 * and rewrites the origin in its output; defining the route also stops EmDash injecting its own
 * (see `hasUserDefinedPublicRoute` in the integration). See lib/public-origin.ts.
 */
import type { APIRoute } from "astro";
import { GET as robots } from "emdash/internal/routes/robots.txt";

import { rewriteRobotsOrigin } from "../lib/public-origin";

export const prerender = false;

export const GET: APIRoute = async (context) => {
	const response = await (robots as unknown as (input: unknown) => Promise<Response>)(context);
	if (response.status !== 200) return response;
	const text = await response.text();
	return new Response(rewriteRobotsOrigin(text, context.url.origin), { status: 200, headers: response.headers });
};
