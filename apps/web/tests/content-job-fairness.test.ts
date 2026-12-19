import { describe, expect, it } from "vitest";

import { DUE_LATENESS_MS, isoInstant } from "@/lib/content-job-schedule";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * Phase 1 local fairness experiment only; not production paging or claim SQL.
 *
 * Compares two direct pages of 20 per tick with one optional continuation against two direct
 * pages with no continuations, under 400/75/25 simultaneous equal-due demand. Selection uses a
 * real disposable SQLite database with the repository migrations and a test-local transaction:
 * a SQLite window rank per customer inside each due instant, earlier due first, stable job id
 * tie-break. Admitted rows go only to an in-memory fake sink.
 *
 * Limitations: in-memory SQLite through better-sqlite3 has no D1 latency, CPU, row or byte cost
 * and no real workerd/batch timing; the selection/claim SQL is local experiment code, not the
 * production claim path; the sink is a fake array; there is no recovery, hold policy, provider,
 * queue outage or remote call; page cost and continuation delay are synthetic.
 */

const T0 = Date.parse("2026-12-07T09:00:00Z");
const MINUTE = 60_000;
const TICK_MS = MINUTE;
const PAGE_LIMIT = 20;
const DIRECT_PAGES_PER_TICK = 2;
const OPTIONAL_CONTINUATIONS = 1;
const MAX_PAGES_PER_TICK = DIRECT_PAGES_PER_TICK + OPTIONAL_CONTINUATIONS;
const PAGE_COST_MS = 4_000;
const CONTINUATION_DELAY_MS = 1_000;
const DEADLINE_OFFSET_MS = 45_000;
const DEMAND = [
  { tenantId: "tenant-a", count: 400 },
  { tenantId: "tenant-b", count: 75 },
  { tenantId: "tenant-c", count: 25 },
] as const;
const ADVERSARIAL_CUSTOMERS = 50;
const JOBS_PER_CUSTOMER = 10;
const OLDER_JOBS_PER_CUSTOMER = 6;
const OLDER_DUE_AT = T0 - MINUTE;

const FAIR_DUE_SELECT = `
WITH ranked AS (
  SELECT j.id, j.customer_id, j.revision, j.next_due_at,
         ROW_NUMBER() OVER (
           PARTITION BY j.next_due_at, j.customer_id
           ORDER BY j.id
         ) AS customer_rank
  FROM content_jobs j
  WHERE j.state = 'active' AND j.next_due_at IS NOT NULL AND j.next_due_at <= ?
)
SELECT id, customer_id AS customerId, revision, next_due_at AS nextDueAt,
       customer_rank AS customerRank
FROM ranked
ORDER BY next_due_at, customer_rank, id
LIMIT ?
`;

const OLDEST_DUE_SELECT = `
SELECT next_due_at AS dueAt
FROM content_jobs
WHERE state = 'active' AND next_due_at IS NOT NULL AND next_due_at <= ?
ORDER BY next_due_at
LIMIT 1
`;

const ROTATING_DUE_SELECT = `
WITH ranked AS (
  SELECT j.id, j.customer_id, j.revision, j.next_due_at,
         ROW_NUMBER() OVER (
           PARTITION BY j.customer_id
           ORDER BY j.id
         ) AS customer_rank
  FROM content_jobs j
  WHERE j.state = 'active' AND j.next_due_at = ?
)
SELECT id, customer_id AS customerId, revision, next_due_at AS nextDueAt,
       customer_rank AS customerRank
FROM ranked
ORDER BY customer_rank,
         CASE WHEN ? IS NOT NULL AND customer_id <= ? THEN 1 ELSE 0 END,
         customer_id,
         id
LIMIT ?
`;

type Sqlite = ReturnType<typeof testDatabase>["sqlite"];
type RotationCursor = { dueAt: string; lastCustomerId: string } | null;
type FairJobRow = {
  id: string;
  customerId: string;
  revision: number;
  nextDueAt: string;
  customerRank: number;
};
type SweepPageMessage = { tickId: string; page: number; deadlineMs: number };
type PageOutcome = {
  tickId: string;
  page: number;
  startedAtMs: number;
  admitted: number;
  statements: number;
  outcome: "ran" | "duplicate" | "expired" | "over_budget";
};
type DispatchRecord = {
  runId: string;
  jobId: string;
  tenantId: string;
  dueAtMs: number;
  admittedAtMs: number;
  tickId: string;
  page: number;
};

