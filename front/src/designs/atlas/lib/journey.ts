/**
 * The neighbourhood journey: scroll is the camera.
 *
 * A reader who keeps scrolling travels the area's homes along a *spatial* tour — a
 * nearest-neighbour seed (from the home the reader chose, or the area's first mapped row),
 * refined by 2-opt so no leg doubles back — and the camera never stops to start again at a
 * home. The list keeps its price/newest order; the row it marks is derived from this tour,
 * never from the row index. The whole journey is one continuous path:
 *
 *   progress p = -1       the area frame (what selecting the neighbourhood framed)
 *   progress p = 0 … n-1  the n homes of the tour, in tour order
 *
 * Centre is a centripetal Catmull-Rom spline through those points, so the tangent is continuous
 * across every home — there is no corner where a step used to end. The bearing follows the leg
 * being flown, so each home is seen from the direction the camera came in; a short bend at every
 * home hands that heading to the next leg, and the minimum turn keeps consecutive homes from
 * settling on the same angle. Zoom and pitch breathe between them: narrow and steep at a home, a
 * little wider and flatter at the midpoint. All four are analytic and have zero slope at each
 * home, which is what makes the whole camera C1 at a home, not only its position.
 *
 * A deliberate choice (a row, Next/Previous, a deep link, recenter) is not this walk: it is one
 * curved flight from the current camera to the chosen home, raising only the destination's pin.
 *
 * Nothing here touches the map, the DOM or a clock: `propagate` takes a time delta and returns
 * a new progress, and `flightPose` takes a fraction of the flight, so every rule below is
 * testable without a browser.
 */

export type JourneyPoint = { lng: number; lat: number; slug?: string };

export type JourneyPath = {
	/** The frame the area itself was framed with; the journey's first control point. */
	area: JourneyPoint;
	/** The homes with a published pin, in *tour* order — not the list's order. */
	homes: JourneyPoint[];
};

export type JourneyFraming = {
	area: { zoom: number; pitch: number };
	home: { zoom: number; pitch: number };
};

/* ---------------------------------------------------------------------------------------
 * The tilt band, and why the walk looks across instead of down
 * ------------------------------------------------------------------------------------- */

/**
 * MapLibre's `pitch` is the tilt *away from straight down*: 0 is a plan view and 90 looks at the
 * horizon, so a *higher* number is a less top-down camera. The page's framing (54 mid-leg, 56 at
 * a home) keeps the horizon above the top of the frame, which is why the walk read as looking
 * down at a tabletop. These lifts move the band to where the sea and the sky are in shot.
 *
 * Measured on this page's own projection (FOV 36.87 deg, focal 1249 px on an 833 px stage):
 * `horizon = 0.53 - 1.5 / tan(pitch)` as a fraction of the viewport from the top, so the horizon
 * enters the frame at pitch 70.5 on the desktop and 70.2 on the phone. The chosen band is
 * 68-78 desktop / 64-74 phone: the horizon sits a fifth to a quarter of the way down the frame
 * mid-leg (measured 28% of the stage once the trail strip is counted), touches the top edge at a
 * home, and the roofs still read when the camera rests.
 *
 * The lift is applied here rather than in the page's framing so the walk, the click flight and
 * every suite that reads a pose agree on one number, and a click lands exactly where the walk
 * rests. The band breathes 8 deg, i.e. 17.6 deg/s at the walk's rate cap: a third more than the
 * 6 deg it breathed before, not the 22 deg a transit-only lift would cost.
 */
export const WALK_HOME_LIFT = 14;
export const WALK_LEG_LIFT = 28;
/**
 * The click flight's mid-arc lift. The arc rises between two home frames; the walk's transit is
 * the more open frame, so a choice leans out over the town the way the walk does.
 */
export const FLIGHT_ARC_LIFT = 8;
/**
 * The tilt ceiling the band needs. 85 rather than 78 so a drag can still tilt past the walk's
 * own band, and far enough that the horizon is never clipped by a gesture.
 */
export const WALK_MAX_PITCH = 85;
/**
 * Metres the walk's pivot is flown ahead of the point it passes, along its own heading. The
 * camera looks where it is going instead of where it is; at mid-leg this is the difference
 * between a pin at the safe-area centre and one low in the frame.
 *
 * It follows the leg's breath (zero at every home, largest mid-leg) rather than staying
 * constant. A constant offset is a frame that lands 150 m past the home a click selected: the
 * landing pose sends the walk's own centre, so the camera would jump at the handover. Breathing
 * it keeps the handover exact, and at the walk's pace the drift is the same order as the ground
 * movement it accompanies, so it reads as leaning into the leg, not as a lurch.
 */
