/**
 * Local D1 proof of content contract v2, site-settings locales and the multi-locale CMS sitemap.
 *
 * Builds a bilingual 500-entry fixture on a Miniflare D1 (EN/ES rows with the same slugs and
 * shared translation groups, drafts, an unconfigured locale and SEO metadata), then checks:
 *   - default-locale resolution from the published `site_settings` entry (and absence/drafts);
 *   - locale-scoped entries with indexed `where` filters, `orderBy`, cursor stability and
 *     rejection of unindexed/unknown fields;
 *   - `entry` returns id/slug/locale/translationGroup and never another locale's row;
 *   - `translations` is published-only (drafts excluded);
 *   - the sitemap emits per-locale URLs and hreflang alternates with x-default = default locale,
 *     omits unconfigured/noindex/draft rows, and stays out of single-locale sites' path;
 *   - a collection the front declares in `front-routes.json` is listed from that declaration even
 *     when the CMS does not route it, and a collection with neither is omitted.
 *
 *   node --experimental-transform-types --test site/tests/content-v2.test.cjs
 */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const { Miniflare, convertV4MiniflareOptions } = require("miniflare");

const ROOT = join(__dirname, "..");

function rowId(prefix, index) {
	return (prefix + index.toString(36).toUpperCase().padStart(25, "0")).slice(0, 26);
}

const TIMESTAMP = "2026-12-01T00:00:00.000Z";
const LATER = "2026-12-02T00:00:00.000Z";

function productRow({ id, slug, locale, group, title, status = "published", priceMinor, availability, city, region }) {
	return {
		columns: [
			"id", "slug", "status", "author_id", "primary_byline_id", "created_at", "updated_at", "published_at",
			"scheduled_at", "deleted_at", "version", "live_revision_id", "draft_revision_id", "locale", "translation_group",
			"title", "summary", "price_minor", "currency", "availability", "location_city", "location_region",
		],
		values: [
			id, slug, status, null, null, TIMESTAMP, TIMESTAMP, status === "published" ? TIMESTAMP : null,
			null, null, 1, null, null, locale, group,
			title, `Summary for ${slug} (${locale})`, priceMinor, "USD", availability, city, region,
		],
	};
}

