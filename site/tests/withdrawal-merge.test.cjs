/**
 * Real EmDash proof that a withdrawal tombstone merges into the stored listing instead of
 * replacing it (step 11 phase 4 follow-up).
 *
 * Seeds the template listings/places/site_settings schema in a migrated local D1, writes an
 * EN/ES listing through EmDash's own content handlers, applies the writer's merged tombstone
 * (every stored field plus withdrawn/withdrawn_at/availability/replacement_source_id), then runs
 * the composed withdrawn gate: the 410 page still links to the town page and the row keeps its
 * town_slug, title and place_id. Nothing here uses the dashboard's FakeSiteMcp.
 *
 *   node --experimental-transform-types --test site/tests/withdrawal-merge.test.cjs
 */
const assert = require("node:assert/strict");
const { readFileSync, readdirSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const { Miniflare, convertV4MiniflareOptions } = require("miniflare");

const ROOT = join(__dirname, "..");
const TIMESTAMP = "2026-12-01T00:00:00.000Z";
const ACCEPTED_AT = "2026-12-21T14:40:27.000Z";

function rowId(prefix, index) {
	return (prefix + index.toString(36).toUpperCase().padStart(25, "0")).slice(0, 26);
}

function emdashChunk(prefix) {
	const dir = join(ROOT, "node_modules", "emdash", "dist");
	const file = readdirSync(dir).find((name) => name.startsWith(`${prefix}-`) && name.endsWith(".mjs"));
	assert.ok(file, `EmDash dist chunk "${prefix}-*.mjs" not found`);
	return pathToFileURL(join(dir, file)).href;
}

test("real EmDash withdrawal write merges and the 410 still links to the town", async () => {
	const seed = JSON.parse(readFileSync(join(ROOT, "seed", "base.json"), "utf8"));
	const mf = new Miniflare(
		convertV4MiniflareOptions({
			script: "export default { fetch() { return new Response('ok') } }",
			modules: true,
			d1Databases: { DB: "withdrawal-merge-test" },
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
			.bind(settingsId, "settings", "published", "en", settingsId, TIMESTAMP, TIMESTAMP, TIMESTAMP, 1, "Merge test", '["en","es"]', "en")
			.run();

		const placeColumns = "id, slug, status, locale, translation_group, created_at, updated_at, published_at, version, title, town_slug";
		const placeValues = (id, locale, title) => [id, "tulum", "published", locale, "place-group", TIMESTAMP, TIMESTAMP, TIMESTAMP, 1, title, "tulum"];
		await d1.batch([
			d1.prepare(`INSERT INTO ec_places (${placeColumns}) VALUES (${new Array(11).fill("?").join(",")})`).bind(...placeValues("P1", "en", "Tulum")),
			d1.prepare(`INSERT INTO ec_places (${placeColumns}) VALUES (${new Array(11).fill("?").join(",")})`).bind(...placeValues("P2", "es", "Tulum ES")),
		]);

		const listingData = (title, summary) => ({
			title,
			summary,
			source: "srv-content-platform",
			source_id: "withdraw-write",
			town_slug: "tulum",
			neighbourhood_slug: "aldea-zama",
			place_id: "place-tulum-01",
			availability: "available",
			price_sheet_date: "2026-12-15",
			price_sheet_date_min: "2026-11-30",
			price_sheet_date_max: "2026-12-15",
			last_activity_at: "2026-12-15",
			updated_from_source_at: "2026-12-20T18:00:00Z",
			withdrawn: false,
		});
		const enCreate = await emdash.handleContentCreate(db, "listings", {
			data: listingData("Withdraw Write", "Written before withdrawal"),
			slug: "withdraw-write",
			locale: "en",
			status: "published",
		});
		assert.equal(enCreate.success, true, JSON.stringify(enCreate));
		const enId = enCreate.data.item.id;
		const esCreate = await emdash.handleContentCreate(db, "listings", {
			data: listingData("Withdraw Write ES", "Escrito antes de retirar"),
			slug: "withdraw-write",
			locale: "es",
			translationOf: enId,
			status: "published",
		});
		assert.equal(esCreate.success, true, JSON.stringify(esCreate));
		const esId = esCreate.data.item.id;

		const repo = new emdash.ContentRepository(db);
		const enBefore = await repo.findById("listings", enId);
		assert.equal(enBefore.data.town_slug, "tulum");
		// What the ingestion writer sends: the stored row data merged with the tombstone fields.
		const tombstoneData = {
			...enBefore.data,
			withdrawn: true,
			withdrawn_at: ACCEPTED_AT,
			availability: "available",
			replacement_source_id: null,
		};
		const validation = await validateContentData(db, "listings", tombstoneData, { partial: true });
		assert.equal(validation.ok, true, JSON.stringify(validation));

		const enUpdate = await emdash.handleContentUpdate(db, "listings", enId, {
			data: tombstoneData,
			status: "published",
		});
		assert.equal(enUpdate.success, true, JSON.stringify(enUpdate));
		const esBefore = await repo.findById("listings", esId);
		const esUpdate = await emdash.handleContentUpdate(db, "listings", esId, {
			data: { ...esBefore.data, withdrawn: true, withdrawn_at: ACCEPTED_AT, availability: "available", replacement_source_id: null },
			status: "published",
		});
		assert.equal(esUpdate.success, true, JSON.stringify(esUpdate));

		// The withdrawal write kept every other stored field (town_slug above all).
		const row = await d1
			.prepare("SELECT town_slug, title, summary, place_id, availability, withdrawn, withdrawn_at, replacement_source_id, source, source_id FROM ec_listings WHERE id = ?")
			.bind(enId)
			.first();
		assert.equal(row.town_slug, "tulum");
		assert.equal(row.title, "Withdraw Write");
		assert.equal(row.summary, "Written before withdrawal");
		assert.equal(row.place_id, "place-tulum-01");
		assert.equal(row.availability, "available");
		assert.equal(Number(row.withdrawn), 1);
		assert.equal(row.withdrawn_at, ACCEPTED_AT);
		assert.equal(row.replacement_source_id, null);
		// The ingested-row marker survives a tombstone merge (source has no schema default).
		assert.equal(row.source, "srv-content-platform");
		assert.equal(row.source_id, "withdraw-write");

		const manifest = {
			version: 1,
			routes: [{ path: "/" }],
			collections: {
				listings: { en: "/listings/{slug}", es: "/listings/{slug}" },
				places: { en: "/towns/{slug}", es: "/towns/{slug}" },
			},
		};
		const assets = {
			async fetch(request) {
				const pathname = new URL(request.url).pathname;
				if (pathname === "/_front/front-routes.json") return new Response(JSON.stringify(manifest), { status: 200, headers: { "content-type": "application/json" } });
				return new Response("not found", { status: 404 });
			},
		};
		const env = { SITE_ID: "merge-test", FRONT_VERSION: "v1", DB: d1, ASSETS: assets };
		const { handleWithdrawnGate, clearWithdrawnGateCache } = await import(pathToFileURL(join(ROOT, "..", "compose", "withdrawn-gate.mjs")).href);
		clearWithdrawnGateCache();

		const en = await handleWithdrawnGate(new Request("https://site.test/listings/withdraw-write"), env);
		assert.ok(en, "withdrawn EN listing answers 410");
		assert.equal(en.status, 410);
		const enHtml = await en.text();
		assert.match(enHtml, /No longer listed/);
		assert.match(enHtml, /href="\/towns\/tulum"/);
		assert.match(enHtml, /View Tulum/);

		const es = await handleWithdrawnGate(new Request("https://site.test/es/listings/withdraw-write"), env);
		assert.ok(es, "withdrawn ES listing answers 410");
		assert.equal(es.status, 410);
		const esHtml = await es.text();
		assert.match(esHtml, /href="\/es\/towns\/tulum"/);
		assert.match(esHtml, /Ver Tulum ES/);
	} finally {
		await mf.dispose();
	}
});
