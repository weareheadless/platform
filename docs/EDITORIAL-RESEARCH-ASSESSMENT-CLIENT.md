# Platform → Editorial research assessment client (standalone, opt-in)

This slice adds a narrow Platform client for Editorial's authenticated
`POST /v1/research-assessments` contract at Editorial `8a974d4` (with stable Editorial comparison
keys at `763112d`)
(`docs/RESEARCH-ASSESSMENT-WIRE.md`). It is a standalone module; it does not modify the shared
Editorial client, content jobs, routes, queues, credentials or runtime wiring, and it has no
generation, approval or delivery capability.

## Contract

`HttpEditorialResearchAssessmentClient` (`apps/web/src/lib/editorial-research-assessment-client.ts`)
accepts Editorial settings (`baseUrl`, `token`), an injectable `fetch` and an optional timeout.
Its only method is:

```ts
assess({
  tenantId,
  runId,
  handoff, // validated platform-market-intelligence-handoff/1
}): Promise<
  | { state: "assessed"; assessment: ResearchAssessment }
  | { state: "unavailable"; code: string; detail: string }
>
```

The request body is exactly:

```json
{
  "schemaVersion": "research-assessment/1",
  "tenantId": "t_api_fixture",
  "runId": "run_api_fixture_findings",
  "handoff": {
    "schemaVersion": "platform-market-intelligence-handoff/1",
    "legacyResponse": { "status": 200, "body": {} },
    "companionResponse": { "status": 200, "body": {} },
    "envelopeDigest": "sha256:..."
  }
}
```

No caller-supplied profile, time, expiry, scope, coverage, assignment, change-led or expected
digest fields are sent. The handoff is first validated locally as a strict object: legacy status
`200`, companion status `200` or `404`, a `sha256` digest for `200`, and `null` only for `404`.
Before the POST, the client also verifies that the nested provider tenant/run identities — the
legacy body's `tenantId`/`runId` and, when present, the companion assignment's
`assignment.identity.tenantId`/`runId` — match the requested `tenantId`/`runId`; any mismatch
fails closed as `editorial_invalid_input` without forwarding the handoff. The client does not
resolve trusted context or expected digests; Editorial's host resolver must supply those
independently.

Transport follows existing Editorial conventions: async settings lookup, bearer authorization,
JSON accept/content-type headers, `AbortSignal.timeout`, `cache: "no-store"`, and at most one POST
with no retry. Redirects are forbidden with `redirect: "error"` and any redirect/3xx response is
rejected.

The response stream is bounded to a tiny assessment size of `16 KiB`; reading stops and the
stream is cancelled as soon as the bound is exceeded (`editorial_response_too_large`).

A `200` response is accepted only when it has exactly
`schemaVersion`, `tenantId`, `runId`, `decision`, `reason`; schema
`research-assessment-result/1`; matching tenant and run scope; a decision in
`new`, `update_existing`, `skip`, `needs_reporting`, `hold`; and a bounded lowercase machine-code
reason (no prose, paths or provider text). The decision/reason must also be consistent with the
validated handoff outcome:

- missing companion, `needs_research`, and stopped investigations: `hold` only.
- `no_material_change`: `hold`, or `skip` with exactly `no_material_change`.
- `findings`: `hold`, or an actionable disposition/reason from Editorial's actual
  `commission.py`: `new`/`new_topic_uncovered`; `update_existing`/
  `update_existing_missing_facts` or `update_existing_fact_differs`; `skip`/
  `skip_coverage_current`; or `needs_reporting` with a known commission failure reason
  (`ambiguous_target`, `contradictory_coverage`, `contradictory_reporting`,
  `contradictory_requirements`, `cross_tenant_input`, `duplicate_observation_id`,
  `fact_scope_mismatch`, `inconsistent_provenance_root`, `ineligible_source`,
  `insufficient_independent_provenance`, `invalid_authority`, `invalid_fact`, `invalid_identity`,
  `invalid_required_fact_ownership`, `invalid_scope`, `incorrect_authority`,
  `missing_passage_refs`, `missing_provenance_root`, `missing_reporting`,
  `missing_required_facts`, `missing_source_identity`, `missing_topic_identity`,
  `scope_mismatch`, `snapshot_mismatch`, `stale_reporting`, `target_revision_mismatch`,
  `target_topic_mismatch`, `unknown_coverage`, `unknown_target`).

Unknown actionable reasons or mismatched combinations fail closed as `editorial_bad_response`.

Errors are fixed, redacted outcomes with no provider or Editorial body/detail echoed:

| Condition | Code |
|---|---|
| invalid input/handoff | `editorial_invalid_input` |
| no Editorial URL/token | `editorial_not_configured` |
| `401`/`403` | `editorial_auth` |
| `404` | `editorial_not_found` |
| `422` | `editorial_bad_request` |
| `503` | `editorial_unavailable` |
| redirect, malformed/inconsistent `200`, 2xx other than `200` | `editorial_bad_response` |
| response stream larger than 16 KiB | `editorial_response_too_large` |
| other non-2xx | `editorial_failed` |
| timeout/abort | `editorial_timeout` |
| transport failure | `editorial_unreachable` |

