/**
 * P06 world geometry builder — pure local-ENU CPU mesh.
 *
 * No DOM, no GL, no requests, no timers. Everything is deterministic from the fixture,
 * the kit version and the canonical feature/part identity. Input draw order, zoom,
 * locale and selection do not participate in any seed or ordering.
 */

import {
	canonicalFeatureKey,
	decodeFeatureRings,
	projectionOf,
	validateWorldFixture,
	type DecodedFeature,
	type DecodedPolygon,
	type DecodedRing,
	type FootprintFeatureInput,
	type Projection,
	type RoofSpec,
	type Vec2,
	type Vec3,
	type WorldFixtureInput,
} from "./fixture.ts";

export type MaterialName = "wall" | "slab-edge" | "interior-shadow" | "roof-cap" | "parapet";
export const MATERIAL_ORDER: readonly MaterialName[] = ["wall", "slab-edge", "interior-shadow", "roof-cap", "parapet"];

export type ArtParameters = {
	bayMinM: number;
	bayMaxM: number;
	cornerMarginM: number;
	insetMinM: number;
	insetMaxM: number;
	minOpeningHeightM: number;
	minOpeningWidthM: number;
	minPierM: number;
	parapetThicknessM: number;
	parapetRecessM: number;
	slabBandM: number;
	propSetbackM: number;
	propNeighbourClearanceM: number;
	propSeparationM: number;
	maxPropsPerRoof: number;
	propEligibilityPercent: number;
};

/** Starting art parameters from the build guide — not property facts. */
export const ART_PARAMETERS: ArtParameters = {
	bayMinM: 2.5,
	bayMaxM: 4.0,
	cornerMarginM: 0.35,
	insetMinM: 0.15,
	insetMaxM: 0.45,
	minOpeningHeightM: 0.8,
	minOpeningWidthM: 0.8,
	minPierM: 0.35,
	parapetThicknessM: 0.22,
	parapetRecessM: 0.32,
	slabBandM: 0.14,
	propSetbackM: 1.2,
	propNeighbourClearanceM: 0.45,
	propSeparationM: 0.8,
	maxPropsPerRoof: 2,
	propEligibilityPercent: 38,
};

/** Procedural neutral roof value ramp: L* 68.0–96.0, 24 distinct levels, a*=b*=0. */
export const NEUTRAL_ROOF_RAMP: readonly string[] = [
	"#a6a6a6", "#a9a9a9", "#acacac", "#b0b0b0", "#b3b3b3", "#b6b6b6",
	"#b9b9b9", "#bdbdbd", "#c0c0c0", "#c3c3c3", "#c7c7c7", "#cacaca",
	"#cecece", "#d1d1d1", "#d4d4d4", "#d8d8d8", "#dbdbdb", "#dfdfdf",
	"#e2e2e2", "#e6e6e6", "#e9e9e9", "#ececec", "#f0f0f0", "#f3f3f3",
];

/** Existing warm tan wall value ramp (P05 runtime WALL_HEX), reused as procedural albedo. */
export const WALL_TAN_RAMP: readonly string[] = ["#f4ead7", "#e9d6b6", "#dcc39c", "#c9a170", "#b07f52"];

export const MATERIAL_ALBEDO: Record<MaterialName | "roof-prop", string> = {
	wall: "#dcc39c",
	"slab-edge": "#c4ad88",
	"interior-shadow": "#5c584f",
	"roof-cap": "#cacaca",
	parapet: "#bdbdbd",
	"roof-prop": "#c0c0c0",
};

export const PROP_SIZES: Record<PropKind, [number, number, number]> = {
	vent: [0.6, 0.6, 0.5],
	tank: [0.84, 0.84, 1.2],
	shade: [1.7, 1.7, 1.9],
};

export type VisualFamily = "plaster" | "concrete" | "quiet";
export const VISUAL_FAMILIES: readonly VisualFamily[] = ["plaster", "concrete", "quiet"];
export type PropKind = "vent" | "tank" | "shade";
export const PROP_KINDS: readonly PropKind[] = ["vent", "tank", "shade"];

export type MeshGroup = { firstIndex: number; count: number; material: MaterialName; feature: string };
export type MeshBatch = { material: MaterialName; firstIndex: number; count: number; featureCount: number };
export type MeshInstanceGroup = { family: string; transforms: Float32Array; seeds: Uint32Array };
export type OpeningMeta = {
	feature: string;
	ringKind: "exterior" | "hole";
	edgeIndex: number;
	floor: number;
	bay: number;
	u0M: number;
	u1M: number;
	v0M: number;
	v1M: number;
	edgeLengthM: number;
	bayWidthM: number;
	widthM: number;
	heightM: number;
	insetM: number;
	terrace: boolean;
	edgeStartENU: [number, number];
	edgeEndENU: [number, number];
	normalENU: [number, number];
};
export type PropMeta = { feature: string; kind: PropKind; centerENU: [number, number, number]; sizeENU: [number, number, number]; seed: number; transformIndex: number };
export type FeatureMeta = {
	canonicalId: string;
	featureId: string;
	part: number;
	tile: string | null;
	family: VisualFamily;
	seed: number;
	kitVersion: string;
	heightM: number | null;
	heightStatus: "known" | "unknown";
	baseM: number;
	floorCount: number | null;
	openingMode: "recessed" | "material-only" | "deferred";
	roofType: "flat" | "gable";
	footprintAreaM2: number;
	triangulatedAreaM2: number;
	roofProjectedAreaM2: number;
	polygons: number;
	holes: number;
	shells: number;
	status: "built" | "deferred";
	clipStatus: "whole" | "reconstructed-from-neighbours" | "deferred";
	duplicateCount: number;
	materialTriangles: Partial<Record<MaterialName, number>>;
	openings: OpeningMeta[];
	parapet: boolean;
	props: PropMeta[];
	bounds: { minE: number; maxE: number; minN: number; maxN: number; minU: number; maxU: number } | null;
};
export type MeshGap = { canonicalId: string; part: number; reason: string; detail?: string };
export type BlockMesh = {
	key: string;
	revision: string;
	originLngLat: [number, number];
	kitVersion: string;
	positionsENU: Float32Array;
	normalsENU: Float32Array;
	uv: Float32Array;
	indices: Uint32Array;
	groups: MeshGroup[];
	batches: MeshBatch[];
	instances: MeshInstanceGroup[];
	instanceMeta: PropMeta[];
	features: FeatureMeta[];
	gaps: MeshGap[];
	bounds: { minE: number; maxE: number; minN: number; maxN: number; minU: number; maxU: number };
	vertexCount: number;
	triangleCount: number;
};
export type BuildOptions = {
	kitVersion?: string;
	expectedKitVersion?: string;
	expectedHashes?: Record<string, string>;
	expectedSchema?: string;
	openings?: boolean;
	parapets?: boolean;
	props?: boolean;
	propIds?: ReadonlySet<string>;
	terraces?: boolean;
	allowClippedReconstruction?: boolean;
	/** Explicitly ignored context: proves seeds/output are independent of view state. */
	zoom?: number;
	locale?: string;
	selection?: string;
};

export class GeometryError extends Error {
	code: string;
	constructor(code: string, message?: string) {
		super(message ?? code);
		this.name = "GeometryError";
		this.code = code;
	}
}

// ---------------------------------------------------------------------------
// Deterministic hashing and seeded variation
// ---------------------------------------------------------------------------

export function hashString32(input: string): number {
	let h = 2166136261 >>> 0;
	for (let i = 0; i < input.length; i += 1) {
		h ^= input.charCodeAt(i);
		h = Math.imul(h, 16777619) >>> 0;
	}
	// final avalanche
	h ^= h >>> 16;
	h = Math.imul(h, 2246822507) >>> 0;
	h ^= h >>> 13;
	h = Math.imul(h, 3266489909) >>> 0;
	h ^= h >>> 16;
	return h >>> 0;
}

export function featureSeed(canonicalId: string, part: number, kitVersion: string): number {
	return hashString32(`${kitVersion}|${canonicalId}|${part}`);
}

function mulberry32(seed: number) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** Deterministic visual family from canonical identity/part/kit version only. */
export function visualFamilyFor(canonicalId: string, part: number, kitVersion: string, heightM: number | null = null): VisualFamily {
	const seed = featureSeed(canonicalId, part, kitVersion);
	if (heightM !== null && heightM <= 6.5 && (seed & 1) === 0) return "quiet";
	const r = (seed >>> 8) % 100;
	if (r < 38) return "plaster";
	if (r < 76) return "concrete";
	return "quiet";
}

export function propSizeFor(kind: PropKind): [number, number, number] {
	return [PROP_SIZES[kind][0], PROP_SIZES[kind][1], PROP_SIZES[kind][2]];
}

// ---------------------------------------------------------------------------
// 2-D geometry helpers
// ---------------------------------------------------------------------------

const EPS = 1e-8;
const AREA_EPS = 1e-4;

const v2 = {
	sub: (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]],
	add: (a: Vec2, b: Vec2): Vec2 => [a[0] + b[0], a[1] + b[1]],
	scale: (a: Vec2, s: number): Vec2 => [a[0] * s, a[1] * s],
	dot: (a: Vec2, b: Vec2): number => a[0] * b[0] + a[1] * b[1],
	cross: (a: Vec2, b: Vec2): number => a[0] * b[1] - a[1] * b[0],
	len: (a: Vec2): number => Math.hypot(a[0], a[1]),
	dist: (a: Vec2, b: Vec2): number => Math.hypot(a[0] - b[0], a[1] - b[1]),
	norm: (a: Vec2): Vec2 | null => {
		const l = Math.hypot(a[0], a[1]);
		return l > EPS ? [a[0] / l, a[1] / l] : null;
	},
};

export function signedArea2(ring: Vec2[]): number {
	let s = 0;
	for (let i = 0; i < ring.length; i += 1) {
		const a = ring[i];
		const b = ring[(i + 1) % ring.length];
		s += a[0] * b[1] - b[0] * a[1];
	}
	return s * 0.5;
}

function samePoint(a: Vec2, b: Vec2, eps = 1e-7): boolean {
	return Math.abs(a[0] - b[0]) <= eps && Math.abs(a[1] - b[1]) <= eps;
}

function orient2(a: Vec2, b: Vec2, c: Vec2): number {
	return v2.cross(v2.sub(b, a), v2.sub(c, a));
}

function pointOnSegment(p: Vec2, a: Vec2, b: Vec2, eps = 1e-7): boolean {
	const ab = v2.sub(b, a);
	const ap = v2.sub(p, a);
	const l = v2.len(ab);
	if (l < eps) return v2.dist(p, a) <= eps;
	const cr = Math.abs(v2.cross(ab, ap)) / l;
	if (cr > eps) return false;
	const d = v2.dot(ap, ab) / (l * l);
	return d >= -eps && d <= 1 + eps;
}

function segmentsIntersect(a: Vec2, b: Vec2, c: Vec2, d: Vec2, eps = 1e-7): boolean {
	const o1 = orient2(a, b, c), o2 = orient2(a, b, d), o3 = orient2(c, d, a), o4 = orient2(c, d, b);
	const s = (x: number) => (Math.abs(x) <= eps ? 0 : x > 0 ? 1 : -1);
	if (s(o1) * s(o2) < 0 && s(o3) * s(o4) < 0) return true;
	if (s(o1) === 0 && pointOnSegment(c, a, b, eps)) return true;
	if (s(o2) === 0 && pointOnSegment(d, a, b, eps)) return true;
	if (s(o3) === 0 && pointOnSegment(a, c, d, eps)) return true;
	if (s(o4) === 0 && pointOnSegment(b, c, d, eps)) return true;
	return false;
}

