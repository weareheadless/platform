/**
 * R2 REST access to a site's own media bucket for staged assets (docs/STAGED-ASSETS.md).
 *
 * The dashboard has no per-site R2 binding; it reaches a site's bucket with the account token
 * it already uses to create and delete buckets. Layout inside `wh-site-<id>-media`:
 *   assets/<blake3-raw>             immutable blobs (served only when referenced)
 *   assets-meta/<blake3-raw>.json   {id, size, uploadedAt} presence/size index for commits
 *   assets-uploads/<blake3-raw>.json  open multipart sessions (24 h abort rule)
 *   assets-releases/<front>.json    {version, installedAt, references, manifest}
 *   assets-state/current.json       {front, installedAt} the installed front
 *
 * REST has single-object PUT/GET/HEAD/list/delete and no multipart API; multipart sessions are
 * driven through the site Worker's own MEDIA binding (site-assets.ts in apps/web).
 */
import type { CloudflareAccount } from "./cloudflare.ts";
import type { FrontReleaseManifest, StagedReleaseRecord, StagedUploadSession } from "./staged-assets.ts";

export const ASSET_BLOB_PREFIX = "assets/";
export const ASSET_META_PREFIX = "assets-meta/";
export const ASSET_UPLOAD_PREFIX = "assets-uploads/";
export const ASSET_RELEASE_PREFIX = "assets-releases/";
export const ASSET_STATE_KEY = "assets-state/current.json";

export const assetBlobKey = (id: string): string => `${ASSET_BLOB_PREFIX}${id}`;
export const assetMetaKey = (id: string): string => `${ASSET_META_PREFIX}${id}.json`;
export const assetUploadKey = (id: string): string => `${ASSET_UPLOAD_PREFIX}${id}.json`;
export const assetReleaseKey = (version: string): string => `${ASSET_RELEASE_PREFIX}${version}.json`;

export type SiteAssetMeta = {
  id: string;
  size: number;
  uploadedAt: string;
  contentType?: string;
};

export type StoredUploadSession = StagedUploadSession & {
  updatedAt?: string;
  parts?: { partNumber: number; etag: string; size: number }[];
};

export type SiteAssetState = { front: string | null; installedAt?: string };

export type R2ObjectHead = { size: number; etag: string | null; uploaded?: string };

/**
 * An R2 REST call that answered with a failure.
 *
 * The store's rate limit is account-wide (the token is shared by every tenant), so a 429 is not
 * this site's fault and must reach the caller as "come back later" with the store's own
 * `Retry-After`, never as an internal error the client cannot retry.
 */
export class SiteStorageError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "SiteStorageError";
  }
}

function storageFailure(action: string, response: Response): SiteStorageError {
  const raw = (response.headers.get("retry-after") ?? "").trim();
  const seconds = Number(raw);
  return new SiteStorageError(
    response.status,
    `R2 ${action} → ${response.status}`,
    raw !== "" && Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined,
  );
}

/**
 * The staging vocabulary for an object-store failure, shared by every route that stages blobs:
 * the store's account-wide rate limit becomes a retryable `429 busy` with the store's own
 * `Retry-After`; anything else is a `502`. Not a storage failure → `null`.
 */
export function stagedStorageFailure(
  error: unknown,
): { status: number; code: string; retryAfterSeconds?: number } | null {
  if (!(error instanceof SiteStorageError)) return null;
  if (error.status === 429) return { status: 429, code: "busy", retryAfterSeconds: error.retryAfterSeconds };
  return { status: 502, code: "storage_unavailable" };
}

function objectUrl(account: CloudflareAccount, bucket: string, key: string): string {
  const encodedKey = key
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `https://api.cloudflare.com/client/v4/accounts/${account.accountId}/r2/buckets/${encodeURIComponent(bucket)}/objects/${encodedKey}`;
}

function authHeaders(account: CloudflareAccount, extra: Record<string, string> = {}): Record<string, string> {
  return { authorization: `Bearer ${account.apiToken}`, ...extra };
}

export type PutObjectOptions = {
  contentType?: string;
  contentLength?: number;
  body: ReadableStream<Uint8Array> | Uint8Array | string;
  /** Node's fetch requires `duplex: "half"` for a stream body; Workers ignores it. */
  duplexStream?: boolean;
};

