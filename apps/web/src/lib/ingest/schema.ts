/**
 * Strict wire validation and normalization for `/api/ingest/v1/*` (docs/INGESTION-API.md §4).
 *
 * Unknown fields are rejected, never ignored. Missing/unknown values are null; an empty string
 * is invalid where a nullable string is expected. Structural item errors reject the item;
 * media rule violations (classification, provenance, capture basis, allow-list host, publish
 * URL) reject only that media entry so the listing still ingests.
 */
import {
  BATCH_MODES,
  CAPTURE_BASES,
  CONFIDENCE_LEVELS,
  COVER_CATEGORIES,
  DELIVERY_STATUSES,
  LISTING_AVAILABILITIES,
  LOCATION_PRECISIONS,
  MARKETING_CATEGORIES,
  MEDIA_CATEGORIES,
  MEDIA_KINDS,
  MEDIA_MIME_TYPES,
  PRICE_DATE_BASES,
  UNIT_AVAILABILITIES,
  USAGE_BASES,
  type BatchMode,
  type ConfidenceFact,
  type ConfidenceLevel,
  type CopyLocale,
  type Facts,
  type IngestSource,
  type ListingState,
  type MediaEntry,
  type PriceFacts,
  type PriceHistoryPoint,
  type PricePerSqm,
  type PricePositionEntry,
  type PricePositionFact,
  type SalesProgressChange,
  type SalesProgressFact,
  type UnitInventoryEntry,
  type UsageBasis,
  type UsageProvenance,
} from "./types";
import { isRecord, cloneJson } from "./canonical";

export class IngestValidationError extends Error {
  readonly reason: string;
  readonly detail: string | null;
  constructor(reason: string, detail?: string) {
    super(detail ? `${reason}: ${detail}` : reason);
    this.name = "IngestValidationError";
    this.reason = reason;
    this.detail = detail ?? null;
  }
}

export class IngestLimitError extends Error {
  readonly status: number;
  readonly reason: string;
  readonly detail: string | null;
  constructor(status: number, reason: string, detail?: string) {
    super(detail ? `${reason}: ${detail}` : reason);
    this.name = "IngestLimitError";
    this.status = status;
    this.reason = reason;
    this.detail = detail ?? null;
  }
}

const ITEM_KEYS = new Set([
  "externalId",
  "revision",
  "withdrawn",
  "replacementSourceId",
  "facts",
  "copy",
  "media",
  "coverIndex",
  "constructionUpdates",
]);
const FACT_KEYS = new Set([
  "developer",
  "propertyTypes",
  "townSlug",
  "neighbourhoodSlug",
  "placeId",
  "locationPrecision",
  "lat",
  "lng",
  "price",
  "deliveryStatus",
  "deliveryDate",
  "bedroomsMin",
  "bedroomsMax",
  "sizeM2Min",
  "sizeM2Max",
  "bathrooms",
  "lotAreaM2Min",
  "lotAreaM2Max",
  "totalUnits",
  "availability",
  "unitTypes",
  "financingPlan",
  "amenities",
  "priceHistory",
  "pricePerSqm",
  "confidence",
  "salesProgress",
  "pricePosition",
  "updatedFromSourceAt",
]);
const PRICE_HISTORY_KEYS = new Set(["date", "price", "priceMax", "currency"]);
const PRICE_PER_SQM_KEYS = new Set(["currency", "indicative", "values"]);
const CONFIDENCE_KEYS = new Set(["level", "reasons", "reasonsEs", "sourcesNewest"]);
const SALES_PROGRESS_KEYS = new Set(["soldShare", "unitsPrinted", "sold", "asOf", "stale", "change", "changeNullReason"]);
const SALES_PROGRESS_CHANGE_KEYS = new Set(["fromShare", "soldDelta", "shareDeltaPts", "months"]);
const PRICE_POSITION_KEYS = new Set(["types"]);
const PRICE_POSITION_TYPE_KEYS = new Set([
  "value",
  "currency",
  "statedValue",
  "statedCurrency",
  "rateAsOf",
  "townMedian",
  "ratio",
  "cohortSize",
  "indicative",
]);
const PRICE_KEYS = new Set([
  "from",
  "to",
  "currency",
  "sheetDateMin",
  "sheetDateMax",
  "sheetDateBasis",
  "unitInventory",
]);
const UNIT_KEYS = new Set([
  "unitType",
  "bedrooms",
  "bathrooms",
  "sizeM2",
  "price",
  "currency",
  "sheetDate",
  "sheetDateBasis",
  "availability",
]);
const COPY_KEYS = new Set(["title", "summary", "brief", "notices"]);
const MEDIA_KEYS = new Set([
  "sha256",
  "url",
  "kind",
  "category",
  "is_real_estate",
  "score",
  "rank",
  "width",
  "height",
  "mime",
  "order",
  "caption",
  "alt",
  "source_page",
  "captured_at",
  "captured_at_basis",
  "usage_provenance",
]);
const PROVENANCE_KEYS = new Set(["basis", "reviewed_mapping_ref", "shareability", "reviewed_at"]);

const EXTERNAL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const LOCALE = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/;
const SHA256 = /^[0-9a-f]{64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const CURRENCIES = new Set(["USD", "MXN", "CAD", "EUR"]);
const MAX_AMENITIES = 50;
const MAX_AMENITY_LENGTH = 100;
const MAX_PRICE_HISTORY = 200;
const MAX_PRICE_PER_SQM_VALUES = 20;
const MAX_CONFIDENCE_REASONS = 10;
const MAX_CONFIDENCE_REASON_LENGTH = 300;
const MAX_CHANGE_NULL_REASON_LENGTH = 300;
const MAX_PRICE_POSITION_TYPES = 20;
const MAX_PRICE_POSITION_TYPE_LENGTH = 100;

export function isDateString(value: unknown): value is string {
  if (typeof value !== "string" || !DATE.test(value)) return false;
  const parsed = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
}

export function isTimestampString(value: unknown): value is string {
  if (typeof value !== "string" || !TIMESTAMP.test(value)) return false;
  return Number.isFinite(Date.parse(value));
}

function fail(reason: string, detail?: string): never {
  throw new IngestValidationError(reason, detail);
}

function checkKeys(obj: Record<string, unknown>, allowed: Set<string>, reason: string): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) fail(reason, `unknown field ${key}`);
  }
}

function optionalString(obj: Record<string, unknown>, key: string, reason: string): string | null | undefined {
  if (!(key in obj)) return undefined;
  const value = obj[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || value.trim() === "") fail(reason, `${key} must be a non-empty string or null`);
  return value;
}

function requiredString(obj: Record<string, unknown>, key: string, reason: string): string {
  const value = obj[key];
  if (typeof value !== "string" || value.trim() === "") fail(reason, `${key} is required`);
  return value;
}

function optionalNumber(obj: Record<string, unknown>, key: string, reason: string): number | null | undefined {
  if (!(key in obj)) return undefined;
  const value = obj[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) fail(reason, `${key} must be a number or null`);
  return value;
}

function optionalInteger(obj: Record<string, unknown>, key: string, reason: string, min = 0): number | null | undefined {
  const value = optionalNumber(obj, key, reason);
  if (value === null || value === undefined) return value;
  if (!Number.isInteger(value) || value < min) fail(reason, `${key} must be an integer >= ${min}`);
  return value;
}

function emptyPrice(): PriceFacts {
  return {
    from: null,
    to: null,
    currency: null,
    sheetDateMin: null,
    sheetDateMax: null,
    sheetDateBasis: null,
    unitInventory: null,
  };
}

