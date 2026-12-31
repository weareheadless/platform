import { z } from "zod";
import type { D1Database } from "./d1";
import { currentMarketingOwner, type MembershipLookup, type RequestIdentity } from "./marketing-owner";
import { exactPlanGrantSql, readMarketingPlanOwner, validDecisionTime } from "./marketing-plan-authority";
import { exactCurrentMarketingStorySql, readMarketingStoryPin } from "./marketing-current-story";
import { marketingPlanDecisionColumns, parseStoredMarketingPlanDecision, type AcceptMarketingPlanCommand, type StoredMarketingPlanDecision } from "./marketing-plan-decision";
import { compareReviewTimes } from "./marketing-time";
import { marketingId, readMarketingRefs, type MarketingPeer, type MarketingScope, type MarketingViewer } from "./marketing-strategy";

if (typeof window !== "undefined") throw new Error("marketing-plan-acknowledgement is server-only");

type ConfirmationCommand = {
  decisionId: string; designationId: string; actorId: string; scope: MarketingScope;
  revision: number; previousRevision: number; contextRevision: number; storyRevision: number;
  historyVersion: number; opportunity: string; recommendationRevision: number; cycle: string; proposalIndex: number;
  objective: string; proposal: AcceptMarketingPlanCommand["item"]["expectedContent"];
  metric: string; unit: string; reason: string;
};
type ConfirmationAuthority = {
  scope: MarketingScope & { owner: string }; decisionId: string; designationId: string; organizationId: string;
  planRevision: number; contextRevision: number; storyRevision: number;
};

/**
 * The trusted peer independently resolves refs and privately retains the original pre-decision
 * pin. It must not substitute a fresh review, and must bound its calls (reject on timeout).
 * Nothing supplies a production implementation here.
 */
export type MarketingPlanAcknowledgementPeer = Pick<MarketingPeer, "resolve"> & {
  confirm(authority: ConfirmationAuthority, command: ConfirmationCommand): Promise<unknown>;
};

const targetSchema = z.object({ customerId: marketingId, siteId: marketingId, decisionId: marketingId }).strict();
const replySchema = z.object({
  state: z.enum(["recorded", "replay"]),
  receipt: z.object({
    decisionId: marketingId, planRevision: z.number().int().positive().safe(), historyVersion: z.number().int().positive().safe(),
  }).strict(),
}).strict();
type Receipt = z.infer<typeof replySchema>["receipt"] & { acknowledgedAt: string };
export type MarketingPlanAcknowledgementResult =
  | { state: "acknowledged" | "replay"; receipt: Receipt }
  | { state: "refused" | "unavailable" | "uncertain"; reason: string };

const OWNER = { designation: "?12", customer: "?2", site: "?3", actor: "?5", organization: "?11", designatedAt: "?13" };
const FENCE = `id = ?1 AND marketing_decisions.customer_id = ?2 AND site_id = ?3 AND retry_id = ?4 AND actor_id = ?5
  AND command_json = ?6 AND native_project = ?7 AND native_site = ?8 AND marketing_decisions.plan_revision = ?9 AND created_at = ?10
  AND EXISTS (SELECT 1 FROM sites WHERE id = ?3 AND customer_id = ?2 AND status = 'ready')
  AND EXISTS (SELECT 1 FROM tenant_provisioning WHERE customer_id = ?2 AND step = 'crawlseo_project' AND state = 'done')
  AND EXISTS (SELECT 1 FROM tenant_provisioning WHERE customer_id = ?2 AND step = 'crawlseo_site:' || ?3 AND state = 'done')
  AND ${exactPlanGrantSql(OWNER)}`;

/**
 * Reconcile one frozen decision. The receipt says only that the two ledgers correspond;
 * it does not authorize any follow-on work. D1 fences local changes atomically, not changes
 * in another service after the last live scope or membership check.
 */
