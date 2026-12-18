# Platform → Editorial research assessment lookup producer (isolated, opt-in)

This slice adds a narrow Platform-side producer for Editorial's trusted context lookup contract
`research-assessment-lookup/1` (`quality-editorial-integration/docs/RESEARCH-ASSESSMENT-WIRE.md`,
`create_platform_context_resolver`). It is an isolated module
(`apps/web/src/lib/editorial-research-assessment-lookup.ts`) with no route, job, scheduler, queue,
Worker, migration, credential or external call. It persists nothing and does not change the
assessment request/response wire. The unregistered authenticated service handler factory that
exposes this producer at `POST /v1/research-assessment-lookups` is documented separately in
`docs/EDITORIAL-RESEARCH-ASSESSMENT-LOOKUP-SERVICE.md`.

## Contract

`createPlatformResearchAssessmentLookup(reads)` returns an async function
`(tenantId, runId) => Promise<ResearchAssessmentLookupResponse | null>`:

- `null` means no eligible immutable assignment for that authenticated tenant/run (Editorial maps
  it to `404`).
- Otherwise the result is one strict `research-assessment-lookup/1` object with `tenantId`,
  `runId`, `siteId`, the current confirmed `profile` (`id`, `revision`, `sha256:` hash) and exactly
  one `eligible: true` assignment carrying the immutable assignment question/purpose/change-led
  intent/topic/context expiry/target/manifest id, the stored companion status/digest, and the
  optional validated coverage snapshot. The emitted wire is also pinned by the exported
  `researchAssessmentLookupResponseSchema` and `parseResearchAssessmentLookupResponse` validator
  used by the lookup service handler.
- Any malformed read, unconfirmed profile, drift, ambiguity, key/scope mismatch or reader outage
  rejects with one generic `ResearchAssessmentLookupUnavailable` error (Editorial maps an outage
  to `503` without detail). Output is strict JSON-serializable data with no extra fields.

The producer does not accept an assessment POST, handoff, coverage flag, profile pin, clock, digest
or any other self-attested request value. It never reads or mutates the `POST /v1/research-assessments`
body and never performs a research/provider call.

## Injection boundary

The host injects four trusted, tenant-scoped Platform reads; each is called only with scope derived
from the authenticated `(tenantId, runId)` request and the selected immutable assignment:

| Injected read | Scope arguments | Required data |
|---|---|---|
| `readAssignments` | `{ tenantId, runId }` | Immutable assignment records for that run (zero, one or more with `eligible`; `siteId`, `assignmentId`, `purpose`, `question`, `changeLed`, `topicIdentity`, `contextExpiry`, pinned `profileId`/`profileRevision`/`profileHash`, optional `target`/`manifestId`). |
| `readConfirmedProfile` | `{ tenantId, siteId }` | Current **confirmed** profile (`confirmed: true`, identifier `id`, positive `revision`, `sha256:` `hash`) for that tenant/site. |
| `readProviderReadReceipt` | `{ tenantId, siteId, runId }` | Immutable stored validated provider read receipt: `assignmentId`, exact `question`, `profileRevision`/`profileHash`, and companion status/digest (`present` + sha256 digest or `missing` + `null`). |
| `readCoverage` | `{ tenantId, siteId, topicIdentity }` | Stored coverage snapshot (`snapshotId`, `revision`, explicit stored wrapper `topicIdentity`, scope-bound tenant/site, `complete`, aware `observedAt`/`expiresAt` with `observedAt < expiresAt`, items/facts) or `null`. |

These readers are deliberately injected rather than queried by this module. No production storage
readers are added here, no schema migration is introduced, and no existing table is changed; a
future host integration must implement the four reads over trusted Platform storage and provide the
authenticated `(tenantId, runId)` boundary. The producer itself has no credentials and makes no
network call.

## Fail-closed validation

- **Ambiguity / selection:** more than one `eligible: true` assignment rejects; zero eligible
  returns `null`. It never chooses the latest or first assignment, and an ineligible record beside
  one eligible record is ignored for selection.
- **Identity drift:** every assignment, profile, receipt and coverage record must match the
  requested tenant/run and the single selected site; any mismatch rejects.
- **Profile drift:** the current confirmed profile must be `confirmed: true` and its `id`,
  `revision`/`hash` must equal the immutable assignment pins (`profileId`/`profileRevision`/
  `profileHash`) and the stored provider receipt pins. A replacement profile with the same
  revision/hash but a different `id`, a missing assignment pin, a draft/unconfirmed profile or
  changed revision/hash rejects.
- **Question / companion drift:** the stored receipt must name the same `assignmentId` and exact
  assignment question, and its companion must be structurally valid (`present` with a sha256 digest
  or `missing` with `null`). Malformed combinations reject.