function emptyFacts(): Facts {
  return {
    developer: null,
    propertyTypes: null,
    townSlug: null,
    neighbourhoodSlug: null,
    placeId: null,
    locationPrecision: null,
    lat: null,
    lng: null,
    price: emptyPrice(),
    deliveryStatus: null,
    deliveryDate: null,
    bedroomsMin: null,
    bedroomsMax: null,
    sizeM2Min: null,
    sizeM2Max: null,
    bathrooms: null,
    lotAreaM2Min: null,
    lotAreaM2Max: null,
    totalUnits: null,
    availability: null,
    unitTypes: null,
    financingPlan: null,
    amenities: null,
    priceHistory: null,
    pricePerSqm: null,
    confidence: null,
    salesProgress: null,
    pricePosition: null,
    updatedFromSourceAt: null,
  };
}

function parseAmenities(raw: unknown): string[] | null {
  if (raw === null || raw === undefined) return null;
  if (!Array.isArray(raw)) fail("invalid_facts", "amenities must be an array of strings or null");
  if (raw.length > MAX_AMENITIES) fail("invalid_facts", `amenities must have at most ${MAX_AMENITIES} items`);
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string") fail("invalid_facts", "amenities entries must be strings");
    const trimmed = entry.trim();
    if (!trimmed) fail("invalid_facts", "amenities entries must be non-empty strings");
    if (trimmed.length > MAX_AMENITY_LENGTH) fail("invalid_facts", `amenities entries must be at most ${MAX_AMENITY_LENGTH} characters`);
    out.push(trimmed);
  }
  return out;
}

function parsePriceHistoryPoint(raw: unknown, index: number): PriceHistoryPoint {
  if (!isRecord(raw)) fail("invalid_facts", `priceHistory[${index}] must be an object`);
  checkKeys(raw, PRICE_HISTORY_KEYS, "invalid_facts");
  const date = raw.date;
  if (typeof date !== "string" || !isDateString(date)) fail("invalid_facts", `priceHistory[${index}].date must be YYYY-MM-DD`);
  const price = raw.price;
  if (typeof price !== "number" || !Number.isFinite(price) || price < 0) {
    fail("invalid_facts", `priceHistory[${index}].price must be a finite number >= 0`);
  }
  const currency = raw.currency;
  if (typeof currency !== "string" || !CURRENCIES.has(currency)) {
    fail("invalid_facts", `priceHistory[${index}].currency must be USD, MXN, CAD or EUR`);
  }
  let priceMax: number | null = null;
  if (raw.priceMax !== undefined && raw.priceMax !== null) {
    if (typeof raw.priceMax !== "number" || !Number.isFinite(raw.priceMax) || raw.priceMax < price) {
      fail("invalid_facts", `priceHistory[${index}].priceMax must be a finite number >= price or null`);
    }
    priceMax = raw.priceMax;
  }
  return { date, price, priceMax, currency };
}

function parsePriceHistory(raw: unknown): PriceHistoryPoint[] | null {
  if (raw === null || raw === undefined) return null;
  if (!Array.isArray(raw)) fail("invalid_facts", "priceHistory must be an array or null");
  if (raw.length > MAX_PRICE_HISTORY) fail("invalid_facts", `priceHistory must have at most ${MAX_PRICE_HISTORY} points`);
  const out: PriceHistoryPoint[] = [];
  const seen = new Set<string>();
  let previousDate: string | null = null;
  for (let index = 0; index < raw.length; index += 1) {
    const point = parsePriceHistoryPoint(raw[index], index);
    if (previousDate !== null && point.date < previousDate) fail("invalid_facts", "priceHistory must be ordered oldest first");
    const key = `${point.date}|${point.currency}`;
    if (seen.has(key)) fail("invalid_facts", `priceHistory has more than one point for ${point.date} ${point.currency}`);
    seen.add(key);
    previousDate = point.date;
    out.push(point);
  }
  return out;
}

function parsePricePerSqm(raw: unknown): PricePerSqm | null {
  if (raw === null || raw === undefined) return null;
  if (!isRecord(raw)) fail("invalid_facts", "pricePerSqm must be an object or null");
  checkKeys(raw, PRICE_PER_SQM_KEYS, "invalid_facts");
  const currency = raw.currency;
  if (typeof currency !== "string" || !CURRENCIES.has(currency)) {
    fail("invalid_facts", "pricePerSqm.currency must be USD, MXN, CAD or EUR");
  }
  let indicative: boolean | null = null;
  if (raw.indicative !== undefined && raw.indicative !== null) {
    if (typeof raw.indicative !== "boolean") fail("invalid_facts", "pricePerSqm.indicative must be a boolean or null");
    indicative = raw.indicative;
  }
  if (!isRecord(raw.values)) fail("invalid_facts", "pricePerSqm.values must be an object");
  const entries = Object.entries(raw.values);
  if (entries.length < 1 || entries.length > MAX_PRICE_PER_SQM_VALUES) {
    fail("invalid_facts", `pricePerSqm.values must have 1-${MAX_PRICE_PER_SQM_VALUES} entries`);
  }
  const values: Record<string, number> = {};
  for (const [key, value] of entries) {
    if (!key.trim()) fail("invalid_facts", "pricePerSqm.values keys must be non-empty");
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
      fail("invalid_facts", `pricePerSqm.values.${key} must be a finite number > 0`);
    }
    values[key] = value;
  }
  return { currency, indicative, values };
}

function parseConfidenceReasons(raw: unknown, field: string): string[] {
  if (!Array.isArray(raw)) fail("invalid_facts", `confidence.${field} must be an array of strings`);
  if (raw.length > MAX_CONFIDENCE_REASONS) {
    fail("invalid_facts", `confidence.${field} must have at most ${MAX_CONFIDENCE_REASONS} items`);
  }
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string") fail("invalid_facts", `confidence.${field} entries must be strings`);
    if (!entry.trim()) fail("invalid_facts", `confidence.${field} entries must be non-empty strings`);
    if (entry.length > MAX_CONFIDENCE_REASON_LENGTH) {
      fail("invalid_facts", `confidence.${field} entries must be at most ${MAX_CONFIDENCE_REASON_LENGTH} characters`);
    }
    out.push(entry);
  }
  return out;
}

function parseConfidence(raw: unknown): ConfidenceFact | null {
  if (raw === null || raw === undefined) return null;
  if (!isRecord(raw)) fail("invalid_facts", "confidence must be an object or null");
  checkKeys(raw, CONFIDENCE_KEYS, "invalid_facts");
  const level = raw.level;
  if (typeof level !== "string" || !(CONFIDENCE_LEVELS as readonly string[]).includes(level)) {
    fail("invalid_facts", "confidence.level must be high, medium or low");
  }
  const reasons = parseConfidenceReasons(raw.reasons, "reasons");
  const reasonsEs = parseConfidenceReasons(raw.reasonsEs, "reasonsEs");
  const sourcesNewest = raw.sourcesNewest;
  if (!isTimestampString(sourcesNewest)) fail("invalid_facts", "confidence.sourcesNewest must be a UTC RFC 3339 timestamp");
  return { level: level as ConfidenceLevel, reasons, reasonsEs, sourcesNewest };
}

function parseSalesProgressChange(raw: unknown): SalesProgressChange {
  if (!isRecord(raw)) fail("invalid_facts", "salesProgress.change must be an object or null");
  checkKeys(raw, SALES_PROGRESS_CHANGE_KEYS, "invalid_facts");
  const fromShare = raw.fromShare;
  if (typeof fromShare !== "number" || !Number.isFinite(fromShare) || fromShare < 0 || fromShare > 1) {
    fail("invalid_facts", "salesProgress.change.fromShare must be a number between 0 and 1");
  }
  const soldDelta = raw.soldDelta;
  if (typeof soldDelta !== "number" || !Number.isInteger(soldDelta)) {
    fail("invalid_facts", "salesProgress.change.soldDelta must be an integer");
  }
  const shareDeltaPts = raw.shareDeltaPts;
  if (typeof shareDeltaPts !== "number" || !Number.isFinite(shareDeltaPts)) {
    fail("invalid_facts", "salesProgress.change.shareDeltaPts must be a finite number");
  }
  const months = raw.months;
  if (typeof months !== "number" || !Number.isFinite(months) || months <= 0) {
    fail("invalid_facts", "salesProgress.change.months must be a finite number > 0");
  }
  return { fromShare, soldDelta, shareDeltaPts, months };
}

