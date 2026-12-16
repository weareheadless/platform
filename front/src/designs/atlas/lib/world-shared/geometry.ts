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

// ===========================================================================
// P07c: draw parity by material + enhancement geometry (pure CPU, deterministic)
// ===========================================================================

export const P07C_ARCH_ATTRS = [...ARCH_ATTRS, "a_meta"] as const;
export type SharedMaterialName = "wall" | "slab-edge" | "interior-shadow" | "roof-cap" | "parapet" | "recess-trim";
export const P07C_MATERIAL_ORDER: readonly SharedMaterialName[] = ["wall", "slab-edge", "interior-shadow", "roof-cap", "parapet", "recess-trim"];
const MATERIAL_ID: Record<SharedMaterialName, number> = {
	wall: 0,
	"slab-edge": 1,
	"interior-shadow": 2,
	"roof-cap": 3,
	parapet: 4,
	"recess-trim": 6,
};

export type SharedArchMaterialBatch = {
	material: SharedMaterialName;
	sheet: "facade" | "roof";
	attrs: Record<(typeof P07C_ARCH_ATTRS)[number], Float32Array>;
	itemSize: Record<string, number>;
	vertexCount: number;
	triangles: number;
	featureCount: number;
	bytes: number;
};

export type SharedPropInstance = {
	kind: "vent" | "tank" | "shade";
	feature: string;
	featureIndex: number;
	seed: number;
	matrix: number[];
	rect: { u0: number; v0: number; u1: number; v1: number; cell: number };
	periodU: number;
	periodV: number;
	offsetU: number;
	offsetV: number;
	flipV: boolean;
};

export type SharedArchByMaterial = {
	batches: SharedArchMaterialBatch[];
	props: SharedPropInstance[];
	ownership: ReturnType<typeof nativeOwnershipKeys>;
	triangles: number;
	vertices: number;
	propCount: number;
	baseBytes: number;
	featureBoxes: { minE: number; minN: number; maxE: number; maxN: number; minU: number; maxU: number }[];
};

/**
 * Build one BufferGeometry batch per P06a material (wall, slab-edge, interior-shadow, roof-cap,
 * parapet) from the shared typed arrays. Per-vertex attributes still carry the P06b atlas rect,
 * repeat period, offset and flip/mask/roughness flags, plus `a_meta` (seed, material id,
 * cavity/AO, feature index) used by optional enhancements. Props are returned as instances.
 */
