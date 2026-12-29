import Link from "next/link";
import "./evidence-workspace.css";

import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  CrawlSeoHttpError,
  listOpportunities,
  readBrief,
  readPlanBoard,
  type CrawlseoPlanBoard,
  type OpportunityList,
  type OpportunityRow,
} from "@/lib/crawlseo";
import { ideaKind } from "@/lib/plain";
import { SEO_SORTS, type SeoSort, sortOpportunities } from "@/lib/priority";
import { readBindings } from "@/lib/views";
import { SeoPreview } from "@/components/seo-preview";
import { SeoRow } from "@/components/seo-board";
import { SeoPlanBoard } from "@/components/seo-plan-board";
import { implementIdeaAction } from "../opportunities/implement-action";
import { readCrawlseoRefs } from "@/lib/crawlseo-refs";
import { resolveDashboardSiteSelection } from "@/lib/dashboard-site-selection";

const PER_PAGE = 50;

/**
 * The board an owner works from: every open recommendation, strongest evidence first, with
 * the measurement behind it and the change beside it.
 *
 * "Priority" used to be a bare score and was usually "No score", which told a reader nothing.
 * It is now derived — Now, Next, Later, Unscored — from the evidence class, readiness and the
 * score, and every row shows the query the measurement was made from.
 */
const VIEWS = [
  { id: "open", label: "Open", empty: "Nothing is open. Every recommendation is done or set aside." },
  { id: "ready", label: "Ready", empty: "Nothing is ready to act on right now." },
  { id: "done", label: "Done", empty: "Nothing is finished yet." },
  { id: "all", label: "Everything", empty: "Nothing has been found for this site yet." },
] as const;

type ViewId = (typeof VIEWS)[number]["id"];

/** Old links said `tab=todo` / `tab=done` and `view=everything`; they still land. */
const LEGACY: Record<string, ViewId> = { todo: "open", done: "done", everything: "all", new: "open" };

function filtersFor(view: ViewId, kind: string | undefined, cursor: string | undefined) {
  return {
    limit: PER_PAGE,
    cursor,
    type: kind,
    ...(view === "open" ? { open: true } : {}),
    ...(view === "ready" ? { ready: true } : {}),
    ...(view === "done" ? { status: "delivered" } : {}),
  };
}

function detailHref(customerId: string, row: OpportunityRow, localSiteId: string | null): string {
  const carried = new URLSearchParams();
  if (row.type) carried.set("kind", row.type);
  if (row.evidenceClass) carried.set("evidence", row.evidenceClass);
  if (localSiteId) carried.set("siteId", localSiteId);
  const search = carried.toString();
  return `/c/${customerId}/opportunities/${row.id}${search ? `?${search}` : ""}`;
}

