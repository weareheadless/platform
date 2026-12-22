#!/usr/bin/env node
/**
 * W6 production data adapter tests against the step-11 ingestion contract example fixture.
 *
 * Covers: EN/ES per-locale copy + null Spanish values, shared facts, unit inventory vs project
 * price, price sheet date min/max + basis, availability/delivery including sold_out/delivered,
 * location precision (place/exact/none), out-of-extent no pin, gallery category filtering and
 * local media resolution, held no-cover rows, withdrawn tombstones (public exclusion + direct
 * 410 marker), freshness from last_activity_at (camera/source_modified only), construction
 * updates outside the gallery, evidence-only fields never rendered, legacy projection rows kept.
 *
 *   node scripts/test-atlas-w6-adapter.mjs
 */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

globalThis.__WH_CONTENT_CONTRACT__ = "content-v2";

const { createW6IngestionFixture, EVIDENCE } = await import("./fixtures/atlas-w6-ingestion.mjs");
const data = await import("../front/src/designs/atlas/lib/data.ts");
const model = await import("../front/src/designs/atlas/lib/model.ts");
const copyModule = await import("../front/src/designs/atlas/lib/copy.ts");
const detail = await import("../front/src/designs/atlas/lib/listing-detail.ts");
const detailHtml = await import("../front/src/designs/atlas/lib/listing-detail-html.ts");
const sitemap = await import("../front/src/utils/sitemap.ts");
const resolve = await import("../front/src/designs/atlas/resolve.ts");
const worldExtent = await import("../front/src/designs/atlas/lib/world-extent.ts");
const explore = await import("../front/src/designs/atlas/lib/atlas-explore-model.ts");
// explore-page.ts uses bundler-style extensionless imports, so bundle it (and explore-rail)
// with the front's own esbuild for this Node test, exactly like test-atlas-listing-media.
const here = dirname(fileURLToPath(import.meta.url));
const front = join(here, "..", "front");
const require = createRequire(join(front, "package.json"));
const { build } = require("esbuild");
const cacheDir = join(here, "..", ".cache");
mkdirSync(cacheDir, { recursive: true });
const work = mkdtempSync(join(cacheDir, "atlas-w6-adapter-"));
const bundleEntry = join(work, "entry.ts");
writeFileSync(bundleEntry, `
export { buildExploreView } from ${JSON.stringify(join(front, "src/designs/atlas/lib/explore-page.ts"))};
export { railRowHtml } from ${JSON.stringify(join(front, "src/designs/atlas/lib/explore-rail.ts"))};
`);
const bundleOut = join(work, "explore.mjs");
await build({ entryPoints: [bundleEntry], bundle: true, platform: "node", format: "esm", outfile: bundleOut, logLevel: "error" });
const { buildExploreView, railRowHtml: railRowHtmlBundle } = await import(pathToFileURL(bundleOut).href);
const explorePage = { buildExploreView };
const exploreRail = { railRowHtml: railRowHtmlBundle };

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

const fixture = createW6IngestionFixture();
globalThis[ENGINE] = fixture.handle;
const rawRow = (sourceId, locale = "en") => {
	const row = fixture.collections.listings.find((entry) => entry.locale === locale && entry.data.source_id === sourceId);
	assert.ok(row, `fixture row ${sourceId}/${locale}`);
	return row;
};
const NOW = Date.parse("2026-12-21T12:00:00Z");
const site = { locales: ["en", "es"], defaultLocale: "en" };

// 1. Contract example mapped field by field (EN) and stale-NOW-independent facts.
{
	const raw = rawRow("jade", "en");
	const listing = model.normalizeListing(raw.data, raw.slug, true, "en", NOW);
	ok(model.isContractListingRow(raw.data), "jade row is identified as a step-11 contract row");
	ok(model.CONTRACT_MARKER_FIELDS.join(",") === "source,source_id" && raw.data.source !== null && raw.data.source_id !== null, "contract marker uses the confirmed source + source_id predicate");
	ok(model.isContractListingRow({ source: "srv-content-platform", source_id: "jade" }), "contract marker does not require a site revision field");
	ok(!model.isContractListingRow({ source: null, source_id: "jade" }), "null source is not a contract row even with source_id");
	ok(!model.isContractListingRow({ source: "   ", source_id: "jade" }), "empty/whitespace source is not a contract row");
	ok(!model.isContractListingRow({ source_id: "jade" }), "source_id alone is never a contract marker");
	eq(listing.source, "srv-content-platform");
	eq(listing.sourceId, "jade");
	eq(listing.title, "Jade");
	eq(listing.summary, "English summary");
	eq(listing.brief, "English brief");
	eq(listing.notices, ["Price list updated"]);
	eq(listing.townSlug, "tulum");
	eq(listing.placeId, "place-tulum-001");
	eq(listing.neighbourhood, "Aldea Zama", "contract neighbourhood resolves from neighbourhood_slug against canonical names");
	eq(model.formatDate("2026-12-15", "en"), "15 Dec 2026", "date-only renders in UTC, never a day earlier in Americas timezones");
	eq(model.formatDate("2026-12-15", "es"), "15 dic 2026", "date-only ES renders in UTC");
	eq(model.datePart("2026-12-15"), "2026-12-15");
	eq(model.datePart("2026-12-15T00:30:00Z"), "2026-12-15", "full timestamp reduces to its UTC calendar date");
	eq(listing.neighbourhoodSlug, "aldea-zama");
	eq(listing.locationPrecision, "place");
	eq([listing.lat, listing.lng], [20.2114, -87.4298]);
	// Project price stays the project range; unit prices stay in unitInventory only.
	eq([listing.priceFrom, listing.priceTo, listing.currency], [250000, 420000, "USD"]);
	eq([listing.priceSheetDateMin, listing.priceSheetDateMax, listing.priceSheetDate, listing.priceDateBasis], ["2026-11-30", "2026-12-15", "2026-12-15", "printed"]);
	eq(listing.unitInventory?.length, 2);
	eq(listing.unitInventory?.[0], { unitType: "Jade 1BR", bedrooms: 1, bathrooms: 1, sizeM2: 62, price: 250000, currency: "USD", sheetDate: "2026-11-30", sheetDateBasis: "printed", availability: "available" });
	eq(listing.unitInventory?.[1], { unitType: "Jade 3BR", bedrooms: 3, bathrooms: 2.5, sizeM2: 138, price: 420000, currency: "USD", sheetDate: "2026-12-15", sheetDateBasis: "printed", availability: "sold" });
	const jadePrice = model.priceView(listing, { units: "usd", fx: null, locale: "en" });
	eq([jadePrice.state, jadePrice.from, jadePrice.amount, jadePrice.currency], ["fresh", true, 250000, "USD"], "hero price is the project From price, never a unit-inventory price");
	{
		const unitOnly = model.normalizeListing({ ...rawRow("jade", "en").data, price_from: 111000, price_to: 333000 }, "unit-distinct", true, "en", NOW);
		eq([unitOnly.priceFrom, unitOnly.priceTo, unitOnly.unitInventory?.[0].price, unitOnly.unitInventory?.[1].price], [111000, 333000, 250000, 420000], "project range and unit prices remain distinct");
	}
	eq([listing.availability, listing.delivery, listing.deliveryDate], ["available", "under_construction", "2027-06-30"]);
	eq([listing.bedsMin, listing.bedsMax, listing.sizeMin, listing.sizeMax, listing.bathrooms], [1, 3, 62, 138, 2]);
	eq([listing.lotMin, listing.lotMax], [null, null]);
	eq([listing.financingPlan, listing.unitTypes, listing.totalUnits, listing.developer], ["Pagos 30-30-40", "1, 2 & 3 Bedrooms", 42, "Fixture Developer"]);
	eq(listing.types, ["condo"]);
	eq(listing.updatedAt, "2026-12-20T18:00:00Z");

	// Three-facts contract: confidence, sales progress and price position parse under their
	// stored camelCase keys; null stays null until the source sends them.
	eq(listing.confidence, {
		level: "high",
		reasons: ["two developer price sheets agree", "unit inventory dated 2026-12-15"],
		reasonsEs: ["dos hojas de precios del desarrollador coinciden", "inventario de unidades fechado 2026-12-15"],
		sourcesNewest: "2026-12-15T18:00:00Z",
	});
	eq(listing.salesProgress, {
		soldShare: 0.5,
		unitsPrinted: 42,
		sold: 21,
		asOf: "2026-12-15",
		stale: false,
		change: { fromShare: 0.357, soldDelta: 6, shareDeltaPts: 14.3, months: 3 },
		changeNullReason: null,
	});
	eq(listing.pricePosition, {
		types: {
			"1_bed": { value: 2400, currency: "USD", statedValue: 2400, statedCurrency: "USD", rateAsOf: "2026-12-15", townMedian: 2610, ratio: 0.91954, cohortSize: 18, indicative: true },
			"3_bed": { value: 3100, currency: "USD", statedValue: null, statedCurrency: null, rateAsOf: null, townMedian: 2900, ratio: 1.069, cohortSize: 9, indicative: false },
		},
	});
	// Stored JSON columns may arrive encoded as strings; the adapter tolerates both.
	{
		const encoded = model.normalizeListing({
			...raw.data,
			confidence: JSON.stringify(raw.data.confidence),
			sales_progress: JSON.stringify(raw.data.sales_progress),
			price_position: JSON.stringify(raw.data.price_position),
		}, "jade-json-strings", true, "en", NOW);
		eq(encoded.confidence, listing.confidence, "stringified confidence JSON parses to the same fact");
		eq(encoded.salesProgress, listing.salesProgress, "stringified sales_progress JSON parses to the same fact");
		eq(encoded.pricePosition, listing.pricePosition, "stringified price_position JSON parses to the same fact");
	}
	// Invalid/missing required pieces never invent a fact; they normalize to null.
	eq(model.normalizeListing({ ...raw.data, confidence: { level: "certain", reasons: [], reasonsEs: [], sourcesNewest: "2026-12-15T18:00:00Z" } }, "bad-confidence", true, "en", NOW).confidence, null, "unknown confidence level is ignored");
	eq(model.normalizeListing({ ...raw.data, sales_progress: { ...raw.data.sales_progress, sold: 99 } }, "bad-sales", true, "en", NOW).salesProgress, null, "sold greater than unitsPrinted is ignored");
	eq(model.normalizeListing({ ...raw.data, price_position: { types: { bad: { value: 0, currency: "USD", townMedian: 2000, ratio: 1, cohortSize: 8, indicative: true } } } }, "bad-position", true, "en", NOW).pricePosition, null, "invalid price-position entries normalize to null");
	// Freshness: max(price_sheet_date_max, qualifying construction) only. first_seen (newer) and
	// updated_from_source_at (newer) never advance activity.
	eq(listing.lastActivityAt, "2026-12-15");
	eq(listing.freshnessAsOf, "2026-12-15");
	eq(listing.freshness, "fresh", "jade is fresh on 2026-12-21 from 2026-12-15");
	ok(!listing.held, "jade has an eligible cover so is listed");

	// Construction updates remain outside the gallery, ordered, dated, and evidence kept on model.
	eq(listing.construction.length, 2);
	eq(listing.construction[0].basis, "source_modified");
	eq(listing.construction[0].capturedAt, "2026-12-10T16:00:00Z");
	eq(listing.construction[0].image.meta?.storageKey, "jade-obra-2026-12.webp");
	eq(listing.construction[1].basis, "first_seen");
	eq(listing.construction[1].image.meta?.storageKey, "jade-obra-received.jpg");
	eq(listing.construction[0].caption, "Construction, December 2026");
	eq(listing.construction[0].alt, "Jade under construction");
	eq(listing.construction[1].caption, "Construction, received");
	eq(listing.construction[1].alt, "Jade site received");
	eq(listing.construction[0].sourcePage, EVIDENCE.constructionPage);
	ok(listing.construction[0].usageProvenance && typeof listing.construction[0].usageProvenance === "object", "construction usage_provenance is structured, not a string");

	// Stored local media wins over any hotlinked source URL supplied alongside it.
	{
		const rawHot = rawRow("jade", "en").data;
		const hot = model.normalizeListing({
			...rawHot,
			cover: { ...rawHot.cover, src: "https://static.casamigo.net/property-images/jade/hotlink.webp" },
			gallery: rawHot.gallery.map((entry, index) => index === 0 ? { ...entry, image: { ...entry.image, src: "https://static.casamigo.net/property-images/jade/hotlink.webp" } } : entry),
		}, "jade", true, "en", NOW);
		eq(hot.cover?.src, undefined, "cover drops a source URL when local storageKey is present");
		eq(hot.gallery[0].src, undefined, "gallery drops a source URL when local storageKey is present");
		eq(hot.cover?.meta?.storageKey, "jade-facade-cover.webp");
		const hotPhotos = detail.detailPhotos(hot, "https://example.test");
		ok(hotPhotos.length === 2 && hotPhotos.every((photo) => decodeURIComponent(photo.src).includes("_emdash/api/media/file/") && !photo.src.includes("static.casamigo.net")), "photos resolve from the site's media route, never the source host");
	}

	// Gallery: only marketing categories, real-estate true, addressable storage keys.
	eq(listing.gallery.map((media) => media.meta?.storageKey), ["jade-facade-cover.webp", "jade-interior-en.webp"]);
	eq(listing.gallery.map((media) => media.alt), ["Jade facade", "Jade living room"]);
	eq(listing.gallery.map((media) => media.caption), ["Facade", "Living room"]);
	ok(listing.gallery.every((media) => !/floor|obra|not-real|unkeyed/i.test(`${media.meta?.storageKey ?? ""}`)), "floor_plan/construction/false real-estate/unkeyed gallery entries are rejected");
	eq(listing.cover?.meta?.storageKey, "jade-facade-cover.webp");
	eq(listing.cover?.alt, "Jade facade");
	eq(listing.cover?.caption, "Facade");
	eq(listing.coverMeta?.category, "exterior");
	eq(listing.coverMeta?.alt, { en: "Jade facade", es: null });
	eq(listing.coverMeta?.caption, { en: "Facade", es: null });
	eq(listing.coverMeta?.sourcePage, EVIDENCE.coverPage);
	eq(listing.coverMeta?.usageProvenance?.basis, "developer_shared");
	eq(listing.cover?.sourcePage, EVIDENCE.coverPage);
	eq(listing.cover?.usageProvenance?.basis, "developer_shared");
}

