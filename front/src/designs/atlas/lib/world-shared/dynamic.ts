/**
 * Dynamic shared-world source ingestion (pure CPU, no THREE, no DOM, no network).
 *
 * Turns real MapLibre source features (`heights` / `buildings`) into stable footprint
 * records for the shared Three.js adapter. The archive carries no feature id, so identity is
 * derived from the source property tuple plus the canonical footprint geometry; tile-edge
 * fragments are joined only when the same tuple shares a cut seam, and unresolved fragments
 * keep their property tuple native instead of being capped as invented walls.
 */

export type LonLat = [number, number];

export type DynamicPolygon = {
	exterior: LonLat[];
	holes: LonLat[][];
};

export type SourceFeatureLike = {
	geometry?: { type?: string; coordinates?: any } | null;
	properties?: Record<string, any> | null;
	tile?: { z?: number; x?: number; y?: number } | null;
	id?: any;
	_z?: number;
	_x?: number;
	_y?: number;
};

export type DynamicFootprint = {
	canonicalId: string;
	tuple: string;
	properties: Record<string, any>;
	heightM: number;
	source: string | null;
	tile: string | null;
	tiles: string[];
	tileZ: number;
	polygons: DynamicPolygon[];
	centroid: LonLat;
	bbox: [number, number, number, number];
	areaDeg2: number;
	clipped: boolean;
	mergedFragments: number;
	kind: "whole" | "merged-fragments";
	duplicateCount: number;
};

export type DynamicTupleGroup = {
	tuple: string;
	ids: string[];
	unresolved: number;
	complete: boolean;
};

export type DynamicIngestStats = {
	sourceFeatures: number;
	valid: number;
	skippedInvalid: number;
	skippedHeight: number;
	clippedFragments: number;
	clippedMergedComponents: number;
	clippedMergedFootprints: number;
	clippedUnresolved: number;
	duplicateDropped: number;
	footprints: number;
	tuples: number;
	multiInstanceTuples: number;
	blockedTuples: number;
};

export type DynamicIngest = {
	footprints: DynamicFootprint[];
	groups: Map<string, DynamicTupleGroup>;
	unresolvedTuples: string[];
	stats: DynamicIngestStats;
};

type PreparedPolygon = DynamicPolygon;
type PreparedFeature = {
	index: number;
	props: Record<string, any>;
	tuple: string;
	heightM: number;
	source: string | null;
	tile: { z: number; x: number; y: number } | null;
	tileKey: string | null;
	polygons: PreparedPolygon[];
	clipped: boolean;
	seamEdges: string[];
	ringSig: string;
	bbox: [number, number, number, number];
	areaDeg2: number;
	centroid: LonLat;
};

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function tileBoundsLonLat(z: number, x: number, y: number): [number, number, number, number] {
	const n = 2 ** z;
	const lon0 = (x / n) * 360 - 180;
	const lon1 = ((x + 1) / n) * 360 - 180;
	const lat1 = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
	const lat0 = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n))) * 180) / Math.PI;
	return [lon0, lat0, lon1, lat1];
}

function quant(v: number, scale = 1e7): string {
	return String(Math.round(v * scale) / scale);
}

function pointKey(p: LonLat, scale = 1e7): string {
	return `${quant(p[0], scale)},${quant(p[1], scale)}`;
}

function samePoint(a: LonLat, b: LonLat, eps = 1e-7): boolean {
	return Math.abs(a[0] - b[0]) <= eps && Math.abs(a[1] - b[1]) <= eps;
}

function removeClosing(ring: any): LonLat[] | null {
	if (!Array.isArray(ring)) return null;
	const out: LonLat[] = [];
	for (const p of ring) {
		if (!Array.isArray(p) || p.length < 2) return null;
		const lon = Number(p[0]);
		const lat = Number(p[1]);
		if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
		if (out.length && samePoint(out[out.length - 1], [lon, lat], 1e-12)) continue;
		out.push([lon, lat]);
	}
	if (out.length > 1 && samePoint(out[0], out[out.length - 1], 1e-12)) out.pop();
	if (out.length < 3) return null;
	return out;
}

function signedArea2(ring: LonLat[]): number {
	let s = 0;
	for (let i = 0; i < ring.length; i += 1) {
		const a = ring[i];
		const b = ring[(i + 1) % ring.length];
		s += a[0] * b[1] - b[0] * a[1];
	}
	return s;
}

function ringArea(ring: LonLat[]): number {
	return Math.abs(signedArea2(ring)) * 0.5;
}

