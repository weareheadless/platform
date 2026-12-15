/**
 * P07b shared world projection contract (pure CPU, no THREE, no DOM).
 *
 * MapLibre 5.24.1 custom-layer args expose `modelViewProjectionMatrix` in the
 * world-pixel XY / metre Z convention (see `trees-layer.mjs` and the installed
 * `MercatorTransform._calcMatrices`: XY are worldSize * normalized Mercator,
 * Z is multiplied by pixelPerMeter = mercatorZfromAltitude(1, lat) * worldSize).
 *
 * For one block at normalized Mercator origin (x,y), world size W and Mercator
 * units per metre s at the block latitude, local ENU metres (e,n,u) map to:
 *   (W*x + W*s*e, W*y - W*s*n, baseMetres + u)
 * exactly once. `clipFromLocal = clipFromMap * mapFromLocal` is composed in
 * double precision before a single Float32 upload; no second convention or
 * additional base-height translation is allowed.
 */

export const EARTH_RADIUS_M = 6371008.8;
export const TWO_PI = Math.PI * 2;
export const WEB_MERCATOR_MAX_LAT = 85.0511287798066;

export type Vec2 = [number, number];
export type Vec3 = [number, number, number];
export type Mat4 = ArrayLike<number>;

export function isFiniteNumber(v: unknown): v is number {
	return typeof v === "number" && Number.isFinite(v);
}

export function mercatorZFromAltitude(metres: number, latDeg: number): number {
	if (!isFiniteNumber(metres) || !isFiniteNumber(latDeg)) throw new Error("mercatorZFromAltitude: non-finite input");
	if (Math.abs(latDeg) >= 89.5) throw new Error("mercatorZFromAltitude: latitude outside usable range");
	const circumference = TWO_PI * EARTH_RADIUS_M * Math.cos((latDeg * Math.PI) / 180);
	if (!(circumference > 0)) throw new Error("mercatorZFromAltitude: invalid circumference");
	return metres / circumference;
}

export function lngLatToMercator(lng: number, lat: number): Vec2 {
	if (!isFiniteNumber(lng) || !isFiniteNumber(lat)) throw new Error("lngLatToMercator: non-finite coordinate");
	const x = (180 + lng) / 360;
	const sin = Math.sin((lat * Math.PI) / 180);
	const y = 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
	return [x, y];
}

export function mercatorToLngLat(x: number, y: number): Vec2 {
	if (!isFiniteNumber(x) || !isFiniteNumber(y)) throw new Error("mercatorToLngLat: non-finite mercator");
	const lng = x * 360 - 180;
	const y2 = 180 - y * 360;
	const lat = (360 / Math.PI) * Math.atan(Math.exp((y2 * Math.PI) / 180)) - 90;
	return [lng, lat];
}

/** Reject non-Mercator map projections (globe/vertical-perspective/custom) before drawing. */
export function projectionSupported(projection: any): { ok: boolean; name: string; reason: string | null } {
	if (projection === undefined || projection === null) return { ok: true, name: "mercator", reason: null };
	const name = typeof projection === "string" ? projection : String(projection.type ?? projection.name ?? "");
	if (name === "" || name === "mercator") return { ok: true, name: "mercator", reason: null };
	return { ok: false, name, reason: `unsupported map projection: ${name}` };
}

export function assertMercatorProjection(projection: any): void {
	const p = projectionSupported(projection);
	if (!p.ok) throw new Error(p.reason ?? "unsupported projection");
}

export type LocalTransformParams = {
	originMerc: Vec2;
	worldSize: number;
	latDeg: number;
	baseMetres?: number;
};

