import { z } from "zod";
import type { D1Database } from "./d1";
import { currentMarketingOwner, type MarketingOwnerFence, type MembershipLookup, type RequestIdentity } from "./marketing-owner";
import { exactPlanGrantSql, planGrantTime, readMarketingPlanOwner, validDecisionTime } from "./marketing-plan-authority";
import { marketingId, marketingRevision, type MarketingTarget, type MarketingViewer } from "./marketing-strategy";
import { acceptedHistory, acceptedRevision, materializedFacts } from "./marketing-review-facts";
import { canonicalStory, currentProfile, eligibleProfileCount, parseJson } from "./marketing-story-primitives";
import { compareReviewTimes } from "./marketing-time";

if (typeof window !== "undefined") throw new Error("marketing-current-story is server-only");

type StoryScopeSql = { customer: string; site: string; actor: string; organization: string; designation: string; designatedAt: string };

/** One local snapshot: use only with server-owned SQL expressions, not request text. */
export function marketingStorySnapshotSql(scope: StoryScopeSql) {
  const { customer, site, actor, organization, designation, designatedAt } = scope;
  return `(SELECT json_object(
      'planRevision', mp.plan_revision, 'contextRevision', mp.context_revision, 'storyRevision', mp.story_revision,
      'originContext', sp.context_revision, 'confirmedAt', sp.confirmed_at, 'retryId', sp.retry_id,
      'profileId', sp.profile_id, 'profileSiteId', sp.profile_site_id, 'profileRevision', sp.profile_revision,
      'storyJson', sp.story_json, 'history', (${acceptedHistory("mp.customer_id")} || ''),
      'profileCount', ${eligibleProfileCount("mp.customer_id", "sp.confirmed_site_id")},
      'profileMatches', (${currentProfile("mp.customer_id", "sp.confirmed_site_id", "sp.profile_id",
        "sp.profile_site_id", "sp.profile_revision", "sp.story_json")})
    )
    FROM marketing_plans mp JOIN marketing_story_provenance sp
      ON sp.customer_id = mp.customer_id AND sp.story_revision = mp.story_revision
    WHERE mp.customer_id = ${customer} AND mp.story_revision > 0
      AND sp.confirmed_site_id = ${site}
      AND sp.actor_id = ${actor} AND sp.organization_id = ${organization}
      AND sp.designation_id = ${designation} AND sp.designated_at = ${designatedAt}
      AND ${exactPlanGrantSql(scope)}
      AND EXISTS (SELECT 1 FROM sites WHERE id = ${site} AND customer_id = ${customer} AND status = 'ready'))`;
}

/** CAS for a validated pin. Equality rechecks the exact local facts, not just revision numbers. */
export function exactCurrentMarketingStorySql(scope: StoryScopeSql, pin: string) {
  return `${marketingStorySnapshotSql(scope)} = ${pin}`;
}

const snapshotSchema = z.object({
  planRevision: marketingRevision, contextRevision: marketingRevision, storyRevision: marketingRevision.positive(),
  originContext: marketingRevision, confirmedAt: z.string(), retryId: marketingId,
  profileId: marketingId, profileSiteId: marketingId.nullable(), profileRevision: marketingRevision.positive(),
  storyJson: z.string(), history: z.string(), profileCount: marketingRevision, profileMatches: z.union([z.literal(0), z.literal(1)]),
}).strict();

