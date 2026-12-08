/**
 * The discovery stage's geometry and reading rules, without a browser: the scale a home is
 * read at (the neighbourhood's), and the margins that stop a boundary oscillating.
 */
import assert from "node:assert/strict";

const view = await import("../front/src/designs/atlas/lib/discovery-view.ts");
const { zoomForSpan, groundForZoom, indexAt, settleIndex, scopeSpan } = view;

// The zoom shows the ground it promises: the inverse holds at the same latitude.
for (const [metres, pixels, lat] of [
	[780, 830, 20.2],
	[520, 390, 20.2],
	[2600, 830, 21.1],
	[12000, 830, 20.2],
]) {
	const zoom = zoomForSpan({ metres, pixels, lat });
	const ground = groundForZoom(zoom, pixels, lat);
	assert.ok(Math.abs(ground - metres) < 0.5, `${metres} m over ${pixels} px → ${zoom.toFixed(2)} → ${ground.toFixed(1)} m`);
}

// A home is read at the neighbourhood's scale: the same few kilometres across, so the
// homes around it and the places nearby stay in view. Closer belongs to the listing page.
{
	const zoom = zoomForSpan({ metres: scopeSpan(true), pixels: 830, lat: 20.2 });
	assert.ok(zoom > 14 && zoom < 16, `desktop home zoom ${zoom}`);
	const ground = groundForZoom(zoom, 830, 20.2);
	assert.ok(ground >= 2400 && ground <= 2800, `desktop home shows ${Math.round(ground)} m of neighbourhood`);
}
{
	const zoom = zoomForSpan({ metres: scopeSpan(false), pixels: 350, lat: 20.2 });
	const ground = groundForZoom(zoom, 350, 20.2);
	// The same ground as the desktop, drawn smaller: the homes around stay in the band.
	assert.ok(ground >= 2400 && ground <= 2800, `phone home shows ${Math.round(ground)} m of neighbourhood`);
}
assert.equal(scopeSpan(false), scopeSpan(true), "a phone shows the same neighbourhood, only smaller");

// Clamps: no degenerate input produces an impossible camera.
assert.equal(zoomForSpan({ metres: 0, pixels: 830, lat: 20 }), 12);
assert.equal(zoomForSpan({ metres: 780, pixels: 0, lat: 20 }), 12);
assert.equal(zoomForSpan({ metres: Number.NaN, pixels: 830, lat: 20 }), 12);
assert.ok(zoomForSpan({ metres: 1, pixels: 830, lat: 20 }) <= 18);

// The section under the read line, and the overview above the first one.
const bands = [
	{ slug: "a", top: 100, bottom: 500 },
	{ slug: "b", top: 520, bottom: 900 },
	{ slug: "c", top: 920, bottom: 1400 },
];
assert.equal(indexAt(bands, 60), -1, "above the first home is the overview");
assert.equal(indexAt(bands, 100), 0);
assert.equal(indexAt(bands, 499), 0);
assert.equal(indexAt(bands, 520), 1);
assert.equal(indexAt(bands, 1300), 2);
assert.equal(indexAt([], 900), -1);

// A boundary is not a place to oscillate: real travel past the edge, in either direction.
assert.equal(settleIndex(bands, 401, 0), 0, "same section stays");
assert.equal(settleIndex(bands, 521, 0), 0, "1 px past the edge is not a move");
assert.equal(settleIndex(bands, 543, 0), 0, "just inside the margin is not a move");
assert.equal(settleIndex(bands, 546, 0), 1, "past the margin moves forward");
assert.equal(settleIndex(bands, 940, 2), 2);
assert.equal(settleIndex(bands, 918, 2), 2, "just above the boundary is not a move back");
assert.equal(settleIndex(bands, 894, 2), 1, "past the margin moves back");
assert.equal(settleIndex(bands, 200, -1), 0, "from the overview into the first home");
assert.equal(settleIndex(bands, 60, 0), -1, "back up into the overview");
assert.equal(settleIndex(bands, 60, -1), -1, "the overview is stable");

// Jitter around a boundary cannot produce an A→B→A flap.
let active = settleIndex(bands, 546, 0);
assert.equal(active, 1);
for (const line of [544, 545, 543, 544, 545]) assert.equal(settleIndex(bands, line, active), active, `jitter at ${line}`);
console.log("discovery view: zoom for scale, hierarchy, clamps, reading line and boundary margins OK");
