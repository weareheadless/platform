# Isolated content-job research-assessment persistence (opt-in, not wired)

**Status: opt-in persistence module, real additive migration
`migrations/0062_content_job_research_assessment.sql`, and disposable D1 proof. Not
production-ready, not wired into runtime paths and not activated. Nothing was applied remotely,
built or deployed.**

This slice adds:

- `apps/web/src/lib/content-job-research-assessment.ts` — an isolated persistence module. No
  route, Worker, queue consumer, scheduler, shared content-job executor, action or existing
  entrypoint imports it; only the isolated unregistered assessment executor and isolated Jobs
  summary read model added in separate slices import it for the offline proof.
- `migrations/0062_content_job_research_assessment.sql` — the single numbered additive migration
  reserved for assessment metadata on `content_job_runs` (`0062`, per
  `docs/WEBSITES-ON-PLATFORM.md`). It adds nullable columns and immutable/write-once triggers; no
  existing migration was edited.
- `apps/web/tests/content-job-research-assessment-persistence.test.ts` — disposable D1 proof using
  the full real migration sequence.
- `apps/web/tests/content-job-research-assessment-migration.test.ts` — disposable SQLite proof of
  the full migration sequence and a populated 0061 upgrade.
- `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-PERSISTENCE.md` — this contract, read-only guard review
  and activation requirements.
- `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-ADMISSION.md` — the isolated manual admission service that
  resolves one trusted scoped assignment, derives the canonical digest and calls this module's
  `admitResearchAssessmentRun` plus `markResearchAssessmentDispatchUnavailable` through an isolated
  assessment send path using the existing `content-job/1` message contract, without changing any
  shared content-job code or migration.

The module reuses the existing `content_jobs`/`content_job_runs` ledger and existing job identity;
there is no parallel assessment job ledger. Existing shared code (`content-jobs.ts`, routes, queue
handling, recovery and existing migrations) is not modified except for the marker exclusions
documented separately.

## Additive migration 0062

`migrations/0062_content_job_research_assessment.sql` adds three nullable JSON columns on the
existing `content_job_runs` table:

- `research_assessment_intent_json TEXT` — immutable trusted assessment intent written in the same
  INSERT as the run. Trigger `content_job_runs_research_assessment_intent_immutable` aborts any
  update that changes it (including NULL to non-NULL, non-NULL to NULL or a changed value).
- `research_assessment_dispatch_json TEXT` — write-once metadata pinning the actual begin dispatch
  (`leaseOwner`, `attempt`, `leaseExpiresAt`), separate from initial admission. Trigger
  `content_job_runs_research_assessment_dispatch_write_once` allows the first NULL to non-NULL
  write and blocks any later change.
- `research_assessment_result_json TEXT` — one bounded terminal assessment result. Trigger
  `content_job_runs_research_assessment_result_write_once` allows the first NULL to non-NULL write
  and blocks any later change.

The module also enforces strict bounded JSON in code and guards every write with a CAS. The
migration is additive and nullable so existing ordinary rows remain readable unchanged. It was
written as a single SQL source for `0062`; the earlier disposable test fixture was removed and all
tests now apply the real migration. No existing migration was edited, and 0062 was not applied
remotely.

The four begin, result, self-interrupt and ambiguous-hold primitives accept a trusted clock function
`now: () => number` (default `Date.now`), never a pre-sampled numeric timestamp. Each awaits its
own scoped read first and samples that clock only after the read returns, immediately before
synchronous validation, the expiry guard and CAS. A caller cannot authorize a mutation from a
timestamp sampled before a delayed read crossed exact lease expiry.

## Module contract

### Admission: `admitResearchAssessmentRun(database, input, nowMs?)`

