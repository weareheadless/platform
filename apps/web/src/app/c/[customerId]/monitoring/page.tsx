import Link from "next/link";
import { notFound } from "next/navigation";

import "@/components/operations-workspace.css";
import { requireAccess } from "@/lib/auth";
import { KIND_LABEL, OUTCOME_LABEL, outcomeTone } from "@/lib/content-job-labels";
import { plainJobReason } from "@/lib/content-jobs";
import { db } from "@/lib/db";
import { STATUS_LABEL, shortTime, timeAgo } from "@/lib/format";
import { readAgencyMonitoring, type MonitoringRow } from "@/lib/monitoring";

const MARKET_STATUS_LABEL: Record<string, string> = {
  requested: "Requested",
  running: "Running",
  completed: "Completed",
  completed_with_gaps: "Completed with gaps",
  failed: "Failed",
  skipped: "Skipped",
};

function marketTone(status: string): string {
  if (status === "completed") return "succeeded";
  if (status === "failed") return "failed";
  if (status === "requested" || status === "running") return "running";
  return "unknown";
}

function marketGaps(row: NonNullable<MonitoringRow["marketResearch"]>): string {
  if (row.status === "completed_with_gaps") return "Gaps: reported";
  if (row.status === "completed") return "Gaps: none recorded";
  return "Gaps: not recorded";
}

function DetailLinks({ customerId }: { customerId: string }) {
  return (
    <div className="ops-row-actions">
      <Link href={`/c/${customerId}/overview`}>Overview</Link>
      <Link href={`/c/${customerId}/jobs`}>Jobs</Link>
      <Link href={`/c/${customerId}/runs`}>Activity</Link>
      <Link href={`/c/${customerId}/updates`}>Research</Link>
      <Link href={`/c/${customerId}/analytics`}>Analytics</Link>
    </div>
  );
}

function MarketResearchCell({ row }: { row: MonitoringRow }) {
  const market = row.marketResearch;
  const base = `/c/${row.customerId}`;
  if (!market) {
    return (
      <>
        <span className="ops-status" data-status="unknown">Not recorded</span>
        <div><Link href={`${base}/updates`}>Market research →</Link></div>
      </>
    );
  }
  return (
    <>
      <div>
        <span className="ops-status" data-status={marketTone(market.status)}>
          {MARKET_STATUS_LABEL[market.status] ?? market.status}
        </span>
      </div>
      <div>
        {market.weekKey} · <span className="ops-mono">{shortTime(market.time)}</span> ({timeAgo(market.time)})
      </div>
      <small>{marketGaps(market)}</small>
      {market.scopeSource === "crawler_assumed" ? <small>topics from site crawl (unconfirmed)</small> : null}
      {market.reason ? <small>{market.reason}</small> : null}
      <div><Link href={`${base}/updates`}>Market research →</Link></div>
    </>
  );
}

function ContentJobsCell({ row }: { row: MonitoringRow }) {
  const base = `/c/${row.customerId}`;
  const jobRun = row.jobRun;
  const nextRun = row.nextRun;
  const reason = jobRun ? plainJobReason(jobRun.reasonCode) ?? jobRun.reasonCode : null;
  return (
    <>
      {jobRun ? (
        <>
          <div>
            <Link href={`${base}/jobs/${jobRun.jobId}`}>{jobRun.subject ?? jobRun.instruction}</Link>
          </div>
          <div>
            <span className="ops-status" data-status={outcomeTone(jobRun.outcome)}>
              {OUTCOME_LABEL[jobRun.outcome] ?? jobRun.outcome}
            </span>{" "}
            <span className="ops-muted">
              {(KIND_LABEL as Record<string, string>)[jobRun.kind] ?? jobRun.kind} ·{" "}
              {shortTime(jobRun.at)} ({timeAgo(jobRun.at)})
            </span>
          </div>
          {reason ? <small>{reason}</small> : null}
        </>
      ) : (
        <div className="ops-muted">No content job runs recorded</div>
      )}
      <div>
        Next run:{" "}
        {nextRun ? (
          <>
            <span className="ops-mono">{shortTime(nextRun.nextDueAt)}</span> ({timeAgo(nextRun.nextDueAt)}){" "}
            <Link href={`${base}/jobs/${nextRun.jobId}`}>{nextRun.subject ?? nextRun.instruction}</Link>
          </>
        ) : (
          "No scheduled job"
        )}
      </div>
      <div><Link href={`${base}/jobs`}>Jobs →</Link></div>
    </>
  );
}

