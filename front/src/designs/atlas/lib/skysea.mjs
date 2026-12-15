/**
 * P06c sky/sea preview: world-anchored water and wrapped cloud sky.
 *
 * Everything in this module is pure except `loadSkySeaTextures`; the shader in
 * `sea-layer.mjs` embeds the same constants and equations so the deterministic tests
 * can exercise the exact parameter choices without a browser. The preview is opt-in
 * (`?atmosphere=on|water|sky|both`) and the default route never calls this path.
 */

export const EARTH_RADIUS_M = 6371008.8;
export const TWO_PI = Math.PI * 2;
export const METRES_PER_MERCATOR_AT_LAT = (latDeg) => TWO_PI * EARTH_RADIUS_M * Math.cos((latDeg * Math.PI) / 180);

/** One fixed palette of wave scales/directions, shared with the GLSL preview shader. */
export const SKYSEA = {
	maxWaterDistanceM: 12000,
	broad: {
		// 12-25 m variation: world-anchored directional trains with different headings.
		// Four headings break the regular two-sine crosshatch into organic swell without
		// leaving the broad 12-25 m band; weights sum to 1.
		components: [
			{ wavelengthM: 24.0, directionDeg: 28, weight: 0.34, speed: 0.80 },
			{ wavelengthM: 15.0, directionDeg: 62, weight: 0.26, speed: 0.55 },
			{ wavelengthM: 18.0, directionDeg: 118, weight: 0.22, speed: 0.68 },
			{ wavelengthM: 21.0, directionDeg: -15, weight: 0.18, speed: 0.47 },
		],
		slopeGain: 0.55,
	},
	fine: {
		// 1-3 m ripples: different headings from the broad trains; weights sum to 1.
		components: [
			{ wavelengthM: 2.8, directionDeg: 104, weight: 0.32, speed: 0.52 },
			{ wavelengthM: 2.0, directionDeg: 132, weight: 0.24, speed: 0.44 },
			{ wavelengthM: 1.4, directionDeg: 72, weight: 0.22, speed: 0.34 },
			{ wavelengthM: 2.4, directionDeg: -35, weight: 0.22, speed: 0.39 },
		],
		slopeGain: 0.055,
	},
	// Pixel-footprint attenuation: exp(-ATTEN_K * (footprint / wavelength)^2).
	attenuationK: 2.5,
	// Water sheet world periods (metres per repeat) for the 06b packed texture contract.
	waterPeriodBroadM: 18.0,
	waterPeriodFineM: 2.4,
	cloud: {
		heightM: 2400,
		fadeM: 32000,
		band1Scale: [30, 10],
		band2Scale: [15, 5],
		band1Drift: 0.004,
		band2Drift: 0.0015,
		bandMix: 0.35,
		edgeOffset: 0.18,
		edgeGain: 4.0,
		verticalOffset: 0,
	},
};

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const smoothstep = (a, b, x) => {
	const t = clamp((x - a) / (b - a), 0, 1);
	return t * t * (3 - 2 * t);
};
const fract = (x) => x - Math.floor(x);
const norm3 = (v) => {
	const l = Math.hypot(v[0], v[1], v[2]) || 1;
	return [v[0] / l, v[1] / l, v[2] / l];
};

/** Parse the opt-in preview flag. Unknown values are off, like every other Atlas door. */
export function parseAtmosphereFlag(search) {
	const params = typeof search === "string" ? new URLSearchParams(search) : search;
	if (!params || typeof params.get !== "function") return null;
	const value = params.get("atmosphere");
	if (value === "on" || value === "1" || value === "both") return "both";
	if (value === "water" || value === "sky") return value;
	return null;
}

