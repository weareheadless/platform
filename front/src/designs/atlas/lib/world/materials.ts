/**
 * P06b world material + light contract — pure CPU, deterministic, no DOM/GL/requests.
 *
 * Maps the P06a `BlockMesh` material groups (wall, slab-edge, interior-shadow, roof-cap,
 * parapet, roof-prop) onto the new P06b derived kit (`kit-manifest.ts`) and exposes the
 * common light contract used by the diagnostic renderer and later P06c/d passes.
 *
 * P06a `mesh.ts` is not modified: its groups already carry per-feature contiguous
 * feature+material ranges and its wall/roof UVs are already world metres (cumulative edge U,
 * metres above base V, roof dominant axis), so a per-feature seed + pure UV remap is enough.
 * The only contract note is that per-draw uniform state (feature seed, openingMode) is
 * supplied by the draw loop for each existing group; no new mesh field is required.
 */
import { clockPalette } from "../clock.mjs";
import { WORLD_KIT, WORLD_KIT_ENTRIES } from "./kit-manifest.ts";

export type MaterialKey = "wall" | "slab-edge" | "interior-shadow" | "roof-cap" | "parapet" | "roof-prop";
export type OpeningMode = "recessed" | "material-only" | "deferred";

/** Anisotropy cap shared by both future native A and Three.js B paths. */
export const ANISOTROPY_CAP = 8;

/** World-metre repeat periods (metres per repeat). Never screen UVs. */
export const REPEAT_PERIODS = {
	wallU: 3.6,
	wallV: 3.0,
	roofSurface: 4.0,
	slabEdgeU: 3.6,
	slabEdgeV: 3.0,
	interior: 2.0,
	roofProp: 1.0,
	seaBroad: 18.0,
	seaFine: 2.4,
	ground: 6.0,
	canopyGrain: 12.0,
} as const;

export const KIT = {
	id: WORLD_KIT.kitId,
	digest: WORLD_KIT.kitDigest,
	hash12: WORLD_KIT.hash12,
	baseUrl: WORLD_KIT.baseUrl,
	entries: WORLD_KIT_ENTRIES,
} as const;

export type IslandRect = { u0: number; v0: number; u1: number; v1: number; cell: number };

function entryFor(family: "facade-modular" | "roofscape-modular" | "canopy-cutout") {
	return WORLD_KIT_ENTRIES[family];
}

/** Normalised atlas UV rect for one 4x4 cell island (constant at every retained mip level). */
export function islandRectFor(family: "facade-modular" | "roofscape-modular" | "canopy-cutout", cell: number): IslandRect {
	const entry = entryFor(family);
	const layout = entry.layout;
	if (!layout) throw new Error(`kit entry ${family} has no atlas layout`);
	const cols = layout.grid[0];
	const xr = layout.normalizedUvRect.x;
	const yr = layout.normalizedUvRect.y;
	const col = cell % cols;
	const row = Math.floor(cell / cols);
	const cw = 1 / cols;
	const ch = 1 / layout.grid[1];
	return {
		cell,
		u0: (col + xr[0]) * cw,
		v0: (row + yr[0]) * ch,
		u1: (col + xr[1]) * cw,
		v1: (row + yr[1]) * ch,
	};
}

/** A repeating module wraps within the tile (fract) BEFORE atlas remap; never clamps across neighbours. */
export function wrapRepeat(worldMetres: number, periodMetres: number): number {
	const t = worldMetres / periodMetres;
	return t - Math.floor(t);
}

export function remapRepeatToIsland(
	uMetres: number,
	vMetres: number,
	periodU: number,
	periodV: number,
	rect: IslandRect,
	opts: { flipV?: boolean; offsetU?: number; offsetV?: number } = {},
): [number, number] {
	const fu = wrapRepeat(uMetres + (opts.offsetU ?? 0) * periodU, periodU);
	let fv = wrapRepeat(vMetres + (opts.offsetV ?? 0) * periodV, periodV);
	if (opts.flipV) fv = 1 - fv;
	return [rect.u0 + fu * (rect.u1 - rect.u0), rect.v0 + fv * (rect.v1 - rect.v0)];
}

