/**
 * Bring an existing site's schema up to this template release. Called by the platform
 * after it uploads a release (packages/sites, syncSiteSchema).
 *
 * Additive only, and never touches what the owner made:
 * - the seed's collections, fields and block types are applied with "skip" (never its menus
 *   or settings: those are the owner's), so
 *   anything that exists is kept and only what is missing is created;
 * - seed content is added only for collections this sync created (for example the
 *   "code" collection's "site" entry), never for existing ones, so a page the owner
 *   deleted does not come back;
 * - a collection that already exists gets the fields the template added to it ("skip"
 *   leaves an existing collection whole, so this step adds them one by one);
 * - a blocks field whose allowed section types grew in the template gets the new types
 *   added to its list (a union: none are removed).
 */
import type { APIRoute } from "astro";
import { applySeed, BlockTypeRegistry, SchemaRegistry, type SeedFile } from "emdash";

import seedJson from "../../seed/seed.json";
import { platformAuth } from "../auth/config";
import { HEADER, verifyPlatformToken, type WeareheadlessAuthConfig } from "../auth/weareheadless";

export const prerender = false;

const seed = seedJson as unknown as SeedFile;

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
	const db = (locals.emdash?.db ?? holder?.instance?.db) as Parameters<typeof applySeed>[0] | undefined;
	if (!db) return json({ error: "EmDash is not initialized" }, 500);

	try {
	return await sync(db);
	} catch (error) {
		// A rejected seed used to surface as the 404 page, which the platform read as "still
		// starting" and retried for 90 s. Say what is wrong instead.
		console.error("[wh-schema-sync]", error);
		return json({ error: error instanceof Error ? error.message : String(error) }, 500);
	}
};

async function sync(db: Parameters<typeof applySeed>[0]): Promise<Response> {
	const registry = new SchemaRegistry(db);
	const before = new Set((await registry.listCollections()).map((collection) => collection.slug));
	const blockTypes = new BlockTypeRegistry(db);
	const blockTypesBefore = new Set((await blockTypes.listBlockTypes()).map((blockType: { slug: string }) => blockType.slug));

	// Schema only. EmDash's seeding rewrites every menu's items even with "skip", and fills
	// settings an owner left empty, so a sync that passed the whole seed reset owners' menus
	// to the template's on every release. The owner's menus and settings are theirs.
	const schemaOnly = { $schema: seed.$schema, version: seed.version, collections: seed.collections, blockTypes: seed.blockTypes } as SeedFile;
	const schema = await applySeed(db, schemaOnly, { onConflict: "skip", skipMediaDownload: true });

	const created = (seed.collections ?? []).map((collection) => collection.slug).filter((slug) => !before.has(slug));
	let content = null;
	if (created.length) {
		const only = Object.fromEntries(Object.entries(seed.content ?? {}).filter(([slug]) => created.includes(slug)));
		content = await applySeed(db, { ...seed, menus: [], content: only } as SeedFile, {
			onConflict: "skip",
			includeContent: true,
			skipMediaDownload: true,
		});
	}

	// Fields the template added to collections that already existed.
	const addedFields: string[] = [];
	for (const collection of seed.collections ?? []) {
		if (!before.has(collection.slug)) continue;
		const have = new Set(((await registry.getCollectionWithFields(collection.slug))?.fields ?? []).map((field) => field.slug));
		for (const field of collection.fields ?? []) {
			if (have.has(field.slug)) continue;
			// A reference field needs a relation row; none of the template's need one yet.
			if (field.type === "reference") continue;
			const f = field as typeof field & Record<string, unknown>;
			await registry.createField(collection.slug, {
				slug: field.slug,
				label: field.label,
				type: field.type,
				required: Boolean(f.required),
				unique: Boolean(f.unique),
				searchable: Boolean(f.searchable),
				indexed: Boolean(f.indexed),
				translatable: f.translatable as boolean | undefined,
				defaultValue: f.defaultValue,
				validation: f.validation as never,
				widget: f.widget as string | undefined,
				options: f.options as never,
			});
			addedFields.push(`${collection.slug}.${field.slug}`);
		}
	}

	const widened: string[] = [];
	for (const collection of seed.collections ?? []) {
		for (const field of collection.fields ?? []) {
			const wanted = (field as { validation?: { allowedTypes?: string[] } }).validation?.allowedTypes;
			if (field.type !== "blocks" || !wanted?.length) continue;
			const current = await registry.getField(collection.slug, field.slug);
			const have = current?.validation?.allowedTypes as string[] | undefined;
			if (!current || !have) continue;
			const missing = wanted.filter((type) => !have.includes(type));
			if (!missing.length) continue;
			await registry.updateField(collection.slug, field.slug, { validation: { ...current.validation, allowedTypes: [...have, ...missing] } });
			widened.push(`${collection.slug}.${field.slug}: +${missing.join(", +")}`);
		}
	}

	// Section types the template already had: a design may have added fields to one (an optional
	// field is a compatible change). Applied one by one, so one incompatible type names itself.
	const updatedBlockTypes: string[] = [];
	const incompatibleBlockTypes: string[] = [];
	for (const blockType of seed.blockTypes ?? []) {
		if (!blockTypesBefore.has(blockType.slug)) continue;
		try {
			await blockTypes.applySeedBlockType(blockType, "update");
			updatedBlockTypes.push(blockType.slug);
		} catch (error) {
			incompatibleBlockTypes.push(`${blockType.slug}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	// Collections the template keeps out of the content manager (the look and the code belong
	// to the webmaster chat): the template owns that flag, so it is brought up to date.
	const hidden: string[] = [];
	for (const collection of seed.collections ?? []) {
		const want = Boolean((collection as { hidden?: boolean }).hidden);
		const have = await registry.getCollection(collection.slug);
		if (have && Boolean(have.hidden) !== want) {
			await registry.updateCollection(collection.slug, { hidden: want });
			hidden.push(`${collection.slug}: ${want ? "hidden" : "shown"}`);
		}
	}

	return json({ schema, createdCollections: created, addedFields, content, widened, hidden, updatedBlockTypes, incompatibleBlockTypes });
}
