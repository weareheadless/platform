# Isolated unregistered research-assessment executor (not wired)

**Status: opt-in module, real additive migration
`migrations/0062_content_job_research_assessment.sql`, and disposable D1 proof. Not
production-ready, not wired, not activated, and no shared entrypoint or runtime change exists.
Nothing was applied remotely, built or deployed.**

This slice connects the isolated persistence module from `a21755d` with the existing provider
and Editorial clients through injected trusted reads (assignment mapping and trusted provider
read receipt), while Editorial's resolver obtains its lookup independently from Platform's lookup
producer:

- `apps/web/src/lib/content-job-research-assessment-executor.ts` — the isolated executor. No
  route, Worker, queue consumer, scheduler, `runContentJob`, action, UI or existing entrypoint
  imports it.
- `apps/web/tests/content-job-research-assessment-executor.test.ts` — disposable proof. It uses
  actual assessment admission and a captured queue dispatch instead of the earlier test-only
  consumer helper. Always-on tests use a strict Editorial stub and the fixture provider fetch
  double; the configured suite (`EDITORIAL_CHECKOUT`) passes the real
  `HttpEditorialResearchAssessmentClient` directly through its actual `assess` method and uses
  Editorial's existing offline FastAPI router with Editorial `e9c4ccd`'s real
  `create_platform_lookup_transport` over `httpx.MockTransport`. The MockTransport handler sends
  the transport's actual `POST https://platform.test/v1/research-assessment-lookups` request over
  bounded two-way stdio to the Node test bridge; Node calls Platform's unregistered authenticated
  service handler (built over `createPlatformResearchAssessmentLookup` and separate trusted reads)
  and returns the exact handler status/headers/body to Python. No lookup is precomputed in the
  outer fetch. Socket calls remain denied, tokens are synthetic only, the Editorial transport and
  Node child have bounded timeouts/line/response/callback limits with cleanup, and no sensitive
  request, token or child output is logged. Legacy `platform_lookup` and `trusted` harness cases
  remain for the other configured tests.
- `migrations/0062_content_job_research_assessment.sql` — the single additive migration supplying
  the three assessment columns and immutable/write-once triggers, applied by the full real
  migration sequence on in-memory test SQLite. No existing migration was edited.
- `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-PERSISTENCE.md` and
  `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-ADMISSION.md` — the persistence and manual admission
  service contracts. The configured proof now originates through the unregistered action
  boundary (`content-job-research-assessment-action.ts`) into the admission service; both
  configured executor tests use that boundary. `docs/EDITORIAL-RESEARCH-ASSESSMENT-PRODUCTION-READERS.md`
  documents the trusted production reader requirements using existing storage only
  (confirmed profile from `business_profiles`, with assignment/receipt/coverage gaps called out
  fail-closed; no schema change).

No shared runtime code, route, queue consumer, Worker entrypoint, live service or queue send is
changed or used; migration 0062 is the only schema addition and remains local/unapplied remotely.

## Assignment binding beyond IDs

Admission now persists `assignmentDigest` inside the immutable intent JSON:
`sha256` of the canonical JSON of the complete expected provider assignment (identity, question,
purpose, profile revision/hash, scope, query constraints and time), with object keys sorted
recursively and arrays preserved.

The executor does not trust only IDs from the queue message. Before the begin CAS or any
provider/Editorial call it:

1. reads the customer-scoped durable assessment record (intent, pinned dispatch, result) and
   re-verifies the frozen job/customer/revision binding;
2. asks the injected trusted `readAssignmentMapping(scope)` for the full expected assignment using
   the durable intent's owner, job, execution, definition revision, site and provider pins;
3. strictly parses the expected assignment (rejecting missing, malformed, non-market or
   scope/identity/profile drift) and computes the canonical digest;
4. compares it with the immutable `assignmentDigest` pin, rejecting with
   `assignment_digest_mismatch` or `assignment_binding_mismatch` before begin and before any
   provider GET or Editorial POST. A swapped same-ID mapping that changes the question, time,
   constraints, scope or profile is therefore rejected before calls.

