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
import { SeoPreview } from "@/components/seo-preview";
import { SeoRow } from "@/components/seo-board";
import { SeoPlanBoard } from "@/components/seo-plan-board";
import { SiteChoice } from "@/components/site-choice";
import { implementIdeaAction } from "../opportunities/implement-action";
import { readCrawlseoRefs } from "@/lib/crawlseo-refs";
import { resolveDashboardSiteSelection } from "@/lib/dashboard-site-selection";
import { exactSeoPlanSite } from "@/lib/seo-plan-site";
import { listSitesForSwitcher, readSiteForPage } from "@/lib/sites";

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
  { id: "all", label: "Everything", empty: "Nothing has been found for this project yet." },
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

function detailHref(customerId: string, row: OpportunityRow, siteId: string | null): string {
  const carried = new URLSearchParams();
  if (siteId) carried.set("marketingSite", siteId);
  if (row.type) carried.set("kind", row.type);
  if (row.evidenceClass) carried.set("evidence", row.evidenceClass);
  const search = carried.toString();
  return `/c/${customerId}/opportunities/${row.id}${search ? `?${search}` : ""}`;
}

export default async function SeoPage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<{
    siteId?: string | string[];
    marketingSite?: string | string[];
    view?: string;
    tab?: string;
    kind?: string;
    cursor?: string;
    focus?: string;
    sort?: string;
    plan_notice?: string;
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
  const sites = await listSitesForSwitcher(database, customerId);
  const selection = resolveDashboardSiteSelection(sites.map((site) => site.id), query.siteId ?? query.marketingSite);
  const planNotice =
    query.plan_notice === "refused"
      ? "The decision could not be saved in CrawlSEO. Nothing changed here; try again."
      : query.plan_notice === "no-site"
        ? "This plan no longer points to a connected website. The decision was not sent."
        : null;
  const notice = planNotice ? <p className="seo-plan-notice" role="status">{planNotice}</p> : null;
  if (!selection.ok) {
    return <><SiteChoice customerId={customerId} section="seo" sites={sites} />{notice}</>;
  }
  const { siteId } = selection;
  const site = sites.find((entry) => entry.id === siteId);
  const header = (
    <header className="head">
      <h1>SEO</h1>
      {site ? <p className="meta">Plan for {site.domain || site.url || site.name || site.id}</p> : null}
    </header>
  );
  const refs = await readCrawlseoRefs(database, customerId);
  const projectId = refs.project;

  if (!projectId) {
    return (
      <>
        {header}
        {notice}
        <p className="empty big">
          This site isn&apos;t connected to our search research yet. When it is, every recommendation we find lands here.
        </p>
      </>
    );
  }

  const planSite = siteId === null ? null : exactSeoPlanSite(refs, customerId, siteId);
  // An empty switcher can also mean a retired account. The legacy project lookup is read-only
  // and only for a project with no dashboard website and no named registration.
  const legacy = siteId === null && refs.site(null) === projectId && !(await database
    .prepare("SELECT 1 FROM sites WHERE customer_id = ?1 LIMIT 1")
    .bind(customerId).first());
  const planRef = legacy ? projectId : planSite?.siteRef;
  let board: CrawlseoPlanBoard | null = null;
  let planError = false;
  if (planRef) {
    try {
      board = (await readPlanBoard(planRef)).board;
    } catch (error) {
      planError = !(legacy && error instanceof CrawlSeoHttpError && error.status === 404);
    }
  }
  const planSection = planError ? (
    <section className="seo-plan" aria-labelledby="seo-plan-heading">
      <h2 id="seo-plan-heading">Board</h2>
      <p className="heads-up">
        We couldn&apos;t load your plan board just now. Try again in a minute.
      </p>
    </section>
  ) : board ? (
    <SeoPlanBoard customerId={customerId} board={board} planSite={planSite} />
  ) : (
    <section className="seo-plan" aria-labelledby="seo-plan-heading">
      <h2 id="seo-plan-heading">Board</h2>
      <p className="empty">No CrawlSEO site is connected {site ? "for this website" : "for this account"} yet, so there is no plan to show.</p>
    </section>
  );

  const view: ViewId = VIEWS.find((entry) => entry.id === (query.view ?? LEGACY[query.tab ?? ""]))?.id ?? "open";
  const kind = typeof query.kind === "string" && query.kind ? query.kind : undefined;
  const sort: SeoSort = SEO_SORTS.find((entry) => entry.id === query.sort)?.id ?? "priority";

  let list: OpportunityList;
  try {
    list = await listOpportunities(projectId, filtersFor(view, kind, query.cursor));
  } catch (error) {
    const refused = error instanceof CrawlSeoHttpError && error.refused;
    return (
      <>
        {header}
        {notice}
        {planSection}
        <h2>Project-wide recommendations</h2>
        {refused ? (
          <p className="heads-up">
            Search recommendations are not available for this project yet.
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
  const items = sortOpportunities(matched, sort);

  const base = `/c/${customerId}/seo`;
  const href = (next: { view?: ViewId; kind?: string | null; cursor?: string; focus?: string | null; sort?: SeoSort }) => {
    const search = new URLSearchParams();
    if (siteId) search.set("marketingSite", siteId);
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
      brief = await readBrief(projectId, focused.id);
    } catch {
      briefFailed = true;
    }
  }
  // The list is project-wide. A row can still point at a sibling or have changed
  // since the list was generated. Only the brief's current destination can be sent.
  const destination = siteId && focused?.decisionReady && brief?.action && brief.successMeasure &&
    brief.pageUrl && brief.pageUrl === focused.pageUrl
    ? await readSiteForPage(database, customerId, brief.pageUrl) : null;
  const editor = destination?.status === "ready" && destination.id === siteId ? destination : null;

  return (
    <>
      {header}
      {notice}
      {planSection}
      <header className="seo-header">
        <div className="seo-title">
          <h2>Project-wide recommendations</h2>
          <p className="seo-counts">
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
              <div><dt>Measured</dt><dd>Read from Search Console or Analytics.</dd></div>
              <div><dt>Checked</dt><dd>Seen directly in the page, crawl or site configuration.</dd></div>
              <div><dt>Estimated</dt><dd>Inferred from comparable pages or queries, not this page&apos;s own numbers.</dd></div>
              <div><dt>Unconfirmed</dt><dd>A reasoned proposal that still needs measurement.</dd></div>
            </dl>
          </details>
        </div>
      </header>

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
                  detailHref={detailHref(customerId, item, siteId)}
                />
              </li>
            ))}
          </ol>
          {focused ? (
            <SeoPreview
              row={focused}
              brief={brief}
              detailHref={detailHref(customerId, focused, siteId)}
              briefFailed={briefFailed}
              editor={editor ? {
                label: editor.domain || editor.url || editor.name || editor.id,
                send: implementIdeaAction.bind(null, customerId, focused.id, editor.id, [editor.id]),
              } : null}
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
