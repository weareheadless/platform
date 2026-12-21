/**
 * Fixtures for the step-11 ingestion API tests: a real migrated SQLite database, an in-memory
 * EmDash MCP double (content + media library), a fake platform evidence R2 bucket and helpers
 * to build signed batch envelopes.
 */
import type Database from "better-sqlite3";

import { canonicalJson, sha256Hex } from "@/lib/ingest/canonical";
import { SiteWriteError, type CallTool } from "@/lib/ingest/site-writer";
import { seedIngestSource } from "@/lib/ingest/store";
import type { IngestSource, MediaEntry } from "@/lib/ingest/types";
import { seedCustomer, testDatabase } from "./fake-d1";

export type FakeBucketObject = { body: Uint8Array; contentType: string };

export class FakeEvidenceBucket {
  readonly objects = new Map<string, FakeBucketObject>();

  async put(key: string, value: unknown, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown> {
    const bytes =
      typeof value === "string"
        ? new TextEncoder().encode(value)
        : value instanceof Uint8Array
          ? new Uint8Array(value)
          : new Uint8Array(await new Response(value as BodyInit).arrayBuffer());
    this.objects.set(key, { body: bytes, contentType: options?.httpMetadata?.contentType ?? "application/octet-stream" });
    return {};
  }

  async get(key: string): Promise<{ text(): Promise<string>; arrayBuffer(): Promise<ArrayBuffer> } | null> {
    const object = this.objects.get(key);
    if (!object) return null;
    return {
      text: async () => new TextDecoder().decode(object.body),
      arrayBuffer: async () => object.body.slice().buffer,
    };
  }

  async delete(key: string): Promise<unknown> {
    this.objects.delete(key);
    return {};
  }

  async list(options?: { prefix?: string; cursor?: string; limit?: number }): Promise<{
    objects: { key: string; size?: number; uploaded?: string }[];
    truncated?: boolean;
    cursor?: string;
  }> {
    const prefix = options?.prefix ?? "";
    const objects = [...this.objects.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => ({ key, size: value.body.byteLength, uploaded: "2026-12-21T00:00:00Z" }));
    return { objects, truncated: false };
  }

  text(key: string): string | null {
    const object = this.objects.get(key);
    return object ? new TextDecoder().decode(object.body) : null;
  }

  json(key: string): unknown {
    const text = this.text(key);
    return text ? JSON.parse(text) : null;
  }
}

export type FakeMedia = {
  id: string;
  filename: string;
  mimeType: string;
  storageKey: string;
  width: number;
  height: number;
  alt?: string;
  caption?: string;
  bytes: Uint8Array;
};

export type FakeItem = {
  id: string;
  collection: string;
  slug: string;
  locale: string;
  status: string;
  data: Record<string, unknown>;
  translationGroup: string;
  translationOf: string | null;
  _rev: string;
};

export class FakeSiteMcp {
  readonly items = new Map<string, FakeItem>();
  readonly media = new Map<string, FakeMedia>();
  readonly mediaByHash = new Map<string, string>();
  readonly calls: { name: string; args: Record<string, unknown> }[] = [];
  readonly tokens: (string | undefined)[] = [];
  private sequence = 0;

  constructor(private readonly location = "https://site.example.test") {}

  get mcpUrl(): string {
    return `${this.location}/_emdash/api/mcp`;
  }

  call: CallTool = async (name, args) => {
    this.calls.push({ name, args: JSON.parse(JSON.stringify(args)) });
    if (name === "content_get") return this.contentGet(args);
    if (name === "content_list") return this.contentList(args);
    if (name === "content_create") return this.contentCreate(args);
    if (name === "content_update") return this.contentUpdate(args);
    if (name === "media_upload") return this.mediaUpload(args);
    if (name === "media_delete") return this.mediaDelete(args);
    throw new Error(`fake MCP: unknown tool ${name}`);
  };

  private error(code: string, message: string): never {
    throw new SiteWriteError(code, message);
  }

  private item(collection: string, idOrSlug: string, locale?: string): FakeItem | null {
    for (const item of this.items.values()) {
      if (item.collection !== collection) continue;
      if (item.id === idOrSlug) return item;
      if (item.slug === idOrSlug && (!locale || item.locale === locale)) return item;
    }
    return null;
  }

  private contentGet(args: Record<string, unknown>): unknown {
    const item = this.item(String(args.collection), String(args.id), typeof args.locale === "string" ? args.locale : undefined);
    if (!item) return this.error("NOT_FOUND", `Content item not found: ${String(args.id)}`);
    return { item: { ...item, data: { ...item.data } }, _rev: item._rev };
  }

