/**
 * Normalized, bilingual presentation data for the Atlas explore surfaces (W1/W2).
 *
 * This module is the internal read model between the existing server-side catalogue
 * bundle (`lib/data.ts`) and the page/dashboard components. It is pure: no DOM, no
 * network, no Astro imports, no map/tile/world dependencies. One call receives a
 * bundle-shaped source for a locale and returns:
 *
 * - normalized listing rows (canonical identity deduped, honest price state/FX,
 *   area range/single bound or omitted, coordinates/pin-or-none, precision unknown
 *   unless an authoritative field supplies it);
 * - validated GET filters (invalid or unknown query values are dropped, never
 *   guessed) and canonical links;
 * - one filtered, sorted, paginated population;
 * - focus-metrics benchmarks/coverage for region/city/neighbourhood/listing, computed
 *   once over the complete deduplicated filtered population (never PlaceFacts, never
 *   a median of medians, never a paginated denominator);
 * - a selected listing view with its neighbourhood-median delta, or an explicit
 *   selected / filtered_out / not_found status;
 * - EN/ES labels, money and FX presentation from the existing helpers.
 *
 * Money rules reuse `priceView`, `classifyFocusListing`, `formatFocusMoney` and
 * `fxOf`: a missing/stale rate never assumes parity, source currency and date stay
 * visible, expired/withdrawn prices are withheld rather than shown as current, and
 * unknown is never zero.
 */
import {
	MISSING_REASONS,
	benchmarkSampleLabel,
	benchmarkStatus,
	benchmarkStatusLabel,
	buildFocusSnapshot,
	canonicalFocusId,
	classifyFocusListing,
	dedupeFocusListings,
	focusDelta,
	focusDeltaText,
	formatFocusMoney,
	missingReasonLabel,
	precisionLabel,
	regionScopeKey,
	cityScopeKey,
	neighbourhoodScopeKey,
	type Benchmark,
	type BenchmarkScope,
	type BenchmarkStatus,
	type FocusDelta,
	type FocusListing,
	type FocusPrecision,
	type FocusScopeRef,
	type MissingReason,
} from "./focus-metrics.ts";
import {
	currencyFor,
	defaultUnits,
	deliveryText,
	formatAreaRange,
	formatDate,
	formatNumber,
	fxOf,
	instant,
	priceView,
	propertyTypeLabel,
	text,
	type Dataset,
	type Fx,
	type Listing,
	type Locale,
	type Place,
	type PriceState,
	type Units,
} from "./model.ts";
import { copy, locationPrecisionNote } from "./copy.ts";
import { hoodKey, hoodLabelFromKey } from "./hood-key.ts";

export const EXPLORE_MODEL_VERSION = 1 as const;
export const EXPLORE_PAGE_SIZE = 24;
export const EXPLORE_MAX_PAGE_SIZE = 100;
export const EXPLORE_SORTS = ["newest", "low", "high", "name"] as const;
export const EXPLORE_STATES = ["fresh", "stale", "expired", "unknown"] as const;

export type ExploreSort = (typeof EXPLORE_SORTS)[number];
export type ExploreStateFilter = (typeof EXPLORE_STATES)[number];

/* ---------------------------------------------------------------------------------------
 * Input + normalized rows
 * ------------------------------------------------------------------------------------- */

/** A listing as the existing server-side model normalizes it. `locationPrecision` is only
 * read when an authoritative source supplies it; it is never inferred from coordinates. */
export type ExploreListing = Listing & { locationPrecision?: string | null };

export type ExplorePlace = Pick<Place, "townSlug" | "title">;

export type ExploreSource = {
	listings: readonly ExploreListing[];
	places?: readonly ExplorePlace[];
	datasets?: ReadonlyMap<string, Dataset>;
};

export type ExplorePrice = {
	/** `fresh`, `stale`, `expired` or `unknown` (no published price). */
	state: PriceState;
	/** The converted display amount, or null when withheld/unknown. */
	amount: number | null;
	/** Formatted display amount in the shown currency, or null. */
	display: string | null;
	/** Shown currency of `display` (source currency when conversion is unavailable). */
	currency: string | null;
	/** The reader's requested currency from `units`. */
	targetCurrency: string;
	sourceCurrency: string | null;
	sourceAmount: number | null;
	sourceTo: number | null;
	/** Published source amount/range with its code, e.g. `USD 265,000–395,000`. */
	sourceAskDisplay: string | null;
	/** `From`/`Desde` only when `priceFrom !== priceTo` on a live (fresh/stale) ask. */
	from: boolean;
	isFrom: boolean;
	converted: boolean;
	/** Formatted secondary line: stale price-list date, expired last-seen, or null. */
	secondary: string | null;
	/** Source-currency line for hover/detail, or null. */
	source: string | null;
	/** USD ask eligible for the comparable published-starting-ask benchmark, or null. */
	askUsd: number | null;
	comparable: boolean;
	missingReason: MissingReason | null;
	priceSheetDate: string | null;
	priceSheetDateDisplay: string | null;
};

export type ExploreArea = {
	minM2: number | null;
	maxM2: number | null;
	/** Published bound(s): one-sided rows keep the available bound. */
	lowM2: number | null;
	highM2: number | null;
	kind: "range" | "single" | "unknown";
	display: string | null;
};

export type ExploreBedrooms = {
	min: number | null;
	max: number | null;
	low: number | null;
	high: number | null;
	display: string | null;
};

export type ExploreLocation = {
	coordinates: { lat: number; lng: number } | null;
	/** The map marker, only with a valid coordinate pair. Never synthetic. */
	pin: { lat: number; lng: number } | null;
	hasPin: boolean;
	precision: FocusPrecision;
	precisionLabel: string;
	noVerifiedRooftop: boolean;
	approximate: boolean;
	/** English/Spanish default-surface caveat composed from existing copy labels. */
	precisionNote: string;
	/** `No coordinates: listed without a pin` / `Sin coordenadas: aparece sin pin`, or null when a pin exists. */
	noPinNote: string | null;
};

export type ExploreRow = FocusListing & {
	title: string;
	href: string;
	town: string;
	townSlug: string;
	townLabel: string;
	neighbourhood: string | null;
	hoodKey: string | null;
	hoodLabel: string | null;
	types: string[];
	typeLabels: string[];
	translated: boolean;
	summary: string | null;
	delivery: string | null;
	developer: string | null;
	updatedAt: string | null;
	price: ExplorePrice;
	area: ExploreArea;
	bedrooms: ExploreBedrooms;
	location: ExploreLocation;
};

export type ExploreTownOption = {
	slug: string;
	label: string;
	count: number;
	mapped: number;
};

export type ExploreNeighbourhoodOption = {
	value: string;
	label: string;
	townSlug: string;
	hoodKey: string | null;
	count: number;
};

export type ExploreTypeOption = { value: string; label: string; count: number };
export type ExploreStateOption = { value: ExploreStateFilter; label: string; count: number };
export type ExploreBedroomOption = { value: number; label: string; count: number };
export type ExploreSortOption = { value: ExploreSort; label: string };

export type ExploreOptions = {
	towns: ExploreTownOption[];
	neighbourhoods: ExploreNeighbourhoodOption[];
	types: ExploreTypeOption[];
	states: ExploreStateOption[];
	bedrooms: ExploreBedroomOption[];
	sorts: ExploreSortOption[];
};

