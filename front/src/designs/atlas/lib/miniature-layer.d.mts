/** Types for `miniature-layer.mjs`. */
export declare function lensForPitch(pitch: number): number;
export interface MiniatureLayer {
	id: string;
	type: "custom";
	renderingMode: "2d";
	onAdd(map: any, gl: WebGL2RenderingContext): void;
	render(gl: WebGL2RenderingContext): void;
	setGrade(next: Record<string, any>): void;
	setWater(water: number[], invert: number): void;
	getStats(): Record<string, any>;
	onRemove(map: any, gl: WebGL2RenderingContext): void;
}
export declare function createMiniatureLayer(options?: { id?: string; lensEnabled?: () => boolean; reduced?: boolean; spot?: () => { x: number; y: number; veil: number } | null }): MiniatureLayer;
export interface AmbientDriver {
	time(): number;
	update(): void;
	stats(): { running: boolean; paused: string | null; ticks: number; requests: number; time: number; fps: number };
	dispose(): void;
}
export declare function createAmbientDriver(options: { map: any; fps?: number; wants?: () => boolean; busy?: () => boolean }): AmbientDriver;
