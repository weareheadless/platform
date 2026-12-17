/**
 * The coordinator's tenants, read from the dashboard's own records.
 *
 * A customer "has a workspace" when at least one of its sites has both a `site_agents` row with
 * a bearer and a non-empty `sites.code_repo`; one entry is returned per such site. The workspace
 * id is the dashboard site id (one workspace per site), the branch is `main` (the coordinator's
 * default; existing records carry no branch column), and `bearerSha256` is the lowercase hex
 * SHA-256 of the owner->workspace bearer after opening the sealed `site_agents` token. Neither
 * the bearer nor any Wix secret is ever returned.
 */
import { wixConnection } from "./connectors/wix-headless";
import { first } from "./db";
import type { D1Database } from "./d1";
import { resolveAgentToken } from "./site-agent-api";
import { parseStoredConfig, type ConnectionConfig } from "./site-connection-config";

export type WorkspaceWix = {
  siteId: string;
  clientId: string;
  publicKey?: string;
  instanceId?: string;
  config: ConnectionConfig;
};

export type WorkspaceTenant = {
  customerId: string;
  workspaceId: string;
  displayName: string;
  repository: string;
  branch: string;
  siteUrl: string;
  siteId: string;
  bearerSha256: string;
  wix?: WorkspaceWix;
};

const WORKSPACE_BRANCH = "main";

type Row = {
  siteId: string;
  customerId: string;
  siteName: string | null;
  siteUrl: string;
  provider: string;
  external_ref: string | null;
  code_repo: string;
  customerName: string | null;
  legacyToken: string | null;
  token_sealed: string | null;
};

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function wixForSite(
  database: D1Database,
  siteId: string,
  externalRef: string | null,
): Promise<WorkspaceWix | null> {
  const connection = await wixConnection(database, siteId);
  if (!connection) return null;
  const row = await first<{ config_json: string | null }>(
    database.prepare("SELECT config_json FROM site_connections WHERE site_id = ?1").bind(siteId),
  );
  const stored = parseStoredConfig(row?.config_json);
  const config: ConnectionConfig = { ...stored.config };
  const publicKey = typeof config.publicKey === "string" ? config.publicKey : undefined;
  const instanceId = typeof config.instanceId === "string" ? config.instanceId : undefined;
  if ("publicKey" in config) delete config.publicKey;
  if ("instanceId" in config) delete config.instanceId;
  const siteIdValue = externalRef?.trim() || stored.wixSiteId || "";
  return {
    siteId: siteIdValue,
    clientId: connection.credential.clientId,
    ...(publicKey ? { publicKey } : {}),
    ...(instanceId ? { instanceId } : {}),
    config,
  };
}

export async function listWorkspaceTenants(database: D1Database): Promise<WorkspaceTenant[]> {
  const rows = (
    await database
      .prepare(
        `SELECT s.id AS siteId, s.customer_id AS customerId, s.name AS siteName, s.url AS siteUrl,
                s.provider, s.external_ref, s.code_repo, c.name AS customerName,
                a.token AS legacyToken, a.token_sealed
           FROM sites s
           JOIN site_agents a ON a.site_id = s.id
           JOIN customers c ON c.id = s.customer_id
          WHERE s.code_repo IS NOT NULL AND TRIM(s.code_repo) != ''
          ORDER BY c.name, c.id, s.created_at, s.id`,
      )
      .all<Row>()
  ).results;
  const tenants: WorkspaceTenant[] = [];
  for (const row of rows) {
    const bearer = await resolveAgentToken(row.token_sealed, row.legacyToken);
    if (!bearer) {
      console.error("[workspace-tenants] site agent bearer is unreadable", row.siteId);
      continue;
    }
    const wix = row.provider === "wix" ? await wixForSite(database, row.siteId, row.external_ref) : null;
    tenants.push({
      customerId: row.customerId,
      workspaceId: row.siteId,
      displayName: (row.customerName ?? "").trim() || (row.siteName ?? "").trim() || row.customerId,
      repository: row.code_repo.trim(),
      branch: WORKSPACE_BRANCH,
      siteUrl: (row.siteUrl ?? "").trim().replace(/\/$/, ""),
      siteId: row.siteId,
      bearerSha256: await sha256Hex(bearer),
      ...(wix ? { wix } : {}),
    });
  }
  return tenants;
}
