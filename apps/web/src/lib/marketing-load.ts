/**
 * Reading the Marketing workspace's records for one site. Every read is one another screen
 * already makes; a failed read is `null` (shown as unavailable), never an empty list.
 */
import { listContentJobs } from "./content-jobs";
import { readFeedItems } from "./content";
import { listOpportunities, type OpportunityList } from "./crawlseo";
import { crawlseoSiteRef, readCrawlseoRefs } from "./crawlseo-refs";
import type { D1Database } from "./d1";
import { assembleFeed } from "./feed";
import { readPriorities } from "./marketing-priorities";
import { readPageResult } from "./marketing-impact";
import type { MarketingViewer } from "./marketing-strategy";
import { newsletterDecisions, reviewState, type MarketingView } from "./marketing-projection";
import { readNewsletterActions } from "./newsletter-actions";
import { listResearchFindings } from "./research";

/** Most recent jobs shown; the count and a link to all work travel with them. */
export const MARKETING_JOBS = 6;
/** Research findings shown, newest first; the engine's total is shown beside them. */
export const MARKETING_RESEARCH = 6;
/** Search board rows shown, in board order; the board's own totals are shown beside them. */
export const MARKETING_SEARCH = 3;

/**
 * Each view reads only what it shows; a record a view doesn't show is not read for it (and is
 * `null` there, never rendered).
 */
export async function loadMarketingWorkspace(database: D1Database, viewer: MarketingViewer, customerId: string, siteId: string,
  view: MarketingView = "brief") {
  const work = view === "brief" || view === "delivery";
  const wantsResearch = view === "brief" || view === "investigations";
  const wantsSearch = view === "opportunities";
  const [read, jobs, items, picks, refs, impact] = await Promise.all([
    readPriorities(database, viewer, customerId, siteId),
    work ? listContentJobs(database, { customerId, limit: MARKETING_JOBS, latestRunsFirst: true }).catch(() => null) : null,
    // The feed's own newsletter read (same bound as the feed): the items it groups into one decision.
    work ? readFeedItems(database, customerId).catch(() => null) : null,
    work ? readNewsletterActions(database, customerId).catch(() => null) : null,
    wantsResearch || wantsSearch ? readCrawlseoRefs(database, customerId).catch(() => null) : null,
    view === "results" || view === "delivery"
      ? readPageResult(database, viewer, customerId, siteId, view === "results").catch(() => null) : undefined,
  ]);
  const siteRef = refs?.site(siteId) === crawlseoSiteRef(customerId, siteId) ? refs.site(siteId) : null;
  // A failed reference read is unavailable (null); a business with no mapping is unconnected.
  const [research, search] = await Promise.all([
    !wantsResearch || refs === null ? null
      : siteRef ? listResearchFindings(siteRef, { market: true, limit: MARKETING_RESEARCH }).catch(() => null)
      : { total: 0, items: [], nextCursor: null, notConfigured: true, failed: false },
    !wantsSearch || refs === null ? null
      : refs.project ? listOpportunities(refs.project, { open: true, limit: MARKETING_SEARCH }).catch(() => null as OpportunityList | null)
      : undefined,
  ]);
  const newsletters = items && picks ? newsletterDecisions(assembleFeed({
    customerId, siteId, items: items.filter((item) => item.kind === "newsletter"), newsletterActions: picks,
    opportunities: [], briefs: [], research: [], ratings: [], messages: [], publishes: [],
  })) : null;
  return { review: reviewState(read), jobs, newsletters, research, search, impact };
}

export type MarketingWorkspaceData = Awaited<ReturnType<typeof loadMarketingWorkspace>>;
