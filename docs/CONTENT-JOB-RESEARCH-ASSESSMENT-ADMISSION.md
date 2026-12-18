# Isolated unregistered manual research-assessment admission service

**Status: opt-in module, real additive migration
`migrations/0062_content_job_research_assessment.sql`, and disposable D1 proof. Not imported by any
route, action, Worker, queue consumer, scheduler or shared entrypoint. No live queue send, remote
apply, build, deployment, queue activation or runtime registration is added.**

This slice adds one service that starts a manual research-assessment run from only an authorized
customer context, a job id and a request id:

- `apps/web/src/lib/content-job-research-assessment-admission.ts` — the isolated admission
  service. It resolves one trusted scoped assignment through an injected resolver, derives the
  canonical expected-assignment digest internally, admits through the existing
  `admitResearchAssessmentRun` primitive, runs an isolated assessment-specific send path using the
  existing `content-job/1` message contract (`queueMessage`), and returns the exact read-only
  receipt link immediately without waiting for execution. It never calls the generic
  `dispatchContentJob`/`markDispatchFailed` path and logs no raw send errors.
- `apps/web/src/lib/content-job-research-assessment-action.ts` — the isolated, unregistered action
  boundary in front of that service. It has no `"use server"` registration, no route or Worker
  import and no runtime importer; it accepts injected auth/db/resolver/send/clock dependencies,
  calls trusted authorization before any database or resolver work, enforces an exact-owner scope
  and a strict one-field form, and returns only an exact receipt redirect or one fixed safe error.
- `apps/web/tests/content-job-research-assessment-admission.test.ts` and
  `apps/web/tests/content-job-research-assessment-action.test.ts` — always-on disposable D1
  proofs for the admission service and action boundary.
- `apps/web/tests/content-job-research-assessment-executor.test.ts` — configured router ->
  executor -> page proof now originates through the action boundary.
- `apps/web/src/lib/content-job-research-assessment-summary.ts` and
  `apps/web/src/components/content-job-research-assessment-receipt.tsx` — add one safe
  `dispatch_failed` / "Not started" summary for the durable failed-dispatch row; no raw reason or
  identifier is exposed.
- `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-PERSISTENCE.md`,
  `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-EXECUTOR.md`,
  `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-QUEUE-ROUTER.md`,
  `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-RECEIPT.md` and
  `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-SUMMARY.md` — related contracts.

No Worker, scheduler, queue consumer, route, action, shared content-job runtime code or live
service is changed or used. Migration 0062 is the only schema addition and remains local/unapplied
remotely.

## API

```ts
requestManualResearchAssessmentAdmission(
  {
    database,
    authorizedCustomer: { customerId }, // already authorized owner; never "all"
    jobId,
    requestId,
  },
  {
    resolveAssignment(scope), // injected trusted scoped resolver
    send,                     // injected existing ContentJobSend, or null when no queue exists
    now?,                     // fresh clock for admission/dispatch, defaults to Date.now
  },
)
```

Callers provide only the authorized customer context, the job id and the request id. They never
provide the site, definition revision, provider assignment pins, expected assignment, assignment
digest, lookup, write token or queue route. The service reads the persisted job itself and scopes
the resolver call to that exact customer, job, definition revision and destination/site:

```ts
type ResearchAssessmentAssignmentResolutionScope = {
  customerId: string;
  jobId: string;
  definitionRevision: number;
  siteId: string;
};
```

Result:

```ts
type ManualResearchAssessmentAdmissionOutcome =
  | {
      state: "queued";
      status: "claimed";
      dispatch: "queued";
      receipt: { ownerId; jobId; executionId; href };
      record: ResearchAssessmentRunRecord;
    }
  | {
      state: "dispatch_failed";
      status: "claimed" | "replayed";
      dispatch: "failed";
      receipt: { ownerId; jobId; executionId; href };
      record: ResearchAssessmentRunRecord;
    }
  | {
      state: "replayed";
      status: "replayed";
      dispatch: "not_sent";
      receipt: { ownerId; jobId; executionId; href };
      record: ResearchAssessmentRunRecord;
    }
  | {
      state: "dispatch_unconfirmed";
      status: "claimed" | "replayed";
      dispatch: "unconfirmed";
      receipt: { ownerId; jobId; executionId; href };
      record: ResearchAssessmentRunRecord | null;
    }
  | { state: "rejected"; reason: ManualAssessmentAdmissionRejectReason };
```

`receipt.href` is exactly `researchAssessmentReceiptHref(customerId, jobId, executionId)`:
`/c/<customerId>/jobs/<jobId>?assessment=<executionId>`. It is returned from the durable admitted
row before any executor, provider, Editorial, lookup or bridge call happens; the service never
waits for execution.

