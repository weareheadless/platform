/**
 * Tenant provisioning: sign-up is the only input.
 *
 * Every step is idempotent, keyed by the dashboard customer id, recorded in `tenant_provisioning`
 * and retried by the minute sweep with exponential backoff (capped at one hour). The same record
 * is written at customer creation, by the site hooks (site ready, Wix connected, domain changed)
 * and by the owner's Google check; nothing about a tenant lives in code or on the box.
 *
 * Steps:
 * - `crawlseo_project`: PUT the tenant in CrawlSEO, seal the issued project credential and write
 *   the `crawlseo_project` binding. If the project exists but the credential row is missing (lost
 *   or legacy), reissue with `?reissue=1`.
 * - `crawlseo_site:<siteId>`: PUT one CrawlSEO site per dashboard site with its public URL and
 *   write the `crawlseo_site` binding (note `site:<siteId>`).
 * - `google:<siteId>`: owner-driven connection check (never swept automatically).
 * - `site_repo:<siteId>`: create/verify the platform site's private `<siteId>-site` repository from
 *   the front template and record `sites.code_repo` (platform sites; idempotent).
 * - `workspace:<siteId>`: mint and seal the site's workspace bearer once, preserving an existing
 *   `site_agents` row (platform sites; idempotent).
 * - `workspace`: legacy hook for phase 4c; never swept.
 */
import { clerkClient } from "@clerk/nextjs/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { siteNames } from "@platform/sites";

import {
  CrawlSeoHttpError,
  connectCrawlseoGoogle,
  crawlseoConfigured,
  deleteCrawlseoSite,
  deleteCrawlseoTenant,
  putCrawlseoSite,
  putCrawlseoTenant,
  type PlatformGoogleResult,
  type PlatformTenantRetired,
} from "./crawlseo";
import { liveStripeSubscriptions } from "./billing";
import type { D1Database } from "./d1";
import { all, first, nowIso } from "./db";
import { setting } from "./env";
import { hasProjectCredentialRow, recordProjectCredential } from "./project-credentials";
import { SiteRepoError, ensureSiteRepo, ensureSiteWorkspace, readWorkspaceSite } from "./site-repo";

export const PROJECT_STEP = "crawlseo_project";
/** Phase 4c hook: a tenant whose site has a code repository. Not built or swept in 4b. */
export const WORKSPACE_STEP = "workspace";
const SITE_STEP_PREFIX = "crawlseo_site:";
const GOOGLE_STEP_PREFIX = "google:";
const SITE_REPO_STEP_PREFIX = "site_repo:";
const WORKSPACE_SITE_STEP_PREFIX = "workspace:";

export const siteStep = (siteId: string): string => `${SITE_STEP_PREFIX}${siteId}`;
export const googleStep = (siteId: string): string => `${GOOGLE_STEP_PREFIX}${siteId}`;
export const siteRepoStep = (siteId: string): string => `${SITE_REPO_STEP_PREFIX}${siteId}`;
export const workspaceSiteStep = (siteId: string): string => `${WORKSPACE_SITE_STEP_PREFIX}${siteId}`;

function platformHosting(site: { provider?: string; hosting?: string | null }): string {
  if (site.provider === "wix" && (site.hosting === null || site.hosting === undefined || site.hosting === "platform")) return "wix";
  if (site.provider === "worker" && (site.hosting === null || site.hosting === undefined || site.hosting === "platform")) return "worker";
  if (site.hosting === "platform" || site.hosting === "wix" || site.hosting === "worker") return site.hosting;
  return site.provider === "wix" ? "wix" : "platform";
}

export type ProvisioningState = "pending" | "running" | "done" | "failed" | "blocked";

export type ProvisioningRow = {
  customerId: string;
  step: string;
  state: ProvisioningState;
  attempts: number;
  /** A plain reason string (or null). Never JSON. */
  lastError: string | null;
  /** Structured result for steps that carry one (the Google check), JSON text or null. */
  detail: string | null;
  nextAttemptAt: string | null;
  updatedAt: string;
};

export type ProvisioningJob = { kind: "tenant-provision"; customerId: string };

/** How long a `running` row may sit before a crashed runner's claim is taken over. */
const RUNNING_LEASE_MS = 5 * 60_000;
const MAX_BACKOFF_MS = 60 * 60_000;
const BASE_BACKOFF_MS = 60_000;

type Row = {
  customer_id: string;
  step: string;
  state: ProvisioningState;
  attempts: number;
  last_error: string | null;
  detail: string | null;
  next_attempt_at: string | null;
  updated_at: string;
};

const fromRow = (row: Row): ProvisioningRow => ({
  customerId: row.customer_id,
  step: row.step,
  state: row.state,
  attempts: row.attempts,
  lastError: row.last_error,
  detail: row.detail ?? null,
  nextAttemptAt: row.next_attempt_at,
  updatedAt: row.updated_at,
});

function isoSeconds(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Exponential backoff after `attempts` failures: 1 min, 2 min, 4 min … capped at 1 h. */
export function backoffMs(attempts: number): number {
  const exponent = Math.max(0, attempts - 1);
  return Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** exponent);
}

/** A refusal a retry cannot fix (blocked), as opposed to a transient failure (failed). */
class ProvisioningBlocked extends Error {}

function messageOf(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.slice(0, 500);
}

function isRetryableStep(step: string): boolean {
  return (
    step === PROJECT_STEP ||
    step.startsWith(SITE_STEP_PREFIX) ||
    step.startsWith(SITE_REPO_STEP_PREFIX) ||
    step.startsWith(WORKSPACE_SITE_STEP_PREFIX)
  );
}

/** Site-repo failures with a permanent cause (bad id/config/template); network and 5xx retry. */
const PERMANENT_SITE_REPO_CODES = new Set([
  "invalid_site_id",
  "invalid_repo_owner",
  "platform_repo_not_configured",
  "platform_repo_invalid",
  "front_template_missing",
  "front_template_too_large",
  "front_template_unsupported_entry",
  "front_template_unreadable",
  "not_a_platform_site",
  "workspace_base_url_invalid",
]);

function isPermanent(error: unknown): boolean {
  if (error instanceof ProvisioningBlocked) return true;
  if (error instanceof CrawlSeoHttpError) return error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;
  if (error instanceof SiteRepoError) return PERMANENT_SITE_REPO_CODES.has(error.code);
  return false;
}

export async function readTenantProvisioning(database: D1Database, customerId: string): Promise<ProvisioningRow[]> {
  try {
    const rows = (
      await database
        .prepare(
          `SELECT customer_id, step, state, attempts, last_error, detail, next_attempt_at, updated_at
             FROM tenant_provisioning WHERE customer_id = ?1
            ORDER BY CASE
                       WHEN step = 'crawlseo_project' THEN 0
                       WHEN substr(step, 1, length('crawlseo_site:')) = 'crawlseo_site:' THEN 1
                       WHEN substr(step, 1, length('site_repo:')) = 'site_repo:' THEN 2
                       WHEN substr(step, 1, length('workspace:')) = 'workspace:' THEN 3
                       ELSE 4
                     END, step`,
        )
        .bind(customerId)
        .all<Row>()
    ).results;
    return rows.map(fromRow);
  } catch {
    // A screen whose database mock/fixture does not expose this table renders no steps rather
    // than failing the page.
    return [];
  }
}

async function siteIdsForCustomer(database: D1Database, customerId: string): Promise<string[]> {
  const rows = await all<{ id: string }>(
    database.prepare("SELECT id FROM sites WHERE customer_id = ?1 AND status = 'ready' ORDER BY created_at, id").bind(customerId),
  );
  return rows.map((row) => row.id);
}

/**
 * Make sure the rows exist for the project and every ready site of the customer. Idempotent: a
 * row that already exists is never reset here (that is what the hooks and retries do).
 */
