import Link from "next/link";
import { SpecialistButton } from "@/components/specialist-button";
import { marketingQuestionHref } from "@/lib/marketing-conversation";
import { currentItems, itemQuestions, itemTitle, type Review, type ReviewItem } from "@/lib/marketing-projection";
import { questionRef } from "@/lib/specialist";
import { viewHref, type MarketingContext } from "./marketing/MarketingParts";
import "./marketing/marketing.css";

type SentQuestion = NonNullable<MarketingContext["questions"]>[number];

type Request = {
  item: ReviewItem;
  title: string;
  reason?: string;
};

type OwnerQuestion = {
  id: string;
  text: string;
  sent?: SentQuestion;
  question?: ReturnType<typeof questionRef>;
  actionable?: boolean;
  requests: Request[];
};

/** Only join questions to the exact item revisions that explicitly depend on them. */
export function ownerQuestions(ctx: MarketingContext, review: Review | null) {
  const sent = ctx.questions?.filter((message) => message.site_id === null || message.site_id === ctx.siteId) ?? [];
  const rows = new Map<string, OwnerQuestion>(sent.map((message) => [message.id, {
    id: message.id, text: message.body, sent: message, requests: [],
  }]));
  if (!review) return [...rows.values()];

  const items = currentItems(review);
  const questionsByItem = items.map((item) => itemQuestions(review, item, [], ctx.siteId).open);
  for (const q of review.questions) {
    const requests = items.flatMap((item, index) => {
      if (!questionsByItem[index]?.includes(q)) return [];
      const request = q.requests.find((r) => r.opportunity === item.id && r.opportunityRevision === item.revision);
      return [{ item, title: itemTitle(item, index), reason: request?.reason }];
    });
    if (!requests.length) continue;
    const delivered = sent.find((message) => q.revision === message.question_revision &&
      q.fact === message.question_fact_id && q.baseRevision === message.question_base_revision &&
      (q.question === message.id || (message.site_id === ctx.siteId && q.question === message.body)));
    // Earlier review records use `question` as a message ID, not owner-facing wording.
    const assessment = requests.some(({ item }) => item.cycle?.startsWith("assessment:"));
    const question = assessment ? questionRef(review, q) : undefined;
    if (!delivered && !question) continue;
    const actionable = Boolean(question) && review.status === "reviewed" && ctx.questions !== null && ctx.responses !== null && q.requests.every((request) =>
      requests.some(({ item }) => item.id === request.opportunity && item.revision === request.opportunityRevision &&
        item.planRevision === review.planRevision && item.status !== "stale"));
    if (delivered) {
      rows.set(delivered.id, { id: delivered.id, text: delivered.body, sent: delivered, question, requests,
        actionable: actionable && !rows.get(delivered.id)?.question });
    } else if (question) {
      rows.set(question.id, { id: question.id, text: question.text, question, requests, actionable: actionable && !rows.has(question.id) });
    }
  }
  return [...rows.values()];
}

function responseFor(ctx: MarketingContext, row: OwnerQuestion) {
  return row.question ? ctx.responses?.[row.question.id] : undefined;
}

function replySettled(response: ReturnType<typeof responseFor>) {
  return response?.state === "answered" || response?.state === "failed";
}

function followUpFor(response: ReturnType<typeof responseFor>) {
  // A failed discussion keeps the prior question open. An answer or deferral
  // already cleared it in readQuestionResponses, even if delivery failed.
  return replySettled(response) ? response?.followUp : undefined;
}

function canActOnQuestion(response: ReturnType<typeof responseFor>) {
  // The projected intent retains any earlier answer or deferral.
  return !response || Boolean(followUpFor(response)) || (response.intent === "discuss" && replySettled(response));
}

function reminderFor(ctx: MarketingContext, row: OwnerQuestion, response: ReturnType<typeof responseFor>) {
  return ctx.owner && row.actionable && response?.intent === "defer" && replySettled(response) && !response.followUp
    ? response.reminder : undefined;
}

export function needsOwner(ctx: MarketingContext, row: OwnerQuestion): boolean {
  const response = responseFor(ctx, row);
  if (!ctx.owner) return false;
  return row.question
    ? Boolean(row.actionable && (canActOnQuestion(response) || reminderFor(ctx, row, response)?.due))
    : Boolean(row.sent);
}

