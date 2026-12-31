import { z } from "zod";
import type { D1Database } from "./d1";
import { ownerFenceSql, ownerFenceValues, type MarketingOwnerAuthority } from "./marketing-owner";
import { readPriorities } from "./marketing-priorities";
import { questionRef, type Intent, type Specialist } from "./specialist";

export const roleSchema = z.enum(["marketing", "analytics", "today", "leads", "settings"]);
export const submission = z.object({
  id: z.string().uuid(), siteId: z.string().min(1), role: roleSchema, designation: z.string().nullable(),
  question: z.object({ id: z.string(), text: z.string(), revision: z.string() }).strict().optional(),
  source: z.string().uuid().optional(), intent: z.enum(["discuss", "answer", "defer"]),
  body: z.string().max(4000).trim().min(1), days: z.union([z.literal(7), z.literal(28), z.literal(90)]),
}).strict().refine(v => (v.role === "marketing") === !!v.designation &&
  (v.intent === "discuss" || !!v.question) && (!(v.question || v.source) || v.role === "marketing") &&
  !(v.question && v.source));
export type Submission = z.infer<typeof submission>;
export type Turn = {
  id: string; role: Specialist; intent: Intent; question: string | null; topic: string | null; body: string;
  created: string; state: "queued" | "working" | "answered" | "failed"; answer: string | null;
  source: string | null; origin: Specialist | null; shared: string | null; days: number;
};
export type Stored = Turn & { customer_id: string; site_id: string; actor: string; designation: string | null;
  organization: string | null; attempt: string; expires: number; seq: number };

/** Keep the owner's decision and latest reply progress independent. */
export async function readQuestionResponses(db: D1Database, customerId: string, siteId: string):
  Promise<Record<string, Pick<Turn, "intent" | "state">>> {
  const { results } = await db.prepare(`SELECT topic,intent,
    CASE WHEN state IN ('queued','working') AND expires<=? THEN 'failed' ELSE state END AS state
    FROM specialist_turns
    WHERE customer_id=? AND site_id=? AND role='marketing' AND topic IS NOT NULL ORDER BY seq`)
    .bind(Date.now(), customerId, siteId).all<{ topic: string; intent: Intent; state: Turn["state"] }>();
  const result: Record<string, Pick<Turn, "intent" | "state">> = {};
  for (const { topic, intent, state } of results) {
    result[topic] = { intent: intent === "discuss" ? result[topic]?.intent ?? intent : intent, state };
  }
  return result;
}

export async function thread(db: D1Database, customer: string, site: string, actor: string, role: Specialist) {
  return (await db.prepare(`SELECT t.id,t.role,t.intent,t.topic,t.question,t.body,t.created,t.answer,t.days,
    CASE WHEN t.state IN ('queued','working') AND t.expires<=? THEN 'failed' ELSE t.state END AS state,
    t.source,s.role AS origin,s.answer AS shared FROM specialist_turns t
    LEFT JOIN specialist_turns s ON s.id=t.source AND s.customer_id=t.customer_id AND s.site_id=t.site_id AND s.actor=t.actor
    WHERE t.customer_id=? AND t.site_id=? AND t.actor=? AND t.role=? ORDER BY t.seq`)
    .bind(Date.now(), customer, site, actor, role).all<Turn>()).results;
}

export async function assessment(db: D1Database, customer: string, site: string, actor: string) {
  return readPriorities(db, { actorId: actor, canAccess: async id => id === customer, canDecide: async () => false }, customer, site);
}
export async function currentQuestion(db: D1Database, customer: string, site: string, actor: string, topic: string) {
  const review = await assessment(db, customer, site, actor);
  if (typeof review === "string" || review.status !== "reviewed") return null;
  const matches = review.questions.filter(q => questionRef(review, q).id === topic);
  const q = matches[0];
  if (!q || matches.length !== 1 || !q.requests.length || !q.requests.every(r => review.items.some(i =>
    i.id === r.opportunity && i.revision === r.opportunityRevision && i.dependsOn.includes(q.fact) &&
    i.planRevision === review.planRevision && i.status !== "stale"))) return null;
  return { review, ref: questionRef(review, q) };
}
export const readySite = "EXISTS (SELECT 1 FROM sites WHERE id=? AND customer_id=? AND status='ready')";
const lease = 15 * 60_000;

/** A retry reuses the same immutable turn, with a fresh delivery nonce after failure/expiry. */
export async function saveTurn(db: D1Database, customer: string, actor: string, owner: MarketingOwnerAuthority | null,
  data: Submission, dispatch: (attempt: string) => Promise<boolean>) {
  const { siteId, id, role, question, source, intent, days, body, designation } = data;
  if (role === "marketing" && (!owner || owner.actorId !== actor || designation !== owner.designationId)) return false;
  if (question) {
    const checked = await currentQuestion(db, customer, siteId, actor, question.id);
    if (!checked || checked.ref.text !== question.text || checked.ref.revision !== question.revision) return false;
  }
  const attempt = crypto.randomUUID();
  const now = Date.now();
  const fence = owner ? ` AND ${ownerFenceSql()}` : "";
  const values = owner ? ownerFenceValues(customer, owner) : [];
  const fields = [id, customer, siteId, actor, role, designation, owner?.organizationId ?? null, question?.id ?? null,
    question?.text ?? null, intent, source ?? null, days, body];
  const match = `id=? AND customer_id=? AND site_id=? AND actor=? AND role=? AND designation IS ? AND organization IS ?
    AND topic IS ? AND question IS ? AND intent=? AND source IS ? AND days=? AND body=?`;
  const [, inserted, retried] = await db.batch([
    db.prepare(`UPDATE specialist_turns SET state='failed' WHERE customer_id=? AND site_id=? AND actor=? AND role=?
      AND state IN ('working','queued') AND expires<=?${fence}`).bind(customer, siteId, actor, role, now, ...values),
    db.prepare(`INSERT INTO specialist_turns
      (id,customer_id,site_id,actor,role,designation,organization,topic,question,intent,source,days,body,created,state,attempt,expires)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,'queued',?,? WHERE ${readySite}${fence}
      AND (? IS NULL OR EXISTS (SELECT 1 FROM specialist_turns WHERE id=? AND customer_id=? AND site_id=? AND actor=?
        AND role IN ('analytics','today','leads') AND state='answered')) ON CONFLICT DO NOTHING`)
      .bind(...fields, new Date(now).toISOString(), attempt, now + lease, siteId, customer, ...values,
        source ?? null, source ?? null, customer, siteId, actor),
    db.prepare(`UPDATE OR IGNORE specialist_turns SET state='queued',attempt=?,expires=?
      WHERE ${match} AND state='failed' AND ${readySite}${fence}
      AND NOT EXISTS (SELECT 1 FROM specialist_turns WHERE customer_id=? AND site_id=? AND actor=? AND role=?
        AND seq > (SELECT seq FROM specialist_turns WHERE id=?))`)
      .bind(attempt, now + lease, ...fields, siteId, customer, ...values, customer, siteId, actor, role, id),
  ]);
  if (!inserted?.meta.changes && !retried?.meta.changes) {
    return !!await db.prepare(`SELECT id FROM specialist_turns WHERE ${match} AND state!='failed' AND ${readySite}${fence}`)
      .bind(...fields, siteId, customer, ...values).first();
  }
  if (!await dispatch(attempt).catch(() => false)) {
    await db.prepare("UPDATE specialist_turns SET state='failed' WHERE id=? AND attempt=? AND state='queued'").bind(id, attempt).run();
  }
  return true;
}
