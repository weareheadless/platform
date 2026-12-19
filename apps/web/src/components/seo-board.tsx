"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";

import type { OpportunityRow } from "@/lib/crawlseo";
import { ideaKind, ideaStatus, pagePath } from "@/lib/plain";
import { PRIORITY_LABEL, evidenceSummary, priorityOf } from "@/lib/priority";

/**
 * One recommendation, as a row a person can scan.
 *
 * The row's link is the recommendation itself, so a phone tap opens it. On a wide screen a
 * plain click asks the server for the same page focused on this row instead, which updates
 * the preview without a reload; modifier-clicks keep the browser's own behaviour. Without
 * JavaScript the row is still a working link to the full recommendation.
 */
export function SeoRow({
  row,
  focusHref,
  detailHref,
  focused,
}: {
  row: OpportunityRow;
  focusHref: string;
  detailHref: string;
  focused: boolean;
}) {
  const router = useRouter();
  const priority = priorityOf(row);
  const status = ideaStatus(row.status);
  const kind = ideaKind(row.type);
  const place = row.newPage ? "New page" : pagePath(row.pageUrl) || "Whole site";
  return (
    <Link
      href={detailHref}
      className="seo-row"
      data-priority={priority}
      aria-current={focused ? "page" : undefined}
      title={row.title}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        if (!window.matchMedia("(min-width: 1024px)").matches) return;
        event.preventDefault();
        router.replace(focusHref, { scroll: false });
      }}
    >
      <span className="seo-priority" data-priority={priority}>
        <i className="priority-bars" data-priority={priority} aria-hidden="true">
          <b />
          <b />
          <b />
        </i>
        <span>{PRIORITY_LABEL[priority]}</span>
      </span>
      <span className="seo-row-main">
        <span className="seo-row-title">{row.title}</span>
        <span className="seo-row-evidence" data-measured={row.evidence ? "true" : undefined}>
          {evidenceSummary(row)}
        </span>
        <span className="seo-row-meta">
          {place} · {kind.label}
        </span>
      </span>
      <span className="seo-row-end">
        <span className="seo-status" data-tone={status.tone}>
          {status.label}
        </span>
        <span className="seo-chevron" aria-hidden="true">›</span>
      </span>
    </Link>
  );
}
