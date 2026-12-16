/**
 * P06d dev-only world diagnostics + asset/tier planning (pure CPU, no telemetry).
 *
 * Counts draw calls/triangles/bytes, records ownership swaps and texture/tier budgets per
 * ablation. The browser layer exposes a snapshot of this through `__atlasMap.world`; nothing
 * here sends data anywhere.
 */
import { WORLD_KIT_ENTRIES } from "./kit-manifest.ts";
import { architectureEnabled, foliageEnabled, type WorldMode } from "./foliage.ts";

export type KitTier = "desktop" | "mobile";

export const WORLD_DRAW_BUDGET = 8;
/** Ownership gaps that cannot be closed from the archive data alone (recorded, not hidden). */
export const WORLD_OWNERSHIP_GAPS = {
	roofMesh: {
		archive: "roofmesh.bin",
		checkedTiles: ["15/8422/14506", "15/8423/14506"],
		seamHits: 0,
		action: "no native mask needed; roofmesh remains untouched",
	},
	roofDetail: {
		archive: "roofs.pmtiles",
		layers: ["roof-rim", "roof-step", "roof-ridge", "roof-gear", "roof-openings"],
		checkedTiles: ["15/8422/14506", "15/8423/14506"],
		reason: "roof-detail archive has no per-feature id (id 0) and its property tuples (e.g. roof 22/h 1680) match unrelated buildings, so the replaced seam features cannot be isolated reliably; native layers are left untouched and this ownership gap is recorded.",
		action: "leave native roof-detail layers untouched; gap recorded",
	},
} as const;

export const WORLD_LAYER_DRAWS = {
	architectureMax: 2, // facade sheet batch + roof sheet batch (props are merged into roof)
	foliageMax: 4, // broadleaf leaves + palm leaves + broadleaf contact + palm contact
	bothMax: 6,
} as const;

export function selectKitTier(phone: boolean): KitTier {
	return phone ? "mobile" : "desktop";
}

function fileList(entry: any, group: string, tier: KitTier): any[] {
	const files = entry?.files?.[group];
	if (!files) return [];
	const list = Array.isArray(files) ? files : files[tier];
	return Array.isArray(list) ? list : [];
}

export type WorldAssetPlan = {
	mode: WorldMode;
	tier: KitTier;
	families: {
		facade?: { albedo: any[]; mask: any[] };
		roofscape?: { albedo: any[] };
		canopy?: { albedoAlpha: any[] };
	};
	textures: { family: string; group: string; files: any[] }[];
	requests: string[];
	fileCount: number;
	transferBytes: number;
	decodedBytes: number;
	estimatedGpuBytes: number;
	expectedDraws: number;
};

/**
 * Plan only the families an ablation needs. Architecture never requests canopy; foliage never
 * requests facade/roof; both requests all three. Bytes are the exact manifest file bytes and the
 * decoded count is conservative RGBA8 width*height*4 per retained mip level.
 */
export function planWorldAssets(mode: WorldMode, tier: KitTier, entries: Record<string, any> = WORLD_KIT_ENTRIES): WorldAssetPlan {
	const families: WorldAssetPlan["families"] = {};
	const textures: WorldAssetPlan["textures"] = [];
	const add = (family: string, key: "facade" | "roofscape" | "canopy", group: string, entryId: string) => {
		const files = fileList(entries[entryId], group, tier);
		if (!files.length) return;
		const obj = (families as any)[key] ?? {};
		obj[group] = files;
		(families as any)[key] = obj;
		textures.push({ family, group, files });
	};
	if (architectureEnabled(mode)) {
		add("facade-albedo", "facade", "albedo", "facade-modular");
		add("facade-mask", "facade", "mask", "facade-modular");
		add("roofscape-albedo", "roofscape", "albedo", "roofscape-modular");
	}
	if (foliageEnabled(mode)) add("canopy-albedoAlpha", "canopy", "albedoAlpha", "canopy-cutout");
	const allFiles = textures.flatMap((t) => t.files);
	let transferBytes = 0;
	let decodedBytes = 0;
	for (const f of allFiles) {
		transferBytes += Number(f.bytes) || 0;
		const dims = Array.isArray(f.dimensions) ? f.dimensions : [0, 0];
		decodedBytes += (Number(dims[0]) || 0) * (Number(dims[1]) || 0) * 4;
	}
	const expectedDraws = mode === "both" ? WORLD_LAYER_DRAWS.bothMax : mode === "architecture" ? WORLD_LAYER_DRAWS.architectureMax : WORLD_LAYER_DRAWS.foliageMax;
	return {
		mode,
		tier,
		families,
		textures,
		requests: allFiles.map((f) => f.url),
		fileCount: allFiles.length,
		transferBytes,
		decodedBytes,
		estimatedGpuBytes: decodedBytes,
		expectedDraws,
	};
}

