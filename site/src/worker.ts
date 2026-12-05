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
		return super.fetch(request);
	}
}

export { EmDashRoom, EmDashRoomSite, PluginBridge } from "@emdash-cms/cloudflare/worker";
