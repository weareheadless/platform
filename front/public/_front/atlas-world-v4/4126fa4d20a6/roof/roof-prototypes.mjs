/*
 * Costa Atlas V4 — Riviera Maya rooftop diversity kit · Three.js prototype builder
 *
 * Builds the shared low-poly prototype geometries once. Every prototype is a
 * triangle-soup BufferGeometry centred on its footprint origin with its base at
 * y = 0 and +X as the long axis. Attributes: position (Float32), normal (Int8
 * normalized) and color (Uint8 normalized, linear RGB), so the per-sector batch
 * can be merged by copying typed arrays and the whole kit renders with one
 * vertex-coloured double-sided standard material (+ one water material).
 *
 * DoubleSide + outward normals: sails and thatch undersides stay visible from
 * oblique aerial angles and cast/receive shadows consistently.
 */
import { PALETTE, KIT_CONFIG, PROTOTYPE_NAMES } from "./roof-catalog.mjs";

export function srgbToLinear(v) { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
export function hexLin(hex) {
	const n = parseInt(hex.slice(1), 16);
	return [srgbToLinear((n >> 16) & 255), srgbToLinear((n >> 8) & 255), srgbToLinear(n & 255)];
}
const shade = (c, k) => [Math.min(1, c[0] * k), Math.min(1, c[1] * k), Math.min(1, c[2] * k)];
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const TAU = Math.PI * 2;

class GeoBuilder {
	constructor() { this.p = []; this.n = []; this.c = []; this.idx = []; this.map = new Map(); this.tris = 0; }
	_vert(p, n, col) {
		const key = Math.round(p[0] * 2000) + "," + Math.round(p[1] * 2000) + "," + Math.round(p[2] * 2000) + "," +
			Math.round(n[0] * 127) + "," + Math.round(n[1] * 127) + "," + Math.round(n[2] * 127) + "," +
			Math.round(col[0] * 255) + "," + Math.round(col[1] * 255) + "," + Math.round(col[2] * 255);
		let i = this.map.get(key);
		if (i === undefined) {
			i = this.p.length / 3;
			this.map.set(key, i);
			this.p.push(p[0], p[1], p[2]); this.n.push(n[0], n[1], n[2]); this.c.push(col[0], col[1], col[2]);
		}
		return i;
	}
	_tri(a, b, c, col, hint) {
		let n = cross(sub(b, a), sub(c, a));
		const l = Math.hypot(n[0], n[1], n[2]);
		if (l < 1e-10) return;
		n = [n[0] / l, n[1] / l, n[2] / l];
		if (hint && dot(n, hint) < 0) { const t = b; b = c; c = t; n = [-n[0], -n[1], -n[2]]; }
		// quantise the normal before dedup so shared vertices keep the exact stored byte normal
		const nq = [Math.round(n[0] * 127) / 127, Math.round(n[1] * 127) / 127, Math.round(n[2] * 127) / 127];
		const ia = this._vert(a, nq, col), ib = this._vert(b, nq, col), ic = this._vert(c, nq, col);
		if (ia === ib || ib === ic || ia === ic) return;
		this.idx.push(ia, ib, ic);
		this.tris++;
	}
	quad(a, b, c, d, col, hint) {
		// per-triangle normals keep non-planar sails/canopies faceted; coplanar quads share vertices through dedup
		this._tri(a, b, c, col, hint);
		this._tri(a, c, d, col, hint);
	}
	tri(a, b, c, col, hint) { this._tri(a, b, c, col, hint); }
	/** Axis-aligned box: centre (cx,cz), base y0, half extents hx, hz, height hy. 10 tris (no bottom). */
	box(cx, y0, cz, hx, hz, hy, colSide, colTop = colSide) {
		const x0 = cx - hx, x1 = cx + hx, z0 = cz - hz, z1 = cz + hz, y1 = y0 + hy;
		const a = [x0, y0, z0], b = [x1, y0, z0], c = [x1, y0, z1], d = [x0, y0, z1];
		const e = [x0, y1, z0], f = [x1, y1, z0], g = [x1, y1, z1], h = [x0, y1, z1];
		this.quad(a, b, f, e, colSide, [0, 0, -1]);
		this.quad(b, c, g, f, colSide, [1, 0, 0]);
		this.quad(c, d, h, g, colSide, [0, 0, 1]);
		this.quad(d, a, e, h, colSide, [-1, 0, 0]);
		this.quad(e, f, g, h, colTop, [0, 1, 0]);
	}
	/** Vertical prism/cone segment ring: radius r0 at y0 -> r1 at y1 (r1=0 closes to apex). */
	cone(cx, y0, cz, r0, y1, r1, seg, colSide, colTop, phase = 0, topCap = true, shadeEdge = 0.94) {
		for (let i = 0; i < seg; i++) {
			const a0 = phase + (i / seg) * TAU, a1 = phase + ((i + 1) / seg) * TAU;
			const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
			const am = (a0 + a1) / 2;
			const hint = [Math.cos(am), (r0 - r1) * 0.5, Math.sin(am)];
			const col = i % 2 ? colSide : shade(colSide, shadeEdge);
			const p0 = [cx + c0 * r0, y0, cz + s0 * r0], p1 = [cx + c1 * r0, y0, cz + s1 * r0];
			if (r1 <= 1e-6) {
				this.tri(p0, p1, [cx, y1, cz], col, hint);
			} else {
				const q0 = [cx + c0 * r1, y1, cz + s0 * r1], q1 = [cx + c1 * r1, y1, cz + s1 * r1];
				this.quad(p0, p1, q1, q0, col, hint);
				if (topCap && colTop) this.tri([cx, y1, cz], q0, q1, colTop, [0, 1, 0]);
			}
		}
	}
	/** Flat n-gon disc facing +Y, used for fan grilles / soil caps. n tris. */
	disc(cx, y, cz, r, seg, col, phase = 0) {
		for (let i = 0; i < seg; i++) {
			const a0 = phase + (i / seg) * TAU, a1 = phase + ((i + 1) / seg) * TAU;
			this.tri([cx, y, cz], [cx + Math.cos(a0) * r, y, cz + Math.sin(a0) * r], [cx + Math.cos(a1) * r, y, cz + Math.sin(a1) * r], col, [0, 1, 0]);
		}
	}
	/** Vertical post / leg: four sides only (no hidden top cap). 8 tris. */
	post(cx, y0, cz, hx, hz, hy, col, colTop = col) {
		const x0 = cx - hx, x1 = cx + hx, z0 = cz - hz, z1 = cz + hz, y1 = y0 + hy;
		const a = [x0, y0, z0], b = [x1, y0, z0], c = [x1, y0, z1], d = [x0, y0, z1];
		const e = [x0, y1, z0], f = [x1, y1, z0], g = [x1, y1, z1], h = [x0, y1, z1];
		this.quad(a, b, f, e, col, [0, 0, -1]);
		this.quad(b, c, g, f, col, [1, 0, 0]);
		this.quad(c, d, h, g, col, [0, 0, 1]);
		this.quad(d, a, e, h, col, [-1, 0, 0]);
	}
	/** Lightweight post drawn as two crossed double-sided planes (4 tris). */
	crossPost(cx, y0, cz, hx, hz, h, col) {
		const y1 = y0 + h, x0 = cx - hx, x1 = cx + hx, z0 = cz - hz, z1 = cz + hz;
		this.quad([x0, y0, cz], [x1, y0, cz], [x1, y1, cz], [x0, y1, cz], col, [0, 1, 0]);
		this.quad([cx, y0, z0], [cx, y0, z1], [cx, y1, z1], [cx, y1, z0], col, [0, 1, 0]);
	}
	/** Low-poly foliage / rock blob: octahedron ellipsoid with optional twist. 8 tris. */
	blob(cx, cy, cz, rx, ry, rz, col, twist = 0) {
		const ct = Math.cos(twist), st = Math.sin(twist);
		const eq = (lx, lz) => [cx + lx * ct + lz * st, cy, cz - lx * st + lz * ct];
		const top = [cx, cy + ry, cz], bot = [cx, cy - ry, cz];
		const e0 = eq(rx, 0), e1 = eq(0, rz), e2 = eq(-rx, 0), e3 = eq(0, -rz);
		const up = [0, 1, 0], dn = [0, -1, 0];
		const colTop = shade(col, 1.07), colBot = shade(col, 0.86);
		for (const [a, b, c, hint, cc] of [
			[e0, e1, top, up, colTop], [e1, e2, top, up, colTop], [e2, e3, top, up, colTop], [e3, e0, top, up, colTop],
			[e1, e0, bot, dn, colBot], [e2, e1, bot, dn, colBot], [e3, e2, bot, dn, colBot], [e0, e3, bot, dn, colBot],
		]) this.tri(a, b, c, cc, hint);
	}
	build() {
		const position = new Float32Array(this.p), normal = new Int8Array(this.n.length), color = new Uint8Array(this.c.length);
		for (let i = 0; i < this.n.length; i++) normal[i] = Math.max(-127, Math.min(127, Math.round(this.n[i] * 127)));
		for (let i = 0; i < this.c.length; i++) color[i] = Math.max(0, Math.min(255, Math.round(this.c[i] * 255)));
		const vertices = this.p.length / 3;
		const index = vertices > 65535 ? new Uint32Array(this.idx) : new Uint16Array(this.idx);
		return { position, normal, color, index, triangles: this.tris, vertices };
	}
}

/* ------------------------------------------------------------------ prototype builders */
const C = Object.fromEntries(Object.entries(PALETTE).map(([k, v]) => [k, hexLin(v)]));

function buildPalapa() {
	const g = new GeoBuilder();
	// four timber posts (two crossed planes each keeps the silhouette light)
	for (const [px, pz] of [[-0.62, -0.62], [0.62, -0.62], [0.62, 0.62], [-0.62, 0.62]]) g.crossPost(px, 0, pz, 0.07, 0.07, 2.32, C.timber);
	// two-tier thatched cone (eave r 1.58 at 2.30 -> shoulder r 1.0 at 2.68 -> apex 3.15)
	const seg = 8, phase = Math.PI / 8;
	const eaveR = 1.58, eaveY = 2.3, midR = 1.0, midY = 2.68, apexY = 3.15;
	for (let i = 0; i < seg; i++) {
		const a0 = phase + (i / seg) * TAU, a1 = phase + ((i + 1) / seg) * TAU;
		const am = (a0 + a1) / 2;
		const hintLow = [Math.cos(am) * 0.55, 0.83, Math.sin(am) * 0.55];
		const hintUp = [Math.cos(am) * 0.35, 0.93, Math.sin(am) * 0.35];
		const e0 = [Math.cos(a0) * eaveR, eaveY, Math.sin(a0) * eaveR], e1 = [Math.cos(a1) * eaveR, eaveY, Math.sin(a1) * eaveR];
		const m0 = [Math.cos(a0) * midR, midY, Math.sin(a0) * midR], m1 = [Math.cos(a1) * midR, midY, Math.sin(a1) * midR];
		const lowCol = i % 2 ? C.thatchMid : shade(C.thatchDark, 1.06);
		g.quad(e0, e1, m1, m0, lowCol, hintLow);
		const apex = [0, apexY, 0];
		const upCol = i % 2 ? C.thatchSun : mix(C.thatchSun, C.thatchMid, 0.45);
		g.tri(m0, m1, apex, upCol, hintUp);
	}
	return g.build();
}

function buildPergola() {
	const g = new GeoBuilder();
	// compact timber pergola over a lounger: 4 crossed-plane posts (16) + 3 slats (6) = 22 tris
	const hx = 1.27, hz = 0.72, H = 2.02;
	for (const [px, pz] of [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]]) g.crossPost(px, 0, pz, 0.055, 0.055, H, C.timberDark);
	for (let i = -1; i <= 1; i++) {
		const z = i * 0.58, w = 0.16, y = H + 0.03;
		g.quad([-hx - 0.12, y, z - w], [hx + 0.12, y, z - w], [hx + 0.12, y, z + w], [-hx - 0.12, y, z + w], i === 0 ? C.timber : C.timberLight, [0, 1, 0]);
	}
	return g.build();
}

