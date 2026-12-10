/**
 * The journey's geometry and its rules, with no browser: the path is continuous through every
 * home, a jump is walked at a capped rate, a reversal is the same rule backwards, and the pins
 * only ever show the three homes the journey is between.
 *
 *   node scripts/test-atlas-journey.mjs
 */
import assert from "node:assert/strict";

const journey = await import("../front/src/designs/atlas/lib/journey.ts");
const {
	JOURNEY_HOME_PX,
	JOURNEY_BANK_DEG,
	JOURNEY_LEAD,
	JOURNEY_MAX_RATE,
	JOURNEY_SETTLE,
	JOURNEY_HOLD,
	clampProgress,
	journeyCenter,
	journeyBearing,
	journeyIndex,
	journeyPinScale,
	journeyPinShadow,
	journeyPins,
	journeyPose,
	journeyRise,
	propagate,
	smoothstep,
	wheelTravel,
} = journey;

/** A hood of five homes, in list order — deliberately zigzagging like a real price-sorted list. */
const homes = [
	{ slug: "a", lng: -87.4607, lat: 20.1987 },
	{ slug: "b", lng: -87.4563, lat: 20.2043 },
	{ slug: "c", lng: -87.4641, lat: 20.1937 },
	{ slug: "d", lng: -87.4779, lat: 20.1929 },
	{ slug: "e", lng: -87.4598, lat: 20.2024 },
];
const path = { area: { lng: -87.4619, lat: 20.1986 }, homes };
const framing = { area: { zoom: 15.2, pitch: 54 }, home: { zoom: 16.2, pitch: 56 } };
const ok = (label) => console.log(`ok   ${label}`);

// ---------------------------------------------------------------------------------------
// The path is exact at its control points
// ---------------------------------------------------------------------------------------
{
	const area = journeyCenter(path, -1);
	assert.ok(Math.abs(area[0] - path.area.lng) < 1e-12 && Math.abs(area[1] - path.area.lat) < 1e-12, "path: progress -1 is the area frame exactly");
	for (const [index, home] of homes.entries()) {
		const [lng, lat] = journeyCenter(path, index);
		assert.ok(Math.abs(lng - home.lng) < 1e-9 && Math.abs(lat - home.lat) < 1e-9, `path: progress ${index} is home ${home.slug} exactly`);
	}
	assert.ok(Math.abs(journeyCenter(path, 99)[0] - homes.at(-1).lng) < 1e-9, "path: past the end is the last home, not an extrapolation");
	ok("path: every home is reached exactly, the ends are clamped");
}

