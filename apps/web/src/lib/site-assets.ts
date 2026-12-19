/**
 * Staged front assets (docs/STAGED-ASSETS.md): pre-stage blob uploads for a tenant's own
 * platform site. No publish grant is needed to pre-stage; the tenant assertion and the site's
 * ownership are checked by the route, and staging leaves nothing visible until an installed
 * release references it.
 *
 * Small blobs (<= 16 MiB) are one streamed PUT to R2 while hashing; larger blobs use R2
 * multipart through the site's own Worker MEDIA binding (the REST API has no multipart), with
 * the whole-object hash verified before the metadata index is written. Metadata lives in R2
 * (no D1 migration): assets-meta/<blake3>.json, assets-uploads/<blake3>.json.
 */
import {
  ASSET_BLOB_PREFIX,
  ASSET_META_PREFIX,
  PLATFORM_IDENTITY,
  SITE_STAGING_MAX_ACCOUNT_CONCURRENT,
  SiteStorageError,
  createBlake3Raw,
  deleteSiteObject,
  deleteUploadSession,
  getSiteObjectStream,
  headSiteObject,
  listSiteObjects,
  MAX_BLOB_BYTES,
  MAX_SINGLE_UPLOAD_BYTES,
  MAX_STAGED_ENTRIES,
  PART_SIZE_BYTES,
  SITE_STAGING_MAX_CONCURRENT,
  SITE_STAGING_QUOTA_BYTES,
  SITE_STAGING_RATE_LIMIT,
  SITE_STAGING_RATE_WINDOW_MS,
  acceptsBlake3RawId,
  assetBlobKey,
  putSiteObject,
  readAssetMeta,
  readUploadSession,
  siteNames,
  siteToken,
  writeAssetMeta,
  writeUploadSession,
  type CloudflareAccount,
  type SigningJwk,
  type StoredUploadSession,
} from "@platform/sites";

import type { D1Database } from "./d1";
import { addStagedBytes, readStagedBytes, writeStagedBytes } from "./site-staged-bytes";

export class SiteAssetsError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message ?? code);
    this.name = "SiteAssetsError";
  }
}

const fail = (status: number, code: string, message?: string, retryAfterSeconds?: number): never => {
  throw new SiteAssetsError(status, code, message, retryAfterSeconds);
};

/**
 * Map an object-store failure onto the staging vocabulary: the store's account-wide rate limit
 * becomes a retryable `429 busy` with the store's own `Retry-After`, everything else a `502`.
 */
export function storageFailure(error: unknown): SiteAssetsError | null {
  if (!(error instanceof SiteStorageError)) return null;
  if (error.status === 429) {
    return new SiteAssetsError(429, "busy", "the object store is rate limiting this account; retry later", error.retryAfterSeconds);
  }
  return new SiteAssetsError(502, "storage_unavailable", error.message);
}

export type SiteAssetsDeps = {
  account: CloudflareAccount;
  database: D1Database;
  siteId: string;
  jwk: SigningJwk;
  fetcher?: typeof fetch;
  now?: () => number;
  /** Tests may override the site Worker origin; production uses the site's platform URL. */
  siteWorkerUrl?: string;
};

const fetchOf = (deps: SiteAssetsDeps): typeof fetch => deps.fetcher ?? fetch;
const nowOf = (deps: SiteAssetsDeps): number => (deps.now ?? Date.now)();
const bucketOf = (deps: SiteAssetsDeps): string => siteNames(deps.siteId).bucket;

// --- per-site staging limits (same constants for every site) ---------------------------------

const rateEvents = new Map<string, number[]>();
const activeUploads = new Map<string, number>();
let activeAccountUploads = 0;

/** Tests: forget in-memory limits. */
export function resetStagingLimits(): void {
  rateEvents.clear();
  activeUploads.clear();
  activeAccountUploads = 0;
}

