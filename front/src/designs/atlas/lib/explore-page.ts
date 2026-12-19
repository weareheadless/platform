/**
 * Page adapter between the W1 presentation model (`lib/atlas-explore-model.ts`, owned by the
 * data worker) and the W2 Explore Astro dashboard / client orchestration.
 *
 * All catalogue normalization, exact-value GET filtering, pagination, price coverage and
 * selection status come from atlas-explore-model.ts. This module only:
 *  - maps legacy Explore aliases (`city`/`town`, `hood`/`neighbourhood`, `dev`/`property`)
 *    onto the model's query, dropping invalid values without guessing;
 *  - turns model rows/coverage into the preformatted SSR + client payload (EN/ES, honest
 *    From/Desde, no-coordinate labels, real detail links);
 *  - prepares the lazy world-v4 listing list (only rows with published coordinates may pin).
 */
import {
	buildExploreView as buildModelView,
	createExploreCatalogue,
	exploreHref,
	emptyExploreFilters,
	EXPLORE_STATES,
	type ExploreCatalogue,
	type ExploreFilters as ModelFilters,
	type ExploreRow,
	type ExploreStateFilter,
} from "./atlas-explore-model";
import { copy as copyFor, locationPrecisionNote, type Copy } from "./copy";
import { hoodKey, hoodLabelFromKey } from "./hood-key";
import { placeOf, townsWithListings, type Bundle } from "./data";
import { buildListingDetail, detailStrings, type ListingDetail } from "./listing-detail";
import { renderListingDetail, type DetailStrings } from "./listing-detail-html";
import { isWorldModelled } from "./world-coverage";
import {
	formatNumber,
	fxOf,
	formatDate,
	perSqm,
	type Listing,
	type Locale,
	type Media,
	type Units,
	type Fx,
} from "./model";
import {
	benchmarkSampleLabel,
	benchmarkStatus,
	benchmarkStatusLabel,
	focusBenchmark,
	focusDelta,
	formatFocusMoney,
	missingReasonLabel,
	precisionLabel,
	type Benchmark,
} from "./focus-metrics";
import { localizedPath } from "../../../kit/locales";

export type ExploreSort = "newest" | "low" | "high" | "name";
export type ExploreState = "fresh" | "stale" | "expired" | "unknown";

export type ExploreFilters = {
	city: string | null;
	hood: string | null;
	type: string | null;
	state: ExploreState | null;
	beds: number | null;
	sort: ExploreSort;
	page: number;
	dev: string | null;
};

export type ExploreOption = { value: string; label: string; count?: number; current?: boolean };

export type ExploreBenchmark = {
	scope: "region" | "city" | "neighbourhood";
	key: string;
	label: string;
	total: number;
	priced: number;
	withheld: number;
	medianUsd: number | null;
	medianDisplay: string | null;
	sample: string;
	status: string;
	statusLabel: string | null;
	asOf: string | null;
	asOfDisplay: string | null;
	missing: { reason: string; count: number; label: string }[];
	exclusionText: string;
};

export type ExploreSubject = {
	slug: string;
	title: string;
	town: string;
	townSlug: string;
	hoodKey: string | null;
	hoodLabel: string | null;
	detailHref: string;
	exploreHref: string;
	exploreHrefWithPage: string;
	askUsd: number | null;
	askDisplay: string;
	priceDisplay: string;
	isFrom: boolean;
	available: boolean;
	unavailableReason: string | null;
	priceState: string;
	priceStateLabel: string;
	priceSecondary: string | null;
	priceSheetDate: string | null;
	priceSheetDateDisplay: string | null;
	sourceAskDisplay: string | null;
	priceListPrefix: string;
	dayLabel: string;
	deltaPct: number | null;
	deltaFormatted: string | null;
	deltaText: string | null;
	deltaCaption: string | null;
	facts: { label: string; value: string }[];
	photo: string | null;
	photoAlt: string | null;
	noCoords: boolean;
	noCoordsLabel: string;
	precisionLabel: string;
	noVerifiedRooftop: boolean;
	areaLabel: string;
	coordinates: string | null;
	exploreHrefWithPageLegacy?: string;
	lat: number | null;
	lng: number | null;
	neighbourhood: string | null;
};

export type ExploreRowView = {
	slug: string;
	title: string;
	hoodLabel: string | null;
	hoodKey: string | null;
	town: string;
	townSlug: string;
	typeLabel: string | null;
	bedsLabel: string | null;
	sizeLabel: string | null;
	deliveryLabel: string | null;
	priceDisplay: string;
	priceState: string;
	priceStateLabel: string;
	isFrom: boolean;
	priceSecondary: string | null;
	noCoords: boolean;
	selected: boolean;
	exploreHref: string;
	detailHref: string;
};

