/**
 * Mint (and briefly cache) the Wix app token for one tenant's connected site.
 *
 * The sealed headless client never leaves the dashboard: the gateway asks this service for the
 * short-lived `client_credentials` token and gets only `{ token, expiresAt, wixSiteId }`. The
 * cache is per site and stops five minutes before the token's own expiry, so a token handed out
 * has at least five minutes of life left in it.
 */
import { mintWixAppToken, wixConnection } from "./connectors/wix-headless";
import { first } from "./db";
import type { D1Database } from "./d1";
import { parseStoredConfig } from "./site-connection-config";

const EARLY_EXPIRY_MS = 5 * 60_000;

type CachedToken = { token: string; expiresAt: string; expiresAtMs: number };
const cache = new Map<string, CachedToken>();

/** Tests only: forget every cached token. */
export function clearWixTokenCache(): void {
  cache.clear();
}

export type WixTokenOutcome =
  | { ok: true; body: { token: string; expiresAt: string; wixSiteId: string | null } }
  | { ok: false; status: 404; error: "no_wix_connection" }
  | { ok: false; status: 409; error: "wix_site_required" }
  | { ok: false; status: 502; error: "wix_token_failed" };

type SiteRef = { id: string; external_ref: string | null };

async function resolveSite(database: D1Database, customerId: string, siteId?: string): Promise<SiteRef | "none" | "ambiguous"> {
  if (siteId) {
    const site = await first<SiteRef>(
      database
        .prepare("SELECT id, external_ref FROM sites WHERE id = ?1 AND customer_id = ?2 AND provider = 'wix'")
        .bind(siteId, customerId),
    );
    return site ?? "none";
  }
  const rows = (
    await database
      .prepare("SELECT id, external_ref FROM sites WHERE customer_id = ?1 AND provider = 'wix' ORDER BY created_at, id")
      .bind(customerId)
      .all<SiteRef>()
  ).results;
  if (!rows.length) return "none";
  if (rows.length > 1) return "ambiguous";
  return rows[0]!;
}

export async function issueWixToken(database: D1Database, customerId: string, siteId?: string): Promise<WixTokenOutcome> {
  const site = await resolveSite(database, customerId, siteId);
  if (site === "none") return { ok: false, status: 404, error: "no_wix_connection" };
  if (site === "ambiguous") return { ok: false, status: 409, error: "wix_site_required" };

  const connection = await wixConnection(database, site.id);
  if (!connection) return { ok: false, status: 404, error: "no_wix_connection" };

  const row = await first<{ config_json: string | null }>(
    database.prepare("SELECT config_json FROM site_connections WHERE site_id = ?1").bind(site.id),
  );
  const stored = parseStoredConfig(row?.config_json);
  const wixSiteId = site.external_ref?.trim() || stored.wixSiteId || null;

  const now = Date.now();
  const cached = cache.get(site.id);
  if (cached && cached.token && now < cached.expiresAtMs - EARLY_EXPIRY_MS) {
    return { ok: true, body: { token: cached.token, expiresAt: cached.expiresAt, wixSiteId } };
  }
  try {
    const minted = await mintWixAppToken(connection.credential);
    const expiresAtMs = Date.parse(minted.expiresAt);
    if (Number.isFinite(expiresAtMs)) {
      cache.set(site.id, { token: minted.token, expiresAt: minted.expiresAt, expiresAtMs });
    }
    return { ok: true, body: { token: minted.token, expiresAt: minted.expiresAt, wixSiteId } };
  } catch (error) {
    // Never echo the upstream body or any credential; a concise log line is enough to diagnose.
    console.error("[wix-token] mint failed", site.id, error instanceof Error ? error.message.slice(0, 160) : "unknown");
    return { ok: false, status: 502, error: "wix_token_failed" };
  }
}
