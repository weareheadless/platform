/**
 * W1/W2 Atlas explore presentation model tests. Pure fixture tests plus a read-only
 * proof against the actual local reconstructed projection on 127.0.0.1:4390.
 * No browser, no deploy, no writes.
 *
 *   node scripts/test-atlas-explore-model.mjs
 */
import assert from "node:assert/strict";

const explore = await import("../front/src/designs/atlas/lib/atlas-explore-model.ts");
const focusMetrics = await import("../front/src/designs/atlas/lib/focus-metrics.ts");
const atlasModel = await import("../front/src/designs/atlas/lib/model.ts");

const {
	createExploreCatalogue,
	buildExploreView,
	buildAtlasExploreView,
	buildExploreCoverage,
	parseExploreQuery,
	validateExploreFilters,
	exploreHref,
	exploreFilterKey,
	filterExploreRows,
	sortExploreRows,
	exploreLabels,
	emptyExploreFilters,
	EXPLORE_PAGE_SIZE,
} = explore;
const { formatAreaRange, normalizeListing, normalizePlace } = atlasModel;

let assertions = 0;
const ok = (value, message) => {
	assert.ok(value, message);
	assertions += 1;
};
const eq = (actual, expected, message) => {
	assert.deepEqual(actual, expected, message);
	assertions += 1;
};
const throwsNot = (fn, message) => {
	assert.doesNotThrow(fn, message);
	assertions += 1;
};

const fx = {
	base: "USD",
	rates: { MXN: 20, CAD: 1.4, EUR: 0.9 },
	asOf: "2026-12-14T11:15:06.990192+00:00",
	fresh: true,
	source: "fixture",
	series: {},
	change: {},
};
const staleFx = { ...fx, fresh: false, asOf: "2026-12-01T00:00:00.000Z" };

let next = 0;
const listing = (over = {}) => {
	next += 1;
	return {
		slug: `home-${next}`,
		sourceId: `src-${next}`,
		title: `Home ${next}`,
		summary: `Summary ${next}`,
		town: "Tulum",
		townSlug: "tulum",
		neighbourhood: "Aldea Zama",
		lat: 20.1937468,
		lng: -87.4601411,
		priceFrom: 100000,
		priceTo: 100000,
		currency: "USD",
		priceSheetDate: "2026-11-10T00:00:00.000Z",
		sizeMin: 100,
		sizeMax: 120,
		bedsMin: 1,
		bedsMax: 2,
		types: ["Condo"],
		delivery: "ready",
		deliveryDate: "dic-2025",
		developer: "Dev",
		freshness: "fresh",
		freshnessAsOf: "2026-11-10T00:00:00.000Z",
		pricePerSqm: null,
		amenities: [],
		gallery: [],
		construction: [],
		cover: null,
		memo: null,
		verdict: null,
		rating: null,
		updatedAt: "2026-11-10T00:00:00.000Z",
		pois: null,
		confidence: null,
		salesProgress: null,
		pricePosition: null,
		translated: false,
		...over,
	};
};
const places = [
	{ townSlug: "tulum", title: "Tulum" },
	{ townSlug: "cozumel", title: "Cozumel" },
	{ townSlug: "playa-del-carmen", title: "Playa del Carmen" },
];
const sourceOf = (listings) => ({ listings, places });
const build = (listings, options = {}) =>
	buildAtlasExploreView(sourceOf(listings), { locale: "en", fx, ...options });
const find = (view, slug) => view.population.find((row) => row.slug === slug);

// ---------------------------------------------------------------------------------------
// 1. Required focus fixtures through the explore model: 4/5 median 250, delta -20.0%;
//    sibling [1000] => combined median 300 (not 625); shared hood names stay separate.
// ---------------------------------------------------------------------------------------
{
	const rows = [
		listing({ slug: "a", priceFrom: 100, priceTo: 100 }),
		listing({ slug: "b", priceFrom: 200, priceTo: 200 }),
		listing({ slug: "c", priceFrom: 300, priceTo: 300 }),
		listing({ slug: "d", priceFrom: 400, priceTo: 400, priceSheetDate: "2026-11-09T00:00:00.000Z" }),
		listing({ slug: "e", priceFrom: null, priceTo: null, currency: null, freshness: "unknown", priceSheetDate: null }),
		listing({ slug: "sibling", neighbourhood: "Centro", priceFrom: 1000, priceTo: 1000 }),
		listing({
			slug: "cozumel-shared",
			town: "Cozumel",
			townSlug: "cozumel",
			neighbourhood: "Centro",
			priceFrom: 900,
			priceTo: 900,
		}),
		listing({ slug: "unassigned", town: "", townSlug: "", neighbourhood: null, priceFrom: 700, priceTo: 700 }),
	];
	const view = build(rows, { scope: { scope: "neighbourhood", townSlug: "tulum", hoodKey: "aldea zama" } });
	const hood = view.benchmarks.neighbourhood;
	eq(hood.total, 5, "neighbourhood total includes unpriced");
	eq(hood.priced, 4);
	eq(hood.medianUsd, 250);
	eq(hood.missingCounts.no_price, 1);
	eq(hood.missingCounts.expired, 0);
	eq(hood.sample, "4 of 5 listings priced");
	eq(hood.exclusions, "Excludes 1 No price published");
	eq(hood.status, "available");
	eq(hood.asOf, "2026-11-10T00:00:00.000Z", "latest eligible price list date");
	eq(hood.asOfDisplay, atlasModel.formatDate(hood.asOf, "en"));
	const missingSum = Object.values(hood.missingCounts).reduce((sum, n) => sum + n, 0);
	eq(missingSum, hood.total - hood.priced, "missing reasons explain every non-priced row");

	// Combined Tulum median: [100,200,300,400,1000] => 300, never average of hood medians.
	const city = view.benchmarks.city;
	eq(city.total, 6);
	eq(city.priced, 5);
	eq(city.medianUsd, 300);
	ok(city.medianUsd !== (250 + 1000) / 2, "never a median of medians");
	eq(city.key, "city:tulum");
	eq(city.label, "Tulum");

	// Shared name in Cozumel is a separate key and population.
	const coz = build(rows, { filters: { town: "cozumel", neighbourhood: "Centro" } });
	eq(coz.scope, { scope: "neighbourhood", townSlug: "cozumel", hoodKey: "centro" });
	eq(coz.benchmarks.neighbourhood.key, "hood:cozumel:centro");
	eq(coz.benchmarks.neighbourhood.total, 1);
	eq(coz.benchmarks.neighbourhood.medianUsd, 900);
	ok(coz.benchmarks.neighbourhood.key !== hood.key, "town is part of the canonical hood key");

	// Unassigned geography counts at region only, never invented into a town or hood.
	const region = build(rows);
	eq(region.total, 8);
	eq(region.benchmarks.region.total, 8);
	eq(region.options.towns.some((town) => town.slug === ""), false);
	eq(region.benchmarks.city, null);

	// Delta: ask 200 vs median 250 => -20.0%; ask 300 vs 300 => exact equality.
	const below = build(rows, {
		scope: { scope: "neighbourhood", townSlug: "tulum", hoodKey: "aldea zama" },
		selectedSlug: "b",
	});
	eq(below.selection.status, "selected");
	eq(below.selection.delta.pct, -20);
	eq(below.selection.delta.formatted, "-20.0%");
	eq(below.selection.delta.direction, "below");
	eq(below.selection.delta.text, "-20.0% below neighbourhood median");
	eq(below.selection.delta.caption, "below neighbourhood median");
	eq(below.selection.delta.medianUsd, 250);
	eq(below.selection.delta.medianDisplay, "USD 250");
	eq(below.selection.delta.medianScope, "neighbourhood");

	const equalRows = [
		listing({ slug: "eq-low", priceFrom: 100, priceTo: 100 }),
		listing({ slug: "eq-mid", priceFrom: 200, priceTo: 200 }),
		listing({ slug: "eq-high", priceFrom: 300, priceTo: 300 }),
	];
	const equal = build(equalRows, {
		locale: "es",
		units: "mxn",
		scope: { scope: "neighbourhood", townSlug: "tulum", hoodKey: "aldea zama" },
		selectedSlug: "eq-mid",
	});
	eq(equal.selection.delta.pct, 0);
	eq(equal.selection.delta.formatted, "0.0%");
	eq(equal.selection.delta.direction, "equal");
	eq(equal.selection.delta.text, "0.0% igual a la mediana de la colonia");
	eq(equal.selection.delta.caption, "igual a la mediana de la colonia");
	ok(!Object.is(equal.selection.delta.pct, -0), "delta never negative zero");
}