## Flow and client boundaries

`executeResearchAssessmentRun({ database, customerId, message, recoveryLease? }, deps)` takes the
captured `content-job/1` queue message and these injected dependencies:

- `provider: Pick<HttpMarketIntelligenceClient, "readCompletedRunForEditorial">` — the real
  provider client performs exactly two authenticated `GET`s (legacy then companion) and validates
  the pair/handoff before returning it;
- `editorial: Pick<HttpEditorialResearchAssessmentClient, "assess">` — the actual Editorial client
  method, called with only `{ tenantId, runId, handoff }`. No artificial wrapper or extra lookup
  field is passed; the real strict client sends exactly one authenticated
  `POST /v1/research-assessments` with only `schemaVersion`, `tenantId`, `runId` and `handoff` (no
  lookup, coverage, profile, expected digest or secret);
- `trustedReads.readAssignmentMapping(scope)` and `trustedReads.readProviderReadReceipt(scope)` —
  immutable assignment mapping and stored validated provider read receipt;
- `now: () => number` — a trusted clock function passed into the persistence begin, result,
  failure self-interrupt and ambiguity-hold primitives; each samples it only after its own awaited
  scoped read, immediately before expiry validation/CAS. The post-GET fence also samples it after
  its awaited scoped read.

For a fresh `research_assessment_claimed` delivery the executor:

1. verifies the scoped durable intent, full expected assignment mapping and canonical digest;
2. passes the trusted clock function to `beginResearchAssessmentAttempt` (`claimed -> inflight`)
   before any external call; the primitive samples it only after its awaited scoped read. The
   single CAS winner pins the actual dispatch
   `{ leaseOwner, attempt, leaseExpiresAt }` in write-once dispatch metadata; an expired or changed
   lease rejects without provider/Editorial calls;
3. performs the validated two-GET provider read;
4. compares the validated handoff companion status/digest against the trusted provider read
   receipt, rejecting missing/invalid/drifted receipts or a mismatched companion with no Editorial
   POST;
5. re-reads the customer-scoped run and requires it still to be `running` at
   `research_assessment_inflight` with the same pinned dispatch and live lease owner/attempt/expiry.
   The fresh clock is sampled **after** that awaited scoped read, immediately before synchronous
   expiry validation, so time advancing during the read or provider GETs is rejected before any
   Editorial POST;
6. calls the actual Editorial client `assess({ tenantId, runId, handoff })` exactly once. The
   Editorial resolver obtains its trusted `research-assessment-lookup/1` context independently
   through its opt-in `create_platform_lookup_transport` calling Platform's unregistered
   authenticated `POST /v1/research-assessment-lookups` service handler. In the configured proof
   that transport's actual `httpx.MockTransport` request travels over bounded two-way stdio to the
   Node test bridge, which calls the handler from separate trusted reads and returns the exact
   handler status/headers/body to Python. Lookup JSON is never in the assessment request body,
   executor dependencies, executor client input or precomputed by the outer fetch;
7. validates the returned assessment tenant/run against the durable provider assignment before
   persistence;
8. passes the trusted clock function to `recordResearchAssessmentResult` under the pinned dispatch
   and live-lease fence; the primitive samples it only after its awaited scoped read and writes
   only the dedicated bounded result JSON with held stage/reason, finished timestamp and cleared
   lease;
9. returns `{ state: "held", record }` where `record` is the scoped durable readback of run,
   intent, dispatch and result. It never calls generation, approval, artifact verification, draft
   projection, delivery or `runContentJob`, and never writes `assessment`, evidence, manifest,
   submission, locale outputs, artifact hash, approval or delivery columns.
10. on any post-begin failure (provider transport/HTTP/missing response, malformed provider or
    trusted receipt response, Editorial failure/malformed/unavailable response or returned scope
    mismatch), best-effort calls `interruptResearchAssessmentRun` with the actual pinned dispatch
    and the trusted clock function, which the primitive samples after its awaited scoped read. Only
    a currently live, exact-pinned inflight row moves atomically
    to the distinct terminal-held `research_assessment_interrupted` stage/reason with cleared
    lease, null result, unchanged pinned dispatch/attempt/intent, fixed safe reason detail and
    finished timestamp. No error text, provider/Editorial detail, token, retry or recommendation is
    exposed or persisted. If the lease expired, was recovered/re-leased or the row became
    terminal, the CAS loses without writing and ambiguity recovery semantics remain intact.

