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
	"listings.source_id", "listings.source", "listings.town", "listings.town_slug", "listings.neighbourhood_slug",
	"listings.price_from", "listings.currency", "listings.price_sheet_date", "listings.price_sheet_date_min", "listings.price_sheet_date_max",
	"listings.size_m2_min", "listings.lot_area_m2_min", "listings.bedrooms_min", "listings.delivery_status", "listings.developer", "listings.freshness",
	"listings.updated_from_source_at", "listings.location_precision", "listings.availability", "listings.withdrawn", "listings.last_activity_at",
	"places.town_slug",
	"signals.source_id", "signals.category", "signals.town_slug", "signals.listing_source_id", "signals.at",
	"datasets.as_of",
];

const NEW_LISTING_FIELDS = [
	"source", "neighbourhood_slug", "place_id", "location_precision", "availability", "withdrawn", "withdrawn_at",
	"replacement_source_id", "price_sheet_date_min", "price_sheet_date_max", "price_date_basis",
	"unit_inventory", "notices", "construction_updates", "last_activity_at", "cover_meta",
	"confidence", "sales_progress", "price_position",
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
		assert.equal(listings.fields.length, 57);
		assert.equal((await registry.getCollection("listings"))?.routable, false);
		assert.equal((await registry.getCollection("listings"))?.hidden, true);
		assert.equal(listings.fields.find((field) => field.slug === "source_id")?.indexed, true);
		assert.equal(listings.fields.find((field) => field.slug === "place_id")?.type, "string");
		assert.equal(listings.fields.find((field) => field.slug === "price_from")?.type, "number");
		assert.equal(listings.fields.find((field) => field.slug === "currency")?.type, "select");
		assert.equal(listings.fields.find((field) => field.slug === "delivery_status")?.type, "select");
		assert.deepEqual(listings.fields.find((field) => field.slug === "delivery_status")?.validation?.options, ["ready", "under_construction", "presale", "delivered", "unknown"]);
		assert.equal(listings.fields.find((field) => field.slug === "bedrooms_min")?.type, "integer");
		assert.equal(listings.fields.find((field) => field.slug === "memo")?.type, "portableText");
		const galleryField = listings.fields.find((field) => field.slug === "gallery");
		assert.equal(galleryField?.type, "repeater");
		const gallerySubFields = galleryField?.validation?.subFields ?? [];
		assert.deepEqual(gallerySubFields.map((sub) => sub.slug), [
			"image", "caption", "alt", "source_page", "captured_at", "captured_at_basis", "content_hash",
			"width", "height", "category", "is_real_estate", "score", "rank", "usage_provenance",
		]);
		assert.equal(gallerySubFields.find((sub) => sub.slug === "captured_at_basis")?.type, "select");
		assert.deepEqual(gallerySubFields.find((sub) => sub.slug === "captured_at_basis")?.options, ["camera", "source_modified", "first_seen"]);
		assert.equal(gallerySubFields.find((sub) => sub.slug === "usage_provenance")?.type, "text");
		assert.equal(listings.fields.find((field) => field.slug === "cover_meta")?.type, "json");
		assert.equal(listings.fields.find((field) => field.slug === "construction_updates")?.type, "json");
		assert.equal(listings.fields.find((field) => field.slug === "notices")?.type, "json");
		assert.equal(listings.fields.find((field) => field.slug === "notices")?.translatable, true);
		assert.equal(listings.fields.find((field) => field.slug === "unit_inventory")?.type, "json");
		assert.equal(listings.fields.find((field) => field.slug === "source")?.indexed, true);
		assert.equal(listings.fields.find((field) => field.slug === "withdrawn")?.type, "boolean");
		assert.equal(listings.fields.find((field) => field.slug === "withdrawn")?.indexed, true);
		assert.equal(listings.fields.find((field) => field.slug === "availability")?.type, "select");
		assert.deepEqual(listings.fields.find((field) => field.slug === "availability")?.validation?.options, ["available", "sold_out", "delivered"]);
		assert.equal(listings.fields.find((field) => field.slug === "location_precision")?.type, "select");
		assert.deepEqual(listings.fields.find((field) => field.slug === "location_precision")?.validation?.options, ["place", "exact", "none"]);
		assert.match(listings.fields.find((field) => field.slug === "price_sheet_date")?.label ?? "", /deprecated/i);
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
		for (const slug of ["title", "summary", "brief", "memo", "verdict", "rating", "gallery", "cover"]) {
			assert.equal(listings.fields.find((field) => field.slug === slug)?.translatable, true, `listings.${slug} is translatable`);
		}
		for (const slug of ["source_id", "town_slug", "neighbourhood", "place_id", "lat", "lng", "price_from", "price_to", "currency", "price_sheet_date", "bedrooms_min", "delivery_status", "freshness_as_of", "updated_from_source_at"]) {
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

test("engine schema sync upgrades an existing listings collection additively, defaults withdrawn to false and keeps rows", async () => {
	const seed = JSON.parse(readFileSync(join(__dirname, "..", "seed", "base.json"), "utf8"));
	const oldSeed = JSON.parse(JSON.stringify(seed));
	const oldListings = oldSeed.collections.find((collection) => collection.slug === "listings");
	oldListings.fields = oldListings.fields.filter((field) => !NEW_LISTING_FIELDS.includes(field.slug));
	const oldGallery = oldListings.fields.find((field) => field.slug === "gallery");
	oldGallery.validation.subFields = [
		{ slug: "image", label: "Image", type: "image" },
		{ slug: "caption", label: "Caption", type: "string" },
	];
	const oldDelivery = oldListings.fields.find((field) => field.slug === "delivery_status");
	oldDelivery.validation.options = ["ready", "under_construction", "presale", "unknown"];
	// Before this follow-up the listing cover was a shared (non-translatable) field.
	oldListings.fields.find((field) => field.slug === "cover").translatable = false;
	oldListings.fields.find((field) => field.slug === "price_sheet_date").label = "Price sheet date";
	// Before step 11's date-only change that field was a datetime; the sync retypes it in place.
	oldListings.fields.find((field) => field.slug === "price_sheet_date").type = "datetime";
	delete oldListings.fields.find((field) => field.slug === "price_sheet_date").validation;
	const mf = new Miniflare(
		convertV4MiniflareOptions({
			script: "export default { fetch() { return new Response('ok') } }",
			modules: true,
			d1Databases: { DB: "schema-sync-listings-test" },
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
		await emdash.applySeed(db, { $schema: oldSeed.$schema, version: oldSeed.version, collections: oldSeed.collections, blockTypes: oldSeed.blockTypes }, { onConflict: "skip", skipMediaDownload: true });
		const registry = new emdash.SchemaRegistry(db);
		const before = await registry.getCollectionWithFields("listings");
		assert.equal(before.fields.length, 41);
		assert.equal(before.fields.some((field) => field.slug === "withdrawn"), false);

		const ts = "2026-12-01T00:00:00.000Z";
		await d1
			.prepare("INSERT INTO ec_listings (id, slug, status, created_at, updated_at, published_at, version, locale, translation_group, title, source_id, town_slug, price_sheet_date) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
			.bind("L1", "owner-listing", "published", ts, ts, ts, 1, "en", "L1", "Owner listing", "owner-listing", "tulum", "2026-11-30")
			.run();

		const first = await syncSchema(db, seed);
		for (const slug of NEW_LISTING_FIELDS) assert.equal(first.addedFields.includes(`listings.${slug}`), true, `listings.${slug} should be added`);
		assert.deepEqual(first.retypedFields, ["listings.price_sheet_date"], "existing price_sheet_date datetime becomes a date string in place");
		assert.deepEqual(first.translatableFields, ["listings.cover"], "existing shared listings.cover becomes translatable in place");
		assert.deepEqual(first.widened.filter((entry) => entry.startsWith("listings.delivery_status: +delivered")), ["listings.delivery_status: +delivered"]);
		assert.equal([...first.widened].some((entry) => entry.startsWith("listings.gallery: +") && entry.includes("captured_at_basis")), true, "gallery gains the media metadata subfields");
		const after = await registry.getCollectionWithFields("listings");
		assert.equal(after.fields.length, 60);
		for (const slug of ["confidence", "sales_progress", "price_position"]) {
			const field = after.fields.find((entry) => entry.slug === slug);
			assert.equal(field?.type, "json", `listings.${slug} is a shared json fact field`);
			assert.equal(field?.translatable, false, `listings.${slug} is shared`);
		}
		assert.equal(after.fields.find((field) => field.slug === "cover")?.translatable, true, "listings.cover becomes translatable");
		for (const slug of ["source", "neighbourhood_slug", "location_precision", "availability", "withdrawn", "price_sheet_date_min", "price_sheet_date_max", "last_activity_at"]) {
			assert.equal(after.fields.find((field) => field.slug === slug)?.indexed, true, `listings.${slug} should be indexed`);
		}
		// The four date fields are date-only strings: the three new ones enforce YYYY-MM-DD;
		// deprecated price_sheet_date is a plain string because legacy sites hold ISO instants.
		const datePattern = "^[0-9]{4}-[0-9]{2}-[0-9]{2}$";
		for (const slug of ["price_sheet_date", "price_sheet_date_min", "price_sheet_date_max", "last_activity_at"]) {
			assert.equal(after.fields.find((field) => field.slug === slug)?.type, "string", `listings.${slug} is a string date field`);
		}
		assert.equal(after.fields.find((field) => field.slug === "price_sheet_date")?.validation?.pattern, undefined, "deprecated price_sheet_date keeps no pattern for legacy timestamps");
		for (const slug of ["price_sheet_date_min", "price_sheet_date_max", "last_activity_at"]) {
			assert.equal(after.fields.find((field) => field.slug === slug)?.validation?.pattern, datePattern, `listings.${slug} enforces YYYY-MM-DD`);
		}
		assert.deepEqual(after.fields.find((field) => field.slug === "delivery_status")?.validation?.options, ["ready", "under_construction", "presale", "unknown", "delivered"]);
		assert.equal((after.fields.find((field) => field.slug === "gallery")?.validation?.subFields ?? []).some((sub) => sub.slug === "captured_at_basis"), true);
		const row = await d1.prepare("SELECT id, slug, title, withdrawn FROM ec_listings WHERE id = ?").bind("L1").first();
		assert.equal(row.id, "L1");
		assert.equal(row.title, "Owner listing");
		assert.equal(Number(row.withdrawn), 0, "existing rows default withdrawn false");
		const content = new emdash.ContentRepository(db);
		const found = await content.findBySlug("listings", "owner-listing", "en");
		assert.equal(found?.data.title, "Owner listing");

		const second = await syncSchema(db, seed);
		assert.deepEqual(second.addedFields, []);
		assert.deepEqual(second.indexedFields, []);
		assert.deepEqual(second.widened, []);
		assert.deepEqual(second.retypedFields, []);
		assert.deepEqual(second.constrainedFields, []);
		assert.deepEqual(second.translatableFields, []);
		assert.equal((await d1.prepare("SELECT COUNT(*) AS n FROM ec_listings").first()).n, 1);

		// A site on the temporary throwaway workaround (fields were plain strings with no
		// validation) gets the real date type through the same sync: the pattern is applied to
		// the three date-only fields and the deprecated field stays an unconstrained string.
		await d1
			.prepare("UPDATE _emdash_fields SET validation = NULL WHERE collection_id = (SELECT id FROM _emdash_collections WHERE slug = 'listings') AND slug IN ('price_sheet_date', 'price_sheet_date_min', 'price_sheet_date_max', 'last_activity_at')")
			.run();
		const restored = await syncSchema(db, seed);
		assert.deepEqual(restored.retypedFields, []);
		assert.deepEqual([...restored.constrainedFields].sort(), [
			"listings.last_activity_at",
			"listings.price_sheet_date_max",
			"listings.price_sheet_date_min",
		]);
		const revalidated = await registry.getCollectionWithFields("listings");
		for (const slug of ["price_sheet_date_min", "price_sheet_date_max", "last_activity_at"]) {
			assert.equal(revalidated.fields.find((field) => field.slug === slug)?.validation?.pattern, datePattern, `listings.${slug} pattern restored through sync`);
		}
		assert.equal(revalidated.fields.find((field) => field.slug === "price_sheet_date")?.validation?.pattern, undefined);
		const fourth = await syncSchema(db, seed);
		assert.deepEqual(fourth.constrainedFields, []);
		assert.deepEqual(fourth.retypedFields, []);
		assert.deepEqual(fourth.translatableFields, []);
	} finally {
		await mf.dispose();
	}
});