/** Stream or write one object to a site's bucket. Returns the raw response so callers can decide. */
export async function putSiteObject(
  account: CloudflareAccount,
  bucket: string,
  key: string,
  options: PutObjectOptions,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  const headers = authHeaders(account, {
    ...(options.contentType ? { "content-type": options.contentType } : {}),
    ...(options.contentLength !== undefined ? { "content-length": String(options.contentLength) } : {}),
  });
  return fetcher(objectUrl(account, bucket, key), {
    method: "PUT",
    headers,
    body: options.body as BodyInit,
    ...(options.duplexStream ? ({ duplex: "half" } as RequestInit) : {}),
  });
}

export async function putSiteJson(
  account: CloudflareAccount,
  bucket: string,
  key: string,
  value: unknown,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const response = await putSiteObject(account, bucket, key, { contentType: "application/json", contentLength: bytes.byteLength, body: bytes }, fetcher);
  await response.body?.cancel?.();
  // A refusal is the store's answer, not this site's fault: `SiteStorageError` carries the
  // status and `Retry-After` so the caller can answer "come back later" instead of a 500.
  if (!response.ok) throw storageFailure(`put ${key}`, response);
}

export async function getSiteObjectText(
  account: CloudflareAccount,
  bucket: string,
  key: string,
  fetcher: typeof fetch = fetch,
): Promise<string | null> {
  const response = await fetcher(objectUrl(account, bucket, key), { method: "GET", headers: authHeaders(account) });
  if (response.status === 404) {
    await response.body?.cancel?.();
    return null;
  }
  if (!response.ok) {
    await response.body?.cancel?.();
    throw storageFailure(`get ${key}`, response);
  }
  return response.text();
}

