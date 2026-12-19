/**
 * Proof of the front locale kit (front/src/kit/locales.ts, front/src/kit/resolve.ts) and its
 * URL parity with the engine's multi-locale CMS sitemap (site/src/lib/sitemap-i18n.ts).
 *
 * Pure checks cover locale parsing/defaults, routing (default unprefixed, other configured
 * locales under /<locale>, explicit default prefix unsupported, unknown prefix untouched -> no
 * route), stripping/localizing paths, translated slug selection, getSiteLocales from the kit's
 * site() answer, and resolve-or-404 (rewrite only on null; read errors throw).
 *
 * A Miniflare D1 fixture then renders the engine's multilingual sitemap for products and pages
 * under two different default locales and asserts every <loc> and alternate href equals the
 * front kit's localizedPath() for the same path, locale and site configuration.
 */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const { Miniflare, convertV4MiniflareOptions } = require("miniflare");

const ROOT = join(__dirname, "..");
const FRONT_KIT = join(ROOT, "..", "front", "src", "kit");

function rowId(prefix, index) {
	return (prefix + index.toString(36).toUpperCase().padStart(25, "0")).slice(0, 26);
}

const TIMESTAMP = "2026-12-01T00:00:00.000Z";

test("front locale kit and engine sitemap URLs agree on a bilingual local D1", async (t) => {
	const localesKit = await import(pathToFileURL(join(FRONT_KIT, "locales.ts")).href);
	const resolveKit = await import(pathToFileURL(join(FRONT_KIT, "resolve.ts")).href);
	const {
		DEFAULT_SITE_LOCALE,
		DEFAULT_SITE_LOCALES,
		getSiteLocales,
		isValidLocaleCode,
		localeRoute,
		localeSlugFor,
		localizedPath,
		parseSiteLocales,
		stripLocalePath,
	} = localesKit;

	await t.test("locale parsing matches the engine defaults and rules", () => {
		assert.equal(DEFAULT_SITE_LOCALE, "en");
		assert.deepEqual([...DEFAULT_SITE_LOCALES], ["en"]);
		assert.deepEqual(parseSiteLocales(null), { locales: ["en"], defaultLocale: "en" });
		assert.deepEqual(parseSiteLocales({}), { locales: ["en"], defaultLocale: "en" });
		assert.deepEqual(parseSiteLocales({ locales: '["en","es"]', default_locale: "en" }), { locales: ["en", "es"], defaultLocale: "en" });
		assert.deepEqual(parseSiteLocales({ locales: ["es", "en", "es", "bad!"], defaultLocale: "ES" }), { locales: ["es", "en"], defaultLocale: "es" });
		assert.deepEqual(parseSiteLocales({ locales: ["fr"] }), { locales: ["fr"], defaultLocale: "fr" });
		assert.deepEqual(parseSiteLocales({ locales: ["en"], default_locale: "es" }), { locales: ["es", "en"], defaultLocale: "es" });
		assert.equal(isValidLocaleCode("pt-br"), true);
		assert.equal(isValidLocaleCode("bad!"), false);
	});

	await t.test("locale routes, stripping and localized paths", () => {
		const site = { locales: ["en", "es"], defaultLocale: "en" };
		assert.deepEqual(localeRoute("/", site), { locale: "en", path: "/", unsupportedDefaultPrefix: false });
		assert.deepEqual(localeRoute("/products", site), { locale: "en", path: "/products", unsupportedDefaultPrefix: false });
		assert.deepEqual(localeRoute("/es/products/villa", site), { locale: "es", path: "/products/villa", unsupportedDefaultPrefix: false });
		assert.deepEqual(localeRoute("/es", site), { locale: "es", path: "/", unsupportedDefaultPrefix: false });
		assert.deepEqual(localeRoute("/en/products", site), { locale: "en", path: "/en/products", unsupportedDefaultPrefix: true });
		// An unconfigured prefix is not stripped, so no route resolves and the page answers 404.
		assert.deepEqual(localeRoute("/fr/products", site), { locale: "en", path: "/fr/products", unsupportedDefaultPrefix: false });
		assert.equal(stripLocalePath("/es/products/villa", "es", site), "/products/villa");
		assert.equal(stripLocalePath("/es", "es", site), "/");
		assert.equal(stripLocalePath("/products", "en", site), "/products");
		assert.equal(localizedPath("/products/villa", "en", site), "/products/villa");
		assert.equal(localizedPath("/products/villa", "es", site), "/es/products/villa");
		assert.equal(localizedPath("/", "en", site), "/");
		assert.equal(localizedPath("/", "es", site), "/es");
		assert.equal(localizedPath("/products/villa", "fr", site), "/products/villa");
		const translated = { ...site, defaultLocale: "es" };
		assert.equal(localizedPath("/products/villa", "es", translated), "/products/villa");
		assert.equal(localizedPath("/products/villa", "en", translated), "/en/products/villa");
	});

	await t.test("translated slug selection prefers the locale variant, then the default", () => {
		const site = { locales: ["en", "es"], defaultLocale: "en" };
		const translations = [
			{ locale: "en", slug: "villa-uno" },
			{ locale: "es", slug: "villa-uno-es" },
		];
		assert.equal(localeSlugFor(translations, "es", site, "fallback"), "villa-uno-es");
		assert.equal(localeSlugFor(translations, "fr", site, "fallback"), "villa-uno");
		assert.equal(localeSlugFor([{ locale: "es", slug: "solo-es" }], "en", site, "fallback"), "solo-es");
		assert.equal(localeSlugFor([], "en", site, "fallback"), "fallback");
	});

	await t.test("getSiteLocales reads the kit site() answer with English defaults", async () => {
		const key = Symbol.for("weareheadless:engine");
		const previous = globalThis[key];
		const answer = (body) => async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
		try {
			globalThis[key] = answer({ settings: {}, menus: {}, locales: ["es", "en"], defaultLocale: "es" });
			assert.deepEqual(await getSiteLocales(), { locales: ["es", "en"], defaultLocale: "es" });
			globalThis[key] = answer({ settings: {}, menus: {} });
			assert.deepEqual(await getSiteLocales(), { locales: ["en"], defaultLocale: "en" });
			globalThis[key] = answer({ settings: { locales: '["en","es"]', default_locale: "en" }, menus: {} });
			assert.deepEqual(await getSiteLocales(), { locales: ["en", "es"], defaultLocale: "en" });
		} finally {
			if (previous === undefined) delete globalThis[key];
			else globalThis[key] = previous;
		}
	});

	await t.test("resolveOr404 rewrites only on null and lets read errors throw", async () => {
		const rewrites = [];
		const astro = { rewrite: (path) => rewrites.push(path) };
		const value = { entry: "found" };
		assert.deepEqual(await resolveKit.resolveOr404(astro, () => value), value);
		assert.deepEqual(rewrites, []);
		assert.equal(await resolveKit.resolveOr404(astro, async () => null), null);
		assert.deepEqual(rewrites, ["/404"]);
		// undefined is not a null result: it is passed through without a rewrite.
		assert.equal(await resolveKit.resolveOr404(astro, () => undefined), undefined);
		assert.deepEqual(rewrites, ["/404"]);
		const boom = new Error("read failed");
		await assert.rejects(
			() =>
				resolveKit.resolveOr404(astro, async () => {
					throw boom;
				}),
			/read failed/,
		);
		assert.deepEqual(rewrites, ["/404"]);
		// Unknown locale prefix stays in the path and resolves to null -> 404.
		const site = { locales: ["en", "es"], defaultLocale: "en" };
		const route = localeRoute("/fr/products/villa", site);
		const pages = { "/products/villa": "en villa", "/es/products/villa": "es villa" };
		const resolved = await resolveKit.resolveOr404(astro, () => pages[route.path] ?? null);
		assert.equal(resolved, null);
		assert.deepEqual(rewrites, ["/404", "/404"]);
	});

	const seed = JSON.parse(readFileSync(join(ROOT, "seed", "base.json"), "utf8"));
	// The shared schema has no `pages` collection (pages are code); this fixture adds a local
	// collection with a root URL pattern to exercise the sitemap's root/alternate rules.
	const pageCollection = {
		slug: "pages",
		label: "Pages",
		labelSingular: "Page",
		urlPattern: "/{slug}",
		supports: ["drafts", "seo"],
		fields: [{ slug: "title", label: "Title", type: "string", required: true }],
		hidden: true,
	};
	const collections = [
		...seed.collections.filter((collection) => ["products", "site_settings"].includes(collection.slug)),
		pageCollection,
	];
	const mf = new Miniflare(
		convertV4MiniflareOptions({
			script: "export default { fetch() { return new Response('ok') } }",
			modules: true,
			d1Databases: { DB: "locale-kit-test" },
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
			{ $schema: seed.$schema, version: seed.version, collections, blockTypes: seed.blockTypes },
			{ onConflict: "skip", skipMediaDownload: true },
		);

		const { generateMultilingualSitemap, contentRoutePath } = await import(
			pathToFileURL(join(ROOT, "src", "lib", "sitemap-i18n.ts")).href
		);
		const { getSiteLocales: engineSiteLocales } = await import(pathToFileURL(join(ROOT, "src", "lib", "site-locales.ts")).href);

		const settingsId = rowId("S", 0);
		await d1
			.prepare(
				"INSERT INTO ec_site_settings (id, slug, status, locale, translation_group, created_at, updated_at, published_at, version, site_name, locales, default_locale) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
			)
			.bind(settingsId, "settings", "published", "en", settingsId, TIMESTAMP, TIMESTAMP, TIMESTAMP, 1, "Bilingual", '["en","es"]', "en")
			.run();

		const groupA = rowId("A", 0);
		const productRows = [
			{ id: rowId("A", 0), slug: "villa-uno", locale: "en", group: groupA },
			{ id: rowId("B", 0), slug: "villa-uno-es", locale: "es", group: groupA },
			{ id: rowId("C", 0), slug: "casa-dos", locale: "es", group: rowId("C", 0) },
		];
		for (const row of productRows) {
			await d1
				.prepare(
					"INSERT INTO ec_products (id, slug, status, author_id, primary_byline_id, created_at, updated_at, published_at, scheduled_at, deleted_at, version, live_revision_id, draft_revision_id, locale, translation_group, title) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
				)
				.bind(row.id, row.slug, "published", null, null, TIMESTAMP, TIMESTAMP, TIMESTAMP, null, null, 1, null, null, row.locale, row.group, `Title ${row.locale}`)
				.run();
		}
		const pageRows = [
			{ id: rowId("P", 0), slug: "home", locale: "en", group: rowId("P", 0) },
			{ id: rowId("Q", 0), slug: "home", locale: "es", group: rowId("P", 0) },
		];
		for (const row of pageRows) {
			await d1
				.prepare(
					"INSERT INTO ec_pages (id, slug, status, author_id, primary_byline_id, created_at, updated_at, published_at, scheduled_at, deleted_at, version, live_revision_id, draft_revision_id, locale, translation_group, title) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
				)
				.bind(row.id, row.slug, "published", null, null, TIMESTAMP, TIMESTAMP, TIMESTAMP, null, null, 1, null, null, row.locale, row.group, `Page ${row.locale}`)
				.run();
		}

		const origin = "https://example.test";
		const urlPatterns = { products: "/products/{slug}", pages: "/{slug}" };
		const locsOf = (xml) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1].replaceAll("&amp;", "&"));
		const alternateLinksOf = (xml) =>
			[...xml.matchAll(/<xhtml:link rel="alternate" hreflang="([^"]+)" href="([^"]+)" \/>/g)].map((match) => ({
				locale: match[1],
				href: match[2].replaceAll("&amp;", "&"),
			}));
		const sorted = (values) => [...values].sort();

		for (const defaultLocale of ["en", "es"]) {
			await d1.prepare("UPDATE ec_site_settings SET default_locale = ? WHERE id = ?").bind(defaultLocale, settingsId).run();
			const engineSite = await engineSiteLocales(db);
			assert.deepEqual(parseSiteLocales({ locales: ["en", "es"], defaultLocale: defaultLocale }), engineSite);

			// products: every <loc> equals the front kit's localizedPath for the same row path.
			const productXml = await generateMultilingualSitemap(db, { collection: "products", page: 1, origin }, engineSite);
			const expectedProductUrls = productRows
				.slice()
				.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
				.map((row) => origin + localizedPath(contentRoutePath(urlPatterns.products, "products", row.slug, row.id, TIMESTAMP), row.locale, engineSite));
			assert.deepEqual(locsOf(productXml), expectedProductUrls);
			const expectedAlternates = [];
			const productUrlOf = (row) =>
				origin + localizedPath(contentRoutePath(urlPatterns.products, "products", row.slug, row.id, TIMESTAMP), row.locale, engineSite);
			for (const row of productRows) {
				const siblings = productRows.filter((item) => item.group === row.group);
				for (const sibling of siblings) expectedAlternates.push(`${sibling.locale} ${productUrlOf(sibling)}`);
				const defaultSibling = siblings.find((sibling) => sibling.locale === engineSite.defaultLocale);
				if (defaultSibling) expectedAlternates.push(`x-default ${productUrlOf(defaultSibling)}`);
			}
			const foundAlternates = alternateLinksOf(productXml).map((link) => `${link.locale} ${link.href}`);
			assert.deepEqual(sorted(foundAlternates), sorted(expectedAlternates));

			// pages: the home entry is served at the root, unprefixed for the default locale.
			const pageXml = await generateMultilingualSitemap(db, { collection: "pages", page: 1, origin }, engineSite);
			const expectedPageUrls = pageRows
				.slice()
				.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
				.map((row) => {
					const path = contentRoutePath(urlPatterns.pages, "pages", row.slug, row.id, TIMESTAMP);
					const rootPath = path === "/home" ? "/" : path;
					return origin + localizedPath(rootPath, row.locale, engineSite);
				});
			assert.deepEqual(locsOf(pageXml), expectedPageUrls);
			assert.equal(expectedPageUrls.includes(`${origin}/`), true);
			assert.equal(expectedPageUrls.includes(`${origin}/${defaultLocale === "en" ? "es" : "en"}`), true);

			// A front-declared pattern (front-routes.json `collections`) is the URL the kit's own
			// localizedPath() builds from that pattern, per row locale.
			const declaredPatterns = { en: "/properties/{slug}", es: "/propiedades/{slug}" };
			const declaredXml = await generateMultilingualSitemap(db, { collection: "products", page: 1, origin }, engineSite, { products: declaredPatterns });
			const expectedDeclaredUrls = productRows
				.slice()
				.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
				.map(
					(row) =>
						origin +
						localizedPath(
							contentRoutePath(declaredPatterns[row.locale] ?? declaredPatterns[engineSite.defaultLocale], "products", row.slug, row.id, TIMESTAMP),
							row.locale,
							engineSite,
						),
				);
			assert.deepEqual(locsOf(declaredXml), expectedDeclaredUrls);
			assert.ok(expectedDeclaredUrls.some((url) => url.includes("/properties/villa-uno")), "EN row uses the EN declared route");
			assert.ok(expectedDeclaredUrls.some((url) => url.includes("/propiedades/villa-uno-es")), "ES row uses the ES declared route");
		}
	} finally {
		await mf.dispose();
	}
});
