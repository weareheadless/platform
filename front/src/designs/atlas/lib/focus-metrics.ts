/**
 * The pure comparison model for the Atlas Unfolded dashboard (§10 of
 * docs/ATLAS_WORLD_AND_DASHBOARD_PLAN.md).
 *
 * No DOM, no network, no second store: the server bundle's published rows come in, and a
 * small serialisable snapshot of counts, medians, exclusions, a common USD domain and the
 * selected subject comes out. Currency conversion and money formatting always use the
 * existing helpers in model.ts; a missing or stale FX rate never assumes parity.
 *
 * Vocabulary follows the audit (docs/evidence/atlas-world-focus/P01/data-audit.md):
 * - one row is a published development/listing, not an individual unit;
 * - `priceFrom` is the published starting ask, in its source currency, and `priceTo !==
 *   priceFrom` means the ask is a range ("From");
 * - withdrawn (expired) prices are withheld, and missing prices are counted by reason;
 * - neighbourhood keys include the town slug, because different towns share names;
 * - location precision has no authoritative catalogue field, so it defaults to "unknown".
 */
import { convert, currencyFor, defaultUnits, displayUsd, formatMoneyHonest, formatNumber, instant, median, text, type Fx, type Locale, type Units, type Freshness } from "./model.ts";
import { hoodKey as canonicalHoodKey, hoodLabelFromKey } from "./hood-key.ts";
import { copy } from "./copy.ts";

export const FOCUS_VERSION = 1 as const;
export const FOCUS_METRIC = "published-starting-ask" as const;

export type Depth = "region" | "city" | "neighbourhood" | "home";
export type BenchmarkScope = Exclude<Depth, "home">;
export type MissingReason = "no_price" | "expired" | "unknown_freshness" | "invalid_price" | "no_currency" | "no_fx" | "unconvertible_currency";

export const MISSING_REASONS: readonly MissingReason[] = ["no_price", "expired", "unknown_freshness", "invalid_price", "no_currency", "no_fx", "unconvertible_currency"];

export type Benchmark = {
	scope: BenchmarkScope;
	key: string;
	label: string;
	total: number;
	priced: number;
	medianUsd: number | null;
	missing: Record<string, number>;
	asOf: string | null;
};

export type FocusSnapshot = {
	version: 1;
	populationKey: string;
	metric: "published-starting-ask";
	fxAsOf: string | null;
	currency: string;
	filterKey: string;
	benchmarks: Benchmark[];
	domainUsd: [number, number] | null;
};

export type FocusPrecision = "exact" | "area" | "unknown";

export type FocusSubject = {
	slug: string;
	askUsd: number | null;
	isFrom: boolean;
	precision: FocusPrecision;
	areaKey: string | null;
	photoKey: string | null;
};

export type FocusFrame = {
	revision: number;
	depth: Depth;
	snapshot: FocusSnapshot;
	subject: FocusSubject | null;
	reading: boolean;
};

export type FocusMedia = {
	id?: string;
	src?: string;
	filename?: string;
	meta?: { storageKey?: string } | null;
};

/**
 * The subset of a normalised `Listing` used here. `Listing` is structurally assignable.
 * `locationPrecision` is reserved for a future authoritative catalogue field; it is not in
 * today's rows and is never inferred from coordinate decimals.
 */
export type FocusListing = {
	slug: string;
	sourceId?: string | null;
	town?: string | null;
	townSlug: string;
	neighbourhood?: string | null;
	lat?: number | null;
	lng?: number | null;
	priceFrom: number | null;
	priceTo?: number | null;
	currency: string | null;
	priceSheetDate?: string | null;
	freshness: Freshness;
	cover?: FocusMedia | null;
	gallery?: FocusMedia[];
	translated?: boolean;
	locationPrecision?: string | null;
};

export type FocusScopeRef =
	| { scope: "region" }
	| { scope: "city"; townSlug: string }
	| { scope: "neighbourhood"; townSlug: string; hoodKey: string };

