# Isolated unregistered content-job queue router (not wired)

**Status: opt-in routing module plus disposable/configured proof, backed by real additive migration
`migrations/0062_content_job_research_assessment.sql`. Not imported by `worker.mjs`, the queue
consumer, scheduler, actions or any shared entrypoint. No queue activation, live/service call,
remote apply, build or deployment is added.**

This module routes the **existing** Platform `content-job/1` queue message between the existing
generic content-job executor and the isolated research-assessment executor:

- `apps/web/src/lib/content-job-queue-router.ts` — the isolated router.
- `apps/web/tests/content-job-queue-router.test.ts` — always-on disposable D1 proof.
- `apps/web/tests/content-job-research-assessment-executor.test.ts` — configured real-executor
  proof now originates the run and captured message through the isolated manual admission service,
  then routes that captured assessment message through the router into the real executor and page
  receipt before/after completion.
- `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-EXECUTOR.md`,
  `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-PERSISTENCE.md`,
  `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-ADMISSION.md` and
  `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-RECEIPT.md` — related contracts.

No Worker, scheduler, queue consumer, shared content-job runtime code or live service is changed
or used; migration 0062 is the only schema addition and remains local/unapplied remotely.

## API

```ts
routeContentJobMessage(
  {
    database,
    message,          // raw unknown existing `content-job/1` body
    recoveryLease?,   // optional explicit expected assessment recovery lease
  },
  {
    assessment,       // injected ResearchAssessmentExecutorDeps
    genericExecutor,  // injected (database, message, nowMs) => ContentJobExecution
    now?,             // fresh clock for generic executor call
  },
)
```

Result:

```ts
type ContentJobQueueRouterOutcome =
  | { route: "assessment"; outcome: ExecuteResearchAssessmentOutcome }
  | { route: "generation"; outcome: ContentJobExecution }
  | {
      route: "rejected";
      reason:
        | "malformed_message"
        | "not_found"
        | "stale_message"
        | "invalid_run_definition"
        | "job_missing"
        | "assessment_marker_conflict";
    };
```

## Authoritative resolution, never message-selected route

The existing `content-job/1` message has only `kind`, `version`, `executionId`,
`definitionRevision` and `leaseOwner`; it carries no assessment marker. The router resolves the
route only from stored Platform state:

1. Validate the raw body with `isContentJobMessage`; malformed bodies are rejected before any
   database read.
2. Read the stored run (`readContentJobRun`) by `message.executionId`; missing rows reject
   `not_found`; `definitionRevision` mismatch rejects `stale_message`.
3. Parse the stored frozen definition's job/owner/revision binding, verify it matches the stored
   run (`invalid_run_definition` otherwise), and read the stored job scoped to that owner
   (`job_missing` if missing or mismatched). The current job revision is not required to equal the
   frozen run revision; an already-created execution keeps its frozen definition.
4. Resolve assessment vs generation from the **stored row's** ordinary migration columns:
   - assessment stage prefix (`research_assessment_*`) **and** assessment occurrence prefix
     (`research_assessment:`) must both be present to route to assessment;
   - both absent routes to the injected generic executor;
   - only one present rejects `assessment_marker_conflict` with no executor calls.
5. Extra fields on the message (for example `assessment: true` or `route: "assessment"`) are
   ignored; they can never select the route. The message is forwarded unchanged only after the
   stored row decides the route.

## Pre-0062 ordinary operation

Routing reads only `content_job_runs`/`content_jobs` columns that exist before migration 0062
(`stage`, `occurrence_key`, frozen definition, job binding). For an ordinary non-assessment run it
routes to the injected generic executor without querying any assessment column, so an ordinary
pre-0062 database works normally. Only a row whose stored stage **and** occurrence are both
assessment markers reaches the assessment executor and the columns added by migration 0062.

## Assessment execution and recovery credentials

- An assessment route calls the existing real `executeResearchAssessmentRun` with the injected
  `assessment` dependencies and the authoritative `job.customerId` (resolved from stored
  definition + job, never taken from the queue message).
- The router forwards `recoveryLease` unchanged only to the assessment executor. It never infers
  recovery credentials from the current row and never passes them to the generic executor.
- Assessment deliveries — including queued, live duplicate, terminal duplicate, malformed, stale,
  conflicting-marker and recovered post-start deliveries — never call the injected generic
  executor. The assessment executor still owns duplicate/recovery/binding validation and rejects
  safely.
- The generic route calls `genericExecutor(database, message, nowMs)` exactly once for ordinary
  rows and never calls the assessment dependencies.