export default async function SeoPage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<{
    view?: string;
    tab?: string;
    kind?: string;
    cursor?: string;
    focus?: string;
    sort?: string;
    plan_notice?: string;
    siteId?: string | string[];
  }>;
}) {
  const { customerId } = await params;
  await requireAccess(customerId);
  const query = await searchParams;

  if (customerId === "all") {
    return (
      <>
        <header className="head">
          <h1>SEO</h1>
        </header>
        <p className="empty">Choose a customer at the top to see their search recommendations.</p>
      </>
    );
  }

  const database = await db();
  const [bindings, customer, refs, siteRows] = await Promise.all([
    readBindings(database, customerId),
    database.prepare("SELECT domain FROM customers WHERE id = ?1").bind(customerId).first<{ domain: string | null }>(),
    readCrawlseoRefs(database, customerId),
    database.prepare("SELECT id, url FROM sites WHERE customer_id = ?1 ORDER BY created_at, id").bind(customerId).all<{ id: string; url: string }>(),
  ]);
  const ownedSites = siteRows.results ?? [];
  const selected = resolveDashboardSiteSelection(ownedSites.map((site) => site.id), query.siteId);
  const selectedSiteId = selected.ok ? selected.siteId : null;
  const projectId = refs.project ?? undefined;
  const displayUrl = ownedSites.find(site => site.id === selectedSiteId)?.url ?? (ownedSites.length <= 1 ? customer?.domain : null);
  const domain = displayUrl?.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/$/, "");

  if (!projectId) {
    return (
      <>
        <header className="head">
          <h1>SEO</h1>
        </header>
        <p className="empty big">
          This site isn&apos;t connected to our search research yet. When it is, every recommendation we find lands here.
        </p>
      </>
    );
  }

  // CrawlSEO's plan board, for the site the rest of the account reads. The board is CrawlSEO's
  // own order and wording; this page renders the answer and sends decisions back.
  const resolvedRef = selected.ok ? refs.site(selected.siteId) : null;
  const siteRef = selectedSiteId && resolvedRef === projectId ? null : resolvedRef;
  const selectionNotice = !selected.ok
    ? selected.reason === "ambiguous"
      ? "Choose a site before viewing or changing its SEO plan."
      : "That site is not available for this customer. Choose one of the listed sites."
    : ownedSites.length > 0 && !siteRef
      ? "This site is not connected to CrawlSEO yet. No other site was selected."
      : null;
  let board: CrawlseoPlanBoard | null = null;
  let planError = false;
  if (siteRef) {
    try {
      board = (await readPlanBoard(siteRef)).board;
    } catch (error) {
      // A project can exist before its first site. A missing registered site still needs attention.
      planError = !(siteRef === projectId && !siteRows.results?.length && error instanceof CrawlSeoHttpError && error.status === 404);
    }
  }
  const planNotice =
    query.plan_notice === "refused"
      ? "The decision could not be saved in CrawlSEO. Nothing changed here; try again."
      : query.plan_notice === "no-site"
        ? "No SEO site is connected for this account, so the decision was not sent."
        : query.plan_notice === "select-site"
          ? "Choose a site before making a plan decision."
        : null;
  const planSection = selectionNotice ? (
    <section className="seo-plan" aria-labelledby="seo-plan-heading">
      <h2 id="seo-plan-heading">Board</h2>
      <p className="heads-up" role="status">{selectionNotice}</p>
    </section>
  ) : planError ? (
    <section className="seo-plan" aria-labelledby="seo-plan-heading">
      <h2 id="seo-plan-heading">Board</h2>
      <p className="heads-up">
        We couldn&apos;t load your plan board just now. Try again in a minute.
      </p>
    </section>
  ) : board ? (
    <SeoPlanBoard customerId={customerId} localSiteId={selectedSiteId ?? undefined} board={board} notice={selectionNotice ?? planNotice} />
  ) : (
    <section className="seo-plan" aria-labelledby="seo-plan-heading">
      <h2 id="seo-plan-heading">Board</h2>
      <p className="empty">No CrawlSEO site is connected for this account yet, so there is no plan to show.</p>
    </section>
  );

  const view: ViewId = VIEWS.find((entry) => entry.id === (query.view ?? LEGACY[query.tab ?? ""]))?.id ?? "open";
  const kind = typeof query.kind === "string" && query.kind ? query.kind : undefined;
  const sort: SeoSort = SEO_SORTS.find((entry) => entry.id === query.sort)?.id ?? "priority";

  let list: OpportunityList;
  try {
    list = selectionNotice || !siteRef
      ? { items: [], total: 0, nextCursor: null }
      : await listOpportunities(projectId, { ...filtersFor(view, kind, query.cursor), siteId: siteRef });
  } catch (error) {
    const refused = error instanceof CrawlSeoHttpError && error.refused;
    return (
      <>
        <header className="head">
          <h1>SEO</h1>
        </header>
        {planSection}
        {refused ? (
          <p className="heads-up">
            Search recommendations are not connected for this site yet. CrawlSEO holds the project,
            but nothing is measuring the site, so there is nothing to read and nothing has been guessed.
          </p>
        ) : (
          <p className="heads-up">
            We couldn&apos;t load your search data just now. Try again in a minute.
          </p>
        )}
      </>
    );
  }

  const counts = list.counts;
  const total = counts?.total ?? list.total;
  const open = counts
    ? (counts.byStatus.detected ?? 0) + (counts.byStatus.accepted ?? 0) + (counts.byStatus.in_progress ?? 0)
    : view === "open"
      ? list.total
      : 0;
  const ready = counts?.ready ?? (view === "ready" ? list.total : 0);
  const done = counts ? (counts.byStatus.delivered ?? 0) + (counts.byStatus.closed ?? 0) : 0;
  const tally: Record<ViewId, number> = { open, ready, done, all: total };
  const kinds = Object.entries(counts?.byType ?? {}).sort((a, b) => b[1] - a[1]);
  // A CrawlSEO build that predates `open` ignores it; its counts are absent, so the check is
  // made here rather than trusted from the query.
  const matched =
    view === "open" && !counts
      ? list.items.filter((item) => ["detected", "accepted", "in_progress"].includes(item.status))
      : view === "ready" && !counts
        ? list.items.filter((item) => item.decisionReady)
        : list.items;
  // The API already applied the monthly review's order before pagination.
  const items = sort === "priority" ? matched : sortOpportunities(matched, sort);

  const base = `/c/${customerId}/seo`;
  const href = (next: { view?: ViewId; kind?: string | null; cursor?: string; focus?: string | null; sort?: SeoSort }) => {
    const search = new URLSearchParams();
    if (selectedSiteId) search.set("siteId", selectedSiteId);
    const nextView = next.view ?? view;
    if (nextView !== "open") search.set("view", nextView);
    const nextKind = next.kind === null ? undefined : next.kind ?? kind;
    if (nextKind) search.set("kind", nextKind);
    if (next.sort && next.sort !== "priority") search.set("sort", next.sort);
    else if (!next.sort && sort !== "priority") search.set("sort", sort);
    if (next.cursor) search.set("cursor", next.cursor);
    const nextFocus = next.focus === null ? undefined : next.focus;
    if (nextFocus) search.set("focus", nextFocus);
    const text = search.toString();
    return `${base}${text ? `?${text}` : ""}`;
  };

  const focused = items.find((item) => item.id === query.focus) ?? items[0] ?? null;
  let brief = null;
  let briefFailed = false;
  if (focused) {
    try {
      brief = await readBrief(projectId, focused.id, siteRef);
    } catch {
      briefFailed = true;
    }
  }

  return (
    <>
      <header className="seo-header">
        <div className="seo-title">
          <h1>SEO</h1>
          <p className="seo-counts">
            {domain ? <span className="seo-domain">{domain}</span> : null}
            <span>{open.toLocaleString("en-GB")} open</span>
            <span>{ready.toLocaleString("en-GB")} ready</span>
            <span>{done.toLocaleString("en-GB")} delivered</span>
          </p>
        </div>
        <div className="seo-tools">
          <details className="seo-sort">
            <summary>
              Sort: {SEO_SORTS.find((entry) => entry.id === sort)!.label} <span aria-hidden="true">⌄</span>
            </summary>
            <div className="seo-sort-menu">
              {SEO_SORTS.map((entry) => (
                <Link key={entry.id} href={href({ sort: entry.id, cursor: undefined, focus: null })} aria-current={entry.id === sort ? "page" : undefined}>
                  {entry.label}
                </Link>
              ))}
            </div>
          </details>
          <details className="seo-legend">
            <summary aria-label="How we know">?</summary>
            <dl>
              <div><dt>Measured</dt><dd>Read from Search Console or Analytics for this site.</dd></div>
              <div><dt>Checked</dt><dd>Seen directly in the page, crawl or site configuration.</dd></div>
              <div><dt>Estimated</dt><dd>Inferred from comparable pages or queries, not this page&apos;s own numbers.</dd></div>
              <div><dt>Unconfirmed</dt><dd>A reasoned proposal that still needs measurement.</dd></div>
            </dl>
          </details>
        </div>
      </header>

      {ownedSites.length > 1 || selectionNotice ? (
        <nav className="seo-site-choice" aria-label="Choose site">
          <span>Site:</span>
          {ownedSites.map((site) => (
            <Link key={site.id} href={`${base}?siteId=${encodeURIComponent(site.id)}`} aria-current={site.id === selectedSiteId ? "page" : undefined}>
              {site.url.replace(/^https?:\/\//, "").replace(/\/$/, "")}
            </Link>
          ))}
          {selectionNotice ? <span role="status">{selectionNotice}</span> : null}
        </nav>
      ) : null}

      {planSection}

      <nav className="filters recos-filters" aria-label="Show">
        {VIEWS.map((entry) => (
          <Link key={entry.id} href={href({ view: entry.id, focus: null, cursor: undefined })} aria-current={entry.id === view ? "page" : undefined}>
            {entry.label}
            <span className="filter-count">{tally[entry.id]}</span>
          </Link>
        ))}
        {kinds.length ? (
          <details className="filters-more">
            <summary>
              {kind ? ideaKind(kind).label : "Kind"} <span aria-hidden="true">⌄</span>
            </summary>
            <div className="filters-more-menu">
              {kind ? (
                <Link href={href({ kind: null, focus: null, cursor: undefined })}>
                  Every kind
                  <span className="filter-count">{total}</span>
                </Link>
              ) : null}
              {kinds.map(([type, count]) => (
                <Link key={type} href={href({ kind: type, focus: null, cursor: undefined })} aria-current={type === kind ? "page" : undefined}>
                  {ideaKind(type).label}
                  <span className="filter-count">{count}</span>
                </Link>
              ))}
            </div>
          </details>
        ) : null}
      </nav>

      {items.length === 0 ? (
        <p className="empty big">{VIEWS.find((entry) => entry.id === view)!.empty}</p>
      ) : (
        <div className="seo-board">
          <ol className="seo-list" aria-label="Recommendations">
            {items.map((item) => (
              <li key={item.id}>
                <SeoRow
                  row={item}
                  focused={focused?.id === item.id}
                  focusHref={href({ focus: item.id })}
                  detailHref={detailHref(customerId, item, selectedSiteId)}
                />
              </li>
            ))}
          </ol>
          {focused ? (
            <SeoPreview
              row={focused}
              brief={brief}
              detailHref={detailHref(customerId, focused, selectedSiteId)}
              briefFailed={briefFailed}
              send={focused.decisionReady && selected.ok ? implementIdeaAction.bind(null, customerId, focused.id, selectedSiteId ?? undefined) : null}
            />
          ) : null}
        </div>
      )}

      {list.nextCursor ? (
        <p className="pager">
          <span className="muted">
            {items.length} visible on this page · {list.total.toLocaleString("en-GB")} recommendations in this view
          </span>
          <Link href={href({ cursor: list.nextCursor })}>Show more →</Link>
        </p>
      ) : null}
    </>
  );
}
