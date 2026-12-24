/**
 * Shapes shared by the Atlas live-data service, the SSR dashboard strip and the world
 * runtime bridge. Nothing here reads a credential, binding or URL: the server service
 * produces this visitor-safe payload, and every state is one of live | stale | estimated.
 */
export type LiveState = "live" | "stale" | "estimated";
export type LiveLocale = "en" | "es";

export interface LiveWeather {
	state: LiveState;
	source: "open-meteo";
	fetchedAt: string | null;
	observedAt: string | null;
	temperatureC: number | null;
	apparentC: number | null;
	cloudPct: number | null;
	precipitationMm: number | null;
	rainMm: number | null;
	windMs: number | null;
	windGustMs: number | null;
	windDirectionDeg: number | null;
	humidityPct: number | null;
	visibilityM: number | null;
	isDay: boolean | null;
	weatherCode: number | null;
}

export interface LiveSea {
	state: LiveState;
	source: "open-meteo";
	fetchedAt: string | null;
	observedAt: string | null;
	waveHeightM: number | null;
	periodS: number | null;
	waveDirectionDeg: number | null;
	swellHeightM: number | null;
	seaSurfaceTemperatureC: number | null;
}

export interface LiveSun {
	state: LiveState;
	source: "solar";
	fetchedAt: string | null;
	evaluatedAt: string;
	localTime: string;
	localDate: string;
	timeZone: string;
	utcOffsetMinutes: number;
	azimuthDeg: number;
	elevationDeg: number;
	phase: "day" | "twilight" | "night";
	sunriseLocal: string | null;
	sunsetLocal: string | null;
}

export interface LiveTrafficCorridor {
	id: string;
	nameEn: string;
	nameEs: string;
	lat: number;
	lon: number;
	state: LiveState;
	fetchedAt: string | null;
	currentSpeedKph: number | null;
	freeFlowSpeedKph: number | null;
	ratio: number | null;
	confidence: number | null;
	roadClosure: boolean | null;
	/** World metres [x0,z0,x1,z1,...] matching the V4 land routes. */
	worldPath: number[];
	matchRadiusM: number;
	densityFactor: number;
	speedFactor: number;
}

export interface LiveTraffic {
	state: LiveState;
	source: "tomtom" | "model";
	fetchedAt: string | null;
	attributionUrl: string;
	corridors: LiveTrafficCorridor[];
	/** Id of the corridor shown in the compact tile. */
	primaryId: string;
}

export interface LiveCredits {
	openMeteoUrl: string;
	tomtomUrl: string;
	year: number;
}

export interface AtlasLiveData {
	schema: "atlas-live-data/1";
	generatedAt: string;
	place: string;
	weather: LiveWeather;
	sea: LiveSea;
	sun: LiveSun;
	traffic: LiveTraffic;
	credits: LiveCredits;
}

/** Compact contract handed to the V4 world runtime; only live corridors carry factors. */
export interface WorldTrafficSignal {
	state: LiveState;
	fetchedAt: string | null;
	corridors: Array<{
		id: string;
		label: string;
		state: LiveState;
		worldPath: number[];
		matchRadiusM: number;
		densityFactor: number;
		speedFactor: number;
		confidence: number | null;
	}>;
}