## Proof

`apps/web/tests/content-job-queue-router.test.ts` uses the full migrated in-memory database
including migration 0062 where assessment rows exist (and a pre-0062 fixture for ordinary routing)
and proves:

- malformed messages, missing rows, stale revisions, malformed stored definitions and missing jobs
  reject with zero generic, provider, Editorial or trusted-read calls;
- assessment stage/occurrence marker conflicts in both directions reject
  `assessment_marker_conflict` with zero calls;
- extra message fields claiming assessment/generation cannot override stored-row routing;
- an ordinary run on a pre-0062 migrated database with **no** assessment columns routes through
  the injected generic executor into real `runContentJob` and completes normally, with zero
  assessment calls;
- live duplicate, terminal duplicate, malformed and stale assessment deliveries make zero generic
  calls;
- a recovered post-start assessment with missing/wrong explicit recovery lease rejects
  `recovery_lease_required`/`attempt_mismatch`/`lease_mismatch` with zero calls, and the exact
  explicit recovery lease reaches `reconciliation_required` with zero generic/provider/Editorial
  calls.

The configured real executor proof in `content-job-research-assessment-executor.test.ts` now
originates the job and captured dispatched message through the unregistered action boundary
(`content-job-research-assessment-action.ts`) and the isolated manual admission service (which
returns the exact receipt link before router/executor calls, denies `"all"`/wrong scope before DB
and replays without another send) and routes that captured message through this router into the
real provider/Editorial executor and page receipt:

- the action/admission path resolves one trusted scoped assignment, admits and dispatches once;
  the returned link equals the page link and before execution the page/link shows `Queued`;
- the captured message routes `assessment` (never generic) and performs the real two provider GETs
  and one Editorial POST;
- after completion the exact link/page shows “Editorial suggests no action” despite a newer run,
  all with zero new service calls;
- a recovered post-start newer assessment routes through the router with explicit recovery
  credentials to `reconciliation_required`;
- terminal duplicate and malformed deliveries route/reject with zero generic calls and unchanged
  service counts.

Run from `apps/web`:

```bash
npx vitest run tests/content-job-queue-router.test.ts
npx vitest run tests/content-job-research-assessment-receipt.test.tsx
npx vitest run tests/content-job-research-assessment-page.test.tsx
npx vitest run tests/content-job-research-assessment-summary.test.ts
npx vitest run tests/content-job-research-assessment-admission.test.ts

EDITORIAL_CHECKOUT=<path-to-editorial-checkout> \
  npx vitest run tests/content-job-research-assessment-executor.test.ts

npx eslint --max-warnings 0 \
  src/lib/content-job-queue-router.ts \
  src/lib/content-job-research-assessment-executor.ts \
  src/lib/content-job-research-assessment-admission.ts \
  tests/content-job-queue-router.test.ts \
  tests/content-job-research-assessment-admission.test.ts \
  tests/content-job-research-assessment-executor.test.ts
npx tsc --noEmit --incremental false
```

## Activation guards still required

The router is isolated and unregistered. Before production queue wiring:

1. Migration 0062 supplies the additive assessment columns/triggers locally; satisfy the
   remaining persistence/executor activation guards before wiring.
2. `worker.mjs`/queue consumer must validate and call this router (or equivalent) before any
   generic `runContentJob` call; it must not run both executors or retry a post-start assessment.
3. Production must supply the real `ResearchAssessmentExecutorDeps` (provider/Editorial clients,
   trusted scoped assignment/receipt reads, fresh clock). The isolated bounded recovery service
   (`docs/CONTENT-JOB-RESEARCH-ASSESSMENT-RECOVERY.md`) directly reconciles expired inflight rows
   without enqueue; if a crash-after-rotation delivery still reaches the router, explicit recovery
   credentials must come only from the authoritative persisted recovery result.
4. Generic manual claim, recovery/sweep, generic executor, dispatch/dispatch-failure, approval,
   delivery reconciliation, observation resume, scheduled-drafts, sweep shadow and monitoring now
   share alias-safe assessment stage/occurrence marker exclusions (see
   `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-GENERIC-EXCLUSIONS.md`); the bounded assessment recovery
   service is isolated/unregistered and Worker/queue router wiring is still required before
   activation. Generic Jobs list/detail latest, counts/history and separate assessment link are
   implemented in the generic exclusions doc; migration 0062 is the only schema addition and no
   shared Worker/scheduler/queue edit, remote migration apply, build, deployment or activation is
   part of this slice.
