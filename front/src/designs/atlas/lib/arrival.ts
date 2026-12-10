/**
 * One shot, not a queue of camera eases.
 *
 * The shot is a descent, a close pass at roof height and a slow orbit around the
 * town, then a pull-back to the frame the city page rests on. Waypoints are not
 * stops: position, zoom, pitch and heading all carry authored velocity through
 * every interior knot, and only the shot's two ends are at rest.
 *
 * Bearing is heading, never roll. MapLibre has no roll, so a "bank" written as
 * bearing is a yaw of the whole world. What a bird does over a town is turn its
 * heading while it circles, which is what the orbit below is: the camera moves
 * around the town at a roughly constant radius while its heading sweeps, so the
 * roofs are seen from several sides.
 *
 * The orbit stays inside +/-20 degrees of north because the baked ground shade is
 * world-fixed while the buildings' own light is viewport-anchored: past that the
 * shade would sit on the wrong side of its walls. The sweep is 31 degrees, which
 * is several angles of the same blocks without that disagreement showing.
 */
export type FlightPose = { center: [number, number]; zoom: number; pitch: number; bearing: number };
export type FlightKnot = { at: number; pose: FlightPose; velocity: FlightPose };

export type FlightTuning = {
	/** The closest the camera comes: roof height, steep enough to read a wall. */
	close: { zoom: number; pitch: number };
	/** The radius of the orbit around the town, in metres. */
	orbit: number;
	/** How far out the descent leaves the region still, in metres. */
	entry: number;
};

export const DESKTOP_FLIGHT: FlightTuning = { close: { zoom: 16.28, pitch: 60 }, orbit: 520, entry: 5200 };
export const PHONE_FLIGHT: FlightTuning = { close: { zoom: 15.95, pitch: 58 }, orbit: 340, entry: 2600 };
export const FLIGHT_SECONDS = 17.6;

const zero = (): FlightPose => ({ center: [0, 0], zoom: 0, pitch: 0, bearing: 0 });

/** Metres east/north of a coordinate. */
export const offsetFlight = (p: [number, number], east: number, north: number): [number, number] =>
	[p[0] + east / (111320 * Math.cos((p[1] * Math.PI) / 180)), p[1] + north / 110574];

export function flightPlan(from: FlightPose, to: FlightPose, tuning: FlightTuning = DESKTOP_FLIGHT): FlightKnot[] {
	const metresPerLng = 111320 * Math.cos((to.center[1] * Math.PI) / 180);
	const dx = (from.center[0] - to.center[0]) * metresPerLng;
	const dy = (from.center[1] - to.center[1]) * 110574;
	const away = Math.hypot(dx, dy) || 1;
	// The orbit starts on the side the camera is arriving from, so the descent
	// settles into its own circle instead of crossing the town and turning back.
	const theta0 = (Math.atan2(dx, dy) * 180) / Math.PI;
	// Metres -> degrees, so every velocity below can be written in metres or
	// degrees per second and read like the speed it is.
	const degX = (metres: number) => metres / metresPerLng;
	const degY = (metres: number) => metres / 110574;
	const polar = (radius: number, angle: number): [number, number] => {
		const a = (angle * Math.PI) / 180;
		return offsetFlight(to.center, radius * Math.sin(a), radius * Math.cos(a));
	};
	/**
	 * Velocity of a point on the circle around the town. `inward` runs toward the
	 * centre, `around` along the circle. Writing the descent this way is what keeps
	 * it an approach: a purely tangential velocity at a far radius would send the
	 * curve sideways past the town before it ever came in.
	 */
	const travel = (angle: number, inward: number, around: number): [number, number] => {
		const a = (angle * Math.PI) / 180;
		return [
			degX(inward * -Math.sin(a) + around * Math.cos(a)),
			degY(inward * -Math.cos(a) - around * Math.sin(a)),
		];
	};
	const pose = (center: [number, number], zoom: number, pitch: number, bearing: number): FlightPose => ({ center, zoom, pitch, bearing });
	const speed = (center: [number, number], zoom: number, pitch: number, bearing: number): FlightPose => ({ center, zoom, pitch, bearing });
	const entry = Math.min(tuning.entry, away * 0.5);
	const orbit = tuning.orbit;
	const shots = [
		// The region still, at rest: the only moment the camera stands still until the end.
		{ at: 0, pose: from, velocity: zero() },
		// Still high, already falling, and moving over ground fast enough to read as travel.
		{
			at: 3,
			pose: pose(polar(entry, theta0), 11.9, 34, -6),
			velocity: speed(travel(theta0 + 3, 1020, 230), 0.5, 3.2, -0.4),
		},
		// Past the coast and over the outskirts: the town has filled the frame.
		{
			at: 6.2,
			pose: pose(polar(orbit * 3.2, theta0 + 3), 14.15, 50, -10),
			velocity: speed(travel(theta0 + 6, 450, 155), 0.42, 2.4, -1),
		},
		// Roof height: close enough that walls, terraces and shadow read as volumes.
		{
			at: 8.8,
			pose: pose(polar(orbit + 120, theta0 + 12), tuning.close.zoom - 0.53, 57, -17),
			velocity: speed(travel(theta0 + 15, 140, 85), 0.18, 2, 2),
		},
		// The orbit. Constant radius, slow: the town turns under the camera because the
		// camera is going round it, so the same blocks are seen from a second and a third side.
		{
			at: 12.4,
			pose: pose(polar(orbit, theta0 + 30), tuning.close.zoom, tuning.close.pitch, -2),
			velocity: speed(travel(theta0 + 32, 0, 74), 0.02, 0.4, 4.2),
		},
		{
			at: 15.2,
			pose: pose(polar(orbit - 50, theta0 + 48), tuning.close.zoom - 0.06, tuning.close.pitch - 1, 14),
			velocity: speed(travel(theta0 + 50, 0, 58), -0.04, -0.5, 2),
		},
		// The pull-back to the frame the city page rests on: still moving, decelerating,
		// named by the same landing pose that recenter and reduced motion use.
		{ at: FLIGHT_SECONDS, pose: to, velocity: zero() },
	];
	return shots as FlightKnot[];
}

const channels = (p: FlightPose) => [...p.center, p.zoom, p.pitch, p.bearing];
const unpack = (v: number[]): FlightPose => ({ center: [v[0]!, v[1]!], zoom: v[2]!, pitch: v[3]!, bearing: v[4]! });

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
	// A choice bends the rest of the shot; it does not delete it. The tail keeps its
	// beats - the close pass and the orbit still happen - and only the landing that
	// closes the shot is replaced by where the reader pointed. Splicing at the
	// current pose AND velocity is what makes the bend continuous.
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
