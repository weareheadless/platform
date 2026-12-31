/**
 * The owner's live Today for one ready site: the one decision first (a grouped newsletter
 * comparison is picked in place), then what failed and when, then the marketing review and what
 * this view cannot see. Below that, the existing feed with every one of its controls.
 *
 * Both `/c/[customerId]/feed` and `/c/[customerId]/site/[siteId]` render this, so the actions that
 * return to the site screen land on the same page the owner left. Everything here is read from
 * records; a value that could not be read says so and is never shown as zero.
 */
import Link from "next/link";
import { cookies } from "next/headers";

import { FeedView } from "@/components/feed";
import { recordedDays } from "@/lib/analytics-windows";
import { MarketingConversationEntry } from "@/components/marketing-conversation-entry";
import { HiddenNotes, TodayAlertRow } from "@/components/owner-today-hide";
import { RecordCta } from "@/components/record-cta";
import { requireAccess } from "@/lib/auth";
import type { D1Database } from "@/lib/d1";
import type { Session } from "@/lib/session";
import { countItems, readItems } from "@/lib/content";
import { listContentJobs } from "@/lib/content-jobs";
import { readAnalytics } from "@/lib/crawlseo";
import { feedCounts, isFeedFilter, viewFeed } from "@/lib/feed";
import { MAX_BRIEFS, TODAY_BRIEFS, loadFeed } from "@/lib/feed-load";
import { readMarketingQuestions } from "@/lib/marketing-conversation";
import { readPriorities } from "@/lib/marketing-priorities";
import {
  hideKey,
  jobFailures,
  leadsAlerts,
  leadsStatus,
  marketingReview,
  orderAlerts,
  todayLine,
  type PrioritiesRead,
  type TodayAlert,
  type TodayStatus,
} from "@/lib/owner-today";
import { readProfile } from "@/lib/profile";
import { mattersPanel } from "@/lib/ratings";
import { recordGaps } from "@/lib/record";
import type { SiteRow } from "@/lib/sites";
import { canReadSubmissions, readFailedOwnerNotifications } from "@/lib/submissions";

/**
 * Today reads the jobs whose attempts are newest, so a failure from this week is never behind an
 * old quiet job. Selection by recency, not truncation: the Jobs screen lists every job.
 */
const RECENT_JOBS = 50;

type Query = Record<string, string | undefined>;

/**
 * Called as a function by the two pages rather than mounted as an async component, so the page
 * returns finished markup (and renders the same way under `renderToStaticMarkup` in tests).
 */
export async function renderLiveToday({
  database,
  session,
  customerId,
  site,
  query,
}: {
  database: D1Database;
  session: Session;
  customerId: string;
  site: SiteRow;
  query: Query;
}) {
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

  // The marketing review is read with the same scoped viewer Marketing uses; it can only read.
  const viewer = {
    actorId: session.sub,
    canAccess: async (id: string) => id === customerId && (await requireAccess(id)).sub === session.sub,
    canDecide: async () => false,
  };

  const [loaded, publishedItems, comingItems, tallies, failedNotifications, marketingQuestions, jobs, review] = await Promise.all([
    loadFeed(database, customerId, site, { briefs: filter === "numbers" ? MAX_BRIEFS : TODAY_BRIEFS }),
    readItems(database, { customerId, states: ["published"], limit: 8 }),
    readItems(database, { customerId, states: ["ready", "in_progress"], limit: 6 }),
    countItems(database, { customerId }),
    readFailedOwnerNotifications(database, site),
    readMarketingQuestions(database, customerId).catch(() => null),
    listContentJobs(database, { customerId, limit: RECENT_JOBS, latestRunsFirst: true }).catch(() => null),
    readPriorities(database, viewer, customerId, site.id).catch((): PrioritiesRead => "unavailable"),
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
      const span = { start: iso(start), end: iso(end) };
      const history = analytics.ga4.history;
      const days = history?.daily?.filter(d => d.date.slice(0, 10) >= span.start && d.date.slice(0, 10) <= span.end);
      if (analytics.gsc.status === "available" && analytics.gsc.totals &&
          recordedDays(span, [analytics.gsc.coverage]).recorded === 28 &&
          recordedDays(span, [history?.coverage]).recorded === 28 && days?.length === 28 &&
          new Set(days.map(d => d.date.slice(0, 10))).size === 28) {
        pulse = { ...analytics.gsc.totals, sessions: days.reduce((sum, d) => sum + d.sessions, 0),
          observed: analytics.gsc.observedAt ?? analytics.ga4.observedAt };
      }
    } catch {
      pulse = null;
    }
  }

  const base = `/c/${customerId}`;
  const siteBase = `${base}/site/${site.id}`;
  const leadsHref = `${siteBase}/leads`;
  const marketingHref = `${base}/marketing?siteId=${encodeURIComponent(site.id)}`;
  const readable = canReadSubmissions(site);
  const newestMessage = loaded.entries.find((entry) => entry.source === "message")?.at || null;
  const reviewState = marketingReview(review, marketingHref);
  const alerts = orderAlerts([
    ...(jobs ? jobFailures(jobs, base) : []),
    ...leadsAlerts({ failedNotifications, readable, leadsHref }),
    ...(reviewState.alert ? [reviewState.alert] : []),
  ]);
  const failedJobs = alerts.filter((alert) => alert.id.startsWith("job:")).length;
  const status: TodayStatus[] = [
    { label: "Marketing review", value: reviewState.status, href: marketingHref },
    { label: "Leads", value: leadsStatus(readable, newestMessage, failedNotifications), href: leadsHref },
    { label: "Content jobs", value: jobs ? (failedJobs ? `${failedJobs} failed ${failedJobs === 1 ? "attempt" : "attempts"}` : "No failed attempts") : null, href: `${base}/jobs` },
  ];

  return (
    <div className="ow-today-live">
      {gaps.length ? <RecordCta customerId={customerId} gaps={gaps} hasSite /> : null}
      <FeedView
        customerId={customerId}
        siteId={site.id}
        basePath={siteBase}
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
        afterDecision={<TodayNotes viewerId={session.sub} customerId={customerId} siteId={site.id} alerts={alerts} status={status} />}
      />
    </div>
  );
}

/** The alerts and status under the decision. Failures always show; other notes may be hidden. */
export function TodayNotes({
  viewerId,
  customerId,
  siteId,
  alerts,
  status,
  now = new Date(),
}: {
  viewerId: string;
  customerId: string;
  siteId: string;
  alerts: TodayAlert[];
  status: TodayStatus[];
  now?: Date;
}) {
  return (
    <div className="ow ow-today-notes">
      <HiddenNotes storageKey={`ow-today-hidden:${viewerId}:${customerId}:${siteId}`} known={alerts.filter((a) => a.optional).map(hideKey)}>
        {alerts.length ? (
          <ul className="ow-alerts" aria-label="Needs a look">
            {alerts.map((alert, index) => (
              <TodayAlertRow key={hideKey(alert)} alert={alert} lead={index === 0} />
            ))}
          </ul>
        ) : (
          <p className="ow-quiet-line">{todayLine(now)} · Nothing failed and nothing is waiting on a review.</p>
        )}
      </HiddenNotes>
      <dl className="ow-status-row">
        {status.map((item) => (
          <div key={item.label}>
            <dt>{item.label}</dt>
            <dd>
              <Link href={item.href}>{item.value ?? "Unknown"}</Link>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