/** Count one staging request; refuses once the site reaches its per-minute rate. */
export function checkStagingRate(siteId: string, nowMs = Date.now()): void {
  const cutoff = nowMs - SITE_STAGING_RATE_WINDOW_MS;
  const events = (rateEvents.get(siteId) ?? []).filter((at) => at > cutoff);
  if (events.length >= SITE_STAGING_RATE_LIMIT) {
    rateEvents.set(siteId, events);
    fail(429, "rate_limited", "staging requests from this site are over the per-minute rate limit");
  }
  events.push(nowMs);
  rateEvents.set(siteId, events);
}

/**
 * Hold one upload slot while a blob streams; the returned release is idempotent.
 *
 * Two limits apply: the site's own slots, and the account's — every site's staging shares one R2
 * token and one rate limit, so a site already at its ceiling cannot also take the capacity
 * another site's publish needs.
 */
export function enterStagingUpload(siteId: string): () => void {
  const current = activeUploads.get(siteId) ?? 0;
  if (current >= SITE_STAGING_MAX_CONCURRENT) {
    fail(429, "concurrency_limited", "this site already has the maximum number of staged uploads in flight");
  }
  if (activeAccountUploads >= SITE_STAGING_MAX_ACCOUNT_CONCURRENT) {
    fail(429, "busy", "the account's staged upload slots are all in use; retry shortly", 1);
  }
  activeUploads.set(siteId, current + 1);
  activeAccountUploads += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeAccountUploads = Math.max(0, activeAccountUploads - 1);
    const next = (activeUploads.get(siteId) ?? 1) - 1;
    if (next <= 0) activeUploads.delete(siteId);
    else activeUploads.set(siteId, next);
  };
}

/** Bytes currently under `assets/` in the site's bucket, from a listing (the slow, exact answer). */
export async function reconcileStagedBytes(deps: SiteAssetsDeps): Promise<number> {
  const objects = await listed(() => listSiteObjects(deps.account, bucketOf(deps), ASSET_BLOB_PREFIX, fetchOf(deps)));
  return writeStagedBytes(deps.database, deps.siteId, objects.reduce((sum, object) => sum + object.size, 0));
}

/**
 * Bytes currently staged for this site, from the counter.
 *
 * The upload path never lists the bucket: the counter is authoritative between the batch
 * presence call and the retention pass, both of which reset it to an exact listing.
 */
export async function stagedBytes(deps: SiteAssetsDeps): Promise<number> {
  const recorded = await readStagedBytes(deps.database, deps.siteId);
  if (recorded !== null) return recorded;
  return reconcileStagedBytes(deps);
}

async function checkQuota(deps: SiteAssetsDeps, incoming: number): Promise<void> {
  let used = await stagedBytes(deps);
  if (used + incoming > SITE_STAGING_QUOTA_BYTES) {
    // The counter can lag the bucket after a failed publish; one listing decides.
    used = await reconcileStagedBytes(deps);
    if (used + incoming > SITE_STAGING_QUOTA_BYTES) {
      fail(413, "quota_exceeded", "this site's staged asset quota would be exceeded");
    }
  }
}

/** One staged blob is now in the bucket: count it and return the site's running total. */
async function recordStaged(deps: SiteAssetsDeps, size: number): Promise<number> {
  return addStagedBytes(deps.database, deps.siteId, size);
}

async function presentMeta(deps: SiteAssetsDeps, id: string): Promise<{ id: string; size: number } | null> {
  const meta = await readAssetMeta(deps.account, bucketOf(deps), id, fetchOf(deps)).catch(() => null);
  if (!meta || meta.id !== id || typeof meta.size !== "number") return null;
  const head = await headSiteObject(deps.account, bucketOf(deps), assetBlobKey(id), fetchOf(deps)).catch(() => null);
  if (!head || head.size !== meta.size) return null;
  return meta;
}

// --- site Worker multipart bridge ------------------------------------------------------------