export type ExploreLabels = {
	locale: Locale;
	lang: "en" | "es";
	region: string;
	filters: {
		town: string;
		neighbourhood: string;
		type: string;
		state: string;
		beds: string;
		sort: string;
		all: string;
		any: string;
		apply: string;
		clear: string;
		newest: string;
		low: string;
		high: string;
		name: string;
	};
	states: Record<ExploreStateFilter, string>;
	price: {
		metric: string;
		publishedStartingAsks: string;
		startingAsk: string;
		from: string;
		listings: string;
		listing: string;
		of: string;
		priced: string;
		unavailable: string;
		noPrice: string;
		statusUnknown: string;
		empty: string;
		noPriced: string;
		single: string;
		notMarketIndex: string;
		noTrends: string;
		fxSnapshot: string;
		excludes: string;
		noExcluded: string;
		sourcePeriod: string;
		priceList: string;
		singleObservation: string;
		smallSample: string;
		missing: Record<string, string>;
		delta: Record<"below" | "above" | "equal" | "unavailable", string>;
	};
	precision: {
		exact: string;
		area: string;
		unknown: string;
		noVerifiedRooftop: string;
		note: string;
		noPin: string;
	};
};

export type ExploreFx = {
	present: boolean;
	fresh: boolean;
	/** The rate's age is gated by the existing 48-hour FX rule. */
	conversionActive: boolean;
	base: string | null;
	rates: Record<string, number>;
	/** The declared timestamp when the source supplied one. */
	declaredAsOf: string | null;
	declaredAsOfDisplay: string | null;
	/** Only populated while the rate is fresh and usable for conversion. */
	activeAsOf: string | null;
	activeAsOfDisplay: string | null;
	/** MXN per USD only while the rate is fresh; null otherwise. */
	mxnPerUsd: number | null;
	targetCurrency: string;
	displayCurrency: string;
	source: string | null;
	/** One honest line with the snapshot date, or “No current exchange rate”. */
	line: string;
};

export type ExploreCatalogueOptions = {
	locale: Locale;
	units?: Units;
	/** Omit to derive from `source.datasets.get("fx")` with the 48-hour rule. */
	fx?: Fx | null;
	now?: number;
	regionLabel?: string;
};

export type ExploreCatalogue = {
	version: typeof EXPLORE_MODEL_VERSION;
	locale: Locale;
	units: Units;
	fx: ExploreFx;
	regionLabel: string;
	rows: ExploreRow[];
	townLabels: Record<string, string>;
	values: {
		towns: string[];
		neighbourhoods: string[];
		types: string[];
	};
	options: ExploreOptions;
	labels: ExploreLabels;
};

/* ---------------------------------------------------------------------------------------
 * Labels and FX
 * ------------------------------------------------------------------------------------- */

export function exploreLabels(locale: Locale): ExploreLabels {
	const c = copy(locale);
	const focus = c.focus;
	const states: Record<ExploreStateFilter, string> = {
		fresh: c.common.fresh,
		stale: c.common.stale,
		expired: c.common.expired,
		unknown: c.common.unknown,
	};
	return {
		locale,
		lang: locale,
		region: focus.region,
		filters: {
			town: c.listings.town,
			neighbourhood: focus.neighbourhood,
			type: c.listings.type,
			state: c.listings.state,
			beds: c.listings.beds,
			sort: c.listings.sort,
			all: c.common.all,
			any: c.common.any,
			apply: c.common.apply,
			clear: c.common.clear,
			newest: c.listings.sortNewest,
			low: c.listings.sortLow,
			high: c.listings.sortHigh,
			name: c.listings.sortName,
		},
		states,
		price: {
			metric: focus.metric,
			publishedStartingAsks: focus.publishedStartingAsks,
			startingAsk: focus.startingAsk,
			from: focus.from,
			listings: focus.listings,
			listing: focus.listing,
			of: focus.of,
			priced: focus.priced,
			unavailable: focus.unavailable,
			noPrice: c.common.noPrice,
			statusUnknown: c.common.statusUnknown,
			empty: focus.empty,
			noPriced: focus.noPriced,
			single: focus.single,
			notMarketIndex: focus.notMarketIndex,
			noTrends: focus.noTrends,
			fxSnapshot: focus.fxSnapshot,
			excludes: focus.excludes,
			noExcluded: focus.noExcluded,
			sourcePeriod: focus.sourcePeriod,
			priceList: focus.priceList,
			singleObservation: focus.single,
			smallSample: focus.smallSample,
			missing: { ...focus.missing },
			delta: { ...focus.delta },
		},
		precision: {
			exact: focus.precision.exact,
			area: focus.precision.area,
			unknown: focus.precision.unknown,
			noVerifiedRooftop: focus.noVerifiedRooftop,
			note: locationPrecisionNote(c),
			noPin: c.explorer.noPin,
		},
	};
}

function dateTimeUtc(value: string | null | undefined, locale: Locale): string | null {
	const stamp = instant(value);
	if (stamp === null) return null;
	const parts = new Intl.DateTimeFormat(locale === "es" ? "es-MX" : "en-GB", {
		day: "numeric",
		month: "short",
		year: "numeric",
		hour: "2-digit",
		minute: "2-digit",
		hour12: false,
		timeZone: "UTC",
	}).formatToParts(new Date(stamp));
	const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
	return `${get("day")} ${get("month")} ${get("year")} ${get("hour")}:${get("minute")} UTC`;
}

function buildExploreFx(fx: Fx | null, units: Units, locale: Locale, labels: ExploreLabels): ExploreFx {
	const rates: Record<string, number> = {};
	if (fx?.rates) {
		for (const [key, value] of Object.entries(fx.rates)) {
			if (typeof value === "number" && Number.isFinite(value)) rates[key] = value;
		}
	}
	const fresh = Boolean(fx && fx.fresh === true);
	const base = text(fx?.base) ?? (fx ? "USD" : null);
	const declaredAsOf = text(fx?.asOf);
	const declaredAsOfDisplay = dateTimeUtc(declaredAsOf, locale);
	const mxn = rates.MXN;
	const mxnPerUsd = fresh && typeof mxn === "number" && Number.isFinite(mxn) && mxn > 0 ? mxn : null;
	const targetCurrency = currencyFor(units);
	// Mirrors displayUsd: when conversion is not active, USD is the source benchmark
	// currency rather than a relabelled MXN figure.
	const displayCurrency = units === "mxn" && !fresh ? "USD" : targetCurrency;
	const line = fresh
		? `${labels.price.fxSnapshot} ${declaredAsOfDisplay ?? (declaredAsOf ? formatDate(declaredAsOf, locale) : "")}${mxnPerUsd !== null ? ` · 1 ${base ?? "USD"} = ${formatNumber(mxnPerUsd, locale, 4)} MXN` : ""}`
		: `${labels.price.fxSnapshot}: ${labels.price.missing.no_fx ?? "No current exchange rate"}`;
	return {
		present: Boolean(fx),
		fresh,
		conversionActive: fresh,
		base,
		rates,
		declaredAsOf,
		declaredAsOfDisplay,
		activeAsOf: fresh ? declaredAsOf : null,
		activeAsOfDisplay: fresh ? declaredAsOfDisplay : null,
		mxnPerUsd,
		targetCurrency,
		displayCurrency,
		source: text(fx?.source),
		line,
	};
}

/* ---------------------------------------------------------------------------------------
 * Row normalization
 * ------------------------------------------------------------------------------------- */

