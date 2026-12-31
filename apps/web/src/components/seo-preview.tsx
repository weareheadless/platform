import Link from "next/link";

import type { WorkBrief } from "@platform/contracts/brief";

import { ActionButton } from "@/components/action-button";
import type { OpportunityRow } from "@/lib/crawlseo";
import { ideaKind, ideaStatus, pagePath } from "@/lib/plain";
import { PRIORITY_LABEL, priorityOf } from "@/lib/priority";

/**
 * The focused row, explained without leaving the board.
 *
 * Three things in order: why it is worth doing now, the numbers that say so, and the change
 * itself. The full query table and the developer brief stay on the recommendation page, one
 * click away, because a board is for choosing, not for reading everything.
 */
export function SeoPreview({
  row,
  brief,
  detailHref,
  briefFailed,
  editor,
}: {
  row: OpportunityRow;
  brief: WorkBrief | null;
  detailHref: string;
  briefFailed: boolean;
  editor: { label: string; send: () => Promise<void> } | null;
}) {
  const priority = priorityOf(row);
  const status = ideaStatus(row.status);
  const kind = ideaKind(row.type);
  const action = brief?.action ?? row.action ?? null;
  const evidence = row.evidence;
  const totals = (brief?.pageQueries ?? []).reduce(
    (sum, query) => ({
      impressions: sum.impressions + query.impressions,
      clicks: sum.clicks + query.clicks,
      weighted: sum.weighted + (query.position ?? 0) * query.impressions,
      impressionsWithPosition: sum.impressionsWithPosition + (query.position != null ? query.impressions : 0),
    }),
    { impressions: 0, clicks: 0, weighted: 0, impressionsWithPosition: 0 },
  );
  // The preview's three numbers are the page's totals, the same arithmetic the detail page
  // shows. The row's single strongest query stays on the row, where it explains the order.
  const measuredTotals = (brief?.pageQueries.length ?? 0) > 0;
  const impressions = measuredTotals ? totals.impressions : evidence?.impressions ?? 0;
  const clicks = measuredTotals ? totals.clicks : evidence?.clicks ?? 0;
  const position = measuredTotals
    ? totals.impressionsWithPosition > 0
      ? Math.round((totals.weighted / totals.impressionsWithPosition) * 10) / 10
      : null
    : evidence?.position ?? null;
  const windowDays = evidence?.windowDays ?? brief?.pageQueryWindowDays ?? 28;
  const queryCount = brief?.pageQueryCount ?? 0;
  const hasMeasurement = measuredTotals || Boolean(evidence);
  // The stored summary explains why the row was flagged, in the finding's own words. The
  // numbers beside it are today's measurement, labelled as such, because the summary can
  // quote the ranking from the day it was written.
  const why =
    row.summary ??
    brief?.rationale ??
    (hasMeasurement
      ? `${impressions.toLocaleString("en-GB")} impressions and an average position of ${
          position != null ? `#${Math.round(position)}` : "not recorded"
        } over the last ${windowDays} days.`
      : "No measured search for this page yet.");

  return (
    <aside className="seo-preview" aria-label="Selected recommendation">
      <p className="preview-eyebrow">
        {PRIORITY_LABEL[priority]} · {kind.label} · {status.label}
      </p>
      <h2>{row.title}</h2>
      {row.pageUrl ? (
        <a className="preview-page" href={row.pageUrl} target="_blank" rel="noreferrer">
          {pagePath(row.pageUrl) || row.pageUrl} <span aria-hidden="true">↗</span>
        </a>
      ) : (
        <p className="preview-page">{row.newPage ? "A new page" : "Whole site"}</p>
      )}

      {briefFailed ? (
        <p className="preview-note">The full detail for this recommendation could not be loaded just now. The row is still open.</p>
      ) : null}

      <section className="preview-block">
        <span className="preview-label">Why it was flagged</span>
        <p>{why}</p>
      </section>

      <span className="preview-label">Measured now</span>
      <div className="preview-proof">
        <div>
          <b>{hasMeasurement ? impressions.toLocaleString("en-GB") : "—"}</b>
          <span>impressions</span>
        </div>
        <div>
          <b>{hasMeasurement ? clicks.toLocaleString("en-GB") : "—"}</b>
          <span>clicks</span>
        </div>
        <div>
          <b>{position != null ? `#${Math.round(position)}` : "—"}</b>
          <span>position</span>
        </div>
      </div>
      <p className="preview-source">Google Search Console · page total · last {windowDays} days</p>

      <section className="preview-block preview-do">
        <span className="preview-label">Do this</span>
        <p>{action ?? "No change has been recorded for this row yet."}</p>
      </section>

      <Link className="btn" href={detailHref}>
        Open full recommendation
        <span className="btn-arrow" aria-hidden="true">→</span>
      </Link>
      {editor ? (
        <div className="preview-send">
          <p>Editor destination: <strong>{editor.label}</strong></p>
          <ActionButton action={editor.send} label="Send to site editor" busy="Checking…" variant="quiet" />
        </div>
      ) : (
        <p className="preview-note">
          This recommendation can’t be sent from this view. Open it to check the change and its destination.
        </p>
      )}

      {brief && brief.pageQueries.length ? (
        <details className="preview-queries">
          <summary>See all {Math.max(queryCount, brief.pageQueries.length)} queries</summary>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Search</th>
                  <th className="num">Impressions</th>
                  <th className="num">Clicks</th>
                  <th className="num">Position</th>
                </tr>
              </thead>
              <tbody>
                {[...brief.pageQueries]
                  .sort((a, b) => b.impressions - a.impressions)
                  .slice(0, 8)
                  .map((query) => (
                    <tr key={query.query}>
                      <td>“{query.query}”</td>
                      <td className="num">{query.impressions.toLocaleString("en-GB")}</td>
                      <td className="num">{query.clicks.toLocaleString("en-GB")}</td>
                      <td className="num">{query.position != null ? `#${query.position.toFixed(1)}` : "—"}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </details>
      ) : null}
    </aside>
  );
}