## Unregistered action boundary

`requestManualResearchAssessmentAction(customerId, jobId, formData, deps)` in
`content-job-research-assessment-action.ts` mirrors the existing Jobs action authorization shape
with every dependency injected by the future host wrapper (the module itself has no `"use server"`
directive, imports no runtime `actions.ts`, route or Worker code, and is not imported by any
runtime source):

```ts
deps: {
  requireAccess(customerId);   // existing Jobs auth ordering; runs first on the exact owner
  db();                        // only after authorization and form/scope checks
  resolveAssignment(scope);    // trusted scoped resolver passed to admission
  send;                        // existing ContentJobSend, or null when no queue is configured
  now?;                        // fresh clock passed to admission, defaults to Date.now
}
```

The boundary guarantees:

- **Authorization first:** `requireAccess(customerId)` runs before `db()`, the resolver or `send`.
  Its redirect/error propagates unchanged, as in existing Jobs actions. The returned session must
  be the exact requested owner: a customer session must carry that exact `customerId`; a trusted
  operator session may act on a specific non-`all` owner. `"all"`, missing/empty/malformed
  identifiers, a foreign/mismatched session or an invalid job id returns the fixed safe error
  before any database or resolver call.
- **Strict form:** `FormData` must contain exactly one string key named `requestId` with a bounded
  valid identifier. A missing/empty/blank/overlong/invalid value, repeated `requestId`, any extra
  key (including caller-supplied `siteId`, `definitionRevision`, `ownerId`, `providerAssignment`,
  `assignmentDigest`, lookup/queue/lease pins) rejects before database, resolver or send.
- **Narrow delegation:** only the validated `customerId`, `jobId` and `requestId` are passed to
  `requestManualResearchAssessmentAdmission`; no caller-supplied site, revision, assignment,
  digest, expected assignment or queue route is accepted.
- **Safe output only:** the result is exactly `{ kind: "redirect", location }` with the exact
  `researchAssessmentReceiptHref(customerId, jobId, executionId)` (for `queued`, `replayed`,
  `dispatch_failed` and `dispatch_unconfirmed`, after validating the receipt owner/job/href) or
  exactly `{ kind: "error", error: "assessment_unavailable" }` for any rejected admission, `db()`
  failure or admission exception. It never returns or logs rejection reasons, records, assignment
  or profile pins, service internals, queue errors, credentials, secrets or raw exception text.
- **Immediate response:** the action returns the redirect as soon as admission has durably
  admitted/queued (or replayed) the request; it never waits for queue consumption, provider GETs,
  lookup, Editorial or generation. Replaying the same form returns the same exact receipt redirect
  with zero resolver calls and zero extra sends.

The always-on `content-job-research-assessment-action.test.ts` proves auth-before-DB/resolver/send
ordering, `"all"`/wrong-scope/denied/invalid-target rejection before DB, repeated/extra/pin form
rejection before DB, safe mapping of every admission outcome (including queue failures and
every rejection/exception with no leaked reason/secret), replay with no extra resolver/send, and
source isolation (no `"use server"` directive, no runtime importer). The configured executor proof
originates through this action boundary and also proves denial before DB, immediate receipt
redirect before consumption, replay with no extra send/resolver, and then routes the captured
message through the router/executor to the real Editorial callback and page.

## Strict trusted assignment resolution

The injected resolver is called at most once per fresh request, only after the customer-scoped
manual active job has been read and no existing occurrence for this request was found. It returns
one candidate, or an array with exactly one candidate:

- `null`/`undefined`/`[]` -> rejected `assignment_missing`;
- more than one entry -> rejected `assignment_ambiguous`;
- resolver throws -> rejected `assignment_unavailable`.

The candidate is validated strictly with exactly these keys:

```ts
{
  assignmentId, jobId, definitionRevision, tenantId, siteId, runId, profileId,
  profileRevision, profileHash, topicIdentity,
  expectedAssignment, // strict market-intelligence expected assignment
}
```

Rules enforced before admission or dispatch:

- `expectedAssignment` is strictly parsed by `parseMarketIntelligenceExpectedAssignment`
  (strict identity/profile/scope/query-constraints/time shape and `purpose: "market"`).
- candidate `tenantId` and expected `identity.tenantId` must equal the authorized customer id;
- candidate `jobId` must equal the requested persisted job id (a same-site cross-job swap rejects
  `assignment_job_mismatch`);
- candidate `definitionRevision` must equal the requested persisted job revision
  (`assignment_revision_mismatch`);
- candidate `siteId` and expected `identity.siteId` must equal the persisted job's destination ref;
- candidate `runId` must equal expected `identity.runId`;
- candidate `profileRevision`/`profileHash` must equal the expected assignment profile pins; a
  malformed profile pin is rejected as `assignment_profile_mismatch`;
