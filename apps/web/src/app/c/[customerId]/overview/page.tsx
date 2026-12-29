import Link from "next/link";
import { notFound } from "next/navigation";
import { ItemCard } from "@/components/item-card";
import "@/components/operations-workspace.css";
import { requireAccess } from "@/lib/auth";
import { readItems } from "@/lib/content";
import { listOpportunities, type OpportunityRow } from "@/lib/crawlseo";
import { db, isoDaysAgo } from "@/lib/db";
import { timeAgo } from "@/lib/format";
import { LANES, friendlySchedule, pagePath } from "@/lib/plain";
import { readAttention, readBindings, readCustomer, readLanes } from "@/lib/views";
import { readCrawlseoRefs } from "@/lib/crawlseo-refs";

export default async function OverviewPage({ params }: { params: Promise<{ customerId: string }> }) {
  const { customerId } = await params;
  await requireAccess(customerId);
  const database = await db();
  const all = customerId === "all";
  const customer = all ? null : await readCustomer(database, customerId);
  if (!all && !customer) notFound();
  const scope = all ? null : customerId;
  const [lanes, attention, published, upcoming, bindings] = await Promise.all([
    readLanes(database, scope),
    readAttention(database, scope),
    readItems(database, { customerId: scope, states: ["published"], sinceIso: isoDaysAgo(30), limit: 4 }),
    readItems(database, { customerId: scope, states: ["ready", "in_progress"], limit: 4 }),
    all ? Promise.resolve([]) : readBindings(database, customerId),
  ]);
  let suggestions: OpportunityRow[] = [];
  let suggestionError = false;
  const refs = all ? null : await readCrawlseoRefs(database, customerId);
  const projectId = refs?.project ?? undefined;
  if (projectId) {
    try {
      const result = await listOpportunities(projectId, { siteId: refs?.site(null), limit: 4, status: "detected" });
      suggestions = result.items.filter((item) => item.decisionReady).slice(0, 4);
    } catch { suggestionError = true; }
  }
  const base = `/c/${customerId}`;
  return <div className="ops-workspace">
    <header className="ops-head"><div><p className="ops-kicker">CHANNELS / LAST 30 DAYS</p><h1>{all ? "Every customer" : "Overview"}</h1></div><div className="ops-row-actions">{all ? <Link className="ops-quiet-link" href="/c/all/monitoring">Agency monitoring →</Link> : null}<Link className="ops-quiet-link" href={`${base}/runs`}>Open activity ledger →</Link></div></header>
    <section className="ops-section">
      <div className="ops-section-title"><h2>Channel status</h2><span>Observed run history and configured schedule</span></div>
      <div className="ops-table-wrap"><table className="ops-table"><thead><tr>{all ? <th>Latest customer id</th> : null}<th>Channel</th><th>Latest run</th><th>Runs · 30 days</th><th>Schedule</th></tr></thead><tbody>
        {lanes.filter((lane) => all || lane.configured || lane.enabled).map((lane) => {
          const problem = lane.lastStatus === "failed" || lane.lastStatus === "stalled" || lane.lastStatus === "unknown";
          return <tr key={lane.id}>{all ? <td>{lane.lastCustomerId ?? "Across customers"}</td> : null}<td><b>{LANES[lane.id]?.name ?? lane.name}</b><div className="ops-muted">{LANES[lane.id]?.what ?? lane.description}</div></td><td><span className="ops-status" data-status={lane.lastStatus ?? "unknown"}>{lane.lastStatus ? `${lane.lastStatus} · ${timeAgo(lane.lastStartedAt)}` : "No run recorded"}</span>{lane.lastSummary ? <div>{lane.lastSummary}</div> : null}{problem ? <Link href={`${base}/runs?lane=${lane.id}`}>Inspect runs →</Link> : null}</td><td className="ops-mono">{lane.runs30d} total · {lane.failed30d} flagged</td><td>{friendlySchedule(lane.scheduleText) ?? "Not recorded"}{lane.scheduleText ? <small>Runs on the box&apos;s own clock</small> : null}</td></tr>;
        })}
      </tbody></table></div>
    </section>
    <section className="ops-section" style={{ marginTop: 28 }}>
      <div className="ops-section-title"><h2>Attention</h2><span>Recorded exceptions and unresolved items</span></div>
      {attention.length ? <ul className="ops-attention">{attention.map((item, i) => <li key={`${item.href}-${i}`} data-tone={item.tone}><span className="ops-attention-mark" aria-hidden="true">•</span><Link href={item.href}>{item.text}</Link></li>)}</ul> : <p className="ops-empty">No attention items are recorded.</p>}
    </section>
    <div className="ops-overview-lower">
      <section className="ops-section"><div className="ops-section-title"><h2>Published · 30 days</h2><Link href={`${base}/content?view=published`}>All published →</Link></div>{published.length ? <div className="grid">{published.map((item) => <ItemCard key={item.id} item={item} showCustomer={all} />)}</div> : <p className="ops-muted">No published items recorded in the last 30 days.</p>}</section>
      <section className="ops-section"><div className="ops-section-title"><h2>Coming up</h2><Link href={`${base}/content?view=next`}>All upcoming →</Link></div>{upcoming.length ? <div className="grid">{upcoming.map((item) => <ItemCard key={item.id} item={item} showCustomer={all} />)}</div> : <p className="ops-muted">No upcoming output recorded.</p>}</section>
    </div>
    {!all ? <section className="ops-section" style={{ marginTop: 26 }}><div className="ops-section-title"><h2>Website recommendations</h2><Link href={`${base}/seo`}>Open recommendations →</Link></div>{suggestionError ? <p className="ops-muted">Recommendation data could not be read right now.</p> : suggestions.length ? <ul className="ops-suggestions">{suggestions.map((row) => <li key={row.id}><Link href={`${base}/opportunities/${row.id}`}>{row.title}<small>{row.newPage ? "New page" : pagePath(row.pageUrl)}</small></Link></li>)}</ul> : <p className="ops-muted">{projectId ? "No ready recommendations in this view." : "This account is not connected to CrawlSEO."}</p>}</section> : null}
  </div>;
}
