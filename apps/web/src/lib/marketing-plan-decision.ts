/**
 * Server-only owner acceptance ledger. Nothing calls this writer in production.
 * This records a decision, not confirmation by the peer or permission to prepare work.
 */
import { z } from "zod";
import type { D1Database } from "./d1";
import {
  marketingOwnerAuthority, ownerFenceSql, type MarketingOwnerFence, type MembershipLookup, type RequestIdentity,
} from "./marketing-owner";
import { marketingId, marketingRevision, readScopedMarketingStrategy, type MarketingPeer, type MarketingRefs, type MarketingViewer } from "./marketing-strategy";
import { compareReviewTimes } from "./marketing-time";

if (typeof window !== "undefined") throw new Error("marketing-plan-decision is server-only");

const text = z.string().regex(/\S/);
const identifier = text.refine(value => value === value.trim());
const scope = z.object({ business: marketingId, project: identifier, site: identifier }).strict();
const ownerSchema = z.object({ actorId: marketingId, organizationId: marketingId, designationId: marketingId }).strict();
const content = z.object({
  title: text, case: text, change: text, uncertainty: text, measure: text,
  sources: z.array(text).refine(sources => sources.some(source => source !== "context")),
  observation: text, ownerRole: text,
}).strict();
const item = z.object({ id: identifier, revision: marketingRevision.positive(), cycle: identifier, proposalIndex: marketingRevision }).strict();
const revisions = z.object({
  planRevision: marketingRevision, contextRevision: marketingRevision, storyRevision: marketingRevision,
  historyVersion: marketingRevision.positive(),
});
const commandSchema = revisions.extend({
  kind: z.literal("accept"),
  customerId: marketingId,
  siteId: marketingId,
  scope,
  retryId: marketingId,
  designationId: marketingId,
  item: item.extend({ expectedContent: content }),
  expectedObjective: text,
  measure: text,
  unit: text,
  reason: text,
}).strict();
export type AcceptMarketingPlanCommand = z.infer<typeof commandSchema>;

const reviewed = revisions.extend({ owner: ownerSchema, status: z.literal("reviewed"), refresh: z.undefined() });
const proposed = item.extend({
  status: z.literal("proposed"),
  // The original strategy item also carries these evidence fields. Keep unknown
  // decision fields out of the contract, even when the peer adds a new state.
  dependsOn: z.array(identifier).optional(),
  reasoning: text.optional(),
  cutoff: z.string().datetime({ offset: true }).optional(),
  contributors: z.array(identifier).optional(),
  planRevision: marketingRevision,
  objective: text,
  proposal: content,
  // Preserve the director's exact measure; a trusted review must also specify its unit.
  measure: text,
  unit: text,
});

/**
 * Trusted server seam, not a strategy-view adapter. Resolve independently of the review and
 * command. Read the current owner-bound review for those refs, not a client-supplied snapshot
 * or a lookup of the historical revisions requested by the command. There is no issuer here.
 */
export type MarketingPlanReviewSource = Pick<MarketingPeer, "resolve"> & {
  readOwnerReview(refs: MarketingRefs, owner: Readonly<MarketingOwnerFence>): Promise<unknown>;
};

const frozenDecision = z.object({
  schemaVersion: z.literal("marketing-plan-decision/1"),
  command: commandSchema,
  owner: ownerSchema,
  objective: text,
  nextPlanRevision: z.number().int().min(1).safe(),
}).strict();

type Receipt = { id: string; planRevision: number; createdAt: string };
export type StoredMarketingPlanDecision = Receipt & {
  commandJson: string; actorId: string; customerId: string; siteId: string; retryId: string; project: string; site: string;
};

/** Both ledger timestamps are UTC instants, including any sub-millisecond precision. */
export function validDecisionTime(value: unknown, earliest?: string): value is string {
  return typeof value === "string" && z.string().datetime().safeParse(value).success
    && compareReviewTimes(value, new Date().toISOString()) <= 0
    && (earliest === undefined || compareReviewTimes(value, earliest) >= 0);
}

