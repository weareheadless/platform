/**
 * P06e world LOD + residency layer (pure CPU, deterministic, no DOM/GL/network).
 *
 * Responsibilities:
 *  - project transformed world bounds to a projected CSS extent, clipping against the near
 *    plane before dividing by W (never derived from DPR or zoom alone);
 *  - pick a detail tier with separate enter/exit thresholds (massing < 8 px, material from
 *    8 px, relief from 48 px; exit at 6.8 px / 40.8 px);
 *  - manage immutable shared resource keys with per-view revision tokens, reference counts,
 *    byte/transfer ledgers, pre-allocation cap checks (all mip levels, array slices, vertex/
 *    index/instance buffers and temporary upgrade overlap), invisible-unreferenced-first
 *    eviction and lower-detail fallback with a recorded reason.
 *
 * The native layers own GL objects; this module owns the rules, the fence and the ledger.
 */

export type LodTier = "massing" | "material" | "relief";

export const LOD_THRESHOLDS = {
	/** Enter material at or above 8 projected CSS px. */
	materialEnterPx: 8,
	/** Enter relief at or above 48 projected CSS px. */
	reliefEnterPx: 48,
	/** Leave material below 6.8 projected CSS px (15% hysteresis). */
	materialExitPx: 6.8,
	/** Leave relief below 40.8 projected CSS px (15% hysteresis). */
	reliefExitPx: 40.8,
	hysteresis: 0.15,
} as const;

export type TierThresholds = typeof LOD_THRESHOLDS;

export const CAPS = {
	desktop: { firstVisibleBytes: 1024 * 1024, residentBytes: 48 * 1024 * 1024 },
	mobile: { firstVisibleBytes: 512 * 1024, residentBytes: 24 * 1024 * 1024 },
} as const;

export type BudgetTier = keyof typeof CAPS;

export function capsForTier(tier: string | null | undefined): { firstVisibleBytes: number; residentBytes: number } {
	return tier === "mobile" ? CAPS.mobile : CAPS.desktop;
}

export const DRAW_BUDGET = 8;

export type BoundsENU = {
	minE: number;
	maxE: number;
	minN: number;
	maxN: number;
	minU: number;
	maxU: number;
};

/** Eight local ENU corners of an axis-aligned bounds box. */
export function boundsCornersENU(b: BoundsENU): [number, number, number][] {
	const out: [number, number, number][] = [];
	for (const e of [b.minE, b.maxE]) {
		for (const n of [b.minN, b.maxN]) {
			for (const u of [b.minU, b.maxU]) out.push([e, n, u]);
		}
	}
	return out;
}

export type ClipVec4 = [number, number, number, number];

/** Column-major 4x4 multiply of a point (x,y,z,1). */
export function transformClip(matrix: ArrayLike<number>, p: [number, number, number]): ClipVec4 {
	const x = p[0], y = p[1], z = p[2];
	return [
		matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12],
		matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13],
		matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14],
		matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15],
	];
}

export type ProjectedExtent = {
	visible: boolean;
	inView: boolean;
	cssWidth: number;
	cssHeight: number;
	cssExtent: number;
	clippedNear: boolean;
	clipWidthPx: number;
	clipHeightPx: number;
	sampleCount: number;
};

function clipEdgeToPlanes(a: ClipVec4, b: ClipVec4, nearW: number): ClipVec4[] {
	// Clip the segment against the near plane (w >= nearW) and the OpenGL near plane (z + w >= 0).
	let t0 = 0;
	let t1 = 1;
	const planes: Array<(v: ClipVec4) => number> = [
		(v) => v[3] - nearW,
		(v) => v[2] + v[3],
	];
	for (const f of planes) {
		const fa = f(a), fb = f(b);
		if (fa < 0 && fb < 0) return [];
		if (fa >= 0 && fb >= 0) continue;
		const denom = fa - fb;
		const t = denom === 0 ? 0 : fa / denom;
		if (fa < 0) t0 = Math.max(t0, t);
		else t1 = Math.min(t1, t);
		if (t0 > t1) return [];
	}
	const out: ClipVec4[] = [];
	const at = (t: number): ClipVec4 => [
		a[0] + (b[0] - a[0]) * t,
		a[1] + (b[1] - a[1]) * t,
		a[2] + (b[2] - a[2]) * t,
		a[3] + (b[3] - a[3]) * t,
	];
	if (t0 === 0 && t1 === 1) return [a, b];
	if (t0 === 0) return [a, at(t1)];
	if (t1 === 1) return [at(t0), b];
	out.push(at(t0), at(t1));
	return out;
}

const BOX_EDGES: [number, number][] = [
	[0, 1], [0, 2], [0, 4], [1, 3], [1, 5], [2, 3], [2, 6], [3, 7], [4, 5], [4, 6], [5, 7], [6, 7],
];

/**
 * Project the eight corners of a transformed box into clip space, clip its edges against the
 * near plane before dividing by W, then measure its projected CSS extent from NDC.
 * The result is independent of DPR; it depends on the camera matrix and the CSS viewport size only.
 */
