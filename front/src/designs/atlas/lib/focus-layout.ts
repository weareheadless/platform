/**
 * Pure layout / safe-frame geometry for the Unfolded focus experiment (P04).
 *
 * All rectangles are in CSS pixels relative to the map rect. Occluders are the visible
 * interface surfaces (navigation, subject, comparison, sheet, controls, reading bounds). The
 * solver expands each by 12 px, finds the maximal free rectangles, keeps the one containing the
 * preferred target (or the largest viable alternative), and tests the whole projected lantern
 * box, not just its anchor. No DOM, no map and no clock: the browser adapter measures the
 * rectangles and applies the returned integer padding.
 */

export type Rect = { left: number; top: number; right: number; bottom: number };
export type Point = { x: number; y: number };
export type Padding = { top: number; right: number; bottom: number; left: number };

/** Extent of the R7 lantern around its projected anchor (roof point), in CSS px. */
export type MarkerBox = { left: number; right: number; top: number; bottom: number };

export const FOCUS_OCCLUDER_GAP = 12;
/** P02's measured lantern box: 244 px wide, 144 px tall including the ground shadow. */
export const FOCUS_MARKER: MarkerBox = { left: 122, right: 122, top: 132, bottom: 12 };
/** A clear frame smaller than this cannot honestly hold a map target. */
export const FOCUS_MIN_CLEAR = 96;

export const roundPx = (value: number) => Math.round(Number.isFinite(value) ? value : 0);

export function rect(left: number, top: number, right: number, bottom: number): Rect {
	return { left, top, right, bottom };
}

export function rectWidth(r: Rect): number {
	return Math.max(0, r.right - r.left);
}
export function rectHeight(r: Rect): number {
	return Math.max(0, r.bottom - r.top);
}
export function rectArea(r: Rect): number {
	return rectWidth(r) * rectHeight(r);
}
export function validRect(r: Rect): boolean {
	return rectWidth(r) > 0 && rectHeight(r) > 0;
}
export function expandRect(r: Rect, gap = FOCUS_OCCLUDER_GAP): Rect {
	return { left: r.left - gap, top: r.top - gap, right: r.right + gap, bottom: r.bottom + gap };
}
export function clipRect(r: Rect, bounds: Rect): Rect {
	return {
		left: Math.max(r.left, bounds.left),
		top: Math.max(r.top, bounds.top),
		right: Math.min(r.right, bounds.right),
		bottom: Math.min(r.bottom, bounds.bottom),
	};
}
export function containsPoint(r: Rect, p: Point): boolean {
	return p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
}
export function containsRect(outer: Rect, inner: Rect): boolean {
	return inner.left >= outer.left - 1e-6 && inner.top >= outer.top - 1e-6 && inner.right <= outer.right + 1e-6 && inner.bottom <= outer.bottom + 1e-6;
}

/** The lantern's screen box for an anchor point: it rises above and fans either side of the roof. */
export function markerRect(anchor: Point, marker: MarkerBox = FOCUS_MARKER): Rect {
	return {
		left: anchor.x - marker.left,
		top: anchor.y - marker.top,
		right: anchor.x + marker.right,
		bottom: anchor.y + marker.bottom,
	};
}

export function markerFits(clear: Rect, anchor: Point, marker: MarkerBox = FOCUS_MARKER): boolean {
	const box = markerRect(anchor, marker);
	return box.left >= clear.left - 1e-6 && box.right <= clear.right + 1e-6 && box.top >= clear.top - 1e-6 && box.bottom <= clear.bottom + 1e-6;
}

/** Clamp a preferred anchor into the clear rectangle so the whole marker box remains inside. */
export function clampAnchor(clear: Rect, preferred: Point, marker: MarkerBox = FOCUS_MARKER): Point | null {
	const minX = clear.left + marker.left;
	const maxX = clear.right - marker.right;
	const minY = clear.top + marker.top;
	const maxY = clear.bottom - marker.bottom;
	if (minX > maxX + 1e-6 || minY > maxY + 1e-6) return null;
	return {
		x: Math.min(maxX, Math.max(minX, preferred.x)),
		y: Math.min(maxY, Math.max(minY, preferred.y)),
	};
}

function cellBlocked(cell: Rect, blocked: Rect[]): boolean {
	const cx = (cell.left + cell.right) / 2;
	const cy = (cell.top + cell.bottom) / 2;
	for (const b of blocked) {
		if (cx > b.left && cx < b.right && cy > b.top && cy < b.bottom) return true;
	}
	return false;
}

