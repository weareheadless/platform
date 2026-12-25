/**
 * P06d native A preview: MapLibre custom WebGL layers that reuse the P06a CPU mesh, the P06b
 * derived material kit and the existing canopy tree archive. Two independently selectable
 * layers:
 *
 *  - architecture: the frozen seam block's P06a mesh, textured/lit with the P06b light contract,
 *    batched into two sheet draws (facade sheet + roof sheet incl. roof props). Day surfaces hide
 *    at night and ownership returns to the native style walls/windows.
 *  - foliage: instanced cutout crowns built from the existing tree archive prefix thinning, with
 *    alpha-tested silhouettes, depth writes, broadleaf clusters, palms and understory, plus a soft
 *    contact pass. Wind uses the existing ambient clock (frozen when motion is off).
 *
 * No Three.js, no second canvas/camera/loop, no production fixture constants; the dev-only block
 * fixture is fetched from the local preview route and the module is dynamically imported only
 * when `?world=...` is on.
 */
import { isAbortedFetch } from "../abort.ts";
import { buildWorldMesh } from "./mesh.ts";
import { planMaterial, lightContractFor, ANISOTROPY_CAP, type LightContract } from "./materials.ts";
import { WORLD_KIT, WORLD_KIT_ENTRIES } from "./kit-manifest.ts";
import { lngLatToMercator } from "../skysea.mjs";
import { treeVariationFor, type TreeVariation } from "./foliage.ts";
import { treesPerTile, treeFade, frustumPlanes, boxInFrustum, MAX_INSTANCES } from "../trees-layer.mjs";
import { nativeOwnershipKeys, type KitTier, type OwnershipKey } from "./diagnostics.ts";
import {
	createLodController,
	createResidencyManager,
	createRevisionFence,
	projectPointsExtent,
	boundsCornersENU,
	textureResourceSpec,
	geometryResourceSpec,
	foliageOwnerFor,
	capsForTier,
	LOD_THRESHOLDS,
	DRAW_BUDGET,
	type LodTier,
	type ResourceSpec,
	type ResidencyManager,
	type ViewToken,
} from "./residency.ts";
export { nativeOwnershipFilter, createWorldDiagnostics, planWorldAssets, selectKitTier } from "./diagnostics.ts";
export { createResidencyManager, LOD_THRESHOLDS, CAPS, DRAW_BUDGET } from "./residency.ts";

// Shared immutable resource ledger per kit tier. Keys are immutable content/tier keys, so two
// layers (or a recreated view) requesting the same key share one resource and one loader;
// per-view revision tokens ensure an aborted/removed view never destroys a resource another
// view still references. Context loss invalidates handles without disposing through a dead GL.
const SHARED_RESIDENCY = new Map<string, ResidencyManager>();
let sharedViewSeq = 0;
export function getSharedResidency(tier: string | null | undefined): ResidencyManager {
	const key = tier === "mobile" ? "mobile" : "desktop";
	let mgr = SHARED_RESIDENCY.get(key);
	if (!mgr) {
		mgr = createResidencyManager({ caps: capsForTier(key) });
		SHARED_RESIDENCY.set(key, mgr);
	}
	return mgr;
}
export function invalidateSharedWorldResidency(nextTier?: string | null): void {
	if (nextTier) {
		const key = nextTier === "mobile" ? "mobile" : "desktop";
		SHARED_RESIDENCY.get(key)?.invalidateContext(false);
		return;
	}
	// Keep each manager object alive so existing layer closures still fence/share against it;
	// invalidateContext clears every entry (dead GL handles are never disposed through).
	for (const mgr of SHARED_RESIDENCY.values()) mgr.invalidateContext(false);
}
export function resetSharedWorldResidency(): void {
	for (const mgr of SHARED_RESIDENCY.values()) {
		try { mgr.disposeAll(); } catch {}
	}
	SHARED_RESIDENCY.clear();
}
function nextViewId(prefix: string): string {
	sharedViewSeq += 1;
	return `${prefix}:${sharedViewSeq}`;
}

const DEG = Math.PI / 180;
const Z14 = 14;
const TILE_N = 1 << Z14;
const EXTENT = 8192;
const RECORD_BYTES = 8;
const EARTH_C = 40075016.68557849; // earth circumference metres, matching trees-layer
const ARCH_STRIDE = 22; // floats: pos3 nrm3 uv2 merc2 rect4 period2 offset2 flags4
const FOLIAGE_STRIDE = 10; // floats: pos3 nrm3 uv2 part bend

function compile(gl: WebGL2RenderingContext, type: number, src: string) {
	const sh = gl.createShader(type)!;
	gl.shaderSource(sh, src);
	gl.compileShader(sh);
	if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
		const log = gl.getShaderInfoLog(sh) || "shader compile failed";
		gl.deleteShader(sh);
		throw new Error(log);
	}
	return sh;
}

function linkProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string) {
	const vs = compile(gl, gl.VERTEX_SHADER, vsSrc);
	const fs = compile(gl, gl.FRAGMENT_SHADER, fsSrc);
	const p = gl.createProgram()!;
	gl.attachShader(p, vs);
	gl.attachShader(p, fs);
	gl.linkProgram(p);
	gl.deleteShader(vs);
	gl.deleteShader(fs);
	if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
		const log = gl.getProgramInfoLog(p) || "program link failed";
		gl.deleteProgram(p);
		throw new Error(log);
	}
	return p;
}

function mul4(a: ArrayLike<number>, b: ArrayLike<number>): Float64Array {
	const out = new Float64Array(16);
	for (let c = 0; c < 4; c += 1) {
		for (let r = 0; r < 4; r += 1) {
			let s = 0;
			for (let k = 0; k < 4; k += 1) s += a[k * 4 + r] * b[c * 4 + k];
			out[c * 4 + r] = s;
		}
	}
	return out;
}

function hexLinear(hex: string | undefined, fallback: [number, number, number]): [number, number, number] {
	if (!hex || !/^#[0-9a-f]{6}$/i.test(hex)) return fallback;
	const n = parseInt(hex.slice(1), 16);
	const conv = (v: number) => {
		const s = v / 255;
		return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
	};
	return [conv((n >> 16) & 255), conv((n >> 8) & 255), conv(n & 255)];
}

// ----------------------------------------------------------------------------- GL assets

type LoadedTexture = {
	texture: WebGLTexture;
	width: number;
	height: number;
	levels: number;
	bytes: number;
	decodedBytes: number;
	files: string[];
};

async function loadKitTexture(
	gl: WebGL2RenderingContext,
	files: any[],
	opts: { wrapS?: number; wrapT?: number; fetchImpl?: (u: string, o?: any) => Promise<any>; signal?: AbortSignal; onAbort?: () => void } = {},
): Promise<LoadedTexture> {
	if (!files?.length) throw new Error("kit sheet has no files");
	const fetchImpl = opts.fetchImpl ?? ((u: string, o?: any) => fetch(u, o));
	const signal = opts.signal;
	const bitmaps: any[] = [];
	const names: string[] = [];
	let bytes = 0;
	let decodedBytes = 0;
	let width = 0;
	let height = 0;
	const checkAbort = () => {
		if (signal?.aborted) {
			try { opts.onAbort?.(); } catch {}
			const err: any = new Error("aborted");
			err.name = "AbortError";
			throw err;
		}
	};
	try {
		// Fetch/decode every level before touching GL: MapLibre keeps rendering while these await,
		// so any bind/upload spanning an await would write into whichever texture it bound.
		for (let level = 0; level < files.length; level += 1) {
			checkAbort();
			const f = files[level];
			const res = await fetchImpl(f.url, { signal });
			checkAbort();
			if (!res.ok) throw new Error(`${f.file}: HTTP ${res.status}`);
			const blob = await res.blob();
			checkAbort();
			bytes += blob.size;
			let bitmap: any;
			if (typeof createImageBitmap === "function") {
				try {
					bitmap = await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
				} catch {
					bitmap = await createImageBitmap(blob, { premultiplyAlpha: "none" });
				}
			} else {
				throw new Error("createImageBitmap unavailable");
			}
			checkAbort();
			const w = bitmap.width || 0;
			const h = bitmap.height || 0;
			if (level === 0) {
				width = w;
				height = h;
			}
			decodedBytes += w * h * 4;
			names.push(f.file);
			bitmaps.push(bitmap);
		}
		checkAbort();
	} catch (error) {
		if (signal?.aborted) {
			try { opts.onAbort?.(); } catch {}
			for (const bitmap of bitmaps) try { bitmap?.close?.(); } catch {}
			const aborted: any = new Error("aborted");
			aborted.name = "AbortError";
			throw aborted;
		}
		for (const bitmap of bitmaps) try { bitmap?.close?.(); } catch {}
		throw error;
	}
	const tex = gl.createTexture()!;
	const prevActive = gl.getParameter(gl.ACTIVE_TEXTURE);
	gl.activeTexture(gl.TEXTURE0);
	const prevBound = gl.getParameter(gl.TEXTURE_BINDING_2D);
	const prevFlip = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL);
	const prevPremul = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL);
	gl.bindTexture(gl.TEXTURE_2D, tex);
	gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
	gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
	try {
		try { gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE); } catch {}
		for (let level = 0; level < bitmaps.length; level += 1) {
			checkAbort();
			gl.texImage2D(gl.TEXTURE_2D, level, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bitmaps[level]);
		}
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL, 0);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, bitmaps.length - 1);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, opts.wrapS ?? gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, opts.wrapT ?? gl.CLAMP_TO_EDGE);
		try {
			const aniso = gl.getExtension("EXT_texture_filter_anisotropic");
			if (aniso) {
				const max = gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 1;
				gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(ANISOTROPY_CAP, max));
			}
		} catch {}
	} catch (error) {
		gl.deleteTexture(tex);
		throw error;
	} finally {
		for (const bitmap of bitmaps) try { bitmap?.close?.(); } catch {}
		gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, prevFlip);
		gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, prevPremul);
		gl.bindTexture(gl.TEXTURE_2D, prevBound);
		gl.activeTexture(prevActive);
	}
	return { texture: tex, width, height, levels: files.length, bytes, decodedBytes, files: names };
}

// ----------------------------------------------------------------------------- architecture geometry

type ArchBatch = { sheet: "facade" | "roof"; vertices: Float32Array; vertexCount: number; triangles: number };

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

const MAT_ROUGH: Record<string, number> = {
	wall: 0.70,
	"slab-edge": 0.75,
	"interior-shadow": 0.90,
	"roof-cap": 0.65,
	parapet: 0.68,
	"roof-prop": 0.70,
};

function enuDerived(fixture: any) {
	const origin = fixture.originLngLat as [number, number];
	const p = fixture.projection ?? {};
	const mPerLon = Number(p.metresPerDegreeLon) || 111320;
	const mPerLat = Number(p.metresPerDegreeLat) || 110574;
	const originMerc = lngLatToMercator(origin[0], origin[1]);
	return {
		originMerc,
		mPerLon,
		mPerLat,
		mercOffset(e: number, n: number): [number, number] {
			const lon = origin[0] + e / mPerLon;
			const lat = origin[1] + n / mPerLat;
			const m = lngLatToMercator(lon, lat);
			return [m[0] - originMerc[0], m[1] - originMerc[1]];
		},
	};
}

