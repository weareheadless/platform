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

const NEW_COLLECTIONS = ["site_settings", "collection_criteria", "contact_forms", "media_metadata"];
const NEW_PRODUCT_FIELDS = [
	"price_minor", "currency", "availability", "location_address", "location_city", "location_region",
	"location_neighbourhood", "location_postal_code", "location_country_code", "latitude", "longitude",
	"facts", "gallery",
];
const NEW_POST_FIELDS = ["author", "modified_at"];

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
		assert.equal(second.content?.content.created ?? 0, 0);
		assert.equal((await registry.listCollections()).length, countsBeforeSecond.collections);
		assert.equal((await registry.getCollectionWithFields("products")).fields.length, countsBeforeSecond.products);
		assert.equal((await registry.getCollectionWithFields("posts")).fields.length, countsBeforeSecond.posts);
		const afterSecond = await content.findBySlug("products", "owner-villa", "en");
		assert.equal(afterSecond.id, ownerEntry.id);
		assert.equal(afterSecond.data.title, "Owner villa");
		assert.equal(afterSecond.data.summary, "Owner-written summary");
	} finally {
		await mf.dispose();
	}
});