export const WALK_LEAD_M = 250;

export type JourneyPose = {
	center: [number, number];
	zoom: number;
	pitch: number;
	bearing: number;
};

/** Wheel/touch distance that carries the reader one home. */
export const JOURNEY_HOME_PX = 1600;
/** How far before a home (in homes) its pin starts to rise, and finishes sinking. */
export const JOURNEY_LEAD = 0.78;
/** How far either side of a home its pin stays fully up. */
export const JOURNEY_HOLD = 0.22;
/**
 * The fastest the path is ever walked, in homes per second. A jump travels, it never cuts.
 *
 * The walk is meant to be calm: a 900 px burst (just over half a home) answers over about a
 * second rather than in half a second, and a five-home flick takes seven seconds instead of
 * two. Scrolling remains the input; only the cap is ours.
 */
export const JOURNEY_MAX_RATE = 0.7;
/** The scroll follow's time constant: how quickly the camera answers the wheel, in seconds. */
export const JOURNEY_TAU = 0.11;
/** Below this the path is at its target and the loop can stop. */
export const JOURNEY_SETTLE = 0.0004;
/** A home's record opens once its pin has started to rise, not one pixel earlier. */
export const JOURNEY_SELECT_AT = JOURNEY_LEAD;
/** The fraction of a home over which the heading hands over from one leg to the next. */
export const JOURNEY_TURN = 0.3;
/** The fastest a large hand-over may spread its turn, in degrees per home: a hairpin takes longer. */
export const JOURNEY_TURN_BUDGET = 300;
/** The least a home's heading may differ from the previous home's, in degrees. */
export const JOURNEY_MIN_TURN_DEG = 10;
/** How far a home's framing heading may sit off the leg it is about to fly, in degrees. */
export const JOURNEY_MAX_FRAME_DEG = 22;
/** A direct flight's bow, as a fraction of the chord: the arc, and so the arrival angle. */
export const JOURNEY_ARC_BOW = 0.32;
export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
export const clamp01 = (value: number) => clamp(value, 0, 1);
export const smoothstep = (t: number) => {
	const x = clamp01(t);
	return x * x * (3 - 2 * x);
};

/* ---------------------------------------------------------------------------------------
 * The ground
 * ------------------------------------------------------------------------------------- */

/** Metres between two points, equirectangular around their own latitude. */
export function groundMetres(a: { lng: number; lat: number }, b: { lng: number; lat: number }): number {
	const lat = ((a.lat + b.lat) / 2) * Math.PI / 180;
	return Math.hypot((b.lng - a.lng) * 111320 * Math.cos(lat), (b.lat - a.lat) * 110574);
}

/** The compass heading of the straight ground chord from a to b, in degrees, 0 = north. */
export function groundBearing(a: { lng: number; lat: number }, b: { lng: number; lat: number }): number {
	const lat = ((a.lat + b.lat) / 2) * Math.PI / 180;
	return (Math.atan2((b.lng - a.lng) * Math.cos(lat), b.lat - a.lat) * 180) / Math.PI;
}

/** The shortest signed difference between two bearings, in degrees, in (-180, 180]. */
export const wrapDegrees = (angle: number) => ((angle + 540) % 360) - 180;

/** The largest turn a refined tour may have at a home, in degrees. */
export const JOURNEY_TOUR_TURN_CAP = 120;

/**
 * The nearest-neighbour seed: from the home the reader is at (or the first row that has a pin),
 * repeatedly take the nearest home not yet visited. This is the seed the refined tour starts
 * from, and the tour's proof of locality: consecutive steps are neighbours on the ground.
 */
export function nearestNeighbourTour(
	area: { lng: number; lat: number },
	homes: JourneyPoint[],
	options: { start?: string | null } = {},
): JourneyPoint[] {
	const remaining = homes.slice();
	if (remaining.length < 2) return remaining;
	let first = options.start ? remaining.findIndex((home) => home.slug === options.start) : -1;
	if (first < 0) first = 0;
	const [seed] = remaining.splice(first, 1);
	const tour: JourneyPoint[] = [seed!];
	let at = seed!;
	while (remaining.length) {
		let best = 0;
		let bestDistance = Infinity;
		for (let index = 0; index < remaining.length; index += 1) {
			const distance = groundMetres(at, remaining[index]!);
			if (distance < bestDistance) {
				bestDistance = distance;
				best = index;
			}
		}
		const [next] = remaining.splice(best, 1);
		tour.push(next!);
		at = next!;
	}
	return tour;
}