/** Every maximal free rectangle of the canvas after subtracting the expanded occluders. */
export function maximalFreeRects(canvas: Rect, occluders: Rect[], gap = FOCUS_OCCLUDER_GAP): Rect[] {
	const blocked = occluders.map((r) => expandRect(r, gap)).map((r) => clipRect(r, canvas)).filter(validRect);
	if (!blocked.length) return [{ ...canvas }];
	const xs = [...new Set([canvas.left, canvas.right, ...blocked.flatMap((r) => [r.left, r.right])].filter((x) => x >= canvas.left && x <= canvas.right))].sort((a, b) => a - b);
	const ys = [...new Set([canvas.top, canvas.bottom, ...blocked.flatMap((r) => [r.top, r.bottom])].filter((y) => y >= canvas.top && y <= canvas.bottom))].sort((a, b) => a - b);
	const nx = xs.length - 1;
	const ny = ys.length - 1;
	if (nx < 1 || ny < 1) return [];
	const free: boolean[][] = Array.from({ length: nx }, (_, ix) =>
		Array.from({ length: ny }, (_, iy) => !cellBlocked(rect(xs[ix]!, ys[iy]!, xs[ix + 1]!, ys[iy + 1]!), blocked)),
	);
	const candidates: Rect[] = [];
	for (let ix = 0; ix < nx; ix += 1) {
		const row = new Array<boolean>(ny).fill(true);
		for (let jx = ix; jx < nx; jx += 1) {
			for (let iy = 0; iy < ny; iy += 1) row[iy] = row[iy]! && free[jx]![iy]!;
			let start = -1;
			for (let iy = 0; iy <= ny; iy += 1) {
				const open = iy < ny && row[iy];
				if (open && start < 0) start = iy;
				else if (!open && start >= 0) {
					candidates.push(rect(xs[ix]!, ys[start]!, xs[jx + 1]!, ys[iy]!));
					start = -1;
				}
			}
		}
	}
	// Keep only rectangles not contained in another candidate: those are the maximal ones.
	const unique = new Map<string, Rect>();
	for (const r of candidates) unique.set(`${r.left},${r.top},${r.right},${r.bottom}`, r);
	const all = [...unique.values()].filter(validRect);
	const maximal = all.filter((a) => !all.some((b) => b !== a && containsRect(b, a) && recipientStrictlyLarger(b, a)));
	return maximal.sort((a, b) => rectArea(b) - rectArea(a));
}
function recipientStrictlyLarger(b: Rect, a: Rect): boolean {
	return rectArea(b) > rectArea(a) + 1e-6;
}

export type FrameSolution = {
	ok: boolean;
	/** True when no clear frame could hold the lantern; the adapter offers/uses area view. */
	fallback: boolean;
	clearRect: Rect;
	targetPoint: Point;
	markerBox: Rect;
	padding: Padding;
	collapsed?: boolean;
};

export type FrameInput = {
	canvas: { width: number; height: number };
	/** Occluders in CSS px relative to the map rect (already measured, unexpanded). */
	occluders: Rect[];
	/** Preferred target position in CSS px relative to the map rect (e.g. 79% width / 50% height). */
	preferred: Point;
	marker?: MarkerBox;
	gap?: number;
	/** Minimum clear width/height to consider a rectangle viable. */
	minClear?: number;
};

/** Integer MapLibre padding that centres the camera on `anchor` inside a rectangle within `clear`. */
export function paddingFor(canvas: { width: number; height: number }, clear: Rect, anchor: Point): Padding {
	const halfW = Math.floor(Math.max(0, Math.min(anchor.x - clear.left, clear.right - anchor.x)));
	const halfH = Math.floor(Math.max(0, Math.min(anchor.y - clear.top, clear.bottom - anchor.y)));
	const left = Math.max(0, Math.min(canvas.width, Math.round(anchor.x - halfW)));
	const right = Math.max(0, Math.min(canvas.width, Math.round(canvas.width - (anchor.x + halfW))));
	const top = Math.max(0, Math.min(canvas.height, Math.round(anchor.y - halfH)));
	const bottom = Math.max(0, Math.min(canvas.height, Math.round(canvas.height - (anchor.y + halfH))));
	return { top, right, bottom, left };
}

/**
 * Solve the clear map frame for one measured layout. Deterministic: the same rects always
 * produce the same padding. The anchor is chosen so the whole projected lantern box fits.
 */
