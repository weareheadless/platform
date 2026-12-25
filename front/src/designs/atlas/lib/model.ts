/**
 * Atlas' data model: the shapes the design renders and the rules it renders them by.
 *
 * Facts are canonical: a price keeps its source currency and its own date, an area stays in
 * m². Conversion happens at render only, from the `fx` dataset, and only while that rate is
 * younger than 48 hours — an older rate is not a conversion, it is a guess. Everything else
 * here is presentation.
 */

export type Locale = "en" | "es";
export type Units = "usd" | "mxn";

export type Media = {
	id?: string;
	src?: string;
	provider?: string;
	previewUrl?: string;
	alt?: string;
	caption?: string;
	width?: number;
	height?: number;
	filename?: string;
	meta?: { storageKey?: string; dominantColor?: string; raw?: string } | null;
	/** Step-11 ingested media metadata: classification, provenance and capture evidence. */
	category?: string | null;
	/** Explicit source role (e.g. `panorama`); only source metadata rejects a panorama. */
	role?: string | null;
	/** Media focal point in 0..1 coordinates when the source/media row provides one. */
	focalX?: number | null;
	focalY?: number | null;
	capturedAt?: string | null;
	capturedAtBasis?: string | null;
	contentHash?: string | null;
	isRealEstate?: boolean | null;
	score?: number | null;
	rank?: number | null;
	/** Evidence only: stored on the model, never rendered to visitors. */
	sourcePage?: string | null;
	usageProvenance?: unknown;
};

export type LocationPrecision = "place" | "exact" | "none";
export type ListingAvailability = "available" | "sold_out" | "delivered";
export type UnitAvailability = "available" | "reserved" | "sold";

export type UnitInventoryEntry = {
	unitType: string | null;
	bedrooms: number | null;
	bathrooms: number | null;
	sizeM2: number | null;
	price: number | null;
	currency: string | null;
	sheetDate: string | null;
	sheetDateBasis: string | null;
	availability: UnitAvailability | null;
};

export type CoverMeta = {
	sourcePage: string | null;
	capturedAt: string | null;
	capturedAtBasis: string | null;
	usageProvenance: unknown;
	contentHash: string | null;
	width: number | null;
	height: number | null;
	alt: { en: string | null; es: string | null } | null;
	caption: { en: string | null; es: string | null } | null;
	category: string | null;
	role: string | null;
	focalX: number | null;
	focalY: number | null;
	isRealEstate: boolean | null;
	score: number | null;
	rank: number | null;
};

export type ConstructionEntry = {
	date: string;
	caption: string | null;
	alt: string | null;
	image: Media;
	capturedAt: string | null;
	basis: string | null;
	order: number | null;
	/** Evidence only: never rendered. */
	sourcePage: string | null;
	usageProvenance: unknown;
};

export type Freshness = "fresh" | "stale" | "expired" | "unknown";

export type PoiCategoryMetrics = {
	count_400?: number;
	count_800?: number;
	count_1200?: number;
	nearest_m?: number | null;
	nearest_name?: string | null;
	nearest_well_established_m?: number | null;
	nearest_well_established_name?: string | null;
	curated_1200?: number;
};

export type ListingPois = {
	version?: string;
	as_of?: string;
	attribution?: string;
	distance?: string;
	radii_m?: number[];
	categories?: Record<string, PoiCategoryMetrics>;
};

/** The three contracted data-quality facts written by the step-11 ingestion pipeline. */
export type ConfidenceLevel = "high" | "medium" | "low";
export type ListingConfidence = {
	level: ConfidenceLevel;
	reasons: string[];
	reasonsEs: string[];
	/** UTC RFC 3339 timestamp the contract stores; rendered as a date, never an instant. */
	sourcesNewest: string | null;
};
/** Pre-localized badge shown on listing detail and browse rows. */
export type ConfidenceBadge = { level: ConfidenceLevel; label: string };
export type SalesProgressChange = {
	fromShare: number;
	soldDelta: number;
	shareDeltaPts: number;
	months: number;
};
export type ListingSalesProgress = {
	soldShare: number;
	unitsPrinted: number;
	sold: number;
	asOf: string;
	stale: boolean;
	change: SalesProgressChange | null;
	changeNullReason: string | null;
};
export type PricePositionType = {
	value: number;
	currency: string;
	statedValue: number | null;
	statedCurrency: string | null;
	rateAsOf: string | null;
	townMedian: number;
	ratio: number;
	cohortSize: number;
	indicative: boolean;
};
export type ListingPricePosition = {
	types: Record<string, PricePositionType>;
};

export type PriceHistoryPoint = { date: string | null; currency: string | null; priceMin: number | null; priceMax?: number | null; range: string | null };
export type PriceHistory = {
	points: number;
	firstAt: string | null;
	lastAt: string | null;
	/** Percent change between the first and last trusted points, only when the pipeline calls it clear. */
	changePct: number | null;
	clear: boolean;
	history: PriceHistoryPoint[];
};

export type Listing = {
	slug: string;
	sourceId: string;
	title: string;
	summary: string | null;
	town: string;
	townSlug: string;
	/** Additive step-11 listing field `place_id`; preferred place key when present, slug is fallback. */
	placeId: string | null;
	neighbourhood: string | null;
	neighbourhoodSlug: string | null;
	lat: number | null;
	lng: number | null;
	/** Contract precision of the supplied coordinates; null on legacy rows. */
	locationPrecision: LocationPrecision | null;
	priceFrom: number | null;
	priceTo: number | null;
	currency: string | null;
	priceSheetDate: string | null;
	priceSheetDateMin: string | null;
	priceSheetDateMax: string | null;
	priceDateBasis: string | null;
	unitInventory: UnitInventoryEntry[] | null;
	sizeMin: number | null;
	sizeMax: number | null;
	bedsMin: number | null;
	bedsMax: number | null;
	/** Shared across locales; halves allowed (2.5). */
	bathrooms: number | null;
	/** Land, a range like size; some values are whole-project land, so it is never a per-unit plot. */
	lotMin: number | null;
	lotMax: number | null;
	/** Translatable free text, e.g. "Pagos 30-30-40"; null when unknown (never an English fallback). */
	financingPlan: string | null;
	/** One translatable label, e.g. "1, 2 & 3 Bedroom" (not a list); null when unknown. */
	unitTypes: string | null;
	types: string[];
	delivery: string | null;
	deliveryDate: string | null;
	developer: string | null;
	source: string | null;
	availability: ListingAvailability | null;
	withdrawn: boolean;
	withdrawnAt: string | null;
	replacementSourceId: string | null;
	notices: string[];
	freshness: Freshness;
	freshnessAsOf: string | null;
	lastActivityAt: string | null;
	pricePerSqm: { indicative: boolean; currency: string | null; values: Record<string, number> } | null;
	amenities: string[];
	gallery: Media[];
	construction: ConstructionEntry[];
	cover: Media | null;
	coverMeta: CoverMeta | null;
	/** A step-11 row with no eligible marketing cover: held from every public list. */
	held: boolean;
	memo: unknown;
	verdict: string | null;
	rating: string | null;
	/** The short written take (content-v2 field `brief`). */
	brief: string | null;
	/** Units in the development, when the source states it (content-v2 `total_units`). */
	totalUnits: number | null;
	/** Observed asking prices over time (content-v2 `price_history`), when the pipeline wrote it. */
	priceHistory: PriceHistory | null;
	/** Data-confidence fact (`confidence`), null until the source sends one. */
	confidence: ListingConfidence | null;
	/** Sales-progress fact (`sales_progress`), null until the source sends one. */
	salesProgress: ListingSalesProgress | null;
	/** Price-position fact (`price_position`), null until the source sends one. */
	pricePosition: ListingPricePosition | null;
	updatedAt: string | null;
	/** The per-listing POI metrics, when the pipeline has written them. */
	pois: ListingPois | null;
	/** Whether this row is the requested locale's own translation. */
	translated: boolean;
};

export type PlaceFacts = {
	town: string;
	town_slug: string;
	listings: number;
	priced: number;
	price_from_usd?: {
		min?: number;
		median?: number;
		p25?: number;
		p75?: number;
		n?: number;
		missing?: number;
		missing_reasons?: Record<string, number>;
		fx_as_of?: string;
		source_currency_mix?: Record<string, number>;
	} | null;
	price_per_sqm_usd?: {
		indicative?: boolean;
		median?: number | null;
		n?: number;
		by_typology?: Record<string, { median?: number | null; n?: number }>;
		source_freshness?: Record<string, number>;
		fx_as_of?: string;
	} | null;
	delivery_mix?: Record<string, number> | null;
	freshness?: Record<string, number> | null;
	price_change?: {
		median_change_pct_usd?: number | null;
		up?: number;
		down?: number;
		n?: number;
		with_history?: number;
		missing?: number;
	} | null;
	new_this_week?: string[];
	changed_this_week?: string[];
	bounds?: { lat_min: number; lat_max: number; lng_min: number; lng_max: number; n?: number } | null;
	centroid?: { lat: number; lng: number } | null;
	as_of?: string;
	version?: string;
};

export type Place = {
	slug: string;
	title: string;
	summary: string | null;
	townSlug: string;
	placeId: string | null;
	facts: PlaceFacts | null;
	cover: Media | null;
	translated: boolean;
};

export type SignalDelta = {
	field?: string;
	label_en?: string;
	label_es?: string;
	before?: number | null;
	after?: number | null;
	unit?: string | null;
	change_pct?: number | null;
};

export type Signal = {
	slug: string;
	sourceId: string;
	headline: string;
	category: string;
	townSlug: string | null;
	listingSourceId: string | null;
	at: string | null;
	deltas: SignalDelta[];
	translated: boolean;
};

