export interface ClockPalette {
	name: string;
	elevation: number;
	night: number;
	windows: number;
	sky: {
		skyColor: string;
		horizonColor: string;
		fogColor: string;
		skyHorizonBlend: number;
		horizonFogBlend: number;
		atmosphereBlend: number;
	};
	bg: string;
	earth: string;
	land: string;
	landcover: {
		opacity: number;
		min: number;
		max: number;
		contrast: number;
		saturation: number;
	};
	vegetation: { dark: string; mid: string; park: string; opacity: number };
	canopy: { opacity: number; min: number; max: number; contrast: number };
	trees: { leaf: string; trunk: string; contact: string; contactAlpha: number; ambient: number; topGain: number };
	shadow: { color: string; alpha: number };
	beach: string;
	water: string;
	shallow: string;
	sand: string;
	surf: string;
	coast: string;
	casing: string;
	road: string;
	walk: string;
	walkEdge: string;
	walls: string[];
	flat: string;
	light: { color: string; intensity: number };
	mesh: { skyColor: string; skyFill: number; desat: number };
	sea: {
		deep: number[];
		far: number[];
		warm: number[];
		edge: number[];
		pathGain: number;
		horizonGain: number;
		greenInvert: number;
		waterLo: number;
		waterHi: number;
		greenLo: number;
		greenHi: number;
		/** The clock's `shallow`/`surf` as 0..1, and the shelf's luminance window and gains. */
		shelf?: number[];
		shelfFrom?: number[];
		shelfGain?: number;
		foam?: number[];
		foamFrom?: number[];
		foamGain?: number;
		cloud?: number;
		cloudScale?: number;
		cloudDrift?: number;
	};
	openings: { color: string; door: string; opacity: number };
	labels: { text: string; halo: string; roadText: string; roadHalo: string };
	emissive: number;
	emissiveColor: string;
	shadeBase: number;
	miniature: {
		tint: number[];
		lift: number[];
		vignette: number;
		lens: number;
		band: number;
		rampUp: number;
		rampDown: number;
		spread: number;
		disc: number;
		ao: string;
		aoOpacity: number;
		aoWidth: number;
		sparkle: number;
		swell: number;
	};
}

export declare function clockPalette(elevation: number, options?: { day?: "sunny" | "model" | "landscape" }): ClockPalette;
export declare function shadeStrength(elevation: number, azimuth: number): number;