## Invocation

```ts
const read = await provider.readCompletedRunForEditorial(expectedAssignment);
if (read.handoff) {
  const assessed = await new HttpEditorialResearchAssessmentClient({
    settings: editorialSettings,
  }).assess({
    tenantId: expectedAssignment.identity.tenantId,
    runId: expectedAssignment.identity.runId,
    handoff: read.handoff,
  });
  if (assessed.state === "assessed") {
    // assessed.assessment.decision / reason only; no generation, approval or delivery action.
  }
}
```

A validated missing-companion read has `companionResponse.status = 404` and
`envelopeDigest = null`; Editorial maps it to the explicit `hold` / `companion_missing` decision.

## Offline proof

`apps/web/tests/editorial-research-assessment-client.test.ts` contains both layers:

- **Standalone tests (always run):** strict request/response validation; provider identity
  preflight (request/legacy/companion nested tenant/run mismatches with zero fetches); full
  decision/reason consistency across findings, no-change, needs-research, stopped and
  missing-companion handoffs, including rejecting unknown actionable reasons; the 16 KiB stream
  bound with overflow cancellation; scope/schema/decision/reason/extra-field drift; fixed
  redaction of HTTP and transport errors; invalid input and unconfigured settings (zero fetches);
  `redirect: "error"`; and one attempt per call. They also assert the client exposes only
  `assess` — no generation, approval or delivery method.
- **Cross-repo tests (opt-in through `EDITORIAL_CHECKOUT`):** unset skips only these tests; an
  invalid path fails them. Each scenario reads the verbatim evidence-provider `0708936` fixtures
  through Platform's real `readCompletedRunForEditorial` (exactly two provider GETs), then sends
  the validated handoff through the existing isolated stdio test bridge
  (`apps/web/tests/helpers/editorial_research_commissioning_harness.py`, now with an isolated
  `research_assessment` operation). The bridge mounts Editorial's real
  `research_assessment_api.create_research_assessment_router` on a real `create_app` app and drives
  it through FastAPI `TestClient` (in-process ASGI, no sockets; sockets are denied in the
  harness). The subprocess receives only `PATH`, `PYTHONPATH=src`,
  `PYTHONDONTWRITEBYTECODE=1`, `PYTHONUTF8=1` (Python may add `LC_CTYPE`); inherited secrets are
  proven absent with a parent sentinel. Temporary Editorial files live in a per-call temp
  directory, never the checkout.

The cross-repo tests assert the exact call order: two authenticated provider GETs, then one
authenticated Editorial POST at `/v1/research-assessments` with bearer token, JSON headers,
`redirect: "error"`, `cache: "no-store"` and no extra body fields. Trusted context — including the
expected companion digest — is supplied to the bridge separately from the request from synthetic
fixture pins, never derived from the handoff or request. Scenarios covered by the real Editorial
route:

- `findings` → `needs_reporting` / `insufficient_independent_provenance`.
- `no_material_change` fresh → `skip` / `no_material_change`; expired trusted clock →
  `hold` / `context_expired`.
- `missing_companion` → `hold` / `companion_missing`; `needs_research` → `hold` /
  `needs_research`.
- wrong-tenant scoped credential (`other-token`) → `403` before the resolver is called while
  request and nested handoff identities still match; Platform returns redacted `editorial_auth`
  without echoing server detail.
- tampered companion with a recomputed self-attested digest → `hold` /
  `envelope_digest_mismatch` because Editorial resolves the expected digest independently from
  the trusted pin; the tampered prose never appears in the response.

### Independent-provenance coverage replay (tests/docs slice)

`findings_independent_provenance.json` is copied byte-identically from
`quality-provider` commit `37fc358` (`fixtures/research-api/findings_independent_provenance.json`,
sha256 `0e5dcefc7e6edf4b2892128a4084904998a0f052b03b69db4d85f44efd4766ab`). The proof pins
its companion digest (`sha256:6aede16e...f9490`) and legacy digest (`sha256:f4123fc2...6c36`)
independently, along with the finding key and statement facts, in test constants — never from
the request or handoff.

One validated Platform two-GET read is performed once and its handoff is reused for **four**
authenticated Editorial POSTs. The requests are byte-for-byte identical (no coverage field);
only the bridge's trusted synthetic coverage changes, and all other trusted context is asserted
identical between the four configurations:

| Trusted synthetic coverage | Editorial decision / reason |
|---|---|
| verified empty snapshot (`complete=true`, no items) | `new` / `new_topic_uncovered` |
| matching coverage item with stale £48 fact value | `update_existing` / `update_existing_fact_differs` |
| matching coverage item with current finding statement | `skip` / `skip_coverage_current` |
| prior coverage keyed by a distinct prior `mkt_find:<24hex>` legacy key carrying the exact current statement | `skip` / `skip_coverage_current` |

