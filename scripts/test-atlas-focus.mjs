/**
 * The Unfolded dashboard's pure comparison model (§10 of
 * docs/ATLAS_WORLD_AND_DASHBOARD_PLAN.md). No browser, no network, no DOM.
 *
 *   node scripts/test-atlas-focus.mjs
 */
import assert from "node:assert/strict";

const metrics = await import("../front/src/designs/atlas/lib/focus-metrics.ts");
const { copy } = await import("../front/src/designs/atlas/lib/copy.ts");
const {
	MISSING_REASONS,
	acceptsFocusResponse,
	benchmarkSampleLabel,
	benchmarkStatus,
	benchmarkStatusLabel,
	buildFocusSnapshot,
	canonicalFocusId,
	cityScopeKey,
	classifyFocusListing,
	dedupeFocusListings,
	focusBenchmark,
	focusDelta,
	focusDeltaText,
	focusDomain,
	focusFrame,
	focusPopulationKey,
	focusSubject,
	formatFocusMoney,
	mapFocusX,
	missingReasonLabel,
	neighbourhoodScopeKey,
	precisionLabel,
	readableUpperBound,
	regionScopeKey,
	scopeKey,
} = metrics;

let nextId = 0;
const home = (over = {}) => {
	nextId += 1;
	return {
		slug: `home-${nextId}`,
		sourceId: `src-${nextId}`,
		town: "Tulum",
		townSlug: "tulum",
		neighbourhood: "Aldea Zama",
		lat: 20.1937468,
		lng: -87.4601411,
		priceFrom: 100,
		priceTo: 100,
		currency: "USD",
		priceSheetDate: "2026-12-01T00:00:00.000Z",
		freshness: "fresh",
		cover: { id: `photo-${nextId}` },
		gallery: [],
		translated: false,
		...over,
	};
};
const usdListings = (values, over = {}) =>
	values.map((value, index) =>
		home({
			townSlug: over.townSlug ?? "tulum",
			town: over.town ?? "Tulum",
			neighbourhood: over.neighbourhood ?? "Aldea Zama",
			priceFrom: value,
			priceTo: value,
			currency: "USD",
			freshness: value === null ? "unknown" : "fresh",
			priceSheetDate: over.priceSheetDate ?? `2026-12-0${Math.min(9, index + 1)}T00:00:00.000Z`,
			...over,
		}),
	);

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
const noFx = null;

const missingSum = (benchmark) => Object.values(benchmark.missing).reduce((sum, count) => sum + count, 0);
const assertInvariant = (benchmark) => {
	assert.ok(benchmark.priced >= 0 && benchmark.total >= 0);
	assert.ok(benchmark.priced <= benchmark.total, "priced cannot exceed total");
	assert.equal(missingSum(benchmark), benchmark.total - benchmark.priced, "missing reasons must explain every non-priced row");
};

// ---------------------------------------------------------------------------------------
// Required §10 fixture: [100, 200, 300, 400, null] → 4/5, median 250; ask 200 → -20.0%
// ---------------------------------------------------------------------------------------
{
	const rows = usdListings([100, 200, 300, 400, null]);
	const hood = focusBenchmark({ scope: "neighbourhood", townSlug: "tulum", hoodKey: "aldea zama" }, rows, { locale: "en", fx });
	assert.equal(hood.total, 5);
	assert.equal(hood.priced, 4);
	assert.equal(hood.medianUsd, 250);
	assert.equal(hood.missing.no_price, 1);
	assert.equal(hood.missing.expired, 0);
	assertInvariant(hood);
	assert.equal(hood.key, "hood:tulum:aldea zama");
	assert.equal(hood.scope, "neighbourhood");

	const delta = focusDelta(200, hood.medianUsd);
	assert.equal(delta.pct, -20);
	assert.equal(delta.formatted, "-20.0%");
	assert.equal(delta.direction, "below");
	assert.equal(focusDeltaText(delta, "en"), "-20.0% below neighbourhood median");
	assert.equal(focusDeltaText(delta, "es"), "-20.0% por debajo de la mediana de la colonia");
}

