/**
 * Local D1 proof of the generic withdrawn-listing 410 gate (compose/withdrawn-gate.mjs):
 * a withdrawn published listing answers 410 in the request's locale with a localized page and a
 * link to its town/place page, active and non-withdrawn routes fall through (null), and a site
 * with no declared collection URLs is untouched.
 *
 *   node --experimental-transform-types --test site/tests/withdrawn-gate.test.cjs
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

test("withdrawn listings answer a localized 410 page with a town link; other routes fall through", async () => {
	const seed = JSON.parse(readFileSync(join(ROOT, "seed", "base.json"), "utf8"));
	const collections = seed.collections.filter((collection) => ["listings", "places", "site_settings"].includes(collection.slug));
	const mf = new Miniflare(
		convertV4MiniflareOptions({
			script: "export default { fetch() { return new Response('ok') } }",
			modules: true,
			d1Databases: { DB: "withdrawn-gate-test" },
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

		const settingsId = rowId("S", 0);
		await d1
			.prepare(
				"INSERT INTO ec_site_settings (id, slug, status, locale, translation_group, created_at, updated_at, published_at, version, site_name, locales, default_locale) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
			)
			.bind(settingsId, "settings", "published", "en", settingsId, TIMESTAMP, TIMESTAMP, TIMESTAMP, 1, "Gate test", '["en","es"]', "en")
			.run();

		const placeColumns = "id, slug, status, locale, translation_group, created_at, updated_at, published_at, version, title, town_slug";
		const placeValues = (id, locale, title) => [id, "tulum", "published", locale, "place-group", TIMESTAMP, TIMESTAMP, TIMESTAMP, 1, title, "tulum"];
		await d1.batch([
			d1.prepare(`INSERT INTO ec_places (${placeColumns}) VALUES (${new Array(11).fill("?").join(",")})`).bind(...placeValues("P1", "en", "Tulum")),
			d1.prepare(`INSERT INTO ec_places (${placeColumns}) VALUES (${new Array(11).fill("?").join(",")})`).bind(...placeValues("P2", "es", "Tulum ES")),
		]);

		const listingColumns =
			"id, slug, status, locale, translation_group, created_at, updated_at, published_at, version, title, source_id, town, town_slug, withdrawn";
		const listingValues = (id, slug, locale, withdrawn) => [
			id, slug, "published", locale, `group-${slug}`, TIMESTAMP, TIMESTAMP, TIMESTAMP, 1, `Listing ${slug}`, slug, "Tulum", "tulum", withdrawn,
		];
		await d1.batch([
			d1.prepare(`INSERT INTO ec_listings (${listingColumns}) VALUES (${new Array(14).fill("?").join(",")})`).bind(...listingValues("L1", "gone", "en", 1)),
			d1.prepare(`INSERT INTO ec_listings (${listingColumns}) VALUES (${new Array(14).fill("?").join(",")})`).bind(...listingValues("L2", "gone", "es", 1)),
			d1.prepare(`INSERT INTO ec_listings (${listingColumns}) VALUES (${new Array(14).fill("?").join(",")})`).bind(...listingValues("L3", "active", "en", 0)),
			d1.prepare(`INSERT INTO ec_listings (${listingColumns}) VALUES (${new Array(14).fill("?").join(",")})`).bind(...listingValues("L4", "active", "es", 0)),
		]);

		const manifest = {
			version: 1,
			routes: [{ path: "/" }],
			collections: {
				// `require` is a publish requirement, not a locale: the gate must keep matching the routes.
				listings: { en: "/listings/{slug}", es: "/listings/{slug}", require: ["cover"] },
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
		const env = { SITE_ID: "gate-test", FRONT_VERSION: "v1", DB: d1, ASSETS: assets };
		const { handleWithdrawnGate, clearWithdrawnGateCache } = await import(pathToFileURL(join(ROOT, "..", "compose", "withdrawn-gate.mjs")).href);
		clearWithdrawnGateCache();

		const en = await handleWithdrawnGate(new Request("https://site.test/listings/gone"), env);
		assert.ok(en, "withdrawn EN listing answers");
		assert.equal(en.status, 410);
		assert.equal(en.headers.get("location"), null, "no redirect");
		assert.match(en.headers.get("content-type") ?? "", /text\/html/);
		const enHtml = await en.text();
		assert.match(enHtml, /No longer listed/);
		assert.match(enHtml, /href="\/towns\/tulum"/);
		assert.match(enHtml, /Tulum/);

		const es = await handleWithdrawnGate(new Request("https://site.test/es/listings/gone"), env);
		assert.equal(es.status, 410);
		const esHtml = await es.text();
		assert.match(esHtml, /Ya no está publicado/);
		assert.match(esHtml, /href="\/es\/towns\/tulum"/);

		const head = await handleWithdrawnGate(new Request("https://site.test/listings/gone", { method: "HEAD" }), env);
		assert.equal(head.status, 410);
		assert.equal(await head.text(), "");

		assert.equal(await handleWithdrawnGate(new Request("https://site.test/listings/active"), env), null, "active listing falls through");
		assert.equal(await handleWithdrawnGate(new Request("https://site.test/es/listings/active"), env), null);
		assert.equal(await handleWithdrawnGate(new Request("https://site.test/listings/missing"), env), null);
		assert.equal(await handleWithdrawnGate(new Request("https://site.test/listings"), env), null, "collection index is not a detail route");
		assert.equal(await handleWithdrawnGate(new Request("https://site.test/about"), env), null);

		const noManifest = {
			...env,
			FRONT_VERSION: "v2",
			ASSETS: { async fetch() { return new Response("not found", { status: 404 }); } },
		};
		assert.equal(await handleWithdrawnGate(new Request("https://site.test/listings/gone"), noManifest), null, "a site with no declaration is untouched");
	} finally {
		await mf.dispose();
	}
});