function polygonArea(p: DynamicPolygon): number {
	return Math.max(0, ringArea(p.exterior) - p.holes.reduce((s, h) => s + ringArea(h), 0));
}

function pointInRing(point: LonLat, ring: LonLat[]): boolean {
	const [x, y] = point;
	let inside = false;
	for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
		const xi = ring[i][0], yi = ring[i][1];
		const xj = ring[j][0], yj = ring[j][1];
		const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-30) + xi;
		if (intersect) inside = !inside;
	}
	return inside;
}

function polygonCentroid(p: DynamicPolygon): LonLat {
	const ring = p.exterior;
	let a = 0, cx = 0, cy = 0;
	for (let i = 0; i < ring.length; i += 1) {
		const [x0, y0] = ring[i];
		const [x1, y1] = ring[(i + 1) % ring.length];
		const cross = x0 * y1 - x1 * y0;
		a += cross;
		cx += (x0 + x1) * cross;
		cy += (y0 + y1) * cross;
	}
	if (Math.abs(a) < 1e-18) {
		let sx = 0, sy = 0;
		for (const p of ring) { sx += p[0]; sy += p[1]; }
		return [sx / ring.length, sy / ring.length];
	}
	return [cx / (3 * a), cy / (3 * a)];
}

function bboxOf(polygons: DynamicPolygon[]): [number, number, number, number] {
	let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
	for (const poly of polygons) {
		for (const ring of [poly.exterior, ...poly.holes]) {
			for (const [lon, lat] of ring) {
				if (lon < minLon) minLon = lon;
				if (lon > maxLon) maxLon = lon;
				if (lat < minLat) minLat = lat;
				if (lat > maxLat) maxLat = lat;
			}
		}
	}
	return [minLon, minLat, maxLon, maxLat];
}

function totalCentroid(polygons: DynamicPolygon[], bbox: [number, number, number, number]): LonLat {
	let w = 0, cx = 0, cy = 0;
	for (const poly of polygons) {
		const a = polygonArea(poly);
		const c = polygonCentroid(poly);
		w += a;
		cx += c[0] * a;
		cy += c[1] * a;
	}
	if (w > 1e-18) return [cx / w, cy / w];
	return [(bbox[0] + bbox[2]) * 0.5, (bbox[1] + bbox[3]) * 0.5];
}

function normalizeRingStart(ring: LonLat[]): LonLat[] {
	if (!ring.length) return ring;
	let best = 0;
	for (let i = 1; i < ring.length; i += 1) {
		if (ring[i][0] < ring[best][0] || (ring[i][0] === ring[best][0] && ring[i][1] < ring[best][1])) best = i;
	}
	if (best === 0) return ring;
	return [...ring.slice(best), ...ring.slice(0, best)];
}

function orientRing(ring: LonLat[]): LonLat[] {
	const out = ring.map((p) => [p[0], p[1]] as LonLat);
	return signedArea2(out) >= 0 ? out : out.reverse();
}

function ringSignature(ring: LonLat[]): string {
	const r = normalizeRingStart(ring);
	return r.map((p) => `${quant(p[0], 1e7)},${quant(p[1], 1e7)}`).join(";");
}

function polygonsSignature(polygons: DynamicPolygon[]): string {
	const sorted = polygons.map((p) => ({
		e: ringSignature(orientRing(p.exterior)),
		h: p.holes.map((h) => ringSignature(orientRing(h))).sort(),
	})).sort((a, b) => a.e.localeCompare(b.e) || a.h.join("|").localeCompare(b.h.join("|")));
	return sorted.map((p) => `${p.e}|${p.h.join("|")}`).join("||");
}

function fnv1a(text: string, seed: number): number {
	let h = seed >>> 0;
	for (let i = 0; i < text.length; i += 1) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 0x01000193) >>> 0;
	}
	return h >>> 0;
}

export function hashStable(text: string): string {
	const a = fnv1a(text, 0x811c9dc5).toString(16).padStart(8, "0");
	const b = fnv1a(text, 0x9e3779b9).toString(16).padStart(8, "0");
	return `${a}${b}`;
}

function canonicalIdFor(tuple: string, polygons: DynamicPolygon[]): string {
	return `dyn:${hashStable(`${tuple}|${polygonsSignature(polygons)}`)}`;
}

