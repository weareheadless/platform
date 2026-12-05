/**
 * Put a design on this site: its theme, menus, starter pages and starter collection entries.
 * Called by the platform (packages/sites, applyDesign) when a site is created with a design,
 * and when an owner switches design. Platform administrators only.
 *
 * - the theme entry gets the pack's look and design = <id>;
 * - pages: the pack's pages replace the site's (pages not in the pack go to the trash);
 * - collections: a pack's entries are added only to collections that are still empty, so an
 *   owner's products, posts or questions are never touched;
 * - menus and the tagline come from the pack; the site title (the business name) is kept.
 */
import type { APIRoute } from "astro";
import { applySeed, ContentRepository, type SeedFile } from "emdash";

import { platformAuth } from "../auth/config";
import { HEADER, verifyPlatformToken, type WeareheadlessAuthConfig } from "../auth/weareheadless";
import { designOf, packOf } from "../designs";

export const prerender = false;

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

type Entry = { id: string; slug?: string; status?: string; data: Record<string, unknown> };
type Pack = {
	theme?: Record<string, unknown>;
	tagline?: string;
	menus?: SeedFile["menus"];
	pages?: Entry[];
	collections?: Record<string, Entry[]>;
};

export const POST: APIRoute = async ({ request, locals }) => {
	const token = request.headers.get(HEADER);
	try {
		const payload = token ? await verifyPlatformToken(token, platformAuth as WeareheadlessAuthConfig) : null;
		if (!payload || payload.role !== 50) return json({ error: "platform administrator only" }, 403);
	} catch {
		return json({ error: "invalid token" }, 401);
	}
	const { design: id } = (await request.json().catch(() => ({}))) as { design?: string };
	const design = designOf(id);
	const pack = id ? (packOf(id) as Pack | null) : null;
	if (!design || !pack) return json({ error: `unknown design: ${id}` }, 400);

	const holder = (globalThis as Record<symbol, unknown>)[Symbol.for("emdash:runtime-holder")] as { instance?: { db?: unknown } | null } | undefined;
	const db = (locals.emdash?.db ?? holder?.instance?.db) as Parameters<typeof applySeed>[0] | undefined;
	if (!db) return json({ error: "EmDash is not initialized" }, 500);
	const repo = new ContentRepository(db as never);

	// Collections that are still empty get the pack's starter entries.
	const starter: Record<string, Entry[]> = {};
	for (const [collection, entries] of Object.entries(pack.collections ?? {})) {
		const existing = await repo.findMany(collection, { limit: 1 } as never).catch(() => null);
		const count = (existing as { items?: unknown[] } | null)?.items?.length ?? 0;
		if (count === 0) starter[collection] = entries.map((entry) => ({ status: "published", slug: entry.id, ...entry }));
	}

	const current = (await repo.findByIdOrSlug("theme", "site").catch(() => null)) as { data?: Record<string, unknown> } | null;
	const theme: Entry = { id: "site", slug: "site", status: "published", data: { title: "Site theme", ...(current?.data ?? {}), ...(pack.theme ?? {}), design: design.id } };
	// Section keys carry the design's id: EmDash keeps a section's type for its key, so a new
	// design's sections must not reuse the keys of the sections they replace.
	const keyed = (content: unknown) =>
		Array.isArray(content)
			? content.map((block: Record<string, unknown>) => ({ ...block, _key: String(block._key ?? "").startsWith(`${design.id}-`) ? block._key : `${design.id}-${block._key}` }))
			: content;
	const pages = (pack.pages ?? []).map((page) => ({ status: "published", slug: page.id, ...page, data: { ...page.data, content: keyed(page.data.content) } }));

	const seed = {
		version: "1",
		// Every menu the template draws is set, so the template's sample links never remain.
		menus: ["primary", "footer_product", "footer_company", "footer_support"].map(
			(name) => (pack.menus ?? []).find((menu) => menu.name === name) ?? { name, label: name, items: [] },
		),
		settings: pack.tagline ? { tagline: pack.tagline } : undefined,
		content: { theme: [theme], pages },
	} as unknown as SeedFile;
	const applied = await applySeed(db, seed, { onConflict: "update", includeContent: true, skipMediaDownload: true });

	const added = Object.keys(starter).length
		? await applySeed(db, { version: "1", content: starter } as unknown as SeedFile, { onConflict: "skip", includeContent: true, skipMediaDownload: true })
		: null;

	// Pages the pack doesn't have go to the trash (recoverable in the content manager).
	const keep = new Set(pages.map((page) => page.slug));
	const trashed: string[] = [];
	const all = (await repo.findMany("pages", { limit: 200 } as never)) as { items?: { id: string; slug: string | null }[] };
	for (const page of all.items ?? []) {
		if (page.slug && !keep.has(page.slug)) {
			await repo.delete("pages", page.id);
			trashed.push(page.slug);
		}
	}
	return json({ design: design.id, applied: applied.content ?? applied, starter: Object.keys(starter), added: added?.content ?? null, trashed });
};
