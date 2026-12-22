/**
 * Step-11 ingestion contract fixture for the Atlas W6 adapter tests.
 *
 * Rows mimic exactly what the platform's `site-writer.ts` stores after ingesting the contract
 * example in /home/admin/headless-platform/docs/INGESTION-API.md §4.2:
 *  - shared fields live on both locale rows; title/summary/brief/notices/gallery are per locale;
 *  - `cover_meta`, `unit_inventory` and `construction_updates` are structured JSON, while the
 *    gallery repeater's `usage_provenance` is JSON-encoded (the platform's documented repeater
 *    limitation);
 *  - construction updates keep localized caption/alt text on each locale row (null stays null);
 *  - tombstones merge, so retained town_slug and the withdrawal flag/date/replacement coexist;
 *  - `place_id` is the additive listings place key when present, with town_slug fallback;
 *  - price sheet dates and last_activity_at accept both date-only (YYYY-MM-DD) and timestamps;
 *  - media bytes are referenced by `meta.storageKey` only (no source hotlinks).
 *
 * The engine handle exposes the published content-v2 surface only (`site`, `entries`, `entry`,
 * `translations`). Unlike the deployed engine's `entries` filter, this fixture returns
 * withdrawn rows too, so the front's own belt-and-suspenders filtering is exercised.
 */

const clone = (value) => JSON.parse(JSON.stringify(value));
const encodeCursor = (offset) => Buffer.from(JSON.stringify({ v: 1, offset }), "utf8").toString("base64url");
function decodeCursor(cursor) {
	try {
		const parsed = JSON.parse(Buffer.from(String(cursor), "base64url").toString("utf8"));
		if (!parsed || parsed.v !== 1 || !Number.isInteger(parsed.offset) || parsed.offset < 0) throw new Error();
		return parsed.offset;
	} catch {
		const error = new Error("Invalid pagination cursor");
		error.status = 400;
		throw error;
	}
}

const USAGE = {
	developer_shared: {
		basis: "developer_shared",
		reviewed_mapping_ref: "developer-drive:jade:publicly_shareable:reviewed-2025-08-12",
		shareability: "publicly_shareable_after_review",
		reviewed_at: "2025-08-12T10:00:00Z",
	},
	developer_public: {
		basis: "developer_public",
		reviewed_mapping_ref: "developer-public:jade:obra-2026-12",
		shareability: "public",
		reviewed_at: "2026-12-10T18:00:00Z",
	},
};

export const EVIDENCE = {
	coverPage: "https://evidence.example/permalink/jade/facade-2025-08",
	galleryPage: "https://evidence.example/permalink/jade/interior-2025-08",
	constructionPage: "https://evidence.example/permalink/jade/obra-2026-12",
	usageRef: "developer-drive:jade:publicly_shareable:reviewed-2025-08-12",
};

export function coverMedia(storageKey, alt, width = 1800, height = 1200, mimeType = "image/webp") {
	return {
		provider: "local",
		id: `media-${storageKey.replace(/\.[a-z0-9]+$/i, "")}`,
		alt,
		mimeType,
		filename: storageKey,
		width,
		height,
		meta: { storageKey },
	};
}

export function galleryEntry({ storageKey, hash, alt, caption, category = "exterior", capturedAt = "2025-08-11T14:36:53Z", basis = "camera", sourcePage = EVIDENCE.galleryPage, isRealEstate = true, order = 0 }) {
	return {
		image: coverMedia(storageKey, alt),
		caption,
		alt,
		source_page: sourcePage,
		captured_at: capturedAt,
		captured_at_basis: basis,
		content_hash: hash,
		width: 1800,
		height: 1200,
		category,
		is_real_estate: isRealEstate,
		score: 0.94,
		rank: order + 1,
		usage_provenance: JSON.stringify(USAGE.developer_shared),
	};
}

export function coverMeta({ storageKey, hash, alt, caption = null, category = "exterior", sourcePage = EVIDENCE.coverPage, capturedAt = "2025-08-11T14:36:53Z", basis = "camera" }) {
	return {
		source_page: sourcePage,
		captured_at: capturedAt,
		captured_at_basis: basis,
		usage_provenance: USAGE.developer_shared,
		content_hash: hash,
		width: 1800,
		height: 1200,
		alt,
		caption,
		category,
		is_real_estate: true,
		score: 0.94,
		rank: 1,
	};
}

