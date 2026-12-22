/**
 * P03 Unfolded view/flag/geometry tests. No browser, no network, no DOM.
 *
 *   node scripts/test-atlas-focus-view.mjs
 */
import assert from "node:assert/strict";

const { focusExperimentOf, withFocusExperiment } = await import("../front/src/designs/atlas/lib/focus-flag.ts");
const { buildFocusUnfoldedView, focusScaleGeometry, focusExclusionText, focusSubjectMeta } = await import("../front/src/designs/atlas/lib/focus-unfolded.ts");
const { acceptsFocusResponse, focusDelta, focusPopulationKey, missingReasonLabel } = await import("../front/src/designs/atlas/lib/focus-metrics.ts");

// ---- flag isolation ----------------------------------------------------------------------
assert.equal(focusExperimentOf(new URLSearchParams("focus=unfolded")), true);
assert.equal(focusExperimentOf(new URLSearchParams("?focus=unfolded&city=tulum")), true);
assert.equal(focusExperimentOf("focus=unfolded"), true);
assert.equal(focusExperimentOf("?focus=unfolded"), true);
for (const bad of ["", "focus=", "focus=UNFOLDED", "focus=unfolded2", "focus=on", "unfolded=1"]) {
	assert.equal(focusExperimentOf(new URLSearchParams(bad)), false, `must reject ${bad || "(empty)"}`);
}
assert.equal(withFocusExperiment("/explore?city=tulum&units=mxn", true), "/explore?city=tulum&units=mxn&focus=unfolded");
assert.equal(withFocusExperiment("/explore?city=tulum&focus=other", true), "/explore?city=tulum&focus=unfolded");
assert.equal(withFocusExperiment("/explore?city=tulum", false), "/explore?city=tulum");

// ---- fixtures ----------------------------------------------------------------------------
const fx = {
	base: "USD",
	rates: { MXN: 20, CAD: 1.4, EUR: 0.9 },
	asOf: "2026-12-14T11:15:06.990192+00:00",
	fresh: true,
	source: "fixture",
	series: {},
	change: {},
};
let next = 0;
const listing = (over = {}) => {
	next += 1;
	return {
		slug: `home-${next}`,
		sourceId: `src-${next}`,
		title: `Home ${next}`,
		town: "Tulum",
		townSlug: "tulum",
		neighbourhood: "Aldea Zama",
		lat: 20.1937468,
		lng: -87.4601411,
		priceFrom: 100000,
		priceTo: 100000,
		currency: "USD",
		priceSheetDate: `2026-11-${String(10 + (next % 15)).padStart(2, "0")}T00:00:00.000Z`,
		freshness: "fresh",
		cover: { id: `photo-${next}` },
		gallery: [],
		translated: false,
		...over,
	};
};
const listings = [
	listing({ slug: "coast-a", title: "Coast A", town: "Playa del Carmen", townSlug: "playa-del-carmen", neighbourhood: "Centro", priceFrom: 200000, priceTo: 200000 }),
	listing({ slug: "coast-b", title: "Coast B", town: "Playa del Carmen", townSlug: "playa-del-carmen", neighbourhood: "Centro", priceFrom: 100000, priceTo: 100000 }),
	listing({ slug: "coast-expired", title: "Coast Expired", town: "Playa del Carmen", townSlug: "playa-del-carmen", neighbourhood: "Centro", freshness: "expired" }),
	listing({ slug: "coast-noprice", title: "Coast No Price", town: "Playa del Carmen", townSlug: "playa-del-carmen", neighbourhood: "Centro", priceFrom: null, priceTo: null, currency: null, freshness: "unknown" }),
	listing({ slug: "tul-a", title: "Tulum A", priceFrom: 300000, priceTo: 300000 }),
	listing({ slug: "tul-b", title: "Tulum B", priceFrom: 150000, priceTo: 180000 }),
	listing({ slug: "tul-c", title: "Tulum C", priceFrom: 400000, priceTo: 400000, priceSheetDate: "2026-11-30T00:00:00.000Z" }),
	listing({ slug: "tul-mxn", title: "Tulum MXN", priceFrom: 2000000, priceTo: 2000000, currency: "MXN" }),
	listing({ slug: "tul-expired", title: "Tulum Expired", freshness: "expired" }),
	listing({ slug: "tul-noprice", title: "Tulum No Price", priceFrom: null, priceTo: null, currency: null, freshness: "unknown" }),
	listing({ slug: "tul-other-hood", title: "Other Hood", neighbourhood: "La Veleta", priceFrom: 500000, priceTo: 500000 }),
	listing({ slug: "tulum-shared", title: "Shared Name Tulum", neighbourhood: "Centro", priceFrom: 110000, priceTo: 110000 }),
	listing({ slug: "cozumel-shared", title: "Shared Name Cozumel", town: "Cozumel", townSlug: "cozumel", neighbourhood: "Centro", priceFrom: 900000, priceTo: 900000, currency: "MXN" }),
	// A translated duplicate of tul-a: must collapse to one canonical row.
	listing({ slug: "tul-a-es", sourceId: "src-5", title: "Tulum A", translated: true, priceFrom: 300000, priceTo: 300000 }),
];
const hrefs = {
	region: "/explore?focus=unfolded",
	city: (slug) => `/explore?city=${slug}&focus=unfolded`,
	hood: (slug, key) => `/explore?city=${slug}&hood=${encodeURIComponent(key)}&focus=unfolded`,
	home: (slug, key, home) => `/explore?city=${slug}${key ? `&hood=${encodeURIComponent(key)}` : ""}&dev=${home}&focus=unfolded`,
};
const baseOptions = {
	listings,
	locale: "en",
	fx,
	units: "usd",
	townLabels: { tulum: "Tulum", "playa-del-carmen": "Playa del Carmen", cozumel: "Cozumel" },
	regionLabel: "The coast",
	hrefs,
};

