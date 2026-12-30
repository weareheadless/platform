import { listOpportunities, readBrief, type OpportunityCounts, type OpportunityRow } from "./crawlseo";
import { readItems, type Item } from "./content";
import type { D1Database } from "./d1";
import { readEditorialApprovals, readEditorialDismissals } from "./editorial-actions";
import { readNewsletterActions } from "./newsletter-actions";
import { assembleFeed, type FeedEntry, type OpportunityBrief } from "./feed";
import { readRatings, type RatingRow } from "./ratings";
import { listResearchFindings, type ResearchFinding } from "./research";
import { readPublishes } from "./site-publish";
import { readFeedMessages } from "./submissions";
import type { SiteRow } from "./sites";
import { readCrawlseoRefs } from "./crawlseo-refs";

/**
 * Reading the feed's sources for one site. Everything here is a read the screens already make;
 * this only gathers them, so the page stays a page and `lib/feed.ts` stays pure.
 */

/**
 * How many decisions get their brief read (a brief is one HTTP call each). The Today screen
 * shows three decisions, so four briefs cover it and its next row; the Numbers view asks for
 * the whole board because every row there is a brief's queries.
 */
export const MAX_BRIEFS = 15;
export const TODAY_BRIEFS = 4;

export type LoadedFeed = {
  entries: FeedEntry[];
  items: Item[];
  research: ResearchFinding[];
  ratings: RatingRow[];
  projectId: string | null;
  researchSiteId: string | null;
  /** The board's own totals, for the pulse; null when CrawlSEO could not be read. */
  counts: OpportunityCounts | null;
  /** Decisions whose brief was not read (over MAX_BRIEFS); their measured queries are absent. */
  briefsSkipped: number;
  researchNotConfigured: boolean;
  /** The engine was asked and failed to answer; not the same as no research being configured. */
  researchFailed: boolean;
  crawlseoError: string | null;
};

export async function loadFeed(
  database: D1Database,
  customerId: string,
  site: SiteRow,
  options: { briefs?: number } = {},
): Promise<LoadedFeed> {
  const refs = await readCrawlseoRefs(database, customerId);
  const projectId = refs.project;
  const researchSiteId = refs.site(site.id);

  const [items, researchList, ratings, messages, publishes, editorialApprovals, editorialDismissals, newsletterActions] = await Promise.all([
    readItems(database, { customerId, limit: 60 }),
    researchSiteId
      ? listResearchFindings(researchSiteId, { limit: 30 })
      : Promise.resolve({ total: 0, items: [], nextCursor: null, notConfigured: true, failed: false }),
    readRatings(database, site.id),
    readFeedMessages(database, site),
    readPublishes(database, site.id),
    readEditorialApprovals(database, customerId).catch(() => []),
    readEditorialDismissals(database, customerId).catch(() => []),
    readNewsletterActions(database, customerId).catch(() => []),
  ]);

  let opportunities: OpportunityRow[] = [];
  let counts: OpportunityCounts | null = null;
  let crawlseoError: string | null = null;
  if (projectId) {
    try {
      const list = await listOpportunities(projectId, { siteId: researchSiteId, limit: 40, status: "detected" });
      opportunities = list.items.filter((row) => row.decisionReady);
      counts = list.counts ?? null;
    } catch (error) {
      crawlseoError = error instanceof Error ? error.message : String(error);
    }
  }

  // The brief is the only place the measured queries live; reading it enriches a decision's
  // "why" and builds the Numbers entries. It is one call per decision, so only the first
  // MAX_BRIEFS are read; every decision still appears, just without its numbers.
  const budget = Math.max(0, options.briefs ?? TODAY_BRIEFS);
  const withBrief = opportunities.slice(0, budget);
  const settled = await Promise.allSettled(withBrief.map(async (opportunity): Promise<OpportunityBrief> => ({ opportunity, brief: await readBrief(projectId!, opportunity.id, researchSiteId) })));
  const briefs = settled
    .filter((result): result is PromiseFulfilledResult<OpportunityBrief> => result.status === "fulfilled")
    .map((result) => result.value);

  const entries = assembleFeed({
    customerId,
    siteId: site.id,
    items,
    opportunities,
    briefs,
    research: researchList.items,
    ratings,
    messages,
    publishes,
    editorialApprovals,
    editorialDismissals,
    newsletterActions,
  });

  return {
    entries,
    items,
    research: researchList.items,
    ratings,
    projectId,
    researchSiteId,
    counts,
    briefsSkipped: Math.max(0, opportunities.length - withBrief.length),
    researchNotConfigured: researchList.notConfigured,
    researchFailed: researchList.failed,
    crawlseoError,
  };
}
