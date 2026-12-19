/**
 * The durable Publish operation: one approval press, run by the existing SITE_JOBS queue.
 *
 * A publish can touch three external systems in one approval: the site's CMS, its repository and
 * its build workflow. None of them are atomic with each other, so the operation row is the record:
 * which review/change/proposal was claimed, which external calls were attempted, what each one
 * returned, and what is still unfinished. A retry reads these stored outcomes and reconciles an
 * uncertain call against the live site before repeating anything; a completed external step is
 * never sent twice.
 */
import type { D1Database } from "./d1";

import type { CodeProposal } from "./code-proposals";
import { readProposal } from "./code-proposals";
import { all, first, nowIso } from "./db";
import { PendingApplyError, applyPending, readPending, type ApplyPendingHooks, type DraftGateway, type MenuGateway } from "./site-pending";
import type { HeldCall } from "./site-connector";
import {
  preflightRelease,
  readRelease,
  startRelease,
  type ReleaseJournal,
  type ReleaseStepResult,
  type SiteRelease,
} from "./site-release";
import { reopenReviewForRetry, readReview, settleClaimedReview, type SiteReview } from "./site-reviews";
import { readSiteById, type SiteRow } from "./sites";
import { takeSnapshot as realTakeSnapshot } from "./snapshots";
import { runRollbackOperation } from "./site-stage";

export type PublishOperationStatus = "queued" | "running" | "succeeded" | "partial" | "failed";
export type PublishStepStatus = "pending" | "running" | "succeeded" | "failed" | "uncertain";

export type PublishStep = {
  name: string;
  status: PublishStepStatus;
  attempt: number;
  detail: string | null;
  outcome: Record<string, unknown> | null;
  retryable: boolean;
  updatedAt: string | null;
};

export type PublishOperation = {
  id: string;
  siteId: string;
  customerId: string;
  kind: "publish" | "rollback";
  rollbackTargetId: string | null;
  reviewId: string | null;
  changeId: string | null;
  proposalId: string | null;
  releaseId: string | null;
  status: PublishOperationStatus;
  steps: PublishStep[];
  error: string | null;
  requestedBy: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  snapshotId: string | null;
  undoWrites: string[];
  runToken: string | null;
  leaseExpiresAt: string | null;
};

type Row = {
  id: string;
  site_id: string;
  customer_id: string;
  kind?: string | null;
  rollback_target_id?: string | null;
  review_id: string | null;
  change_id: string | null;
  proposal_id: string | null;
  release_id: string | null;
  status: PublishOperationStatus;
  steps_json: string;
  error: string | null;
  requested_by: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  snapshot_id?: string | null;
  undo_writes_json?: string | null;
  run_token?: string | null;
  lease_expires_at?: string | null;
};

function parseWrites(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function parseSteps(value: string): PublishStep[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
      .map((item) => ({
        name: String(item.name ?? ""),
        status: (["pending", "running", "succeeded", "failed", "uncertain"].includes(String(item.status))
          ? String(item.status)
          : "pending") as PublishStepStatus,
        attempt: typeof item.attempt === "number" && Number.isFinite(item.attempt) ? item.attempt : 0,
        detail: typeof item.detail === "string" ? item.detail : null,
        outcome: item.outcome && typeof item.outcome === "object" && !Array.isArray(item.outcome) ? (item.outcome as Record<string, unknown>) : null,
        retryable: item.retryable === false ? false : true,
        updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : null,
      }))
      .filter((step) => step.name);
  } catch {
    return [];
  }
}

function show(row: Row): PublishOperation {
  return {
    id: row.id,
    siteId: row.site_id,
    customerId: row.customer_id,
    kind: row.kind === "rollback" ? "rollback" : "publish",
    rollbackTargetId: row.rollback_target_id ?? null,
    reviewId: row.review_id,
    changeId: row.change_id,
    proposalId: row.proposal_id,
    releaseId: row.release_id,
    status: row.status,
    steps: parseSteps(row.steps_json),
    error: row.error,
    requestedBy: row.requested_by,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    snapshotId: row.snapshot_id ?? null,
    undoWrites: parseWrites(row.undo_writes_json),
    runToken: row.run_token ?? null,
    leaseExpiresAt: row.lease_expires_at ?? null,
  };
}

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : typeof error === "string" ? error : "unknown error";

const ACTIVE_REFUSAL = "A publish is already running for this site. Wait for it to finish before starting another.";
/** How long one runner holds an operation; a duplicate message within the lease is retried later. */
const RUN_LEASE_MS = 5 * 60_000;

/** A runner tried to write after its lease/token was replaced by another attempt. */
export class PublishLeaseLostError extends Error {
  constructor() {
    super("This publish attempt lost its lease to another attempt.");
    this.name = "PublishLeaseLostError";
  }
}

/** The release was dispatched (and linked) but its watcher could not be queued; a retry recovers it. */
export class PublishWatcherEnqueueError extends Error {
  constructor(detail: string) {
    super(`The release was started, but its watcher could not be queued: ${detail}`);
    this.name = "PublishWatcherEnqueueError";
  }
}

const isoAfter = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/** Extend the runner's lease only while this exact token still owns the active operation. */
async function renewLease(database: D1Database, operationId: string, runToken: string): Promise<void> {
  const now = nowIso();
  const result = await database
    .prepare(
      `UPDATE publish_operations SET lease_expires_at = ?3
        WHERE id = ?1 AND run_token = ?2 AND status = 'running'
          AND lease_expires_at IS NOT NULL AND lease_expires_at >= ?4`,
    )
    .bind(operationId, runToken, isoAfter(Date.now() + RUN_LEASE_MS), now)
    .run();
  if ((result.meta?.changes ?? 0) !== 1) throw new PublishLeaseLostError();
}

/** Drop this runner's claim after a recoverable enqueue failure, so redelivery can take it at once. */
async function releaseRunnerLease(database: D1Database, operationId: string, runToken: string): Promise<void> {
  const result = await database
    .prepare(
      `UPDATE publish_operations SET run_token = NULL, lease_expires_at = NULL
        WHERE id = ?1 AND run_token = ?2 AND status = 'running'
          AND lease_expires_at IS NOT NULL AND lease_expires_at >= ?3`,
    )
    .bind(operationId, runToken, nowIso())
    .run();
  if ((result.meta?.changes ?? 0) !== 1) throw new PublishLeaseLostError();
}

