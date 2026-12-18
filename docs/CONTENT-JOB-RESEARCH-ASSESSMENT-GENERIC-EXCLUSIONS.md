# Research-assessment exclusions from generic content-job paths

**Status: minimal pre-migration-compatible exclusions shared across `content-job-run-markers.ts`,
`content-jobs.ts`, `scheduled-drafts.ts`, `content-job-shadow.ts` and `monitoring.ts`. No numbered
migration, Worker, queue activation, new dispatch path, assessment registration, live call or UI
change is added.**

Assessment runs share the existing `content_job_runs` ledger with ordinary generation runs. Every
generic path that could reuse, recover, execute, dispatch, fail, approve, reconcile, resume or
project a run excludes assessment rows before any side effect, using only ordinary pre-migration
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

No proposed assessment column is queried, so an ordinary pre-migration database works unchanged.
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

No new dispatch or assessment registration is introduced. Ordinary paths keep their existing
behavior; the only change to `dispatchContentJob` for ordinary runs is one lightweight persisted
marker read before send.

## Proof

`apps/web/tests/content-job-research-assessment-integration.test.ts` applies only the proposed
fixture SQL (where assessment rows are created) and proves with mixed ordinary and assessment jobs:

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
- a plain migrated database with **no** proposed columns still claims, recovers and executes an
  ordinary job normally;
- `openHold` ignores assessment rows so an earlier ordinary blocker remains visible.

Additional suite proofs:

- `tests/scheduled-drafts.test.ts` — ordinary held run followed by newer assessment rows (both
  markers, stage-only and occurrence-only) records three `blocked_by_open_hold` slots, advances all
  schedules, sends nothing and leaves assessment rows unchanged.
- `tests/content-job-shadow.test.ts` — live/parity proof that later assessment rows do not unblock
  or hide ordinary holds and that expired assessment runs are absent from preview/live recovery.
- `tests/monitoring.test.tsx` — newer assessment rows do not displace an ordinary latest job run;
  an assessment-only customer projects `jobRun: null` with no raw reason/detail leakage.
- `tests/content-job-research-assessment-persistence.test.ts`,
  `tests/content-job-research-assessment-executor.test.ts` and
  `tests/content-job-queue-router.test.ts` — captured assessment messages now come from
  `queueMessage(run, leaseOwner)` (not generic dispatch), and the persistence proof also asserts
  generic dispatch refuses the assessment row with zero sends/mutation.
- Existing assessment executor/summary/router tests use the test-only
  `tests/helpers/assessment_recovery.ts` helper to stage an assessment-specific re-lease state,
  because generic `recoverExpiredExecutions` deliberately no longer re-leases assessment rows.

Run from `apps/web`:

```bash
npx vitest run tests/content-job-research-assessment-integration.test.ts
npx vitest run tests/content-job-research-assessment-persistence.test.ts
npx vitest run tests/content-job-research-assessment-summary.test.ts
npx vitest run tests/content-job-research-assessment-receipt.test.tsx
npx vitest run tests/content-job-research-assessment-page.test.tsx
npx vitest run tests/content-job-queue-router.test.ts
npx vitest run tests/content-job-queue.test.ts tests/content-jobs.test.ts
npx vitest run tests/scheduled-drafts.test.ts tests/content-job-shadow.test.ts tests/monitoring.test.tsx

EDITORIAL_CHECKOUT=<path-to-editorial-checkout> \
  npx vitest run tests/content-job-research-assessment-executor.test.ts

npx eslint --max-warnings 0 \
  src/lib/content-job-run-markers.ts \
  src/lib/content-jobs.ts \
  src/lib/scheduled-drafts.ts \
  src/lib/content-job-shadow.ts \
  src/lib/monitoring.ts \
  src/lib/content-job-research-assessment-summary.ts \
  tests/content-job-research-assessment-integration.test.ts \
  tests/content-job-research-assessment-persistence.test.ts \
  tests/content-job-research-assessment-executor.test.ts \
  tests/content-job-research-assessment-summary.test.ts \
  tests/content-job-queue-router.test.ts \
  tests/helpers/assessment_recovery.ts \
  tests/scheduled-drafts.test.ts \
  tests/content-job-shadow.test.ts \
  tests/monitoring.test.tsx
npx tsc --noEmit --incremental false
```