/** The ground length of a tour entered from the area frame. */
const tourMetres = (area: { lng: number; lat: number }, tour: JourneyPoint[]) =>
	tour.reduce((total, home, index) => total + groundMetres(index === 0 ? area : tour[index - 1]!, home), 0);

/** The heading change at every interior home of a tour, in degrees. */
const tourTurns = (tour: JourneyPoint[]) =>
	tour.slice(1, -1).map((home, index) => Math.abs(wrapDegrees(groundBearing(tour[index]!, home) - groundBearing(home, tour[index + 2]!))));

/**
 * The area's spatial tour: the nearest-neighbour seed, then 2-opt until no home doubles back.
 *
 * Nearest neighbour alone can hand the camera a leg that is nearly the reverse of the one it
 * just flew (Aldea Zama's seed turns 173.9° at one home), which is the awkward about-face the
 * owner rejected. Two-opt reverses a segment between two edges; it is deterministic, it keeps
 * the seed's first home, and it is cheap on a neighbourhood's worth of homes.
 *
 * The move is scored by the tour's ground length plus a large penalty for every turn over
 * {@link JOURNEY_TOUR_TURN_CAP} degrees, so the walk both shortens and stops doubling back. If
 * the cap cannot be reached the penalty is what still chooses the tour with the smallest
 * largest turn. Only the best strictly-improving move is taken, so the search cannot cycle.
 *
 * On Aldea Zama this is 6.50 km with a worst turn of 115.9°, against the seed's 6.87 km and
 * 173.9°, and the list order's 17.89 km.
 */
export function spatialTour(
	area: { lng: number; lat: number },
	homes: JourneyPoint[],
	options: { start?: string | null } = {},
): JourneyPoint[] {
	let tour = nearestNeighbourTour(area, homes, options);
	if (tour.length < 4) return tour;
	const score = (candidate: JourneyPoint[]) => {
		const turns = tourTurns(candidate);
		const excess = turns.reduce((sum, turn) => sum + Math.max(0, turn - JOURNEY_TOUR_TURN_CAP), 0);
		return tourMetres(area, candidate) + 1e6 * excess;
	};
	let current = score(tour);
	for (let pass = 0; pass < 200; pass += 1) {
		let best: JourneyPoint[] | null = null;
		let bestScore = current - 1e-9;
		// The seed keeps the first home: a reversed segment never starts at index 0.
		for (let from = 1; from < tour.length - 1; from += 1) {
			for (let to = from + 1; to < tour.length; to += 1) {
				const candidate = tour.slice();
				candidate.splice(from, to - from + 1, ...candidate.slice(from, to + 1).reverse());
				const value = score(candidate);
				if (value < bestScore) {
					best = candidate;
					bestScore = value;
				}
			}
		}
		if (!best) break;
		tour = best;
		current = bestScore;
	}
	return tour;
}

/** The list's stale order is never a journey index: a slug is found in the tour, or it is not on it. */
export function indexOfSlug(path: JourneyPath | null, slug: string | null): number {
	if (!path || !slug) return -1;
	return path.homes.findIndex((home) => home.slug === slug);
}

/** The tour, by slug, in the order the camera walks it. */
export function tourSlugs(path: JourneyPath | null): string[] {
	return path ? path.homes.map((home) => home.slug!).filter(Boolean) : [];
}

/** The last reachable progress: the final home. */
export const journeyEnd = (path: JourneyPath | null) => (path && path.homes.length ? path.homes.length - 1 : -1);

export function clampProgress(path: JourneyPath | null, p: number): number {
	if (!path || !path.homes.length) return -1;
	return clamp(p, -1, path.homes.length - 1);
}

/**
 * Which home the journey is at, or -1 while it is still in the approach (the area frame).
 * The home's record opens when its pin starts to rise, so a reader scrolling in sees the record
 * and the pin arrive together.
 */
export function journeyIndex(path: JourneyPath | null, p: number): number {
	if (!path || !path.homes.length) return -1;
	if (p < -JOURNEY_SELECT_AT) return -1;
	return clamp(Math.round(p), 0, path.homes.length - 1);
}

/**
 * How far a home's pin has risen: up and held within a fifth of a home either side of it, then
 * sinking to nothing by the lead. The hold is what makes a stop between two homes still read as
 * *this* home — the reader who pauses mid-segment is not left with two half-raised pins and no
 * answer. The hand-over takes about a third of a home: long enough to see where the journey is
 * going, short enough that a home at rest has exactly one pin.
 */
