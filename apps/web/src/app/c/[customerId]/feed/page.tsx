import Link from "next/link";
import { notFound } from "next/navigation";

import { Icon } from "@/components/icon";
import { CustomerDirectory } from "@/components/customer-directory";
import { renderLiveToday } from "@/components/owner-today";
import { SiteChoice } from "@/components/site-choice";
import { YourSite } from "@/components/your-site";
import { requireAccess } from "@/lib/auth";
import { resolveDashboardSiteSelection } from "@/lib/dashboard-site-selection";
import { db } from "@/lib/db";
import { listSitesForSwitcher, readDesigns, readSiteForCustomer } from "@/lib/sites";
import { readAttention, readCustomers } from "@/lib/views";

/**
 * The account's Today. It shows the selected site (or the account's only site), or offers to
 * make the first site. For the operator's all-customers scope it is the
 * "what is on fire" feed — the runs that failed or stalled, live output that isn't live,
 * unmapped work — which no owner screen shows.
 */
export default async function FeedPage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { customerId } = await params;
  const session = await requireAccess(customerId);
  const database = await db();

  if (customerId === "all") {
    const [attention, customers] = await Promise.all([readAttention(database, null), readCustomers(database)]);
    return (
      <>
        <header className="head">
          <h1>Needs us</h1>
          <p className="meta">{attention.length} flagged · All customers</p>
        </header>

        {attention.length ? (
          <ol className="attention">
            {attention.map((item, index) => (
              <li key={`${item.kind}-${index}`} data-tone={item.tone}>
                <Link href={item.href}>
                  <span className="attention-kind">{item.kind}</span>
                  <span className="attention-text">{item.text}</span>
                </Link>
              </li>
            ))}
          </ol>
        ) : (
          <div className="calm">
            <Icon name="check" size={28} />
            <p>No exceptions in the collected records.</p>
          </div>
        )}

        {customers.length ? (
          <section className="block">
            <header className="block-head">
              <h2>Customers</h2>
              <p>Runs / 30 days · failed, stalled or unknown / 14 days</p>
            </header>
            <CustomerDirectory customers={customers} />
          </section>
        ) : null}
      </>
    );
  }

  const query = await searchParams;
  // Today offers the same sites as the switcher, including sites still being made.
  const sites = await listSitesForSwitcher(database, customerId);
  const selection = resolveDashboardSiteSelection(sites.map((site) => site.id), query.siteId);
  if (!selection.ok) {
    if (!sites.length) notFound();
    return <SiteChoice customerId={customerId} sites={sites} section="feed" />;
  }

  const site = selection.siteId === null ? null : await readSiteForCustomer(database, customerId, selection.siteId);
  if (selection.siteId !== null && !site) notFound();
  if (site?.status === "ready") {
    const todayQuery = Object.fromEntries(Object.entries(query).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ));
    return renderLiveToday({ database, session, customerId, site, query: todayQuery });
  }

  const customer = await database.prepare("SELECT name FROM customers WHERE id = ?1 AND status != 'retired'").bind(customerId).first<{ name: string }>();
  if (!customer) notFound();
  return <YourSite customerId={customerId} customerName={customer.name} site={site} designs={await readDesigns().catch(() => ({}))} />;
}
