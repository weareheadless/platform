/**
 * Staged asset delivery (docs/STAGED-ASSETS.md, step 10b).
 *
 * A staged blob is immutable and named by BLAKE3 over its raw stored bytes, at full length
 * (64 lowercase hex): scheme `blake3-raw`. A front build's own static file keeps its existing
 * name, BLAKE3 over `base64(bytes) + extension` truncated to 32 hex: scheme `front-asset-v1`.
 * They are two different identities for the same bytes; nothing here ever derives one from the
 * other or compares them, and each verifier accepts only its own scheme.
 */
import { blake3 } from "@noble/hashes/blake3";
import { bytesToHex } from "@noble/hashes/utils";

export const BLAKE3_RAW_SCHEME = "blake3-raw" as const;
export const FRONT_ASSET_V1_SCHEME = "front-asset-v1" as const;
export type AssetScheme = typeof BLAKE3_RAW_SCHEME | typeof FRONT_ASSET_V1_SCHEME;

/** Bounds fixed for every site (docs/STAGED-ASSETS.md, "Commit"). */
export const MAX_STAGED_ENTRIES = 20_000;
export const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
export const MAX_BLOB_BYTES = 128 * 1024 * 1024;
export const MAX_RELEASE_BYTES = 1024 * 1024 * 1024;
export const MAX_SINGLE_UPLOAD_BYTES = 16 * 1024 * 1024;
export const PART_SIZE_BYTES = 16 * 1024 * 1024;
export const MAX_PARTS = 10_000;
/** Per-site staging quota and rate limit are the same for every site. */
export const SITE_STAGING_QUOTA_BYTES = 1024 * 1024 * 1024;
export const SITE_STAGING_RATE_LIMIT = 600;
export const SITE_STAGING_RATE_WINDOW_MS = 60_000;
export const SITE_STAGING_MAX_CONCURRENT = 8;
/**
 * Staging slots for the whole account, not one site.
 *
 * Every site's staging writes share one R2 API token and therefore one rate limit; a site that
 * fills its own eight slots must not also take the capacity another site's publish needs.
 */
export const SITE_STAGING_MAX_ACCOUNT_CONCURRENT = 24;
/** The container publishes inline up to this many asset bytes, staged above it. */
export const INLINE_FRONT_LIMIT_BYTES = 8 * 1024 * 1024;
/** Retention: current + the last 10 releases, blobs untouched for 14 days, uploads idle 24 h. */
export const GC_KEEP_RELEASES = 10;
export const GC_BLOB_MIN_AGE_MS = 14 * 24 * 60 * 60 * 1000;
export const ABANDONED_UPLOAD_MS = 24 * 60 * 60 * 1000;

export const STAGED_CONTENT_TYPES = [
  "application/javascript",
  "text/javascript",
  "text/css",
  "text/html",
  "application/json",
  "image/svg+xml",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/avif",
  "image/gif",
  "image/x-icon",
  "font/woff",
  "font/woff2",
  "font/ttf",
  "text/plain",
  "application/xml",
  "application/wasm",
  "application/octet-stream",
  "application/gzip",
  "video/mp4",
  "video/webm",
  "audio/mpeg",
] as const;

export const STAGED_CONTENT_ENCODINGS = ["gzip", "br", "deflate", "identity"] as const;

export class StagedAssetError extends Error {
  readonly code: string;
  constructor(code: string, message?: string) {
    super(message ?? code);
    this.name = "StagedAssetError";
    this.code = code;
  }
}

const fail = (code: string, message?: string): never => {
  throw new StagedAssetError(code, message);
};

export type StagedAssetEntry = {
  path: string;
  id: string;
  scheme: typeof BLAKE3_RAW_SCHEME;
  size: number;
  contentType: string;
  contentEncoding?: string;
  sourceBlake3?: string;
};

export type FrontAssetV1Entry = {
  path: string;
  id: string;
  scheme: typeof FRONT_ASSET_V1_SCHEME;
  size: number;
  contentType: string;
  contentEncoding?: string;
};

