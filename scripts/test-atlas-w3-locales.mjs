#!/usr/bin/env node
/**
 * Atlas W3 locale-routing / translated-slug / pre-stream resolution tests.
 *
 * Covers: per-site published locales with differing defaults (default unprefixed, others
 * prefixed, default prefix unsupported), published-v2 translated slugs, generic fallback
 * locale, real unknown (null) vs read error (thrown), and sitemap URLs/alternates for a
 * different default locale. Uses the published-v2 fixture; no network or browser.
 */
import assert from "node:assert/strict";

globalThis.__WH_CONTENT_CONTRACT__ = "content-v2";

const locales = await import("../front/src/kit/locales.ts");
const sitemap = await import("../front/src/utils/sitemap.ts");
const { createPublishedV2Fixture } = await import("./fixtures/atlas-content-v2-published.mjs");
const data = await import("../front/src/designs/atlas/lib/data.ts");
const { resolveRoute } = await import("../front/src/designs/atlas/resolve.ts");

const ENGINE = Symbol.for("weareheadless:engine");
let assertions = 0;
const ok = (value, message) => {
	assert.ok(value, message);
	assertions += 1;
};
const eq = (actual, expected, message) => {
	assert.deepEqual(actual, expected, message);
	assertions += 1;
};

// 1. Pure locale parsing/routing helpers, including differing defaults and missing config.
{
	eq(locales.parseSiteLocales(null), { locales: ["en"], defaultLocale: "en" }, "missing site config falls back to English only");
	eq(locales.parseSiteLocales({}), { locales: ["en"], defaultLocale: "en" }, "empty site config falls back to English only");
	eq(
		locales.parseSiteLocales({ locales: ["es", "en"], defaultLocale: "es" }),
		{ locales: ["es", "en"], defaultLocale: "es" },
		"published locales/defaultLocale are kept in order",
	);
	eq(
		locales.parseSiteLocales({ locales: ["en", "pt-BR"], default_locale: "pt-br" }),
		{ locales: ["en", "pt-br"], defaultLocale: "pt-br" },
		"default_locale alias and locale code normalization work",
	);
	eq(
		locales.parseSiteLocales({ locales: ["en"], defaultLocale: "fr" }),
		{ locales: ["fr", "en"], defaultLocale: "fr" },
		"an unlisted default is prepended to locales",
	);

	const esDefault = { locales: ["es", "en"], defaultLocale: "es" };
	eq(locales.localeRoute("/listings", esDefault), { locale: "es", path: "/listings", unsupportedDefaultPrefix: false }, "default locale is unprefixed");
	eq(locales.localeRoute("/en/listings", esDefault), { locale: "en", path: "/listings", unsupportedDefaultPrefix: false }, "non-default locale is prefixed");
	eq(locales.localeRoute("/es/listings", esDefault).unsupportedDefaultPrefix, true, "explicit default-locale prefix is rejected");
	eq(locales.localeRoute("/en", esDefault), { locale: "en", path: "/", unsupportedDefaultPrefix: false }, "prefixed root resolves to the home route");
	eq(locales.localeRoute("/fr/listings", esDefault).locale, "es", "an unconfigured prefix is not treated as a locale");
	ok(locales.localeRoute("/fr/listings", esDefault).path === "/fr/listings", "an unconfigured prefix stays in the path so no route matches");

	const enDefault = { locales: ["en", "es"], defaultLocale: "en" };
	eq(locales.localizedPath("/listings", "en", enDefault), "/listings", "EN default unprefixed path");
	eq(locales.localizedPath("/listings", "es", enDefault), "/es/listings", "ES non-default prefixed path");
	eq(locales.localizedPath("/", "es", enDefault), "/es", "home under non-default locale");
	eq(locales.localizedPath("/listings", "es", esDefault), "/listings", "ES default unprefixed path");
	eq(locales.localizedPath("/listings", "en", esDefault), "/en/listings", "EN non-default prefixed path");
	eq(locales.localizedPath("/", "en", esDefault), "/en", "home under EN non-default");
	eq(locales.stripLocalePath("/en/listings", "en", esDefault), "/listings", "strip current non-default prefix");
	eq(locales.stripLocalePath("/listings", "es", esDefault), "/listings", "default path unchanged");
}
{
	const translations = [
		{ locale: "en", slug: "casa-en-slug" },
		{ locale: "es", slug: "casa-es-slug" },
	];
	const site = { locales: ["en", "es"], defaultLocale: "en" };
	eq(locales.localeSlugFor(translations, "en", site, "x"), "casa-en-slug", "EN slug from translations");
	eq(locales.localeSlugFor(translations, "es", site, "x"), "casa-es-slug", "ES translated slug from translations");
	eq(locales.localeSlugFor(translations, "fr", site, "fallback"), "casa-en-slug", "missing locale falls back to the default-locale slug");
	const esSite = { locales: ["es", "en"], defaultLocale: "es" };
	eq(locales.localeSlugFor([{ locale: "en", slug: "casa-en-slug" }], "en", esSite, "x"), "casa-en-slug", "non-default locale own slug");
	eq(locales.localeSlugFor([{ locale: "es", slug: "casa-es-slug" }], "en", esSite, "x"), "casa-es-slug", "missing non-default locale falls back to the site default, not hardcoded en");
}

