# Research-assessment exclusions from generic content-job paths

**Status: minimal pre-0062-compatible exclusions shared across `content-job-run-markers.ts`,
`content-jobs.ts`, `scheduled-drafts.ts`, `content-job-shadow.ts`, `monitoring.ts` and the generic
Jobs list/detail read paths. Migration 0062 adds the assessment columns/triggers locally; no
Worker, queue activation, new dispatch path, assessment registration, live call, remote apply,
build or deployment is added.**

Assessment runs share the existing `content_job_runs` ledger with ordinary generation runs. Every
generic path that could reuse, recover, execute, dispatch, fail, approve, reconcile, resume or
project a run excludes assessment rows before any side effect, using only ordinary pre-0062
columns:

- stage prefix: `research_assessment_`;
- occurrence prefix: `research_assessment:`.

A row is excluded if **either** marker is present. The shared
`apps/web/src/lib/content-job-run-markers.ts` module owns:

- `RESEARCH_ASSESSMENT_STAGE_PREFIX` and `RESEARCH_ASSESSMENT_OCCURRENCE_PREFIX`;
- `isAssessmentRun(run)` — the JavaScript OR-prefix twin;
- `genericRunMarkersSql(alias?)` — `alias.stage NOT GLOB ... AND alias.occurrence_key NOT GLOB ...`
  using a validated simple SQL alias (or no alias for single-table queries), so joined/subquery
  callers cannot accidentally read an ambiguous or injected column reference.

No 0062 assessment column is queried, so an ordinary pre-0062 database works unchanged.
`content-jobs.ts` re-exports the shared helpers for future UI/read-model consumers.

## Paths reviewed and guarded

1. **Generic manual claim (`claimManualOccurrence`)** — the active-running lookup excludes
   assessment rows. A manual click on a job with a live assessment run no longer returns that
   assessment as the active generation; it creates a fresh ordinary generic occurrence. An
   existing live ordinary run is still reused exactly as before.
2. **Open-blocker lookup (`openHold`)** — ignores assessment rows so a later assessment hold does
   not hide an earlier ordinary blocking hold from scheduled due claims.
3. **Recovery sweep (`recoverExpiredExecutions` / `sweepContentJobs`)** — the expired-running scan,
   loop guard and guarded UPDATEs (`attempts_exhausted` and re-lease) exclude assessment rows.
   Generic sweeps therefore neither re-lease nor enqueue assessment runs; ordinary expired runs
   are still recovered, re-leased and dispatched with the recovered owner.
4. **Generic executor (`runContentJob`)** — an assessment row is returned immediately after the
   read (`running` for a running row, its terminal outcome otherwise) before revision retirement,
   definition parsing, job read, dependency calls or row updates. No destination, provider,
   Editorial or generic generation action runs and no row is mutated.
5. **Approval (`approveContentJobArtifact`)** — assessment rows are rejected `run_not_approvable`
   before any Editorial verification or update; approval failure/update SQL also carries the marker
   guards. Even a forged approvable-looking assessment shape is not mutated.
6. **Delivery reconciliation (`retryContentJobDelivery`)** — assessment rows are rejected
   `nothing_to_reconcile` before any lease/update; the UPDATE also carries the marker guards.
7. **Observation resume (`resumeGenerationObservation`)** — assessment rows return `null` before
   any update; the UPDATE also carries the marker guards.
8. **Generic dispatch (`dispatchContentJob`) and dispatch failure (`markDispatchFailed`)** —
   `dispatchContentJob` refuses an assessment caller run before any send, re-checks the stored row's
   stage/occurrence markers (so a forged ordinary copy cannot send for an assessment row), and
   fails closed with `"failed"` and no mutation when the persisted row is missing. `markDispatchFailed` also guards by `isAssessmentRun` and
   appends `genericRunMarkersSql()` to both UPDATE paths (recoverable scheduled-draft lease rotation
   and `held`/`queue_unavailable`), so a stale/forged caller or marker race cannot mutate an
   assessment row through the generic failure path. Assessment delivery uses only the isolated
   admission send and `markResearchAssessmentDispatchUnavailable` CAS.
9. **Scheduled draft admission (`scheduled-drafts.ts`)** — the latest non-missed hold lookup, both
   hold guards, occurrence-exists guard, per-minute budget count and rotation-cursor query use the
   shared alias-safe marker predicate. An ordinary held run followed by a newer assessment run
   (either marker alone or both) stays visible to `openHold` and the hold guards, so the slot is
   recorded `held`/`blocked_by_open_hold` and the schedule advances normally; assessment rows never
   consume budget, move the cursor or hide the ordinary hold.
10. **Sweep shadow (`content-job-shadow.ts`)** — due latest-hold and expired-recovery scans use the
    same alias-safe predicate, so the read-only preview reports ordinary holds and recoverable
    ordinary runs exactly as the live claim/recovery paths do, and never lists assessment rows.
11. **Agency monitoring (`monitoring.ts`)** — the latest customer job-run subquery excludes
    assessment markers. A newer assessment run does not displace the ordinary latest run in the
    operator projection, and a customer with only assessment runs shows `jobRun: null` rather than
    raw assessment outcome/reason internals.
