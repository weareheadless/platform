# Research-assessment Jobs receipt component, scoped loader and read-only page query

**Status: read-only exact-execution receipt wired into the existing job-detail page for
`?assessment=<executionId>`, backed by real additive migration
`migrations/0062_content_job_research_assessment.sql`. No jobs/scheduler/Worker/queue activation,
live/service call, remote apply, build or deployment is added.**

This slice wires the UI artifact into the existing job-detail route and keeps everything
read-only:

- `apps/web/src/lib/content-job-research-assessment-receipt.ts` — URL helper and scoped loader
  with pre-0062 stage guard.
- `apps/web/src/components/content-job-research-assessment-receipt.tsx` — server-rendered
  read-only receipt using the existing Jobs `ops-*` styles.
- `apps/web/src/app/c/[customerId]/jobs/[jobId]/page.tsx` — `?assessment=<executionId>` exact
  receipt branch after `requireAccess(customerId)`, plus separate latest-assessment receipt link
  on the generic detail path using ordinary-only latest/count/history readers.
- `apps/web/tests/content-job-research-assessment-receipt.test.tsx` — always-on disposable D1 and
  React server-rendering proof.
- `apps/web/tests/content-job-research-assessment-page.test.tsx` — actual Next job-detail page
  proof with mocked auth/db and real disposable D1, including a pre-0062 database.
- `apps/web/tests/content-job-research-assessment-ui.test.tsx` — generic Jobs list/detail proof
  with newer assessment over an approvable ordinary draft, assessment-only job, mixed pagination
  and pre-0062 database; conflicting-marker/owner-scope fail-closed link proof.
- `apps/web/tests/content-job-research-assessment-executor.test.ts` — configured real executor
  proof extended to render the actual page query before and after executor calls.

No Worker, queue consumer, scheduler/jobs activation or live service is changed or used.
Migration 0062 is the only schema addition and remains local/unapplied remotely.

## URL helper

```ts
researchAssessmentReceiptHref(ownerId, jobId, executionId)
// "/c/<customerId>/jobs/<jobId>?assessment=<executionId>"
```

- `RESEARCH_ASSESSMENT_RECEIPT_QUERY_PARAM` is `"assessment"`.
- Path and query segments are encoded; the helper only builds the link and performs no lookup.
- The query names one exact execution. It is never interpreted as "the latest run".
- `latestResearchAssessmentReceiptHref(database, ownerId, jobId)` is a separate link builder for
  discovery on the generic detail page. It performs one owner/job-scoped query over ordinary
  marker columns, requires both markers plus a known assessment stage, and returns `null` on
  missing/foreign job, `"all"` scope, conflicting markers, unknown stage or read failure. It never
  exposes raw internals or reads assessment columns; the link itself still names that exact
  execution. The detail page calls it only for an owner route and suppresses the panel on `/all`.

## Scoped loader

```ts
loadResearchAssessmentReceipt(
  database,
  ownerId,
  jobId,
  executionId,
  now = () => Date.now(),
): Promise<ResearchAssessmentReceiptLoadResult>
```

```ts
type ResearchAssessmentReceiptLoadResult =
  | { state: "available"; summary: ResearchAssessmentJobSummary }
  | { state: "unavailable" };
```

- The job-detail page calls the loader only after `requireAccess(customerId)`, passing the
  authorized path customer id. The loader explicitly rejects empty ids, ambiguous array query
  values (mapped to null by the page), and `"all"`; the operator `"all"` view is never treated as
  an owner.
- It explicitly checks that the job exists and belongs to that owner (`job.id === jobId` and
  `job.customerId === ownerId`), then that the **exact** execution id belongs to that job
  (`readContentJobRunForCustomer`, which reads only existing migration columns).
- **Pre-0062 guard:** before calling the summary reader (which selects the assessment columns
  added by migration 0062), it requires the already-read execution's ordinary `stage` to be one of
  the assessment stages (`research_assessment_claimed`, `research_assessment_inflight`,
  `research_assessment_held`, `research_assessment_interrupted`,
  `research_assessment_reconciliation_required`). Ordinary runs on a pre-0062 database without
  those columns therefore return `unavailable` without querying missing columns.
- All database/summary read failures are caught and mapped to the same `unavailable` result; no
  exception leaks to the page.
- It then calls the isolated summary reader with that owner, job and execution id and passes the
  injected trusted clock through.
