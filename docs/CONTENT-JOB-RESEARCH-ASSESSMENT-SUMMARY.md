# Research-assessment Jobs summary read model (read-only query wired)

**Status: read model plus read-only `?assessment=<executionId>` receipt query wired into the
existing job-detail page, backed by real additive migration
`migrations/0062_content_job_research_assessment.sql`. No jobs/scheduler/Worker/queue activation or
live/service call, remote apply, build or deployment is added.**

This slice prepares a tenant-scoped Jobs assessment summary for the existing job-detail route to
consume later:

- `apps/web/src/lib/content-job-research-assessment-summary.ts` — isolated read model using the
  `1c0afac` persistence scoped reader (`readResearchAssessmentRunForCustomer`) and an injected
  trusted clock sampled after the read.
- `apps/web/tests/content-job-research-assessment-summary.test.ts` — always-on disposable D1
  proof.
- `apps/web/tests/content-job-research-assessment-executor.test.ts` — configured real executor
  proof extended to read the safe summary after completion and prove zero new service calls.
- `apps/web/src/lib/content-job-research-assessment-receipt.ts`,
  `apps/web/src/components/content-job-research-assessment-receipt.tsx` and
  `apps/web/src/app/c/[customerId]/jobs/[jobId]/page.tsx` — read-only exact-execution receipt
  loader/URL helper, server component and job-detail `?assessment=<executionId>` query branch
  documented in `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-RECEIPT.md`.
- `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-EXECUTOR.md` and
  `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-PERSISTENCE.md` — related isolated contracts.

No Worker, queue consumer, scheduler/jobs activation or live service is changed or used;
migration 0062 is the only schema addition and remains local/unapplied remotely. The generic
job-detail path now renders ordinary-only latest/count/history plus a separate latest assessment
receipt link when one exists, without exposing raw assessment internals.

## API

```ts
readResearchAssessmentJobSummary(database, customerId, jobId, runId, now = () => Date.now())
```

The read model calls only `readResearchAssessmentRunForCustomer` and returns:

```ts
type ResearchAssessmentJobSummaryReadResult =
  | {
      state: "available";
      summary: {
        status: ResearchAssessmentJobSummaryStatus;
        title: string;
        detail: string;
      };
    }
  | { state: "rejected"; reason: "not_found" | "inconsistent_state" };
```

- Wrong customer, wrong job/run, empty identifiers, missing run or a non-assessment run return
  `{ state: "rejected", reason: "not_found" }`. The scoped reader rejects the other tenant's
  job/run before any summary is built, so another tenant cannot discover whether it exists.
- Any unrecognized or inconsistent stage/outcome/result/dispatch combination fails closed as
  `{ state: "rejected", reason: "inconsistent_state" }`.
- The trusted clock (`now: () => number`) is sampled **after** the awaited scoped read,
  immediately before synchronous expiry validation. Invalid/non-finite clock output fails closed
  as `inconsistent_state`.
- An available summary has only three keys: `status`, `title`, `detail`. It never includes
  intent, provider assignment/digest, dispatch metadata, lease owners/expiry, attempt numbers,
  raw result reason codes, evidence/findings, tokens, IDs, timestamps or internal JSON.

## Allowlisted plain-language statuses

`RESEARCH_ASSESSMENT_JOB_SUMMARY_STATUSES` is the fixed allowlist. Copy is fixed per status and
never interpolates persisted reason codes or prose. Editorial owns the assessment decisions;
shared research data does not recommend content. New/update/skip copy is attributed to Editorial,
skip means no editorial action is recommended (not that the market did not change), and
needs_reporting copy stays neutral about why more input is needed. None of the copy implies that
a draft was created, verified, approved or published.

| Status | Title | Detail |
|---|---|---|
| `queued` | Queued | The Editorial research assessment is waiting to start. |
| `assessing` | Assessing | The Editorial research assessment is in progress. |
| `dispatch_failed` | Not started | The Editorial research assessment could not be queued and was not run. No recommendation is available. |
| `recovery_exhausted` | Not started | The Editorial research assessment could not be started and was not run. No recommendation is available. |
| `reconciliation_required` | Interrupted | The Editorial research assessment was interrupted and needs reconciliation. No recommendation is available yet. |
| `interrupted` | Interrupted | The Editorial research assessment was interrupted before a recommendation was recorded. No recommendation is available. |
| `new` | Editorial suggests new content | Editorial's research assessment suggests new coverage for this topic. |
| `update_existing` | Editorial suggests an update | Editorial's research assessment suggests updating existing content. |
| `skip` | Editorial suggests no action | Editorial's research assessment recommends no editorial action for this topic. |
| `needs_reporting` | Editorial needs more information | Editorial needs more information before it can make a research assessment decision. |
| `hold` | Editorial needs review | Editorial's research assessment needs a person to review it. |

