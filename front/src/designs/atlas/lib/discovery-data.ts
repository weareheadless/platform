/**
 * Discovery data: what a neighbourhood and a property answer when the homepage asks for
 * them in place.
 *
 * The homepage ships its visible content, never the whole catalogue. Selecting a
 * neighbourhood or a property asks this module, on the same origin, for exactly the rows or
 * the one record that selection needs. Everything here is public presentation built from the
 * same catalogue reads as the pages: prices keep their source and date, a missing value stays
 * missing, and no neighbourhood is inferred.
 */
import { resolveMedia } from "../../../kit/media";
import { poiOf, type Bundle } from "./data";
import { nearbyPois } from "./explorer";
import {
	amenityLabel,
	deliveryText,
	formatArea,
	formatDate,
	formatNumber,
	listingPhotos,
	poiCategorySingular,
	priceView,
	propertyTypeLabel,
	type Fx,
	type Listing,
	type Locale,
	type Units,
} from "./model";
import { proseParagraphs } from "./prose";

export type DiscoveryFocus = {
	bounds?: [[number, number], [number, number]];
	center?: [number, number];
	zoom?: number;
	pitch?: number;
	bearing?: number;
	padding?: { top: number; right: number; bottom: number; left: number };
};

export type DiscoveryPhoto = { src: string; srcset?: string; sizes?: string; alt: string };

export type DiscoveryCard = {
	slug: string;
	title: string;
	href: string;
	place: string | null;
	neighbourhood: string | null;
	price: {
		display: string | null;
		state: string;
		secondary: string | null;
		source: string | null;
		from: boolean;
		currency: string | null;
	};
	beds: string | null;
	area: string | null;
	delivery: string | null;
	photo: DiscoveryPhoto | null;
	lng: number | null;
	lat: number | null;
	updatedAt: string | null;
};

export type DiscoveryInventory = {
	city: { slug: string; name: string };
	neighbourhood: string | null;
	total: number;
	/** How many of the scoped homes carry coordinates, so the map's coverage is stated. */
	mapped: number;
	offset: number;
	limit: number;
	rows: DiscoveryCard[];
};

export type DiscoveryFact = { label: string; value: string };

export type DiscoveryNearbyItem = {
	/** Stable 1-based identity shared by the list row and the map label. */
	id: number;
	lng: number;
	lat: number;
	/** The published name, or null when the source only carries a category. */
	name: string | null;
	category: string;
	categoryLabel: string;
	meters: number;
	distance: string;
};

export type DiscoveryNearby = {
	attribution: string | null;
	asOf: string | null;
	distance: string | null;
	items: DiscoveryNearbyItem[];
};

export type DiscoveryProperty = {
	slug: string;
	title: string;
	href: string;
	town: string;
	townSlug: string;
	neighbourhood: string | null;
	photo: DiscoveryPhoto | null;
	gallery: DiscoveryPhoto[];
	price: DiscoveryCard["price"];
	stateLabel: string;
	facts: DiscoveryFact[];
	summary: string[];
	amenities: string[];
	location: { lng: number; lat: number } | null;
	nearby: DiscoveryNearby | null;
	/** Position in the current filtered order, when the request named that order. */
	position: { index: number; total: number } | null;
	updatedAt: string | null;
};

export type DiscoveryTown = {
	slug: string;
	name: string;
	focus: DiscoveryFocus;
	neighbourhoods: { name: string; n: number; focus: DiscoveryFocus }[];
};

type Options = { locale: Locale; units: Units; fx: Fx | null; origin: string };

const PAGE = 8;
const MAX_PAGE = 24;

const stateLabel = (state: string, locale: Locale) =>
	({
		fresh: locale === "es" ? "Vigente" : "Fresh",
		stale: locale === "es" ? "Desactualizado" : "Stale",
		expired: locale === "es" ? "Caducado" : "Expired",
		unknown: locale === "es" ? "Desconocido" : "Unknown",
	})[state] ?? state;

const hrefOf = (slug: string, locale: Locale) => `${locale === "es" ? "/es" : ""}/listings/${slug}`;

function photoOf(listing: Listing, origin: string, width = 640, height = 420): DiscoveryPhoto | null {
	const media = listing.cover ?? listing.gallery[0] ?? null;
	const resolved = resolveMedia(media, width, height, undefined, origin);
	if (!resolved?.src) return null;
	return {
		src: resolved.src,
		srcset: resolved.srcset || undefined,
		sizes: resolved.sizes || undefined,
		alt: resolved.alt || listing.title,
	};
}

/** Newest first, then by name: the same stable order the listings page documents. */
export function sortListings(rows: Listing[]): Listing[] {
	return [...rows].sort(
		(a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "") || a.title.localeCompare(b.title),
	);
}

