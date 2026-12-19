import type { OpportunityRow } from "./crawlseo";

/**
 * The board's priority, derived from what was measured — never a stored score dressed up as
 * a forecast.
 *
 * "No score" was the old board's loudest column and its least useful: a row with no score and
 * no evidence is not a low priority, it is unranked, and saying so is the honest thing. The
 * label decides the order; the raw score stays available as a supporting number in the preview.
 */
export type Priority = "now" | "next" | "later" | "unscored";

export const PRIORITY_LABEL: Record<Priority, string> = {
  now: "Now",
  next: "Next",
  later: "Later",
  unscored: "Unscored",
};

const PRIORITY_RANK: Record<Priority, number> = { now: 0, next: 1, later: 2, unscored: 3 };
const CLASS_RANK: Record<string, number> = { measured: 0, technical: 1, estimated: 2, hypothesis: 3 };

export function priorityOf(row: OpportunityRow): Priority {
  const measured = row.evidenceClass === "measured";
  const technical = row.evidenceClass === "technical";
  const score = row.score ?? 0;
  if (measured && row.decisionReady && score >= 60) return "now";
  if (measured || technical) return "next";
  if (row.evidenceClass === "estimated") return "later";
  return "unscored";
}

export type SeoSort = "priority" | "evidence" | "newest";

export const SEO_SORTS: { id: SeoSort; label: string }[] = [
  { id: "priority", label: "Priority" },
  { id: "evidence", label: "Evidence" },
  { id: "newest", label: "Newest" },
];

function time(iso: string | null | undefined): number {
  const parsed = iso ? Date.parse(iso) : Number.NaN;
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * Sort one page of rows. The server does this: a client that re-sorted by score would put a
 * projection above a measurement, which is the inversion the evidence class exists to stop.
 */
export function sortOpportunities(rows: OpportunityRow[], sort: SeoSort): OpportunityRow[] {
  const copy = [...rows];
  if (sort === "newest") {
    return copy.sort((a, b) => time(b.firstDetectedAt) - time(a.firstDetectedAt) || a.id.localeCompare(b.id));
  }
  if (sort === "evidence") {
    return copy.sort(
      (a, b) =>
        (CLASS_RANK[a.evidenceClass ?? ""] ?? 9) - (CLASS_RANK[b.evidenceClass ?? ""] ?? 9) ||
        (b.score ?? 0) - (a.score ?? 0) ||
        time(a.firstDetectedAt) - time(b.firstDetectedAt) ||
        a.id.localeCompare(b.id),
    );
  }
  return copy.sort(
    (a, b) =>
      PRIORITY_RANK[priorityOf(a)] - PRIORITY_RANK[priorityOf(b)] ||
      (b.score ?? 0) - (a.score ?? 0) ||
      time(a.firstDetectedAt) - time(b.firstDetectedAt) ||
      a.id.localeCompare(b.id),
  );
}

const NUMBER = new Intl.NumberFormat("en-GB");

/** The one line a row shows under its title: the measurement, or an honest empty state. */
export function evidenceSummary(row: OpportunityRow): string {
  if (row.evidence) {
    const { query, impressions, clicks, position } = row.evidence;
    const parts = [`‘${query}’`, `${NUMBER.format(impressions)} impressions`];
    if (clicks > 0) parts.push(`${NUMBER.format(clicks)} clicks`);
    if (position != null) parts.push(`#${Math.round(position)}`);
    return parts.join(" · ");
  }
  if (row.evidenceClass === "measured") {
    const count = row.queries?.length ?? 0;
    return count ? `Measured · ${count} ${count === 1 ? "query" : "queries"}` : "Measured · query data not attached";
  }
  if (row.evidenceClass === "technical") return "Checked by crawl";
  if (row.evidenceClass === "estimated") return "Estimated · no measured query yet";
  if (row.evidenceClass === "hypothesis") return "Unconfirmed · needs measurement";
  return "No measured query";
}
