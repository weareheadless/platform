/**
 * The coordinator's tenants, read from the dashboard's own records.
 *
 * A customer "has a workspace" when at least one of its sites has both a `site_agents` row with
 * a bearer and a non-empty `sites.code_repo`; one entry is returned per such site. The workspace
 * id is `site_agents.workspace_id` (defaulting to the site id for a row that never set one: an
 * existing sandbox keeps its own id, e.g. `susimacdonald`). The branch is the site's configured
 * branch when its connection config carries one (`branch`, `frontBranch`, `defaultBranch`...),
 * otherwise `main`. `bearerSha256` is the lowercase hex SHA-256 of the owner->workspace bearer
 * after opening the sealed `site_agents` token. Neither the bearer nor any Wix secret is ever
 * returned.
 */
import { wixConnection } from "./connectors/wix-headless";
import type { D1Database } from "./d1";
import { resolveAgentToken } from "./site-agent-api";
import { parseStoredConfig, type ConnectionConfig } from "./site-connection-config";

export type WorkspaceWix = {
  siteId: string;
  clientId: string;
  appId?: string;
  publicKey?: string;
  instanceId?: string;
  config: ConnectionConfig;
};

export type WorkspaceWorker = {
  script: string;
  accountId: string;
  d1DatabaseId: string;
};

export type WorkspaceTenant = {
  customerId: string;
  workspaceId: string;
  displayName: string;
  repository: string;
  branch: string;
  siteUrl: string;
  siteId: string;
  hosting: "platform" | "wix" | "worker";
  bearerSha256: string;
  wix?: WorkspaceWix;
  worker?: WorkspaceWorker;
};

const DEFAULT_BRANCH = "main";
const BRANCH_KEYS = ["branch", "frontBranch", "front_branch", "defaultBranch", "default_branch", "repoBranch"] as const;

type Row = {
  siteId: string;
  customerId: string;
  siteName: string | null;
  siteUrl: string;
  provider: string;
  hosting: string;
  external_ref: string | null;
  code_repo: string;
  customerName: string | null;
  workspace_id: string | null;
  legacyToken: string | null;
  token_sealed: string | null;
  config_json: string | null;
};

function hostingOf(provider: string, hosting: string | null | undefined): "platform" | "wix" | "worker" {
  if (provider === "wix" && (hosting === null || hosting === undefined || hosting === "platform")) return "wix";
  if (provider === "worker" && (hosting === null || hosting === undefined || hosting === "platform")) return "worker";
  if (hosting === "platform" || hosting === "wix" || hosting === "worker") return hosting;
  return provider === "wix" ? "wix" : "platform";
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function configuredBranch(storedConfig: ConnectionConfig): string {
  for (const key of BRANCH_KEYS) {
    const value = storedConfig[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return DEFAULT_BRANCH;
}

async function wixForSite(
  database: D1Database,
  siteId: string,
  externalRef: string | null,
  storedConfig: ConnectionConfig,
  configuredWixSiteId: string | null,
): Promise<WorkspaceWix | null> {
  const connection = await wixConnection(database, siteId);
  if (!connection) return null;
  const config: ConnectionConfig = { ...storedConfig };
  const publicKey = typeof config.publicKey === "string" ? config.publicKey : undefined;
  const instanceId = typeof config.instanceId === "string" ? config.instanceId : undefined;
  const appId = typeof config.appId === "string" ? config.appId.trim() : undefined;
  if ("publicKey" in config) delete config.publicKey;
  if ("instanceId" in config) delete config.instanceId;
  delete config.appId;
  for (const key of BRANCH_KEYS) delete config[key];
  const siteIdValue = externalRef?.trim() || configuredWixSiteId || "";
  return {
    siteId: siteIdValue,
    clientId: connection.credential.clientId,
    ...(appId ? { appId } : {}),
    ...(publicKey ? { publicKey } : {}),
    ...(instanceId ? { instanceId } : {}),
    config,
  };
}

/** The non-secret worker-hosting identifiers from the site connection config, if configured. */
function workerForSite(
  hosting: "platform" | "wix" | "worker",
  storedConfig: ConnectionConfig,
): WorkspaceWorker | undefined {
  if (hosting !== "worker") return undefined;
  const pick = (...keys: string[]): string => {
    for (const key of keys) {
      const value = storedConfig[key];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
    return "";
  };
  return {
    script: pick("workerScript"),
    accountId: pick("cloudflareAccountId", "cloudflareAccountID"),
    d1DatabaseId: pick("d1DatabaseId", "d1DatabaseID"),
  };
}

export async function listWorkspaceTenants(database: D1Database): Promise<WorkspaceTenant[]> {
  const rows = (
    await database
      .prepare(
        `SELECT s.id AS siteId, s.customer_id AS customerId, s.name AS siteName, s.url AS siteUrl,
                s.provider, s.hosting, s.external_ref, s.code_repo, c.name AS customerName,
                a.workspace_id, a.token AS legacyToken, a.token_sealed,
                sc.config_json
           FROM sites s
           JOIN site_agents a ON a.site_id = s.id
           JOIN customers c ON c.id = s.customer_id
           LEFT JOIN site_connections sc ON sc.site_id = s.id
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
    const stored = parseStoredConfig(row.config_json);
    const hosting = hostingOf(row.provider, row.hosting);
    const wix =
      row.provider === "wix"
        ? await wixForSite(database, row.siteId, row.external_ref, stored.config, stored.wixSiteId)
        : null;
    const worker = workerForSite(hosting, stored.config);
    tenants.push({
      customerId: row.customerId,
      workspaceId: row.workspace_id?.trim() || row.siteId,
      displayName: (row.customerName ?? "").trim() || (row.siteName ?? "").trim() || row.customerId,
      repository: row.code_repo.trim(),
      branch: configuredBranch(stored.config),
      siteUrl: (row.siteUrl ?? "").trim().replace(/\/$/, ""),
      siteId: row.siteId,
      hosting,
      bearerSha256: await sha256Hex(bearer),
      ...(wix ? { wix } : {}),
      ...(worker ? { worker } : {}),
    });
  }
  return tenants;
}
