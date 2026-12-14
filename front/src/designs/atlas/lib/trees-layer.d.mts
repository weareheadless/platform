/**
 * Types for `trees-layer.mjs`. The layer is a plain ES module because the capture scripts read
 * it too; this declaration keeps the app's strict TS import honest without pulling MapLibre's
 * types into the build.
 */

export interface TreeLight {
	anchor: "viewport" | "map";
	color: string;
	intensity: number;
	position: [number, number, number];
}

export interface TreePalette {
	/** The crown's base leaf colour; per-tree jitter is applied in the shader from the seed. */
	leaf: string;
	trunk: string;
	/** The soft contact disc, and its alpha: <= 0.35 by design. */
	contact: string;
	contactAlpha: number;
	/** The night floor as a fraction of the leaf: deep green, never black. 0 by day. */
	ambient: number;
	/** Extra leaf colour on upward faces: the sunlit crown top. */
	topGain: number;
}

export interface TreesStats {
	/** z14 tiles whose key is in the index and whose box intersects the frame's frustum. */
	visible: number;
	/** Visible tiles contributing instances in the last frame. */
	tiles: number;
	instances: number;
	triangles: number;
	draws: number;
	fetched: number;
	pending: number;
	/** bytes of trees.bin read (completed ranges), and of the index. */
	bytes: number;
	indexBytes: number;
	/** bytes of trees.bin this pose's prefixes ask for (sum of range lengths), before fetch. */
	requestedBytes: number;
	failures: number;
	zoom: number;
	perTile: number;
	/** Trees that survived the camera-frustum cull, before the instance cap. */
	candidates: number;
	/** Candidate trees dropped by the frame-wide instance cap (0 when the cull fits). */
	culled: number;
	ready: boolean;
	failed: boolean;
}

export interface TreesOptions {
	id?: string;
	binUrl: string;
	indexUrl: string;
	minzoom?: number;
	light?: TreeLight;
	sky?: { color: string; fill: number };
	palette?: TreePalette;
	/** The frame-wide instance ceiling; 60,000 × 54 = 3.2 M triangles at 54/tree. */
	maxInstances?: number;
	/** Called every frame: false draws nothing and fetches nothing. */
	enabled?: () => boolean;
	/** Called once, after the first tree tile has landed; the grain fade keys off it. */
	onReady?: (() => void) | null;
	fetchImpl?: typeof fetch;
	/** Opt-in AI foliage sheet. Null/absent keeps the flat palette shader and fetches nothing. */
	material?: { url: string; meanRGB: number[]; strength?: number } | null;
	onMaterialChange?: ((state: TreesMaterialState) => void) | null;
}

export interface TreesMaterialState {
	requested: boolean;
	active: boolean;
	url: string | null;
	strength: number;
	meanRGB: number[];
	bytes: number;
	error: string | null;
}

export interface TreesLayer {
	id: string;
	type: "custom";
	renderingMode: "3d";
	onAdd(map: any, gl: WebGL2RenderingContext): void;
	render(gl: WebGL2RenderingContext, args: any): void;
	onRemove(map: any, gl: WebGL2RenderingContext): void;
	setPalette(palette: Partial<TreePalette>): void;
	setLight(light: { anchor?: string; color: string; intensity: number; position: [number, number, number] }): void;
	setSky(sky: { color: string; fill: number }): void;
	setDebug(mode: 0 | 1 | 2): void;
	getStats(): TreesStats;
	getMaterial(): TreesMaterialState;
	isReady(): boolean;
	hasFailed(): boolean;
	project(lon: number, lat: number, alt: number): [number, number] | null;
}

export declare function createTreesLayer(options: TreesOptions): TreesLayer;
export declare function treesPerTile(zoom: number): number;
export declare function treeFade(zoom: number): number;
export declare function frustumPlanes(m: ArrayLike<number>): number[][];
export declare function boxInFrustum(planes: number[][], x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): boolean;
export declare const TRIANGLES_PER_TREE: number;
export declare const MAX_INSTANCES: number;