export type ExploreCoverage = {
	city: ExploreBenchmark;
	region: ExploreBenchmark;
	hood: ExploreBenchmark | null;
	subject: ExploreSubject | null;
	fxLine: string;
	fxDate: string | null;
	fxFresh: boolean;
	fxRateLabel: string | null;
	metricLabel: string;
	regionLabel: string;
	precisionNote: string;
	labels: {
		listed: string;
		region: string;
		city: string;
		neighbourhood: string;
		listing: string;
		priced: string;
		withheld: string;
		median: string;
		excluded: string;
		noExcluded: string;
		priceListThrough: string;
		unavailable: string;
		from: string;
		publishedStartingAsks: string;
		notMarketIndex: string;
		noTrends: string;
		fxSnapshot: string;
		single: string;
		oneListing: string;
		statements: string;
		coverage: string;
		sourcePeriod: string;
		priceList: string;
	};
};

export type ExploreView = {
	locale: Locale;
	units: Units;
	t: Copy;
	fx: Fx | null;
	filters: ExploreFilters;
	dropped: string[];
	city: { slug: string; name: string; count: number } | null;
	missingCity: boolean;
	cities: ExploreOption[];
	hoodOptions: ExploreOption[];
	typeOptions: ExploreOption[];
	stateOptions: ExploreOption[];
	bedOptions: ExploreOption[];
	sortOptions: ExploreOption[];
	rows: ExploreRowView[];
	total: number;
	page: number;
	pageCount: number;
	pageSize: number;
	activeFilterCount: number;
	selected: ExploreSubject | null;
	selectedListing: Listing | null;
	/** The level-3 detail view for the selected listing, rendered once for SSR and the client. */
	selectedDetailHtml: string | null;
	detailBackHref: string;
	coverage: ExploreCoverage | null;
	dashboard: {
		rows: { kind: "benchmark" | "home"; key: string; scope: string; label: string; sample: string; valueDisplay: string; available: boolean; isFrom: boolean; isSelected: boolean; xPercent: number | null }[];
		domainDisplay: string | null;
		domainUsd: number | null;
		notes: string[];
		depth: "city" | "neighbourhood" | "home";
		activeKey: string;
	} | null;
	hrefs: {
		base: string;
		explore: string;
		city: (slug: string) => string;
		hood: (key: string | null) => string;
		select: (slug: string) => string;
		detail: (slug: string) => string;
		page: (page: number) => string;
		resetFilters: string;
		query: string;
	};
	payload: {
		locale: Locale;
		units: Units;
		citySlug: string;
		cityName: string;
		homeHref: string;
		detailBase: string;
		explorePath: string;
		queryString: string;
		selectedSlug: string | null;
		filters: { city: string | null; hood: string | null; type: string | null; state: string | null; beds: number | null; sort: string; page: number };
		fxAsOf: string | null;
		fxPresent?: boolean;
		fxFresh: boolean;
		fxLine: string;
		fxRate: number | null;
		fxBase: string;
		worldListings: { slug: string; title: string; lat: number | null; lng: number | null; neighbourhood: string | null; hoodKey: string | null; state: string; priceLabel: string }[];
		/** True only when this town's real geometry ships in the world package. */
		worldModelled: boolean;
		markerPoints: Record<string, { x: number; y: number }>;
		region: ExploreBenchmark;
		city: ExploreBenchmark;
		hoods: Record<string, ExploreBenchmark>;
		homes: Record<string, ExploreSubject & { hoodBenchmarkKey: string }>;
		/** Level-3 detail per listing (same record the SSR panel renders). */
		details: Record<string, ListingDetail>;
		detailStrings: DetailStrings;
		hoodLabels: Record<string, string>;
		strings: Record<string, string>;
	};
};

function mediaSrc(media: Media | null, origin: string): string | null {
	if (!media || !media.src) return null;
	const src = media.src.trim();
	if (!src) return null;
	return src.startsWith("/") ? `${origin}${src}` : src;
}

function moneyUsd(usd: number | null, options: { units: Units; fx: Fx | null; locale: Locale }): string | null {
	return formatFocusMoney(usd, options);
}