export function buildSharedArchitectureByMaterial(mesh: any, fixture: any): SharedArchByMaterial {
	const features: any[] = mesh.features ?? [];
	const featIndex = new Map<string, number>();
	features.forEach((f, i) => featIndex.set(f.canonicalId, i));
	const featMeta = new Map<string, any>(features.map((f) => [f.canonicalId, f]));
	const lists: Record<SharedMaterialName, Record<(typeof P07C_ARCH_ATTRS)[number], number[]>> = Object.fromEntries(
		P07C_MATERIAL_ORDER.map((m) => [m, Object.fromEntries(P07C_ARCH_ATTRS.map((k) => [k, []]))]),
	) as any;
	const featureSets: Record<string, Set<string>> = Object.fromEntries(P07C_MATERIAL_ORDER.map((m) => [m, new Set()]));
	const push = (
		material: SharedMaterialName,
		sheet: "facade" | "roof",
		pos: [number, number, number],
		nrm: [number, number, number],
		uv: [number, number],
		plan: any,
		flags: [number, number, number, number],
		meta: [number, number, number, number],
		featureId: string,
	) => {
		const out = lists[material];
		out.position.push(pos[0], pos[1], pos[2]);
		out.a_nrm.push(nrm[0], nrm[1], nrm[2]);
		out.a_uv.push(uv[0], uv[1]);
		out.a_rect.push(plan.rect.u0, plan.rect.v0, plan.rect.u1, plan.rect.v1);
		out.a_period.push(plan.periodU, plan.periodV);
		out.a_offset.push(plan.offsetU, plan.offsetV);
		out.a_flags.push(flags[0], flags[1], flags[2], flags[3]);
		out.a_meta.push(meta[0], meta[1], meta[2], meta[3]);
		featureSets[material].add(featureId);
	};
	const matId = (m: SharedMaterialName) => MATERIAL_ID[m] ?? 0;
	const cavityFor = (material: string, n: [number, number, number]) => {
		if (material === "interior-shadow") return n[2] > 0.5 ? 0.32 : n[2] < -0.5 ? 1.0 : 0.62;
		if (material === "parapet") return 0.28;
		if (material === "slab-edge") return 0.16;
		if (material === "roof-cap") return 0.06;
		return 0;
	};
	for (const g of mesh.groups ?? []) {
		const material = g.material as SharedMaterialName;
		if (!(material in lists)) continue;
		const f = featMeta.get(g.feature);
		if (!f) continue;
		const plan = planMaterial(g.material, f.seed, f.openingMode || "recessed");
		const sheet: "facade" | "roof" = plan.binding.sheet === "facade-modular" ? "facade" : "roof";
		let maskMode = 0;
		if (g.material === "wall") maskMode = f.openingMode === "material-only" ? 1 : 0;
		else if (g.material === "interior-shadow") maskMode = 2;
		const seed01 = ((f.seed % 65536) + 0.5) / 65536;
		const fi = featIndex.get(f.canonicalId) ?? 0;
		for (let k = g.firstIndex; k < g.firstIndex + g.count; k += 1) {
			const vi = mesh.indices[k];
			const p: [number, number, number] = [mesh.positionsENU[vi * 3], mesh.positionsENU[vi * 3 + 1], mesh.positionsENU[vi * 3 + 2]];
			const n: [number, number, number] = [mesh.normalsENU[vi * 3], mesh.normalsENU[vi * 3 + 1], mesh.normalsENU[vi * 3 + 2]];
			const uv: [number, number] = [mesh.uv[vi * 2], mesh.uv[vi * 2 + 1]];
			const flags: [number, number, number, number] = [plan.flipV ? 1 : 0, maskMode, MAT_ROUGH[g.material] ?? 0.7, 0];
			const cavity = cavityFor(g.material, n);
			push(material, sheet, p, n, uv, plan, flags, [seed01, matId(material), cavity, fi], f.canonicalId);
		}
	}
	// Props -> instance records (base parity renders them instanced as unit cubes; roofscape
	// enhancement renders kind-specific detailed templates from the same instance transforms).
	const props: SharedPropInstance[] = [];
	if (mesh.instances?.length) {
		const meta = mesh.instanceMeta ?? [];
		for (const group of mesh.instances) {
			const transforms = group.transforms;
			const instCount = Math.floor(transforms.length / 16);
			for (let inst = 0; inst < instCount; inst += 1) {
				const m = transforms.subarray(inst * 16, inst * 16 + 16);
				const im = meta[inst];
				const f = featMeta.get(im?.feature) ?? features[0];
				if (!f) continue;
				const plan = planMaterial("roof-prop", f.seed, "recessed");
				props.push({
					kind: (im?.kind === "tank" || im?.kind === "vent" ? im.kind : "shade"),
					feature: f.canonicalId,
					featureIndex: featIndex.get(f.canonicalId) ?? 0,
					seed: Number(im?.seed ?? 0),
					matrix: Array.from(m, Number),
					rect: plan.rect,
					periodU: plan.periodU,
					periodV: plan.periodV,
					offsetU: plan.offsetU,
					offsetV: plan.offsetV,
					flipV: Boolean(plan.flipV),
				});
			}
		}
	}
	const itemSize: Record<string, number> = { position: 3, a_nrm: 3, a_uv: 2, a_rect: 4, a_period: 2, a_offset: 2, a_flags: 4, a_meta: 4 };
	const batches: SharedArchMaterialBatch[] = [];
	let bytes = 0;
	let vertices = 0;
	for (const material of P07C_MATERIAL_ORDER) {
		const out = lists[material];
		if (!out.position.length) continue;
		const attrs = {} as SharedArchMaterialBatch["attrs"];
		for (const key of P07C_ARCH_ATTRS) attrs[key] = new Float32Array(out[key]);
		const vertexCount = attrs.position.length / 3;
		const b: SharedArchMaterialBatch = {
			material,
			sheet: material === "wall" || material === "interior-shadow" ? "facade" : "roof",
			attrs,
			itemSize,
			vertexCount,
			triangles: Math.floor(vertexCount / 3),
			featureCount: featureSets[material].size,
			bytes: P07C_ARCH_ATTRS.reduce((s, k) => s + attrs[k].byteLength, 0),
		};
		bytes += b.bytes;
		vertices += vertexCount;
		batches.push(b);
	}
	const featureBoxes = features.slice(0, 8).map((f) => {
		if (!f.bounds) return { minE: 0, minN: 0, maxE: -1, maxN: -1, minU: 0, maxU: -1 };
		return {
			minE: Number(f.bounds.minE), minN: Number(f.bounds.minN),
			maxE: Number(f.bounds.maxE), maxN: Number(f.bounds.maxN),
			minU: Number(f.bounds.minU), maxU: Number(f.bounds.maxU),
		};
	});
	const ownership = nativeOwnershipKeys(fixture.features ?? []);
	return {
		batches,
		props,
		ownership,
		triangles: (mesh.triangleCount ?? 0) + props.length * 12,
		vertices,
		propCount: props.length,
		baseBytes: bytes,
		featureBoxes,
	};
}

type TriAccum = {
	pos: number[];
	nrm: number[];
	uv: number[];
	flags: number[];
	meta: number[];
};

type TrimContext = {
	feature: any;
	featureIndex: number;
	seed01: number;
	origin: [number, number];
	tangent: [number, number];
	inward: [number, number];
	plan: any;
	baseM: number;
	out: TriAccum;
};

function trimWorld(ctx: TrimContext, u: number, off: number, v: number): [number, number, number] {
	return [
		ctx.origin[0] + ctx.tangent[0] * u + ctx.inward[0] * off,
		ctx.origin[1] + ctx.tangent[1] * u + ctx.inward[1] * off,
		ctx.baseM + v,
	];
}

function pushTrimTri(ctx: TrimContext, a: [number, number, number], b: [number, number, number], c: [number, number, number], n: [number, number, number], uv: [[number, number], [number, number], [number, number]], cavity: number) {
	const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
	const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
	const cr = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
	if (cr[0] * n[0] + cr[1] * n[1] + cr[2] * n[2] < 0) {
		[b, c] = [c, b];
		[uv[1], uv[2]] = [uv[2], uv[1]];
	}
	for (const [p, t] of [[a, uv[0]], [b, uv[1]], [c, uv[2]]] as [[number, number, number], [number, number]][]) {
		ctx.out.pos.push(p[0], p[1], p[2]);
		ctx.out.nrm.push(n[0], n[1], n[2]);
		ctx.out.uv.push(t[0], t[1]);
		ctx.out.flags.push(0, 0, 0.75, 0);
		ctx.out.meta.push(ctx.seed01, MATERIAL_ID["recess-trim"], cavity, ctx.featureIndex);
	}
}

