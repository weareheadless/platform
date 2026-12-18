# Unregistered authenticated research-assessment lookup service handler (isolated, not wired)

**Status: isolated module plus tests/docs only. Not production-ready, not registered, and no
route, env var, Worker, scheduler, storage, credential store or shared runtime change exists.**

This slice replaces the remaining test-only direct trusted lookup bridge at the Platform end with
an isolated service handler factory:

- `apps/web/src/lib/editorial-research-assessment-lookup-service.ts` —
  `createResearchAssessmentLookupServiceHandler({ producer, serviceToken })` returns one async
  Request/Response handler for `POST /v1/research-assessment-lookups`. No Next.js route file is
  created and nothing imports it from runtime code.
- `apps/web/tests/editorial-research-assessment-lookup-service.test.ts` — always-on handler proof
  for denied, malformed, oversized, foreign, ambiguous, absent, failing and oversized-response
  lookups.
- The configured cross-repo bridges in
  `tests/content-job-research-assessment-executor.test.ts`,
  `tests/editorial-research-assessment-acceptance.test.ts` and the happy-path flow in
  `tests/editorial-research-assessment-lookup.test.ts` now call this handler as an independent
  authenticated `POST /v1/research-assessment-lookups` request. The executor/consumer never
  resolves or supplies lookup JSON.

## Contract

`POST /v1/research-assessment-lookups`

- Request body is exactly `{ "tenantId": string, "runId": string }`. Both are bounded
  identifiers (1–120 characters, `^[A-Za-z0-9][A-Za-z0-9._:-]*$`). Extra fields, lookup/handoff/
  coverage/profile/clock fields, arrays, non-objects, invalid JSON/UTF-8, alternate methods,
  alternate paths and query strings are rejected before the producer runs.
- The injected producer is `createPlatformResearchAssessmentLookup(reads)`
  (`editorial-research-assessment-lookup.ts`, see
  `docs/EDITORIAL-RESEARCH-ASSESSMENT-LOOKUP.md`). The handler calls it only with the validated
  `(tenantId, runId)` and never adds request values or derives pins itself.
- Before `200`, the handler serializes the producer value, parses those exact response bytes back
  and runs the reusable strict response validator (`researchAssessmentLookupResponseSchema` /
  `parseResearchAssessmentLookupResponse`). The validated wire requires exact top-level,
  profile, assignment, companion, target and coverage fields with no unknown keys at any nested
  level; exactly one `eligible: true` assignment; matching requested `tenantId`/`runId`; matching
  nested coverage `scope` tenant/site; and target pins matching a unique coverage item. Malformed
  values, extra fields, foreign scope, ambiguous assignments and serialization replacements such
  as `toJSON` returning different bytes all fail closed as the generic `503` without detail.
- Every response, including errors, carries `cache-control: no-store, max-age=0` and
  `pragma: no-cache`.

| Condition | Status | Body |
|---|---|---|
| Valid authenticated strict request, producer returns lookup | `200` | strict `research-assessment-lookup/1` JSON from producer |
| Missing or malformed bearer | `401` | `{ "error": "unauthorized" }` |
| Wrong bearer token | `403` | `{ "error": "forbidden" }` |
| Unconfigured injected service token / auth failure | `500` | `{ "error": "service_unavailable" }` |
| Wrong path | `404` | `{ "error": "not_found" }` |
| Wrong method | `405` | `{ "error": "method_not_allowed" }`, `allow: POST` |
| Query string, malformed JSON/UTF-8, non-strict body or invalid identifier | `400` | `{ "error": "invalid_request" }` |
| Body larger than 1 MiB (by `content-length` or streamed bytes) | `413` | `{ "error": "request_too_large" }` |
| Producer returns `null` (no eligible assignment) | `404` | `{ "error": "not_found" }` |
| Producer throws, value is not JSON-serializable, serialized bytes fail strict response/scope validation, or response is larger than 1 MiB | `503` | `{ "error": "lookup_unavailable" }` |

## Dedicated injected service authorization

The factory receives a dedicated `serviceToken` injected by the host. It never reads
`PLATFORM_INTERNAL_TOKEN`, another shared token, an env var, a cookie, a user session or a tenant
record, and it uses no user/tenant role fallback.

Authorization follows existing app-to-app bearer conventions: parse
`Authorization: Bearer <token>`, hash the supplied and expected values with SHA-256 and compare the
fixed-length digests in constant time. A missing/malformed header is rejected `401`, a wrong
value `403`, and a missing configured value `500`. All authorization decisions complete before the
request body is read or the producer is invoked.

## Bounds, safety and logging