async function siteWorkerFetch(deps: SiteAssetsDeps, path: string, init: RequestInit = {}): Promise<Response> {
  const base = deps.siteWorkerUrl ?? siteNames(deps.siteId).url;
  const token = await siteToken(deps.jwk, deps.siteId, PLATFORM_IDENTITY);
  const headers = new Headers(init.headers);
  headers.set("x-weareheadless-auth", token);
  headers.set("x-emdash-request", "1");
  try {
    return await fetchOf(deps)(new URL(path, base).toString(), { ...init, headers });
  } catch (error) {
    return fail(502, "site_unreachable", `the site Worker could not be reached (${(error as Error)?.name ?? "Error"})`);
  }
}

async function readJson<T>(response: Response): Promise<T | null> {
  const text = await response.text().catch(() => "");
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

async function abortRemoteUpload(deps: SiteAssetsDeps, session: Pick<StoredUploadSession, "id" | "key" | "uploadId">): Promise<void> {
  await siteWorkerFetch(deps, "/wh-site-assets/multipart?action=abort", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: session.key, uploadId: session.uploadId }),
  })
    .then((response) => response.body?.cancel?.())
    .catch(() => undefined);
}

// --- HEAD: is this blob already present? ------------------------------------------------------

export type AssetHeadResult = { present: true; size: number } | { present: false };

export async function headStagedAsset(deps: SiteAssetsDeps, id: string): Promise<AssetHeadResult> {
  if (!acceptsBlake3RawId(id)) fail(400, "invalid_id");
  const meta = await presentMeta(deps, id);
  return meta ? { present: true, size: meta.size } : { present: false };
}

// --- batch presence: which of a publish's blobs are missing? -----------------------------------

export type MissingAssetEntry = { id: string; size: number };

/** One object listing, with the store's own 429 surfaced as a retryable `busy` rather than a 500. */
async function listed<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    const mapped = storageFailure(error);
    if (mapped) throw mapped;
    throw error;
  }
}

/**
 * Answer "which of these blobs are not staged yet?" for a whole publish in one pass.
 *
 * The upload path used to ask the store per blob — a paginated listing for the quota, a metadata
 * GET and an object HEAD for presence — thousands of API calls for one large front, against an
 * account-wide store rate limit. This call lists the site's `assets/` and `assets-meta/` prefixes
 * once, answers presence for every id, and resets the staged-bytes counter to the exact listing.
 *
 * A blob counts as present only when the object exists at the declared size *and* its metadata
 * entry does: a crash between the blob write and the metadata write is a re-upload, not a
 * release that fails presence at install time.
 */
export async function missingStagedAssets(
  deps: SiteAssetsDeps,
  entries: MissingAssetEntry[],
): Promise<{ missing: string[] }> {
  if (entries.length > MAX_STAGED_ENTRIES) {
    fail(413, "too_many_entries", "a batch presence request covers at most 20000 blobs");
  }
  const fetcher = fetchOf(deps);
  const bucket = bucketOf(deps);
  const blobs = await listed(() => listSiteObjects(deps.account, bucket, ASSET_BLOB_PREFIX, fetcher));
  const metas = await listed(() => listSiteObjects(deps.account, bucket, ASSET_META_PREFIX, fetcher));

  const stagedSizes = new Map<string, number>();
  let total = 0;
  for (const object of blobs) {
    if (!object.key.startsWith(ASSET_BLOB_PREFIX)) continue;
    stagedSizes.set(object.key.slice(ASSET_BLOB_PREFIX.length), object.size);
    total += object.size;
  }
  const indexed = new Set<string>();
  for (const object of metas) {
    if (!object.key.startsWith(ASSET_META_PREFIX) || !object.key.endsWith(".json")) continue;
    indexed.add(object.key.slice(ASSET_META_PREFIX.length, -".json".length));
  }

  const seen = new Set<string>();
  const missing: string[] = [];
  for (const entry of entries) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    if (stagedSizes.get(entry.id) !== entry.size || !indexed.has(entry.id)) missing.push(entry.id);
  }
  // This listing is exact, so the counter starts from it (the retention pass keeps it honest).
  await writeStagedBytes(deps.database, deps.siteId, total);
  return { missing };
}