## Duplicates, recovery and failures

- **Duplicate while live:** a second delivery of the same message after begin sees the pinned
  `inflight` dispatch and live lease and returns `{ state: "rejected", reason:
  "delivery_in_progress" }` without provider, receipt, Editorial or row writes. The concurrent test
  proves one winner under simultaneous deliveries.
- **Terminal duplicate:** any delivery after a recorded result or reconciliation hold returns
  `{ state: "rejected", reason: "terminal" }` with no calls.
- **Pre-start recovery (safe re-lease):** if a `claimed` run expires before begin, the bounded
  assessment recovery service (`docs/CONTENT-JOB-RESEARCH-ASSESSMENT-RECOVERY.md`) re-leases it
  with one expired-lease CAS (owner changed, attempt advanced) while keeping stage `claimed` and
  dispatch unpinned, then requeues the exact replacement message. Generic
  `recoverExpiredExecutions` deliberately excludes assessment rows. A stale original delivery is
  rejected `lease_mismatch`. A delivery with the replacement owner/attempt begins with those
  replacement credentials, pins replacement dispatch metadata and completes once.
- **Post-start recovery (ambiguous in-flight):** if the lease expires after begin (including after
  a provider/Editorial call or before result persistence), the row remains `running` at
  `research_assessment_inflight` with its pinned original dispatch and no result. The bounded
  assessment recovery service rotates the expired lease with fresh `recover:` credentials and
  directly reconciles using `holdAmbiguousResearchAssessmentRun`, with no enqueue and no external
  call; generic sweep does not re-lease or enqueue assessments. A row already self-interrupted at
  `research_assessment_interrupted`/`held` is terminal and never selected by recovery. If a
  re-leased delivery reaches the
  executor (for example after a crash after lease rotation), it must pass the explicit expected
  `recoveryLease` (`leaseOwner`, `attempt`, `leaseExpiresAt`); without it the executor rejects
  `recovery_lease_required` and makes no calls.
  Wrong explicit credentials reject from `holdAmbiguousResearchAssessmentRun`
  (`owner_mismatch`/`attempt_mismatch`/`lease_mismatch`). Exact explicit credentials terminalize
  the run as `research_assessment_reconciliation_required`/`held`, with result JSON still `NULL`,
  dispatch and intent unchanged, lease cleared, and **zero new provider GETs or Editorial POSTs**.
  The stale original delivery is also rejected without another POST. No retry or generation is
  ever started.
- **Expiry/recovery during provider GETs:** after the two GETs the executor compares the trusted
  receipt and re-reads the run with a fresh clock. If the lease expired, it rejects `lease_expired`;
  if recovery re-leased the run, it rejects `owner_mismatch`/`attempt_mismatch`/`lease_mismatch`
  (pinned dispatch remains the original begun dispatch). Either way the Editorial POST is never
  made and the row remains inflight/recovered with no result.
- **Safe failures:** missing/invalid/swapped mapping rejects before begin/calls and leaves the run
  `claimed`. Once begun, provider transport/HTTP/missing/malformed responses return
  `failed/provider_unavailable` or `failed/provider_not_validated`; receipt read failure returns
  `failed/provider_receipt_unavailable`; malformed/drifted receipts reject
  `provider_receipt_invalid`; companion status/digest mismatch rejects
  `provider_receipt_mismatch`; Editorial transport/malformed/unavailable failure returns
  `failed/editorial_unavailable`; and a returned assessment with wrong tenant/run returns
  `failed/editorial_scope_mismatch` without persisting it. Every such post-begin failure attempts
  the atomic live-pinned self-interrupt above, producing `research_assessment_interrupted`/`held`
  with fixed safe detail, cleared lease and null result — never raw failure detail, a
  recommendation, refresh or retry. If that write fence loses because the lease expired, a
  recovery rotation/reconciliation won or a recommendation was recorded, the row is not
  overwritten and remains truthful for recovery/terminal semantics. An expired clock before begin,
  the post-GET fence or result rejects `lease_expired` without a write and never self-interrupts
  after expiry. Executor and recovery pass trusted clock functions rather than pre-sampled
  timestamps: begin, result, self-interrupt and hold sample the clock only after their own awaited
  scoped reads, and the post-GET fence samples after its awaited read, so a delayed read crossing
  exact expiry cannot authorize stale mutation or further calls.

