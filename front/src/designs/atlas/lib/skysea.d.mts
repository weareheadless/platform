/** Types for `skysea.mjs` (pure world-anchored sea/sky helpers). */

export interface WaveComponent {
	wavelengthM: number;
	directionDeg: number;
	weight: number;
	speed: number;
}
export interface WaveScale {
	components: WaveComponent[];
	slopeGain: number;
}
export const EARTH_RADIUS_M: number;
export const TWO_PI: number;
export const SKYSEA: {
	maxWaterDistanceM: number;
	broad: WaveScale;
	fine: WaveScale;
	attenuationK: number;
	waterPeriodBroadM: number;
	waterPeriodFineM: number;
	cloud: {
		heightM: number;
		fadeM: number;
		band1Scale: [number, number];
		band2Scale: [number, number];
		band1Drift: number;
		band2Drift: number;
		bandMix: number;
		edgeOffset: number;
		edgeGain: number;
	};
};
export function parseAtmosphereFlag(search: string | URLSearchParams): "both" | "water" | "sky" | null;
export function parseWorldFlag(search: string | URLSearchParams): "architecture" | "foliage" | "both" | "shared" | null;
export function angleDeltaDeg(a: number, b: number): number;
export function sunVector(azimuthDeg: number, elevationDeg: number): [number, number, number];
export function lngLatToMercator(lng: number, lat: number): [number, number];
export function composePixelToLocalMatrix(pixInv: ArrayLike<number>, worldSize: number, originMerc: [number, number], latDeg: number): number[];
export function mercatorToLocal(merc: [number, number], originMerc: [number, number], latDeg: number): [number, number];
export function waveDirection(deg: number): [number, number];
export function waveAttenuation(footprintM: number, wavelengthM: number): number;
export function pixelFootprint(rayDistanceM: number, dirZ: number, fovRad: number, bufferHeightPx: number): number;
export function intersectWaterPlane(eye: [number, number, number], dir: [number, number, number], maxDistanceM?: number): {
	clamped: boolean;
	distance: number;
	point: [number, number];
	direction: [number, number, number];
};
export function waveField(point: [number, number], motionTime?: number, footprintM?: number): {
	height: number;
	normal: [number, number, number];
	dhdx: number;
	dhdy: number;
	broadAttenuation: number;
	fineAttenuation: number;
};
export function glintFromVectors(normal: [number, number, number], viewDir: [number, number, number], lightDir: [number, number, number], roughness?: number): {
	half: [number, number, number];
	nDotH: number;
	broad: number;
	tight: number;
	sparkle: number;
	total: number;
};
export function mirrorLightDirection(normal: [number, number, number], viewDir: [number, number, number]): [number, number, number];
export function dirToSkyUV(dir: [number, number, number]): { u: number; v: number; azimuthDeg: number; elevationDeg: number };
export function proceduralCloudDensity(dir: [number, number, number], timeSec?: number): { density: number; band1: number; band2: number; u: number; v: number };
export function cloudTextureUV(dir: [number, number, number], timeSec?: number): { band1: [number, number]; band2: [number, number] };
export function skyViewDistance(dir: [number, number, number], eyeAltM: number, cloudHeightM?: number): number;
export function skyDistanceFade(distanceM: number, fadeM?: number): number;
export function skyEdgeLight(density: number, densityTowardSun: number, gain?: number): number;
export function cloudGainForNight(night: number): number;
export function skyPixelMask(input: { above: boolean; src: [number, number, number]; bg: [number, number, number] }): number;
export function loadSkySeaTextures(gl: WebGL2RenderingContext, assets: { sea?: any; sky?: any } | null, opts?: Record<string, any>): Promise<{
	sea: any;
	sky: any;
	errors: string[];
}>;
export function METRES_PER_MERCATOR_AT_LAT(latDeg: number): number;
