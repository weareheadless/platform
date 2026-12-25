/**
 * The custom field slugs `bundle()` requests for list, explore, dashboard and sitemap views.
 *
 * These are declared `listings` slugs from `front/src/kit/collection-fields.json` (the front
 * kit manifest; `confidence`, `sales_progress` and `price_position` are declared by the
 * platform `feat/content-v2-fields` branch, commit 924ffbb0, and arrive here with the pending
 * kit sync). The heavy detail-only payloads are deliberately absent: `gallery`,
 * `construction`, `construction_updates`, `unit_inventory`, `memo`, `sold_pct`,
 * `withdrawn_at` and `replacement_source_id`. The full single-entry detail read
 * (`data.ts` `listing()`) still returns the complete row.
 *
 * Keep this as one exported constant: the manifest test and the list-path read scan both
 * validate this list, and `data.ts` is the single place that sends it.
 */
export const LISTING_LIST_FIELDS = [
	"title",
	"summary",
	"source_id",
	"town",
	"town_slug",
	"neighbourhood",
	"place_id",
	"lat",
	"lng",
	"price_from",
	"price_to",
	"currency",
	"price_sheet_date",
	"size_m2_min",
	"size_m2_max",
	"bedrooms_min",
	"bedrooms_max",
	"property_types",
	"delivery_status",
	"delivery_date",
	"total_units",
	"developer",
	"freshness",
	"freshness_as_of",
	"price_per_sqm",
	"price_history",
	"amenities",
	"confidence",
	"sales_progress",
	"price_position",
	"pois",
	"brief",
	"verdict",
	"rating",
	"cover",
	"updated_from_source_at",
	"bathrooms",
	"lot_area_m2_min",
	"lot_area_m2_max",
	"financing_plan",
	"unit_types",
	"source",
	"neighbourhood_slug",
	"location_precision",
	"availability",
	"withdrawn",
	"price_sheet_date_min",
	"price_sheet_date_max",
	"price_date_basis",
	"notices",
	"last_activity_at",
	"cover_meta",
] as const;

export type ListingListField = (typeof LISTING_LIST_FIELDS)[number];
