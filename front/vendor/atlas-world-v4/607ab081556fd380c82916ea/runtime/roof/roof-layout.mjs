/*
 * Costa Atlas V4 — Riviera Maya rooftop diversity kit · deterministic layout engine
 *
 * Pure ES module (no THREE, no DOM, no Node built-ins): usable offline, in the
 * browser runtime and in tests. Every decision is seeded by the building id
 * string and a semantic part name, so layouts are stable across reloads, sector
 * load order, batching and camera motion. Layouts are computed on the WHOLE
 * building footprint; a building belongs to exactly one sector, so no item is
 * ever clipped or duplicated across sector boundaries.
 *
 * Claim boundary: layouts are generic artistic urban decoration. They never read
 * listing data, listing ids, camera state or the selected area, and they are not
 * verified property features.
 */
import { KIT_CONFIG, PROTOTYPE_NAMES, footprintLocal, HASH_NS } from "./roof-catalog.mjs";

/* ------------------------------------------------------------------ hashing (identical to city bake) */
export function fnv1a(str) {
	let h = 2166136261 >>> 0;
	for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
	return h >>> 0;
}
export function hash32(str) {
	let h = fnv1a(str);
	h ^= h >>> 16; h = Math.imul(h, 0x7feb352d) >>> 0;
	h ^= h >>> 15; h = Math.imul(h, 0x846ca68b) >>> 0;
	h ^= h >>> 16;
	return h >>> 0;
}
export function unit(str) { return hash32(str) / 4294967296; }
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;

/* ------------------------------------------------------------------ 2D footprint geometry (x, z) */
export function cleanRing(ring) {
	const pts = [];
	for (const p of ring) {
		const x = Number(p[0]), z = Number(p[1]);
		if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
		if (!pts.length || Math.abs(x - pts[pts.length - 1][0]) > 1e-4 || Math.abs(z - pts[pts.length - 1][1]) > 1e-4) pts.push([x, z]);
	}
	if (pts.length > 1 && Math.abs(pts[0][0] - pts[pts.length - 1][0]) < 1e-4 && Math.abs(pts[0][1] - pts[pts.length - 1][1]) < 1e-4) pts.pop();
	return pts;
}
export function signedAreaXZ(pts) {
	let a = 0;
	for (let i = 0, n = pts.length; i < n; i++) { const p = pts[i], q = pts[(i + 1) % n]; a += p[0] * q[1] - q[0] * p[1]; }
	return a / 2;
}
export function pointInRing(x, z, ring) {
	let inside = false;
	for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
		const xi = ring[i][0], zi = ring[i][1], xj = ring[j][0], zj = ring[j][1];
		if (((zi > z) !== (zj > z)) && (x < ((xj - xi) * (z - zi)) / (zj - zi) + xi)) inside = !inside;
	}
	return inside;
}
export function pointInPolyRings(x, z, rings) {
	if (!pointInRing(x, z, rings[0])) return false;
	for (let i = 1; i < rings.length; i++) if (pointInRing(x, z, rings[i])) return false;
	return true;
}
export function distPointSeg(px, pz, ax, az, bx, bz) {
	const dx = bx - ax, dz = bz - az;
	const l2 = dx * dx + dz * dz;
	let t = l2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
	t = t < 0 ? 0 : t > 1 ? 1 : t;
	return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}
export function distToRings(x, z, rings) {
	let d = Infinity;
	for (const ring of rings) {
		for (let i = 0; i < ring.length; i++) {
			const p = ring[i], q = ring[(i + 1) % ring.length];
			const dd = distPointSeg(x, z, p[0], p[1], q[0], q[1]);
			if (dd < d) d = dd;
		}
	}
	return d;
}
export function pointToConvexDistLocal(lx, lz, pts) {
	let inside = true;
	let minD = Infinity;
	for (let i = 0; i < pts.length; i++) {
		const a = pts[i], b = pts[(i + 1) % pts.length];
		const cross = (b[0] - a[0]) * (lz - a[1]) - (b[1] - a[1]) * (lx - a[0]);
		if (cross < -1e-9) inside = false;
		const dd = distPointSeg(lx, lz, a[0], a[1], b[0], b[1]);
		if (dd < minD) minD = dd;
	}
	return inside ? 0 : minD;
}

/* Offset every ring toward its left normal by d (>0). For a CCW outer ring this
 * shrinks the polygon; for a CW hole ring it expands the hole. Miter-limited;
 * returns null if the result collapses or flips, so callers can fall back to
 * exact distance checks on the original rings. */
export function offsetRingLeft(ring, d) {
	const n = ring.length;
	if (n < 3) return null;
	const dirs = [], norms = [], qs = [];
	for (let i = 0; i < n; i++) {
		const p = ring[i], q = ring[(i + 1) % n];
		const dx = q[0] - p[0], dz = q[1] - p[1], len = Math.hypot(dx, dz);
		if (len < 1e-9) return null;
		const ux = dx / len, uz = dz / len;
		dirs.push([ux, uz]);
		norms.push([-uz, ux]);
		qs.push([p[0] - uz * d, p[1] + ux * d]);
	}
	const out = [];
	for (let i = 0; i < n; i++) {
		const j = (i + n - 1) % n;
		const d1 = dirs[j], d2 = dirs[i], q1 = qs[j], q2 = qs[i];
		const cross = d1[0] * d2[1] - d1[1] * d2[0];
		let pt;
		if (Math.abs(cross) < 1e-6) {
			pt = [q1[0] + d1[0] * 0.0, q1[1] + d1[1] * 0.0];
		} else {
			const t = ((q2[0] - q1[0]) * d2[1] - (q2[1] - q1[1]) * d2[0]) / cross;
			pt = [q1[0] + d1[0] * t, q1[1] + d1[1] * t];
		}
		const miter = Math.hypot(pt[0] - ring[i][0], pt[1] - ring[i][1]);
		if (!Number.isFinite(miter) || miter > Math.abs(d) * 3.2 + 1e-6) {
			// clamp miter to keep spiky corners stable
			const nx = norms[j][0] + norms[i][0], nz = norms[j][1] + norms[i][1];
			const nl = Math.hypot(nx, nz) || 1;
			pt = [ring[i][0] + (nx / nl) * d * Math.min(2.2, Math.max(1, miter / Math.max(1e-6, Math.abs(d)))), ring[i][1] + (nz / nl) * d * Math.min(2.2, Math.max(1, miter / Math.max(1e-6, Math.abs(d))))];
		}
		out.push(pt);
	}
	const a0 = signedAreaXZ(ring), a1 = signedAreaXZ(out);
	// offsetting left always reduces signed area: outer (positive) shrinks, hole (negative) becomes more negative (expands)
	if (Math.abs(a1) < 0.25 || Math.sign(a0) !== Math.sign(a1)) return null;
	if (a1 > a0) return null;
	return out;
}

/* Dominant-edge frame for a cleaned CCW outer ring. */
export function footprintFrame(outer) {
	let best = null;
	for (let i = 0; i < outer.length; i++) {
		const p = outer[i], q = outer[(i + 1) % outer.length];
		const dx = q[0] - p[0], dz = q[1] - p[1], len = Math.hypot(dx, dz);
		if (len > 1e-6 && (!best || len > best.len)) best = { len, ux: dx / len, uz: dz / len };
	}
	const ux = best ? best.ux : 1, uz = best ? best.uz : 0;
	// canonical sign so the frame is stable under ring reversal / rotation of start vertex
	if (ux < -1e-9 || (Math.abs(ux) <= 1e-9 && uz < 0)) { /* keep direction along the edge as stored */ }
	const vx = -uz, vz = ux;
	let s0 = Infinity, s1 = -Infinity, t0 = Infinity, t1 = -Infinity;
	for (const p of outer) {
		const s = p[0] * ux + p[1] * uz, t = p[0] * vx + p[1] * vz;
		if (s < s0) s0 = s; if (s > s1) s1 = s; if (t < t0) t0 = t; if (t > t1) t1 = t;
	}
	const sc = (s0 + s1) / 2, tc = (t0 + t1) / 2;
	const ox = ux * sc + vx * tc, oz = uz * sc + vz * tc;
	return {
		ux, uz, vx, vz, ox, oz,
		yaw: Math.atan2(-uz, ux),
		toLocal: (x, z) => { const dx = x - ox, dz = z - oz; return [dx * ux + dz * uz, dx * vx + dz * vz]; },
		toWorld: (s, t) => [ox + ux * s + vx * t, oz + uz * s + vz * t],
	};
}

/* ------------------------------------------------------------------ baked roof step-caps as obstacles
 * Reproduces the deterministic stepped-volume rule used by city/offline/bake_city.mjs
 * (unit(b.id + "|city-roof-step*")) so props never clip the already-baked roof boxes.
 */
