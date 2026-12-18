import { describe, expect, it } from "vitest";

import { claimDueOccurrences, recoverExpiredExecutions } from "@/lib/content-jobs";
import { DUE_LATENESS_MS, isoInstant } from "@/lib/content-job-schedule";
import {
  previewContentSweep,
  type ContentSweepDueItem,
  type ContentSweepPreview,
} from "@/lib/content-job-shadow";
import type { D1Database, D1PreparedStatement, D1Result, D1Value } from "@/lib/d1";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

const NOW = Date.parse("2026-12-07T09:00:00Z");
const MINUTE = 60_000;
const DUE_AT = "2026-12-07T09:00:00Z";

type Sqlite = ReturnType<typeof testDatabase>["sqlite"];

function setup(): { database: D1Database; sqlite: Sqlite } {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a", "fixture-site");
  return { database, sqlite };
}

type JobSeed = {
  id: string;
  state?: "active" | "paused" | "archived";
  revision?: number;
  nextDueAt?: string | null;
  scheduleKind?: "manual" | "once" | "recurring";
  cron?: string | null;
  onceAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
};

function seedJob(sqlite: Sqlite, input: JobSeed): void {
  const scheduleKind = input.scheduleKind ?? (input.nextDueAt ? "once" : "manual");
  const onceAt =
    input.onceAt !== undefined
      ? input.onceAt
      : scheduleKind === "once"
        ? (input.nextDueAt ?? null)
        : null;
  const createdAt = input.createdAt ?? "2026-12-01T00:00:00Z";
  const updatedAt = input.updatedAt ?? createdAt;
  sqlite
    .prepare(
      `INSERT INTO content_jobs
        (id, customer_id, content_kind, instruction, subject, locales_json, destination_ref,
         target_json, schedule_kind, cron, once_at, timezone, next_due_at, delivery, state,
         revision, missed_slots, created_by, created_at, updated_at)
       VALUES (?, 'tenant-a', 'article', 'Fixture instruction', NULL, '["en"]', 'fixture-site',
         NULL, ?, ?, ?, 'UTC', ?, 'draft', ?, ?, 0, 'fixture-owner', ?, ?)`,
    )
    .run(
      input.id,
      scheduleKind,
      input.cron ?? null,
      onceAt,
      input.nextDueAt ?? null,
      input.state ?? "active",
      input.revision ?? 1,
      createdAt,
      updatedAt,
    );
}

type RunSeed = {
  id: string;
  jobId: string;
  revision?: number;
  occurrenceKey: string;
  outcome?: "running" | "succeeded" | "held" | "failed" | "missed" | "delivery_unknown";
  reasonCode?: string | null;
  reasonDetail?: string | null;
  stage?: string;
  leaseOwner?: string | null;
  leaseExpiresAt?: string | null;
  attempt?: number;
  editorialPostId?: string | null;
  createdAt?: string;
  updatedAt?: string;
};

