import { describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { createRequire } from "node:module";

import { isoInstant } from "@/lib/content-job-schedule";
import type { D1Database, D1PreparedStatement, D1Result, D1Value } from "@/lib/d1";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * Phase 1 step 3 local proof only; not production claim SQL or a migration.
 *
 * This exercises one atomic admission of one one-off article draft slot on the real migrated
 * fixture tables plus test-local dispatch and cursor tables. All guarded SQL is sent as one
 * D1 transactional batch without inspecting intermediate results. A local better-sqlite3 wrapper
 * gives the batch transaction and rollback-injection semantics D1 promises.
 *
 * Limitations: in-memory SQLite through better-sqlite3 has no D1 latency, CPU, row/byte cost or
 * workerd batch behaviour; dispatch/cursor DDL and SQL are test-local, not production code; only
 * one one-off article draft slot is modelled, with no recurring next occurrence, multi-customer
 * rotation, page claiming, recovery, orphan reconciliation, queue or Workflow runtime; the
 * blocking-hold reason set is copied into local SQL; no external call, queue send or Workflow
 * dispatch is made, and the pending dispatch row is only persisted, never sent.
 */

type Sqlite = Database.Database;

const NOW_MS = Date.parse("2026-12-07T09:00:00Z");
const NOW = isoInstant(NOW_MS);
const DUE_AT = NOW;
const LEASE_EXPIRES_AT = isoInstant(NOW_MS + 10 * 60_000);
const CURSOR_NAME = "admission";
const BLOCKING_HOLD_CODES = [
  "owner_facts_missing",
  "owner_facts_unconfirmed",
  "evidence_gap",
  "evidence_empty",
  "destination_setup_required",
  "destination_not_mapped",
  "editorial_tenant_unmapped",
  "editorial_auth",
  "editorial_invalid_brief",
  "generation_key_conflict",
  "destination_schema_unsupported",
  "destination_draft_unsupported",
  "destination_publish_unsupported",
  "destination_revision_conflict",
  "artifact_unassessed",
  "artifact_held",
  "locale_not_delivered",
  "destination_locale_unmapped",
  "approval_required",
  "approval_stale",
  "blocked_by_open_hold",
]
  .map((code) => `'${code}'`)
  .join(", ");

class LocalStatement implements D1PreparedStatement {
  constructor(
    private readonly sqlite: Sqlite,
    private readonly sql: string,
    private readonly values: D1Value[] = [],
  ) {}

  bind(...values: D1Value[]): D1PreparedStatement {
    return new LocalStatement(this.sqlite, this.sql, values);
  }

  async first<T = Record<string, unknown>>(): Promise<T | null> {
    return (this.sqlite.prepare(this.sql).get(...(this.values as never[])) as T | undefined) ?? null;
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return {
      results: this.sqlite.prepare(this.sql).all(...(this.values as never[])) as T[],
      success: true,
      meta: {},
    };
  }

  async run(): Promise<D1Result> {
    return this.executeRun();
  }

  executeRun(): D1Result {
    const info = this.sqlite.prepare(this.sql).run(...(this.values as never[]));
    return { results: [], success: true, meta: { changes: info.changes, last_row_id: Number(info.lastInsertRowid) } };
  }
}

/** A D1-compatible batch over one SQLite transaction, with an optional injected failure after a write. */
class TransactionalSqliteD1 implements D1Database {
  failAfterWrite: number | null = null;

  constructor(private readonly sqlite: Sqlite) {}

  prepare(query: string): D1PreparedStatement {
    return new LocalStatement(this.sqlite, query);
  }

  async batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    const locals = statements.map((statement) => {
      if (!(statement instanceof LocalStatement)) throw new Error("batch only accepts statements prepared by this database");
      return statement;
    });
    return this.sqlite.transaction(() => {
      const results: D1Result<T>[] = [];
      locals.forEach((statement, index) => {
        results.push(statement.executeRun() as D1Result<T>);
        if (this.failAfterWrite === index) throw new Error(`injected batch failure after write ${index + 1}`);
      });
      return results;
    })();
  }
}

type MiniflareD1Meta = {
  served_by?: string;
  duration?: number;
  changes?: number;
  last_row_id?: number;
  changed_db?: boolean;
  size_after?: number;
  rows_read?: number;
  rows_written?: number;
};

type MiniflareD1Result<T = Record<string, unknown>> = {
  results: T[];
  success: boolean;
  meta: MiniflareD1Meta;
};

type MiniflareD1Statement = {
  bind(...values: D1Value[]): MiniflareD1Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<MiniflareD1Result<T>>;
  run(): Promise<MiniflareD1Result>;
};

