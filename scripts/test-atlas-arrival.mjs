/**
 * The opening shot's geometry, with no browser. These are the rules that make it
 * one flight rather than three moves that each come to rest:
 *
 *   - it ends exactly where the page says, at rest;
 *   - nothing in the interior is at rest, and no frame changes the camera faster
 *     than a shot can be followed;
 *   - position and velocity are continuous through every waypoint, so no waypoint
 *     is a destination;
 *   - it actually gets close to the town and spends time there: close zoom, steep
 *     pitch, and a heading sweep long enough to see the blocks from several sides;
 *   - the orbit holds a roughly constant radius, so the town turns under the
 *     camera instead of the camera drifting off it;
 *   - a neighbourhood chosen early or late inherits position AND velocity.
 *
 *   node scripts/test-atlas-arrival.mjs
 */
import assert from "node:assert/strict";
import {
	DESKTOP_FLIGHT,
	FLIGHT_SECONDS,
	flightPlan,
	redirectFlight,
	sampleFlight,
} from "../front/src/designs/atlas/lib/arrival.ts";

const from = { center: [-87.54, 20.52], zoom: 9.1, pitch: 0, bearing: 0 };
const to = { center: [-87.4515, 20.1977], zoom: 15.35, pitch: 56, bearing: 0 };
const plan = flightPlan(from, to);
const values = (p) => [...p.center, p.zoom, p.pitch, p.bearing];
const near = (a, b, tolerance, label) =>
	values(a).forEach((v, i) => assert.ok(Math.abs(v - values(b)[i]) < tolerance, `${label}: ${v} != ${values(b)[i]}`));
const metres = (p) => {
	const mLng = 111320 * Math.cos((to.center[1] * Math.PI) / 180);
	return [p.center[0] - to.center[0], p.center[1] - to.center[1]].map((d, i) => d * [mLng, 110574][i]);
};
const distance = (p) => Math.hypot(...metres(p));

near(sampleFlight(plan, 0).pose, from, 1e-9, "the shot starts where the map is");
near(sampleFlight(plan, FLIGHT_SECONDS).pose, to, 1e-9, "the shot ends on the named landing");

// Position and velocity are continuous at every interior waypoint.
for (const knot of plan.slice(1, -1)) {
	const before = sampleFlight(plan, knot.at - 1e-5);
	const after = sampleFlight(plan, knot.at + 1e-5);
	near(before.pose, after.pose, 0.0002, `pose through ${knot.at}s`);
	near(before.velocity, after.velocity, 0.01, `velocity through ${knot.at}s`);
}

// Nothing in the interior stands still, and nothing is a plunge. "Still" is measured on
// every channel at once: holding height while the camera circles the town is a beat, not a
// stop, and a shot that only checked zoom would call that beat a failure.
let stillest = Infinity;
let fastest = 0;
let snap = 0;
for (let t = 0.15; t < FLIGHT_SECONDS - 0.4; t += 0.05) {
	const a = sampleFlight(plan, t).pose;
	const b = sampleFlight(plan, t + 0.25).pose;
	const ground = Math.hypot(...metres(a).map((v, i) => v - metres(b)[i]));
	const motion = Math.max(ground, Math.abs(b.zoom - a.zoom) * 400, Math.abs(b.bearing - a.bearing) * 60);
	stillest = Math.min(stillest, motion);
	const dz = Math.abs(sampleFlight(plan, t + 0.01).pose.zoom - a.zoom) * 100;
	fastest = Math.max(fastest, dz);
	snap = Math.max(snap, Math.abs(sampleFlight(plan, t + 0.01).pose.bearing - a.bearing) * 100);
}
assert.ok(stillest > 4, `no interior stop: the quietest quarter-second still moves ${stillest.toFixed(1)}`);
assert.ok(fastest < 1.35, `no plunge: fastest camera change ${fastest.toFixed(3)} zoom/s`);
assert.ok(snap < 0.2 * 60, `heading turns rather than snaps: at most ${snap.toFixed(2)} deg/s (${(snap / 60).toFixed(3)} deg per frame)`);

// It comes close, stays close, and the same blocks are seen from several sides.
const closeWindow = plan.slice(3, 6).map((knot) => knot.at);
const [closeFrom, closeTo] = [closeWindow.at(0), closeWindow.at(-1)];
const close = [];
for (let t = closeFrom - 0.8; t <= closeTo; t += 0.05) close.push(sampleFlight(plan, t).pose);
const closest = Math.max(...close.map((pose) => pose.zoom));
const steepest = Math.max(...close.map((pose) => pose.pitch));
assert.ok(closest >= DESKTOP_FLIGHT.close.zoom - 0.2, `the camera reaches roof height (z ${closest.toFixed(2)})`);
assert.ok(steepest >= 59.5, `the camera looks down on the roofs (pitch ${steepest.toFixed(1)})`);
const bearings = close.map((pose) => pose.bearing);
const sweep = Math.max(...bearings) - Math.min(...bearings);
assert.ok(sweep >= 25, `the close pass sweeps enough angle to show different sides (${sweep.toFixed(1)} deg)`);
assert.ok(Math.max(...bearings) <= 20 && Math.min(...bearings) >= -20, `the sweep stays inside the baked shade's tolerance (${Math.min(...bearings).toFixed(1)}..${Math.max(...bearings).toFixed(1)})`);

// The orbit turns around a roughly constant radius: that is what makes the town turn
// under the camera rather than the camera sliding over it.
const radii = [];
for (let t = closeFrom; t <= closeTo; t += 0.05) radii.push(distance(sampleFlight(plan, t).pose));
assert.ok(Math.max(...radii) < DESKTOP_FLIGHT.orbit * 1.4, `the orbit stays over the town (${Math.round(Math.max(...radii))} m)`);
assert.ok(Math.max(...radii) / Math.min(...radii) < 1.6, "the orbit holds its radius");

// Approach is an approach: the distance to the town never grows before the orbit.
let lastDistance = distance(from);
for (let t = 0.01; t < closeFrom; t += 0.01) {
	const d = distance(sampleFlight(plan, t).pose);
	assert.ok(d <= lastDistance + 25, `no overshoot and no flying backwards at ${t.toFixed(2)}s (${Math.round(d)} m, was ${Math.round(lastDistance)} m)`);
	lastDistance = d;
}

// A choice during the shot bends it from where it is and how fast it is going.
for (const at of [2, 7.4, 11, 14.6]) {
	const target = { ...to, center: [-87.462, 20.1986], zoom: 15.2 };
	const redirected = redirectFlight(plan, at, target);
	near(sampleFlight(plan, at).pose, sampleFlight(redirected, at).pose, 1e-9, `redirect position at ${at}s`);
	near(sampleFlight(plan, at).velocity, sampleFlight(redirected, at).velocity, 1e-9, `redirect velocity at ${at}s`);
	near(sampleFlight(redirected, redirected.at(-1).at).pose, target, 1e-9, `redirect landing at ${at}s`);
	assert.ok(redirected.at(-1).at - at >= 4.4, `the late choice still gets an approach (${(redirected.at(-1).at - at).toFixed(1)}s)`);
}

// The phone shot is the same shot, framed for a narrower screen.
const phone = flightPlan(from, to, { close: { zoom: 15.95, pitch: 58 }, orbit: 340, entry: 2600 });
assert.ok(Math.max(...phone.map((knot) => knot.pose.zoom)) < Math.max(...plan.map((knot) => knot.pose.zoom)), "the phone passes a little higher");
console.log("arrival: one continuous shot - roof-height close pass, orbit over the town, C1 redirects");
