/**
 * The content contract, version 1: everything the public site (the front) may read.
 *
 * The front is built once per version and never rebuilt by an engine release, so this answer
 * is the only thing an engine release can change about a public page. Version 1 never changes
 * meaning: a new need is a new version beside it, and the release proves the old answers are
 * byte-identical (the gate in packages/sites/scripts/release.mjs).
 *
 * Only the composed Worker calls it, in process; it is not reachable from outside (main.mjs).
 * Published content only: it is what any visitor already sees.
 */
import type { APIRoute } from "astro";
import { getEmDashCollection, getEmDashEntry, getMenu, getMenus, getSiteSettings } from "emdash";

export const prerender = false;

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

/** An entry as plain data: what the front renders, without EmDash's editing helpers. */
function plain(entry: { id: string; data: Record<string, unknown> } | null | undefined) {
	if (!entry) return null;
	return { id: entry.id, data: JSON.parse(JSON.stringify(entry.data)) as Record<string, unknown> };
}

type Call =
	/** Settings and the named menus; menus "all" = every menu of the site (one call per page). */
	| { fn: "site"; args: { menus?: string[] | "all" } }
	| { fn: "entry"; args: { collection: string; slug: string } }
	| { fn: "entries"; args: { collection: string; limit?: number; order?: "asc" | "desc" } };

export const POST: APIRoute = async ({ request }) => {
	const call = (await request.json()) as Call;
	switch (call.fn) {
		case "site": {
			const wanted = call.args?.menus ?? [];
			const names = wanted === "all" ? (await getMenus()).map((menu) => menu.name) : wanted;
			const [settings, ...menus] = await Promise.all([getSiteSettings(), ...names.map((name) => getMenu(name).catch(() => null))]);
			return json({ settings: JSON.parse(JSON.stringify(settings ?? {})), menus: Object.fromEntries(names.map((name, index) => [name, menus[index] ?? null])) });
		}
		case "entry": {
			const { entry, error } = await getEmDashEntry(call.args.collection as never, call.args.slug);
			if (error) return json({ error: String(error) }, 500);
			return json({ entry: plain(entry as never) });
		}
		case "entries": {
			const { entries, error } = await getEmDashCollection(call.args.collection as never, {
				...(call.args.limit ? { limit: call.args.limit } : {}),
				orderBy: { published_at: call.args.order ?? "desc" },
			} as never);
			if (error) return json({ error: String(error) }, 500);
			return json({ entries: ((entries ?? []) as never[]).map((entry) => plain(entry)) });
		}
		default:
			return json({ error: "unknown function" }, 400);
	}
};
