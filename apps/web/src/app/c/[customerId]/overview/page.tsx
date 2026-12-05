import Link from "next/link";
import { notFound } from "next/navigation";

import { ItemCard } from "@/components/item-card";
import { requireAccess } from "@/lib/auth";
import { countItems, readItems } from "@/lib/content";
import { listOpportunities, type OpportunityRow } from "@/lib/crawlseo";
import { db, isoDaysAgo } from "@/lib/db";
import { STATUS_LABEL, timeAgo } from "@/lib/format";
import { readBindings, readCustomer, readLanes, readLastCollected, readRuns } from "@/lib/views";

const PUBLISHED_DAYS = 30;

type WebsiteWork = { todo: OpportunityRow[]; todoTotal: number; done: OpportunityRow[]; error?: string };

async function websiteWork(projectId: string | undefined): Promise<WebsiteWork | null> {
  if (!projectId) return null;
  try {
    const [ready, delivered] = await Promise.all([
      listOpportunities(projectId, { limit: 40, status: "detected" }),
      listOpportunities(projectId, { limit: 5, status: "delivered" }),
    ]);
    const todo = ready.items.filter((row) => row.decisionReady);
    return { todo: todo.slice(0, 5), todoTotal: todo.length, done: delivered.items };
  } catch (error) {
    // Say CrawlSEO could not be read; an empty section would read as "nothing to do".
    return { todo: [], todoTotal: 0, done: [], error: error instanceof Error ? error.message : String(error) };
  }
}

