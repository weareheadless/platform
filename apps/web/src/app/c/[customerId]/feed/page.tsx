import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { Icon } from "@/components/icon";
import { YourSite } from "@/components/your-site";
import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { readDesigns, readSite } from "@/lib/sites";
import { readAttention, readCustomers } from "@/lib/views";

/**
 * The account's feed. A customer's real feed lives on their site; this resolves the newest
 * site and sends them there, or offers to make the first one. For the operator it is the
 * "what is on fire" feed — the runs that failed or stalled, live output that isn't live,
 * unmapped work — which no owner screen shows.
 */
export default async function FeedPage({ params }: { params: Promise<{ customerId: string }> }) {
  const { customerId } = await params;
  await requireAccess(customerId);
  const database = await db();

  if (customerId === "all") {
    const [attention, customers] = await Promise.all([readAttention(database, null), readCustomers(database)]);
    return (
      <>
        <section className="hero hero-small">
          <h1 className="display-sm">What needs us</h1>
          <p className="lede">Everything the system flagged across every customer, most urgent first. For our team.</p>
        </section>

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
            <p>Nothing is on fire. Every run is accounted for and every URL lands where it should.</p>
          </div>
        )}

        {customers.length ? (
          <section className="block">
            <header className="block-head">
              <h2>Customers</h2>
              <p>Runs in the last 30 days, and the ones that failed in the last 14.</p>
            </header>
            <div className="people">
              {customers.map((row) => (
                <Link key={row.id} href={`/c/${row.id}/feed`} className="person" data-busy={row.failed14d > 0 ? "true" : undefined}>
                  <span className="person-name">{row.name}</span>
                  <span className="person-line">
                    {row.runs30d} runs{row.failed14d ? ` · ${row.failed14d} failed` : ""}
                  </span>
                </Link>
              ))}
            </div>
          </section>
        ) : null}
      </>
    );
  }

  const site = await readSite(database, customerId);
  if (site) redirect(`/c/${customerId}/site/${site.id}`);

  const customer = await database.prepare("SELECT name FROM customers WHERE id = ?1").bind(customerId).first<{ name: string }>();
  if (!customer) notFound();
  return <YourSite customerId={customerId} customerName={customer.name} site={null} designs={await readDesigns().catch(() => ({}))} />;
}
