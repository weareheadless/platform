import Link from "next/link";

import { requireAccess } from "@/lib/auth";
import {
  CONTENT_KINDS,
  ContentJobError,
  countContentJobs,
  listContentJobs,
  latestActionNeeded,
  normalizeSchedule,
  plainJobReason,
  readContentJob,
  type ContentJob,
  type ContentJobListItem,
  type ContentKind,
  type JobState,
} from "@/lib/content-jobs";
import { db } from "@/lib/db";
import { shortTime } from "@/lib/format";
import { marketResearchLine, readLatestMarketResearch } from "@/lib/market-research";
import { KIND_LABEL, OUTCOME_LABEL, STATE_LABEL, outcomeTone } from "@/lib/content-job-labels";
import { describeOccurrence, describeSchedule, nextOccurrences, type ContentSchedule } from "@/lib/content-job-schedule";
import { MarketingReturnInputs, marketingReturnValues, withMarketingReturn, type MarketingReturnQuery } from "../marketing-return-context";
import { createWeeklyArticleDraftAction, rescheduleContentJobAction, toggleContentJobScheduleAction } from "./actions";
import { WeeklyDraftSaveForm } from "./weekly-draft-form";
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
 * job has nothing to switch, so it never appears there. A repeating schedule's expression is
 * edited there too: the draft is previewed with the same calculation the sweep runs, so the
 * dates you read before saving are the instants it will actually fire.
 */
