import Link from "next/link";
import { marketingQuestionHref, type readMarketingQuestions } from "@/lib/marketing-conversation";
import type { readPriorities } from "@/lib/marketing-priorities";

const roles: Record<string, string> = {
  competition: "Competitor research", market: "Market research", analytics: "Analytics",
  search: "Search & AI visibility", website: "Website experience", brand: "Brand & messaging",
  copywriting: "Copywriting", social: "Social media",
};
const label = (role: string) => Object.hasOwn(roles, role) ? roles[role] : "Research";

function sourceKinds(sources: string[]) {
  const kinds = new Set(sources.map(source => {
    const kind = source.split(":", 1)[0];
    if (kind === "pages") return "Site pages";
    if (kind === "competition") return "Search results";
    if (kind === "search") return "Search data";
    if (kind === "findings") return "Research synthesis";
    if (kind === "analytics") return "Analytics";
    return "Reviewed evidence";
  }));
  return [...kinds];
}

function EvidenceMark() {
  return <svg className="briefing-mark" viewBox="0 0 44 44" aria-hidden="true">
    <path d="M22 3v11m0 16v11M3 22h11m16 0h11" />
    <circle cx="22" cy="22" r="8" />
    <circle className="briefing-mark-core" cx="22" cy="22" r="2.5" />
  </svg>;
}

function EvidenceSources({ sources }: { sources: string[] }) {
  const kinds = sourceKinds(sources);
  return <p className="briefing-sources"><span>Evidence</span> {kinds.join(" · ")} <span className="briefing-source-count">({sources.length} {sources.length === 1 ? "reference" : "references"})</span></p>;
}

