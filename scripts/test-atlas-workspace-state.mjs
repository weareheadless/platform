/**
 * The workspace's pure state: scope transitions, stale answers, area summaries, place ranking
 * and label inclusion. No browser, no map, no network.
 *
 *   node scripts/test-atlas-workspace-state.mjs
 */
import assert from "node:assert/strict";

const state = await import("../front/src/designs/atlas/lib/workspace-state.ts");
const {
	emptyState,
	bootState,
	scopeOf,
	goCity,
	selectHood,
	selectHome,
	selectPoi,
	closePoi,
	closeHome,
	markManual,
	resumeFollowing,
	setCategories,
	acceptsResponse,
	parseState,
	urlFor,
	areaBounds,
	hoodSummaries,
	within,
	poisInBounds,
	categoryCounts,
	rankPois,
	labelPois,
	homeLabels,
	metresBetween,
} = state;

const card = (over) => ({ slug: "h", hoodKey: "aldea zama", lng: -87.46, lat: 20.2, priceAmount: 100, priceCurrency: "USD", state: "fresh", ...over });

// ---------------------------------------------------------------------------------------
// Scope transitions
// ---------------------------------------------------------------------------------------
let s = emptyState("tulum");
assert.equal(scopeOf(s), "city", "the city is the empty scope");
// A deep-linked home opens its record without pretending the camera is at the home.
{
	const boot = bootState("tulum", null, "casa");
	assert.equal(boot.home, "casa");
	assert.equal(boot.scope, "city", "a home in the record does not make the opening scope the home");
	const areaBoot = bootState("tulum", "aldea zama", "casa");
	assert.equal(areaBoot.scope, "neighbourhood", "a server-rendered area page opens at that area");
	const homeBoot = bootState("tulum", "aldea zama", "casa", "home");
	assert.equal(homeBoot.scope, "home", "a URL that names a home opens that home");
	assert.equal(homeBoot.hood, "aldea zama", "the home's area stays the context behind it");
}
s = selectHood(s, "aldea zama");
assert.equal(s.hood, "aldea zama");
assert.equal(scopeOf(s), "neighbourhood");
assert.equal(s.home, null, "an area select clears an incompatible home");
assert.equal(s.revision, 1, "navigation bumps the revision");
assert.equal(s.camera, "following");

s = selectHome(s, "casa", "aldea zama");
assert.equal(scopeOf(s), "home");
assert.equal(s.hood, "aldea zama", "a home preserves the open area");
assert.equal(s.poi, null, "a home clears an incompatible place");

s = selectPoi(s, "poi-12");
assert.equal(s.poi, "poi-12");
assert.equal(s.home, "casa", "a place does not destroy the home");
assert.equal(s.hood, "aldea zama");
assert.equal(scopeOf(s), "home", "a place is an overlay, not a scope");

s = closePoi(s);
assert.equal(s.poi, null);
assert.equal(s.home, "casa", "closing the place keeps the home");

s = closeHome(s);
assert.equal(s.home, null);
assert.equal(s.hood, "aldea zama", "closing the record returns to its area");
assert.equal(scopeOf(s), "neighbourhood");

s = goCity(s);
assert.equal(s.hood, null);
assert.equal(scopeOf(s), "city", "the city clears the area");

// A home with no published area stays null; it is never attached to the previous area.
{
	let open = selectHood(emptyState("tulum"), "la veleta");
	open = selectHome(open, "orphan", null);
	assert.equal(open.hood, "la veleta", "an absent area preserves the current one");
	const bare = selectHome(emptyState("tulum"), "orphan", null);
	assert.equal(bare.hood, null, "a home with no area does not invent one");
	const fromCity = selectHome(emptyState("tulum"), "casa", "aldea zama");
	assert.equal(fromCity.hood, null, "choosing a home from the city does not open its area");
}

