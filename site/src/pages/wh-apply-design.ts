/**
 * A design is code (SITE-STANDARD rule 2): layout, theme tokens, fonts and starter pages live in
 * the site's repository, not in CMS `theme`/`pages`/`code` collections. The platform no longer
 * writes design content into the CMS; this endpoint validates the design id and records that the
 * design belongs to the site's code. A code change goes live through preview and the owner's
 * press.
 *
 * Platform administrators only.
 */
import type { APIRoute } from "astro";

import { platformAuth } from "../auth/config";
import { HEADER, verifyPlatformToken, type WeareheadlessAuthConfig } from "../auth/weareheadless";
import { designOf } from "../designs";

export const prerender = false;

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export const POST: APIRoute = async ({ request }) => {
	const token = request.headers.get(HEADER);
	try {
		const payload = token ? await verifyPlatformToken(token, platformAuth as WeareheadlessAuthConfig) : null;
		if (!payload || payload.role !== 50) return json({ error: "platform administrator only" }, 403);
	} catch {
		return json({ error: "invalid token" }, 401);
	}
	const { design: id } = (await request.json().catch(() => ({}))) as { design?: string };
	const design = designOf(id);
	if (!design) return json({ error: `unknown design: ${id}` }, 400);
	// Nothing is written to CMS pages/theme/code/menus: those collections do not exist in the
	// site standard, and page copy, design and code are the front's source.
	return json({
		design: design.id,
		applied: {},
		starter: [],
		added: null,
		trashed: [],
		menusLabelled: 0,
		note: "Design is code in the site repository (SITE-STANDARD rule 2); no CMS content was written.",
	});
};
