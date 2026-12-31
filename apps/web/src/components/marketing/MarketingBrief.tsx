import { MarketingConversationEntry } from "@/components/marketing-conversation-entry";
import { ProposalCard } from "@/components/marketing-priorities";
import { KIND_LABEL, OUTCOME_LABEL, STATE_LABEL } from "@/lib/content-job-labels";
import { plainJobReason, type ContentJobListItem } from "@/lib/content-jobs";
import type { MarketingWorkspaceData } from "@/lib/marketing-load";
import {
  currentItems, day, findingCount, isFailedWork, plural, researchCollection, reviewOf, type NewsletterDecision, type ReviewState,
} from "@/lib/marketing-projection";
import { MkCard, MkCta, MkHead, MkKicker, MkLink, MkLinks, MkStatusPath, viewHref, type MarketingContext } from "./MarketingParts";

type Props = { ctx: MarketingContext; data: MarketingWorkspaceData };

/** The site's own feed, where the grouped newsletter choice is made. */
export const feedHref = (ctx: MarketingContext) => `${ctx.base}/site/${encodeURIComponent(ctx.siteId)}?filter=needs#ow-decision`;
export const jobHref = (ctx: MarketingContext, job: ContentJobListItem) => `${ctx.base}/jobs/${encodeURIComponent(job.id)}${ctx.returnScope}`;

export function NewsletterCard({ ctx, decision }: { ctx: MarketingContext; decision: NewsletterDecision }) {
  return (
    <MkCard tone="decision" label="Newsletter decision">
      <MkKicker>Newsletter{decision.at ? ` · ${day(decision.at)}` : ""} · across the business</MkKicker>
      <h3 className="mk-h2">{decision.title}</h3>
      {decision.line ? <p>{decision.line}</p> : null}
      {decision.options.length > 1 ? (
        <ul className="mk-options">
          {decision.options.map((o) => <li key={o.label}><b>{o.label}</b> · {o.subject}</li>)}
        </ul>
      ) : null}
      {decision.what ? <p className="mk-safe">{decision.what}</p> : null}
      <MkCta href={feedHref(ctx)}>{decision.options.length > 1 ? "Compare drafts" : "Open in the feed"}</MkCta>
    </MkCard>
  );
}

export function FailedWorkCard({ ctx, job }: { ctx: MarketingContext; job: ContentJobListItem }) {
  const reason = plainJobReason(job.latestReasonCode);
  return (
    <MkCard tone="fail" label="Failed work">
      <MkKicker tone="fail">Work · {KIND_LABEL[job.contentKind]}</MkKicker>
      <h3 className="mk-h3">
        {job.subject ?? KIND_LABEL[job.contentKind]} · {OUTCOME_LABEL[job.latestOutcome ?? ""] ?? "Unknown"}
        {day(job.latestAt) ? ` on ${day(job.latestAt)}` : ""}
      </h3>
      <p className="mk-meta">{reason ?? "The run record gives no reason."}</p>
      <p className="mk-meta">
        Schedule {STATE_LABEL[job.state].toLowerCase()}
        {job.nextDueAt ? ` · next attempt ${day(job.nextDueAt)}` : ""} · {job.delivery === "draft" ? "draft only" : "publishes"}
      </p>
      <MkCta href={jobHref(ctx, job)} quiet>Inspect failed run</MkCta>
    </MkCard>
  );
}

export function ResearchStatus({ ctx, data }: Props) {
  const research = researchCollection(data.research);
  return (
    <MkCard tone="info" label="Research and review">
      <MkKicker>Research · this website</MkKicker>
      <h3 className="mk-h3">
        {research.state === "ready"
          ? research.latest ? `Research collected ${day(research.latest)}` : research.items.length ? "Research collected · date not recorded" : "No research collected yet"
          : research.state === "unconnected" ? "Research isn’t connected for this website" : "Research is unavailable right now"}
      </h3>
      <p className="mk-meta">{reviewLine(data.review)}</p>
      <MkLink href={viewHref(ctx, "investigations")}>Inspect research and reports</MkLink>
    </MkCard>
  );
}

const reviewLine = (state: ReviewState) => state.line;