// 1b. Contract facts: neighbourhood slug resolution, dual price_history shapes, snake_case
// amenities and price_per_sqm.
{
	const raw = rawRow("jade", "en");
	const listing = model.normalizeListing(raw.data, raw.slug, true, "en", NOW);
	eq([listing.neighbourhood, listing.neighbourhoodSlug], ["Aldea Zama", "aldea-zama"], "slug resolves to the canonical display name, never displayed raw");

	// Contract price_history array: dates derived from points, range preserved, change only
	// between the first and last point in one currency with at least two points.
	const ph = listing.priceHistory;
	ok(ph && ph.points === 2, "contract price_history points count comes from its dated points");
	eq([ph.firstAt, ph.lastAt], ["2026-04-24", "2026-12-15"], "first/last dates come from the price points");
	eq(ph.history.map((point) => [point.date, point.currency, point.priceMin, point.priceMax]), [
		["2026-04-24", "USD", 240000, null],
		["2026-12-15", "USD", 250000, 420000],
	], "price and priceMax stay raw numbers on each point");
	ok(ph.clear === true && typeof ph.changePct === "number" && Math.abs(ph.changePct - ((250000 - 240000) / 240000) * 100) < 1e-9, "same-currency first/last points produce the change percentage");
	const withHistory = (price_history) => model.normalizeListing({ ...raw.data, price_history }, "history-case", true, "en", NOW).priceHistory;
	const single = withHistory([{ date: "2026-04-24", price: 240000, priceMax: null, currency: "USD" }]);
	eq([single?.points, single?.firstAt, single?.lastAt], [1, "2026-04-24", "2026-04-24"]);
	eq([single?.changePct, single?.clear], [null, false], "one point has no measurable change");
	const crossCurrency = withHistory([
		{ date: "2026-01-01", price: 200000, priceMax: null, currency: "USD" },
		{ date: "2026-06-01", price: 4000000, priceMax: null, currency: "MXN" },
	]);
	eq([crossCurrency?.points, crossCurrency?.changePct, crossCurrency?.clear], [2, null, false], "different first/last currencies never produce a change percentage");
	const deduped = withHistory([
		{ date: "2026-02-01", price: 110000, priceMax: null, currency: "USD" },
		{ date: "2026-01-01", price: 100000, priceMax: null, currency: "USD" },
		{ date: "2026-01-01", price: 105000, priceMax: null, currency: "USD" },
	]);
	eq([deduped?.points, deduped?.firstAt, deduped?.lastAt, deduped?.history[0].priceMin], [2, "2026-01-01", "2026-02-01", 105000], "array is sorted oldest first and deduped per (date, currency)");
	eq(withHistory([]), null, "an empty contract array is no price history");
	eq(withHistory([{ date: "not-a-date", price: 1, currency: "USD" }]), null, "invalid contract points are dropped, never invented");

	// Legacy wrapper stays as today (same fields, raw change_pct/clear_change, no added shape).
	const legacy = model.normalizeListing(rawRow("legacy-row", "en").data, "legacy-row", true, "en", NOW);
	eq(legacy.priceHistory, {
		points: 2,
		firstAt: "2026-01-10",
		lastAt: "2026-12-01",
		changePct: 12.5,
		clear: true,
		history: [
			{ date: "2026-01-10", currency: "USD", priceMin: 177777.78, range: "USD 177,778" },
			{ date: "2026-12-01", currency: "USD", priceMin: 200000, range: "USD 200,000" },
		],
	}, "legacy price_history wrapper output is unchanged");
	eq(legacy.neighbourhood, "Aldea Zama", "legacy row keeps its display neighbourhood");

	// Canonical neighbourhood resolution for both row kinds; unknown slugs show no neighbourhood.
	const unknownSlug = model.normalizeListing({ ...raw.data, neighbourhood: null, neighbourhood_slug: "not-a-known-area" }, "unknown-hood", true, "en", NOW);
	eq([unknownSlug.neighbourhood, unknownSlug.neighbourhoodSlug], [null, "not-a-known-area"], "unknown contract slug shows no neighbourhood");
	const unknownLegacySlug = model.normalizeListing({ ...rawRow("legacy-row", "en").data, source: null, source_id: "legacy-unknown-slug", neighbourhood: null, neighbourhood_slug: "mystery-place" }, "legacy-unknown", true, "en", NOW);
	eq(unknownLegacySlug.neighbourhood, null, "unknown slug on a legacy row shows no neighbourhood");
	const rawSlugInName = model.normalizeListing({ ...rawRow("legacy-row", "en").data, source: null, source_id: "legacy-raw-slug", neighbourhood: "aldea-zama", neighbourhood_slug: null }, "legacy-raw", true, "en", NOW);
	eq(rawSlugInName.neighbourhood, "Aldea Zama", "a raw slug supplied as the legacy name resolves to the canonical name");
	const rawSlugInNameUnknown = model.normalizeListing({ ...rawRow("legacy-row", "en").data, source: null, source_id: "legacy-raw-unknown", neighbourhood: "mystery-place", neighbourhood_slug: null }, "legacy-raw-unknown", true, "en", NOW);
	eq(rawSlugInNameUnknown.neighbourhood, null, "an unknown raw slug-like name is never shown");
	const canonicalRegion = model.normalizeListing({ ...raw.data, neighbourhood: null, neighbourhood_slug: "region-15" }, "region-case", true, "en", NOW);
	eq(canonicalRegion.neighbourhood, "Región 15", "another canonical slug resolves its accented display name");

	// Filter/selector membership follows the resolved canonical name.
	const catalogue = explore.createExploreCatalogue({ listings: [listing, rawSlugInNameUnknown], places: [] }, { locale: "en", fx: null });
	eq(catalogue.values.neighbourhoods, ["Aldea Zama"], "selector lists only resolved canonical neighbourhoods (no raw slug)");
	eq(catalogue.options.neighbourhoods.find((hood) => hood.value === "Aldea Zama")?.count, 1, "selector count includes the contract row under its canonical name");
	const filtered = explore.buildExploreView(catalogue, { filters: { town: "tulum", neighbourhood: "Aldea Zama" } });
	eq(filtered.total, 1, "contract row joins the exact Aldea Zama filter");
	eq(filtered.rows[0]?.slug, "jade");

	// snake_case amenity keys translate to EN/ES; unknown keys show with underscores as spaces.
	eq(listing.amenities, ["pool", "gym", "roof_garden", "pet_friendly", "rooftop_bar"]);
	eq(model.amenityLabel("pool", "en"), "Pool");
	eq(model.amenityLabel("pool", "es"), "Alberca");
	eq(model.amenityLabel("roof_garden", "en"), "Roof garden");
	eq(model.amenityLabel("roof_garden", "es"), "Jardín en azotea");
	eq(model.amenityLabel("pet_friendly", "en"), "Pet friendly");
	eq(model.amenityLabel("pet_friendly", "es"), "Apto para mascotas");
	eq(model.amenityLabel("rooftop_bar", "en"), "rooftop bar", "unknown snake_case amenity shows with underscores turned into spaces");
	eq(model.amenityLabel("rooftop_bar", "es"), "rooftop bar");
	eq(model.amenityLabel("Some_Custom_Key", "en"), "Some Custom Key", "case of an unknown key is preserved");

	// price_per_sqm contract object matches the existing normalized shape.
	eq(listing.pricePerSqm, { indicative: true, currency: "USD", values: { price_1_bed: 2400 } });

	// Detail rendering: range, change note, no cross-currency change, localized amenities.
	const tEn = copyModule.copy("en");
	const tEs = copyModule.copy("es");
	const buildDetail = (item, locale) => {
		const t = locale === "es" ? tEs : tEn;
		return detail.buildListingDetail({
			listing: item, locale, units: locale === "es" ? "mxn" : "usd", fx: null, t, townMedianUsd: null,
			signals: [], origin: "https://example.test", detailHref: locale === "es" ? `/es/listings/${item.slug}` : `/listings/${item.slug}`,
			backHref: locale === "es" ? "/es/explore" : "/explore",
		});
	};
	const jadeDisplays = (item, locale) => {
		const built = buildDetail(item, locale);
		const t = locale === "es" ? tEs : tEn;
		return { built, html: detailHtml.renderListingDetail(built, detail.detailStrings(locale, t, copyModule.locationPrecisionNote(t))) };
	};
	const en = jadeDisplays(listing, "en");
	eq(en.built.history?.points.map((point) => point.value), ["USD 240,000", "USD 250,000 – 420,000"], "priceMax renders as a range and plain price stays plain");
	ok((en.built.history?.note ?? "").includes("Change between the first and last published price: +4.2%"), "same-currency change percentage is shown");
	ok(en.html.includes("data-detail-amenities") && en.html.includes("Roof garden") && en.html.includes("Pet friendly") && en.html.includes("rooftop bar"), "detail renders translated + fallback amenities");
	eq(en.built.amenities, ["Pool", "Gym", "Roof garden", "Pet friendly", "rooftop bar"]);
	const es = jadeDisplays(listing, "es");
	eq(es.built.amenities, ["Alberca", "Gimnasio", "Jardín en azotea", "Apto para mascotas", "rooftop bar"], "ES detail translates common snake_case amenities and keeps unknown key as sent with spaces");
	ok((es.built.history?.note ?? "").includes("Cambio entre el primer y el último precio publicado"), "ES change note localized");
	ok(es.html.includes("Jardín en azotea") && es.html.includes("rooftop bar"), "ES detail HTML uses localized amenity labels");
	const cross = model.normalizeListing({ ...raw.data, price_history: [
		{ date: "2026-01-01", price: 200000, priceMax: null, currency: "USD" },
		{ date: "2026-06-01", price: 4000000, priceMax: null, currency: "MXN" },
	] }, "cross-history", true, "en", NOW);
	const crossDisplays = jadeDisplays(cross, "en");
	ok(!(crossDisplays.built.history?.note ?? "").includes("Change between"), "cross-currency first/last points show no change percentage");
	eq(crossDisplays.built.history?.points.map((point) => point.value), ["USD 200,000", "MXN 4,000,000"]);
	const singleDisplays = jadeDisplays(model.normalizeListing({ ...raw.data, price_history: [{ date: "2026-04-24", price: 240000, priceMax: null, currency: "USD" }] }, "single-history", true, "en", NOW), "en");
	ok((singleDisplays.built.history?.note ?? "").includes("One published price so far"), "single point shows the one-price note, no change percentage");
}

