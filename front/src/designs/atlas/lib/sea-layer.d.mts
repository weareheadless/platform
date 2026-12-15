/**
 * Types for `sea-layer.mjs`: a MapLibre custom layer, so the app's strict TS import is honest
 * without pulling MapLibre's types into the build.
 */

export interface SeaLayerAssetsDiag {
	requested: boolean;
	loaded: boolean;
	error: string | null;
	bytes: number;
	width: number;
	height: number;
	decodedBytes: number;
	format?: string;
}

export interface SeaLayerAssets {
	sea?: { url: string; width?: number; height?: number; bytes?: number; sha256?: string } | null;
	sky?: { url: string; width?: number; height?: number; bytes?: number; sha256?: string } | null;
}

export interface SeaLayerOptions {
	id?: string;
	enabled?: () => boolean;
	sunAzimuth?: number;
	sunElevation?: number;
	/** Ambient clock in seconds (the miniature's driver); absent = the still, shipped sea. */
	time?: () => number;
	/** P06c preview mode (`both`/`water`/`sky`); absent/false keeps the shipped shader path. */
	preview?: "both" | "water" | "sky" | false | null;
	assets?: SeaLayerAssets | null;
}

export interface SeaLayerStats {
	frames: number;
	copies: number;
	draws: number;
	width: number;
	height: number;
	enabled: boolean;
	look: "landscape" | "model";
	sunAzimuth: number;
	sunElevation: number;
	sunX?: number;
	horizon?: number;
	preview: boolean;
	previewMode: "both" | "water" | "sky" | null;
	hasWaterTex: boolean;
	hasSkyTex: boolean;
	assets: { sea: SeaLayerAssetsDiag; sky: SeaLayerAssetsDiag; errors: string[] } | null;
	originMerc: [number, number] | null;
	mode?: "both" | "water" | "sky";
	waterBit?: number;
	skyBit?: number;
}

export interface SeaLayer {
	id: string;
	type: "custom";
	renderingMode: "2d";
	onAdd(map: any, gl: WebGL2RenderingContext): void;
	render(gl: WebGL2RenderingContext, args: any): void;
	setLook(name: "landscape" | "model"): void;
	setPalette(palette: Record<string, any>): void;
	setSunAzimuth(deg: number): void;
	setSun(azimuthDeg: number, elevationDeg: number): void;
	setPreviewMode(mode: "both" | "water" | "sky"): void;
	/** Harness only: force the pass on/off for a paired frame time; null returns to the gate. */
	setEnabled(on: boolean | null): void;
	getStats(): SeaLayerStats;
	onRemove(map: any, gl: WebGL2RenderingContext): void;
}

export declare function createSeaLayer(options: SeaLayerOptions): SeaLayer;