function buildMalla4(canvasCol) {
	// 4-post shade sail: crossed-plane posts (16 tris) + one saddle-split canvas quad (2 tris) = 18 tris
	const g = new GeoBuilder();
	const px = 2.05, pz = 1.55, cw = 2.0, cd = 1.5;
	const H = [2.66, 2.34, 2.58, 2.28]; // corner heights [++, -+, --, +-]
	const corners = [[px, pz], [-px, pz], [-px, -pz], [px, -pz]];
	for (let i = 0; i < 4; i++) g.crossPost(corners[i][0], 0, corners[i][1], 0.06, 0.06, H[i] + 0.02, i % 2 ? C.timber : C.timberDark);
	const P = (u, v) => [u * cw, 2.48 - 0.12 * v + 0.05 * u, v * cd];
	const a = P(-1, -1), b = P(1, -1), c = P(1, 1), d = P(-1, 1);
	g.tri(a, b, c, canvasCol, [0, 1, 0]);
	g.tri(a, c, d, shade(canvasCol, 0.94), [0, 1, 0]);
	return g.build();
}

function buildMalla3(canvasCol) {
	// 3-post triangular shade sail: crossed-plane posts (12 tris) + 3-panel sagged canvas (3 tris) = 15 tris
	const g = new GeoBuilder();
	const A = [2.05, 1.3], B = [-1.98, 1.15], Cc = [-0.12, -1.88];
	const hA = 2.66, hB = 2.34, hC = 2.52;
	g.crossPost(A[0], 0, A[1], 0.06, 0.06, hA + 0.02, C.timber);
	g.crossPost(B[0], 0, B[1], 0.06, 0.06, hB + 0.02, C.timberDark);
	g.crossPost(Cc[0], 0, Cc[1], 0.06, 0.06, hC + 0.02, C.timber);
	const inset = 0.9;
	const cen = [(A[0] + B[0] + Cc[0]) / 3, (A[1] + B[1] + Cc[1]) / 3];
	const V = [[A[0], hA - 0.06, A[1]], [B[0], hB - 0.06, B[1]], [Cc[0], hC - 0.06, Cc[1]]].map((p) => [cen[0] + (p[0] - cen[0]) * inset, p[1], cen[1] + (p[2] - cen[1]) * inset]);
	const mid = [(V[0][0] + V[1][0] + V[2][0]) / 3, Math.min(V[0][1], V[1][1], V[2][1]) - 0.22, (V[0][2] + V[1][2] + V[2][2]) / 3];
	const cols = [canvasCol, shade(canvasCol, 0.94), shade(canvasCol, 0.97)];
	for (let i = 0; i < 3; i++) g.tri(V[i], V[(i + 1) % 3], mid, cols[i], [0, 1, 0]);
	return g.build();
}

