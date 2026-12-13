/** Types for `beacon-layer.mjs`. */
export declare function beaconScale(zoom: number): number;
export declare function beaconMetrics(zoom: number): { scale: number; stem: number; stemW: number; bulb: number; halo: number } | null;
export interface BeaconLayer {
	id: string;
	type: "custom";
	renderingMode: "2d";
	onAdd(map: any, gl: WebGL2RenderingContext): void;
	render(gl: WebGL2RenderingContext): void;
	getStats(): Record<string, any>;
	onRemove(map: any, gl: WebGL2RenderingContext): void;
}
export declare function createBeaconLayer(options: {
	id?: string;
	color?: string;
	minZoom?: number;
	enabled: () => boolean;
	revealed: () => string | null;
	points: () => { lng: number; lat: number; slug: string }[];
}): BeaconLayer;
