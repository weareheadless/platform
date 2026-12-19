import Link from "next/link";
import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { STATUS_LABEL, shortTime } from "@/lib/format";
import { readRuns } from "@/lib/views";
import "@/components/operations-workspace.css";

const PER_PAGE = 50;
const LANES = ["website", "social", "articles", "newsletter"];
const STATUSES = ["running", "succeeded", "failed", "skipped", "waiting_human", "stalled", "unknown"];

export default async function RunsPage({ params, searchParams }: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<{ lane?: string; stage?: string; status?: string; unmapped?: string; page?: string }>;
}) {
  const { customerId } = await params;
  await requireAccess(customerId);
  const query = await searchParams;
  const page = Math.max(1, Number(query.page ?? "1") || 1);
  const unmapped = customerId === "all" && query.unmapped === "1";
  const { rows, total } = await readRuns(await db(), {
    customerId: customerId === "all" ? null : customerId,
    unmapped, lane: query.lane, stage: query.stage, status: query.status, page, perPage: PER_PAGE,
  });
  const pages = Math.max(1, Math.ceil(total / PER_PAGE));
  const link = (changes: Record<string, string | undefined>) => {
    const values = { lane: query.lane, stage: query.stage, status: query.status, unmapped: query.unmapped, page: String(page), ...changes };
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(values)) if (value) search.set(key, value);
    return `/c/${customerId}/runs?${search}`;
  };
  return <div className="ops-workspace">
    <header className="ops-head"><div><h1>Activity</h1></div><Link className="ops-quiet-link" href={`/c/${customerId}/overview`}>Channel overview ↗</Link></header>
    <form className="ops-filters" action={`/c/${customerId}/runs`} method="get">
      {unmapped ? <input type="hidden" name="unmapped" value="1" /> : null}
      <label>Lane<select name="lane" defaultValue={query.lane ?? ""}><option value="">All lanes</option>{LANES.map((lane) => <option key={lane}>{lane}</option>)}</select></label>
      <label>Status<select name="status" defaultValue={query.status ?? ""}><option value="">All outcomes</option>{STATUSES.map((status) => <option key={status} value={status}>{STATUS_LABEL[status] ?? status}</option>)}</select></label>
      <label>Stage<input name="stage" defaultValue={query.stage ?? ""} placeholder="Any stage" /></label>
      <button type="submit">Apply filters</button>
      {query.lane || query.status || query.stage || unmapped ? <Link href={`/c/${customerId}/runs`}>Clear all</Link> : null}
      {customerId === "all" ? <Link href={link({ unmapped: unmapped ? undefined : "1", page: "1" })}>{unmapped ? "All mapped + unmapped" : "Unmapped only"}</Link> : null}
    </form>
    <div className="ops-range"><span>{total ? `${(page - 1) * PER_PAGE + 1}–${Math.min(page * PER_PAGE, total)} of ${total} runs` : "0 runs"}</span><span>{query.stage ? `Stage: ${query.stage}` : "Newest first"}{unmapped ? " · Unmapped source keys" : ""}</span></div>
    {rows.length ? <>
    <div className="ops-table-wrap ops-desktop-list"><table className="ops-table"><thead><tr><th>Started</th>{customerId === "all" ? <th>Customer</th> : null}<th>Lane</th><th>Stage</th><th>Outcome</th><th>Summary</th><th>Error code</th></tr></thead><tbody>
      {rows.map((run) => <tr key={run.id}><td className="ops-mono">{shortTime(run.startedAt)}</td>{customerId === "all" ? <td>{run.customerName ?? <span className="ops-mono">{run.customerKey}</span>}</td> : null}<td>{run.lane}</td><td>{run.stage}</td><td><span className="ops-status" data-status={run.status}>{STATUS_LABEL[run.status] ?? run.status}</span></td><td><Link href={`/c/${customerId}/runs/${run.id}`}>{run.summary ?? "No summary recorded"}</Link></td><td className="ops-mono">{run.errorCode ?? "—"}</td></tr>)}
    </tbody></table></div>
    <div className="ops-mobile-list">{rows.map((run) => <article className="ops-run-card" key={run.id}>
      <div className="ops-run-card-top"><span>{run.lane} · {shortTime(run.startedAt)}</span><span className="ops-status" data-status={run.status}>{STATUS_LABEL[run.status] ?? run.status}</span></div>
      <Link className="ops-run-summary" href={`/c/${customerId}/runs/${run.id}`}>{run.summary ?? run.errorCode ?? "Run detail"}</Link>
      {customerId === "all" && run.customerName ? <p className="ops-run-customer">{run.customerName}</p> : null}
      <details><summary>Stage, source and identifiers</summary><dl>
        {customerId === "all" ? <><dt>Customer</dt><dd>{run.customerName ?? run.customerKey}</dd></> : null}
        <dt>Stage</dt><dd>{run.stage}</dd><dt>Error code</dt><dd>{run.errorCode ?? "Not recorded"}</dd><dt>Source</dt><dd>{run.source}</dd>
      </dl></details>
    </article>)}</div>
    </> : <p className="ops-empty">{total ? "No runs on this page." : "No runs match these filters."}</p>}
    {pages > 1 ? <nav className="ops-pagination" aria-label="Activity pages"><span>Page {page} of {pages}</span><span>{page > 1 ? <Link href={link({ page: String(page - 1) })}>← Previous</Link> : null}{page < pages ? <Link href={link({ page: String(page + 1) })}>Next →</Link> : null}</span></nav> : null}
  </div>;
}