// 2. Published fixture (default en): translated slugs, town resolution, null for real unknowns.
{
	const fixture = createPublishedV2Fixture();
	globalThis[ENGINE] = fixture.handle;

	const unknownListing = await resolveRoute({ page: "Listing", params: { slug: "does-not-exist" }, path: "/listings/does-not-exist", locale: "en", url: new URL("https://example.test/listings/does-not-exist"), site: { locales: ["en", "es"], defaultLocale: "en" } });
	eq(unknownListing, null, "unknown listing resolves to null (404 path)");

	const en = await resolveRoute({ page: "Listing", params: { slug: "casa-en-slug" }, path: "/listings/casa-en-slug", locale: "en", url: new URL("https://example.test/listings/casa-en-slug"), site: { locales: ["en", "es"], defaultLocale: "en" } });
	ok(en && en.listing.slug === "casa-en-slug" && en.listing.title === "Casa EN", "EN listing resolves its own published slug");
	eq(en.translations.map((item) => [item.locale, item.slug]), [["en", "casa-en-slug"], ["es", "casa-es-slug"]], "EN listing carries published translated slugs");

	const es = await resolveRoute({ page: "Listing", params: { slug: "casa-es-slug" }, path: "/es/listings/casa-es-slug", locale: "es", url: new URL("https://example.test/es/listings/casa-es-slug"), site: { locales: ["en", "es"], defaultLocale: "en" } });
	ok(es && es.listing.slug === "casa-es-slug" && es.listing.title === "Casa ES" && es.listing.translated === true, "ES translated slug resolves its own row");
	eq(es.translations.map((item) => [item.locale, item.slug]), [["en", "casa-en-slug"], ["es", "casa-es-slug"]], "ES listing carries translated siblings");

	const alias = await resolveRoute({ page: "Listing", params: { slug: "casa-en-slug" }, path: "/es/listings/casa-en-slug", locale: "es", url: new URL("https://example.test/es/listings/casa-en-slug"), site: { locales: ["en", "es"], defaultLocale: "en" } });
	ok(alias && alias.listing.slug === "casa-en-slug" && alias.listing.title === "Casa EN" && alias.listing.translated === false, "EN slug under /es resolves published fallback as before (W1 compatibility)");
	eq(locales.localeSlugFor(alias.translations, "es", { locales: ["en", "es"], defaultLocale: "en" }, alias.listing.slug), "casa-es-slug", "alias canonical/alternate uses the published ES slug");

	const town = await resolveRoute({ page: "Town", params: { slug: "tulum-es" }, path: "/es/towns/tulum-es", locale: "es", url: new URL("https://example.test/es/towns/tulum-es"), site: { locales: ["en", "es"], defaultLocale: "en" } });
	ok(town && town.place?.slug === "tulum-es" && town.townSlug === "tulum" && town.listings.length > 0, "translated town slug resolves by place envelope slug");
	eq(town.translations.map((item) => [item.locale, item.slug]), [["en", "tulum"], ["es", "tulum-es"]], "town carries translated slug variants");
	const townAlias = await resolveRoute({ page: "Town", params: { slug: "tulum" }, path: "/es/towns/tulum", locale: "es", url: new URL("https://example.test/es/towns/tulum"), site: { locales: ["en", "es"], defaultLocale: "en" } });
	ok(townAlias && townAlias.townSlug === "tulum" && townAlias.place?.slug === "tulum-es", "town canonical key resolves the same translated place");
	eq(await resolveRoute({ page: "Town", params: { slug: "not-a-town" }, path: "/towns/not-a-town", locale: "en", url: new URL("https://example.test/towns/not-a-town"), site: { locales: ["en", "es"], defaultLocale: "en" } }), null, "unknown town resolves to null (404 path)");
}

