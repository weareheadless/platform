# Platform Jobs → Editorial research assessment acceptance rehearsal (isolated, offline)

**Status: isolated test/docs rehearsal only. This is not a production integration and is not
production-ready.**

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
| Expired-run recovery | `recoverExpiredExecutions()` re-leases an expired `running` execution (new `recover:` owner, `attempt + 1`) in the expiry-during-POST test. |

## Test-only consumer boundary

`consumeResearchAssessment(input)` takes the captured queue message and an injected fresh clock
(`now: () => number`) and performs one guarded attempt:

1. **Fence before any service call or row change** — execution exists; frozen definition matches
   the run/job identity, owning customer, definition revision and mapped destination; the job
   belongs to the claimed customer; the message carries the current revision; the run is still
   `running` at `stage: "claimed"`; the lease owner matches the message; the claim clock reading is
   before the lease expiry. Any mismatch rejects with a coded reason and makes no provider, lookup,
   Editorial or row change.
2. **Independent trusted binding** — the consumer does not accept a caller-passed expected
   assignment. It reads an exact `(customerId, jobId, executionId, definitionRevision)` binding from
   the test-only scoped store. The store returns deep-frozen copies with no latest/first fallback.
   The binding scope pins customer, job, execution, revision, mapped site (`destinationRef`) and
   provider run id independently of the assignment payload. The consumer validates the scope
   against the job/frozen definition and validates the assignment identity (`tenantId`, `siteId`,
   `runId`) against that scope. A missing binding or a substituted tenant/site/run is rejected
   before any CAS or provider GET.
3. **Atomic claimed -> assessing CAS before service calls** — one guarded `UPDATE content_job_runs
   SET stage = 'assessing', updated_at = ?` requires the claimed run, matching lease owner and
   original lease expiry still in the future at the fresh claim clock reading, matching frozen
   definition/customer, and all artifact/draft/approval/delivery columns null. The lease owner and
   expiry are not changed. Only one delivery of the same message can win; simultaneous deliveries
   see `stage: "assessing"` and are rejected without any service call.
4. **Provider read** — the real `HttpMarketIntelligenceClient.readCompletedRunForEditorial()` is
   used with the store-bound expected assignment and a fixture fetch double. It performs exactly two
   GETs (legacy and companion) with bearer authentication and validates the handoff before returning
   it.
5. **Trusted lookup** — the real `createPlatformResearchAssessmentLookup()` producer runs against
   four injected synthetic scoped reads (assignments, confirmed profile, provider read receipt,
   coverage). Its strict `research-assessment-lookup/1` JSON is kept separate from the assessment
   POST body, and the stored wrapper `topicIdentity` pin is stripped from the emitted lookup.
6. **Editorial assessment** — the real `HttpEditorialResearchAssessmentClient.assess()` sends
   exactly one authenticated `POST /v1/research-assessments` with the strict four-field body
   (`schemaVersion`, `tenantId`, `runId`, `handoff`). In cross-repo mode the fetcher passes the
   request and lookup JSON to Editorial's bridge; the bridge invokes Editorial's real FastAPI route
   and `create_platform_context_resolver`, whose result is returned as the HTTP response.
7. **Guarded terminal hold with a fresh persist clock** — after the external calls, the consumer
   reads the injected clock again. A single `UPDATE content_job_runs` requires the run to still be
   `outcome = 'running'` at `stage = 'assessing'`, the original lease owner unchanged, the original
   lease expiry unchanged and strictly in the future at the persist clock reading, matching
   definition/json and owning customer, and all artifact/draft/approval/delivery columns null. It
   writes only:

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
consumer returns `lease_expired`; no hold or recommendation is persisted. If the lease owner or
stage changes, it returns `fence_lost`. In both cases the row remains `running` at `assessing` for
Platform recovery rather than being silently released by this test helper.

The rehearsal's `stage`/`reason_code` labels are test-only hold metadata, not a production blocking
hold code (they are not registered in `BLOCKING_HOLDS`), so they must not be treated as the final
schema or UI contract.

## Post-claim failure and recovery semantics