function seedRun(sqlite: Sqlite, input: RunSeed): void {
  const createdAt = input.createdAt ?? input.updatedAt ?? "2026-12-06T00:00:00Z";
  const updatedAt = input.updatedAt ?? createdAt;
  const finishedAt =
    (input.outcome ?? "running") === "running" ? null : updatedAt;
  sqlite
    .prepare(
      `INSERT INTO content_job_runs
        (id, job_id, definition_revision, definition_json, occurrence_key, trigger, stage, outcome,
         reason_code, reason_detail, lease_owner, lease_expires_at, attempt, generation_key,
         editorial_post_id, created_at, updated_at, finished_at)
       VALUES (?, ?, ?, '{}', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.jobId,
      input.revision ?? 1,
      input.occurrenceKey,
      input.occurrenceKey.startsWith("manual:") ? "manual" : "schedule",
      input.stage ?? "claimed",
      input.outcome ?? "running",
      input.reasonCode ?? null,
      input.reasonDetail ?? null,
      input.leaseOwner ?? null,
      input.leaseExpiresAt ?? null,
      input.attempt ?? 1,
      `gen-${input.id}`,
      input.editorialPostId ?? null,
      createdAt,
      updatedAt,
      finishedAt,
    );
}

function snapshot(sqlite: Sqlite): string {
  const tables = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as { name: string }[];
  const out: Record<string, unknown[]> = {};
  for (const { name } of tables) {
    out[name] = sqlite.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all();
  }
  return JSON.stringify(out);
}

function instrument(database: D1Database, readOnly: boolean): {
  database: D1Database;
  stats: () => { reads: number; writes: number };
} {
  let reads = 0;
  let writes = 0;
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
      if (readOnly) throw new Error("read-only preview attempted a write");
      return statement.run();
    },
  });
  const guarded: D1Database = {
    prepare(query: string): D1PreparedStatement {
      return wrap(database.prepare(query));
    },
    async batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      writes += 1;
      if (readOnly) throw new Error("read-only preview attempted a batch write");
      return database.batch<T>(statements);
    },
  };
  return { database: guarded, stats: () => ({ reads, writes }) };
}

async function previewNoWrites(
  database: D1Database,
  sqlite: Sqlite,
  nowMs: number,
  limits?: { due?: number; recovery?: number },
): Promise<{ preview: ContentSweepPreview; reads: number }> {
  const before = snapshot(sqlite);
  const guarded = instrument(database, true);
  const preview = await previewContentSweep(guarded.database, nowMs, limits);
  const stats = guarded.stats();
  expect(stats.writes).toBe(0);
  expect(stats.reads).toBeGreaterThan(0);
  expect(snapshot(sqlite)).toBe(before);
  return { preview, reads: stats.reads };
}

describe("previewContentSweep: due decisions", () => {
  it("returns an empty preview for an empty database without touching any table", async () => {
    const { database, sqlite } = setup();
    const { preview, reads } = await previewNoWrites(database, sqlite, NOW);
    expect(preview).toEqual({
      due: { items: [], hasMore: false, oldestAt: null, oldestAgeMs: null },
      recovery: { items: [], hasMore: false, oldestAt: null, oldestAgeMs: null },
    });
    expect(reads).toBe(2);
  });

  it("excludes paused, archived, future and unscheduled jobs", async () => {
    const { database, sqlite } = setup();
    const dueAt = "2026-12-07T08:59:00Z";
    seedJob(sqlite, { id: "active-due", nextDueAt: dueAt });
    seedJob(sqlite, { id: "paused-due", nextDueAt: dueAt, state: "paused" });
    seedJob(sqlite, { id: "archived-due", nextDueAt: dueAt, state: "archived" });
    seedJob(sqlite, { id: "future", nextDueAt: "2026-12-07T09:05:00Z" });
    seedJob(sqlite, { id: "manual", nextDueAt: null });

    const { preview } = await previewNoWrites(database, sqlite, NOW);
    expect(preview.due.items).toEqual([
      { jobId: "active-due", revision: 1, dueAt, decision: "claim_new" },
    ]);
    expect(preview.due.hasMore).toBe(false);
    expect(preview.due.oldestAt).toBe(dueAt);
    expect(preview.due.oldestAgeMs).toBe(NOW - Date.parse(dueAt));
  });

  it("uses the exact lateness boundary: strictly more than 15 minutes is missed", async () => {
    const { database, sqlite } = setup();
    const boundaryAt = "2026-12-07T08:45:00Z"; // exactly 15 minutes before NOW
    seedJob(sqlite, { id: "boundary", nextDueAt: boundaryAt });

    const atBoundary = await previewNoWrites(database, sqlite, NOW);
    expect(atBoundary.preview.due.items).toEqual([
      { jobId: "boundary", revision: 1, dueAt: boundaryAt, decision: "claim_new" },
    ]);
    expect(NOW - Date.parse(boundaryAt)).toBe(DUE_LATENESS_MS);

    // One millisecond past the grace window is missed; SQL's second-precision now string still
    // includes the slot, while the JS lateness decision uses the explicit nowMs instant.
    const oneMsLate = await previewNoWrites(database, sqlite, NOW + 1);
    expect(oneMsLate.preview.due.items).toEqual([
      { jobId: "boundary", revision: 1, dueAt: boundaryAt, decision: "missed" },
    ]);

    const overSecond = "2026-12-07T08:44:59Z";
    seedJob(sqlite, { id: "late-second", nextDueAt: overSecond });
    const withSecond = await previewNoWrites(database, sqlite, NOW);
    expect(withSecond.preview.due.items.find((item) => item.jobId === "late-second")?.decision).toBe("missed");
  });

  it("classifies an open blocking hold as blocked and a non-blocking hold as claimable", async () => {
    const { database, sqlite } = setup();
    const dueAt = "2026-12-07T08:59:00Z";
    seedJob(sqlite, { id: "held-job", nextDueAt: dueAt });
    seedRun(sqlite, {
      id: "held-run",
      jobId: "held-job",
      occurrenceKey: "manual:held",
      outcome: "held",
      reasonCode: "approval_required",
      createdAt: "2026-12-06T01:00:00Z",
      updatedAt: "2026-12-06T01:00:00Z",
    });
    // A later missed run is ignored by openHold, just as in the live sweep.
    seedRun(sqlite, {
      id: "missed-run",
      jobId: "held-job",
      occurrenceKey: "slot:2026-12-05T09:00:00Z",
      outcome: "missed",
      reasonCode: "slot_missed",
      createdAt: "2026-12-06T02:00:00Z",
      updatedAt: "2026-12-06T02:00:00Z",
    });

    seedJob(sqlite, { id: "nonblocking-job", nextDueAt: dueAt });
    seedRun(sqlite, {
      id: "queue-held-run",
      jobId: "nonblocking-job",
      occurrenceKey: "manual:queue",
      outcome: "held",
      reasonCode: "queue_unavailable",
      createdAt: "2026-12-06T01:00:00Z",
      updatedAt: "2026-12-06T01:00:00Z",
    });

    const { preview } = await previewNoWrites(database, sqlite, NOW);
    const byJob = new Map(preview.due.items.map((item) => [item.jobId, item.decision]));
    expect(byJob.get("held-job")).toBe("blocked");
    expect(byJob.get("nonblocking-job")).toBe("claim_new");
  });

  it("distinguishes an existing slot occurrence from a new claim and ignores old revisions", async () => {
    const { database, sqlite } = setup();
    const existingDueAt = "2026-12-07T08:58:00Z";
    seedJob(sqlite, { id: "existing-job", nextDueAt: existingDueAt, revision: 1 });
    seedRun(sqlite, {
      id: "existing-run",
      jobId: "existing-job",
      revision: 1,
      occurrenceKey: `slot:${existingDueAt}`,
      outcome: "running",
      leaseOwner: "existing-owner",
      leaseExpiresAt: "2026-12-07T09:10:00Z",
    });

    const replacedDueAt = "2026-12-07T08:57:00Z";
    seedJob(sqlite, { id: "replaced-job", nextDueAt: replacedDueAt, revision: 2 });
    seedRun(sqlite, {
      id: "old-revision-run",
      jobId: "replaced-job",
      revision: 1,
      occurrenceKey: `slot:${replacedDueAt}`,
      outcome: "succeeded",
      stage: "draft_projected",
      createdAt: "2026-12-06T03:00:00Z",
      updatedAt: "2026-12-06T03:00:00Z",
    });

    const { preview } = await previewNoWrites(database, sqlite, NOW);
    expect(preview.due.items).toEqual(
      expect.arrayContaining([
        { jobId: "existing-job", revision: 1, dueAt: existingDueAt, decision: "claim_existing" },
        { jobId: "replaced-job", revision: 2, dueAt: replacedDueAt, decision: "claim_new" },
      ]),
    );
    expect(preview.due.items).toHaveLength(2);
  });

  it("uses one extra row for hasMore and reports the age of the oldest eligible due slot", async () => {
    const { database, sqlite } = setup();
    const oldestDue = NOW - 5 * MINUTE;
    for (let index = 0; index < 25; index += 1) {
      seedJob(sqlite, {
        id: `due-${String(index).padStart(2, "0")}`,
        nextDueAt: isoInstant(oldestDue + index * 1000),
      });
    }

    const defaults = await previewNoWrites(database, sqlite, NOW);
    expect(defaults.preview.due.items).toHaveLength(20);
    expect(defaults.preview.due.hasMore).toBe(true);
    expect(defaults.preview.due.oldestAt).toBe(isoInstant(oldestDue));
    expect(defaults.preview.due.oldestAgeMs).toBe(5 * MINUTE);
    expect(defaults.reads).toBe(1 + 20 * 2 + 1);

    const firstFive = await previewNoWrites(database, sqlite, NOW, { due: 5 });
    expect(firstFive.preview.due.items).toHaveLength(5);
    expect(firstFive.preview.due.hasMore).toBe(true);
    expect(firstFive.preview.due.oldestAt).toBe(isoInstant(oldestDue));
    expect(firstFive.preview.due.oldestAgeMs).toBe(5 * MINUTE);

    const all = await previewNoWrites(database, sqlite, NOW, { due: 25 });
    expect(all.preview.due.items).toHaveLength(25);
    expect(all.preview.due.hasMore).toBe(false);

    const zero = await previewNoWrites(database, sqlite, NOW, { due: 0 });
    expect(zero.preview.due.items).toEqual([]);
    expect(zero.preview.due.hasMore).toBe(true);
    expect(zero.preview.due.oldestAt).toBe(isoInstant(oldestDue));
  });

  it("compares preview decisions against actual claims on separate identical fixtures", async () => {
    const left = setup();
    const right = setup();
    const existingDueAt = "2026-12-07T08:58:00Z";
    const dueAt = "2026-12-07T08:57:00Z";
    const seed = (sqlite: Sqlite) => {
      seedJob(sqlite, { id: "claim-new", nextDueAt: "2026-12-07T08:59:00Z" });
      seedJob(sqlite, { id: "exact-boundary", nextDueAt: "2026-12-07T08:45:00Z" });
      seedJob(sqlite, { id: "too-late", nextDueAt: "2026-12-07T08:44:59Z" });
      seedJob(sqlite, { id: "blocked", nextDueAt: "2026-12-07T08:59:30Z" });
      seedRun(sqlite, {
        id: "held-blocker",
        jobId: "blocked",
        occurrenceKey: "manual:blocked",
        outcome: "held",
        reasonCode: "approval_required",
        createdAt: "2026-12-06T01:00:00Z",
        updatedAt: "2026-12-06T01:00:00Z",
      });
      seedJob(sqlite, { id: "existing", nextDueAt: existingDueAt });
      seedRun(sqlite, {
        id: "existing-slot",
        jobId: "existing",
        occurrenceKey: `slot:${existingDueAt}`,
        outcome: "running",
        leaseOwner: "existing-owner",
        leaseExpiresAt: "2026-12-07T09:10:00Z",
        createdAt: "2026-12-06T02:00:00Z",
        updatedAt: "2026-12-06T02:00:00Z",
      });
      seedJob(sqlite, { id: "replaced", nextDueAt: dueAt, revision: 2 });
      seedRun(sqlite, {
        id: "old-revision",
        jobId: "replaced",
        revision: 1,
        occurrenceKey: `slot:${dueAt}`,
        outcome: "succeeded",
        stage: "draft_projected",
        createdAt: "2026-12-06T03:00:00Z",
        updatedAt: "2026-12-06T03:00:00Z",
      });
      seedJob(sqlite, { id: "paused", nextDueAt: "2026-12-07T08:56:00Z", state: "paused" });
      seedJob(sqlite, { id: "future", nextDueAt: "2026-12-07T09:05:00Z" });
      seedJob(sqlite, { id: "archived", nextDueAt: "2026-12-07T08:55:00Z", state: "archived" });
    };
    seed(left.sqlite);
    seed(right.sqlite);

    const { preview } = await previewNoWrites(left.database, left.sqlite, NOW);
    const previewByJob = new Map<string, ContentSweepDueItem["decision"]>(
      preview.due.items.map((item) => [item.jobId, item.decision]),
    );
    expect(previewByJob).toEqual(
      new Map([
        ["claim-new", "claim_new"],
        ["exact-boundary", "claim_new"],
        ["too-late", "missed"],
        ["blocked", "blocked"],
        ["existing", "claim_existing"],
        ["replaced", "claim_new"],
      ]),
    );
    expect(preview.due.hasMore).toBe(false);

    const runsBefore = new Set(
      (right.sqlite.prepare("SELECT id FROM content_job_runs").all() as { id: string }[]).map((row) => row.id),
    );
    const actual = await claimDueOccurrences(right.database, NOW, 20);
    expect(actual.claims).toHaveLength(3);
    expect(actual.missed).toBe(1);
    expect(actual.blocked).toBe(1);

    const afterRows = right.sqlite
      .prepare(
        `SELECT id, job_id AS jobId, definition_revision AS revision, occurrence_key AS occurrenceKey,
                outcome, reason_code AS reasonCode
           FROM content_job_runs`,
      )
      .all() as {
      id: string;
      jobId: string;
      revision: number;
      occurrenceKey: string;
      outcome: string;
      reasonCode: string | null;
    }[];
    const newRows = afterRows.filter((row) => !runsBefore.has(row.id));
    const actualByJob = new Map<string, ContentSweepDueItem["decision"]>();
    for (const item of preview.due.items) {
      const created = newRows.find(
        (row) =>
          row.jobId === item.jobId &&
          row.revision === item.revision &&
          row.occurrenceKey === `slot:${item.dueAt}`,
      );
      if (!created) {
        const existed = runsBefore.size > 0 && right.sqlite
          .prepare(
            "SELECT 1 AS present FROM content_job_runs WHERE job_id = ? AND definition_revision = ? AND occurrence_key = ?",
          )
          .get(item.jobId, item.revision, `slot:${item.dueAt}`);
        actualByJob.set(item.jobId, existed ? "claim_existing" : "missed");
        continue;
      }
      if (created.outcome === "missed") actualByJob.set(item.jobId, "missed");
      else if (created.outcome === "held" && created.reasonCode === "blocked_by_open_hold") actualByJob.set(item.jobId, "blocked");
      else if (created.outcome === "running") actualByJob.set(item.jobId, "claim_new");
      else throw new Error(`unexpected actual outcome ${created.outcome}`);
    }
    expect(actualByJob).toEqual(previewByJob);

    // Excluded jobs were untouched by the real sweep too.
    for (const id of ["paused", "future", "archived"]) {
      const runs = right.sqlite.prepare("SELECT COUNT(*) AS n FROM content_job_runs WHERE job_id = ?").get(id) as { n: number };
      expect(runs.n).toBe(0);
    }
  });

  it("keeps ordinary held runs blocking and excludes assessment runs from recovery with live parity", async () => {
    const left = setup();
    const right = setup();
    const dueAt = "2026-12-07T08:59:00Z";
    const assessmentRows = ["assess-both", "assess-stage", "assess-occurrence", "recovery-assess-run"];
    const seed = (sqlite: Sqlite) => {
      for (const [jobId, assessmentId, occurrenceKey, stage] of [
        ["held-both", "assess-both", "research_assessment:shadow-both", "research_assessment_held"],
        ["held-stage", "assess-stage", "manual:shadow-stage", "research_assessment_held"],
        ["held-occurrence", "assess-occurrence", "research_assessment:shadow-occurrence", "claimed"],
      ] as const) {
        seedJob(sqlite, { id: jobId, nextDueAt: dueAt });
        seedRun(sqlite, {
          id: `ordinary-${jobId}`,
          jobId,
          occurrenceKey: "manual:prior-hold",
          outcome: "held",
          reasonCode: "approval_required",
          createdAt: "2026-12-06T01:00:00Z",
        });
        seedRun(sqlite, {
          id: assessmentId,
          jobId,
          occurrenceKey,
          stage,
          outcome: "held",
          reasonCode: "research_assessment_result_recorded",
          createdAt: "2026-12-06T02:00:00Z",
        });
      }
      seedJob(sqlite, { id: "recovery-ordinary" });
      seedRun(sqlite, {
        id: "recovery-ordinary-run",
        jobId: "recovery-ordinary",
        occurrenceKey: "manual:recovery-ordinary",
        stage: "manifest_pinned",
        leaseOwner: "ordinary-owner",
        leaseExpiresAt: "2026-12-07T08:59:00Z",
        updatedAt: "2026-12-07T08:40:00Z",
        attempt: 2,
      });
      seedJob(sqlite, { id: "recovery-assessment" });
      seedRun(sqlite, {
        id: "recovery-assess-run",
        jobId: "recovery-assessment",
        occurrenceKey: "research_assessment:recovery",
        stage: "research_assessment_inflight",
        leaseOwner: "assessment-owner",
        leaseExpiresAt: "2026-12-07T08:20:00Z",
        updatedAt: "2026-12-07T08:20:00Z",
        attempt: 1,
      });
    };
    seed(left.sqlite);
    seed(right.sqlite);

    const { preview } = await previewNoWrites(left.database, left.sqlite, NOW);
    const dueByJob = new Map(preview.due.items.map((item) => [item.jobId, item.decision]));
    expect(dueByJob.get("held-both")).toBe("blocked");
    expect(dueByJob.get("held-stage")).toBe("blocked");
    expect(dueByJob.get("held-occurrence")).toBe("blocked");
    expect(preview.recovery.items).toEqual([
      { runId: "recovery-ordinary-run", decision: "recoverable" },
    ]);
    expect(preview.recovery.oldestAt).toBe("2026-12-07T08:40:00Z");

    const assessmentsBefore = right.sqlite
      .prepare(`SELECT * FROM content_job_runs WHERE id IN (${assessmentRows.map(() => "?").join(", ")}) ORDER BY id`)
      .all(...assessmentRows);
    const actual = await claimDueOccurrences(right.database, NOW, 20);
    expect(actual.claims).toHaveLength(0);
    expect(actual.missed).toBe(0);
    expect(actual.blocked).toBe(3);
    const recovered = await recoverExpiredExecutions(right.database, NOW);
    expect(recovered.map((entry) => entry.run.id)).toEqual(["recovery-ordinary-run"]);
    expect(
      right.sqlite
        .prepare(`SELECT * FROM content_job_runs WHERE id IN (${assessmentRows.map(() => "?").join(", ")}) ORDER BY id`)
        .all(...assessmentRows),
    ).toEqual(assessmentsBefore);
  });

  it("handles tied due times by comparing classifications without relying on SQL row order", async () => {
    const left = setup();
    const right = setup();
    const tiedAt = "2026-12-07T08:59:00Z";
    for (const target of [left.sqlite, right.sqlite]) {
      for (let index = 0; index < 8; index += 1) {
        seedJob(target, { id: `tied-${index}`, nextDueAt: tiedAt });
      }
    }

    const { preview } = await previewNoWrites(left.database, left.sqlite, NOW);
    const previewByJob = new Map(preview.due.items.map((item) => [item.jobId, item.decision]));
    expect(preview.due.items).toHaveLength(8);
    expect([...previewByJob.values()]).toEqual(Array(8).fill("claim_new"));

    await claimDueOccurrences(right.database, NOW, 20);
    const rows = right.sqlite
      .prepare("SELECT job_id AS jobId, outcome, reason_code AS reasonCode FROM content_job_runs")
      .all() as { jobId: string; outcome: string; reasonCode: string | null }[];
    const actualByJob = new Map(
      rows.map((row) => [row.jobId, row.outcome === "running" && row.reasonCode === null ? "claim_new" : row.outcome]),
    );
    expect(actualByJob).toEqual(previewByJob);

    // At a tied page boundary, compare decision counts rather than which tied rows SQL picked.
    const pageLeft = setup();
    const pageRight = setup();
    for (const target of [pageLeft.sqlite, pageRight.sqlite]) {
      for (let index = 0; index < 25; index += 1) {
        seedJob(target, { id: `tied-page-${index}`, nextDueAt: tiedAt });
      }
    }
    const pagePreview = await previewNoWrites(pageLeft.database, pageLeft.sqlite, NOW, { due: 10 });
    expect(pagePreview.preview.due.items).toHaveLength(10);
    expect(pagePreview.preview.due.hasMore).toBe(true);
    expect(pagePreview.preview.due.items.every((item) => item.decision === "claim_new")).toBe(true);
    const pageActual = await claimDueOccurrences(pageRight.database, NOW, 10);
    expect(pageActual.claims).toHaveLength(10);
    expect(pageActual.missed).toBe(0);
    expect(pageActual.blocked).toBe(0);
  });
});

describe("previewContentSweep: recovery decisions", () => {
  it("includes null and expired leases, excludes a live lease, and never writes", async () => {
    const { database, sqlite } = setup();
    seedJob(sqlite, { id: "job-null" });
    seedRun(sqlite, {
      id: "run-null",
      jobId: "job-null",
      occurrenceKey: "manual:null-lease",
      stage: "manifest_pinned",
      leaseOwner: null,
      leaseExpiresAt: null,
      updatedAt: "2026-12-07T08:50:00Z",
    });
    seedJob(sqlite, { id: "job-expired" });
    seedRun(sqlite, {
      id: "run-expired",
      jobId: "job-expired",
      occurrenceKey: "manual:expired-lease",
      stage: "manifest_pinned",
      attempt: 2,
      leaseOwner: "old-owner",
      leaseExpiresAt: "2026-12-07T09:00:00Z",
      updatedAt: "2026-12-07T08:55:00Z",
    });
    seedJob(sqlite, { id: "job-live" });
    seedRun(sqlite, {
      id: "run-live",
      jobId: "job-live",
      occurrenceKey: "manual:live-lease",
      stage: "manifest_pinned",
      leaseOwner: "live-owner",
      leaseExpiresAt: "2026-12-07T09:00:01Z",
      updatedAt: "2026-12-07T08:44:00Z",
    });

    const { preview } = await previewNoWrites(database, sqlite, NOW);
    expect(preview.recovery.items).toEqual([
      { runId: "run-null", decision: "recoverable" },
      { runId: "run-expired", decision: "recoverable" },
    ]);
    expect(preview.recovery.hasMore).toBe(false);
    // The live lease is filtered out before ordering, so the oldest selected row is run-null.
    expect(preview.recovery.oldestAt).toBe("2026-12-07T08:50:00Z");
    expect(preview.recovery.oldestAgeMs).toBe(10 * MINUTE);

    const twin = setup();
    seedJob(twin.sqlite, { id: "job-null" });
    seedRun(twin.sqlite, {
      id: "run-null",
      jobId: "job-null",
      occurrenceKey: "manual:null-lease",
      stage: "manifest_pinned",
      leaseOwner: null,
      leaseExpiresAt: null,
      updatedAt: "2026-12-07T08:50:00Z",
    });
    seedJob(twin.sqlite, { id: "job-expired" });
    seedRun(twin.sqlite, {
      id: "run-expired",
      jobId: "job-expired",
      occurrenceKey: "manual:expired-lease",
      stage: "manifest_pinned",
      attempt: 2,
      leaseOwner: "old-owner",
      leaseExpiresAt: "2026-12-07T09:00:00Z",
      updatedAt: "2026-12-07T08:55:00Z",
    });
    seedJob(twin.sqlite, { id: "job-live" });
    seedRun(twin.sqlite, {
      id: "run-live",
      jobId: "job-live",
      occurrenceKey: "manual:live-lease",
      stage: "manifest_pinned",
      leaseOwner: "live-owner",
      leaseExpiresAt: "2026-12-07T09:00:01Z",
      updatedAt: "2026-12-07T08:44:00Z",
    });
    const recovered = await recoverExpiredExecutions(twin.database, NOW);
    expect(recovered.map((entry) => entry.run.id).sort()).toEqual(["run-expired", "run-null"]);
    const live = twin.sqlite.prepare("SELECT lease_owner AS owner, outcome FROM content_job_runs WHERE id = 'run-live'").get() as { owner: string; outcome: string };
    expect(live).toEqual({ owner: "live-owner", outcome: "running" });
  });

  it("distinguishes exhausted, recoverable, submitted Editorial exception and archived skip", async () => {
    const seed = (sqlite: Sqlite) => {
      seedJob(sqlite, { id: "job-exhausted" });
      seedRun(sqlite, {
        id: "run-exhausted",
        jobId: "job-exhausted",
        occurrenceKey: "manual:exhausted",
        stage: "manifest_pinned",
        attempt: 5,
        leaseExpiresAt: "2026-12-07T08:59:00Z",
        updatedAt: "2026-12-07T08:40:00Z",
      });
      seedJob(sqlite, { id: "job-quiet-exhausted" });
      seedRun(sqlite, {
        id: "run-quiet-exhausted",
        jobId: "job-quiet-exhausted",
        occurrenceKey: "manual:quiet-exhausted",
        stage: "generation_submitted",
        editorialPostId: null,
        attempt: 5,
        leaseExpiresAt: "2026-12-07T08:59:00Z",
        updatedAt: "2026-12-07T08:41:00Z",
      });
      seedJob(sqlite, { id: "job-recoverable" });
      seedRun(sqlite, {
        id: "run-recoverable",
        jobId: "job-recoverable",
        occurrenceKey: "manual:recoverable",
        stage: "manifest_pinned",
        attempt: 4,
        leaseExpiresAt: "2026-12-07T08:59:00Z",
        updatedAt: "2026-12-07T08:42:00Z",
      });
      seedJob(sqlite, { id: "job-submitted" });
      seedRun(sqlite, {
        id: "run-submitted",
        jobId: "job-submitted",
        occurrenceKey: "manual:submitted",
        stage: "generation_submitted",
        editorialPostId: "post-fixture-1",
        attempt: 9,
        leaseExpiresAt: "2026-12-07T08:59:00Z",
        updatedAt: "2026-12-07T08:43:00Z",
      });
      seedJob(sqlite, { id: "job-archived", state: "archived" });
      seedRun(sqlite, {
        id: "run-archived",
        jobId: "job-archived",
        occurrenceKey: "manual:archived",
        stage: "manifest_pinned",
        attempt: 1,
        leaseExpiresAt: "2026-12-07T08:59:00Z",
        updatedAt: "2026-12-07T08:44:00Z",
      });
    };
    const left = setup();
    const right = setup();
    seed(left.sqlite);
    seed(right.sqlite);

    const { preview } = await previewNoWrites(left.database, left.sqlite, NOW);
    expect(preview.recovery.items).toEqual([
      { runId: "run-exhausted", decision: "exhausted" },
      { runId: "run-quiet-exhausted", decision: "exhausted" },
      { runId: "run-recoverable", decision: "recoverable" },
      { runId: "run-submitted", decision: "recoverable" },
      { runId: "run-archived", decision: "skipped" },
    ]);
    expect(preview.recovery.oldestAt).toBe("2026-12-07T08:40:00Z");
    expect(preview.recovery.oldestAgeMs).toBe(20 * MINUTE);

    const recovered = await recoverExpiredExecutions(right.database, NOW);
    const recoveredIds = new Set(recovered.map((entry) => entry.run.id));
    const afterRows = right.sqlite
      .prepare("SELECT id, outcome, reason_code AS reasonCode, lease_owner AS leaseOwner FROM content_job_runs")
      .all() as { id: string; outcome: string; reasonCode: string | null; leaseOwner: string | null }[];
    const byId = new Map(afterRows.map((row) => [row.id, row]));
    const actual = preview.recovery.items.map((item) => {
      const row = byId.get(item.runId)!;
      let decision: "recoverable" | "exhausted" | "skipped";
      if (recoveredIds.has(item.runId)) decision = "recoverable";
      else if (row.outcome === "failed" && row.reasonCode === "attempts_exhausted") decision = "exhausted";
      else decision = "skipped";
      return { runId: item.runId, decision };
    });
    expect(actual).toEqual(preview.recovery.items);
    // The skipped archived run was not touched by recovery.
    expect(byId.get("run-archived")).toMatchObject({ outcome: "running", leaseOwner: null });
  });

  it("uses one extra row for the recovery hasMore flag and obeys custom page limits", async () => {
    const { database, sqlite } = setup();
    const oldestUpdate = NOW - 12 * MINUTE;
    for (let index = 0; index < 12; index += 1) {
      seedJob(sqlite, { id: `recovery-job-${String(index).padStart(2, "0")}` });
      seedRun(sqlite, {
        id: `recovery-run-${String(index).padStart(2, "0")}`,
        jobId: `recovery-job-${String(index).padStart(2, "0")}`,
        occurrenceKey: `manual:recovery-${index}`,
        stage: "manifest_pinned",
        leaseOwner: "expired-owner",
        leaseExpiresAt: "2026-12-07T08:59:00Z",
        updatedAt: isoInstant(oldestUpdate + index * 1000),
      });
    }

    const defaults = await previewNoWrites(database, sqlite, NOW);
    expect(defaults.preview.recovery.items).toHaveLength(10);
    expect(defaults.preview.recovery.hasMore).toBe(true);
    expect(defaults.preview.recovery.oldestAt).toBe(isoInstant(oldestUpdate));
    expect(defaults.preview.recovery.oldestAgeMs).toBe(12 * MINUTE);
    // 1 due scan + 1 recovery scan + 10 job-state reads.
    expect(defaults.reads).toBe(12);

    const three = await previewNoWrites(database, sqlite, NOW, { recovery: 3 });
    expect(three.preview.recovery.items).toHaveLength(3);
    expect(three.preview.recovery.hasMore).toBe(true);
    expect(three.preview.recovery.oldestAt).toBe(isoInstant(oldestUpdate));
    expect(three.preview.recovery.oldestAgeMs).toBe(12 * MINUTE);

    const all = await previewNoWrites(database, sqlite, NOW, { recovery: 12 });
    expect(all.preview.recovery.items).toHaveLength(12);
    expect(all.preview.recovery.hasMore).toBe(false);

    const zero = await previewNoWrites(database, sqlite, NOW, { recovery: 0 });
    expect(zero.preview.recovery.items).toEqual([]);
    expect(zero.preview.recovery.hasMore).toBe(true);
    expect(zero.preview.recovery.oldestAt).toBe(isoInstant(oldestUpdate));
  });
});

describe("500 simultaneous slots simulation", () => {
  it("exposes the one-page-per-minute capacity gap without generating anything", async () => {
    const { database, sqlite } = setup();
    const dueMs = NOW;
    const total = 500;
    const insert = sqlite.prepare(
      `INSERT INTO content_jobs
        (id, customer_id, content_kind, instruction, subject, locales_json, destination_ref,
         target_json, schedule_kind, cron, once_at, timezone, next_due_at, delivery, state,
         revision, missed_slots, created_by, created_at, updated_at)
       VALUES (?, 'tenant-a', 'article', 'Fixture simulation', NULL, '["en"]', 'fixture-site',
         NULL, 'once', NULL, ?, 'UTC', ?, 'draft', 'active', 1, 0, 'fixture-owner',
         '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`,
    );
    for (let index = 0; index < total; index += 1) {
      insert.run(`sim-${String(index).padStart(3, "0")}`, DUE_AT, DUE_AT);
    }

    const counting = instrument(database, false);
    const ticks: {
      minute: number;
      now: string;
      claimed: number;
      missed: number;
      blocked: number;
      backlog: number;
      maxAdmittedLagMs: number;
    }[] = [];
    let firstAdmissionMinute: number | null = null;
    let lastAdmissionMinute: number | null = null;
    let totalClaimed = 0;
    let totalMissed = 0;
    let oldestAdmittedLagMs = 0;

    for (let minute = 0; minute <= 30; minute += 1) {
      const nowMs = dueMs + minute * MINUTE;
      const pendingBefore = (
        sqlite
          .prepare("SELECT COUNT(*) AS n FROM content_jobs WHERE state = 'active' AND next_due_at IS NOT NULL AND next_due_at <= ?")
          .get(isoInstant(nowMs)) as { n: number }
      ).n;
      if (pendingBefore === 0) break;

      const result = await claimDueOccurrences(counting.database, nowMs, 20);
      let maxAdmittedLagMs = 0;
      for (const claim of result.claims) {
        const lag = nowMs - Date.parse(claim.job.nextDueAt!);
        maxAdmittedLagMs = Math.max(maxAdmittedLagMs, lag);
        oldestAdmittedLagMs = Math.max(oldestAdmittedLagMs, lag);
      }
      if (result.claims.length > 0) {
        if (firstAdmissionMinute === null) firstAdmissionMinute = minute;
        lastAdmissionMinute = minute;
      }
      totalClaimed += result.claims.length;
      totalMissed += result.missed;
      const backlog = (
        sqlite
          .prepare("SELECT COUNT(*) AS n FROM content_jobs WHERE state = 'active' AND next_due_at IS NOT NULL AND next_due_at <= ?")
          .get(isoInstant(nowMs)) as { n: number }
      ).n;
      ticks.push({
        minute,
        now: isoInstant(nowMs),
        claimed: result.claims.length,
        missed: result.missed,
        blocked: result.blocked,
        backlog,
        maxAdmittedLagMs,
      });
    }

    const queries = counting.stats();
    const runOutcomes = sqlite
      .prepare("SELECT outcome, COUNT(*) AS n FROM content_job_runs GROUP BY outcome ORDER BY outcome")
      .all() as { outcome: string; n: number }[];
    const generated = (
      sqlite
        .prepare("SELECT COUNT(*) AS n FROM content_job_runs WHERE editorial_post_id IS NOT NULL OR stage != 'claimed'")
        .get() as { n: number }
    ).n;

    console.log(
      "content-job-shadow simulation:",
      JSON.stringify({
        slots: total,
        tickIntervalMs: MINUTE,
        totalClaimed,
        totalMissed,
        firstAdmissionAt: firstAdmissionMinute === null ? null : isoInstant(dueMs + firstAdmissionMinute * MINUTE),
        lastAdmissionAt: lastAdmissionMinute === null ? null : isoInstant(dueMs + lastAdmissionMinute * MINUTE),
        oldestAdmittedLagMs,
        ticks: ticks.map((tick) => ({
          minute: tick.minute,
          claimed: tick.claimed,
          missed: tick.missed,
          backlog: tick.backlog,
          maxAdmittedLagMs: tick.maxAdmittedLagMs,
        })),
        queries,
        queriesPerFullPage: ticks.length ? (queries.reads + queries.writes) / ticks.length : 0,
        runOutcomes,
        generatedRuns: generated,
      }),
    );

    expect(totalClaimed).toBe(320);
    expect(totalMissed).toBe(180);
    expect(firstAdmissionMinute).toBe(0);
    expect(lastAdmissionMinute).toBe(15);
    expect(oldestAdmittedLagMs).toBe(DUE_LATENESS_MS);
    expect(ticks).toHaveLength(25);
    expect(ticks[0]).toMatchObject({ minute: 0, claimed: 20, missed: 0, backlog: 480 });
    expect(ticks[15]).toMatchObject({ minute: 15, claimed: 20, missed: 0, backlog: 180 });
    expect(ticks[16]).toMatchObject({ minute: 16, claimed: 0, missed: 20, backlog: 160 });
    expect(ticks[24]).toMatchObject({ minute: 24, claimed: 0, missed: 20, backlog: 0 });
    expect(ticks.every((tick) => tick.blocked === 0)).toBe(true);
    expect(runOutcomes).toEqual([
      { outcome: "missed", n: 180 },
      { outcome: "running", n: 320 },
    ]);
    expect(generated).toBe(0);
    // 25 ticks x (1 scan + 20 rows x 4 statements) = 2025 D1 statements, 81 per full page.
    expect(queries.reads + queries.writes).toBe(2025);
  });
});
