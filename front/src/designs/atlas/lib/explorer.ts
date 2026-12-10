/**
 * The Explorer: the coast as the page, then one city at a time.
 *
 * Everything is drawn from the catalogue: the towns with a published listing, the listings
 * themselves and their own POI records. Nothing is guessed: a listing without coordinates
 * stays in the list and has no pin; area chips are canonicalised catalogue values, one per
 * area, with a count.
 */
import { placeOf, poiOf, townsWithListings, type Bundle } from "./data";
import { deliveryText, distanceMeters, formatDistance, poiCategorySingular, priceView, text, type Fx, type Locale, type Listing, type Media, type Units } from "./model";
import { nearestPoi, poiValue } from "./tour";

export type ExplorerPoint = { lng: number; lat: number; label: string };
export type ExplorerHood = { key: string; label: string; count: number };

/** A place near the selected development, as the map draws it: name first, distance second. */
export type NearbyPoi = { lng: number; lat: number; name: string | null; category: string; meters: number; distance: string; label: string };

/**
 * The nearest published places around a development, from the town's own POI layer.
 *
 * The catalogue's name and the straight-line distance are kept as they are. A place whose
 * name is only its category says the distance alone (`270 m`), never "Beach · 270 m".
 */
export function nearbyPois(bundle: Bundle, subject: { lat: number; lng: number; townSlug: string | null }, locale: Locale, limit = 12): NearbyPoi[] {
	if (!subject.townSlug) return [];
	const layer = poiOf(bundle, subject.townSlug);
	if (!layer) return [];
	// Measure every point, but format only the few that are shown: formatting the whole town
	// layer (thousands of places) to display twelve cost this page half a minute.
	const seen = new Set<string>();
	const rows: { lng: number; lat: number; name: string | null; category: string; meters: number }[] = [];
	for (const point of layer.points) {
		const category = layer.categories[point[2]] ?? "other";
		const name = text(point[4]);
		const meters = distanceMeters(subject.lat, subject.lng, point[1], point[0]);
		const normalized = name ? name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase() : null;
		const key = normalized ?? `${category}:${Math.round(meters / 50)}`;
		if (seen.has(key)) continue;
		seen.add(key);
		const categoryName = poiCategorySingular(category, locale);
		const bare = !name || normalized === categoryName.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
		rows.push({ lng: point[0], lat: point[1], name: bare ? null : name, category, meters });
	}
	return rows
		.sort((a, b) => a.meters - b.meters)
		.slice(0, limit)
		.map((row) => {
			const distance = formatDistance(row.meters, locale);
			return { ...row, distance, label: row.name ? `${row.name} · ${distance}` : distance };
		});
}

export type ExplorerCard = {
	slug: string;
	name: string;
	town: string;
	townSlug: string;
	href: string;
	price: string | null;
	/** The shown amount and currency, for area ranges. Null when no current price is published. */
	priceAmount: number | null;
	priceCurrency: string | null;
	currency: string | null;
	state: string;
	delivery: string | null;
	hood: string | null;
	hoodLabel: string | null;
	lng: number | null;
	lat: number | null;
	hero: Media | null;
	plan: Media | null;
	beach: string | null;
	cenote: string | null;
	beachPoint: ExplorerPoint | null;
	cenotePoint: ExplorerPoint | null;
	pois: ExplorerPoint[];
	nearby: NearbyPoi[];
};

export type ExplorerCity = {
	slug: string;
	name: string;
	count: number;
	center: [number, number] | null;
	bounds: [[number, number], [number, number]] | null;
	hoods: ExplorerHood[];
	cards: ExplorerCard[];
};

const CATEGORIES = ["beach", "cenote", "restaurant", "grocery"] as const;
const PLAN = /plan|planta|floor|arquitect|blueprint|plano|croquis/i;

function isPlan(media: Media | null | undefined): boolean {
	if (!media) return false;
	return PLAN.test([media.alt, media.caption, media.filename, media.meta?.raw].filter(Boolean).join(" "));
}

/** Lowercase, no accents, no trailing ", TOWN" / "(TOWN)", single spaces. */
const TOWNS = ["tulum", "playa del carmen", "puerto aventuras", "bacalar", "cancun", "akumal", "chemuyil", "cozumel", "puerto morelos"];

export function hoodKey(value: string | null | undefined, town: string | null | undefined): string {
	if (!value) return "";
	let label = value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
	const names = [...new Set([...(town ? [town] : []), ...TOWNS])].map((name) => name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase());
	for (const name of names) {
		const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		// "Holistika, Tulum" / "Holistika (Tulum)" / "Holistika Tulum" all become "holistika".
		label = label.replace(new RegExp(`\\s*[,;(]\\s*${escaped}\\s*\\)?\\s*$`), "").replace(new RegExp(`\\s+${escaped}\\s*$`), "").trim();
	}
	label = label.replace(/^[,;(\s]+|[,;)\s]+$/g, "").trim();
	// A label that is only the town is not an area.
	return names.includes(label) ? "" : label;
}