function parseSalesProgress(raw: unknown): SalesProgressFact | null {
  if (raw === null || raw === undefined) return null;
  if (!isRecord(raw)) fail("invalid_facts", "salesProgress must be an object or null");
  checkKeys(raw, SALES_PROGRESS_KEYS, "invalid_facts");
  const soldShare = raw.soldShare;
  if (typeof soldShare !== "number" || !Number.isFinite(soldShare) || soldShare < 0 || soldShare > 1) {
    fail("invalid_facts", "salesProgress.soldShare must be a number between 0 and 1");
  }
  const unitsPrinted = raw.unitsPrinted;
  if (typeof unitsPrinted !== "number" || !Number.isInteger(unitsPrinted) || unitsPrinted < 0) {
    fail("invalid_facts", "salesProgress.unitsPrinted must be an integer >= 0");
  }
  const sold = raw.sold;
  if (typeof sold !== "number" || !Number.isInteger(sold) || sold < 0) {
    fail("invalid_facts", "salesProgress.sold must be an integer >= 0");
  }
  if (sold > unitsPrinted) fail("invalid_facts", "salesProgress.sold must be <= salesProgress.unitsPrinted");
  const asOf = raw.asOf;
  if (typeof asOf !== "string" || !isDateString(asOf)) fail("invalid_facts", "salesProgress.asOf must be YYYY-MM-DD");
  let stale = false;
  if (raw.stale !== undefined && raw.stale !== null) {
    if (typeof raw.stale !== "boolean") fail("invalid_facts", "salesProgress.stale must be a boolean");
    stale = raw.stale;
  }
  if (!("change" in raw)) fail("invalid_facts", "salesProgress.change is required (an object or null)");
  const change = raw.change === null || raw.change === undefined ? null : parseSalesProgressChange(raw.change);
  let changeNullReason: string | null = null;
  if (raw.changeNullReason !== undefined && raw.changeNullReason !== null) {
    if (typeof raw.changeNullReason !== "string" || !raw.changeNullReason.trim()) {
      fail("invalid_facts", "salesProgress.changeNullReason must be a non-empty string or null");
    }
    if (raw.changeNullReason.length > MAX_CHANGE_NULL_REASON_LENGTH) {
      fail("invalid_facts", `salesProgress.changeNullReason must be at most ${MAX_CHANGE_NULL_REASON_LENGTH} characters`);
    }
    changeNullReason = raw.changeNullReason;
  }
  if (change !== null && changeNullReason !== null) {
    fail("invalid_facts", "salesProgress.changeNullReason is only valid when change is null");
  }
  return { soldShare, unitsPrinted, sold, asOf, stale, change, changeNullReason };
}

function parsePricePositionEntry(raw: unknown, key: string): PricePositionEntry {
  if (!isRecord(raw)) fail("invalid_facts", `pricePosition.types[${JSON.stringify(key)}] must be an object`);
  checkKeys(raw, PRICE_POSITION_TYPE_KEYS, "invalid_facts");
  const value = raw.value;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    fail("invalid_facts", `pricePosition.types[${JSON.stringify(key)}].value must be a finite number > 0`);
  }
  const currency = raw.currency;
  if (typeof currency !== "string" || !CURRENCIES.has(currency)) {
    fail("invalid_facts", `pricePosition.types[${JSON.stringify(key)}].currency must be USD, MXN, CAD or EUR`);
  }
  const statedValue = optionalNumber(raw, "statedValue", "invalid_facts");
  if (statedValue !== undefined && statedValue !== null && !Number.isFinite(statedValue)) {
    fail("invalid_facts", `pricePosition.types[${JSON.stringify(key)}].statedValue must be a finite number or null`);
  }
  let statedCurrency: string | null = null;
  if (raw.statedCurrency !== undefined && raw.statedCurrency !== null) {
    if (typeof raw.statedCurrency !== "string" || !CURRENCIES.has(raw.statedCurrency)) {
      fail("invalid_facts", `pricePosition.types[${JSON.stringify(key)}].statedCurrency must be USD, MXN, CAD, EUR or null`);
    }
    statedCurrency = raw.statedCurrency;
  }
  let rateAsOf: string | null = null;
  if (raw.rateAsOf !== undefined && raw.rateAsOf !== null) {
    if (typeof raw.rateAsOf !== "string" || !isDateString(raw.rateAsOf)) {
      fail("invalid_facts", `pricePosition.types[${JSON.stringify(key)}].rateAsOf must be YYYY-MM-DD or null`);
    }
    rateAsOf = raw.rateAsOf;
  }
  const townMedian = raw.townMedian;
  if (typeof townMedian !== "number" || !Number.isFinite(townMedian) || townMedian <= 0) {
    fail("invalid_facts", `pricePosition.types[${JSON.stringify(key)}].townMedian must be a finite number > 0`);
  }
  const ratio = raw.ratio;
  if (typeof ratio !== "number" || !Number.isFinite(ratio)) {
    fail("invalid_facts", `pricePosition.types[${JSON.stringify(key)}].ratio must be a finite number`);
  }
  const cohortSize = raw.cohortSize;
  if (typeof cohortSize !== "number" || !Number.isInteger(cohortSize) || cohortSize < 5) {
    fail("invalid_facts", `pricePosition.types[${JSON.stringify(key)}].cohortSize must be an integer >= 5`);
  }
  const indicative = raw.indicative;
  if (typeof indicative !== "boolean") {
    fail("invalid_facts", `pricePosition.types[${JSON.stringify(key)}].indicative must be a boolean`);
  }
  return {
    value,
    currency,
    statedValue: statedValue ?? null,
    statedCurrency,
    rateAsOf,
    townMedian,
    ratio,
    cohortSize,
    indicative,
  };
}

function parsePricePosition(raw: unknown): PricePositionFact | null {
  if (raw === null || raw === undefined) return null;
  if (!isRecord(raw)) fail("invalid_facts", "pricePosition must be an object or null");
  checkKeys(raw, PRICE_POSITION_KEYS, "invalid_facts");
  if (!isRecord(raw.types)) fail("invalid_facts", "pricePosition.types must be an object");
  const entries = Object.entries(raw.types);
  if (entries.length > MAX_PRICE_POSITION_TYPES) {
    fail("invalid_facts", `pricePosition.types must have at most ${MAX_PRICE_POSITION_TYPES} entries`);
  }
  const types: Record<string, PricePositionEntry> = {};
  for (const [key, entry] of entries) {
    if (!key.trim()) fail("invalid_facts", "pricePosition.types keys must be non-empty");
    if (key.length > MAX_PRICE_POSITION_TYPE_LENGTH) {
      fail("invalid_facts", `pricePosition.types keys must be at most ${MAX_PRICE_POSITION_TYPE_LENGTH} characters`);
    }
    types[key] = parsePricePositionEntry(entry, key);
  }
  return { types };
}

