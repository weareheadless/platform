/**
 * The opening shot's geometry, with no browser. These are the rules that make it one flight
 * rather than three moves that each come to rest:
 *
 *   - it ends exactly where the page says, at rest;
 *   - nothing in the interior is at rest, and no frame changes the camera faster than a shot
 *     can be followed;
 *   - position and velocity are continuous through every waypoint, so no waypoint is a
 *     destination;
 *   - the first third is a GLIDE (round two): the ground is travelling from the first second,
 *     the pitch stays shallow while it does, and the zoom opens slower at the start than in
 *     the middle, never in a step;
 *   - it actually gets close to the town and spends time there: close zoom, steep pitch, and a
 *     heading sweep long enough to see the blocks from several sides;
 *   - the orbit holds a roughly constant radius, so the town turns under the camera instead of
 *     the camera drifting off it;
 *   - the last third is a CLIMB-OUT (round two): the camera keeps translating over the ground
 *     and keeps turning while the zoom falls, and the widening is what flying away does;
 *   - a neighbourhood chosen early or late inherits position AND velocity.
 *
 *   node scripts/test-atlas-arrival.mjs
 */
import assert from "node:assert/strict";
import {
	DESKTOP_FLIGHT,
	FLIGHT_BEATS,
	FLIGHT_SECONDS,
	PHONE_FLIGHT,
	flightPlan,
	redirectFlight,
	sampleFlight,
} from "../front/src/designs/atlas/lib/arrival.ts";

const from = { center: [-87.54, 20.52], zoom: 9.1, pitch: 0, bearing: 0 };
// The city frame the page rests on, as `landingPose()` names it: the town centre, north-up.
const to = { center: [-87.4664, 20.1977], zoom: 15.35, pitch: 56, bearing: 0 };
const phoneTo = { ...to, zoom: 15.05, pitch: 52 };
const plan = flightPlan(from, to);
const phonePlan = flightPlan(from, phoneTo, PHONE_FLIGHT);
const values = (p) => [...p.center, p.zoom, p.pitch, p.bearing];
const near = (a, b, tolerance, label) =>
	values(a).forEach((v, i) => assert.ok(Math.abs(v - values(b)[i]) < tolerance, `${label}: ${v} != ${values(b)[i]}`));