function FailuresCell({ row }: { row: MonitoringRow }) {
  const failure = row.latestFailure;
  const base = `/c/${row.customerId}`;
  return (
    <>
      {failure ? (
        <>
          <div>
            <Link href={`${base}/runs/${failure.runId}`}>
              {failure.lane} · {failure.stage}
            </Link>
          </div>
          <div>
            <span className="ops-status" data-status={failure.status}>
              {STATUS_LABEL[failure.status] ?? failure.status}
            </span>{" "}
            <span className="ops-muted">{shortTime(failure.at)} ({timeAgo(failure.at)})</span>
          </div>
          <small>{failure.errorCode ?? failure.summary ?? "No detail recorded"}</small>
        </>
      ) : (
        <div className="ops-muted">No failure recorded</div>
      )}
      {row.failures14d > 0 ? <small>{row.failures14d} flagged / 14 d</small> : null}
      <div><Link href={`${base}/runs`}>Activity →</Link></div>
    </>
  );
}

function SitesAndLeadsCell({ row, uptimeLastAt }: { row: MonitoringRow; uptimeLastAt: string | null }) {
  return (
    <>
      {row.sitesDown.length ? row.sitesDown.map((site) => (
        <div key={site.siteId} className="ops-status" data-status="failed">
          <div>{site.url}</div>
          <small>down since {shortTime(site.since)} ({timeAgo(site.since)})</small>
          <small>{site.status !== null ? `HTTP ${site.status}` : site.error}</small>
        </div>
      )) : <div className="ops-muted">{uptimeLastAt ? "All sites up" : "Uptime not checked yet"}</div>}
      {row.leadsGaveUp14d > 0 && row.latestLeadGaveUp ? (
        <>
          <div>{row.leadsGaveUp14d} lead deliveries gave up / 14 d</div>
          <small>
            {row.latestLeadGaveUp.ability === "mail.deliver" ? "owner email" :
              row.latestLeadGaveUp.ability === "mail.deliver:ack" ? "visitor confirmation" : row.latestLeadGaveUp.ability}
            {" · "}{row.latestLeadGaveUp.siteId}
            {row.latestLeadGaveUp.error ? ` · ${row.latestLeadGaveUp.error}` : ""}
          </small>
        </>
      ) : null}
    </>
  );
}

function ProvisioningCell({ row }: { row: MonitoringRow }) {
  const base = `/c/${row.customerId}`;
  if (!row.provisioning.length) return <div className="ops-muted">No provisioning steps recorded</div>;
  return (
    <>
      {row.provisioning.map((step) => (
        <div key={step.step}>
          <span className="ops-status" data-status={step.state === "done" ? "succeeded" : step.state === "failed" || step.state === "blocked" ? "failed" : "running"}>
            {step.state}
          </span>{" "}
          <span className="ops-mono">{step.step}</span>
          {step.lastError ? <small>{step.lastError.slice(0, 200)}</small> : null}
        </div>
      ))}
      <div><Link href={`${base}/settings`}>Settings →</Link></div>
    </>
  );
}

function FreshnessCell({ row }: { row: MonitoringRow }) {
  const analytics = row.freshness.analytics;
  const base = `/c/${row.customerId}`;
  return (
    <>
      <div>
        Collector:{" "}
        {row.freshness.collectorAt ? (
          <>
            <span className="ops-mono">{shortTime(row.freshness.collectorAt)}</span> ({timeAgo(row.freshness.collectorAt)})
          </>
        ) : (
          "No collected rows"
        )}
      </div>
      <div>
        Analytics cache:{" "}
        {analytics.state === "cached" ? (
          <>
            <span className="ops-mono">{shortTime(analytics.fetchedAt)}</span> ({timeAgo(analytics.fetchedAt)})
            <small>
              GA4:{" "}
              {analytics.ga4ObservedAt ? (
                <>
                  <span className="ops-mono">{shortTime(analytics.ga4ObservedAt)}</span> ({timeAgo(analytics.ga4ObservedAt)})
                </>
              ) : (
                "not recorded"
              )}
            </small>
            <small>
              GSC:{" "}
              {analytics.gscObservedAt ? (
                <>
                  <span className="ops-mono">{shortTime(analytics.gscObservedAt)}</span> ({timeAgo(analytics.gscObservedAt)})
                </>
              ) : (
                "not recorded"
              )}
            </small>
          </>
        ) : analytics.state === "not-connected" ? (
          "Not connected"
        ) : (
          "No cached read"
        )}
      </div>
      <div><Link href={`${base}/analytics`}>Analytics →</Link></div>
    </>
  );
}