function seedJob(sqlite: Sqlite, tenantId: string, id: string, dueAtMs: number): void {
  const dueAt = isoInstant(dueAtMs);
  const stamp = isoInstant(dueAtMs - 24 * 60 * MINUTE);
  sqlite
    .prepare(
      `INSERT INTO content_jobs
        (id, customer_id, content_kind, instruction, subject, locales_json, destination_ref,
         target_json, schedule_kind, cron, once_at, timezone, next_due_at, delivery, state,
         revision, missed_slots, created_by, created_at, updated_at)
       VALUES (?, ?, 'article', 'Fairness fixture', NULL, '["en"]', ?, NULL, 'once', NULL, ?,
         'UTC', ?, 'draft', 'active', 1, 0, 'fairness-fixture', ?, ?)`,
    )
    .run(id, tenantId, `fixture-${tenantId}`, dueAt, dueAt, stamp, stamp);
}

function seedDemand(sqlite: Sqlite): void {
  const seed = sqlite.transaction(() => {
    for (const demand of DEMAND) {
      seedTenant(sqlite, demand.tenantId, `fixture-${demand.tenantId}`);
      for (let index = 0; index < demand.count; index += 1) {
        seedJob(sqlite, demand.tenantId, `fair-${demand.tenantId}-${String(index).padStart(4, "0")}`, T0);
      }
    }
  });
  seed();
}

function seedAdversarialDemand(sqlite: Sqlite): void {
  const seed = sqlite.transaction(() => {
    for (let customer = 1; customer <= ADVERSARIAL_CUSTOMERS; customer += 1) {
      const suffix = String(customer).padStart(2, "0");
      const tenantId = `adversarial-customer-${suffix}`;
      seedTenant(sqlite, tenantId, `fixture-${tenantId}`);
      for (let job = 1; job <= JOBS_PER_CUSTOMER; job += 1) {
        const dueAtMs = job <= OLDER_JOBS_PER_CUSTOMER ? OLDER_DUE_AT : T0;
        seedJob(sqlite, tenantId, `adversarial-${suffix}-${String(job).padStart(2, "0")}`, dueAtMs);
      }
    }
  });
  seed();
}

function claimFairPage(sqlite: Sqlite, nowMs: number, limit = PAGE_LIMIT): { admitted: FairJobRow[]; statements: number } {
  const now = isoInstant(nowMs);
  const insertRun = sqlite.prepare(
    `INSERT OR IGNORE INTO content_job_runs
      (id, job_id, definition_revision, definition_json, occurrence_key, trigger, stage, outcome,
       lease_owner, lease_expires_at, attempt, generation_key, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'schedule', 'claimed', 'running', ?, ?, 1, ?, ?, ?)`,
  );
  const advance = sqlite.prepare(
    `UPDATE content_jobs SET next_due_at = NULL, updated_at = ?
      WHERE id = ? AND revision = ? AND next_due_at = ?`,
  );
  const claim = sqlite.transaction(() => {
    const candidates = sqlite.prepare(FAIR_DUE_SELECT).all(now, limit) as FairJobRow[];
    let statements = 1;
    const admitted: FairJobRow[] = [];
    for (const row of candidates) {
      const owner = `slot:${row.id}`;
      const inserted = insertRun.run(
        `run-${row.id}`,
        row.id,
        row.revision,
        JSON.stringify({ jobId: row.id, customerId: row.customerId, definitionRevision: row.revision }),
        `slot:${row.nextDueAt}`,
        owner,
        isoInstant(nowMs + 10 * MINUTE),
        `article-v1-${row.id}`,
        now,
        now,
      );
      const updated = advance.run(now, row.id, row.revision, row.nextDueAt);
      statements += 2;
      if (inserted.changes === 1 && updated.changes === 1) admitted.push(row);
    }
    return { admitted, statements };
  });
  return claim();
}

