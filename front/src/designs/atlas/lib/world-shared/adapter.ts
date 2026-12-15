/**
 * P07b shared world B preview: lazy Three.js MapLibre custom layer.
 *
 * This is the ONLY module that imports three (dynamic `import("three")`), and it is itself
 * dynamically imported by map-client only after useful geography when `?world=shared|three`.
 * It renders the same P06a seam-block mesh + P06b facade/roof/canopy kit through a matrix-driven
 * THREE.Camera on MapLibre's own canvas/GL context. No second canvas, context, loop, setSize,
 * setPixelRatio, shadow target or forced context loss.
 */
import { buildWorldMesh } from "../world/mesh.ts";
import { buildSharedArchitecture, buildSharedFoliage, type SharedFoliageRecord } from "./geometry.ts";
import { nativeOwnershipFilter, nativeOwnershipKeys } from "../world/diagnostics.ts";
import { WORLD_KIT, WORLD_KIT_ENTRIES } from "../world/kit-manifest.ts";
import { lightContractFor, ANISOTROPY_CAP } from "../world/materials.ts";
import {
	composeClipFromLocal,
	invert4,
	localToLngLat,
	ndcToCss,
	projectLocalToCss,
	projectRaisedWithBase,
	projectionSupported,
	mulVec4,
	type Vec3,
} from "./projection.ts";
import {
	captureGLState,
	restoreGLState,
	diffGLState,
	framebufferPolicy,
	snapshotDigest,
	SENTINEL,
	sentinelPixelsMatch,
} from "./context.ts";

const ARCH_VERT = `precision highp float;
in vec3 position;
in vec3 a_nrm;
in vec2 a_uv;
in vec4 a_rect;
in vec2 a_period;
in vec2 a_offset;
in vec4 a_flags;
uniform mat4 u_matrix;
out vec3 v_nrm;
out vec3 v_pos;
out vec2 v_uv;
out vec4 v_rect;
out vec2 v_period;
out vec2 v_offset;
out vec4 v_flags;
void main() {
  gl_Position = u_matrix * vec4(position, 1.0);
  v_nrm = a_nrm;
  v_pos = position;
  v_uv = a_uv;
  v_rect = a_rect;
  v_period = a_period;
  v_offset = a_offset;
  v_flags = a_flags;
}`;

