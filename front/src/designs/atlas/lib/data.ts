/**
 * Reads for the Atlas design over the published content-v2 contract through the released
 * platform front kit (`front/src/kit/emdash.ts`). Nothing here speaks the old draft v2 shape:
 *  - list rows come from the published envelope (`id` = row ULID, `slug` = locale slug,
 *    `locale`, `translationGroup`, custom `data`) normalised by the kit; links and keys use the
 *    envelope slug, never the ULID;
 *  - pagination walks `nextCursor` while `hasMore` is true, with explicit failure on a broken
 *    page rather than silent truncation;
 *  - locale variants are paired by `translationGroup` (locale identity), the requested locale wins,
 *    and the English row is the fallback; prose from a fallback row is marked untranslated;
 *  - a single listing reads `entry` in the resolved locale only, then uses `translations` to find
 *    the published fallback variant (there is no implicit entry fallback in the engine);
 *  - datasets are keyed by their envelope slug (`fx`, `poi-*`). The local projection's separate
 *    upstream `fx` collection is isolated in the dev-only reader, which publishes it as a
 *    `datasets` row; the design reads only `datasets`.
 */
import { getEmDashCollection, getEmDashEntry, getSite, getTranslations } from "../../../kit/emdash.ts";
import { loadFxDataset } from "./fx-source.ts";
import { LISTING_LIST_FIELDS } from "./listing-fields.ts";
import type { Locale } from "./model.ts";
import {
	isWithdrawnRow,
	normalizeListing,
	normalizePlace,
	normalizeSignal,
	text,
	type Dataset,
	type Listing,
	type Place,
	type Signal,
} from "./model.ts";

export type Bundle = {
	locale: Locale;
	listings: Listing[];
	places: Place[];
	signals: Signal[];
	datasets: Map<string, Dataset>;
	/** The number of listings whose requested-locale row exists (paired by translationGroup). */
	translatedListings: number;
	readAt: number;
};

type Row = {
	id: string;
	slug?: string;
	rowId?: string;
	locale?: string;
	translationGroup?: string;
	data: Record<string, unknown>;
};

type PublishedTranslation = { id: string; locale: string; slug: string | null };

const TTL_MS = 20_000;

let cached: { handle: unknown; locale: Locale; at: number; promise: Promise<Bundle> } | null = null;

/** Published envelope slug; never the row ULID. The kit puts the slug in `row.slug`. */
function slugOf(row: Row, collection: string): string {
	const slug = typeof row.slug === "string" ? row.slug.trim() : "";
	if (!slug) throw new Error(`content-v2 ${collection} row is missing its envelope slug (row id ${row.id || "?"})`);
	return slug;
}

/** Published translation identity. The kit places the row ULID in `row.rowId`. */
function groupOf(row: Row, collection: string): string {
	if (typeof row.translationGroup === "string" && row.translationGroup) return row.translationGroup;
	if (typeof row.rowId === "string" && row.rowId) return row.rowId;
	throw new Error(`content-v2 ${collection} row is missing translationGroup/rowId`);
}

type PendingKitFields = { fields: string[] };

/**
 * Pending kit sync: the platform branch `feat/content-v2-fields` (commit edc5ef78 at read
 * time) adds `fields?: string[]` to CollectionOptions and forwards it in getEmDashCollection.
 * The checked-in kit drops `fields` until front/src/kit is synced from that platform commit;
 * the cast and this comment go away with the sync. Today's engine ignores `fields`; the new
 * engine validates it and returns 400 for an invalid list, which surfaces as an error here
 * (no retry and no unprojected fallback).
 */
export function listingListPageOptions(locale: Locale, cursor?: string): Parameters<typeof getEmDashCollection>[1] & PendingKitFields {
	const options = {
		locale,
		limit: 100,
		...(cursor !== undefined ? { cursor } : {}),
		fields: [...LISTING_LIST_FIELDS],
	};
	return options as Parameters<typeof getEmDashCollection>[1] & PendingKitFields;
}

/** Every page of a collection in one locale, walking the published opaque cursor. */
async function all(collection: string, locale: Locale, options?: { listingList?: boolean }): Promise<Row[]> {
	const rows: Row[] = [];
	const seenCursors = new Set<string>();
	let cursor: string | undefined;
	for (let page = 0; ; page += 1) {
		const answer = options?.listingList
			? await getEmDashCollection<Record<string, unknown>>(collection, listingListPageOptions(locale, cursor))
			: await getEmDashCollection<Record<string, unknown>>(collection, {
					locale,
					limit: 100,
					...(cursor !== undefined ? { cursor } : {}),
				});
		if (answer.error) throw new Error(`content-v2 ${collection} (${locale}): ${String(answer.error)}`);
		rows.push(...((answer.entries ?? []) as unknown as Row[]));
		const hasMore = answer.hasMore === true;
		const next = answer.nextCursor ?? null;
		if (!hasMore) {
			if (next) throw new Error(`content-v2 ${collection} (${locale}) has nextCursor without hasMore`);
			break;
		}
		if (!next) throw new Error(`content-v2 ${collection} (${locale}) hasMore=true without nextCursor`);
		if (seenCursors.has(next)) throw new Error(`content-v2 ${collection} (${locale}) repeated nextCursor`);
		seenCursors.add(next);
		cursor = next;
		if (page > 10_000) throw new Error(`content-v2 ${collection} (${locale}) exceeded page guard`);
	}
	return rows;
}

