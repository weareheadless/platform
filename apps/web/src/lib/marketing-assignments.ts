/**
 * Server-only. Durable, exact linkage from one accepted plan task to one existing WAH
 * preparation Job occurrence (#43). Not wired: no route, action, queue consumer or producer
 * imports this module, it dispatches nothing and publishes nothing. It records correspondence
 * only, and only when every identity is stated explicitly and still current.
 *
 * What a link requires, all of it exact:
 * - the accepted task as its own system reports it now: funnel task id, action revision, status
 *   `accepted`, native business/project/site scope, the plan and context revisions it was
 *   accepted against, the owner designation it was accepted under, and its commission identity;
 * - the command's claims equal to that report, field by field (no subject, title or URL match);
 * - the business's current plan and context revisions equal to the task's;
 * - the owner's exact designation still current for this business's only organisation;
 * - an existing Job occurrence (job, frozen definition revision, occurrence key, run) whose
 *   frozen definition is a draft preparation for this business and names this site.
 *
 * Everything held in D1 is re-checked inside the INSERT itself, so a change between the reads
 * and the write leaves no row. The accepted-task report comes from another system and cannot be
 * fenced in the same write; see `AcceptedTaskSource`. With no source the link fails closed.
 */
import { z } from "zod";
import type { D1Database } from "./d1";
import { ownerFenceSql, type MarketingOwnerFence } from "./marketing-owner";
import { marketingId, marketingRevision, readMarketingRefs, type MarketingRefs } from "./marketing-strategy";

if (typeof window !== "undefined") throw new Error("marketing-assignments is server-only");

const nativeScope = z.object({ business: marketingId, project: z.string().min(1), site: z.string().min(1) }).strict();
const commission = z.object({ system: marketingId, id: z.string().min(1).max(200) }).strict();

const commandSchema = z.object({
  customerId: marketingId,
  siteId: marketingId,
  retryId: marketingId,
  funnelTaskId: marketingId,
  actionRevision: marketingRevision,
  planRevision: marketingRevision,
  contextRevision: marketingRevision,
  scope: nativeScope,
  job: z.object({
    jobId: marketingId,
    definitionRevision: z.number().int().min(1),
    occurrenceKey: z.string().min(1).max(300),
    runId: marketingId,
  }).strict(),
  commission: commission.nullable(),
}).strict();

export type AssignmentLinkCommand = z.infer<typeof commandSchema>;

/** The accepted task as its owning system (CrawlSEO's director plan) states it now. */
const acceptedTaskSchema = z.object({
  funnelTaskId: marketingId,
  actionRevision: marketingRevision,
  status: z.string(),
  scope: nativeScope,
  planRevision: marketingRevision,
  contextRevision: marketingRevision,
  designationId: marketingId,
  commission: commission.nullable(),
}).strict();

export type AcceptedTask = z.infer<typeof acceptedTaskSchema>;

/**
 * Reads one accepted task by its funnel task id, in the business/site the platform refs name.
 * Returns `null` for "no such accepted task" and `{ unavailable }` when the contract cannot be
 * answered. No implementation exists yet: CrawlSEO's opportunity tasks carry `funnelTaskId` in
 * evidence, but there is no read that reports the action revision, the plan/context revision it
 * was accepted against and the WAH owner designation together.
 */
export type AcceptedTaskSource = {
  read(refs: MarketingRefs, funnelTaskId: string): Promise<AcceptedTask | null | { unavailable: string }>;
};

/** The only source there is today. Every link fails closed with the named missing contract. */
export const missingAcceptedTaskContract: AcceptedTaskSource = {
  async read() {
    return { unavailable: "accepted_task_contract_missing" };
  },
};

export type AssignmentLinkResult =
  | { state: "linked" | "replay"; linkId: string }
  | { state: "conflict" | "stale" | "refused"; reason: string }
  | { state: "unavailable"; reason: string };

type Run = { jobId: string; definitionRevision: number; occurrenceKey: string; definitionJson: string; customerId: string };

