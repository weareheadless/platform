# Platform Jobs → Editorial research assessment acceptance rehearsal (isolated, offline)

**Status: isolated test/docs rehearsal only. This is not a production integration and is not
production-ready.**

> Superseded for the current integration proof by
> `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-EXECUTOR.md` and
> `tests/content-job-research-assessment-executor.test.ts`, which use the isolated persistence
> module and unregistered assessment executor instead of this slice's test-only consumer helper.
> This document and its rehearsal remain as the earlier slice's record.

This slice adds an offline rehearsal for the flow from a Platform content job to an Editorial
research-assessment recommendation:

- `apps/web/tests/editorial-research-assessment-acceptance.test.ts` — the rehearsal, CAS/concurrency,
  expiry/recovery and fence tests.
- `apps/web/tests/helpers/editorial_research_assessment_consumer.ts` — a **test-only** consumer that
  is never imported by the Worker, routes, actions or production jobs.
- `apps/web/tests/helpers/editorial_research_assessment_binding_store.ts` — a **test-only** trusted,
  immutable, scoped execution -> assignment binding store.

It adds no production module, route, queue consumer registration, queue name, credential, migration
or Cloudflare call. It does not deploy, publish, generate or deliver content. The Editorial checkout
is used only through its existing isolated stdio test bridge (`research_assessment_api.py` and
`research_assessment_resolver.py`), not modified.

## Why this does not call `runContentJob`

`runContentJob` is the real executor, but after a manual claim its next stages proceed through
evidence-manifest composition, Editorial generation submit/poll, draft projection and delivery
(`apps/web/src/lib/content-jobs.ts`). There is no branch in that executor for "assessment
recommendation is the terminal result", so calling it here would either attempt generation or stop
after an unrelated hold. The rehearsal therefore stops at the claim/queue boundary and uses a
test-only consumer that performs only the assessment attempt and guarded terminal hold update.

This is a real production gap, not something the test hides: the current `content_job_runs` schema
has no dedicated research-assessment-recommendation column, and the existing `assessment` column is
the artifact assessment (`verified | unassessed | held`), while `editorial_evidence_json` holds
Editorial artifact evidence counts. Production integration still needs an explicit recommendation
field/read model, executor branching before generation/delivery, and UI/API semantics that keep a
recommendation distinct from approval, verified evidence or a draft.

## Real Platform primitives exercised

| Step | Real primitive |
|---|---|
| Disposable database | `testDatabase()` with all migrations applied to in-memory SQLite via `TestD1`; `seedTenant()` seeds the customer, mappings and profile. |
| Job creation | `createContentJob()` with an article job, `delivery: "draft"`, mapped destination and manual schedule. |
| Manual claim | `claimManualOccurrence()` with a request id, creating exactly one `content_job_runs` row at `stage: "claimed"`, `outcome: "running"`, lease owner/expiry and frozen definition. |
| Dispatch and captured queue | `dispatchContentJob()` with an injected `ContentJobSend` that captures the message instead of sending to Cloudflare Queues. The test asserts `isContentJobMessage()` and the exact `content-job`/`version: 1` message fields. |
| Immediate Jobs link | The link is the existing `/c/<customerId>/jobs/<jobId>` convention used by the Jobs actions (`write-article-action.ts`, `feed-actions.ts`) and pages. Before any provider, lookup or Editorial call, the test asserts the job and claimed run are readable through `readContentJob()` and `readContentJobRunForCustomer()`, appear in `listContentJobs()`, and the service timeline is empty. |
| Scoped readback | `readContentJobRunForCustomer()` for the owning customer, and `null` for another customer both for the job (`readContentJob`) and run. `listContentJobs()` shows the latest held outcome/stage/reason. |
| Expired-run recovery | `recoverExpiredExecutions()` re-leases an expired `running` execution (new `recover:` owner, `attempt + 1`) in the expiry/reconciliation tests; a recovered delivery is then terminalized by the test-only consumer as `reconciliation_required`. |

## Test-only consumer boundary

`consumeResearchAssessment(input)` takes the captured queue message and an injected fresh clock
(`now: () => number`) and performs one guarded attempt:

1. **Fence before any service call or row change** — execution exists; frozen definition matches
   the run/job identity, owning customer, definition revision and mapped destination; the job
   belongs to the claimed customer; the message carries the current revision; the run is
   `running` at `stage: "claimed"` or `stage: "assessing"`; the lease owner matches the message;
   the lease expiry is present. Any mismatch rejects with a coded reason and makes no provider,
   lookup, Editorial or row change.