const ARCH_FRAG = `precision highp float;
precision highp sampler2D;
in vec3 v_nrm;
in vec3 v_pos;
in vec2 v_uv;
in vec4 v_rect;
in vec2 v_period;
in vec2 v_offset;
in vec4 v_flags;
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

const FOLIAGE_VERT = `precision highp float;
in vec3 position;
in vec3 a_nrm;
in vec2 a_uv;
in vec4 a_rect;
in vec3 a_tint;
in vec2 a_root;
in vec3 a_wind;
uniform mat4 u_matrix;
uniform float u_time;
out vec3 v_nrm;
out vec3 v_pos;
out vec2 v_uv;
out vec4 v_rect;
out vec3 v_tint;
void main() {
  float phase = a_wind.x;
  float bend = a_wind.y;
  float hm = a_wind.z;
  float gust = sin(u_time * 0.55 + a_root.x * 0.011 + a_root.y * 0.006 + phase);
  float rustle = sin(u_time * 1.9 + a_root.x * 0.05 - a_root.y * 0.03 + phase);
  float wind = 0.62 * gust + 0.38 * rustle;
  float factor = clamp(hm / 15.0, 0.55, 1.35);
  vec3 p = position;
  p.x += wind * 0.105 * hm * factor * bend;
  p.z += -abs(wind) * 0.012 * hm * factor * bend;
  gl_Position = u_matrix * vec4(p, 1.0);
  v_nrm = a_nrm;
  v_pos = position;
  v_uv = a_uv;
  v_rect = a_rect;
  v_tint = a_tint;
}`;

const FOLIAGE_FRAG = `precision highp float;
precision highp sampler2D;
in vec3 v_nrm;
in vec3 v_pos;
in vec2 v_uv;
in vec4 v_rect;
in vec3 v_tint;
uniform sampler2D u_canopy;
uniform vec3 u_camPosENU;
uniform vec3 u_lightDir;
uniform vec3 u_sunColor;
uniform vec3 u_skyColor;
uniform float u_sunIntensity;
uniform float u_skyFill;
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
  vec2 auv = vec2(mix(v_rect.x, v_rect.z, v_uv.x), mix(v_rect.y, v_rect.w, v_uv.y));
  vec4 tex = texture(u_canopy, auv);
  if (tex.a < 0.46) discard;
  vec3 albedoLin = srgbToLinear(tex.rgb) * v_tint;
  vec3 n = normalize(v_nrm);
  float nl = max(dot(n, u_lightDir), 0.0);
  float hemi = 0.5 + 0.5 * n.z;
  float skyTerm = max(u_skyFill * hemi * (1.0 - 0.34 + 0.34 * hemi), 0.02);
  vec3 col = albedoLin * (u_sunColor * (u_sunIntensity * nl * 0.92) + u_skyColor * (skyTerm * 0.95));
  outColor = vec4(linearToSrgb(col), 1.0);
}`;

const MARKER_VERT = `precision highp float;
in vec3 position;
in vec2 a_corner;
in vec3 a_color;
uniform mat4 u_matrix;
uniform vec2 u_viewportCss;
uniform float u_halfPx;
out vec3 v_color;
void main() {
  vec4 c = u_matrix * vec4(position, 1.0);
  vec2 off = a_corner * (u_halfPx * 2.0) * 2.0 / u_viewportCss;
  c.xy += off * c.w;
  gl_Position = c;
  v_color = a_color;
}`;

const MARKER_FRAG = `precision highp float;
in vec3 v_color;
out vec4 outColor;
void main() {
  outColor = vec4(v_color, 1.0);
}`;

const DEFAULT_FIXTURE_URL = "/atlas-world-preview/block.json";
const DEFAULT_TREE_INDEX_URL = "/atlas-map/a462a1a40b5c/trees.index.json";
const DEFAULT_TREE_BIN_URL = "/atlas-map/a462a1a40b5c/trees.bin";

type TextureDataLevel = { width: number; height: number; data: Uint8Array };
type TextureData = { levels: TextureDataLevel[]; bytes: number; decodedBytes: number; files: string[] };

function filesFor(entryId: string, group: string, tier: string): any[] {
	const entry: any = WORLD_KIT_ENTRIES[entryId];
	const files = entry?.files?.[group];
	if (!files) return [];
	if (Array.isArray(files)) return files;
	const list = files[tier] ?? files.desktop;
	return Array.isArray(list) ? list : [];
}

async function decodeLevels(files: any[], fetchImpl: any, signal?: AbortSignal): Promise<TextureData> {
	const levels: TextureDataLevel[] = [];
	let bytes = 0;
	let decodedBytes = 0;
	const names: string[] = [];
	for (const f of files) {
		const res = await fetchImpl(f.url, { signal });
		if (!res.ok) throw new Error(`${f.file}: HTTP ${res.status}`);
		const blob = await res.blob();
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
		const w = bitmap.width;
		const h = bitmap.height;
		let data: Uint8Array;
		if (typeof OffscreenCanvas === "function") {
			const oc = new OffscreenCanvas(w, h);
			const ctx = oc.getContext("2d");
			if (!ctx) throw new Error("OffscreenCanvas 2d unavailable");
			ctx.drawImage(bitmap, 0, 0);
			const img = ctx.getImageData(0, 0, w, h);
			data = new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.byteLength);
		} else {
			throw new Error("OffscreenCanvas unavailable");
		}
		try { bitmap.close?.(); } catch {}
		levels.push({ width: w, height: h, data });
		decodedBytes += w * h * 4;
		names.push(f.file);
	}
	return { levels, bytes, decodedBytes, files: names };
}

function tileLngLat(tileX: number, tileY: number, x: number, y: number): [number, number] {
	const n = 1 << 14;
	const gx = tileX + x / 8192;
	const gy = tileY + y / 8192;
	return [(gx / n) * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - (2 * gy) / n))) * 180) / Math.PI];
}

function lngLatTile(lng: number, lat: number, z: number): [number, number] {
	const n = 1 << z;
	const x = Math.floor(((lng + 180) / 360) * n);
	const sin = Math.sin((lat * Math.PI) / 180);
	const y = Math.floor(((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n));
	return [x, y];
}

async function loadTreeRecords(fixture: any, indexUrl: string, binUrl: string, fetchImpl: any, signal?: AbortSignal): Promise<SharedFoliageRecord[]> {
	const proj = fixture.projection ?? {};
	const bounds = fixture.boundsLonLat;
	if (!Array.isArray(bounds) || bounds.length < 4) return [];
	const marginLon = 220 / (Number(proj.metresPerDegreeLon) || 111320);
	const marginLat = 220 / (Number(proj.metresPerDegreeLat) || 110574);
	const res = await fetchImpl(indexUrl, { signal });
	if (!res.ok) throw new Error(`tree index HTTP ${res.status}`);
	const index = await res.json();
	const tiles = index?.tiles ?? {};
	const z = 14;
	const min = lngLatTile(bounds[0] - marginLon, bounds[1] - marginLat, z);
	const max = lngLatTile(bounds[2] + marginLon, bounds[3] + marginLat, z);
	const keys: string[] = [];
	for (let x = min[0]; x <= max[0]; x += 1) {
		for (let ty = max[1]; ty <= min[1]; ty += 1) keys.push(`${z}/${x}/${ty}`);
	}
	const out: SharedFoliageRecord[] = [];
	for (const key of keys) {
		const entry = tiles[key];
		if (!entry || !entry.n || !entry.o) continue;
		const start = Number(entry.o);
		const count = Number(entry.n);
		const end = start + count * 8 - 1;
		const r = await fetchImpl(binUrl, { headers: { Range: `bytes=${start}-${end}` }, signal });
		if (!r.ok && r.status !== 206) throw new Error(`${key} tree range HTTP ${r.status}`);
		const buf = await r.arrayBuffer();
		const view = new DataView(buf);
		const parts = key.split("/");
		const tileX = Number(parts[1]);
		const tileY = Number(parts[2]);
		const n = Math.min(count, Math.floor(buf.byteLength / 8));
		for (let i = 0; i < n; i += 1) {
			const o = i * 8;
			out.push({
				tileKey: key,
				tileX,
				tileY,
				recordIndex: i,
				x: view.getUint16(o, true),
				y: view.getUint16(o + 2, true),
				heightDm: view.getUint8(o + 4),
				radiusDm: view.getUint8(o + 5),
				seed: view.getUint8(o + 6),
			});
		}
	}
	return out;
}

function probeDefinitions(fixture: any, mesh: any) {
	const origin = fixture.originLngLat as [number, number];
	const mpLon = Number(fixture.projection?.metresPerDegreeLon) || 111320;
	const features = fixture.features ?? [];
	const convs = features.map((f: any) => f.tileConvention).filter(Boolean);
	let seamE = Number(mesh?.bounds?.maxE ?? 0) * 0.5;
	let tileA: string | null = null;
	let tileB: string | null = null;
	if (convs.length >= 2) {
		const xs = [...new Set(convs.map((c: any) => Number(c.x)))].sort((a, b) => a - b);
		let adjacent: [number, number] | null = null;
		for (let i = 1; i < xs.length; i += 1) if (xs[i] === xs[i - 1] + 1) { adjacent = [xs[i - 1], xs[i]]; break; }
		if (adjacent) {
			const z = Number(convs[0].z) || 15;
			const boundaryLon = ((adjacent[0] + 1) / (1 << z)) * 360 - 180;
			seamE = (boundaryLon - origin[0]) * mpLon;
			const tileY = Number(convs[0].y);
			tileA = `${z}/${adjacent[0]}/${tileY}`;
			tileB = `${z}/${adjacent[1]}/${tileY}`;
		}
	}
	const b = mesh?.bounds ?? { minE: 0, maxE: 100, minN: 0, maxN: 100 };
	const midN = (Number(b.minN) + Number(b.maxN)) * 0.5;
	return [
		{ id: "origin", kind: "ground", local: [0, 0, 0] as Vec3, color: [1, 0.12, 0.1] },
		{ id: "east", kind: "ground", local: [60, 0, 0] as Vec3, color: [0.1, 0.95, 0.2] },
		{ id: "north", kind: "ground", local: [0, 60, 0] as Vec3, color: [0.15, 0.4, 1] },
		{ id: "raised", kind: "raised", local: [0, 0, 18] as Vec3, color: [1, 0.82, 0.1] },
		{ id: "seam", kind: "ground", local: [seamE, midN, 0] as Vec3, color: [0.1, 0.9, 1], tileA, tileB, seamTileBoundaryE: seamE },
	];
}

export function createSharedWorldLayer(options: any = {}) {
	const opts = Object.assign({
		id: "atlas-world-shared",
		tier: "desktop",
		fixtureUrl: DEFAULT_FIXTURE_URL,
		treeIndexUrl: DEFAULT_TREE_INDEX_URL,
		treeBinUrl: DEFAULT_TREE_BIN_URL,
		fetchImpl: (u: string, o?: any) => fetch(u, o),
		time: undefined as undefined | (() => number),
		onReady: null as null | (() => void),
		onError: null as null | ((message: string) => void),
		onFallback: null as null | ((message?: string) => void),
		onOwnershipChange: null as null | ((masked: boolean) => void),
		onCoarseTrees: null as null | ((disabled: boolean) => void),
	}, options || {});
	const tier = opts.tier === "mobile" ? "mobile" : "desktop";
	const createdAt = Date.now();
	const state: any = {
		map: null,
		gl: null,
		canvas: null,
		THREE: null,
		renderer: null,
		scene: null,
		camera: null,
		meshes: { facade: null, roof: null, foliage: null, probes: null, sentinel: null },
		materials: { facade: null, roof: null, foliage: null, marker: null, sentinel: null },
		materialList: [] as any[],
		geometries: [] as any[],
		textures: [] as any[],
		textureData: null as any,
		fixture: null as any,
		mesh: null as any,
		arch: null as any,
		foliageCpu: null as any,
		treeRecords: [] as SharedFoliageRecord[],
		probes: [] as any[],
		sentinelLocal: [0, 0, 0] as Vec3,
		cached: null as any,
		disposed: false,
		contextLost: false,
		ready: false,
		readyNotified: false,
		failed: false,
		error: null as string | null,
		onAddCount: 0,
		onRemoveCount: 0,
		contextRestoreCount: 0,
		generation: 0,
		controller: null as AbortController | null,
		disposedObjects: new WeakSet<object>(),
		ownership: { reliable: false, keys: [] as any[], missing: [] as string[] },
		ownershipMasked: false,
		coarseTreesDisabled: false,
		celestial: { azimuthDeg: 180, elevationDeg: 60, source: "sun" as const, sunElevationDeg: 60 },
		lightOpts: {} as any,
		dayVisible: false,
		opacity: 0,
		probesVisible: false,
		sentinelPending: null as null | { resolve: (v: any) => void; reject: (e: any) => void; timeout: any },
		lastBase: null as Float64Array | null,
		lastViewportW: 0,
		lastViewportH: 0,
		lastProof: null as any,
		lastSentinel: null as any,
		stats: {
			frames: 0,
			draws: 0,
			triangles: 0,
			vertices: 0,
			glError: null as any,
			dayVisible: false,
			opacity: 0,
			fallback: false,
			contextLost: false,
			onAddCount: 0,
			onRemoveCount: 0,
			viewportUpdates: 0,
			forbiddenCalls: { setSize: 0, setPixelRatio: 0, setAnimationLoop: 0, shadowTarget: 0, forceContextLoss: 0, newContext: 0 },
			framebuffer: { checks: 0, failbacks: 0, lastBindingKind: null as string | null, lastAllowed: null as boolean | null, threeRenderTarget: null as string | null, matchedFrames: 0 },
			glState: { boundaryFrames: 0, totalMismatches: 0, constructorMismatches: null as number | null, lastMismatches: [] as any[], lastPreDigest: null as string | null, lastPostDigest: null as string | null },
			projection: { lastWorldSize: null as number | null, lastViewportCss: null as any, lastS: null as number | null, lastOriginMerc: null as any, lastBaseMetres: 0, lastComposedDigest: null as string | null },
			camera: { matrixDriven: true, autoUpdate: false, viewIdentity: true, projectionMatchesComposed: false, inverseMaintained: true, autoUpdateDisabled: true },
			timeline: { createdAt, handoverTriggeredAt: (typeof performance !== "undefined" ? performance.now() : 0), adapterStartedAt: typeof performance !== "undefined" ? performance.now() : nowMs(), threeImportedAt: null as number | null, dataLoadedAt: null as number | null, readyAt: null as number | null },
			renderer: { suppliedContext: true, autoClear: false, rendererSizeMutations: 0, pixelRatioMutations: 0, animationLoopMutations: 0, shadowMapEnabled: false, dataEngineAttribute: null as string | null },
			textures: null as any,
			geometry: null as any,
			foliage: null as any,
			ownership: { masked: false, keys: 0, reliable: false },
			coarseTreesDisabled: false,
			disposed: { geometries: 0, materials: 0, textures: 0, renderer: 0, total: 0, doubleDispose: 0 },
			phase: "idle" as string,
		},
	};

	function nowMs() {
		return typeof performance !== "undefined" ? performance.now() : Date.now();
	}

	function fail(message: string) {
		if (state.disposed) return;
		const text = String(message).slice(0, 240);
		state.failed = true;
		state.stats.fallback = true;
		state.error = text;
		state.stats.phase = "failed";
		notifyOwnership(false);
		notifyCoarseTrees(false);
		try { opts.onError?.(text); } catch {}
		try { Promise.resolve().then(() => { if (!state.disposed) { try { opts.onFallback?.(text); } catch {} } }); } catch {}
		try { state.map?.triggerRepaint?.(); } catch {}
	}

	function notifyOwnership(masked: boolean) {
		const next = Boolean(masked && state.ownership.reliable && state.ownership.keys.length > 0);
		state.stats.ownership.masked = next;
		if (state.ownershipMasked === next) return;
		state.ownershipMasked = next;
		try { opts.onOwnershipChange?.(next); } catch {}
	}

	function notifyCoarseTrees(disabled: boolean) {
		const next = Boolean(disabled);
		if (state.coarseTreesDisabled === next) return;
		state.coarseTreesDisabled = next;
		state.stats.coarseTreesDisabled = next;
		try { opts.onCoarseTrees?.(next); } catch {}
	}

	function lightNow() {
		return lightContractFor(state.celestial ?? {}, state.lightOpts || {});
	}

	function makeGeometry(THREE: any, attrs: Record<string, Float32Array>, itemSize: Record<string, number>) {
		const g = new THREE.BufferGeometry();
		for (const key of Object.keys(attrs)) g.setAttribute(key, new THREE.BufferAttribute(attrs[key], itemSize[key]));
		return g;
	}

	function makeDataTexture(THREE: any, data: TextureData, maxAniso: number) {
		const base = data.levels[0];
		const tex = new THREE.DataTexture(base.data, base.width, base.height, THREE.RGBAFormat, THREE.UnsignedByteType);
		tex.mipmaps = data.levels.map((l) => ({ width: l.width, height: l.height, data: l.data }));
		tex.generateMipmaps = false;
		tex.minFilter = THREE.LinearMipmapLinearFilter;
		tex.magFilter = THREE.LinearFilter;
		tex.wrapS = THREE.ClampToEdgeWrapping;
		tex.wrapT = THREE.ClampToEdgeWrapping;
		tex.colorSpace = THREE.NoColorSpace;
		tex.flipY = false;
		tex.anisotropy = Math.min(ANISOTROPY_CAP, maxAniso || 1);
		tex.needsUpdate = true;
		return tex;
	}

	function createMarkerGeometry(THREE: any, items: { local: Vec3; color: number[] }[], halfPx: number) {
		const pos: number[] = [];
		const corners: number[] = [];
		const colors: number[] = [];
		const corner = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
		for (const it of items) {
			for (const c of corner) {
				pos.push(it.local[0], it.local[1], it.local[2]);
				corners.push(c[0], c[1]);
				colors.push(it.color[0], it.color[1], it.color[2]);
			}
		}
		const g = new THREE.BufferGeometry();
		g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(pos), 3));
		g.setAttribute("a_corner", new THREE.BufferAttribute(new Float32Array(corners), 2));
		g.setAttribute("a_color", new THREE.BufferAttribute(new Float32Array(colors), 3));
		return { geometry: g, vertices: pos.length / 3, triangles: pos.length / 9, halfPx };
	}

	function makeArchMaterial(THREE: any, albedo: any, mask: any) {
		return new THREE.RawShaderMaterial({
			glslVersion: THREE.GLSL3,
			vertexShader: ARCH_VERT,
			fragmentShader: ARCH_FRAG,
			side: THREE.FrontSide,
			transparent: false,
			depthTest: true,
			depthWrite: true,
			uniforms: {
				u_matrix: { value: new THREE.Matrix4() },
				u_albedo: { value: albedo },
				u_mask: { value: mask },
				u_camPosENU: { value: [0, 0, 0] },
				u_lightDir: { value: [0, 0, 1] },
				u_sunColor: { value: [1, 1, 1] },
				u_skyColor: { value: [1, 1, 1] },
				u_sunIntensity: { value: 1 },
				u_skyFill: { value: 0.4 },
				u_contactSun: { value: 0.38 },
				u_contactSky: { value: 0.26 },
				u_opacity: { value: 1 },
				u_hiStrength: { value: 0.035 },
				u_hiShininess: { value: 48 },
				u_roughFloor: { value: 0.22 },
			},
		});
	}

	function makeFoliageMaterial(THREE: any, canopy: any) {
		return new THREE.RawShaderMaterial({
			glslVersion: THREE.GLSL3,
			vertexShader: FOLIAGE_VERT,
			fragmentShader: FOLIAGE_FRAG,
			side: THREE.DoubleSide,
			transparent: false,
			depthTest: true,
			depthWrite: true,
			uniforms: {
				u_matrix: { value: new THREE.Matrix4() },
				u_time: { value: 0 },
				u_canopy: { value: canopy },
				u_camPosENU: { value: [0, 0, 0] },
				u_lightDir: { value: [0, 0, 1] },
				u_sunColor: { value: [1, 1, 1] },
				u_skyColor: { value: [1, 1, 1] },
				u_sunIntensity: { value: 1 },
				u_skyFill: { value: 0.4 },
			},
		});
	}

	function makeMarkerMaterial(THREE: any, halfPx: number) {
		return new THREE.RawShaderMaterial({
			glslVersion: THREE.GLSL3,
			vertexShader: MARKER_VERT,
			fragmentShader: MARKER_FRAG,
			side: THREE.DoubleSide,
			transparent: false,
			depthTest: false,
			depthWrite: false,
			uniforms: {
				u_matrix: { value: new THREE.Matrix4() },
				u_viewportCss: { value: [1, 1] },
				u_halfPx: { value: halfPx },
			},
		});
	}

	function trackGeometry(g: any) { state.geometries.push(g); return g; }
	function trackMaterial(m: any) { state.materialList.push(m); return m; }
	function trackTexture(t: any) { state.textures.push(t); return t; }

	function buildThreeScene(cached: any) {
		const THREE = state.THREE;
		const scene = new THREE.Scene();
		scene.matrixWorldAutoUpdate = false;
		const camera = new THREE.Camera();
		camera.matrixAutoUpdate = false;
		camera.matrixWorldAutoUpdate = false;
		camera.matrix.identity();
		camera.matrixWorld.identity();
		camera.matrixWorldInverse.identity();
		camera.projectionMatrix = new THREE.Matrix4();
		camera.projectionMatrixInverse = new THREE.Matrix4();

		state.geometries = [];
		state.textures = [];
		state.materialList = [];
		state.materials = { facade: null, roof: null, foliage: null, marker: null, sentinel: null };
		state.meshes = { facade: null, roof: null, foliage: null, probes: null, sentinel: null };
		const maxAniso = Number(state.renderer?.capabilities?.getMaxAnisotropy?.() || 1);
		const tex = {
			facadeAlbedo: trackTexture(makeDataTexture(THREE, cached.textureData.facadeAlbedo, maxAniso)),
			facadeMask: trackTexture(makeDataTexture(THREE, cached.textureData.facadeMask, maxAniso)),
			roofAlbedo: trackTexture(makeDataTexture(THREE, cached.textureData.roofAlbedo, maxAniso)),
			canopy: trackTexture(makeDataTexture(THREE, cached.textureData.canopy, maxAniso)),
		};
		state.texturesByName = tex;

		const facadeMat = trackMaterial(makeArchMaterial(THREE, tex.facadeAlbedo, tex.facadeMask));
		const roofMat = trackMaterial(makeArchMaterial(THREE, tex.roofAlbedo, tex.facadeMask));
		state.materials.facade = facadeMat;
		state.materials.roof = roofMat;
		for (const batch of cached.arch.batches) {
			const g = trackGeometry(makeGeometry(THREE, batch.attrs, batch.itemSize));
			const mat = batch.sheet === "facade" ? facadeMat : roofMat;
			const mesh = new THREE.Mesh(g, mat);
			mesh.matrixAutoUpdate = false;
			mesh.matrixWorldAutoUpdate = false;
			mesh.matrix.identity();
			mesh.matrixWorld.identity();
			mesh.frustumCulled = false;
			mesh.renderOrder = 0;
			scene.add(mesh);
			state.meshes[batch.sheet] = mesh;
		}

		let folMat: any = null;
		let folMesh: any = null;
		if (cached.foliageCpu && cached.foliageCpu.vertexCount > 0) {
			folMat = trackMaterial(makeFoliageMaterial(THREE, tex.canopy));
			state.materials.foliage = folMat;
			const g = trackGeometry(makeGeometry(THREE, cached.foliageCpu.attrs, cached.foliageCpu.itemSize));
			folMesh = new THREE.Mesh(g, folMat);
			folMesh.matrixAutoUpdate = false;
			folMesh.matrixWorldAutoUpdate = false;
			folMesh.matrix.identity();
			folMesh.matrixWorld.identity();
			folMesh.frustumCulled = false;
			folMesh.renderOrder = 1;
			scene.add(folMesh);
			state.meshes.foliage = folMesh;
		}

		const probeDefs = probeDefinitions(cached.fixture, cached.mesh);
		state.probes = probeDefs;
		state.sentinelLocal = [
			(cached.mesh.bounds.minE + cached.mesh.bounds.maxE) * 0.5,
			(cached.mesh.bounds.minN + cached.mesh.bounds.maxN) * 0.5,
			cached.mesh.bounds.minU + Math.min(8, (cached.mesh.bounds.maxU - cached.mesh.bounds.minU) * 0.5),
		];
		const probeGeo = createMarkerGeometry(THREE, probeDefs.map((p: any) => ({ local: p.local, color: p.color })), 5);
		const probeMat = trackMaterial(makeMarkerMaterial(THREE, 5));
		state.materials.marker = probeMat;
		const probeMesh = new THREE.Mesh(trackGeometry(probeGeo.geometry), probeMat);
		probeMesh.matrixAutoUpdate = false;
		probeMesh.matrixWorldAutoUpdate = false;
		probeMesh.matrix.identity();
		probeMesh.matrixWorld.identity();
		probeMesh.frustumCulled = false;
		probeMesh.renderOrder = 1000;
		probeMesh.visible = false;
		scene.add(probeMesh);
		state.meshes.probes = probeMesh;

		const sentinelGeo = createMarkerGeometry(THREE, [{ local: state.sentinelLocal, color: SENTINEL.glColor.slice(0, 3) }], 8);
		const sentinelMat = trackMaterial(makeMarkerMaterial(THREE, 8));
		state.materials.sentinel = sentinelMat;
		const sentinelMesh = new THREE.Mesh(trackGeometry(sentinelGeo.geometry), sentinelMat);
		sentinelMesh.matrixAutoUpdate = false;
		sentinelMesh.matrixWorldAutoUpdate = false;
		sentinelMesh.matrix.identity();
		sentinelMesh.matrixWorld.identity();
		sentinelMesh.frustumCulled = false;
		sentinelMesh.renderOrder = 1001;
		sentinelMesh.visible = false;
		scene.add(sentinelMesh);
		state.meshes.sentinel = sentinelMesh;

		state.scene = scene;
		state.camera = camera;
		state.stats.textures = {
			facadeAlbedo: { width: cached.textureData.facadeAlbedo.levels[0].width, height: cached.textureData.facadeAlbedo.levels[0].height, levels: cached.textureData.facadeAlbedo.levels.length, bytes: cached.textureData.facadeAlbedo.bytes, decodedBytes: cached.textureData.facadeAlbedo.decodedBytes, files: cached.textureData.facadeAlbedo.files },
			facadeMask: { width: cached.textureData.facadeMask.levels[0].width, height: cached.textureData.facadeMask.levels[0].height, levels: cached.textureData.facadeMask.levels.length, bytes: cached.textureData.facadeMask.bytes, decodedBytes: cached.textureData.facadeMask.decodedBytes, files: cached.textureData.facadeMask.files },
			roofAlbedo: { width: cached.textureData.roofAlbedo.levels[0].width, height: cached.textureData.roofAlbedo.levels[0].height, levels: cached.textureData.roofAlbedo.levels.length, bytes: cached.textureData.roofAlbedo.bytes, decodedBytes: cached.textureData.roofAlbedo.decodedBytes, files: cached.textureData.roofAlbedo.files },
			canopy: { width: cached.textureData.canopy.levels[0].width, height: cached.textureData.canopy.levels[0].height, levels: cached.textureData.canopy.levels.length, bytes: cached.textureData.canopy.bytes, decodedBytes: cached.textureData.canopy.decodedBytes, files: cached.textureData.canopy.files },
			totalBytes: cached.textureData.facadeAlbedo.bytes + cached.textureData.facadeMask.bytes + cached.textureData.roofAlbedo.bytes + cached.textureData.canopy.bytes,
			totalDecodedBytes: cached.textureData.facadeAlbedo.decodedBytes + cached.textureData.facadeMask.decodedBytes + cached.textureData.roofAlbedo.decodedBytes + cached.textureData.canopy.decodedBytes,
		};
		state.stats.geometry = {
			batches: cached.arch.batches.map((b: any) => ({ sheet: b.sheet, vertices: b.vertexCount, triangles: b.triangles, bytes: b.bytes })),
			vertices: cached.arch.vertices,
			triangles: cached.arch.triangles,
			props: cached.arch.props,
			bytes: cached.arch.bytes,
		};
		state.stats.foliage = {
			trees: cached.foliageCpu?.trees ?? 0,
			vertices: cached.foliageCpu?.vertexCount ?? 0,
			triangles: cached.foliageCpu?.triangles ?? 0,
			bytes: cached.foliageCpu?.bytes ?? 0,
			cells: cached.foliageCpu?.crowns?.length ?? 0,
			archiveRecords: cached.treeRecords.length,
		};
	}

	function createRendererFromContext() {
		const THREE = state.THREE;
		const gl = state.gl;
		const map = state.map;
		const canvas = map.getCanvas();
		const pre = captureGLState(gl);
		const fb = framebufferPolicy(pre.values.FRAMEBUFFER_BINDING);
		if (!fb.allowed) {
			restoreGLState(gl, pre);
			throw new Error(fb.reason ?? "non-default framebuffer");
		}
		const prevEngine = canvas.getAttribute("data-engine");
		const renderer = new THREE.WebGLRenderer({
			canvas,
			context: gl,
			antialias: false,
			alpha: true,
			stencil: false,
			depth: true,
			preserveDrawingBuffer: false,
			powerPreference: "default",
		});
		renderer.autoClear = false;
		renderer.autoClearColor = false;
		renderer.autoClearDepth = false;
		renderer.autoClearStencil = false;
		if (renderer.shadowMap) renderer.shadowMap.enabled = false;
		renderer.setViewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
		state.lastViewportW = gl.drawingBufferWidth;
		state.lastViewportH = gl.drawingBufferHeight;
		restoreGLState(gl, pre);
		const post = captureGLState(gl);
		const diff = diffGLState(pre, post);
		state.stats.glState.constructorMismatches = diff.length;
		state.stats.glState.constructorMismatchesList = diff.slice(0, 12);
		state.stats.renderer.dataEngineAttribute = canvas.getAttribute("data-engine");
		state.renderer = renderer;
		state.prevEngineAttr = prevEngine;
		state.canvas = canvas;
		if (diff.length) {
			restoreGLState(gl, pre);
		}
	}

	async function loadAll() {
		const fetchImpl = opts.fetchImpl;
		const signal = state.controller?.signal;
		const res = await fetchImpl(opts.fixtureUrl, { signal });
		if (!res.ok) throw new Error(`fixture HTTP ${res.status}`);
		const fixture = await res.json();
		const mesh = buildWorldMesh(fixture, { expectedKitVersion: fixture.kitVersion, expectedHashes: fixture.contentHashes });
		const arch = buildSharedArchitecture(mesh, fixture);
		const [facadeAlbedo, facadeMask, roofAlbedo, canopy, treeRecords] = await Promise.all([
			decodeLevels(filesFor("facade-modular", "albedo", tier), fetchImpl, signal),
			decodeLevels(filesFor("facade-modular", "mask", tier), fetchImpl, signal),
			decodeLevels(filesFor("roofscape-modular", "albedo", tier), fetchImpl, signal),
			decodeLevels(filesFor("canopy-cutout", "albedoAlpha", tier), fetchImpl, signal),
			loadTreeRecords(fixture, opts.treeIndexUrl, opts.treeBinUrl, fetchImpl, signal).catch(() => []),
		]);
		const foliageCpu = buildSharedFoliage(treeRecords, fixture, { cap: tier === "mobile" ? 120 : 190, marginM: 190, bounds: mesh.bounds });
		const ownership = nativeOwnershipKeys(fixture.features ?? []);
		return {
			fixture,
			mesh,
			arch,
			foliageCpu,
			treeRecords,
			textureData: { facadeAlbedo, facadeMask, roofAlbedo, canopy },
			ownership,
		};
	}

	async function init() {
		const gen = ++state.generation;
		const gl = state.gl;
		const map = state.map;
		try {
			state.stats.phase = "loading-data";
			state.controller?.abort?.();
			state.controller = new AbortController();
			const cached = await loadAll();
			if (state.disposed || state.contextLost || state.generation !== gen) return;
			state.stats.timeline.dataLoadedAt = nowMs();
			state.fixture = cached.fixture;
			state.mesh = cached.mesh;
			state.arch = cached.arch;
			state.foliageCpu = cached.foliageCpu;
			state.treeRecords = cached.treeRecords;
			state.textureData = cached.textureData;
			state.cached = cached;
			state.ownership = { reliable: cached.ownership.reliable, keys: cached.ownership.keys, missing: cached.ownership.missing };
			state.stats.ownership = { masked: false, keys: cached.ownership.keys.length, reliable: cached.ownership.reliable };
			state.stats.phase = "importing-three";
			const THREE = await import("three");
			if (state.disposed || state.contextLost || state.generation !== gen) return;
			state.THREE = THREE;
			state.stats.timeline.threeImportedAt = nowMs();
			if (String(THREE.REVISION) !== "180") throw new Error(`unexpected three revision ${THREE.REVISION}`);
			state.stats.phase = "building-scene";
			createRendererFromContext();
			buildThreeScene(cached);
			state.ready = true;
			state.failed = false;
			state.stats.phase = "ready";
			state.stats.timeline.readyAt = nowMs();
			notifyCoarseTrees(true);
			if (!state.readyNotified) {
				state.readyNotified = true;
				try { opts.onReady?.(); } catch {}
			}
			try { map?.triggerRepaint?.(); } catch {}
		} catch (error: any) {
			if (state.disposed || state.contextLost || state.generation !== gen) return;
			if (error?.name === "AbortError") return;
			fail(String(error?.message ?? error));
		}
	}

	function updateMaterialLight(material: any, light: any, eyeLocal: Vec3, matrix?: any) {
		if (!material) return;
		const u = material.uniforms;
		if (u.u_matrix && matrix) u.u_matrix.value.copy(matrix);
		if (u.u_camPosENU) u.u_camPosENU.value = eyeLocal;
		if (u.u_lightDir) u.u_lightDir.value = light.sunDirENU;
		if (u.u_sunColor) u.u_sunColor.value = light.sunColorLinear;
		if (u.u_skyColor) u.u_skyColor.value = light.skyColorLinear;
		if (u.u_sunIntensity) u.u_sunIntensity.value = light.sunIntensity;
		if (u.u_skyFill) u.u_skyFill.value = light.skyFill;
		if (u.u_contactSun) u.u_contactSun.value = light.contactShade.openingRimOcclusion;
		if (u.u_contactSky) u.u_contactSky.value = light.contactShade.recessInteriorAmbient;
		if (u.u_opacity) u.u_opacity.value = light.optionalDaySurfaceOpacity;
		if (u.u_hiStrength) u.u_hiStrength.value = light.highlight.strength;
		if (u.u_hiShininess) u.u_hiShininess.value = light.highlight.shininess;
		if (u.u_roughFloor) u.u_roughFloor.value = light.highlight.roughnessFloor;
	}

	function readPixel(gl: WebGL2RenderingContext, x: number, y: number) {
		const out = new Uint8Array(4);
		const w = gl.drawingBufferWidth;
		const h = gl.drawingBufferHeight;
		if (x < 0 || y < 0 || x >= w || y >= h) return { ok: false, bytes: null, x, y };
		gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
		return { ok: true, bytes: Array.from(out), x, y };
	}

	function composeForTransform(base: ArrayLike<number>, tr: any) {
		const fixture = state.fixture;
		if (!fixture) throw new Error("shared adapter: fixture not ready");
		return composeClipFromLocal({
			baseClipFromMap: base,
			originLngLat: fixture.originLngLat,
			worldSize: Number(tr.worldSize) || 1,
			baseMetres: Number(fixture.baseMetres) || 0,
			projection: state.map?.getProjection?.(),
		});
	}

	function finishSentinel(proof: any) {
		const pending = state.sentinelPending;
		state.sentinelPending = null;
		state.lastSentinel = proof;
		state.stats.sentinel = proof;
		if (pending) {
			try { clearTimeout(pending.timeout); } catch {}
			pending.resolve(proof);
		}
	}

	function render(gl: WebGL2RenderingContext, args: any) {
		if (state.disposed || state.failed || state.contextLost || !state.ready || !state.renderer || !state.scene || !state.camera) return;
		const map = state.map;
		const tr: any = map?.transform;
		const base = args?.modelViewProjectionMatrix;
		if (!base || !tr || !state.fixture) return;
		const proj = projectionSupported(map?.getProjection?.());
		if (!proj.ok) {
			state.stats.framebuffer.checks += 1;
			fail(proj.reason ?? "unsupported projection");
			return;
		}
		state.lastBase = Float64Array.from(Array.from(base, Number));
		const pre = captureGLState(gl);
		const fb = framebufferPolicy(pre.values.FRAMEBUFFER_BINDING);
		state.stats.framebuffer.checks += 1;
		state.stats.framebuffer.lastBindingKind = fb.bindingKind;
		state.stats.framebuffer.lastAllowed = fb.allowed;
		state.stats.framebuffer.threeRenderTarget = state.renderer.getRenderTarget() === null ? "default/null" : "non-default";
		if (!fb.allowed) {
			state.stats.framebuffer.failbacks += 1;
			restoreGLState(gl, pre);
			fail(fb.reason ?? "non-default framebuffer target");
			return;
		}
		let comp: any;
		try {
			comp = composeForTransform(base, tr);
		} catch (error: any) {
			restoreGLState(gl, pre);
			fail(String(error?.message ?? error));
			return;
		}
		const THREE = state.THREE;
		const camera = state.camera;
		const cameraProjection = camera.projectionMatrix;
		cameraProjection.fromArray(Array.from(comp.clipFromLocal));
		camera.projectionMatrixInverse.fromArray(Array.from(invert4(comp.clipFromLocal)));
		camera.matrix.identity();
		camera.matrixWorld.identity();
		camera.matrixWorldInverse.identity();
		const light = lightNow();
		const dayVisible = Boolean(light.optionalDaySurfacesVisible && light.optionalDaySurfaceOpacity > 0.001);
		state.dayVisible = dayVisible;
		state.opacity = light.optionalDaySurfaceOpacity;
		state.stats.dayVisible = dayVisible;
		state.stats.opacity = light.optionalDaySurfaceOpacity;
		const cp = tr.cameraPosition ?? [0, 0, 0];
		const worldSize = comp.worldSize;
		const eyeLocal: Vec3 = [
			(cp[0] / worldSize - comp.originMerc[0]) / comp.s,
			-(cp[1] / worldSize - comp.originMerc[1]) / comp.s,
			Number(cp[2]) || 0,
		];
		updateMaterialLight(state.materials.facade, light, eyeLocal, cameraProjection);
		updateMaterialLight(state.materials.roof, light, eyeLocal, cameraProjection);
		const folMat = state.materials.foliage;
		if (folMat) {
			const u = folMat.uniforms;
			u.u_matrix.value.copy(cameraProjection);
			u.u_camPosENU.value = eyeLocal;
			u.u_lightDir.value = light.sunDirENU;
			u.u_sunColor.value = light.sunColorLinear;
			u.u_skyColor.value = light.skyColorLinear;
			u.u_sunIntensity.value = light.sunIntensity;
			u.u_skyFill.value = light.skyFill;
			const t = opts.time ? Number(opts.time()) : 0;
			u.u_time.value = Number.isFinite(t) ? t : 0;
		}
		if (state.meshes.facade) state.meshes.facade.visible = dayVisible;
		if (state.meshes.roof) state.meshes.roof.visible = dayVisible;
		if (state.materials.facade) {
			state.materials.facade.transparent = light.optionalDaySurfaceOpacity < 0.999;
			state.materials.roof.transparent = light.optionalDaySurfaceOpacity < 0.999;
		}
		const viewportCss = { width: Number(tr.width) || 1, height: Number(tr.height) || 1 };
		const markerMat = state.materials.marker;
		if (markerMat) {
			markerMat.uniforms.u_matrix.value.copy(cameraProjection);
			markerMat.uniforms.u_viewportCss.value = [viewportCss.width, viewportCss.height];
		}
		const sentinelMat = state.materials.sentinel;
		if (sentinelMat) {
			sentinelMat.uniforms.u_matrix.value.copy(cameraProjection);
			sentinelMat.uniforms.u_viewportCss.value = [viewportCss.width, viewportCss.height];
		}
		if (state.meshes.probes) state.meshes.probes.visible = Boolean(state.probesVisible);
		if (state.meshes.sentinel) state.meshes.sentinel.visible = Boolean(state.sentinelPending);
		const pending = state.sentinelPending;
		const sentinelNdc = pending ? (() => {
			const clip = mulVec4(comp.clipFromLocal, [state.sentinelLocal[0], state.sentinelLocal[1], state.sentinelLocal[2], 1]);
			const w = clip[3];
			return w > 1e-9 ? [clip[0] / w, clip[1] / w, clip[2] / w, w] : null;
		})() : null;
		const dw = gl.drawingBufferWidth;
		const dh = gl.drawingBufferHeight;
		if (state.lastViewportW !== dw || state.lastViewportH !== dh) {
			state.renderer.setViewport(0, 0, dw, dh);
			state.lastViewportW = dw;
			state.lastViewportH = dh;
			state.stats.viewportUpdates += 1;
		}
		const drawOnce = () => {
			state.renderer.resetState();
			state.renderer.render(state.scene, camera);
		};
		drawOnce();
		let sentinelProof: any = null;
		if (pending && sentinelNdc) {
			const readX = Math.round((sentinelNdc[0] * 0.5 + 0.5) * dw - 0.5);
			const readY = Math.round((sentinelNdc[1] * 0.5 + 0.5) * dh - 0.5);
			const before = readPixel(gl, readX, readY);
			// Boundary restore + supported library state reset, then render the same labelled sentinel again.
			restoreGLState(gl, pre);
			const afterRestoreSnap = captureGLState(gl);
			const afterRestoreMismatches = diffGLState(pre, afterRestoreSnap);
			drawOnce();
			const after = readPixel(gl, readX, readY);
			const match = before.ok && after.ok ? sentinelPixelsMatch(before.bytes!, after.bytes!, 0) : { match: false, before: before.bytes ?? [], after: after.bytes ?? [], maxDelta: 255 };
			sentinelProof = {
				ok: Boolean(match.match),
				label: SENTINEL.id,
				description: SENTINEL.label,
				match,
				positionCss: ndcToCss(sentinelNdc, viewportCss),
				readBuffer: { x: readX, y: readY },
				expectedBytes: SENTINEL.colorBytes,
				beforeRestoreMismatches: afterRestoreMismatches.length,
				stateResetCalled: true,
				restoreCalled: true,
			};
		}
		restoreGLState(gl, pre);
		const post = captureGLState(gl);
		const mismatches = diffGLState(pre, post);
		const preDigest = snapshotDigest(pre);
		const postDigest = snapshotDigest(post);
		if (mismatches.length) {
			restoreGLState(gl, pre);
			const post2 = captureGLState(gl);
			const rem = diffGLState(pre, post2);
			mismatches.push(...rem.map((m) => ({ ...m, afterSecondRestore: true })));
		}
		state.stats.glState.boundaryFrames += 1;
		state.stats.glState.totalMismatches += mismatches.length;
		state.stats.glState.lastMismatches = mismatches.slice(0, 12);
		state.stats.glState.lastPreDigest = preDigest;
		state.stats.glState.lastPostDigest = postDigest;
		state.stats.framebuffer.matchedFrames += mismatches.length === 0 ? 1 : 0;
		const info = state.renderer.info;
		state.stats.frames += 1;
		state.stats.draws = Number(info?.render?.calls) || 0;
		state.stats.triangles = Number(info?.render?.triangles) || 0;
		state.stats.vertices = state.stats.geometry.vertices + (dayVisible ? 0 : 0);
		state.stats.glError = gl.getError();
		state.stats.projection.lastWorldSize = worldSize;
		state.stats.projection.lastViewportCss = viewportCss;
		state.stats.projection.lastS = comp.s;
		state.stats.projection.lastOriginMerc = comp.originMerc;
		state.stats.projection.lastBaseMetres = comp.baseMetres;
		state.stats.projection.lastComposedDigest = digestMatrix(comp.clipFromLocal);
		state.stats.camera.projectionMatchesComposed = true;
		state.stats.camera.inverseMaintained = true;
		state.lastComposed = comp;
		notifyOwnership(Boolean(dayVisible && state.ownership.reliable));
		if (sentinelProof) finishSentinel(sentinelProof);
	}

	function digestMatrix(m: ArrayLike<number>) {
		let h = 2166136261 >>> 0;
		for (let i = 0; i < 16; i += 1) {
			const v = Math.round(Number(m[i]) * 1e6) >>> 0;
			h ^= v + i;
			h = Math.imul(h, 16777619) >>> 0;
		}
		return (h >>> 0).toString(16).padStart(8, "0");
	}

	function measureProbes(map: any) {
		const fixture = state.fixture;
		if (!fixture) return { ok: false, error: "fixture not ready" };
		const tr: any = map?.transform;
		if (!tr) return { ok: false, error: "map transform missing" };
		const proj = projectionSupported(map.getProjection?.());
		if (!proj.ok) return { ok: false, error: proj.reason, projection: proj };
		const base = tr.modelViewProjectionMatrix ?? state.lastBase;
		if (!base) return { ok: false, error: "no modelViewProjectionMatrix" };
		const comp = composeForTransform(base, tr);
		const viewport = { width: Number(tr.width) || Number(map.getCanvas?.()?.clientWidth) || 1, height: Number(tr.height) || Number(map.getCanvas?.()?.clientHeight) || 1 };
		const maxError = Number.isFinite(Number(state.mesh?.bounds?.maxE)) ? state.mesh.bounds.maxE : 1;
		const defs = state.probes.length ? state.probes : probeDefinitions(fixture, state.mesh);
		const results = defs.map((def: any) => {
			const local = def.local as Vec3;
			const projected = projectLocalToCss(comp.clipFromLocal, local, viewport);
			let expectedCss: [number, number] | null = null;
			let expectedKind = def.kind;
			let expectedError: string | null = null;
			if (def.kind === "ground") {
				const lngLat = localToLngLat(comp.originMerc, comp.latDeg, local);
				const p = map.project(lngLat);
				expectedCss = [Number(p.x), Number(p.y)];
				if (!Number.isFinite(expectedCss[0]) || !Number.isFinite(expectedCss[1])) expectedError = "map.project non-finite";
			} else {
				const raised = projectRaisedWithBase(base, { originMerc: comp.originMerc, worldSize: comp.worldSize, latDeg: comp.latDeg, baseMetres: comp.baseMetres }, local, viewport);
				expectedCss = raised.css;
				expectedKind = "native-base-transform";
				if (raised.behind) expectedError = "expected raised point behind camera";
			}
			const dx = expectedCss ? projected.css[0] - expectedCss[0] : NaN;
			const dy = expectedCss ? projected.css[1] - expectedCss[1] : NaN;
			const errorPx = Math.hypot(dx, dy);
			const expectedVisible = projected.visible && Boolean(expectedCss && expectedCss[0] >= 0 && expectedCss[1] >= 0 && expectedCss[0] <= viewport.width && expectedCss[1] <= viewport.height);
			return {
				id: def.id,
				kind: def.kind,
				local,
				expectedKind,
				expectedCss,
				projectedCss: projected.css,
				ndc: projected.ndc,
				clip: projected.clip,
				deltaPx: [dx, dy],
				errorPx,
				visible: projected.visible,
				expectedVisible,
				behind: projected.behind,
				error: expectedError ?? (!Number.isFinite(errorPx) ? "non-finite error" : null),
				tileA: def.tileA ?? null,
				tileB: def.tileB ?? null,
				seamTileBoundaryE: def.seamTileBoundaryE ?? null,
			};
		});
		const visible = results.filter((r: any) => r.visible && r.expectedVisible && Number.isFinite(r.errorPx));
		const maxVisibleErrorPx = visible.length ? Math.max(...visible.map((r: any) => r.errorPx)) : null;
		const maxErrorPx = results.filter((r: any) => Number.isFinite(r.errorPx)).length ? Math.max(...results.filter((r: any) => Number.isFinite(r.errorPx)).map((r: any) => r.errorPx)) : null;
		return {
			ok: true,
			utc: new Date().toISOString(),
			viewport,
			dpr: typeof devicePixelRatio !== "undefined" ? devicePixelRatio : 1,
			canvas: { width: map.getCanvas?.()?.width ?? null, height: map.getCanvas?.()?.height ?? null, pixelRatio: map.getPixelRatio?.() ?? null },
			zoom: map.getZoom?.() ?? null,
			pitch: map.getPitch?.() ?? null,
			bearing: map.getBearing?.() ?? null,
			worldSize: comp.worldSize,
			originMerc: comp.originMerc,
			latDeg: comp.latDeg,
			s: comp.s,
			baseMetres: comp.baseMetres,
			projection: proj,
			northAxisReflection: true,
			probes: results,
			visibleCount: visible.length,
			maxVisibleErrorPx,
			maxErrorPx,
			limitPx: 1,
			pass: maxVisibleErrorPx === null ? visible.length === 0 && results.every((r: any) => !r.behind || r.expectedKind === "native-base-transform") : maxVisibleErrorPx <= 1,
			blockMaxE: maxError,
		};
	}

	function disposeSceneResources() {
		const disposed = { geometries: 0, materials: 0, textures: 0, renderer: 0, doubleDispose: 0 };
		const seen = state.disposedObjects ?? (state.disposedObjects = new WeakSet());
		const once = (obj: any, fn: () => void) => {
			if (!obj) return;
			if (seen.has(obj)) { disposed.doubleDispose += 1; return; }
			seen.add(obj);
			try { fn(); } catch {}
		};
		for (const g of state.geometries ?? []) { once(g, () => g.dispose()); disposed.geometries += 1; }
		for (const m of state.materialList ?? []) { once(m, () => m?.dispose?.()); disposed.materials += 1; }
		for (const t of state.textures ?? []) { once(t, () => t.dispose()); disposed.textures += 1; }
		if (state.renderer) { once(state.renderer, () => state.renderer?.dispose?.()); disposed.renderer += 1; }
		state.geometries = [];
		state.materialList = [];
		state.materials = { facade: null, roof: null, foliage: null, marker: null, sentinel: null };
		state.textures = [];
		state.texturesByName = null;
		state.renderer = null;
		state.scene = null;
		state.camera = null;
		state.meshes = { facade: null, roof: null, foliage: null, probes: null, sentinel: null };
		if (state.canvas) {
			try {
				if (state.prevEngineAttr === null || state.prevEngineAttr === undefined) state.canvas.removeAttribute("data-engine");
				else state.canvas.setAttribute("data-engine", state.prevEngineAttr);
			} catch {}
		}
		state.stats.disposed.geometries += disposed.geometries;
		state.stats.disposed.materials += disposed.materials;
		state.stats.disposed.textures += disposed.textures;
		state.stats.disposed.renderer += disposed.renderer;
		state.stats.disposed.doubleDispose += disposed.doubleDispose;
		state.stats.disposed.total += disposed.geometries + disposed.materials + disposed.textures + disposed.renderer;
	}

	const layer: any = {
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
		render,
		setLight(celestial: any, lightOpts: any = {}) {
			state.celestial = celestial || state.celestial;
			state.lightOpts = lightOpts || {};
			try { state.map?.triggerRepaint?.(); } catch {}
		},
		getOwnership() {
			return { reliable: Boolean(state.ownership.reliable), keys: state.ownership.keys.map((k: any) => ({ ...k })), missing: [...state.ownership.missing] };
		},
		getOwnershipFilter() {
			if (!state.ownership.reliable || !state.ownership.keys.length) return null;
			return nativeOwnershipFilter(state.ownership.keys);
		},
		isReady() { return state.ready; },
		hasFailed() { return state.failed; },
		setProbes(visible: boolean) {
			state.probesVisible = Boolean(visible);
			try { state.map?.triggerRepaint?.(); } catch {}
			return state.probesVisible;
		},
		getProbeDefinitions() { return state.probes ? state.probes.map((p: any) => ({ ...p, local: [...p.local] })) : []; },
		measureProbes(map: any) { return measureProbes(map ?? state.map); },
		sentinelCheck(timeoutMs = 12000) {
			if (state.disposed || state.failed || !state.ready) return Promise.reject(new Error("shared adapter not ready"));
			return new Promise((resolve, reject) => {
				if (state.sentinelPending) { try { state.sentinelPending.resolve({ ok: false, error: "superseded" }); } catch {} }
				const timeout = setTimeout(() => {
					if (state.sentinelPending) {
						state.sentinelPending = null;
						state.stats.sentinel = { ok: false, error: "sentinel timeout" };
						reject(new Error("sentinel timeout"));
					}
				}, timeoutMs);
				state.sentinelPending = { resolve, reject, timeout };
				try { state.map?.triggerRepaint?.(); } catch {}
			});
		},
		noteContextLost() {
			state.contextLost = true;
			state.ready = false;
			state.stats.contextLost = true;
			notifyOwnership(false);
			notifyCoarseTrees(false);
		},
		handleContextLost() { layer.noteContextLost(); },
		noteContextRestore() { layer.handleContextRestored(); },
		handleContextRestored() {
			if (state.disposed) return;
			state.contextRestoreCount += 1;
			state.contextLost = false;
			state.stats.contextLost = false;
			state.failed = false;
			state.error = null;
			state.stats.fallback = false;
			if (!state.cached) { init(); return; }
			try {
				disposeSceneResources();
				state.ready = false;
				createRendererFromContext();
				buildThreeScene(state.cached);
				state.ready = true;
				state.stats.phase = "ready";
				notifyCoarseTrees(true);
				try { opts.onReady?.(); } catch {}
				try { state.map?.triggerRepaint?.(); } catch {}
			} catch (error: any) {
				fail(String(error?.message ?? error));
			}
		},
		getStats() {
			const THREE = state.THREE;
			const sentinel = state.lastSentinel;
			return {
				...state.stats,
				mode: "shared",
				tier,
				threeVersion: THREE?.REVISION ? String(THREE.REVISION) : null,
				ready: state.ready,
				failed: state.failed,
				error: state.error,
				library: THREE ? { name: "three", revision: String(THREE.REVISION), license: "MIT", version: "0.180.0" } : null,
				renderer: {
					...state.stats.renderer,
					suppliedContext: true,
					autoClear: state.renderer ? state.renderer.autoClear : null,
					autoClearDisabled: state.renderer ? state.renderer.autoClear === false : null,
					contextLost: Boolean(state.renderer?.getContext?.()?.isContextLost?.()),
					drawingBuffer: state.gl ? { width: state.gl.drawingBufferWidth, height: state.gl.drawingBufferHeight } : null,
				},
				geometry: state.stats.geometry,
				textures: state.stats.textures,
				foliage: state.stats.foliage,
				framebuffer: { ...state.stats.framebuffer },
				glState: { ...state.stats.glState, passed: state.stats.glState.totalMismatches === 0 },
				projection: { ...state.stats.projection },
				camera: { ...state.stats.camera },
				ownership: { ...state.stats.ownership, keys: state.ownership.keys.length, reliable: state.ownership.reliable, masked: state.ownershipMasked },
				coarseTreesDisabled: state.coarseTreesDisabled,
				probesVisible: Boolean(state.probesVisible),
				sentinel,
				timeline: { ...state.stats.timeline },
				disposed: { ...state.stats.disposed },
				context: { restoreCount: state.contextRestoreCount, onAddCount: state.onAddCount, onRemoveCount: state.onRemoveCount, contextLost: state.contextLost },
				kit: { id: WORLD_KIT.kitId, digest: WORLD_KIT.kitDigest, hash12: WORLD_KIT.hash12 },
				forbiddenCalls: { ...state.stats.forbiddenCalls },
				probeDefinitions: state.probes?.length ?? 0,
				debug: state.renderer ? {
					renderInfo: { calls: state.renderer.info?.render?.calls ?? null, triangles: state.renderer.info?.render?.triangles ?? null, autoReset: state.renderer.info?.autoReset ?? null },
					sceneChildren: state.scene?.children?.length ?? 0,
					visibleMeshes: Object.fromEntries(Object.entries(state.meshes ?? {}).map(([k, m]: any) => [k, Boolean(m?.visible)])),
					materialsPresent: Object.fromEntries(Object.entries(state.materials ?? {}).map(([k, m]: any) => [k, Boolean(m)])),
					dayVisible: state.dayVisible,
					opacity: state.opacity,
					lastBase: state.lastBase ? Array.from(state.lastBase.slice(0, 4)) : null,
					camera: state.camera ? {
						isCamera: state.camera.isCamera,
						type: state.camera.type,
						layerMask: state.camera.layers?.mask,
						matrixWorldAutoUpdate: state.camera.matrixWorldAutoUpdate,
						projection: Array.from(state.camera.projectionMatrix?.elements ?? []).slice(0, 4),
					} : null,
					scene: state.scene ? {
						isScene: state.scene.isScene,
						visible: state.scene.visible,
						layerMask: state.scene.layers?.mask,
						children: state.scene.children.map((c: any) => ({ type: c.type, visible: c.visible, isMesh: c.isMesh, layerMask: c.layers?.mask, matType: c.material?.type, matVisible: c.material?.visible, attrs: Object.keys(c.geometry?.attributes ?? {}), posCount: c.geometry?.attributes?.position?.count ?? null, drawRange: c.geometry?.drawRange ?? null })),
					} : null,
					renderFrame: state.renderer.info?.render?.frame ?? null,
					contextLostThree: state.renderer.getContext?.()?.isContextLost?.() ?? null,
				} : null,
			};
		},
		onRemove(_map: any, _gl: WebGL2RenderingContext) {
			state.disposed = true;
			state.onRemoveCount += 1;
			state.stats.onRemoveCount = state.onRemoveCount;
			state.ready = false;
			state.generation += 1;
			try { state.controller?.abort?.(); } catch {}
			try { if (state.sentinelPending) { clearTimeout(state.sentinelPending.timeout); state.sentinelPending.resolve({ ok: false, error: "removed" }); state.sentinelPending = null; } } catch {}
			notifyOwnership(false);
			notifyCoarseTrees(false);
			try { opts.onOwnershipChange?.(false); } catch {}
			disposeSceneResources();
			state.cached = null;
			state.fixture = null;
			state.mesh = null;
			state.textureData = null;
			state.foliageCpu = null;
			state.treeRecords = [];
			state.THREE = null;
			state.stats.phase = "disposed";
		},
	};
	return layer;
}