export type FocusOptions = {
	locale: Locale;
	fx: Fx | null;
	units?: Units;
	/** Agreed filter over published inventory; applied after translation deduplication. */
	filter?: (listing: FocusListing) => boolean;
	filterKey?: string;
	/** Localised region name that comes from the site, not a hardcoded tenant name. */
	regionLabel?: string;
	/** Town labels from the `places` records (title), when available. */
	townLabels?: Record<string, string> | Map<string, string> | { townSlug: string; title: string }[];
};

export type FocusSnapshotOptions = FocusOptions & {
	/** Scopes in the snapshot. Defaults to region + every city + every canonical hood. */
	scopes?: FocusScopeRef[];
	/** Additional visible asks (e.g. sibling homes) that the common domain must cover. */
	domainValues?: (number | null | undefined)[];
};

export type FocusEligibility = { eligible: true; usd: number } | { eligible: false; reason: MissingReason };

/* ---------------------------------------------------------------------------------------
 * Scope keys and canonical identity
 * ------------------------------------------------------------------------------------- */

export function regionScopeKey(): string {
	return "region";
}

export function cityScopeKey(townSlug: string): string {
	return `city:${townSlug}`;
}

export function neighbourhoodScopeKey(townSlug: string, hood: string): string {
	return `hood:${townSlug}:${hood}`;
}

export function scopeKey(ref: FocusScopeRef): string {
	if (ref.scope === "region") return regionScopeKey();
	if (ref.scope === "city") return cityScopeKey(ref.townSlug);
	return neighbourhoodScopeKey(ref.townSlug, ref.hoodKey);
}

/** The canonical identity used to collapse translated copies: source id, else slug. */
export function canonicalFocusId(listing: Pick<FocusListing, "slug" | "sourceId">): string {
	return text(listing.sourceId) ?? text(listing.slug) ?? "";
}

function townNameOf(listing: Pick<FocusListing, "town" | "townSlug">): string {
	return text(listing.town) ?? text(listing.townSlug)?.replace(/-/g, " ") ?? "";
}

function canonicalHoodOf(listing: Pick<FocusListing, "town" | "townSlug" | "neighbourhood">): string {
	const townSlug = text(listing.townSlug);
	if (!townSlug) return "";
	return canonicalHoodKey(listing.neighbourhood, townNameOf(listing));
}

/**
 * Collapse translated copies (same source identity) deterministically. Facts are identical
 * across locales; preferring a non-translated row then the lexical slug keeps the result
 * independent of fetch order.
 */
export function dedupeFocusListings<T extends FocusListing>(listings: T[]): T[] {
	const byId = new Map<string, T>();
	const order: string[] = [];
	for (const listing of listings) {
		const id = canonicalFocusId(listing);
		const existing = byId.get(id);
		if (!existing) {
			byId.set(id, listing);
			order.push(id);
			continue;
		}
		const rank = (value: T) => (value.translated === false ? 0 : 1);
		const replace =
			rank(listing) < rank(existing) ||
			(rank(listing) === rank(existing) && (text(listing.slug) ?? "") < (text(existing.slug) ?? ""));
		if (replace) byId.set(id, listing);
	}
	return order.map((id) => byId.get(id)!);
}

/* ---------------------------------------------------------------------------------------
 * Eligibility and aggregation
 * ------------------------------------------------------------------------------------- */

