/**
 * Writes accepted listing revisions and media into each receiving site's own EmDash through
 * that site's MCP endpoint and sealed site token. No per-site config or direct site D1/R2
 * binding is used: the dashboard resolves the site row and calls its derived address.
 */
import type { D1Database } from "../d1";
import { siteMcpToken, type SiteRow } from "../sites";
import { isRecord } from "./canonical";
import {
  evaluateMediaEntry,
  isCoverEligible,
  type MediaDecision,
} from "./schema";
import type {
  IngestSource,
  ListingState,
  MediaEntry,
  UsageProvenance,
} from "./types";

export class SiteWriteError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "SiteWriteError";
  }
}

export type SiteMediaRow = {
  mediaId: string;
  storageKey: string;
  mime: string;
  filename: string;
  width: number | null;
  height: number | null;
};

export type MediaRowMap = Record<string, SiteMediaRow>;

const SITE_CALL_TIMEOUT_MS = 30_000;
const LISTINGS = "listings";

function parseMcpAnswer(raw: string): unknown {
  const dataLine = raw
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.startsWith("data:"));
  const payload = dataLine ? dataLine.slice(5).trim() : raw.trim();
  if (!payload) throw new SiteWriteError("MCP_EMPTY", "the site answered with an empty MCP body");
  let message: unknown;
  try {
    message = JSON.parse(payload);
  } catch {
    throw new SiteWriteError("MCP_BAD_JSON", "the site's MCP answer was not JSON");
  }
  if (!isRecord(message)) throw new SiteWriteError("MCP_BAD_JSON", "the site's MCP answer was not an object");
  if (isRecord(message.error)) {
    const detail = (message.error as { message?: unknown }).message;
    throw new SiteWriteError("MCP_ERROR", typeof detail === "string" ? detail : "MCP request failed");
  }
  const result = isRecord(message.result) ? message.result : {};
  const content = Array.isArray(result.content) ? result.content : [];
  const text = content
    .filter((part): part is Record<string, unknown> => isRecord(part) && part.type === "text")
    .map((part) => (typeof part.text === "string" ? part.text : ""))
    .join("\n")
    .trim();
  if (result.isError) {
    const meta = isRecord(result._meta) ? result._meta : {};
    const codeFromMeta = typeof meta.code === "string" ? meta.code : "";
    const codeFromText = /^\[([A-Z0-9_]+)\]/.exec(text)?.[1] ?? "";
    throw new SiteWriteError(codeFromMeta || codeFromText || "TOOL_ERROR", text.replace(/^\[[^\]]+\]\s*/, "").slice(0, 500));
  }
  if (!text) return result.structuredContent ?? null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export async function callSiteMcp(
  site: Pick<SiteRow, "url">,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`${site.url.replace(/\/$/, "")}/_emdash/api/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: crypto.randomUUID(),
        method: "tools/call",
        params: { name, arguments: args },
      }),
      signal: AbortSignal.timeout(SITE_CALL_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (error) {
    throw new SiteWriteError("SITE_UNREACHABLE", error instanceof Error ? error.message : "the site could not be reached");
  }
  const raw = await response.text().catch(() => "");
  if (response.status === 401 || response.status === 403) {
    throw new SiteWriteError("UNAUTHORIZED", `the site refused the MCP credential (HTTP ${response.status})`);
  }
  if (!response.ok) throw new SiteWriteError("SITE_HTTP_ERROR", `the site returned HTTP ${response.status}`);
  return parseMcpAnswer(raw);
}

export type CallTool = (name: string, args: Record<string, unknown>) => Promise<unknown>;

export function siteCaller(site: Pick<SiteRow, "url">, token: string): CallTool {
  return (name, args) => callSiteMcp(site, token, name, args);
}

function itemOf(result: unknown): Record<string, unknown> | null {
  if (!isRecord(result)) return null;
  if (isRecord(result.item)) return result.item;
  if (isRecord(result.data) && isRecord(result.data.item)) return result.data.item;
  return null;
}

function revOf(result: unknown, item: Record<string, unknown> | null): string | null {
  if (isRecord(result)) {
    const direct = result._rev ?? result.rev;
    if (typeof direct === "string" && direct) return direct;
    const data = isRecord(result.data) ? result.data : null;
    const nested = data?._rev ?? data?.rev;
    if (typeof nested === "string" && nested) return nested;
  }
  if (item) {
    for (const key of ["_rev", "rev", "updatedAt", "updated_at"]) {
      const value = item[key];
      if (typeof value === "string" && value) return value;
    }
  }
  return null;
}

/**
 * `last_activity_at` is a calendar date (`YYYY-MM-DD`), never an instant: the newest price
 * date bound or the date of the newest construction update captured with a camera/source
 * timestamp. `updated_from_source_at` and `first_seen` updates never count.
 */
function maxActivity(state: ListingState): string | null {
  type Candidate = { date: string; ms: number };
  const candidates: Candidate[] = [];
  const priceDate = state.facts.price.sheetDateMax;
  if (priceDate) {
    const ms = Date.parse(`${priceDate}T00:00:00Z`);
    if (Number.isFinite(ms)) candidates.push({ date: priceDate, ms });
  }
  for (const update of state.constructionUpdates) {
    if (update.captured_at_basis !== "camera" && update.captured_at_basis !== "source_modified") continue;
    if (!update.captured_at) continue;
    const ms = Date.parse(update.captured_at);
    if (!Number.isFinite(ms)) continue;
    const date = update.captured_at.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    candidates.push({ date, ms });
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => a.ms - b.ms);
  return candidates[candidates.length - 1]!.date;
}

function mediaValueOf(row: SiteMediaRow, alt: string | null, caption: string | null): Record<string, unknown> {
  return {
    provider: "local",
    id: row.mediaId,
    // Per-locale only: no filename/another-locale fallback; null when the source sent none.
    alt,
    caption,
    mimeType: row.mime,
    filename: row.filename,
    ...(row.width ? { width: row.width } : {}),
    ...(row.height ? { height: row.height } : {}),
    meta: { storageKey: row.storageKey },
  };
}

export type BuiltMediaFields = {
  gallery: Record<string, unknown>[];
  cover: Record<string, unknown> | null;
  coverMeta: Record<string, unknown> | null;
  constructionUpdates: Record<string, unknown>[] | null;
};

export function buildMediaFields(
  state: ListingState,
  source: Pick<IngestSource, "mediaAllowHosts">,
  mediaRows: MediaRowMap,
  locale: string,
): BuiltMediaFields {
  const decisions = new Map<MediaEntry, MediaDecision>();
  const decide = (entry: MediaEntry, section: "media" | "construction"): MediaDecision => {
    const cached = decisions.get(entry);
    if (cached) return cached;
    const decision = evaluateMediaEntry(entry, section, source);
    decisions.set(entry, decision);
    return decision;
  };

  const gallery = state.media
    .map((entry, index) => ({ entry, index, decision: decide(entry, "media") }))
    .flatMap(({ index, decision }) => {
      if (!decision.ok) return [];
      const entry = decision.entry;
      if (!["showroom", "render", "interior", "exterior", "amenity"].includes(entry.category)) return [];
      const row = mediaRows[entry.sha256];
      if (!row) return [];
      return [{ index, entry, provenance: decision.provenance, row }];
    })
    .sort((a, b) => a.entry.order - b.entry.order || a.index - b.index)
    .map(({ entry, provenance, row }) => {
    return {
      image: mediaValueOf(row, entry.alt[locale] ?? null, entry.caption[locale] ?? null),
      caption: entry.caption[locale] ?? null,
      alt: entry.alt[locale] ?? null,
      source_page: entry.source_page,
      captured_at: entry.captured_at,
      captured_at_basis: entry.captured_at_basis,
      content_hash: entry.sha256,
      width: row.width ?? entry.width,
      height: row.height ?? entry.height,
      category: entry.category,
      is_real_estate: entry.is_real_estate,
      score: entry.score,
      rank: entry.rank,
      // EmDash repeaters allow scalar subfields; the structured record is JSON-encoded here and
      // kept structured in cover_meta / construction_updates (docs/CONTENT-V2.md).
      usage_provenance: JSON.stringify(provenance),
    };
  });

  let cover: Record<string, unknown> | null = null;
  let coverMeta: Record<string, unknown> | null = null;
  const coverIndex = state.coverIndex;
  if (coverIndex !== null && Number.isInteger(coverIndex) && coverIndex >= 0 && coverIndex < state.media.length) {
    const rawEntry = state.media[coverIndex]!;
    const decision = decide(rawEntry, "media");
    const entry = decision.ok ? decision.entry : rawEntry;
    const row = mediaRows[entry.sha256];
    if (decision.ok && isCoverEligible(entry) && row) {
      cover = mediaValueOf(row, entry.alt[locale] ?? null, entry.caption[locale] ?? null);
      coverMeta = {
        source_page: entry.source_page,
        captured_at: entry.captured_at,
        captured_at_basis: entry.captured_at_basis,
        usage_provenance: decision.provenance,
        content_hash: entry.sha256,
        width: row.width ?? entry.width,
        height: row.height ?? entry.height,
        alt: { en: entry.alt.en ?? null, es: entry.alt.es ?? null },
        caption: { en: entry.caption.en ?? null, es: entry.caption.es ?? null },
        category: entry.category,
        is_real_estate: entry.is_real_estate,
        score: entry.score,
        rank: entry.rank,
      };
    }
  }

  const updates = state.constructionUpdates
    .map((entry, index) => ({ entry, index, decision: decide(entry, "construction") }))
    .flatMap(({ index, decision }) => {
      if (!decision.ok) return [];
      const entry = decision.entry;
      const row = mediaRows[entry.sha256];
      if (!row) return [];
      return [{ index, entry, provenance: decision.provenance, row }];
    })
    .sort((a, b) => a.entry.order - b.entry.order || a.index - b.index)
    .map(({ entry, provenance, row }) => ({
      sha256: entry.sha256,
      mediaId: row.mediaId,
      storageKey: row.storageKey,
      category: "construction",
      captured_at: entry.captured_at,
      captured_at_basis: entry.captured_at_basis,
      order: entry.order,
      source_page: entry.source_page,
      caption: { en: entry.caption.en ?? null, es: entry.caption.es ?? null },
      alt: { en: entry.alt.en ?? null, es: entry.alt.es ?? null },
      usage_provenance: provenance,
    }));

  return {
    gallery,
    cover,
    coverMeta,
    constructionUpdates: updates.length ? updates : null,
  };
}

/**
 * Dry-run/inspection seam: returns the first identity conflict (other source, ambiguous legacy
 * candidates, or non-matching row) that writing this item for these locales would hit, or null
 * when the write would create/update/adopt normally. Lookup errors are not conflicts.
 */
export async function listingIdentityConflict(
  call: CallTool,
  externalId: string,
  sourceKey: string,
  locales: string[],
  previousRows?: Record<string, string> | null,
  cache?: ListingIdentityCache,
): Promise<SiteWriteError | null> {
  for (const locale of locales) {
    try {
      await planListingLocale(call, externalId, locale, sourceKey, previousRows?.[locale], cache);
    } catch (error) {
      if (
        error instanceof SiteWriteError &&
        ["OTHER_SOURCE_CONFLICT", "LEGACY_ROW_AMBIGUOUS", "IDENTITY_CONFLICT"].includes(error.code.toUpperCase())
      ) {
        return error;
      }
      throw error;
    }
  }
  return null;
}

export type WriteListingOptions = {
  source: Pick<IngestSource, "source" | "mediaAllowHosts">;
  mediaRows: MediaRowMap;
  previousRows?: Record<string, string> | null;
  tombstone?: boolean;
  withdrawnAt?: string | null;
  /** replace/backfill clears fields the item does not carry; patch leaves untouched fields alone. */
  mode?: ListingWriteMode;
  /**
   * For patch writes on an adopted legacy row: the incoming item's partial `facts` object
   * (`undefined` when `facts` is omitted, `null` when explicitly null). Lets the writer keep a
   * legacy `amenities`/`price_history`/`price_per_sqm` value the patch omitted, while an
   * explicit null or supplied value still wins.
   */
  presentFacts?: Record<string, unknown> | null;
  /** Optional per-batch cache of listing rows enumerated per locale for identity planning. */
  identityCache?: ListingIdentityCache;
};

/** Wire fact key -> listings column for the sourced shared facts. */
const SOURCED_FACT_COLUMNS: ReadonlyArray<
  [
    wire: string,
    column:
      | "amenities"
      | "price_history"
      | "price_per_sqm"
      | "confidence"
      | "sales_progress"
      | "price_position",
  ]
> = [
  ["amenities", "amenities"],
  ["priceHistory", "price_history"],
  ["pricePerSqm", "price_per_sqm"],
  ["confidence", "confidence"],
  ["salesProgress", "sales_progress"],
  ["pricePosition", "price_position"],
];

export type WriteListingResult = {
  listingId: string;
  rows: Record<string, string>;
  adoptions?: AdoptedLegacyRows;
  /** Receipt warnings for data the write dropped or downgraded on an existing row. */
  warnings?: string[];
};

export type ListingWriteMode = "replace" | "patch" | "backfill";

export type AdoptedLegacyRowSnapshot = {
  id: string;
  slug: string | null;
  locale: string | null;
  status: string | null;
  translation_group: string | null;
  source: null;
  source_id: string | null;
  created_at: string | null;
  updated_at: string | null;
  published_at: string | null;
  data: Record<string, unknown>;
};

export type AdoptedLegacyRowRecord = {
  before: AdoptedLegacyRowSnapshot;
  mode: ListingWriteMode;
  /** Legacy non-contract fields that held a value before and are cleared by a replace write. */
  cleared_fields: string[];
};

export type AdoptedLegacyRows = Record<string, AdoptedLegacyRowRecord>;

type ListingCandidate = {
  id: string;
  slug: string | null;
  locale: string | null;
  source: string | null;
  sourceId: string | null;
  translationGroup: string | null;
};

export type ListingIdentityCache = Map<string, Promise<ListingCandidate[] | null>>;

/**
 * Legacy listing fields that the ingestion contract does not carry. A replace (or backfill)
 * write sends them as explicit nulls so a legacy value is cleared when a row is adopted or
 * replaced; a patch leaves them untouched. Existing ingested rows are unaffected (null).
 */
export const LEGACY_NON_CONTRACT_FIELDS = [
  "construction",
  "freshness",
  "freshness_as_of",
  "memo",
  "neighbourhood",
  "pois",
  "rating",
  "sold_pct",
  "town",
  "verdict",
] as const;

/** Legacy fields recorded in adoption evidence when a non-null value is cleared on replace. */
const LEGACY_ADOPT_EVIDENCE_FIELDS = [
  ...LEGACY_NON_CONTRACT_FIELDS,
  "amenities",
  "price_history",
  "price_per_sqm",
  "confidence",
  "sales_progress",
  "price_position",
] as const;

function legacyFieldsWithValues(
  data: Record<string, unknown> | null,
  afterData?: Record<string, unknown>,
): string[] {
  if (!data) return [];
  return LEGACY_ADOPT_EVIDENCE_FIELDS.filter((field) => {
    if (data[field] === undefined || data[field] === null) return false;
    if ((LEGACY_NON_CONTRACT_FIELDS as readonly string[]).includes(field)) return true;
    // The three sourced contract fields are only cleared when the item does not supply them.
    return !afterData || afterData[field] === undefined || afterData[field] === null;
  });
}

export const LOCATION_DOWNGRADE_WARNING = "location_downgrade";
export const FIELD_CLEARED_ON_ADOPT_WARNING = "field_cleared_on_adopt";

/** Identity/lifecycle keys that are not content data and so never a "field cleared" warning. */
const WARNING_EXCLUDED_FIELDS = new Set([
  "source",
  "source_id",
  "title",
  "withdrawn",
  "withdrawn_at",
  "replacement_source_id",
]);

const PRECISION_RANK: Record<string, number> = { none: 0, place: 1, exact: 2 };

function hasStoredValue(value: unknown): boolean {
  return value !== null && value !== undefined;
}

function precisionRank(value: unknown): number {
  return typeof value === "string" ? (PRECISION_RANK[value] ?? 0) : 0;
}

export type ListingWriteWarningRow = {
  kind: "update" | "adopt";
  before: Record<string, unknown>;
  after: Record<string, unknown>;
};

/**
 * Per-item warnings for a non-tombstone write to existing rows:
 * - `location_downgrade`: a replace/backfill (including adoption) clears lat/lng or lowers the
 *   `location_precision` the existing row had;
 * - `field_cleared_on_adopt:<field>[,<field>...]`: on a legacy-row adoption, the non-null
 *   contract-relevant fields that become null (sorted field names in one warning string).
 * Warnings never block the write; the replace semantics stay.
 */
export function listingWriteWarnings(
  rows: ListingWriteWarningRow[],
  mode: ListingWriteMode = "replace",
): string[] {
  if (mode === "patch" || rows.length === 0) return [];
  let locationDowngrade = false;
  const clearedFields = new Set<string>();
  for (const row of rows) {
    if (
      (hasStoredValue(row.before.lat) && !hasStoredValue(row.after.lat)) ||
      (hasStoredValue(row.before.lng) && !hasStoredValue(row.after.lng))
    ) {
      locationDowngrade = true;
    }
    if (precisionRank(row.after.location_precision) < precisionRank(row.before.location_precision)) {
      locationDowngrade = true;
    }
    if (row.kind === "adopt") {
      for (const field of Object.keys(row.after)) {
        if (WARNING_EXCLUDED_FIELDS.has(field)) continue;
        if (hasStoredValue(row.before[field]) && !hasStoredValue(row.after[field])) clearedFields.add(field);
      }
    }
  }
  const warnings: string[] = [];
  if (locationDowngrade) warnings.push(LOCATION_DOWNGRADE_WARNING);
  if (clearedFields.size) {
    warnings.push(`${FIELD_CLEARED_ON_ADOPT_WARNING}:${[...clearedFields].sort().join(",")}`);
  }
  return warnings;
}

/**
 * Before media bytes are uploaded a pending cover/gallery is not yet in `afterData`; treat a
 * syntactically valid intended cover or construction update as present so the warning only
 * fires when the item itself drops the field, not while media is still pending.
 */
function warningAfterData(
  state: ListingState,
  source: WriteListingOptions["source"],
  after: Record<string, unknown>,
): Record<string, unknown> {
  const out = { ...after };
  const coverIndex = state.coverIndex;
  const coverEntry =
    typeof coverIndex === "number" && Number.isInteger(coverIndex) && coverIndex >= 0 && coverIndex < state.media.length
      ? state.media[coverIndex]!
      : null;
  if (coverEntry && isCoverEligible(coverEntry) && evaluateMediaEntry(coverEntry, "media", source).ok) {
    if (!hasStoredValue(out.cover)) out.cover = {};
    if (!hasStoredValue(out.cover_meta)) out.cover_meta = {};
  }
  if (state.constructionUpdates.some((entry) => evaluateMediaEntry(entry, "construction", source).ok)) {
    if (!hasStoredValue(out.construction_updates)) out.construction_updates = [];
  }
  return out;
}

function snapshotOfRow(item: Record<string, unknown> | null, data: Record<string, unknown>): AdoptedLegacyRowSnapshot {
  const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
  const group = item ? (text(item.translationGroup) ?? text(item.translation_group)) : null;
  return {
    id: text(item?.id) ?? "",
    slug: text(item?.slug),
    locale: text(item?.locale),
    status: text(item?.status),
    translation_group: group,
    source: null,
    source_id: text(data.source_id),
    created_at: text(item?.createdAt) ?? text(item?.created_at),
    updated_at: text(item?.updatedAt) ?? text(item?.updated_at),
    published_at: text(item?.publishedAt) ?? text(item?.published_at),
    data: { ...data },
  };
}

function sharedFields(
  state: ListingState,
  source: WriteListingOptions["source"],
  built: BuiltMediaFields,
  options: Pick<WriteListingOptions, "withdrawnAt">,
): Record<string, unknown> {
  const facts = state.facts;
  return {
    source: source.source,
    source_id: state.externalId,
    town_slug: facts.townSlug,
    neighbourhood_slug: facts.neighbourhoodSlug,
    place_id: facts.placeId,
    location_precision: facts.locationPrecision,
    lat: facts.lat,
    lng: facts.lng,
    price_from: facts.price.from,
    price_to: facts.price.to,
    currency: facts.price.currency,
    price_sheet_date_min: facts.price.sheetDateMin,
    price_sheet_date_max: facts.price.sheetDateMax,
    // Deprecated field, kept equal to max for existing readers (docs/INGESTION-API.md §10).
    price_sheet_date: facts.price.sheetDateMax,
    price_date_basis: facts.price.sheetDateBasis,
    unit_inventory: facts.price.unitInventory,
    availability: facts.availability,
    delivery_status: facts.deliveryStatus,
    delivery_date: facts.deliveryDate,
    bedrooms_min: facts.bedroomsMin,
    bedrooms_max: facts.bedroomsMax,
    size_m2_min: facts.sizeM2Min,
    size_m2_max: facts.sizeM2Max,
    bathrooms: facts.bathrooms,
    lot_area_m2_min: facts.lotAreaM2Min,
    lot_area_m2_max: facts.lotAreaM2Max,
    total_units: facts.totalUnits,
    developer: facts.developer,
    property_types: facts.propertyTypes,
    amenities: facts.amenities ?? null,
    price_history: facts.priceHistory ?? null,
    price_per_sqm: facts.pricePerSqm ?? null,
    confidence: facts.confidence ?? null,
    sales_progress: facts.salesProgress ?? null,
    price_position: facts.pricePosition ?? null,
    updated_from_source_at: facts.updatedFromSourceAt,
    withdrawn: state.withdrawn,
    withdrawn_at: state.withdrawn ? (options.withdrawnAt ?? null) : null,
    replacement_source_id: state.replacementSourceId,
    last_activity_at: maxActivity(state),
    construction_updates: built.constructionUpdates,
    cover: built.cover,
    cover_meta: built.coverMeta,
  };
}

function localeFields(state: ListingState, locale: string, built: BuiltMediaFields): Record<string, unknown> {
  const copy = state.copy[locale];
  const fields: Record<string, unknown> = {
    unit_types: state.facts.unitTypes,
    financing_plan: state.facts.financingPlan,
    gallery: built.gallery,
  };
  if (copy) {
    fields.title = copy.title;
    fields.summary = copy.summary;
    fields.brief = copy.brief;
    fields.notices = copy.notices;
  }
  return fields;
}

function listingLocales(state: ListingState, previousRows: Record<string, string>): string[] {
  const order = (locale: string): number => (locale === "en" ? 0 : locale === "es" ? 1 : 2);
  return [...new Set([...Object.keys(previousRows), ...Object.keys(state.copy)])].sort(
    (a, b) => order(a) - order(b) || a.localeCompare(b),
  );
}

function fullListingData(
  state: ListingState,
  source: WriteListingOptions["source"],
  mediaRows: MediaRowMap,
  withdrawnAt: string | null,
  locale: string,
  mode: ListingWriteMode,
): Record<string, unknown> {
  const built = buildMediaFields(state, source, mediaRows, locale);
  const data: Record<string, unknown> = {
    ...sharedFields(state, source, built, { withdrawnAt }),
    ...localeFields(state, locale, built),
  };
  if (mode !== "patch") {
    // Replace/backfill owns the whole contract row: legacy fields the item does not carry are
    // cleared (null), never kept from an adopted row. Patch leaves untouched fields alone.
    for (const field of LEGACY_NON_CONTRACT_FIELDS) data[field] = null;
  }
  return data;
}

type FoundRow = { id: string; rev: string | null; data: Record<string, unknown> | null; item: Record<string, unknown> | null };

async function findRow(
  call: CallTool,
  externalId: string,
  locale: string,
  knownId?: string,
): Promise<FoundRow | null> {
  const candidates = [...new Set([knownId, externalId].filter((value): value is string => Boolean(value)))];
  for (const candidate of candidates) {
    try {
      const found = await call("content_get", { collection: LISTINGS, id: candidate, locale });
      const item = itemOf(found);
      const id = item && typeof item.id === "string" ? item.id : "";
      if (item && id) {
        return { id, rev: revOf(found, item), data: isRecord(item.data) ? item.data : null, item };
      }
    } catch (error) {
      if (error instanceof SiteWriteError && ["NOT_FOUND", "COLLECTION_NOT_FOUND"].includes(error.code.toUpperCase())) continue;
      throw error;
    }
  }
  return null;
}

async function fetchRowById(call: CallTool, id: string, locale: string): Promise<FoundRow | null> {
  return findRow(call, id, locale, undefined);
}

function rowSourceOf(data: Record<string, unknown> | null | undefined): string | null {
  const value = data?.source;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function rowSourceIdOf(data: Record<string, unknown> | null | undefined): string | null {
  const value = data?.source_id;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function candidateOfItem(item: Record<string, unknown>): ListingCandidate | null {
  const id = typeof item.id === "string" ? item.id : "";
  if (!id) return null;
  const data = isRecord(item.data) ? item.data : isRecord(item.liveData) ? item.liveData : {};
  const slug = typeof item.slug === "string" ? item.slug : typeof data.slug === "string" ? data.slug : null;
  const group =
    typeof item.translationGroup === "string"
      ? item.translationGroup
      : typeof item.translation_group === "string"
        ? item.translation_group
        : null;
  return {
    id,
    slug,
    locale: typeof item.locale === "string" ? item.locale : null,
    source: rowSourceOf(data),
    sourceId: rowSourceIdOf(data),
    translationGroup: group,
  };
}

async function listListingCandidates(
  call: CallTool,
  locale: string,
  cache?: ListingIdentityCache,
): Promise<ListingCandidate[] | null> {
  const cached = cache?.get(locale);
  if (cached) return cached;
  const pending = (async (): Promise<ListingCandidate[] | null> => {
    const out: ListingCandidate[] = [];
    let cursor: string | undefined;
    try {
      for (let page = 0; page < 500; page += 1) {
        const args: Record<string, unknown> = { collection: LISTINGS, locale, limit: 100 };
        if (cursor) args.cursor = cursor;
        const listed = await call("content_list", args);
        if (!isRecord(listed)) break;
        const data = isRecord(listed.data) ? listed.data : listed;
        const items = Array.isArray(data.items) ? data.items : Array.isArray(listed.items) ? listed.items : [];
        for (const item of items) {
          if (!isRecord(item)) continue;
          const candidate = candidateOfItem(item);
          if (candidate) out.push(candidate);
        }
        const next =
          typeof data.nextCursor === "string"
            ? data.nextCursor
            : typeof listed.nextCursor === "string"
              ? listed.nextCursor
              : null;
        if (!next || next === cursor) break;
        cursor = next;
      }
      return out;
    } catch (error) {
      if (error instanceof SiteWriteError && ["COLLECTION_NOT_FOUND", "NOT_FOUND", "UNKNOWN_TOOL"].includes(error.code.toUpperCase())) {
        return null;
      }
      throw error;
    }
  })();
  if (cache) cache.set(locale, pending);
  return pending;
}

type PlannedLocaleRow =
  | { kind: "create" }
  | { kind: "update"; candidate: ListingCandidate }
  | { kind: "adopt"; candidate: ListingCandidate };

async function planListingLocale(
  call: CallTool,
  externalId: string,
  locale: string,
  sourceKey: string,
  previousId: string | undefined,
  cache?: ListingIdentityCache,
): Promise<PlannedLocaleRow> {
  const listed = await listListingCandidates(call, locale, cache);
  let candidates: ListingCandidate[];
  if (listed === null) {
    // Older site MCP without content_list: fall back to the mapped row or slug lookup only.
    const found = await findRow(call, externalId, locale, previousId);
    candidates = found
      ? [
          {
            id: found.id,
            slug: typeof found.item?.slug === "string" ? found.item.slug : null,
            locale: typeof found.item?.locale === "string" ? found.item.locale : null,
            source: rowSourceOf(found.data),
            sourceId: rowSourceIdOf(found.data),
            translationGroup:
              typeof found.item?.translationGroup === "string"
                ? found.item.translationGroup
                : typeof found.item?.translation_group === "string"
                  ? found.item.translation_group
                  : null,
          },
        ]
      : [];
  } else {
    const byId = new Map<string, ListingCandidate>();
    for (const candidate of listed) {
      if (candidate.id === previousId || candidate.slug === externalId || candidate.sourceId === externalId) {
        byId.set(candidate.id, candidate);
      }
    }
    candidates = [...byId.values()];
  }
  if (!candidates.length) return { kind: "create" };
  const foreign = candidates.filter((candidate) => candidate.source !== null && candidate.source !== sourceKey);
  if (foreign.length) {
    throw new SiteWriteError(
      "OTHER_SOURCE_CONFLICT",
      `listing row ${foreign[0]!.id} (${foreign[0]!.slug ?? "?"}) in ${locale} belongs to source ${foreign[0]!.source}`,
    );
  }
  if (candidates.length > 1) {
    throw new SiteWriteError(
      "LEGACY_ROW_AMBIGUOUS",
      `multiple listing rows match ${externalId} in ${locale}: ${candidates.map((candidate) => candidate.id).join(", ")}`,
    );
  }
  const candidate = candidates[0]!;
  const matchesIdentity = candidate.slug === externalId || candidate.sourceId === externalId;
  if (candidate.source === null) {
    if (!matchesIdentity) {
      throw new SiteWriteError("IDENTITY_CONFLICT", `listing row ${candidate.id} in ${locale} does not match identity ${externalId}`);
    }
    return { kind: "adopt", candidate };
  }
  if (candidate.source === sourceKey) {
    if (candidate.sourceId === externalId) return { kind: "update", candidate };
    throw new SiteWriteError(
      "IDENTITY_CONFLICT",
      `listing row ${candidate.id} in ${locale} belongs to ${sourceKey}/${candidate.sourceId ?? "(no source_id)"} not ${externalId}`,
    );
  }
  throw new SiteWriteError(
    "OTHER_SOURCE_CONFLICT",
    `listing row ${candidate.id} (${candidate.slug ?? "?"}) in ${locale} belongs to source ${candidate.source}`,
  );
}

/**
 * Dry-run seam: computes the same `location_downgrade` / `field_cleared_on_adopt` warnings a
 * live write would record, reading the existing site rows without writing anything.
 */
export async function listingWriteWarningsForItem(
  call: CallTool,
  state: ListingState,
  options: Pick<WriteListingOptions, "source" | "previousRows" | "mode" | "identityCache">,
): Promise<string[]> {
  const mode = options.mode ?? "replace";
  if (mode === "patch") return [];
  const previousRows = { ...(options.previousRows ?? {}) };
  const rows: ListingWriteWarningRow[] = [];
  for (const locale of listingLocales(state, previousRows)) {
    const plan = await planListingLocale(
      call,
      state.externalId,
      locale,
      options.source.source,
      previousRows[locale],
      options.identityCache,
    );
    if (plan.kind === "create") continue;
    const found = await fetchRowById(call, plan.candidate.id, locale);
    if (!found?.data) continue;
    const after = warningAfterData(
      state,
      options.source,
      fullListingData(state, options.source, {}, null, locale, mode),
    );
    rows.push({ kind: plan.kind, before: found.data, after });
  }
  return listingWriteWarnings(rows, mode);
}

export async function writeListingToSite(
  call: CallTool,
  state: ListingState,
  options: WriteListingOptions,
): Promise<WriteListingResult> {
  const previousRows = { ...(options.previousRows ?? {}) };
  const locales = listingLocales(state, previousRows);
  if (!locales.length) throw new SiteWriteError("TITLE_REQUIRED", "a listing needs at least one locale with a non-empty title");
  const rows: Record<string, string> = {};
  const adoptions: AdoptedLegacyRows = {};
  const warningRows: ListingWriteWarningRow[] = [];
  const mode: ListingWriteMode = options.mode ?? "replace";
  let primaryId: string | null = null;
  let primaryLocale: string | null = null;
  const tombstone = options.tombstone === true || (state.withdrawn && options.tombstone !== false && Object.keys(state.copy).length === 0);
  const fullData = (locale: string): Record<string, unknown> =>
    fullListingData(state, options.source, options.mediaRows, options.withdrawnAt ?? null, locale, mode);
  // A withdrawal tombstone is a merge, never a replacement: it sets only the lifecycle fields
  // and keeps every other stored field (town_slug above all, so the 410 keeps its town link).
  const tombstoneData = (existingData: Record<string, unknown> | null, locale: string): Record<string, unknown> => ({
    ...(existingData ?? fullData(locale)),
    withdrawn: true,
    withdrawn_at: options.withdrawnAt ?? null,
    availability: state.facts.availability,
    replacement_source_id: state.replacementSourceId,
  });

  if (tombstone) {
    for (const locale of locales) {
      const existing = await findRow(call, state.externalId, locale, previousRows[locale]);
      if (!existing) throw new SiteWriteError("ITEM_NOT_FOUND", `tombstone for unknown listing ${state.externalId}`);
      let data = tombstoneData(existing.data, locale);
      if (!existing.rev || !existing.data) {
        // Read again for a missing revision token or (for a tombstone merge) the stored row data.
        const retry = await call("content_get", { collection: LISTINGS, id: existing.id, locale });
        const retryItem = itemOf(retry);
        const rev = existing.rev ?? revOf(retry, retryItem);
        if (!rev) throw new SiteWriteError("REV_MISSING", `content_get returned no revision for ${state.externalId} (${locale})`);
        existing.rev = rev;
        if (!existing.data && isRecord(retryItem?.data)) {
          existing.data = retryItem.data;
          data = tombstoneData(existing.data, locale);
        }
      }
      await call("content_update", {
        collection: LISTINGS,
        id: existing.id,
        locale,
        _rev: existing.rev,
        status: "published",
        data,
      });
      rows[locale] = existing.id;
      if (!primaryId) {
        primaryId = existing.id;
        primaryLocale = locale;
      }
    }
    if (!primaryId) throw new SiteWriteError("NO_ROWS", `no listing rows were written for ${state.externalId}`);
    return { listingId: primaryId, rows };
  }

  // Plan every locale before writing anything: an ownership/ambiguity conflict fails the item
  // without leaving a partially written pair behind.
  const plans = new Map<string, PlannedLocaleRow>();
  for (const locale of locales) {
    plans.set(
      locale,
      await planListingLocale(call, state.externalId, locale, options.source.source, previousRows[locale], options.identityCache),
    );
  }
  // When one locale's legacy row exists and the other locale must be created, the new row joins
  // the existing legacy row's translation_group.
  let anchorId: string | null = null;
  for (const locale of locales) {
    const plan = plans.get(locale)!;
    if (plan.kind !== "create") {
      anchorId = plan.candidate.id;
      break;
    }
  }

  const writeExisting = async (
    locale: string,
    plan: { kind: "update" | "adopt"; candidate: ListingCandidate },
  ): Promise<void> => {
    const found = await fetchRowById(call, plan.candidate.id, locale);
    if (!found) throw new SiteWriteError("ITEM_NOT_FOUND", `listing row ${plan.candidate.id} disappeared for ${state.externalId} (${locale})`);
    let rev = found.rev;
    let data = found.data;
    let item = found.item;
    if (!rev || !data) {
      const retry = await call("content_get", { collection: LISTINGS, id: found.id, locale });
      const retryItem = itemOf(retry);
      rev = rev ?? revOf(retry, retryItem);
      if (!data && isRecord(retryItem?.data)) data = retryItem.data;
      if (!item && retryItem) item = retryItem;
    }
    if (!rev) throw new SiteWriteError("REV_MISSING", `content_get returned no revision for ${state.externalId} (${locale})`);
    const afterData = fullData(locale);
    if (mode === "patch" && plan.kind === "adopt" && data && options.presentFacts !== null) {
      // Patch keeps fields the item omits. On an adopted legacy row the stored value lives in
      // the legacy row, not in the patch state, so carry it forward for omitted sourced facts.
      const present = options.presentFacts;
      for (const [wire, column] of SOURCED_FACT_COLUMNS) {
        const supplied = present !== undefined && Object.prototype.hasOwnProperty.call(present, wire);
        if (!supplied && data[column] !== undefined && data[column] !== null && afterData[column] === null) {
          afterData[column] = data[column];
        }
      }
    }
    if (plan.kind === "adopt") {
      const beforeData = data ?? {};
      adoptions[locale] = {
        before: snapshotOfRow(item, beforeData),
        mode,
        cleared_fields: mode === "patch" ? [] : legacyFieldsWithValues(beforeData, afterData),
      };
    }
    if (data) {
      warningRows.push({ kind: plan.kind, before: data, after: warningAfterData(state, options.source, afterData) });
    }
    // Update in place: id, slug and translation_group are never sent and never change.
    await call("content_update", {
      collection: LISTINGS,
      id: found.id,
      locale,
      _rev: rev,
      status: "published",
      data: afterData,
    });
    rows[locale] = found.id;
    if (!primaryId) {
      primaryId = found.id;
      primaryLocale = locale;
    }
    if (!anchorId) anchorId = found.id;
  };

  // Existing rows (adopt or update) are written before creating a missing sibling locale:
  // EmDash's content_create with translationOf inherits non-translatable fields from the
  // translation source, so the legacy row must already carry the ingested shared fields before
  // the new locale is created in its translation_group.
  const orderedLocales = [
    ...locales.filter((locale) => plans.get(locale)!.kind !== "create"),
    ...locales.filter((locale) => plans.get(locale)!.kind === "create"),
  ];

  for (const locale of orderedLocales) {
    const plan = plans.get(locale)!;
    if (plan.kind !== "create") {
      await writeExisting(locale, plan);
      continue;
    }
    const title = state.copy[locale]?.title;
    if (!title) {
      if (Object.keys(previousRows).length || Object.keys(state.copy).length === 0) {
        throw new SiteWriteError("TITLE_REQUIRED", `listing ${state.externalId} has no title for locale ${locale}`);
      }
      continue;
    }
    const createArgs: Record<string, unknown> = {
      collection: LISTINGS,
      data: fullData(locale),
      slug: state.externalId,
      locale,
      status: "published",
    };
    if (anchorId) createArgs.translationOf = anchorId;
    let created: unknown;
    try {
      created = await call("content_create", createArgs);
    } catch (error) {
      if (error instanceof SiteWriteError && ["SLUG_CONFLICT", "CONFLICT"].includes(error.code.toUpperCase())) {
        const raced = await planListingLocale(call, state.externalId, locale, options.source.source, previousRows[locale], undefined);
        if (raced.kind !== "create") {
          await writeExisting(locale, raced);
          continue;
        }
      }
      throw error;
    }
    const item = itemOf(created);
    const id = item && typeof item.id === "string" ? item.id : "";
    if (!id) throw new SiteWriteError("CREATE_NO_ID", "the site returned no listing id");
    rows[locale] = id;
    if (!anchorId) anchorId = id;
    if (!primaryId) {
      primaryId = id;
      primaryLocale = locale;
    }
  }
  if (!primaryId) throw new SiteWriteError("NO_ROWS", `no listing rows were written for ${state.externalId}`);
  const warnings = listingWriteWarnings(warningRows, mode);
  return {
    listingId: rows.en ?? primaryId,
    rows,
    ...(Object.keys(adoptions).length ? { adoptions } : {}),
    ...(warnings.length ? { warnings } : {}),
  };
}

export const UNKNOWN_PLACE_ID_WARNING = "unknown_place_id";

function addPlaceIdentifier(out: Set<string>, value: unknown): void {
  if (typeof value !== "string") return;
  const trimmed = value.trim();
  if (trimmed) out.add(trimmed);
}

function placeIdentifiersOf(item: Record<string, unknown>, out: Set<string>): void {
  const status = typeof item.status === "string" ? item.status : null;
  if (status && status !== "published") return;
  const data = isRecord(item.data) ? item.data : item;
  addPlaceIdentifier(out, item.slug);
  addPlaceIdentifier(out, data.slug);
  addPlaceIdentifier(out, data.place_id);
  addPlaceIdentifier(out, data.placeId);
  addPlaceIdentifier(out, data.town_slug);
  addPlaceIdentifier(out, data.townSlug);
  let facts: unknown = data.facts ?? item.facts;
  if (typeof facts === "string") {
    try {
      facts = JSON.parse(facts);
    } catch {
      facts = null;
    }
  }
  if (isRecord(facts)) {
    addPlaceIdentifier(out, facts.placeId);
    addPlaceIdentifier(out, facts.place_id);
    addPlaceIdentifier(out, facts.townSlug);
    addPlaceIdentifier(out, facts.town_slug);
  }
}

/**
 * Published `places` rows on the receiving site as an identifier set. A listing's `place_id`
 * matches when it equals any of a row's `place_id`/`placeId`, `facts.placeId`,
 * `facts.place_id`, slug or town slug. Returns null when the lookup itself failed (no warning is
 * invented from an unreadable site); an absent collection is an empty set (no matching row).
 */
export async function loadSitePlaceIdentifiers(call: CallTool): Promise<Set<string> | null> {
  const identifiers = new Set<string>();
  let cursor: string | undefined;
  try {
    for (let page = 0; page < 100; page += 1) {
      const args: Record<string, unknown> = { collection: "places", status: "published", limit: 100 };
      if (cursor) args.cursor = cursor;
      const listed = await call("content_list", args);
      if (!isRecord(listed)) break;
      const data = isRecord(listed.data) ? listed.data : listed;
      const items = Array.isArray(data.items) ? data.items : Array.isArray(listed.items) ? listed.items : [];
      for (const item of items) if (isRecord(item)) placeIdentifiersOf(item, identifiers);
      const next = typeof data.nextCursor === "string" ? data.nextCursor : typeof listed.nextCursor === "string" ? listed.nextCursor : null;
      if (!next || next === cursor) break;
      cursor = next;
    }
    return identifiers;
  } catch (error) {
    if (error instanceof SiteWriteError && ["COLLECTION_NOT_FOUND", "NOT_FOUND", "UNKNOWN_TOOL"].includes(error.code.toUpperCase())) {
      return identifiers;
    }
    return null;
  }
}

export type UploadedMedia = {
  mediaId: string;
  storageKey: string;
  mime: string;
  filename: string;
  width: number | null;
  height: number | null;
  deduplicated: boolean;
};

const EXT_BY_MIME: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/avif": ".avif",
};

function filenameFor(url: string | null, sha256: string, mime: string): string {
  if (url) {
    try {
      const parsed = new URL(url);
      const base = decodeURIComponent(parsed.pathname.split("/").filter(Boolean).pop() ?? "");
      const clean = base.replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 100);
      if (clean && /\.[a-z0-9]{2,5}$/i.test(clean)) return clean;
      if (clean) return `${clean}${EXT_BY_MIME[mime] ?? ""}`;
    } catch {
      /* fall through to hash name */
    }
  }
  return `${sha256.slice(0, 16)}${EXT_BY_MIME[mime] ?? ""}`;
}

function base64Of(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.byteLength; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

export async function uploadMediaToSite(
  call: CallTool,
  bytes: Uint8Array,
  input: { sha256: string; url: string | null; mime: string },
): Promise<UploadedMedia> {
  const filename = filenameFor(input.url, input.sha256, input.mime);
  // alt/caption are per-locale listing data (cover/gallery/construction_updates), never on the
  // shared media library record: EmDash fills missing image alt/caption from the media record,
  // which would leak the English text into rows whose source locale value is null.
  const args: Record<string, unknown> = {
    filename,
    base64: base64Of(bytes),
    contentType: input.mime,
  };
  const result = await call("media_upload", args);
  const item = itemOf(result);
  if (!item) throw new SiteWriteError("MEDIA_UPLOAD_NO_ITEM", "media_upload returned no media item");
  const mediaId = typeof item.id === "string" ? item.id : "";
  const storageKey = typeof item.storageKey === "string" ? item.storageKey : "";
  if (!mediaId || !storageKey) throw new SiteWriteError("MEDIA_UPLOAD_INCOMPLETE", "media_upload returned no id/storageKey");
  return {
    mediaId,
    storageKey,
    mime: typeof item.mimeType === "string" && item.mimeType ? item.mimeType : input.mime,
    filename: typeof item.filename === "string" && item.filename ? item.filename : filename,
    width: typeof item.width === "number" && Number.isFinite(item.width) ? item.width : null,
    height: typeof item.height === "number" && Number.isFinite(item.height) ? item.height : null,
    deduplicated: isRecord(result) && result.deduplicated === true,
  };
}

/** Load the site's MCP caller from the sealed per-site token in D1. */
export async function callerForSite(database: D1Database, site: SiteRow): Promise<CallTool> {
  const token = await siteMcpToken(database, site.id);
  if (!token) throw new SiteWriteError("NO_SITE_TOKEN", "this site has no MCP token");
  return siteCaller(site, token);
}

export async function fetchPreviousCmsRows(database: D1Database, site: SiteRow): Promise<Record<string, string> | null> {
  // Caller supplies rows from the record; kept for symmetry and test seams.
  void database;
  void site;
  return null;
}

export type { UsageProvenance };
