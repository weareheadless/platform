import Link from "next/link";
import { MarketingConversationEntry, needsOwner, ownerQuestions } from "@/components/marketing-conversation-entry";
import type { MarketingContext } from "@/components/marketing/MarketingParts";
import { SpecialistButton } from "@/components/specialist-button";
import { requireAccess, readMarketingOwner } from "@/lib/auth";
import { resolveDashboardSiteSelection } from "@/lib/dashboard-site-selection";
import { CONVERSATION_ROLES } from "@/lib/conversation-roles";
import { db } from "@/lib/db";
import { marketingHref, marketingQuestionHref, readMarketingConversation } from "@/lib/marketing-conversation";
import { assessment, readQuestionResponses } from "@/lib/specialist-turns";
import { removeMarketingKnowledge, saveMarketingKnowledge, sendMarketingMessage } from "./actions";
import "@/components/operations-workspace.css";

const feedback: Record<string, string> = {
  saved: "Message recorded.",
  accepted: "Saved as business knowledge.",
  replay: "This knowledge was already saved.",
  withdrawn: "Knowledge withdrawn.",
  retained_stale: "The knowledge or question has changed. Review the current record before confirming again.",
  conflict: "This submission has changed since it was first saved.",
  refused: "You can’t make this change for the selected business or website.",
  invalid: "Check the message and its scope, then try again.",
};