function parseUnitInventoryEntry(raw: unknown, index: number): UnitInventoryEntry {
  if (!isRecord(raw)) fail("invalid_unit_inventory", `unitInventory[${index}] must be an object`);
  checkKeys(raw, UNIT_KEYS, "invalid_unit_inventory");
  const availability = raw.availability;
  if (availability !== undefined && availability !== null && (typeof availability !== "string" || !(UNIT_AVAILABILITIES as readonly string[]).includes(availability))) {
    fail("invalid_unit_inventory", `unitInventory[${index}].availability`);
  }
  const basis = raw.sheetDateBasis;
  if (basis !== undefined && basis !== null && (typeof basis !== "string" || !(PRICE_DATE_BASES as readonly string[]).includes(basis))) {
    fail("invalid_unit_inventory", `unitInventory[${index}].sheetDateBasis`);
  }
  const sheetDate = optionalString(raw, "sheetDate", "invalid_unit_inventory");
  if (sheetDate && !isDateString(sheetDate)) fail("invalid_unit_inventory", `unitInventory[${index}].sheetDate`);
  const currency = optionalString(raw, "currency", "invalid_unit_inventory");
  if (currency && !CURRENCIES.has(currency)) fail("invalid_unit_inventory", `unitInventory[${index}].currency`);
  const bedrooms = optionalInteger(raw, "bedrooms", "invalid_unit_inventory");
  const bathrooms = optionalNumber(raw, "bathrooms", "invalid_unit_inventory");
  const sizeM2 = optionalNumber(raw, "sizeM2", "invalid_unit_inventory");
  const price = optionalNumber(raw, "price", "invalid_unit_inventory");
  if (bathrooms !== undefined && bathrooms !== null && bathrooms < 0) fail("invalid_unit_inventory", `unitInventory[${index}].bathrooms`);
  if (sizeM2 !== undefined && sizeM2 !== null && sizeM2 < 0) fail("invalid_unit_inventory", `unitInventory[${index}].sizeM2`);
  if (price !== undefined && price !== null && price < 0) fail("invalid_unit_inventory", `unitInventory[${index}].price`);
  const unitType = optionalString(raw, "unitType", "invalid_unit_inventory");
  return {
    unitType: unitType ?? null,
    bedrooms: bedrooms ?? null,
    bathrooms: bathrooms ?? null,
    sizeM2: sizeM2 ?? null,
    price: price ?? null,
    currency: currency ?? null,
    sheetDate: sheetDate ?? null,
    sheetDateBasis: (basis as string | null | undefined) ?? null,
    availability: (availability as UnitInventoryEntry["availability"] | null | undefined) ?? null,
  };
}

type PartialPrice = Partial<PriceFacts>;

function parsePrice(raw: unknown, partial: boolean): PartialPrice | null {
  if (raw === null || raw === undefined) return partial ? null : emptyPrice();
  if (!isRecord(raw)) fail("invalid_price", "price must be an object or null");
  checkKeys(raw, PRICE_KEYS, "invalid_price");
  const out: PartialPrice = {};
  const from = optionalNumber(raw, "from", "invalid_price");
  if (from !== undefined) {
    if (from !== null && from < 0) fail("invalid_price", "price.from must be >= 0");
    out.from = from;
  }
  const to = optionalNumber(raw, "to", "invalid_price");
  if (to !== undefined) {
    if (to !== null && to < 0) fail("invalid_price", "price.to must be >= 0");
    out.to = to;
  }
  const currency = optionalString(raw, "currency", "invalid_price");
  if (currency !== undefined) {
    if (currency !== null && !CURRENCIES.has(currency)) fail("invalid_price", "price.currency is not supported");
    out.currency = currency;
  }
  const sheetDateMin = optionalString(raw, "sheetDateMin", "invalid_price");
  if (sheetDateMin !== undefined) {
    if (sheetDateMin !== null && !isDateString(sheetDateMin)) fail("invalid_price", "price.sheetDateMin");
    out.sheetDateMin = sheetDateMin;
  }
  const sheetDateMax = optionalString(raw, "sheetDateMax", "invalid_price");
  if (sheetDateMax !== undefined) {
    if (sheetDateMax !== null && !isDateString(sheetDateMax)) fail("invalid_price", "price.sheetDateMax");
    out.sheetDateMax = sheetDateMax;
  }
  const family = optionalString(raw, "sheetDateBasis", "invalid_price");
  if (family !== undefined) {
    if (family !== null && !(PRICE_DATE_BASES as readonly string[]).includes(family)) fail("invalid_price", "price.sheetDateBasis");
    out.sheetDateBasis = family;
  }
  if ("unitInventory" in raw) {
    const inv = raw.unitInventory;
    if (inv === null) out.unitInventory = null;
    else if (!Array.isArray(inv)) fail("invalid_price", "price.unitInventory must be an array or null");
    else out.unitInventory = inv.map((entry, index) => parseUnitInventoryEntry(entry, index));
  }
  if (!partial) {
    return {
      from: out.from ?? null,
      to: out.to ?? null,
      currency: out.currency ?? null,
      sheetDateMin: out.sheetDateMin ?? null,
      sheetDateMax: out.sheetDateMax ?? null,
      sheetDateBasis: out.sheetDateBasis ?? null,
      unitInventory: out.unitInventory === undefined ? null : out.unitInventory,
    };
  }
  return out;
}

type PartialFacts = Partial<Omit<Facts, "price">> & { price?: PartialPrice | null };