function seamEdgeKey(a: LonLat, b: LonLat): string | null {
	const ka = pointKey(a, 1e7);
	const kb = pointKey(b, 1e7);
	if (ka === kb) return null;
	return ka < kb ? `${ka}->${kb}` : `${kb}->${ka}`;
}

function findSeamEdges(polygons: DynamicPolygon[], tile: { z: number; x: number; y: number } | null): string[] {
	if (!tile) return [];
	const [lon0, lat0, lon1, lat1] = tileBoundsLonLat(tile.z, tile.x, tile.y);
	const eps = 1e-8;
	const onSameBoundary = (a: LonLat, b: LonLat): boolean => {
		const aL = Math.abs(a[0] - lon0) <= eps, aR = Math.abs(a[0] - lon1) <= eps;
		const bL = Math.abs(b[0] - lon0) <= eps, bR = Math.abs(b[0] - lon1) <= eps;
		const aB = Math.abs(a[1] - lat0) <= eps, aT = Math.abs(a[1] - lat1) <= eps;
		const bB = Math.abs(b[1] - lat0) <= eps, bT = Math.abs(b[1] - lat1) <= eps;
		return (aL && bL) || (aR && bR) || (aB && bB) || (aT && bT);
	};
	const keys = new Set<string>();
	for (const poly of polygons) {
		for (const ring of [poly.exterior, ...poly.holes]) {
			for (let i = 0; i < ring.length; i += 1) {
				const a = ring[i];
				const b = ring[(i + 1) % ring.length];
				if (!onSameBoundary(a, b)) continue;
				const key = seamEdgeKey(a, b);
				if (key) keys.add(key);
			}
		}
	}
	return [...keys].sort();
}

function featureTuple(props: Record<string, any>): { tuple: string; heightM: number; source: string | null } | null {
	const rawH = props.height;
	const heightM = typeof rawH === "number" ? rawH : Number(rawH);
	const source = typeof props.source === "string" ? props.source : null;
	const tone = Number(props.tone);
	const roof = Number(props.roof);
	const wall = Number(props.wall);
	if (!Number.isFinite(heightM) || heightM <= 0) return null;
	if (!source) return null;
	if (!Number.isFinite(tone) || !Number.isFinite(roof) || !Number.isFinite(wall)) return null;
	return {
		tuple: `${Number(heightM)}|${source}|${Number(tone)}|${Number(roof)}|${Number(wall)}`,
		heightM,
		source,
	};
}

function extractPolygons(geometry: any): DynamicPolygon[] | null {
	if (!geometry || (geometry.type !== "Polygon" && geometry.type !== "MultiPolygon")) return null;
	const rawPolys = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
	if (!Array.isArray(rawPolys) || !rawPolys.length) return null;
	const out: DynamicPolygon[] = [];
	for (const raw of rawPolys) {
		if (!Array.isArray(raw) || !raw.length) continue;
		const exterior = removeClosing(raw[0]);
		if (!exterior || ringArea(exterior) < 1e-15) continue;
		const holes: LonLat[][] = [];
		for (let i = 1; i < raw.length; i += 1) {
			const h = removeClosing(raw[i]);
			if (h && ringArea(h) > 1e-15) holes.push(h);
		}
		out.push({ exterior, holes });
	}
	return out.length ? out : null;
}

function prepareOne(raw: SourceFeatureLike, index: number): { feature?: PreparedFeature; reason?: "invalid" | "height" } {
	const props = raw?.properties && typeof raw.properties === "object" ? raw.properties : {};
	const tupleInfo = featureTuple(props);
	if (!tupleInfo) {
		const h = Number((props as any).height);
		return { reason: Number.isFinite(h) ? "invalid" : "height" };
	}
	const polygons = extractPolygons(raw.geometry);
	if (!polygons) return { reason: "invalid" };
	const t = raw.tile && isNum(Number(raw.tile.z)) && isNum(Number(raw.tile.x)) && isNum(Number(raw.tile.y))
		? { z: Number(raw.tile.z), x: Number(raw.tile.x), y: Number(raw.tile.y) }
		: isNum(Number(raw._z)) && isNum(Number(raw._x)) && isNum(Number(raw._y))
			? { z: Number(raw._z), x: Number(raw._x), y: Number(raw._y) }
			: null;
	const seamEdges = findSeamEdges(polygons, t);
	const clipped = seamEdges.length > 0;
	const bbox = bboxOf(polygons);
	const areaDeg2 = polygons.reduce((s, p) => s + polygonArea(p), 0);
	const centroid = totalCentroid(polygons, bbox);
	const tileKey = t ? `${t.z}/${t.x}/${t.y}` : null;
	const cleanProps: Record<string, any> = { ...props };
	cleanProps.height = tupleInfo.heightM;
	cleanProps.source = tupleInfo.source;
	cleanProps.tone = Number(props.tone);
	cleanProps.roof = Number(props.roof);
	cleanProps.wall = Number(props.wall);
	return {
		feature: {
			index,
			props: cleanProps,
			tuple: tupleInfo.tuple,
			heightM: tupleInfo.heightM,
			source: tupleInfo.source,
			tile: t,
			tileKey,
			polygons,
			clipped,
			seamEdges,
			ringSig: polygonsSignature(polygons),
			bbox,
			areaDeg2,
			centroid,
		},
	};
}