/** SQL: the occurrence exists as claimed, unchanged, and is a draft preparation for this business and site. */
const OCCURRENCE_FENCE = `EXISTS (SELECT 1 FROM content_job_runs r JOIN content_jobs j ON j.id = r.job_id
    WHERE r.id = ?13 AND r.job_id = ?14 AND r.definition_revision = ?15 AND r.occurrence_key = ?16
      AND r.definition_json = ?17 AND j.customer_id = ?2 AND j.delivery = 'draft'
      AND json_extract(r.definition_json, '$.customerId') = ?2
      AND json_extract(r.definition_json, '$.delivery') = 'draft'
      AND json_extract(r.definition_json, '$.destinationRef') = ?3)`;

/** Everything D1 holds about the link's authority, evaluated in the write statement itself. */
const FENCES = `EXISTS (SELECT 1 FROM sites WHERE id = ?3 AND customer_id = ?2 AND status = 'ready')
    AND EXISTS (SELECT 1 FROM marketing_plans WHERE customer_id = ?2 AND plan_revision = ?10 AND context_revision = ?11)
    AND ${OCCURRENCE_FENCE}
    AND ${ownerFenceSql({ designation: "?18", customer: "?2", actor: "?19", organization: "?22" })}`;

const INSERT = `INSERT INTO marketing_assignment_links
  (id, customer_id, site_id, retry_id, command_json, native_business, native_project, native_site,
   funnel_task_id, action_revision, plan_revision, context_revision, designation_id, actor_id,
   job_id, definition_revision, occurrence_key, run_id, commission_system, commission_id, linked_at)
  SELECT ?1, ?2, ?3, ?4, ?5, ?2, ?6, ?7, ?8, ?9, ?10, ?11, ?18, ?19, ?14, ?15, ?16, ?13, ?12, ?20, ?21
  WHERE ${FENCES}
  ON CONFLICT DO NOTHING`;

/** Re-proves the same fences without writing, for a replay. Bound with the same values. */
const FENCES_HOLD = `SELECT 1 AS held WHERE ${FENCES}`;

const sameScope = (a: z.infer<typeof nativeScope>, b: z.infer<typeof nativeScope>) =>
  a.business === b.business && a.project === b.project && a.site === b.site;
const sameCommission = (a: AcceptedTask["commission"], b: AcceptedTask["commission"]) =>
  a === null || b === null ? a === b : a.system === b.system && a.id === b.id;

/**
 * Records that `command.job` is the preparation of the accepted task `command.funnelTaskId` at
 * `command.actionRevision`. Same retry, same command: `replay`, but only while everything still
 * holds (a replay is never authority on its own). Anything else that already holds one of these
 * identities: `conflict`. A moved plan, context, grant, site or occurrence: `stale`.
 */
