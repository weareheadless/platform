/**
 * Pure motion timing and interruption math for the Unfolded focus experiment (P04).
 *
 * The schedule windows are fractions of an already-running transition (plan §12), never
 * chained delays. The interruption helpers are pure functions of the live pose and velocity:
 * a redirect preserves position and velocity at the splice and can reverse direction without
 * a snap or a stale endpoint.
 */

export type MotionKind = "region-city" | "city-hood" | "hood-home" | "home-reverse" | "manual-forward";
export type Phase = { start: number; end: number };

export const FOCUS_MOTION_MS: Record<MotionKind, number> = {
	// Dashboard handover window for a region -> city entry; the map's opening shot keeps its own
	// established duration (arrival.ts FLIGHT_SECONDS) and is not shortened.
	"region-city": 1760,
	"city-hood": 720,
	"hood-home": 850,
	"home-reverse": 850,
	"manual-forward": 720,
};

export const FOCUS_WINDOWS: Record<MotionKind, Record<string, Phase>> = {
	"region-city": {
		baseline: { start: 0, end: 0.4 },
		cityValue: { start: 0.35, end: 0.7 },
		settle: { start: 0.7, end: 0.9 },
		photo: { start: 0, end: 0 },
	},
	"city-hood": {
		localColumn: { start: 0, end: 0.5 },
		thumbnail: { start: 0.35, end: 0.85 },
		sample: { start: 0.4, end: 0.85 },
		settle: { start: 0.85, end: 1 },
		photo: { start: 0.35, end: 0.85 },
	},
	"hood-home": {
		photo: { start: 0.1, end: 0.7 },
		beacon: { start: 0.35, end: 0.85 },
		settle: { start: 0.85, end: 1 },
	},
	"home-reverse": {
		photo: { start: 0.1, end: 0.7 },
		beacon: { start: 0.35, end: 0.85 },
		settle: { start: 0.85, end: 1 },
	},
	"manual-forward": {
		localColumn: { start: 0, end: 0.5 },
		thumbnail: { start: 0.35, end: 0.85 },
		sample: { start: 0.4, end: 0.85 },
		settle: { start: 0.85, end: 1 },
		photo: { start: 0.1, end: 0.7 },
	},
};

export const clamp01 = (t: number) => Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0));

export function progressOf(elapsedMs: number, kind: MotionKind): number {
	const ms = FOCUS_MOTION_MS[kind];
	return ms <= 0 ? 1 : clamp01(elapsedMs / ms);
}

/** Eased weight of one phase at normalized time t: 0 before start, 1 after end. */
export function phaseWeight(phase: Phase | undefined, t: number): number {
	if (!phase) return 0;
	const u = clamp01(t);
	if (phase.end <= phase.start) return u >= phase.end ? 1 : 0;
	const x = clamp01((u - phase.start) / (phase.end - phase.start));
	return x * x * (3 - 2 * x);
}

export function phaseValue(kind: MotionKind, name: string, t: number): number {
	return phaseWeight(FOCUS_WINDOWS[kind][name], t);
}

export type PoseLike = {
	center: [number, number];
	zoom: number;
	pitch: number;
	bearing: number;
};

const channelsOf = (pose: PoseLike) => [pose.center[0], pose.center[1], pose.zoom, pose.pitch, pose.bearing];
const poseFromChannels = (values: number[]): PoseLike => ({
	center: [values[0]!, values[1]!],
	zoom: values[2]!,
	pitch: values[3]!,
	bearing: values[4]!,
});

export const wrapDegrees = (angle: number) => ((angle + 540) % 360) - 180;

/** Unwrap an angle near a reference, so north is never crossed the long way round. */
export function unwrapNear(angle: number, reference: number): number {
	let value = angle;
	while (value - reference > 180) value -= 360;
	while (reference - value > 180) value += 360;
	return value;
}

/** Signed channel velocity between two poses (bearing unwrapped), per second. */
export function poseVelocity(prev: PoseLike, prevMs: number, next: PoseLike, nextMs: number): PoseLike {
	const dt = (nextMs - prevMs) / 1000;
	if (!(dt > 1e-6)) return { center: [0, 0], zoom: 0, pitch: 0, bearing: 0 };
	return {
		center: [(next.center[0] - prev.center[0]) / dt, (next.center[1] - prev.center[1]) / dt],
		zoom: (next.zoom - prev.zoom) / dt,
		pitch: (next.pitch - prev.pitch) / dt,
		bearing: unwrapNear(next.bearing, prev.bearing) - prev.bearing,
	};
}

/**
 * Hermite start correction. A base flight curve `base(u)` (u in 0..1, duration `ms`) starts
 * with derivative `ratePerU` per unit u. Adding `correction * h10(u)` leaves both endpoints
 * untouched and `h10'(0)=1`, `h10'(1)=0`, so the spliced curve keeps the live velocity at the
 * interruption and still arrives at rest.
 */
export function hermiteStart(u: number): number {
	const x = clamp01(u);
	return x * x * x - 2 * x * x + x;
}

export function velocityCorrection(baseRatePerU: number[], targetVelocityPerSec: number[], ms: number): number[] {
	const seconds = Math.max(0, ms) / 1000;
	return targetVelocityPerSec.map((velocity, index) => seconds * velocity - (baseRatePerU[index] ?? 0));
}

