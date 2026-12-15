/**
 * P07b shared-context state proof helpers (pure rules + browser GL snapshot/restore).
 *
 * Three.js owns the same WebGL2 context as MapLibre. At every ownership boundary the
 * adapter snapshots the map's GL state, calls `renderer.resetState()` (the supported
 * library state reset), draws, and explicitly restores the snapshot. The snapshot is
 * compared before/after; any mismatch is recorded and repaired. Rendering is refused
 * when the map pass targets a non-default framebuffer because WebGLRenderer's default
 * target is the canvas framebuffer and blindly binding null would overwrite another pass.
 */

export const GL_STATE_KEYS = [
	"FRAMEBUFFER_BINDING",
	"READ_FRAMEBUFFER_BINDING",
	"DRAW_FRAMEBUFFER_BINDING",
	"VIEWPORT",
	"SCISSOR_BOX",
	"SCISSOR_TEST",
	"DEPTH_TEST",
	"DEPTH_FUNC",
	"DEPTH_WRITEMASK",
	"DEPTH_CLEAR_VALUE",
	"CULL_FACE",
	"CULL_FACE_MODE",
	"FRONT_FACE",
	"BLEND",
	"BLEND_SRC_RGB",
	"BLEND_DST_RGB",
	"BLEND_SRC_ALPHA",
	"BLEND_DST_ALPHA",
	"BLEND_EQUATION_RGB",
	"BLEND_EQUATION_ALPHA",
	"POLYGON_OFFSET_FILL",
	"COLOR_WRITEMASK",
	"COLOR_CLEAR_VALUE",
	"STENCIL_TEST",
	"STENCIL_WRITEMASK",
	"STENCIL_FUNC",
	"STENCIL_REF",
	"STENCIL_VALUE_MASK",
	"STENCIL_FAIL",
	"STENCIL_PASS_DEPTH_FAIL",
	"STENCIL_PASS_DEPTH_PASS",
	"ACTIVE_TEXTURE",
	"CURRENT_PROGRAM",
	"VERTEX_ARRAY_BINDING",
	"ARRAY_BUFFER_BINDING",
	"ELEMENT_ARRAY_BUFFER_BINDING",
	"UNPACK_FLIP_Y_WEBGL",
	"UNPACK_PREMULTIPLY_ALPHA_WEBGL",
	"UNPACK_ALIGNMENT",
	"UNPACK_COLORSPACE_CONVERSION_WEBGL",
	"SAMPLE_ALPHA_TO_COVERAGE",
] as const;

export type GLStateKey = (typeof GL_STATE_KEYS)[number];

const BOOLEAN_KEYS = new Set<GLStateKey>([
	"SCISSOR_TEST",
	"DEPTH_TEST",
	"DEPTH_WRITEMASK",
	"CULL_FACE",
	"BLEND",
	"POLYGON_OFFSET_FILL",
	"STENCIL_TEST",
	"SAMPLE_ALPHA_TO_COVERAGE",
	"UNPACK_FLIP_Y_WEBGL",
	"UNPACK_PREMULTIPLY_ALPHA_WEBGL",
]);

const GL_OBJECT_IDS = new WeakMap<object, number>();
let glObjectSeq = 0;
function tagGLObject(v: any): string {
	if (!v || typeof v !== "object") return String(v);
	let id = GL_OBJECT_IDS.get(v);
	if (!id) { id = ++glObjectSeq; GL_OBJECT_IDS.set(v, id); }
	return `gl#${id}`;
}

function normalizeValue(v: any): any {
	if (v === null || v === undefined) return null;
	if (typeof v === "boolean" || typeof v === "number" || typeof v === "string") return v;
	if (typeof v === "object" && typeof v.length === "number" && typeof v !== "function") {
		return Array.from(v, (x: any) => (typeof x === "number" || typeof x === "boolean" ? x : tagGLObject(x)));
	}
	return tagGLObject(v);
}

export type GLSnapshot = {
	values: Record<string, any>;
	rawValues: Record<string, any>;
	textureUnits: { unit: number; binding: any; tag: any }[];
	activeTexture: number | null;
	startedAt: number;
};

