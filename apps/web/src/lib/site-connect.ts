/**
 * Connecting a site that already exists on Wix Headless.
 *
 * One implementation, two callers: the connect screen an owner uses, and the ops endpoint an
 * operator uses to provision the same thing. Nothing here is Wix-specific in the way it is
 * stored — a site row with a provider, and a connection holding the sealed credential — so a
 * third headless provider adds a connector, not another table.
 */
import type { D1Database } from "./d1";
import { first } from "./db";
import { markVerified, wixReadiness, type WixCredential } from "./connectors/wix-headless";
import { cleanConnectionConfig } from "./site-connection-config";
import { newSiteId, sealSecret } from "./sites";
import { requestSiteProvisioning } from "./tenant-provisioning";
import {
  parseWixCliApiKeyInput,
  saveWixCliApiKey,
  verifyWixCliApiKey,
  type WixCliApiKeySecret,
} from "./wix-cli-api-key";

/** A refusal with a code the screen can turn into one sentence. */
export class ConnectError extends Error {
  constructor(
    readonly code:
      | "url"
      | "missing"
      | "credentials"
      | "unreachable"
      | "already"
      | "taken"
      | "config"
      | "cli_missing"
      | "cli_credentials",
  ) {
    super(code);
  }
}

export type ConnectResult = {
  siteId: string;
  siteName: string;
  pages: number;
  collections: number;
  posts: number;
  liveTitle: string;
};

function normalizeUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`);
    if (!/^https?:$/.test(url.protocol)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * Prove the credential, then make the site.
 *
 * Nothing is written until Wix has answered for the project and the live site has answered too:
 * a half-connected site that cannot be read would break Today, the chat and the autopilot at
 * once, and look like our bug rather than a wrong secret.
 */
export async function connectWixSite(input: {
  database: D1Database;
  customerId: string;
  url: string;
  clientId: string;
  clientSecret: string;
  connectedBy: string | null;
  /** Non-secret identifiers for the site's app (public key, instance id, form ids...). */
  config?: unknown;
  /** The Wix site id (metaSiteId); if omitted, a readiness response site id is used when present. */
  wixSiteId?: string;
  /** The owner-created Wix CLI API key and its account id (both optional together). */
  wixCliApiKey?: string;
  wixCliAccountId?: string;
}): Promise<ConnectResult> {
  const { database, customerId } = input;
  const url = normalizeUrl(input.url);
  const clientId = input.clientId.trim();
  const clientSecret = input.clientSecret.trim();
  if (!url) throw new ConnectError("url");
  if (!clientId || !clientSecret) throw new ConnectError("missing");

  const cliKey = input.wixCliApiKey?.trim() ?? "";
  const cliAccountId = input.wixCliAccountId?.trim() ?? "";
  if (Boolean(cliKey) !== Boolean(cliAccountId)) throw new ConnectError("cli_missing");
  let cliSecret: WixCliApiKeySecret | null = null;
  if (cliKey && cliAccountId) {
    const parsed = parseWixCliApiKeyInput({ key: cliKey, accountId: cliAccountId });
    if (!parsed.ok) throw new ConnectError("cli_credentials");
    const verified = await verifyWixCliApiKey(parsed.value);
    if (!verified.ok) throw new ConnectError("cli_credentials");
    cliSecret = parsed.value;
  }

  let rawConfig = input.config;
  if (cliSecret) {
    if (rawConfig !== undefined && rawConfig !== null && (typeof rawConfig !== "object" || Array.isArray(rawConfig))) {
      throw new ConnectError("config");
    }
    rawConfig = { ...((rawConfig as Record<string, unknown> | undefined) ?? {}), accountId: cliSecret.accountId };
  }
  const cleaned = cleanConnectionConfig(rawConfig, { wixSiteId: input.wixSiteId });
  if (!cleaned.ok) throw new ConnectError("config");

  // A Wix headless client belongs to exactly one project, so its id identifies the connection:
  // the same project cannot be connected twice, by this account or another.
  const taken = await first<{ customer_id: string }>(
    database
      .prepare("SELECT s.customer_id FROM site_connections c JOIN sites s ON s.id = c.site_id WHERE c.provider = 'wix' AND c.site_ref = ?1 AND c.status != 'revoked'")
      .bind(clientId),
  );
  if (taken) throw new ConnectError(taken.customer_id === customerId ? "already" : "taken");

  const credential: WixCredential = { clientId, clientSecret, siteRef: clientId };
  let readiness: Awaited<ReturnType<typeof wixReadiness>>;
  try {
    readiness = await wixReadiness(credential, url);
  } catch (error) {
    console.error("[wix] connect refused", error);
    throw new ConnectError("credentials");
  }
  if (readiness.liveStatus === 0 || readiness.liveStatus >= 400) throw new ConnectError("unreachable");

  const name = readiness.siteName || new URL(url).host.replace(/^www\./, "");
  const id = await newSiteId(database, name);
  const now = new Date().toISOString();
  const wixSiteId = cleaned.wixSiteId ?? readiness.siteId ?? null;
  await database
    .prepare("INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, external_ref, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 'ready', 'wix', 'wix', ?6, ?5, ?5)")
    .bind(id, customerId, name, url, now, wixSiteId)
    .run();
  await database
    .prepare(
      "INSERT INTO site_connections (site_id, provider, credential, secret_sealed, site_ref, status, connected_by, connected_at, verified_at, config_json) VALUES (?1, 'wix', 'headless-client', ?2, ?3, 'active', ?4, ?5, ?5, ?6)",
    )
    .bind(id, await sealSecret(JSON.stringify({ clientId, clientSecret })), clientId, input.connectedBy, now, JSON.stringify(cleaned.config))
    .run();
  await markVerified(database, id);
  if (cliSecret) {
    await saveWixCliApiKey({
      database,
      customerId,
      key: cliSecret.key,
      accountId: cliSecret.accountId,
      connectedBy: input.connectedBy,
      ref: wixSiteId ?? id,
      preverified: true,
    });
  }
  // A connected Wix site is a ready site with a public URL: queue its CrawlSEO site step.
  await requestSiteProvisioning(database, customerId, id).catch((error) => {
    console.error("[wix] tenant provisioning hook", error instanceof Error ? error.message : error);
  });

  return {
    siteId: id,
    siteName: name,
    pages: readiness.pages,
    collections: readiness.collections.length,
    posts: readiness.posts,
    liveTitle: readiness.liveTitle,
  };
}