export function computeStepCaps(b) {
	const out = [];
	const ringRaw = cleanRing(b.ring);
	if (ringRaw.length < 3) return out;
	let contour = ringRaw;
	if (signedAreaXZ(contour) < 0) contour = contour.slice().reverse();
	const holes = (b.holes || []).map(cleanRing).filter((h) => h.length >= 3).map((h) => (signedAreaXZ(h) > 0 ? h.slice().reverse() : h));
	const rings = [contour, ...holes];
	const h = Math.max(2.6, Math.min(34, Number(b.height) || 3));
	const r1 = unit(b.id + "|city-roof-step");
	const r2 = unit(b.id + "|city-roof-step-size");
	const r3 = unit(b.id + "|city-roof-step-h");
	const r4 = unit(b.id + "|city-roof-step-2");
	const xs = contour.map((p) => p[0]), zs = contour.map((p) => p[1]);
	const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs);
	const bw = maxX - minX, bd = maxZ - minZ;
	const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
	const wantStep = h >= 7 ? r1 < 0.62 : r1 < 0.16;
	if (wantStep && bw > 6 && bd > 6) {
		const hw = Math.min(bw * (0.20 + 0.16 * r2), bw * 0.42);
		const hd = Math.min(bd * (0.18 + 0.16 * r2), bd * 0.42);
		const offx = (r3 - 0.5) * (bw - 2 * hw) * 0.7;
		const offz = (r4 - 0.5) * (bd - 2 * hd) * 0.7;
		const ccx = cx + offx, ccz = cz + offz;
		const corners = [[ccx - hw, ccz - hd], [ccx + hw, ccz - hd], [ccx + hw, ccz + hd], [ccx - hw, ccz + hd]];
		if (corners.every((p) => pointInPolyRings(p[0], p[1], rings))) {
			const capH = (h >= 12 ? 1.1 : 0.65) + r3 * (h >= 12 ? 1.5 : 1.0);
			const y1 = Math.min(h + capH, h + 2.8);
			out.push({ cx: ccx, cz: ccz, hw, hd, y0: h, y1 });
			if (h >= 11 && r4 < 0.45 && hw > 3.2 && hd > 3.2) {
				const hw2 = hw * (0.42 + 0.18 * r1), hd2 = hd * (0.40 + 0.2 * r2);
				const c2x = ccx + (r2 - 0.5) * (hw - hw2) * 1.1, c2z = ccz + (r1 - 0.5) * (hd - hd2) * 1.1;
				const c2 = [[c2x - hw2, c2z - hd2], [c2x + hw2, c2z - hd2], [c2x + hw2, c2z + hd2], [c2x - hw2, c2z + hd2]];
				if (c2.every((p) => pointInPolyRings(p[0], p[1], rings))) {
					const capH2 = 0.55 + r1 * 0.9;
					out.push({ cx: c2x, cz: c2z, hw: hw2, hd: hd2, y0: y1, y1: Math.min(y1 + capH2, h + 4.0) });
				}
			}
		}
	}
	return out;
}

/* ------------------------------------------------------------------ obstacle spatial hash (circles: tree crowns / canopy volumes) */
export class ObstacleIndex {
	constructor(cell = 48) { this.cell = cell; this.cells = new Map(); this.count = 0; }
	_hash(ix, iz) { return ix * 73856093 ^ iz * 19349663; }
	addCircle(x, z, r, tag = 0, top = Infinity, bot = 0) {
		if (!(r > 0) || !Number.isFinite(x) || !Number.isFinite(z)) return;
		const ix0 = Math.floor((x - r) / this.cell), ix1 = Math.floor((x + r) / this.cell);
		const iz0 = Math.floor((z - r) / this.cell), iz1 = Math.floor((z + r) / this.cell);
		const rec = { x, z, r, tag, top, bot };
		for (let ix = ix0; ix <= ix1; ix++) for (let iz = iz0; iz <= iz1; iz++) {
			const k = this._hash(ix, iz);
			let arr = this.cells.get(k);
			if (!arr) { arr = []; this.cells.set(k, arr); }
			arr.push(rec);
		}
		this.count++;
	}
	query(minX, minZ, maxX, maxZ) {
		const out = [], seen = new Set();
		const ix0 = Math.floor(minX / this.cell), ix1 = Math.floor(maxX / this.cell);
		const iz0 = Math.floor(minZ / this.cell), iz1 = Math.floor(maxZ / this.cell);
		for (let ix = ix0; ix <= ix1; ix++) for (let iz = iz0; iz <= iz1; iz++) {
			const arr = this.cells.get(this._hash(ix, iz));
			if (!arr) continue;
			for (const rec of arr) {
				if (rec.x + rec.r < minX || rec.x - rec.r > maxX || rec.z + rec.r < minZ || rec.z - rec.r > maxZ) continue;
				const key = rec.x + "|" + rec.z + "|" + rec.r;
				if (seen.has(key)) continue;
				seen.add(key); out.push(rec);
			}
		}
		return out;
	}
}

/* ------------------------------------------------------------------ placement primitives */
export function transformFootprint(meta, x, z, yaw, scale) {
	const c = Math.cos(yaw), s = Math.sin(yaw);
	return footprintLocal(meta).map((p) => [x + (p[0] * c + p[1] * s) * scale, z + (-p[0] * s + p[1] * c) * scale]);
}
function peripheralSamples(poly, spacing = 0.3) {
	// vertices + points every <= spacing metres along every edge: catches a concave roof
	// corner or a narrow obstacle cutting into a long footprint edge between vertices.
	const out = [];
	for (let i = 0; i < poly.length; i++) {
		const a = poly[i], b = poly[(i + 1) % poly.length];
		const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
		const steps = Math.max(1, Math.ceil(len / spacing));
		for (let s = 0; s < steps; s++) out.push([a[0] + ((b[0] - a[0]) * s) / steps, a[1] + ((b[1] - a[1]) * s) / steps]);
	}
	out.push(poly[0]);
	return out;
}
function polysOverlapGap(A, B, gap) {
	// SAT for convex polygons, treating gap as an inflation on every separating axis.
	for (const poly of [A, B]) {
		for (let i = 0; i < poly.length; i++) {
			const p = poly[i], q = poly[(i + 1) % poly.length];
			let nx = -(q[1] - p[1]), nz = q[0] - p[0];
			const nl = Math.hypot(nx, nz) || 1;
			nx /= nl; nz /= nl;
			let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
			for (const v of A) { const d = v[0] * nx + v[1] * nz; if (d < a0) a0 = d; if (d > a1) a1 = d; }
			for (const v of B) { const d = v[0] * nx + v[1] * nz; if (d < b0) b0 = d; if (d > b1) b1 = d; }
			if (a1 + gap <= b0 || b1 + gap <= a0) return false;
		}
	}
	return true;
}
function localFootprintExtents(meta, scale, relYaw) {
	const c = Math.cos(relYaw), s = Math.sin(relYaw);
	let es = 0, et = 0;
	for (const p of footprintLocal(meta)) {
		es = Math.max(es, Math.abs(p[0] * c + p[1] * s) * scale);
		et = Math.max(et, Math.abs(-p[0] * s + p[1] * c) * scale);
	}
	return [es, et];
}

/* Prepare one building's roof: rings, frame, usable local bbox, obstacles. */
export function prepareRoof(b, ctx = {}) {
	const cfg = ctx.config || KIT_CONFIG;
	const ringRaw = cleanRing(b.ring);
	if (ringRaw.length < 3) return null;
	let outer = ringRaw;
	if (signedAreaXZ(outer) < 0) outer = outer.slice().reverse();
	const holes = (b.holes || []).map(cleanRing).filter((h) => h.length >= 3).map((h) => (signedAreaXZ(h) > 0 ? h.slice().reverse() : h));
	const rings = [outer, ...holes];
	const frame = footprintFrame(outer);
	let outerArea = Math.abs(signedAreaXZ(outer));
	for (const h of holes) outerArea -= Math.abs(signedAreaXZ(h));
	if (!(outerArea > 1)) return null;
	const hRaw = Number(b.height);
	const h = Math.max(2.6, Math.min(34, Number.isFinite(hRaw) ? hRaw : 3));
	// local polygon + inset bbox
	const localOuter = outer.map((p) => frame.toLocal(p[0], p[1]));
	let ls0 = Infinity, ls1 = -Infinity, lt0 = Infinity, lt1 = -Infinity;
	for (const p of localOuter) { if (p[0] < ls0) ls0 = p[0]; if (p[0] > ls1) ls1 = p[0]; if (p[1] < lt0) lt0 = p[1]; if (p[1] > lt1) lt1 = p[1]; }
	const localBBox = { w: ls1 - ls0, d: lt1 - lt0 };
	const insetLocal = offsetRingLeft(localOuter, cfg.roofEdgeSetbackM);
	let s0 = Infinity, s1 = -Infinity, t0 = Infinity, t1 = -Infinity;
	if (insetLocal) {
		for (const p of insetLocal) { if (p[0] < s0) s0 = p[0]; if (p[0] > s1) s1 = p[0]; if (p[1] < t0) t0 = p[1]; if (p[1] > t1) t1 = p[1]; }
	} else {
		for (const p of localOuter) { if (p[0] < s0) s0 = p[0]; if (p[0] > s1) s1 = p[0]; if (p[1] < t0) t0 = p[1]; if (p[1] > t1) t1 = p[1]; }
		s0 += cfg.roofEdgeSetbackM; s1 -= cfg.roofEdgeSetbackM; t0 += cfg.roofEdgeSetbackM; t1 -= cfg.roofEdgeSetbackM;
	}
	const usable = { s0, s1, t0, t1, w: Math.max(0, s1 - s0), d: Math.max(0, t1 - t0) };
	// obstacles
	const xs = outer.map((p) => p[0]), zs = outer.map((p) => p[1]);
	const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs);
	const stepCaps = computeStepCaps(b);
	const canopy = ctx.obstacles ? ctx.obstacles.query(minX - 9, minZ - 9, maxX + 9, maxZ + 9, h) : [];
	return {
		id: b.id, b, outer, holes, rings, frame, h, area: outerArea,
		bbox: { minX, maxX, minZ, maxZ, bw: maxX - minX, bd: maxZ - minZ },
		localBBox, usable, stepCaps, canopy,
		elevationAt: ctx.elevationAt || ((bb, x, z) => h),
		cfg,
	};
}