/** Pin the local grant before the first live membership lookup. Recheck it in the final SQL. */
export async function planGrantTime(db: D1Database, customerId: string, request: RequestIdentity, designationId: string) {
  const grant = await db.prepare(`SELECT designated_at AS at FROM marketing_owner_designations
    WHERE customer_id = ?1 AND user_id = ?2 AND organization_id = ?3 AND id = ?4
      AND revoked_at IS NULL AND replaced_by IS NULL`)
    .bind(customerId, request.userId, request.orgId, designationId).first<{ at: string }>();
  return grant && validDecisionTime(grant.at) ? grant.at : null;
}

export function unchangedPlanGrant(designation: string, at: string) {
  return `EXISTS (SELECT 1 FROM marketing_owner_designations
    WHERE id = ${designation} AND designated_at = ${at} AND replaced_by IS NULL)`;
}

/** Unwrap only a well-formed decision that agrees with its persisted identity and revision. */
export function parseStoredMarketingPlanDecision(row: StoredMarketingPlanDecision) {
  let raw: unknown;
  try { raw = JSON.parse(row.commandJson); } catch { return null; }
  const saved = frozenDecision.safeParse(raw);
  if (!saved.success) return null;
  const { command, owner, nextPlanRevision, objective } = saved.data;
  if (!marketingId.safeParse(row.id).success || !validDecisionTime(row.createdAt)
    || nextPlanRevision !== row.planRevision || command.planRevision + 1 !== row.planRevision
    || command.customerId !== row.customerId || command.scope.business !== row.customerId
    || command.siteId !== row.siteId || command.retryId !== row.retryId || owner.actorId !== row.actorId
    || command.designationId !== owner.designationId
    || command.scope.project !== row.project || command.scope.site !== row.site
    || command.expectedObjective !== objective || command.measure !== command.item.expectedContent.measure) return null;
  return saved.data;
}

export const marketingPlanDecisionColumns = `id, plan_revision AS planRevision, created_at AS createdAt,
  command_json AS commandJson, actor_id AS actorId, customer_id AS customerId, site_id AS siteId,
  retry_id AS retryId, native_project AS project, native_site AS site`;

export type MarketingPlanDecisionResult =
  | { state: "recorded" | "replay"; receipt: Receipt }
  | { state: "refused" | "stale" | "conflict" | "unavailable"; reason: string };

const sameOwner = (a: MarketingOwnerFence, b: MarketingOwnerFence) =>
  a.actorId === b.actorId && a.organizationId === b.organizationId && a.designationId === b.designationId;
const READY_SITE = "EXISTS (SELECT 1 FROM sites WHERE id = ?3 AND customer_id = ?2 AND status = 'ready')";
const OWNER = ownerFenceSql({ designation: "?5", customer: "?2", actor: "?4", organization: "?6" });

const INSERT = `INSERT INTO marketing_decisions
    (id, customer_id, site_id, retry_id, actor_id, command_json, native_project, native_site, plan_revision, created_at)
  SELECT ?1, ?2, ?3, ?7, ?4, ?8, ?9, ?10, ?11 + 1, ?12
  WHERE ${READY_SITE} AND ${OWNER} AND ${unchangedPlanGrant("?5", "?15")}
    AND EXISTS (SELECT 1 FROM marketing_plans
      WHERE customer_id = ?2 AND plan_revision = ?11 AND context_revision = ?13 AND story_revision = ?14)
    AND EXISTS (SELECT 1 FROM tenant_provisioning WHERE customer_id = ?2 AND step = 'crawlseo_project' AND state = 'done')
    AND EXISTS (SELECT 1 FROM tenant_provisioning WHERE customer_id = ?2 AND step = 'crawlseo_site:' || ?3 AND state = 'done')
  ON CONFLICT DO NOTHING`;

// In the same D1 transaction, changes() belongs to the preceding INSERT. A pre-existing row
// (even if its id matches) is never authority to move the plan. Keep this immediately after INSERT.
const ADVANCE = `UPDATE marketing_plans SET plan_revision = ?1 + 1
  WHERE changes() = 1 AND customer_id = ?2 AND plan_revision = ?1 AND context_revision = ?3 AND story_revision = ?4
    AND EXISTS (SELECT 1 FROM marketing_decisions
      WHERE id = ?5 AND customer_id = ?2 AND plan_revision = ?1 + 1)`;

