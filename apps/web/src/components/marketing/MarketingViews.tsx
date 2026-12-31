/**
 * The five Marketing views beside the briefing. Each record keeps its source: the team's review,
 * collected research, the search board, work records and measured outcomes are never merged, and a
 * record that could not be read is said to be unavailable, never empty.
 */
import Link from "next/link";
import { ownerQuestions } from "@/components/marketing-conversation-entry";
import { ProposalCard, ProposalCase, SpecialistReport, SpecialistTile } from "@/components/marketing-priorities";
import { KIND_LABEL, OUTCOME_LABEL, STATE_LABEL } from "@/lib/content-job-labels";
import { plainJobReason } from "@/lib/content-jobs";
import type { MarketingWorkspaceData } from "@/lib/marketing-load";
import {
  collectedAt, currentItems, day, hasWithheld, isFailedWork, plural, researchCollection, reviewOf, safeExternalUrl,
} from "@/lib/marketing-projection";
import { NewsletterCard, feedHref, jobHref } from "./MarketingBrief";
import { MkCard, MkDisclosure, MkHead, MkKicker, MkLink, MkLinks, MkPill, viewHref, type MarketingContext } from "./MarketingParts";

type Props = { ctx: MarketingContext; data: MarketingWorkspaceData };

const METRIC = { qualifiedVisits: "Qualified visits", qualifiedLeads: "Qualified leads",
  bookings: "Bookings", sales: "Sales", revenue: "Revenue", contribution: "Contribution" } as const;

function NoReview({ ctx, data }: Props) {
  return (
    <MkCard tone="quiet" label="Team review">
      <p>{data.review.line}</p>
      <MkLinks><MkLink href={`${ctx.base}/settings?siteId=${encodeURIComponent(ctx.siteId)}`}>Business profile in Settings</MkLink></MkLinks>
    </MkCard>
  );
}

/* ------------------------------------------------------------------ Strategy */