export default async function MarketingConversationPage({ params, searchParams }: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<{ siteId?: string | string[]; result?: string | string[] }>;
}) {
  const { customerId } = await params;
  await requireAccess(customerId);
  if (customerId === "all") return <p className="empty">Choose a business to see its conversation.</p>;
  const database = await db();
  const query = await searchParams;
  const [owner, sites] = await Promise.all([
    readMarketingOwner(customerId),
    database.prepare("SELECT id, name FROM sites WHERE customer_id = ? AND status = 'ready' ORDER BY created_at, id")
      .bind(customerId).all<{ id: string; name: string }>(),
  ]);
  const selection = resolveDashboardSiteSelection(sites.results.map((site) => site.id), query.siteId);
  if (!selection.ok) return <section className="ops-workspace"><h1>Choose a website for Marketing</h1>
    {!sites.results.length && <p>There is no ready website for this business yet.</p>}
    {sites.results.map(site => <Link key={site.id} href={marketingHref(customerId, site.id)}>{site.name}</Link>)}</section>;
  const siteId = selection.siteId;
  const [thread, review, responses] = await Promise.all([
    readMarketingConversation(database, customerId, siteId).catch(() => null),
    owner && siteId ? assessment(database, customerId, siteId, owner.actorId).catch(() => null) : null,
    owner && siteId ? readQuestionResponses(database, customerId, siteId, owner).catch(() => null) : null,
  ]);
  const ready = new Set(sites.results.map((site) => site.id));
  const openQuestions = new Set(thread?.questions.map((question) => question.id));
  const questions = new Set(thread?.messages.filter((message) => message.question_revision !== null).map((message) => message.id));
  const savedSources = new Set(thread?.savedSources);
  const status = typeof query.result === "string" && Object.hasOwn(feedback, query.result) ? feedback[query.result] : null;
  const scopeLabel = (id: string | null, name: string | null) => id ? `Website: ${name ?? id}` : "Whole business";

  let directorQuestions = null;
  if (owner && siteId && thread) {
    if (!responses || !review || typeof review === "string" || review.status !== "reviewed") {
      directorQuestions = <p className="ops-muted" role="status">{!responses
        ? "Earlier responses couldn’t be checked. Assessment questions and follow-ups are hidden for now."
        : "A current Marketing assessment is unavailable. Assessment questions and follow-ups are hidden for now."}</p>;
    } else {
      const ctx: MarketingContext = {
        customerId, siteId, owner: true, responses,
        siteName: sites.results.find((site) => site.id === siteId)?.name ?? null,
        base: `/c/${encodeURIComponent(customerId)}`,
        returnScope: `?marketingSite=${encodeURIComponent(siteId)}`,
        // Even a closed team question has already reached the ledger.
        questions: thread.messages.filter((message) => message.author === "team" && questions.has(message.id))
          .map(message => ({ ...message, closed: openQuestions.has(message.id) ? 0 : 1 })),
      };
      const rows = ownerQuestions(ctx, review).filter((row) => {
        if (!row.question || !needsOwner(ctx, row)) return false;
        if (!row.sent) return true;
        const response = responses[row.question.id];
        return openQuestions.has(row.sent.id) && (response?.followUp || response?.reminder?.due);
      });
      directorQuestions = <MarketingConversationEntry ctx={ctx} rows={rows} />;
    }
  }

  return (
    <div className="ops-workspace">
      <header className="ops-head">
        <div>
          <h1>Marketing conversation</h1>
          <p className="ops-muted">{CONVERSATION_ROLES.marketing.does} Talk to the director for a reply. Notes stay on file until you choose to confirm them as knowledge.</p>
          {siteId && <SpecialistButton role="marketing" siteId={siteId}>Talk to Marketing</SpecialistButton>}
        </div>
        <Link href={marketingHref(customerId, siteId, "overview")}>Marketing overview</Link>
      </header>
      {status ? <p role="status">{status}</p> : null}
      {owner && !siteId ? <p className="ops-muted">A ready website is needed to check assessment questions and follow-ups.</p> : null}
      {directorQuestions}
      {!thread ? <p role="status">{owner && siteId
        ? "The conversation is unavailable. Assessment questions and follow-ups are hidden because sent questions couldn’t be checked."
        : "The conversation is unavailable right now."}</p> : !thread.messages.length ? <p className="empty">No messages yet.</p> : (
        <ol className="ops-section" aria-label="Conversation messages">
          {thread.messages.map((message) => {
            const question = message.question_revision !== null;
            const open = openQuestions.has(message.id);
            const siteReady = message.site_id === null || ready.has(message.site_id);
            const confirmable = owner && message.author === "owner" && message.actor_id === owner.actorId &&
              !savedSources.has(message.id) && siteReady &&
              (!message.reply_to || !questions.has(message.reply_to) || openQuestions.has(message.reply_to));
            return (
              <li key={message.id} className="ops-action"
                id={`${question ? "question" : "message"}-${encodeURIComponent(message.id)}`}>
                <strong>{message.author === "team" ? (message.actor_id === "marketing-director" ? "Marketing director" : "Marketing team")
                  : message.intent === "answer" ? "Owner answer" : message.intent === "defer" ? "Owner needs to check"
                  : message.intent ? "Owner discussion" : "Owner note"}</strong>
                {" · "}{scopeLabel(message.site_id, message.site_name)}
                {" · "}<time dateTime={message.recorded_at}>{message.recorded_at.slice(0, 10)}</time>
                {question ? <p>{open ? "Waiting for your answer" : "Question closed"}</p> : null}
                {message.assessment_question && <p>Assessment question: {message.assessment_question}</p>}
                {message.addressed_follow_up && <p>Reply to follow-up: {message.addressed_follow_up}</p>}
                {message.origin && <p>Shared from {message.origin}</p>}
                {message.progress && message.progress !== "answered" && <p>{message.progress === "failed"
                  ? "Message saved. No reply received. Open Talk to Marketing to follow up."
                  : message.progress === "working" ? "The director is reviewing this." : "Waiting for the director."}</p>}
                {message.website_request ? <p>Draft request queued for Website. Publication requires separate approval.</p> : null}
                {message.website_unconfirmed ? <p>A draft request was saved without confirmed delivery. Check the Website conversation before trying again.</p> : null}
                {message.actor_id === "marketing-director" && message.reply_to &&
                  <p><a href={`#message-${encodeURIComponent(message.reply_to)}`}>In reply to this message</a></p>}
                {message.reply_to && questions.has(message.reply_to)
                  ? <p><Link href={marketingQuestionHref(customerId, siteId, message.reply_to)}>In reply to this question</Link></p> : null}
                <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{message.body}</p>
                {owner && message.author === "team" && message.actor_id !== "marketing-director" && siteReady && (!question || open) ? (
                  <form action={sendMarketingMessage.bind(null, customerId, siteId, crypto.randomUUID(), {
                    id: message.id, siteId: message.site_id,
                  })}>
                    <label>Reply<textarea name="body" required maxLength={4000} className="theme-input" /></label>
                    <button type="submit">Record reply</button>
                  </form>
                ) : null}
                {confirmable ? (
                  <details>
                    <summary>{message.reply_to && questions.has(message.reply_to) ? "Confirm answer as knowledge" : "Save as knowledge"}</summary>
                    <form action={saveMarketingKnowledge.bind(null, customerId, siteId, message.id)}>
                      <p>Confirm these exact words for {message.site_name ?? (message.site_id ? "this website" : "the whole business")}.</p>
                      <label>Type <select name="kind"><option value="fact">Fact</option>
                        <option value="goal">Goal</option><option value="constraint">Constraint</option></select></label>
                      <button type="submit">Confirm and save</button>
                    </form>
                  </details>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
      {owner ? (
        <form className="ops-section" action={sendMarketingMessage.bind(null, customerId, siteId, crypto.randomUUID(), null)}>
          <h2>Save a note without requesting a reply</h2>
          <label>About <select name="siteId" defaultValue="">
            <option value="">Whole business</option>
            {sites.results.filter(site => site.id === siteId).map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}
          </select></label>
          <label>Message <textarea name="body" required maxLength={4000} className="theme-input" /></label>
          <button type="submit">Save note</button>
        </form>
      ) : <p>Only the business’s designated marketing owner can message the team or confirm knowledge.</p>}
      {thread?.facts.length ? (
        <section className="ops-section" aria-labelledby="conversation-knowledge">
          <h2 id="conversation-knowledge">Confirmed knowledge</h2>
          <ul>
            {thread.facts.map((fact) => (
              <li key={`${fact.site_id}:${fact.fact_id}`} className="ops-action">
                <p>{scopeLabel(fact.site_id || null, fact.site_name)} · {fact.kind} · Revision {fact.revision}</p>
                <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{fact.value ?? "Withdrawn"}</p>
                {owner && fact.value !== null && (!fact.site_id || ready.has(fact.site_id)) ? (
                  <form action={removeMarketingKnowledge.bind(null, customerId, siteId, {
                    retryId: crypto.randomUUID(), siteId: fact.site_id || null, factId: fact.fact_id,
                    baseRevision: fact.revision, kind: fact.kind,
                  })}>
                    <button type="submit">Withdraw this knowledge</button>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