function claimRotatingPage(
  sqlite: Sqlite,
  nowMs: number,
  cursor: { value: RotationCursor },
  limit = PAGE_LIMIT,
): { admitted: FairJobRow[]; statements: number; candidateRows: number; oldestDueAt: string | null } {
  const now = isoInstant(nowMs);
  const insertRun = sqlite.prepare(
    `INSERT OR IGNORE INTO content_job_runs
      (id, job_id, definition_revision, definition_json, occurrence_key, trigger, stage, outcome,
       lease_owner, lease_expires_at, attempt, generation_key, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'schedule', 'claimed', 'running', ?, ?, 1, ?, ?, ?)`,
  );
  const advance = sqlite.prepare(
    `UPDATE content_jobs SET next_due_at = NULL, updated_at = ?
      WHERE id = ? AND revision = ? AND next_due_at = ?`,
  );
  const claim = sqlite.transaction(() => {
    const oldest = sqlite.prepare(OLDEST_DUE_SELECT).get(now) as { dueAt: string } | undefined;
    let statements = 1;
    if (!oldest) return { admitted: [] as FairJobRow[], statements, candidateRows: 0, oldestDueAt: null };
    if (cursor.value && cursor.value.dueAt !== oldest.dueAt) cursor.value = null;
    const lastCustomerId = cursor.value?.lastCustomerId ?? null;
    const candidateCount = sqlite
      .prepare("SELECT COUNT(*) AS n FROM content_jobs WHERE state = 'active' AND next_due_at = ?")
      .get(oldest.dueAt) as { n: number };
    const candidates = sqlite
      .prepare(ROTATING_DUE_SELECT)
      .all(oldest.dueAt, lastCustomerId, lastCustomerId, limit) as FairJobRow[];
    statements += 3;
    const admitted: FairJobRow[] = [];
    for (const row of candidates) {
      const owner = `slot:${row.id}`;
      const inserted = insertRun.run(
        `run-${row.id}`,
        row.id,
        row.revision,
        JSON.stringify({ jobId: row.id, customerId: row.customerId, definitionRevision: row.revision }),
        `slot:${row.nextDueAt}`,
        owner,
        isoInstant(nowMs + 10 * MINUTE),
        `article-v1-${row.id}`,
        now,
        now,
      );
      const updated = advance.run(now, row.id, row.revision, row.nextDueAt);
      statements += 2;
      if (inserted.changes === 1 && updated.changes === 1) admitted.push(row);
    }
    if (admitted.length > 0) {
      const last = admitted[admitted.length - 1]!;
      cursor.value = { dueAt: oldest.dueAt, lastCustomerId: last.customerId };
    }
    return { admitted, statements, candidateRows: candidateCount.n, oldestDueAt: oldest.dueAt };
  });
  return claim();
}

type RotatingRun = {
  pages: PageOutcome[];
  dispatches: DispatchRecord[];
  candidateRows: { dueAt: string | null; candidates: number; returned: number }[];
  statements: number;
  finishedTick: number;
};

function runRotatingTicks(sqlite: Sqlite, maxTicks = 25): RotatingRun {
  const cursor: { value: RotationCursor } = { value: null };
  const pages: PageOutcome[] = [];
  const dispatches: DispatchRecord[] = [];
  const candidateRows: RotatingRun["candidateRows"] = [];
  let statements = 0;
  for (let tick = 0; tick < maxTicks; tick += 1) {
    const tickStart = T0 + tick * TICK_MS;
    const tickId = isoInstant(tickStart);
    let clockMs = tickStart;
    for (let page = 1; page <= DIRECT_PAGES_PER_TICK; page += 1) {
      const result = claimRotatingPage(sqlite, clockMs, cursor);
      statements += result.statements;
      candidateRows.push({ dueAt: result.oldestDueAt, candidates: result.candidateRows, returned: result.admitted.length });
      for (const row of result.admitted) {
        dispatches.push({
          runId: `run-${row.id}`,
          jobId: row.id,
          tenantId: row.customerId,
          dueAtMs: Date.parse(row.nextDueAt),
          admittedAtMs: clockMs,
          tickId,
          page,
        });
      }
      pages.push({
        tickId,
        page,
        startedAtMs: clockMs,
        admitted: result.admitted.length,
        statements: result.statements,
        outcome: "ran",
      });
      clockMs += PAGE_COST_MS;
    }
    if (pendingDue(sqlite) === 0) return { pages, dispatches, candidateRows, statements, finishedTick: tick };
  }
  throw new Error(`work remained pending after ${maxTicks} ticks`);
}

class FairnessHarness {
  clockMs = T0;
  statements = 0;
  readonly pages: PageOutcome[] = [];
  readonly dispatches: DispatchRecord[] = [];
  readonly seenPages = new Set<string>();
  readonly queue: { message: SweepPageMessage; deliverAtMs: number }[] = [];

  constructor(
    private readonly sqlite: Sqlite,
    readonly continuations: boolean,
  ) {}

  runTick(tickIndex: number): void {
    const tickStart = T0 + tickIndex * TICK_MS;
    const tickId = isoInstant(tickStart);
    const deadlineMs = tickStart + DEADLINE_OFFSET_MS;
    this.clockMs = tickStart;
    for (let page = 1; page <= DIRECT_PAGES_PER_TICK; page += 1) {
      this.handlePage({ tickId, page, deadlineMs });
    }
    for (;;) {
      this.queue.sort((a, b) => a.deliverAtMs - b.deliverAtMs);
      const entry = this.queue[0];
      if (!entry || entry.deliverAtMs > deadlineMs) break;
      this.queue.shift();
      this.clockMs = Math.max(this.clockMs, entry.deliverAtMs);
      this.handlePage(entry.message);
    }
  }

