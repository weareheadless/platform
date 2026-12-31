/**
 * Server-only initialisation from an explicit confirmation, not from a Settings save, profile
 * version or knowledge projection. Nothing calls this writer in production.
 */
import { z } from "zod";
import type { D1Database } from "./d1";
import { marketingFactChangeSchema } from "./marketing-facts";
import { planGrantTime, unchangedPlanGrant, validDecisionTime } from "./marketing-plan-decision";
import {
  marketingOwnerAuthority, ownerFenceSql, type MarketingOwnerFence, type MembershipLookup, type RequestIdentity,
} from "./marketing-owner";
import { marketingId, marketingRevision, type MarketingViewer } from "./marketing-strategy";
import { cleanBrandscript } from "./profile";

if (typeof window !== "undefined") throw new Error("marketing-plan-origin is server-only");

const commandSchema = z.object({
  kind: z.literal("confirm_story"),
  customerId: marketingId,
  siteId: marketingId,
  designationId: marketingId,
  retryId: marketingId,
  profileId: marketingId,
  profileSiteId: marketingId.nullable(),
  profileRevision: marketingRevision.positive(),
  contextRevision: marketingRevision,
  // The exact original JSON displayed for confirmation, as stored by Settings. A precondition,
  // never a source of story content.
  expectedStoryJson: z.string().min(1),
}).strict();
export type ConfirmMarketingStoryCommand = z.infer<typeof commandSchema>;

type Profile = { profileSiteId: string | null; storyJson: string | null; profileRevision: number };
type Receipt = {
  profileId: string; profileRevision: number; profileSiteId: string | null; siteId: string; retryId: string;
  storyRevision: 1; planRevision: 0; contextRevision: number; confirmedAt: string;
};
type Origin = Omit<Receipt, "planRevision"> & MarketingOwnerFence & {
  storyJson: string; currentMatch: 0 | 1; designatedAt: string;
  currentPlan: number; currentContext: number; currentStory: number;
};
export type MarketingPlanOriginResult =
  | { state: "recorded" | "replay"; receipt: Receipt; currentStoryMatch: boolean }
  | { state: "refused" | "stale" | "conflict" | "unavailable"; reason: string };

function parseJson(raw: string): unknown {
  try { return JSON.parse(raw); } catch { return undefined; }
}

function canonicalStory(raw: string): boolean {
  // Validate by equality with the Settings writer's canonical output. Never save a cleaned copy
  // or silently drop unknown fields, excess entries, duplicate JSON keys, or noncanonical text.
  const canonical = cleanBrandscript(parseJson(raw));
  return canonical !== null && JSON.stringify(canonical) === raw &&
    new Set(canonical.segments.map(segment => segment.key)).size === canonical.segments.length;
}

// D1 generates the exact ordered accepted-event snapshot in both reads. Validate it with the
// ledger writer's schema before the batch, then compare it byte-for-byte in the guarded write.
// Projection acknowledgements and retained (unaccepted) events do not move accepted context.
const acceptedHistory = (customer: string) => `(
  SELECT json_group_array(json_array(context_revision, fact_revision, retry_id, site_id, fact_id, actor_id, payload_json))
  FROM (SELECT context_revision, fact_revision, retry_id, site_id, fact_id, actor_id, payload_json
    FROM marketing_fact_events WHERE customer_id = ${customer} AND accepted = 1
    ORDER BY context_revision, retry_id)
)`;
const eventRow = z.tuple([
  marketingRevision.positive(), marketingRevision.positive(), marketingId, z.union([marketingId, z.literal("")]),
  marketingId, marketingId, z.string(),
]);

function acceptedRevision(snapshot: string, customerId: string): number | null {
  const events = parseJson(snapshot);
  if (!Array.isArray(events)) return null;
  const facts = new Map<string, { revision: number; value: string | null }>();
  let revision = 0;
  for (const event of events) {
    const row = eventRow.safeParse(event);
    if (!row.success) return null;
    const [context, factRevision, retryId, siteId, factId, , payload] = row.data;
    const parsed = marketingFactChangeSchema.safeParse(parseJson(payload));
    if (!parsed.success || JSON.stringify(parsed.data) !== payload) return null;
    const change = parsed.data;
    const key = JSON.stringify([siteId, factId]);
    const previous = facts.get(key);
    if (context !== ++revision || change.customerId !== customerId || (change.siteId ?? "") !== siteId ||
        change.retryId !== retryId || change.factId !== factId || change.baseRevision !== (previous?.revision ?? 0) ||
        factRevision !== change.baseRevision + 1 || (change.value === null && previous?.value == null)) return null;
    facts.set(key, { revision: factRevision, value: change.value });
  }
  return revision;
}

