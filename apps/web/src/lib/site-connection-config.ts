/**
 * Non-secret identifiers kept beside a Wix connection (`site_connections.config_json`).
 *
 * A Wix site's app needs these to render and call Wix, and none of them is a credential. The
 * client secret is the one secret and lives only in `secret_sealed`; nothing in this module or
 * its callers accepts a value whose key names a secret, token or (other than `publicKey`) a key.
 */
export type ConnectionConfigValue = string | number | boolean | string[];
export type ConnectionConfig = Record<string, ConnectionConfigValue>;

const SECRET_KEY = /secret|token|password|passwd|credential|key|authorization|cookie/i;
const WIX_SITE_ID_KEYS = new Set(["wixsiteid", "siteid", "wix_site_id"]);
const MAX_ARRAY_ITEMS = 20;
const MAX_STRING_LENGTH = 500;

/** A clean array of non-empty strings (a worker site's `domains`, for example), or null. */
function cleanStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_ARRAY_ITEMS) return null;
  const items: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") return null;
    const trimmed = entry.trim();
    if (!trimmed || trimmed.length > MAX_STRING_LENGTH) return null;
    items.push(trimmed);
  }
  return items;
}

/** A config key may be `publicKey`; every other key that sounds like a secret is refused. */
export function isSecretConfigKey(key: string): boolean {
  const lower = key.trim().toLowerCase();
  if (lower === "publickey" || lower === "public_key") return false;
  return SECRET_KEY.test(lower);
}

export type ConfigCleanResult =
  | { ok: true; config: ConnectionConfig; wixSiteId: string | null }
  | { ok: false; error: "config_not_object" | "secret_key" | "invalid_value"; key?: string };

/**
 * Clean a config object: non-empty scalar values or arrays of non-empty strings, no secret-like
 * keys, and a `siteId` / `wixSiteId` value is split out as the Wix site id rather than kept in the
 * config body.
 */
export function cleanConnectionConfig(raw: unknown, extra?: { wixSiteId?: string }): ConfigCleanResult {
  if (raw !== undefined && raw !== null && (typeof raw !== "object" || Array.isArray(raw))) {
    return { ok: false, error: "config_not_object" };
  }
  const input = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const config: ConnectionConfig = {};
  let wixSiteId = "";
  let count = 0;
  for (const [rawKey, value] of Object.entries(input)) {
    const key = rawKey.trim();
    if (!key || key.length > 80) return { ok: false, error: "invalid_value", key: rawKey.slice(0, 20) };
    if (isSecretConfigKey(key)) return { ok: false, error: "secret_key", key };
    count += 1;
    if (count > 40) return { ok: false, error: "invalid_value", key };
    if (WIX_SITE_ID_KEYS.has(key.toLowerCase())) {
      if (typeof value !== "string" || !value.trim() || value.trim().length > 200) {
        return { ok: false, error: "invalid_value", key };
      }
      wixSiteId = value.trim();
      continue;
    }
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed.length > MAX_STRING_LENGTH) return { ok: false, error: "invalid_value", key };
      if (trimmed) config[key] = trimmed;
    } else if (typeof value === "number" && Number.isFinite(value)) {
      config[key] = value;
    } else if (typeof value === "boolean") {
      config[key] = value;
    } else if (Array.isArray(value)) {
      const cleaned = cleanStringArray(value);
      if (!cleaned) return { ok: false, error: "invalid_value", key };
      config[key] = cleaned;
    } else if (value === null || value === undefined || value === "") {
      // An empty optional field is the same as not sending it.
    } else {
      return { ok: false, error: "invalid_value", key };
    }
  }
  const explicit = typeof extra?.wixSiteId === "string" ? extra.wixSiteId.trim() : "";
  if (explicit && explicit.length > 200) return { ok: false, error: "invalid_value", key: "wixSiteId" };
  if (explicit) wixSiteId = explicit;
  return { ok: true, config, wixSiteId: wixSiteId || null };
}

/** Parse a stored `config_json` defensively for readers: only clean non-secret names come out. */
export function parseStoredConfig(json: string | null | undefined): { config: ConnectionConfig; wixSiteId: string | null } {
  if (!json) return { config: {}, wixSiteId: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { config: {}, wixSiteId: null };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { config: {}, wixSiteId: null };
  const config: ConnectionConfig = {};
  let wixSiteId: string | null = null;
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (isSecretConfigKey(key)) continue;
    if (WIX_SITE_ID_KEYS.has(key.toLowerCase())) {
      if (typeof value === "string" && value.trim()) wixSiteId = value.trim();
      continue;
    }
    if (typeof value === "string" || (typeof value === "number" && Number.isFinite(value)) || typeof value === "boolean") {
      config[key] = value;
    } else if (Array.isArray(value)) {
      const cleaned = cleanStringArray(value);
      if (cleaned) config[key] = cleaned;
    }
  }
  return { config, wixSiteId };
}