- **Body cap:** 1 MiB (`1,048,576` bytes). A higher `content-length` is rejected without reading;
  streamed bodies are counted as chunks and cancelled as soon as the cap is exceeded. Bodies at or
  below the cap are decoded strictly as UTF-8 and parsed as JSON.
- **Response cap and validation:** the producer value is serialized, measured in UTF-8 bytes and
  parsed back for strict `research-assessment-lookup/1` and tenant/run/scope validation; anything
  larger than 1 MiB, non-serializable, malformed, extra-field, foreign, ambiguous or
  serialization-swapped is discarded and replaced by the generic `503` body without detail.
- **Generic errors:** fixed `{ error: code }` bodies only. Request identifiers, lookup values,
  provider prose, exception text, credentials and stack details are never echoed.
- **No credentials in logs:** the handler performs no logging and includes no secret in any
  response; tests spy on `console.log/info/warn/error/debug` across auth, malformed, failure and
  success paths and assert nothing is logged.

## Proof

`tests/editorial-research-assessment-lookup-service.test.ts` (always runs) proves:

- valid authenticated request returns the producer's strict `research-assessment-lookup/1` JSON,
  strips the stored wrapper coverage `topicIdentity`, and passes only the exact tenant/run scope to
  the injected producer and its four reads;
- missing/malformed/wrong bearers and an unconfigured injected token make zero producer/read calls,
  return fixed generic errors with `no-store`, and log no credentials;
- wrong method/path/query, invalid JSON/UTF-8, non-strict/extra-field/non-string/overlong bodies,
  streaming bodies over 1 MiB and lying oversized `content-length` headers all reject before reads;
- no eligible assignment returns a generic `404`; a foreign tenant assignment and ambiguous
  multiple eligible assignments return a generic `503` with no lookup detail;
- producer exceptions, circular/non-serializable values and responses over 1 MiB become one fixed
  `503` with no detail and nothing logged;
- malformed producer responses (wrong schema, missing/extra fields at top, profile, assignment,
  coverage, item and fact levels, reversed coverage window, invalid companion, ineligible/empty/
  multiple assignments, target/coverage drift), foreign tenant/run/coverage scope/site mismatches
  and `toJSON` serialization swaps returning foreign, extra-field, ambiguous, malformed or null
  bytes all reject with the same generic `503`, never leaking response detail or credentials.

The configured test bridges prove independence from the executor/consumer:

- In the current executor configured proof, Editorial's real `create_platform_lookup_transport`
  (`e9c4ccd`) builds its actual async `POST https://platform.test/v1/research-assessment-lookups`
  request through `httpx.MockTransport`. The MockTransport handler serializes that request over
  bounded two-way stdio to Node; the Node bridge invokes this handler with the reconstructed
  request and returns the exact handler status/headers/body to Python. The outer Editorial fetch
  does not precompute lookup. The test asserts one independent callback, exact method/URL/bearer/
  JSON headers/strict two-field body, exact returned status/body, four scoped reads, two provider
  GETs, one Editorial POST and receipt proof; pre-call rejections make zero callbacks and
  duplicates make no additional callback. Legacy `platform_lookup`/`trusted` harness cases remain.
- A denied-callback configured test sends a synthetic wrong token through the same real transport;
  the handler returns `403 {"error":"forbidden"}` before reads, the exact status/body reaches
  Python, Editorial returns generic unavailable, and the executor atomically self-interrupts the
  live pinned dispatch into `research_assessment_interrupted`/`held` with cleared lease, null
  result, unchanged pinned dispatch/attempt, fixed safe detail and no token/error/recommendation
  exposure. The scoped summary/receipt shows fixed `Interrupted` with no refresh, retry or
  recommendation; a duplicate delivery is terminal and a recovery sweep selects nothing, with no
  new provider GET, callback or Editorial POST.
- The acceptance rehearsal consumer no longer accepts or resolves lookup; its test boundary makes
  an independent authenticated handler call before invoking Editorial's resolver (legacy direct
  handler harness case).
- The lookup cross-repo happy path obtains producer JSON through this handler. The deliberate
  ambiguous/foreign-lookup defense-in-depth cases still feed malformed lookup JSON directly to
  Editorial's resolver to prove its own generic `503`.

## Remaining production boundary

- **No route or runtime wiring:** no `app/api/**` route, Worker export, scheduler, env variable,
  migration or storage reader exists for this handler. A production host still must mount it,
  provision the dedicated service credential and connect the producer's four reads to trusted
  Platform storage.
- **No activation:** this slice adds no queue, job, live call, deployment or shared-worker path.
  Editorial and Platform remain free to choose the final service host and credential rotation.
