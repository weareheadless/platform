/**
 * P07b shared B geometry builders (pure CPU, no THREE, no DOM, deterministic).
 *
 * Reuses the immutable P06a BlockMesh and P06b material plan/UV mapping. The output is
 * plain typed arrays suitable for THREE.BufferGeometry construction inside the lazy adapter.
 * Architecture keeps single-sided winding parity with P06a; foliage cutout cards are
 * intentionally two-sided cards (not a bridge-building double-sided workaround).
 */
import { planMaterial } from "../world/materials.ts";
import { islandRectFor } from "../world/materials.ts";
import { nativeOwnershipKeys } from "../world/diagnostics.ts";
import { lonLatToENU, projectionOf } from "../world/fixture.ts";
import { treeVariationFor } from "../world/foliage.ts";

export const ARCH_ATTRS = ["position", "a_nrm", "a_uv", "a_rect", "a_period", "a_offset", "a_flags"] as const;
export const FOLIAGE_ATTRS = ["position", "a_nrm", "a_uv", "a_rect", "a_tint", "a_root", "a_wind"] as const;

const MAT_ROUGH: Record<string, number> = {
	wall: 0.70,
	"slab-edge": 0.75,
	"interior-shadow": 0.90,
	"roof-cap": 0.65,
	parapet: 0.68,
	"roof-prop": 0.70,
};

function buildUnitCube() {
	const p: number[] = [];
	const n: number[] = [];
	const u: number[] = [];
	const quad = (a: number[], b: number[], c: number[], d: number[], nx: number, ny: number, nz: number, uv: number[][]) => {
		const pts = [a, b, c, a, c, d];
		const uu = [uv[0], uv[1], uv[2], uv[0], uv[2], uv[3]];
		for (let i = 0; i < 6; i += 1) {
			p.push(pts[i][0], pts[i][1], pts[i][2]);
			n.push(nx, ny, nz);
			u.push(uu[i][0], uu[i][1]);
		}
	};
	quad([0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], 0, 0, -1, [[0, 0], [1, 0], [1, 1], [0, 1]]);
	quad([0, 0, 1], [0, 1, 1], [1, 1, 1], [1, 0, 1], 0, 0, 1, [[0, 0], [0, 1], [1, 1], [1, 0]]);
	quad([0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0], -1, 0, 0, [[0, 0], [0, 1], [1, 1], [1, 0]]);
	quad([1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1], 1, 0, 0, [[0, 0], [0, 1], [1, 1], [1, 0]]);
	quad([0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1], 0, -1, 0, [[0, 0], [1, 0], [1, 1], [0, 1]]);
	quad([0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0], 0, 1, 0, [[0, 0], [0, 1], [1, 1], [1, 0]]);
	return { pos: new Float32Array(p), nrm: new Float32Array(n), uv: new Float32Array(u) };
}

export type SharedArchBatch = {
	sheet: "facade" | "roof";
	attrs: Record<(typeof ARCH_ATTRS)[number], Float32Array>;
	itemSize: Record<string, number>;
	vertexCount: number;
	triangles: number;
	bytes: number;
};

export type SharedArchitecture = {
	batches: SharedArchBatch[];
	ownership: ReturnType<typeof nativeOwnershipKeys>;
	triangles: number;
	vertices: number;
	props: number;
	bytes: number;
};