/* Exact fit test: footprint inside roof rings with clearance, clear of holes,
 * step caps, canopy obstacles and (optionally) already placed items. */
export function itemFits(roof, placed, meta, x, z, yaw, scale) {
	const cfg = roof.cfg;
	const poly = transformFootprint(meta, x, z, yaw, scale);
	const samples = peripheralSamples(poly, 0.14);
	// include interior reference points (centroid + corner midpoints) so a concave roof
	// notch or hole can never intrude between boundary samples
	let pcx = 0, pcz = 0;
	for (const q of poly) { pcx += q[0]; pcz += q[1]; }
	pcx /= poly.length; pcz /= poly.length;
	samples.push([pcx, pcz]);
	for (const q of poly) samples.push([(q[0] + pcx) / 2, (q[1] + pcz) / 2]);
	const clearance = cfg.roofEdgeSetbackM;
	// 1) inside outer, outside holes, minimum clearance from every ring edge
	for (const p of samples) {
		if (!pointInRing(p[0], p[1], roof.outer)) return false;
		for (const h of roof.holes) if (pointInRing(p[0], p[1], h)) return false;
		if (distToRings(p[0], p[1], roof.rings) < clearance - 1e-6) return false;
	}
	// 2) height constraint + elevation flatness (slope)
	let eMin = Infinity, eMax = -Infinity;
	for (const p of poly) {
		const e = roof.elevationAt(roof.b, p[0], p[1]);
		if (e < eMin) eMin = e; if (e > eMax) eMax = e;
	}
	if (eMax - eMin > cfg.slopeToleranceM) return false;
	const baseY = eMax + cfg.floorLiftM;
	if (baseY + meta.h * scale - roof.h > cfg.maxTopAboveDeckM + 1e-9) return false;
	// 3) baked step-cap boxes (world AABB, expanded by margin)
	const expanded = [];
	for (const sc of roof.stepCaps) {
		const sm = cfg.stepCapMarginM + 0.03;
		const x0 = sc.cx - sc.hw - sm, x1 = sc.cx + sc.hw + sm;
		const z0 = sc.cz - sc.hd - sm, z1 = sc.cz + sc.hd + sm;
		expanded.push([x0, z0, x1, z1]);
		let hit = false;
		for (const p of samples) if (p[0] >= x0 && p[0] <= x1 && p[1] >= z0 && p[1] <= z1) { hit = true; break; }
		if (!hit) {
			for (const c of [[x0, z0], [x1, z0], [x1, z1], [x0, z1]]) if (pointInRing(c[0], c[1], poly)) { hit = true; break; }
		}
		if (hit) return false;
	}
	// 4) canopy / crown circles vs item OBB (local-space clamp)
	const c = Math.cos(yaw), s = Math.sin(yaw);
	const localPts = footprintLocal(meta);
	for (const ob of roof.canopy) {
		if (ob.r + cfg.canopyMarginM > 30) continue;
		// quick reject
		if (Math.hypot(ob.x - x, ob.z - z) > ob.r + cfg.canopyMarginM + metaScaleBound(meta, scale)) continue;
		const dx = ob.x - x, dz = ob.z - z;
		const lx = ((dx * c - dz * s) / scale), lz = ((dx * s + dz * c) / scale);
		const d = pointToConvexDistLocal(lx, lz, localPts) * scale;
		if (d < ob.r + cfg.canopyMarginM) return false;
	}
	// 5) placed items (SAT with gap)
	if (placed && placed.length) {
		for (const it of placed) if (polysOverlapGap(poly, it.poly, cfg.itemGapM)) return false;
	}
	return { poly, baseY, topY: baseY + meta.h * scale };
}

/* Compute candidate local positions for a prototype and pick the best fitting one. */
function tryPlace(roof, placed, protoName, opts, R) {
	const cfg = roof.cfg;
	const meta = cfg.prototypes[protoName];
	if (!meta) throw new Error("unknown roof prototype " + protoName);
	const scaleLo = opts.scaleRange ? opts.scaleRange[0] : meta.scale[0];
	const scaleHi = opts.scaleRange ? opts.scaleRange[1] : meta.scale[1];
	const scale = opts.scale != null ? opts.scale : lerp(scaleLo, scaleHi, R(opts.key + "|scale"));
	const basePhi = opts.phi || 0;
	const jitterAmp = opts.yawJitter != null ? opts.yawJitter : 0.05;
	const yawOff = (R(opts.key + "|yaw") * 2 - 1) * jitterAmp;
	const yaw = roof.frame.yaw + basePhi + yawOff;
	const [es, et] = localFootprintExtents(meta, scale, basePhi);
	const us = roof.usable;
	const sMin = us.s0 + es, sMax = us.s1 - es, tMin = us.t0 + et, tMax = us.t1 - et;
	if (!opts.candidates && (sMin > sMax + 1e-6 || tMin > tMax + 1e-6)) {
		if (opts.allowRotate && Math.abs(basePhi) < 0.1) return tryPlace(roof, placed, protoName, { ...opts, phi: Math.PI / 2, allowRotate: false, key: opts.key + "|rot" }, R);
		return null;
	}
	let candidates = [];
	const pushCand = (s, t, phi, scoreBase) => {
		const ss = clamp(s, sMin, sMax), tt = clamp(t, tMin, tMax);
		candidates.push({ s: ss, t: tt, phi, score: scoreBase + (ss - s) ** 2 + (tt - t) ** 2 });
	};
	if (opts.candidates) {
		// explicit candidates: [{s,t,phi,score?}] in building-frame local coordinates
		for (const c of opts.candidates) candidates.push({ s: c.s, t: c.t, phi: c.phi != null ? c.phi : basePhi, score: c.score || 0 });
	} else {
		const corner = opts.corner;
		let as, at;
		if (opts.center) {
			as = (sMin + sMax) / 2 + (opts.center[0] || 0) * (sMax - sMin) / 2;
			at = (tMin + tMax) / 2 + (opts.center[1] || 0) * (tMax - tMin) / 2;
		} else {
			const pad = opts.pad != null ? opts.pad : 0.0;
			const sLo = sMin + pad, sHi = sMax - pad, tLo = tMin + pad, tHi = tMax - pad;
			as = (corner & 1) ? sHi : sLo;
			at = (corner & 2) ? tHi : tLo;
		}
		as = clamp(as, sMin, sMax); at = clamp(at, tMin, tMax);
		const spreadS = opts.spreadS != null ? opts.spreadS : (opts.spread != null ? opts.spread : 0);
		const spreadT = opts.spreadT != null ? opts.spreadT : (opts.spread != null ? opts.spread : 0);
		if (spreadS > 0 || spreadT > 0) {
			const step = Math.max(0.3, Math.min(0.55, Math.max(spreadS, spreadT) / 3.2 || 0.4));
			const ns = Math.max(1, Math.ceil((2 * spreadS) / step)), nt = Math.max(1, Math.ceil((2 * spreadT) / step));
			for (let i = 0; i <= ns; i++) for (let j = 0; j <= nt; j++) {
				const s = as - spreadS + (2 * spreadS * i) / ns, t = at - spreadT + (2 * spreadT * j) / nt;
				pushCand(s, t, basePhi, 0);
			}
			// also the exact anchor
			pushCand(as, at, basePhi, -0.05);
		} else {
			pushCand(as, at, basePhi, 0);
		}
		// full usable-area fallback grid (biased to anchor)
		if (opts.fallback !== false) {
			const stepF = Math.max(0.55, Math.min(1.25, Math.min(sMax - sMin, tMax - tMin) / 5 + 0.25));
			const nS = Math.floor((sMax - sMin) / stepF), nT = Math.floor((tMax - tMin) / stepF);
			const offS = (sMax - sMin - nS * stepF) / 2, offT = (tMax - tMin - nT * stepF) / 2;
			// cap the grid on macro roofs
			let strideS = 1, strideT = 1;
			if ((nS + 1) * (nT + 1) > 260) { strideS = Math.max(1, Math.ceil((nS + 1) / 12)); strideT = Math.max(1, Math.ceil((nT + 1) / 18)); }
			for (let i = 0; i <= nS; i += strideS) for (let j = 0; j <= nT; j += strideT) {
				const s = sMin + offS + i * stepF, t = tMin + offT + j * stepF;
				candidates.push({ s, t, phi: basePhi, score: 10 + (s - as) ** 2 + (t - at) ** 2 });
			}
		}
	}
	const jitKey = opts.key + "|cand";
	candidates.sort((a, b) => (a.score - b.score) || 0);
	let tryLimit = opts.tryLimit || (opts.candidates ? candidates.length : 42);
	let tried = 0;
	for (const c of candidates) {
		if (tried++ >= tryLimit) break;
		// deterministic tie-break jitter inside the sorted head; score stays anchor-biased
		const jit = c.score < 5 ? (R(jitKey + "|" + tried) - 0.5) * 0.35 : 0;
		c._jit = jit;
	}
	// re-sort only among small scores to respect anchor with slight organic scatter
	if (opts.candidates) {
		// candidates order is authoritative (no re-sort)
	} else {
		candidates.sort((a, b) => (a.score + (a._jit || 0)) - (b.score + (b._jit || 0)));
	}
	for (const c of candidates) {
		// candidate local (s,t) + relative yaw c.phi -> world
		const rel = c.phi - basePhi;
		const cs = Math.cos(rel), sn = Math.sin(rel);
		const yw = Math.atan2(-roof.frame.uz, roof.frame.ux);
		// compute world from frame local (s,t)
		const [wx, wz] = roof.frame.toWorld(c.s, c.t);
		let phiAbs = basePhi + yawOff + rel;
		let candYaw = yw + phiAbs;
		// if this candidate uses a different phi, yaw jitter still applies
		const fit = itemFits(roof, placed, meta, wx, wz, candYaw, scale);
		if (!fit) continue;
		const item = {
			proto: protoName, x: wx, y: fit.baseY, z: wz, yaw: candYaw, scale,
			ls: c.s, lt: c.t, lphi: phiAbs, poly: fit.poly, kind: meta.kind,
			topY: fit.topY, height: meta.h * scale,
		};
		placed.push(item);
		return item;
	}
	return null;
}

