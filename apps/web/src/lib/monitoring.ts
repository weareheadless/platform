/**
 * Agency monitoring: one row per active customer, read only from D1.
 *
 * This is an operator projection, not a workflow. It makes no external calls: the collector's
 * freshness is `runs.observed_at`, and analytics freshness is the last cached CrawlSEO read in
 * `integration_cache`. Missing records stay missing rather than turning into zeroes or guesses.
 */
import { all } from "./db";
import type { D1Database } from "./d1";
import { setting } from "./env";
import { readReconcileSummary } from "./reconciler";

export type WriterAccount = {
  name: string;
  state: "ok" | "exhausted" | "unknown";
  httpStatus: 402 | 429 | null;
  at: string | null;
};

export type WriterAccountsResult = { items: WriterAccount[] } | { error: string };

export async function readWriterAccounts(
  deps: { fetch: typeof fetch; setting: typeof setting } = { fetch, setting },
): Promise<WriterAccountsResult> {
  try {
    const [base, token] = await Promise.all([deps.setting("EDITORIAL_URL"), deps.setting("EDITORIAL_TOKEN")]);
    if (!base || !token) return { error: "not configured" };
    let response: Response;
    try {
      response = await deps.fetch(`${base.replace(/\/+$/, "")}/v1/writers`, {
        headers: { authorization: `Bearer ${token}`, accept: "application/json" },
        signal: AbortSignal.timeout(5000),
        cache: "no-store",
      });
    } catch (error) {
      const reason = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")
        ? "timed out"
        : "unreachable";
      return { error: reason };
    }
    if (!response.ok) return { error: `HTTP ${response.status}` };
    const body: unknown = await response.json().catch(() => null);
    if (!body || typeof body !== "object" || !Array.isArray((body as { items?: unknown }).items)) {
      return { error: "invalid response" };
    }
    const items = (body as { items: unknown[] }).items.flatMap((item): WriterAccount[] => {
      if (!item || typeof item !== "object") return [];
      const value = item as Record<string, unknown>;
      if (typeof value.name !== "string" || !["ok", "exhausted", "unknown"].includes(String(value.state))) return [];
      return [{
        name: value.name,
        state: value.state as WriterAccount["state"],
        httpStatus: value.httpStatus === 402 || value.httpStatus === 429 ? value.httpStatus : null,
        at: typeof value.at === "string" ? value.at : null,
      }];
    });
    return { items };
  } catch {
    return { error: "unreachable" };
  }
}

export type MonitoringMarketResearch = {
  weekKey: string;
  evidenceRunId: string | null;
  status: string;
  reason: string | null;
  requestedAt: string;
  checkedAt: string;
  finishedAt: string | null;
  /** Where the week's scope came from: owner profile or unconfirmed site crawl. */
  scopeSource: string | null;
  /** The newest recorded timestamp for the row: finished, else last checked, else requested. */
  time: string;
};

export type MonitoringJobRun = {
  jobId: string;
  runId: string;
  kind: string;
  subject: string | null;
  instruction: string;
  outcome: string;
  reasonCode: string | null;
  reasonDetail: string | null;
  at: string;
};

export type MonitoringNextRun = {
  jobId: string;
  subject: string | null;
  instruction: string;
  nextDueAt: string;
};

export type MonitoringFailure = {
  runId: string;
  lane: string;
  stage: string;
  status: string;
  summary: string | null;
  errorCode: string | null;
  at: string;
};

export type MonitoringFreshness = {
  collectorAt: string | null;
  analytics:
    | { state: "not-connected" }
    | { state: "not-cached" }
    | {
        state: "cached";
        fetchedAt: string;
        ga4ObservedAt: string | null;
        gscObservedAt: string | null;
      };
};

export type MonitoringProvisioningStep = {
  step: string;
  state: string;
  attempts: number;
  lastError: string | null;
  nextAttemptAt: string | null;
  updatedAt: string;
};

export type MonitoringRow = {
  customerId: string;
  customerName: string;
  customerDomain: string | null;
  marketResearch: MonitoringMarketResearch | null;
  jobRun: MonitoringJobRun | null;
  nextRun: MonitoringNextRun | null;
  failures14d: number;
  latestFailure: MonitoringFailure | null;
  freshness: MonitoringFreshness;
  provisioning: MonitoringProvisioningStep[];
  sitesDown: { siteId: string; url: string; since: string; status: number | null; error: string | null; checkedAt: string }[];
  leadsGaveUp14d: number;
  latestLeadGaveUp: { siteId: string; ability: string; error: string | null; at: string } | null;
};