2. **Independent trusted binding** — the consumer does not accept a caller-passed expected
   assignment. It reads an exact `(customerId, jobId, executionId, definitionRevision)` binding from
   the test-only scoped store. The store returns deep-frozen copies with no latest/first fallback.
   The binding scope pins customer, job, execution, revision, mapped site (`destinationRef`),
   provider run id and the immutable original claim owner/attempt. The consumer validates the
   scope against the job/frozen definition and validates the assignment identity (`tenantId`,
   `siteId`, `runId`) against that scope. A missing binding or a substituted tenant/site/run is
   rejected before any CAS or provider GET.
3. **Atomic claimed -> assessing CAS before service calls** — for a `claimed` delivery, one guarded
   `UPDATE content_job_runs SET stage = 'assessing', updated_at = ?` requires the claimed run,
   matching lease owner, original attempt and original lease expiry still in the future at the
   fresh claim clock reading, matching frozen definition/customer, and all
   artifact/draft/approval/delivery columns null. The lease owner, attempt and expiry are not
   changed. Only one delivery of the same message can win. A simultaneous same-owner delivery
   while the lease is live is rejected as `delivery_in_progress` with zero service calls; it is
   not mistaken for a recovered lease.
4. **Assessing-stage handling before any service call** — a delivery that finds `stage:
   "assessing"` reads the injected clock fresh:
   - owner mismatch against the current run lease is a stale worker (`lease_mismatch`);
   - an expired current lease is rejected (`lease_expired`) and left for another recovery;
   - the same original owner/attempt with a live lease is a same-owner duplicate
     (`delivery_in_progress`);
   - an **authoritative fresh re-lease** — the run's attempt is advanced beyond the immutable
     original attempt and its lease owner changed from the immutable original owner, with the
     fresh lease live at the clock reading — is treated as an ambiguous expired in-flight
     assessment. One guarded CAS requires the current owner, changed owner vs original, exact
     advanced attempt, matching lease expiry still in the future at the fresh reading, matching
     frozen definition/customer, `stage = 'assessing'`, `outcome = 'running'`, and all
     artifact/draft/approval/delivery columns null. It terminalizes as a bounded held record with
     `stage = 'reconciliation_required'`, `outcome = 'held'`, `reason_code =
     'research_assessment_reconciliation_required'`, a bounded detail stating reconciliation is
     required and no retry/generation/approval/delivery was attempted, `finished_at`, and cleared
     lease. It never retries the assessment POST and never calls the provider, lookup or Editorial
     boundary;
   - any other attempt/owner combination is rejected as `recovery_not_authoritative`.
5. **Provider read** — the real `HttpMarketIntelligenceClient.readCompletedRunForEditorial()` is
   used with the store-bound expected assignment and a fixture fetch double. It performs exactly two
   GETs (legacy and companion) with bearer authentication and validates the handoff before returning
   it.
6. **Editorial assessment** — the real `HttpEditorialResearchAssessmentClient.assess()` sends
   exactly one authenticated `POST /v1/research-assessments` with the strict four-field body
   (`schemaVersion`, `tenantId`, `runId`, `handoff`). The test-only consumer passes no lookup. In
   cross-repo mode its test boundary independently calls Platform's unregistered authenticated
   `POST /v1/research-assessment-lookups` handler with the strict `{ tenantId, runId }` body; the
   handler runs the real `createPlatformResearchAssessmentLookup()` producer against four injected
   synthetic scoped reads, returns strict `research-assessment-lookup/1` JSON, and the boundary
   passes that separate lookup JSON with the request to Editorial's bridge. The bridge invokes
   Editorial's real FastAPI route and `create_platform_context_resolver`, whose result is returned
   as the HTTP response. The stored wrapper `topicIdentity` pin is stripped from the emitted
   lookup.
8. **Guarded terminal hold with a fresh persist clock** — after the external calls, the consumer
   reads the injected clock again. A single `UPDATE content_job_runs` requires the run to still be
   `outcome = 'running'` at `stage = 'assessing'`, the original attempt and lease owner unchanged,
   the original lease expiry unchanged and strictly in the future at the persist clock reading,
   matching definition/json and owning customer, and all artifact/draft/approval/delivery columns
   null. It writes only:

   - `stage = 'research_assessed'`
   - `outcome = 'held'`
   - `reason_code = 'research_assessment_<decision>'`
   - a bounded `reason_detail` naming the decision and machine reason, explicitly stating no
     generation, approval or delivery was attempted, and never containing provider prose or
     finding values
   - `finished_at`, cleared `lease_owner` / `lease_expires_at`, and `updated_at`

   It never writes the artifact `assessment` column, Editorial evidence JSON, provider manifest
   fields, submission fields, draft outputs, artifact hash, approval fields or delivery fields.

