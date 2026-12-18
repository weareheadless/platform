/**
 * Operator only: register an existing worker-hosted site for a customer.
 *
 *   POST /api/ops/site-register-worker   Authorization: Bearer <OPS_TOKEN>
 *   {
 *     "customerId": "…",
 *     "siteId": "alaguillotine",
 *     "name": "Alaguillotine",                      // optional; defaults to the site id
 *     "url": "https://alaguillotine.com",
 *     "domain": "alaguillotine.com",                // optional primary domain
 *     "domains": ["alaguillotine.com", "fuckyouelon.net"], // optional; merged with url/domain
 *     "codeRepo": "weareheadless/alaguillotine",
 *     "workerScript": "alaguillotine",
 *     "cloudflareAccountId": "<32 hex>",
 *     "d1DatabaseId": "<uuid>",
 *     "branch": "main",                             // optional
 *     "dryRun": true                                // optional; validate and report only
 *   }
 *
 * The site already exists on Cloudflare (its own Worker, D1 and cron triggers). This route does
 * not provision, deploy or call Cloudflare or GitHub: it writes the dashboard rows the rest of the
 * platform reads — a `sites` row with hosting `worker`, its domain(s) and repository, an active
 * `site_connections` row carrying the non-secret worker/D1 identifiers, and the sealed workspace
 * row (`site_agents`) when it is missing. Repeating the same call is idempotent; a site id owned
 * by another customer or another hosting/connector is refused, never overwritten.
 */
import { same } from "@/lib/autopilot-lane";
import { db, first, nowIso } from "@/lib/db";
import { requireSetting } from "@/lib/env";
import { ensureSiteWorkspace, readWorkspaceSite } from "@/lib/site-repo";
import { readSiteAgent } from "@/lib/site-agent-api";

const SITE_ID = /^[a-z0-9][a-z0-9-]{1,40}[a-z0-9]$/;
const REPO = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const WORKER_SCRIPT = /^[A-Za-z0-9_-]{1,64}$/;
const CLOUDFLARE_ACCOUNT = /^[0-9a-f]{32}$/i;
const D1_DATABASE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const ALLOWED_FIELDS = new Set([
  "customerId",
  "siteId",
  "name",
  "url",
  "domain",
  "domains",
  "codeRepo",
  "workerScript",
  "cloudflareAccountId",
  "d1DatabaseId",
  "branch",
  "dryRun",
]);

type SiteRow = {
  id: string;
  customer_id: string;
  name: string | null;
  provider: string;
  hosting: string | null;
  domain: string | null;
  domain_id: string | null;
  code_repo: string | null;
};

type ConnectionRow = {
  site_id: string;
  provider: string;
  site_ref: string;
  status: string;
  config_json: string | null;
};

function failure(status: number, error: string): Response {
  return Response.json({ error }, { status, headers: { "cache-control": "no-store" } });
}

/** A bare public hostname in lowercase, or null when it is not one. */
function cleanHostname(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim().toLowerCase().replace(/\.$/, "");
  if (!text || text.length > 253 || !text.includes(".")) return null;
  const labels = text.split(".");
  if (labels.some((label) => !HOST_LABEL.test(label))) return null;
  return text;
}

function cleanSiteUrl(raw: unknown): { url: string; host: string } | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (!text || text.length > 500) return null;
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
  if (parsed.port && parsed.port !== "443") return null;
  if (parsed.search || parsed.hash) return null;
  if (parsed.pathname !== "" && parsed.pathname !== "/") return null;
  const host = cleanHostname(parsed.hostname);
  if (!host) return null;
  return { url: `https://${host}`, host };
}

async function readConnection(database: Awaited<ReturnType<typeof db>>, siteId: string): Promise<ConnectionRow | null> {
  return first<ConnectionRow>(
    database
      .prepare("SELECT site_id, provider, site_ref, status, config_json FROM site_connections WHERE site_id = ?1")
      .bind(siteId),
  );
}