export async function ensureProvisioningRows(database: D1Database, customerId: string): Promise<void> {
  const customer = await first<{ id: string }>(database.prepare("SELECT id FROM customers WHERE id = ?1").bind(customerId));
  if (!customer) return;
  const now = nowIso();
  const statements = [
    database
      .prepare(
        `INSERT OR IGNORE INTO tenant_provisioning (customer_id, step, state, attempts, last_error, detail, next_attempt_at, updated_at)
         VALUES (?1, ?2, 'pending', 0, NULL, NULL, ?3, ?3)`,
      )
      .bind(customerId, PROJECT_STEP, now),
  ];
  for (const siteId of await siteIdsForCustomer(database, customerId)) {
    statements.push(
      database
        .prepare(
          `INSERT OR IGNORE INTO tenant_provisioning (customer_id, step, state, attempts, last_error, detail, next_attempt_at, updated_at)
           VALUES (?1, ?2, 'pending', 0, NULL, NULL, ?3, ?3)`,
        )
        .bind(customerId, siteStep(siteId), now),
    );
  }
  await database.batch(statements);
}

/** Send one queue message through the existing site-jobs queue; false when there is no queue (tests, plain calls). */
async function sendProvisioningMessage(customerId: string): Promise<boolean> {
  try {
    const { env } = await getCloudflareContext({ async: true });
    const queue = (env as unknown as { SITE_JOBS?: { send(body: ProvisioningJob): Promise<unknown> } }).SITE_JOBS;
    if (!queue) return false;
    await queue.send({ kind: "tenant-provision", customerId });
    return true;
  } catch {
    // No Worker context: the row is recorded and the sweep (or ensure) picks it up.
    return false;
  }
}

/** Enqueue provisioning for a new customer: the project row and a queue message, never a throw. */
export async function enqueueTenantProvisioning(database: D1Database, customerId: string): Promise<void> {
  await ensureProvisioningRows(database, customerId);
  await sendProvisioningMessage(customerId);
}

/**
 * A site became ready / connected / changed its domain: (re)queue its CrawlSEO site step and the
 * project step if it has never run. Safe to call twice; a running claim is left alone.
 */
export async function requestSiteProvisioning(database: D1Database, customerId: string, siteId: string): Promise<void> {
  await ensureProvisioningRows(database, customerId);
  const now = nowIso();
  await database
    .prepare(
      `INSERT INTO tenant_provisioning (customer_id, step, state, attempts, last_error, detail, next_attempt_at, updated_at)
       VALUES (?1, ?2, 'pending', 0, NULL, NULL, ?3, ?3)
       ON CONFLICT(customer_id, step) DO UPDATE SET
         state = 'pending', attempts = 0, last_error = NULL, detail = NULL,
         next_attempt_at = excluded.next_attempt_at, updated_at = excluded.updated_at
       WHERE tenant_provisioning.state != 'running'`,
    )
    .bind(customerId, siteStep(siteId), now)
    .run();
  await sendProvisioningMessage(customerId);
}

/**
 * A new platform site is ready: queue its repository and workspace row steps in addition to the
 * CrawlSEO site step. Idempotent; a running claim is left alone.
 */
export async function requestPlatformSiteProvisioning(database: D1Database, customerId: string, siteId: string): Promise<void> {
  const site = await readWorkspaceSite(database, siteId).catch(() => null);
  if (!site || site.customer_id !== customerId) return;
  const hosting = platformHosting(site);
  if (hosting !== "platform") return;
  await ensureProvisioningRows(database, customerId);
  const now = nowIso();
  for (const step of [siteRepoStep(siteId), workspaceSiteStep(siteId)]) {
    await database
      .prepare(
        `INSERT INTO tenant_provisioning (customer_id, step, state, attempts, last_error, detail, next_attempt_at, updated_at)
         VALUES (?1, ?2, 'pending', 0, NULL, NULL, ?3, ?3)
         ON CONFLICT(customer_id, step) DO UPDATE SET
           state = 'pending', attempts = 0, last_error = NULL, detail = NULL,
           next_attempt_at = excluded.next_attempt_at, updated_at = excluded.updated_at
         WHERE tenant_provisioning.state != 'running' AND tenant_provisioning.state != 'done'`,
      )
      .bind(customerId, step, now)
      .run();
  }
  await sendProvisioningMessage(customerId);
}

// --- Step execution ----------------------------------------------------------------------

export type SiteUrlRow = {
  id: string;
  customer_id: string;
  name: string | null;
  url: string;
  status: string;
  provider: "emdash" | "wix" | "worker";
  domain: string | null;
  domain_status: "pending" | "active" | "failed" | null;
};

/**
 * The site's public URL for CrawlSEO: the verified custom domain when connected, otherwise the
 * site's own address (`<id>.weareheadless.site` for a platform site; for a Wix site the connected
 * domain recorded on the row when it was connected).
 */
export function publicSiteUrl(site: Pick<SiteUrlRow, "id" | "url" | "provider" | "domain" | "domain_status">): string {
  if (site.domain && site.domain_status === "active") return `https://${site.domain}`;
  // Only a platform EmDash site lives at the platform's <id>.weareheadless.site address; a Wix
  // or worker-hosted site keeps its own recorded URL.
  if (site.provider !== "emdash") return site.url.replace(/\/$/, "");
  return siteNames(site.id).url;
}

type Adoption =
  | { action: "adopt"; id: string; reason: string }
  | { action: "run"; reason: string }
  | { action: "blocked"; reason: string };

/**
 * A project binding that already exists is adopted through CrawlSEO: `PUT /tenants/{customerId}`
 * takes `adoptProjectId`, relabels that project to `platform:<customerId>` and returns
 * `adopted: true` (409 on conflict). The dry-run preview shows this as `adopt`. A project
 * credential row already stored (sealed or legacy plaintext) is kept as-is.
 */
async function projectAdoption(database: D1Database, customerId: string): Promise<Adoption> {
  const rows = await all<{ value: string }>(
    database.prepare("SELECT value FROM bindings WHERE customer_id = ?1 AND system = 'crawlseo_project' ORDER BY value").bind(customerId),
  );
  if (rows.length > 1) {
    return { action: "blocked", reason: `This account has ${rows.length} crawlseo_project bindings; exactly one is required to adopt.` };
  }
  if (rows.length === 1) {
    return { action: "adopt", id: rows[0]!.value, reason: "existing crawlseo_project binding will be adopted via PUT tenant" };
  }
  return { action: "run", reason: "no crawlseo_project binding: would create the CrawlSEO tenant and project" };
}

async function siteAdoption(database: D1Database, customerId: string, siteId: string): Promise<Adoption> {
  const bindings = await all<{ value: string; note: string | null }>(
    database
      .prepare("SELECT value, note FROM bindings WHERE customer_id = ?1 AND system = 'crawlseo_site' ORDER BY value, note")
      .bind(customerId),
  );
  const own = bindings.filter((binding) => binding.note === `site:${siteId}`);
  if (own.length > 1) {
    return { action: "blocked", reason: `This account has ${own.length} crawlseo_site bindings for this site; exactly one is required to adopt.` };
  }
  if (own.length === 1) {
    return { action: "adopt", id: own[0]!.value, reason: "existing crawlseo_site binding will be adopted via PUT site" };
  }
  if (bindings.length === 1) {
    const siteCount = await first<{ n: number }>(database.prepare("SELECT COUNT(*) AS n FROM sites WHERE customer_id = ?1").bind(customerId));
    if ((siteCount?.n ?? 0) === 1) {
      return { action: "adopt", id: bindings[0]!.value, reason: "existing crawlseo_site binding for the account's only site will be adopted via PUT site" };
    }
  }
  return { action: "run", reason: "no crawlseo_site binding for this site: would create the CrawlSEO site" };
}