/** Record why an active operation is still unfinished, without settling or freeing the site. */
async function setRunningError(database: D1Database, operationId: string, runToken: string, error: string): Promise<void> {
  const result = await database
    .prepare(
      `UPDATE publish_operations SET error = ?3
        WHERE id = ?1 AND run_token = ?2 AND status = 'running'
          AND lease_expires_at IS NOT NULL AND lease_expires_at >= ?4`,
    )
    .bind(operationId, runToken, error.slice(0, 400), nowIso())
    .run();
  if ((result.meta?.changes ?? 0) !== 1) throw new PublishLeaseLostError();
}

/** Link the exact release as soon as it exists, before any watcher or later settlement can race. */
async function linkReleaseToOperation(database: D1Database, operationId: string, runToken: string, releaseId: string): Promise<void> {
  const result = await database
    .prepare(
      `UPDATE publish_operations SET release_id = ?3
        WHERE id = ?1 AND run_token = ?2 AND status = 'running'
          AND lease_expires_at IS NOT NULL AND lease_expires_at >= ?4`,
    )
    .bind(operationId, runToken, releaseId, nowIso())
    .run();
  if ((result.meta?.changes ?? 0) !== 1) throw new PublishLeaseLostError();
}



export async function activePublishOperationForSite(database: D1Database, siteId: string): Promise<PublishOperation | null> {
  const row = await first<Row>(
    database
      .prepare("SELECT * FROM publish_operations WHERE site_id = ?1 AND status IN ('queued', 'running') ORDER BY created_at DESC LIMIT 1")
      .bind(siteId),
  );
  return row ? show(row) : null;
}

export async function readPublishOperation(database: D1Database, id: string): Promise<PublishOperation | null> {
  const row = await first<Row>(database.prepare("SELECT * FROM publish_operations WHERE id = ?1").bind(id));
  return row ? show(row) : null;
}

export async function latestPublishOperationForSite(database: D1Database, siteId: string): Promise<PublishOperation | null> {
  const row = await first<Row>(
    database.prepare("SELECT * FROM publish_operations WHERE site_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 1").bind(siteId),
  );
  return row ? show(row) : null;
}

export async function latestPublishOperationForReview(database: D1Database, reviewId: string): Promise<PublishOperation | null> {
  const row = await first<Row>(
    database.prepare("SELECT * FROM publish_operations WHERE review_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 1").bind(reviewId),
  );
  return row ? show(row) : null;
}

export async function latestPublishOperationFor(
  database: D1Database,
  target: { reviewId?: string | null; changeId?: string | null; proposalId?: string | null },
): Promise<PublishOperation | null> {
  if (target.reviewId) return latestPublishOperationForReview(database, target.reviewId);
  if (target.changeId) {
    const row = await first<Row>(
      database.prepare("SELECT * FROM publish_operations WHERE change_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 1").bind(target.changeId),
    );
    return row ? show(row) : null;
  }
  if (target.proposalId) {
    const row = await first<Row>(
      database.prepare("SELECT * FROM publish_operations WHERE proposal_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 1").bind(target.proposalId),
    );
    return row ? show(row) : null;
  }
  return null;
}

/**
 * Record one new operation for a site. The partial unique index refuses a second active operation
 * (queued or running) at the database level; the pre-check gives the same harmless sentence.
 */
export async function createPublishOperation(
  database: D1Database,
  site: Pick<SiteRow, "id" | "customer_id">,
  input: {
    kind?: "publish" | "rollback";
    rollbackTargetId?: string | null;
    reviewId?: string | null;
    changeId?: string | null;
    proposalId?: string | null;
    requestedBy?: string | null;
  },
): Promise<{ operation: PublishOperation | null; error: string | null }> {
  if (input.changeId && input.proposalId) {
    return {
      operation: null,
      error: "A publish operation cannot combine a code release and a content change; publish them separately.",
    };
  }
  if (input.kind === "rollback" && (input.changeId || input.proposalId)) {
    return { operation: null, error: "A rollback is a code release only and cannot carry a content change or code proposal." };
  }
  const active = await activePublishOperationForSite(database, site.id);
  if (active) {
    return {
      operation: null,
      error:
        active.kind === "rollback"
          ? "A rollback is already running for this site. Wait for it to finish before starting another."
          : ACTIVE_REFUSAL,
    };
  }
  /* A release whose result is still unknown keeps the site busy even if its operation row is
     not active: a competing publish is refused before any operation, grant or release exists. */
  const activeRelease = await first<{ id: string; kind: string | null }>(
    database
      .prepare("SELECT id, kind FROM site_releases WHERE site_id = ?1 AND state IN ('dispatched','running') ORDER BY created_at DESC, rowid DESC LIMIT 1")
      .bind(site.id),
  );
  if (activeRelease) {
    return {
      operation: null,
      error:
        activeRelease.kind === "rollback"
          ? "A rollback is already running for this site. Wait for it to finish before starting another."
          : "A release is still running for this site. Wait for it to finish before starting another.",
    };
  }
  const kind = input.kind === "rollback" ? "rollback" : "publish";
  const id = crypto.randomUUID();
  try {
    await database
      .prepare(
        `INSERT INTO publish_operations
          (id, site_id, customer_id, kind, rollback_target_id, review_id, change_id, proposal_id, status, steps_json, error, requested_by, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'queued', '[]', NULL, ?9, ?10)`,
      )
      .bind(
        id,
        site.id,
        site.customer_id,
        kind,
        kind === "rollback" ? (input.rollbackTargetId ?? null) : null,
        input.reviewId ?? null,
        input.changeId ?? null,
        input.proposalId ?? null,
        input.requestedBy ?? null,
        nowIso(),
      )
      .run();
  } catch (error) {
    const said = errorMessage(error);
    if (/unique|constraint/i.test(said)) return { operation: null, error: ACTIVE_REFUSAL };
    throw error;
  }
  return { operation: await readPublishOperation(database, id), error: null };
}

/** Mark the operation of a failed enqueue as finished so it never stays active and orphaned. */
export async function cancelQueuedOperation(database: D1Database, operationId: string, error: string): Promise<void> {
  await database
    .prepare("UPDATE publish_operations SET status = 'failed', error = ?2, finished_at = ?3 WHERE id = ?1 AND status = 'queued'")
    .bind(operationId, error.slice(0, 400), nowIso())
    .run();
}

/**
 * Whether an explicit retry is safe to offer: there is unfinished work whose earlier failure was
 * not a stale/conflict refusal. A stale preflight or a merge conflict is never replayed blindly.
 */