export function journeyRise(p: number, index: number, lead = JOURNEY_LEAD, hold = JOURNEY_HOLD): number {
	const distance = Math.abs(p - index);
	if (distance <= hold) return 1;
	if (distance >= lead) return 0;
	const span = Math.max(1e-9, lead - hold);
	return smoothstep(1 - (distance - hold) / span);
}

/**
 * The pin's scale as it rises. It starts at nothing, overshoots by a few per cent around the
 * middle of the rise and settles at 1: a pin being pushed up out of the ground, not a fade-in.
 */
export function journeyPinScale(rise: number): number {
	const t = clamp01(rise);
	return 0.02 + 0.98 * smoothstep(t) + 0.07 * Math.sin(Math.PI * t);
}

/** The contact shadow under a rising pin: tight and faint when it lands, wide when it is up. */
export function journeyPinShadow(rise: number): number {
	return clamp01(rise) * 0.34;
}

/** Wheel/touch delta in the reader's own units, as homes of travel. */
export function wheelTravel(deltaY: number, deltaMode: number, viewportHeight: number): number {
	const scale = deltaMode === 1 ? 16 : deltaMode === 2 ? Math.max(1, viewportHeight) : 1;
	return (deltaY * scale) / JOURNEY_HOME_PX;
}

/**
 * One animation step: answer the target quickly but never faster than the cap, so a scrollbar
 * drag or a keyboard jump walks the path instead of cutting across it. A reversal is the same
 * rule in the other direction, which is why reversing the wheel reverses the travel.
 */
export function propagate(p: number, target: number, dt: number, options: { tau?: number; maxRate?: number } = {}): number {
	const tau = options.tau ?? JOURNEY_TAU;
	const maxRate = options.maxRate ?? JOURNEY_MAX_RATE;
	const seconds = Math.max(0, dt);
	if (seconds === 0) return p;
	const remaining = target - p;
	// Exponential follow: a small nudge answers immediately, a large one starts smoothly.
	const follow = tau > 0 ? remaining * (1 - Math.exp(-seconds / tau)) : remaining;
	const cap = maxRate * seconds;
	return p + clamp(follow, -cap, cap);
}

/* ---------------------------------------------------------------------------------------
 * The camera along the path
 * ------------------------------------------------------------------------------------- */

type Node = [number, number];

/** The control points in path order: the area frame, then each home. */
function controls(path: JourneyPath): Node[] {
	return [[path.area.lng, path.area.lat], ...path.homes.map((home) => [home.lng, home.lat] as Node)];
}

/**
 * Centripetal Catmull-Rom (alpha 0.5). Centripetal is the parameterisation that does not loop
 * or overshoot when the points are unevenly spaced, which the list order guarantees: two homes
 * in the same street are metres apart and the next one may be a kilometre away. Uniform
 * Catmull-Rom would swing the camera out over the sea between those two.
 */
function catmullRom(p0: Node, p1: Node, p2: Node, p3: Node, t: number, alpha = 0.5): Node {
	const knot = (a: Node, b: Node, start: number) => start + Math.pow(Math.max(Math.hypot(b[0] - a[0], b[1] - a[1]), 1e-9), alpha);
	const t0 = 0;
	const t1 = knot(p0, p1, t0);
	const t2 = knot(p1, p2, t1);
	const t3 = knot(p2, p3, t2);
	const u = t1 + (t2 - t1) * clamp01(t);
	const lerp = (a: Node, b: Node, from: number, to: number): Node => {
		const span = to - from || 1e-9;
		const w = (u - from) / span;
		return [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w];
	};
	const a1 = lerp(p0, p1, t0, t1);
	const a2 = lerp(p1, p2, t1, t2);
	const a3 = lerp(p2, p3, t2, t3);
	const b1 = lerp(a1, a2, t0, t2);
	const b2 = lerp(a2, a3, t1, t3);
	return lerp(b1, b2, t1, t2);
}

/** The centre at progress p, exactly on a control point at every integer. */
export function journeyCenter(path: JourneyPath, p: number): [number, number] {
	const points = controls(path);
	if (points.length === 1) return [points[0]![0], points[0]![1]];
	const last = points.length - 1;
	const q = clamp(p + 1, 0, last);
	const k = Math.min(Math.floor(q), last - 1);
	const t = q - k;
	const at = (index: number): Node => points[clamp(index, 0, last)]!;
	if (Math.abs(t) < 1e-12) return [at(k)[0], at(k)[1]];
	const here = catmullRom(at(k - 1), at(k), at(k + 1), at(k + 2), t);
	return [here[0], here[1]];
}

