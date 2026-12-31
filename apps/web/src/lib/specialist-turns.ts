import { z } from "zod";
import type { D1Database } from "./d1";
import { questionFence } from "./marketing-conversation";
import { ownerFenceSql, ownerFenceValues, type MarketingOwnerAuthority } from "./marketing-owner";
import { readPriorities } from "./marketing-priorities";
import { reconsideration } from "./marketing-reconsideration";
import { questionRef, type Intent, type Specialist } from "./specialist";

export const roleSchema = z.enum(["marketing", "analytics", "today", "leads", "settings"]);
export const submission = z.object({
  id: z.string().uuid(), siteId: z.string().min(1), role: roleSchema, designation: z.string().nullable(),
  question: z.object({ id: z.string(), text: z.string(), revision: z.string(),
    previousTurnId: z.string().uuid().optional(), followUp: z.string().min(1).nullish(),
  }).strict().refine(q => !q.followUp || !!q.previousTurnId).optional(),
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
  previousTurnId?: string | null; addressedFollowUp?: string | null; followUp?: string | null;
  advice?: z.infer<typeof reconsideration>;
};
export type Stored = Turn & { customer_id: string; site_id: string; actor: string; designation: string | null;
  organization: string | null; attempt: string; expires: number; seq: number };

export type QuestionResponse = Pick<Turn, "intent" | "state"> & {
  latestTurnId?: string;
  followUp?: string;
  reconsideration?: z.infer<typeof reconsideration>;
  reminder?: { due: boolean; at: string | null; deferredFollowUp?: string };
};

const deferralTime = z.string().datetime();
const reminderDelay = 24 * 60 * 60_000;

/** Keyed by exact questionRef. Callers must verify owner authority before requesting reminders. */
export async function readQuestionResponses(db: D1Database, customerId: string, siteId: string,
  owner?: MarketingOwnerAuthority | null):
  Promise<Record<string, QuestionResponse>> {
  const now = Date.now();
  const { results } = await db.prepare(`SELECT id,topic,intent,follow_up,reconsideration,
    created,actor,organization,designation,addressed_follow_up,
    CASE WHEN state IN ('queued','working') AND expires<=? THEN 'failed' ELSE state END AS state
    FROM specialist_turns
    WHERE customer_id=? AND site_id=? AND role='marketing' AND topic IS NOT NULL ORDER BY seq`)
    .bind(now, customerId, siteId).all<{
      id: string; topic: string; intent: Intent; state: Turn["state"]; follow_up: string | null;
      reconsideration: string | null; created: string; actor: string; organization: string | null;
      designation: string | null; addressed_follow_up: string | null;
    }>();
  const result: Record<string, QuestionResponse> = {};
  const deferrals = new Map<string, (typeof results)[number]>();
  for (const row of results) {
    const { id: latestTurnId, topic, intent, state } = row;
    if (owner && intent === "defer") deferrals.set(topic, row);
    if (intent === "answer") deferrals.delete(topic);
    // Discussion can report new progress without replacing the owner's earlier decision or its advice.
    const response: QuestionResponse = intent === "discuss" ? { ...result[topic], state, latestTurnId,
      intent: result[topic]?.intent ?? intent } : { intent, state, latestTurnId };
    if (state === "answered") {
      if (row.follow_up) response.followUp = row.follow_up;
      else delete response.followUp;
      if (intent === "answer" && row.reconsideration) {
        response.reconsideration = reconsideration.parse(JSON.parse(row.reconsideration));
      }
    }
    result[topic] = response;
  }
  // Use the original deferral, but only surface its reminder when the latest turn leaves it actionable.
  if (owner) for (const [topic, deferral] of deferrals) {
    const response = result[topic];
    if (!response || response.state === "queued" || response.state === "working" || response.followUp) continue;
    const created = Date.parse(deferral.created);
    const sameOwner = deferral.actor === owner.actorId && deferral.organization === owner.organizationId &&
      deferral.designation === owner.designationId;
    const dueAt = sameOwner && Number.isFinite(created) && created <= now && deferralTime.safeParse(deferral.created).success
      ? created + reminderDelay : null;
    response.reminder = { due: dueAt === null || now >= dueAt, at: dueAt === null ? null : new Date(dueAt).toISOString(),
      ...(deferral.addressed_follow_up !== null ? { deferredFollowUp: deferral.addressed_follow_up } : {}) };
  }
  return result;
}

type ThreadRow = Turn & { reconsideration: string | null };
const threadFields = `t.id,t.role,t.intent,t.topic,t.question,t.body,t.created,t.answer,t.days,
    CASE WHEN t.state IN ('queued','working') AND t.expires<=? THEN 'failed' ELSE t.state END AS state,
    t.previous_turn_id AS previousTurnId,t.addressed_follow_up AS addressedFollowUp,
    t.follow_up AS followUp,t.reconsideration,t.source,s.role AS origin,s.answer AS shared`;
const threadFrom = `FROM specialist_turns t
    LEFT JOIN specialist_turns s ON s.id=t.source AND s.customer_id=t.customer_id AND s.site_id=t.site_id AND s.actor=t.actor`;
const threadScope = "t.customer_id=? AND t.site_id=? AND t.actor=? AND t.role=?";
function toTurn({ reconsideration: raw, ...turn }: ThreadRow): Turn {
  return raw ? { ...turn, advice: reconsideration.parse(JSON.parse(raw)) } : turn;
}

export async function thread(db: D1Database, customer: string, site: string, actor: string, role: Specialist) {
  return (await db.prepare(`SELECT ${threadFields} ${threadFrom} WHERE ${threadScope} ORDER BY t.seq`)
    .bind(Date.now(), customer, site, actor, role).all<ThreadRow>()).results.map(toTurn);
}

const REPLY_HISTORY_BYTES = 64 * 1024;
const REPLY_HISTORY_PAGE_SIZE = 8;

/** Provider history only: the exact active turn is separate and never budgeted or clipped. */
export async function replyThread(db: D1Database, row: Stored) {
  const now = Date.now();
  const scope = [row.customer_id, row.site_id, row.actor, row.role] as const;
  const from = `${threadFrom} AND s.seq<t.seq WHERE ${threadScope}`;
  const active = await db.prepare(`SELECT ${threadFields} ${from}
    AND t.seq=? AND t.id=? AND t.attempt=? AND t.state='working' AND t.expires>?`)
    .bind(now, ...scope, row.seq, row.id, row.attempt, now).first<ThreadRow>();
  if (!active || (row.source && !active.shared)) throw new Error("Turn unavailable");
  const turn = toTurn(active);
  const history: Turn[] = [];
  const encoder = new TextEncoder();
  let bytes = 2; // JSON array brackets; each subsequent turn also needs a comma.
  let before = row.seq;
  while (true) {
    const { results } = await db.prepare(`SELECT t.seq,${threadFields} ${from}
      AND t.seq<? ORDER BY t.seq DESC LIMIT ?`)
      .bind(now, ...scope, before, REPLY_HISTORY_PAGE_SIZE).all<ThreadRow & { seq: number }>();
    for (const { seq, ...record } of results) {
      const earlier = toTurn(record);
      const nextBytes = bytes + encoder.encode(JSON.stringify(earlier)).byteLength + (history.length ? 1 : 0);
      if (nextBytes > REPLY_HISTORY_BYTES) {
        // Count the first turn that did not fit and all older scoped turns, without reading their payloads.
        const omitted = await db.prepare(`SELECT COUNT(*) AS count FROM specialist_turns t
          WHERE ${threadScope} AND t.seq<=?`).bind(...scope, seq).first<{ count: number }>();
        return { history: history.reverse(), historyOmittedCount: omitted!.count, turn };
      }
      bytes = nextBytes;
      history.push(earlier);
      before = seq;
    }
    if (results.length < REPLY_HISTORY_PAGE_SIZE) return { history: history.reverse(), historyOmittedCount: 0, turn };
  }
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
  const ledger = questionFence(customer, site, q);
  if (!await db.prepare(`SELECT 1 WHERE 1=1${ledger.sql}`).bind(...ledger.values).first()) return null;
  return { review, question: q, ref: questionRef(review, q), ledger };
}
export const readySite = "EXISTS (SELECT 1 FROM sites WHERE id=? AND customer_id=? AND status='ready')";
const lease = 15 * 60_000;

/** A retry reuses the same immutable turn, with a fresh delivery nonce after failure/expiry. */
export async function saveTurn(db: D1Database, customer: string, actor: string, owner: MarketingOwnerAuthority | null,
  data: Submission, dispatch: (attempt: string) => Promise<boolean>) {
  const { siteId, id, role, question, source, intent, days, body, designation } = data;
  if (role === "marketing" && (!owner || owner.actorId !== actor || designation !== owner.designationId)) return false;
  const checked = question ? await currentQuestion(db, customer, siteId, actor, question.id) : null;
  if (question && (!checked || checked.ref.text !== question.text || checked.ref.revision !== question.revision)) return false;
  const attempt = crypto.randomUUID();
  const now = Date.now();
  const fence = (owner ? ` AND ${ownerFenceSql()}` : "") + (checked?.ledger.sql ?? "");
  const values = [...(owner ? ownerFenceValues(customer, owner) : []), ...(checked?.ledger.values ?? [])];
  const fields = [id, customer, siteId, actor, role, designation, owner?.organizationId ?? null, question?.id ?? null,
    question?.text ?? null, intent, source ?? null, days, body, question?.previousTurnId ?? null, question?.followUp ?? null];
  const match = `id=? AND customer_id=? AND site_id=? AND actor=? AND role=? AND designation IS ? AND organization IS ?
    AND topic IS ? AND question IS ? AND intent=? AND source IS ? AND days=? AND body=?
    AND previous_turn_id IS ? AND addressed_follow_up IS ?`;
  // Check the card in the INSERT itself. A failed discussion leaves the prior
  // follow-up open; an answer or deferral supersedes it immediately.
  const latest = "FROM specialist_turns WHERE customer_id=? AND site_id=? AND topic=? AND role='marketing'";
  // The per-actor unique index alone cannot serialize a change of owner.
  const topicFence = question ? ` AND NOT EXISTS (SELECT 1 ${latest} AND state IN ('queued','working') AND expires>?)
    AND (SELECT id ${latest} ORDER BY seq DESC LIMIT 1) IS ?
    AND (SELECT follow_up ${latest} AND (state='answered' OR intent!='discuss') ORDER BY seq DESC LIMIT 1) IS ?` : "";
  const topicValues = question ? [customer, siteId, question.id, now,
    customer, siteId, question.id, question.previousTurnId ?? null,
    customer, siteId, question.id, question.followUp ?? null] : [];
  const [, inserted, retried] = await db.batch([
    db.prepare(`UPDATE specialist_turns SET state='failed' WHERE customer_id=? AND site_id=? AND actor=? AND role=?
      AND state IN ('working','queued') AND expires<=?${fence}`).bind(customer, siteId, actor, role, now, ...values),
    db.prepare(`INSERT INTO specialist_turns
      (id,customer_id,site_id,actor,role,designation,organization,topic,question,intent,source,days,body,
       previous_turn_id,addressed_follow_up,created,state,attempt,expires)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'queued',?,? WHERE ${readySite}${fence}${topicFence}
      AND (? IS NULL OR EXISTS (SELECT 1 FROM specialist_turns WHERE id=? AND customer_id=? AND site_id=? AND actor=?
        AND role IN ('analytics','today','leads') AND state='answered')) ON CONFLICT DO NOTHING`)
      .bind(...fields, new Date(now).toISOString(), attempt, now + lease, siteId, customer, ...values, ...topicValues,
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
