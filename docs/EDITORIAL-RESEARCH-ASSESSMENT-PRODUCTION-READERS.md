# Trusted production readers for research-assessment lookup and execution

**Status: requirements documentation only. No production reader is implemented here, no schema
migration or column is added, and no runtime code imports any reader.**

This note records what a production host must supply for the four injected Platform-side lookup
reads in `apps/web/src/lib/editorial-research-assessment-lookup.ts`
(`docs/EDITORIAL-RESEARCH-ASSESSMENT-LOOKUP.md`) and the two injected executor reads in
`apps/web/src/lib/content-job-research-assessment-executor.ts`
(`docs/CONTENT-JOB-RESEARCH-ASSESSMENT-EXECUTOR.md`). They must be built from **existing trusted
storage only**; this slice deliberately adds no new table, column or migration. Where existing
storage does not hold a required immutable fact, the reader must fail closed (no record / throw)
rather than invent, derive or take it from the request. Activation remains blocked until every
required read has an existing authoritative source.

## Existing storage that may be used

The full real migration sequence currently has these relevant platform-owned D1 records:

- `content_jobs` and `content_job_runs` (including the existing frozen `definition_json`,
  `provider_manifest_*`, `submission_*`, `editorial_evidence_json` and the 0062 immutable
  `research_assessment_intent_json`, write-once `research_assessment_dispatch_json` and
  write-once `research_assessment_result_json`). Intent JSON contains only the immutable owner,
  job, definition revision, site, provider assignment pins (`assignmentId`, `tenantId`, `siteId`,
  `runId`, `profileId`, `profileRevision`, `profileHash`, `topicIdentity`) and the canonical
  `assignmentDigest`.
- `business_profiles` (owner-confirmed profile row as the owner said it) with `id`,
  `customer_id`, `site_id`, `status` (`draft`/`ready`), `revision`, `updated_at` and the declared
  values in `name`, `language`, `audience`, `market`, `brand_voice`, `services_json`,
  `topics_json`, `goals_json`, `competitors_json`, `facts_json` and `brief`. Existing
  `declarationValues(profile)` (`apps/web/src/lib/owner-knowledge.ts`) and
  `declarationHash(values)` (`apps/web/src/lib/owner-context.ts`) are the platform's canonical
  declaration projection/hash used for evidence composition.
- `content_job_runs.definition_json` (frozen job definition at the execution revision) and
  existing `bindings`/`sites`/`site_connections` mappings.
- `market_research` (one weekly row per customer with `evidence_run_id`, `status`, `reason`,
  `profile_revision`, `scope_source`).

The following are **not** valid immutable sources for these reads:

- `integration_cache`: a minute-scale, path-keyed cache whose migration explicitly says deleting
  a row loses nothing.
- `runs` / `run_artifacts`: the observational external-collector ledger, not a tenant-scoped
  immutable assessment record.
- provider/Editorial handoff bodies, assessment POST bodies, queue messages, `research_assessment_result_json`
  (decision/reason only), or live provider GETs performed during lookup.

There is currently no Platform table or column storing a complete immutable assignment record,
an immutable validated provider read receipt, or a stored coverage snapshot.

## Reader-by-reader requirements

### 1. `readConfirmedProfile({ tenantId, siteId })`

**Can be supplied from existing D1 storage.**

- Read `business_profiles` for exactly `customer_id = tenantId` and `site_id = siteId`; do not use
  the "latest profile" helper or a draft with no site.
- Require exactly one matching row. Zero or multiple rows return `null` (or reject) so the
  producer fails closed; never choose the first/latest.
- Return `{ tenantId, siteId, id, revision, hash, confirmed }` where `id` is the row id,
  `revision` is the positive `business_profiles.revision`, `confirmed` is true only when
  `status === 'ready'` (the owner-confirmed state), and `hash` is computed from the existing
  declaration map using `declarationHash(declarationValues(profile) ?? {})` (or the same
  canonical declaration projection the provider assignment pinned). No new hash column is
  added.
- The producer additionally requires the exact `id`/`revision`/`hash` to equal the immutable
  assignment and provider receipt pins; a draft, replacement profile or changed declaration
  fails closed there. If the computed hash cannot match the provider assignment pin for a
  tenant, the lookup is unavailable rather than returning an unconfirmed profile.

### 2. `readAssignments({ tenantId, runId })` and executor `readAssignmentMapping(scope)`

**Existing D1 provides identity/pins only; the complete immutable assignment record must come
from an existing authoritative assignment source.**

Available from existing storage for cross-checking:

- From the immutable `research_assessment_intent_json` on `content_job_runs` matched by
  `providerAssignment.tenantId = tenantId` and `providerAssignment.runId = runId`: `ownerId`,
  `jobId`, `definitionRevision`, `siteId`, `assignmentId`, `profileId`, `profileRevision`,
  `profileHash`, `topicIdentity` and `assignmentDigest`.