export default async function JobsPage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<MarketingReturnQuery & { kind?: string; state?: string; page?: string; view?: string; edit?: string; cron?: string; timezone?: string; error?: string; saved?: string; job?: string; day?: string; time?: string; locales?: string; instruction?: string }>;
}) {
  const { customerId } = await params;
  await requireAccess(customerId);
  const query = await searchParams;
  const returnValues = marketingReturnValues(customerId, query);
  const view = query.view === "schedules" ? "schedules" : "jobs";
  const kind = isKind(query.kind) ? query.kind : undefined;
  // A schedule's state is what the switch changes, so the state filter would only hide the row
  // the owner came to switch off. Schedules always lists both.
  const state = view === "schedules" ? undefined : isState(query.state) ? query.state : undefined;
  const page = Math.max(1, Number(query.page ?? "1") || 1);
  const scope = customerId === "all" ? null : customerId;
  const scheduledOnly = view === "schedules";

  const database = await db();
  // The cadence editor reads the job it names, not only the rows on this page: the link keeps the
  // page, but a job edited from an older page still has to be found.
  const edited = scheduledOnly && query.edit ? await readContentJob(database, scope, query.edit) : null;
  const editable = edited && edited.schedule.kind === "recurring" ? edited : null;
  const preview = editable ? previewCadence(editable.schedule, query) : null;
  const weeklyValues = readWeeklyValues(query);
  const weeklyRequested =
    scheduledOnly &&
    customerId !== "all" &&
    !editable &&
    (query.day !== undefined ||
      query.time !== undefined ||
      query.locales !== undefined ||
      query.instruction !== undefined ||
      (query.timezone !== undefined && !query.cron));
  const weeklyPreview = weeklyRequested ? previewWeekly(weeklyValues, query.error) : { state: "idle" as const };
  const [jobs, totals, byState, byKind, marketResearch] = await Promise.all([
    listContentJobs(database, { customerId: scope, contentKind: kind, state, scheduledOnly, limit: PER_PAGE, offset: (page - 1) * PER_PAGE }),
    countContentJobs(database, { customerId: scope, contentKind: kind, state, scheduledOnly }),
    countContentJobs(database, { customerId: scope, contentKind: kind, scheduledOnly }),
    countContentJobs(database, { customerId: scope, state, scheduledOnly }),
    customerId === "all" ? Promise.resolve(null) : readLatestMarketResearch(database, customerId),
  ]);
  const pages = Math.max(1, Math.ceil(totals.total / PER_PAGE));

  const href = (changes: Record<string, string | undefined>) => {
    const next = new URLSearchParams();
    for (const [key, value] of Object.entries({ view: view === "jobs" ? undefined : view, kind, state, page: String(page), ...changes })) if (value) next.set(key, value);
    const search = next.toString();
    return withMarketingReturn(`/c/${customerId}/jobs${search ? `?${search}` : ""}`, returnValues);
  };
  const jobHref = (jobId: string) => withMarketingReturn(`/c/${customerId}/jobs/${jobId}`, returnValues);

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

      {customerId !== "all" ? (
        <p className="ops-muted">Market research: {marketResearchLine(marketResearch)}</p>
      ) : null}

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

      {scheduledOnly && customerId !== "all" ? (
        <WeeklyArticleDraftSection
          customerId={customerId}
          values={weeklyValues}
          preview={weeklyPreview}
          saved={!editable && query.saved === "1"}
          jobId={query.job ?? null}
          returnValues={returnValues}
        />
      ) : null}

      <form className="ops-filters" action={`/c/${customerId}/jobs`} method="get">
        <MarketingReturnInputs values={returnValues} />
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

      {query.error && !editable && !weeklyRequested ? <p className="ops-empty">That cadence could not be saved: {query.error}.</p> : null}
      {editable && preview ? (
        <CadenceEditor
          customerId={customerId}
          job={editable}
          preview={preview}
          page={page}
          saved={query.saved === "1"}
          returnValues={returnValues}
        />
      ) : null}

      {jobs.length === 0 ? (
        <p className="ops-empty">
          {totals.total
            ? "No jobs on this page."
            : scheduledOnly
              ? "No schedules yet. A schedule is set when a content job is created; you can change its cadence here, and pausing one stops future runs without cancelling a run already in flight."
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
                    <td><JobLink href={jobHref(job.id)} job={job} /></td>
                    <td>{KIND_LABEL[job.contentKind]}</td>
                    <td className={scheduledOnly ? undefined : "ops-mono"}>{scheduledOnly ? describeSchedule(job.schedule) : job.destinationRef || "Artifact only"}</td>
                    <td>{scheduledOnly ? <JobState state={job.state} /> : describeSchedule(job.schedule)}</td>
                    <td className="ops-mono">{job.nextDueAt ? shortTime(job.nextDueAt) : "—"}</td>
                    <td><JobOutcome job={job} /></td>
                    <td>{scheduledOnly ? <ScheduleSwitch customerId={customerId} job={job} page={page} returnValues={returnValues} /> : latestActionNeeded(job) ?? "—"}</td>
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
                <Link className="ops-run-summary" href={jobHref(job.id)}>{job.subject ?? job.instruction}</Link>
                <p className="ops-run-customer">{describeSchedule(job.schedule)}</p>
                <p className="ops-muted">Next: {job.nextDueAt ? shortTime(job.nextDueAt) : "—"}</p>
                {scheduledOnly ? (
                  <ScheduleSwitch customerId={customerId} job={job} page={page} returnValues={returnValues} />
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

function JobLink({ href, job }: { href: string; job: ContentJobListItem }) {
  return (
    <Link href={href}>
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
 * One switch per row, and the way into its cadence. The action binds the job's own customer for
 * the state change and the view for the redirect, so an operator's fleet list never writes with
 * the fleet id as the owner.
 */
function ScheduleSwitch({ customerId, job, page, returnValues }: { customerId: string; job: ContentJobListItem; page: number; returnValues: string[] }) {
  const turningOn = job.state !== "active";
  const edit = withMarketingReturn(`/c/${customerId}/jobs?view=schedules&edit=${job.id}${page > 1 ? `&page=${page}` : ""}`, returnValues);
  return (
    <div className="ops-row-actions">
      <form action={toggleContentJobScheduleAction.bind(null, customerId, job.customerId, job.id, turningOn ? "active" : "paused")}>
        <MarketingReturnInputs values={customerId === job.customerId ? returnValues : []} />
        <button type="submit">{turningOn ? "Turn on" : "Turn off"}</button>
      </form>
      {job.schedule.kind === "recurring" ? <Link href={edit}>Edit cadence</Link> : null}
    </div>
  );
}

type WeeklyValues = { day: string; time: string; timezone: string; locales: string; instruction: string };

const WEEKDAYS = [
  { value: "1", label: "Monday" },
  { value: "2", label: "Tuesday" },
  { value: "3", label: "Wednesday" },
  { value: "4", label: "Thursday" },
  { value: "5", label: "Friday" },
  { value: "6", label: "Saturday" },
  { value: "0", label: "Sunday" },
] as const;

function readWeeklyValues(query: { day?: string; time?: string; timezone?: string; locales?: string; instruction?: string }): WeeklyValues {
  return {
    day: query.day ?? "1",
    time: query.time ?? "09:00",
    timezone: query.timezone ?? "UTC",
    locales: query.locales ?? "en",
    instruction: query.instruction ?? "",
  };
}

function weeklyWeekday(value: string): number | null {
  const raw = value.trim().toLowerCase();
  if (/^[0-6]$/.test(raw)) return Number(raw);
  if (raw === "7") return 0;
  const names: Record<string, number> = {
    sunday: 0,
    monday: 1,
    tuesday: 2,
    wednesday: 3,
    thursday: 4,
    friday: 5,
    saturday: 6,
  };
  return Object.prototype.hasOwnProperty.call(names, raw) ? names[raw]! : null;
}

function weeklyCronFromValues(values: WeeklyValues): { cron: string; timezone: string } {
  const day = weeklyWeekday(values.day);
  if (day === null) throw new ContentJobError("invalid_schedule", "Choose a day of the week.");
  const match = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(values.time.trim());
  if (!match) throw new ContentJobError("invalid_schedule", "Enter a time as HH:MM.");
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) throw new ContentJobError("invalid_schedule", "Enter a time between 00:00 and 23:59.");
  return { cron: `${minute} ${hour} * * ${day}`, timezone: values.timezone.trim() };
}

type WeeklyPreview =
  | { state: "idle" }
  | { state: "refused"; error: string }
  | { state: "ready"; cron: string; timezone: string; runs: string[] };

/**
 * A weekly draft's next runs, read by the same calculation the sweep uses. A refused preview
 * still keeps the values in the form, so the owner can correct one field and preview again.
 */
function previewWeekly(values: WeeklyValues, error?: string): WeeklyPreview {
  if (error) return { state: "refused", error };
  try {
    const cadence = weeklyCronFromValues(values);
    const checked = normalizeSchedule(
      { kind: "recurring", timezone: cadence.timezone, cron: cadence.cron, onceAt: null },
      Date.now(),
    ).schedule;
    const runs = nextOccurrences(checked, new Date().toISOString(), 3);
    if (!runs.length) return { state: "refused", error: "That weekly schedule has no future occurrence." };
    return { state: "ready", cron: cadence.cron, timezone: cadence.timezone, runs };
  } catch (caught) {
    return {
      state: "refused",
      error: caught instanceof ContentJobError ? caught.message : "The weekly schedule could not be read.",
    };
  }
}

/**
 * Create a weekly article draft directly under Jobs > Schedules. Draft only and no destination:
 * saving records the schedule and returns without claiming or queueing a run. The preview is a
 * plain GET through the sweep's own calculation; the save is a server action carrying the
 * previewed values.
 */
function WeeklyArticleDraftSection({
  customerId,
  values,
  preview,
  saved,
  jobId,
  returnValues,
}: {
  customerId: string;
  values: WeeklyValues;
  preview: WeeklyPreview;
  saved: boolean;
  jobId: string | null;
  returnValues: string[];
}) {
  const save = createWeeklyArticleDraftAction.bind(null, customerId);
  const selectedDay = weeklyWeekday(values.day);
  const dayValue = selectedDay === null ? values.day : String(selectedDay);
  const firstRun = preview.state === "ready" ? preview.runs[0] : undefined;
  return (
    <section className="ops-facts" aria-label="Schedule a weekly article draft">
      <h2>Schedule a weekly article draft</h2>
      <p className="ops-muted">
        A draft-only article job that runs once a week. It has no destination and does not run now; saving only records the schedule.
      </p>
      {saved ? (
        <p className="ops-result" role="status">
          Weekly article draft scheduled.{" "}
          {jobId ? <Link href={withMarketingReturn(`/c/${customerId}/jobs/${jobId}`, returnValues)}>Open the job</Link> : null}
        </p>
      ) : null}
      <form className="ops-filters" method="get" action={`/c/${customerId}/jobs`}>
        <MarketingReturnInputs values={returnValues} />
        <input type="hidden" name="view" value="schedules" />
        <label>
          Day
          <select name="day" id="weekly-day" defaultValue={dayValue} required>
            {WEEKDAYS.map((day) => (
              <option key={day.value} value={day.value}>
                {day.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Time
          <input name="time" id="weekly-time" type="time" defaultValue={values.time} required />
        </label>
        <label>
          Timezone
          <input
            name="timezone"
            id="weekly-timezone"
            defaultValue={values.timezone}
            spellCheck={false}
            autoComplete="off"
            aria-describedby="weekly-timezone-hint"
            required
          />
        </label>
        <label>
          Locales
          <input
            name="locales"
            id="weekly-locales"
            defaultValue={values.locales}
            spellCheck={false}
            autoComplete="off"
            aria-describedby="weekly-locales-hint"
            required
          />
        </label>
        <label>
          Instruction
          <textarea
            name="instruction"
            id="weekly-instruction"
            defaultValue={values.instruction}
            rows={3}
            required
            aria-describedby="weekly-instruction-hint"
            style={{ minHeight: 84, minWidth: 220, padding: "8px 10px", color: "inherit", background: "#171c25", border: "1px solid var(--ops-line)", borderRadius: 9, font: "inherit", resize: "vertical" }}
          />
        </label>
        <button type="submit">Preview next runs</button>
      </form>
      <p className="ops-muted" id="weekly-timezone-hint">An IANA timezone name, such as Europe/Madrid.</p>
      <p className="ops-muted" id="weekly-locales-hint">Comma-separated language tags, such as en, es.</p>
      <p className="ops-muted" id="weekly-instruction-hint">What the weekly article should cover, in your own words.</p>

      {preview.state === "refused" ? (
        <p className="ops-empty" role="alert">That weekly schedule cannot be used: {preview.error}.</p>
      ) : null}

      {preview.state === "ready" && firstRun ? (
        <>
          <h3>Next run</h3>
          <p>
            <time dateTime={firstRun}>{describeOccurrence(firstRun, preview.timezone)}</time>
          </p>
          <h3>Next three runs</h3>
          <ol className="ops-occurrences">
            {preview.runs.map((run) => (
              <li key={run}>
                <time dateTime={run}>{describeOccurrence(run, preview.timezone)}</time>
              </li>
            ))}
          </ol>
          <p className="ops-muted">
            {describeSchedule({ kind: "recurring", timezone: preview.timezone, cron: preview.cron, onceAt: null })}
          </p>
          <WeeklyDraftSaveForm
            action={save}
            day={values.day}
            time={values.time}
            timezone={values.timezone}
            locales={values.locales}
            instruction={values.instruction}
            submissionId={crypto.randomUUID()}
            returnValues={returnValues}
          />
          <p className="ops-muted">Saving records the schedule without running now. Draft only — no destination and nothing is published.</p>
        </>
      ) : null}
    </section>
  );
}

type CadencePreview =
  | { state: "idle" }
  | { state: "refused"; error: string }
  | { state: "ready"; cron: string; timezone: string; runs: string[] };

/**
 * The draft cadence, read by the same calculation the sweep uses.
 *
 * A preview is not a second validator: `normalizeSchedule` and `nextOccurrences` are what the due
 * sweep calls, so "the next three runs" here are the instants that will actually be claimed.
 */
function previewCadence(schedule: ContentSchedule, query: { cron?: string; timezone?: string; error?: string }): CadencePreview {
  if (query.error) return { state: "refused", error: query.error };
  if (typeof query.cron !== "string" && typeof query.timezone !== "string") return { state: "idle" };
  const cron = (query.cron ?? schedule.cron ?? "").trim();
  const timezone = (query.timezone ?? "").trim() || schedule.timezone;
  try {
    const checked = normalizeSchedule({ kind: "recurring", timezone, cron, onceAt: null }, Date.now()).schedule;
    return { state: "ready", cron, timezone, runs: nextOccurrences(checked, new Date().toISOString(), 3) };
  } catch (error) {
    return { state: "refused", error: error instanceof ContentJobError ? error.message : "The cadence could not be read." };
  }
}

/**
 * The cadence editor, inside the Schedules view.
 *
 * Preview is a plain GET, so it works with no script and survives a reload; saving is the server
 * action and carries the previewed values, so what was read is what is stored.
 */
function CadenceEditor({
  customerId,
  job,
  preview,
  page,
  saved,
  returnValues,
}: {
  customerId: string;
  job: ContentJob;
  preview: CadencePreview;
  page: number;
  saved: boolean;
  returnValues: string[];
}) {
  const cancel = withMarketingReturn(`/c/${customerId}/jobs?view=schedules${page > 1 ? `&page=${page}` : ""}`, returnValues);
  const save = rescheduleContentJobAction.bind(null, customerId, job.customerId, job.id, page);
  return (
    <section className="ops-facts" aria-label="Edit cadence">
      <h2>Cadence for {job.subject ?? job.instruction}</h2>
      <p className="ops-muted">
        Now: {describeSchedule(job.schedule)} · {job.nextDueAt ? `next run ${shortTime(job.nextDueAt)}` : "no future run"}
      </p>
      {saved ? (
        <p className="ops-result" role="status">
          Cadence saved. The next run is {job.nextDueAt ? shortTime(job.nextDueAt) : "not scheduled"}.
        </p>
      ) : null}
      <form className="ops-filters" method="get" action={`/c/${customerId}/jobs`}>
        <MarketingReturnInputs values={returnValues} />
        <input type="hidden" name="view" value="schedules" />
        <input type="hidden" name="edit" value={job.id} />
        {page > 1 ? <input type="hidden" name="page" value={page} /> : null}
        <label>
          Cron expression
          <input name="cron" defaultValue={preview.state === "ready" ? preview.cron : job.schedule.cron ?? ""} spellCheck={false} autoComplete="off" required />
        </label>
        <label>
          Timezone
          <input name="timezone" defaultValue={preview.state === "ready" ? preview.timezone : job.schedule.timezone} spellCheck={false} autoComplete="off" required />
        </label>
        <button type="submit">Preview next three runs</button>
        <Link href={cancel}>Cancel</Link>
      </form>
      {preview.state === "refused" ? <p className="ops-empty">That cadence cannot be used: {preview.error}.</p> : null}
      {preview.state === "ready" ? (
        <>
          <h3>Next three runs</h3>
          <ol className="ops-occurrences">
            {preview.runs.map((run) => (
              <li key={run}>
                <time dateTime={run}>{describeOccurrence(run, preview.timezone)}</time>
              </li>
            ))}
          </ol>
          {preview.runs.length === 3 ? (
            <form action={save}>
              <MarketingReturnInputs values={customerId === job.customerId ? returnValues : []} />
              <input type="hidden" name="cron" value={preview.cron} />
              <input type="hidden" name="timezone" value={preview.timezone} />
              <button className="ops-primary" type="submit">Save cadence</button>
            </form>
          ) : (
            <p className="ops-empty">That expression stopped before three runs; a cadence needs a future slot.</p>
          )}
        </>
      ) : null}
    </section>
  );
}