## Proof

`apps/web/tests/content-job-research-assessment-executor.test.ts` uses the full migrated
in-memory database including migration 0062 and proves:

1. **Full always-on flow:** actual `admitResearchAssessmentRun` (intent with canonical digest) +
   captured `queueMessage` (not generic `dispatchContentJob`, which now refuses assessments) ->
   scoped durable intent/mapping digest verification -> begin CAS
   with pinned dispatch -> two authenticated fixture provider GETs -> trusted receipt comparison ->
   one Editorial client call with only `{ tenantId, runId, handoff }` -> returned scope validation
   -> dedicated result JSON -> scoped readback (`readResearchAssessmentRunForCustomer`), existing
   scoped job/run readback, `listContentJobs`, raw column checks, null artifact/approval/delivery
   fields, terminal duplicate and cross-customer rejection with no extra calls.
2. **Canonical assignment digest and swapped mappings:** digest changes when only question, time,
   query constraints, scope or profile changes; missing mapping, invalid mapping, swapped
   question/time/constraints/scope (same IDs, digest mismatch), swapped profile revision/hash and
   swapped identity are rejected before begin with zero provider/receipt/Editorial calls and the
   claimed row unchanged.
3. **Trusted receipt mismatch:** companion digest mismatch, missing companion status, tenant
   drift, question drift, malformed extra fields and missing receipt are rejected after provider
   GETs and before any Editorial POST, self-interrupting the live pinned dispatch into held
   `research_assessment_interrupted` with cleared lease, null result, unchanged dispatch and fixed
   safe detail.
4. **Fresh clock, post-GET expiry and post-start recovery:** deterministic clock function reads
   are `[begin, post-GET fence, result]`; advancing past the lease after the Editorial call makes
   result persistence reject `lease_expired`, leaves the run inflight with pinned dispatch and no
   result, then recovery + explicit recovery lease reconciles without repeating either provider
   GETs or the Editorial POST; missing/wrong explicit lease is rejected; terminal replay makes no
   calls. The persistence proof additionally delays the final scoped read of begin, result,
   self-interrupt and ambiguous hold to exact expiry and proves each rejects `lease_expired` with
   zero mutation or further database/external calls.
5. **Expiry during provider GETs:** advancing the clock during the two GETs makes the fresh
   post-GET fence reject `lease_expired` with zero Editorial POST; recovery + explicit recovery
   lease later terminalizes as reconciliation-required with no additional POST.
6. **Recovery re-lease during provider GETs:** an assessment recovery re-lease running between provider
   reads changes the current owner/attempt; the post-GET fence rejects `owner_mismatch` with zero
   Editorial POST, preserving the pinned dispatch and recovered inflight run; a later recovered
   delivery reconciles without a POST.
7. **Delayed scoped read crossing expiry:** a controlled D1 wrapper holds the awaited post-GET
   `readResearchAssessmentRunForCustomer` read while advancing the clock past the lease. Because
   the fresh clock is sampled after that read immediately before synchronous expiry validation,
   the executor rejects `lease_expired` with zero Editorial POST and leaves the run inflight with
   pinned dispatch and no result.
8. **Returned response scope:** an Editorial assessment naming the wrong tenant or run is rejected
   `editorial_scope_mismatch` before persistence and self-interrupted into the fixed safe held
   interruption with no result or exposed detail.