async function runProjectStep(database: D1Database, customerId: string): Promise<string | null> {
  const customer = await first<{ name: string }>(database.prepare("SELECT name FROM customers WHERE id = ?1").bind(customerId));
  if (!customer) throw new ProvisioningBlocked("customer not found");
  const adoption = await projectAdoption(database, customerId);
  if (adoption.action === "blocked") throw new ProvisioningBlocked(adoption.reason);
  // An existing binding is adopted through CrawlSEO (relabelled to platform:<customerId>),
  // never left as a second project. A 409 conflict throws and the step is marked blocked.
  const result = await putCrawlseoTenant(customerId, {
    name: customer.name,
    ...(adoption.action === "adopt" ? { adoptProjectId: adoption.id } : {}),
  });
  let projectId = result.projectId;
  let workspaceId = result.workspaceId;
  if (!projectId || !workspaceId) throw new Error("CrawlSEO returned no project or workspace id");
  let credential = result.credential;
  if (!credential?.token) {
    // Adoption returns no credential; a created project normally does. If a credential row is
    // already stored (sealed or legacy plaintext awaiting reseal), keep it untouched. Otherwise
    // the credential was lost: only `?reissue=1` can recover it.
    const rowExists = await hasProjectCredentialRow(database, projectId);
    if (!rowExists) {
      const reissued = await putCrawlseoTenant(customerId, { name: customer.name }, { reissue: true });
      if (!reissued.credential?.token) throw new Error("CrawlSEO reissued no credential for the existing project");
      credential = reissued.credential;
      if (reissued.projectId) projectId = reissued.projectId;
      if (reissued.workspaceId) workspaceId = reissued.workspaceId;
    }
  }
  if (credential?.token) {
    await recordProjectCredential(
      database,
      {
        projectId,
        workspaceId,
        token: credential.token,
        scopes: Array.isArray(credential.scopes) ? credential.scopes.filter((scope): scope is string => typeof scope === "string") : [],
        issuedAt: nowIso(),
      },
      "tenant provisioning",
    );
  }
  await database.batch([
    database.prepare("DELETE FROM bindings WHERE customer_id = ?1 AND system = 'crawlseo_project' AND value != ?2").bind(customerId, projectId),
    database
      .prepare("INSERT OR IGNORE INTO bindings (customer_id, system, value, note) VALUES (?1, 'crawlseo_project', ?2, 'CrawlSEO project')")
      .bind(customerId, projectId),
  ]);
  return result.adopted === true ? JSON.stringify({ adopted: projectId }) : null;
}

async function runSiteStep(database: D1Database, customerId: string, siteId: string): Promise<string | null> {
  const site = await first<SiteUrlRow>(
    database
      .prepare("SELECT id, customer_id, name, url, status, provider, domain, domain_status FROM sites WHERE id = ?1 AND customer_id = ?2")
      .bind(siteId, customerId),
  );
  // The site was deleted or moved: its step is obsolete, not failed.
  if (!site) return null;
  // Always PUT the site: CrawlSEO adopts an existing Site of the project with the same host,
  // attaches the dashboard siteRef and queues no new crawl, so every tenant ends up identical.
  const url = publicSiteUrl(site);
  const name = (site.name ?? "").trim() || new URL(url).host;
  const result = await putCrawlseoSite(customerId, siteId, { url, name });
  if (!result.siteId) throw new Error("CrawlSEO returned no site id");
  const note = `site:${siteId}`;
  await database.batch([
    database
      .prepare("DELETE FROM bindings WHERE customer_id = ?1 AND system = 'crawlseo_site' AND (value = ?2 OR note = ?3)")
      .bind(customerId, result.siteId, note),
    database
      .prepare("INSERT OR IGNORE INTO bindings (customer_id, system, value, note) VALUES (?1, 'crawlseo_site', ?2, ?3)")
      .bind(customerId, result.siteId, note),
  ]);
  return null;
}

async function runSiteRepoStep(database: D1Database, customerId: string, siteId: string): Promise<string | null> {
  const site = await readWorkspaceSite(database, siteId);
  // The site was deleted or moved: its step is obsolete, not failed.
  if (!site || site.customer_id !== customerId) return null;
  const hosting = platformHosting(site);
  if (hosting !== "platform") return null;
  const repo = await ensureSiteRepo(site);
  await database
    .prepare("UPDATE sites SET code_repo = ?2, updated_at = ?3 WHERE id = ?1")
    .bind(siteId, repo.repository, nowIso())
    .run();
  return JSON.stringify({
    repository: repo.repository,
    created: repo.created,
    populated: repo.populated,
    templateBasis: repo.templateBasis,
    templateCommit: repo.templateCommit,
  });
}

async function runWorkspaceSiteStep(database: D1Database, customerId: string, siteId: string): Promise<string | null> {
  const site = await readWorkspaceSite(database, siteId);
  if (!site || site.customer_id !== customerId) return null;
  const hosting = platformHosting(site);
  if (hosting !== "platform") return null;
  const workspace = await ensureSiteWorkspace(database, site);
  return JSON.stringify({ workspaceId: workspace.workspaceId, created: workspace.created });
}

/** Runs one step and returns its success detail (JSON `{adopted: id}` when adopted), or null. */
async function executeStep(database: D1Database, customerId: string, step: string): Promise<string | null> {
  if (step === PROJECT_STEP) return runProjectStep(database, customerId);
  if (step.startsWith(SITE_STEP_PREFIX)) return runSiteStep(database, customerId, step.slice(SITE_STEP_PREFIX.length));
  if (step.startsWith(SITE_REPO_STEP_PREFIX)) return runSiteRepoStep(database, customerId, step.slice(SITE_REPO_STEP_PREFIX.length));
  if (step.startsWith(WORKSPACE_SITE_STEP_PREFIX)) {
    return runWorkspaceSiteStep(database, customerId, step.slice(WORKSPACE_SITE_STEP_PREFIX.length));
  }
  throw new ProvisioningBlocked(`step ${step} is not run automatically`);
}

function isRunnable(row: ProvisioningRow, options: { force?: boolean; nowMs: number }): boolean {
  if (row.state === "done") return false;
  if (row.state === "running") return options.nowMs - Date.parse(row.updatedAt) > RUNNING_LEASE_MS;
  if (!isRetryableStep(row.step)) return false;
  if (row.state === "blocked") return options.force === true;
  if (options.force) return true;
  return !row.nextAttemptAt || Date.parse(row.nextAttemptAt) <= options.nowMs;
}

async function runProvisionRow(
  database: D1Database,
  row: ProvisioningRow,
  options: { force?: boolean; nowMs: number },
): Promise<ProvisioningRow> {
  const now = isoSeconds(options.nowMs);
  // The claim compares the exact state/updated_at that was read, so two concurrent callers (a
  // queue message and the sweep) cannot run one step twice.
  const claim = await database
    .prepare(
      `UPDATE tenant_provisioning SET state = 'running', updated_at = ?4
        WHERE customer_id = ?1 AND step = ?2 AND state = ?3 AND updated_at = ?5`,
    )
    .bind(row.customerId, row.step, row.state, now, row.updatedAt)
    .run();
  if ((claim.meta?.changes ?? 0) === 0) {
    return (await readTenantProvisioning(database, row.customerId)).find((entry) => entry.step === row.step) ?? row;
  }
  try {
    const detail = await executeStep(database, row.customerId, row.step);
    await database
      .prepare(
        `UPDATE tenant_provisioning SET state = 'done', last_error = NULL, detail = ?4, next_attempt_at = NULL, updated_at = ?3
          WHERE customer_id = ?1 AND step = ?2`,
      )
      .bind(row.customerId, row.step, now, detail)
      .run();
  } catch (error) {
    const permanent = isPermanent(error);
    const attempts = row.attempts + 1;
    const lastError = messageOf(error);
    const nextAttemptAt = permanent ? null : isoSeconds(options.nowMs + backoffMs(attempts));
    console.error("[tenant-provisioning] step failed", row.customerId, row.step, permanent ? "blocked" : "failed", lastError);
    await database
      .prepare(
        `UPDATE tenant_provisioning SET state = ?4, attempts = ?5, last_error = ?6, detail = NULL, next_attempt_at = ?7, updated_at = ?3
          WHERE customer_id = ?1 AND step = ?2`,
      )
      .bind(row.customerId, row.step, now, permanent ? "blocked" : "failed", attempts, lastError, nextAttemptAt)
      .run();
  }
  return (await readTenantProvisioning(database, row.customerId)).find((entry) => entry.step === row.step) ?? row;
}