// ---------------------------------------------------------------------------------------
// 2. Price honesty: fresh/stale/expired/unknown, From/Desde, no FX/stale FX, 48h datasets
// ---------------------------------------------------------------------------------------
{
	const rows = [
		listing({ slug: "usd", priceFrom: 200000, priceTo: 200000 }),
		listing({
			slug: "mxn-range",
			priceFrom: 2000000,
			priceTo: 4000000,
			currency: "MXN",
			priceSheetDate: "2026-11-15T00:00:00.000Z",
		}),
		listing({ slug: "stale-mxn", priceFrom: 1000000, priceTo: 1000000, currency: "MXN", freshness: "stale" }),
		listing({
			slug: "expired-usd",
			priceFrom: 500000,
			priceTo: 900000,
			freshness: "expired",
			priceSheetDate: "2025-08-30T00:00:00.000Z",
		}),
		listing({
			slug: "no-price",
			priceFrom: null,
			priceTo: null,
			currency: null,
			freshness: "unknown",
			priceSheetDate: null,
		}),
	];
	const view = build(rows);
	const usd = find(view, "usd").price;
	eq(usd.state, "fresh");
	eq(usd.display, "USD 200,000");
	eq(usd.from, false);
	eq(usd.isFrom, false);
	eq(usd.askUsd, 200000);
	eq(usd.comparable, true);
	eq(usd.missingReason, null);
	eq(usd.sourceAskDisplay, "USD 200,000");

	const range = find(view, "mxn-range").price;
	eq(range.state, "fresh");
	eq(range.from, true);
	eq(range.isFrom, true);
	eq(range.display, "USD 100,000", "MXN 2,000,000 at 20 MXN/USD is USD 100,000");
	eq(range.converted, true);
	eq(range.currency, "USD");
	eq(range.sourceCurrency, "MXN");
	eq(range.sourceAskDisplay, "MXN 2,000,000–4,000,000");
	eq(range.askUsd, 100000);
	eq(view.labels.price.from, "From");

	const stale = find(view, "stale-mxn").price;
	eq(stale.state, "stale");
	eq(stale.display, "USD 50,000");
	eq(stale.secondary, `Price list ${atlasModel.formatDate("2026-11-10T00:00:00.000Z", "en")}`);
	eq(stale.askUsd, 50000);

	const expired = find(view, "expired-usd").price;
	eq(expired.state, "expired");
	eq(expired.display, null, "withdrawn price is withheld, not current");
	eq(expired.amount, null);
	eq(expired.askUsd, null);
	eq(expired.missingReason, "expired");
	eq(expired.from, false, "withdrawn price does not advertise From");
	eq(expired.isFrom, false);
	ok(String(expired.secondary).includes("Last seen USD 500,000"), "expired shows last seen as secondary");
	ok(String(expired.secondary).includes(atlasModel.formatDate("2025-08-30T00:00:00.000Z", "en")));
	eq(expired.priceSheetDateDisplay, atlasModel.formatDate("2025-08-30T00:00:00.000Z", "en"));

	const noPrice = find(view, "no-price").price;
	eq(noPrice.state, "unknown");
	eq(noPrice.display, null);
	eq(noPrice.amount, null);
	eq(noPrice.askUsd, null);
	eq(noPrice.missingReason, "no_price");
	ok(noPrice.display !== "USD 0" && noPrice.amount !== 0, "missing price is not zero");
	eq(view.labels.price.statusUnknown, "Status unknown");

	// Localized Spanish source/range/secondary labels.
	const es = buildAtlasExploreView(sourceOf(rows), { locale: "es", units: "mxn", fx });
	const esRange = find(es, "mxn-range").price;
	eq(esRange.from, true);
	eq(es.labels.price.from, "Desde");
	ok(String(esRange.display).includes("2,000,000"), "MXN units show MXN amount in ES");
	eq(find(es, "stale-mxn").price.secondary, `Precio de lista ${atlasModel.formatDate("2026-11-10T00:00:00.000Z", "es")}`);
	eq(find(es, "expired-usd").price.secondary, `Visto por última vez USD 500,000 · ${atlasModel.formatDate("2025-08-30T00:00:00.000Z", "es")}`);

	// No FX: USD still comparable, MXN explained as missing; no parity and no MXN mislabel.
	const noFx = build(rows, { fx: null, units: "mxn" });
	const noFxRange = find(noFx, "mxn-range").price;
	eq(noFxRange.display, "MXN 2,000,000", "MXN target reads the MXN source without conversion");
	eq(noFxRange.currency, "MXN");
	eq(noFxRange.askUsd, null);
	eq(noFxRange.missingReason, "no_fx");
	const noFxUsd = build(rows, { fx: null, units: "usd" });
	eq(find(noFxUsd, "mxn-range").price.display, "MXN 2,000,000", "source code kept when USD conversion fails");
	eq(find(noFxUsd, "mxn-range").price.currency, "MXN");
	eq(find(noFxUsd, "mxn-range").price.askUsd, null);
	eq(noFx.fx.fresh, false);
	eq(noFx.fx.conversionActive, false);
	eq(noFx.fx.mxnPerUsd, null);
	eq(noFx.fx.activeAsOf, null);
	ok(noFx.fx.line.includes("No current exchange rate"));
	eq(noFx.benchmarks.region.priced, 1, "only the USD fresh/stale row is comparable without a rate");
	eq(noFx.benchmarks.region.missingCounts.no_fx, 2);
	eq(noFx.currency, "USD", "failed conversion never puts MXN on the shared axis");
	eq(noFx.benchmarks.region.medianDisplay, "USD 200,000", "median shown in source USD, not relabelled MXN");

	// Stale FX (older than 48 h): same honesty, with declared snapshot date retained.
	const staleView = build(rows, { fx: staleFx, units: "mxn", locale: "es" });
	eq(staleView.fx.fresh, false);
	eq(staleView.fx.declaredAsOf, "2026-12-01T00:00:00.000Z");
	ok(staleView.fx.declaredAsOfDisplay && staleView.fx.declaredAsOfDisplay.includes("2026"));
	eq(staleView.fx.activeAsOf, null);
	eq(staleView.fx.mxnPerUsd, null);
	ok(staleView.fx.line.includes("Sin tipo de cambio vigente"));
	eq(find(staleView, "mxn-range").price.display, "MXN 2,000,000", "MXN target reads MXN source; conversion to USD benchmark is withheld");
	eq(find(staleView, "mxn-range").price.missingReason, "no_fx");
	eq(find(staleView, "usd").price.display, "USD 200,000", "USD source cannot be relabelled MXN on a stale rate");
	eq(staleView.benchmarks.region.priced, 1);
	eq(staleView.currency, "USD");
	ok(String(staleView.benchmarks.region.medianDisplay).startsWith("USD "), "stale converted median stays source currency");

	// FX freshness derived from the datasets fx entry with the 48-hour rule.
	const fxRow = {
		slug: "fx",
		title: "Exchange rates",
		asOf: "2026-12-14T11:15:06.990192+00:00",
		data: { base: "USD", rates: { MXN: 19.8474 }, as_of: "2026-12-14T11:15:06.990192+00:00", source: "fixture" },
	};
	const derivedSource = { listings: rows, places, datasets: new Map([["fx", fxRow]]) };
	const within = buildAtlasExploreView(derivedSource, {
		locale: "en",
		now: Date.parse("2026-12-15T00:00:00Z"),
	});
	eq(within.fx.fresh, true);
	eq(within.fx.mxnPerUsd, 19.8474);
	ok(within.fx.line.includes("14 Dec 2026 11:15 UTC"));
	ok(within.fx.line.includes("1 USD = 19.8474 MXN"));
	eq(find(within, "mxn-range").price.askUsd, 2000000 / 19.8474);

	const after = buildAtlasExploreView(derivedSource, {
		locale: "en",
		now: Date.parse("2026-12-17T00:00:00Z"),
	});
	eq(after.fx.fresh, false);
	eq(after.fx.mxnPerUsd, null);
	eq(find(after, "mxn-range").price.askUsd, null);
	ok(after.fx.line.includes("No current exchange rate"));
}