export function MarketingBrief({ ctx, data }: Props) {
  const review = reviewOf(data.review);
  const failed = data.jobs?.filter(isFailedWork) ?? [];
  const items = review ? currentItems(review) : [];
  const holds = items.filter((item) => item.status === "hold").length;
  const conditional = items.filter((item) => item.status === "conditional").length;
  const reports = review?.investigations ?? [];
  const known = data.review.kind === "unconnected" || data.review.kind === "unreviewed" || data.review.kind === "failed" || data.review.kind === "running";
  const short = { unconnected: "Not connected", unreviewed: "Not reviewed", failed: "Didn’t finish", running: "In progress" } as const;
  const stateValue = known ? short[data.review.kind as keyof typeof short] : null;
  const questions = ctx.questions;
  return (
    <>
      <div className="mk-first">
        {data.newsletters === null ? (
          <MkCard tone="quiet" label="Newsletter decisions"><p className="mk-meta">Newsletter decisions couldn’t be checked right now.</p></MkCard>
        ) : data.newsletters.map((decision) => <NewsletterCard key={decision.id} ctx={ctx} decision={decision} />)}
        {data.jobs === null ? (
          <MkCard tone="quiet" label="Work"><p className="mk-meta">Work status is unavailable right now.</p></MkCard>
        ) : failed.map((job) => <FailedWorkCard key={job.id} ctx={ctx} job={job} />)}
        <ResearchStatus ctx={ctx} data={data} />
      </div>
      {questions === null || questions.length ? (
        <div className="mk-inbox" id="marketing-inbox">
          <MarketingConversationEntry customerId={ctx.customerId} siteId={ctx.siteId} questions={questions} overview />
          <p className="mk-small mk-muted">{ctx.owner ? "Answering gives the team context. Work still needs separate approval." : "A business administrator can respond."}</p>
        </div>
      ) : null}
      <MkStatusPath label="Marketing status" items={[
        { label: "Investigations", value: review ? plural(reports.length, "specialist") : stateValue,
          note: review ? plural(findingCount(review), "finding") : "Research is listed separately", href: viewHref(ctx, "investigations") },
        { label: "Opportunities", value: review ? plural(items.filter((i) => i.proposal).length, "idea") : stateValue,
          note: review ? `${conditional} conditional · ${holds} on hold` : "Search board kept separate", href: viewHref(ctx, "opportunities") },
        { label: "Delivery", value: data.jobs ? (failed.length ? `${failed.length} failed` : data.jobs.length ? plural(data.jobs.length, "recent job") : "No work recorded") : null,
          note: data.newsletters?.length ? plural(data.newsletters.length, "newsletter choice") : "Recent work & schedules", href: viewHref(ctx, "delivery") },
        { label: "Results", value: review ? (review.outcomes?.length ? `${review.outcomes.length} measured` : "None recorded") : null,
          note: items.some(i => i.proposal?.measure) ? "Success tests attached" : "Needs a review and verified delivery", href: viewHref(ctx, "results") },
      ]} />
      {review?.strategy ? (
        <section aria-labelledby="mk-objective">
          <MkHead kicker={data.review.line} title={<span id="mk-objective">{review.strategy.objective}</span>} lead={review.strategy.rationale} />
          {items.length ? (
            <>
              <h2 className="mk-label">In this review</h2>
              <div className="mk-grid">{items.map((item) => <ProposalCard key={item.id} ctx={ctx} review={review} item={item} />)}</div>
            </>
          ) : <p className="mk-muted">There is no complete next step to act on in this review.</p>}
        </section>
      ) : review ? (
        <p className="mk-muted">This review has no strategy attached. <MkLink href={viewHref(ctx, "opportunities")}>See its ideas</MkLink></p>
      ) : (
        <MkCard tone="quiet" label="Team review">
          <p>{data.review.line}</p>
          <MkLinks>
            <MkLink href={viewHref(ctx, "strategy")}>Review state</MkLink>
            <MkLink href={`${ctx.base}/settings${ctx.returnScope}`}>Business profile in Settings</MkLink>
          </MkLinks>
        </MkCard>
      )}
    </>
  );
}