After the `claimed -> assessing` CAS succeeds, the run has left the claimable stage. If a provider,
lookup or Editorial call fails or returns an unusable result, the test-only consumer returns
`failed` and leaves the row `running` at `assessing` with its original lease; it does not forge a
hold, clear the lease or retry. No recommendation is stored. Platform's real
`recoverExpiredExecutions()` eventually re-leases that expired running execution (new owner,
`attempt + 1`) and a scheduler would dispatch it under the new lease.

That recovery path is intentionally only partly proven here. `recoverExpiredExecutions()` does not
reset the stage: the recovered row stays `assessing`. The test-only consumer only accepts
`stage: "claimed"`, so both the original and recovered deliveries for an expired in-flight attempt
are rejected as `stage_mismatch` with zero extra calls, and the attempt remains unresolved. A
production implementation needs an explicit, idempotent resume/recovery policy for the in-flight
assessment stage (for example a durable assessment attempt/result key and safe retry or operator
hold), together with orphan/timeout handling. The rehearsal does not claim that this production
recovery exists.

## What is simulated

- No Worker, Cloudflare Queue, Cron Trigger or live network call is used. The queue send is
  captured in memory.
- The queue delivery to the consumer is a direct call to the test-only helper, not a real queue
  consumer registration.
- The immutable execution -> assignment binding store, the CAS/terminal hold updates and the
  recovery re-lease check are test-only orchestration around real D1 SQL semantics; production
  executor/consumer code is not changed.
- The provider fetch double serves the checked-in fixture over HTTP shape; the real Platform client
  performs the request construction, validation and digest checks.
- The lookup reads are synthetic fixtures; only the producer logic is real. Production storage
  readers for these four scopes are not implemented.
- Editorial is the real FastAPI router and resolver running through the existing subprocess test
  bridge with sockets denied; the Editorial repository is not modified.

## Assertions

Always-on local tests (no Editorial checkout required):

- Fence rejects unknown execution, wrong customer, stale revision, stale owner, expired lease,
  missing binding and substituted binding tenant/site/provider-run before any service call or row
  change; a contested lease change before persist loses with `fence_lost` and leaves the row at
  `assessing`.
- A simultaneous same-message delivery is blocked inside the first attempt's provider call after
  the atomic CAS: the run is already `assessing`, the second delivery is rejected as
  `stage_mismatch`, and it makes zero additional provider, lookup, Editorial or row calls. After
  the first is released it persists held, and a later duplicate is rejected as `terminal` with zero
  extra calls.
- When the injected clock advances past the original lease during the assessment POST, the
  completion update changes nothing and returns `lease_expired`. The clock is read fresh at claim
  and persist (`[NOW_MS, LEASE_EXPIRED_NOW_MS]`), the run stays `running` at `assessing` with no
  held fields or artifacts, `recoverExpiredExecutions()` re-leases it with `attempt = 2`, and a
  replayed delivery is rejected as `stage_mismatch` with no extra calls.

Configured cross-repo rehearsal (with `EDITORIAL_CHECKOUT` pointing at the Editorial checkout):

- The Jobs link and claimed run exist before any service call; service call timeline is empty.
- Wrong customer, stale revision, stale lease and substituted binding tenant/site/provider-run
  deliveries are rejected before any service call; scoped readback for another customer returns
  `null`.
- The successful attempt performs exactly:
  - two provider GETs in legacy then companion order with bearer auth;
  - four lookup reads with exact tenant/site/run/topic scopes;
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
- Add an explicit persisted research-assessment recommendation field/read model rather than
  reusing generic hold text, and expose it through the Jobs UI/API without implying approval,
  verified evidence or a draft.
- Add production executor branching: on a terminal assessment recommendation stop before evidence
  composition/generation/delivery, persist the decision under the same lease fence, and define
  stage-aware recovery/resume semantics for an in-flight assessment attempt after expiry or failure.
- Add the real queue consumer and production dispatch registration; keep the existing queue
  contract unchanged until then.
- Define operator behavior for actionable decisions (`new`, `update_existing`, `needs_reporting`)
  versus `skip`/`hold`, and retain no generation/delivery authority for this slice.
