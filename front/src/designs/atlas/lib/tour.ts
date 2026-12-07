/**
 * The home tour: one development at a time, with the data that belongs to it.
 *
 * Order: listings with a fresh or stale price first, the ones with a recent pulse signal
 * before the rest, and towns alternating so two stops in a row are never the same place.
 * Everything here is a fact with its source: a missing field is omitted by the widget, never
 * shown as a dash.
 */
import type { Bundle } from "./data";
import { poiOf } from "./data";
import { copy as copyFor } from "./copy";
import {
	categoryLabel,
	convert,
	deliveryText,
	distanceMeters,
	formatDate,
	formatDistance,
	formatMoney,
	formatNumber,
	listingPerArea,
	perAreaCurrency,
	perAreaLabel,
	perAreaValue,
	perSqm,
	poiCategorySingular,
	priceView,
	propertyTypeLabel,
	text,
	type Fx,
	type Listing,
	type Locale,
	type Signal,
	type Units,
} from "./model";

export type TourStop = {
	slug: string;
	href: string;
	name: string;
	town: string;
	townSlug: string;
	price: string | null;
	priceCurrency: string | null;
	state: "fresh" | "stale" | "expired" | "unknown";
	stateLabel: string;
	stateNote: string | null;
	source: string | null;
	perArea: string | null;
	perAreaTitle: string | null;
	beds: string | null;
	delivery: string | null;
	effect: string | null;
	beach: string | null;
	beachSource: "listing" | "layer" | null;
	cenote: string | null;
	cenoteSource: "listing" | "layer" | null;
	/** The layer point, when the nearest place came from the town layer: the arc needs it. */
	beachPoint: { lng: number; lat: number; label: string } | null;
	cenotePoint: { lng: number; lat: number; label: string } | null;
	signal: string | null;
	lng: number;
	lat: number;
};

const CATEGORY = { beach: 3, cenote: 4 };

export type NearestPoi = { name: string | null; meters: number; source: "listing" | "layer"; lng?: number; lat?: number };

/**
 * The nearest place of a category: the listing's own POI metrics first (the pipeline writes
 * nearest_m / nearest_name per category), the town layer as the fallback. Straight-line.
 */
export function nearestPoi(bundle: Bundle, listing: Listing, category: "beach" | "cenote" | "restaurant" | "grocery", locale: Locale): NearestPoi | null {
	const metrics = listing.pois?.categories?.[category];
	if (metrics && typeof metrics.nearest_m === "number") {
		const name = text(metrics.nearest_name);
		// The listing's own metric carries the distance and name, not the point. The town layer
		// has the coordinates; join them by name so the readout can draw the arc.
		let point: { lng: number; lat: number } | null = null;
		const layer = poiOf(bundle, listing.townSlug);
		const index = CATEGORY[category as "beach" | "cenote"];
		if (layer && index !== undefined && name && listing.lat !== null && listing.lng !== null) {
			let best: { lng: number; lat: number; meters: number } | null = null;
			for (const candidate of layer.points) {
				if (candidate[2] !== index || text(candidate[4]) !== name) continue;
				const meters = distanceMeters(listing.lat, listing.lng, candidate[1], candidate[0]);
				if (!best || meters < best.meters) best = { lng: candidate[0], lat: candidate[1], meters };
			}
			if (best) point = { lng: best.lng, lat: best.lat };
		}
		return { name, meters: metrics.nearest_m, source: "listing", ...(point ?? {}) };
	}
	if (listing.lat === null || listing.lng === null) return null;
	const layer = poiOf(bundle, listing.townSlug);
	if (!layer) return null;
	const index = CATEGORY[category as "beach" | "cenote"];
	if (index === undefined) return null;
	let best: { name: string | null; meters: number; lng: number; lat: number } | null = null;
	for (const point of layer.points) {
		if (point[2] !== index) continue;
		const meters = distanceMeters(listing.lat, listing.lng, point[1], point[0]);
		if (!best || meters < best.meters) best = { name: text(point[4]), meters, lng: point[0], lat: point[1] };
	}
	return best ? { name: best.name, meters: best.meters, source: "layer", lng: best.lng, lat: best.lat } : null;
}