export type Fx = {
	base: string;
	rates: Record<string, number>;
	asOf: string;
	/** The rate is younger than 48 hours and not flagged stale by the pipeline. */
	fresh: boolean;
	source: string | null;
	series: Record<string, [string, number][]>;
	change: Record<string, Record<string, number | null>>;
};

export type PoiLayer = {
	version: string;
	town: string;
	town_slug: string;
	as_of: string;
	attribution: string;
	categories: string[];
	bbox: { south: number; north: number; west: number; east: number };
	points: [number, number, number, number, string][];
};

export type Dataset = { slug: string; title: string; asOf: string | null; data: Record<string, unknown> };

export const FX_MAX_AGE_MS = 48 * 60 * 60 * 1000;
export const M2_TO_FT2 = 10.7639;

/** A timestamp as the pipeline writes it (some without a zone) read as UTC. */
export function instant(value: string | null | undefined): number | null {
	if (!value) return null;
	const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/.test(value);
	const parsed = Date.parse(hasZone ? value : `${value}Z`);
	return Number.isFinite(parsed) ? parsed : null;
}

export function number(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function text(value: unknown): string | null {
	return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function list(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim() !== "") : [];
}

/**
 * A media object the front can address: a direct `src`, or the `meta.storageKey` the engine writes
 * into every local image at write time (the media route is /_emdash/api/media/file/<storageKey>).
 * A bare id is not an address (`/file/<id>` is a 404), so an image with neither is no image: a
 * gallery entry without one is skipped and the listing falls back to the no-photos state.
 */
export function usableImage(media: Media | null | undefined): media is Media {
	return Boolean(media && (media.src || media.meta?.storageKey));
}

export function freshnessOf(value: unknown): Freshness {
	return value === "fresh" || value === "stale" || value === "expired" ? value : "unknown";
}

function normalizePriceHistory(value: unknown): PriceHistory | null {
	if (!value || typeof value !== "object") return null;
	// Contract shape: an oldest-first array of `{ date, price, priceMax|null, currency }`.
	// Legacy rows keep the wrapper object shape below byte-for-byte.
	if (Array.isArray(value)) {
		const deduped = new Map<string, { date: string; ms: number; currency: string; priceMin: number; priceMax: number | null }>();
		for (const row of value as Record<string, unknown>[]) {
			if (!row || typeof row !== "object") continue;
			const date = text(row.date);
			const ms = date ? instant(date) : null;
			const currency = text(row.currency);
			const priceMin = number(row.price);
			if (!date || ms === null || !currency || priceMin === null) continue;
			const priceMax = number(row.priceMax);
			// Dedupe per (date, currency), keeping the last row supplied.
			deduped.set(`${date}\u0000${currency.toUpperCase()}`, { date, ms, currency, priceMin, priceMax });
		}
		const sorted = [...deduped.values()].sort((a, b) => a.ms - b.ms);
		if (!sorted.length) return null;
		const history: PriceHistoryPoint[] = sorted.map((row) => ({
			date: row.date,
			currency: row.currency,
			priceMin: row.priceMin,
			priceMax: row.priceMax,
			range: null,
		}));
		const first = history[0]!;
		const last = history[history.length - 1]!;
		const sameCurrency = first.currency!.toUpperCase() === last.currency!.toUpperCase();
		const canMeasure = history.length >= 2 && sameCurrency && first.priceMin !== null && last.priceMin !== null && first.priceMin !== 0;
		const changePct = canMeasure ? ((last.priceMin! - first.priceMin!) / first.priceMin!) * 100 : null;
		return {
			points: history.length,
			firstAt: first.date,
			lastAt: last.date,
			changePct,
			clear: changePct !== null,
			history,
		};
	}
	const raw = value as Record<string, unknown>;
	const rows = Array.isArray(raw.history) ? (raw.history as Record<string, unknown>[]) : [];
	const history = rows
		.map((row) => ({
			date: text(row.date) ?? text(row.sheet_date),
			currency: text(row.currency),
			priceMin: number(row.price_min),
			range: text(row.price_range),
		}))
		.filter((row) => row.date && (row.priceMin !== null || row.range));
	if (!history.length) return null;
	return {
		points: number(raw.points) ?? history.length,
		firstAt: text(raw.first_at),
		lastAt: text(raw.last_at),
		changePct: number(raw.change_pct),
		clear: raw.clear_change === true,
		history,
	};
}

/**
 * Canonical neighbourhood display names keyed by the normalised `neighbourhood_slug` the
 * ingestion contract writes. A slug that is not in this map is unknown: the row keeps its
 * `neighbourhoodSlug` but shows no neighbourhood rather than printing the raw slug.
 */
const NEIGHBOURHOOD_SLUGS: Record<string, string> = {
	"aldea-zama": "Aldea Zama",
	"region-15": "Región 15",
	"region-10": "Región 10",
	"region-8": "Región 8",
	"region-7": "Región 7",
	"region-11": "Región 11",
	"region-12": "Región 12",
	"la-veleta": "La Veleta",
	"holistika": "Holistika",
	"el-mirador": "El Mirador",
	"mirador": "Mirador",
	"selva-zama": "Selva Zamá",
	"tankah-bay": "Tankah Bay",
	"tankah": "Tankah",
	"downtown-tulum": "Downtown Tulum",
	"riviera-tulum-residential": "Riviera Tulum Residential",
	"tulum-district": "Tulum District",
	"centro": "Centro",
	"corasol": "Corasol",
	"playacar": "Playacar",
	"puerto-morelos-downtown": "Puerto Morelos Downtown",
	"punta-esmeralda": "Punta Esmeralda",
	"zona-diamante": "Zona Diamante",
	"zona-esmeralda": "Zona Esmeralda",
	"la-isla-district": "La Isla District",
	"centro-holbox": "Centro Holbox",
	"centro-urbano": "Centro Urbano",
	"bahia-soliman": "Bahía Soliman",
	"puerto-cancun": "Puerto Cancún",
	"gonzalo-guerrero": "Gonzalo Guerrero",
	"col-gonzalo-guerrero": "Col. Gonzalo Guerrero",
	"col-zalzi-ha": "Col. Zalzi-ha",
	"zazil-ha": "Zazil-ha",
	"colonia-ejidal": "Colonia Ejidal",
	"flamingos": "Flamingos",
	"tohoku": "Tohoku",
	"5a-avenida": "5a Avenida",
	"5ta-avenida": "5ta Avenida",
	"5th-avenue": "5th Avenue",
};

const SLUG_LIKE_NAME = /^[a-z0-9]+(?:[-_][a-z0-9]+)+$/;

function normalizeNeighbourhood(raw: Record<string, unknown>): string | null {
	const slug = text(raw.neighbourhood_slug);
	if (slug) return NEIGHBOURHOOD_SLUGS[slug.toLowerCase()] ?? null;
	const name = text(raw.neighbourhood);
	if (!name) return null;
	const alias = NEIGHBOURHOOD_SLUGS[name.toLowerCase()];
	if (alias) return alias;
	// A raw slug-like name that is not canonical is never shown; human display names stay.
	return SLUG_LIKE_NAME.test(name) ? null : name;
}

const MARKETING_CATEGORIES = new Set(["showroom", "render", "interior", "exterior", "amenity"]);
const COVER_CATEGORIES = new Set(["showroom", "render", "exterior"]);
/** Fields of the ingested-row marker: source non-empty after trim plus non-null source_id. */
export const CONTRACT_MARKER_FIELDS = ["source", "source_id"] as const;

/** True for a row written through the step-11 ingest writer (legacy rows have source null). */
export function isContractListingRow(raw: Record<string, unknown>): boolean {
	const source = raw[CONTRACT_MARKER_FIELDS[0]];
	const sourceId = raw[CONTRACT_MARKER_FIELDS[1]];
	return typeof source === "string" && source.trim().length > 0 && sourceId !== null && sourceId !== undefined;
}

function flag(value: unknown): boolean {
	return value === true || value === 1 || value === "1" || value === "true";
}

/** True when a published row is a withdrawal tombstone (D1 booleans may arrive as 0/1). */
export function isWithdrawnRow(raw: Record<string, unknown>): boolean {
	return flag(raw.withdrawn);
}

function parsedJson(value: unknown): unknown {
	if (typeof value !== "string") return value;
	try {
		return JSON.parse(value);
	} catch {
		return null;
	}
}

/** A calendar date (YYYY-MM-DD) for activity fields: full instants are reduced to their UTC date. */
export function datePart(value: string | null | undefined): string | null {
	const raw = text(value);
	if (!raw) return null;
	if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
	const stamp = instant(raw);
	return stamp === null ? null : new Date(stamp).toISOString().slice(0, 10);
}

/** A field stored per locale as a scalar, or as an {en, es} pair: pick only the requested locale. */
function localizedText(value: unknown, locale: Locale, ownRow = true): string | null {
	if (typeof value === "string") return ownRow ? text(value) : null;
	if (value && typeof value === "object" && !Array.isArray(value)) {
		return text((value as Record<string, unknown>)[locale]);
	}
	return null;
}

/** Step-11 freshness thresholds (evidence age), matching the source freshness rule. */
export const FRESH_DAYS = 90;
export const STALE_DAYS = 365;

export function freshnessFromActivity(value: string | null, now = Date.now()): Freshness {
	const stamp = instant(value);
	if (stamp === null) return "expired";
	const ageDays = (now - stamp) / 86_400_000;
	if (ageDays <= FRESH_DAYS) return "fresh";
	if (ageDays <= STALE_DAYS) return "stale";
	return "expired";
}

function normalizeLocationPrecision(value: unknown): LocationPrecision | null {
	return value === "place" || value === "exact" || value === "none" ? value : null;
}

function normalizeAvailability(value: unknown): ListingAvailability | null {
	return value === "available" || value === "sold_out" || value === "delivered" ? value : null;
}

function normalizeUnitAvailability(value: unknown): UnitAvailability | null {
	return value === "available" || value === "reserved" || value === "sold" ? value : null;
}

function normalizeUnitInventory(value: unknown): UnitInventoryEntry[] | null {
	const raw = parsedJson(value);
	if (!Array.isArray(raw)) return null;
	const rows = raw
		.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object" && !Array.isArray(entry))
		.map((entry) => ({
			unitType: text(entry.unitType ?? entry.unit_type),
			bedrooms: number(entry.bedrooms),
			bathrooms: number(entry.bathrooms),
			sizeM2: number(entry.sizeM2 ?? entry.size_m2),
			price: number(entry.price),
			currency: text(entry.currency),
			sheetDate: text(entry.sheetDate ?? entry.sheet_date),
			sheetDateBasis: text(entry.sheetDateBasis ?? entry.sheet_date_basis),
			availability: normalizeUnitAvailability(entry.availability),
		}))
		.filter((entry) => Object.values(entry).some((v) => v !== null));
	return rows.length ? rows : null;
}

function normalizeConfidence(value: unknown): ListingConfidence | null {
	const raw = parsedJson(value);
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const entry = raw as Record<string, unknown>;
	const level = entry.level;
	if (level !== "high" && level !== "medium" && level !== "low") return null;
	return {
		level,
		reasons: list(entry.reasons).map((item) => item.trim()).filter(Boolean),
		reasonsEs: list(entry.reasonsEs ?? entry.reasons_es).map((item) => item.trim()).filter(Boolean),
		sourcesNewest: text(entry.sourcesNewest ?? entry.sources_newest),
	};
}

function normalizeSalesProgressChange(value: unknown): SalesProgressChange | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const entry = value as Record<string, unknown>;
	const fromShare = number(entry.fromShare ?? entry.from_share);
	const soldDelta = number(entry.soldDelta ?? entry.sold_delta);
	const shareDeltaPts = number(entry.shareDeltaPts ?? entry.share_delta_pts);
	const months = number(entry.months);
	if (fromShare === null || fromShare < 0 || fromShare > 1) return null;
	if (soldDelta === null || !Number.isInteger(soldDelta)) return null;
	if (shareDeltaPts === null) return null;
	if (months === null || months <= 0) return null;
	return { fromShare, soldDelta, shareDeltaPts, months };
}

