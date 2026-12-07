/**
 * The sea the map draws, from the pipeline's `datasets/marine` row.
 *
 * The row is one per site: `{version, as_of, stale, stale_after_hours, step_hours,
 * horizon_hours, units, source, attribution, licence, towns: {slug: {point, cells, now,
 * next}}}`. `now` carries the wave height, peak period, direction (from), wind and sea
 * temperature. A row the pipeline marks stale, or one older than six hours, is not a live
 * observation: the page says so and falls back to a calm default.
 *
 * A town whose point note says it is a lagoon (Bacalar) is not modelled: the map keeps the
 * lagoon calm, the wave line is omitted, and the offshore sea temperature is only shown when
 * it is labelled as the Caribbean.
 *
 * `?sea=rough` is a debug state for the acceptance run: it uses a rough profile regardless of
 * the dataset, so the calm and rough crops are comparable.
 */
import { copy as copyFor } from "./copy";
import { formatNumber, type Locale } from "./model";

export type MarineNow = {
	at?: string;
	wave_height_m?: number;
	/** The pipeline's field; `period_s` is accepted as an older spelling. */
	wave_period_peak_s?: number;
	period_s?: number;
	wave_direction_deg?: number;
	direction_deg?: number;
	sst_c?: number;
	sst_at?: string;
	wind_speed_ms?: number;
	wind_ms?: number;
	wind_direction_deg?: number;
	wind_dir_deg?: number;
};

export type MarinePoint = { lat?: number; lng?: number; note?: string };

export type MarineTown = {
	point?: MarinePoint | null;
	cells?: Record<string, { lat?: number; lng?: number }>;
	now?: MarineNow | null;
	next?: MarineNow[];
};

export type Marine = {
	version?: string;
	as_of?: string;
	stale?: boolean;
	stale_after_hours?: number;
	step_hours?: number;
	horizon_hours?: number;
	units?: Record<string, string>;
	source?: string;
	attribution?: string;
	licence?: string;
	towns?: Record<string, MarineTown>;
};

export type SeaState = {
	waveHeight: number;
	period: number;
	direction: number;
	/** Null when the row has no sea temperature (for example the Bacalar lagoon). */
	sst: number | null;
	wind: number;
	windDirection: number;
	/** The observation time and the sea-temperature time, for the hover. */
	at: string | null;
	sstAt: string | null;
	/** The town point's note, e.g. that Bacalar's point is the open sea 40 km east. */
	note: string | null;
	licence: string | null;
	sourceKind: "data" | "calm" | "debug" | "lagoon";
	source: string | null;
	attribution: string | null;
	stale: boolean;
	/** The town is a lagoon: the sea is calm and the wave line is not drawn. */
	lagoon: boolean;
};

export const SEA_MAX_AGE_HOURS = 6;

const CALM: Required<Omit<MarineNow, "at" | "sst_at">> = { wave_height_m: 0.3, wave_period_peak_s: 6, wave_direction_deg: 90, sst_c: 28, wind_speed_ms: 3, wind_direction_deg: 90 };
const ROUGH: Required<Omit<MarineNow, "at" | "sst_at">> = { wave_height_m: 2.6, wave_period_peak_s: 11, wave_direction_deg: 45, sst_c: 28, wind_speed_ms: 14, wind_direction_deg: 45 };

const number = (value: unknown, fallback: number): number => (typeof value === "number" && Number.isFinite(value) ? value : fallback);
const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

function state(row: MarineNow, sourceKind: SeaState["sourceKind"], marine: Marine | null, stale: boolean, lagoon = false): SeaState {
	const sst = typeof row.sst_c === "number" && Number.isFinite(row.sst_c) ? clamp(row.sst_c, -2, 40) : lagoon ? null : clamp(number(row.sst_c, CALM.sst_c), -2, 40);
	return {
		waveHeight: lagoon ? 0.1 : clamp(number(row.wave_height_m, CALM.wave_height_m), 0, 12),
		period: lagoon ? 0 : clamp(number(row.wave_period_peak_s ?? row.period_s, CALM.wave_period_peak_s), 1, 30),
		direction: ((number(row.wave_direction_deg ?? row.direction_deg, CALM.wave_direction_deg) % 360) + 360) % 360,
		sst,
		wind: clamp(number(row.wind_speed_ms ?? row.wind_ms, CALM.wind_speed_ms), 0, 60),
		windDirection: ((number(row.wind_direction_deg ?? row.wind_dir_deg, CALM.wind_direction_deg) % 360) + 360) % 360,
		at: row.at ?? null,
		sstAt: row.sst_at ?? null,
		note: null,
		licence: marine?.licence ?? null,
		sourceKind,
		source: marine?.source ?? null,
		attribution: marine?.attribution ?? null,
		stale,
		lagoon,
	};
}

export function seaFor(marine: Marine | null | undefined, town: string | null | undefined, now: Date, debug: string | null | undefined): SeaState {
	if (debug === "rough") return state(ROUGH, "debug", null, false);
	const row = marine && town ? marine.towns?.[town] : null;
	const note = row?.point?.note ?? null;
	const lagoon = Boolean(note && /lagoon|laguna/i.test(note));
	const asOf = marine?.as_of ? Date.parse(marine.as_of) : NaN;
	const maxAge = (marine?.stale_after_hours ?? SEA_MAX_AGE_HOURS) * 60 * 60 * 1000;
	const fresh = Number.isFinite(asOf) && now.getTime() - asOf <= maxAge;
	const stale = marine?.stale === true || !fresh;

	if (lagoon) {
		// The lagoon has no wave model; keep it calm. Its temperature, if the row has one, is
		// the offshore Caribbean cell, so the line labels it as such.
		const result = state(row?.now ?? CALM, "lagoon", marine ?? null, stale, true);
		return { ...result, note, sstAt: row?.now?.sst_at ?? null };
	}
	if (row?.now && !stale) return { ...state(row.now, "data", marine ?? null, false), note };
	return { ...state(CALM, "calm", null, true), note };
}

const EN_POINTS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
const ES_POINTS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSO", "SO", "OSO", "O", "ONO", "NO", "NNO"];

/** The direction the waves come from, as a compass point. */
export function compass(degrees: number, locale: Locale): string {
	const index = Math.round((((degrees % 360) + 360) % 360) / 22.5) % 16;
	return (locale === "es" ? ES_POINTS : EN_POINTS)[index]!;
}

export function seaText(sea: SeaState, locale: Locale): string {
	const t = copyFor(locale);
	const height = formatNumber(sea.waveHeight, locale, 2);
	const period = formatNumber(sea.period, locale, 1);
	const sst = sea.sst === null ? null : formatNumber(sea.sst, locale, 1);
	if (sea.lagoon) {
		const base = `${t.sea.lagoon} · ${t.sea.calm}`;
		return sst === null ? base : `${base} · ${t.sea.caribbean} ${sst} °C`;
	}
	const direction = `${compass(sea.direction, locale)} (${Math.round(sea.direction)}°)`;
	const temperature = sst === null ? "" : ` · ${t.sea.sea} ${sst} °C`;
	return `${t.sea.waves} ${height} m · ${period} s · ${t.sea.from} ${direction}${temperature}`;
}
