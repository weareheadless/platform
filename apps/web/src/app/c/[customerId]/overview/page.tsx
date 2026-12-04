import Link from "next/link";
import { notFound } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { timeAgo } from "@/lib/format";
import { readAttention, readCustomer, readLastCollected, readLanes } from "@/lib/views";
import { STATUS_LABEL } from "@/lib/format";

export default async function OverviewPage({ params }: { params: Promise<{ customerId: string }> }) {
  const { customerId } = await params;
  await requireAccess(customerId);
  const database = await db();
  const customer = customerId === "all" ? null : await readCustomer(database, customerId);
  if (customerId !== "all" && !customer) notFound();

  const lanes = await readLanes(database, customerId === "all" ? null : customerId);
  const attention = await readAttention(database, customerId === "all" ? null : customerId);
  const collected = await readLastCollected(database);

  return (
    <>
      <h1>{customer ? customer.name : "All customers"}</h1>
      <p className="sub">
        Collecting since {timeAgo(collected)} · {customer?.domain ?? `${lanes.length} lanes across every customer`}
      </p>

      <h2>Attention</h2>
      {attention.length === 0 ? (
        <p className="empty">Nothing needs a look from what the ledger holds.</p>
      ) : (
        <ul className="attention">
          {attention.map((item, index) => (
            <li key={`${item.kind}-${index}`}>
              <span className="chip" data-status={item.tone === "error" ? "failed" : item.tone === "info" ? "running" : "stalled"}>
                {item.kind}
              </span>{" "}
              <Link href={item.href}>{item.text}</Link>
            </li>
          ))}
        </ul>
      )}

      <h2>Lanes</h2>
      <table>
        <thead>
          <tr>
            <th>Lane</th>
            <th>Last run</th>
            <th>30 days</th>
            <th>Clock</th>
          </tr>
        </thead>
        <tbody>
          {lanes.map((lane) => (
            <tr key={lane.id}>
              <td>
                <Link href={`/c/${customerId}/runs?lane=${lane.id}${lane.cycleStage ? `&stage=${lane.cycleStage}` : ""}`}>{lane.name}</Link>
                <div className="note">{lane.description}</div>
              </td>
              <td>
                {lane.lastStatus ? (
                  <>
                    <span className="chip" data-status={lane.lastStatus}>
                      {STATUS_LABEL[lane.lastStatus] ?? lane.lastStatus}
                    </span>
                    <div className="note">
                      {timeAgo(lane.lastStartedAt)}
                      {lane.lastSummary ? ` · ${lane.lastSummary.slice(0, 90)}` : ""}
                    </div>
                  </>
                ) : (
                  <span className="note">no run recorded</span>
                )}
              </td>
              <td>
                {lane.runs30d} runs
                {lane.failed30d > 0 ? <div className="note">{lane.failed30d} failed or stalled</div> : null}
              </td>
              <td>
                {lane.configured ? (
                  <>
                    <div>{lane.scheduleText ?? "no schedule recorded"}</div>
                    <div className="note">
                      {lane.scheduleControlled ? "managed by the platform" : "runs on the box's own clock"}
                    </div>
                  </>
                ) : (
                  <span className="note">no config in phase 1: view only</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