export function constructionEntry({ storageKey, order = 0, capturedAt, basis, sourcePage = EVIDENCE.constructionPage, caption = null, alt = null }) {
	return {
		sha256: `sha-${storageKey}`,
		mediaId: `media-${storageKey.replace(/\.[a-z0-9]+$/i, "")}`,
		storageKey,
		category: "construction",
		captured_at: capturedAt,
		captured_at_basis: basis,
		order,
		caption,
		alt,
		source_page: sourcePage,
		usage_provenance: USAGE.developer_public,
	};
}

/** Shared facts exactly as site-writer's sharedFields writes them, overridden per case. */
export function sharedFacts(overrides = {}) {
	return {
		source: "srv-content-platform",
		source_id: "jade",
		town: "Tulum",
		town_slug: "tulum",
		place_id: null,
		neighbourhood_slug: "aldea-zama",
		location_precision: "place",
		lat: 20.2114,
		lng: -87.4298,
		price_from: 250000,
		price_to: 420000,
		currency: "USD",
		price_sheet_date_min: "2026-11-30",
		price_sheet_date_max: "2026-12-15",
		price_sheet_date: "2026-12-15",
		price_date_basis: "printed",
		unit_inventory: [
			{ unitType: "Jade 1BR", bedrooms: 1, bathrooms: 1, sizeM2: 62, price: 250000, currency: "USD", sheetDate: "2026-11-30", sheetDateBasis: "printed", availability: "available" },
			{ unitType: "Jade 3BR", bedrooms: 3, bathrooms: 2.5, sizeM2: 138, price: 420000, currency: "USD", sheetDate: "2026-12-15", sheetDateBasis: "printed", availability: "sold" },
		],
		availability: "available",
		delivery_status: "under_construction",
		delivery_date: "2027-06-30",
		bedrooms_min: 1,
		bedrooms_max: 3,
		size_m2_min: 62,
		size_m2_max: 138,
		bathrooms: 2,
		lot_area_m2_min: null,
		lot_area_m2_max: null,
		total_units: 42,
		developer: "Fixture Developer",
		property_types: ["condo"],
		updated_from_source_at: "2026-12-20T18:00:00Z",
		withdrawn: false,
		withdrawn_at: null,
		replacement_source_id: null,
		confidence: null,
		sales_progress: null,
		price_position: null,
		last_activity_at: "2026-12-15",
		construction_updates: null,
		cover: null,
		cover_meta: null,
		...overrides,
	};
}

/** Per-locale fields exactly as site-writer's localeFields writes them. */
export function localeFields(overrides = {}) {
	return {
		unit_types: "1, 2 & 3 Bedrooms",
		financing_plan: "Pagos 30-30-40",
		gallery: [],
		title: "Jade",
		summary: "English summary",
		brief: "English brief",
		notices: ["Price list updated"],
		...overrides,
	};
}

function daysAgoIso(days) {
	return new Date(Date.now() - days * 86_400_000).toISOString();
}
function daysAgoDate(days) {
	return daysAgoIso(days).slice(0, 10);
}

const JADE_SHARED = sharedFacts({
	source_id: "jade",
	place_id: "place-tulum-001",
	// Contract sourced facts: snake_case amenities (including an unknown preset), the
	// date-ordered price_history array with one range point, and price_per_sqm.
	amenities: ["pool", "gym", "roof_garden", "pet_friendly", "rooftop_bar"],
	price_history: [
		{ date: "2026-04-24", price: 240000, priceMax: null, currency: "USD" },
		{ date: "2026-12-15", price: 250000, priceMax: 420000, currency: "USD" },
	],
	price_per_sqm: { currency: "USD", indicative: true, values: { price_1_bed: 2400 } },
	// Three-facts contract example: high confidence with EN/ES reasons, sales progress with a
	// non-null change, and two price-position unit types (one indicative, one not).
	confidence: {
		level: "high",
		reasons: ["two developer price sheets agree", "unit inventory dated 2026-12-15"],
		reasonsEs: ["dos hojas de precios del desarrollador coinciden", "inventario de unidades fechado 2026-12-15"],
		sourcesNewest: "2026-12-15T18:00:00Z",
	},
	sales_progress: {
		soldShare: 0.5,
		unitsPrinted: 42,
		sold: 21,
		asOf: "2026-12-15",
		stale: false,
		change: { fromShare: 0.357, soldDelta: 6, shareDeltaPts: 14.3, months: 3 },
		changeNullReason: null,
	},
	price_position: {
		types: {
			"1_bed": {
				value: 2400,
				currency: "USD",
				statedValue: 2400,
				statedCurrency: "USD",
				rateAsOf: "2026-12-15",
				townMedian: 2610,
				ratio: 0.91954,
				cohortSize: 18,
				indicative: true,
			},
			"3_bed": {
				value: 3100,
				currency: "USD",
				statedValue: null,
				statedCurrency: null,
				rateAsOf: null,
				townMedian: 2900,
				ratio: 1.069,
				cohortSize: 9,
				indicative: false,
			},
		},
	},
	cover: coverMedia("jade-facade-cover.webp", "Jade front facade"),
	cover_meta: coverMeta({
		storageKey: "jade-facade-cover.webp",
		hash: "hash-cover-jade",
		alt: { en: "Jade facade", es: null },
		caption: { en: "Facade", es: null },
	}),
});

