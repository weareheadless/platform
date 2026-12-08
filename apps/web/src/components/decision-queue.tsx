import Link from "next/link";

import { Icon } from "@/components/icon";
import { entryIcon } from "@/lib/feed-icon";
import type { FeedEntry } from "@/lib/feed";
import { decisionTarget } from "@/components/decision-hero";

/**
 * The two decisions after the hero, as rows rather than cards.
 *
 * A row is enough: what it is, one line of why, and a chevron. Making them smaller is the
 * point — the hero has to be the only thing that looks like the answer.
 */
export function DecisionQueue({
  entries,
  total,
  shown,
  base,
}: {
  entries: FeedEntry[];
  total: number;
  shown: number;
  base: string;
}) {
  if (!entries.length) return null;
  return (
    <nav className="decision-queue" aria-label="Also waiting on you">
      {entries.map((entry) => {
        const target = decisionTarget(entry, base);
        return (
          <Link
            key={entry.id}
            className="decision-row"
            href={target.href}
            target={target.external ? "_blank" : undefined}
            rel={target.external ? "noreferrer" : undefined}
          >
            <span className="decision-row-icon" aria-hidden="true">
              <Icon name={entryIcon(entry)} size={16} />
            </span>
            <span className="decision-row-main">
              <span className="decision-row-title">{entry.title}</span>
              {entry.why ? <span className="decision-row-why">{entry.why}</span> : null}
            </span>
            <span className="decision-row-chevron" aria-hidden="true">›</span>
          </Link>
        );
      })}
      {total > shown ? (
        <Link className="decision-more" href={`${base}/content?view=waiting`}>
          See all {total} waiting <span aria-hidden="true">↗</span>
        </Link>
      ) : null}
    </nav>
  );
}
