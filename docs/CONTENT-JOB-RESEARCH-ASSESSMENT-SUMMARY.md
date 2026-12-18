# Isolated research-assessment Jobs summary read model (not wired)

**Status: isolated opt-in read model, tests and docs only. Not wired into any page, route,
component, action or shared module, and no numbered migration or live/service call is added.**

This slice prepares a tenant-scoped Jobs assessment summary for the existing job-detail route to
consume later:

- `apps/web/src/lib/content-job-research-assessment-summary.ts` — isolated read model using the
  `1c0afac` persistence scoped reader (`readResearchAssessmentRunForCustomer`) and an injected
  trusted clock sampled after the read.
- `apps/web/tests/content-job-research-assessment-summary.test.ts` — always-on disposable D1
  proof.
- `apps/web/tests/content-job-research-assessment-executor.test.ts` — configured real executor
  proof extended to read the safe summary after completion and prove zero new service calls.
- `apps/web/src/lib/content-job-research-assessment-receipt.ts` and
  `apps/web/src/components/content-job-research-assessment-receipt.tsx` — isolated scoped receipt
  loader/URL helper and read-only server component documented in
  `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-RECEIPT.md`.
- `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-EXECUTOR.md` and
  `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-PERSISTENCE.md` — related isolated contracts.

No page, route, shared code, migration, Worker, queue consumer or live service is changed or used.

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
| `reconciliation_required` | Interrupted | The Editorial research assessment was interrupted and needs reconciliation. No recommendation is available yet. |
| `new` | Editorial suggests new content | Editorial's research assessment suggests new coverage for this topic. |
| `update_existing` | Editorial suggests an update | Editorial's research assessment suggests updating existing content. |
| `skip` | Editorial suggests no action | Editorial's research assessment recommends no editorial action for this topic. |
| `needs_reporting` | Editorial needs more information | Editorial needs more information before it can make a research assessment decision. |
| `hold` | Editorial needs review | Editorial's research assessment needs a person to review it. |

## Consistent states and fail-closed checks

The summary maps only these persisted states, using the trusted clock sampled after the read:

- **Queued:** stage `research_assessment_claimed`, outcome `running`, result `null`, dispatch
  `null`. A pre-start expired lease remains queued ("waiting for pickup") until begin/recovery.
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
- **Recommendation:** stage `research_assessment_held`, outcome `held`, validated result present
  with an allowlisted decision (`new`, `update_existing`, `skip`, `needs_reporting`, `hold`),
  pinned dispatch present, result attempt equal to the pinned dispatch attempt, and lease cleared.

Everything else returns `inconsistent_state` — for example a claimed run with a result or pinned
dispatch, malformed active lease expiry, inflight with a result/non-running outcome or arbitrary
lease drift that is not an authoritative recovery, held stage without a result, terminal held or
reconciliation run with an uncleared lease, result with non-held outcome, reconciliation with a
result, unknown stage, or failed/succeeded terminal outcomes.

## Proof

`apps/web/tests/content-job-research-assessment-summary.test.ts` applies only the proposed
fixture SQL and proves:

- queued -> assessing transitions and exact allowlisted copy, including an expired pre-start
  queued lease remaining waiting for pickup;
- wrong customer, wrong job, wrong run, empty identifier and non-assessment run rejection as
  `not_found`;
- post-start recovery re-leased inflight and explicit reconciliation-required hold both return
  `reconciliation_required` without leaking recovery owner, lease or reason codes;
- injected-clock exact boundary: `expiry - 1` assessing, `expiry` and `expiry + 1` interrupted;
  event-order regression proves the clock is sampled after the awaited scoped read;
- malformed active lease expiration fails closed; terminal held and reconciliation runs with an
  uncleared lease fail closed;
- all five recommendation decisions (`new`, `update_existing`, `skip`, `needs_reporting`, `hold`)
  map to their fixed Editorial-attributed plain-language summaries without echoing raw persisted
  reasons, leases, assignment/provider pins, digests, tokens, findings or internal JSON;
- inconsistent stage/outcome/result/dispatch mutations fail closed as `inconsistent_state`;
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

## UI integration gap (deliberate, not changed here)

The existing Jobs job-detail page (`app/c/[customerId]/jobs/[jobId]/page.tsx`) and list views are
unchanged. Today they render the latest run's raw `stage`, generic outcome label and
`plainJobReason(latest.reasonCode)`. Assessment stages/reason codes are not in the generic copy
map, so the page currently falls back to underscore-replaced labels and does not render this
dedicated summary or the isolated receipt component.

The isolated receipt slice in `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-RECEIPT.md` already provides
the URL helper (`researchAssessmentReceiptHref`), explicit owner/job/exact-execution scoped loader
(`loadResearchAssessmentReceipt`) and read-only server component (`ResearchAssessmentReceipt`),
with disposable D1 and configured executor proof. It is not imported by the page yet.

Before wiring this read model into the UI:

1. Add/review the numbered migration containing the proposed additive assessment columns/triggers
   and complete the activation guards in the persistence and executor docs (dedicated dispatch,
   generic claim/recovery exclusion, approval/delivery/generation guards).
2. In the job-detail route, after `requireAccess(customerId)`, derive the authorized owning
   customer from `job.customerId` (never the `customerId === "all"` view), read only the exact
   `?assessment=<executionId>` query through `loadResearchAssessmentReceipt`, and render
   `ResearchAssessmentReceipt` for that run. Do not fall back to the latest run and do not show
   raw rejection reasons or internal identifiers.
3. Render only the allowlisted summary copy for assessment-intent runs, keeping it distinct from
   artifact `assessment`, evidence, draft output, approval and delivery controls. Do not offer
   approval/delivery or generic “Run now” resume for an assessment run without the dedicated
   assessment workflow.
4. Ensure the summary never appears as a draft/verified/approved/published state and that the
   existing generic run list does not expose raw assessment reason codes or lease data.

No page/route/shared edits or numbered migrations are part of this slice.
