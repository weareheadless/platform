import Link from "next/link";
import { MarketingConversationEntry } from "@/components/marketing-conversation-entry";
import { requireAccess, readMarketingOwner } from "@/lib/auth";
import { KIND_LABEL, OUTCOME_LABEL, STATE_LABEL } from "@/lib/content-job-labels";
import { listContentJobs } from "@/lib/content-jobs";
import { MarketingPriorities } from "@/components/marketing-priorities";
import { MarketingIdeaNote } from "@/components/marketing-idea-note";
import { readPriorities } from "@/lib/marketing-priorities";
import { resolveDashboardSiteSelection } from "@/lib/dashboard-site-selection";
import { db } from "@/lib/db";
import { marketingHref, readMarketingQuestions } from "@/lib/marketing-conversation";
import "@/components/operations-workspace.css";
import "@/components/marketing-briefing.css";

const metrics = { qualifiedVisits: "Qualified visits", qualifiedLeads: "Qualified leads",
  bookings: "Bookings", sales: "Sales", revenue: "Revenue", contribution: "Contribution" };
const date = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { timeZone: "UTC", dateStyle: "medium" });

export default async function MarketingOverview({ params, searchParams }: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<{ siteId?: string | string[] }>;
}) {
  const { customerId } = await params;
  const session = await requireAccess(customerId);
  if (customerId === "all") return <p className="empty">Choose a business to see its marketing.</p>;
  const database = await db();
  const [sites, questions] = await Promise.all([
    database.prepare("SELECT id, name FROM sites WHERE customer_id = ? AND status = 'ready' ORDER BY created_at, id")
      .bind(customerId).all<{ id: string; name: string }>(),
    readMarketingQuestions(database, customerId).catch(() => null),
  ]);
  const selection = resolveDashboardSiteSelection(sites.results.map((site) => site.id), (await searchParams).siteId);
  const siteId = selection.ok ? selection.siteId : null;
  const siteName = sites.results.find((site) => site.id === siteId)?.name;
  const base = `/c/${encodeURIComponent(customerId)}`;
  const returnScope = siteId ? `?marketingSite=${encodeURIComponent(siteId)}` : "";
  const [view, jobs, owner] = await Promise.all([
    siteId ? readPriorities(database, {
      actorId: session.sub,
      canAccess: async id => id === customerId && (await requireAccess(id)).sub === session.sub,
      canDecide: async () => false,
    }, customerId, siteId) : null,
    listContentJobs(database, { customerId, limit: 4, latestRunsFirst: true }).catch(() => null),
    readMarketingOwner(customerId),
  ]);
  const review = typeof view === "object" ? view : null;
  const inbox = marketingHref(customerId, siteId);
  return (
    <div className="ops-workspace marketing-overview">
      <header className="marketing-heading">
        <div><p className="marketing-label">Marketing team</p><h1>{siteName ?? "Your marketing brief"}</h1></div>
        <div className="marketing-controls">
          {sites.results.length > 1 || (!siteId && sites.results.length) ? (
            <details open={!siteId}><summary>{siteId ? "Switch website" : "Choose a website"}</summary>
              <nav aria-label="Website">{sites.results.map(site =>
                <Link key={site.id} href={marketingHref(customerId, site.id, "overview")}
                  aria-current={site.id === siteId ? "page" : undefined}>{site.name}</Link>)}</nav>
            </details>
          ) : null}
          <Link className="marketing-action" href={questions?.length ? "#marketing-inbox" : inbox}>
            {questions?.length ? `View ${questions.length} open question${questions.length === 1 ? "" : "s"}` : "Conversation"} ↗
          </Link>
        </div>
      </header>
      {questions?.length || questions === null ? (
        <div id="marketing-inbox">
          <MarketingConversationEntry customerId={customerId} siteId={siteId} questions={questions} overview />
          <p>{owner ? "Answering gives the team context. Work still needs separate approval." : "A business administrator can respond."}</p>
        </div>
      ) : null}
      <MarketingPriorities view={view} customerId={customerId} siteId={siteId} questions={questions}
        note={owner && siteId && siteName ? title => <MarketingIdeaNote customerId={customerId} siteId={siteId} website={siteName} title={title} /> : undefined} />
      <section className="marketing-work" aria-labelledby="marketing-results">
        <p className="marketing-label">This website</p>
        <h2 id="marketing-results">What changed after delivery?</h2>
        {!review?.outcomes?.length ? <p>{review ? "No measured results yet. Once delivery is verified, we can compare the same length of time before and after." : "Choose a website with a connected review to see measured results."}</p> :
          review.outcomes.map(({ baseline: { data }, observation: { data: { after } }, delivery }, index) => (
            <div key={index} className="marketing-measure">
              <h3>{metrics[data.metric]} · {data.unit}</h3>
              <p>Delivery verified {date(delivery.data.verifiedAt)}. Other factors may have affected the result.</p>
              <dl>{[data.before, after].map((period, i) => (
                <div key={i}><dt>{i ? "After" : "Before"} · {date(period.start)} – {date(period.end)}</dt>
                  <dd>{period.value ?? period.missingReason ?? "Unavailable"}</dd></div>
              ))}</dl>
              <p>{data.comparisonLimits}</p>
            </div>
          ))}
      </section>
      <section className="marketing-work" aria-labelledby="marketing-overview-work">
        <p className="marketing-label">Across the business</p>
        <header><h2 id="marketing-overview-work">Recent work & schedules</h2>
          <Link href={`${base}/jobs${returnScope}`}>View all work →</Link></header>
        {jobs === null ? <p role="status">Work status is unavailable right now.</p> : !jobs.length ? <p>No work recorded yet.</p> : (
          <ul>{jobs.map((job) => <li key={job.id}>
            <Link href={`${base}/jobs/${encodeURIComponent(job.id)}${returnScope}`}>{job.subject ?? KIND_LABEL[job.contentKind]}</Link>
            <span>{job.latestOutcome && job.latestAt ? `Last run · ${date(job.latestAt)} · ${OUTCOME_LABEL[job.latestOutcome] ?? "Unknown"}` : STATE_LABEL[job.state]}</span>
          </li>)}</ul>
        )}
      </section>
      <nav className="marketing-library" aria-label="Explore marketing work">
        <Link href={`${base}/updates${returnScope}`}>Research →<span>Inspect findings and their sources.</span></Link>
        <Link href={`${base}/seo${returnScope}`}>Search visibility →<span>Check how people find your pages.</span></Link>
        <Link href={`${base}/content${returnScope}`}>Posts & emails →<span>Review content across the business.</span></Link>
      </nav>
    </div>
  );
}