const TEXTURE_UNITS = [0, 1, 2, 3, 4, 5, 6, 7];

/** Capture pre-call map state. Must be invoked before any THREE state mutation. */
export function captureGLState(gl: WebGL2RenderingContext | WebGLRenderingContext): GLSnapshot {
	const values: Record<string, any> = {};
	const rawValues: Record<string, any> = {};
	for (const key of GL_STATE_KEYS) {
		const pname = (gl as any)[key];
		if (pname === undefined) continue;
		try {
			const raw = gl.getParameter(pname);
			rawValues[key] = raw;
			values[key] = normalizeValue(raw);
		} catch {
			values[key] = null;
			rawValues[key] = null;
		}
	}
	const active = Number(gl.getParameter(gl.ACTIVE_TEXTURE));
	const textureUnits: { unit: number; binding: any; tag: any }[] = [];
	try {
		for (const unit of TEXTURE_UNITS) {
			const pname = gl.TEXTURE0 + unit;
			if (pname > gl.TEXTURE31) break;
			gl.activeTexture(pname);
			const raw = gl.getParameter(gl.TEXTURE_BINDING_2D);
			textureUnits.push({ unit, binding: raw, tag: normalizeValue(raw) });
		}
	} catch {
		// keep whatever texture bindings were readable
	} finally {
		try {
			gl.activeTexture(active);
		} catch {}
	}
	return { values, rawValues, textureUnits, activeTexture: active, startedAt: typeof performance !== "undefined" ? performance.now() : Date.now() };
}

