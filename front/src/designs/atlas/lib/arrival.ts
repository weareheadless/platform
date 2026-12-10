/**
 * One shot, not a queue of camera eases.
 *
 * The shot is a glide in from the region still, a descent onto the town, a close pass at
 * roof height with a shallow orbit, and a climb-out that keeps flying while the view widens.
 * Waypoints are not stops: position, zoom, pitch and heading all carry authored velocity
 * through every interior knot, and only the shot's two ends are at rest.
 *
 * Round two (docs/ATLAS_FLIGHT_DIRECTION.md): the owner's verdict on the first continuous
 * shot was "the fly from top still feels like an awkward drop, not an eagle flying from the
 * sky", and the ending "comes back like a zoom out". So:
 *
 *   - the first third is a glide. The still is a top-down plate 36 km from the town where a
 *     kilometre is four pixels, so the ground has to start travelling at once and the pitch
 *     has to stay shallow while it does: the coast, the road and the town approach beneath a
 *     camera that is going somewhere, not one whose lens is lengthening. Zoom rises at about
 *     half a level a second at first and three quarters in the middle, never more.
 *   - the last third is a climb-out. The camera leaves the orbit, arcs away across the ground
 *     and turns a further 27 degrees while the zoom falls, so the widening is what flying
 *     away from the town does. It flares onto the named landing pose and stops there.
 *
 * Bearing is heading, never roll. MapLibre has no roll, so a "bank" written as bearing is a
 * yaw of the whole world. What a bird does over a town is turn its heading while it circles,
 * which is what the orbit below is: the camera moves around the town at a roughly constant
 * radius while its heading sweeps, so the roofs are seen from several sides.
 *
 * The orbit stays inside +/-20 degrees of north because the baked ground shade is world-fixed
 * while the buildings' own light is viewport-anchored: past that the shade would sit on the
 * wrong side of its walls. The sweep is 31 degrees, which is several angles of the same blocks
 * without that disagreement showing.
 */
export type FlightPose = { center: [number, number]; zoom: number; pitch: number; bearing: number };
export type FlightKnot = { at: number; pose: FlightPose; velocity: FlightPose };

export type FlightTuning = {
	/** The closest the camera comes: roof height, steep enough to read a wall. */
	close: { zoom: number; pitch: number };
	/** The radius of the orbit around the town, in metres. */
	orbit: number;
};

export const DESKTOP_FLIGHT: FlightTuning = { close: { zoom: 16.28, pitch: 60 }, orbit: 520 };
export const PHONE_FLIGHT: FlightTuning = { close: { zoom: 15.95, pitch: 58 }, orbit: 340 };

/**
 * The beats, in seconds. Only the first and the last knot carry zero velocity. The shot grew
 * from 17.6 s to 22.8 s because a glide that starts at the still's zoom, and a climb-out that
 * keeps moving instead of zooming, both need more time than a drop and a zoom-out did.
 */
export const FLIGHT_BEATS = {
	/** Roof height, steep pitch: the close pass starts at the ring entry. */
	ring: 11.8,
	/** The middle of the close pass. */
	orbit: 15.4,
	/** The orbit's exit: the climb-out starts here and ends on the landing pose. */
	climb: 18.0,
} as const;
export const FLIGHT_SECONDS = 22.8;

const zero = (): FlightPose => ({ center: [0, 0], zoom: 0, pitch: 0, bearing: 0 });

/** Metres east/north of a coordinate. */
export const offsetFlight = (p: [number, number], east: number, north: number): [number, number] =>
	[p[0] + east / (111320 * Math.cos((p[1] * Math.PI) / 180)), p[1] + north / 110574];

/** A knot whose velocity is not authored; `flightPlan` fills the missing channels. */
type Draft = { at: number; center: [number, number]; zoom: number; pitch: number; bearing: number; velocity?: Partial<FlightPose> };

const channels = (p: FlightPose) => [...p.center, p.zoom, p.pitch, p.bearing];
const unpack = (v: number[]): FlightPose => ({ center: [v[0]!, v[1]!], zoom: v[2]!, pitch: v[3]!, bearing: v[4]! });

