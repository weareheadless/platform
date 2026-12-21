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

export type WriteListingOptions = {
  source: Pick<IngestSource, "source" | "mediaAllowHosts">;
  mediaRows: MediaRowMap;
  previousRows?: Record<string, string> | null;
  tombstone?: boolean;
  withdrawnAt?: string | null;
};

export type WriteListingResult = {
  listingId: string;
  rows: Record<string, string>;
};

function sharedFields(state: ListingState, source: WriteListingOptions["source"], built: BuiltMediaFields, options: WriteListingOptions): Record<string, unknown> {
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

type FoundRow = { id: string; rev: string | null; data: Record<string, unknown> | null };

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
        return { id, rev: revOf(found, item), data: isRecord(item.data) ? item.data : null };
      }
    } catch (error) {
      if (error instanceof SiteWriteError && ["NOT_FOUND", "COLLECTION_NOT_FOUND"].includes(error.code.toUpperCase())) continue;
      throw error;
    }
  }
  return null;
}

export async function writeListingToSite(
  call: CallTool,
  state: ListingState,
  options: WriteListingOptions,
): Promise<WriteListingResult> {
  const previousRows = { ...(options.previousRows ?? {}) };
  const order = (locale: string): number => (locale === "en" ? 0 : locale === "es" ? 1 : 2);
  const locales = [...new Set([...Object.keys(previousRows), ...Object.keys(state.copy)])].sort((a, b) => order(a) - order(b) || a.localeCompare(b));
  if (!locales.length) throw new SiteWriteError("TITLE_REQUIRED", "a listing needs at least one locale with a non-empty title");
  const rows: Record<string, string> = {};
  let primaryId: string | null = null;
  let primaryLocale: string | null = null;
  const tombstone = options.tombstone === true || (state.withdrawn && options.tombstone !== false && Object.keys(state.copy).length === 0);
  const fullData = (locale: string): Record<string, unknown> => {
    const built = buildMediaFields(state, options.source, options.mediaRows, locale);
    return {
      ...sharedFields(state, options.source, built, options),
      ...localeFields(state, locale, built),
    };
  };
  // A withdrawal tombstone is a merge, never a replacement: it sets only the lifecycle fields
  // and keeps every other stored field (town_slug above all, so the 410 keeps its town link).
  const tombstoneData = (existingData: Record<string, unknown> | null, locale: string): Record<string, unknown> => ({
    ...(existingData ?? fullData(locale)),
    withdrawn: true,
    withdrawn_at: options.withdrawnAt ?? null,
    availability: state.facts.availability,
    replacement_source_id: state.replacementSourceId,
  });

  for (const locale of locales) {
    const existing = await findRow(call, state.externalId, locale, previousRows[locale]);
    let data = tombstone ? tombstoneData(existing?.data ?? null, locale) : fullData(locale);

    if (existing) {
      if (!existing.rev || (tombstone && !existing.data)) {
        // Read again for a missing revision token or (for a tombstone merge) the stored row data.
        const retry = await call("content_get", { collection: LISTINGS, id: existing.id, locale });
        const retryItem = itemOf(retry);
        const rev = existing.rev ?? revOf(retry, retryItem);
        if (!rev) throw new SiteWriteError("REV_MISSING", `content_get returned no revision for ${state.externalId} (${locale})`);
        existing.rev = rev;
        if (!existing.data && isRecord(retryItem?.data)) {
          existing.data = retryItem.data;
          if (tombstone) data = tombstoneData(existing.data, locale);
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
      continue;
    }

    if (tombstone) throw new SiteWriteError("ITEM_NOT_FOUND", `tombstone for unknown listing ${state.externalId}`);
    const title = state.copy[locale]?.title;
    if (!title) {
      if (Object.keys(previousRows).length || Object.keys(state.copy).length === 0) {
        throw new SiteWriteError("TITLE_REQUIRED", `listing ${state.externalId} has no title for locale ${locale}`);
      }
      continue;
    }
    const createArgs: Record<string, unknown> = {
      collection: LISTINGS,
      data,
      slug: state.externalId,
      locale,
      status: "published",
    };
    if (primaryId && primaryLocale !== locale) createArgs.translationOf = primaryId;
    let created: unknown;
    try {
      created = await call("content_create", createArgs);
    } catch (error) {
      if (error instanceof SiteWriteError && ["SLUG_CONFLICT", "CONFLICT"].includes(error.code.toUpperCase())) {
        const raced = await findRow(call, state.externalId, locale, undefined);
        if (raced?.rev) {
          await call("content_update", {
            collection: LISTINGS,
            id: raced.id,
            locale,
            _rev: raced.rev,
            status: "published",
            data,
          });
          rows[locale] = raced.id;
          if (!primaryId) {
            primaryId = raced.id;
            primaryLocale = locale;
          }
          continue;
        }
      }
      throw error;
    }
    const item = itemOf(created);
    const id = item && typeof item.id === "string" ? item.id : "";
    if (!id) throw new SiteWriteError("CREATE_NO_ID", "the site returned no listing id");
    rows[locale] = id;
    if (!primaryId) {
      primaryId = id;
      primaryLocale = locale;
    }
  }
  if (!primaryId) throw new SiteWriteError("NO_ROWS", `no listing rows were written for ${state.externalId}`);
  return { listingId: primaryId, rows };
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