/**
 * The heading of the walk: the camera looks along the leg it is flying.
 *
 * Each home is framed from the side the camera came in on. At a home the map keeps that
 * arrival heading, then bends over the first part of the next leg until it is looking straight
 * down the leg; it holds the leg's chord heading for the middle of the leg and bends again into
 * the next arrival near its end. A turn too large for {@link JOURNEY_TURN} (a leg that doubles
 * back) is spread over as much of the leg as it needs, up to the middle, so no home whips the
 * compass. Two things follow:
 *
 *   - the heading changes at every home instead of settling north-up — a tour that runs straight
 *     through a home would otherwise leave two homes with one angle, so the framing heading is
 *     pushed to at least {@link JOURNEY_MIN_TURN_DEG} from the previous one, and never more than
 *     {@link JOURNEY_MAX_FRAME_DEG} off the leg it arrived on;
 *   - the midpoint of every leg is exactly the chord bearing, so the picture is of the ground
 *     ahead, not of a camera sliding sideways.
 *
 * The blend is smoothstep, whose slope is zero at both ends, so the bearing is C1 at every home
 * and the bend has no kink. The area frame itself stays north-up (bearing 0 at every p <= -1):
 * the opening of the area is not the walk, and the turn into the first home starts from it.
 */
const HEADINGS = new WeakMap<JourneyPath, { frame: number[]; legs: number[] }>();

/**
 * The framing heading at every home, and the chord heading of every leg.
 *
 * `legs[0]` is the approach from the area frame into the first home; `legs[i]` is the leg from
 * home i-1 to home i. `frame[i]` is the heading the camera holds at home i: the direction it
 * flew in, adjusted by the minimum turn so consecutive homes never share an angle.
 */
function headingTable(path: JourneyPath): { frame: number[]; legs: number[] } {
	const cached = HEADINGS.get(path);
	if (cached) return cached;
	const homes = path.homes;
	const count = homes.length;
	const legs: number[] = [groundBearing(path.area, homes[0]!)];
	for (let index = 1; index < count; index += 1) legs.push(groundBearing(homes[index - 1]!, homes[index]!));
	const frame: number[] = [legs[0]!];
	for (let index = 1; index < count; index += 1) {
		const target = legs[index]!;
		const turn = wrapDegrees(target - frame[index - 1]!);
		if (Math.abs(turn) >= JOURNEY_MIN_TURN_DEG) {
			frame.push((frame[index - 1]! + turn + 360) % 360);
			continue;
		}
		// A straight-through home would frame two homes at the same angle. Turn the least the
		// walk is allowed to turn, in the direction the tour is already going (alternating when
		// it is exactly straight), and step back to the other side of the frame if that minimum
		// would leave the home's heading too far from the leg it arrived on.
		const sign = turn === 0 ? (index % 2 === 1 ? 1 : -1) : Math.sign(turn);
		let next = frame[index - 1]! + sign * JOURNEY_MIN_TURN_DEG;
		if (Math.abs(wrapDegrees(next - target)) > JOURNEY_MAX_FRAME_DEG) next = target - sign * JOURNEY_MAX_FRAME_DEG;
		if (Math.abs(wrapDegrees(next - frame[index - 1]!)) < JOURNEY_MIN_TURN_DEG) next = target + sign * JOURNEY_MAX_FRAME_DEG;
		frame.push((next + 360) % 360);
	}
	const table = { frame, legs };
	HEADINGS.set(path, table);
	return table;
}

/**
 * The camera's bearing at progress p: it looks along its own leg, and every home is framed from
 * the direction the camera flew in. Zero at and before the area frame; continuous, with zero
 * slope, at every home.
 */
export function journeyBearing(path: JourneyPath, p: number): number {
	const count = path.homes.length;
	if (!count || !Number.isFinite(p) || p <= -1) return 0;
	const { frame, legs } = headingTable(path);
	const last = count - 1;
	if (p < 0) {
		// The approach: the area frame is north-up, then the camera turns onto the first leg,
		// by the shortest way — a first home that happens to sit at 340° is -20°, not +340°.
		const u = p + 1;
		return wrapDegrees(frame[0]!) * smoothstep(u / JOURNEY_TURN);
	}
	if (p >= last) return frame[last]!;
	const index = Math.floor(p);
	const u = p - index;
	const arrival = frame[index]!;
	const leg = legs[index + 1]!;
	const departure = frame[index + 1]!;
	// A leg that doubles back on the last one cannot be handed over in a third of a home
	// without whipping the compass: a big turn spreads over as much of the leg as it needs,
	// while the middle of every leg still looks exactly down that leg.
	const span = (turn: number) => Math.min(0.45, Math.max(JOURNEY_TURN, Math.abs(turn) / JOURNEY_TURN_BUDGET));
	const inTurn = wrapDegrees(leg - arrival);
	const outTurn = wrapDegrees(departure - leg);
	const inSpan = span(inTurn);
	const outSpan = span(outTurn);
	if (u < inSpan) return arrival + inTurn * smoothstep(u / inSpan);
	if (u > 1 - outSpan) return leg + outTurn * smoothstep((u - (1 - outSpan)) / outSpan);
	return leg;
}