/**
 * Merge the fallback-locale rows with the requested locale's by translationGroup: the
 * translation wins where it exists, the fallback row otherwise. Rows only in the requested
 * locale are kept too. Facts are never translated: the fallback row carries the same facts.
 */
function merge<T>(
	fallbackRows: Row[],
	localizedRows: Row[],
	collection: string,
	build: (row: Row, translated: boolean) => T,
): { items: T[]; translated: number } {
	const fallbackByGroup = new Map<string, Row>();
	for (const row of fallbackRows) fallbackByGroup.set(groupOf(row, collection), row);
	const localizedByGroup = new Map<string, Row>();
	for (const row of localizedRows) localizedByGroup.set(groupOf(row, collection), row);
	const groups = new Set([...fallbackByGroup.keys(), ...localizedByGroup.keys()]);
	let translated = 0;
	const items: T[] = [];
	for (const group of groups) {
		const own = localizedByGroup.get(group);
		const source = fallbackByGroup.get(group) ?? own!;
		if (own) translated += 1;
		items.push(build(own ?? source, Boolean(own)));
	}
	return { items, translated };
}

async function translationsOf(collection: string, id: string): Promise<{ translationGroup: string | null; translations: PublishedTranslation[] }> {
	const result = await getTranslations(collection, id);
	return { translationGroup: result.translationGroup ?? null, translations: (result.translations ?? []) as PublishedTranslation[] };
}

async function read(locale: Locale): Promise<Bundle> {
	const site = await getSite();
	const fallbackLocale = (site.defaultLocale || "en") as Locale;
	const localizedOrEmpty = (collection: string, listingList = false) =>
		locale === fallbackLocale ? Promise.resolve([] as Row[]) : all(collection, locale, listingList ? { listingList: true } : undefined);
	const [fallbackListings, requestedListings, fallbackPlaces, requestedPlaces, fallbackSignals, requestedSignals, datasets, fxDataset] = await Promise.all([
		all("listings", fallbackLocale, { listingList: true }),
		localizedOrEmpty("listings", true),
		all("places", fallbackLocale),
		localizedOrEmpty("places"),
		all("signals", fallbackLocale),
		localizedOrEmpty("signals"),
		// Datasets are facts (an FX rate, a POI layer): read in the canonical fact locale.
		all("datasets", fallbackLocale),
		// FX comes from the app-wide fx-rates Worker through the FX service binding, server-side.
		loadFxDataset(),
	]);

	const mergedListings = merge(fallbackListings, locale === fallbackLocale ? fallbackListings : requestedListings, "listings", (row, translated) =>
		normalizeListing(row.data, slugOf(row, "listings"), translated, locale),
	);
	// Withdrawn tombstones never enter a public bundle; step-11 rows without an eligible marketing
	// cover are held from every public list. Legacy projection rows (no contract markers) keep
	// their established behaviour.
	const listings = {
		items: mergedListings.items.filter((listing) => !listing.withdrawn && !listing.held),
		translated: mergedListings.items.filter((listing) => !listing.withdrawn && !listing.held && listing.translated).length,
	};
	const places = merge(fallbackPlaces, locale === fallbackLocale ? fallbackPlaces : requestedPlaces, "places", (row, translated) =>
		normalizePlace(row.data, slugOf(row, "places"), translated),
	);
	const signals = merge(fallbackSignals, locale === fallbackLocale ? fallbackSignals : requestedSignals, "signals", (row, translated) =>
		normalizeSignal(row.data, slugOf(row, "signals"), translated),
	);
	signals.items.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));

	const datasetMap = new Map<string, Dataset>();
	for (const row of datasets) {
		const slug = slugOf(row, "datasets");
		const raw = row.data.data;
		const data = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
		datasetMap.set(slug, {
			slug,
			title: text(row.data.title) ?? slug,
			asOf: text(row.data.as_of),
			data,
		});
	}
	// FX fallback order: (1) the FX binding snapshot wins; (2) the published `datasets` fx row
	// stays as a transition-only fallback when the binding is absent or fails; (3) with neither,
	// the `fx` key is absent and `fxOf()` is null, which the pages render as "No current exchange rate".
	if (fxDataset) datasetMap.set("fx", fxDataset);
	// TODO(fx-rates-transition): remove the published `datasets` fx snapshot fallback once every
	// site carries the FX service binding; it is kept only for sites still on the transition.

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
	const handle = (globalThis as Record<symbol, unknown>)[Symbol.for("weareheadless:engine")] ?? "static";
	const now = Date.now();
	if (cached && cached.handle === handle && cached.locale === locale && now - cached.at < TTL_MS) return cached.promise;
	const promise = read(locale);
	cached = { handle, locale, at: now, promise };
	return promise;
}

