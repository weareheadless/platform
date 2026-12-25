/**
 * Level-3 listing detail for the Explore side panel: one preformatted record per listing
 * (EN/ES, reader's units) and one renderer shared by the SSR page and the client, so the
 * panel a visitor gets without JavaScript and the panel a pin click produces are identical.
 *
 * Everything shown is a published field of the listing. Nothing is invented: a missing
 * field is omitted, and an empty gallery says so.
 *
 * Media contract (content-v2): the projection (`mcp_server/emdash_site.py`, `build_listing`)
 * emits `cover` (one media value) and `gallery` (a list of `{ image, caption }`, at most 12).
 * A media value is `{ id, provider, alt, caption }`; the engine enriches it on read with
 * `src` and `meta.storageKey`, served from `/_emdash/api/media/file/<storageKey>`. This
 * module reads those through `listingPhotos()` + `resolveMedia()`.
 */
import type { DetailStrings } from "./listing-detail-html";
import { resolveMedia } from "../../../kit/media.ts";
import type { Copy } from "./copy.ts";
import {
	M2_TO_FT2,
	amenityLabel,
	availabilityLabel,
	confidenceLabel,
	confidenceReasons,
	confidenceSourcesDate,
	deliveryText,
	formatDate,
	formatMoney,
	formatNumber,
	isPanorama,
	listingPerArea,
	listingPhotos,
	mediaFocalPosition,
	perAreaCurrency,
	perAreaLabel,
	perAreaValue,
	pricePositionLine,
	pricePositionTypeLabel,
	pricePositionValue,
	priceView,
	propertyTypeLabel,
	salesProgressChangeLine,
	salesProgressLine,
	type ConfidenceLevel,
	type Fx,
	type Listing,
	type Locale,
	type Media,
	type Signal,
	type Units,
	usableImage,
} from "./model.ts";

export type DetailPhoto = { src: string; srcset: string | null; sizes: string | null; full: string; alt: string; caption: string | null; width: number | null; height: number | null; position: string | null };
export type DetailFact = { key: string; label: string; value: string; note: string | null };
export type DetailConfidence = {
	level: ConfidenceLevel;
	label: string;
	reasons: string[];
	/** Formatted calendar date (YYYY-MM-DD timestamp reduced to its UTC day). */
	sourcesNewest: string | null;
};
export type DetailSalesProgress = {
	/** "X% sold (sold/unitsPrinted) · as of <asOf>". */
	line: string;
	/** Only a non-null published change gets a line. */
	change: string | null;
	stale: boolean;
	asOf: string;
};
export type DetailPricePositionRow = {
	unitType: string;
	label: string;
	value: string;
	/** "8% below <town> median USD 2,610, n=18" (localized). */
	line: string;
	indicative: boolean;
};
export type DetailPricePosition = { rows: DetailPricePositionRow[] };
export type ListingDetail = {
	slug: string;
	title: string;
	/** Paragraphs of the written overview (summary), empty when none is published. */
	summary: string[];
	brief: string | null;
	verdict: string | null;
	rating: string | null;
	price: {
		display: string | null;
		isFrom: boolean;
		/** Source currency range, e.g. "USD 429,000 – 640,000". */
		range: string | null;
		source: string | null;
		state: string;
		stateLabel: string;
		sheetDate: string | null;
		freshnessAsOf: string | null;
		updatedAt: string | null;
		secondary: string | null;
		perArea: { label: string; value: string; note: string | null } | null;
	};
	facts: DetailFact[];
	/** Three contracted facts, separate from `facts` so compare/world/dashboard never pick them up. */
	confidence: DetailConfidence | null;
	salesProgress: DetailSalesProgress | null;
	pricePosition: DetailPricePosition | null;
	notices?: string[];
	amenities: string[];
	history: { points: { date: string; value: string }[]; note: string | null; deltas: string[] } | null;
	photos: DetailPhoto[];
	/** Full published photo total (cover + gallery). Explore payloads carry the cover only on
	 * first paint and fill the rest from /api/atlas/photos/<slug>.json on demand. */
	photoCount?: number;
	hrefs: { detail: string; back: string };
	/** True only when published coordinates fall outside the packaged 3D region. */
	outsideWorld?: boolean;
	/** Localized location precision line for this row (contract place/exact/none or legacy unknown). */
	precision?: string;
	/** Machine precision value for data attributes (`place`, `exact`, `none`, `area`, `unknown`). */
	locationPrecision?: string;
};