  private handlePage(message: SweepPageMessage): void {
    const startedAtMs = this.clockMs;
    const base = { tickId: message.tickId, page: message.page, startedAtMs };
    if (startedAtMs >= message.deadlineMs) {
      this.pages.push({ ...base, admitted: 0, statements: 0, outcome: "expired" });
      return;
    }
    if (message.page > MAX_PAGES_PER_TICK) {
      this.pages.push({ ...base, admitted: 0, statements: 0, outcome: "over_budget" });
      return;
    }
    const key = `${message.tickId}:${message.page}`;
    if (this.seenPages.has(key)) {
      this.pages.push({ ...base, admitted: 0, statements: 0, outcome: "duplicate" });
      return;
    }
    this.seenPages.add(key);

    const result = claimFairPage(this.sqlite, startedAtMs);
    this.statements += result.statements;
    for (const row of result.admitted) {
      this.dispatches.push({
        runId: `run-${row.id}`,
        jobId: row.id,
        tenantId: row.customerId,
        dueAtMs: Date.parse(row.nextDueAt),
        admittedAtMs: startedAtMs,
        tickId: message.tickId,
        page: message.page,
      });
    }
    this.pages.push({ ...base, admitted: result.admitted.length, statements: result.statements, outcome: "ran" });
    this.clockMs += PAGE_COST_MS;

    if (
      this.continuations &&
      message.page === DIRECT_PAGES_PER_TICK &&
      result.admitted.length === PAGE_LIMIT &&
      this.clockMs + CONTINUATION_DELAY_MS < message.deadlineMs
    ) {
      this.queue.push({
        message: { tickId: message.tickId, page: message.page + 1, deadlineMs: message.deadlineMs },
        deliverAtMs: this.clockMs + CONTINUATION_DELAY_MS,
      });
    }
  }
}

function pendingDue(sqlite: Sqlite): number {
  return (
    sqlite
      .prepare("SELECT COUNT(*) AS n FROM content_jobs WHERE state = 'active' AND next_due_at IS NOT NULL")
      .get() as { n: number }
  ).n;
}

function runTicksUntilDone(harness: FairnessHarness, sqlite: Sqlite, maxTicks = 25): number {
  for (let tick = 0; tick < maxTicks; tick += 1) {
    harness.runTick(tick);
    if (pendingDue(sqlite) === 0) return tick;
  }
  throw new Error(`work remained pending after ${maxTicks} ticks`);
}

function minutes(ms: number): number {
  return Math.round((ms / MINUTE) * 1000) / 1000;
}

type RunRow = { id: string; jobId: string; outcome: string; stage: string; createdAt: string; tenantId: string };

