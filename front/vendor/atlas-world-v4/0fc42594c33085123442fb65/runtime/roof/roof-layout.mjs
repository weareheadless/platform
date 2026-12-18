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
	const samples = peripheralSamples(poly, 0.3);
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
		const x0 = sc.cx - sc.hw - cfg.stepCapMarginM, x1 = sc.cx + sc.hw + cfg.stepCapMarginM;
		const z0 = sc.cz - sc.hd - cfg.stepCapMarginM, z1 = sc.cz + sc.hd + cfg.stepCapMarginM;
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
	if (sMin > sMax + 1e-6 || tMin > tMax + 1e-6) {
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

function placeService(roof, placed, corner, R, opts = {}) {
	const cfg = roof.cfg, P = cfg.prob;
	const us = roof.usable;
	const minSide = Math.min(us.w, us.d);
	const key = opts.key || "service";
	const wantTinaco = opts.forceTinaco != null ? opts.forceTinaco : R(key + "|tinaco") < P.serviceTinaco;
	const wantAc = opts.forceAc != null ? opts.forceAc : R(key + "|ac") < P.serviceAc;
	if (wantTinaco) {
		const elevated = minSide >= 2.3 && R(key + "|tinaco-elev") < P.serviceTinacoElevated;
		const pname = elevated ? "tinaco:elevated" : (R(key + "|tinaco-tone") < 0.36 ? "tinaco:dark" : "tinaco:beige");
		tryPlace(roof, placed, pname, { key: key + "|tinaco", corner, spread: 1.5, pad: 0.05, yawJitter: 0.6 }, R);
	}
	if (wantAc) {
		const tall = roof.h >= 7 && roof.area >= 95;
		const nBase = roof.area >= 45 ? (R(key + "|ac-n") < (tall ? 0.45 : 0.25) ? 2 : 1) : 1;
		const n = roof.area >= 160 && tall && R(key + "|ac-n3") < 0.2 ? 3 : nBase;
		// one anchor for the row, units laid side by side along frame X; place individually so partial rows fit
		const usS = us.s0, usE = us.s1, usT0 = us.t0, usT1 = us.t1;
		// reserve a row anchor near the service corner
		let placedFirst = null;
		for (let i = 0; i < n; i++) {
			if (!placedFirst) {
				const it = tryPlace(roof, placed, "ac:unit", { key: key + "|ac|" + i, corner, spread: 1.3, pad: 0.05, yawJitter: 0.04 }, R);
				if (it) placedFirst = it;
			} else {
				const offs = [];
				for (const sign of [1, -1]) for (const k of [1, 2, 3]) offs.push({ dx: sign * k * 1.12, dz: 0, phi: placedFirst.lphi, score: Math.abs(k - i) });
				const it = tryPlace(roof, placed, "ac:unit", { key: key + "|ac|" + i, candidates: aroundParent(placedFirst, offs), yawJitter: 0.04, fallback: false }, R);
				if (!it) break;
			}
		}
	}
}

/* Main entry: layout one building. Returns [] or an array of placed items (world coordinates). */
export function layoutBuilding(b, ctx = {}) {
	const cfg = ctx.config || KIT_CONFIG;
	const P = cfg.prob;
	const roof = prepareRoof(b, ctx);
	if (!roof) return [];
	const us = roof.usable;
	const area = roof.area;
	const minSide = Math.min(us.w, us.d), longSide = Math.max(us.w, us.d);
	if (area < 20 || area > cfg.maxFlatPlaceableAreaM2 || minSide < 2.0) return [];
	const bboxRatio = area / Math.max(1e-6, roof.localBBox.w * roof.localBBox.d);
	const h = roof.h;
	const R = makeRng(b.id);
	const placed = [];

	const canUtil = area >= 20 && minSide >= 2.2;
	const canGarden = area >= 32 && minSide >= 2.9 && longSide >= 3.4;
	const canMalla = area >= 44 && longSide >= 5.6 && minSide >= 3.8;
	const canPalapa = area >= 56 && longSide >= 6.0 && minSide >= 4.2;
	const canPool = area >= 82 && minSide >= 6.4 && longSide >= 7.6 && bboxRatio >= 0.70 && h >= 3.1;
	const big = area >= 260, club = area >= 220;

	const mainCorner = Math.floor(R("anchor-corner") * 4) & 3;
	const serviceCorner = (mainCorner + 1 + (R("service-offset") < 0.5 ? 1 : 2)) & 3;

	// ---- style selection (single primary composition, restrained)
	let style = "service";
	let pPool = 0;
	if (canPool) pPool = P.poolBase + (area >= 260 ? P.poolArea260 : 0) + (area >= 520 ? P.poolArea520 : 0) + (h >= 9 ? P.poolTall : 0);
	if (R("style-pool") < pPool) {
		style = "pool";
	} else {
		const pPalapa = canPalapa ? P.palapa + (area >= 180 ? P.palapaArea180 : 0) + (area >= 700 ? P.palapaMacro : 0) : 0;
		const pMalla = canMalla ? P.malla + (area >= 160 ? P.mallaArea160 : 0) : 0;
		const pGarden = canGarden ? P.garden + (area >= 180 ? P.gardenArea180 : 0) : 0;
		const r1 = R("style-main");
		if (r1 < pPalapa) style = "palapa";
		else if (r1 < pPalapa + pMalla) style = "malla";
		else if (r1 < pPalapa + pMalla + pGarden) style = "garden";
		else style = "service";
	}
	if (!canUtil) return [];

	const addPot = (corner, idx, key) => tryPlace(roof, placed, "garden:pot", { key: key + "|" + idx, corner, spread: 1.1, pad: 0.05, yawJitter: 0.5 }, R);

	if (style === "pool") {
		// prototype: lap / round / plunge
		let pname = "pool:plunge";
		const rp = R("pool-proto");
		if (longSide >= 7.4 && (area >= 300 && longSide >= 9.2 ? rp < 0.5 : rp < 0.34)) pname = "pool:lap";
		else if (minSide >= 4.3 && rp >= 0.72) pname = "pool:round";
		const poolCorner = Math.floor(R("pool-corner") * 4) & 3;
		const pool = tryPlace(roof, placed, pname, club
			? { key: "pool", center: [((poolCorner & 1) ? 0.28 : -0.28), ((poolCorner & 2) ? 0.22 : -0.22)], spreadS: big ? 2.2 : 1.4, spreadT: big ? 1.8 : 1.4, pad: 0.1, yawJitter: 0.025, scaleRange: [1.10, 1.34] }
			: { key: "pool", corner: poolCorner, spread: 1.0, pad: 0.1, yawJitter: 0.025, scaleRange: [0.94, 1.04], allowRotate: true }, R)
			|| tryPlace(roof, placed, "pool:plunge", { key: "pool-fb", corner: poolCorner, spread: 1.6, pad: 0.1, yawJitter: 0.02, scaleRange: [0.95, 1.08], allowRotate: true }, R);
		if (pool) {
			const pMeta = cfg.prototypes[pool.proto];
			const pHx = (pMeta.shape === "circle" ? pMeta.r : pMeta.hx) * pool.scale;
			const pHz = (pMeta.shape === "circle" ? pMeta.r : pMeta.hz) * pool.scale;
			// two loungers on the long sides (perpendicular to pool long axis)
			const lMeta = cfg.prototypes.lounger;
			const lHalfW = lMeta.hz, lHalfL = lMeta.hx;
			const lCands = [];
			for (const side of [1, -1]) {
				const ds = side * (pHx + 0.34 + lHalfW + 0.12);
				for (const dt of [-1.25, 0.0, 1.25, -0.65, 0.65]) lCands.push({ dx: ds, dz: dt, phi: pool.lphi + Math.PI / 2, score: Math.abs(dt) });
			}
			// also at the ends for round pools
			if (pMeta.shape === "circle") for (const side of [1, -1]) lCands.push({ dx: 0, dz: side * (pHz + 0.34 + lHalfL + 0.2), phi: pool.lphi, score: 2 });
			lCands.sort((a, b) => a.score - b.score);
			let loungers = 0;
			const maxL = area >= 110 || club ? 2 : 1;
			for (let i = 0; i < maxL; i++) {
				const list = aroundParent(pool, lCands);
				const it = tryPlace(roof, placed, "lounger", { key: "lounger|" + i, candidates: list, yawJitter: 0.02, fallback: false, scaleRange: [0.95, 1.05] }, R);
				if (it) loungers++;
			}
			// garden accent beside the pool
			if (canGarden && R("pool-garden") < (club ? 0.7 : 0.35)) {
				const bed = tryPlace(roof, placed, R("pool-garden-flower") < 0.4 ? "garden:bed:flower" : "garden:bed",
					{ key: "pool-bed", corner: (poolCorner + 2) & 3, spread: 1.6, pad: 0.05, yawJitter: 0.08, allowRotate: true }, R);
				if (!bed) addPot((poolCorner + 2) & 3, 0, "pool-pot");
			}
			if (club) {
				// palapa(s) at the far side from the pool -> cluster (pool + shade + loungers)
				if (canPalapa) {
					const nPal = area >= 480 ? 2 : 1;
					const pal = tryPlace(roof, placed, "palapa", { key: "club-palapa", corner: (poolCorner + 2) & 3, spread: 1.9, pad: 0.05, yawJitter: 0.6 }, R);
					if (pal) {
						if (nPal > 1 || R("club-hammock") < 0.55) {
							const rc = cfg.prototypes.palapa.r * pal.scale + 0.55;
							const hCands = aroundParent(pal, [
								{ dx: rc + 1.55, dz: 0, phi: 0, score: 0 }, { dx: -(rc + 1.55), dz: 0, phi: 0, score: 0.1 },
								{ dx: 0, dz: rc + 1.0, phi: Math.PI / 2, score: 0.2 }, { dx: 0, dz: -(rc + 1.0), phi: Math.PI / 2, score: 0.2 },
								{ dx: rc + 1.1, dz: rc * 0.9, phi: 0.6, score: 0.5 }, { dx: -(rc + 1.1), dz: rc * 0.9, phi: -0.6, score: 0.5 },
								{ dx: rc + 1.1, dz: -rc * 0.9, phi: -0.6, score: 0.5 }, { dx: -(rc + 1.1), dz: -rc * 0.9, phi: 0.6, score: 0.5 },
							]);
							const hn = R("club-hammock-tone") < 0.5 ? "hammock:cream" : "hammock:ochre";
							tryPlace(roof, placed, hn, { key: "club-hammock", candidates: hCands, yawJitter: 0.03, fallback: false }, R);
						}
						if (nPal > 1) {
							const rr = cfg.prototypes.palapa.r * pal.scale;
							const p2 = aroundParent(pal, [
								{ dx: 2 * rr + 0.9, dz: 0, phi: 0, score: 0 }, { dx: -(2 * rr + 0.9), dz: 0, phi: 0, score: 0.05 },
								{ dx: 0, dz: 2 * rr + 0.9, phi: 0, score: 0.1 }, { dx: 0, dz: -(2 * rr + 0.9), phi: 0, score: 0.1 },
							]);
							tryPlace(roof, placed, "palapa", { key: "club-palapa2", candidates: p2, yawJitter: 0.6, fallback: false }, R);
						}
					}
				}
				if (canMalla && area >= 300 && R("club-malla") < 0.7) {
					const mn = R("club-malla-proto") < 0.3 ? "malla3:ivory" : (R("club-malla-tone") < 0.55 ? "malla4:ivory" : "malla4:sand");
					tryPlace(roof, placed, mn, { key: "club-malla", corner: (poolCorner + 1 + (R("club-malla-side") < 0.5 ? 1 : 2)) & 3, spread: 1.8, pad: 0.05, yawJitter: 0.06, allowRotate: true }, R);
				}
				if (canGarden && area >= 320 && R("club-pots") < 0.55) {
					addPot((poolCorner + 1) & 3, 0, "club-pot");
					addPot((poolCorner + 3) & 3, 1, "club-pot");
				}
			} else if (R("pool-pot") < 0.3) {
				addPot((poolCorner + 1) & 3, 0, "pool-pot2");
			}
			placeService(roof, placed, serviceCorner, R, { key: "service" });
		}
	} else if (style === "palapa") {
		const pal = tryPlace(roof, placed, "palapa", { key: "palapa-main", corner: mainCorner, spread: 1.5, pad: 0.05, yawJitter: 0.6 }, R);
		if (pal) {
			const rr = cfg.prototypes.palapa.r * pal.scale;
			const nPal = area >= 190 ? (R("palapa-n") < (area >= 650 ? 0.55 : 0.38) ? 2 : 1) : 1;
			if (nPal > 1) {
				const c2 = aroundParent(pal, [
					{ dx: 2 * rr + 0.95, dz: 0.2, phi: 0, score: 0 }, { dx: -(2 * rr + 0.95), dz: 0.2, phi: 0, score: 0.05 },
					{ dx: 0.2, dz: 2 * rr + 0.95, phi: 0, score: 0.1 }, { dx: 0.2, dz: -(2 * rr + 0.95), phi: 0, score: 0.1 },
					{ dx: 2 * rr + 0.8, dz: 2 * rr + 0.8, phi: 0, score: 0.2 }, { dx: -(2 * rr + 0.8), dz: 2 * rr + 0.8, phi: 0, score: 0.2 },
				]);
				const p2 = tryPlace(roof, placed, "palapa", { key: "palapa-2", candidates: c2, yawJitter: 0.6, fallback: false }, R);
				// if relative placement fails, try another corner
				if (!p2) tryPlace(roof, placed, "palapa", { key: "palapa-2c", corner: (mainCorner + 1) & 3, spread: 1.5, pad: 0.05, yawJitter: 0.6 }, R);
			}
			if (canGarden && R("palapa-hammock") < P.hammockWithPalapa && longSide >= 4.8) {
				const rc = rr + 0.55;
				const hCands = aroundParent(pal, [
					{ dx: rc + 1.55, dz: 0, phi: 0, score: 0 }, { dx: -(rc + 1.55), dz: 0, phi: 0, score: 0.05 },
					{ dx: 0, dz: rc + 1.0, phi: Math.PI / 2, score: 0.1 }, { dx: 0, dz: -(rc + 1.0), phi: Math.PI / 2, score: 0.1 },
					{ dx: rc + 1.05, dz: rc * 0.95, phi: 0.55, score: 0.25 }, { dx: -(rc + 1.05), dz: rc * 0.95, phi: -0.55, score: 0.25 },
					{ dx: rc + 1.05, dz: -rc * 0.95, phi: -0.55, score: 0.25 }, { dx: -(rc + 1.05), dz: -rc * 0.95, phi: 0.55, score: 0.25 },
				]);
				const hn = R("palapa-hammock-tone") < 0.55 ? "hammock:cream" : "hammock:ochre";
				tryPlace(roof, placed, hn, { key: "palapa-hammock", candidates: hCands, yawJitter: 0.04, fallback: false }, R);
			}
			if (canGarden && R("palapa-pot") < 0.38) {
				const c = aroundParent(pal, [
					{ dx: rr + 1.0, dz: -(rr + 0.25), phi: 0, score: 0 }, { dx: -(rr + 1.0), dz: rr + 0.25, phi: 0, score: 0.05 },
					{ dx: rr + 0.75, dz: rr + 0.75, phi: 0, score: 0.1 }, { dx: -(rr + 0.75), dz: -(rr + 0.75), phi: 0, score: 0.1 },
				]);
				tryPlace(roof, placed, R("palapa-pot-tone") < 0.4 ? "garden:pot" : "garden:pot", { key: "palapa-pot", candidates: c, yawJitter: 0.5, fallback: false }, R);
			}
			placeService(roof, placed, serviceCorner, R, { key: "service" });
		}
	} else if (style === "malla") {
		const tri = R("malla-tri") < P.mallaTriangle && area >= 40;
		const tone = R("malla-tone");
		const pid = tri ? (tone < 0.55 ? "malla3:ivory" : "malla3:sand") : (tone < 0.5 ? "malla4:ivory" : tone < 0.82 ? "malla4:sand" : "malla4:clay");
		const sail = tryPlace(roof, placed, pid, { key: "malla-main", corner: mainCorner, spread: 1.5, pad: 0.05, yawJitter: 0.07, allowRotate: true }, R);
		if (sail) {
			if (area >= 160 && R("malla-2") < P.secondMalla) {
				const tone2 = R("malla-tone2");
				const pid2 = R("malla-2tri") < 0.5 ? (tone2 < 0.5 ? "malla3:ivory" : "malla3:sand") : (tone2 < 0.5 ? "malla4:ivory" : tone2 < 0.82 ? "malla4:sand" : "malla4:clay");
				const c2 = (mainCorner + 1 + (R("malla-2side") < 0.5 ? 1 : 2)) & 3;
				const s2 = tryPlace(roof, placed, pid2, { key: "malla-2", corner: c2, spread: 1.6, pad: 0.05, yawJitter: 0.08, allowRotate: true }, R);
				if (s2) {
					// optional relaxed hammock between shade sails? keep hammock for palapa style only
				}
			}
			if (canGarden && R("malla-garden") < 0.42) {
				const cg = (mainCorner + 2) & 3;
				const bed = tryPlace(roof, placed, R("malla-garden-flower") < 0.38 ? "garden:bed:flower" : "garden:bed",
					{ key: "malla-bed", corner: cg, spread: 1.4, pad: 0.05, yawJitter: 0.08, allowRotate: true }, R);
				if (!bed) addPot(cg, 0, "malla-pot");
				else if (R("malla-pot2") < 0.5) addPot((cg + 1) & 3, 1, "malla-pot");
			}
			placeService(roof, placed, serviceCorner, R, { key: "service" });
		}
	} else if (style === "garden") {
		const bed = tryPlace(roof, placed, R("garden-flower") < 0.34 ? "garden:bed:flower" : "garden:bed",
			{ key: "garden-main", corner: mainCorner, spread: 1.5, pad: 0.05, yawJitter: 0.08, allowRotate: true }, R);
		if (bed) {
			// second bed on larger roofs, else pots near ends
			let bed2 = null;
			if (area >= 58 && R("garden-bed2") < 0.42) {
				const c2 = (mainCorner + 1) & 3;
				bed2 = tryPlace(roof, placed, R("garden-flower2") < 0.4 ? "garden:bed:flower" : "garden:bed",
					{ key: "garden-bed2", corner: c2, spread: 1.5, pad: 0.05, yawJitter: 0.08, allowRotate: true }, R);
			}
			if (canGarden && R("garden-pots") < 0.55) {
				const rr = cfg.prototypes["garden:bed"].hx * bed.scale + 0.5;
				const pots = aroundParent(bed, [
					{ dx: rr, dz: 0.15, phi: 0, score: 0 }, { dx: -rr, dz: -0.15, phi: 0, score: 0.05 },
					{ dx: rr * 0.6, dz: 0.95, phi: 0, score: 0.1 }, { dx: -rr * 0.6, dz: -0.95, phi: 0, score: 0.1 },
				]);
				for (let i = 0; i < 2; i++) {
					const it = tryPlace(roof, placed, "garden:pot", { key: "garden-pot|" + i, candidates: pots, yawJitter: 0.5, fallback: false }, R);
					if (!it) break;
				}
			}
			placeService(roof, placed, serviceCorner, R, { key: "service" });
		}
	} else {
		// service-only composition: tinaco and/or AC row
		placeService(roof, placed, mainCorner, R, { key: "service" });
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