// Camera mode is not navigation: it does not invalidate an answer in flight.
{
	const before = selectHood(emptyState("tulum"), "region 15");
	const manual = markManual(before);
	assert.equal(manual.camera, "manual");
	assert.equal(manual.revision, before.revision, "a gesture is not a data revision");
	const resumed = resumeFollowing(manual);
	assert.equal(resumed.camera, "following");
	assert.equal(resumed.revision, before.revision + 1, "an explicit recenter is a navigation");
}

// A stale answer is not applied.
assert.equal(acceptsResponse(4, 4), true);
assert.equal(acceptsResponse(4, 5), false, "an older answer cannot replace a newer selection");

// Preferences survive an area change.
{
	let prefs = setCategories(emptyState("tulum"), ["beach", "cenote"]);
	prefs = selectHood(prefs, "aldea zama");
	assert.deepEqual(prefs.categories, ["beach", "cenote"], "categories are a preference, not a scope");
}

// ---------------------------------------------------------------------------------------
// URL
// ---------------------------------------------------------------------------------------
{
	const current = new URL("https://example.test/explore?city=tulum&utm=x");
	const url = urlFor({ city: "tulum", hood: "aldea zama", home: "casa" }, current);
	const parsed = new URL(url, "https://example.test");
	assert.equal(parsed.searchParams.get("city"), "tulum");
	assert.equal(parsed.searchParams.get("hood"), "aldea zama");
	assert.equal(parsed.searchParams.get("dev"), "casa");
	assert.equal(parsed.searchParams.get("utm"), "x", "unrelated parameters survive");
	assert.equal(parsed.hash, "");

	const index = { city: "tulum", hoods: ["aldea zama"], homes: ["casa"], homeHood: { casa: "aldea zama" } };
	const good = parseState(new URLSearchParams("city=tulum&hood=aldea%20zama&dev=casa"), index);
	assert.equal(good.corrected, false);
	assert.equal(good.state.hood, "aldea zama");
	assert.equal(good.state.home, "casa");

	const bad = parseState(new URLSearchParams("city=tulum&hood=atlantis&dev=ghost"), index);
	assert.equal(bad.state.hood, null, "an unknown area is dropped, not guessed");
	assert.equal(bad.state.home, null, "an unknown home is dropped");
	assert.equal(bad.corrected, true);

	// A home owns its area: the pair resolves to the home's, not to an error.
	const mismatch = parseState(new URLSearchParams("city=tulum&hood=region%2015&dev=casa"), index);
	assert.equal(mismatch.state.hood, "aldea zama");
	assert.equal(mismatch.state.home, "casa");
	assert.equal(mismatch.corrected, true);
}