// 2. Spanish row: null values stay null, never fallback to English.
{
	const raw = rawRow("jade", "es");
	const listing = model.normalizeListing(raw.data, raw.slug, true, "es", NOW);
	eq(listing.title, "Jade");
	eq(listing.summary, "Resumen en español");
	eq(listing.brief, null);
	eq(listing.notices, []);
	eq(listing.unitTypes, null);
	eq(listing.financingPlan, null);
	eq(listing.cover?.alt, undefined, "null ES cover alt stays null, never English");
	eq(listing.cover?.caption, undefined, "null ES cover caption stays null, never English");
	eq(listing.coverMeta?.alt, { en: "Jade facade", es: null });
	eq(listing.coverMeta?.caption, { en: "Facade", es: null });
	eq(listing.cover?.caption, undefined, "null ES cover_meta.caption stays null, never English or the gallery fallback");
	eq(listing.construction.map((entry) => entry.caption), ["Obra, diciembre de 2026", null], "ES construction captions stay localized and null stays null");
	eq(listing.construction.map((entry) => entry.alt), [null, null], "ES construction alt null never falls back to English");
	// A structured {en, es} construction caption/alt pair picks only the requested locale too.
	{
		const pairs = rawRow("jade", "en").data.construction_updates.map((entry) => ({ ...entry, caption: { en: "Object caption", es: null }, alt: { en: "Object alt", es: null } }));
		const objEn = model.normalizeListing({ ...rawRow("jade", "en").data, construction_updates: pairs }, "obj-en", true, "en", NOW);
		const objEs = model.normalizeListing({ ...rawRow("jade", "es").data, construction_updates: pairs }, "obj-es", true, "es", NOW);
		eq(objEn.construction[0].caption, "Object caption");
		eq(objEn.construction[0].alt, "Object alt");
		eq([objEs.construction[0].caption, objEs.construction[0].alt], [null, null], "structured ES null caption/alt never falls back to EN");
	}
	eq(listing.gallery.map((media) => media.meta?.storageKey), ["jade-facade-cover.webp", "jade-interior-es.webp"]);
	eq(listing.gallery.map((media) => media.alt ?? null), [null, null]);
	eq(listing.gallery.map((media) => media.caption ?? null), [null, "Sala"]);
	// The platform writes one shared cover object whose alt/caption are English on both rows;
	// ES copy must come from cover_meta/gallery, never the shared raw cover caption.
	{
		const rawEs = rawRow("jade", "es").data;
		const sharedCover = { ...rawEs.cover, alt: "Shared English alt", caption: "Shared English caption" };
		const listingEs = model.normalizeListing({ ...rawEs, cover: sharedCover }, "jade-es", true, "es", NOW);
		eq([listingEs.cover?.alt, listingEs.cover?.caption], [undefined, undefined], "ES cover never inherits the shared English alt/caption");
		const testTEs = copyModule.copy("es");
		const html = detailHtml.renderListingDetail(
			detail.buildListingDetail({ listing: listingEs, locale: "es", units: "mxn", fx: null, t: testTEs, townMedianUsd: null, signals: [], origin: "https://example.test", detailHref: "/es/listings/jade-es", backHref: "/es/explore" }),
			detail.detailStrings("es", testTEs, copyModule.locationPrecisionNote(testTEs)),
		);
		ok(!html.includes("Shared English"), "ES rendered detail never shows the shared English cover copy");
	}
	// Shared facts stay identical across locales.
	eq([listing.priceFrom, listing.priceTo, listing.availability, listing.bathrooms, listing.totalUnits], [250000, 420000, "available", 2, 42]);
	eq(listing.unitInventory?.length, 2);
}