// --- single streamed PUT (<= 16 MiB) ----------------------------------------------------------

export type SinglePutResult = { ok: true; id: string; size: number; alreadyPresent: boolean };

export async function putStagedAssetSingle(
  deps: SiteAssetsDeps,
  id: string,
  request: Request,
  options: { verified?: boolean } = {},
): Promise<SinglePutResult> {
  if (!acceptsBlake3RawId(id)) fail(400, "invalid_id");
  const fetcher = fetchOf(deps);
  const bucket = bucketOf(deps);

  // The batch presence call already answered "is this staged?" for the whole publish, so a
  // caller that says `verified` skips the per-blob metadata GET and object HEAD entirely.
  if (!options.verified) {
    const existing = await presentMeta(deps, id);
    if (existing) {
      await request.body?.cancel?.();
      return { ok: true, id, size: existing.size, alreadyPresent: true };
    }
  }

  const declaredHeader = request.headers.get("content-length");
  let declared: number | null = null;
  if (declaredHeader !== null && declaredHeader.trim() !== "") {
    const parsed = Number(declaredHeader);
    if (!Number.isInteger(parsed) || parsed < 0) fail(400, "invalid_content_length");
    declared = parsed;
    if (parsed > MAX_BLOB_BYTES) fail(413, "blob_too_large", "the blob exceeds the per-blob size cap");
    if (parsed > MAX_SINGLE_UPLOAD_BYTES) fail(413, "multipart_required", "a blob larger than 16 MiB uses multipart");
    await checkQuota(deps, parsed);
  }
  const body = request.body;
  if (!body) return fail(400, "missing_body");

  const hasher = createBlake3Raw();
  let size = 0;
  let limitHit = false;
  const counted = body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk as unknown as ArrayBuffer);
        size += bytes.byteLength;
        if (size > MAX_SINGLE_UPLOAD_BYTES) {
          limitHit = true;
          controller.error(new Error("multipart_required"));
          return;
        }
        hasher.update(bytes);
        controller.enqueue(bytes);
      },
    }),
  );

  let response: Response;
  try {
    response = await putSiteObject(
      deps.account,
      bucket,
      assetBlobKey(id),
      {
        body: counted,
        contentType: "application/octet-stream",
        ...(declared !== null ? { contentLength: declared } : {}),
        duplexStream: true,
      },
      fetcher,
    );
  } catch (error) {
    if (limitHit) fail(413, "multipart_required", "a blob larger than 16 MiB uses multipart");
    fail(502, "storage_write_failed", `the blob could not be stored (${(error as Error)?.name ?? "Error"})`);
    throw error;
  }
  await response.body?.cancel?.();
  if (!response.ok) fail(502, "storage_write_failed", `the blob store answered ${response.status}`);

  const digest = hasher.digestHex();
  if (digest !== id) {
    await deleteSiteObject(deps.account, bucket, assetBlobKey(id), fetcher).catch(() => undefined);
    fail(422, "hash_mismatch", "the streamed bytes do not hash to the requested blake3 id");
  }
  if (declared !== null && size !== declared) {
    await deleteSiteObject(deps.account, bucket, assetBlobKey(id), fetcher).catch(() => undefined);
    fail(400, "size_mismatch", "the streamed size does not match the declared content-length");
  }
  // The counter is the quota's base (no listing on the hot path): count this blob, and remove it
  // again if the site would go over — metadata is only written once the blob is accepted.
  const used = await recordStaged(deps, size);
  if (used > SITE_STAGING_QUOTA_BYTES) {
    await addStagedBytes(deps.database, deps.siteId, -size).catch(() => undefined);
    await deleteSiteObject(deps.account, bucket, assetBlobKey(id), fetcher).catch(() => undefined);
    fail(413, "quota_exceeded", "this site's staged asset quota would be exceeded");
  }
  await writeAssetMeta(deps.account, bucket, { id, size, uploadedAt: new Date(nowOf(deps)).toISOString() }, fetcher);
  return { ok: true, id, size, alreadyPresent: false };
}

