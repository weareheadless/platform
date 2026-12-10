/**
 * The neighbourhood journey: scroll is the camera.
 *
 * A reader who keeps scrolling travels the area's homes in the order the list states them, and
 * the camera never stops to start again at a home. The whole journey is one continuous path:
 *
 *   progress p = -1       the area frame (what selecting the neighbourhood framed)
 *   progress p = 0 … n-1  the n homes of the journey, in list order
 *
 * Centre is a centripetal Catmull-Rom spline through those points, so the tangent is continuous
 * across every home — there is no corner where a step used to end. Zoom and pitch breathe
 * between them: narrow and steep at a home, a little wider and flatter at the midpoint, so the
 * reader sees where the journey is going. Both are analytic and have zero slope at each home,
 * which is what makes the whole camera C1 at a home, not only its position.
 *
 * Nothing here touches the map, the DOM or a clock: `propagate` takes a time delta and returns
 * a new progress, so every rule below is testable without a browser.
 */

export type JourneyPoint = { lng: number; lat: number; slug?: string };

export type JourneyPath = {
	/** The frame the area itself was framed with; the journey's first control point. */
	area: JourneyPoint;
	/** The homes with a published pin, in list order. */
	homes: JourneyPoint[];
};

export type JourneyFraming = {
	area: { zoom: number; pitch: number };
	home: { zoom: number; pitch: number };
};

export type JourneyPose = {
	center: [number, number];
	zoom: number;
	pitch: number;
	bearing: number;
};

/** Wheel/touch distance that carries the reader one home. */
export const JOURNEY_HOME_PX = 1150;
/** How far before a home (in homes) its pin starts to rise, and finishes sinking. */
export const JOURNEY_LEAD = 0.78;
/** How far either side of a home its pin stays fully up. */
export const JOURNEY_HOLD = 0.22;
/** The fastest the path is ever walked, in homes per second. A jump travels, it never cuts. */
export const JOURNEY_MAX_RATE = 2.2;
/** The scroll follow's time constant: how quickly the camera answers the wheel, in seconds. */
export const JOURNEY_TAU = 0.11;
/** Below this the path is at its target and the loop can stop. */
export const JOURNEY_SETTLE = 0.0004;
/** A home's record opens once its pin has started to rise, not one pixel earlier. */
export const JOURNEY_SELECT_AT = JOURNEY_LEAD;
export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
export const clamp01 = (value: number) => clamp(value, 0, 1);
export const smoothstep = (t: number) => {
	const x = clamp01(t);
	return x * x * (3 - 2 * x);
};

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
 * The camera's bank: a bird turning, settled north-up at every home.
 *
 * Between two homes the map rotates a few degrees into the curve, so the camera follows the
 * street it is travelling rather than sliding sideways across it. Three properties make it
 * safe to write every frame:
 *
 *   - exactly zero at every home, so a home is always read north-up (the sin^2 gate is zero
 *     at every integer and nowhere else);
 *   - zero within half a home of either end of the path, where the heading chord has no
 *     ground on one side and would report a turn that does not exist;
 *   - bounded rate, because the raw bank is smoothed over a home's width in progress and the
 *     gate's own slope is small, so no frame can twist the map.
 *
 * The sign is the path's: a right-hand turn banks positive (the map turns clockwise with the
 * bird), a left-hand turn negative.
 */
export const JOURNEY_BANK_DEG = 18;
/** Progress either side of a sample used for the two chords that measure the turn, in homes. */
const BANK_CHORD = 0.6;
/** How much of the measured turn becomes bank, before the cap. */
const BANK_SCALE = 0.75;
/** Above this turn the bank fades out: a hairpin is a brake, not a flick. */
const BANK_REVERSAL = 1.6;
/** The bank fades to nothing over this many homes at either end of the path. */
const BANK_END = 0.5;
/** The table's resolution in progress, and the widest rate it may ever change at. */
const BANK_STEP = 0.02;
const BANK_MAX_RATE = 38;
/** Blur taps either side of a sample, in homes: the path is smoothed before it is banked. */
const BANK_BLUR = 0.18;

/**
 * A bank curve for one path, computed once.
 *
 * The turn is measured between two consecutive chords as a signed angle, blurred along the
 * path, gated to zero at every home (a home is read north-up), and finally rate-limited so no
 * frame can twist the map more than about a degree and a half at the journey's full speed.
 * Building it once and interpolating is what makes that guarantee cheap: a per-frame
 * evaluation would have to re-derive the whole window.
 */
const BANKS = new WeakMap<JourneyPath, { step: number; from: number; values: Float32Array }>();