function addTrimQuad(ctx: TrimContext, a: [number, number, number], b: [number, number, number], c: [number, number, number], d: [number, number, number], n: [number, number, number], cavity: number) {
	const uvOf = (p: [number, number, number]): [number, number] => [p[0] + p[1] * 0.37, p[2] + p[0] * 0.13];
	const ua = uvOf(a), ub = uvOf(b), uc = uvOf(c), ud = uvOf(d);
	const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
	const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
	const cr = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
	const flip = cr[0] * n[0] + cr[1] * n[1] + cr[2] * n[2] < 0;
	if (flip) {
		pushTrimTri(ctx, a, c, b, n, [ua, uc, ub], cavity);
		pushTrimTri(ctx, a, d, c, n, [ua, ud, uc], cavity);
	} else {
		pushTrimTri(ctx, a, b, c, n, [ua, ub, uc], cavity);
		pushTrimTri(ctx, a, c, d, n, [ua, uc, ud], cavity);
	}
}

function addTrimBox(ctx: TrimContext, u0: number, u1: number, off0: number, off1: number, v0: number, v1: number, cavities: { top: number; bottom: number; front: number; back: number; sides: number }) {
	const P = (u: number, off: number, v: number) => trimWorld(ctx, u, off, v);
	const T = [ctx.tangent[0], ctx.tangent[1], 0];
	const I = [ctx.inward[0], ctx.inward[1], 0];
	const U = [0, 0, 1];
	const at = (u: number, o: number, v: number) => P(u, o, v);
	// front/back (normal +/- inward), top/bottom (+/-U), sides (+/-tangent)
	addTrimQuad(ctx, at(u0, off0, v0), at(u1, off0, v0), at(u1, off0, v1), at(u0, off0, v1), [-I[0], -I[1], 0], cavities.front);
	addTrimQuad(ctx, at(u0, off1, v0), at(u0, off1, v1), at(u1, off1, v1), at(u1, off1, v0), [I[0], I[1], 0], cavities.back);
	addTrimQuad(ctx, at(u0, off0, v1), at(u1, off0, v1), at(u1, off1, v1), at(u0, off1, v1), [0, 0, 1], cavities.top);
	addTrimQuad(ctx, at(u0, off0, v0), at(u0, off1, v0), at(u1, off1, v0), at(u1, off0, v0), [0, 0, -1], cavities.bottom);
	addTrimQuad(ctx, at(u0, off0, v0), at(u0, off0, v1), at(u0, off1, v1), at(u0, off1, v0), [-T[0], -T[1], 0], cavities.sides);
	addTrimQuad(ctx, at(u1, off0, v0), at(u1, off1, v0), at(u1, off1, v1), at(u1, off0, v1), [T[0], T[1], 0], cavities.sides);
}

