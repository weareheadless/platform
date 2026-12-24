/**
 * Server-only live data for the Atlas dashboard strip and the V4 vehicle layer.
 *
 * - Weather and waves come from Open-Meteo (no credential).
 * - Traffic comes through the platform integration binding (`env.INTEGRATIONS.trafficFlow`),
 *   which owns the upstream credential, cache and daily cap. This module never reads a
 *   credential, never calls the upstream traffic API directly, and never puts an upstream
 *   error, key, binding name or diagnostic string into the payload.
 * - A missing binding or failed first call yields the existing modelled traffic estimate,
 *   labelled `estimated`; cached readings past their TTL are served as `stale`.
 * - Sun times are computed locally from the NOAA solar position over Tulum.
 *
 * Results are cached per service instance for the TTL in config/live-data.json (5 min).
 */
import configJson from "../config/live-data.json";
import { solarPosition } from "./sun.mjs";
import { finiteNumber, roundTo, trafficFactors } from "./live-model";
import type {
	AtlasLiveData,
	LiveCredits,
	LiveSea,
	LiveState,
	LiveSun,
	LiveTraffic,
	LiveTrafficCorridor,
	LiveWeather,
} from "./live-types";

const SCHEMA = "atlas-live-data/1" as const;
const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
const MARINE_URL = "https://marine-api.open-meteo.com/v1/marine";
const OPEN_METEO_URL = "https://open-meteo.com/";
const TRAFFIC_ATTRIBUTION_URL = "https://www.tomtom.com/legal/copyrights/";
/** Threshold used by NOAA/USNO for the visible upper limb of the sun. */
const SUNRISE_ALTITUDE_DEG = -0.833;

export interface LiveDataConfig {
	schema: string;
	place: string;
	primaryTrafficId: string;
	cache: {
		weatherTtlMs: number;
		seaTtlMs: number;
		trafficTtlMs: number;
		fetchTimeoutMs: number;
	};
	weather: { point: { lat: number; lon: number }; fields: string[] };
	sea: { point: { lat: number; lon: number }; fields: string[] };
	sun: { lat: number; lon: number; timeZone: string; utcOffsetMinutes: number };
	corridors: Array<{
		id: string;
		nameEn: string;
		nameEs: string;
		point: { lat: number; lon: number };
		worldPath: number[];
		matchRadiusM: number;
		modelSpeedKph: number;
	}>;
}

interface TrafficPoint {
	lat: number;
	lon: number;
}

export interface TrafficFlowBinding {
	trafficFlow(input: { points: TrafficPoint[] }): Promise<unknown>;
}

export interface IntegrationEnv {
	INTEGRATIONS?: TrafficFlowBinding;
}

export interface LiveDataDeps {
	/** Explicit environment for tests/local runs; `undefined` reads the worker binding. */
	env?: IntegrationEnv | null;
	fetch?: typeof fetch;
	now?: () => Date;
	config?: LiveDataConfig;
}