// --- multipart (> 16 MiB) ---------------------------------------------------------------------

export type MultipartStartResult = {
  ok: true;
  id: string;
  uploadId: string;
  partSize: number;
  partCount: number;
  parts: { partNumber: number; etag: string; size: number }[];
  resume: boolean;
  alreadyPresent?: boolean;
  size?: number;
};

function sessionParts(session: StoredUploadSession): { partNumber: number; etag: string; size: number }[] {
  return (session.parts ?? []).filter(
    (part) => Number.isInteger(part.partNumber) && typeof part.etag === "string" && part.etag.length > 0,
  ).sort((a, b) => a.partNumber - b.partNumber);
}

export async function startMultipartUpload(deps: SiteAssetsDeps, id: string, rawBody: unknown): Promise<MultipartStartResult> {
  if (!acceptsBlake3RawId(id)) fail(400, "invalid_id");
  const body = rawBody && typeof rawBody === "object" && !Array.isArray(rawBody) ? (rawBody as Record<string, unknown>) : {};
  const size = body.size;
  if (typeof size !== "number" || !Number.isInteger(size) || size <= 0) fail(400, "invalid_size", "multipart start needs the declared blob size");
  if ((size as number) > MAX_BLOB_BYTES) fail(413, "blob_too_large", "the blob exceeds the per-blob size cap");
  const total = size as number;
  const fetcher = fetchOf(deps);
  const bucket = bucketOf(deps);

  const existing = await presentMeta(deps, id);
  if (existing) {
    return {
      ok: true,
      id,
      uploadId: "",
      partSize: PART_SIZE_BYTES,
      partCount: 0,
      parts: [],
      resume: false,
      alreadyPresent: true,
      size: existing.size,
    };
  }

  const partCount = Math.ceil(total / PART_SIZE_BYTES);
  const nowMs = nowOf(deps);
  const session = await readUploadSession(deps.account, bucket, id, fetcher).catch(() => null);
  if (session && session.id === id && session.size === total) {
    const createdMs = Date.parse(session.createdAt);
    const age = nowMs - (Number.isFinite(createdMs) ? createdMs : 0);
    if (age < 24 * 60 * 60 * 1000) {
      return {
        ok: true,
        id,
        uploadId: session.uploadId,
        partSize: session.partSize,
        partCount: session.partCount,
        parts: sessionParts(session),
        resume: true,
      };
    }
    await abortRemoteUpload(deps, session);
    await deleteUploadSession(deps.account, bucket, id, fetcher).catch(() => undefined);
  } else if (session) {
    await abortRemoteUpload(deps, session);
    await deleteUploadSession(deps.account, bucket, id, fetcher).catch(() => undefined);
  }

  await checkQuota(deps, total);
  const response = await siteWorkerFetch(deps, "/wh-site-assets/multipart?action=create", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: assetBlobKey(id) }),
  });
  const created = await readJson<{ ok?: boolean; uploadId?: string }>(response);
  if (!response.ok || !created?.ok || typeof created.uploadId !== "string" || !created.uploadId) {
    fail(502, "multipart_create_failed", "the site Worker could not start a multipart upload");
  }
  const next: StoredUploadSession = {
    id,
    key: assetBlobKey(id),
    uploadId: created!.uploadId!,
    size: total,
    partSize: PART_SIZE_BYTES,
    partCount,
    createdAt: new Date(nowMs).toISOString(),
    parts: [],
  };
  await writeUploadSession(deps.account, bucket, next, fetcher);
  return { ok: true, id, uploadId: next.uploadId, partSize: next.partSize, partCount, parts: [], resume: false };
}

export type MultipartPartResult = { ok: true; partNumber: number; etag: string; size: number };