- It never reads a list or falls back to the latest run.
- Missing customer/job/execution, foreign owner/job, foreign job's execution, non-assessment
  execution, inconsistent persisted state and any summary rejection all return the exact same
  `{ state: "unavailable" }` without a reason or whether the row exists elsewhere.
- The loader performs only scoped database reads; it makes no provider, Editorial, lookup or
  bridge call.

## Read-only server component

```tsx
<ResearchAssessmentReceipt receipt={receipt} />
```

- Uses the existing Jobs/operations style classes: `ops-facts`, `ops-section-title`, `ops-status`
  (with the existing `data-status` tone vocabulary) and `ops-muted`.
- For an available summary, renders only the allowlisted plain-language `title` and `detail` (and
  the summary title in the status badge), never the raw summary status code, persisted reason
  code, stage, intent, dispatch/lease data, assignment/profile IDs, digests, findings, tokens,
  execution id, job id, customer id, timestamps or internal JSON. This includes the safe
  `dispatch_failed` / "Not started" summary for a durable failed dispatch, the
  `recovery_exhausted` / "Not started" summary for bounded claimed recovery exhaustion and the
  fixed `interrupted` / "Interrupted" summary for a post-begin self-interrupted held run (all
  tone `failed`), which never claim queued/assessing, refresh/retry or a recommendation.
- Has no forms, buttons, links, inputs or generic generation/approval/delivery controls. It cannot
  start a run, resume generation, approve, verify or deliver.
- For missing/foreign/unavailable ids it renders one identical neutral panel: “This assessment
  receipt is not available.” No id, existence hint or rejection reason is rendered.
- No copy implies a draft was created, verified, approved or published.

## Job-detail page query wiring

In `apps/web/src/app/c/[customerId]/jobs/[jobId]/page.tsx`:

- `await requireAccess(customerId)` remains first, before any database read.
- If `searchParams.assessment` is absent, the generic job-detail path renders ordinary-only latest,
  counts and history through `readOrdinaryContentJobRuns` / `countOrdinaryContentJobRuns` (existing
  `readContentJobRuns` / `countContentJobRuns` remain the complete-ledger contracts), so a newer
  assessment row never displaces ordinary approval/keep-waiting/reconcile/artifact panels. If an
  owner-scoped latest assessment link exists, a separate read-only `ops-facts` panel renders that
  link; no raw assessment stage/reason/detail is shown. This works on a pre-0062 database.
- If `searchParams.assessment` is present, the page opens the database, maps an ambiguous array to
  null, calls `loadResearchAssessmentReceipt(database, customerId, jobId, executionId)`, and
  returns early before the generic job/runs loader. The exact receipt renders the fixed
  `recovery_exhausted` / "Not started" copy for an exhausted claimed run (failed,
  `attempts_exhausted`, cleared lease, null dispatch/result, valid finished timestamp) and the
  fixed `interrupted` / "Interrupted" copy for a self-interrupted held run with no raw code and no
  refresh; malformed exhausted/interrupted variants render the same unavailable panel as other
  inconsistent states. It renders only
  `ResearchAssessmentReceipt` inside `ops-workspace`; existing `RefreshWhile ms={10000}` is
  rendered only when the available status is `queued` or `assessing` (not for terminal
  `dispatch_failed`, `recovery_exhausted` or `interrupted`).
- No generic Run now/resume/pause/approval/delivery controls, job definition table, execution
  history or artifact panels are rendered in that branch.
- Array, empty, `all`, missing and foreign ids all render the same unavailable receipt panel with
  no ID, existence hint, raw reason or exception.

## Proof

`apps/web/tests/content-job-research-assessment-receipt.test.tsx` uses the full migrated in-memory
database including migration 0062 and proves:

- the URL helper builds the exact `/c/<customerId>/jobs/<jobId>?assessment=<executionId>` link and
  round-trips the execution id;
- immediately after admission, before any executor call, loading that link renders the allowlisted
  `Queued` summary with read-only `ops-facts` markup, no controls/raw reasons/internal IDs and no
  forbidden draft/verified/approved/published wording;
- after a completed `skip` result plus a newer run on the same job, the older exact link still
  renders “Editorial suggests no action” rather than the latest run's queued state, while the
  newer link renders queued;
- cross-tenant, `"all"`, another tenant's job, wrong job, execution from another job, missing,
  empty, non-assessment and inconsistent state all return the same `unavailable` result and the
  exact same neutral markup with no existence hint or identifier;
