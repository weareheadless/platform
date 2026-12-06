import Link from "next/link";

import { Icon } from "@/components/icon";
import { Workspace } from "@/components/workspace";
import { readSubscription, recordCheckout } from "@/lib/billing";
import { recordDomainCheckout, searchDomainOptions } from "@/lib/domain-purchase";
import { YourSite } from "@/components/your-site";
import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { CrawlSeoNotConfigured, listOpportunities, type OpportunityList } from "@/lib/crawlseo";
import { pagePath } from "@/lib/plain";
import { readDesigns, readSite } from "@/lib/sites";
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
        <p className="lede">Changes that help people find you on Google. Each idea says which page, what to change, and how we'll know it worked.</p>
      </section>
      {site}
      {children}
    </>
  );
}

export default async function WebsitePage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<{ tab?: string; cursor?: string; billing?: string; cs?: string; domain?: string; domain_error?: string; domain_search?: string; domain_bought?: string }>;
}) {
  const { customerId } = await params;
  await requireAccess(customerId);
  const query = await searchParams;
  if (customerId === "all") {
    return (
      <Shell>
        <p className="empty big">Choose a customer at the top to see their website ideas.</p>
      </Shell>
    );
  }

  const database = await db();
  const [bindings, customer] = await Promise.all([
    readBindings(database, customerId),
    database.prepare("SELECT name FROM customers WHERE id = ?1").bind(customerId).first<{ name: string }>(),
  ]);
  let hosted = await readSite(database, customerId);
  const projectId = bindings.find((binding) => binding.system === "crawlseo_project")?.value;
  // A customer whose site lives elsewhere (Wix, WordPress…) is offered no hosted site.
  const elsewhere = bindings.some((binding) => binding.system === "platform" || binding.system === "wix_site");
  // Back from Stripe Checkout: record the subscription now rather than wait for the webhook.
  if (query.billing === "done" && query.cs) await recordCheckout(database, customerId, query.cs).catch((error) => console.error("[billing] checkout return", error));
  if (query.domain_bought === "done" && query.cs) {
    await recordDomainCheckout(database, customerId, query.cs).catch((error) => console.error("[domain] checkout return", error));
    hosted = await readSite(database, customerId); // the fulfilment may have connected the domain
  }
  const [messages, publishes, snapshots, subscription] =
    hosted?.status === "ready"
      ? await Promise.all([readMessages(database, hosted.id), readPublishes(database, hosted.id), readSnapshots(database, hosted.id), readSubscription(database, customerId)])
      : [null, [], [], null];
  const notice = query.billing === "done" || query.billing === "cancelled" ? query.billing : undefined;
  // A domain search runs when the popover's search box was submitted; results render there.
  const domainSearch = query.domain_search?.slice(0, 120) ?? null;
  const domainResults = domainSearch && hosted?.status === "ready"
    ? await searchDomainOptions(domainSearch).catch(() => null)
    : null;
  // A ready site is one screen: the chat and the live site side by side.
  if (hosted?.status === "ready" && messages && !projectId) {
    return (
      <Workspace
        customerId={customerId}
        site={hosted}
        messages={messages}
        publishes={publishes}
        snapshots={snapshots}
        subscription={subscription}
        notice={notice}
        domainOpen={query.domain === "open" || Boolean(query.domain_error) || query.domain_bought === "done"}
        domainError={query.domain_error?.slice(0, 200)}
        domainSearch={domainSearch}
        domainResults={domainResults}
      />
    );
  }
  if (!hosted && !elsewhere && !projectId) return <YourSite customerId={customerId} customerName={customer?.name ?? ""} site={null} designs={await readDesigns().catch(() => ({}))} />;
  if (hosted && hosted.status !== "ready" && !projectId) return <YourSite customerId={customerId} customerName={customer?.name ?? ""} site={hosted} />;
  const site =
    hosted || !elsewhere ? (
      hosted?.status === "ready" && messages ? (
        <Workspace customerId={customerId} site={hosted} messages={messages} publishes={publishes} snapshots={snapshots} subscription={subscription} notice={notice} />
      ) : (
        <YourSite customerId={customerId} customerName={customer?.name ?? ""} site={hosted} />
      )
    ) : null;
  const Shell_ = ({ children }: { children: React.ReactNode }) => <Shell site={site}>{children}</Shell>;
  if (!projectId) {
    return (
      <Shell_>
        {site ? null : <p className="empty big">This website isn't connected yet. Once it is, ideas will show up here.</p>}
      </Shell_>
    );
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
          <Link key={entry.id} href={`/c/${customerId}/opportunities?tab=${entry.id}`} aria-current={entry.id === tab.id ? "page" : undefined}>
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
          <Link href={`/c/${customerId}/opportunities?tab=${tab.id}&cursor=${encodeURIComponent(list.nextCursor)}`}>More →</Link>
        </p>
      ) : null}
    </Shell_>
  );
}