9. **Pre-start recovery:** expired claimed run is re-leased and requeued by the bounded assessment
   recovery service, stale original message rejects `lease_mismatch`, replacement message begins
   with replacement dispatch and completes once with no duplicate POST or row.
10. **Concurrent duplicate:** one delivery blocks inside the provider read after begin; the second
    delivery is rejected `delivery_in_progress` with zero additional provider/receipt/Editorial
    calls; after release the first persists and a later delivery is `terminal`.
11. **Safe failures:** receipt read failure, provider HTTP/transport/malformed failures and
    Editorial failure write no result and self-interrupt the live pinned dispatch into fixed held
    `research_assessment_interrupted` with safe summary/receipt `Interrupted`; failure details are
    never persisted; duplicate replay is terminal with no calls; no artifact/approval/delivery
    fields are written. Expiry, recovery-rotation and concurrent terminal-result races preserve
    their original fences: expired or recovered rows remain inflight for ambiguity reconciliation
    and a terminal result is not overwritten.
12. **Configured cross-repo proof (`EDITORIAL_CHECKOUT`):** the same flow originated through the
    isolated manual admission service (authorized customer/job/request id only -> trusted scoped
    assignment resolution -> internally derived digest -> admitted and captured message with exact
    receipt link returned immediately), then routed through the isolated queue router, with the real
    `HttpMarketIntelligenceClient` and real `HttpEditorialResearchAssessmentClient` passed directly
    as its actual `assess` method, the checked-in provider fixture fetch double, Editorial's real
    mounted router with `create_platform_lookup_transport` and `httpx.MockTransport`, and the test
    Node bridge handling the transport's actual callback request over bounded two-way stdio. It
    asserts one independent authenticated callback with the exact `POST` path/headers/strict
    `{ tenantId, runId }` body, the handler's exact status/body returned to Python, the POST body
    has only the four allowed fields (no lookup/coverage/profile/secret), the resolver is called
    once, exactly one authenticated Editorial POST and two authenticated provider GETs occur, the
    held result is persisted and read back scoped, the
    isolated Jobs summary read model returns the safe Editorial-attributed plain-language
    recommendation with zero new service calls, the isolated receipt link/loader/server component
    and actual job-detail page query show queued before executor calls and the same exact-execution
    link shows the Editorial recommendation after completion even with a newer run on the job,
    cross-tenant and missing ids render one indistinguishable unavailable receipt with no internal
    ids/controls/raw reasons, and duplicate/cross-customer deliveries make no extra calls.
13. **Denied callback:** a second configured test sends the synthetic denied bearer through the
    same real Editorial transport. The Node handler rejects it before producer reads and returns
    the exact `403 {"error":"forbidden"}` to Python; Editorial returns its generic `503`; the
    executor returns `failed`/`editorial_unavailable` and atomically self-interrupts the live
    pinned dispatch into `research_assessment_interrupted`/`held` with cleared lease, null result,
    unchanged dispatch/attempt, fixed safe detail and finished timestamp, exposing no token,
    handler/Editorial detail or recommendation. The scoped summary/receipt render fixed
    `Interrupted` with no refresh, retry or recommendation. A duplicate delivery is terminal and
    a later recovery sweep selects nothing; both make no new provider GET, callback or Editorial
    POST. Exactly one independent callback, two provider GETs and one Editorial POST occur.

Run from `apps/web`:

```bash
# Always-on executor tests; cross-repo suite skipped when EDITORIAL_CHECKOUT is unset.
env -u EDITORIAL_CHECKOUT npx vitest run tests/content-job-research-assessment-executor.test.ts

# Configured focused cross-repo proof against a separate Editorial checkout.
EDITORIAL_CHECKOUT=<path-to-editorial-checkout> \
  npx vitest run tests/content-job-research-assessment-executor.test.ts
npx vitest run tests/editorial-research-assessment-lookup-service.test.ts

npx eslint --max-warnings 0 \
  src/lib/content-job-research-assessment.ts \
  src/lib/content-job-research-assessment-executor.ts \
  src/lib/editorial-research-assessment-lookup-service.ts \
  tests/content-job-research-assessment-persistence.test.ts \
  tests/content-job-research-assessment-executor.test.ts \
  tests/editorial-research-assessment-lookup-service.test.ts
npx tsc --noEmit --incremental false
```