function buildArchitectureGeometry(mesh: any, fixture: any, opts: { includeProps?: boolean } = {}): { batches: ArchBatch[]; ownership: ReturnType<typeof nativeOwnershipKeys>; triangles: number; vertices: number; bytes: number } {
	const featMeta = new Map<string, any>(mesh.features.map((f: any) => [f.canonicalId, f]));
	const geo = enuDerived(fixture);
	const lists: Record<"facade" | "roof", number[]> = { facade: [], roof: [] };
	const pushVertex = (sheet: "facade" | "roof", pos: [number, number, number], nrm: [number, number, number], uv: [number, number], plan: any, flags: [number, number, number, number]) => {
		const out = lists[sheet];
		const merc = geo.mercOffset(pos[0], pos[1]);
		out.push(
			pos[0], pos[1], pos[2],
			nrm[0], nrm[1], nrm[2],
			uv[0], uv[1],
			merc[0], merc[1],
			plan.rect.u0, plan.rect.v0, plan.rect.u1, plan.rect.v1,
			plan.periodU, plan.periodV,
			plan.offsetU, plan.offsetV,
			flags[0], flags[1], flags[2], flags[3],
		);
	};
	for (const g of mesh.groups) {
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
	// Roof props: transform the P06a unit-cube instance(s) into the roof sheet batch with their
	// own prop-island plan, so props cost no extra draw call.
	let propCount = 0;
	if (opts.includeProps !== false && mesh.instances?.length) {
		const cube = buildUnitCube();
		const meta = mesh.instanceMeta ?? [];
		for (const group of mesh.instances) {
			const transforms = group.transforms;
			const instCount = Math.floor(transforms.length / 16);
			for (let inst = 0; inst < instCount; inst += 1) {
				const m = transforms.subarray(inst * 16, inst * 16 + 16);
				const im = meta[inst];
				const f = featMeta.get(im?.feature) ?? mesh.features[0];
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
				propCount += 1;
			}
		}
	}
	const batches: ArchBatch[] = [];
	let bytes = 0;
	let vertices = 0;
	for (const sheet of ["facade", "roof"] as const) {
		const arr = lists[sheet];
		if (!arr.length) continue;
		const verticesArr = new Float32Array(arr);
		const vc = verticesArr.length / ARCH_STRIDE;
		batches.push({ sheet, vertices: verticesArr, vertexCount: vc, triangles: Math.floor(vc / 3) });
		bytes += verticesArr.byteLength;
		vertices += vc;
	}
	const totalTriangles = mesh.triangleCount + propCount * 12;
	const ownership = nativeOwnershipKeys(fixture.features);
	return { batches, ownership, triangles: totalTriangles, vertices, bytes };
}

// Massing tier: one simple opaque box per feature envelope, no textures, one draw call. Used
// below 8 projected CSS px; the owner stays single (only the active tier draws).
type MassBatch = { vertices: Float32Array; vertexCount: number; triangles: number; bytes: number };
const MASS_STRIDE = 8; // pos3 nrm3 merc2

function buildMassingGeometry(mesh: any, fixture: any): { batch: MassBatch; triangles: number; vertices: number; bytes: number } {
	const geo = enuDerived(fixture);
	const out: number[] = [];
	const face = (a: number[], b: number[], c: number[], d: number[], nx: number, ny: number, nz: number) => {
		for (const p of [a, b, c, a, c, d]) {
			const merc = geo.mercOffset(p[0], p[1]);
			out.push(p[0], p[1], p[2], nx, ny, nz, merc[0], merc[1]);
		}
	};
	for (const f of mesh.features ?? []) {
		const b = f.bounds;
		if (!b) continue;
		const e0 = b.minE, e1 = b.maxE, n0 = b.minN, n1 = b.maxN, u0 = b.minU, u1 = b.maxU;
		face([e0, n0, u0], [e1, n0, u0], [e1, n0, u1], [e0, n0, u1], 0, -1, 0);
		face([e0, n1, u0], [e0, n1, u1], [e1, n1, u1], [e1, n1, u0], 0, 1, 0);
		face([e0, n0, u0], [e0, n0, u1], [e0, n1, u1], [e0, n1, u0], -1, 0, 0);
		face([e1, n0, u0], [e1, n1, u0], [e1, n1, u1], [e1, n0, u1], 1, 0, 0);
		face([e0, n0, u1], [e1, n0, u1], [e1, n1, u1], [e0, n1, u1], 0, 0, 1);
		// No bottom face: never seen from above and it would be an unnecessary shell.
	}
	const vertices = new Float32Array(out);
	const vertexCount = vertices.length / MASS_STRIDE;
	const batch = { vertices, vertexCount, triangles: Math.floor(vertexCount / 3), bytes: vertices.byteLength };
	return { batch, triangles: batch.triangles, vertices: vertexCount, bytes: batch.bytes };
}

const MASS_VERT = `#version 300 es
precision highp float;
in vec3 a_pos; in vec3 a_nrm; in vec2 a_merc;
uniform mat4 u_matrix;
uniform float u_worldSize;
out vec3 v_nrm;
void main() {
  gl_Position = u_matrix * vec4(a_merc * u_worldSize, a_pos.z, 1.0);
  v_nrm = a_nrm;
}`;

const MASS_FRAG = `#version 300 es
precision highp float;
in vec3 v_nrm;
uniform vec3 u_lightDir;
uniform vec3 u_sunColor;
uniform vec3 u_skyColor;
uniform float u_sunIntensity;
uniform float u_skyFill;
uniform vec3 u_wallColor;
uniform vec3 u_roofColor;
uniform float u_opacity;
out vec4 outColor;
float linearToSrgb1(float x) {
  x = clamp(x, 0.0, 1.0);
  return x <= 0.0031308 ? x * 12.92 : 1.055 * pow(x, 1.0 / 2.4) - 0.055;
}
vec3 linearToSrgb(vec3 c) { return vec3(linearToSrgb1(c.r), linearToSrgb1(c.g), linearToSrgb1(c.b)); }
void main() {
  vec3 n = normalize(v_nrm);
  float nl = max(dot(n, u_lightDir), 0.0);
  float hemi = 0.5 + 0.5 * n.z;
  float skyTerm = max(u_skyFill * hemi * (1.0 - 0.34 + 0.34 * hemi), 0.02);
  vec3 albedo = n.z > 0.5 ? u_roofColor : u_wallColor;
  vec3 col = albedo * (u_sunColor * (u_sunIntensity * nl) + u_skyColor * skyTerm);
  outColor = vec4(linearToSrgb(col), u_opacity);
}`;

const ARCH_VERT = `#version 300 es
precision highp float;
in vec3 a_pos; in vec3 a_nrm; in vec2 a_uv; in vec2 a_merc;
in vec4 a_rect; in vec2 a_period; in vec2 a_offset; in vec4 a_flags;
uniform mat4 u_matrix;
uniform float u_worldSize;
out vec3 v_nrm; out vec3 v_pos; out vec2 v_uv;
out vec4 v_rect; out vec2 v_period; out vec2 v_offset; out vec4 v_flags;
void main() {
  gl_Position = u_matrix * vec4(a_merc * u_worldSize, a_pos.z, 1.0);
  v_nrm = a_nrm; v_pos = a_pos; v_uv = a_uv;
  v_rect = a_rect; v_period = a_period; v_offset = a_offset; v_flags = a_flags;
}`;

const ARCH_FRAG = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec3 v_nrm; in vec3 v_pos; in vec2 v_uv;
in vec4 v_rect; in vec2 v_period; in vec2 v_offset; in vec4 v_flags;
uniform sampler2D u_albedo;
uniform sampler2D u_mask;
uniform vec3 u_camPosENU;
uniform vec3 u_lightDir;
uniform vec3 u_sunColor;
uniform vec3 u_skyColor;
uniform float u_sunIntensity;
uniform float u_skyFill;
uniform float u_contactSun;
uniform float u_contactSky;
uniform float u_opacity;
uniform float u_hiStrength;
uniform float u_hiShininess;
uniform float u_roughFloor;
out vec4 outColor;

vec3 srgbToLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}
float linearToSrgb1(float x) {
  x = clamp(x, 0.0, 1.0);
  return x <= 0.0031308 ? x * 12.92 : 1.055 * pow(x, 1.0 / 2.4) - 0.055;
}
vec3 linearToSrgb(vec3 c) { return vec3(linearToSrgb1(c.r), linearToSrgb1(c.g), linearToSrgb1(c.b)); }

