/** Types for `material-kit.mjs`: the opt-in AI material kit runtime helpers. */

export declare const MATERIAL_PATTERN_PIXEL_RATIO: number;
export declare function parseMaterialsFlag(search: string | URLSearchParams): boolean;

export interface LoadedGLTexture {
	texture: WebGLTexture;
	width: number;
	height: number;
	bytes: number;
}

export declare function loadGLTexture(
	gl: WebGL2RenderingContext | WebGLRenderingContext,
	url: string,
	opts?: { fetchImpl?: typeof fetch; clamp?: boolean; mipmap?: boolean },
): Promise<LoadedGLTexture>;

export declare function createFallbackTexture(gl: WebGL2RenderingContext | WebGLRenderingContext): WebGLTexture;
