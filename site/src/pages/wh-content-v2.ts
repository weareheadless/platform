/**
 * The content contract, version 2: locale-aware reads, indexed-field filters, ordering, cursor
 * pagination and published translations, beside the frozen version 1 (`wh-content-v1.ts`).
 *
 * A front opts in by declaring `contentContract: "content-v2"` in its own package.json; the kit
 * then calls `/wh-content-v2`, which only the composed Worker reaches in process (`compose/main.mjs`
 * refuses `/wh-content-*` from outside). Published content only. Shapes and rules: docs/CONTENT-V2.md.
 */
import type { APIRoute } from "astro";
import { getMenu, getMenus, getSiteSettings } from "emdash";
import { getDb } from "emdash/runtime";

import { ContentV2Error, entries, entry, translations, type Order, type Where } from "../lib/content-v2.ts";
import { getSiteLocales } from "../lib/site-locales.ts";

export const prerender = false;

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

type Call =
	| { fn: "site"; args?: { menus?: string[] | "all"; locale?: string } }
	| { fn: "entries"; args?: { collection?: string; locale?: string; where?: Where; orderBy?: Order; limit?: number; cursor?: string; offset?: number; fields?: string[] } }
	| { fn: "entry"; args?: { collection?: string; slug?: string; locale?: string } }
	| { fn: "translations"; args?: { collection?: string; id?: string } };

export const POST: APIRoute = async ({ request }) => {
	let call: Call;
	try {
		call = (await request.json()) as Call;
	} catch {
		return json({ error: "invalid JSON body" }, 400);
	}
	if (!isRecord(call) || typeof call.fn !== "string") return json({ error: "unknown function" }, 400);
	const raw: unknown = (call as { args?: unknown }).args;
	const args: Record<string, unknown> = isRecord(raw) ? raw : {};
	try {
		const db = (await getDb()) as never;
		switch (call.fn) {
			case "site": {
				const locales = await getSiteLocales(db);
				const wanted = args.menus ?? [];
				const menusOption = typeof args.locale === "string" ? { locale: args.locale } : undefined;
				const names = wanted === "all" ? (await getMenus(menusOption)).map((menu) => menu.name) : Array.isArray(wanted) ? wanted : [];
				const [settings, ...menus] = await Promise.all([
					getSiteSettings(),
					...names.map((name) => getMenu(name, menusOption).catch(() => null)),
				]);
				return json({
					settings: JSON.parse(JSON.stringify(settings ?? {})),
					menus: Object.fromEntries(names.map((name, index) => [name, menus[index] == null ? null : JSON.parse(JSON.stringify(menus[index]))])),
					locales: locales.locales,
					defaultLocale: locales.defaultLocale,
				});
			}
			case "entries":
				return json(
					await entries(db, {
						collection: args.collection as string,
						...(args.locale !== undefined ? { locale: args.locale as string } : {}),
						...(args.where !== undefined ? { where: args.where as Where } : {}),
						...(args.orderBy !== undefined ? { orderBy: args.orderBy as Order } : {}),
						...(args.limit !== undefined ? { limit: args.limit as number } : {}),
						...(args.cursor !== undefined ? { cursor: args.cursor as string } : {}),
						...(args.offset !== undefined ? { offset: args.offset as number } : {}),
						...(args.fields !== undefined ? { fields: args.fields as string[] } : {}),
					}),
				);
			case "entry":
				return json(
					await entry(db, {
						collection: args.collection as string,
						slug: args.slug as string,
						...(args.locale !== undefined ? { locale: args.locale as string } : {}),
					}),
				);
			case "translations":
				return json(await translations(db, { collection: args.collection as string, id: args.id as string }));
			default:
				return json({ error: "unknown function" }, 400);
		}
	} catch (error) {
		if (error instanceof ContentV2Error) return json({ error: error.message }, 400);
		console.error("[wh-content-v2]", error);
		return json({ error: error instanceof Error ? error.message : String(error) }, 500);
	}
};