void main() {
  float fu, fv;
  if (v_flags.w > 0.5) {
    fu = fract(v_uv.x);
    fv = fract(v_uv.y);
  } else {
    fu = fract((v_uv.x + v_offset.x * v_period.x) / v_period.x);
    fv = fract((v_uv.y + v_offset.y * v_period.y) / v_period.y);
    if (v_flags.x > 0.5) fv = 1.0 - fv;
  }
  vec2 auv = vec2(mix(v_rect.x, v_rect.z, fu), mix(v_rect.y, v_rect.w, fv));
  vec3 albedoLin = srgbToLinear(texture(u_albedo, auv).rgb);
  float maskMode = floor(v_flags.y + 0.5);
  float sunOcc = 1.0, skyOcc = 1.0;
  if (maskMode > 0.5 && maskMode < 1.5) {
    float om = texture(u_mask, auv).r;
    sunOcc = 1.0 - om * (1.0 - u_contactSun);
    skyOcc = 1.0 - om * (1.0 - u_contactSky);
  } else if (maskMode > 1.5) {
    sunOcc = u_contactSun;
    skyOcc = u_contactSky;
  }
  vec3 n = normalize(v_nrm);
  float nl = max(dot(n, u_lightDir), 0.0);
  float hemi = 0.5 + 0.5 * n.z;
  float skyTerm = max(u_skyFill * hemi * (1.0 - 0.34 + 0.34 * hemi), 0.02);
  vec3 v = normalize(u_camPosENU - v_pos);
  vec3 h = normalize(u_lightDir + v);
  float ndh = max(dot(n, h), 0.0);
  float shin = max(4.0, u_hiShininess / max(u_roughFloor, max(v_flags.z, 0.05)));
  float spec = u_hiStrength * pow(ndh, shin) * u_sunIntensity * nl * sunOcc;
  vec3 col = albedoLin * (u_sunColor * (u_sunIntensity * nl * sunOcc) + u_skyColor * (skyTerm * skyOcc)) + u_sunColor * spec;
  outColor = vec4(linearToSrgb(col), u_opacity);
}`;

// ----------------------------------------------------------------------------- architecture layer

export type NativeArchitectureOptions = any;

export function createNativeArchitectureLayer(options: NativeArchitectureOptions = {}) {
	const opts = Object.assign({
		id: "atlas-world-architecture",
		fixtureUrl: "/atlas-world-preview/block.json",
		tier: "desktop" as KitTier,
		fetchImpl: (u: string, o?: any) => fetch(u, o),
		onReady: null as null | (() => void),
		onError: null as null | ((message: string) => void),
		onFallback: null as null | ((message?: string) => void),
		onOwnershipChange: null as null | ((masked: boolean, keys: OwnershipKey[]) => void),
	}, options || {});
	const kitTier: KitTier = opts.tier === "mobile" ? "mobile" : "desktop";
	const manager: ResidencyManager = opts.residency ?? getSharedResidency(kitTier);
	const viewId: string = opts.viewId ?? nextViewId("arch");
	const state: any = {
		map: null, gl: null, disposed: false, contextLost: false, ready: false, readyNotified: false, failed: false, error: null,
		program: null, massProgram: null, loc: {} as any, massLoc: {} as any,
		fixture: null, mesh: null, cpu: null, fixtureReady: false,
		ownership: { reliable: false, keys: [] as OwnershipKey[], missing: [] as string[] },
		bytes: 0, decodedBytes: 0, textureFiles: [] as string[], geometryBytes: 0,
		celestial: { azimuthDeg: 180, elevationDeg: 60, source: "sun" as const, sunElevationDeg: 60 },
		lightOpts: {} as any,
		ownershipMasked: false,
		viewToken: null as ViewToken | null, controller: null as AbortController | null, generation: 0,
		contextRestoreCount: 0, onAddCount: 0, onRemoveCount: 0,
		lod: createLodController(),
		residentTiers: new Set<LodTier>(),
		failedTiers: new Map<LodTier, string>(),
		requestedTiers: new Set<LodTier>(),
		resourceValues: new Map<string, any>(),
		requestInFlight: new Set<string>(),
		tierLogs: [] as any[],
		transitions: [] as any[],
		activeKeys: [] as string[],
		owners: [] as any[],
		lastProjection: null as any,
		stats: {
			draws: 0, triangles: 0, vertices: 0, frames: 0, glError: null as any, dayVisible: false, opacity: 0, masked: false,
			activeTier: null as LodTier | null, projectedExtentPx: 0, resourceRequests: 0, cancelledUploads: 0,
			contextRestoreCount: 0, drawBudget: DRAW_BUDGET, fallback: false, contextLost: false,
			onAddCount: 0, onRemoveCount: 0,
		},
	};

	function lightNow(): LightContract {
		return lightContractFor(state.celestial ?? {}, state.lightOpts || {});
	}
	function logTier(type: string, detail?: any) {
		state.tierLogs.push({ type, detail, at: Date.now() });
		if (state.tierLogs.length > 96) state.tierLogs.shift();
	}
	function notifyOwnership(masked: boolean) {
		if (state.ownershipMasked === masked) return;
		state.ownershipMasked = masked;
		state.stats.masked = masked;
		try { opts.onOwnershipChange?.(masked, state.ownership.keys); } catch {}
	}

	function blockKey() {
		return String(state.fixture?.blockKey ?? state.fixture?.fixtureId ?? "block");
	}
	function kitVersion() {
		return String(state.fixture?.kitVersion ?? "kit");
	}
	function textureKey(family: string, group: string) {
		return `texture:${family}:${group}:${WORLD_KIT.hash12}:${kitTier}`;
	}
	function geometryKey(tier: LodTier) {
		return `geometry:architecture:${tier}:${blockKey()}:${kitVersion()}:${kitTier}`;
	}
	function kitFiles(family: string, group: string) {
		const files = WORLD_KIT_ENTRIES[family]?.files?.[group];
		return Array.isArray(files) ? files : Array.isArray(files?.[kitTier]) ? files[kitTier] : [];
	}
	function kitTextureSpec(family: string, group: string): ResourceSpec {
		const files = kitFiles(family, group);
		const dims = Array.isArray(files[0]?.dimensions) ? files[0].dimensions : [1024, 1024];
		const transferBytes = files.reduce((s: number, f: any) => s + (Number(f.bytes) || 0), 0);
		const spec = textureResourceSpec({
			key: textureKey(family, group),
			width: Number(dims[0]) || 1024,
			height: Number(dims[1]) || 1024,
			levels: files.length,
			slices: 1,
			transferBytes,
			detail: undefined,
			description: `${family}:${group}:${kitTier}`,
			dispose: (value: any) => {
				try { if (value?.texture) state.gl?.deleteTexture(value.texture); } catch {}
			},
		});
		return spec;
	}
	function tierSpecs(tier: LodTier): ResourceSpec[] {
		if (!state.cpu) return [];
		if (tier === "massing") {
			return [geometryResourceSpec({
				key: geometryKey("massing"),
				bytes: state.cpu.massing.batch.bytes,
				stagingBytes: state.cpu.massing.batch.bytes,
				detail: "massing",
				description: "massing boxes",
				dispose: (value: any) => {
					try { state.gl?.deleteBuffer(value?.vbo); state.gl?.deleteVertexArray(value?.vao); } catch {}
				},
			})];
		}
		const geo = tier === "relief" ? state.cpu.relief : state.cpu.material;
		return [
			kitTextureSpec("facade-modular", "albedo"),
			kitTextureSpec("facade-modular", "mask"),
			{ ...kitTextureSpec("roofscape-modular", "albedo"), key: textureKey("roofscape-modular", "albedo") },
			geometryResourceSpec({
				key: geometryKey(tier),
				bytes: geo.bytes,
				stagingBytes: geo.bytes,
				detail: tier,
				description: `architecture textured batches (${tier})`,
				dispose: (value: any) => {
					try {
						for (const b of value?.batches ?? []) { state.gl?.deleteBuffer(b.vbo); state.gl?.deleteVertexArray(b.vao); }
					} catch {}
				},
			}),
		];
	}
	function resourceKeysForTier(tier: LodTier | null): string[] {
		if (!tier) return [];
		if (tier === "massing") return [geometryKey("massing")];
		const keys = [textureKey("facade-modular", "albedo"), textureKey("facade-modular", "mask"), textureKey("roofscape-modular", "albedo"), geometryKey(tier)];
		return keys;
	}

	function linkPrograms(gl: WebGL2RenderingContext) {
		if (state.program && state.massProgram) return;
		if (!state.program) {
			state.program = linkProgram(gl, ARCH_VERT, ARCH_FRAG);
			const loc: any = {};
			for (const name of ["a_pos", "a_nrm", "a_uv", "a_merc", "a_rect", "a_period", "a_offset", "a_flags"]) loc[name] = gl.getAttribLocation(state.program, name);
			for (const name of ["u_matrix", "u_worldSize", "u_albedo", "u_mask", "u_camPosENU", "u_lightDir", "u_sunColor", "u_skyColor", "u_sunIntensity", "u_skyFill", "u_contactSun", "u_contactSky", "u_opacity", "u_hiStrength", "u_hiShininess", "u_roughFloor"]) loc[name] = gl.getUniformLocation(state.program, name);
			state.loc = loc;
		}
		if (!state.massProgram) {
			state.massProgram = linkProgram(gl, MASS_VERT, MASS_FRAG);
			const mloc: any = {};
			for (const name of ["a_pos", "a_nrm", "a_merc"]) mloc[name] = gl.getAttribLocation(state.massProgram, name);
			for (const name of ["u_matrix", "u_worldSize", "u_lightDir", "u_sunColor", "u_skyColor", "u_sunIntensity", "u_skyFill", "u_wallColor", "u_roofColor", "u_opacity"]) mloc[name] = gl.getUniformLocation(state.massProgram, name);
			state.massLoc = mloc;
		}
	}

	function makeArchBatches(gl: WebGL2RenderingContext, geo: any) {
		const loc = state.loc;
		const created: any[] = [];
		try {
			for (const b of geo.batches) {
				const vbo = gl.createBuffer();
				gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
				gl.bufferData(gl.ARRAY_BUFFER, b.vertices, gl.STATIC_DRAW);
				const vao = gl.createVertexArray();
				gl.bindVertexArray(vao);
				const stride = ARCH_STRIDE * 4;
				const bind = (name: string, size: number, offset: number) => {
					const l = loc[name];
					if (l < 0) return;
					gl.enableVertexAttribArray(l);
					gl.vertexAttribPointer(l, size, gl.FLOAT, false, stride, offset);
				};
				bind("a_pos", 3, 0); bind("a_nrm", 3, 12); bind("a_uv", 2, 24); bind("a_merc", 2, 32);
				bind("a_rect", 4, 40); bind("a_period", 2, 56); bind("a_offset", 2, 64); bind("a_flags", 4, 72);
				gl.bindVertexArray(null);
				created.push({ sheet: b.sheet, vbo, vao, vertexCount: b.vertexCount, triangles: b.triangles });
			}
			return { batches: created, bytes: geo.bytes, triangles: geo.triangles, vertices: geo.vertices };
		} catch (error) {
			for (const b of created) { try { gl.deleteBuffer(b.vbo); gl.deleteVertexArray(b.vao); } catch {} }
			throw error;
		}
	}

	function makeMassBatch(gl: WebGL2RenderingContext, mass: any) {
		const vbo = gl.createBuffer();
		gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
		gl.bufferData(gl.ARRAY_BUFFER, mass.batch.vertices, gl.STATIC_DRAW);
		const vao = gl.createVertexArray();
		gl.bindVertexArray(vao);
		const loc = state.massLoc;
		const stride = MASS_STRIDE * 4;
		const bind = (name: string, size: number, offset: number) => {
			const l = loc[name];
			if (l === undefined || l < 0) return;
			gl.enableVertexAttribArray(l);
			gl.vertexAttribPointer(l, size, gl.FLOAT, false, stride, offset);
		};
		bind("a_pos", 3, 0); bind("a_nrm", 3, 12); bind("a_merc", 2, 24);
		gl.bindVertexArray(null);
		return { vbo, vao, vertexCount: mass.batch.vertexCount, triangles: mass.batch.triangles, bytes: mass.batch.bytes };
	}

	function loaderFor(spec: ResourceSpec, tier: LodTier) {
		const gl = state.gl;
		const signal = state.controller?.signal;
		return async () => {
			if (state.disposed || state.contextLost || signal?.aborted) {
				const e: any = new Error("aborted"); e.name = "AbortError"; throw e;
			}
			if (spec.kind === "texture") {
				const family = spec.key.includes("facade-modular") ? "facade-modular" : "roofscape-modular";
				const group = spec.key.includes(":mask:") ? "mask" : "albedo";
				const tex = await loadKitTexture(gl, kitFiles(family, group), {
					fetchImpl: opts.fetchImpl,
					signal,
					onAbort: () => { state.stats.cancelledUploads += 1; },
				});
				if (state.disposed || state.contextLost || signal?.aborted || state.generation !== currentGen) {
					try { state.gl?.deleteTexture(tex.texture); } catch {}
					state.stats.cancelledUploads += 1;
					const e: any = new Error("aborted after decode"); e.name = "AbortError"; throw e;
				}
				return tex;
			}
			if (spec.key === geometryKey("massing")) {
				return makeMassBatch(gl, state.cpu.massing);
			}
			const geo = tier === "relief" ? state.cpu.relief : state.cpu.material;
			return makeArchBatches(gl, geo);
		};
	}
	let currentGen = 0;

	async function ensureTierResources(tier: LodTier) {
		const token = state.viewToken;
		if (!token || state.disposed || state.failed || state.contextLost) return;
		if (state.requestedTiers.has(tier)) return;
		state.requestedTiers.add(tier);
		const tiers = { massing: tierSpecs("massing"), material: tierSpecs("material"), relief: tierSpecs("relief") };
		const admission = manager.admitTierResources(token, {
			requestedTier: tier,
			tiers,
			visibleKeys: resourceKeysForTier(state.lod.snapshot().activeTier),
			// Measured P06b/P06d trade-off: desktop facade+roof forward transfer is 1,077,614 B vs the
			// 1 MiB proposed ceiling (recorded, not hidden); mobile 512 KiB is enforced strictly.
			allowFirstVisibleOverflow: kitTier === "desktop",
		});
		if (!admission.ok) {
			logTier("admission-rejected", { requested: tier, reason: admission.reason, logs: admission.logs.slice(-4) });
			state.stats.resourceRequests += 1;
			state.requestedTiers.delete(tier);
			state.failedTiers.set(tier, String(admission.reason ?? "admission rejected"));
			state.lod.markFailed(tier, String(admission.reason ?? "admission rejected"));
			if (tier === "massing") fail(`resource caps: ${admission.reason}`);
			state.map?.triggerRepaint?.();
			return;
		}
		const chosen = admission.tier as LodTier;
		if (chosen !== tier) {
			logTier("lowered-detail", { requested: tier, chosen, reason: admission.reason, rejected: admission.rejected });
			state.failedTiers.set(tier, String(admission.reason ?? "lowered detail"));
			state.lod.markFailed(tier, String(admission.reason ?? "lowered detail"));
		}
		const specs = tiers[chosen];
		if (!specs?.length) { state.requestedTiers.delete(tier); return; }
		const genAtStart = state.generation;
		state.stats.resourceRequests += specs.length;
		const results = await Promise.all(specs.map((spec) => {
			state.requestInFlight.add(spec.key);
			return manager.request(token, spec, loaderFor(spec, chosen), { visible: true, allowFirstVisibleOverflow: kitTier === "desktop" }).finally(() => state.requestInFlight.delete(spec.key));
		}));
		state.requestedTiers.delete(tier);
		if (state.disposed || state.contextLost || !manager.isCurrent(token) || state.generation !== genAtStart) {
			if (state.stats.cancelledUploads === 0 && results.some((r) => !r.ok && r.status === "stale")) state.stats.cancelledUploads += 1;
			return;
		}
		const failed = results.find((r) => !r.ok);
		if (failed) {
			if (failed.status === "stale") return;
			fail(`${failed.status}: ${failed.reason ?? failed.error ?? "resource request failed"}`);
			return;
		}
		for (let i = 0; i < specs.length; i += 1) {
			state.resourceValues.set(specs[i].key, results[i].value);
			if (specs[i].kind === "texture" && results[i].value) {
				const v = results[i].value;
				state.bytes += Number(v.bytes) || 0;
				state.decodedBytes += Number(v.decodedBytes) || 0;
				state.textureFiles = [...new Set([...state.textureFiles, ...(v.files ?? [])])];
			}
			if (specs[i].kind !== "texture" && results[i].value) state.geometryBytes += Number(results[i].value.bytes) || 0;
		}
		state.residentTiers.add(chosen);
		logTier("resident", { tier: chosen, requested: tier, keys: specs.map((s) => s.key), ledger: manager.ledger().residentBytes });
		state.map?.triggerRepaint?.();
	}

	function fail(message: string) {
		if (state.disposed || state.contextLost) return;
		state.failed = true;
		state.stats.fallback = true;
		state.error = String(message).slice(0, 220);
		console.warn("[atlas] native architecture preview unavailable", state.error);
		notifyOwnership(false);
		try { opts.onError?.(state.error!); } catch {}
		try { opts.onFallback?.(state.error!); } catch {}
		state.map?.triggerRepaint?.();
	}

	async function init() {
		const gl = state.gl;
		const map = state.map;
		const gen = ++state.generation;
		currentGen = gen;
		state.failed = false;
		state.failedTiers.clear();
		state.residentTiers.clear();
		state.requestedTiers.clear();
		state.resourceValues.clear();
		state.bytes = 0; state.decodedBytes = 0; state.textureFiles = []; state.geometryBytes = 0;
		state.ready = false;
		state.readyNotified = false;
		let signal: AbortSignal | undefined;
		try {
			if (state.controller) try { state.controller.abort(); } catch {}
			state.controller = new AbortController();
			state.viewToken = manager.beginView(viewId);
			signal = state.controller.signal;
			const res = await opts.fetchImpl(opts.fixtureUrl, { signal });
			if (state.disposed || state.contextLost || state.generation !== gen) return;
			if (!res.ok) throw new Error(`fixture HTTP ${res.status}`);
			const fixture = await res.json();
			if (state.disposed || state.contextLost || state.generation !== gen) return;
			const mesh = buildWorldMesh(fixture, { expectedKitVersion: fixture.kitVersion, expectedHashes: fixture.contentHashes });
			const massing = buildMassingGeometry(mesh, fixture);
			const material = buildArchitectureGeometry(mesh, fixture, { includeProps: false });
			const relief = buildArchitectureGeometry(mesh, fixture, { includeProps: true });
			linkPrograms(gl);
			state.fixture = fixture;
			state.mesh = mesh;
			state.cpu = { massing, material, relief };
			state.ownership = relief.ownership;
			state.stats.triangles = 0;
			state.stats.vertices = 0;
			state.fixtureReady = true;
			map.triggerRepaint?.();
		} catch (error: any) {
			if (isAbortedFetch(error, signal) || state.disposed || state.contextLost || state.generation !== gen) return;
			fail(String(error?.message ?? error));
		}
	}

	const layer = {
		id: opts.id,
		type: "custom",
		renderingMode: "3d",
		onAdd(map: any, gl: WebGL2RenderingContext) {
			state.map = map;
			state.gl = gl;
			state.disposed = false;
			state.contextLost = false;
			state.onAddCount += 1;
			state.stats.onAddCount = state.onAddCount;
			init();
		},
		render(gl: WebGL2RenderingContext, args: any) {
			const map = state.map;
			if (state.disposed || state.failed || state.contextLost || !state.fixtureReady || !state.cpu) return;
			const light = lightNow();
			const dayVisible = Boolean(light.optionalDaySurfacesVisible && light.optionalDaySurfaceOpacity > 0.001);
			state.stats.dayVisible = dayVisible;
			state.stats.opacity = light.optionalDaySurfaceOpacity;
			const base = args?.modelViewProjectionMatrix;
			const tr: any = map?.transform;
			if (!base || !tr) return;
			const worldSize = Number(tr.worldSize) || 1;
			const origin = state.fixture?.originLngLat ?? [0, 0];
			const originMerc = lngLatToMercator(origin[0], origin[1]);
			const geo = enuDerived(state.fixture);
			// Projected CSS extent from transformed bounds (CSS viewport size, never DPR/zoom alone),
			// clipping near-plane bounds before dividing by W.
			const toWorldPx = (bounds: any) => boundsCornersENU(bounds).map(([e, n, u]) => {
				const dm = geo.mercOffset(e, n);
				return [(originMerc[0] + dm[0]) * worldSize, (originMerc[1] + dm[1]) * worldSize, u] as [number, number, number];
			});
			const viewportCss = { width: Number(tr.width) || 1, height: Number(tr.height) || 1 };
			const blockExtent = projectPointsExtent(toWorldPx(state.mesh.bounds), base, viewportCss);
			const perFeature = (state.mesh.features ?? []).map((f: any) => {
				if (!f.bounds) return { id: f.canonicalId ?? f.featureId, projectedExtentPx: 0, inView: false, clippedNear: false };
				const e = projectPointsExtent(toWorldPx(f.bounds), base, viewportCss);
				return { id: f.canonicalId ?? f.featureId, projectedExtentPx: +e.cssExtent.toFixed(3), inView: e.inView, clippedNear: e.clippedNear };
			});
			// Tier thresholds are per building: use the largest visible feature's projected CSS
			// extent (fall back to the block bounds if the fixture has no per-feature bounds).
			const featureExtents = perFeature.map((f: any) => f.projectedExtentPx).filter((n: number) => Number.isFinite(n));
			const extentPx = featureExtents.length ? Math.max(...featureExtents) : blockExtent.cssExtent;
			state.lastProjection = {
				visible: blockExtent.visible, inView: blockExtent.inView, clippedNear: blockExtent.clippedNear,
				cssWidth: +blockExtent.cssWidth.toFixed(3), cssHeight: +blockExtent.cssHeight.toFixed(3), cssExtent: +blockExtent.cssExtent.toFixed(3),
				blockCssExtent: +blockExtent.cssExtent.toFixed(3),
				perBuildingCssExtent: +extentPx.toFixed(3),
				viewportCss,
			};
			state.stats.projectedExtentPx = +extentPx.toFixed(3);
			const before = state.lod.snapshot();
			const snap = state.lod.update({
				extentPx,
				resident: (t) => state.residentTiers.has(t),
				failed: (t) => state.failedTiers.has(t),
				reason: "render-projection",
			});
			if (snap.activeTier !== before.activeTier) {
				state.transitions.push({ from: before.activeTier, to: snap.activeTier, extentPx: +extentPx.toFixed(3), atFrame: state.stats.frames });
				if (state.transitions.length > 48) state.transitions.shift();
				logTier("switch", { from: before.activeTier, to: snap.activeTier, extentPx: +extentPx.toFixed(3) });
			}
			if (snap.requestedTier && !state.requestedTiers.has(snap.requestedTier) && !state.failedTiers.has(snap.requestedTier)) {
				ensureTierResources(snap.requestedTier);
			}
			const token = state.viewToken;
			if (token) {
				const visibleKeys = [...new Set([...resourceKeysForTier(snap.activeTier), ...resourceKeysForTier(snap.requestedTier)])];
				manager.markVisible(token, visibleKeys);
			}
			const activeTier = snap.activeTier;
			state.stats.activeTier = activeTier;
			state.stats.frames += 1;
			const activeKeys = resourceKeysForTier(activeTier);
			state.activeKeys = activeKeys;
			const valuesReady = activeTier === "massing"
				? state.resourceValues.has(geometryKey("massing"))
				: activeTier ? [textureKey("facade-modular", "albedo"), textureKey("facade-modular", "mask"), textureKey("roofscape-modular", "albedo"), geometryKey(activeTier)].every((k) => state.resourceValues.has(k)) : false;
			const activeValid = Boolean(activeTier && state.residentTiers.has(activeTier) && valuesReady);
			if (activeValid && !state.ready) {
				state.ready = true;
				if (!state.readyNotified) {
					state.readyNotified = true;
					try { opts.onReady?.(); } catch {}
				}
			}
			if (activeValid) notifyOwnership(Boolean(state.stats.dayVisible && state.ownership.reliable));
			else notifyOwnership(false);
			state.owners = perFeature.map((f: any) => ({
				id: f.id,
				tier: activeTier,
				projectedExtentPx: f.projectedExtentPx,
				inView: f.inView,
				resourceKey: activeTier ? geometryKey(activeTier) : null,
				viewRevision: token?.revision ?? null,
			}));
			if (!dayVisible || !activeValid) {
				state.stats.draws = 0;
				state.stats.triangles = 0;
				state.stats.vertices = 0;
				state.stats.glError = null;
				return;
			}
			const s = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, originMerc[0] * worldSize, originMerc[1] * worldSize, 0, 1]);
			const m = mul4(base, s);
			const cp = tr?.cameraPosition ?? [0, 0, 0, 0];
			const metresPerMerc = 2 * Math.PI * 6371008.8 * Math.cos((origin[1] * Math.PI) / 180);
			const eyeLocal = [
				(cp[0] / worldSize - originMerc[0]) * metresPerMerc,
				-(cp[1] / worldSize - originMerc[1]) * metresPerMerc,
				Number(cp[2]) || 0,
			];
			let draws = 0;
			let tris = 0;
			let verts = 0;
			if (activeTier === "massing") {
				const mass: any = state.resourceValues.get(geometryKey("massing"));
				gl.useProgram(state.massProgram);
				gl.enable(gl.DEPTH_TEST);
				gl.depthFunc(gl.LEQUAL);
				gl.depthMask(true);
				gl.disable(gl.CULL_FACE);
				if (light.optionalDaySurfaceOpacity < 0.999) { gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); }
				else gl.disable(gl.BLEND);
				const L = state.massLoc;
				gl.uniformMatrix4fv(L.u_matrix, false, new Float32Array(m));
				gl.uniform1f(L.u_worldSize, worldSize);
				gl.uniform3f(L.u_lightDir, light.sunDirENU[0], light.sunDirENU[1], light.sunDirENU[2]);
				gl.uniform3f(L.u_sunColor, light.sunColorLinear[0], light.sunColorLinear[1], light.sunColorLinear[2]);
				gl.uniform3f(L.u_skyColor, light.skyColorLinear[0], light.skyColorLinear[1], light.skyColorLinear[2]);
				gl.uniform1f(L.u_sunIntensity, light.sunIntensity);
				gl.uniform1f(L.u_skyFill, light.skyFill);
				const wall = hexLinear("#c8b08c", [0.55, 0.42, 0.28]);
				const roof = hexLinear("#d9d9d6", [0.68, 0.68, 0.66]);
				gl.uniform3f(L.u_wallColor, wall[0], wall[1], wall[2]);
				gl.uniform3f(L.u_roofColor, roof[0], roof[1], roof[2]);
				gl.uniform1f(L.u_opacity, light.optionalDaySurfaceOpacity);
				gl.bindVertexArray(mass.vao);
				gl.drawArrays(gl.TRIANGLES, 0, mass.vertexCount);
				draws += 1; tris += mass.triangles; verts += mass.vertexCount;
			} else {
				const facadeAlbedo = state.resourceValues.get(textureKey("facade-modular", "albedo"));
				const facadeMask = state.resourceValues.get(textureKey("facade-modular", "mask"));
				const roofAlbedo = state.resourceValues.get(textureKey("roofscape-modular", "albedo"));
				const geoRes: any = state.resourceValues.get(geometryKey(activeTier!));
				gl.useProgram(state.program);
				gl.enable(gl.DEPTH_TEST);
				gl.depthFunc(gl.LEQUAL);
				gl.depthMask(true);
				gl.disable(gl.CULL_FACE);
				if (light.optionalDaySurfaceOpacity < 0.999) { gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); }
				else gl.disable(gl.BLEND);
				const L = state.loc;
				gl.uniformMatrix4fv(L.u_matrix, false, new Float32Array(m));
				gl.uniform1f(L.u_worldSize, worldSize);
				gl.uniform3f(L.u_camPosENU, eyeLocal[0], eyeLocal[1], eyeLocal[2]);
				gl.uniform3f(L.u_lightDir, light.sunDirENU[0], light.sunDirENU[1], light.sunDirENU[2]);
				gl.uniform3f(L.u_sunColor, light.sunColorLinear[0], light.sunColorLinear[1], light.sunColorLinear[2]);
				gl.uniform3f(L.u_skyColor, light.skyColorLinear[0], light.skyColorLinear[1], light.skyColorLinear[2]);
				gl.uniform1f(L.u_sunIntensity, light.sunIntensity);
				gl.uniform1f(L.u_skyFill, light.skyFill);
				gl.uniform1f(L.u_contactSun, light.contactShade.openingRimOcclusion);
				gl.uniform1f(L.u_contactSky, light.contactShade.recessInteriorAmbient);
				gl.uniform1f(L.u_opacity, light.optionalDaySurfaceOpacity);
				gl.uniform1f(L.u_hiStrength, light.highlight.strength);
				gl.uniform1f(L.u_hiShininess, light.highlight.shininess);
				gl.uniform1f(L.u_roughFloor, light.highlight.roughnessFloor);
				for (const b of geoRes.batches) {
					const facade = b.sheet === "facade";
					gl.activeTexture(gl.TEXTURE0);
					gl.bindTexture(gl.TEXTURE_2D, facade ? facadeAlbedo.texture : roofAlbedo.texture);
					gl.uniform1i(L.u_albedo, 0);
					gl.activeTexture(gl.TEXTURE1);
					gl.bindTexture(gl.TEXTURE_2D, facadeMask.texture);
					gl.uniform1i(L.u_mask, 1);
					gl.bindVertexArray(b.vao);
					gl.drawArrays(gl.TRIANGLES, 0, b.vertexCount);
					draws += 1; tris += b.triangles; verts += b.vertexCount;
				}
			}
			gl.bindVertexArray(null);
			gl.disable(gl.BLEND);
			gl.disable(gl.CULL_FACE);
			gl.enable(gl.DEPTH_TEST);
			gl.depthMask(true);
			state.stats.draws = draws;
			state.stats.triangles = tris;
			state.stats.vertices = verts;
			state.stats.glError = gl.getError();
		},
		setLight(celestial: any, lightOpts: any = {}) {
			state.celestial = celestial || state.celestial;
			state.lightOpts = lightOpts || {};
			state.map?.triggerRepaint?.();
		},
		noteContextLost() {
			state.contextLost = true;
			state.stats.contextLost = true;
			state.ready = false;
			try { state.controller?.abort(); } catch {}
			notifyOwnership(false);
		},
		noteContextRestore() {
			state.contextRestoreCount += 1;
			state.stats.contextRestoreCount = state.contextRestoreCount;
		},
		handleContextLost() {
			if (state.disposed) return;
			state.contextLost = true;
			state.stats.contextLost = true;
			state.ready = false;
			try { state.controller?.abort(); } catch {}
			notifyOwnership(false);
			try { opts.onFallback?.("webgl context lost"); } catch {}
		},
		handleContextRestored() {
			if (state.disposed) return;
			state.contextRestoreCount += 1;
			state.stats.contextRestoreCount = state.contextRestoreCount;
			state.contextLost = false;
			state.stats.contextLost = false;
			state.failed = false;
			state.error = null;
			state.stats.fallback = false;
			state.stats.error = null;
			state.program = null;
			state.massProgram = null;
			state.loc = {};
			state.massLoc = {};
			state.cpu = state.cpu;
			state.residentTiers.clear();
			state.failedTiers.clear();
			state.requestedTiers.clear();
			state.resourceValues.clear();
			state.bytes = 0; state.decodedBytes = 0; state.textureFiles = []; state.geometryBytes = 0;
			state.ready = false;
			state.readyNotified = false;
			state.lod = createLodController();
			state.owners = [];
			try { state.controller?.abort(); } catch {}
			state.controller = new AbortController();
			state.viewToken = manager.beginView(viewId);
			state.generation += 1;
			currentGen = state.generation;
			if (state.gl && state.map) {
				try { linkPrograms(state.gl); state.fixtureReady = Boolean(state.cpu); } catch (error: any) { fail(String(error?.message ?? error)); return; }
			}
			state.map?.triggerRepaint?.();
		},
		getOwnership() {
			return { reliable: Boolean(state.ownership.reliable), keys: state.ownership.keys.map((k: any) => ({ ...k })), missing: [...state.ownership.missing] };
		},
		isReady() { return state.ready; },
		hasFailed() { return state.failed; },
		getStats() {
			const light = state.ready ? lightNow() : null;
			const snap = state.lod.snapshot();
			const tex = (key: string) => {
				const v = state.resourceValues.get(key);
				return v ? { width: v.width, height: v.height, levels: v.levels, bytes: v.bytes } : null;
			};
			const keys = {
				facadeAlbedo: textureKey("facade-modular", "albedo"),
				facadeMask: textureKey("facade-modular", "mask"),
				roofAlbedo: textureKey("roofscape-modular", "albedo"),
			};
			return {
				...state.stats,
				ready: state.ready,
				failed: state.failed,
				error: state.error,
				tier: kitTier,
				batches: state.activeKeys.length,
				textures: {
					facadeAlbedo: tex(keys.facadeAlbedo),
					facadeMask: tex(keys.facadeMask),
					roofAlbedo: tex(keys.roofAlbedo),
				},
				textureFiles: state.textureFiles,
				bytes: state.bytes,
				decodedBytes: state.decodedBytes,
				geometryBytes: state.geometryBytes,
				ownership: { reliable: state.ownership.reliable, keys: state.ownership.keys.length, missing: state.ownership.missing, masked: state.ownershipMasked },
				lod: {
					thresholds: LOD_THRESHOLDS,
					activeTier: snap.activeTier,
					desiredTier: snap.desiredTier,
					requestedTier: snap.requestedTier,
					residentTiers: [...state.residentTiers],
					failedTiers: [...state.failedTiers.entries()],
					extentPx: snap.extentPx,
					projection: state.lastProjection,
					owners: state.owners,
					transitions: state.transitions,
					events: snap.events,
					singleOpaqueOwner: true,
					resourceKeys: state.activeKeys,
					requestsInFlight: [...state.requestInFlight],
					logs: state.tierLogs,
				},
				memory: {
					ledger: manager.ledger(),
					caps: manager.caps,
					drawBudget: DRAW_BUDGET,
					draws: state.stats.draws,
					stagingBytes: manager.ledger().pendingStagingBytes,
				},
				context: {
					contextLost: state.contextLost,
					restoreCount: state.contextRestoreCount,
					generation: state.generation,
					cancelledUploads: state.stats.cancelledUploads,
					viewRevision: state.viewToken?.revision ?? null,
					onAddCount: state.onAddCount,
					onRemoveCount: state.onRemoveCount,
				},
				light: light ? {
					dayElevationDeg: light.dayElevationDeg,
					optionalDaySurfacesVisible: light.optionalDaySurfacesVisible,
					optionalDaySurfaceOpacity: light.optionalDaySurfaceOpacity,
					nativeWindowsVisibility: light.nativeWindowsVisibility,
					nightFactor: light.nightFactor,
					nightDayAlbedoInhibited: light.nightDayAlbedoInhibited,
					doubleShadow: light.doubleShadow,
				} : null,
				gaps: { reliefGeometry: "seam fixture features have openingMode material-only (no reliable floorCount); relief tier adds the validated roof-prop mesh only, no invented recess storeys." },
			};
		},
		onRemove(_map: any, gl: WebGL2RenderingContext) {
			state.disposed = true;
			state.onRemoveCount += 1;
			state.stats.onRemoveCount = state.onRemoveCount;
			state.ready = false;
			try { state.controller?.abort(); } catch {}
			if (state.viewToken) manager.releaseView(state.viewToken);
			state.viewToken = null;
			try { manager.evictInvisibleUnreferenced(manager.ledger().residentBytes); } catch {}
			try { if (state.program) gl.deleteProgram(state.program); } catch {}
			try { if (state.massProgram) gl.deleteProgram(state.massProgram); } catch {}
			state.program = null;
			state.massProgram = null;
			state.resourceValues.clear();
			state.residentTiers.clear();
			notifyOwnership(false);
			try { opts.onOwnershipChange?.(false, state.ownership.keys); } catch {}
		},
	};
	return layer;
}

// ----------------------------------------------------------------------------- foliage templates + shaders

type TemplateData = { vertices: Float32Array; vertexCount: number; triangles: number };

function pushTemplateVertex(out: number[], pos: number[], nrm: number[], uv: number[], part: number, bend: number) {
	out.push(pos[0], pos[1], pos[2], nrm[0], nrm[1], nrm[2], uv[0], uv[1], part, bend);
}

function addQuad(out: number[], center: number[], right: number[], up: number[], part: number, bendBase: number, bendTip: number) {
	const c = center, r = right, u = up;
	const norm = (v: number[]) => {
		const l = Math.hypot(v[0], v[1], v[2]) || 1;
		return [v[0] / l, v[1] / l, v[2] / l];
	};
	// approximate normal from the two basis vectors; the fragment biases it upward for cards
	const cross = [r[1] * u[2] - r[2] * u[1], r[2] * u[0] - r[0] * u[2], r[0] * u[1] - r[1] * u[0]];
	const n = norm(cross);
	const p00 = [c[0] - r[0] - u[0], c[1] - r[1] - u[1], c[2] - r[2] - u[2]];
	const p10 = [c[0] + r[0] - u[0], c[1] + r[1] - u[1], c[2] + r[2] - u[2]];
	const p11 = [c[0] + r[0] + u[0], c[1] + r[1] + u[1], c[2] + r[2] + u[2]];
	const p01 = [c[0] - r[0] + u[0], c[1] - r[1] + u[1], c[2] - r[2] + u[2]];
	const b0 = bendBase, b1 = (bendBase + bendTip) * 0.5, b2 = bendTip;
	pushTemplateVertex(out, p00, n, [0, 0], part, b0);
	pushTemplateVertex(out, p10, n, [1, 0], part, b0);
	pushTemplateVertex(out, p11, n, [1, 1], part, b2);
	pushTemplateVertex(out, p00, n, [0, 0], part, b0);
	pushTemplateVertex(out, p11, n, [1, 1], part, b2);
	pushTemplateVertex(out, p01, n, [0, 1], part, b1);
}

function buildBroadleafTemplate(): TemplateData {
	const out: number[] = [];
	// Irregular cluster of seven world-anchored cards around a broad crown (xy in radius units,
	// z as fraction of archive height). Never camera-facing: each card has its own fixed azimuth
	// and inclination; the instance rotation varies them per crown.
	const cards: [number, number, number, number, number, number][] = [
		[0.0, 0.0, 0.62, 0.0, 0.55, 0.28],
		[0.26, 0.06, 0.58, 0.8, 0.52, 0.32],
		[-0.26, -0.10, 0.64, 2.1, 0.54, 0.26],
		[0.08, 0.30, 0.72, 1.2, 0.48, 0.24],
		[-0.12, -0.32, 0.56, 3.4, 0.50, 0.30],
		[0.28, -0.28, 0.66, 4.2, 0.46, 0.27],
		[-0.24, 0.28, 0.70, 5.2, 0.48, 0.25],
	];
	for (const [cx, cy, cz, az, span, rise] of cards) {
		const ca = Math.cos(az), sa = Math.sin(az);
		const right = [ca * span, sa * span, 0.08 * Math.sin(az * 1.7)];
		const up = [-sa * span * 0.28, ca * span * 0.28, rise];
		// card bottom is lower than center; bend grows toward the top of the crown
		const bendBase = Math.min(0.65, Math.max(0.18, cz - 0.10));
		const bendTip = Math.min(1.0, Math.max(0.45, cz + 0.30));
		addQuad(out, [cx, cy, cz], right, up, 0, bendBase, bendTip);
	}
	// Crossed trunk quads from ground to inside the crown, rooted at z=0.
	const top = 0.50;
	const trunkN = [0, -1, 0];
	addQuad(out, [0, 0, top * 0.5], [1, 0, 0], [0, 0, top * 0.5], 1, 0.0, 0.12);
	// replace normals of the last 6 vertices with a flat trunk normal for lighting
	const vcount = out.length / FOLIAGE_STRIDE;
	for (let i = vcount - 6; i < vcount; i += 1) {
		out[i * FOLIAGE_STRIDE + 3] = trunkN[0];
		out[i * FOLIAGE_STRIDE + 4] = trunkN[1];
		out[i * FOLIAGE_STRIDE + 5] = trunkN[2];
	}
	addQuad(out, [0, 0, top * 0.5], [0, 1, 0], [0, 0, top * 0.5], 1, 0.0, 0.12);
	const verts = new Float32Array(out);
	return { vertices: verts, vertexCount: verts.length / FOLIAGE_STRIDE, triangles: Math.floor(verts.length / FOLIAGE_STRIDE / 3) };
}

function buildPalmTemplate(): TemplateData {
	const out: number[] = [];
	// Slender trunk: crossed tapered quads from z=0 to 0.86 of height, rooted at ground.
	const trunkTop = 0.86;
	addQuad(out, [0, 0, trunkTop * 0.5], [0.7, 0, 0], [0, 0, trunkTop * 0.5], 1, 0.0, 0.10);
	addQuad(out, [0, 0, trunkTop * 0.5], [0, 0.7, 0], [0, 0, trunkTop * 0.5], 1, 0.0, 0.10);
	for (let i = 0; i < 12; i += 1) {
		out[i * FOLIAGE_STRIDE + 3] = i % 2 ? 1 : 0;
		out[i * FOLIAGE_STRIDE + 4] = i % 2 ? 0 : -1;
		out[i * FOLIAGE_STRIDE + 5] = 0;
	}
	// Seven tapered fronds at different azimuths and inclinations, two tapered quad segments each.
	const fronds = 7;
	for (let f = 0; f < fronds; f += 1) {
		const az = (f / fronds) * Math.PI * 2 + (f % 2) * 0.34;
		const ca = Math.cos(az), sa = Math.sin(az);
		const incl = 0.62 + 0.22 * Math.sin(f * 1.9 + 0.4); // varied inclination
		const base = [0, 0, trunkTop];
		const mid = [ca * 0.52, sa * 0.52, trunkTop + incl * 0.34];
		const tip = [ca * 1.02, sa * 1.02, trunkTop - 0.12 + incl * 0.24];
		const perp = [-sa, ca];
		const widthBase = 0.12, widthMid = 0.36, widthTip = 0.06;
		const addSeg = (a: number[], b: number[], wa: number, wb: number, bendA: number, bendB: number) => {
			const a0 = [a[0] - perp[0] * wa, a[1] - perp[1] * wa, a[2]];
			const a1 = [a[0] + perp[0] * wa, a[1] + perp[1] * wa, a[2]];
			const b0 = [b[0] - perp[0] * wb, b[1] - perp[1] * wb, b[2]];
			const b1 = [b[0] + perp[0] * wb, b[1] + perp[1] * wb, b[2]];
			// normal is mostly up for frond lighting
			const n = [ca * 0.25, sa * 0.25, 0.94];
			const tl = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 1, 1, 1, 0, 1];
			const push = (p: number[], u: number, v: number, bend: number) => pushTemplateVertex(out, p, n, [u, v], 0, bend);
			push(a0, 0, 0.15, bendA); push(a1, 0, 0.85, bendA); push(b1, 1, 0.85, bendB);
			push(a0, 0, 0.15, bendA); push(b1, 1, 0.85, bendB); push(b0, 1, 0.15, bendB);
			void tl;
		};
		addSeg(base, mid, widthBase, widthMid, 0.25, 0.62);
		addSeg(mid, tip, widthMid, widthTip, 0.62, 1.0);
	}
	const verts = new Float32Array(out);
	return { vertices: verts, vertexCount: verts.length / FOLIAGE_STRIDE, triangles: Math.floor(verts.length / FOLIAGE_STRIDE / 3) };
}

function buildContactTemplate(): TemplateData {
	const out: number[] = [];
	const push = (x: number, y: number, u: number, v: number) => {
		out.push(x, y, 0, 0, 0, 1, u, v, 2, 0);
	};
	push(-1, -1, -1, -1); push(1, -1, 1, -1); push(1, 1, 1, 1);
	push(-1, -1, -1, -1); push(1, 1, 1, 1); push(-1, 1, -1, 1);
	const verts = new Float32Array(out);
	return { vertices: verts, vertexCount: verts.length / FOLIAGE_STRIDE, triangles: Math.floor(verts.length / FOLIAGE_STRIDE / 3) };
}

const FOLIAGE_VERT = `#version 300 es
precision highp float;
in vec3 a_pos; in vec3 a_nrm; in vec2 a_uv; in float a_part; in float a_bend;
in vec2 a_delta; in uvec4 a_hrs;
uniform mat4 u_matrix;
uniform float u_pxPerUnit;
uniform float u_pxPerMetre;
uniform float u_fade;
uniform float u_time;
out vec3 v_nrm; out vec2 v_uv; out float v_part; out float v_seed; out float v_cell; out float v_local;

