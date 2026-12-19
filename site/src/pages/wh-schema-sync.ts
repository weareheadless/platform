/**
 * Bring an existing site's schema up to this template release. Called by the platform
 * after it uploads a release (packages/sites, syncSiteSchema); the additive logic and its
 * guarantees live in src/lib/schema-sync.ts and are tested on a local D1.
 */
import type { APIRoute } from "astro";

import seedJson from "../../seed/seed.json";
import { platformAuth } from "../auth/config";
import { HEADER, verifyPlatformToken, type WeareheadlessAuthConfig } from "../auth/weareheadless";
import { syncSchema } from "../lib/schema-sync";

export const prerender = false;

const seed = seedJson as unknown as import("emdash").SeedFile;

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export const POST: APIRoute = async ({ request, locals }) => {
	const token = request.headers.get(HEADER);
	try {
		const payload = token ? await verifyPlatformToken(token, platformAuth as WeareheadlessAuthConfig) : null;
		if (!payload || payload.role !== 50) return json({ error: "platform administrator only" }, 403);
	} catch {
		return json({ error: "invalid token" }, 401);
	}
	// Public routes get a partial locals.emdash; the full runtime (started by EmDash's
	// middleware on this request) is on its shared holder.
	const holder = (globalThis as Record<symbol, unknown>)[Symbol.for("emdash:runtime-holder")] as
		| { instance?: { db?: unknown } | null }
		| undefined;
	const db = (locals.emdash?.db ?? holder?.instance?.db) as Parameters<typeof syncSchema>[0] | undefined;
	if (!db) return json({ error: "EmDash is not initialized" }, 500);

	try {
		return json(await syncSchema(db, seed));
	} catch (error) {
		// A rejected seed used to surface as the 404 page, which the platform read as "still
		// starting" and retried for 90 s. Say what is wrong instead.
		console.error("[wh-schema-sync]", error);
		return json({ error: error instanceof Error ? error.message : String(error) }, 500);
	}
};