// ---------------------------------------------------------------------------------------
// C1 through every home: the tangent does not break where a step used to end
// ---------------------------------------------------------------------------------------
{
	const h = 1e-5;
	const angle = (a, b) => {
		const na = Math.hypot(a[0], a[1]);
		const nb = Math.hypot(b[0], b[1]);
		if (!na || !nb) return 0;
		const cos = (a[0] * b[0] + a[1] * b[1]) / (na * nb);
		return (Math.acos(Math.min(1, Math.max(-1, cos))) * 180) / Math.PI;
	};
	const speeds = [];
	let worstAngle = 0;
	for (const index of [0, 1, 2, 3, 4]) {
		const here = journeyCenter(path, index);
		const left = journeyCenter(path, index - h);
		const right = journeyCenter(path, index + h);
		const slopeLeft = [(here[0] - left[0]) / h, (here[1] - left[1]) / h];
		const slopeRight = [(right[0] - here[0]) / h, (right[1] - here[1]) / h];
		// Direction is what the eye reads: the camera must not turn a corner at a home.
		const turn = angle(slopeLeft, slopeRight);
		worstAngle = Math.max(worstAngle, turn);
		assert.ok(turn < 0.5, `path: home ${index} has one tangent, not a corner (${turn.toFixed(3)}°)`);
		if (Math.hypot(...slopeLeft) > 0 && Math.hypot(...slopeRight) > 0) speeds.push(Math.hypot(...slopeRight) / Math.hypot(...slopeLeft));
	}
	// Progress is one unit per home whatever the distance between them, so the camera's *speed*
	// necessarily differs on either side of a home whose two neighbours are not equally far
	// away. It is bounded here, and a speed change is invisible where a direction change is not.
	for (const ratio of speeds) assert.ok(ratio > 0.2 && ratio < 5, `path: the speed through a home changes by a bounded factor (${ratio.toFixed(2)})`);
	// The whole camera, not only the centre: zoom and pitch have zero slope at a home.
	for (const index of [0, 1, 2, 3, 4]) {
		const left = journeyPose(path, framing, index - h);
		const right = journeyPose(path, framing, index + h);
		assert.ok(Math.abs(right.zoom - left.zoom) / (2 * h) < 0.6, `path: zoom does not kink at home ${index}`);
		assert.ok(Math.abs(right.pitch - left.pitch) / (2 * h) < 0.6, `path: pitch does not kink at home ${index}`);
	}
	// And the camera itself is continuous: a fine walk never jumps. A step of 0.002 of a home
	// may not move the ground more than a few tens of metres, nor change the zoom abruptly.
	let previous = journeyPose(path, framing, -1);
	let largest = 0;
	let largestZoom = 0;
	const metres = (a, b) => Math.hypot((b.center[0] - a.center[0]) * 111320, (b.center[1] - a.center[1]) * 110574);
	for (let p = -1; p <= homes.length - 1; p += 0.002) {
		const pose = journeyPose(path, framing, p);
		largest = Math.max(largest, metres(previous, pose));
		largestZoom = Math.max(largestZoom, Math.abs(pose.zoom - previous.zoom));
		previous = pose;
	}
	assert.ok(largest < 40, `path: no sample-to-sample jump anywhere on the path (${largest.toFixed(1)} m per 0.002 home)`);
	assert.ok(largestZoom < 0.02, `path: and no zoom step (${largestZoom.toFixed(4)})`);
	ok(`path: one tangent through every home (worst ${worstAngle.toFixed(3)}°), no jumps along it`);
}

// ---------------------------------------------------------------------------------------
// Zoom and pitch breathe, and are the right values at the two ends
// ---------------------------------------------------------------------------------------
{
	const area = journeyPose(path, framing, -1);
	assert.equal(area.zoom, framing.area.zoom, "framing: the area frame is the area's own zoom");
	assert.equal(area.pitch, framing.area.pitch, "framing: the area frame is the area's own pitch");
	const home = journeyPose(path, framing, 2);
	assert.equal(home.zoom, framing.home.zoom, "framing: a home is framed at the home zoom");
	assert.equal(home.pitch, framing.home.pitch, "framing: a home is framed at the home pitch");
	const between = journeyPose(path, framing, 2.5);
	assert.ok(between.zoom < home.zoom, `framing: the midpoint is wider than the home (${between.zoom.toFixed(2)} < ${home.zoom})`);
	assert.ok(between.pitch < home.pitch, "framing: the midpoint is flatter than the home");
	assert.ok(Math.abs(home.bearing) < 1e-9, "framing: a home is north-up");
	ok("framing: wide between homes, close and steep at each one");
}