/** Parse the opt-in P06d/P07 world preview flag. Ablation/shared modes only; unknown/off is off. */
export function parseWorldFlag(search) {
	const params = typeof search === "string" ? new URLSearchParams(search) : search;
	if (!params || typeof params.get !== "function") return null;
	const value = params.get("world");
	if (value === "architecture" || value === "foliage") return value;
	if (value === "shared" || value === "three") return "shared";
	if (value === "both" || value === "on" || value === "1") return "both";
	return null;
}

/** Shortest signed angle from a to b in degrees, in (-180, 180]. */
export function angleDeltaDeg(a, b) {
	let d = ((b - a + 180) % 360 + 360) % 360 - 180;
	if (d === -180) d = 180;
	return d;
}

/** Local ENU unit vector toward a light at azimuth (clockwise from north) and elevation. */
export function sunVector(azimuthDeg, elevationDeg) {
	const az = (azimuthDeg * Math.PI) / 180;
	const el = (elevationDeg * Math.PI) / 180;
	const c = Math.cos(el);
	return [Math.sin(az) * c, Math.cos(az) * c, Math.sin(el)];
}

/** Lng/lat to MapLibre normalized Mercator [0,1]^2 (y grows south). */
export function lngLatToMercator(lng, lat) {
	const x = (lng + 180) / 360;
	const sin = Math.sin((lat * Math.PI) / 180);
	const y = 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
	return [x, y];
}


/**
 * Compose MapLibre's screen-pixel -> world-pixel homogeneous matrix inversion with the
 * normalized-Mercator -> local-ENU-metre transform in double precision on the CPU.
 * Doing this before uploading avoids subtracting two ~10^7 world values in float32 in the
 * shader, which quantized local wave positions to ~1 m blocks and sky rays to wedges.
 * `pixInv` is column-major 4x4 matching `transform._pixelMatrixInverse`; the returned
 * column-major matrix maps `[cssPxX, cssPxY, clipZ, 1]` to homogeneous local `[xM, yM, zM, w]`.
 */
export function composePixelToLocalMatrix(pixInv, worldSize, originMerc, latDeg) {
	const m = Array.from(pixInv, Number);
	const sx = METRES_PER_MERCATOR_AT_LAT(latDeg) / Math.max(1, Number(worldSize) || 1);
	const tx = Number(originMerc?.[0] ?? 0.5) * METRES_PER_MERCATOR_AT_LAT(latDeg);
	const ty = Number(originMerc?.[1] ?? 0.5) * METRES_PER_MERCATOR_AT_LAT(latDeg);
	const row = (r) => [m[r], m[4 + r], m[8 + r], m[12 + r]];
	const r0 = row(0), r1 = row(1), r2 = row(2), r3 = row(3);
	const outRows = [
		r0.map((v, i) => sx * v - tx * r3[i]),
		r1.map((v, i) => -sx * v + ty * r3[i]),
		r2.slice(),
		r3.slice(),
	];
	// Back to column-major for GLSL / uniformMatrix4fv.
	const out = new Array(16);
	for (let c = 0; c < 4; c += 1) for (let r = 0; r < 4; r += 1) out[c * 4 + r] = outRows[r][c];
	return out;
}

/** Convert a normalized Mercator point to local ENU metres about a fixed origin. */
export function mercatorToLocal(merc, originMerc, latDeg) {
	const scale = METRES_PER_MERCATOR_AT_LAT(latDeg);
	return [(merc[0] - originMerc[0]) * scale, -(merc[1] - originMerc[1]) * scale];
}

/** A wave component's unit travel direction in local ENU (east, north). */
export function waveDirection(deg) {
	const r = (deg * Math.PI) / 180;
	return [Math.sin(r), Math.cos(r)];
}

/** Attenuate an unresolved wave train by the world-metre footprint of one pixel. */
export function waveAttenuation(footprintM, wavelengthM) {
	const q = footprintM / wavelengthM;
	return Math.exp(-SKYSEA.attenuationK * q * q);
}

/**
 * World-metre footprint of one rendered pixel on the water plane.
 * `dirZ` is the downward component of the unit view ray (negative looking down).
 */