function normalizeSalesProgress(value: unknown): ListingSalesProgress | null {
	const raw = parsedJson(value);
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const entry = raw as Record<string, unknown>;
	const soldShare = number(entry.soldShare ?? entry.sold_share);
	const unitsPrinted = number(entry.unitsPrinted ?? entry.units_printed);
	const sold = number(entry.sold);
	const asOf = text(entry.asOf ?? entry.as_of);
	if (soldShare === null || soldShare < 0 || soldShare > 1) return null;
	if (unitsPrinted === null || !Number.isInteger(unitsPrinted) || unitsPrinted < 0) return null;
	if (sold === null || !Number.isInteger(sold) || sold < 0 || sold > unitsPrinted) return null;
	if (!asOf) return null;
	// `change` is required on the wire (object or null); an invalid object is treated as no
	// measurable change rather than inventing numbers, and its reason stays available only when null.
	const change = normalizeSalesProgressChange(entry.change);
	return {
		soldShare,
		unitsPrinted,
		sold,
		asOf,
		stale: flag(entry.stale),
		change,
		changeNullReason: change ? null : text(entry.changeNullReason ?? entry.change_null_reason),
	};
}

function normalizePricePositionEntry(value: unknown): PricePositionType | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const entry = value as Record<string, unknown>;
	const amount = number(entry.value);
	const currency = text(entry.currency);
	const townMedian = number(entry.townMedian ?? entry.town_median);
	const ratio = number(entry.ratio);
	const cohortSize = number(entry.cohortSize ?? entry.cohort_size);
	if (amount === null || amount <= 0) return null;
	if (!currency) return null;
	if (townMedian === null || townMedian <= 0) return null;
	if (ratio === null) return null;
	if (cohortSize === null || !Number.isInteger(cohortSize) || cohortSize < 0) return null;
	if (typeof entry.indicative !== "boolean") return null;
	return {
		value: amount,
		currency,
		statedValue: number(entry.statedValue ?? entry.stated_value),
		statedCurrency: text(entry.statedCurrency ?? entry.stated_currency),
		rateAsOf: text(entry.rateAsOf ?? entry.rate_as_of),
		townMedian,
		ratio,
		cohortSize,
		indicative: entry.indicative,
	};
}

function normalizePricePosition(value: unknown): ListingPricePosition | null {
	const raw = parsedJson(value);
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const typesRaw = (raw as Record<string, unknown>).types;
	if (!typesRaw || typeof typesRaw !== "object" || Array.isArray(typesRaw)) return null;
	const types: Record<string, PricePositionType> = {};
	for (const [key, item] of Object.entries(typesRaw as Record<string, unknown>)) {
		const unitType = key.trim();
		if (!unitType) continue;
		const entry = normalizePricePositionEntry(item);
		if (entry) types[unitType] = entry;
	}
	return Object.keys(types).length ? { types } : null;
}

function normalizeGallery(raw: unknown): Media[] {
	if (!Array.isArray(raw)) return [];
	const out: Media[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object") continue;
		const entry = item as Record<string, unknown>;
		const imageRaw = entry.image;
		if (!imageRaw || typeof imageRaw !== "object") continue;
		const structured = Object.prototype.hasOwnProperty.call(entry, "category") || Object.prototype.hasOwnProperty.call(entry, "content_hash") || Object.prototype.hasOwnProperty.call(entry, "alt");
		const category = text(entry.category)?.toLowerCase() ?? null;
		// Step-11 gallery only lists marketing media; floor plans and construction never enter it.
		if (category && !MARKETING_CATEGORIES.has(category)) continue;
		if (entry.is_real_estate === false || entry.is_real_estate === 0) continue;
		const image = { ...(imageRaw as Media) };
		if (structured) {
			// Stored step-11 media is the site's own R2 copy (meta.storageKey); never keep a source
			// URL that would make resolveMedia hotlink the origin instead of using /_emdash or /_image.
			if (image.meta?.storageKey) delete image.src;
			else if (!(typeof image.src === "string" && image.src.startsWith("/"))) continue;
			image.alt = text(entry.alt) ?? undefined;
			image.caption = text(entry.caption) ?? undefined;
		} else {
			image.alt = text(entry.alt) ?? text(image.alt) ?? undefined;
			image.caption = text(entry.caption) ?? text(image.caption) ?? undefined;
		}
		image.width = number(entry.width) ?? image.width;
		image.height = number(entry.height) ?? image.height;
		if (category) image.category = category;
		image.role = text(entry.role) ?? text(image.role) ?? null;
		const focalX = number(entry.focalX ?? entry.focal_x ?? image.focalX ?? image.focal_x);
		const focalY = number(entry.focalY ?? entry.focal_y ?? image.focalY ?? image.focal_y);
		if (focalX !== null && focalY !== null && focalX >= 0 && focalX <= 1 && focalY >= 0 && focalY <= 1) {
			image.focalX = focalX;
			image.focalY = focalY;
		}
		image.capturedAt = text(entry.captured_at);
		image.capturedAtBasis = text(entry.captured_at_basis);
		image.contentHash = text(entry.content_hash);
		image.isRealEstate = typeof entry.is_real_estate === "boolean" ? entry.is_real_estate : entry.is_real_estate === 1 ? true : entry.is_real_estate === 0 ? false : null;
		image.score = number(entry.score);
		image.rank = number(entry.rank);
		image.sourcePage = text(entry.source_page);
		image.usageProvenance = parsedJson(entry.usage_provenance);
		if (!usableImage(image)) continue;
		out.push(image);
	}
	return out;
}

function normalizeCoverMeta(raw: unknown): CoverMeta | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const meta = raw as Record<string, unknown>;
	const altRaw = meta.alt && typeof meta.alt === "object" && !Array.isArray(meta.alt) ? (meta.alt as Record<string, unknown>) : null;
	const captionRaw = meta.caption && typeof meta.caption === "object" && !Array.isArray(meta.caption) ? (meta.caption as Record<string, unknown>) : null;
	return {
		sourcePage: text(meta.source_page),
		capturedAt: text(meta.captured_at),
		capturedAtBasis: text(meta.captured_at_basis),
		usageProvenance: parsedJson(meta.usage_provenance),
		contentHash: text(meta.content_hash),
		width: number(meta.width),
		height: number(meta.height),
		alt: altRaw ? { en: text(altRaw.en), es: text(altRaw.es) } : null,
		caption: captionRaw ? { en: text(captionRaw.en), es: text(captionRaw.es) } : null,
		category: text(meta.category)?.toLowerCase() ?? null,
		role: text(meta.role)?.toLowerCase() ?? null,
		focalX: number(meta.focalX ?? meta.focal_x),
		focalY: number(meta.focalY ?? meta.focal_y),
		isRealEstate: typeof meta.is_real_estate === "boolean" ? meta.is_real_estate : meta.is_real_estate === 1 ? true : meta.is_real_estate === 0 ? false : null,
		score: number(meta.score),
		rank: number(meta.rank),
	};
}