function parseFacts(raw: unknown, partial: boolean): PartialFacts | null {
  if (raw === null || raw === undefined) return null;
  if (!isRecord(raw)) fail("invalid_facts", "facts must be an object or null");
  checkKeys(raw, FACT_KEYS, "invalid_facts");
  const out: PartialFacts = {};
  const developer = optionalString(raw, "developer", "invalid_facts");
  if (developer !== undefined) out.developer = developer;
  if ("propertyTypes" in raw) {
    const types = raw.propertyTypes;
    if (types === null) out.propertyTypes = null;
    else if (!Array.isArray(types) || types.some((entry) => typeof entry !== "string" || entry.trim() === "")) {
      fail("invalid_facts", "propertyTypes must be an array of non-empty strings or null");
    } else out.propertyTypes = types as string[];
  }
  const townSlug = optionalString(raw, "townSlug", "invalid_facts");
  if (townSlug !== undefined) {
    if (townSlug !== null && !EXTERNAL_ID.test(townSlug)) fail("invalid_facts", "townSlug is not a valid slug");
    out.townSlug = townSlug;
  }
  const neighbourhoodSlug = optionalString(raw, "neighbourhoodSlug", "invalid_facts");
  if (neighbourhoodSlug !== undefined) {
    if (neighbourhoodSlug !== null && !EXTERNAL_ID.test(neighbourhoodSlug)) fail("invalid_facts", "neighbourhoodSlug is not a valid slug");
    out.neighbourhoodSlug = neighbourhoodSlug;
  }
  const placeId = optionalString(raw, "placeId", "invalid_facts");
  if (placeId !== undefined) out.placeId = placeId;
  if ("locationPrecision" in raw) {
    const precision = raw.locationPrecision;
    if (precision === null) out.locationPrecision = null;
    else if (typeof precision !== "string" || !(LOCATION_PRECISIONS as readonly string[]).includes(precision)) {
      fail("invalid_facts", "locationPrecision must be place, exact, none or null");
    } else out.locationPrecision = precision;
  }
  const lat = optionalNumber(raw, "lat", "invalid_facts");
  if (lat !== undefined) {
    if (lat !== null && (lat < -90 || lat > 90)) fail("invalid_facts", "lat out of range");
    out.lat = lat;
  }
  const lng = optionalNumber(raw, "lng", "invalid_facts");
  if (lng !== undefined) {
    if (lng !== null && (lng < -180 || lng > 180)) fail("invalid_facts", "lng out of range");
    out.lng = lng;
  }
  if ("price" in raw) out.price = parsePrice(raw.price, partial);
  if ("deliveryStatus" in raw) {
    const status = raw.deliveryStatus;
    if (status === null) out.deliveryStatus = null;
    else if (typeof status !== "string" || !(DELIVERY_STATUSES as readonly string[]).includes(status)) {
      fail("invalid_facts", "deliveryStatus is not supported");
    } else out.deliveryStatus = status;
  }
  const deliveryDate = optionalString(raw, "deliveryDate", "invalid_facts");
  if (deliveryDate !== undefined) {
    if (deliveryDate !== null && !isDateString(deliveryDate)) fail("invalid_facts", "deliveryDate must be YYYY-MM-DD");
    out.deliveryDate = deliveryDate;
  }
  const numbers: Array<keyof Facts> = [
    "bedroomsMin",
    "bedroomsMax",
    "sizeM2Min",
    "sizeM2Max",
    "bathrooms",
    "lotAreaM2Min",
    "lotAreaM2Max",
    "totalUnits",
  ];
  for (const key of numbers) {
    const value = optionalNumber(raw, key, "invalid_facts");
    if (value !== undefined) {
      if (value !== null && value < 0) fail("invalid_facts", `${key} must be >= 0`);
      (out as Record<string, unknown>)[key] = value;
    }
  }
  if ("availability" in raw) {
    const availability = raw.availability;
    if (availability === null) out.availability = null;
    else if (typeof availability !== "string" || !(LISTING_AVAILABILITIES as readonly string[]).includes(availability)) {
      fail("invalid_listing_availability", "availability at listing level must be available, sold_out, delivered or null");
    } else out.availability = availability;
  }
  const unitTypes = optionalString(raw, "unitTypes", "invalid_facts");
  if (unitTypes !== undefined) out.unitTypes = unitTypes;
  const financingPlan = optionalString(raw, "financingPlan", "invalid_facts");
  if (financingPlan !== undefined) out.financingPlan = financingPlan;
  if ("amenities" in raw) out.amenities = parseAmenities(raw.amenities);
  if ("priceHistory" in raw) out.priceHistory = parsePriceHistory(raw.priceHistory);
  if ("pricePerSqm" in raw) out.pricePerSqm = parsePricePerSqm(raw.pricePerSqm);
  if ("confidence" in raw) out.confidence = parseConfidence(raw.confidence);
  if ("salesProgress" in raw) out.salesProgress = parseSalesProgress(raw.salesProgress);
  if ("pricePosition" in raw) out.pricePosition = parsePricePosition(raw.pricePosition);
  if ("updatedFromSourceAt" in raw) {
    const updated = raw.updatedFromSourceAt;
    if (updated === null) out.updatedFromSourceAt = null;
    else if (!isTimestampString(updated)) fail("invalid_facts", "updatedFromSourceAt must be a UTC RFC 3339 timestamp or null");
    else out.updatedFromSourceAt = updated;
  }
  if (!partial) {
    const full = { ...emptyFacts(), ...out, price: { ...emptyPrice(), ...(out.price ?? {}) } } as Facts;
    return full;
  }
  return out;
}

function parseLocaleCopy(raw: unknown, locale: string, partial: boolean): Partial<CopyLocale> | null {
  if (raw === null || raw === undefined) return null;
  if (!isRecord(raw)) fail("invalid_copy", `copy.${locale} must be an object or null`);
  checkKeys(raw, COPY_KEYS, "invalid_copy");
  const out: Partial<CopyLocale> = {};
  for (const key of ["title", "summary", "brief"] as const) {
    if (key in raw) {
      const value = raw[key];
      if (value === null) out[key] = null;
      else if (typeof value !== "string" || value.trim() === "") fail("invalid_copy", `copy.${locale}.${key} must be a non-empty string or null`);
      else out[key] = value;
    }
  }
  if ("notices" in raw) {
    const notices = raw.notices;
    if (notices === null) out.notices = null;
    else if (!Array.isArray(notices) || notices.some((entry) => typeof entry !== "string")) {
      fail("invalid_copy", `copy.${locale}.notices must be an array of strings or null`);
    } else out.notices = notices as string[];
  }
  if (!partial) {
    if (out.title && !out.summary && !out.brief && !out.notices) {
      // A title alone is valid copy; no extra rule.
    }
    return {
      title: out.title ?? null,
      summary: out.summary ?? null,
      brief: out.brief ?? null,
      notices: out.notices === undefined ? null : out.notices,
    };
  }
  return out;
}

type ParsedCopyMap = Record<string, Partial<CopyLocale> | null>;

function parseCopy(raw: unknown, partial: boolean): ParsedCopyMap | null {
  if (raw === null || raw === undefined) return null;
  if (!isRecord(raw)) fail("invalid_copy", "copy must be an object or null");
  const out: ParsedCopyMap = {};
  for (const [locale, value] of Object.entries(raw)) {
    if (!LOCALE.test(locale)) fail("invalid_copy", `unknown locale ${locale}`);
    out[locale] = parseLocaleCopy(value, locale, partial);
  }
  if (!partial) {
    for (const [locale, copy] of Object.entries(out)) {
      if (!copy) continue;
      const hasContent = Object.values(copy).some((entry) => entry !== null && entry !== undefined);
      if (hasContent && !copy.title) fail("locale_title_required", `copy.${locale} needs a non-empty title`);
    }
  }
  return out;
}

function parseAltCaption(raw: unknown, field: string): Record<string, string | null> {
  if (!isRecord(raw)) fail("invalid_media_entry", `${field} must be an object`);
  const keys = Object.keys(raw);
  if (!keys.includes("en") || !keys.includes("es")) fail("invalid_media_entry", `${field} must carry en and es keys`);
  const out: Record<string, string | null> = {};
  for (const [locale, value] of Object.entries(raw)) {
    if (!LOCALE.test(locale)) fail("invalid_media_entry", `${field} has an unknown locale`);
    if (value !== null && (typeof value !== "string" || value.trim() === "")) {
      fail("invalid_media_entry", `${field}.${locale} must be a non-empty string or null`);
    }
    out[locale] = value as string | null;
  }
  return out;
}

export function parseMediaEntry(raw: unknown): MediaEntry {
  if (!isRecord(raw)) fail("invalid_media_entry", "media entry must be an object");
  checkKeys(raw, MEDIA_KEYS, "invalid_media_entry");
  const sha256 = raw.sha256;
  if (typeof sha256 !== "string" || !SHA256.test(sha256)) fail("invalid_media_entry", "sha256 must be 64 lowercase hex");
  const kind = raw.kind;
  if (typeof kind !== "string" || !kind) fail("invalid_media_entry", "kind is required");
  const category = raw.category;
  if (typeof category !== "string" || !category) fail("invalid_media_entry", "category is required");
  if (typeof raw.is_real_estate !== "boolean") fail("invalid_media_entry", "is_real_estate must be a boolean");
  if (!("order" in raw) || !Number.isInteger(raw.order) || (raw.order as number) < 0) {
    fail("invalid_media_entry", "order must be a non-negative integer");
  }
  if (!("caption" in raw) || !("alt" in raw)) fail("invalid_media_entry", "caption and alt are required");
  const caption = parseAltCaption(raw.caption, "caption");
  const alt = parseAltCaption(raw.alt, "alt");
  const score = optionalNumber(raw, "score", "invalid_media_entry");
  const rank = optionalInteger(raw, "rank", "invalid_media_entry", 1);
  const width = optionalInteger(raw, "width", "invalid_media_entry", 1);
  const height = optionalInteger(raw, "height", "invalid_media_entry", 1);
  const mime = optionalString(raw, "mime", "invalid_media_entry");
  const url = optionalString(raw, "url", "invalid_media_entry");
  const sourcePage = optionalString(raw, "source_page", "invalid_media_entry");
  const capturedAt = optionalString(raw, "captured_at", "invalid_media_entry");
  const capturedAtBasis = optionalString(raw, "captured_at_basis", "invalid_media_entry");
  const usage = "usage_provenance" in raw ? raw.usage_provenance : null;
  if (usage !== null && usage !== undefined && !isRecord(usage) && typeof usage !== "string") {
    // Kept structurally so the media rule reports media_provenance_invalid instead of invalid item.
  }
  return {
    sha256,
    url: url ?? null,
    kind,
    category,
    is_real_estate: raw.is_real_estate,
    score: score ?? null,
    rank: rank ?? null,
    width: width ?? null,
    height: height ?? null,
    mime: mime ?? null,
    order: raw.order as number,
    caption,
    alt,
    source_page: sourcePage ?? null,
    captured_at: capturedAt ?? null,
    captured_at_basis: capturedAtBasis ?? null,
    usage_provenance: usage === undefined ? null : (usage as UsageProvenance | null),
  };
}