export type FrontReleaseEntry = StagedAssetEntry | FrontAssetV1Entry;

export type FrontReleaseManifest = {
  version: 1;
  entries: FrontReleaseEntry[];
};

// --- identities: two different schemes, never compared -----------------------------------------

const BLAKE3_RAW_ID = /^[0-9a-f]{64}$/;
const FRONT_ASSET_V1_ID = /^[0-9a-f]{32}$/;

/** A `blake3-raw` id is a full 64-hex BLAKE3 digest; a truncated 32-hex id is never one. */
export function acceptsBlake3RawId(value: unknown): value is string {
  return typeof value === "string" && BLAKE3_RAW_ID.test(value);
}

/** A `front-asset-v1` id is the 32-hex truncated digest of `base64(bytes) + extension`. */
export function acceptsFrontAssetV1Id(value: unknown): value is string {
  return typeof value === "string" && FRONT_ASSET_V1_ID.test(value);
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

/** The raw-bytes BLAKE3 id (64 hex) of the bytes as stored and served. */
export function blake3RawId(bytes: Uint8Array): string {
  return bytesToHex(blake3(bytes));
}

/** Incremental blake3-raw hasher, so an upload can be hashed while it streams. */
export function createBlake3Raw(): { update(chunk: Uint8Array): void; digestHex(): string } {
  const state = blake3.create();
  return {
    update(chunk) {
      state.update(chunk);
    },
    digestHex() {
      return bytesToHex(state.digest());
    },
  };
}

/** The front-asset-v1 id of a file: BLAKE3(base64(bytes) + extension) truncated to 32 hex. */
export function frontAssetV1Id(bytes: Uint8Array, extension: string): string {
  return bytesToHex(blake3(new TextEncoder().encode(base64(bytes) + extension))).slice(0, 32);
}

/** Verify a blob id under the blake3-raw scheme only. */
export function verifyBlake3RawId(value: unknown): string {
  if (!acceptsBlake3RawId(value)) fail("invalid_id", "a blake3-raw id is 64 lowercase hex characters (full BLAKE3 of the stored bytes)");
  return value as string;
}

/** Verify an id under the front-asset-v1 scheme only. */
export function verifyFrontAssetV1Id(value: unknown): string {
  if (!acceptsFrontAssetV1Id(value)) fail("invalid_id", "a front-asset-v1 id is 32 lowercase hex characters");
  return value as string;
}

// --- manifest validation ----------------------------------------------------------------------

const FORBIDDEN_PATH_CHARS = /[\0-\x1f\x7f\\?#%\s]/;
const ALLOWED_TYPES = new Set<string>(STAGED_CONTENT_TYPES);
const ALLOWED_ENCODINGS = new Set<string>(STAGED_CONTENT_ENCODINGS);

/** A front path is under /_front/, normalised, with no traversal or encoding ambiguity. */
export function normalizeFrontAssetPath(path: unknown): string | null {
  if (typeof path !== "string" || path.length === 0 || path.length > 1024) return null;
  if (!path.startsWith("/_front/")) return null;
  if (FORBIDDEN_PATH_CHARS.test(path)) return null;
  const segments = path.slice(1).split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) return null;
  return `/${segments.join("/")}`;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const BASE_KEYS = new Set(["path", "id", "scheme", "size", "contentType", "contentEncoding"]);
const BLAKE3_KEYS = new Set([...BASE_KEYS, "sourceBlake3"]);
const FRONT_KEYS = new Set([...BASE_KEYS]);

/**
 * Validate one entry. An entry names exactly one scheme and its id is verified only by that
 * scheme's verifier; carrying a second scheme's field (for example a front-asset-v1 `hash`
 * beside a blake3-raw id) is refused as a mixed entry.
 */
export function validateFrontReleaseEntry(raw: unknown): FrontReleaseEntry {
  if (!isRecord(raw)) return fail("invalid_entry", "an asset entry must be an object");
  const scheme = raw.scheme;
  if (scheme !== BLAKE3_RAW_SCHEME && scheme !== FRONT_ASSET_V1_SCHEME) {
    return fail("invalid_scheme", "an asset entry names its scheme explicitly: blake3-raw or front-asset-v1");
  }
  if ("hash" in raw || "blake3" in raw) {
    return fail("mixed_scheme", "an asset entry cannot carry two identity schemes");
  }
  const allowed = scheme === BLAKE3_RAW_SCHEME ? BLAKE3_KEYS : FRONT_KEYS;
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) return fail("mixed_scheme", `an asset entry cannot carry ${key} under ${scheme}`);
  }
  const path = normalizeFrontAssetPath(raw.path);
  if (!path || path !== raw.path) return fail("invalid_path", "an asset path must be a normalised /_front/ path with no .. or empty segments");
  const id = scheme === BLAKE3_RAW_SCHEME ? verifyBlake3RawId(raw.id) : verifyFrontAssetV1Id(raw.id);
  const size = raw.size;
  if (typeof size !== "number" || !Number.isInteger(size) || size < 0) return fail("invalid_size", "an asset size must be a non-negative integer");
  if (size > MAX_BLOB_BYTES) return fail("blob_too_large", "an asset exceeds the per-blob size cap");
  if (typeof raw.contentType !== "string" || !ALLOWED_TYPES.has(raw.contentType)) {
    return fail("invalid_content_type", "an asset content type is not in the allowlist");
  }
  if (raw.contentEncoding !== undefined) {
    if (typeof raw.contentEncoding !== "string" || !ALLOWED_ENCODINGS.has(raw.contentEncoding)) {
      return fail("invalid_content_encoding", "an asset content encoding is not in the allowlist");
    }
  }
  if (raw.sourceBlake3 !== undefined) {
    if (scheme !== BLAKE3_RAW_SCHEME) return fail("mixed_scheme", "only a blake3-raw entry may carry sourceBlake3");
    verifyBlake3RawId(raw.sourceBlake3);
  }
  const base = {
    path,
    id,
    size,
    contentType: raw.contentType,
    ...(raw.contentEncoding !== undefined ? { contentEncoding: raw.contentEncoding as string } : {}),
  };
  if (scheme === BLAKE3_RAW_SCHEME) {
    return {
      ...base,
      scheme: BLAKE3_RAW_SCHEME,
      ...(raw.sourceBlake3 !== undefined ? { sourceBlake3: raw.sourceBlake3 as string } : {}),
    };
  }
  return { ...base, scheme: FRONT_ASSET_V1_SCHEME };
}