function formatFocusDateTime(value: string | null | undefined, locale: Locale): string | null {
	if (!value) return null;
	const stamp = Date.parse(value);
	if (!Number.isFinite(stamp)) return formatDate(value, locale) || null;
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

function benchmarkView(
	benchmark: Benchmark,
	options: { units: Units; fx: Fx | null; locale: Locale },
	labels: Copy["focus"],
): ExploreBenchmark {
	const t = options.locale;
	const missing = Object.entries(benchmark.missing)
		.filter(([, count]) => count > 0)
		.map(([reason, count]) => ({ reason, count, label: missingReasonLabel(reason, t) }));
	const medianDisplay = moneyUsd(benchmark.medianUsd, options);
	const asOfDisplay = benchmark.asOf ? formatDate(benchmark.asOf, t) || null : null;
	return {
		scope: benchmark.scope,
		key: benchmark.key,
		label: benchmark.label,
		total: benchmark.total,
		priced: benchmark.priced,
		withheld: benchmark.total - benchmark.priced,
		medianUsd: benchmark.medianUsd,
		medianDisplay,
		sample: benchmarkSampleLabel(benchmark, t),
		status: benchmarkStatus(benchmark),
		statusLabel: benchmarkStatusLabel(benchmark, t),
		asOf: benchmark.asOf,
		asOfDisplay,
		missing,
		exclusionText: missing.length
			? `${labels.excludes} ${missing.map((entry) => `${formatNumber(entry.count, t)} ${entry.label}`).join(" · ")}`
			: labels.noExcluded,
	};
}

function stateLabelFor(state: string, t: Copy): string {
	return ({ fresh: t.common.fresh, stale: t.common.stale, expired: t.common.expired, unknown: t.common.statusUnknown } as Record<string, string>)[state] ?? t.common.statusUnknown;
}

export function buildExploreView(input: {
	bundle: Bundle;
	locale: Locale;
	units: Units;
	params: URLSearchParams;
	pathname: string;
	origin: string;
	pageSize?: number;
	/** Locale-aware path helper bound to the request's site locales (router helper), not a hardcoded /es prefix. */
	hrefFor?: (path: string, locale: Locale) => string;
}): ExploreView {
	const { bundle, locale, units, origin, params } = input;
	const hrefFor = input.hrefFor ?? ((path: string, code: Locale) => localizedPath(path, code, { locales: code === "es" ? ["en", "es"] : ["en", code], defaultLocale: "en" }));
	const t = copyFor(locale);
	const es = locale === "es";
	const labels = t.focus;
	const fx = fxOf(bundle.datasets.get("fx"));
	const pageSize = Math.max(1, Math.min(48, Math.trunc(input.pageSize ?? 12)));
	const basePath = hrefFor("/explore", locale);
	const explicitUnitsRaw = params.get("units");
	const explicitUnits = explicitUnitsRaw === "usd" || explicitUnitsRaw === "mxn" ? explicitUnitsRaw : null;

	const catalogue: ExploreCatalogue = createExploreCatalogue(
		{ listings: bundle.listings, places: bundle.places, datasets: bundle.datasets },
		{ locale, units },
	);

	// Legacy Explore aliases -> model query. Invalid values are left for the model to drop.
	const rawCity = params.get("city") ?? params.get("town");
	const rawDevice = params.get("dev") ?? params.get("property") ?? params.get("selected");
	const rawHood = params.get("hood") ?? params.get("neighbourhood");
	const modelQuery = new URLSearchParams();
	if (rawCity) modelQuery.set("town", rawCity);
	if (rawHood) {
		const exact = [...catalogue.values.neighbourhoods];
		if (exact.includes(rawHood)) modelQuery.set("neighbourhood", rawHood);
		else {
			// Accept an old canonical hood key only when it identifies exactly one catalogue
			// neighbourhood in the selected town; otherwise pass it through as invalid.
			const townSlug = rawCity && catalogue.values.towns.includes(rawCity) ? rawCity : null;
			const matching = townSlug
				? [...new Set(catalogue.rows.filter((row) => row.townSlug === townSlug && row.neighbourhood && row.hoodKey === hoodKey(rawHood, catalogue.townLabels[townSlug] ?? rawHood)).map((row) => row.neighbourhood as string))]
				: [];
			const byValue = matching.map((value) => ({ value, n: catalogue.rows.filter((row) => row.townSlug === townSlug && row.neighbourhood === value).length })).sort((a, b) => b.n - a.n || a.value.localeCompare(b.value));
			modelQuery.set("neighbourhood", byValue[0]?.value ?? rawHood);
		}
	}
	for (const key of ["type", "state", "beds", "sort", "page"] as const) {
		const value = params.get(key);
		if (value !== null) modelQuery.set(key, value);
	}

	const missingCity = Boolean(rawCity && !catalogue.values.towns.includes(rawCity));
	const requestedSelected = rawDevice?.trim() || null;
	const queryString = (() => {
		const qp = new URLSearchParams();
		const add = (key: string, value: string | null) => {
			if (value) qp.set(key, value);
		};
		add("town", catalogue.values.towns.includes(rawCity ?? "") ? rawCity! : null);
		add("neighbourhood", modelQuery.get("neighbourhood") && catalogue.values.neighbourhoods.includes(modelQuery.get("neighbourhood")!) ? modelQuery.get("neighbourhood")! : null);
		add("type", modelQuery.get("type"));
		add("state", modelQuery.get("state"));
		add("beds", modelQuery.get("beds"));
		add("sort", modelQuery.get("sort"));
		add("page", modelQuery.get("page"));
		add("dev", requestedSelected);
		add("units", explicitUnits);
		return qp.toString();
	})();

	let modelView = buildModelView(catalogue, {
		query: modelQuery,
		selectedSlug: requestedSelected,
		pageSize,
	});
	const extraDropped: string[] = [];
	if (requestedSelected && modelView.selection.status !== "selected") {
		extraDropped.push(`dev=${requestedSelected}`);
		modelView = buildModelView(catalogue, { query: modelQuery, pageSize });
	}
	for (const key of [...modelView.dropped]) {
		if (!extraDropped.includes(`${key}=${params.get(key) ?? ""}`)) extraDropped.push(`${key}=${params.get(key) ?? ""}`);
	}

	const townSlug = modelView.filters.town && catalogue.values.towns.includes(modelView.filters.town) ? modelView.filters.town : null;
	const townName = townSlug ? catalogue.townLabels[townSlug] ?? townsWithListings(bundle).find((row) => row.slug === townSlug)?.name ?? townSlug : "";
	const population = modelView.population;
	const populationListings = new Map<string, Listing>();
	for (const row of population) {
		const original = bundle.listings.find((listing) => listing.slug === row.slug);
		if (original) populationListings.set(row.slug, original);
	}
	const selectedRow = modelView.selection.row;

	// Per-hood coverage over the filtered population, exact neighbourhood value.
	const metricOptions = { locale, fx, units, regionLabel: labels.region, townLabels: catalogue.townLabels, filterKey: modelView.filterKey };
	const hoodCoverage: Record<string, ExploreBenchmark> = {};
	const hoodLabels: Record<string, string> = {};
	if (townSlug) {
		const exactHoods = [...new Set(population.filter((row) => row.townSlug === townSlug && row.neighbourhood).map((row) => row.neighbourhood as string))];
		for (const exact of exactHoods) {
			const subset = population.filter((row) => row.neighbourhood === exact);
			const key = subset[0]?.hoodKey;
			if (!key) continue;
			hoodLabels[exact] = subset[0]?.hoodLabel ?? hoodLabelFromKey(key);
			const benchmark = focusBenchmark({ scope: "neighbourhood", townSlug, hoodKey: key }, subset, metricOptions);
			hoodCoverage[exact] = benchmarkView(benchmark, { units, fx, locale }, labels);
		}
	}

	const regionBenchmark = benchmarkView(focusBenchmark({ scope: "region" }, population, metricOptions), { units, fx, locale }, labels);
	const cityBenchmark = townSlug
		? benchmarkView(focusBenchmark({ scope: "city", townSlug }, population, metricOptions), { units, fx, locale }, labels)
		: regionBenchmark;
	const activeHoodExact = selectedRow?.neighbourhood ?? modelView.filters.neighbourhood ?? null;
	const activeHood = activeHoodExact ? hoodCoverage[activeHoodExact] ?? null : null;

	const hrefs = {
		base: basePath,
		explore: exploreHref({ basePath, filters: townSlug ? { town: townSlug } : emptyExploreFilters(), units: explicitUnits }),
		city: (slug: string) => exploreHref({ basePath, filters: { town: slug, sort: "newest" }, units: explicitUnits }),
		hood: (key: string | null) => exploreHref({ basePath, filters: { ...(townSlug ? { town: townSlug } : {}), ...(key ? { neighbourhood: key } : {}) }, units: explicitUnits }),
		select: (slug: string) => exploreHref({ basePath, filters: { ...modelView.filters, page: modelView.filters.page }, units: explicitUnits, extra: { dev: slug } }),
		detail: (slug: string) => hrefFor(`/listings/${encodeURIComponent(slug)}`, locale),
		page: (value: number) => exploreHref({ basePath, filters: { ...modelView.filters, page: value }, units: explicitUnits, extra: selectedRow ? { dev: selectedRow.slug } : undefined }),
		resetFilters: exploreHref({ basePath, filters: { town: townSlug, sort: "newest" }, units: explicitUnits }),
		query: queryString,
	};

	const hoodMedianFor = (nick: string | null): number | null => (nick ? hoodCoverage[nick]?.medianUsd ?? null : null);
	const deltaFor = (row: ExploreRow) => {
		const delta = focusDelta(row.price.askUsd, hoodMedianFor(row.neighbourhood));
		return {
			pct: delta.pct,
			formatted: delta.formatted,
			text: delta.formatted && delta.direction ? `${delta.formatted} ${labels.delta[delta.direction]}` : null,
			caption: delta.direction ? labels.delta[delta.direction] : null,
		};
	};

	const subjectFromRow = (row: ExploreRow): ExploreSubject => {
		const original = populationListings.get(row.slug) ?? null;
		const detailHref = hrefs.detail(row.slug);
		const exploreHref = hrefs.select(row.slug);
		const delta = deltaFor(row);
		const label = row.price.display ? (row.price.isFrom ? `${labels.from} ${row.price.display}` : row.price.display) : stateLabelFor(row.price.state, t);
		const askDisplay = row.price.askUsd !== null ? moneyUsd(row.price.askUsd, { units, fx, locale }) ?? labels.unavailable : labels.unavailable;
		const facts = [
			{ label: t.common.type, value: row.typeLabels.join(", ") || null },
			{ label: t.workspace.beds, value: row.bedrooms.display },
			{ label: t.workspace.size, value: row.area.display },
			{ label: t.workspace.delivery, value: row.delivery },
		].filter((item): item is { label: string; value: string } => Boolean(item.value));
		const hasCoords = row.location.hasPin && row.location.coordinates !== null;
		const media = original?.cover ?? original?.gallery?.[0] ?? null;
		return {
			slug: row.slug,
			title: row.title,
			town: row.townLabel || townName,
			townSlug: row.townSlug,
			hoodKey: row.neighbourhood,
			hoodLabel: row.hoodLabel,
			detailHref,
			exploreHref,
			exploreHrefWithPage: exploreHref,
			askUsd: row.price.askUsd,
			askDisplay,
			priceDisplay: label,
			isFrom: row.price.isFrom,
			available: row.price.askUsd !== null,
			unavailableReason: row.price.missingReason ? missingReasonLabel(row.price.missingReason, locale) : null,
			priceState: row.price.state,
			priceStateLabel: stateLabelFor(row.price.state, t),
			priceSecondary: row.price.secondary,
			priceSheetDate: row.price.priceSheetDate,
			priceSheetDateDisplay: row.price.priceSheetDateDisplay,
			sourceAskDisplay: row.price.sourceAskDisplay,
			priceListPrefix: labels.priceList,
			dayLabel: labels.priceList,
			deltaPct: delta.pct,
			deltaFormatted: delta.formatted,
			deltaText: delta.text,
			deltaCaption: delta.caption,
			facts,
			photo: mediaSrc(media, origin),
			photoAlt: media?.alt ?? null,
			noCoords: !hasCoords,
			noCoordsLabel: row.location.noPinNote ?? t.explorer.noPin,
			precisionLabel: row.location.precisionLabel,
			noVerifiedRooftop: row.location.noVerifiedRooftop,
			areaLabel: row.hoodLabel ?? townName,
			coordinates: hasCoords && row.location.coordinates
				? `${Math.abs(row.location.coordinates.lat).toFixed(4)}°${row.location.coordinates.lat >= 0 ? "N" : "S"} · ${Math.abs(row.location.coordinates.lng).toFixed(4)}°${row.location.coordinates.lng >= 0 ? "E" : "W"}`
				: null,
			lat: row.location.coordinates?.lat ?? null,
			lng: row.location.coordinates?.lng ?? null,
			neighbourhood: row.neighbourhood,
		};
	};

	const homeSubjects: Record<string, ExploreSubject & { hoodBenchmarkKey: string }> = {};
	for (const row of population) {
		const subject = subjectFromRow(row);
		homeSubjects[row.slug] = { ...subject, hoodBenchmarkKey: row.neighbourhood ? `hood:${row.townSlug}:${row.neighbourhood}` : "" };
	}
	const selectedSubject = selectedRow ? homeSubjects[selectedRow.slug] ?? null : null;
	// Level-3 detail: one record per listing in this view, built from the published fields.
	const backHref = exploreHref({ basePath, filters: { ...modelView.filters, page: modelView.page }, units: explicitUnits });
	const detailLabels = detailStrings(locale, t, locationPrecisionNote(t));
	const details: Record<string, ListingDetail> = {};
	for (const row of population) {
		const original = populationListings.get(row.slug);
		if (!original) continue;
		details[row.slug] = buildListingDetail({
			listing: original,
			locale,
			units,
			fx,
			t,
			townMedianUsd: perSqm(placeOf(bundle, original.townSlug)),
			signals: bundle.signals,
			origin,
			detailHref: hrefs.detail(row.slug),
			backHref,
		});
	}
	const selectedListing = selectedRow ? populationListings.get(selectedRow.slug) ?? null : null;

	const rows: ExploreRowView[] = modelView.rows.map((row) => {
		const label = row.price.display ? (row.price.isFrom ? `${labels.from} ${row.price.display}` : row.price.display) : stateLabelFor(row.price.state, t);
		return {
			slug: row.slug,
			title: row.title,
			hoodLabel: row.hoodLabel,
			hoodKey: row.neighbourhood,
			town: row.townLabel || townName,
			townSlug: row.townSlug,
			typeLabel: row.typeLabels.length ? row.typeLabels.join(", ") : null,
			bedsLabel: row.bedrooms.display,
			sizeLabel: row.area.display,
			deliveryLabel: row.delivery,
			priceDisplay: label,
			priceState: row.price.state,
			priceStateLabel: stateLabelFor(row.price.state, t),
			isFrom: row.price.isFrom,
			priceSecondary: row.price.secondary,
			noCoords: !row.location.hasPin,
			selected: selectedRow?.slug === row.slug,
			exploreHref: hrefs.select(row.slug),
			detailHref: hrefs.detail(row.slug),
		};
	});

	const options = catalogue.options;
	const neighbourhoodChoices = townSlug ? options.neighbourhoods.filter((option) => option.townSlug === townSlug) : options.neighbourhoods;
	const hoodOptions: ExploreOption[] = [...neighbourhoodChoices]
		.map((option) => ({ value: option.label, label: option.label, count: option.count, current: option.label === modelView.filters.neighbourhood }))
		.sort((a, b) => (b.count ?? 0) - (a.count ?? 0) || a.label.localeCompare(b.label));
	// Use the exact catalogue string as the value (label and value are identical in the model).
	for (const option of hoodOptions) option.value = option.label;
	const cityOptions: ExploreOption[] = options.towns.map((option) => ({
		value: option.slug,
		label: townSlug === option.slug ? townName || option.label : option.label,
		count: option.count,
		current: option.slug === townSlug,
	}));
	const typeOptions: ExploreOption[] = options.types.map((option) => ({ value: option.value, label: option.label, count: option.count, current: option.value === modelView.filters.type }));
	const stateOptions: ExploreOption[] = options.states.map((option) => ({ value: option.value, label: stateLabelFor(option.value, t), count: option.count, current: option.value === modelView.filters.state }));
	const bedOptions: ExploreOption[] = options.bedrooms.map((option) => ({ value: String(option.value), label: option.label, count: option.count, current: option.value === modelView.filters.beds }));
	const sortOptions: ExploreOption[] = options.sorts.map((option) => ({ value: option.value, label: option.label, current: option.value === modelView.filters.sort }));

	const fxFresh = Boolean(modelView.fx.fresh && modelView.fx.conversionActive);
	const fxDate = modelView.fx.declaredAsOf ? formatFocusDateTime(modelView.fx.declaredAsOf, locale) ?? formatDate(modelView.fx.declaredAsOf, locale) : null;
	const fxRateLabel = fxFresh && modelView.fx.mxnPerUsd ? `1 ${modelView.fx.base || "USD"} = ${formatNumber(modelView.fx.mxnPerUsd, locale, 4)} MXN` : null;
	const fxDeclaredDisplay = modelView.fx.declaredAsOfDisplay ?? (modelView.fx.declaredAsOf ? formatDate(modelView.fx.declaredAsOf, locale) : null);
	const baseFxLine = modelView.fx.line || `${labels.fxSnapshot}: ${labels.missing.no_fx}`;
	const fxLine = !modelView.fx.fresh && modelView.fx.present && fxDeclaredDisplay ? `${baseFxLine} · ${es ? "Lote" : "Snapshot"} ${fxDeclaredDisplay}` : baseFxLine;

	const depth: "city" | "neighbourhood" | "home" = selectedSubject ? "home" : modelView.filters.neighbourhood ? "neighbourhood" : "city";
	const activeKey = selectedSubject
		? `home:${selectedSubject.slug}`
		: activeHood
			? activeHood.key
			: townSlug
				? `city:${townSlug}`
				: "region";
	const activeCoverageBenchmark = selectedSubject && activeHood ? activeHood : activeHood ? activeHood : cityBenchmark;

	const coverage: ExploreCoverage | null = townSlug ? {
		city: cityBenchmark,
		region: regionBenchmark,
		hood: activeHood,
		subject: selectedSubject,
		fxLine,
		fxDate,
		fxFresh,
		fxRateLabel,
		metricLabel: labels.metric,
		regionLabel: labels.region,
		precisionNote: locationPrecisionNote(t),
		labels: {
			listed: es ? "Publicados" : "Published",
			region: labels.region,
			city: labels.city,
			neighbourhood: labels.neighbourhood,
			listing: labels.listing,
			priced: labels.priced,
			withheld: es ? "Sin precio vigente" : "Without a current price",
			median: es ? "Mediana" : "Median",
			excluded: labels.excludes,
			noExcluded: labels.noExcluded,
			priceListThrough: labels.sourcePeriod,
			unavailable: labels.unavailable,
			from: labels.from,
			publishedStartingAsks: labels.publishedStartingAsks,
			notMarketIndex: labels.notMarketIndex,
			noTrends: labels.noTrends,
			fxSnapshot: labels.fxSnapshot,
			single: labels.single,
			oneListing: `1 ${labels.listing}`,
			statements: es ? "Solo precios solicitados publicados" : "Published starting asks only",
			coverage: es ? "Cobertura de precios" : "Price coverage",
			sourcePeriod: labels.sourcePeriod,
			priceList: labels.priceList,
		},
	} : null;

	let dashboard: ExploreView["dashboard"] = null;
	if (townSlug) {
		const benchmarkRows: { scope: string; key: string; label: string; sample: string; medianUsd: number | null; medianDisplay: string | null }[] = [
			{ scope: "region", key: regionBenchmark.key, label: regionBenchmark.label, sample: regionBenchmark.sample, medianUsd: regionBenchmark.medianUsd, medianDisplay: regionBenchmark.medianDisplay },
			{ scope: "city", key: cityBenchmark.key, label: cityBenchmark.label, sample: cityBenchmark.sample, medianUsd: cityBenchmark.medianUsd, medianDisplay: cityBenchmark.medianDisplay },
		];
		if (activeHood) benchmarkRows.push({ scope: "neighbourhood", key: activeHood.key, label: activeHood.label, sample: activeHood.sample, medianUsd: activeHood.medianUsd, medianDisplay: activeHood.medianDisplay });
		const values = [...benchmarkRows.map((row) => row.medianUsd), ...(selectedSubject?.askUsd !== null && selectedSubject?.askUsd !== undefined ? [selectedSubject.askUsd] : [])].filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value > 0);
		const upperRaw = values.length ? Math.max(...values) : null;
		let domainUsd: number | null = null;
		if (upperRaw !== null) {
			const exponent = Math.floor(Math.log10(upperRaw));
			for (let e = exponent - 1; e <= exponent + 2 && domainUsd === null; e += 1) {
				for (const multiplier of [1, 2, 5]) {
					const tick = multiplier * 10 ** e;
					if (tick > upperRaw) { domainUsd = tick; break; }
				}
			}
		}
		const xOf = (value: number | null) => value !== null && domainUsd && domainUsd > 0 ? Math.max(0, Math.min(100, (value / domainUsd) * 100)) : null;
		const rowsOut: NonNullable<ExploreView["dashboard"]>["rows"] = benchmarkRows.map((row) => ({
			kind: "benchmark",
			key: row.key,
			scope: row.scope,
			label: row.label,
			sample: row.sample,
			valueDisplay: row.medianDisplay ?? labels.unavailable,
			available: row.medianDisplay !== null,
			isFrom: false,
			isSelected: !selectedSubject && row.key === activeKey,
			xPercent: xOf(row.medianUsd),
		}));
		if (selectedSubject) {
			const sublabel = `1 ${labels.listing} · ${selectedSubject.available ? (selectedSubject.isFrom ? labels.from : labels.startingAsk) : selectedSubject.unavailableReason ?? labels.unavailable}`;
			rowsOut.push({
				kind: "home",
				key: `home:${selectedSubject.slug}`,
				scope: "home",
				label: selectedSubject.title,
				sublabel,
				valueDisplay: selectedSubject.available ? `${selectedSubject.isFrom ? `${labels.from} ` : ""}${selectedSubject.askDisplay}` : selectedSubject.askDisplay,
				available: selectedSubject.available,
				isFrom: selectedSubject.isFrom,
				isSelected: true,
				xPercent: xOf(selectedSubject.askUsd),
			});
		}
		const notes = [
			`${activeCoverageBenchmark.sample} · ${activeCoverageBenchmark.exclusionText} · ${labels.notMarketIndex}`,
			`${fxLine} · ${activeCoverageBenchmark.asOfDisplay ? `${labels.sourcePeriod} ${activeCoverageBenchmark.asOfDisplay}` : `${labels.sourcePeriod} ${labels.unavailable}`}`,
			`${precisionLabel("unknown", locale)} · ${labels.noVerifiedRooftop} · ${labels.noTrends}`,
		];
		dashboard = {
			rows: rowsOut,
			domainDisplay: moneyUsd(domainUsd, { units, fx, locale }),
			domainUsd,
			notes,
			depth,
			activeKey,
		};
	}

	const worldListings = population.map((row) => {
		const original = populationListings.get(row.slug);
		const coords = row.location.coordinates;
		return {
			slug: row.slug,
			title: row.title,
			lat: coords?.lat ?? original?.lat ?? null,
			lng: coords?.lng ?? original?.lng ?? null,
			neighbourhood: row.neighbourhood,
			hoodKey: row.neighbourhood,
			state: row.price.state,
			priceLabel: row.price.display ? (row.price.isFrom ? `${labels.from} ${row.price.display}` : row.price.display) : stateLabelFor(row.price.state, t),
		};
	});

	const strings = {
		filters: t.listings.filters,
		town: t.listings.town,
		neighbourhood: labels.neighbourhood,
		type: t.listings.type,
		state: t.listings.state,
		beds: t.listings.beds,
		sort: t.listings.sort,
		apply: t.common.apply,
		clear: t.common.clear,
		all: t.common.all,
		results: t.common.results,
		showing: t.listings.showing,
		of: t.common.of,
		listings: t.common.listings,
		previous: t.common.previous,
		next: t.common.next,
		page: t.common.page,
		empty: t.listings.empty,
		openWorld: es ? "Cargar mundo 3D" : "Load 3D world",
		worldNote: es ? "La vista HTML y los listados ya están disponibles." : "The HTML view and listings are already available.",
		worldLoading: es ? "Cargando el mundo…" : "Loading the world…",
		worldUnavailable: es ? "El mundo 3D no está disponible en este navegador. Puedes seguir explorando el catálogo." : "The 3D world is not available in this browser. You can keep exploring the catalogue.",
		worldFailed: es ? "El mundo 3D no pudo cargarse." : "The 3D world could not load.",
		worldWebgl: es ? "Este navegador no tiene WebGL activo." : "This browser has no active WebGL.",
		retry: es ? "Reintentar" : "Retry",
		selected: es ? "Seleccionado" : "Selected",
		openListing: t.workspace.openListing,
		fullDetails: es ? "Ver ficha completa" : "Open full details",
		noPhoto: es ? "Sin fotografía publicada" : "No photo published",
		precisionNote: locationPrecisionNote(t),
		dropped: es ? "Valores no válidos ignorados" : "Invalid values ignored",
		selectedWord: es ? "Seleccionado" : "Selected",
		noHood: t.workspace.noHood,
		from: labels.from,
		startingAsk: labels.startingAsk,
		unavailable: labels.unavailable,
		priceList: labels.priceList,
		priceListDate: es ? "Lista de precios" : "Price list",
		notMarketIndex: labels.notMarketIndex,
		listing: labels.listing,
		neighbourhood: labels.neighbourhood,
		sourceCurrencyNote: es ? "Moneda de origen" : "Source currency",
		coverage: es ? "Cobertura de precios" : "Price coverage",
		excludePrefix: labels.excludes,
		noExcluded: labels.noExcluded,
		priceListsThrough: labels.sourcePeriod,
		statements: coverage?.labels.statements ?? "",
		townLabel: t.common.town,
		bedsLabel: t.common.beds,
		sizeLabel: t.common.size,
		deliveryLabel: t.common.delivery,
		fullDetailsShort: es ? "Ficha completa" : "Full details",
		deltaUnavailable: t.focus.delta.unavailable,
		cityLabel: labels.city,
		regionLabel: labels.region,
		metricLabel: labels.metric,
		orderedListings: labels.orderedListings,
	};

	const payload = {
		locale,
		units,
		citySlug: townSlug ?? "",
		cityName: townName,
		homeHref: basePath,
		detailBase: hrefFor("/listings/", locale),
		explorePath: basePath,
		queryString,
		selectedSlug: selectedRow?.slug ?? null,
		filters: {
			city: townSlug,
			hood: modelView.filters.neighbourhood,
			type: modelView.filters.type,
			state: modelView.filters.state,
			beds: modelView.filters.beds,
			sort: modelView.filters.sort,
			page: modelView.page,
		},
		fxAsOf: modelView.fx.declaredAsOf,
		fxPresent: modelView.fx.present,
		fxFresh,
		fxLine,
		fxRate: fxFresh ? modelView.fx.mxnPerUsd : null,
		fxBase: modelView.fx.base ?? "USD",
		worldListings,
		worldModelled: isWorldModelled(townSlug),
		markerPoints: {} as Record<string, { x: number; y: number }>,
		region: regionBenchmark,
		city: cityBenchmark,
		hoods: hoodCoverage,
		homes: homeSubjects,
		details,
		detailStrings: detailLabels,
		hoodLabels,
		strings,
	};

	return {
		locale,
		units,
		t,
		fx,
		filters: {
			city: townSlug,
			hood: modelView.filters.neighbourhood,
			type: modelView.filters.type,
			state: modelView.filters.state,
			beds: modelView.filters.beds,
			sort: modelView.filters.sort,
			page: modelView.page,
			dev: selectedRow?.slug ?? null,
		},
		dropped: extraDropped,
		city: townSlug ? { slug: townSlug, name: townName, count: townSlug ? catalogue.rows.filter((row) => row.townSlug === townSlug).length : 0 } : null,
		missingCity,
		cities: cityOptions,
		hoodOptions,
		typeOptions,
		stateOptions,
		bedOptions,
		sortOptions,
		rows,
		total: modelView.total,
		page: modelView.page,
		pageCount: modelView.pageCount,
		pageSize,
		activeFilterCount: modelView.activeFilters,
		selected: selectedSubject,
		selectedListing,
		selectedDetailHtml: selectedRow && details[selectedRow.slug] ? renderListingDetail(details[selectedRow.slug], detailLabels) : null,
		detailBackHref: backHref,
		coverage,
		dashboard,
		hrefs,
		payload,
	};
}