export type ParsedItem = {
  declared: Record<string, unknown>;
  externalId: string;
  revision: number;
  withdrawn?: boolean;
  replacementSourceId?: string | null;
  facts?: { present: true; value: PartialFacts | null };
  copy?: { present: true; value: ParsedCopyMap | null };
  media?: MediaEntry[];
  coverIndex?: number | null;
  constructionUpdates?: MediaEntry[];
  tombstone: boolean;
};

export function parseItem(raw: unknown, mode: Exclude<BatchMode, "reconcile">): ParsedItem {
  if (!isRecord(raw)) fail("invalid_item", "item must be an object");
  checkKeys(raw, ITEM_KEYS, "unknown_item_field");
  const externalId = requiredString(raw, "externalId", "invalid_external_id");
  if (!EXTERNAL_ID.test(externalId)) fail("invalid_external_id", "externalId is not a valid slug");
  const revision = raw.revision;
  if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 1) {
    fail("invalid_revision", "revision must be a positive integer");
  }
  let withdrawn: boolean | undefined;
  if ("withdrawn" in raw) {
    if (typeof raw.withdrawn !== "boolean") fail("invalid_withdrawn", "withdrawn must be a boolean");
    withdrawn = raw.withdrawn;
  }
  let replacementSourceId: string | null | undefined;
  if ("replacementSourceId" in raw) {
    if (raw.replacementSourceId === null) replacementSourceId = null;
    else if (typeof raw.replacementSourceId !== "string" || !EXTERNAL_ID.test(raw.replacementSourceId)) {
      fail("invalid_replacement", "replacementSourceId must be a slug or null");
    } else replacementSourceId = raw.replacementSourceId;
  }

  const patch = mode === "patch";
  const hasFacts = "facts" in raw;
  const hasCopy = "copy" in raw;
  const hasMedia = "media" in raw;
  const hasCover = "coverIndex" in raw;
  const hasConstruction = "constructionUpdates" in raw;
  const hasAnyPayload = hasFacts || hasCopy || hasMedia || hasCover || hasConstruction;

  if (withdrawn === true) {
    if (hasAnyPayload) fail("tombstone_payload_not_allowed", "a tombstone omits facts, copy, media, cover and construction updates");
    return {
      declared: cloneJson(raw) as Record<string, unknown>,
      externalId,
      revision,
      withdrawn: true,
      replacementSourceId,
      tombstone: true,
    };
  }

  if (patch && !hasAnyPayload && withdrawn === undefined && replacementSourceId === undefined) {
    fail("empty_patch", "a patch needs at least one field");
  }

  if (!patch && !hasFacts) fail("facts_required", "replace/backfill requires facts");
  const facts = hasFacts ? { present: true as const, value: parseFacts(raw.facts, patch) } : undefined;
  if (!patch && (!facts || facts.value === null)) fail("facts_required", "replace/backfill requires a facts object");

  const copy = hasCopy ? { present: true as const, value: parseCopy(raw.copy, patch) } : undefined;

  let media: MediaEntry[] | undefined;
  if (hasMedia) {
    if (raw.media === null) media = [];
    else if (!Array.isArray(raw.media)) fail("invalid_media", "media must be an array or null");
    else media = raw.media.map((entry) => parseMediaEntry(entry));
  }
  let constructionUpdates: MediaEntry[] | undefined;
  if (hasConstruction) {
    if (raw.constructionUpdates === null) constructionUpdates = [];
    else if (!Array.isArray(raw.constructionUpdates)) fail("invalid_construction_updates", "constructionUpdates must be an array or null");
    else constructionUpdates = raw.constructionUpdates.map((entry) => parseMediaEntry(entry));
  }
  let coverIndex: number | null | undefined;
  if (hasCover) {
    const value = raw.coverIndex;
    if (value === null) coverIndex = null;
    else if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
      fail("invalid_cover_index", "coverIndex must be a non-negative integer or null");
    } else coverIndex = value;
  }

  return {
    declared: cloneJson(raw) as Record<string, unknown>,
    externalId,
    revision,
    ...(withdrawn !== undefined ? { withdrawn } : {}),
    ...(replacementSourceId !== undefined ? { replacementSourceId } : {}),
    ...(facts ? { facts } : {}),
    ...(copy ? { copy } : {}),
    ...(media ? { media } : {}),
    ...(coverIndex !== undefined ? { coverIndex } : {}),
    ...(constructionUpdates ? { constructionUpdates } : {}),
    tombstone: false,
  };
}

export function assertFactsConsistent(facts: Facts): void {
  const hasLat = facts.lat !== null;
  const hasLng = facts.lng !== null;
  if (hasLat !== hasLng) fail("coordinates_incomplete", "lat and lng must both be present or both null");
  if (facts.locationPrecision === "none" && (hasLat || hasLng)) {
    fail("coordinates_with_none_precision", "locationPrecision none requires null coordinates");
  }
  if ((hasLat || hasLng) && !facts.locationPrecision) {
    fail("lat_without_location_precision", "coordinates require an explicit locationPrecision");
  }
  if (facts.locationPrecision === "exact" && !hasLat) {
    fail("exact_precision_without_coordinates", "locationPrecision exact requires coordinates");
  }
}

export function buildReplaceState(parsed: ParsedItem): ListingState {
  if (parsed.tombstone) {
    return {
      externalId: parsed.externalId,
      revision: parsed.revision,
      withdrawn: true,
      replacementSourceId: parsed.replacementSourceId ?? null,
      facts: emptyFacts(),
      copy: {},
      media: [],
      coverIndex: null,
      constructionUpdates: [],
    };
  }
  const facts = (parsed.facts?.value as Facts | undefined) ?? emptyFacts();
  const state: ListingState = {
    externalId: parsed.externalId,
    revision: parsed.revision,
    withdrawn: parsed.withdrawn ?? false,
    replacementSourceId: parsed.replacementSourceId ?? null,
    facts: { ...emptyFacts(), ...facts, price: { ...emptyPrice(), ...facts.price } },
    copy: {},
    media: parsed.media ?? [],
    coverIndex: parsed.coverIndex ?? null,
    constructionUpdates: parsed.constructionUpdates ?? [],
  };
  for (const [locale, copy] of Object.entries(parsed.copy?.value ?? {})) {
    state.copy[locale] = {
      title: copy?.title ?? null,
      summary: copy?.summary ?? null,
      brief: copy?.brief ?? null,
      notices: copy?.notices ?? null,
    };
  }
  assertFactsConsistent(state.facts);
  return state;
}

