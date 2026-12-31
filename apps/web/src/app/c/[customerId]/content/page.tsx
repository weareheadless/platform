import Link from "next/link";

import { ItemCard } from "@/components/item-card";
import { requireAccess } from "@/lib/auth";
import { countItems, readItems } from "@/lib/content";
import { LANES, VIEWS } from "@/lib/plain";
import { db } from "@/lib/db";
import { marketingReturnValues, withMarketingReturn, type MarketingReturnQuery } from "../marketing-return-context";
import "../seo/evidence-workspace.css";

const PER_PAGE = 24;
const LANE_IDS = ["social", "articles", "newsletter"];
/** The three an owner checks. Ideas and failures live under More until they are the question. */
const PRIMARY_VIEWS = ["waiting", "next", "published"];
/** Old links used one state each; they still land on the tab that holds it. */
const STATE_TO_VIEW: Record<string, string> = {
  needs_you: "waiting",
  published: "published",
  ready: "next",
  in_progress: "next",
  approved: "ideas",
  failed: "problems",
  unsent: "problems",
};

export default async function ContentPage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<MarketingReturnQuery & { view?: string; state?: string; lane?: string; page?: string }>;
}) {
  const { customerId } = await params;
  await requireAccess(customerId);
  const query = await searchParams;
  const returnValues = marketingReturnValues(customerId, query);
  const view = VIEWS.find((entry) => entry.id === (query.view ?? STATE_TO_VIEW[query.state ?? ""])) ?? VIEWS[0]!;
  const lane = LANE_IDS.includes(query.lane ?? "") ? query.lane : undefined;
  const page = Math.max(1, Number(query.page ?? "1") || 1);
  const scope = customerId === "all" ? null : customerId;

  const database = await db();
  const [counts, items] = await Promise.all([
    countItems(database, { customerId: scope, lane }),
    readItems(database, {
      customerId: scope,
      states: view.states,
      lane,
      limit: PER_PAGE,
      offset: (page - 1) * PER_PAGE,
      priority: view.id === "waiting",
    }),
  ]);
  const sum = (states: string[]) => states.reduce((total, state) => total + (counts[state] ?? 0), 0);
  const total = sum(view.states);

  const href = (changes: Record<string, string | undefined>) => {
    const next = new URLSearchParams();
    for (const [key, value] of Object.entries({ view: view.id, lane, ...changes })) if (value) next.set(key, value);
    return withMarketingReturn(`/c/${customerId}/content?${next.toString()}`, returnValues);
  };

  return (
    <>
      <header className="head evidence-heading">
        <h1>Posts &amp; emails</h1>
        <p className="meta">
          {sum(["published"])} published · {sum(["needs_you"])} need you · {sum(["ready", "in_progress"])} coming up
        </p>
      </header>

      <nav className="filters" aria-label="Show">
        {PRIMARY_VIEWS.map((id) => VIEWS.find((entry) => entry.id === id)).filter(Boolean).map((entry) => {
          const count = sum(entry!.states);
          return (
            <Link key={entry!.id} href={href({ view: entry!.id, page: undefined })} aria-current={entry!.id === view.id ? "page" : undefined}>
              {entry!.label}
              <span className="filter-count">{count}</span>
            </Link>
          );
        })}
        <details className="filters-more">
          <summary>{PRIMARY_VIEWS.includes(view.id) ? "More" : view.label}</summary>
          <div className="filters-more-menu">
            {VIEWS.filter((entry) => !PRIMARY_VIEWS.includes(entry.id)).map((entry) => (
              <Link key={entry.id} href={href({ view: entry.id, page: undefined })} aria-current={entry.id === view.id ? "page" : undefined}>
                {entry.label}
                <span className="filter-count">{sum(entry.states)}</span>
              </Link>
            ))}
            <p className="filters-more-label">Channel</p>
            <Link href={href({ lane: undefined, page: undefined })} aria-current={!lane ? "page" : undefined}>
              Everything
            </Link>
            {LANE_IDS.map((value) => (
              <Link key={value} href={href({ lane: value, page: undefined })} aria-current={value === lane ? "page" : undefined}>
                {LANES[value]?.name}
              </Link>
            ))}
          </div>
        </details>
      </nav>

      {items.length === 0 ? <p className="empty big">{view.empty}</p> : null}
      <div className="grid">
        {items.map((item) => (
          <ItemCard key={item.id} item={item} showCustomer={customerId === "all"} />
        ))}
      </div>

      {total > PER_PAGE ? (
        <p className="pager">
          {page > 1 ? <Link href={href({ page: String(page - 1) })}>← Newer</Link> : <span />}
          <span>
            {(page - 1) * PER_PAGE + 1}–{Math.min(page * PER_PAGE, total)} of {total}
          </span>
          {page * PER_PAGE < total ? <Link href={href({ page: String(page + 1) })}>Older →</Link> : <span />}
        </p>
      ) : null}
    </>
  );
}
