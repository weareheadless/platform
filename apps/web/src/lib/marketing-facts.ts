import { z } from "zod";
import type { D1Database } from "./d1";
import { ownerFenceSql, ownerFenceValues, type MarketingOwnerFence } from "./marketing-owner";
import { marketingId, marketingRevision, type MarketingViewer } from "./marketing-strategy";
import { ownerInputProvenance, writeOwnerKnowledgeRevision } from "./owner-knowledge";

export const marketingFactKind = z.enum(["fact", "goal", "constraint"]);
export type MarketingFactKind = z.infer<typeof marketingFactKind>;

export const marketingFactChangeSchema = z.object({
  customerId: marketingId,
  siteId: marketingId.nullable(),
  retryId: marketingId,
  factId: marketingId,
  baseRevision: marketingRevision,
  at: z.string().datetime({ offset: true }),
  value: z.string().trim().min(1).max(4000).nullable(),
  question: z.object({ id: marketingId, revision: marketingRevision }).strict().nullable(),
  kind: marketingFactKind.optional(),
  sourceId: marketingId.optional(),
}).strict();

export type MarketingFactChange = z.infer<typeof marketingFactChangeSchema>;
export type MarketingFactEvent = {
  retry_id: string; site_id: string; fact_id: string; actor_id: string; payload_json: string;
  fact_revision: number; context_revision: number; accepted: 0 | 1;
  projected_revision: number | null;
};

// Consumes an explicitly scoped owner answer or correction, never an extracted sentence from chat.
// The accepted event remains available for projection independently of retries and peer health.
export async function recordMarketingFact(
  database: D1Database, viewer: MarketingViewer, input: MarketingFactChange, owner: MarketingOwnerFence,
): Promise<"accepted" | "replay" | "retained_stale" | "conflict" | "refused"> {
  const parsed = marketingFactChangeSchema.safeParse(input);
  if (!parsed.success || !marketingId.safeParse(viewer.actorId).success || viewer.actorId !== owner.actorId) return "refused";
  const change = parsed.data;
  const { customerId, siteId, retryId, factId, question, baseRevision, value } = change;
  if (!await viewer.canAccess(customerId) || !await viewer.canDecide(customerId)) return "refused";
  const { organizationId } = owner;
  const fence = ownerFenceValues(customerId, owner);
  const scope = siteId ?? ""; // Empty scope is the business, never a website ID.
  const payload = JSON.stringify(change);
  const sameCommand = (event: MarketingFactEvent) => {
    const original = marketingFactChangeSchema.parse(JSON.parse(event.payload_json));
    return event.actor_id === viewer.actorId && JSON.stringify({ ...original, at: change.at }) === payload;
  };
  const replay = (event: MarketingFactEvent) => !sameCommand(event) ? "conflict"
    : event.accepted ? "replay" : "retained_stale";
  const load = () => database.prepare(`SELECT e.* FROM marketing_fact_events e WHERE e.customer_id = ? AND e.retry_id = ?
    AND EXISTS (SELECT 1 FROM bindings b
      WHERE b.customer_id = e.customer_id AND b.system = 'clerk_org' AND b.value = ?)`)
    .bind(customerId, retryId, organizationId).first<MarketingFactEvent>();
  const existing = await load();
  if (existing) return replay(existing);

  // Every write below is fenced in D1 on the exact, unrevoked designation and the business's only
  // organisation binding, so a grant revoked or rebound after the request's checks writes nothing.
  const setup = !question && baseRevision === 0 && value !== null ? [
    database.prepare(`INSERT INTO marketing_facts (customer_id, site_id, fact_id, revision)
      SELECT customer_id, ?, ?, 0 FROM bindings WHERE customer_id = ? AND system = 'clerk_org' AND value = ?
        AND ${ownerFenceSql()}
        AND (? = '' OR EXISTS (SELECT 1 FROM sites WHERE id = ? AND customer_id = ? AND status = 'ready'))
        AND NOT EXISTS (SELECT 1 FROM marketing_fact_events WHERE customer_id = ? AND retry_id = ?)
      ON CONFLICT (customer_id, site_id, fact_id) DO NOTHING`).bind(
        scope, factId, customerId, organizationId, ...fence, scope, scope, customerId, customerId, retryId),
  ] : [];

  const batch = await database.batch([...setup,
    database.prepare(`INSERT INTO marketing_fact_events
      (customer_id, retry_id, site_id, fact_id, actor_id, payload_json, fact_revision, context_revision, accepted)
      SELECT f.customer_id, ?, f.site_id, f.fact_id, ?, ?, f.revision + eligible,
        MAX(COALESCE(p.context_revision, 0), COALESCE((SELECT MAX(context_revision) FROM marketing_fact_events e
          WHERE e.customer_id = f.customer_id AND e.accepted = 1), 0)) + eligible, eligible
      FROM (
        SELECT *, CASE WHEN revision = ? AND (? IS NULL OR (question_id = ? AND question_revision = ?))
          AND (? IS NOT NULL OR value IS NOT NULL)
          THEN 1 ELSE 0 END AS eligible
        FROM marketing_facts WHERE customer_id = ? AND site_id = ? AND fact_id = ?
      ) f LEFT JOIN marketing_plans p ON p.customer_id = f.customer_id
      WHERE (f.site_id = '' OR EXISTS (SELECT 1 FROM sites s
        WHERE s.id = f.site_id AND s.customer_id = f.customer_id AND s.status = 'ready'))
        AND ${ownerFenceSql()}
      ON CONFLICT (customer_id, retry_id) DO NOTHING`)
      .bind(retryId, viewer.actorId, payload, baseRevision, question?.id ?? null, question?.id ?? null,
        question?.revision ?? null, value, customerId, scope, factId, ...fence),
    database.prepare(`UPDATE marketing_facts SET revision = revision + 1, value = ?, question_id = NULL,
      question_revision = NULL, last_event = ?
      WHERE customer_id = ? AND site_id = ? AND fact_id = ? AND revision = ?
        AND EXISTS (SELECT 1 FROM marketing_fact_events WHERE customer_id = ? AND retry_id = ?
          AND actor_id = ? AND payload_json = ? AND accepted = 1 AND fact_revision = marketing_facts.revision + 1)
        AND ${ownerFenceSql()}`)
      .bind(value, retryId, customerId, scope, factId, baseRevision, customerId, retryId, viewer.actorId, payload, ...fence),
    database.prepare(`UPDATE marketing_plans SET context_revision = e.context_revision
      FROM marketing_facts f JOIN marketing_fact_events e ON e.customer_id = f.customer_id AND e.retry_id = f.last_event
      WHERE marketing_plans.customer_id = f.customer_id AND f.customer_id = ? AND f.site_id = ? AND f.fact_id = ?
        AND e.retry_id = ? AND e.actor_id = ? AND e.payload_json = ? AND e.accepted = 1
        AND e.context_revision > marketing_plans.context_revision`)
      .bind(customerId, scope, factId, retryId, viewer.actorId, payload),
  ]);
  const row = await load();
  if (!row) return "refused";
  if (batch[setup.length]?.meta.changes !== 1) return replay(row);
  return row.accepted ? "accepted" : "retained_stale";
}