export function canRetryOperation(operation: Pick<PublishOperation, "status" | "steps">): boolean {
  if (operation.status !== "failed" && operation.status !== "partial") return false;
  return operation.steps.some(
    (step) => step.status === "uncertain" || step.status === "running" || (step.status === "failed" && step.retryable !== false),
  );
}

/**
 * Put one failed/partial operation back in the queue for an explicit retry. Its stored step
 * outcomes stay, so `runPublishOperation` skips every call that already completed.
 */
export async function retryPublishOperation(
  database: D1Database,
  operationId: string,
): Promise<{ operation: PublishOperation | null; error: string | null }> {
  const operation = await readPublishOperation(database, operationId);
  if (!operation) return { operation: null, error: "That publish operation was not found." };
  if (operation.status === "succeeded") return { operation, error: "That publish already succeeded." };
  if (operation.status === "queued" || operation.status === "running") return { operation, error: ACTIVE_REFUSAL };
  if (!canRetryOperation(operation)) {
    return { operation, error: operation.error ?? "That publish cannot be retried safely. Ask for the change again." };
  }
  const active = await activePublishOperationForSite(database, operation.siteId);
  if (active && active.id !== operation.id) return { operation, error: ACTIVE_REFUSAL };
  try {
    const result = await database
      .prepare(
        "UPDATE publish_operations SET status = 'queued', error = NULL, finished_at = NULL WHERE id = ?1 AND status IN ('failed', 'partial')",
      )
      .bind(operation.id)
      .run();
    if ((result.meta?.changes ?? 0) === 0) return { operation: await readPublishOperation(database, operation.id), error: "That publish is already being retried." };
  } catch (error) {
    if (/unique|constraint/i.test(errorMessage(error))) return { operation, error: ACTIVE_REFUSAL };
    throw error;
  }
  if (operation.reviewId) await reopenReviewForRetry(database, operation.reviewId);
  return { operation: await readPublishOperation(database, operation.id), error: null };
}

async function note(
  database: D1Database,
  siteId: string,
  body: string,
  undo?: { snapshotId?: string | null; writes?: string[] | null },
): Promise<void> {
  const snapshotId = undo?.snapshotId?.trim() || null;
  const writes = undo?.writes?.length ? JSON.stringify(undo.writes) : null;
  await database
    .prepare(
      "INSERT INTO chat_messages (id, site_id, role, body, author, created_at, snapshot_id, undo_writes) VALUES (?1, ?2, 'assistant', ?3, 'webmaster', ?4, ?5, ?6)",
    )
    .bind(crypto.randomUUID(), siteId, body, new Date().toISOString(), snapshotId, writes)
    .run();
}

/** Save the site before approving its content, once per operation (a retry reuses the snapshot). */
async function ensureSnapshot(
  database: D1Database,
  site: SiteRow,
  operation: PublishOperation,
  runToken: string,
  reason: string,
  author: string,
  snapshot: typeof realTakeSnapshot,
): Promise<string | null> {
  if (site.provider !== "emdash") return null;
  if (operation.snapshotId) return operation.snapshotId;
  await renewLease(database, operation.id, runToken);
  let saved: Awaited<ReturnType<typeof realTakeSnapshot>>;
  try {
    saved = await snapshot(database, site, reason, author);
  } catch (error) {
    console.error("[publish] could not save the site before approving", error);
    return null;
  }
  const id = saved.snapshotId;
  if (!id) return null;
  const result = await database
    .prepare(
      `UPDATE publish_operations SET snapshot_id = ?3
        WHERE id = ?1 AND run_token = ?2 AND status = 'running'
          AND lease_expires_at IS NOT NULL AND lease_expires_at >= ?4`,
    )
    .bind(operation.id, runToken, id, nowIso())
    .run();
  if ((result.meta?.changes ?? 0) !== 1) throw new PublishLeaseLostError();
  return id;
}

/** Accrue the undo ledger ids of every successful content call, including earlier attempts. */
async function recordWrites(database: D1Database, operationId: string, runToken: string, writes: string[]): Promise<void> {
  if (!writes.length) return;
  const existing = parseWrites(
    (await first<{ undo_writes_json: string | null }>(database.prepare("SELECT undo_writes_json FROM publish_operations WHERE id = ?1").bind(operationId)))?.undo_writes_json,
  );
  const merged = [...new Set([...existing, ...writes])];
  const result = await database
    .prepare(
      `UPDATE publish_operations SET undo_writes_json = ?3
        WHERE id = ?1 AND run_token = ?2 AND status = 'running'
          AND lease_expires_at IS NOT NULL AND lease_expires_at >= ?4`,
    )
    .bind(operationId, runToken, JSON.stringify(merged), nowIso())
    .run();
  if ((result.meta?.changes ?? 0) !== 1) throw new PublishLeaseLostError();
}

async function loadSteps(database: D1Database, operationId: string): Promise<PublishStep[]> {
  const row = await first<{ steps_json: string }>(database.prepare("SELECT steps_json FROM publish_operations WHERE id = ?1").bind(operationId));
  return row ? parseSteps(row.steps_json) : [];
}

async function writeSteps(database: D1Database, operationId: string, runToken: string, steps: PublishStep[]): Promise<void> {
  const result = await database
    .prepare(
      `UPDATE publish_operations SET steps_json = ?3
        WHERE id = ?1 AND run_token = ?2 AND status = 'running'
          AND lease_expires_at IS NOT NULL AND lease_expires_at >= ?4`,
    )
    .bind(operationId, runToken, JSON.stringify(steps), nowIso())
    .run();
  if ((result.meta?.changes ?? 0) !== 1) throw new PublishLeaseLostError();
}

async function readStep(database: D1Database, operationId: string, name: string): Promise<PublishStep | null> {
  return (await loadSteps(database, operationId)).find((step) => step.name === name) ?? null;
}

async function upsertStep(
  database: D1Database,
  operationId: string,
  runToken: string,
  name: string,
  update: Partial<PublishStep>,
): Promise<PublishStep> {
  const steps = await loadSteps(database, operationId);
  const at = steps.findIndex((step) => step.name === name);
  const previous = at >= 0 ? steps[at]! : null;
  const next: PublishStep = {
    name,
    status: update.status ?? previous?.status ?? "pending",
    attempt: update.attempt ?? previous?.attempt ?? 0,
    detail: update.detail !== undefined ? update.detail : (previous?.detail ?? null),
    outcome: update.outcome !== undefined ? update.outcome : (previous?.outcome ?? null),
    retryable: update.retryable !== undefined ? update.retryable : (previous?.retryable ?? true),
    updatedAt: update.updatedAt !== undefined ? update.updatedAt : nowIso(),
  };
  if (at >= 0) steps[at] = next;
  else steps.push(next);
  await writeSteps(database, operationId, runToken, steps);
  return next;
}