// ---------------------------------------------------------------------------------------
// The camera banks with the path between homes, but always settles north-up to read.
// Map bearing follows the signed path turn: right-hand (clockwise) turns bank positive.
// ---------------------------------------------------------------------------------------
{
	let maxBearing = 0;
	let maxStep = 0;
	let maxPerFrame = 0;
	let previous = journeyBearing(path, -1);
	for (let p = -0.999; p <= homes.length - 1; p += 0.001) {
		const bearing = journeyBearing(path, p);
		maxBearing = Math.max(maxBearing, Math.abs(bearing));
		assert.ok(Math.abs(bearing) <= JOURNEY_BANK_DEG + 1e-9, "bearing: capped");
		const delta = Math.abs(bearing - previous);
		maxStep = Math.max(maxStep, delta);
		maxPerFrame = Math.max(maxPerFrame, delta * 0.0367 / 0.001);
		assert.ok(delta < 5, `bearing: no jump (${delta.toFixed(3)}°)`);
		previous = bearing;
	}
	for (let i = 0; i < homes.length; i += 1) {
		assert.ok(Math.abs(journeyBearing(path, i)) < 1e-9, `bearing: home ${i} north-up`);
	}
	assert.ok(maxPerFrame <= 2, `bearing: no flicker (${maxPerFrame.toFixed(3)}° per frame)`);
	// The ends of the path have no ground on one side of the heading chord: the bank is zero there.
	assert.ok(Math.abs(journeyBearing(path, 0.01)) < 0.6 && Math.abs(journeyBearing(path, homes.length - 1.01)) < 0.6, "bearing: fades out at the ends");
	const straight = { area: { lng: 0, lat: 0 }, homes: [1, 0, 2, 0, 3, 0].map((lng) => ({ lng, lat: 0 })) };
	let straightMax = 0;
	for (let p = 0.6; p <= straight.homes.length - 1.6; p += 0.01) straightMax = Math.max(straightMax, Math.abs(journeyBearing(straight, p)));
	assert.ok(straightMax < 0.5, `bearing: straight route stays level (${straightMax.toFixed(3)}°)`);
	// The sign is the path's: a clockwise turn (compass heading rising) banks positive, so the
	// map rotates with the bird. Two purpose-built L paths, the same length of each leg.
	const at = (lng, lat, slug) => ({ slug, lng, lat });
	const northThenEast = { area: at(-87.46, 20.19, "a"), homes: [at(-87.46, 20.19, "p0"), at(-87.46, 20.1906, "p1"), at(-87.4594, 20.1906, "p2"), at(-87.4588, 20.1906, "p3")] };
	const eastThenNorth = { area: at(-87.46, 20.19, "a"), homes: [at(-87.46, 20.19, "p0"), at(-87.4594, 20.19, "p1"), at(-87.4594, 20.1906, "p2"), at(-87.4594, 20.1912, "p3")] };
	const right = journeyBearing(northThenEast, 1.5);
	const left = journeyBearing(eastThenNorth, 1.5);
	assert.ok(Math.abs(right) > 3, `bearing: a right turn banks (${right.toFixed(2)}°)`);
	assert.ok(Math.abs(left) > 3, `bearing: a left turn banks (${left.toFixed(2)}°)`);
	assert.ok(Math.sign(right) === -Math.sign(left), "bearing: the two turns bank opposite ways");
	// The leg from the area frame into the first home turns like any other: it must bank, and it
	// must leave the area frame and arrive at the home north-up.
	const approach = { area: at(-87.46, 20.19, "a"), homes: [at(-87.4594, 20.19, "p0"), at(-87.4588, 20.1906, "p1")] };
	assert.ok(Math.abs(journeyBearing(approach, -1)) < 1e-9, "bearing: the area frame is north-up");
	assert.ok(Math.abs(journeyBearing(approach, 0)) < 1e-9, "bearing: the first home is north-up");
	assert.ok(Math.abs(journeyBearing(approach, -0.55)) > 1, `bearing: the approach into the first home banks (${journeyBearing(approach, -0.55).toFixed(2)}°)`);
	ok(`bearing: cap ${JOURNEY_BANK_DEG}°, max ${maxBearing.toFixed(2)}°, step ${maxStep.toFixed(3)}°/0.001, frame ${maxPerFrame.toFixed(3)}°`);
}