The proof verifies exactly two provider GETs and four Editorial POSTs in timeline order (zero
extra research GETs), exact disposition/reason consistency, and that the unresolved outer
waiting-pontoon question remains only in `uncertainty.unresolvedQuestions` — it is absent from
the finding fact statement, the pinned coverage facts and the handoff request. The prior-legacy
row proves refreshed-metadata/prior-key coverage still skips over HTTP without another research
GET. It targets the existing Editorial runtime (stable comparison-key change at `763112d`); no
concurrent Editorial test changes are assumed.

The stdio handoff proof independently derives Editorial's stable comparison key in TypeScript
from the versioned canonical inputs (`editorial-fact/1`; tenant, site, topic identity and exact
UTF-8 finding statement), then asserts `editorial_fact:v1:<sha256>` for
`inputs.required_fact_keys` and `commission_decision.missing_refs`. Separately, it asserts the
original provider `mkt_find` id and legacy finding id remain on `provenance.finding_ids`,
`material.findings[].finding_id`, `material.findings[].legacy_finding_id` and `facts[]`; the
stable key is only the commissioning comparison key.

Run from `apps/web`:

```bash
# Standalone client tests; cross-repo tests skipped when unset.
npx vitest run tests/editorial-research-assessment-client.test.ts
# Full cross-repo proof against a separate Editorial checkout.
EDITORIAL_CHECKOUT=<path-to-editorial-checkout> npx vitest run tests/editorial-research-assessment-client.test.ts
```

## Remaining production boundary

- **No runtime wiring:** no route, job, scheduler, queue, Worker, migration, shared Editorial
  client or content-job edit calls this module. It persists no decision and changes no post state.
- **Editorial resolver and clock remain host responsibilities:** the router is not registered by
  `create_app`; a production host must mount it and provide an authenticated trusted context
  resolver keyed by `(tenantId, runId)` and a server clock. Deciding where trusted expected
  digests, scope, profile, expiry, assignment and coverage live and how they are authenticated is
  still the open integration decision. Platform's client intentionally cannot supply or derive
  them; production callers need a trusted Platform-side record, not the handoff's self-declared
  digest, to pin expected context. The isolated opt-in lookup producer
  (`apps/web/src/lib/editorial-research-assessment-lookup.ts`, see
  `docs/EDITORIAL-RESEARCH-ASSESSMENT-LOOKUP.md`) shapes/validates `research-assessment-lookup/1`
  JSON over injected trusted scoped Platform reads, and the unregistered authenticated handler
  factory (`apps/web/src/lib/editorial-research-assessment-lookup-service.ts`, see
  `docs/EDITORIAL-RESEARCH-ASSESSMENT-LOOKUP-SERVICE.md`) exposes it at
  `POST /v1/research-assessment-lookups` with dedicated injected service auth, but neither is wired
  to production storage, routes or runtime.
- **Proof transport:** the offline proof uses FastAPI `TestClient` over a stdio test bridge, not a
  deployed network service. Live deployment, TLS, token provisioning/rotation, observability and
  failure alerting are not addressed here.
- **Decision scope:** a returned decision is evidence for Editorial's existing commissioning
  policy only. This slice generates nothing, approves nothing, publishes/delivers nothing and
  grants no retry policy; callers must not treat `needs_reporting` or `new`/`update_existing` as
  authorization for generation, approval or delivery.
- **Reason growth:** `hold` reasons are accepted as bounded lowercase machine codes; actionable
  dispositions/reasons are currently pinned to Editorial's `commission.py` combinations above.
  Adding a new actionable reason requires updating this client contract, otherwise it fails closed
  as `editorial_bad_response`.

## Policy gaps observed while proving coverage replay

No production code was changed by this tests/docs slice. The replay exposes these policy/contract
gaps for a future integration decision:

- **Trusted coverage has no freshness metadata.** `CoverageSnapshot`/`CoverageItem` carry only
  canonical ids, revisions, topic identity and structured facts. A stale coverage item is detected
  only when its fact value differs from the finding statement; an old item carrying the same
  value would be treated as current and could skip.
- **Empty verified coverage is trusted as new.** `complete=true` with zero items yields `new`;
  authenticating that an empty snapshot is genuinely complete remains the production resolver's
  responsibility (not implemented here).
- **Update target identity is not returned.** Editorial's decision includes a target id/revision
  internally, but the minimal HTTP response exposes only `decision` and `reason`, so a caller
  cannot bind an update target from this response alone.
- **Two independent roots are URL-root based.** The independent-provenance fixture passes the
  existing policy because its two sources have distinct URLs/publishers; the policy itself does
  not independently authenticate publisher identity beyond the trusted pair.
- **Prior legacy equivalence trusts coverage content.** Editorial may reuse a unique unqualified,
  unscoped prior `mkt_find:<24hex>` assertion with the exact statement from the validated
  coverage target, skipping even when provider metadata/finding id changed. The trusted resolver
  must authenticate that stored coverage; revision/target binding still is not returned over the
  minimal HTTP boundary.