/** Derived sill/lintel/jamb trim geometry for shared P06a openings (recess enhancement). */
export function buildSharedRecessTrim(mesh: any, fixture: any): SharedArchMaterialBatch | null {
	const features: any[] = mesh.features ?? [];
	const featIndex = new Map<string, number>();
	features.forEach((f, i) => featIndex.set(f.canonicalId, i));
	const out: TriAccum = { pos: [], nrm: [], uv: [], flags: [], meta: [] };
	let trimFeatures = 0;
	for (const f of features) {
		const ops = f.openings ?? [];
		if (!ops.length) continue;
		trimFeatures += 1;
		const seed01 = ((f.seed % 65536) + 0.5) / 65536;
		const fi = featIndex.get(f.canonicalId) ?? 0;
		for (const p of ops) {
			const sx = p.edgeStartENU[0], sy = p.edgeStartENU[1];
			const ex = p.edgeEndENU[0], ey = p.edgeEndENU[1];
			const len = Math.hypot(ex - sx, ey - sy) || 1;
			const ctx: TrimContext = {
				feature: f, featureIndex: fi, seed01, origin: [sx, sy],
				tangent: [(ex - sx) / len, (ey - sy) / len],
				inward: [p.normalENU[0], p.normalENU[1]], // shared opening normal (outward from facade)
				baseM: Number(f.baseM ?? 0), out,
			};
			const u0 = Math.max(0.02, p.u0M), u1 = Math.min(len - 0.02, p.u1M);
			if (!(u1 > u0)) continue;
			const w = u1 - u0;
			const sillH = Math.min(0.16, Math.max(0.09, p.heightM * 0.1));
			const capH = Math.min(0.14, Math.max(0.08, p.heightM * 0.09));
			const sideW = Math.min(0.1, Math.max(0.055, w * 0.12));
			const outDepth = 0.13;
			const inDepth = 0.035;
			// Projecting sill ledge below the opening (negative offset = slightly into wall, positive = outward).
			addTrimBox(ctx, u0 - 0.1, u1 + 0.1, -inDepth, outDepth, p.v0M - sillH, p.v0M, { top: 0.12, bottom: 0.7, front: 0.2, back: 0.45, sides: 0.3 });
			// Lintel drip cap above the opening.
			addTrimBox(ctx, u0 - 0.09, u1 + 0.09, -inDepth, outDepth * 0.82, p.v1M, p.v1M + capH, { top: 0.14, bottom: 0.78, front: 0.18, back: 0.45, sides: 0.3 });
			// Slim jamb frames on both sides.
			addTrimBox(ctx, u0 - sideW, u0, -inDepth, outDepth * 0.52, p.v0M + 0.01, p.v1M - 0.01, { top: 0.25, bottom: 0.5, front: 0.18, back: 0.5, sides: 0.3 });
			addTrimBox(ctx, u1, u1 + sideW, -inDepth, outDepth * 0.52, p.v0M + 0.01, p.v1M - 0.01, { top: 0.25, bottom: 0.5, front: 0.18, back: 0.5, sides: 0.3 });
		}
	}
	if (!out.pos.length) return null;
	const attrs = {} as SharedArchMaterialBatch["attrs"];
	const itemSize: Record<string, number> = { position: 3, a_nrm: 3, a_uv: 2, a_rect: 4, a_period: 2, a_offset: 2, a_flags: 4, a_meta: 4 };
	const vertexCount = out.pos.length / 3;
	// Rebuild per-vertex attributes from accumulated raw arrays, deriving plan from each feature
	// by using a per-vertex feature seed stored in meta.w? We already wrote plan data into UV/meta
	// only for uv; populate plan from canonical per feature isn't per-vertex; keep one consistent
	// plan template appended to every vertex via feature seed in meta? Simpler: attributes below.
	const rect: number[] = [], period: number[] = [], offset: number[] = [];
	// Each vertex's feature index was pushed in meta.w; recompute its plan deterministically.
	for (let i = 0; i < vertexCount; i += 1) {
		const fi = out.meta[i * 4 + 3] | 0;
		const f = features[fi] ?? features[0];
		const p = planMaterial("slab-edge", (f?.seed ?? 0) ^ 0x51a3, "recessed");
		rect.push(p.rect.u0, p.rect.v0, p.rect.u1, p.rect.v1);
		period.push(p.periodU, p.periodV);
		offset.push(p.offsetU, p.offsetV);
	}
	attrs.position = new Float32Array(out.pos);
	attrs.a_nrm = new Float32Array(out.nrm);
	attrs.a_uv = new Float32Array(out.uv);
	attrs.a_rect = new Float32Array(rect);
	attrs.a_period = new Float32Array(period);
	attrs.a_offset = new Float32Array(offset);
	attrs.a_flags = new Float32Array(out.flags);
	attrs.a_meta = new Float32Array(out.meta);
	const batch: SharedArchMaterialBatch = {
		material: "recess-trim",
		sheet: "roof",
		attrs,
		itemSize,
		vertexCount,
		triangles: Math.floor(vertexCount / 3),
		featureCount: trimFeatures,
		bytes: P07C_ARCH_ATTRS.reduce((s, k) => s + attrs[k].byteLength, 0),
	};
	return batch;
}

// ---------------------------------------------------------------------------
// P07c detailed instanced prop templates (polar tank, louvred vent, slatted pergola)
// ---------------------------------------------------------------------------

export const PROP_TEMPLATE_ATTRS = ["position", "a_nrm", "a_uv"] as const;
export type SharedPropTemplate = {
	kind: "basic" | "vent" | "tank" | "shade";
	attrs: Record<(typeof PROP_TEMPLATE_ATTRS)[number], Float32Array>;
	itemSize: Record<string, number>;
	vertexCount: number;
	triangles: number;
	bytes: number;
};

type TemplateAccum = { pos: number[]; nrm: number[]; uv: number[] };

function tplQuad(a: TemplateAccum, p: [number, number, number][], n: [number, number, number], uv: [number, number][]) {
	// Orient quad to desired normal.
	const ab = [p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]];
	const ac = [p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]];
	const cr = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
	const flip = cr[0] * n[0] + cr[1] * n[1] + cr[2] * n[2] < 0;
	const idx = flip ? [0, 2, 1, 0, 3, 2] : [0, 1, 2, 0, 2, 3];
	for (const i of idx) {
		tplQuad_push(a, p[i], n, uv[i]);
	}
}
function tplQuad_push(a: TemplateAccum, p: [number, number, number], n: [number, number, number], uv: [number, number]) {
	a.pos.push(p[0], p[1], p[2]);
	a.nrm.push(n[0], n[1], n[2]);
	a.uv.push(uv[0], uv[1]);
}