export async function uploadMultipartPart(
  deps: SiteAssetsDeps,
  id: string,
  request: Request,
  query: URLSearchParams,
): Promise<MultipartPartResult> {
  if (!acceptsBlake3RawId(id)) fail(400, "invalid_id");
  const uploadId = (query.get("uploadId") ?? "").trim();
  const partNumber = Number(query.get("partNumber"));
  // R2 multipart upload ids are opaque and long (measured 343 characters for the site bucket).
  if (!uploadId || uploadId.length > 2048) fail(400, "invalid_upload_id");
  if (!Number.isInteger(partNumber) || partNumber < 1) fail(400, "invalid_part");

  const fetcher = fetchOf(deps);
  const bucket = bucketOf(deps);
  const session = await readUploadSession(deps.account, bucket, id, fetcher);
  if (!session || session.id !== id) fail(404, "unknown_upload", "no open multipart upload exists for this blob");
  if (session!.uploadId !== uploadId) fail(409, "upload_id_mismatch", "that upload id is not the open session for this blob");
  if (partNumber > session!.partCount) fail(400, "invalid_part", "the part number is outside the declared blob size");
  const expected = partNumber < session!.partCount ? session!.partSize : session!.size - (partNumber - 1) * session!.partSize;
  if (expected <= 0) fail(400, "invalid_part");

  const declaredHeader = request.headers.get("content-length");
  if (declaredHeader !== null && declaredHeader.trim() !== "") {
    const declared = Number(declaredHeader);
    if (!Number.isInteger(declared) || declared !== expected) fail(400, "part_size_mismatch", "a part must have its declared length");
  }
  const body = request.body;
  if (!body) return fail(400, "missing_body");

  let size = 0;
  let sizeMismatch = false;
  const counted = body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk as unknown as ArrayBuffer);
        size += bytes.byteLength;
        if (size > expected) {
          sizeMismatch = true;
          controller.error(new Error("part_size_mismatch"));
          return;
        }
        controller.enqueue(bytes);
      },
    }),
  );

  const remoteUrl = `/wh-site-assets/multipart?action=part&key=${encodeURIComponent(assetBlobKey(id))}&uploadId=${encodeURIComponent(uploadId)}&partNumber=${partNumber}`;
  let response: Response;
  try {
    response = await siteWorkerFetch(deps, remoteUrl, {
      method: "PUT",
      headers: { "content-length": String(expected), "content-type": "application/octet-stream" },
      body: counted,
      ...( { duplex: "half" } as RequestInit),
    });
  } catch (error) {
    if (sizeMismatch) fail(400, "part_size_mismatch", "a part must have its declared length");
    throw error;
  }
  const answer = await readJson<{ ok?: boolean; partNumber?: number; etag?: string; size?: number }>(response);
  if (!response.ok || !answer?.ok || typeof answer.etag !== "string" || !answer.etag) {
    fail(502, "part_upload_failed", "the site Worker refused the multipart part");
  }
  if (size !== expected || (typeof answer!.size === "number" && answer!.size !== expected)) {
    fail(400, "part_size_mismatch", "a part must have its declared length");
  }
  const parts = sessionParts(session!).filter((part) => part.partNumber !== partNumber);
  parts.push({ partNumber, etag: answer!.etag!, size: expected });
  parts.sort((a, b) => a.partNumber - b.partNumber);
  const updated: StoredUploadSession = { ...session!, parts };
  await writeUploadSession(deps.account, bucket, updated, fetcher);
  return { ok: true, partNumber, etag: answer!.etag!, size: expected };
}

async function verifyStoredObject(deps: SiteAssetsDeps, id: string, size: number): Promise<boolean> {
  const stream = await getSiteObjectStream(deps.account, bucketOf(deps), assetBlobKey(id), fetchOf(deps)).catch(() => null);
  if (!stream) return false;
  const hasher = createBlake3Raw();
  let total = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > MAX_BLOB_BYTES) {
      await reader.cancel().catch(() => undefined);
      return false;
    }
    hasher.update(value);
  }
  return total === size && hasher.digestHex() === id;
}