export function flightPlan(from: FlightPose, to: FlightPose, tuning: FlightTuning = DESKTOP_FLIGHT): FlightKnot[] {
	const metresPerLng = 111320 * Math.cos((to.center[1] * Math.PI) / 180);
	const dx = (from.center[0] - to.center[0]) * metresPerLng;
	const dy = (from.center[1] - to.center[1]) * 110574;
	const away = Math.hypot(dx, dy) || 1;
	// The orbit starts on the side the camera is arriving from, so the descent settles into its
	// own circle instead of crossing the town and turning back.
	const theta0 = (Math.atan2(dx, dy) * 180) / Math.PI;
	const degX = (metres: number) => metres / metresPerLng;
	const degY = (metres: number) => metres / 110574;
	const polar = (radius: number, turn: number): [number, number] =>
		offsetFlight(to.center, radius * Math.sin(((turn + theta0) * Math.PI) / 180), radius * Math.cos(((turn + theta0) * Math.PI) / 180));
	/** Velocity of a point on the circle around the town, in metres per second. */
	const travel = (turn: number, inward: number, around: number): FlightPose => {
		const a = ((turn + theta0) * Math.PI) / 180;
		return {
			center: [degX(inward * -Math.sin(a) + around * Math.cos(a)), degY(inward * -Math.cos(a) - around * Math.sin(a))],
			zoom: 0,
			pitch: 0,
			bearing: 0,
		};
	};
	const ring = tuning.orbit * 1.25;
	const orbit = tuning.orbit;
	const close = tuning.close;
	const drafts: Draft[] = [];

	/**
	 * The glide. `way` is the fraction of the way in from the region still to the ring, so the
	 * same shape scales to a phone: the ground is already travelling at 2.4 s (45% of it), and
	 * the remainder of the approach is the flare onto the town. Pitch stays low - under 12
	 * degrees at 2.4 s, under 32 through the first four and a half - so the opening is
	 * translation, not a dive, and the zoom rises slower here than in the middle.
	 */
	const glide: { at: number; way: number; turn: number; zoom: number; pitch: number; bearing: number }[] = [
		{ at: 0, way: 0, turn: 0, zoom: from.zoom, pitch: from.pitch, bearing: from.bearing },
		{ at: 2.4, way: 0.45, turn: 0.6, zoom: 10.25, pitch: 7, bearing: -1.5 },
		{ at: 4.8, way: 0.7, turn: 1.6, zoom: 11.3, pitch: 15, bearing: -3.5 },
		{ at: 6.9, way: 0.85, turn: 3, zoom: 12.4, pitch: 25, bearing: -6 },
		{ at: 8.9, way: 0.94, turn: 5, zoom: 13.65, pitch: 37, bearing: -10 },
		{ at: 10.4, way: 0.98, turn: 7.5, zoom: 14.8, pitch: 48, bearing: -14 },
		{ at: FLIGHT_BEATS.ring, way: 1, turn: 12, zoom: close.zoom - 0.53, pitch: 57, bearing: -17 },
	];
	for (const knot of glide) {
		drafts.push({ at: knot.at, center: polar(away + (ring - away) * knot.way, knot.turn), zoom: knot.zoom, pitch: knot.pitch, bearing: knot.bearing });
	}
	// The ring entry carries the approach's own speed: still coming in, already turning.
	drafts.at(-1)!.velocity = { ...travel(15, 55, 60), zoom: 0.18, pitch: 2, bearing: 2 };

	/**
	 * The close pass and the orbit. Constant radius, slow: the town turns under the camera
	 * because the camera is going round it. The heading sweeps 31 degrees, from -17 to +14.
	 */
	drafts.push({
		at: FLIGHT_BEATS.orbit,
		center: polar(orbit, 30),
		zoom: close.zoom,
		pitch: close.pitch,
		bearing: -2,
		velocity: { ...travel(32, 0, 64), zoom: 0.02, pitch: 0.4, bearing: 4.2 },
	});
	const exit = {
		at: FLIGHT_BEATS.climb,
		center: polar(orbit * 0.9, 48),
		zoom: close.zoom - 0.06,
		pitch: close.pitch - 1,
		bearing: 14,
		velocity: { ...travel(50, 0, 66), zoom: -0.04, pitch: -0.5, bearing: 2 },
	};
	drafts.push(exit);

	/**
	 * The climb-out: a path and a speed profile, not two more poses. Leave the orbit, arc away
	 * from the town - out to 1.2 orbits, heading round to 110 degrees - and flare to rest on
	 * the landing pose. The speed profile starts where the orbit left off, peaks as the camera
	 * pulls away and falls to nothing at the landing, so every knot's velocity is a speed along
	 * the path's own tangent: the Hermite follows the arc instead of cutting the chord, which
	 * is what keeps the ground travelling and the heading turning through the whole pull-back.
	 */
	const span = FLIGHT_SECONDS - FLIGHT_BEATS.climb;
	const climbWaypoints = 6;
	// The path, by the fraction of its own length: `r` in orbit multiples, `turn` in degrees
	// clockwise from the arrival ray.
	const shape = (s: number) => ({
		r: (0.9 + 0.7 * Math.sin(Math.PI * Math.pow(s, 0.8))) * Math.pow(1 - s, 0.35),
		turn: 48 + 62 * s,
	});
	const path: { east: number; north: number; length: number }[] = [];
	const pathSteps = 720;
	{
		let east = 0;
		let north = 0;
		let length = 0;
		for (let i = 0; i <= pathSteps; i += 1) {
			const s = i / pathSteps;
			const radius = orbit * shape(s).r;
			const a = ((shape(s).turn + theta0) * Math.PI) / 180;
			const point = { east: radius * Math.sin(a), north: radius * Math.cos(a) };
			if (i) length += Math.hypot(point.east - east, point.north - north);
			east = point.east;
			north = point.north;
			path.push({ ...point, length });
		}
	}
	const pathLength = path.at(-1)!.length;
	/** The point and tangent at a fraction of the path's length, in metres east/north. */
	const onPath = (fraction: number) => {
		const target = Math.min(1, Math.max(0, fraction)) * pathLength;
		let i = 1;
		while (i < path.length - 1 && path[i]!.length < target) i += 1;
		const a = path[i - 1]!;
		const b = path[i]!;
		const u = b.length - a.length ? (target - a.length) / (b.length - a.length) : 0;
		const east = a.east + (b.east - a.east) * u;
		const north = a.north + (b.north - a.north) * u;
		const len = Math.hypot(b.east - a.east, b.north - a.north) || 1;
		return { east, north, eastUnit: (b.east - a.east) / len, northUnit: (b.north - a.north) / len };
	};
	// The speed along the path, relative to its average: a shove as the orbit is left, a long
	// pull, then a flare that still moves about fifty metres in the last half second.
	const profile: [number, number][] = [[0, 0.25], [0.15, 0.75], [0.35, 1.35], [0.55, 1.5], [0.75, 1.15], [0.9, 0.6], [1, 0]];
	const relative = (w: number) => {
		for (let i = 1; i < profile.length; i += 1) {
			const [u0, v0] = profile[i - 1]!;
			const [u1, v1] = profile[i]!;
			if (w <= u1) return v0 + ((v1 - v0) * (w - u0)) / (u1 - u0);
		}
		return 0;
	};
	// Integrate the relative profile, so a knot at w has covered `travelled/done` of the path.
	const travelled: [number, number][] = [[0, 0]];
	{
		let distance = 0;
		for (let i = 1; i <= 480; i += 1) {
			const w = i / 480;
			distance += (relative(w - 0.5 / 480) * span) / 480;
			travelled.push([w, distance]);
		}
	}
	const covered = travelled.at(-1)![1];
	const zoomFrom = exit.zoom;
	const pitchFrom = exit.pitch;
	// The heading peels off the orbit's sweep (14 -> -12: a further 26 degrees) and then eases
	// back to north-up for the frame the page rests on.
	const headings = [14, 8, 1, -6, -12, -6, 0];
	const shares = [1, 0.84, 0.66, 0.48, 0.3, 0.14, 0];
	for (let j = 1; j < climbWaypoints; j += 1) {
		const w = j / climbWaypoints;
		const at = FLIGHT_BEATS.climb + span * w;
		let distance = 0;
		for (let i = 1; i < travelled.length; i += 1) {
			if (travelled[i]![0] >= w) {
				distance = travelled[i][1]!;
				break;
			}
		}
		const point = onPath(distance / covered);
		// Metres per second along the path: the profile scaled to this path's length.
		const speed = (pathLength * relative(w)) / covered;
		const share = shares[j] ?? 0;
		drafts.push({
			at,
			center: offsetFlight(to.center, point.east, point.north),
			zoom: to.zoom + (zoomFrom - to.zoom) * share,
			pitch: to.pitch + (pitchFrom - to.pitch) * share,
			bearing: headings[j] ?? 0,
			// The path's own tangent at the profile's speed; zoom, pitch and heading keep the
			// chord their neighbours give them, so the widening and the turn are as continuous
			// as the ground is.
			velocity: { center: [degX(point.eastUnit * speed), degY(point.northUnit * speed)] },
		});
	}
	drafts.push({ at: FLIGHT_SECONDS, center: to.center, zoom: to.zoom, pitch: to.pitch, bearing: to.bearing, velocity: zero() });

	// Every knot whose velocity is not authored takes its neighbours' chord: a central
	// difference per channel, so the shape is continuous by construction and the glide reads
	// as one pace rather than a series of eased moves. Authored channels win.
	const knots: FlightKnot[] = drafts.map((draft) => {
		const pose: FlightPose = { center: draft.center, zoom: draft.zoom, pitch: draft.pitch, bearing: draft.bearing };
		return { at: draft.at, pose, velocity: { ...zero(), ...draft.velocity } as FlightPose };
	});
	for (let i = 1; i < knots.length - 1; i += 1) {
		const draft = drafts[i]!;
		const before = drafts[i - 1]!;
		const after = drafts[i + 1]!;
		const dt = after.at - before.at;
		const rate = (a: number, b: number) => (b - a) / dt;
		const velocity = knots[i]!.velocity;
		const given = draft.velocity ?? {};
		if (!given.center) velocity.center = [rate(before.center[0], after.center[0]), rate(before.center[1], after.center[1])];
		if (given.zoom === undefined) velocity.zoom = rate(before.zoom, after.zoom);
		if (given.pitch === undefined) velocity.pitch = rate(before.pitch, after.pitch);
		if (given.bearing === undefined) velocity.bearing = rate(before.bearing, after.bearing);
	}
	return knots;
}