// ---------------------------------------------------------------------------------------
// Sibling group [1000]: combined median is 300 over the whole population, never avg(medians)=625
// ---------------------------------------------------------------------------------------
{
	const a = usdListings([100, 200, 300, 400, null], { neighbourhood: "Aldea Zama" });
	const b = usdListings([1000], { neighbourhood: "La Veleta" });
	const rows = [...a, ...b];
	const snap = buildFocusSnapshot(rows, {
		locale: "en",
		fx,
		scopes: [
			{ scope: "region" },
			{ scope: "city", townSlug: "tulum" },
			{ scope: "neighbourhood", townSlug: "tulum", hoodKey: "aldea zama" },
			{ scope: "neighbourhood", townSlug: "tulum", hoodKey: "la veleta" },
		],
	});
	assert.deepEqual(
		snap.benchmarks.map((benchmark) => [benchmark.key, benchmark.total, benchmark.priced, benchmark.medianUsd]),
		[
			["region", 6, 5, 300],
			["city:tulum", 6, 5, 300],
			["hood:tulum:aldea zama", 5, 4, 250],
			["hood:tulum:la veleta", 1, 1, 1000],
		],
	);
	const medians = [250, 1000];
	assert.equal((medians[0] + medians[1]) / 2, 625, "the median-of-medians trap is 625");
	assert.equal(snap.benchmarks[0].medianUsd, 300, "the complete population median is 300");
	assert.equal(snap.benchmarks[0].priced, 5);
	for (const benchmark of snap.benchmarks) assertInvariant(benchmark);
}

// ---------------------------------------------------------------------------------------
// Even-count medians, single observation, 0/N and 0/0
// ---------------------------------------------------------------------------------------
{
	const even = focusBenchmark({ scope: "region" }, usdListings([100, 200, 300, 400]), { locale: "en", fx });
	assert.equal(even.medianUsd, 250);
	const pair = focusBenchmark({ scope: "region" }, usdListings([100, 300]), { locale: "en", fx });
	assert.equal(pair.medianUsd, 200);

	const single = focusBenchmark({ scope: "region" }, usdListings([123]), { locale: "en", fx });
	assert.equal(single.priced, 1);
	assert.equal(single.medianUsd, 123);
	assert.equal(benchmarkStatus(single), "single");
	assert.equal(benchmarkStatusLabel(single, "en"), "One published price — not a market comparison");
	assert.equal(benchmarkStatusLabel(single, "es"), "Un solo precio publicado — no es una comparación de mercado");
	assert.equal(benchmarkSampleLabel(single, "en"), "1 of 1 listings priced");
	assert.equal(benchmarkSampleLabel(single, "es"), "1 de 1 listados con precio");

	const zeroPricedRows = [
		home({ priceFrom: null, priceTo: null, currency: null, freshness: "unknown", priceSheetDate: null }),
		home({ priceFrom: 500, priceTo: 500, freshness: "expired" }),
		home({ priceFrom: 900, priceTo: 900, currency: "MXN", freshness: "fresh" }),
	];
	const zeroPriced = focusBenchmark({ scope: "region" }, zeroPricedRows, { locale: "en", fx: noFx });
	assert.equal(zeroPriced.total, 3);
	assert.equal(zeroPriced.priced, 0);
	assert.equal(zeroPriced.medianUsd, null);
	assert.equal(zeroPriced.missing.no_price, 1);
	assert.equal(zeroPriced.missing.expired, 1);
	assert.equal(zeroPriced.missing.no_fx, 1);
	assert.equal(missingSum(zeroPriced), 3);
	assertInvariant(zeroPriced);
	assert.equal(benchmarkStatus(zeroPriced), "unpriced");
	assert.equal(benchmarkStatusLabel(zeroPriced, "en"), "No published price");
	assert.equal(benchmarkStatusLabel(zeroPriced, "es"), "Sin precio publicado");

	const empty = focusBenchmark({ scope: "region" }, [], { locale: "en", fx });
	assert.equal(empty.total, 0);
	assert.equal(empty.priced, 0);
	assert.equal(empty.medianUsd, null);
	assert.equal(missingSum(empty), 0);
	assert.equal(benchmarkStatus(empty), "empty");
	assert.equal(benchmarkStatusLabel(empty, "en"), "No published listings");
	assert.equal(benchmarkStatusLabel(empty, "es"), "Sin listados publicados");
	const emptySnap = buildFocusSnapshot([], { locale: "en", fx });
	assert.equal(emptySnap.domainUsd, null);
	assert.equal(emptySnap.benchmarks[0].total, 0);
}

