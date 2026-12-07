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
import {
	categoryLabel,
	convert,
	distanceMeters,
	formatDate,
	formatDistance,
	formatMoney,
	formatNumber,
	perAreaCurrency,
	perAreaLabel,
	perAreaValue,
	perSqm,
	priceView,
	propertyTypeLabel,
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
	price: string | null;
	state: "fresh" | "stale" | "expired" | "unknown";
	stateLabel: string;
	stateNote: string | null;
	source: string | null;
	perArea: string | null;
	beds: string | null;
	delivery: string | null;
	effect: string | null;
	beach: string | null;
	cenote: string | null;
	signal: string | null;
	lng: number;
	lat: number;
};

const CATEGORY = { beach: 3, cenote: 4 };

function nearest(bundle: Bundle, listing: Listing, category: "beach" | "cenote", locale: Locale): string | null {
	if (listing.lat === null || listing.lng === null) return null;
	const layer = poiOf(bundle, listing.townSlug);
	if (!layer) return null;
	const index = CATEGORY[category];
	let best: { name: string; meters: number } | null = null;
	for (const point of layer.points) {
		if (point[2] !== index) continue;
		const meters = distanceMeters(listing.lat, listing.lng, point[1], point[0]);
		if (!best || meters < best.meters) best = { name: point[4], meters };
	}
	if (!best) return null;
	const distance = formatDistance(best.meters, locale);
	return best.name ? `${distance} · ${best.name}` : distance;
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
		let perArea: string | null = null;
		if (fx?.fresh && townMedian !== null) {
			const key = Object.keys(listing.pricePerSqm?.values ?? {})[0];
			const native = key ? listing.pricePerSqm?.values[key] : undefined;
			const usdPerM2 = native !== undefined ? convert(native, listing.pricePerSqm?.currency ?? listing.currency, "USD", fx) : null;
			if (usdPerM2 !== null) {
				const shown = perAreaValue(usdPerM2, units, fx);
				const currency = perAreaCurrency(usdPerM2, units, fx);
				const delta = Math.round(((usdPerM2 - townMedian) / townMedian) * 1000) / 10;
				const relation =
					delta === 0
						? locale === "es" ? "igual a la mediana del destino" : "level with the town median"
						: delta > 0
							? locale === "es" ? `${formatNumber(delta, locale, 1)}% sobre la mediana del destino` : `${formatNumber(delta, locale, 1)}% above the town median`
							: locale === "es" ? `${formatNumber(-delta, locale, 1)}% bajo la mediana del destino` : `${formatNumber(-delta, locale, 1)}% below the town median`;
				if (shown !== null) perArea = `${perAreaLabel(units, locale)} ${formatMoney(shown, currency, locale)} · ${relation}`;
			}
		}

		let effect: string | null = null;
		const priceDelta = signal?.deltas?.find((delta) => typeof delta.change_pct === "number" && /price/i.test(delta.field ?? ""));
		if (priceDelta && typeof priceDelta.change_pct === "number") {
			const label = locale === "es" ? (priceDelta.label_es ?? priceDelta.label_en ?? "") : (priceDelta.label_en ?? priceDelta.label_es ?? "");
			effect = `${label} ${priceDelta.change_pct > 0 ? "+" : ""}${formatNumber(priceDelta.change_pct, locale, 1)}%`;
		} else if (fx?.fresh && place?.facts?.price_change?.median_change_pct_usd != null) {
			const value = place.facts.price_change.median_change_pct_usd;
			effect = `${value > 0 ? "+" : ""}${formatNumber(value, locale, 1)}% USD`;
		}

		const beds = listing.bedsMin !== null ? `${listing.bedsMin}${listing.bedsMax && listing.bedsMax !== listing.bedsMin ? `–${listing.bedsMax}` : ""} ${locale === "es" ? "recámaras" : "bedrooms"}` : null;
		const delivery = listing.delivery
			? `${listing.delivery === "ready" ? (locale === "es" ? "Terminado" : "Ready") : listing.delivery === "under_construction" ? (locale === "es" ? "En construcción" : "Under construction") : listing.delivery === "presale" ? (locale === "es" ? "Preventa" : "Presale") : (locale === "es" ? "Estado desconocido" : "Status unknown")}${listing.deliveryDate ? ` · ${listing.deliveryDate}` : ""}`
			: null;

		stops.push({
			slug: listing.slug,
			href: `${locale === "es" ? "/es" : ""}/listings/${listing.slug}`,
			name: listing.title,
			town: listing.town,
			price: view.display,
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
			beds,
			delivery,
			effect,
			beach: nearest(bundle, listing, "beach", locale),
			cenote: nearest(bundle, listing, "cenote", locale),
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