// ---------------------------------------------------------------------------------------
// 3. Area range / single bound / omitted and bedrooms
// ---------------------------------------------------------------------------------------
{
	const rows = [
		listing({ slug: "range", bedsMin: null, bedsMax: null, sizeMin: 43.97, sizeMax: 124.08 }),
		listing({ slug: "single", bedsMin: null, bedsMax: null, sizeMin: 70, sizeMax: 70 }),
		listing({ slug: "min-only", bedsMin: null, bedsMax: null, sizeMin: 50, sizeMax: null }),
		listing({ slug: "max-only", bedsMin: null, bedsMax: null, sizeMin: null, sizeMax: 130 }),
		listing({ slug: "no-size", bedsMin: null, bedsMax: null, sizeMin: null, sizeMax: null }),
		listing({ slug: "beds-range", bedsMin: 0, bedsMax: 3 }),
		listing({ slug: "beds-single", bedsMin: 2, bedsMax: 2 }),
		listing({ slug: "beds-max-only", bedsMin: null, bedsMax: 4 }),
		listing({ slug: "beds-none", bedsMin: null, bedsMax: null }),
	];
	const en = build(rows, { units: "usd", locale: "en" });
	eq(find(en, "range").area.display, "473 – 1,336 ft²");
	eq(find(en, "range").area.kind, "range");
	eq(find(en, "range").area.lowM2, 43.97);
	eq(find(en, "single").area.display, "753 ft²");
	eq(find(en, "single").area.kind, "single");
	eq(find(en, "min-only").area.display, "538 ft²");
	eq(find(en, "min-only").area.lowM2, 50);
	eq(find(en, "min-only").area.highM2, 50);
	eq(find(en, "max-only").area.display, "1,399 ft²");
	eq(find(en, "max-only").area.lowM2, 130);
	eq(find(en, "no-size").area.display, null);
	eq(find(en, "no-size").area.kind, "unknown");
	eq(find(en, "range").area.display, formatAreaRange(43.97, 124.08, "usd", "en"));

	const es = build(rows, { units: "mxn", locale: "es" });
	eq(find(es, "range").area.display, "44 – 124.1 m²");
	eq(find(es, "single").area.display, "70 m²");
	eq(find(es, "no-size").area.display, null, "missing size omitted, never zero");

	eq(find(en, "beds-range").bedrooms.display, "0–3");
	eq(find(en, "beds-single").bedrooms.display, "2");
	eq(find(en, "beds-max-only").bedrooms.display, "4");
	eq(find(en, "beds-none").bedrooms.display, null);

	// Bedrooms filter is the existing minimum `N+` semantics over the published upper bound.
	eq(build(rows, { filters: { beds: 2 } }).total, 3, "0-3, 2-2, max-only 4 match 2+");
	eq(build(rows, { filters: { beds: 1 } }).total, 3, "null bedrooms are excluded");
	eq(build(rows, { filters: { beds: 3 } }).total, 2, "0-3 and max-only 4 match 3+");
	eq(build(rows, { filters: { beds: 5 } }).total, 0);
}

// ---------------------------------------------------------------------------------------
// 4. Location precision and no-pin honesty (never inferred, never synthetic)
// ---------------------------------------------------------------------------------------
{
	const rows = [
		listing({ slug: "coords-decimals", lat: 20.1937468123456, lng: -87.4601411987654 }),
		listing({ slug: "authoritative-exact", locationPrecision: "exact" }),
		listing({ slug: "authoritative-area", locationPrecision: "area" }),
		listing({ slug: "bad-precision", locationPrecision: "rooftop-ish" }),
		listing({ slug: "no-coords", lat: null, lng: null }),
		listing({ slug: "half-coords", lat: 20.19, lng: null }),
		listing({ slug: "out-of-range", lat: 999, lng: -87.46 }),
	];
	const en = build(rows);
	const enLabels = exploreLabels("en");
	const esLabels = exploreLabels("es");
	eq(enLabels.precision.note, "Location precision unknown · no verified rooftop point");
	eq(esLabels.precision.note, "Precisión de ubicación desconocida · sin techo verificado");
	eq(enLabels.precision.noPin, "No coordinates: listed without a pin");
	eq(esLabels.precision.noPin, "Sin coordenadas: aparece sin pin");

	const decimals = find(en, "coords-decimals").location;
	eq(decimals.precision, "unknown", "many coordinate decimals do not certify precision");
	eq(decimals.noVerifiedRooftop, true);
	eq(decimals.approximate, false);
	eq(decimals.precisionLabel, "Location precision unknown");
	eq(decimals.coordinates, { lat: 20.1937468123456, lng: -87.4601411987654 });
	eq(decimals.pin, { lat: 20.1937468123456, lng: -87.4601411987654 });
	eq(decimals.hasPin, true);
	eq(decimals.noPinNote, null);
	eq(decimals.precisionNote, enLabels.precision.note);

	const exact = find(en, "authoritative-exact").location;
	eq(exact.precision, "exact");
	eq(exact.noVerifiedRooftop, false);
	eq(exact.precisionLabel, "Published location");
	ok(!/Exact location|Ubicación exacta/.test(`${enLabels.precision.exact}|${esLabels.precision.exact}`), "no exact-location claim wording in either locale");

	const area = find(en, "authoritative-area").location;
	eq(area.precision, "area");
	eq(area.approximate, true);
	eq(area.noVerifiedRooftop, true);
	eq(area.precisionLabel, "Approximate area");
	eq(exploreLabels("es").precision.area, "Área aproximada");
	eq(find(en, "bad-precision").location.precision, "unknown");

	for (const slug of ["no-coords", "half-coords", "out-of-range"]) {
		const row = find(en, slug);
		eq(row.location.coordinates, null, `${slug}: no valid coordinate pair`);
		eq(row.location.pin, null);
		eq(row.location.hasPin, false);
		eq(row.lat, null);
		eq(row.lng, null);
		eq(row.location.noPinNote, "No coordinates: listed without a pin");
	}
	const es = buildAtlasExploreView(sourceOf(rows), { locale: "es", units: "mxn", fx });
	eq(find(es, "no-coords").location.noPinNote, "Sin coordenadas: aparece sin pin");
	eq(find(es, "no-coords").location.precisionNote, esLabels.precision.note);
}