const metres = (p) => [p.center[0] - to.center[0], p.center[1] - to.center[1]].map((d, i) => d * [98_040, 110_574][i]);
const distance = (p) => Math.hypot(...metres(p));
const ground = (a, b) => Math.hypot(...metres(a).map((v, i) => v - metres(b)[i]));
/** Metres per CSS pixel, so screen motion can be checked without a screen. */
const mpp = (lat, zoom) => (156543.03392 * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom;
/**
 * Where the camera itself is, on the ground, in metres east/north of the town: MapLibre puts
 * the centre at the screen's centre and the camera back along -bearing by the pitched distance.
 * cameraToCentre = 0.5 * height / tan(fov/2) with the default 36.87 degree vertical fov, which
 * is 1.5 * height.
 */
const camera = (p, height) => {
	const pitched = 1.5 * height * mpp(to.center[1], p.zoom) * Math.sin((p.pitch * Math.PI) / 180);
	const b = (p.bearing * Math.PI) / 180;
	const [east, north] = metres(p);
	return {
		east: east - Math.sin(b) * pitched,
		north: north - Math.cos(b) * pitched,
		alt: 1.5 * height * mpp(to.center[1], p.zoom) * Math.cos((p.pitch * Math.PI) / 180),
	};
};
const travel = (knots, a, b, step = 0.1) => {
	let total = 0;
	let last = sampleFlight(knots, a).pose;
	for (let t = a + step; t <= b + 1e-9; t += step) {
		const pose = sampleFlight(knots, t).pose;
		total += ground(last, pose);
		last = pose;
	}
	return total;
};

near(sampleFlight(plan, 0).pose, from, 1e-9, "the shot starts where the map is");
near(sampleFlight(plan, FLIGHT_SECONDS).pose, to, 1e-9, "the shot ends on the named landing");

// Position and velocity are continuous at every interior waypoint.
for (const knot of plan.slice(1, -1)) {
	const before = sampleFlight(plan, knot.at - 1e-6);
	const after = sampleFlight(plan, knot.at + 1e-6);
	near(before.pose, after.pose, 0.0002, `pose through ${knot.at}s`);
	near(before.velocity, after.velocity, 0.01, `velocity through ${knot.at}s`);
}

// Nothing in the interior stands still, and nothing is a plunge. "Still" is measured on every
// channel at once: holding height while the camera circles the town is a beat, not a stop, and
// a shot that only checked zoom would call that beat a failure.
let stillest = Infinity;
let fastest = 0;
let snap = 0;
let steepestRate = 0;
for (let t = 0.15; t < FLIGHT_SECONDS - 0.4; t += 0.05) {
	const a = sampleFlight(plan, t).pose;
	const b = sampleFlight(plan, t + 0.25).pose;
	const moved = Math.max(ground(a, b), Math.abs(b.zoom - a.zoom) * 400, Math.abs(b.bearing - a.bearing) * 60);
	stillest = Math.min(stillest, moved);
	const dz = Math.abs(sampleFlight(plan, t + 0.01).pose.zoom - a.zoom) * 100;
	fastest = Math.max(fastest, dz);
	snap = Math.max(snap, Math.abs(sampleFlight(plan, t + 0.01).pose.bearing - a.bearing) * 100);
	steepestRate = Math.max(steepestRate, Math.abs(sampleFlight(plan, t + 0.01).pose.pitch - a.pitch) * 100);
}
assert.ok(stillest > 4, `no interior stop: the quietest quarter-second still moves ${stillest.toFixed(1)}`);
assert.ok(fastest < 1.05, `no step in the zoom: fastest camera change ${fastest.toFixed(3)} zoom/s`);
assert.ok(snap < 0.2 * 60, `heading turns rather than snaps: at most ${snap.toFixed(2)} deg/s`);
assert.ok(steepestRate < 9, `pitch tips rather than falls: at most ${steepestRate.toFixed(2)} deg/s`);

// ---------------------------------------------------------------------------------------
// A. The first third is a glide, not a drop.
// ---------------------------------------------------------------------------------------

// The ground is travelling from the first second, and it is travelling in every half second
// after it: no window of the shot may be pitch-and-zoom-only over a still centre.
let minimumWindow = Infinity;
let minimumWindowAt = 0;
for (let t = 0; t + 0.5 <= FLIGHT_SECONDS - 0.55; t += 0.5) {
	const moved = ground(sampleFlight(plan, t).pose, sampleFlight(plan, t + 0.5).pose);
	if (moved < minimumWindow) [minimumWindow, minimumWindowAt] = [moved, t];
}
assert.ok(minimumWindow >= 12, `the ground never comes to rest: every half second moves the centre ${minimumWindow.toFixed(1)} m or more (least at ${minimumWindowAt.toFixed(1)}s)`);

// Over the opening five seconds the ground is unmistakably going somewhere.
for (let t = 0; t + 0.5 <= 5.01; t += 0.5) {
	const moved = ground(sampleFlight(plan, t).pose, sampleFlight(plan, t + 0.5).pose);
	assert.ok(moved >= 40, `the glide travels: ${moved.toFixed(0)} m of ground in the half second at ${t.toFixed(1)}s`);
}

// Pitch stays shallow while the ground is rushing, so the opening is translation, not a dive.
let shallow = 0;
for (let t = 0; t <= 4.4; t += 0.1) shallow = Math.max(shallow, sampleFlight(plan, t).pose.pitch);
assert.ok(shallow < 32, `the opening stays shallow: pitch reaches ${shallow.toFixed(1)} deg by 4.4s`);

// The zoom opens steadily, slower at the start than in the middle, and never in a step.
const zoomRate = (a, b) => (sampleFlight(plan, b).pose.zoom - sampleFlight(plan, a).pose.zoom) / (b - a);
const earlyRate = zoomRate(0, 4);
const middleRate = zoomRate(6, 10);
assert.ok(middleRate > earlyRate * 1.25, `the zoom opens faster in the middle (${earlyRate.toFixed(2)} levels/s over 0-4s, ${middleRate.toFixed(2)} over 6-10s)`);
let steepestZoom = 0;
for (let t = 0; t < FLIGHT_SECONDS; t += 0.05) steepestZoom = Math.max(steepestZoom, Math.abs(zoomRate(t, t + 0.05)));
assert.ok(steepestZoom < 1.05, `about a level a second at most: peak ${steepestZoom.toFixed(2)} levels/s`);

// The distance is spent before the view tips into the roofs: by the time the pitch passes 30
// degrees, most of the journey is behind the camera.
let tipped = FLIGHT_SECONDS;
for (let t = 0; t < FLIGHT_SECONDS; t += 0.05) {
	if (sampleFlight(plan, t).pose.pitch > 30) {
		tipped = t;
		break;
	}
}
const behind = 1 - distance(sampleFlight(plan, tipped).pose) / distance(from);
assert.ok(behind >= 0.6, `the ground is covered while the camera is still shallow: ${(behind * 100).toFixed(0)}% of the way by the time the pitch passes 30 deg (${tipped.toFixed(1)}s)`);

// ---------------------------------------------------------------------------------------
// The close pass: unchanged, and still the reason to make the trip.
// ---------------------------------------------------------------------------------------
const [closeFrom, closeTo] = [FLIGHT_BEATS.ring, FLIGHT_BEATS.climb];
const close = [];
for (let t = closeFrom - 0.8; t <= closeTo; t += 0.05) close.push(sampleFlight(plan, t).pose);
const closest = Math.max(...close.map((pose) => pose.zoom));
const steepest = Math.max(...close.map((pose) => pose.pitch));
assert.ok(closest >= DESKTOP_FLIGHT.close.zoom - 0.2, `the camera reaches roof height (z ${closest.toFixed(2)})`);
assert.ok(steepest >= 59.5, `the camera looks down on the roofs (pitch ${steepest.toFixed(1)})`);
const bearings = close.map((pose) => pose.bearing);
const sweep = Math.max(...bearings) - Math.min(...bearings);
assert.ok(sweep >= 27, `the close pass sweeps enough angle to show different sides (${sweep.toFixed(1)} deg)`);
assert.ok(Math.max(...bearings) <= 20 && Math.min(...bearings) >= -20, `the sweep stays inside the baked shade's tolerance (${Math.min(...bearings).toFixed(1)}..${Math.max(...bearings).toFixed(1)})`);

// The orbit turns around a roughly constant radius: that is what makes the town turn under the
// camera rather than the camera sliding over it.
const radii = [];
for (let t = closeFrom; t <= closeTo; t += 0.05) radii.push(distance(sampleFlight(plan, t).pose));
assert.ok(Math.max(...radii) < DESKTOP_FLIGHT.orbit * 1.4, `the orbit stays over the town (${Math.round(Math.max(...radii))} m)`);
assert.ok(Math.max(...radii) / Math.min(...radii) < 1.6, "the orbit holds its radius");

// Approach is an approach: the distance to the town never grows before the orbit.
let lastDistance = distance(from);
for (let t = 0.05; t < closeFrom; t += 0.05) {
	const d = distance(sampleFlight(plan, t).pose);
	assert.ok(d <= lastDistance + 25, `no overshoot and no flying backwards at ${t.toFixed(2)}s (${Math.round(d)} m, was ${Math.round(lastDistance)} m)`);
	lastDistance = d;
}

// ---------------------------------------------------------------------------------------
// B. The last third is a climb-out, not a zoom-out.
// ---------------------------------------------------------------------------------------
const climbStart = FLIGHT_BEATS.climb;
const last = sampleFlight(plan, FLIGHT_SECONDS).pose;
let climbMinimum = Infinity;
for (let t = climbStart; t + 0.5 <= FLIGHT_SECONDS + 1e-9; t += 0.5) {
	const a = sampleFlight(plan, t).pose;
	const b = sampleFlight(plan, t + 0.5).pose;
	const moved = ground(a, b);
	climbMinimum = Math.min(climbMinimum, moved);
	assert.ok(moved >= 25, `the climb-out keeps flying: ${moved.toFixed(0)} m of ground in the half second at ${t.toFixed(1)}s`);
	assert.ok(b.zoom < a.zoom - 0.02, `and the view widens while it flies: zoom ${a.zoom.toFixed(2)} -> ${b.zoom.toFixed(2)} at ${t.toFixed(1)}s`);
}
// In particular, there is no zoom-only interval anywhere in the climb-out: the centre stands
// still and only the lens changes is exactly the motion the owner rejected.
for (let t = climbStart; t < FLIGHT_SECONDS - 0.5; t += 0.1) {
	const a = sampleFlight(plan, t).pose;
	const b = sampleFlight(plan, t + 0.5).pose;
	assert.ok(ground(a, b) >= 25, `nothing widens under a standing centre (${ground(a, b).toFixed(0)} m at ${t.toFixed(1)}s)`);
}
let widest = 0;
for (let t = climbStart; t < FLIGHT_SECONDS - 0.05; t += 0.05) {
	const a = sampleFlight(plan, t).pose;
	const b = sampleFlight(plan, t + 0.05).pose;
	assert.ok(b.zoom <= a.zoom + 1e-6, `the zoom never reopens during the climb-out (at ${t.toFixed(2)}s)`);
	widest = Math.max(widest, a.pitch);
}
assert.ok(sampleFlight(plan, climbStart).pose.zoom - last.zoom >= 0.7, "the climb-out is a real widening");

// The heading keeps turning - a further 27 degrees after the orbit's sweep - and it turns,
// not snaps.
const climbBearings = [];
for (let t = climbStart; t <= FLIGHT_SECONDS; t += 0.05) climbBearings.push(sampleFlight(plan, t).pose.bearing);
const further = Math.max(...climbBearings) - Math.min(...climbBearings);
assert.ok(further >= 25, `the climb-out turns away (a further ${further.toFixed(1)} deg of heading)`);
assert.ok(Math.max(...climbBearings) <= 20 && Math.min(...climbBearings) >= -20, `the whole shot stays inside the baked shade's tolerance (${Math.min(...climbBearings).toFixed(1)}..${Math.max(...climbBearings).toFixed(1)})`);

// It is flying away from the town, not just widening over it: the camera's own ground track
// retreats and climbs the whole way out.
let climbed = true;
let retreated = true;
let wasDistance = Math.hypot(camera(sampleFlight(plan, climbStart).pose, 900).east, camera(sampleFlight(plan, climbStart).pose, 900).north);
let wasAltitude = camera(sampleFlight(plan, climbStart).pose, 900).alt;
for (let t = climbStart + 0.1; t <= FLIGHT_SECONDS + 1e-9; t += 0.1) {
	const here = camera(sampleFlight(plan, t).pose, 900);
	const away = Math.hypot(here.east, here.north);
	if (away < wasDistance) retreated = false;
	if (here.alt < wasAltitude) climbed = false;
	wasDistance = away;
	wasAltitude = here.alt;
}
assert.ok(retreated, "the camera gets further from the town through the whole climb-out");
assert.ok(climbed, "the camera climbs through the whole climb-out");

// An arc, not a radial shrink: the centre covers several times its net displacement.
const climbPath = travel(plan, climbStart, FLIGHT_SECONDS, 0.05);
assert.ok(climbPath > 2.2 * ground(sampleFlight(plan, climbStart).pose, last), `the pull-back is a flight path (${Math.round(climbPath)} m of ground for ${Math.round(ground(sampleFlight(plan, climbStart).pose, last))} m of closing distance)`);

// One gentle deceleration onto the resting frame: the ground speed falls away to nothing, it
// does not stop and then land a second time.
let windDown = true;
let wasSpeed = Infinity;
for (let t = FLIGHT_SECONDS - 1.6; t < FLIGHT_SECONDS - 0.05; t += 0.1) {
	const speed = ground(sampleFlight(plan, t).pose, sampleFlight(plan, t + 0.1).pose) / 0.1;
	if (speed > wasSpeed + 2) windDown = false;
	wasSpeed = speed;
}
assert.ok(windDown, "the climb-out winds down onto the landing without a second move");

// ---------------------------------------------------------------------------------------
// A choice during the shot bends it from where it is and how fast it is going.
// ---------------------------------------------------------------------------------------
for (const at of [2, 7.4, 11, 14.6]) {
	const target = { ...to, center: [-87.462, 20.1986], zoom: 15.2 };
	const redirected = redirectFlight(plan, at, target);
	near(sampleFlight(plan, at).pose, sampleFlight(redirected, at).pose, 1e-9, `redirect position at ${at}s`);
	near(sampleFlight(plan, at).velocity, sampleFlight(redirected, at).velocity, 1e-9, `redirect velocity at ${at}s`);
	near(sampleFlight(redirected, redirected.at(-1).at).pose, target, 1e-9, `redirect landing at ${at}s`);
	assert.ok(redirected.at(-1).at - at >= 4.4, `the late choice still gets an approach (${(redirected.at(-1).at - at).toFixed(1)}s)`);
}

// ---------------------------------------------------------------------------------------
// The phone shot is the same shot, framed for a narrower screen: the same beats, the same
// glide, the same climb-out.
// ---------------------------------------------------------------------------------------
near(sampleFlight(phonePlan, FLIGHT_SECONDS).pose, phoneTo, 1e-9, "the phone lands on its own named frame");
assert.ok(Math.max(...phonePlan.map((knot) => knot.pose.zoom)) < Math.max(...plan.map((knot) => knot.pose.zoom)), "the phone passes a little higher");
{
	const phoneBearings = [];
	for (let t = closeFrom; t <= closeTo; t += 0.05) phoneBearings.push(sampleFlight(phonePlan, t).pose);
	assert.ok(Math.max(...phoneBearings.map((p) => p.pitch)) >= 57, `the phone looks down on the roofs too (pitch ${Math.max(...phoneBearings.map((p) => p.pitch)).toFixed(1)})`);
	assert.ok(Math.max(...phoneBearings.map((p) => p.bearing)) - Math.min(...phoneBearings.map((p) => p.bearing)) >= 27, "the phone's close pass sweeps the same angle");
}
for (let t = 0; t + 0.5 <= 5.01; t += 0.5) {
	const moved = Math.hypot(...metres(sampleFlight(phonePlan, t).pose).map((v, i) => v - metres(sampleFlight(phonePlan, t + 0.5).pose)[i]));
	assert.ok(moved >= 40, `the phone's glide travels too: ${moved.toFixed(0)} m at ${t.toFixed(1)}s`);
}
for (let t = climbStart; t + 0.5 <= FLIGHT_SECONDS + 1e-9; t += 0.5) {
	const a = sampleFlight(phonePlan, t).pose;
	const b = sampleFlight(phonePlan, t + 0.5).pose;
	assert.ok(Math.hypot(...metres(a).map((v, i) => v - metres(b)[i])) >= 25, `the phone's climb-out keeps flying at ${t.toFixed(1)}s`);
	assert.ok(b.zoom < a.zoom, `the phone's view widens while it flies at ${t.toFixed(1)}s`);
}
{
	let shallowPhone = 0;
	for (let t = 0; t <= 4.4; t += 0.1) shallowPhone = Math.max(shallowPhone, sampleFlight(phonePlan, t).pose.pitch);
	assert.ok(shallowPhone < 32, `the phone's opening stays shallow (pitch ${shallowPhone.toFixed(1)} deg by 4.4s)`);
}

console.log(
	`arrival: ${FLIGHT_SECONDS}s - glide in (${earlyRate.toFixed(2)} -> ${middleRate.toFixed(2)} levels/s), roof-height close pass at z${closest.toFixed(2)}/pitch ${steepest.toFixed(0)} sweeping ${sweep.toFixed(0)} deg, climb-out ${Math.round(climbPath)} m of ground turning a further ${further.toFixed(0)} deg`,
);