type Loop = LonLat[];

function assembleLoops(edges: { a: LonLat; b: LonLat; ka: string; kb: string }[]): Loop[] | null {
	if (!edges.length) return null;
	const byStart = new Map<string, { a: LonLat; b: LonLat; ka: string; kb: string }[]>();
	for (const e of edges) {
		const list = byStart.get(e.ka) ?? [];
		list.push(e);
		byStart.set(e.ka, list);
	}
	const loops: Loop[] = [];
	const used = new Set<number>();
	for (let i = 0; i < edges.length; i += 1) {
		if (used.has(i)) continue;
		const startEdge = edges[i];
		const loop: LonLat[] = [startEdge.a];
		let currentKey = startEdge.ka;
		const startKey = startEdge.ka;
		let cur = startEdge;
		let guard = 0;
		while (guard <= edges.length + 2) {
			guard += 1;
			if (used.has(edges.indexOf(cur))) return null;
			used.add(edges.indexOf(cur));
			loop.push(cur.b);
			currentKey = cur.kb;
			if (currentKey === startKey) break;
			const nexts = (byStart.get(currentKey) ?? []).filter((e) => !used.has(edges.indexOf(e)));
			if (!nexts.length) return null;
			nexts.sort((p, q) => pointKey(q.b, 1e7).localeCompare(pointKey(p.b, 1e7)));
			cur = nexts[0];
		}
		if (currentKey !== startKey) return null;
		// Last vertex repeats the start; remove it for the ring representation.
		if (loop.length > 1 && samePoint(loop[0], loop[loop.length - 1], 1e-9)) loop.pop();
		if (loop.length >= 3 && ringArea(loop) > 1e-15) loops.push(orientRing(loop));
	}
	if (used.size !== edges.length) return null;
	return loops.length ? loops : null;
}

function loopsToPolygons(loops: Loop[]): DynamicPolygon[] | null {
	if (!loops.length) return null;
	const withArea = loops.map((ring) => ({ ring, area: ringArea(ring) })).sort((a, b) => b.area - a.area);
	const exteriors: { ring: LonLat[]; holes: LonLat[][] }[] = [];
	for (const item of withArea) {
		const probe = item.ring[0];
		let container = -1;
		for (let i = 0; i < exteriors.length; i += 1) {
			const ext = exteriors[i].ring;
			if (pointInRing(probe, ext)) {
				if (container < 0 || ringArea(ext) < ringArea(exteriors[container].ring)) container = i;
			}
		}
		if (container >= 0) exteriors[container].holes.push(item.ring);
		else exteriors.push({ ring: item.ring, holes: [] });
	}
	const out: DynamicPolygon[] = exteriors.map((e) => ({ exterior: orientRing(e.ring), holes: e.holes.map((h) => orientRing(h)) }));
	return out.length ? out : null;
}

function mergeFragmentComponent(fragments: PreparedFeature[]): DynamicPolygon[] | null {
	if (fragments.length < 2) return null;
	const edgeMap = new Map<string, { a: LonLat; b: LonLat; ka: string; kb: string; count: number }>();
	for (const f of fragments) {
		for (const poly of f.polygons) {
			for (const ring of [poly.exterior, ...poly.holes]) {
				for (let i = 0; i < ring.length; i += 1) {
					const a = ring[i];
					const b = ring[(i + 1) % ring.length];
					const ka = pointKey(a, 1e7);
					const kb = pointKey(b, 1e7);
					if (ka === kb) continue;
					const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
					const rec = edgeMap.get(key);
					if (rec) rec.count += 1;
					else edgeMap.set(key, { a, b, ka, kb, count: 1 });
				}
			}
		}
	}
	// Cancel edges shared across fragment boundaries (the cut seam), including multi-fragment joins.
	const remaining: { a: LonLat; b: LonLat; ka: string; kb: string }[] = [];
	for (const rec of edgeMap.values()) {
		if (rec.count === 1) remaining.push({ a: rec.a, b: rec.b, ka: rec.ka, kb: rec.kb });
		else if (rec.count >= 2) {
			// A cut seam appears twice (once per neighbour) and cancels. Extra copies cannot be
			// resolved reliably; leave the component unresolved rather than guess.
			if (rec.count % 2 !== 0) return null;
		}
	}
	if (!remaining.length) return null;
	const loops = assembleLoops(remaining);
	if (!loops) return null;
	return loopsToPolygons(loops);
}