  private contentList(args: Record<string, unknown>): unknown {
    const collection = String(args.collection);
    const status = typeof args.status === "string" ? args.status : null;
    const locale = typeof args.locale === "string" ? args.locale : null;
    const limit = typeof args.limit === "number" ? args.limit : 50;
    const items = [...this.items.values()]
      .filter((item) => item.collection === collection && (!status || item.status === status) && (!locale || item.locale === locale))
      .slice(0, limit)
      .map((item) => ({ id: item.id, slug: item.slug, locale: item.locale, status: item.status, data: { ...item.data } }));
    return { items, total: items.length };
  }

  private contentCreate(args: Record<string, unknown>): unknown {
    const collection = String(args.collection);
    const slug = String(args.slug);
    const locale = String(args.locale ?? "en");
    const data = { ...((args.data as Record<string, unknown>) ?? {}) };
    if (typeof data.title !== "string" || !data.title.trim()) return this.error("VALIDATION_ERROR", "title is required");
    if ([...this.items.values()].some((item) => item.collection === collection && item.slug === slug && item.locale === locale)) {
      return this.error("SLUG_CONFLICT", `Slug '${slug}' already exists in ${locale}`);
    }
    this.sequence += 1;
    const id = `entry-${this.sequence}`;
    const translationOf = typeof args.translationOf === "string" ? args.translationOf : null;
    const source = translationOf ? this.items.get(translationOf) ?? null : null;
    const item: FakeItem = {
      id,
      collection,
      slug,
      locale,
      status: String(args.status ?? "draft"),
      data,
      translationGroup: source?.translationGroup ?? id,
      translationOf,
      _rev: `rev-${this.sequence}`,
    };
    this.items.set(id, item);
    return { item: { ...item, data: { ...item.data } }, _rev: item._rev };
  }

  private contentUpdate(args: Record<string, unknown>): unknown {
    const item = this.item(String(args.collection), String(args.id), typeof args.locale === "string" ? args.locale : undefined);
    if (!item) return this.error("NOT_FOUND", "Content item not found");
    if (typeof args._rev === "string" && args._rev !== item._rev) return this.error("CONFLICT", "revision changed");
    if (typeof args.status === "string") item.status = args.status;
    item.data = { ...item.data, ...((args.data as Record<string, unknown>) ?? {}) };
    this.sequence += 1;
    item._rev = `rev-${this.sequence}`;
    return { item: { ...item, data: { ...item.data } }, _rev: item._rev };
  }

  private async mediaUpload(args: Record<string, unknown>): Promise<unknown> {
    const bytes = new Uint8Array(Buffer.from(String(args.base64 ?? ""), "base64"));
    if (!bytes.byteLength) return this.error("VALIDATION_ERROR", "empty upload");
    const hash = await sha256Hex(bytes);
    const existingId = this.mediaByHash.get(hash);
    if (existingId) {
      const existing = this.media.get(existingId)!;
      return { item: this.mediaValue(existing), deduplicated: true };
    }
    this.sequence += 1;
    const id = `media-${this.sequence}`;
    const filename = String(args.filename ?? "media.bin");
    const extension = filename.includes(".") ? filename.slice(filename.lastIndexOf(".")) : "";
    const mimeType = String(args.contentType ?? "image/webp");
    const width = typeof args.width === "number" ? args.width : 1200;
    const height = typeof args.height === "number" ? args.height : 800;
    const media: FakeMedia = {
      id,
      filename,
      mimeType,
      storageKey: `${id}${extension}`,
      width,
      height,
      bytes,
      ...(typeof args.alt === "string" ? { alt: args.alt } : {}),
      ...(typeof args.caption === "string" ? { caption: args.caption } : {}),
    };
    this.media.set(id, media);
    this.mediaByHash.set(hash, id);
    return { item: this.mediaValue(media), deduplicated: false };
  }

  private mediaValue(media: FakeMedia): Record<string, unknown> {
    return {
      id: media.id,
      storageKey: media.storageKey,
      filename: media.filename,
      mimeType: media.mimeType,
      width: media.width,
      height: media.height,
      url: `/_image/${media.storageKey}`,
      ...(media.alt ? { alt: media.alt } : {}),
      ...(media.caption ? { caption: media.caption } : {}),
    };
  }

