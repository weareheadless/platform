import Link from "next/link";

import { ItemCard } from "@/components/item-card";
import { requireAccess } from "@/lib/auth";
import { LANE_LABEL, STATE_LABEL, countItems, readItems } from "@/lib/content";
import { db } from "@/lib/db";

const PER_PAGE = 24;
const STATES = ["needs_you", "published", "ready", "in_progress", "approved", "failed", "unsent"];
const LANES = ["social", "articles", "newsletter"];

export default async function ContentPage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<{ state?: string; lane?: string; page?: string }>;
}) {
  const { customerId } = await params;
  await requireAccess(customerId);
  const query = await searchParams;
  const state = STATES.includes(query.state ?? "") ? query.state! : "published";
  const lane = LANES.includes(query.lane ?? "") ? query.lane : undefined;
  const page = Math.max(1, Number(query.page ?? "1") || 1);
  const scope = customerId === "all" ? null : customerId;

  const database = await db();
  const [counts, items] = await Promise.all([
    countItems(database, { customerId: scope, lane }),
    readItems(database, { customerId: scope, states: [state], lane, limit: PER_PAGE, offset: (page - 1) * PER_PAGE, priority: state === "needs_you" }),
  ]);
  const total = counts[state] ?? 0;

  const href = (changes: Record<string, string | undefined>) => {
    const next = new URLSearchParams();
    for (const [key, value] of Object.entries({ state, lane, ...changes })) if (value) next.set(key, value);
    return `/c/${customerId}/content?${next.toString()}`;
  };

  return (
    <>
      <h1>Content</h1>
      <p className="sub">Every post, article and newsletter the lanes made, as it is.</p>

      <nav className="filters">
        {STATES.map((value) => (
          <Link key={value} href={href({ state: value, page: undefined })} aria-current={value === state ? "page" : undefined}>
            {STATE_LABEL[value]} <span className="count">{counts[value] ?? 0}</span>
          </Link>
        ))}
      </nav>
      <nav className="filters small">
        <Link href={href({ lane: undefined, page: undefined })} aria-current={!lane ? "page" : undefined}>
          All lanes
        </Link>
        {LANES.map((value) => (
          <Link key={value} href={href({ lane: value, page: undefined })} aria-current={value === lane ? "page" : undefined}>
            {LANE_LABEL[value]}
          </Link>
        ))}
      </nav>

      {items.length === 0 ? <p className="empty">Nothing here.</p> : null}
      <div className="grid">
        {items.map((item) => (
          <ItemCard key={item.id} item={item} showCustomer={customerId === "all"} />
        ))}
      </div>

      {total > PER_PAGE ? (
        <p className="pager">
          {page > 1 ? <Link href={href({ page: String(page - 1) })}>← newer</Link> : null}
          <span className="note">
            {(page - 1) * PER_PAGE + 1}–{Math.min(page * PER_PAGE, total)} of {total}
          </span>
          {page * PER_PAGE < total ? <Link href={href({ page: String(page + 1) })}>older →</Link> : null}
        </p>
      ) : null}
    </>
  );
}