export function ringSelfIntersects(ring: Vec2[]): boolean {
	const n = ring.length;
	if (n < 4) return false;
	for (let i = 0; i < n; i += 1) {
		const a = ring[i], b = ring[(i + 1) % n];
		for (let j = i + 1; j < n; j += 1) {
			if (j === i || (j + 1) % n === i || j === (i + 1) % n) continue;
			const c = ring[j], d = ring[(j + 1) % n];
			if (segmentsIntersect(a, b, c, d, 1e-8)) return true;
		}
	}
	return false;
}

export function pointInRing(p: Vec2, ring: Vec2[]): boolean {
	let inside = false;
	for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
		const a = ring[i], b = ring[j];
		if (pointOnSegment(p, a, b, 1e-8)) return true;
		const inter = (a[1] > p[1]) !== (b[1] > p[1]);
		if (inter) {
			const x = (b[0] - a[0]) * ((p[1] - a[1]) / (b[1] - a[1])) + a[0];
			if (p[0] < x) inside = !inside;
		}
	}
	return inside;
}

export function pointInPolygonSolid(p: Vec2, exterior: Vec2[], holes: Vec2[][]): boolean {
	if (!pointInRing(p, exterior)) return false;
	for (const h of holes) if (pointInRing(p, h)) return false;
	return true;
}

export function cleanRing(input: Vec2[]): Vec2[] {
	if (!Array.isArray(input)) throw new GeometryError("degenerate-ring", "ring must be array");
	const pts: Vec2[] = [];
	for (const p of input) {
		if (!Array.isArray(p) || p.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
			throw new GeometryError("non-finite-ring", "ring has a non-finite coordinate");
		}
		if (!pts.length || !samePoint(pts[pts.length - 1], p, 1e-9)) pts.push([p[0], p[1]]);
	}
	if (pts.length > 1 && samePoint(pts[0], pts[pts.length - 1], 1e-9)) pts.pop();
	if (pts.length < 3) throw new GeometryError("degenerate-ring", "ring has fewer than 3 distinct vertices");
	const area = signedArea2(pts);
	if (!Number.isFinite(area) || Math.abs(area) < AREA_EPS) throw new GeometryError("degenerate-ring", "ring area is zero/degenerate");
	if (ringSelfIntersects(pts)) throw new GeometryError("self-intersecting-ring", "ring self-intersects");
	return pts;
}

export function orientRing(ring: Vec2[], ccw: boolean): Vec2[] {
	const area = signedArea2(ring);
	const isCcw = area > 0;
	if (isCcw === ccw) return ring.slice();
	return ring.slice().reverse();
}

export function polygonArea(exterior: Vec2[], holes: Vec2[][]): number {
	let a = Math.abs(signedArea2(exterior));
	for (const h of holes) a -= Math.abs(signedArea2(h));
	return a;
}

function ringContains(outer: Vec2[], inner: Vec2[]): boolean {
	if (Math.abs(signedArea2(outer)) <= Math.abs(signedArea2(inner))) return false;
	for (const p of inner) if (!pointInRing(p, outer)) return false;
	// A representative interior point of the inner ring must also be inside.
	const c = innerCentroidApprox(inner);
	if (c && !pointInRing(c, outer)) return false;
	return true;
}

function innerCentroidApprox(ring: Vec2[]): Vec2 | null {
	const cx = ring.reduce((s, p) => s + p[0], 0) / ring.length;
	const cy = ring.reduce((s, p) => s + p[1], 0) / ring.length;
	return [cx, cy];
}

function triangleArea2(a: Vec2, b: Vec2, c: Vec2): number {
	return Math.abs(orient2(a, b, c)) * 0.5;
}

// ---------------------------------------------------------------------------
// Triangulation (ear clipping with containment-bridged holes)
// ---------------------------------------------------------------------------

function pointInTriangleInclusive(p: Vec2, a: Vec2, b: Vec2, c: Vec2): boolean {
	const d1 = orient2(a, b, p), d2 = orient2(b, c, p), d3 = orient2(c, a, p);
	const hasNeg = d1 < -1e-9 || d2 < -1e-9 || d3 < -1e-9;
	const hasPos = d1 > 1e-9 || d2 > 1e-9 || d3 > 1e-9;
	return !(hasNeg && hasPos);
}

function segmentBlocked(a: Vec2, b: Vec2, ring: Vec2[]): boolean {
	for (let i = 0; i < ring.length; i += 1) {
		const c = ring[i], d = ring[(i + 1) % ring.length];
		if (samePoint(a, c, 1e-7) || samePoint(a, d, 1e-7) || samePoint(b, c, 1e-7) || samePoint(b, d, 1e-7)) continue;
		if (segmentsIntersect(a, b, c, d, 1e-8)) return true;
	}
	return false;
}

function findBridge(ring: Vec2[], hole: Vec2[], holes: Vec2[][]): [number, number] {
	let best: [number, number] | null = null;
	let bestScore = Infinity;
	for (let oi = 0; oi < ring.length; oi += 1) {
		const a = ring[oi];
		for (let hi = 0; hi < hole.length; hi += 1) {
			const b = hole[hi];
			const mid: Vec2 = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
			if (!pointInRing(mid, ring)) continue;
			if (holes.some((h) => pointInRing(mid, h))) continue;
			if (segmentBlocked(a, b, ring)) continue;
			if (holes.some((h) => h !== hole && segmentBlocked(a, b, h))) continue;
			if (segmentBlocked(a, b, hole)) continue;
			// Avoid choosing a bridge that passes exactly through another hole vertex.
			let throughVertex = false;
			for (let k = 0; k < hole.length; k += 1) {
				if (k === hi || samePoint(hole[k], a, 1e-7) || samePoint(hole[k], b, 1e-7)) continue;
				if (pointOnSegment(hole[k], a, b, 1e-7)) { throughVertex = true; break; }
			}
			if (throughVertex) continue;
			for (let k = 0; k < ring.length; k += 1) {
				if (samePoint(ring[k], a, 1e-7) || samePoint(ring[k], b, 1e-7)) continue;
				if (pointOnSegment(ring[k], a, b, 1e-7)) { throughVertex = true; break; }
			}
			if (throughVertex) continue;
			const score = v2.dist(a, b);
			if (score < bestScore - 1e-9) { bestScore = score; best = [oi, hi]; }
		}
	}
	if (!best) throw new GeometryError("triangulation-bridge-failed", "no visible bridge from hole to shell");
	return best;
}

function diagonalBlocked(a: Vec2, c: Vec2, ring: Vec2[]): boolean {
	for (let i = 0; i < ring.length; i += 1) {
		const p = ring[i], q = ring[(i + 1) % ring.length];
		if (samePoint(a, p, 1e-7) || samePoint(a, q, 1e-7) || samePoint(c, p, 1e-7) || samePoint(c, q, 1e-7)) continue;
		if (segmentsIntersect(a, c, p, q, 1e-8)) return true;
	}
	return false;
}

function earClip(ring: Vec2[]): Vec2[][] {
	let pts = ring.map((p): Vec2 => [p[0], p[1]]);
	const tris: Vec2[][] = [];
	let guard = 0;
	while (pts.length > 3) {
		guard += 1;
		if (guard > 20000) throw new GeometryError("triangulation-failed", "ear clipping did not converge");
		let removedDup = false;
		for (let i = 0; i < pts.length; i += 1) {
			const j = (i + 1) % pts.length;
			if (samePoint(pts[i], pts[j], 1e-9)) {
				pts.splice(j, 1);
				removedDup = true;
				break;
			}
		}
		if (removedDup) continue;
		let ear = -1;
		const n = pts.length;
		for (let i = 0; i < n; i += 1) {
			const a = pts[(i - 1 + n) % n], b = pts[i], c = pts[(i + 1) % n];
			const cr = orient2(a, b, c);
			if (cr <= 1e-9) continue;
			let blocked = false;
			for (let j = 0; j < n; j += 1) {
				if (j === i || j === (i - 1 + n) % n || j === (i + 1) % n) continue;
				const p = pts[j];
				if (samePoint(p, a, 1e-8) || samePoint(p, b, 1e-8) || samePoint(p, c, 1e-8)) continue;
				if (pointInTriangleInclusive(p, a, b, c)) { blocked = true; break; }
			}
			if (blocked) continue;
			if (diagonalBlocked(a, c, pts)) continue;
			ear = i;
			tris.push([a, b, c]);
			pts.splice(i, 1);
			break;
		}
		if (ear >= 0) continue;
		// Remove a collinear vertex lying on its neighbours' segment.
		let removedCollinear = false;
		for (let i = 0; i < pts.length; i += 1) {
			const prev = pts[(i - 1 + pts.length) % pts.length], cur = pts[i], next = pts[(i + 1) % pts.length];
			if (Math.abs(orient2(prev, cur, next)) <= 1e-9 && pointOnSegment(cur, prev, next, 1e-7)) {
				pts.splice(i, 1);
				removedCollinear = true;
				break;
			}
		}
		if (!removedCollinear) throw new GeometryError("triangulation-failed", "no ear found");
	}
	if (pts.length === 3) {
		const [a, b, c] = pts;
		const cr = orient2(a, b, c);
		if (Math.abs(cr) > 1e-10) tris.push(cr > 0 ? [a, b, c] : [a, c, b]);
	}
	return tris;
}

/**
 * Triangulate an oriented polygon (exterior CCW, holes CW) with holes bridged by
 * visible containment pairs. Returns CCW 2-D triangles and validates area coverage.
 */
export function triangulatePolygon(exterior: Vec2[], holes: Vec2[][] = []): Vec2[][] {
	const ext = orientRing(exterior, true);
	// Preserve hole orientation and reject non-contained or overlapping holes.
	const holeRings = holes.map((h) => orientRing(h, false));
	for (const h of holeRings) {
		if (!ringContains(ext, h)) throw new GeometryError("hole-not-contained", "hole is not contained by exterior shell");
	}
	let bridged = ext;
	const remaining = holeRings.slice();
	// Deterministic order: process holes by right-most x descending then area descending.
	remaining.sort((a, b) => {
		const ax = Math.max(...a.map((p) => p[0])), bx = Math.max(...b.map((p) => p[0]));
		if (Math.abs(ax - bx) > 1e-9) return bx - ax;
		return Math.abs(signedArea2(b)) - Math.abs(signedArea2(a));
	});
	while (remaining.length) {
		const hole = remaining.shift() as Vec2[];
		const [oi, hi] = findBridge(bridged, hole, remaining);
		const next: Vec2[] = [];
		for (let k = 0; k <= oi; k += 1) next.push(bridged[k]);
		for (let k = hi; k < hole.length; k += 1) next.push(hole[k]);
		for (let k = 0; k <= hi; k += 1) next.push(hole[k]);
		for (let k = oi; k < bridged.length; k += 1) next.push(bridged[k]);
		bridged = next;
	}
	const tris = earClip(bridged);
	const expected = polygonArea(ext, holeRings);
	const measured = tris.reduce((s, t) => s + triangleArea2(t[0], t[1], t[2]), 0);
	if (Math.abs(measured - expected) > Math.max(1e-3, expected * 1e-4)) {
		throw new GeometryError("triangulation-area-mismatch", `cap area ${measured} != polygon area ${expected}`);
	}
	return tris;
}

// ---------------------------------------------------------------------------
// Roof axis and inward offset (parapets)
// ---------------------------------------------------------------------------