/** Sample a clamped prop island rect; caller supplies local wrapped 0..1 coordinates. */
export function remapLocalToIsland(u01: number, v01: number, rect: IslandRect): [number, number] {
	const su = u01 - Math.floor(u01);
	const sv = v01 - Math.floor(v01);
	return [rect.u0 + su * (rect.u1 - rect.u0), rect.v0 + sv * (rect.v1 - rect.v0)];
}

function mix32(seed: number, salt: number): number {
	let x = (seed >>> 0) ^ Math.imul(salt >>> 0, 0x9e3779b1);
	x ^= x >>> 16;
	x = Math.imul(x, 0x85ebca6b) >>> 0;
	x ^= x >>> 13;
	x = Math.imul(x, 0xc2b2ae35) >>> 0;
	x ^= x >>> 16;
	return x >>> 0;
}

export const FACADE_ISLANDS = {
	// 3 bay columns x 4 floor rows occupy cols 0..2 of the 4x4 cell grid; col 3 holds solid/interior/pad.
	bayCells: [0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14],
	solidCells: [3, 7],
	interiorCell: 11,
	paddingCell: 15,
	columns: 3,
	rows: 4,
} as const;

export const ROOF_ISLANDS = {
	surfaceCells: [0, 1, 2, 3],
	propCells: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
} as const;

export const CANOPY_ISLANDS = {
	cells: [0, 1, 2, 3, 4, 5, 6, 7],
} as const;

/** Deterministic facade island: bay modules for material-only walls, solid plaster for authored recesses. */
export function facadeIslandFor(seed: number, openingMode: OpeningMode): number {
	if (openingMode === "material-only") {
		const col = mix32(seed, 0x11) % FACADE_ISLANDS.columns;
		const row = mix32(seed, 0x22) % FACADE_ISLANDS.rows;
		return row * 4 + col;
	}
	return FACADE_ISLANDS.solidCells[mix32(seed, 0x33) % FACADE_ISLANDS.solidCells.length];
}

/** Deterministic roof surface island + offset; stable per feature seed, varies neighbours. */
export function roofArrangementFor(seed: number): { cell: number; offsetU: number; offsetV: number; quantizedKey: string } {
	const cell = ROOF_ISLANDS.surfaceCells[mix32(seed, 0x44) % ROOF_ISLANDS.surfaceCells.length];
	const o = mix32(seed, 0x55);
	const offsetU = ((o & 255) + 0.5) / 256;
	const offsetV = (((o >>> 8) & 255) + 0.5) / 256;
	const qU = Math.round(offsetU * 8) % 8;
	const qV = Math.round(offsetV * 8) % 8;
	return { cell, offsetU, offsetV, quantizedKey: `${cell}:${qU}:${qV}` };
}

export function roofIslandFor(seed: number): number {
	return roofArrangementFor(seed).cell;
}

/** Material binding table: which derived sheet and colour space each P06a material group consumes. */
export type MaterialBinding = {
	material: MaterialKey;
	sheet: "facade-modular" | "roofscape-modular" | "sea-water-planes";
	channel: "albedo" | "albedoAlpha" | "surface";
	colorSpace: "sRGB-albedo" | "linear-data";
	maskSheet: "facade-modular" | null;
	uvMode: "wall" | "roof" | "interior" | "prop" | "sea";
	sampleMask: boolean;
	contactShade: "recess" | "opening-mask" | "none";
};