function normalizeCover(raw: Record<string, unknown>, locale: Locale, gallery: Media[], strict = false): { cover: Media | null; coverMeta: CoverMeta | null } {
	const rawCover = raw.cover;
	if (!rawCover || typeof rawCover !== "object") return { cover: null, coverMeta: normalizeCoverMeta(raw.cover_meta) };
	const image: Media = { ...(rawCover as Media) };
	const coverMeta = normalizeCoverMeta(raw.cover_meta);
	// Step-11 covers are the site's own R2 media (storageKey or a local path), never a source hotlink.
	if (strict || coverMeta) {
		if (image.meta?.storageKey) delete image.src;
		else if (!(typeof image.src === "string" && image.src.startsWith("/"))) return { cover: null, coverMeta };
	}
	if (coverMeta) {
		if (coverMeta.category && !COVER_CATEGORIES.has(coverMeta.category)) return { cover: null, coverMeta };
		if (coverMeta.isRealEstate === false) return { cover: null, coverMeta };
		// The raw cover image carries one shared alt/caption (usually English) on both locale
		// rows; contract copy comes only from cover_meta.alt and the localized gallery entry.
		// A null Spanish value stays null and never falls back to the shared English string.
		image.alt = coverMeta.alt ? coverMeta.alt[locale] ?? undefined : undefined;
		const match = coverMeta.contentHash ? gallery.find((media) => media.contentHash === coverMeta.contentHash) : null;
		// Per-locale caption comes from cover_meta.caption when present (null stays null);
		// older contract rows without it use the matching localized gallery entry.
		image.caption = coverMeta.caption ? coverMeta.caption[locale] ?? undefined : match?.caption ?? undefined;
		image.focalX = image.focalX ?? number(rawCover.focalX ?? (rawCover as Record<string, unknown>).focal_x) ?? null;
		image.focalY = image.focalY ?? number(rawCover.focalY ?? (rawCover as Record<string, unknown>).focal_y) ?? null;
		if (coverMeta.width !== null && image.width === undefined) image.width = coverMeta.width;
		if (coverMeta.height !== null && image.height === undefined) image.height = coverMeta.height;
		image.category = coverMeta.category ?? image.category ?? null;
		image.role = coverMeta.role ?? image.role ?? null;
		if (coverMeta.focalX !== null && coverMeta.focalY !== null) {
			image.focalX = coverMeta.focalX;
			image.focalY = coverMeta.focalY;
		}
		image.capturedAt = coverMeta.capturedAt;
		image.capturedAtBasis = coverMeta.capturedAtBasis;
		image.contentHash = coverMeta.contentHash;
		image.isRealEstate = coverMeta.isRealEstate;
		image.sourcePage = coverMeta.sourcePage;
		image.usageProvenance = coverMeta.usageProvenance;
	}
	if (!coverMeta) {
		image.category = text(rawCover.category)?.toLowerCase() ?? image.category ?? null;
		image.role = text(rawCover.role)?.toLowerCase() ?? image.role ?? null;
		const focalX = number(rawCover.focalX ?? (rawCover as Record<string, unknown>).focal_x);
		const focalY = number(rawCover.focalY ?? (rawCover as Record<string, unknown>).focal_y);
		if (focalX !== null && focalY !== null && focalX >= 0 && focalX <= 1 && focalY >= 0 && focalY <= 1) {
			image.focalX = focalX;
			image.focalY = focalY;
		}
	}
	return { cover: usableImage(image) ? image : null, coverMeta };
}

function constructionImage(entry: Record<string, unknown>): Media {
	const storageKey = text(entry.storageKey ?? entry.storage_key) ?? text((entry.image as Record<string, unknown> | undefined)?.meta && ((entry.image as Record<string, unknown>).meta as Record<string, unknown>).storageKey);
	const image = entry.image && typeof entry.image === "object" ? { ...(entry.image as Media) } : ({} as Media);
	if (storageKey) {
		image.meta = { ...(image.meta ?? {}), storageKey };
		delete image.src;
	}
	if (!image.id) image.id = text(entry.mediaId ?? entry.media_id) ?? undefined;
	if (!image.provider) image.provider = storageKey ? "local" : undefined;
	if (image.width === undefined) image.width = number(entry.width) ?? undefined;
	if (image.height === undefined) image.height = number(entry.height) ?? undefined;
	return image;
}

function normalizeConstruction(raw: Record<string, unknown>, locale: Locale, ownRow: boolean): ConstructionEntry[] {
	if (Array.isArray(raw.construction_updates)) {
		return (raw.construction_updates as Record<string, unknown>[])
			.filter((entry) => entry && typeof entry === "object")
			.filter((entry) => !text(entry.category) || text(entry.category)!.toLowerCase() === "construction")
			.map((entry, index) => {
				const image = constructionImage(entry);
				return {
					date: text(entry.captured_at) ?? text(entry.date) ?? "",
					caption: localizedText(entry.caption, locale, ownRow),
					alt: localizedText(entry.alt, locale, ownRow),
					image,
					capturedAt: text(entry.captured_at) ?? text(entry.date),
					basis: text(entry.captured_at_basis),
					order: number(entry.order) ?? index,
					sourcePage: text(entry.source_page),
					usageProvenance: parsedJson(entry.usage_provenance),
				};
			})
			.filter((entry) => entry.capturedAt || entry.caption || entry.alt || usableImage(entry.image) || entry.date)
			.sort((a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER))
			.slice(0, 24);
	}
	return Array.isArray(raw.construction)
		? (raw.construction as { date?: string; caption?: string; image?: Media }[])
				.filter((item) => text(item.caption) || text(item.date))
				.slice(0, 24)
				.map((item) => ({
					date: text(item.date) ?? "",
					caption: text(item.caption) ?? null,
					alt: null,
					image: (item.image ?? {}) as Media,
					capturedAt: text(item.date),
					basis: null,
					order: null,
					sourcePage: null,
					usageProvenance: null,
				}))
		: [];
}

function contractLastActivity(raw: Record<string, unknown>, priceSheetDateMax: string | null, construction: ConstructionEntry[]): string | null {
	const candidates: { date: string; ms: number }[] = [];
	const push = (value: string | null | undefined) => {
		// Activity is a calendar date: date-only and full timestamp inputs both reduce to YYYY-MM-DD.
		const date = datePart(value);
		if (!date) return;
		const ms = Date.parse(`${date}T00:00:00Z`);
		if (Number.isFinite(ms)) candidates.push({ date, ms });
	};
	if (Object.prototype.hasOwnProperty.call(raw, "last_activity_at")) push(text(raw.last_activity_at));
	push(priceSheetDateMax);
	for (const entry of construction) {
		// Only camera / source_modified evidence advances freshness; first_seen is "received"
		// and updated_from_source_at is never activity.
		if (entry.basis !== "camera" && entry.basis !== "source_modified") continue;
		push(entry.capturedAt ?? entry.date);
	}
	if (!candidates.length) return null;
	candidates.sort((a, b) => a.ms - b.ms);
	return candidates[candidates.length - 1]!.date;
}

export function normalizeListing(raw: Record<string, unknown>, slug: string, translated: boolean, locale: Locale = "en", now = Date.now()): Listing {
	const contract = isContractListingRow(raw);
	const price = number(raw.price_from);
	const gallery = normalizeGallery(raw.gallery);
	const construction = normalizeConstruction(raw, locale, translated);
	const { cover, coverMeta } = normalizeCover(raw, locale, gallery, contract);
	const legacySheetDate = text(raw.price_sheet_date);
	// Step-11 rows read price_sheet_date_min/max (+ basis); the deprecated price_sheet_date is
	// only a legacy reader fallback, never preferred on a contract row.
	const priceSheetDateMax = text(raw.price_sheet_date_max) ?? (contract ? null : legacySheetDate);
	const priceSheetDateMin = text(raw.price_sheet_date_min) ?? (contract ? null : priceSheetDateMax);
	const priceSheetDate = priceSheetDateMax ?? text(raw.price_sheet_date_min) ?? (contract ? null : legacySheetDate);
	const lastActivityAt = contract ? contractLastActivity(raw, priceSheetDateMax, construction) : text(raw.last_activity_at);
	const derivedFreshness: Freshness = contract && !text(raw.freshness)
		? freshnessFromActivity(lastActivityAt ?? priceSheetDateMax, now)
		: freshnessOf(raw.freshness);
	const state: Freshness = price === null ? "unknown" : derivedFreshness;
	const perSqm = raw.price_per_sqm as { indicative?: boolean; currency?: string; values?: Record<string, number> } | null | undefined;
	const locationPrecision = normalizeLocationPrecision(raw.location_precision);
	let lat = number(raw.lat);
	let lng = number(raw.lng);
	if (contract && (locationPrecision === null || locationPrecision === "none" || lat === null || lng === null)) {
		lat = null;
		lng = null;
	}
	const withdrawn = flag(raw.withdrawn);
	const held = contract && !withdrawn && !usableImage(cover);
	return {
		slug,
		sourceId: text(raw.source_id) ?? slug,
			source: text(raw.source),
		title: text(raw.title) ?? slug,
		summary: text(raw.summary),
		town: text(raw.town) ?? text(raw.town_slug) ?? "",
		townSlug: text(raw.town_slug) ?? "",
		placeId: text(raw.place_id) ?? text(raw.placeId),
		neighbourhood: normalizeNeighbourhood(raw),
		neighbourhoodSlug: text(raw.neighbourhood_slug),
		lat,
		lng,
		locationPrecision,
		priceFrom: price,
		priceTo: number(raw.price_to),
		currency: text(raw.currency),
		priceSheetDate,
		priceSheetDateMin,
		priceSheetDateMax,
		priceDateBasis: text(raw.price_date_basis),
		unitInventory: normalizeUnitInventory(raw.unit_inventory),
		sizeMin: number(raw.size_m2_min),
		sizeMax: number(raw.size_m2_max),
		bedsMin: number(raw.bedrooms_min),
		bedsMax: number(raw.bedrooms_max),
		bathrooms: number(raw.bathrooms),
		lotMin: number(raw.lot_area_m2_min),
		lotMax: number(raw.lot_area_m2_max),
		financingPlan: text(raw.financing_plan),
		unitTypes: text(raw.unit_types),
		types: list(raw.property_types),
		delivery: text(raw.delivery_status),
		deliveryDate: text(raw.delivery_date),
		developer: text(raw.developer),
		availability: normalizeAvailability(raw.availability),
		withdrawn,
		withdrawnAt: text(raw.withdrawn_at),
		replacementSourceId: text(raw.replacement_source_id),
		notices: list(parsedJson(raw.notices)),
		freshness: state,
		freshnessAsOf: text(raw.freshness_as_of) ?? lastActivityAt ?? priceSheetDateMax,
		lastActivityAt,
		pricePerSqm: perSqm ? { indicative: perSqm.indicative !== false, currency: text(perSqm.currency), values: perSqm.values ?? {} } : null,
		amenities: list(raw.amenities),
		gallery,
		construction,
		cover,
		coverMeta,
		held,
		memo: raw.memo ?? null,
		verdict: text(raw.verdict),
		rating: text(raw.rating),
		brief: text(raw.brief),
		totalUnits: number(raw.total_units),
		priceHistory: normalizePriceHistory(raw.price_history),
		confidence: normalizeConfidence(raw.confidence),
		salesProgress: normalizeSalesProgress(raw.sales_progress ?? raw.salesProgress),
		pricePosition: normalizePricePosition(raw.price_position ?? raw.pricePosition),
		updatedAt: text(raw.updated_from_source_at),
		pois: (raw.pois as ListingPois | null | undefined) ?? null,
		translated,
	};
}

