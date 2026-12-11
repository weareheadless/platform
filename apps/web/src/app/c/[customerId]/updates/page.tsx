import Link from "next/link";

import { UpdatesView, isUpdateKind, kindOf, type UpdateKind } from "@/components/updates-view";
import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { loadFeed } from "@/lib/feed-load";
import { readSite } from "@/lib/sites";

/**
 * The account's stream of what happened, across every source the machine reads.
 *
 * Today is the owner's decisions; this is the record behind them, in one place and in time
 * order. It reads the same sources the feed does, with no briefs: this surface names what was
 * found, it does not ask for a decision, so it costs one board read and no per-recommendation
 * calls.
 */
export default async function UpdatesPage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<{ kind?: string }>;
}) {
  const { customerId } = await params;
  await requireAccess(customerId);
  const query = await searchParams;
  const filter: UpdateKind = isUpdateKind(query.kind) ? query.kind : "all";

  if (customerId === "all") {
    return (
      <>
        <header className="head updates-head"><h1>Updates</h1></header>
        <p className="empty big">Choose a customer to read what their site, search and research have been doing.</p>
      </>
    );
  }

  const database = await db();
  const site = await readSite(database, customerId);
  if (!site) {
    return (
      <>
        <header className="head updates-head"><h1>Updates</h1></header>
        <section className="updates-empty">
          <h2>A site comes first.</h2>
          <p>Updates are what your site, your search and the research do. Once there is a site, this fills itself.</p>
          <Link className="quiet-link" href={`/c/${customerId}/site/new`}>Make the first site ↗</Link>
        </section>
      </>
    );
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