function buildGardenBed(flower) {
	const g = new GeoBuilder();
	const hx = 1.1, hz = 0.52, wallH = 0.46, rimT = 0.09;
	// planter walls (sides) + rim + soil
	g.box(0, 0, 0, hx, hz, wallH, C.planterChukum, C.planterChukum);
	// soil inset (slightly above rim? no: at 0.45 just below rim top 0.46); draw a darker top plate around foliage
	g.quad([-hx + 0.07, wallH + 0.006, -hz + 0.07], [hx - 0.07, wallH + 0.006, -hz + 0.07], [hx - 0.07, wallH + 0.006, hz - 0.07], [-hx + 0.07, wallH + 0.006, hz - 0.07], C.soil, [0, 1, 0]);
	// pale stone coping strip on long edges
	for (const s of [-1, 1]) g.quad([-hx, wallH + 0.012, s * hz], [hx, wallH + 0.012, s * hz], [hx, wallH + 0.012, s * (hz - rimT)], [-hx, wallH + 0.012, s * (hz - rimT)], C.planterStone, [0, 1, 0]);
	// foliage: three shrub blobs with varied greens
	const greens = [C.leafDark, C.leafMid, C.leafLight, C.leafOlive];
	g.blob(-0.64, 0.74, 0.02, 0.46, 0.34, 0.40, C.leafMid, 0.4);
	g.blob(0.02, 0.78, -0.08, 0.44, 0.38, 0.38, C.leafLight, 1.1);
	g.blob(0.64, 0.72, 0.04, 0.42, 0.32, 0.38, C.leafDark, 2.0);
	// small accents: flowers (flower variant) or olive/yellow-green tufts
	const aCol = flower ? C.flowerPink : C.leafOlive;
	const bCol = flower ? C.flowerCoral : C.leafLight;
	g.blob(-0.52, 1.02, 0.10, 0.16, 0.12, 0.15, aCol, 0.2);
	g.blob(0.50, 0.94, -0.10, 0.11, 0.08, 0.10, bCol, 0.8);
	return g.build();
}