export function solveClearFrame(input: FrameInput): FrameSolution {
	const { canvas } = input;
	const marker = input.marker ?? FOCUS_MARKER;
	const minClear = input.minClear ?? FOCUS_MIN_CLEAR;
	const bounds = rect(0, 0, canvas.width, canvas.height);
	const free = maximalFreeRects(bounds, input.occluders, input.gap ?? FOCUS_OCCLUDER_GAP);
	const viable = free.filter((r) => rectWidth(r) >= minClear && rectHeight(r) >= minClear && clampAnchor(r, { x: r.left, y: r.top }, marker) !== null);
	const fallbackSolution = (): FrameSolution => {
		const largest = free[0] ?? bounds;
		const anchor = clampAnchor(largest, input.preferred, marker) ?? { x: (largest.left + largest.right) / 2, y: (largest.top + largest.bottom) / 2 };
		return {
			ok: false,
			fallback: true,
			clearRect: largest,
			targetPoint: anchor,
			markerBox: markerRect(anchor, marker),
			padding: paddingFor(canvas, largest, anchor),
		};
	};
	if (!viable.length) return fallbackSolution();
	// 1. A free rectangle containing the preferred target, with the whole lantern box at it.
	const containsPreferred = viable.filter((r) => containsPoint(r, input.preferred));
	for (const candidate of containsPreferred.sort((a, b) => rectArea(b) - rectArea(a))) {
		if (markerFits(candidate, input.preferred, marker)) {
			return {
				ok: true,
				fallback: false,
				clearRect: candidate,
				targetPoint: input.preferred,
				markerBox: markerRect(input.preferred, marker),
				padding: paddingFor(canvas, candidate, input.preferred),
			};
		}
	}
	// 2. Preferred is inside a free rect but its lantern box does not fit at that exact point:
	//    clamp inside that same rect only if the box still fits clear of all occluders.
	for (const candidate of containsPreferred.sort((a, b) => rectArea(b) - rectArea(a))) {
		const anchor = clampAnchor(candidate, input.preferred, marker);
		if (anchor) {
			return {
				ok: true,
				fallback: false,
				clearRect: candidate,
				targetPoint: anchor,
				markerBox: markerRect(anchor, marker),
				padding: paddingFor(canvas, candidate, anchor),
			};
		}
	}
	// 3. Otherwise the largest viable alternative.
	for (const candidate of viable.sort((a, b) => rectArea(b) - rectArea(a))) {
		const anchor = clampAnchor(candidate, {
			x: Math.min(candidate.right, Math.max(candidate.left, input.preferred.x)),
			y: Math.min(candidate.bottom, Math.max(candidate.top, input.preferred.y)),
		}, marker);
		if (anchor) {
			return {
				ok: true,
				fallback: false,
				clearRect: candidate,
				targetPoint: anchor,
				markerBox: markerRect(anchor, marker),
				padding: paddingFor(canvas, candidate, anchor),
			};
		}
	}
	return fallbackSolution();
}

/** Normalise MapLibre padding to rounded CSS pixels. */
export function normalizePadding(raw: Partial<Padding> | null | undefined): Padding {
	return {
		top: roundPx(Number(raw?.top ?? 0)),
		right: roundPx(Number(raw?.right ?? 0)),
		bottom: roundPx(Number(raw?.bottom ?? 0)),
		left: roundPx(Number(raw?.left ?? 0)),
	};
}

export function samePadding(a: Partial<Padding> | null | undefined, b: Partial<Padding> | null | undefined): boolean {
	if (!a || !b) return false;
	return roundPx(Number(a.top ?? 0)) === roundPx(Number(b.top ?? 0)) && roundPx(Number(a.right ?? 0)) === roundPx(Number(b.right ?? 0)) && roundPx(Number(a.bottom ?? 0)) === roundPx(Number(b.bottom ?? 0)) && roundPx(Number(a.left ?? 0)) === roundPx(Number(b.left ?? 0));
}

/**
 * Whether a measured padding should be sent. MapLibre's setPadding is a camera jump that
 * cancels an in-flight ease, so it is written only when it differs from both the last request
 * and the map's current padding.
 */
export function shouldSendPadding(lastRequest: Partial<Padding> | null | undefined, currentMapPadding: Partial<Padding> | null | undefined, next: Partial<Padding> | null | undefined): boolean {
	if (!next) return false;
	if (lastRequest && samePadding(lastRequest, next)) return false;
	if (currentMapPadding && samePadding(currentMapPadding, next)) return false;
	return true;
}

/** Row geometry transition when the comparison axis rescales between depths. */
export type AxisRow = { key: string; xPercent: number | null; available: boolean };
export function axisTransitions(oldRows: AxisRow[], newRows: AxisRow[]): { key: string; from: number | null; to: number | null; changed: boolean }[] {
	const oldByKey = new Map(oldRows.map((row) => [row.key, row]));
	const result: { key: string; from: number | null; to: number | null; changed: boolean }[] = [];
	for (const row of newRows) {
		const before = oldByKey.get(row.key);
		const from = before ? before.xPercent : null;
		const to = row.xPercent;
		const changed = Boolean(before) && from !== to && from !== null && to !== null && Math.abs(from - to) > 0.01;
		result.push({ key: row.key, from, to, changed });
	}
	return result;
}

export function axisDomainChanged(oldDomain: [number, number] | null | undefined, newDomain: [number, number] | null | undefined): boolean {
	if (!oldDomain || !newDomain) return Boolean(oldDomain) !== Boolean(newDomain);
	return Math.abs(oldDomain[0] - newDomain[0]) > 1e-6 || Math.abs(oldDomain[1] - newDomain[1]) > 1e-6;
}