const JADE_GALLERY_EN = [
	galleryEntry({ storageKey: "jade-facade-cover.webp", hash: "hash-cover-jade", alt: "Jade facade", caption: "Facade", category: "exterior", order: 0 }),
	galleryEntry({ storageKey: "jade-interior-en.webp", hash: "hash-interior-jade-en", alt: "Jade living room", caption: "Living room", category: "interior", order: 1 }),
	// These never belong in the marketing gallery; they are filtered even if present.
	galleryEntry({ storageKey: "jade-floorplan.webp", hash: "hash-floor-jade", alt: "Floor plan", caption: "Floor plan", category: "floor_plan", order: 2 }),
	galleryEntry({ storageKey: "jade-obra.webp", hash: "hash-obra-jade", alt: "Construction", caption: "Construction", category: "construction", order: 3 }),
	galleryEntry({ storageKey: "jade-not-real.webp", hash: "hash-notreal-jade", alt: "Render", caption: "Not real estate", category: "render", isRealEstate: false, order: 4 }),
	// A gallery entry without an addressable storage key is skipped, never built from its id.
	{ ...galleryEntry({ storageKey: "jade-unkeyed.webp", hash: "hash-unkeyed-jade", alt: "Unkeyed", caption: "Unkeyed", order: 5 }), image: { provider: "local", id: "bare-floor-id", alt: "Unkeyed", caption: "Unkeyed" } },
];

const JADE_GALLERY_ES = [
	// Spanish alt/caption may be null: keep null, never fall back to the English values.
	galleryEntry({ storageKey: "jade-facade-cover.webp", hash: "hash-cover-jade", alt: null, caption: null, category: "exterior", order: 0 }),
	galleryEntry({ storageKey: "jade-interior-es.webp", hash: "hash-interior-jade-es", alt: null, caption: "Sala", category: "interior", order: 1 }),
];

// Construction updates are stored per locale with their localized caption/alt scalar; ES null stays null.
const JADE_CONSTRUCTION_EN = [
	// first_seen is newer but must never advance freshness/last_activity_at.
	constructionEntry({ storageKey: "jade-obra-received.jpg", order: 1, capturedAt: "2026-12-21T00:00:00Z", basis: "first_seen", caption: "Construction, received", alt: "Jade site received" }),
	constructionEntry({ storageKey: "jade-obra-2026-12.webp", order: 0, capturedAt: "2026-12-10T16:00:00Z", basis: "source_modified", caption: "Construction, December 2026", alt: "Jade under construction" }),
];
const JADE_CONSTRUCTION_ES = [
	constructionEntry({ storageKey: "jade-obra-received.jpg", order: 1, capturedAt: "2026-12-21T00:00:00Z", basis: "first_seen", caption: null, alt: null }),
	constructionEntry({ storageKey: "jade-obra-2026-12.webp", order: 0, capturedAt: "2026-12-10T16:00:00Z", basis: "source_modified", caption: "Obra, diciembre de 2026", alt: null }),
];

