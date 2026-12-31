import "server-only";

import type { D1Database } from "./d1";
import { marketingOwnerAuthority, ownerFenceSql, type MembershipLookup, type RequestIdentity } from "./marketing-owner";
import {
  marketingPlanDecisionColumns, parseStoredMarketingPlanDecision, validDecisionTime, type StoredMarketingPlanDecision,
} from "./marketing-plan-decision";
import {
  marketingId, marketingRevision, readMarketingRefs, type MarketingPeer, type MarketingRefs, type MarketingTarget, type MarketingViewer,
} from "./marketing-strategy";
import type { OwnerDecisionView } from "./owner-decision-view";

export type OwnerDecisionTarget = MarketingTarget & { decisionId: string };

// No peer review body or command is accepted from the caller. The trusted resolver must
// look up the native project and site using only the platform's exact provisioned refs.
export type OwnerDecisionMapping = Pick<MarketingPeer, "resolve">;

type Snapshot = {
  designatedAt: string;
  currentPlan: number | null;
  currentStory: number | null;
  currentContext: number | null;
  acknowledgedAt: unknown;
} & (StoredMarketingPlanDecision | { id: null });

const fence = ownerFenceSql({ designation: "?4", customer: "?1", actor: "?5", organization: "?6" });
const snapshotSql = `
  WITH exact_decision AS (
    SELECT ${marketingPlanDecisionColumns}, acknowledged_at AS acknowledgedAt
    FROM marketing_decisions WHERE customer_id = ?1 AND site_id = ?2 AND id = ?3
  )
  SELECT d.designated_at AS designatedAt, p.plan_revision AS currentPlan,
    p.story_revision AS currentStory, p.context_revision AS currentContext, e.*
  FROM marketing_owner_designations d
  LEFT JOIN marketing_plans p ON p.customer_id = d.customer_id
  LEFT JOIN exact_decision e ON 1 = 1
  WHERE d.id = ?4 AND d.replaced_by IS NULL AND ${fence}
    AND EXISTS (SELECT 1 FROM sites WHERE id = ?2 AND customer_id = ?1 AND status = 'ready')
    AND EXISTS (SELECT 1 FROM tenant_provisioning
      WHERE customer_id = ?1 AND step = 'crawlseo_project' AND state = 'done')
    AND EXISTS (SELECT 1 FROM tenant_provisioning
      WHERE customer_id = ?1 AND step = 'crawlseo_site:' || ?2 AND state = 'done')`;

const unavailable = (): OwnerDecisionView => ({ state: "unavailable" });
const nativeRef = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value === value.trim();

async function resolve(source: OwnerDecisionMapping, refs: MarketingRefs) {
  const mapping = await source.resolve({ ...refs });
  if (!mapping || mapping.customerId !== refs.customerId || mapping.siteId !== refs.siteId
    || mapping.projectRef !== refs.projectRef || mapping.siteRef !== refs.siteRef || mapping.business !== refs.customerId
    || !nativeRef(mapping.project) || !nativeRef(mapping.site)) return null;
  return { project: mapping.project, site: mapping.site };
}

/**
 * Server-authenticated identity/viewer only. No production adapters or fallback membership.
 * An exact ID outside the selected business/site is indistinguishable from a nonexistent ID.
 * The final SQL statement reads local authority, revisions, and decision in one snapshot;
 * independent membership and native mapping are live reads, not a cross-service transaction.
 */
export async function readOwnerDecision(
  database: D1Database, viewer: MarketingViewer, identity: RequestIdentity, target: OwnerDecisionTarget,
  membership: Pick<MembershipLookup, "member">, mappingSource: OwnerDecisionMapping,
): Promise<OwnerDecisionView> {
  const { customerId, siteId, decisionId } = target;
  const request = { userId: identity.userId, orgId: identity.orgId };
  const actorId = viewer.actorId;
  if (actorId !== request.userId || ![actorId, request.orgId, customerId, siteId, decisionId]
    .every(id => marketingId.safeParse(id).success)
    || typeof membership?.member !== "function" || typeof mappingSource?.resolve !== "function") return unavailable();

  const currentOwner = async () => {
    if (viewer.actorId !== actorId || !await viewer.canAccess(customerId) || !await viewer.canDecide(customerId)) return null;
    // The shared helper accepts MembershipLookup, but a list can never prove current membership.
    return marketingOwnerAuthority(database, customerId, request, {
      member: async (organization, user) => {
        try { return await membership.member(organization, user); } catch { return null; }
      },
      members: async () => [],
    });
  };

  try {
    const owner = await currentOwner();
    if (!owner || !marketingId.safeParse(owner.designationId).success) return unavailable();
    const grant = await database.prepare(`SELECT designated_at AS designatedAt FROM marketing_owner_designations
      WHERE id = ?1 AND revoked_at IS NULL AND replaced_by IS NULL`)
      .bind(owner.designationId).first<{ designatedAt: string }>();
    if (!grant || !validDecisionTime(grant.designatedAt)) return unavailable();
    const refs = await readMarketingRefs(database, { customerId, siteId });
    if (!refs) return unavailable();
    const mapping = await resolve(mappingSource, refs);
    if (!mapping) return unavailable();

    const currentRefs = await readMarketingRefs(database, { customerId, siteId });
    const currentMapping = currentRefs && await resolve(mappingSource, currentRefs);
    if (!currentMapping || currentMapping.project !== mapping.project || currentMapping.site !== mapping.site) return unavailable();

    const stillOwner = await currentOwner();
    if (!stillOwner || stillOwner.designationId !== owner.designationId) return unavailable();
    const result = await database.prepare(snapshotSql)
      .bind(customerId, siteId, decisionId, owner.designationId, actorId, owner.organizationId)
      .all<Snapshot>();
    if (!result.success || result.results.length !== 1) return unavailable();
    const row = result.results[0]!;
    if (viewer.actorId !== actorId || row.designatedAt !== grant.designatedAt || !validDecisionTime(row.designatedAt)) return unavailable();
    if (row.id === null) return { state: "absent" };

    const saved = parseStoredMarketingPlanDecision(row);
    if (!saved || row.id !== decisionId || row.customerId !== customerId || row.siteId !== siteId
      || row.project !== mapping.project || row.site !== mapping.site
      || saved.owner.actorId !== actorId || saved.owner.organizationId !== owner.organizationId
      || saved.owner.designationId !== owner.designationId || !validDecisionTime(row.createdAt, row.designatedAt)
      || (row.acknowledgedAt !== null && !validDecisionTime(row.acknowledgedAt, row.createdAt))) return unavailable();

    const { command } = saved;
    const current = [row.currentPlan, row.currentStory, row.currentContext];
    const recorded = [row.planRevision, command.storyRevision, command.contextRevision];
    const revisions = current.map(value => marketingRevision.safeParse(value));
    if (revisions.some((value, i) => !value.success || value.data < recorded[i]!)) return unavailable();
    const earlier = current.some((value, i) => value !== recorded[i]);
    const { title, change, observation, case: rationale, uncertainty } = command.item.expectedContent;
    return {
      state: earlier ? "earlier" : row.acknowledgedAt === null ? "awaiting-confirmation" : "confirmed",
      proposal: { title, change, observation, case: rationale, uncertainty },
      reason: command.reason,
      objective: saved.objective,
      measure: command.measure,
      unit: command.unit,
      recordedAt: row.createdAt,
      planRevision: row.planRevision,
    };
  } catch {
    return unavailable();
  }
}