export function MarketingPriorities({ view, customerId, siteId, questions, note }: {
  note?: (title: string) => React.ReactNode;
  view: Awaited<ReturnType<typeof readPriorities>> | null;
  customerId: string;
  siteId: string | null;
  questions: Awaited<ReturnType<typeof readMarketingQuestions>> | null;
}) {
  if (!siteId || !view) return <p className="briefing-empty">Choose a website to see the team’s recommendations.</p>;
  if (view === "unavailable") return <p className="briefing-empty" role="status">We couldn’t load the team’s review. Please try again later.</p>;
  if (view === "unconnected") return <p className="briefing-empty">No team review is connected to this website yet. There’s nothing to approve here.</p>;
  if (view.status === "failed") return <p className="briefing-empty">The review didn’t finish. There’s no new decision for you here.</p>;
  if (view.status === "running") return <p className="briefing-empty">The team is reviewing this website. No decision is needed yet.</p>;
  if (view.status === "unreviewed") return <p className="briefing-empty">The team hasn’t reviewed this website yet.</p>;

  const briefing = view;
  // The transport schema checks plan and cycle for proposals and holds.
  const currentItems = briefing.items.filter(item => item.status === "accepted" || item.status === "hold" ||
    Boolean(item.proposal?.ownerRole && item.proposal.observation));
  const strategy = briefing.strategy;
  const investigations = briefing.investigations ?? [];

  return <section className="briefing" aria-labelledby="marketing-priority">
    <div className="briefing-thread" aria-hidden="true"><span /></div>
    {strategy ? <header className="briefing-strategy">
      <div className="briefing-opening">
        <EvidenceMark />
        <div>
          <p className="briefing-kicker">Our strategy · Evidence through <time dateTime={strategy.cutoff}>{strategy.cutoff.slice(0, 10)}</time></p>
          <h2 id="marketing-priority">{strategy.objective}</h2>
          <p className="briefing-rationale">{strategy.rationale}</p>
          {questions?.length === 0 && currentItems.some(item => item.proposal) ?
            <p className="briefing-next">No reply is due. Review your part in each idea before deciding whether to proceed. Nothing starts from this page.</p> : null}
        </div>
        {currentItems.length ? <nav className="briefing-index" aria-label="Jump to a decision">
          <p className="briefing-kicker">In this review</p>
          {currentItems.map((item, index) => <a key={item.id} href={`#decision-${index + 1}`}>
            <span>{String(index + 1).padStart(2, "0")}</span>
            {item.proposal?.title ?? (item.status === "accepted" ? "Accepted plan" : `Why idea ${index + 1} is on hold`)}
            <span aria-hidden="true">↓</span>
          </a>)}
          <a href="#marketing-results">Check results <span aria-hidden="true">↓</span></a>
        </nav> : null}
      </div>
      <div className="briefing-strategy-grid">
        <div className="briefing-strategy-cell briefing-audience">
          <span className="briefing-label">Who this is for</span>
          <p>{strategy.audience}</p>
        </div>
        <div className="briefing-strategy-cell">
          <span className="briefing-label">The offer</span>
          <p>{strategy.offer}</p>
        </div>
        <div className="briefing-strategy-cell">
          <span className="briefing-label">Where to meet them</span>
          <ul className="briefing-channel-list">{strategy.channels.map(channel => <li key={channel}>{channel}</li>)}</ul>
        </div>
        <div className="briefing-strategy-cell">
          <span className="briefing-label">What stays in place</span>
          <p>{strategy.continuity}</p>
        </div>
      </div>
      <a href="#investigations">Inspect the team’s research ↓</a>
    </header> : <h2 id="marketing-priority" className="briefing-fallback-title">The team’s recommendations</h2>}

    <section id="investigations" className="briefing-investigation briefing-reports" aria-labelledby="briefing-investigation-title">
      <h3 id="briefing-investigation-title">{investigations.length ? `Explore the team’s research · ${investigations.length} ${investigations.length === 1 ? "specialist" : "specialists"}` : "No specialist reports attached"}</h3>
      <div className="agency-grid">
        {investigations.map((investigation, roleIndex) => <div className="agency-card" key={investigation.role}>
          <small>{investigation.findings.length} {investigation.findings.length === 1 ? "finding" : "findings"} · {new Set(investigation.findings.flatMap(f => f.sources)).size} distinct references</small>
          <h4>{label(investigation.role)}</h4>
          <p className="agency-excerpt">{investigation.findings[0]?.observation ?? "No findings recorded"}</p>
          {investigation.findings.length ? <details>
          <summary>Findings, evidence &amp; limits</summary>
          {investigation.findings.map((finding, findingIndex) => <div id={`finding-${roleIndex}-${findingIndex}`} className="briefing-finding" key={findingIndex}>
          <div className="briefing-finding-role">Finding {findingIndex + 1}</div>
          <div className="briefing-finding-copy">
            <p className="briefing-observation">{finding.observation}</p>
            <p><strong>Why it matters</strong>{finding.implication}</p>
            <details className="briefing-caveat">
              <summary>What remains uncertain</summary>
              <p>{finding.uncertainty}</p>
            </details>
            <EvidenceSources sources={finding.sources} />
          </div>
        </div>)}</details> : null}</div>)}
      </div>
    </section>

    <section id="opportunities" className="briefing-actions" aria-labelledby="briefing-actions-title">
      <div className="briefing-section-heading">
        <span className="briefing-section-pin" aria-hidden="true" />
        <div>
          <p className="briefing-kicker">The next move</p>
          <h3 id="briefing-actions-title">{currentItems.length ? "What we recommend" : "No new recommendation is ready"}</h3>
        </div>
      </div>
      {currentItems.length ? <div className="briefing-action-list">{currentItems.map((item, index) => {
        const action = item.proposal;
        const open = briefing.questions.filter(q => item.dependsOn.includes(q.fact) &&
          q.requests.some(r => r.opportunity === item.id && r.opportunityRevision === item.revision));
        const sent = questions?.filter(m => (!m.site_id || m.site_id === siteId) && open.some(q =>
          q.question === m.id && q.revision === m.question_revision && q.fact === m.question_fact_id &&
          q.baseRevision === m.question_base_revision)) ?? [];
        const title = action?.title ?? (item.status === "hold" ? `Idea ${index + 1} · Why we’re waiting` : "Plan accepted");
        return <article id={`decision-${index + 1}`} className="briefing-action" key={item.id}>
          <div className="briefing-action-rail"><span aria-hidden="true">{String(index + 1).padStart(2, "0")}</span></div>
          <div className="briefing-action-main">
            <div className="briefing-action-top">
              <h4>{title}</h4>
              <span className={`briefing-status briefing-status-${item.status}`}>{item.status === "conditional" ? (sent.length ? "Question open" : "Needs verification") : item.status === "proposed" ? "Proposed" : item.status === "accepted" ? "Accepted" : "On hold"}</span>
            </div>
            {item.objective && item.objective !== strategy?.objective ? <p className="briefing-item-objective"><span className="briefing-label">Goal</span>{item.objective}</p> : null}
            {item.cutoff && item.cutoff !== strategy?.cutoff ? <p className="briefing-item-date">Evidence through {item.cutoff.slice(0, 10)}</p> : null}
            {action ? <>
              <p className="briefing-observation">{action.observation}</p>
              <p><strong>Why this move</strong>{action.case}</p>
              <div className="briefing-proposed-change">
                <span className="briefing-label">What the team would do</span>
                <p>{action.change}</p>
              </div>
              <div className="briefing-owner">
                <span className="briefing-owner-icon" aria-hidden="true">↳</span>
                <p><strong>Your part</strong>{action.ownerRole}</p>
              </div>
              <div className="briefing-measure">
                <span className="briefing-label">How we’ll know</span>
                <p>{action.measure}</p>
              </div>
              {item.contributors?.length ? <div className="briefing-contributors">
                <p>Who reviewed the same evidence?</p>
                {item.contributors.map(role => {
                  const group = investigations.findIndex(report => report.role === role);
                  const finding = investigations[group]?.findings.findIndex(f =>
                    f.sources.some(source => source !== "context" && action.sources.includes(source))) ?? -1;
                  return item.cycle && item.cycle === briefing.investigationCycle && finding >= 0
                    ? <a key={role} href={`#finding-${group}-${finding}`}>{label(role)} ↗</a>
                    : <span key={role}>{label(role)}</span>;
                })}
              </div> : null}
              <details className="briefing-caveat">
                <summary>What could change this recommendation</summary>
                <p>{action.uncertainty}</p>
                <p>{item.reasoning}</p>
              </details>
              <EvidenceSources sources={action.sources} />
              {sent.length ? <div className="briefing-question">
                <p className="briefing-question-intro">{note ? "Open the question to reply. Your answer won’t approve work." : "A business administrator can answer this question."}</p>
                {sent.map(message => <p key={message.id}><Link href={marketingQuestionHref(customerId, siteId, message.id)}>{message.body}<span aria-hidden="true"> ↗</span></Link></p>)}
              </div> : <p className="briefing-no-question">{questions === null ? "We couldn’t check whether a reply is due." : "No reply is due for this idea."} Any work still needs separate approval.</p>}
              {note?.(action.title)}
            </> : <>
              <p>{item.reasoning}</p>
              {item.status === "accepted" ? <p><a href="#marketing-overview-work">Check recent work &amp; schedules</a> for progress. Publication still needs separate approval.</p> : null}
            </>}
          </div>
        </article>;
      })}</div> : <p className="briefing-no-recommendations">There is no complete next step to act on in this review.</p>}
      {briefing.items.some(item => item.status === "stale" || item.status === "unreviewed" || item.status === "pending" ||
        ((item.status === "proposed" || item.status === "conditional") && !currentItems.includes(item)))
        ? <p className="briefing-stale-note">An earlier suggestion needs a fresh review. No action is needed from you.</p> : null}
    </section>

    <section id="success-tests" aria-label="Results and success tests">
    {strategy ? <footer className="briefing-measurement">
      <div className="briefing-section-pin" aria-hidden="true" />
      <div className="briefing-measurement-copy">
        <h3>How we’ll judge the strategy</h3>
        <p>{strategy.measure}</p>
        <p className="briefing-window">Review window: {strategy.window}</p>
        <a href="#marketing-results">View measured results ↓</a>
      </div>
    </footer> : null}
    <div className="agency-grid">{currentItems.map((item, index) => item.proposal ?
      <div className="agency-card" key={item.id}>
        <small>Success test · Proposed work</small>
        <h4>{item.proposal.title}</h4><p>{item.proposal.measure}</p>
        <details><summary>What could change the plan</summary><p>{item.proposal.uncertainty}</p></details>
        <a href={`#decision-${index + 1}`}>Trace the proposal ↑</a>
      </div> : null)}</div>
    </section>

  </section>;
}