export function classifyFocusListing(listing: FocusListing, fx: Fx | null): FocusEligibility {
	if (listing.freshness === "expired") return { eligible: false, reason: "expired" };
	const price = listing.priceFrom;
	if (price === null || price === undefined) return { eligible: false, reason: "no_price" };
	if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) return { eligible: false, reason: "invalid_price" };
	if (listing.freshness !== "fresh" && listing.freshness !== "stale") return { eligible: false, reason: "unknown_freshness" };
	const currency = text(listing.currency)?.toUpperCase() ?? null;
	if (!currency) return { eligible: false, reason: "no_currency" };
	if (currency === "USD") return { eligible: true, usd: price };
	if (!fx || !fx.fresh) return { eligible: false, reason: "no_fx" };
	const usd = convert(price, currency, "USD", fx);
	if (usd === null || !Number.isFinite(usd) || usd <= 0) return { eligible: false, reason: "unconvertible_currency" };
	return { eligible: true, usd };
}

function prepareRows(listings: FocusListing[], filter?: (listing: FocusListing) => boolean): FocusListing[] {
	const rows = dedupeFocusListings(listings);
	return filter ? rows.filter(filter) : rows;
}

function emptyMissing(): Record<string, number> {
	const missing: Record<string, number> = {};
	for (const reason of MISSING_REASONS) missing[reason] = 0;
	return missing;
}

function townLabelFor(townSlug: string, options: Pick<FocusOptions, "townLabels">, rows: FocusListing[]): string {
	if (options.townLabels) {
		if (options.townLabels instanceof Map) {
			const found = text(options.townLabels.get(townSlug));
			if (found) return found;
		} else if (Array.isArray(options.townLabels)) {
			const found = options.townLabels.find((place) => place.townSlug === townSlug);
			const title = text(found?.title);
			if (title) return title;
		} else {
			const found = text((options.townLabels as Record<string, string>)[townSlug]);
			if (found) return found;
		}
	}
	const fromRow = rows.find((row) => text(row.townSlug) === townSlug && text(row.town));
	const label = text(fromRow?.town);
	return label ?? townSlug;
}

export function focusScopeLabel(ref: FocusScopeRef, options: Pick<FocusOptions, "locale" | "regionLabel" | "townLabels">, listings: FocusListing[] = []): string {
	if (ref.scope === "region") return options.regionLabel ?? copy(options.locale).focus.region;
	if (ref.scope === "city") return townLabelFor(ref.townSlug, options, listings);
	return hoodLabelFromKey(ref.hoodKey);
}

function matchesScope(listing: FocusListing, ref: FocusScopeRef): boolean {
	if (ref.scope === "region") return true;
	const townSlug = text(listing.townSlug);
	if (!townSlug || townSlug !== ref.townSlug) return false;
	if (ref.scope === "city") return true;
	return canonicalHoodOf(listing) === ref.hoodKey;
}

function aggregatePrepared(ref: FocusScopeRef, rows: FocusListing[], options: FocusOptions): Benchmark {
	const scoped = rows.filter((row) => matchesScope(row, ref));
	const values: number[] = [];
	const missing = emptyMissing();
	let priced = 0;
	let asOf: string | null = null;
	let asOfMs = -Infinity;
	for (const row of scoped) {
		const result = classifyFocusListing(row, options.fx);
		if (result.eligible) {
			priced += 1;
			values.push(result.usd);
			const date = text(row.priceSheetDate);
			const ms = instant(date);
			if (date && ms !== null && (ms > asOfMs || (ms === asOfMs && date > (asOf ?? "")))) {
				asOfMs = ms;
				asOf = date;
			}
		} else {
			missing[result.reason] = (missing[result.reason] ?? 0) + 1;
		}
	}
	return {
		scope: ref.scope,
		key: scopeKey(ref),
		label: focusScopeLabel(ref, options, rows),
		total: scoped.length,
		priced,
		medianUsd: median(values),
		missing,
		asOf,
	};
}

/** One scope over the complete deduplicated, filtered published rows. */
export function focusBenchmark(ref: FocusScopeRef, listings: FocusListing[], options: FocusOptions): Benchmark {
	const rows = prepareRows(listings, options.filter);
	return aggregatePrepared(ref, rows, options);
}

/* ---------------------------------------------------------------------------------------
 * Common domain and delta
 * ------------------------------------------------------------------------------------- */

