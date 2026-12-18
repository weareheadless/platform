# Isolated bounded research-assessment recovery service (not wired)

**Status: opt-in unregistered recovery module, real additive migration
`migrations/0062_content_job_research_assessment.sql`, and disposable D1 proof. Not production-ready,
not wired, not activated, and no Worker, scheduler, shared entrypoint or remote apply/build/deploy
change exists.**

This slice replaces the test-only `tests/helpers/assessment_recovery.ts` helper with a real
isolated recovery module:

- `apps/web/src/lib/content-job-research-assessment-recovery.ts` — bounded recovery sweep for
  expired research-assessment runs. No route, action, Worker, scheduler, queue consumer, shared
  content-job recovery or generic dispatch imports it.
- `apps/web/tests/content-job-research-assessment-recovery.test.ts` — always-on disposable D1
  proof for claimed requeue, bounded attempts/exhaustion, lost acknowledgements, direct in-flight
  reconciliation, concurrent sweeps, crash recovery, malformed markers/intent/lease, ordinary and
  pre-0062 databases, late originals and tenant isolation.
- Persistence/executor/queue-router/summary proofs now use this service instead of the deleted
  test-only helper (staging a crash-after-rotation state where the primitive explicit-recovery
  fence itself is under test).

## API, bounds and keyset continuation

```ts
recoverExpiredResearchAssessmentsPage(
  {
    database,
    limit?,                 // default 10, maximum 50
    cursor?,                // opaque token from previous nextCursor; null/omitted wraps
  },
  { send, now?, afterLeaseRotation? },
)
// -> {
//   outcomes,
//   nextCursor: string | null,   // opaque token; null when wrapping
//   wrap: boolean,
// }

recoverExpiredResearchAssessments(
  { database, limit? },     // compatibility first-page helper; returns outcomes only
  { send, now?, afterLeaseRotation? },
)
```

- `limit` must be an integer from 1 to 50 (`RESEARCH_ASSESSMENT_RECOVERY_MAX_BATCH`); default
  `RESEARCH_ASSESSMENT_RECOVERY_BATCH` is 10.
- `send` is the existing `content-job/1` queue send, used **only** for an expired never-started
  claimed run. `null` or a thrown send is handled through the existing assessment dispatch-failure
  fence; no raw send error is logged.
- `now` is a fresh trusted clock (`() => number`, default `Date.now`). A non-finite value fails.
- `afterLeaseRotation` is diagnostics only (tests inject a crash after a persisted rotation);
  production passes nothing.
- The service returns one outcome per selected candidate: `requeued`, `requeue_unconfirmed`,
  `dispatch_failed`, `reconciled`, `exhausted` or `skipped` with a bounded reason
  (`marker_conflict`, `invalid_intent`, `invalid_lease`, `inconsistent_state`, `not_expired`,
  `fence_lost`, `lease_expired`, `persist_failed`).
- `recoverExpiredResearchAssessmentsPage` is the sweep API. It executes exactly one bounded keyset
  query and one processing pass per call (no internal loop over pages).
  - Candidates are ordered by `(updated_at, id)` and selected with the same ordinary migrated
    columns as before: `outcome = 'running'`, expired/null lease and either assessment marker.
  - `nextCursor` is an **opaque string token** encoding the last selected row's raw SQL TEXT
    `updated_at` and `id` values. A supplied cursor decodes those two string keys and continues
    strictly after them:
    `updated_at > cursor.updatedAt OR (updated_at = cursor.updatedAt AND id > cursor.runId)`.
    Type checks are aligned only to the SQL TEXT columns; the cursor never parses `updated_at` as a
    date and never enforces identifier regex/nonempty/length limits, so malformed stored timestamps
    (including empty strings) and overlong IDs always roundtrip. The token is never treated as a
    trusted timestamp, identifier, authority, lookup key or mutation target; it is used only in the
    read-only keyset comparison predicate.
  - Thus a full page of skipped malformed rows cannot pin every sweep to the same first page or
    starve another tenant's later rows.
  - A full page returns `wrap: false` and an opaque `nextCursor` for the last selected row. A short
    or empty page returns `wrap: true` and `nextCursor: null`; the caller's next page call
    omits/null cursor to wrap back to the first page. Malformed cursor tokens fail with `RangeError`.
  - **Cursor persistence at registration:** a production sweep caller must durably store the last
    `nextCursor` (or an explicit wrapped/start marker) alongside its sweep state between scheduled
    invocations. Resetting to page one every tick re-creates the starvation bug; an in-memory cursor
    is only valid for one bounded multi-call session. No unbounded in-process loop is provided or
    permitted; the registration wrapper advances at most one page per call (or an explicitly
    bounded number of calls with stored continuation).
  - `recoverExpiredResearchAssessments` remains as a compatibility first-page helper returning only
    `outcomes` for existing tests/callers.
- The callback never supplies a tenant, job, intent, assignment or credential: authority comes only
  from the row's stored frozen definition and immutable `research_assessment_intent_json`,
  revalidated through `readResearchAssessmentRunForCustomer`. Conflicting markers are skipped before
  any 0062 assessment column is queried, so ordinary pre-0062 databases never see a missing-column
  error.