// ---------------------------------------------------------------------------------------
// 5. Coverage invariants: 0/0, 0/N, stale/expired withholding, filters, pagination
// ---------------------------------------------------------------------------------------
{
	// 0/0 empty scope
	const empty = build([], { scope: { scope: "city", townSlug: "nowhere" } });
	eq(empty.total, 0);
	eq(empty.benchmarks.city.total, 0);
	eq(empty.benchmarks.city.priced, 0);
	eq(empty.benchmarks.city.medianUsd, null);
	eq(empty.benchmarks.city.medianDisplay, null);
	eq(empty.benchmarks.city.status, "empty");
	eq(empty.benchmarks.city.statusLabel, "No published listings");
	eq(empty.benchmarks.city.sample, "0 of 0 listings priced");
	eq(empty.benchmarks.city.exclusions, "No excluded rows");
	eq(empty.benchmarks.city.missing, []);
	const emptyEs = build([], { locale: "es", units: "mxn", fx, scope: { scope: "city", townSlug: "nowhere" } });
	eq(emptyEs.benchmarks.city.statusLabel, "Sin listados publicados");
	eq(emptyEs.benchmarks.city.exclusions, "Sin filas excluidas");

	// 0/N all unpriced: expired + no price, never zero.
	const unpricedRows = [
		listing({ slug: "exp1", freshness: "expired", priceFrom: 300000, priceTo: 300000 }),
		listing({ slug: "exp2", freshness: "expired", priceFrom: 250000, priceTo: 250000, currency: "MXN" }),
		listing({ slug: "noprice", freshness: "unknown", priceFrom: null, priceTo: null, currency: null }),
	];
	const unpriced = build(unpricedRows);
	const cov = unpriced.benchmarks.region;
	eq(cov.total, 3);
	eq(cov.priced, 0);
	eq(cov.unpriced, 3);
	eq(cov.medianUsd, null);
	eq(cov.medianDisplay, null);
	eq(cov.status, "unpriced");
	eq(cov.statusLabel, "No published price");
	eq(cov.sample, "0 of 3 listings priced");
	eq(cov.missingCounts.expired, 2);
	eq(cov.missingCounts.no_price, 1);
	eq(Object.values(cov.missingCounts).reduce((sum, n) => sum + n, 0), cov.total - cov.priced);
	eq(cov.exclusions, "Excludes 1 No price published · 2 Price withdrawn");
	eq(cov.missing.map((entry) => entry.reason), ["no_price", "expired"]);
	ok(unpriced.rows.every((row) => row.price.display === null));

	// Extended fixture with mixed states and filtering/paging/population identity.
	const mixed = [
		listing({ slug: "m1", title: "Alpha", neighbourhood: "Aldea Zama", priceFrom: 100, priceTo: 100, updatedAt: "2026-11-01T00:00:00Z" }),
		listing({ slug: "m2", title: "Bravo", neighbourhood: "Aldea Zama", priceFrom: 200, priceTo: 200, types: ["Casas"], updatedAt: "2026-11-03T00:00:00Z" }),
		listing({ slug: "m3", title: "Charlie", neighbourhood: "Aldea Zama", priceFrom: 300, priceTo: 300, updatedAt: "2026-11-02T00:00:00Z" }),
		listing({ slug: "m4", title: "Delta", neighbourhood: "La Veleta", priceFrom: 400, priceTo: 400, updatedAt: "2026-11-04T00:00:00Z" }),
		listing({ slug: "m5", title: "Echo", neighbourhood: "Aldea Zama", priceFrom: null, priceTo: null, currency: null, freshness: "unknown", updatedAt: "2026-11-05T00:00:00Z" }),
		listing({ slug: "m6", title: "Foxtrot", neighbourhood: "La Veleta", freshness: "expired", priceFrom: 500, priceTo: 500, updatedAt: "2026-11-06T00:00:00Z" }),
	];
	const full = build(mixed);
	const page = build(mixed, { filters: { page: 2, sort: "low" }, pageSize: 2, selectedSlug: "m1" });
	eq(page.total, 6, "total is the full filtered population, not the page");
	eq(page.pageSize, 2);
	eq(page.pageCount, 3);
	eq(page.page, 2);
	eq(page.pageRequested, 2);
	eq(page.pageClamped, false);
	eq(page.rows.map((row) => row.slug), ["m3", "m4"], "low sort puts null asks last");
	eq(page.population.length, 6);
	ok(!("m5" in page) && page.rows.every((row) => row.price.askUsd !== null));

	const clamped = build(mixed, { filters: { page: 99 }, pageSize: 2 });
	eq(clamped.page, 3);
	eq(clamped.pageRequested, 99);
	eq(clamped.pageClamped, true);
	eq(clamped.rows.length, 2);

	// Filtered subset denominators: state filter expired leaves 1/1 with expired reason.
	const expiredOnly = build(mixed, { filters: { state: "expired" } });
	eq(expiredOnly.total, 1);
	eq(expiredOnly.coverage.total, 1);
	eq(expiredOnly.coverage.priced, 0);
	eq(expiredOnly.coverage.missingCounts.expired, 1);
	eq(expiredOnly.coverage.status, "unpriced");
	eq(expiredOnly.labels.price.missing.expired, "Price withdrawn");

	// Type + neighbourhood filters are exact.
	eq(build(mixed, { filters: { type: "Casas" } }).rows.map((row) => row.slug), ["m2"]);
	eq(build(mixed, { filters: { neighbourhood: "La Veleta" } }).total, 2);
	eq(build(mixed, { filters: { town: "tulum", neighbourhood: "Aldea Zama" } }).scope.scope, "neighbourhood");
	eq(build(mixed, { filters: { town: "tulum", neighbourhood: "Aldea Zama" }, scope: { scope: "neighbourhood", townSlug: "tulum", hoodKey: "aldea zama" } }).benchmarks.neighbourhood.total, 4);

	// Sorts: name, low/high with unavailable last, newest tie by title.
	eq(build(mixed, { filters: { sort: "name" } }).rows.map((row) => row.title).slice(0, 3), ["Alpha", "Bravo", "Charlie"]);
	eq(build(mixed, { filters: { sort: "low" } }).rows.map((row) => row.slug), ["m1", "m2", "m3", "m4", "m5", "m6"]);
	eq(build(mixed, { filters: { sort: "high" } }).rows.map((row) => row.slug), ["m4", "m3", "m2", "m1", "m5", "m6"]);
	eq(build(mixed, { filters: { sort: "newest" } }).rows.map((row) => row.slug), ["m6", "m5", "m4", "m2", "m3", "m1"]);
	eq(sortExploreRows(full.rows, "name").map((row) => row.title)[0], "Alpha");
	eq(filterExploreRows(full.rows, { ...emptyExploreFilters(), beds: 2 }).length, 6);

	// Population key is stable across page/sort/selection and changes with filter.
	const baseKey = build(mixed).populationKey;
	eq(build(mixed, { filters: { page: 2, sort: "high" } }).populationKey, baseKey);
	eq(build(mixed, { filters: { sort: "low" }, selectedSlug: "m2" }).populationKey, baseKey);
	ok(build(mixed, { filters: { state: "expired" } }).populationKey !== baseKey);
	eq(exploreFilterKey(emptyExploreFilters()), "all");
	eq(exploreFilterKey({ ...emptyExploreFilters(), town: "tulum", beds: 2 }), "town=tulum&beds=2");

	// Filtered-out selected home and unknown selection never fall back to another row.
	const filteredOut = build(mixed, { filters: { type: "Casas" }, selectedSlug: "m1" });
	eq(filteredOut.selection.status, "filtered_out");
	eq(filteredOut.selection.requestedSlug, "m1");
	eq(filteredOut.selection.row, null);
	eq(filteredOut.selection.delta, null);
	eq(build(mixed, { filters: { type: "Casas" }, selectedSlug: "m1", scope: { scope: "listing", slug: "m1" } }).coverage, null);
	const notFound = build(mixed, { selectedSlug: "does-not-exist" });
	eq(notFound.selection.status, "not_found");
	eq(notFound.selection.row, null);
	eq(build(mixed, { selectedSlug: null }).selection.status, "none");

	const listingScope = build(mixed, { scope: { scope: "listing", slug: "m1" } });
	eq(listingScope.selection.status, "selected", "listing scope implies its requested listing");
	eq(listingScope.selection.row.slug, "m1");
	eq(listingScope.coverage.scope, "listing");
	eq(listingScope.coverage.key, "listing:m1");
	eq(listingScope.coverage.total, 1);
	eq(listingScope.coverage.priced, 1);
	eq(listingScope.coverage.status, "single");
	eq(listingScope.coverage.statusLabel, "One published price — not a market comparison");
	eq(listingScope.coverage.asOf, "2026-11-10T00:00:00.000Z");

	// Reusable low-level coverage builder.
	const low = buildExploreCoverage(full.rows, { scope: "neighbourhood", townSlug: "tulum", hoodKey: "aldea zama" }, {
		locale: "en",
		units: "usd",
		fx,
		townLabels: { tulum: "Tulum" },
	});
	eq(low.total, 4);
	eq(low.priced, 3);
	eq(low.medianUsd, 200);

	// Extreme outlier does not move the median and the common domain covers it.
	const outlierRows = [
		listing({ slug: "o1", priceFrom: 100, priceTo: 100 }),
		listing({ slug: "o2", priceFrom: 200, priceTo: 200 }),
		listing({ slug: "o3", priceFrom: 300, priceTo: 300 }),
		listing({ slug: "o4", priceFrom: 400, priceTo: 400 }),
		listing({ slug: "o5", priceFrom: 10000, priceTo: 10000 }),
	];
	const outlier = build(outlierRows);
	eq(outlier.benchmarks.region.medianUsd, 300);
	eq(outlier.domainUsd[0], 0);
	ok(outlier.domainUsd[1] >= 10000, "domain covers visible outlier ask");
	eq(outlier.domainUsd[1], 20000, "readable 1/2/5 x 10^n upper tick");
}