/** Smallest 1/2/5 × 10ⁿ tick strictly above `max`. */
export function readableUpperBound(max: number): number | null {
	if (typeof max !== "number" || !Number.isFinite(max) || max <= 0) return null;
	const exponent = Math.floor(Math.log10(max));
	for (let e = exponent - 1; e <= exponent + 2; e += 1) {
		for (const multiplier of [1, 2, 5]) {
			const tick = multiplier * 10 ** e;
			if (tick > max) return tick;
		}
	}
	return 10 ** (exponent + 2);
}

/** Zero-based readable domain over positive finite values; null when nothing is plottable. */
export function focusDomain(values: (number | null | undefined)[]): [number, number] | null {
	const clean = values.filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value > 0);
	if (!clean.length) return null;
	const upper = readableUpperBound(Math.max(...clean));
	return upper === null ? null : [0, upper];
}

/** Map a value onto a shared scale: `x = origin + width × value / upper`. */
export function mapFocusX(value: number | null | undefined, domain: [number, number] | null, origin: number, width: number): number | null {
	if (!domain || !(domain[1] > 0) || typeof value !== "number" || !Number.isFinite(value)) return null;
	return origin + width * (value / domain[1]);
}

export type FocusDelta = {
	pct: number | null;
	formatted: string | null;
	direction: "below" | "above" | "equal" | null;
};

/** `100 × (askUsd / medianUsd − 1)`, formatted to one decimal; no negative zero. */
export function focusDelta(askUsd: number | null | undefined, medianUsd: number | null | undefined): FocusDelta {
	if (
		typeof askUsd !== "number" ||
		!Number.isFinite(askUsd) ||
		askUsd <= 0 ||
		typeof medianUsd !== "number" ||
		!Number.isFinite(medianUsd) ||
		medianUsd <= 0
	) {
		return { pct: null, formatted: null, direction: null };
	}
	const raw = 100 * (askUsd / medianUsd - 1);
	const rounded = Number(raw.toFixed(1));
	const pct = Object.is(rounded, -0) || rounded === 0 ? 0 : rounded;
	const direction = pct < 0 ? "below" : pct > 0 ? "above" : "equal";
	const formatted = `${pct > 0 ? "+" : ""}${pct.toFixed(1)}%`;
	return { pct, formatted, direction };
}

export function focusDeltaText(delta: FocusDelta, locale: Locale): string | null {
	if (!delta.formatted || !delta.direction) return null;
	const labels = copy(locale).focus.delta;
	return `${delta.formatted} ${labels[delta.direction]}`;
}

/* ---------------------------------------------------------------------------------------
 * Snapshot, subject and frame
 * ------------------------------------------------------------------------------------- */

function fxSignature(fx: Fx | null): string {
	if (!fx) return "fx:none";
	const rates = Object.entries(fx.rates ?? {})
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([currency, rate]) => `${currency}=${rate}`)
		.join(",");
	return `fx:${fx.fresh ? "fresh" : "stale"}:${fx.base ?? ""}:${fx.asOf ?? ""}:${rates}`;
}