interface WeatherSample {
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

interface SeaSample {
	observedAt: string | null;
	waveHeightM: number | null;
	periodS: number | null;
	waveDirectionDeg: number | null;
	swellHeightM: number | null;
	seaSurfaceTemperatureC: number | null;
}

interface CacheEntry<T> {
	value: T;
	fetchedAt: string;
	fetchedMs: number;
	expiresAt: number;
}

const defaultConfig = configJson as unknown as LiveDataConfig;

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isoFrom(value: unknown): string | null {
	if (typeof value !== "string" || !value.trim()) return null;
	const date = new Date(value.trim());
	return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function localParts(date: Date, timeZone: string, utcOffsetMinutes: number) {
	try {
		const parts = new Intl.DateTimeFormat("en-CA", {
			timeZone,
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			hourCycle: "h23",
		}).formatToParts(date);
		const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
		return { year: get("year"), month: get("month"), day: get("day"), hours: get("hour") % 24, minutes: get("minute") };
	} catch {
		const shifted = new Date(date.getTime() + utcOffsetMinutes * 60000);
		return {
			year: shifted.getUTCFullYear(),
			month: shifted.getUTCMonth() + 1,
			day: shifted.getUTCDate(),
			hours: shifted.getUTCHours(),
			minutes: shifted.getUTCMinutes(),
		};
	}
}

function hhmm(hours: number, minutes: number): string {
	return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

/** Sunrise/sunset for the local calendar day, in local `HH:MM`; null when no crossing exists. */
function sunTimesForDay(now: Date, config: LiveDataConfig): { sunriseLocal: string | null; sunsetLocal: string | null } {
	const local = localParts(now, config.sun.timeZone, config.sun.utcOffsetMinutes);
	const dayStartMs = Date.UTC(local.year, local.month - 1, local.day) - config.sun.utcOffsetMinutes * 60000;
	const altitudeAt = (ms: number) => solarPosition(new Date(ms), config.sun.lat, config.sun.lon).elevation;
	let sunriseAt: number | null = null;
	let sunsetAt: number | null = null;
	let prevMs = dayStartMs;
	let prev = altitudeAt(prevMs);
	const stepMs = 2 * 60000;
	for (let offset = stepMs; offset <= 24 * 60 * 60000; offset += stepMs) {
		const ms = dayStartMs + offset;
		const current = altitudeAt(ms);
		const prevAbove = prev >= SUNRISE_ALTITUDE_DEG;
		const currentAbove = current >= SUNRISE_ALTITUDE_DEG;
		if (prevAbove !== currentAbove) {
			const span = current - prev;
			const frac = span === 0 ? 0 : (SUNRISE_ALTITUDE_DEG - prev) / span;
			const crossing = prevMs + (ms - prevMs) * Math.max(0, Math.min(1, frac));
			if (!prevAbove && currentAbove && sunriseAt === null) sunriseAt = crossing;
			else if (prevAbove && !currentAbove && sunsetAt === null) sunsetAt = crossing;
		}
		prevMs = ms;
		prev = current;
	}
	const format = (ms: number | null): string | null => {
		if (ms === null) return null;
		const p = localParts(new Date(ms), config.sun.timeZone, config.sun.utcOffsetMinutes);
		return hhmm(p.hours, p.minutes);
	};
	return { sunriseLocal: format(sunriseAt), sunsetLocal: format(sunsetAt) };
}

function weatherFromJson(raw: unknown): WeatherSample {
	const current = isRecord(raw) && isRecord(raw.current) ? raw.current : {};
	const isDay = current.is_day === 1 || current.is_day === true ? true : current.is_day === 0 || current.is_day === false ? false : null;
	return {
		observedAt: isoFrom(current.time),
		temperatureC: finiteNumber(current.temperature_2m),
		apparentC: finiteNumber(current.apparent_temperature),
		cloudPct: finiteNumber(current.cloud_cover),
		precipitationMm: finiteNumber(current.precipitation),
		rainMm: finiteNumber(current.rain),
		windMs: finiteNumber(current.wind_speed_10m),
		windGustMs: finiteNumber(current.wind_gusts_10m),
		windDirectionDeg: finiteNumber(current.wind_direction_10m),
		humidityPct: finiteNumber(current.relative_humidity_2m),
		visibilityM: finiteNumber(current.visibility),
		isDay,
		weatherCode: finiteNumber(current.weather_code),
	};
}

function seaFromJson(raw: unknown): SeaSample {
	const current = isRecord(raw) && isRecord(raw.current) ? raw.current : {};
	return {
		observedAt: isoFrom(current.time),
		waveHeightM: finiteNumber(current.wave_height),
		periodS: finiteNumber(current.wave_period),
		waveDirectionDeg: finiteNumber(current.wave_direction),
		swellHeightM: finiteNumber(current.swell_wave_height),
		seaSurfaceTemperatureC: finiteNumber(current.sea_surface_temperature),
	};
}

function unavailableWeather(): LiveWeather {
	return {
		state: "estimated",
		source: "open-meteo",
		fetchedAt: null,
		observedAt: null,
		temperatureC: null,
		apparentC: null,
		cloudPct: null,
		precipitationMm: null,
		rainMm: null,
		windMs: null,
		windGustMs: null,
		windDirectionDeg: null,
		humidityPct: null,
		visibilityM: null,
		isDay: null,
		weatherCode: null,
	};
}

function unavailableSea(): LiveSea {
	return {
		state: "estimated",
		source: "open-meteo",
		fetchedAt: null,
		observedAt: null,
		waveHeightM: null,
		periodS: null,
		waveDirectionDeg: null,
		swellHeightM: null,
		seaSurfaceTemperatureC: null,
	};
}

function weatherPayload(sample: WeatherSample, state: LiveState, fetchedAt: string | null): LiveWeather {
	return { ...sample, state, source: "open-meteo", fetchedAt };
}

function seaPayload(sample: SeaSample, state: LiveState, fetchedAt: string | null): LiveSea {
	return { ...sample, state, source: "open-meteo", fetchedAt };
}

function buildSun(now: Date, config: LiveDataConfig): LiveSun {
	const local = localParts(now, config.sun.timeZone, config.sun.utcOffsetMinutes);
	const position = solarPosition(now, config.sun.lat, config.sun.lon);
	const phase: LiveSun["phase"] = position.elevation >= 10 ? "day" : position.elevation >= -6 ? "twilight" : "night";
	const times = sunTimesForDay(now, config);
	const iso = now.toISOString();
	return {
		state: "live",
		source: "solar",
		fetchedAt: iso,
		evaluatedAt: iso,
		localTime: hhmm(local.hours, local.minutes),
		localDate: `${String(local.year).padStart(4, "0")}-${String(local.month).padStart(2, "0")}-${String(local.day).padStart(2, "0")}`,
		timeZone: config.sun.timeZone,
		utcOffsetMinutes: config.sun.utcOffsetMinutes,
		azimuthDeg: roundTo(position.azimuth, 1),
		elevationDeg: roundTo(position.elevation, 1),
		phase,
		sunriseLocal: times.sunriseLocal,
		sunsetLocal: times.sunsetLocal,
	};
}

function modelledCorridor(corridor: LiveDataConfig["corridors"][number], nowIso: string): LiveTrafficCorridor {
	const speed = corridor.modelSpeedKph;
	return {
		id: corridor.id,
		nameEn: corridor.nameEn,
		nameEs: corridor.nameEs,
		lat: corridor.point.lat,
		lon: corridor.point.lon,
		state: "estimated",
		fetchedAt: nowIso,
		currentSpeedKph: speed,
		freeFlowSpeedKph: speed,
		ratio: 1,
		confidence: null,
		roadClosure: false,
		worldPath: corridor.worldPath,
		matchRadiusM: corridor.matchRadiusM,
		densityFactor: 1,
		speedFactor: 1,
	};
}

function estimatedTraffic(config: LiveDataConfig, nowIso: string): LiveTraffic {
	return {
		state: "estimated",
		source: "model",
		fetchedAt: nowIso,
		attributionUrl: TRAFFIC_ATTRIBUTION_URL,
		corridors: config.corridors.map((corridor) => modelledCorridor(corridor, nowIso)),
		primaryId: config.primaryTrafficId,
	};
}

function findPoint(raw: unknown, corridor: LiveDataConfig["corridors"][number], index: number): Record<string, unknown> | null {
	if (!isRecord(raw) || !Array.isArray(raw.points)) return null;
	const atIndex = isRecord(raw.points[index]) ? raw.points[index] : null;
	if (atIndex) {
		const lat = finiteNumber(atIndex.lat);
		const lon = finiteNumber(atIndex.lon);
		if (lat !== null && lon !== null && Math.abs(lat - corridor.point.lat) <= 1e-4 && Math.abs(lon - corridor.point.lon) <= 1e-4) return atIndex;
	}
	for (const item of raw.points) {
		if (!isRecord(item)) continue;
		const lat = finiteNumber(item.lat);
		const lon = finiteNumber(item.lon);
		if (lat !== null && lon !== null && Math.abs(lat - corridor.point.lat) <= 1e-4 && Math.abs(lon - corridor.point.lon) <= 1e-4) return item;
	}
	return null;
}

function trafficFromResponse(raw: unknown, config: LiveDataConfig, nowIso: string): LiveTraffic | null {
	if (!isRecord(raw) || !Array.isArray(raw.points)) return null;
	const corridors = config.corridors.map((corridor, index) => {
		const point = findPoint(raw, corridor, index);
		if (!point) return modelledCorridor(corridor, nowIso);
		const rawState = typeof point.state === "string" ? point.state : "";
		if (rawState !== "live" && rawState !== "stale") return modelledCorridor(corridor, nowIso);
		const current = finiteNumber(point.currentSpeedKph);
		const freeFlow = finiteNumber(point.freeFlowSpeedKph);
		const confidence = finiteNumber(point.confidence);
		const roadClosure = typeof point.roadClosure === "boolean" ? point.roadClosure : null;
		const factors = trafficFactors(current, freeFlow, confidence, roadClosure === true);
		const state: LiveState = rawState;
		const fetchedAt = isoFrom(point.fetchedAt) ?? nowIso;
		const rawRatio = current !== null && freeFlow !== null && freeFlow > 0 ? current / freeFlow : null;
		return {
			id: corridor.id,
			nameEn: corridor.nameEn,
			nameEs: corridor.nameEs,
			lat: corridor.point.lat,
			lon: corridor.point.lon,
			state,
			fetchedAt,
			currentSpeedKph: current,
			freeFlowSpeedKph: freeFlow,
			ratio: rawRatio === null ? null : roundTo(rawRatio, 3),
			confidence,
			roadClosure,
			worldPath: corridor.worldPath,
			matchRadiusM: corridor.matchRadiusM,
			densityFactor: state === "live" ? factors.densityFactor : 1,
			speedFactor: state === "live" ? factors.speedFactor : 1,
		} satisfies LiveTrafficCorridor;
	});
	const primary = corridors.find((corridor) => corridor.id === config.primaryTrafficId) ?? corridors[0];
	const state: LiveState = primary?.state === "live" ? "live" : primary?.state === "stale" ? "stale" : "estimated";
	const usable = corridors.some((corridor) => corridor.state === "live" || corridor.state === "stale");
	if (!usable) return null;
	const fetchedTimes = corridors
		.filter((corridor) => corridor.state !== "estimated")
		.map((corridor) => corridor.fetchedAt)
		.filter((value): value is string => Boolean(value))
		.sort();
	return {
		state,
		source: "tomtom",
		fetchedAt: fetchedTimes.length ? fetchedTimes[fetchedTimes.length - 1] ?? null : nowIso,
		attributionUrl: TRAFFIC_ATTRIBUTION_URL,
		corridors,
		primaryId: config.primaryTrafficId,
	};
}

function trafficAsStale(snapshot: LiveTraffic): LiveTraffic {
	return {
		...snapshot,
		state: "stale",
		corridors: snapshot.corridors.map((corridor) =>
			corridor.state === "live" ? { ...corridor, state: "stale", densityFactor: 1, speedFactor: 1 } : { ...corridor },
		),
	};
}

function creditsForYear(year: number): LiveCredits {
	return {
		openMeteoUrl: OPEN_METEO_URL,
		tomtomUrl: TRAFFIC_ATTRIBUTION_URL,
		year,
	};
}

async function runtimeEnv(): Promise<IntegrationEnv | null> {
	try {
		const mod = (await import(/* @vite-ignore */ "cloudflare:workers")) as { env?: IntegrationEnv };
		return mod?.env ?? null;
	} catch {
		return null;
	}
}

export interface LiveDataService {
	getLiveData(now?: Date): Promise<AtlasLiveData>;
}

export function createLiveDataService(deps: LiveDataDeps = {}): LiveDataService {
	const config = deps.config ?? defaultConfig;
	const fetchImpl = deps.fetch ?? globalThis.fetch;
	const readNow = deps.now ?? (() => new Date());

	let weatherCache: CacheEntry<WeatherSample> | null = null;
	let seaCache: CacheEntry<SeaSample> | null = null;
	let weatherInflight: Promise<void> | null = null;
	let seaInflight: Promise<void> | null = null;

	let trafficCache: CacheEntry<LiveTraffic> | null = null;
	let trafficInflight: Promise<void> | null = null;

	async function fetchJson(url: string): Promise<unknown> {
		if (typeof fetchImpl !== "function") throw new Error("fetch unavailable");
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), config.cache.fetchTimeoutMs);
		try {
			const response = await fetchImpl(url, {
				headers: { accept: "application/json" },
				signal: controller.signal,
			});
			if (!response.ok) throw new Error("upstream request failed");
			return await response.json();
		} finally {
			clearTimeout(timer);
		}
	}

	async function refreshWeather(nowMs: number): Promise<void> {
		const url = new URL(FORECAST_URL);
		url.searchParams.set("latitude", String(config.weather.point.lat));
		url.searchParams.set("longitude", String(config.weather.point.lon));
		url.searchParams.set("current", config.weather.fields.join(","));
		url.searchParams.set("wind_speed_unit", "ms");
		url.searchParams.set("timezone", "UTC");
		try {
			const sample = weatherFromJson(await fetchJson(url.toString()));
			const fetchedAt = new Date(nowMs).toISOString();
			weatherCache = { value: sample, fetchedAt, fetchedMs: nowMs, expiresAt: nowMs + config.cache.weatherTtlMs };
		} catch {
			// Keep the previous cache; stale is served below, or empty unknown values if none.
		}
	}

	async function loadWeather(nowMs: number): Promise<LiveWeather> {
		if (weatherCache && weatherCache.expiresAt > nowMs) {
			return weatherPayload(weatherCache.value, "live", weatherCache.fetchedAt);
		}
		if (!weatherInflight) weatherInflight = refreshWeather(nowMs).finally(() => { weatherInflight = null; });
		await weatherInflight;
		if (weatherCache && weatherCache.expiresAt > nowMs) {
			return weatherPayload(weatherCache.value, "live", weatherCache.fetchedAt);
		}
		if (weatherCache) return weatherPayload(weatherCache.value, "stale", weatherCache.fetchedAt);
		return unavailableWeather();
	}

	async function refreshSea(nowMs: number): Promise<void> {
		const url = new URL(MARINE_URL);
		url.searchParams.set("latitude", String(config.sea.point.lat));
		url.searchParams.set("longitude", String(config.sea.point.lon));
		url.searchParams.set("current", config.sea.fields.join(","));
		url.searchParams.set("timezone", "UTC");
		try {
			const sample = seaFromJson(await fetchJson(url.toString()));
			const fetchedAt = new Date(nowMs).toISOString();
			seaCache = { value: sample, fetchedAt, fetchedMs: nowMs, expiresAt: nowMs + config.cache.seaTtlMs };
		} catch {
			// Keep the previous cache; stale is served below, or empty unknown values if none.
		}
	}

	async function loadSea(nowMs: number): Promise<LiveSea> {
		if (seaCache && seaCache.expiresAt > nowMs) {
			return seaPayload(seaCache.value, "live", seaCache.fetchedAt);
		}
		if (!seaInflight) seaInflight = refreshSea(nowMs).finally(() => { seaInflight = null; });
		await seaInflight;
		if (seaCache && seaCache.expiresAt > nowMs) {
			return seaPayload(seaCache.value, "live", seaCache.fetchedAt);
		}
		if (seaCache) return seaPayload(seaCache.value, "stale", seaCache.fetchedAt);
		return unavailableSea();
	}

	async function resolveEnv(): Promise<IntegrationEnv | null> {
		if (deps.env !== undefined) return deps.env;
		return await runtimeEnv();
	}

	async function refreshTraffic(nowMs: number): Promise<void> {
		const nowIso = new Date(nowMs).toISOString();
		const env = await resolveEnv();
		const binding = env?.INTEGRATIONS;
		if (!binding || typeof binding.trafficFlow !== "function") {
			// No platform binding (previews/local): the modelled estimate is the reading.
			trafficCache = { value: estimatedTraffic(config, nowIso), fetchedAt: nowIso, fetchedMs: nowMs, expiresAt: nowMs + config.cache.trafficTtlMs };
			return;
		}
		try {
			const points = config.corridors.map((corridor) => ({ lat: corridor.point.lat, lon: corridor.point.lon }));
			const raw = await binding.trafficFlow({ points });
			const parsed = trafficFromResponse(raw, config, nowIso);
			if (parsed) {
				trafficCache = { value: parsed, fetchedAt: parsed.fetchedAt ?? nowIso, fetchedMs: nowMs, expiresAt: nowMs + config.cache.trafficTtlMs };
				return;
			}
			// Response carried no usable reading: keep last live/stale reading when there is one.
			if (trafficCache && trafficCache.value.source === "tomtom") {
				const stale = trafficAsStale(trafficCache.value);
				trafficCache = { value: stale, fetchedAt: stale.fetchedAt ?? nowIso, fetchedMs: nowMs, expiresAt: nowMs + config.cache.trafficTtlMs };
			} else {
				trafficCache = { value: estimatedTraffic(config, nowIso), fetchedAt: nowIso, fetchedMs: nowMs, expiresAt: nowMs + config.cache.trafficTtlMs };
			}
		} catch {
			if (trafficCache && trafficCache.value.source === "tomtom") {
				const stale = trafficAsStale(trafficCache.value);
				trafficCache = { value: stale, fetchedAt: stale.fetchedAt ?? nowIso, fetchedMs: nowMs, expiresAt: nowMs + config.cache.trafficTtlMs };
			} else {
				trafficCache = { value: estimatedTraffic(config, nowIso), fetchedAt: nowIso, fetchedMs: nowMs, expiresAt: nowMs + config.cache.trafficTtlMs };
			}
		}
	}

	async function loadTraffic(nowMs: number): Promise<LiveTraffic> {
		if (trafficCache && trafficCache.expiresAt > nowMs) return trafficCache.value;
		if (!trafficInflight) trafficInflight = refreshTraffic(nowMs).finally(() => { trafficInflight = null; });
		await trafficInflight;
		return trafficCache?.value ?? estimatedTraffic(config, new Date(nowMs).toISOString());
	}

	async function getLiveData(explicitNow?: Date): Promise<AtlasLiveData> {
		const now = explicitNow ?? readNow();
		const nowMs = now.getTime();
		const [weather, sea, traffic] = await Promise.all([loadWeather(nowMs), loadSea(nowMs), loadTraffic(nowMs)]);
		return {
			schema: SCHEMA,
			generatedAt: now.toISOString(),
			place: config.place,
			weather,
			sea,
			sun: buildSun(now, config),
			traffic,
			credits: creditsForYear(now.getUTCFullYear()),
		};
	}

	return { getLiveData };
}

let singleton: LiveDataService | null = null;

export async function getAtlasLiveData(now = new Date()): Promise<AtlasLiveData> {
	if (!singleton) singleton = createLiveDataService();
	return await singleton.getLiveData(now);
}