export function pixelFootprint(rayDistanceM, dirZ, fovRad, bufferHeightPx) {
	const pixelAngle = (2 * Math.tan(fovRad / 2)) / Math.max(1, bufferHeightPx);
	const grazing = Math.max(Math.abs(dirZ), 0.001);
	return Math.min(1e5, (Math.max(0, rayDistanceM) * pixelAngle) / grazing);
}

/**
 * Intersect a local-metre view ray with the z=0 water plane. A forward downward hit
 * returns the point; a near-parallel/backward ray returns the distant-water limit.
 * The caller must only use the clamped point inside the existing coastline mask.
 */
export function intersectWaterPlane(eye, dir, maxDistanceM = SKYSEA.maxWaterDistanceM) {
	const d = norm3(dir);
	if (d[2] < -1e-5 && eye[2] > 0) {
		const t = -eye[2] / d[2];
		if (t > 0 && t <= maxDistanceM) {
			return { clamped: false, distance: t, point: [eye[0] + d[0] * t, eye[1] + d[1] * t], direction: d };
		}
	}
	const h = Math.hypot(d[0], d[1]) || 1;
	return {
		clamped: true,
		distance: maxDistanceM,
		point: [eye[0] + (d[0] / h) * maxDistanceM, eye[1] + (d[1] / h) * maxDistanceM],
		direction: d,
	};
}

/** Height and world-space normal of the two-scale wave field at a fixed world point. */
export function waveField(point, motionTime = 0, footprintM = 0.01) {
	const [x, y] = point;
	let h = 0;
	let dhx = 0;
	let dhy = 0;
	let broadAtten = 0;
	let fineAtten = 0;
	for (const scaleName of ["broad", "fine"]) {
		const scale = SKYSEA[scaleName];
		let attScale = 0;
		for (const c of scale.components) {
			const k = TWO_PI / c.wavelengthM;
			const d = waveDirection(c.directionDeg);
			const att = waveAttenuation(footprintM, c.wavelengthM);
			if (scaleName === "broad") broadAtten = Math.max(broadAtten, att);
			else fineAtten = Math.max(fineAtten, att);
			attScale = Math.max(attScale, att);
			const phase = k * (x * d[0] + y * d[1]) - k * c.speed * motionTime;
			h += c.weight * Math.sin(phase) * att;
			const dh = c.weight * k * Math.cos(phase) * att * scale.slopeGain;
			dhx += dh * d[0];
			dhy += dh * d[1];
		}
	}
	const n = norm3([-dhx, -dhy, 1]);
	return { height: h, normal: n, dhdx: dhx, dhdy: dhy, broadAttenuation: broadAtten, fineAttenuation: fineAtten };
}

/** Specular glint response from world view, normal and live light vectors. */
export function glintFromVectors(normal, viewDir, lightDir, roughness = 0.5) {
	const N = norm3(normal);
	const V = norm3(viewDir);
	const L = norm3(lightDir);
	const H = norm3([L[0] + V[0], L[1] + V[1], L[2] + V[2]]);
	const nh = Math.max(0, N[0] * H[0] + N[1] * H[1] + N[2] * H[2]);
	const shininess = 180 * (1 - clamp(roughness, 0, 0.9)) + 12;
	const broad = Math.pow(nh, Math.max(12, shininess * 0.28));
	const tight = Math.pow(nh, shininess);
	const sparkle = Math.pow(nh, shininess * 3.2);
	return { half: H, nDotH: nh, broad, tight, sparkle, total: broad * 0.35 + tight * 2.2 + sparkle * 3.2 };
}

/** The light direction that places the mirror glint on a normal/view pair. */
export function mirrorLightDirection(normal, viewDir) {
	const N = norm3(normal);
	const V = norm3(viewDir);
	const vn = V[0] * N[0] + V[1] * N[1] + V[2] * N[2];
	return norm3([2 * vn * N[0] - V[0], 2 * vn * N[1] - V[1], 2 * vn * N[2] - V[2]]);
}