## Recovery rules

### Expired never-started claimed rows may requeue

Applies only when the stored scoped record is `stage = 'research_assessment_claimed'`,
`outcome = 'running'`, `dispatch = null`, `result = null`, the marker pair is consistent, and the
lease is a valid expired timestamp. One guarded expired-lease CAS sets a new `recover:<uuid>` owner,
`attempt + 1`, a fresh `RESEARCH_ASSESSMENT_LEASE_MS` expiry and `updated_at`, requiring the exact
old owner/attempt/expiry, both assessment markers, intent present, dispatch/result null, owning
job/customer match and all artifact/evidence/approval/delivery columns null.

- **Attempts remain bounded:** at `RESEARCH_ASSESSMENT_MAX_ATTEMPTS` (5) the guarded CAS writes a
  truthful terminal failure with `outcome = 'failed'`,
  `reason_code = 'attempts_exhausted'`, bounded assessment-specific detail, `finished_at`,
  cleared lease, no dispatch/result write, **no send** and no generation/approval/delivery.
- **Requeue:** after a successful rotation the existing `queueMessage(run, owner)` contract is
  sent. A normal successful send returns `requeued` with the exact message and latest scoped record.
- **Lost acknowledgement / send failure:** the service invokes the existing
  `markResearchAssessmentDispatchUnavailable` fence with the exact rotated owner/attempt/expiry.
  If it wins, the row becomes the existing truthful terminal non-start (`claimed`/`held`/
  `queue_unavailable`, cleared lease) and the outcome is `dispatch_failed`; a late message is then
  rejected as terminal. If the fence loses because the worker already began or completed, nothing
  is overwritten and the outcome is `requeue_unconfirmed` with the latest durable record. If the
  fence/read fails, the rotated row remains recoverable and the outcome is unconfirmed rather than
  a false failure claim.

### Expired in-flight rows reconcile directly, never requeue

Applies only when the stored scoped record is `stage = 'research_assessment_inflight'`,
`outcome = 'running'`, pinned `dispatch` present, `result = null`, consistent markers and a valid
expired lease.

- One guarded expired-lease CAS mints fresh credentials (`recover:<uuid>`, `attempt + 1`, fresh
  expiry) while keeping the pinned dispatch, intent and result unchanged.
- The service calls the existing `holdAmbiguousResearchAssessmentRun` fence with those exact
  **explicit fresh recovery credentials** (never inferred from the current row and never caller
  supplied). The persisted row becomes `research_assessment_reconciliation_required` / `held` with
  the bounded reconciliation reason, `finished_at`, cleared lease, unchanged pinned dispatch,
  `result = null`, `attempt = recoveryAttempt`, and no artifact/approval/delivery fields.
- This is direct local reconciliation: **no queue send, no enqueue, no provider GET, no Editorial
  POST and no external call** exists in the service's dependency surface for in-flight rows.
- A row already atomically self-interrupted by the executor after a post-begin failure is
  `research_assessment_interrupted`/`held` with a cleared lease and is never selected by this
  sweep because candidate selection requires `outcome = 'running'`. A recovery rotation racing
  such a failure keeps its own expired-lease CAS fence; the stale failure self-interrupt cannot
  overwrite the recovered row and its ambiguity remains for explicit reconciliation.
- The recovery service passes a trusted clock function into `holdAmbiguousResearchAssessmentRun`
  rather than a pre-sampled timestamp. The hold primitive samples it only after its own awaited
  scoped read, immediately before expiry validation/CAS, so a delayed read crossing exact recovery
  lease expiry rejects `lease_expired` with no mutation or follow-up read; the sweep maps that to
  its bounded skip without sending or external calls.
- A late original delivery after direct reconciliation or self-interruption is rejected `terminal`
  and a stale completion is rejected `already_terminal` without calls or writes.

### Crash after lease rotation, concurrency and late originals

A persisted rotation is always recoverable if the process dies before sending or reconciling:

- an interrupted claimed rotation stays `claimed`/`running` under the rotated lease; the next
  sweep after that lease expires rotates again (`attempt + 1`) and either requeues or reaches the
  bounded exhaustion state;
- an interrupted in-flight rotation stays `inflight`/`running` under fresh recovery credentials
  (summary reads it as `reconciliation_required`); the next sweep after that lease expires rotates
  again and directly reaches terminal reconciliation.

Concurrent sweeps compete on the exact expired-lease CAS: one winner requeues/reconciles, losers
receive `fence_lost` and do not send or write. A message from before a claimed rotation is fenced
by `lease_mismatch`; a stale completion is rejected by the pinned dispatch/lease fence. A late
message after terminal reconciliation or exhaustion is rejected `terminal`.

### Fail-closed and isolation

- Ordinary runs (both markers absent) are never selected, sent or mutated; generic recovery still
  owns them.
- Stage-only or occurrence-only marker conflicts are skipped as `marker_conflict` before 0062
  assessment columns are read, including on a pre-0062 database.