function convexHull(points: Vec2[]): Vec2[] {
	const pts = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
	const uniq: Vec2[] = [];
	for (const p of pts) if (!uniq.length || !samePoint(uniq[uniq.length - 1], p, 1e-9)) uniq.push(p);
	if (uniq.length <= 2) return uniq;
	const lower: Vec2[] = [];
	for (const p of uniq) {
		while (lower.length >= 2 && orient2(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
		lower.push(p);
	}
	const upper: Vec2[] = [];
	for (let i = uniq.length - 1; i >= 0; i -= 1) {
		const p = uniq[i];
		while (upper.length >= 2 && orient2(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
		upper.push(p);
	}
	lower.pop(); upper.pop();
	return lower.concat(upper);
}

/** Stable dominant building axis: minimum-area hull rectangle edge; deterministic tie break. */
export function dominantAxis(points: Vec2[]): Vec2 {
	const hull = convexHull(points);
	if (hull.length < 2) return [1, 0];
	let best: { area: number; axis: Vec2 } | null = null;
	for (let i = 0; i < hull.length; i += 1) {
		const a = hull[i], b = hull[(i + 1) % hull.length];
		const d = v2.sub(b, a);
		const len = v2.len(d);
		if (len < 1e-9) continue;
		let u: Vec2 = [d[0] / len, d[1] / len];
		if (u[0] < -1e-12 || (Math.abs(u[0]) <= 1e-12 && u[1] < 0)) u = [-u[0], -u[1]];
		const p: Vec2 = [-u[1], u[0]];
		let minU = Infinity, maxU = -Infinity, minP = Infinity, maxP = -Infinity;
		for (const q of hull) {
			const pu = v2.dot(q, u), pp = v2.dot(q, p);
			if (pu < minU) minU = pu; if (pu > maxU) maxU = pu;
			if (pp < minP) minP = pp; if (pp > maxP) maxP = pp;
		}
		const su = maxU - minU, sp = maxP - minP;
		const area = su * sp;
		const longAxis = su >= sp ? u : p;
		let axis: Vec2 = [longAxis[0], longAxis[1]];
		if (axis[0] < -1e-12 || (Math.abs(axis[0]) <= 1e-12 && axis[1] < 0)) axis = [-axis[0], -axis[1]];
		const angle = Math.atan2(axis[1], axis[0]);
		const key = { area, angle, ax: axis[0], ay: axis[1] };
		if (!best || key.area < best.area - 1e-7 || (Math.abs(key.area - best.area) <= 1e-7 && key.angle < Math.atan2(best.axis[1], best.axis[0]) - 1e-9)) {
			best = { area, axis };
		}
	}
	return best ? best.axis : [1, 0];
}

function offsetRingLeft(ring: Vec2[], dist: number): Vec2[] | null {
	const n = ring.length;
	const out: Vec2[] = [];
	for (let i = 0; i < n; i += 1) {
		const prev = ring[(i - 1 + n) % n], cur = ring[i], next = ring[(i + 1) % n];
		const e1 = v2.norm(v2.sub(cur, prev));
		const e2 = v2.norm(v2.sub(next, cur));
		if (!e1 || !e2) return null;
		const n1: Vec2 = [-e1[1], e1[0]];
		const n2: Vec2 = [-e2[1], e2[0]];
		const p1: Vec2 = [cur[0] + n1[0] * dist, cur[1] + n1[1] * dist];
		const p2: Vec2 = [cur[0] + n2[0] * dist, cur[1] + n2[1] * dist];
		const den = v2.cross(e1, e2);
		let q: Vec2;
		if (Math.abs(den) < 1e-9) {
			q = [(p1[0] + p2[0]) * 0.5, (p1[1] + p2[1]) * 0.5];
		} else {
			const t = v2.cross(v2.sub(p2, p1), e2) / den;
			q = [p1[0] + e1[0] * t, p1[1] + e1[1] * t];
		}
		if (v2.dist(q, cur) > Math.max(dist * 5, 2)) return null;
		out.push(q);
	}
	if (ringSelfIntersects(out)) return null;
	if (Math.abs(signedArea2(out)) < 1e-4) return null;
	return out;
}

type Polygon2 = { exterior: Vec2[]; holes: Vec2[][] };
type Offsets = { exterior: Vec2[]; holes: Vec2[][] };

function offsetPolygonForParapet(poly: Polygon2, thickness: number): Offsets | null {
	const exterior = orientRing(poly.exterior, true);
	const holes = poly.holes.map((h) => orientRing(h, false));
	const oe = offsetRingLeft(exterior, thickness);
	if (!oe) return null;
	if (signedArea2(oe) <= 0) return null;
	const oh: Vec2[][] = [];
	for (const h of holes) {
		const off = offsetRingLeft(h, thickness);
		if (!off) return null;
		if (Math.abs(signedArea2(off)) <= Math.abs(signedArea2(h))) return null;
		if (!ringContains(oe, off)) return null;
		// Expanded holes must not overlap one another.
		for (const other of oh) {
			if (ringContains(other, off) || ringContains(off, other)) return null;
			for (let i = 0; i < other.length; i += 1) {
				for (let j = 0; j < off.length; j += 1) {
					if (segmentsIntersect(other[i], other[(i + 1) % other.length], off[j], off[(j + 1) % off.length], 1e-8)) return null;
				}
			}
		}
		oh.push(off);
	}
	const deckArea = polygonArea(oe, oh);
	const originalArea = polygonArea(exterior, holes);
	if (!(deckArea > Math.max(0.5, originalArea * 0.15)) || !(deckArea < originalArea - 1e-4)) return null;
	return { exterior: oe, holes: oh };
}

// ---------------------------------------------------------------------------
// Geometry accumulators
// ---------------------------------------------------------------------------

type FeatureGeometry = {
	meta: FeatureMeta;
	byMaterial: Map<MaterialName, { pos: number[]; nor: number[]; uv: number[] }>;
};

function matStore(fg: FeatureGeometry, m: MaterialName) {
	let s = fg.byMaterial.get(m);
	if (!s) { s = { pos: [], nor: [], uv: [] }; fg.byMaterial.set(m, s); }
	return s;
}

function pushTri(
	fg: FeatureGeometry,
	m: MaterialName,
	a: Vec3,
	b: Vec3,
	c: Vec3,
	uvA: [number, number],
	uvB: [number, number],
	uvC: [number, number],
	desiredNormal?: Vec3,
) {
	const ab: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
	const ac: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
	let n: Vec3 = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
	const l = Math.hypot(n[0], n[1], n[2]);
	if (!(l > 1e-10)) return;
	n = [n[0] / l, n[1] / l, n[2] / l];
	if (desiredNormal) {
		const dl = Math.hypot(desiredNormal[0], desiredNormal[1], desiredNormal[2]);
		const dn: Vec3 = [desiredNormal[0] / dl, desiredNormal[1] / dl, desiredNormal[2] / dl];
		if (n[0] * dn[0] + n[1] * dn[1] + n[2] * dn[2] < 0) {
			const tb = b; b = c; c = tb;
			const tuv = uvB; uvB = uvC; uvC = tuv;
			n = [-n[0], -n[1], -n[2]];
		}
		// Store the requested unit normal (callers only pass outward/upward normals).
		n = dn;
	}
	const s = matStore(fg, m);
	s.pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
	s.nor.push(n[0], n[1], n[2], n[0], n[1], n[2], n[0], n[1], n[2]);
	s.uv.push(uvA[0], uvA[1], uvB[0], uvB[1], uvC[0], uvC[1]);
	fg.meta.materialTriangles[m] = (fg.meta.materialTriangles[m] ?? 0) + 1;
}

function pushQuad(
	fg: FeatureGeometry,
	m: MaterialName,
	a: Vec3, b: Vec3, c: Vec3, d: Vec3,
	uvA: [number, number], uvB: [number, number], uvC: [number, number], uvD: [number, number],
	desiredNormal?: Vec3,
) {
	pushTri(fg, m, a, b, c, uvA, uvB, uvC, desiredNormal);
	pushTri(fg, m, a, c, d, uvA, uvC, uvD, desiredNormal);
}

function pushTriUp(fg: FeatureGeometry, m: MaterialName, a: Vec3, b: Vec3, c: Vec3, axis: Vec2, uOrigin: Vec2 = [0, 0]) {
	const ax = axis[0], ay = axis[1];
	const uv = (p: Vec3): [number, number] => {
		const e = p[0] - uOrigin[0], n = p[1] - uOrigin[1];
		return [e * ax + n * ay, e * -ay + n * ax];
	};
	// Order CCW seen from +U.
	const cr = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
	if (cr > 1e-10) pushTri(fg, m, a, b, c, uv(a), uv(b), uv(c), [0, 0, 1]);
	else if (cr < -1e-10) pushTri(fg, m, a, c, b, uv(a), uv(c), uv(b), [0, 0, 1]);
}

// ---------------------------------------------------------------------------
// Preprocessing: clipped fragments, dedupe, ring organisation
// ---------------------------------------------------------------------------

type PreparedFeature = {
	input: FootprintFeatureInput;
	key: string;
	canonicalId: string;
	part: number;
	decoded: DecodedFeature;
	clipped: boolean;
	duplicateCount: number;
	clipStatus: FeatureMeta["clipStatus"];
};

function featureDecodedLocal(feature: FootprintFeatureInput, proj: Projection): { decoded: DecodedFeature | null; clipped: boolean; error?: string } {
	try {
		const decoded = decodeFeatureRings(feature, proj);
		const clipped = feature.clipped === true || decoded.touchesTileEdge;
		return { decoded, clipped };
	} catch (e) {
		return { decoded: null, clipped: feature.clipped === true, error: (e as Error).message };
	}
}

function ringSignature(ring: DecodedRing): string {
	return ring.enu.map((p) => `${p[0].toFixed(4)},${p[1].toFixed(4)}`).join(";");
}

function decodedSignature(dec: DecodedFeature): string {
	if (dec.polygons) return dec.polygons.map((p) => ringSignature(p.exterior) + "|" + p.holes.map(ringSignature).join("|")).sort().join("||");
	return (dec.rings ?? []).map(ringSignature).sort().join("||");
}

/** Conservative merge of two neighbouring clipped fragments with matching seam edge endpoints. */
function tryMergeFragmentPair(a: PreparedFeature, b: PreparedFeature): { exterior: Vec2[] } | null {
	if (!a.decoded.polygons || !b.decoded.polygons) return null;
	if (a.decoded.polygons.length !== 1 || b.decoded.polygons.length !== 1) return null;
	if (a.decoded.polygons[0].holes.length || b.decoded.polygons[0].holes.length) return null;
	const ra = a.decoded.polygons[0].exterior.enu;
	const rb = b.decoded.polygons[0].exterior.enu;
	if (ringSelfIntersects(ra) || ringSelfIntersects(rb)) return null;
	const ea = ra.map((p, i): [Vec2, Vec2] => [p, ra[(i + 1) % ra.length]]);
	const eb = rb.map((p, i): [Vec2, Vec2] => [p, rb[(i + 1) % rb.length]]);
	// Find exactly one opposite seam edge shared by identical endpoints.
	let sharedA = -1, sharedB = -1;
	for (let i = 0; i < ea.length; i += 1) {
		for (let j = 0; j < eb.length; j += 1) {
			const same = samePoint(ea[i][0], eb[j][1], 1e-6) && samePoint(ea[i][1], eb[j][0], 1e-6);
			if (same) {
				if (sharedA >= 0) return null;
				sharedA = i; sharedB = j;
			}
		}
	}
	if (sharedA < 0) return null;
	// Build merged ring by cancelling the shared seam edge.
	const ring: Vec2[] = [];
	// Start after sharedA in A, walk all A vertices except the seam endpoints duplication.
	for (let k = 1; k < ra.length; k += 1) ring.push(ra[(sharedA + k) % ra.length]);
	// Now ring ends at ra[sharedA] (seam start of B? Actually shared endpoints are ea[sharedA] and eb[sharedB]).
	// Walk B from vertex after sharedB's end to sharedB's start.
	for (let k = 1; k < rb.length; k += 1) ring.push(rb[(sharedB + k) % rb.length]);
	try {
		const cleaned = cleanRing(ring);
		if (ringSelfIntersects(cleaned)) return null;
		// Reject a merged ring that still touches the seam line more than at two points? Basic sanity:
		// its area must exceed both fragment areas minus small overlap tolerance.
		const area = Math.abs(signedArea2(cleaned));
		if (area < Math.max(Math.abs(signedArea2(ra)), Math.abs(signedArea2(rb))) - 1e-3) return null;
		return { exterior: cleaned };
	} catch {
		return null;
	}
}

type ResolvedFeature = {
	input: FootprintFeatureInput;
	canonicalId: string;
	part: number;
	key: string;
	decoded: DecodedFeature;
	duplicateCount: number;
	clipStatus: FeatureMeta["clipStatus"];
};

function prepareFeatures(fixture: WorldFixtureInput, proj: Projection, gaps: MeshGap[], allowMerge: boolean): ResolvedFeature[] {
	const groups = new Map<string, { input: FootprintFeatureInput; canonicalId: string; part: number; key: string; decoded: DecodedFeature | null; clipped: boolean; error?: string; order: number }[]>();
	for (let i = 0; i < fixture.features.length; i += 1) {
		const f = fixture.features[i];
		let key: string;
		try { key = canonicalFeatureKey(f); } catch (e) {
			gaps.push({ canonicalId: f.canonicalId ?? "", part: f.part ?? 0, reason: "invalid-stable-id", detail: (e as Error).message });
			continue;
		}
		const d = featureDecodedLocal(f, proj);
		if (!d.decoded) {
			gaps.push({ canonicalId: f.canonicalId ?? "", part: f.part ?? 0, reason: "invalid-footprint", detail: d.error });
			continue;
		}
		const arr = groups.get(key) ?? [];
		arr.push({ input: f, canonicalId: f.canonicalId ?? "", part: f.part ?? 0, key, decoded: d.decoded, clipped: d.clipped, error: d.error, order: i });
		groups.set(key, arr);
	}
	const resolved: ResolvedFeature[] = [];
	const keys = [...groups.keys()].sort();
	for (const key of keys) {
		const recs = groups.get(key) as { input: FootprintFeatureInput; canonicalId: string; part: number; key: string; decoded: DecodedFeature | null; clipped: boolean; order: number }[];
		const whol = recs.filter((r) => !r.clipped && r.decoded);
		const clipped = recs.filter((r) => r.clipped && r.decoded);
		const duplicateCount = recs.length;
		if (whol.length) {
			// Order-independent choice among duplicate whole records: canonical geometry signature.
			whol.sort((a, b) => decodedSignature(a.decoded as DecodedFeature).localeCompare(decodedSignature(b.decoded as DecodedFeature)) || String(a.input.featureId ?? "").localeCompare(String(b.input.featureId ?? "")));
			const chosen = whol[0];
			const base = chosen.input;
			const part = base.part ?? 0;
			resolved.push({ input: base, canonicalId: base.canonicalId ?? "", part, key, decoded: chosen.decoded as DecodedFeature, duplicateCount, clipStatus: "whole" });
			for (const c of clipped) gaps.push({ canonicalId: base.canonicalId ?? "", part, reason: "clipped-fragment-replaced-by-whole", detail: c.input.featureId ?? c.input.tile ?? undefined });
			continue;
		}
		// Only clipped fragments remain.
		if (allowMerge && clipped.length === 2) {
			const sorted = clipped.slice().sort((a, b) => decodedSignature(a.decoded as DecodedFeature).localeCompare(decodedSignature(b.decoded as DecodedFeature)));
			const merged = tryMergeFragmentPair(
				{ input: sorted[0].input, key, canonicalId: sorted[0].canonicalId, part: sorted[0].part, decoded: sorted[0].decoded as DecodedFeature, clipped: true, duplicateCount: 2, clipStatus: "reconstructed-from-neighbours" },
				{ input: sorted[1].input, key, canonicalId: sorted[1].canonicalId, part: sorted[1].part, decoded: sorted[1].decoded as DecodedFeature, clipped: true, duplicateCount: 2, clipStatus: "reconstructed-from-neighbours" },
			);
			if (merged) {
				// Convert merged ENU polygon back to lon/lat using the projection for metadata,
				// while keeping the exact ENU ring for geometry construction.
				const inv = (p: Vec2): Vec2 => [proj.originLngLat[0] + p[0] / proj.metresPerDegreeLon, proj.originLngLat[1] + p[1] / proj.metresPerDegreeLat];
				const enuExt = merged.exterior;
				const lonExt = enuExt.map(inv);
				const base = sorted[0].input;
				const synthesized: FootprintFeatureInput = { ...base, polygons: [{ exterior: lonExt, holes: [] }], clipped: false, tileConvention: undefined };
				const dec: DecodedFeature = { polygons: [{ exterior: { enu: enuExt, lonlat: lonExt, touchesTileEdge: false }, holes: [] }], rings: null, touchesTileEdge: false };
				resolved.push({ input: synthesized, canonicalId: base.canonicalId ?? "", part: base.part ?? 0, key, decoded: dec, duplicateCount, clipStatus: "reconstructed-from-neighbours" });
				continue;
			}
		}
		// Unreliable: never cap a tile cut as a wall; record a gap and retain native geometry.
		const base = clipped[0]?.input ?? recs[0].input;
		const part = base.part ?? 0;
		for (const c of clipped.length ? clipped : recs) {
			gaps.push({
				canonicalId: base.canonicalId ?? "",
				part,
				reason: "clipped-fragment-unreliable",
				detail: c.input.featureId ?? c.input.tile ?? undefined,
			});
		}
		resolved.push({ input: base, canonicalId: base.canonicalId ?? "", part, key, decoded: (clipped[0]?.decoded ?? recs[0].decoded) as DecodedFeature, duplicateCount, clipStatus: "deferred" });
	}
	resolved.sort((a, b) => a.canonicalId.localeCompare(b.canonicalId) || a.part - b.part);
	return resolved;
}

type CleanedPolygon = { exterior: Vec2[]; holes: Vec2[][] };

function organizeFeaturePolygons(decoded: DecodedFeature, canonicalId: string, part: number, gaps: MeshGap[]): CleanedPolygon[] {
	const cleaned: { ring: Vec2[]; hint: "exterior" | "hole" | null }[] = [];
	if (decoded.polygons) {
		for (const p of decoded.polygons) {
			try {
				cleaned.push({ ring: cleanRing(p.exterior.enu), hint: "exterior" });
			} catch (e) {
				gaps.push({ canonicalId, part, reason: (e as GeometryError).code ?? "degenerate-ring", detail: `shell: ${(e as Error).message}` });
			}
			for (const h of p.holes) {
				try {
					cleaned.push({ ring: cleanRing(h.enu), hint: "hole" });
				} catch (e) {
					gaps.push({ canonicalId, part, reason: (e as GeometryError).code ?? "degenerate-ring", detail: `hole: ${(e as Error).message}` });
				}
			}
		}
	} else if (decoded.rings) {
		for (const r of decoded.rings) {
			try {
				cleaned.push({ ring: cleanRing(r.enu), hint: null });
			} catch (e) {
				gaps.push({ canonicalId, part, reason: (e as GeometryError).code ?? "degenerate-ring", detail: (e as Error).message });
			}
		}
	}
	if (!cleaned.length) return [];
	// Decide shell/hole roles by containment parity; explicit hints are honoured only to
	// resolve equal-depth candidates, and every hole is still associated by containment.
	const n = cleaned.length;
	const contains: boolean[][] = cleaned.map(() => new Array(n).fill(false));
	for (let i = 0; i < n; i += 1) {
		for (let j = 0; j < n; j += 1) {
			if (i === j) continue;
			if (ringContains(cleaned[i].ring, cleaned[j].ring)) contains[i][j] = true;
		}
	}
	const depth = cleaned.map((_, j) => contains.reduce((s, row, i) => s + (i !== j && row[j] ? 1 : 0), 0));
	const exteriors: { idx: number; ring: Vec2[] }[] = [];
	const holes: { idx: number; ring: Vec2[] }[] = [];
	for (let i = 0; i < n; i += 1) {
		const hint = cleaned[i].hint;
		const isExterior = hint ? hint === "exterior" : depth[i] % 2 === 0;
		if (isExterior) {
			// An explicit exterior nested inside another exterior is still its own shell.
			exteriors.push({ idx: i, ring: orientRing(cleaned[i].ring, true) });
		} else {
			holes.push({ idx: i, ring: orientRing(cleaned[i].ring, false) });
		}
	}
	const polygons: CleanedPolygon[] = exteriors.map((e) => ({ exterior: e.ring, holes: [] }));
	for (const h of holes) {
		let best = -1;
		let bestArea = Infinity;
		for (let e = 0; e < exteriors.length; e += 1) {
			if (!ringContains(exteriors[e].ring, h.ring)) continue;
			const a = Math.abs(signedArea2(exteriors[e].ring));
			if (a < bestArea) { bestArea = a; best = e; }
		}
		if (best < 0) {
			gaps.push({ canonicalId, part, reason: "hole-not-contained", detail: `hole ${h.idx} is not contained by any exterior shell` });
			continue;
		}
		// Reject intersecting holes.
		const existing = polygons[best].holes;
		let overlaps = false;
		for (const other of existing) {
			if (ringContains(other, h.ring) || ringContains(h.ring, other)) { overlaps = true; break; }
			for (let i = 0; i < other.length && !overlaps; i += 1) {
				for (let j = 0; j < h.ring.length; j += 1) {
					if (segmentsIntersect(other[i], other[(i + 1) % other.length], h.ring[j], h.ring[(j + 1) % h.ring.length], 1e-8)) { overlaps = true; break; }
				}
			}
		}
		if (overlaps) {
			gaps.push({ canonicalId, part, reason: "overlapping-holes", detail: `hole ${h.idx} overlaps another hole` });
			continue;
		}
		polygons[best].holes.push(h.ring);
	}
	// Drop shells that became invalid (area <= 0).
	return polygons.filter((p) => polygonArea(p.exterior, p.holes) > AREA_EPS);
}

// ---------------------------------------------------------------------------
// Openings, walls, recesses, roofs and props
// ---------------------------------------------------------------------------

function fitBays(usable: number, target: number): { count: number; width: number } | null {
	const minB = ART_PARAMETERS.bayMinM, maxB = ART_PARAMETERS.bayMaxM;
	if (usable < minB - 1e-9) return null;
	const nMin = Math.ceil(usable / maxB - 1e-9);
	const nMax = Math.floor(usable / minB + 1e-9);
	if (nMax < 1 || nMin > nMax) return null;
	let n = Math.round(usable / target);
	n = Math.max(nMin, Math.min(nMax, n));
	const width = usable / n;
	if (width < minB - 1e-6 || width > maxB + 1e-6) return null;
	return { count: n, width };
}

type OpeningPlan = Omit<OpeningMeta, "edgeStartENU" | "edgeEndENU" | "normalENU">;

function planEdgeOpenings(
	edgeLength: number,
	edgeIndex: number,
	ringKind: "exterior" | "hole",
	floors: number,
	height: number,
	family: VisualFamily,
	seed: number,
	isLongestEdge: boolean,
	canonicalId: string,
	terraceEnabled: boolean,
): OpeningPlan[] {
	const rng = mulberry32(seed ^ Math.imul(edgeIndex + 1, 0x9e3779b1) ^ (ringKind === "exterior" ? 1 : 2));
	const usable = edgeLength - 2 * ART_PARAMETERS.cornerMarginM;
	if (usable <= 0) return [];
	const targetBay = ART_PARAMETERS.bayMinM + 0.25 + rng() * (ART_PARAMETERS.bayMaxM - ART_PARAMETERS.bayMinM - 0.5);
	const fit = fitBays(usable, targetBay);
	if (!fit) return [];
	const floorH = height / floors;
	if (!(floorH >= 2.2 && floorH <= 5.0)) return [];
	const bayW = fit.width;
	const openW = Math.min(Math.max(bayW * 0.58, ART_PARAMETERS.minOpeningWidthM), bayW - 0.7);
	if (openW < ART_PARAMETERS.minOpeningWidthM || bayW - openW < ART_PARAMETERS.minPierM) return [];
	const sill = Math.min(1.0, Math.max(0.5, floorH * 0.28));
	const baseOpenH = Math.min(1.9, Math.max(1.1, floorH * 0.5));
	const openH = Math.min(baseOpenH, floorH - sill - 0.35);
	if (openH < ART_PARAMETERS.minOpeningHeightM) return [];
	const insetBase = family === "plaster" ? 0.38 + rng() * 0.07 : 0.18 + rng() * 0.10;
	const inset = Math.min(ART_PARAMETERS.insetMaxM, Math.max(ART_PARAMETERS.insetMinM, insetBase));
	const out: OpeningPlan[] = [];
	for (let floor = 0; floor < floors; floor += 1) {
		for (let bay = 0; bay < fit.count; bay += 1) {
			const uStart = ART_PARAMETERS.cornerMarginM + bay * bayW + (bayW - openW) * 0.5;
			const uEnd = uStart + openW;
			const v0 = floor * floorH + sill;
			const v1 = v0 + openH;
			const terrace = terraceEnabled && family === "concrete" && floors >= 2 && isLongestEdge && bay === 0 && floor === Math.min(1, floors - 1);
			out.push({
				feature: canonicalId,
				ringKind,
				edgeIndex,
				floor,
				bay,
				u0M: uStart,
				u1M: uEnd,
				v0M: v0,
				v1M: v1,
				edgeLengthM: edgeLength,
				bayWidthM: bayW,
				widthM: openW,
				heightM: openH,
				insetM: terrace ? Math.min(ART_PARAMETERS.insetMaxM, 0.42) : inset,
				terrace,
			});
		}
	}
	return out;
}

function reliableHeight(feature: FootprintFeatureInput): number | null {
	const raw = feature.heightM !== undefined ? feature.heightM : feature.properties?.height;
	if (raw === null || raw === undefined || raw === "") return null;
	const h = Number(raw);
	return Number.isFinite(h) && h > 0 ? h : null;
}

function reliableFloors(feature: FootprintFeatureInput, height: number | null): number | null {
	const raw = feature.floorCount !== undefined ? feature.floorCount : feature.properties?.floorCount;
	if (raw === null || raw === undefined) return null;
	const n = Number(raw);
	if (!Number.isInteger(n) || n < 1) return null;
	if (height === null) return null;
	const fh = height / n;
	if (!(fh >= 2.2 && fh <= 5.0)) return null;
	return n;
}

function edgeNormal(a: Vec2, b: Vec2, length: number): Vec2 {
	return [(b[1] - a[1]) / length, -(b[0] - a[0]) / length];
}

function buildFeature(
	input: FootprintFeatureInput,
	canonicalId: string,
	part: number,
	decoded: DecodedFeature,
	duplicateCount: number,
	clipStatus: FeatureMeta["clipStatus"],
	kitVersion: string,
	proj: Projection,
	opts: Required<Pick<BuildOptions, "openings" | "parapets" | "props" | "terraces">>,
	gaps: MeshGap[],
): { fg: FeatureGeometry | null; meta: FeatureMeta; footprintPolys: { exterior: Vec2[]; holes: Vec2[][] }[]; deckPolys: { exterior: Vec2[]; holes: Vec2[][]; z: number }[]; flatRoof: boolean } {
	const seed = featureSeed(canonicalId, part, kitVersion);
	const heightM = reliableHeight(input);
	const baseM = Number.isFinite(input.baseM ?? 0) ? ((input.baseM ?? 0) as number) : 0;
	const roofSpec: RoofSpec = input.roof ?? { type: "flat" };
	const roofType = roofSpec.type === "gable" ? "gable" : "flat";
	const family = visualFamilyFor(canonicalId, part, kitVersion, heightM);
	const meta: FeatureMeta = {
		canonicalId,
		featureId: String(input.featureId ?? canonicalId),
		part,
		tile: input.tile ?? null,
		family,
		seed,
		kitVersion,
		heightM,
		heightStatus: heightM === null ? "unknown" : "known",
		baseM,
		floorCount: null,
		openingMode: "material-only",
		roofType,
		footprintAreaM2: 0,
		triangulatedAreaM2: 0,
		roofProjectedAreaM2: 0,
		polygons: 0,
		holes: 0,
		shells: 0,
		status: "built",
		clipStatus,
		duplicateCount,
		materialTriangles: {},
		openings: [],
		parapet: false,
		props: [],
		bounds: null,
	};
	if (clipStatus === "deferred") {
		meta.status = "deferred";
		meta.openingMode = "deferred";
		return { fg: null, meta, footprintPolys: [], deckPolys: [], flatRoof: roofType === "flat" };
	}
	if (heightM === null) {
		meta.status = "deferred";
		meta.openingMode = "deferred";
		meta.clipStatus = "deferred";
		gaps.push({ canonicalId, part, reason: "unknown-height", detail: "height missing/unknown; no invented storeys" });
		return { fg: null, meta, footprintPolys: [], deckPolys: [], flatRoof: roofType === "flat" };
	}
	const polys = organizeFeaturePolygons(decoded, canonicalId, part, gaps);
	if (!polys.length) {
		meta.status = "deferred";
		meta.openingMode = "deferred";
		meta.clipStatus = "deferred";
		gaps.push({ canonicalId, part, reason: "no-valid-footprint", detail: "no valid exterior shell after ring cleaning" });
		return { fg: null, meta, footprintPolys: [], deckPolys: [], flatRoof: roofType === "flat" };
	}
	const fg: FeatureGeometry = { meta, byMaterial: new Map() };
	const floors = reliableFloors(input, heightM);
	meta.floorCount = floors;
	const recessedAllowed = opts.openings && floors !== null && family !== "quiet";
	const includesOpenings = recessedAllowed && heightM >= 2.2;
	const eaveZ = baseM + heightM;
	const footprintArea = polys.reduce((s, p) => s + polygonArea(p.exterior, p.holes), 0);
	meta.footprintAreaM2 = footprintArea;
	meta.polygons = polys.length;
	meta.shells = polys.length;
	meta.holes = polys.reduce((s, p) => s + p.holes.length, 0);

	// Verify hole containment and triangulate each polygon; accumulate wall and cap area.
	let triangulatedCapArea = 0;
	const roofTriAreaForCheck: number[] = [];

	for (const poly of polys) {
		const ax = dominantAxis(poly.exterior);
		const ringList: { ring: Vec2[]; kind: "exterior" | "hole" }[] = [
			{ ring: poly.exterior, kind: "exterior" },
			...poly.holes.map((h) => ({ ring: h, kind: "hole" as const })),
		];
		// Edge lengths per ring identify the longest edge for deterministic terrace placement.
		for (const { ring, kind } of ringList) {
			const n = ring.length;
			const edges = ring.map((a, i) => {
				const b = ring[(i + 1) % n];
				const len = v2.dist(a, b);
				return { a, b, len, tangent: len > EPS ? ([(b[0] - a[0]) / len, (b[1] - a[1]) / len] as Vec2) : ([0, 0] as Vec2) };
			});
			let longestIdx = -1, longestLen = -1;
			for (let i = 0; i < edges.length; i += 1) if (edges[i].len > longestLen + 1e-9) { longestLen = edges[i].len; longestIdx = i; }
			let cumulative = 0;
			for (let ei = 0; ei < edges.length; ei += 1) {
				const e = edges[ei];
				const len = e.len;
				if (len < 1e-7) continue;
				const nx = (e.b[1] - e.a[1]) / len, ny = -(e.b[0] - e.a[0]) / len;
				const normal: Vec3 = [nx, ny, 0];
				const tangent: Vec2 = [(e.b[0] - e.a[0]) / len, (e.b[1] - e.a[1]) / len];
				const uStart = cumulative;
				cumulative += len;
				const baseUV = (u: number, v: number): [number, number] => [uStart + u, v];
				const world = (u: number, v: number, off = 0): Vec3 => [
					e.a[0] + tangent[0] * u - nx * off,
					e.a[1] + tangent[1] * u - ny * off,
					baseM + v,
				];
				const plans = includesOpenings ? planEdgeOpenings(len, ei, kind, floors as number, heightM, family, seed, ei === longestIdx, canonicalId, opts.terraces) : [];
				if (!plans.length) {
					const a0 = world(0, 0), b0 = world(len, 0), b1 = world(len, heightM), a1 = world(0, heightM);
					pushQuad(fg, "wall", a0, b0, b1, a1, baseUV(0, 0), baseUV(len, 0), baseUV(len, heightM), baseUV(0, heightM), normal);
				} else {
					meta.openings.push(...plans.map(({ feature: _f, ...rest }) => ({
						feature: canonicalId,
						...rest,
						edgeStartENU: [e.a[0], e.a[1]] as [number, number],
						edgeEndENU: [e.b[0], e.b[1]] as [number, number],
						normalENU: [nx, ny] as [number, number],
					})));
					const xsSet = new Set<number>([0, len]);
					const ysSet = new Set<number>([0, heightM]);
					for (const p of plans) {
						xsSet.add(p.u0M); xsSet.add(p.u1M);
						ysSet.add(p.v0M); ysSet.add(p.v1M);
					}
					const slabBands: [number, number][] = [];
					if (family === "concrete" && floors && floors > 1) {
						for (let k = 1; k < floors; k += 1) {
							const line = (k * heightM) / floors;
							const half = ART_PARAMETERS.slabBandM * 0.5;
							const lo = Math.max(0, line - half), hi = Math.min(heightM, line + half);
							if (hi - lo > 1e-4) {
								ysSet.add(lo); ysSet.add(hi);
								slabBands.push([lo, hi]);
							}
						}
					}
					const xs = [...xsSet].filter((v) => Number.isFinite(v)).sort((a, b) => a - b).filter((v, i, arr) => i === 0 || Math.abs(v - arr[i - 1]) > 1e-7);
					const ys = [...ysSet].filter((v) => Number.isFinite(v)).sort((a, b) => a - b).filter((v, i, arr) => i === 0 || Math.abs(v - arr[i - 1]) > 1e-7);
					const insideOpening = (u: number, v: number): boolean => plans.some((p) => u > p.u0M + 1e-7 && u < p.u1M - 1e-7 && v > p.v0M + 1e-7 && v < p.v1M - 1e-7);
					for (let yi = 0; yi < ys.length - 1; yi += 1) {
						const v0 = ys[yi], v1 = ys[yi + 1];
						if (v1 - v0 < 1e-8) continue;
						const vm = (v0 + v1) * 0.5;
						for (let xi = 0; xi < xs.length - 1; xi += 1) {
							const u0 = xs[xi], u1 = xs[xi + 1];
							if (u1 - u0 < 1e-8) continue;
							const um = (u0 + u1) * 0.5;
							if (insideOpening(um, vm)) continue;
							const isSlab = slabBands.some(([lo, hi]) => vm > lo && vm < hi);
							const material: MaterialName = isSlab ? "slab-edge" : "wall";
							const a0 = world(u0, v0), b0 = world(u1, v0), b1 = world(u1, v1), a1 = world(u0, v1);
							pushQuad(fg, material, a0, b0, b1, a1, baseUV(u0, v0), baseUV(u1, v0), baseUV(u1, v1), baseUV(u0, v1), normal);
						}
					}
					// Genuine recessed openings: open back plane + jambs, sill and lintel.
					for (const p of plans) {
						const inset = p.insetM;
						const backUV = (u: number, v: number): [number, number] => [uStart + u, v];
						const b00 = world(p.u0M, p.v0M, inset);
						const b10 = world(p.u1M, p.v0M, inset);
						const b11 = world(p.u1M, p.v1M, inset);
						const b01 = world(p.u0M, p.v1M, inset);
						pushQuad(fg, "interior-shadow", b00, b10, b11, b01, backUV(p.u0M, p.v0M), backUV(p.u1M, p.v0M), backUV(p.u1M, p.v1M), backUV(p.u0M, p.v1M), normal);
						// Left jamb faces +tangent; right jamb faces -tangent.
						const leftNormal: Vec3 = [tangent[0], tangent[1], 0];
						const rightNormal: Vec3 = [-tangent[0], -tangent[1], 0];
						pushQuad(fg, "interior-shadow", world(p.u0M, p.v0M, 0), world(p.u0M, p.v1M, 0), world(p.u0M, p.v1M, inset), world(p.u0M, p.v0M, inset),
							[0, p.v0M], [0, p.v1M], [inset, p.v1M], [inset, p.v0M], leftNormal);
						pushQuad(fg, "interior-shadow", world(p.u1M, p.v0M, 0), world(p.u1M, p.v0M, inset), world(p.u1M, p.v1M, inset), world(p.u1M, p.v1M, 0),
							[0, p.v0M], [inset, p.v0M], [inset, p.v1M], [0, p.v1M], rightNormal);
						// Sill faces up, lintel faces down.
						const sillMat: MaterialName = p.terrace ? "slab-edge" : "interior-shadow";
						pushQuad(fg, sillMat, world(p.u0M, p.v0M, 0), world(p.u0M, p.v0M, inset), world(p.u1M, p.v0M, inset), world(p.u1M, p.v0M, 0),
							[p.u0M, 0], [p.u0M, inset], [p.u1M, inset], [p.u1M, 0], [0, 0, 1]);
						pushQuad(fg, "interior-shadow", world(p.u0M, p.v1M, 0), world(p.u1M, p.v1M, 0), world(p.u1M, p.v1M, inset), world(p.u0M, p.v1M, inset),
							[p.u0M, 0], [p.u1M, 0], [p.u1M, inset], [p.u0M, inset], [0, 0, -1]);
					}
				}
			}
		}

		// Roof surface(s).
		const tris2D = triangulatePolygon(poly.exterior, poly.holes);
		const triCapArea = tris2D.reduce((s, t) => s + triangleArea2(t[0], t[1], t[2]), 0);
		triangulatedCapArea += triCapArea;
		const uvUp = (p: Vec3): [number, number] => [p[0] * ax[0] + p[1] * ax[1], p[0] * -ax[1] + p[1] * ax[0]];
		if (roofType === "gable") {
			const ridge = roofSpec.ridgeHeightM as number;
			if (!Number.isFinite(ridge) || ridge <= heightM) throw new GeometryError("invalid-gable", "ridgeHeightM must exceed eave heightM");
			let rx = 0, ry = 0;
			if (roofSpec.ridgeAxis) {
				const n = Math.hypot(roofSpec.ridgeAxis[0], roofSpec.ridgeAxis[1]);
				rx = roofSpec.ridgeAxis[0] / n; ry = roofSpec.ridgeAxis[1] / n;
			} else if (roofSpec.ridgeDirectionDeg !== undefined) {
				const a = (roofSpec.ridgeDirectionDeg * Math.PI) / 180;
				rx = Math.cos(a); ry = Math.sin(a);
			} else {
				rx = ax[0]; ry = ax[1];
			}
			const px = -ry, py = rx;
			let minP = Infinity, maxP = -Infinity;
			for (const r of [poly.exterior, ...poly.holes]) for (const p of r) {
				const pp = p[0] * px + p[1] * py;
				if (pp < minP) minP = pp; if (pp > maxP) maxP = pp;
			}
			const mid = (minP + maxP) * 0.5;
			const halfSpan = (maxP - minP) * 0.5;
			if (!(halfSpan > 1e-6)) throw new GeometryError("invalid-gable", "degenerate ridge span");
			const eaveRel = heightM;
			const heightAt = (p: Vec2): number => {
				const pp = p[0] * px + p[1] * py;
				const t = Math.max(0, 1 - Math.abs(pp - mid) / halfSpan);
				return eaveRel + (ridge - eaveRel) * t;
			};
			const emitRoofTri = (t: Vec2[]) => {
				if (t.length < 3) return;
				const a = t[0], b = t[1], c = t[2];
				if (triangleArea2(a, b, c) < 1e-9) return;
				const A: Vec3 = [a[0], a[1], baseM + heightAt(a)];
				const B: Vec3 = [b[0], b[1], baseM + heightAt(b)];
				const C: Vec3 = [c[0], c[1], baseM + heightAt(c)];
				// Ensure CCW in XY so geometric normal points upward.
				const cr = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
				if (cr > 0) pushTri(fg, "roof-cap", A, B, C, uvUp(A), uvUp(B), uvUp(C));
				else pushTri(fg, "roof-cap", A, C, B, uvUp(A), uvUp(C), uvUp(B));
				roofTriAreaForCheck.push(triangleArea2(a, b, c));
			};
			// Split each 2-D cap triangle along the ridge line so each half stays planar.
			for (const tri of tris2D) {
				const signed = tri.map((p) => p[0] * px + p[1] * py - mid);
				const eps = 1e-8;
				const posCount = signed.filter((s) => s > eps).length;
				const negCount = signed.filter((s) => s < -eps).length;
				if (posCount === 0 || negCount === 0) { emitRoofTri(tri); continue; }
				const clipHalf = (keepPositive: boolean): Vec2[] => {
					const out: Vec2[] = [];
					for (let i = 0; i < 3; i += 1) {
						const p = tri[i], q = tri[(i + 1) % 3];
						const sp = (p[0] * px + p[1] * py - mid) * (keepPositive ? 1 : -1);
						const sq = (q[0] * px + q[1] * py - mid) * (keepPositive ? 1 : -1);
						if (sp >= -eps) out.push(p);
						if ((sp > eps && sq < -eps) || (sp < -eps && sq > eps)) {
							const t = sp / (sp - sq);
							out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
						}
					}
					// Deduplicate consecutive points.
					const clean: Vec2[] = [];
					for (const p of out) if (!clean.length || !samePoint(clean[clean.length - 1], p, 1e-8)) clean.push(p);
					if (clean.length > 1 && samePoint(clean[0], clean[clean.length - 1], 1e-8)) clean.pop();
					return clean;
				};
				for (const keepPositive of [true, false]) {
					const half = clipHalf(keepPositive);
					for (let k = 1; k + 1 < half.length; k += 1) emitRoofTri([half[0], half[k], half[k + 1]]);
				}
			}
			// Gable-end infill: boundary edges where the roof boundary rises above the eave.
			for (const { ring, kind } of ringList) {
				const n = ring.length;
				let cum = 0;
				for (let i = 0; i < n; i += 1) {
					const a = ring[i], b = ring[(i + 1) % n];
					const len = v2.dist(a, b);
					if (len < EPS) continue;
					const za = baseM + heightAt(a), zb = baseM + heightAt(b);
					if (za > eaveZ + 1e-6 || zb > eaveZ + 1e-6) {
						const normal: Vec3 = [(b[1] - a[1]) / len, -(b[0] - a[0]) / len, 0];
						const p0: Vec3 = [a[0], a[1], eaveZ], p1: Vec3 = [b[0], b[1], eaveZ], p2: Vec3 = [b[0], b[1], zb], p3: Vec3 = [a[0], a[1], za];
						pushQuad(fg, "wall", p0, p1, p2, p3,
							[cum, heightM], [cum + len, heightM], [cum + len, heightM + (zb - eaveZ)], [cum, heightM + (za - eaveZ)], normal);
					}
					cum += len;
					void kind;
				}
			}
			// Projected roof area must equal the footprint seen from above.
			const roofProj = roofTriAreaForCheck.reduce((s, a) => s + a, 0);
			if (Math.abs(roofProj - triCapArea) > Math.max(1e-3, triCapArea * 1e-4)) {
				throw new GeometryError("roof-area-mismatch", `gable roof projected area ${roofProj} != cap area ${triCapArea}`);
			}
			meta.roofProjectedAreaM2 += roofProj;
		} else {
			const offsets = opts.parapets && family !== "quiet" ? offsetPolygonForParapet(poly, ART_PARAMETERS.parapetThicknessM) : null;
			if (offsets) {
				meta.parapet = true;
				const deckZ = eaveZ - ART_PARAMETERS.parapetRecessM;
				// Inset inner deck at eave - recess.
				const deckTris = triangulatePolygon(offsets.exterior, offsets.holes);
				let deckArea = 0;
				for (const t of deckTris) {
					const A: Vec3 = [t[0][0], t[0][1], deckZ], B: Vec3 = [t[1][0], t[1][1], deckZ], C: Vec3 = [t[2][0], t[2][1], deckZ];
					pushTri(fg, "roof-cap", A, B, C, uvUp(A), uvUp(B), uvUp(C), [0, 0, 1]);
					deckArea += triangleArea2(t[0], t[1], t[2]);
				}
				// Parapet top band between outer footprint rings and inner deck rings.
				const bands: [Vec2[], Vec2[]][] = [
					[poly.exterior, offsets.exterior],
					...poly.holes.map((h, i): [Vec2[], Vec2[]] => [h, offsets.holes[i]]),
				];
				let bandArea = 0;
				for (const [outer, inner] of bands) {
					const n = outer.length;
					if (inner.length !== n) throw new GeometryError("parapet-mismatch", "offset ring vertex count changed");
					for (let i = 0; i < n; i += 1) {
						const j = (i + 1) % n;
						const o0 = outer[i], o1 = outer[j], i0 = inner[i], i1 = inner[j];
						// Outer ring oriented solid-left; inner offset ring same orientation. Build
						// the strip quad and orient it +U.
						const A: Vec3 = [o0[0], o0[1], eaveZ], B: Vec3 = [o1[0], o1[1], eaveZ], C: Vec3 = [i1[0], i1[1], eaveZ], D: Vec3 = [i0[0], i0[1], eaveZ];
						const area = triangleArea2(o0, o1, i1) + triangleArea2(o0, i1, i0);
						if (area > 1e-9) {
							pushTri(fg, "roof-cap", A, B, C, uvUp(A), uvUp(B), uvUp(C), [0, 0, 1]);
							pushTri(fg, "roof-cap", A, C, D, uvUp(A), uvUp(C), uvUp(D), [0, 0, 1]);
							bandArea += area;
						}
					}
				}
				// Inner parapet vertical faces from deckZ up to eaveZ, facing into the deck.
				const faceRings = [offsets.exterior, ...offsets.holes];
				for (const ring of faceRings) {
					let cum = 0;
					for (let i = 0; i < ring.length; i += 1) {
						const a = ring[i], b = ring[(i + 1) % ring.length];
						const len = v2.dist(a, b);
						if (len < EPS) continue;
						const leftN: Vec3 = [-(b[1] - a[1]) / len, (b[0] - a[0]) / len, 0];
						const p0: Vec3 = [a[0], a[1], deckZ], p1: Vec3 = [b[0], b[1], deckZ], p2: Vec3 = [b[0], b[1], eaveZ], p3: Vec3 = [a[0], a[1], eaveZ];
						pushQuad(fg, "parapet", p0, p1, p2, p3,
							[cum, heightM - ART_PARAMETERS.parapetRecessM], [cum + len, heightM - ART_PARAMETERS.parapetRecessM], [cum + len, heightM], [cum, heightM], leftN);
						cum += len;
					}
				}
				const roofProj = deckArea + bandArea;
				if (Math.abs(roofProj - triCapArea) > Math.max(1e-3, triCapArea * 1e-4)) {
					throw new GeometryError("roof-area-mismatch", `parapet roof projected area ${roofProj} != cap area ${triCapArea}`);
				}
				meta.roofProjectedAreaM2 += roofProj;
			} else {
				for (const t of tris2D) {
					const A: Vec3 = [t[0][0], t[0][1], eaveZ], B: Vec3 = [t[1][0], t[1][1], eaveZ], C: Vec3 = [t[2][0], t[2][1], eaveZ];
					pushTri(fg, "roof-cap", A, B, C, uvUp(A), uvUp(B), uvUp(C), [0, 0, 1]);
				}
				meta.roofProjectedAreaM2 += triCapArea;
			}
		}
	}
	meta.triangulatedAreaM2 = triangulatedCapArea;
	if (Math.abs(triangulatedCapArea - footprintArea) > Math.max(1e-3, footprintArea * 1e-4)) {
		throw new GeometryError("area-mismatch", `triangulated ${triangulatedCapArea} != footprint ${footprintArea}`);
	}
	if (meta.roofProjectedAreaM2 !== 0 && Math.abs(meta.roofProjectedAreaM2 - footprintArea) > Math.max(1e-3, footprintArea * 1e-4)) {
		throw new GeometryError("roof-area-mismatch", `roof projected ${meta.roofProjectedAreaM2} != footprint ${footprintArea}`);
	}
	meta.openingMode = meta.openings.length ? "recessed" : "material-only";

	// Compute feature bounds for metadata.
	let minE = Infinity, maxE = -Infinity, minN = Infinity, maxN = -Infinity, minU = Infinity, maxU = -Infinity;
	for (const store of fg.byMaterial.values()) {
		for (let i = 0; i < store.pos.length; i += 3) {
			const e = store.pos[i], n = store.pos[i + 1], u = store.pos[i + 2];
			if (e < minE) minE = e; if (e > maxE) maxE = e;
			if (n < minN) minN = n; if (n > maxN) maxN = n;
			if (u < minU) minU = u; if (u > maxU) maxU = u;
		}
	}
	meta.bounds = Number.isFinite(minE) ? { minE, maxE, minN, maxN, minU, maxU } : null;

	// Deck polygons at the top surface for prop placement, each with its own deck elevation.
	const deckPolys: { exterior: Vec2[]; holes: Vec2[][]; z: number }[] = [];
	if (roofType === "flat") {
		for (const poly of polys) {
			const offsets = opts.parapets && family !== "quiet" ? offsetPolygonForParapet(poly, ART_PARAMETERS.parapetThicknessM) : null;
			if (offsets) deckPolys.push({ exterior: offsets.exterior, holes: offsets.holes, z: eaveZ - ART_PARAMETERS.parapetRecessM });
			else deckPolys.push({ exterior: poly.exterior, holes: poly.holes, z: eaveZ });
		}
	}
	return { fg, meta, footprintPolys: polys, deckPolys, flatRoof: roofType === "flat" };
}

// ---------------------------------------------------------------------------
// Roof props: deterministic, sparse, collision-checked against the full footprint
// ---------------------------------------------------------------------------

function rectCorners(cx: number, cy: number, sx: number, sy: number): Vec2[] {
	const hx = sx * 0.5, hy = sy * 0.5;
	return [[cx - hx, cy - hy], [cx + hx, cy - hy], [cx + hx, cy + hy], [cx - hx, cy + hy]];
}

function rectEdges(c: Vec2[]): [Vec2, Vec2][] {
	return c.map((p, i): [Vec2, Vec2] => [p, c[(i + 1) % c.length]]);
}

function pointSegDist(p: Vec2, a: Vec2, b: Vec2): number {
	const ab = v2.sub(b, a);
	const l2 = v2.dot(ab, ab);
	if (l2 < 1e-12) return v2.dist(p, a);
	let t = v2.dot(v2.sub(p, a), ab) / l2;
	t = Math.max(0, Math.min(1, t));
	return v2.dist(p, [a[0] + ab[0] * t, a[1] + ab[1] * t]);
}

function segSegDist(a: Vec2, b: Vec2, c: Vec2, d: Vec2): number {
	if (segmentsIntersect(a, b, c, d, 1e-8)) return 0;
	return Math.min(pointSegDist(a, c, d), pointSegDist(b, c, d), pointSegDist(c, a, b), pointSegDist(d, a, b));
}

function rectInsidePolygonWithSetback(cx: number, cy: number, sx: number, sy: number, poly: { exterior: Vec2[]; holes: Vec2[][] }, setback: number): boolean {
	const corners = rectCorners(cx, cy, sx, sy);
	const center: Vec2 = [cx, cy];
	if (!pointInPolygonSolid(center, poly.exterior, poly.holes)) return false;
	for (const p of corners) if (!pointInPolygonSolid(p, poly.exterior, poly.holes)) return false;
	for (const h of poly.holes) for (const p of h) if (pointInPolygonSolid(p, corners, [])) return false;
	const edges = rectEdges(corners);
	for (const ring of [poly.exterior, ...poly.holes]) {
		for (let i = 0; i < ring.length; i += 1) {
			const a = ring[i], b = ring[(i + 1) % ring.length];
			// Center must not be inside a hole; distance from all rect edges to ring edges.
			for (const [p, q] of edges) {
				if (segSegDist(p, q, a, b) < setback - 1e-9) return false;
			}
		}
	}
	return true;
}

function rectIntersectsPolygon(cx: number, cy: number, sx: number, sy: number, poly: { exterior: Vec2[]; holes: Vec2[][] }): boolean {
	const corners = rectCorners(cx, cy, sx, sy);
	for (const p of corners) if (pointInPolygonSolid(p, poly.exterior, poly.holes)) return true;
	for (const p of poly.exterior) if (v2.dist(p, [cx, cy]) >= 0 && pointInPolygonSolid(p, corners, [])) return true;
	const edges = rectEdges(corners);
	for (const [p, q] of edges) {
		for (const ring of [poly.exterior, ...poly.holes]) {
			for (let i = 0; i < ring.length; i += 1) {
				if (segmentsIntersect(p, q, ring[i], ring[(i + 1) % ring.length], 1e-8)) return true;
			}
		}
	}
	return false;
}

export type PropCandidate = { cx: number; cy: number; sx: number; sy: number };
export type PropPlacementContext = {
	deckPoly: { exterior: Vec2[]; holes: Vec2[][] };
	neighbors: { exterior: Vec2[]; holes: Vec2[][] }[];
	placed: PropCandidate[];
	roofType: "flat" | "gable";
};
export function evaluatePropPlacement(candidate: PropCandidate, ctx: PropPlacementContext): { ok: boolean; reasons: string[] } {
	const reasons: string[] = [];
	if (ctx.roofType !== "flat") reasons.push("ridge-exclusion");
	if (!rectInsidePolygonWithSetback(candidate.cx, candidate.cy, candidate.sx, candidate.sy, ctx.deckPoly, ART_PARAMETERS.propSetbackM)) reasons.push("setback-or-hole");
	if (ctx.neighbors.some((n) => rectIntersectsPolygon(candidate.cx, candidate.cy, candidate.sx + 2 * ART_PARAMETERS.propNeighbourClearanceM, candidate.sy + 2 * ART_PARAMETERS.propNeighbourClearanceM, n))) reasons.push("neighbour");
	if (ctx.placed.some((p) => rectsTooClose(candidate, p, ART_PARAMETERS.propSeparationM))) reasons.push("neighbouring-prop");
	return { ok: reasons.length === 0, reasons };
}

function rectsTooClose(a: { cx: number; cy: number; sx: number; sy: number }, b: { cx: number; cy: number; sx: number; sy: number }, separation: number): boolean {
	const ac = rectCorners(a.cx, a.cy, a.sx, a.sy), bc = rectCorners(b.cx, b.cy, b.sx, b.sy);
	const ae = rectEdges(ac), be = rectEdges(bc);
	for (const [p, q] of ae) for (const [r, s] of be) if (segSegDist(p, q, r, s) < separation - 1e-9) return true;
	// One rectangle containing the other without edge proximity near; check centers/corners.
	for (const p of ac) if (pointInPolygonSolid(p, bc, [])) return true;
	for (const p of bc) if (pointInPolygonSolid(p, ac, [])) return true;
	return false;
}

type PlacementContext = {
	deckPolys: { exterior: Vec2[]; holes: Vec2[][]; z: number }[];
	neighbors: { exterior: Vec2[]; holes: Vec2[][] }[];
	placed: { cx: number; cy: number; sx: number; sy: number }[];
};

function placePropsForFeature(meta: FeatureMeta, ctx: PlacementContext): PropMeta[] {
	const rng = mulberry32(meta.seed ^ 0x51ed270b);
	if (rng() * 100 >= ART_PARAMETERS.propEligibilityPercent) return [];
	const maxCount = 1 + Math.floor(rng() * ART_PARAMETERS.maxPropsPerRoof);
	const out: PropMeta[] = [];
	for (const poly of ctx.deckPolys) {
		if (out.length >= maxCount) break;
		let minE = Infinity, maxE = -Infinity, minN = Infinity, maxN = -Infinity;
		for (const p of poly.exterior) {
			if (p[0] < minE) minE = p[0]; if (p[0] > maxE) maxE = p[0];
			if (p[1] < minN) minN = p[1]; if (p[1] > maxN) maxN = p[1];
		}
		const step = 2.6;
		const cands: Vec2[] = [];
		for (let cy = minN + 1.4; cy <= maxN - 1.4; cy += step) for (let cx = minE + 1.4; cx <= maxE - 1.4; cx += step) cands.push([cx, cy]);
		for (let i = cands.length - 1; i > 0; i -= 1) {
			const j = Math.floor(rng() * (i + 1));
			const t = cands[i]; cands[i] = cands[j]; cands[j] = t;
		}
		for (const [cx, cy] of cands) {
			if (out.length >= maxCount) break;
			const kind = PROP_KINDS[Math.floor(rng() * PROP_KINDS.length)];
			const [sx, sy, sz] = propSizeFor(kind);
			const evalRes = evaluatePropPlacement({ cx, cy, sx, sy }, { deckPoly: poly, neighbors: ctx.neighbors, placed: ctx.placed, roofType: "flat" });
			if (!evalRes.ok) continue;
			const mock: PropMeta = {
				feature: meta.canonicalId,
				kind,
				centerENU: [cx, cy, poly.z + sz * 0.5],
				sizeENU: [sx, sy, sz],
				seed: (meta.seed + out.length * 0x9e3779b1) >>> 0,
				transformIndex: -1,
			};
			ctx.placed.push({ cx, cy, sx, sy });
			out.push(mock);
		}
	}
	meta.props = out;
	return out;
}

function instanceTransform(cx: number, cy: number, baseZ: number, sx: number, sy: number, sz: number): number[] {
	// Column-major matrix mapping unit cube [0,1]^3 to ENU box [cx-sx/2, cx+sx/2] x [cy-sy/2, cy+sy/2] x [baseZ, baseZ+sz].
	return [
		sx, 0, 0, 0,
		0, sy, 0, 0,
		0, 0, sz, 0,
		cx - sx * 0.5, cy - sy * 0.5, baseZ, 1,
	];
}

// ---------------------------------------------------------------------------
// Public builder
// ---------------------------------------------------------------------------

export function buildWorldMesh(fixture: WorldFixtureInput, options: BuildOptions = {}): BlockMesh {
	const opts = {
		openings: options.openings !== false,
		parapets: options.parapets !== false,
		props: options.props !== false,
		terraces: options.terraces !== false,
	};
	const validation = validateWorldFixture(fixture, {
		expectedKitVersion: options.expectedKitVersion,
		expectedHashes: options.expectedHashes,
		expectedSchema: options.expectedSchema,
	});
	if (validation.length) throw new GeometryError("invalid-fixture", validation.slice(0, 8).join("; "));
	const proj = projectionOf(fixture);
	const kitVersion = options.kitVersion ?? fixture.kitVersion;
	if (!kitVersion) throw new GeometryError("missing-kit-version", "fixture.kitVersion or options.kitVersion is required");
	const gaps: MeshGap[] = [];
	const resolved = prepareFeatures(fixture, proj, gaps, options.allowClippedReconstruction !== false);

	type Built = {
		fg: FeatureGeometry;
		footprintPolys: { exterior: Vec2[]; holes: Vec2[][] }[];
		deckPolys: { exterior: Vec2[]; holes: Vec2[][]; z: number }[];
		flatRoof: boolean;
	};
	const built: Built[] = [];
	const allMetas: FeatureMeta[] = [];
	for (const r of resolved) {
		try {
			const res = buildFeature(r.input, r.canonicalId, r.part, r.decoded, r.duplicateCount, r.clipStatus, kitVersion, proj, opts, gaps);
			allMetas.push(res.meta);
			if (res.fg) built.push({ fg: res.fg, footprintPolys: res.footprintPolys, deckPolys: res.deckPolys, flatRoof: res.flatRoof });
		} catch (e) {
			const g = e as GeometryError;
			gaps.push({ canonicalId: r.canonicalId, part: r.part, reason: g.code ?? "geometry-error", detail: g.message });
		}
	}

	// Place roof props after all footprints are known (neighbour exclusion needs them).
	const allPolygons = built.flatMap((b) => b.footprintPolys);
	const placedCtx = { placed: [] as { cx: number; cy: number; sx: number; sy: number }[] };
	const instanceMeta: PropMeta[] = [];
	const transforms: number[] = [];
	const seeds: number[] = [];
	for (const b of built) {
		const meta = b.fg.meta;
		if (!opts.props || !b.flatRoof || meta.family === "quiet" || !b.deckPolys.length) continue;
		if (options.propIds && !options.propIds.has(meta.canonicalId)) continue;
		const neighbors = allPolygons.filter((p) => !b.footprintPolys.includes(p));
		const ctx: PlacementContext = { deckPolys: b.deckPolys, neighbors, placed: placedCtx.placed };
		const props = placePropsForFeature(meta, ctx);
		for (const p of props) {
			const idx = instanceMeta.length;
			p.transformIndex = idx;
			const baseZ = p.centerENU[2] - p.sizeENU[2] * 0.5;
			const m = instanceTransform(p.centerENU[0], p.centerENU[1], baseZ, p.sizeENU[0], p.sizeENU[1], p.sizeENU[2]);
			for (const v of m) transforms.push(v);
			seeds.push(p.seed);
			instanceMeta.push(p);
		}
	}

	// Flatten material-major, feature-sorted: each material is one batched range and each
	// feature+material is a contiguous group. Groups never multiply per opening or prop.
	const pos: number[] = [];
	const nor: number[] = [];
	const uvs: number[] = [];
	const idx: number[] = [];
	const groups: MeshGroup[] = [];
	const batches: MeshBatch[] = [];
	const sortedBuilt = built.slice().sort((a, b) => a.fg.meta.canonicalId.localeCompare(b.fg.meta.canonicalId) || a.fg.meta.part - b.fg.meta.part);
	for (const material of MATERIAL_ORDER) {
		const batchFirst = idx.length;
		let featureCount = 0;
		for (const b of sortedBuilt) {
			const store = b.fg.byMaterial.get(material);
			if (!store || !store.pos.length) continue;
			const firstIndex = idx.length;
			const baseVertex = pos.length / 3;
			for (let i = 0; i < store.pos.length; i += 1) pos.push(store.pos[i]);
			for (let i = 0; i < store.nor.length; i += 1) nor.push(store.nor[i]);
			for (let i = 0; i < store.uv.length; i += 1) uvs.push(store.uv[i]);
			const triCount = store.pos.length / 9;
			for (let t = 0; t < triCount; t += 1) idx.push(baseVertex + t * 3, baseVertex + t * 3 + 1, baseVertex + t * 3 + 2);
			groups.push({ firstIndex, count: triCount * 3, material, feature: b.fg.meta.canonicalId });
			featureCount += 1;
		}
		const count = idx.length - batchFirst;
		if (count > 0) batches.push({ material, firstIndex: batchFirst, count, featureCount });
	}

	const positionsENU = new Float32Array(pos);
	const normalsENU = new Float32Array(nor);
	const uv = new Float32Array(uvs);
	const indices = new Uint32Array(idx);
	const features = allMetas.slice().sort((a, b) => a.canonicalId.localeCompare(b.canonicalId) || a.part - b.part);
	const instances: MeshInstanceGroup[] = instanceMeta.length
		? [{ family: "roof-prop", transforms: new Float32Array(transforms), seeds: new Uint32Array(seeds) }]
		: [];
	const bounds = computeBounds(positionsENU);
	const key = fixture.blockKey ?? "";
	const revision = fixture.revision ?? kitVersion;
	return {
		key,
		revision,
		originLngLat: [fixture.originLngLat[0], fixture.originLngLat[1]],
		kitVersion,
		positionsENU,
		normalsENU,
		uv,
		indices,
		groups,
		batches,
		instances,
		instanceMeta,
		features,
		gaps,
		bounds,
		vertexCount: positionsENU.length / 3,
		triangleCount: indices.length / 3,
	};
}

function computeBounds(positions: Float32Array): BlockMesh["bounds"] {
	if (!positions.length) return { minE: 0, maxE: 0, minN: 0, maxN: 0, minU: 0, maxU: 0 };
	let minE = Infinity, maxE = -Infinity, minN = Infinity, maxN = -Infinity, minU = Infinity, maxU = -Infinity;
	for (let i = 0; i < positions.length; i += 3) {
		const e = positions[i], n = positions[i + 1], u = positions[i + 2];
		if (e < minE) minE = e; if (e > maxE) maxE = e;
		if (n < minN) minN = n; if (n > maxN) maxN = n;
		if (u < minU) minU = u; if (u > maxU) maxU = u;
	}
	return { minE, maxE, minN, maxN, minU, maxU };
}

// ---------------------------------------------------------------------------
// Validation helpers and deterministic tangent/surface math
// ---------------------------------------------------------------------------

export type ValidationReport = {
	ok: boolean;
	errors: string[];
};

export function validateBlockMesh(block: BlockMesh): ValidationReport {
	const errors: string[] = [];
	const P = block.positionsENU, N = block.normalsENU, U = block.uv, I = block.indices;
	if (!(P instanceof Float32Array) || !(N instanceof Float32Array) || !(U instanceof Float32Array) || !(I instanceof Uint32Array || I instanceof Uint16Array)) {
		errors.push("payload: wrong typed array types");
	}
	if (P.length % 3 !== 0 || N.length !== P.length || U.length / 2 !== P.length / 3 || I.length % 3 !== 0) errors.push("payload: array shape mismatch");
	if (!P.every(Number.isFinite) || !N.every(Number.isFinite) || !U.every(Number.isFinite)) errors.push("payload: non-finite values");
	const vc = P.length / 3;
	for (let i = 0; i < N.length; i += 3) {
		const l = Math.hypot(N[i], N[i + 1], N[i + 2]);
		if (!(Math.abs(l - 1) <= 2e-3)) { errors.push(`normal: not unit at vertex ${i / 3}`); break; }
	}
	for (let i = 0; i < I.length; i += 1) {
		if (!(Number.isInteger(I[i]) && I[i] >= 0 && I[i] < vc)) { errors.push(`index: out of bounds at ${i}`); break; }
	}
	let cursor = 0;
	for (const g of block.groups) {
		if (g.firstIndex !== cursor || !(g.count > 0) || g.count % 3 !== 0) { errors.push(`group: not contiguous at ${g.feature}/${g.material}`); break; }
		if (!MATERIAL_ORDER.includes(g.material)) { errors.push(`group: unknown material ${g.material}`); break; }
		cursor += g.count;
	}
	if (cursor !== I.length) errors.push(`group: coverage ${cursor} != ${I.length}`);
	let batchCursor = 0;
	for (const b of block.batches) {
		if (b.firstIndex !== batchCursor || !(b.count > 0) || b.count % 3 !== 0) errors.push(`batch: not contiguous for ${b.material}`);
		batchCursor += b.count;
	}
	if (batchCursor !== I.length) errors.push(`batch: coverage ${batchCursor} != ${I.length}`);
	for (const inst of block.instances) {
		if (!(inst.transforms instanceof Float32Array) || !(inst.seeds instanceof Uint32Array)) errors.push(`instance ${inst.family}: wrong typed array types`);
		if (inst.transforms.length % 16 !== 0 || inst.seeds.length * 16 !== inst.transforms.length) errors.push(`instance ${inst.family}: stride mismatch`);
		if (!inst.transforms.every(Number.isFinite)) errors.push(`instance ${inst.family}: non-finite transform`);
	}
	return { ok: errors.length === 0, errors };
}

/** Unit geometric normal of a 3-D triangle (right-handed ENU). */
export function triangleNormal(a: Vec3, b: Vec3, c: Vec3): Vec3 | null {
	const ab: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
	const ac: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
	const n: Vec3 = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
	const l = Math.hypot(n[0], n[1], n[2]);
	return l > 1e-12 ? [n[0] / l, n[1] / l, n[2] / l] : null;
}

export function surfaceTangentBasis(p0: Vec3, p1: Vec3, p2: Vec3, uv0: [number, number], uv1: [number, number], uv2: [number, number]): { normal: Vec3 | null; tangentAlongU: Vec3 | null; tangentAlongV: Vec3 | null; handednessSign: number } {
	const n = triangleNormal(p0, p1, p2);
	if (!n) return { normal: null, tangentAlongU: null, tangentAlongV: null, handednessSign: 0 };
	const e1: Vec3 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
	const e2: Vec3 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
	const du1 = uv1[0] - uv0[0], dv1 = uv1[1] - uv0[1];
	const du2 = uv2[0] - uv0[0], dv2 = uv2[1] - uv0[1];
	const det = du1 * dv2 - du2 * dv1;
	if (Math.abs(det) < 1e-12) return { normal: n, tangentAlongU: null, tangentAlongV: null, handednessSign: 0 };
	const inv = 1 / det;
	const tU: Vec3 = [inv * (e1[0] * dv2 - e2[0] * dv1), inv * (e1[1] * dv2 - e2[1] * dv1), inv * (e1[2] * dv2 - e2[2] * dv1)];
	const tV: Vec3 = [inv * (e2[0] * du1 - e1[0] * du2), inv * (e2[1] * du1 - e1[1] * du2), inv * (e2[2] * du1 - e1[2] * du2)];
	const crossTV = triangleNormal([0, 0, 0], tU, tV);
	const sign = crossTV ? crossTV[0] * n[0] + crossTV[1] * n[1] + crossTV[2] * n[2] : 0;
	return { normal: n, tangentAlongU: tU, tangentAlongV: tV, handednessSign: sign };
}