function bankTable(path: JourneyPath): { step: number; from: number; values: Float32Array } | null {
	const cached = BANKS.get(path);
	if (cached) return cached;
	const count = path.homes.length;
	if (!count) return null;
	const last = count - 1;
	// The table covers the approach as well as the homes: p = -1 is the area frame, and the
	// leg from there into the first home turns like any other.
	const from = -1;
	const steps = Math.max(1, Math.round((last - from) / BANK_STEP));
	const step = (last - from) / steps;
	// The heading of the path over a window wide enough to span a bend...
	const heading = (at: number) => {
		const a = journeyCenter(path, at - BANK_CHORD);
		const b = journeyCenter(path, at + BANK_CHORD);
		const lat = ((a[1] + b[1]) / 2) * Math.PI / 180;
		return Math.atan2((b[0] - a[0]) * Math.cos(lat), b[1] - a[1]);
	};
	const wrap = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));
	const raw = new Float32Array(steps + 1);
	for (let i = 0; i <= steps; i += 1) {
		const p = from + i * step;
		// ...and the turn is how much that heading has changed by the time the window has
		// travelled one home: a corner banks, a straight leg does not.
		const angle = wrap(heading(p + BANK_CHORD) - heading(p - BANK_CHORD));
		const fade = 1 - smoothstep((Math.abs(angle) - BANK_REVERSAL) / 0.6);
		const end = Math.min(smoothstep((p + 1) / BANK_END), smoothstep((last - p) / BANK_END));
		raw[i] = JOURNEY_BANK_DEG * Math.tanh(angle * BANK_SCALE) * fade * end;
	}
	// Blur along the path, twice, with a box wide enough to erase the corner of one leg.
	const radius = Math.max(1, Math.round(BANK_BLUR / step));
	const blurred = new Float32Array(raw.length);
	for (let pass = 0; pass < 2; pass += 1) {
		const source = pass === 0 ? raw : blurred.slice();
		for (let i = 0; i <= steps; i += 1) {
			let total = 0;
			let weight = 0;
			for (let o = -radius; o <= radius; o += 1) {
				const j = Math.min(steps, Math.max(0, i + o));
				const w = radius + 1 - Math.abs(o);
				total += source[j]! * w;
				weight += w;
			}
			blurred[i] = total / weight;
		}
	}
	// Gate to zero at every home, then rate-limit the result: the two together are what the
	// camera can actually do.
	const values = new Float32Array(blurred.length);
	for (let i = 0; i <= steps; i += 1) {
		const p = from + i * step;
		const gate = Math.sin(Math.PI * p) ** 2;
		values[i] = blurred[i]! * gate * end0(p, last);
	}
	const limit = BANK_MAX_RATE * step;
	for (let i = 1; i <= steps; i += 1) {
		const delta = values[i]! - values[i - 1]!;
		if (delta > limit) values[i] = values[i - 1]! + limit;
		else if (delta < -limit) values[i] = values[i - 1]! - limit;
	}
	for (let i = steps - 1; i >= 0; i -= 1) {
		const delta = values[i + 1]! - values[i]!;
		if (delta > limit) values[i] = values[i + 1]! - limit;
		else if (delta < -limit) values[i] = values[i + 1]! + limit;
	}
	const table = { step, from, values };
	BANKS.set(path, table);
	return table;
}

const end0 = (p: number, last: number) => Math.min(smoothstep((p + 1) / BANK_END), smoothstep((last - p) / BANK_END));

/**
 * The camera's bank at progress p: a bird turning, settled north-up at every home. Zero before
 * the area frame and at every home, bounded in rate, and signed with the path's turn (a
 * right-hand turn banks positive).
 */
export function journeyBearing(path: JourneyPath, p: number): number {
	const count = path.homes.length;
	if (!Number.isFinite(p) || p < -1 || !count) return 0;
	const table = bankTable(path);
	if (!table) return 0;
	const exact = (p - table.from) / table.step;
	const i = Math.min(table.values.length - 2, Math.floor(exact));
	const t = exact - i;
	return table.values[i]! * (1 - t) + table.values[i + 1]! * t;
}

/**
 * The breathing zoom and pitch. At a home the camera is close and steep; halfway between two
 * homes it eases a little wider and flatter, so the next pin has room to appear. `1 + cos` has
 * zero slope at every integer, so the camera's rate of change is continuous through a home.
 */
export function journeyPose(path: JourneyPath, framing: JourneyFraming, p: number): JourneyPose {
	const center = journeyCenter(path, p);
	const breath = p < 0 ? smoothstep(p + 1) : 0.5 + 0.5 * Math.cos(2 * Math.PI * p);
	const zoom = p < 0
		? framing.area.zoom + (framing.home.zoom - framing.area.zoom) * breath
		: framing.area.zoom - 0.06 + (framing.home.zoom - (framing.area.zoom - 0.06)) * breath;
	const pitch = p < 0
		? framing.area.pitch + (framing.home.pitch - framing.area.pitch) * breath
		: framing.area.pitch - 4 + (framing.home.pitch - (framing.area.pitch - 4)) * breath;
	return { center, zoom, pitch, bearing: journeyBearing(path, p) };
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
