/**
 * Leader-line router. Pure and dependency-free: it runs in the page controller and in the unit test.
 *
 * A leader joins a listing's anchored pin to that listing's card. It is the panel's own border
 * extended: horizontal and vertical segments with 90° turns only, never a diagonal.
 *
 * axis "x" (desktop, card on the right): the simplest route is an L, up (or down) from the pin and
 * then across into the card edge. When the lines of several listings would cross or share a run,
 * a line becomes a Z/step route through a shared vertical bus just outside the card edge:
 *
 *   pin ─ rise ─ run to its own bus lane ─ move along the bus ─ run into its own card
 *
 * axis "y" (phone, card edge below): rise from the pin, run across, drop into the card edge.
 *
 * Lanes (bus lanes and rise levels) are spaced on `unit`; every coordinate is snapped to whole or
 * half pixels so a 1px stroke is crisp and meets a CSS border exactly. Several lines can exist at
 * once (future compare mode): they are placed so that none crosses or overlaps another.
 */

export type LeaderPoint = { x: number; y: number };
export type LeaderPin = { id: string; x: number; y: number; accent?: string };
/** A point on the card's edge: x/y where the stroke meets the card border. */
export type LeaderAnchor = {
	id: string;
	x: number;
	y: number;
	/**
	 * The stretch of the card edge (y range for axis "x", x range for axis "y") the line may land on.
	 * A pin already level with it gets a straight line instead of a small jog.
	 */
	span?: [number, number];
};
export type LeaderRouteOptions = {
	axis?: "x" | "y";
	/** Lane spacing and rise step unit, px (the UI's spacing unit). */
	unit?: number;
	/** Distance from the card edge to the first bus lane, px. */
	bus?: number;
	/** Number of bus lanes / rise levels to try. */
	lanes?: number;
	/** Radius of the pin's ring: the line starts on its rim, not at its centre. */
	startOffset?: number;
	/** Snap grid, px. 0.5 keeps a 1px stroke crisp. */
	snap?: number;
	/**
	 * "fixed" (default): each pin goes to the card with its own id.
	 * "auto": the cards are slots; the router chooses which pin takes which slot (up to 6 pins) so
	 * that no two lines cross. The chosen card is reported as `anchorId`; the caller orders its
	 * cards accordingly. Needed when the cards' order is free, as in a compare list.
	 */
	assign?: "fixed" | "auto";
};
export type LeaderRoute = {
	id: string;
	accent: string | null;
	/** Ring rim first, card edge last; consecutive points are one horizontal or vertical segment. */
	points: LeaderPoint[];
	/** "L", "Z" (bus) or "U" (phone). */
	shape: string;
	/** Bus lane used (0-based), or -1 for an L / phone route. */
	lane: number;
	conflicts: number;
	/** The card this line ends on (its own id in "fixed" mode). */
	anchorId: string;
};

type Pt = [number, number];
type Seg = { a: Pt; b: Pt };

const EPS = 1e-6;

function segmentsOf(points: Pt[]): Seg[] {
	const out: Seg[] = [];
	for (let i = 0; i < points.length - 1; i++) out.push({ a: points[i], b: points[i + 1] });
	return out;
}

function cross(o: Pt, a: Pt, b: Pt) {
	return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}
function onSeg(a: Pt, b: Pt, p: Pt) {
	return Math.min(a[0], b[0]) - EPS <= p[0] && p[0] <= Math.max(a[0], b[0]) + EPS && Math.min(a[1], b[1]) - EPS <= p[1] && p[1] <= Math.max(a[1], b[1]) + EPS;
}
/** True when two segments share any point (crossing, touching or collinear overlap). */
export function segmentsMeet(s: Seg, t: Seg): boolean {
	const d1 = cross(t.a, t.b, s.a);
	const d2 = cross(t.a, t.b, s.b);
	const d3 = cross(s.a, s.b, t.a);
	const d4 = cross(s.a, s.b, t.b);
	if (((d1 > EPS && d2 < -EPS) || (d1 < -EPS && d2 > EPS)) && ((d3 > EPS && d4 < -EPS) || (d3 < -EPS && d4 > EPS))) return true;
	if (Math.abs(d1) <= EPS && onSeg(t.a, t.b, s.a)) return true;
	if (Math.abs(d2) <= EPS && onSeg(t.a, t.b, s.b)) return true;
	if (Math.abs(d3) <= EPS && onSeg(s.a, s.b, t.a)) return true;
	if (Math.abs(d4) <= EPS && onSeg(s.a, s.b, t.b)) return true;
	return false;
}

