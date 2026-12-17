/**
 * The tenant's Wix CLI session: sealed account refresh token + userInfo, minted into a short-lived
 * site access token on demand.
 *
 * The container never holds this credential and never refreshes it. `bin/publish-container` writes
 * schema-valid placeholder session files with a fixed non-secret uuid/email; the gateway gets the
 * real access token from this module (through `POST /api/internal/wix-cli-token`) and replaces
 * `authorization` on the `manage.wix.com` publish routes. Refresh tokens rotate, so a mint that
 * returns a new one writes it back through a compare-and-swap on the sealed row and only one
 * refresh runs per tenant at a time.
 */
import type { D1Database } from "./d1";
import { first } from "./db";
import { setting } from "./env";
import { parseStoredConfig } from "./site-connection-config";
import { openSecretValue } from "./sealed-secrets";
import {
  readTenantCredentialSealed,
  rotateTenantCredentialSecret,
  type TenantCredentialRow,
} from "./tenant-credentials";

/** The public OAuth client id of the Wix CLI (`@wix/cli` auth client), identical for every tenant. */
export const WIX_CLI_CLIENT_ID = "6f95cec8-3e98-48b9-b4e5-1fb92fcd9973";
export const WIX_CLI_TOKEN_URL = "https://manage.wix.com/oauth2/token";
export const WIX_CLI_TOKEN_REFRESH_MARGIN_MS = 5 * 60_000;
export const WIX_CLI_TOKEN_DEFAULT_TTL_SECONDS = 14_400;
export const WIX_CLI_PROVIDER = "wix";
export const WIX_CLI_KIND = "cli_session";
const CALL_MS = 20_000;

export type WixCliUserInfo = { userId: string; email: string };
/** The only fields kept in the tenant store: the account refresh token and its userInfo. */
export type WixCliSessionSecret = { refreshToken: string; userInfo: WixCliUserInfo };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Validate an imported CLI session. Anything beyond the refresh token and userInfo is refused:
 * the access token, expiry and site tokens in `account.json` are never stored, because the
 * gateway mints access tokens itself and the container only receives placeholders.
 */
export function parseWixCliSessionInput(raw: unknown): { ok: true; value: WixCliSessionSecret } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "bad_request" };
  const record = raw as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!["customerId", "refreshToken", "userInfo", "connectedBy"].includes(key)) return { ok: false, error: "unexpected_field" };
  }
  if (typeof record.refreshToken !== "string" || !record.refreshToken.trim() || record.refreshToken.length > 4096) {
    return { ok: false, error: "invalid_refresh_token" };
  }
  if (!record.userInfo || typeof record.userInfo !== "object" || Array.isArray(record.userInfo)) {
    return { ok: false, error: "invalid_user_info" };
  }
  const info = record.userInfo as Record<string, unknown>;
  for (const key of Object.keys(info)) {
    if (key !== "userId" && key !== "email") return { ok: false, error: "unexpected_user_info_field" };
  }
  if (typeof info.userId !== "string" || !UUID.test(info.userId.trim())) return { ok: false, error: "invalid_user_info" };
  if (typeof info.email !== "string" || !EMAIL.test(info.email.trim()) || info.email.length > 320) {
    return { ok: false, error: "invalid_user_info" };
  }
  return {
    ok: true,
    value: { refreshToken: record.refreshToken.trim(), userInfo: { userId: info.userId.trim(), email: info.email.trim() } },
  };
}

export type WixCliTokenOutcome =
  | { ok: true; body: { token: string; expiresAt: string; wixSiteId: string } }
  | { ok: false; status: 404; error: "no_wix_connection" | "no_cli_session" }
  | { ok: false; status: 409; error: "wix_site_required" }
  | { ok: false; status: 502; error: "wix_cli_token_failed" };

type CachedToken = { token: string; expiresAt: string; expiresAtMs: number };
const cache = new Map<string, CachedToken>();
const locks = new Map<string, Promise<void>>();

/** Tests only: forget every cached access token. */
export function clearWixCliTokenCache(): void {
  cache.clear();
}

async function withTenantLock<T>(customerId: string, work: () => Promise<T>): Promise<T> {
  const previous = locks.get(customerId) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.then(() => next);
  locks.set(customerId, chained);
  await previous;
  try {
    return await work();
  } finally {
    release();
    if (locks.get(customerId) === chained) locks.delete(customerId);
  }
}

type SiteRef = { id: string; external_ref: string | null };

async function resolveWixSite(
  database: D1Database,
  customerId: string,
  siteId?: string,
): Promise<{ site: SiteRef; wixSiteId: string } | "none" | "ambiguous" | "no_site_id"> {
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
  if (!wixSiteId) return "no_site_id";
  return { site, wixSiteId };
}

type TokenResponse = {
  access_token?: unknown;
  accessToken?: unknown;
  refresh_token?: unknown;
  refreshToken?: unknown;
  expires_in?: unknown;
  expiresIn?: unknown;
};

function readTokenResponse(parsed: TokenResponse): { accessToken: string; refreshToken: string | null; expiresIn: number } | null {
  const access = typeof parsed.access_token === "string" ? parsed.access_token : typeof parsed.accessToken === "string" ? parsed.accessToken : "";
  if (!access.trim()) return null;
  const refreshRaw = typeof parsed.refresh_token === "string" ? parsed.refresh_token : typeof parsed.refreshToken === "string" ? parsed.refreshToken : "";
  const expiresRaw = typeof parsed.expires_in === "number" ? parsed.expires_in : typeof parsed.expiresIn === "number" ? parsed.expiresIn : NaN;
  const expiresIn = Number.isFinite(expiresRaw) && expiresRaw > 0 ? expiresRaw : WIX_CLI_TOKEN_DEFAULT_TTL_SECONDS;
  return { accessToken: access.trim(), refreshToken: refreshRaw.trim() || null, expiresIn };
}

