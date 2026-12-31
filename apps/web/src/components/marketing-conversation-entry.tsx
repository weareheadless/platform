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
    if (delivered) {
      rows.set(delivered.id, { id: delivered.id, text: delivered.body, sent: delivered, requests });
      continue;
    }
    // Earlier review records use `question` as a message ID, not owner-facing wording.
    if (!requests.some(({ item }) => item.cycle?.startsWith("assessment:"))) continue;
    const question = questionRef(review, q);
    const actionable = review.status === "reviewed" && ctx.questions !== null && ctx.responses !== null && q.requests.every((request) =>
      requests.some(({ item }) => item.id === request.opportunity && item.revision === request.opportunityRevision &&
        item.planRevision === review.planRevision && item.status !== "stale"));
    rows.set(question.id, { id: question.id, text: question.text, question, requests, actionable: actionable && !rows.has(question.id) });
  }
  return [...rows.values()];
}

export function needsOwner(ctx: MarketingContext, row: OwnerQuestion): boolean {
  return ctx.owner && (Boolean(row.sent) || (Boolean(row.actionable) && !ctx.responses?.[row.id]));
}

export function MarketingQuestion({ ctx, row, detail = false }: {
  ctx: MarketingContext; row: OwnerQuestion; detail?: boolean;
}) {
  const { question, sent } = row;
  const response = question && ctx.responses?.[row.id];
  const recorded = { answer: "Answer recorded", defer: "You’ll check", discuss: "In discussion" } as const;
  const recordDetail = { answer: "Review conversation", defer: "Return to question", discuss: "Review conversation" } as const;
  const replyProgress = {
    queued: "Waiting for a reply from the Marketing Director.",
    working: "The Marketing Director is reviewing this message.",
    failed: ctx.owner ? "No reply was received. Open the conversation to follow up." : "No reply was received.",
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
            {sent.site_id ? "Website question" : "Whole-business question"} · Next: {ctx.owner ? "you" : "the designated marketing owner"}
          </p>
          <Link className="mk-link" href={marketingQuestionHref(ctx.customerId, ctx.siteId, sent.id)}>
            {ctx.owner ? "Open question to reply" : "View question"}
          </Link>
        </>
      ) : question ? (
        <>
          <p className="mk-meta">
            {response ? recorded[response.intent]
              : ctx.responses === null ? "Couldn’t check for an earlier response. Reopen this workspace before replying."
              : ctx.questions === null ? "Couldn’t check whether this question reached your conversation"
              : "From the read-only assessment · no question sent"}
          </p>
          {response ? <p className="mk-meta">{replyProgress[response.state]} The assessment hasn’t changed here.</p> : null}
          {response?.intent === "defer" || (!response && row.actionable) ? (
            <p className="mk-meta">Next: {ctx.owner ? "you" : "the designated marketing owner"}</p>
          ) : !response && ctx.questions !== null && ctx.responses !== null ? <p className="mk-meta">Next: Marketing review. No reply is due from you.</p> : null}
          {ctx.owner && (row.actionable || response) ? (
            <div className="mk-actions">
              {response ? (
                <SpecialistButton className="mk-cta mk-cta-quiet" siteId={ctx.siteId} role="marketing" question={question}>
                  {recordDetail[response.intent]}
                </SpecialistButton>
              ) : (
                <>
                  <SpecialistButton className="mk-cta" siteId={ctx.siteId} role="marketing" question={question} intent="answer">Answer</SpecialistButton>
                  <SpecialistButton className="mk-cta mk-cta-quiet" siteId={ctx.siteId} role="marketing" question={question} intent="discuss">Discuss</SpecialistButton>
                  <SpecialistButton className="mk-cta mk-cta-quiet" siteId={ctx.siteId} role="marketing" question={question} intent="defer">Defer</SpecialistButton>
                </>
              )}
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