export async function getSiteJson<T>(
  account: CloudflareAccount,
  bucket: string,
  key: string,
  fetcher: typeof fetch = fetch,
): Promise<T | null> {
  const text = await getSiteObjectText(account, bucket, key, fetcher);
  if (text === null) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export async function headSiteObject(
  account: CloudflareAccount,
  bucket: string,
  key: string,
  fetcher: typeof fetch = fetch,
): Promise<R2ObjectHead | null> {
  const response = await fetcher(objectUrl(account, bucket, key), { method: "HEAD", headers: authHeaders(account) });
  await response.body?.cancel?.();
  if (response.status === 405 || response.status === 501) {
    // The R2 management REST API answers 405 to HEAD on an object (unlike the S3 API); its list
    // endpoint returns the object's key and size without reading a blob.
    const match = (await listSiteObjects(account, bucket, key, fetcher)).find((object) => object.key === key);
    if (!match) return null;
    return {
      size: match.size,
      etag: null,
      ...(match.uploadedMs > 0 ? { uploaded: new Date(match.uploadedMs).toISOString() } : {}),
    };
  }
  if (response.status === 404) return null;
  if (!response.ok) throw storageFailure(`head ${key}`, response);
  const length = Number(response.headers.get("content-length") ?? "0");
  return { size: Number.isFinite(length) && length >= 0 ? length : 0, etag: response.headers.get("etag") };
}

/** Open a GET stream of an object; null when missing. Never buffers the object. */
export async function getSiteObjectStream(
  account: CloudflareAccount,
  bucket: string,
  key: string,
  fetcher: typeof fetch = fetch,
): Promise<ReadableStream<Uint8Array> | null> {
  const response = await fetcher(objectUrl(account, bucket, key), { method: "GET", headers: authHeaders(account) });
  if (response.status === 404) {
    await response.body?.cancel?.();
    return null;
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel?.();
    throw storageFailure(`get ${key}`, response);
  }
  return response.body;
}

export async function deleteSiteObject(
  account: CloudflareAccount,
  bucket: string,
  key: string,
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  const response = await fetcher(objectUrl(account, bucket, key), { method: "DELETE", headers: authHeaders(account) });
  await response.body?.cancel?.();
  if (response.status === 404) return false;
  if (!response.ok) throw storageFailure(`delete ${key}`, response);
  return true;
}

export type R2ListedObject = { key: string; size: number; uploadedMs: number };

/** List every object under a prefix, following R2's cursor pagination. */
export async function listSiteObjects(
  account: CloudflareAccount,
  bucket: string,
  prefix: string,
  fetcher: typeof fetch = fetch,
): Promise<R2ListedObject[]> {
  const objects: R2ListedObject[] = [];
  let cursor = "";
  for (let page = 0; page < 1000; page += 1) {
    const query = new URLSearchParams({ prefix, per_page: "1000" });
    if (cursor) query.set("cursor", cursor);
    const url = `https://api.cloudflare.com/client/v4/accounts/${account.accountId}/r2/buckets/${encodeURIComponent(bucket)}/objects?${query.toString()}`;
    const response = await fetcher(url, { method: "GET", headers: authHeaders(account) });
    if (!response.ok) {
      await response.body?.cancel?.();
      throw storageFailure(`list ${prefix}`, response);
    }
    const body = (await response.json()) as {
      result?: { key?: unknown; size?: unknown; last_modified?: unknown }[];
      result_info?: { cursor?: unknown; is_truncated?: unknown };
    };
    for (const item of body.result ?? []) {
      if (typeof item.key !== "string") continue;
      const size = typeof item.size === "number" && Number.isFinite(item.size) ? item.size : 0;
      const uploaded = typeof item.last_modified === "string" ? Date.parse(item.last_modified) : NaN;
      objects.push({ key: item.key, size, uploadedMs: Number.isFinite(uploaded) ? uploaded : 0 });
    }
    const next = typeof body.result_info?.cursor === "string" ? body.result_info.cursor : "";
    const truncated = body.result_info?.is_truncated === true;
    if (!truncated || !next || next === cursor) break;
    cursor = next;
  }
  return objects;
}

export async function readAssetMeta(
  account: CloudflareAccount,
  bucket: string,
  id: string,
  fetcher: typeof fetch = fetch,
): Promise<SiteAssetMeta | null> {
  return getSiteJson<SiteAssetMeta>(account, bucket, assetMetaKey(id), fetcher);
}

export async function writeAssetMeta(
  account: CloudflareAccount,
  bucket: string,
  meta: SiteAssetMeta,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  await putSiteJson(account, bucket, assetMetaKey(meta.id), meta, fetcher);
}

export async function readUploadSession(
  account: CloudflareAccount,
  bucket: string,
  id: string,
  fetcher: typeof fetch = fetch,
): Promise<StoredUploadSession | null> {
  return getSiteJson<StoredUploadSession>(account, bucket, assetUploadKey(id), fetcher);
}

export async function writeUploadSession(
  account: CloudflareAccount,
  bucket: string,
  session: StoredUploadSession,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  await putSiteJson(account, bucket, assetUploadKey(session.id), { ...session, updatedAt: new Date().toISOString() }, fetcher);
}

export async function deleteUploadSession(
  account: CloudflareAccount,
  bucket: string,
  id: string,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  await deleteSiteObject(account, bucket, assetUploadKey(id), fetcher);
}

export async function writeReleaseRecord(
  account: CloudflareAccount,
  bucket: string,
  record: StagedReleaseRecord & { front?: string },
  fetcher: typeof fetch = fetch,
): Promise<void> {
  await putSiteJson(account, bucket, assetReleaseKey(record.version), record, fetcher);
}

export async function listReleaseRecords(
  account: CloudflareAccount,
  bucket: string,
  fetcher: typeof fetch = fetch,
): Promise<(StagedReleaseRecord & { front?: string })[]> {
  const listed = await listSiteObjects(account, bucket, ASSET_RELEASE_PREFIX, fetcher);
  const records: (StagedReleaseRecord & { front?: string })[] = [];
  for (const item of listed) {
    const text = await getSiteObjectText(account, bucket, item.key, fetcher).catch(() => null);
    if (!text) continue;
    try {
      const parsed = JSON.parse(text) as StagedReleaseRecord & { front?: string };
      if (parsed && typeof parsed.version === "string" && parsed.manifest) records.push(parsed);
    } catch {
      // Ignore a record that is not readable JSON; it cannot name references.
    }
  }
  return records;
}

export async function readState(
  account: CloudflareAccount,
  bucket: string,
  fetcher: typeof fetch = fetch,
): Promise<SiteAssetState> {
  const state = await getSiteJson<SiteAssetState>(account, bucket, ASSET_STATE_KEY, fetcher).catch(() => null);
  return state && typeof state.front === "string" ? state : { front: state?.front ?? null };
}

export async function writeState(
  account: CloudflareAccount,
  bucket: string,
  front: string,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  await putSiteJson(account, bucket, ASSET_STATE_KEY, { front, installedAt: new Date().toISOString() }, fetcher);
}

/** Map raw R2 objects under `assets/` to the GC input shape. */
export function blobListForGc(objects: R2ListedObject[]): { id: string; lastModifiedMs: number }[] {
  const blobs: { id: string; lastModifiedMs: number }[] = [];
  for (const object of objects) {
    if (!object.key.startsWith(ASSET_BLOB_PREFIX)) continue;
    const id = object.key.slice(ASSET_BLOB_PREFIX.length);
    if (!/^[0-9a-f]{64}$/.test(id)) continue;
    blobs.push({ id, lastModifiedMs: object.uploadedMs });
  }
  return blobs;
}

/** One listing of each staged prefix: the whole front's presence, in two calls. */
export type StagedIndex = {
  /** Blob id → the object's stored size, from `assets/`. */
  sizes: Map<string, number>;
  /** Ids that have a metadata entry, from `assets-meta/`. */
  indexed: Set<string>;
  /** Sum of every staged blob's bytes: the quota counter's exact base. */
  total: number;
};

/**
 * Read the staged prefixes once and describe what is there.
 *
 * Presence used to be asked per blob — a metadata GET per id — which is thousands of calls for one
 * large front against an account-wide store rate limit. A listing already carries the key and the
 * size, so one call answers the same question for every blob in a publish.
 *
 * A failed listing throws: an empty or partial answer is not "nothing is staged", and a release
 * that refuses blobs which are present (because the store said "slow down") is worse than one
 * that asks the caller to come back later.
 */
export async function readStagedIndex(
  account: CloudflareAccount,
  bucket: string,
  fetcher: typeof fetch = fetch,
): Promise<StagedIndex> {
  const [blobs, metas] = await Promise.all([
    listSiteObjects(account, bucket, ASSET_BLOB_PREFIX, fetcher),
    listSiteObjects(account, bucket, ASSET_META_PREFIX, fetcher),
  ]);
  const sizes = new Map<string, number>();
  let total = 0;
  for (const object of blobs) {
    if (!object.key.startsWith(ASSET_BLOB_PREFIX)) continue;
    sizes.set(object.key.slice(ASSET_BLOB_PREFIX.length), object.size);
    total += object.size;
  }
  const indexed = new Set<string>();
  for (const object of metas) {
    if (!object.key.startsWith(ASSET_META_PREFIX) || !object.key.endsWith(".json")) continue;
    indexed.add(object.key.slice(ASSET_META_PREFIX.length, -".json".length));
  }
  return { sizes, indexed, total };
}

/**
 * Check a manifest's blob references against the staged index.
 *
 * A blob counts as present only when it is listed at its declared size *and* its metadata entry
 * exists: a write interrupted between the blob and its metadata is a re-upload, not a release
 * that fails presence at install time. `SiteStorageError` propagates — the caller decides between
 * "come back later" and a refusal.
 */
export async function verifyStagedPresence(
  account: CloudflareAccount,
  bucket: string,
  manifest: FrontReleaseManifest,
  fetcher: typeof fetch = fetch,
): Promise<{ ok: true } | { ok: false; reason: "missing" | "size_mismatch"; id: string }> {
  const wanted = new Map<string, number>();
  for (const entry of manifest.entries) {
    if (entry.scheme !== "blake3-raw") continue;
    wanted.set(entry.id, entry.size);
  }
  if (wanted.size === 0) return { ok: true };
  const index = await readStagedIndex(account, bucket, fetcher);
  for (const [id, size] of wanted) {
    const stored = index.sizes.get(id);
    if (stored === undefined || !index.indexed.has(id)) return { ok: false, reason: "missing", id };
    if (stored !== size) return { ok: false, reason: "size_mismatch", id };
  }
  return { ok: true };
}
