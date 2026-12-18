import { describe, expect, it } from "vitest";

import {
  SCHEDULED_DRAFT_MAX_PER_MINUTE,
  SCHEDULED_DRAFT_PAGE_SIZE,
  sweepScheduledDrafts,
} from "@/lib/scheduled-drafts";
import type { ContentJobMessage, ContentJobSend } from "@/lib/content-jobs";
import { DUE_LATENESS_MS, isoInstant } from "@/lib/content-job-schedule";
import type { D1Database, D1PreparedStatement, D1Result } from "@/lib/d1";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

const T0 = Date.parse("2026-12-07T09:00:00Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const PAGE = SCHEDULED_DRAFT_PAGE_SIZE;

type Sqlite = ReturnType<typeof testDatabase>["sqlite"];

type JobOptions = {
  id?: string;
  customerId?: string;
  contentKind?: string;
  delivery?: "draft" | "publish";
  destinationRef?: string;
  scheduleKind?: "manual" | "once" | "recurring";
  cron?: string | null;
  onceAt?: string | null;
  timezone?: string;
  dueAt?: string | null;
  state?: "active" | "paused" | "archived";
  revision?: number;
  missedSlots?: number;
  createdAt?: string;
};

function seedDraftJob(sqlite: Sqlite, options: JobOptions = {}): string {
  const id = options.id ?? "job-a";
  const customerId = options.customerId ?? "tenant-a";
  const scheduleKind = options.scheduleKind ?? "once";
  const dueAt = options.dueAt === undefined ? isoInstant(T0) : options.dueAt;
  const onceAt = options.onceAt === undefined ? (scheduleKind === "once" ? dueAt : null) : options.onceAt;
  const createdAt = options.createdAt ?? isoInstant(T0 - 24 * HOUR);
  sqlite
    .prepare(
      `INSERT INTO content_jobs
        (id, customer_id, content_kind, instruction, subject, locales_json, destination_ref,
         target_json, schedule_kind, cron, once_at, timezone, next_due_at, delivery, state,
         revision, missed_slots, created_by, created_at, updated_at)
       VALUES (?, ?, ?, 'Fixture instruction', NULL, '["en"]', ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?,
         'fixture-owner', ?, ?)`,
    )
    .run(
      id,
      customerId,
      options.contentKind ?? "article",
      options.destinationRef ?? "",
      scheduleKind,
      options.cron ?? (scheduleKind === "recurring" ? "* * * * *" : null),
      onceAt,
      options.timezone ?? "UTC",
      dueAt,
      options.delivery ?? "draft",
      options.state ?? "active",
      options.revision ?? 1,
      options.missedSlots ?? 0,
      createdAt,
      createdAt,
    );
  return id;
}

function seedRun(
  sqlite: Sqlite,
  input: {
    id: string;
    jobId: string;
    revision?: number;
    occurrenceKey: string;
    outcome: "running" | "succeeded" | "held" | "failed" | "missed" | "delivery_unknown";
    reasonCode?: string | null;
    stage?: string;
    leaseOwner?: string | null;
    leaseExpiresAt?: string | null;
    attempt?: number;
    createdAt: string;
    trigger?: "schedule" | "manual";
  },
): void {
  sqlite
    .prepare(
      `INSERT INTO content_job_runs
        (id, job_id, definition_revision, definition_json, occurrence_key, trigger, stage, outcome,
         reason_code, lease_owner, lease_expires_at, attempt, generation_key, created_at, updated_at, finished_at)
       VALUES (?, ?, ?, '{}', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.jobId,
      input.revision ?? 1,
      input.occurrenceKey,
      input.trigger ?? "schedule",
      input.stage ?? "claimed",
      input.outcome,
      input.reasonCode ?? null,
      input.leaseOwner ?? null,
      input.leaseExpiresAt ?? null,
      input.attempt ?? 1,
      `gen-${input.id}`,
      input.createdAt,
      input.createdAt,
      input.outcome === "running" ? null : input.createdAt,
    );
}

function makeSend(fail = false): { send: ContentJobSend; messages: ContentJobMessage[] } {
  const messages: ContentJobMessage[] = [];
  const send: ContentJobSend = async (message) => {
    if (fail) throw new Error("fixture queue failure");
    messages.push(message);
    return undefined;
  };
  return { send, messages };
}

function runRows(sqlite: Sqlite) {
  return sqlite
    .prepare(
      `SELECT id, job_id AS jobId, definition_revision AS definitionRevision,
              definition_json AS definitionJson, occurrence_key AS occurrenceKey, trigger, stage,
              outcome, reason_code AS reasonCode, reason_detail AS reasonDetail,
              lease_owner AS leaseOwner, lease_expires_at AS leaseExpiresAt, attempt,
              generation_key AS generationKey, created_at AS createdAt, updated_at AS updatedAt,
              finished_at AS finishedAt
         FROM content_job_runs ORDER BY rowid`,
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
    reasonCode: string | null;
    reasonDetail: string | null;
    leaseOwner: string | null;
    leaseExpiresAt: string | null;
    attempt: number;
    generationKey: string;
    createdAt: string;
    updatedAt: string;
    finishedAt: string | null;
  }[];
}

function jobRow(sqlite: Sqlite, id = "job-a") {
  return sqlite
    .prepare(
      `SELECT state, revision, next_due_at AS nextDueAt, missed_slots AS missedSlots
         FROM content_jobs WHERE id = ?`,
    )
    .get(id) as { state: string; revision: number; nextDueAt: string | null; missedSlots: number };
}

function pendingDue(sqlite: Sqlite): number {
  return (
    sqlite
      .prepare("SELECT COUNT(*) AS n FROM content_jobs WHERE state = 'active' AND next_due_at IS NOT NULL")
      .get() as { n: number }
  ).n;
}

describe("scheduled draft admission", () => {
  it("claims one due once draft, dispatches queue_v1 and is idempotent on a duplicate tick", async () => {
    const { sqlite, database } = testDatabase();
    seedTenant(sqlite, "tenant-a", "fixture-site");
    seedDraftJob(sqlite);
    const { send, messages } = makeSend();

    const first = await sweepScheduledDrafts(database, send, T0);
    expect(first).toEqual({ claimed: 1, missed: 0, blocked: 0, dispatchFailed: 0 });

    const runs = runRows(sqlite);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      jobId: "job-a",
      definitionRevision: 1,
      occurrenceKey: `slot:${isoInstant(T0)}`,
      trigger: "schedule",
      stage: "claimed",
      outcome: "running",
      reasonCode: null,
      reasonDetail: null,
      attempt: 1,
      createdAt: isoInstant(T0),
      updatedAt: isoInstant(T0),
      finishedAt: null,
      leaseExpiresAt: isoInstant(T0 + 10 * MINUTE),
    });
    expect(runs[0]!.leaseOwner).toMatch(/^slot:/);
    expect(runs[0]!.generationKey).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.parse(runs[0]!.definitionJson)).toMatchObject({
      jobId: "job-a",
      customerId: "tenant-a",
      definitionRevision: 1,
      contentKind: "article",
      destinationRef: "",
      delivery: "draft",
    });
    expect(messages).toEqual([
      {
        kind: "content-job",
        version: 1,
        executionId: runs[0]!.id,
        definitionRevision: 1,
        leaseOwner: runs[0]!.leaseOwner,
      },
    ]);
    expect(jobRow(sqlite)).toEqual({ state: "active", revision: 1, nextDueAt: null, missedSlots: 0 });

    const duplicate = await sweepScheduledDrafts(database, send, T0);
    expect(duplicate).toEqual({ claimed: 0, missed: 0, blocked: 0, dispatchFailed: 0 });
    expect(runRows(sqlite)).toHaveLength(1);
    expect(messages).toHaveLength(1);
  });

  it("admits only active article drafts with an empty destination and a once or recurring schedule", async () => {
    const { sqlite, database } = testDatabase();
    seedTenant(sqlite, "tenant-a", "fixture-site");
    seedDraftJob(sqlite, { id: "paused", state: "paused" });
    seedDraftJob(sqlite, { id: "archived", state: "archived" });
    seedDraftJob(sqlite, { id: "collection", contentKind: "collection_entry" });
    seedDraftJob(sqlite, { id: "social", contentKind: "social" });
    seedDraftJob(sqlite, { id: "newsletter", contentKind: "newsletter" });
    seedDraftJob(sqlite, { id: "publish", delivery: "publish" });
    seedDraftJob(sqlite, { id: "destination", destinationRef: "fixture-site" });
    seedDraftJob(sqlite, { id: "manual", scheduleKind: "manual", onceAt: null, dueAt: isoInstant(T0) });
    seedDraftJob(sqlite, { id: "future", dueAt: isoInstant(T0 + MINUTE), onceAt: isoInstant(T0 + MINUTE) });
    seedDraftJob(sqlite, { id: "no-due", dueAt: null, onceAt: isoInstant(T0) });
    const before = sqlite.prepare("SELECT * FROM content_jobs ORDER BY id").all();
    const { send, messages } = makeSend();

    const counts = await sweepScheduledDrafts(database, send, T0);
    expect(counts).toEqual({ claimed: 0, missed: 0, blocked: 0, dispatchFailed: 0 });
    expect(runRows(sqlite)).toEqual([]);
    expect(messages).toEqual([]);
    expect(sqlite.prepare("SELECT * FROM content_jobs ORDER BY id").all()).toEqual(before);
  });

  it("advances a recurring job to its next occurrence and admits each slot once", async () => {
    const { sqlite, database } = testDatabase();
    seedTenant(sqlite, "tenant-a", "fixture-site");
    seedDraftJob(sqlite, { scheduleKind: "recurring", cron: "* * * * *", onceAt: null });
    const { send, messages } = makeSend();

    expect(await sweepScheduledDrafts(database, send, T0)).toMatchObject({ claimed: 1, missed: 0, blocked: 0 });
    expect(jobRow(sqlite).nextDueAt).toBe(isoInstant(T0 + MINUTE));

    expect(await sweepScheduledDrafts(database, send, T0 + MINUTE)).toMatchObject({ claimed: 1, missed: 0, blocked: 0 });
    expect(jobRow(sqlite).nextDueAt).toBe(isoInstant(T0 + 2 * MINUTE));

    const runs = runRows(sqlite);
    expect(runs.map((run) => run.occurrenceKey)).toEqual([
      `slot:${isoInstant(T0)}`,
      `slot:${isoInstant(T0 + MINUTE)}`,
    ]);
    expect(runs.every((run) => run.outcome === "running" && run.stage === "claimed")).toBe(true);
    expect(runs[0]!.definitionJson).toBe(runs[1]!.definitionJson);
    expect(runs[0]!.generationKey).not.toBe(runs[1]!.generationKey);
    expect(messages).toHaveLength(2);
  });

  it("records a late slot as missed without dispatching, and skips missed backlog on recurrence", async () => {
    const { sqlite, database } = testDatabase();
    seedTenant(sqlite, "tenant-a", "fixture-site");
    seedDraftJob(sqlite, { id: "late-once", dueAt: isoInstant(T0 - DUE_LATENESS_MS - 1000), onceAt: isoInstant(T0 - DUE_LATENESS_MS - 1000) });
    seedDraftJob(sqlite, {
      id: "late-recurring",
      scheduleKind: "recurring",
      cron: "*/5 * * * *",
      onceAt: null,
      dueAt: isoInstant(T0 - 20 * MINUTE),
    });
    seedDraftJob(sqlite, { id: "boundary", dueAt: isoInstant(T0 - DUE_LATENESS_MS), onceAt: isoInstant(T0 - DUE_LATENESS_MS) });
    const { send, messages } = makeSend();

    const counts = await sweepScheduledDrafts(database, send, T0);
    expect(counts).toEqual({ claimed: 1, missed: 2, blocked: 0, dispatchFailed: 0 });

    const runs = runRows(sqlite);
    const missed = runs.filter((run) => run.outcome === "missed");
    expect(missed).toHaveLength(2);
    for (const run of missed) {
      expect(run).toMatchObject({
        stage: "claimed",
        reasonCode: "slot_missed",
        reasonDetail: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        finishedAt: isoInstant(T0),
      });
    }
    expect(missed.map((run) => run.occurrenceKey).sort()).toEqual([
      `slot:${isoInstant(T0 - 20 * MINUTE)}`,
      `slot:${isoInstant(T0 - DUE_LATENESS_MS - 1000)}`,
    ].sort());
    expect(jobRow(sqlite, "late-once")).toMatchObject({ nextDueAt: null, missedSlots: 1 });
    expect(jobRow(sqlite, "late-recurring")).toMatchObject({ nextDueAt: isoInstant(T0 + 5 * MINUTE), missedSlots: 1 });
    expect(jobRow(sqlite, "boundary")).toMatchObject({ nextDueAt: null, missedSlots: 0 });

    const running = runs.find((run) => run.outcome === "running");
    expect(running?.jobId).toBe("boundary");
    expect(messages).toHaveLength(1);
    expect(messages[0]!.executionId).toBe(running?.id);
  });

  it("preserves blocking-hold semantics and lets non-blocking holds proceed", async () => {
    const { sqlite, database } = testDatabase();
    seedTenant(sqlite, "tenant-a", "fixture-site");
    seedDraftJob(sqlite, { id: "blocked", scheduleKind: "recurring", cron: "* * * * *", onceAt: null });
    seedRun(sqlite, {
      id: "prior-hold",
      jobId: "blocked",
      occurrenceKey: `slot:${isoInstant(T0 - MINUTE)}`,
      outcome: "held",
      reasonCode: "evidence_empty",
      createdAt: isoInstant(T0 - 2 * MINUTE),
    });
    seedDraftJob(sqlite, { id: "transient" });
    seedRun(sqlite, {
      id: "prior-timeout",
      jobId: "transient",
      occurrenceKey: `slot:${isoInstant(T0 - MINUTE)}`,
      outcome: "held",
      reasonCode: "editorial_timeout",
      createdAt: isoInstant(T0 - 2 * MINUTE),
    });
    const { send, messages } = makeSend();

    const counts = await sweepScheduledDrafts(database, send, T0);
    expect(counts).toEqual({ claimed: 1, missed: 0, blocked: 1, dispatchFailed: 0 });

    const runs = runRows(sqlite);
    const held = runs.find((run) => run.jobId === "blocked" && run.occurrenceKey === `slot:${isoInstant(T0)}`);
    expect(held).toMatchObject({
      outcome: "held",
      stage: "claimed",
      reasonCode: "blocked_by_open_hold",
      reasonDetail: "Open hold: evidence_empty",
      leaseOwner: null,
      leaseExpiresAt: null,
      finishedAt: isoInstant(T0),
    });
    expect(jobRow(sqlite, "blocked")).toMatchObject({ nextDueAt: isoInstant(T0 + MINUTE), missedSlots: 0 });
    expect(messages).toHaveLength(1);
    expect(messages[0]!.executionId).toBe(
      runs.find((run) => run.jobId === "transient" && run.outcome === "running")?.id,
    );
  });

  it("keeps an ordinary hold visible and blocks scheduling when newer assessment runs follow it", async () => {
    const { sqlite, database } = testDatabase();
    seedTenant(sqlite, "tenant-a", "fixture-site");
    const assessmentIds = ["assessment-both", "assessment-stage", "assessment-occurrence"];
    const heldJobs = [
      { id: "held-both", assessment: "assessment-both" },
      { id: "held-stage", assessment: "assessment-stage" },
      { id: "held-occurrence", assessment: "assessment-occurrence" },
    ] as const;
    for (const entry of heldJobs) {
      seedDraftJob(sqlite, { id: entry.id, scheduleKind: "recurring", cron: "* * * * *", onceAt: null });
      seedRun(sqlite, {
        id: `ordinary-${entry.id}`,
        jobId: entry.id,
        occurrenceKey: `slot:${isoInstant(T0 - MINUTE)}`,
        outcome: "held",
        reasonCode: "evidence_empty",
        createdAt: isoInstant(T0 - 2 * MINUTE),
      });
    }
    // Both markers, stage-only and occurrence-only assessment rows are all newer than the hold.
    seedRun(sqlite, {
      id: "assessment-both",
      jobId: "held-both",
      occurrenceKey: "research_assessment:req-sched-both",
      trigger: "manual",
      stage: "research_assessment_held",
      outcome: "held",
      reasonCode: "research_assessment_result_recorded",
      createdAt: isoInstant(T0 - MINUTE),
    });
    seedRun(sqlite, {
      id: "assessment-stage",
      jobId: "held-stage",
      occurrenceKey: "manual:assessment-stage",
      trigger: "manual",
      stage: "research_assessment_held",
      outcome: "held",
      reasonCode: "research_assessment_result_recorded",
      createdAt: isoInstant(T0 - MINUTE),
    });
    seedRun(sqlite, {
      id: "assessment-occurrence",
      jobId: "held-occurrence",
      occurrenceKey: "research_assessment:req-sched-occurrence",
      trigger: "manual",
      stage: "claimed",
      outcome: "held",
      reasonCode: "research_assessment_result_recorded",
      createdAt: isoInstant(T0 - MINUTE),
    });
    const assessmentsBefore = sqlite
      .prepare(`SELECT * FROM content_job_runs WHERE id IN (${assessmentIds.map(() => "?").join(", ")}) ORDER BY id`)
      .all(...assessmentIds);
    const { send, messages } = makeSend();

    const counts = await sweepScheduledDrafts(database, send, T0);
    expect(counts).toEqual({ claimed: 0, missed: 0, blocked: 3, dispatchFailed: 0 });
    expect(messages).toEqual([]);

    for (const entry of heldJobs) {
      expect(jobRow(sqlite, entry.id)).toMatchObject({
        nextDueAt: isoInstant(T0 + MINUTE),
        missedSlots: 0,
      });
      const held = runRows(sqlite).find(
        (run) =>
          run.jobId === entry.id &&
          run.occurrenceKey === `slot:${isoInstant(T0)}`,
      );
      expect(held).toMatchObject({
        outcome: "held",
        stage: "claimed",
        reasonCode: "blocked_by_open_hold",
        reasonDetail: "Open hold: evidence_empty",
        leaseOwner: null,
        leaseExpiresAt: null,
      });
    }
    expect(
      sqlite
        .prepare(`SELECT * FROM content_job_runs WHERE id IN (${assessmentIds.map(() => "?").join(", ")}) ORDER BY id`)
        .all(...assessmentIds),
    ).toEqual(assessmentsBefore);
  });

  it("does nothing on a duplicate occurrence and advances the schedule only because the run exists", async () => {
    const { sqlite, database } = testDatabase();
    seedTenant(sqlite, "tenant-a", "fixture-site");
    seedDraftJob(sqlite);
    seedRun(sqlite, {
      id: "existing-slot",
      jobId: "job-a",
      occurrenceKey: `slot:${isoInstant(T0)}`,
      outcome: "running",
      leaseOwner: "slot:older",
      leaseExpiresAt: isoInstant(T0 + MINUTE),
      createdAt: isoInstant(T0 - MINUTE),
    });
    const { send, messages } = makeSend();

    const counts = await sweepScheduledDrafts(database, send, T0);
    expect(counts).toEqual({ claimed: 0, missed: 0, blocked: 0, dispatchFailed: 0 });
    expect(runRows(sqlite).map((run) => run.id)).toEqual(["existing-slot"]);
    expect(messages).toEqual([]);
    expect(jobRow(sqlite).nextDueAt).toBeNull();
  });

  it("changes nothing when a pause races between selection and the atomic batch", async () => {
    const { sqlite, database } = testDatabase();
    seedTenant(sqlite, "tenant-a", "fixture-site");
    seedDraftJob(sqlite);
    const before = sqlite.prepare("SELECT * FROM content_jobs").all();
    let fired = false;
    const racing: D1Database = {
      prepare: (query: string) => database.prepare(query),
      async batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
        if (!fired) {
          fired = true;
          sqlite
            .prepare("UPDATE content_jobs SET state = 'paused', revision = revision + 1, updated_at = ? WHERE id = 'job-a'")
            .run(isoInstant(T0));
        }
        return database.batch<T>(statements);
      },
    };
    const { send, messages } = makeSend();

    const counts = await sweepScheduledDrafts(racing, send, T0);
    expect(fired).toBe(true);
    expect(counts).toEqual({ claimed: 0, missed: 0, blocked: 0, dispatchFailed: 0 });
    expect(runRows(sqlite)).toEqual([]);
    expect(messages).toEqual([]);
    expect(jobRow(sqlite)).toEqual({
      state: "paused",
      revision: 2,
      nextDueAt: before[0] ? (before[0] as { next_due_at: string }).next_due_at : null,
      missedSlots: 0,
    });
  });

  it("counts a queue send failure while leaving the claimed scheduled draft recoverable and does not recover unrelated runs", async () => {
    const { sqlite, database } = testDatabase();
    seedTenant(sqlite, "tenant-a", "fixture-site");
    seedTenant(sqlite, "tenant-b", "fixture-other");
    seedDraftJob(sqlite, { id: "due" });
    seedDraftJob(sqlite, { id: "unrelated", customerId: "tenant-b", dueAt: isoInstant(T0 + 10 * MINUTE), onceAt: isoInstant(T0 + 10 * MINUTE) });
    seedRun(sqlite, {
      id: "expired-legacy",
      jobId: "unrelated",
      occurrenceKey: `slot:${isoInstant(T0 - 10 * MINUTE)}`,
      outcome: "running",
      leaseOwner: "slot:legacy",
      leaseExpiresAt: isoInstant(T0 - MINUTE),
      createdAt: isoInstant(T0 - 10 * MINUTE),
    });
    const beforeUnrelated = sqlite
      .prepare("SELECT * FROM content_job_runs WHERE id = 'expired-legacy'")
      .get();
    const { send, messages } = makeSend(true);

    const counts = await sweepScheduledDrafts(database, send, T0);
    expect(counts).toEqual({ claimed: 1, missed: 0, blocked: 0, dispatchFailed: 1 });

    const failed = runRows(sqlite).find((run) => run.jobId === "due");
    expect(failed).toMatchObject({
      outcome: "running",
      stage: "claimed",
      reasonCode: null,
      finishedAt: null,
      leaseExpiresAt: isoInstant(T0),
    });
    expect(failed?.leaseOwner).toMatch(/^slot:/);
    expect(messages).toEqual([]);
    expect(jobRow(sqlite, "due").nextDueAt).toBeNull();
    expect(sqlite.prepare("SELECT * FROM content_job_runs WHERE id = 'expired-legacy'").get()).toEqual(beforeUnrelated);
  });

  it("fills a page across sparse due instants and rotates equal-due customers", async () => {
    const { sqlite, database } = testDatabase();
    seedTenant(sqlite, "tenant-a", "fixture-site");
    for (let index = 0; index < 45; index += 1) {
      const dueAt = isoInstant(T0 - (45 - index) * 1000);
      seedDraftJob(sqlite, { id: `sparse-${String(index).padStart(2, "0")}`, dueAt, onceAt: dueAt });
    }
    const { send, messages } = makeSend();
    const counts = await sweepScheduledDrafts(database, send, T0);
    expect(counts.claimed).toBe(40);
    expect(messages).toHaveLength(40);
    expect(pendingDue(sqlite)).toBe(5);
    const remaining = sqlite
      .prepare("SELECT id FROM content_jobs WHERE state = 'active' AND next_due_at IS NOT NULL ORDER BY next_due_at")
      .all() as { id: string }[];
    expect(remaining.map((row) => row.id)).toEqual(["sparse-40", "sparse-41", "sparse-42", "sparse-43", "sparse-44"]);

    const { sqlite: sqlite2, database: database2 } = testDatabase();
    for (let customer = 1; customer <= 30; customer += 1) {
      const id = `rotation-customer-${String(customer).padStart(2, "0")}`;
      seedTenant(sqlite2, id, `fixture-${id}`);
      seedDraftJob(sqlite2, { id: `rotation-job-${String(customer).padStart(2, "0")}`, customerId: id });
    }
    const rotated = makeSend();
    expect((await sweepScheduledDrafts(database2, rotated.send, T0)).claimed).toBe(30);
    const firstPage = rotated.messages.slice(0, PAGE).map((message) => {
      const row = sqlite2
        .prepare(
          `SELECT j.customer_id AS customerId FROM content_job_runs r
             JOIN content_jobs j ON j.id = r.job_id WHERE r.id = ?`,
        )
        .get(message.executionId) as { customerId: string };
      return row.customerId;
    });
    expect(new Set(firstPage).size).toBe(PAGE);
  });

  it("admits 500 simultaneous jobs across 50 customers within the 15-minute grace at 40 per minute", async () => {
    const { sqlite, database } = testDatabase();
    const customers = 50;
    const perCustomer = 10;
    const olderDueAt = T0 - MINUTE;
    const seed = sqlite.transaction(() => {
      for (let customer = 1; customer <= customers; customer += 1) {
        const suffix = String(customer).padStart(2, "0");
        const customerId = `scale-customer-${suffix}`;
        seedTenant(sqlite, customerId, `fixture-${customerId}`);
        for (let job = 1; job <= perCustomer; job += 1) {
          const dueMs = job <= 6 ? olderDueAt : T0;
          const dueAt = isoInstant(dueMs);
          seedDraftJob(sqlite, {
            id: `scale-${suffix}-${String(job).padStart(2, "0")}`,
            customerId,
            dueAt,
            onceAt: dueAt,
          });
        }
      }
    });
    seed();

    let currentMs = T0;
    const sent: { message: ContentJobMessage; atMs: number }[] = [];
    const send: ContentJobSend = async (message) => {
      sent.push({ message, atMs: currentMs });
      return undefined;
    };

    const perMinute: number[] = [];
    let totalClaimed = 0;
    let totalMissed = 0;
    let totalBlocked = 0;
    let finishedTick = -1;
    for (let tick = 0; tick <= 16; tick += 1) {
      currentMs = T0 + tick * MINUTE;
      const counts = await sweepScheduledDrafts(database, send, currentMs);
      const processed = counts.claimed + counts.missed + counts.blocked;
      expect(processed).toBeLessThanOrEqual(SCHEDULED_DRAFT_MAX_PER_MINUTE);
      perMinute.push(processed);
      totalClaimed += counts.claimed;
      totalMissed += counts.missed;
      totalBlocked += counts.blocked;
      if (pendingDue(sqlite) === 0) {
        finishedTick = tick;
        break;
      }
    }

    expect(finishedTick).toBe(12);
    expect(totalClaimed).toBe(customers * perCustomer);
    expect(totalMissed).toBe(0);
    expect(totalBlocked).toBe(0);
    expect(perMinute.slice(0, 12).every((count) => count === SCHEDULED_DRAFT_MAX_PER_MINUTE)).toBe(true);
    expect(perMinute[12]).toBe(20);
    expect(sent).toHaveLength(500);
    expect(new Set(sent.map((entry) => entry.message.executionId)).size).toBe(500);
    expect(new Set(runRows(sqlite).map((run) => `${run.jobId}|${run.occurrenceKey}`)).size).toBe(500);

    const lags = sent.map((entry) => {
      const run = sqlite
        .prepare(
          `SELECT j.next_due_at AS dueAt, r.occurrence_key AS occurrenceKey
             FROM content_job_runs r JOIN content_jobs j ON j.id = r.job_id
            WHERE r.id = ?`,
        )
        .get(entry.message.executionId) as { occurrenceKey: string };
      return entry.atMs - Date.parse(run.occurrenceKey.replace(/^slot:/, ""));
    });
    expect(Math.max(...lags)).toBeLessThanOrEqual(DUE_LATENESS_MS);

    const customerOfRun = (runId: string) =>
      (sqlite
        .prepare(
          `SELECT j.customer_id AS customerId FROM content_job_runs r
             JOIN content_jobs j ON j.id = r.job_id WHERE r.id = ?`,
        )
        .get(runId) as { customerId: string }).customerId;
    const customerIfFirst = sent.slice(0, PAGE).map((entry) => customerOfRun(entry.message.executionId));
    expect(new Set(customerIfFirst).size).toBe(PAGE);
    const firstThreePages = new Set(
      sent.slice(0, PAGE * 3).map((entry) => customerOfRun(entry.message.executionId)),
    );
    expect(firstThreePages.size).toBe(customers);
  });

  it("uses one D1 batch of two statements per admitted slot", async () => {
    const { sqlite, database } = testDatabase();
    seedTenant(sqlite, "tenant-a", "fixture-site");
    seedDraftJob(sqlite);
    const batchSizes: number[] = [];
    const recording: D1Database = {
      prepare: (query: string) => database.prepare(query),
      async batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
        batchSizes.push(statements.length);
        return database.batch<T>(statements);
      },
    };
    const { send } = makeSend();
    await sweepScheduledDrafts(recording, send, T0);
    expect(batchSizes).toEqual([2]);
  });
});