const eligibleProfile = (customer: string, site: string) =>
  `p.customer_id = ${customer} AND p.status = 'ready' AND (p.site_id IS NULL OR p.site_id = ${site})`;
function currentProfile(customer: string, site: string, profile: string, scope: string, revision: string, story: string) {
  const eligible = eligibleProfile(customer, site);
  return `(SELECT COUNT(*) FROM business_profiles p WHERE ${eligible}) = 1
    AND EXISTS (SELECT 1 FROM business_profiles p WHERE ${eligible}
      AND p.id = ${profile} AND p.site_id IS ${scope} AND p.revision = ${revision} AND p.brandscript_json = ${story})`;
}
const READY_SITE = "EXISTS (SELECT 1 FROM sites WHERE id = ?2 AND customer_id = ?1 AND status = 'ready')";
const OWNER = ownerFenceSql({ customer: "?1", actor: "?3", organization: "?4", designation: "?5" });
const INITIALISE = `INSERT INTO marketing_plans (customer_id, context_revision, story_revision, plan_revision)
  SELECT ?1, ?6, 1, 0 WHERE ${READY_SITE} AND ${OWNER}
    AND ${unchangedPlanGrant("?5", "?12")}
    AND ${currentProfile("?1", "?2", "?7", "?8", "?9", "?10")}
    AND ${acceptedHistory("?1")} = ?11
  ON CONFLICT (customer_id) DO NOTHING`;
// The preceding INSERT is the only authorization for this statement. No conflict suppression:
// an unexpected failure to record provenance must roll the plan insert back with the batch.
const RECORD = `INSERT INTO marketing_story_provenance
  (customer_id, story_revision, context_revision, confirmed_site_id, profile_id, profile_site_id,
   profile_revision, story_json, actor_id, organization_id, designation_id, retry_id, confirmed_at, designated_at)
  SELECT ?1, 1, ?6, ?2, ?7, ?8, ?9, ?10, ?3, ?4, ?5, ?11, ?12, ?13 WHERE changes() = 1`;

/**
 * The viewer and identity are server-authenticated. The last async authority check reads live
 * membership; D1 fences local authority and the source at commit, not changes inside Clerk.
 * A receipt is historical even when its separately reported current match is true.
 */