function preparedToFootprint(f: PreparedFeature, polygons: DynamicPolygon[], kind: "whole" | "merged-fragments", mergedFragments: number, duplicateCount = 0): DynamicFootprint {
	const bbox = bboxOf(polygons);
	const areaDeg2 = polygons.reduce((s, p) => s + polygonArea(p), 0);
	const centroid = totalCentroid(polygons, bbox);
	const canonicalId = canonicalIdFor(f.tuple, polygons);
	return {
		canonicalId,
		tuple: f.tuple,
		properties: f.props,
		heightM: f.heightM,
		source: f.source,
		tile: f.tileKey,
		tiles: f.tileKey ? [f.tileKey] : [],
		tileZ: f.tile?.z ?? 0,
		polygons,
		centroid,
		bbox,
		areaDeg2,
		clipped: kind === "merged-fragments",
		mergedFragments,
		kind,
		duplicateCount,
	};
}

function bboxArea(b: [number, number, number, number]): number {
	return Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
}

function bboxIntersectionArea(a: [number, number, number, number], b: [number, number, number, number]): number {
	const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
	const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
	return w > 0 && h > 0 ? w * h : 0;
}

function samePhysicalFootprint(a: DynamicFootprint, b: DynamicFootprint): boolean {
	if (a.tuple !== b.tuple) return false;
	const ia = bboxIntersectionArea(a.bbox, b.bbox);
	const ba = bboxArea(a.bbox), bb = bboxArea(b.bbox);
	if (!(ia > 0) || Math.min(ba, bb) <= 0) return false;
	const overlap = ia / Math.max(ba, bb);
	if (overlap < 0.35) return false;
	const ratio = a.areaDeg2 / Math.max(b.areaDeg2, 1e-18);
	if (ratio < 0.2 || ratio > 5) return false;
	const cosLat = Math.cos((((a.centroid[1] + b.centroid[1]) * 0.5) * Math.PI) / 180);
	const dx = (a.centroid[0] - b.centroid[0]) * cosLat;
	const dy = a.centroid[1] - b.centroid[1];
	const distDeg = Math.hypot(dx, dy);
	if (distDeg < 3e-5) return true;
	const inside = a.polygons.some((p) => pointInRing(b.centroid, p.exterior)) || b.polygons.some((p) => pointInRing(a.centroid, p.exterior));
	return inside && overlap >= 0.5;
}

function sortedTiles(features: PreparedFeature[]): string[] {
	return [...new Set(features.map((f) => f.tileKey).filter((k): k is string => Boolean(k)))].sort();
}

function primaryTile(features: PreparedFeature[]): { tile: string | null; tileZ: number; tileObj: PreparedFeature["tile"] } {
	const sorted = features.slice().sort((a, b) => (b.tile?.z ?? -1) - (a.tile?.z ?? -1) || String(a.tileKey ?? "").localeCompare(String(b.tileKey ?? "")));
	const best = sorted[0];
	return { tile: best?.tileKey ?? null, tileZ: best?.tile?.z ?? 0, tileObj: best?.tile ?? null };
}


/** Filter accepted canonical ids to footprints whose entire property-tuple group is present and resolved. */
export function completeTupleFootprints(ingest: DynamicIngest | null | undefined, acceptedIds: Iterable<string>): DynamicFootprint[] {
	if (!ingest) return [];
	const accepted = acceptedIds instanceof Set ? acceptedIds as Set<string> : new Set<string>(acceptedIds);
	const byId = new Map<string, DynamicFootprint>(ingest.footprints.map((f) => [f.canonicalId, f]));
	const out: DynamicFootprint[] = [];
	for (const id of accepted) {
		const fp = byId.get(id);
		if (!fp) continue;
		const grp = ingest.groups.get(fp.tuple);
		if (!grp || grp.unresolved > 0 || !grp.complete) continue;
		let complete = true;
		for (const gid of grp.ids) if (!accepted.has(gid)) { complete = false; break; }
		if (complete) out.push(fp);
	}
	out.sort((a, b) => a.canonicalId.localeCompare(b.canonicalId));
	return out;
}