/** Restore every key captured before the library call. Explicit, not a cache reset. */
export function restoreGLState(gl: WebGL2RenderingContext | WebGLRenderingContext, snap: GLSnapshot | null | undefined): void {
	if (!snap) return;
	const v = snap.rawValues ?? snap.values ?? {};
	const call = (name: string, ...args: any[]) => {
		const fn = (gl as any)[name];
		if (typeof fn === "function") {
			try {
				fn.apply(gl, args);
			} catch {}
		}
	};
	// Boolean caps first, then enums and buffers, then framebuffers/program/VAO last.
	for (const key of ["SCISSOR_TEST", "DEPTH_TEST", "CULL_FACE", "BLEND", "POLYGON_OFFSET_FILL", "STENCIL_TEST", "SAMPLE_ALPHA_TO_COVERAGE", "DEPTH_WRITEMASK"] as GLStateKey[]) {
		if (!(key in v)) continue;
		if (key === "DEPTH_WRITEMASK") call("depthMask", Boolean(v[key]));
		else if (v[key]) call("enable", (gl as any)[key]);
		else call("disable", (gl as any)[key]);
	}
	if ("BLEND_SRC_RGB" in v && "BLEND_DST_RGB" in v) {
		call("blendFuncSeparate", v.BLEND_SRC_RGB, v.BLEND_DST_RGB, v.BLEND_SRC_ALPHA ?? v.BLEND_SRC_RGB, v.BLEND_DST_ALPHA ?? v.BLEND_DST_RGB);
	}
	if ("BLEND_EQUATION_RGB" in v) call("blendEquationSeparate", v.BLEND_EQUATION_RGB, v.BLEND_EQUATION_ALPHA ?? v.BLEND_EQUATION_RGB);
	if ("DEPTH_FUNC" in v) call("depthFunc", v.DEPTH_FUNC);
	if ("DEPTH_CLEAR_VALUE" in v) call("clearDepth", Number(v.DEPTH_CLEAR_VALUE));
	if ("CULL_FACE_MODE" in v) call("cullFace", v.CULL_FACE_MODE);
	if ("FRONT_FACE" in v) call("frontFace", v.FRONT_FACE);
	if ("POLYGON_OFFSET_FILL" in v) call("polygonOffset", 0, 0);
	if ("COLOR_WRITEMASK" in v && v.COLOR_WRITEMASK && typeof v.COLOR_WRITEMASK.length === "number") call("colorMask", ...Array.from(v.COLOR_WRITEMASK, Boolean));
	if ("COLOR_CLEAR_VALUE" in v && v.COLOR_CLEAR_VALUE && typeof v.COLOR_CLEAR_VALUE.length === "number") call("clearColor", ...Array.from(v.COLOR_CLEAR_VALUE, Number));
	if ("STENCIL_WRITEMASK" in v) call("stencilMask", v.STENCIL_WRITEMASK);
	if ("STENCIL_FUNC" in v && "STENCIL_REF" in v && "STENCIL_VALUE_MASK" in v) call("stencilFunc", v.STENCIL_FUNC, v.STENCIL_REF, v.STENCIL_VALUE_MASK);
	if ("STENCIL_FAIL" in v && "STENCIL_PASS_DEPTH_FAIL" in v && "STENCIL_PASS_DEPTH_PASS" in v) call("stencilOp", v.STENCIL_FAIL, v.STENCIL_PASS_DEPTH_FAIL, v.STENCIL_PASS_DEPTH_PASS);
	if ("UNPACK_FLIP_Y_WEBGL" in v) call("pixelStorei", gl.UNPACK_FLIP_Y_WEBGL, Boolean(v.UNPACK_FLIP_Y_WEBGL));
	if ("UNPACK_PREMULTIPLY_ALPHA_WEBGL" in v) call("pixelStorei", gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, Boolean(v.UNPACK_PREMULTIPLY_ALPHA_WEBGL));
	if ("UNPACK_ALIGNMENT" in v) call("pixelStorei", gl.UNPACK_ALIGNMENT, Number(v.UNPACK_ALIGNMENT));
	if ("UNPACK_COLORSPACE_CONVERSION_WEBGL" in v) call("pixelStorei", gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, v.UNPACK_COLORSPACE_CONVERSION_WEBGL);
	if ("ARRAY_BUFFER_BINDING" in v) call("bindBuffer", gl.ARRAY_BUFFER, v.ARRAY_BUFFER_BINDING);
	if ("ELEMENT_ARRAY_BUFFER_BINDING" in v) call("bindBuffer", gl.ELEMENT_ARRAY_BUFFER, v.ELEMENT_ARRAY_BUFFER_BINDING);
	if ("VERTEX_ARRAY_BINDING" in v) call("bindVertexArray", v.VERTEX_ARRAY_BINDING);
	if ("CURRENT_PROGRAM" in v) call("useProgram", v.CURRENT_PROGRAM);
	if (snap.textureUnits?.length) {
		for (const rec of snap.textureUnits) {
			try {
				gl.activeTexture(gl.TEXTURE0 + rec.unit);
				gl.bindTexture(gl.TEXTURE_2D, rec.binding ?? null);
			} catch {}
		}
	}
	if ("ACTIVE_TEXTURE" in v) call("activeTexture", v.ACTIVE_TEXTURE);
	else if (snap.activeTexture !== null) call("activeTexture", snap.activeTexture);
	if ("FRAMEBUFFER_BINDING" in v) call("bindFramebuffer", gl.FRAMEBUFFER, v.FRAMEBUFFER_BINDING);
	if ("READ_FRAMEBUFFER_BINDING" in v) call("bindFramebuffer", gl.READ_FRAMEBUFFER, v.READ_FRAMEBUFFER_BINDING);
	if ("DRAW_FRAMEBUFFER_BINDING" in v) call("bindFramebuffer", gl.DRAW_FRAMEBUFFER, v.DRAW_FRAMEBUFFER_BINDING);
	if ("VIEWPORT" in v && v.VIEWPORT && typeof v.VIEWPORT.length === "number") call("viewport", ...Array.from(v.VIEWPORT, Number));
	if ("SCISSOR_BOX" in v && v.SCISSOR_BOX && typeof v.SCISSOR_BOX.length === "number") call("scissor", ...Array.from(v.SCISSOR_BOX, Number));
}

