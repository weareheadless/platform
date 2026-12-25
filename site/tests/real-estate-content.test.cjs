/**
 * Local D1 proof that the generic real-estate content types (`listings`, `places`, `signals`,
 * `datasets`) in `site/seed/base.json` work through content contract v2: indexed filters the
 * front and step-11 ingestion rely on, locale-scoped rows paired by translation group, and the
 * site-level dataset snapshot.
 *
 *   node --experimental-transform-types --test site/tests/real-estate-content.test.cjs
 */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const { Miniflare, convertV4MiniflareOptions } = require("miniflare");

const ROOT = join(__dirname, "..");
const TIMESTAMP = "2026-12-01T00:00:00.000Z";

function rowId(prefix, index) {
	return (prefix + index.toString(36).toUpperCase().padStart(25, "0")).slice(0, 26);
}

function listingRow({ id, slug, locale, group, title, summary, townSlug, priceFrom, currency, deliveryStatus, bedroomsMin, status = "published", withdrawn = 0, cover = null }) {
	return {
		columns: [
			"id", "slug", "status", "created_at", "updated_at", "published_at", "version", "locale", "translation_group",
			"title", "summary", "source_id", "town", "town_slug", "price_from", "currency", "delivery_status", "bedrooms_min",
			"gallery", "cover", "withdrawn",
		],
		values: [
			id, slug, status, TIMESTAMP, TIMESTAMP, status === "published" ? TIMESTAMP : null, 1, locale, group,
			title, summary, slug, townSlug, townSlug, priceFrom, currency, deliveryStatus, bedroomsMin,
			null, cover, withdrawn,
		],
	};
}