12. **Job-level pause/resume and schedule edits (`setContentJobState`,
    `rescheduleContentJob`)** — intentionally unchanged. They edit only the job row and remain
    available alongside assessment runs without blocking legitimate unrelated changes or mutating
    assessment runs.
13. **Generic Jobs UI read paths (`listContentJobs`, new ordinary run readers and job detail)** —
    `listContentJobs` latest-run subquery uses the shared alias-safe marker predicate, so the list
    renders ordinary latest outcome/stage/reason and action needed. New
    `readOrdinaryContentJobRuns` / `countOrdinaryContentJobRuns` exclude assessment markers before
    ordering, count and pagination; existing `readContentJobRuns` / `countContentJobRuns` remain
    the complete-history contract for other readers. The detail page uses the ordinary readers for
    latest action, approval/keep-waiting/reconcile controls, artifacts, execution history and page
    counts, so a newer assessment row cannot displace an ordinary approvable draft. A separate
    detail panel exposes only `latestResearchAssessmentReceiptHref` (one owner-scoped join query
    over ordinary columns; requires both markers and a known assessment stage; returns null on
    missing/foreign job, conflicting markers, unknown stage or read failure; no per-row lookups,
    no 0062 assessment columns, no raw internals) linking to the existing exact
    `?assessment=<id>` receipt.

No new dispatch or assessment registration is introduced. Ordinary paths keep their existing
behavior; the only change to `dispatchContentJob` for ordinary runs is one lightweight persisted
marker read before send.

## Proof

`apps/web/tests/content-job-research-assessment-integration.test.ts` uses the full migrated
in-memory database including migration 0062 (where assessment rows are created) and proves with
mixed ordinary and assessment jobs:

- the shared helper is alias-safe (`r2.` qualification on both columns) and rejects invalid aliases;
  both JS and SQL markers exclude either marker alone;
- a live assessment run is not reused by generic manual claim; ordinary active reuse still works;
- a generic sweep recovers/re-leases/enqueues only the ordinary expired run; expired claimed
  (even at exhausted attempt count) and inflight assessments are unchanged and never enqueued;
- generic dispatch with working, missing or throwing sends makes zero sends and zero mutations on
  assessment rows (actual, forged ordinary copy, stage-only and occurrence-only), including the
  generic dispatch-failure path;
- generic `runContentJob`, forged-shape approval, delivery reconciliation and observation resume
  make zero external calls and leave assessment rows byte-for-byte unchanged;
- an ordinary job still claims once, executes to `succeeded` through the real destination/provider/
  Editorial doubles and does not touch an assessment run alongside it;
- job-level pause, resume and schedule edits succeed while leaving the assessment run unchanged;
- a pre-0062 migrated database with **no** assessment columns still claims, recovers and executes
  an ordinary job normally;
- `openHold` ignores assessment rows so an earlier ordinary blocker remains visible.

Additional suite proofs:

- `tests/scheduled-drafts.test.ts` — ordinary held run followed by newer assessment rows (both
  markers, stage-only and occurrence-only) records three `blocked_by_open_hold` slots, advances all
  schedules, sends nothing and leaves assessment rows unchanged.
- `tests/content-job-shadow.test.ts` — live/parity proof that later assessment rows do not unblock
  or hide ordinary holds and that expired assessment runs are absent from preview/live recovery.
- `tests/monitoring.test.tsx` — newer assessment rows do not displace an ordinary latest job run;
  an assessment-only customer projects `jobRun: null` with no raw reason/detail leakage.
- `tests/content-job-research-assessment-ui.test.tsx` — actual `JobsPage` / `JobDetailPage`
  rendering proves a newer assessment run over an approvable ordinary draft keeps ordinary list/
  detail latest and approval controls, assessment-only jobs show only the separate receipt link,
  mixed ordinary/assessment history paginates and counts ordinary rows before pagination (with
  bounded query count), pre-0062 list/detail work without assessment columns, `/all` detail
  suppresses assessment discovery, and conflicting markers or foreign/missing owner scopes fail
  closed without raw internals.
- `tests/content-job-research-assessment-persistence.test.ts`,
  `tests/content-job-research-assessment-executor.test.ts` and
  `tests/content-job-queue-router.test.ts` — captured assessment messages now come from
  `queueMessage(run, leaseOwner)` (not generic dispatch), and the persistence proof also asserts
  generic dispatch refuses the assessment row with zero sends/mutation.
- Existing assessment executor/summary/router tests use the isolated bounded recovery service
  (`docs/CONTENT-JOB-RESEARCH-ASSESSMENT-RECOVERY.md`) for claimed requeue and direct in-flight
  reconciliation, or its crash-after-rotation diagnostic hook where the explicit-recovery fence
  itself is under test; generic `recoverExpiredExecutions` still never re-leases assessment rows.
  The test-only `tests/helpers/assessment_recovery.ts` helper was removed.

Run from `apps/web`:

```bash
npx vitest run tests/content-job-research-assessment-integration.test.ts
npx vitest run tests/content-job-research-assessment-persistence.test.ts
npx vitest run tests/content-job-research-assessment-summary.test.ts
npx vitest run tests/content-job-research-assessment-receipt.test.tsx
npx vitest run tests/content-job-research-assessment-page.test.tsx
npx vitest run tests/content-job-research-assessment-ui.test.tsx
npx vitest run tests/content-jobs-page.test.tsx
npx vitest run tests/content-job-queue-router.test.ts
npx vitest run tests/content-job-queue.test.ts tests/content-jobs.test.ts
npx vitest run tests/scheduled-drafts.test.ts tests/content-job-shadow.test.ts tests/monitoring.test.tsx

npx vitest run tests/content-job-research-assessment-recovery.test.ts

EDITORIAL_CHECKOUT=<path-to-editorial-checkout> \
  npx vitest run tests/content-job-research-assessment-executor.test.ts

npx eslint --max-warnings 0 \
  src/lib/content-job-run-markers.ts \
  src/lib/content-jobs.ts \
  src/lib/scheduled-drafts.ts \
  src/lib/content-job-shadow.ts \
  src/lib/monitoring.ts \
  src/lib/content-job-research-assessment-summary.ts \
  src/lib/content-job-research-assessment-receipt.ts \
  src/lib/content-job-research-assessment-recovery.ts \
  "src/app/c/[customerId]/jobs/[jobId]/page.tsx" \
  tests/content-job-research-assessment-integration.test.ts \
  tests/content-job-research-assessment-persistence.test.ts \
  tests/content-job-research-assessment-executor.test.ts \
  tests/content-job-research-assessment-summary.test.ts \
  tests/content-job-research-assessment-ui.test.tsx \
  tests/content-job-research-assessment-recovery.test.ts \
  tests/content-job-queue-router.test.ts \
  tests/scheduled-drafts.test.ts \
  tests/content-job-shadow.test.ts \
  tests/monitoring.test.tsx
npx tsc --noEmit --incremental false
```

## Generic Jobs UI implementation

The generic Jobs UI now consumes ordinary-only read models while the assessment receipt remains a
separate read-only surface:

- **List latest:** `listContentJobs` selects the latest ordinary run using
  `genericRunMarkersSql("r2")`; the list renders ordinary outcome/stage/reason and action needed,
  never raw `research_assessment_*` fallback or an assessment hold treated as a generic failure.
  No per-row assessment lookup is added to the list.
- **Detail latest, counts and history:** new `readOrdinaryContentJobRuns` and
  `countOrdinaryContentJobRuns` filter assessment markers before ordering, counting and pagination.
  Existing `readContentJobRuns` / `countContentJobRuns` are unchanged and still return the complete
  ledger for assessment/read-model consumers. The detail page derives its action, approval,
  keep-waiting, reconciliation, artifact and execution history panels from ordinary runs only, so
  an ordinary approvable held draft keeps its approval controls even when a newer assessment run
  exists.
- **Latest assessment link:** `latestResearchAssessmentReceiptHref(database, ownerId, jobId)` in
  `content-job-research-assessment-receipt.ts` returns one authorized owner-scoped link to the
  latest assessment row using only ordinary `stage`/`occurrence_key` columns and a single joined
  query. It requires both markers and a known assessment stage; missing/foreign jobs, `"all"` owner
  scope, conflicting markers, unknown stages and read failures return `null`. The detail page
  runs this owner-scoped discovery only for an owner route; under the operator-wide `/all` scope it
  is suppressed and no assessment panel or link is rendered. This is a separate existing-style
  `ops-facts` panel ("Editorial research assessment" with a "View assessment receipt" link) and
  renders no raw stage, reason, detail, lease, JSON or summary data. Clicking follows the existing
  exact `?assessment=<executionId>` receipt branch.
- **Pre-0062 safety:** ordinary list/detail rendering and the link lookup use only pre-0062
  columns and work without the columns added by migration 0062; the receipt branch continues to
  fail closed there.

Actual page-rendering proof is in `tests/content-job-research-assessment-ui.test.tsx` (approvable
ordinary draft plus newer assessment, assessment-only job, mixed pagination/counts, pre-0062
database, conflicting markers/owner scope) alongside the existing receipt/page tests.

## Remaining activation work and out-of-scope flags

- **Assessment-specific recovery is implemented but unregistered:** the isolated bounded recovery
  service in `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-RECOVERY.md` handles expired claimed requeue
  (bounded attempts, truthful exhaustion), lost acknowledgements through the assessment dispatch
  fence and direct expired in-flight reconciliation with fresh explicit credentials and no enqueue.
  Generic sweeps still never touch assessment rows; production wiring remains an activation step.
- **Worker/queue consumer wiring:** the queue consumer must still call the isolated queue router
  before generic execution; this slice adds no Worker/queue registration.
- **Generic Jobs UI exclusions** are implemented as above; the receipt stays read-only and
  separate from generation, approval and delivery controls.
- **Other read-only queries noted:** `turn-briefing.ts` selects only
  `content_job_runs.outcome = 'succeeded'`, a state assessment runs never enter, so it was not
  changed; `tenant-provisioning.ts` deletes runs by owning customer as part of tenant removal and
  was left unchanged.