/**
 * The breathing zoom and pitch. At a home the camera is close and steep; halfway between two
 * homes it eases a little wider and opens up, so the next pin has room to appear and the
 * horizon stays in the frame. `1 + cos` has zero slope at every integer, so the camera's rate of
 * change is continuous through a home.
 *
 * The tilt is the page's framing lifted by the band above; the pivot leads the camera along the
 * leg by `WALK_LEAD_M`, scaled by the same breath so a home is framed exactly on its own point.
 */
export function journeyPose(path: JourneyPath, framing: JourneyFraming, p: number): JourneyPose {
	const center = journeyCenter(path, p);
	const breath = p < 0 ? smoothstep(p + 1) : 0.5 + 0.5 * Math.cos(2 * Math.PI * p);
	const zoom = p < 0
		? framing.area.zoom + (framing.home.zoom - framing.area.zoom) * breath
		: framing.area.zoom - 0.06 + (framing.home.zoom - (framing.area.zoom - 0.06)) * breath;
	const homePitch = framing.home.pitch + WALK_HOME_LIFT;
	const legPitch = framing.area.pitch - 4 + WALK_LEG_LIFT;
	// Entering the area keeps the frame the page and the opening film end on; the band is
	// reached as the walk starts, over the first home of scroll. Anything else snaps the
	// camera on the first pixel of wheel.
	const pitch = p < 0
		? framing.area.pitch + (homePitch - framing.area.pitch) * breath
		: legPitch + (homePitch - legPitch) * breath;
	const bearing = journeyBearing(path, p);
	const lead = WALK_LEAD_M ? Math.min(WALK_LEAD_M, 0.5 * medianLeg(path)) * (1 - breath) : 0;
	return { center: leadPivot(center, bearing, lead), zoom, pitch, bearing };
}

/** The tour's median leg, in metres: the bound on how far the pivot may lead. */
const LEGS = new WeakMap<JourneyPath, number>();
function medianLeg(path: JourneyPath): number {
	const cached = LEGS.get(path);
	if (cached !== undefined) return cached;
	const lengths: number[] = [];
	const points = [path.area, ...path.homes];
	for (let index = 1; index < points.length; index += 1) lengths.push(groundMetres(points[index - 1]!, points[index]!));
	lengths.sort((a, b) => a - b);
	const median = lengths.length ? lengths[Math.floor(lengths.length / 2)]! : 0;
	LEGS.set(path, median);
	return median;
}

/**
 * The pivot led along the heading: the camera looks `metres` further along its leg than the point
 * it is passing. MapLibre keeps the centre point on the safe area's centre, so this translates
 * the frame; the horizon does not move, which is why the tilt is the other half of the change.
 */
function leadPivot(center: [number, number], bearing: number, metres: number): [number, number] {
	if (!metres) return center;
	const rad = (bearing * Math.PI) / 180;
	const perLng = 111320 * Math.cos((center[1] * Math.PI) / 180);
	const perLat = 110574;
	if (Math.abs(perLng) < 1) return center;
	return [center[0] + (metres * Math.sin(rad)) / perLng, center[1] + (metres * Math.cos(rad)) / perLat];
}

/* ---------------------------------------------------------------------------------------
 * A choice: one direct flight
 * ------------------------------------------------------------------------------------- */

/**
 * Where a direct flight lands: the home's place on the tour, and the heading the walk takes
 * over at that home once the reader scrolls again.
 */
export type FlightDestination = { index: number; lng: number; lat: number; bearing: number };

/**
 * One deliberate choice, as one curved leg.
 *
 * The arc is a quadratic Bézier whose control point sits on the perpendicular through the
 * chord's midpoint, `bow` of the chord out. That makes the departure and arrival headings
 * different by construction: the tangent starts at A→B and ends at B→C, so the home is not
 * approached on the same angle it was left at. The heading follows that tangent, eased out of
 * the camera's current bearing over the first fraction so the compass never snaps. The arrival
 * angle is therefore the leg's own, not a north-up settle; the walk eases from it into its
 * framing heading only once the reader scrolls again.
 */