function buildGardenPot() {
	const g = new GeoBuilder();
	// tapered clay pot: 8-gon frustum (sides only) + soil disc
	g.cone(0, 0, 0, 0.30, 0.55, 0.42, 8, C.potClay, null, Math.PI / 8, false, 0.9);
	g.disc(0, 0.50, 0, 0.39, 8, C.soil, Math.PI / 8);
	// shrub + accent
	g.blob(0, 0.84, 0, 0.40, 0.36, 0.40, C.leafMid, 0.6);
	g.blob(0.10, 1.12, -0.06, 0.15, 0.13, 0.15, C.leafLight, 1.3);
	return g.build();
}

function buildHammock(tone, stripe) {
	const g = new GeoBuilder();
	for (const x of [-1.55, 1.55]) g.post(x, 0, 0, 0.065, 0.065, 2.05, C.timber);
	const segs = 6;
	const pt = (t, side) => {
		const x = -1.38 + 2.76 * t;
		const y = 1.18 + 0.70 * (2 * t - 1) * (2 * t - 1);
		const halfW = 0.24 + 0.18 * Math.sin(Math.PI * t);
		return [x, y, side * halfW];
	};
	for (let i = 0; i < segs; i++) {
		const t0 = i / segs, t1 = (i + 1) / segs;
		const col = i % 2 ? stripe : tone;
		g.quad(pt(t0, -1), pt(t1, -1), pt(t1, 1), pt(t0, 1), col, [0, 1, 0]);
	}
	return g.build();
}

function buildTinaco(tone, elevated) {
	const g = new GeoBuilder();
	if (!elevated) {
		g.box(0, 0, 0, 0.74, 0.74, 0.16, C.acBase, C.planterStone);
		g.cone(0, 0.16, 0, 0.62, 1.88, 0.62, 8, tone, null, Math.PI / 8, false, 0.95);
		// conical rotomolded lid closes to a small apex ring + top disc
		g.cone(0, 1.88, 0, 0.68, 2.14, 0.20, 8, C.tinacoLid, null, Math.PI / 8, false, 0.95);
		g.disc(0, 2.145, 0, 0.20, 8, shade(C.tinacoLid, 1.04), Math.PI / 8);
	} else {
		// two trestle walls + platform + smaller tank
		for (const x of [-0.48, 0.48]) g.box(x, 0, 0, 0.06, 0.56, 0.76, C.timberDark, C.timber);
		g.box(0, 0.76, 0, 0.74, 0.66, 0.12, C.acBase, C.planterStone);
		g.cone(0, 0.88, 0, 0.55, 1.78, 0.55, 8, tone, null, Math.PI / 8, false, 0.95);
		g.cone(0, 1.78, 0, 0.60, 2.02, 0.18, 8, C.tinacoLid, null, Math.PI / 8, false, 0.95);
		g.disc(0, 2.025, 0, 0.18, 8, shade(C.tinacoLid, 1.04), Math.PI / 8);
	}
	return g.build();
}

function buildAc() {
	const g = new GeoBuilder();
	g.box(0, 0, 0, 0.52, 0.28, 0.10, C.acBase, C.acBase);
	g.box(0, 0.10, 0, 0.46, 0.24, 0.62, C.acBody, C.acTop);
	// top fan disc (8-gon, 8 tris) + small dark hub disc (6 tris -> use 4-gon)
	g.disc(0, 0.728, 0, 0.27, 8, C.acGrille, Math.PI / 8);
	g.disc(0, 0.733, 0, 0.10, 4, shade(C.acGrille, 1.35), Math.PI / 4);
	return g.build();
}

function buildLounger() {
	const g = new GeoBuilder();
	g.box(0, 0, 0, 0.98, 0.37, 0.16, C.loungeFrame, C.loungeFrame);
	g.box(-0.20, 0.16, 0, 0.72, 0.33, 0.13, C.loungeCushion, C.loungeCushion);
	// inclined back rest: slab from x=0.50..0.94 rising 0.29 -> 0.64
	const x0 = 0.50, x1 = 0.94, z = 0.33, y0 = 0.29, y1 = 0.64, th = 0.11;
	const a = [x0, y0, -z], b = [x1, y1, -z], c = [x1, y1, z], d = [x0, y0, z];
	const dx = x1 - x0, dy = y1 - y0, dl = Math.hypot(dx, dy);
	const nx = -dy / dl * th, ny = dx / dl * th;
	const e = [a[0] + nx, a[1] + ny, -z], f = [b[0] + nx, b[1] + ny, -z], h = [b[0] + nx, b[1] + ny, z], i = [a[0] + nx, a[1] + ny, z];
	g.quad(a, b, c, d, shade(C.loungeCushion, 0.9), [-dy, dx, 0]);
	g.quad(e, f, h, i, C.loungeCushion, [-dy, dx, 0]);
	g.quad(a, b, f, e, shade(C.loungeFrame, 0.9), [-dx, -dy, 0]);
	g.quad(d, c, h, i, shade(C.loungeFrame, 0.9), [-dx, -dy, 0]);
	g.quad(a, d, i, e, C.loungeFrame, [-1, 0, 0]);
	g.quad(b, c, h, f, C.loungeFrame, [1, 0, 0]);
	return g.build();
}

