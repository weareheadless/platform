/**
 * Types for `roofmesh-layer.mjs`. The layer itself is a plain ES module because it is read
 * by the spike's gates as well as the app; this declaration keeps the app's strict TS
 * import honest without pulling MapLibre's types into the build (the bundle is a local
 * asset, not a dependency).
 */

export interface RoofLight {
	anchor: "viewport" | "map";
	color: string;
	intensity: number;
	position: [number, number, number];
}

export interface RoofMeshStats {
	/** Mesh tiles whose key is in the index and inside the view. */
	visible: number;
	/** Tiles drawn in the last frame (one draw call each). */
	drawn: number;
	draws: number;
	triangles: number;
	fetched: number;
	bytes: number;
	failures: number;
}

export interface RoofMeshOptions {
	id?: string;
	url: string;
	minzoom?: number;
	light?: RoofLight;
	/** The cool sky fill used on faces turned from the sun. */
	sky?: { color: string; fill: number };
	/** Pull the final roof colour toward its own luminance (model bone). 0 = unchanged. */
	desat?: number;
	/** Called every frame: false draws nothing and fetches nothing. */
	enabled?: () => boolean;
	fetchImpl?: typeof fetch;
	hideWalls?: boolean;
	debugNormals?: boolean;
	debugValues?: boolean;
	/** Opt-in AI detail sheet (black/white RGB + alpha delta). Null/absent keeps the flat shader. */
	material?: { url: string; strength?: number } | null;
	onMaterialChange?: ((state: RoofMeshMaterialState) => void) | null;
}

export interface RoofMeshMaterialState {
	requested: boolean;
	active: boolean;
	url: string | null;
	strength: number;
	bytes: number;
	error: string | null;
}

export interface RoofMeshLayer {
	id: string;
	type: "custom";
	renderingMode: "3d";
	onAdd(map: any, gl: WebGL2RenderingContext): void;
	render(gl: WebGL2RenderingContext, args: any): void;
	onRemove(map: any, gl: WebGL2RenderingContext): void;
	setLight(light: { anchor?: string; color: string; intensity: number; position: [number, number, number] }): void;
	setSky(sky: { color: string; fill: number }): void;
	setDesat(value: number): void;
	setEmissive(value: number, color?: string): void;
	getStats(): RoofMeshStats;
	getMaterial(): RoofMeshMaterialState;
	setHideWalls(on: boolean): void;
	setDebugNormals(on: boolean): void;
	setDebugValues(on: boolean): void;
	getLight(): number[] | null;
	project(lon: number, lat: number, alt: number): [number, number] | null;
	projectW(lon: number, lat: number, alt: number): [number, number, number] | null;
}

export declare function createRoofMeshLayer(options: RoofMeshOptions): RoofMeshLayer;
export declare function volumeScale(zoom: number): number;

export declare const COAST_LIGHT: RoofLight;
export declare const ROOF_STOPS: number[];
export declare const ROOF_HEX: string[];
export declare const WALL_STOPS: number[];
export declare const WALL_HEX: string[];
export declare const TERRACOTTA: string;