/** Number of segment pairs, one from each polyline, that cross, touch or overlap. */
export function routeConflicts(a: LeaderPoint[], b: LeaderPoint[]): number {
	const sa = segmentsOf(a.map((p) => [p.x, p.y] as Pt));
	const sb = segmentsOf(b.map((p) => [p.x, p.y] as Pt));
	let n = 0;
	for (const s of sa) for (const t of sb) if (segmentsMeet(s, t)) n++;
	return n;
}

/** Every segment is strictly horizontal or vertical within `tol` px (no diagonals). */
export function segmentsAreOrthogonal(points: LeaderPoint[], tol = 0.5): boolean {
	for (let i = 0; i < points.length - 1; i++) {
		const dx = Math.abs(points[i + 1].x - points[i].x);
		const dy = Math.abs(points[i + 1].y - points[i].y);
		if (!(dx <= tol || dy <= tol)) return false;
	}
	return true;
}

function dedupe(points: Pt[]): Pt[] {
	const out: Pt[] = [points[0]];
	for (const p of points.slice(1)) {
		const last = out[out.length - 1];
		if (Math.abs(p[0] - last[0]) > EPS || Math.abs(p[1] - last[1]) > EPS) out.push(p);
	}
	// Merge collinear neighbours so a corner only exists where the line really turns.
	const merged: Pt[] = [out[0]];
	for (let i = 1; i < out.length; i++) {
		const prev = merged[merged.length - 1];
		const next = out[i + 1];
		const cur = out[i];
		if (next && ((Math.abs(prev[0] - cur[0]) <= EPS && Math.abs(cur[0] - next[0]) <= EPS) || (Math.abs(prev[1] - cur[1]) <= EPS && Math.abs(cur[1] - next[1]) <= EPS))) continue;
		merged.push(cur);
	}
	return merged;
}

type Candidate = { pts: Pt[]; shape: string; lane: number };

function candidatesFor(axis: "x" | "y", p: Pt, a: Pt, span: [number, number] | null, o: { unit: number; bus: number; lanes: number; ring: number }): Candidate[] {
	const { unit, bus, lanes, ring } = o;
	const out: Candidate[] = [];
	const [px, py] = p;
	const [ax, ay] = a;
	// A first segment shorter than the ring would start inside it; rises are at least ring + unit.
	const clearance = ring + unit;
	const steps = [-1, 0, 1, -2, 2, -3, 3, -4, 4].slice(0, lanes * 2 + 1);
	if (axis === "x") {
		const dy = ay - py;
		// Level with the card's header already: one straight run, no jog.
		if (span && py >= span[0] && py <= span[1] && ax - px > ring + unit) out.push({ pts: [p, [ax, py]], shape: "I", lane: -1 });
		// L: straight up/down from the pin, then across into the card.
		if (Math.abs(dy) <= EPS || Math.abs(dy) >= clearance) out.push({ pts: [p, [px, ay], a], shape: "L", lane: -1 });
		for (let lane = 0; lane < lanes; lane++) {
			const bx = ax - bus - lane * unit;
			if (bx <= px + unit) continue;
			for (const step of steps) {
				const ry = py + step * 2 * unit;
				if (step !== 0 && Math.abs(ry - py) < clearance) continue;
				if (Math.abs(ry - ay) <= EPS && step !== 0) continue;
				if (Math.abs(ry - ay) < unit * 2 && Math.abs(ry - ay) > EPS) continue;
				out.push({ pts: [p, [px, ry], [bx, ry], [bx, ay], a], shape: "Z", lane });
			}
		}
	} else {
		// Phone: rise from the pin, run across, drop into the card edge.
		if (span && px >= span[0] && px <= span[1] && ay - py > ring + unit) out.push({ pts: [p, [px, ay]], shape: "I", lane: -1 });
		if (Math.abs(ax - px) > EPS) {
			for (let k = 0; k < lanes; k++) {
				const ry = py - clearance - k * unit;
				out.push({ pts: [p, [px, ry], [ax, ry], a], shape: "U", lane: k });
			}
			out.push({ pts: [p, [ax, py], a], shape: "L", lane: -1 });
			for (let k = 1; k < lanes; k++) {
				const ry = py + clearance + k * unit;
				if (ry < ay - unit) out.push({ pts: [p, [px, ry], [ax, ry], a], shape: "U", lane: lanes + k });
			}
		} else {
			out.push({ pts: [p, a], shape: "L", lane: -1 });
		}
	}
	return out;
}