/** Analytic pose AND velocity. A redirect inherits both, never just its position. */
export function sampleFlight(knots: FlightKnot[], seconds: number): { pose: FlightPose; velocity: FlightPose } {
	const t = Math.max(knots[0]!.at, Math.min(knots.at(-1)!.at, seconds));
	const i = Math.max(0, knots.findIndex((k) => k.at >= t) - 1);
	const a = knots[i]!, b = knots[i + 1]!;
	const span = b.at - a.at;
	const u = (t - a.at) / span, u2 = u * u, u3 = u2 * u;
	const av = channels(a.pose), bv = channels(b.pose), ad = channels(a.velocity), bd = channels(b.velocity);
	const value = av.map((v, j) => (2 * u3 - 3 * u2 + 1) * v + (u3 - 2 * u2 + u) * span * ad[j]! + (-2 * u3 + 3 * u2) * bv[j]! + (u3 - u2) * span * bd[j]!);
	const rate = av.map((v, j) => ((6 * u2 - 6 * u) * v + (3 * u2 - 4 * u + 1) * span * ad[j]! + (-6 * u2 + 6 * u) * bv[j]! + (3 * u2 - 2 * u) * span * bd[j]!) / span);
	return { pose: unpack(value), velocity: unpack(rate) };
}

export function redirectFlight(knots: FlightKnot[], seconds: number, to: FlightPose): FlightKnot[] {
	// A choice bends the rest of the shot; it does not delete it. The tail keeps its beats -
	// the close pass and the orbit still happen - and only the landing that closes the shot is
	// replaced by where the reader pointed. Splicing at the current pose AND velocity is what
	// makes the bend continuous.
	const now = sampleFlight(knots, seconds);
	const tail = knots.filter((knot) => knot.at > seconds + 0.001).map((knot) => ({ ...knot }));
	const end = Math.max(knots.at(-1)!.at, seconds + 4.5);
	if (tail.length) {
		// Nothing may be left between the splice and the new landing.
		for (const knot of tail) if (knot.at < seconds + 1) knot.at = seconds + 1;
		tail[tail.length - 1] = { at: Math.max(end, tail[tail.length - 1]!.at), pose: to, velocity: zero() };
	} else {
		tail.push({ at: end, pose: to, velocity: zero() });
	}
	return [{ at: seconds, ...now }, ...tail];
}