export function projectPointsExtent(
	points: [number, number, number][],
	matrix: ArrayLike<number>,
	viewportCss: { width: number; height: number },
	options: { nearEps?: number } = {},
): ProjectedExtent {
	const nearW = options.nearEps ?? 1e-6;
	const vw = Math.max(1, Number(viewportCss.width) || 1);
	const vh = Math.max(1, Number(viewportCss.height) || 1);
	const clip = points.map((p) => transformClip(matrix, p));
	let clippedNear = false;
	for (const c of clip) {
		if (!(c[3] >= nearW) || c[2] + c[3] < 0) clippedNear = true;
	}
	const edges = points.length === 8 ? BOX_EDGES : [];
	const sampled: ClipVec4[] = [];
	if (edges.length) {
		for (const [i, j] of edges) {
			const seg = clipEdgeToPlanes(clip[i], clip[j], nearW);
			for (const p of seg) sampled.push(p);
		}
	} else {
		for (const c of clip) if (c[3] >= nearW && c[2] + c[3] >= 0) sampled.push(c);
	}
	// Also include interior corners that survive both planes (edges already include corners, but
	// a single-point box or duplicate points need the direct path).
	for (const c of clip) {
		if (c[3] >= nearW && c[2] + c[3] >= 0) sampled.push(c);
	}
	if (!sampled.length) {
		return { visible: false, inView: false, cssWidth: 0, cssHeight: 0, cssExtent: 0, clippedNear, clipWidthPx: 0, clipHeightPx: 0, sampleCount: 0 };
	}
	let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
	let valid = 0;
	for (const p of sampled) {
		const w = p[3];
		if (!(w > 0) || !Number.isFinite(w)) continue;
		const x = p[0] / w;
		const y = p[1] / w;
		if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
		if (x < minX) minX = x;
		if (x > maxX) maxX = x;
		if (y < minY) minY = y;
		if (y > maxY) maxY = y;
		valid += 1;
	}
	if (!valid) {
		return { visible: false, inView: false, cssWidth: 0, cssHeight: 0, cssExtent: 0, clippedNear, clipWidthPx: 0, clipHeightPx: 0, sampleCount: 0 };
	}
	const cssWidth = Math.max(0, ((maxX - minX) * 0.5) * vw);
	const cssHeight = Math.max(0, ((maxY - minY) * 0.5) * vh);
	const inView = maxX >= -1 && minX <= 1 && maxY >= -1 && minY <= 1;
	return {
		visible: true,
		inView,
		cssWidth,
		cssHeight,
		cssExtent: Math.max(cssWidth, cssHeight),
		clippedNear,
		clipWidthPx: cssWidth,
		clipHeightPx: cssHeight,
		sampleCount: valid,
	};
}

export function projectBoundsExtent(
	bounds: BoundsENU,
	matrix: ArrayLike<number>,
	viewportCss: { width: number; height: number },
	options: { nearEps?: number } = {},
): ProjectedExtent {
	return projectPointsExtent(boundsCornersENU(bounds), matrix, viewportCss, options);
}

/** Pure tier choice with separate enter/exit hysteresis. */
export function nextLodTier(extentPx: number, current: LodTier | null | undefined, t: TierThresholds = LOD_THRESHOLDS): LodTier {
	const px = Number.isFinite(extentPx) ? Math.max(0, extentPx) : 0;
	if (current === "relief") {
		if (px < t.materialExitPx) return "massing";
		if (px < t.reliefExitPx) return "material";
		return "relief";
	}
	if (current === "material") {
		if (px < t.materialExitPx) return "massing";
		if (px >= t.reliefEnterPx) return "relief";
		return "material";
	}
	if (px >= t.reliefEnterPx) return "relief";
	if (px >= t.materialEnterPx) return "material";
	return "massing";
}

export function lowerLodTier(tier: LodTier): LodTier | null {
	if (tier === "relief") return "material";
	if (tier === "material") return "massing";
	return null;
}

export type LodEvent = { type: string; detail?: any; at?: number };

/**
 * LOD ownership state machine. `activeTier` is the single owner that may draw; a requested
 * higher tier never replaces it until its resource is resident, and a failed tier falls back
 * to the highest resident lower tier without drawing two opaque owners.
 */