// ---- region depth: complete population, denominators, exclusions, entry points ------------
{
	const view = buildFocusUnfoldedView({
		...baseOptions,
		depth: "region",
		cards: [],
		entries: [{ kind: "city", townSlug: "tulum", href: hrefs.city("tulum") }],
	});
	assert.equal(view.depth, "region");
	assert.equal(view.region.total, 13, "translated duplicate collapsed; unlocated/unassigned rows stay in total");
	assert.equal(view.region.priced, 9, "expired and no-price rows are excluded");
	assert.equal(view.region.missing.reduce((sum, entry) => sum + entry.count, 0), view.region.total - view.region.priced);
	assert.equal(view.region.missing.find((entry) => entry.reason === "expired").count, 2);
	assert.equal(view.region.missing.find((entry) => entry.reason === "no_price").count, 2);
	assert.equal(view.rows.length, 1);
	assert.equal(view.rows[0].kind, "benchmark");
	assert.equal(view.rows[0].isSelected, false);
	assert.ok(view.rows[0].valueDisplay.startsWith("USD "));
	assert.equal(view.entriesKind, "city");
	assert.equal(view.entries.length, 1);
	assert.equal(view.entries[0].key, "city:tulum");
	assert.equal(view.entries[0].priced, 6);
	assert.equal(view.entries[0].total, 8);
	assert.match(view.fxLine, /FX snapshot 14 Dec 2026 11:15 UTC · 1 USD = 20 MXN/);
	assert.match(focusExclusionText(view.region, "en"), /Excludes 2 No price published · 2 Price withdrawn/);
	assert.ok(view.domainUsd && view.domainUsd[1] >= (view.region.medianUsd ?? 0));
	assert.equal(view.payload.depth, "region");
	assert.equal(view.payload.metric, "published-starting-ask");
	assert.equal(view.payload.filterKey, "all");
	assert.ok(!("listings" in view.payload), "payload never serialises the raw catalogue");
}

