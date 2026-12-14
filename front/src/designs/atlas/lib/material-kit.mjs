/**
 * Runtime helpers for the experimental AI material kit (`?materials=on`).
 *
 * The kit itself is built out-of-band (`front/scripts/atlas-materials/build_kit.py`) and
 * described by `materials-manifest.ts`. Everything here is opt-in: with the flag off none of
 * these functions is called and the map runs the exact code path it ran before.
 */

/**
 * World repeat-scale knob for the wall/roof fill-extrusion patterns: MapLibre divides the
 * pattern's display size by this number, so a larger pixelRatio shrinks the repeat period on
 * screen (more repeats per wall/roof). Tunable; recorded in the harness diagnostics.
 */
export const MATERIAL_PATTERN_PIXEL_RATIO = 4;

/** `?materials=on` or `?materials=1` enables the prototype; anything else is off. */
export function parseMaterialsFlag(search) {
	const params = typeof search === "string" ? new URLSearchParams(search) : search;
	if (!params || typeof params.get !== "function") return false;
	const value = params.get("materials");
	return value === "on" || value === "1";
}

/**
 * Fetch an image URL and upload it as a tiled, mipmapped WebGL texture.
 *
 * Detail sheets are black/white RGB with alpha carrying the signed perturbation, so the
 * unpremultiplied channel values are what the shader decodes; `premultiplyAlpha: "none"` on the
 * bitmap and `UNPACK_PREMULTIPLY_ALPHA_WEBGL = false` keep white/black intact under alpha.
 * Fail-soft: the caller catches a rejected promise and keeps its flat path.
 */
export async function loadGLTexture(gl, url, opts = {}) {
	const fetchImpl = opts.fetchImpl || fetch;
	const res = await fetchImpl(url, {});
	if (!res.ok) throw new Error(`texture ${res.status} ${url}`);
	const blob = await res.blob();
	let source;
	if (typeof createImageBitmap === "function") {
		try {
			source = await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
		} catch {
			source = await createImageBitmap(blob, { premultiplyAlpha: "none" });
		}
	} else {
		source = await new Promise((resolve, reject) => {
			const img = new Image();
			const objectUrl = URL.createObjectURL(blob);
			img.onload = () => {
				URL.revokeObjectURL(objectUrl);
				resolve(img);
			};
			img.onerror = () => {
				URL.revokeObjectURL(objectUrl);
				reject(new Error(`image decode failed ${url}`));
			};
			img.src = objectUrl;
		});
	}
	const tex = gl.createTexture();
	gl.bindTexture(gl.TEXTURE_2D, tex);
	gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
	gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
	gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
	const wrap = opts.clamp ? gl.CLAMP_TO_EDGE : gl.REPEAT;
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, opts.mipmap === false ? gl.LINEAR : gl.LINEAR_MIPMAP_LINEAR);
	if (opts.mipmap !== false) gl.generateMipmap(gl.TEXTURE_2D);
	const width = source.width || source.naturalWidth || 0;
	const height = source.height || source.naturalHeight || 0;
	if (typeof source.close === "function") source.close();
	return { texture: tex, width, height, bytes: blob.size };
}

/** A 1x1 opaque white fallback texture so a sampler uniform is always bound to a valid object. */
export function createFallbackTexture(gl) {
	const tex = gl.createTexture();
	gl.bindTexture(gl.TEXTURE_2D, tex);
	gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
	return tex;
}