function routeFixed(pins: LeaderPin[], anchors: LeaderAnchor[], options: LeaderRouteOptions): LeaderRoute[] {
	const axis = options.axis ?? "x";
	const unit = options.unit ?? 8;
	const bus = options.bus ?? 14;
	const lanes = options.lanes ?? 6;
	const ring = options.startOffset ?? 0;
	const grid = options.snap ?? 0.5;
	const snap = (n: number) => Math.round(n / grid) * grid;
	const byId = new Map(anchors.map((a) => [a.id, a]));
	const paired = pins.map((pin) => ({ pin, card: byId.get(pin.id) })).filter((p): p is { pin: LeaderPin; card: LeaderAnchor } => Boolean(p.card));
	const order = [...paired].sort((p, q) => {
		const pv = axis === "x" ? p.card.y : p.card.x;
		const qv = axis === "x" ? q.card.y : q.card.x;
		return pv - qv || p.pin.id.localeCompare(q.pin.id);
	});

	const cands = order.map(({ pin, card }) => {
		const p: Pt = [snap(pin.x), snap(pin.y)];
		const a: Pt = [snap(card.x), snap(card.y)];
		const sp: [number, number] | null = card.span ? [snap(card.span[0]), snap(card.span[1])] : null;
		const list = candidatesFor(axis, p, a, sp, { unit, bus, lanes, ring }).map((c) => {
			const pts = dedupe(c.pts);
			return { ...c, pts, poly: pts.map(([x, y]) => ({ x, y })) };
		});
		if (!list.length) list.push({ pts: [p, a], shape: "L", lane: -1, poly: [{ x: p[0], y: p[1] }, { x: a[0], y: a[1] }] });
		return list;
	});

	// Greedy first pass in card order, then coordinate descent, then a joint search for any pair
	// that still conflicts. Ties keep the simplest candidate (L before Z, nearest lane first).
	const pick = cands.map(() => 0);
	const costOf = (i: number, c: number) => {
		let n = 0;
		for (let j = 0; j < cands.length; j++) if (j !== i) n += routeConflicts(cands[i][c].poly, cands[j][pick[j]].poly);
		return n;
	};
	for (let i = 0; i < cands.length; i++) {
		let best = 0;
		let bestCost = Infinity;
		for (let c = 0; c < cands[i].length; c++) {
			let n = 0;
			for (let j = 0; j < i; j++) n += routeConflicts(cands[i][c].poly, cands[j][pick[j]].poly);
			if (n < bestCost) {
				best = c;
				bestCost = n;
			}
			if (n === 0) break;
		}
		pick[i] = best;
	}
	for (let pass = 0; pass < 8; pass++) {
		let changed = false;
		for (let i = 0; i < cands.length; i++) {
			const current = costOf(i, pick[i]);
			if (current === 0) continue;
			let best = pick[i];
			let bestCost = current;
			for (let c = 0; c < cands[i].length; c++) {
				const n = c === pick[i] ? current : costOf(i, c);
				if (n < bestCost) {
					best = c;
					bestCost = n;
				}
			}
			if (best !== pick[i]) {
				pick[i] = best;
				changed = true;
			}
		}
		if (!changed) break;
	}
	for (let i = 0; i < cands.length; i++) {
		if (costOf(i, pick[i]) === 0) continue;
		for (let j = 0; j < cands.length; j++) {
			if (j === i || routeConflicts(cands[i][pick[i]].poly, cands[j][pick[j]].poly) === 0) continue;
			let bestPair: [number, number] | null = null;
			let bestTotal = costOf(i, pick[i]) + costOf(j, pick[j]);
			const keepI = pick[i];
			const keepJ = pick[j];
			for (let a = 0; a < cands[i].length; a++) {
				for (let b = 0; b < cands[j].length; b++) {
					pick[i] = a;
					pick[j] = b;
					const total = costOf(i, a) + costOf(j, b);
					if (total < bestTotal) {
						bestTotal = total;
						bestPair = [a, b];
					}
				}
			}
			pick[i] = bestPair ? bestPair[0] : keepI;
			pick[j] = bestPair ? bestPair[1] : keepJ;
		}
	}

	const result = new Map<string, LeaderRoute>();
	order.forEach(({ pin }, i) => {
		const chosen = cands[i][pick[i]];
		let pts = chosen.pts.map((p) => [...p] as Pt);
		// Start on the pin's ring rim, in the direction of the first segment.
		if (ring > 0 && pts.length >= 2) {
			const dx = Math.sign(pts[1][0] - pts[0][0]);
			const dy = Math.sign(pts[1][1] - pts[0][1]);
			const len = Math.abs(pts[1][0] - pts[0][0]) + Math.abs(pts[1][1] - pts[0][1]);
			if (len > ring) pts[0] = [pts[0][0] + dx * ring, pts[0][1] + dy * ring];
			else pts = pts.slice(1);
		}
		const points = pts.map(([x, y]) => ({ x, y }));
		result.set(pin.id, { id: pin.id, accent: pin.accent ?? null, points, shape: chosen.shape, lane: chosen.lane, conflicts: costOf(i, pick[i]), anchorId: pin.id });
	});
	return pins.map((pin) => result.get(pin.id)).filter((r): r is LeaderRoute => Boolean(r));
}