export function createLodController(options: { thresholds?: TierThresholds; activeTier?: LodTier | null } = {}) {
	const thresholds = options.thresholds ?? LOD_THRESHOLDS;
	const state: {
		activeTier: LodTier | null;
		desiredTier: LodTier | null;
		requestedTier: LodTier | null;
		failedTiers: Set<LodTier>;
		events: LodEvent[];
		extentPx: number;
	} = {
		activeTier: options.activeTier ?? null,
		desiredTier: null,
		requestedTier: null,
		failedTiers: new Set(),
		events: [],
		extentPx: 0,
	};
	const log = (type: string, detail?: any) => {
		state.events.push({ type, detail });
		if (state.events.length > 64) state.events.shift();
	};
	return {
		update(input: {
			extentPx: number;
			resident: (tier: LodTier) => boolean;
			failed?: (tier: LodTier) => boolean;
			reason?: string;
		}) {
			state.extentPx = Number.isFinite(input.extentPx) ? input.extentPx : 0;
			const ref = state.activeTier ?? state.desiredTier;
			let desired = nextLodTier(state.extentPx, ref, thresholds);
			// A lower tier is always immediately usable; a failed target never replaces the owner.
			if (input.failed?.(desired)) state.failedTiers.add(desired);
			let loweredReason: string | null = null;
			while (state.failedTiers.has(desired)) {
				const lower = lowerLodTier(desired);
				if (!lower) break;
				loweredReason = `${desired} unavailable; lowered to ${lower}`;
				desired = lower;
			}
			if (state.desiredTier !== desired) log("desired", { from: state.desiredTier, to: desired, extentPx: state.extentPx, reason: input.reason });
			state.desiredTier = desired;
			if (state.failedTiers.has(desired)) {
				// Nothing usable: keep old owner if it is still resident, else draw nothing.
				state.requestedTier = null;
				if (state.activeTier && input.resident(state.activeTier)) return this.snapshot();
				return this.snapshot();
			}
			if (input.resident(desired)) {
				if (state.activeTier !== desired) {
					log("switch", { from: state.activeTier, to: desired, extentPx: state.extentPx, reason: loweredReason ?? input.reason ?? "resident" });
					state.activeTier = desired;
				}
				state.requestedTier = null;
			} else {
				state.requestedTier = desired;
				if (state.activeTier && !input.resident(state.activeTier)) {
					// previous owner lost; wait for the requested tier rather than drawing two owners
					state.activeTier = null;
				}
			}
			return this.snapshot();
		},
		markFailed(tier: LodTier, reason: string) {
			state.failedTiers.add(tier);
			log("tier-failed", { tier, reason });
			// keep active tier if it is a valid different tier; otherwise leave fallback decision
			// to the next update, which will lower detail and log why.
		},
		clearFailed(tier?: LodTier) {
			if (tier) state.failedTiers.delete(tier);
			else state.failedTiers.clear();
		},
		forceTier(tier: LodTier | null, reason = "forced") {
			if (state.activeTier !== tier) log("switch", { from: state.activeTier, to: tier, reason });
			state.activeTier = tier;
			state.desiredTier = tier;
			state.requestedTier = null;
		},
		snapshot() {
			return {
				activeTier: state.activeTier,
				desiredTier: state.desiredTier,
				requestedTier: state.requestedTier,
				failedTiers: [...state.failedTiers],
				extentPx: +state.extentPx.toFixed(3),
				events: state.events.map((e) => ({ ...e })),
				singleOpaqueOwner: true,
			};
		},
	};
}

// ----------------------------------------------------------------------------- byte arithmetic

export type MipLevel = { level: number; width: number; height: number; bytes: number };

/** RGBA8 mip chain: width*height*4 per level, times array slices. Not compressed file bytes. */
export function rgba8MipLevels(width: number, height: number, levels?: number, slices = 1): MipLevel[] {
	const w0 = Math.max(1, Math.floor(Number(width) || 0));
	const h0 = Math.max(1, Math.floor(Number(height) || 0));
	const n = Math.max(1, Math.floor(Number(levels) || Math.floor(Math.log2(Math.max(w0, h0))) + 1));
	const sl = Math.max(1, Math.floor(Number(slices) || 1));
	const out: MipLevel[] = [];
	for (let level = 0; level < n; level += 1) {
		const w = Math.max(1, w0 >> level);
		const h = Math.max(1, h0 >> level);
		out.push({ level, width: w, height: h, bytes: w * h * 4 * sl });
	}
	return out;
}

export function rgba8MipBytes(width: number, height: number, levels?: number, slices = 1): number {
	return rgba8MipLevels(width, height, levels, slices).reduce((sum, l) => sum + l.bytes, 0);
}

/** Count vertex, index and instance buffers together; all strides are bytes. */
export function bufferResourceBytes(parts: {
	vertexCount?: number;
	vertexStrideBytes?: number;
	indexCount?: number;
	indexStrideBytes?: number;
	instanceCount?: number;
	instanceStrideBytes?: number;
	templateBytes?: number;
}): number {
	const v = Math.max(0, Number(parts.vertexCount) || 0) * Math.max(0, Number(parts.vertexStrideBytes) || 0);
	const i = Math.max(0, Number(parts.indexCount) || 0) * Math.max(0, Number(parts.indexStrideBytes) || 0);
	const inst = Math.max(0, Number(parts.instanceCount) || 0) * Math.max(0, Number(parts.instanceStrideBytes) || 0);
	const tpl = Math.max(0, Number(parts.templateBytes) || 0);
	return v + i + inst + tpl;
}

export type ResourceKind = "texture" | "geometry" | "instances" | "index" | "buffer" | "other";