function finiteNumber(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function normalizePrecision(value: unknown): FocusPrecision {
	// Step-11 contract values: exact -> exact, place -> approximate area pin, none -> unknown/no pin.
	if (value === "exact") return "exact";
	if (value === "area" || value === "place") return "area";
	return "unknown";
}

function validCoordinate(value: unknown, limit: number): number | null {
	const parsed = finiteNumber(value);
	if (parsed === null || Math.abs(parsed) > limit) return null;
	return parsed;
}

function hrefOf(locale: Locale, slug: string): string {
	return `${locale === "es" ? "/es" : ""}/listings/${slug}`;
}

function buildPrice(
	listing: Listing,
	flat: FocusListing,
	fx: Fx | null,
	units: Units,
	locale: Locale,
): ExplorePrice {
	const view = priceView(listing, { units, fx, locale });
	const eligibility = classifyFocusListing(flat, fx);
	const sourceCurrency = text(listing.currency)?.toUpperCase() ?? null;
	const sourceAmount = finiteNumber(listing.priceFrom);
	const sourceTo = finiteNumber(listing.priceTo);
	const sourceAskDisplay =
		sourceCurrency && sourceAmount !== null
			? `${sourceCurrency} ${formatNumber(sourceAmount, locale)}${
					sourceTo !== null && sourceTo !== sourceAmount ? `–${formatNumber(sourceTo, locale)}` : ""
				}`
			: null;
	const date = text(listing.priceSheetDate);
	return {
		state: view.state,
		amount: view.amount,
		display: view.display,
		currency: view.currency,
		targetCurrency: currencyFor(units),
		sourceCurrency,
		sourceAmount,
		sourceTo,
		sourceAskDisplay,
		from: view.from,
		isFrom: view.from,
		converted: view.converted,
		secondary: view.secondary,
		source: view.source,
		askUsd: eligibility.eligible ? eligibility.usd : null,
		comparable: eligibility.eligible,
		missingReason: eligibility.eligible ? null : eligibility.reason,
		priceSheetDate: date,
		priceSheetDateDisplay: date ? formatDate(date, locale) || null : null,
	};
}

function buildArea(listing: Listing, units: Units, locale: Locale): ExploreArea {
	const minM2 = finiteNumber(listing.sizeMin);
	const maxM2 = finiteNumber(listing.sizeMax);
	const lowM2 = minM2 ?? maxM2;
	const highM2 = maxM2 ?? minM2;
	const display = formatAreaRange(minM2, maxM2, units, locale);
	const kind: ExploreArea["kind"] = lowM2 === null ? "unknown" : lowM2 === highM2 ? "single" : "range";
	return { minM2, maxM2, lowM2, highM2, kind, display };
}

function buildBedrooms(listing: Listing): ExploreBedrooms {
	const min = finiteNumber(listing.bedsMin);
	const max = finiteNumber(listing.bedsMax);
	const low = min ?? max;
	const high = max ?? min;
	const display = low === null ? null : `${low}${high !== null && high !== low ? `–${high}` : ""}`;
	return { min, max, low, high, display };
}

function buildLocation(
	listing: ExploreListing,
	precision: FocusPrecision,
	labels: ExploreLabels,
): { coords: { lat: number; lng: number } | null; location: ExploreLocation } {
	const lat = validCoordinate(listing.lat, 90);
	const lng = validCoordinate(listing.lng, 180);
	const coordinates = lat !== null && lng !== null ? { lat, lng } : null;
	return {
		coords: coordinates,
		location: {
			coordinates,
			pin: coordinates ? { lat: coordinates.lat, lng: coordinates.lng } : null,
			hasPin: coordinates !== null,
			precision,
			precisionLabel: precisionLabel(precision, labels.locale),
			noVerifiedRooftop: precision !== "exact",
			approximate: precision === "area",
			precisionNote: labels.precision.note,
			noPinNote: coordinates ? null : labels.precision.noPin,
		},
	};
}

function buildRow(
	listing: ExploreListing,
	options: {
		locale: Locale;
		units: Units;
		fx: Fx | null;
		labels: ExploreLabels;
		townLabels: Record<string, string>;
	},
): ExploreRow {
	const { locale, units, fx, labels, townLabels } = options;
	const slug = text(listing.slug) ?? "";
	const precision = normalizePrecision(listing.locationPrecision);
	const { coords, location } = buildLocation(listing, precision, labels);
	const flat: FocusListing = {
		slug,
		sourceId: text(listing.sourceId) ?? slug,
		town: text(listing.town),
		townSlug: text(listing.townSlug) ?? "",
		neighbourhood: text(listing.neighbourhood),
		lat: coords?.lat ?? null,
		lng: coords?.lng ?? null,
		priceFrom: finiteNumber(listing.priceFrom),
		priceTo: finiteNumber(listing.priceTo),
		currency: text(listing.currency),
		priceSheetDate: text(listing.priceSheetDate),
		freshness: listing.freshness,
		cover: listing.cover ?? null,
		gallery: listing.gallery ?? [],
		translated: listing.translated,
		locationPrecision: precision,
	};
	const townSlug = flat.townSlug ?? "";
	const rawHood = flat.neighbourhood ?? null;
	const key = rawHood ? hoodKey(rawHood, flat.town ?? townSlug) : "";
	const types = Array.isArray(listing.types)
		? [...new Set(listing.types.filter((type) => typeof type === "string" && type.trim() !== ""))]
		: [];
	const showProse = locale === "en" || listing.translated !== false;
	return {
		...flat,
		slug,
		title: text(listing.title) ?? slug,
		href: hrefOf(locale, slug),
		town: flat.town ?? "",
		townSlug,
		townLabel: townLabels[townSlug] ?? flat.town ?? townSlug,
		neighbourhood: rawHood,
		hoodKey: key || null,
		hoodLabel: key ? hoodLabelFromKey(key) : null,
		types,
		typeLabels: types.map((type) => propertyTypeLabel(type, locale)),
		translated: listing.translated === true,
		summary: showProse ? text(listing.summary) : null,
		delivery: deliveryText(listing.delivery, listing.deliveryDate, locale),
		developer: text(listing.developer),
		updatedAt: text(listing.updatedAt),
		lat: coords?.lat ?? null,
		lng: coords?.lng ?? null,
		price: buildPrice(listing, flat, fx, units, locale),
		area: buildArea(listing, units, locale),
		bedrooms: buildBedrooms(listing),
		location,
	};
}

function placeTitlesOf(source: ExploreSource): Record<string, string> {
	const titles = new Map<string, string>();
	for (const place of source.places ?? []) {
		const slug = text(place.townSlug);
		const title = text(place.title);
		if (slug && title && !titles.has(slug)) titles.set(slug, title);
	}
	for (const listing of source.listings) {
		const slug = text(listing.townSlug);
		const town = text(listing.town);
		if (slug && town && !titles.has(slug)) titles.set(slug, town);
	}
	return Object.fromEntries([...titles.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

function buildOptions(rows: ExploreRow[], labels: ExploreLabels, townLabels: Record<string, string>): ExploreOptions {
	const towns = new Map<string, ExploreTownOption>();
	const neighbourhoods = new Map<string, ExploreNeighbourhoodOption>();
	const types = new Map<string, ExploreTypeOption>();
	const states = new Map<ExploreStateFilter, ExploreStateOption>();
	for (const state of EXPLORE_STATES) {
		states.set(state, { value: state, label: labels.states[state], count: 0 });
	}
	for (const row of rows) {
		if (row.townSlug) {
			const entry = towns.get(row.townSlug) ?? {
				slug: row.townSlug,
				label: townLabels[row.townSlug] ?? row.townLabel ?? row.townSlug,
				count: 0,
				mapped: 0,
			};
			entry.count += 1;
			if (row.location.hasPin) entry.mapped += 1;
			towns.set(row.townSlug, entry);
		}
		if (row.neighbourhood && row.townSlug) {
			const key = `${row.townSlug}\u0000${row.neighbourhood}`;
			const entry = neighbourhoods.get(key) ?? {
				value: row.neighbourhood,
				label: row.neighbourhood,
				townSlug: row.townSlug,
				hoodKey: row.hoodKey,
				count: 0,
			};
			entry.count += 1;
			neighbourhoods.set(key, entry);
		}
		for (const type of row.types) {
			const entry = types.get(type) ?? {
				value: type,
				label: propertyTypeLabel(type, labels.locale),
				count: 0,
			};
			entry.count += 1;
			types.set(type, entry);
		}
		const state = states.get(row.price.state);
		if (state) state.count += 1;
	}
	const bedroomMax = rows.reduce((max, row) => {
		const high = row.bedrooms.high;
		return high !== null && Number.isInteger(high) && high > max ? high : max;
	}, 0);
	const bedroomOptions: ExploreBedroomOption[] = [];
	for (let value = 1; value <= Math.min(bedroomMax, 20); value += 1) {
		const count = rows.filter((row) => row.bedrooms.high !== null && row.bedrooms.high >= value).length;
		bedroomOptions.push({ value, label: `${value}+`, count });
	}
	const sortLabels: Record<ExploreSort, string> = {
		newest: labels.filters.newest,
		low: labels.filters.low,
		high: labels.filters.high,
		name: labels.filters.name,
	};
	return {
		towns: [...towns.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
		neighbourhoods: [...neighbourhoods.values()].sort(
			(a, b) => a.townSlug.localeCompare(b.townSlug) || b.count - a.count || a.value.localeCompare(b.value),
		),
		types: [...types.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
		states: EXPLORE_STATES.map((state) => states.get(state)!),
		bedrooms: bedroomOptions,
		sorts: EXPLORE_SORTS.map((value) => ({ value, label: sortLabels[value] })),
	};
}

function uniqueSorted(values: Iterable<string>): string[] {
	return [...new Set(values.filter((value) => value !== ""))].sort((a, b) => a.localeCompare(b));
}

/**
 * Normalize a server-side catalogue bundle for the requested locale. Deduplication uses
 * the canonical identity from focus-metrics (source id, else slug), preferring a
 * non-translated row then the lexical slug, so translated copies collapse to one row.
 */
export function createExploreCatalogue(
	source: ExploreSource,
	options: ExploreCatalogueOptions,
): ExploreCatalogue {
	const locale = options.locale;
	const units = options.units ?? defaultUnits(locale);
	let fx: Fx | null;
	if (Object.prototype.hasOwnProperty.call(options, "fx")) {
		fx = options.fx ?? null;
	} else {
		fx = fxOf(source.datasets?.get("fx") ?? null, options.now ?? Date.now());
	}
	const labels = exploreLabels(locale);
	const regionLabel = text(options.regionLabel) ?? labels.region;
	const townLabels = placeTitlesOf(source);
	const rows = dedupeFocusListings(
		source.listings.map((listing) => buildRow(listing, { locale, units, fx, labels, townLabels })),
	).sort((a, b) => a.slug.localeCompare(b.slug));
	const normalizedTownLabels: Record<string, string> = {};
	for (const row of rows) {
		if (row.townSlug && !normalizedTownLabels[row.townSlug]) {
			normalizedTownLabels[row.townSlug] = townLabels[row.townSlug] ?? row.townLabel ?? row.townSlug;
		}
	}
	for (const [slug, title] of Object.entries(townLabels)) {
		if (!normalizedTownLabels[slug]) normalizedTownLabels[slug] = title;
	}
	const values = {
		towns: uniqueSorted(rows.map((row) => row.townSlug)),
		neighbourhoods: uniqueSorted(
			rows.map((row) => row.neighbourhood ?? "").filter((value) => value !== ""),
		),
		types: uniqueSorted(rows.flatMap((row) => row.types)),
	};
	const exploreFx = buildExploreFx(fx, units, locale, labels);
	return {
		version: EXPLORE_MODEL_VERSION,
		locale,
		units,
		fx: exploreFx,
		regionLabel,
		rows,
		townLabels: normalizedTownLabels,
		values,
		options: buildOptions(rows, labels, normalizedTownLabels),
		labels,
	};
}

/* ---------------------------------------------------------------------------------------
 * Filters, query parsing, links and sorting
 * ------------------------------------------------------------------------------------- */

export type ExploreFilters = {
	town: string | null;
	/** Exact catalogue neighbourhood string, never a fuzzy or merged spelling. */
	neighbourhood: string | null;
	/** Exact catalogue property type value (e.g. `Condo`). */
	type: string | null;
	/** Price state filter; `unknown` covers no published price / unknown freshness. */
	state: ExploreStateFilter | null;
	/** Minimum bedrooms (`N+`): rows whose published upper bound is >= N. */
	beds: number | null;
	sort: ExploreSort;
	/** 1-based requested page; the view clamps it to the available page count. */
	page: number;
};

export function emptyExploreFilters(): ExploreFilters {
	return { town: null, neighbourhood: null, type: null, state: null, beds: null, sort: "newest", page: 1 };
}

export type ExploreQueryInput = URLSearchParams | string | Record<string, string | null | undefined> | null | undefined;

function searchParamsOf(input: ExploreQueryInput): URLSearchParams {
	if (!input) return new URLSearchParams();
	if (input instanceof URLSearchParams) return input;
	if (typeof input === "string") return new URLSearchParams(input.startsWith("?") ? input.slice(1) : input);
	const params = new URLSearchParams();
	for (const [key, value] of Object.entries(input)) {
		if (typeof value === "string") params.set(key, value);
	}
	return params;
}

function addDropped(dropped: string[], key: string): void {
	if (!dropped.includes(key)) dropped.push(key);
}

function validPositiveInteger(value: unknown, max = Number.MAX_SAFE_INTEGER): number | null {
	if (typeof value === "number") {
		return Number.isSafeInteger(value) && value >= 1 && value <= max ? value : null;
	}
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	if (!/^[1-9]\d*$/.test(trimmed)) return null;
	const parsed = Number(trimmed);
	return Number.isSafeInteger(parsed) && parsed <= max ? parsed : null;
}

export type ExploreQueryResult = { filters: ExploreFilters; dropped: string[] };

/**
 * Parse a GET query against the catalogue's published values. Empty values mean “All”.
 * Any non-empty value that is not an exact published value (town slug, exact
 * neighbourhood, type, price state, sort) or a positive integer (beds, page) is dropped
 * and reported in `dropped`; nothing is guessed or aliased.
 */
export function parseExploreQuery(
	query: ExploreQueryInput,
	catalogue: Pick<ExploreCatalogue, "values">,
): ExploreQueryResult {
	const params = searchParamsOf(query);
	const filters = emptyExploreFilters();
	const dropped: string[] = [];
	const towns = new Set(catalogue.values.towns);
	const hoods = new Set(catalogue.values.neighbourhoods);
	const types = new Set(catalogue.values.types);
	const states = new Set<string>(EXPLORE_STATES);
	const sorts = new Set<string>(EXPLORE_SORTS);

	const valueOf = (key: string): string | null => {
		if (!params.has(key)) return null;
		const raw = params.get(key);
		return raw === null || raw === "" ? null : raw;
	};

	const town = valueOf("town");
	if (town !== null) {
		if (towns.has(town)) filters.town = town;
		else addDropped(dropped, "town");
	}
	const neighbourhood = valueOf("neighbourhood");
	if (neighbourhood !== null) {
		if (hoods.has(neighbourhood)) filters.neighbourhood = neighbourhood;
		else addDropped(dropped, "neighbourhood");
	}
	const type = valueOf("type");
	if (type !== null) {
		if (types.has(type)) filters.type = type;
		else addDropped(dropped, "type");
	}
	const state = valueOf("state");
	if (state !== null) {
		if (states.has(state)) filters.state = state as ExploreStateFilter;
		else addDropped(dropped, "state");
	}
	const bedsRaw = valueOf("beds");
	if (bedsRaw !== null) {
		const beds = validPositiveInteger(bedsRaw, 99);
		if (beds !== null) filters.beds = beds;
		else addDropped(dropped, "beds");
	}
	const sort = valueOf("sort");
	if (sort !== null) {
		if (sorts.has(sort)) filters.sort = sort as ExploreSort;
		else addDropped(dropped, "sort");
	}
	const pageRaw = valueOf("page");
	if (pageRaw !== null) {
		const page = validPositiveInteger(pageRaw, 1_000_000);
		if (page !== null) filters.page = page;
		else addDropped(dropped, "page");
	}
	return { filters, dropped };
}

/** Validate an explicit filter patch against the catalogue; invalid values are dropped. */
export function validateExploreFilters(
	input: Partial<ExploreFilters> | null | undefined,
	catalogue: Pick<ExploreCatalogue, "values">,
): ExploreQueryResult {
	const filters = emptyExploreFilters();
	const dropped: string[] = [];
	if (!input) return { filters, dropped };
	const towns = new Set(catalogue.values.towns);
	const hoods = new Set(catalogue.values.neighbourhoods);
	const types = new Set(catalogue.values.types);
	const states = new Set<string>(EXPLORE_STATES);
	const sorts = new Set<string>(EXPLORE_SORTS);
	const applyString = (key: "town" | "neighbourhood" | "type", values: Set<string>, value: unknown) => {
		if (value === null || value === undefined || value === "") return;
		if (typeof value === "string" && values.has(value)) {
			if (key === "town") filters.town = value;
			else if (key === "neighbourhood") filters.neighbourhood = value;
			else filters.type = value;
		} else addDropped(dropped, key);
	};
	if ("town" in input) applyString("town", towns, input.town);
	if ("neighbourhood" in input) applyString("neighbourhood", hoods, input.neighbourhood);
	if ("type" in input) applyString("type", types, input.type);
	if ("state" in input) {
		const value = input.state;
		if (value === null || value === undefined) filters.state = null;
		else if (typeof value === "string" && states.has(value)) filters.state = value as ExploreStateFilter;
		else addDropped(dropped, "state");
	}
	if ("beds" in input) {
		const value = input.beds;
		if (value === null || value === undefined) filters.beds = null;
		else {
			const beds = validPositiveInteger(value, 99);
			if (beds !== null) filters.beds = beds;
			else addDropped(dropped, "beds");
		}
	}
	if ("sort" in input) {
		const value = input.sort;
		if (typeof value === "string" && sorts.has(value)) filters.sort = value as ExploreSort;
		else if (value !== null && value !== undefined) addDropped(dropped, "sort");
	}
	if ("page" in input) {
		const value = input.page;
		if (value === null || value === undefined) filters.page = 1;
		else {
			const page = validPositiveInteger(value, 1_000_000);
			if (page !== null) filters.page = page;
			else addDropped(dropped, "page");
		}
	}
	return { filters, dropped };
}

export type ExploreHrefOptions = {
	/** Localized path, e.g. `/explore` or `/es/listings`. */
	basePath: string;
	filters?: Partial<ExploreFilters> | null;
	/** Patch applied before rendering; changing anything except `page` resets page to 1. */
	patch?: Partial<ExploreFilters> | null;
	units?: Units | null;
	/** Explicit extra parameters (e.g. `focus: "unfolded"`); known keys win. */
	extra?: Record<string, string | null | undefined>;
};

/** Canonical GET link carrying only non-default filter values (plus optional units/extras). */
export function exploreHref({ basePath, filters, patch, units, extra }: ExploreHrefOptions): string {
	const merged: ExploreFilters = { ...emptyExploreFilters(), ...(filters ?? {}), ...(patch ?? {}) };
	if (patch && !Object.prototype.hasOwnProperty.call(patch, "page")) merged.page = 1;
	const params = new URLSearchParams();
	const town = typeof merged.town === "string" && merged.town !== "" ? merged.town : null;
	const neighbourhood = typeof merged.neighbourhood === "string" && merged.neighbourhood !== "" ? merged.neighbourhood : null;
	const type = typeof merged.type === "string" && merged.type !== "" ? merged.type : null;
	const state = (EXPLORE_STATES as readonly string[]).includes(merged.state ?? "") ? merged.state : null;
	const beds = validPositiveInteger(merged.beds, 99);
	const sort = (EXPLORE_SORTS as readonly string[]).includes(merged.sort ?? "") ? merged.sort : "newest";
	const page = validPositiveInteger(merged.page, 1_000_000) ?? 1;
	if (town) params.set("town", town);
	if (neighbourhood) params.set("neighbourhood", neighbourhood);
	if (type) params.set("type", type);
	if (state) params.set("state", state);
	if (beds !== null) params.set("beds", String(beds));
	if (sort !== "newest") params.set("sort", sort);
	if (page > 1) params.set("page", String(page));
	if (units) params.set("units", units);
	if (extra) {
		const reserved = new Set(["town", "neighbourhood", "type", "state", "beds", "sort", "page", "units"]);
		for (const key of Object.keys(extra).sort()) {
			const value = extra[key];
			if (typeof value === "string" && value !== "" && !reserved.has(key) && !params.has(key)) params.set(key, value);
		}
	}
	const query = params.toString();
	if (!query) return basePath;
	return `${basePath}${basePath.includes("?") ? "&" : "?"}${query}`;
}

export function exploreFilterKey(filters: ExploreFilters): string {
	const parts: string[] = [];
	if (filters.town) parts.push(`town=${encodeURIComponent(filters.town)}`);
	if (filters.neighbourhood) parts.push(`neighbourhood=${encodeURIComponent(filters.neighbourhood)}`);
	if (filters.type) parts.push(`type=${encodeURIComponent(filters.type)}`);
	if (filters.state) parts.push(`state=${encodeURIComponent(filters.state)}`);
	if (filters.beds !== null) parts.push(`beds=${filters.beds}`);
	return parts.length ? parts.join("&") : "all";
}

export function matchesExploreFilters(row: ExploreRow, filters: ExploreFilters): boolean {
	if (filters.town !== null && row.townSlug !== filters.town) return false;
	if (filters.neighbourhood !== null && row.neighbourhood !== filters.neighbourhood) return false;
	if (filters.type !== null && !row.types.includes(filters.type)) return false;
	if (filters.state !== null && row.price.state !== filters.state) return false;
	if (filters.beds !== null && (row.bedrooms.high === null || row.bedrooms.high < filters.beds)) return false;
	return true;
}

export function filterExploreRows(rows: readonly ExploreRow[], filters: ExploreFilters): ExploreRow[] {
	return rows.filter((row) => matchesExploreFilters(row, filters));
}

export function sortExploreRows(rows: readonly ExploreRow[], sort: ExploreSort): ExploreRow[] {
	const sorted = [...rows];
	const byName = (a: ExploreRow, b: ExploreRow) => a.title.localeCompare(b.title) || a.slug.localeCompare(b.slug);
	if (sort === "name") return sorted.sort(byName);
	if (sort === "newest") {
		return sorted.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "") || byName(a, b));
	}
	const direction = sort === "high" ? -1 : 1;
	return sorted.sort((a, b) => {
		const left = a.price.askUsd;
		const right = b.price.askUsd;
		if (left === null && right === null) return byName(a, b);
		if (left === null) return 1;
		if (right === null) return -1;
		return (left - right) * direction || byName(a, b);
	});
}

/* ---------------------------------------------------------------------------------------
 * Coverage and benchmarks
 * ------------------------------------------------------------------------------------- */

export type ExploreCoverageScope =
	| { scope: "region" }
	| { scope: "city"; townSlug: string }
	| { scope: "neighbourhood"; townSlug: string; hoodKey: string }
	| { scope: "listing"; slug: string };

export type ExploreCoverage = {
	scope: BenchmarkScope | "listing";
	key: string;
	label: string;
	total: number;
	priced: number;
	unpriced: number;
	/** Non-zero missing reasons in stable MISSING_REASONS order. */
	missing: { reason: string; count: number; label: string }[];
	/** Every reason, including zero counts, for invariant checks/tables. */
	missingCounts: Record<string, number>;
	/** `Excludes 13 No price published · 103 Price withdrawn` / `No excluded rows`. */
	exclusions: string;
	sample: string;
	medianUsd: number | null;
	/**
	 * Converted into the reader's currency only when the rate is fresh; otherwise the
	 * source USD benchmark figure is shown with its code (never silently relabelled).
	 */
	medianDisplay: string | null;
	status: BenchmarkStatus;
	statusLabel: string | null;
	isSingle: boolean;
	asOf: string | null;
	asOfDisplay: string | null;
};

function emptyMissingCounts(): Record<string, number> {
	const counts: Record<string, number> = {};
	for (const reason of MISSING_REASONS) counts[reason] = 0;
	return counts;
}

function coverageFromParts(input: {
	scope: BenchmarkScope | "listing";
	key: string;
	label: string;
	total: number;
	priced: number;
	medianUsd: number | null;
	missing: Record<string, number>;
	asOf: string | null;
	labels: ExploreLabels;
	locale: Locale;
	units: Units;
	fx: Fx | null;
}): ExploreCoverage {
	const missingCounts = emptyMissingCounts();
	for (const reason of MISSING_REASONS) missingCounts[reason] = input.missing[reason] ?? 0;
	for (const [reason, count] of Object.entries(input.missing)) {
		if (!(reason in missingCounts) && count > 0) missingCounts[reason] = count;
	}
	const missing = Object.keys(missingCounts)
		.filter((reason) => (missingCounts[reason] ?? 0) > 0)
		.map((reason, index) => ({
			reason,
			count: missingCounts[reason] ?? 0,
			label: missingReasonLabel(reason, input.locale),
			order: MISSING_REASONS.indexOf(reason as MissingReason) >= 0 ? MISSING_REASONS.indexOf(reason as MissingReason) : MISSING_REASONS.length + index,
		}))
		.sort((a, b) => a.order - b.order)
		.map(({ reason, count, label }) => ({ reason, count, label }));
	const status = benchmarkStatus({ total: input.total, priced: input.priced, medianUsd: input.medianUsd });
	const exclusions = missing.length
		? `${input.labels.price.excludes} ${missing.map((entry) => `${formatNumber(entry.count, input.locale)} ${entry.label}`).join(" · ")}`
		: input.labels.price.noExcluded;
	return {
		scope: input.scope,
		key: input.key,
		label: input.label,
		total: input.total,
		priced: input.priced,
		unpriced: input.total - input.priced,
		missing,
		missingCounts,
		exclusions,
		sample: benchmarkSampleLabel({ total: input.total, priced: input.priced }, input.locale),
		medianUsd: input.medianUsd,
		medianDisplay:
			input.medianUsd === null
				? null
				: formatFocusMoney(input.medianUsd, { units: input.units, fx: input.fx, locale: input.locale }),
		status,
		statusLabel: benchmarkStatusLabel({ total: input.total, priced: input.priced, medianUsd: input.medianUsd }, input.locale),
		isSingle: input.priced === 1,
		asOf: input.asOf,
		asOfDisplay: input.asOf ? formatDate(input.asOf, input.locale) || null : null,
	};
}

function coverageFromBenchmark(
	benchmark: Benchmark,
	options: { locale: Locale; units: Units; fx: Fx | null; labels: ExploreLabels },
): ExploreCoverage {
	return coverageFromParts({
		scope: benchmark.scope,
		key: benchmark.key,
		label: benchmark.label,
		total: benchmark.total,
		priced: benchmark.priced,
		medianUsd: benchmark.medianUsd,
		missing: benchmark.missing,
		asOf: benchmark.asOf,
		labels: options.labels,
		locale: options.locale,
		units: options.units,
		fx: options.fx,
	});
}

function listingCoverage(
	row: ExploreRow,
	options: { locale: Locale; units: Units; fx: Fx | null; labels: ExploreLabels },
): ExploreCoverage {
	const eligibility = classifyFocusListing(row, options.fx);
	const missing = emptyMissingCounts();
	if (!eligibility.eligible) missing[eligibility.reason] = 1;
	return coverageFromParts({
		scope: "listing",
		key: `listing:${row.slug}`,
		label: row.title,
		total: 1,
		priced: eligibility.eligible ? 1 : 0,
		medianUsd: eligibility.eligible ? eligibility.usd : null,
		missing,
		asOf: eligibility.eligible ? row.priceSheetDate : null,
		labels: options.labels,
		locale: options.locale,
		units: options.units,
		fx: options.fx,
	});
}

export type ExploreCoverageOptions = {
	locale: Locale;
	units: Units;
	fx: Fx | null;
	townLabels?: Record<string, string>;
	regionLabel?: string;
};

/** Price coverage for one scope over the supplied (already filtered/deduped) rows. */
export function buildExploreCoverage(
	rows: readonly ExploreRow[],
	scope: ExploreCoverageScope,
	options: ExploreCoverageOptions,
): ExploreCoverage | null {
	const labels = exploreLabels(options.locale);
	const shared = { ...options, labels };
	if (scope.scope === "listing") {
		const row = rows.find((entry) => entry.slug === scope.slug);
		return row ? listingCoverage(row, shared) : null;
	}
	const ref: FocusScopeRef =
		scope.scope === "region"
			? { scope: "region" }
			: scope.scope === "city"
				? { scope: "city", townSlug: scope.townSlug }
				: { scope: "neighbourhood", townSlug: scope.townSlug, hoodKey: scope.hoodKey };
	const list = [...rows];
	const benchmark =
		scope.scope === "region"
			? buildFocusSnapshot(list, {
					locale: options.locale,
					fx: options.fx,
					units: options.units,
					filterKey: "scope",
					scopes: [ref],
				}).benchmarks[0]
			: buildFocusSnapshot(list, {
					locale: options.locale,
					fx: options.fx,
					units: options.units,
					filterKey: "scope",
					scopes: [ref],
					townLabels: options.townLabels,
					regionLabel: options.regionLabel,
				}).benchmarks[0];
	return benchmark ? coverageFromBenchmark(benchmark, shared) : null;
}

/* ---------------------------------------------------------------------------------------
 * Complete explore view
 * ------------------------------------------------------------------------------------- */

export type ExploreDelta = {
	pct: number | null;
	formatted: string | null;
	direction: FocusDelta["direction"];
	text: string | null;
	caption: string | null;
	medianUsd: number | null;
	medianDisplay: string | null;
	medianScope: "neighbourhood" | null;
};

export type ExploreSelectionStatus = "none" | "selected" | "filtered_out" | "not_found";

export type ExploreSelection = {
	requestedSlug: string | null;
	status: ExploreSelectionStatus;
	row: ExploreRow | null;
	delta: ExploreDelta | null;
};

export type ExploreBenchmarks = {
	region: ExploreCoverage;
	city: ExploreCoverage | null;
	neighbourhood: ExploreCoverage | null;
	listing: ExploreCoverage | null;
};

export type ExploreView = {
	version: typeof EXPLORE_MODEL_VERSION;
	locale: Locale;
	units: Units;
	filters: ExploreFilters;
	/** Query parameter names that were present but invalid and therefore dropped. */
	dropped: string[];
	filterKey: string;
	populationKey: string;
	allTotal: number;
	total: number;
	page: number;
	pageRequested: number;
	pageSize: number;
	pageCount: number;
	pageClamped: boolean;
	activeFilters: number;
	rows: ExploreRow[];
	/** The complete filtered deduplicated population (before pagination), sorted. */
	population: ExploreRow[];
	scope: ExploreCoverageScope;
	coverage: ExploreCoverage | null;
	benchmarks: ExploreBenchmarks;
	selection: ExploreSelection;
	domainUsd: [number, number] | null;
	currency: string;
	fxAsOf: string | null;
	fx: ExploreFx;
	labels: ExploreLabels;
	options: ExploreOptions;
};

export type ExploreViewOptions = {
	query?: ExploreQueryInput;
	/** Explicit filters applied after the query; invalid values are dropped and reported. */
	filters?: Partial<ExploreFilters> | null;
	scope?: ExploreCoverageScope | null;
	selectedSlug?: string | null;
	pageSize?: number;
};

function scopeOfFilters(
	filters: ExploreFilters,
	catalogue: ExploreCatalogue,
): { scope: ExploreCoverageScope; hoodKey: string | null } {
	if (filters.town && filters.neighbourhood) {
		const keys = new Set<string>();
		for (const row of catalogue.rows) {
			if (row.townSlug === filters.town && row.neighbourhood === filters.neighbourhood && row.hoodKey) {
				keys.add(row.hoodKey);
			}
		}
		if (keys.size === 1) {
			const key = [...keys][0]!;
			return { scope: { scope: "neighbourhood", townSlug: filters.town, hoodKey: key }, hoodKey: key };
		}
		return { scope: { scope: "city", townSlug: filters.town }, hoodKey: null };
	}
	if (filters.town) return { scope: { scope: "city", townSlug: filters.town }, hoodKey: null };
	return { scope: { scope: "region" }, hoodKey: null };
}

function clampPageSize(value: number | undefined): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return EXPLORE_PAGE_SIZE;
	return Math.max(1, Math.min(EXPLORE_MAX_PAGE_SIZE, Math.trunc(value)));
}

/**
 * Build the complete page-ready explore view from a normalized catalogue.
 * `query` is parsed against the catalogue; explicit `filters` override the query
 * (validated with the same rules). Scope defaults to neighbourhood (town + exact
 * neighbourhood with one canonical key), else city (town), else region; it can be set
 * explicitly, including `{ scope: "listing", slug }`.
 */
export function buildExploreView(catalogue: ExploreCatalogue, options: ExploreViewOptions = {}): ExploreView {
	const parsed = parseExploreQuery(options.query ?? null, catalogue);
	let filters = parsed.filters;
	const dropped = [...parsed.dropped];
	if (options.filters) {
		const patch = options.filters;
		const explicit = validateExploreFilters(patch, catalogue);
		for (const key of explicit.dropped) addDropped(dropped, key);
		if (Object.prototype.hasOwnProperty.call(patch, "town") && !explicit.dropped.includes("town")) filters.town = explicit.filters.town;
		if (Object.prototype.hasOwnProperty.call(patch, "neighbourhood") && !explicit.dropped.includes("neighbourhood")) {
			filters.neighbourhood = explicit.filters.neighbourhood;
		}
		if (Object.prototype.hasOwnProperty.call(patch, "type") && !explicit.dropped.includes("type")) filters.type = explicit.filters.type;
		if (Object.prototype.hasOwnProperty.call(patch, "state") && !explicit.dropped.includes("state")) filters.state = explicit.filters.state;
		if (Object.prototype.hasOwnProperty.call(patch, "beds") && !explicit.dropped.includes("beds")) filters.beds = explicit.filters.beds;
		if (Object.prototype.hasOwnProperty.call(patch, "sort") && !explicit.dropped.includes("sort")) filters.sort = explicit.filters.sort;
		if (Object.prototype.hasOwnProperty.call(patch, "page") && !explicit.dropped.includes("page")) filters.page = explicit.filters.page;
	}
	const pageSize = clampPageSize(options.pageSize);
	const filterKey = exploreFilterKey(filters);
	const matching = sortExploreRows(filterExploreRows(catalogue.rows, filters), filters.sort);
	const matchedIds = new Set(matching.map((row) => canonicalFocusId(row)));
	const defaultScope = scopeOfFilters(filters, catalogue);
	const explicitScope = options.scope ?? null;
	const requestedSlug =
		text(options.selectedSlug) ?? (explicitScope?.scope === "listing" ? text(explicitScope.slug) : null);
	const selectedRow = requestedSlug ? matching.find((row) => row.slug === requestedSlug) ?? null : null;

	let townContext: string | null = null;
	let hoodContext: string | null = null;
	if (explicitScope?.scope === "city" || explicitScope?.scope === "neighbourhood") {
		townContext = explicitScope.townSlug;
		if (explicitScope.scope === "neighbourhood") hoodContext = explicitScope.hoodKey;
	} else if (explicitScope?.scope === "listing") {
		const row = matching.find((entry) => entry.slug === explicitScope.slug);
		townContext = row?.townSlug ?? filters.town ?? null;
		hoodContext = row?.hoodKey ?? null;
	} else {
		const derived = defaultScope.scope;
		townContext = derived.scope === "city" || derived.scope === "neighbourhood" ? derived.townSlug : null;
		hoodContext = defaultScope.hoodKey;
	}

	const scopeRefs: FocusScopeRef[] = [{ scope: "region" }];
	if (townContext) scopeRefs.push({ scope: "city", townSlug: townContext });
	if (townContext && hoodContext) scopeRefs.push({ scope: "neighbourhood", townSlug: townContext, hoodKey: hoodContext });
	const selectionHoodTown = selectedRow?.townSlug ?? null;
	const selectionHoodKey = selectedRow?.hoodKey ?? null;
	const selectionHoodRef: FocusScopeRef | null =
		selectionHoodTown && selectionHoodKey
			? { scope: "neighbourhood", townSlug: selectionHoodTown, hoodKey: selectionHoodKey }
			: null;
	if (
		selectionHoodRef &&
		!scopeRefs.some(
			(ref) =>
				ref.scope === "neighbourhood" &&
				selectionHoodRef.scope === "neighbourhood" &&
				ref.townSlug === selectionHoodRef.townSlug &&
				ref.hoodKey === selectionHoodRef.hoodKey,
		)
	) {
		scopeRefs.push(selectionHoodRef);
	}
	const domainValues = matching
		.map((row) => row.price.askUsd)
		.filter((value): value is number => value !== null && Number.isFinite(value) && value > 0);
	const fxForQuotes = catalogue.fx.present ? catalogueFx(catalogue) : null;
	const snapshot = buildFocusSnapshot(catalogue.rows, {
		locale: catalogue.locale,
		units: catalogue.units,
		fx: fxForQuotes,
		filter: (listing) => matchedIds.has(canonicalFocusId(listing)),
		filterKey,
		regionLabel: catalogue.regionLabel,
		townLabels: catalogue.townLabels,
		scopes: scopeRefs,
		domainValues,
	});
	const regionRaw = snapshot.benchmarks.find((benchmark) => benchmark.key === regionScopeKey());
	if (!regionRaw) throw new Error("Explore view requires a region benchmark");
	const cityKey = townContext ? cityScopeKey(townContext) : null;
	const cityRaw = cityKey ? snapshot.benchmarks.find((benchmark) => benchmark.key === cityKey) ?? null : null;
	const hoodKeyValue = townContext && hoodContext ? neighbourhoodScopeKey(townContext, hoodContext) : null;
	const hoodRaw = hoodKeyValue ? snapshot.benchmarks.find((benchmark) => benchmark.key === hoodKeyValue) ?? null : null;
	const selectionHoodRaw =
		selectionHoodTown && selectionHoodKey
			? snapshot.benchmarks.find((benchmark) => benchmark.key === neighbourhoodScopeKey(selectionHoodTown, selectionHoodKey)) ?? null
			: null;
	const shared = { locale: catalogue.locale, units: catalogue.units, fx: fxForQuotes, labels: catalogue.labels };
	const region = coverageFromBenchmark(regionRaw, shared);
	const city = cityRaw ? coverageFromBenchmark(cityRaw, shared) : null;
	const neighbourhood = hoodRaw ? coverageFromBenchmark(hoodRaw, shared) : null;
	const scopeListingRow =
		explicitScope?.scope === "listing"
			? matching.find((row) => row.slug === explicitScope.slug) ?? null
			: selectedRow;
	const listing = scopeListingRow ? listingCoverage(scopeListingRow, shared) : null;
	const benchmarks: ExploreBenchmarks = { region, city, neighbourhood, listing };

	let scope: ExploreCoverageScope;
	if (explicitScope) scope = explicitScope;
	else scope = defaultScope.scope;
	// A default listing scope is never inferred from selection; callers ask for it explicitly.
	let coverage: ExploreCoverage | null;
	if (scope.scope === "region") coverage = region;
	else if (scope.scope === "city") coverage = city;
	else if (scope.scope === "neighbourhood") coverage = neighbourhood;
	else coverage = listing;

	let selectionStatus: ExploreSelectionStatus = "none";
	if (requestedSlug) {
		if (selectedRow) selectionStatus = "selected";
		else if (catalogue.rows.some((row) => row.slug === requestedSlug)) selectionStatus = "filtered_out";
		else selectionStatus = "not_found";
	}
	const delta = focusDelta(selectedRow?.price.askUsd ?? null, selectionHoodRaw?.medianUsd ?? null);
	const deltaText = focusDeltaText(delta, catalogue.locale);
	const selection: ExploreSelection = {
		requestedSlug,
		status: selectionStatus,
		row: selectedRow,
		delta: selectedRow
			? {
					pct: delta.pct,
					formatted: delta.formatted,
					direction: delta.direction,
					text: deltaText,
					caption: delta.direction ? catalogue.labels.price.delta[delta.direction] : null,
					medianUsd: selectionHoodRaw?.medianUsd ?? null,
					medianDisplay:
						selectionHoodRaw?.medianUsd === undefined || selectionHoodRaw?.medianUsd === null
							? null
							: formatFocusMoney(selectionHoodRaw.medianUsd, {
									units: catalogue.units,
									fx: fxForQuotes,
									locale: catalogue.locale,
								}),
					medianScope: selectionHoodRaw ? "neighbourhood" : null,
				}
			: null,
	};

	const pageRequested = filters.page;
	const pageCount = Math.max(1, Math.ceil(matching.length / pageSize));
	const page = Math.min(pageRequested, pageCount);
	const rows = matching.slice((page - 1) * pageSize, page * pageSize);
	const activeFilters = [filters.town, filters.neighbourhood, filters.type, filters.state, filters.beds !== null ? String(filters.beds) : null].filter(
		(value) => value !== null,
	).length;
	return {
		version: EXPLORE_MODEL_VERSION,
		locale: catalogue.locale,
		units: catalogue.units,
		filters,
		dropped,
		filterKey,
		populationKey: snapshot.populationKey,
		allTotal: catalogue.rows.length,
		total: matching.length,
		page,
		pageRequested,
		pageSize,
		pageCount,
		pageClamped: page !== pageRequested,
		activeFilters,
		rows,
		population: matching,
		scope,
		coverage,
		benchmarks,
		selection,
		domainUsd: snapshot.domainUsd,
		currency: snapshot.currency,
		fxAsOf: snapshot.fxAsOf,
		fx: catalogue.fx,
		labels: catalogue.labels,
		options: catalogue.options,
	};
}

/**
 * The FX object used for focus-metrics quotes. The normalized `ExploreFx` exposes the
 * honest 48-hour state; this reconstructs the Fx shape the existing metrics helper
 * expects without mutating the source. A stale rate is passed as `fresh: false` (or
 * null) so no quote assumes parity; its old rates are never used for conversion.
 */
function catalogueFx(catalogue: ExploreCatalogue): Fx {
	const fx = catalogue.fx;
	if (!fx.present) {
		return {
			base: "USD",
			rates: {},
			asOf: "",
			fresh: false,
			source: null,
			series: {},
			change: {},
		};
	}
	return {
		base: fx.base ?? "USD",
		rates: { ...fx.rates },
		asOf: fx.declaredAsOf ?? "",
		fresh: fx.fresh,
		source: fx.source,
		series: {},
		change: {},
	};
}

/**
 * Convenience entry point: normalize a server-side bundle and build the view in one call.
 * This is the interface page owners call from SSR; everything in the result is plain,
 * serialisable data (no functions, DOM, or asset/map dependencies).
 */
export function buildAtlasExploreView(
	source: ExploreSource,
	options: ExploreCatalogueOptions & ExploreViewOptions,
): ExploreView {
	const catalogue = createExploreCatalogue(source, options);
	return buildExploreView(catalogue, options);
}
