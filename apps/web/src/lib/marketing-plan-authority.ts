import { z } from "zod";
import type { D1Database } from "./d1";
import { marketingOwnerAuthority, ownerFenceSql, type MembershipLookup, type RequestIdentity } from "./marketing-owner";
import type { MarketingViewer } from "./marketing-strategy";
import { compareReviewTimes } from "./marketing-time";

/** Ledger timestamps are UTC instants, including any sub-millisecond precision. */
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

export function exactPlanGrantSql(grant: Parameters<typeof ownerFenceSql>[0] & { designatedAt: string }) {
  return `${ownerFenceSql(grant)} AND ${unchangedPlanGrant(grant.designation, grant.designatedAt)}
    AND (SELECT COUNT(*) FROM marketing_owner_designations
      WHERE customer_id = ${grant.customer} AND revoked_at IS NULL) = 1`;
}

/** No fallback membership source. The final local statement must still check the returned grant. */
export async function readMarketingPlanOwner(
  db: D1Database, viewer: MarketingViewer, request: RequestIdentity, customerId: string,
  membership: Pick<MembershipLookup, "member">,
) {
  if (typeof membership?.member !== "function" || viewer.actorId !== request.userId
    || !await viewer.canAccess(customerId) || !await viewer.canDecide(customerId)) return null;
  const owner = await marketingOwnerAuthority(db, customerId, request, {
    member: (organization, user) => membership.member(organization, user),
    members: async () => [],
  });
  return viewer.actorId === request.userId ? owner : null;
}