// ---- city depth: city benchmark, hood entries, no borrowed PlaceFacts --------------------
{
	const view = buildFocusUnfoldedView({
		...baseOptions,
		depth: "city",
		citySlug: "tulum",
		hoodKey: null,
		cards: [
			{ slug: "tul-a", name: "Tulum A", hoodKey: "aldea zama", hoodLabel: "Aldea Zama" },
			{ slug: "tul-c", name: "Tulum C", hoodKey: "aldea zama", hoodLabel: "Aldea Zama" },
		],
		entries: [{ kind: "hood", hoodKey: "aldea zama", href: hrefs.hood("tulum", "aldea zama") }],
	});
	assert.equal(view.depth, "city");
	assert.equal(view.rows.length, 2);
	assert.deepEqual(view.rows.map((row) => row.scope), ["region", "city"]);
	assert.equal(view.city?.total, 8);
	assert.equal(view.city?.priced, 6);
	// Values in Tulum: 300k, 150k, 400k, 100k (2,000,000 MXN / 20), 500k, 110k => median (150k+300k)/2 = 225k.
	assert.equal(view.city?.medianUsd, 225000);
	assert.equal(view.entries.length, 1);
	assert.equal(view.entries[0].key, "hood:tulum:aldea zama");
	assert.equal(view.entries[0].total, 6, "tul-a, tul-b, tul-c, tul-mxn, expired/no-price included in total");
	assert.equal(view.entries[0].priced, 4);
	assert.equal(view.domainUsd?.[1], 500000, "no visible home row at city depth: domain covers visible medians only (225k -> 500k)");
}

// ---- neighbourhood depth: first-home preview, ordered links, no selection fabricated ----
{
	const cards = [
		{ slug: "tul-a", name: "Tulum A", hoodKey: "aldea zama", hoodLabel: "Aldea Zama" },
		{ slug: "tul-b", name: "Tulum B", hoodKey: "aldea zama", hoodLabel: "Aldea Zama" },
		{ slug: "tul-expired", name: "Tulum Expired", hoodKey: "aldea zama", hoodLabel: "Aldea Zama" },
	];
	const view = buildFocusUnfoldedView({
		...baseOptions,
		depth: "neighbourhood",
		citySlug: "tulum",
		hoodKey: "aldea zama",
		cards,
	});
	assert.equal(view.depth, "neighbourhood");
	assert.equal(view.rows.length, 3);
	assert.deepEqual(view.rows.map((row) => row.scope), ["region", "city", "neighbourhood"]);
	assert.ok(view.rows.every((row) => !row.isSelected), "a neighbourhood page does not select a home");
	assert.equal(view.firstHome?.slug, "tul-a", "first ordered home preview, not a selection");
	assert.equal(view.firstHome?.askDisplay, "USD 300,000");
	assert.equal(view.firstHome?.isFrom, false, "a single published ask does not show From");
	assert.equal(view.subject, null);
	assert.deepEqual(view.homes.map((home) => home.slug), ["tul-a", "tul-b", "tul-expired"]);
	assert.equal(view.homes[2].available, false);
	assert.notEqual(view.homes[2].askDisplay, "USD 0");
	assert.ok(view.payload.firstHome && view.payload.subject === null);
	// Domain includes visible hood sibling asks: 400k is largest eligible hood ask.
	assert.equal(view.domainUsd?.[1], 500000);
}

