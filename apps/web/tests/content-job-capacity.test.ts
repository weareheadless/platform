import { describe, expect, it } from "vitest";

import { claimDueOccurrences } from "@/lib/content-jobs";
import { DUE_LATENESS_MS, isoInstant } from "@/lib/content-job-schedule";
import type { D1Database, D1PreparedStatement, D1Result, D1Value } from "@/lib/d1";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * Phase 1 capacity experiment only; this is a test harness, not production paging.
 *
 * One UTC tick runs at most 3 separate page invocations of 20 due rows, each bounded by an
 * absolute deadline before the next tick. Continuations go through a fake in-memory queue keyed
 * by (tickId, page) with a fake dedup set; duplicate and expired deliveries are ignored.
 * Admission calls the actual `claimDueOccurrences` on a disposable SQLite/D1 fixture with an
 * injected clock, and records fake queue dispatches. No generation, recovery or remote calls.
 *
 * Limitations: in-memory SQLite through fake D1 (no D1 latency/CPU/row/byte cost, no real
 * transaction batch); fake dedup is not a D1 sweep-page table; page cost, deadline, queue delay
 * and outage are synthetic; there is no executor, Workflow, site-build lane or recovery, and the
 * current claim scan orders only by next_due_at with no id tie-break or per-tenant cap.
 */

const T0 = Date.parse("2026-12-07T09:00:00Z");
const MINUTE = 60_000;
const TICK_MS = MINUTE;
const PAGE_LIMIT = 20;
const PAGES_PER_TICK = 3;
const DEADLINE_OFFSET_MS = 45_000;
const PAGE_COST_MS = 4_000;
const CONTINUATION_DELAY_MS = 1_000;

type Sqlite = ReturnType<typeof testDatabase>["sqlite"];

type QueryStats = { statements: number; reads: number; writes: number; batches: number };

type SweepPageMessage = {
  kind: "content-sweep-page";
  version: 1;
  tickId: string;
  page: number;
  deadlineMs: number;
};

type DispatchRecord = {
  runId: string;
  jobId: string;
  tenantId: string;
  dueAtMs: number;
  admittedAtMs: number;
};

type PageOutcome = {
  tickId: string;
  page: number;
  nowMs: number;
  admitted: number;
  missed: number;
  blocked: number;
  statements: number;
  outcome: "ran" | "duplicate" | "expired" | "over_budget";
};

type HarnessOptions = {
  continuationOutage?: (tickId: string) => boolean;
  continuationDelayMs?: (tickId: string, nextPage: number) => number;
  duplicatePage?: (tickId: string, page: number) => boolean;
};

function instrumentDatabase(database: D1Database): { database: D1Database; stats: () => QueryStats } {
  let reads = 0;
  let writes = 0;
  let batches = 0;
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement => ({
    bind(...values: D1Value[]): D1PreparedStatement {
      return wrap(statement.bind(...values));
    },
    async first<T = Record<string, unknown>>(): Promise<T | null> {
      reads += 1;
      return statement.first<T>();
    },
    async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
      reads += 1;
      return statement.all<T>();
    },
    async run(): Promise<D1Result> {
      writes += 1;
      return statement.run();
    },
  });
  const guarded: D1Database = {
    prepare(query: string): D1PreparedStatement {
      return wrap(database.prepare(query));
    },
    async batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      batches += 1;
      return database.batch<T>(statements);
    },
  };
  return {
    database: guarded,
    stats: () => ({ statements: reads + writes, reads, writes, batches }),
  };
}