type Labels = Pick<Copy, "common" | "listing">;

const PHOTO_W = 720;
const FULL_W = 1600;

export type CoverPhoto = {
	src: string;
	alt: string | null;
	caption: string | null;
	/** CSS object-position from the media focal point, or null for centre. */
	position: string | null;
	media: Media;
};

/**
 * Resolve one published listing photo through the detail page's rules: the kit's `resolveMedia`
 * (local `meta.storageKey` -> engine media route, legacy direct `src` kept, a bare id never
 * becomes a URL), asked by width only so the photo keeps its native ratio. Returns null when
 * the media has no address. This is the single resolver every cover surface uses (browse rail,
 * latest rail, compare, homeSubjects) so none of them can disagree with the detail page.
 */
function resolvePhotoMedia(media: Media, origin: string, width: number, height?: number) {
	const resolved = resolveMedia(media as never, width, height, undefined, origin);
	if (!resolved?.src) return null;
	return {
		src: resolved.src,
		srcset: resolved.srcset ?? null,
		sizes: resolved.sizes ?? null,
	};
}

/**
 * The listing's cover photo for the browse rail, latest rail, compare sheet and home subjects:
 * the cover only (no gallery fallback), usable and non-panorama, resolved with the same rules
 * as the detail page. A listing with no usable cover returns null, preserving the honest
 * no-photo states (hatched browse tile, omitted latest card).
 */
export function listingCoverPhoto(listing: Listing, origin: string, width = PHOTO_W): CoverPhoto | null {
	const media = listing.cover && usableImage(listing.cover) && !isPanorama(listing.cover) ? listing.cover : null;
	if (!media) return null;
	const resolved = resolvePhotoMedia(media, origin, width);
	if (!resolved) return null;
	return {
		src: resolved.src,
		alt: media.alt ?? media.caption ?? null,
		caption: media.caption ?? null,
		position: mediaFocalPosition(media),
		media,
	};
}

/**
 * The listing's photos for the detail view. content-v2 stores `gallery` as a repeater of
 * `{ image: { id, provider: "local", alt, caption }, caption }` and `cover` as `gallery[0].image`;
 * nothing else (no `media` field) is read. Each image is resolved like any EmDash image field:
 * the engine's media route /_emdash/api/media/file/<storageKey> (the engine writes `meta.storageKey`
 * into every local image at write time; the kit's `resolveMedia` checks `src` first, then the key).
 * An image with neither is skipped (a bare id is a 404, never a URL), resized by the engine's /_image endpoint by width only so a photo is never cropped or stretched.
 * A listing with neither cover nor gallery has no photos, and the view shows its empty state.
 */
export function detailPhotos(listing: Listing, origin: string): DetailPhoto[] {
	const photos: DetailPhoto[] = [];
	for (const media of listingPhotos(listing, 12)) {
		// The kit derives the height from the photo's native ratio when only a width is asked for,
		// so the resize never crops or stretches.
		const resolved = resolvePhotoMedia(media, origin, PHOTO_W);
		if (!resolved?.src) continue;
		const full = resolvePhotoMedia(media, origin, FULL_W);
		photos.push({
			src: resolved.src,
			srcset: resolved.srcset,
			sizes: resolved.srcset ? "(min-width: 1024px) 352px, calc(100vw - 2rem)" : null,
			full: full?.src ?? resolved.src,
			alt: media.alt ?? media.caption ?? `${listing.title} · ${photos.length + 1}`,
			caption: media.caption ?? null,
			// Known only once the engine hydrated the media row; otherwise the page measures the photo
			// when it loads and sets the ratio itself.
			width: media.width || null,
			height: media.height || null,
			position: mediaFocalPosition(media),
		});
	}
	return photos;
}