float hashSeed(float s) { return fract(sin(s * 12.9898 + 4.1414) * 43758.5453); }

void main() {
  float h = float(a_hrs.x) * 0.1;
  float r = max(0.45, float(a_hrs.y) * 0.1);
  float seed = float(a_hrs.z) / 255.0;
  float cell = float(a_hrs.w);
  float h1 = hashSeed(seed * 71.3 + cell * 3.1 + 1.7);
  float h2 = hashSeed(seed * 37.7 + cell * 9.3 + 4.2);
  float h3 = hashSeed(seed * 13.9 + cell * 5.7 + 8.6);
  float ang = seed * 6.2831853 + cell * 1.71;
  float ca = cos(ang), sa = sin(ang);
  float scale = mix(0.86, 1.10, h1);
  float asymX = mix(0.82, 1.18, h2);
  float asymY = mix(0.82, 1.18, h3);
  float palm = (cell > 3.5 && cell < 4.5) || cell > 5.5 ? 1.0 : 0.0;
  float under = (palm < 0.5 && h < 5.5) ? 1.0 : 0.0;
  float crownScale = scale * mix(1.0, 0.84, under);
  float trunkR = clamp(0.07 * h, 0.18, 0.55);
  vec2 lxy = vec2(ca * a_pos.x - sa * a_pos.y, sa * a_pos.x + ca * a_pos.y);
  vec2 nxy = vec2(ca * a_nrm.x - sa * a_nrm.y, sa * a_nrm.x + ca * a_nrm.y);
  vec3 p;
  vec3 n;
  if (a_part > 0.5) {
    // trunk: rooted at z=0, slender, tiny top sway only
    p = vec3(lxy * trunkR * (palm > 0.5 ? 0.72 : 1.0), a_pos.z * h);
    n = normalize(vec3(nxy.x, nxy.y, 0.15));
    v_local = 0.0;
  } else {
    float heightScale = mix(0.90, 1.04, h3);
    p = vec3(lxy.x * r * crownScale * asymX, lxy.y * r * crownScale * asymY, a_pos.z * h * heightScale);
    n = normalize(vec3(nxy.x * 0.38, nxy.y * 0.38, max(0.45, a_nrm.z)));
    v_local = clamp(a_pos.z, 0.0, 1.0);
  }
  vec2 worldM = a_delta * (u_pxPerUnit / u_pxPerMetre) + p.xy;
  float gust = sin(u_time * 0.55 + worldM.x * 0.011 + worldM.y * 0.006);
  float rustle = sin(u_time * 1.9 + worldM.x * 0.05 - worldM.y * 0.03 + seed * 6.2831853 + cell * 1.3);
  float wind = 0.62 * gust + 0.38 * rustle;
  float amp = min(1.35, max(0.55, h / 15.0)) * mix(1.0, 1.15, palm);
  float bend = a_bend * (a_part > 0.5 ? 1.0 : 1.0);
  p.x += wind * 0.105 * h * amp * bend;
  p.z += -abs(wind) * 0.012 * h * amp * bend;
  float fs = mix(0.72, 1.0, clamp(u_fade, 0.0, 1.0));
  p *= fs;
  v_nrm = normalize(n);
  v_uv = a_uv;
  v_part = a_part;
  v_seed = seed;
  v_cell = cell;
  vec2 worldPx = a_delta * u_pxPerUnit + p.xy * u_pxPerMetre;
  gl_Position = u_matrix * vec4(worldPx, p.z, 1.0);
}`;

const FOLIAGE_FRAG = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec3 v_nrm; in vec2 v_uv; in float v_part; in float v_seed; in float v_cell; in float v_local;
uniform sampler2D u_canopy;
uniform vec3 u_lightDir;
uniform vec3 u_sunColor;
uniform vec3 u_skyColor;
uniform float u_sunIntensity;
uniform float u_skyFill;
uniform vec3 u_trunkColor;
out vec4 outColor;

vec3 srgbToLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}
float linearToSrgb1(float x) {
  x = clamp(x, 0.0, 1.0);
  return x <= 0.0031308 ? x * 12.92 : 1.055 * pow(x, 1.0 / 2.4) - 0.055;
}
vec3 linearToSrgb(vec3 c) { return vec3(linearToSrgb1(c.r), linearToSrgb1(c.g), linearToSrgb1(c.b)); }

vec2 islandRect(float cell) {
  float col = mod(cell, 4.0);
  float row = floor(cell / 4.0);
  float cw = 0.25;
  float ch = 0.25;
  return vec2((col + 0.0625) * cw, (row + 0.125) * ch);
}

void main() {
  vec3 albedoLin;
  if (v_part > 0.5) {
    albedoLin = u_trunkColor;
  } else {
    vec2 base = islandRect(v_cell);
    vec2 sz = vec2((0.9375 - 0.0625) * 0.25, (0.875 - 0.125) * 0.25);
    float flipX = step(0.5, fract(sin((v_seed + v_cell * 0.17) * 91.7) * 43758.5453));
    float flipY = step(0.5, fract(sin((v_seed + v_cell * 0.31) * 37.1) * 24634.6345));
    vec2 uv = vec2(mix(v_uv.x, 1.0 - v_uv.x, flipX), mix(v_uv.y, 1.0 - v_uv.y, flipY));
    vec4 tex = texture(u_canopy, base + uv * sz);
    if (tex.a < 0.46) discard;
    albedoLin = srgbToLinear(tex.rgb);
    float tintR = 0.94 + 0.10 * fract(sin((v_seed + v_cell * 1.1) * 13.1) * 15731.743);
    float tintG = 0.96 + 0.08 * fract(sin((v_seed + v_cell * 2.3) * 29.3) * 43758.545);
    float tintB = 0.92 + 0.10 * fract(sin((v_seed + v_cell * 3.7) * 7.7) * 24411.113);
    albedoLin *= vec3(tintR, tintG, tintB);
  }
  vec3 n = normalize(v_nrm);
  float nl = max(dot(n, u_lightDir), 0.0);
  float hemi = 0.5 + 0.5 * n.z;
  float skyTerm = max(u_skyFill * hemi * (1.0 - 0.34 + 0.34 * hemi), 0.025);
  vec3 col = albedoLin * (u_sunColor * (u_sunIntensity * nl) + u_skyColor * skyTerm);
  // Contain the crown under-cover slightly darker, like the P06b wall/recess contact shade.
  if (v_part < 0.5) col *= mix(0.72, 1.0, smoothstep(0.0, 0.55, v_local));
  outColor = vec4(linearToSrgb(col), 1.0);
}`;