function makeJournal(database: D1Database, operationId: string, runToken: string): ReleaseJournal {
  return {
    async read(name) {
      await renewLease(database, operationId, runToken);
      const step = await readStep(database, operationId, name);
      if (!step) return null;
      return {
        status: step.status,
        outcome: step.outcome,
        detail: step.detail,
        retryable: step.retryable,
        updatedAt: step.updatedAt,
      };
    },
    async begin(name, outcome) {
      await renewLease(database, operationId, runToken);
      const previous = await readStep(database, operationId, name);
      await upsertStep(database, operationId, runToken, name, {
        status: "running",
        attempt: (previous?.attempt ?? 0) + 1,
        detail: null,
        outcome: outcome ?? null,
        retryable: true,
        updatedAt: nowIso(),
      });
    },
    async finish(name, result: ReleaseStepResult) {
      const previous = await readStep(database, operationId, name);
      await upsertStep(database, operationId, runToken, name, {
        status: result.status,
        attempt: previous?.attempt && previous.attempt > 0 ? previous.attempt : 1,
        detail: result.detail ?? null,
        outcome: result.outcome ?? null,
        retryable: result.retryable ?? true,
        updatedAt: nowIso(),
      });
    },
  };
}

const contentStep = (index: number) => `content:call:${index}`;

function isStaleError(message: string): boolean {
  return /changed since|no longer matches|changed while this change was being published|cannot be confirmed|could not be confirmed|cannot be checked|that change is not on this site|nothing to approve|not pending|withdrawn|superseded|is applied|is stale/i.test(
    message,
  );
}

async function contentHooks(
  database: D1Database,
  operationId: string,
  runToken: string,
  calls: HeldCall[],
): Promise<ApplyPendingHooks> {
  const steps = await loadSteps(database, operationId);
  const completed = new Set<number>();
  const uncertain = new Set<number>();
  for (let index = 0; index < calls.length; index += 1) {
    const step = steps.find((candidate) => candidate.name === contentStep(index));
    if (!step) continue;
    if (step.status === "succeeded") completed.add(index);
    else if (step.status === "running" || step.status === "uncertain") uncertain.add(index);
  }
  return {
    completed,
    uncertain,
    intent: async (index, call) => {
      await renewLease(database, operationId, runToken);
      const previous = await readStep(database, operationId, contentStep(index));
      await upsertStep(database, operationId, runToken, contentStep(index), {
        status: "running",
        attempt: (previous?.attempt ?? 0) + 1,
        detail: null,
        outcome: { tool: call.tool },
        retryable: true,
        updatedAt: nowIso(),
      });
    },
    result: async (index, call, outcome, detail) => {
      await upsertStep(database, operationId, runToken, contentStep(index), {
        status: outcome === "succeeded" ? "succeeded" : outcome === "uncertain" ? "uncertain" : "failed",
        detail: detail ?? null,
        outcome: { tool: call.tool },
        retryable: outcome !== "failed",
        updatedAt: nowIso(),
      });
    },
    reconciled: async (index, call, outcome, detail) => {
      await upsertStep(database, operationId, runToken, contentStep(index), {
        status: outcome === "succeeded" ? "succeeded" : outcome === "retry" ? "pending" : "uncertain",
        detail: detail ?? null,
        outcome: { tool: call.tool },
        retryable: outcome !== "conflict",
        updatedAt: nowIso(),
      });
    },
  };
}

type ContentOutcome = {
  status: "none" | "succeeded" | "failed";
  /** Honest error for the review/operation, already shaped for partial/uncertain writes. */
  error: string | null;
  detail: string | null;
  /** True when no external write is known or suspected to have happened. */
  clean: boolean;
  message: string | null;
};

async function recordContentFailure(
  database: D1Database,
  operationId: string,
  runToken: string,
  calls: HeldCall[],
  error: unknown,
): Promise<ContentOutcome> {
  const detail = errorMessage(error);
  const uncertainWrites = error instanceof PendingApplyError ? error.uncertainWrites : true;
  const steps = await loadSteps(database, operationId);
  const callSteps = calls.map((_, index) => steps.find((step) => step.name === contentStep(index)) ?? null);
  const anySucceeded = callSteps.some((step) => step?.status === "succeeded");
  const anyIntent = callSteps.some((step) => step !== null);
  const anyWriteUncertain = callSteps.some((step) => step?.status === "uncertain" || step?.status === "running");
  if (anyIntent) {
    await upsertStep(database, operationId, runToken, "content:preflight", {
      status: "succeeded",
      detail: null,
      retryable: true,
      updatedAt: nowIso(),
    });
  }
  if (uncertainWrites) {
    /* When hooks were not available (an injected gateway wrapper) the failing call has no step
       yet: mark the first unfinished call uncertain so a retry reconciles instead of repeating. */
    const firstOpen = calls.findIndex((_, index) => callSteps[index]?.status !== "succeeded");
    const existing = firstOpen >= 0 ? callSteps[firstOpen] : null;
    if (firstOpen >= 0 && (!existing || existing.status !== "uncertain")) {
      await upsertStep(database, operationId, runToken, contentStep(firstOpen), {
        status: "uncertain",
        attempt: Math.max(1, existing?.attempt ?? 0),
        detail,
        outcome: existing?.outcome ?? { tool: calls[firstOpen]!.tool },
        retryable: true,
        updatedAt: nowIso(),
      });
    }
    const partial = anySucceeded || calls.length > 0;
    return {
      status: "failed",
      error: `The apply may have partly reached the site: ${detail}`,
      detail,
      clean: false,
      message: partial ? null : detail,
    };
  }
  if (!anyIntent) {
    await upsertStep(database, operationId, runToken, "content:preflight", {
      status: "failed",
      detail,
      retryable: !isStaleError(detail),
      updatedAt: nowIso(),
    });
  }
  /* An explicit stale/conflict refusal before a write is recorded as a failed call step, not an
     uncertain one, so a batch whose first call never wrote is clean even though intent was logged. */
  const clean = !anySucceeded && !anyWriteUncertain;
  return {
    status: "failed",
    error: anySucceeded ? `The apply may have partly reached the site: ${detail}` : detail,
    detail,
    clean,
    message: anySucceeded ? null : detail,
  };
}