function hashString(value: string): string {
	let hash = 0x811c9dc5;
	for (let index = 0; index < value.length; index += 1) {
		hash ^= value.charCodeAt(index);
		hash = Math.imul(hash, 0x01000193);
	}
	return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * Deterministic population identity: deduplicated filtered rows, metric, FX snapshot,
 * locale/units display configuration and filter key. Navigation revision is not part of it.
 */
export function focusPopulationKey(listings: FocusListing[], options: FocusOptions): string {
	const rows = prepareRows(listings, options.filter);
	const units = options.units ?? defaultUnits(options.locale);
	const rowSignature = rows
		.map((row) =>
			[
				canonicalFocusId(row),
				text(row.slug) ?? "",
				text(row.townSlug) ?? "",
				townNameOf(row),
				text(row.neighbourhood) ?? "",
				row.priceFrom ?? "",
				row.priceTo ?? "",
				text(row.currency) ?? "",
				row.freshness,
				text(row.priceSheetDate) ?? "",
				text(row.locationPrecision) ?? "",
			].join("|"),
		)
		.sort()
		.join("\n");
	const townLabels = (() => {
		if (!options.townLabels) return "";
		if (options.townLabels instanceof Map) {
			return [...options.townLabels.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([slug, title]) => `${slug}=${title}`).join(",");
		}
		if (Array.isArray(options.townLabels)) {
			return options.townLabels.map((place) => `${place.townSlug}=${place.title}`).sort().join(",");
		}
		return Object.entries(options.townLabels).sort(([a], [b]) => a.localeCompare(b)).map(([slug, title]) => `${slug}=${title}`).join(",");
	})();
	const payload = [
		`metric:${FOCUS_METRIC}`,
		`filter:${options.filterKey ?? "all"}`,
		`locale:${options.locale}`,
		`units:${units}`,
		`region:${options.regionLabel ?? ""}`,
		`towns:${townLabels}`,
		fxSignature(options.fx),
		`rows:${rows.length}`,
		rowSignature,
	].join("\n");
	return `focus-v1-${hashString(payload)}-${rows.length}`;
}

function defaultScopes(rows: FocusListing[]): FocusScopeRef[] {
	const scopes: FocusScopeRef[] = [{ scope: "region" }];
	const towns = new Set<string>();
	const hoods = new Set<string>();
	for (const row of rows) {
		const townSlug = text(row.townSlug);
		if (!townSlug) continue;
		towns.add(townSlug);
		const hood = canonicalHoodOf(row);
		if (hood) hoods.add(`${townSlug}\u0000${hood}`);
	}
	for (const townSlug of [...towns].sort()) scopes.push({ scope: "city", townSlug });
	for (const pair of [...hoods].sort()) {
		const [townSlug, hood] = pair.split("\u0000");
		if (townSlug && hood) scopes.push({ scope: "neighbourhood", townSlug, hoodKey: hood });
	}
	return scopes;
}

export function buildFocusSnapshot(listings: FocusListing[], options: FocusSnapshotOptions): FocusSnapshot {
	const rows = prepareRows(listings, options.filter);
	const scopes = options.scopes ?? defaultScopes(rows);
	const benchmarks = scopes.map((ref) => aggregatePrepared(ref, rows, options));
	const domainValues = [...benchmarks.map((benchmark) => benchmark.medianUsd), ...(options.domainValues ?? [])];
	const domainUsd = focusDomain(domainValues);
	const fxAsOf = options.fx && options.fx.fresh ? text(options.fx.asOf) : null;
	const units = options.units ?? defaultUnits(options.locale);
	const currency = displayUsd(1, units, options.fx).currency;
	return {
		version: FOCUS_VERSION,
		populationKey: focusPopulationKey(listings, options),
		metric: FOCUS_METRIC,
		fxAsOf,
		currency,
		filterKey: options.filterKey ?? "all",
		benchmarks,
		domainUsd,
	};
}

function mediaKey(media: FocusMedia | null | undefined): string | null {
	if (!media) return null;
	for (const value of [media.id, media.meta?.storageKey, media.filename, media.src]) {
		const key = text(value);
		if (key) return key;
	}
	return null;
}

function firstPhotoKey(listing: FocusListing): string | null {
	for (const media of [listing.cover ?? null, ...(listing.gallery ?? [])]) {
		const key = mediaKey(media);
		if (key) return key;
	}
	return null;
}

function precisionOf(value: unknown): FocusPrecision {
	if (value === "exact") return "exact";
	if (value === "area" || value === "place") return "area";
	return "unknown";
}

export function focusSubject(
	listing: FocusListing | null,
	options: { fx: Fx | null; precision?: FocusPrecision },
): FocusSubject | null {
	if (!listing) return null;
	const eligibility = classifyFocusListing(listing, options.fx);
	const priceTo = typeof listing.priceTo === "number" && Number.isFinite(listing.priceTo) ? listing.priceTo : null;
	const isFrom = priceTo !== null && priceTo !== listing.priceFrom;
	const townSlug = text(listing.townSlug);
	const hood = townSlug ? canonicalHoodOf(listing) : "";
	return {
		slug: text(listing.slug) ?? "",
		askUsd: eligibility.eligible ? eligibility.usd : null,
		isFrom,
		precision: options.precision !== undefined ? precisionOf(options.precision) : precisionOf(listing.locationPrecision),
		areaKey: townSlug && hood ? neighbourhoodScopeKey(townSlug, hood) : null,
		photoKey: firstPhotoKey(listing),
	};
}

export function focusFrame(input: {
	revision: number;
	depth: Depth;
	snapshot: FocusSnapshot;
	subject?: FocusSubject | null;
	reading?: boolean;
}): FocusFrame {
	return {
		revision: input.revision,
		depth: input.depth,
		snapshot: input.snapshot,
		subject: input.subject ?? null,
		reading: Boolean(input.reading),
	};
}

export type FocusResponseShape = {
	revision: number;
	snapshot: Pick<FocusSnapshot, "populationKey" | "filterKey">;
};

/** The pure stale-response guard: navigation revision and population/filter identity. */
export function acceptsFocusResponse(
	response: FocusResponseShape,
	current: { revision: number; populationKey?: string | null; filterKey?: string | null },
): boolean {
	if (response.revision !== current.revision) return false;
	if (current.filterKey !== undefined && current.filterKey !== null && response.snapshot.filterKey !== current.filterKey) return false;
	if (current.populationKey !== undefined && current.populationKey !== null && response.snapshot.populationKey !== current.populationKey) return false;
	return true;
}

/* ---------------------------------------------------------------------------------------
 * Display helpers (labels and money use the existing copy and FX conventions)
 * ------------------------------------------------------------------------------------- */

export function formatFocusMoney(
	usd: number | null,
	options: { units: Units; fx: Fx | null; locale: Locale },
): string | null {
	if (usd === null || !Number.isFinite(usd)) return null;
	const target = currencyFor(options.units);
	const shown = displayUsd(usd, options.units, options.fx);
	if (shown.value === null) return null;
	return formatMoneyHonest(shown.value, shown.currency, target, options.locale);
}

export type BenchmarkStatus = "empty" | "unpriced" | "single" | "available";

export function benchmarkStatus(benchmark: Pick<Benchmark, "total" | "priced" | "medianUsd">): BenchmarkStatus {
	if (benchmark.total === 0) return "empty";
	if (benchmark.priced === 0 || benchmark.medianUsd === null) return "unpriced";
	if (benchmark.priced === 1) return "single";
	return "available";
}

export function benchmarkStatusLabel(benchmark: Pick<Benchmark, "total" | "priced" | "medianUsd">, locale: Locale): string | null {
	const status = benchmarkStatus(benchmark);
	const labels = copy(locale).focus;
	if (status === "empty") return labels.empty;
	if (status === "unpriced") return labels.noPriced;
	if (status === "single") return labels.single;
	return null;
}

export function benchmarkSampleLabel(benchmark: Pick<Benchmark, "total" | "priced">, locale: Locale): string {
	const labels = copy(locale).focus;
	return `${formatNumber(benchmark.priced, locale)} ${labels.of} ${formatNumber(benchmark.total, locale)} ${labels.listings} ${labels.priced}`;
}

export function missingReasonLabel(reason: string, locale: Locale): string {
	const labels = copy(locale).focus.missing as Record<string, string>;
	return labels[reason] ?? reason;
}

export function precisionLabel(precision: FocusPrecision, locale: Locale): string {
	return copy(locale).focus.precision[precision];
}