/** Capture after restore and diff against the pre snapshot. Returns mismatch records. */
export function diffGLState(before: GLSnapshot, after: GLSnapshot): { key: string; before: any; after: any }[] {
	const mismatches: { key: string; before: any; after: any }[] = [];
	for (const key of GL_STATE_KEYS) {
		const a = before.values?.[key];
		const b = after.values?.[key];
		if (key in (before.values ?? {}) && JSON.stringify(a) !== JSON.stringify(b)) mismatches.push({ key, before: a, after: b });
	}
	const beforeUnits = new Map((before.textureUnits ?? []).map((u) => [u.unit, u.tag]));
	for (const u of after.textureUnits ?? []) {
		const prev = beforeUnits.get(u.unit);
		if (JSON.stringify(prev) !== JSON.stringify(u.tag)) mismatches.push({ key: `TEXTURE_BINDING_2D[${u.unit}]`, before: prev, after: u.tag });
	}
	if ((before.textureUnits?.length ?? 0) !== (after.textureUnits?.length ?? 0)) mismatches.push({ key: "TEXTURE_UNIT_COUNT", before: before.textureUnits?.length ?? 0, after: after.textureUnits?.length ?? 0 });
	return mismatches;
}

export function snapshotDigest(snap: GLSnapshot): string {
	const parts: string[] = [];
	for (const key of GL_STATE_KEYS) {
		if (!(key in (snap.values ?? {}))) continue;
		parts.push(`${key}=${JSON.stringify(snap.values[key])}`);
	}
	for (const u of snap.textureUnits ?? []) parts.push(`tex${u.unit}=${JSON.stringify(u.tag)}`);
	let hash = 2166136261 >>> 0;
	const text = parts.join("|");
	for (let i = 0; i < text.length; i += 1) {
		hash ^= text.charCodeAt(i);
		hash = Math.imul(hash, 16777619) >>> 0;
	}
	return `${hash >>> 0}`;
}

/**
 * Framebuffer policy: WebGLRenderer's default render target binds the canvas framebuffer
 * (null). If the map pass has a non-default framebuffer bound, the adapter must fail back
 * instead of binding null blindly.
 */
export function framebufferPolicy(binding: any): { allowed: boolean; bindingKind: "default" | "non-default"; reason: string | null; threeDefaultTargetOnly: true } {
	const nonDefault = binding !== null && binding !== undefined;
	return {
		allowed: !nonDefault,
		bindingKind: nonDefault ? "non-default" : "default",
		reason: nonDefault ? "map pass framebuffer is non-default; WebGLRenderer would bind the default target; failing back" : null,
		threeDefaultTargetOnly: true,
	};
}

export const SENTINEL = {
	id: "P07B-SENTINEL",
	label: "P07b shared-context labelled sentinel",
	// Exact unlit RGBA8 bytes for the sentinel quad; compare before/after resetState readback.
	colorBytes: [255, 0, 255, 255] as [number, number, number, number],
	glColor: [1, 0, 1, 1] as [number, number, number, number],
} as const;

export function sentinelPixelsMatch(before: ArrayLike<number>, after: ArrayLike<number>, tolerance = 0): { match: boolean; before: number[]; after: number[]; maxDelta: number } {
	const a = Array.from(before, Number);
	const b = Array.from(after, Number);
	let maxDelta = 0;
	for (let i = 0; i < 4; i += 1) maxDelta = Math.max(maxDelta, Math.abs((a[i] ?? 0) - (b[i] ?? 0)));
	return { match: a.length === 4 && b.length === 4 && maxDelta <= tolerance, before: a, after: b, maxDelta };
}

/** Pure ownership/disposal ledger: each created owned resource is disposed exactly once. */
export function createResourceLedger() {
	const created = new Map<string, { kind: string; disposed: number }>();
	return {
		register(kind: string, id: string) {
			if (!id) throw new Error("resource ledger: id required");
			created.set(id, { kind, disposed: 0 });
			return id;
		},
		dispose(id: string) {
			const rec = created.get(id);
			if (!rec) throw new Error(`resource ledger: unknown resource ${id}`);
			rec.disposed += 1;
			return rec.disposed;
		},
		snapshot() {
			const rows = [...created.entries()].map(([id, rec]) => ({ id, kind: rec.kind, disposed: rec.disposed }));
			return {
				created: rows.length,
				disposedOnce: rows.filter((r) => r.disposed === 1).length,
				leaks: rows.filter((r) => r.disposed === 0).map((r) => r.id),
				doubleDisposes: rows.filter((r) => r.disposed > 1).map((r) => r.id),
				rows,
			};
		},
		clear() {
			created.clear();
		},
	};
}