export function cardOf(listing: Listing, options: Options): DiscoveryCard {
	const view = priceView(listing, options);
	const beds =
		listing.bedsMin !== null
			? `${listing.bedsMin}${listing.bedsMax && listing.bedsMax !== listing.bedsMin ? `–${listing.bedsMax}` : ""}`
			: null;
	return {
		slug: listing.slug,
		title: listing.title,
		href: hrefOf(listing.slug, options.locale),
		place: listing.neighbourhood,
		neighbourhood: listing.neighbourhood,
		price: {
			display: view.display,
			state: view.state,
			secondary: view.secondary,
			source: view.source,
			from: view.from,
			currency: view.currency,
		},
		beds,
		area: formatArea(listing.sizeMin, options.units, options.locale),
		delivery: deliveryText(listing.delivery, listing.deliveryDate, options.locale),
		photo: photoOf(listing, options.origin),
		lng: listing.lng,
		lat: listing.lat,
		updatedAt: listing.updatedAt,
	};
}

/** One city, one exact neighbourhood (or none), one page of its inventory. */
export function inventoryFor(
	bundle: Bundle,
	{ townSlug, townName, neighbourhood, offset = 0, limit = PAGE, ...options }: Options & { townSlug: string; townName: string; neighbourhood: string | null; offset?: number; limit?: number },
): DiscoveryInventory {
	const scoped = bundle.listings.filter(
		(listing) => listing.townSlug === townSlug && (!neighbourhood || listing.neighbourhood === neighbourhood),
	);
	const sorted = sortListings(scoped);
	const start = Math.max(0, Math.min(Math.trunc(offset) || 0, sorted.length));
	const size = Math.max(1, Math.min(MAX_PAGE, Math.trunc(limit) || PAGE));
	return {
		city: { slug: townSlug, name: townName },
		neighbourhood,
		total: sorted.length,
		mapped: sorted.filter((listing) => listing.lng !== null && listing.lat !== null).length,
		offset: start,
		limit: size,
		rows: sorted.slice(start, start + size).map((listing) => cardOf(listing, options)),
	};
}

function factsOf(listing: Listing, options: Options): DiscoveryFact[] {
	const facts: DiscoveryFact[] = [];
	const beds =
		listing.bedsMin !== null
			? `${listing.bedsMin}${listing.bedsMax && listing.bedsMax !== listing.bedsMin ? `–${listing.bedsMax}` : ""}`
			: null;
	if (beds) facts.push({ label: options.locale === "es" ? "Recámaras" : "Bedrooms", value: beds });
	const area = formatArea(listing.sizeMin, options.units, options.locale);
	if (area) {
		const size = listing.sizeMin !== null ? `${formatNumber(listing.sizeMin, options.locale, 1)}${listing.sizeMax !== null && listing.sizeMax !== listing.sizeMin ? `–${formatNumber(listing.sizeMax, options.locale, 1)}` : ""} m²` : null;
		facts.push({ label: options.locale === "es" ? "Superficie" : "Area", value: area + (size && options.units === "usd" ? ` · ${size}` : "") });
	}
	const delivery = deliveryText(listing.delivery, listing.deliveryDate, options.locale);
	if (delivery) facts.push({ label: options.locale === "es" ? "Entrega" : "Delivery", value: delivery });
	if (listing.developer) facts.push({ label: options.locale === "es" ? "Desarrollador" : "Developer", value: listing.developer });
	const types = listing.types.map((type) => propertyTypeLabel(type, options.locale)).filter(Boolean);
	if (types.length) facts.push({ label: options.locale === "es" ? "Tipo" : "Type", value: types.join(" · ") });
	const listed = formatDate(listing.priceSheetDate, options.locale);
	if (listed) facts.push({ label: options.locale === "es" ? "Lista de precios" : "Price list", value: listed });
	return facts;
}

function summaryOf(listing: Listing, locale: Locale): string[] {
	if (locale === "es" && !listing.translated) return [];
	const imageCopy = new Set(
		[listing.cover, ...listing.gallery].map((media) => (media?.alt ?? media?.caption ?? "").trim().toLowerCase()).filter(Boolean),
	);
	const value = listing.summary;
	if (!value) return [];
	if (imageCopy.has(value.trim().toLowerCase()) || /appreciat|\bbest\b/i.test(value)) return [];
	return proseParagraphs(value).slice(0, 3);
}

function nearbyOf(bundle: Bundle, listing: Listing, options: Options): DiscoveryNearby | null {
	if (listing.lat === null || listing.lng === null) return null;
	const layer = poiOf(bundle, listing.townSlug);
	if (!layer) return null;
	const items = nearbyPois(bundle, { lat: listing.lat, lng: listing.lng, townSlug: listing.townSlug }, options.locale, 6).map((poi, index) => ({
		id: index + 1,
		lng: poi.lng,
		lat: poi.lat,
		name: poi.name,
		category: poi.category,
		categoryLabel: poiCategorySingular(poi.category, options.locale),
		meters: Math.round(poi.meters),
		distance: poi.distance,
	}));
	if (!items.length) return null;
	return {
		attribution: layer.attribution ?? null,
		asOf: layer.as_of ?? null,
		distance: options.locale === "es" ? "Distancia en línea recta" : "Straight-line distance",
		items,
	};
}