/** Apply a parsed patch to the current stored state. Throws IngestValidationError if merged facts are invalid. */
export function mergePatchState(current: ListingState | null, parsed: ParsedItem): ListingState {
  const base: ListingState = current
    ? cloneJson(current)
    : {
        externalId: parsed.externalId,
        revision: parsed.revision,
        withdrawn: false,
        replacementSourceId: null,
        facts: emptyFacts(),
        copy: {},
        media: [],
        coverIndex: null,
        constructionUpdates: [],
      };
  // Stored records written before a new fact existed lack its key; normalize to null so patch
  // completion and content hashing always see the full current fact shape.
  base.facts = { ...emptyFacts(), ...base.facts, price: { ...emptyPrice(), ...(base.facts.price ?? {}) } };
  base.externalId = parsed.externalId;
  base.revision = parsed.revision;

  if (parsed.tombstone || parsed.withdrawn === true) {
    base.withdrawn = true;
    if (parsed.replacementSourceId !== undefined) base.replacementSourceId = parsed.replacementSourceId;
    return base;
  }
  if (parsed.withdrawn === false && base.withdrawn) {
    base.withdrawn = false;
  }
  if (parsed.replacementSourceId !== undefined) base.replacementSourceId = parsed.replacementSourceId;

  if (parsed.facts) {
    if (parsed.facts.value === null) {
      base.facts = emptyFacts();
    } else {
      const patchFacts = parsed.facts.value;
      const next: Facts = { ...base.facts, price: { ...base.facts.price } };
      for (const [key, value] of Object.entries(patchFacts)) {
        if (key === "price") continue;
        if (value !== undefined) (next as unknown as Record<string, unknown>)[key] = value;
      }
      if ("price" in patchFacts) {
        if (patchFacts.price === null) next.price = emptyPrice();
        else if (patchFacts.price) {
          const nextPrice: PriceFacts = { ...next.price };
          for (const [key, value] of Object.entries(patchFacts.price)) {
            if (value !== undefined) (nextPrice as unknown as Record<string, unknown>)[key] = value;
          }
          next.price = nextPrice;
        }
      }
      base.facts = next;
    }
  }
  if (parsed.copy) {
    if (parsed.copy.value === null) base.copy = {};
    else {
      for (const [locale, copy] of Object.entries(parsed.copy.value)) {
        if (copy === null) {
          delete base.copy[locale];
          continue;
        }
        const existing: CopyLocale = base.copy[locale] ?? { title: null, summary: null, brief: null, notices: null };
        const next: CopyLocale = { ...existing };
        for (const [key, value] of Object.entries(copy)) {
          if (value !== undefined) (next as unknown as Record<string, unknown>)[key] = value;
        }
        base.copy[locale] = next;
      }
    }
  }
  if (parsed.media) base.media = parsed.media;
  if (parsed.constructionUpdates) base.constructionUpdates = parsed.constructionUpdates;
  if (parsed.coverIndex !== undefined) base.coverIndex = parsed.coverIndex;
  assertFactsConsistent(base.facts);
  return base;
}

export function parseReconcileItem(raw: unknown): { externalId: string; revision: number; semanticHash: string } {
  if (!isRecord(raw)) fail("invalid_item", "reconcile item must be an object");
  const externalId = requiredString(raw, "externalId", "invalid_external_id");
  if (!EXTERNAL_ID.test(externalId)) fail("invalid_external_id", "externalId is not a valid slug");
  const revision = raw.revision;
  if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 1) fail("invalid_revision", "revision must be a positive integer");
  const keys = new Set(Object.keys(raw));
  if (keys.has("semanticHash")) {
    for (const key of keys) if (key !== "externalId" && key !== "revision" && key !== "semanticHash") fail("unknown_field", key);
    if (!isSha256HexValue(raw.semanticHash)) fail("invalid_semantic_hash", "semanticHash must be 64 lowercase hex");
    return { externalId, revision, semanticHash: raw.semanticHash };
  }
  return { externalId, revision, semanticHash: "" };
}

function isSha256HexValue(value: unknown): value is string {
  return typeof value === "string" && SHA256.test(value);
}

export type BatchEnvelope = {
  apiVersion: 1;
  mode: BatchMode;
  sentAt: string;
  dryRun: boolean;
  items: unknown[];
};

const MODE_ITEM_LIMIT: Record<BatchMode, number> = { replace: 50, patch: 50, backfill: 200, reconcile: 2000 };
const MODE_MEDIA_LIMIT: Record<BatchMode, number> = { replace: 1000, patch: 1000, backfill: 8000, reconcile: 0 };
export const MODE_BODY_LIMIT: Record<BatchMode, number> = {
  replace: 4 * 1024 * 1024,
  patch: 4 * 1024 * 1024,
  backfill: 8 * 1024 * 1024,
  reconcile: 2 * 1024 * 1024,
};
export const MAX_MEDIA_PER_ITEM = 100;
export const MAX_DIRECT_UPLOAD_BYTES = 16 * 1024 * 1024;
export const MAX_REQUEST_BODY_BYTES = 8 * 1024 * 1024;

export function parseBatchEnvelope(raw: unknown): BatchEnvelope {
  if (!isRecord(raw)) fail("invalid_envelope", "body must be a JSON object");
  for (const key of Object.keys(raw)) {
    if (!["apiVersion", "mode", "sentAt", "items", "dryRun"].includes(key)) fail("unknown_field", key);
  }
  if (raw.apiVersion !== 1) fail("invalid_api_version", "apiVersion must be 1");
  const mode = raw.mode;
  if (typeof mode !== "string" || !BATCH_MODES.includes(mode as BatchMode)) {
    fail("invalid_mode", "mode must be replace, patch, backfill or reconcile");
  }
  if (!isTimestampString(raw.sentAt)) fail("invalid_sent_at", "sentAt must be a UTC RFC 3339 timestamp");
  if ("dryRun" in raw && typeof raw.dryRun !== "boolean") fail("invalid_dry_run", "dryRun must be a boolean");
  if (!Array.isArray(raw.items) || raw.items.length === 0) fail("invalid_items", "items must be a non-empty array");
  const items = raw.items as unknown[];
  const modeTyped = mode as BatchMode;
  if (items.length > MODE_ITEM_LIMIT[modeTyped]) {
    throw new IngestLimitError(413, "items_limit_exceeded", `at most ${MODE_ITEM_LIMIT[modeTyped]} items in ${modeTyped}`);
  }
  let mediaRefs = 0;
  for (const [index, item] of items.entries()) {
    if (!isRecord(item)) continue;
    const inMedia = Array.isArray(item.media) ? item.media.length : 0;
    const inUpdates = Array.isArray(item.constructionUpdates) ? item.constructionUpdates.length : 0;
    const itemRefs = inMedia + inUpdates;
    if (itemRefs > MAX_MEDIA_PER_ITEM) {
      throw new IngestLimitError(413, "media_references_per_item_exceeded", `item ${index} has ${itemRefs} media references`);
    }
    mediaRefs += itemRefs;
  }
  if (mediaRefs > MODE_MEDIA_LIMIT[modeTyped]) {
    throw new IngestLimitError(413, "media_references_limit_exceeded", `at most ${MODE_MEDIA_LIMIT[modeTyped]} media references in ${modeTyped}`);
  }
  return {
    apiVersion: 1,
    mode: modeTyped,
    sentAt: raw.sentAt,
    dryRun: raw.dryRun === true,
    items,
  };
}

// ---------------------------------------------------------------------------
// Media rule evaluation (per-media rejection; did not reject the listing)
// ---------------------------------------------------------------------------

const DRIVE_DOC_HOSTS = new Set([
  "drive.google.com",
  "docs.google.com",
  "drive.usercontent.google.com",
  "docs.usercontent.google.com",
]);
const CREDENTIAL_QUERY = /^(?:token|access[_-]?token|refresh[_-]?token|id[_-]?token|key|api[_-]?key|access[_-]?key|signature|sig|auth|authorization|credential|credentials|password|passwd|secret|client[_-]?secret|expires|exp|policy|sas|sas[_-]?token|sharedaccesssignature|x-amz-.*|x-goog-.*)$/i;
const CREDENTIAL_KEYWORD = /token|secret|signature|credential|password|api[_-]?key/i;
const CREDENTIAL_FRAGMENT = /(?:token|key|secret|sig|signature|auth|expires|credential)=/i;