/** Column-major 4x4 mapping local ENU (e,n,u) -> world-pixel XY / metre Z. */
export function mapFromLocalMatrix(params: LocalTransformParams): Float64Array {
	const { originMerc, worldSize, latDeg } = params;
	const baseMetres = params.baseMetres ?? 0;
	if (!Array.isArray(originMerc) || originMerc.length !== 2 || !originMerc.every(isFiniteNumber)) throw new Error("mapFromLocalMatrix: invalid originMerc");
	if (!isFiniteNumber(worldSize) || !(worldSize > 0)) throw new Error("mapFromLocalMatrix: worldSize must be positive finite");
	if (!isFiniteNumber(latDeg) || Math.abs(latDeg) > WEB_MERCATOR_MAX_LAT) throw new Error("mapFromLocalMatrix: latitude outside Mercator domain");
	if (!isFiniteNumber(baseMetres)) throw new Error("mapFromLocalMatrix: non-finite baseMetres");
	const s = mercatorZFromAltitude(1, latDeg);
	const out = new Float64Array(16);
	out[0] = worldSize * s;
	out[5] = -worldSize * s;
	out[10] = 1;
	out[12] = worldSize * originMerc[0];
	out[13] = worldSize * originMerc[1];
	out[14] = baseMetres;
	out[15] = 1;
	return out;
}

/** Double-precision column-major 4x4 multiply: out = a * b. */
export function mul4(a: Mat4, b: Mat4): Float64Array {
	if (!a || !b || a.length !== 16 || b.length !== 16) throw new Error("mul4: matrices must have 16 elements");
	const out = new Float64Array(16);
	for (let c = 0; c < 4; c += 1) {
		for (let r = 0; r < 4; r += 1) {
			let sum = 0;
			for (let k = 0; k < 4; k += 1) sum += Number(a[k * 4 + r]) * Number(b[c * 4 + k]);
			out[c * 4 + r] = sum;
		}
	}
	return out;
}

export function mulVec4(m: Mat4, v: ArrayLike<number>): [number, number, number, number] {
	const x = Number(v[0]), y = Number(v[1]), z = Number(v[2]), w = Number(v[3] ?? 1);
	return [
		Number(m[0]) * x + Number(m[4]) * y + Number(m[8]) * z + Number(m[12]) * w,
		Number(m[1]) * x + Number(m[5]) * y + Number(m[9]) * z + Number(m[13]) * w,
		Number(m[2]) * x + Number(m[6]) * y + Number(m[10]) * z + Number(m[14]) * w,
		Number(m[3]) * x + Number(m[7]) * y + Number(m[11]) * z + Number(m[15]) * w,
	];
}

export type ComposeInput = {
	baseClipFromMap: Mat4;
	originLngLat: Vec2;
	worldSize: number;
	baseMetres?: number;
	projection?: any;
};

export type ComposedLocalProjection = {
	clipFromLocal: Float64Array;
	mapFromLocal: Float64Array;
	clipFromMap: Float64Array;
	originMerc: Vec2;
	latDeg: number;
	worldSize: number;
	baseMetres: number;
	s: number;
};

export function composeClipFromLocal(input: ComposeInput): ComposedLocalProjection {
	assertMercatorProjection(input.projection);
	const base = input.baseClipFromMap;
	if (!base || base.length !== 16) throw new Error("composeClipFromLocal: base clipFromMap must have 16 elements");
	for (let i = 0; i < 16; i += 1) if (!isFiniteNumber(Number(base[i]))) throw new Error(`composeClipFromLocal: non-finite base matrix element ${i}`);
	const origin = input.originLngLat;
	if (!Array.isArray(origin) || origin.length !== 2 || !origin.every(isFiniteNumber)) throw new Error("composeClipFromLocal: invalid originLngLat");
	const latDeg = origin[1];
	const baseMetres = input.baseMetres ?? 0;
	const originMerc = lngLatToMercator(origin[0], origin[1]);
	const mapFromLocal = mapFromLocalMatrix({ originMerc, worldSize: input.worldSize, latDeg, baseMetres });
	const clipFromMap = Float64Array.from(Array.from(base, Number));
	const clipFromLocal = mul4(clipFromMap, mapFromLocal);
	return { clipFromLocal, mapFromLocal, clipFromMap, originMerc, latDeg, worldSize: input.worldSize, baseMetres, s: mercatorZFromAltitude(1, latDeg) };
}