function addTplBox(a: TemplateAccum, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) {
	const q = (p: [number, number, number][], n: [number, number, number]) => tplQuad(a, p, n, [[0, 0], [1, 0], [1, 1], [0, 1]]);
	q([[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [0, -1, 0]);
	q([[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]], [0, 1, 0]);
	q([[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], [-1, 0, 0]);
	q([[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], [1, 0, 0]);
	q([[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]], [0, 0, -1]);
	q([[x0, y0, z1], [x0, y1, z1], [x1, y1, z1], [x1, y0, z1]], [0, 0, 1]);
}

function addPrism(a: TemplateAccum, sides: number, rBottom: number, rTop: number, z0: number, z1: number, cx = 0.5, cy = 0.5, capTop = true, capBottom = true) {
	const ring = (r: number, z: number) => Array.from({ length: sides }, (_, i) => {
		const ang = (i / sides) * Math.PI * 2;
		return [cx + Math.cos(ang) * r, cy + Math.sin(ang) * r, z] as [number, number, number];
	});
	const rb = ring(rBottom, z0), rt = ring(rTop, z1);
	const tri = (p: [number, number, number], q: [number, number, number], r: [number, number, number], n: [number, number, number], uv0: [number, number], uv1: [number, number], uv2: [number, number]) => {
		const ab = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
		const ac = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
		const cr = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
		const flip = cr[0] * n[0] + cr[1] * n[1] + cr[2] * n[2] < 0;
		if (flip) { tplQuad_push(a, p, n, uv0); tplQuad_push(a, q, n, uv2); tplQuad_push(a, r, n, uv1); }
		else { tplQuad_push(a, p, n, uv0); tplQuad_push(a, q, n, uv1); tplQuad_push(a, r, n, uv2); }
	};
	for (let i = 0; i < sides; i += 1) {
		const j = (i + 1) % sides;
		const mx = ((rb[i][0] + rb[j][0] + rt[i][0] + rt[j][0]) * 0.25) - cx;
		const my = ((rb[i][1] + rb[j][1] + rt[i][1] + rt[j][1]) * 0.25) - cy;
		const n: [number, number, number] = [mx, my, 0];
		const l = Math.hypot(n[0], n[1]) || 1;
		tplQuad(a, [rb[i], rb[j], rt[j], rt[i]], [n[0] / l, n[1] / l, 0], [[0, 0], [1, 0], [1, 1], [0, 1]]);
		if (capTop) tri([cx, cy, z1], rt[i], rt[j], [0, 0, 1], [0.5, 0.5], [0, 0], [1, 0]);
		if (capBottom) tri([cx, cy, z0], rb[i], rb[j], [0, 0, -1], [0.5, 0.5], [0, 0], [1, 0]);
	}
}

export function buildPropTemplate(kind: "basic" | "vent" | "tank" | "shade"): SharedPropTemplate {
	const a: TemplateAccum = { pos: [], nrm: [], uv: [] };
	if (kind === "basic") {
		const c = buildUnitCube();
		a.pos.push(...Array.from(c.pos));
		a.nrm.push(...Array.from(c.nrm));
		a.uv.push(...Array.from(c.uv));
	} else if (kind === "tank") {
		// Four support legs + cross brace, octagonal tank drum + conical lid + vent pipe.
		for (const [x0, y0] of [[0.12, 0.12], [0.78, 0.12], [0.12, 0.78], [0.78, 0.78]]) addTplBox(a, x0, x0 + 0.1, y0, y0 + 0.1, 0, 0.15);
		addTplBox(a, 0.14, 0.86, 0.24, 0.3, 0.02, 0.1);
		addPrism(a, 8, 0.39, 0.39, 0.12, 0.8, 0.5, 0.5, false, false);
		addPrism(a, 8, 0.39, 0.06, 0.8, 0.96, 0.5, 0.5, true, false);
		addTplBox(a, 0.46, 0.54, 0.46, 0.54, 0.94, 1.0);
	} else if (kind === "shade") {
		// Open timber pergola: four posts, two beams, six top slats (no solid cube).
		for (const [x, y] of [[0.08, 0.08], [0.82, 0.08], [0.08, 0.82], [0.82, 0.82]]) addTplBox(a, x, x + 0.1, y, y + 0.1, 0, 0.78);
		addTplBox(a, 0.06, 0.94, 0.08, 0.17, 0.76, 0.86);
		addTplBox(a, 0.06, 0.94, 0.83, 0.92, 0.76, 0.86);
		for (let i = 0; i < 6; i += 1) {
			const y = 0.16 + i * 0.135;
			addTplBox(a, 0.04, 0.96, y, y + 0.055, 0.85, 0.93);
		}
		addTplBox(a, 0.48, 0.52, 0.48, 0.52, 0.1, 0.76);
	} else {
		// Roof vent: curb, three louvre blocks with gaps, pyramid rain cap.
		addTplBox(a, 0.12, 0.88, 0.12, 0.88, 0, 0.16);
		for (let i = 0; i < 3; i += 1) {
			const z = 0.19 + i * 0.16;
			addTplBox(a, 0.18, 0.82, 0.18, 0.82, z, z + 0.1);
		}
		addPrism(a, 4, 0.43, 0.06, 0.68, 0.9, 0.5, 0.5, true, true);
	}
	const attrs = {
		position: new Float32Array(a.pos),
		a_nrm: new Float32Array(a.nrm),
		a_uv: new Float32Array(a.uv),
	};
	const vertexCount = attrs.position.length / 3;
	return {
		kind,
		attrs,
		itemSize: { position: 3, a_nrm: 3, a_uv: 2 },
		vertexCount,
		triangles: Math.floor(vertexCount / 3),
		bytes: attrs.position.byteLength + attrs.a_nrm.byteLength + attrs.a_uv.byteLength,
	};
}

// ---------------------------------------------------------------------------
// P07c instanced foliage templates from real archive records + canopy atlas
// ---------------------------------------------------------------------------

export const FOLIAGE_TEMPLATE_ATTRS = ["position", "a_nrm", "a_uv", "a_flags"] as const;
export const FOLIAGE_INSTANCE_ATTRS = ["i_root", "i_dims", "i_var", "i_tint", "i_rect"] as const;
export const CONTACT_INSTANCE_ATTRS = ["i_root", "i_contact", "i_tint"] as const;
export const FOLIAGE_TEMPLATE_ITEM_SIZE: Record<string, number> = { position: 3, a_nrm: 3, a_uv: 2, a_flags: 4 };
export const FOLIAGE_INSTANCE_ITEM_SIZE: Record<string, number> = { i_root: 2, i_dims: 4, i_var: 4, i_tint: 3, i_rect: 4 };
export const CONTACT_INSTANCE_ITEM_SIZE: Record<string, number> = { i_root: 2, i_contact: 4, i_tint: 3 };

export type SharedTemplateGeometry = {
	attrs: Record<(typeof FOLIAGE_TEMPLATE_ATTRS)[number], Float32Array>;
	itemSize: Record<string, number>;
	vertexCount: number;
	triangles: number;
	bytes: number;
};
export type SharedInstancedSet = {
	template: SharedTemplateGeometry;
	instances: Record<string, Float32Array>;
	itemSize: Record<string, number>;
	instanceCount: number;
	triangles: number;
	bytes: number;
};
export type SharedInstancedFoliage = {
	broadleaf: SharedInstancedSet;
	palm: SharedInstancedSet;
	contact: { template: { attrs: Record<string, Float32Array>; itemSize: Record<string, number>; vertexCount: number; triangles: number; bytes: number }; instances: Record<(typeof CONTACT_INSTANCE_ATTRS)[number], Float32Array>; itemSize: Record<string, number>; instanceCount: number; triangles: number; bytes: number };
	trees: number;
	broadleafCount: number;
	palmCount: number;
	understoryCount: number;
	triangles: number;
	bytes: number;
	crowns: { e: number; n: number; heightM: number }[];
};

type TplVertex = { pos: [number, number, number]; nrm: [number, number, number]; uv: [number, number]; flags: [number, number, number, number] };
function pushTpl(list: TplVertex[], v: TplVertex) { list.push(v); }
function addLeafCard(list: TplVertex[], cfg: { cx: number; cy: number; cz: number; az: number; halfW: number; halfH: number; lean: number; flipX: number; flipY: number; bendBase: number; bendTip: number; normalBias?: number }) {
	const ca = Math.cos(cfg.az), sa = Math.sin(cfg.az);
	const T: [number, number] = [ca, sa];
	const R: [number, number] = [-sa, ca];
	const corners: [number, number, number][] = [
		[-1, -1], [1, -1], [1, 1], [-1, 1],
	].map(([u, v]) => [
		cfg.cx + T[0] * cfg.halfW * u + R[0] * cfg.lean * v,
		cfg.cy + T[1] * cfg.halfW * u + R[1] * cfg.lean * v,
		cfg.cz + cfg.halfH * v,
	] as [number, number, number]);
	const uvs: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]];
	const nxy: [number, number] = [R[0], R[1]];
	const n: [number, number, number] = [nxy[0] * 0.62, nxy[1] * 0.62, cfg.normalBias ?? 0.72];
	const nl = Math.hypot(n[0], n[1], n[2]) || 1;
	const nrm: [number, number, number] = [n[0] / nl, n[1] / nl, n[2] / nl];
	const bends = [cfg.bendBase, cfg.bendBase, cfg.bendTip, cfg.bendTip];
	for (const i of [0, 1, 2, 0, 2, 3]) pushTpl(list, { pos: corners[i], nrm, uv: uvs[i], flags: [0, cfg.flipX, cfg.flipY, bends[i]] });
}
function addTrunkQuad(list: TplVertex[], axis: "x" | "y", topZ: number, wBase: number, wTop: number, bendTop: number) {
	const dir: [number, number] = axis === "x" ? [1, 0] : [0, 1];
	const n: [number, number, number] = axis === "x" ? [0, 1, 0.15] : [-1, 0, 0.15];
	const nl = Math.hypot(n[0], n[1], n[2]);
	const nrm: [number, number, number] = [n[0] / nl, n[1] / nl, n[2] / nl];
	const corners: [number, number, number][] = [
		[-wBase, 0, 0], [wBase, 0, 0], [wTop, 0, topZ], [-wTop, 0, topZ],
	].map(([x, y, z]) => [dir[0] * x, dir[1] * x, z] as [number, number, number]);
	const uvs: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]];
	const bends = [0, 0, bendTop, bendTop];
	for (const i of [0, 1, 2, 0, 2, 3]) pushTpl(list, { pos: corners[i], nrm, uv: uvs[i], flags: [1, 0, 0, bends[i]] });
}