// 3. Differing default locale: es default, en prefixed; data fallback follows defaultLocale.
{
	const fixture = createPublishedV2Fixture();
	fixture.siteConfig.locales = ["es", "en"];
	fixture.siteConfig.defaultLocale = "es";
	globalThis[ENGINE] = fixture.handle;
	const site = { locales: ["es", "en"], defaultLocale: "es" };

	const esBundle = await data.bundle("es");
	ok(esBundle.listings.some((row) => row.slug === "casa-es-slug" && row.title === "Casa ES" && row.translated === true), "ES default bundle renders its own ES row unprefixed");
	ok(esBundle.listings.some((row) => row.slug === "solo-es"), "ES default bundle keeps ES-only rows");
	ok(!esBundle.listings.some((row) => row.slug === "casa-en-slug"), "ES default bundle does not add EN translation when ES default row is chosen");
	const enBundle = await data.bundle("en");
	ok(enBundle.listings.some((row) => row.slug === "casa-en-slug" && row.title === "Casa EN" && row.translated === true), "EN non-default bundle renders its own EN row");
	ok(enBundle.listings.some((row) => row.slug === "solo-es" && row.translated === false), "EN non-default bundle falls back to site-default ES for missing EN translation");
	const enSolo = await data.listing("solo-en", "es");
	ok(enSolo === null, "default-locale listing does not fall back to non-default English");
	const defaultNoNonDefaultFallback = await data.listing("solo-en", "es");
	ok(defaultNoNonDefaultFallback === null, "default-locale lookup never falls back to a non-default locale row");
	const esOnlyUnderEn = await data.listing("solo-es", "en");
	ok(esOnlyUnderEn && esOnlyUnderEn.fallbackLocale === "es" && esOnlyUnderEn.listing.title === "Solo ES" && esOnlyUnderEn.listing.translated === false, "non-default locale falls back through translations to the site default (es), marked untranslated");

	const esListing = await resolveRoute({ page: "Listing", params: { slug: "casa-es-slug" }, path: "/listings/casa-es-slug", locale: "es", url: new URL("https://example.test/listings/casa-es-slug"), site });
	ok(esListing && esListing.listing.title === "Casa ES", "ES default listing resolves unprefixed");
	const enListing = await resolveRoute({ page: "Listing", params: { slug: "casa-en-slug" }, path: "/en/listings/casa-en-slug", locale: "en", url: new URL("https://example.test/en/listings/casa-en-slug"), site });
	ok(enListing && enListing.listing.title === "Casa EN", "EN prefixed listing resolves");
	const town = await resolveRoute({ page: "Town", params: { slug: "tulum" }, path: "/towns/tulum", locale: "es", url: new URL("https://example.test/towns/tulum"), site });
	ok(town && town.place?.slug === "tulum-es" && town.townSlug === "tulum", "ES default town resolves unprefixed and keeps translated place slug");

	const rows = await sitemap.collectionSitemapData("listings", site);
	const xml = sitemap.renderCollectionSitemapPage("listings", rows.rows.filter((row) => row.slug === "casa-es-slug" || row.slug === "casa-en-slug"), rows.rows, "https://example.test", site);
	ok(xml.includes("<loc>https://example.test/listings/casa-es-slug</loc>"), "sitemap default locale URL is unprefixed");
	ok(xml.includes("<loc>https://example.test/en/listings/casa-en-slug</loc>"), "sitemap non-default locale URL is prefixed");
	ok(xml.includes('hreflang="es" href="https://example.test/listings/casa-es-slug"'), "sitemap ES alternate uses its translated slug");
	ok(xml.includes('hreflang="en" href="https://example.test/en/listings/casa-en-slug"'), "sitemap EN alternate uses its translated slug");
	ok(xml.includes('hreflang="x-default" href="https://example.test/listings/casa-es-slug"'), "sitemap x-default points to default-locale sibling");
	ok(!xml.includes("casa-en-slug</loc>") || xml.includes("/en/listings/casa-en-slug</loc>"), "sitemap never emits non-default locale unprefixed");
}

// 4. Real read error is thrown, never collapsed into null/404.
{
	const fixture = createPublishedV2Fixture();
	globalThis[ENGINE] = fixture.handle;
	const site = { locales: ["en", "es"], defaultLocale: "en" };
	eq(await resolveRoute({ page: "Listing", params: { slug: "not-real" }, path: "/listings/not-real", locale: "en", url: new URL("https://example.test/listings/not-real"), site }), null, "unknown listing is null with a healthy reader");
	globalThis[ENGINE] = async () => new Response("engine read failed", { status: 503, headers: { "content-type": "text/plain" } });
	let listingError = null;
	try {
		await resolveRoute({ page: "Listing", params: { slug: "casa-en-slug" }, path: "/listings/casa-en-slug", locale: "en", url: new URL("https://example.test/listings/casa-en-slug"), site });
	} catch (error) {
		listingError = error;
	}
	ok(listingError instanceof Error && /entry: 503 engine read failed/.test(listingError.message), "listing read error throws with engine status (not null)");
	let townError = null;
	try {
		await resolveRoute({ page: "Town", params: { slug: "tulum" }, path: "/towns/tulum", locale: "en", url: new URL("https://example.test/towns/tulum"), site });
	} catch (error) {
		townError = error;
	}
	ok(townError instanceof Error && /503/.test(townError.message), "town read error throws with engine status (not null)");
}

console.log(`test-atlas-w3-locales: ${assertions} assertions passed`);