/** Validate the whole front release manifest within fixed bounds. */
export function validateFrontReleaseManifest(raw: unknown): FrontReleaseManifest {
  if (!isRecord(raw)) return fail("invalid_manifest", "the front release manifest must be an object");
  if (raw.version !== 1) return fail("invalid_manifest", "the front release manifest must be version 1");
  if (!Array.isArray(raw.entries)) return fail("invalid_manifest", "the front release manifest needs an entries array");
  for (const key of Object.keys(raw)) {
    if (key !== "version" && key !== "entries") return fail("invalid_manifest", `unexpected manifest field ${key}`);
  }
  if (raw.entries.length > MAX_STAGED_ENTRIES) return fail("too_many_entries", `a release has at most ${MAX_STAGED_ENTRIES} entries`);
  const seen = new Map<string, string>();
  const entries: FrontReleaseEntry[] = [];
  const uniqueBlobs = new Map<string, number>();
  for (const item of raw.entries) {
    const entry = validateFrontReleaseEntry(item);
    const key = entry.path.toLowerCase();
    const other = seen.get(key);
    if (other !== undefined) return fail("duplicate_path", `asset path ${entry.path} is listed twice`);
    seen.set(key, entry.path);
    if (entry.scheme === BLAKE3_RAW_SCHEME) {
      const previous = uniqueBlobs.get(entry.id);
      if (previous !== undefined && previous !== entry.size) {
        return fail("invalid_size", `blob ${entry.id} is declared with two different sizes`);
      }
      uniqueBlobs.set(entry.id, entry.size);
    }
    entries.push(entry);
  }
  const total = [...uniqueBlobs.values()].reduce((sum, size) => sum + size, 0);
  if (total > MAX_RELEASE_BYTES) return fail("release_too_large", "the release asset set exceeds the total size cap");
  return { version: 1, entries };
}

