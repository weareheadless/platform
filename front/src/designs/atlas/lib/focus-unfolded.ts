/**
 * Pure server-side view model for the P03 Unfolded scale and phone sheet.
 *
 * The snapshot and every benchmark are computed from the complete deduplicated published
 * listings with the committed rules in focus-metrics.ts (never PlaceFacts, never SSR cards
 * as a denominator, never concept numbers). The output is serialisable and DOM-free: the
 * Astro components render it verbatim, and the unit tests exercise the exact same values.
 */
import {
	benchmarkSampleLabel,
	benchmarkStatus,
	benchmarkStatusLabel,
	buildFocusSnapshot,
	canonicalFocusId,
	classifyFocusListing,
	dedupeFocusListings,
	focusBenchmark,
	focusDelta,
	focusSubject,
	formatFocusMoney,
	missingReasonLabel,
	precisionLabel,
	scopeKey,
	type Benchmark,
	type BenchmarkScope,
	type BenchmarkStatus,
	type Depth,
	type FocusDelta,
	type FocusListing,
	type FocusPrecision,
	type FocusScopeRef,
	type FocusSubject,
} from "./focus-metrics.ts";
import { hoodLabelFromKey } from "./hood-key.ts";
import { defaultUnits, displayUsd, formatDate, formatMoneyHonest, formatNumber, instant, text, type Fx, type Locale, type Units } from "./model.ts";
import { copy } from "./copy.ts";

export type FocusCardRef = {
	slug: string;
	name: string;
	hoodKey: string | null;
	hoodLabel: string | null;
};

export type FocusEntryRef =
	| { kind: "city"; townSlug: string; href: string }
	| { kind: "hood"; hoodKey: string; href: string };

export type FocusEntryView = {
	key: string;
	label: string;
	href: string;
	total: number;
	priced: number;
	medianUsd: number | null;
	medianDisplay: string | null;
	sample: string;
	status: BenchmarkStatus;
	statusLabel: string | null;
	asOf: string | null;
	asOfDisplay: string | null;
	isCurrent: boolean;
};

export type FocusBenchmarkView = {
	scope: BenchmarkScope;
	key: string;
	label: string;
	total: number;
	priced: number;
	medianUsd: number | null;
	medianDisplay: string | null;
	sample: string;
	status: BenchmarkStatus;
	statusLabel: string | null;
	asOf: string | null;
	asOfDisplay: string | null;
	missing: { reason: string; count: number; label: string }[];
};

export type FocusRowView = {
	kind: "benchmark" | "home";
	scope: Depth;
	key: string;
	label: string;
	sublabel: string;
	valueUsd: number | null;
	valueDisplay: string;
	available: boolean;
	isFrom: boolean;
	isSelected: boolean;
	xPercent: number | null;
	labelSide: "left" | "right";
};

export type FocusSubjectView = {
	slug: string;
	title: string;
	href: string;
	askUsd: number | null;
	askDisplay: string;
	available: boolean;
	unavailableReason: string | null;
	isFrom: boolean;
	precision: FocusPrecision;
	precisionLabel: string;
	areaKey: string | null;
	areaLabel: string | null;
	noVerifiedRooftop: boolean;
	priceSheetDate: string | null;
	priceSheetDateDisplay: string | null;
	sourceAskDisplay: string | null;
	delta: {
		pct: number | null;
		formatted: string | null;
		direction: FocusDelta["direction"];
		text: string | null;
		caption: string | null;
	};
	rawSubject: FocusSubject | null;
};

export type FocusHomeLink = {
	slug: string;
	title: string;
	href: string;
	askUsd: number | null;
	askDisplay: string;
	isFrom: boolean;
	isSelected: boolean;
	available: boolean;
};

export type FocusUnfoldedPayload = {
	depth: Depth;
	populationKey: string;
	metric: string;
	filterKey: string;
	fxAsOf: string | null;
	currency: string;
	domainUsd: [number, number] | null;
	benchmarks: Benchmark[];
	subject: FocusSubject | null;
	firstHome: FocusSubject | null;
};

