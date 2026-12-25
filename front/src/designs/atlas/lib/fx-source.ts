/**
 * FX rates from the app-wide `fx-rates` Worker through the `FX` service binding.
 *
 * Server-only: pages read the snapshot through the bundle in `data.ts`; nothing in this module
 * is bundled into a browser fetch. The binding serves the Worker's `/latest` JSON at
 * `https://fx-rates/latest` (USD base, `rates`, and the Worker's own rate date in
 * `source_updated`, falling back to `last_updated`). The payload is mapped onto the existing
 * `Fx` snapshot shape and stays subject to the same 48-hour freshness rule, measured from the
 * Worker's rate date rather than the publication timestamp.
 *
 * Fallback order (implemented with `data.ts`):
 *   1. the `FX` binding snapshot;
 *   2. the published `datasets` `fx` row while it still carries the transition data;
 *   3. no snapshot, which the UI renders as "No current exchange rate".
 *
 * Successful responses are cached per edge isolate for one hour (`FX_CACHE_TTL_MS`). A missing
 * binding, a failed call or an unusable payload yields `null` without caching, so the caller's
 * fallback applies and the next request may retry. No upstream error or binding detail reaches
 * the page payload.
 */
import { fxOf, text, type Dataset, type Fx } from "./model.ts";

export const FX_RATES_URL = "https://fx-rates/latest";
export const FX_CACHE_TTL_MS = 60 * 60 * 1000;
export const FX_DATASET_SLUG = "fx";
export const FX_DATASET_TITLE = "Exchange rates";

export interface FxFetcher {
	fetch(input: string, init?: RequestInit): Promise<Response>;
}

export interface FxEnv {
	FX?: FxFetcher;
}

export interface FxSourceDeps {
	/** Explicit environment for tests/local runs; `undefined` reads the worker binding. */
	env?: FxEnv | null;
	now?: () => number;
	ttlMs?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function timestamp(value: unknown): number | null {
	if (typeof value !== "string" || !value.trim()) return null;
	const parsed = Date.parse(value.trim());
	return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Map the Worker's `/latest` response onto the existing `Fx` snapshot type. The rate date is
 * the Worker's own `source_updated` (the upstream rate timestamp), falling back to its
 * `last_updated` publication timestamp. `fxOf` applies the shared 48-hour freshness rule, so a
 * snapshot older than 48 h is returned as a dated stale snapshot and never as a conversion.
 */
export function parseFxRateSnapshot(raw: unknown, now = Date.now()): Fx | null {
	if (!isRecord(raw)) return null;
	const ratesRaw = raw.rates;
	if (!isRecord(ratesRaw)) return null;
	const rates: Record<string, number> = {};
	for (const [code, value] of Object.entries(ratesRaw)) {
		if (typeof value === "number" && Number.isFinite(value) && value > 0) rates[code.toUpperCase()] = value;
	}
	if (!Object.keys(rates).length) return null;
	const rateMs = timestamp(raw.source_updated) ?? timestamp(raw.last_updated);
	if (rateMs === null) return null;
	const asOf = new Date(rateMs).toISOString();
	const base = (text(raw.base_code) ?? "USD").toUpperCase();
	const source = text(raw.source) ?? "fx-rates";
	const dataset: Dataset = {
		slug: FX_DATASET_SLUG,
		title: FX_DATASET_TITLE,
		asOf,
		data: { base, rates, as_of: asOf, source },
	};
	// `fxOf` applies the shared 48-hour freshness rule against the Worker's rate date, so an
	// older snapshot stays a dated stale snapshot and never drives a conversion.
	return fxOf(dataset, now);
}

/** The bundle-compatible dataset row carrying a parsed Worker snapshot. */
export function datasetFromFx(fx: Fx): Dataset {
	return {
		slug: FX_DATASET_SLUG,
		title: FX_DATASET_TITLE,
		asOf: fx.asOf,
		data: {
			base: fx.base,
			rates: fx.rates,
			as_of: fx.asOf,
			source: fx.source,
			series: fx.series,
			change: fx.change,
		},
	};
}

const FX_ENV_OVERRIDE = Symbol.for("weareheadless:fx-env");

async function runtimeEnv(): Promise<FxEnv | null> {
	const globals = globalThis as Record<symbol, unknown>;
	if (Object.prototype.hasOwnProperty.call(globals, FX_ENV_OVERRIDE)) return (globals[FX_ENV_OVERRIDE] as FxEnv | null) ?? null;
	try {
		// Same server-only pattern as live-data.ts: `@vite-ignore` keeps the Workers builtin out of
		// the client/preview graph; in Node previews the import rejects and is caught below.
		const mod = (await import(/* @vite-ignore */ "cloudflare:workers")) as { env?: FxEnv };
		return mod?.env ?? null;
	} catch {
		return null;
	}
}

export interface FxSource {
	load(): Promise<Dataset | null>;
}

export function createFxSource(deps: FxSourceDeps = {}): FxSource {
	const readNow = deps.now ?? (() => Date.now());
	const ttlMs = deps.ttlMs ?? FX_CACHE_TTL_MS;
	let cached: { dataset: Dataset; expiresAt: number } | null = null;
	let inflight: Promise<Dataset | null> | null = null;

	async function resolveEnv(): Promise<FxEnv | null> {
		if (deps.env !== undefined) return deps.env;
		return await runtimeEnv();
	}

	async function fetchDataset(nowMs: number): Promise<Dataset | null> {
		const env = await resolveEnv();
		const binding = env?.FX;
		if (!binding || typeof binding.fetch !== "function") return null;
		try {
			const response = await binding.fetch(FX_RATES_URL);
			if (!response || typeof response !== "object") return null;
			if (response.ok === false) return null;
			if (typeof response.status === "number" && response.status >= 400) return null;
			const raw = await response.json();
			const snapshot = parseFxRateSnapshot(raw, nowMs);
			if (!snapshot) return null;
			const dataset = datasetFromFx(snapshot);
			cached = { dataset, expiresAt: nowMs + ttlMs };
			return dataset;
		} catch {
			return null;
		}
	}

	async function load(): Promise<Dataset | null> {
		const nowMs = readNow();
		if (cached && cached.expiresAt > nowMs) return cached.dataset;
		if (!inflight) inflight = fetchDataset(nowMs).finally(() => { inflight = null; });
		return await inflight;
	}

	return { load };
}

let singleton: FxSource | null = null;

/** Server-side FX snapshot for the bundle; null leaves the published fallback in charge. */
export async function loadFxDataset(): Promise<Dataset | null> {
	if (!singleton) singleton = createFxSource();
	return await singleton.load();
}

/** Clears the in-isolate cache (tests and local proofs). */
export function resetFxSourceCache(): void {
	singleton = null;
}