export async function acknowledgeMarketingPlanDecision(
  database: D1Database, viewer: MarketingViewer, identity: RequestIdentity, membership: MembershipLookup,
  input: unknown, peer: MarketingPlanAcknowledgementPeer,
): Promise<MarketingPlanAcknowledgementResult> {
  const target = targetSchema.safeParse(input);
  const request = { userId: identity.userId, orgId: identity.orgId };
  if (!target.success || !marketingId.safeParse(request.userId).success || request.userId !== viewer.actorId) {
    return { state: "refused", reason: "invalid_scope_or_actor" };
  }
  if (typeof membership?.member !== "function" || typeof peer?.resolve !== "function" || typeof peer?.confirm !== "function") {
    return { state: "unavailable", reason: "trusted_source_missing" };
  }
  const { customerId, siteId, decisionId } = target.data;
  const currentOwner = () => readMarketingPlanOwner(database, viewer, request, customerId, membership);
  const uncertain = (reason: string) => ({ state: "uncertain" as const, reason });
  try {
    const grant = await currentMarketingOwner(database, customerId);
    const owner = await currentOwner();
    if (!owner || grant?.id !== owner.designationId) return { state: "refused", reason: "owner_required" };
    const row = await database.prepare(
      `SELECT ${marketingPlanDecisionColumns},
         acknowledged_at AS at,
         (SELECT designated_at FROM marketing_owner_designations WHERE id = ?1 AND replaced_by IS NULL) AS designatedAt
       FROM marketing_decisions WHERE id = ?2 AND customer_id = ?3 AND site_id = ?4`,
    ).bind(owner.designationId, decisionId, customerId, siteId)
      .first<StoredMarketingPlanDecision & { at: string | null; designatedAt: string | null }>();
    if (!row) return { state: "refused", reason: "scoped_decision_not_found" };
    const saved = parseStoredMarketingPlanDecision(row);
    if (!saved) return { state: "unavailable", reason: "invalid_stored_decision" };
    const sameOwner = (candidate: typeof owner | null) =>
      candidate?.actorId === saved.owner.actorId && candidate.organizationId === saved.owner.organizationId
      && candidate.designationId === saved.owner.designationId;
    if (!sameOwner(owner)) return { state: "refused", reason: "original_owner_required" };
    if (!validDecisionTime(row.designatedAt) || row.designatedAt !== grant.designatedAt || !validDecisionTime(row.createdAt, row.designatedAt))
      return { state: "unavailable", reason: "invalid_decision_grant" };
    const { command } = saved;
    const resolveScope = async () => {
      const refs = await readMarketingRefs(database, target.data);
      if (!refs) return null;
      const native = await peer.resolve({ ...refs });
      if (!native || native.customerId !== customerId || native.siteId !== siteId || native.projectRef !== refs.projectRef
        || native.siteRef !== refs.siteRef || native.business !== customerId
        || native.project !== row.project || native.site !== row.site) return null;
      return { business: native.business, project: native.project, site: native.site };
    };
    const values = [row.id, customerId, siteId, row.retryId, owner.actorId, row.commandJson, row.project, row.site,
      row.planRevision, row.createdAt, owner.organizationId, owner.designationId, row.designatedAt];
    const story = row.at === null ? await readMarketingStoryPin(database, target.data, owner, row.designatedAt, true) : null;
    if (row.at === null && (!story || story.planRevision !== row.planRevision
      || story.contextRevision !== command.contextRevision || story.storyRevision !== command.storyRevision
      || !validDecisionTime(row.createdAt, story.confirmedAt))) return uncertain("local_fence_moved");
    const readExact = () => database.prepare(
      `SELECT acknowledged_at AS at FROM marketing_decisions WHERE ${FENCE}
       ${story ? `AND ${exactCurrentMarketingStorySql(OWNER, "?14")}` : ""}`,
    ).bind(...values, ...(story ? [story.pin] : [])).first<{ at: string | null }>();
    const scope = await resolveScope();
    if (!scope || !sameOwner(await currentOwner())) return uncertain("scope_or_authority_moved");
    const current = await readExact();
    if (!current || viewer.actorId !== request.userId) return uncertain("local_fence_moved");

    const expected = { decisionId: row.id, planRevision: row.planRevision, historyVersion: command.historyVersion + 1 };
    const replay = (at: unknown): MarketingPlanAcknowledgementResult => {
      return validDecisionTime(at, row.createdAt) ? { state: "replay", receipt: { ...expected, acknowledgedAt: at } }
        : uncertain("invalid_acknowledgement");
    };
    if (current.at !== null) return replay(current.at);
    if (!story) return uncertain("local_fence_moved");

    const wire: ConfirmationCommand = {
      decisionId: row.id, designationId: saved.owner.designationId, actorId: row.actorId, scope: command.scope,
      revision: row.planRevision, previousRevision: command.planRevision, contextRevision: command.contextRevision,
      storyRevision: command.storyRevision, historyVersion: command.historyVersion, opportunity: command.item.id,
      recommendationRevision: command.item.revision, cycle: command.item.cycle, proposalIndex: command.item.proposalIndex,
      objective: saved.objective, proposal: command.item.expectedContent, metric: command.measure, unit: command.unit, reason: command.reason,
    };
    const authority: ConfirmationAuthority = {
      scope: { ...scope, owner: owner.actorId }, decisionId, designationId: owner.designationId, organizationId: owner.organizationId,
      planRevision: story.planRevision, contextRevision: story.contextRevision, storyRevision: story.storyRevision,
    };
    let rawReply: unknown;
    try { rawReply = await peer.confirm(authority, wire); } catch { return uncertain("peer_outcome_unknown"); }
    const reply = replySchema.safeParse(rawReply);
    if (!reply.success || reply.data.receipt.decisionId !== expected.decisionId
      || reply.data.receipt.planRevision !== expected.planRevision || reply.data.receipt.historyVersion !== expected.historyVersion) {
      return uncertain("peer_receipt_mismatch");
    }

    if (!await resolveScope() || !sameOwner(await currentOwner())) return uncertain("scope_or_authority_moved");
    const acknowledgedAt = new Date().toISOString();
    if (compareReviewTimes(acknowledgedAt, row.createdAt) < 0) return uncertain("clock_regressed");
    const result = await database.prepare(
      `UPDATE marketing_decisions SET acknowledged_at = ?14 WHERE ${FENCE} AND acknowledged_at IS NULL
       AND ${exactCurrentMarketingStorySql(OWNER, "?15")}`,
    ).bind(...values, acknowledgedAt, story.pin).run();
    if (result.success && result.meta.changes === 1) return { state: "acknowledged", receipt: { ...expected, acknowledgedAt } };
    if (!result.success || result.meta.changes !== 0) return uncertain("local_outcome_unknown");
    const raced = await readExact();
    return raced?.at != null ? replay(raced.at) : uncertain("local_fence_moved");
  } catch {
    return uncertain("acknowledgement_outcome_unknown");
  }
}