export async function initialiseMarketingPlan(
  database: D1Database, viewer: MarketingViewer, identity: RequestIdentity, membership: MembershipLookup, input: unknown,
): Promise<MarketingPlanOriginResult> {
  const parsed = commandSchema.safeParse(input);
  if (!parsed.success) return { state: "refused", reason: "invalid_command" };
  const { customerId, siteId, designationId, retryId, profileId, profileSiteId, profileRevision, contextRevision, expectedStoryJson } = parsed.data;
  const actorId = viewer.actorId;
  const request = { userId: identity.userId, orgId: identity.orgId };
  if (actorId !== request.userId || !marketingId.safeParse(actorId).success || !marketingId.safeParse(request.orgId).success) {
    return { state: "refused", reason: "actor_mismatch" };
  }
  if (typeof membership?.member !== "function") return { state: "unavailable", reason: "membership_source_missing" };
  const currentOwner = async () => {
    if (viewer.actorId !== actorId || !await viewer.canAccess(customerId) || !await viewer.canDecide(customerId)) return null;
    const owner = await marketingOwnerAuthority(database, customerId, request, membership);
    return viewer.actorId === actorId && owner?.designationId === designationId ? owner : null;
  };
  const scope = (owner: MarketingOwnerFence) => [customerId, siteId, owner.actorId, owner.organizationId, owner.designationId] as const;
  const existing = async (owner: MarketingOwnerFence, at: string): Promise<MarketingPlanOriginResult | null> => {
    const origin = await database.prepare(`SELECT s.profile_id AS profileId, s.profile_site_id AS profileSiteId,
      s.profile_revision AS profileRevision, s.story_json AS storyJson, s.context_revision AS contextRevision,
      s.confirmed_site_id AS siteId, s.retry_id AS retryId, s.story_revision AS storyRevision,
      s.confirmed_at AS confirmedAt, s.actor_id AS actorId, s.organization_id AS organizationId,
      s.designation_id AS designationId, s.designated_at AS designatedAt,
      plan.plan_revision AS currentPlan, plan.story_revision AS currentStory, plan.context_revision AS currentContext,
      (${currentProfile("s.customer_id", "s.confirmed_site_id", "s.profile_id", "s.profile_site_id",
        "s.profile_revision", "s.story_json")}) AS currentMatch
      FROM marketing_plans plan LEFT JOIN marketing_story_provenance s
        ON s.customer_id = plan.customer_id AND s.story_revision = 1
      WHERE plan.customer_id = ?1 AND ${READY_SITE} AND ${OWNER} AND ${unchangedPlanGrant("?5", "?6")}`)
      .bind(...scope(owner), at).first<Origin | { retryId: null }>();
    if (!origin) return null;
    if (origin.retryId !== retryId) return { state: "conflict", reason: "plan_already_exists" };
    if (origin.designatedAt !== at || !validDecisionTime(origin.confirmedAt, at) || !canonicalStory(origin.storyJson)
      || !marketingRevision.safeParse(origin.currentPlan).success || !marketingRevision.positive().safeParse(origin.currentStory).success
      || !marketingRevision.safeParse(origin.currentContext).success || origin.currentContext < origin.contextRevision) {
      return { state: "unavailable", reason: "invalid_origin" };
    }
    if (origin.actorId !== owner.actorId || origin.organizationId !== owner.organizationId || origin.designationId !== owner.designationId ||
        origin.siteId !== siteId || origin.profileId !== profileId || origin.profileSiteId !== profileSiteId ||
        origin.profileRevision !== profileRevision ||
        origin.contextRevision !== contextRevision || origin.storyJson !== expectedStoryJson) {
      return { state: "conflict", reason: "retry_reused" };
    }
    return { state: "replay", receipt: {
      profileId, profileRevision, profileSiteId: origin.profileSiteId, siteId, retryId, contextRevision,
      storyRevision: 1, planRevision: 0, confirmedAt: origin.confirmedAt,
    }, currentStoryMatch: origin.currentStory === 1 && origin.currentMatch === 1 };
  };

  try {
    const at = await planGrantTime(database, customerId, request, designationId);
    if (!at) return { state: "refused", reason: "owner_required" };
    const owner = await currentOwner();
    if (!owner) return { state: "refused", reason: "owner_required" };
    const previous = await existing(owner, at);
    if (previous) return previous;
    const profile = await database.prepare(`SELECT p.site_id AS profileSiteId, p.revision AS profileRevision,
        p.brandscript_json AS storyJson FROM business_profiles p WHERE ${eligibleProfile("?1", "?2")}
         AND p.id = ?6 AND ${READY_SITE} AND ${OWNER} AND ${unchangedPlanGrant("?5", "?7")}
        AND (SELECT COUNT(*) FROM business_profiles p WHERE ${eligibleProfile("?1", "?2")}) = 1`)
      .bind(...scope(owner), profileId, at).first<Profile>();
    if (!profile || profile.profileSiteId !== profileSiteId ||
        profile.profileRevision !== profileRevision || profile.storyJson !== expectedStoryJson) {
      return { state: "stale", reason: "profile_mismatch" };
    }
    if (!canonicalStory(profile.storyJson)) return { state: "refused", reason: "invalid_story" };

    const history = await database.prepare(`SELECT ${acceptedHistory("?1")} AS snapshot`)
      .bind(customerId).first<{ snapshot: string }>();
    const revision = history ? acceptedRevision(history.snapshot, customerId) : null;
    if (!history || revision === null) return { state: "refused", reason: "invalid_accepted_history" };
    if (revision !== contextRevision) return { state: "stale", reason: "context_mismatch" };

    const stillOwner = await currentOwner();
    if (!stillOwner) return { state: "refused", reason: "owner_required" };
    const confirmedAt = new Date().toISOString();
    if (!validDecisionTime(confirmedAt, at)) return { state: "unavailable", reason: "clock_regressed" };
    const pin = [...scope(stillOwner), revision, profileId, profile.profileSiteId, profile.profileRevision, profile.storyJson] as const;
    const [plan, origin] = await database.batch([
      database.prepare(INITIALISE).bind(...pin, history.snapshot, at),
      database.prepare(RECORD).bind(...pin, retryId, confirmedAt, at),
    ]);
    if (plan?.success && origin?.success && plan.meta.changes === 1 && origin.meta.changes === 1) {
      return { state: "recorded", receipt: {
        profileId, profileRevision, profileSiteId: profile.profileSiteId, siteId, retryId, contextRevision,
        storyRevision: 1, planRevision: 0, confirmedAt,
      }, currentStoryMatch: true };
    }
    if (!plan?.success || !origin?.success || plan.meta.changes !== 0 || origin.meta.changes !== 0) {
      return { state: "unavailable", reason: "write_outcome_unknown" };
    }
    const replayOwner = await currentOwner();
    if (!replayOwner) return { state: "refused", reason: "owner_required" };
    return (await existing(replayOwner, at)) ?? { state: "stale", reason: "write_fence_moved" };
  } catch {
    return { state: "unavailable", reason: "initialisation_unavailable" };
  }
}