export default async function HomePage({ params }: { params: Promise<{ customerId: string }> }) {
  const { customerId } = await params;
  await requireAccess(customerId);
  const database = await db();
  const all = customerId === "all";
  const customer = all ? null : await readCustomer(database, customerId);
  if (!all && !customer) notFound();
  const scope = all ? null : customerId;

  const [needsYou, published, comingUp, counts, lanes, collected, failedCycles, bindings] = await Promise.all([
    readItems(database, { customerId: scope, states: ["needs_you"], limit: 8, priority: true }),
    readItems(database, { customerId: scope, states: ["published"], sinceIso: isoDaysAgo(PUBLISHED_DAYS), limit: 9 }),
    readItems(database, { customerId: scope, states: ["ready", "in_progress"], limit: 6 }),
    countItems(database, { customerId: scope }),
    readLanes(database, scope),
    readLastCollected(database),
    readRuns(database, { customerId: scope, status: "failed", page: 1, perPage: 50 }),
    all ? Promise.resolve([]) : readBindings(database, customerId),
  ]);
  const website = await websiteWork(bindings.find((binding) => binding.system === "crawlseo_project")?.value);

  // A failed lane cycle in the last week is something to act on; older ones are history.
  const weekAgo = Date.now() - 7 * 86_400_000;
  const cycleStages = new Set(lanes.map((lane) => lane.cycleStage).filter(Boolean));
  const recentFailures = failedCycles.rows
    .filter((run) => cycleStages.has(run.stage) && Date.parse(run.startedAt ?? "") >= weekAgo)
    .slice(0, 5);

  const publishedCount = published.length;
  return (
    <>
      <h1>{customer ? customer.name : "All customers"}</h1>
      <p className="sub">
        {customer?.domain ? <>{customer.domain} · </> : null}data collected {timeAgo(collected)}
      </p>

      <div className="stats">
        <Link href={`/c/${customerId}/content?state=needs_you`} className="stat" data-tone={counts.needs_you ? "act" : undefined}>
          <b>{counts.needs_you ?? 0}</b> need you
        </Link>
        <Link href={`/c/${customerId}/content?state=published`} className="stat">
          <b>{counts.published ?? 0}</b> published
        </Link>
        <Link href={`/c/${customerId}/content?state=ready`} className="stat">
          <b>{counts.ready ?? 0}</b> made, waiting to go out
        </Link>
        <Link href={`/c/${customerId}/content?state=approved`} className="stat">
          <b>{counts.approved ?? 0}</b> approved ideas not made yet
        </Link>
        {counts.failed ? (
          <Link href={`/c/${customerId}/content?state=failed`} className="stat" data-tone="bad">
            <b>{counts.failed}</b> failed
          </Link>
        ) : null}
      </div>

      <h2>Needs you</h2>
      {needsYou.length === 0 && recentFailures.length === 0 && !website?.todo.length ? (
        <p className="empty">Nothing is waiting on a person.</p>
      ) : null}
      {recentFailures.length ? (
        <ul className="alerts">
          {recentFailures.map((run) => (
            <li key={run.id}>
              <span className="chip" data-status="failed">{STATUS_LABEL[run.status]}</span>{" "}
              <Link href={`/c/${customerId}/runs/${run.id}`}>
                {all && run.customerName ? `${run.customerName} · ` : ""}
                {run.lane} cycle {timeAgo(run.startedAt)}: {run.errorCode ?? "failed"}
                {run.summary ? ` — ${run.summary.slice(0, 140)}` : ""}
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="grid">
        {needsYou.map((item) => (
          <ItemCard key={item.id} item={item} showCustomer={all} />
        ))}
      </div>
      {(counts.needs_you ?? 0) > needsYou.length ? (
        <p>
          <Link href={`/c/${customerId}/content?state=needs_you`}>All {counts.needs_you} waiting on a person →</Link>
        </p>
      ) : null}

      {website ? (
        <>
          <h2>Website</h2>
          {website.error ? <p className="warning">CrawlSEO could not be read: {website.error}</p> : null}
          <div className="two">
            <section>
              <h3 className="mini">To do · {website.todoTotal} ready to act on</h3>
              {website.todo.length === 0 ? (
                <p className="empty">No change is ready to act on.</p>
              ) : (
                <ol className="worklist">
                  {website.todo.map((row) => (
                    <li key={row.id}>
                      <Link href={`/c/${customerId}/opportunities/${row.id}`}>{row.title}</Link>
                      {row.pageUrl ? <div className="note">{row.pageUrl.replace(/^https?:\/\/[^/]+/, "") || "/"}</div> : null}
                    </li>
                  ))}
                </ol>
              )}
            </section>
            <section>
              <h3 className="mini">Done</h3>
              {website.done.length === 0 ? (
                <p className="empty">No delivered change is recorded.</p>
              ) : (
                <ul className="worklist">
                  {website.done.map((row) => (
                    <li key={row.id}>
                      <Link href={`/c/${customerId}/opportunities/${row.id}`}>{row.title}</Link>
                      {row.pageUrl ? <div className="note">{row.pageUrl.replace(/^https?:\/\/[^/]+/, "") || "/"}</div> : null}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </>
      ) : null}

      <h2>Published in the last {PUBLISHED_DAYS} days</h2>
      {publishedCount === 0 ? <p className="empty">Nothing was published in the last {PUBLISHED_DAYS} days.</p> : null}
      <div className="grid">
        {published.map((item) => (
          <ItemCard key={item.id} item={item} showCustomer={all} />
        ))}
      </div>
      <p>
        <Link href={`/c/${customerId}/content?state=published`}>Everything published →</Link>
      </p>

      {comingUp.length ? (
        <>
          <h2>Coming up</h2>
          <div className="grid">
            {comingUp.map((item) => (
              <ItemCard key={item.id} item={item} showCustomer={all} />
            ))}
          </div>
        </>
      ) : null}

      <h2>Lanes</h2>
      <table>
        <thead>
          <tr>
            <th>Lane</th>
            <th>Last cycle</th>
            <th>Clock</th>
          </tr>
        </thead>
        <tbody>
          {lanes.map((lane) => (
            <tr key={lane.id}>
              <td>
                <Link href={`/c/${customerId}/runs?lane=${lane.id}${lane.cycleStage ? `&stage=${lane.cycleStage}` : ""}`}>{lane.name}</Link>
              </td>
              <td>
                {lane.lastStatus ? (
                  <>
                    <span className="chip" data-status={lane.lastStatus}>{STATUS_LABEL[lane.lastStatus] ?? lane.lastStatus}</span>{" "}
                    <span className="note">{timeAgo(lane.lastStartedAt)}</span>
                  </>
                ) : (
                  <span className="note">no run recorded</span>
                )}
              </td>
              <td className="note">{lane.scheduleText ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
