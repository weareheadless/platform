/**
 * Pure live-data helpers shared by the server service, the SSR strip and the client/world
 * bridge. No fetching, no environment access, no internal diagnostics or credentials.
 */
import type { AtlasLiveData, LiveLocale, LiveState, WorldTrafficSignal } from "./live-types";
export type { LiveLocale };

export const LIVE_STATES: LiveState[] = ["live", "stale", "estimated"];

export function clampNumber(value: number, low: number, high: number): number {
	return Math.min(high, Math.max(low, value));
}

export function finiteNumber(value: unknown): number | null {
	if (value === null || value === undefined || value === "") return null;
	const n = typeof value === "number" ? value : Number(value);
	return Number.isFinite(n) ? n : null;
}

export function roundTo(value: number, digits = 2): number {
	const f = 10 ** digits;
	return Math.round(value * f) / f;
}

export interface TrafficFactors {
	ratio: number | null;
	speedFactor: number;
	densityFactor: number;
}

/**
 * Current speed / free-flow speed and confidence -> vehicle speed and density factors.
 * Neutral (1, 1) when the reading is missing, free-flow, or has zero confidence.
 */
export function trafficFactors(currentSpeedKph: number | null, freeFlowSpeedKph: number | null, confidence: number | null, roadClosure = false): TrafficFactors {
	if (roadClosure) return { ratio: 0, speedFactor: 0.25, densityFactor: 1.75 };
	if (currentSpeedKph === null || freeFlowSpeedKph === null || !Number.isFinite(currentSpeedKph) || !Number.isFinite(freeFlowSpeedKph) || freeFlowSpeedKph <= 0) {
		return { ratio: null, speedFactor: 1, densityFactor: 1 };
	}
	const rawRatio = clampNumber(currentSpeedKph / freeFlowSpeedKph, 0.05, 1.25);
	const trust = confidence === null || !Number.isFinite(confidence) ? 0.5 : clampNumber(confidence, 0, 1);
	const effectiveRatio = clampNumber(1 + (rawRatio - 1) * trust, 0.1, 1.4);
	const speedFactor = clampNumber(Math.pow(effectiveRatio, 0.85), 0.35, 1.15);
	const densityFactor = clampNumber(1 + 0.75 * (1 - effectiveRatio), 0.55, 1.75);
	return {
		ratio: roundTo(rawRatio, 3),
		speedFactor: roundTo(speedFactor, 3),
		densityFactor: roundTo(densityFactor, 3),
	};
}

export function stateLabel(state: LiveState, locale: LiveLocale): string {
	const labels: Record<LiveState, { en: string; es: string }> = {
		live: { en: "live", es: "en vivo" },
		stale: { en: "stale", es: "obsoleto" },
		estimated: { en: "estimated", es: "estimado" },
	};
	return labels[state]?.[locale] ?? labels.estimated[locale];
}

/** Short relative age for tile fetch times: `just now`, `2 min ago`, `1 h ago`. */
export function relativeTime(fetchedAt: string | null, locale: LiveLocale, nowMs = Date.now()): string {
	if (!fetchedAt) return locale === "es" ? "sin hora" : "no time";
	const then = new Date(fetchedAt).getTime();
	if (!Number.isFinite(then)) return locale === "es" ? "sin hora" : "no time";
	const diffSec = Math.max(0, Math.floor((nowMs - then) / 1000));
	if (diffSec < 45) return locale === "es" ? "ahora" : "just now";
	if (diffSec < 3600) {
		const minutes = Math.max(1, Math.floor(diffSec / 60));
		return locale === "es" ? `hace ${minutes} min` : `${minutes} min ago`;
	}
	if (diffSec < 86400) {
		const hours = Math.floor(diffSec / 3600);
		return locale === "es" ? `hace ${hours} h` : `${hours} h ago`;
	}
	const days = Math.floor(diffSec / 86400);
	return locale === "es" ? `hace ${days} d` : `${days} d ago`;
}