function metaScaleBound(meta, scale) {
	if (meta.shape === "circle") return meta.r * scale;
	if (meta.shape === "rect") return Math.hypot(meta.hx, meta.hz) * scale;
	let r = 0; for (const p of meta.pts) r = Math.max(r, Math.hypot(p[0], p[1]));
	return r * scale;
}

/* relative candidate offsets around a placed parent, in building-frame local coordinates */
function aroundParent(parent, offsets) {
	return offsets.map((o) => {
		const basePhi = parent.lphi;
		const cs = Math.cos(basePhi), sn = Math.sin(basePhi);
		// offset given in parent's local (x along parent long axis, z across), rotated into frame
		const ds = o.dx * cs + o.dz * sn;
		const dt = -o.dx * sn + o.dz * cs;
		return { s: parent.ls + ds, t: parent.lt + dt, phi: o.phi != null ? o.phi : basePhi, score: o.score || 0 };
	});
}

/* ------------------------------------------------------------------ per-building composition */
function makeRng(id) {
	const cache = new Map();
	return (key) => {
		let v = cache.get(key);
		if (v === undefined) { v = unit(id + "|" + HASH_NS + "|" + key); cache.set(key, v); }
		return v;
	};
}

function pickScale(R, key, meta) {
	if (meta.shape === "circle" && meta.scale) return lerp(meta.scale[0], meta.scale[1], R(key + "|scale"));
	return lerp(meta.scale[0], meta.scale[1], R(key + "|scale"));
}

function protoExtents(meta, scale, phi) {
	const c = Math.cos(phi), s = Math.sin(phi);
	let es = 0, et = 0;
	for (const p of footprintLocal(meta)) {
		const u = p[0] * c + p[1] * s, v = -p[0] * s + p[1] * c;
		if (Math.abs(u) * scale > es) es = Math.abs(u) * scale;
		if (Math.abs(v) * scale > et) et = Math.abs(v) * scale;
	}
	return [es, et];
}

/* Build edge-hugging candidates for a prototype in building-frame local coords.
 * Every candidate touches a usable-box edge (inside the 0.42 m roof-edge setback)
 * with the prototype long axis aligned to that edge when requested. */
function edgeCandidates(roof, protoName, scale, opts, R) {
	const cfg = roof.cfg, meta = cfg.prototypes[protoName], us = roof.usable;
	const pad = opts.pad != null ? opts.pad : 0.02;
	const out = [];
	const orientations = meta.shape === "circle" ? [0] : (opts.orientations || [0, Math.PI / 2]);
	const fractions = opts.fractions || [0, 0.5, 1];
	for (const phi of orientations) {
		const [es, et] = protoExtents(meta, scale, phi);
		const square = Math.abs(es - et) < 1e-6;
		const longAlongS = es > et;
		const canT = !opts.alignLongAlongEdge || longAlongS || square;
		const canS = !opts.alignLongAlongEdge || !longAlongS || square;
		if (canT) {
			const sMin = us.s0 + es + pad, sMax = us.s1 - es - pad;
			if (sMax >= sMin - 1e-6) {
				for (const side of [1, -1]) {
					const tC = (side > 0 ? us.t0 : us.t1) + side * (et + pad);
					for (const f of fractions) out.push({ s: sMin + (sMax - sMin) * f, t: tC, phi, score: 0 });
				}
			}
		}
		if (canS) {
			const tMin = us.t0 + et + pad, tMax = us.t1 - et - pad;
			if (tMax >= tMin - 1e-6) {
				for (const side of [1, -1]) {
					const sC = (side > 0 ? us.s0 : us.s1) + side * (es + pad);
					for (const f of fractions) out.push({ s: sC, t: tMin + (tMax - tMin) * f, phi, score: 0 });
				}
			}
		}
	}
	if (out.length > 1) {
		const k = Math.floor(R((opts.key || "edge") + "|order") * out.length);
		return out.slice(k).concat(out.slice(0, k));
	}
	return out;
}

function placeEdge(roof, placed, protoName, opts, R) {
	const cfg = roof.cfg, meta = cfg.prototypes[protoName];
	const scale = opts.scale != null ? opts.scale : pickScale(R, opts.key, meta);
	const candidates = edgeCandidates(roof, protoName, scale, opts, R);
	if (!candidates.length) return null;
	return tryPlace(roof, placed, protoName, {
		key: opts.key, candidates, phi: opts.phi || 0, scale,
		yawJitter: opts.yawJitter != null ? opts.yawJitter : 0.03, fallback: false,
	}, R);
}

function cornerOffsets(span) {
	// deterministic ordered nudges inward from a roof corner so tapered / angled real
	// footprints still seat the grouped service cluster in one corner.
	const steps = [0, 0.16, 0.32, 0.52, 0.78, Math.max(1.05, span * 0.22)];
	const out = [];
	for (const ds of steps) for (const dt of steps) out.push([ds, dt, ds + dt]);
	out.sort((a, b) => (a[2] - b[2]) || (a[0] - b[0]) || (a[1] - b[1]));
	return out.map((o) => [o[0], o[1]]);
}

