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
import { readCrawlseoRefs, crawlseoSiteRef } from "@/lib/crawlseo-refs";
import { listResearchFindings } from "@/lib/research";
import { listOpportunities } from "@/lib/crawlseo";
import { readProfile } from "@/lib/profile";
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
  const reviewed = review?.status === "reviewed" || review?.status === "pending";
  // These are independent records. A project opportunity never stands in for a site strategy.
  const refs = siteId && !reviewed ? await readCrawlseoRefs(database, customerId).catch(() => null) : null;
  const siteRef = siteId && refs?.site(siteId) === crawlseoSiteRef(customerId, siteId) ? refs.site(siteId) : null;
  const [research, search, profile] = await Promise.all([
    siteRef ? listResearchFindings(siteRef, { market: true, limit: 2 }).catch(() => null) : null,
    refs?.project ? listOpportunities(refs.project, { open: true, limit: 2 }).catch(() => null) : null,
    siteId && !reviewed ? readProfile(database, customerId).catch(() => null) : null,
  ]);
  const inbox = marketingHref(customerId, siteId);
  return (
    <div className="ops-workspace marketing-overview">
      <header className="marketing-heading" id="brief">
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
      {siteId ? <nav className="agency-nav" aria-label="Marketing brief">
        <a href="#brief">Briefing</a><a href="#strategy">Strategy</a>
        <a href="#investigations">Investigations</a><a href="#opportunities">Opportunities</a>
        <a href="#marketing-overview-work">Delivery</a><a href={reviewed ? "#success-tests" : "#marketing-results"}>Results</a>
      </nav> : null}
      {questions?.length || questions === null ? (
        <div id="marketing-inbox">
          <MarketingConversationEntry customerId={customerId} siteId={siteId} questions={questions} overview />
          <p>{owner ? "Answering gives the team context. Work still needs separate approval." : "A business administrator can respond."}</p>
        </div>
      ) : null}
      <div id="strategy" className={reviewed ? undefined : "agency-goal"}>
      {!reviewed && siteId ? <>
        <p className="marketing-label">Strategy · Business context</p>
        <h2>{profile?.brandscript ? "Your accepted customer story" : "Your business goals"}</h2>
        {profile?.brandscript && <p>{profile.brandscript.oneLiner}</p>}
        {profile?.goals.length ? <ul>{profile.goals.map((goal, i) => <li key={i}>{goal}</li>)}</ul> : null}
        <Link href={`${base}/settings${returnScope}`}>Review business profile →</Link>
      </> : null}
      <MarketingPriorities view={view} customerId={customerId} siteId={siteId} questions={questions}
        note={owner && siteId && siteName ? title => <MarketingIdeaNote customerId={customerId} siteId={siteId} website={siteName} title={title} /> : undefined} />
      {!reviewed && siteId ? <a href="#marketing-overview-work">Check recent work and schedules ↓</a> : null}
      </div>
      {!reviewed && siteId ? <>
        <section className="marketing-work" id="investigations">
          <p className="marketing-label">Investigations · This website</p>
          <header><h2>Market research</h2><Link href={`${base}/updates${returnScope}`}>Business research →</Link></header>
          {!research || research.failed || research.notConfigured ? <p>Website research is unavailable.</p> : <>
            <p>Showing {research.items.length} of {research.total} records. These findings are separate from a strategy review.</p>
            <div className="agency-grid">{research.items.map(f => <div key={f.id} className="agency-card">
              <small>{f.lens ?? "Research"} · {f.runCompletedAt || f.createdAt ? date((f.runCompletedAt || f.createdAt)!) : "Date unavailable"}</small>
              <h3>{f.theme}</h3>{f.summary !== f.theme && <p>{f.summary}</p>}
              {f.implication && <p><strong>Why it matters</strong> · {f.implication}</p>}
              <details><summary>Sources ({f.sources.length})</summary>
                {f.sources.map((source, index) => <p key={index}>{/^https?:\/\//i.test(source.url) ?
                  <a href={source.url} target="_blank" rel="noreferrer">{source.title || source.url} ↗</a> : source.title || "Source unavailable"}</p>)}
              </details>
              {f.opportunityId && <Link href={`${base}/opportunities/${encodeURIComponent(f.opportunityId)}`}>Trace linked opportunity →</Link>}
            </div>)}</div>
          </>}
        </section>
        <section className="marketing-work" id="opportunities">
          <p className="marketing-label">Opportunities · Across the business</p>
          <header><h2>Open search opportunities</h2><Link href={`${base}/seo${returnScope}`}>Search board →</Link></header>
          {!Array.isArray(search?.items) ? <p>Search opportunities are unavailable.</p> : <>
            <p>Showing {search.items.length} of {search.total} open records in board order. The director hasn’t ranked these here.</p>
            <div className="agency-grid">{search.items.map(row => <div key={row.id} className="agency-card">
              <small>{row.evidenceClass ?? "Search"} · {row.decisionReady ? "Ready for review" : "Open"}</small>
              <h3>{row.title}</h3>{row.summary && <p>{row.summary}</p>}
              {row.successMeasure && <p><strong>Success test</strong> · {row.successMeasure}</p>}
              <Link href={`${base}/opportunities/${encodeURIComponent(row.id)}`}>Inspect the evidence →</Link>
            </div>)}</div>
          </>}
        </section>
      </> : null}
      <section className="marketing-work" id="marketing-results" aria-labelledby="results-heading">
        <p className="marketing-label">This website</p>
        <h2 id="results-heading">What changed after delivery?</h2>
        <div className="agency-grid">
        {!review?.outcomes?.length ? <div className="agency-card"><h3>Commercial impact unavailable</h3><p>{review ? "No measured results yet. Once delivery is verified, we can compare the same length of time before and after." : "A connected review and verified delivery are needed to measure impact."}</p>
          <Link href={`${base}/analytics${returnScope}`}>Open Analytics →</Link></div> :
          review.outcomes.map(({ baseline: { data }, observation: { data: { after } }, delivery }, index) => (
            <div key={index} className="marketing-measure agency-card">
              <h3>{metrics[data.metric]} · {data.unit}</h3>
              <p>Delivery verified {date(delivery.data.verifiedAt)}. Other factors may have affected the result.</p>
              <dl>{[data.before, after].map((period, i) => (
                <div key={i}><dt>{i ? "After" : "Before"} · {date(period.start)} – {date(period.end)}</dt>
                  <dd>{period.value ?? period.missingReason ?? "Unavailable"}</dd></div>
              ))}</dl>
              <p>{data.comparisonLimits}</p>
            </div>
          ))}
        </div>
      </section>
      <section className="marketing-work" aria-labelledby="marketing-overview-work">
        <p className="marketing-label">Across the business</p>
        <header><h2 id="marketing-overview-work">Recent work & schedules</h2>
          <Link href={`${base}/jobs${returnScope}`}>View all work →</Link></header>
        {jobs === null ? <p role="status">Work status is unavailable right now.</p> : !jobs.length ? <p>No work recorded yet.</p> : (
          <ul className="agency-grid">{jobs.map((job) => <li className="agency-card" key={job.id}>
            <Link href={`${base}/jobs/${encodeURIComponent(job.id)}${returnScope}`}>{job.subject ?? KIND_LABEL[job.contentKind]}</Link>
            <span>Schedule · {STATE_LABEL[job.state]}</span>
            {job.latestOutcome && job.latestAt ? <span>Last run · {date(job.latestAt)} · {OUTCOME_LABEL[job.latestOutcome] ?? "Unknown"}</span> : null}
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