/** Ingest MapLibre `heights` source features into complete, stable real-building footprints. */
export function ingestSourceFeatures(sourceFeatures: SourceFeatureLike[]): DynamicIngest {
	const stats: DynamicIngestStats = {
		sourceFeatures: sourceFeatures?.length ?? 0,
		valid: 0,
		skippedInvalid: 0,
		skippedHeight: 0,
		clippedFragments: 0,
		clippedMergedComponents: 0,
		clippedMergedFootprints: 0,
		clippedUnresolved: 0,
		duplicateDropped: 0,
		footprints: 0,
		tuples: 0,
		multiInstanceTuples: 0,
		blockedTuples: 0,
	};
	const whole: PreparedFeature[] = [];
	const clipped: PreparedFeature[] = [];
	if (Array.isArray(sourceFeatures)) {
		for (let i = 0; i < sourceFeatures.length; i += 1) {
			const prep = prepareOne(sourceFeatures[i], i);
			if (!prep.feature) {
				if (prep.reason === "height") stats.skippedHeight += 1;
				else stats.skippedInvalid += 1;
				continue;
			}
			stats.valid += 1;
			if (prep.feature.clipped) clipped.push(prep.feature);
			else whole.push(prep.feature);
		}
	}
	stats.clippedFragments = clipped.length;
	const unresolvedByTuple = new Map<string, number>();
	const candidates: DynamicFootprint[] = [];

	// Group clipped fragments by property tuple and join those sharing a cut seam.
	const clippedByTuple = new Map<string, PreparedFeature[]>();
	for (const f of clipped) {
		const list = clippedByTuple.get(f.tuple) ?? [];
		list.push(f);
		clippedByTuple.set(f.tuple, list);
	}
	for (const [tuple, fragments] of clippedByTuple) {
		fragments.sort((a, b) => String(a.tileKey ?? "").localeCompare(String(b.tileKey ?? "")) || a.ringSig.localeCompare(b.ringSig) || a.index - b.index);
		const parent = fragments.map((_, i) => i);
		const find = (x: number): number => {
			let r = x;
			while (parent[r] !== r) r = parent[r];
			while (parent[x] !== r) { const n = parent[x]; parent[x] = r; x = n; }
			return r;
		};
		const union = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb); };
		const edgeOwners = new Map<string, number[]>();
		for (let i = 0; i < fragments.length; i += 1) {
			for (const key of fragments[i].seamEdges) {
				const owners = edgeOwners.get(key) ?? [];
				owners.push(i);
				edgeOwners.set(key, owners);
			}
		}
		// Only union across different tiles; two pieces on the same tile are separate features.
		for (const owners of edgeOwners.values()) {
			if (owners.length !== 2) continue;
			const a = fragments[owners[0]], b = fragments[owners[1]];
			if (a.tileKey === b.tileKey) continue;
			union(owners[0], owners[1]);
		}
		const comps = new Map<number, PreparedFeature[]>();
		for (let i = 0; i < fragments.length; i += 1) {
			const root = find(i);
			const list = comps.get(root) ?? [];
			list.push(fragments[i]);
			comps.set(root, list);
		}
		const compKeys = [...comps.keys()].sort((a, b) => a - b);
		for (const key of compKeys) {
			const comp = comps.get(key)!;
			if (comp.length >= 2) {
				const merged = mergeFragmentComponent(comp);
				if (merged) {
					stats.clippedMergedComponents += 1;
					stats.clippedMergedFootprints += 1;
					const base = comp[0];
					const primary = primaryTile(comp);
					const canonicalId = canonicalIdFor(tuple, merged);
					const bbox = bboxOf(merged);
					const areaDeg2 = merged.reduce((s, p) => s + polygonArea(p), 0);
					const centroid = totalCentroid(merged, bbox);
					candidates.push({
						canonicalId,
						tuple,
						properties: base.props,
						heightM: base.heightM,
						source: base.source,
						tile: primary.tile,
						tiles: sortedTiles(comp),
						tileZ: primary.tileZ,
						polygons: merged,
						centroid,
						bbox,
						areaDeg2,
						clipped: true,
						mergedFragments: comp.length,
						kind: "merged-fragments",
						duplicateCount: 0,
					});
					continue;
				}
			}
			stats.clippedUnresolved += 1;
			unresolvedByTuple.set(tuple, (unresolvedByTuple.get(tuple) ?? 0) + 1);
		}
	}

	for (const f of whole) {
		candidates.push(preparedToFootprint(f, f.polygons, "whole", 0));
	}

	// Deduplicate exact and cross-zoom duplicates per tuple, keeping the most detailed copy.
	const byTuple = new Map<string, DynamicFootprint[]>();
	for (const c of candidates) {
		const list = byTuple.get(c.tuple) ?? [];
		list.push(c);
		byTuple.set(c.tuple, list);
	}
	const footprints: DynamicFootprint[] = [];
	for (const tuple of [...byTuple.keys()].sort()) {
		const list = byTuple.get(tuple)!;
		list.sort((a, b) => b.tileZ - a.tileZ || b.mergedFragments - a.mergedFragments || a.canonicalId.localeCompare(b.canonicalId));
		const kept: DynamicFootprint[] = [];
		for (const item of list) {
			let duplicate = false;
			for (const k of kept) {
				if (k.canonicalId === item.canonicalId || samePhysicalFootprint(k, item)) {
					k.duplicateCount += 1 + item.duplicateCount;
					stats.duplicateDropped += 1;
					duplicate = true;
					break;
				}
			}
			if (!duplicate) kept.push(item);
		}
		footprints.push(...kept);
	}
	footprints.sort((a, b) => a.canonicalId.localeCompare(b.canonicalId));

	const groups = new Map<string, DynamicTupleGroup>();
	const allTuples = new Set<string>([...byTuple.keys(), ...unresolvedByTuple.keys()]);
	for (const tuple of [...allTuples].sort()) {
		const ids = footprints.filter((f) => f.tuple === tuple).map((f) => f.canonicalId);
		const unresolved = unresolvedByTuple.get(tuple) ?? 0;
		groups.set(tuple, { tuple, ids, unresolved, complete: unresolved === 0 && ids.length > 0 });
	}
	const unresolvedTuples = [...groups.values()].filter((g) => g.unresolved > 0 || g.ids.length === 0).map((g) => g.tuple);
	stats.footprints = footprints.length;
	stats.tuples = groups.size;
	stats.multiInstanceTuples = [...groups.values()].filter((g) => g.ids.length > 1).length;
	stats.blockedTuples = [...groups.values()].filter((g) => g.unresolved > 0).length;
	return { footprints, groups, unresolvedTuples, stats };
}