export type JourneyFlight = {
	from: JourneyPose;
	to: FlightDestination;
	/** The framing the home is landed in (the same breath the walk rests with). */
	toFraming: { zoom: number; pitch: number };
	/** The Bézier control point, in lng/lat. */
	control: [number, number];
	/** The arc's tangent at t=0 and t=1, unwrapped near each other, in degrees. */
	startBearing: number;
	endBearing: number;
	/** How far the compass swings between departure and arrival, in degrees (signed). */
	turn: number;
	bow: number;
	ms: number;
	start: number;
	/** The leg's accumulated clock, advanced at most a quarter second per frame. */
	elapsed?: number;
	clock?: number;
	/** A redirect's live velocity at the splice (degrees/s, zoom-level/s, deg/s). */
	fromVelocity?: JourneyPose;
};

const FLIGHT_IN = 0.16;

/**
 * Which side of the chord a flight should bow to.
 *
 * The arrival tangent sits `atan(2·bow)` either side of the chord, so the two sides give two
 * possible arrival angles; take the one that is further from the camera's current heading. That
 * is what guarantees a choice arrives on a different angle than it left on, whatever the camera
 * happened to be facing.
 */
export function flightBow(fromBearing: number, from: { lng: number; lat: number }, to: { lng: number; lat: number }, bow = JOURNEY_ARC_BOW): number {
	const chord = groundBearing(from, to);
	const offset = (Math.atan(2 * bow) * 180) / Math.PI;
	const clockwise = Math.abs(wrapDegrees(chord - offset - fromBearing));
	const anticlockwise = Math.abs(wrapDegrees(chord + offset - fromBearing));
	return clockwise >= anticlockwise ? bow : -bow;
}

/**
 * Plan the one leg from the camera's current pose to a home. Duration is the distance's own:
 * a short hop is a beat, a kilometre and a half is a calm three seconds, never a cut.
 */
export function planFlight(
	from: JourneyPose,
	to: FlightDestination,
	framing: JourneyFraming,
	options: { start?: number; ms?: number; bow?: number } = {},
): JourneyFlight {
	const bow = options.bow ?? JOURNEY_ARC_BOW;
	const km = groundMetres({ lng: from.center[0], lat: from.center[1] }, to) / 1000;
	const ms = options.ms ?? clamp(1100 + km * 1400, 1250, 3400);
	const lat = (from.center[1] + to.lat) / 2;
	const kx = 111320 * Math.cos((lat * Math.PI) / 180);
	const ky = 110574;
	const ax = from.center[0];
	const ay = from.center[1];
	const dx = (to.lng - ax) * kx;
	const dy = (to.lat - ay) * ky;
	const length = Math.hypot(dx, dy) || 1e-9;
	// Right of travel: a northbound chord bows east, so the turn reads as clockwise.
	const nx = dy / length;
	const ny = -dx / length;
	const control: [number, number] = [ax + (to.lng - ax) / 2 + (nx * bow * length) / kx, ay + (to.lat - ay) / 2 + (ny * bow * length) / ky];
	const tangent = (t: number) => {
		const k = 1 - t;
		const vx = 2 * k * (control[0] - ax) + 2 * t * (to.lng - control[0]);
		const vy = 2 * k * (control[1] - ay) + 2 * t * (to.lat - control[1]);
		return (Math.atan2(vx * Math.cos((lat * Math.PI) / 180), vy) * 180) / Math.PI;
	};
	const startBearing = tangent(0);
	const endBearing = startBearing + wrapDegrees(tangent(1) - startBearing);
	return {
		from,
		to,
		// The same lift the walk rests with, or a click would land 14 deg below the frame the
		// next scroll step starts from — a jump at the hand-over.
		toFraming: { zoom: framing.home.zoom, pitch: framing.home.pitch + WALK_HOME_LIFT },
		control,
		startBearing,
		endBearing,
		turn: endBearing - startBearing,
		bow,
		ms: Math.round(ms),
		start: options.start ?? 0,
	};
}

