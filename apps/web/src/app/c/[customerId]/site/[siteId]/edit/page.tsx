import Link from "next/link";
import { notFound } from "next/navigation";

import { Workspace } from "@/components/workspace";
import { readSiteSubscription, recordCheckout } from "@/lib/billing";
import { recordDomainCheckout, searchDomainOptions } from "@/lib/domain-purchase";
import { YourSite } from "@/components/your-site";
import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { listOpportunities } from "@/lib/crawlseo";
import { readSiteForCustomer } from "@/lib/sites";
import { readPublishes } from "@/lib/site-publish";
import { readSnapshots } from "@/lib/snapshots";
import { readMessages } from "@/lib/webmaster";
import { readBindings } from "@/lib/views";


function Shell({ children, site }: { children: React.ReactNode; site?: React.ReactNode }) {
  return (
    <>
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
  searchParams: Promise<{ tab?: string; cursor?: string; billing?: string; cs?: string; domain?: string; domain_error?: string; domain_search?: string; domain_bought?: string; delete?: string; refused?: string }>;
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
  const refused = query.refused?.slice(0, 400) || null;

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
        refused={refused}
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
        refused={refused}
        deleteNotice={deleteNotice}
      />
    ) : (
      <YourSite customerId={customerId} customerName={customer?.name ?? ""} site={site} />
    );
  if (!projectId) {
    return <Shell site={siteView}>{null}</Shell>;
  }

  // The ideas are the Website tab's own board now; this page is the site itself. The count is
  // the hook back to it, and the link works whether or not CrawlSEO answers in time.
  let ready = 0;
  try {
    // `counts.ready` is the project's own tally. An older CrawlSEO build sends no counts and
    // ignores `ready`, so its `total` would be every row: the block says less rather than more.
    ready = (await listOpportunities(projectId, { ready: true, limit: 1 })).counts?.ready ?? 0;
  } catch {
    ready = 0;
  }

  return (
    <Shell site={siteView}>
      <section className="block ideas-link">
        <header className="block-head">
          <h2>SEO recommendations</h2>
          <p>
            {ready
              ? `${ready} ${ready === 1 ? "idea is" : "ideas are"} ready for you: which page, what to change, and how we'll know it worked.`
              : "What we found about your site, and what to change next."}
          </p>
        </header>
        <Link className="btn-quiet" href={`/c/${customerId}/seo`}>
          See the recommendations
        </Link>
      </section>
    </Shell>
  );
}