/** Build local-ENU textured batches for the shared B Three.js scene. */
export function buildSharedArchitecture(mesh: any, fixture: any): SharedArchitecture {
	const featMeta = new Map<string, any>((mesh.features ?? []).map((f: any) => [f.canonicalId, f]));
	const lists: Record<"facade" | "roof", Record<string, number[]>> = {
		facade: Object.fromEntries(ARCH_ATTRS.map((k) => [k, []])),
		roof: Object.fromEntries(ARCH_ATTRS.map((k) => [k, []])),
	};
	const pushVertex = (
		sheet: "facade" | "roof",
		pos: [number, number, number],
		nrm: [number, number, number],
		uv: [number, number],
		plan: any,
		flags: [number, number, number, number],
	) => {
		const out = lists[sheet];
		out.position.push(pos[0], pos[1], pos[2]);
		out.a_nrm.push(nrm[0], nrm[1], nrm[2]);
		out.a_uv.push(uv[0], uv[1]);
		out.a_rect.push(plan.rect.u0, plan.rect.v0, plan.rect.u1, plan.rect.v1);
		out.a_period.push(plan.periodU, plan.periodV);
		out.a_offset.push(plan.offsetU, plan.offsetV);
		out.a_flags.push(flags[0], flags[1], flags[2], flags[3]);
	};
	for (const g of mesh.groups ?? []) {
		const f = featMeta.get(g.feature);
		if (!f) continue;
		const plan = planMaterial(g.material, f.seed, f.openingMode || "recessed");
		const sheet: "facade" | "roof" = plan.binding.sheet === "facade-modular" ? "facade" : "roof";
		let maskMode = 0;
		if (g.material === "wall") maskMode = f.openingMode === "material-only" ? 1 : 0;
		else if (g.material === "interior-shadow") maskMode = 2;
		const flags: [number, number, number, number] = [plan.flipV ? 1 : 0, maskMode, MAT_ROUGH[g.material] ?? 0.7, 0];
		for (let k = g.firstIndex; k < g.firstIndex + g.count; k += 1) {
			const vi = mesh.indices[k];
			const p: [number, number, number] = [mesh.positionsENU[vi * 3], mesh.positionsENU[vi * 3 + 1], mesh.positionsENU[vi * 3 + 2]];
			const n: [number, number, number] = [mesh.normalsENU[vi * 3], mesh.normalsENU[vi * 3 + 1], mesh.normalsENU[vi * 3 + 2]];
			const uv: [number, number] = [mesh.uv[vi * 2], mesh.uv[vi * 2 + 1]];
			pushVertex(sheet, p, n, uv, plan, flags);
		}
	}
	let props = 0;
	if (mesh.instances?.length) {
		const cube = buildUnitCube();
		const meta = mesh.instanceMeta ?? [];
		for (const group of mesh.instances) {
			const transforms = group.transforms;
			const instCount = Math.floor(transforms.length / 16);
			for (let inst = 0; inst < instCount; inst += 1) {
				const m = transforms.subarray(inst * 16, inst * 16 + 16);
				const im = meta[inst];
				const f = featMeta.get(im?.feature) ?? mesh.features?.[0];
				if (!f) continue;
				const plan = planMaterial("roof-prop", f.seed, "recessed");
				const sx = Math.hypot(m[0], m[1], m[2]) || 1;
				const sy = Math.hypot(m[4], m[5], m[6]) || 1;
				const sz = Math.hypot(m[8], m[9], m[10]) || 1;
				const flags: [number, number, number, number] = [0, 0, MAT_ROUGH["roof-prop"], 1];
				for (let v = 0; v < cube.pos.length / 3; v += 1) {
					const x = cube.pos[v * 3], y = cube.pos[v * 3 + 1], z = cube.pos[v * 3 + 2];
					const pos: [number, number, number] = [
						m[0] * x + m[4] * y + m[8] * z + m[12],
						m[1] * x + m[5] * y + m[9] * z + m[13],
						m[2] * x + m[6] * y + m[10] * z + m[14],
					];
					const nx = cube.nrm[v * 3] / sx, ny = cube.nrm[v * 3 + 1] / sy, nz = cube.nrm[v * 3 + 2] / sz;
					let n0 = m[0] * nx + m[4] * ny + m[8] * nz;
					let n1 = m[1] * nx + m[5] * ny + m[9] * nz;
					let n2 = m[2] * nx + m[6] * ny + m[10] * nz;
					const nl = Math.hypot(n0, n1, n2) || 1;
					n0 /= nl; n1 /= nl; n2 /= nl;
					pushVertex("roof", pos, [n0, n1, n2], [cube.uv[v * 2], cube.uv[v * 2 + 1]], plan, flags);
				}
				props += 1;
			}
		}
	}
	const itemSize: Record<string, number> = { position: 3, a_nrm: 3, a_uv: 2, a_rect: 4, a_period: 2, a_offset: 2, a_flags: 4 };
	const batches: SharedArchBatch[] = [];
	let bytes = 0;
	let vertices = 0;
	for (const sheet of ["facade", "roof"] as const) {
		const out = lists[sheet];
		if (!out.position.length) continue;
		const attrs = {} as SharedArchBatch["attrs"];
		for (const key of ARCH_ATTRS) attrs[key] = new Float32Array(out[key]);
		const vertexCount = attrs.position.length / 3;
		const b: SharedArchBatch = { sheet, attrs, itemSize, vertexCount, triangles: Math.floor(vertexCount / 3), bytes: ARCH_ATTRS.reduce((s, k) => s + attrs[k].byteLength, 0) };
		bytes += b.bytes;
		vertices += vertexCount;
		batches.push(b);
	}
	const ownership = nativeOwnershipKeys(fixture.features ?? []);
	return { batches, ownership, triangles: (mesh.triangleCount ?? 0) + props * 12, vertices, props, bytes };
}