// ---------------------------------------------------------------------------------------
// No FX: USD still counts, MXN is explained as missing, no parity assumption or mixed axis
// ---------------------------------------------------------------------------------------
{
	const rows = [
		home({ priceFrom: 100, priceTo: 100, currency: "USD", freshness: "fresh" }),
		home({ priceFrom: 2000, priceTo: 2000, currency: "MXN", freshness: "fresh" }),
	];
	const missingFx = focusBenchmark({ scope: "region" }, rows, { locale: "en", fx: noFx });
	assert.equal(missingFx.priced, 1, "USD needs no rate and stays eligible; MXN does not assume parity");
	assert.equal(missingFx.medianUsd, 100);
	assert.equal(missingFx.missing.no_fx, 1);
	assertInvariant(missingFx);

	const stale = focusBenchmark({ scope: "region" }, rows, { locale: "en", fx: staleFx });
	assert.equal(stale.priced, 1, "a stale rate is not a conversion");
	assert.equal(stale.missing.no_fx, 1);

	const snapNoFx = buildFocusSnapshot(rows, { locale: "es", fx: noFx, units: "mxn", scopes: [{ scope: "region" }] });
	assert.equal(snapNoFx.fxAsOf, null);
	assert.equal(snapNoFx.currency, "USD", "a failed conversion cannot put MXN on the axis");
	assert.equal(formatFocusMoney(100, { units: "mxn", fx: noFx, locale: "es" }), "USD 100");
	assert.equal(formatFocusMoney(100, { units: "usd", fx: noFx, locale: "en" }), "USD 100");

	const snapFx = buildFocusSnapshot(rows, { locale: "es", fx, units: "mxn", scopes: [{ scope: "region" }] });
	assert.equal(snapFx.fxAsOf, fx.asOf);
	assert.equal(snapFx.currency, "MXN");
	assert.equal(snapFx.benchmarks[0].priced, 2);
	assert.equal(snapFx.benchmarks[0].medianUsd, 100, "2000 MXN at 20 MXN/USD equals 100 USD");
	assert.ok(formatFocusMoney(100, { units: "mxn", fx, locale: "es" }).includes("2,000"));
}

// ---------------------------------------------------------------------------------------
// Conversion failure and invalid/unknown rows get explicit reasons
// ---------------------------------------------------------------------------------------
{
	const rows = [
		home({ priceFrom: 0, currency: "USD" }),
		home({ priceFrom: -5, currency: "USD" }),
		home({ priceFrom: Number.NaN, currency: "USD" }),
		home({ priceFrom: 100, currency: null }),
		home({ priceFrom: 100, currency: "GBP", freshness: "fresh" }),
		home({ priceFrom: 100, currency: "USD", freshness: "unknown" }),
		home({ priceFrom: 100, currency: "MXN", freshness: "stale" }),
	];
	const bench = focusBenchmark({ scope: "region" }, rows, { locale: "en", fx });
	assert.equal(bench.total, 7);
	assert.equal(bench.priced, 1);
	assert.equal(bench.missing.invalid_price, 3);
	assert.equal(bench.missing.no_currency, 1);
	assert.equal(bench.missing.unconvertible_currency, 1);
	assert.equal(bench.missing.unknown_freshness, 1);
	assertInvariant(bench);
	for (const reason of MISSING_REASONS) {
		assert.ok(typeof missingReasonLabel(reason, "en") === "string");
		assert.ok(typeof missingReasonLabel(reason, "es") === "string");
	}
	assert.equal(missingReasonLabel("no_fx", "en"), "No current exchange rate");
	assert.equal(missingReasonLabel("no_fx", "es"), "Sin tipo de cambio vigente");
}