- Missing/invalid stored intent or frozen binding drift (including tenant ownership change) is
  skipped as `invalid_intent`; a missing/invalid lease snapshot is skipped as `invalid_lease`;
  dispatch/result/stage inconsistencies are skipped as `inconsistent_state`.
- All candidate reads/writes are scoped to the trusted stored frozen definition's owner/job and
  revalidated by the scoped assessment reader; every CAS includes an owning `content_jobs` check.
  Another tenant cannot read the record or cause recovery under its own scope.

## Proof

`apps/web/tests/content-job-research-assessment-recovery.test.ts` uses the full migrated in-memory
database including migration 0062 (and one disposable pre-0062 fixture via
`testDatabase({ beforeMigration: "0062_..." })`) and proves:

1. expired never-started claimed replay: one CAS, `recover:` owner, `attempt = 2`, trusted stored
   intent unchanged, dispatch/result null, exact `content-job/1` message sent; late original
   delivery rejects `lease_mismatch` and stale completion rejects without mutation;
2. bounded candidate limit and bounded attempts: at attempt 5 the row becomes a truthful terminal
   `failed`/`attempts_exhausted` state with finished timestamp, cleared lease and zero sends;
3. lost ack before begin produces the existing durable `dispatch_failed` state via the assessment
   dispatch fence and terminal late delivery; lost ack after begin keeps the begun inflight row and
   returns `requeue_unconfirmed` without overwriting it;
4. expired inflight direct reconciliation with one rotation CAS then explicit hold credentials,
   zero sends, no provider/Editorial calls, result null, dispatch/intent unchanged, late original
   and stale completion rejected, summary returns `reconciliation_required`; an already
   self-interrupted held row is not selected/requeued/reconciled by the sweep; the persistence
   proof's delayed-read exact-expiry wrapper also proves ambiguous hold rejects at exact recovery
   lease expiry with zero mutation or further calls;
5. concurrent claimed/inflight sweeps have one CAS winner (`requeued`/`reconciled`) and one
   `fence_lost` loser, with one claimed send and zero inflight sends;
6. crash after lease rotation for both claimed and inflight rows remains recoverable on the next
   sweep after lease expiry (`attempt = 3`, requeued claimed or terminal reconciliation);
7. malformed marker pairs, invalid stored intent JSON, tenant binding drift and malformed leases
   fail closed with no send; ordinary runs, generic recovery and a pre-0062 database with no
   assessment columns continue working;
8. two tenants recover only through their own stored bindings and a job-ownership drift row is
   rejected as `invalid_intent` under both scopes;
9. bounded keyset continuation: a full first page of skipped malformed rows returns an opaque
   `nextCursor` and `wrap: false`; the next call reaches a valid later row for another tenant; after
   that short page reports `nextCursor: null`/`wrap: true`, wrapping to the first page picks up a
   newly inserted earlier run while preserving ordering; invalid cursor tokens reject. A separate
   regression puts a malformed non-date `updated_at` and a >120-character `id` at the page boundary
   and proves the returned opaque token roundtrips to reach the valid later tenant.

Run from `apps/web`:

```bash
npx vitest run tests/content-job-research-assessment-recovery.test.ts
npx vitest run tests/content-job-research-assessment-persistence.test.ts
npx vitest run tests/content-job-research-assessment-summary.test.ts
npx vitest run tests/content-job-research-assessment-executor.test.ts
npx vitest run tests/content-job-queue-router.test.ts

npx eslint --max-warnings 0 \
  src/lib/content-job-research-assessment.ts \
  src/lib/content-job-research-assessment-recovery.ts \
  tests/content-job-research-assessment-recovery.test.ts \
  tests/content-job-research-assessment-persistence.test.ts \
  tests/content-job-research-assessment-summary.test.ts \
  tests/content-job-research-assessment-executor.test.ts \
  tests/content-job-queue-router.test.ts
npx tsc --noEmit --incremental false
```

## Activation guards still required

1. Keep this service isolated/unregistered until the Worker queue consumer is wired to the
   isolated queue router and the remaining activation guards are completed. Migration 0062 now
   supplies the additive columns/triggers locally; it was not applied remotely.
2. A production scheduler/dispatcher must call `recoverExpiredResearchAssessmentsPage` from the
   dedicated assessment recovery path (never generic `recoverExpiredExecutions`/`sweepContentJobs`),
   persist its cursor/wrap state durably across ticks at registration, advance only a bounded number
   of calls per tick, pass the real queue send only after router wiring, and never infer or forward
   credentials outside the persisted recovery result. Restarting from the first page every tick
   would starve later tenants behind skipped malformed rows.
3. Wire the real trusted storage readers and provider/Editorial clients on the executor side; this
   service never calls them and never retries a post-start Editorial POST.
4. Expose the terminal `attempts_exhausted` and `reconciliation_required` states to operators
   truthfully without presenting them as a draft, approval, success or evidence. The isolated exact
   receipt/summary now renders the exact exhausted claimed row as fixed plain-language
   `recovery_exhausted` / "Not started" with no raw code or refresh; malformed exhausted variants
   remain unavailable/inconsistent. Production must keep the same fixed query semantics.