- every allowlisted status renders its fixed copy with the expected existing Jobs tone and no
  forms/buttons/links/raw reasons/internal data, including `dispatch_failed`,
  `recovery_exhausted` / "Not started" and `interrupted` / "Interrupted" with the `failed` tone.

`apps/web/tests/content-job-research-assessment-page.test.tsx` imports and calls the actual Next
page function with mocked auth/db and real disposable D1 (plus a plain pre-0062 migrated
database) and proves:

- queued and assessing exact executions render the receipt through the page with `RefreshWhile`
  only while waiting, and no generic job definition/controls/artifacts/execution list;
- a completed `skip` run still renders its Editorial recommendation despite a newer run being the
  job's latest execution, with no refresh and no generic controls; the newer link renders queued;
- ambiguous array, empty, `all`, missing, foreign-tenant and other-job executions render the exact
  same unavailable page with no generic controls or identifiers;
- an unauthorized `requireAccess` rejection happens before any `db()` read;
- an exact exhausted claimed run renders fixed "Not started" through the actual page with no
  refresh/raw code, while malformed exhausted variants render the unavailable panel;
- an exact self-interrupted held run renders fixed "Interrupted" through the actual page with no
  refresh, retry, recommendation, generic controls or raw detail;
- a pre-0062 database with no assessment columns still renders ordinary job pages and fails
  closed on an assessment query without throwing.

The configured real executor proof in
`content-job-research-assessment-executor.test.ts` uses the real provider/Editorial clients and
resolver bridge and additionally proves on the same link and actual page query:

- before executor calls, the receipt and actual job-detail page query render `Queued` and
  provider/Editorial/lookup/bridge service counts remain zero;
- after completion, the same link and actual page query render “Editorial suggests no action”
  with safe Editorial copy, even after a newer assessment run is admitted on the same job and is
  now the latest execution;
- the newer execution's link renders queued, proving exact execution rather than latest;
- cross-tenant and missing executions render one indistinguishable unavailable panel with no ids,
  controls, raw reasons or forbidden wording;
- all provider GET, Editorial POST, lookup, bridge call and response counts remain unchanged — zero
  new service calls from receipt loading/rendering.

The isolated admission service proof in `content-job-research-assessment-admission.test.ts` also
loads the returned link after a confirmed dispatch failure (missing/failing queue send with the
assessment-specific CAS) and proves it renders the safe `dispatch_failed` / "Not started" summary
without generating or sending again; begun/completed/readback-unconfirmed cases keep the link and
never render a false failure.

Run from `apps/web`:

```bash
npx vitest run tests/content-job-research-assessment-receipt.test.tsx
npx vitest run tests/content-job-research-assessment-page.test.tsx
npx vitest run tests/content-job-research-assessment-summary.test.ts

EDITORIAL_CHECKOUT=<path-to-editorial-checkout> \
  npx vitest run tests/content-job-research-assessment-executor.test.ts

npx eslint --max-warnings 0 \
  src/lib/content-job-research-assessment-receipt.ts \
  src/components/content-job-research-assessment-receipt.tsx \
  "src/app/c/[customerId]/jobs/[jobId]/page.tsx" \
  tests/content-job-research-assessment-receipt.test.tsx \
  tests/content-job-research-assessment-page.test.tsx \
  tests/content-job-research-assessment-executor.test.ts
npx tsc --noEmit --incremental false
```

## Remaining activation work (not changed here)

The read-only job-detail query is wired; assessment execution itself remains inactive. Before any
runtime assessment write/worker path:

1. Migration 0062 supplies the additive columns/triggers locally; satisfy the remaining
   persistence/executor activation guards before runtime use.
2. Do not register assessment runs in jobs, scheduler, Worker or queue/feed paths without the
   dedicated assessment workflow; ordinary routes and generic job controls must remain unchanged
   and never call `runContentJob` for assessment runs.
3. Generic Jobs list/detail latest, counts and history now use the shared ordinary marker
   exclusions and a separate owner-scoped latest receipt link (see
   `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-GENERIC-EXCLUSIONS.md`); keep artifact `assessment`,
   evidence, draft, approval and delivery UI separate from this read-only receipt.

No Worker/scheduler/queue activation or write path, remote migration apply, build or deployment is
part of this slice.