test("real-estate collections read through content v2 on a bilingual local D1", async (t) => {
	const seed = JSON.parse(readFileSync(join(ROOT, "seed", "base.json"), "utf8"));
	const collections = seed.collections.filter((collection) => ["listings", "places", "signals", "datasets", "site_settings"].includes(collection.slug));
	const mf = new Miniflare(
		convertV4MiniflareOptions({
			script: "export default { fetch() { return new Response('ok') } }",
			modules: true,
			d1Databases: { DB: "real-estate-content-test" },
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
			{ $schema: seed.$schema, version: seed.version, collections, blockTypes: [] },
			{ onConflict: "skip", skipMediaDownload: true },
		);

		const { entries, entry, translations, ContentV2Error } = await import(pathToFileURL(join(ROOT, "src", "lib", "content-v2.ts")).href);
		const { generateMultilingualSitemap, generateCollectionSitemap, collectionSitemapEntries } = await import(
			pathToFileURL(join(ROOT, "src", "lib", "sitemap-i18n.ts")).href
		);

		const settingsId = rowId("S", 0);
		await d1
			.prepare(
				"INSERT INTO ec_site_settings (id, slug, status, locale, translation_group, created_at, updated_at, published_at, version, site_name, locales, default_locale) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
			)
			.bind(settingsId, "settings", "published", "en", settingsId, TIMESTAMP, TIMESTAMP, TIMESTAMP, 1, "Bilingual Real Estate", '["en","es"]', "en")
			.run();

		const items = [
			{ key: "tulum-1", townSlug: "tulum", priceFrom: 350000, currency: "MXN", deliveryStatus: "ready", bedroomsMin: 2 },
			{ key: "tulum-2", townSlug: "tulum", priceFrom: 420000, currency: "MXN", deliveryStatus: "ready", bedroomsMin: 2 },
			{ key: "tulum-3", townSlug: "tulum", priceFrom: 150000, currency: "MXN", deliveryStatus: "presale", bedroomsMin: 1 },
			{ key: "playa-1", townSlug: "playa-del-carmen", priceFrom: 900000, currency: "USD", deliveryStatus: "under_construction", bedroomsMin: 3 },
			{ key: "noprice", townSlug: "tulum", priceFrom: null, currency: null, deliveryStatus: "ready", bedroomsMin: 1 },
		];
		const ids = new Map();
		const listingRows = [];
		items.forEach((item, index) => {
			const group = rowId("A", index);
			const enId = rowId("A", index);
			const esId = rowId("B", index);
			ids.set(item.key, { group, enId, esId });
			listingRows.push(listingRow({ id: enId, slug: item.key, locale: "en", group, title: `Listing ${item.key}`, summary: `Summary ${item.key} EN`, ...item }));
			listingRows.push(listingRow({ id: esId, slug: item.key, locale: "es", group, title: `Listing ${item.key}`, summary: `Resumen ${item.key} ES`, ...item }));
		});
		// A published EN listing with a draft ES sibling: drafts stay out of reads and translations.
		const draftEn = rowId("D", 0);
		const draftEs = rowId("E", 0);
		listingRows.push(listingRow({ id: draftEn, slug: "draft-sibling", locale: "en", group: draftEn, title: "Draft sibling", summary: "EN only", townSlug: "tulum", priceFrom: 100000, currency: "MXN", deliveryStatus: "ready", bedroomsMin: 1 }));
		listingRows.push(listingRow({ id: draftEs, slug: "draft-sibling", locale: "es", group: draftEn, title: "Draft sibling ES", summary: "Borrador", townSlug: "tulum", priceFrom: 100000, currency: "MXN", deliveryStatus: "ready", bedroomsMin: 1, status: "draft" }));
		// Withdrawn tombstones (both locales) and a group with one withdrawn sibling.
		const goneGroup = rowId("W", 0);
		listingRows.push(listingRow({ id: rowId("W", 1), slug: "gone", locale: "en", group: goneGroup, title: "Gone", summary: "Withdrawn", townSlug: "tulum", priceFrom: 100000, currency: "MXN", deliveryStatus: "ready", bedroomsMin: 1, withdrawn: 1 }));
		listingRows.push(listingRow({ id: rowId("W", 2), slug: "gone", locale: "es", group: goneGroup, title: "Gone", summary: "Retirado", townSlug: "tulum", priceFrom: 100000, currency: "MXN", deliveryStatus: "ready", bedroomsMin: 1, withdrawn: 1 }));
		const halfGroup = rowId("W", 3);
		listingRows.push(listingRow({ id: rowId("W", 4), slug: "half-gone", locale: "en", group: halfGroup, title: "Half gone", summary: "Withdrawn EN", townSlug: "tulum", priceFrom: 100000, currency: "MXN", deliveryStatus: "ready", bedroomsMin: 1, withdrawn: 1 }));
		listingRows.push(listingRow({ id: rowId("W", 5), slug: "half-gone", locale: "es", group: halfGroup, title: "Half gone", summary: "Activo ES", townSlug: "tulum", priceFrom: 100000, currency: "MXN", deliveryStatus: "ready", bedroomsMin: 1 }));
		// Cover rows for the front publish requirement: both locales covered, and only EN covered.
		const cover = JSON.stringify({ id: "cover-media", provider: "local", filename: "cover.webp", mimeType: "image/webp", width: 1600, height: 900, alt: "Cover", caption: "Cover" });
		const coveredGroup = rowId("C", 0);
		listingRows.push(listingRow({ id: rowId("C", 1), slug: "with-cover", locale: "en", group: coveredGroup, title: "With cover", summary: "Cover EN", townSlug: "akumal", priceFrom: 200000, currency: "MXN", deliveryStatus: "ready", bedroomsMin: 2, cover }));
		listingRows.push(listingRow({ id: rowId("C", 2), slug: "with-cover", locale: "es", group: coveredGroup, title: "With cover", summary: "Portada ES", townSlug: "akumal", priceFrom: 200000, currency: "MXN", deliveryStatus: "ready", bedroomsMin: 2, cover }));
		const halfCoverGroup = rowId("C", 3);
		listingRows.push(listingRow({ id: rowId("C", 4), slug: "half-cover", locale: "en", group: halfCoverGroup, title: "Half cover", summary: "Cover EN only", townSlug: "akumal", priceFrom: 210000, currency: "MXN", deliveryStatus: "ready", bedroomsMin: 2, cover }));
		listingRows.push(listingRow({ id: rowId("C", 5), slug: "half-cover", locale: "es", group: halfCoverGroup, title: "Half cover", summary: "Sin portada", townSlug: "akumal", priceFrom: 210000, currency: "MXN", deliveryStatus: "ready", bedroomsMin: 2, cover: null }));
		for (let index = 0; index < listingRows.length; index += 25) {
			const chunk = listingRows.slice(index, index + 25);
			await d1.batch(
				chunk.map(({ columns, values }) => d1.prepare(`INSERT INTO ec_listings (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`).bind(...values)),
			);
		}

		const place = (id, slug, locale, group, title, summary, facts) => ({
			columns: ["id", "slug", "status", "created_at", "updated_at", "published_at", "version", "locale", "translation_group", "title", "summary", "town_slug", "facts", "bounds", "cover"],
			values: [id, slug, "published", TIMESTAMP, TIMESTAMP, TIMESTAMP, 1, locale, group, title, summary, slug, JSON.stringify(facts), JSON.stringify({ lat_min: 18.6, lat_max: 18.7, lng_min: -88.4, lng_max: -88.3 }), null],
		});
		const tulumPlaceId = rowId("P", 0);
		await d1.batch([
			d1.prepare(`INSERT INTO ec_places (${place().columns.join(",")}) VALUES (${place().columns.map(() => "?").join(",")})`).bind(...place(tulumPlaceId, "tulum", "en", tulumPlaceId, "Tulum", "Tulum, Quintana Roo", { town: "Tulum", listings: 4 }).values),
			d1.prepare(`INSERT INTO ec_places (${place().columns.join(",")}) VALUES (${place().columns.map(() => "?").join(",")})`).bind(...place(rowId("P", 1), "playa-del-carmen", "en", rowId("P", 1), "Playa del Carmen", "Playa del Carmen, Quintana Roo", { town: "Playa del Carmen", listings: 1 }).values),
		]);

		const signal = (id, slug, locale, group, headline, at, listingSourceId = "tulum-1") => ({
			columns: ["id", "slug", "status", "created_at", "updated_at", "published_at", "version", "locale", "translation_group", "source_id", "headline", "category", "town_slug", "listing_source_id", "at", "deltas"],
			values: [id, slug, "published", TIMESTAMP, TIMESTAMP, TIMESTAMP, 1, locale, group, slug, headline, "price", "tulum", listingSourceId, at, JSON.stringify({ change_pct: -4.2 })],
		});
		const signalEn = rowId("G", 0);
		const signalEs = rowId("G", 1);
		const signal2 = rowId("G", 2);
		await d1.batch([
			d1.prepare(`INSERT INTO ec_signals (${signal().columns.join(",")}) VALUES (${signal().columns.map(() => "?").join(",")})`).bind(...signal(signalEn, "sg_price_tulum_1", "en", signalEn, "Price cut at Listing tulum-1", "2026-12-17T19:53:43.715Z").values),
			d1.prepare(`INSERT INTO ec_signals (${signal().columns.join(",")}) VALUES (${signal().columns.map(() => "?").join(",")})`).bind(...signal(signalEs, "sg_price_tulum_1", "es", signalEn, "Baja de precio en Listing tulum-1", "2026-12-17T19:53:43.715Z").values),
			d1.prepare(`INSERT INTO ec_signals (${signal().columns.join(",")}) VALUES (${signal().columns.map(() => "?").join(",")})`).bind(...signal(signal2, "sg_inventory_tulum_2", "en", signal2, "New inventory at Listing tulum-2", "2026-12-18T08:00:00.000Z", "tulum-2").values),
		]);

		const dataset = (id, locale, title) => ({
			columns: ["id", "slug", "status", "created_at", "updated_at", "published_at", "version", "locale", "translation_group", "title", "data", "as_of"],
			values: [
				id, "fx", "published", TIMESTAMP, TIMESTAMP, TIMESTAMP, 1, locale, "fx-group", title,
				JSON.stringify({ base: "USD", rates: { MXN: 19.8474, CAD: 1.4374, EUR: 0.9269 }, as_of: "2026-12-14T11:15:06.990192+00:00" }),
				"2026-12-14T11:15:06.990192+00:00",
			],
		});
		await d1.batch([
			d1.prepare(`INSERT INTO ec_datasets (${dataset("D", "en", "Exchange rates").columns.join(",")}) VALUES (${dataset("D", "en", "Exchange rates").columns.map(() => "?").join(",")})`).bind(...dataset("fx-en", "en", "Exchange rates").values),
			d1.prepare(`INSERT INTO ec_datasets (${dataset("D", "es", "Tipos de cambio").columns.join(",")}) VALUES (${dataset("D", "es", "Tipos de cambio").columns.map(() => "?").join(",")})`).bind(...dataset("fx-es", "es", "Tipos de cambio").values),
		]);

		await t.test("listings filter on the indexed catalogue fields and pair EN/ES by translation group", async () => {
			const tulum = await entries(db, { collection: "listings", locale: "en", where: { town_slug: "tulum" } });
			assert.deepEqual(tulum.entries.map((item) => item.slug).sort(), ["draft-sibling", "noprice", "tulum-1", "tulum-2", "tulum-3"]);

			const readyMxnTwoBeds = await entries(db, {
				collection: "listings",
				locale: "en",
				where: { town_slug: "tulum", delivery_status: "ready", currency: "MXN", bedrooms_min: 2 },
				orderBy: { price_from: "asc" },
			});
			assert.deepEqual(readyMxnTwoBeds.entries.map((item) => item.slug), ["tulum-1", "tulum-2"]);
			assert.equal(readyMxnTwoBeds.entries[0].data.price_from, 350000);
			assert.equal(readyMxnTwoBeds.entries[0].data.gallery ?? null, null);
			assert.equal(readyMxnTwoBeds.entries[0].data.cover ?? null, null);

			const range = await entries(db, { collection: "listings", locale: "en", where: { price_from: { gte: 300000, lte: 420000 } }, orderBy: { price_from: "asc" } });
			assert.deepEqual(range.entries.map((item) => item.slug), ["tulum-1", "tulum-2"]);
			const inList = await entries(db, { collection: "listings", locale: "en", where: { delivery_status: ["presale", "under_construction"] } });
			assert.deepEqual(inList.entries.map((item) => item.slug).sort(), ["playa-1", "tulum-3"]);
			const unpriced = await entries(db, { collection: "listings", locale: "en", where: { currency: null } });
			assert.deepEqual(unpriced.entries.map((item) => item.slug), ["noprice"]);

			// The ES locale has its own prose and the same facts; the draft ES sibling is never listed.
			const es = await entries(db, { collection: "listings", locale: "es", where: { town_slug: "tulum", bedrooms_min: 2 } });
			assert.deepEqual(es.entries.map((item) => item.slug).sort(), ["tulum-1", "tulum-2"]);
			assert.ok(es.entries.every((item) => item.locale === "es" && item.id.startsWith("B")));
			assert.ok(es.entries.some((item) => item.data.summary === "Resumen tulum-1 ES"));
			const esOne = await entry(db, { collection: "listings", slug: "tulum-1", locale: "es" });
			assert.equal(esOne.entry.id, ids.get("tulum-1").esId);
			assert.equal(esOne.entry.translationGroup, ids.get("tulum-1").group);
			assert.equal(esOne.entry.data.summary, "Resumen tulum-1 ES");
			assert.equal((await entry(db, { collection: "listings", slug: "draft-sibling", locale: "es" })).entry, null);

			const group = await translations(db, { collection: "listings", id: ids.get("tulum-1").enId });
			assert.equal(group.translationGroup, ids.get("tulum-1").group);
			assert.deepEqual(group.translations, [
				{ id: ids.get("tulum-1").enId, locale: "en", slug: "tulum-1" },
				{ id: ids.get("tulum-1").esId, locale: "es", slug: "tulum-1" },
			]);
			const draftGroup = await translations(db, { collection: "listings", id: draftEn });
			assert.deepEqual(draftGroup.translations, [{ id: draftEn, locale: "en", slug: "draft-sibling" }]);

			// Withdrawn tombstones leave public lists and translations; `entry` still resolves one
			// so the site can answer 410. A group's active sibling is listed alone.
			const allEn = await entries(db, { collection: "listings", locale: "en", limit: 100 });
			assert.equal(allEn.entries.some((item) => item.slug === "gone" || item.slug === "half-gone"), false, "withdrawn rows are not listed");
			const projectedEn = await entries(db, { collection: "listings", locale: "en", fields: ["title"], limit: 100 });
			assert.equal(projectedEn.entries.some((item) => item.slug === "gone" || item.slug === "half-gone"), false, "projection retains the withdrawn predicate");
			assert.equal(allEn.entries.some((item) => item.slug === "tulum-1"), true);
			const tombstone = await entry(db, { collection: "listings", slug: "gone", locale: "en" });
			assert.equal(tombstone.entry?.slug, "gone");
			assert.equal(Number(tombstone.entry?.data.withdrawn), 1);
			assert.equal((await entry(db, { collection: "listings", slug: "gone", locale: "es" })).entry?.data.summary, "Retirado");
			const goneTranslations = await translations(db, { collection: "listings", id: "gone" });
			assert.deepEqual(goneTranslations, { translationGroup: null, translations: [] });
			const halfTranslations = await translations(db, { collection: "listings", id: rowId("W", 5) });
			assert.deepEqual(halfTranslations.translations, [{ id: rowId("W", 5), locale: "es", slug: "half-gone" }]);

			// Sitemaps drop withdrawn rows too.
			const collections = { listings: { en: "/listings/{slug}", es: "/listings/{slug}" } };
			const xml = await generateMultilingualSitemap(db, { collection: "listings", page: 1, origin: "https://example.test" }, { locales: ["en", "es"], defaultLocale: "en" }, collections);
			assert.ok(xml.includes("/listings/tulum-1"));
			assert.ok(!xml.includes("example.test/listings/gone"));
			assert.ok(!xml.includes("example.test/listings/half-gone"));
			assert.ok(xml.includes("example.test/es/listings/half-gone"), "the active sibling stays listed in its own locale");
			const sitemapPages = await collectionSitemapEntries(db, "listings", { locales: ["en", "es"], defaultLocale: "en" }, collections);
			assert.equal(sitemapPages?.length, 1);

			// A front publish requirement (`require`) filters sitemap rows per row, and the index
			// reflects only qualifying rows. It does not filter content-v2 reads: held rows stay data.
			const requiredCollections = {
				listings: { en: "/listings/{slug}", es: "/listings/{slug}", require: ["cover"] },
			};
			const requiredXml = await generateMultilingualSitemap(
				db,
				{ collection: "listings", page: 1, origin: "https://example.test" },
				{ locales: ["en", "es"], defaultLocale: "en" },
				requiredCollections,
			);
			assert.ok(requiredXml);
			assert.match(requiredXml, /<loc>https:\/\/example\.test\/listings\/with-cover<\/loc>/);
			assert.match(requiredXml, /<loc>https:\/\/example\.test\/es\/listings\/with-cover<\/loc>/);
			// Coverage is per locale row: the covered EN row is listed, the uncovered ES sibling is
			// absent from both the URL list and the alternates.
			const halfCover = requiredXml.slice(requiredXml.indexOf("<loc>https://example.test/listings/half-cover</loc>"));
			const halfCoverEnd = halfCover.indexOf("</url>");
			assert.match(halfCover.slice(0, halfCoverEnd), /hreflang="en"/);
			assert.doesNotMatch(halfCover.slice(0, halfCoverEnd), /hreflang="es"/);
			assert.doesNotMatch(requiredXml, /\/es\/listings\/half-cover/);
			for (const slug of ["tulum-1", "noprice", "draft-sibling", "gone", "half-gone"]) {
				assert.doesNotMatch(requiredXml, new RegExp(`example\\.test(?:/es)?/listings/${slug}`), `${slug} has no cover`);
			}
			// Content v2 still lists coverless rows and returns their entry: sitemap is filtered, data is not.
			const coverless = await entries(db, { collection: "listings", locale: "en", where: { town_slug: "tulum" } });
			assert.ok(coverless.entries.some((item) => item.slug === "tulum-1" && (item.data.cover ?? null) === null));
			assert.ok((await entry(db, { collection: "listings", slug: "tulum-1", locale: "en" })).entry);
			// The single-locale renderer applies the same requirement.
			const singleRequired = await generateCollectionSitemap(
				db,
				{ collection: "listings", page: 1, origin: "https://example.test" },
				{ locales: ["en"], defaultLocale: "en" },
				requiredCollections,
			);
			assert.ok(singleRequired);
			assert.match(singleRequired, /<loc>https:\/\/example\.test\/listings\/with-cover<\/loc>/);
			assert.match(singleRequired, /<loc>https:\/\/example\.test\/listings\/half-cover<\/loc>/);
			assert.doesNotMatch(singleRequired, /tulum-1|noprice|draft-sibling|gone/);
			// The index only counts qualifying rows, and omits the collection when none qualify.
			assert.deepEqual(
				(await collectionSitemapEntries(db, "listings", { locales: ["en", "es"], defaultLocale: "en" }, requiredCollections))?.map(({ collection, page }) => [collection, page]),
				[["listings", 1]],
			);
			const noCoverCollection = { places: { en: "/towns/{slug}", es: "/towns/{slug}", require: ["cover"] } };
			const siteLocales = { locales: ["en", "es"], defaultLocale: "en" };
			assert.equal(await generateMultilingualSitemap(db, { collection: "places", page: 1, origin: "https://example.test" }, siteLocales, noCoverCollection), null);
			assert.equal(await collectionSitemapEntries(db, "places", siteLocales, noCoverCollection), null);

			// Unindexed custom fields stay rejected as filters and sort keys.
			await assert.rejects(entries(db, { collection: "listings", locale: "en", where: { title: "Listing tulum-1" } }), ContentV2Error);
			await assert.rejects(entries(db, { collection: "listings", locale: "en", orderBy: { title: "asc" } }), ContentV2Error);
		});

		await t.test("places, signals and datasets read through the same contract", async () => {
			const place = await entry(db, { collection: "places", slug: "tulum", locale: "en" });
			assert.equal(place.entry.slug, "tulum");
			assert.equal(place.entry.data.town_slug, "tulum");
			assert.equal(place.entry.data.facts.town, "Tulum");
			const places = await entries(db, { collection: "places", locale: "en", where: { town_slug: "playa-del-carmen" } });
			assert.deepEqual(places.entries.map((item) => item.slug), ["playa-del-carmen"]);

			const signals = await entries(db, { collection: "signals", locale: "en", where: { listing_source_id: "tulum-1", town_slug: "tulum" }, orderBy: { at: "desc" } });
			assert.deepEqual(signals.entries.map((item) => item.slug), ["sg_price_tulum_1"]);
			assert.equal(signals.entries[0].data.category, "price");
			const esSignals = await entries(db, { collection: "signals", locale: "es", where: { listing_source_id: "tulum-1" } });
			assert.equal(esSignals.entries[0].data.headline, "Baja de precio en Listing tulum-1");
			const signalGroup = await translations(db, { collection: "signals", id: signalEn });
			assert.deepEqual(signalGroup.translations, [
				{ id: signalEn, locale: "en", slug: "sg_price_tulum_1" },
				{ id: signalEs, locale: "es", slug: "sg_price_tulum_1" },
			]);
			const townSignals = await entries(db, { collection: "signals", locale: "en", where: { town_slug: "tulum" }, orderBy: { at: "desc" } });
			assert.deepEqual(townSignals.entries.map((item) => item.slug), ["sg_inventory_tulum_2", "sg_price_tulum_1"]);

			const fx = await entry(db, { collection: "datasets", slug: "fx", locale: "en" });
			assert.equal(fx.entry.data.title, "Exchange rates");
			assert.equal(fx.entry.data.as_of, "2026-12-14T11:15:06.990192+00:00");
			assert.equal(fx.entry.data.data.rates.MXN, 19.8474);
			const fxEs = await entry(db, { collection: "datasets", slug: "fx", locale: "es" });
			assert.equal(fxEs.entry.data.title, "Tipos de cambio");
			const staleFx = await entries(db, { collection: "datasets", locale: "en", where: { as_of: { lt: "2026-12-15T00:00:00.000Z" } } });
			assert.deepEqual(staleFx.entries.map((item) => item.slug), ["fx"]);
		});
	} finally {
		await mf.dispose();
	}
});