/** The distance first, then the name; an unnamed place says its category ("Beach · 720 m"). */
export function poiValue(nearest: NearestPoi | null, category: string, locale: Locale): string | null {
	if (!nearest) return null;
	const distance = formatDistance(nearest.meters, locale);
	const name = nearest.name?.trim();
	const categoryName = poiCategorySingular(category, locale);
	const bare = !name || name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase() === categoryName.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
	return bare ? distance : `${distance} · ${name}`;
}

function order(priced: Listing[], signals: Map<string, Signal>): Listing[] {
	const score = (listing: Listing) => signals.get(listing.sourceId)?.at ?? "";
	const sorted = [...priced].sort((a, b) => {
		const left = score(a);
		const right = score(b);
		if (left && !right) return -1;
		if (!left && right) return 1;
		return right.localeCompare(left);
	});
	// Alternate towns: round-robin over each town's list, keeping the recency order inside it.
	const buckets = new Map<string, Listing[]>();
	for (const listing of sorted) {
		const bucket = buckets.get(listing.townSlug) ?? [];
		bucket.push(listing);
		buckets.set(listing.townSlug, bucket);
	}
	const tour: Listing[] = [];
	let remaining = true;
	while (remaining) {
		remaining = false;
		for (const bucket of buckets.values()) {
			const next = bucket.shift();
			if (next) {
				tour.push(next);
				remaining = true;
			}
		}
	}
	return tour;
}