export function StrategyView({ ctx, data }: Props) {
  const review = reviewOf(data.review);
  const strategy = review?.strategy;
  if (!strategy) {
    return (
      <>
        <MkHead small kicker="Strategy · this website" title="No strategy to show" lead={review ? "This review has no strategy attached." : data.review.line} />
        <p className="mk-muted">Your business profile is context for the team. It isn’t a strategy, so it isn’t shown as one.</p>
        <NoReview ctx={ctx} data={data} />
      </>
    );
  }
  const facts: [string, string][] = [
    ["Audience", strategy.audience], ["Offer", strategy.offer], ["Channels", strategy.channels.join(" · ") || "Not recorded"],
    ["How we’ll measure", strategy.measure], ["Window", strategy.window], ["What stays the same", strategy.continuity],
  ];
  return (
    <>
      <MkHead small kicker={data.review.line} title={strategy.objective} lead={strategy.rationale} />
      <MkCard label="Strategy">
        <dl className="mk-facts">
          {facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
          <div><dt>Evidence through</dt><dd><time dateTime={strategy.cutoff}>{day(strategy.cutoff)}</time></dd></div>
        </dl>
      </MkCard>
      <MkLinks>
        <MkLink href={viewHref(ctx, "opportunities")}>Ideas from this strategy</MkLink>
        <MkLink href={viewHref(ctx, "investigations")}>The findings behind it</MkLink>
      </MkLinks>
    </>
  );
}

/* ------------------------------------------------------------------ Investigations */

export function ResearchList({ ctx, data }: Props) {
  const research = researchCollection(data.research);
  return (
    <section aria-labelledby="mk-research">
      <h2 className="mk-label" id="mk-research">Collected research · this website</h2>
      <p className="mk-small mk-muted">Collected by the research engine. These aren’t the team’s specialist findings, and the director hasn’t ranked them.</p>
      {research.state === "unavailable" ? <p className="mk-meta">Research couldn’t be loaded right now.</p>
        : research.state === "unconnected" ? <p className="mk-meta">Research isn’t connected for this website.</p>
        : !research.items.length ? <p className="mk-meta">No research has been collected for this website yet.</p> : (
          <>
            <p className="mk-small mk-muted">Showing the newest {research.items.length} of {research.total} records.</p>
            {research.items.map((finding) => {
              const collected = collectedAt(finding);
              return (
                <article key={finding.id} className="mk-research">
                  <MkKicker>{finding.lens ?? "Research"} · {collected ? <>collected <time dateTime={collected}>{day(collected)}</time></> : "collection date not recorded"}</MkKicker>
                  <h3 className="mk-h3">{finding.theme}</h3>
                  {finding.summary !== finding.theme ? <p>{finding.summary}</p> : null}
                  {finding.implication ? <p><b>Why it matters</b> · {finding.implication}</p> : null}
                  <MkDisclosure summary={`Sources (${finding.sources.length})`}>
                    {finding.sources.length ? (
                      <ul className="mk-sources">
                        {finding.sources.map((source, i) => {
                          const url = safeExternalUrl(source.url);
                          const label = source.title || source.provider || (url ? new URL(url).hostname : "Untitled source");
                          return (
                            <li key={i}>
                              {url ? <a href={url} target="_blank" rel="noreferrer noopener">{label} <span aria-hidden="true">↗</span></a> : label}
                              <span className="mk-muted"> · {day(source.publishedAt) ? <>Source date <time dateTime={source.publishedAt!}>{day(source.publishedAt)}</time></> : "Source date not recorded"}</span>
                            </li>
                          );
                        })}
                      </ul>
                    ) : <p className="mk-muted">No sources were recorded with this finding.</p>}
                  </MkDisclosure>
                  {finding.opportunityId ? <MkLink href={`${ctx.base}/opportunities/${encodeURIComponent(finding.opportunityId)}${ctx.returnScope}`}>Linked search opportunity</MkLink> : null}
                </article>
              );
            })}
          </>
        )}
      <MkLinks><MkLink href={`${ctx.base}/updates${ctx.returnScope}`}>All research</MkLink></MkLinks>
    </section>
  );
}

export function InvestigationsView({ ctx, data, role }: Props & { role: string | null }) {
  const review = reviewOf(data.review);
  if (role && review) return <SpecialistReport ctx={ctx} review={review} role={role} />;
  const reports = review?.investigations;
  return (
    <>
      <MkHead small kicker="Investigations · this website" title="What the team looked at" lead={data.review.line} />
      <section aria-labelledby="mk-specialists">
        <h2 className="mk-label" id="mk-specialists">Specialist reports · from the team’s review</h2>
        {!review ? <NoReview ctx={ctx} data={data} />
          : !reports ? <p className="mk-meta">This review doesn’t include specialist reports.</p>
          : !reports.length ? <p className="mk-meta">No specialist reported in this review.</p>
          : <div className="mk-deck">{reports.map((report) => <SpecialistTile key={report.role} ctx={ctx} report={report} />)}</div>}
      </section>
      <ResearchList ctx={ctx} data={data} />
    </>
  );
}

/* ------------------------------------------------------------------ Opportunities */

export function OpportunitiesView({ ctx, data, item }: Props & { item: string | null }) {
  const review = reviewOf(data.review);
  if (item && review) return <ProposalCase ctx={ctx} review={review} itemId={item} />;
  const items = review ? currentItems(review) : [];
  const questions = ownerQuestions(ctx, review);
  const search = data.search;
  return (
    <>
      <MkHead small kicker="Opportunities · this website" title="Ideas from the team’s review" lead={data.review.line} />
      {!review ? <NoReview ctx={ctx} data={data} /> : (
        <>
          {items.length ? <div className="mk-grid">{items.map((i) => <ProposalCard key={i.id} ctx={ctx} review={review} item={i} questions={questions} />)}</div>
            : <p className="mk-meta">There is no complete next step to act on in this review.</p>}
          {hasWithheld(review) ? <p className="mk-small mk-muted">Some older suggestions are incomplete. They’ll be shown after a fresh review.</p> : null}
        </>
      )}
      <section aria-labelledby="mk-search">
        <h2 className="mk-label" id="mk-search">Search board · across the business</h2>
        <p className="mk-small mk-muted">Open search opportunities in board order. They’re separate from the team’s review, and the director hasn’t ranked them.</p>
        {search === null ? <p className="mk-meta">Search opportunities couldn’t be loaded right now.</p>
          : !search ? <p className="mk-meta">Search isn’t connected for this business.</p>
          : !search.items.length ? <p className="mk-meta">The search board has no open opportunities.</p> : (
            <div className="mk-rows">
              <p className="mk-small mk-muted">Showing {search.items.length} of {search.total} open records.</p>
              {search.items.map((row) => (
                <Link key={row.id} className="mk-row" href={`${ctx.base}/opportunities/${encodeURIComponent(row.id)}${ctx.returnScope}`}>
                  <span className="mk-row-kind">{row.evidenceClass ?? "Search"}</span>
                  <span className="mk-row-title">{row.title}</span>
                  <span className="mk-row-note">{row.decisionReady ? "Ready for review" : "Open"}{row.successMeasure ? ` · Success test: ${row.successMeasure}` : ""}</span>
                </Link>
              ))}
            </div>
          )}
        <MkLinks><MkLink href={`${ctx.base}/seo${ctx.returnScope}`}>Search board</MkLink></MkLinks>
      </section>
    </>
  );
}

/* ------------------------------------------------------------------ Delivery */

function PublishedPage({ ctx, data, measure = false }: Props & { measure?: boolean }) {
  const record = data.impact;
  if (record === undefined) return null;
  if (!record) return <p className="mk-meta">Publication receipts unavailable.</p>;
  if (!record.latest) return <p className="mk-meta">No approved publication with a verified page URL for this site yet.</p>;
  const { latest, result } = record;
  return <MkCard label="Latest verified publication">
    <MkKicker>Latest of {record.count} verified page publications · {day(latest.verified)}</MkKicker>
    <h3 className="mk-h3">{latest.subject || new URL(latest.url).pathname}</h3>
    {measure && (!result ? <p className="mk-meta">Search measurements unavailable.</p>
      : !result.mature ? <p className="mk-meta">Collecting 28 days of search data through {result.after.end}.</p>
      : <>
        <dl className="mk-counts">
          {([["Before", result.before], ["After", result.after]] as const).map(([name, p]) =>
            <div key={name}><dt>{name} · {p.start} – {p.end}</dt>
              <dd>{p.days === 28 && p.clicks !== null && p.impressions !== null
                ? `${p.clicks} clicks · ${p.impressions} impressions` : `${p.days}/28 page days available`}</dd>
            </div>)}
        </dl>
        <p className="mk-meta">Search Console for this URL around verification. These counts don’t establish leads or revenue.</p>
      </>)}
    <MkLinks>
      <MkLink href={`${ctx.base}/jobs/${encodeURIComponent(latest.jobId)}${ctx.returnScope}`}>Open job</MkLink>
      <MkLink href={latest.url} external>Published page</MkLink>
      {!measure && <MkLink href={viewHref(ctx, "results")}>View results</MkLink>}
    </MkLinks>
  </MkCard>;
}

export function DeliveryView({ ctx, data }: Props) {
  const jobs = data.jobs;
  return (
    <>
      <MkHead small kicker="Delivery · across the business" title="Recent work & schedules"
        lead="Work records aren’t linked to the review’s ideas unless the record says so." />
      <PublishedPage ctx={ctx} data={data} />
      <section aria-labelledby="mk-newsletters">
        <h2 className="mk-label" id="mk-newsletters">Newsletter choices</h2>
        {data.newsletters === null ? <p className="mk-meta">Newsletter decisions couldn’t be checked right now.</p>
          : !data.newsletters.length ? <p className="mk-meta">No newsletter choice is waiting in your feed.</p>
          : data.newsletters.map((decision) => <NewsletterCard key={decision.id} ctx={ctx} decision={decision} />)}
        <p className="mk-small mk-muted">You compare and choose drafts in the feed. Nothing is sent from Marketing. <Link href={feedHref(ctx)}>Open the feed</Link></p>
      </section>
      <section aria-labelledby="mk-jobs">
        <h2 className="mk-label" id="mk-jobs">Work</h2>
        {jobs === null ? <p className="mk-meta" role="status">Work status is unavailable right now.</p>
          : !jobs.length ? <p className="mk-meta">No work recorded yet.</p> : (
            <div className="mk-work">
              {jobs.map((job) => {
                const failed = isFailedWork(job);
                const reason = job.latestReasonCode ? plainJobReason(job.latestReasonCode) : null;
                return (
                  <Link key={job.id} className="mk-work-item" href={jobHref(ctx, job)}>
                    <span className="mk-row-kind">{KIND_LABEL[job.contentKind]}</span>
                    <span className="mk-work-title">{job.subject ?? KIND_LABEL[job.contentKind]}</span>
                    <MkPill tone={failed ? "fail" : job.latestOutcome ? "ok" : "wait"}>
                      {job.latestOutcome ? OUTCOME_LABEL[job.latestOutcome] ?? "Unknown" : "No run yet"}
                    </MkPill>
                    <span className="mk-row-note">
                      Schedule {STATE_LABEL[job.state].toLowerCase()}
                      {job.latestAt ? ` · last run ${day(job.latestAt)}` : ""}
                      {reason ? ` · ${reason}` : ""}
                    </span>
                  </Link>
                );
              })}
            </div>
          )}
        <MkLinks>
          <MkLink href={`${ctx.base}/jobs${ctx.returnScope}`}>All work</MkLink>
          <MkLink href={`${ctx.base}/content${ctx.returnScope}`}>Posts &amp; emails</MkLink>
        </MkLinks>
      </section>
    </>
  );
}

/* ------------------------------------------------------------------ Results */

export function ResultsView({ ctx, data }: Props) {
  const review = reviewOf(data.review);
  const tests = review ? currentItems(review).filter((item) => item.proposal) : [];
  return (
    <>
      <MkHead small kicker="Results · this website" title="What changed after delivery" lead="Results compare the same length of time before and after verified delivery. They don’t prove the work caused the change." />
      <PublishedPage ctx={ctx} data={data} measure />
      {!review ? <NoReview ctx={ctx} data={data} /> : review.outcomes === undefined ? (
        <p className="mk-meta">This review doesn’t include measured results.</p>
      ) : !review.outcomes.length ? (
        <p className="mk-meta">No results have been measured in this review yet.</p>
      ) : review.outcomes.map(({ baseline: { data: base }, observation: { data: { after } }, delivery }, index) => (
        <MkCard key={index} label={METRIC[base.metric]}>
          <MkKicker>Delivery verified <time dateTime={delivery.data.verifiedAt}>{day(delivery.data.verifiedAt)}</time></MkKicker>
          <h3 className="mk-h3">{METRIC[base.metric]} · {base.unit}</h3>
          <dl className="mk-counts">
            {([["Before", base.before], ["After", after]] as const).map(([label, period]) => (
              <div key={label}>
                <dt>{label} · {day(period.start)} – {day(period.end)}</dt>
                <dd className={period.value === null ? "mk-muted" : undefined}>{period.value ?? period.missingReason ?? "Not recorded"}</dd>
              </div>
            ))}
          </dl>
          <p className="mk-small mk-muted">{base.comparisonLimits} Other factors may have affected the result.</p>
        </MkCard>
      ))}
      {tests.length ? (
        <section aria-labelledby="mk-tests">
          <h2 className="mk-label" id="mk-tests">Success tests in this review</h2>
          <div className="mk-rows">
            {tests.map((item) => (
              <Link key={item.id} className="mk-row" href={viewHref(ctx, "opportunities", { item: item.id })}>
                <span className="mk-row-title">{item.proposal!.title}</span>
                <span className="mk-row-note">{item.proposal!.measure}</span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}
      <MkLinks><MkLink href={`${ctx.base}/analytics?siteId=${encodeURIComponent(ctx.siteId)}`}>Analytics</MkLink></MkLinks>
      <p className="mk-small mk-muted">{plural(tests.length, "success test")} attached to current ideas.</p>
    </>
  );
}