// 3. Freshness cases: stored last_activity_at wins; camera advances; first_seen/updated never do.
{
	const staleRaw = rawRow("stale-stored", "en");
	const stale = model.normalizeListing(staleRaw.data, staleRaw.slug, true, "en");
	eq(stale.lastActivityAt, staleRaw.data.last_activity_at);
	eq(stale.freshness, "stale", "120-day-old stored activity is stale even with newer source update/first_seen");

	const cameraRaw = rawRow("camera-only", "en");
	const camera = model.normalizeListing(cameraRaw.data, cameraRaw.slug, true, "en");
	const cameraAt = cameraRaw.data.construction_updates.find((entry) => entry.captured_at_basis === "camera").captured_at;
	eq(camera.lastActivityAt, model.datePart(cameraAt), "camera construction advances last activity over old price date as a date-only value");
	eq(camera.freshness, "fresh", "camera evidence yields fresh listing");

	const firstSeenRaw = rawRow("first-seen-only", "en");
	const firstSeen = model.normalizeListing(firstSeenRaw.data, firstSeenRaw.slug, true, "en");
	eq(firstSeen.lastActivityAt, firstSeenRaw.data.price_sheet_date_max, "first_seen construction never advances activity");
	eq(firstSeen.freshness, "expired", "old price + first_seen only stays expired despite recent source update");

	// Full timestamp inputs are accepted alongside date-only fields; activity reduces to its date.
	const fullRaw = rawRow("full-timestamps", "en");
	const full = model.normalizeListing(fullRaw.data, fullRaw.slug, true, "en", NOW);
	eq(full.priceSheetDateMin, "2026-11-30T12:00:00Z");
	eq(full.priceSheetDateMax, "2026-12-15T16:30:00Z");
	eq(full.lastActivityAt, "2026-12-15", "full timestamp last_activity_at reduces to a date-only value");
	eq(full.freshness, "fresh", "full timestamp evidence derives freshness");
	eq(full.priceDateBasis, "drive_modified");
	eq(model.formatDate(full.priceSheetDateMax, "en"), "15 Dec 2026");
	// Date-only jade values render the exact calendar day in this server timezone (EST/Cancun).
	const jadeEn = model.normalizeListing(rawRow("jade", "en").data, "jade", true, "en", NOW);
	eq(model.formatDate(jadeEn.priceSheetDateMax, "en"), "15 Dec 2026", "date-only price sheet max never shifts a day earlier");
	eq(model.formatDate(jadeEn.priceSheetDateMin, "es"), "30 nov 2026", "date-only price sheet min renders the exact day in ES");
}

// 4. Unknowns stay null; deprecated price_sheet_date is never preferred on contract rows; invalid availabilities dropped.
{
	const nulls = model.normalizeListing(rawRow("nulls", "en").data, "nulls", true, "en", NOW);
	for (const [key, value] of Object.entries({
		neighbourhood: null,
		priceFrom: null,
		priceTo: null,
		currency: null,
		priceSheetDate: null,
		priceSheetDateMin: null,
		priceSheetDateMax: null,
		priceDateBasis: null,
		unitInventory: null,
		availability: null,
		delivery: null,
		deliveryDate: null,
		bedsMin: null,
		bedsMax: null,
		sizeMin: null,
		sizeMax: null,
		bathrooms: null,
		lotMin: null,
		lotMax: null,
		totalUnits: null,
		developer: null,
		unitTypes: null,
		financingPlan: null,
	})) eq(nulls[key], value, `unknown ${key} stays null`);
	eq(nulls.types, []);
	eq(nulls.notices, []);
	eq(nulls.freshness, "unknown");
	ok(!nulls.held && !nulls.withdrawn, "nulls row has a valid cover and stays listed");
	eq([nulls.confidence, nulls.salesProgress, nulls.pricePosition], [null, null, null], "all three new facts stay null when the source sent none");

	const deprecated = model.normalizeListing({
		...rawRow("nulls", "en").data,
		price_sheet_date: "2026-12-20",
		price_sheet_date_min: "2026-11-01",
		price_sheet_date_max: null,
	}, "deprecated", true, "en", NOW);
	eq(deprecated.priceSheetDateMax, null, "contract row without max does not invent max");
	eq(deprecated.priceSheetDate, "2026-11-01", "min is used before the deprecated price_sheet_date");
	ok(deprecated.priceSheetDate !== "2026-12-20", "deprecated price_sheet_date is not preferred");

	const invalidAvailability = model.normalizeListing({ ...rawRow("nulls", "en").data, availability: "reserved" }, "invalid-avail", true, "en", NOW);
	eq(invalidAvailability.availability, null, "listing-level reserved/sold are invalid and stay unknown/null");

	const noPrecision = model.normalizeListing({ ...rawRow("nulls", "en").data, location_precision: null, lat: 20.2, lng: -87.4 }, "no-precision", true, "en", NOW);
	eq([noPrecision.locationPrecision, noPrecision.lat, noPrecision.lng], [null, null, null], "contract coordinates without explicit precision are never pinned/inferred");
}

// 5. Location precision: exact/place/none; out-of-extent has no world pin; explore maps place->area.
{
	const exact = model.normalizeListing(rawRow("precision-exact", "en").data, "precision-exact", true, "en", NOW);
	eq([exact.locationPrecision, exact.lat, exact.lng], ["exact", 20.2114, -87.4298]);
	const none = model.normalizeListing(rawRow("precision-none", "en").data, "precision-none", true, "en", NOW);
	eq([none.locationPrecision, none.lat, none.lng], ["none", null, null], "location_precision none removes coordinates/pin");
	const outsideRaw = rawRow("out-of-extent", "en");
	const outside = model.normalizeListing(outsideRaw.data, "out-of-extent", true, "en", NOW);
	eq([outside.locationPrecision, outside.lat, outside.lng], ["place", 40.4168, -3.7038]);
	eq(worldExtent.inWorldExtent(outside.lng, outside.lat), false, "out-of-extent contract coords are outside the packaged world");
	eq(worldExtent.inWorldExtent(exact.lng, exact.lat), true, "Tulum place coords are inside the packaged world");

	const en = await data.bundle("en");
	const fx = model.fxOf(en.datasets.get("fx"));
	const view = explore.buildAtlasExploreView({ listings: en.listings, places: en.places }, { locale: "en", fx });
	const rowOf = (slug) => view.population.find((row) => row.slug === slug);
	eq(rowOf("precision-place")?.location.precision, "area", "place maps to an approximate area pin");
	eq(rowOf("precision-place")?.location.precisionLabel, "Approximate area");
	eq(rowOf("precision-exact")?.location.precision, "exact");
	eq(rowOf("precision-exact")?.location.noVerifiedRooftop, false);
	eq(rowOf("precision-none")?.location.hasPin, false, "none has no pin in explore");
	eq(rowOf("precision-none")?.location.precision, "unknown");
	eq(rowOf("precision-none")?.location.noPinNote, "No coordinates: listed without a pin");
	eq(rowOf("out-of-extent")?.location.precision, "area");
	eq(rowOf("out-of-extent")?.location.noVerifiedRooftop, true);
	ok(!view.population.some((row) => ["held-nophoto", "held-badcover", "withdrawn-listing", "withdrawn-notown", "withdrawn-replacement", "withdrawn-retained", "legacy-withdrawn"].includes(row.slug)), "explore population excludes held and withdrawn rows from counts/pins");
	ok(view.population.some((row) => row.slug === "legacy-row"), "explore population keeps the legacy row");
	ok(view.population.some((row) => row.slug === "legacy-defaults"), "explore population keeps the legacy row with all phase-0 defaults");
}

