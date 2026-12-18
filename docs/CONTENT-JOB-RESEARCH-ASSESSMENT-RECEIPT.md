# Isolated research-assessment Jobs receipt component and scoped loader (not wired)

**Status: isolated opt-in server-rendered read-only receipt, loader, URL helper, tests and docs
only. Not wired into any page, route, action, Worker or shared entrypoint, and no numbered
migration or live/service call is added.**

This slice prepares the UI artifact the existing job-detail route can render later for one exact
execution at `/c/<customerId>/jobs/<jobId>?assessment=<executionId>`:

- `apps/web/src/lib/content-job-research-assessment-receipt.ts` — URL helper and scoped loader.
- `apps/web/src/components/content-job-research-assessment-receipt.tsx` — standalone
  server-rendered read-only receipt using the existing Jobs `ops-*` styles.
- `apps/web/tests/content-job-research-assessment-receipt.test.tsx` — always-on disposable D1 and
  React server-rendering proof.
- `apps/web/tests/content-job-research-assessment-executor.test.ts` — configured real executor
  proof extended to render the same receipt link before and after executor calls.

No page, route, shared code, migration, Worker, queue consumer or live service is changed or used.

## URL helper

```ts
researchAssessmentReceiptHref(ownerId, jobId, executionId)
// "/c/<customerId>/jobs/<jobId>?assessment=<executionId>"
```

- `RESEARCH_ASSESSMENT_RECEIPT_QUERY_PARAM` is `"assessment"`.
- Path and query segments are encoded; the helper only builds the link and performs no lookup.
- The query names one exact execution. It is never interpreted as "the latest run".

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

- The caller must pass the already authorized owner id (after the future route's
  `requireAccess(customerId)`). The loader explicitly rejects empty ids and `"all"`; the operator
  `"all"` view is never treated as an owner.
- It explicitly checks that the job exists and belongs to that owner (`job.id === jobId` and
  `job.customerId === ownerId`), then that the **exact** execution id belongs to that job
  (`readContentJobRunForCustomer`), then calls the isolated summary reader with that owner, job and
  execution id and passes the injected trusted clock through.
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
  execution id, job id, customer id, timestamps or internal JSON.
- Has no forms, buttons, links, inputs or generic generation/approval/delivery controls. It cannot
  start a run, resume generation, approve, verify or deliver.
- For missing/foreign/unavailable ids it renders one identical neutral panel: “This assessment
  receipt is not available.” No id, existence hint or rejection reason is rendered.
- No copy implies a draft was created, verified, approved or published.

## Proof

`apps/web/tests/content-job-research-assessment-receipt.test.tsx` applies only the proposed
fixture SQL and proves:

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
  forms/buttons/links/raw reasons/internal data.

The configured real executor proof in
`content-job-research-assessment-executor.test.ts` uses the real provider/Editorial clients and
resolver bridge and additionally proves on the same link:

- before executor calls, the receipt is `Queued` and provider/Editorial/lookup/bridge service
  counts remain zero;
- after completion, the same link renders “Editorial suggests no action” with safe Editorial copy,
  even after a newer assessment run is admitted on the same job and is now the latest execution;
- the newer execution's link renders queued, proving exact execution rather than latest;
- cross-tenant and missing executions render one indistinguishable unavailable panel with no ids,
  controls, raw reasons or forbidden wording;
- all provider GET, Editorial POST, lookup, bridge call and response counts remain unchanged — zero
  new service calls from receipt loading/rendering.

Run from `apps/web`:

```bash
npx vitest run tests/content-job-research-assessment-receipt.test.tsx
npx vitest run tests/content-job-research-assessment-summary.test.ts

EDITORIAL_CHECKOUT=<path-to-editorial-checkout> \
  npx vitest run tests/content-job-research-assessment-executor.test.ts

npx eslint --max-warnings 0 \
  src/lib/content-job-research-assessment-receipt.ts \
  src/components/content-job-research-assessment-receipt.tsx \
  tests/content-job-research-assessment-receipt.test.tsx \
  tests/content-job-research-assessment-executor.test.ts
npx tsc --noEmit --incremental false
```

## UI integration gap (deliberate, not changed here)

The existing Jobs job-detail page remains unchanged. Future wiring must:

1. Keep the proposed additive columns/triggers behind a reviewed numbered migration and satisfy the
   persistence/executor activation guards before runtime use.
2. After `requireAccess(customerId)`, derive the owner from the authorized page's
   `job.customerId` (never `customerId === "all"`), read `searchParams.assessment`, call
   `loadResearchAssessmentReceipt(database, job.customerId, job.id, executionId)` and render
   `ResearchAssessmentReceipt`. Do not fall back to the latest run and do not expose raw rejection
   reasons.
3. Keep the receipt separate from artifact `assessment`, evidence, draft output, approval and
   delivery UI, and do not offer generic “Run now” or approval/delivery controls for an assessment
   execution without the dedicated assessment workflow.

No page, route, shared-module or numbered-migration edits are part of this slice.