const CONTACT_VERT = `#version 300 es
precision highp float;
in vec3 a_pos; in vec3 a_nrm; in vec2 a_uv; in float a_part; in float a_bend;
in vec2 a_delta; in uvec4 a_hrs;
uniform mat4 u_matrix;
uniform float u_pxPerUnit;
uniform float u_pxPerMetre;
uniform float u_fade;
out vec2 v_uv;
void main() {
  float h = float(a_hrs.x) * 0.1;
  float r = max(0.45, float(a_hrs.y) * 0.1);
  float seed = float(a_hrs.z) / 255.0;
  float cell = float(a_hrs.w);
  float ang = seed * 6.2831853 + cell * 1.71;
  float ca = cos(ang), sa = sin(ang);
  vec2 lxy = vec2(ca * a_pos.x - sa * a_pos.y, sa * a_pos.x + ca * a_pos.y);
  float scale = mix(0.86, 1.10, fract(sin(seed * 71.3 + cell * 3.1 + 1.7) * 43758.5453));
  vec2 p = lxy * r * 1.85 * scale * mix(0.72, 1.0, clamp(u_fade, 0.0, 1.0));
  vec2 worldPx = a_delta * u_pxPerUnit + p * u_pxPerMetre;
  gl_Position = u_matrix * vec4(worldPx, 0.06, 1.0);
  gl_Position.z -= 0.00012 * gl_Position.w;
  v_uv = a_uv;
}`;