// 6. Bundle: held + withdrawn excluded; legacy rows preserved; availability sold_out/delivered stay 200.
{
	const en = await data.bundle("en");
	const slugs = new Set(en.listings.map((row) => row.slug));
	for (const present of ["jade", "legacy-row", "legacy-defaults", "stale-stored", "camera-only", "first-seen-only", "full-timestamps", "precision-place", "precision-exact", "precision-none", "out-of-extent", "sold-out", "delivered", "nulls", "facts-medium", "facts-low"]) {
		ok(slugs.has(present), `EN bundle includes ${present}`);
	}
	const nullsBundleRow = en.listings.find((row) => row.slug === "nulls");
	eq([nullsBundleRow?.confidence, nullsBundleRow?.salesProgress, nullsBundleRow?.pricePosition], [null, null, null], "bundle publishes the all-null-facts row with no invented facts");
	eq(en.listings.find((row) => row.slug === "facts-medium")?.confidence?.level, "medium");
	eq(en.listings.find((row) => row.slug === "facts-low")?.confidence?.level, "low");
	// No front-side hold depends on the three facts: only a missing eligible cover withholds a contract row.
	eq(model.normalizeListing({ ...rawRow("facts-medium", "en").data, cover: null, cover_meta: null, gallery: [] }, "facts-no-cover", true, "en", NOW).held, true, "contract row without a cover is still held regardless of facts");
	eq(model.normalizeListing({ ...rawRow("nulls", "en").data, confidence: null, sales_progress: null, price_position: null }, "facts-all-null", true, "en", NOW).held, false, "contract row with a cover and all facts null is not held");
	for (const absent of ["held-nophoto", "held-badcover", "withdrawn-listing", "withdrawn-notown", "withdrawn-replacement", "withdrawn-retained", "legacy-withdrawn"]) {
		ok(!slugs.has(absent), `EN bundle excludes held/withdrawn ${absent}`);
	}
	const legacy = en.listings.find((row) => row.slug === "legacy-row");
	ok(legacy && legacy.freshness === "fresh" && legacy.cover === null && !legacy.held && !legacy.withdrawn, "legacy W2/W4 row without contract markers stays listed with legacy freshness");
	eq([legacy?.locationPrecision, legacy?.lat, legacy?.lng], [null, 20.19, -87.46], "legacy row without location_precision keeps existing coordinate/pin behaviour");
	// Regression: phase-0 schema defaults never promote a legacy row to a contract row.
	const legacyDefaultsRaw = rawRow("legacy-defaults", "en").data;
	ok(legacyDefaultsRaw.source === null && legacyDefaultsRaw.source_id === "legacy-defaults", "legacy fixture has source null and source_id equal to the slug");
	ok(!model.isContractListingRow(legacyDefaultsRaw), "legacy row with all phase-0 defaults (withdrawn 0, nulls) is not a contract row");
	const legacyDefaults = en.listings.find((row) => row.slug === "legacy-defaults");
	ok(legacyDefaults && !legacyDefaults.held && !legacyDefaults.withdrawn && legacyDefaults.freshness === "fresh", "legacy row with phase-0 defaults stays visible with legacy freshness and no hold");
	eq([legacyDefaults?.locationPrecision, legacyDefaults?.lat, legacyDefaults?.lng], [null, 20.19, -87.46], "legacy row with phase-0 defaults keeps its existing coordinates/pin");
	eq([legacyDefaults?.cover, legacyDefaults?.gallery], [null, []], "legacy row with empty media defaults stays visible without a cover hold");
	const legacyWithdrawnRaw = rawRow("legacy-withdrawn", "en").data;
	ok(!model.isContractListingRow(legacyWithdrawnRaw), "legacy withdrawn row is still a legacy row");
	ok(model.isWithdrawnRow(legacyWithdrawnRaw), "legacy withdrawn true is still treated as withdrawn");
	// Contract row without a cover is held; contract marker is what enables the hold policy.
	const contractNoCoverRaw = rawRow("held-nophoto", "en").data;
	ok(model.isContractListingRow(contractNoCoverRaw), "held no-cover row is a contract row");
	const contractNoCover = model.normalizeListing(contractNoCoverRaw, "held-nophoto", true, "en", NOW);
	ok(contractNoCover.held && !contractNoCover.withdrawn, "contract row without a cover is held");
	ok(en.datasets.has("fx") && model.fxOf(en.datasets.get("fx"))?.rates.MXN === 19.8474, "the single FX dataset snapshot is read unchanged");
	eq(en.listings.find((row) => row.slug === "jade")?.placeId, "place-tulum-001");
	eq(data.placeOf(en, "place-tulum-001")?.slug, "tulum", "place_id resolves the published place");
	eq(data.placeOf(en, "unknown-place-id", "tulum")?.slug, "tulum", "place lookup falls back to the town slug");
	eq(legacy?.placeId, null, "legacy row without place_id keeps slug fallback");
	eq(en.listings.find((row) => row.slug === "sold-out")?.availability, "sold_out");
	eq(en.listings.find((row) => row.slug === "delivered")?.availability, "delivered");
	eq(en.listings.find((row) => row.slug === "delivered")?.delivery, "delivered");
	eq(en.translatedListings, en.listings.filter((row) => row.translated).length, "translated count reflects the visible bundle");

	const es = await data.bundle("es");
	const esSlugs = new Set(es.listings.map((row) => row.slug));
	ok(esSlugs.has("jade-es"), "ES bundle has jade-es");
	ok(!esSlugs.has("held-nophoto") && !esSlugs.has("held-badcover") && !esSlugs.has("withdrawn-listing-es") && !esSlugs.has("withdrawn-notown") && !esSlugs.has("withdrawn-replacement") && !esSlugs.has("withdrawn-retained"), "ES bundle excludes held/withdrawn rows");
	const jadeEs = es.listings.find((row) => row.slug === "jade-es");
	eq([jadeEs?.brief, jadeEs?.unitTypes, jadeEs?.financingPlan, jadeEs?.notices, jadeEs?.cover?.alt], [null, null, null, [], undefined]);
	eq(es.translatedListings, es.listings.filter((row) => row.translated).length, "ES translated count excludes held/withdrawn visible rows");
}

// 7. Sitemap excludes held + withdrawn rows, keeps legacy and published states.
{
	const rows = await sitemap.collectionSitemapData("listings", site);
	const slugs = new Set(rows.rows.map((row) => row.slug));
	ok(slugs.has("jade") && slugs.has("jade-es") && slugs.has("legacy-row") && slugs.has("legacy-defaults") && slugs.has("sold-out") && slugs.has("delivered"), "sitemap keeps published, legacy and non-withdrawn availability rows");
	for (const present of ["facts-medium", "facts-low", "nulls"]) ok(slugs.has(present), `sitemap keeps missing/partial-facts row ${present}`);
	for (const absent of ["held-nophoto", "held-badcover", "withdrawn-listing", "withdrawn-listing-es", "withdrawn-notown", "withdrawn-replacement", "withdrawn-retained", "legacy-withdrawn"]) {
		ok(!slugs.has(absent), `sitemap excludes ${absent}`);
	}
	const xml = sitemap.renderCollectionSitemapPage("listings", rows.rows, rows.rows, "https://example.test", site);
	ok(xml.includes("/listings/jade") && xml.includes("/listings/legacy-defaults") && !/held-nophoto|held-badcover|withdrawn-listing|withdrawn-notown|withdrawn-replacement|withdrawn-retained|legacy-withdrawn/.test(xml), "rendered sitemap has jade/legacy-defaults and no held/withdrawn slugs");
}

