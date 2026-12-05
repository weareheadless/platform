/**
 * The site's Worker: EmDash's, with one guard in front.
 *
 * EmDash's setup routes take no credentials: whoever calls them first on a fresh site sets it
 * up (and could create its first admin). A hosted site is set up by the platform only, so
 * every write under /_emdash/api/setup needs a platform administrator token. Reading the
 * setup status stays open: the platform's first request reads it, and it reveals nothing.
 */
import { EmDashWorker } from "@emdash-cms/cloudflare/worker";

import { platformAuth } from "./auth/config";
import { HEADER, verifyPlatformToken } from "./auth/weareheadless";

const SETUP = "/_emdash/api/setup";
/** The app shows the owner's site next to the chat, so public pages may be framed by it. */
const APP_ORIGIN = "https://app.weareheadless.com";
const PLATFORM_ADMIN = 50;

async function isPlatformAdmin(request: Request): Promise<boolean> {
	const token = request.headers.get(HEADER);
	if (!token) return false;
	try {
		return (await verifyPlatformToken(token, platformAuth)).role === PLATFORM_ADMIN;
	} catch {
		return false;
	}
}

export default class SiteWorker extends EmDashWorker {
	override async fetch(request: Request): Promise<Response> {
		const { pathname } = new URL(request.url);
		const setupWrite = (pathname === SETUP || pathname.startsWith(`${SETUP}/`)) && request.method !== "GET" && request.method !== "HEAD";
		if (setupWrite && !(await isPlatformAdmin(request))) {
			return new Response(JSON.stringify({ error: { code: "FORBIDDEN", message: "This site is set up by weareheadless only." } }), {
				status: 403,
				headers: { "content-type": "application/json", "cache-control": "no-store" },
			});
		}
		const response = await super.fetch(request);
		if (pathname.startsWith("/_emdash") || !(response.headers.get("content-type") ?? "").includes("text/html")) return response;
		// EmDash sends X-Frame-Options: SAMEORIGIN; the admin keeps it, public pages allow the app.
		const framed = new Response(response.body, response);
		framed.headers.delete("X-Frame-Options");
		const csp = framed.headers.get("Content-Security-Policy");
		framed.headers.set("Content-Security-Policy", csp ? `${csp.replace(/frame-ancestors[^;]*;?/i, "").trim()}; frame-ancestors 'self' ${APP_ORIGIN}`.replace(/^;\s*/, "") : `frame-ancestors 'self' ${APP_ORIGIN}`);
		return framed;
	}
}

export { EmDashRoom, EmDashRoomSite, PluginBridge } from "@emdash-cms/cloudflare/worker";