// ---------------------------------------------------------------------------------------
// Duplicate translations: collapse by canonical source identity, independent of order
// ---------------------------------------------------------------------------------------
{
	const en = home({ slug: "same-home", sourceId: "same-source", translated: false, priceFrom: 200, priceTo: 200 });
	const es = { ...en, slug: "casa-misma", translated: true, title: "Casa misma" };
	const once = dedupeFocusListings([en, es]);
	assert.equal(once.length, 1);
	assert.equal(canonicalFocusId(es), "same-source");
	const benchForward = focusBenchmark({ scope: "region" }, [en, es], { locale: "en", fx });
	const benchReverse = focusBenchmark({ scope: "region" }, [es, en], { locale: "en", fx });
	assert.equal(benchForward.total, 1, "a translation is not a second listing");
	assert.equal(benchForward.priced, 1);
	assert.equal(benchForward.medianUsd, 200);
	assert.deepEqual(benchForward, benchReverse);
	assert.equal(focusPopulationKey([en, es], { locale: "en", fx }), focusPopulationKey([es, en], { locale: "en", fx }));
}

// ---------------------------------------------------------------------------------------
// Shared neighbourhood names across towns stay separate (town in the key)
// ---------------------------------------------------------------------------------------
{
	const tulumHood = usdListings([100], { townSlug: "tulum", town: "Tulum", neighbourhood: "Aldea Zama" });
	const cozumelHood = usdListings([1000], { townSlug: "cozumel", town: "Cozumel", neighbourhood: "Aldea Zama" });
	const rows = [...tulumHood, ...cozumelHood];
	assert.equal(scopeKey({ scope: "neighbourhood", townSlug: "tulum", hoodKey: "aldea zama" }), "hood:tulum:aldea zama");
	assert.equal(scopeKey({ scope: "neighbourhood", townSlug: "cozumel", hoodKey: "aldea zama" }), "hood:cozumel:aldea zama");
	assert.notEqual(
		neighbourhoodScopeKey("tulum", "aldea zama"),
		neighbourhoodScopeKey("cozumel", "aldea zama"),
	);
	const tulum = focusBenchmark({ scope: "neighbourhood", townSlug: "tulum", hoodKey: "aldea zama" }, rows, { locale: "en", fx });
	const cozumel = focusBenchmark({ scope: "neighbourhood", townSlug: "cozumel", hoodKey: "aldea zama" }, rows, { locale: "en", fx });
	assert.equal(tulum.total, 1);
	assert.equal(tulum.medianUsd, 100);
	assert.equal(cozumel.total, 1);
	assert.equal(cozumel.medianUsd, 1000);
	const region = focusBenchmark({ scope: "region" }, rows, { locale: "en", fx });
	assert.equal(region.total, 2);
	assert.equal(region.medianUsd, 550, "the region combines both towns");
	const subject = focusSubject(cozumelHood[0], { fx });
	assert.equal(subject.areaKey, "hood:cozumel:aldea zama");
}

// ---------------------------------------------------------------------------------------
// Missing geography: unassigned rows count at higher levels only
// ---------------------------------------------------------------------------------------
{
	const rows = [
		home({ townSlug: "tulum", town: "Tulum", neighbourhood: "Aldea Zama", priceFrom: 100 }),
		home({ townSlug: "tulum", town: "Tulum", neighbourhood: null, priceFrom: 200 }),
		home({ townSlug: "tulum", town: "Tulum", neighbourhood: "Tulum", priceFrom: 300 }),
		home({ townSlug: "", town: "", neighbourhood: "Aldea Zama", priceFrom: 400 }),
		home({ townSlug: "unknown-place", town: "Unknown", neighbourhood: null, priceFrom: 500 }),
	];
	const region = focusBenchmark({ scope: "region" }, rows, { locale: "en", fx });
	const city = focusBenchmark({ scope: "city", townSlug: "tulum" }, rows, { locale: "en", fx });
	const hood = focusBenchmark({ scope: "neighbourhood", townSlug: "tulum", hoodKey: "aldea zama" }, rows, { locale: "en", fx });
	assert.equal(region.total, 5, "the whole published population, including unassigned rows");
	assert.equal(city.total, 3, "town-only and town+raw-town labels are unassigned neighbourhoods");
	assert.equal(hood.total, 1);
	assert.equal(region.medianUsd, 300);
	assert.equal(city.medianUsd, 200);
	assert.equal(hood.medianUsd, 100);
	assertInvariant(region);
	assertInvariant(city);
	assertInvariant(hood);
	const noTownSubject = focusSubject(rows[3], { fx });
	assert.equal(noTownSubject.areaKey, null, "missing town cannot form a town-scoped area key");
}