export type FocusUnfoldedView = {
	depth: Depth;
	locale: Locale;
	units: Units;
	populationKey: string;
	metric: string;
	filterKey: string;
	fxAsOf: string | null;
	fxAsOfDisplay: string | null;
	fxLine: string;
	currency: string;
	domainUsd: [number, number] | null;
	domainDisplay: string | null;
	region: FocusBenchmarkView;
	city: FocusBenchmarkView | null;
	neighbourhood: FocusBenchmarkView | null;
	rows: FocusRowView[];
	entriesKind: "city" | "hood" | null;
	entries: FocusEntryView[];
	subject: FocusSubjectView | null;
	firstHome: FocusSubjectView | null;
	homes: FocusHomeLink[];
	links: { region: string; city: string | null; hood: string | null; home: string | null };
	cityName: string | null;
	hoodLabel: string | null;
	selectedHoodKey: string | null;
	labels: {
		region: string;
		city: string;
		neighbourhood: string;
		home: string;
		askingPrice: string;
		publishedStartingAsks: string;
		startingAsk: string;
		oneListing: string;
		from: string;
		unavailable: string;
		notMarketIndex: string;
		noTrends: string;
		fxSnapshot: string;
		excludes: string;
		noExcluded: string;
		priceListsThrough: string;
		priceList: string;
		approxArea: string;
		noVerifiedRooftop: string;
		singleObservation: string;
		oneObsNotApplicable: string;
		smallSample: string;
		cityEntries: string;
		hoodEntries: string;
		orderedListings: string;
		firstListing: string;
		viewProperty: string;
		read: string;
		compareAdd: string;
	};
	payload: FocusUnfoldedPayload;
};

export type FocusUnfoldedHrefs = {
	region: string;
	city(townSlug: string): string;
	hood(townSlug: string, hoodKey: string): string;
	home(townSlug: string, hoodKey: string | null, slug: string): string;
};

export type FocusUnfoldedOptions = {
	listings: FocusListing[];
	locale: Locale;
	fx: Fx | null;
	units?: Units;
	depth: Depth;
	citySlug?: string | null;
	hoodKey?: string | null;
	selectedSlug?: string | null;
	selectedHref?: string | null;
	cards?: FocusCardRef[];
	entries?: FocusEntryRef[];
	hrefs: FocusUnfoldedHrefs;
	townLabels?: Record<string, string>;
	regionLabel?: string;
	filterKey?: string;
};

