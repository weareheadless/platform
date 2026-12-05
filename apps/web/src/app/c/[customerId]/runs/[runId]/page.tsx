import Link from "next/link";
import { notFound } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { STATUS_LABEL, shortTime } from "@/lib/format";
import { readRun } from "@/lib/views";

export default async function RunPage({ params }: { params: Promise<{ customerId: string; runId: string }> }) {
  const { customerId, runId } = await params;
  await requireAccess(customerId);
  const database = await db();
  const run = await readRun(database, runId);
  if (!run) notFound();

  return (
    <>
      <p className="note">
        <Link href={`/c/${customerId}/runs`}>← Activity</Link>
      </p>
      <h1>
        {run.customerName ?? "Unmapped"} · {run.lane} · {run.stage}
      </h1>
      <p className="muted">
        <span className="chip" data-status={run.status}>
          {STATUS_LABEL[run.status] ?? run.status}
        </span>{" "}
        {shortTime(run.startedAt)} → {shortTime(run.finishedAt)}
      </p>

      <dl className="facts">
        <dt>Trigger</dt>
        <dd>{run.trigger}</dd>
        <dt>Summary</dt>
        <dd>{run.summary ?? "not recorded"}</dd>
        <dt>Error</dt>
        <dd>
          {run.errorCode ?? "none recorded"}
          {run.errorDetail ? <pre className="prompt">{run.errorDetail}</pre> : null}
        </dd>
        <dt>Cost</dt>
        <dd>{run.costMicros == null ? "not recorded" : `${(run.costMicros / 1_000_000).toFixed(2)} USD`}</dd>
        <dt>Source</dt>
        <dd>
          {run.source} · {run.sourceRef}
        </dd>
        <dt>Customer key</dt>
        <dd>{run.customerKey}</dd>
        <dt>Collected</dt>
        <dd>{shortTime(run.observedAt)}</dd>
      </dl>

      <h2>Artifacts</h2>
      {run.artifacts.length === 0 ? (
        <p className="empty">No artifact was recorded for this run.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Kind</th>
              <th>Label</th>
              <th>Target</th>
              <th>Live check</th>
            </tr>
          </thead>
          <tbody>
            {run.artifacts.map((artifact, index) => (
              <tr key={`${artifact.kind}-${index}`}>
                <td>{artifact.kind}</td>
                <td>{artifact.label ?? "—"}</td>
                <td>
                  {artifact.url ? (
                    <a href={artifact.url} rel="noreferrer">
                      {artifact.url}
                    </a>
                  ) : (
                    artifact.externalId ?? "—"
                  )}
                </td>
                <td>
                  {artifact.liveStatus == null ? (
                    <span className="note">not checked</span>
                  ) : (
                    <>
                      {artifact.liveStatus}
                      {artifact.liveLocation ? ` → ${artifact.liveLocation}` : ""}
                      <div className="note">{shortTime(artifact.checkedAt)}</div>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {run.raw ? (
        <>
          <h2>Unreadable output</h2>
          <pre className="prompt">{run.raw}</pre>
        </>
      ) : null}
    </>
  );
}