/**
 * Sample the base curve numerically to find its derivative per unit u at u=0, then return the
 * corrected pose at fraction u. Pure and deterministic; `sampleBase` abstracts the existing
 * flight/pose curve so the continuation retains its arc and bearing intent.
 */
export function correctedPose(sampleBase: (u: number) => PoseLike, targetVelocity: PoseLike, ms: number, u: number): PoseLike {
	const eps = 1e-4;
	const base0 = channelsOf(sampleBase(0));
	const base1 = channelsOf(sampleBase(eps));
	const baseAtU = channelsOf(sampleBase(u));
	const rate = base0.map((value, index) => (base1[index]! - value) / eps);
	// Unwrap the base curve's bearing derivative around its own start bearing.
	const bearingRate = unwrapNear(base1[4]!, base0[4]!) - base0[4]!;
	rate[4] = bearingRate / eps;
	const correction = velocityCorrection(rate, channelsOf(targetVelocity), ms);
	const h = hermiteStart(u);
	const corrected = baseAtU.map((value, index) => value + correction[index]! * h);
	return poseFromChannels(corrected);
}

/**
 * A redirect from an interrupted pose: keep the live position and velocity at u=0 and arrive
 * at the new destination with zero velocity. Uses a cubic Hermite per channel with centre
 * travel eased along a straight chord (a redirect bends the remaining curve; it does not
 * restart the shot).
 */
export function redirectPose(input: {
	from: PoseLike;
	velocity: PoseLike;
	to: PoseLike;
	ms: number;
	u: number;
}): PoseLike {
	const u = clamp01(input.u);
	const T = Math.max(0, input.ms) / 1000;
	const h00 = 2 * u * u * u - 3 * u * u + 1;
	const h10 = u * u * u - 2 * u * u + u;
	const h01 = -2 * u * u * u + 3 * u * u;
	const from = channelsOf(input.from);
	const to = channelsOf(input.to);
	const vel = channelsOf(input.velocity);
	// Bearing is unwrapped near the start so a redirect across north takes the short way.
	to[4] = unwrapNear(to[4]!, from[4]!);
	const values = from.map((value, index) => h00 * value + h10 * T * vel[index]! + h01 * to[index]!);
	return poseFromChannels(values);
}

/** Velocity of the redirect curve at fraction u, per second. */
export function redirectVelocity(input: { from: PoseLike; velocity: PoseLike; to: PoseLike; ms: number; u: number }): PoseLike {
	const u = clamp01(input.u);
	const T = Math.max(1e-6, input.ms) / 1000;
	const dh00 = 6 * u * u - 6 * u;
	const dh10 = 3 * u * u - 4 * u + 1;
	const dh01 = -6 * u * u + 6 * u;
	const from = channelsOf(input.from);
	const to = channelsOf(input.to);
	to[4] = unwrapNear(to[4]!, from[4]!);
	const vel = channelsOf(input.velocity);
	const values = from.map((value, index) => (dh00 * value + dh01 * to[index]!) / T + dh10 * vel[index]!);
	return poseFromChannels(values);
}

/**
 * Check one interruption at 10%, 50% or 90% of a transition. Returns the live pose/velocity
 * at the interruption and the redirect's start pose/velocity and whether position/velocity
 * are continuous (bearing unwrapped).
 */
export function interruptCheck(input: {
	baseAt: (u: number) => PoseLike;
	ms: number;
	atFraction: number;
	to: PoseLike;
	redirectMs?: number;
}) {
	const eps = 1e-4;
	const at = clamp01(input.atFraction);
	const live = input.baseAt(at);
	const next = input.baseAt(Math.min(1, at + eps));
	const rightVelocity = poseVelocity(live, 0, next, eps * input.ms);
	const redirectMs = input.redirectMs ?? input.ms;
	const curve = { from: live, velocity: rightVelocity, to: input.to, ms: redirectMs };
	const startPose = redirectPose({ ...curve, u: 0 });
	const startVelocity = redirectVelocity({ ...curve, u: 0 });
	const posGap = Math.max(
		Math.abs(startPose.center[0] - live.center[0]),
		Math.abs(startPose.center[1] - live.center[1]),
		Math.abs(startPose.zoom - live.zoom),
		Math.abs(startPose.pitch - live.pitch),
		Math.abs(unwrapNear(startPose.bearing, live.bearing) - live.bearing),
	);
	const velGap = Math.max(
		Math.abs(startVelocity.center[0] - rightVelocity.center[0]),
		Math.abs(startVelocity.center[1] - rightVelocity.center[1]),
		Math.abs(startVelocity.zoom - rightVelocity.zoom),
		Math.abs(startVelocity.pitch - rightVelocity.pitch),
		Math.abs(unwrapNear(startVelocity.bearing, rightVelocity.bearing) - rightVelocity.bearing),
	);
	return { at, live, velocity: rightVelocity, startPose, startVelocity, posGap, velGap, continuous: posGap < 1e-9 && velGap < 1e-6 };
}

/** A short, human-readable interruption label for evidence. */
export function interruptionCase(atFraction: number): "10%" | "50%" | "90%" {
	if (atFraction <= 0.2) return "10%";
	if (atFraction >= 0.8) return "90%";
	return "50%";
}