function summarize(name: string, sqlite: Sqlite, harness: FairnessHarness) {
  const rows = sqlite
    .prepare(
      `SELECT r.id AS id, r.job_id AS jobId, r.outcome AS outcome, r.stage AS stage,
              r.created_at AS createdAt, j.customer_id AS tenantId
         FROM content_job_runs r JOIN content_jobs j ON j.id = r.job_id ORDER BY r.id`,
    )
    .all() as RunRow[];
  const admittedRows = rows.filter((row) => row.outcome === "running");
  const missedRows = rows.filter((row) => row.outcome === "missed");
  const uniqueDispatchRuns = new Set(harness.dispatches.map((entry) => entry.runId));
  const tenants = [...new Set(rows.map((row) => row.tenantId))].sort();
  const times = harness.dispatches.map((entry) => entry.admittedAtMs);
  const lags = harness.dispatches.map((entry) => entry.admittedAtMs - entry.dueAtMs);
  const byTenant = Object.fromEntries(
    tenants.map((tenantId) => {
      const tenantDispatches = harness.dispatches.filter((entry) => entry.tenantId === tenantId);
      const tenantTimes = tenantDispatches.map((entry) => entry.admittedAtMs);
      const tenantLags = tenantDispatches.map((entry) => entry.admittedAtMs - entry.dueAtMs);
      return [
        tenantId,
        {
          admitted: tenantDispatches.length,
          missed: missedRows.filter((row) => row.tenantId === tenantId).length,
          firstAdmissionMinute: tenantTimes.length ? minutes(Math.min(...tenantTimes) - T0) : null,
          lastAdmissionMinute: tenantTimes.length ? minutes(Math.max(...tenantTimes) - T0) : null,
          maxLagMs: tenantLags.length ? Math.max(...tenantLags) : null,
        },
      ];
    }),
  );
  const firstPageDispatches = harness.dispatches.filter((entry) => entry.tickId === isoInstant(T0) && entry.page === 1);
  const firstPageTenantCounts = Object.fromEntries(
    tenants.map((tenantId) => [tenantId, firstPageDispatches.filter((entry) => entry.tenantId === tenantId).length]),
  );
  const ranPages = harness.pages.filter((page) => page.outcome === "ran");
  const queryPlan = (
    sqlite.prepare(`EXPLAIN QUERY PLAN ${FAIR_DUE_SELECT}`).all(isoInstant(T0), PAGE_LIMIT) as { detail: string }[]
  ).map((row) => row.detail);

  const report = {
    name,
    jobs: rows.length,
    admitted: admittedRows.length,
    missed: missedRows.length,
    firstAdmissionMinute: times.length ? minutes(Math.min(...times) - T0) : null,
    lastAdmissionMinute: times.length ? minutes(Math.max(...times) - T0) : null,
    maxLagMs: lags.length ? Math.max(...lags) : null,
    byTenant,
    firstPage: { admitted: firstPageDispatches.length, tenantCounts: firstPageTenantCounts },
    pages: {
      total: harness.pages.length,
      ran: ranPages.length,
      continuationPages: ranPages.filter((page) => page.page === 3).length,
      empty: ranPages.filter((page) => page.admitted === 0).length,
      duplicatesIgnored: harness.pages.filter((page) => page.outcome === "duplicate").length,
      delayedExpired: harness.pages.filter((page) => page.outcome === "expired").length,
      overBudget: harness.pages.filter((page) => page.outcome === "over_budget").length,
      statements: harness.statements,
      statementsPerFullClaimPage: ranPages.find((page) => page.admitted === PAGE_LIMIT)?.statements ?? null,
      statementsPerEmptyPage: ranPages.find((page) => page.admitted === 0)?.statements ?? null,
    },
    queryPlan,
    limits: {
      pageSize: PAGE_LIMIT,
      directPagesPerTick: DIRECT_PAGES_PER_TICK,
      continuationPagesPerTick: harness.continuations ? OPTIONAL_CONTINUATIONS : 0,
      maxPagesPerTick: MAX_PAGES_PER_TICK,
      pageCostMs: PAGE_COST_MS,
      continuationDelayMs: CONTINUATION_DELAY_MS,
      deadlineOffsetMs: DEADLINE_OFFSET_MS,
      dueLatenessMs: DUE_LATENESS_MS,
      graceMinutes: DUE_LATENESS_MS / MINUTE,
    },
    messages: {
      dispatches: harness.dispatches.length,
      uniqueDispatches: uniqueDispatchRuns.size,
      uniqueJobs: new Set(harness.dispatches.map((entry) => entry.jobId)).size,
    },
  };
  console.log(`content-job-fairness ${name}:`, JSON.stringify(report));
  return { report, rows, admittedRows, uniqueDispatchRuns };
}