export function MarketingQuestion({ ctx, row, detail }: {
  ctx: MarketingContext; row: OwnerQuestion; detail?: ReviewItem;
}) {
  const { question, sent } = row;
  const response = responseFor(ctx, row);
  const followUp = followUpFor(response);
  const waiting = response && !replySettled(response);
  const reminder = reminderFor(ctx, row, response);
  const actionQuestion = question && { ...question, previousTurnId: response?.latestTurnId, followUp: response?.followUp };
  const advice = detail && response?.reconsideration?.find((entry) =>
    entry.opportunity === detail.id && entry.revision === detail.revision);
  const unavailable = ctx.responses === null ? "Couldn’t check for an earlier response. Reopen this workspace before replying."
    : ctx.questions === null ? "Couldn’t check whether this question reached your conversation" : null;
  const nextOwner = ctx.owner ? "you" : "the designated marketing owner";
  const offerActions = needsOwner(ctx, row);
  const canReplyToSent = ctx.owner && !response && (!question || row.actionable);
  const recorded = {
    answer: "Answer recorded", defer: reminder ? "Deferral recorded" : "You’ll check",
    discuss: waiting ? "In discussion" : followUp ? "Discussion recorded" : "Original question unanswered",
  };
  const recordDetail = { answer: "Review conversation", defer: "Return to question", discuss: "Review conversation" } as const;
  const replyProgress = {
    queued: "Waiting for a reply from the Marketing Director.",
    working: "The Marketing Director is reviewing this message.",
    failed: ctx.owner && row.actionable ? "No reply was received. Open the conversation to follow up." : "No reply was received.",
    answered: "The Marketing Director replied in the conversation.",
  };
  return (
    <article className="mk-question">
      <p className="mk-question-text">{row.text}</p>
      {row.requests.length ? (
        <ul className="mk-question-context">
          {row.requests.map(({ item, title, reason }) => detail && !reason ? null : (
            <li key={item.id}>
              {detail ? null : <Link href={viewHref(ctx, "opportunities", { item: item.id })}>{title}</Link>}
              {reason ? <p className="mk-meta">{reason}</p> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {sent ? (
        <>
          <p className="mk-meta">
            {sent.site_id ? "Website question" : "Whole-business question"}
            {!response && (!question || row.actionable) ? ` · Next: ${nextOwner}` : null}
          </p>
          {unavailable && question && !response ? <p className="mk-meta">{unavailable}</p> : null}
          <Link className="mk-link" href={marketingQuestionHref(ctx.customerId, ctx.siteId, sent.id)}>
            {canReplyToSent ? "Open question to reply" : "View question"}
          </Link>
        </>
      ) : null}
      {actionQuestion && (!sent || response) ? (
        <>
          <p className="mk-meta">{response ? recorded[response.intent] : unavailable ?? "From the read-only assessment · no question sent"}</p>
          {response ? <p className="mk-meta">{replyProgress[response.state]} The assessment hasn’t changed here.</p> : null}
          {followUp ? <p className="mk-question-text"><strong>Marketing Director’s follow-up:</strong> {followUp}</p> : null}
          {reminder?.due ? <p className="mk-meta">This deferred question is ready to review again.</p>
            : reminder?.at ? (
              <p className="mk-meta">Return to this question at <time dateTime={reminder.at}>
                {reminder.at.replace("T", " ").replace(/(?:\.000)?Z$/, " UTC")}
              </time>, or revisit it early.</p>
            ) : null}
          {reminder?.deferredFollowUp ? (
            <p className="mk-question-text"><strong>Previously deferred follow-up:</strong> {reminder.deferredFollowUp}</p>
          ) : null}
          {advice ? (
            <>
              <p className="mk-meta"><strong>Unapproved advice from the Marketing Director</strong> · The original assessment is unchanged.</p>
              <p className="mk-question-text">{advice.advice}</p>
            </>
          ) : null}
          {response && unavailable ? <p className="mk-meta">{unavailable}</p> : null}
          {waiting ? <p className="mk-meta">Next: Marketing Director</p> :
          row.actionable && (offerActions || (!reminder && (canActOnQuestion(response) || response?.intent === "defer"))) ? (
            <p className="mk-meta">Next: {nextOwner}</p>
          ) : !response && !unavailable ? <p className="mk-meta">Next: Marketing review. No reply is due from you.</p> : null}
          {ctx.owner && row.actionable ? (
            <div className="mk-actions">
              {response ? (
                <SpecialistButton className="mk-cta mk-cta-quiet" siteId={ctx.siteId} role="marketing" question={actionQuestion}>
                  {recordDetail[response.intent]}
                </SpecialistButton>
              ) : null}
              {offerActions ? (
                <>
                  <SpecialistButton className="mk-cta" siteId={ctx.siteId} role="marketing" question={actionQuestion} intent="answer">Answer</SpecialistButton>
                  <SpecialistButton className="mk-cta mk-cta-quiet" siteId={ctx.siteId} role="marketing" question={actionQuestion} intent="discuss">Discuss</SpecialistButton>
                  <SpecialistButton className="mk-cta mk-cta-quiet" siteId={ctx.siteId} role="marketing" question={actionQuestion} intent="defer">Defer</SpecialistButton>
                </>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}
    </article>
  );
}

export function MarketingConversationEntry({ ctx, rows, overview = false }: {
  ctx: MarketingContext; rows: OwnerQuestion[]; overview?: boolean;
}) {
  if (!rows.length && ctx.questions !== null) return null;
  return (
    <section className={`mk-question-list${overview ? "" : " mk mk-card"}`} aria-label="Marketing questions">
      {overview ? null : <h2 className="mk-h2">Marketing questions</h2>}
      {ctx.questions === null ? <p className="mk-meta" role="status">Sent Marketing questions are unavailable right now.</p> : null}
      {rows.map((row) => <MarketingQuestion key={row.id} ctx={ctx} row={row} />)}
      {rows.some((row) => needsOwner(ctx, row)) ? (
        <p className="mk-meta">A reply gives Marketing context. Work still needs separate approval.</p>
      ) : null}
    </section>
  );
}
