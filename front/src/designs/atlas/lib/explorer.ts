/**
 * The Explorer: the coast as the page, then one city at a time.
 *
 * Everything here is drawn from the catalogue that already exists: the towns that have a
 * published listing, the listings themselves, and their own POI records. Nothing is guessed:
 * a card without coordinates stays in the list and simply has no pin; a neighbourhood filter
 * only appears for locality names the catalogue actually carries for that city.
 */
import { placeOf, poiOf, townsWithListings, type Bundle } from "./data";
import {
	deliveryText,
	formatDistance,
	priceView,
	text,
	type Fx,
	type Locale,
	type Listing,
	type Media,
	type Units,
} from "./model";
import { nearestPoi, poiValue } from "./tour";

export type ExplorerPoint = { lng: number; lat: number; label: string };

export type ExplorerCard = {
	slug: string;
	name: string;
	town: string;
	townSlug: string;
	href: string;
	price: string | null;
	currency: string | null;
	state: string;
	delivery: string | null;
	neighbourhood: string | null;
	lng: number | null;
	lat: number | null;
	photo: Media | null;
	beach: string | null;
	cenote: string | null;
	beachPoint: ExplorerPoint | null;
	cenotePoint: ExplorerPoint | null;
	pois: ExplorerPoint[];
};

export type ExplorerCity = {
	slug: string;
	name: string;
	count: number;
	center: [number, number] | null;
	bounds: [[number, number], [number, number]] | null;
	neighbourhoods: string[];
	cards: ExplorerCard[];
};

const CATEGORIES = ["beach", "cenote", "restaurant", "grocery"] as const;

function cardOf(bundle: Bundle, listing: Listing, options: { fx: Fx | null; units: Units; locale: Locale }): ExplorerCard {
	const view = priceView(listing, options);
	const beach = nearestPoi(bundle, listing, "beach", options.locale);
	const cenote = nearestPoi(bundle, listing, "cenote", options.locale);
	const pois: ExplorerPoint[] = [];
	for (const category of CATEGORIES) {
		const nearest = nearestPoi(bundle, listing, category, options.locale);
		if (!nearest || nearest.lng === undefined || nearest.lat === undefined) continue;
		pois.push({ lng: nearest.lng, lat: nearest.lat, label: poiValue(nearest, category, options.locale) ?? category });
	}
	return {
		slug: listing.slug,
		name: listing.title,
		town: listing.town,
		townSlug: listing.townSlug,
		href: `${options.locale === "es" ? "/es" : ""}/listings/${listing.slug}`,
		price: view.display,
		currency: view.currency,
		state: view.state,
		delivery: deliveryText(listing.delivery, listing.deliveryDate, options.locale),
		neighbourhood: listing.neighbourhood,
		lng: listing.lng,
		lat: listing.lat,
		photo: listing.cover,
		beach: poiValue(beach, "beach", options.locale),
		cenote: poiValue(cenote, "cenote", options.locale),
		beachPoint: beach?.lng !== undefined && beach?.lat !== undefined ? { lng: beach.lng, lat: beach.lat, label: poiValue(beach, "beach", options.locale) ?? "" } : null,
		cenotePoint: cenote?.lng !== undefined && cenote?.lat !== undefined ? { lng: cenote.lng, lat: cenote.lat, label: poiValue(cenote, "cenote", options.locale) ?? "" } : null,
		pois,
	};
}

export function explorerCities(bundle: Bundle, options: { fx: Fx | null; units: Units; locale: Locale }): ExplorerCity[] {
	return townsWithListings(bundle)
		.map((town) => {
			const cards = town.listings.map((listing) => cardOf(bundle, listing, options));
			const withCoords = cards.filter((card) => card.lng !== null && card.lat !== null) as (ExplorerCard & { lng: number; lat: number })[];
			const place = placeOf(bundle, town.slug);
			const center: [number, number] | null =
				place?.lat != null && place?.lng != null
					? [place.lng, place.lat]
					: withCoords.length
						? [withCoords.reduce((sum, card) => sum + card.lng, 0) / withCoords.length, withCoords.reduce((sum, card) => sum + card.lat, 0) / withCoords.length]
						: null;
			const bounds: ExplorerCity["bounds"] = withCoords.length
				? [
						[Math.min(...withCoords.map((card) => card.lng)), Math.min(...withCoords.map((card) => card.lat))],
						[Math.max(...withCoords.map((card) => card.lng)), Math.max(...withCoords.map((card) => card.lat))],
					]
				: null;
			const neighbourhoods = [...new Set(cards.map((card) => card.neighbourhood).filter((value): value is string => Boolean(value)))].sort((a, b) => a.localeCompare(b));
			return { slug: town.slug, name: town.name, count: cards.length, center, bounds, neighbourhoods, cards };
		})
		.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** The city a development belongs to, from the catalogue's own town slug. */
export function cityOfDev(cities: ExplorerCity[], devSlug: string | null): ExplorerCity | null {
	if (!devSlug) return null;
	return cities.find((city) => city.cards.some((card) => card.slug === devSlug)) ?? null;
}

export { text, formatDistance, poiOf };