// ---------------------------------------------------------------------------------------
// Unknown location precision: never inferred from coordinate presence or decimal places
// ---------------------------------------------------------------------------------------
{
	const located = home({ lat: 20.1234567, lng: -87.7654321, neighbourhood: "Aldea Zama" });
	const missingCoords = home({ lat: null, lng: null, neighbourhood: "Aldea Zama", cover: null, gallery: [] });
	assert.equal(focusSubject(located, { fx }).precision, "unknown");
	assert.equal(focusSubject(located, { fx, precision: "exact" }).precision, "exact", "only an explicit authoritative input can set exact");
	const unlocated = focusSubject(missingCoords, { fx });
	assert.equal(unlocated.precision, "unknown");
	assert.equal(unlocated.areaKey, "hood:tulum:aldea zama");
	assert.equal(unlocated.photoKey, null, "a missing photo is null, never the previous home's photo");
	assert.equal(precisionLabel("unknown", "en"), "Location precision unknown");
	assert.equal(precisionLabel("unknown", "es"), "Precisión de ubicación desconocida");
	assert.equal(precisionLabel("area", "es"), "Área aproximada");
}

// ---------------------------------------------------------------------------------------
// Home subject: isFrom, conversion, expired ask unavailable, photo key, stale revisions
// ---------------------------------------------------------------------------------------
{
	const range = home({ priceFrom: 100, priceTo: 200, currency: "USD", cover: { id: "photo-cover" }, gallery: [{ id: "photo-gallery" }] });
	const subject = focusSubject(range, { fx });
	assert.equal(subject.slug, range.slug);
	assert.equal(subject.askUsd, 100);
	assert.equal(subject.isFrom, true);
	assert.equal(subject.photoKey, "photo-cover");
	assert.equal(subject.areaKey, "hood:tulum:aldea zama");

	const equal = focusSubject(home({ priceFrom: 100, priceTo: 100 }), { fx });
	assert.equal(equal.isFrom, false);

	const expired = focusSubject(home({ priceFrom: 100, priceTo: 100, freshness: "expired" }), { fx });
	assert.equal(expired.askUsd, null, "a withdrawn price is unavailable, never zero");
	const detail = classifyFocusListing(home({ priceFrom: 100, freshness: "expired" }), fx);
	assert.equal(detail.eligible, false);
	assert.equal(detail.reason, "expired");

	const converted = focusSubject(home({ priceFrom: 2000, priceTo: 2000, currency: "MXN" }), { fx });
	assert.equal(converted.askUsd, 100);

	const snap = buildFocusSnapshot(usdListings([100, 200, 300]), {
		locale: "en",
		fx,
		scopes: [{ scope: "region" }],
	});
	const frame = focusFrame({ revision: 7, depth: "home", snapshot: snap, subject, reading: true });
	assert.deepEqual(Object.keys(frame).sort(), ["depth", "reading", "revision", "snapshot", "subject"]);
	assert.equal(frame.revision, 7);
	assert.equal(frame.depth, "home");
	assert.equal(frame.reading, true);
	assert.equal(frame.snapshot.version, 1);
	assert.equal(frame.snapshot.metric, "published-starting-ask");
	const keyBefore = snap.populationKey;
	const frame2 = focusFrame({ revision: 8, depth: "city", snapshot: snap, subject: null });
	assert.equal(frame2.revision, 8);
	assert.equal(frame2.snapshot.populationKey, keyBefore, "navigation revision does not change population identity");

	const response = { revision: 7, snapshot: snap };
	assert.equal(acceptsFocusResponse(response, { revision: 7, filterKey: snap.filterKey, populationKey: snap.populationKey }), true);
	assert.equal(acceptsFocusResponse(response, { revision: 8 }), false, "an older revision is stale");
	assert.equal(acceptsFocusResponse(response, { revision: 7, filterKey: "other-filter" }), false, "a stale filter snapshot is rejected");
	assert.equal(acceptsFocusResponse(response, { revision: 7, populationKey: "focus-v1-old-0" }), false, "a stale population is rejected");

	const filteredSnap = buildFocusSnapshot(usdListings([100, 200, 300, 400]), {
		locale: "en",
		fx,
		scopes: [{ scope: "region" }],
		filter: (listing) => listing.priceFrom !== 400,
		filterKey: "exclude-400",
	});
	assert.equal(filteredSnap.filterKey, "exclude-400");
	assert.equal(filteredSnap.benchmarks[0].total, 3);
	assert.equal(filteredSnap.benchmarks[0].medianUsd, 200);
	assert.notEqual(filteredSnap.populationKey, snap.populationKey);
}