/** World view direction to the 06b sky strip / procedural sky: S=azimuth/360 (0=N), T=elevation/(pi/2). */
export function dirToSkyUV(dir) {
	const d = norm3(dir);
	const elev = Math.asin(clamp(d[2], -1, 1));
	let az = Math.atan2(d[0], d[1]);
	if (az < 0) az += TWO_PI;
	return { u: fract(az / TWO_PI), v: clamp(elev / (Math.PI / 2), 0, 1), azimuthDeg: (az * 180) / Math.PI, elevationDeg: (elev * 180) / Math.PI };
}

const hash2 = (x, y) => {
	let px = fract(x * 123.34 + y * 456.21);
	let py = fract((x + 45.32) * 0.371 + (y + 45.32) * 0.529);
	const d = px * (px + 45.32) + py * (py + 45.32);
	px = fract(px + d);
	py = fract(py + d);
	return fract(px * py);
};

function periodicValueNoise(x, y, periodX) {
	const ix = Math.floor(x);
	const iy = Math.floor(y);
	const fx = x - ix;
	const fy = y - iy;
	const sx = fx * fx * (3 - 2 * fx);
	const sy = fy * fy * (3 - 2 * fy);
	const wrap = (n) => ((n % periodX) + periodX) % periodX;
	const a = hash2(wrap(ix), iy);
	const b = hash2(wrap(ix + 1), iy);
	const c = hash2(wrap(ix), iy + 1);
	const d = hash2(wrap(ix + 1), iy + 1);
	return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
}

function cloudBand(u, v, timeSec, band) {
	const cfg = SKYSEA.cloud;
	const scale = band === 0 ? cfg.band1Scale : cfg.band2Scale;
	const drift = band === 0 ? cfg.band1Drift : cfg.band2Drift;
	// Base noise has exactly scale[0] cells around the full 360-degree azimuth: period in x is
	// scale[0], so u=1 wraps to u=0 with no discontinuity. Each octave doubles x and period.
	const period = scale[0];
	const x = fract(u) * scale[0] + timeSec * drift * scale[0];
	const y = v * scale[1] + band * 3.7 + cfg.verticalOffset + 0.18 * Math.sin(TWO_PI * fract(u) * 3 + band * 1.3);
	const n =
		0.56 * periodicValueNoise(x, y, period) +
		0.29 * periodicValueNoise(x * 2, y * 2, period * 2) +
		0.15 * periodicValueNoise(x * 4, y * 4, period * 4);
	return { density: smoothstep(0.30, 0.48, n), n };
}

/** Procedural sparse cloud density behind the same interface as the 06b strip. */
export function proceduralCloudDensity(dir, timeSec = 0) {
	const sky = dirToSkyUV(dir);
	const b1 = cloudBand(sky.u, sky.v, timeSec, 0);
	const b2 = cloudBand(sky.u, sky.v, timeSec, 1);
	const density = clamp(b1.density * (1 - SKYSEA.cloud.bandMix) + b2.density * SKYSEA.cloud.bandMix, 0, 1);
	return { density, band1: b1.density, band2: b2.density, u: sky.u, v: sky.v };
}

/** Texture-space sample coordinates for the 06b cylindrical strip (S wraps, T clamps). */
export function cloudTextureUV(dir, timeSec = 0) {
	const sky = dirToSkyUV(dir);
	const cfg = SKYSEA.cloud;
	return {
		band1: [fract(sky.u + timeSec * 0.0005), clamp(sky.v, 0, 1)],
		band2: [fract(sky.u * 0.5 + 0.37 + timeSec * 0.00015), clamp(sky.v * 0.5 + 0.22, 0, 1)],
	};
}