export async function completeMultipartUpload(
  deps: SiteAssetsDeps,
  id: string,
  rawBody: unknown,
): Promise<{ ok: true; id: string; size: number }> {
  if (!acceptsBlake3RawId(id)) fail(400, "invalid_id");
  const body = rawBody && typeof rawBody === "object" && !Array.isArray(rawBody) ? (rawBody as Record<string, unknown>) : {};
  const uploadId = typeof body.uploadId === "string" ? body.uploadId.trim() : "";
  if (!uploadId || uploadId.length > 2048) fail(400, "invalid_upload_id");

  const fetcher = fetchOf(deps);
  const bucket = bucketOf(deps);
  const session = await readUploadSession(deps.account, bucket, id, fetcher);
  if (!session || session.id !== id) fail(404, "unknown_upload", "no open multipart upload exists for this blob");
  if (session!.uploadId !== uploadId) fail(409, "upload_id_mismatch", "that upload id is not the open session for this blob");
  const parts = sessionParts(session!);
  const numbers = new Set(parts.map((part) => part.partNumber));
  for (let number = 1; number <= session!.partCount; number += 1) {
    if (!numbers.has(number)) fail(409, "upload_incomplete", `part ${number} has not been uploaded`);
  }

  const response = await siteWorkerFetch(deps, "/wh-site-assets/multipart?action=complete", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      key: session!.key,
      uploadId: session!.uploadId,
      parts: parts.map((part) => ({ partNumber: part.partNumber, etag: part.etag })),
    }),
  });
  const answer = await readJson<{ ok?: boolean; size?: number }>(response);
  if (!response.ok || !answer?.ok) {
    fail(502, "multipart_complete_failed", "the site Worker could not complete the multipart upload");
  }

  // Verify the whole object's blake3-raw id by streaming it back before publishing metadata.
  const valid = await verifyStoredObject(deps, id, session!.size);
  if (!valid) {
    await deleteSiteObject(deps.account, bucket, assetBlobKey(id), fetcher).catch(() => undefined);
    await deleteUploadSession(deps.account, bucket, id, fetcher).catch(() => undefined);
    fail(422, "hash_mismatch", "the completed object does not hash to the requested blake3 id and size");
  }
  const used = await recordStaged(deps, session!.size);
  if (used > SITE_STAGING_QUOTA_BYTES) {
    await addStagedBytes(deps.database, deps.siteId, -session!.size).catch(() => undefined);
    await deleteSiteObject(deps.account, bucket, assetBlobKey(id), fetcher).catch(() => undefined);
    await deleteUploadSession(deps.account, bucket, id, fetcher).catch(() => undefined);
    fail(413, "quota_exceeded", "this site's staged asset quota would be exceeded");
  }
  await writeAssetMeta(deps.account, bucket, { id, size: session!.size, uploadedAt: new Date(nowOf(deps)).toISOString() }, fetcher);
  await deleteUploadSession(deps.account, bucket, id, fetcher).catch(() => undefined);
  return { ok: true, id, size: session!.size };
}

export async function abortMultipartUpload(deps: SiteAssetsDeps, id: string, rawBody: unknown): Promise<{ ok: true; aborted: boolean }> {
  if (!acceptsBlake3RawId(id)) fail(400, "invalid_id");
  const body = rawBody && typeof rawBody === "object" && !Array.isArray(rawBody) ? (rawBody as Record<string, unknown>) : {};
  const uploadId = typeof body.uploadId === "string" ? body.uploadId.trim() : "";
  const fetcher = fetchOf(deps);
  const bucket = bucketOf(deps);
  const session = await readUploadSession(deps.account, bucket, id, fetcher);
  if (!session || session.id !== id) return { ok: true, aborted: false };
  if (uploadId && session.uploadId !== uploadId) fail(409, "upload_id_mismatch", "that upload id is not the open session for this blob");
  await abortRemoteUpload(deps, session);
  await deleteUploadSession(deps.account, bucket, id, fetcher).catch(() => undefined);
  return { ok: true, aborted: true };
}