export function dynamicProjection(originLngLat: LonLat): {
	type: string;
	metresPerDegreeLon: number;
	metresPerDegreeLat: number;
	latRef: number;
} {
	const latRef = originLngLat[1];
	return {
		type: "local equirectangular ENU",
		metresPerDegreeLon: 111320 * Math.cos((latRef * Math.PI) / 180),
		metresPerDegreeLat: 110574,
		latRef,
	};
}

export function footprintBounds(footprints: DynamicFootprint[], marginDeg = 0.0002): [number, number, number, number] {
	if (!footprints.length) return [0, 0, 0, 0];
	let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
	for (const f of footprints) {
		if (f.bbox[0] < minLon) minLon = f.bbox[0];
		if (f.bbox[1] < minLat) minLat = f.bbox[1];
		if (f.bbox[2] > maxLon) maxLon = f.bbox[2];
		if (f.bbox[3] > maxLat) maxLat = f.bbox[3];
	}
	return [minLon - marginDeg, minLat - marginDeg, maxLon + marginDeg, maxLat + marginDeg];
}

export type DynamicFixtureOptions = {
	originLngLat: LonLat;
	kitVersion?: string;
	boundsLonLat?: [number, number, number, number];
	fixtureId?: string;
};

export type DynamicFixtureResult = {
	fixture: any;
	boundsLonLat: [number, number, number, number];
	featureCount: number;
	revision: string;
};