// 8. Direct detail: held -> 404/null, withdrawn -> 410 marker with town; sold_out/delivered stay normal.
{
	const held = await data.listing("held-nophoto", "en");
	eq(held, null, "held no-photo listing has no detail page");
	eq(await resolve.resolveRoute({ page: "Listing", params: { slug: "held-nophoto" }, path: "/listings/held-nophoto", locale: "en", url: new URL("https://example.test/listings/held-nophoto"), site }), null);

	const withdrawn = await data.listing("withdrawn-listing", "en");
	ok(withdrawn && "withdrawn" in withdrawn && withdrawn.withdrawn === true && withdrawn.townSlug === "tulum", "withdrawn direct lookup returns tombstone marker with town");
	const resolvedWithdrawn = await resolve.resolveRoute({ page: "Listing", params: { slug: "withdrawn-listing" }, path: "/listings/withdrawn-listing", locale: "en", url: new URL("https://example.test/listings/withdrawn-listing"), site });
	ok(resolvedWithdrawn && "withdrawn" in resolvedWithdrawn && resolvedWithdrawn.townSlug === "tulum");
	const withdrawnEs = await resolve.resolveRoute({ page: "Listing", params: { slug: "withdrawn-listing-es" }, path: "/es/listings/withdrawn-listing-es", locale: "es", url: new URL("https://example.test/es/listings/withdrawn-listing-es"), site });
	ok(withdrawnEs && withdrawnEs.withdrawn === true && withdrawnEs.townSlug === "tulum", "ES withdrawn detail keeps town link");
	const noTown = await data.listing("withdrawn-notown", "en");
	ok(noTown && "withdrawn" in noTown && noTown.townSlug === null, "tombstone without retained town slug or replacement still answers withdrawn page");
	const replacementTown = await data.listing("withdrawn-replacement", "en");
	ok(replacementTown && "withdrawn" in replacementTown && replacementTown.townSlug === "tulum" && replacementTown.replacementSourceId === "jade", "tombstone without retained town slug links to replacement's town");
	const retainedTown = await data.listing("withdrawn-retained", "en");
	ok(retainedTown && "withdrawn" in retainedTown && retainedTown.townSlug === "playa-del-carmen" && retainedTown.replacementSourceId === "jade", "merged tombstone keeps its own town_slug, not the replacement's town");

	for (const slug of ["sold-out", "delivered"]) {
		const own = await data.listing(slug, "en");
		ok(own && "listing" in own && own.listing.slug === slug && !own.listing.withdrawn, `${slug} remains a 200 published detail`);
	}
	const legacy = await data.listing("legacy-row", "en");
	ok(legacy && "listing" in legacy && legacy.listing.freshness === "fresh", "legacy listing direct detail remains unchanged");
	const legacyDefaults = await data.listing("legacy-defaults", "en");
	ok(legacyDefaults && "listing" in legacyDefaults && legacyDefaults.listing.slug === "legacy-defaults" && !legacyDefaults.listing.held, "legacy defaults listing direct detail stays visible (200), not held");
	const legacyWithdrawn = await data.listing("legacy-withdrawn", "en");
	ok(legacyWithdrawn && "withdrawn" in legacyWithdrawn && legacyWithdrawn.withdrawn === true, "legacy withdrawn true direct lookup returns withdrawn tombstone");
	for (const slug of ["facts-medium", "facts-low", "nulls"]) {
		const own = await data.listing(slug, "en");
		ok(own && "listing" in own && own.listing.slug === slug && !own.listing.held, `${slug} direct detail stays published with its facts or nulls`);
		const route = await resolve.resolveRoute({ page: "Listing", params: { slug }, path: `/listings/${slug}`, locale: "en", url: new URL(`https://example.test/listings/${slug}`), site });
		ok(route && "listing" in route && route.listing.slug === slug, `${slug} resolves through the listing route`);
	}
}

// 9. Detail panel + rendered HTML (EN and ES): mapped facts, hidden nulls, no evidence leakage.
{
	const tEn = copyModule.copy("en");
	const tEs = copyModule.copy("es");
	const jadeEn = model.normalizeListing(rawRow("jade", "en").data, "jade", true, "en", NOW);
	const enDetail = detail.buildListingDetail({ listing: jadeEn, locale: "en", units: "usd", fx: null, t: tEn, townMedianUsd: null, signals: [], origin: "https://example.test", detailHref: "/listings/jade", backHref: "/explore" });
	const factOf = (built, key) => built.facts.find((fact) => fact.key === key) ?? null;
	eq(factOf(enDetail, "availability")?.value, "Available");
	eq(factOf(enDetail, "unit-types")?.value, "1, 2 & 3 Bedrooms");
	eq(factOf(enDetail, "baths")?.value, "2");
	eq(factOf(enDetail, "units")?.value, "42");
	eq(factOf(enDetail, "financing")?.value, "Pagos 30-30-40");
	eq(factOf(enDetail, "land"), null);
	eq(enDetail.notices, ["Price list updated"]);
	eq(enDetail.brief, "English brief");
	eq([enDetail.precision, enDetail.locationPrecision], ["Approximate place · no verified rooftop point", "place"]);
	// Detail photos resolve from the site's own media route; floor plan/construction never show.
	ok(enDetail.photos.length === 2, "detail gallery has only the cover + marketing gallery photo");
	ok(enDetail.photos.every((photo) => decodeURIComponent(photo.src + (photo.srcset ?? "")).includes("_emdash/api/media/file/")), "photos resolve through the site's own media route");
	ok(enDetail.photos.every((photo) => !/floorplan|obra|not-real|unkeyed/.test(decodeURIComponent(photo.src))), "floor plan/construction/unkeyed media never enter photos");
	eq(enDetail.photos[0].alt, "Jade facade");
	eq(enDetail.photos[0].caption, "Facade");
	const htmlEn = detailHtml.renderListingDetail(enDetail, detail.detailStrings("en", tEn, copyModule.locationPrecisionNote(tEn)));
	ok(htmlEn.includes('data-detail-notices') && htmlEn.includes("Price list updated"), "notices rendered in detail");
	ok(htmlEn.includes("Availability") && htmlEn.includes("Available") && htmlEn.includes("Financing") && htmlEn.includes("Pagos 30-30-40") && htmlEn.includes("Unit types"), "contract facts rendered");
	ok(htmlEn.includes('data-location-precision="place"') && htmlEn.includes("Approximate place"), "place precision rendered from contract");
	for (const forbidden of [EVIDENCE.coverPage, EVIDENCE.galleryPage, EVIDENCE.constructionPage, EVIDENCE.usageRef, "reviewed_mapping_ref", "developer_shared", "usage_provenance", "source_page"]) {
		ok(!htmlEn.includes(forbidden), `EN detail HTML never renders evidence-only value ${forbidden}`);
	}
	ok(!/Floor plan|Construction record|jade-floorplan|jade-obra/i.test(htmlEn), "floor plan/construction never rendered as gallery or leaked");

	const jadeEs = model.normalizeListing(rawRow("jade", "es").data, "jade-es", true, "es", NOW);
	const esDetail = detail.buildListingDetail({ listing: jadeEs, locale: "es", units: "mxn", fx: null, t: tEs, townMedianUsd: null, signals: [], origin: "https://example.test", detailHref: "/es/listings/jade-es", backHref: "/es/explore" });
	eq(factOf(esDetail, "availability")?.value, "Disponible");
	eq(factOf(esDetail, "unit-types"), null, "ES null unit_types hidden, never English");
	eq(factOf(esDetail, "financing"), null, "ES null financing_plan hidden, never English");
	eq(esDetail.brief, null);
	eq(esDetail.notices, []);
	eq(esDetail.precision, "Lugar aproximado · sin techo verificado");
	eq(esDetail.locationPrecision, "place");
	eq(esDetail.photos[0].alt, "Jade · 1");
	eq(esDetail.photos[0].caption, null);
	eq(esDetail.photos[1].alt, "Sala");
	eq(esDetail.photos[1].caption, "Sala");
	const htmlEs = detailHtml.renderListingDetail(esDetail, detail.detailStrings("es", tEs, copyModule.locationPrecisionNote(tEs)));
	ok(!/Jade facade|Facade|English summary|English brief|Price list updated|Pagos 30-30-40|Bedrooms/.test(htmlEs), "ES detail never shows English alt/caption/copy/financing/unit-types");
	ok(htmlEs.includes("data-location-precision=\"place\"") && htmlEs.includes("Lugar aproximado"), "ES precision rendered");
}

// 10. Availability/delivery states + basis labels + unit labels, sold_out/delivered stay published.
{
	const tEn = copyModule.copy("en");
	const tEs = copyModule.copy("es");
	const sold = model.normalizeListing(rawRow("sold-out", "en").data, "sold-out", true, "en", NOW);
	const delivered = model.normalizeListing(rawRow("delivered", "en").data, "delivered", true, "en", NOW);
	const soldDetail = detail.buildListingDetail({ listing: sold, locale: "en", units: "usd", fx: null, t: tEn, townMedianUsd: null, signals: [], origin: "https://example.test", detailHref: "/listings/sold-out", backHref: "/explore" });
	const deliveredDetail = detail.buildListingDetail({ listing: delivered, locale: "en", units: "usd", fx: null, t: tEn, townMedianUsd: null, signals: [], origin: "https://example.test", detailHref: "/listings/delivered", backHref: "/explore" });
	eq(soldDetail.facts.find((fact) => fact.key === "availability")?.value, "Sold out");
	eq(deliveredDetail.facts.find((fact) => fact.key === "availability")?.value, "Delivered");
	ok(/Delivered/.test(deliveredDetail.facts.find((fact) => fact.key === "delivery")?.value ?? ""), "delivered delivery_status + date shown");
	ok(deliveredDetail.facts.find((fact) => fact.key === "delivery")?.value?.includes("15 Jan 2027"), "delivery date formatted");
	eq([model.basisLabel("first_seen", "en"), model.basisLabel("first_seen", "es"), model.basisLabel("camera", "en"), model.basisLabel("printed", "es"), model.basisLabel(null, "en")], ["Received", "Recibido", "Camera", "Impreso", null]);
	eq([model.availabilityLabel("available", "en"), model.availabilityLabel("sold_out", "es"), model.availabilityLabel("delivered", "en"), model.availabilityLabel(null, "en")], ["Available", "Vendido", "Delivered", null]);
	eq([model.unitAvailabilityLabel("available", "en"), model.unitAvailabilityLabel("reserved", "en"), model.unitAvailabilityLabel("sold", "es"), model.unitAvailabilityLabel(null, "en")], ["Available", "Reserved", "Vendido", null]);
	eq(model.deliveryLabel("delivered", "en"), "Delivered");
	eq(model.deliveryLabel("delivered", "es"), "Entregado");
}