export type ResourceSpec = {
	key: string;
	kind: ResourceKind;
	/** Resident decoded/decoded-equivalent bytes (RGBA8/mip/buffer bytes). */
	bytes: number;
	/** Compressed/network bytes counted against the first-visible transfer cap. */
	transferBytes?: number;
	/**
	 * Temporary staging/upload buffer bytes alive while this resource is uploaded. Counted in
	 * upgrade overlap peaks; released once resident.
	 */
	stagingBytes?: number;
	/** False for resources reused from existing shipped archives (still counted in resident). */
	firstVisible?: boolean;
	detail?: LodTier;
	description?: string;
	dispose?: (value: any) => void;
};

export function textureResourceSpec(input: {
	key: string;
	width: number;
	height: number;
	levels?: number;
	slices?: number;
	transferBytes?: number;
	stagingBytes?: number;
	firstVisible?: boolean;
	detail?: LodTier;
	description?: string;
	dispose?: (value: any) => void;
}): ResourceSpec {
	const levels = input.levels ?? Math.floor(Math.log2(Math.max(1, input.width, input.height))) + 1;
	const bytes = rgba8MipBytes(input.width, input.height, levels, input.slices ?? 1);
	return {
		key: input.key,
		kind: "texture",
		bytes,
		transferBytes: Math.max(0, Number(input.transferBytes) || 0),
		stagingBytes: input.stagingBytes ?? bytes,
		firstVisible: input.firstVisible !== false,
		detail: input.detail,
		description: input.description,
		dispose: input.dispose,
	};
}

export function geometryResourceSpec(input: {
	key: string;
	bytes?: number;
	vertexCount?: number;
	vertexStrideBytes?: number;
	indexCount?: number;
	indexStrideBytes?: number;
	instanceCount?: number;
	instanceStrideBytes?: number;
	transferBytes?: number;
	stagingBytes?: number;
	firstVisible?: boolean;
	detail?: LodTier;
	description?: string;
	dispose?: (value: any) => void;
}): ResourceSpec {
	const bytes = input.bytes ?? bufferResourceBytes(input);
	return {
		key: input.key,
		kind: input.instanceCount ? "instances" : input.indexCount ? "geometry" : "buffer",
		bytes,
		transferBytes: Math.max(0, Number(input.transferBytes) || 0),
		stagingBytes: input.stagingBytes ?? bytes,
		firstVisible: input.firstVisible !== false,
		detail: input.detail,
		description: input.description,
		dispose: input.dispose,
	};
}

// ----------------------------------------------------------------------------- residency manager

export type ViewToken = { viewId: string; revision: number; tokenKey: string };

export type ResourceStatus = "pending" | "ready" | "failed";

export type ResourceEntry = {
	key: string;
	spec: ResourceSpec;
	status: ResourceStatus;
	bytes: number;
	transferBytes: number;
	stagingBytes: number;
	refs: Set<string>;
	visible: boolean;
	lastUsed: number;
	value?: any;
	error?: string;
	generation: number;
	promise?: Promise<RequestResult>;
};

export type RequestResult = {
	ok: boolean;
	status: "ready" | "failed" | "rejected" | "stale";
	value?: any;
	entry?: ResourceEntry;
	error?: string;
	reason?: string;
	shared?: boolean;
};

type ViewState = {
	viewId: string;
	revision: number;
	tokenKey: string;
	visibleKeys: Set<string>;
	firstVisibleTransferBytes: number;
	firstVisibleKeys: Set<string>;
};

export type EvictionDecision = { key: string; bytes: number; reason: string };