/** Build a valid P06 fixture-shaped object from complete dynamic footprints. */
export function fixtureFromFootprints(footprints: DynamicFootprint[], options: DynamicFixtureOptions): DynamicFixtureResult {
	const origin: LonLat = [Number(options.originLngLat[0]), Number(options.originLngLat[1])];
	const sorted = footprints.slice().sort((a, b) => a.canonicalId.localeCompare(b.canonicalId) || a.tileZ - b.tileZ);
	const boundsLonLat = footprintBounds(sorted, 0.0002);
	const ids = sorted.map((f) => f.canonicalId);
	const kitVersion = options.kitVersion ?? "atlas-world-kit-p06b-1";
	const revision = `dyn-${hashStable(`${kitVersion}|${origin[0].toFixed(7)},${origin[1].toFixed(7)}|${ids.join(",")}`)}`;
	const features = sorted.map((f) => ({
		canonicalId: f.canonicalId,
		featureId: f.canonicalId,
		part: 0,
		tile: f.tile ?? undefined,
		polygons: f.polygons.map((p) => ({ exterior: p.exterior.map((pt) => [pt[0], pt[1]]), holes: p.holes.map((h) => h.map((pt) => [pt[0], pt[1]])) })),
		properties: { ...f.properties },
		heightM: f.heightM,
		heightSource: `archive height property (metres; source ${f.source ?? "unknown"})`,
		source: "heights archive source feature (dynamic shared runtime)",
		synthetic: false,
		tileZ: f.tileZ,
		mergedFragments: f.mergedFragments,
	}));
	// Fixture validation requires bounds to contain every unclipped feature; footprintBounds
	// adds a small margin around the exact source footprints.
	const fixture = {
		schema: "atlas-world-focus/dynamic/1",
		fixtureId: options.fixtureId ?? `dynamic:${hashStable(`${revision}|${sorted.length}`)}`,
		description: "Real source features ingested dynamically from the live map height archive",
		originLngLat: origin,
		projection: dynamicProjection(origin),
		kitVersion,
		revision,
		blockKey: "dynamic-live",
		boundsLonLat,
		features,
	};
	return { fixture, boundsLonLat, featureCount: features.length, revision };
}

/** Empty scene fixture (no buildings in the current view); not passed through mesh validation. */
export function emptyDynamicFixture(originLngLat: LonLat, boundsLonLat: [number, number, number, number], kitVersion = "atlas-world-kit-p06b-1") {
	const origin: LonLat = [Number(originLngLat[0]), Number(originLngLat[1])];
	return {
		schema: "atlas-world-focus/dynamic/1",
		fixtureId: `dynamic:empty:${hashStable(`${origin[0].toFixed(5)},${origin[1].toFixed(5)}`)}`,
		description: "No source buildings in the current dynamic view",
		originLngLat: origin,
		projection: dynamicProjection(origin),
		kitVersion,
		revision: "dynamic-empty",
		blockKey: "dynamic-live",
		boundsLonLat,
		features: [],
	};
}

/** View bounds for tree archive selection around the camera centre (metres). */
export function dynamicTreeBounds(center: LonLat, zoom: number, widthCss: number, heightCss: number): { boundsLonLat: [number, number, number, number]; halfExtentM: number } {
	const lat = center[1];
	const mpLon = 111320 * Math.cos((lat * Math.PI) / 180);
	const mpLat = 110574;
	const z = Number.isFinite(zoom) ? zoom : 15;
	const baseHalf = 260 * 2 ** (17 - z);
	const half = Math.max(240, Math.min(900, baseHalf));
	// Respect wider/narrower viewports slightly, while staying bounded to a compact tree patch.
	const spanLon = Math.min(half * 1.4, Math.max(half, (widthCss / 1440) * half)) / mpLon;
	const spanLat = Math.min(half * 1.4, Math.max(half * 0.75, (heightCss / 900) * half * 0.75)) / mpLat;
	return { boundsLonLat: [center[0] - spanLon, center[1] - spanLat, center[0] + spanLon, center[1] + spanLat], halfExtentM: half };
}

export function treeTileRangeForBounds(bounds: [number, number, number, number], z = 14): string[] {
	const n = 2 ** z;
	const lonToX = (lon: number) => Math.floor(((lon + 180) / 360) * n);
	const latToY = (lat: number) => {
		const sin = Math.sin((lat * Math.PI) / 180);
		return Math.floor(((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n));
	};
	const x0 = Math.max(0, Math.min(n - 1, lonToX(bounds[0])));
	const x1 = Math.max(0, Math.min(n - 1, lonToX(bounds[2])));
	const y0 = Math.max(0, Math.min(n - 1, latToY(bounds[3])));
	const y1 = Math.max(0, Math.min(n - 1, latToY(bounds[1])));
	const out: string[] = [];
	for (let x = x0; x <= x1; x += 1) for (let y = y0; y <= y1; y += 1) out.push(`${z}/${x}/${y}`);
	return out;
}