  private mediaDelete(args: Record<string, unknown>): unknown {
    const id = String(args.id);
    const media = this.media.get(id);
    if (!media) return this.error("NOT_FOUND", "Media not found");
    this.media.delete(id);
    for (const [hash, mediaId] of this.mediaByHash) if (mediaId === id) this.mediaByHash.delete(hash);
    return { success: true, id };
  }

  listing(externalId: string, locale = "en"): FakeItem | undefined {
    return this.items.get([...this.items.values()].find((item) => item.collection === "listings" && item.slug === externalId && item.locale === locale)?.id ?? "");
  }

  listingsFor(externalId: string): FakeItem[] {
    return [...this.items.values()].filter((item) => item.collection === "listings" && item.slug === externalId);
  }
}

export type IngestTestWorld = {
  database: ReturnType<typeof testDatabase>["database"];
  sqlite: Database.Database;
  bucket: FakeEvidenceBucket;
  siteId: string;
  customerId: string;
  token: string;
  source: IngestSource;
  siteMcp: FakeSiteMcp;
  otherSiteId: string;
  otherCustomerId: string;
  otherSiteMcp: FakeSiteMcp;
  secondSource: { token: string; source: IngestSource };
};

export const ALL_SCOPES = ["ingest:write", "ingest:read", "ingest:backfill", "ingest:media-upload"];

export async function createWorld(options: { mediaAllowHosts?: string[]; siteUrl?: string } = {}): Promise<IngestTestWorld> {
  const { database, sqlite } = testDatabase();
  const bucket = new FakeEvidenceBucket();
  process.env.INGEST_EVIDENCE = bucket as unknown as string;
  const customerId = "cust-a";
  const otherCustomerId = "cust-b";
  seedCustomer(sqlite, customerId);
  seedCustomer(sqlite, otherCustomerId);
  const siteId = "costa-demo";
  const otherSiteId = "other-demo";
  const siteMcp = new FakeSiteMcp(options.siteUrl ?? "https://site.costa.example");
  const otherSiteMcp = new FakeSiteMcp("https://other.other.example");
  sqlite
    .prepare(
      `INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, created_at, updated_at)
       VALUES (?, ?, 'Costa Demo', ?, 'ready', 'emdash', 'platform', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`,
    )
    .run(siteId, customerId, siteMcp.mcpUrl.replace(/\/_emdash\/api\/mcp$/, ""));
  sqlite
    .prepare(
      `INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, created_at, updated_at)
       VALUES (?, ?, 'Other Demo', ?, 'ready', 'emdash', 'platform', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`,
    )
    .run(otherSiteId, otherCustomerId, otherSiteMcp.mcpUrl.replace(/\/_emdash\/api\/mcp$/, ""));

  const token = "source-token-fixture";
  await seedIngestSource(database, {
    source: "srv-content-platform",
    token,
    allowedTenants: [customerId],
    mediaAllowHosts: options.mediaAllowHosts ?? ["static.casamigo.net"],
    scopes: ALL_SCOPES,
  });
  const secondToken = "second-source-token-fixture";
  await seedIngestSource(database, {
    source: "srv-second",
    token: secondToken,
    allowedTenants: [otherCustomerId],
    mediaAllowHosts: ["static.casamigo.net"],
    scopes: ALL_SCOPES,
  });
  const sourceRow = await database
    .prepare("SELECT source, token_sha256, allowed_tenants_json, media_allow_hosts_json, scopes_json, status FROM ingest_sources WHERE source = 'srv-content-platform'")
    .first<Record<string, unknown>>();
  const secondRow = await database
    .prepare("SELECT source, token_sha256, allowed_tenants_json, media_allow_hosts_json, scopes_json, status FROM ingest_sources WHERE source = 'srv-second'")
    .first<Record<string, unknown>>();
  const parseRow = (row: Record<string, unknown>): IngestSource => ({
    source: String(row.source),
    tokenSha256: String(row.token_sha256),
    allowedTenants: JSON.parse(String(row.allowed_tenants_json)) as string[],
    mediaAllowHosts: JSON.parse(String(row.media_allow_hosts_json)) as string[],
    scopes: JSON.parse(String(row.scopes_json)) as string[],
    status: String(row.status) === "revoked" ? "revoked" : "active",
  });
  return {
    database,
    sqlite,
    bucket,
    siteId,
    customerId,
    token,
    source: parseRow(sourceRow!),
    siteMcp,
    otherSiteId,
    otherCustomerId,
    otherSiteMcp,
    secondSource: { token: secondToken, source: parseRow(secondRow!) },
  };
}

export const PROVENANCE_SHARED = {
  basis: "developer_shared" as const,
  reviewed_mapping_ref: "developer-drive:jade:publicly_shareable:reviewed-2025-08-12",
  shareability: "publicly_shareable_after_review",
  reviewed_at: "2025-08-12T10:00:00Z",
};

export const PROVENANCE_PUBLIC = {
  basis: "developer_public" as const,
  reviewed_mapping_ref: "developer-public:jade:obra-2026-12",
  shareability: "public",
  reviewed_at: "2026-12-10T18:00:00Z",
};

export function mediaEntry(sha256: string, overrides: Partial<MediaEntry> = {}): MediaEntry {
  return {
    sha256,
    url: `https://static.casamigo.net/property-images/jade/${sha256.slice(0, 8)}.webp`,
    kind: "property",
    category: "exterior",
    is_real_estate: true,
    score: 0.94,
    rank: 1,
    width: 1800,
    height: 1200,
    mime: "image/webp",
    order: 0,
    caption: { en: "Facade", es: "Fachada" },
    alt: { en: "Jade facade", es: "Fachada de Jade" },
    source_page: "https://evidence.example/permalink/jade/facade-2025-08",
    captured_at: "2025-08-11T14:36:53Z",
    captured_at_basis: "camera",
    usage_provenance: PROVENANCE_SHARED,
    ...overrides,
  };
}

export function constructionEntry(sha256: string, overrides: Partial<MediaEntry> = {}): MediaEntry {
  return mediaEntry(sha256, {
    url: `https://static.casamigo.net/property-images/jade/obra-${sha256.slice(0, 8)}.jpg`,
    category: "construction",
    mime: "image/jpeg",
    width: 1600,
    caption: { en: "Construction, December 2026", es: "Obra, diciembre de 2026" },
    alt: { en: "Jade under construction", es: "Jade en construcción" },
    source_page: "https://evidence.example/permalink/jade/obra-2026-12",
    captured_at: "2026-12-10T16:00:00Z",
    captured_at_basis: "source_modified",
    usage_provenance: PROVENANCE_PUBLIC,
    order: 0,
    ...overrides,
  });
}

export function baseFacts(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    developer: "Grupo Jade",
    propertyTypes: ["condo"],
    townSlug: "tulum",
    neighbourhoodSlug: "aldea-zama",
    placeId: null,
    locationPrecision: "place",
    lat: 20.2114,
    lng: -87.4298,
    price: {
      from: 250000,
      to: 420000,
      currency: "USD",
      sheetDateMin: "2026-11-30",
      sheetDateMax: "2026-12-15",
      sheetDateBasis: "printed",
      unitInventory: [],
    },
    deliveryStatus: "under_construction",
    deliveryDate: "2027-06-30",
    bedroomsMin: 1,
    bedroomsMax: 3,
    sizeM2Min: 62,
    sizeM2Max: 138,
    bathrooms: 2,
    lotAreaM2Min: null,
    lotAreaM2Max: null,
    totalUnits: 42,
    availability: "available",
    unitTypes: "1, 2 & 3 Bedrooms",
    financingPlan: "30% down",
    updatedFromSourceAt: "2026-12-20T18:00:00Z",
    ...overrides,
  };
}

