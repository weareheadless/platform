import Link from "next/link";

import { requireAccess } from "@/lib/auth";
import {
  CONTENT_KINDS,
  countContentJobs,
  listContentJobs,
  latestActionNeeded,
  plainJobReason,
  type ContentJobListItem,
  type ContentKind,
  type JobState,
} from "@/lib/content-jobs";
import { db } from "@/lib/db";
import { shortTime } from "@/lib/format";
import { KIND_LABEL, OUTCOME_LABEL, STATE_LABEL, outcomeTone } from "@/lib/content-job-labels";
import { describeSchedule } from "@/lib/content-job-schedule";
import "@/components/operations-workspace.css";

const PER_PAGE = 25;

function isKind(value: string | undefined): value is ContentKind {
  return Boolean(value && (CONTENT_KINDS as readonly string[]).includes(value));
}

function isState(value: string | undefined): value is JobState {
  return value === "active" || value === "paused" || value === "archived";
}

/** The work view: what was asked for, when it next runs, and what needs a person. */
export default async function JobsPage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<{ kind?: string; state?: string; page?: string }>;
}) {
  const { customerId } = await params;
  await requireAccess(customerId);
  const query = await searchParams;
  const kind = isKind(query.kind) ? query.kind : undefined;
  const state = isState(query.state) ? query.state : undefined;
  const page = Math.max(1, Number(query.page ?? "1") || 1);
  const scope = customerId === "all" ? null : customerId;

  const database = await db();
  const [jobs, totals, byState, byKind] = await Promise.all([
    listContentJobs(database, { customerId: scope, contentKind: kind, state, limit: PER_PAGE, offset: (page - 1) * PER_PAGE }),
    countContentJobs(database, { customerId: scope, contentKind: kind, state }),
    countContentJobs(database, { customerId: scope, contentKind: kind }),
    countContentJobs(database, { customerId: scope, state }),
  ]);
  const pages = Math.max(1, Math.ceil(totals.total / PER_PAGE));

  const href = (changes: Record<string, string | undefined>) => {
    const next = new URLSearchParams();
    for (const [key, value] of Object.entries({ kind, state, page: String(page), ...changes })) if (value) next.set(key, value);
    return `/c/${customerId}/jobs?${next.toString()}`;
  };

  return (
    <div className="ops-workspace">
      <header className="ops-head">
        <div>
          <h1>Jobs</h1>
          <p className="ops-muted">
            {totals.total} {totals.total === 1 ? "job" : "jobs"} · {byState.byState.active ?? 0} active · {byState.byState.paused ?? 0} paused
          </p>
        </div>
        <p className="ops-muted">A job is the request; each execution is one attempt to do it.</p>
      </header>

      <nav className="ops-filter-tabs" aria-label="Job state">
        <Link href={href({ state: undefined, page: undefined })} aria-current={!state ? "page" : undefined}>
          All <span className="ops-muted">{byState.total}</span>
        </Link>
        {(["active", "paused", "archived"] as const).map((value) => (
          <Link key={value} href={href({ state: value, page: undefined })} aria-current={state === value ? "page" : undefined}>
            {STATE_LABEL[value]} <span className="ops-muted">{byState.byState[value] ?? 0}</span>
          </Link>
        ))}
      </nav>

      <form className="ops-filters" action={`/c/${customerId}/jobs`} method="get">
        {state ? <input type="hidden" name="state" value={state} /> : null}
        <label>
          Kind
          <select name="kind" defaultValue={kind ?? ""}>
            <option value="">All kinds</option>
            {CONTENT_KINDS.map((value) => (
              <option key={value} value={value}>
                {KIND_LABEL[value]} ({byKind.byKind[value] ?? 0})
              </option>
            ))}
          </select>
        </label>
        <button type="submit">Apply</button>
        {kind ? <Link href={href({ kind: undefined, page: undefined })}>Clear kind</Link> : null}
      </form>

      <div className="ops-range">
        <span>{totals.total ? `${(page - 1) * PER_PAGE + 1}–${Math.min(page * PER_PAGE, totals.total)} of ${totals.total}` : "0 jobs"}</span>
        <span>Newest due first</span>
      </div>

      {jobs.length === 0 ? (
        <p className="ops-empty">{totals.total ? "No jobs on this page." : "No jobs match these filters. A content job is created from the assistant or from a content workflow."}</p>
      ) : (
        <>
          <div className="ops-table-wrap ops-desktop-list">
            <table className="ops-table">
              <thead>
                <tr>
                  <th>Job</th>
                  <th>Kind</th>
                  <th>Destination</th>
                  <th>Schedule</th>
                  <th>Next run</th>
                  <th>Latest outcome</th>
                  <th>Action needed</th>
                </tr>
              </thead>
              <tbody>
                {jobs.map((job) => (
                  <tr key={job.id}>
                    <td><JobLink customerId={customerId} job={job} /></td>
                    <td>{KIND_LABEL[job.contentKind]}</td>
                    <td className="ops-mono">{job.destinationRef}</td>
                    <td>{describeSchedule(job.schedule)}</td>
                    <td className="ops-mono">{job.nextDueAt ? shortTime(job.nextDueAt) : "—"}</td>
                    <td><JobOutcome job={job} /></td>
                    <td>{latestActionNeeded(job) ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="ops-mobile-list">
            {jobs.map((job) => (
              <article className="ops-run-card" key={job.id}>
                <div className="ops-run-card-top">
                  <span>{KIND_LABEL[job.contentKind]} · {job.state}</span>
                  <JobOutcome job={job} />
                </div>
                <Link className="ops-run-summary" href={`/c/${customerId}/jobs/${job.id}`}>{job.subject ?? job.instruction}</Link>
                <p className="ops-run-customer">{describeSchedule(job.schedule)}</p>
                <p className="ops-muted">Next: {job.nextDueAt ? shortTime(job.nextDueAt) : "—"}</p>
                {latestActionNeeded(job) ? <p className="ops-muted">{latestActionNeeded(job)}</p> : null}
              </article>
            ))}
          </div>
        </>
      )}

      {pages > 1 ? (
        <nav className="ops-pagination" aria-label="Job pages">
          <span>Page {page} of {pages}</span>
          <span>
            {page > 1 ? <Link href={href({ page: String(page - 1) })}>← Previous</Link> : null}
            {page < pages ? <Link href={href({ page: String(page + 1) })}>Next →</Link> : null}
          </span>
        </nav>
      ) : null}
    </div>
  );
}

function JobLink({ customerId, job }: { customerId: string; job: ContentJobListItem }) {
  return (
    <Link href={`/c/${customerId}/jobs/${job.id}`}>
      {job.subject ?? job.instruction}
      {job.subject ? <small>{job.instruction}</small> : null}
    </Link>
  );
}

function JobOutcome({ job }: { job: ContentJobListItem }) {
  if (!job.latestOutcome) return <span className="ops-status" data-status="unknown">Not run</span>;
  return (
    <span className="ops-status" data-status={outcomeTone(job.latestOutcome)}>
      {OUTCOME_LABEL[job.latestOutcome] ?? job.latestOutcome}
      {job.latestReasonCode ? <small>{plainJobReason(job.latestReasonCode)}</small> : null}
    </span>
  );
}
