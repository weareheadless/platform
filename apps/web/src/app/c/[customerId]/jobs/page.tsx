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
import { toggleContentJobScheduleAction } from "./actions";
import "@/components/operations-workspace.css";

const PER_PAGE = 25;

function isKind(value: string | undefined): value is ContentKind {
  return Boolean(value && (CONTENT_KINDS as readonly string[]).includes(value));
}

function isState(value: string | undefined): value is JobState {
  return value === "active" || value === "paused" || value === "archived";
}

/**
 * The work view: what was asked for, when it next runs, and what needs a person.
 *
 * Two views of the same records. `Schedules` keeps only the jobs that carry a schedule and
 * offers the switch inline, because turning one off should not mean opening every job; a manual
 * job has nothing to switch, so it never appears there.
 */
export default async function JobsPage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<{ kind?: string; state?: string; page?: string; view?: string }>;
}) {
  const { customerId } = await params;
  await requireAccess(customerId);
  const query = await searchParams;
  const view = query.view === "schedules" ? "schedules" : "jobs";
  const kind = isKind(query.kind) ? query.kind : undefined;
  // A schedule's state is what the switch changes, so the state filter would only hide the row
  // the owner came to switch off. Schedules always lists both.
  const state = view === "schedules" ? undefined : isState(query.state) ? query.state : undefined;
  const page = Math.max(1, Number(query.page ?? "1") || 1);
  const scope = customerId === "all" ? null : customerId;
  const scheduledOnly = view === "schedules";

  const database = await db();
  const [jobs, totals, byState, byKind] = await Promise.all([
    listContentJobs(database, { customerId: scope, contentKind: kind, state, scheduledOnly, limit: PER_PAGE, offset: (page - 1) * PER_PAGE }),
    countContentJobs(database, { customerId: scope, contentKind: kind, state, scheduledOnly }),
    countContentJobs(database, { customerId: scope, contentKind: kind, scheduledOnly }),
    countContentJobs(database, { customerId: scope, state, scheduledOnly }),
  ]);
  const pages = Math.max(1, Math.ceil(totals.total / PER_PAGE));

  const href = (changes: Record<string, string | undefined>) => {
    const next = new URLSearchParams();
    for (const [key, value] of Object.entries({ view: view === "jobs" ? undefined : view, kind, state, page: String(page), ...changes })) if (value) next.set(key, value);
    const search = next.toString();
    return `/c/${customerId}/jobs${search ? `?${search}` : ""}`;
  };

  return (
    <div className="ops-workspace">
      <header className="ops-head">
        <div>
          <h1>{scheduledOnly ? "Schedules" : "Jobs"}</h1>
          <p className="ops-muted">
            {scheduledOnly
              ? `${totals.total} scheduled · ${byState.byState.active ?? 0} on · ${byState.byState.paused ?? 0} off`
              : `${totals.total} ${totals.total === 1 ? "job" : "jobs"} · ${byState.byState.active ?? 0} active · ${byState.byState.paused ?? 0} paused`}
          </p>
        </div>
        <p className="ops-muted">A job is the request; each execution is one attempt to do it.</p>
      </header>

      <nav className="ops-filter-tabs" aria-label="View">
        <Link href={href({ view: undefined, page: undefined })} aria-current={view === "jobs" ? "page" : undefined}>
          Jobs
        </Link>
        <Link href={href({ view: "schedules", state: undefined, page: undefined })} aria-current={scheduledOnly ? "page" : undefined}>
          Schedules
        </Link>
      </nav>

      {scheduledOnly ? null : (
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
      )}

      <form className="ops-filters" action={`/c/${customerId}/jobs`} method="get">
        {scheduledOnly ? <input type="hidden" name="view" value="schedules" /> : null}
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
        <span>{totals.total ? `${(page - 1) * PER_PAGE + 1}–${Math.min(page * PER_PAGE, totals.total)} of ${totals.total}` : scheduledOnly ? "0 schedules" : "0 jobs"}</span>
        <span>{scheduledOnly ? "Next to run first" : "Newest due first"}</span>
      </div>

      {jobs.length === 0 ? (
        <p className="ops-empty">
          {totals.total
            ? "No jobs on this page."
            : scheduledOnly
              ? "No schedules yet. A schedule is set when a content job is created; pausing one stops future runs without cancelling a run already in flight."
              : "No jobs match these filters. A content job is created from the assistant or from a content workflow."}
        </p>
      ) : (
        <>
          <div className="ops-table-wrap ops-desktop-list">
            <table className="ops-table">
              <thead>
                <tr>
                  <th>Job</th>
                  <th>Kind</th>
                  <th>{scheduledOnly ? "Cadence" : "Destination"}</th>
                  <th>{scheduledOnly ? "State" : "Schedule"}</th>
                  <th>Next run</th>
                  <th>Latest outcome</th>
                  {scheduledOnly ? <th>Schedule</th> : <th>Action needed</th>}
                </tr>
              </thead>
              <tbody>
                {jobs.map((job) => (
                  <tr key={job.id}>
                    <td><JobLink customerId={customerId} job={job} /></td>
                    <td>{KIND_LABEL[job.contentKind]}</td>
                    <td className={scheduledOnly ? undefined : "ops-mono"}>{scheduledOnly ? describeSchedule(job.schedule) : job.destinationRef}</td>
                    <td>{scheduledOnly ? <JobState state={job.state} /> : describeSchedule(job.schedule)}</td>
                    <td className="ops-mono">{job.nextDueAt ? shortTime(job.nextDueAt) : "—"}</td>
                    <td><JobOutcome job={job} /></td>
                    <td>{scheduledOnly ? <ScheduleSwitch customerId={customerId} job={job} /> : latestActionNeeded(job) ?? "—"}</td>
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
                {scheduledOnly ? (
                  <ScheduleSwitch customerId={customerId} job={job} />
                ) : latestActionNeeded(job) ? (
                  <p className="ops-muted">{latestActionNeeded(job)}</p>
                ) : null}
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

function JobState({ state }: { state: JobState }) {
  return <span className="ops-status" data-status={state === "active" ? "succeeded" : "unknown"}>{STATE_LABEL[state]}</span>;
}

/**
 * One switch per row. The action binds the job's own customer for the state change and the view
 * for the redirect, so an operator's fleet list never writes with the fleet id as the owner.
 */
function ScheduleSwitch({ customerId, job }: { customerId: string; job: ContentJobListItem }) {
  const turningOn = job.state !== "active";
  return (
    <form action={toggleContentJobScheduleAction.bind(null, customerId, job.customerId, job.id, turningOn ? "active" : "paused")}>
      <button type="submit">{turningOn ? "Turn on" : "Turn off"}</button>
    </form>
  );
}