async function markContentSucceeded(
  database: D1Database,
  operationId: string,
  runToken: string,
  calls: HeldCall[],
): Promise<void> {
  for (let index = 0; index < calls.length; index += 1) {
    const existing = await readStep(database, operationId, contentStep(index));
    if (existing?.status === "succeeded") continue;
    await upsertStep(database, operationId, runToken, contentStep(index), {
      status: "succeeded",
      attempt: Math.max(1, existing?.attempt ?? 0),
      detail: existing?.detail ?? null,
      outcome: existing?.outcome ?? { tool: calls[index]!.tool },
      retryable: true,
      updatedAt: nowIso(),
    });
  }
  await upsertStep(database, operationId, runToken, "content:preflight", {
    status: "succeeded",
    detail: null,
    retryable: true,
    updatedAt: nowIso(),
  });
}

type CodeOutcome = {
  status: "none" | "succeeded" | "failed";
  error: string | null;
  release: SiteRelease | null;
  detail: string | null;
};

function retryableCodeError(message: string): boolean {
  return !/no longer applies cleanly|not the one you were shown|that change is|not on this site|pull request link/i.test(message);
}

const RELEASE_WATCH_STEP = "release:watch";

async function ensureReleaseWatcher(
  database: D1Database,
  operation: PublishOperation,
  runToken: string,
  release: SiteRelease,
  proposalId: string | null,
  enqueue?: (job: { kind: "release-watch"; siteId: string; releaseId: string; proposalId: string }) => Promise<unknown>,
): Promise<void> {
  const existing = await readStep(database, operation.id, RELEASE_WATCH_STEP);
  if (existing?.status === "succeeded") return;
  if (!enqueue) return;
  await renewLease(database, operation.id, runToken);
  await upsertStep(database, operation.id, runToken, RELEASE_WATCH_STEP, {
    status: "running",
    attempt: (existing?.attempt ?? 0) + 1,
    detail: null,
    outcome: { releaseId: release.id },
    retryable: true,
    updatedAt: nowIso(),
  });
  try {
    await enqueue({
      kind: "release-watch",
      siteId: operation.siteId,
      releaseId: release.id,
      proposalId: proposalId ?? "",
    });
  } catch (error) {
    const detail = errorMessage(error);
    await upsertStep(database, operation.id, runToken, RELEASE_WATCH_STEP, {
      status: "failed",
      detail,
      retryable: true,
      updatedAt: nowIso(),
    });
    await releaseRunnerLease(database, operation.id, runToken);
    throw new PublishWatcherEnqueueError(detail);
  }
  try {
    await upsertStep(database, operation.id, runToken, RELEASE_WATCH_STEP, {
      status: "succeeded",
      detail: null,
      retryable: true,
      updatedAt: nowIso(),
    });
  } catch (error) {
    if (error instanceof PublishLeaseLostError) {
      const current = await readPublishOperation(database, operation.id);
      if (current && (current.status === "succeeded" || current.status === "partial" || current.status === "failed")) return;
    }
    throw error;
  }
}

async function finishOperation(
  database: D1Database,
  operation: PublishOperation,
  runToken: string,
  input: {
    status: PublishOperationStatus;
    error: string | null;
    releaseId?: string | null;
    reviewOutcome?: "published" | "failed" | null;
    reviewError?: string | null;
    noteBody?: string | null;
    noteUndo?: { snapshotId?: string | null; writes?: string[] | null };
    enqueueReleaseWatcher?: ((job: { kind: "release-watch"; siteId: string; releaseId: string; proposalId: string }) => Promise<unknown>) | undefined;
    release?: SiteRelease | null;
    proposalId?: string | null;
  },
): Promise<PublishOperation> {
  const releaseActive = Boolean(
    input.release && input.release.id && input.release.state !== "succeeded" && input.release.state !== "failed",
  );
  const releaseId = input.releaseId ?? input.release?.id ?? null;
  const stamp = nowIso();
  const result = releaseActive
    ? await database
        .prepare(
          `UPDATE publish_operations
              SET status = 'running', error = ?3, release_id = COALESCE(?4, release_id), finished_at = NULL
            WHERE id = ?1 AND run_token = ?2 AND status = 'running'
              AND lease_expires_at IS NOT NULL AND lease_expires_at >= ?5`,
        )
        .bind(operation.id, runToken, input.error, releaseId, stamp)
        .run()
    : await database
        .prepare(
          `UPDATE publish_operations
              SET status = ?3, error = ?4, release_id = COALESCE(?5, release_id), finished_at = ?6
            WHERE id = ?1 AND run_token = ?2 AND status = 'running'
              AND lease_expires_at IS NOT NULL AND lease_expires_at >= ?7`,
        )
        .bind(operation.id, runToken, input.status, input.error, releaseId, stamp, stamp)
        .run();
  if ((result.meta?.changes ?? 0) !== 1) {
    const current = await readPublishOperation(database, operation.id);
    if (current && (current.status === "succeeded" || current.status === "partial" || current.status === "failed")) return current;
    throw new PublishLeaseLostError();
  }
  if (releaseActive && input.release) {
    /* The operation stays active (status running) and the exact release is linked before the
       watcher is queued, so the release's own terminal settlement can find this row by release_id.
       The review stays publishing until the release itself answers. */
    await renewLease(database, operation.id, runToken);
    if (input.noteBody) {
      await note(database, operation.siteId, input.noteBody, input.noteUndo).catch((error) =>
        console.error("[publish] could not note the result", error),
      );
    }
    await ensureReleaseWatcher(database, operation, runToken, input.release, input.proposalId ?? null, input.enqueueReleaseWatcher);
    return (await readPublishOperation(database, operation.id)) ?? operation;
  }
  if (operation.reviewId && input.reviewOutcome) {
    await settleClaimedReview(database, operation.reviewId, input.reviewOutcome, input.reviewOutcome === "failed" ? (input.reviewError ?? null) : null);
  }
  if (input.noteBody) {
    await note(database, operation.siteId, input.noteBody, input.noteUndo).catch((error) =>
      console.error("[publish] could not note the result", error),
    );
  }
  return (await readPublishOperation(database, operation.id)) ?? { ...operation, status: input.status, error: input.error, finishedAt: stamp };
}

