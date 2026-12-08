/**
 * The site's Worker, composed of two parts that are built and versioned apart:
 *   engine/  EmDash, the content manager, MCP and the platform's endpoints (updated by releases)
 *   front/   the owner's public site (never rebuilt or replaced by an engine release)
 * The front reads content only through the engine's content contract, called in process.
 * This file belongs to the engine release.
 */
import Engine from "./engine/entry.mjs";
import front from "./front/entry.mjs";
import { atlasAssets } from "./atlas.mjs";

// Durable Object classes and anything else the engine exports.
export * from "./engine/entry.mjs";

const ENGINE = Symbol.for("weareheadless:engine");
const ENGINE_PATHS = ["/_emdash", "/_astro/", "/_image", "/_server-islands", "/wh-", "/sitemap", "/robots.txt", "/.well-known/"];
const CONTRACT = "/wh-content-";

/** Which engine and front answered (headers only; the page bytes are the front's). */
function stamp(response, env) {
	if (response.status === 101 || response.webSocket) return response;
	const stamped = new Response(response.body, response);
	stamped.headers.set("x-wh-engine", env.ENGINE_VERSION ?? "");
	stamped.headers.set("x-wh-front", env.FRONT_VERSION ?? "");
	return stamped;
}

export default class SiteWorker extends Engine {
	async fetch(request) {
		const { pathname } = new URL(request.url);
		// A design's shared assets belong to the site's Worker, not the platform's front door:
		// this route ships with the engine release, so a dispatcher deploy can't drop it.
		const shared = await atlasAssets(request, this.env);
		if (shared) return shared;
		// The contract is called in process only.
		if (pathname.startsWith(CONTRACT)) return new Response("Not found", { status: 404 });
		if (ENGINE_PATHS.some((prefix) => pathname.startsWith(prefix))) return stamp(await super.fetch(request), this.env);
		globalThis[ENGINE] = (inner) => super.fetch(inner);
		const response = await front.fetch(request, this.env, this.ctx);
		// A redirect the site configured (EmDash's redirects table) must reach front paths too,
		// but the engine's redirect middleware only runs on engine routes. So when the front has
		// no page, ask the engine once: a 3xx from its middleware is the redirect, anything else
		// leaves the front's own 404 untouched (byte-identical — the release gate compares 404
		// pages). GET/HEAD only, so a request body is never read twice.
		if (response.status === 404 && (request.method === "GET" || request.method === "HEAD")) {
			const redirected = await super.fetch(request);
			if (redirected.status >= 300 && redirected.status < 400) return stamp(redirected, this.env);
		}
		return stamp(response, this.env);
	}
}
