import { z } from "zod";
import type { D1Database } from "./d1";
import { authenticatedStorySnapshot } from "./marketing-current-story";
import type { MembershipLookup, RequestIdentity } from "./marketing-owner";
import { reviewFacts } from "./marketing-review-facts";
import {
  marketingId, readMarketingRefs, type MarketingPeer, type MarketingViewer,
} from "./marketing-strategy";

const selection = z.object({ customerId: marketingId, siteId: marketingId }).strict();

/**
 * Private investigation input only. Never pass the authority envelope to a prompt.
 * Each side of the mapping lookups has its own authenticated local snapshot. Neither
 * the native mapping nor live membership can be locked by the final D1 read.
 */
export async function readMarketingReviewInputs(
  db: D1Database, viewer: MarketingViewer, identity: RequestIdentity, membership: Pick<MembershipLookup, "member">,
  input: unknown, mapping: Pick<MarketingPeer, "resolve">,
) {
  const parsed = selection.safeParse(input);
  const request = { userId: identity.userId, orgId: identity.orgId };
  if (!parsed.success || typeof mapping?.resolve !== "function" || typeof membership?.member !== "function"
    || viewer.actorId !== request.userId) return null;
  const { customerId, siteId } = parsed.data;
  const snapshot = () => authenticatedStorySnapshot(db, viewer, request, parsed.data, membership, "review");
  const resolve = async () => {
    const refs = await readMarketingRefs(db, parsed.data);
    if (!refs) return null;
    const native = await mapping.resolve({ ...refs });
    if (!native || native.customerId !== customerId || native.siteId !== siteId || native.business !== customerId ||
        native.siteRef !== refs.siteRef || native.projectRef !== refs.projectRef ||
        typeof native.project !== "string" || !native.project || native.project !== native.project.trim() ||
        typeof native.site !== "string" || !native.site || native.site !== native.site.trim()) return null;
    return { business: customerId, project: native.project, site: native.site };
  };
  try {
    const before = await snapshot();
    if (!before || before.materialized === undefined || !reviewFacts(before.history, before.materialized, customerId, siteId)) return null;
    const scope = await resolve();
    if (!scope) return null;
    const after = await resolve();
    if (!after || after.project !== scope.project || after.site !== scope.site) return null;
    const current = await snapshot();
    if (!current || viewer.actorId !== request.userId || identity.userId !== request.userId || identity.orgId !== request.orgId ||
        before.pin !== current.pin || before.materialized !== current.materialized || current.materialized === undefined ||
        before.designatedAt !== current.designatedAt || before.owner.designationId !== current.owner.designationId) return null;
    const { owner, storyJson, planRevision, storyRevision, contextRevision } = current;
    const projection = reviewFacts(current.history, current.materialized, customerId, siteId);
    if (!projection || projection.contextRevision !== contextRevision) return null;
    return { scope, owner, storyJson, planRevision, storyRevision, contextRevision, facts: projection.facts };
  } catch {
    return null;
  }
}