/** Parse and validate a manifest from its JSON text, enforcing the 2 MB manifest cap first. */
export function parseFrontReleaseManifestText(text: string): FrontReleaseManifest {
  if (new TextEncoder().encode(text).byteLength > MAX_MANIFEST_BYTES) {
    return fail("manifest_too_large", `the front release manifest must be at most ${MAX_MANIFEST_BYTES} bytes`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return fail("invalid_manifest", "the front release manifest is not valid JSON");
  }
  return validateFrontReleaseManifest(parsed);
}

/** The unique blake3-raw blob ids a manifest references (its reference list). */
export function referencedBlobIds(manifest: FrontReleaseManifest): string[] {
  const ids = new Set<string>();
  for (const entry of manifest.entries) if (entry.scheme === BLAKE3_RAW_SCHEME) ids.add(entry.id);
  return [...ids].sort();
}

/** Path -> id map used for the front fingerprint, covering every entry in the manifest. */
export function releaseFingerprintAssets(manifest: FrontReleaseManifest): Record<string, { hash: string }> {
  return Object.fromEntries(manifest.entries.map((entry) => [entry.path, { hash: entry.id }]));
}

// --- retention planning (pure, so GC is testable without R2) ----------------------------------

export type StagedReleaseRecord = {
  version: string;
  installedAt: string;
  references: string[];
  manifest: FrontReleaseManifest;
};

export type StagedUploadSession = {
  id: string;
  key: string;
  uploadId: string;
  size: number;
  partSize: number;
  partCount: number;
  createdAt: string;
};

export type GcPlanInput = {
  nowMs: number;
  currentFront: string | null;
  releases: StagedReleaseRecord[];
  /** Objects under the `assets/` prefix (the blobs). */
  blobs: { id: string; lastModifiedMs: number }[];
  /** Open multipart sessions (as stored next to their upload ids). */
  uploads: StagedUploadSession[];
};

export type GcPlan = {
  keepReleases: string[];
  keepBlobIds: string[];
  deleteBlobIds: string[];
  abortUploads: StagedUploadSession[];
};

/**
 * GC keeps the current release and the last ten, the blobs any kept release references, and a
 * blob nothing references until it is 14 days old. A multipart upload that never completed is
 * aborted once it is 24 hours old.
 */
export function planStagedAssetGc(input: GcPlanInput): GcPlan {
  const ordered = [...input.releases].sort((a, b) => Date.parse(b.installedAt) - Date.parse(a.installedAt) || b.version.localeCompare(a.version));
  const keep = new Set<string>();
  if (input.currentFront) keep.add(input.currentFront);
  const recent = ordered.filter((release) => !keep.has(release.version)).slice(0, GC_KEEP_RELEASES);
  for (const release of recent) keep.add(release.version);
  // The current release is always kept even if it is old or has no record; include any record
  // with the current name and count the other last ten after it.
  if (input.currentFront && !ordered.some((release) => release.version === input.currentFront)) keep.add(input.currentFront);

  const keptReferences = new Set<string>();
  for (const release of input.releases) {
    if (!keep.has(release.version)) continue;
    for (const id of release.references) keptReferences.add(id);
  }
  const deleteBlobIds: string[] = [];
  for (const blob of input.blobs) {
    if (keptReferences.has(blob.id)) continue;
    if (input.nowMs - blob.lastModifiedMs <= GC_BLOB_MIN_AGE_MS) continue;
    deleteBlobIds.push(blob.id);
  }
  const abortUploads = input.uploads.filter((upload) => input.nowMs - Date.parse(upload.createdAt) >= ABANDONED_UPLOAD_MS);
  return {
    keepReleases: [...keep].sort(),
    keepBlobIds: [...keptReferences].sort(),
    deleteBlobIds: deleteBlobIds.sort(),
    abortUploads,
  };
}
