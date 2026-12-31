/**
 * The team's review, as the owner reads it: proposals with their full trace, holds with the fact
 * they wait on, and each specialist's original findings. Everything comes from `readPriorities`;
 * internal source references are never shown, only their categories and counts.
 */
import Link from "next/link";
import { AskWebsiteChange } from "@/components/ask-website-change";
import { MarketingQuestion, ownerQuestions } from "@/components/marketing-conversation-entry";
import { SpecialistButton } from "@/components/specialist-button";
import {
  currentItems, day, evidenceFor, itemQuestions, itemStatus, itemTitle, plural, roleLabel, sharedFindings, sourceKinds,
  type Review, type ReviewItem,
} from "@/lib/marketing-projection";
import {
  MkBack, MkBlock, MkCard, MkDisclosure, MkEvidence, MkHead, MkKicker, MkLink, MkLinks, MkMissing, MkPill, MkSources,
  viewHref, type MarketingContext,
} from "./marketing/MarketingParts";

type Props = { ctx: MarketingContext; review: Review };

const number = (index: number) => String(index + 1).padStart(2, "0");
type OwnerQuestions = ReturnType<typeof ownerQuestions>;

/** The short card for one current item: links to its full trace. */
export function ProposalCard({ ctx, review, item, questions }: Props & { item: ReviewItem; questions: OwnerQuestions }) {
  const index = currentItems(review).indexOf(item);
  const sent = questions.filter((row) => row.sent && row.requests.some((request) => request.item === item)).length;
  const isHold = item.status === "hold" || item.status === "conditional";
  return (
    <MkCard label={itemTitle(item, index)}>
      <div className="mk-bar">
        <MkKicker tone="warm">Idea {number(index)}</MkKicker>
        <MkPill tone={item.status === "accepted" ? "ok" : "wait"}>{itemStatus(item, sent)}</MkPill>
      </div>
      <h3 className="mk-h3">{itemTitle(item, index)}</h3>
      <p>{item.proposal?.observation ?? item.reasoning}</p>
      <MkLink href={viewHref(ctx, "opportunities", { item: item.id })}>
        {isHold ? "See what’s needed next" : item.proposal ? "Evidence, your part & success test" : "Read the reasoning"}
      </MkLink>
    </MkCard>
  );
}

/** One item's whole case: observation, reasoning, evidence, the owner's part, the test, and holds. */
export function ProposalCase({ ctx, review, itemId }: Props & { itemId: string }) {
  const items = currentItems(review);
  const item = items.find((candidate) => candidate.id === itemId);
  const back = { href: viewHref(ctx, "opportunities"), label: "All opportunities" };
  if (!item) return <MkMissing back={back}>It may belong to an earlier review, or need a fresh one.</MkMissing>;
  const index = items.indexOf(item);
  const action = item.proposal;
  const { open, reasons } = itemQuestions(review, item, ctx.questions, ctx.siteId);
  const questions = ownerQuestions(ctx, review).flatMap((row) => {
    const requests = row.requests.filter((request) => request.item === item);
    return requests.length ? [{ ...row, requests }] : [];
  });
  const waiting = item.status === "hold" || item.status === "conditional";
  const sent = questions.filter((question) => question.sent).length;
  const strategy = review.strategy;
  const shared = sharedFindings(review, item);
  return (
    <article className="mk-proposal" id={`idea-${item.id}`}>
      <MkBack href={back.href}>{back.label}</MkBack>
      <MkHead small kicker={`Idea ${number(index)} · ${itemStatus(item, sent)}`} title={itemTitle(item, index)} />
      <div className="mk-case">
        <div>
          {item.objective && item.objective !== strategy?.objective ? <MkBlock title="Goal">{item.objective}</MkBlock> : null}
          {action ? (
            <>
              <MkBlock title="What the team observed">{action.observation}</MkBlock>
              <MkBlock title="Why this move">{action.case}</MkBlock>
              <MkBlock title="What the team would do">{action.change}</MkBlock>
              <div className="mk-owner"><h3>Your part</h3><p>{action.ownerRole}</p></div>
              <MkBlock title="How we’ll know">{action.measure}</MkBlock>
              <MkBlock title="What could change this recommendation">{action.uncertainty}</MkBlock>
              <MkBlock title="The director’s reasoning">{item.reasoning}</MkBlock>
              <MkEvidence kinds={sourceKinds(action.sources)} count={action.sources.length} />
              <MkSources lines={evidenceFor(review, item.cycle, action.sources)} />
              {shared.length ? (
                <div className="mk-shared">
                  <p className="mk-muted mk-small">Specialists who reviewed the same evidence. Shared evidence doesn’t mean they endorsed this idea.</p>
                  <MkLinks>
                    {shared.map((s) => s.finding === null ? <span key={s.role} className="mk-tag">{s.label}</span> : (
                      <MkLink key={s.role} href={`${viewHref(ctx, "investigations", { role: s.role })}#finding-${s.finding + 1}`}>
                        {s.label}
                      </MkLink>
                    ))}
                  </MkLinks>
                </div>
              ) : null}
            </>
          ) : (
            <>
              <MkBlock title={item.status === "hold" ? "Why we’re waiting" : "What was accepted"}>{item.reasoning}</MkBlock>
              {item.status === "accepted" ? (
                <p className="mk-muted">The review doesn’t link this plan to a job. <Link href={viewHref(ctx, "delivery")}>Check delivery</Link> for recorded work.</p>
              ) : null}
            </>
          )}
        </div>
        <aside className="mk-case-side" aria-label="Status">
          <MkCard tone="quiet" label="Status">
            <MkKicker>Status</MkKicker>
            <p>{itemStatus(item, sent)}</p>
            {item.cutoff ? <><MkKicker>Evidence through</MkKicker><p><time dateTime={item.cutoff}>{day(item.cutoff)}</time></p></> : null}
            {questions.length ? (
              <div className="mk-question-list">
                {questions.map((row) => <MarketingQuestion key={row.id} ctx={ctx} row={row} detail={item} />)}
              </div>
            ) : waiting || action ? (
              <>
                {waiting ? <p><strong>Next: Marketing review</strong></p> : <p><strong>Next: discuss the proposal</strong></p>}
                {reasons.map((reason) => <p key={reason} className="mk-small">{reason}</p>)}
                <p className="mk-small mk-muted">
                  {ctx.questions === null ? "We couldn’t check whether a reply is due."
                    : open.length ? `No reply is due for this idea yet. The review records ${open.length === 1 ? "a question that hasn’t" : `${open.length} questions that haven’t`} reached your conversation.`
                    : "No reply is due for this idea."}
                </p>
                <SpecialistButton siteId={ctx.siteId} role="marketing" intent="discuss" className="mk-cta mk-cta-quiet">
                  Talk to Marketing
                </SpecialistButton>
              </>
            ) : null}
            <p className="mk-small mk-muted">Any work still needs separate approval.</p>
          </MkCard>
          {action ? (
            <AskWebsiteChange siteId={ctx.siteId} title={itemTitle(item, index)} observation={action.observation} change={action.change} />
          ) : null}
          {action ? ctx.note?.(action.title) : null}
          <MkLinks>
            <MkLink href={viewHref(ctx, "results")}>Success tests</MkLink>
            <MkLink href={viewHref(ctx, "delivery")}>Delivery</MkLink>
          </MkLinks>
        </aside>
      </div>
    </article>
  );
}