export function createW6IngestionFixture() {
	const collections = { listings: [], places: [], signals: [], datasets: [] };
	const idOf = (tag) => `01W6${tag.toUpperCase().replace(/[^A-Z0-9]/g, "").padEnd(22, "0").slice(0, 22)}`;

	const pushListing = (tag, slug, locale, group, data) => {
		const id = idOf(tag);
		collections.listings.push({ id, slug, locale, translationGroup: group, data });
		return id;
	};

	// 1. Contract example: bilingual EN/ES pair, shared facts + per-locale copy/media.
	pushListing("jade-en", "jade", "en", "grp-jade", {
		...JADE_SHARED,
		construction_updates: JADE_CONSTRUCTION_EN,
		...localeFields({ gallery: JADE_GALLERY_EN, title: "Jade", summary: "English summary", brief: "English brief", notices: ["Price list updated"] }),
	});
	pushListing("jade-es", "jade-es", "es", "grp-jade", {
		...JADE_SHARED,
		construction_updates: JADE_CONSTRUCTION_ES,
		...localeFields({
			gallery: JADE_GALLERY_ES,
			title: "Jade",
			summary: "Resumen en español",
			brief: null,
			notices: null,
			// Shared-by-writer today, but null Spanish row values must stay null (no EN fallback).
			unit_types: null,
			financing_plan: null,
		}),
	});

	// 2. Freshness evidence: stored old last_activity_at must win over a recent updated_from_source_at
	// and a first_seen construction update.
	{
		const cover = coverMedia("stale-stored.webp", "Stale stored");
		const data = sharedFacts({
			source_id: "stale-stored",
			title: "Stale stored",
			price_sheet_date_min: daysAgoDate(130),
			price_sheet_date_max: daysAgoDate(120),
			price_sheet_date: daysAgoDate(120),
			last_activity_at: daysAgoDate(120),
			updated_from_source_at: daysAgoIso(1),
			construction_updates: [constructionEntry({ storageKey: "stale-obra.jpg", capturedAt: daysAgoIso(1), basis: "first_seen" })],
			cover,
			cover_meta: coverMeta({ storageKey: "stale-stored.webp", hash: "hash-stale-stored", alt: { en: "Stale", es: "Stale" }, sourcePage: EVIDENCE.coverPage }),
		});
		data.gallery = [];
		pushListing("stale-en", "stale-stored", "en", "grp-stale-stored", { ...data, ...localeFields({ title: "Stale stored", summary: "Stale stored fixture", brief: null, notices: [] }) });
	}

	// 3. Camera/source_modified construction may advance freshness; first_seen may not.
	{
		const cover = coverMedia("camera-only.webp", "Camera only");
		const data = sharedFacts({
			source_id: "camera-only",
			price_sheet_date_min: daysAgoDate(500),
			price_sheet_date_max: daysAgoDate(500),
			price_sheet_date: daysAgoDate(500),
			// The platform should store this; omit it here to prove the front's max-of-evidence rule too.
			last_activity_at: null,
			updated_from_source_at: daysAgoIso(1),
			construction_updates: [
				constructionEntry({ storageKey: "cam-obra.jpg", order: 0, capturedAt: daysAgoIso(10), basis: "camera" }),
				constructionEntry({ storageKey: "cam-received.jpg", order: 1, capturedAt: daysAgoIso(1), basis: "first_seen" }),
			],
			cover,
			cover_meta: coverMeta({ storageKey: "camera-only.webp", hash: "hash-camera-only", alt: { en: "Camera only", es: null } }),
		});
		pushListing("camera-en", "camera-only", "en", "grp-camera-only", { ...data, ...localeFields({ title: "Camera only", summary: "Camera evidence", brief: null, notices: [], unit_types: null, financing_plan: null }) });
	}
	{
		const cover = coverMedia("first-seen-only.webp", "First seen only");
		const data = sharedFacts({
			source_id: "first-seen-only",
			price_sheet_date_min: daysAgoDate(500),
			price_sheet_date_max: daysAgoDate(500),
			price_sheet_date: daysAgoDate(500),
			last_activity_at: null,
			updated_from_source_at: daysAgoIso(1),
			construction_updates: [constructionEntry({ storageKey: "fs-obra.jpg", capturedAt: daysAgoIso(1), basis: "first_seen" })],
			cover,
			cover_meta: coverMeta({ storageKey: "first-seen-only.webp", hash: "hash-first-seen-only", alt: { en: "First seen", es: null } }),
		});
		pushListing("firstseen-en", "first-seen-only", "en", "grp-first-seen-only", { ...data, ...localeFields({ title: "First seen only", summary: "Received only", brief: null, notices: [], unit_types: null, financing_plan: null }) });
	}
	// 3b. Full timestamp price/activity values remain accepted alongside date-only fields.
	{
		const cover = coverMedia("full-ts.webp", "Full timestamp");
		const data = sharedFacts({
			source_id: "full-timestamps",
			price_sheet_date_min: "2026-11-30T12:00:00Z",
			price_sheet_date_max: "2026-12-15T16:30:00Z",
			price_sheet_date: "2026-12-15T16:30:00Z",
			price_date_basis: "drive_modified",
			last_activity_at: "2026-12-15T16:30:00Z",
			updated_from_source_at: "2026-12-20T18:00:00Z",
			construction_updates: null,
			cover,
			cover_meta: coverMeta({ storageKey: "full-ts.webp", hash: "hash-full-ts", alt: { en: "Full timestamp", es: null }, capturedAt: "2026-12-10T10:00:00Z" }),
		});
		pushListing("fullts-en", "full-timestamps", "en", "grp-full-timestamps", { ...data, ...localeFields({ title: "Full timestamp", summary: "Full timestamp row", brief: null, notices: [], unit_types: null, financing_plan: null }) });
	}

	// 4. Held: no eligible marketing cover (null cover; then an ineligible cover category).
	{
		const data = sharedFacts({
			source_id: "held-nophoto",
			price_from: 310000,
			price_to: 310000,
			cover: null,
			cover_meta: null,
		});
		pushListing("held-nophoto-en", "held-nophoto", "en", "grp-held-nophoto", {
			...data,
			...localeFields({
				title: "Held no photo",
				summary: "Must never be listed",
				brief: null,
				notices: [],
				gallery: [galleryEntry({ storageKey: "held-floorplan.webp", hash: "hash-held-floor", alt: "Plan", caption: "Plan", category: "floor_plan" })],
			}),
		});
	}
	{
		const cover = coverMedia("held-floor-cover.webp", "Floor plan cover");
		const data = sharedFacts({
			source_id: "held-badcover",
			price_from: 320000,
			price_to: 320000,
			cover,
			cover_meta: coverMeta({ storageKey: "held-floor-cover.webp", hash: "hash-held-badcover", alt: { en: "Plan", es: null }, category: "floor_plan" }),
		});
		pushListing("held-badcover-en", "held-badcover", "en", "grp-held-badcover", {
			...data,
			...localeFields({ title: "Held bad cover", summary: "Ineligible cover category", brief: null, notices: [], gallery: [] }),
		});
	}

	// 5. Withdrawn tombstones: never in public lists/sitemaps; direct detail answers 410 with town link.
	pushListing("withdrawn-en", "withdrawn-listing", "en", "grp-withdrawn", {
		withdrawn: true,
		withdrawn_at: "2026-12-19T10:00:00Z",
		replacement_source_id: "jade",
		town_slug: "tulum",
	});
	pushListing("withdrawn-es", "withdrawn-listing-es", "es", "grp-withdrawn", {
		withdrawn: true,
		withdrawn_at: "2026-12-19T10:00:00Z",
		replacement_source_id: "jade",
		town_slug: "tulum",
	});
	pushListing("withdrawn2-en", "withdrawn-notown", "en", "grp-withdrawn-notown", {
		withdrawn: true,
		withdrawn_at: "2026-12-19T10:00:00Z",
		replacement_source_id: null,
	});
	pushListing("withdrawn3-en", "withdrawn-replacement", "en", "grp-withdrawn-replacement", {
		withdrawn: true,
		withdrawn_at: "2026-12-19T10:00:00Z",
		replacement_source_id: "jade",
	});
	// A merged tombstone keeps its own town_slug even when it names a replacement in another town.
	pushListing("withdrawn4-en", "withdrawn-retained", "en", "grp-withdrawn-retained", {
		withdrawn: true,
		withdrawn_at: "2026-12-19T10:00:00Z",
		replacement_source_id: "jade",
		town_slug: "playa-del-carmen",
		availability: "available",
		title: "Withdrawn retained",
	});

	// 6. Location precision: place pin, exact pin, none (no pin even if coords leaked), out-of-extent (no pin).
	const makeCovered = (sourceId, storageKey, overrides = {}) => {
		const cover = coverMedia(storageKey, sourceId);
		return sharedFacts({
			source_id: sourceId,
			price_from: 280000,
			price_to: 280000,
			price_sheet_date_min: daysAgoDate(5),
			price_sheet_date_max: daysAgoDate(5),
			price_sheet_date: daysAgoDate(5),
			last_activity_at: daysAgoDate(5),
			construction_updates: null,
			cover,
			cover_meta: coverMeta({ storageKey, hash: `hash-${sourceId}`, alt: { en: sourceId, es: null }, sourcePage: EVIDENCE.coverPage }),
			...overrides,
		});
	};
	pushListing("exact-en", "precision-exact", "en", "grp-precision-exact", {
		...makeCovered("precision-exact", "precision-exact.webp", { location_precision: "exact", lat: 20.2114, lng: -87.4298 }),
		...localeFields({ title: "Precision exact", summary: "Exact pin", brief: null, notices: [], unit_types: null, financing_plan: null, gallery: [] }),
	});
	pushListing("none-en", "precision-none", "en", "grp-precision-none", {
		...makeCovered("precision-none", "precision-none.webp", { location_precision: "none", lat: 20.2114, lng: -87.4298 }),
		...localeFields({ title: "Precision none", summary: "No pin", brief: null, notices: [], unit_types: null, financing_plan: null, gallery: [] }),
	});
	pushListing("outside-en", "out-of-extent", "en", "grp-out-of-extent", {
		...makeCovered("out-of-extent", "out-of-extent.webp", { location_precision: "place", lat: 40.4168, lng: -3.7038 }),
		...localeFields({ title: "Out of extent", summary: "Coordinates outside the 3D region", brief: null, notices: [], unit_types: null, financing_plan: null, gallery: [] }),
	});
	pushListing("place-en", "precision-place", "en", "grp-precision-place", {
		...makeCovered("precision-place", "precision-place.webp", { location_precision: "place", lat: 20.2114, lng: -87.4298 }),
		...localeFields({ title: "Precision place", summary: "Place pin", brief: null, notices: [], unit_types: null, financing_plan: null, gallery: [] }),
	});

	// 7. Availability states stay 200 (not withdrawals): sold_out and delivered.
	pushListing("soldout-en", "sold-out", "en", "grp-sold-out", {
		...makeCovered("sold-out", "sold-out.webp", { availability: "sold_out", delivery_status: "ready" }),
		...localeFields({ title: "Sold out", summary: "Sold out listing stays published", brief: null, notices: [], unit_types: null, financing_plan: null, gallery: [] }),
	});
	pushListing("delivered-en", "delivered", "en", "grp-delivered", {
		...makeCovered("delivered", "delivered.webp", { availability: "delivered", delivery_status: "delivered", delivery_date: "2027-01-15" }),
		...localeFields({ title: "Delivered", summary: "Delivered listing stays published", brief: null, notices: [], unit_types: null, financing_plan: null, gallery: [] }),
	});

	// 8. Unknowns stay null (never invented) with an eligible cover so it is listed.
	pushListing("nulls-en", "nulls", "en", "grp-nulls", {
		...makeCovered("nulls", "nulls.webp", {
			neighbourhood_slug: null,
			price_from: null,
			price_to: null,
			currency: null,
			price_sheet_date_min: null,
			price_sheet_date_max: null,
			price_sheet_date: null,
			price_date_basis: null,
			unit_inventory: null,
			availability: null,
			delivery_status: null,
			delivery_date: null,
			bedrooms_min: null,
			bedrooms_max: null,
			size_m2_min: null,
			size_m2_max: null,
			bathrooms: null,
			lot_area_m2_min: null,
			lot_area_m2_max: null,
			total_units: null,
			developer: null,
			property_types: [],
			last_activity_at: null,
			updated_from_source_at: null,
		}),
		...localeFields({ title: "Nulls", summary: null, brief: null, notices: null, unit_types: null, financing_plan: null, gallery: [] }),
	});

	// 8b. Three-facts coverage: medium confidence with a null change (and changeNullReason) and
	// an indicative-false price position; low confidence with no sales/price-position facts.
	pushListing("facts-medium-en", "facts-medium", "en", "grp-facts-medium", {
		...makeCovered("facts-medium", "facts-medium.webp", {
			confidence: {
				level: "medium",
				reasons: ["one developer price sheet"],
				reasonsEs: ["una hoja de precios del desarrollador"],
				sourcesNewest: "2026-12-10T09:30:00Z",
			},
			sales_progress: {
				soldShare: 0.25,
				unitsPrinted: 12,
				sold: 3,
				asOf: "2026-12-01",
				stale: true,
				change: null,
				changeNullReason: "no earlier count",
			},
			price_position: {
				types: {
					studio: {
						value: 1900,
						currency: "USD",
						statedValue: null,
						statedCurrency: null,
						rateAsOf: null,
						townMedian: 2000,
						ratio: 0.95,
						cohortSize: 6,
						indicative: false,
					},
				},
			},
		}),
		...localeFields({ title: "Facts medium", summary: "Medium confidence row", brief: null, notices: [], unit_types: null, financing_plan: null, gallery: [] }),
	});
	pushListing("facts-low-en", "facts-low", "en", "grp-facts-low", {
		...makeCovered("facts-low", "facts-low.webp", {
			confidence: {
				level: "low",
				reasons: ["single undated listing"],
				reasonsEs: ["listado único sin fecha"],
				sourcesNewest: "2026-11-01T12:00:00Z",
			},
			sales_progress: null,
			price_position: null,
		}),
		...localeFields({ title: "Facts low", summary: "Low confidence row", brief: null, notices: [], unit_types: null, financing_plan: null, gallery: [] }),
	});

	// 9. Legacy W2/W4 projection row: no contract markers and no media, but stays listed as before.
	pushListing("legacy-en", "legacy-row", "en", "grp-legacy", {
		title: "Legacy row",
		summary: "Legacy projection row",
		town: "Tulum",
		town_slug: "tulum",
		neighbourhood: "Aldea Zama",
		lat: 20.19,
		lng: -87.46,
		price_from: 200000,
		price_to: 200000,
		currency: "USD",
		price_sheet_date: "2026-12-01T00:00:00.000Z",
		size_m2_min: 80,
		size_m2_max: 100,
		bedrooms_min: 2,
		bedrooms_max: 2,
		property_types: ["Condo"],
		delivery_status: "ready",
		developer: "Legacy Dev",
		freshness: "fresh",
		freshness_as_of: "2026-12-14T11:15:06Z",
		source_id: "legacy-row",
		updated_from_source_at: "2026-12-14T11:15:06Z",
		// Legacy wrapper shape kept byte-for-byte by the adapter.
		price_history: {
			points: 2,
			first_at: "2026-01-10",
			last_at: "2026-12-01",
			change_pct: 12.5,
			clear_change: true,
			history: [
				{ date: "2026-01-10", currency: "USD", price_min: 177777.78, price_range: "USD 177,778" },
				{ date: "2026-12-01", currency: "USD", price_min: 200000, price_range: "USD 200,000" },
			],
		},
	});

	// 10. Phase-0 schema defaults on a legacy projection row: source/revision stay null while
	// source_id, withdrawn 0 and every additive null/default field is present. It is still legacy.
	pushListing("legacy-defaults-en", "legacy-defaults", "en", "grp-legacy-defaults", {
		title: "Legacy defaults row",
		summary: "Legacy row carrying every phase-0 additive default",
		town: "Tulum",
		town_slug: "tulum",
		neighbourhood: "Aldea Zama",
		neighbourhood_slug: null,
		lat: 20.19,
		lng: -87.46,
		location_precision: null,
		place_id: null,
		price_from: 200000,
		price_to: 200000,
		currency: "USD",
		price_sheet_date: "2026-12-01T00:00:00.000Z",
		price_sheet_date_min: null,
		price_sheet_date_max: null,
		price_date_basis: null,
		unit_inventory: null,
		notices: null,
		construction_updates: null,
		last_activity_at: null,
		cover: null,
		cover_meta: null,
		gallery: null,
		availability: null,
		size_m2_min: 80,
		size_m2_max: 100,
		bedrooms_min: 2,
		bedrooms_max: 2,
		bathrooms: null,
		lot_area_m2_min: null,
		lot_area_m2_max: null,
		financing_plan: null,
		unit_types: null,
		property_types: ["Condo"],
		delivery_status: "ready",
		developer: "Legacy Dev",
		freshness: "fresh",
		freshness_as_of: "2026-12-14T11:15:06Z",
		source: null,
		source_id: "legacy-defaults",
		updated_from_source_at: "2026-12-14T11:15:06Z",
		withdrawn: 0,
		withdrawn_at: null,
		replacement_source_id: null,
	});

	// 11. Legacy projection row marked withdrawn (schema-1 tombstone flag, no W6 marker):
	// still withdrawn and excluded from lists/sitemaps even though it is not a contract row.
	pushListing("legacy-withdrawn-en", "legacy-withdrawn", "en", "grp-legacy-withdrawn", {
		title: "Legacy withdrawn row",
		summary: "Legacy row withdrawn before W6",
		town: "Tulum",
		town_slug: "tulum",
		lat: 20.19,
		lng: -87.46,
		price_from: 200000,
		price_to: 200000,
		currency: "USD",
		freshness: "fresh",
		freshness_as_of: "2026-12-14T11:15:06Z",
		source: null,
		source_id: "legacy-withdrawn",
		updated_from_source_at: "2026-12-14T11:15:06Z",
		withdrawn: true,
		withdrawn_at: "2026-12-19T10:00:00Z",
		replacement_source_id: null,
	});

	// Places + one frozen FX dataset so bundle/town views read like a published site.
	collections.places.push(
		{ id: idOf("place-en"), slug: "tulum", locale: "en", translationGroup: "grp-place-tulum", data: { title: "Tulum", summary: "Tulum fixture", town_slug: "tulum", place_id: "place-tulum-001", facts: { town: "Tulum", town_slug: "tulum", listings: 10, priced: 8 } } },
		{ id: idOf("place-es"), slug: "tulum-es", locale: "es", translationGroup: "grp-place-tulum", data: { title: "Tulum", summary: "Tulum fixture ES", town_slug: "tulum", place_id: "place-tulum-001", facts: { town: "Tulum", town_slug: "tulum", listings: 10, priced: 8 } } },
	);
	collections.datasets.push({
		id: idOf("dataset-fx"),
		slug: "fx",
		locale: "en",
		translationGroup: "grp-fx",
		data: { title: "Frozen FX", as_of: "2026-12-14T11:15:06Z", data: { base: "USD", rates: { MXN: 19.8474 }, as_of: "2026-12-14T11:15:06Z", stale: true } },
	});

	const siteConfig = {
		settings: { title: "Atlas W6 Fixture", tagline: "Step 11", seo: { titleSeparator: "—" } },
		menus: { primary: { name: "primary", items: [{ label: "Explore", url: "/explore" }] } },
		locales: ["en", "es"],
		defaultLocale: "en",
	};

	const requests = [];
	const known = new Set(["listings", "places", "signals", "datasets"]);
	function checkCollection(collection) {
		if (typeof collection !== "string" || !/^[a-z][a-z0-9_]*$/.test(collection)) throw Object.assign(new Error("collection is required"), { status: 400 });
		if (!known.has(collection)) throw Object.assign(new Error(`unknown collection: ${collection}`), { status: 400 });
	}
	function resolveLocale(requested) {
		if (requested === undefined || requested === null || requested === "") return siteConfig.defaultLocale;
		if (typeof requested !== "string" || !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(requested.trim())) throw Object.assign(new Error(`invalid locale: ${JSON.stringify(requested)}`), { status: 400 });
		return requested.trim().toLowerCase();
	}
	const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

	async function handle(request) {
		if (!new URL(request.url).pathname.endsWith("/wh-content-v2")) return json({ error: "not content-v2" }, 404);
		let call;
		try {
			call = await request.json();
		} catch {
			return json({ error: "invalid JSON body" }, 400);
		}
		if (!call || typeof call.fn !== "string") return json({ error: "unknown function" }, 400);
		const args = call.args && typeof call.args === "object" ? call.args : {};
		requests.push({ fn: call.fn, args: clone(args) });
		try {
			switch (call.fn) {
				case "site":
					return json(clone(siteConfig));
				case "entries": {
					checkCollection(args.collection);
					const locale = resolveLocale(args.locale);
					const limit = args.limit === undefined ? 50 : args.limit;
					if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw Object.assign(new Error("limit must be an integer from 1 to 100"), { status: 400 });
					const rows = collections[args.collection].filter((row) => row.locale === locale);
					const start = args.cursor !== undefined ? decodeCursor(args.cursor) : 0;
					const page = rows.slice(start, start + limit);
					const hasMore = rows.length > start + limit;
					return json({ entries: clone(page), nextCursor: hasMore ? encodeCursor(start + limit) : null, hasMore, locale });
				}
				case "entry": {
					checkCollection(args.collection);
					const locale = resolveLocale(args.locale);
					if (typeof args.slug !== "string" || !args.slug.trim()) throw Object.assign(new Error("slug is required"), { status: 400 });
					const row = collections[args.collection].find((item) => item.locale === locale && item.slug === args.slug) ?? null;
					return json({ entry: row ? clone(row) : null, locale });
				}
				case "translations": {
					checkCollection(args.collection);
					if (typeof args.id !== "string" || !args.id.trim()) throw Object.assign(new Error("id is required"), { status: 400 });
					const rows = collections[args.collection];
					let source = rows.find((row) => row.id === args.id) ?? null;
					if (!source) {
						for (const locale of [siteConfig.defaultLocale, ...siteConfig.locales]) {
							const found = rows.find((row) => row.locale === locale && row.slug === args.id);
							if (found) { source = found; break; }
						}
					}
					if (!source) return json({ translationGroup: null, translations: [] });
					const group = source.translationGroup || source.id;
					const variants = rows
						.filter((row) => (row.translationGroup || row.id) === group)
						.map((row) => ({ id: row.id, locale: row.locale, slug: row.slug }))
						.sort((a, b) => (a.locale !== b.locale ? (a.locale < b.locale ? -1 : 1) : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
					return json({ translationGroup: group, translations: variants });
				}
				default:
					return json({ error: "unknown function" }, 400);
			}
		} catch (error) {
			return json({ error: error instanceof Error ? error.message : String(error) }, error?.status ?? 500);
		}
	}

	return { handle, requests, collections, siteConfig };
}