// ---- home depth: From only where isFrom, unavailable never zero, delta, precision --------
{
	const cards = [
		{ slug: "tul-a", name: "Tulum A", hoodKey: "aldea zama", hoodLabel: "Aldea Zama" },
		{ slug: "tul-b", name: "Tulum B", hoodKey: "aldea zama", hoodLabel: "Aldea Zama" },
		{ slug: "tul-expired", name: "Tulum Expired", hoodKey: "aldea zama", hoodLabel: "Aldea Zama" },
	];
	const view = buildFocusUnfoldedView({
		...baseOptions,
		depth: "home",
		citySlug: "tulum",
		hoodKey: "aldea zama",
		selectedSlug: "tul-b",
		selectedHref: "/listings/tul-b",
		cards,
	});
	assert.equal(view.depth, "home");
	assert.equal(view.subject?.slug, "tul-b");
	assert.equal(view.subject?.isFrom, true);
	assert.equal(view.subject?.askDisplay, "USD 150,000");
	assert.equal(view.rows.length, 4);
	const homeRow = view.rows.find((row) => row.kind === "home");
	assert.equal(homeRow?.isSelected, true);
	assert.equal(homeRow?.isFrom, true);
	assert.match(homeRow?.valueDisplay ?? "", /^From USD 150,000$/);
	// Hood values: 300k,150k,400k,100k(2m MXN/20) => median 225k; delta = 150/225-1 = -33.3%
	const hood = view.neighbourhood;
	const expected = focusDelta(150000, hood.medianUsd);
	assert.equal(view.subject?.delta.formatted, "-33.3%");
	assert.equal(view.subject?.delta.caption, "below neighbourhood median");
	assert.equal(expected.pct, -33.3);
	assert.equal(view.subject?.precision, "unknown");
	assert.equal(view.subject?.precisionLabel, "Location precision unknown");
	assert.equal(view.subject?.noVerifiedRooftop, true);
	assert.match(focusSubjectMeta(view.subject, "en"), /Price list .* · USD 150,000–180,000/);
	assert.equal(view.domainUsd?.[1], 500000, "largest visible sibling ask 400k -> next 1/2/5 tick 500k");
	assert.equal(view.homes.filter((home) => home.isSelected).length, 1);
	assert.equal(view.payload.subject?.slug, "tul-b");

	// An expired subject has no ask, never zero, and no delta.
	const expired = buildFocusUnfoldedView({
		...baseOptions,
		depth: "home",
		citySlug: "tulum",
		hoodKey: "aldea zama",
		selectedSlug: "tul-expired",
		selectedHref: "/listings/tul-expired",
		cards,
	});
	assert.equal(expired.subject?.askUsd, null);
	assert.equal(expired.subject?.answer ?? expired.subject?.askDisplay, "Unavailable");
	assert.equal(expired.subject?.available, false);
	assert.equal(expired.subject?.unavailableReason, missingReasonLabel("expired", "en"));
	assert.equal(expired.subject?.delta.formatted, null);
	assert.equal(expired.subject?.delta.text, null);
	const expiredRow = expired.rows.find((row) => row.kind === "home");
	assert.equal(expiredRow?.xPercent, null);
	assert.equal(expiredRow?.available, false);
	assert.equal(expiredRow?.valueDisplay, "Unavailable");

	// A single-ask listing does not get From.
	const single = buildFocusUnfoldedView({
		...baseOptions,
		depth: "home",
		citySlug: "tulum",
		hoodKey: "aldea zama",
		selectedSlug: "tul-a",
		selectedHref: "/listings/tul-a",
		cards,
	});
	assert.equal(single.subject?.isFrom, false);
	assert.doesNotMatch(single.rows.find((row) => row.kind === "home")?.valueDisplay ?? "", /^From /);
}

// ---- invalid selections degrade cleanly --------------------------------------------------
{
	const view = buildFocusUnfoldedView({
		...baseOptions,
		depth: "home",
		citySlug: "tulum",
		hoodKey: null,
		selectedSlug: "does-not-exist",
		selectedHref: "/listings/does-not-exist",
		cards: [{ slug: "tul-a", name: "Tulum A", hoodKey: null, hoodLabel: null }],
	});
	assert.equal(view.depth, "city", "unknown home selection falls back to the coherent city depth");
	assert.equal(view.subject, null);
	assert.ok(view.rows.every((row) => row.kind !== "home"));
}
{
	const view = buildFocusUnfoldedView({
		...baseOptions,
		depth: "home",
		citySlug: "tulum",
		hoodKey: "aldea zama",
		selectedSlug: "does-not-exist",
		selectedHref: "/listings/does-not-exist",
		cards: [{ slug: "tul-a", name: "Tulum A", hoodKey: "aldea zama", hoodLabel: "Aldea Zama" }],
	});
	assert.equal(view.depth, "neighbourhood");
	assert.equal(view.subject, null);
	assert.equal(view.firstHome?.slug, "tul-a");
}