function rectPoolSolid(g, ox, oz) {
	const hx = ox, hz = oz, rim = 0.32, H = 0.36, waterY = 0.29, floorY = 0.06;
	const ix = hx - rim, iz = hz - rim;
	const O = [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]];
	const I = [[-ix, -iz], [ix, -iz], [ix, iz], [-ix, iz]];
	const hints = [[0, 0, -1], [1, 0, 0], [0, 0, 1], [-1, 0, 0]];
	for (let i = 0; i < 4; i++) {
		const j = (i + 1) % 4;
		const o0 = O[i], o1 = O[j], i0 = I[i], i1 = I[j];
		// outer wall
		g.quad([o0[0], 0, o0[1]], [o1[0], 0, o1[1]], [o1[0], H, o1[1]], [o0[0], H, o0[1]], C.poolOuter, hints[i]);
		// coping top
		g.quad([o0[0], H, o0[1]], [o1[0], H, o1[1]], [i1[0], H, i1[1]], [i0[0], H, i0[1]], C.poolCoping, [0, 1, 0]);
		// inner wall from coping to floor (shaded toward bottom)
		g.quad([i0[0], floorY, i0[1]], [i1[0], floorY, i1[1]], [i1[0], H, i1[1]], [i0[0], H, i0[1]], C.poolInner, [-hints[i][0], 0.15, -hints[i][2]]);
	}
	// corner touch-up: inner walls normals face the water
	return { ix, iz, waterY };
}

function buildRectPool(hx, hz) {
	const solid = new GeoBuilder(), water = new GeoBuilder();
	const { ix, iz, waterY } = rectPoolSolid(solid, hx, hz);
	// water surface 2x2 grid with depth gradient: deep at +z end, shallow at -z end
	const xs = [-ix + 0.01, 0, ix - 0.01], zs = [-iz + 0.01, 0, iz - 0.01];
	const colAt = (u, v) => {
		// u,v in [-1,1]; shallow near v=-1 (entry), deep near v=+1
		const t = (v + 1) / 2;
		const mid = mix(C.waterShallow, C.waterMid, Math.min(1, t * 1.8));
		const deep = mix(C.waterMid, C.waterDeep, Math.max(0, (t - 0.35) / 0.65));
		const c = mix(mid, deep, Math.min(1, Math.max(0, (t - 0.3) * 1.4)));
		return mix(C.waterEdge, c, 0.35 + 0.65 * (1 - Math.abs(u) * 0.5));
	};
	const P = (i, j) => [xs[i], waterY, zs[j]];
	for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) {
		const u = (xs[i] + xs[i + 1]) / 2 / ix, v = (zs[j] + zs[j + 1]) / 2 / iz;
		water.quad(P(i, j), P(i + 1, j), P(i + 1, j + 1), P(i, j + 1), colAt(u, v), [0, 1, 0]);
	}
	return { solid: solid.build(), water: water.build() };
}

function buildRoundPool() {
	const solid = new GeoBuilder(), water = new GeoBuilder();
	const seg = 6, phase = Math.PI / 6, ro = 1.9, ri = 1.46, H = 0.36, floorY = 0.06, waterY = 0.29;
	for (let i = 0; i < seg; i++) {
		const a0 = phase + (i / seg) * TAU, a1 = phase + ((i + 1) / seg) * TAU, am = (a0 + a1) / 2;
		const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
		const hint = [Math.cos(am), 0, Math.sin(am)];
		const o0 = [c0 * ro, 0, s0 * ro], o1 = [c1 * ro, 0, s1 * ro], i0 = [c0 * ri, 0, s0 * ri], i1 = [c1 * ri, 0, s1 * ri];
		solid.quad(o0, o1, [o1[0], H, o1[2]], [o0[0], H, o0[2]], C.poolOuter, hint);
		solid.quad([o0[0], H, o0[2]], [o1[0], H, o1[2]], [i1[0], H, i1[2]], [i0[0], H, i0[2]], C.poolCoping, [0, 1, 0]);
		solid.quad([i0[0], floorY, i0[2]], [i1[0], floorY, i1[2]], [i1[0], H, i1[2]], [i0[0], H, i0[2]], C.poolInner, [-hint[0], 0.15, -hint[2]]);
		// water fan: centre shallow-light, rim deep-turquoise
		water.tri([0, waterY, 0], [c0 * (ri - 0.01), waterY, s0 * (ri - 0.01)], [c1 * (ri - 0.01), waterY, s1 * (ri - 0.01)], mix(C.waterMid, C.waterShallow, 0.45 + 0.25 * Math.cos(am - 0.6)), [0, 1, 0]);
	}
	// inner ring darkening strip just inside the wall
	return { solid: solid.build(), water: water.build() };
}

function buildServiceBox() {
	const g = new GeoBuilder();
	// chukum/limestone stair bulkhead with a dark timber access door on the +z face (12 tris)
	const hx = 1.15, hz = 0.88, H = 1.85;
	g.box(0, 0, 0, hx, hz, H, C.accessWall, C.accessTop);
	const z = hz + 0.008, x0 = -0.60, x1 = 0.10, y0 = 0.04, y1 = 1.34;
	g.quad([x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z], C.accessDoor, [0, 0, 1]);
	return g.build();
}

function buildTinacoRoof(tone) {
	const g = new GeoBuilder();
	// lightweight 5-sided cylindrical tank with lid disc, 15 tris
	g.cone(0, 0, 0, 0.66, 1.92, 0.50, 5, tone, null, Math.PI / 5, false, 0.94);
	g.disc(0, 1.94, 0, 0.50, 5, C.tinacoLid, Math.PI / 5);
	return g.build();
}