/** WMO weather-code label used for the sky word next to the temperature. */
export function skyLabel(code: number | null, locale: LiveLocale): string {
	const es = locale === "es";
	if (code === null || !Number.isFinite(code)) return es ? "Sin dato" : "No data";
	if (code === 0) return es ? "Despejado" : "Clear";
	if (code === 1) return es ? "Mayormente despejado" : "Mainly clear";
	if (code === 2) return es ? "Parcialmente nublado" : "Partly cloudy";
	if (code === 3) return es ? "Nublado" : "Overcast";
	if (code === 45 || code === 48) return es ? "Niebla" : "Fog";
	if (code >= 51 && code <= 57) return es ? "Llovizna" : "Drizzle";
	if (code >= 61 && code <= 67) return es ? "Lluvia" : "Rain";
	if (code >= 71 && code <= 77) return es ? "Nieve" : "Snow";
	if (code >= 80 && code <= 82) return es ? "Chubascos" : "Showers";
	if (code === 85 || code === 86) return es ? "Chubascos de nieve" : "Snow showers";
	if (code >= 95) return es ? "Tormenta" : "Thunderstorm";
	return es ? "Variable" : "Variable";
}

/**
 * Short sky label for the compact tile (fits at 390 px and the desktop strip without
 * ellipsis). The full WMO wording stays in `skyLabel` for the details view.
 */
export function skyLabelShort(code: number | null, locale: LiveLocale): string {
	const es = locale === "es";
	if (code === null || !Number.isFinite(code)) return es ? "Sin dato" : "No data";
	if (code === 0) return es ? "Despejado" : "Clear";
	if (code === 1) return es ? "Poco nuboso" : "Mainly clear";
	if (code === 2) return es ? "Algo nublado" : "Partly cloudy";
	if (code === 3) return es ? "Nublado" : "Overcast";
	if (code === 45 || code === 48) return es ? "Niebla" : "Fog";
	if (code >= 51 && code <= 57) return es ? "Llovizna" : "Drizzle";
	if (code >= 61 && code <= 67) return es ? "Lluvia" : "Rain";
	if (code >= 71 && code <= 77) return es ? "Nieve" : "Snow";
	if (code >= 80 && code <= 82) return es ? "Chubascos" : "Showers";
	if (code === 85 || code === 86) return es ? "Chub. nieve" : "Snow showers";
	if (code >= 95) return es ? "Tormenta" : "Storm";
	return es ? "Variable" : "Variable";
}

/** Weather code + daylight for a compact icon glyph (text only, no external assets). */
export function skyGlyph(code: number | null, isDay: boolean | null): string {
	const day = isDay !== false;
	if (code === 0 || code === 1) return day ? "☀" : "☾";
	if (code === 2) return day ? "⛅" : "☁";
	if (code === 3) return "☁";
	if (code === 45 || code === 48) return "≋";
	if ((code !== null && code >= 51 && code <= 67) || (code !== null && code >= 80 && code <= 82)) return "☂";
	if (code !== null && code >= 71 && code <= 86) return "❄";
	if (code !== null && code >= 95) return "⚡";
	return day ? "☀" : "☾";
}

export function compassPoint(deg: number | null, locale: LiveLocale): string | null {
	if (deg === null || !Number.isFinite(deg)) return null;
	const en = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
	const es = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSO", "SO", "OSO", "O", "ONO", "NO", "NNO"];
	const index = Math.round((((deg % 360) + 360) % 360) / 22.5) % 16;
	return (locale === "es" ? es : en)[index] ?? null;
}

/** The compact world-runtime contract; only live corridors carry non-neutral factors. */
export function compactWorldTraffic(data: AtlasLiveData): WorldTrafficSignal {
	const corridors = (data.traffic?.corridors ?? []).map((corridor) => {
		const live = corridor.state === "live";
		return {
			id: corridor.id,
			label: corridor.nameEn,
			state: corridor.state,
			worldPath: Array.isArray(corridor.worldPath) ? corridor.worldPath.slice() : [],
			matchRadiusM: corridor.matchRadiusM,
			densityFactor: live ? corridor.densityFactor : 1,
			speedFactor: live ? corridor.speedFactor : 1,
			confidence: live ? corridor.confidence : null,
		};
	});
	return {
		state: data.traffic?.state ?? "estimated",
		fetchedAt: data.traffic?.fetchedAt ?? null,
		corridors,
	};
}
