import { z } from "zod";
import type { D1Database } from "./d1";
import { marketingFactKind, recordMarketingFact, type MarketingFactKind } from "./marketing-facts";
import { ownerFenceHolds, ownerFenceSql, type MarketingOwnerFence } from "./marketing-owner";
import { marketingId, marketingRevision } from "./marketing-strategy";

/** The exact designation a command was authorised by; every owner write is fenced on it. */
type Owner = MarketingOwnerFence;

export type MarketingMessage = {
  id: string;
  author: "owner" | "team";
  actor_id: string;
  site_id: string | null;
  site_name: string | null;
  body: string;
  reply_to: string | null;
  question_revision: number | null;
  question_fact_id: string | null;
  question_base_revision: number | null;
  recorded_at: string;
  intent?: "defer" | "answer" | "discuss" | null;
  assessment_question?: string | null;
  addressed_follow_up?: string | null;
  progress?: "failed" | "working" | "queued" | "answered" | null;
  origin?: string | null;
  website_request?: number;
  website_unconfirmed?: number;
};

export type ConversationFact = {
  site_id: string; site_name: string | null; fact_id: string; revision: number;
  value: string | null; kind: MarketingFactKind;
};

export function marketingHref(customerId: string, siteId: string | null = null, part: "conversation" | "overview" = "conversation") {
  return `/c/${encodeURIComponent(customerId)}/marketing${part === "conversation" ? "/conversation" : ""}` +
    (siteId ? `?siteId=${encodeURIComponent(siteId)}` : "");
}

export function marketingQuestionHref(customerId: string, siteId: string | null, questionId: string) {
  return `${marketingHref(customerId, siteId)}#question-${encodeURIComponent(questionId)}`;
}

const currentFact = `marketing_facts f
  ON f.customer_id = m.customer_id AND f.site_id = COALESCE(m.site_id, '')
  AND f.fact_id = m.question_fact_id AND f.question_id = m.id AND f.question_revision = m.question_revision
  AND f.revision = m.question_base_revision`;

// A remote assessment may still say "open" after the exact local question closed.
// With no matching ledger message the assessment is still a genuine unsent question.
export function questionFence(customer: string, site: string, q: {
  question: string; revision: number; fact: string; baseRevision: number;
}) {
  return {
    sql: ` AND NOT EXISTS (SELECT 1 FROM marketing_messages m LEFT JOIN ${currentFact}
      WHERE m.customer_id=? AND m.author='team' AND (m.site_id IS NULL OR m.site_id=?)
        AND m.question_fact_id=? AND m.question_revision=? AND m.question_base_revision=?
        AND (m.id=? OR (m.site_id=? AND m.body=?)) AND f.question_id IS NULL)`,
    values: [customer, site, q.fact, q.revision, q.baseRevision, q.question, site, q.question],
  };
}

export async function readMarketingQuestions(database: D1Database, customerId: string, includeClosedForSite?: string) {
  return (await database.prepare(`SELECT m.id, m.body, m.site_id, s.name AS site_name,
      m.question_revision, m.question_fact_id, m.question_base_revision, f.question_id IS NULL AS closed
    FROM marketing_messages m LEFT JOIN ${currentFact}
    LEFT JOIN sites s ON s.customer_id = m.customer_id AND s.id = m.site_id
    WHERE m.customer_id = ? AND m.author='team' AND m.question_revision IS NOT NULL
      AND (m.site_id IS NULL OR s.status = 'ready')
      AND ${includeClosedForSite ? "(m.site_id IS NULL OR m.site_id=?)" : "f.question_id IS NOT NULL"}
    ORDER BY m.sequence`).bind(customerId, ...(includeClosedForSite ? [includeClosedForSite] : []))
    .all<Pick<MarketingMessage, "id" | "body" | "site_id" | "site_name" |
      "question_revision" | "question_fact_id" | "question_base_revision"> & { closed?: number }>()).results;
}

export async function readMarketingConversation(database: D1Database, customerId: string, siteId: string | null) {
  const [messages, facts, questions, savedSources] = await Promise.all([
    database.prepare(`SELECT m.*, s.name AS site_name, t.intent, t.question AS assessment_question,
        t.addressed_follow_up, src.role AS origin,
        CASE WHEN t.expires<=? AND t.state IN ('queued','working') THEN 'failed' ELSE t.state END AS progress,
        EXISTS (SELECT 1 FROM chat_messages w WHERE w.specialist_source=t.id AND w.site_id=t.site_id
          AND w.author=t.actor AND w.specialist_dispatch='queued') AS website_request,
        EXISTS (SELECT 1 FROM chat_messages w WHERE w.specialist_source=t.id AND w.site_id=t.site_id
          AND w.author=t.actor AND w.specialist_dispatch IS NOT 'queued') AS website_unconfirmed FROM marketing_messages m
      LEFT JOIN sites s ON s.id = m.site_id AND s.customer_id = m.customer_id
      LEFT JOIN specialist_turns t ON t.customer_id=m.customer_id AND t.site_id=m.site_id
        AND t.id=m.id AND t.actor=m.actor_id AND t.role='marketing' AND m.author='owner'
      LEFT JOIN specialist_turns src ON src.id=t.source AND src.customer_id=t.customer_id
        AND src.site_id=t.site_id AND src.actor=t.actor
      WHERE m.customer_id = ? AND (m.site_id IS NULL OR m.site_id=?) ORDER BY m.sequence`)
      .bind(Date.now(), customerId, siteId).all<MarketingMessage>(),
    database.prepare(`SELECT f.site_id, s.name AS site_name, f.fact_id, f.revision, f.value,
        COALESCE(json_extract(e.payload_json, '$.kind'), 'fact') AS kind
      FROM marketing_facts f JOIN marketing_fact_events e ON e.customer_id = f.customer_id AND e.retry_id = f.last_event
      LEFT JOIN sites s ON s.id = f.site_id AND s.customer_id = f.customer_id
      WHERE f.customer_id = ? AND f.site_id IN ('',?) ORDER BY e.context_revision`).bind(customerId, siteId).all<ConversationFact>(),
    readMarketingQuestions(database, customerId),
    database.prepare(`SELECT json_extract(payload_json, '$.sourceId') AS id
      FROM marketing_fact_events WHERE customer_id = ? AND accepted = 1 AND json_extract(payload_json, '$.sourceId') IS NOT NULL`)
      .bind(customerId).all<{ id: string }>(),
  ]);
  return { messages: messages.results, facts: facts.results, questions: questions.filter(q => !q.site_id || q.site_id === siteId),
    savedSources: savedSources.results.map(({ id }) => id) };
}

