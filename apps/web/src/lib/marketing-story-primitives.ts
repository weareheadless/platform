import { z } from "zod";
import { marketingFactChangeSchema } from "./marketing-facts";
import { marketingId, marketingRevision } from "./marketing-strategy";
import { cleanBrandscript } from "./profile";

export function parseJson(raw: string): unknown {
  try { return JSON.parse(raw); } catch { return undefined; }
}

export function canonicalStory(raw: string) {
  // Exact Settings canonical output, not a cleaned copy of a damaged record.
  const canonical = cleanBrandscript(parseJson(raw));
  return canonical !== null && JSON.stringify(canonical) === raw &&
    new Set(canonical.segments.map(segment => segment.key)).size === canonical.segments.length ? canonical : null;
}

// Use the same ordered accepted-event snapshot for validation and SQL comparison.
// Projection acknowledgements and retained (unaccepted) events do not move accepted context.
export const acceptedHistory = (customer: string) => `(
  SELECT json_group_array(json_array(context_revision, fact_revision, retry_id, site_id, fact_id, actor_id, payload_json))
  FROM (SELECT context_revision, fact_revision, retry_id, site_id, fact_id, actor_id, payload_json
    FROM marketing_fact_events WHERE customer_id = ${customer} AND accepted = 1
    ORDER BY context_revision, retry_id)
)`;
const eventRow = z.tuple([
  marketingRevision.positive(), marketingRevision.positive(), marketingId, z.union([marketingId, z.literal("")]),
  marketingId, marketingId, z.string(),
]);

export function acceptedRevision(snapshot: string, customerId: string): number | null {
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

export const eligibleProfile = (customer: string, site: string) =>
  `p.customer_id = ${customer} AND p.status = 'ready' AND (p.site_id IS NULL OR p.site_id = ${site})`;
export const eligibleProfileCount = (customer: string, site: string) =>
  `(SELECT COUNT(*) FROM business_profiles p WHERE ${eligibleProfile(customer, site)})`;
export function currentProfile(customer: string, site: string, profile: string, scope: string, revision: string, story: string) {
  return `${eligibleProfileCount(customer, site)} = 1
    AND EXISTS (SELECT 1 FROM business_profiles p WHERE ${eligibleProfile(customer, site)}
      AND p.id = ${profile} AND p.site_id IS ${scope} AND p.revision = ${revision} AND p.brandscript_json = ${story})`;
}