type MiniflareD1Session = {
  prepare(query: string): MiniflareD1Statement;
  batch<T = Record<string, unknown>>(statements: MiniflareD1Statement[]): Promise<MiniflareD1Result<T>[]>;
};

type MiniflareRuntime = {
  getD1Database(bindingName: string): Promise<MiniflareD1Session>;
  dispose(): Promise<void>;
};

type MiniflareModule = {
  Miniflare: new (options: unknown) => MiniflareRuntime;
  convertV4MiniflareOptions: (options: Record<string, unknown>) => unknown;
};

type BatchMetric = {
  batch: number;
  statement: number;
  servedBy?: string;
  duration?: number;
  changes?: number;
  rowsRead?: number;
  rowsWritten?: number;
  changedDb?: boolean;
  sizeAfter?: number;
};

class MiniflareStatement implements D1PreparedStatement {
  constructor(readonly raw: MiniflareD1Statement) {}

  bind(...values: D1Value[]): D1PreparedStatement {
    return new MiniflareStatement(this.raw.bind(...values));
  }

  first<T = Record<string, unknown>>(): Promise<T | null> {
    return this.raw.first<T>();
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const result = await this.raw.all<T>();
    return {
      results: result.results,
      success: result.success,
      meta: { changes: result.meta.changes, last_row_id: result.meta.last_row_id },
    };
  }

  async run(): Promise<D1Result> {
    const result = await this.raw.run();
    return {
      results: [],
      success: result.success,
      meta: { changes: result.meta.changes, last_row_id: result.meta.last_row_id },
    };
  }
}

/** Local workerd D1 over Miniflare; records the per-statement batch meta Miniflare exposes. */
class MiniflareBackedD1 implements D1Database {
  readonly batchMetrics: BatchMetric[] = [];
  private batchCount = 0;

  constructor(private readonly db: MiniflareD1Session) {}

  prepare(query: string): D1PreparedStatement {
    return new MiniflareStatement(this.db.prepare(query));
  }

  async batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    const rawStatements = statements.map((statement) => {
      if (!(statement instanceof MiniflareStatement)) {
        throw new Error("batch only accepts statements prepared by this database");
      }
      return statement.raw;
    });
    const results = await this.db.batch<T>(rawStatements);
    const batch = ++this.batchCount;
    results.forEach((result, index) => {
      this.batchMetrics.push({
        batch,
        statement: index + 1,
        servedBy: result.meta.served_by,
        duration: result.meta.duration,
        changes: result.meta.changes,
        rowsRead: result.meta.rows_read,
        rowsWritten: result.meta.rows_written,
        changedDb: result.meta.changed_db,
        sizeAfter: result.meta.size_after,
      });
    });
    return results.map((result) => ({
      results: result.results,
      success: result.success,
      meta: { changes: result.meta.changes, last_row_id: result.meta.last_row_id },
    }));
  }
}

type Candidate = {
  jobId: string;
  customerId: string;
  revision: number;
  dueAt: string;
  cursorName: string;
  cursorSequence: number;
};

function createLocalSchema(sqlite: Sqlite): void {
  sqlite.exec(`
    CREATE TABLE content_dispatch (
      run_id         TEXT PRIMARY KEY REFERENCES content_job_runs(id),
      instance_id    TEXT UNIQUE NOT NULL,
      state          TEXT NOT NULL CHECK (state IN ('pending', 'sent', 'started', 'uncertain', 'held')),
      attempt        INTEGER NOT NULL DEFAULT 1,
      next_attempt_at TEXT,
      claim_token    TEXT,
      claim_until    TEXT,
      last_code      TEXT,
      updated_at     TEXT NOT NULL
    );
    CREATE INDEX content_dispatch_pending ON content_dispatch(state, next_attempt_at);
    CREATE TABLE content_sweep_cursor (
      name             TEXT PRIMARY KEY,
      due_at           TEXT,
      last_customer_id TEXT,
      sequence         INTEGER NOT NULL DEFAULT 0
    );
  `);
}

function seedJob(
  sqlite: Sqlite,
  options: { id?: string; state?: "active" | "paused" | "archived"; revision?: number } = {},
): void {
  const id = options.id ?? "job-a";
  sqlite
    .prepare(
      `INSERT INTO content_jobs
        (id, customer_id, content_kind, instruction, subject, locales_json, destination_ref,
         target_json, schedule_kind, cron, once_at, timezone, next_due_at, delivery, state,
         revision, missed_slots, created_by, created_at, updated_at)
       VALUES (?, 'tenant-a', 'article', 'Fixture instruction', NULL, '["en"]', 'fixture-site',
         NULL, 'once', NULL, ?, 'UTC', ?, 'draft', ?, ?, 0, 'fixture-owner',
         '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`,
    )
    .run(id, DUE_AT, DUE_AT, options.state ?? "active", options.revision ?? 1);
}