export default async function MonitoringPage({ params }: { params: Promise<{ customerId: string }> }) {
  const { customerId } = await params;
  const session = await requireAccess(customerId);
  if (customerId !== "all" || session.role !== "operator") notFound();

  const monitoring = await readAgencyMonitoring(await db());
  const collector = monitoring.collectorLastAt
    ? `${shortTime(monitoring.collectorLastAt)} (${timeAgo(monitoring.collectorLastAt)})`
    : "No collected rows";
  const analytics = monitoring.analyticsLastAt
    ? `${shortTime(monitoring.analyticsLastAt)} (${timeAgo(monitoring.analyticsLastAt)})`
    : "No cached reads";
  const uptime = monitoring.uptimeLastAt
    ? `${shortTime(monitoring.uptimeLastAt)} (${timeAgo(monitoring.uptimeLastAt)})`
    : "not checked yet";

  return (
    <div className="ops-workspace">
      <header className="ops-head">
        <div>
          <p className="ops-kicker">OPERATOR / ALL CUSTOMERS</p>
          <h1>Agency monitoring</h1>
          <p className="ops-muted">
            Read from D1 records only · Collector last recorded {collector} · Analytics cache last read {analytics} · Uptime last checked {uptime}
          </p>
          <p className="ops-muted">
            Reconciler {monitoring.reconciler ? `${shortTime(monitoring.reconciler.at)}: ${monitoring.reconciler.summary}` : "has not run yet"}
          </p>
        </div>
        <div className="ops-row-actions">
          <Link className="ops-quiet-link" href="/c/all/overview">← Channel overview</Link>
          <Link className="ops-quiet-link" href="/c/all/jobs">All jobs →</Link>
          <Link className="ops-quiet-link" href="/c/all/runs">Activity ledger →</Link>
        </div>
      </header>

      <section className="ops-section">
        <div className="ops-section-title">
          <h2>Customers</h2>
          <span>{monitoring.rows.length} {monitoring.rows.length === 1 ? "customer" : "customers"} · one row each</span>
        </div>
        <p className="ops-muted">
          Writer accounts:{" "}
          {"error" in monitoring.writerAccounts ? (
            <>Editorial did not answer ({monitoring.writerAccounts.error})</>
          ) : (
            monitoring.writerAccounts.items.map((account, index) => (
              <span key={`${account.name}-${index}`}>
                {index > 0 ? " · " : ""}
                <span
                  className="ops-status"
                  data-status={account.state === "exhausted" ? "failed" : account.state === "ok" ? "succeeded" : "unknown"}
                >
                  {account.state === "ok"
                    ? <>{account.name} ok{account.at ? ` (${timeAgo(account.at)})` : ""}</>
                    : account.state === "exhausted"
                      ? <>{account.name} out of credit (HTTP {account.httpStatus ?? "unknown"}){account.at ? ` (${timeAgo(account.at)})` : ""}</>
                      : <>{account.name} not used yet</>}
                </span>
              </span>
            ))
          )}
        </p>

        {monitoring.rows.length === 0 ? (
          <p className="ops-empty">No customers are recorded.</p>
        ) : (
          <>
            <div className="ops-table-wrap ops-desktop-list">
              <table className="ops-table">
                <thead>
                  <tr>
                    <th>Customer</th>
                    <th>Market research</th>
                    <th>Content jobs</th>
                    <th>Operational failures</th>
                    <th>Sites and leads</th>
                    <th>Freshness</th>
                    <th>Provisioning</th>
                    <th>Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {monitoring.rows.map((row) => (
                    <tr key={row.customerId}>
                      <td>
                        <Link href={`/c/${row.customerId}/overview`}><b>{row.customerName}</b></Link>
                        <div className="ops-muted">{row.customerDomain ?? row.customerId}</div>
                      </td>
                      <td><MarketResearchCell row={row} /></td>
                      <td><ContentJobsCell row={row} /></td>
                      <td><FailuresCell row={row} /></td>
                      <td><SitesAndLeadsCell row={row} uptimeLastAt={monitoring.uptimeLastAt} /></td>
                      <td><FreshnessCell row={row} /></td>
                      <td><ProvisioningCell row={row} /></td>
                      <td><DetailLinks customerId={row.customerId} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="ops-mobile-list">
              {monitoring.rows.map((row) => (
                <article className="ops-run-card" key={row.customerId}>
                  <div className="ops-run-card-top">
                    <Link href={`/c/${row.customerId}/overview`}>{row.customerName}</Link>
                    <span>{row.customerDomain ?? row.customerId}</span>
                  </div>
                  <p className="ops-run-customer"><b>Market research</b></p>
                  <div><MarketResearchCell row={row} /></div>
                  <p className="ops-run-customer"><b>Content jobs</b></p>
                  <div><ContentJobsCell row={row} /></div>
                  <p className="ops-run-customer"><b>Operational failures</b></p>
                  <div><FailuresCell row={row} /></div>
                  <p className="ops-run-customer"><b>Sites and leads</b></p>
                  <div><SitesAndLeadsCell row={row} uptimeLastAt={monitoring.uptimeLastAt} /></div>
                  <p className="ops-run-customer"><b>Provisioning</b></p>
                  <div><ProvisioningCell row={row} /></div>
                  <p className="ops-run-customer"><b>Freshness</b></p>
                  <div><FreshnessCell row={row} /></div>
                  <div><DetailLinks customerId={row.customerId} /></div>
                </article>
              ))}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