export type SharedFoliageRecord = {
	tileKey: string;
	tileX: number;
	tileY: number;
	recordIndex: number;
	x: number;
	y: number;
	heightDm: number;
	radiusDm: number;
	seed: number;
};

export type SharedFoliage = {
	attrs: Record<(typeof FOLIAGE_ATTRS)[number], Float32Array>;
	itemSize: Record<string, number>;
	vertexCount: number;
	triangles: number;
	trees: number;
	bytes: number;
	crowns: { e: number; n: number; heightM: number }[];
};

function tileLonLat(tileX: number, tileY: number, x: number, y: number, z: number, extent: number): [number, number] {
	const n = 1 << z;
	const gx = tileX + x / extent;
	const gy = tileY + y / extent;
	const lon = (gx / n) * 360 - 180;
	const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * gy) / n))) * 180) / Math.PI;
	return [lon, lat];
}

/** Build world-anchored canopy cutout cards from real tree archive records near the block. */
export function buildSharedFoliage(records: SharedFoliageRecord[], fixture: any, opts: { cap?: number; marginM?: number; minHeightM?: number; bounds?: { minE: number; maxE: number; minN: number; maxN: number } } = {}): SharedFoliage {
	const proj = projectionOf(fixture);
	const cap = Number.isFinite(opts.cap) ? Number(opts.cap) : 180;
	const margin = Number.isFinite(opts.marginM) ? Number(opts.marginM) : 190;
	const minHeightM = Number.isFinite(opts.minHeightM) ? Number(opts.minHeightM) : 3.0;
	let bounds = opts.bounds;
	if (!bounds) {
		const bl = fixture.boundsLonLat ?? [proj.originLngLat[0], proj.originLngLat[1], proj.originLngLat[0], proj.originLngLat[1]];
		const a = lonLatToENU(proj, bl[0], bl[1]);
		const b = lonLatToENU(proj, bl[2], bl[3]);
		bounds = { minE: Math.min(a[0], b[0]), maxE: Math.max(a[0], b[0]), minN: Math.min(a[1], b[1]), maxN: Math.max(a[1], b[1]) };
	}
	const cx = (bounds.minE + bounds.maxE) * 0.5;
	const cy = (bounds.minN + bounds.maxN) * 0.5;
	const candidates: { rec: SharedFoliageRecord; e: number; n: number; heightM: number; radiusM: number; dist: number }[] = [];
	for (const rec of records) {
		const h = rec.heightDm * 0.1;
		if (!(h >= minHeightM)) continue;
		const [lon, lat] = tileLonLat(rec.tileX, rec.tileY, rec.x, rec.y, 14, 8192);
		const [e, n] = lonLatToENU(proj, lon, lat);
		if (e < bounds.minE - margin || e > bounds.maxE + margin || n < bounds.minN - margin || n > bounds.maxN + margin) continue;
		candidates.push({ rec, e, n, heightM: h, radiusM: Math.max(1.2, rec.radiusDm * 0.1), dist: Math.hypot(e - cx, n - cy) });
	}
	candidates.sort((a, b) => a.dist - b.dist || b.heightM - a.heightM || a.rec.seed - b.rec.seed);
	const chosen = candidates.slice(0, cap);
	const size: Record<string, number> = { position: 3, a_nrm: 3, a_uv: 2, a_rect: 4, a_tint: 3, a_root: 2, a_wind: 3 };
	const out: Record<string, number[]> = Object.fromEntries(FOLIAGE_ATTRS.map((k) => [k, []]));
	const crowns: { e: number; n: number; heightM: number }[] = [];
	for (const c of chosen) {
		const v = treeVariationFor({ tileKey: c.rec.tileKey, recordIndex: c.rec.recordIndex, x: c.rec.x, y: c.rec.y, heightDm: c.rec.heightDm, radiusDm: c.rec.radiusDm, seed: c.rec.seed });
		const rect = islandRectFor("canopy-cutout", v.cell);
		const height = c.heightM * v.scale;
		const bottom = height * 0.16;
		const cardH = height - bottom;
		const cardW = Math.max(2.0, Math.min(cardH * 1.02, Math.max(2 * c.radiusM * 1.06, cardH * 0.56))) * v.asymX;
		const palm = v.family === "palm";
		const cards = palm ? 4 : 5;
		for (let k = 0; k < cards; k += 1) {
			const az = v.azimuthRad + (k * Math.PI) / cards;
			const ca = Math.cos(az), sa = Math.sin(az);
			const tx = ca, ty = sa; // card tangent
			const nx = -sa, ny = ca; // card normal (horizontal)
			const off = (k % 2 ? 0.12 : -0.1) * c.radiusM * (palm ? 1.1 : 0.7);
			const rx = c.e + nx * off, ry = c.n + ny * off;
			const tilt = (k % 2 ? 0.08 : -0.06) * cardW;
			const corners: [number, number, number, number, number][] = [
				[-0.5, 0, 0, 1, 0],
				[0.5, 0, 1, 1, 0],
				[0.5, 1, 1, 0, 1],
				[-0.5, 1, 0, 0, 1],
			];
			const order = [0, 1, 2, 0, 2, 3];
			for (const ci of order) {
				const [u, vv, uu, vcoord, bendFactor] = corners[ci];
				const px = rx + tx * u * cardW + (vv ? nx * tilt : 0);
				const py = ry + ty * u * cardW + (vv ? ny * tilt : 0);
				const pz = bottom + vv * cardH;
				const nvec = [nx * 0.62, ny * 0.62, 0.72];
				const nl = Math.hypot(nvec[0], nvec[1], nvec[2]) || 1;
				out.position.push(px, py, pz);
				out.a_nrm.push(nvec[0] / nl, nvec[1] / nl, nvec[2] / nl);
				out.a_uv.push(uu, vcoord);
				out.a_rect.push(rect.u0, rect.v0, rect.u1, rect.v1);
				out.a_tint.push(v.tint[0], v.tint[1], v.tint[2]);
				out.a_root.push(c.e, c.n);
				out.a_wind.push(v.phaseOffsetRad, bendFactor, height);
			}
		}
		crowns.push({ e: c.e, n: c.n, heightM: height });
	}
	const attrs = {} as SharedFoliage["attrs"];
	for (const key of FOLIAGE_ATTRS) attrs[key] = new Float32Array(out[key]);
	const vertexCount = attrs.position.length / 3;
	return {
		attrs,
		itemSize: size,
		vertexCount,
		triangles: Math.floor(vertexCount / 3),
		trees: chosen.length,
		bytes: FOLIAGE_ATTRS.reduce((s, k) => s + attrs[k].byteLength, 0),
		crowns,
	};
}