If the lease expires during the external calls, the completion update matches zero rows and the
consumer returns `lease_expired`; no hold or recommendation is persisted. If the lease owner,
attempt or stage changes — including when Platform recovery wins the race and re-leases the row —
it returns `lease_expired` or `fence_lost` and cannot overwrite the recovered row. In all cases
the row remains `running` at `assessing` for recovery/reconciliation rather than being silently
released or retried by this test helper.

The rehearsal's `stage`/`reason_code` labels are test-only hold metadata, not a production blocking
hold code (they are not registered in `BLOCKING_HOLDS`), so they must not be treated as the final
schema or UI contract. `reconciliation_required` is an explicit non-success outcome: the run is
held for operator reconciliation, not marked succeeded, approved, assessed or delivered.

## Post-claim failure and recovery semantics

After the `claimed -> assessing` CAS succeeds, the run has left the claimable stage. If a provider,
lookup or Editorial call fails or returns an unusable result, the test-only consumer returns
`failed` and leaves the row `running` at `assessing` with its original lease; it does not forge a
hold, clear the lease or retry. No recommendation is stored. Platform's real
`recoverExpiredExecutions()` eventually re-leases that expired running execution (new owner,
`attempt + 1`) and a scheduler would dispatch it under the new lease.

An expired in-flight assessment is ambiguous: the POST may or may not have been accepted, but this
rehearsal never retries the POST or starts generation. The offline harness now proves the intended
recovery terminalization:

- after expiry during POST, the completing worker loses its guarded completion and preserves the
  original assessing row; its later delivery is rejected as a stale worker (`lease_mismatch`);
- a stale completion racing `recoverExpiredExecutions()` cannot overwrite the newly recovered
  attempt (`attempt = 2`, new `recover:` owner) and leaves it untouched;
- a fresh delivery of the recovered lease (real `recoverExpiredExecutions` + captured
  `dispatchContentJob`) is terminalized as `reconciliation_required` with a guarded CAS and adds
  zero provider GETs, lookup reads, Editorial POSTs or generation/delivery calls;
- scoped readback (`readContentJobRunForCustomer`) and `listContentJobs()` show the held
  reconciliation stage/reason; retry deliveries of either the recovered or old message are rejected
  as `terminal` with no new service calls or row writes, and no success is implied.

This remains a test-only proof, not production recovery. The production executor/consumer still
needs to implement stage-aware assessment recovery/reconciliation with a durable assessment
idempotency/result key, orphan/timeout handling, operator-visible reconciliation state and explicit
ownership of the in-flight attempt.

**Design requirement for future manual assessment intent:** a production manual assessment request
must persist its assessment intent atomically at execution insert (for example an explicit
execution kind/purpose written in the same transaction as the occurrence/run row), not infer intent
later from a queue message or stage. That intent must be separated from normal generation and
generation recovery: normal generation/recovery must never claim or re-enter an assessment-intent
execution, and assessment recovery must not fall through to provider compose, Editorial generation,
draft projection or delivery. This slice does not add that schema or production change; the
reconciliation CAS here only demonstrates the required behavior with existing test-only fields.

## What is simulated

- No Worker, Cloudflare Queue, Cron Trigger or live network call is used. The queue send is
  captured in memory.
- The queue delivery to the consumer is a direct call to the test-only helper, not a real queue
  consumer registration.
- The immutable execution -> assignment binding store (including original claim owner/attempt),
  the CAS/terminal hold updates, the reconciliation-required CAS and the recovery re-lease checks
  are test-only orchestration around real D1 SQL semantics; production executor/consumer code is
  not changed.
- The provider fetch double serves the checked-in fixture over HTTP shape; the real Platform client
  performs the request construction, validation and digest checks.
- The lookup reads are synthetic fixtures; only the producer logic and unregistered service
  handler are real. Production storage readers for these four scopes and route/credential mounting
  are not implemented.
- Editorial is the real FastAPI router and resolver running through the existing subprocess test
  bridge with sockets denied; the Editorial repository is not modified.

## Assertions

Always-on local tests (no Editorial checkout required):

- Fence rejects unknown execution, wrong customer, stale revision, stale owner, expired lease,
  missing binding and substituted binding tenant/site/provider-run before any service call or row
  change; a contested lease change before persist loses with `fence_lost` and leaves the row at
  `assessing`.