function buildBroadleafTemplate(): SharedTemplateGeometry {
	const list: TplVertex[] = [];
	// 12 world-anchored cards in three tiers: a flared lower skirt, a mid crown and an upper crown
	// with inward lean. No camera-facing cards; azimuths, scales and lean vary deterministically.
	const lower = [
		{ az: 0.15, cz: 0.43, halfW: 0.9, halfH: 0.31, lean: 0.42, cx: 0.08, cy: 0.04 },
		{ az: 1.7, cz: 0.45, halfW: 0.95, halfH: 0.32, lean: 0.44, cx: -0.03, cy: 0.04 },
		{ az: 3.2, cz: 0.42, halfW: 0.86, halfH: 0.30, lean: 0.40, cx: -0.05, cy: -0.06 },
		{ az: 4.75, cz: 0.46, halfW: 0.9, halfH: 0.31, lean: 0.43, cx: 0.03, cy: 0.05 },
	];
	const mid = [
		{ az: 0.75, cz: 0.58, halfW: 0.86, halfH: 0.36, lean: 0.16, cx: 0.08, cy: -0.03 },
		{ az: 2.25, cz: 0.61, halfW: 0.9, halfH: 0.35, lean: 0.18, cx: -0.04, cy: 0.04 },
		{ az: 3.75, cz: 0.57, halfW: 0.84, halfH: 0.36, lean: 0.14, cx: -0.03, cy: -0.04 },
		{ az: 5.25, cz: 0.6, halfW: 0.88, halfH: 0.34, lean: 0.17, cx: 0.06, cy: 0.03 },
	];
	const upper = [
		{ az: 0.35, cz: 0.74, halfW: 0.7, halfH: 0.3, lean: -0.06, cx: 0.05, cy: 0.03 },
		{ az: 1.95, cz: 0.77, halfW: 0.72, halfH: 0.29, lean: -0.08, cx: -0.04, cy: 0.02 },
		{ az: 3.55, cz: 0.73, halfW: 0.66, halfH: 0.29, lean: -0.05, cx: 0.02, cy: -0.05 },
		{ az: 5.05, cz: 0.78, halfW: 0.64, halfH: 0.26, lean: -0.09, cx: -0.04, cy: 0.04 },
	];
	let card = 0;
	const add = (c: any, tier: number) => {
		card += 1;
		addLeafCard(list, {
			...c,
			az: c.az,
			flipX: card % 2,
			flipY: (card + tier) % 2,
			bendBase: 0.35 + tier * 0.08,
			bendTip: 0.72 + tier * 0.1,
			normalBias: 0.7 + (card % 3) * 0.08,
		});
	};
	for (const c of lower) add(c, 0);
	for (const c of mid) add(c, 1);
	for (const c of upper) add(c, 2);
	addLeafCard(list, { cx: 0, cy: 0, cz: 0.9, az: 0.9, halfW: 0.62, halfH: 0.17, lean: 0.02, flipX: 0, flipY: 1, bendBase: 0.6, bendTip: 0.82, normalBias: 0.88 });
	addTrunkQuad(list, "x", 0.58, 0.08, 0.055, 0.16);
	addTrunkQuad(list, "y", 0.58, 0.08, 0.055, 0.16);
	return templateFromList(list);
}