export function buildTour(bundle: Bundle, { fx, units, locale }: { fx: Fx | null; units: Units; locale: Locale }): TourStop[] {
	const t = copyFor(locale);
	const priced = bundle.listings.filter(
		(listing) => listing.priceFrom !== null && (listing.freshness === "fresh" || listing.freshness === "stale") && listing.lat !== null && listing.lng !== null,
	);
	const signals = new Map<string, Signal>();
	for (const signal of bundle.signals) {
		if (signal.listingSourceId && !signals.has(signal.listingSourceId)) signals.set(signal.listingSourceId, signal);
	}
	const places = new Map(bundle.places.map((place) => [place.townSlug, place]));
	const townsPerSqm = new Map<string, number | null>();
	const stops: TourStop[] = [];

	for (const listing of order(priced, signals)) {
		const place = places.get(listing.townSlug) ?? null;
		const view = priceView(listing, { units, fx, locale });
		const signal = signals.get(listing.sourceId) ?? null;
		const townMedian = perSqm(place);
		const area = listingPerArea(listing, townMedian, fx);
		let perArea: string | null = null;
		let perAreaTitle: string | null = null;
		if (area) {
			const basisLabel =
				area.basis === "typology"
					? locale === "es" ? "Mediana de tipologías publicadas" : "Median of published typologies"
					: locale === "es" ? "Precio de entrada por m²" : "Entry price per m²";
			perAreaTitle = `${basisLabel}: ${area.sourceCurrency} ${formatNumber(area.sourcePerM2, locale)}/m²`;
			if (fx?.fresh) {
				const shown = perAreaValue(area.usdPerM2, units, fx);
				const currency = perAreaCurrency(area.usdPerM2, units, fx);
				if (shown !== null) {
					const relation =
						area.comparisonPct === null
							? ""
							: Math.abs(area.comparisonPct) < 0.05
								? locale === "es" ? ` · igual a la mediana de ${listing.town}` : ` · level with the ${listing.town} median`
								: area.comparisonPct > 0
									? locale === "es" ? ` · ${formatNumber(area.comparisonPct, locale, 1)}% sobre la mediana de ${listing.town}` : ` · ${formatNumber(area.comparisonPct, locale, 1)}% above the ${listing.town} median`
									: locale === "es" ? ` · ${formatNumber(-area.comparisonPct, locale, 1)}% bajo la mediana de ${listing.town}` : ` · ${formatNumber(-area.comparisonPct, locale, 1)}% below the ${listing.town} median`;
					perArea = `${perAreaLabel(units, locale)} ${formatMoney(shown, currency, locale)}${relation}`;
				}
			} else {
				// A stale rate leaves the source per-m² in m²: the label must say m², not ft².
				perArea = `${t.common.perSqm} ${area.sourceCurrency} ${formatNumber(area.sourcePerM2, locale)}/m²`;
			}
		}

		let effect: string | null = null;
		const priceDelta = signal?.deltas?.find((delta) => typeof delta.change_pct === "number" && /price/i.test(delta.field ?? ""));
		if (priceDelta && typeof priceDelta.change_pct === "number") {
			const label = locale === "es" ? (priceDelta.label_es ?? priceDelta.label_en ?? "") : (priceDelta.label_en ?? priceDelta.label_es ?? "");
			effect = `${priceDelta.change_pct > 0 ? "+" : "−"}${formatNumber(Math.abs(priceDelta.change_pct), locale, 1)}% ${locale === "es" ? "desde la lista de precios" : "since the price list"}`;
		} else if (fx?.fresh && place?.facts?.price_change?.median_change_pct_usd != null) {
			const value = place.facts.price_change.median_change_pct_usd;
			effect = `${value > 0 ? "+" : "−"}${formatNumber(Math.abs(value), locale, 1)}% ${locale === "es" ? "desde la lista de precios" : "since the price list"}`;
		}

		const beds = listing.bedsMin !== null ? `${listing.bedsMin}${listing.bedsMax && listing.bedsMax !== listing.bedsMin ? `–${listing.bedsMax}` : ""} ${locale === "es" ? "recámaras" : "bedrooms"}` : null;
		const delivery = deliveryText(listing.delivery, listing.deliveryDate, locale);

		const beachPoi = nearestPoi(bundle, listing, "beach", locale);
		const cenotePoi = nearestPoi(bundle, listing, "cenote", locale);
		stops.push({
			slug: listing.slug,
			href: `${locale === "es" ? "/es" : ""}/listings/${listing.slug}`,
			name: listing.title,
			town: listing.town,
			townSlug: listing.townSlug,
			price: view.display,
			priceCurrency: view.currency,
			state: view.state,
			stateLabel:
				view.state === "fresh"
					? locale === "es" ? "Vigente" : "Fresh"
					: view.state === "stale"
						? locale === "es" ? "Desactualizado" : "Stale"
						: view.state === "expired"
							? locale === "es" ? "Vencido" : "Expired"
							: locale === "es" ? "Estado desconocido" : "Status unknown",
			stateNote: view.secondary ?? null,
			source: view.source,
			perArea,
			perAreaTitle,
			beds,
			delivery,
			effect,
			beach: poiValue(beachPoi, "beach", locale),
			beachSource: beachPoi?.source ?? null,
			cenote: poiValue(cenotePoi, "cenote", locale),
			cenoteSource: cenotePoi?.source ?? null,
			beachPoint: beachPoi?.lng !== undefined && beachPoi?.lat !== undefined ? { lng: beachPoi.lng, lat: beachPoi.lat, label: poiValue(beachPoi, "beach", locale) ?? "" } : null,
			cenotePoint: cenotePoi?.lng !== undefined && cenotePoi?.lat !== undefined ? { lng: cenotePoi.lng, lat: cenotePoi.lat, label: poiValue(cenotePoi, "cenote", locale) ?? "" } : null,
			signal: signal ? `${signal.headline} · ${formatDate(signal.at, locale)}` : null,
			lng: listing.lng!,
			lat: listing.lat!,
		});
	}
	return stops;
}

export function tourFigure(figure: string | number, locale: Locale): string {
	return formatNumber(Number(figure), locale);
}

export { categoryLabel, propertyTypeLabel };
