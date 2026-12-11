import Link from "next/link";

import { EntryExpansion } from "@/components/decision-hero";
import type { FeedEntry } from "@/lib/feed";

export function DecisionQueue({
  entries, total, shown, base,
}: {
  entries: FeedEntry[];
  total: number;
  shown: number;
  base: string;
}) {
  if (!entries.length) return null;
  return (
    <section className="decision-queue" aria-label="Also waiting on you">
      {entries.map((entry) => (
        <details key={entry.id} className="decision-row">
          <summary aria-label={`${entry.title} — ${entry.why ?? "More details"}`}>
            <span className="decision-row-main">
              <span className="decision-row-title">{entry.title}</span>
              <span className="decision-row-why">{entry.why ?? "Ready for your review."}</span>
            </span>
            <span className="decision-row-chevron" aria-hidden="true">+</span>
          </summary>
          <EntryExpansion entry={entry} base={base} />
        </details>
      ))}
      {total > shown ? <Link className="decision-more" href={`${base}/content?view=waiting`}><span>All {total} waiting</span><span aria-hidden="true">↗</span></Link> : null}
    </section>
  );
}