// ---------------------------------------------------------------------------------------
// 6. Query parsing, invalid values dropped, explicit filters, links, bilingual fallback
// ---------------------------------------------------------------------------------------
{
	const rows = [
		listing({ slug: "c1", town: "Tulum", townSlug: "tulum", neighbourhood: "Aldea Zama", types: ["Condo"], bedsMin: 1, bedsMax: 2 }),
		listing({ slug: "c2", town: "Tulum", townSlug: "tulum", neighbourhood: "La Veleta", types: ["Casas"], bedsMin: 2, bedsMax: 4 }),
		listing({ slug: "c3", town: "Cozumel", townSlug: "cozumel", neighbourhood: "Centro", types: ["Villa"], bedsMin: 1, bedsMax: 1 }),
	];
	const cat = createExploreCatalogue(sourceOf(rows), { locale: "en", fx });
	eq(cat.values.towns, ["cozumel", "tulum"]);
	eq(cat.values.neighbourhoods, ["Aldea Zama", "Centro", "La Veleta"]);
	eq(cat.values.types, ["Casas", "Condo", "Villa"]);
	eq(cat.options.towns.find((town) => town.slug === "tulum").count, 2);
	eq(cat.options.neighbourhoods.find((hood) => hood.value === "Aldea Zama").hoodKey, "aldea zama");
	eq(cat.options.types.find((type) => type.value === "Condo").label, "Condo");
	eq(exploreLabels("es").filters.neighbourhood, "Colonia");

	const parsed = parseExploreQuery(
		"?town=tulum&neighbourhood=Aldea%20Zama&type=Condo&state=fresh&beds=1&sort=low&page=2&focus=unfolded",
		cat,
	);
	eq(parsed.dropped, [], "unknown extra query keys are not filter errors");
	eq(parsed.filters, {
		town: "tulum",
		neighbourhood: "Aldea Zama",
		type: "Condo",
		state: "fresh",
		beds: 1,
		sort: "low",
		page: 2,
	});
	const empties = parseExploreQuery("?town=&neighbourhood=&type=&state=&beds=&sort=&page=", cat);
	eq(empties.dropped, []);
	eq(empties.filters, emptyExploreFilters());

	const invalid = parseExploreQuery(
		"?town=Atlantis&neighbourhood=aldea%20zama&type=condo&state=freshish&beds=2.5&sort=cheap&page=0",
		cat,
	);
	eq(invalid.dropped, ["town", "neighbourhood", "type", "state", "beds", "sort", "page"]);
	eq(invalid.filters, emptyExploreFilters());
	eq(parseExploreQuery("?beds=-1", cat).dropped, ["beds"]);
	eq(parseExploreQuery("?beds=abc", cat).dropped, ["beds"]);
	eq(parseExploreQuery("?page=-2", cat).dropped, ["page"]);
	eq(parseExploreQuery("?page=1.5", cat).dropped, ["page"]);
	eq(parseExploreQuery("?page=03", cat).dropped, ["page"]);

	// Explicit filter validation and merge with query (only provided keys override).
	const explicit = validateExploreFilters({ town: "tulum", state: "nope", beds: 0, sort: "high" }, cat);
	eq(explicit.dropped, ["state", "beds"]);
	eq(explicit.filters.town, "tulum");
	eq(explicit.filters.sort, "high");
	const merged = buildExploreView(cat, {
		query: "?town=tulum&page=2&sort=low",
		filters: { state: "fresh" },
	});
	eq(merged.filters.town, "tulum", "explicit patch does not wipe query town");
	eq(merged.filters.page, 2, "explicit patch does not wipe query page");
	eq(merged.filters.sort, "low", "explicit patch does not wipe query sort");
	eq(merged.filters.state, "fresh");
	const cleared = buildExploreView(cat, { query: "?town=tulum", filters: { town: null } });
	eq(cleared.filters.town, null);
	eq(cleared.total, 3);
	const contradictory = buildExploreView(cat, { query: "?town=cozumel&neighbourhood=Aldea%20Zama" });
	eq(contradictory.total, 0, "valid but contradictory filters yield an honest empty result, not a guess");

	// Invalid view query is dropped while the page still renders/dedupes.
	const invalidView = buildExploreView(cat, {
		query: "?town=Atlantis&neighbourhood=aldea%20zama&type=condo&state=x&beds=0&sort=x&page=0",
	});
	eq(invalidView.dropped, ["town", "neighbourhood", "type", "state", "beds", "sort", "page"]);
	eq(invalidView.total, 3);
	eq(invalidView.filters, emptyExploreFilters());

	// Canonical links: fixed key order, defaults omitted, page resets on filter patch.
	const baseFilters = {
		...emptyExploreFilters(),
		town: "tulum",
		neighbourhood: "Aldea Zama",
		type: "Condo",
		state: "fresh",
		beds: 2,
		sort: "low",
		page: 2,
	};
	eq(
		exploreHref({ basePath: "/explore", filters: baseFilters, units: "mxn", extra: { focus: "unfolded" } }),
		"/explore?town=tulum&neighbourhood=Aldea+Zama&type=Condo&state=fresh&beds=2&sort=low&page=2&units=mxn&focus=unfolded",
	);
	eq(
		exploreHref({ basePath: "/es/explore", filters: baseFilters, patch: { state: null } }),
		"/es/explore?town=tulum&neighbourhood=Aldea+Zama&type=Condo&beds=2&sort=low",
		"filter patch resets page, drops cleared value",
	);
	eq(
		exploreHref({ basePath: "/explore", filters: baseFilters, patch: { page: 3 } }),
		"/explore?town=tulum&neighbourhood=Aldea+Zama&type=Condo&state=fresh&beds=2&sort=low&page=3",
	);
	eq(exploreHref({ basePath: "/explore", filters: emptyExploreFilters() }), "/explore");
	eq(
		exploreHref({ basePath: "/explore", filters: emptyExploreFilters(), extra: { focus: "unfolded", town: "ignored" } }),
		"/explore?focus=unfolded",
		"extras cannot override known filter keys",
	);

	// Bilingual fallback: untranslated prose is omitted on ES, facts stay; labels stay Spanish.
	const fallback = listing({
		slug: "fallback",
		title: "Fallback",
		summary: "English-only prose",
		translated: false,
		types: ["Condo"],
	});
	const fallbackEs = buildAtlasExploreView(sourceOf([fallback]), { locale: "es", units: "mxn", fx });
	eq(find(fallbackEs, "fallback").summary, null, "no untranslated prose shown under ES");
	eq(find(fallbackEs, "fallback").price.display, "MXN 2,000,000", "facts stay present in fallback locale (USD converted to MXN)");
	eq(find(fallbackEs, "fallback").typeLabels[0], "Condominio");
	eq(find(fallbackEs, "fallback").href, "/es/listings/fallback");
	eq(find(build([fallback]), "fallback").summary, "English-only prose");
	const translatedEs = buildAtlasExploreView(
		sourceOf([listing({ slug: "translated", summary: "Prosa en español", translated: true })]),
		{ locale: "es", units: "mxn", fx },
	);
	eq(find(translatedEs, "translated").summary, "Prosa en español");
}