// 11. Unknowns detail: no invented facts / rows in the explore detail.
{
	const tEn = copyModule.copy("en");
	const nulls = model.normalizeListing(rawRow("nulls", "en").data, "nulls", true, "en", NOW);
	const built = detail.buildListingDetail({ listing: nulls, locale: "en", units: "usd", fx: null, t: tEn, townMedianUsd: null, signals: [], origin: "https://example.test", detailHref: "/listings/nulls", backHref: "/explore" });
	for (const key of ["availability", "unit-types", "baths", "land", "units", "financing", "delivery"]) {
		eq(built.facts.find((fact) => fact.key === key) ?? null, null, `unknown ${key} fact hidden`);
	}
	eq(built.summary, []);
	eq(built.brief, null);
	eq(built.notices, []);
}

// 12. Three-facts contract: confidence, salesProgress and pricePosition normalize, render on
// detail in page locale, omit nulls cleanly, never hold a listing for missing facts, and stay
// out of world/dashboard/compare.
{
	const raw = rawRow("jade", "en");
	const listing = model.normalizeListing(raw.data, "jade", true, "en", NOW);
	eq(listing.confidence, {
		level: "high",
		reasons: ["two developer price sheets agree", "unit inventory dated 2026-12-15"],
		reasonsEs: ["dos hojas de precios del desarrollador coinciden", "inventario de unidades fechado 2026-12-15"],
		sourcesNewest: "2026-12-15T18:00:00Z",
	}, "confidence fact normalizes all four wire fields");
	eq(listing.salesProgress, {
		soldShare: 0.5,
		unitsPrinted: 42,
		sold: 21,
		asOf: "2026-12-15",
		stale: false,
		change: { fromShare: 0.357, soldDelta: 6, shareDeltaPts: 14.3, months: 3 },
		changeNullReason: null,
	}, "salesProgress fact normalizes totals, date and non-null change");
	eq(listing.pricePosition, {
		types: {
			"1_bed": { value: 2400, currency: "USD", statedValue: 2400, statedCurrency: "USD", rateAsOf: "2026-12-15", townMedian: 2610, ratio: 0.91954, cohortSize: 18, indicative: true },
			"3_bed": { value: 3100, currency: "USD", statedValue: null, statedCurrency: null, rateAsOf: null, townMedian: 2900, ratio: 1.069, cohortSize: 9, indicative: false },
		},
	}, "pricePosition fact normalizes every unit type, optional stated fields and indicative flags");
	// JSON-column string tolerance (D1 can hand back a JSON string) and absent/null all stay null.
	const asStrings = model.normalizeListing({
		...raw.data,
		confidence: JSON.stringify(raw.data.confidence),
		sales_progress: JSON.stringify(raw.data.sales_progress),
		price_position: JSON.stringify(raw.data.price_position),
	}, "jade-strings", true, "en", NOW);
	eq([asStrings.confidence?.level, asStrings.salesProgress?.sold, asStrings.pricePosition?.types["1_bed"].cohortSize], ["high", 21, 18], "JSON-encoded fact columns normalize identically");
	const mediumRaw = rawRow("facts-medium", "en");
	const medium = model.normalizeListing(mediumRaw.data, mediumRaw.slug, true, "en", NOW);
	eq([medium.confidence?.level, medium.salesProgress?.change, medium.salesProgress?.changeNullReason], ["medium", null, "no earlier count"], "medium row normalizes null change and its reason");
	eq([medium.pricePosition?.types.studio?.indicative, medium.pricePosition?.types.studio?.cohortSize], [false, 6]);
	const lowRaw = rawRow("facts-low", "en");
	const low = model.normalizeListing(lowRaw.data, lowRaw.slug, true, "en", NOW);
	eq([low.confidence?.level, low.salesProgress, low.pricePosition], ["low", null, null], "low row normalizes its single fact and omits absent sales/pricePosition");
	const nulls = model.normalizeListing(rawRow("nulls", "en").data, "nulls", true, "en", NOW);
	eq([nulls.confidence, nulls.salesProgress, nulls.pricePosition], [null, null, null], "all-null facts row normalizes every fact to null");
	// Invalid shapes never invent facts.
	const invalid = model.normalizeListing({
		...rawRow("nulls", "en").data,
		confidence: { level: "certain", reasons: ["x"], reasonsEs: ["x"], sourcesNewest: "2026-12-15T00:00:00Z" },
		sales_progress: { soldShare: 1.5, unitsPrinted: 10, sold: 2, asOf: "2026-12-15", change: null },
		price_position: { types: { studio: { value: -1, currency: "USD", townMedian: 2000, ratio: 1, cohortSize: 6, indicative: true } } },
	}, "invalid-facts", true, "en", NOW);
	eq([invalid.confidence, invalid.salesProgress, invalid.pricePosition], [null, null, null], "invalid fact shapes normalize to null (nothing rendered)");

	const tEn = copyModule.copy("en");
	const tEs = copyModule.copy("es");
	const display = (item, locale) => {
		const t = locale === "es" ? tEs : tEn;
		const built = detail.buildListingDetail({
			listing: item, locale, units: locale === "es" ? "mxn" : "usd", fx: null, t, townMedianUsd: null, signals: [],
			origin: "https://example.test", detailHref: locale === "es" ? `/es/listings/${item.slug}` : `/listings/${item.slug}`,
			backHref: locale === "es" ? "/es/explore" : "/explore",
		});
		return { built, html: detailHtml.renderListingDetail(built, detail.detailStrings(locale, t, copyModule.locationPrecisionNote(t))) };
	};

	const en = display(listing, "en");
	eq(en.built.confidence, { level: "high", label: "High confidence", reasons: ["two developer price sheets agree", "unit inventory dated 2026-12-15"], sourcesNewest: "15 Dec 2026" }, "EN detail confidence uses EN reasons and formats sourcesNewest as a date");
	eq(en.built.salesProgress, { line: "50% sold (21/42) · as of 15 Dec 2026", change: en.built.salesProgress?.change ?? null, stale: false, asOf: "2026-12-15" }, "EN sales progress line has the exact sold/units/date wording");
	ok((en.built.salesProgress?.change ?? "").includes("+14.3") && (en.built.salesProgress?.change ?? "").includes("+6") && (en.built.salesProgress?.change ?? "").includes("35.7") && (en.built.salesProgress?.change ?? "").includes("Over 3 months"), "EN change line formats all four change fields");
	eq(en.built.pricePosition?.rows.map((row) => [row.unitType, row.label, row.value, row.line, row.indicative]), [
		["1_bed", "1 bed", "USD 2,400/m²", "8% below Tulum median USD 2,610, n=18", true],
		["3_bed", "3 bed", "USD 3,100/m²", "6.9% above Tulum median USD 2,900, n=9", false],
	], "EN price position rows show unit type, value, ratio-derived median/cohort line and indicative flag");
	ok(model.pricePositionLine({ ...listing.pricePosition.types["1_bed"], ratio: 1.015 }, "Tulum", "en") === "at Tulum median USD 2,610, n=18" && model.pricePositionLine({ ...listing.pricePosition.types["1_bed"], ratio: 0.985 }, "Tulum", "es") === "en la mediana de Tulum USD 2,610, n=18", "price position says at median within ±2% in both locales");
	ok(en.html.includes('data-detail-confidence') && en.html.includes('data-confidence-badge') && en.html.includes("High confidence") && en.html.includes("two developer price sheets agree") && en.html.includes("15 Dec 2026"), "EN detail HTML renders confidence badge, reasons and date");
	ok(!en.html.includes("dos hojas de precios"), "EN detail never shows the Spanish reasons");
	ok(en.html.includes('data-detail-sales-progress') && en.html.includes('data-sales-progress-line') && en.html.includes("50% sold (21/42) · as of 15 Dec 2026") && en.html.includes('data-sales-progress-change'), "EN detail HTML renders sales progress and its change line");
	ok(en.html.includes('data-detail-price-position') && en.html.includes("8% below Tulum median USD 2,610, n=18") && en.html.includes("6.9% above Tulum median USD 2,900, n=9"), "EN detail HTML renders price position lines with ratio and median");
	ok(en.html.includes('data-price-position-type="1_bed" data-indicative="true"') && en.html.includes('data-price-position-type="3_bed" data-indicative="false"'), "price position marks per-type indicative state");
	ok((en.html.match(/data-price-position-indicative/g) ?? []).length === 1, "only the indicative price-position row carries the visible indicative marker");
	ok(!/data-price-position-type="3_bed"[\s\S]*?Indicative/.test(en.html.split('data-price-position-type="3_bed"')[1]?.split("</div>")[0] ?? ""), "non-indicative price-position row has no Indicative text");
	ok(!en.built.facts.some((fact) => /confidence|sales-progress|price-position/i.test(fact.key)), "three facts stay outside the shared facts list (compare/world/dashboard cannot leak them)");

	const esRaw = rawRow("jade", "es");
	const esListing = model.normalizeListing(esRaw.data, esRaw.slug, true, "es", NOW);
	const es = display(esListing, "es");
	eq(es.built.confidence, { level: "high", label: "Confianza alta", reasons: ["dos hojas de precios del desarrollador coinciden", "inventario de unidades fechado 2026-12-15"], sourcesNewest: "15 dic 2026" }, "ES detail confidence uses reasonsEs and ES date, never an English fallback");
	eq(es.built.salesProgress?.line, "50% vendido (21/42) · al 15 dic 2026");
	eq(es.built.pricePosition?.rows.map((row) => row.line), ["8 % por debajo de la mediana de Tulum USD 2,610, n=18", "6.9 % por encima de la mediana de Tulum USD 2,900, n=9"]);
	ok(es.html.includes("Confianza alta") && es.html.includes("dos hojas de precios del desarrollador coinciden") && es.html.includes("15 dic 2026"), "ES detail HTML renders Spanish confidence reasons and date");
	ok(!/two developer price sheets agree|High confidence|above Tulum median|below Tulum median|at Tulum median|sold \(/.test(es.html), "ES detail never falls back to English confidence, sales-progress or price-position wording");
	ok(es.html.includes("Indicativo") && (es.html.match(/data-price-position-indicative/g) ?? []).length === 1, "ES indicative marker appears only on the indicative row");

	const mediumDisplay = display(medium, "en");
	eq(mediumDisplay.built.confidence?.label, "Medium confidence");
	eq(mediumDisplay.built.salesProgress?.line, "25% sold (3/12) · as of 1 Dec 2026");
	eq(mediumDisplay.built.salesProgress?.change, null, "null change produces no change line");
	ok(mediumDisplay.html.includes('data-detail-sales-progress') && !mediumDisplay.html.includes('data-sales-progress-change') && !mediumDisplay.html.includes("no earlier count"), "null change renders only the progress line and never the changeNullReason");
	ok(mediumDisplay.html.includes("5% below Tulum median USD 2,000, n=6") && !mediumDisplay.html.includes("data-price-position-indicative") && !/\bIndicative\b/.test(mediumDisplay.html), "indicative false renders no indicative marker");
	const lowDisplay = display(low, "en");
	eq(lowDisplay.built.confidence?.label, "Low confidence");
	ok(lowDisplay.html.includes('data-detail-confidence') && lowDisplay.html.includes("Low confidence") && !lowDisplay.html.includes('data-detail-sales-progress') && !lowDisplay.html.includes('data-detail-price-position'), "low row renders its badge and omits null sales/price-position facts");
	const nullsDisplay = display(nulls, "en");
	eq([nullsDisplay.built.confidence, nullsDisplay.built.salesProgress, nullsDisplay.built.pricePosition], [null, null, null]);
	ok(!nullsDisplay.html.includes("data-detail-confidence") && !nullsDisplay.html.includes("data-detail-sales-progress") && !nullsDisplay.html.includes("data-detail-price-position") && !nullsDisplay.html.includes("data-confidence-badge") && !/Data confidence|Sales progress|Price position|price\/m²|% sold/.test(nullsDisplay.html), "all-null row renders nothing for the three facts");

	// Photo-only hold: missing facts never withhold; missing cover still does.
	ok(!nulls.held && !medium.held && !low.held, "listings with null or present facts publish (held is photo-only)");
	const noCoverFacts = model.normalizeListing({ ...mediumRaw.data, cover: null, cover_meta: null }, "facts-no-cover", true, "en", NOW);
	ok(noCoverFacts.held, "a contract row with facts but no eligible marketing cover is still held");
	const enBundle = await data.bundle("en");
	const bundleSlugs = new Set(enBundle.listings.map((row) => row.slug));
	ok(bundleSlugs.has("nulls") && bundleSlugs.has("facts-medium") && bundleSlugs.has("facts-low") && bundleSlugs.has("jade"), "bundle publishes rows with high/medium/low and all-null facts");
	const sitemapRows = await sitemap.collectionSitemapData("listings", site);
	const sitemapSlugs = new Set(sitemapRows.rows.map((row) => row.slug));
	ok(sitemapSlugs.has("nulls") && sitemapSlugs.has("facts-medium") && sitemapSlugs.has("facts-low"), "sitemap includes rows with all-null facts and every confidence level");
	const nullsDetail = await data.listing("nulls", "en");
	ok(nullsDetail && "listing" in nullsDetail && nullsDetail.listing.slug === "nulls" && nullsDetail.listing.confidence === null, "all-null facts row has a normal 200 detail entry");
	const nullsRoute = await resolve.resolveRoute({ page: "Listing", params: { slug: "nulls" }, path: "/listings/nulls", locale: "en", url: new URL("https://example.test/listings/nulls"), site });
	ok(nullsRoute && !("withdrawn" in nullsRoute), "all-null facts row resolves as a normal listing route");

	// Explore: browse rows/rail/subject carry confidence; world/dashboard/compare stay clean.
	const view = explorePage.buildExploreView({
		bundle: enBundle,
		locale: "en",
		units: "usd",
		params: new URLSearchParams("city=tulum&sort=newest"),
		pathname: "/explore",
		origin: "https://example.test",
		pageSize: 48,
	});
	const rowOf = (slug) => view.rows.find((row) => row.slug === slug);
	eq(rowOf("jade")?.confidence, { level: "high", label: "High confidence" });
	eq(rowOf("facts-medium")?.confidence, { level: "medium", label: "Medium confidence" });
	eq(rowOf("facts-low")?.confidence, { level: "low", label: "Low confidence" });
	eq(rowOf("nulls")?.confidence, null, "all-null row has no browse badge");
	eq(view.payload.homes.jade?.confidence, { level: "high", label: "High confidence" });
	const railJade = [...view.payload.rail.ranked, ...view.payload.rail.unranked].find((row) => row.slug === "jade");
	const railNulls = [...view.payload.rail.ranked, ...view.payload.rail.unranked].find((row) => row.slug === "nulls");
	eq(railJade?.confidence, { level: "high", label: "High confidence" });
	eq(railNulls?.confidence, null);
	const railJadeHtml = exploreRail.railRowHtml(railJade, "en", null);
	const railNullsHtml = exploreRail.railRowHtml(railNulls, "en", null);
	ok(railJadeHtml.includes('data-confidence-badge') && railJadeHtml.includes("High confidence") && !railNullsHtml.includes('data-confidence-badge'), "rail rows show the confidence badge only when present");
	const sideJadeHtml = detailHtml.renderListingDetail(view.payload.details.jade, view.payload.detailStrings);
	const sideNullsHtml = detailHtml.renderListingDetail(view.payload.details.nulls, view.payload.detailStrings);
	ok(sideJadeHtml.includes('data-detail-confidence') && sideJadeHtml.includes("8% below Tulum median USD 2,610, n=18") && sideJadeHtml.includes("50% sold (21/42) · as of 15 Dec 2026"), "Explore side-panel detail renders the three facts");
	ok(!/data-detail-confidence|data-detail-sales-progress|data-detail-price-position|price\/m²|% sold/.test(sideNullsHtml), "Explore side-panel detail renders all-null facts cleanly");
	const clean = JSON.stringify({
		worldListings: view.payload.worldListings,
		dashboard: view.dashboard.rows,
		latestHomes: view.payload.latestHomes,
		compareHomes: view.payload.compareHomes,
	});
	for (const forbidden of ["pricePosition", "salesProgress", "price/m²", "Sales progress", "Price position"]) {
		ok(!clean.includes(forbidden), `world/dashboard/compare payload never includes ${forbidden}`);
	}
	ok(!JSON.stringify(view.payload.worldListings).includes("confidence"), "world listings carry no confidence fact");
	// ES Explore: localized badge label and reasons for the ES row.
	const esBundle = await data.bundle("es");
	const esView = explorePage.buildExploreView({
		bundle: esBundle,
		locale: "es",
		units: "mxn",
		params: new URLSearchParams("city=tulum&sort=newest&dev=jade-es"),
		pathname: "/es/explore",
		origin: "https://example.test",
		pageSize: 48,
	});
	eq(esView.rows.find((row) => row.slug === "jade-es")?.confidence, { level: "high", label: "Confianza alta" });
	eq(esView.payload.homes["jade-es"]?.confidence, { level: "high", label: "Confianza alta" });
	eq(esView.payload.details["jade-es"]?.confidence?.reasons, ["dos hojas de precios del desarrollador coinciden", "inventario de unidades fechado 2026-12-15"]);
	ok(esView.selectedDetailHtml?.includes("Confianza alta") && esView.selectedDetailHtml?.includes("50% vendido (21/42) · al 15 dic 2026") && !/two developer price sheets/.test(esView.selectedDetailHtml ?? ""), "ES Explore side-panel detail uses localized ES facts and no English reasons");
}

rmSync(work, { recursive: true, force: true });
console.log(`test-atlas-w6-adapter: ${assertions} assertions passed`);