/**
 * `viewer` and `identity` are server-authenticated. Membership is injected so there is no
 * production call in this slice. D1 fences its own state, not a cross-service change after
 * the last peer or membership read. Any future commissioning requires separate confirmation.
 */
export async function recordMarketingPlanDecision(
  database: D1Database, viewer: MarketingViewer, identity: RequestIdentity, membership: MembershipLookup,
  input: unknown, peer?: MarketingPlanReviewSource,
): Promise<MarketingPlanDecisionResult> {
  const parsed = commandSchema.safeParse(input);
  if (!parsed.success) return { state: "refused", reason: "invalid_command" };
  const command = parsed.data;
  const { customerId, siteId, retryId, designationId, planRevision, contextRevision, storyRevision } = command;
  const actorId = viewer.actorId;
  const request = { userId: identity.userId, orgId: identity.orgId };
  if (command.scope.business !== customerId || actorId !== request.userId || !marketingId.safeParse(actorId).success
    || !marketingId.safeParse(request.orgId).success) {
    return { state: "refused", reason: "scope_or_actor_mismatch" };
  }
  // Do not let a missing injection select marketingOwnerAuthority's default live Clerk client.
  if (typeof membership?.member !== "function") return { state: "unavailable", reason: "membership_source_missing" };
  const commandJson = JSON.stringify(command);

  const currentOwner = async () => {
    if (viewer.actorId !== actorId || !await viewer.canAccess(customerId) || !await viewer.canDecide(customerId)) return null;
    const owner = await marketingOwnerAuthority(database, customerId, request, membership);
    return viewer.actorId === actorId && owner?.designationId === designationId ? owner : null;
  };
  // The same local owner and site fence applies to historical receipts, without live peer authority.
  const readExisting = (owner: MarketingOwnerFence, at: string) => database.prepare(
    `SELECT ${marketingPlanDecisionColumns}
     FROM marketing_decisions WHERE customer_id = ?2 AND retry_id = ?1 AND ${READY_SITE} AND ${OWNER}
       AND ${unchangedPlanGrant("?5", "?7")}`,
  ).bind(retryId, customerId, siteId, owner.actorId, owner.designationId, owner.organizationId, at).first<StoredMarketingPlanDecision>();
  const replay = (row: StoredMarketingPlanDecision, owner: MarketingOwnerFence, at: string): MarketingPlanDecisionResult => {
    const saved = parseStoredMarketingPlanDecision(row);
    if (!saved || !validDecisionTime(row.createdAt, at)) return { state: "unavailable", reason: "invalid_stored_decision" };
    if (row.actorId !== owner.actorId || row.siteId !== siteId || !sameOwner(saved.owner, owner)
      || JSON.stringify(saved.command) !== commandJson) return { state: "conflict", reason: "retry_reused" };
    return { state: "replay", receipt: { id: row.id, planRevision: row.planRevision, createdAt: row.createdAt } };
  };

  try {
    const at = await planGrantTime(database, customerId, request, designationId);
    if (!at) return { state: "refused", reason: "owner_required" };
    const owner = await currentOwner();
    if (!owner) return { state: "refused", reason: "owner_required" };
    const existing = await readExisting(owner, at);
    if (existing) return replay(existing, owner, at);
    if (!peer) return { state: "unavailable", reason: "owner_review_source_missing" };

    const result = await readScopedMarketingStrategy(database, viewer, { customerId, siteId }, {
      resolve: refs => peer.resolve(refs),
      read: async refs => {
        // Membership and site resolution both yield. Do not disclose the owner or request
        // a private review if the original local grant moved during either lookup.
        const current = await database.prepare(`SELECT 1 WHERE ${ownerFenceSql({
          customer: "?1", actor: "?2", organization: "?3", designation: "?4",
        })} AND ${unchangedPlanGrant("?4", "?5")}`)
          .bind(customerId, actorId, owner.organizationId, designationId, at).first();
        if (!current || viewer.actorId !== actorId) return null;
        return peer.readOwnerReview(refs, { ...owner });
      },
    });
    if (!result) return { state: "unavailable", reason: "scoped_review_unavailable" };
    const view = result.view;
    if (view.scope.project !== command.scope.project || view.scope.site !== command.scope.site) {
      return { state: "refused", reason: "native_scope_mismatch" };
    }
    const review = reviewed.safeParse(view);
    if (!review.success || !sameOwner(review.data.owner, owner)) return { state: "stale", reason: "owner_review_required" };
    if (review.data.historyVersion !== command.historyVersion || review.data.planRevision !== planRevision || review.data.contextRevision !== contextRevision
      || review.data.storyRevision !== storyRevision) return { state: "stale", reason: "review_revisions_moved" };

    const items = view.items;
    const candidate = proposed.safeParse(items.find(entry => entry.id === command.item.id));
    if (!candidate.success || new Set(items.map(entry => entry.id)).size !== items.length) {
      return { state: "stale", reason: "unique_proposed_item_required" };
    }
    const selected = candidate.data;
    if (items.filter(entry => entry.cycle === selected.cycle && entry.proposalIndex === selected.proposalIndex).length !== 1) {
      return { state: "stale", reason: "ambiguous_proposal_index" };
    }
    if (selected.planRevision !== planRevision || selected.revision !== command.item.revision
      || selected.cycle !== command.item.cycle || selected.proposalIndex !== command.item.proposalIndex
      || JSON.stringify(selected.proposal) !== JSON.stringify(command.item.expectedContent)
      || selected.objective !== command.expectedObjective || selected.measure !== selected.proposal.measure
      || selected.measure !== command.measure || selected.unit !== command.unit) {
      return { state: "stale", reason: "proposal_mismatch" };
    }

    const receipt = { id: crypto.randomUUID(), planRevision: planRevision + 1, createdAt: new Date().toISOString() };
    if (!validDecisionTime(receipt.createdAt, at)) return { state: "unavailable", reason: "clock_regressed" };
    const frozen: z.infer<typeof frozenDecision> = {
      schemaVersion: "marketing-plan-decision/1",
      command: { ...command, item: { ...command.item, expectedContent: selected.proposal }, measure: selected.measure, unit: selected.unit },
      owner, objective: selected.objective, nextPlanRevision: receipt.planRevision,
    };
    const batch = [
      database.prepare(INSERT).bind(receipt.id, customerId, siteId, actorId, designationId, owner.organizationId,
        retryId, JSON.stringify(frozen), view.scope.project, view.scope.site, planRevision, receipt.createdAt, contextRevision, storyRevision, at),
      database.prepare(ADVANCE).bind(planRevision, customerId, contextRevision, storyRevision, receipt.id),
    ];
    // The last async check before D1 writes is live membership, even if the review took time.
    const stillOwner = await currentOwner();
    if (!stillOwner || !sameOwner(stillOwner, owner)) return { state: "refused", reason: "owner_required" };
    const [insert, advance] = await database.batch(batch);
    if (insert?.success && advance?.success && insert.meta.changes === 1 && advance.meta.changes === 1) {
      return { state: "recorded", receipt };
    }
    if (!insert?.success || !advance?.success || insert.meta.changes !== 0 || advance.meta.changes !== 0) {
      return { state: "unavailable", reason: "write_outcome_unknown" };
    }
    const replayOwner = await currentOwner();
    if (!replayOwner || !sameOwner(replayOwner, owner)) return { state: "refused", reason: "owner_required" };
    const raced = await readExisting(replayOwner, at);
    return raced ? replay(raced, replayOwner, at) : { state: "stale", reason: "write_fence_moved" };
  } catch {
    // An unavailable peer/authority or an uncertain database response is never a new acceptance.
    // The caller can retry only with the original command and retry id.
    return { state: "unavailable", reason: "decision_unavailable" };
  }
}
