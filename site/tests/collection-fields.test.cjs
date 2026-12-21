/**
 * SITE-STANDARD / collection URLs: the front build validates `front-routes.json` `require` fields
 * against `src/kit/collection-fields.json`, because a tenant repository has no `site/seed/`.
 * That kit file is generated from `site/seed/base.json`; this guard fails when it drifts.
 *
 *   node --test site/tests/collection-fields.test.cjs
 */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const ROOT = join(__dirname, "..", "..");

test("front/src/kit/collection-fields.json matches site/seed/base.json", async () => {
	const { collectionFieldsJson } = await import(pathToFileURL(join(ROOT, "site", "scripts", "build-collection-fields.mjs")).href);
	const seed = JSON.parse(readFileSync(join(ROOT, "site", "seed", "base.json"), "utf8"));
	const expected = collectionFieldsJson(seed);
	const actual = readFileSync(join(ROOT, "front", "src", "kit", "collection-fields.json"), "utf8");
	assert.equal(
		actual,
		expected,
		"front/src/kit/collection-fields.json drifted from site/seed/base.json: run `node site/scripts/build-collection-fields.mjs`",
	);
});

test("the kit's collection-field lookup covers every seed collection", async () => {
	const { collectionFieldsFromSeed } = await import(pathToFileURL(join(ROOT, "site", "scripts", "build-collection-fields.mjs")).href);
	const seed = JSON.parse(readFileSync(join(ROOT, "site", "seed", "base.json"), "utf8"));
	const kit = JSON.parse(readFileSync(join(ROOT, "front", "src", "kit", "collection-fields.json"), "utf8"));
	const expected = collectionFieldsFromSeed(seed);
	assert.equal(kit.version, 1);
	assert.deepEqual(kit, expected);
	assert.ok(kit.collections.listings.includes("cover"), "listings.cover is required by the front-routes validator tests");
});