const CONTACT_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform vec3 u_contactColor;
uniform float u_contactAlpha;
out vec4 outColor;
void main() {
  float d = length(v_uv);
  float a = u_contactAlpha * (1.0 - smoothstep(0.16, 1.0, d));
  if (a < 0.004) discard;
  outColor = vec4(u_contactColor, a);
}`;

function buildFamilyTemplates() {
	const broad = buildBroadleafTemplate();
	const palm = buildPalmTemplate();
	const contact = buildContactTemplate();
	return { broad, palm, contact };
}

const CONTACT_ALPHA = 0.24;

export type NativeFoliageOptions = any;

export function createNativeFoliageLayer(options: NativeFoliageOptions = {}) {
	const opts = Object.assign({
		id: "atlas-world-foliage",
		binUrl: "/atlas-map/a462a1a40b5c/trees.bin",
		indexUrl: "/atlas-map/a462a1a40b5c/trees.index.json",
		tier: "desktop" as KitTier,
		maxInstances: Math.min(MAX_INSTANCES, 12000),
		time: undefined as undefined | (() => number),
		fetchImpl: (u: string, o?: any) => fetch(u, o),
		residency: null as ResidencyManager | null,
		viewId: null as string | null,
		onReady: null as null | (() => void),
		onError: null as null | ((message: string) => void),
		onFallback: null as null | (() => void),
		onOwnerChange: null as null | ((owner: "coarse" | "native" | "none", fade: number) => void),
	}, options || {});
	const kitTier: KitTier = opts.tier === "mobile" ? "mobile" : "desktop";
	const manager: ResidencyManager = opts.residency ?? getSharedResidency(kitTier);
	const viewId: string = opts.viewId ?? nextViewId("foliage");
	const state: any = {
		map: null, gl: null, disposed: false, contextLost: false, failed: false, error: null,
		program: null, contactProgram: null, loc: {} as any, contactLoc: {} as any,
		template: null, contactTemplate: null,
		buffers: { broad: null, palm: null },
		vao: { broadLeaf: null, palmLeaf: null, broadContact: null, palmContact: null },
		capacity: { broad: 0, palm: 0 },
		instanceCount: { broad: 0, palm: 0 },
		index: null as Map<string, any> | null,
		tiles: new Map<string, any>(),
		pending: new Map<string, any>(),
		lost: new Set<string>(),
		signature: "",
		texture: null as LoadedTexture | null,
		textureFailed: false,
		haveTile: false,
		ready: false,
		readyNotified: false,
		viewToken: null as ViewToken | null,
		controller: null as AbortController | null,
		generation: 0,
		contextRestoreCount: 0, onAddCount: 0, onRemoveCount: 0,
		fence: createRevisionFence(),
		owner: "coarse" as "coarse" | "native" | "none",
		resource: null as any,
		celestial: { azimuthDeg: 180, elevationDeg: 60, source: "sun" as const, sunElevationDeg: 60 },
		lightOpts: {} as any,
		palette: { trunk: "#5a4834", contact: "#192818" },
		logs: [] as any[],
		stats: {
			visible: 0, tiles: 0, instances: 0, triangles: 0, draws: 0, fetched: 0, pending: 0, frames: 0,
			bytes: 0, indexBytes: 0, requestedBytes: 0, failures: 0, zoom: 0, perTile: 0,
			candidates: 0, culled: 0, familyBroadleaf: 0, familyPalm: 0, time: 0, glError: null,
			staleResponsesDiscarded: 0, cancelledUploads: 0, cancelledTileRequests: 0, owner: "coarse" as string, loweredDetail: 0,
			contextRestoreCount: 0, maxInflight: 2, drawBudget: DRAW_BUDGET,
			onAddCount: 0, onRemoveCount: 0,
		},
	};

	const toMercX = (lon: number) => (180 + lon) / 360;
	const toMercY = (lat: number) => (180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))) / 360;
	const tileLat = (y: number) => Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / TILE_N))) / DEG;

	function lightNow(): LightContract {
		return lightContractFor(state.celestial ?? {}, state.lightOpts || {});
	}

	function maybeReady() {
		if (state.readyNotified || state.disposed || state.failed || state.contextLost) return;
		if (!state.texture || !state.haveTile || !state.program || !state.index) return;
		state.ready = true;
		state.readyNotified = true;
		try { opts.onReady?.(); } catch {}
		state.map?.triggerRepaint?.();
	}

	function fail(message: string) {
		if (state.disposed || state.contextLost) return;
		state.failed = true;
		state.error = String(message).slice(0, 200);
		state.stats.failures += 1;
		console.warn("[atlas] native foliage preview unavailable", state.error);
		try { opts.onError?.(state.error!); } catch {}
		try { opts.onFallback?.(); } catch {}
		state.owner = "coarse";
		state.stats.owner = "coarse";
		try { opts.onOwnerChange?.("coarse", Number(state.fade) || 0); } catch {}
		state.map?.triggerRepaint?.();
	}

	function abortPending(key: string) {
		const pending = state.pending.get(key);
		if (!pending) return;
		try { pending.controller.abort(); } catch {}
		state.fence.abort(key);
		state.pending.delete(key);
		state.stats.cancelledTileRequests += 1;
	}

	function tileState(key: string) {
		let tile = state.tiles.get(key);
		if (!tile) {
			const entry = state.index!.get(key);
			tile = { entry, bytes: new Uint8Array(0), have: 0 };
			state.tiles.set(key, tile);
		}
		return tile;
	}

	function fetchPrefix(map: any, key: string, target: number) {
		const entry = state.index!.get(key);
		if (!entry || target <= 0 || state.pending.has(key) || state.lost.has(key)) return;
		const tile = tileState(key);
		if (tile.have >= target) return;
		const controller = new AbortController();
		const req = state.fence.beginRequest(key);
		const gen = state.generation;
		state.pending.set(key, { controller, target, req, gen });
		const start = entry.o + tile.have * RECORD_BYTES;
		const end = entry.o + Math.min(target, entry.n) * RECORD_BYTES;
		(async () => {
			try {
				const res = await opts.fetchImpl(opts.binUrl, { headers: { Range: `bytes=${start}-${end - 1}` }, signal: controller.signal });
				if (!res.ok && res.status !== 206) throw new Error(`range ${res.status}`);
				const chunk = new Uint8Array(await res.arrayBuffer());
				// Stale tile response fence: discard late/aborted/replaced/old-context responses.
				const currentPending = state.pending.get(key);
				if (state.disposed || state.contextLost || controller.signal.aborted || gen !== state.generation || currentPending?.req?.requestId !== req.requestId || !state.fence.isCurrent(req)) {
					state.stats.staleResponsesDiscarded += 1;
					return;
				}
				const need = end - start;
				if (chunk.byteLength < need) throw new Error(`short range ${chunk.byteLength}/${need}`);
				const capacity = Math.min(entry.n, Math.max(target, tile.have)) * RECORD_BYTES;
				if (tile.bytes.byteLength < capacity) {
					const grown = new Uint8Array(capacity);
					grown.set(tile.bytes.subarray(0, tile.have * RECORD_BYTES));
					tile.bytes = grown;
				}
				tile.bytes.set(chunk.subarray(0, need), tile.have * RECORD_BYTES);
				tile.have = Math.min(target, entry.n);
				state.stats.bytes += need;
				state.stats.fetched += 1;
				if (!state.haveTile) state.haveTile = true;
				maybeReady();
			} catch (error: any) {
				if (controller.signal.aborted || state.disposed || state.contextLost || gen !== state.generation) return;
				const currentPending = state.pending.get(key);
				if (currentPending?.req?.requestId !== req.requestId) { state.stats.staleResponsesDiscarded += 1; return; }
				state.lost.add(key);
				state.stats.failures += 1;
				if (state.stats.failures === 1) console.warn("[atlas] native foliage tile failed", key, String(error).slice(0, 100));
			} finally {
				state.fence.finish(req);
				const currentPending = state.pending.get(key);
				if (currentPending?.req?.requestId === req.requestId) state.pending.delete(key);
				if (!state.disposed && !state.contextLost) map.triggerRepaint?.();
			}
		})();
	}

	async function loadIndex() {
		const gen = state.generation;
		let signal: AbortSignal | undefined;
		try {
			signal = state.controller?.signal;
			const res = await opts.fetchImpl(opts.indexUrl, { signal });
			if (state.disposed || state.contextLost || gen !== state.generation) return;
			if (!res.ok) throw new Error(`index ${res.status}`);
			const text = await res.text();
			if (state.disposed || state.contextLost || gen !== state.generation) return;
			state.stats.indexBytes = text.length;
			const json = JSON.parse(text);
			if (!json || json.format?.struct !== "<HHBBBB" || !json.tiles) throw new Error("bad index format");
			const mapIdx = new Map<string, any>();
			for (const [key, value] of Object.entries<any>(json.tiles)) {
				if (!value || !value.n) continue;
				const parts = key.split("/").map(Number);
				if (parts.length !== 3 || parts[0] !== Z14) continue;
				mapIdx.set(key, { o: value.o, n: value.n, maxH: value.max_h ?? 30, z: parts[0], x: parts[1], y: parts[2] });
			}
			state.index = mapIdx;
			state.map?.triggerRepaint?.();
		} catch (error: any) {
			if (isAbortedFetch(error, signal) || state.disposed || state.contextLost || gen !== state.generation) return;
			fail(`foliage index: ${String((error as any)?.message ?? error)}`);
		}
	}

	function visibleTiles(base: any, worldSize: number, planes = frustumPlanes(base)) {
		const out: string[] = [];
		const padPx = 10;
		for (const [key, entry] of state.index!) {
			const x0 = (entry.x / TILE_N) * worldSize - padPx;
			const x1 = ((entry.x + 1) / TILE_N) * worldSize + padPx;
			const y0 = (entry.y / TILE_N) * worldSize - padPx;
			const y1 = ((entry.y + 1) / TILE_N) * worldSize + padPx;
			if (!boxInFrustum(planes, x0, y0, 0, x1, y1, Math.max(35, entry.maxH + 4))) continue;
			out.push(key);
		}
		out.sort();
		return out;
	}

	function tileScreenArea(map: any, entry: any) {
		const width = map.transform.width;
		const height = map.transform.height;
		const xs: number[] = [];
		const ys: number[] = [];
		for (const [dx, dy] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
			const x = entry.x + dx;
			const y = entry.y + dy;
			const lon = (x / TILE_N) * 360 - 180;
			const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / TILE_N))) / DEG;
			const p = map.project([lon, lat]);
			xs.push(p.x);
			ys.push(p.y);
		}
		const w = Math.max(0, Math.min(width, Math.max(...xs)) - Math.max(0, Math.min(...xs)));
		const h = Math.max(0, Math.min(height, Math.max(...ys)) - Math.max(0, Math.min(...ys)));
		return w * h;
	}

	function allocate(keys: string[], zoom: number, map: any) {
		const perTile = treesPerTile(zoom);
		if (!perTile) return { perTile, counts: new Map<string, number>() };
		const budget = zoom >= 15.8 ? 160000 : 70000;
		const weights = keys.map((key) => Math.max(1, tileScreenArea(map, state.index!.get(key))));
		const totalWeight = weights.reduce((sum, w) => sum + w, 0) || 1;
		const counts = new Map<string, number>();
		keys.forEach((key, i) => {
			const entry = state.index!.get(key);
			const share = Math.max(400, Math.round((budget * weights[i]) / totalWeight));
			counts.set(key, Math.min(perTile, entry.n, share));
		});
		return { perTile, counts };
	}

	function ensureBuffer(gl: WebGL2RenderingContext, key: "broad" | "palm", bytes: number) {
		if (!state.buffers[key]) state.buffers[key] = gl.createBuffer();
		if (state.capacity[key] < bytes) {
			gl.bindBuffer(gl.ARRAY_BUFFER, state.buffers[key]);
			gl.bufferData(gl.ARRAY_BUFFER, bytes, gl.DYNAMIC_DRAW);
			state.capacity[key] = bytes;
		}
		return state.buffers[key];
	}

	function buildInstances(gl: WebGL2RenderingContext, keys: string[], counts: Map<string, number>, baseKey: string, planes: any, worldSize: number) {
		const baseEntry = state.index!.get(baseKey);
		const cap = Math.max(1, Number(opts.maxInstances) || 12000);
		const pxPerUnit = worldSize / (EXTENT * TILE_N);
		const pxPerMetre = worldSize / (EARTH_C * Math.cos(tileLat(baseEntry.y) * DEG));
		const inFrame = (entry: any, x: number, y: number, h: number, r: number) => {
			const wx = ((entry.x + x / EXTENT) / TILE_N) * worldSize;
			const wy = ((entry.y + y / EXTENT) / TILE_N) * worldSize;
			const rPx = Math.max(0.45, r) * pxPerMetre + 2;
			return boxInFrustum(planes, wx - rPx, wy - rPx, 0, wx + rPx, wy + rPx, h + 0.5);
		};
		let candidates = 0;
		let broadCandidates = 0;
		let palmCandidates = 0;
		for (const key of keys) {
			const count = counts.get(key) || 0;
			const tile = state.tiles.get(key);
			if (!tile || !tile.have) continue;
			const n = Math.min(count, tile.have);
			const src = tile.bytes;
			const entry = tile.entry;
			for (let i = 0; i < n; i += 1) {
				const o = i * RECORD_BYTES;
				const h = src[o + 4] * 0.1;
				if (h < 0.5) continue;
				const x = src[o] | (src[o + 1] << 8);
				const y = src[o + 2] | (src[o + 3] << 8);
				const r = src[o + 5] * 0.1;
				if (!inFrame(entry, x, y, h, r)) continue;
				candidates += 1;
				const cell = treeVariationFor({ tileKey: key, recordIndex: i, x, y, heightDm: src[o + 4], radiusDm: src[o + 5], seed: src[o + 6] }).cell;
				if ((cell >= 4 && cell !== 5)) palmCandidates += 1;
				else broadCandidates += 1;
			}
		}
		let draw = Math.min(candidates, cap);
		// Pre-allocation cap check for instance buffers (vertex/index/instance + template and
		// resident textures). If the visible set cannot fit, lower detail and log why.
		const templateBytes = Number(state.templateBytes) || 0;
		let lowered = 0;
		while (draw > 1) {
			const instanceBytes = draw * 12 * 2; // broad + palm instance buffers, worst case
			const projected = manager.ledger().residentBytes + templateBytes + instanceBytes;
			if (projected <= manager.caps.residentBytes) break;
			lowered += 1;
			draw = Math.max(1, Math.floor(draw / 2));
		}
		if (lowered > 0) {
			state.stats.loweredDetail += 1;
			state.logs.push({ type: "lowered-instance-detail", reason: `resident cap ${manager.caps.residentBytes}: halved instance draw ${lowered} time(s) to ${draw}`, at: Date.now() });
		}
		state.stats.candidates = candidates;
		state.stats.culled = Math.max(0, candidates - draw);
		if (!draw) {
			state.instanceCount.broad = 0;
			state.instanceCount.palm = 0;
			return { total: 0, candidates };
		}
		const broadBuf = new ArrayBuffer(draw * 12);
		const palmBuf = new ArrayBuffer(draw * 12);
		const bdv = new DataView(broadBuf);
		const bdvP = new DataView(palmBuf);
		const bbytes = new Uint8Array(broadBuf);
		const pbytes = new Uint8Array(palmBuf);
		const every = candidates / draw;
		let seen = 0;
		let nB = 0;
		let nP = 0;
		const baseX = baseEntry.x;
		const baseY = baseEntry.y;
		for (const key of keys) {
			const count = counts.get(key) || 0;
			const tile = state.tiles.get(key);
			if (!tile || !tile.have) continue;
			const n = Math.min(count, tile.have);
			const entry = tile.entry;
			const dx0 = (entry.x - baseX) * EXTENT;
			const dy0 = (entry.y - baseY) * EXTENT;
			const src = tile.bytes;
			for (let i = 0; i < n; i += 1) {
				const o = i * RECORD_BYTES;
				const hDm = src[o + 4];
				const h = hDm * 0.1;
				if (h < 0.5) continue;
				const x = src[o] | (src[o + 1] << 8);
				const y = src[o + 2] | (src[o + 3] << 8);
				const rDm = src[o + 5];
				if (!inFrame(entry, x, y, h, rDm * 0.1)) continue;
				seen += 1;
				if (draw < candidates && Math.floor((seen * draw) / candidates) === Math.floor(((seen - 1) * draw) / candidates)) continue;
				const seed = src[o + 6];
				const cell = treeVariationFor({ tileKey: key, recordIndex: i, x, y, heightDm: hDm, radiusDm: rDm, seed }).cell;
				const palm = cell >= 4 && cell !== 5;
				const dv = palm ? bdvP : bdv;
				const bytes = palm ? pbytes : bbytes;
				const idx = palm ? nP : nB;
				const at = idx * 12;
				dv.setFloat32(at, dx0 + x, true);
				dv.setFloat32(at + 4, dy0 + y, true);
				bytes[at + 8] = hDm;
				bytes[at + 9] = rDm;
				bytes[at + 10] = seed;
				bytes[at + 11] = cell;
				if (palm) nP += 1; else nB += 1;
			}
		}
		state.instanceCount.broad = nB;
		state.instanceCount.palm = nP;
		state.stats.familyBroadleaf = nB;
		state.stats.familyPalm = nP;
		if (nB > 0) {
			const buf = ensureBuffer(gl, "broad", nB * 12);
			gl.bindBuffer(gl.ARRAY_BUFFER, buf);
			gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Uint8Array(broadBuf, 0, nB * 12));
		}
		if (nP > 0) {
			const buf = ensureBuffer(gl, "palm", nP * 12);
			gl.bindBuffer(gl.ARRAY_BUFFER, buf);
			gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Uint8Array(palmBuf, 0, nP * 12));
		}
		return { total: nB + nP, candidates };
	}

	function makeTemplateVao(gl: WebGL2RenderingContext, program: WebGLProgram, loc: any, template: TemplateData, instanceBuffer: WebGLBuffer | null, hasInstanceAttrs = true) {
		const vbo = gl.createBuffer();
		gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
		gl.bufferData(gl.ARRAY_BUFFER, template.vertices, gl.STATIC_DRAW);
		const vao = gl.createVertexArray();
		gl.bindVertexArray(vao);
		const stride = FOLIAGE_STRIDE * 4;
		const bind = (name: string, size: number, offset: number, divisor = 0) => {
			const l = loc[name];
			if (l === undefined || l < 0) return;
			gl.enableVertexAttribArray(l);
			gl.vertexAttribPointer(l, size, gl.FLOAT, false, stride, offset);
			if (divisor) gl.vertexAttribDivisor(l, divisor);
		};
		bind("a_pos", 3, 0);
		bind("a_nrm", 3, 12);
		bind("a_uv", 2, 24);
		bind("a_part", 1, 32);
		bind("a_bend", 1, 36);
		if (hasInstanceAttrs && instanceBuffer) {
			gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuffer);
			const dl = loc.a_delta;
			if (dl !== undefined && dl >= 0) {
				gl.enableVertexAttribArray(dl);
				gl.vertexAttribPointer(dl, 2, gl.FLOAT, false, 12, 0);
				gl.vertexAttribDivisor(dl, 1);
			}
			const hl = loc.a_hrs;
			if (hl !== undefined && hl >= 0) {
				gl.enableVertexAttribArray(hl);
				gl.vertexAttribIPointer(hl, 4, gl.UNSIGNED_BYTE, 12, 8);
				gl.vertexAttribDivisor(hl, 1);
			}
		}
		gl.bindVertexArray(null);
		return { vbo, vao, vertexCount: template.vertexCount };
	}

	function canopyTextureSpec(): ResourceSpec {
		const files = (WORLD_KIT_ENTRIES["canopy-cutout"].files as any).albedoAlpha[kitTier];
		const dims = Array.isArray(files?.[0]?.dimensions) ? files[0].dimensions : [512, 512];
		const transferBytes = (files ?? []).reduce((s: number, f: any) => s + (Number(f.bytes) || 0), 0);
		return textureResourceSpec({
			key: `texture:canopy-cutout:albedoAlpha:${WORLD_KIT.hash12}:${kitTier}`,
			width: Number(dims[0]) || 512,
			height: Number(dims[1]) || 512,
			levels: files?.length ?? 5,
			slices: 1,
			transferBytes,
			detail: undefined,
			description: `canopy-cutout:${kitTier}`,
			dispose: (value: any) => { try { if (value?.texture) state.gl?.deleteTexture(value.texture); } catch {} },
		});
	}

	function linkFoliagePrograms(gl: WebGL2RenderingContext) {
		if (!state.program) {
			state.program = linkProgram(gl, FOLIAGE_VERT, FOLIAGE_FRAG);
			const loc: any = {};
			for (const name of ["a_pos", "a_nrm", "a_uv", "a_part", "a_bend", "a_delta", "a_hrs"]) loc[name] = gl.getAttribLocation(state.program, name);
			for (const name of ["u_matrix", "u_pxPerUnit", "u_pxPerMetre", "u_fade", "u_time", "u_canopy", "u_lightDir", "u_sunColor", "u_skyColor", "u_sunIntensity", "u_skyFill", "u_trunkColor"]) loc[name] = gl.getUniformLocation(state.program, name);
			state.loc = loc;
		}
		if (!state.contactProgram) {
			state.contactProgram = linkProgram(gl, CONTACT_VERT, CONTACT_FRAG);
			const cloc: any = {};
			for (const name of ["a_pos", "a_nrm", "a_uv", "a_part", "a_bend", "a_delta", "a_hrs"]) cloc[name] = gl.getAttribLocation(state.contactProgram, name);
			for (const name of ["u_matrix", "u_pxPerUnit", "u_pxPerMetre", "u_fade", "u_contactColor", "u_contactAlpha"]) cloc[name] = gl.getUniformLocation(state.contactProgram, name);
			state.contactLoc = cloc;
		}
	}

	function buildFoliageBuffers(gl: WebGL2RenderingContext) {
		state.buffers.broad = gl.createBuffer();
		state.buffers.palm = gl.createBuffer();
		const templates = buildFamilyTemplates();
		state.templateBytes = templates.broad.vertices.byteLength + templates.palm.vertices.byteLength + templates.contact.vertices.byteLength;
		state.template = {
			broad: makeTemplateVao(gl, state.program, state.loc, templates.broad, state.buffers.broad),
			palm: makeTemplateVao(gl, state.program, state.loc, templates.palm, state.buffers.palm),
		};
		state.contactTemplate = {
			broad: makeTemplateVao(gl, state.contactProgram, state.contactLoc, templates.contact, state.buffers.broad),
			palm: makeTemplateVao(gl, state.contactProgram, state.contactLoc, templates.contact, state.buffers.palm),
		};
		state.triangles = {
			broad: templates.broad.triangles,
			palm: templates.palm.triangles,
			contact: templates.contact.triangles,
		};
	}

	async function loadCanopyTexture(gen: number, signal: AbortSignal) {
		const gl = state.gl;
		const map = state.map;
		const spec = canopyTextureSpec();
		state.resourceSpec = spec;
		const files = (WORLD_KIT_ENTRIES["canopy-cutout"].files as any).albedoAlpha[kitTier];
		const res = await manager.request(state.viewToken, spec, async () => {
			const tex = await loadKitTexture(gl, files, {
				fetchImpl: opts.fetchImpl,
				signal,
				onAbort: () => { state.stats.cancelledUploads += 1; },
			});
			if (state.disposed || state.contextLost || gen !== state.generation || signal.aborted) {
				try { state.gl?.deleteTexture(tex.texture); } catch {}
				state.stats.cancelledUploads += 1;
				const e: any = new Error("aborted after decode"); e.name = "AbortError"; throw e;
			}
			return tex;
		}, { visible: true });
		if (state.disposed || state.contextLost || gen !== state.generation) return;
		if (!res.ok) {
			if (res.status === "stale") return;
			fail(`canopy texture: ${res.reason ?? res.error ?? "request failed"}`);
			return;
		}
		state.texture = res.value;
		state.resource = res.entry ?? null;
		state.resourceValue = res.value;
		maybeReady();
		map.triggerRepaint?.();
	}

	async function init() {
		const gl = state.gl;
		const map = state.map;
		const gen = ++state.generation;
		state.failed = false;
		state.ready = false;
		state.readyNotified = false;
		state.haveTile = false;
		state.signature = "";
		state.tiles.clear();
		state.lost.clear();
		state.index = null;
		state.stats.staleResponsesDiscarded = 0;
		for (const key of [...state.pending.keys()]) abortPending(key);
		try {
			try { state.controller?.abort(); } catch {}
			state.controller = new AbortController();
			state.viewToken = manager.beginView(viewId);
			state.fence = createRevisionFence();
			linkFoliagePrograms(gl);
			buildFoliageBuffers(gl);
			loadCanopyTexture(gen, state.controller.signal);
			loadIndex();
		} catch (error) {
			if (state.disposed || state.contextLost || gen !== state.generation) return;
			fail(String((error as any)?.message ?? error));
		}
	}

	const layer = {
		id: opts.id,
		type: "custom",
		renderingMode: "3d",
		onAdd(map: any, gl: WebGL2RenderingContext) {
			state.map = map;
			state.gl = gl;
			state.disposed = false;
			state.contextLost = false;
			state.onAddCount += 1;
			state.stats.onAddCount = state.onAddCount;
			init();
		},
		render(gl: WebGL2RenderingContext, args: any) {
			const map = state.map;
			if (!state.index || state.failed || state.disposed || state.contextLost || !state.program) return;
			const zoom = map.getZoom();
			const fade = treeFade(zoom);
			state.stats.zoom = +zoom.toFixed(3);
			const transition = foliageOwnerFor({
				fade,
				nativeReady: Boolean(state.ready && state.texture && state.program && !state.failed && !state.contextLost),
				nativeFailed: state.failed,
				coarseEnabled: true,
			});
			if (state.owner !== transition.owner) {
				state.owner = transition.owner;
				try { opts.onOwnerChange?.(transition.owner, fade); } catch {}
			}
			state.stats.owner = transition.owner;
			state.stats.fade = fade;
			if (fade <= 0.002) {
				for (const key of [...state.pending.keys()]) abortPending(key);
				state.stats.visible = 0;
				state.stats.tiles = 0;
				state.stats.instances = 0;
				state.stats.triangles = 0;
				state.stats.draws = 0;
				state.stats.pending = 0;
				state.stats.perTile = 0;
				state.stats.candidates = 0;
				state.stats.culled = 0;
				state.stats.frames += 1;
				state.instanceCount.broad = 0;
				state.instanceCount.palm = 0;
				return;
			}
			const base = args.modelViewProjectionMatrix;
			const worldSize = map.transform.worldSize;
			const planes = frustumPlanes(base);
			const keys = visibleTiles(base, worldSize, planes);
			const { perTile, counts } = allocate(keys, zoom, map);
			state.stats.visible = keys.length;
			state.stats.perTile = perTile;
			let requestedBytes = 0;
			for (const [key, n] of counts) requestedBytes += Math.min(n, state.index!.get(key).n) * RECORD_BYTES;
			state.stats.requestedBytes = requestedBytes;
			const inView = new Set(keys);
			for (const key of [...state.pending.keys()]) if (!inView.has(key)) abortPending(key);
			let inflight = state.pending.size;
			for (const key of keys) {
				if (inflight >= 2) break;
				const want = counts.get(key) || 0;
				if (!want) continue;
				const tile = state.tiles.get(key);
				if (tile && tile.have >= want) continue;
				fetchPrefix(map, key, want);
				inflight += 1;
			}
			const baseKey = keys[0];
			const centre = map.getCenter();
			const cameraKey = `${zoom.toFixed(3)}|${centre.lng.toFixed(5)}|${centre.lat.toFixed(5)}|${map.getPitch().toFixed(1)}|${map.getBearing().toFixed(1)}`;
			const signature = baseKey
				? `${baseKey}|${cameraKey}|${opts.maxInstances}|${keys.map((k) => `${k}:${counts.get(k)}:${state.tiles.get(k)?.have ?? 0}`).join(",")}`
				: "";
			if (baseKey && signature !== state.signature) {
				state.signature = signature;
				buildInstances(gl, keys, counts, baseKey, planes, worldSize);
			} else if (!baseKey && state.instanceCount.broad + state.instanceCount.palm) {
				state.signature = "";
				state.instanceCount.broad = 0;
				state.instanceCount.palm = 0;
				state.stats.candidates = 0;
				state.stats.culled = 0;
			}
			const nB = state.instanceCount.broad;
			const nP = state.instanceCount.palm;
			const total = nB + nP;
			let drawn = 0;
			let tris = 0;
			const time = typeof opts.time === "function" ? Number(opts.time()) || 0 : 0;
			if (total > 0 && state.ready && state.owner === "native" && baseKey && state.texture && state.buffers.broad && state.buffers.palm) {
				const baseEntry = state.index!.get(baseKey);
				const pxPerUnit = worldSize / (EXTENT * TILE_N);
				const pxPerMetre = worldSize / (EARTH_C * Math.cos(tileLat(baseEntry.y) * DEG));
				const ox = (baseEntry.x / TILE_N) * worldSize;
				const oy = (baseEntry.y / TILE_N) * worldSize;
				const m = mul4(base, new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ox, oy, 0, 1]));
				const light = lightNow();
				const trunk = hexLinear(state.palette?.trunk, [0.30, 0.22, 0.15]);
				const contact = hexLinear(state.palette?.contact, [0.04, 0.07, 0.04]);
				// Leaf cutout pass: opaque alpha-tested silhouettes with depth writes.
				gl.useProgram(state.program);
				gl.enable(gl.DEPTH_TEST);
				gl.depthFunc(gl.LEQUAL);
				gl.depthMask(true);
				gl.disable(gl.CULL_FACE);
				gl.disable(gl.BLEND);
				const L = state.loc;
				gl.uniformMatrix4fv(L.u_matrix, false, new Float32Array(m));
				gl.uniform1f(L.u_pxPerUnit, pxPerUnit);
				gl.uniform1f(L.u_pxPerMetre, pxPerMetre);
				gl.uniform1f(L.u_fade, fade);
				gl.uniform1f(L.u_time, time);
				gl.uniform3f(L.u_lightDir, light.sunDirENU[0], light.sunDirENU[1], light.sunDirENU[2]);
				gl.uniform3f(L.u_sunColor, light.sunColorLinear[0], light.sunColorLinear[1], light.sunColorLinear[2]);
				gl.uniform3f(L.u_skyColor, light.skyColorLinear[0], light.skyColorLinear[1], light.skyColorLinear[2]);
				gl.uniform1f(L.u_sunIntensity, light.sunIntensity);
				gl.uniform1f(L.u_skyFill, light.skyFill);
				gl.uniform3f(L.u_trunkColor, trunk[0], trunk[1], trunk[2]);
				gl.activeTexture(gl.TEXTURE0);
				gl.bindTexture(gl.TEXTURE_2D, state.texture.texture);
				gl.uniform1i(L.u_canopy, 0);
				if (nB > 0) {
					gl.bindVertexArray(state.template.broad.vao);
					gl.drawArraysInstanced(gl.TRIANGLES, 0, state.template.broad.vertexCount, nB);
					drawn += 1;
					tris += nB * state.triangles.broad;
				}
				if (nP > 0) {
					gl.bindVertexArray(state.template.palm.vao);
					gl.drawArraysInstanced(gl.TRIANGLES, 0, state.template.palm.vertexCount, nP);
					drawn += 1;
					tris += nP * state.triangles.palm;
				}
				// Soft contact pass: blended, depth-tested, no depth write.
				gl.useProgram(state.contactProgram);
				gl.enable(gl.BLEND);
				gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
				gl.depthMask(false);
				const C = state.contactLoc;
				gl.uniformMatrix4fv(C.u_matrix, false, new Float32Array(m));
				gl.uniform1f(C.u_pxPerUnit, pxPerUnit);
				gl.uniform1f(C.u_pxPerMetre, pxPerMetre);
				gl.uniform1f(C.u_fade, fade);
				gl.uniform3f(C.u_contactColor, contact[0], contact[1], contact[2]);
				gl.uniform1f(C.u_contactAlpha, CONTACT_ALPHA);
				if (nB > 0) {
					gl.bindVertexArray(state.contactTemplate.broad.vao);
					gl.drawArraysInstanced(gl.TRIANGLES, 0, state.contactTemplate.broad.vertexCount, nB);
					drawn += 1;
					tris += nB * state.triangles.contact;
				}
				if (nP > 0) {
					gl.bindVertexArray(state.contactTemplate.palm.vao);
					gl.drawArraysInstanced(gl.TRIANGLES, 0, state.contactTemplate.palm.vertexCount, nP);
					drawn += 1;
					tris += nP * state.triangles.contact;
				}
				gl.bindVertexArray(null);
				gl.disable(gl.BLEND);
				gl.depthMask(true);
				gl.enable(gl.DEPTH_TEST);
				state.stats.glError = gl.getError();
			}
			state.stats.tiles = keys.filter((key) => (counts.get(key) || 0) > 0 && (state.tiles.get(key)?.have ?? 0) > 0).length;
			state.stats.instances = total;
			state.stats.triangles = tris;
			state.stats.draws = drawn;
			state.stats.pending = state.pending.size;
			state.stats.time = +time.toFixed(3);
			state.stats.frames += 1;
			state.fade = fade;
		},
		setLight(celestial: any, lightOpts: any = {}) {
			state.celestial = celestial || state.celestial;
			state.lightOpts = lightOpts || {};
			state.map?.triggerRepaint?.();
		},
		setPalette(palette: any = {}) {
			state.palette = { ...state.palette, ...palette };
			state.map?.triggerRepaint?.();
		},
		isReady() { return state.ready; },
		hasFailed() { return state.failed; },
		noteContextLost() {
			state.contextLost = true;
			state.ready = false;
			for (const key of [...state.pending.keys()]) abortPending(key);
			try { state.controller?.abort(); } catch {}
			state.owner = "coarse";
			state.stats.owner = "coarse";
		},
		noteContextRestore() {
			state.contextRestoreCount += 1;
			state.stats.contextRestoreCount = state.contextRestoreCount;
		},
		handleContextLost() {
			if (state.disposed) return;
			state.contextLost = true;
			state.ready = false;
			for (const key of [...state.pending.keys()]) abortPending(key);
			try { state.controller?.abort(); } catch {}
			state.owner = "coarse";
			state.stats.owner = "coarse";
			try { opts.onFallback?.(); } catch {}
			try { opts.onOwnerChange?.("coarse", Number(state.fade) || 0); } catch {}
		},
		handleContextRestored() {
			if (state.disposed) return;
			const gl = state.gl;
			state.contextRestoreCount += 1;
			state.stats.contextRestoreCount = state.contextRestoreCount;
			state.contextLost = false;
			state.failed = false;
			state.error = null;
			state.ready = false;
			state.readyNotified = false;
			state.signature = "";
			state.program = null;
			state.contactProgram = null;
			state.template = null;
			state.contactTemplate = null;
			state.buffers = { broad: null, palm: null };
			state.texture = null;
			state.resource = null;
			state.resourceValue = null;
			state.lost.clear();
			for (const key of [...state.pending.keys()]) abortPending(key);
			try { state.controller?.abort(); } catch {}
			state.controller = new AbortController();
			state.viewToken = manager.beginView(viewId);
			state.generation += 1;
			const gen = state.generation;
			state.fence = createRevisionFence();
			try {
				linkFoliagePrograms(gl);
				buildFoliageBuffers(gl);
				if (state.index) {
					state.haveTile = [...state.tiles.values()].some((t: any) => t.have > 0);
					if (state.haveTile) maybeReady();
				}
				loadCanopyTexture(gen, state.controller.signal);
				if (!state.index) loadIndex();
			} catch (error: any) {
				fail(String(error?.message ?? error));
				return;
			}
			state.map?.triggerRepaint?.();
		},
		getStats() {
			const light = state.ready ? lightNow() : null;
			return {
				...state.stats,
				ready: state.ready,
				failed: state.failed,
				error: state.error,
				tier: kitTier,
				maxInstances: opts.maxInstances,
				fade: state.fade ?? null,
				owner: state.owner,
				motion: typeof opts.time === "function",
				texture: state.texture ? {
					width: state.texture.width,
					height: state.texture.height,
					levels: state.texture.levels,
					bytes: state.texture.bytes,
					decodedBytes: state.texture.decodedBytes,
					files: state.texture.files,
				} : null,
				geometryBytes: state.templateBytes || 0,
				light: light ? {
					dayElevationDeg: light.dayElevationDeg,
					optionalDaySurfacesVisible: light.optionalDaySurfacesVisible,
					nativeWindowsVisibility: light.nativeWindowsVisibility,
					nightFactor: light.nightFactor,
					doubleShadow: light.doubleShadow,
				} : null,
				memory: {
					ledger: manager.ledger(),
					caps: manager.caps,
					drawBudget: DRAW_BUDGET,
					templateBytes: state.templateBytes || 0,
					instanceBufferBytes: (state.capacity.broad || 0) + (state.capacity.palm || 0),
					textureBytes: state.texture?.decodedBytes || 0,
				},
				context: {
					contextLost: state.contextLost,
					restoreCount: state.contextRestoreCount,
					generation: state.generation,
					cancelledUploads: state.stats.cancelledUploads,
					staleResponsesDiscarded: state.stats.staleResponsesDiscarded,
					viewRevision: state.viewToken?.revision ?? null,
					onAddCount: state.onAddCount,
					onRemoveCount: state.onRemoveCount,
				},
				transition: { owner: state.owner, fade: state.fade ?? 0, overlapForbidden: true, switchAtFade: 0.5 },
				logs: state.logs.slice(-32),
				familyCells: { broadleaf: [0, 1, 2, 3, 5], palm: [4, 6, 7] },
				foregroundReducedMotionStable: typeof opts.time === "function",
				notes: "cutout alpha-test with depth writes; contact pass blended without depth write; wind frozen when ambient clock is frozen",
			};
		},
		onRemove(_map: any, gl: WebGL2RenderingContext) {
			state.disposed = true;
			state.onRemoveCount += 1;
			state.stats.onRemoveCount = state.onRemoveCount;
			state.ready = false;
			for (const key of [...state.pending.keys()]) abortPending(key);
			try { state.controller?.abort(); } catch {}
			if (state.viewToken) manager.releaseView(state.viewToken);
			state.viewToken = null;
			try { manager.evictInvisibleUnreferenced(manager.ledger().residentBytes); } catch {}
			state.tiles.clear();
			for (const group of [state.template, state.contactTemplate]) {
				if (!group) continue;
				for (const k of ["broad", "palm"]) {
					if (group[k]?.vbo) gl.deleteBuffer(group[k].vbo);
					if (group[k]?.vao) gl.deleteVertexArray(group[k].vao);
				}
			}
			for (const k of ["broad", "palm"]) if (state.buffers[k]) gl.deleteBuffer(state.buffers[k]);
			state.template = null;
			state.contactTemplate = null;
			state.buffers = { broad: null, palm: null };
			state.texture = null;
			state.resource = null;
			state.resourceValue = null;
			if (state.program) gl.deleteProgram(state.program);
			if (state.contactProgram) gl.deleteProgram(state.contactProgram);
			state.program = null;
			state.contactProgram = null;
		},
	};
	return layer;
}