## UI handoff — generic Jobs list/detail latest panels (not changed in this slice)

The generic UI was deliberately not edited. These changes are still needed before assessment runs
are created at runtime:

1. **Jobs list read model (`listContentJobs` in `content-jobs.ts`)**: its `LEFT JOIN` subquery
   selects the newest run of any kind for `latestOutcome` / `latestStage` / `latestReasonCode` /
   `latestAt`. Add the shared alias-safe marker exclusion (for example
   `genericRunMarkersSql("r2")` on the latest-run subquery) or expose separate ordinary-latest
   and assessment-summary fields. Otherwise a newer assessment run supplies the row's latest
   outcome/stage/reason and displaces the ordinary latest outcome used by the list.
2. **Jobs list page (`app/c/[customerId]/jobs/page.tsx`)**: `JobOutcome` and
   `latestActionNeeded(job)` render that latest reason/outcome. They must derive from the ordinary
   latest run only; do not pass raw `research_assessment_*` stage/reason codes through
   `plainJobReason` fallback or present an assessment hold as a generic "Needs a person"
   generation failure. If assessment status is shown, use the safe summary/receipt link
   (`researchAssessmentReceiptHref` / `readResearchAssessmentJobSummary`) and never raw internals.
3. **Job detail page (`app/c/[customerId]/jobs/[jobId]/page.tsx`)**: `readContentJobRuns` /
   `countContentJobRuns` currently include assessment rows, and `latest = runs[0]` drives:
   - `action`/Needs (`plainJobReason(latest.reasonCode)` fallback) and the "What happened"
     `reasonDetail` panel — can expose raw assessment reason/detail;
   - `RefreshWhile` polling when an assessment run is `running`;
   - approval (`approveContentJobArtifactAction`), keep-waiting (`keepWaitingOnEditorialAction`)
     and delivery-reconciliation cards — a newer assessment row displaces the ordinary held/verified
     run, hiding its approval/reconcile controls;
   - `RunArtifact` and earlier-draft details — can show empty artifact fields or raw assessment
     execution as the latest artifact;
   - Executions table/mobile cards — render raw `run.stage` and fallback `plainJobReason`.
   Needed: derive all generic latest/action/approval/artifact/history panels from the latest
   **ordinary** run (shared marker exclusion, e.g. an ordinary-runs reader or filtering
   `readContentJobRuns`/`countContentJobRuns` for the generic section) while keeping approval,
   keep-waiting and reconcile controls tied to the ordinary run even when a newer assessment run
   exists. Render assessment executions separately through the existing safe summary/receipt
   (`?assessment=<executionId>` and `ResearchAssessmentReceipt`), with no raw stage, reason code,
   reason detail, lease or JSON in generic tables. Keep exact-execution links rather than a
   "latest assessment" assumption.

## Remaining activation work and out-of-scope flags

- **Assessment-specific recovery is still required before activation:** generic sweeps no longer
  re-lease or enqueue assessment runs, so production needs a dedicated assessment recovery path
  that applies the persistence pre-start re-lease and explicit post-start reconciliation rules
  without generic attempt failures or generic queue dispatch.
- **Worker/queue consumer wiring:** the queue consumer must still call the isolated queue router
  before generic execution; this slice adds no Worker/queue registration.
- **UI latest panels** remain as described in the handoff above; no UI file was changed here.
- **Other read-only queries noted:** `turn-briefing.ts` selects only
  `content_job_runs.outcome = 'succeeded'`, a state assessment runs never enter, so it was not
  changed; `tenant-provisioning.ts` deletes runs by owning customer as part of tenant removal and
  was left unchanged.