function seedCapacityJobs(sqlite: Sqlite, demands: { tenantId: string; count: number }[], dueAtMs = T0): void {
  const insertedAt = isoInstant(dueAtMs - 24 * 60 * MINUTE);
  const dueAt = isoInstant(dueAtMs);
  const insert = sqlite.prepare(
    `INSERT INTO content_jobs
      (id, customer_id, content_kind, instruction, subject, locales_json, destination_ref,
       target_json, schedule_kind, cron, once_at, timezone, next_due_at, delivery, state,
       revision, missed_slots, created_by, created_at, updated_at)
     VALUES (?, ?, 'article', 'Capacity fixture', NULL, '["en"]', ?, NULL, 'once', NULL, ?, 'UTC', ?, 'draft', 'active', 1, 0, 'capacity-fixture', ?, ?)`,
  );
  const seed = sqlite.transaction(() => {
    for (const demand of demands) {
      const destination = `fixture-${demand.tenantId}`;
      seedTenant(sqlite, demand.tenantId, destination);
      for (let index = 0; index < demand.count; index += 1) {
        const id = `cap-${demand.tenantId}-${String(index).padStart(4, "0")}`;
        insert.run(id, demand.tenantId, destination, dueAt, dueAt, insertedAt, insertedAt);
      }
    }
  });
  seed();
}

class CapacityHarness {
  readonly clock = { nowMs: T0 };
  readonly pages: PageOutcome[] = [];
  readonly seenPages = new Set<string>();
  readonly dispatches: DispatchRecord[] = [];
  readonly queue: { message: SweepPageMessage; deliverAtMs: number }[] = [];
  continuationSendFailures = 0;

  constructor(
    private readonly database: D1Database,
    readonly queryStats: () => QueryStats,
    private readonly options: HarnessOptions = {},
  ) {}

  enqueuePage(message: SweepPageMessage, deliverAtMs: number): void {
    this.queue.push({ message, deliverAtMs });
  }

  async runTick(tickIndex: number): Promise<void> {
    const tickStart = T0 + tickIndex * TICK_MS;
    const tickId = isoInstant(tickStart);
    const deadlineMs = tickStart + DEADLINE_OFFSET_MS;
    this.clock.nowMs = tickStart;
    const message: SweepPageMessage = {
      kind: "content-sweep-page",
      version: 1,
      tickId,
      page: 1,
      deadlineMs,
    };
    this.enqueuePage(message, tickStart);
    if (this.options.duplicatePage?.(tickId, 1)) this.enqueuePage(message, tickStart);
    await this.drainPages(deadlineMs);
  }

  /** Deliver queued messages due by `untilMs`, jumping the injected clock to each delivery. */
  async drainPages(untilMs: number): Promise<void> {
    for (;;) {
      this.queue.sort((a, b) => a.deliverAtMs - b.deliverAtMs);
      const entry = this.queue[0];
      if (!entry || entry.deliverAtMs > untilMs) return;
      this.queue.shift();
      this.clock.nowMs = Math.max(this.clock.nowMs, entry.deliverAtMs);
      await this.handlePage(entry.message);
    }
  }

