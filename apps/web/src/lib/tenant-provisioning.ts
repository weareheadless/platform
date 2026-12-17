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
 * - `workspace`: hook for phase 4c; never swept.
 */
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
import type { D1Database } from "./d1";
import { all, first, nowIso } from "./db";
import { readProjectCredential, recordProjectCredential } from "./project-credentials";

export const PROJECT_STEP = "crawlseo_project";
/** Phase 4c hook: a tenant whose site has a code repository. Not built or swept in 4b. */
export const WORKSPACE_STEP = "workspace";
const SITE_STEP_PREFIX = "crawlseo_site:";
const GOOGLE_STEP_PREFIX = "google:";

export const siteStep = (siteId: string): string => `${SITE_STEP_PREFIX}${siteId}`;
export const googleStep = (siteId: string): string => `${GOOGLE_STEP_PREFIX}${siteId}`;

export type ProvisioningState = "pending" | "running" | "done" | "failed" | "blocked";

export type ProvisioningRow = {
  customerId: string;
  step: string;
  state: ProvisioningState;
  attempts: number;
  lastError: string | null;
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
  next_attempt_at: string | null;
  updated_at: string;
};

const fromRow = (row: Row): ProvisioningRow => ({
  customerId: row.customer_id,
  step: row.step,
  state: row.state,
  attempts: row.attempts,
  lastError: row.last_error,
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
  return step === PROJECT_STEP || step.startsWith(SITE_STEP_PREFIX);
}

function isPermanent(error: unknown): boolean {
  if (error instanceof ProvisioningBlocked) return true;
  if (error instanceof CrawlSeoHttpError) return error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;
  return false;
}

export async function readTenantProvisioning(database: D1Database, customerId: string): Promise<ProvisioningRow[]> {
  try {
    const rows = (
      await database
        .prepare(
          `SELECT customer_id, step, state, attempts, last_error, next_attempt_at, updated_at
             FROM tenant_provisioning WHERE customer_id = ?1
            ORDER BY CASE step
                       WHEN 'crawlseo_project' THEN 0
                       WHEN 'crawlseo_site' THEN 1
                       ELSE 2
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
        `INSERT OR IGNORE INTO tenant_provisioning (customer_id, step, state, attempts, last_error, next_attempt_at, updated_at)
         VALUES (?1, ?2, 'pending', 0, NULL, ?3, ?3)`,
      )
      .bind(customerId, PROJECT_STEP, now),
  ];
  for (const siteId of await siteIdsForCustomer(database, customerId)) {
    statements.push(
      database
        .prepare(
          `INSERT OR IGNORE INTO tenant_provisioning (customer_id, step, state, attempts, last_error, next_attempt_at, updated_at)
           VALUES (?1, ?2, 'pending', 0, NULL, ?3, ?3)`,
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
      `INSERT INTO tenant_provisioning (customer_id, step, state, attempts, last_error, next_attempt_at, updated_at)
       VALUES (?1, ?2, 'pending', 0, NULL, ?3, ?3)
       ON CONFLICT(customer_id, step) DO UPDATE SET
         state = 'pending', attempts = 0, last_error = NULL,
         next_attempt_at = excluded.next_attempt_at, updated_at = excluded.updated_at
       WHERE tenant_provisioning.state != 'running'`,
    )
    .bind(customerId, siteStep(siteId), now)
    .run();
  await sendProvisioningMessage(customerId);
}

// --- Step execution ----------------------------------------------------------------------

export type SiteUrlRow = {
  id: string;
  customer_id: string;
  name: string | null;
  url: string;
  status: string;
  provider: "emdash" | "wix";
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
  if (site.provider === "wix") return site.url.replace(/\/$/, "");
  return siteNames(site.id).url;
}

async function runProjectStep(database: D1Database, customerId: string): Promise<void> {
  const customer = await first<{ name: string }>(database.prepare("SELECT name FROM customers WHERE id = ?1").bind(customerId));
  if (!customer) throw new ProvisioningBlocked("customer not found");
  const result = await putCrawlseoTenant(customerId, { name: customer.name });
  let projectId = result.projectId;
  let workspaceId = result.workspaceId;
  if (!projectId || !workspaceId) throw new Error("CrawlSEO returned no project or workspace id");
  let credential = result.credential;
  if (!credential?.token) {
    // The project exists (idempotent PUT) but we have no credential row: lost or legacy. Only a
    // reissue can recover it, and CrawlSEO returns it only with `?reissue=1`.
    const existing = await readProjectCredential(database, projectId).catch(() => null);
    if (!existing) {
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
}

async function runSiteStep(database: D1Database, customerId: string, siteId: string): Promise<void> {
  const site = await first<SiteUrlRow>(
    database
      .prepare("SELECT id, customer_id, name, url, status, provider, domain, domain_status FROM sites WHERE id = ?1 AND customer_id = ?2")
      .bind(siteId, customerId),
  );
  // The site was deleted or moved: its step is obsolete, not failed.
  if (!site) return;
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
}

async function executeStep(database: D1Database, customerId: string, step: string): Promise<void> {
  if (step === PROJECT_STEP) return runProjectStep(database, customerId);
  if (step.startsWith(SITE_STEP_PREFIX)) return runSiteStep(database, customerId, step.slice(SITE_STEP_PREFIX.length));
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
    await executeStep(database, row.customerId, row.step);
    await database
      .prepare(
        `UPDATE tenant_provisioning SET state = 'done', last_error = NULL, next_attempt_at = NULL, updated_at = ?3
          WHERE customer_id = ?1 AND step = ?2`,
      )
      .bind(row.customerId, row.step, now)
      .run();
  } catch (error) {
    const permanent = isPermanent(error);
    const attempts = row.attempts + 1;
    const lastError = messageOf(error);
    const nextAttemptAt = permanent ? null : isoSeconds(options.nowMs + backoffMs(attempts));
    console.error("[tenant-provisioning] step failed", row.customerId, row.step, permanent ? "blocked" : "failed", lastError);
    await database
      .prepare(
        `UPDATE tenant_provisioning SET state = ?4, attempts = ?5, last_error = ?6, next_attempt_at = ?7, updated_at = ?3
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
          WHERE (step = ?1 OR step LIKE ?2)
            AND (
              (state IN ('pending', 'failed') AND (next_attempt_at IS NULL OR next_attempt_at <= ?3))
              OR (state = 'running' AND updated_at <= ?4)
            )
          LIMIT ?5`,
      )
      .bind(PROJECT_STEP, `${SITE_STEP_PREFIX}%`, now, leaseCutoff, limit),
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

/** Read the stored result of the owner's Google check from the `google:<siteId>` row. */
export function readGoogleResult(row: ProvisioningRow | undefined | null): GoogleConnectRecord | null {
  if (!row) return null;
  if (!row.lastError) return null;
  try {
    const parsed = JSON.parse(row.lastError) as GoogleConnectRecord;
    if (parsed && typeof parsed === "object") return parsed;
  } catch {
    // A plain error message is shown as an error, not dropped.
  }
  return { error: row.lastError };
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
  const save = async (state: ProvisioningState, lastError: string) => {
    await database
      .prepare(
        `INSERT INTO tenant_provisioning (customer_id, step, state, attempts, last_error, next_attempt_at, updated_at)
         VALUES (?1, ?2, ?3, 1, ?4, NULL, ?5)
         ON CONFLICT(customer_id, step) DO UPDATE SET
           state = excluded.state, attempts = tenant_provisioning.attempts + 1,
           last_error = excluded.last_error, next_attempt_at = NULL, updated_at = excluded.updated_at`,
      )
      .bind(customerId, step, state, lastError, now)
      .run();
  };
  try {
    const result = await connectCrawlseoGoogle(customerId, siteId, {
      ...(gscProperty ? { gscProperty } : {}),
      ...(ga4Property ? { ga4Property } : {}),
    });
    const outcome = summarizeGoogle(result, { gscProperty: gscProperty || undefined, ga4Property: ga4Property || undefined });
    await save(outcome.state, JSON.stringify({ gsc: outcome.gsc, ga4: outcome.ga4 }));
    return outcome;
  } catch (error) {
    const permanent = isPermanent(error);
    const lastError = messageOf(error);
    await save(permanent ? "blocked" : "failed", JSON.stringify({ error: lastError }));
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
 * Called by the site deletion path before the site row goes. Removes the site from CrawlSEO when
 * it was mapped, its `crawlseo_site` binding and its provisioning rows. Best-effort on the
 * external call: an owner deleting a site must not be blocked by CrawlSEO being down.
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
  if ((toRemove.length || hadStep) && (await crawlseoConfigured().catch(() => false))) {
    try {
      await deleteCrawlseoSite(customerId, siteId);
    } catch (error) {
      // 404: already gone. Anything else is logged; the local rows still go.
      if (!(error instanceof CrawlSeoHttpError && error.status === 404)) {
        console.error("[tenant-provisioning] site delete", customerId, siteId, messageOf(error));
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
    .prepare("DELETE FROM tenant_provisioning WHERE customer_id = ?1 AND step IN (?2, ?3)")
    .bind(customerId, siteStep(siteId), googleStep(siteId))
    .run();
}

export class DeprovisionRefused extends Error {
  constructor(readonly code: "active_subscription" | "not_found") {
    super(code === "active_subscription" ? "That customer has an active subscription; cancel it before deprovisioning." : "That customer was not found.");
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
  const active = await first<{ id: string }>(
    database.prepare("SELECT id FROM subscriptions WHERE customer_id = ?1 AND status IN ('active', 'trialing') LIMIT 1").bind(customerId),
  );
  if (active) throw new DeprovisionRefused("active_subscription");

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

  const sites = await all<{ id: string }>(database.prepare("SELECT id FROM sites WHERE customer_id = ?1 ORDER BY created_at, id").bind(customerId));
  let sitesDeleted = 0;
  if (sites.length) {
    const { deleteSiteForCustomer } = await import("./site-deletion");
    for (const site of sites) {
      await deleteSiteForCustomer(database, customerId, site.id);
      sitesDeleted += 1;
    }
  }

  const bindingsRemoved = (
    await database.prepare("DELETE FROM bindings WHERE customer_id = ?1 AND system LIKE 'crawlseo_%'").bind(customerId).run()
  ).meta?.changes ?? 0;
  let credentialsRemoved = 0;
  for (const project of projectIds) {
    credentialsRemoved += (
      await database.prepare("DELETE FROM project_credentials WHERE project_id = ?1").bind(project.value).run()
    ).meta?.changes ?? 0;
  }
  const provisioningRemoved = (
    await database.prepare("DELETE FROM tenant_provisioning WHERE customer_id = ?1").bind(customerId).run()
  ).meta?.changes ?? 0;

  return { customerId, crawlseo, sitesDeleted, bindingsRemoved, credentialsRemoved, provisioningRemoved };
}