function buildAcRoof() {
	const g = new GeoBuilder();
	// single outdoor condenser box + dark top fan quad, 12 tris
	g.box(0, 0, 0, 0.48, 0.30, 0.68, C.acBody, C.acTop);
	const y = 0.684;
	g.quad([-0.34, y, -0.22], [0.34, y, -0.22], [0.34, y, 0.22], [-0.34, y, 0.22], C.acGrille, [0, 1, 0]);
	return g.build();
}

function buildLoungerDeck() {
	const g = new GeoBuilder();
	// 8-tri chamfered sunbed: low cushion base with a raised inclined back wedge
	const x0 = -0.96, x1 = 0.96, z = 0.35, ySeat = 0.26, yBack = 0.66, xSplit = 0.28;
	const a = [x0, 0, -z], b = [x1, 0, -z], c = [x1, 0, z], d = [x0, 0, z];
	const e = [x0, ySeat, -z], f = [xSplit, ySeat, -z], gp = [xSplit, ySeat, z], h = [x0, ySeat, z];
	const fb = [x1, yBack, -z], cb = [x1, yBack, z];
	// seat top
	g.quad(e, f, gp, h, C.loungeCushion, [0, 1, 0]);
	// inclined back top
	g.quad(f, fb, cb, gp, C.loungeCushion, [0, 1, 0]);
	// back end / side triangles
	g.quad(f, gp, cb, fb, shade(C.loungeFrame, 0.8), [1, 0, 0]);
	g.tri(a, d, h, C.loungeFrame, [-1, 0, 0]);
	g.tri(a, h, e, C.loungeFrame, [-1, 0, 0]);
	g.tri(b, fb, f, C.loungeFrame, [1, 0, 0]);
	g.tri(b, c, cb, C.loungeFrame, [1, 0, 0]);
	return g.build();
}

function buildPlanterLong() {
	const g = new GeoBuilder();
	// long low planter trough with a two-tone leafy top (10 tris)
	g.box(0, 0, 0, 1.0, 0.34, 0.42, C.planterChukum, C.planterLeaf);
	// two leaf panels slightly proud of the trough to break the top into foliage tones
	const y = 0.426;
	g.tri([-0.94, y, -0.30], [0.94, y, -0.30], [0.94, y, 0.30], C.planterLeaf, [0, 1, 0]);
	g.tri([-0.94, y, -0.30], [0.94, y, 0.30], [-0.94, y, 0.30], C.planterLeafLight, [0, 1, 0]);
	return g.build();
}

function buildPalapaRoof(hx, hz, H) {
	const g = new GeoBuilder();
	// hipped thatched roof covering a low cabana: long ridge along the longer footprint axis.
	const swapped = hz > hx;
	const L = swapped ? hz : hx, W = swapped ? hx : hz;
	const P = (u, v, y) => (swapped ? [v, y, u] : [u, y, v]);
	const H1 = H * 0.50;
	const L1 = L * 0.66, W1 = W * 0.60;
	const colors = [C.thatchMid, C.thatchDark, C.thatchWarm, C.thatchLight];
	// lower tier: eave ring -> mid ring (4 segments long sides, 3 segments short sides)
	for (const side of [-1, 1]) {
		const n = 4;
		for (let i = 0; i < n; i++) {
			const u0 = -L + (2 * L) * i / n, u1 = -L + (2 * L) * (i + 1) / n;
			const m0 = -L1 + (2 * L1) * i / n, m1 = -L1 + (2 * L1) * (i + 1) / n;
			const a = P(u0, side * W, 0), b = P(u1, side * W, 0), c = P(m1, side * W1, H1), d = P(m0, side * W1, H1);
			g.quad(a, b, c, d, colors[(i + (side > 0 ? 0 : 1)) % colors.length], [0, 1, 0]);
		}
	}
	for (const side of [-1, 1]) {
		const n = 3;
		for (let i = 0; i < n; i++) {
			const v0 = -W + (2 * W) * i / n, v1 = -W + (2 * W) * (i + 1) / n;
			const m0 = -W1 + (2 * W1) * i / n, m1 = -W1 + (2 * W1) * (i + 1) / n;
			const a = P(side * L, v0, 0), b = P(side * L, v1, 0), c = P(side * L1, m1, H1), d = P(side * L1, m0, H1);
			g.quad(a, b, c, d, colors[(i + (side > 0 ? 2 : 3)) % colors.length], [0, 1, 0]);
		}
	}
	// upper tier: mid ring -> ridge line
	const R = Math.max(0, L1 - W1 * 0.95);
	for (const side of [-1, 1]) {
		const n = 3;
		for (let i = 0; i < n; i++) {
			const u0 = -L1 + (2 * L1) * i / n, u1 = -L1 + (2 * L1) * (i + 1) / n;
			const r0 = -R + (2 * R) * i / n, r1 = -R + (2 * R) * (i + 1) / n;
			const a = P(u0, side * W1, H1), b = P(u1, side * W1, H1), c = P(r1, 0, H), d = P(r0, 0, H);
			g.quad(a, b, c, d, colors[(i + (side > 0 ? 0 : 2)) % colors.length], [0, 1, 0]);
		}
	}
	for (const side of [-1, 1]) {
		const a = P(side * L1, -W1, H1), b = P(side * L1, W1, H1), c = P(side * R, 0, H);
		g.tri(a, b, c, C.thatchDark, [0, 1, 0]);
	}
	return g.build();
}