The earlier test-only consumer helper (`tests/helpers/editorial_research_assessment_consumer.ts`)
is not used by this proof.

## Must-have guards before activation

The persistence contract's activation guards in
`docs/CONTENT-JOB-RESEARCH-ASSESSMENT-PERSISTENCE.md` still apply unchanged. In addition, before
any runtime connection:

1. **No registration/wiring yet:** migration 0062 supplies the additive columns/triggers, but
   still do not import the executor or persistence module from the Worker, queue consumer, routes,
   actions, UI or `content-jobs.ts` until a dedicated queue/dispatch contract and activation
   wiring exist.
2. **Dedicated delivery boundary:** the current generic `content-job/1` message has no assessment
   marker. The isolated unregistered router in
   `docs/CONTENT-JOB-RESEARCH-ASSESSMENT-QUEUE-ROUTER.md` resolves the route from authoritative
   stored run/job stage+occurrence markers, fails closed on conflicts, forwards explicit recovery
   credentials only to this executor, and makes zero generic calls on assessments. A production
   queue consumer still must call that router (or equivalent) before any generic executor and
   never call `runContentJob` for assessment runs. Generic claim/recovery/executor/approval/
   reconciliation/resume now exclude assessment stage/occurrence markers in `content-jobs.ts`
   (`docs/CONTENT-JOB-RESEARCH-ASSESSMENT-GENERIC-EXCLUSIONS.md`); the isolated bounded recovery
   service now exists (`docs/CONTENT-JOB-RESEARCH-ASSESSMENT-RECOVERY.md`) but remains unregistered
   until activation.
3. **Production trusted reads and resolver boundary:** the assignment mapping read and provider
   read receipt read are injected test doubles here; the four lookup reads are used by the resolver
   side's lookup producer through the unregistered service handler
   (`docs/EDITORIAL-RESEARCH-ASSESSMENT-LOOKUP-SERVICE.md`). Production needs tenant/run-scoped
   trusted storage readers, authenticated customer/run boundaries, a canonical expected-assignment
   digest computed from the same immutable assignment record at admission and execution, a
   dedicated service credential and a resolver host that calls the mounted lookup handler
   independently of the assessment POST. Never accept mapping, digest, expected assignment,
   receipt or lookup from the assessment POST or queue message.
   `docs/EDITORIAL-RESEARCH-ASSESSMENT-PRODUCTION-READERS.md` specifies the existing-storage
   requirements and fail-closed gaps for all six reads without adding schema.
4. **Recovery plumbing:** a production scheduler/dispatcher must call the bounded recovery service
   only from its dedicated assessment path; any explicit recovery lease must come only from the
   authoritative persisted recovery result, never inferred from the current row; it must not retry a
   post-start Editorial POST and must expose reconciliation-required and attempts-exhausted states
   to operators without presenting them as approval, success, evidence or a draft.
5. **No generation/approval/delivery:** keep the assessment result distinct from artifact
   `assessment`, evidence, draft, approval and delivery columns; the generic approval, delivery
   retry/reconciliation, generation resume and manual claim paths now exclude assessment markers
   before side effects (`CONTENT-JOB-RESEARCH-ASSESSMENT-GENERIC-EXCLUSIONS.md`). Do not store
   provider reports, findings, credentials, tokens or request prose in intent/dispatch/result JSON.

## Limitations

- The executor and persistence module remain unregistered and unimported by shared runtime code.
- Migration 0062 exists locally with the additive columns/triggers; it was not applied remotely,
  built or deployed.
- The proof uses in-memory SQLite with the full real migration sequence plus a disposable
  Editorial checkout bridge; it does not exercise
  Cloudflare D1/Queues/Miniflare, real Worker CPU/row/byte limits or live provider/Editorial
  services.
- The configured cross-repo proof requires `EDITORIAL_CHECKOUT`; no live call, deployment, commit
  or push is performed by the tests.