async function cliClientId(): Promise<string> {
  const configured = (await setting("WIX_CLI_CLIENT_ID"))?.trim();
  return configured || WIX_CLI_CLIENT_ID;
}

/** Mint one site access token from the sealed CLI session; persist a rotated refresh token atomically. */
export async function issueWixCliToken(database: D1Database, customerId: string, siteId?: string): Promise<WixCliTokenOutcome> {
  const resolved = await resolveWixSite(database, customerId, siteId);
  if (resolved === "none" || resolved === "no_site_id") return { ok: false, status: 404, error: "no_wix_connection" };
  if (resolved === "ambiguous") return { ok: false, status: 409, error: "wix_site_required" };
  const { site, wixSiteId } = resolved;

  const held = await readTenantCredentialSealed(database, customerId, WIX_CLI_PROVIDER, WIX_CLI_KIND);
  if (!held) return { ok: false, status: 404, error: "no_cli_session" };
  const now = Date.now();
  const cacheKey = `${customerId}|${wixSiteId}`;
  const cached = cache.get(cacheKey);
  if (cached && now < cached.expiresAtMs - WIX_CLI_TOKEN_REFRESH_MARGIN_MS) {
    return { ok: true, body: { token: cached.token, expiresAt: cached.expiresAt, wixSiteId } };
  }

  return withTenantLock(customerId, async () => {
    const checkedAt = Date.now();
    const again = cache.get(cacheKey);
    if (again && checkedAt < again.expiresAtMs - WIX_CLI_TOKEN_REFRESH_MARGIN_MS) {
      return { ok: true, body: { token: again.token, expiresAt: again.expiresAt, wixSiteId } } as WixCliTokenOutcome;
    }
    // Re-read inside the lock: a refresh that just rotated the token wrote the newer sealed value.
    const current = await readTenantCredentialSealed(database, customerId, WIX_CLI_PROVIDER, WIX_CLI_KIND);
    if (!current) return { ok: false, status: 404, error: "no_cli_session" } as WixCliTokenOutcome;
    let session: WixCliSessionSecret;
    try {
      session = JSON.parse(await openSecretValue(current.sealed)) as WixCliSessionSecret;
    } catch {
      console.error("[wix-cli-token] stored CLI session could not be opened", customerId);
      return { ok: false, status: 502, error: "wix_cli_token_failed" } as WixCliTokenOutcome;
    }
    if (typeof session.refreshToken !== "string" || !session.refreshToken.trim() || !session.userInfo) {
      return { ok: false, status: 404, error: "no_cli_session" } as WixCliTokenOutcome;
    }
    let response: Response;
    try {
      response = await fetch(WIX_CLI_TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          clientId: await cliClientId(),
          grantType: "refresh_token",
          refreshToken: session.refreshToken,
          siteId: wixSiteId,
        }),
        signal: AbortSignal.timeout(CALL_MS),
      });
    } catch {
      return { ok: false, status: 502, error: "wix_cli_token_failed" } as WixCliTokenOutcome;
    }
    const text = await response.text().catch(() => "");
    if (!response.ok) {
      // Never echo the upstream body: it may name the token or account.
      console.error("[wix-cli-token] mint failed", customerId, response.status);
      return { ok: false, status: 502, error: "wix_cli_token_failed" } as WixCliTokenOutcome;
    }
    let parsed: TokenResponse;
    try {
      parsed = JSON.parse(text) as TokenResponse;
    } catch {
      return { ok: false, status: 502, error: "wix_cli_token_failed" } as WixCliTokenOutcome;
    }
    const minted = readTokenResponse(parsed);
    if (!minted) return { ok: false, status: 502, error: "wix_cli_token_failed" } as WixCliTokenOutcome;
    if (minted.refreshToken && minted.refreshToken !== session.refreshToken) {
      const rotated = await rotateTenantCredentialSecret(database, {
        customerId,
        provider: WIX_CLI_PROVIDER,
        kind: WIX_CLI_KIND,
        previousSealed: current.sealed,
        secret: { refreshToken: minted.refreshToken, userInfo: session.userInfo } satisfies WixCliSessionSecret,
      });
      if (!rotated) {
        // Another isolate rotated the account token first; our access token may be from a stale
        // grant, so fail closed rather than cache it.
        console.error("[wix-cli-token] rotation conflict", customerId);
        return { ok: false, status: 502, error: "wix_cli_token_failed" } as WixCliTokenOutcome;
      }
    }
    const expiresAtMs = checkedAt + minted.expiresIn * 1000;
    const expiresAt = new Date(expiresAtMs).toISOString();
    if (expiresAtMs - checkedAt > WIX_CLI_TOKEN_REFRESH_MARGIN_MS) {
      cache.set(cacheKey, { token: minted.accessToken, expiresAt, expiresAtMs });
    }
    return { ok: true, body: { token: minted.accessToken, expiresAt, wixSiteId } } as WixCliTokenOutcome;
  });
}

export type { TenantCredentialRow };