export function baseItem(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    externalId: "jade",
    revision: 1,
    withdrawn: false,
    replacementSourceId: null,
    facts: baseFacts(),
    copy: {
      en: { title: "Jade", summary: "Condos in Aldea Zama", brief: "Jade brief", notices: [] },
      es: { title: "Jade", summary: "Condos en Aldea Zama", brief: "Resumen Jade", notices: [] },
    },
    media: [],
    coverIndex: null,
    constructionUpdates: [],
    ...overrides,
  };
}

export function envelope(mode: string, items: unknown[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { apiVersion: 1, mode, sentAt: "2026-12-21T12:00:00Z", items, ...extra };
}

export async function signedRequest(
  url: string,
  body: unknown,
  options: { method?: string; token?: string; siteId?: string; tenant?: string; extraHeaders?: Record<string, string>; rawBody?: string; hash?: string; query?: string } = {},
): Promise<Request> {
  const raw = options.rawBody ?? JSON.stringify(body);
  const canonical = options.rawBody !== undefined ? undefined : canonicalJson(body);
  const digest = options.hash ?? (canonical !== undefined ? await sha256Hex(canonical) : await sha256Hex(raw));
  const headers: Record<string, string> = {
    authorization: `Bearer ${options.token ?? "source-token-fixture"}`,
    "x-ingest-sha256": digest,
    ...(options.extraHeaders ?? {}),
  };
  if (options.method !== "GET" && options.method !== "HEAD") headers["content-type"] = "application/json";
  if (options.siteId) headers["x-headless-site"] = options.siteId;
  if (options.tenant) headers["x-headless-tenant"] = options.tenant;
  return new Request(`https://platform.test${url}${options.query ?? ""}`, {
    method: options.method ?? "POST",
    headers,
    ...(options.method === "GET" || options.method === "HEAD" ? {} : { body: raw }),
  });
}

export function parseEnvelopeFromBucket(bucket: FakeEvidenceBucket, batchId: string, siteId = "costa-demo"): Record<string, unknown> | null {
  const key = [...bucket.objects.keys()].find((candidate) => candidate === `sites/${siteId}/srv-content-platform/batches/${batchId}.json`);
  return key ? (bucket.json(key) as Record<string, unknown>) : null;
}

/** In-memory Cloudflare R2 REST API double (account token path used by @platform/sites). */
export class FakeR2Rest {
  readonly objects = new Map<string, { body: Uint8Array; contentType: string; uploadedAt: number }>();
  readonly requests: { method: string; bucket: string; key: string | null; prefix: string | null }[] = [];

  constructor(
    readonly accountId = "account-fixture",
    private readonly now: () => number = () => Date.now(),
  ) {}

  private id(bucket: string, key: string): string {
    return `${bucket}::${key}`;
  }

  put(bucket: string, key: string, body: Uint8Array, contentType = "application/octet-stream", uploadedAt = this.now()): void {
    this.objects.set(this.id(bucket, key), { body: body.slice(), contentType, uploadedAt });
  }

  get(bucket: string, key: string): Uint8Array | null {
    return this.objects.get(this.id(bucket, key))?.body ?? null;
  }

  keys(bucket: string): string[] {
    return [...this.objects.keys()].filter((id) => id.startsWith(`${bucket}::`)).map((id) => id.slice(bucket.length + 2));
  }

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? "GET").toUpperCase();
    const base = `/client/v4/accounts/${this.accountId}/r2/buckets/`;
    if (!url.pathname.startsWith(base)) return new Response("unexpected host", { status: 500 });
    const rest = url.pathname.slice(base.length);
    const slash = rest.indexOf("/");
    const bucket = decodeURIComponent(rest.slice(0, slash));
    const after = rest.slice(slash);
    if (after === "/objects" || after === "/objects/") {
      const prefix = url.searchParams.get("prefix") ?? "";
      this.requests.push({ method, bucket, key: null, prefix });
      const result = [...this.objects.entries()]
        .filter(([id]) => id.startsWith(`${bucket}::`))
        .map(([id, value]) => ({ key: id.slice(bucket.length + 2), value }))
        .filter(({ key }) => key.startsWith(prefix))
        .map(({ key, value }) => ({ key, size: value.body.byteLength, last_modified: new Date(value.uploadedAt).toISOString() }));
      return Response.json({ success: true, result, result_info: { is_truncated: false } });
    }
    if (!after.startsWith("/objects/")) return new Response("not found", { status: 404 });
    const key = after
      .slice("/objects/".length)
      .split("/")
      .map((part) => decodeURIComponent(part))
      .join("/");
    this.requests.push({ method, bucket, key, prefix: null });
    const id = this.id(bucket, key);
    if (method === "PUT") {
      const body = init?.body;
      const bytes =
        body instanceof Uint8Array
          ? body.slice()
          : typeof body === "string"
            ? new TextEncoder().encode(body)
            : new Uint8Array(await new Response(body as BodyInit).arrayBuffer());
      const headers = new Headers(init?.headers);
      this.put(bucket, key, bytes, headers.get("content-type") ?? "application/octet-stream", this.now());
      return Response.json({ success: true, result: {} });
    }
    if (method === "DELETE") {
      const existed = this.objects.delete(id);
      return existed ? Response.json({ success: true }) : new Response(null, { status: 404 });
    }
    const stored = this.objects.get(id);
    if (method === "HEAD") {
      return stored
        ? new Response(null, { status: 200, headers: { "content-length": String(stored.body.byteLength) } })
        : new Response(null, { status: 404 });
    }
    if (method === "GET") {
      return stored ? new Response(Buffer.from(stored.body), { status: 200, headers: { "content-type": stored.contentType } }) : new Response(null, { status: 404 });
    }
    return new Response("method not allowed", { status: 405 });
  };
}