export function normalizePlace(raw: Record<string, unknown>, slug: string, translated: boolean): Place {
	return {
		slug,
		title: text(raw.title) ?? slug,
		summary: text(raw.summary),
		townSlug: text(raw.town_slug) ?? slug,
		placeId: text(raw.place_id) ?? text(raw.placeId),
		facts: (raw.facts as PlaceFacts | null | undefined) ?? null,
		cover: (raw.cover as Media | null | undefined) ?? null,
		translated,
	};
}

export function normalizeSignal(raw: Record<string, unknown>, slug: string, translated: boolean): Signal {
	return {
		slug,
		sourceId: text(raw.source_id) ?? slug,
		headline: text(raw.headline) ?? "",
		category: text(raw.category) ?? "update",
		townSlug: text(raw.town_slug),
		listingSourceId: text(raw.listing_source_id),
		at: text(raw.at),
		deltas: Array.isArray(raw.deltas) ? (raw.deltas as SignalDelta[]) : [],
		translated,
	};
}

export function fxOf(dataset: Dataset | null | undefined, now = Date.now()): Fx | null {
	if (!dataset) return null;
	const data = dataset.data as {
		base?: string;
		rates?: Record<string, number>;
		as_of?: string;
		source?: string | null;
		stale?: boolean;
		series?: Record<string, [string, number][]>;
		change?: Record<string, Record<string, number | null>>;
	};
	const asOf = text(data.as_of) ?? dataset.asOf;
	if (!asOf || !data.rates || !Object.keys(data.rates).length) return null;
	const stamp = instant(asOf);
	const fresh = data.stale !== true && stamp !== null && now - stamp <= FX_MAX_AGE_MS;
	return {
		base: text(data.base) ?? "USD",
		rates: data.rates,
		asOf,
		fresh,
		source: text(data.source),
		series: data.series ?? {},
		change: data.change ?? {},
	};
}

/** A rate is only used while it is fresh; an old one answers null and the caller shows source. */
export function convert(amount: number | null, from: string | null, to: string, fx: Fx | null): number | null {
	if (amount === null) return null;
	const source = (from ?? fx?.base ?? "USD").toUpperCase();
	const target = to.toUpperCase();
	// Reading an amount in its own currency is not a conversion and needs no rate.
	if (source === target) return amount;
	if (!fx || !fx.fresh) return null;
	const sourceRate = source === fx.base ? 1 : fx.rates[source];
	const targetRate = target === fx.base ? 1 : fx.rates[target];
	if (!sourceRate || !targetRate) return null;
	return (amount / sourceRate) * targetRate;
}

/** The currency a locale shows by default, and the one the cookie may switch to. */
export function currencyFor(units: Units): string {
	return units === "mxn" ? "MXN" : "USD";
}

/**
 * A USD figure from the pipeline (town medians, price per m²) in the reader's currency.
 * With no fresh rate it stays USD rather than being relabelled.
 */
export function displayUsd(value: number | null, units: Units, fx: Fx | null): { value: number | null; currency: string } {
	if (value === null) return { value: null, currency: currencyFor(units) };
	const target = currencyFor(units);
	const converted = convert(value, "USD", target, fx);
	return converted !== null ? { value: converted, currency: target } : { value, currency: "USD" };
}

export function defaultUnits(locale: Locale): Units {
	return locale === "es" ? "mxn" : "usd";
}

/**
 * Historical name kept for callers: every displayed price now carries its ISO code, so a
 * source-currency figure or a converted figure can never read as the wrong currency.
 */
export function formatMoneyHonest(amount: number, currency: string, target: string, locale: Locale): string {
	return formatMoney(amount, currency, locale);
}

export function formatMoney(amount: number, currency: string, locale: Locale): string {
	// Every displayed price carries its ISO code (USD / MXN) in both locales: a bare "$"
	// is ambiguous in a bilingual market with USD and MXN listings side by side.
	return `${String(currency || "USD").toUpperCase()} ${formatNumber(amount, locale)}`;
}

// Constructing an Intl formatter is expensive (ICU): a page that formats a few thousand
// distances spent half a minute doing it. One formatter per locale and precision, reused.
const numberFormats = new Map<string, Intl.NumberFormat>();

export function formatNumber(amount: number, locale: Locale, digits = 0): string {
	const key = `${locale}:${digits}`;
	let format = numberFormats.get(key);
	if (!format) {
		format = new Intl.NumberFormat(locale === "es" ? "es-MX" : "en-US", { maximumFractionDigits: digits, minimumFractionDigits: 0 });
		numberFormats.set(key, format);
	}
	return format.format(amount);
}

export function formatDate(value: string | null | undefined, locale: Locale): string {
	const stamp = instant(value);
	if (stamp === null) return "";
	// Contract calendar dates (YYYY-MM-DD) are dates, not instants: never shift them by the
	// server's local timezone (UTC-midnight in the Americas would otherwise show the day before).
	const dateOnly = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.trim());
	return new Intl.DateTimeFormat(locale === "es" ? "es-MX" : "en-GB", {
		day: "numeric",
		month: "short",
		year: "numeric",
		...(dateOnly ? { timeZone: "UTC" } : {}),
	}).format(new Date(stamp));
}

/** Confidence level badge label in the page locale. */
export function confidenceLabel(level: ConfidenceLevel, locale: Locale): string {
	if (locale === "es") return level === "high" ? "Confianza alta" : level === "medium" ? "Confianza media" : "Confianza baja";
	return level === "high" ? "High confidence" : level === "medium" ? "Medium confidence" : "Low confidence";
}

/** Confidence reasons in the page's own locale; ES never falls back to the English list. */
export function confidenceReasons(confidence: ListingConfidence, locale: Locale): string[] {
	return locale === "es" ? confidence.reasonsEs : confidence.reasons;
}

/** The newest source timestamp as a calendar date (UTC timestamp reduced to its UTC day). */
export function confidenceSourcesDate(confidence: ListingConfidence, locale: Locale): string | null {
	const day = datePart(confidence.sourcesNewest);
	if (!day) return null;
	const formatted = formatDate(day, locale);
	return formatted || null;
}

/** "X% sold (sold/unitsPrinted) · as of <asOf>". */
export function salesProgressLine(progress: ListingSalesProgress, locale: Locale): string {
	const es = locale === "es";
	const share = formatNumber(progress.soldShare * 100, locale, 1);
	const date = formatDate(progress.asOf, locale);
	return `${share}% ${es ? "vendido" : "sold"} (${progress.sold}/${progress.unitsPrinted}) · ${es ? "al" : "as of"} ${date}`;
}

/** The change line; only valid when the source fact has a non-null change object. */
export function salesProgressChangeLine(progress: ListingSalesProgress, locale: Locale): string | null {
	const change = progress.change;
	if (!change) return null;
	const es = locale === "es";
	const signed = (value: number, digits = 1) => `${value > 0 ? "+" : value < 0 ? "-" : ""}${formatNumber(Math.abs(value), locale, digits)}`;
	const from = formatNumber(change.fromShare * 100, locale, 1);
	const months = formatNumber(change.months, locale, 1);
	return es
		? `En ${months} ${change.months === 1 ? "mes" : "meses"}: ${signed(change.shareDeltaPts)} pts vendidos (${signed(change.soldDelta, 0)} unidades) desde ${from}% vendido`
		: `Over ${months} ${change.months === 1 ? "month" : "months"}: ${signed(change.shareDeltaPts)} pts sold (${signed(change.soldDelta, 0)} units) from ${from}% sold`;
}