function buildPalapaUmbrella() {
	const g = new GeoBuilder();
	g.post(0, 0, 0, 0.06, 0.06, 1.95, C.timberDark, C.timber);
	const seg = 8, phase = Math.PI / 8;
	const eaveR = 1.5, eaveY = 1.95, midR = 0.82, midY = 2.22, apexY = 2.55;
	for (let i = 0; i < seg; i++) {
		const a0 = phase + (i / seg) * TAU, a1 = phase + ((i + 1) / seg) * TAU;
		const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
		const e0 = [c0 * eaveR, eaveY, s0 * eaveR], e1 = [c1 * eaveR, eaveY, s1 * eaveR];
		const m0 = [c0 * midR, midY, s0 * midR], m1 = [c1 * midR, midY, s1 * midR];
		g.quad(e0, e1, m1, m0, i % 2 ? C.thatchMid : C.thatchDark, [0, 1, 0]);
		g.tri(m0, m1, [0, apexY, 0], i % 2 ? C.thatchSun : C.thatchWarm, [0, 1, 0]);
	}
	return g.build();
}

/* ------------------------------------------------------------------ build all */
export function buildPrototypeGeometries(THREE, config = KIT_CONFIG) {
	const out = {};
	const put = (name, built, waterBuilt) => {
		const make = (b) => {
			const geo = new THREE.BufferGeometry();
			geo.setAttribute("position", new THREE.BufferAttribute(b.position, 3));
			geo.setAttribute("normal", new THREE.BufferAttribute(b.normal, 3, true));
			geo.setAttribute("color", new THREE.BufferAttribute(b.color, 3, true));
			geo.setIndex(new THREE.BufferAttribute(b.index, 1));
			geo.computeBoundingBox();
			geo.computeBoundingSphere();
			return geo;
		};
		const solidGeo = make(built);
		const waterGeo = waterBuilt ? make(waterBuilt) : null;
		out[name] = {
			name, solid: solidGeo, water: waterGeo,
			solidTris: built.triangles, waterTris: waterBuilt ? waterBuilt.triangles : 0,
			triangles: built.triangles + (waterBuilt ? waterBuilt.triangles : 0),
			height: config.prototypes[name].h, kind: config.prototypes[name].kind,
		};
	};
	put("palapa", buildPalapa());
	put("pergola", buildPergola());
	put("malla4:ivory", buildMalla4(C.canvasIvory));
	put("malla4:sand", buildMalla4(C.canvasSand));
	put("malla4:clay", buildMalla4(C.canvasClay));
	put("malla3:ivory", buildMalla3(C.canvasIvory));
	put("malla3:sand", buildMalla3(C.canvasSand));
	put("garden:bed", buildGardenBed(false));
	put("garden:bed:flower", buildGardenBed(true));
	put("garden:pot", buildGardenPot());
	put("hammock:cream", buildHammock(C.hamCream, C.hamClay));
	put("hammock:ochre", buildHammock(C.hamOchre, C.hamCream));
	put("tinaco:beige", buildTinaco(C.tinacoBeige, false));
	put("tinaco:dark", buildTinaco(C.tinacoDark, false));
	put("tinaco:elevated", buildTinaco(C.tinacoBeige, true));
	put("ac:unit", buildAc());
	put("lounger", buildLounger());
	const plunge = buildRectPool(1.6, 2.4);
	put("pool:plunge", plunge.solid, plunge.water);
	const lap = buildRectPool(1.3, 3.1);
	put("pool:lap", lap.solid, lap.water);
	const round = buildRoundPool();
	put("pool:round", round.solid, round.water);
	put("service:box", buildServiceBox());
	put("palapa:roof", buildPalapaRoof(3.3, 2.1, 1.9));
	put("palapa:roof:deep", buildPalapaRoof(2.15, 3.1, 1.95));
	put("palapa:roof:square", buildPalapaRoof(2.65, 2.65, 1.85));
	put("palapa:umbrella", buildPalapaUmbrella());
	put("lounger:deck", buildLoungerDeck());
	put("tinaco:roof:beige", buildTinacoRoof(C.tinacoBeige));
	put("tinaco:roof:dark", buildTinacoRoof(C.tinacoDark));
	put("planter:long", buildPlanterLong());
	put("ac:roof:unit", buildAcRoof());
	for (const n of PROTOTYPE_NAMES) if (!out[n]) throw new Error("missing prototype builder " + n);
	return out;
}

/* Fictional showcase fixtures: synthetic buildings + explicit composition used ONLY
 * in the clearly labelled showcase scene of the sample. They are not city buildings. */
