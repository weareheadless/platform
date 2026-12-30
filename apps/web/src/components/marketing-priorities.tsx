import Link from "next/link";
import { marketingHref, marketingQuestionHref, type readMarketingQuestions } from "@/lib/marketing-conversation";
import type { readPriorities } from "@/lib/marketing-priorities";

export function MarketingPriorities({ view, customerId, siteId, questions }: {
  view: Awaited<ReturnType<typeof readPriorities>> | null;
  customerId: string;
  siteId: string | null;
  questions: Awaited<ReturnType<typeof readMarketingQuestions>> | null;
}) {
  if (!siteId || !view) return <p>Choose a website to see the team’s recommendations.</p>;
  if (view === "unavailable") return <p role="status">We couldn’t load the team’s review. Please try again later.</p>;
  if (view === "unconnected") return <p>No team review is connected to this website yet. There’s nothing to approve here.</p>;
  if (view.status === "failed") return <p>The review didn’t finish. There’s no new decision for you here.</p>;
  if (view.status === "running") return <p>The team is reviewing this website. No decision is needed yet.</p>;
  if (view.status === "unreviewed") return <p>The team hasn’t reviewed this website yet.</p>;
  if (!view.items.length) return <p>The team has no new recommendations from this review.</p>;
  return <>{view.items.map((item, index) => {
    const action = item.proposal;
    const open = view.questions.filter(q => item.dependsOn.includes(q.fact) &&
      q.requests.some(r => r.opportunity === item.id && r.opportunityRevision === item.revision));
    const sent = questions?.filter(m => (!m.site_id || m.site_id === siteId) && open.some(q =>
      q.question === m.id && q.revision === m.question_revision && q.fact === m.question_fact_id &&
      q.baseRevision === m.question_base_revision)) ?? [];
    if (item.status === "pending") return <p key={item.id}>The team needs to review new information before recommending a next step.</p>;
    if (item.status === "accepted") return <p key={item.id}>Plan accepted. Check Work &amp; schedules for progress. Publication still needs separate approval.</p>;
    if (item.status === "stale" || item.status === "unreviewed" || (action && (!action.observation || !action.ownerRole)))
      return <p key={item.id}>This idea needs a fresh review. No action is needed from you.</p>;
    return <article key={item.id}>
      <h3>{action?.title ?? `Idea ${index + 1} · Why we recommend waiting`}</h3>
      <p className="marketing-scope">{item.status === "conditional" ? "Needs more information" : action ? "Proposed" : "On hold"} · Evidence through {item.cutoff?.slice(0, 10)}</p>
      {action ? <>
        <p><strong>What we saw:</strong> {action.observation}</p>
        <p><strong>Why it matters:</strong> {action.case}</p>
        <p><strong>What the team would do:</strong> {action.change}</p>
        <p><strong>How we’d judge success:</strong> {action.measure}</p>
        <p><strong>What’s uncertain:</strong> {action.uncertainty}</p>
        <p className="marketing-owner-role"><strong>Your part:</strong> {action.ownerRole}</p>
      </> : <p>{item.reasoning}</p>}
      {sent.length ? <>
        <p>We need your input. Answering doesn’t approve any work.</p>
        {sent.map(m => <p key={m.id}><Link href={marketingQuestionHref(customerId, siteId, m.id)}>{m.body}</Link></p>)}
      </> : action ?
        <p>{questions === null ? "We couldn’t check for questions." : "No reply is due for this idea."} Work requires separate approval.</p>
        : <p>There’s nothing to approve here.</p>}
      {action ? <details>
        <summary>How this fits the wider plan</summary>
        <p><strong>Goal:</strong> {item.objective}</p>
      </details> : null}
    </article>;
  })}
    {view.items.some(item => item.proposal?.ownerRole && item.proposal.observation) ? (
      <p>To leave a note, <Link href={marketingHref(customerId, siteId)}>open the conversation</Link>, select this website under “About” and include the idea’s title. Notes are saved. Team replies aren’t connected yet.</p>
    ) : null}
  </>;
}