// ---------------------------------------------------------------------------------------
// Progress, the record and the pins agree on which home is current
// ---------------------------------------------------------------------------------------
{
	assert.equal(journeyIndex(path, -1), -1, "index: the area frame is not a home");
	assert.equal(journeyIndex(path, -JOURNEY_LEAD), 0, "index: the first home opens as its pin starts to rise");
	assert.equal(journeyIndex(path, -JOURNEY_LEAD - 0.01), -1, "index: nothing is open before the pin rises");
	assert.equal(journeyIndex(path, 0), 0, "index: at home 0");
	assert.equal(journeyIndex(path, 1.49), 1, "index: nearest home while approaching");
	assert.equal(journeyIndex(path, 1.51), 2, "index: nearest home after the midpoint");
	assert.equal(journeyIndex(path, 99), homes.length - 1, "index: clamped at the last home");
	assert.equal(journeyIndex(null, 0), -1, "index: no path, no home");

	assert.equal(journeyRise(0, 0), 1, "rise: the current home's pin is fully up");
	assert.equal(journeyRise(0, 1), 0, "rise: a home a lead away is not shown");
	assert.ok(journeyRise(0, 1, 1.2) > 0, "rise: a wider lead shows a home further away");
	assert.equal(journeyRise(0.15, 0), 1, "rise: it holds near its own home, so a small pause keeps the pin up");
	assert.equal(journeyRise(-0.15, 0), 1, "rise: holding is symmetric");
	assert.ok(Math.abs(journeyRise((JOURNEY_HOLD + JOURNEY_LEAD) / 2, 0) - 0.5) < 1e-12, "rise: the middle of the descent is half");
	assert.ok(journeyPinScale(0) < 0.05, "pin: starts at nothing");
	assert.ok(Math.max(...Array.from({ length: 21 }, (_, i) => journeyPinScale(i / 20))) > 1, "pin: overshoots as it rises");
	assert.ok(Math.abs(journeyPinScale(1) - 1) < 1e-9, "pin: settles at its own size");
	assert.equal(journeyPinShadow(0), 0, "pin: no shadow before it is up");
	assert.ok(journeyPinShadow(1) > 0, "pin: a contact shadow when it stands");
	ok("rise: the pin starts from nothing, overshoots and stands at exactly its size");
}

// ---------------------------------------------------------------------------------------
// At most three pins, and the incoming one starts before the outgoing one is gone
// ---------------------------------------------------------------------------------------
{
	let most = 0;
	let handover = 0;
	for (let p = -1; p <= homes.length - 1; p += 0.005) {
		const pins = journeyPins(path, p);
		most = Math.max(most, pins.length);
		if (pins.length === 2) handover += 1;
		assert.ok(pins.filter((pin) => pin.active).length <= 1, "pins: never two active pins");
		if (p > -JOURNEY_LEAD) assert.equal(pins.filter((pin) => pin.active).length, 1, "pins: the coral pin is always the home the record names");
		for (const pin of pins) assert.ok(pin.rise > 0 && pin.rise <= 1, "pins: a shown pin is rising or up, never half-invented");
	}
	assert.ok(most <= 3, `pins: at most three animated at once (${most})`);
	assert.ok(handover > 60, `pins: a long hand-over between homes (${handover} samples with two pins)`);
	for (const index of [0, 1, 2, 3, 4]) assert.equal(journeyPins(path, index).length, 1, `pins: a home at rest has exactly one pin (${index})`);
	ok("pins: three at most, and the next arrives before the last leaves");
}

// ---------------------------------------------------------------------------------------
// Scroll: distance, seconds per home, and a hood's journey length
// ---------------------------------------------------------------------------------------
{
	assert.equal(wheelTravel(JOURNEY_HOME_PX, 0, 1000), 1, "wheel: one home is one home of pixels");
	assert.equal(wheelTravel(JOURNEY_HOME_PX / 2, 0, 1000), 0.5, "wheel: half is half");
	assert.equal(wheelTravel(-JOURNEY_HOME_PX, 0, 1000), -1, "wheel: backwards is backwards");
	assert.equal(wheelTravel(40, 1, 1000), wheelTravel(640, 0, 1000), "wheel: a line-mode delta is scaled by the line height");
	assert.equal(wheelTravel(1, 2, 900), wheelTravel(900, 0, 900), "wheel: a page-mode delta is a viewport");

	// A normal, unhurried wheel: 500 px/s. The brief asks for 2–2.5 s of screen travel per home.
	const perHome = JOURNEY_HOME_PX / 500;
	assert.ok(perHome >= 2 && perHome <= 2.5, `wheel: ${perHome.toFixed(2)} s of scrolling per home at 500 px/s`);
	// A 22-home neighbourhood is a genuine journey, not a flick through a carousel.
	const seconds = 22 * perHome;
	assert.ok(seconds >= 40 && seconds <= 60, `wheel: a 22-home hood is ${seconds.toFixed(0)} s of travel`);

	// Simulate a real scroll: 500 px/s in 8 px events at 60 Hz, and check the camera follows.
	let p = -1;
	let goal = -1;
	let elapsed = 0;
	const dt = 1 / 60;
	const homes_ = 22;
	for (let i = 0; i < 60 * 3; i += 1) {
		goal = clampProgress({ area: path.area, homes: Array.from({ length: homes_ }, (_, k) => ({ slug: `h${k}`, lng: -87.46 + k * 0.0006, lat: 20.19 + k * 0.0004 })) }, goal + wheelTravel(8.333, 0, 900));
		p = propagate(p, goal, dt);
		elapsed += dt;
	}
	// Three seconds at 500 px/s is 1500 px: 1.3 homes of scroll, and the camera is within a
	// small margin of that (the follow lags by its time constant, never by a segment).
	assert.ok(goal - p < 0.06, `follow: the camera keeps up with a steady scroll (gap ${(goal - p).toFixed(3)} homes)`);
	assert.ok(p > 0.2 && p < 1.4, `follow: three seconds of scrolling is a little over one home (${p.toFixed(2)})`);
	ok("scroll: 2.2 s per home at a normal rate, 48 s for a 22-home hood");
}