export type OwnershipKey = {
	height: number;
	source: string;
	tone: number;
	roof: number;
	wall: number;
	canonicalId?: string;
};

/**
 * Composite property key for features in the heights archive. The archive has no feature id
 * (`id` is 0), so the centroid-hash wall/roof values plus height/source/tone are the stable
 * key across tiles and zooms. Missing/unknown fields make the key unreliable.
 */
export function nativeOwnershipKeys(features: any[] = []): { reliable: boolean; keys: OwnershipKey[]; missing: string[] } {
	const keys: OwnershipKey[] = [];
	const missing: string[] = [];
	for (const f of features) {
		// Synthetic test/diagnostic fixtures have no native archive record to replace; they never
		// contribute an ownership tuple (and must not make a real fixture's key list unreliable).
		if (f?.synthetic === true) continue;
		const p = f?.properties ?? {};
		const ok = Number.isFinite(Number(p.height)) && typeof p.source === "string" && Number.isFinite(Number(p.tone)) && Number.isFinite(Number(p.roof)) && Number.isFinite(Number(p.wall));
		if (!ok) {
			missing.push(String(f?.canonicalId ?? f?.featureId ?? "unknown"));
			continue;
		}
		keys.push({
			height: Number(p.height),
			source: String(p.source),
			tone: Number(p.tone),
			roof: Number(p.roof),
			wall: Number(p.wall),
			canonicalId: f?.canonicalId ?? f?.featureId,
		});
	}
	return { reliable: keys.length > 0 && missing.length === 0, keys, missing };
}

/** MapLibre filter excluding only the exact replaced building records; null when empty. */
export function nativeOwnershipFilter(keys: OwnershipKey[]): any[] | null {
	if (!keys?.length) return null;
	const clauses = keys.map((k) => [
		"all",
		["==", ["get", "height"], k.height],
		["==", ["get", "source"], k.source],
		["==", ["get", "tone"], k.tone],
		["==", ["get", "roof"], k.roof],
		["==", ["get", "wall"], k.wall],
	]);
	return ["!", ["any", ...clauses]];
}

export function createWorldDiagnostics(options: { mode: WorldMode; tier: KitTier }) {
	const state = {
		mode: options.mode,
		tier: options.tier,
		ownership: { masked: false, keys: 0, layerIds: [] as string[] },
		lod: null as any,
		memory: null as any,
		fallbacks: [] as { layer: string; reason: string; atMs: number }[],
		frames: 0,
		draws: 0,
		lastDraws: 0,
		triangles: 0,
		instances: 0,
		marks: [] as { name: string; atMs: number; detail?: any }[],
	};
	return {
		setOwnership(masked: boolean, keys: number, layerIds: string[]) {
			state.ownership = { masked: Boolean(masked), keys, layerIds: [...layerIds] };
		},
		setLod(lod: any) {
			state.lod = lod;
		},
		setMemory(memory: any) {
			state.memory = memory;
		},
		recordFallback(layer: string, reason: string) {
			state.fallbacks.push({ layer, reason: String(reason).slice(0, 240), atMs: Math.round(performance.now()) });
			if (state.fallbacks.length > 32) state.fallbacks.shift();
		},
		recordFrame(draws: number, triangles = 0, instances = 0) {
			state.frames += 1;
			state.lastDraws = Math.max(0, Number(draws) || 0);
			state.draws += state.lastDraws;
			state.triangles = Math.max(0, Number(triangles) || 0);
			state.instances = Math.max(0, Number(instances) || 0);
		},
		mark(name: string, detail?: any) {
			state.marks.push({ name, atMs: Math.round(performance.now()), detail });
			if (state.marks.length > 64) state.marks.shift();
		},
		snapshot() {
			return JSON.parse(JSON.stringify(state));
		},
	};
}