/** The display form comes from the canonical key: case and accents are not source data. */
export function hoodLabelFromKey(key: string): string {
	return key.replace(/\b\p{L}/gu, (char) => char.toLocaleUpperCase());
}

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
	const images = [listing.cover, ...listing.gallery].filter((media): media is Media => Boolean(media));
	const photo = images.find((media) => !isPlan(media)) ?? null;
	const plan = images.find((media) => isPlan(media)) ?? null;
	const key = hoodKey(listing.neighbourhood, listing.town);
	const card: ExplorerCard = {
		slug: listing.slug,
		name: listing.title,
		town: listing.town,
		townSlug: listing.townSlug,
		href: `${options.locale === "es" ? "/es" : ""}/listings/${listing.slug}`,
		price: view.display,
		priceAmount: view.amount,
		priceCurrency: view.currency,
		currency: view.currency,
		state: view.state,
		delivery: deliveryText(listing.delivery, listing.deliveryDate, options.locale),
		hood: key || null,
		hoodLabel: key ? hoodLabelFromKey(key) : null,
		lng: listing.lng,
		lat: listing.lat,
		hero: photo,
		plan,
		beach: poiValue(beach, "beach", options.locale),
		cenote: poiValue(cenote, "cenote", options.locale),
		beachPoint: beach?.lng !== undefined && beach?.lat !== undefined ? { lng: beach.lng, lat: beach.lat, label: poiValue(beach, "beach", options.locale) ?? "" } : null,
		cenotePoint: cenote?.lng !== undefined && cenote?.lat !== undefined ? { lng: cenote.lng, lat: cenote.lat, label: poiValue(cenote, "cenote", options.locale) ?? "" } : null,
		pois,
		nearby: listing.lat !== null && listing.lng !== null ? nearbyPois(bundle, { lat: listing.lat, lng: listing.lng, townSlug: listing.townSlug }, options.locale) : [],
	};
	return card;
}

function cityOf(slug: string, name: string, cards: ExplorerCard[]): ExplorerCity {
	const withCoords = cards.filter((card) => card.lng !== null && card.lat !== null) as (ExplorerCard & { lng: number; lat: number })[];
	const center: [number, number] | null = withCoords.length
		? [withCoords.reduce((sum, card) => sum + card.lng, 0) / withCoords.length, withCoords.reduce((sum, card) => sum + card.lat, 0) / withCoords.length]
		: null;
	const bounds: ExplorerCity["bounds"] = withCoords.length
		? [
				[Math.min(...withCoords.map((card) => card.lng)), Math.min(...withCoords.map((card) => card.lat))],
				[Math.max(...withCoords.map((card) => card.lng)), Math.max(...withCoords.map((card) => card.lat))],
			]
		: null;
	const byKey = new Map<string, ExplorerHood>();
	for (const card of cards) {
		if (!card.hood) continue;
		const entry = byKey.get(card.hood) ?? { key: card.hood, label: card.hoodLabel ?? card.hood, count: 0 };
		entry.count += 1;
		byKey.set(card.hood, entry);
	}
	const hoods = [...byKey.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
	return { slug, name, count: cards.length, center, bounds, hoods, cards };
}

/**
 * The entry list: every destination with a published home, without building a card for each
 * home. The regional opening needs a name, a count, a position and a place to go — not the
 * 145 photographs and nearby lists a city page needs. Same catalogue, same rules.
 */
export type RegionCity = {
	slug: string;
	name: string;
	count: number;
	hoods: number;
	center: [number, number] | null;
};

export function regionCityList(bundle: Bundle, locale: Locale): RegionCity[] {
	return townsWithListings(bundle).map((town) => {
		const mapped = town.listings.filter((listing) => listing.lng !== null && listing.lat !== null);
		const center: [number, number] | null = mapped.length
			? [
					mapped.reduce((sum, listing) => sum + listing.lng!, 0) / mapped.length,
					mapped.reduce((sum, listing) => sum + listing.lat!, 0) / mapped.length,
				]
			: null;
		const hoods = new Set(town.listings.map((listing) => hoodKey(listing.neighbourhood, listing.town)).filter(Boolean));
		return {
			slug: town.slug,
			name: town.place?.title ?? town.name,
			count: town.listings.length,
			hoods: hoods.size,
			center,
		};
	});
}

/** The city chips only need a name, a slug and a count; not every city's cards. */
export type CityChoice = { slug: string; name: string; count: number };

export function cityChoices(bundle: Bundle): CityChoice[] {
	return townsWithListings(bundle).map((town) => ({
		slug: town.slug,
		name: town.place?.title ?? town.name,
		count: town.listings.length,
	}));
}

/**
 * One city, fully built. The workspace needs every card and every place of the selected
 * city; it does not need to build the other thirteen cities' cards on the server just to
 * offer their names in the dock. That difference is about two seconds on the dev server.
 */
export function explorerCity(bundle: Bundle, slug: string, options: { fx: Fx | null; units: Units; locale: Locale }): ExplorerCity | null {
	const town = townsWithListings(bundle).find((entry) => entry.slug === slug);
	if (!town) return null;
	const cards = town.listings.map((listing) => cardOf(bundle, listing, options));
	const city = cityOf(town.slug, town.name, cards);
	if (city.cards.length === 0) return null;
	return city;
}

export function explorerCities(bundle: Bundle, options: { fx: Fx | null; units: Units; locale: Locale }): ExplorerCity[] {
	const cities = townsWithListings(bundle).map((town) => {
		const cards = town.listings.map((listing) => cardOf(bundle, listing, options));
		const place = placeOf(bundle, town.slug);
		const city = cityOf(town.slug, town.name, cards);
		if (place?.lat != null && place?.lng != null) city.center = [place.lng, place.lat];
		return city;
	});
	const townSlugs = new Set(townsWithListings(bundle).map((town) => town.slug));
	const unassigned = bundle.listings.filter((listing) => !listing.townSlug || !townSlugs.has(listing.townSlug)).map((listing) => cardOf(bundle, listing, options));
	if (unassigned.length) cities.push(cityOf("unassigned", options.locale === "es" ? "Pueblo no registrado" : "Town not recorded", unassigned));
	return cities.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** The city a development belongs to, from the catalogue's own town slug. */
export function cityOfDev(cities: ExplorerCity[], devSlug: string | null): ExplorerCity | null {
	if (!devSlug) return null;
	return cities.find((city) => city.cards.some((card) => card.slug === devSlug)) ?? null;
}

export { text, formatDistance, poiOf };
