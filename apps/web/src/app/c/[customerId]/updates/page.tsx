import Link from "next/link";

import { UpdatesView, isUpdateKind, kindOf, type UpdateKind } from "@/components/updates-view";
import { requireAccess } from "@/lib/auth";
import { db, nowIso } from "@/lib/db";
import { loadFeed } from "@/lib/feed-load";
import { readSite } from "@/lib/sites";
import { readRatings } from "@/lib/ratings";
import { MarketResearch } from "@/components/market-research";
import { marketPage } from "./market-page";

// Keep the activity archive accessible from Today and old search/site links.
export default async function UpdatesPage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<{ kind?: string; write?: string }>;
}) {
  const { customerId } = await params;
  await requireAccess(customerId);
  const query = await searchParams;
  const filter: UpdateKind = isUpdateKind(query.kind) ? query.kind : "all";

  if (customerId === "all") {
    return (
      <>
        <header className="head"><h1>Market research</h1></header>
        <p className="empty big">Choose a business to see its research.</p>
      </>
    );
  }

  const database = await db();
  const site = await readSite(database, customerId);
  if (!site) {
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

  if (!["activity", "site", "search"].includes(query.kind ?? "")) {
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
      <UpdatesView customerId={customerId} entries={entries} counts={counts} filter={filter} base={`/c/${customerId}`} />
    </>
  );
}