export function materialBindingFor(material: MaterialKey, openingMode: OpeningMode = "recessed"): MaterialBinding {
	switch (material) {
		case "wall":
			return {
				material,
				sheet: "facade-modular",
				channel: "albedo",
				colorSpace: "sRGB-albedo",
				maskSheet: "facade-modular",
				uvMode: "wall",
				sampleMask: openingMode === "material-only",
				contactShade: openingMode === "material-only" ? "opening-mask" : "recess",
			};
		case "slab-edge":
			return { material, sheet: "roofscape-modular", channel: "surface", colorSpace: "sRGB-albedo", maskSheet: null, uvMode: "wall", sampleMask: false, contactShade: "none" };
		case "interior-shadow":
			return { material, sheet: "facade-modular", channel: "albedo", colorSpace: "sRGB-albedo", maskSheet: "facade-modular", uvMode: "interior", sampleMask: true, contactShade: "recess" };
		case "roof-cap":
			return { material, sheet: "roofscape-modular", channel: "surface", colorSpace: "sRGB-albedo", maskSheet: null, uvMode: "roof", sampleMask: false, contactShade: "none" };
		case "parapet":
			return { material, sheet: "roofscape-modular", channel: "surface", colorSpace: "sRGB-albedo", maskSheet: null, uvMode: "roof", sampleMask: false, contactShade: "none" };
		case "roof-prop":
			return { material, sheet: "roofscape-modular", channel: "surface", colorSpace: "sRGB-albedo", maskSheet: null, uvMode: "prop", sampleMask: false, contactShade: "none" };
	}
}

export type MaterialSamplePlan = {
	material: MaterialKey;
	openingMode: OpeningMode;
	binding: MaterialBinding;
	cell: number;
	rect: IslandRect;
	periodU: number;
	periodV: number;
	flipV: boolean;
	offsetU: number;
	offsetV: number;
	sheetUrl: string;
	desktopUrl: string;
	mobileUrl: string;
	maskUrl: string | null;
	anisotropyCap: number;
};

/** Resolve a material draw group to atlas rect, repeat period, URLs and channel rules. */
export function planMaterial(material: MaterialKey, seed: number, openingMode: OpeningMode = "recessed"): MaterialSamplePlan {
	const binding = materialBindingFor(material, openingMode);
	const family = binding.sheet;
	const entry = WORLD_KIT_ENTRIES[family];
	let cell: number;
	let periodU: number;
	let periodV: number;
	let flipV = false;
	let offsetU = 0;
	let offsetV = 0;
	if (material === "wall") {
		cell = facadeIslandFor(seed, openingMode);
		periodU = REPEAT_PERIODS.wallU;
		periodV = REPEAT_PERIODS.wallV;
		flipV = true; // base V=0 samples island bottom (spandrel), rises to opening
	} else if (material === "slab-edge") {
		cell = ROOF_ISLANDS.surfaceCells[mix32(seed, 0x66) % ROOF_ISLANDS.surfaceCells.length];
		periodU = REPEAT_PERIODS.slabEdgeU;
		periodV = REPEAT_PERIODS.slabEdgeV;
		flipV = true;
	} else if (material === "interior-shadow") {
		cell = FACADE_ISLANDS.interiorCell;
		periodU = REPEAT_PERIODS.interior;
		periodV = REPEAT_PERIODS.interior;
		flipV = true;
	} else if (material === "roof-cap" || material === "parapet") {
		const arr = roofArrangementFor(seed ^ (material === "parapet" ? 0x9a : 0));
		cell = arr.cell;
		periodU = REPEAT_PERIODS.roofSurface;
		periodV = REPEAT_PERIODS.roofSurface;
		offsetU = arr.offsetU;
		offsetV = arr.offsetV;
	} else {
		cell = ROOF_ISLANDS.propCells[mix32(seed, 0x77) % ROOF_ISLANDS.propCells.length];
		periodU = REPEAT_PERIODS.roofProp;
		periodV = REPEAT_PERIODS.roofProp;
	}
	const rect = islandRectFor(family, cell);
	const chrome = material === "wall" || material === "interior-shadow" ? chromePair(family, binding.channel) : { desktop: fileUrl(entry, "desktop"), mobile: fileUrl(entry, "mobile") };
	return {
		material,
		openingMode,
		binding,
		cell,
		rect,
		periodU,
		periodV,
		flipV,
		offsetU,
		offsetV,
		sheetUrl: chrome.desktop,
		desktopUrl: chrome.desktop,
		mobileUrl: chrome.mobile,
		maskUrl: chrome.mask ?? null,
		anisotropyCap: ANISOTROPY_CAP,
	};
}

