/**
 * Real EmDash proof that cover alt/caption are localized per row (step 11 phase 4 follow-up).
 *
 * The shared media library record carries no alt/caption (the ingestion writer uploads media
 * without locale-ambiguous metadata). Each listing row's image values are normalized by
 * EmDash's own content handlers, then read back from D1:
 *  - EN row keeps EN alt/caption on `cover`; ES row keeps ES alt/caption (no EN leakage);
 *  - `cover_meta` keeps bilingual `alt: {en, es}` and `caption: {en, es}` on both rows;
 *  - an ES row whose source alt/caption is null stays null/absent and never falls back to EN
 *    or the media filename.
 *
 *   node --experimental-transform-types --test site/tests/cover-localization.test.cjs
 */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");

const { Miniflare, convertV4MiniflareOptions } = require("miniflare");

const ROOT = join(__dirname, "..");
const TIMESTAMP = "2026-12-01T00:00:00.000Z";

function rowId(prefix, index) {
	return (prefix + index.toString(36).toUpperCase().padStart(25, "0")).slice(0, 26);
}

test("real EmDash rows keep per-locale cover alt/caption and cover_meta captions, with no EN fallback", async () => {
	const seed = JSON.parse(readFileSync(join(ROOT, "seed", "base.json"), "utf8"));
	const mf = new Miniflare(
		convertV4MiniflareOptions({
			script: "export default { fetch() { return new Response('ok') } }",
			modules: true,
			d1Databases: { DB: "cover-localization-test" },
		}),
	);
	try {
		const d1 = await mf.getD1Database("DB");
		const { Kysely } = await import("kysely");
		const { D1Dialect } = await import("kysely-d1");
		const emdash = await import("emdash");
		const { runMigrations } = await import("emdash/db");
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
			.bind(settingsId, "settings", "published", "en", settingsId, TIMESTAMP, TIMESTAMP, TIMESTAMP, 1, "Cover test", '["en","es"]', "en")
			.run();

		// What the writer's media_upload sends after the fix: no alt/caption on the shared record.
		const media = await new emdash.MediaRepository(db).create({
			filename: "fachada-jade.webp",
			mimeType: "image/webp",
			size: 1200,
			width: 1800,
			height: 1200,
			storageKey: "cover-localization-test.webp",
			contentHash: "b".repeat(64),
		});

		const coverValue = (alt, caption) => ({
			provider: "local",
			id: media.id,
			alt,
			caption,
			mimeType: "image/webp",
			filename: media.filename,
			width: 1800,
			height: 1200,
			meta: { storageKey: media.storageKey },
		});
		const listingData = (title, summary, cover, coverMeta) => ({
			title,
			summary,
			source: "srv-content-platform",
			source_id: title.toLowerCase().replace(/\s+/g, "-"),
			town_slug: "tulum",
			place_id: "place-tulum-01",
			availability: "available",
			withdrawn: false,
			cover,
			cover_meta: coverMeta,
		});

		const makeListing = async (slug, en, es) => {
			const createdEn = await emdash.handleContentCreate(db, "listings", { data: en, slug, locale: "en", status: "published" });
			assert.equal(createdEn.success, true, JSON.stringify(createdEn));
			const enId = createdEn.data.item.id;
			const createdEs = await emdash.handleContentCreate(db, "listings", {
				data: es,
				slug,
				locale: "es",
				translationOf: enId,
				status: "published",
			});
			assert.equal(createdEs.success, true, JSON.stringify(createdEs));
			const esId = createdEs.data.item.id;
			return { enId, esId };
		};

		// Listing 1: both locales sent alt and caption.
		const localized = await makeListing(
			"localized-cover",
			listingData("Localized Cover", "EN", coverValue("Jade facade", "Facade"), {
				alt: { en: "Jade facade", es: "Fachada de Jade" },
				caption: { en: "Facade", es: "Fachada" },
			}),
			listingData("Localized Cover ES", "ES", coverValue("Fachada de Jade", "Fachada"), {
				alt: { en: "Jade facade", es: "Fachada de Jade" },
				caption: { en: "Facade", es: "Fachada" },
			}),
		);

		// Listing 2: source sent EN alt/caption only; ES must stay null, never fall back to EN.
		const nullEs = await makeListing(
			"null-es-cover",
			listingData("Null ES Cover", "EN", coverValue("Showroom", "Showroom caption"), {
				alt: { en: "Showroom", es: null },
				caption: { en: "Showroom caption", es: null },
			}),
			listingData("Null ES Cover ES", "ES", coverValue(null, null), {
				alt: { en: "Showroom", es: null },
				caption: { en: "Showroom caption", es: null },
			}),
		);

		const read = async (id) =>
			d1.prepare("SELECT slug, locale, cover, cover_meta FROM ec_listings WHERE id = ?").bind(id).first();
		const parse = (row) => ({
			slug: row.slug,
			locale: row.locale,
			cover: row.cover ? JSON.parse(row.cover) : null,
			coverMeta: row.cover_meta ? JSON.parse(row.cover_meta) : null,
		});

		const locEn = parse(await read(localized.enId));
		const locEs = parse(await read(localized.esId));
		assert.equal(locEn.cover.alt, "Jade facade");
		assert.equal(locEn.cover.caption, "Facade");
		assert.equal(locEs.cover.alt, "Fachada de Jade");
		assert.equal(locEs.cover.caption, "Fachada");
		assert.deepEqual(locEn.coverMeta.alt, { en: "Jade facade", es: "Fachada de Jade" });
		assert.deepEqual(locEn.coverMeta.caption, { en: "Facade", es: "Fachada" });
		assert.deepEqual(locEs.coverMeta.alt, { en: "Jade facade", es: "Fachada de Jade" });
		assert.deepEqual(locEs.coverMeta.caption, { en: "Facade", es: "Fachada" });

		const nulEn = parse(await read(nullEs.enId));
		const nulEs = parse(await read(nullEs.esId));
		assert.equal(nulEn.cover.alt, "Showroom");
		assert.equal(nulEn.cover.caption, "Showroom caption");
		assert.equal(nulEs.cover.alt ?? null, null);
		assert.equal(nulEs.cover.caption ?? null, null);
		assert.notEqual(nulEs.cover.alt, "Showroom");
		assert.notEqual(nulEs.cover.caption, "Showroom caption");
		assert.notEqual(nulEs.cover.alt, media.filename);
		assert.deepEqual(nulEn.coverMeta.alt, { en: "Showroom", es: null });
		assert.deepEqual(nulEn.coverMeta.caption, { en: "Showroom caption", es: null });
		assert.deepEqual(nulEs.coverMeta.alt, { en: "Showroom", es: null });
		assert.deepEqual(nulEs.coverMeta.caption, { en: "Showroom caption", es: null });
	} finally {
		await mf.dispose();
	}
});