function summarizeAdversarial(
  name: string,
  sqlite: Sqlite,
  pages: PageOutcome[],
  dispatches: DispatchRecord[],
  statements: number,
  selection: {
    queryPlan: string[];
    candidateRows: number;
    returnedRows: number;
    actualRowsScanned: number | null;
    scanNote: string;
  },
) {
  const runRows = sqlite
    .prepare(
      `SELECT outcome, stage, editorial_post_id AS editorialPostId, artifact_hash AS artifactHash,
              delivery_receipt AS deliveryReceipt
         FROM content_job_runs`,
    )
    .all() as {
    outcome: string;
    stage: string;
    editorialPostId: string | null;
    artifactHash: string | null;
    deliveryReceipt: string | null;
  }[];
  const ranPages = pages.filter((page) => page.outcome === "ran");
  const pageOrdinal = new Map(ranPages.map((page, index) => [`${page.tickId}:${page.page}`, index + 1]));
  const firstPage = new Map<string, number>();
  const firstMinute = new Map<string, number>();
  for (const dispatch of dispatches) {
    const ordinal = pageOrdinal.get(`${dispatch.tickId}:${dispatch.page}`) ?? 0;
    if (!firstPage.has(dispatch.tenantId)) firstPage.set(dispatch.tenantId, ordinal);
    if (!firstMinute.has(dispatch.tenantId)) firstMinute.set(dispatch.tenantId, minutes(dispatch.admittedAtMs - T0));
  }
  const firstThreeCustomers = new Set(
    dispatches
      .filter((dispatch) => (pageOrdinal.get(`${dispatch.tickId}:${dispatch.page}`) ?? 0) <= 3)
      .map((dispatch) => dispatch.tenantId),
  );
  const dueTimes = dispatches.map((dispatch) => dispatch.dueAtMs);
  const olderDueFirst = dueTimes.every((dueAt, index) => index === 0 || dueAt >= dueTimes[index - 1]!);
  const times = dispatches.map((dispatch) => dispatch.admittedAtMs);
  const lags = dispatches.map((dispatch) => dispatch.admittedAtMs - dispatch.dueAtMs);
  const report = {
    name,
    jobs: runRows.length,
    admitted: runRows.filter((row) => row.outcome === "running").length,
    missed: runRows.filter((row) => row.outcome === "missed").length,
    uniqueJobs: new Set(dispatches.map((dispatch) => dispatch.jobId)).size,
    uniqueRuns: new Set(dispatches.map((dispatch) => dispatch.runId)).size,
    uniqueCustomers: new Set(dispatches.map((dispatch) => dispatch.tenantId)).size,
    firstThreePageUniqueCustomers: firstThreeCustomers.size,
    maxFirstServicePage: Math.max(...firstPage.values()),
    maxFirstServiceMinute: Math.max(...firstMinute.values()),
    firstAdmissionMinute: times.length ? minutes(Math.min(...times) - T0) : null,
    lastAdmissionMinute: times.length ? minutes(Math.max(...times) - T0) : null,
    maxLagMs: lags.length ? Math.max(...lags) : null,
    olderDueFirst,
    dispatchesByDue: {
      older: dispatches.filter((dispatch) => dispatch.dueAtMs === OLDER_DUE_AT).length,
      newer: dispatches.filter((dispatch) => dispatch.dueAtMs === T0).length,
    },
    pages: {
      ran: ranPages.length,
      empty: ranPages.filter((page) => page.admitted === 0).length,
      statements,
    },
    selection,
  };
  console.log(`content-job-fairness adversarial ${name}:`, JSON.stringify(report));
  return report;
}

function expectAdversarialIntegrity(
  sqlite: Sqlite,
  report: ReturnType<typeof summarizeAdversarial>,
  dispatches: DispatchRecord[],
): void {
  const expected = ADVERSARIAL_CUSTOMERS * JOBS_PER_CUSTOMER;
  expect(report.jobs).toBe(expected);
  expect(report.admitted).toBe(expected);
  expect(report.missed).toBe(0);
  expect(report.uniqueJobs).toBe(expected);
  expect(report.uniqueRuns).toBe(expected);
  expect(dispatches).toHaveLength(expected);
  expect(report.maxLagMs).toBeLessThanOrEqual(DUE_LATENESS_MS);
  const repeated = sqlite
    .prepare("SELECT job_id, COUNT(*) AS n FROM content_job_runs GROUP BY job_id HAVING COUNT(*) != 1")
    .all();
  expect(repeated).toEqual([]);
  const effects = sqlite
    .prepare(
      `SELECT COUNT(*) AS n FROM content_job_runs
        WHERE stage != 'claimed' OR editorial_post_id IS NOT NULL
           OR artifact_hash IS NOT NULL OR delivery_receipt IS NOT NULL`,
    )
    .get() as { n: number };
  expect(effects.n).toBe(0);
  expect(pendingDue(sqlite)).toBe(0);
}

function expectOneRunPerJob(
  sqlite: Sqlite,
  summary: ReturnType<typeof summarize>,
  expectedJobs: number,
): void {
  expect(summary.rows).toHaveLength(expectedJobs);
  expect(summary.admittedRows).toHaveLength(expectedJobs);
  expect(summary.report.messages.dispatches).toBe(expectedJobs);
  expect(summary.report.messages.uniqueDispatches).toBe(expectedJobs);
  expect(summary.report.messages.uniqueJobs).toBe(expectedJobs);
  expect(summary.uniqueDispatchRuns.size).toBe(expectedJobs);
  expect(summary.admittedRows.every((row) => summary.uniqueDispatchRuns.has(row.id))).toBe(true);
  const repeated = sqlite
    .prepare("SELECT job_id, COUNT(*) AS n FROM content_job_runs GROUP BY job_id HAVING COUNT(*) != 1")
    .all();
  expect(repeated).toEqual([]);
  const effects = sqlite
    .prepare(
      `SELECT COUNT(*) AS n FROM content_job_runs
        WHERE stage != 'claimed' OR editorial_post_id IS NOT NULL
           OR artifact_hash IS NOT NULL OR delivery_receipt IS NOT NULL`,
    )
    .get() as { n: number };
  expect(effects.n).toBe(0);
  expect(pendingDue(sqlite)).toBe(0);
}

