/**
 * The real sun over the map.
 *
 * A low-precision solar position (mean longitude, mean anomaly, obliquity, sidereal time),
 * good to about a hundredth of a degree at the scale of a page; no library and no network.
 * The sun drives the map's light, the ground tint and the HUD's "place time · state" line.
 *
 * The map is the Riviera Maya: local time is America/Cancun (UTC-5, no DST). A `?t=` debug
 * value without a zone is read as that local time, so a screenshot at 17:30 means the coast's
 * 17:30, not the build machine's.
 */
export type SkyState = "night" | "dawn" | "day" | "midday" | "golden";

export type Sun = {
	/** Degrees clockwise from north. */
	azimuth: number;
	/** Degrees above the horizon; negative below it. */
	altitude: number;
	/** Degrees, negative before solar noon. */
	hourAngle: number;
	state: SkyState;
	/** HH:MM in the map's timezone. */
	localTime: string;
	iso: string;
};

export type SkyLight = { color: string; intensity: number; position: [number, number, number] };

export type SkyGround = {
	bg: string;
	earth: string;
	vegetation: string;
	water: string;
	beach: string;
	earthDot: string;
	vegetationDot: string;
	waterDot: string;
	beachDot: string;
	shallow: string;
	sand: string;
	surf: string;
	label: string;
	labelHalo: string;
	coast: string;
	road: string;
	edge: string;
	poiStroke: string;
	tintLand: string;
	tintWater: string;
	tintOpacity: number;
	fog: string;
	fogSoft: string;
	dots: string;
	/** MapLibre fill-extrusion-color (an expression, so the walls keep their height shading). */
	walls: unknown;
};

export type SkyBeams = { ink: string; coral: string; halo: string; glow: number };
export type SkyPoster = { ground: string; dot: string; label: string; ink: string; coral: string; hairline: string };

export type Sky = {
	state: SkyState;
	azimuth: number;
	altitude: number;
	localTime: string;
	light: SkyLight;
	ground: SkyGround;
	beams: SkyBeams;
	poster: SkyPoster;
};

export const MAP_TZ = "America/Cancun";
const MAP_UTC_OFFSET = "-05:00";
const RAD = Math.PI / 180;

/** `?t=2026-12-07T06:30` is local; a value with a zone is used as written. */
export function parseTimeParam(value: string | null | undefined): Date | null {
	if (!value) return null;
	const trimmed = value.trim();
	const local = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(:\d{2})?$/.exec(trimmed);
	if (local) {
		const date = new Date(`${local[1]}T${local[2]}${local[3] ?? ":00"}${MAP_UTC_OFFSET}`);
		return Number.isFinite(date.getTime()) ? date : null;
	}
	const date = new Date(trimmed);
	return Number.isFinite(date.getTime()) ? date : null;
}

