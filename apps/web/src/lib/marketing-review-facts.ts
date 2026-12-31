import { z } from "zod";
import { marketingFactChangeSchema, type MarketingFactKind } from "./marketing-facts";
import { marketingId, marketingRevision } from "./marketing-strategy";

if (typeof window !== "undefined") throw new Error("marketing-review-facts is server-only");

// Preserve the #70 snapshot format so origin and review can pin the same accepted history.
// customerSql is a trusted SQL expression (e.g. "?1"), never a customer ID interpolated as SQL.
export const acceptedHistory = (customerSql: string) => `(
  SELECT json_group_array(json_array(context_revision, fact_revision, retry_id, site_id, fact_id, actor_id, payload_json))
  FROM (SELECT context_revision, fact_revision, retry_id, site_id, fact_id, actor_id, payload_json
    FROM marketing_fact_events WHERE customer_id = ${customerSql} AND accepted = 1
    ORDER BY context_revision, retry_id)
)`;

export const materializedFacts = (customerSql: string) => `(
  SELECT json_group_array(json_array(customer_id, site_id, fact_id, revision, value, last_event, question_id, question_revision))
  FROM (SELECT customer_id, site_id, fact_id, revision, value, last_event, question_id, question_revision
    FROM marketing_facts WHERE customer_id = ${customerSql}
    ORDER BY site_id, fact_id)
)`;

const factScope = z.union([marketingId, z.literal("")]);
const eventRow = z.tuple([
  marketingRevision.positive(), marketingRevision.positive(), marketingId, factScope,
  marketingId, marketingId, z.string(),
]);
const materializedRow = z.tuple([
  marketingId, factScope, marketingId, marketingRevision, z.string().nullable(), marketingId.nullable(),
  marketingId.nullable(), marketingRevision.nullable(),
]);

type AcceptedFact = {
  siteId: string;
  factId: string;
  retryId: string;
  revision: number;
  value: string | null;
  kind?: MarketingFactKind;
};
type ReviewFact = {
  scope: "business" | "site";
  factId: string;
  revision: number;
  value: string;
  kind?: MarketingFactKind;
};

function parseJson(raw: string): unknown {
  if (typeof raw !== "string") return undefined;
  try { return JSON.parse(raw); } catch { return undefined; }
}

const factKey = (siteId: string, factId: string) => JSON.stringify([siteId, factId]);

function parseAcceptedHistory(snapshot: string, customerId: string) {
  const events = parseJson(snapshot);
  if (!Array.isArray(events)) return null;
  const facts = new Map<string, AcceptedFact>();
  const retries = new Set<string>();
  let revision = 0;
  for (const event of events) {
    const row = eventRow.safeParse(event);
    if (!row.success) return null;
    const [context, factRevision, retryId, siteId, factId, , payload] = row.data;
    const parsed = marketingFactChangeSchema.safeParse(parseJson(payload));
    if (!parsed.success || JSON.stringify(parsed.data) !== payload) return null;
    const change = parsed.data;
    const key = factKey(siteId, factId);
    const previous = facts.get(key);
    if (context !== ++revision || change.customerId !== customerId || (change.siteId ?? "") !== siteId ||
        change.retryId !== retryId || retries.has(retryId) || change.factId !== factId ||
        change.baseRevision !== (previous?.revision ?? 0) ||
        factRevision !== change.baseRevision + 1 || (change.value === null && previous?.value == null)) return null;
    retries.add(retryId);
    // Reinsert so the map follows the context order of the latest accepted event for each fact.
    facts.delete(key);
    facts.set(key, { siteId, factId, retryId, revision: factRevision, value: change.value, kind: change.kind });
  }
  return { contextRevision: revision, facts };
}

export function acceptedRevision(snapshot: string, customerId: string): number | null {
  return parseAcceptedHistory(snapshot, customerId)?.contextRevision ?? null;
}

/**
 * Read both SQL fragments in one snapshot. Callers spanning an async authority check must pin
 * both raw snapshots again in their final query; this function checks neither authority nor readiness.
 */
export function reviewFacts(historySnapshot: string, materializedSnapshot: string, customerId: string, siteId: string):
  { contextRevision: number; facts: ReviewFact[] } | null {
  if (!marketingId.safeParse(customerId).success || !marketingId.safeParse(siteId).success) return null;
  const history = parseAcceptedHistory(historySnapshot, customerId);
  const records = parseJson(materializedSnapshot);
  if (!history || !Array.isArray(records)) return null;

  const matched = new Set<string>();
  // Check the whole business before narrowing scope, including withdrawals and sibling sites.
  for (const record of records) {
    const row = materializedRow.safeParse(record);
    if (!row.success) return null;
    const [customer, site, fact, revision, value, retryId, questionId, questionRevision] = row.data;
    const key = factKey(site, fact);
    // Pending questions are not accepted events and carry no authority over fact values.
    if (customer !== customerId || matched.has(key) || (questionId === null) !== (questionRevision === null)) return null;
    matched.add(key);
    const expected = history.facts.get(key);
    if (expected) {
      if (revision !== expected.revision || retryId !== expected.retryId || value !== expected.value) return null;
    } else if (revision !== 0 || retryId !== null || value !== null || questionId === null) {
      return null;
    }
  }

  const facts: ReviewFact[] = [];
  for (const [key, { siteId: site, factId, revision, value, kind }] of history.facts) {
    if (!matched.has(key)) return null;
    if (value === null || (site !== "" && site !== siteId)) continue;
    facts.push({ scope: site === "" ? "business" : "site", factId, revision, value, ...(kind === undefined ? {} : { kind }) });
  }
  return { contextRevision: history.contextRevision, facts };
}