const messageInput = z.object({
  retryId: marketingId, siteId: marketingId.nullable(), replyTo: marketingId.nullable(),
  body: z.string().trim().min(1).max(4000),
}).strict();

export async function postMarketingMessage(database: D1Database, customerId: string, owner: Owner, input: unknown) {
  const parsed = messageInput.safeParse(input);
  if (!parsed.success) return "invalid";
  const { retryId, siteId, replyTo, body } = parsed.data;
  const row = await database.prepare(`INSERT INTO marketing_messages
      (customer_id, id, author, actor_id, site_id, body, reply_to, recorded_at)
    SELECT ?1, ?2, 'owner', ?3, ?4, ?5, ?6, ?7
    WHERE ${ownerFenceSql({ designation: "?9", customer: "?1", actor: "?3", organization: "?8" })}
      AND (?4 IS NULL OR EXISTS (SELECT 1 FROM sites WHERE customer_id = ?1 AND id = ?4 AND status = 'ready'))
      AND (?6 IS NULL OR EXISTS (SELECT 1 FROM marketing_messages m LEFT JOIN ${currentFact}
        WHERE m.customer_id = ?1 AND m.id = ?6 AND m.site_id IS ?4 AND m.author = 'team'
          AND (m.question_revision IS NULL OR f.question_id IS NOT NULL)))
    ON CONFLICT (customer_id, id) DO NOTHING RETURNING id`)
    .bind(customerId, retryId, owner.actorId, siteId, body, replyTo, new Date().toISOString(), owner.organizationId,
      owner.designationId).first();
  if (row) return "saved";
  // A replay answers only to a grant that still holds; a revoked or rebound owner is refused.
  if (!await ownerFenceHolds(database, customerId, owner)) return "refused";
  const existing = await database.prepare(`SELECT m.* FROM marketing_messages m JOIN bindings b ON b.customer_id = m.customer_id
    WHERE m.customer_id = ? AND m.id = ? AND b.system = 'clerk_org' AND b.value = ?`)
    .bind(customerId, retryId, owner.organizationId).first<MarketingMessage>();
  if (!existing) return "refused";
  return existing.author === "owner" && existing.actor_id === owner.actorId && existing.site_id === siteId &&
    existing.body === body && existing.reply_to === replyTo ? "saved" : "conflict";
}

export async function confirmMarketingMessage(
  database: D1Database, customerId: string, owner: Owner, messageId: string, rawKind: unknown,
) {
  const kind = marketingFactKind.safeParse(rawKind);
  if (!kind.success || !marketingId.safeParse(messageId).success) return "invalid";
  if (!await ownerFenceHolds(database, customerId, owner)) return "refused";
  const message = await database.prepare(`SELECT m.*, q.question_revision AS target_revision,
      q.question_fact_id AS target_fact, q.question_base_revision AS target_base
    FROM marketing_messages m LEFT JOIN marketing_messages q ON q.customer_id = m.customer_id AND q.id = m.reply_to
    WHERE m.customer_id = ? AND m.id = ? AND m.author = 'owner' AND m.actor_id = ?`)
    .bind(customerId, messageId, owner.actorId).first<MarketingMessage & {
      target_revision: number | null; target_fact: string | null; target_base: number | null;
    }>();
  if (!message) return "refused";
  const question = message.reply_to && message.target_revision !== null
    ? { id: message.reply_to, revision: message.target_revision } : null;
  return recordMarketingFact(database, boundViewer(database, customerId, owner), {
    customerId, siteId: message.site_id, retryId: `confirm-${messageId}`, factId: message.target_fact ?? `message-${messageId}`,
    question, baseRevision: message.target_base ?? 0, at: new Date().toISOString(),
    value: message.body, sourceId: messageId, kind: kind.data,
  }, owner);
}

export async function withdrawMarketingFact(
  database: D1Database, customerId: string, owner: Owner, input: {
    retryId: string; siteId: string | null; factId: string; baseRevision: number; kind: MarketingFactKind;
  },
) {
  if (!marketingRevision.safeParse(input.baseRevision).success || input.baseRevision === 0) return "invalid";
  return recordMarketingFact(database, boundViewer(database, customerId, owner), {
    ...input, customerId, at: new Date().toISOString(), question: null, value: null,
  }, owner);
}

/** The owner as a fact-ledger viewer: decides only while its exact grant holds (rechecked at write). */
function boundViewer(database: D1Database, customerId: string, owner: Owner) {
  const bound = async (requested: string) => requested === customerId && ownerFenceHolds(database, customerId, owner);
  return { actorId: owner.actorId, canAccess: bound, canDecide: bound };
}