export type AgencyMonitoring = {
  collectorLastAt: string | null;
  analyticsLastAt: string | null;
  uptimeLastAt: string | null;
  /** The daily reconciler's last summary line (lib/reconciler.ts). */
  reconciler: { at: string; summary: string } | null;
  writerAccounts: WriterAccountsResult;
  rows: MonitoringRow[];
};

const ANALYTICS_CACHE_PREFIX = "crawlseo:/api/internal/platform/projects/";
const ANALYTICS_CACHE_PREFIX_END = "crawlseo:/api/internal/platform/projects0";
const ANALYTICS_CACHE_SUFFIX = "/analytics?";
const FOURTEEN_DAYS_MS = 14 * 86_400_000;

function isoSeconds(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function timestampText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

export async function readAgencyMonitoring(
  database: D1Database,
  nowMs: number = Date.now(),
): Promise<AgencyMonitoring> {
  const cutoff = isoSeconds(nowMs - FOURTEEN_DAYS_MS);

  const [
    customers,
    marketRows,
    jobRunRows,
    nextRunRows,
    failureRows,
    cacheRows,
    bindingRows,
    provisioningRows,
    lastCollected,
    uptimeRows,
    leadRows,
    uptimeLast,
    writerAccounts,
  ] = await Promise.all([
    all<{
      id: string;
      name: string;
      domain: string | null;
      collectedAt: string | null;
      failures14d: number;
    }>(
      database
        .prepare(
          `SELECT c.id, c.name, c.domain,
                  (SELECT MAX(r.observed_at) FROM runs r WHERE r.customer_id = c.id) AS collectedAt,
                  (SELECT COUNT(*) FROM runs r
                    WHERE r.customer_id = c.id
                      AND r.status IN ('failed','stalled','unknown')
                      AND COALESCE(r.started_at, r.observed_at) >= ?1) AS failures14d
             FROM customers c
            WHERE c.status != 'retired'
            ORDER BY c.name, c.id`,
        )
        .bind(cutoff),
    ),
    all<{
      customerId: string;
      weekKey: string;
      evidenceRunId: string | null;
      status: string;
      reason: string | null;
      requestedAt: string;
      checkedAt: string;
      finishedAt: string | null;
      scopeSource: string | null;
    }>(
      database.prepare(
        `SELECT c.id AS customerId, m.week_key AS weekKey, m.evidence_run_id AS evidenceRunId,
                m.status, m.reason, m.requested_at AS requestedAt, m.checked_at AS checkedAt,
                m.finished_at AS finishedAt, m.scope_source AS scopeSource
           FROM customers c
           JOIN market_research m
             ON m.customer_id = c.id
            AND m.week_key = (SELECT MAX(m2.week_key) FROM market_research m2 WHERE m2.customer_id = c.id)
          WHERE c.status != 'retired'`,
      ),
    ),
    all<{
      customerId: string;
      jobId: string;
      runId: string;
      kind: string;
      subject: string | null;
      instruction: string;
      outcome: string;
      reasonCode: string | null;
      reasonDetail: string | null;
      at: string;
    }>(
      database.prepare(
        `SELECT c.id AS customerId, j.id AS jobId, r.id AS runId, j.content_kind AS kind,
                j.subject, j.instruction, r.outcome, r.reason_code AS reasonCode,
                r.reason_detail AS reasonDetail, r.created_at AS at
           FROM customers c
           JOIN content_job_runs r
             ON r.id = (SELECT r2.id
                          FROM content_job_runs r2
                          JOIN content_jobs j2 ON j2.id = r2.job_id
                         WHERE j2.customer_id = c.id
                         ORDER BY r2.created_at DESC, r2.id DESC
                         LIMIT 1)
           JOIN content_jobs j ON j.id = r.job_id
          WHERE c.status != 'retired'`,
      ),
    ),
    all<{
      customerId: string;
      jobId: string;
      subject: string | null;
      instruction: string;
      nextDueAt: string;
    }>(
      database.prepare(
        `SELECT c.id AS customerId, j.id AS jobId, j.subject, j.instruction, j.next_due_at AS nextDueAt
           FROM customers c
           JOIN content_jobs j
             ON j.id = (SELECT j2.id
                          FROM content_jobs j2
                         WHERE j2.customer_id = c.id
                           AND j2.state = 'active'
                           AND j2.next_due_at IS NOT NULL
                         ORDER BY j2.next_due_at ASC, j2.id ASC
                         LIMIT 1)
          WHERE c.status != 'retired'`,
      ),
    ),
    all<{
      customerId: string;
      runId: string;
      lane: string;
      stage: string;
      status: string;
      summary: string | null;
      errorCode: string | null;
      at: string;
    }>(
      database.prepare(
        `SELECT c.id AS customerId, r.id AS runId, r.lane_id AS lane, r.stage, r.status,
                r.summary, r.error_code AS errorCode,
                COALESCE(r.started_at, r.observed_at) AS at
           FROM customers c
           JOIN runs r
             ON r.id = (SELECT r2.id
                          FROM runs r2
                         WHERE r2.customer_id = c.id
                           AND r2.status IN ('failed','stalled','unknown')
                         ORDER BY COALESCE(r2.started_at, r2.observed_at) DESC, r2.id DESC
                         LIMIT 1)
          WHERE c.status != 'retired'`,
      ),
    ),
    all<{
      projectKey: string;
      fetchedAt: string;
      ga4ObservedAt: unknown;
      gscObservedAt: unknown;
    }>(
      database
        .prepare(
          `WITH candidates AS (
             SELECT key, fetched_at AS fetchedAt,
                    substr(key, length(?1) + 1) AS rest
               FROM integration_cache
              WHERE key >= ?1
                AND key < ?2
           ),
           analytics AS (
             SELECT key, fetchedAt,
                    substr(rest, 1, instr(rest, ?3) - 1) AS projectKey
               FROM candidates
              WHERE instr(rest, ?3) > 1
                AND instr(rest, '/') = instr(rest, ?3)
           ),
           latest AS (
             SELECT key, projectKey, fetchedAt,
                    ROW_NUMBER() OVER (
                      PARTITION BY projectKey
                      ORDER BY fetchedAt DESC, key DESC
                    ) AS rn
               FROM analytics
           )
           SELECT l.projectKey, l.fetchedAt,
                  CASE WHEN json_valid(ic.body)
                       THEN json_extract(ic.body, '$.ga4.observedAt') END AS ga4ObservedAt,
                  CASE WHEN json_valid(ic.body)
                       THEN json_extract(ic.body, '$.gsc.observedAt') END AS gscObservedAt
             FROM latest l
             JOIN integration_cache ic ON ic.key = l.key
            WHERE l.rn = 1`,
        )
        .bind(ANALYTICS_CACHE_PREFIX, ANALYTICS_CACHE_PREFIX_END, ANALYTICS_CACHE_SUFFIX),
    ),
    all<{ customerId: string; projectId: string }>(
      database.prepare(
        `SELECT customer_id AS customerId, 'platform:' || customer_id AS projectId
           FROM tenant_provisioning
          WHERE step = 'crawlseo_project' AND state = 'done'
          ORDER BY customer_id`,
      ),
    ),
    all<{
      customerId: string;
      step: string;
      state: string;
      attempts: number;
      lastError: string | null;
      nextAttemptAt: string | null;
      updatedAt: string;
    }>(
      database.prepare(
        `SELECT customer_id AS customerId, step, state, attempts, last_error AS lastError,
                next_attempt_at AS nextAttemptAt, updated_at AS updatedAt
           FROM tenant_provisioning
          ORDER BY customer_id,
                   CASE step WHEN 'crawlseo_project' THEN 0 ELSE 1 END,
                   step`,
      ),
    ),
    database.prepare("SELECT MAX(observed_at) AS at FROM runs").first<{ at: string | null }>(),
    all<{ customerId: string; siteId: string; url: string; since: string; status: number | null; error: string | null; checkedAt: string }>(
      database.prepare(
        `SELECT c.id AS customerId, s.id AS siteId, u.url, u.down_since AS since,
                u.status, u.error, u.checked_at AS checkedAt
           FROM customers c JOIN sites s ON s.customer_id=c.id JOIN site_uptime u ON u.site_id=s.id
          WHERE c.status != 'retired' AND s.status='ready' AND u.failures >= 2
          ORDER BY u.down_since`,
      ),
    ),
    all<{ customerId: string; siteId: string; ability: string; error: string | null; at: string; count: number; latest: number }>(
      database.prepare(
        `SELECT c.id AS customerId, s.id AS siteId, h.ability, h.error, h.updated_at AS at,
                COUNT(*) OVER (PARTITION BY c.id) AS count,
                ROW_NUMBER() OVER (PARTITION BY c.id ORDER BY h.updated_at DESC, h.id DESC) AS latest
           FROM customers c JOIN sites s ON s.customer_id=c.id JOIN hub_runs h ON h.site_id=s.id
          WHERE c.status != 'retired' AND h.status='failed' AND h.attempts >= 3 AND h.updated_at >= ?1`,
      ).bind(cutoff),
    ),
    database.prepare("SELECT MAX(checked_at) AS at FROM site_uptime").first<{ at: string | null }>(),
    readWriterAccounts(),
  ]);

  const marketByCustomer = new Map<string, MonitoringMarketResearch>();
  for (const row of marketRows) {
    marketByCustomer.set(row.customerId, {
      weekKey: row.weekKey,
      evidenceRunId: row.evidenceRunId,
      status: row.status,
      reason: row.reason,
      requestedAt: row.requestedAt,
      checkedAt: row.checkedAt,
      finishedAt: row.finishedAt,
      scopeSource: row.scopeSource ?? null,
      time: row.finishedAt ?? row.checkedAt ?? row.requestedAt,
    });
  }

  const jobRunByCustomer = new Map<string, MonitoringJobRun>();
  for (const row of jobRunRows) {
    const { customerId, ...run } = row;
    jobRunByCustomer.set(customerId, run);
  }

  const nextRunByCustomer = new Map<string, MonitoringNextRun>();
  for (const row of nextRunRows) {
    const { customerId, ...next } = row;
    nextRunByCustomer.set(customerId, next);
  }

  const failureByCustomer = new Map<string, MonitoringFailure>();
  for (const row of failureRows) {
    const { customerId, ...failure } = row;
    failureByCustomer.set(customerId, failure);
  }

  const provisioningByCustomer = new Map<string, MonitoringProvisioningStep[]>();
  for (const row of provisioningRows ?? []) {
    const { customerId, ...step } = row;
    const list = provisioningByCustomer.get(customerId) ?? [];
    list.push(step);
    provisioningByCustomer.set(customerId, list);
  }

  const projectsByCustomer = new Map<string, string[]>();
  for (const row of bindingRows) {
    const projects = projectsByCustomer.get(row.customerId) ?? [];
    projects.push(row.projectId);
    projectsByCustomer.set(row.customerId, projects);
  }

  const analyticsByProject = new Map<
    string,
    { fetchedAt: string; ga4ObservedAt: string | null; gscObservedAt: string | null }
  >();
  let analyticsLastAt: string | null = null;
  for (const row of cacheRows) {
    if (!row.projectKey) continue;
    let projectId: string;
    try {
      projectId = decodeURIComponent(row.projectKey);
    } catch {
      continue;
    }
    if (!analyticsLastAt || row.fetchedAt > analyticsLastAt) analyticsLastAt = row.fetchedAt;
    analyticsByProject.set(projectId, {
      fetchedAt: row.fetchedAt,
      ga4ObservedAt: timestampText(row.ga4ObservedAt),
      gscObservedAt: timestampText(row.gscObservedAt),
    });
  }

  const rows: MonitoringRow[] = customers.map((customer) => {
    const projectId = projectsByCustomer.get(customer.id)?.[0];
    let analytics: MonitoringFreshness["analytics"];
    if (!projectId) {
      analytics = { state: "not-connected" };
    } else {
      const cached = analyticsByProject.get(projectId);
      analytics = cached
        ? {
            state: "cached",
            fetchedAt: cached.fetchedAt,
            ga4ObservedAt: cached.ga4ObservedAt,
            gscObservedAt: cached.gscObservedAt,
          }
        : { state: "not-cached" };
    }
    return {
      customerId: customer.id,
      customerName: customer.name,
      customerDomain: customer.domain,
      marketResearch: marketByCustomer.get(customer.id) ?? null,
      jobRun: jobRunByCustomer.get(customer.id) ?? null,
      nextRun: nextRunByCustomer.get(customer.id) ?? null,
      failures14d: customer.failures14d,
      latestFailure: failureByCustomer.get(customer.id) ?? null,
      freshness: {
        collectorAt: customer.collectedAt,
        analytics,
      },
      provisioning: provisioningByCustomer.get(customer.id) ?? [],
      sitesDown: uptimeRows.filter((site) => site.customerId === customer.id).map(({ customerId: _id, ...site }) => site),
      leadsGaveUp14d: leadRows.find((lead) => lead.customerId === customer.id)?.count ?? 0,
      latestLeadGaveUp: (() => {
        const lead = leadRows.find((item) => item.customerId === customer.id && item.latest === 1);
        return lead ? { siteId: lead.siteId, ability: lead.ability, error: lead.error, at: lead.at } : null;
      })(),
    };
  });

  return {
    collectorLastAt: lastCollected?.at ?? null,
    analyticsLastAt,
    uptimeLastAt: uptimeLast?.at ?? null,
    reconciler: await readReconcileSummary(database),
    writerAccounts,
    rows,
  };
}