// ---------------------------------------------------------------------------------------
// Area summaries
// ---------------------------------------------------------------------------------------
{
	const cards = [
		card({ slug: "a", lng: -87.47, lat: 20.20, priceAmount: 100, priceCurrency: "USD" }),
		card({ slug: "b", lng: -87.465, lat: 20.201, priceAmount: 300, priceCurrency: "USD" }),
		card({ slug: "c", lng: -87.462, lat: 20.199, priceAmount: 200, priceCurrency: "USD" }),
		card({ slug: "d", lng: -87.46, lat: 20.2, priceAmount: null, priceCurrency: null, state: "unknown" }),
		card({ slug: "e", lng: null, lat: null, priceAmount: 900, priceCurrency: "USD" }),
	];
	const [summary] = hoodSummaries(cards, new Map([["aldea zama", "Aldea Zama"]]));
	assert.equal(summary.count, 5);
	assert.equal(summary.mapped, 4);
	assert.equal(summary.priced, 4, "a price without a point still counts as a published price");
	assert.deepEqual(summary.range, { min: 100, max: 900, currency: "USD", n: 4 });
	assert.equal(summary.label, "Aldea Zama");
	assert.ok(summary.centroid && Math.abs(summary.centroid[0] + 87.46425) < 1e-9);
	assert.ok(summary.bounds, "the area has a cue");

	// Two prices is not a range.
	const thin = hoodSummaries(
		[card({ slug: "a", priceAmount: 100 }), card({ slug: "b", priceAmount: 200 }), card({ slug: "c", priceAmount: null, priceCurrency: null, state: "unknown" })],
		new Map(),
	)[0];
	assert.equal(thin.range, null, "a range needs at least three prices");
	assert.equal(thin.priced, 2);

	// Expired prices are excluded from a range.
	const expired = hoodSummaries(
		[
			card({ slug: "a", priceAmount: 100 }),
			card({ slug: "b", priceAmount: 200 }),
			card({ slug: "c", priceAmount: 300 }),
			card({ slug: "d", priceAmount: 9999, state: "expired" }),
		],
		new Map(),
	)[0];
	assert.equal(expired.range?.n, 3, "an expired price is not a current price");
	assert.equal(expired.range?.max, 300);

	// Mixed currencies do not pretend to be one range.
	const mixed = hoodSummaries(
		[card({ slug: "a", priceAmount: 100 }), card({ slug: "b", priceAmount: 200 }), card({ slug: "c", priceAmount: 300, priceCurrency: "MXN" })],
		new Map(),
	)[0];
	assert.equal(mixed.range, null, "a mixed-currency range is not a range");

	// An area with no mapped home has a name and a count, no invented centre.
	const unmapped = hoodSummaries([card({ slug: "x", lng: null, lat: null })], new Map())[0];
	assert.equal(unmapped.centroid, null);
	assert.equal(unmapped.bounds, null);
}

// ---------------------------------------------------------------------------------------
// Bounds: outliers do not frame the area
// ---------------------------------------------------------------------------------------
{
	const homes = Array.from({ length: 20 }, (_, index) => ({ lng: -87.47 + index * 0.001, lat: 20.2 + index * 0.001 }));
	const box = areaBounds(homes);
	assert.ok(box, "the area has a box");
	assert.ok(box[0][0] > -87.47 - 0.003, "the west edge is near the 10th percentile, not the outlier");
	assert.ok(box[1][0] < -87.451 + 0.003, "the east edge is near the 90th percentile, not the outlier");
	const outlier = areaBounds([...homes, { lng: -86.0, lat: 21.5 }]);
	assert.ok(outlier[0][0] > -87.6, "one far outlier cannot stretch the frame");
	assert.equal(areaBounds([]), null);
	assert.equal(areaBounds([{ lng: null, lat: null }]), null);
}

