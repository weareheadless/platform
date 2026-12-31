import Link from "next/link";
import type { ReactNode } from "react";

import { EntryExpansion } from "@/components/decision-hero";
import type { FeedEntry } from "@/lib/feed";
import { feedHref } from "@/lib/feed-links";

export function DecisionQueue({
  entries, total, shown, base, siteId, renderActions, actionNotice,
}: {
  entries: FeedEntry[];
  total: number;
  shown: number;
  base: string;
  siteId?: string | null;
  actionNotice?: { itemId: string; code: string } | null;
  renderActions?: (entry: FeedEntry) => ReactNode;
}) {
  if (!entries.length) return null;
  return (
    <section className="decision-queue" aria-label="Also waiting on you">
      {entries.map((entry) => (
        <details
          key={entry.id}
          className="decision-row"
          open={actionNotice && entry.id === `item:${actionNotice.itemId}` ? true : undefined}
        >
          <summary aria-label={`${entry.title} — ${entry.why ?? "More details"}`}>
            <span className="decision-row-main">
              <span className="decision-row-title">{entry.title}</span>
              <span className="decision-row-why">{entry.why ?? "Ready for your review."}</span>
            </span>
            <span className="decision-row-chevron" aria-hidden="true">+</span>
          </summary>
          <EntryExpansion entry={entry} base={base} siteId={siteId} actionsSlot={renderActions?.(entry)} />
        </details>
      ))}
      {total > shown ? <Link className="decision-more" href={feedHref(base, `${base}/content?view=waiting`, siteId)}><span>All {total} waiting</span><span aria-hidden="true">↗</span></Link> : null}
    </section>
  );
}