function buildPalmTemplate(): SharedTemplateGeometry {
	const list: TplVertex[] = [];
	const trunkTop = 0.84;
	addTrunkQuad(list, "x", trunkTop, 0.075, 0.05, 0.12);
	addTrunkQuad(list, "y", trunkTop, 0.075, 0.05, 0.12);
	const fronds = 11;
	for (let f = 0; f < fronds; f += 1) {
		const az = (f / fronds) * Math.PI * 2 + 0.21 * Math.sin(f * 1.37);
		const ca = Math.cos(az), sa = Math.sin(az);
		const T: [number, number] = [-sa, ca];
		const R: [number, number] = [ca, sa];
		const len = 0.9 + 0.24 * (0.5 + 0.5 * Math.sin(f * 2.1 + 0.4));
		const arch = 0.62 + 0.28 * Math.sin(f * 1.3 + 0.8);
		const droop = 0.06 + 0.12 * ((f * 37) % 5) / 4;
		const base: [number, number, number] = [0, 0, trunkTop];
		const mid: [number, number, number] = [R[0] * len * 0.52, R[1] * len * 0.52, trunkTop + 0.09 + arch * 0.15];
		const tip: [number, number, number] = [R[0] * len * 1.04, R[1] * len * 1.04, trunkTop + 0.04 + arch * 0.06 - droop];
		const wB = 0.04, wM = 0.22 + 0.05 * Math.sin(f * 1.7), wT = 0.018;
		const n: [number, number, number] = [R[0] * 0.24, R[1] * 0.24, 0.94];
		const nl = Math.hypot(n[0], n[1], n[2]);
		const nrm: [number, number, number] = [n[0] / nl, n[1] / nl, n[2] / nl];
		const flipX = f % 2;
		const flipY = (f >> 1) % 2;
		const seg = (a: [number, number, number], b: [number, number, number], wa: number, wb: number, v0: number, v1: number, bendA: number, bendB: number) => {
			const aL: [number, number, number] = [a[0] - T[0] * wa, a[1] - T[1] * wa, a[2]];
			const aR: [number, number, number] = [a[0] + T[0] * wa, a[1] + T[1] * wa, a[2]];
			const bL: [number, number, number] = [b[0] - T[0] * wb, b[1] - T[1] * wb, b[2]];
			const bR: [number, number, number] = [b[0] + T[0] * wb, b[1] + T[1] * wb, b[2]];
			const pts: [number, number, number][] = [aL, aR, bR, bL];
			const uvs: [number, number][] = [[0.02, v0], [0.98, v0], [0.98, v1], [0.02, v1]];
			const bends = [bendA, bendA, bendB, bendB];
			for (const i of [0, 1, 2, 0, 2, 3]) pushTpl(list, { pos: pts[i], nrm, uv: uvs[i], flags: [0, flipX, flipY, bends[i]] });
		};
		seg(base, mid, wB, wM, 0.12, 0.52, 0.36, 0.72);
		seg(mid, tip, wM, wT, 0.52, 0.96, 0.72, 1.0);
	}
	return templateFromList(list);
}