export function localToWorldPixel(local: Vec3, params: LocalTransformParams): Vec3 {
	const s = mercatorZFromAltitude(1, params.latDeg);
	const baseMetres = params.baseMetres ?? 0;
	return [
		params.worldSize * params.originMerc[0] + params.worldSize * s * local[0],
		params.worldSize * params.originMerc[1] - params.worldSize * s * local[1],
		baseMetres + local[2],
	];
}

/** Normalized Mercator/lnglat corresponding to a local ENU point under the same linear-s convention. */
export function localToLngLat(originMerc: Vec2, latDeg: number, local: Vec2 | Vec3): Vec2 {
	const s = mercatorZFromAltitude(1, latDeg);
	const mx = originMerc[0] + s * local[0];
	const my = originMerc[1] - s * local[1];
	return mercatorToLngLat(mx, my);
}

export type ViewportCss = { width: number; height: number };

export function clipToNdc(clip: ArrayLike<number>): [number, number, number, number] {
	const w = Number(clip[3]);
	if (!(Math.abs(w) > 1e-12)) return [NaN, NaN, NaN, w];
	return [Number(clip[0]) / w, Number(clip[1]) / w, Number(clip[2]) / w, w];
}

/** Clip NDC -> MapLibre CSS pixel coordinates relative to the map container. */
export function ndcToCss(ndc: ArrayLike<number>, viewport: ViewportCss): Vec2 {
	return [(Number(ndc[0]) * 0.5 + 0.5) * viewport.width, (0.5 - Number(ndc[1]) * 0.5) * viewport.height];
}

export function projectLocalClip(matrix: Mat4, local: Vec3): [number, number, number, number] {
	return mulVec4(matrix, [local[0], local[1], local[2], 1]);
}

export function projectLocalToCss(matrix: Mat4, local: Vec3, viewport: ViewportCss): { css: Vec2; ndc: [number, number, number, number]; clip: [number, number, number, number]; visible: boolean; behind: boolean } {
	const clip = projectLocalClip(matrix, local);
	const ndc = clipToNdc(clip);
	const behind = !(Number(clip[3]) > 0);
	const css = ndcToCss(ndc, viewport);
	const visible = !behind && Number.isFinite(css[0]) && Number.isFinite(css[1]) && css[0] >= 0 && css[1] >= 0 && css[0] <= viewport.width && css[1] <= viewport.height;
	return { css, ndc, clip, visible, behind };
}

/** Independent path for raised-point probes: MapLibre base matrix * world-pixel local point. */
export function projectRaisedWithBase(baseClipFromMap: Mat4, params: LocalTransformParams, local: Vec3, viewport: ViewportCss) {
	const world = localToWorldPixel(local, params);
	const clip = mulVec4(baseClipFromMap, [world[0], world[1], world[2], 1]);
	const ndc = clipToNdc(clip);
	return { world, clip, ndc, css: ndcToCss(ndc, viewport), behind: !(Number(clip[3]) > 0) };
}

/** Standard 4x4 inversion (column-major) used to keep the matrix-driven camera inverse in step. */
export function invert4(m: Mat4): Float64Array {
	const a = Array.from(m, Number) as number[];
	if (a.length !== 16) throw new Error("invert4: matrix must have 16 elements");
	const out = new Float64Array(16);
	const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
	const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
	const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
	const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];
	const b00 = a00 * a11 - a01 * a10;
	const b01 = a00 * a12 - a02 * a10;
	const b02 = a00 * a13 - a03 * a10;
	const b03 = a01 * a12 - a02 * a11;
	const b04 = a01 * a13 - a03 * a11;
	const b05 = a02 * a13 - a03 * a12;
	const b06 = a20 * a31 - a21 * a30;
	const b07 = a20 * a32 - a22 * a30;
	const b08 = a20 * a33 - a23 * a30;
	const b09 = a21 * a32 - a22 * a31;
	const b10 = a21 * a33 - a23 * a31;
	const b11 = a22 * a33 - a23 * a32;
	let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
	if (!det) throw new Error("invert4: singular matrix");
	det = 1.0 / det;
	out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
	out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
	out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
	out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
	out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
	out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
	out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
	out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
	out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
	out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
	out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
	out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
	out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
	out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
	out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
	out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
	return out;
}
