/**
 * Types for `sea-layer.mjs`: a MapLibre custom layer, so the app's strict TS import is honest
 * without pulling MapLibre's types into the build.
 */

export interface SeaLayerOptions {
	id?: string;
	enabled?: () => boolean;
	sunAzimuth?: number;
	/** Ambient clock in seconds (the miniature's driver); absent = the still, shipped sea. */
	time?: () => number;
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
	sunX?: number;
	horizon?: number;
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
	/** Harness only: force the pass on/off for a paired frame time; null returns to the gate. */
	setEnabled(on: boolean | null): void;
	getStats(): SeaLayerStats;
	onRemove(map: any, gl: WebGL2RenderingContext): void;
}

export declare function createSeaLayer(options: SeaLayerOptions): SeaLayer;