export function localTime(date: Date): string {
	return new Intl.DateTimeFormat("en-GB", { timeZone: MAP_TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
}

/** Azimuth (from north, clockwise) and altitude (from the horizon) in degrees. */
export function solarPosition(date: Date, lat: number, lng: number): { azimuth: number; altitude: number; hourAngle: number } {
	const jd = date.getTime() / 86400000 + 2440587.5;
	const n = jd - 2451545.0;
	const meanLongitude = ((280.46 + 0.9856474 * n) % 360 + 360) % 360;
	const meanAnomaly = ((((357.528 + 0.9856003 * n) % 360) + 360) % 360) * RAD;
	const eclipticLongitude = (meanLongitude + 1.915 * Math.sin(meanAnomaly) + 0.02 * Math.sin(2 * meanAnomaly)) * RAD;
	const obliquity = (23.439 - 0.0000004 * n) * RAD;
	const rightAscension = Math.atan2(Math.cos(obliquity) * Math.sin(eclipticLongitude), Math.cos(eclipticLongitude));
	const declination = Math.asin(Math.sin(obliquity) * Math.sin(eclipticLongitude));
	const gmst = (((280.46061837 + 360.98564736629 * (jd - 2451545.0)) % 360) + 360) % 360;
	const hourAngle = ((((gmst + lng - rightAscension / RAD + 540) % 360) + 360) % 360) - 180;
	const h = hourAngle * RAD;
	const latRad = lat * RAD;
	const sinAltitude = Math.sin(latRad) * Math.sin(declination) + Math.cos(latRad) * Math.cos(declination) * Math.cos(h);
	const altitude = Math.asin(Math.max(-1, Math.min(1, sinAltitude)));
	const cosAzimuth = (Math.sin(declination) - Math.sin(latRad) * sinAltitude) / (Math.cos(latRad) * Math.cos(altitude) || 1);
	const azimuthBase = Math.acos(Math.max(-1, Math.min(1, cosAzimuth))) / RAD;
	const azimuth = Math.sin(h) > 0 ? 360 - azimuthBase : azimuthBase;
	return { azimuth, altitude: altitude / RAD, hourAngle };
}

/**
 * Four named moments and the ordinary day between them. Dawn and golden hour are both a low
 * sun; the hour angle says which side of noon it is. Below -12° the map is night.
 */
export function sunState(altitude: number, hourAngle: number): SkyState {
	if (altitude < -12) return "night";
	if (altitude < 12) return hourAngle < 0 ? "dawn" : "golden";
	if (altitude < 45) return "day";
	return "midday";
}

export function sunFor(center: { lat: number; lng: number }, date: Date): Sun {
	const position = solarPosition(date, center.lat, center.lng);
	return {
		...position,
		state: sunState(position.altitude, position.hourAngle),
		localTime: localTime(date),
		iso: date.toISOString(),
	};
}

type Palette = Omit<Sky, "state" | "azimuth" | "altitude" | "localTime" | "light"> & { light: Omit<SkyLight, "position"> };

const WALLS_DAY = ["interpolate", ["linear"], ["coalesce", ["get", "height"], 6], 0, "#fbf6ec", 40, "#f4e7d3", 120, "#ecd8ba"];
const WALLS_NIGHT = ["interpolate", ["linear"], ["coalesce", ["get", "height"], 6], 0, "#c9d4e4", 40, "#b9c6da", 120, "#a8b8cf"];

const PALETTES: Record<SkyState, Palette> = {
	day: {
		light: { color: "#fff1dd", intensity: 0.62 },
		ground: {
			bg: "#f6f1e7", earth: "#f4ecdd", vegetation: "#cfe0c2", water: "#b9ded9", beach: "#ecd9b8",
			earthDot: "#c9bda6", vegetationDot: "#8aa874", waterDot: "#6fb3ac", beachDot: "#c9a86f",
			shallow: "#d8efea", sand: "#ecd9b8", surf: "rgba(255,255,255,0.85)",
			label: "rgba(20,20,19,0.6)", labelHalo: "#f6f1e7", coast: "rgba(20,20,19,0.55)", road: "rgba(20,20,19,0.14)",
			edge: "rgba(20,20,19,0.3)", poiStroke: "#f6f1e7",
			tintLand: "#e8c9a0", tintWater: "#9fc9c4", tintOpacity: 0,
			fog: "#f6f1e7", fogSoft: "rgba(246,241,231,0.5)", dots: "rgba(20,20,19,0.24)", walls: WALLS_DAY,
		},
		beams: { ink: "#141413", coral: "#d97757", halo: "#f6f1e7", glow: 1 },
		poster: { ground: "rgba(20,20,19,0.11)", dot: "rgba(20,20,19,0.5)", label: "rgba(20,20,19,0.55)", ink: "rgba(20,20,19,0.5)", coral: "rgba(217,119,87,0.95)", hairline: "rgba(20,20,19,0.18)" },
	},
	midday: {
		light: { color: "#fff8ee", intensity: 0.7 },
		ground: {
			bg: "#faf6ee", earth: "#f8f1e3", vegetation: "#d4e3c8", water: "#c3e5df", beach: "#f0dfc2",
			earthDot: "#cdc1aa", vegetationDot: "#91b07b", waterDot: "#74b9b2", beachDot: "#cdab72",
			shallow: "#ddf3ee", sand: "#f0dfc2", surf: "rgba(255,255,255,0.9)",
			label: "rgba(20,20,19,0.6)", labelHalo: "#faf6ee", coast: "rgba(20,20,19,0.55)", road: "rgba(20,20,19,0.14)",
			edge: "rgba(20,20,19,0.3)", poiStroke: "#faf6ee",
			tintLand: "#ead0aa", tintWater: "#a6cec8", tintOpacity: 0,
			fog: "#faf6ee", fogSoft: "rgba(250,246,238,0.5)", dots: "rgba(20,20,19,0.22)", walls: WALLS_DAY,
		},
		beams: { ink: "#141413", coral: "#d97757", halo: "#faf6ee", glow: 1 },
		poster: { ground: "rgba(20,20,19,0.1)", dot: "rgba(20,20,19,0.5)", label: "rgba(20,20,19,0.55)", ink: "rgba(20,20,19,0.5)", coral: "rgba(217,119,87,0.95)", hairline: "rgba(20,20,19,0.18)" },
	},
	dawn: {
		light: { color: "#ffd2b4", intensity: 0.55 },
		ground: {
			bg: "#f7e6d9", earth: "#f7e2cf", vegetation: "#d9dcc2", water: "#c9dcd8", beach: "#f1d0ae",
			earthDot: "#d9bda8", vegetationDot: "#aab08e", waterDot: "#7fb3ac", beachDot: "#cfa474",
			shallow: "#e2ded8", sand: "#f1d0ae", surf: "rgba(255,245,235,0.85)",
			label: "rgba(20,20,19,0.62)", labelHalo: "#f7e6d9", coast: "rgba(20,20,19,0.5)", road: "rgba(20,20,19,0.16)",
			edge: "rgba(20,20,19,0.3)", poiStroke: "#f7e6d9",
			tintLand: "#e89a7c", tintWater: "#b98a90", tintOpacity: 0.16,
			fog: "#f4d8c8", fogSoft: "rgba(244,216,200,0.5)", dots: "rgba(20,20,19,0.2)", walls: WALLS_DAY,
		},
		beams: { ink: "#2a1d16", coral: "#d97757", halo: "#f7e6d9", glow: 1.1 },
		poster: { ground: "rgba(20,20,19,0.1)", dot: "rgba(20,20,19,0.48)", label: "rgba(20,20,19,0.55)", ink: "rgba(20,20,19,0.5)", coral: "rgba(217,119,87,0.95)", hairline: "rgba(20,20,19,0.16)" },
	},
	golden: {
		light: { color: "#ffb070", intensity: 0.6 },
		ground: {
			bg: "#f4e2c9", earth: "#f3ddc0", vegetation: "#d8d2ab", water: "#c6d4cc", beach: "#efc9a0",
			earthDot: "#d6b58f", vegetationDot: "#a8a37a", waterDot: "#78aaa2", beachDot: "#cc9c66",
			shallow: "#e4d3bd", sand: "#efc9a0", surf: "rgba(255,244,228,0.85)",
			label: "rgba(20,20,19,0.62)", labelHalo: "#f4e2c9", coast: "rgba(20,20,19,0.5)", road: "rgba(20,20,19,0.15)",
			edge: "rgba(20,20,19,0.32)", poiStroke: "#f4e2c9",
			tintLand: "#e8a35f", tintWater: "#b9826e", tintOpacity: 0.2,
			fog: "#f0d3ae", fogSoft: "rgba(240,211,174,0.5)", dots: "rgba(20,20,19,0.22)", walls: WALLS_DAY,
		},
		beams: { ink: "#2a1d16", coral: "#d97757", halo: "#f4e2c9", glow: 1.15 },
		poster: { ground: "rgba(20,20,19,0.1)", dot: "rgba(20,20,19,0.5)", label: "rgba(20,20,19,0.55)", ink: "rgba(20,20,19,0.5)", coral: "rgba(217,119,87,0.95)", hairline: "rgba(20,20,19,0.18)" },
	},
	night: {
		light: { color: "#8fa6c8", intensity: 0.22 },
		ground: {
			bg: "#0b0f16", earth: "#18202c", vegetation: "#16232a", water: "#0d1a24", beach: "#242832",
			earthDot: "#3a4658", vegetationDot: "#2f4a44", waterDot: "#2f6a70", beachDot: "#4a4a52",
			shallow: "#1c3340", sand: "#2a2a32", surf: "rgba(246,241,231,0.25)",
			label: "rgba(246,241,231,0.72)", labelHalo: "#0b0f16", coast: "rgba(246,241,231,0.45)", road: "rgba(246,241,231,0.12)",
			edge: "rgba(246,241,231,0.55)", poiStroke: "#0b0f16",
			tintLand: "#0a1220", tintWater: "#061420", tintOpacity: 0.6,
			fog: "#0b0f16", fogSoft: "rgba(11,15,22,0.55)", dots: "rgba(246,241,231,0.14)", walls: WALLS_NIGHT,
		},
		beams: { ink: "#f6f1e7", coral: "#e9a184", halo: "#0b0f16", glow: 1.45 },
		poster: { ground: "rgba(246,241,231,0.1)", dot: "rgba(246,241,231,0.55)", label: "rgba(246,241,231,0.7)", ink: "rgba(246,241,231,0.5)", coral: "rgba(233,161,132,0.95)", hairline: "rgba(246,241,231,0.16)" },
	},
};

export function skyFor(sun: Sun, _locale: "en" | "es" = "en"): Sky {
	const palette = PALETTES[sun.state];
	// A low sun rakes the walls; at night the sun is below the horizon, so a soft high moon
	// keeps the volumes readable instead of lighting the buildings from underneath.
	const polar = sun.state === "night" ? 55 : Math.max(8, 90 - Math.max(sun.altitude, 2));
	return {
		state: sun.state,
		azimuth: sun.azimuth,
		altitude: sun.altitude,
		localTime: sun.localTime,
		light: { ...palette.light, position: [1.15, sun.azimuth, polar] },
		ground: palette.ground,
		beams: palette.beams,
		poster: palette.poster,
	};
}