function placeServiceCluster(roof, placed, R, opts) {
	const cfg = roof.cfg, meta = cfg.prototypes;
	const us = roof.usable;
	const wantBox = !!opts.box;
	const nTin = Math.max(0, opts.tinacos | 0);
	const nAc = Math.max(0, opts.acs | 0);
	const boxMeta = meta["service:box"], acMeta = meta["ac:roof:unit"], tinMeta = meta["tinaco:roof:beige"];
	const chosenCorner = opts.corner & 3;
	const pad = 0.02;
	const cornerDirs = [];
	for (let ci = 0; ci < 4; ci++) {
		const corner = (chosenCorner + ci) & 3;
		const sx = (corner & 1) ? -1 : 1, st = (corner & 2) ? -1 : 1;
		cornerDirs.push({ corner, sx, st, edgeS: sx > 0 ? us.s0 : us.s1, edgeT: st > 0 ? us.t0 : us.t1 });
	}
	const nudges = cornerOffsets(Math.min(us.w, us.d));
	const boxScales = [pickScale(R, opts.key + "|box", boxMeta), boxMeta.scale[0]];
	let boxInfo = null, boxCornerIdx = 0;
	if (wantBox) {
		outer: for (let ci = 0; ci < 4; ci++) {
			const cd = cornerDirs[ci];
			for (const scale of boxScales) {
				const es = boxMeta.hx * scale, et = boxMeta.hz * scale;
				const sC = cd.edgeS + cd.sx * (es + pad), tC = cd.edgeT + cd.st * (et + pad);
				const cands = nudges.map(([ds, dt]) => ({ s: sC + cd.sx * ds, t: tC + cd.st * dt, phi: 0 }));
				const it = tryPlace(roof, placed, "service:box", {
					key: opts.key + "|box", candidates: cands, phi: 0, scale, yawJitter: 0.0, fallback: false,
				}, R);
				if (it) {
					boxInfo = { es: es * it.scale / scale, et: et * it.scale / scale, scale: it.scale, item: it };
					boxCornerIdx = ci;
					break outer;
				}
			}
		}
	}
	for (let ci = boxInfo ? 0 : 0; ci < cornerDirs.length; ci++) {
		if (boxInfo && ci > 0) break;
		const cd = boxInfo ? cornerDirs[boxCornerIdx] : cornerDirs[ci];
		const sx = cd.sx, st = cd.st, edgeS = cd.edgeS, edgeT = cd.edgeT;
		const before = placed.length;
		if (boxInfo) {
			const bItem = boxInfo.item;
			const bxEs = boxInfo.es, bxEt = boxInfo.et;
			// distance from the corner edges to the box's inner faces (accounts for the inward nudge)
			const farS = Math.max(0, sx * (bItem.ls + sx * bxEs - edgeS));
			const farT = Math.max(0, st * (bItem.lt + st * bxEt - edgeT));
			// AC row along the s-edge beside the bulkhead, grouped in one neat line
			if (nAc > 0) {
				const aScaleBase = pickScale(R, opts.key + "|ac", acMeta);
				for (let i = 0; i < nAc; i++) {
					const aScale = i === 0 ? aScaleBase : pickScale(R, opts.key + "|ac|" + i, acMeta);
					const ax = acMeta.hx * aScale, az = acMeta.hz * aScale;
					const sC = edgeS + sx * (farS + cfg.itemGapM + ax + i * (2 * acMeta.hx * aScaleBase + cfg.itemGapM));
					const tC = edgeT + st * (az + pad);
					const cands = nudges.slice(0, 8).map(([ds, dt]) => ({ s: sC + sx * ds, t: tC + st * dt, phi: 0 }));
					const it = tryPlace(roof, placed, "ac:roof:unit", {
						key: opts.key + "|ac|" + i, candidates: cands, phi: 0, scale: aScale, yawJitter: 0.0, fallback: false,
					}, R);
					if (!it) break;
				}
			}
			// Tinaco row along the t-edge, hugging the other arm of the same corner; if the
			// roof edge is angled/tight, fall back to a slot hugging the box or previous tank.
			if (nTin > 0) {
				const tScaleBase = pickScale(R, opts.key + "|tinaco", tinMeta);
				let cursorT = farT + cfg.itemGapM;
				let lastTin = null;
				for (let i = 0; i < nTin; i++) {
					const tScale = i === 0 ? tScaleBase : pickScale(R, opts.key + "|tinaco|" + i, tinMeta);
					const r = tinMeta.r * tScale;
					const tone = R(opts.key + "|tinaco-tone|" + i) < 0.38 ? "tinaco:roof:dark" : "tinaco:roof:beige";
					const sC = edgeS + sx * (r + pad), tC = edgeT + st * (cursorT + r);
					const cands = nudges.slice(0, 8).map(([ds, dt]) => ({ s: sC + sx * ds, t: tC + st * dt, phi: 0 }));
					const around = (anchor, esA, etA) => [
						[anchor.ls + sx * (esA + r + cfg.itemGapM), anchor.lt],
						[anchor.ls, anchor.lt + st * (etA + r + cfg.itemGapM)],
						[anchor.ls + sx * (esA + r + cfg.itemGapM), anchor.lt + st * (etA + r + cfg.itemGapM)],
						[anchor.ls - sx * (esA + r + cfg.itemGapM), anchor.lt],
						[anchor.ls, anchor.lt - st * (etA + r + cfg.itemGapM)],
					];
					const anchors = [around(bItem, bxEs, bxEt), lastTin ? around(lastTin, r, r) : []];
					for (const list of anchors) for (const [s2, t2] of list) cands.push({ s: s2, t: t2, phi: 0 });
					const it = tryPlace(roof, placed, tone, {
						key: opts.key + "|tinaco|" + i, candidates: cands, phi: 0, scale: tScale, yawJitter: 0.0, fallback: false,
					}, R);
					if (!it) break;
					lastTin = it;
					cursorT = st * (it.lt + st * r - edgeT) + cfg.itemGapM;
				}
			}
		} else {
			// No stair bulkhead: keep equipment in one tight row along the longer usable edge.
			const alongS = us.w >= us.d;
			let cursor = 0;
			if (alongS) {
				const tBase = pickScale(R, opts.key + "|tinaco", tinMeta);
				for (let i = 0; i < nTin; i++) {
					const tScale = i === 0 ? tBase : pickScale(R, opts.key + "|tinaco|" + i, tinMeta);
					const r = tinMeta.r * tScale;
					const tone = R(opts.key + "|tinaco-tone|" + i) < 0.38 ? "tinaco:roof:dark" : "tinaco:roof:beige";
					const sC = edgeS + sx * (cursor + r + pad), tC = edgeT + st * (r + pad);
					const cands = nudges.slice(0, 6).map(([ds, dt]) => ({ s: sC + sx * ds, t: tC + st * dt, phi: 0 }));
					const it = tryPlace(roof, placed, tone, {
						key: opts.key + "|tinaco|" + i, candidates: cands, phi: 0, scale: tScale, yawJitter: 0.0, fallback: false,
					}, R);
					if (!it) break;
					cursor = sx * (it.ls + sx * r - edgeS) + cfg.itemGapM;
				}
				if (nAc > 0) {
					const aBase = pickScale(R, opts.key + "|ac", acMeta);
					for (let i = 0; i < nAc; i++) {
						const aScale = i === 0 ? aBase : pickScale(R, opts.key + "|ac|" + i, acMeta);
						const ax = acMeta.hx * aScale, az = acMeta.hz * aScale;
						const sC = edgeS + sx * (cursor + ax + cfg.itemGapM), tC = edgeT + st * (az + pad);
						const cands = nudges.slice(0, 6).map(([ds, dt]) => ({ s: sC + sx * ds, t: tC + st * dt, phi: 0 }));
						const it = tryPlace(roof, placed, "ac:roof:unit", {
							key: opts.key + "|ac|" + i, candidates: cands, phi: 0, scale: aScale, yawJitter: 0.0, fallback: false,
						}, R);
						if (!it) break;
						cursor = sx * (it.ls + sx * ax - edgeS) + cfg.itemGapM;
					}
				}
			} else {
				const tBase = pickScale(R, opts.key + "|tinaco", tinMeta);
				for (let i = 0; i < nTin; i++) {
					const tScale = i === 0 ? tBase : pickScale(R, opts.key + "|tinaco|" + i, tinMeta);
					const r = tinMeta.r * tScale;
					const tone = R(opts.key + "|tinaco-tone|" + i) < 0.38 ? "tinaco:roof:dark" : "tinaco:roof:beige";
					const sC = edgeS + sx * (r + pad), tC = edgeT + st * (cursor + r + pad);
					const cands = nudges.slice(0, 6).map(([ds, dt]) => ({ s: sC + sx * ds, t: tC + st * dt, phi: 0 }));
					const it = tryPlace(roof, placed, tone, {
						key: opts.key + "|tinaco|" + i, candidates: cands, phi: 0, scale: tScale, yawJitter: 0.0, fallback: false,
					}, R);
					if (!it) break;
					cursor = st * (it.lt + st * r - edgeT) + cfg.itemGapM;
				}
				if (nAc > 0) {
					const aBase = pickScale(R, opts.key + "|ac", acMeta);
					for (let i = 0; i < nAc; i++) {
						const aScale = i === 0 ? aBase : pickScale(R, opts.key + "|ac|" + i, acMeta);
						const ax = acMeta.hx * aScale, az = acMeta.hz * aScale;
						const sC = edgeS + sx * (ax + pad), tC = edgeT + st * (cursor + az + cfg.itemGapM);
						const cands = nudges.slice(0, 6).map(([ds, dt]) => ({ s: sC + sx * ds, t: tC + st * dt, phi: Math.PI / 2 }));
						const it = tryPlace(roof, placed, "ac:roof:unit", {
							key: opts.key + "|ac|" + i, candidates: cands, phi: Math.PI / 2, scale: aScale, yawJitter: 0.0, fallback: false,
						}, R);
						if (!it) break;
						cursor = st * (it.lt + st * az - edgeT) + cfg.itemGapM;
					}
				}
			}
		}
		if (placed.length > before) return true;
	}
	return false;
}

export function classifyPrepared(roof, R, ctx) {
	const cfg = roof.cfg, P = cfg.prob, A = cfg.archetype, us = roof.usable;
	const area = roof.area, h = roof.h;
	const floors = Math.max(1, Math.round(h / 3.0));
	const minSide = Math.min(us.w, us.d), longSide = Math.max(us.w, us.d);
	const bboxArea = Math.max(1e-6, roof.localBBox.w * roof.localBBox.d);
	const ratio = area / bboxArea;
	const aspect = longSide / Math.max(1e-6, minSide);
	const site = ctx.site;
	const cx = roof.b.centroid ? roof.b.centroid[0] : (roof.bbox.minX + roof.bbox.maxX) / 2;
	const cz = roof.b.centroid ? roof.b.centroid[1] : (roof.bbox.minZ + roof.bbox.maxZ) / 2;
	const shore = site ? site.shoreDist(cx, cz) : Infinity;
	const road = site ? site.roadDist(cx, cz) : Infinity;
	const majorRoad = site ? site.majorRoadDist(cx, cz) : road;
	const base = area >= 20 && area <= cfg.maxFlatPlaceableAreaM2 && minSide >= 2.0;
	if (!base) return { archetype: "house-plain", variant: "plain", shore, road, majorRoad, floors };

	// Thatched palapa roofs on some low buildings close to the beach / hotel zone.
	const palapaRoofEligible = shore <= A.palapaMaxShoreM && h <= A.palapaMaxHeightM &&
		area >= A.palapaMinAreaM2 && area <= A.palapaMaxAreaM2 && minSide >= A.palapaMinSideM &&
		ratio >= A.palapaMinRatio && aspect <= A.palapaMaxAspect;
	if (palapaRoofEligible && R("archetype-palapa-roof") < P.palapaRoof)
		return { archetype: "hotel-beach", variant: "palapa-roof", shore, road, majorRoad, floors };

	// Tulum norm: apartment/condo buildings (3+ storeys OR a large footprint) mostly get the
	// composed edge pool + deck + shade + planters roof when the usable roof can hold it.
	const condoClass = floors >= A.condoMinFloors || area >= A.condoLargeAreaM2;
	const condoEligible = condoClass && area >= A.condoMinAreaM2 && minSide >= A.condoMinSideM &&
		longSide >= A.condoMinLongM && ratio >= A.condoMinRatio && aspect <= A.condoMaxAspect;
	if (condoEligible && R("archetype-condo") < P.condo)
		return { archetype: "condo", variant: "pool-deck", shore, road, majorRoad, floors };

	const hotelEligible = shore <= A.hotelMaxShoreM && area >= A.hotelMinAreaM2 && minSide >= A.hotelMinSideM &&
		ratio >= A.hotelMinRatio && aspect <= A.hotelMaxAspect;
	if (hotelEligible && R("archetype-hotel") < P.hotelBeach)
		return { archetype: "hotel-beach", variant: "beach-pool", shore, road, majorRoad, floors };

	const commercialEligible =
		(majorRoad <= A.commercialMajorRoadM && area >= A.commercialMinAreaM2 && h >= A.commercialMinHeightM && h <= A.commercialMaxHeightM) ||
		(majorRoad <= A.commercialByRoadM && area >= A.commercialByRoadMinAreaM2) ||
		(area >= A.commercialLargeAreaM2 && ratio >= 0.68 && road <= A.commercialLargeRoadM) ||
		(majorRoad <= A.commercialWideRoadM && area >= A.commercialWideAreaM2 && ratio >= 0.68);
	if (commercialEligible && R("archetype-commercial") < P.commercial)
		return { archetype: "commercial-service", variant: "service", shore, road, majorRoad, floors };

	// Houses: roughly one third get a lightweight terrace (malla/pergola + loungers + planters);
	// the rest are service-only (access box + tinaco corner on most roofs).
	const terraceEligible = area >= A.terraceMinAreaM2 && minSide >= A.terraceMinSideM && h <= A.terraceMaxHeightM;
	if (terraceEligible && R("archetype-terrace") < P.terrace)
		return { archetype: "house-terrace", variant: "terrace", shore, road, majorRoad, floors };

	if (R("archetype-service-corner") < P.serviceBox)
		return { archetype: "house-plain", variant: "service-corner", shore, road, majorRoad, floors };
	return { archetype: "house-plain", variant: "plain", shore, road, majorRoad, floors };
}

