import Link from "next/link";
import { notFound } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { STATUS_LABEL, shortTime } from "@/lib/format";
import { readRun } from "@/lib/views";
import "@/components/operations-workspace.css";

export default async function RunPage({ params }: { params: Promise<{ customerId: string; runId: string }> }) {
  const { customerId, runId } = await params;
  await requireAccess(customerId);
  const database = await db();
  const run = await readRun(database, runId);
  if (!run) notFound();

  return (
    <div className="ops-workspace">
      <nav className="ops-breadcrumb"><Link href={`/c/${customerId}/runs`}>← Activity</Link><span>/</span><span>{run.lane} · {run.stage}</span></nav>
      <header className="ops-head ops-detail-head"><div><p className="ops-kicker">{run.customerName ?? "Unmapped"} / {run.lane} / {run.stage}</p><h1>{run.summary ?? run.errorCode ?? "Run detail"}</h1></div><span className="ops-status" data-status={run.status}>{STATUS_LABEL[run.status] ?? run.status}</span></header>
      {run.errorDetail ? <section className="ops-result" data-tone="error"><b>{run.errorCode ?? "Recorded error"}</b><p>{run.errorDetail}</p></section> : <section className="ops-result"><b>Reported outcome · {STATUS_LABEL[run.status] ?? run.status}</b><p>{run.artifacts.length ? "Output checks below show the recorded artifact status." : "No output artifacts were recorded."}</p></section>}
      <div className="ops-detail-grid"><section className="ops-section"><div className="ops-section-title"><h2>Outputs</h2><span>{run.artifacts.length} recorded</span></div>
      {run.artifacts.length === 0 ? <p className="ops-empty">No artifact was recorded for this run.</p> : <div className="ops-table-wrap"><table className="ops-table"><thead><tr><th>Kind</th><th>Label</th><th>Destination</th><th>Live check</th></tr></thead><tbody>{run.artifacts.map((artifact, index) => <tr key={`${artifact.kind}-${index}`}><td>{artifact.kind}</td><td>{artifact.label ?? "—"}</td><td className="ops-break">{artifact.url ? <a href={artifact.url} rel="noreferrer">{artifact.url}</a> : artifact.externalId ?? "—"}</td><td>{artifact.liveStatus == null ? "Not checked" : <><b>{artifact.liveStatus}</b>{artifact.liveLocation ? <div className="ops-mono ops-break">↳ {artifact.liveLocation}</div> : null}<small>Checked {shortTime(artifact.checkedAt)}</small></>}</td></tr>)}</tbody></table></div>}
      {run.artifacts.some((a) => a.liveStatus != null && a.liveStatus >= 300 && a.liveStatus < 400) ? <p className="ops-warning">At least one output redirects; review its destination separately from the reported run outcome.</p> : null}
      </section><aside className="ops-facts"><h2>Run facts</h2><dl><dt>Started</dt><dd>{shortTime(run.startedAt)}</dd><dt>Finished</dt><dd>{shortTime(run.finishedAt)}</dd><dt>Trigger</dt><dd>{run.trigger}</dd><dt>Source</dt><dd className="ops-break">{run.source}</dd><dt>Reference</dt><dd className="ops-mono ops-break">{run.sourceRef}</dd><dt>Customer key</dt><dd className="ops-mono ops-break">{run.customerKey}</dd><dt>Collected</dt><dd>{shortTime(run.observedAt)}</dd><dt>Cost</dt><dd>{run.costMicros == null ? "Not recorded" : `${(run.costMicros / 1_000_000).toFixed(2)} USD`}</dd></dl></aside></div>

      {run.raw ? (
        <details className="ops-raw"><summary>Raw output <span>Recorded source text</span></summary><pre>{run.raw}</pre></details>
      ) : null}
    </div>
  );
}
