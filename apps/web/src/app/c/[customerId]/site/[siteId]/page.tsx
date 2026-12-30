import Link from "next/link";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";

import { FeedView } from "@/components/feed";
import { Icon } from "@/components/icon";
import { MarketingConversationEntry } from "@/components/marketing-conversation-entry";
import { RecordCta } from "@/components/record-cta";
import { YourSite } from "@/components/your-site";
import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { readAnalytics } from "@/lib/crawlseo";
import { countItems, readItems } from "@/lib/content";
import { feedCounts, isFeedFilter, viewFeed } from "@/lib/feed";
import { MAX_BRIEFS, TODAY_BRIEFS, loadFeed } from "@/lib/feed-load";
import { readMarketingQuestions } from "@/lib/marketing-conversation";
import { readProfile } from "@/lib/profile";
import { mattersPanel } from "@/lib/ratings";
import { recordGaps } from "@/lib/record";
import { readDesigns, readSiteForCustomer } from "@/lib/sites";
import { readFailedOwnerNotifications } from "@/lib/submissions";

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
  const actionNotice =
    query.actionItem && query.actionResult
      ? { itemId: query.actionItem, code: query.actionResult, state: query.actionState ?? null }
      : null;
  const newsletterNotice =
    query.newsletterGroup && query.newsletterResult
      ? { groupKey: query.newsletterGroup, code: query.newsletterResult, state: query.newsletterState ?? null }
      : null;
  /* A request to the writer that was refused says which, in words; the code stays in the URL so
     a support question has the same record the job layer wrote. */
  const writeFailure =
    query.write === "unavailable"
      ? query.code === "finding-missing"
        ? "That piece of research is no longer here, so there is nothing to write from."
        : "The writer could not start that draft just now. Nothing was created; try again in a minute."
      : null;
  // Today is the owner's home, so this is where the record that is still empty says so. The call
  // to action opens the assistant, which is where the record is filled.
  const gaps = recordGaps(await readProfile(database, customerId));

  const [loaded, publishedItems, comingItems, tallies, failedNotifications, marketingQuestions] = await Promise.all([
    loadFeed(database, customerId, site, { briefs: filter === "numbers" ? MAX_BRIEFS : TODAY_BRIEFS }),
    readItems(database, { customerId, states: ["published"], limit: 8 }),
    readItems(database, { customerId, states: ["ready", "in_progress"], limit: 6 }),
    countItems(database, { customerId }),
    readFailedOwnerNotifications(database, site),
    readMarketingQuestions(database, customerId).catch(() => null),
  ]);
  const counts = feedCounts(loaded.entries);
  const { pinned, stream } = viewFeed(loaded.entries, filter);
  const matters = mattersPanel(loaded.ratings, loaded.research);

  // The pulse is the same measurement the Analytics tab reads, over the last four weeks.
  // A failed read is null, never a zero that looks like a quiet site. When the board could not
  // be read, CrawlSEO is not answering, so the second read is left alone: one five-second
  // failure is enough for one page.
  let pulse: { clicks: number; impressions: number; sessions: number; observed: string | null } | null = null;
  if (loaded.projectId && !loaded.crawlseoError) {
    const end = new Date();
    end.setUTCDate(end.getUTCDate() - 1);
    const start = new Date(end);
    start.setUTCDate(start.getUTCDate() - 27);
    const iso = (date: Date) => date.toISOString().slice(0, 10);
    try {
      const analytics = await readAnalytics(loaded.projectId, { startDate: iso(start), endDate: iso(end) });
      // The window's own total when the read carries one; a bounded ranking summed instead would
      // show a fraction of the clicks as the four-week figure.
      const rows = analytics.gsc.pages.length ? analytics.gsc.pages : analytics.gsc.queries;
      const clicks = analytics.gsc.totals?.clicks ?? rows.reduce((total, row) => total + row.clicks, 0);
      const impressions = analytics.gsc.totals?.impressions ?? rows.reduce((total, row) => total + row.impressions, 0);
      const sessions = (analytics.ga4.history?.daily ?? []).reduce((total, day) => total + day.sessions, 0);
      pulse = { clicks, impressions, sessions, observed: analytics.gsc.observedAt ?? analytics.ga4.observedAt };
    } catch {
      pulse = null;
    }
  }

  return (
    <>
      {/* A message the owner was never told about is the first thing on the page, until the
          address is fixed and the notification goes out. The count is not limited to the feed's
          window, so a failure from weeks ago stays visible. */}
      {failedNotifications ? (
        <p className="heads-up" role="alert">
          <Icon name="alert" size={18} />
          <span>
            {failedNotifications === 1
              ? "A message from your website arrived, but the email telling you about it could not be sent."
              : `${failedNotifications} messages from your website arrived, but the emails telling you about them could not be sent.`}{" "}
            <Link href={`/c/${customerId}/site/${site.id}/leads?failed=1`}>Open the messages</Link>
          </span>
        </p>
      ) : null}
      {gaps.length ? <RecordCta customerId={customerId} gaps={gaps} hasSite /> : null}
      <FeedView
      customerId={customerId}
      siteId={site.id}
      basePath={`/c/${customerId}/site/${site.id}`}
      filter={filter}
      pinned={pinned}
      stream={stream}
      needsCount={counts.needs}
      counts={counts}
      matters={matters}
      advanced={advanced}
      researchNotConfigured={loaded.researchNotConfigured}
      researchFailed={loaded.researchFailed}
      writeFailure={writeFailure}
      actionNotice={actionNotice}
      newsletterNotice={newsletterNotice}
      crawlseoError={loaded.crawlseoError}
      briefsSkipped={loaded.briefsSkipped}
      items={[...publishedItems, ...comingItems]}
      publishedTotal={tallies.published ?? 0}
      board={loaded.counts}
      pulse={pulse}
      marketingConversation={<MarketingConversationEntry customerId={customerId} siteId={site.id} questions={marketingQuestions} />}
      marketingQuestionCount={marketingQuestions?.length}
      />
    </>
  );
}
