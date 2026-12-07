import Link from "next/link";
import { notFound } from "next/navigation";

import { Icon } from "@/components/icon";
import { Workspace } from "@/components/workspace";
import { readSiteSubscription, recordCheckout } from "@/lib/billing";
import { recordDomainCheckout, searchDomainOptions } from "@/lib/domain-purchase";
import { YourSite } from "@/components/your-site";
import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { CrawlSeoNotConfigured, listOpportunities, type OpportunityList } from "@/lib/crawlseo";
import { pagePath } from "@/lib/plain";
import { readSiteForCustomer } from "@/lib/sites";
import { readPublishes } from "@/lib/site-publish";
import { readSnapshots } from "@/lib/snapshots";
import { readMessages } from "@/lib/webmaster";
import { readBindings } from "@/lib/views";

const TABS = [
  { id: "todo", label: "Ideas to do", status: "detected" },
  { id: "done", label: "Done", status: "delivered" },
];

function Shell({ children, site }: { children: React.ReactNode; site?: React.ReactNode }) {
  return (
    <>
      <section className="hero hero-small">
        <h1 className="display-sm">Your website</h1>
        <p className="lede">Say what to change and see it on your site. Each idea says which page, what to change, and how we'll know it worked.</p>
      </section>
      {site}
      {children}
    </>
  );
}

/**
 * One site's workspace: the chat and the live site side by side, at /c/<account>/site/<site>/edit.
 * The feed is the site's home now (../page.tsx); this is where the owner changes it. The account
 * id is still the access check, and the site must belong to that account, or the page is a 404.
 */
export default async function SiteEditPage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string; siteId: string }>;
  searchParams: Promise<{ tab?: string; cursor?: string; billing?: string; cs?: string; domain?: string; domain_error?: string; domain_search?: string; domain_bought?: string; delete?: string }>;
}) {
  const { customerId, siteId } = await params;
  await requireAccess(customerId);
  const query = await searchParams;

  const database = await db();
  let site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) notFound();

  const [bindings, customer] = await Promise.all([
    readBindings(database, customerId),
    database.prepare("SELECT name FROM customers WHERE id = ?1").bind(customerId).first<{ name: string }>(),
  ]);
  const projectId = bindings.find((binding) => binding.system === "crawlseo_project")?.value;
  // Back from Stripe Checkout: record the subscription now rather than wait for the webhook.
  if (query.billing === "done" && query.cs) await recordCheckout(database, customerId, query.cs).catch((error) => console.error("[billing] checkout return", error));
  if (query.domain_bought === "done" && query.cs) {
    await recordDomainCheckout(database, customerId, query.cs).catch((error) => console.error("[domain] checkout return", error));
    site = (await readSiteForCustomer(database, customerId, siteId)) ?? site; // the fulfilment may have connected the domain
  }
  const [messages, publishes, snapshots, subscription] =
    site.status === "ready"
      ? await Promise.all([readMessages(database, site.id), readPublishes(database, site.id), readSnapshots(database, site.id), readSiteSubscription(database, site.id)])
      : [null, [], [], null];
  const notice = query.billing === "done" || query.billing === "cancelled" ? query.billing : undefined;
  // A domain search runs when the popover's search box was submitted; results render there.
  const domainSearch = query.domain_search?.slice(0, 120) ?? null;
  const domainResults = domainSearch && site.status === "ready" ? await searchDomainOptions(domainSearch).catch(() => null) : null;
  const deleteNotice = query.delete === "plan" || query.delete === "name" ? query.delete : undefined;

  // A ready site is one screen: the chat and the live site side by side.
  if (site.status === "ready" && messages && !projectId) {
    return (
      <Workspace
        customerId={customerId}
        site={site}
        messages={messages}
        publishes={publishes}
        snapshots={snapshots}
        subscription={subscription}
        notice={notice}
        domainOpen={query.domain === "open" || Boolean(query.domain_error) || query.domain_bought === "done"}
        domainError={query.domain_error?.slice(0, 200)}
        domainSearch={domainSearch}
        domainResults={domainResults}
        deleteNotice={deleteNotice}
      />
    );
  }
  const siteView =
    site.status === "ready" && messages ? (
      <Workspace
        customerId={customerId}
        site={site}
        messages={messages}
        publishes={publishes}
        snapshots={snapshots}
        subscription={subscription}
        notice={notice}
        deleteNotice={deleteNotice}
      />
    ) : (
      <YourSite customerId={customerId} customerName={customer?.name ?? ""} site={site} />
    );
  const Shell_ = ({ children }: { children: React.ReactNode }) => <Shell site={siteView}>{children}</Shell>;
  if (!projectId) {
    return <Shell_>{null}</Shell_>;
  }

  const tab = TABS.find((entry) => entry.id === query.tab) ?? TABS[0]!;
  let list: OpportunityList;
  try {
    list = await listOpportunities(projectId, { cursor: query.cursor, status: tab.status, limit: 40 });
  } catch (error) {
    return (
      <Shell_>
        <p className="heads-up">
          We couldn't load your website data just now. Try again in a minute.{" "}
          <span className="muted">({error instanceof CrawlSeoNotConfigured ? "not configured" : String(error)})</span>
        </p>
      </Shell_>
    );
  }
  const rows = tab.id === "todo" ? list.items.filter((item) => item.decisionReady) : list.items;

  return (
    <Shell_>
      <nav className="tabs" aria-label="Show">
        {TABS.map((entry) => (
          <Link key={entry.id} href={`/c/${customerId}/site/${site.id}/edit?tab=${entry.id}`} aria-current={entry.id === tab.id ? "page" : undefined}>
            {entry.label}
          </Link>
        ))}
      </nav>

      {rows.length === 0 ? (
        <p className="empty big">{tab.id === "todo" ? "No new ideas right now. We'll add them as we find them." : "Nothing is finished yet."}</p>
      ) : (
        <ol className="ideas">
          {rows.map((item) => (
            <li key={item.id}>
              <Link href={`/c/${customerId}/opportunities/${item.id}`} className="idea">
                <span className="idea-icon" data-done={tab.id === "done" ? "true" : undefined}>
                  <Icon name={tab.id === "done" ? "check" : "website"} size={20} />
                </span>
                <span className="idea-text">
                  <span className="idea-title">{item.title}</span>
                  {item.action ? <span className="idea-what">{item.action}</span> : null}
                  <span className="idea-page">{item.newPage ? "A new page" : pagePath(item.pageUrl) || "Whole site"}</span>
                </span>
                <span className="idea-go" aria-hidden="true">
                  <Icon name="arrow" size={16} />
                </span>
              </Link>
            </li>
          ))}
        </ol>
      )}

      {list.nextCursor ? (
        <p className="pager">
          <span />
          <Link href={`/c/${customerId}/site/${site.id}/edit?tab=${tab.id}&cursor=${encodeURIComponent(list.nextCursor)}`}>More →</Link>
        </p>
      ) : null}
    </Shell_>
  );
}