## Consistent states and fail-closed checks

The summary maps only these persisted states, using the trusted clock sampled after the read:

- **Queued:** stage `research_assessment_claimed`, outcome `running`, result `null`, dispatch
  `null`. A pre-start expired lease remains queued ("waiting for pickup") until begin/recovery.
- **Not started / dispatch failed:** stage `research_assessment_claimed`, outcome `held`, reason
  code `queue_unavailable`, a parseable `finishedAt`, lease cleared, result `null` and dispatch
  `null` — the durable row written by the isolated assessment-specific failure CAS
  (`markResearchAssessmentDispatchUnavailable`) when no queue was available or the queue send
  failed before any worker began. Generic `dispatchContentJob` / `markDispatchFailed` now refuses
  assessment rows entirely. The safe summary is `dispatch_failed` / "Not started" and never claims
  queued, assessing, generation or a recommendation. A claimed held row without those exact fields
  still fails closed.
- **Not started / recovery exhausted:** stage `research_assessment_claimed`, outcome `failed`,
  reason code `attempts_exhausted`, parseable `finishedAt`, lease owner and expiry both `null`,
  dispatch `null` and result `null`. This is the truthful terminal state written by bounded
  recovery when a never-started claimed run exhausts attempts; any other failed/claimed combination,
  wrong code, non-null lease/dispatch/result, missing/invalid finished timestamp or wrong stage fails
  closed as `inconsistent_state`. The exact receipt renders the fixed "Not started" copy with no
  raw code and no refresh.
- **Assessing:** stage `research_assessment_inflight`, outcome `running`, result `null`, pinned
  dispatch present, current run lease owner/attempt/expiry equal to the pinned dispatch, lease
  expiry is a parseable timestamp, and `leaseExpiresAt > nowMs`.
- **Interrupted / reconciliation:** either
  - stage `research_assessment_inflight` with pinned dispatch still original but active matching
    lease expiry `<= nowMs` (expired active inflight), or
  - stage `research_assessment_inflight` re-leased by recovery (owner changed and attempt
    advanced) before the reconciliation hold, or
  - stage `research_assessment_reconciliation_required`, outcome `held`, result `null`, pinned
    dispatch present, attempt advanced beyond the pinned dispatch attempt, and lease cleared.
- **Interrupted / self-interrupted failure:** stage `research_assessment_interrupted`, outcome
  `held`, reason code `research_assessment_interrupted`, parseable `finishedAt`, lease owner and
  expiry both `null`, result `null`, pinned dispatch present, and `attempt` equal to the pinned
  dispatch attempt (not advanced). This is the terminal held state written by the executor's
  atomic self-interrupt after a post-begin provider/Editorial/malformed-response failure. The
  fixed summary is `interrupted` / "Interrupted" with no refresh, retry or recommendation; the
  persisted reason detail and any failure specifics are never rendered. Any malformed variant
  (uncleared lease, present result, advanced attempt, running/failed outcome, wrong reason code,
  missing/invalid finished timestamp or wrong stage) fails closed as `inconsistent_state`.
- **Recommendation:** stage `research_assessment_held`, outcome `held`, validated result present
  with an allowlisted decision (`new`, `update_existing`, `skip`, `needs_reporting`, `hold`),
  pinned dispatch present, result attempt equal to the pinned dispatch attempt, and lease cleared.

Everything else returns `inconsistent_state` — for example a claimed run with a result or pinned
dispatch, malformed active lease expiry, inflight with a result/non-running outcome or arbitrary
lease drift that is not an authoritative recovery, held stage without a result, terminal held or
reconciliation run with an uncleared lease, result with non-held outcome, reconciliation with a
result, unknown stage, or failed/succeeded terminal outcomes.

## Proof

`apps/web/tests/content-job-research-assessment-summary.test.ts` uses the full migrated in-memory
database including migration 0062 and proves:

- queued -> assessing transitions and exact allowlisted copy, including an expired pre-start
  queued lease remaining waiting for pickup;
- dispatch failure from the assessment-specific CAS maps to the fixed `dispatch_failed` / "Not started"
  summary while claimed held rows missing the exact durable failure markers still fail closed;
- bounded recovery exhaustion maps only the exact claimed/failed/`attempts_exhausted`/cleared-lease/
  null-dispatch/null-result state to fixed `recovery_exhausted` / "Not started", and every malformed
  exhausted variant (wrong outcome/reason/stage, lease still present, dispatch/result present,
  missing/invalid finished timestamp) fails closed as `inconsistent_state`;
- wrong customer, wrong job, wrong run, empty identifier and non-assessment run rejection as
  `not_found`;