function permutations<T>(items: T[]): T[][] {
	if (items.length <= 1) return [items.slice()];
	const out: T[][] = [];
	items.forEach((item, i) => {
		for (const rest of permutations([...items.slice(0, i), ...items.slice(i + 1)])) out.push([item, ...rest]);
	});
	return out;
}

function totalLength(routes: LeaderRoute[]) {
	let n = 0;
	for (const r of routes) for (let i = 0; i < r.points.length - 1; i++) n += Math.abs(r.points[i + 1].x - r.points[i].x) + Math.abs(r.points[i + 1].y - r.points[i].y);
	return n;
}

/**
 * Route N pins to N cards. Returns one route per pin, in the input order of pins. The pairing is by
 * `id` (or chosen by the router with `assign: "auto"`); a pin without a card is skipped.
 */
export function routeLeaders(pins: LeaderPin[], anchors: LeaderAnchor[], options: LeaderRouteOptions = {}): LeaderRoute[] {
	if (options.assign !== "auto" || pins.length < 2 || pins.length > 6 || anchors.length < pins.length) return routeFixed(pins, anchors, options);
	const axis = options.axis ?? "x";
	const v = (a: { x: number; y: number }) => (axis === "x" ? a.y : a.x);
	const slots = [...anchors].sort((p, q) => v(p) - v(q)).slice(0, pins.length);
	let best: { routes: LeaderRoute[]; conflicts: number; length: number } | null = null;
	for (const perm of permutations(slots)) {
		const mapped = perm.map((slot, i) => ({ id: pins[i].id, x: slot.x, y: slot.y, slotId: slot.id }));
		const routes = routeFixed(pins, mapped, options).map((route) => ({ ...route, anchorId: mapped.find((m) => m.id === route.id)!.slotId }));
		let conflicts = 0;
		for (let i = 0; i < routes.length; i++) for (let j = i + 1; j < routes.length; j++) conflicts += routeConflicts(routes[i].points, routes[j].points);
		const length = totalLength(routes);
		if (!best || conflicts < best.conflicts || (conflicts === best.conflicts && length < best.length)) best = { routes, conflicts, length };
		if (conflicts === 0 && perm.every((slot, i) => slot === slots[i])) break;
	}
	return best ? best.routes : routeFixed(pins, anchors, options);
}