function focusDateTime(value: string | null | undefined, locale: Locale): string | null {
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

function money(usd: number | null, options: Pick<FocusUnfoldedOptions, "units" | "fx" | "locale">): string | null {
	return formatFocusMoney(usd, { units: options.units ?? defaultUnits(options.locale), fx: options.fx, locale: options.locale });
}

function asOfDisplay(value: string | null, locale: Locale): string | null {
	return value ? formatDate(value, locale) || null : null;
}

function benchmarkView(benchmark: Benchmark, options: Pick<FocusUnfoldedOptions, "units" | "fx" | "locale">): FocusBenchmarkView {
	const missing = Object.entries(benchmark.missing)
		.filter(([, count]) => count > 0)
		.map(([reason, count]) => ({ reason, count, label: missingReasonLabel(reason, options.locale) }));
	return {
		scope: benchmark.scope,
		key: benchmark.key,
		label: benchmark.label,
		total: benchmark.total,
		priced: benchmark.priced,
		medianUsd: benchmark.medianUsd,
		medianDisplay: money(benchmark.medianUsd, options),
		sample: benchmarkSampleLabel(benchmark, options.locale),
		status: benchmarkStatus(benchmark),
		statusLabel: benchmarkStatusLabel(benchmark, options.locale),
		asOf: benchmark.asOf,
		asOfDisplay: asOfDisplay(benchmark.asOf, options.locale),
		missing,
	};
}

function sourceAskDisplay(listing: FocusListing, locale: Locale): string | null {
	const currency = text(listing.currency);
	const from = listing.priceFrom;
	if (!currency || typeof from !== "number" || !Number.isFinite(from) || from <= 0) return null;
	const to = typeof listing.priceTo === "number" && Number.isFinite(listing.priceTo) && listing.priceTo > from ? listing.priceTo : null;
	return `${currency} ${formatNumber(from, locale)}${to !== null ? `–${formatNumber(to, locale)}` : ""}`;
}

function labelSideFor(pct: number | null): "left" | "right" {
	return pct !== null && pct > 64 ? "left" : "right";
}

/** Geometry for one value on a zero-based common scale: x percent of the track from origin. */
export function focusScaleGeometry(valueUsd: number | null | undefined, domainUsd: [number, number] | null): { xPercent: number | null; labelSide: "left" | "right" } {
	if (!domainUsd || !(domainUsd[1] > 0) || typeof valueUsd !== "number" || !Number.isFinite(valueUsd) || valueUsd < 0) {
		return { xPercent: null, labelSide: "right" };
	}
	const xPercent = Math.max(0, Math.min(100, (valueUsd / domainUsd[1]) * 100));
	return { xPercent, labelSide: labelSideFor(xPercent) };
}

function subjectView(
	listing: FocusListing | null,
	options: Pick<FocusUnfoldedOptions, "units" | "fx" | "locale">,
	input: { href: string; neighbourhoodMedianUsd: number | null; title?: string | null },
): FocusSubjectView | null {
	if (!listing) return null;
	const locale = options.locale;
	const subject = focusSubject(listing, { fx: options.fx });
	if (!subject) return null;
	const eligibility = classifyFocusListing(listing, options.fx);
	const delta = focusDelta(subject.askUsd, input.neighbourhoodMedianUsd);
	const labels = copy(locale).focus;
	const areaKey = subject.areaKey;
	const hoodKeyPart = areaKey ? areaKey.split(":").slice(2).join(":") : "";
	const areaLabel = hoodKeyPart ? hoodLabelFromKey(hoodKeyPart) : null;
	const townName = text(listing.town) ?? text(listing.townSlug);
	const precision = subject.precision;
	const sourceDate = text(listing.priceSheetDate);
	return {
		slug: subject.slug,
		title: text(input.title) ?? text(listing.title) ?? subject.slug,
		href: input.href,
		askUsd: subject.askUsd,
		askDisplay: money(subject.askUsd, options) ?? labels.unavailable,
		available: subject.askUsd !== null,
		unavailableReason: eligibility.eligible ? null : missingReasonLabel(eligibility.reason, locale),
		isFrom: subject.isFrom,
		precision,
		precisionLabel: precisionLabel(precision, locale),
		areaKey,
		areaLabel: areaLabel ?? townName,
		noVerifiedRooftop: precision !== "exact",
		priceSheetDate: sourceDate,
		priceSheetDateDisplay: asOfDisplay(sourceDate, locale),
		sourceAskDisplay: sourceAskDisplay(listing, locale),
		delta: {
			pct: delta.pct,
			formatted: delta.formatted,
			direction: delta.direction,
			text: delta.formatted && delta.direction ? `${delta.formatted} ${labels.delta[delta.direction]}` : null,
			caption: delta.direction ? labels.delta[delta.direction] : null,
		},
		rawSubject: subject,
	};
}

function effectiveDepth(input: Pick<FocusUnfoldedOptions, "depth" | "hoodKey">, subject: FocusSubjectView | null): Depth {
	if (input.depth === "home" && !subject) return input.hoodKey ? "neighbourhood" : "city";
	return input.depth;
}

/**
 * Build the complete P03 focus view and its compact serialisable payload from the full
 * published listings. Invalid selections degrade to the nearest coherent depth and never
 * fabricate a subject, ask or location.
 */
export function buildFocusUnfoldedView(options: FocusUnfoldedOptions): FocusUnfoldedView {
	const locale = options.locale;
	const units = options.units ?? defaultUnits(locale);
	const labelsCopy = copy(locale).focus;
	const prepared = dedupeFocusListings(options.listings);
	const bySlug = new Map<string, FocusListing>();
	for (const row of prepared) if (text(row.slug)) bySlug.set(row.slug!, row);
	const bySource = new Map<string, FocusListing>();
	for (const row of prepared) bySource.set(canonicalFocusId(row), row);

	const citySlug = text(options.citySlug);
	const hoodKeyRaw = text(options.hoodKey);
	const selectedSlug = text(options.selectedSlug);
	const selectedRow = selectedSlug ? bySlug.get(selectedSlug) ?? bySource.get(selectedSlug) ?? null : null;
	const optionsForMetrics = {
		locale,
		fx: options.fx,
		units,
		regionLabel: options.regionLabel ?? labelsCopy.region,
		townLabels: options.townLabels,
		filterKey: options.filterKey ?? "all",
	};
	const neighbourhoodKey = citySlug && hoodKeyRaw ? `hood:${citySlug}:${hoodKeyRaw}` : null;
	const hoodBenchmarkRaw = neighbourhoodKey
		? focusBenchmark({ scope: "neighbourhood", townSlug: citySlug!, hoodKey: hoodKeyRaw! }, options.listings, optionsForMetrics)
		: null;
	const requestedDepth = options.depth;
	let subjectHref = options.selectedHref;
	if (!subjectHref && selectedRow && citySlug) {
		subjectHref = options.hrefs.home(citySlug, hoodKeyRaw, selectedRow.slug);
	}
	let subject = selectedRow
		? subjectView(selectedRow, { units, fx: options.fx, locale }, {
				href: subjectHref ?? "",
				neighbourhoodMedianUsd: hoodBenchmarkRaw?.medianUsd ?? null,
			})
		: null;
	const depth = effectiveDepth({ depth: requestedDepth, hoodKey: hoodKeyRaw }, subject);
	if (depth !== "home") subject = null;

	const scopes: FocusScopeRef[] = [{ scope: "region" }];
	if (citySlug && (depth === "city" || depth === "neighbourhood" || depth === "home")) scopes.push({ scope: "city", townSlug: citySlug });
	if (neighbourhoodKey && (depth === "neighbourhood" || depth === "home")) scopes.push({ scope: "neighbourhood", townSlug: citySlug!, hoodKey: hoodKeyRaw! });

	// Visible sibling asks: only where home rows/previews are actually visible (hood/home).
	const visibleCards = depth === "neighbourhood" || depth === "home" ? (options.cards ?? []) : [];
	const domainValues: number[] = [];
	for (const card of visibleCards) {
		const row = bySlug.get(card.slug) ?? bySource.get(card.slug);
		if (!row) continue;
		const eligibility = classifyFocusListing(row, options.fx);
		if (eligibility.eligible) domainValues.push(eligibility.usd);
	}
	if (subject?.askUsd !== null && subject?.askUsd !== undefined) domainValues.push(subject.askUsd);

	const visibleSnapshot = buildFocusSnapshot(options.listings, { ...optionsForMetrics, scopes, domainValues });
	const benchmarkFor = (ref: FocusScopeRef) => visibleSnapshot.benchmarks.find((entry) => entry.key === scopeKey(ref)) ?? null;
	const regionRaw = benchmarkFor({ scope: "region" });
	const cityRaw = citySlug && scopes.some((ref) => ref.scope === "city") ? benchmarkFor({ scope: "city", townSlug: citySlug }) : null;
	const hoodRaw = neighbourhoodKey && scopes.some((ref) => ref.scope === "neighbourhood")
		? benchmarkFor({ scope: "neighbourhood", townSlug: citySlug!, hoodKey: hoodKeyRaw! })
		: null;

	if (!regionRaw) throw new Error("focus view requires the region benchmark");
	const region = benchmarkView(regionRaw, { units, fx: options.fx, locale });
	const city = cityRaw ? benchmarkView(cityRaw, { units, fx: options.fx, locale }) : null;
	const neighbourhood = hoodRaw ? benchmarkView(hoodRaw, { units, fx: options.fx, locale }) : null;

	const rows: FocusRowView[] = [];
	const addBenchmarkRow = (view: FocusBenchmarkView) => {
		const geometry = focusScaleGeometry(view.medianUsd, visibleSnapshot.domainUsd);
		rows.push({
			kind: "benchmark",
			scope: view.scope,
			key: view.key,
			label: view.label,
			sublabel: view.sample,
			valueUsd: view.medianUsd,
			valueDisplay: view.medianDisplay ?? labelsCopy.unavailable,
			available: view.medianDisplay !== null,
			isFrom: false,
			isSelected: false,
			...geometry,
		});
	};
	addBenchmarkRow(region);
	if (city) addBenchmarkRow(city);
	if (neighbourhood) addBenchmarkRow(neighbourhood);
	if (subject) {
		const geometry = focusScaleGeometry(subject.askUsd, visibleSnapshot.domainUsd);
		const fromLabel = labelsCopy.from;
		const sublabel = `1 ${labelsCopy.listing} · ${subject.askUsd !== null ? (subject.isFrom ? fromLabel : labelsCopy.startingAsk) : subject.unavailableReason ?? labelsCopy.unavailable}`;
		rows.push({
			kind: "home",
			scope: "home",
			key: `home:${subject.slug}`,
			label: subject.title,
			sublabel,
			valueUsd: subject.askUsd,
			valueDisplay: subject.askUsd !== null && subject.isFrom ? `${fromLabel} ${subject.askDisplay}` : subject.askDisplay,
			available: subject.available,
			isFrom: subject.isFrom,
			isSelected: true,
			...geometry,
		});
	}

	// Entries: the next real thing at this depth (cities from the coast, neighbourhoods in a town).
	const entries: FocusEntryView[] = [];
	let entriesKind: "city" | "hood" | null = null;
	if (options.entries?.length) {
		entriesKind = options.entries[0]!.kind;
		for (const entry of options.entries) {
			const ref: FocusScopeRef =
				entry.kind === "city"
					? { scope: "city", townSlug: entry.townSlug }
					: { scope: "neighbourhood", townSlug: citySlug ?? "", hoodKey: entry.hoodKey };
			if (!entry.kind || (entry.kind === "hood" && !citySlug)) continue;
			const benchmark = focusBenchmark(ref, options.listings, optionsForMetrics);
			const view = benchmarkView(benchmark, { units, fx: options.fx, locale });
			entries.push({
				key: view.key,
				label: view.label,
				href: entry.href,
				total: view.total,
				priced: view.priced,
				medianUsd: view.medianUsd,
				medianDisplay: view.medianDisplay,
				sample: view.sample,
				status: view.status,
				statusLabel: view.statusLabel,
				asOf: view.asOf,
				asOfDisplay: view.asOfDisplay,
				isCurrent:
					entry.kind === "hood"
						? Boolean(hoodKeyRaw && entry.hoodKey === hoodKeyRaw)
						: Boolean(citySlug && entry.townSlug === citySlug),
			});
		}
	}

	// Home list (ordered as the catalogue delivers it) for neighbourhood and home depths.
	const homes: FocusHomeLink[] = [];
	if ((depth === "neighbourhood" || depth === "home") && citySlug) {
		for (const card of options.cards ?? []) {
			const row = bySlug.get(card.slug) ?? bySource.get(card.slug);
			if (!row) continue;
			const view = subjectView(row, { units, fx: options.fx, locale }, {
				href: options.hrefs.home(citySlug, card.hoodKey ?? hoodKeyRaw ?? null, card.slug),
				neighbourhoodMedianUsd: null,
				title: card.name,
			});
			const ask = view?.askUsd ?? null;
			const eligible = classifyFocusListing(row, options.fx);
			homes.push({
				slug: card.slug,
				title: card.name,
				href: view?.href ?? options.hrefs.home(citySlug, card.hoodKey ?? hoodKeyRaw ?? null, card.slug),
				askUsd: ask,
				askDisplay: ask !== null ? money(ask, { units, fx: options.fx, locale }) ?? labelsCopy.unavailable : eligible.eligible ? labelsCopy.unavailable : missingReasonLabel(eligible.reason, locale),
				isFrom: view?.isFrom ?? false,
				isSelected: subject?.slug === card.slug,
				available: ask !== null,
			});
		}
	}

	let firstHome: FocusSubjectView | null = null;
	if (depth === "neighbourhood") {
		const firstCard = options.cards?.[0];
		const firstRow = firstCard ? bySlug.get(firstCard.slug) ?? bySource.get(firstCard.slug) ?? null : null;
		if (firstCard && firstRow && citySlug) {
			firstHome = subjectView(firstRow, { units, fx: options.fx, locale }, {
				href: options.hrefs.home(citySlug, firstCard.hoodKey ?? hoodKeyRaw ?? null, firstCard.slug),
				neighbourhoodMedianUsd: hoodRaw?.medianUsd ?? null,
				title: firstCard.name,
			});
		}
	}

	const fxAsOf = visibleSnapshot.fxAsOf;
	const fxText = fxAsOf
		? `${labelsCopy.fxSnapshot} ${focusDateTime(fxAsOf, locale) ?? formatDate(fxAsOf, locale)}${options.fx?.fresh && options.fx.rates?.MXN ? ` · 1 ${options.fx.base || "USD"} = ${formatNumber(options.fx.rates.MXN, locale, 4)} MXN` : ""}`
		: `${labelsCopy.fxSnapshot}: ${labelsCopy.missing.no_fx}`;
	const displayCurrency = displayUsd(1, units, options.fx).currency;
	const townLabel = citySlug && cityRaw ? cityRaw.label : null;
	const hoodLabel = hoodRaw ? hoodRaw.label : hoodKeyRaw ? hoodLabelFromKey(hoodKeyRaw) : null;

	const payload: FocusUnfoldedPayload = {
		depth,
		populationKey: visibleSnapshot.populationKey,
		metric: visibleSnapshot.metric,
		filterKey: visibleSnapshot.filterKey,
		fxAsOf: visibleSnapshot.fxAsOf,
		currency: visibleSnapshot.currency,
		domainUsd: visibleSnapshot.domainUsd,
		benchmarks: [regionRaw, cityRaw, hoodRaw].filter((entry): entry is Benchmark => Boolean(entry)),
		subject: subject?.rawSubject ?? null,
		firstHome: firstHome?.rawSubject ?? null,
	};

	return {
		depth,
		locale,
		units,
		populationKey: visibleSnapshot.populationKey,
		metric: visibleSnapshot.metric,
		filterKey: visibleSnapshot.filterKey,
		fxAsOf,
		fxAsOfDisplay: fxAsOf ? focusDateTime(fxAsOf, locale) ?? asOfDisplay(fxAsOf, locale) : null,
		fxLine: fxText,
		currency: displayCurrency,
		domainUsd: visibleSnapshot.domainUsd,
		domainDisplay: visibleSnapshot.domainUsd ? money(visibleSnapshot.domainUsd[1], { units, fx: options.fx, locale }) : null,
		region,
		city,
		neighbourhood,
		rows,
		entriesKind,
		entries,
		subject,
		firstHome,
		homes,
		links: {
			region: options.hrefs.region,
			city: citySlug ? options.hrefs.city(citySlug) : null,
			hood: citySlug && hoodKeyRaw ? options.hrefs.hood(citySlug, hoodKeyRaw) : null,
			home: subject ? subject.href : null,
		},
		cityName: townLabel,
		hoodLabel,
		selectedHoodKey: hoodKeyRaw,
		labels: {
			region: labelsCopy.region,
			city: copy(locale).focus.city,
			neighbourhood: copy(locale).focus.neighbourhood,
			home: copy(locale).focus.home,
			askingPrice: labelsCopy.metric,
			publishedStartingAsks: labelsCopy.publishedStartingAsks,
			startingAsk: labelsCopy.startingAsk,
			oneListing: `1 ${labelsCopy.listing}`,
			from: labelsCopy.from,
			unavailable: labelsCopy.unavailable,
			notMarketIndex: labelsCopy.notMarketIndex,
			noTrends: labelsCopy.noTrends,
			fxSnapshot: labelsCopy.fxSnapshot,
			excludes: labelsCopy.excludes,
			noExcluded: labelsCopy.noExcluded,
			priceListsThrough: labelsCopy.sourcePeriod,
			priceList: labelsCopy.priceList,
			approxArea: labelsCopy.precision.area,
			noVerifiedRooftop: labelsCopy.noVerifiedRooftop,
			singleObservation: labelsCopy.single,
			oneObsNotApplicable: labelsCopy.oneObsNotApplicable,
			smallSample: labelsCopy.smallSample,
			cityEntries: labelsCopy.cityEntries,
			hoodEntries: labelsCopy.hoodEntries,
			orderedListings: labelsCopy.orderedListings,
			firstListing: labelsCopy.firstListing,
			viewProperty: copy(locale).workspace.openListing,
			read: labelsCopy.read,
			compareAdd: copy(locale).workspace.compareAdd,
		},
		payload,
	};
}

/** Small text helpers the Astro view uses; kept pure so the tests can assert the same text. */
export function focusExclusionText(benchmark: FocusBenchmarkView, locale: Locale): string {
	const labels = copy(locale).focus;
	if (!benchmark.missing.length) return labels.noExcluded;
	return `${labels.excludes} ${benchmark.missing.map((entry) => `${formatNumber(entry.count, locale)} ${entry.label}`).join(" · ")}`;
}

export function focusSampleShort(benchmark: FocusBenchmarkView, locale: Locale): string {
	return `${formatNumber(benchmark.priced, locale)}/${formatNumber(benchmark.total, locale)} ${copy(locale).focus.priced}`;
}

export function focusSubjectMeta(subject: FocusSubjectView, locale: Locale): string {
	const labels = copy(locale).focus;
	const parts: string[] = [];
	if (subject.priceSheetDateDisplay) parts.push(`${labels.priceList} ${subject.priceSheetDateDisplay}`);
	if (subject.sourceAskDisplay) parts.push(subject.sourceAskDisplay);
	return parts.join(" · ");
}

export function focusCleanMoney(usd: number | null, units: Units, fx: Fx | null, locale: Locale): string | null {
	return formatFocusMoney(usd, { units, fx, locale });
}

export { displayUsd };