function isPrivateIpv4(host: string): boolean {
  const parts = host.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local, cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isPrivateHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (host === "metadata.google.internal") return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return isPrivateIpv4(host);
  if (host.includes(":")) {
    if (host === "::" || host === "::1") return true;
    if (/^fe[89ab][0-9a-f]:/i.test(host)) return true; // fe80::/10
    if (/^f[cd][0-9a-f]{0,2}:/i.test(host)) return true; // fc00::/7
    if (/^::ffff:/i.test(host)) {
      const mapped = host.slice(host.lastIndexOf(":") + 1);
      return isPrivateIpv4(mapped);
    }
  }
  return false;
}

export function sourcePageProblem(raw: string | null): string | null {
  if (!raw) return "source_page is required";
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "source_page is not a valid URL";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return "source_page must be an http(s) URL";
  if (!url.hostname) return "source_page has no hostname";
  if (url.username || url.password) return "source_page must not carry credentials";
  const host = url.hostname.toLowerCase();
  if (DRIVE_DOC_HOSTS.has(host) || host.endsWith(".drive.google.com") || host.endsWith(".docs.google.com")) {
    return "Drive and Google Docs hosts are not evidence permalinks";
  }
  for (const [name] of url.searchParams.entries()) {
    if (CREDENTIAL_QUERY.test(name) || CREDENTIAL_KEYWORD.test(name)) return "source_page query carries a credential-looking parameter";
  }
  if (url.hash && CREDENTIAL_FRAGMENT.test(url.hash)) return "source_page fragment carries a credential-looking value";
  return null;
}

export function usageProvenanceProblem(raw: unknown): { ok: true; value: UsageProvenance } | { ok: false; reason: string } {
  if (raw === null || raw === undefined) return { ok: false, reason: "media_provenance_missing" };
  if (!isRecord(raw)) return { ok: false, reason: "media_provenance_invalid" };
  for (const key of Object.keys(raw)) {
    if (!PROVENANCE_KEYS.has(key)) return { ok: false, reason: "media_provenance_invalid" };
  }
  for (const key of PROVENANCE_KEYS) {
    if (!(key in raw)) return { ok: false, reason: "media_provenance_invalid" };
  }
  const basis = raw.basis;
  if (typeof basis !== "string" || !(USAGE_BASES as readonly string[]).includes(basis)) {
    return { ok: false, reason: "media_provenance_invalid" };
  }
  const mapping = raw.reviewed_mapping_ref;
  if (mapping !== null && (typeof mapping !== "string" || mapping.trim() === "" || mapping.length > 500)) {
    return { ok: false, reason: "media_provenance_invalid" };
  }
  const shareability = raw.shareability;
  if (shareability !== null && (typeof shareability !== "string" || shareability.trim() === "" || shareability.length > 500)) {
    return { ok: false, reason: "media_provenance_invalid" };
  }
  const reviewedAt = raw.reviewed_at;
  if (reviewedAt !== null && !isTimestampString(reviewedAt)) return { ok: false, reason: "media_provenance_invalid" };
  return {
    ok: true,
    value: {
      basis: basis as UsageProvenance["basis"],
      reviewed_mapping_ref: mapping as string | null,
      shareability: shareability as string | null,
      reviewed_at: reviewedAt as string | null,
    },
  };
}

export function mediaUrlProblem(url: string, source: Pick<IngestSource, "mediaAllowHosts">): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "media_url_invalid";
  }
  if (parsed.protocol !== "https:") return "media_url_invalid";
  if (parsed.username || parsed.password) return "media_url_invalid";
  const host = parsed.hostname.toLowerCase();
  if (isPrivateHostname(host)) return "media_url_not_allowed";
  const allowed = source.mediaAllowHosts.map((entry) => entry.trim().toLowerCase()).filter(Boolean);
  if (!allowed.includes(host)) return "media_host_not_allowed";
  return null;
}

export type MediaDecision =
  | { ok: true; entry: MediaEntry; provenance: UsageProvenance }
  | { ok: false; reason: string };

export function evaluateMediaEntry(entry: MediaEntry, section: "media" | "construction", source: Pick<IngestSource, "mediaAllowHosts">): MediaDecision {
  if (!(MEDIA_KINDS as readonly string[]).includes(entry.kind)) return { ok: false, reason: "media_kind_not_enabled" };
  if (entry.kind === "document") return { ok: false, reason: "media_category_not_allowed" };
  if (entry.kind === "unit" || entry.kind === "video") return { ok: false, reason: "media_kind_not_enabled" };
  if (entry.is_real_estate !== true) return { ok: false, reason: "media_not_real_estate" };
  if (!(MEDIA_CATEGORIES as readonly string[]).includes(entry.category)) return { ok: false, reason: "media_category_not_allowed" };
  if (section === "media") {
    if (entry.category === "construction") return { ok: false, reason: "construction_belongs_in_construction_updates" };
    if (entry.kind === "floor_plan" && entry.category !== "floor_plan") return { ok: false, reason: "media_category_not_allowed" };
    if (entry.kind === "property" && !(MARKETING_CATEGORIES as readonly string[]).includes(entry.category)) {
      return { ok: false, reason: "media_category_not_allowed" };
    }
  } else {
    if (entry.category !== "construction" || entry.kind !== "property") return { ok: false, reason: "media_category_not_allowed" };
  }
  if (entry.score === null || entry.rank === null || entry.width === null || entry.height === null || entry.mime === null) {
    return { ok: false, reason: "media_invalid_fields" };
  }
  if (!Number.isFinite(entry.score) || entry.score < 0 || entry.score > 1) return { ok: false, reason: "media_invalid_fields" };
  if (!Number.isInteger(entry.rank) || entry.rank < 1) return { ok: false, reason: "media_invalid_fields" };
  if (!Number.isInteger(entry.width) || entry.width < 1 || !Number.isInteger(entry.height) || entry.height < 1) {
    return { ok: false, reason: "media_invalid_fields" };
  }
  if (!(MEDIA_MIME_TYPES as readonly string[]).includes(entry.mime)) return { ok: false, reason: "media_type_not_allowed" };
  if (!entry.source_page) return { ok: false, reason: "media_provenance_missing" };
  const pageProblem = sourcePageProblem(entry.source_page);
  if (pageProblem) return { ok: false, reason: "media_source_page_not_allowed" };
  if (!entry.captured_at) return { ok: false, reason: "media_provenance_missing" };
  if (!isTimestampString(entry.captured_at)) return { ok: false, reason: "media_provenance_invalid" };
  if (!entry.captured_at_basis || !(CAPTURE_BASES as readonly string[]).includes(entry.captured_at_basis)) {
    return { ok: false, reason: "media_captured_at_basis_invalid" };
  }
  const provenance = usageProvenanceProblem(entry.usage_provenance);
  if (!provenance.ok) return provenance;
  if (entry.url !== null) {
    const urlProblem = mediaUrlProblem(entry.url, source);
    if (urlProblem) return { ok: false, reason: urlProblem };
  }
  return { ok: true, entry: { ...entry, usage_provenance: provenance.value }, provenance: provenance.value };
}

export function isCoverEligible(entry: MediaEntry): boolean {
  return entry.is_real_estate === true && (COVER_CATEGORIES as readonly string[]).includes(entry.category);
}

export function emptyCoverageCounts(): Record<UsageBasis, number> {
  return { developer_public: 0, developer_shared: 0, licensed: 0, own: 0 };
}

export function emptyCaptureCounts(): Record<(typeof CAPTURE_BASES)[number], number> {
  return { camera: 0, source_modified: 0, first_seen: 0 };
}
