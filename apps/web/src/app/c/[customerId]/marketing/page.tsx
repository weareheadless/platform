import Link from "next/link";
import { MarketingConversationEntry } from "@/components/marketing-conversation-entry";
import { requireAccess } from "@/lib/auth";
import { resolveDashboardSiteSelection } from "@/lib/dashboard-site-selection";
import { db } from "@/lib/db";
import { marketingHref, readMarketingQuestions } from "@/lib/marketing-conversation";
import "@/components/operations-workspace.css";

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
  const base = `/c/${encodeURIComponent(customerId)}`;
  return (
    <div className="ops-workspace">
      <header className="head"><h1>Marketing overview</h1></header>
      {sites.results.length > 0 ? (
        <nav className="ops-filter-tabs" aria-label="Website">
          {sites.results.map((site) => (
            <Link key={site.id} href={marketingHref(customerId, site.id, "overview")}
              aria-current={site.id === siteId ? "page" : undefined}>{site.name}</Link>
          ))}
        </nav>
      ) : null}
      <MarketingConversationEntry customerId={customerId} siteId={siteId} questions={questions} />
      <section className="block" aria-labelledby="marketing-overview-work">
        <header className="block-head"><h2 id="marketing-overview-work">Work and schedules</h2></header>
        <p>Team recommendations and history aren’t available here yet.</p>
        <ul>
          <li><Link href={`${base}/seo`}>SEO plan</Link></li>
          <li><Link href={`${base}/jobs`}>Jobs for all websites</Link></li>
        </ul>
      </section>
    </div>
  );
}
