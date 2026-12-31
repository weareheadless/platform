import Link from "next/link";
import { MarketingBrief } from "@/components/marketing/MarketingBrief";
import { MkTabs, type MarketingContext } from "@/components/marketing/MarketingParts";
import { DeliveryView, InvestigationsView, OpportunitiesView, ResultsView, StrategyView } from "@/components/marketing/MarketingViews";
import { MarketingIdeaNote } from "@/components/marketing-idea-note";
import { requireAccess, readMarketingOwner } from "@/lib/auth";
import { resolveDashboardSiteSelection } from "@/lib/dashboard-site-selection";
import { db } from "@/lib/db";
import { marketingHref, readMarketingQuestions } from "@/lib/marketing-conversation";
import { loadMarketingWorkspace } from "@/lib/marketing-load";
import { marketingViewHref, readMarketingLocation } from "@/lib/marketing-projection";
import "@/components/marketing/marketing.css";

export default async function MarketingWorkspace({ params, searchParams }: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { customerId } = await params;
  const session = await requireAccess(customerId);
  if (customerId === "all") return <p className="empty">Choose a business to see its marketing.</p>;
  const query = await searchParams;
  const { view, role, item } = readMarketingLocation(query);
  const database = await db();
  const [sites, questions, owner] = await Promise.all([
    database.prepare("SELECT id, name FROM sites WHERE customer_id = ? AND status = 'ready' ORDER BY created_at, id")
      .bind(customerId).all<{ id: string; name: string }>(),
    readMarketingQuestions(database, customerId).catch(() => null),
    readMarketingOwner(customerId),
  ]);
  const selection = resolveDashboardSiteSelection(sites.results.map((site) => site.id), query.siteId);
  const siteId = selection.ok ? selection.siteId : null;
  const siteName = sites.results.find((site) => site.id === siteId)?.name ?? null;
  const switcher = sites.results.length > 1 || (!siteId && sites.results.length) ? (
    <details className="mk-switch" open={!siteId}>
      <summary>{siteId ? "Switch website" : "Choose a website"}</summary>
      <nav aria-label="Website">
        {sites.results.map((site) => (
          <Link key={site.id} href={marketingViewHref(customerId, site.id, view)} aria-current={site.id === siteId ? "page" : undefined}>{site.name}</Link>
        ))}
      </nav>
    </details>
  ) : null;
  if (!siteId) {
    return (
      <div className="mk">
        <header className="mk-site"><h1>Marketing</h1>{switcher}</header>
        <p className="mk-meta">{sites.results.length ? "Choose a website to see its marketing." : "There is no ready website for this business yet."}</p>
      </div>
    );
  }
  const viewer = {
    actorId: session.sub,
    canAccess: async (id: string) => id === customerId && (await requireAccess(id)).sub === session.sub,
    canDecide: async () => false,
  };
  const data = await loadMarketingWorkspace(database, viewer, customerId, siteId, view);
  const ctx: MarketingContext = {
    customerId, siteId, siteName,
    base: `/c/${encodeURIComponent(customerId)}`,
    returnScope: `?marketingSite=${encodeURIComponent(siteId)}`,
    questions,
    owner: Boolean(owner),
    note: owner && siteName ? (title) => <MarketingIdeaNote customerId={customerId} siteId={siteId} website={siteName} title={title} /> : undefined,
  };
  return (
    <div className="mk">
      <header className="mk-site">
        <h1>{siteName ?? "Marketing"}</h1>
        <Link className="mk-link" href={marketingHref(customerId, siteId)}>
          {questions?.length ? `View ${questions.length} open question${questions.length === 1 ? "" : "s"}` : "Conversation"} <span aria-hidden="true">↗</span>
        </Link>
        {switcher}
      </header>
      <MkTabs ctx={ctx} active={view} />
      {view === "strategy" ? <StrategyView ctx={ctx} data={data} />
        : view === "investigations" ? <InvestigationsView ctx={ctx} data={data} role={role} />
        : view === "opportunities" ? <OpportunitiesView ctx={ctx} data={data} item={item} />
        : view === "delivery" ? <DeliveryView ctx={ctx} data={data} />
        : view === "results" ? <ResultsView ctx={ctx} data={data} />
        : <MarketingBrief ctx={ctx} data={data} />}
    </div>
  );
}