/** Withdrawn tombstone marker for the localized 410 page. Town comes from the row when kept;
 * a tombstone that dropped it still links to the town of its replacement listing. */
async function withdrawnMarker(
	raw: Record<string, unknown>,
	slug: string,
	locale: Locale,
	fallbackLocale: string | null,
	translations: PublishedTranslation[],
	translationGroup: string | null,
) {
	let townSlug = text(raw.town_slug);
	const replacementSourceId = text(raw.replacement_source_id);
	if (!townSlug && replacementSourceId) {
		try {
			const data = await bundle(locale);
			townSlug = data.listings.find((item) => item.sourceId === replacementSourceId || item.slug === replacementSourceId)?.townSlug || null;
		} catch {
			townSlug = null;
		}
	}
	return {
		withdrawn: true as const,
		slug,
		townSlug,
		replacementSourceId,
		locale,
		fallbackLocale,
		translations,
		translationGroup,
	};
}

/**
 * One listing, read in the requested locale only, then resolved to the published English
 * fallback variant through `translations` when the requested slug/locale is missing.
 */
export async function listing(slug: string, locale: Locale) {
	const ownAnswer = await getEmDashEntry<Record<string, unknown>>("listings", slug, { locale });
	if (ownAnswer.entry) {
		const entry = ownAnswer.entry as unknown as Row;
		const entrySlug = slugOf(entry, "listings");
		if (isWithdrawnRow(entry.data)) return withdrawnMarker(entry.data, entrySlug, locale, null, [], null);
		const group = await translationsOf("listings", entry.rowId ?? entrySlug);
		const listing = normalizeListing(entry.data, entrySlug, true, locale);
		if (listing.held) return null;
		return {
			listing,
			fallbackLocale: null as string | null,
			translations: group.translations,
			translationGroup: group.translationGroup,
		};
	}
	const site = await getSite();
	const fallbackLocale = site.defaultLocale || "en";
	if (locale === fallbackLocale) return null;
	const group = await translationsOf("listings", slug);
	if (!group.translationGroup) return null;
	const fallback = group.translations.find((variant) => variant.locale === fallbackLocale && typeof variant.slug === "string" && variant.slug);
	if (!fallback?.slug) return null;
	const fallbackAnswer = await getEmDashEntry<Record<string, unknown>>("listings", fallback.slug, { locale: fallbackLocale });
	if (!fallbackAnswer.entry) return null;
	const entry = fallbackAnswer.entry as unknown as Row;
	if (isWithdrawnRow(entry.data)) return withdrawnMarker(entry.data, slugOf(entry, "listings"), locale, fallbackLocale as string | null, [], group.translationGroup);
	const fallbackListing = normalizeListing(entry.data, slugOf(entry, "listings"), false, locale);
	if (fallbackListing.held) return null;
	return {
		listing: fallbackListing,
		fallbackLocale: fallbackLocale as string | null,
		translations: group.translations,
		translationGroup: group.translationGroup,
	};
}

export function placeOf(bundle: Bundle, key: string, fallbackSlug?: string | null): Place | null {
	const match = (value: string | null | undefined) => bundle.places.find((place) => place.placeId === value || place.slug === value || place.townSlug === value) ?? null;
	return match(key) ?? (fallbackSlug && fallbackSlug !== key ? match(fallbackSlug) : null);
}

export function townsWithListings(bundle: Bundle): { slug: string; routeSlug: string; name: string; place: Place | null; listings: Listing[] }[] {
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
			return { slug, routeSlug: place?.slug ?? slug, name: place?.title ?? listings[0]?.town ?? slug, place, listings };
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

/**
 * Find a town's place row by its localized route slug or by its canonical `town_slug`.
 * Places translated into another locale carry a locale-specific envelope slug while the
 * listings keep the shared `town_slug`; both addresses resolve and the canonical slug comes
 * from the published translation.
 */
export function placeResolved(bundle: Bundle, slug: string): { place: Place | null; townSlug: string; listings: Listing[] } {
	const place = bundle.places.find((row) => row.slug === slug) ?? bundle.places.find((row) => row.townSlug === slug) ?? null;
	const townSlug = place?.townSlug || slug;
	const listings = bundle.listings.filter((listing) => listing.townSlug === townSlug || listing.townSlug === slug);
	return { place, townSlug, listings };
}

/** Published locale variants of a place (empty when the town has listings but no place row). */
export async function placeTranslations(slug: string): Promise<{ translationGroup: string | null; translations: PublishedTranslation[] }> {
	try {
		const group = await translationsOf("places", slug);
		return group;
	} catch (error) {
		// A read error is not "no translations": keep it visible to the caller.
		throw error;
	}
}