/** "8% below <town> median USD 2,610, n=18" (localized; ratio-driven, exact cohort label). */
export function pricePositionLine(entry: PricePositionType, town: string, locale: Locale): string {
	const es = locale === "es";
	const pct = (entry.ratio - 1) * 100;
	const median = formatMoney(entry.townMedian, entry.currency, locale);
	let position: string;
	if (Math.abs(pct) <= 2) {
		position = es ? `en la mediana de ${town} ${median}` : `at ${town} median ${median}`;
	} else {
		const amount = formatNumber(Math.abs(pct), locale, 1);
		if (pct > 0) {
			position = es ? `${amount} % por encima de la mediana de ${town} ${median}` : `${amount}% above ${town} median ${median}`;
		} else {
			position = es ? `${amount} % por debajo de la mediana de ${town} ${median}` : `${amount}% below ${town} median ${median}`;
		}
	}
	return `${position}, n=${entry.cohortSize}`;
}

/** Human label for a source unit-type key ("1_bed" -> "1 bed"); unknown keys stay readable. */
export function pricePositionTypeLabel(unitType: string): string {
	return unitType.replace(/_+/g, " ").trim() || unitType;
}

/** The unit-type's published price per m² in its own currency. */
export function pricePositionValue(entry: PricePositionType, locale: Locale): string {
	return `${entry.currency} ${formatNumber(entry.value, locale, 2)}/m²`;
}

/** A USD-per-m² figure in the reader's unit: USD/ft², MXN/m² or MXN/ft². */
export function perAreaValue(usdPerM2: number | null, units: Units, fx: Fx | null): number | null {
	if (usdPerM2 === null) return null;
	const converted = displayUsd(usdPerM2, units, fx);
	if (converted.value === null) return null;
	return units === "usd" ? converted.value / M2_TO_FT2 : converted.value;
}

export function perAreaCurrency(usdPerM2: number | null, units: Units, fx: Fx | null): string {
	return displayUsd(usdPerM2, units, fx).currency;
}

export function perAreaLabel(units: Units, locale: Locale): string {
	if (units === "usd") return locale === "es" ? "Precio por ft²" : "Price per ft²";
	return locale === "es" ? "Precio por m²" : "Price per m²";
}

export function buyAreaNote(units: Units, locale: Locale): string {
	if (units === "usd") {
		return locale === "es" ? "Pies cuadrados al precio medio por ft² del destino." : "Square feet at the town's median price per ft².";
	}
	return locale === "es" ? "Metros cuadrados al precio medio por m² del destino." : "Square metres at the town's median price per m².";
}

/** CSS object-position for a media row's focal point (0..1); null means CSS centre. */
export function mediaFocalPosition(media: Media | null | undefined): string | null {
	if (!media || typeof media.focalX !== "number" || typeof media.focalY !== "number") return null;
	if (media.focalX < 0 || media.focalX > 1 || media.focalY < 0 || media.focalY > 1) return null;
	return `${Math.round(media.focalX * 100)}% ${Math.round(media.focalY * 100)}%`;
}

/**
 * A panorama only when the source's own metadata (explicit `role` or `category`, e.g. the
 * vision category) tags it as one. Caption/alt/filename matching and aspect-ratio backstops
 * are not allowed: a wide 16:9–3:1 render is a normal cover/photo with no such tag.
 */
export function isPanorama(media: Media | null | undefined): boolean {
	if (!media) return false;
	const tagOf = (value: unknown): string => (typeof value === "string" ? value.toLowerCase().replace(/[^a-z0-9]+/g, "") : "");
	const PANORAMA_TAG = /^(?:pano|panorama|panoramic|equirect|equirectangular|360|360panorama|vr360)(?:view|image|photo)?$/;
	return [tagOf(media.role), tagOf(media.category)].some((tag) => Boolean(tag) && PANORAMA_TAG.test(tag));
}

/** A listing page is thin when it has no usable non-panorama cover, no price, or no coordinates.
 * Thin pages stay reachable with an honest page, but are noindex and excluded from sitemaps. */
export function isThinListing(listing: Listing): boolean {
	return (
		!listing.cover ||
		!usableImage(listing.cover) ||
		isPanorama(listing.cover) ||
		listing.priceFrom === null ||
		listing.lat === null ||
		listing.lng === null
	);
}

/**
 * The cover and the gallery as one strip: panoramas removed, and a photo that appears twice
 * (the pipeline often writes the cover again as the first gallery row) kept once, cover first.
 */
export function listingPhotos(listing: Listing, limit = 8): Media[] {
	const seen = new Set<string>();
	const photos: Media[] = [];
	for (const media of [listing.cover, ...listing.gallery]) {
		if (!usableImage(media) || isPanorama(media)) continue;
		const keys = mediaKeys(media);
		if (keys.some((key) => seen.has(key))) continue;
		for (const key of keys) seen.add(key);
		photos.push(media);
		if (photos.length >= limit) break;
	}
	return photos;
}

/** Every identity a media row can be recognised by (id, storage key, file, url). */
function mediaKeys(media: Media): string[] {
	const keys = [media.id, media.meta?.storageKey, media.filename, media.src]
		.filter((value): value is string => typeof value === "string" && value.trim() !== "")
		.map((value) => value.trim());
	return [...new Set(keys)];
}

export type PerArea = {
	/** USD per m², for the town comparison. */
	usdPerM2: number;
	/** The source figure and its currency. */
	sourcePerM2: number;
	sourceCurrency: string;
	/** Where the per-m² came from: a median of the published typologies, or the entry pair. */
	basis: "typology" | "entry";
	comparisonPct: number | null;
};

/**
 * The band a published per-m² figure can plausibly sit in, per currency. A value outside it
 * is either a unit mistake or a terrace-sized pair, and is not used.
 */
const PER_M2_BAND: Record<string, [number, number]> = {
	USD: [200, 20_000],
	MXN: [5_000, 500_000],
	EUR: [200, 20_000],
	CAD: [200, 20_000],
};

/** A unit a listing must be at least this large to be priced per area from its entry pair. */
const MIN_PAIR_M2 = 20;

/**
 * Some sources write a per-m² figure in thousands (48 for MXN 48,000). Put the whole table
 * in full units or reject it: one value we cannot place makes the table unusable, because a
 * mixed table would median two different units.
 */
function fullUnits(values: number[], currency: string): number[] | null {
	const band = PER_M2_BAND[currency];
	if (!band) return null;
	const [low, high] = band;
	const out: number[] = [];
	for (const value of values) {
		if (value >= low && value <= high) out.push(value);
		else if (value * 1000 >= low && value * 1000 <= high) out.push(value * 1000);
		else return null;
	}
	return out.length ? out : null;
}

/**
 * A listing's price per m², always from one unit's price and that unit's size.
 *
 * First choice: the median of the published typology figures (each is that typology's price
 * per m²), in full units and in a currency we can name — the field's own, or the listing's
 * when the field says "unknown". Second: the entry price over the entry size, only when the
 * entry size is a real unit (>= 20 m², so a terrace is not read as an apartment) and the
 * result is within a factor of three of the town median (a whole-unit price paired with a
 * small size is otherwise suppressed). Never the first typology alone, never the minimum
 * price over the maximum size.
 */
export function listingPerArea(listing: Listing, townMedianUsd: number | null, fx: Fx | null): PerArea | null {
	const values = Object.values(listing.pricePerSqm?.values ?? {}).filter((value): value is number => typeof value === "number" && value > 0);
	const fieldCurrency = (listing.pricePerSqm?.currency ?? "").toUpperCase();
	const listingCurrency = (listing.currency ?? "").toUpperCase();
	// A named field currency is the source's statement; "unknown" may inherit the listing's.
	const tableCurrency = PER_M2_BAND[fieldCurrency] ? fieldCurrency : PER_M2_BAND[listingCurrency] ? listingCurrency : null;
	const table = tableCurrency ? fullUnits(values, tableCurrency) : null;

	let sourcePerM2: number | null = null;
	let sourceCurrency: string | null = null;
	let basis: "typology" | "entry" | null = null;

	if (table && tableCurrency) {
		sourcePerM2 = median(table);
		sourceCurrency = tableCurrency;
		basis = "typology";
	} else if (listing.priceFrom !== null && listing.sizeMin !== null && listing.sizeMin >= MIN_PAIR_M2 && PER_M2_BAND[listingCurrency]) {
		const entry = listing.priceFrom / listing.sizeMin;
		const rate = listingCurrency === "USD" ? 1 : (fx?.rates[listingCurrency] ?? NaN);
		const townSource = townMedianUsd !== null && Number.isFinite(rate) ? townMedianUsd * rate : null;
		const ratio = townSource ? entry / townSource : null;
		if (ratio === null || (ratio >= 0.33 && ratio <= 3)) {
			sourcePerM2 = entry;
			sourceCurrency = listingCurrency;
			basis = "entry";
		}
	}
	if (sourcePerM2 === null || sourceCurrency === null || basis === null) return null;
	// The USD figure is internal (for the town comparison); a quote still obeys the 48-hour rule.
	const rate = sourceCurrency === "USD" ? 1 : (fx?.rates[sourceCurrency] ?? NaN);
	if (!Number.isFinite(rate) || rate <= 0) return null;
	const usdPerM2 = sourcePerM2 / rate;
	const comparisonPct = townMedianUsd && townMedianUsd > 0 ? (usdPerM2 / townMedianUsd - 1) * 100 : null;
	return { usdPerM2, sourcePerM2, sourceCurrency, basis, comparisonPct };
}

