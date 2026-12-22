/** Wire and normalized shapes for the step-11 ingestion API (docs/INGESTION-API.md). */

export const BATCH_MODES = ["replace", "patch", "backfill", "reconcile"] as const;
export type BatchMode = (typeof BATCH_MODES)[number];

export const LISTING_AVAILABILITIES = ["available", "sold_out", "delivered"] as const;
export type ListingAvailability = (typeof LISTING_AVAILABILITIES)[number];

export const UNIT_AVAILABILITIES = ["available", "reserved", "sold"] as const;
export type UnitAvailability = (typeof UNIT_AVAILABILITIES)[number];

export const DELIVERY_STATUSES = ["ready", "under_construction", "presale", "delivered", "unknown"] as const;
export const LOCATION_PRECISIONS = ["place", "exact", "none"] as const;
export const PRICE_DATE_BASES = ["printed", "drive_modified", "first_seen"] as const;
export const CONFIDENCE_LEVELS = ["high", "medium", "low"] as const;
export type ConfidenceLevel = (typeof CONFIDENCE_LEVELS)[number];
export const CAPTURE_BASES = ["camera", "source_modified", "first_seen"] as const;
export type CaptureBasis = (typeof CAPTURE_BASES)[number];
export const USAGE_BASES = ["developer_public", "developer_shared", "licensed", "own"] as const;
export type UsageBasis = (typeof USAGE_BASES)[number];

export const MEDIA_KINDS = ["property", "unit", "floor_plan", "document", "video"] as const;
export const MEDIA_CATEGORIES = ["construction", "showroom", "interior", "exterior", "amenity", "floor_plan", "render"] as const;
export const MARKETING_CATEGORIES = ["showroom", "render", "interior", "exterior", "amenity"] as const;
export const COVER_CATEGORIES = ["showroom", "render", "exterior"] as const;
export const MEDIA_MIME_TYPES = ["image/jpeg", "image/png", "image/webp", "image/avif"] as const;

export type UsageProvenance = {
  basis: UsageBasis;
  reviewed_mapping_ref: string | null;
  shareability: string | null;
  reviewed_at: string | null;
};

export type MediaEntry = {
  sha256: string;
  url: string | null;
  kind: string;
  category: string;
  is_real_estate: boolean;
  score: number | null;
  rank: number | null;
  width: number | null;
  height: number | null;
  mime: string | null;
  order: number;
  caption: Record<string, string | null>;
  alt: Record<string, string | null>;
  source_page: string | null;
  captured_at: string | null;
  captured_at_basis: string | null;
  usage_provenance: UsageProvenance | null;
};

export type UnitInventoryEntry = {
  unitType: string | null;
  bedrooms: number | null;
  bathrooms: number | null;
  sizeM2: number | null;
  price: number | null;
  currency: string | null;
  sheetDate: string | null;
  sheetDateBasis: string | null;
  availability: UnitAvailability | null;
};

export type PriceFacts = {
  from: number | null;
  to: number | null;
  currency: string | null;
  sheetDateMin: string | null;
  sheetDateMax: string | null;
  sheetDateBasis: string | null;
  unitInventory: UnitInventoryEntry[] | null;
};

export type PriceHistoryPoint = {
  date: string;
  price: number;
  priceMax: number | null;
  currency: string;
};

export type PricePerSqm = {
  currency: string;
  indicative: boolean | null;
  values: Record<string, number>;
};

export type ConfidenceFact = {
  level: ConfidenceLevel;
  reasons: string[];
  reasonsEs: string[];
  sourcesNewest: string;
};

export type SalesProgressChange = {
  fromShare: number;
  soldDelta: number;
  shareDeltaPts: number;
  months: number;
};

export type SalesProgressFact = {
  soldShare: number;
  unitsPrinted: number;
  sold: number;
  asOf: string;
  stale: boolean;
  change: SalesProgressChange | null;
  changeNullReason: string | null;
};

export type PricePositionEntry = {
  value: number;
  currency: string;
  statedValue: number | null;
  statedCurrency: string | null;
  rateAsOf: string | null;
  townMedian: number;
  ratio: number;
  cohortSize: number;
  indicative: boolean;
};

export type PricePositionFact = {
  types: Record<string, PricePositionEntry>;
};

export type Facts = {
  developer: string | null;
  propertyTypes: string[] | null;
  townSlug: string | null;
  neighbourhoodSlug: string | null;
  placeId: string | null;
  locationPrecision: string | null;
  lat: number | null;
  lng: number | null;
  price: PriceFacts;
  deliveryStatus: string | null;
  deliveryDate: string | null;
  bedroomsMin: number | null;
  bedroomsMax: number | null;
  sizeM2Min: number | null;
  sizeM2Max: number | null;
  bathrooms: number | null;
  lotAreaM2Min: number | null;
  lotAreaM2Max: number | null;
  totalUnits: number | null;
  availability: string | null;
  unitTypes: string | null;
  financingPlan: string | null;
  amenities: string[] | null;
  priceHistory: PriceHistoryPoint[] | null;
  pricePerSqm: PricePerSqm | null;
  confidence: ConfidenceFact | null;
  salesProgress: SalesProgressFact | null;
  pricePosition: PricePositionFact | null;
  updatedFromSourceAt: string | null;
};

export type CopyLocale = {
  title: string | null;
  summary: string | null;
  brief: string | null;
  notices: string[] | null;
};

/** Full stored listing state for one external id/source at one revision. */
export type ListingState = {
  externalId: string;
  revision: number;
  withdrawn: boolean;
  replacementSourceId: string | null;
  facts: Facts;
  copy: Record<string, CopyLocale>;
  media: MediaEntry[];
  coverIndex: number | null;
  constructionUpdates: MediaEntry[];
};

export type IngestSource = {
  source: string;
  tokenSha256: string;
  allowedTenants: string[];
  mediaAllowHosts: string[];
  scopes: string[];
  status: "active" | "revoked";
};

export type BatchStatus = "queued" | "processing" | "completed" | "partial" | "failed";

export type BatchCounts = {
  received: number;
  accepted: number;
  noop: number;
  stale: number;
  conflict: number;
  invalid: number;
  withdrawn: number;
  media_pending: number;
  media_failed: number;
};

export type CoverageBasis = {
  usage: Record<UsageBasis, number>;
  capturedAt: Record<CaptureBasis, number>;
};

export type Coverage = {
  listings: number;
  withCover: number;
  awaitingPhotos: number;
  unknownPlaceId: number;
  locationDowngrade: number;
  fieldClearedOnAdopt: number;
  withCoverByBasis: CoverageBasis;
};

export type MediaOutcome =
  | "uploaded"
  | "already_present"
  | "pending"
  | "rejected"
  | "failed";

export type MediaResult = {
  order: number;
  sha256: string;
  outcome: MediaOutcome;
  reason: string | null;
  mediaId?: string;
  storageKey?: string;
};

export type ItemMediaResult = {
  status: "pending" | "complete" | "partial" | "failed";
  results: MediaResult[];
};

export type BatchCountsJson = BatchCounts & { coverage: Coverage };