/** One property, as the in-page inspector reads it. */
export function propertyFor(bundle: Bundle, { slug, ...options }: Options & { slug: string }): DiscoveryProperty | null {
	const listing = bundle.listings.find((row) => row.slug === slug);
	if (!listing) return null;
	const view = priceView(listing, options);
	const photos = listingPhotos(listing, 3)
		.map((media) => resolveMedia(media, 640, 420, undefined, options.origin))
		.filter((resolved): resolved is NonNullable<typeof resolved> => Boolean(resolved?.src))
		.map((resolved) => ({ src: resolved.src, srcset: resolved.srcset || undefined, sizes: resolved.sizes || undefined, alt: resolved.alt || listing.title }));
	const amenities = [...new Set(listing.amenities.map((amenity) => amenityLabel(amenity, options.locale)).filter(Boolean))].slice(0, 12);
	return {
		slug: listing.slug,
		title: listing.title,
		href: hrefOf(listing.slug, options.locale),
		town: listing.town,
		townSlug: listing.townSlug,
		neighbourhood: listing.neighbourhood,
		photo: photoOf(listing, options.origin),
		gallery: photos.slice(1),
		price: {
			display: view.display,
			state: view.state,
			secondary: view.secondary,
			source: view.source,
			from: view.from,
			currency: view.currency,
		},
		stateLabel: stateLabel(view.state, options.locale),
		facts: factsOf(listing, options),
		summary: summaryOf(listing, options.locale),
		amenities,
		location: listing.lat !== null && listing.lng !== null ? { lng: listing.lng, lat: listing.lat } : null,
		nearby: nearbyOf(bundle, listing, options),
		position: null,
		updatedAt: listing.updatedAt,
	};
}

/** The filtered order a property is being read in: one city, one exact neighbourhood. */
function scopeOf(bundle: Bundle, townSlug: string | null, neighbourhood: string | null): Listing[] {
	if (!townSlug) return [];
	return sortListings(bundle.listings.filter((listing) => listing.townSlug === townSlug && (!neighbourhood || listing.neighbourhood === neighbourhood)));
}

/** Where a property sits in that order, counted from 1, with the order's own total. */
export function positionOf(bundle: Bundle, { slug, townSlug, neighbourhood }: { slug: string; townSlug: string | null; neighbourhood: string | null }): { index: number; total: number } | null {
	const rows = scopeOf(bundle, townSlug, neighbourhood);
	const index = rows.findIndex((listing) => listing.slug === slug);
	return index < 0 ? null : { index: index + 1, total: rows.length };
}

/** The property before or after this one in the same order. Endpoints stay endpoints. */
export function neighbourOf(bundle: Bundle, { slug, townSlug, neighbourhood, direction }: { slug: string; townSlug: string | null; neighbourhood: string | null; direction: "prev" | "next" }): Listing | null {
	const rows = scopeOf(bundle, townSlug, neighbourhood);
	const index = rows.findIndex((listing) => listing.slug === slug);
	if (index < 0) return null;
	const target = direction === "next" ? index + 1 : index - 1;
	return rows[target] ?? null;
}

function boundsOf(rows: Listing[]): [[number, number], [number, number]] | null {
	const pinned = rows.filter((listing) => listing.lat !== null && listing.lng !== null);
	if (!pinned.length) return null;
	return [
		[Math.min(...pinned.map((listing) => listing.lng!)), Math.min(...pinned.map((listing) => listing.lat!))],
		[Math.max(...pinned.map((listing) => listing.lng!)), Math.max(...pinned.map((listing) => listing.lat!))],
	];
}

/** The midpoint of the published coordinates: where the inventory actually is, not a guess. */
function centreOf(rows: Listing[]): [number, number] | null {
	const pinned = rows.filter((listing) => listing.lat !== null && listing.lng !== null);
	if (!pinned.length) return null;
	return [
		pinned.reduce((sum, listing) => sum + listing.lng!, 0) / pinned.length,
		pinned.reduce((sum, listing) => sum + listing.lat!, 0) / pinned.length,
	];
}

/**
 * The places the homepage can frame without another request: each city, and each exact
 * neighbourhood inside it, at the bounds of its own published coordinates.
 */
export function discoveryBootstrap(towns: { slug: string; name: string; listings: Listing[] }[]): DiscoveryTown[] {
	return towns.map((town) => {
		const bounds = boundsOf(town.listings);
		const center = centreOf(town.listings);
		const names = [...new Set(town.listings.map((listing) => listing.neighbourhood).filter((name): name is string => Boolean(name)))];
		return {
			slug: town.slug,
			name: town.name,
			focus: bounds ? { bounds, center: center ?? undefined, pitch: 48 } : {},
			neighbourhoods: names
				.map((name) => {
					const rows = town.listings.filter((listing) => listing.neighbourhood === name);
					const hoodBounds = boundsOf(rows);
					const hoodCenter = centreOf(rows);
					return {
						name,
						n: rows.length,
						focus: hoodBounds ? { bounds: hoodBounds, center: hoodCenter ?? undefined, pitch: 50 } : {},
					};
				})
				.sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)),
		};
	});
}