- post-start recovery re-leased inflight and explicit reconciliation-required hold both return
  `reconciliation_required` without leaking recovery owner, lease or reason codes;
- the exact self-interrupted held state returns fixed `interrupted` / "Interrupted" with no
  refresh/retry/recommendation and no raw detail, while every malformed interrupted variant
  fails closed as `inconsistent_state`;
- injected-clock exact boundary: `expiry - 1` assessing, `expiry` and `expiry + 1` interrupted;
  event-order regression proves the clock is sampled after the awaited scoped read;
- malformed active lease expiration fails closed; terminal held and reconciliation runs with an
  uncleared lease fail closed;
- all five recommendation decisions (`new`, `update_existing`, `skip`, `needs_reporting`, `hold`)
  map to their fixed Editorial-attributed plain-language summaries without echoing raw persisted
  reasons, leases, assignment/provider pins, digests, tokens, findings or internal JSON;
- inconsistent stage/outcome/result/dispatch mutations fail closed as `inconsistent_state`;
- every `RESEARCH_ASSESSMENT_JOB_SUMMARY_STATUSES` entry, including the new `interrupted`, has
  fixed safe copy and maps in the read-only receipt with tone `failed` and no controls or refresh;
- serialized summaries contain only allowlisted status/title/detail and never contain forbidden
  draft/verified/approved/published wording.

The configured real executor proof in `content-job-research-assessment-executor.test.ts` calls
`readResearchAssessmentJobSummary` after the real provider/Editorial run completes and asserts:

- the summary is `skip` / “Editorial suggests no action” with exact safe copy using the injected
  `NOW_MS` clock;
- no forbidden wording, raw reason, finding text, owner, tokens, assignment/profile IDs or
  internal schema names appear in the summary;
- another customer receives `not_found`;
- provider GETs, Editorial POST, lookup reads, bridge calls and response counts are unchanged —
  zero new service calls.

Run from `apps/web`:

```bash
# Always-on summary tests.
npx vitest run tests/content-job-research-assessment-summary.test.ts

# Configured real executor proof (also exercises the summary after completion).
EDITORIAL_CHECKOUT=<path-to-editorial-checkout> \
  npx vitest run tests/content-job-research-assessment-executor.test.ts

npx eslint --max-warnings 0 \
  src/lib/content-job-research-assessment-summary.ts \
  tests/content-job-research-assessment-summary.test.ts \
  tests/content-job-research-assessment-executor.test.ts
npx tsc --noEmit --incremental false
```

## UI integration status

The existing Jobs job-detail page (`app/c/[customerId]/jobs/[jobId]/page.tsx`) now handles one
read-only query branch: after `requireAccess(customerId)`, if `?assessment=<executionId>` is
present it loads that exact execution through `loadResearchAssessmentReceipt` and renders only
`ResearchAssessmentReceipt` (plus existing `RefreshWhile` only for `queued`/`assessing`, never for
`interrupted` or the other terminal states). It runs
before the generic job/runs loader and has no generic Run now/resume/approval/delivery controls.
Without the query parameter the page renders ordinary-only latest/count/history through the
ordinary run readers and, when an owner-scoped latest assessment exists, a separate existing-style
`ops-facts` link to that exact receipt. It displays no raw assessment stage/reason/detail and works
on a pre-0062 database without the assessment columns added by migration 0062.

Ambiguous array values, empty values, `customerId === "all"`, missing and foreign ids all render
one indistinguishable unavailable receipt. The loader checks the already-read execution's ordinary
`stage` before accessing the 0062 assessment columns and catches read failures, so ordinary
pre-0062 databases never surface missing-column exceptions.

Remaining activation work (not part of this slice):

1. Migration 0062 now supplies the additive assessment columns/triggers locally. Complete the
   remaining activation guards in the persistence and executor docs (dedicated assessment recovery
   wiring, Worker/queue router wiring). The isolated bounded recovery service exists in
   `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-RECOVERY.md` but is unregistered; generic
   claim/recovery/executor/dispatch/approval/delivery/resume, scheduled-drafts, sweep shadow and
   monitoring exclusions are in place; see
   `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-GENERIC-EXCLUSIONS.md`.
2. Do not register a jobs/scheduler/Worker/queue path for assessment writes until those guards
   are in place. The page query is read-only; it never starts a run, approves or delivers.
3. Keep the receipt distinct from artifact `assessment`, evidence, draft output, approval and
   delivery UI. Generic Jobs list/detail latest, counts and history now exclude assessment markers
   and expose only a separate owner-scoped latest receipt link (see
   `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-GENERIC-EXCLUSIONS.md`); raw assessment stage/reason
   internals are not shown and ordinary approval controls are not displaced.

No Worker/scheduler/queue activation, remote migration apply, build or deployment is part of this
slice.