- `topicIdentity` must be a bounded valid identity (`assignment_topic_invalid` otherwise);
- missing/extra candidate keys, a caller-injected digest or malformed fields reject
  `assignment_invalid`;
- wrong tenant/site/profile/topic reject with their corresponding rejection reason;
- the canonical `assignmentDigest` is derived internally from the strictly parsed expected
  assignment via `canonicalExpectedAssignmentDigest`; no caller-supplied digest is accepted.

Every rejection happens before any `content_job_runs` insert or queue send.

## Admission, dispatch and truthful failure

1. Validate the authorized customer context (`customerId` is a bounded identifier and never
   `"all"`), job id and request id.
2. Read the job scoped to that customer; missing/foreign rejects `job_not_found`. An existing
   occurrence for this customer/job/revision/request id is read before eligibility or resolver
   checks, so a replay returns the original occurrence even if the job was later paused or the
   trusted mapping changed.
3. Require an active manual job with a destination ref; otherwise reject `job_not_eligible`.
4. Resolve and strictly validate one trusted assignment candidate and derive the canonical digest.
5. Call `admitResearchAssessmentRun` with the existing persistence inputs and a fresh namespaced
   lease owner (`assessment:<uuid>`). A raced `replayed` result returns that original record.
6. Build the existing `content-job/1` message with `queueMessage(run, originalLeaseOwner)` and
   call the injected send once directly (there is no generic `dispatchContentJob` call and no raw
   error logging). A missing or throwing send triggers the isolated assessment-specific failure CAS
   `markResearchAssessmentDispatchUnavailable`, which sets `queue_unavailable` **only** when the
   row is still at `research_assessment_claimed`/`running` with the exact original lease owner,
   attempt and expiry, and with null dispatch and result. If a consumer already began, completed
   or re-leased the run, or if the CAS loses, the row is never overwritten and the outcome is
   `dispatch_unconfirmed`, never `dispatch_failed`.
7. Read the customer-scoped durable record back and return the exact receipt link. A confirmed
   queued send returns `queued`; a confirmed CAS failure returns `dispatch_failed` with the
   readback record. Any post-insert readback failure (or a failed admission readback whose scoped
   occurrence can be recovered) returns `dispatch_unconfirmed` with the original receipt link
   rather than losing it or guessing. No generation, provider, Editorial, approval or delivery
   call is ever made by this service.

Replaying the same request returns the original occurrence's receipt and record:

- a queued original replays as `state: "replayed"`, `dispatch: "not_sent"` with zero resolver calls
  and zero additional sends, even if the mapping now resolves differently;
- a dispatch-failed original (exact claimed/held/`queue_unavailable` row with cleared lease and no
  dispatch/result) replays as `state: "dispatch_failed"`, `status: "replayed"`,
  `dispatch: "failed"` with zero resolver calls and zero additional sends; an unconfirmed/replayed
  read failure returns `dispatch_unconfirmed` with the original receipt instead of a rejection;
- a changed trusted assignment/digest for the same scoped occurrence conflicts at persistence and
  is rejected `request_conflict` without rewriting the original.

The durable dispatch-failure row (stage `research_assessment_claimed`, outcome `held`, reason code
`queue_unavailable`, cleared lease, no dispatch/result) is rendered by the read-only receipt as the
safe `dispatch_failed` summary ("Not started") rather than as queued or as a recommendation. A late
queue delivery after that failure routes to the assessment executor and rejects `terminal` with
zero provider, Editorial, trusted-read or generic calls. No generation is attempted, and the
receipt stays read-only.

## Proof

`apps/web/tests/content-job-research-assessment-admission.test.ts` uses the full migrated
in-memory database including migration 0062 and proves:

- success from authorized customer/job/request id only: resolver called with exact scoped
  customer/job/revision/site, digest derived internally from the strict expected assignment,
  one admitted claimed run and one captured dispatch message carrying that run's lease owner, exact
  receipt link returned immediately, receipt loader shows `queued`, no dispatch metadata/result/
  artifact/approval/delivery fields;
- replay after a mapping change: zero resolver calls, zero extra dispatch, identical receipt/record
  and both call counts unchanged;
- missing, ambiguous, throwing resolver, malformed strict expected assignment, caller-injected
  digest, wrong tenant, same-site cross-job swap, wrong definition revision, wrong site, wrong
  profile and invalid topic all reject before any run row or send;
- invalid authorized context (`"all"`, empty), foreign job, paused/scheduled job and invalid
  request id reject before resolver or send;