export function buildListingDetail(input: {
	listing: Listing;
	locale: Locale;
	units: Units;
	fx: Fx | null;
	t: Labels;
	townMedianUsd: number | null;
	signals: Signal[];
	origin: string;
	detailHref: string;
	backHref: string;
}): ListingDetail {
	const { listing, locale, units, fx, t, origin } = input;
	const es = locale === "es";
	const view = priceView(listing, { units, fx, locale });
	const stateLabel = { fresh: t.common.fresh, stale: t.common.stale, expired: t.common.expired, unknown: t.common.unknown }[view.state];
	const priced = view.state === "fresh" || view.state === "stale";

	let perArea: ListingDetail["price"]["perArea"] = null;
	const area = priced ? listingPerArea(listing, input.townMedianUsd, fx) : null;
	if (area) {
		const fresh = Boolean(fx?.fresh);
		const value = fresh ? perAreaValue(area.usdPerM2, units, fx) : null;
		const currency = fresh ? perAreaCurrency(area.usdPerM2, units, fx) : null;
		const shown = fresh && value !== null && currency ? formatMoney(value, currency, locale) : `${area.sourceCurrency} ${formatNumber(area.sourcePerM2, locale)}`;
		const relation =
			fresh && area.comparisonPct !== null
				? Math.abs(area.comparisonPct) < 0.05
					? es ? `igual a la mediana de ${listing.town}` : `level with the ${listing.town} median`
					: area.comparisonPct > 0
						? es ? `${formatNumber(area.comparisonPct, locale, 1)}% sobre la mediana de ${listing.town}` : `${formatNumber(area.comparisonPct, locale, 1)}% above the ${listing.town} median`
						: es ? `${formatNumber(-area.comparisonPct, locale, 1)}% bajo la mediana de ${listing.town}` : `${formatNumber(-area.comparisonPct, locale, 1)}% below the ${listing.town} median`
				: null;
		perArea = {
			label: fresh ? perAreaLabel(units, locale) : t.common.perSqm,
			value: shown,
			note: relation ?? (fresh ? null : t.common.sourceCurrency),
		};
	}

	const range =
		listing.priceFrom !== null && listing.currency
			? `${listing.currency} ${formatNumber(listing.priceFrom, locale)}${listing.priceTo !== null && listing.priceTo !== listing.priceFrom ? ` – ${formatNumber(listing.priceTo, locale)}` : ""}`
			: null;

	const sizeNumber = (m2: number) => formatNumber(units === "usd" ? m2 * M2_TO_FT2 : m2, locale, units === "usd" ? 0 : 1);
	const sizeRange =
		listing.sizeMin !== null
			? `${sizeNumber(listing.sizeMin)}${listing.sizeMax !== null && listing.sizeMax !== listing.sizeMin ? ` – ${sizeNumber(listing.sizeMax)}` : ""} ${units === "usd" ? "ft²" : "m²"}`
			: null;
	const sourceSize =
		listing.sizeMin !== null && units === "usd"
			? `${formatNumber(listing.sizeMin, locale, 1)}${listing.sizeMax !== null && listing.sizeMax !== listing.sizeMin ? ` – ${formatNumber(listing.sizeMax, locale, 1)}` : ""} m²`
			: null;
	const beds = listing.bedsMin !== null ? `${listing.bedsMin}${listing.bedsMax && listing.bedsMax !== listing.bedsMin ? `–${listing.bedsMax}` : ""}` : null;
	const delivery = deliveryText(listing.delivery, listing.deliveryDate, locale);
	const facts: DetailFact[] = [];
	const add = (key: string, label: string, value: string | null, note: string | null = null) => {
		if (value) facts.push({ key, label, value, note });
	};
	// Land is whole-project land for some listings, so it is labelled "Land", never a per-unit plot.
	const landNumber = sizeNumber;
	const landRange =
		listing.lotMin !== null
			? `${landNumber(listing.lotMin)}${listing.lotMax !== null && listing.lotMax !== listing.lotMin ? ` – ${landNumber(listing.lotMax)}` : ""} ${units === "usd" ? "ft²" : "m²"}`
			: null;
	const sourceLand =
		listing.lotMin !== null && units === "usd"
			? `${formatNumber(listing.lotMin, locale, 1)}${listing.lotMax !== null && listing.lotMax !== listing.lotMin ? ` – ${formatNumber(listing.lotMax, locale, 1)}` : ""} m²`
			: null;
	// Halves stay halves (2.5), and a whole number has no decimal.
	const bathrooms = listing.bathrooms !== null ? formatNumber(listing.bathrooms, locale, Number.isInteger(listing.bathrooms) ? 0 : 1) : null;
	// Translatable text: a Spanish row shows only text that is genuinely Spanish (null stays hidden).
	const own = locale === "en" || listing.translated;
	add("types", t.common.type, listing.types.length ? listing.types.map((value) => propertyTypeLabel(value, locale)).join(", ") : null);
	add("unit-types", es ? "Tipos de unidad" : "Unit types", own ? listing.unitTypes : null);
	add("beds", t.common.beds, beds);
	add("baths", es ? "Baños" : "Bathrooms", bathrooms);
	add("size", t.common.size, sizeRange, sourceSize);
	add("land", es ? "Terreno" : "Land", landRange, sourceLand);
	add("units", es ? "Unidades" : "Units", listing.totalUnits !== null ? formatNumber(listing.totalUnits, locale) : null);
	add("financing", es ? "Financiamiento" : "Financing", own ? listing.financingPlan : null);
	add("delivery", t.common.delivery, delivery);
	add("availability", es ? "Disponibilidad" : "Availability", availabilityLabel(listing.availability, locale));
	add("developer", es ? "Desarrollador" : "Developer", listing.developer);
	add("hood", es ? "Colonia" : "Neighbourhood", listing.neighbourhood);

	// Written copy: Spanish rows only show prose that is genuinely Spanish.
	const showProse = locale === "en" || listing.translated;
	const summary = showProse && listing.summary ? listing.summary.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean) : [];

	const deltas = input.signals
		.filter((signal) => signal.listingSourceId === listing.sourceId)
		.flatMap((signal) =>
			signal.deltas
				.filter((delta) => /price|precio/i.test(`${delta.field ?? ""} ${delta.label_en ?? ""} ${delta.label_es ?? ""}`))
				.map((delta) => {
					const label = es ? (delta.label_es ?? delta.label_en ?? delta.field ?? "") : (delta.label_en ?? delta.label_es ?? delta.field ?? "");
					const pct = typeof delta.change_pct === "number" ? ` ${delta.change_pct > 0 ? "+" : ""}${formatNumber(delta.change_pct, locale, 1)}%` : "";
					const at = signal.at ? ` · ${formatDate(signal.at, locale)}` : "";
					return `${label}${pct}${at}`;
				}),
		)
		.slice(0, 4);
	const ph = listing.priceHistory;
	const history =
		ph || deltas.length
			? {
					points: (ph?.history ?? []).slice(-8).map((point) => ({
						date: formatDate(point.date, locale),
						value: point.range ?? (point.priceMin !== null && point.currency
							? `${point.currency} ${formatNumber(point.priceMin, locale)}${point.priceMax !== null && point.priceMax !== undefined && point.priceMax !== point.priceMin ? ` – ${formatNumber(point.priceMax, locale)}` : ""}`
							: ""),
					})),
					note: ph
						? ph.clear && ph.changePct !== null
							? es ? `Cambio entre el primer y el último precio publicado: ${ph.changePct > 0 ? "+" : ""}${formatNumber(ph.changePct, locale, 1)}%` : `Change between the first and last published price: ${ph.changePct > 0 ? "+" : ""}${formatNumber(ph.changePct, locale, 1)}%`
							: ph.points <= 1
								? es ? "Un solo precio publicado hasta ahora; todavía no hay cambio que medir." : "One published price so far; no change to measure yet."
								: ph.history.length >= 2 && ph.history[0]?.currency && ph.history[ph.history.length - 1]?.currency && ph.history[0].currency.toUpperCase() !== ph.history[ph.history.length - 1].currency.toUpperCase()
									? es ? "El primer y el último precio publicado están en monedas distintas; no se muestra un cambio." : "The first and last published prices are in different currencies; no change is shown."
									: es ? "El cambio entre precios publicados no es claro (tipologías distintas)." : "The change between published prices is not clear (different typologies)."
						: null,
					deltas,
				}
			: null;

	const confidence: DetailConfidence | null = listing.confidence
		? {
				level: listing.confidence.level,
				label: confidenceLabel(listing.confidence.level, locale),
				reasons: confidenceReasons(listing.confidence, locale),
				sourcesNewest: confidenceSourcesDate(listing.confidence, locale),
			}
		: null;
	const salesProgress: DetailSalesProgress | null = listing.salesProgress
		? {
				line: salesProgressLine(listing.salesProgress, locale),
				change: salesProgressChangeLine(listing.salesProgress, locale),
				stale: listing.salesProgress.stale,
				asOf: listing.salesProgress.asOf,
			}
		: null;
	const pricePosition: DetailPricePosition | null = listing.pricePosition && Object.keys(listing.pricePosition.types).length
		? {
				rows: Object.entries(listing.pricePosition.types).map(([unitType, entry]) => ({
					unitType,
					label: pricePositionTypeLabel(unitType),
					value: pricePositionValue(entry, locale),
					line: pricePositionLine(entry, listing.town, locale),
					indicative: entry.indicative,
				})),
			}
		: null;

	const photos = detailPhotos(listing, origin);
	const precisionKey = listing.locationPrecision ?? "unknown";
	const precision =
		precisionKey === "exact"
			? es ? "Ubicación exacta" : "Exact location"
			: precisionKey === "place"
				? es ? "Lugar aproximado · sin techo verificado" : "Approximate place · no verified rooftop point"
				: precisionKey === "none"
					? es ? "Sin ubicación publicada" : "No location published"
					: es ? "Precisión de ubicación desconocida · sin techo verificado" : "Location precision unknown · no verified rooftop point";

	return {
		slug: listing.slug,
		title: listing.title,
		summary,
		brief: showProse ? listing.brief : null,
		verdict: showProse ? listing.verdict : null,
		rating: showProse ? listing.rating : null,
		price: {
			display: view.display,
			isFrom: view.from,
			range,
			source: view.source,
			state: view.state,
			stateLabel: view.state === "unknown" ? t.common.noPrice : stateLabel,
			sheetDate: listing.priceSheetDate ? formatDate(listing.priceSheetDate, locale) : null,
			freshnessAsOf: listing.freshnessAsOf ? formatDate(listing.freshnessAsOf, locale) : null,
			updatedAt: listing.updatedAt ? formatDate(listing.updatedAt, locale) : null,
			secondary: view.secondary,
			perArea,
		},
		facts,
		confidence,
		salesProgress,
		pricePosition,
		notices: showProse ? listing.notices : [],
		amenities: listing.amenities.filter(Boolean).map((amenity) => amenityLabel(amenity, locale)),
		history,
		photos,
		photoCount: photos.length,
		hrefs: { detail: input.detailHref, back: input.backHref },
		precision,
		locationPrecision: precisionKey,
	};
}