/** One specialist's card in the team grid. */
export function SpecialistTile({ ctx, report }: { ctx: MarketingContext; report: NonNullable<Review["investigations"]>[number] }) {
  const refs = new Set(report.findings.flatMap((f) => f.sources)).size;
  return (
    <div className="mk-tile">
      <small className="mk-muted">{plural(report.findings.length, "finding")} · {plural(refs, "distinct reference")}</small>
      <h3 className="mk-h3">{roleLabel(report.role)}</h3>
      <p>{report.findings[0]?.observation ?? report.notes ?? "No findings recorded in this review."}</p>
      <div className="mk-tile-end">
        <MkLink href={viewHref(ctx, "investigations", { role: report.role })}>Findings, evidence &amp; limits</MkLink>
      </div>
    </div>
  );
}

/** One specialist's original findings, each addressable for the proposals that share its evidence. */
export function SpecialistReport({ ctx, review, role }: Props & { role: string }) {
  const report = (review.investigations ?? []).find((r) => r.role === role);
  const back = { href: viewHref(ctx, "investigations"), label: "All investigations" };
  if (!report) return <MkMissing back={back}>No report for this specialist is attached to the current review.</MkMissing>;
  const linked = currentItems(review).filter((item) =>
    sharedFindings(review, item).some((s) => s.role === role && s.finding !== null));
  return (
    <>
      <MkBack href={back.href}>{back.label}</MkBack>
      <MkHead small kicker={`Specialist report${review.strategy ? ` · evidence through ${day(review.strategy.cutoff)}` : ""}`} title={roleLabel(report.role)} />
      {report.notes ? <MkBlock title="What this specialist covered">{report.notes}</MkBlock> : null}
      {report.findings.map((finding, i) => (
        <article className="mk-report" id={`finding-${i + 1}`} key={i}>
          <MkKicker>Finding {i + 1}</MkKicker>
          <p className="mk-observation">{finding.observation}</p>
          <MkBlock title="Why it matters">{finding.implication}</MkBlock>
          <MkDisclosure summary="What remains uncertain"><p>{finding.uncertainty}</p></MkDisclosure>
          <MkEvidence kinds={sourceKinds(finding.sources)} count={finding.sources.length} />
          <MkSources lines={evidenceFor(review, review.investigationCycle, finding.sources)} />
          <AskWebsiteChange siteId={ctx.siteId} title={`${roleLabel(report.role)}, finding ${i + 1}`} observation={finding.observation} />
        </article>
      ))}
      {!report.findings.length ? <p className="mk-muted">This specialist recorded no findings in this review.</p> : null}
      {linked.length ? (
        <MkLinks>
          {linked.map((item) => (
            <MkLink key={item.id} href={viewHref(ctx, "opportunities", { item: item.id })}>
              Shares evidence with “{itemTitle(item, currentItems(review).indexOf(item))}”
            </MkLink>
          ))}
        </MkLinks>
      ) : null}
    </>
  );
}