/** For server-owned snapshots only. A valid historical story need not match Settings now. */
export function validateMarketingStorySnapshot(
  raw: string | null, target: MarketingTarget, designatedAt: string, decisionAt?: string,
) {
  if (raw === null || !validDecisionTime(designatedAt)) return null;
  const result = snapshotSchema.safeParse(parseJson(raw));
  if (!result.success) return null;
  const s = result.data;
  const story = canonicalStory(s.storyJson);
  if (!story || (s.profileSiteId !== null && s.profileSiteId !== target.siteId)
    || !validDecisionTime(s.confirmedAt, designatedAt)
    || (decisionAt !== undefined && compareReviewTimes(s.confirmedAt, decisionAt) > 0)
    || s.originContext > s.contextRevision || acceptedRevision(s.history, target.customerId) !== s.contextRevision) return null;
  return {
    current: s.profileCount === 1 && s.profileMatches === 1, profileCount: s.profileCount,
    confirmedAt: s.confirmedAt, history: s.history, storyJson: s.storyJson,
    value: { story, planRevision: s.planRevision, contextRevision: s.contextRevision, storyRevision: s.storyRevision },
  };
}

const STORE_SCOPE = { customer: "?1", site: "?2", actor: "?3", organization: "?4", designation: "?5", designatedAt: "?6" };

/** Internal pin read, only after a fresh authenticated owner check. Do not send the pin to a peer. */
export async function readMarketingStoryPin(
  db: D1Database, target: MarketingTarget, owner: MarketingOwnerFence, designatedAt: string, requireProvisioning: boolean | "review" = false,
) {
  const row = await db.prepare(`SELECT ${marketingStorySnapshotSql(STORE_SCOPE)} AS pin
    ${requireProvisioning === "review" ? `, ${materializedFacts("?1")} AS materialized` : ""}
    ${requireProvisioning ? `WHERE EXISTS (SELECT 1 FROM tenant_provisioning
      WHERE customer_id = ?1 AND step = 'crawlseo_project' AND state = 'done')
    AND EXISTS (SELECT 1 FROM tenant_provisioning
      WHERE customer_id = ?1 AND step = 'crawlseo_site:' || ?2 AND state = 'done')` : ""}`)
    .bind(target.customerId, target.siteId, owner.actorId, owner.organizationId, owner.designationId, designatedAt)
    .first<{ pin: string | null; materialized?: string }>();
  const story = row && validateMarketingStorySnapshot(row.pin, target, designatedAt);
  return story?.current && row?.pin != null ? { ...story.value, pin: row.pin, confirmedAt: story.confirmedAt,
    history: story.history, storyJson: story.storyJson, materialized: row.materialized } : null;
}

/** Private review input. No command, peer, or approval is involved in establishing this story. */
export async function authenticatedStorySnapshot(
  db: D1Database, viewer: MarketingViewer, identity: RequestIdentity, target: MarketingTarget,
  membership: Pick<MembershipLookup, "member">, mode: "story" | "review",
) {
  const request = { userId: identity.userId, orgId: identity.orgId };
  const { customerId, siteId } = target;
  if (viewer.actorId !== request.userId || typeof membership?.member !== "function"
    || ![request.userId, request.orgId, customerId, siteId].every(id => marketingId.safeParse(id).success)) return null;
  try {
    const grant = await currentMarketingOwner(db, customerId);
    if (!grant || !marketingId.safeParse(grant.id).success) return null;
    const at = await planGrantTime(db, customerId, request, grant.id);
    if (!at) return null;
    const owner = await readMarketingPlanOwner(db, viewer, request, customerId, membership);
    if (!owner || owner.designationId !== grant.id) return null;
    const result = await readMarketingStoryPin(db, { customerId, siteId }, owner, at, mode === "review" ? mode : false);
    if (!result || viewer.actorId !== request.userId || identity.userId !== request.userId || identity.orgId !== request.orgId) return null;
    return { ...result, owner, designatedAt: at };
  } catch {
    return null;
  }
}

export async function readCurrentMarketingStory(
  db: D1Database, viewer: MarketingViewer, identity: RequestIdentity, target: MarketingTarget,
  membership: Pick<MembershipLookup, "member">,
) {
  const result = await authenticatedStorySnapshot(db, viewer, identity, target, membership, "story");
  if (!result) return null;
  const { story, planRevision, contextRevision, storyRevision } = result;
  return { story, planRevision, contextRevision, storyRevision };
}