export function classifyBuilding(b, ctx = {}) {
	const roof = prepareRoof(b, ctx);
	if (!roof) return null;
	return classifyPrepared(roof, makeRng(b.id), ctx);
}

function placePalapaRoof(roof, placed, R) {
	const cfg = roof.cfg, us = roof.usable;
	const names = ["palapa:roof", "palapa:roof:deep", "palapa:roof:square"];
	const options = [];
	for (const name of names) {
		const meta = cfg.prototypes[name];
		for (const phi of [0, Math.PI / 2]) {
			const c = Math.cos(phi), s = Math.sin(phi);
			let ex = 0, ez = 0;
			for (const p of footprintLocal(meta)) {
				ex = Math.max(ex, Math.abs(p[0] * c + p[1] * s));
				ez = Math.max(ez, Math.abs(-p[0] * s + p[1] * c));
			}
			const pad = 0.03;
			let scale = Math.min((us.w - 2 * pad) / (2 * ex), (us.d - 2 * pad) / (2 * ez));
			scale = Math.min(meta.scale[1], scale);
			if (scale < meta.scale[0]) continue;
			const covW = (2 * ex * scale) / us.w, covD = (2 * ez * scale) / us.d;
			if (covW < 0.60 || covD < 0.60) continue;
			options.push({ name, phi, scale, score: covW * covD + 0.02 * R("palapa-roof|" + name + "|" + phi) });
		}
	}
	options.sort((a, b) => b.score - a.score);
	for (const opt of options) {
		const sC = (us.s0 + us.s1) / 2, tC = (us.t0 + us.t1) / 2;
		const it = tryPlace(roof, placed, opt.name, {
			key: "palapa-roof", candidates: [{ s: sC, t: tC, phi: opt.phi }],
			phi: opt.phi, scale: opt.scale, yawJitter: 0.0, fallback: false,
		}, R);
		if (it) return it;
	}
	return null;
}

function placePoolAlongEdge(roof, placed, R, area) {
	const cfg = roof.cfg, us = roof.usable;
	const pref = R("pool-proto");
	const scaleBase = { "pool:lap": 1.0, "pool:round": 1.04, "pool:plunge": 0.98 };
	let order;
	if (us.w >= us.d) {
		order = pref < 0.46 ? ["pool:lap", "pool:round", "pool:plunge"] : pref < 0.80 ? ["pool:round", "pool:plunge", "pool:lap"] : ["pool:plunge", "pool:round", "pool:lap"];
	} else {
		order = pref < 0.50 ? ["pool:lap", "pool:plunge", "pool:round"] : pref < 0.80 ? ["pool:round", "pool:plunge", "pool:lap"] : ["pool:plunge", "pool:lap", "pool:round"];
	}
	for (const pname of order) {
		const meta = cfg.prototypes[pname];
		const scaleMin = meta.scale[0], scaleMax = meta.scale[1];
		const scales = [lerp(scaleMin, scaleMax, 0.35 + 0.5 * R("pool-scale|" + pname)), scaleMin];
		for (const scale of scales) {
			const edges = [];
			if (pname === "pool:round") {
				edges.push({ axis: "t", side: 1, phi: 0 }, { axis: "t", side: -1, phi: 0 }, { axis: "s", side: 1, phi: 0 }, { axis: "s", side: -1, phi: 0 });
			} else {
				const [e0] = protoExtents(meta, scale, 0);
				// long axis of both rectangular pools is local z: phi=PI/2 puts it along frame s.
				const half = protoExtents(meta, 1, 0);
				const longAxisLocalX = half[0] > half[1];
				const phiAlongS = longAxisLocalX ? 0 : Math.PI / 2;
				const phiAlongT = longAxisLocalX ? Math.PI / 2 : 0;
				edges.push({ axis: "t", side: 1, phi: phiAlongS }, { axis: "t", side: -1, phi: phiAlongS }, { axis: "s", side: 1, phi: phiAlongT }, { axis: "s", side: -1, phi: phiAlongT });
			}
			const start = Math.floor(R("pool-edge|" + pname + "|" + scale) * edges.length) % edges.length;
			const ordered = edges.slice(start).concat(edges.slice(0, start));
			for (const edge of ordered) {
				const [es, et] = protoExtents(meta, scale, edge.phi);
				const cands = [];
				const offsets = [0, 0.25, -0.25];
				if (edge.axis === "t") {
					const tC = (edge.side > 0 ? us.t0 : us.t1) + edge.side * (et + 0.04);
					const free = us.w - 2 * es - 0.08;
					if (free < -1e-6) continue;
					for (const f of offsets) cands.push({ s: (us.s0 + us.s1) / 2 + f * free, t: tC, phi: edge.phi });
				} else {
					const sC = (edge.side > 0 ? us.s0 : us.s1) + edge.side * (es + 0.04);
					const free = us.d - 2 * et - 0.08;
					if (free < -1e-6) continue;
					for (const f of offsets) cands.push({ s: sC, t: (us.t0 + us.t1) / 2 + f * free, phi: edge.phi });
				}
				const it = tryPlace(roof, placed, pname, {
					key: "pool", candidates: cands, phi: edge.phi, scale,
					yawJitter: 0.025, fallback: false,
				}, R);
				if (it) return it;
			}
		}
	}
	return null;
}

function placeShade(roof, placed, R, opts) {
	const cfg = roof.cfg;
	const r = R(opts.key + "|proto");
	const order = [];
	if (opts.allowPalapa && r < opts.palapaProb) {
		order.push("palapa");
	} else {
		const tone = R(opts.key + "|tone");
		const tri = R(opts.key + "|tri") < 0.34;
		if (tri) order.push(tone < 0.55 ? "malla3:ivory" : "malla3:sand");
		else order.push(tone < 0.36 ? "malla4:ivory" : tone < 0.68 ? "malla4:sand" : "malla4:clay");
	}
	// compact fallbacks: triangular sail then a small timber pergola
	for (const alt of ["malla3:ivory", "malla3:sand", "pergola"]) if (!order.includes(alt)) order.push(alt);
	if (!order.includes("palapa")) order.push("palapa");
	for (const proto of order) {
		const meta = cfg.prototypes[proto];
		const tries = [pickScale(R, opts.key + "|" + proto, meta), meta.scale[0]];
		for (const scale of tries) {
			const it = placeEdge(roof, placed, proto, {
				key: opts.key + "|" + proto, scale, alignLongAlongEdge: false,
				fractions: [0.5, 0.25, 0.75, 0, 1], pad: 0.035, phi: 0, yawJitter: 0.04,
			}, R);
			if (it) return it;
		}
	}
	return null;
}

