/**
 * What the autopilot did, in the order it did it.
 *
 * A decision lives in `idea_runs` (why it was taken, and what was written). Everything after it
 * lives in `autopilot_steps`: the message that was sent, what the check found on the site, the
 * correction, and how it settled. The dashboard is a read of these two tables — it never asks a
 * model to describe the past, so the story cannot drift from the record.
 */
import type { D1Database } from "./d1";
import { nowIso } from "./db";

/** The outcome of the second look, as stored on the decision. */
export type Status = "awaiting-approval" | "implemented" | "verified" | "corrected" | "unresolved" | "failed";

export type StepKind = "sent" | "checked" | "corrected" | "settled";

export type Step = {
  kind: StepKind;
  verdict: string | null;
  detail: string;
  instruction: string | null;
  message_id: string | null;
  model: string | null;
  created_at: string;
};

export type Action = {
  id: string;
  customer_id: string;
  site_id: string;
  opportunity_id: string;
  title: string;
  verdict: "accepted" | "adapted" | "refused" | "held" | "failed";
  reason: string | null;
  instruction: string | null;
  question: string | null;
  model: string | null;
  status: Status | null;
  verification: string | null;
  corrections: number;
  created_at: string;
  steps: Step[];
};

/** How an action reads on the dashboard: one word, and the group it belongs to. */
export function actionState(action: Pick<Action, "verdict" | "status">): "done" | "refused" | "waiting" | "failed" | "working" {
  if (action.status === "unresolved") return "failed";
  if (action.status === "verified" || action.status === "corrected") return "done";
  if (action.status === "awaiting-approval") return "waiting";
  if (action.status === "implemented") return "working";
  if (action.verdict === "held") return "waiting";
  if (action.verdict === "refused") return "refused";
  if (action.verdict === "failed") return "failed";
  // accepted/adapted with no status is a decision that never got as far as a turn.
  return "failed";
}

export const STATE_TEXT: Record<ReturnType<typeof actionState>, string> = {
  done: "Done",
  refused: "Refused",
  waiting: "Waiting on you",
  failed: "Failed",
  working: "Sent, checking",
};

/** The chip colour the dashboard uses for each state. */
export const STATE_CHIP: Record<ReturnType<typeof actionState>, string> = {
  done: "succeeded",
  refused: "refused",
  waiting: "waiting_human",
  failed: "failed",
  working: "running",
};

export async function recordStep(
  database: D1Database,
  step: { runId: string; customerId: string; siteId: string; kind: StepKind; verdict?: string | null; detail: string; instruction?: string | null; messageId?: string | null; model?: string | null },
): Promise<void> {
  await database
    .prepare(
      `INSERT INTO autopilot_steps (id, run_id, customer_id, site_id, kind, verdict, detail, instruction, message_id, model, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`,
    )
    .bind(
      crypto.randomUUID(),
      step.runId,
      step.customerId,
      step.siteId,
      step.kind,
      step.verdict ?? null,
      step.detail,
      step.instruction ?? null,
      step.messageId ?? null,
      step.model ?? null,
      nowIso(),
    )
    .run();
}

export async function setStatus(
  database: D1Database,
  runId: string,
  status: Status,
  verification: string | null,
  corrections: number,
): Promise<void> {
  await database
    .prepare("UPDATE idea_runs SET status = ?1, verification = ?2, corrections = ?3 WHERE id = ?4")
    .bind(status, verification, corrections, runId)
    .run();
}

/** Filter before taking the most recent actions so a busy sibling cannot hide this site's history. */
export async function readActions(database: D1Database, customerId: string, limit = 60, siteId: string | null = null): Promise<Action[]> {
  const runs = await database
    .prepare(
      `SELECT id, customer_id, site_id, opportunity_id, title, verdict, reason, instruction, question, model, status, verification, corrections, created_at
       FROM idea_runs WHERE customer_id = ?1 AND (?3 IS NULL OR site_id = ?3)
       ORDER BY created_at DESC, rowid DESC LIMIT ?2`,
    )
    .bind(customerId, limit, siteId)
    .all<Action>();
  const actions = runs.results ?? [];
  if (!actions.length) return [];
  const ids = actions.map((action) => action.id);
  const steps = await database
    .prepare(
      `SELECT run_id, kind, verdict, detail, instruction, message_id, model, created_at
       FROM autopilot_steps WHERE customer_id = ?1 AND (?2 IS NULL OR site_id = ?2)
         AND run_id IN (${ids.map((_, index) => `?${index + 3}`).join(", ")})
       ORDER BY created_at, rowid`,
    )
    .bind(customerId, siteId, ...ids)
    .all<Step & { run_id: string }>();
  const byRun = new Map<string, Step[]>();
  for (const step of steps.results ?? []) {
    const list = byRun.get(step.run_id) ?? [];
    list.push(step);
    byRun.set(step.run_id, list);
  }
  return actions.map((action) => ({ ...action, steps: byRun.get(action.id) ?? [] }));
}

/** The newest decision and steps for this recommendation on its current website. */
export async function readAction(
  database: D1Database,
  customerId: string,
  opportunityId: string,
  siteId: string,
): Promise<Action | null> {
  const run = await database
    .prepare(
      `SELECT id, customer_id, site_id, opportunity_id, title, verdict, reason, instruction, question, model, status, verification, corrections, created_at
       FROM idea_runs WHERE customer_id = ?1 AND opportunity_id = ?2 AND site_id = ?3 ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .bind(customerId, opportunityId, siteId)
    .first<Action>();
  if (!run) return null;
  const steps = await database
    .prepare("SELECT kind, verdict, detail, instruction, message_id, model, created_at FROM autopilot_steps WHERE run_id = ?1 AND customer_id = ?2 AND site_id = ?3 ORDER BY created_at, rowid")
    .bind(run.id, customerId, siteId)
    .all<Step>();
  return { ...run, steps: steps.results ?? [] };
}