- dispatch send failure and missing queue config return `dispatch_failed` from the durable
  `held`/`queue_unavailable` row, return the exact receipt link, write no result/artifact/approval/
  delivery fields, render the receipt as `dispatch_failed`/"Not started", never generate, and
  replay returns the same failed receipt without resolving or sending again;
- send that begins work then throws leaves the pinned inflight row and returns
  `dispatch_unconfirmed` with the original link (receipt shows `Assessing`);
- send that completes work then throws leaves the held recommendation and returns
  `dispatch_unconfirmed` with the original link (receipt shows the Editorial decision);
- a late delivery of the original message after a confirmed failure routes `assessment` and rejects
  `terminal` with zero provider/Editorial/trusted-read/generic calls and an unchanged row;
- post-insert readback failure after a queued send returns `dispatch_unconfirmed` with the original
  receipt and leaves the queued row intact; failure-CAS readback failure returns
  `dispatch_unconfirmed` rather than claiming failure and preserves the link even when the durable
  CAS applied.

The configured real proof in `content-job-research-assessment-executor.test.ts` now originates
its manual job and captured message through the unregistered action boundary and admission
service: it proves `"all"`/wrong-scope denial before DB/resolver, exact resolver scope, exact
receipt redirect returned immediately while the captured message is unconsumed, replay of the same
request returning the same redirect with no extra resolver or send, then routes that captured
message through the isolated queue router into the real provider/Editorial executor, actual
Editorial lookup callback and page receipt with the same before/after page, lookup, recovery and
duplicate assertions.

Run from `apps/web`:

```bash
npx vitest run tests/content-job-research-assessment-admission.test.ts
npx vitest run tests/content-job-research-assessment-action.test.ts
npx vitest run tests/content-job-research-assessment-receipt.test.tsx
npx vitest run tests/content-job-research-assessment-summary.test.ts
npx vitest run tests/content-job-queue-router.test.ts

EDITORIAL_CHECKOUT=<path-to-editorial-checkout> \
  npx vitest run tests/content-job-research-assessment-executor.test.ts

npx eslint --max-warnings 0 \
  src/lib/content-job-research-assessment-admission.ts \
  src/lib/content-job-research-assessment-action.ts \
  src/lib/content-job-research-assessment-summary.ts \
  src/components/content-job-research-assessment-receipt.tsx \
  tests/content-job-research-assessment-admission.test.ts \
  tests/content-job-research-assessment-action.test.ts \
  tests/content-job-research-assessment-executor.test.ts
npx tsc --noEmit --incremental false
```

## Activation guards still required

The persistence, executor, queue-router and receipt activation guards remain unchanged. In
addition, before any runtime connection:

1. Migration 0062 supplies the additive columns/triggers, but do not import this service from
   routes, actions, Worker or queue consumer until the remaining activation guards and wiring are
   completed.
2. Production wiring must authorize the customer route/action first (`requireAccess`), pass only
   the authorized owner context/job/request id, and never accept a client-supplied site, revision,
   assignment, digest or queue route. The unregistered action boundary
   (`content-job-research-assessment-action.ts`) now encapsulates the required auth-first,
   exact-owner, strict-form and fixed-error behavior for the future host wrapper; the wrapper
   must still be reviewed before activation and must redirect/return only its fixed safe error.
3. Production must supply a trusted assignment resolver backed by tenant-scoped stored mappings
   that returns at most one eligible candidate for the exact persisted customer/job/revision/site
   scope (and no mapping for missing/foreign scopes); it must not fall back to a latest/first row.
   `docs/EDITORIAL-RESEARCH-ASSESSMENT-PRODUCTION-READERS.md` records the existing-storage
   requirements for the resolver/assignment, profile, receipt and coverage reads; no new schema
   was added, and fields with no existing trusted storage source must fail closed.
4. Production must supply the real Worker queue send only after the queue consumer is wired to the
   isolated router. Generic manual claim/recovery/executor/dispatch/dispatch-failure/approval/
   reconciliation/resume paths, scheduled-drafts, sweep shadow and monitoring now share
   pre-0062-compatible assessment stage/occurrence marker exclusions
   (`docs/CONTENT-JOB-RESEARCH-ASSESSMENT-GENERIC-EXCLUSIONS.md`); the isolated bounded recovery
   service (`docs/CONTENT-JOB-RESEARCH-ASSESSMENT-RECOVERY.md`) remains unregistered until
   activation. Generic `dispatchContentJob` no longer sends or mutates assessment rows; a missing
   queue must remain a truthful durable `dispatch_failed` receipt and never fall back to inline
   generation.
5. A production retry policy for a `dispatch_failed` request must use the same `requestId` so the
   replay returns the original failed receipt; it must not create a second occurrence or dispatch
   implicitly. Any operator retry/new request id is a separate reviewed decision.