export async function linkAcceptedTaskToJob(
  database: D1Database, owner: MarketingOwnerFence, input: unknown,
  source: AcceptedTaskSource = missingAcceptedTaskContract,
): Promise<AssignmentLinkResult> {
  const parsed = commandSchema.safeParse(input);
  if (!parsed.success) return { state: "refused", reason: "invalid_command" };
  const command = parsed.data;
  const { customerId, siteId } = command;
  if (command.scope.business !== customerId) return { state: "refused", reason: "native_business_mismatch" };
  const commandJson = JSON.stringify(command);

  const existing = await readLink(database, customerId, command.retryId);
  if (existing && existing.commandJson !== commandJson) return { state: "conflict", reason: "retry_reused" };

  const refs = await readMarketingRefs(database, { customerId, siteId });
  if (!refs) return { state: "refused", reason: "site_not_in_business" };

  const reported = await source.read(refs, command.funnelTaskId);
  if (reported && "unavailable" in reported) return { state: "unavailable", reason: reported.unavailable };
  const task = acceptedTaskSchema.safeParse(reported);
  if (!task.success) return { state: "stale", reason: "task_not_found" };
  const accepted = task.data;
  if (accepted.funnelTaskId !== command.funnelTaskId) return { state: "refused", reason: "task_mismatch" };
  if (accepted.status !== "accepted") return { state: "stale", reason: "task_not_accepted" };
  if (!sameScope(accepted.scope, command.scope)) return { state: "refused", reason: "native_scope_mismatch" };
  if (accepted.actionRevision !== command.actionRevision) return { state: "stale", reason: "action_revision" };
  if (accepted.planRevision !== command.planRevision || accepted.contextRevision !== command.contextRevision) {
    return { state: "stale", reason: "plan_revision" };
  }
  if (accepted.designationId !== owner.designationId) return { state: "stale", reason: "designation" };
  if (!sameCommission(accepted.commission, command.commission)) return { state: "refused", reason: "commission_mismatch" };

  const run = await database.prepare(
    `SELECT r.job_id AS jobId, r.definition_revision AS definitionRevision, r.occurrence_key AS occurrenceKey,
       r.definition_json AS definitionJson, j.customer_id AS customerId
     FROM content_job_runs r JOIN content_jobs j ON j.id = r.job_id WHERE r.id = ?`,
  ).bind(command.job.runId).first<Run>();
  if (!run || run.customerId !== customerId || run.jobId !== command.job.jobId
      || run.definitionRevision !== command.job.definitionRevision || run.occurrenceKey !== command.job.occurrenceKey) {
    return { state: "refused", reason: "occurrence_mismatch" };
  }

  if (existing) {
    // Re-prove the fences without writing: the same statement's WHERE, as a SELECT.
    const holds = await fencesHold(database, owner, command, run.definitionJson);
    return holds ? { state: "replay", linkId: existing.id } : { state: "stale", reason: "no_longer_current" };
  }

  const id = crypto.randomUUID();
  const write = await database.prepare(INSERT).bind(...values(id, owner, command, commandJson, run.definitionJson)).run();
  if (write.meta?.changes === 1) return { state: "linked", linkId: id };

  // Nothing written: an identity already linked elsewhere, a concurrent replay, or a fence moved.
  const raced = await readLink(database, customerId, command.retryId);
  if (raced) {
    if (raced.commandJson !== commandJson) return { state: "conflict", reason: "retry_reused" };
    return await fencesHold(database, owner, command, run.definitionJson)
      ? { state: "replay", linkId: raced.id } : { state: "stale", reason: "no_longer_current" };
  }
  const taken = await database.prepare(
    `SELECT 1 FROM marketing_assignment_links
     WHERE (customer_id = ?1 AND funnel_task_id = ?2 AND action_revision = ?3) OR run_id = ?4
        OR (job_id = ?5 AND definition_revision = ?6 AND occurrence_key = ?7)
        OR (?8 IS NOT NULL AND commission_system = ?8 AND commission_id = ?9) LIMIT 1`,
  ).bind(customerId, command.funnelTaskId, command.actionRevision, command.job.runId, command.job.jobId,
    command.job.definitionRevision, command.job.occurrenceKey, command.commission?.system ?? null,
    command.commission?.id ?? null).first();
  return taken ? { state: "conflict", reason: "identity_already_linked" } : { state: "stale", reason: "no_longer_current" };
}

function values(id: string, owner: MarketingOwnerFence, command: AssignmentLinkCommand, commandJson: string, definitionJson: string) {
  return [
    id, command.customerId, command.siteId, command.retryId, commandJson,
    command.scope.project, command.scope.site, command.funnelTaskId, command.actionRevision,
    command.planRevision, command.contextRevision, command.commission?.system ?? null,
    command.job.runId, command.job.jobId, command.job.definitionRevision, command.job.occurrenceKey, definitionJson,
    owner.designationId, owner.actorId, command.commission?.id ?? null, new Date().toISOString(), owner.organizationId,
  ];
}

async function fencesHold(database: D1Database, owner: MarketingOwnerFence, command: AssignmentLinkCommand, definitionJson: string) {
  // Unused positions (the row's own values) are bound but not read; the fence clause is identical.
  return Boolean(await database.prepare(FENCES_HOLD).bind(...values("check", owner, command, "", definitionJson)).first());
}

async function readLink(database: D1Database, customerId: string, retryId: string) {
  return database.prepare(
    "SELECT id, command_json AS commandJson FROM marketing_assignment_links WHERE customer_id = ? AND retry_id = ?",
  ).bind(customerId, retryId).first<{ id: string; commandJson: string }>();
}
