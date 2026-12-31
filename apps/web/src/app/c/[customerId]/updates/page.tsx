import Link from "next/link";
import { notFound } from "next/navigation";

import { SiteChoice } from "@/components/site-choice";
import { UpdatesView, isUpdateKind, kindOf, type UpdateKind } from "@/components/updates-view";
import { requireAccess } from "@/lib/auth";
import { resolveDashboardSiteSelection } from "@/lib/dashboard-site-selection";
import { db, nowIso } from "@/lib/db";
import { loadFeed } from "@/lib/feed-load";
import { listSitesForSwitcher, readSiteForCustomer } from "@/lib/sites";
import { readRatings } from "@/lib/ratings";
import { MarketResearch } from "@/components/market-research";
import { marketPage } from "./market-page";

// Keep the activity archive accessible from Today and old search/site links.
export default async function UpdatesPage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { customerId } = await params;
  await requireAccess(customerId);
  const query = await searchParams;
  const kind = typeof query.kind === "string" ? query.kind : undefined;
  const filter: UpdateKind = isUpdateKind(kind) ? kind : "all";

  if (customerId === "all") {
    return (
      <>
        <header className="head"><h1>Market research</h1></header>
        <p className="empty big">Choose a business to see its research.</p>
      </>
    );
  }

  const database = await db();
  const sites = await listSitesForSwitcher(database, customerId);
  const selection = resolveDashboardSiteSelection(sites.map((site) => site.id), query.siteId ?? query.marketingSite);
  if (!selection.ok) {
    if (!sites.length) notFound();
    return <SiteChoice customerId={customerId} sites={sites} section="updates" />;
  }
  if (selection.siteId === null) {
    return (
      <>
        <header className="head"><h1>Market research</h1></header>
        <section className="updates-empty">
          <h2>A site comes first.</h2>
          <p>Connect your website to see research about your market.</p>
          <Link className="quiet-link" href={`/c/${customerId}/site/new`}>Make the first site ↗</Link>
        </section>
      </>
    );
  }

  const site = await readSiteForCustomer(database, customerId, selection.siteId);
  if (!site) notFound();

  if (!["activity", "site", "search"].includes(kind ?? "")) {
    // Market evidence is shared across the business; the owner's ratings are not.
    const [first, ratings] = await Promise.all([marketPage(database, customerId), readRatings(database, site.id)]);
    return <MarketResearch key={site.id} customerId={customerId} siteId={site.id} first={first}
      now={Date.parse(nowIso())} writeFailed={query.write === "unavailable"}
      ratings={ratings.map(({ findingId, rating }) => ({ findingId, rating }))} />;
  }
  const loaded = await loadFeed(database, customerId, site, { briefs: 0 });
  // A decision is a thing to act on, and it has its own place on Today. This is the record.
  const entries = loaded.entries.filter((entry) => !entry.needsYou);
  const counts: Record<UpdateKind, number> = { all: entries.length, search: 0, research: 0, site: 0 };
  for (const entry of entries) counts[kindOf(entry)] += 1;

  return (
    <>
      {(loaded.crawlseoError || loaded.researchFailed) ? (
        <p className="updates-warning">
          {loaded.crawlseoError
            ? "CrawlSEO did not answer just now, so search and research are what was last read — not what is missing."
            : "The research engine did not answer just now, so its latest findings may be behind."}
        </p>
      ) : null}
      <UpdatesView siteId={site.id} entries={entries} counts={counts} filter={filter} base={`/c/${customerId}`} />
    </>
  );
}