/** View distance to a cloud layer at `cloudHeightM`, from elevation (never screen y). */
export function skyViewDistance(dir, eyeAltM, cloudHeightM = SKYSEA.cloud.heightM) {
	const d = norm3(dir);
	const dz = d[2];
	if (dz <= 0.001) return Infinity;
	return Math.max(1, cloudHeightM - eyeAltM) / dz;
}

/** Fade cloud contrast by view distance; 1 near, 0 towards the horizon. */
export function skyDistanceFade(distanceM, fadeM = SKYSEA.cloud.fadeM) {
	if (!Number.isFinite(distanceM)) return 0;
	return Math.exp(-Math.max(0, distanceM) / fadeM);
}

/** Sun-facing edge light from a density sample and a sample displaced toward the sun. */
export function skyEdgeLight(density, densityTowardSun, gain = SKYSEA.cloud.edgeGain) {
	return clamp((density - densityTowardSun) * gain, 0, 1);
}

/** Cloud gain at night stays dim so R9 night never inherits daytime cloud whites. */
export function cloudGainForNight(night) {
	const n = clamp(night, 0, 1);
	return 0.85 * (1 - n) + 0.10 * n;
}

/**
 * Sky pixel mask: only above the horizon and only where the source is the black void
 * (P05 defect path) or the exact clock background colour. Land pixels never mask in.
 */
export function skyPixelMask({ above, src, bg }) {
	if (!above) return 0;
	const maxC = Math.max(src[0], src[1], src[2]);
	const voidBlack = 1 - smoothstep(0, 0.012, maxC);
	const diff = Math.max(Math.abs(src[0] - bg[0]), Math.abs(src[1] - bg[1]), Math.abs(src[2] - bg[2]));
	const bgMatch = 1 - smoothstep(0.006, 0.024, diff);
	return Math.max(voidBlack, bgMatch);
}

/** 06b asset loader: fetch/decode only when a URL is present; null keeps the fallback. */
export async function loadSkySeaTextures(gl, assets, opts = {}) {
	const out = { sea: null, sky: null, errors: [] };
	const load = async (entry, kind) => {
		if (!entry || !entry.url) return null;
		try {
			const res = await fetch(entry.url, {});
			if (!res.ok) throw new Error(`${kind} texture ${res.status}`);
			const blob = await res.blob();
			let bitmap;
			if (typeof createImageBitmap === "function") {
				try {
					bitmap = await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
				} catch {
					bitmap = await createImageBitmap(blob, { premultiplyAlpha: "none" });
				}
			} else {
				throw new Error("createImageBitmap unavailable");
			}
			const tex = gl.createTexture();
			gl.bindTexture(gl.TEXTURE_2D, tex);
			gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, kind === "sky");
			gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
			let uploaded = false;
			if (kind === "sky") {
				try {
					gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, bitmap);
					uploaded = true;
				} catch {
					uploaded = false;
				}
			}
			if (!uploaded) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, kind === "sky" ? gl.CLAMP_TO_EDGE : gl.REPEAT);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
			try {
				const aniso = gl.getExtension("EXT_texture_filter_anisotropic");
				if (aniso) {
					const max = gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 1;
					gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, max));
				}
			} catch {}
			gl.generateMipmap(gl.TEXTURE_2D);
			gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
			const width = bitmap.width || 0;
			const height = bitmap.height || 0;
			if (typeof bitmap.close === "function") bitmap.close();
			return {
				texture: tex,
				width,
				height,
				bytes: blob.size,
				decodedBytes: Math.round(width * height * (kind === "sky" ? 1 : 4) * 4 / 3),
				format: kind === "sky" ? "R8 (fallback RGBA8)" : "RGBA8",
			};
		} catch (error) {
			out.errors.push(`${kind}: ${String(error?.message ?? error).slice(0, 120)}`);
			return null;
		}
	};
	out.sea = await load(assets?.sea, "sea");
	out.sky = await load(assets?.sky, "sky");
	return out;
}
