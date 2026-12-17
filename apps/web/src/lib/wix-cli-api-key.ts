/**
 * The tenant's Wix CLI API key: an owner-created account API key with the
 * "Wix CLI - Git Integration" permission, sealed in the tenant store.
 *
 * The repo-local `@wix/cli` 1.2.16 reads `~/.wix/auth/api-key.json`
 * `{token, accountId, userInfo: {userId, email}}` and sends the key raw in `authorization` with
 * `wix-site-id` (site-scoped) or `wix-account-id` (account-scoped). There is no token exchange,
 * refresh token or rotation. `wix login --api-key <key>` verifies the key with the cheapest
 * read-only call, `GET https://manage.wix.com/_api/account-server/v1/accounts/my_account`, and
 * the same call verifies a key here on save. The container never holds it: `bin/publish-container`
 * writes a schema-valid placeholder `api-key.json` (placeholder key, real non-secret accountId)
 * and the gateway asks this module through `POST /api/internal/wix-cli-api-key` while a publish
 * grant is live.
 */
import type { D1Database } from "./d1";
import { first } from "./db";
import { parseStoredConfig } from "./site-connection-config";
import { openSecretValue } from "./sealed-secrets";
import {
  putTenantCredential,
  readTenantCredentialSealed,
  type TenantCredentialRow,
} from "./tenant-credentials";

export const WIX_CLI_PROVIDER = "wix";
export const WIX_CLI_KIND = "cli_api_key";
/** The exact read-only account call `wix login --api-key` makes to validate the key. */
export const WIX_CLI_ACCOUNT_URL = "https://manage.wix.com/_api/account-server/v1/accounts/my_account";
export const WIX_CLI_VERIFY_TIMEOUT_MS = 20_000;

export type WixCliApiKeySecret = { key: string; accountId: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_KEY_LENGTH = 4096;

/** Validate a stored/imported CLI API key: exactly one key and one account id (a UUID). */
export function parseWixCliApiKeyInput(raw: unknown): { ok: true; value: WixCliApiKeySecret } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "bad_request" };
  const record = raw as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== "key" && key !== "accountId") return { ok: false, error: "unexpected_field" };
  }
  if (typeof record.key !== "string" || !record.key.trim() || record.key.trim().length > MAX_KEY_LENGTH) {
    return { ok: false, error: "invalid_key" };
  }
  if (typeof record.accountId !== "string" || !UUID.test(record.accountId.trim())) {
    return { ok: false, error: "invalid_account_id" };
  }
  return { ok: true, value: { key: record.key.trim(), accountId: record.accountId.trim() } };
}

export type WixCliVerifyResult =
  | { ok: true }
  | { ok: false; error: string; status: number | null };

type AccountResponse = {
  account?: {
    slug?: unknown;
    accountId?: unknown;
    accountOwner?: unknown;
  };
};

/**
 * Verify the key with the CLI's own read-only account call. The key travels raw in
 * `authorization`, exactly as the CLI sends it; the answer must name the same accountId.
 * Errors are short codes, never the key or an upstream body.
 */