describe("phase 1 fairness experiment", () => {
  it("orders earlier due first, ranks per customer within a due instant, and breaks ties by job id", () => {
    const { sqlite } = testDatabase();
    seedTenant(sqlite, "tenant-a", "fixture-tenant-a");
    seedTenant(sqlite, "tenant-b", "fixture-tenant-b");
    seedJob(sqlite, "tenant-a", "job-a-2", T0);
    seedJob(sqlite, "tenant-a", "job-a-1", T0);
    seedJob(sqlite, "tenant-a", "job-a-late", T0 + MINUTE);
    seedJob(sqlite, "tenant-b", "job-b-2", T0);
    seedJob(sqlite, "tenant-b", "job-b-1", T0);

    const rows = sqlite.prepare(FAIR_DUE_SELECT).all(isoInstant(T0 + MINUTE), 20) as FairJobRow[];
    expect(rows.map((row) => row.id)).toEqual([
      "job-a-1",
      "job-b-1",
      "job-a-2",
      "job-b-2",
      "job-a-late",
    ]);
    expect(rows.map((row) => row.customerRank)).toEqual([1, 1, 2, 2, 1]);
  });

  it.each([
    {
      name: "two direct pages per tick plus one optional continuation",
      continuations: true,
      finalTick: 8,
      lastAdmissionMinute: 8,
      continuationPages: 8,
    },
    {
      name: "two direct pages per tick without continuations",
      continuations: false,
      finalTick: 12,
      lastAdmissionMinute: 12,
      continuationPages: 0,
    },
  ])("$name", ({ name, continuations, finalTick, lastAdmissionMinute, continuationPages }) => {
    const { sqlite } = testDatabase();
    seedDemand(sqlite);
    const harness = new FairnessHarness(sqlite, continuations);
    const finishedTick = runTicksUntilDone(harness, sqlite);
    const summary = summarize(name, sqlite, harness);
    const { report } = summary;

    expectOneRunPerJob(sqlite, summary, 500);
    expect(finishedTick).toBe(finalTick);
    expect(report.admitted).toBe(500);
    expect(report.missed).toBe(0);
    expect(report.firstAdmissionMinute).toBe(0);
    expect(report.lastAdmissionMinute).toBe(lastAdmissionMinute);
    expect(report.maxLagMs).toBe(lastAdmissionMinute * MINUTE);
    expect(report.maxLagMs).toBeLessThanOrEqual(DUE_LATENESS_MS);
    expect(report.byTenant).toMatchObject({
      "tenant-a": { admitted: 400, missed: 0, firstAdmissionMinute: 0 },
      "tenant-b": { admitted: 75, missed: 0, firstAdmissionMinute: 0 },
      "tenant-c": { admitted: 25, missed: 0, firstAdmissionMinute: 0 },
    });
    expect(report.byTenant["tenant-c"]!.lastAdmissionMinute).toBeLessThanOrEqual(2);

    const firstPageCounts = Object.values(report.firstPage.tenantCounts);
    expect(report.firstPage.admitted).toBe(PAGE_LIMIT);
    expect(firstPageCounts).toHaveLength(3);
    expect(firstPageCounts.every((count) => count > 0)).toBe(true);
    expect(Math.max(...firstPageCounts) - Math.min(...firstPageCounts)).toBeLessThanOrEqual(1);

    expect(report.pages.continuationPages).toBe(continuationPages);
    expect(report.pages.duplicatesIgnored).toBe(0);
    expect(report.pages.statementsPerFullClaimPage).toBe(1 + PAGE_LIMIT * 2);
    expect(report.pages.statementsPerEmptyPage).toBe(1);
    expect(report.pages.statements).toBe(25 * (1 + PAGE_LIMIT * 2) + 1);
    expect(report.queryPlan.some((detail) => detail.includes("content_jobs_due"))).toBe(true);
    expect(report.queryPlan.some((detail) => detail.includes("TEMP B-TREE"))).toBe(true);
    expect(report.limits).toMatchObject({
      pageSize: PAGE_LIMIT,
      directPagesPerTick: DIRECT_PAGES_PER_TICK,
      continuationPagesPerTick: continuations ? OPTIONAL_CONTINUATIONS : 0,
      maxPagesPerTick: MAX_PAGES_PER_TICK,
      dueLatenessMs: DUE_LATENESS_MS,
    });
  });
});

