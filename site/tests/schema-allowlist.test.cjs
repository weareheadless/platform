/**
 * SITE-STANDARD rule 6 / Enforcement: one schema for every site. `site/seed/base.json` holds
 * collection types only — no page-copy, theme, code or section-block schema — and the same for
 * every tenant, empty where unused.
 *
 *   node --test site/tests/schema-allowlist.test.cjs
 */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");

const ALLOWED_COLLECTIONS = new Set([
	"posts",
	"products",
	"testimonials",
	"faqs",
	"listings",
	"places",
	"signals",
	"datasets",
	"submissions",
	"site_settings",
	"collection_criteria",
	"contact_forms",
	"media_metadata",
]);
const FORBIDDEN_COLLECTIONS = ["pages", "theme", "code"];
const FORBIDDEN_CONTENT = [...FORBIDDEN_COLLECTIONS];
const FORBIDDEN_MENU_TABLES = ["menus"];

test("site/seed/base.json contains only CMS collection types from the allowlist", () => {
	const seed = JSON.parse(readFileSync(join(__dirname, "..", "seed", "base.json"), "utf8"));
	const collections = (seed.collections ?? []).map((collection) => collection.slug);
	assert.ok(collections.length > 0, "base.json declares at least one collection");
	for (const slug of collections) {
		assert.ok(ALLOWED_COLLECTIONS.has(slug), `collection "${slug}" is not in the site-standard allowlist: ${[...ALLOWED_COLLECTIONS].join(", ")}`);
	}
	for (const forbidden of FORBIDDEN_COLLECTIONS) {
		assert.equal(collections.includes(forbidden), false, `base.json must not declare "${forbidden}": page copy, design and code are the front's source`);
	}
	// The seed must not carry content for page copy, theme or code, nor section-block schema or
	// CMS navigations: those collections no longer exist and their data is code.
	for (const name of FORBIDDEN_CONTENT) {
		assert.equal(seed.content?.[name], undefined, `base.json content must not seed "${name}"`);
	}
	assert.equal(seed.blockTypes, undefined, "base.json must not carry page-section blockTypes; pages are code");
	for (const table of FORBIDDEN_MENU_TABLES) {
		assert.equal(seed[table], undefined, `base.json must not seed CMS ${table}; navigation labels are code`);
	}
	// Collection types are present for every site, even when a site never uses them.
	for (const required of ["products", "posts", "faqs", "testimonials", "site_settings", "contact_forms", "submissions"]) {
		assert.ok(collections.includes(required), `base.json is missing the shared collection "${required}"`);
	}
});