Inputs are strict and bounded: `requestId`, trusted `ownerId` (existing customer/tenant owner),
`jobId`, `definitionRevision`, `siteId` (the job's mapped destination), a proposed `leaseOwner` for
the initial insert only, `providerAssignment` pins (`assignmentId`, `tenantId`, `siteId`, `runId`,
`profileId`, `profileRevision`, `profileHash`, `topicIdentity`), and `assignmentDigest`, the
canonical SHA-256 digest of the complete expected provider assignment (identity, question,
purpose, profile revision/hash, scope, query constraints and time). No report body, findings,
provider response, credential or secret field is accepted; extra keys fail strict validation.

- The existing `content_jobs` row must belong to `ownerId`, be active, be manual-only
  (`schedule_kind = 'manual'`), and match the supplied `definitionRevision` and `siteId`. The job is
  read with the existing reader and re-guarded in the INSERT.
- One `INSERT ... SELECT ... ON CONFLICT (job_id, definition_revision, occurrence_key) DO NOTHING`
  atomically creates the run and its immutable intent JSON:
  - `trigger = 'manual'`, `outcome = 'running'`, `attempt = 1`
  - non-generation stage `research_assessment_claimed`
  - dedicated namespaced occurrence key `research_assessment:<requestId>`
  - initial lease owner/expiry and existing frozen definition/generation key calculation
  - `research_assessment_intent_json` containing only immutable intent: owner, job, definition
    revision, site, provider assignment pins and the canonical `assignmentDigest`. It does not
    include the proposed dispatch lease owner; actual dispatch is pinned later in write-once
    dispatch metadata. An executor separately reads the full expected assignment through injected
    trusted reads and verifies this digest before any begin CAS or external call, so a swapped
    same-ID mapping is rejected even when identity and profile IDs match.
- Same request replays the existing occurrence even when the caller proposes a new `leaseOwner`;
  the original row, lease and dispatch are not rewritten (`{ status: "replayed", record }`). Existing
  occurrence lookup joins `content_jobs` and is scoped by `ownerId` **before** exposing any
  conflict, so another customer requesting the same job/request id receives
  `assessment_job_not_found`, not a conflict signal.
- Changed owner/job binding/site/provider pins or a changed `assignmentDigest` for the same
  customer-scoped occurrence reject with `ResearchAssessmentPersistenceError("assessment_request_conflict")`. A non-manual/inactive job is
  rejected (`assessment_job_not_eligible`), an unknown/other-customer job is rejected
  (`assessment_job_not_found`), and mismatched trusted bindings are rejected
  (`assessment_binding_mismatch`) before any row exists.
- Intended dispatch order is admission first, then the worker begins the attempt. The proof
  captures the existing `content-job/1` message with `queueMessage(run, leaseOwner)` only (no live
  queue); generic `dispatchContentJob` now refuses assessment rows before any send or mutation.

### Begin before I/O: `beginResearchAssessmentAttempt(database, input, now = Date.now)`

Before any provider, lookup or Editorial I/O, one atomic CAS transitions
`research_assessment_claimed -> research_assessment_inflight` and writes the actual dispatch
metadata once:

- Inputs: `customerId`, `jobId`, `runId`, and the dispatch credentials `leaseOwner`, `attempt`,
  `leaseExpiresAt`. The current row must still be `outcome = 'running'`, `stage =
  'research_assessment_claimed'`, dispatch metadata NULL, result NULL, matching owner/attempt/expiry,
  and the expiry must be strictly after the trusted clock sampled after the awaited scoped read.
- The guarded UPDATE sets `stage = 'research_assessment_inflight'` and
  `research_assessment_dispatch_json = {"schemaVersion":"platform-research-assessment-dispatch/1",
  "leaseOwner":...,"attempt":...,"leaseExpiresAt":...}`. It does not change lease credentials,
  intent or result.
- Single winner: only one delivery can transition the row. A duplicate begin on an already
  inflight run rejects `delivery_in_progress`; a concurrent loser rejects `delivery_in_progress` or
  `fence_lost`.
- Safe pre-start re-lease: if a `claimed` run expires before begin, existing recovery may re-lease
  it (attempt advanced, owner changed) while the stage remains `claimed` and dispatch metadata is
  still NULL. That is not an ambiguous in-flight attempt: the new owner/attempt can begin with its
  replacement credentials, pin them as the actual dispatch, and complete. The stale original
  owner/attempt cannot begin or complete.

### Scoped readback: `readResearchAssessmentRunForCustomer(database, customerId, jobId, runId)`

Returns `{ run, intent, dispatch, result }` only when the existing job/customer scope matches and
the stored intent matches the run's frozen job/owner/revision/site binding. Another customer,
another job, or a non-assessment run returns `null`. Existing `readContentJobRunForCustomer`
continues to work because the additive columns are nullable and not selected by its existing
projections.

### Terminal result write: `recordResearchAssessmentResult(database, input, now = Date.now)`

The result is strict and bounded: `{ schemaVersion: "platform-research-assessment-result/1",
decision, reason }` with a 512-byte JSON ceiling. Decision values come from the shared Editorial
client `RESEARCH_ASSESSMENT_DECISIONS`; because the client's category-scoped helper is not exported
and shared edits are out of scope, the module mirrors the union of client-valid decision/reason
pairs: `hold` with any bounded safe reason, `new` with `new_topic_uncovered`, `update_existing`
with `update_existing_missing_facts`/`update_existing_fact_differs`, `skip` with
`skip_coverage_current`/`no_material_change`, and `needs_reporting` with the client's bounded
actionable reporting reasons. Reports/findings/secret fields and mismatched pairs are rejected.

One guarded UPDATE requires all of:

- owning customer/job, non-null intent, non-null dispatch metadata;
- `outcome = 'running'` and `stage = 'research_assessment_inflight'`;
- dispatched owner/attempt/expiry equal to the **pinned dispatch metadata**, and the current row
  lease owner/attempt/expiry still equal to that same pinned dispatch;
- `lease_expires_at` still strictly after the trusted clock sampled after the awaited scoped read;
- `research_assessment_result_json IS NULL`;
- every artifact, evidence, manifest, submission, locale output, approval and delivery column null.

It writes only `research_assessment_result_json`, stage `research_assessment_held`, outcome
`held`, fixed bounded reason code/detail, `finished_at`, cleared lease and `updated_at`. It never
marks the run succeeded and never writes approval, verified artifact assessment, evidence, draft,
artifact hash, external entry or delivery receipt.

Consequences:

- a direct result from `claimed`, including a re-leased `claimed` run before begin, rejects
  `stage_mismatch`;
- a stale completion from the original inflight owner/attempt/expiry after recovery rejects
  `owner_mismatch` (or attempt/lease mismatch);
- a completion using replacement recovery credentials that match the current row but were never
  the actual pinned begin dispatch also rejects `owner_mismatch`/`attempt_mismatch`/`lease_mismatch`;
- only the actual begun inflight attempt/owner/expiry can complete, including replacement
  credentials after a safe pre-start re-lease that actually began the attempt.

Other rejections are classified as `owner_mismatch`, `attempt_mismatch`, `lease_mismatch`,
`lease_expired`, `stage_mismatch`, `dispatch_missing`, `already_terminal`, `not_found`,
`fence_lost` or `persist_failed`; the authoritative guard is in the SQL WHERE clause.

### Post-begin self-interrupt: `interruptResearchAssessmentRun(database, input, now = Date.now)`

A post-begin failure may stop a still-live pinned dispatch without retrying or recording a
recommendation. Inputs are strict and scoped: `customerId`, `jobId`, `runId` and the exact pinned
dispatch credentials (`leaseOwner`, `attempt`, `leaseExpiresAt`). Callers never supply a failure
reason, provider/Editorial text, exception or other detail; the row always stores only fixed
bounded interruption copy.

One guarded UPDATE moves the row atomically to:

- `stage = 'research_assessment_interrupted'`
- `outcome = 'held'`
- `reason_code = 'research_assessment_interrupted'`
- fixed bounded `reason_detail` stating the assessment stopped before a result/recommendation was
  recorded and no generation, approval or delivery was attempted
- `finished_at` from the fresh clock and cleared `lease_owner`/`lease_expires_at`
- `research_assessment_result_json` remains `NULL`; pinned dispatch metadata, attempt number and
  immutable intent remain unchanged (the attempt is **not** advanced, so this cannot masquerade as
  an authoritative post-start recovery attempt).

It applies only when all of these still hold: owning customer/job/revision and assessment intent
present; `stage = 'research_assessment_inflight'` and `outcome = 'running'`; current lease
owner/attempt/expiry and supplied credentials exactly match the write-once pinned dispatch;
`lease_expires_at` is strictly after the trusted clock sampled after the awaited scoped read;
result is `NULL`; dispatch JSON matches
its serialized pinned object; and every artifact/evidence/manifest/submission/approval/delivery
column is null. Wrong/foreign scope, unbegun `claimed` stage, missing dispatch, mismatched
owner/attempt/expiry, expired lease, already terminal or post-interrupt state reject without a
write (`not_found`, `stage_mismatch`, `dispatch_missing`, `owner_mismatch`, `attempt_mismatch`,
`lease_mismatch`, `lease_expired`, `already_terminal`); a lost concurrent write fence rejects
`fence_lost`. Invalid input fails strict validation. A recovered/re-leased inflight row, a
terminal recommendation or reconciliation hold, an expired lease or a stale original worker is
therefore preserved intact for existing ambiguity recovery, never overwritten by a late failure.

### Assessment-specific dispatch failure: `markResearchAssessmentDispatchUnavailable(database, input, nowMs?)`

This isolated CAS replaces the generic content-job dispatch failure for assessment runs. Inputs are
scoped and exact: `customerId`, `jobId`, `runId`, `definitionRevision`, and the original admitted
`leaseOwner`, `attempt` and `leaseExpiresAt`.

The guarded UPDATE applies `outcome = 'held'`, `reason_code = 'queue_unavailable'`, a bounded
no-generation detail, `finished_at` and cleared lease **only** when all of:

- owning customer/job/revision and assessment intent present;
- `stage = research_assessment_claimed` and `outcome = 'running'`;
- current `lease_owner`, `attempt` and `lease_expires_at` equal the original admitted values;
- `research_assessment_dispatch_json IS NULL` and `research_assessment_result_json IS NULL`;
- every artifact/evidence/approval/delivery column is null.

It returns `{ state: "held", record }` only when the guarded update applied and the scoped readback
matches the exact claimed/held/queue-unavailable row. Any CAS loss returns
`{ state: "rejected", reason: "fence_lost" }`; any update/readback failure returns
`{ state: "rejected", reason: "persist_failed" }`. It never overwrites begun, completed or
re-leased work, and the admission service maps any non-confirmed outcome to `dispatch_unconfirmed`
with the original receipt rather than claiming failure. The generic `dispatchContentJob` /
`markDispatchFailed` path is not used by the admission service and now refuses assessment rows
(by either marker, in JS and SQL) before any send or mutation; ordinary runs keep their existing
behavior.

### Ambiguous post-start recovery: `holdAmbiguousResearchAssessmentRun(database, input, now = Date.now)`

An expired post-start in-flight assessment is ambiguous and is never retried for a second POST or
treated as success. After the existing platform recovery re-leases an expired `running` inflight
execution (attempt advanced, new `recover:` owner, stage remains `research_assessment_inflight`),
the module requires the caller to pass the **expected recovery lease explicitly**:

```ts
{
  customerId, jobId, runId,
  recoveryLeaseOwner, recoveryAttempt, recoveryLeaseExpiresAt
}
```

The explicit credentials must match the current row's live unexpired lease; they are never inferred
from the current row. Reconciliation is allowed only when:

- stage is `research_assessment_inflight` (a pre-start re-leased `claimed` run rejects
  `stage_mismatch`; never-started runs are not ambiguous);
- dispatch metadata exists and the recovery attempt is advanced beyond the pinned dispatch attempt
  and the recovery owner differs from the pinned dispatch owner;
- the trusted clock sampled after the awaited scoped read is strictly before the explicit
  recovery expiry;
- the row still has no result and all artifact/approval/delivery columns are null.

The guarded CAS terminalizes as:

- `stage = 'research_assessment_reconciliation_required'`
- `outcome = 'held'`
- `reason_code = 'research_assessment_reconciliation_required'`
- bounded detail stating reconciliation is required and no result/retry/generation/approval/
  delivery was attempted
- `finished_at`, cleared lease
- `research_assessment_result_json` remains `NULL`; pinned dispatch metadata and immutable intent
  remain unchanged.

Before an authoritative re-lease it rejects (`recovery_not_authoritative`), wrong explicit
credentials reject (`owner_mismatch`/`attempt_mismatch`/`lease_mismatch`), and an expired explicit
lease rejects `lease_expired`.

## Proof (disposable D1 test)

`apps/web/tests/content-job-research-assessment-persistence.test.ts` uses the full real migration
sequence (including `0062_content_job_research_assessment.sql`) on an in-memory SQLite database and
proves:

1. **Atomic manual admission + existing identity:** one `content_job_runs` row is inserted for the
   existing job with its intent in the same statement, namespaced occurrence key, non-generation
   stage, manual trigger, lease/attempt, and all artifact/approval/delivery fields null. There is
   no assessment table/parallel ledger. Intent JSON is strict, bounded, includes the canonical
   `assignmentDigest`, excludes proposed lease owner/dispatch, contains no
   instruction/finding/report/secret data, and direct update is rejected by the migration 0062
   immutability trigger.
2. **Replay, customer-scoped conflicts:** identical same request replays the existing row/intent;
   replay with a new proposed `leaseOwner` also returns the original occurrence without rewriting
   its lease/dispatch; changed provider run/profile/site pins or `assignmentDigest` reject
   `assessment_request_conflict` for the owning customer; another customer using the same job/
   request id gets `assessment_job_not_found` (no conflict exposure); bad bindings, unknown owner
   and non-manual jobs reject; extra report/secret inputs fail validation.
3. **Captured message after binding:** `queueMessage` produces the existing generic message shape
   for the admitted run without a live send; generic `dispatchContentJob` refuses the same
   assessment row with zero sends/mutation; existing readers remain customer-scoped.
4. **Begin CAS + dispatch metadata:** direct result from claimed rejects; begin transitions
   `claimed -> inflight`, pins dispatch metadata once, rejects a duplicate begin
   `delivery_in_progress`, and the migration 0062 dispatch write-once trigger rejects mutation.
5. **Terminal result fence + client rule pairs:** invalid decision/reason pairs and report/secret
   result fields reject; wrong owner/attempt/expiry, expired clock, wrong stage reject without
   mutation; the valid begun attempt records bounded result JSON + held stage/reason with cleared
   lease and null artifact/approval/delivery columns; second write is `already_terminal` and the
   migration 0062 result trigger rejects changing a recorded result.
6. **Pre-start vs post-start recovery:**
   - pre-start re-lease (`claimed`, attempt 2, new owner, dispatch still null) is not treated as
     ambiguous (`hold` rejects `stage_mismatch`), direct result still rejects `stage_mismatch`,
     stale original begin fails, replacement begin pins replacement dispatch, stale original
     completion fails, replacement completion succeeds;
   - post-start re-lease (`inflight`, pinned dispatch remains attempt 1/original owner/expiry,
     current row attempt 2/new owner) rejects stale original completion and rejects completion
     with replacement current-row credentials; reconciliation rejects wrong/inferred explicit
     lease credentials and succeeds only with the exact explicit recovery lease, leaving dispatch
     pinned, result null, intent unchanged, scoped readback/list visible, and replay
     `already_terminal`.
7. **Race and no accidental approval/delivery/generic resume:** concurrent begin deliveries produce
   exactly one winner and one rejected loser; existing `runContentJob` called on claimed, inflight or
   terminal assessment run/message makes zero destination/provider/editorial calls and does not
   mutate the row; `approveContentJobArtifact` refuses assessment rows (`run_not_approvable`)
   before Editorial; `claimManualOccurrence`, `openHold`, generic recovery, dispatch/failure,
   approval, reconciliation, resume, `scheduled-drafts`, the sweep shadow and monitoring exclude
   assessment markers as documented in `CONTENT-JOB-RESEARCH-ASSESSMENT-GENERIC-EXCLUSIONS.md`.
8. **Self-interrupt fence:** only a live begun pinned dispatch can atomically self-interrupt into
   `research_assessment_interrupted` / `held` with cleared lease, null result, unchanged
   dispatch/intent/attempt and fixed safe detail; wrong/foreign credentials, claimed stage,
   expired clock and replay fail without mutation; recovered/re-leased inflight ambiguity and
   terminal recommendations/reconciliation are preserved, duplicate interruption/completion
   rejects `already_terminal`, bounded recovery ignores the held row and concurrent
   interruption/completion has one winner with no partial overwrite.
9. **Delayed-read exact expiry clocks:** one controlled D1 wrapper delays exactly the final awaited
   scoped assessment-row read, records every SQL call and advances the deterministic clock function
   to exact lease expiry while that read is pending. For each of
   `beginResearchAssessmentAttempt`, `recordResearchAssessmentResult`,
   `interruptResearchAssessmentRun` and `holdAmbiguousResearchAssessmentRun`, the primitive samples
   the clock once after that read, rejects `lease_expired` at the exact boundary and performs zero
   mutation, UPDATE, batch, CAS or follow-up readback; the persisted row stays byte-for-byte
   unchanged.
10. **Migration sequence and populated 0061 upgrade:** `content-job-research-assessment-migration.test.ts`
    applies every migration in order to disposable local SQLite and asserts the three nullable
    `TEXT` columns and all three triggers exist. A fresh database is migrated through
    `0061_content_job_editorial_evidence.sql`, seeded with two ordinary runs (including existing
    evidence/approval/delivery fields), then upgraded by `0062`. Every pre-0062 column stays
    byte-for-byte identical, existing readers still work, new columns are `NULL` on ordinary rows,
    intent cannot be attached or changed by UPDATE, and dispatch/result write-once guards reject
    later mutation or clearing while preserving the first write. Pre-0062 compatibility proofs for
    ordinary claim, recovery, execution, list/detail rendering, receipt query, router routing and
    assessment recovery use `testDatabase({ beforeMigration: "0062_..." })` and assert no
    `research_assessment_*` column exists.

The isolated executor proof (`docs/CONTENT-JOB-RESEARCH-ASSESSMENT-EXECUTOR.md`,
`tests/content-job-research-assessment-executor.test.ts`) connects this module to the existing
provider and Editorial clients with injected trusted reads and proves the full admission -> captured
dispatch -> assignment digest verification -> begin CAS -> two provider GETs -> one Editorial POST
-> dedicated result readback path.

The isolated admission service proof (`tests/content-job-research-assessment-admission.test.ts`)
also exercises this CAS: send begins then throws, send completes then throws, late delivery after
failure, and post-insert readback failure, proving begun/completed rows are never overwritten and
unconfirmed outcomes keep the original receipt link.

Run from `apps/web`:

```bash
npx vitest run tests/content-job-research-assessment-migration.test.ts
npx vitest run tests/content-job-research-assessment-persistence.test.ts
npx vitest run tests/content-job-research-assessment-executor.test.ts
npx eslint --max-warnings 0 src/lib/content-job-research-assessment.ts \
  src/lib/content-job-research-assessment-executor.ts \
  tests/content-job-research-assessment-persistence.test.ts \
  tests/content-job-research-assessment-executor.test.ts
npx tsc --noEmit --incremental false
```

## Existing executor/queue/recovery behavior — must-have guards before activation

The generic paths below have now been given minimal pre-0062-compatible stage/occurrence
marker exclusions in `content-jobs.ts`; see
`docs/CONTENT-JOB-RESEARCH-ASSESSMENT-GENERIC-EXCLUSIONS.md` for the guarded paths and proof.
Remaining activation work is called out explicitly:

1. **Worker/generic executor:** `runContentJob` matches only its known generation stages. Rows at
   `research_assessment_claimed`, `research_assessment_inflight` and terminal assessment holds
   (including `research_assessment_interrupted`) fall
   through and return `{ state: "running" | "held", run }` without calls. An isolated, unregistered
   queue router now exists in `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-QUEUE-ROUTER.md`: it resolves
   assessment vs generation from the authoritative stored run/job, fails closed on
   stage/occurrence marker conflicts and routes consistent assessment rows only to the assessment
   executor with zero generic calls. Before activation, the actual Worker/queue consumer must be
   wired to that router (or equivalent) before calling `runContentJob`; the generic `content-job/1`
   message itself still carries no assessment marker and is never trusted to select the route.
2. **Generic manual claim / Run now (guarded):** `claimManualOccurrence` now excludes assessment
   stage/occurrence markers from active-run reuse, so a live assessment cannot surface as a generic
   generation; manual research assessments still must enter through the isolated admission service
   (`docs/CONTENT-JOB-RESEARCH-ASSESSMENT-ADMISSION.md`) once authorized and wired, not through
   generic job actions.
3. **Recovery and sweep (generic exclusion guarded; assessment recovery isolated):**
   `recoverExpiredExecutions`/`sweepContentJobs` exclude assessment rows before re-lease,
   `attempts_exhausted` or dispatch, so generic sweeps neither re-lease nor enqueue assessments.
   The isolated unregistered bounded recovery service
   (`docs/CONTENT-JOB-RESEARCH-ASSESSMENT-RECOVERY.md`) now applies the pre-start safe re-lease
   with bounded attempts/truthful exhaustion, assessment dispatch-fence handling for lost acks, and
   direct post-start reconciliation using fresh explicit recovery credentials with no enqueue or
   external call. Generic recovery must never perform them.
4. **Approval, delivery and generic resume (guarded):** `approveContentJobArtifact`,
   `retryContentJobDelivery`, `resumeGenerationObservation` and `runContentJob` now exclude
   assessment markers before any verification, mutation or dependency call. The module's own writes
   never set approval, artifact verification, evidence, draft or delivery columns.
5. **UI/read models and hold semantics:** generic server/UI read models now exclude assessment
   markers for `openHold`, scheduled-draft holds, sweep shadow recovery, agency monitoring and
   generic Jobs list/detail latest/counts/history (with a separate owner-scoped latest assessment
   receipt link), as documented in `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-GENERIC-EXCLUSIONS.md`.
   Assessment result/reconciliation reason codes remain outside the generic `BLOCKING_HOLDS` set.
   Activation needs a deliberate owner/operator view of the dedicated result and reconciliation
   state, and must not present it as a draft, approval or success.
6. **Schema and activation controls:** migration 0062 supplies the additive columns/triggers, but
   no remote apply, deployment or runtime activation has happened. Keep the module unwired and
   unimported by Worker/routes/actions until the remaining activation guards are completed.
   Activation also needs explicit authorization/scope checks around admission, dedicated queue
   handling, explicit recovery lease plumbing, observability, and confirmation that no
   report/secret content is ever copied into intent/dispatch/result JSON.

## Limitations

- Migration 0062 is local to this branch; it was not applied remotely and no build or deployment
  was run. The module and its executor/router/recovery paths remain unregistered and unwired.
- The proof uses in-memory SQLite via better-sqlite3 with the full real migration sequence; it
  does not reproduce D1 latency, CPU/row/byte limits or Miniflare/workerd batch behavior.
- No real Worker, Cloudflare Queue, provider, Editorial call or live service is used; dispatch is
  captured in memory.
- Generic claim/recovery/executor/dispatch/approval/reconciliation/resume, scheduled-drafts,
  sweep shadow and monitoring use the shared pre-0062-compatible marker exclusions (see
  `CONTENT-JOB-RESEARCH-ASSESSMENT-GENERIC-EXCLUSIONS.md`); the bounded assessment recovery service
  is isolated and unregistered; no Worker/queue activation was added and no production
  readiness/activation is claimed.