// ---- Spanish, MXN units, shared hood names across towns, stale currency handling --------
{
	const es = buildFocusUnfoldedView({
		...baseOptions,
		locale: "es",
		units: "mxn",
		depth: "home",
		citySlug: "tulum",
		hoodKey: "aldea zama",
		selectedSlug: "tul-b",
		selectedHref: "/listings/tul-b",
		cards: [{ slug: "tul-b", name: "Tulum B", hoodKey: "aldea zama", hoodLabel: "Aldea Zama" }],
	});
	assert.equal(es.subject?.delta.caption, "por debajo de la mediana de la colonia");
	assert.equal(es.subject?.precisionLabel, "Precisión de ubicación desconocida");
	assert.match(es.subject?.askDisplay ?? "", /3,000,000/, "MXN units reformat the complete scale with the same snapshot");
	assert.match(es.domainDisplay ?? "", /10,000,000/);
	assert.equal(es.neighbourhood?.key, "hood:tulum:aldea zama");

	// Shared hood name in another town is a separate key/benchmark.
	const cozumel = buildFocusUnfoldedView({
		...baseOptions,
		locale: "en",
		fx: null,
		depth: "neighbourhood",
		citySlug: "cozumel",
		hoodKey: "centro",
		cards: [],
	});
	assert.equal(cozumel.neighbourhood?.key, "hood:cozumel:centro");
	assert.equal(cozumel.neighbourhood?.priced, 0, "MXN row without fresh FX is missing, not zero");
	assert.equal(cozumel.neighbourhood?.medianDisplay, null);
	assert.equal(cozumel.neighbourhood?.missing.find((entry) => entry.reason === "no_fx")?.count, 1);
	assert.match(cozumel.fxLine, /No current exchange rate/);
	assert.equal(cozumel.city?.medianDisplay, null);
	assert.equal(cozumel.rows.filter((row) => row.scope === "city" || row.scope === "neighbourhood").every((row) => row.available === false), true);
	assert.ok(cozumel.rows.every((row) => row.valueDisplay !== "USD 0" && row.valueDisplay !== "MXN 0"), "unavailable never renders as zero");
}

// ---- geometry ----------------------------------------------------------------------------
{
	const domain = [0, 500000];
	const a = focusScaleGeometry(250000, domain);
	const b = focusScaleGeometry(250000, domain);
	assert.deepEqual(a, b, "coincident values stay coincident");
	assert.equal(a.xPercent, 50);
	assert.equal(a.labelSide, "right");
	assert.equal(focusScaleGeometry(400000, domain).labelSide, "left");
	assert.equal(focusScaleGeometry(0, domain).xPercent, 0);
	assert.equal(focusScaleGeometry(null, domain).xPercent, null);
	assert.equal(focusScaleGeometry(100, null).xPercent, null);
	assert.equal(focusScaleGeometry(Number.NaN, domain).xPercent, null);
	assert.equal(focusScaleGeometry(700000, domain).xPercent, 100, "out-of-domain value is clamped on the scale, never hidden");
	for (const value of [1, 1000, 249999, 327498, 499999]) {
		const geometry = focusScaleGeometry(value, domain);
		assert.ok(geometry.xPercent !== null && geometry.xPercent >= 0 && geometry.xPercent <= 100);
	}
}

// ---- revision / population cancellation (for the P04 adapter boundary) -----------------
{
	const current = { revision: 4, populationKey: focusPopulationKey(listings, { locale: "en", fx, units: "usd" }), filterKey: "all" };
	assert.equal(acceptsFocusResponse({ revision: 4, snapshot: { populationKey: current.populationKey, filterKey: "all" } }, current), true);
	assert.equal(acceptsFocusResponse({ revision: 3, snapshot: { populationKey: current.populationKey, filterKey: "all" } }, current), false, "stale revision dropped");
	assert.equal(acceptsFocusResponse({ revision: 4, snapshot: { populationKey: "old-population", filterKey: "all" } }, current), false, "stale population dropped");
	assert.equal(acceptsFocusResponse({ revision: 4, snapshot: { populationKey: current.populationKey, filterKey: "hood" } }, current), false, "stale filter dropped");
}

console.log("test-atlas-focus-view: all assertions passed");