- From the joined `content_jobs`/frozen `definition_json`: the exact job/owner/revision/site
  binding and frozen job fields (`contentKind`, `instruction`, `subject`, `destinationRef`,
  `target`, `delivery`, `locales`, `schedule`).

Lookup `readAssignments` must return the immutable assignment records for that exact tenant/run
with `tenantId`, `siteId`, `runId`, `assignmentId`, `eligible`, `purpose`, `question`,
`changeLed`, `topicIdentity`, `contextExpiry`, `profileId`, `profileRevision`, `profileHash` and
optional `target`/`manifestId` (or `null` when none; return all matching records so the producer
can reject ambiguous eligible records). The executor `readAssignmentMapping` must return the full
expected `market-intelligence/1` assignment (identity, exact question, provider purpose, profile
revision/hash, scope, query constraints, time) whose canonical digest equals the durable intent
pin.

Existing D1 does **not** persist `eligible`, the Editorial/assignment `purpose`, exact
`question`, `changeLed`, `contextExpiry`, assignment `target`/`manifestId`, or the full expected
assignment body. Do not fabricate these from `content_jobs.instruction`, `content_kind`,
timestamps, profile text, `research_assessment_result_json`, `provider_manifest_id` (an evidence
manifest field, not an assignment manifest), `integration_cache`, or the assessment request.
Until an existing authoritative assignment store supplies the complete immutable record for the
exact scope, these readers must return `null`/empty or throw so admission/executor/lookup fail
closed. The reader must match provider runId only after tenant scoping, must not limit to latest
or first, and must never mix rows across tenants/jobs/revisions/sites.

### 3. `readProviderReadReceipt({ tenantId, siteId, runId })` (lookup and executor)

**No existing storage currently supplies the required receipt.**

Required immutable fields are `tenantId`, `siteId`, `runId`, `assignmentId`, exact `question`,
`profileRevision`, `profileHash`, and companion `{ status: 'present', digest }` or
`{ status: 'missing', digest: null }`. Existing intent JSON supplies only the pins
(`assignmentId`, profile revision/hash, run id/site); `content_job_runs` result JSON holds only
the bounded Editorial decision/reason, evidence/submission fields are unrelated, and
`market_research` holds only weekly run metadata. No existing table/column stores the exact
validated question or companion status/digest.

A production reader must therefore be supplied by an existing authoritative immutable receipt
source for the exact tenant/site/run; otherwise it must return `null` or throw (the lookup
producer fails closed, and the executor must self-interrupt after begin rather than POST to
Editorial). Never call the provider live from lookup, reconstruct a receipt from the handoff
POST/response, synthesize it from assessment result JSON or rely on `integration_cache`.

### 4. `readCoverage({ tenantId, siteId, topicIdentity })`

**No existing storage currently supplies a coverage snapshot.**

A stored snapshot must carry `tenantId`, `siteId`, explicit wrapper `topicIdentity`, `snapshotId`,
`revision`, `complete`, aware `observedAt`/`expiresAt` with `observedAt < expiresAt`, and
`items` with `canonicalId`, `revision`, `topicIdentity`, facts (`key`, `value`, optional
`scope`/`qualification`), and optional `aliases`/`locales`/`adapters`. `market_research` holds
only the weekly run row; `content_job_runs` holds no snapshot items/facts/window; `items`/
`runs`/`run_artifacts` are product/collector observations and `integration_cache` is not an
immutable record.

With existing storage only, the honest reader result is `null` (no stored coverage), which the
producer emits as absent coverage and Editorial evaluates fail-closed (`unknown_coverage`), or a
read failure/unavailable outcome. Do not infer coverage from reports, findings, profiles or
provider prose, and do not add a coverage table/column in this slice.

## Shared obligations

- Every reader is tenant-scoped and called only with scope derived from the authenticated
  tenant/run request (lookup) or durable pinned scope (executor). Reject `"all"`, empty/malformed
  identifiers and any tenant/site/run/assignment/profile/topic mismatch in the scope and the
  returned record.
- No latest/first fallback, no default tenant/site/profile substitution and no ambiguity pick.
  Zero records return the contract's empty/null result; a non-empty ambiguous result must be
  returned intact so the producer/executor rejects it.
- Read-only and deterministic over existing storage: no writes, no new migration/table/column, no
  live provider/Editorial call, no credentials in output or logs, and no rejection reason, record
  body, queue error or secret exposed to callers.
- A reader that cannot satisfy a required field from existing storage must fail closed and keep
  activation blocked; returning invented or self-attested values is worse than unavailable.
- The lookup producer still owns strict revalidation and the Editorial resolver still owns
  trusted-clock freshness; readers must not re-implement policy or mutate the returned pins.