export function formatArea(m2: number | null, units: Units, locale: Locale): string | null {
	if (m2 === null) return null;
	if (units === "usd") return `${formatNumber(m2 * M2_TO_FT2, locale)} ft²`;
	return `${formatNumber(m2, locale, 1)} m²`;
}

/** A published area range; one bound is still published as that bound, neither is omitted. */
export function formatAreaRange(min: number | null, max: number | null, units: Units, locale: Locale): string | null {
	const low = min ?? max;
	const high = max ?? min;
	if (low === null || high === null) return null;
	if (low === high) return formatArea(low, units, locale);
	const amount = (value: number) => formatNumber(units === "usd" ? value * M2_TO_FT2 : value, locale, units === "usd" ? 0 : 1);
	return `${amount(low)} – ${amount(high)} ${units === "usd" ? "ft²" : "m²"}`;
}

export type PriceState = "fresh" | "stale" | "expired" | "unknown";

export type PriceView = {
	state: PriceState;
	/** The converted display amount, or null when the state shows no price. */
	amount: number | null;
	currency: string | null;
	/** Formatted display amount (converted, or the source amount when no fresh rate). */
	display: string | null;
	converted: boolean;
	/** "from" for a range's lower bound. */
	from: boolean;
	/** Stale date, "status unknown", or the last-seen line. */
	secondary: string | null;
	/** Hover text: the canonical amount and the rate's date. */
	source: string | null;
};

export function priceView(listing: Listing, { units, fx, locale }: { units: Units; fx: Fx | null; locale: Locale }): PriceView {
	const target = currencyFor(units);
	const source = listing.currency;
	const amount = listing.priceFrom;
	// Source amounts carry their code: "MXN 3,071,326", never a bare "$3,071,326 MXN".
	const canonical = amount !== null && source ? `${source} ${formatNumber(amount, locale)}` : null;
	if (amount === null) {
		return {
			state: "unknown",
			amount: null,
			currency: null,
			display: null,
			converted: false,
			from: false,
			secondary: null,
			source: null,
		};
	}
	if (listing.freshness === "expired") {
		const seen = formatDate(listing.priceSheetDate ?? listing.freshnessAsOf, locale);
		return {
			state: "expired",
			amount: null,
			currency: null,
			display: null,
			converted: false,
			from: false,
			secondary: seen ? `${locale === "es" ? "Visto por última vez" : "Last seen"} ${canonical} · ${seen}` : canonical,
			source: canonical,
		};
	}
	const needsConversion = Boolean(source && source !== target);
	const convertedAmount = needsConversion ? convert(amount, source, target, fx) : amount;
	const shown = convertedAmount ?? amount;
	const shownCurrency = convertedAmount !== null ? target : (source ?? target);
	const sourceLine = canonical
		? convertedAmount !== null && needsConversion && fx
			? `${locale === "es" ? "Fuente" : "Source"} ${canonical} · FX ${formatDate(fx.asOf, locale)}`
			: needsConversion
				? `${locale === "es" ? "Fuente" : "Source"} ${canonical} · ${locale === "es" ? "moneda de origen" : "source currency"}`
				: `${locale === "es" ? "Fuente" : "Source"} ${canonical}`
		: null;
	const staleOn = listing.freshness === "stale" ? formatDate(listing.priceSheetDate ?? listing.freshnessAsOf, locale) : null;
	return {
		state: listing.freshness,
		amount: shown,
		currency: shownCurrency,
		display: formatMoneyHonest(shown, shownCurrency, target, locale),
		converted: needsConversion && convertedAmount !== null,
		from: listing.priceTo !== null && listing.priceTo !== amount,
		secondary: staleOn ? `${locale === "es" ? "Precio de lista" : "Price list"} ${staleOn}` : null,
		source: sourceLine,
	};
}

/**
 * The beam height: a relative visual, so it uses the latest rate whatever its age. A quoted
 * converted figure still obeys the 48-hour rule (priceView/convert); the beam is not a quote.
 */
export function beamPrice(listing: Listing, fx: Fx | null): number | null {
	if (listing.priceFrom === null) return null;
	if (listing.freshness === "expired" || listing.freshness === "unknown") return null;
	const currency = (listing.currency ?? "USD").toUpperCase();
	if (currency === "USD") return listing.priceFrom;
	const rate = fx?.rates?.[currency];
	return rate ? listing.priceFrom / rate : null;
}

export type MapPoint = {
	lng: number;
	lat: number;
	price: number | null;
	state: PriceState;
	slug: string;
	title: string;
	town: string;
	/** The catalogue's exact neighbourhood value, for scoping the source to one place. */
	neighbourhood: string | null;
	priceLabel: string;
	sourceLabel: string | null;
	coral: boolean;
};

export function mapPoints(
	listings: Listing[],
	{ units, fx, locale, highlight = null }: { units: Units; fx: Fx | null; locale: Locale; highlight?: string | null },
): MapPoint[] {
	const priced = listings
		.map((listing) => ({ listing, usd: beamPrice(listing, fx) }))
		.filter((row): row is { listing: Listing; usd: number } => row.usd !== null)
		.sort((a, b) => b.usd - a.usd);
	const top = priced.slice(0, Math.max(1, Math.round(priced.length * 0.1)));
	const coral = new Set(top.map((row) => row.listing.slug));
	// The page's own listing is coral whatever its rank: it is the subject, not a decile.
	if (highlight) coral.add(highlight);
	return listings
		.filter((listing) => listing.lat !== null && listing.lng !== null)
		.map((listing) => {
			const view = priceView(listing, { units, fx, locale });
			return {
				lng: listing.lng!,
				lat: listing.lat!,
				price: beamPrice(listing, fx),
				state: listing.freshness,
				slug: listing.slug,
				title: listing.title,
				town: listing.town,
				neighbourhood: listing.neighbourhood,
				priceLabel: view.display ?? (locale === "es" ? "Estado desconocido" : "Status unknown"),
				sourceLabel: view.source,
				coral: coral.has(listing.slug),
			};
		});
}

/**
 * Ask-price distribution for one town: fresh and stale only, in USD at the fresh rate.
 * One $1M outlier must not empty the chart, so the bars cover p5–p95 and the tails get
 * their own labelled bars ("< $x", "> $y") instead of being dropped.
 */
export function priceBins(listings: Listing[], fx: Fx | null, count = 12): {
	bins: { from: number; to: number; n: number }[];
	under: number;
	over: number;
	p5: number | null;
	p95: number | null;
	max: number;
	total: number;
} {
	// A distribution in one currency needs a current rate; without it the page says so.
	if (!fx?.fresh) return { bins: [], under: 0, over: 0, p5: null, p95: null, max: 0, total: 0 };
	const values = listings
		.filter((listing) => listing.freshness === "fresh" || listing.freshness === "stale")
		.map((listing) => convert(listing.priceFrom, listing.currency, "USD", fx))
		.filter((value): value is number => value !== null && value > 0)
		.sort((a, b) => a - b);
	if (!values.length) return { bins: [], under: 0, over: 0, p5: null, p95: null, max: 0, total: 0 };
	const at = (q: number) => values[Math.min(values.length - 1, Math.max(0, Math.floor((values.length - 1) * q)))]!;
	const p5 = values.length >= 8 ? at(0.05) : values[0]!;
	const p95 = values.length >= 8 ? at(0.95) : values[values.length - 1]!;
	const low = p5;
	const high = Math.max(p95, low + 1);
	const step = (high - low) / count || 1;
	const bins = Array.from({ length: count }, (_, index) => ({ from: low + index * step, to: low + (index + 1) * step, n: 0 }));
	let under = 0;
	let over = 0;
	for (const value of values) {
		if (value < low) {
			under += 1;
			continue;
		}
		if (value > high) {
			over += 1;
			continue;
		}
		const index = Math.min(count - 1, Math.max(0, Math.floor((value - low) / step)));
		bins[index]!.n += 1;
	}
	return { bins, under, over, p5, p95, max: Math.max(...bins.map((bin) => bin.n), under, over), total: values.length };
}

/** Straight-line distance in metres (haversine); no routing anywhere in this design. */
export function distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
	const radius = 6371000;
	const toRad = (value: number) => (value * Math.PI) / 180;
	const dLat = toRad(lat2 - lat1);
	const dLng = toRad(lng2 - lng1);
	const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
	return 2 * radius * Math.asin(Math.sqrt(a));
}

export function formatDistance(meters: number, locale: Locale): string {
	if (meters < 1000) return `${formatNumber(Math.round(meters / 10) * 10, locale)} m`;
	return `${formatNumber(meters / 1000, locale, 1)} km`;
}

export function median(values: number[]): number | null {
	const clean = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
	if (!clean.length) return null;
	const middle = Math.floor(clean.length / 2);
	return clean.length % 2 ? clean[middle]! : (clean[middle - 1]! + clean[middle]!) / 2;
}

/** USD per m² of a town, from the pipeline's own figure. */
export function perSqm(place: Place | null): number | null {
	return place?.facts?.price_per_sqm_usd?.median ?? null;
}

/** How many m² $100,000 buys at the town's median price per m². */
export function hundredKBuys(place: Place | null): number | null {
	const price = perSqm(place);
	return price && price > 0 ? 100_000 / price : null;
}

export type Split = { measured: boolean; developer: number | null; currency: number | null; total: number | null; reason?: string };

/**
 * Developer vs currency since the price list.
 *
 * Needs two things the pipeline does not always publish: a native-currency change per town
 * and an FX series covering the same window. Without both, the split is *not measured* —
 * the total USD change the place facts carry is shown on its own, never split by guesswork.
 */