function placeLoungers(roof, placed, R, opts) {
	const cfg = roof.cfg, meta = cfg.prototypes["lounger:deck"];
	const count = opts.count | 0;
	let placedCount = 0;
	let first = null;
	for (let i = 0; i < count; i++) {
		const key = opts.key + "|l" + i;
		const scale = pickScale(R, key, meta);
		let it = null;
		if (first) {
			const [fes, fet] = protoExtents(meta, first.scale, first.lphi);
			const [es, et] = protoExtents(meta, scale, first.lphi);
			const sHug = Math.abs(first.ls - (roof.usable.s0 + fes)) < 0.12 || Math.abs(first.ls - (roof.usable.s1 - fes)) < 0.12;
			const cands = [];
			const span = 2 * (sHug ? fes : fet) + cfg.itemGapM;
			if (sHug) {
				for (const dir of [1, -1]) {
					const sC = first.ls + dir * (fes + cfg.itemGapM + (sHug ? es : es));
					cands.push({ s: sC, t: first.lt, phi: first.lphi });
				}
			} else {
				for (const dir of [1, -1]) {
					const tC = first.lt + dir * (fet + cfg.itemGapM + et);
					cands.push({ s: first.ls, t: tC, phi: first.lphi });
				}
			}
			it = tryPlace(roof, placed, "lounger:deck", { key, candidates: cands, phi: first.lphi, scale, yawJitter: 0.02, fallback: false }, R);
		}
		if (!it) {
			it = placeEdge(roof, placed, "lounger:deck", {
				key: key + "|edge", scale, alignLongAlongEdge: true, fractions: [0.5, 0.25, 0.75, 0, 1],
				pad: 0.03, phi: 0, yawJitter: 0.02,
			}, R);
		}
		if (!it) {
			it = placeEdge(roof, placed, "lounger:deck", {
				key: key + "|small", scale: meta.scale[0], alignLongAlongEdge: false, fractions: [0.5, 0.25, 0.75, 0, 1],
				pad: 0.03, phi: 0, yawJitter: 0.02,
			}, R);
		}
		if (!it) {
			// last-resort free spot nearest the terrace anchor (shade / first lounger), never random scatter
			const us = roof.usable, ref = opts.anchor || first;
			let cx = 0, cz = 0;
			if (ref && us.w > 1e-6 && us.d > 1e-6) {
				cx = Math.max(-0.8, Math.min(0.8, ((ref.ls - (us.s0 + us.s1) / 2) / (us.w / 2))));
				cz = Math.max(-0.8, Math.min(0.8, ((ref.lt - (us.t0 + us.t1) / 2) / (us.d / 2))));
			}
			it = tryPlace(roof, placed, "lounger:deck", {
				key: key + "|near", center: [cx, cz], phi: 0, scale, yawJitter: 0.03, fallback: true, tryLimit: 120,
			}, R);
		}
		if (!it) {
			const us = roof.usable, ref = opts.anchor || first;
			let cx = 0, cz = 0;
			if (ref && us.w > 1e-6 && us.d > 1e-6) {
				cx = Math.max(-0.8, Math.min(0.8, ((ref.ls - (us.s0 + us.s1) / 2) / (us.w / 2))));
				cz = Math.max(-0.8, Math.min(0.8, ((ref.lt - (us.t0 + us.t1) / 2) / (us.d / 2))));
			}
			it = tryPlace(roof, placed, "lounger:deck", {
				key: key + "|near-rot", center: [cx, cz], phi: Math.PI / 2, scale: meta.scale[0], yawJitter: 0.03, fallback: true, tryLimit: 160,
			}, R);
		}
		if (!it) break;
		if (!first) first = it;
		placedCount++;
	}
	return placedCount;
}

function placePlanterEdge(roof, placed, R, opts) {
	const cfg = roof.cfg;
	let placedCount = 0;
	const beds = opts.beds | 0, pots = opts.pots | 0;
	for (let i = 0; i < beds; i++) {
		const key = opts.key + "|bed" + i;
		const pname = R(key + "|flower") < 0.40 ? "garden:bed:flower" : "garden:bed";
		const it = placeEdge(roof, placed, pname, {
			key, scale: pickScale(R, key, cfg.prototypes[pname]), alignLongAlongEdge: true,
			fractions: [0, 1, 0.5, 0.25, 0.75], pad: 0.04, phi: 0, yawJitter: 0.02,
		}, R);
		if (it) placedCount++;
	}
	for (let i = 0; i < pots; i++) {
		const key = opts.key + "|pot" + i;
		const it = placeEdge(roof, placed, "garden:pot", {
			key, scale: pickScale(R, key, cfg.prototypes["garden:pot"]), alignLongAlongEdge: false,
			fractions: [0, 1, 0.5], pad: 0.03, phi: 0, yawJitter: 0.05,
		}, R);
		if (it) placedCount++;
	}
	return placedCount;
}

function placeLongPlanterEdge(roof, placed, R, opts) {
	const cfg = roof.cfg;
	let placedCount = 0;
	const count = opts.count | 0;
	const meta = cfg.prototypes["planter:long"];
	for (let i = 0; i < count; i++) {
		const key = opts.key + "|long" + i;
		let it = placeEdge(roof, placed, "planter:long", {
			key, scale: pickScale(R, key, meta), alignLongAlongEdge: true,
			fractions: [0, 1, 0.5, 0.25, 0.75], pad: 0.04, phi: 0, yawJitter: 0.02,
		}, R);
		if (!it) it = placeEdge(roof, placed, "planter:long", {
			key: key + "|small", scale: meta.scale[0], alignLongAlongEdge: false,
			fractions: [0, 1, 0.5, 0.25, 0.75], pad: 0.035, phi: 0, yawJitter: 0.02,
		}, R);
		if (it) placedCount++;
	}
	return placedCount;
}

function placePoolDeckComposition(roof, placed, R, opts) {
	const cfg = roof.cfg, us = roof.usable;
	const pool = placePoolAlongEdge(roof, placed, R, roof.area);
	let placedCount = placed.length;
	if (pool) {
		const pMeta = cfg.prototypes[pool.proto];
		const [esP, etP] = protoExtents(pMeta, pool.scale, pool.lphi);
		const dT0 = (pool.lt - etP) - us.t0, dT1 = us.t1 - (pool.lt + etP);
		const dS0 = (pool.ls - esP) - us.s0, dS1 = us.s1 - (pool.ls + esP);
		let hugAxis, hugSide;
		const minT = Math.min(dT0, dT1), minS = Math.min(dS0, dS1);
		if (minT <= minS) { hugAxis = "t"; hugSide = dT0 <= dT1 ? 1 : -1; }
		else { hugAxis = "s"; hugSide = dS0 <= dS1 ? 1 : -1; }
		const gap = cfg.itemGapM;
		// one thatched palapa or shade sail over the inner lounge/garden corner
		placeShade(roof, placed, R, {
			key: opts.key + "|shade",
			allowPalapa: true,
			palapaProb: opts.archetype === "hotel-beach" ? 0.62 : 0.30,
		});
		// deck loungers in one neat row beside the pool on the inner side
		const lMeta = cfg.prototypes["lounger:deck"];
		const nWant = opts.loungers != null ? opts.loungers : (roof.area >= 240 ? 3 : 2);
		let nPlaced = 0;
		for (let i = 0; i < nWant; i++) {
			const key = opts.key + "|lounger" + i;
			const lScale = pickScale(R, key, lMeta);
			const lPhi = hugAxis === "t" ? 0 : Math.PI / 2;
			const [esL, etL] = protoExtents(lMeta, lScale, lPhi);
			const nHalf = hugAxis === "t" ? etL : esL;
			const lHalf = hugAxis === "t" ? esL : etL;
			const normalEdge = hugSide > 0 ? (hugAxis === "t" ? us.t0 : us.s0) : (hugAxis === "t" ? us.t1 : us.s1);
			const normalHalfP = hugAxis === "t" ? etP : esP;
			let normalC = normalEdge + hugSide * (2 * normalHalfP + gap + nHalf + 0.03);
			// Compute spread centers around the pool, clamped inside usable box
			const spreadMin = (hugAxis === "t" ? us.s0 : us.t0) + lHalf + 0.04;
			const spreadMax = (hugAxis === "t" ? us.s1 : us.t1) - lHalf - 0.04;
			if (spreadMax < spreadMin - 1e-6) break;
			const centerBase = hugAxis === "t" ? pool.ls : pool.lt;
			const spacing = 2 * lHalf + gap;
			const span = (nWant - 1) * spacing;
			let center = Math.max(spreadMin + (nWant - 1) * lHalf, Math.min(spreadMax - (nWant - 1) * lHalf, centerBase));
			if (spreadMax - spreadMin < (nWant - 1) * 2 * lHalf) {
				// fewer loungers will fit: place greedily from pool centre outward
				center = Math.max(spreadMin, Math.min(spreadMax, centerBase));
			}
			const pos = center + (i - (nWant - 1) / 2) * spacing;
			const cands = [];
			if (hugAxis === "t") cands.push({ s: pos, t: normalC, phi: lPhi });
			else cands.push({ s: normalC, t: pos, phi: lPhi });
			let it = tryPlace(roof, placed, "lounger:deck", { key, candidates: cands, phi: lPhi, scale: lScale, yawJitter: 0.02, fallback: false }, R);
			if (!it) {
				// slide along the deck to the nearest free slot on the same side
				const alt = [];
				for (const dir of [-1, 1]) for (let k = 1; k <= 3; k++) {
					const p2 = pos + dir * k * spacing;
					if (p2 < spreadMin || p2 > spreadMax) continue;
					if (hugAxis === "t") alt.push({ s: p2, t: normalC, phi: lPhi }); else alt.push({ s: normalC, t: p2, phi: lPhi });
				}
				it = tryPlace(roof, placed, "lounger:deck", { key: key + "|alt", candidates: alt, phi: lPhi, scale: lScale, yawJitter: 0.02, fallback: false }, R);
			}
			if (it) nPlaced++;
		}
		placedCount = placed.length;
		// planters along the roof edges (Tulum norm), kept light
		placeLongPlanterEdge(roof, placed, R, {
			key: opts.key + "|planter",
			count: roof.area >= 180 ? 2 : 1,
		});
		placedCount = placed.length;
	}
	return placedCount;
}

