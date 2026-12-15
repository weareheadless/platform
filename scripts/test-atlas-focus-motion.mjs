/**
 * P04 pure focus-motion/layout geometry tests. No browser, no network, no DOM.
 *
 *   node scripts/test-atlas-focus-motion.mjs
 */
import assert from "node:assert/strict";

const layout = await import("../front/src/designs/atlas/lib/focus-layout.ts");
const motion = await import("../front/src/designs/atlas/lib/focus-motion.ts");

// ---- clear-frame solving ---------------------------------------------------------------
{
	// Desktop 1440x900, P02-like occupied rectangles: nav 0..67, subject 0..374 y67..690,
	// comparison 374..806 y67..500, geo strip 0..1440 y690..900.
	const canvas = { width: 1440, height: 900 };
	const occluders = [
		layout.rect(0, 0, 1440, 67),
		layout.rect(0, 67, 374, 690),
		layout.rect(374, 67, 806, 500),
		layout.rect(0, 690, 1440, 900),
	];
	const preferred = { x: 1440 * 0.79, y: 900 * 0.5 };
	const solved = layout.solveClearFrame({ canvas, occluders, preferred });
	assert.equal(solved.ok, true);
	assert.equal(solved.fallback, false);
	assert.ok(solved.clearRect.left >= 806 + layout.FOCUS_OCCLUDER_GAP - 1e-6, "clear rect starts after comparison + 12px gap");
	assert.ok(solved.clearRect.bottom <= 690 - layout.FOCUS_OCCLUDER_GAP + 1e-6, "clear rect ends before geo strip - 12px gap");
	assert.ok(layout.containsPoint(solved.clearRect, solved.targetPoint));
	assert.ok(layout.markerFits(solved.clearRect, solved.targetPoint), "whole lantern box fits the clear rect");
	// Padded centre (MapLibre target) lands on the chosen target point (within rounding).
	const paddedCenter = {
		x: (solved.padding.left + (canvas.width - solved.padding.right)) / 2,
		y: (solved.padding.top + (canvas.height - solved.padding.bottom)) / 2,
	};
	assert.ok(Math.abs(paddedCenter.x - solved.targetPoint.x) <= 1, `padded x ${paddedCenter.x} ~ target ${solved.targetPoint.x}`);
	assert.ok(Math.abs(paddedCenter.y - solved.targetPoint.y) <= 1, `padded y ${paddedCenter.y} ~ target ${solved.targetPoint.y}`);
	for (const [key, value] of Object.entries(solved.padding)) assert.equal(value, Math.round(value), `padding ${key} is integer CSS px`);
}

// ---- occluder intersecting preferred anchor falls back to a viable alternative ---------
{
	const canvas = { width: 390, height: 785 };
	const sheetTop = 785 * 0.54;
	const occluders = [layout.rect(0, 0, 390, 44), layout.rect(0, sheetTop, 390, 785), layout.rect(296, 8, 382, 48)];
	// Preferred point deliberately under the sheet.
	const solved = layout.solveClearFrame({ canvas, occluders, preferred: { x: 195, y: 600 } });
	assert.equal(solved.ok, true);
	assert.ok(solved.clearRect.bottom <= sheetTop - 12 + 1e-6);
	assert.ok(solved.markerBox.bottom <= solved.clearRect.bottom + 1e-6);
	assert.ok(solved.markerBox.top >= solved.clearRect.top - 1e-6);
	assert.ok(solved.markerBox.left >= solved.clearRect.left - 1e-6);
	assert.ok(solved.markerBox.right <= solved.clearRect.right + 1e-6);
	assert.ok(solved.targetPoint.y <= sheetTop - 12, "lantern anchor moved above the phone sheet");
}

// ---- preferred anchor free but lantern box would be clipped: solver moves anchor safely -
{
	const canvas = { width: 600, height: 500 };
	const clear = layout.rect(0, 0, 600, 500);
	// Anchor at y=60 would put the lantern top above 0; preferred is inside clear but the box is not.
	const preferred = { x: 300, y: 60 };
	assert.equal(layout.markerFits(clear, preferred), false);
	const solved = layout.solveClearFrame({ canvas, occluders: [], preferred });
	assert.equal(solved.ok, true);
	assert.ok(solved.targetPoint.y >= layout.FOCUS_MARKER.top);
	assert.ok(layout.markerFits(solved.clearRect, solved.targetPoint));
	assert.equal(solved.markerBox.top, solved.targetPoint.y - layout.FOCUS_MARKER.top);
}

// ---- no viable frame: explicit fallback, no infinite loop ------------------------------
{
	const canvas = { width: 320, height: 200 };
	const occluders = [layout.rect(0, 90, 320, 200), layout.rect(0, 0, 320, 50)];
	// Only a 40 px band remains, smaller than the 144 px lantern box.
	const solved = layout.solveClearFrame({ canvas, occluders, preferred: { x: 160, y: 70 } });
	assert.equal(solved.ok, false);
	assert.equal(solved.fallback, true);
	assert.ok(solved.clearRect.bottom > solved.clearRect.top);
	assert.ok(Number.isFinite(solved.padding.top) && Number.isFinite(solved.padding.bottom));
}