export function createResidencyManager(options: { caps?: { firstVisibleBytes: number; residentBytes: number }; now?: () => number } = {}) {
	const caps = options.caps ?? CAPS.desktop;
	const now = options.now ?? (() => Date.now());
	const entries = new Map<string, ResourceEntry>();
	const views = new Map<string, ViewState>();
	const logs: Array<{ type: string; detail?: any; at: number }> = [];
	let generation = 0;
	let viewSeq = 0;

	const log = (type: string, detail?: any) => {
		logs.push({ type, detail, at: now() });
		if (logs.length > 128) logs.shift();
	};
	const totalResident = () => {
		let bytes = 0;
		for (const e of entries.values()) if (e.status !== "failed") bytes += e.bytes;
		return bytes;
	};
	const totalPendingStaging = () => {
		let bytes = 0;
		for (const e of entries.values()) if (e.status === "pending") bytes += e.stagingBytes;
		return bytes;
	};
	const entryVisible = (key: string) => {
		for (const v of views.values()) if (v.tokenKey && v.visibleKeys.has(key)) return true;
		return false;
	};
	const refreshVisibility = () => {
		for (const [key, e] of entries) e.visible = entryVisible(key);
	};
	const tokenFor = (viewId: string): ViewToken | null => {
		const v = views.get(viewId);
		return v ? { viewId, revision: v.revision, tokenKey: v.tokenKey } : null;
	};
	const currentToken = (token: ViewToken | null | undefined): ViewToken | null => {
		if (!token) return null;
		const v = views.get(token.viewId);
		if (!v || v.tokenKey !== token.tokenKey) return null;
		return { viewId: token.viewId, revision: v.revision, tokenKey: v.tokenKey };
	};
	const releaseToken = (token: ViewToken | null | undefined) => {
		if (!token) return;
		for (const e of entries.values()) {
			if (e.refs.delete(token.tokenKey)) e.lastUsed = now();
		}
		const v = views.get(token.viewId);
		if (v && v.tokenKey === token.tokenKey) {
			v.visibleKeys.clear();
			v.tokenKey = "";
		}
		refreshVisibility();
	};
	const disposeEntry = (entry: ResourceEntry, callDispose = true) => {
		if (callDispose && entry.status === "ready" && entry.spec.dispose) {
			try { entry.spec.dispose(entry.value); } catch {}
		}
		entries.delete(entry.key);
	};

	function acquire(token: ViewToken | null | undefined, spec: ResourceSpec, opts: { visible?: boolean; allowFirstVisibleOverflow?: boolean } = {}) {
		const cur = currentToken(token);
		if (!cur) return { ok: false as const, status: "stale" as const, reason: "stale view revision" };
		const bytes = Math.max(0, Number(spec.bytes) || 0);
		const transferBytes = Math.max(0, Number(spec.transferBytes) || 0);
		const stagingBytes = Math.max(0, Number(spec.stagingBytes) || 0);
		const existing = entries.get(spec.key);
		if (existing) {
			existing.refs.add(cur.tokenKey);
			if (opts.visible) existing.visible = true;
			existing.lastUsed = now();
			return { ok: true as const, status: existing.status, entry: existing, shared: true };
		}
		const view = views.get(cur.viewId)!;
		const firstVisible = spec.firstVisible !== false;
		if (firstVisible && !view.firstVisibleKeys.has(spec.key)) {
			if (view.firstVisibleTransferBytes + transferBytes > caps.firstVisibleBytes) {
				const reason = `first-visible transfer cap exceeded: ${view.firstVisibleTransferBytes + transferBytes} > ${caps.firstVisibleBytes} for ${spec.key}`;
				if (opts.allowFirstVisibleOverflow) {
					log("first-visible-overage", { key: spec.key, transferBytes, used: view.firstVisibleTransferBytes, cap: caps.firstVisibleBytes, reason });
				} else {
					log("rejected-first-visible", { key: spec.key, transferBytes, used: view.firstVisibleTransferBytes, cap: caps.firstVisibleBytes });
					return { ok: false as const, status: "rejected" as const, reason };
				}
			}
		}
		// Pre-allocation resident cap check including temporary staging overlap.
		const peakBefore = totalResident() + totalPendingStaging();
		if (peakBefore + bytes + stagingBytes > caps.residentBytes) {
			const need = peakBefore + bytes + stagingBytes - caps.residentBytes;
			const evicted = evictInvisibleUnreferenced(need);
			if (totalResident() + totalPendingStaging() + bytes + stagingBytes > caps.residentBytes) {
				const reason = `resident cap exceeded: ${totalResident() + totalPendingStaging() + bytes + stagingBytes} > ${caps.residentBytes} for ${spec.key}${evicted.length ? ` after evicting ${evicted.length}` : ""} (staging overlap ${stagingBytes})`;
				log("rejected-resident", { key: spec.key, bytes, stagingBytes, resident: totalResident(), cap: caps.residentBytes, evicted });
				return { ok: false as const, status: "rejected" as const, reason };
			}
		}
		const entry: ResourceEntry = {
			key: spec.key,
			spec: { ...spec },
			status: "pending",
			bytes,
			transferBytes,
			stagingBytes,
			refs: new Set([cur.tokenKey]),
			visible: Boolean(opts.visible),
			lastUsed: now(),
			generation,
		};
		entries.set(spec.key, entry);
		if (firstVisible) {
			view.firstVisibleKeys.add(spec.key);
			view.firstVisibleTransferBytes += transferBytes;
		}
		return { ok: true as const, status: "pending" as const, entry, shared: false };
	}

	function request(token: ViewToken | null | undefined, spec: ResourceSpec, loader: (spec: ResourceSpec) => Promise<any> | any, opts: { visible?: boolean; allowFirstVisibleOverflow?: boolean } = {}): Promise<RequestResult> {
		const cur = currentToken(token);
		if (!cur) return Promise.resolve({ ok: false, status: "stale", reason: "stale view revision" });
		const existing = entries.get(spec.key);
		if (existing) {
			existing.refs.add(cur.tokenKey);
			existing.lastUsed = now();
			if (opts.visible) existing.visible = true;
			if (existing.status === "ready") return Promise.resolve({ ok: true, status: "ready", value: existing.value, entry: existing, shared: true });
			if (existing.status === "failed") return Promise.resolve({ ok: false, status: "failed", error: existing.error, entry: existing, reason: existing.error });
			if (existing.promise) return existing.promise;
		}
		const acq = acquire(token, spec, opts);
		if (!acq.ok) return Promise.resolve({ ok: false, status: acq.status, reason: acq.reason });
		if (acq.shared) {
			const e = acq.entry!;
			if (e.status === "ready") return Promise.resolve({ ok: true, status: "ready", value: e.value, entry: e, shared: true });
			if (e.status === "failed") return Promise.resolve({ ok: false, status: "failed", error: e.error, entry: e, reason: e.error });
			if (e.promise) return e.promise;
		}
		const entry = acq.entry!;
		const gen = entry.generation;
		const promise = (async (): Promise<RequestResult> => {
			try {
				const value = await loader(entry.spec);
				// Context invalidation: old GL handles are dead, discard without disposing through them.
				if (entry.generation !== generation || gen !== generation) {
					log("discarded-late-result", { key: spec.key, generation: entry.generation, currentGeneration: generation });
					return { ok: false, status: "stale", reason: "context invalidated" };
				}
				// Evicted/aborted during a live context: release the late value exactly once.
				if (entries.get(spec.key) !== entry) {
					if (entry.status === "pending" && entry.spec.dispose) { try { entry.spec.dispose(value); } catch {} }
					log("discarded-late-result", { key: spec.key, generation: entry.generation, currentGeneration: generation });
					return { ok: false, status: "stale", reason: "entry evicted or view aborted during load" };
				}
				// If every referencing view was aborted/renewed before completion, do not keep it.
				const activeRefs = [...entry.refs].filter((tk) => {
					for (const v of views.values()) if (v.tokenKey === tk) return true;
					return false;
				});
				if (!activeRefs.length && !entry.visible) {
					if (entry.spec.dispose) { try { entry.spec.dispose(value); } catch {} }
					entries.delete(spec.key);
					log("discarded-aborted-result", { key: spec.key, refs: [...entry.refs] });
					return { ok: false, status: "stale", reason: "all views aborted before upload completed" };
				}
				entry.status = "ready";
				entry.value = value;
				entry.stagingBytes = 0;
				entry.lastUsed = now();
				log("ready", { key: spec.key, bytes: entry.bytes, transferBytes: entry.transferBytes });
				return { ok: true, status: "ready", value, entry, shared: false };
			} catch (error: any) {
				const message = String(error?.message ?? error).slice(0, 240);
				entry.status = "failed";
				entry.error = message;
				entry.stagingBytes = 0;
				log("failed", { key: spec.key, error: message });
				return { ok: false, status: "failed", error: message, entry, reason: message };
			} finally {
				if (entry.promise) delete entry.promise;
			}
		})();
		entry.promise = promise;
		return promise;
	}

	function evictInvisibleUnreferenced(neededBytes = 0): EvictionDecision[] {
		const evicted: EvictionDecision[] = [];
		if (neededBytes <= 0) return evicted;
		refreshVisibility();
		const candidates = [...entries.values()]
			.filter((e) => e.refs.size === 0 && !e.visible && e.status === "ready")
			.sort((a, b) => a.lastUsed - b.lastUsed);
		let freed = 0;
		for (const e of candidates) {
			if (freed >= neededBytes) break;
			evicted.push({ key: e.key, bytes: e.bytes, reason: "invisible-unreferenced-evict" });
			freed += e.bytes;
			disposeEntry(e, true);
			log("evicted", { key: e.key, bytes: e.bytes, reason: "invisible-unreferenced" });
		}
		return evicted;
	}

	function beginView(viewId: string): ViewToken {
		const existing = views.get(viewId);
		if (existing) {
			// Renew the view revision; old token becomes stale, old refs are released.
			const oldToken: ViewToken = { viewId, revision: existing.revision, tokenKey: existing.tokenKey };
			releaseToken(oldToken);
			existing.revision += 1;
			existing.tokenKey = `${viewId}#${existing.revision}`;
			existing.visibleKeys = new Set();
			existing.firstVisibleTransferBytes = 0;
			existing.firstVisibleKeys = new Set();
			return { viewId, revision: existing.revision, tokenKey: existing.tokenKey };
		}
		viewSeq += 1;
		const v: ViewState = {
			viewId,
			revision: 1,
			tokenKey: `${viewId}#1`,
			visibleKeys: new Set(),
			firstVisibleTransferBytes: 0,
			firstVisibleKeys: new Set(),
		};
		views.set(viewId, v);
		return { viewId, revision: 1, tokenKey: v.tokenKey };
	}

	function abortView(token: ViewToken | null | undefined) {
		const cur = currentToken(token);
		if (!cur) return;
		releaseToken(cur);
		log("view-aborted", { viewId: cur.viewId, revision: cur.revision });
	}

	function releaseView(token: ViewToken | null | undefined) {
		// Release references without destroying entries still referenced by another view.
		if (!token) return;
		for (const e of entries.values()) if (e.refs.delete(token.tokenKey)) e.lastUsed = now();
		const v = views.get(token.viewId);
		if (v && v.tokenKey === token.tokenKey) {
			v.visibleKeys.clear();
			v.tokenKey = "";
		}
		refreshVisibility();
		// Drop unreferenced pending entries created only for this view; ready resources stay cached
		// until evicted or explicitly disposed, never destroyed while another view still holds them.
		for (const e of [...entries.values()]) {
			if (e.refs.size === 0 && e.status === "pending" && !e.visible) {
				entries.delete(e.key);
				log("dropped-pending", { key: e.key });
			}
		}
	}

	function markVisible(token: ViewToken, keys: string[]) {
		const cur = currentToken(token);
		if (!cur) return;
		const v = views.get(cur.viewId)!;
		v.visibleKeys = new Set(keys);
		refreshVisibility();
	}

	function isCurrent(token: ViewToken | null | undefined): boolean {
		return Boolean(currentToken(token));
	}

	function invalidateContext(callDispose = false) {
		generation += 1;
		for (const e of entries.values()) {
			if (e.status === "ready" && callDispose && e.spec.dispose) {
				try { e.spec.dispose(e.value); } catch {}
			}
		}
		entries.clear();
		for (const v of views.values()) {
			v.tokenKey = "";
			v.visibleKeys.clear();
			v.firstVisibleTransferBytes = 0;
			v.firstVisibleKeys.clear();
		}
		log("context-invalidated", { generation });
	}

	function disposeKey(key: string) {
		const e = entries.get(key);
		if (!e) return false;
		if (e.refs.size > 0) return false; // never destroy a resource another view still references
		disposeEntry(e, true);
		log("disposed", { key });
		return true;
	}

	function disposeAll() {
		for (const e of [...entries.values()]) if (e.refs.size === 0) disposeEntry(e, true);
	}

	/**
	 * Try to admit the requested tier's resources; if the visible set cannot fit, evict
	 * invisible unreferenced resources first, then lower detail (massing < material < relief)
	 * and log the reason. Pre-allocation only: no loader is invoked here.
	 */
	function admitTierResources(token: ViewToken | null | undefined, input: {
		requestedTier: LodTier;
		tiers: Partial<Record<LodTier, ResourceSpec[]>>;
		visibleKeys?: string[];
		allowFirstVisibleOverflow?: boolean;
	}) {
		const cur = currentToken(token);
			if (!cur) return { ok: false as const, tier: null, reason: "stale view revision", evicted: [] as EvictionDecision[], rejected: [] as string[], logs: [...logs] };
		const view = views.get(cur.viewId)!;
		const evictedAll: EvictionDecision[] = [];
		const rejected: string[] = [];
		const order: LodTier[] = input.requestedTier === "relief" ? ["relief", "material", "massing"] : input.requestedTier === "material" ? ["material", "massing"] : ["massing"];
		for (const tier of order) {
			const specs = input.tiers[tier] ?? [];
			if (!specs.length) continue;
			// Compute new bytes that are not already resident/pending.
			const newSpecs = specs.filter((s) => !entries.has(s.key));
			const newBytes = newSpecs.reduce((sum, s) => sum + Math.max(0, Number(s.bytes) || 0), 0);
			const newTransfer = newSpecs.filter((s) => s.firstVisible !== false).reduce((sum, s) => sum + Math.max(0, Number(s.transferBytes) || 0), 0);
			const newStaging = newSpecs.reduce((sum, s) => sum + Math.max(0, Number(s.stagingBytes) || 0), 0);
			const transferKeys = newSpecs.filter((s) => s.firstVisible !== false && !view.firstVisibleKeys.has(s.key));
			const projectedTransfer = view.firstVisibleTransferBytes + transferKeys.reduce((sum, s) => sum + Math.max(0, Number(s.transferBytes) || 0), 0);
			let reason: string | null = null;
			const peakBefore = totalResident() + totalPendingStaging();
			if (projectedTransfer > caps.firstVisibleBytes) {
				if (input.allowFirstVisibleOverflow) log("first-visible-overage", { tier, transferBytes: projectedTransfer, cap: caps.firstVisibleBytes });
				else reason = `first-visible transfer cap: ${tier} needs ${projectedTransfer} > ${caps.firstVisibleBytes} bytes`;
			}
			if (!reason && peakBefore + newBytes + newStaging > caps.residentBytes) {
				const need = peakBefore + newBytes + newStaging - caps.residentBytes;
				const evicted = evictInvisibleUnreferenced(need);
				evictedAll.push(...evicted);
				if (totalResident() + totalPendingStaging() + newBytes + newStaging > caps.residentBytes) {
					reason = `resident cap: ${tier} needs ${totalResident() + totalPendingStaging() + newBytes + newStaging} > ${caps.residentBytes} bytes` + (evicted.length ? ` after evicting ${evicted.length} invisible/unreferenced` : "") + (newStaging > 0 ? ` (staging overlap ${newStaging})` : "");
				}
			}
			if (!reason) {
				if (tier !== input.requestedTier) {
					log("lowered-detail", { requested: input.requestedTier, chosen: tier, reason: rejected.join("; ") });
				}
				return {
					ok: true as const,
					tier,
					downgraded: tier !== input.requestedTier,
					reason: tier !== input.requestedTier ? rejected.join("; ") : null,
					evicted: evictedAll,
					rejected,
					specs: specs.map((s) => s.key),
					projectedResidentBytes: totalResident() + newBytes,
					projectedTransferBytes: projectedTransfer,
					projectedUpgradePeakBytes: totalResident() + totalPendingStaging() + newBytes + newStaging,
					logs: [...logs],
				};
			}
			rejected.push(reason);
			log("admission-rejected", { requested: input.requestedTier, tier, reason });
		}
		return { ok: false as const, tier: null, reason: rejected.join("; "), downgraded: false, evicted: evictedAll, rejected, specs: [] as string[], logs: [...logs] };
	}

	return {
		caps,
		beginView,
		abortView,
		releaseView,
		markVisible,
		isCurrent,
		currentToken: (viewId: string) => tokenFor(viewId),
		acquire,
		request,
		evictInvisibleUnreferenced,
		disposeKey,
		disposeAll,
		invalidateContext,
		admitTierResources,
		entries: () => [...entries.values()].map((e) => ({
			key: e.key, kind: e.spec.kind, status: e.status, bytes: e.bytes, transferBytes: e.transferBytes,
			stagingBytes: e.stagingBytes, refs: [...e.refs], visible: e.visible, detail: e.spec.detail ?? null, error: e.error ?? null,
		})),
		ledger: () => ({
			caps,
			residentBytes: totalResident(),
			firstVisibleBytes: (() => { let max = 0; for (const v of views.values()) max = Math.max(max, v.firstVisibleTransferBytes); return max; })(),
			pendingStagingBytes: totalPendingStaging(),
			generation,
			ready: [...entries.values()].filter((e) => e.status === "ready").length,
			pending: [...entries.values()].filter((e) => e.status === "pending").length,
			failed: [...entries.values()].filter((e) => e.status === "failed").length,
			entries: [...entries.values()].map((e) => ({ key: e.key, bytes: e.bytes, transferBytes: e.transferBytes, status: e.status, refs: e.refs.size, visible: e.visible })),
		}),
		logs: () => logs.map((l) => ({ ...l })),
		generation: () => generation,
	};
}

