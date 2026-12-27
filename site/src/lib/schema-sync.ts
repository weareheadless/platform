/**
 * Bring an existing site's schema up to this template release. Called by the platform
 * after it uploads a release (packages/sites, syncSiteSchema) and covered by the local D1
 * test in site/tests/schema-sync.test.mjs.
 *
 * Additive only, and never touches what the owner made:
 * - the seed's collections, fields and block types are applied with "skip" (never its menus
 *   or settings: those are the owner's), so anything that exists is kept and only what is
 *   missing is created;
 * - seed content is added only for collections this sync created (for example the
 *   "code" collection's "site" entry), never for existing ones, so a page the owner
 *   deleted does not come back;
 * - a collection that already exists gets the fields the template added to it ("skip"
 *   leaves an existing collection whole, so this step adds them one by one);
 * - a blocks field whose allowed section types grew in the template gets the new types
 *   added to its list (a union: none are removed);
 * - an existing scalar field the template marks `indexed: true` gets its query index and flag
 *   (additive: an index that already exists is left alone and none is ever removed);
 * - the engine's own media deduplication lookup gets its composite index (additive:
 *   `IF NOT EXISTS`, so a second sync is a no-op).
 */
import { applySeed, BlockTypeRegistry, SchemaRegistry, type SeedFile } from "emdash";
import { sql } from "kysely";
import { MEDIA_CONTENT_HASH_STATUS_INDEX_SQL } from "./media-index.ts";

export type SyncSchemaResult = {
	schema: Awaited<ReturnType<typeof applySeed>>;
	createdCollections: string[];
	addedFields: string[];
	content: Awaited<ReturnType<typeof applySeed>> | null;
	widened: string[];
	hidden: string[];
	indexedFields: string[];
	updatedBlockTypes: string[];
	incompatibleBlockTypes: string[];
	/** Existing fields whose template type changed in a storage-compatible way (for example a date-only field moved from `datetime` to `string`). */
	retypedFields: string[];
	/** Existing string fields whose template validation pattern was missing or different. */
	constrainedFields: string[];
	/** Existing shared fields the template now marks translatable (for example a listing cover whose alt/caption are per locale). */
	translatableFields: string[];
};