export async function verifyWixCliApiKey(
  secret: Pick<WixCliApiKeySecret, "key" | "accountId">,
  fetchImpl: typeof fetch = fetch,
): Promise<WixCliVerifyResult> {
  let response: Response;
  try {
    response = await fetchImpl(WIX_CLI_ACCOUNT_URL, {
      method: "GET",
      headers: { authorization: secret.key, accept: "application/json" },
      signal: AbortSignal.timeout(WIX_CLI_VERIFY_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, error: "verify_unreachable", status: null };
  }
  let text = "";
  try {
    text = await response.text();
  } catch {
    text = "";
  }
  let parsed: AccountResponse | null = null;
  try {
    parsed = text ? (JSON.parse(text) as AccountResponse) : null;
  } catch {
    parsed = null;
  }
  if (!response.ok) {
    const code = (parsed as { details?: { applicationError?: { code?: unknown } } } | null)?.details?.applicationError?.code;
    if (response.status === 428 && String(code) === "48876") {
      return { ok: false, error: "invalid_api_key", status: 428 };
    }
    if (response.status === 404 && String(code) === "48886") {
      return { ok: false, error: "account_deleted", status: 404 };
    }
    if (response.status === 401 || response.status === 403) {
      return { ok: false, error: "invalid_api_key", status: response.status };
    }
    return { ok: false, error: `verify_http_${response.status}`, status: response.status };
  }
  const account = parsed?.account;
  if (!account || typeof account !== "object") {
    return { ok: false, error: "verify_invalid_response", status: response.status };
  }
  if (typeof account.accountId !== "string" || !UUID.test(account.accountId.trim())) {
    return { ok: false, error: "verify_invalid_response", status: response.status };
  }
  if (account.accountId.trim().toLowerCase() !== secret.accountId.trim().toLowerCase()) {
    return { ok: false, error: "account_mismatch", status: response.status };
  }
  return { ok: true };
}

type WixSiteRow = { id: string; external_ref: string | null; config_json: string | null };

async function wixSitesForCustomer(database: D1Database, customerId: string): Promise<WixSiteRow[]> {
  return (
    await database
      .prepare(
        `SELECT s.id, s.external_ref, sc.config_json
           FROM sites s
           LEFT JOIN site_connections sc ON sc.site_id = s.id
          WHERE s.customer_id = ?1 AND s.provider = 'wix'
          ORDER BY s.created_at, s.id`,
      )
      .bind(customerId)
      .all<WixSiteRow>()
  ).results;
}

/**
 * Put the non-secret account id into the customer's Wix connection config (`config_json`), which
 * is what the coordinator maps to the container's `WIX_ACCOUNT_ID`; the secret stays sealed in
 * `tenant_credentials`.
 */
async function syncAccountIdIntoConnectionConfig(database: D1Database, customerId: string, accountId: string): Promise<void> {
  for (const site of await wixSitesForCustomer(database, customerId)) {
    if (!site.config_json) continue;
    const stored = parseStoredConfig(site.config_json);
    if (stored.config.accountId === accountId) continue;
    await database
      .prepare("UPDATE site_connections SET config_json = ?2 WHERE site_id = ?1 AND provider = 'wix'")
      .bind(site.id, JSON.stringify({ ...stored.config, accountId }))
      .run();
  }
}

export type SaveWixCliApiKeyInput = {
  database: D1Database;
  customerId: string;
  key: string;
  accountId: string;
  connectedBy?: string | null;
  ref?: string;
  /** Skip the verification call only when the caller has just verified the same secret. */
  preverified?: boolean;
};

export type SaveWixCliApiKeyResult = {
  record: TenantCredentialRow;
  verify: WixCliVerifyResult;
};

/**
 * Verify and save the tenant's CLI API key. Both outcomes persist the sealed secret: a verified
 * key is `active` (verified_at = now), a refused key is `blocked` with a short `last_error`.
 * The non-secret accountId is mirrored into the Wix connection config when the key verifies.
 */
export async function saveWixCliApiKey(input: SaveWixCliApiKeyInput): Promise<SaveWixCliApiKeyResult> {
  const { database, customerId } = input;
  const parsed = parseWixCliApiKeyInput({ key: input.key, accountId: input.accountId });
  if (!parsed.ok) throw new Error(parsed.error);
  const verify: WixCliVerifyResult = input.preverified ? { ok: true } : await verifyWixCliApiKey(parsed.value);
  let ref = input.ref;
  if (ref === undefined) {
    const sites = await wixSitesForCustomer(database, customerId);
    ref = sites[0]?.external_ref?.trim() || sites[0]?.id || "";
  }
  const record = await putTenantCredential(database, {
    customerId,
    provider: WIX_CLI_PROVIDER,
    kind: WIX_CLI_KIND,
    ref: ref ?? "",
    secret: parsed.value satisfies WixCliApiKeySecret,
    connectedBy: input.connectedBy ?? null,
    status: verify.ok ? "active" : "blocked",
    verifiedAt: verify.ok ? new Date().toISOString() : null,
    lastError: verify.ok ? null : verify.error,
  });
  if (verify.ok) await syncAccountIdIntoConnectionConfig(database, customerId, parsed.value.accountId);
  return { record, verify };
}

export type WixCliApiKeyOutcome =
  | { ok: true; body: { key: string; accountId: string; wixSiteId: string | null } }
  | { ok: false; status: 404; error: "no_wix_connection" | "no_cli_api_key" }
  | { ok: false; status: 409; error: "wix_site_required" }
  | { ok: false; status: 403; error: "cli_api_key_blocked" }
  | { ok: false; status: 502; error: "wix_cli_api_key_unreadable" };

type SiteRef = { id: string; external_ref: string | null };

async function resolveWixSite(
  database: D1Database,
  customerId: string,
  siteId?: string,
): Promise<{ site: SiteRef; wixSiteId: string | null } | "none" | "ambiguous"> {
  let site: SiteRef | null;
  if (siteId) {
    site = await first<SiteRef>(
      database
        .prepare("SELECT id, external_ref FROM sites WHERE id = ?1 AND customer_id = ?2 AND provider = 'wix'")
        .bind(siteId, customerId),
    );
  } else {
    const rows = (
      await database
        .prepare("SELECT id, external_ref FROM sites WHERE customer_id = ?1 AND provider = 'wix' ORDER BY created_at, id")
        .bind(customerId)
        .all<SiteRef>()
    ).results;
    if (!rows.length) return "none";
    if (rows.length > 1) return "ambiguous";
    site = rows[0]!;
  }
  if (!site) return "none";
  const row = await first<{ config_json: string | null }>(
    database.prepare("SELECT config_json FROM site_connections WHERE site_id = ?1").bind(site.id),
  );
  const stored = parseStoredConfig(row?.config_json);
  const wixSiteId = site.external_ref?.trim() || stored.wixSiteId || "";
  return { site, wixSiteId: wixSiteId || null };
}

/**
 * The gateway's answer for a live publish grant: the sealed API key, its account id and the
 * tenant's Wix site id (the header the CLI sends on site-scoped calls). Never cached here; the
 * gateway holds it in the tenant DO only for the grant's lifetime.
 */
export async function issueWixCliApiKey(database: D1Database, customerId: string, siteId?: string): Promise<WixCliApiKeyOutcome> {
  const resolved = await resolveWixSite(database, customerId, siteId);
  if (resolved === "none") return { ok: false, status: 404, error: "no_wix_connection" };
  if (resolved === "ambiguous") return { ok: false, status: 409, error: "wix_site_required" };
  const held = await readTenantCredentialSealed(database, customerId, WIX_CLI_PROVIDER, WIX_CLI_KIND);
  if (!held) return { ok: false, status: 404, error: "no_cli_api_key" };
  if (held.row.status !== "active") return { ok: false, status: 403, error: "cli_api_key_blocked" };
  try {
    const secret = JSON.parse(await openSecretValue(held.sealed)) as Partial<WixCliApiKeySecret>;
    if (typeof secret.key !== "string" || !secret.key.trim() || typeof secret.accountId !== "string" || !UUID.test(secret.accountId.trim())) {
      return { ok: false, status: 502, error: "wix_cli_api_key_unreadable" };
    }
    return {
      ok: true,
      body: { key: secret.key.trim(), accountId: secret.accountId.trim(), wixSiteId: resolved.wixSiteId },
    };
  } catch (error) {
    console.error("[wix-cli-api-key] stored key could not be opened", customerId, error instanceof Error ? error.message : "");
    return { ok: false, status: 502, error: "wix_cli_api_key_unreadable" };
  }
}

export type { TenantCredentialRow };
