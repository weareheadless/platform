import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";

import { FeedView } from "@/components/feed";
import { YourSite } from "@/components/your-site";
import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { feedCounts, feedFacts, isFeedFilter, viewFeed, weeklyStory } from "@/lib/feed";
import { loadFeed } from "@/lib/feed-load";
import { mattersPanel } from "@/lib/ratings";
import { readDesigns, readSiteForCustomer } from "@/lib/sites";

/** Query keys that belong to the site workspace (billing, domain, tabs); old links keep working. */
const WORKSPACE_KEYS = ["tab", "cursor", "billing", "cs", "domain", "domain_error", "domain_search", "domain_bought", "delete"] as const;

/**
 * One site's feed: the owner's home. A site still being made shows the creation screen instead;
 * a link that meant the workspace (a billing return, a domain search) is sent there.
 */
export default async function SiteFeedPage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string; siteId: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { customerId, siteId } = await params;
  await requireAccess(customerId);
  const query = await searchParams;
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) notFound();

  const forwarded = WORKSPACE_KEYS.filter((key) => query[key]);
  if (forwarded.length) {
    const kept = new URLSearchParams();
    for (const key of forwarded) kept.set(key, query[key]!);
    redirect(`/c/${customerId}/site/${siteId}/edit?${kept.toString()}`);
  }

  if (site.status !== "ready") {
    const customer = await database.prepare("SELECT name FROM customers WHERE id = ?1").bind(customerId).first<{ name: string }>();
    return <YourSite customerId={customerId} customerName={customer?.name ?? ""} site={site} designs={await readDesigns().catch(() => ({}))} />;
  }

  const filter = isFeedFilter(query.filter) ? query.filter : "all";
  const advanced = (await cookies()).get("wh_advanced")?.value === "1";

  const loaded = await loadFeed(database, customerId, site);
  const counts = feedCounts(loaded.entries);
  const { pinned, stream } = viewFeed(loaded.entries, filter);
  const story = await weeklyStory(database, site.id, feedFacts(loaded.entries));
  const matters = mattersPanel(loaded.ratings, loaded.research);

  return (
    <FeedView
      customerId={customerId}
      siteId={site.id}
      basePath={`/c/${customerId}/site/${site.id}`}
      filter={filter}
      pinned={pinned}
      stream={stream}
      needsCount={counts.needs}
      story={story}
      matters={matters}
      advanced={advanced}
      researchNotConfigured={loaded.researchNotConfigured}
      crawlseoError={loaded.crawlseoError}
      briefsSkipped={loaded.briefsSkipped}
    />
  );
}
