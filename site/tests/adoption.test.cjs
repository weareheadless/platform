/**
 * Real EmDash proof that an ingested item adopts legacy listing rows in place.
 *
 * Runs EmDash's own content handlers on a migrated local D1 with the template schema:
 *  - an EN/ES legacy pair (source NULL, source_id/slug present, shared translation_group) is
 *    updated with the writer's replace payload: same ids, slugs and translation_group, no new
 *    rows, source/source_id set, and legacy non-contract fields explicitly cleared (null);
 *  - a single legacy ES row is adopted and a new EN row is created with translationOf so both
 *    share the legacy row's translation_group;
 *  - a patch payload leaves legacy fields the item does not carry untouched.
 *
 *   node --experimental-transform-types --test site/tests/adoption.test.cjs
 */
const assert = require("node:assert/strict");
const { readFileSync, readdirSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const { Miniflare, convertV4MiniflareOptions } = require("miniflare");

const ROOT = join(__dirname, "..");
const TIMESTAMP = "2026-12-01T00:00:00.000Z";
// Must match LEGACY_NON_CONTRACT_FIELDS in apps/web/src/lib/ingest/site-writer.ts.
const LEGACY_NON_CONTRACT_FIELDS = [
	"amenities",
	"construction",
	"freshness",
	"freshness_as_of",
	"memo",
	"neighbourhood",
	"pois",
	"price_history",
	"price_per_sqm",
	"rating",
	"sold_pct",
	"town",
	"verdict",
];

function rowId(prefix, index) {
	return (prefix + index.toString(36).toUpperCase().padStart(25, "0")).slice(0, 26);
}

function emdashChunk(prefix) {
	const dir = join(ROOT, "node_modules", "emdash", "dist");
	const file = readdirSync(dir).find((name) => name.startsWith(`${prefix}-`) && name.endsWith(".mjs"));
	assert.ok(file, `EmDash dist chunk "${prefix}-*.mjs" not found`);
	return pathToFileURL(join(dir, file)).href;
}

test("real EmDash adoption updates legacy rows in place, keeps ids/slugs/groups, and clears legacy fields on replace", async () => {
	const seed = JSON.parse(readFileSync(join(ROOT, "seed", "base.json"), "utf8"));
	const mf = new Miniflare(
		convertV4MiniflareOptions({
			script: "export default { fetch() { return new Response('ok') } }",
			modules: true,
			d1Databases: { DB: "adoption-test" },
		}),
	);
	try {
		const d1 = await mf.getD1Database("DB");
		const { Kysely } = await import("kysely");
		const { D1Dialect } = await import("kysely-d1");
		const emdash = await import("emdash");
		const { runMigrations } = await import("emdash/db");
		const { validateContentData } = await import(emdashChunk("validation"));
		const db = new Kysely({ dialect: new D1Dialect({ database: d1 }) });
		await runMigrations(db);
		await emdash.applySeed(
			db,
			{ $schema: seed.$schema, version: seed.version, collections: seed.collections, blockTypes: seed.blockTypes },
			{ onConflict: "skip", skipMediaDownload: true },
		);

		const settingsId = rowId("S", 0);
		await d1
			.prepare(
				"INSERT INTO ec_site_settings (id, slug, status, locale, translation_group, created_at, updated_at, published_at, version, site_name, locales, default_locale) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
			)
			.bind(settingsId, "settings", "published", "en", settingsId, TIMESTAMP, TIMESTAMP, TIMESTAMP, 1, "Adoption test", '["en","es"]', "en")
			.run();

		const legacyData = (title, summary) => ({
			title,
			summary,
			source_id: "legacy-slug",
			// source intentionally absent (schema default NULL)
			town: "Legacy Town",
			town_slug: "tulum",
			neighbourhood: "Old Barrio",
			memo: "legacy memo",
			verdict: "legacy verdict",
			rating: "A",
			amenities: ["pool", "gym"],
			construction: "legacy construction note",
			freshness: "old",
			price_per_sqm: 1234,
			withdrawn: false,
		});
		const createdEn = await emdash.handleContentCreate(db, "listings", {
			data: legacyData("Legacy EN", "Legacy summary EN"),
			slug: "legacy-slug",
			locale: "en",
			status: "published",
		});
		assert.equal(createdEn.success, true, JSON.stringify(createdEn));
		const enId = createdEn.data.item.id;
		const createdEs = await emdash.handleContentCreate(db, "listings", {
			data: legacyData("Legacy ES", "Legacy summary ES"),
			slug: "legacy-slug",
			locale: "es",
			translationOf: enId,
			status: "published",
		});
		assert.equal(createdEs.success, true, JSON.stringify(createdEs));
		const esId = createdEs.data.item.id;
		const beforeRows = await d1
			.prepare("SELECT id, slug, locale, translation_group, source, source_id FROM ec_listings WHERE slug = ? ORDER BY locale")
			.bind("legacy-slug")
			.all();
		assert.equal(beforeRows.results.length, 2);
		const legacyGroup = beforeRows.results[0].translation_group;
		assert.equal(beforeRows.results[1].translation_group, legacyGroup);
		assert.equal(beforeRows.results[0].source, null);
		assert.equal(beforeRows.results[1].source, null);

		// Writer replace payload: contract fields + explicit nulls for legacy non-contract fields.
		const replacePayload = (title, summary) => {
			const data = {
				title,
				summary,
				source: "srv-content-platform",
				source_id: "legacy-slug",
				town_slug: "tulum",
				neighbourhood_slug: "aldea-zama",
				place_id: null,
				location_precision: "place",
				lat: 20.2114,
				lng: -87.4298,
				price_from: 250000,
				price_to: 420000,
				currency: "USD",
				price_sheet_date_min: "2026-11-30",
				price_sheet_date_max: "2026-12-15",
				price_sheet_date: "2026-12-15",
				price_date_basis: "printed",
				unit_inventory: [],
				availability: "available",
				delivery_status: "under_construction",
				delivery_date: "2027-06-30",
				bedrooms_min: 1,
				bedrooms_max: 3,
				size_m2_min: 62,
				size_m2_max: 138,
				bathrooms: 2,
				lot_area_m2_min: null,
				lot_area_m2_max: null,
				total_units: 42,
				developer: "Grupo Jade",
				property_types: ["condo"],
				updated_from_source_at: "2026-12-20T18:00:00Z",
				withdrawn: false,
				withdrawn_at: null,
				replacement_source_id: null,
				last_activity_at: "2026-12-15",
				construction_updates: null,
				cover: null,
				cover_meta: null,
				gallery: [],
				unit_types: "1, 2 & 3 Bedrooms",
				financing_plan: "30% down",
				notices: null,
			};
			for (const field of LEGACY_NON_CONTRACT_FIELDS) data[field] = null;
			return data;
		};
		const enPayload = replacePayload("Adopted EN", "Adopted summary EN");
		const esPayload = replacePayload("Adopted ES", "Adopted summary ES");
		const validation = await validateContentData(db, "listings", enPayload, { partial: true });
		assert.equal(validation.ok, true, JSON.stringify(validation));

		const enUpdate = await emdash.handleContentUpdate(db, "listings", enId, { data: enPayload, status: "published" });
		assert.equal(enUpdate.success, true, JSON.stringify(enUpdate));
		const esUpdate = await emdash.handleContentUpdate(db, "listings", esId, { data: esPayload, status: "published" });
		assert.equal(esUpdate.success, true, JSON.stringify(esUpdate));

		const after = await d1
			.prepare(
				"SELECT id, slug, locale, translation_group, source, source_id, title, town, memo, verdict, rating, amenities, construction, freshness, price_per_sqm, withdrawn FROM ec_listings WHERE slug = ? ORDER BY locale",
			)
			.bind("legacy-slug")
			.all();
		assert.equal(after.results.length, 2, "adoption creates no duplicate rows");
		assert.deepEqual(after.results.map((row) => row.id), [enId, esId], "same row ids");
		assert.deepEqual(after.results.map((row) => row.slug), ["legacy-slug", "legacy-slug"]);
		assert.deepEqual(after.results.map((row) => row.translation_group), [legacyGroup, legacyGroup]);
		assert.deepEqual(after.results.map((row) => row.source), ["srv-content-platform", "srv-content-platform"]);
		assert.deepEqual(after.results.map((row) => row.source_id), ["legacy-slug", "legacy-slug"]);
		assert.deepEqual(after.results.map((row) => row.title), ["Adopted EN", "Adopted ES"]);
		for (const row of after.results) {
			for (const field of ["town", "memo", "verdict", "rating", "amenities", "construction", "freshness", "price_per_sqm"]) {
				assert.equal(row[field], null, `${field} cleared on replace adoption`);
			}
			assert.equal(Number(row.withdrawn), 0);
		}

		// Patch payload: the writer does not send legacy non-contract fields; they stay untouched.
		const patchPayload = {
			title: "Patched EN",
			summary: "Patched summary EN",
			source: "srv-content-platform",
			source_id: "legacy-slug",
			town_slug: "tulum",
			availability: "available",
			withdrawn: false,
		};
		// Re-seed legacy values on the EN row to observe the patch behaviour.
		await d1
			.prepare("UPDATE ec_listings SET memo = ?, town = ?, amenities = ? WHERE id = ?")
			.bind("legacy memo kept", "Legacy Town kept", '["pool"]', enId)
			.run();
		const patchUpdate = await emdash.handleContentUpdate(db, "listings", enId, { data: patchPayload, status: "published" });
		assert.equal(patchUpdate.success, true, JSON.stringify(patchUpdate));
		const patched = await d1.prepare("SELECT title, memo, town, amenities, source, source_id FROM ec_listings WHERE id = ?").bind(enId).first();
		assert.equal(patched.title, "Patched EN");
		assert.equal(patched.source, "srv-content-platform");
		assert.equal(patched.memo, "legacy memo kept", "patch leaves legacy memo untouched");
		assert.equal(patched.town, "Legacy Town kept", "patch leaves legacy town untouched");

		// Single legacy ES row: adopt it and create EN with translationOf so both share its group.
		const soloEs = await emdash.handleContentCreate(db, "listings", {
			data: { ...legacyData("Solo ES", "Solo ES summary"), source_id: "legacy-solo" },
			slug: "legacy-solo",
			locale: "es",
			status: "published",
		});
		assert.equal(soloEs.success, true, JSON.stringify(soloEs));
		const soloEsId = soloEs.data.item.id;
		const soloBefore = await d1.prepare("SELECT id, translation_group, source FROM ec_listings WHERE id = ?").bind(soloEsId).first();
		assert.equal(soloBefore.source, null);
		const soloGroup = soloBefore.translation_group;

		const soloEsUpdate = await emdash.handleContentUpdate(db, "listings", soloEsId, {
			data: { ...replacePayload("Solo ES adopted", "Solo ES adopted summary"), source_id: "legacy-solo" },
			status: "published",
		});
		assert.equal(soloEsUpdate.success, true, JSON.stringify(soloEsUpdate));
		// The writer adopts the legacy row first, then creates the missing locale with
		// translationOf the updated row so EmDash inherits the ingested shared fields.
		const soloEnCreate = await emdash.handleContentCreate(db, "listings", {
			data: { ...replacePayload("Solo EN", "Solo EN summary"), source_id: "legacy-solo" },
			slug: "legacy-solo",
			locale: "en",
			translationOf: soloEsId,
			status: "published",
		});
		assert.equal(soloEnCreate.success, true, JSON.stringify(soloEnCreate));
		const soloEnId = soloEnCreate.data.item.id;
		const soloRows = await d1
			.prepare("SELECT id, slug, locale, translation_group, source, source_id, title FROM ec_listings WHERE slug = ? ORDER BY locale")
			.bind("legacy-solo")
			.all();
		assert.equal(soloRows.results.length, 2);
		assert.deepEqual(soloRows.results.map((row) => row.locale), ["en", "es"]);
		assert.equal(soloRows.results[1].id, soloEsId, "legacy ES row id kept");
		assert.equal(soloRows.results[0].id, soloEnId, "new EN row created");
		assert.deepEqual(soloRows.results.map((row) => row.translation_group), [soloGroup, soloGroup], "new row shares the legacy row's translation_group");
		assert.deepEqual(soloRows.results.map((row) => row.source), ["srv-content-platform", "srv-content-platform"]);
		assert.deepEqual(soloRows.results.map((row) => row.title), ["Solo EN", "Solo ES adopted"]);
	} finally {
		await mf.dispose();
	}
});