// ---------------------------------------------------------------------------------------
// Filtered-out selected home: subject remains readable; benchmark population excludes it
// ---------------------------------------------------------------------------------------
{
	const rows = usdListings([100, 200, 300]);
	const selected = rows[2];
	const filtered = buildFocusSnapshot(rows, {
		locale: "en",
		fx,
		scopes: [{ scope: "region" }],
		filter: (listing) => listing.slug !== selected.slug,
		filterKey: `without:${selected.slug}`,
	});
	assert.equal(filtered.benchmarks[0].total, 2);
	assert.equal(filtered.benchmarks[0].priced, 2);
	assert.equal(filtered.benchmarks[0].medianUsd, 150);
	const subject = focusSubject(selected, { fx });
	assert.equal(subject.slug, selected.slug, "the selected home is still described");
	assert.equal(subject.askUsd, 300, "its own ask is not zero just because a filter hid it from the median");
	const delta = focusDelta(subject.askUsd, filtered.benchmarks[0].medianUsd);
	assert.equal(delta.formatted, "+100.0%");
	assert.equal(delta.direction, "above");
	assert.equal(focusDeltaText(delta, "en"), "+100.0% above neighbourhood median");
}

// ---------------------------------------------------------------------------------------
// Extremes, readable zero-based domain, exact equality and coincident positions
// ---------------------------------------------------------------------------------------
{
	assert.equal(readableUpperBound(99), 100);
	assert.equal(readableUpperBound(101), 200);
	assert.equal(readableUpperBound(250), 500);
	assert.equal(readableUpperBound(100), 200, "the tick is strictly above the largest value");
	assert.equal(readableUpperBound(1_000_000), 2_000_000);
	assert.equal(readableUpperBound(0), null);
	assert.equal(readableUpperBound(Number.NaN), null);

	const extreme = usdListings([100, 200, 300, 400, 1_000_000]);
	const bench = focusBenchmark({ scope: "region" }, extreme, { locale: "en", fx });
	assert.equal(bench.medianUsd, 300, "an outlier does not replace the median");
	const snap = buildFocusSnapshot(extreme, {
		locale: "en",
		fx,
		scopes: [{ scope: "region" }],
		domainValues: extreme.map((row) => row.priceFrom),
	});
	assert.deepEqual(snap.domainUsd, [0, 2_000_000]);
	assert.equal(snap.domainUsd[0], 0);
	assert.equal(mapFocusX(1000, snap.domainUsd, 10, 1000), 10.5);
	assert.equal(mapFocusX(1_000_000, snap.domainUsd, 10, 1000), 510);
	assert.equal(mapFocusX(null, snap.domainUsd, 10, 1000), null);
	assert.equal(focusDomain([]), null);
	assert.equal(focusDomain([0, null, Number.NaN, -5]), null);

	// Coincident values map to the same x; the model never invents separation.
	const equalRows = usdListings([250, 250]);
	const equalBench = focusBenchmark({ scope: "region" }, equalRows, { locale: "en", fx });
	assert.equal(equalBench.medianUsd, 250);
	const equalSnap = buildFocusSnapshot(equalRows, { locale: "en", fx, scopes: [{ scope: "region" }] });
	assert.equal(
		mapFocusX(equalBench.medianUsd, equalSnap.domainUsd, 0, 100),
		mapFocusX(250, equalSnap.domainUsd, 0, 100),
	);
}

