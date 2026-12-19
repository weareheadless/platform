/**
 * Local D1 check of the engine-update schema sync (site/src/lib/schema-sync.ts).
 *
 * An existing site is created from the schema before this release, then `syncSchema` is run
 * twice with the current template seed against a Miniflare local D1. The first run must add the
 * new collections/fields; the second must be a no-op; owner content must be unchanged throughout.
 *
 *   node --experimental-transform-types --test site/tests/schema-sync.test.cjs
 */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const { Miniflare, convertV4MiniflareOptions } = require("miniflare");

const NEW_COLLECTIONS = [
	"site_settings", "collection_criteria", "contact_forms", "media_metadata",
	"listings", "places", "signals", "datasets",
];
const NEW_PRODUCT_FIELDS = [
	"price_minor", "currency", "availability", "location_address", "location_city", "location_region",
	"location_neighbourhood", "location_postal_code", "location_country_code", "latitude", "longitude",
	"facts", "gallery",
];
const NEW_POST_FIELDS = ["author", "modified_at"];
const NEW_SUBMISSION_FIELDS = ["request_id"];
const INDEXED_FIELDS = [
	"products.availability", "products.currency", "products.location_city", "products.location_region", "products.price_minor",
	"collection_criteria.city", "collection_criteria.region", "collection_criteria.availability", "collection_criteria.price_min_minor", "collection_criteria.price_max_minor",
	"submissions.request_id",
	"listings.source_id", "listings.town", "listings.town_slug", "listings.price_from", "listings.currency", "listings.price_sheet_date",
	"listings.size_m2_min", "listings.lot_area_m2_min", "listings.bedrooms_min", "listings.delivery_status", "listings.developer", "listings.freshness",
	"listings.updated_from_source_at",
	"places.town_slug",
	"signals.source_id", "signals.category", "signals.town_slug", "signals.listing_source_id", "signals.at",
	"datasets.as_of",
];

function previousTemplateSeed(seed) {
	const old = JSON.parse(JSON.stringify(seed));
	old.collections = old.collections
		.filter((collection) => !NEW_COLLECTIONS.includes(collection.slug))
		.map((collection) => {
			if (collection.slug === "products") {
				return { ...collection, fields: collection.fields.filter((field) => !NEW_PRODUCT_FIELDS.includes(field.slug)) };
			}
			if (collection.slug === "posts") {
				return { ...collection, fields: collection.fields.filter((field) => !NEW_POST_FIELDS.includes(field.slug)) };
			}
			if (collection.slug === "submissions") {
				return { ...collection, fields: collection.fields.filter((field) => !NEW_SUBMISSION_FIELDS.includes(field.slug)) };
			}
			return collection;
		});
	return old;
}