export function detailStrings(locale: Locale, t: Labels, precision: string): DetailStrings {
	const es = locale === "es";
	return {
		back: es ? "Todos los listados" : "All listings",
		kicker: es ? "Listado · nivel 3" : "Listing · level 3",
		gallery: t.listing.gallery,
		noPhotos: es ? "Aún no hay fotografías publicadas" : "No photos published yet",
		noPhotosNote: es ? "Este listado no tiene imágenes en el catálogo publicado. No se muestra ninguna imagen de relleno." : "This listing has no images in the published catalogue. No stand-in image is shown.",
		overview: t.listing.overview,
		brief: es ? "En breve" : "In brief",
		verdict: es ? "Veredicto del analista" : "Analyst verdict",
		rating: es ? "Calificación" : "Rating",
		price: t.common.price,
		range: es ? "Rango publicado" : "Published range",
		from: es ? "Desde" : "From",
		priceList: t.common.priceList,
		freshness: t.common.freshness,
		asOf: t.common.asOf,
		updated: t.common.updated,
		facts: t.listing.facts,
		amenities: t.listing.amenities,
		history: t.listing.priceHistory,
		full: es ? "Ver ficha completa" : "Open full details",
		precision,
		notices: es ? "Avisos" : "Notices",
		photoWord: es ? "fotos" : "photos",
		compareAdd: es ? "Añadir a comparar" : "Add to compare",
		compareIn: es ? "En comparación" : "In compare",
		outsideWorld: es ? "Fuera del área 3D" : "Outside the 3D area",
		confidence: es ? "Confianza" : "Confidence",
		salesProgress: es ? "Avance de ventas" : "Sales progress",
		pricePosition: es ? "Posición de precio" : "Price position",
		sourcesNewest: es ? "Fuente más reciente" : "Newest source",
		indicative: t.common.indicative,
	};
}

