/**
 * The site's Worker, composed of two parts that are built and versioned apart:
 *   engine/  EmDash, the content manager, MCP and the platform's endpoints (updated by releases)
 *   front/   the owner's public site (never rebuilt or replaced by an engine release)
 * The front reads content only through the engine's content contract, called in process.
 */
import Engine from "./engine/entry.mjs";
import front from "./front/entry.mjs";

export { EmDashRoom, EmDashRoomSite, PluginBridge } from "./engine/entry.mjs";

const ENGINE = Symbol.for("weareheadless:engine");
const ENGINE_PATHS = ["/_emdash", "/_astro/", "/_image", "/_server-islands", "/wh-", "/sitemap", "/robots.txt", "/.well-known/"];
const CONTRACT = "/wh-content-v1";

export default class SiteWorker extends Engine {
	async fetch(request) {
		const { pathname } = new URL(request.url);
		// The contract is called in process only.
		if (pathname.startsWith(CONTRACT)) return new Response("Not found", { status: 404 });
		if (ENGINE_PATHS.some((prefix) => pathname.startsWith(prefix))) return super.fetch(request);
		globalThis[ENGINE] = (inner) => super.fetch(inner);
		return front.fetch(request, this.env, this.ctx);
	}
}
