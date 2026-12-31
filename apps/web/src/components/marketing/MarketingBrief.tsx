import { MarketingConversationEntry, ownerQuestions } from "@/components/marketing-conversation-entry";
import { ProposalCard } from "@/components/marketing-priorities";
import { KIND_LABEL, OUTCOME_LABEL, STATE_LABEL } from "@/lib/content-job-labels";
import { plainJobReason, type ContentJobListItem } from "@/lib/content-jobs";
import type { MarketingWorkspaceData } from "@/lib/marketing-load";
import {
  collectedAt, currentItems, day, findingCount, isFailedWork, plural, researchCollection, reviewOf, roleLabel, type NewsletterDecision,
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
      <p className="mk-meta"><strong>Next:</strong> choose a draft in Today.</p>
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
  const finding = research.items[0];
  return (
    <MkCard tone="info" label="Research and review">
      <MkKicker>Research · this website</MkKicker>
      <h3 className="mk-h3">
        {research.state === "ready"
          ? research.latest ? `Research collected ${day(research.latest)}` : research.items.length ? "Research collected · date not recorded" : "No research collected yet"
          : research.state === "unconnected" ? "Research isn’t connected for this website" : "Research is unavailable right now"}
      </h3>
      {finding ? <p><strong>{finding.theme}</strong>{finding.summary !== finding.theme ? ` — ${finding.summary}` : null}</p> : null}
      {finding && collectedAt(finding) !== research.latest ? <p className="mk-meta">Finding collected {day(collectedAt(finding)) ?? "on a date not recorded"}</p> : null}
      <MkLink href={viewHref(ctx, "investigations")}>Inspect collected research</MkLink>
    </MkCard>
  );
}

export function MarketingBrief({ ctx, data }: Props) {
  const review = reviewOf(data.review);
  const failed = data.jobs?.filter(isFailedWork) ?? [];
  const running = data.jobs?.filter((job) => job.latestOutcome === "running") ?? [];
  const items = review ? currentItems(review) : [];
  const holds = items.filter((item) => item.status === "hold").length;
  const conditional = items.filter((item) => item.status === "conditional").length;
  const reports = review?.investigations ?? [];
  const featuredReport = reports.find((report) => report.findings.length);
  const known = data.review.kind === "unconnected" || data.review.kind === "unreviewed" || data.review.kind === "failed" || data.review.kind === "running";
  const short = { unconnected: "Not connected", unreviewed: "Not reviewed", failed: "Didn’t finish", running: "In progress" } as const;
  const stateValue = known ? short[data.review.kind as keyof typeof short] : null;
  const questions = ownerQuestions(ctx, review);
  const proposals = items.filter((item) => item.status === "proposed" && item.proposal);
  return (
    <>
      <nav className="mk-jumps" aria-label="On this briefing">
        <a className="mk-link" href="#mk-input-title">Needs your input</a>
        <a className="mk-link" href="#mk-work-title">Work underway</a>
        <a className="mk-link" href="#mk-findings-title">Findings and results</a>
      </nav>
      <div className="mk-first">
        <section className="mk-lane mk-lane-input" aria-labelledby="mk-input-title">
          <h2 className="mk-lane-title" id="mk-input-title">Needs your input</h2>
          {data.newsletters === null ? (
            <p className="mk-meta">Newsletter decisions couldn’t be checked right now.</p>
          ) : data.newsletters.map((decision) => <NewsletterCard key={decision.id} ctx={ctx} decision={decision} />)}
          <MarketingConversationEntry ctx={ctx} rows={questions} overview />
          {!questions.length && !proposals.length && data.newsletters?.length === 0 && ctx.questions !== null && data.review.kind !== "unavailable" ? (
            <p className="mk-meta">No marketing decision or question is waiting for you here.</p>
          ) : null}
          {proposals.length ? (
            <div className="mk-lane-record">
              <h3 className="mk-h3">Ready to discuss</h3>
              {proposals.map((item) => (
                <div key={item.id}>
                  <MkLink href={viewHref(ctx, "opportunities", { item: item.id })}>{item.proposal?.title}</MkLink>
                  <p className="mk-meta">{item.proposal?.ownerRole}</p>
                </div>
              ))}
            </div>
          ) : null}
          {data.review.kind === "unavailable" ? <p className="mk-meta">{data.review.line}</p> : null}
        </section>
        <section className="mk-lane" aria-labelledby="mk-work-title">
          <h2 className="mk-lane-title" id="mk-work-title">Work underway</h2>
          {data.review.kind === "running" || data.review.kind === "pending" ? (
            <p className="mk-meta"><strong>Marketing review:</strong> {data.review.line}</p>
          ) : null}
          {data.jobs === null ? <p className="mk-meta">Work status is unavailable right now.</p>
            : !running.length ? <p className="mk-meta">No running attempts in the recent content jobs.</p>
            : running.map((job) => (
              <div className="mk-lane-record" key={job.id}>
                <MkLink href={jobHref(ctx, job)}>{job.subject ?? KIND_LABEL[job.contentKind]}</MkLink>
                <p className="mk-meta">{plainJobReason(job.latestReasonCode) ?? "Latest attempt: running"} · across the business</p>
              </div>
            ))}
          <MkLink href={viewHref(ctx, "delivery")}>Recent work &amp; schedules</MkLink>
          {failed.length ? (
            <>
              <h3 className="mk-h3 mk-lane-subtitle">Needs attention</h3>
              {failed.map((job) => <FailedWorkCard key={job.id} ctx={ctx} job={job} />)}
            </>
          ) : null}
        </section>
        <section className="mk-lane" aria-labelledby="mk-findings-title">
          <h2 className="mk-lane-title" id="mk-findings-title">Findings and results</h2>
          {featuredReport ? (
            <div className="mk-lane-record">
              <h3 className="mk-h3">{roleLabel(featuredReport.role)}</h3>
              <p>{featuredReport.findings[0]?.observation}</p>
              <MkLink href={`${viewHref(ctx, "investigations", { role: featuredReport.role })}#finding-1`}>Finding and evidence</MkLink>
            </div>
          ) : <p className="mk-meta">{review ? "No specialist findings attached to this review." : data.review.line}</p>}
          <ResearchStatus ctx={ctx} data={data} />
          {review?.outcomes ? <p className="mk-meta">{review.outcomes.length ? plural(review.outcomes.length, "measured result") : "No measured results in this review."}</p> : null}
          <MkLink href={viewHref(ctx, "results")}>Open results</MkLink>
        </section>
      </div>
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
              <div className="mk-grid">{items.map((item) => <ProposalCard key={item.id} ctx={ctx} review={review} item={item} questions={questions} />)}</div>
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