// ---------------------------------------------------------------------------------------
// 7. Actual local reconstructed projection over the read-only local HTTP API
//    127.0.0.1:4390 (not a live source, no writes, no browser).
// ---------------------------------------------------------------------------------------
{
	const base = (process.env.ATLAS_MIRROR_URL ?? "http://127.0.0.1:4390").replace(/\/$/, "");
	const all = async (collection, locale) => {
		const rows = [];
		for (let page = 1; page <= 8; page += 1) {
			const response = await fetch(`${base}/_emdash/api/content/${collection}?locale=${locale}&limit=100&page=${page}`);
			ok(response.status === 200, `local projection ${collection}/${locale} page ${page} HTTP 200`);
			const payload = await response.json();
			const items = payload?.data?.items ?? [];
			rows.push(...items);
			if (items.length < 100) break;
		}
		return rows;
	};
	const merge = (english, localized, keyOf, build) => {
		const en = new Map(english.map((row) => [keyOf(row), row]));
		const own = new Map(localized.map((row) => [keyOf(row), row]));
		const keys = new Set([...en.keys(), ...own.keys()]);
		return [...keys].map((key) => {
			const translated = own.get(key);
			const source = en.get(key) ?? translated;
			return build(own.get(key) ?? source, Boolean(translated));
		});
	};
	const loadBundle = async (locale) => {
		const [enListings, esListings, enPlaces, esPlaces, fxRows] = await Promise.all([
			all("listings", "en"),
			locale === "es" ? all("listings", "es") : Promise.resolve([]),
			all("places", "en"),
			locale === "es" ? all("places", "es") : Promise.resolve([]),
			all("fx", "en"),
		]);
		const listings = merge(enListings, esListings, (row) => String(row.data.source_id ?? row.slug), (row, translated) =>
			normalizeListing(row.data, row.slug, translated),
		);
		const places = merge(enPlaces, esPlaces, (row) => String(row.data.town_slug ?? row.slug), (row, translated) =>
			normalizePlace(row.data, row.slug, translated),
		);
		// The restored local projection stores the frozen FX row in the `fx` collection;
		// feed it to the model as the `fx` dataset the server-side read model expects.
		const datasets = new Map(
			fxRows.map((row) => [row.slug, { slug: row.slug, title: row.data.title ?? row.slug, asOf: row.data.as_of ?? null, data: row.data.data ?? {} }]),
		);
		return { listings, places, datasets };
	};

	const enBundle = await loadBundle("en");
	const esBundle = await loadBundle("es");
	const staleNow = Date.parse("2026-12-18T16:00:00Z");
	const freshNow = Date.parse("2026-12-15T00:00:00Z");
	const enCatalogue = createExploreCatalogue(enBundle, { locale: "en", now: staleNow });
	eq(enCatalogue.rows.length, 286, "actual projection: 286 deduped EN listings");
	eq(enCatalogue.values.towns.length, 14);
	eq(enCatalogue.options.towns[0].slug, "tulum");
	eq(enCatalogue.options.towns[0].count, 145);
	eq(enCatalogue.options.towns[0].mapped, 131);
	eq(enCatalogue.rows.filter((row) => !row.location.hasPin).length, 31);
	eq(enCatalogue.rows.filter((row) => row.area.kind === "unknown").length, 86);
	eq(enCatalogue.rows.filter((row) => row.location.precision !== "unknown").length, 0, "catalogue has no authoritative precision field");
	eq(enCatalogue.rows.filter((row) => row.price.state === "expired").length, 106);
	eq(enCatalogue.rows.filter((row) => row.price.state === "unknown").length, 18);
	eq(enCatalogue.rows.filter((row) => row.price.state === "fresh").length, 94);
	eq(enCatalogue.rows.filter((row) => row.price.state === "stale").length, 68);
	eq(enCatalogue.rows.filter((row) => row.price.state === "expired" && row.price.display !== null).length, 0);
	eq(enCatalogue.rows.filter((row) => row.price.display === "USD 0" || row.price.display === "MXN 0" || row.price.amount === 0).length, 0);

	const tulumRows = enCatalogue.rows.filter((row) => row.townSlug === "tulum");
	eq(tulumRows.length, 145);
	eq(tulumRows.filter((row) => !row.location.hasPin).length, 14, "Tulum: 14 listings without coordinates");
	eq(tulumRows.filter((row) => row.area.kind === "unknown").length, 41, "Tulum: 41 listings without published size");
	ok(tulumRows.every((row) => row.location.noPinNote !== null || row.location.hasPin), "every row has either a real pin or the no-pin note");

	// Frozen 18 Dec 2026 projection FX is 6 Dec? No: 14 Dec 11:15 UTC, older than 48 h on 18 Dec.
	eq(enCatalogue.fx.fresh, false);
	eq(enCatalogue.fx.conversionActive, false);
	eq(enCatalogue.fx.declaredAsOf, "2026-12-14T11:15:06.990192+00:00");
	eq(enCatalogue.fx.activeAsOf, null);
	eq(enCatalogue.fx.mxnPerUsd, null);
	eq(enCatalogue.fx.rates.MXN, 19.8474);
	ok(enCatalogue.fx.line.includes("No current exchange rate"));

	// Stale FX: only fresh/stale USD asks are comparable; MXN is explained as no_fx.
	const staleView = buildExploreView(enCatalogue, { filters: { town: "tulum" } });
	eq(staleView.scope, { scope: "city", townSlug: "tulum" });
	eq(staleView.total, 145);
	eq(staleView.benchmarks.city.total, 145);
	eq(staleView.benchmarks.city.priced, 14);
	eq(staleView.benchmarks.city.medianUsd, 337123.5);
	eq(staleView.benchmarks.city.medianDisplay, "USD 337,124");
	eq(staleView.benchmarks.city.missingCounts.expired, 75);
	eq(staleView.benchmarks.city.missingCounts.no_price, 9);
	eq(staleView.benchmarks.city.missingCounts.no_fx, 47);
	eq(staleView.benchmarks.city.missingCounts.expired + staleView.benchmarks.city.missingCounts.no_price + staleView.benchmarks.city.missingCounts.no_fx, 131);
	eq(staleView.benchmarks.city.exclusions, "Excludes 9 No price published · 75 Price withdrawn · 47 No current exchange rate");
	eq(staleView.benchmarks.city.sample, "14 of 145 listings priced");
	eq(staleView.benchmarks.city.asOf, "2026-12-11T19:44:29.444000Z");
	eq(staleView.benchmarks.region.total, 145, "region scope follows the active filter subset too");
	eq(staleView.benchmarks.region.priced, 14);
	const staleAll = buildExploreView(enCatalogue, {});
	eq(staleAll.benchmarks.region.total, 286);
	eq(staleAll.benchmarks.region.priced, 35);
	eq(staleAll.benchmarks.region.missingCounts.expired, 106);
	eq(staleAll.benchmarks.region.missingCounts.no_price, 18);
	eq(staleAll.benchmarks.region.missingCounts.no_fx, 127);
	eq(staleAll.benchmarks.region.missing.reduce((sum, entry) => sum + entry.count, 0), 286 - 35);

	// Fresh simulated 15 Dec within 48 h of the frozen 14 Dec snapshot: conversions work.
	const freshView = buildAtlasExploreView(enBundle, { locale: "en", now: freshNow, filters: { town: "tulum" } });
	eq(freshView.fx.fresh, true);
	eq(freshView.fx.mxnPerUsd, 19.8474);
	eq(freshView.fx.activeAsOf, "2026-12-14T11:15:06.990192+00:00");
	ok(freshView.fx.line.includes("1 USD = 19.8474 MXN"));
	eq(freshView.benchmarks.city.total, 145);
	eq(freshView.benchmarks.city.priced, 61);
	eq(freshView.benchmarks.city.medianUsd, 171000);
	eq(freshView.benchmarks.city.medianDisplay, "USD 171,000");
	eq(freshView.benchmarks.city.missingCounts.no_fx, 0);
	eq(freshView.benchmarks.city.missingCounts.expired, 75);
	eq(freshView.benchmarks.city.missingCounts.no_price, 9);
	eq(freshView.benchmarks.region.priced, 61);
	eq(buildAtlasExploreView(enBundle, { locale: "en", now: freshNow }).benchmarks.region.priced, 162);
	const freshTulum = freshView.population;
	const muwanFresh = freshTulum.find((row) => row.slug === "muwan");
	eq(muwanFresh.price.state, "stale");
	eq(muwanFresh.price.askUsd, 2887500 / 19.8474);
	eq(muwanFresh.price.from, false);
	eq(muwanFresh.price.display, "USD 145,485", "MXN 2,887,500 converted to USD with fresh FX");
	eq(muwanFresh.location.precision, "unknown");
	eq(muwanFresh.location.noVerifiedRooftop, true);
	ok(muwanFresh.location.pin !== null);

	// Fresh FX exact selection: Muwan vs its Aldea Zama median, not city median.
	const selected = buildAtlasExploreView(enBundle, {
		locale: "en",
		now: freshNow,
		filters: { town: "tulum" },
		selectedSlug: "muwan",
		scope: { scope: "neighbourhood", townSlug: "tulum", hoodKey: "aldea zama" },
	});
	eq(selected.selection.status, "selected");
	eq(selected.benchmarks.neighbourhood.key, "hood:tulum:aldea zama");
	eq(selected.benchmarks.neighbourhood.total, 22, "canonical Aldea Zama hood scope has 22 rows");
	eq(selected.benchmarks.neighbourhood.priced, 9);
	eq(selected.benchmarks.neighbourhood.exclusions, "Excludes 13 Price withdrawn");
	eq(selected.benchmarks.neighbourhood.sample, "9 of 22 listings priced");
	eq(selected.benchmarks.neighbourhood.medianUsd, 238066.4469905378);
	eq(selected.benchmarks.neighbourhood.medianDisplay, "USD 238,066");
	eq(selected.selection.delta.pct, -38.9);
	eq(selected.selection.delta.formatted, "-38.9%");
	eq(selected.selection.delta.direction, "below");
	eq(selected.selection.delta.text, "-38.9% below neighbourhood median");
	eq(selected.selection.delta.medianScope, "neighbourhood");

	// Actual rows: ranges, expired, no price, source currency under stale FX, ES labels.
	const rangeRow = enCatalogue.rows.find((row) => row.slug === "abund");
	eq(rangeRow.price.state, "fresh");
	eq(rangeRow.price.from, true);
	eq(rangeRow.price.display, "MXN 7,174,440", "stale FX keeps source currency on the row");
	eq(rangeRow.price.sourceAskDisplay, "MXN 7,174,440–8,437,712");
	eq(rangeRow.price.secondary, null);
	eq(rangeRow.area.display, "473 – 1,336 ft²");
	eq(rangeRow.price.missingReason, "no_fx");

	const singleRow = enCatalogue.rows.find((row) => row.slug === "muwan");
	eq(singleRow.price.state, "stale");
	eq(singleRow.price.from, false);
	eq(singleRow.price.display, "MXN 2,887,500");
	eq(singleRow.price.secondary, "Price list 17 Sept 2026");
	eq(singleRow.price.source, "Source MXN 2,887,500 · source currency");
	eq(singleRow.area.kind, "unknown", "Muwan has no published size; omitted, never zero");
	eq(singleRow.area.display, null);

	const noPriceRow = enCatalogue.rows.find((row) => row.slug === "acacia");
	eq(noPriceRow.price.state, "unknown");
	eq(noPriceRow.price.display, null);
	eq(noPriceRow.price.askUsd, null);
	eq(noPriceRow.price.missingReason, "no_price");
	eq(noPriceRow.area.display, "753 – 1,399 ft²");

	const expiredRow = enCatalogue.rows.find((row) => row.slug === "afrodita");
	eq(expiredRow.price.state, "expired");
	eq(expiredRow.price.display, null);
	eq(expiredRow.price.amount, null);
	eq(expiredRow.price.isFrom, false);
	ok(expiredRow.price.secondary.includes("Last seen USD 194,350"));
	ok(expiredRow.price.secondary.includes("30 Aug 2025"));

	const staleUsd = enCatalogue.rows.find((row) => row.slug === "404-tulum");
	eq(staleUsd.price.state, "stale");
	eq(staleUsd.price.display, "USD 429,000");
	eq(staleUsd.price.secondary, "Price list 11 Jun 2026");
	eq(staleUsd.price.from, false);

	const adhonai = enCatalogue.rows.find((row) => row.slug === "adhonai");
	eq(adhonai.area.display, null, "Adhonai has no published size, omitted");
	ok(adhonai.location.pin !== null);
	eq(adhonai.location.precision, "unknown");

	const almenara = enCatalogue.rows.find((row) => row.slug === "almenara");
	eq(almenara.location.pin, null);
	eq(almenara.location.coordinates, null);
	eq(almenara.location.noPinNote, "No coordinates: listed without a pin");
	eq(almenara.location.precision, "unknown");

	// ES bundle: same facts, Spanish labels, no-pin note, From/Desde, source currency.
	const esCatalogue = createExploreCatalogue(esBundle, { locale: "es", units: "mxn", now: staleNow });
	eq(esCatalogue.rows.length, 286);
	eq(esCatalogue.labels.filters.neighbourhood, "Colonia");
	eq(esCatalogue.labels.price.from, "Desde");
	eq(esCatalogue.labels.precision.note, "Precisión de ubicación desconocida · sin techo verificado");
	eq(esCatalogue.labels.precision.noPin, "Sin coordenadas: aparece sin pin");
	const esRange = esCatalogue.rows.find((row) => row.slug === "abund");
	eq(esRange.price.from, true);
	eq(esRange.price.display, "MXN 7,174,440");
	eq(esRange.area.display, "44 – 124.1 m²");
	const esExpired = esCatalogue.rows.find((row) => row.slug === "afrodita");
	eq(esExpired.price.display, null);
	eq(esExpired.price.secondary, "Visto por última vez USD 194,350 · 30 ago 2025");
	eq(esCatalogue.rows.find((row) => row.slug === "almenara").location.noPinNote, "Sin coordenadas: aparece sin pin");
	const esUsdStale = esCatalogue.rows.find((row) => row.slug === "404-tulum");
	eq(esUsdStale.price.display, "USD 429,000", "ES must not relabel an unconvertible USD source amount as MXN");
	eq(esUsdStale.price.secondary, "Precio de lista 11 jun 2026");
	eq(esUsdStale.price.source, "Fuente USD 429,000 · moneda de origen");

	// Actual filters and exact counts, recomputed from the current projection.
	eq(buildExploreView(enCatalogue, { filters: { town: "tulum" } }).total, 145);
	eq(buildExploreView(enCatalogue, { filters: { town: "tulum", type: "Condo" } }).total, 126);
	eq(buildExploreView(enCatalogue, { filters: { town: "tulum", neighbourhood: "Aldea Zama" } }).total, 20);
	eq(buildExploreView(enCatalogue, { filters: { town: "tulum", neighbourhood: "Aldea Zama" } }).scope.hoodKey, "aldea zama");
	eq(buildExploreView(enCatalogue, { filters: { town: "tulum", state: "expired" } }).total, 75);
	eq(buildExploreView(enCatalogue, { filters: { town: "tulum", beds: 3 } }).total, 47);
	const invalidActual = buildExploreView(enCatalogue, {
		query: "?town=tulum&neighbourhood=aldea%20zama&type=condo&state=bad&beds=0&sort=cheap&page=0",
	});
	eq(invalidActual.dropped, ["neighbourhood", "type", "state", "beds", "sort", "page"]);
	eq(invalidActual.filters.town, "tulum");
	eq(invalidActual.total, 145, "town survives while invalid values are dropped");
	const filteredOutActual = buildExploreView(enCatalogue, {
		filters: { town: "tulum", type: "Casas" },
		selectedSlug: "muwan",
	});
	eq(filteredOutActual.selection.status, "filtered_out");
	eq(filteredOutActual.selection.row, null);
	eq(filteredOutActual.selection.delta, null);

	// Every actual scope satisfies the coverage invariant.
	const scopes = [
		buildExploreView(enCatalogue, {}).benchmarks.region,
		buildExploreView(enCatalogue, { filters: { town: "tulum" } }).benchmarks.city,
		buildExploreView(enCatalogue, { filters: { town: "tulum", neighbourhood: "Aldea Zama" } }).benchmarks.neighbourhood,
		buildExploreView(enCatalogue, { scope: { scope: "listing", slug: "muwan" } }).coverage,
	];
	for (const coverage of scopes) {
		ok(coverage !== null);
		ok(coverage.priced >= 0 && coverage.priced <= coverage.total);
		eq(Object.values(coverage.missingCounts).reduce((sum, count) => sum + count, 0), coverage.total - coverage.priced);
	}

	console.log(
		`actual local projection (127.0.0.1:4390): rows=${enCatalogue.rows.length}, Tulum=${tulumRows.length} (priced stale FX=${staleView.benchmarks.city.priced}, priced fresh FX=${freshView.benchmarks.city.priced}), no-coords=${enCatalogue.rows.filter((row) => !row.location.hasPin).length}, no-size=${enCatalogue.rows.filter((row) => row.area.kind === "unknown").length}, FX stale=${!enCatalogue.fx.fresh}`,
	);
}

console.log(`test-atlas-explore-model: ${assertions} assertions passed`);
