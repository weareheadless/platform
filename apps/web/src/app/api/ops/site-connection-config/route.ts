/**
 * Operator only: set a connected Wix site's non-secret identifiers (one-off for existing rows).
 *
 *   POST /api/ops/site-connection-config   Authorization: Bearer <OPS_TOKEN>
 *   { "siteId": "<dashboard site id>", "config": { "wixSiteId": "…", "publicKey": "…",
 *     "instanceId": "…", "contactFormId": "…", "cloudProvider": "…", "cmsSource": "…",
 *     "pageSwitch": true } }
 *
 * A worker-hosted site uses the same non-secret config for its publish identity:
 *   { "workerScript": "alaguillotine", "cloudflareAccountId": "<32 hex>",
 *     "d1DatabaseId": "<uuid>", "domains": ["alaguillotine.com", "fuckyouelon.net"] }
 * A later edit that does not name `domains` keeps the stored domains array.
 *
 * `siteId` is the dashboard site's id. Every config key is checked: secret-like names
 * (`secret`, `token`, `password`, `credential`, `key` except `publicKey`) are refused and
 * nothing is written. A `wixSiteId` or `siteId` inside config sets `sites.external_ref` and is
 * not kept inside `config_json`. The response never echoes a refused value.
 */
import { same } from "@/lib/autopilot-lane";
import { db, first } from "@/lib/db";
import { requireSetting } from "@/lib/env";
import { cleanConnectionConfig, parseStoredConfig, type ConnectionConfig } from "@/lib/site-connection-config";

export async function POST(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!token || !same(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });

  const body = (await request.json().catch(() => null)) as { siteId?: unknown; config?: unknown } | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json({ error: "siteId and config are required" }, { status: 400 });
  }
  const siteId = typeof body.siteId === "string" ? body.siteId.trim() : "";
  if (!siteId || body.config === undefined) {
    return Response.json({ error: "siteId and config are required" }, { status: 400 });
  }
  const cleaned = cleanConnectionConfig(body.config);
  if (!cleaned.ok) {
    return Response.json(
      { error: cleaned.error === "secret_key" ? "secret_not_accepted" : "invalid_config", ...(cleaned.key ? { key: cleaned.key } : {}) },
      { status: 400 },
    );
  }
  const database = await db();
  const site = await first<{ id: string; provider: string; external_ref: string | null }>(
    database.prepare("SELECT id, provider, external_ref FROM sites WHERE id = ?1").bind(siteId),
  );
  if (!site) return Response.json({ error: "no such site" }, { status: 404 });
  const connection = await first<{ site_id: string; status: string; config_json: string | null }>(
    database.prepare("SELECT site_id, status, config_json FROM site_connections WHERE site_id = ?1").bind(siteId),
  );
  if (!connection || connection.status === "revoked") {
    return Response.json({ error: "no_wix_connection" }, { status: 404 });
  }
  const config: ConnectionConfig = { ...cleaned.config };
  if (!Object.prototype.hasOwnProperty.call(config, "domains")) {
    const stored = parseStoredConfig(connection.config_json).config;
    if (Array.isArray(stored.domains)) config.domains = stored.domains;
  }
  const externalRef = cleaned.wixSiteId ?? site.external_ref;
  await database
    .prepare("UPDATE site_connections SET config_json = ?2 WHERE site_id = ?1")
    .bind(siteId, JSON.stringify(config))
    .run();
  if (cleaned.wixSiteId) {
    await database.prepare("UPDATE sites SET external_ref = ?2 WHERE id = ?1").bind(siteId, cleaned.wixSiteId).run();
  }
  return Response.json({ siteId, wixSiteId: externalRef, config });
}