function fileUrl(entry: any, variant: "desktop" | "mobile"): string {
	// entries store files as {albedo:{desktop:[...]}, mask:{...}} or {albedoAlpha:{...}} or {albedo:[...]}
	const files = entry.files ?? {};
	const albedo = files.albedo ?? files.albedoAlpha ?? files;
	if (Array.isArray(albedo)) return albedo[0].url;
	if (Array.isArray(albedo[variant])) return albedo[variant][0].url;
	if (albedo.desktop && Array.isArray(albedo.desktop)) return albedo.desktop[0].url;
	throw new Error(`no runtime file for ${entry.id} ${variant}`);
}

function chromePair(family: "facade-modular", channel: "albedo" | "albedoAlpha" | "surface"): { desktop: string; mobile: string; mask: string | null } {
	const entry = WORLD_KIT_ENTRIES[family];
	const files = entry.files as any;
	const albedo = files.albedo ?? files.albedoAlpha;
	const mask = files.mask;
	const pick = (grp: any, variant: "desktop" | "mobile") => {
		if (Array.isArray(grp)) return grp[0].url;
		const v = grp[variant];
		return Array.isArray(v) ? v[0].url : v;
	};
	return {
		desktop: pick(albedo, "desktop"),
		mobile: pick(albedo, "mobile"),
		mask: mask ? pick(mask, "desktop") : null,
	};
}

/** Full per-vertex/per-pixel UV plan inputs; the shader does the fract/remap so seams are continuous. */
export function sampleUV(plan: MaterialSamplePlan, meshU: number, meshV: number): [number, number] {
	const worldU = meshU;
	const worldV = meshV;
	const fu = wrapRepeat(worldU + plan.offsetU * plan.periodU, plan.periodU);
	let fv = wrapRepeat(worldV + plan.offsetV * plan.periodV, plan.periodV);
	if (plan.flipV) fv = 1 - fv;
	return [plan.rect.u0 + fu * (plan.rect.u1 - plan.rect.u0), plan.rect.v0 + fv * (plan.rect.v1 - plan.rect.v0)];
}

/** World-metre ground UV with a local-origin offset stable across tiles (same geographic point -> same UV). */
export function tileOriginMetres(lng: number, lat: number): [number, number] {
	const latRef = 20.211;
	const E = lng * 111320 * Math.cos((latRef * Math.PI) / 180);
	const N = lat * 110574;
	return [E, N];
}

export function worldGrainUV(originLngLat: [number, number], localENU: [number, number], periodMeters: number, scale: number, offsetMetres: [number, number] = [0, 0]): [number, number] {
	const [E0, N0] = tileOriginMetres(originLngLat[0], originLngLat[1]);
	const e = E0 + localENU[0] + offsetMetres[0];
	const n = N0 + localENU[1] + offsetMetres[1];
	return [e / (periodMeters * scale), n / (periodMeters * scale)];
}

export function groundWorldUV(originLngLat: [number, number], localENU: [number, number], offsetMetres: [number, number] = [0, 0]): [number, number] {
	return worldGrainUV(originLngLat, localENU, REPEAT_PERIODS.ground, 1, offsetMetres);
}

export function canopyWorldUV(originLngLat: [number, number], localENU: [number, number], offsetMetres: [number, number] = [0, 0]): [number, number] {
	return worldGrainUV(originLngLat, localENU, REPEAT_PERIODS.canopyGrain, 1, offsetMetres);
}

// ---------------------------------------------------------------- colour spaces & channels