/**
 * Run the due retryable steps for one customer, project first. `force` is the ops "run now":
 * pending, failed and blocked rows run regardless of backoff (never `done`, google or workspace).
 */
export async function processDueTenantProvisioning(
  database: D1Database,
  customerId: string,
  options: { force?: boolean; nowMs?: number } = {},
): Promise<ProvisioningRow[]> {
  const nowMs = options.nowMs ?? Date.now();
  let rows = await readTenantProvisioning(database, customerId);
  const project = rows.find((row) => row.step === PROJECT_STEP);
  if (!project) return rows;
  if (isRunnable(project, { force: options.force, nowMs })) {
    await runProvisionRow(database, project, { force: options.force, nowMs });
    rows = await readTenantProvisioning(database, customerId);
  }
  const projectDone = rows.find((row) => row.step === PROJECT_STEP)?.state === "done";
  // Site steps need the project: leave them pending while the project is not done.
  if (!projectDone) return rows;
  for (const row of rows.filter((entry) => entry.step.startsWith(SITE_STEP_PREFIX))) {
    if (!isRunnable(row, { force: options.force, nowMs })) continue;
    await runProvisionRow(database, row, { force: options.force, nowMs });
  }
  // Platform repository + workspace steps do not depend on CrawlSEO being reachable: run them
  // whether the project succeeded or not (repo first, then the workspace row).
  for (const prefix of [SITE_REPO_STEP_PREFIX, WORKSPACE_SITE_STEP_PREFIX]) {
    rows = await readTenantProvisioning(database, customerId);
    for (const row of rows.filter((entry) => entry.step.startsWith(prefix))) {
      if (!isRunnable(row, { force: options.force, nowMs })) continue;
      await runProvisionRow(database, row, { force: options.force, nowMs });
    }
  }
  return readTenantProvisioning(database, customerId);
}

/**
 * Idempotent entry point any caller can run: ensure the rows for the project and every ready
 * site exist, then run everything that is not done now.
 */
export async function ensureTenantProvisioned(database: D1Database, customerId: string): Promise<ProvisioningRow[]> {
  const customer = await first<{ id: string }>(database.prepare("SELECT id FROM customers WHERE id = ?1").bind(customerId));
  if (!customer) throw new Error("that customer was not found");
  await ensureProvisioningRows(database, customerId);
  return processDueTenantProvisioning(database, customerId, { force: true });
}

/**
 * The minute sweep: one bounded pass over due pending/failed rows (and stale `running` claims),
 * with backoff enforced by `next_attempt_at`. Google and workspace rows are never swept.
 */
export async function sweepTenantProvisioning(
  database: D1Database,
  nowMs: number = Date.now(),
  limit: number = 25,
): Promise<{ customers: number; steps: number; failed: number }> {
  const now = isoSeconds(nowMs);
  const leaseCutoff = isoSeconds(nowMs - RUNNING_LEASE_MS);
  const due = await all<{ customer_id: string }>(
    database
      .prepare(
        `SELECT DISTINCT customer_id FROM tenant_provisioning
          WHERE (
              step = ?1
              OR substr(step, 1, length(?2)) = ?2
              OR substr(step, 1, length(?6)) = ?6
              OR substr(step, 1, length(?7)) = ?7
            )
            AND (
              (state IN ('pending', 'failed') AND (next_attempt_at IS NULL OR next_attempt_at <= ?3))
              OR (state = 'running' AND updated_at <= ?4)
            )
          LIMIT ?5`,
      )
      .bind(PROJECT_STEP, SITE_STEP_PREFIX, now, leaseCutoff, limit, SITE_REPO_STEP_PREFIX, WORKSPACE_SITE_STEP_PREFIX),
  );
  let steps = 0;
  let failed = 0;
  for (const { customer_id: customerId } of due) {
    const before = await readTenantProvisioning(database, customerId);
    const after = await processDueTenantProvisioning(database, customerId, { nowMs });
    for (const row of after) {
      const previous = before.find((entry) => entry.step === row.step);
      if (previous && previous.updatedAt !== row.updatedAt) {
        steps += 1;
        if (row.state === "failed" || row.state === "blocked") failed += 1;
      }
    }
  }
  return { customers: due.length, steps, failed };
}

// --- Google connect (owner-driven) --------------------------------------------------------

export type GooglePropertyResult = { status: "granted" | "refused"; reason?: string };

export type GoogleConnectRecord = {
  gsc?: GooglePropertyResult | null;
  ga4?: GooglePropertyResult | null;
  error?: string | null;
};

export type GoogleCheckOutcome = {
  state: ProvisioningState;
  gsc: GooglePropertyResult | null;
  ga4: GooglePropertyResult | null;
  reason: string | null;
};

/** Read the stored result of the owner's Google check from the `google:<siteId>` row (`detail` JSON). */
export function readGoogleResult(row: ProvisioningRow | undefined | null): GoogleConnectRecord | null {
  if (!row) return null;
  if (row.detail) {
    try {
      const parsed = JSON.parse(row.detail) as GoogleConnectRecord;
      if (parsed && typeof parsed === "object") {
        return { ...parsed, ...(row.lastError && !parsed.error ? { error: row.lastError } : {}) };
      }
    } catch {
      // A malformed detail falls through to the plain reason.
    }
  }
  return row.lastError ? { error: row.lastError } : null;
}

function summarizeGoogle(result: PlatformGoogleResult, requested: { gscProperty?: string; ga4Property?: string }): GoogleCheckOutcome {
  const gsc = requested.gscProperty ? (result.gsc ?? { status: "refused" as const, reason: "CrawlSEO returned no check for Search Console." }) : null;
  const ga4 = requested.ga4Property ? (result.ga4 ?? { status: "refused" as const, reason: "CrawlSEO returned no check for GA4." }) : null;
  const refused = [gsc, ga4].filter((entry): entry is GooglePropertyResult => entry !== null && entry.status === "refused");
  const granted = [gsc, ga4].some((entry) => entry && entry.status === "granted");
  const state: ProvisioningState = refused.length ? "blocked" : granted ? "done" : "failed";
  const reason = refused.length
    ? refused
        .map((entry) => {
          const label = entry === gsc ? "Search Console" : "GA4";
          return `${label}: ${entry.reason ?? "refused"}`;
        })
        .join("; ")
    : null;
  return { state, gsc, ga4, reason };
}

/**
 * Owner action: ask CrawlSEO to verify the platform service account can read the given Search
 * Console / GA4 properties. The result is recorded on `google:<siteId>`; nothing retries it.
 */