export type RunPublishOptions = {
  /** A test's draft/menu gateways; production uses the site's own connector and EmDash reads. */
  drafts?: DraftGateway;
  menus?: MenuGateway;
  /** Save the site before approving content; defaults to the real snapshot mechanism. */
  takeSnapshot?: typeof realTakeSnapshot;
  /** Schedule the existing release-watch job; supplied by `site-jobs.ts` to avoid a cycle. */
  enqueue?: (job: { kind: "release-watch"; siteId: string; releaseId: string; proposalId: string }) => Promise<unknown>;
  /** A duplicate delivery while another runner's lease is still live: reschedule later instead of acking. */
  onBusy?: (retryAfterMs: number) => Promise<void> | void;
  /** A rollback dispatch is unresolved: keep the site busy and schedule another delivery to reconcile it. */
  reschedule?: (retryAfterMs: number) => Promise<void> | void;
};

/**
 * Run or resume one publish operation. Every external step is recorded before/after the call;
 * succeeded steps are skipped, and a step left running/uncertain from an interrupted attempt is
 * reconciled against the CMS/GitHub before anything is retried.
 */
export async function runPublishOperation(
  database: D1Database,
  operationId: string,
  options: RunPublishOptions = {},
): Promise<PublishOperation | null> {
  let operation = await readPublishOperation(database, operationId);
  if (!operation) return null;
  /* Terminal operations are only re-run through an explicit `retryPublishOperation`. */
  if (operation.status !== "queued" && operation.status !== "running") return operation;

  const started = nowIso();
  const leaseUntil = isoAfter(Date.now() + RUN_LEASE_MS);
  const runToken = crypto.randomUUID();
  /* Claim the run atomically. A duplicate delivery while another lease is still live must not
     ack and vanish: it reports busy so the queue reschedules until the lease is gone (or the
     original runner finishes). A row left running by a crash is claimable once its lease expires. */
  const claimed = await database
    .prepare(
      `UPDATE publish_operations
          SET status = 'running', started_at = COALESCE(started_at, ?2),
              run_token = ?3, lease_expires_at = ?4
        WHERE id = ?1
          AND (status = 'queued' OR (status = 'running' AND (run_token IS NULL OR lease_expires_at IS NULL OR lease_expires_at <= ?2)))`,
    )
    .bind(operationId, started, runToken, leaseUntil)
    .run();
  const afterClaim = await readPublishOperation(database, operationId);
  if (!afterClaim || (claimed.meta?.changes ?? 0) === 0) {
    if (afterClaim && afterClaim.status === "running" && afterClaim.runToken && afterClaim.leaseExpiresAt) {
      const remaining = Date.parse(afterClaim.leaseExpiresAt) - Date.now();
      if (options.onBusy) {
        if (Number.isFinite(remaining) && remaining > 0) await options.onBusy(remaining + 1000);
        else if (!Number.isFinite(remaining)) await options.onBusy(60_000);
      }
    }
    return afterClaim;
  }
  operation = afterClaim;
  if (operation.status !== "running" || operation.runToken !== runToken) return operation;

  const site = await readSiteById(database, operation.siteId);
  if (!site) {
    return finishOperation(database, operation, runToken, {
      status: "failed",
      error: "The site was not found.",
      reviewOutcome: operation.reviewId ? "failed" : null,
      reviewError: "The site was not found.",
      noteBody: "Publish failed: the site was not found.",
    });
  }
  const review: SiteReview | null = operation.reviewId ? await readReview(database, operation.reviewId) : null;
  if (operation.reviewId && !review) {
    return finishOperation(database, operation, runToken, {
      status: "failed",
      error: "The stored review could not be read.",
      noteBody: "Publish failed: the stored review could not be read.",
    });
  }
  if (operation.changeId && operation.proposalId) {
    const refusal = "This publish combined code and content, which is no longer supported. Nothing was applied or released.";
    return finishOperation(database, operation, runToken, {
      status: "failed",
      error: refusal,
      reviewOutcome: operation.reviewId ? "failed" : null,
      reviewError: refusal,
      noteBody: `Publish failed: ${refusal}`,
    });
  }
  if (operation.reviewId && review) {
    if (review.change_id && review.proposal_id) {
      const refusal = "This review combined code and content, which is no longer supported. Nothing was applied or released.";
      return finishOperation(database, operation, runToken, {
        status: "failed",
        error: refusal,
        reviewOutcome: "failed",
        reviewError: refusal,
        noteBody: `Publish failed: ${refusal}`,
      });
    }
    const mismatched =
      review.site_id !== operation.siteId ||
      review.customer_id !== operation.customerId ||
      review.change_id !== operation.changeId ||
      review.proposal_id !== operation.proposalId;
    if (mismatched) {
      return finishOperation(database, operation, runToken, {
        status: "failed",
        error: "The stored review does not match this publish.",
        noteBody: "Publish failed: the stored review does not match this publish.",
      });
    }
  }
  if (review && review.status === "superseded") {
    return finishOperation(database, operation, runToken, {
      status: "failed",
      error: "This review was replaced by a newer change before it could be published.",
      noteBody: "Publish failed: this review was replaced by a newer change.",
    });
  }
  if (review && review.status === "published") {
    const result = await database
      .prepare(
        `UPDATE publish_operations SET status = 'succeeded', error = NULL, finished_at = ?3
          WHERE id = ?1 AND run_token = ?2 AND status = 'running'
            AND lease_expires_at IS NOT NULL AND lease_expires_at >= ?3`,
      )
      .bind(operation.id, runToken, nowIso())
      .run();
    if ((result.meta?.changes ?? 0) !== 1) {
      const current = await readPublishOperation(database, operation.id);
      if (current && (current.status === "succeeded" || current.status === "partial" || current.status === "failed")) return current;
      throw new PublishLeaseLostError();
    }
    return readPublishOperation(database, operation.id);
  }
  if (review && review.status !== "publishing") {
    return finishOperation(database, operation, runToken, {
      status: "failed",
      error: "The stored review is not claimed for this publish.",
      noteBody: "Publish failed: the stored review is not claimed for this publish.",
    });
  }

  /* A release already linked while building only needs its watcher restored once the operation
     reached the watcher phase; a crash before that resumes the unfinished content/code steps. */
  if (operation.releaseId) {
    const watchStep = await readStep(database, operation.id, RELEASE_WATCH_STEP);
    const existingRelease = await readRelease(database, operation.releaseId);
    if (
      watchStep &&
      existingRelease &&
      existingRelease.state !== "succeeded" &&
      existingRelease.state !== "failed"
    ) {
      await ensureReleaseWatcher(
        database,
        operation,
        runToken,
        existingRelease,
        operation.proposalId ?? review?.proposal_id ?? null,
        options.enqueue,
      );
      return (await readPublishOperation(database, operation.id)) ?? operation;
    }
  }

  if (operation.kind === "rollback") {
    const targetId = operation.rollbackTargetId;
    if (!targetId) {
      return finishOperation(database, operation, runToken, {
        status: "failed",
        error: "The rollback target release was not recorded, so nothing was restored.",
        noteBody: "Rollback failed: the release to restore was not recorded, so nothing was changed.",
      });
    }
    const target = await readRelease(database, targetId);
    if (!target || target.siteId !== site.id) {
      return finishOperation(database, operation, runToken, {
        status: "failed",
        error: "The release this rollback restores could not be read, so nothing was restored.",
        noteBody: "Rollback failed: the release to restore could not be read, so nothing was changed.",
      });
    }
    const journal = makeJournal(database, operation.id, runToken);
    await renewLease(database, operation.id, runToken);
    let outcome: Awaited<ReturnType<typeof runRollbackOperation>>;
    try {
      outcome = await runRollbackOperation(database, site, target, operation.requestedBy ?? null, journal);
    } catch (error) {
      if (error instanceof PublishLeaseLostError) throw error;
      const detail = errorMessage(error);
      return finishOperation(database, operation, runToken, {
        status: "failed",
        error: `The rollback could not be completed (${detail}).`,
        noteBody: `Rollback failed: the rollback could not be completed (${detail}).`,
      });
    }
    if (outcome.status === "dispatched") {
      /* Link the exact release before reading it back: a fast container result can arrive while
         this runner still holds the in-memory row, and its settlement must find this operation. */
      await linkReleaseToOperation(database, operation.id, runToken, outcome.release.id);
      const release = (await readRelease(database, outcome.release.id)) ?? outcome.release;
      if (release.state === "failed") {
        return finishOperation(database, operation, runToken, {
          status: "failed",
          error: release.detail ?? "The build failed.",
          releaseId: release.id,
          reviewOutcome: null,
          noteBody: `Rollback failed: ${release.detail ?? "the build failed"}.`,
        });
      }
      if (release.state === "succeeded") {
        return finishOperation(database, operation, runToken, {
          status: "succeeded",
          error: null,
          releaseId: release.id,
          reviewOutcome: null,
          release,
          proposalId: null,
        });
      }
      return finishOperation(database, operation, runToken, {
        status: "succeeded",
        error: null,
        releaseId: release.id,
        reviewOutcome: null,
        enqueueReleaseWatcher: options.enqueue,
        release,
        proposalId: null,
      });
    }
    if (outcome.status === "uncertain") {
      await setRunningError(database, operation.id, runToken, outcome.error);
      await releaseRunnerLease(database, operation.id, runToken);
      if (options.reschedule) await options.reschedule(30_000);
      return (await readPublishOperation(database, operation.id)) ?? operation;
    }
    return finishOperation(database, operation, runToken, {
      status: "failed",
      error: outcome.error,
      reviewOutcome: null,
      noteBody: `Rollback failed: ${outcome.error}`,
    });
  }

  const changeId = operation.changeId ?? review?.change_id ?? null;
  const proposalId = operation.proposalId ?? review?.proposal_id ?? null;
  if (changeId && proposalId) {
    const refusal = "This publish combined code and content, which is no longer supported. Nothing was applied or released.";
    return finishOperation(database, operation, runToken, {
      status: "failed",
      error: refusal,
      reviewOutcome: operation.reviewId ? "failed" : null,
      reviewError: refusal,
      noteBody: `Publish failed: ${refusal}`,
    });
  }
  const author = operation.requestedBy ?? review?.author ?? "webmaster";

  let content: ContentOutcome = { status: "none", error: null, detail: null, clean: true, message: null };
  let changeCalls: HeldCall[] = [];
  let changeMessage: string | null = null;
  const snapshot = options.takeSnapshot ?? realTakeSnapshot;
  let snapshotId = operation.snapshotId;
  let undoWrites = operation.undoWrites;
  const saveSnapshotBeforeApply = async () => {
    const saved = await ensureSnapshot(
      database,
      site,
      { ...operation, snapshotId },
      runToken,
      `Before: ${changeMessage ?? "this change"}`,
      author,
      snapshot,
    );
    if (saved) snapshotId = saved;
  };
  const captureWrites = async (writes: string[] | undefined) => {
    if (!writes?.length) return;
    await recordWrites(database, operation.id, runToken, writes);
    undoWrites = [...new Set([...undoWrites, ...writes])];
  };
  const runContent = async () => {
    if (!changeId) return;
    const change = await readPending(database, changeId).catch(() => null);
    if (!change || change.site_id !== site.id) {
      content = { status: "failed", error: "That change is not on this site.", detail: "That change is not on this site.", clean: true, message: null };
      await upsertStep(database, operation.id, runToken, "content:preflight", { status: "failed", detail: "That change is not on this site.", retryable: false, updatedAt: nowIso() });
      return;
    }
    changeCalls = change.calls;
    changeMessage = change.message;
    if (change.status === "applied") {
      await markContentSucceeded(database, operation.id, runToken, changeCalls);
      content = { status: "succeeded", error: null, detail: null, clean: true, message: change.message };
      return;
    }
    if (change.status !== "pending") {
      const detail = `That change is ${change.status}, so there is nothing to approve`;
      await upsertStep(database, operation.id, runToken, "content:preflight", { status: "failed", detail, retryable: false, updatedAt: nowIso() });
      content = { status: "failed", error: detail, detail, clean: true, message: detail };
      return;
    }
    try {
      const hooks = await contentHooks(database, operation.id, runToken, changeCalls);
      await saveSnapshotBeforeApply();
      await renewLease(database, operation.id, runToken);
      const applied = await applyPending(database, site, changeId, author, options.drafts, options.menus, review, hooks);
      await captureWrites(applied?.writes);
      await markContentSucceeded(database, operation.id, runToken, changeCalls);
      content = { status: "succeeded", error: null, detail: null, clean: true, message: change.message };
    } catch (error) {
      content = await recordContentFailure(database, operation.id, runToken, changeCalls, error);
    }
  };

  let code: CodeOutcome = { status: "none", error: null, release: null, detail: null };
  const runCode = async () => {
    if (!proposalId) return;
    const proposal: CodeProposal | null = await readProposal(database, proposalId).catch(() => null);
    if (!proposal || proposal.site_id !== site.id) {
      const detail = "That change is not on this site.";
      await upsertStep(database, operation.id, runToken, "code:preflight", { status: "failed", detail, retryable: false, updatedAt: nowIso() });
      code = { status: "failed", error: detail, release: null, detail };
      return;
    }
    if (proposal.status !== "proposed" && proposal.status !== "released") {
      const detail = `That change is ${proposal.status}, so there is nothing to publish.`;
      await upsertStep(database, operation.id, runToken, "code:preflight", { status: "failed", detail, retryable: false, updatedAt: nowIso() });
      code = { status: "failed", error: detail, release: null, detail };
      return;
    }
    const journal = makeJournal(database, operation.id, runToken);
    await renewLease(database, operation.id, runToken);
    const pre = await preflightRelease(database, site, proposal, review?.id ?? null, journal);
    if (pre.error) {
      const existingCodeStep = (await loadSteps(database, operation.id)).some(
        (step) => step.name.startsWith("code:") && (step.status === "failed" || step.status === "uncertain"),
      );
      if (!existingCodeStep) {
        await upsertStep(database, operation.id, runToken, "code:preflight", {
          status: "failed",
          detail: pre.error,
          retryable: retryableCodeError(pre.error),
          updatedAt: nowIso(),
        });
      }
      code = { status: "failed", error: pre.error, release: null, detail: pre.error };
      return;
    }
    await upsertStep(database, operation.id, runToken, "code:preflight", { status: "succeeded", detail: null, retryable: true, updatedAt: nowIso() });
    if (pre.release) {
      const release = pre.release;
      await upsertStep(database, operation.id, runToken, "code:release", {
        status: "succeeded",
        attempt: Math.max(1, (await readStep(database, operation.id, "code:release"))?.attempt ?? 0),
        detail: null,
        outcome: { releaseId: release.id, runId: release.runId, runUrl: release.runUrl, existing: true },
        retryable: true,
        updatedAt: nowIso(),
      });
      await linkReleaseToOperation(database, operation.id, runToken, release.id);
      if (release.state === "failed") {
        const detail = release.detail ?? "The build failed.";
        code = { status: "failed", error: detail, release, detail };
      } else {
        code = { status: "succeeded", error: null, release, detail: null };
      }
      return;
    }
    await renewLease(database, operation.id, runToken);
    const startedRelease = await startRelease(database, site, proposal, author, review?.id ?? null, journal);
    if (startedRelease.error || !startedRelease.release) {
      const detail = startedRelease.error ?? "The release did not start.";
      const existingCodeStep = (await loadSteps(database, operation.id)).some(
        (step) => step.name.startsWith("code:") && (step.status === "failed" || step.status === "uncertain"),
      );
      if (!existingCodeStep) {
        await upsertStep(database, operation.id, runToken, "code:preflight", {
          status: "failed",
          detail,
          retryable: retryableCodeError(detail),
          updatedAt: nowIso(),
        });
      }
      code = { status: "failed", error: detail, release: null, detail };
      return;
    }
    await linkReleaseToOperation(database, operation.id, runToken, startedRelease.release.id);
    code = { status: "succeeded", error: null, release: startedRelease.release, detail: null };
  };

  if (changeId) {
    await runContent();
  }
  if (proposalId) {
    await runCode();
  }
  if (code.status === "succeeded" && code.release && code.release.state !== "succeeded" && code.release.state !== "failed") {
    /* Read the current release row so a terminal result settles here rather than being misreported. */
    const fresh = await readRelease(database, code.release.id);
    if (fresh) {
      code.release = fresh;
      if (fresh.state === "failed") {
        const detail = fresh.detail ?? "The build failed.";
        code = { status: "failed", error: detail, release: fresh, detail };
      }
    }
  }

  const steps = await loadSteps(database, operation.id);
  const contentFailed = content.status === "failed";
  const codeFailed = code.status === "failed";
  const contentSucceeded = content.status === "succeeded";
  const codeSucceeded = code.status === "succeeded";
  const contentStepSucceeded = steps.some((step) => step.name.startsWith("content:call:") && step.status === "succeeded");
  const contentUncertain = steps.some(
    (step) => step.name.startsWith("content:") && (step.status === "uncertain" || step.status === "running"),
  );
  const codeUncertain = steps.some(
    (step) => step.name.startsWith("code:") && (step.status === "uncertain" || step.status === "running"),
  );
  const release = code.release;
  const releaseId = release?.id ?? null;

  if (!contentFailed && !codeFailed) {
    const reviewOutcome = codeSucceeded && release ? (release.state === "succeeded" ? "published" : release.state === "failed" ? "failed" : null) : "published";
    const noteBody =
      contentSucceeded && !proposalId
        ? changeMessage
          ? `Approved: ${changeMessage}. It is live on the site now.`
          : null
        : null;
    return finishOperation(database, operation, runToken, {
      status: "succeeded",
      error: null,
      releaseId,
      reviewOutcome,
      reviewError: codeSucceeded && release?.state === "failed" ? (release.detail ?? "The build failed.") : null,
      noteBody,
      noteUndo: contentSucceeded ? { snapshotId, writes: undoWrites } : undefined,
      enqueueReleaseWatcher: options.enqueue,
      release,
      proposalId,
    });
  }

  let error: string;
  if (contentFailed) {
    error = content.error ?? "The change was not applied.";
  } else if (codeFailed) {
    error = code.error ?? "The release failed.";
  } else {
    error = "The change was not applied.";
  }
  const anySuccess = contentSucceeded || codeSucceeded || contentStepSucceeded;
  const status: PublishOperationStatus = anySuccess || contentUncertain || codeUncertain ? "partial" : "failed";
  const noteBody = contentFailed
    ? content.clean && status === "failed"
      ? `That change was not applied, and nothing on your live site moved. (${content.detail ?? error})`
      : `That change did not finish applying, and part of it may already be on your live site. Check the page before trying again. (${content.detail ?? error})`
    : `Publish failed: ${error}`;
  return finishOperation(database, operation, runToken, {
    status,
    error,
    releaseId,
    reviewOutcome: operation.reviewId ? "failed" : null,
    reviewError: error,
    noteBody,
    noteUndo: contentSucceeded ? { snapshotId, writes: undoWrites } : undefined,
    enqueueReleaseWatcher: options.enqueue,
    release,
    proposalId,
  });
}

/** Convenience for tests and callers: every operation for a site, newest first. */
export async function listPublishOperations(database: D1Database, siteId: string, limit = 20): Promise<PublishOperation[]> {
  const rows = await all<Row>(
    database.prepare("SELECT * FROM publish_operations WHERE site_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT ?2").bind(siteId, limit),
  );
  return rows.map(show);
}