- A simultaneous same-message delivery is blocked inside the first attempt's provider call after
  the atomic CAS: the run is already `assessing`, the second same-owner live delivery is rejected as
  `delivery_in_progress` and makes zero additional provider, lookup, Editorial or row calls; the
  row stays `assessing` at `attempt = 1` with the same owner/expiry. After the first is released it
  persists held, and a later duplicate is rejected as `terminal` with zero extra calls.
- When the injected clock advances past the original lease during the assessment POST, the
  completion update changes nothing and returns `lease_expired`. The clock is read fresh at claim
  and persist (`[NOW_MS, LEASE_EXPIRED_NOW_MS]`), the run stays `running` at `assessing` with no
  held fields or artifacts, `recoverExpiredExecutions()` re-leases it with `attempt = 2`, and the
  stale original delivery is rejected as `lease_mismatch` with no extra calls.
- A recovered delivery from the authoritative fresh re-lease (captured through real
  `dispatchContentJob`) is terminalized with a guarded CAS as `reconciliation_required` / `held`
  with the bounded reconciliation reason, finished timestamp and cleared lease. It makes zero new
  provider, lookup or Editorial calls (no POST retry and no generation/delivery); scoped readback
  and `listContentJobs()` show it, another customer cannot read it, and retry deliveries of both
  the recovered and stale messages are rejected as `terminal` with no new calls or writes.
- A stale completion racing `recoverExpiredExecutions()` inside `beforePersist` returns
  `lease_expired`, preserves the recovered run (`attempt = 2`, new owner/lease expiry, still
  `running`/`assessing`), and the stale worker's delivery is rejected as `lease_mismatch` with no
  extra calls.

Configured cross-repo rehearsal (with `EDITORIAL_CHECKOUT` pointing at the Editorial checkout):

- The Jobs link and claimed run exist before any service call; service call timeline is empty.
- Wrong customer, stale revision, stale lease and substituted binding tenant/site/provider-run
  deliveries are rejected before any service call; scoped readback for another customer returns
  `null`.
- The successful attempt performs exactly:
  - two provider GETs in legacy then companion order with bearer auth;
  - one independent authenticated `POST /v1/research-assessment-lookups` handler request with
    strict `{ tenantId, runId }` body (not supplied by the consumer/executor) and four lookup
    reads with exact tenant/site/run/topic scopes;
  - one authenticated Editorial POST with `accept: application/json`,
    `content-type: application/json`, `redirect: "error"`, `cache: "no-store"`, an abort signal,
    and a body containing only the four allowed fields — no lookup, coverage or profile data;
  - one resolver call for the authenticated `(tenantId, runId)`.
- Editorial returns `skip` / `skip_coverage_current`; the run is persisted and visible through the
  existing scoped reader with `outcome: "held"`, the bounded reason fields, cleared lease and null
  artifact/evidence/draft/approval/delivery columns.
- A duplicate captured delivery is rejected as `terminal` with no extra provider, lookup or
  Editorial call and no row change.
- Another customer still cannot read either the job or the run.

The configured rehearsal group is skipped when `EDITORIAL_CHECKOUT` is unset.

## How to run

From `apps/web`:

```bash
# Local fence/CAS/expiry tests only; cross-repo rehearsal skipped when unset.
env -u EDITORIAL_CHECKOUT npx vitest run tests/editorial-research-assessment-acceptance.test.ts

# Configured cross-repo offline rehearsal against a separate Editorial checkout.
EDITORIAL_CHECKOUT=<path-to-editorial-checkout> npx vitest run tests/editorial-research-assessment-acceptance.test.ts
```

## Remaining production work

- Wire trusted Platform storage reads for assignments, confirmed profile, provider receipt and
  coverage, with the authenticated tenant/run boundary around lookup and a production execution ->
  assignment binding not supplied by a caller.
- Persist future manual assessment intent atomically at execution insert and separate it from
  normal generation/generation recovery, so neither path can claim or fall through into the other.
- Add an explicit persisted research-assessment recommendation/reconciliation field/read model
  rather than reusing generic hold text, and expose it through the Jobs UI/API without implying
  approval, verified evidence, success or a draft.
- Add production executor/consumer branching and recovery: on a terminal assessment recommendation
  stop before evidence composition/generation/delivery, persist the decision under the same lease
  fence, and implement stage-aware reconciliation for an expired in-flight assessment attempt
  without retrying the POST or starting generation.
- Add the real queue consumer and production dispatch registration; keep the existing queue
  contract unchanged until then.
- Define operator behavior for actionable decisions (`new`, `update_existing`, `needs_reporting`)
  versus `skip`/`hold`, and retain no generation/delivery authority for this slice.