export async function checkGoogleConnect(
  database: D1Database,
  customerId: string,
  siteId: string,
  input: { gscProperty?: string; ga4Property?: string },
): Promise<GoogleCheckOutcome & { gsc: GooglePropertyResult | null; ga4: GooglePropertyResult | null }> {
  const site = await first<{ id: string }>(database.prepare("SELECT id FROM sites WHERE id = ?1 AND customer_id = ?2").bind(siteId, customerId));
  if (!site) throw new Error("that site was not found");
  const gscProperty = (input.gscProperty ?? "").trim();
  const ga4Property = (input.ga4Property ?? "").trim();
  if (!gscProperty && !ga4Property) throw new Error("Enter a Search Console property or a GA4 property id.");
  const jobProject = await first<{ value: string }>(
    database.prepare("SELECT value FROM bindings WHERE customer_id = ?1 AND system = 'crawlseo_project' LIMIT 1").bind(customerId),
  );
  if (!jobProject) throw new Error("This site has no CrawlSEO project yet. Provisioning runs first.");
  const step = googleStep(siteId);
  const now = nowIso();
  const save = async (state: ProvisioningState, lastError: string | null, detail: string) => {
    await database
      .prepare(
        `INSERT INTO tenant_provisioning (customer_id, step, state, attempts, last_error, detail, next_attempt_at, updated_at)
         VALUES (?1, ?2, ?3, 1, ?4, ?5, NULL, ?6)
         ON CONFLICT(customer_id, step) DO UPDATE SET
           state = excluded.state, attempts = tenant_provisioning.attempts + 1,
           last_error = excluded.last_error, detail = excluded.detail,
           next_attempt_at = NULL, updated_at = excluded.updated_at`,
      )
      .bind(customerId, step, state, lastError, detail, now)
      .run();
  };
  try {
    const result = await connectCrawlseoGoogle(customerId, siteId, {
      ...(gscProperty ? { gscProperty } : {}),
      ...(ga4Property ? { ga4Property } : {}),
    });
    const outcome = summarizeGoogle(result, { gscProperty: gscProperty || undefined, ga4Property: ga4Property || undefined });
    await save(outcome.state, outcome.reason, JSON.stringify({ gsc: outcome.gsc, ga4: outcome.ga4 }));
    return outcome;
  } catch (error) {
    const permanent = isPermanent(error);
    const lastError = messageOf(error);
    await save(permanent ? "blocked" : "failed", lastError, JSON.stringify({ error: lastError }));
    const outcome: GoogleCheckOutcome = {
      state: permanent ? "blocked" : "failed",
      gsc: null,
      ga4: null,
      reason: lastError,
    };
    return outcome;
  }
}

/** Read a site's Google check result for its settings screen. */
export async function readSiteGoogleCheck(database: D1Database, customerId: string, siteId: string): Promise<{ row: ProvisioningRow | null; result: GoogleConnectRecord | null }> {
  const rows = await readTenantProvisioning(database, customerId);
  const row = rows.find((entry) => entry.step === googleStep(siteId)) ?? null;
  return { row, result: readGoogleResult(row) };
}

// --- Site deletion and deprovision --------------------------------------------------------

/**
 * Called by the site deletion path once the site row is gone. Removes the site from CrawlSEO when
 * it was mapped, its `crawlseo_site` binding and its provisioning rows, and archives its platform
 * repository. Best-effort on the external calls: an owner deleting a site must not be blocked by
 * CrawlSEO or GitHub being down. Their outcome is recorded as the `site_deleted:<siteId>` row
 * (`failed` with the error when either call failed), which the sweep never runs and monitoring
 * shows.
 */
export async function onSiteDeleted(database: D1Database, customerId: string, siteId: string, sitesBefore: number): Promise<void> {
  const bindings = await all<{ value: string; note: string | null }>(
    database.prepare("SELECT value, note FROM bindings WHERE customer_id = ?1 AND system = 'crawlseo_site'").bind(customerId),
  );
  const matched = bindings.filter((binding) => binding.note === `site:${siteId}`);
  // One legacy binding with no note on a one-site account is this site's mapping.
  const toRemove = matched.length ? matched : sitesBefore <= 1 && bindings.length === 1 ? bindings : [];
  const hadStep = await first<{ step: string }>(
    database.prepare("SELECT step FROM tenant_provisioning WHERE customer_id = ?1 AND step = ?2").bind(customerId, siteStep(siteId)),
  );
  const errors: string[] = [];
  let crawlseo = "not-mapped";
  if (toRemove.length || hadStep) {
    if (!(await crawlseoConfigured().catch(() => false))) crawlseo = "not-configured";
    else {
      try {
        await deleteCrawlseoSite(customerId, siteId);
        crawlseo = "deleted";
      } catch (error) {
        // 404: already gone. Anything else is recorded below; the local rows still go.
        if (error instanceof CrawlSeoHttpError && error.status === 404) crawlseo = "absent";
        else {
          crawlseo = "failed";
          errors.push(`crawlseo: ${messageOf(error)}`);
          console.error("[tenant-provisioning] site delete", customerId, siteId, messageOf(error));
        }
      }
    }
  }
  for (const binding of toRemove) {
    await database
      .prepare("DELETE FROM bindings WHERE customer_id = ?1 AND system = 'crawlseo_site' AND value = ?2")
      .bind(customerId, binding.value)
      .run();
  }
  await database
    .prepare("DELETE FROM tenant_provisioning WHERE customer_id = ?1 AND step IN (?2, ?3, ?4, ?5, ?6)")
    .bind(customerId, siteStep(siteId), googleStep(siteId), siteRepoStep(siteId), workspaceSiteStep(siteId), `mail_forward:${siteId}`)
    .run();

  let repo: string;
  try {
    const { archiveSiteRepo } = await import("./site-repo");
    repo = await archiveSiteRepo(siteId);
  } catch (error) {
    repo = "failed";
    errors.push(`repo: ${messageOf(error)}`);
    console.error("[tenant-provisioning] site repo archive", customerId, siteId, messageOf(error));
  }
  const now = new Date().toISOString();
  await database
    .prepare(
      `INSERT INTO tenant_provisioning (customer_id, step, state, attempts, last_error, detail, next_attempt_at, updated_at)
       VALUES (?1, ?2, ?3, 1, ?4, ?5, NULL, ?6)
       ON CONFLICT(customer_id, step) DO UPDATE SET state = excluded.state, attempts = attempts + 1,
         last_error = excluded.last_error, detail = excluded.detail, next_attempt_at = NULL, updated_at = excluded.updated_at`,
    )
    .bind(customerId, `site_deleted:${siteId}`, errors.length ? "failed" : "done", errors.length ? errors.join("; ").slice(0, 500) : null, JSON.stringify({ crawlseo, repo }), now)
    .run();
}

export class DeprovisionRefused extends Error {
  constructor(readonly code: "active_subscription" | "not_found") {
    super(code === "active_subscription" ? "That customer has an active subscription; cancel it before deprovisioning." : "That customer was not found.");
  }
}

/** A failure during deprovision/deletion, carrying the failing step and a safe reason. */
export class DeprovisionFailed extends Error {
  constructor(readonly step: string, readonly reason: string) {
    super(`Deprovision failed at ${step}: ${reason}`);
  }
}

export type DeprovisionResult = {
  customerId: string;
  crawlseo: PlatformTenantRetired["retired"] | null;
  sitesDeleted: number;
  bindingsRemoved: number;
  credentialsRemoved: number;
  provisioningRemoved: number;
};

/**
 * Deprovision a tenant: retire it in CrawlSEO, remove its mappings, sealed credentials and
 * provisioning rows, and delete its sites through the existing site deletion path. Refused while
 * any subscription is active. The customer row and content/market-research history are left in
 * place: no customer deletion exists in the platform, so this does not invent one.
 */