export const SHOWCASE_FIXTURES = [
	{
		id: "showcase:fictional:plunge-club", label: "Fictional showcase · plunge pool + palapa + loungers",
		width: 15, depth: 11, height: 7.2, wall: "#ecd9b5", roof: "#e2dbc9", fictional: true,
		items: [
			{ proto: "pool:plunge", x: -3.6, z: 1.0, yaw: 0, scale: 1.04 },
			{ proto: "lounger", x: -1.15, z: 1.3, yaw: Math.PI / 2, scale: 1.0 },
			{ proto: "lounger", x: -1.15, z: -1.25, yaw: Math.PI / 2, scale: 1.0 },
			{ proto: "palapa", x: 4.2, z: -2.2, yaw: 0, scale: 1.1 },
			{ proto: "hammock:cream", x: 4.2, z: 0.55, yaw: 0, scale: 1.0 },
			{ proto: "garden:bed:flower", x: 0.4, z: 4.1, yaw: 0, scale: 1.1 },
			{ proto: "garden:pot", x: 2.5, z: 4.2, yaw: 0, scale: 1.05 },
			{ proto: "tinaco:dark", x: -6.2, z: -4.1, yaw: 0, scale: 1.0 },
			{ proto: "ac:unit", x: 6.5, z: 3.2, yaw: 0, scale: 1.0 },
			{ proto: "ac:unit", x: 5.1, z: 3.2, yaw: 0, scale: 1.0 },
		],
	},
	{
		id: "showcase:fictional:shade-garden", label: "Fictional showcase · mallas sombra over rooftop garden",
		width: 13, depth: 11, height: 9.0, wall: "#f5eedd", roof: "#cfc8b6", fictional: true,
		items: [
			{ proto: "malla4:ivory", x: -2.6, z: -0.9, yaw: 0, scale: 1.08 },
			{ proto: "malla3:sand", x: 3.4, z: 2.6, yaw: 0.2, scale: 1.05 },
			{ proto: "garden:bed", x: -3.4, z: 3.6, yaw: 0, scale: 1.12 },
			{ proto: "garden:bed:flower", x: 0.0, z: -4.0, yaw: 0, scale: 1.08 },
			{ proto: "garden:pot", x: 3.0, z: -3.5, yaw: 0, scale: 1.1 },
			{ proto: "garden:pot", x: 4.25, z: -3.5, yaw: 0, scale: 0.95 },
			{ proto: "tinaco:elevated", x: -5.0, z: -4.05, yaw: 0, scale: 1.0 },
			{ proto: "ac:unit", x: 5.3, z: -0.2, yaw: 0, scale: 1.0 },
		],
	},
	{
		id: "showcase:fictional:lap-pool", label: "Fictional showcase · lap pool + two shade sails",
		width: 16, depth: 12, height: 12.0, wall: "#dcc094", roof: "#e2dbc9", fictional: true,
		items: [
			{ proto: "pool:lap", x: -4.3, z: 0, yaw: Math.PI / 2, scale: 1.0 },
			{ proto: "lounger", x: -5.3, z: 2.1, yaw: 0, scale: 1.0 },
			{ proto: "lounger", x: -3.0, z: 2.1, yaw: 0, scale: 1.0 },
			{ proto: "malla4:sand", x: 2.8, z: -2.6, yaw: 0, scale: 1.06 },
			{ proto: "malla4:clay", x: 2.4, z: 2.0, yaw: 0, scale: 1.0 },
			{ proto: "garden:bed:flower", x: -1.6, z: 4.4, yaw: 0, scale: 1.1 },
			{ proto: "tinaco:beige", x: 6.4, z: -4.3, yaw: 0, scale: 1.0 },
			{ proto: "ac:unit", x: 6.5, z: 4.4, yaw: 0, scale: 1.0 },
			{ proto: "ac:unit", x: 5.1, z: 4.4, yaw: 0, scale: 1.0 },
		],
	},
	{
		id: "showcase:fictional:round-plunge", label: "Fictional showcase · round plunge pool + palapa deck",
		width: 12, depth: 12, height: 6.0, wall: "#ecd9b5", roof: "#d9d2c0", fictional: true,
		items: [
			{ proto: "pool:round", x: -2.4, z: -1.6, yaw: 0, scale: 1.04 },
			{ proto: "lounger", x: 0.75, z: -1.6, yaw: Math.PI / 2, scale: 1.0 },
			{ proto: "lounger", x: 0.75, z: 0.9, yaw: Math.PI / 2, scale: 1.0 },
			{ proto: "palapa", x: 3.3, z: 3.3, yaw: 0, scale: 1.02 },
			{ proto: "hammock:ochre", x: -2.7, z: 4.2, yaw: 0.1, scale: 1.0 },
			{ proto: "garden:pot", x: 0.4, z: 4.8, yaw: 0, scale: 1.1 },
		],
	},
	{
		id: "showcase:fictional:utility-roof", label: "Fictional showcase · tinacos, cisterna lid + AC row",
		width: 10, depth: 8, height: 5.0, wall: "#f5eedd", roof: "#bcb5a3", fictional: true,
		items: [
			{ proto: "tinaco:beige", x: -3.0, z: -2.0, yaw: 0, scale: 1.0 },
			{ proto: "tinaco:elevated", x: -0.9, z: -2.2, yaw: 0, scale: 1.0 },
			{ proto: "tinaco:dark", x: -2.6, z: 0.3, yaw: 0, scale: 1.0 },
			{ proto: "ac:unit", x: 0.9, z: 2.3, yaw: 0, scale: 1.0 },
			{ proto: "ac:unit", x: 2.25, z: 2.3, yaw: 0, scale: 1.0 },
			{ proto: "ac:unit", x: 3.6, z: 2.3, yaw: 0, scale: 1.0 },
		],
	},
	{
		id: "showcase:fictional:garden-lane", label: "Fictional showcase · garden beds, pots, hammock",
		width: 14, depth: 9, height: 6.0, wall: "#ecd9b5", roof: "#cfc8b6", fictional: true,
		items: [
			{ proto: "garden:bed", x: -3.6, z: -2.9, yaw: 0, scale: 1.12 },
			{ proto: "garden:bed:flower", x: 0.1, z: -2.9, yaw: 0, scale: 1.1 },
			{ proto: "garden:pot", x: 3.4, z: -2.9, yaw: 0, scale: 1.08 },
			{ proto: "garden:pot", x: 4.65, z: -2.9, yaw: 0, scale: 0.95 },
			{ proto: "malla4:ivory", x: -2.6, z: 1.4, yaw: 0, scale: 1.04 },
			{ proto: "hammock:cream", x: 2.4, z: 2.4, yaw: 0, scale: 1.0 },
		],
	},
];