test("content v2, site locales and sitemap hreflang on a bilingual local D1", async (t) => {
	const seed = JSON.parse(readFileSync(join(ROOT, "seed", "base.json"), "utf8"));
	const collections = seed.collections.filter((collection) => ["products", "site_settings", "places"].includes(collection.slug));
	const mf = new Miniflare(
		convertV4MiniflareOptions({
			script: "export default { fetch() { return new Response('ok') } }",
			modules: true,
			d1Databases: { DB: "content-v2-test" },
		}),
	);
	try {
		const d1 = await mf.getD1Database("DB");
		const issuedSql = [];
		const tracedD1 = new Proxy(d1, {
			get(target, property) {
				if (property === "prepare") return (sql) => {
					issuedSql.push(sql);
					return target.prepare(sql);
				};
				return Reflect.get(target, property, target);
			},
		});
		const { Kysely } = await import("kysely");
		const { D1Dialect } = await import("kysely-d1");
		const emdash = await import("emdash");
		const { runMigrations } = await import("emdash/db");
		const db = new Kysely({ dialect: new D1Dialect({ database: tracedD1 }) });
		await runMigrations(db);
		await emdash.applySeed(
			db,
			{ $schema: seed.$schema, version: seed.version, collections, blockTypes: [] },
			{ onConflict: "skip", skipMediaDownload: true },
		);

		const { entries, entry, translations, ContentV2Error } = await import(pathToFileURL(join(ROOT, "src", "lib", "content-v2.ts")).href);
		const { getSiteLocales, parseSiteLocalesRow } = await import(pathToFileURL(join(ROOT, "src", "lib", "site-locales.ts")).href);
		const { generateMultilingualSitemap, generateCollectionSitemap, collectionSitemapEntries, parseCollectionSitemapName } = await import(
			pathToFileURL(join(ROOT, "src", "lib", "sitemap-i18n.ts")).href
		);

		await t.test("schema read failures propagate; only a missing collection becomes a 400", async () => {
			const method = emdash.SchemaRegistry.prototype.getCollectionWithFields;
			const dbSite = { locales: ["en"], defaultLocale: "en" };
			const registryFailure = new Error("D1 overload");
			try {
				emdash.SchemaRegistry.prototype.getCollectionWithFields = async () => {
					throw registryFailure;
				};
				await assert.rejects(entries(db, { collection: "products" }, dbSite), (error) => {
					assert.equal(error, registryFailure);
					assert.notEqual(error.name, "ContentV2Error");
					return true;
				});

				emdash.SchemaRegistry.prototype.getCollectionWithFields = async () => null;
				await assert.rejects(entries(db, { collection: "missing_collection" }, dbSite), (error) => {
					assert.equal(error.name, "ContentV2Error");
					assert.equal(error.message, "unknown collection: missing_collection");
					assert.equal(error.status, 400);
					return true;
				});

				emdash.SchemaRegistry.prototype.getCollectionWithFields = async () => {
					throw new emdash.SchemaError("Unknown collection", "COLLECTION_NOT_FOUND");
				};
				await assert.rejects(entries(db, { collection: "products" }, dbSite), (error) => {
					assert.equal(error.name, "ContentV2Error");
					assert.equal(error.message, "Unknown collection");
					assert.equal(error.status, 400);
					return true;
				});

				const conflict = new emdash.SchemaError("Schema conflict", "CONFLICT");
				emdash.SchemaRegistry.prototype.getCollectionWithFields = async () => {
					throw conflict;
				};
				await assert.rejects(entries(db, { collection: "products" }, dbSite), (error) => {
					assert.equal(error, conflict);
					return true;
				});
			} finally {
				emdash.SchemaRegistry.prototype.getCollectionWithFields = method;
			}
		});

		await t.test("locale configuration parsing and defaults", () => {
			assert.deepEqual(parseSiteLocalesRow(null), { locales: ["en"], defaultLocale: "en" });
			assert.deepEqual(parseSiteLocalesRow({}), { locales: ["en"], defaultLocale: "en" });
			assert.deepEqual(parseSiteLocalesRow({ locales: '["en","es"]', default_locale: "en" }), { locales: ["en", "es"], defaultLocale: "en" });
			assert.deepEqual(parseSiteLocalesRow({ locales: ["es", "en", "es", "bad!"], default_locale: "ES" }), { locales: ["es", "en"], defaultLocale: "es" });
			assert.deepEqual(parseSiteLocalesRow({ locales: ["fr"] }), { locales: ["fr"], defaultLocale: "fr" });
			assert.deepEqual(parseSiteLocalesRow({ locales: ["en"], default_locale: "es" }), { locales: ["es", "en"], defaultLocale: "es" });
			assert.deepEqual(parseCollectionSitemapName("products"), { collection: "products", page: 1 });
			assert.deepEqual(parseCollectionSitemapName("products-2"), { collection: "products", page: 2 });
			assert.equal(parseCollectionSitemapName("bad-1"), null);
		});

		// 500 bilingual entries: EN and ES rows share the slug and the EN row's id as translation group.
		const rows = [];
		const fixture = [];
		for (let i = 0; i < 500; i++) {
			const slug = `item-${String(i).padStart(3, "0")}`;
			const group = rowId("A", i);
			const enId = rowId("A", i);
			const esId = rowId("B", i);
			const availability = ["ready", "presale", "sold", "ready"][i % 4];
			const city = i % 5 === 0 ? "playa" : "tulum";
			const region = i % 2 === 0 ? "quintana-roo" : "yucatan";
			const priceMinor = (i % 10) * 10000 + (i % 7) * 100;
			fixture.push({ i, slug, group, enId, esId, availability, city, region, priceMinor });
			rows.push(productRow({ id: enId, slug, locale: "en", group, title: `Item ${i} EN`, priceMinor, availability, city, region }));
			rows.push(productRow({ id: esId, slug, locale: "es", group, title: `Item ${i} ES`, priceMinor, availability, city, region }));
		}
		// Published EN with a draft ES sibling: the ES draft must not be served or listed as a translation.
		const draftSiblingEn = rowId("D", 0);
		const draftSiblingEs = rowId("E", 0);
		rows.push(productRow({ id: draftSiblingEn, slug: "draft-sibling", locale: "en", group: draftSiblingEn, title: "Draft sibling EN", priceMinor: 1, availability: "presale", city: "tulum", region: "yucatan" }));
		rows.push(productRow({ id: draftSiblingEs, slug: "draft-sibling", locale: "es", group: draftSiblingEn, title: "Draft sibling ES", status: "draft", priceMinor: 1, availability: "presale", city: "tulum", region: "yucatan" }));
		// A draft-only entry never appears in entries or translations.
		const draftOnly = rowId("F", 0);
		rows.push(productRow({ id: draftOnly, slug: "draft-only", locale: "en", group: draftOnly, title: "Draft only", status: "draft", priceMinor: 2, availability: "ready", city: "playa", region: "yucatan" }));
		// A published row in an unconfigured locale: the sitemap must omit it (and its hreflang).
		const frRow = rowId("C", 0);
		rows.push(productRow({ id: frRow, slug: "item-000", locale: "fr", group: rowId("A", 0), title: "Item 0 FR", priceMinor: fixture[0].priceMinor, availability: fixture[0].availability, city: fixture[0].city, region: fixture[0].region }));

		const chunks = [];
		for (let index = 0; index < rows.length; index += 25) chunks.push(rows.slice(index, index + 25));
		for (const chunk of chunks) {
			const statements = chunk.map(({ columns, values }) =>
				d1.prepare(`INSERT INTO ec_products (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`).bind(...values),
			);
			await d1.batch(statements);
		}
		// SEO image on item-000 EN (later than content update); noindex on item-001 EN.
		await d1.batch([
			d1
				.prepare("INSERT INTO _emdash_seo (collection, content_id, seo_image, seo_no_index, created_at, updated_at) VALUES (?,?,?,?,?,?)")
				.bind("products", fixture[0].enId, "/_emdash/api/media/file/item-000.webp", 0, LATER, LATER),
			d1
				.prepare("INSERT INTO _emdash_seo (collection, content_id, seo_image, seo_no_index, created_at, updated_at) VALUES (?,?,?,?,?,?)")
				.bind("products", fixture[1].enId, null, 1, LATER, LATER),
		]);

		// A collection the CMS keeps unrouted (`places` in the seed: routable false, no url_pattern)
		// with EN/ES rows in one translation group, served by the front at /towns/<slug>.
		const placeGroup = rowId("T", 0);
		const placeEn = rowId("T", 1);
		const placeEs = rowId("T", 2);
		const placeColumns =
			"id, slug, status, author_id, primary_byline_id, created_at, updated_at, published_at, scheduled_at, deleted_at, version, live_revision_id, draft_revision_id, locale, translation_group, title, town_slug";
		const placeValues = (id, locale, title) => [id, "tulum-centro", "published", null, null, TIMESTAMP, TIMESTAMP, TIMESTAMP, null, null, 1, null, null, locale, placeGroup, title, "tulum"];
		await d1.batch([
			d1.prepare(`INSERT INTO ec_places (${placeColumns}) VALUES (${new Array(17).fill("?").join(",")})`).bind(...placeValues(placeEn, "en", "Tulum Centro")),
			d1.prepare(`INSERT INTO ec_places (${placeColumns}) VALUES (${new Array(17).fill("?").join(",")})`).bind(...placeValues(placeEs, "es", "Tulum Centro ES")),
		]);

		await t.test("an existing site without locale settings defaults to English and stays out of the custom sitemap path", async () => {
			assert.deepEqual(await getSiteLocales(db), { locales: ["en"], defaultLocale: "en" });
			const page = await entries(db, { collection: "products" });
			assert.equal(page.locale, "en");
			assert.equal(page.entries.length, 50, "default page size");
			assert.ok(page.entries.every((item) => item.locale === "en"));
			assert.ok(page.entries.some((item) => item.slug === "draft-sibling"));
			assert.ok(page.entries.every((item) => item.id.startsWith("A") || item.id.startsWith("D")));
			assert.equal(page.hasMore, true);
			assert.equal(typeof page.nextCursor, "string");
			// The single-locale sitemap is left to the engine route: no custom render.
			assert.equal(await generateMultilingualSitemap(db, { collection: "products", page: 1, origin: "https://example.test" }, { locales: ["en"], defaultLocale: "en" }), null);
		});

		const settingsId = rowId("S", 0);
		await d1
			.prepare(
				"INSERT INTO ec_site_settings (id, slug, status, locale, translation_group, created_at, updated_at, published_at, version, site_name, locales, default_locale) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
			)
			.bind(settingsId, "settings", "published", "en", settingsId, TIMESTAMP, TIMESTAMP, TIMESTAMP, 1, "Bilingual Site", '["en","es"]', "en")
			.run();

		await t.test("published site_settings resolves locales and default, draft rows are ignored", async () => {
			assert.deepEqual(await getSiteLocales(db), { locales: ["en", "es"], defaultLocale: "en" });
			await d1
				.prepare("INSERT INTO ec_site_settings (id, slug, status, locale, translation_group, created_at, updated_at, version, site_name, locales, default_locale) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
				.bind(rowId("S", 1), "settings", "draft", "es", rowId("S", 0), TIMESTAMP, TIMESTAMP, 1, "Draft", '["fr"]', "fr")
				.run();
			assert.deepEqual(await getSiteLocales(db), { locales: ["en", "es"], defaultLocale: "en" });
			// Switching the published default changes what an omitted locale resolves to per site.
			await d1.prepare("UPDATE ec_site_settings SET default_locale = ? WHERE id = ?").bind("es", settingsId).run();
			assert.deepEqual(await getSiteLocales(db), { locales: ["en", "es"], defaultLocale: "es" });
			const page = await entries(db, { collection: "products" });
			assert.equal(page.locale, "es");
			assert.ok(page.entries.every((item) => item.locale === "es"));
			const omitted = await entry(db, { collection: "products", slug: "item-123" });
			assert.equal(omitted.locale, "es");
			assert.equal(omitted.entry.locale, "es");
			assert.equal(omitted.entry.id, fixture[123].esId);
			await d1.prepare("UPDATE ec_site_settings SET default_locale = ? WHERE id = ?").bind("en", settingsId).run();
			assert.deepEqual(await getSiteLocales(db), { locales: ["en", "es"], defaultLocale: "en" });
			await d1.prepare("DELETE FROM ec_site_settings WHERE status != 'published'").run();
		});

		await t.test("entries filters indexed fields in one locale, ordered pages and cursor stability over 500 entries", async () => {
			const filtered = await entries(db, {
				collection: "products",
				locale: "es",
				where: { availability: "ready", location_city: "playa" },
				orderBy: { price_minor: "asc" },
				limit: 20,
			});
			const expectedFiltered = fixture
				.filter((item) => item.i % 4 === 0 && item.i % 5 === 0)
				.sort((a, b) => a.priceMinor - b.priceMinor || (a.esId < b.esId ? -1 : 1));
			assert.equal(expectedFiltered.length, 25);
			assert.equal(filtered.entries.length, 20);
			assert.equal(filtered.hasMore, true);
			assert.equal(filtered.locale, "es");
			assert.deepEqual(filtered.entries.map((item) => item.slug), expectedFiltered.slice(0, 20).map((item) => item.slug));
			for (const item of filtered.entries) {
				assert.equal(item.locale, "es");
				assert.equal(item.id.startsWith("B"), true);
				assert.equal(item.translationGroup.startsWith("A"), true);
				assert.equal(item.data.availability, "ready");
				assert.equal(item.data.location_city, "playa");
				assert.equal("id" in item.data, false, "envelope identity is not duplicated in content data");
			}

			const ranged = await entries(db, { collection: "products", locale: "es", where: { price_minor: { gte: 50000, lt: 75000 } }, limit: 100 });
			assert.ok(ranged.entries.length > 0);
			assert.ok(ranged.entries.every((item) => item.data.price_minor >= 50000 && item.data.price_minor < 75000));
			const inList = await entries(db, { collection: "products", locale: "es", where: { availability: ["presale", "sold"] }, limit: 100 });
			assert.ok(inList.entries.every((item) => ["presale", "sold"].includes(item.data.availability)));

			// The 500 ES entries sorted by a field with duplicate values paginate without gaps or repeats.
			const all = [];
			let cursor;
			let pageCount = 0;
			let pageTwoCursor;
			while (true) {
				const page = await entries(db, { collection: "products", locale: "es", orderBy: { price_minor: "asc" }, limit: 37, ...(cursor ? { cursor } : {}) });
				all.push(...page.entries);
				pageCount++;
				if (pageCount === 1) pageTwoCursor = page.nextCursor;
				assert.equal(page.hasMore, page.nextCursor !== null);
				if (!page.hasMore) break;
				cursor = page.nextCursor;
				assert.ok(pageCount < 100, "cursor walk terminates");
				if (pageCount === 2) {
					// Read the next page again with the saved cursor after going further.
					const pageThree = await entries(db, { collection: "products", locale: "es", orderBy: { price_minor: "asc" }, limit: 37, cursor: pageTwoCursor });
					assert.deepEqual(pageThree.entries.map((item) => item.id), page.entries.map((item) => item.id));
				}
			}
			const expectedAll = [...fixture].sort((a, b) => a.priceMinor - b.priceMinor || (a.esId < b.esId ? -1 : 1));
			assert.equal(all.length, 500);
			assert.equal(new Set(all.map((item) => item.id)).size, 500);
			assert.deepEqual(all.map((item) => item.slug), expectedAll.map((item) => item.slug));

			// Offset pagination uses the same order.
			const offsetPage = await entries(db, { collection: "products", locale: "es", orderBy: { price_minor: "asc" }, limit: 10, offset: 20 });
			assert.deepEqual(offsetPage.entries.map((item) => item.slug), expectedAll.slice(20, 30).map((item) => item.slug));

			const unprojected = await entries(db, { collection: "products", locale: "es", limit: 2 });
			assert.ok("title" in unprojected.entries[0].data);
			issuedSql.length = 0;
			const projected = await entries(db, { collection: "products", locale: "es", fields: ["title"], limit: 2 });
			const collectionSql = issuedSql.find((sql) => /FROM\s+["`]?ec_products/i.test(sql));
			assert.ok(collectionSql, "captured the collection select SQL");
			assert.equal(issuedSql.some((sql) => /sqlite_master/i.test(sql)), false, "projection does not introspect through sqlite_master");
			assert.match(collectionSql, /SELECT\s+["`]?id["`]?/i);
			assert.match(collectionSql, /["`]?title["`]?/i);
			assert.doesNotMatch(collectionSql, /SELECT\s+\*/i);
			assert.deepEqual(projected.entries.map((item) => item.data), unprojected.entries.map((item) => ({ title: item.data.title })));
			assert.deepEqual(projected.entries.map((item) => item.id), unprojected.entries.map((item) => item.id));
			await assert.rejects(entries(db, { collection: "products", fields: ["not_a_field"] }), ContentV2Error);
			await assert.rejects(entries(db, { collection: "products", fields: [] }), ContentV2Error);

			let projectedCursor;
			const projectedIds = [];
			do {
				const page = await entries(db, { collection: "products", locale: "es", fields: ["title"], limit: 31, ...(projectedCursor ? { cursor: projectedCursor } : {}) });
				projectedIds.push(...page.entries.map((item) => item.id));
				projectedCursor = page.nextCursor;
			} while (projectedCursor);
			const unprojectedIds = [];
			let unprojectedCursor;
			do {
				const page = await entries(db, { collection: "products", locale: "es", limit: 100, ...(unprojectedCursor ? { cursor: unprojectedCursor } : {}) });
				unprojectedIds.push(...page.entries.map((item) => item.id));
				unprojectedCursor = page.nextCursor;
			} while (unprojectedCursor);
			assert.deepEqual(projectedIds, unprojectedIds);
			const projectedOrder = await entries(db, { collection: "products", locale: "es", fields: ["title"], orderBy: { price_minor: "asc" }, limit: 37 });
			assert.ok(projectedOrder.entries.every((item) => item.data.title));
			assert.ok(projectedOrder.entries.every((item) => !Object.hasOwn(item.data, "availability")));

			await assert.rejects(entries(db, { collection: "products", locale: "es", where: { title: "x" } }), ContentV2Error);
			await assert.rejects(entries(db, { collection: "products", locale: "es", orderBy: { title: "asc" } }), ContentV2Error);
			await assert.rejects(entries(db, { collection: "products", locale: "es", orderBy: { availability: "up" } }), ContentV2Error);
			await assert.rejects(entries(db, { collection: "products", locale: "es", cursor: "not-a-cursor" }), ContentV2Error);
			await assert.rejects(entries(db, { collection: "products", locale: "es", cursor: "x", offset: 1 }), ContentV2Error);
			await assert.rejects(entries(db, { collection: "no_such_collection" }), ContentV2Error);
		});

		await t.test("entry returns envelope fields, and translations is published-only", async () => {
			const en = await entry(db, { collection: "products", slug: "item-123", locale: "en" });
			const es = await entry(db, { collection: "products", slug: "item-123", locale: "es" });
			assert.equal(en.entry.id, fixture[123].enId);
			assert.equal(en.entry.locale, "en");
			assert.equal(en.entry.translationGroup, fixture[123].group);
			assert.equal(en.entry.data.title, "Item 123 EN");
			assert.equal(es.entry.id, fixture[123].esId);
			assert.equal(es.entry.locale, "es");
			assert.equal(es.entry.translationGroup, fixture[123].group);
			assert.equal(es.entry.data.title, "Item 123 ES");
			assert.equal((await entry(db, { collection: "products", slug: "missing", locale: "en" })).entry, null);
			assert.equal((await entry(db, { collection: "products", slug: "item-123", locale: "fr" })).entry, null, "never falls back to another row");

			const group = await translations(db, { collection: "products", id: fixture[123].enId });
			assert.equal(group.translationGroup, fixture[123].group);
			assert.deepEqual(group.translations, [
				{ id: fixture[123].enId, locale: "en", slug: "item-123" },
				{ id: fixture[123].esId, locale: "es", slug: "item-123" },
			]);
			// By slug too, and no unconfigured locale is involved for this item.
			const bySlug = await translations(db, { collection: "products", id: "item-123" });
			assert.deepEqual(bySlug.translations, group.translations);

			// Published EN + draft ES: the ES draft is neither served nor listed.
			assert.equal((await entry(db, { collection: "products", slug: "draft-sibling", locale: "es" })).entry, null);
			const draftSibling = await translations(db, { collection: "products", id: draftSiblingEn });
			assert.deepEqual(draftSibling.translations, [{ id: draftSiblingEn, locale: "en", slug: "draft-sibling" }]);
			assert.equal((await entry(db, { collection: "products", slug: "draft-only", locale: "en" })).entry, null);
			// A draft row id is not a published entry: translations answer nothing.
			assert.deepEqual(await translations(db, { collection: "products", id: draftSiblingEs }), { translationGroup: null, translations: [] });
			assert.deepEqual(await translations(db, { collection: "products", id: draftOnly }), { translationGroup: null, translations: [] });
			const missing = await translations(db, { collection: "products", id: "not-a-row" });
			assert.deepEqual(missing, { translationGroup: null, translations: [] });
		});

		await t.test("multi-locale sitemap emits locale URLs and alternates from translation groups", async () => {
			const site = await getSiteLocales(db);
			const xml = await generateMultilingualSitemap(db, { collection: "products", page: 1, origin: "https://example.test" }, site);
			assert.ok(xml);
			assert.match(xml, /xmlns:xhtml="http:\/\/www\.w3\.org\/1999\/xhtml"/);
			assert.equal((xml.match(/<url>/g) ?? []).length, 1000, "EN/ES published, indexable rows only");
			assert.match(xml, /<loc>https:\/\/example\.test\/products\/item-123<\/loc>/);
			assert.match(xml, /<loc>https:\/\/example\.test\/es\/products\/item-123<\/loc>/);
			assert.match(xml, /<xhtml:link rel="alternate" hreflang="en" href="https:\/\/example\.test\/products\/item-123" \/>/);
			assert.match(xml, /<xhtml:link rel="alternate" hreflang="es" href="https:\/\/example\.test\/es\/products\/item-123" \/>/);
			assert.match(xml, /<xhtml:link rel="alternate" hreflang="x-default" href="https:\/\/example\.test\/products\/item-123" \/>/);
			assert.doesNotMatch(xml, /\/fr\//);
			assert.doesNotMatch(xml, /hreflang="fr"/);
			assert.match(xml, /<loc>https:\/\/example\.test\/products\/item-000<\/loc>/);
			assert.match(xml, /<lastmod>2026-12-02T00:00:00\.000Z<\/lastmod>/);
			assert.match(xml, /<image:loc>https:\/\/example\.test\/_emdash\/api\/media\/file\/item-000\.webp<\/image:loc>/);
			// EN row marked noindex is absent; its ES sibling remains, without x-default for that group.
			assert.doesNotMatch(xml, /<loc>https:\/\/example\.test\/products\/item-001<\/loc>/);
			const esBlock = xml.slice(xml.indexOf("<loc>https://example.test/es/products/item-001</loc>"));
			const esBlockEnd = esBlock.indexOf("</url>");
			assert.match(esBlock.slice(0, esBlockEnd), /hreflang="es"/);
			assert.doesNotMatch(esBlock.slice(0, esBlockEnd), /hreflang="x-default"/);
			// The draft ES sibling and the draft-only entry are absent; the published EN sibling remains.
			assert.match(xml, /<loc>https:\/\/example\.test\/products\/draft-sibling<\/loc>/);
			assert.doesNotMatch(xml, /\/es\/products\/draft-sibling/);
			assert.doesNotMatch(xml, /draft-only/);
			// Page 2 is empty at this size.
			assert.equal(await generateMultilingualSitemap(db, { collection: "products", page: 2, origin: "https://example.test" }, site), null);
			// A declaration that repeats the CMS's own `url_pattern` changes no byte of the output:
			// the manifest only supplies shapes the CMS cannot express.
			assert.equal(
				await generateMultilingualSitemap(db, { collection: "products", page: 1, origin: "https://example.test" }, site, {
					products: { en: "/products/{slug}", es: "/products/{slug}" },
				}),
				xml,
			);
			// A single-locale site is left to the engine's own sitemap route.
			assert.equal(await generateMultilingualSitemap(db, { collection: "products", page: 1, origin: "https://example.test" }, { locales: ["en"], defaultLocale: "en" }), null);
		});

		await t.test("a front-declared collection is listed when the CMS does not route it, and the declaration wins", async () => {
			const site = await getSiteLocales(db);
			assert.deepEqual(site, { locales: ["en", "es"], defaultLocale: "en" });
			const declared = { places: { en: "/towns/{slug}", es: "/towns/{slug}" } };

			// Without a declaration the CMS gate still hides the collection, exactly as before.
			assert.equal(await generateMultilingualSitemap(db, { collection: "places", page: 1, origin: "https://example.test" }, site), null);

			const places = await generateMultilingualSitemap(db, { collection: "places", page: 1, origin: "https://example.test" }, site, declared);
			assert.ok(places);
			assert.match(places, /<loc>https:\/\/example\.test\/towns\/tulum-centro<\/loc>/);
			assert.match(places, /<loc>https:\/\/example\.test\/es\/towns\/tulum-centro<\/loc>/);
			assert.match(places, /<xhtml:link rel="alternate" hreflang="es" href="https:\/\/example\.test\/es\/towns\/tulum-centro" \/>/);
			assert.match(places, /<xhtml:link rel="alternate" hreflang="x-default" href="https:\/\/example\.test\/towns\/tulum-centro" \/>/);

			// The declaration replaces the schema `url_pattern` when a collection has both.
			const products = await generateMultilingualSitemap(
				db,
				{ collection: "products", page: 1, origin: "https://example.test" },
				site,
				{ products: { en: "/properties/{slug}", es: "/propiedades/{slug}" } },
			);
			assert.ok(products);
			assert.match(products, /<loc>https:\/\/example\.test\/properties\/item-123<\/loc>/);
			assert.match(products, /<loc>https:\/\/example\.test\/es\/propiedades\/item-123<\/loc>/);
			assert.doesNotMatch(products, /\/products\/item-123/);

			// The index lists a declared collection only once the front declared it and it has rows.
			assert.equal(await collectionSitemapEntries(db, "places", site), null);
			assert.equal(await collectionSitemapEntries(db, "ghost", site, { ghost: { en: "/ghost/{slug}" } }), null, "a declared collection the CMS does not have is never indexed");
			assert.deepEqual(
				(await collectionSitemapEntries(db, "places", site, declared))?.map(({ collection, page }) => [collection, page]),
				[["places", 1]],
			);
		});

		await t.test("single-locale declared collection keeps EmDash's shape, and only the declared one is rendered", async () => {
			const single = { locales: ["en"], defaultLocale: "en" };
			const declared = { places: { en: "/towns/{slug}" } };
			// No declaration: the engine's own route owns the collection, so this renderer abstains.
			assert.equal(await generateCollectionSitemap(db, { collection: "places", page: 1, origin: "https://example.test" }, single), null);
			assert.equal(await generateCollectionSitemap(db, { collection: "products", page: 1, origin: "https://example.test" }, single), null);
			const xml = await generateCollectionSitemap(db, { collection: "places", page: 1, origin: "https://example.test" }, single, declared);
			assert.ok(xml);
			assert.doesNotMatch(xml, /xhtml/, "single-locale shape carries no hreflang");
			assert.match(xml, /<loc>https:\/\/example\.test\/towns\/tulum-centro<\/loc>/);
			assert.doesNotMatch(xml, /\/es\//);
			assert.match(xml, /<lastmod>2026-12-01T00:00:00\.000Z<\/lastmod>/);
			// A declared pattern for a collection the CMS does not have is not listed.
			assert.equal(
				await generateCollectionSitemap(db, { collection: "ghost", page: 1, origin: "https://example.test" }, single, { ghost: { en: "/ghost/{slug}" } }),
				null,
			);
		});
	} finally {
		await mf.dispose();
	}
});
