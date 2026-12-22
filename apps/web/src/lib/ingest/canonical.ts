/**
 * Canonical JSON (RFC 8785), hashing and constant-time comparison for the ingestion API.
 *
 * Both the batch body hash (`X-Ingest-SHA256`) and the per-item semantic hash are SHA-256 over
 * the JCS canonical form of parsed JSON. Transport URLs (`media[].url` and
 * `constructionUpdates[].url`) are excluded from the semantic item hash; direct-upload
 * references stay in the hash through their `sha256`.
 */

const encoder = new TextEncoder();

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** RFC 8785 canonical JSON: sorted object keys (UTF-16 code units), no whitespace. */
export function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("canonical JSON cannot encode a non-finite number");
    if (Object.is(value, -0)) return "0";
    return JSON.stringify(value);
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((entry) => (entry === undefined ? "null" : canonicalJson(entry))).join(",")}]`;
  }
  if (isRecord(value)) {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  throw new Error(`canonical JSON cannot encode ${typeof value}`);
}

export async function sha256Hex(value: string | Uint8Array): Promise<string> {
  const bytes = typeof value === "string" ? encoder.encode(value) : value;
  // Copy into a fresh Uint8Array so callers passing views/shared buffers hash exactly the view.
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function sha256Canonical(value: unknown): Promise<string> {
  return sha256Hex(canonicalJson(value));
}

/** Constant-time string comparison over UTF-8 bytes (length leaks only what the caller sized). */
export function constantTimeEqual(left: string, right: string): boolean {
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  let difference = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    difference |= (a[index] ?? 0) ^ (b[index] ?? 0);
  }
  return difference === 0;
}

/** Deep clone a JSON value. */
export function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Copy of an item/list state with every transport URL removed from media entries and
 * construction updates. Everything else (provenance, hashes, order, captions, all facts —
 * including amenities, priceHistory and pricePerSqm — and copy) stays and is hashed.
 */
export function withoutTransportUrls<T>(value: T): T {
  const cloned = cloneJson(value);
  if (!isRecord(cloned)) return cloned;
  const stripArray = (key: string): void => {
    const list = cloned[key];
    if (!Array.isArray(list)) return;
    for (const entry of list) {
      if (isRecord(entry)) delete entry.url;
    }
  };
  stripArray("media");
  stripArray("constructionUpdates");
  return cloned;
}

/** Semantic item hash: declared item with transport URLs excluded. */
export async function semanticItemHash(declaredItem: unknown): Promise<string> {
  return sha256Canonical(withoutTransportUrls(declaredItem));
}

/** Content hash over the merged state without transport URLs (distinct from revision identity). */
export async function contentHashOf(state: unknown): Promise<string> {
  return sha256Canonical(withoutTransportUrls(state));
}

export function isSha256Hex(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}