export function marketingFactProjection(event: MarketingFactEvent) {
  if (!event.accepted) return null;
  const change = marketingFactChangeSchema.parse(JSON.parse(event.payload_json));
  return {
    schemaVersion: "business-knowledge/1" as const,
    business: change.customerId, site: change.siteId, fact: event.fact_id,
    factRevision: event.fact_revision, contextRevision: event.context_revision,
    retryId: event.retry_id, question: change.question,
    kind: change.kind ?? "fact",
    provenance: ownerInputProvenance(change.sourceId ?? event.retry_id, event.fact_id, event.fact_revision, event.actor_id, change.at),
    value: change.value, withdrawn: change.value === null,
  };
}

type Projection = NonNullable<ReturnType<typeof marketingFactProjection>>;
type ProjectionReceipt = Pick<Projection, "business" | "site" | "fact" | "retryId" | "factRevision" | "contextRevision">
  & { documentRevision: number };

/**
 * Consume a durable accepted event outside the owner request. No peer is wired until there is
 * an agreed mapping for scoped facts and withdrawals in the shared knowledge document.
 */
export async function projectMarketingFact(
  database: D1Database, customerId: string, retryId: string, expectedRevision: number,
  write: (input: Projection & { expectedRevision: number; idempotencyKey: string }) => Promise<ProjectionReceipt>,
) {
  if (!marketingRevision.safeParse(expectedRevision).success) return false;
  const event = await database.prepare(`SELECT * FROM marketing_fact_events WHERE customer_id = ? AND retry_id = ?`)
    .bind(customerId, retryId).first<MarketingFactEvent>();
  if (!event?.accepted) return false;
  if (event.projected_revision !== null) return true;
  const projection = marketingFactProjection(event)!;
  const applicable = async () => Boolean(await database.prepare(`SELECT 1 FROM marketing_facts f
    WHERE f.customer_id = ? AND f.site_id = ? AND f.fact_id = ? AND f.last_event = ? AND f.revision = ?
      AND (f.site_id = '' OR EXISTS (SELECT 1 FROM sites s
        WHERE s.id = f.site_id AND s.customer_id = f.customer_id AND s.status = 'ready'))`)
    .bind(customerId, event.site_id, event.fact_id, retryId, event.fact_revision).first());
  if (!await applicable()) return false;
  let precondition = expectedRevision;
  const receipt = await writeOwnerKnowledgeRevision(expectedRevision, (revision) => {
    precondition = revision;
    return write({ ...projection, expectedRevision: revision, idempotencyKey: `weareheadless:marketing:${customerId}:${retryId}` });
  }, applicable);
  if (receipt.business !== projection.business || receipt.site !== projection.site || receipt.fact !== projection.fact ||
      receipt.retryId !== retryId || receipt.factRevision !== projection.factRevision ||
      receipt.contextRevision !== projection.contextRevision || !Number.isSafeInteger(receipt.documentRevision) ||
      receipt.documentRevision <= precondition) return false;
  const settlement = await database.prepare(`UPDATE marketing_fact_events SET projected_revision = ?
    WHERE customer_id = ? AND retry_id = ? AND projected_revision IS NULL`).bind(receipt.documentRevision, customerId, retryId).run();
  if (settlement.meta.changes === 1) return true;
  const recorded = await database.prepare(`SELECT projected_revision FROM marketing_fact_events WHERE customer_id = ? AND retry_id = ?`)
    .bind(customerId, retryId).first<Pick<MarketingFactEvent, "projected_revision">>();
  return recorded?.projected_revision === receipt.documentRevision;
}