function placeTerraceComposition(roof, placed, R, opts) {
	const cfg = roof.cfg;
	const before = placed.length;
	// Planter first along an outer edge, then the malla/pergola shade, then a couple loungers:
	// keeps the terrace grouped and lets all three elements fit small flat roofs.
	placeLongPlanterEdge(roof, placed, R, {
		key: opts.key + "|planter",
		count: roof.area >= 85 ? 2 : 1,
	});
	// malla / pergola shade mostly, occasional small palapa on larger low terraces
	const shade = placeShade(roof, placed, R, {
		key: opts.key + "|shade",
		allowPalapa: true,
		palapaProb: roof.area >= 80 && roof.h <= 7 ? 0.16 : 0.06,
	});
	placeLoungers(roof, placed, R, { key: opts.key + "|loungers", count: roof.area >= 42 ? 2 : 1, anchor: shade });
	return placed.length - before;
}

/* Beach palapa umbrellas: a few generic thatched umbrellas on the sand between
 * coastal buildings and the shore. Seeded from coastal building ids + site position;
 * never from listing, selection, view or camera state. */
export function layoutBeachPalapas(buildings, ctx = {}) {
	const cfg = ctx.config || KIT_CONFIG, P = cfg.prob, A = cfg.archetype, site = ctx.site;
	if (!site || typeof site.shoreDist !== "function" || typeof site.nearestShore !== "function") return [];
	const candidates = [];
	for (const b of buildings) {
		const area = Number(b.area) || 0;
		const h = Math.max(2.6, Math.min(34, Number.isFinite(Number(b.height)) ? Number(b.height) : 3));
		if (area < A.beachMinAreaM2 || area > A.beachMaxAreaM2 || h > A.beachMaxHeightM) continue;
		const cx = b.centroid ? b.centroid[0] : (b.bounds[0] + b.bounds[2]) / 2;
		const cz = b.centroid ? b.centroid[1] : (b.bounds[1] + b.bounds[3]) / 2;
		const sd = site.shoreDist(cx, cz);
		if (!(sd >= A.beachMinShoreM && sd <= A.beachMaxShoreM)) continue;
		const R = makeRng(b.id);
		if (R("beach-palapa") >= P.beachPalapa) continue;
		const ns = site.nearestShore(cx, cz);
		if (!ns || !(ns.d > 1)) continue;
		const ux = (cx - ns.x) / ns.d, uz = (cz - ns.z) / ns.d;
		const tx = -uz, tz = ux;
		const shoreOffset = 15 + R("beach-dist") * 12;
		const along = (R("beach-along") * 2 - 1) * 15;
		const px = ns.x + ux * shoreOffset + tx * along;
		const pz = ns.z + uz * shoreOffset + tz * along;
		const okSpot = (x, z, scale) => {
			if (!site.isLand(x, z)) return false;
			const d = site.shoreDist(x, z);
			if (d < 6 || d > 42) return false;
			if (site.roadDist(x, z) <= 5) return false;
			if (!site.clearOfBuildings(x, z, 1.5 * scale + 0.8)) return false;
			return true;
		};
		const scale = lerp(0.88, 1.08, R("beach-scale"));
		if (!okSpot(px, pz, scale)) continue;
		const items = [{ proto: "palapa:umbrella", x: px, y: cfg.floorLiftM, z: pz, yaw: R("beach-yaw") * Math.PI * 2, scale, kind: "beach" }];
		if (R("beach-second") < P.beachSecond) {
			const s2 = lerp(0.88, 1.08, R("beach-scale2"));
			const off = (R("beach-second-dir") < 0.5 ? 1 : -1) * (1.5 * (scale + s2) + 0.7);
			const qx = px + tx * off, qz = pz + tz * off;
			if (okSpot(qx, qz, s2)) items.push({ proto: "palapa:umbrella", x: qx, y: cfg.floorLiftM, z: qz, yaw: R("beach-yaw2") * Math.PI * 2, scale: s2, kind: "beach" });
		}
		candidates.push({ id: b.id, items });
	}
	candidates.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	const accepted = [];
	for (const c of candidates) {
		if (!c.items.every((it) => accepted.every((o) => Math.hypot(o.x - it.x, o.z - it.z) >= 32))) continue;
		for (const it of c.items) {
			const sx = Math.floor((it.x + 4800) / 1600), sz = Math.floor((it.z + 6400) / 1600);
			if (sx < 0 || sx > 6 || sz < 0 || sz > 7) continue;
			it.sector = [sx, sz];
			it.key = sx + "_" + sz;
			accepted.push(it);
		}
	}
	return accepted;
}

/* Main entry: layout one building. Returns [] or an array of placed items (world coordinates). */
export function layoutBuilding(b, ctx = {}) {
	const cfg = ctx.config || KIT_CONFIG;
	const roof = prepareRoof(b, ctx);
	if (!roof) return [];
	const R = makeRng(b.id);
	const cls = classifyPrepared(roof, R, ctx);
	const sink = ctx && ctx.archetypeSink;
	if (sink) sink[b.id] = cls;
	if (roof.area < 20 || roof.area > cfg.maxFlatPlaceableAreaM2 || Math.min(roof.usable.w, roof.usable.d) < 2.0) return [];
	const placed = [];
	const corner = Math.floor(R("service|corner") * 4) & 3;
	const service = (key, boxProb, nTin, nAc, c) => {
		const box = R(key + "|box") < boxProb;
		placeServiceCluster(roof, placed, R, { key, box, tinacos: nTin, acs: nAc, corner: c != null ? c : corner });
	};
	if (cls.archetype === "house-plain") {
		if (cls.variant === "service-corner") {
			const nTin = 1 + (R("service|tinaco-n") < cfg.prob.serviceSecondTinaco ? 1 : 0);
			const nAc = R("service|ac-n") < 0.18 ? 1 : 0;
			service("service", cfg.prob.serviceBox, nTin, nAc);
		} else if (R("service|plain-plain") < 0.22) {
			// a few plain roofs stay empty; the rest still get one small grouped tank/AC
			service("service-plain", false, 1, 0);
		}
	} else if (cls.archetype === "commercial-service") {
		const nTin = 2 + (R("commercial|tinaco-n") < 0.38 ? 1 : 0);
		const nAc = 2 + (R("commercial|ac-n") < 0.48 ? 1 : 0);
		service("commercial", 0.93, nTin, nAc);
	} else if (cls.archetype === "hotel-beach" && cls.variant === "palapa-roof") {
		const pal = placePalapaRoof(roof, placed, R);
		if (!pal) {
			const ok = placeServiceCluster(roof, placed, R, { key: "service", box: R("service|box") < cfg.prob.serviceBox, tinacos: 1, acs: 0, corner });
			if (sink) sink[b.id] = { ...cls, archetype: "house-plain", variant: ok ? "service-corner" : "plain" };
		}
	} else if (cls.archetype === "condo" || cls.archetype === "hotel-beach") {
		const n = placePoolDeckComposition(roof, placed, R, { key: cls.archetype, archetype: cls.archetype });
		if (!n) {
			// footprint too tight for a pool: fall back to terrace then service-only and record what shipped
			const t = placeTerraceComposition(roof, placed, R, { key: "condo-fallback" });
			if (t) {
				if (sink) sink[b.id] = { ...cls, archetype: "house-terrace", variant: "terrace" };
			} else {
				const ok = placeServiceCluster(roof, placed, R, { key: "service", box: R("service|box") < cfg.prob.serviceBox, tinacos: 1, acs: 0, corner });
				if (sink) sink[b.id] = { ...cls, archetype: "house-plain", variant: ok ? "service-corner" : "plain" };
			}
		} else {
			// most amenity roofs also carry a grouped service corner beside the deck
			const c2 = (corner + 2) & 3;
			const nTin = 1 + (R("condo|tinaco-n") < 0.30 ? 1 : 0);
			const nAc = R("condo|ac-n") < 0.25 ? 1 : 0;
			service(cls.archetype + "-service", 0.88, nTin, nAc, c2);
		}
	} else if (cls.archetype === "house-terrace") {
		const n = placeTerraceComposition(roof, placed, R, { key: "terrace" });
		if (!n) {
			const ok = placeServiceCluster(roof, placed, R, { key: "service", box: R("service|box") < cfg.prob.serviceBox, tinacos: 1, acs: 0, corner });
			if (sink) sink[b.id] = { ...cls, archetype: "house-plain", variant: ok ? "service-corner" : "plain" };
		} else {
			// grouped service corner beside the terrace on roofs where it still fits
			service("terrace-service", 0.86, 1, 0, (corner + 1) & 3);
		}
	}
	return placed.map((it) => ({
		proto: it.proto, x: it.x, y: it.y, z: it.z, yaw: it.yaw, scale: it.scale,
		kind: it.kind, topY: it.topY, height: it.height,
	}));
}

/* Layout many buildings; order-independent by construction (kept for tests). */
export function layoutBuildings(buildings, ctx = {}) {
	const out = new Map();
	for (const b of buildings) out.set(b.id, layoutBuilding(b, ctx));
	return out;
}