describe("phase 1 adversarial 50-customer fixture", () => {
  const scanNote =
    "better-sqlite3 exposes no per-statement scanned-row counter; candidate rows are counted over the same predicate and EXPLAIN QUERY PLAN reports the index range and TEMP B-TREE sort";

  it("shows recomputed rank with job-id tie-break starves earlier customers", () => {
    const { sqlite } = testDatabase();
    seedAdversarialDemand(sqlite);
    const now = isoInstant(T0);
    const queryPlan = (
      sqlite.prepare(`EXPLAIN QUERY PLAN ${FAIR_DUE_SELECT}`).all(now, PAGE_LIMIT) as { detail: string }[]
    ).map((row) => row.detail);
    const candidateRows = (
      sqlite
        .prepare(
          `SELECT COUNT(*) AS n FROM content_jobs
            WHERE state = 'active' AND next_due_at IS NOT NULL AND next_due_at <= ?`,
        )
        .get(now) as { n: number }
    ).n;
    const harness = new FairnessHarness(sqlite, false);
    const finishedTick = runTicksUntilDone(harness, sqlite);
    const firstPageReturned = harness.dispatches.filter(
      (dispatch) => dispatch.tickId === now && dispatch.page === 1,
    ).length;
    const report = summarizeAdversarial("existing rank", sqlite, harness.pages, harness.dispatches, harness.statements, {
      queryPlan,
      candidateRows,
      returnedRows: firstPageReturned,
      actualRowsScanned: null,
      scanNote,
    });

    expectAdversarialIntegrity(sqlite, report, harness.dispatches);
    expect(finishedTick).toBe(12);
    expect(report.uniqueCustomers).toBe(ADVERSARIAL_CUSTOMERS);
    expect(report.firstThreePageUniqueCustomers).toBe(20);
    expect(report.maxFirstServicePage).toBe(13);
    expect(report.maxFirstServiceMinute).toBe(6);
    expect(report.olderDueFirst).toBe(true);
    expect(report.dispatchesByDue).toEqual({ older: 300, newer: 200 });
    expect(report.lastAdmissionMinute).toBe(12);
    expect(report.pages.empty).toBe(1);
    expect(report.selection).toMatchObject({ candidateRows: 500, returnedRows: PAGE_LIMIT, actualRowsScanned: null });
    expect(queryPlan.some((detail) => detail.includes("content_jobs_due"))).toBe(true);
    expect(queryPlan.some((detail) => detail.includes("TEMP B-TREE"))).toBe(true);
  });

  it("rotates after the last served customer across pages and ticks, serving 50 in three pages and 500 by minute 12", () => {
    const { sqlite } = testDatabase();
    seedAdversarialDemand(sqlite);
    const queryPlan = (
      sqlite
        .prepare(`EXPLAIN QUERY PLAN ${ROTATING_DUE_SELECT}`)
        .all(isoInstant(OLDER_DUE_AT), null, null, PAGE_LIMIT) as { detail: string }[]
    ).map((row) => row.detail);
    const run = runRotatingTicks(sqlite);
    const report = summarizeAdversarial("rotating cursor", sqlite, run.pages, run.dispatches, run.statements, {
      queryPlan,
      candidateRows: run.candidateRows[0]?.candidates ?? 0,
      returnedRows: run.candidateRows[0]?.returned ?? 0,
      actualRowsScanned: null,
      scanNote,
    });

    expectAdversarialIntegrity(sqlite, report, run.dispatches);
    expect(run.finishedTick).toBe(12);
    expect(report.uniqueCustomers).toBe(ADVERSARIAL_CUSTOMERS);
    expect(report.firstThreePageUniqueCustomers).toBe(ADVERSARIAL_CUSTOMERS);
    expect(report.maxFirstServicePage).toBe(3);
    expect(report.maxFirstServiceMinute).toBe(1);
    expect(report.olderDueFirst).toBe(true);
    expect(report.dispatchesByDue).toEqual({ older: 300, newer: 200 });
    expect(report.firstAdmissionMinute).toBe(0);
    expect(report.lastAdmissionMinute).toBe(12);
    expect(report.pages.empty).toBe(1);
    expect(report.selection).toMatchObject({ candidateRows: 300, returnedRows: PAGE_LIMIT, actualRowsScanned: null });
    expect(queryPlan.some((detail) => detail.includes("content_jobs_due"))).toBe(true);
    expect(run.candidateRows.some((entry) => entry.candidates === 200)).toBe(true);
  });
});