/** The camera at a fraction of the flight: the arc, its own heading, and a breath of framing. */
function baseFlightPose(flight: JourneyFlight, t: number): JourneyPose {
	const u = clamp01(t);
	const k = 1 - u;
	const a = flight.from.center;
	const c = flight.control;
	const b: [number, number] = [flight.to.lng, flight.to.lat];
	const lng = k * k * a[0] + 2 * k * u * c[0] + u * u * b[0];
	const lat = k * k * a[1] + 2 * k * u * c[1] + u * u * b[1];
	const tangent = (at: number) => {
		const m = 1 - at;
		const vx = 2 * m * (c[0] - a[0]) + 2 * at * (b[0] - c[0]);
		const vy = 2 * m * (c[1] - a[1]) + 2 * at * (b[1] - c[1]);
		return (Math.atan2(vx * Math.cos((lat * Math.PI) / 180), vy) * 180) / Math.PI;
	};
	const base = flight.startBearing;
	const unwrap = (angle: number) => {
		let value = angle;
		while (value - base > 180) value -= 360;
		while (base - value > 180) value += 360;
		return value;
	};
	const heading = unwrap(tangent(u));
	const easeIn = smoothstep(u / FLIGHT_IN);
	const bearing = heading + wrapDegrees(flight.from.bearing - base) * (1 - easeIn);
	const blend = smoothstep(u);
	const breath = Math.sin(Math.PI * u);
	const zoom = flight.from.zoom + (flight.toFraming.zoom - flight.from.zoom) * blend - 0.1 * breath;
	const pitch = flight.from.pitch + (flight.toFraming.pitch - flight.from.pitch) * blend + FLIGHT_ARC_LIFT * breath;
	return { center: [lng, lat], zoom, pitch, bearing };
}

/**
 * The flight with an optional live-velocity splice. The added Hermite start term has
 * h10(0)=0, h10(1)=0, h10'(0)=1 and h10'(1)=0: the curve still starts on `from` and arrives at
 * rest on the destination, but now leaves with the interrupted camera's own velocity instead of
 * snapping to a standstill before accelerating again. Existing flights have no `fromVelocity`
 * and are bit-identical to before.
 */
export function flightPose(flight: JourneyFlight, t: number): JourneyPose {
	const u = clamp01(t);
	const pose = baseFlightPose(flight, u);
	if (!flight.fromVelocity) return pose;
	const eps = 1e-4;
	const base0 = baseFlightPose(flight, 0);
	const base1 = baseFlightPose(flight, Math.min(1, eps));
	const rate = [
		(base1.center[0] - base0.center[0]) / eps,
		(base1.center[1] - base0.center[1]) / eps,
		(base1.zoom - base0.zoom) / eps,
		(base1.pitch - base0.pitch) / eps,
		wrapDegrees(base1.bearing - base0.bearing) / eps,
	];
	const seconds = Math.max(0, flight.ms) / 1000;
	const desired = [
		seconds * flight.fromVelocity.center[0],
		seconds * flight.fromVelocity.center[1],
		seconds * flight.fromVelocity.zoom,
		seconds * flight.fromVelocity.pitch,
		seconds * flight.fromVelocity.bearing,
	];
	const h10 = u * u * u - 2 * u * u + u;
	return {
		center: [
			pose.center[0] + (desired[0]! - rate[0]!) * h10,
			pose.center[1] + (desired[1]! - rate[1]!) * h10,
		],
		zoom: pose.zoom + (desired[2]! - rate[2]!) * h10,
		pitch: pose.pitch + (desired[3]! - rate[3]!) * h10,
		bearing: pose.bearing + (desired[4]! - rate[4]!) * h10,
	};
}

/** How far the destination's pin has risen during a flight: it arrives with the camera. */
export const flightPinRise = (t: number) => smoothstep((clamp01(t) - 0.35) / 0.6);

/**
 * The pins a flight raises: exactly one, the destination. A home the leg flies past is not a
 * stop, so it has no pin — that is the whole difference between a choice and a walk.
 */
export function flightPins(flight: JourneyFlight, t: number): { index: number; rise: number; active: boolean }[] {
	return [{ index: flight.to.index, rise: flightPinRise(t), active: true }];
}

/**
 * The pin views for one frame: the home being read, the one coming and the one just left. At
 * most three, never the whole catalogue.
 *
 * The active pin is the home the *record* names — the nearest one — not merely the tallest, so
 * the coral marker, the list's current row and the reading surface can never disagree. A reader
 * who stops between two homes is therefore still told which home they are approaching: its pin
 * is coral and labelled, and the one behind it sinks away.
 */
export function journeyPins(path: JourneyPath | null, p: number): { index: number; rise: number; active: boolean }[] {
	if (!path || !path.homes.length) return [];
	const active = journeyIndex(path, p);
	const rows: { index: number; rise: number; active: boolean }[] = [];
	for (let index = 0; index < path.homes.length; index += 1) {
		const rise = journeyRise(p, index);
		if (rise <= 0) continue;
		rows.push({ index, rise, active: index === active });
	}
	return rows.sort((a, b) => a.rise - b.rise).slice(-3);
}