export async function POST(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!token || !same(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return failure(400, "invalid_json");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return failure(400, "invalid_request");
  const body = raw as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    if (!ALLOWED_FIELDS.has(key)) return failure(400, "unexpected_field");
  }

  const dryRun = body.dryRun === true || body.dryRun === "1";
  const customerId = typeof body.customerId === "string" ? body.customerId.trim() : "";
  if (!customerId || customerId.length > 128) return failure(400, "customerId_required");
  const siteId = typeof body.siteId === "string" ? body.siteId.trim() : "";
  if (!SITE_ID.test(siteId)) return failure(400, "invalid_site_id");
  const url = cleanSiteUrl(body.url);
  if (!url) return failure(400, "invalid_url");
  const codeRepo = typeof body.codeRepo === "string" ? body.codeRepo.trim() : "";
  if (!REPO.test(codeRepo) || codeRepo.length > 200 || codeRepo.toLowerCase().endsWith(".git")) {
    return failure(400, "invalid_code_repo");
  }
  const workerScript = typeof body.workerScript === "string" ? body.workerScript.trim() : "";
  if (!WORKER_SCRIPT.test(workerScript)) return failure(400, "invalid_worker_script");
  const cloudflareAccountId = typeof body.cloudflareAccountId === "string" ? body.cloudflareAccountId.trim() : "";
  if (!CLOUDFLARE_ACCOUNT.test(cloudflareAccountId)) return failure(400, "invalid_cloudflare_account_id");
  const d1DatabaseId = typeof body.d1DatabaseId === "string" ? body.d1DatabaseId.trim() : "";
  if (!D1_DATABASE.test(d1DatabaseId)) return failure(400, "invalid_d1_database_id");

  let requestedDomain: string | null = null;
  if (body.domain !== undefined) {
    requestedDomain = cleanHostname(body.domain);
    if (!requestedDomain) return failure(400, "invalid_domain");
  }
  let requestedDomains: string[] = [];
  if (body.domains !== undefined) {
    if (!Array.isArray(body.domains) || body.domains.length > 20) return failure(400, "invalid_domains");
    for (const item of body.domains) {
      const host = cleanHostname(item);
      if (!host) return failure(400, "invalid_domains");
      requestedDomains.push(host);
    }
  }
  const primaryDomain = requestedDomain ?? requestedDomains[0] ?? url.host;
  const domains: string[] = [];
  for (const host of [primaryDomain, url.host, ...requestedDomains]) {
    if (!domains.includes(host)) domains.push(host);
  }
  let name: string | null = null;
  if (body.name !== undefined) {
    if (typeof body.name !== "string") return failure(400, "invalid_name");
    const trimmed = body.name.trim();
    if (!trimmed || trimmed.length > 200) return failure(400, "invalid_name");
    name = trimmed;
  }
  let branch: string | null = null;
  if (body.branch !== undefined) {
    if (typeof body.branch !== "string") return failure(400, "invalid_branch");
    const trimmed = body.branch.trim();
    if (!BRANCH.test(trimmed) || trimmed.includes("..") || trimmed.includes("//")) {
      return failure(400, "invalid_branch");
    }
    branch = trimmed;
  }

  const database = await db();
  const customer = await first<{ id: string }>(database.prepare("SELECT id FROM customers WHERE id = ?1").bind(customerId));
  if (!customer) return failure(404, "no_such_customer");

  const existingSite = await first<SiteRow>(
    database
      .prepare(
        "SELECT id, customer_id, name, provider, hosting, domain, domain_id, code_repo FROM sites WHERE id = ?1",
      )
      .bind(siteId),
  );
  if (existingSite) {
    if (existingSite.customer_id !== customerId) return failure(409, "site_conflict");
    if (existingSite.hosting !== "worker") return failure(409, "site_conflict");
  }
  const existingConnection = await readConnection(database, siteId);
  if (existingConnection && existingConnection.provider !== "worker") return failure(409, "connection_conflict");
  const takenByAnother = await first<{ site_id: string }>(
    database
      .prepare(
        "SELECT c.site_id FROM site_connections c WHERE c.provider = 'worker' AND c.site_ref = ?1 AND c.site_id != ?2 AND c.status != 'revoked' LIMIT 1",
      )
      .bind(workerScript, siteId),
  );
  if (takenByAnother) return failure(409, "worker_already_registered");

  let existingBranch: string | null = null;
  if (existingConnection?.config_json) {
    try {
      const parsed = JSON.parse(existingConnection.config_json) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const value = (parsed as Record<string, unknown>).branch;
        if (typeof value === "string" && value.trim()) existingBranch = value.trim();
      }
    } catch {
      existingBranch = null;
    }
  }
  const effectiveBranch = branch ?? existingBranch ?? "main";
  const effectiveName = name ?? existingSite?.name ?? siteId;
  const existingAgent = await readSiteAgent(database, siteId).catch(() => null);

  if (dryRun) {
    return Response.json(
      {
        dryRun: true,
        customerId,
        siteId,
        name: effectiveName,
        url: url.url,
        domain: primaryDomain,
        domains,
        codeRepo,
        hosting: "worker",
        branch: effectiveBranch,
        worker: { script: workerScript, accountId: cloudflareAccountId, d1DatabaseId },
        siteExists: Boolean(existingSite),
        connectionExists: Boolean(existingConnection),
        workspaceConfigured: Boolean(existingAgent),
        action: existingSite ? "update" : "create",
      },
      { headers: { "cache-control": "no-store" } },
    );
  }

  const now = nowIso();
  const domainId = existingSite && existingSite.domain === primaryDomain ? existingSite.domain_id : null;
  if (existingSite) {
    await database
      .prepare(
        `UPDATE sites
            SET name = ?2, url = ?3, status = 'ready', step = NULL, error = NULL,
                provider = 'worker', hosting = 'worker',
                domain = ?4, domain_id = ?5, domain_status = 'active',
                code_repo = ?6, updated_at = ?7
          WHERE id = ?1`,
      )
      .bind(siteId, effectiveName, url.url, primaryDomain, domainId, codeRepo, now)
      .run();
  } else {
    await database
      .prepare(
        `INSERT INTO sites
           (id, customer_id, name, url, status, step, error, provider, hosting,
            domain, domain_id, domain_status, code_repo, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, 'ready', NULL, NULL, 'worker', 'worker',
                 ?5, NULL, 'active', ?6, ?7, ?7)`,
      )
      .bind(siteId, customerId, effectiveName, url.url, primaryDomain, codeRepo, now)
      .run();
  }

  const config = JSON.stringify({
    workerScript,
    cloudflareAccountId,
    d1DatabaseId,
    domains,
    branch: effectiveBranch,
  });
  if (existingConnection) {
    await database
      .prepare(
        `UPDATE site_connections
            SET provider = 'worker', credential = 'none', secret_sealed = '', site_ref = ?2,
                status = 'active', connected_by = COALESCE(connected_by, 'ops'),
                verified_at = ?3, last_error = NULL, last_error_at = NULL, config_json = ?4
          WHERE site_id = ?1`,
      )
      .bind(siteId, workerScript, now, config)
      .run();
  } else {
    await database
      .prepare(
        `INSERT INTO site_connections
           (site_id, provider, credential, secret_sealed, site_ref, status, connected_by,
            connected_at, verified_at, last_error, last_error_at, config_json)
         VALUES (?1, 'worker', 'none', '', ?2, 'active', 'ops', ?3, ?3, NULL, NULL, ?4)`,
      )
      .bind(siteId, workerScript, now, config)
      .run();
  }

  let workspace: { workspaceId: string; created: boolean; baseUrl: string };
  try {
    const site = await readWorkspaceSite(database, siteId);
    if (!site) throw new Error("the site row was not readable after registration");
    workspace = await ensureSiteWorkspace(database, site);
  } catch (error) {
    console.error(
      "[site-register-worker] workspace registration",
      error instanceof Error ? error.message : "failed",
    );
    return failure(500, "workspace_registration_failed");
  }

  return Response.json(
    {
      dryRun: false,
      customerId,
      siteId,
      name: effectiveName,
      url: url.url,
      domain: primaryDomain,
      domains,
      codeRepo,
      hosting: "worker",
      branch: effectiveBranch,
      worker: { script: workerScript, accountId: cloudflareAccountId, d1DatabaseId },
      connection: { provider: "worker", siteRef: workerScript, status: "active", created: !existingConnection },
      workspace: { workspaceId: workspace.workspaceId, created: workspace.created, baseUrl: workspace.baseUrl },
      siteCreated: !existingSite,
    },
    { headers: { "cache-control": "no-store" } },
  );
}