// ---------------------------------------------------------------------------------------
// Places
// ---------------------------------------------------------------------------------------
{
	const bounds = [[-87.48, 20.19], [-87.45, 20.21]];
	assert.equal(within(bounds, -87.46, 20.2), true);
	assert.equal(within(bounds, -87.5, 20.2), false);
	assert.equal(within(null, 0, 0), false);

	const points = [
		{ id: "1", lng: -87.461, lat: 20.2, name: "Café Uno", category: "cafe" },
		{ id: "2", lng: -87.4605, lat: 20.2, name: "Cafe Uno", category: "cafe" },
		{ id: "3", lng: -87.462, lat: 20.2, name: "Tacos", category: "restaurant" },
		{ id: "4", lng: -87.463, lat: 20.2, name: "Cenote", category: "cenote" },
		{ id: "5", lng: -87.9, lat: 20.2, name: "Far", category: "restaurant" },
	];
	assert.equal(poisInBounds(points, bounds).length, 4);
	assert.deepEqual(
		categoryCounts(points).map((row) => `${row.category}:${row.count}`),
		["cafe:2", "restaurant:2", "cenote:1"],
	);

	const origin = { lng: -87.46, lat: 20.2 };
	// The duplicate name is one place; the far restaurant is outside the area.
	const ranked = rankPois(poisInBounds(points, bounds), origin, null, 10);
	assert.equal(ranked.filter((point) => point.name === "Tacos").length, 1);
	assert.ok(!ranked.some((point) => point.id === "5"), "a place outside the area is not ranked");
	assert.deepEqual(ranked.map((point) => point.id), ["1", "4", "3"], "one per category first, duplicate name collapsed, each category nearest first");

	// A category filter is real.
	const cafes = rankPois(points, origin, ["cafe"], 10);
	assert.ok(cafes.every((point) => point.category === "cafe"));
	assert.equal(cafes.length, 1, "the duplicate café is one place");

	// A rare category is not squeezed out by a dense one.
	const dense = [
		...Array.from({ length: 40 }, (_, index) => ({ id: `r${index}`, lng: -87.46 + index * 0.00001, lat: 20.2, name: `R${index}`, category: "restaurant" })),
		{ id: "c", lng: -87.461, lat: 20.2, name: "C", category: "cenote" },
		{ id: "b", lng: -87.4605, lat: 20.2, name: "B", category: "beach" },
	];
	const mix = rankPois(dense, origin, null, 3);
	assert.deepEqual(new Set(mix.map((point) => point.category)), new Set(["restaurant", "cenote", "beach"]), "the rarest categories are represented");

	// Deterministic across calls and input order.
	const shuffled = [...dense].reverse();
	assert.deepEqual(rankPois(shuffled, origin, null, 8).map((p) => p.id), rankPois(dense, origin, null, 8).map((p) => p.id));

	// The map subset is capped; the count of what exists stays the caller's.
	assert.equal(rankPois(dense, origin, null, 5).length, 5);

	// The labels the controller chose are never squeezed out by a dense category.
	const wanted = "r39";
	const withWanted = rankPois(dense, origin, null, 3, [wanted]);
	assert.ok(withWanted.some((point) => point.id === wanted), "a must-include place survives the subset cap");

	// The label set is the focused place first, then nearest, capped and deterministic.
	const labelSet = labelPois(dense, origin, null, 5, "b");
	assert.equal(labelSet[0].id, "b", "the focused place is the first label");
	assert.equal(labelSet.length, 5);
	assert.deepEqual(labelSet.map((point) => point.id), labelPois([...dense].reverse(), origin, null, 5, "b").map((point) => point.id), "labels are deterministic");
	const noCafes = labelPois(points, origin, ["restaurant"], 5);
	assert.ok(noCafes.every((point) => point.category === "restaurant"), "labels respect the category filter");
	assert.ok(labelPois(points, origin, null, 2).length === 2, "the label limit is a presentation limit");
}

// ---------------------------------------------------------------------------------------
// Label inclusion
// ---------------------------------------------------------------------------------------
{
	const origin = { lng: -87.46, lat: 20.2 };
	const cards = Array.from({ length: 20 }, (_, index) =>
		card({ slug: `h${String(index).padStart(2, "0")}`, lng: -87.46 + index * 0.0002, lat: 20.2, priceAmount: 100 + index }),
	);
	const labels = homeLabels(cards, origin, 12);
	assert.equal(labels.length, 12, "the label limit is a presentation limit");
	assert.deepEqual(labels, homeLabels([...cards].reverse(), origin, 12), "label inclusion is deterministic");
	const without = homeLabels(cards, origin, 12, labels[0]);
	assert.ok(!without.includes(labels[0]), "the selected home is not one of its own alternatives");
	assert.equal(homeLabels(cards, origin, 12).length, 12);

	// An unpriced or expired home is not labelled with a price.
	const poor = homeLabels(
		[
			card({ slug: "a", priceAmount: null, state: "unknown" }),
			card({ slug: "b", state: "expired" }),
			card({ slug: "c", priceAmount: 100 }),
		],
		origin,
		12,
	);
	assert.deepEqual(poor, ["c"]);

	// The distance used for ranking is the same straight line the list states.
	const metres = metresBetween(20.2, -87.46, 20.201, -87.46);
	assert.ok(metres > 110 && metres < 112, `one thousandth of a degree of latitude is ~111 m (${metres})`);
}

console.log("workspace state: scope, stale answers, area summaries, ranking and labels OK");
