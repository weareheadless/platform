import Link from "next/link";
import { redirect } from "next/navigation";

import { Icon } from "@/components/icon";
import { YourSite } from "@/components/your-site";
import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { CrawlSeoNotConfigured, listOpportunities, type OpportunityList } from "@/lib/crawlseo";
import { pagePath } from "@/lib/plain";
import { readDesigns, readSite } from "@/lib/sites";
import { readBindings } from "@/lib/views";

const TABS = [
  { id: "todo", label: "Ideas to do", status: "detected" },
  { id: "done", label: "Done", status: "delivered" },
];

/** Query keys that belong to a site's workspace and are kept when sending an account there. */
const FORWARDED = ["tab", "cursor", "billing", "cs", "domain", "domain_error", "domain_search", "domain_bought"] as const;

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

/**
 * The account's Website tab: it sends the account to its most recent site's workspace, or offers
 * to make the first one. An account with a CrawlSEO project and no hosted site still sees its
 * ideas here.
 */
export default async function WebsitePage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { customerId } = await params;
  await requireAccess(customerId);
  if (customerId === "all") {
    return (
      <Shell>
        <p className="empty big">Choose a customer at the top to see their website ideas.</p>
      </Shell>
    );
  }

  const database = await db();
  const hosted = await readSite(database, customerId);
  if (hosted) {
    const query = await searchParams;
    const kept = new URLSearchParams();
    for (const key of FORWARDED) if (query[key]) kept.set(key, query[key]!);
    const search = kept.toString();
    redirect(`/c/${customerId}/site/${hosted.id}/edit${search ? `?${search}` : ""}`);
  }

  const [bindings, customer] = await Promise.all([
    readBindings(database, customerId),
    database.prepare("SELECT name FROM customers WHERE id = ?1").bind(customerId).first<{ name: string }>(),
  ]);
  const projectId = bindings.find((binding) => binding.system === "crawlseo_project")?.value;
  // A customer whose site lives elsewhere (Wix, WordPress…) is offered no hosted site.
  const elsewhere = bindings.some((binding) => binding.system === "platform" || binding.system === "wix_site");
  const customerName = customer?.name ?? "";
  if (!elsewhere && !projectId) return <YourSite customerId={customerId} customerName={customerName} site={null} designs={await readDesigns().catch(() => ({}))} />;
  const site = !elsewhere ? <YourSite customerId={customerId} customerName={customerName} site={null} /> : null;
  const Shell_ = ({ children }: { children: React.ReactNode }) => <Shell site={site}>{children}</Shell>;
  if (!projectId) {
    return (
      <Shell_>
        {site ? null : <p className="empty big">This website isn't connected yet. Once it is, ideas will show up here.</p>}
      </Shell_>
    );
  }

  const query = await searchParams;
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