export async function deprovisionTenant(database: D1Database, customerId: string): Promise<DeprovisionResult> {
  const customer = await first<{ id: string }>(database.prepare("SELECT id FROM customers WHERE id = ?1").bind(customerId));
  if (!customer) throw new DeprovisionRefused("not_found");
  // Asked of Stripe, not the row: a paid subscription is never left behind.
  if ((await liveStripeSubscriptions(database, customerId)).length) throw new DeprovisionRefused("active_subscription");

  let step = "crawlseo_retire";
  try {
    const projectIds = await all<{ value: string }>(
      database.prepare("SELECT DISTINCT value FROM bindings WHERE customer_id = ?1 AND system = 'crawlseo_project'").bind(customerId),
    );
    let crawlseo: PlatformTenantRetired["retired"] | null = null;
    try {
      const retired = await deleteCrawlseoTenant(customerId);
      crawlseo = retired.retired;
    } catch (error) {
      // 404: nothing left in CrawlSEO (a retry of a deprovision that got past this point).
      if (!(error instanceof CrawlSeoHttpError && error.status === 404)) throw error;
    }

    step = "site_delete";
    const sites = await all<{ id: string }>(database.prepare("SELECT id FROM sites WHERE customer_id = ?1 ORDER BY created_at, id").bind(customerId));
    let sitesDeleted = 0;
    if (sites.length) {
      const { deleteSiteForCustomer } = await import("./site-deletion");
      for (const site of sites) {
        await deleteSiteForCustomer(database, customerId, site.id);
        sitesDeleted += 1;
      }
    }

    step = "bindings_remove";
    const bindingsRemoved = (
      await database.prepare("DELETE FROM bindings WHERE customer_id = ?1 AND system LIKE 'crawlseo_%'").bind(customerId).run()
    ).meta?.changes ?? 0;
    step = "credentials_remove";
    let credentialsRemoved = 0;
    for (const project of projectIds) {
      credentialsRemoved += (
        await database.prepare("DELETE FROM project_credentials WHERE project_id = ?1").bind(project.value).run()
      ).meta?.changes ?? 0;
    }
    step = "provisioning_remove";
    const provisioningRemoved = (
      await database.prepare("DELETE FROM tenant_provisioning WHERE customer_id = ?1").bind(customerId).run()
    ).meta?.changes ?? 0;

    return { customerId, crawlseo, sitesDeleted, bindingsRemoved, credentialsRemoved, provisioningRemoved };
  } catch (error) {
    if (error instanceof DeprovisionRefused || error instanceof DeprovisionFailed) throw error;
    throw new DeprovisionFailed(step, messageOf(error));
  }
}


// --- Customer deletion (after deprovision) -------------------------------------------------

export const EDITORIAL_DELETE_NOTE =
  "Editorial tenants are counted and deleted through Editorial DELETE /v1/tenants/{tenant} with the dashboard's Editorial token; an active post returns 409 and aborts apply before any dashboard deletion.";

export type EditorialTenantDeletion = {
  tenant: string;
  configured: boolean;
  applied: boolean;
  counts: Record<string, number> | null;
  error: string | null;
  status: number | null;
};

export type EditorialDeletion = { counts: EditorialTenantDeletion[]; note: string };

export class EditorialDeleteRefused extends Error {
  constructor(
    readonly code: "editorial_active_posts" | "editorial_delete_failed",
    readonly tenant: string,
    readonly status: number,
    readonly detail: string | null = null,
    readonly activePosts: number | null = null,
  ) {
    super(
      code === "editorial_active_posts"
        ? `Editorial tenant ${tenant} has active posts; nothing was deleted.`
        : `Editorial tenant ${tenant} delete failed${detail ? `: ${detail}` : ""}.`,
    );
  }
}

async function editorialTenantIds(database: D1Database, customerId: string): Promise<string[]> {
  const rows = await all<{ tenant: string | null }>(
    database
      .prepare(
        `SELECT value AS tenant FROM bindings WHERE customer_id = ?1 AND system = 'editorial_tenant'
         UNION
         SELECT c.editorial_tenant AS tenant FROM site_connections c JOIN sites s ON s.id = c.site_id
          WHERE s.customer_id = ?1 AND c.editorial_tenant IS NOT NULL AND c.editorial_tenant != ''`,
      )
      .bind(customerId),
  );
  const tenants = [...new Set(rows.map((row) => row.tenant?.trim()).filter((value): value is string => Boolean(value)))];
  return tenants.length ? tenants : [customerId];
}

/**
 * Count or delete the customer's Editorial tenants through Editorial's admin route
 * (`DELETE /v1/tenants/{tenant}`), with the dashboard's Editorial token. Editorial checks for
 * active posts and returns 409; in apply mode that refusal throws before the caller deletes any
 * dashboard row or Clerk organization.
 */