test("engine schema sync on a local D1 adds new template collections/fields, preserves owner content and is idempotent", async () => {
	const seed = JSON.parse(readFileSync(join(__dirname, "..", "seed", "base.json"), "utf8"));
	const oldSeed = previousTemplateSeed(seed);
	const mf = new Miniflare(
		convertV4MiniflareOptions({
			script: "export default { fetch() { return new Response('ok') } }",
			modules: true,
			d1Databases: { DB: "schema-sync-test" },
		}),
	);
	try {
		const d1 = await mf.getD1Database("DB");
		const { Kysely } = await import("kysely");
		const { D1Dialect } = await import("kysely-d1");
		const emdash = await import("emdash");
		const { runMigrations } = await import("emdash/db");
		const { syncSchema } = await import(pathToFileURL(join(__dirname, "..", "src", "lib", "schema-sync.ts")).href);
		const db = new Kysely({ dialect: new D1Dialect({ database: d1 }) });

		await runMigrations(db);
		const schemaOnly = (value) => ({ $schema: value.$schema, version: value.version, collections: value.collections, blockTypes: value.blockTypes });
		await emdash.applySeed(db, schemaOnly(oldSeed), { onConflict: "skip", skipMediaDownload: true });

		const registry = new emdash.SchemaRegistry(db);
		const beforeCollections = (await registry.listCollections()).map((collection) => collection.slug);
		for (const slug of NEW_COLLECTIONS) assert.equal(beforeCollections.includes(slug), false, `${slug} must not exist on the old site`);
		const beforeProductFields = (await registry.getCollectionWithFields("products")).fields.map((field) => field.slug);
		assert.equal(beforeProductFields.includes("facts"), false);
		assert.equal(beforeProductFields.includes("price_minor"), false);
		const beforePostFields = (await registry.getCollectionWithFields("posts")).fields.map((field) => field.slug);
		assert.equal(beforePostFields.includes("author"), false);
		const beforeSubmissionFields = (await registry.getCollectionWithFields("submissions")).fields.map((field) => field.slug);
		assert.equal(beforeSubmissionFields.includes("request_id"), false);

		// Owner-authored content that the schema sync must leave untouched.
		const content = new emdash.ContentRepository(db);
		const ownerEntry = await content.create({
			type: "products",
			slug: "owner-villa",
			locale: "en",
			status: "published",
			data: { title: "Owner villa", summary: "Owner-written summary", price: "From $90" },
		});

		const first = await syncSchema(db, seed);
		for (const slug of NEW_COLLECTIONS) {
			assert.equal(first.createdCollections.includes(slug), true, `${slug} should be created`);
			assert.ok(await registry.getCollection(slug), `${slug} should exist`);
		}
		for (const field of NEW_PRODUCT_FIELDS) assert.equal(first.addedFields.includes(`products.${field}`), true, `products.${field} should be added`);
		for (const field of NEW_POST_FIELDS) assert.equal(first.addedFields.includes(`posts.${field}`), true, `posts.${field} should be added`);
		for (const field of NEW_SUBMISSION_FIELDS) assert.equal(first.addedFields.includes(`submissions.${field}`), true, `submissions.${field} should be added`);

		const products = await registry.getCollectionWithFields("products");
		const facts = products.fields.find((field) => field.slug === "facts");
		assert.equal(facts?.type, "repeater");
		assert.equal(facts.validation.subFields.length, 12);
		const gallery = products.fields.find((field) => field.slug === "gallery");
		assert.equal(gallery?.type, "repeater");
		assert.equal(products.fields.find((field) => field.slug === "price_minor")?.type, "integer");
		const posts = await registry.getCollectionWithFields("posts");
		assert.equal(posts.fields.find((field) => field.slug === "author")?.type, "string");
		assert.equal(posts.fields.find((field) => field.slug === "modified_at")?.type, "datetime");
		const mediaMetadata = await registry.getCollectionWithFields("media_metadata");
		const imageKind = mediaMetadata.fields.find((field) => field.slug === "image_kind");
		assert.equal(imageKind?.type, "select");
		assert.deepEqual(imageKind.options, ["photograph", "render", "showroom", "construction", "unknown"]);
		assert.equal((await registry.getCollection("media_metadata"))?.routable, false);
		for (const slug of ["site_settings", "collection_criteria", "contact_forms"]) {
			assert.equal((await registry.getCollection(slug))?.routable, false, `${slug} is not routable`);
		}
		// Generic real-estate content types: created on an existing site, hidden, not routable,
		// with prose translatable and identity/facts shared across locales.
		const listings = await registry.getCollectionWithFields("listings");
		assert.equal(listings.fields.length, 41);
		assert.equal((await registry.getCollection("listings"))?.routable, false);
		assert.equal((await registry.getCollection("listings"))?.hidden, true);
		assert.equal(listings.fields.find((field) => field.slug === "source_id")?.indexed, true);
		assert.equal(listings.fields.find((field) => field.slug === "price_from")?.type, "number");
		assert.equal(listings.fields.find((field) => field.slug === "currency")?.type, "select");
		assert.equal(listings.fields.find((field) => field.slug === "delivery_status")?.type, "select");
		assert.equal(listings.fields.find((field) => field.slug === "bedrooms_min")?.type, "integer");
		assert.equal(listings.fields.find((field) => field.slug === "memo")?.type, "portableText");
		assert.equal(listings.fields.find((field) => field.slug === "gallery")?.type, "repeater");
		// Facts a listing may state: shaped like the size range (shared numbers, min indexed), and the two prose-like ones.
		for (const slug of ["bathrooms", "lot_area_m2_min", "lot_area_m2_max"]) {
			assert.equal(listings.fields.find((field) => field.slug === slug)?.type, "number", `listings.${slug} is a number`);
			assert.equal(listings.fields.find((field) => field.slug === slug)?.translatable, false, `listings.${slug} is shared across locales`);
		}
		assert.equal(listings.fields.find((field) => field.slug === "lot_area_m2_max")?.indexed, false);
		assert.equal(listings.fields.find((field) => field.slug === "financing_plan")?.type, "text");
		assert.equal(listings.fields.find((field) => field.slug === "unit_types")?.type, "string");
		for (const slug of ["financing_plan", "unit_types"]) {
			assert.equal(listings.fields.find((field) => field.slug === slug)?.translatable, true, `listings.${slug} is translatable`);
		}
		for (const slug of ["title", "summary", "brief", "memo", "verdict", "rating", "gallery"]) {
			assert.equal(listings.fields.find((field) => field.slug === slug)?.translatable, true, `listings.${slug} is translatable`);
		}
		for (const slug of ["source_id", "town_slug", "lat", "lng", "price_from", "price_to", "currency", "price_sheet_date", "bedrooms_min", "delivery_status", "freshness_as_of", "updated_from_source_at", "cover"]) {
			assert.equal(listings.fields.find((field) => field.slug === slug)?.translatable, false, `listings.${slug} is not translatable`);
		}
		const places = await registry.getCollectionWithFields("places");
		assert.equal(places.fields.length, 6);
		assert.equal((await registry.getCollection("places"))?.routable, false);
		assert.equal(places.fields.find((field) => field.slug === "town_slug")?.indexed, true);
		assert.equal(places.fields.find((field) => field.slug === "facts")?.type, "json");
		assert.equal(places.fields.find((field) => field.slug === "facts")?.translatable, false);
		assert.equal(places.fields.find((field) => field.slug === "summary")?.translatable, true);
		const signals = await registry.getCollectionWithFields("signals");
		assert.equal(signals.fields.length, 8);
		assert.equal((await registry.getCollection("signals"))?.routable, false);
		assert.equal(signals.fields.find((field) => field.slug === "source_id")?.indexed, true);
		assert.equal(signals.fields.find((field) => field.slug === "source_id")?.required, true);
		assert.equal(signals.fields.find((field) => field.slug === "headline")?.translatable, true);
		assert.equal(signals.fields.find((field) => field.slug === "category")?.indexed, true);
		const datasets = await registry.getCollectionWithFields("datasets");
		assert.equal(datasets.fields.length, 3);
		assert.equal((await registry.getCollection("datasets"))?.routable, false);
		assert.equal(datasets.fields.find((field) => field.slug === "as_of")?.indexed, true);
		assert.equal(datasets.fields.find((field) => field.slug === "data")?.type, "json");
		// The template's scalar query fields are created with their index flag set.
		for (const item of INDEXED_FIELDS) {
			const [collection, field] = item.split(".");
			const created = (await registry.getCollectionWithFields(collection)).fields.find((f) => f.slug === field);
			assert.equal(created?.indexed, true, `${item} should be indexed when created`);
		}

		// Existing content and its row identity remain exactly as the owner left them.
		const afterFirst = await content.findBySlug("products", "owner-villa", "en");
		assert.ok(afterFirst);
		assert.equal(afterFirst.id, ownerEntry.id);
		assert.equal(afterFirst.data.title, "Owner villa");
		assert.equal(afterFirst.data.summary, "Owner-written summary");
		assert.equal(afterFirst.data.price, "From $90");

		const countsBeforeSecond = {
			collections: (await registry.listCollections()).length,
			products: (await registry.getCollectionWithFields("products")).fields.length,
			posts: (await registry.getCollectionWithFields("posts")).fields.length,
		};
		const second = await syncSchema(db, seed);
		assert.deepEqual(second.createdCollections, []);
		assert.deepEqual(second.addedFields, []);
		assert.deepEqual(second.widened, []);
		assert.deepEqual(second.hidden, []);
		assert.deepEqual(second.indexedFields, []);
		assert.equal(second.content?.content.created ?? 0, 0);
		assert.equal((await registry.listCollections()).length, countsBeforeSecond.collections);
		assert.equal((await registry.getCollectionWithFields("products")).fields.length, countsBeforeSecond.products);
		assert.equal((await registry.getCollectionWithFields("posts")).fields.length, countsBeforeSecond.posts);
		const afterSecond = await content.findBySlug("products", "owner-villa", "en");
		assert.equal(afterSecond.id, ownerEntry.id);
		assert.equal(afterSecond.data.title, "Owner villa");
		assert.equal(afterSecond.data.summary, "Owner-written summary");

		// An existing site whose fields predate this template has the fields but no index.
		// The next sync turns the indexes on through updateField, keeping the owner's row.
		for (const item of INDEXED_FIELDS) {
			const [collection, field] = item.split(".");
			await registry.updateField(collection, field, { indexed: false });
		}
		for (const item of INDEXED_FIELDS) {
			const [collection, field] = item.split(".");
			const beforeIndex = (await registry.getCollectionWithFields(collection)).fields.find((f) => f.slug === field);
			assert.equal(beforeIndex?.indexed, false, `${item} should start unindexed`);
		}
		const third = await syncSchema(db, seed);
		assert.deepEqual([...third.indexedFields].sort(), [...INDEXED_FIELDS].sort());
		for (const item of INDEXED_FIELDS) {
			const [collection, field] = item.split(".");
			const indexed = (await registry.getCollectionWithFields(collection)).fields.find((f) => f.slug === field);
			assert.equal(indexed?.indexed, true, `${item} should be indexed by the sync`);
		}
		assert.equal((await content.findBySlug("products", "owner-villa", "en")).data.summary, "Owner-written summary");
		const fourth = await syncSchema(db, seed);
		assert.deepEqual(fourth.indexedFields, []);
	} finally {
		await mf.dispose();
	}
});