export function currencySplit(place: Place | null, fx: Fx | null): Split {
	const total = place?.facts?.price_change?.median_change_pct_usd ?? null;
	const series = fx?.series?.MXN ?? [];
	if (total === null) return { measured: false, developer: null, currency: null, total: null, reason: "no price change" };
	if (series.length < 2) return { measured: false, developer: null, currency: null, total, reason: "no FX series" };
	const [first, last] = [series[0]!, series[series.length - 1]!];
	const currency = ((last[1] - first[1]) / first[1]) * 100;
	const developer = ((1 + total / 100) / (1 + currency / 100) - 1) * 100;
	return { measured: true, developer, currency, total };
}

export function categoryLabel(category: string, locale: Locale): string {
	const labels: Record<string, [string, string]> = {
		price: ["Price", "Precio"],
		inventory: ["Inventory", "Inventario"],
		promo: ["Offer", "Oferta"],
		construction: ["Construction", "Construcción"],
		financing: ["Financing", "Financiamiento"],
		delivery: ["Delivery", "Entrega"],
		media: ["Media", "Medios"],
		update: ["Update", "Cambio"],
	};
	return labels[category]?.[locale === "es" ? 1 : 0] ?? category;
}

/** Source values that are words, in the reader's language. Unknown values stay as written. */
const PROPERTY_TYPES: Record<string, [string, string]> = {
	condo: ["Condo", "Condominio"],
	apartment: ["Apartment", "Departamento"],
	studio: ["Studio", "Estudio"],
	villa: ["Villa", "Villa"],
	house: ["House", "Casa"],
	penthouse: ["Penthouse", "Penthouse"],
	lot: ["Lot", "Terreno"],
	townhouse: ["Townhouse", "Casa adosada"],
	loft: ["Loft", "Loft"],
};

export function propertyTypeLabel(type: string, locale: Locale): string {
	const row = PROPERTY_TYPES[type.trim().toLowerCase()];
	return row ? row[locale === "es" ? 1 : 0] : type;
}

const AMENITIES: Record<string, [string, string]> = {
	pool: ["Pool", "Alberca"],
	gym: ["Gym", "Gimnasio"],
	spa: ["Spa", "Spa"],
	parking: ["Parking", "Estacionamiento"],
	security: ["Security", "Seguridad"],
	"24/7 security": ["24/7 security", "Seguridad 24/7"],
	rooftop: ["Rooftop", "Rooftop"],
	"roof garden": ["Roof garden", "Jardín en azotea"],
	"beach club": ["Beach club", "Club de playa"],
	beach: ["Beach access", "Acceso a playa"],
	concierge: ["Concierge", "Concierge"],
	elevator: ["Elevator", "Elevador"],
	garden: ["Garden", "Jardín"],
	"co-working": ["Coworking", "Coworking"],
	coworking: ["Coworking", "Coworking"],
	"pet friendly": ["Pet friendly", "Apto para mascotas"],
	"kids club": ["Kids club", "Club infantil"],
	"tennis court": ["Tennis court", "Cancha de tenis"],
	"paddle court": ["Paddle court", "Cancha de pádel"],
	"business center": ["Business center", "Centro de negocios"],
	"movie theater": ["Movie theater", "Sala de cine"],
	"yoga studio": ["Yoga studio", "Estudio de yoga"],
};

export function amenityLabel(amenity: string, locale: Locale): string {
	const value = amenity.trim();
	const lower = value.toLowerCase();
	const row = AMENITIES[lower] ?? AMENITIES[lower.replace(/_/g, " ")];
	return row ? row[locale === "es" ? 1 : 0] : value.replace(/_/g, " ");
}

const POI_CATEGORIES: Record<string, [string, string]> = {
	restaurant: ["Restaurants", "Restaurantes"],
	cafe: ["Cafés", "Cafés"],
	nightlife: ["Nightlife", "Vida nocturna"],
	beach: ["Beaches", "Playas"],
	cenote: ["Cenotes", "Cenotes"],
	grocery: ["Groceries", "Supermercados"],
	pharmacy: ["Pharmacies", "Farmacias"],
	health: ["Health", "Salud"],
	school: ["Schools", "Escuelas"],
	gym: ["Gyms", "Gimnasios"],
	coworking: ["Coworking", "Coworking"],
	bank: ["Banks & ATMs", "Bancos y cajeros"],
};

export function poiCategoryLabel(category: string, locale: Locale): string {
	const row = POI_CATEGORIES[category];
	return row ? row[locale === "es" ? 1 : 0] : category;
}

const POI_SINGULAR: Record<string, [string, string]> = {
	restaurant: ["Restaurant", "Restaurante"],
	cafe: ["Café", "Café"],
	nightlife: ["Nightlife", "Vida nocturna"],
	beach: ["Beach", "Playa"],
	cenote: ["Cenote", "Cenote"],
	grocery: ["Grocery", "Supermercado"],
	pharmacy: ["Pharmacy", "Farmacia"],
	health: ["Health", "Salud"],
	school: ["School", "Escuela"],
	gym: ["Gym", "Gimnasio"],
	coworking: ["Coworking", "Coworking"],
	bank: ["Bank", "Banco"],
};

export function poiCategorySingular(category: string, locale: Locale): string {
	const row = POI_SINGULAR[category];
	return row ? row[locale === "es" ? 1 : 0] : category;
}

const MONTHS: Record<string, number> = {
	jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
	ene: 0, abr: 3, ago: 7, set: 8, dic: 11,
};
const MONTH_NAMES = {
	en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
	es: ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"],
};

/**
 * A delivery date from the source's free text, formatted per locale. The raw strings are
 * Spanish ("dic-2025", "Inmediata"); an English page must not print them. Unparseable text is
 * omitted rather than shown raw.
 */
export function deliveryDateText(raw: string | null | undefined, locale: Locale): string | null {
	const value = raw?.trim().toLowerCase();
	if (!value) return null;
	if (/^(inmediata|inmediato|immediate|ready now|entrega inmediata|now)$/.test(value)) {
		return locale === "es" ? "Entrega inmediata" : "Ready now";
	}
	const quarter = /^(?:q|t)([1-4])[\s./-]*(\d{4})$/.exec(value);
	if (quarter) return `${locale === "es" ? "T" : "Q"}${quarter[1]} ${quarter[2]}`;
	const monthYear = /^([a-záéíóú]{3,4})[\s./-]+(\d{4})$/.exec(value);
	if (monthYear) {
		const index = MONTHS[monthYear[1]!];
		if (index !== undefined) return `${MONTH_NAMES[locale][index]} ${monthYear[2]}`;
	}
	const yearMonth = /^(\d{4})[\s./-](\d{1,2})$/.exec(value);
	if (yearMonth) {
		const index = Number(yearMonth[2]) - 1;
		if (index >= 0 && index < 12) return `${MONTH_NAMES[locale][index]} ${yearMonth[1]}`;
	}
	const monthYearNumber = /^(\d{1,2})[\s./-](\d{4})$/.exec(value);
	if (monthYearNumber) {
		const index = Number(monthYearNumber[1]) - 1;
		if (index >= 0 && index < 12) return `${MONTH_NAMES[locale][index]} ${monthYearNumber[2]}`;
	}
	if (/^\d{4}$/.test(value)) return value;
	if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return formatDate(value, locale) || null;
	return null;
}

/** Delivery as the page should read it: "Ready · Oct 2026", "Ready now", "Terminado · oct 2026". */
export function deliveryText(status: string | null, rawDate: string | null, locale: Locale): string | null {
	const date = deliveryDateText(rawDate, locale);
	const immediate = locale === "es" ? "Entrega inmediata" : "Ready now";
	if (date === immediate) return immediate;
	const label = status ? deliveryLabel(status, locale) : null;
	if (label && date) return `${label} · ${date}`;
	return label ?? date;
}

export function deliveryLabel(status: string | null, locale: Locale): string | null {
	const labels: Record<string, [string, string]> = {
		ready: ["Ready", "Terminado"],
		under_construction: ["Under construction", "En construcción"],
		presale: ["Presale", "Preventa"],
		delivered: ["Delivered", "Entregado"],
		unknown: ["Status unknown", "Estado desconocido"],
	};
	return status ? (labels[status]?.[locale === "es" ? 1 : 0] ?? status) : null;
}

/** Listing-level evidenced availability (sold_out/delivered stay published, never withdrawal). */
export function availabilityLabel(value: string | null, locale: Locale): string | null {
	const labels: Record<string, [string, string]> = {
		available: ["Available", "Disponible"],
		sold_out: ["Sold out", "Vendido"],
		delivered: ["Delivered", "Entregado"],
	};
	return value ? (labels[value]?.[locale === "es" ? 1 : 0] ?? value) : null;
}

/** Per-unit inventory availability (`reserved`/`sold` exist only inside unit_inventory). */
export function unitAvailabilityLabel(value: string | null, locale: Locale): string | null {
	const labels: Record<string, [string, string]> = {
		available: ["Available", "Disponible"],
		reserved: ["Reserved", "Reservado"],
		sold: ["Sold", "Vendido"],
	};
	return value ? (labels[value]?.[locale === "es" ? 1 : 0] ?? value) : null;
}

/** Evidence basis label; first_seen is shown as "received", never as a measurement. */
export function basisLabel(value: string | null, locale: Locale): string | null {
	const labels: Record<string, [string, string]> = {
		printed: ["Printed", "Impreso"],
		drive_modified: ["Drive modified", "Modificado en Drive"],
		first_seen: ["Received", "Recibido"],
		camera: ["Camera", "Cámara"],
		source_modified: ["Source modified", "Modificado en la fuente"],
	};
	return value ? (labels[value]?.[locale === "es" ? 1 : 0] ?? value) : null;
}