function seedCursor(sqlite: Sqlite, sequence = 0): void {
  sqlite
    .prepare("INSERT INTO content_sweep_cursor (name, due_at, last_customer_id, sequence) VALUES (?, NULL, NULL, ?)")
    .run(CURSOR_NAME, sequence);
}

function seedHeldRun(sqlite: Sqlite, input: { id?: string; jobId?: string; reasonCode: string }): void {
  const id = input.id ?? "held-run";
  sqlite
    .prepare(
      `INSERT INTO content_job_runs
        (id, job_id, definition_revision, definition_json, occurrence_key, trigger, stage, outcome,
         reason_code, attempt, generation_key, created_at, updated_at, finished_at)
       VALUES (?, ?, 1, '{}', 'slot:2026-12-07T08:00:00Z', 'schedule', 'held', 'held', ?, 1, ?, ?, ?, ?)`,
    )
    .run(id, input.jobId ?? "job-a", input.reasonCode, `gen-${id}`, "2026-12-07T08:50:00Z", "2026-12-07T08:50:00Z", "2026-12-07T08:50:00Z");
}

function setup(): { sqlite: Sqlite; db: TransactionalSqliteD1 } {
  const { sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a", "fixture-site");
  createLocalSchema(sqlite);
  seedCursor(sqlite);
  seedJob(sqlite);
  return { sqlite, db: new TransactionalSqliteD1(sqlite) };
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

function countRows(sqlite: Sqlite, table: "content_job_runs" | "content_dispatch"): number {
  return (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

const D1_TABLES = [
  "customers",
  "content_jobs",
  "content_job_runs",
  "content_sweep_cursor",
  "content_dispatch",
] as const;

function fixtureD1Schema(sqlite: Sqlite): string[] {
  const placeholders = D1_TABLES.map(() => "?").join(", ");
  const rows = sqlite
    .prepare(
      `SELECT sql FROM sqlite_master
        WHERE sql IS NOT NULL
          AND ((type = 'table' AND name IN (${placeholders}))
            OR (type = 'index' AND tbl_name IN (${placeholders})))
        ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END, rowid`,
    )
    .all(...D1_TABLES, ...D1_TABLES) as { sql: string }[];
  return rows.map((row) => row.sql);
}

async function copyFixtureRows(sqlite: Sqlite, db: D1Database, tables: readonly string[]): Promise<void> {
  for (const table of tables) {
    const rows = sqlite.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all() as Record<string, D1Value>[];
    for (const row of rows) {
      const columns = Object.keys(row);
      const sql = `INSERT INTO "${table}" (${columns.map((column) => `"${column}"`).join(", ")})
        VALUES (${columns.map(() => "?").join(", ")})`;
      await db
        .prepare(sql)
        .bind(...columns.map((column) => row[column] ?? null))
        .run();
    }
  }
}

async function clearD1(db: D1Database): Promise<void> {
  for (const table of [...D1_TABLES].reverse()) {
    await db.prepare(`DELETE FROM "${table}"`).run();
  }
}

async function snapshotD1(db: D1Database): Promise<string> {
  const out: Record<string, unknown[]> = {};
  for (const table of D1_TABLES) {
    out[table] = (await db.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all()).results;
  }
  return JSON.stringify(out);
}

async function countD1(db: D1Database, table: (typeof D1_TABLES)[number]): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>();
  return row?.n ?? 0;
}

function jobRow(sqlite: Sqlite): { state: string; revision: number; nextDueAt: string | null; delivery: string } {
  return sqlite
    .prepare("SELECT state, revision, next_due_at AS nextDueAt, delivery FROM content_jobs WHERE id = 'job-a'")
    .get() as { state: string; revision: number; nextDueAt: string | null; delivery: string };
}

function cursorRow(sqlite: Sqlite): { name: string; dueAt: string | null; lastCustomerId: string | null; sequence: number } {
  return sqlite
    .prepare("SELECT name, due_at AS dueAt, last_customer_id AS lastCustomerId, sequence FROM content_sweep_cursor WHERE name = ?")
    .get(CURSOR_NAME) as { name: string; dueAt: string | null; lastCustomerId: string | null; sequence: number };
}

async function readCandidate(db: D1Database): Promise<Candidate | null> {
  return db
    .prepare(
      `SELECT j.id AS jobId, j.customer_id AS customerId, j.revision AS revision,
              j.next_due_at AS dueAt, c.name AS cursorName, c.sequence AS cursorSequence
         FROM content_jobs j
         JOIN content_sweep_cursor c ON c.name = ?
        WHERE j.state = 'active' AND j.next_due_at IS NOT NULL AND j.next_due_at <= ?
        ORDER BY j.next_due_at, j.id
        LIMIT 1`,
    )
    .bind(CURSOR_NAME, NOW)
    .first<Candidate>();
}

const INSERT_RUN_SQL = `
INSERT INTO content_job_runs
  (id, job_id, definition_revision, definition_json, occurrence_key, trigger, stage, outcome,
   lease_owner, lease_expires_at, attempt, generation_key, created_at, updated_at)
SELECT ?, j.id, j.revision,
       json_object('jobId', j.id, 'customerId', j.customer_id, 'contentKind', j.content_kind,
                   'definitionRevision', j.revision, 'destinationRef', j.destination_ref,
                   'delivery', j.delivery, 'scheduleKind', j.schedule_kind, 'timezone', j.timezone),
       'slot:' || j.next_due_at, 'schedule', 'claimed', 'running',
       ?, ?, 1, ?, ?, ?
  FROM content_jobs j
 WHERE j.id = ?
   AND j.content_kind = 'article' AND j.delivery = 'draft' AND j.schedule_kind = 'once'
   AND j.state = 'active'
   AND j.revision = ?
   AND j.next_due_at = ?
   AND EXISTS (SELECT 1 FROM content_sweep_cursor c WHERE c.name = ? AND c.sequence = ?)
   AND NOT EXISTS (
     SELECT 1 FROM content_job_runs r
      WHERE r.job_id = j.id
        AND r.definition_revision = j.revision
        AND r.occurrence_key = 'slot:' || j.next_due_at
   )
   AND NOT EXISTS (
     SELECT 1 FROM content_job_runs h
      WHERE h.id = (
        SELECT r.id FROM content_job_runs r
         WHERE r.job_id = j.id AND r.outcome != 'missed'
         ORDER BY r.created_at DESC, r.id DESC
         LIMIT 1
      )
        AND h.outcome = 'held'
        AND h.reason_code IN (${BLOCKING_HOLD_CODES})
   )
`;

const INSERT_DISPATCH_SQL = `
INSERT INTO content_dispatch (run_id, instance_id, state, attempt, next_attempt_at, updated_at)
SELECT r.id, 'article-v1-' || r.id, 'pending', 1, ?, ?
  FROM content_job_runs r
  JOIN content_jobs j ON j.id = r.job_id
 WHERE r.id = ?
   AND r.job_id = ?
   AND r.definition_revision = ?
   AND r.occurrence_key = 'slot:' || ?
   AND r.lease_owner = ?
   AND j.state = 'active'
   AND j.revision = ?
   AND j.next_due_at = ?
   AND EXISTS (SELECT 1 FROM content_sweep_cursor c WHERE c.name = ? AND c.sequence = ?)
`;

const CLEAR_DUE_SQL = `
UPDATE content_jobs
   SET next_due_at = NULL, updated_at = ?
 WHERE id = ?
   AND state = 'active'
   AND revision = ?
   AND next_due_at = ?
   AND EXISTS (SELECT 1 FROM content_sweep_cursor c WHERE c.name = ? AND c.sequence = ?)
   AND EXISTS (
     SELECT 1 FROM content_job_runs r
      WHERE r.id = ?
        AND r.job_id = content_jobs.id
        AND r.definition_revision = content_jobs.revision
        AND r.occurrence_key = 'slot:' || content_jobs.next_due_at
        AND r.lease_owner = ?
   )
`;

const ADVANCE_CURSOR_SQL = `
UPDATE content_sweep_cursor
   SET due_at = ?, last_customer_id = ?, sequence = sequence + 1
 WHERE name = ?
   AND sequence = ?
   AND EXISTS (
     SELECT 1 FROM content_job_runs r
      WHERE r.id = ?
        AND r.job_id = ?
        AND r.definition_revision = ?
        AND r.occurrence_key = 'slot:' || ?
        AND r.lease_owner = ?
   )
`;

type AdmissionResult = { changes: number[]; admitted: boolean; existingRunId: string | null };

/**
 * Build and send every guarded statement in one transactional batch. No statement depends on a
 * result read back during the transaction; duplicate collisions are reread only after it commits.
 */
async function admit(
  db: D1Database,
  input: { candidate: Candidate; runId: string; claimToken?: string; now?: string; leaseExpiresAt?: string },
): Promise<AdmissionResult> {
  const { candidate, runId } = input;
  const now = input.now ?? NOW;
  const claimToken = input.claimToken ?? `slot:${runId}`;
  const leaseExpiresAt = input.leaseExpiresAt ?? LEASE_EXPIRES_AT;
  const occurrenceKey = `slot:${candidate.dueAt}`;

  const statements = [
    db
      .prepare(INSERT_RUN_SQL)
      .bind(
        runId,
        claimToken,
        leaseExpiresAt,
        `article-v1-${runId}`,
        now,
        now,
        candidate.jobId,
        candidate.revision,
        candidate.dueAt,
        candidate.cursorName,
        candidate.cursorSequence,
      ),
    db
      .prepare(INSERT_DISPATCH_SQL)
      .bind(
        now,
        now,
        runId,
        candidate.jobId,
        candidate.revision,
        candidate.dueAt,
        claimToken,
        candidate.revision,
        candidate.dueAt,
        candidate.cursorName,
        candidate.cursorSequence,
      ),
    db
      .prepare(CLEAR_DUE_SQL)
      .bind(
        now,
        candidate.jobId,
        candidate.revision,
        candidate.dueAt,
        candidate.cursorName,
        candidate.cursorSequence,
        runId,
        claimToken,
      ),
    db
      .prepare(ADVANCE_CURSOR_SQL)
      .bind(
        candidate.dueAt,
        candidate.customerId,
        candidate.cursorName,
        candidate.cursorSequence,
        runId,
        candidate.jobId,
        candidate.revision,
        candidate.dueAt,
        claimToken,
      ),
  ];

  const results = await db.batch(statements);
  const changes = results.map((result) => result.meta.changes ?? 0);
  if (changes[0] === 0) {
    const existing = await db
      .prepare("SELECT id FROM content_job_runs WHERE job_id = ? AND definition_revision = ? AND occurrence_key = ?")
      .bind(candidate.jobId, candidate.revision, occurrenceKey)
      .first<{ id: string }>();
    return { changes, admitted: false, existingRunId: existing?.id ?? null };
  }
  return { changes, admitted: changes.every((change) => change === 1), existingRunId: null };
}

describe("content-job atomic admission (test-local SQL)", () => {
  it("rolls back admission if another run already owns the instance ID", async () => {
    const { sqlite, db } = setup();
    seedHeldRun(sqlite, { reasonCode: "editorial_timeout" });
    sqlite.prepare(`INSERT INTO content_dispatch (run_id, instance_id, state, updated_at)
      VALUES ('held-run', 'article-v1-run-new', 'held', ?)`).run(NOW);
    const candidate = await readCandidate(db);
    const before = snapshot(sqlite);
    await expect(admit(db, { candidate: candidate!, runId: "run-new" })).rejects.toThrow(/UNIQUE constraint failed: content_dispatch.instance_id/);
    expect(snapshot(sqlite)).toBe(before);
  });

  it("atomically claims the run, inserts one pending intent, clears due and advances the cursor", async () => {
    const { sqlite, db } = setup();
    const candidate = await readCandidate(db);
    expect(candidate).not.toBeNull();

    const result = await admit(db, { candidate: candidate!, runId: "run-new" });
    expect(result).toEqual({ changes: [1, 1, 1, 1], admitted: true, existingRunId: null });

    const runs = sqlite
      .prepare(
        `SELECT id, job_id AS jobId, definition_revision AS definitionRevision, definition_json AS definitionJson,
                occurrence_key AS occurrenceKey, trigger, stage, outcome, lease_owner AS leaseOwner,
                lease_expires_at AS leaseExpiresAt, generation_key AS generationKey
           FROM content_job_runs`,
      )
      .all() as {
      id: string;
      jobId: string;
      definitionRevision: number;
      definitionJson: string;
      occurrenceKey: string;
      trigger: string;
      stage: string;
      outcome: string;
      leaseOwner: string;
      leaseExpiresAt: string;
      generationKey: string;
    }[];
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      id: "run-new",
      jobId: "job-a",
      definitionRevision: 1,
      occurrenceKey: `slot:${DUE_AT}`,
      trigger: "schedule",
      stage: "claimed",
      outcome: "running",
      leaseOwner: "slot:run-new",
      leaseExpiresAt: LEASE_EXPIRES_AT,
      generationKey: "article-v1-run-new",
    });
    expect(JSON.parse(runs[0]!.definitionJson)).toMatchObject({
      jobId: "job-a",
      customerId: "tenant-a",
      contentKind: "article",
      definitionRevision: 1,
      delivery: "draft",
    });

    const dispatches = sqlite
      .prepare(
        `SELECT run_id AS runId, instance_id AS instanceId, state, attempt, next_attempt_at AS nextAttemptAt,
                claim_token AS claimToken, updated_at AS updatedAt
           FROM content_dispatch`,
      )
      .all() as {
      runId: string;
      instanceId: string;
      state: string;
      attempt: number;
      nextAttemptAt: string;
      claimToken: string | null;
      updatedAt: string;
    }[];
    expect(dispatches).toEqual([
      {
        runId: "run-new",
        instanceId: "article-v1-run-new",
        state: "pending",
        attempt: 1,
        nextAttemptAt: NOW,
        claimToken: null,
        updatedAt: NOW,
      },
    ]);
    expect(jobRow(sqlite)).toEqual({ state: "active", revision: 1, nextDueAt: null, delivery: "draft" });
    expect(cursorRow(sqlite)).toEqual({ name: CURSOR_NAME, dueAt: DUE_AT, lastCustomerId: "tenant-a", sequence: 1 });
  });

  it.each([
    {
      name: "stale active-definition revision",
      mutate: (sqlite: Sqlite) =>
        sqlite.prepare("UPDATE content_jobs SET revision = 2, updated_at = ? WHERE id = 'job-a'").run(NOW),
    },
    {
      name: "moved due instant",
      mutate: (sqlite: Sqlite) =>
        sqlite.prepare("UPDATE content_jobs SET next_due_at = '2026-12-07T09:01:00Z', updated_at = ? WHERE id = 'job-a'").run(NOW),
    },
    {
      name: "paused job",
      mutate: (sqlite: Sqlite) =>
        sqlite.prepare("UPDATE content_jobs SET state = 'paused', updated_at = ? WHERE id = 'job-a'").run(NOW),
    },
    {
      name: "stale cursor sequence",
      mutate: (sqlite: Sqlite) =>
        sqlite.prepare("UPDATE content_sweep_cursor SET sequence = sequence + 1 WHERE name = ?").run(CURSOR_NAME),
    },
  ])("rejects $name with zero writes", async ({ mutate }) => {
    const { sqlite, db } = setup();
    const candidate = await readCandidate(db);
    expect(candidate).not.toBeNull();
    mutate(sqlite);

    const before = snapshot(sqlite);
    const result = await admit(db, { candidate: candidate!, runId: "run-rejected" });
    expect(result).toEqual({ changes: [0, 0, 0, 0], admitted: false, existingRunId: null });
    expect(snapshot(sqlite)).toBe(before);
    expect(countRows(sqlite, "content_job_runs")).toBe(0);
    expect(countRows(sqlite, "content_dispatch")).toBe(0);
  });

  it("rejects an occurrence whose latest run is a blocking hold", async () => {
    const { sqlite, db } = setup();
    seedHeldRun(sqlite, { id: "held-latest", reasonCode: "evidence_empty" });
    const candidate = await readCandidate(db);
    expect(candidate).not.toBeNull();

    const before = snapshot(sqlite);
    const result = await admit(db, { candidate: candidate!, runId: "run-blocked" });
    expect(result).toEqual({ changes: [0, 0, 0, 0], admitted: false, existingRunId: null });
    expect(snapshot(sqlite)).toBe(before);
    expect(sqlite.prepare("SELECT id, outcome, reason_code AS reasonCode FROM content_job_runs").all()).toEqual([
      { id: "held-latest", outcome: "held", reasonCode: "evidence_empty" },
    ]);
    expect(countRows(sqlite, "content_dispatch")).toBe(0);
  });

  it("lets one competing snapshot claim and makes the other a no-op that rereads the existing run", async () => {
    const { sqlite, db } = setup();
    const snapshotA = await readCandidate(db);
    const snapshotB = await readCandidate(db);
    expect(snapshotA).not.toBeNull();
    expect(snapshotB).toEqual(snapshotA);

    const first = await admit(db, { candidate: snapshotA!, runId: "run-a" });
    const second = await admit(db, { candidate: snapshotB!, runId: "run-b" });

    expect(first).toEqual({ changes: [1, 1, 1, 1], admitted: true, existingRunId: null });
    expect(second).toEqual({ changes: [0, 0, 0, 0], admitted: false, existingRunId: "run-a" });
    expect(sqlite.prepare("SELECT id FROM content_job_runs ORDER BY id").all()).toEqual([{ id: "run-a" }]);
    expect(sqlite.prepare("SELECT run_id AS runId, state FROM content_dispatch").all()).toEqual([
      { runId: "run-a", state: "pending" },
    ]);
    expect(jobRow(sqlite).nextDueAt).toBeNull();
    expect(cursorRow(sqlite)).toMatchObject({ sequence: 1, dueAt: DUE_AT, lastCustomerId: "tenant-a" });
  });

  it.each([0, 1, 2, 3])(
    "rolls back all writes when injected failure hits after write %i, then retries to one claim",
    async (failAfterWrite) => {
      const { sqlite, db } = setup();
      const candidate = await readCandidate(db);
      expect(candidate).not.toBeNull();
      const before = snapshot(sqlite);

      db.failAfterWrite = failAfterWrite;
      await expect(admit(db, { candidate: candidate!, runId: "run-retry" })).rejects.toThrow(
        `injected batch failure after write ${failAfterWrite + 1}`,
      );
      expect(snapshot(sqlite)).toBe(before);
      expect(sqlite.inTransaction).toBe(false);
      expect(countRows(sqlite, "content_job_runs")).toBe(0);
      expect(countRows(sqlite, "content_dispatch")).toBe(0);

      db.failAfterWrite = null;
      const retry = await admit(db, { candidate: candidate!, runId: "run-retry" });
      expect(retry).toEqual({ changes: [1, 1, 1, 1], admitted: true, existingRunId: null });
      expect(countRows(sqlite, "content_job_runs")).toBe(1);
      expect(countRows(sqlite, "content_dispatch")).toBe(1);
      expect(jobRow(sqlite).nextDueAt).toBeNull();
      expect(cursorRow(sqlite)).toMatchObject({ sequence: 1, dueAt: DUE_AT, lastCustomerId: "tenant-a" });
    },
  );

  it("survives restart after commit before send with one pending intent and no duplicate claim", async () => {
    const { sqlite, db } = setup();
    const candidate = await readCandidate(db);
    expect(candidate).not.toBeNull();
    const committed = await admit(db, { candidate: candidate!, runId: "run-committed" });
    expect(committed).toEqual({ changes: [1, 1, 1, 1], admitted: true, existingRunId: null });

    // A fresh wrapper and fresh reads stand in for a restarted invocation before any send.
    const restarted = new TransactionalSqliteD1(sqlite);
    const pending = await restarted
      .prepare(
        `SELECT run_id AS runId, instance_id AS instanceId, state, attempt, next_attempt_at AS nextAttemptAt
           FROM content_dispatch WHERE state = 'pending'`,
      )
      .all<{ runId: string; instanceId: string; state: string; attempt: number; nextAttemptAt: string }>();
    expect(pending.results).toEqual([
      {
        runId: "run-committed",
        instanceId: "article-v1-run-committed",
        state: "pending",
        attempt: 1,
        nextAttemptAt: NOW,
      },
    ]);
    expect(await readCandidate(restarted)).toBeNull();

    // Replaying the old snapshot (with a fresh local run ID) cannot add a second run or intent.
    const replay = await admit(restarted, { candidate: candidate!, runId: "run-after-restart" });
    expect(replay).toEqual({ changes: [0, 0, 0, 0], admitted: false, existingRunId: "run-committed" });
    expect(countRows(sqlite, "content_job_runs")).toBe(1);
    expect(countRows(sqlite, "content_dispatch")).toBe(1);
    expect(sqlite.prepare("SELECT state FROM content_dispatch").get()).toEqual({ state: "pending" });
    expect(cursorRow(sqlite).sequence).toBe(1);
  });

  it("runs the admission batch on local Miniflare D1 through replay, collision rollback and retry", async () => {
    const { Miniflare, convertV4MiniflareOptions } = createRequire(import.meta.url)("miniflare") as MiniflareModule;
    const mf = new Miniflare(
      convertV4MiniflareOptions({
        modules: true,
        script: "export default { async fetch() { return new Response('ok'); } };",
        compatibilityDate: "2026-09-08",
        d1Databases: { DB: "content-job-atomic-admission-test" },
        telemetry: { enabled: false },
      }),
    );

    try {
      const d1 = new MiniflareBackedD1(await mf.getD1Database("DB"));
      for (const sql of fixtureD1Schema(setup().sqlite)) await d1.prepare(sql).run();

      // Four-write batch commits on real local D1; replaying its snapshot is a zero-write no-op.
      await copyFixtureRows(setup().sqlite, d1, D1_TABLES);
      const candidate = await readCandidate(d1);
      expect(candidate).not.toBeNull();
      const first = await admit(d1, { candidate: candidate!, runId: "run-a" });
      expect(first).toEqual({ changes: [1, 1, 1, 1], admitted: true, existingRunId: null });
      const committed = await snapshotD1(d1);
      expect(await countD1(d1, "content_job_runs")).toBe(1);
      expect(await countD1(d1, "content_dispatch")).toBe(1);
      expect(
        await d1
          .prepare(
            `SELECT run_id AS runId, instance_id AS instanceId, state, attempt, next_attempt_at AS nextAttemptAt
               FROM content_dispatch`,
          )
          .all(),
      ).toEqual({
        results: [
          {
            runId: "run-a",
            instanceId: "article-v1-run-a",
            state: "pending",
            attempt: 1,
            nextAttemptAt: NOW,
          },
        ],
        success: true,
        meta: expect.any(Object),
      });
      expect(await d1.prepare("SELECT next_due_at AS nextDueAt FROM content_jobs WHERE id = 'job-a'").first()).toEqual({
        nextDueAt: null,
      });
      expect(
        await d1
          .prepare("SELECT due_at AS dueAt, last_customer_id AS lastCustomerId, sequence FROM content_sweep_cursor WHERE name = ?")
          .bind(CURSOR_NAME)
          .first(),
      ).toEqual({ dueAt: DUE_AT, lastCustomerId: "tenant-a", sequence: 1 });

      const replay = await admit(d1, { candidate: candidate!, runId: "run-b" });
      expect(replay).toEqual({ changes: [0, 0, 0, 0], admitted: false, existingRunId: "run-a" });
      expect(await snapshotD1(d1)).toBe(committed);
      expect(await countD1(d1, "content_job_runs")).toBe(1);
      expect(await countD1(d1, "content_dispatch")).toBe(1);

      // A real D1 UNIQUE constraint failure rolls back the first write, then the retry admits cleanly.
      await clearD1(d1);
      const collisionFixture = setup().sqlite;
      seedHeldRun(collisionFixture, { reasonCode: "editorial_timeout" });
      collisionFixture
        .prepare(
          `INSERT INTO content_dispatch (run_id, instance_id, state, updated_at)
           VALUES ('held-run', 'article-v1-run-new', 'held', ?)`,
        )
        .run(NOW);
      await copyFixtureRows(collisionFixture, d1, D1_TABLES);
      const retryCandidate = await readCandidate(d1);
      expect(retryCandidate).not.toBeNull();
      const beforeCollision = await snapshotD1(d1);

      await expect(admit(d1, { candidate: retryCandidate!, runId: "run-new" })).rejects.toThrow(
        /UNIQUE constraint failed: content_dispatch\.instance_id/,
      );
      expect(await snapshotD1(d1)).toBe(beforeCollision);
      expect(await countD1(d1, "content_job_runs")).toBe(1);
      expect(await countD1(d1, "content_dispatch")).toBe(1);
      expect(await d1.prepare("SELECT id FROM content_job_runs WHERE id = 'run-new'").first()).toBeNull();

      await d1.prepare("DELETE FROM content_dispatch WHERE run_id = 'held-run'").run();
      const retry = await admit(d1, { candidate: retryCandidate!, runId: "run-new" });
      expect(retry).toEqual({ changes: [1, 1, 1, 1], admitted: true, existingRunId: null });
      expect(await countD1(d1, "content_job_runs")).toBe(2);
      expect(await countD1(d1, "content_dispatch")).toBe(1);
      expect(await d1.prepare("SELECT run_id AS runId, state FROM content_dispatch").all()).toEqual({
        results: [{ runId: "run-new", state: "pending" }],
        success: true,
        meta: expect.any(Object),
      });
      expect(await d1.prepare("SELECT next_due_at AS nextDueAt FROM content_jobs WHERE id = 'job-a'").first()).toEqual({
        nextDueAt: null,
      });
      expect(
        await d1
          .prepare("SELECT due_at AS dueAt, last_customer_id AS lastCustomerId, sequence FROM content_sweep_cursor WHERE name = ?")
          .bind(CURSOR_NAME)
          .first(),
      ).toEqual({ dueAt: DUE_AT, lastCustomerId: "tenant-a", sequence: 1 });
      expect(await readCandidate(d1)).toBeNull();

      console.log("content-job-atomic-admission miniflare-d1:", JSON.stringify(d1.batchMetrics));
    } finally {
      await mf.dispose();
    }
  // Local Miniflare D1 replays whole migrated and seeded fixture tables; under a loaded CI
  // host this has taken 5 s, so only this end-to-end case gets a 30 s allowance.
  }, 30_000);
});
