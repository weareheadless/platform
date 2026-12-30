import Link from "next/link";
import { MarketingConversationEntry } from "@/components/marketing-conversation-entry";
import { requireAccess } from "@/lib/auth";
import { KIND_LABEL, OUTCOME_LABEL, STATE_LABEL } from "@/lib/content-job-labels";
import { listContentJobs } from "@/lib/content-jobs";
import { readPlanBoard } from "@/lib/crawlseo";
import { resolveDashboardSiteSelection } from "@/lib/dashboard-site-selection";
import { db } from "@/lib/db";
import { marketingHref, readMarketingQuestions } from "@/lib/marketing-conversation";
import { readMarketingRefs } from "@/lib/marketing-strategy";
import "@/components/operations-workspace.css";

async function readSearchRecommendation(database: Awaited<ReturnType<typeof db>>, customerId: string, siteId: string) {
  const refs = await readMarketingRefs(database, { customerId, siteId });
  if (!refs) return { state: "unconnected" } as const;
  const { board, retiredAt } = await readPlanBoard(refs.siteRef);
  if (retiredAt) return { state: "unconnected" } as const;
  const card = board.thisMonth.find((item) => item.open);
  return card ? { state: "ready", card } as const : { state: "empty" } as const;
}

export default async function MarketingOverview({ params, searchParams }: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<{ siteId?: string | string[] }>;
}) {
  const { customerId } = await params;
  await requireAccess(customerId);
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
  const [search, jobs] = await Promise.all([
    siteId ? readSearchRecommendation(database, customerId, siteId).catch(() => ({ state: "unavailable" } as const)) : null,
    listContentJobs(database, { customerId, limit: 4 }).catch(() => null),
  ]);
  return (
    <div className="ops-workspace marketing-overview">
      <header className="marketing-heading">
        <div><h1>Marketing</h1><p>See what’s worth doing, what needs you, and what’s already underway.</p></div>
        <Link className="marketing-action" href={marketingHref(customerId, siteId)}>Message your team</Link>
      </header>
      {sites.results.length > 0 ? (
        <nav className="ops-filter-tabs" aria-label="Website">
          {sites.results.map((site) => (
            <Link key={site.id} href={marketingHref(customerId, site.id, "overview")}
              aria-current={site.id === siteId ? "page" : undefined}>{site.name}</Link>
          ))}
        </nav>
      ) : null}
      <div className="marketing-priority">
        <section aria-labelledby="marketing-priority">
          <h2 id="marketing-priority">Search recommendations</h2>
          {search?.state === "ready" ? (
            <>
              <p className="marketing-scope">{siteName} · Suggested this month</p>
              <h3>{search.card.title}</h3>
              {search.card.thisMonthWhy ? <p>{search.card.thisMonthWhy}</p> : null}
              {search.card.activeStep?.ownerAction ? <p><strong>Suggested next step:</strong> {search.card.activeStep.ownerAction}</p> : null}
            </>
          ) : <p>{search?.state === "empty" ? "There are no open search recommendations for this month."
            : search?.state === "unavailable" ? "We couldn’t load this website’s search recommendations right now."
              : search?.state === "unconnected" ? "Search recommendations aren’t connected for this website."
                : "Choose a website to see its search recommendations."}</p>}
          <Link href={`${base}/seo${returnScope}`}>Open SEO workspace</Link>
          <p className="marketing-scope">Combined team recommendations aren’t connected yet.</p>
        </section>
        <aside aria-labelledby="marketing-research">
          <h2 id="marketing-research">Research and evidence</h2>
          <p>{search?.state === "ready" && search.card.thisMonthWhy
            ? "The reason shown comes from the search plan. Open SEO for the full plan and supporting details."
            : "Browse findings, sources, and questions in the research library."}</p>
          <Link href={`${base}/updates${returnScope}`}>Browse research</Link>
        </aside>
      </div>
      <MarketingConversationEntry customerId={customerId} siteId={siteId} questions={questions} overview />
      <section className="marketing-work" aria-labelledby="marketing-overview-work">
        <header><div><h2 id="marketing-overview-work">Work & schedules</h2><p>All websites · WAH work</p></div>
          <Link href={`${base}/jobs${returnScope}`}>View work & schedules</Link></header>
        {jobs === null ? <p role="status">Work status is unavailable right now.</p> : !jobs.length ? <p>No work recorded yet.</p> : (
          <ul>{jobs.map((job) => <li key={job.id}>
            <Link href={`${base}/jobs/${encodeURIComponent(job.id)}${returnScope}`}>{job.subject ?? KIND_LABEL[job.contentKind]}</Link>
            <span>{job.latestOutcome ? OUTCOME_LABEL[job.latestOutcome] ?? "Unknown" : STATE_LABEL[job.state]}</span>
          </li>)}</ul>
        )}
      </section>
    </div>
  );
}