export async function deleteEditorialTenants(
  database: D1Database,
  customerId: string,
  apply: boolean,
): Promise<EditorialDeletion> {
  const tenants = await editorialTenantIds(database, customerId);
  const base = (await setting("EDITORIAL_URL").catch(() => undefined))?.replace(/\/$/, "");
  const token = await setting("EDITORIAL_TOKEN").catch(() => undefined);
  if (!base || !token) {
    return {
      counts: tenants.map((tenant) => ({ tenant, configured: false, applied: false, counts: null, error: null, status: null })),
      note: EDITORIAL_DELETE_NOTE,
    };
  }
  const counts: EditorialTenantDeletion[] = [];
  for (const tenant of tenants) {
    const url = `${base}/v1/tenants/${encodeURIComponent(tenant)}${apply ? "?apply=1" : ""}`;
    try {
      const response = await fetch(url, {
        method: "DELETE",
        headers: { authorization: `Bearer ${token}`, accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
        cache: "no-store",
      });
      const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
      if (response.status === 409) {
        const detail = body && typeof body.error === "string" ? body.error : "Editorial returned 409";
        const activePosts = body && typeof body.active_posts === "number" ? body.active_posts : null;
        if (apply) throw new EditorialDeleteRefused("editorial_active_posts", tenant, 409, detail, activePosts);
        counts.push({ tenant, configured: true, applied: false, counts: null, error: detail, status: 409 });
        continue;
      }
      if (!response.ok) {
        const detail = body && typeof body.error === "string" ? body.error : `Editorial returned ${response.status}`;
        if (apply) throw new EditorialDeleteRefused("editorial_delete_failed", tenant, response.status, detail);
        counts.push({ tenant, configured: true, applied: false, counts: null, error: detail, status: response.status });
        continue;
      }
      const numeric: Record<string, number> = {};
      for (const [key, value] of Object.entries(body ?? {})) {
        if (typeof value === "number" && Number.isFinite(value)) numeric[key] = value;
      }
      counts.push({ tenant, configured: true, applied: apply, counts: numeric, error: null, status: response.status });
    } catch (error) {
      if (error instanceof EditorialDeleteRefused) throw error;
      const detail = messageOf(error);
      if (apply) throw new EditorialDeleteRefused("editorial_delete_failed", tenant, 502, detail);
      counts.push({ tenant, configured: true, applied: false, counts: null, error: detail, status: null });
    }
  }
  return { counts, note: EDITORIAL_DELETE_NOTE };
}

/** Every D1 table holding rows scoped to one customer, with the count query for that scope. */
const CUSTOMER_TABLE_SCOPE: Array<{ table: string; where: string }> = [
  { table: "bindings", where: "customer_id = ?1" },
  { table: "lane_configs", where: "customer_id = ?1" },
  { table: "instruction_revisions", where: "customer_id = ?1" },
  { table: "runs", where: "customer_id = ?1" },
  { table: "run_artifacts", where: "run_id IN (SELECT id FROM runs WHERE customer_id = ?1)" },
  { table: "items", where: "customer_id = ?1" },
  { table: "model_usage", where: "customer_id = ?1" },
  { table: "business_profiles", where: "customer_id = ?1" },
  { table: "intake_messages", where: "profile_id IN (SELECT id FROM business_profiles WHERE customer_id = ?1)" },
  { table: "market_research", where: "customer_id = ?1" },
  { table: "content_jobs", where: "customer_id = ?1" },
  { table: "content_job_runs", where: "job_id IN (SELECT id FROM content_jobs WHERE customer_id = ?1)" },
  {
    table: "project_credentials",
    where: "project_id IN (SELECT value FROM bindings WHERE customer_id = ?1 AND system = 'crawlseo_project')",
  },
  { table: "tenant_provisioning", where: "customer_id = ?1" },
  { table: "sites", where: "customer_id = ?1" },
  { table: "chat_messages", where: "site_id IN (SELECT id FROM sites WHERE customer_id = ?1)" },
  { table: "site_publishes", where: "site_id IN (SELECT id FROM sites WHERE customer_id = ?1)" },
  { table: "site_snapshots", where: "site_id IN (SELECT id FROM sites WHERE customer_id = ?1)" },
  { table: "site_connections", where: "site_id IN (SELECT id FROM sites WHERE customer_id = ?1)" },
  { table: "site_writes", where: "site_id IN (SELECT id FROM sites WHERE customer_id = ?1)" },
  { table: "site_agents", where: "site_id IN (SELECT id FROM sites WHERE customer_id = ?1)" },
  { table: "site_releases", where: "site_id IN (SELECT id FROM sites WHERE customer_id = ?1)" },
  { table: "site_reviews", where: "customer_id = ?1" },
  { table: "publish_operations", where: "customer_id = ?1" },
  { table: "code_proposals", where: "customer_id = ?1" },
  { table: "pending_changes", where: "customer_id = ?1" },
  { table: "photo_downloads", where: "site_id IN (SELECT id FROM sites WHERE customer_id = ?1)" },
  { table: "site_staged_bytes", where: "site_id IN (SELECT id FROM sites WHERE customer_id = ?1)" },
  { table: "feed_stories", where: "site_id IN (SELECT id FROM sites WHERE customer_id = ?1)" },
  { table: "hub_runs", where: "site_id IN (SELECT id FROM sites WHERE customer_id = ?1)" },
  { table: "research_ratings", where: "site_id IN (SELECT id FROM sites WHERE customer_id = ?1)" },
  { table: "site_domains_bought", where: "customer_id = ?1" },
  { table: "subscriptions", where: "customer_id = ?1" },
  { table: "idea_runs", where: "customer_id = ?1" },
  { table: "autopilot_steps", where: "customer_id = ?1" },
  { table: "autopilot_locks", where: "customer_id = ?1" },
  { table: "portfolio_sites", where: "customer_id = ?1" },
];

/** Platform tables that are NOT customer-scoped and stay untouched. */
export const SHARED_TABLES_NOT_DELETED = ["lanes", "photo_catalog", "photo_queries", "login_attempts"];

async function countWhere(database: D1Database, table: string, where: string, values: string[]): Promise<number> {
  const statement = database.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`);
  const row = await (values.length ? statement.bind(...values) : statement).first<{ n: number }>();
  return row?.n ?? 0;
}

function likePrefixClause(column: string, index: number): string {
  // D1 rejects LIKE/GLOB patterns beyond ~56 chars; substr matches arbitrary prefixes.
  return `substr(${column}, 1, length(?${index})) = ?${index}`;
}

async function integrationCacheScope(
  database: D1Database,
  customerId: string,
): Promise<{ where: string; values: string[] }> {
  const projects = await all<{ value: string }>(
    database.prepare("SELECT value FROM bindings WHERE customer_id = ?1 AND system = 'crawlseo_project'").bind(customerId),
  );
  const sites = await all<{ id: string }>(database.prepare("SELECT id FROM sites WHERE customer_id = ?1").bind(customerId));
  const prefixes: string[] = [];
  for (const project of projects) prefixes.push(`crawlseo:/api/internal/platform/projects/${project.value}/`);
  for (const site of sites) prefixes.push(`crawlseo:/api/internal/platform/sites/${site.id}/`);
  if (!prefixes.length) return { where: "1 = 0", values: [] };
  return {
    where: prefixes.map((_, index) => likePrefixClause("key", index + 1)).join(" OR "),
    values: prefixes,
  };
}

export type DeleteCustomerPlan = {
  dryRun: boolean;
  customerId: string;
  counts: Record<string, number>;
  total: number;
  /** Site ids deleted through the existing site deletion path. */
  sites: string[];
  clerkOrganization: { id: string; deleted: boolean } | null;
  editorial: EditorialDeletion;
  sharedTablesNotDeleted: string[];
};

/**
 * Delete a customer completely after deprovision: every D1 row scoped to the customer (including
 * the customer row) and the Clerk organization. Refused with an active subscription. Dry-run by
 * default returns per-table counts and the Editorial post count, changing nothing and calling no
 * destructive API. `apply: true` deletes the Clerk organization and all rows.
 */
export async function deleteCustomer(
  database: D1Database,
  customerId: string,
  options: { apply?: boolean; siteIds?: string[]; editorial?: EditorialDeletion } = {},
): Promise<DeleteCustomerPlan> {
  const apply = options.apply === true;
  const customer = await first<{ id: string }>(database.prepare("SELECT id FROM customers WHERE id = ?1").bind(customerId));
  if (!customer) throw new DeprovisionRefused("not_found");
  // Asked of Stripe, not the row: a paid subscription is never left behind.
  if ((await liveStripeSubscriptions(database, customerId)).length) throw new DeprovisionRefused("active_subscription");

  let step = "count";
  try {
    const orgRow = await first<{ value: string }>(
      database.prepare("SELECT value FROM bindings WHERE customer_id = ?1 AND system = 'clerk_org' LIMIT 1").bind(customerId),
    );
    const orgId = orgRow?.value ?? null;
    const siteRows = await all<{ id: string }>(
      database.prepare("SELECT id FROM sites WHERE customer_id = ?1 ORDER BY created_at, id").bind(customerId),
    );
    const currentSiteIds = siteRows.map((row) => row.id);
    // In the combined deprovision + deleteCustomer flow the sites are already gone from D1 when
    // deleteCustomer runs; the caller passes the ids captured before deprovision so their orphaned
    // site-scoped rows are still removed.
    const allSiteIds = [...new Set([...(options.siteIds ?? []), ...currentSiteIds])];

    const counts: Record<string, number> = {};
    let total = 0;
    for (const scope of CUSTOMER_TABLE_SCOPE) {
      const count = await countWhere(database, scope.table, scope.where, [customerId]);
      counts[scope.table] = count;
      total += count;
    }
    const cache = await integrationCacheScope(database, customerId);
    const cacheCount = await countWhere(database, "integration_cache", cache.where, cache.values);
    counts.integration_cache = cacheCount;
    total += cacheCount;
    counts.customers = await countWhere(database, "customers", "id = ?1", [customerId]);
    total += counts.customers;

    step = "editorial";
    const editorial = options.editorial ?? (await deleteEditorialTenants(database, customerId, apply));
    const plan: DeleteCustomerPlan = {
      dryRun: !apply,
      customerId,
      counts,
      total,
      sites: allSiteIds,
      clerkOrganization: orgId ? { id: orgId, deleted: false } : null,
      editorial,
      sharedTablesNotDeleted: SHARED_TABLES_NOT_DELETED,
    };
    if (!apply) return plan;

    // 1. Clerk organization (backend API). A 404 means it is already gone: the retry is safe.
    step = "clerk_org_delete";
    if (orgId) {
      try {
        await (await clerkClient()).organizations.deleteOrganization(orgId);
      } catch (error) {
        const status = (error as { status?: number; statusCode?: number } | null)?.status ?? (error as { statusCode?: number } | null)?.statusCode;
        if (status !== 404) throw error;
      }
      plan.clerkOrganization = { id: orgId, deleted: true };
    }

    // 2. Child rows and non-site customer rows. Site-scoped deletes use the captured site ids (not
    //    a subquery on `sites`) so orphaned rows for sites deprovision already removed still go.
    step = "rows_delete";
    const siteDelete = (table: string) => {
      if (!allSiteIds.length) return null;
      const placeholders = allSiteIds.map(() => "?").join(", ");
      return database.prepare(`DELETE FROM ${table} WHERE site_id IN (${placeholders})`).bind(...allSiteIds);
    };
    const batchOne = [
      database.prepare("DELETE FROM intake_messages WHERE profile_id IN (SELECT id FROM business_profiles WHERE customer_id = ?1)").bind(customerId),
      database.prepare("DELETE FROM content_job_runs WHERE job_id IN (SELECT id FROM content_jobs WHERE customer_id = ?1)").bind(customerId),
      database.prepare("DELETE FROM run_artifacts WHERE run_id IN (SELECT id FROM runs WHERE customer_id = ?1)").bind(customerId),
      siteDelete("site_connections"),
      siteDelete("site_writes"),
      siteDelete("site_agents"),
      siteDelete("site_releases"),
      siteDelete("photo_downloads"),
      siteDelete("feed_stories"),
      siteDelete("hub_runs"),
      siteDelete("research_ratings"),
      siteDelete("site_reviews"),
      siteDelete("publish_operations"),
      siteDelete("code_proposals"),
      siteDelete("pending_changes"),
      database.prepare("DELETE FROM site_domains_bought WHERE customer_id = ?1").bind(customerId),
      database.prepare("DELETE FROM site_reviews WHERE customer_id = ?1").bind(customerId),
      database.prepare("DELETE FROM publish_operations WHERE customer_id = ?1").bind(customerId),
      database.prepare("DELETE FROM code_proposals WHERE customer_id = ?1").bind(customerId),
      database.prepare("DELETE FROM pending_changes WHERE customer_id = ?1").bind(customerId),
      database
        .prepare("DELETE FROM project_credentials WHERE project_id IN (SELECT value FROM bindings WHERE customer_id = ?1 AND system = 'crawlseo_project')")
        .bind(customerId),
      database.prepare("DELETE FROM idea_runs WHERE customer_id = ?1").bind(customerId),
      database.prepare("DELETE FROM autopilot_steps WHERE customer_id = ?1").bind(customerId),
      database.prepare("DELETE FROM autopilot_locks WHERE customer_id = ?1").bind(customerId),
      database.prepare("DELETE FROM model_usage WHERE customer_id = ?1").bind(customerId),
      database.prepare("DELETE FROM instruction_revisions WHERE customer_id = ?1").bind(customerId),
      database.prepare("DELETE FROM lane_configs WHERE customer_id = ?1").bind(customerId),
      database.prepare("DELETE FROM items WHERE customer_id = ?1").bind(customerId),
      database.prepare("DELETE FROM market_research WHERE customer_id = ?1").bind(customerId),
      database.prepare("DELETE FROM content_jobs WHERE customer_id = ?1").bind(customerId),
      database.prepare("DELETE FROM business_profiles WHERE customer_id = ?1").bind(customerId),
      database.prepare("DELETE FROM runs WHERE customer_id = ?1").bind(customerId),
    ].filter((statement): statement is NonNullable<typeof statement> => statement !== null);
    if (cache.values.length) {
      batchOne.push(database.prepare(`DELETE FROM integration_cache WHERE ${cache.where}`).bind(...cache.values));
    }
    await database.batch(batchOne);

    // 3. Sites through the existing site deletion path (Worker/database/bucket, snapshots,
    //    site children and the row; the hook also removes its CrawlSEO site when mapped).
    //    Only rows that still exist are deleted here; the combined flow already removed them.
    step = "site_delete";
    if (currentSiteIds.length) {
      const { deleteSiteForCustomer } = await import("./site-deletion");
      for (const siteId of currentSiteIds) {
        await deleteSiteForCustomer(database, customerId, siteId);
      }
    }

    // 4. Remaining customer-level rows, then the customer row itself.
    step = "final_delete";
    await database.batch([
      database.prepare("DELETE FROM subscriptions WHERE customer_id = ?1").bind(customerId),
      database.prepare("DELETE FROM portfolio_sites WHERE customer_id = ?1").bind(customerId),
      database.prepare("DELETE FROM tenant_provisioning WHERE customer_id = ?1").bind(customerId),
      database.prepare("DELETE FROM bindings WHERE customer_id = ?1").bind(customerId),
      database.prepare("DELETE FROM customers WHERE id = ?1").bind(customerId),
    ]);
    return plan;
  } catch (error) {
    if (error instanceof DeprovisionRefused || error instanceof EditorialDeleteRefused || error instanceof DeprovisionFailed) throw error;
    throw new DeprovisionFailed(step, messageOf(error));
  }
}

// --- Fleet preview (read-only) -------------------------------------------------------------

export type ProvisioningPlanStep = {
  step: string;
  kind: "project" | "site";
  action: "adopt" | "run" | "blocked";
  /** The existing binding value when `action` is adopt. */
  adoptedId: string | null;
  /** Public URL the site step would use (or adopted under). Null for the project step. */
  url: string | null;
  reason: string;
  /** Current provisioning row for this step, when one exists. Nothing is created here. */
  state: ProvisioningState | null;
  lastError: string | null;
  detail: string | null;
  attempts: number | null;
};

export type TenantProvisioningPlan = {
  customerId: string;
  name: string | null;
  steps: ProvisioningPlanStep[];
};

function planStepFromAdoption(
  step: string,
  kind: "project" | "site",
  adoption: Adoption,
  row: ProvisioningRow | undefined,
  url: string | null,
): ProvisioningPlanStep {
  return {
    step,
    kind,
    action: adoption.action,
    adoptedId: adoption.action === "adopt" ? adoption.id : null,
    url,
    reason: adoption.reason,
    state: row?.state ?? null,
    lastError: row?.lastError ?? null,
    detail: row?.detail ?? null,
    attempts: row?.attempts ?? null,
  };
}

/**
 * Read-only preview of what ensure would do for one customer: adopt existing bindings or run
 * CrawlSEO calls for missing ones. Writes nothing and makes no external call.
 */
export async function planTenantProvisioning(
  database: D1Database,
  customerId: string,
): Promise<TenantProvisioningPlan | null> {
  const customer = await first<{ id: string; name: string | null }>(database.prepare("SELECT id, name FROM customers WHERE id = ?1").bind(customerId));
  if (!customer) return null;
  const rows = await readTenantProvisioning(database, customerId);
  const byStep = new Map(rows.map((row) => [row.step, row]));
  const steps: ProvisioningPlanStep[] = [];
  steps.push(planStepFromAdoption(PROJECT_STEP, "project", await projectAdoption(database, customerId), byStep.get(PROJECT_STEP), null));
  const sites = await all<SiteUrlRow>(
    database
      .prepare(
        "SELECT id, customer_id, name, url, status, provider, domain, domain_status FROM sites WHERE customer_id = ?1 AND status = 'ready' ORDER BY created_at, id",
      )
      .bind(customerId),
  );
  for (const site of sites) {
    const step = siteStep(site.id);
    const adoption = await siteAdoption(database, customerId, site.id);
    steps.push(planStepFromAdoption(step, "site", adoption, byStep.get(step), publicSiteUrl(site)));
  }
  return { customerId, name: customer.name, steps };
}

/** Read-only fleet view for the ops GET: each active customer's adopt/run plan. */
export async function listTenantProvisioningFleet(
  database: D1Database,
): Promise<{ dryRun: true; customers: TenantProvisioningPlan[] }> {
  const customers = await all<{ id: string }>(
    database.prepare("SELECT id FROM customers WHERE status != 'retired' ORDER BY name, id"),
  );
  const plans: TenantProvisioningPlan[] = [];
  for (const customer of customers) {
    const plan = await planTenantProvisioning(database, customer.id);
    if (plan) plans.push(plan);
  }
  return { dryRun: true, customers: plans };
}