// ---- maximal free rectangles are disjoint from expanded occluders ----------------------
{
	const canvas = layout.rect(0, 0, 1000, 800);
	const occluders = [layout.rect(0, 0, 300, 800), layout.rect(300, 500, 1000, 800)];
	const free = layout.maximalFreeRects(canvas, occluders);
	assert.ok(free.length >= 1);
	const largest = free[0];
	assert.ok(largest.left >= 312 - 1e-6);
	assert.ok(largest.bottom <= 488 + 1e-6);
}

// ---- padding dedupe compares against last request AND current map padding --------------
{
	const last = { top: 60, right: 20, bottom: 300, left: 820 };
	assert.equal(layout.shouldSendPadding(last, { top: 60, right: 20, bottom: 300, left: 820 }, { top: 60, right: 20, bottom: 300, left: 820 }), false);
	assert.equal(layout.shouldSendPadding({ top: 0, right: 0, bottom: 0, left: 0 }, { top: 60.2, right: 20, bottom: 300, left: 820 }, { top: 60, right: 20, bottom: 300, left: 820 }), false, "matches current map padding after rounding");
	assert.equal(layout.shouldSendPadding(last, last, { top: 61, right: 20, bottom: 300, left: 820 }), true, "changed padding is sent");
	assert.equal(layout.shouldSendPadding(last, { top: 1, right: 1, bottom: 1, left: 1 }, last), false, "identical to last request skipped");
	assert.deepEqual(layout.normalizePadding({ top: 60.4, right: 19.6, bottom: 300.5, left: 820.5 }), { top: 60, right: 20, bottom: 301, left: 821 });
}

// ---- axis rescale transitions ----------------------------------------------------------
{
	const oldRows = [
		{ key: "region", xPercent: 88.3, available: true },
		{ key: "city:tulum", xPercent: 83.8, available: true },
	];
	const newRows = [
		{ key: "region", xPercent: 35.3, available: true },
		{ key: "city:tulum", xPercent: 33.5, available: true },
		{ key: "hood:tulum:aldea zama", xPercent: 46.1, available: true },
		{ key: "home:muwan", xPercent: 29.1, available: true },
	];
	const transitions = layout.axisTransitions(oldRows, newRows);
	assert.equal(transitions.length, 4);
	const region = transitions.find((row) => row.key === "region");
	assert.equal(region.changed, true);
	assert.ok(region.from > 80 && region.to < 40, "old and new positions both travel together");
	const hood = transitions.find((row) => row.key === "hood:tulum:aldea zama");
	assert.equal(hood.from, null);
	assert.equal(hood.to, 46.1);
	assert.equal(layout.axisDomainChanged([0, 200000], [0, 500000]), true);
	assert.equal(layout.axisDomainChanged([0, 500000], [0, 500000]), false);
}

// ---- motion schedule windows -----------------------------------------------------------
{
	assert.equal(motion.FOCUS_MOTION_MS["region-city"], 1760);
	assert.ok(motion.FOCUS_MOTION_MS["city-hood"] >= 600 && motion.FOCUS_MOTION_MS["city-hood"] <= 850);
	assert.ok(motion.FOCUS_MOTION_MS["hood-home"] <= 900);
	for (const [kind, windows] of Object.entries(motion.FOCUS_WINDOWS)) {
		for (const [name, phase] of Object.entries(windows)) {
			assert.ok(phase.start >= 0 && phase.end <= 1 && phase.start <= phase.end, `${kind}.${name} within 0..1`);
		}
	}
	// Region -> city: baseline extends 0-40%, city value reveals 35-70%, settles by 90%.
	const approx = (a, b, label = "") => assert.ok(Math.abs(a - b) < 1e-9, `${label} ${a} != ${b}`);
	approx(motion.phaseValue("region-city", "baseline", 0.2), 0.5);
	approx(motion.phaseValue("region-city", "baseline", 0.4), 1);
	approx(motion.phaseValue("region-city", "cityValue", 0.2), 0);
	approx(motion.phaseValue("region-city", "cityValue", 0.525), 0.5);
	approx(motion.phaseValue("region-city", "cityValue", 0.7), 1);
	approx(motion.phaseValue("region-city", "settle", 0.9), 1);
	// City -> hood: local column in the first half; thumbnail/sample settled by 85%.
	approx(motion.phaseValue("city-hood", "localColumn", 0.25), 0.5);
	approx(motion.phaseValue("city-hood", "localColumn", 0.5), 1);
	approx(motion.phaseValue("city-hood", "thumbnail", 0.85), 1);
	approx(motion.phaseValue("city-hood", "sample", 0.85), 1);
	// Hood -> home: photo unfolds 10-70%.
	approx(motion.phaseValue("hood-home", "photo", 0.1), 0);
	approx(motion.phaseValue("hood-home", "photo", 0.4), 0.5);
	approx(motion.phaseValue("hood-home", "photo", 0.7), 1);
}