export async function syncSchema(db: Parameters<typeof applySeed>[0], seed: SeedFile): Promise<SyncSchemaResult> {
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

	// An existing row predates the additive `withdrawn` column, so adding it left the row NULL.
	// The template's default for every existing row is false (not withdrawn); normalise any
	// NULLs (a no-op when there are none) so reads that filter on `withdrawn = false` keep them.
	for (const collection of seed.collections ?? []) {
		if (!(collection.fields ?? []).some((field) => field.slug === "withdrawn")) continue;
		if (!/^[a-z][a-z0-9_]*$/.test(collection.slug)) continue;
		const current = await registry.getCollectionWithFields(collection.slug).catch(() => null);
		if (!current || !(current.fields ?? []).some((field) => field.slug === "withdrawn")) continue;
		await sql`UPDATE ${sql.ref(`ec_${collection.slug}`)} SET ${sql.ref("withdrawn")} = 0 WHERE ${sql.ref("withdrawn")} IS NULL`.execute(db as never);
	}

	// Query indexes the template added to fields that already exist on the site. Turning an
	// index on is additive (it creates a physical index and sets the flag); it never removes
	// an owner's index, so a second sync is a no-op.
	const indexedFields: string[] = [];
	for (const collection of seed.collections ?? []) {
		if (!before.has(collection.slug)) continue;
		const current = await registry.getCollectionWithFields(collection.slug).catch(() => null);
		if (!current) continue;
		const have = new Map((current.fields ?? []).map((field) => [field.slug, field]));
		for (const field of collection.fields ?? []) {
			if (!(field as { indexed?: boolean }).indexed) continue;
			const existingField = have.get(field.slug);
			if (!existingField || existingField.indexed) continue;
			await registry.updateField(collection.slug, field.slug, { indexed: true });
			indexedFields.push(`${collection.slug}.${field.slug}`);
		}
	}

	// EmDash deduplicates media with `SELECT * FROM media WHERE content_hash = ? AND status = ?`
	// (MediaRepository.findByContentHash). The core indexes cover one column each, so that lookup
	// can scan every ready row, even on a hash miss. The composite index serves both predicates.
	// Additive and idempotent (`IF NOT EXISTS`), so a second sync leaves it alone and none is removed.
	await sql.raw(MEDIA_CONTENT_HASH_STATUS_INDEX_SQL).execute(db as never);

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

	// Existing fields whose additive choices or repeater subfields grew in the template: a
	// select gains the new options (for example `delivery_status: delivered`) and a repeater
	// gains the new subfields (the gallery's media metadata), keeping every existing choice or
	// subfield and never changing a type. A second sync is a no-op.
	for (const collection of seed.collections ?? []) {
		if (!before.has(collection.slug)) continue;
		const currentCollection = await registry.getCollectionWithFields(collection.slug).catch(() => null);
		if (!currentCollection) continue;
		const bySlug = new Map((currentCollection.fields ?? []).map((field) => [field.slug, field]));
		for (const field of collection.fields ?? []) {
			const existingField = bySlug.get(field.slug);
			if (!existingField) continue;
			const wantedValidation = (field as { validation?: Record<string, unknown> }).validation;
			if (field.type === "select" && Array.isArray(wantedValidation?.options)) {
				const have = Array.isArray(existingField.validation?.options) ? (existingField.validation.options as string[]) : [];
				const missing = (wantedValidation.options as string[]).filter((option) => !have.includes(option));
				if (!missing.length) continue;
				await registry.updateField(collection.slug, field.slug, {
					validation: { ...existingField.validation, options: [...have, ...missing] },
				});
				widened.push(`${collection.slug}.${field.slug}: +${missing.join(", +")}`);
			} else if (field.type === "repeater" && Array.isArray(wantedValidation?.subFields)) {
				const have = Array.isArray(existingField.validation?.subFields) ? (existingField.validation.subFields as { slug: string; type: string }[]) : [];
				const haveSlugs = new Set(have.map((sub) => sub.slug));
				const missing = (wantedValidation.subFields as { slug: string; type: string }[]).filter((sub) => !haveSlugs.has(sub.slug));
				if (!missing.length) continue;
				await registry.updateField(collection.slug, field.slug, {
					validation: { ...existingField.validation, subFields: [...have, ...missing] },
				});
				widened.push(`${collection.slug}.${field.slug}: +${missing.map((sub) => sub.slug).join(", +")}`);
			}
		}
	}

	// Existing fields the template now marks translatable (for example `listings.cover`: its
	// image value carries per-locale alt/caption, so EmDash must not inherit/sync it across
	// translations). Marking a shared field translatable is additive: existing column values
	// stay as they are and future writes can differ per locale; never the reverse.
	const translatableFields: string[] = [];
	for (const collection of seed.collections ?? []) {
		if (!before.has(collection.slug)) continue;
		const current = await registry.getCollectionWithFields(collection.slug).catch(() => null);
		if (!current) continue;
		const fields = new Map((current.fields ?? []).map((field) => [field.slug, field]));
		for (const field of collection.fields ?? []) {
			if ((field as { translatable?: boolean }).translatable !== true) continue;
			const existing = fields.get(field.slug);
			if (!existing || existing.translatable) continue;
			await registry.updateField(collection.slug, field.slug, { translatable: true });
			translatableFields.push(`${collection.slug}.${field.slug}`);
		}
	}

	// Existing fields whose template type changed or whose string pattern was added.
	//
	// EmDash's updateField only allows retypes among string/text/slug, while both `datetime`
	// and `string` are stored in the same TEXT column. A template field may therefore move
	// from `datetime` to `string` (calendar dates such as the listings price dates and
	// last_activity_at are not instants); the column and its values stay untouched, and the
	// field's validation (for example a YYYY-MM-DD pattern) is then applied through the
	// registry so caches and media-usage bookkeeping follow the normal path. Other type
	// changes are left alone: they still require an explicit migration.
	const retypedFields: string[] = [];
	const constrainedFields: string[] = [];
	const SAFE_TEXT_RETYPES = new Set(["datetime->string"]);
	for (const collection of seed.collections ?? []) {
		if (!before.has(collection.slug)) continue;
		const current = await registry.getCollectionWithFields(collection.slug).catch(() => null);
		if (!current) continue;
		const fields = new Map((current.fields ?? []).map((field) => [field.slug, field]));
		for (const field of collection.fields ?? []) {
			const existing = fields.get(field.slug);
			if (!existing) continue;
			const wanted = field as typeof field & { validation?: Record<string, unknown> | null };
			const validation = wanted.validation ?? null;
			if (existing.type !== field.type) {
				if (!SAFE_TEXT_RETYPES.has(`${existing.type}->${field.type}`)) continue;
				await sql`UPDATE _emdash_fields SET type = ${field.type} WHERE id = ${existing.id}`.execute(db as never);
				await registry.updateField(collection.slug, field.slug, { validation: validation as never });
				retypedFields.push(`${collection.slug}.${field.slug}`);
				continue;
			}
			if (field.type === "string" && validation && typeof validation.pattern === "string" && existing.validation?.pattern !== validation.pattern) {
				await registry.updateField(collection.slug, field.slug, {
					validation: { ...(existing.validation ?? {}), ...validation } as never,
				});
				constrainedFields.push(`${collection.slug}.${field.slug}`);
			}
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

	return { schema, createdCollections: created, addedFields, content, widened, hidden, indexedFields, updatedBlockTypes, incompatibleBlockTypes, retypedFields, constrainedFields, translatableFields };
}