// ---------------------------------------------------------------------------------------
// A jump is walked at a capped speed; a reversal is the same rule backwards
// ---------------------------------------------------------------------------------------
{
	const dt = 1 / 60;
	let p = 0;
	const goal = 8;
	let seconds = 0;
	let previous = p;
	let largest = 0;
	while (p !== goal && seconds < 30) {
		p = propagate(p, goal, dt);
		if (Math.abs(goal - p) < JOURNEY_SETTLE) p = goal;
		largest = Math.max(largest, Math.abs(p - previous));
		previous = p;
		seconds += dt;
	}
	assert.equal(p, goal, "jump: it arrives");
	assert.ok(largest <= JOURNEY_MAX_RATE * dt + 1e-9, `jump: no step exceeds the cap (${largest.toFixed(4)} homes per frame)`);
	assert.ok(seconds >= 8 / JOURNEY_MAX_RATE - 0.05, `jump: eight homes take ${seconds.toFixed(2)} s, not a cut`);
	assert.ok(seconds <= 8 / JOURNEY_MAX_RATE + 1, "jump: and no longer than the cap requires");

	// Reversing at the same rate: the target moves back, the camera follows back.
	let forward = 0;
	for (let i = 0; i < 120; i += 1) forward = propagate(forward, 2, dt);
	assert.ok(forward > 1.5, "reverse: forward first");
	let back = forward;
	for (let i = 0; i < 120; i += 1) back = propagate(back, 0, dt);
	assert.ok(back < forward, "reverse: reversing the target reverses the travel");
	assert.ok(back >= 0, "reverse: and it never overshoots its target");

	assert.equal(propagate(1, 5, 0), 1, "loop: no time, no movement");
	const capped = propagate(0, 5, 0.1);
	assert.ok(Math.abs(capped - 0) <= JOURNEY_MAX_RATE * 0.1 + 1e-9, "loop: the first frame already obeys the cap");
	ok(`jump: ${seconds.toFixed(2)} s for eight homes at ${JOURNEY_MAX_RATE} homes/s, no cut`);
}

// ---------------------------------------------------------------------------------------
// The wheel's own arithmetic and the smoothstep it is built on
// ---------------------------------------------------------------------------------------
{
	assert.equal(smoothstep(0), 0, "smoothstep: 0 at 0");
	assert.equal(smoothstep(1), 1, "smoothstep: 1 at 1");
	assert.ok(Math.abs(smoothstep(0.5) - 0.5) < 1e-12, "smoothstep: symmetric");
	assert.ok(smoothstep(0.25) < 0.25, "smoothstep: slow at the start, by design");
	assert.equal(clampProgress(path, -4), -1, "clamp: not before the area frame");
	assert.equal(clampProgress(path, 99), homes.length - 1, "clamp: not past the last home");
	assert.equal(clampProgress(null, 0), -1, "clamp: no path, no journey");
	ok("smoothstep and clamping: the journey cannot leave its own path");
}

console.log("\n22 journey checks passed");