- **Coverage / target drift:** the stored coverage wrapper must carry a required explicit
  `topicIdentity` pin that exactly matches the requested assignment topic before the wrapper is
  stripped back to Editorial's wire shape (never inferred from items, and missing pins reject).
  This prevents a complete empty snapshot for another topic on the same site from authorizing
  `new`. Coverage scope must also match tenant/site, timestamps must be aware with
  `observedAt < expiresAt`, and an optional assignment target must name exactly one matching
  coverage item with the same topic identity and revision. Coverage freshness itself remains
  Editorial's trusted-clock responsibility: the producer emits the validated snapshot timestamps
  unchanged, and Editorial's resolver neutralizes stale/future coverage to absent coverage before
  policy evaluation (fail-closed `needs_reporting` / `unknown_coverage`).
- **Generic errors:** reader exceptions and malformed records are wrapped in
  `ResearchAssessmentLookupUnavailable` with a fixed message; no lookup value, provider prose or
  secret is echoed.

## Offline proof

`apps/web/tests/editorial-research-assessment-lookup.test.ts` contains both layers:

- **Standalone tests (always run):** exact strict `research-assessment-lookup/1` output shape and
  scoped read arguments; no-eligible `null` with no further reads; selection of one eligible
  assignment beside ineligible records; ambiguity rejection with no profile/coverage/receipt read;
  missing-companion and target-pin mapping; and parameterized fail-closed drift for tenant/site,
  unconfirmed profile, profile identity drift with identical revision/hash, profile
  revision/hash, receipt assignment/question/profile/companion, same-site empty snapshot for a
  wrong topic, missing `profileId`/coverage `topicIdentity` pins, reversed/invalid coverage
  windows, target revision/coverage drift, invalid arguments and reader outages. The emitted
  lookup keeps Editorial's stable `research-assessment-lookup/1` wire and strips the stored
  wrapper `topicIdentity` pin. It also pins the independent-provenance fixture hash and source constants.
- **Cross-repo tests (opt-in through `EDITORIAL_CHECKOUT`):** one validated Platform two-GET
  provider read produces the handoff; the TS producer is wrapped by the unregistered authenticated
  `POST /v1/research-assessment-lookups` service handler, and its strict response JSON is then
  passed as the harness `lookup` input to Editorial's real `create_platform_context_resolver`,
  which is mounted on the real authenticated `POST /v1/research-assessments` router through the
  existing stdio test bridge (`FastAPI TestClient`, sockets denied, minimal subprocess
  environment). With the same producer JSON and identical assessment POST bodies:
  - fresh coverage (`FRESH_NOW` inside the snapshot window) → `skip` / `skip_coverage_current`;
  - expired coverage (`EXPIRED_NOW` at the exclusive expiry boundary) → `needs_reporting` /
    `unknown_coverage`.

  Ambiguity and tenant drift reject in the producer and service handler; defense-in-depth bridge
  POSTs deliberately bypass the handler with an ambiguous lookup JSON or a mismatched lookup
  `tenantId` and return generic `503` from Editorial's real resolver. Profile drift rejects in the
  producer (the resolver trusts lookup context). All
  cases keep exactly the one provider two-GET read and add no research GET; the request wire remains
  the strict four-field `research-assessment/1` body. Editorial's resolver/clock race work remains
  owned by Editorial's separate resolver slice and is not modified here.

Run from `apps/web`:

```bash
# Standalone producer tests; cross-repo tests skipped when unset.
env -u EDITORIAL_CHECKOUT npx vitest run tests/editorial-research-assessment-lookup.test.ts
# Focused cross-repo proof against a separate Editorial checkout.
EDITORIAL_CHECKOUT=<path-to-editorial-checkout> npx vitest run tests/editorial-research-assessment-lookup.test.ts
# Always-on handler proof (denied/malformed/oversized/foreign/ambiguous/no-log).
npx vitest run tests/editorial-research-assessment-lookup-service.test.ts
```

## Remaining production boundary

- **No production wiring or storage readers:** the module is not imported by any route, job or
  Worker. The four injected reads are synthetic in tests; connecting them to Platform's real
  owner-profile/assignment/coverage/receipt records and hosting the lookup for Editorial are
  separate decisions. The handler factory in
  `docs/EDITORIAL-RESEARCH-ASSESSMENT-LOOKUP-SERVICE.md` is also unregistered and receives its
  dedicated service token by injection. `docs/EDITORIAL-RESEARCH-ASSESSMENT-PRODUCTION-READERS.md`
  records what each real reader must supply from existing storage only: the confirmed profile can
  use `business_profiles` plus the existing declaration hash, while assignment, provider receipt
  and coverage records have required fields with no existing Platform storage source yet and must
  fail closed until an existing authoritative source is supplied; no new schema is added.
- **Editorial owns trusted time:** the producer deliberately has no clock. Editorial's injected
  server clock validates coverage freshness both at resolver entry and at the assessment endpoint.
- **No policy or persistence change:** the producer only shapes and validates trusted lookup
  context; it does not assess, approve, generate, publish, persist or start research.