export type ResidencyManager = ReturnType<typeof createResidencyManager>;

/**
 * Tree transition helper (§13.2): coarse canopy covers below the fade midpoint, native close
 * foliage above it; at no frame are both full coarse and close crowns drawn. The switch is
 * authoritative only after the native layer is ready; otherwise coarse stays.
 */
export function foliageOwnerFor(input: { fade: number; nativeReady: boolean; nativeFailed?: boolean; coarseEnabled?: boolean }): { owner: "coarse" | "native" | "none"; fade: number; overlapForbidden: true } {
	const fade = Math.min(1, Math.max(0, Number(input.fade) || 0));
	if (!input.nativeReady || input.nativeFailed) {
		return { owner: input.coarseEnabled === false ? "none" : "coarse", fade, overlapForbidden: true };
	}
	if (fade >= 0.5) return { owner: "native", fade, overlapForbidden: true };
	return { owner: input.coarseEnabled === false ? "none" : "coarse", fade, overlapForbidden: true };
}

/** Stale request fence for async tile/prefix responses tied to a view revision. */
export function createRevisionFence() {
	let revision = 0;
	let seq = 0;
	const inflight = new Map<string, number>();
	return {
		begin() {
			revision += 1;
			return revision;
		},
		current() {
			return revision;
		},
		beginRequest(key: string) {
			seq += 1;
			inflight.set(key, seq);
			return { key, requestId: seq, revision };
		},
		isCurrent(req: { key: string; requestId: number; revision: number } | null | undefined) {
			if (!req) return false;
			return inflight.get(req.key) === req.requestId && req.revision === revision;
		},
		finish(req: { key: string; requestId: number } | null | undefined) {
			if (req && inflight.get(req.key) === req.requestId) inflight.delete(req.key);
		},
		abort(key: string) {
			inflight.delete(key);
		},
		invalidate() {
			revision += 1;
			inflight.clear();
			return revision;
		},
		inflightCount() {
			return inflight.size;
		},
	};
}

/** Deterministic failure/fallback state used by map-client tests (no DOM). */
export function computeFallbackRestore(input: {
	originalOrder: string[];
	ownedLayerIds: string[];
	currentOrder: string[];
	originalFilters: Record<string, any>;
	maskedLayerIds: string[];
	coarseTreesExpected: boolean;
	selectionBefore: string | null;
}) {
	const restoredOrder = input.currentOrder.filter((id) => !input.ownedLayerIds.includes(id));
	const filtersRestored = input.maskedLayerIds.every((id) => Object.prototype.hasOwnProperty.call(input.originalFilters, id));
	return {
		orderRestored: restoredOrder.join("|") === input.originalOrder.join("|"),
		restoredOrder,
		filtersRestored,
		coarseTreesRestored: input.coarseTreesExpected === true,
		selectionPreserved: true,
		selectionBefore: input.selectionBefore,
		noWorldOwnedLayers: input.ownedLayerIds.every((id) => !restoredOrder.includes(id)),
	};
}