  private async handlePage(message: SweepPageMessage): Promise<void> {
    const startedAt = this.clock.nowMs;
    const base = { tickId: message.tickId, page: message.page, nowMs: startedAt };
    if (startedAt >= message.deadlineMs) {
      this.pages.push({ ...base, admitted: 0, missed: 0, blocked: 0, statements: 0, outcome: "expired" });
      return;
    }
    if (message.page < 1 || message.page > PAGES_PER_TICK) {
      this.pages.push({ ...base, admitted: 0, missed: 0, blocked: 0, statements: 0, outcome: "over_budget" });
      return;
    }
    const key = `${message.tickId}:${message.page}`;
    if (this.seenPages.has(key)) {
      this.pages.push({ ...base, admitted: 0, missed: 0, blocked: 0, statements: 0, outcome: "duplicate" });
      return;
    }
    this.seenPages.add(key);

    const before = this.queryStats();
    const due = await claimDueOccurrences(this.database, startedAt, PAGE_LIMIT);
    const statements = this.queryStats().statements - before.statements;

    for (const claim of due.claims) {
      this.dispatches.push({
        runId: claim.run.id,
        jobId: claim.job.id,
        tenantId: claim.job.customerId,
        dueAtMs: Date.parse(claim.job.nextDueAt ?? ""),
        admittedAtMs: startedAt,
      });
    }
    const processed = due.claims.length + due.missed + due.blocked;
    this.pages.push({
      ...base,
      admitted: due.claims.length,
      missed: due.missed,
      blocked: due.blocked,
      statements,
      outcome: "ran",
    });

    this.clock.nowMs += PAGE_COST_MS;
    if (processed === PAGE_LIMIT && message.page < PAGES_PER_TICK && this.clock.nowMs < message.deadlineMs) {
      const nextPage = message.page + 1;
      if (this.options.continuationOutage?.(message.tickId)) {
        this.continuationSendFailures += 1;
        return;
      }
      const delay = this.options.continuationDelayMs?.(message.tickId, nextPage) ?? CONTINUATION_DELAY_MS;
      const nextMessage: SweepPageMessage = { ...message, page: nextPage };
      const deliverAt = this.clock.nowMs + delay;
      this.enqueuePage(nextMessage, deliverAt);
      if (this.options.duplicatePage?.(message.tickId, nextPage)) {
        this.enqueuePage(nextMessage, deliverAt + 1);
      }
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

async function runTicksUntilDone(harness: CapacityHarness, sqlite: Sqlite, maxTicks = 25): Promise<number> {
  for (let tick = 0; tick < maxTicks; tick += 1) {
    await harness.runTick(tick);
    if (pendingDue(sqlite) === 0) return tick;
  }
  throw new Error(`work remained pending after ${maxTicks} ticks`);
}

function minutes(ms: number): number {
  return Math.round((ms / MINUTE) * 1000) / 1000;
}

type RunRow = { id: string; jobId: string; outcome: string; stage: string; createdAt: string; tenantId: string };

function summarize(name: string, sqlite: Sqlite, harness: CapacityHarness) {
  const rows = sqlite
    .prepare(
      `SELECT r.id AS id, r.job_id AS jobId, r.outcome AS outcome, r.stage AS stage,
              r.created_at AS createdAt, j.customer_id AS tenantId
         FROM content_job_runs r JOIN content_jobs j ON j.id = r.job_id ORDER BY r.id`,
    )
    .all() as RunRow[];
  const admissionByRun = new Map(harness.dispatches.map((entry) => [entry.runId, entry]));
  const dispatchIds = new Set(harness.dispatches.map((entry) => entry.runId));
  const admitted = rows.filter((row) => row.outcome === "running");
  const missed = rows.filter((row) => row.outcome === "missed");
  const lags = harness.dispatches.map((entry) => entry.admittedAtMs - entry.dueAtMs);
  const admittedTimes = harness.dispatches.map((entry) => entry.admittedAtMs);
  const missedTimes = missed.map((row) => Date.parse(row.createdAt));

  const tenants = [...new Set(rows.map((row) => row.tenantId))].sort();
  const byTenant = Object.fromEntries(
    tenants.map((tenantId) => {
      const tenantRuns = rows.filter((row) => row.tenantId === tenantId);
      const tenantDispatches = tenantRuns
        .filter((row) => row.outcome === "running")
        .map((row) => admissionByRun.get(row.id))
        .filter((entry): entry is DispatchRecord => Boolean(entry));
      const times = tenantDispatches.map((entry) => entry.admittedAtMs);
      const tenantLags = tenantDispatches.map((entry) => entry.admittedAtMs - entry.dueAtMs);
      return [
        tenantId,
        {
          admitted: tenantDispatches.length,
          missed: tenantRuns.filter((row) => row.outcome === "missed").length,
          firstAdmissionMinute: times.length ? minutes(Math.min(...times) - T0) : null,
          lastAdmissionMinute: times.length ? minutes(Math.max(...times) - T0) : null,
          maxLagMs: tenantLags.length ? Math.max(...tenantLags) : null,
        },
      ];
    }),
  );

  const stats = harness.queryStats();
  const ran = harness.pages.filter((page) => page.outcome === "ran");
  const fullClaim = ran.find((page) => page.admitted === PAGE_LIMIT);
  const fullMissed = ran.find((page) => page.missed === PAGE_LIMIT);
  const empty = ran.find((page) => page.admitted === 0 && page.missed === 0 && page.blocked === 0);
  const report = {
    name,
    jobs: rows.length,
    admitted: admitted.length,
    missed: missed.length,
    blocked: rows.filter((row) => row.outcome === "held").length,
    firstAdmissionMinute: admittedTimes.length ? minutes(Math.min(...admittedTimes) - T0) : null,
    lastAdmissionMinute: admittedTimes.length ? minutes(Math.max(...admittedTimes) - T0) : null,
    maxLagMs: lags.length ? Math.max(...lags) : null,
    missedMinutes: missedTimes.length
      ? [minutes(Math.min(...missedTimes) - T0), minutes(Math.max(...missedTimes) - T0)]
      : null,
    byTenant,
    queryBudget: {
      ...stats,
      ranPages: ran.length,
      statementsPer20ClaimPage: fullClaim?.statements ?? null,
      statementsPer20MissedPage: fullMissed?.statements ?? null,
      statementsPerEmptyPage: empty?.statements ?? null,
    },
    messages: {
      duplicatesIgnored: harness.pages.filter((page) => page.outcome === "duplicate").length,
      delayedExpired: harness.pages.filter((page) => page.outcome === "expired").length,
      overBudget: harness.pages.filter((page) => page.outcome === "over_budget").length,
      continuationSendFailures: harness.continuationSendFailures,
      dispatches: harness.dispatches.length,
      uniqueDispatches: dispatchIds.size,
    },
  };
  console.log(`content-job-capacity ${name}:`, JSON.stringify(report));
  return { report, rows, dispatchIds, admitted };
}

function expectOneRunPerJob(sqlite: Sqlite, summary: ReturnType<typeof summarize>, expectedJobs: number): void {
  expect(summary.rows).toHaveLength(expectedJobs);
  expect(summary.dispatchIds.size).toBe(summary.report.messages.dispatches);
  expect(summary.report.messages.dispatches).toBe(summary.report.admitted);
  expect(summary.admitted.every((row) => summary.dispatchIds.has(row.id))).toBe(true);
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

describe("phase 1 capacity experiment", () => {
  it("admits 500 simultaneous one-off slots by minute 8 under 3 pages of 20 per tick", async () => {
    const { database, sqlite } = testDatabase();
    seedCapacityJobs(sqlite, [{ tenantId: "tenant-a", count: 500 }]);
    const counted = instrumentDatabase(database);
    const harness = new CapacityHarness(counted.database, counted.stats);

    const finalTick = await runTicksUntilDone(harness, sqlite);
    const summary = summarize("500 simultaneous slots", sqlite, harness);
    const { report } = summary;

    expectOneRunPerJob(sqlite, summary, 500);
    expect(finalTick).toBe(8);
    expect(report.admitted).toBe(500);
    expect(report.missed).toBe(0);
    expect(report.firstAdmissionMinute).toBe(0);
    expect(report.lastAdmissionMinute).toBe(8);
    expect(report.maxLagMs).toBe(8 * MINUTE);
    expect(report.maxLagMs).toBeLessThanOrEqual(DUE_LATENESS_MS);
    expect(report.byTenant["tenant-a"]).toMatchObject({ admitted: 500, missed: 0 });
    expect(report.messages).toMatchObject({ duplicatesIgnored: 0, delayedExpired: 0, overBudget: 0 });
    expect(report.queryBudget).toMatchObject({
      batches: 0,
      statementsPer20ClaimPage: 81,
      statementsPerEmptyPage: 1,
    });
    expect(report.queryBudget.statements).toBe(2026);
  });

  it("ignores duplicate and delayed continuation messages without repeated dispatch", async () => {
    const { database, sqlite } = testDatabase();
    seedCapacityJobs(sqlite, [{ tenantId: "tenant-a", count: 100 }]);
    const counted = instrumentDatabase(database);
    const tick0 = isoInstant(T0);
    const tick1 = isoInstant(T0 + TICK_MS);
    const harness = new CapacityHarness(counted.database, counted.stats, {
      duplicatePage: (tickId, page) => (tickId === tick0 && page <= 2) || (tickId === tick1 && page === 1),
      continuationDelayMs: (tickId, nextPage) => (tickId === tick0 && nextPage === 3 ? 45_000 : CONTINUATION_DELAY_MS),
    });

    await harness.runTick(0);
    // Page 1's duplicate is ignored; pages 1-2 admit 40; page 3's continuation is delayed past deadline.
    expect(harness.dispatches).toHaveLength(40);

    // Deliver the delayed page before the next tick: expired, not admitted.
    await harness.drainPages(T0 + 55_000);
    expect(harness.dispatches).toHaveLength(40);
    expect(harness.pages.some((page) => page.outcome === "expired")).toBe(true);

    await harness.runTick(1);
    const summary = summarize("duplicate and delayed messages", sqlite, harness);
    const { report } = summary;

    expectOneRunPerJob(sqlite, summary, 100);
    expect(report.admitted).toBe(100);
    expect(report.missed).toBe(0);
    expect(report.lastAdmissionMinute).toBeLessThan(2);
    expect(report.messages).toMatchObject({
      duplicatesIgnored: 3,
      delayedExpired: 1,
      overBudget: 0,
      dispatches: 100,
      uniqueDispatches: 100,
    });
    expect(report.queryBudget.batches).toBe(0);
  });

  it("keeps pages bounded during a continuation outage and reports missed slots", async () => {
    const { database, sqlite } = testDatabase();
    seedCapacityJobs(sqlite, [{ tenantId: "tenant-a", count: 500 }]);
    const counted = instrumentDatabase(database);
    const tick0 = isoInstant(T0);
    const harness = new CapacityHarness(counted.database, counted.stats, {
      continuationOutage: (tickId) => tickId !== tick0,
    });

    const finalTick = await runTicksUntilDone(harness, sqlite);
    const summary = summarize("continuation outage", sqlite, harness);
    const { report } = summary;

    expectOneRunPerJob(sqlite, summary, 500);
    expect(finalTick).toBe(22);
    expect(report.admitted).toBe(360);
    expect(report.missed).toBe(140);
    expect(report.lastAdmissionMinute).toBe(15);
    expect(report.maxLagMs).toBe(15 * MINUTE);
    expect(report.maxLagMs).toBeLessThanOrEqual(DUE_LATENESS_MS);
    expect(report.missedMinutes).toEqual([16, 22]);
    expect(report.messages.continuationSendFailures).toBe(22);
    expect(report.queryBudget).toMatchObject({
      batches: 0,
      statementsPer20ClaimPage: 81,
      statementsPer20MissedPage: 81,
    });
    expect(report.queryBudget.statements).toBe(2025);
  });

  it("reports skewed admission by tenant under the shared due scan", async () => {
    const { database, sqlite } = testDatabase();
    seedCapacityJobs(sqlite, [
      { tenantId: "tenant-a", count: 400 },
      { tenantId: "tenant-b", count: 75 },
      { tenantId: "tenant-c", count: 25 },
    ]);
    const counted = instrumentDatabase(database);
    const harness = new CapacityHarness(counted.database, counted.stats);

    const finalTick = await runTicksUntilDone(harness, sqlite);
    const summary = summarize("skewed tenant demand", sqlite, harness);
    const { report } = summary;

    expectOneRunPerJob(sqlite, summary, 500);
    expect(finalTick).toBe(8);
    expect(report.admitted).toBe(500);
    expect(report.missed).toBe(0);
    expect(report.lastAdmissionMinute).toBe(8);
    expect(report.byTenant).toMatchObject({
      "tenant-a": { admitted: 400, missed: 0, firstAdmissionMinute: 0 },
      "tenant-b": { admitted: 75, missed: 0 },
      "tenant-c": { admitted: 25, missed: 0 },
    });
    // Equal due times have no guaranteed SQL ordering. Report skew without requiring it.
    expect(Math.max(...Object.values(report.byTenant).map((tenant) => tenant.maxLagMs!))).toBe(8 * MINUTE);
  });
});