// ---------------------------------------------------------------------------------------
// Delta: equality, negative zero, no denominator / no ask, never "discount"
// ---------------------------------------------------------------------------------------
{
	const equal = focusDelta(250, 250);
	assert.equal(equal.pct, 0);
	assert.equal(equal.formatted, "0.0%");
	assert.equal(equal.direction, "equal");
	assert.equal(focusDeltaText(equal, "en"), "0.0% at neighbourhood median");
	assert.equal(focusDeltaText(equal, "es"), "0.0% igual a la mediana de la colonia");
	assert.equal(Object.is(equal.pct, -0), false);

	const tinyBelow = focusDelta(99.999, 100);
	assert.equal(tinyBelow.formatted, "0.0%", "no negative zero");
	assert.equal(tinyBelow.direction, "equal");
	assert.equal(negativeZero(tinyBelow.formatted), false);

	assert.deepEqual(focusDelta(null, 250), { pct: null, formatted: null, direction: null });
	assert.deepEqual(focusDelta(100, null), { pct: null, formatted: null, direction: null });
	assert.deepEqual(focusDelta(100, 0), { pct: null, formatted: null, direction: null });
	assert.deepEqual(focusDelta(100, -10), { pct: null, formatted: null, direction: null });
	assert.equal(focusDeltaText(focusDelta(100, null), "en"), null);
	assert.equal(copy("en").focus.delta.below.includes("discount"), false);
	assert.equal(copy("es").focus.delta.below.includes("descuento"), false);
}
function negativeZero(formatted) {
	return formatted === "-0.0%";
}

// ---------------------------------------------------------------------------------------
// Population identity and snapshot changes with FX/filter/data; currency is honest
// ---------------------------------------------------------------------------------------
{
	const rows = usdListings([100, 200, 300]);
	const base = buildFocusSnapshot(rows, { locale: "en", fx, scopes: [{ scope: "region" }] });
	const again = buildFocusSnapshot(structuredClone(rows), { locale: "en", fx, scopes: [{ scope: "region" }] });
	assert.equal(base.populationKey, again.populationKey);
	const fxChanged = buildFocusSnapshot(rows, { locale: "en", fx: { ...fx, asOf: "2026-12-14T12:00:00Z" }, scopes: [{ scope: "region" }] });
	assert.notEqual(base.populationKey, fxChanged.populationKey, "a different FX snapshot invalidates the cache key");
	const dataChanged = buildFocusSnapshot(usdListings([100, 200, 301]), { locale: "en", fx, scopes: [{ scope: "region" }] });
	assert.notEqual(base.populationKey, dataChanged.populationKey, "a different population invalidates the cache key");
	const es = buildFocusSnapshot(rows, { locale: "es", fx, units: "usd", scopes: [{ scope: "region" }] });
	assert.notEqual(base.populationKey, es.populationKey, "localised snapshot output is cached separately");
	assert.equal(base.domainUsd[0], 0);
	assert.equal(base.fxAsOf, fx.asOf);
}

// ---------------------------------------------------------------------------------------
// EN/ES labels and scope keys
// ---------------------------------------------------------------------------------------
{
	assert.equal(regionScopeKey(), "region");
	assert.equal(cityScopeKey("playa-del-carmen"), "city:playa-del-carmen");
	assert.equal(scopeKey({ scope: "region" }), "region");
	assert.equal(copy("en").focus.region, "The coast");
	assert.equal(copy("es").focus.region, "La costa");
	assert.equal(copy("en").focus.from, "From");
	assert.equal(copy("es").focus.from, "Desde");
	assert.equal(copy("en").focus.metric, "Asking price");
	assert.equal(copy("es").focus.metric, "Precio solicitado");
	assert.equal(copy("en").focus.excludesExpired, "Excludes withdrawn (expired) prices.");
	assert.equal(copy("es").focus.excludesExpired, "Excluye precios retirados (vencidos).");
	const snap = buildFocusSnapshot(usdListings([100, 200]), {
		locale: "es",
		fx,
		scopes: [{ scope: "region" }],
		regionLabel: "Riviera Maya",
	});
	assert.equal(snap.benchmarks[0].label, "Riviera Maya");
	const townSnap = buildFocusSnapshot(usdListings([100]), {
		locale: "en",
		fx,
		townLabels: [{ townSlug: "tulum", title: "Tulum" }],
		scopes: [
			{ scope: "city", townSlug: "tulum" },
			{ scope: "neighbourhood", townSlug: "tulum", hoodKey: "aldea zama" },
		],
	});
	assert.equal(townSnap.benchmarks[0].label, "Tulum");
	assert.equal(townSnap.benchmarks[1].label, "Aldea Zama");
}

console.log("focus metrics: medians, counts, reasons, domain, delta, keys, subjects and revisions OK");
