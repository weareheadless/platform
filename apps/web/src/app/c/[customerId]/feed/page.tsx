import Link from "next/link";
import { notFound } from "next/navigation";

import { Icon } from "@/components/icon";
import { CustomerDirectory } from "@/components/customer-directory";
import { renderLiveToday } from "@/components/owner-today";
import { YourSite } from "@/components/your-site";
import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { readDesigns, readSite, readSiteForCustomer } from "@/lib/sites";
import { readAttention, readCustomers } from "@/lib/views";

/**
 * The account's Today. It shows the site named by `?siteId=` when that site is this account's,
 * otherwise the newest one, or offers to make the first site. For the operator it is the
 * "what is on fire" feed — the runs that failed or stalled, live output that isn't live,
 * unmapped work — which no owner screen shows.
 */
export default async function FeedPage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { customerId } = await params;
  const session = await requireAccess(customerId);
  const query = await searchParams;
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

  // A site id from another account is not an error to show: it is ignored, like a missing one.
  const named = query.siteId ? await readSiteForCustomer(database, customerId, query.siteId) : null;
  const site = named ?? (await readSite(database, customerId));
  if (site?.status === "ready") return renderLiveToday({ database, session, customerId, site, query });

  const customer = await database.prepare("SELECT name FROM customers WHERE id = ?1").bind(customerId).first<{ name: string }>();
  if (!customer) notFound();
  return <YourSite customerId={customerId} customerName={customer.name} site={site} designs={await readDesigns().catch(() => ({}))} />;
}
