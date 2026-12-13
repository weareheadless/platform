/**
 * Types for `shadow-layer.mjs`. The layer is a plain ES module because the capture scripts read
 * it too; this declaration keeps the app's strict TS import honest without pulling MapLibre's
 * types into the build.
 */

export interface ShadowPalette {
	/** The shade's colour: dark, slightly warm, so a shadow reads as the ground's own colour in
	 *  shade rather than as grey paint. */
	color: string;
	/** Its alpha: 0 at night and at the horizon, about 0.20 at midday. */
	alpha: number;
}

export interface ShadowStats {
	/** z16 tiles in the index whose box intersects the frame's frustum. */
	visible: number;
	/** Visible tiles whose prefix has landed and is being drawn. */
	tiles: number;
	/** Swept hulls in the last frame's buffer. */
	records: number;
	triangles: number;
	draws: number;
	fetched: number;
	pending: number;
	/** bytes of shadows.bin read (completed ranges), and of the index. */
	bytes: number;
	indexBytes: number;
	/** bytes of shadows.bin this pose's prefixes ask for (sum of range lengths), before fetch. */
	requestedBytes: number;
	failures: number;
	zoom: number;
	/** The light the layer was given, in degrees; null before the clock's first paint. */
	elevation: number | null;
	azimuth: number | null;
	ready: boolean;
	failed: boolean;
}

export interface ShadowOptions {
	id?: string;
	binUrl: string;
	indexUrl: string;
	palette?: ShadowPalette;
	/** Called every frame: false draws nothing and fetches nothing. */
	enabled?: () => boolean;
	/** Called once, after the first range has landed. */
	onReady?: (() => void) | null;
	fetchImpl?: typeof fetch;
}

export interface ShadowLayer {
	id: string;
	type: "custom";
	renderingMode: "3d";
	onAdd(map: any, gl: WebGL2RenderingContext): void;
	render(gl: WebGL2RenderingContext, args: any): void;
	onRemove(map: any, gl: WebGL2RenderingContext): void;
	/** Azimuth clockwise from north, elevation above the horizon, both degrees. */
	setSun(azimuth: number, elevation: number): void;
	setPalette(palette: Partial<ShadowPalette>): void;
	getStats(): ShadowStats;
	isReady(): boolean;
	hasFailed(): boolean;
	project(lon: number, lat: number, alt: number): [number, number] | null;
}

export declare function createShadowLayer(options: ShadowOptions): ShadowLayer;
export declare function shadowPrefixFraction(zoom: number): number;
export declare function shadowByteBudget(zoom: number): number;
export declare function shadowFade(zoom: number): number;
export declare function frustumPlanes(m: ArrayLike<number>): number[][];
export declare function boxInFrustum(planes: number[][], x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): boolean;
export declare const MIN_SHADOW_ZOOM: number;
