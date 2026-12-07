/**
 * Reads for the Atlas design: content contract v2, once per request, with the locale
 * fallback the engine defines for a single entry applied to whole lists.
 *
 * A bilingual site publishes a translation per row. A list read in `es` only answers rows
 * that have one, so the design reads both locales and prefers the page's own where it
 * exists — the same "es falls back to en" rule, applied to a list. Facts are never
 * translated: the Spanish row carries the same price, coordinates and dates.
 */
import { entries, entry } from "emdash/content-v2";
import type { Locale } from "./model";
import {
	normalizeListing,
	normalizePlace,
	normalizeSignal,
	text,
	type Dataset,
	type Listing,
	type Place,
	type Signal,
} from "./model";

export type Bundle = {
	locale: Locale;
	listings: Listing[];
	places: Place[];
	signals: Signal[];
	datasets: Map<string, Dataset>;
	/** The number of listings that have a translation in the requested locale. */
	translatedListings: number;
	readAt: number;
};

type Row = { id: string; data: Record<string, unknown> };

const ENGINE = Symbol.for("weareheadless:engine");
const MAX_PAGES = 8;
const TTL_MS = 20_000;

let cached: { handle: unknown; locale: Locale; at: number; promise: Promise<Bundle> } | null = null;

/** Every page of a collection in one locale (the contract's pages are 100 rows at most). */
async function all(collection: string, locale: Locale): Promise<Row[]> {
	const rows: Row[] = [];
	let cursor: string | null = null;
	for (let page = 0; page < MAX_PAGES; page += 1) {
		const answer = await entries<Record<string, unknown>>(collection, {
			locale,
			limit: 100,
			...(cursor ? { cursor } : {}),
		});
		rows.push(...(answer.entries as Row[]));
		cursor = answer.nextCursor;
		if (!cursor) break;
	}
	return rows;
}

function slugOf(row: Row): string {
	return text(row.data.slug) ?? row.id;
}

/**
 * Merge the English rows with the requested locale's: the translation wins where it exists,
 * the English row otherwise. A row only in the requested locale is kept too.
 */
function merge<T>(english: Row[], localized: Row[], keyOf: (row: Row) => string, build: (row: Row, translated: boolean) => T): { items: T[]; translated: number } {
	const byKey = new Map<string, Row>();
	for (const row of english) byKey.set(keyOf(row), row);
	const localizedByKey = new Map<string, Row>();
	for (const row of localized) localizedByKey.set(keyOf(row), row);
	const keys = new Set([...byKey.keys(), ...localizedByKey.keys()]);
	let translated = 0;
	const items: T[] = [];
	for (const key of keys) {
		const own = localizedByKey.get(key);
		const source = byKey.get(key) ?? own!;
		if (own) translated += 1;
		items.push(build(own ?? source, Boolean(own)));
	}
	return { items, translated };
}

async function read(locale: Locale): Promise<Bundle> {
	const [enListings, esListings, enPlaces, esPlaces, enSignals, esSignals, datasets] = await Promise.all([
		all("listings", "en"),
		locale === "es" ? all("listings", "es") : Promise.resolve([] as Row[]),
		all("places", "en"),
		locale === "es" ? all("places", "es") : Promise.resolve([] as Row[]),
		all("signals", "en"),
		locale === "es" ? all("signals", "es") : Promise.resolve([] as Row[]),
		// Datasets are facts (an FX rate, a POI layer): they are read in the canonical
		// locale, never from a translation that could carry its own stale copy.
		all("datasets", "en"),
	]);

	const listings = merge(enListings, esListings, (row) => text(row.data.source_id) ?? slugOf(row), (row, translated) =>
		normalizeListing(row.data, slugOf(row), translated),
	);
	const places = merge(enPlaces, esPlaces, (row) => text(row.data.town_slug) ?? slugOf(row), (row, translated) =>
		normalizePlace(row.data, slugOf(row), translated),
	);
	const signals = merge(enSignals, esSignals, (row) => text(row.data.source_id) ?? slugOf(row), (row, translated) =>
		normalizeSignal(row.data, slugOf(row), translated),
	);
	signals.items.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));

	const datasetMap = new Map<string, Dataset>();
	for (const row of datasets) {
		const data = (row.data.data as Record<string, unknown> | undefined) ?? {};
		datasetMap.set(slugOf(row), {
			slug: slugOf(row),
			title: text(row.data.title) ?? slugOf(row),
			asOf: text(row.data.as_of),
			data,
		});
	}

	return {
		locale,
		listings: listings.items,
		places: places.items,
		signals: signals.items,
		datasets: datasetMap,
		translatedListings: listings.translated,
		readAt: Date.now(),
	};
}

/** One bundle per request, reused for a few seconds by the isolate. */
export function bundle(locale: Locale): Promise<Bundle> {
	const handle = (globalThis as Record<symbol, unknown>)[ENGINE] ?? "static";
	const now = Date.now();
	if (cached && cached.handle === handle && cached.locale === locale && now - cached.at < TTL_MS) return cached.promise;
	const promise = read(locale);
	cached = { handle, locale, at: now, promise };
	return promise;
}

/** One listing, with the engine's own locale fallback (and its notice). */
export async function listing(slug: string, locale: Locale) {
	const answer = await entry<Record<string, unknown>>("listings", slug, locale);
	if (!answer.entry) return null;
	return {
		listing: normalizeListing(answer.entry.data, slug, answer.fallbackLocale === null),
		fallbackLocale: answer.fallbackLocale,
		translations: answer.translations,
	};
}

export function placeOf(bundle: Bundle, townSlug: string): Place | null {
	return bundle.places.find((place) => place.townSlug === townSlug) ?? null;
}

export function townsWithListings(bundle: Bundle): { slug: string; name: string; place: Place | null; listings: Listing[] }[] {
	const groups = new Map<string, Listing[]>();
	for (const listing of bundle.listings) {
		if (!listing.townSlug) continue;
		const group = groups.get(listing.townSlug) ?? [];
		group.push(listing);
		groups.set(listing.townSlug, group);
	}
	return [...groups.entries()]
		.map(([slug, listings]) => {
			const place = placeOf(bundle, slug);
			return { slug, name: place?.title ?? listings[0]?.town ?? slug, place, listings };
		})
		.sort((a, b) => b.listings.length - a.listings.length);
}

export function poiOf(bundle: Bundle, townSlug: string) {
	const dataset = bundle.datasets.get(`poi-${townSlug}`);
	if (!dataset) return null;
	const layer = dataset.data as Record<string, unknown>;
	if (!Array.isArray(layer.points) || !Array.isArray(layer.categories)) return null;
	return layer as unknown as import("./model").PoiLayer;
}