// ---- bearing unwrap at north -----------------------------------------------------------
{
	assert.equal(motion.unwrapNear(10, 350), 370);
	assert.equal(motion.unwrapNear(350, 10), -10);
	assert.equal(motion.unwrapNear(179, -179), -181);
	assert.ok(Math.abs(motion.wrapDegrees(370) - 10) < 1e-9);
}

// ---- interruption / redirect continuity at 10%, 50%, 90% and reverse -------------------
{
	const from = { center: [-87.46, 20.19], zoom: 16.0, pitch: 56, bearing: 350 };
	const to = { center: [-87.465, 20.196], zoom: 16.4, pitch: 56, bearing: 15 };
	const other = { center: [-87.455, 20.185], zoom: 15.8, pitch: 50, bearing: 300 };
	const ms = 850;
	const baseAt = (u) => ({
		center: [from.center[0] + (to.center[0] - from.center[0]) * u, from.center[1] + (to.center[1] - from.center[1]) * u],
		zoom: from.zoom + (to.zoom - from.zoom) * u,
		pitch: from.pitch + (to.pitch - from.pitch) * u,
		bearing: from.bearing + (15 - from.bearing) * u, // passes through north continuously
	});
	for (const fraction of [0.1, 0.5, 0.9]) {
		const check = motion.interruptCheck({ baseAt, ms, atFraction: fraction, to: other, redirectMs: ms });
		assert.ok(check.continuous, `${motion.interruptionCase(fraction)}: position and velocity continuous at the splice`);
		assert.ok(check.posGap < 1e-9, `${motion.interruptionCase(fraction)}: no position snap (${check.posGap})`);
		assert.ok(check.velGap < 1e-6, `${motion.interruptionCase(fraction)}: no velocity gap (${check.velGap})`);
		// Redirect arrives exactly at the new destination, at rest.
		const end = motion.redirectPose({ from: check.live, velocity: other, to: other, ms, u: 1 });
		assert.ok(Math.abs(end.center[0] - other.center[0]) < 1e-12);
		const endVel = motion.redirectVelocity({ from: check.live, velocity: { center: [0, 0], zoom: 0, pitch: 0, bearing: 0 }, to: other, ms, u: 1 });
		assert.ok(Math.abs(endVel.zoom) < 1e-9 && Math.abs(endVel.pitch) < 1e-9);
		// Bearing across north takes the short way (no 350 -> -10 long spin).
		const bearingEnd = motion.redirectPose({ from: { ...check.live, bearing: 350 }, velocity: { center: [0, 0], zoom: 0, pitch: 0, bearing: 0 }, to: { ...other, bearing: 10 }, ms, u: 0.5 });
		assert.ok(bearingEnd.bearing >= 340 && bearingEnd.bearing <= 370 + 20, `bearing unwrapped near north: ${bearingEnd.bearing}`);
	}
	// Reverse at 50%: the redirect leaves in the current velocity direction and returns to the
	// origin without a snap.
	const reverse = motion.interruptCheck({ baseAt, ms, atFraction: 0.5, to: from, redirectMs: ms });
	assert.ok(reverse.continuous);
	assert.ok(reverse.startPose.zoom >= from.zoom && reverse.startPose.zoom <= to.zoom);
	const mid = motion.redirectPose({ from: reverse.live, velocity: reverse.startVelocity, to: from, ms, u: 0.5 });
	assert.ok(Number.isFinite(mid.center[0]) && Number.isFinite(mid.bearing));
}

// ---- corrected continuation keeps endpoints and inherits velocity ----------------------
{
	const baseAt = (u) => ({ center: [u * 0.01, u * 0.01], zoom: 15 + u, pitch: 50 + u * 4, bearing: u * 20 });
	const velocity = { center: [0.004, 0.004], zoom: 0.8, pitch: 1, bearing: 6 };
	const ms = 900;
	const start = motion.correctedPose(baseAt, velocity, ms, 0);
	const end = motion.correctedPose(baseAt, velocity, ms, 1);
	assert.ok(Math.abs(start.center[0] - 0) < 1e-12);
	assert.ok(Math.abs(end.center[0] - 0.01) < 1e-12 && Math.abs(end.zoom - 16) < 1e-12);
	const eps = 1e-4;
	const after = motion.correctedPose(baseAt, velocity, ms, eps);
	const rate = { center: [(after.center[0] - start.center[0]) / eps, (after.center[1] - start.center[1]) / eps], zoom: (after.zoom - start.zoom) / eps, pitch: (after.pitch - start.pitch) / eps, bearing: (after.bearing - start.bearing) / eps };
	assert.ok(Math.abs(rate.zoom - (ms / 1000) * velocity.zoom) < 1e-3, `zoom start derivative inherits live velocity: ${rate.zoom}`);
	assert.ok(Math.abs(rate.center[0] - (ms / 1000) * velocity.center[0]) < 1e-5);
}

// ---- no idle motion: render scheduling is event-driven, no timers here -----------------
{
	assert.equal(motion.progressOf(-10, "hood-home"), 0);
	assert.equal(motion.progressOf(99999, "hood-home"), 1);
	assert.equal(motion.phaseValue("hood-home", "beacon", 0), 0);
}

console.log("test-atlas-focus-motion: all assertions passed");
