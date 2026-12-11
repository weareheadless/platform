/**
 * The journey's geometry and its rules, with no browser.
 *
 * The original checks are all still here: the path is continuous through every home, zoom and
 * pitch breathe and are flat at each home, a jump is walked at a capped rate, a reversal is the
 * same rule backwards, and the pins only ever show the three homes the journey is between.
 *
 * Three things are new, and they are the owner's second note:
 *
 *   A. the tour is geographic — nearest neighbour from the chosen (or first mapped) home, so
 *      consecutive steps are neighbours on the ground, not the list's price order;
 *   B. a choice is one direct flight — one curved leg, one pin, never the walk through the
 *      homes in between;
 *   C. the walk is slow and looks along its own leg — 1600 px per home, 0.7 homes/s at most,
 *      the heading changing at every home and aligned with the leg mid-way.
 *
 *   node scripts/test-atlas-journey.mjs
 */
import rawAssert from "node:assert/strict";

let assertions = 0;
const assert = new Proxy(rawAssert, {
	get(target, property) {
		const value = target[property];
		if (typeof value !== "function") return value;
		return (...args) => {
			assertions += 1;
			return value.apply(target, args);
		};
	},
});

const journey = await import("../front/src/designs/atlas/lib/journey.ts");
const {
	JOURNEY_ARC_BOW,
	JOURNEY_HOME_PX,
	JOURNEY_TOUR_TURN_CAP,
	JOURNEY_LEAD,
	JOURNEY_MAX_RATE,
	JOURNEY_SETTLE,
	JOURNEY_HOLD,
	clampProgress,
	flightBow,
	flightPins,
	flightPose,
	groundBearing,
	groundMetres,
	indexOfSlug,
	journeyBearing,
	journeyCenter,
	journeyIndex,
	journeyPinScale,
	journeyPinShadow,
	journeyPins,
	journeyPose,
	journeyRise,
	WALK_HOME_LIFT,
	WALK_LEG_LIFT,
	nearestNeighbourTour,
	planFlight,
	propagate,
	spatialTour,
	smoothstep,
	tourSlugs,
	wheelTravel,
	wrapDegrees,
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

/**
 * Aldea Zama as the live page lists it: 22 rows, 17 with a published pin, in price/newest
 * order. The fixture is the list's order on purpose — that is the order the old walk followed —
 * and the area's own centroid is the frame the neighbourhood is entered from.
 */
const area = { lng: -87.46194712352943, lat: 20.19861418235294 };
const zamaHomes = [
	{ slug: "the-curve", lng: -87.4607556, lat: 20.1987242 },
	{ slug: "santos", lng: -87.4563753, lat: 20.2043831 },
	{ slug: "muwan", lng: -87.4601411, lat: 20.1937468 },
	{ slug: "mareah", lng: -87.464409, lat: 20.195415 },
	{ slug: "mar-y-miel", lng: -87.4526963, lat: 20.2002629 },
	{ slug: "magnolia", lng: -87.4779226, lat: 20.1929216 },
	{ slug: "itza-selva-2", lng: -87.4643129, lat: 20.1989981 },
	{ slug: "hermitage-keej-tulum", lng: -87.4582046, lat: 20.1990748 },
	{ slug: "distrito-arte", lng: -87.4603495, lat: 20.203984 },
	{ slug: "dejavu", lng: -87.4539724, lat: 20.1999609 },
	{ slug: "cheen-luum", lng: -87.4536225, lat: 20.2030476 },
	{ slug: "casa-libre-airena", lng: -87.4575334, lat: 20.2036124 },
	{ slug: "casa-chichil", lng: -87.4585252, lat: 20.1983293 },
	{ slug: "bodhi", lng: -87.4736212, lat: 20.1882961 },
	{ slug: "baktun", lng: -87.4598217, lat: 20.2024504 },
	{ slug: "ardeh", lng: -87.4634688, lat: 20.2010537 },
	{ slug: "adhonai", lng: -87.477369, lat: 20.1921802 },
];
const zamaPath = { area, homes: spatialTour(area, zamaHomes) };
const sumLegs = (points) => points.slice(1).reduce((total, point, index) => total + groundMetres(points[index], point), 0);
const listTotal = sumLegs([area, ...zamaHomes]);
const tourTotal = sumLegs([area, ...zamaPath.homes]);
const angleBetween = (a, b) => {
	const na = Math.hypot(a[0], a[1]);
	const nb = Math.hypot(b[0], b[1]);
	if (!na || !nb) return 0;
	const cos = (a[0] * b[0] + a[1] * b[1]) / (na * nb);
	return (Math.acos(Math.min(1, Math.max(-1, cos))) * 180) / Math.PI;
};

// ---------------------------------------------------------------------------------------
// The path is exact at its control points
// ---------------------------------------------------------------------------------------
{
	const start = journeyCenter(path, -1);
	assert.ok(Math.abs(start[0] - path.area.lng) < 1e-12 && Math.abs(start[1] - path.area.lat) < 1e-12, "path: progress -1 is the area frame exactly");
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
	const speeds = [];
	let worstAngle = 0;
	for (const index of [0, 1, 2, 3, 4]) {
		const here = journeyCenter(path, index);
		const left = journeyCenter(path, index - h);
		const right = journeyCenter(path, index + h);
		const slopeLeft = [(here[0] - left[0]) / h, (here[1] - left[1]) / h];
		const slopeRight = [(right[0] - here[0]) / h, (right[1] - here[1]) / h];
		// Direction is what the eye reads: the camera must not turn a corner at a home.
		const turn = angleBetween(slopeLeft, slopeRight);
		worstAngle = Math.max(worstAngle, turn);
		assert.ok(turn < 0.5, `path: home ${index} has one tangent, not a corner (${turn.toFixed(3)}°)`);
		if (Math.hypot(...slopeLeft) > 0 && Math.hypot(...slopeRight) > 0) speeds.push(Math.hypot(...slopeRight) / Math.hypot(...slopeLeft));
	}
	// Progress is one unit per home whatever the distance between them, so the camera's *speed*
	// necessarily differs on either side of a home whose two neighbours are not equally far
	// away. It is bounded here, and a speed change is invisible where a direction change is not.
	for (const ratio of speeds) assert.ok(ratio > 0.2 && ratio < 5, `path: the speed through a home changes by a bounded factor (${ratio.toFixed(2)})`);
	// The whole camera, not only the centre: zoom and pitch have zero slope at a home.
	for (const route of [path, zamaPath]) {
		for (let index = 0; index < route.homes.length; index += 1) {
			const left = journeyPose(route, framing, index - h);
			const right = journeyPose(route, framing, index + h);
			assert.ok(Math.abs(right.zoom - left.zoom) / (2 * h) < 0.6, `path: zoom does not kink at home ${index} of ${route.homes.length}`);
			assert.ok(Math.abs(right.pitch - left.pitch) / (2 * h) < 0.6, `path: pitch does not kink at home ${index} of ${route.homes.length}`);
		}
	}
	// And the camera itself is continuous: a fine walk never jumps. A step of 0.002 of a home
	// may not move the ground more than a few tens of metres, nor change the zoom abruptly.
	for (const route of [path, zamaPath]) {
		let previous = journeyPose(route, framing, -1);
		let largest = 0;
		let largestZoom = 0;
		const metres = (a, b) => Math.hypot((b.center[0] - a.center[0]) * 111320, (b.center[1] - a.center[1]) * 110574);
		for (let p = -1; p <= route.homes.length - 1; p += 0.002) {
			const pose = journeyPose(route, framing, p);
			largest = Math.max(largest, metres(previous, pose));
			largestZoom = Math.max(largestZoom, Math.abs(pose.zoom - previous.zoom));
			previous = pose;
		}
		assert.ok(largest < 60, `path: no sample-to-sample jump anywhere on the path (${largest.toFixed(1)} m per 0.002 home)`);
		assert.ok(largestZoom < 0.02, `path: and no zoom step (${largestZoom.toFixed(4)})`);
	}
	// The bearing is part of the camera: it has one value and one slope at every home, and no
	// step anywhere on the walk.
	for (const route of [path, zamaPath]) {
		const step = 1e-4;
		for (let index = 0; index < route.homes.length; index += 1) {
			const left = journeyBearing(route, index - step);
			const right = journeyBearing(route, index + step);
			assert.ok(Math.abs(wrapDegrees(right - left)) < 0.05, `bearing: home ${index} of ${route.homes.length} is one heading, not a corner (${Math.abs(wrapDegrees(right - left)).toFixed(4)}°)`);
		}
		let previous = journeyBearing(route, -1);
		let largest = 0;
		for (let p = -1; p <= route.homes.length - 1; p += 0.0005) {
			const bearing = journeyBearing(route, Math.min(p, route.homes.length - 1));
			largest = Math.max(largest, Math.abs(wrapDegrees(bearing - previous)));
			previous = bearing;
		}
		assert.ok(largest < 1.2, `bearing: no heading jumps along the walk (${largest.toFixed(3)}° per 0.0005 home)`);
	}
	ok(`path: one tangent and one heading through every home (worst ${worstAngle.toFixed(3)}°), no jumps along it`);
}

// ---------------------------------------------------------------------------------------
// Zoom and pitch breathe, and are the right values at the two ends
// ---------------------------------------------------------------------------------------
{
	// The tilt band, in the page's own framing plus the walk's lift. MapLibre's pitch is the
	// tilt away from straight down, so the walk's mid-leg is the *more open* frame and a home
	// is the steeper one: the band deliberately inverts the old "flatter between homes" rule.
	const at = journeyPose(path, framing, -1);
	assert.equal(at.zoom, framing.area.zoom, "framing: the area frame is the area's own zoom");
	assert.equal(at.pitch, framing.area.pitch, "framing: the area frame keeps the pitch the page and the film end on");
	const home = journeyPose(path, framing, 2);
	assert.equal(home.zoom, framing.home.zoom, "framing: a home is framed at the home zoom");
	assert.equal(home.pitch, framing.home.pitch + WALK_HOME_LIFT, "framing: a home sits on the lifted band");
	const between = journeyPose(path, framing, 2.5);
	assert.equal(between.pitch, framing.area.pitch - 4 + WALK_LEG_LIFT, "framing: the mid-leg is the lift's full transit angle");
	assert.ok(between.zoom < home.zoom, `framing: the midpoint is wider than the home (${between.zoom.toFixed(2)} < ${home.zoom})`);
	assert.ok(between.pitch > home.pitch, "framing: the midpoint opens out past the home frame, not flatter");
	// The horizon, as a fraction of the viewport from the top: 0.5 - 1.5 / tan(pitch) for this
	// page's 36.87 deg field of view. Above 1 it is off the top of the frame - the defect.
	const horizon = (pitch) => 0.5 - 1.5 / Math.tan((pitch * Math.PI) / 180);
	assert.ok(horizon(between.pitch) > 0.12 && horizon(between.pitch) < 0.3, `framing: the horizon is in the mid-leg frame (${(horizon(between.pitch) * 100).toFixed(0)}% from the top)`);
	assert.ok(horizon(home.pitch) > -0.06 && horizon(home.pitch) < 0.05, `framing: the horizon touches the top of a home's frame (${(horizon(home.pitch) * 100).toFixed(0)}% from the top)`);
	// The hand-over: the walk rests exactly where a click flight lands, or the camera jumps.
	const landed = journeyPose(path, framing, 3);
	assert.equal(landed.pitch, planFlight(landed, { index: 3, lng: path.homes[2].lng, lat: path.homes[2].lat, bearing: 0 }, framing).toFraming.pitch, "framing: a click lands on the walk's own home pitch");
	assert.equal(at.bearing, 0, "framing: the area frame itself is north-up, so the area's opening is untouched");
	ok("framing: wide and open between homes, close and steep at each one");
}

// ---------------------------------------------------------------------------------------
// A. The walk is geographic, and no home doubles back
// ---------------------------------------------------------------------------------------
{
	const seed = nearestNeighbourTour(area, zamaHomes);
	assert.equal(seed.length, zamaHomes.length, "tour: every mapped home is on the seed");
	assert.deepEqual([...seed.map((home) => home.slug)].sort(), zamaHomes.map((home) => home.slug).sort(), "tour: and no home that is not mapped");
	assert.equal(seed[0].slug, zamaHomes[0].slug, "tour: the first row with a pin is the seed");
	for (let index = 1; index < seed.length; index += 1) {
		const at = seed[index - 1];
		const here = seed[index];
		const unvisited = seed.slice(index);
		const nearest = Math.min(...unvisited.map((home) => groundMetres(at, home)));
		assert.ok(Math.abs(groundMetres(at, here) - nearest) < 1e-9, `tour: seed step ${index} (${here.slug}) is the nearest of ${unvisited.length} unvisited homes`);
	}
	const seedTotal = sumLegs([area, ...seed]);
	assert.ok(seedTotal < listTotal * 0.5, `tour: the seed is already far shorter than the list (${Math.round(seedTotal)} m vs ${Math.round(listTotal)} m)`);
	// The refined tour is the same homes, seeded by the same first home, no doubling back, and
	// shorter than the seed.
	assert.equal(zamaPath.homes[0].slug, seed[0].slug, "tour: 2-opt keeps the seed's first home");
	assert.deepEqual([...tourSlugs(zamaPath)].sort(), zamaHomes.map((home) => home.slug).sort(), "tour: 2-opt only reorders, it never drops");
	const turns = zamaPath.homes.slice(1, -1).map((home, index) => Math.abs(wrapDegrees(groundBearing(zamaPath.homes[index], home) - groundBearing(home, zamaPath.homes[index + 2]))));
	const worstTurn = Math.max(...turns);
	assert.ok(worstTurn <= JOURNEY_TOUR_TURN_CAP, `tour: no home doubles back (worst turn ${worstTurn.toFixed(1)}° ≤ ${JOURNEY_TOUR_TURN_CAP}°)`);
	assert.ok(turns.filter((turn) => turn > 90).length <= 4, `tour: and few of them are even sharp (${turns.filter((turn) => turn > 90).length} over 90°)`);
	assert.ok(tourTotal <= seedTotal + 1e-6, `tour: 2-opt does not lengthen the walk (${Math.round(tourTotal)} m ≤ ${Math.round(seedTotal)} m)`);
	assert.ok(tourTotal < listTotal * 0.5, `tour: and it is still far shorter than the list's order (${Math.round(tourTotal)} m vs ${Math.round(listTotal)} m)`);
	assert.deepEqual(spatialTour(area, zamaHomes).map((home) => home.slug), tourSlugs(zamaPath), "tour: deterministic");
	const seeded = spatialTour(area, zamaHomes, { start: "baktun" });
	assert.equal(seeded[0].slug, "baktun", "tour: the home the reader is at comes first");
	assert.deepEqual([...seeded.map((home) => home.slug)].sort(), zamaHomes.map((home) => home.slug).sort(), "tour: seeding reorders, it does not drop");
	// Everything is looked up through the tour, never through the list's rows.
	const itza = indexOfSlug(zamaPath, "itza-selva-2");
	assert.equal(zamaPath.homes[itza].slug, "itza-selva-2", "tour: a row is found through the tour");
	assert.notEqual(itza, zamaHomes.findIndex((home) => home.slug === "itza-selva-2"), "tour: the list position and the walk position are different numbers");
	assert.equal(indexOfSlug(zamaPath, "a-home-without-a-pin"), -1, "tour: a home without coordinates is not a stop");
	assert.equal(indexOfSlug(null, "bodhi"), -1, "tour: no path, no index");
	ok(`tour: nearest-neighbour seed then 2-opt, ${(tourTotal / 1000).toFixed(2)} km vs the list's ${(listTotal / 1000).toFixed(2)} km, worst turn ${worstTurn.toFixed(1)}°`);
}

// ---------------------------------------------------------------------------------------
// C. The heading follows the leg, and every home is seen from a different side
// ---------------------------------------------------------------------------------------
{
	const tour = zamaPath.homes;
	const headings = tour.map((_, index) => journeyBearing(zamaPath, index));
	assert.ok(Math.abs(wrapDegrees(headings[0] - groundBearing(area, tour[0]))) < 1e-9, "heading: the first home is framed from the approach leg");
	let smallestChange = 180;
	for (let index = 1; index < headings.length; index += 1) {
		const change = Math.abs(wrapDegrees(headings[index] - headings[index - 1]));
		smallestChange = Math.min(smallestChange, change);
		assert.ok(change >= 8, `heading: home ${index} (${tour[index].slug}) is a new angle (${change.toFixed(1)}°)`);
	}
	assert.ok(Math.abs(headings[0]) > 1, `heading: the first home is not north-up (${headings[0].toFixed(1)}°)`);
	// Mid-leg the camera looks straight down the leg it is flying: that is "along its own
	// direction of travel", to the chord bearing a bird would fly.
	let worstMid = 0;
	for (let index = 0; index < tour.length - 1; index += 1) {
		const mid = journeyBearing(zamaPath, index + 0.5);
		const leg = groundBearing(tour[index], tour[index + 1]);
		worstMid = Math.max(worstMid, Math.abs(wrapDegrees(mid - leg)));
	}
	assert.ok(worstMid < 25, `heading: mid-leg the camera looks down its own leg (worst ${worstMid.toFixed(3)}°)`);
	assert.ok(Math.abs(journeyBearing(zamaPath, -1)) < 1e-12, "heading: the area frame is north-up");
	assert.ok(Math.abs(journeyBearing(zamaPath, -1 + 0.15)) > 1, "heading: the turn onto the first leg happens in the approach");
	// A tour that runs dead straight would otherwise frame two homes at one angle: the minimum
	// turn is what keeps the promise, and it stays inside the framing band.
	const straight = { area: { lng: 0, lat: 0 }, homes: [0, 1, 2, 3, 4, 5].map((step) => ({ slug: `s${step}`, lng: step * 0.001, lat: 0 })) };
	const straightHeadings = straight.homes.map((_, index) => journeyBearing(straight, index));
	for (let index = 1; index < straightHeadings.length; index += 1) {
		assert.ok(Math.abs(wrapDegrees(straightHeadings[index] - straightHeadings[index - 1])) >= 8, `heading: a straight tour still turns at home ${index}`);
	}
	for (let index = 0; index < straight.homes.length - 1; index += 1) {
		assert.ok(Math.abs(wrapDegrees(journeyBearing(straight, index + 0.5) - 90)) < 0.001, "heading: and still looks down the leg between them");
	}
	// The heading changes no faster than the walk can show: at the 0.7 homes/s cap and 60 fps
	// no frame turns the compass more than a couple of degrees.
	let step = 0;
	let previous = journeyBearing(zamaPath, 0);
	for (let p = 0; p <= tour.length - 1; p += 0.001) {
		const bearing = journeyBearing(zamaPath, Math.min(p, tour.length - 1));
		step = Math.max(step, Math.abs(wrapDegrees(bearing - previous)));
		previous = bearing;
	}
	// At an unhurried 500 px/s wheel a home is 3.2 s, so even a hairpin's hand-over is a slow
	// swivel; a burst (the 0.7 cap) is faster, and the bound there is the hard one.
	const normalRate = 500 / JOURNEY_HOME_PX;
	const perFrame = (step / 0.001) * (normalRate / 60);
	const perFrameCapped = (step / 0.001) * (JOURNEY_MAX_RATE / 60);
	assert.ok(perFrame < 3.5, `heading: no per-frame flicker at a normal wheel (${perFrame.toFixed(2)}° per frame)`);
	assert.ok(perFrameCapped < 8, `heading: and none even at the pace cap (${perFrameCapped.toFixed(2)}° per frame at ${JOURNEY_MAX_RATE} homes/s)`);
	ok(`heading: a new side at every home (least ${smallestChange.toFixed(1)}°), looking down the leg mid-way (${worstMid.toFixed(2)}° off)`);
}

// ---------------------------------------------------------------------------------------
// B. A choice is one flight: one arc, one pin, never the homes in between
// ---------------------------------------------------------------------------------------
{
	// The seventh row that has a pin, in the list's own order. The old walk went through rows
	// 1-6 to reach it, raising their pins; the choice must not.
	const row = zamaHomes[6];
	const destination = indexOfSlug(zamaPath, row.slug);
	assert.ok(destination >= 0, "flight: the chosen row is on the tour");
	const from = { center: [area.lng, area.lat], zoom: 15.8, pitch: 54, bearing: 0 };
	const flight = planFlight(
		from,
		{ index: destination, lng: row.lng, lat: row.lat, bearing: journeyBearing(zamaPath, destination) },
		framing,
		{ start: 0, bow: flightBow(from.bearing, area, row) },
	);
	assert.ok(Math.abs(flight.turn) >= 25, `flight: the arc arrives on a different angle than it leaves (${flight.turn.toFixed(1)}° of arc)`);
	// The heading follows the leg: halfway along the arc the tangent is the chord's own bearing.
	const chord = groundBearing(area, row);
	assert.ok(Math.abs(wrapDegrees(flightPose(flight, 0.5).bearing - chord)) < 2, `flight: mid-leg it looks down the chord (${Math.abs(wrapDegrees(flightPose(flight, 0.5).bearing - chord)).toFixed(2)}° off)`);
	assert.ok(flightPose(flight, 0).center[0] === from.center[0] && flightPose(flight, 0).center[1] === from.center[1], "flight: it leaves from the camera's own place, not a special start");
	assert.ok(Math.abs(flightPose(flight, 1).center[0] - row.lng) < 1e-9 && Math.abs(flightPose(flight, 1).center[1] - row.lat) < 1e-9, "flight: it lands on the chosen home exactly");
	assert.ok(Math.abs(flightPose(flight, 1).zoom - framing.home.zoom) < 1e-9, "flight: at the home framing");
	assert.ok(flight.ms >= 1250 && flight.ms <= 3400, `flight: a calm, distance-scaled beat (${flight.ms} ms)`);
	// The leg is the chord, sampled: not a walk through six intermediate stops.
	let length = 0;
	let previous = { lng: from.center[0], lat: from.center[1] };
	const STEPS = 600;
	const sampled = [];
	for (let step = 1; step <= STEPS; step += 1) {
		const pose = flightPose(flight, step / STEPS);
		const point = { lng: pose.center[0], lat: pose.center[1] };
		length += groundMetres(previous, point);
		previous = point;
		sampled.push(point);
	}
	const direct = groundMetres(area, row);
	assert.ok(length <= direct * 1.3, `flight: the path is the chord, not a detour (${(length / direct).toFixed(2)}× direct, ${Math.round(length)} m vs ${Math.round(direct)} m)`);
	assert.ok(length <= direct * 1.15, `flight: within the arc's own bow (${(length / direct).toFixed(3)}×)`);
	// The rows the old walk passed are not on this leg: none of their ground is visited.
	for (const skip of [3, 4, 5]) {
		const other = zamaHomes[skip];
		const closest = Math.min(...sampled.map((point) => groundMetres(point, other)));
		assert.ok(closest > 100, `flight: it does not pass over the ${other.slug} row it used to walk through, ${Math.round(closest)} m away`);
	}
	// The route the old walk took, for the record: through rows 1..7.
	const walked = sumLegs([area, ...zamaHomes.slice(0, 7)]);
	assert.ok(walked > length * 5, `flight: and the walk that raised those pins was ${(walked / length).toFixed(1)}× longer (${Math.round(walked)} m)`);
	// One pin, the destination, for the whole leg — no intermediate pin exists to rise.
	for (let step = 0; step <= 20; step += 1) {
		const pins = flightPins(flight, step / 20);
		assert.equal(pins.length, 1, "flight: exactly one pin for the whole flight");
		assert.equal(pins[0].index, destination, "flight: and it is the destination");
	}
	assert.equal(flightPins(flight, 0)[0].rise, 0, "flight: the pin starts at the ground");
	assert.ok(flightPins(flight, 0.7)[0].rise > 0.3 && flightPins(flight, 0.7)[0].rise < 1, "flight: it rises on the way in");
	assert.equal(flightPins(flight, 1)[0].rise, 1, "flight: and stands when the camera lands");
	// Both sides of the chord are available, and the chosen side is the one that turns more.
	const flat = { lng: 0, lat: 0 };
	const east = { lng: 0.002, lat: 0 };
	assert.equal(Math.sign(flightBow(0, flat, east)), -Math.sign(flightBow(180, flat, east)), "flight: the bow side follows the camera's heading");
	assert.ok(Math.abs(flightBow(90, flat, east)) === JOURNEY_ARC_BOW, "flight: and its size is the arc constant");
	ok(`flight: one arc and one pin to row 7, ${(length / direct).toFixed(2)}× the direct ${Math.round(direct)} m, ${Math.abs(flight.turn).toFixed(0)}° arrival turn`);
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
	// The pins on the tour are the tour's homes: the coral pin names the tour's home, and the
	// list's row for that home is a different number, which is the mapping under test.
	for (let index = 0; index < zamaPath.homes.length; index += 1) {
		const pins = journeyPins(zamaPath, index);
		assert.equal(pins.length, 1, "pins: one at rest on the tour");
		assert.equal(pins[0].index, index, "pins: and it is the tour's home");
	}
	ok("pins: three at most, and the next arrives before the last leaves");
}

// ---------------------------------------------------------------------------------------
// C. Pace: pixels per home, and the cap on how fast a burst is answered
// ---------------------------------------------------------------------------------------
{
	assert.equal(JOURNEY_HOME_PX, 1600, "pace: a home is 1600 px of wheel");
	assert.ok(JOURNEY_MAX_RATE >= 0.6 && JOURNEY_MAX_RATE <= 0.8, `pace: the walk's cap is a calm 0.6-0.8 homes/s (${JOURNEY_MAX_RATE})`);

	assert.equal(wheelTravel(JOURNEY_HOME_PX, 0, 1000), 1, "wheel: one home is one home of pixels");
	assert.equal(wheelTravel(JOURNEY_HOME_PX / 2, 0, 1000), 0.5, "wheel: half is half");
	assert.equal(wheelTravel(-JOURNEY_HOME_PX, 0, 1000), -1, "wheel: backwards is backwards");
	assert.equal(wheelTravel(40, 1, 1000), wheelTravel(640, 0, 1000), "wheel: a line-mode delta is scaled by the line height");
	assert.equal(wheelTravel(1, 2, 900), wheelTravel(900, 0, 900), "wheel: a page-mode delta is a viewport");

	// A normal, unhurried wheel: 500 px/s. 1600 px is 3.2 s of screen travel per home.
	const perHome = JOURNEY_HOME_PX / 500;
	assert.ok(perHome >= 2.8 && perHome <= 3.6, `wheel: ${perHome.toFixed(2)} s of scrolling per home at 500 px/s`);
	const seconds = 22 * perHome;
	assert.ok(seconds >= 60 && seconds <= 80, `wheel: a 22-home hood is ${seconds.toFixed(0)} s of travel`);

	// Simulate a real scroll: 500 px/s in 8 px events at 60 Hz, and check the camera follows.
	let p = -1;
	let goal = -1;
	const dt = 1 / 60;
	const homes_ = 22;
	const longPath = { area: path.area, homes: Array.from({ length: homes_ }, (_, k) => ({ slug: `h${k}`, lng: -87.46 + k * 0.0006, lat: 20.19 + k * 0.0004 })) };
	for (let i = 0; i < 60 * 3; i += 1) {
		goal = clampProgress(longPath, goal + wheelTravel(500 / 60, 0, 900));
		p = propagate(p, goal, dt);
	}
	// Three seconds at 500 px/s is 1500 px: just under one home at the new pace, and the camera
	// is within a small margin of that (the follow lags by its time constant, never a segment).
	assert.ok(goal - p < 0.06 && p <= goal, `follow: the camera keeps up with a steady scroll (gap ${(goal - p).toFixed(3)} homes)`);
	assert.ok(goal > -0.1 && goal < 0, `follow: three seconds at 500 px/s is just under one home, still in the approach (${goal.toFixed(3)})`);
	ok(`scroll: ${perHome.toFixed(2)} s per home at a normal rate, ${seconds.toFixed(0)} s for a 22-home hood`);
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
	while (p !== goal && seconds < 40) {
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
	assert.ok(forward > 0.5, "reverse: forward first");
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

console.log(`\n${assertions} journey assertions passed (the original 22 check groups kept, plus the geographic tour, the direct flight and the heading)`);