function buildBasicContactTemplate(): { attrs: Record<string, Float32Array>; itemSize: Record<string, number>; vertexCount: number; triangles: number; bytes: number } {
	const pos = new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, 1, 1, 0, -1, 1, 0]);
	const uv = new Float32Array([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]);
	const attrs = { position: pos, a_uv: uv };
	return { attrs, itemSize: { position: 3, a_uv: 2 }, vertexCount: 6, triangles: 2, bytes: pos.byteLength + uv.byteLength };
}

function templateFromList(list: TplVertex[]): SharedTemplateGeometry {
	const pos: number[] = [], nrm: number[] = [], uv: number[] = [], flags: number[] = [];
	for (const v of list) {
		pos.push(...v.pos); nrm.push(...v.nrm); uv.push(...v.uv); flags.push(...v.flags);
	}
	const attrs = {
		position: new Float32Array(pos),
		a_nrm: new Float32Array(nrm),
		a_uv: new Float32Array(uv),
		a_flags: new Float32Array(flags),
	};
	const vertexCount = attrs.position.length / 3;
	return { attrs, itemSize: FOLIAGE_TEMPLATE_ITEM_SIZE, vertexCount, triangles: Math.floor(vertexCount / 3), bytes: attrs.position.byteLength + attrs.a_nrm.byteLength + attrs.a_uv.byteLength + attrs.a_flags.byteLength };
}

/** Build instanced, multi-tier foliage templates and per-archive-record instance buffers. */
export function buildSharedFoliageInstanced(records: SharedFoliageRecord[], fixture: any, opts: { cap?: number; marginM?: number; minHeightM?: number; bounds?: { minE: number; maxE: number; minN: number; maxN: number } } = {}): SharedInstancedFoliage {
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
	const lists = {
		broad: { root: [] as number[], dims: [] as number[], var: [] as number[], tint: [] as number[], rect: [] as number[] },
		palm: { root: [] as number[], dims: [] as number[], var: [] as number[], tint: [] as number[], rect: [] as number[] },
		contact: { root: [] as number[], contact: [] as number[], tint: [] as number[] },
	};
	const crowns: { e: number; n: number; heightM: number }[] = [];
	let understoryCount = 0;
	for (const c of chosen) {
		const v = treeVariationFor({ tileKey: c.rec.tileKey, recordIndex: c.rec.recordIndex, x: c.rec.x, y: c.rec.y, heightDm: c.rec.heightDm, radiusDm: c.rec.radiusDm, seed: c.rec.seed });
		const rect = islandRectFor("canopy-cutout", v.cell);
		const height = c.heightM * v.scale;
		const radius = Math.max(1.5, Math.min(height * 0.56, Math.max(c.radiusM * 1.24, height * 0.33)));
		const palm = v.family === "palm";
		const target = palm ? lists.palm : lists.broad;
		target.root.push(c.e, c.n);
		target.dims.push(height, palm ? radius * 0.95 : radius, v.azimuthRad, v.phaseOffsetRad);
		target.var.push(v.asymX, v.asymY, v.cell, palm ? 1 : v.understory ? 2 : 0);
		target.tint.push(v.tint[0], v.tint[1], v.tint[2]);
		target.rect.push(rect.u0, rect.v0, rect.u1, rect.v1);
		lists.contact.root.push(c.e, c.n);
		lists.contact.contact.push(radius * 1.9, v.asymX, v.asymY, v.azimuthRad);
		lists.contact.tint.push(v.tint[0] * 0.72, v.tint[1] * 0.78, v.tint[2] * 0.66);
		if (!palm && v.understory) understoryCount += 1;
		crowns.push({ e: c.e, n: c.n, heightM: height });
	}
	const makeSet = (list: typeof lists.broad, template: SharedTemplateGeometry): SharedInstancedSet => {
		const instances = {
			i_root: new Float32Array(list.root),
			i_dims: new Float32Array(list.dims),
			i_var: new Float32Array(list.var),
			i_tint: new Float32Array(list.tint),
			i_rect: new Float32Array(list.rect),
		};
		const instanceCount = list.root.length / 2;
		const bytes = template.bytes + Object.values(instances).reduce((s, a) => s + a.byteLength, 0);
		return { template, instances, itemSize: FOLIAGE_INSTANCE_ITEM_SIZE, instanceCount, triangles: template.triangles * instanceCount, bytes };
	};
	const broadleaf = makeSet(lists.broad, buildBroadleafTemplate());
	const palm = makeSet(lists.palm, buildPalmTemplate());
	const contactTemplate = buildBasicContactTemplate();
	const contactInstances = {
		i_root: new Float32Array(lists.contact.root),
		i_contact: new Float32Array(lists.contact.contact),
		i_tint: new Float32Array(lists.contact.tint),
	};
	const contactCount = lists.contact.root.length / 2;
	const contactBytes = contactTemplate.bytes + Object.values(contactInstances).reduce((s, a) => s + a.byteLength, 0);
	const contact = {
		template: contactTemplate,
		instances: contactInstances,
		itemSize: CONTACT_INSTANCE_ITEM_SIZE,
		instanceCount: contactCount,
		triangles: contactTemplate.triangles * contactCount,
		bytes: contactBytes,
	};
	return {
		broadleaf,
		palm,
		contact,
		trees: chosen.length,
		broadleafCount: broadleaf.instanceCount,
		palmCount: palm.instanceCount,
		understoryCount,
		triangles: broadleaf.triangles + palm.triangles + contact.triangles,
		bytes: broadleaf.bytes + palm.bytes + contact.bytes,
		crowns,
	};
}