/** Decode one sRGB byte/unit value to linear exactly once (if already unit 0..1 pass flag). */
export function srgbToLinear(v: number | [number, number, number]): number | [number, number, number] {
	if (Array.isArray(v)) return [srgbToLinear(v[0]) as number, srgbToLinear(v[1]) as number, srgbToLinear(v[2]) as number];
	const s = v > 1 ? v / 255 : v;
	return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

export function linearToSrgb(v: number | [number, number, number]): number | [number, number, number] {
	if (Array.isArray(v)) return [linearToSrgb(v[0]) as number, linearToSrgb(v[1]) as number, linearToSrgb(v[2]) as number];
	const x = Math.min(1, Math.max(0, v));
	const s = x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
	return Math.min(255, Math.max(0, Math.round(s * 255)));
}

/** Albedo textures are sRGB; decode once in shader/CPU. Masks/roughness/normals are linear. */
export const COLOR_SPACE_CONTRACT = {
	albedo: "sRGB — decoded once to linear before lighting; output encoded once to framebuffer bytes; no automatic second tone map",
	masksRoughnessNormals: "linear data — never sRGB-decoded",
	framebuffer: "RGBA8 display-referred framebuffer bytes, manual sRGB encode once, no tone map",
} as const;

/** Sea normal map convention: T=+U, B=+V, handedness +1, OpenGL green = +V up. */
export const NORMAL_MAP_CONTRACT = {
	channelPacking: "R=n.x*0.5+0.5, G=n.y*0.5+0.5, B=roughness, A=height",
	tangentHandedness: 1,
	normalYSign: "+V up (OpenGL green up)",
	tangent: "+U",
	bitangent: "+V",
} as const;

export function decodeNormalXY(rByte: number, gByte: number): [number, number, number] {
	let x = (rByte / 255) * 2 - 1;
	let y = (gByte / 255) * 2 - 1;
	const len2 = x * x + y * y;
	if (len2 > 1) {
		const inv = 1 / Math.sqrt(len2);
		x *= inv;
		y *= inv;
	}
	const z = Math.sqrt(Math.max(0, 1 - x * x - y * y));
	return [x, y, z];
}

// ---------------------------------------------------------------- sky / sea interfaces

export function skyUV(azimuthDeg: number, elevationDeg: number): [number, number] {
	const u = azimuthDeg / 360;
	const v = (90 - Math.min(90, Math.max(0, elevationDeg))) / 90;
	return [u - Math.floor(u), Math.min(1, Math.max(0, v))];
}

export const SKY_STRIP_INTERFACE = {
	entry: WORLD_KIT_ENTRIES["sky-cloud-density"],
	desktopUrl: worldFiles("sky-cloud-density").desktop,
	mobileUrl: worldFiles("sky-cloud-density").mobile,
	channel: "R linear density 0..1 (G=B replicated; consume R)",
	wrapS: "REPEAT",
	wrapT: "CLAMP_TO_EDGE",
	u: "azimuthDeg / 360 (clockwise from north, wrap repeat)",
	v: "(90 - elevationDeg) / 90; file row 0 top = zenith, last row = horizon (UNPACK_FLIP_Y=false)",
	noBlackGap: "derived from raw top cloud band only; raw middle gap rejected; interior max low row run 0",
} as const;

export const SEA_SHEET_INTERFACE = {
	entry: WORLD_KIT_ENTRIES["sea-water-planes"],
	desktopUrl: worldFiles("sea-water-planes").desktop,
	mobileUrl: worldFiles("sea-water-planes").mobile,
	scalesM: [REPEAT_PERIODS.seaBroad, REPEAT_PERIODS.seaFine],
	channels: "R normalX, G normalY(+V up), B roughness, A height (all linear)",
	wrap: "REPEAT both axes",
} as const;

function worldFiles(id: string): { desktop: string; mobile: string } {
	const entry = WORLD_KIT_ENTRIES[id] as any;
	const files = entry.files;
	const pick = (v: "desktop" | "mobile") => {
		const rec = Array.isArray(files) ? files : files[v] ?? files.desktop ?? files;
		if (Array.isArray(rec)) return rec[0].url;
		if (rec && rec[0]) return rec[0].url;
		return files[v][0].url;
	};
	// explicit shapes from kit-manifest
	if (id === "sky-cloud-density") {
		return { desktop: files.desktop[0].url, mobile: files.mobile[0].url };
	}
	if (id === "sea-water-planes") {
		return { desktop: files.desktop[0].url, mobile: files.mobile[0].url };
	}
	return { desktop: pick("desktop"), mobile: pick("mobile") };
}

// ---------------------------------------------------------------- light contract

export type Celestial = {
	azimuthDeg: number;
	elevationDeg: number;
	source?: "sun" | "moon" | "ambient";
	intensityScale?: number;
	/** Optional solar elevation for the clock/day blend; when the light is the moon the
	 *  live caller passes the sun's elevation here so night stays the night palette. */
	sunElevationDeg?: number;
};

export function sunDirectionENU(azimuthDeg: number, elevationDeg: number): [number, number, number] {
	const az = (azimuthDeg * Math.PI) / 180;
	const el = (elevationDeg * Math.PI) / 180;
	return [Math.sin(az) * Math.cos(el), Math.cos(az) * Math.cos(el), Math.sin(el)];
}

function hexToLinear(hex: string): [number, number, number] {
	const n = parseInt(hex.slice(1), 16);
	const r = ((n >> 16) & 255) / 255;
	const g = ((n >> 8) & 255) / 255;
	const b = (n & 255) / 255;
	return srgbToLinear([r, g, b]) as [number, number, number];
}

function smoothstep(a: number, b: number, x: number): number {
	const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
	return t * t * (3 - 2 * t);
}

/**
 * Existing cinematic day blend from `clock.mjs` (`cinematicBlend`: clamp((elev-4)/16)).
 * Optional day world surfaces fade with it and are hidden once it reaches zero.
 */
export function optionalDayBlend(elevationDeg: number): number {
	return smoothstep(4, 20, elevationDeg);
}

/**
 * Common world light contract: consumes `clock.mjs` + live celestial light; one sun direction,
 * diffuse sky fill, restrained highlights, contact shade at recesses, no double shadows.
 * Framebuffer convention: linear lighting then one manual sRGB encode; no automatic tone map.
 */
export function lightContractFor(celestial: Celestial, opts: { day?: "sunny" | "model" | "landscape"; cinematic?: boolean } = {}) {
	const source = celestial.source ?? "sun";
	const elevationDeg = celestial.elevationDeg;
	const azimuthDeg = celestial.azimuthDeg;
	// Day/night palette and the optional day-surface blend follow the sun's elevation. At night
	// the live light is the moon, whose elevation can be positive; the caller passes the sun's
	// elevation so day surfaces still hide and the night windows remain. Historical callers
	// without `sunElevationDeg` keep the original single-elevation behaviour.
	const dayElevationDeg = Number.isFinite(celestial.sunElevationDeg) ? Number(celestial.sunElevationDeg) : elevationDeg;
	const clock = clockPalette(dayElevationDeg, { day: opts.day ?? "sunny", cinematic: opts.cinematic ?? false });
	const isMoon = source === "moon";
	const isAmbient = source === "ambient";
	const az = isAmbient ? 0 : azimuthDeg;
	const el = isAmbient ? 72 : elevationDeg;
	const cameraFacing = source === "sun";
	// Match map-client applyClockLight conventions for the far surface light, but keep one sun.
	const lightColorHex = isMoon ? "#b9cbe8" : isAmbient ? "#e8c9a4" : clock.light.color;
	const lightIntensity = isMoon ? 0.05 + 0.1 * (celestial.intensityScale ?? 0.5) : isAmbient ? 0.3 : clock.light.intensity;
	const skyColorHex = clock.mesh.skyColor;
	const skyFill = isMoon ? 0.16 : clock.mesh.skyFill;
	const dayBlend = optionalDayBlend(dayElevationDeg);
	const optionalDaySurfacesVisible = dayBlend > 0.001;
	const optionalDaySurfaceOpacity = dayBlend;
	const nativeWindowsVisibility = clock.windows;
	const nativeWindowColorLinear = hexToLinear(clock.openings.color);
	const nightFactor = clock.night;
	const nightDayAlbedoInhibited = nightFactor >= 0.5 || dayBlend <= 0.001;
	return {
		source,
		azimuthDeg: az,
		elevationDeg: el,
		dayElevationDeg,
		sunDirENU: sunDirectionENU(az, el),
		sunColorLinear: hexToLinear(lightColorHex),
		sunIntensity: lightIntensity,
		skyColorLinear: hexToLinear(skyColorHex),
		skyFill,
		hemisphereGroundTint: 0.34,
		ambientFloor: 0.02,
		contactShade: {
			recessInteriorAmbient: 0.26,
			openingRimOcclusion: 0.38,
			drivenByAuthoredGeometry: true,
			noPhotographicInteriors: true,
		},
		highlight: { strength: 0.035, shininess: 48, restrained: true, roughnessFloor: 0.22 },
		doubleShadow: false,
		doubleShadowPolicy: "world mesh receives direct sun + sky fill only; existing baked ground shade is not applied to the mesh",
		optionalDaySurfaceOpacity,
		optionalDaySurfacesVisible,
		nativeWindowsVisibility,
		nativeWindowColorLinear,
		nightFactor,
		nightDayAlbedoInhibited,
		exposure: 1,
		tonemap: "none",
		framebufferEncode: "sRGB encode once",
		anisotropyCap: ANISOTROPY_CAP,
		clockName: clock.name,
		clockLightColorHex: lightColorHex,
		clockSkyColorHex: skyColorHex,
	};
}

export type LightContract = ReturnType<typeof lightContractFor>;

export type ShadeSample = {
	normalENU: [number, number, number];
	albedoLinear: [number, number, number];
	roughness: number;
	occlusion?: number;
	contactShade?: boolean;
	viewDirENU?: [number, number, number];
};

/** Reference CPU shading matching the diagnostic shader (linear in, linear out). */
export function shadeWorldSample(sample: ShadeSample, light: LightContract): [number, number, number] {
	const n = sample.normalENU;
	const nl = Math.hypot(n[0], n[1], n[2]) || 1;
	const nx = n[0] / nl, ny = n[1] / nl, nz = n[2] / nl;
	const s = light.sunDirENU;
	const ndl = Math.max(0, nx * s[0] + ny * s[1] + nz * s[2]);
	const hemi = 0.5 + 0.5 * nz;
	const occlusion = sample.occlusion ?? 1;
	const contact = sample.contactShade ? light.contactShade.recessInteriorAmbient : 1;
	const skyTerm = light.skyFill * hemi * (1 - light.hemisphereGroundTint + light.hemisphereGroundTint * (0.5 + 0.5 * nz));
	let v: [number, number, number] = sample.viewDirENU ?? [-s[0], -s[1], -s[2]];
	const vl = Math.hypot(v[0], v[1], v[2]) || 1;
	v = [v[0] / vl, v[1] / vl, v[2] / vl];
	const h = [s[0] + v[0], s[1] + v[1], s[2] + v[2]];
	const hl = Math.hypot(h[0], h[1], h[2]) || 1;
	const ndh = Math.max(0, (nx * h[0] + ny * h[1] + nz * h[2]) / hl);
	const shin = Math.max(4, light.highlight.shininess / Math.max(light.highlight.roughnessFloor, sample.roughness));
	const spec = light.highlight.strength * Math.pow(ndh, shin) * light.sunIntensity * ndl * occlusion;
	const diffuseSun = light.sunIntensity * ndl * occlusion;
	const diffuseSky = Math.max(skyTerm, light.ambientFloor) * occlusion;
	const out: [number, number, number] = [0, 0, 0];
	for (let c = 0; c < 3; c += 1) {
		out[c] = sample.albedoLinear[c] * (light.sunColorLinear[c] * diffuseSun + light.skyColorLinear[c] * diffuseSky * contact) + spec * light.sunColorLinear[c];
	}
	return out;
}

export { FACADE_ISLANDS as FACADE_ATLAS_ISLANDS };
