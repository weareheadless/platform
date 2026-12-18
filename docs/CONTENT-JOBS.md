# Content jobs — implemented slice

Status: vertical slice implemented and tested locally. Nothing is deployed, no cron trigger is
configured, no paid model or research call is made, and no publication or delivery is activated.

This is the first slice of the platform content-jobs layer: a durable job definition, one
claimable occurrence, one resumable executor, a destination adapter seam with explicit
capabilities, a bounded due sweep, the Jobs screens, and one typed assistant operation. The real
Wix/EmDash destination is **not wired**. The evidence provider and Editorial now have real HTTP
clients over their deployed contracts (`apps/web/src/lib/evidence-client.ts`,
`apps/web/src/lib/editorial-client.ts`); the destination seam remains the one injected double.

## What exists

| Piece | Where | State |
|---|---|---|
| Job + execution tables | `migrations/0030_content_jobs.sql` | implemented, applied by tests |
| Job create/validate, claim, due sweep, executor | `apps/web/src/lib/content-jobs.ts` | implemented |
| Five-field cron + IANA timezone calculation | `apps/web/src/lib/content-job-schedule.ts` | implemented |
| Destination capability seam and tenant mapping check | `apps/web/src/lib/content-destinations.ts` | seam implemented; no production adapter |
| Site/project/Editorial tenant mapping | `apps/web/src/lib/content-job-mapping.ts` | implemented |
| Owner record projection for the writers | `apps/web/src/lib/content-job-context.ts` | implemented |
| Evidence provider client (two calls) | `apps/web/src/lib/evidence-client.ts` | implemented against the deployed contract |
| Editorial client (submit + observe) | `apps/web/src/lib/editorial-client.ts` | implemented against the deployed contract |
| Mapping columns | `migrations/0031_content_job_mappings.sql` | additive, nullable |
| Editorial evidence counts on runs | `migrations/0061_content_job_editorial_evidence.sql` | additive nullable `editorial_evidence_json` |
| Research-assessment intent/dispatch/result on runs | `migrations/0062_content_job_research_assessment.sql` | additive nullable JSON columns + immutable/write-once triggers; module not wired |
| Assistant routing rule and `content_job_create` tool | `apps/web/src/lib/content-job-routing.ts`, `webmaster.ts` | implemented |
| Jobs list and detail | `apps/web/src/app/c/[customerId]/jobs/` | implemented |
| Run now, pause/resume, approve, reconcile delivery | `apps/web/src/app/c/[customerId]/jobs/actions.ts` | implemented |
| Queue discriminator and `scheduled()` handler | `apps/web/worker.mjs`, `site-jobs.ts` | handler present; **no cron trigger configured** |
| Test doubles (CMS + needs-setup), fake provider/Editorial | `apps/web/tests/fixtures/content-jobs-fakes.ts` | test-only |
| Local HTTP stub for the real clients | `apps/web/tests/fixtures/http-stub.ts` | test-only |

### Invariants the schema and code enforce

- `UNIQUE (job_id, definition_revision, occurrence_key)` on `content_job_runs`: one occurrence of
  one definition revision is claimed once. A duplicate manual submission with the same request id,
  or a duplicated due message, finds the existing row.
- Every execution stores a frozen `definition_json`; a later schedule edit cannot rewrite an
  already-started execution. `revision` fences an unstarted message from an older schedule.
- The generation key is derived from `(job, definition revision, occurrence)` and persisted before
  Editorial is called. A lost submit response is reconciled by that same key.
- The provider manifest id/hash/item count/gaps are persisted before submission. No empty evidence
  set is sent to Editorial: an empty manifest is a visible hold, while gaps with passages proceed.
- The site/project/Editorial-tenant mapping is resolved before any provider or Editorial call. A
  missing mapping is a coded hold, never a default and never the customer id.
- Delivery requires `delivery = 'publish'`, a verified assessment, an approval hash equal to the
  artifact hash, and an adapter that supports publish + read-back. Held or unassessed artifacts
  never reach `adapter.write`.
- The delivery operation key is persisted before the write; a repeat uses the same key. A base
  revision mismatch is a coded hold and the destination is not overwritten.
- Stage updates are fenced by `lease_owner`; an expired lease is recovered with a bounded scan.
- A recurring job with an open blocking hold records a held occurrence (`blocked_by_open_hold`)
  instead of paying for the same blocker again; an explicit Run now re-checks it.
- The queue message is discriminated (`kind: "content-job"`, `version: 1`). Unknown messages are
  logged and acked, never passed to `runSiteJob`.
- Content jobs have no synchronous fallback: with no queue, a claimed execution becomes a visible
  `queue_unavailable` hold.

## Verified capability inventory (read from the code, not assumed)

### Wix — **Wix Headless only, never Wix Editor**

`apps/web/src/lib/connectors/wix-headless.ts` and `site-connector.ts`:

- Credential: the project's headless OAuth client (`client_credentials`), stored per site
  connection, sealed. Tokens are minted on demand.
- Pages: **read** from the site's sitemap. Page text/layout is **deploy-only**; `WIX_CAPABILITIES`
  says `pageCopy: "deploy"`, `publish: "release"`. There is no API call here that edits page copy.
- CMS (`wix-data/v2`): list collections, query items, get one, create, update, publish and
  unpublish an item. Per-item SEO exists; static page SEO does not. A CMS write is live as soon as
  the site reads it; some collections keep drafts.
- Blog (`blog/v3`): **read-only** list. No create/update.
- Media: list only.
- No collection/template creation, no code routes, no schema editing, no site build.
- Therefore a future Wix Headless delivery adapter can support CMS create/update/publish/read-back
  and item SEO. It cannot claim page-text delivery, template creation, or a rendered-page receipt.

### EmDash (the sites this platform provisions)

`site-connector.ts`:

- Read/write page content through the site's own MCP tools (`content_*`), with provider snapshots
  (`snapshot: "provider"`), API publish (`publish: "api"`) and HTTP verification.
- Collections include pages, products, posts, faqs, testimonials; item and page SEO are writable.
- Tools are the site's own list, filtered by `WEBMASTER_TOOLS`; no delivery adapter is implemented
  against it in this slice.
- Route/template binding (`site -> collection/schema -> entry -> template -> route -> URL`) is not
  discovered by this slice; a rendered-page delivery claim is therefore unproven.

### Editorial

- The real client is `apps/web/src/lib/editorial-client.ts`; `FakeEditorial` is still used by the
  invariant tests. `submit` posts one `Brief` to `POST /v1/generations` with
  `idempotency_key = generationKey`; `observe` reads `GET /v1/generations/{postId}` and, when the
  artifact's typed `document` is `{}`, one `GET /v1/posts/{postId}/artifact/{locale}` per output
  locale.
- A typed refusal on the generation envelope (`envelope.refusal`, for example
  `decision:"refuse"`, `reason:"evidence_unavailable"`, `retryable:false`) is authoritative and is
  honoured before any raw `/posts` or `/posts/.../artifact/...` lookup. A stale raw post can still
  show `ready`/`published` and `verified`; the envelope refusal wins even for published history or
  contradictory `verified` artifact statuses. Clean producer results omit the `refusal` field
  entirely; only an absent field keeps the legacy best-effort `GET /v1/posts/{postId}` fallback.
  Any present value that is not a well-formed refusal (`null`, `{}`, arrays, scalars, blank or
  malformed fields) also fails closed, even beside positive supported counts and verified
  statuses. The run becomes a terminal hold (`evidence_unavailable` when that bounded reason is
  named, otherwise `editorial_held`; assessment `held`), never retries, cannot be approved, and
  never reaches delivery or a second publish. Its readable draft is kept in the run's stored
  outputs so Jobs detail still shows the draft and earlier history remains readable. Owner-facing
  copy is bounded and local; arbitrary producer refusal rationale and `error` prose are never
  displayed.
- Editorial evidence counts are persisted alongside the assessment (migration
  `0061_content_job_editorial_evidence.sql`, a nullable additive `editorial_evidence_json` column
  that upgrades existing rows without rewriting them).
  The stored summary holds only safe non-negative integer aggregate counts, requested normalized
  locale counts in requested order, and one bounded block reason. The write boundary filters the
  summary against the frozen run definition's requested locale allowlist, so foreign locale keys
  cannot be persisted even from a typed double or tampered client summary; HTTP and presentation
  filtering are not the only defence. Explicit zeros are preserved, missing/malformed counts remain
  absent (shown as `unknown`), foreign locale keys and producer strings/quotes/credentials are
  dropped, and pre-Q1e rows with no stored JSON remain readable as "Evidence counts not recorded."
  rather than inferred zeros or a pass. Jobs detail renders the aggregate and per-locale counts
  plus the bounded blocked-assessment copy.
- The client has no `publish` and no `approve` method. A content job's approval is the platform's
  own record, bound to the artifact hash the service returned.
- `assessment` is derived, never inferred from a successful call: every artifact
  `status:"verified"`, `outcome:"completed"`, explicit `evidence.status:"supported"`, a positive
  supported count, and explicit zero unassessed/unsupported counts (all safe non-negative
  integers) is `verified`; partial, missing/malformed/contradictory counts, gaps, or an
  incomplete outcome is `unassessed`; a held artifact, held outcome or `refusal.decision:"refuse"`
  is `held`. Missing counts stay unknown, never fabricated as zero.
- Observation checks identity before accepting text: the envelope `requestId` must be the
  observed post, its `tenant` must match the pinned submission tenant (never a changed live
  mapping), and languages use the exact normalized requested set (no missing-locale default,
  duplicate, extra, or malformed entry). An incomplete locale set stays a readable draft but
  cannot verify. A per-locale fallback read must carry the same `post_id` and `locale`, and an
  explicit `content_hash` matching the envelope hash when one was supplied.
- A verified assessment also requires the raw envelope evidence's per-locale breakdown to match
  the requested wire locales: each locale `supported` with a positive safe count and zero gaps,
  and its sums agreeing with the aggregate counts. A clean aggregate with a missing, swapped,
  unsupported, or mis-keyed locale breakdown downgrades to `unassessed`; held stays held.
- Observation binds the pinned `contentKind` from the frozen run definition to the decided
  `DELIVERABLE` mapping: every envelope artifact, every per-locale fallback read, and each populated
  typed document must declare that same deliverable kind (and the document's schemaVersion, kind
  and locale identity must agree with the artifact). Wrong, missing or untyped deliverables are
  refused with `editorial_bad_response` before any text is stored as outputs. Content jobs never
  request `deliverable: "translation"`, so any `translation` wrapper is unsolicited and refused
  regardless of its targetKind or inner document payload.
- Approval re-observes the current artifact through `EditorialClient.observe` before its atomic
  CAS: the request is pinned to the frozen run's `submissionTenant`, `editorialPostId`,
  `definition.contentKind` and `definition.locales`, and any missing/changed identity pin fails
  closed before the external call. The current answer must be `assessment:"verified"` with no
  refusal, the same artifact hash as the stored draft, and exact persisted outputs (locale, title,
  body, hash, typed `fields` slots/values, and article metadata `slug`, `excerpt`, SEO pair and
  featured image). Stale/unassessed/held/refused answers, changed
  hash/outputs including same-hash typed-field or metadata changes, pending observations, outages and
  malformed responses never record approval or enter delivery. The owner sees bounded local copy
  and reason codes only, never producer rationale or raw client detail. The stored draft outputs,
  hash, evidence counts and pins are preserved.
- Approval is an atomic guarded UPDATE after that await: it requires the stored
  `assessment = "verified"` together with the existing artifact hash, post/tenant/digest pins,
  generation key, frozen definition and stored locale outputs matching the row that was
  re-observed. A downgrade between read and write returns `artifact_unassessed`; a concurrent
  draft/pin change returns `artifact_changed` and never records an approval or enters delivery.
  Its failure path is guarded by the same pins plus the observed approval hash/actor, so a late
  approval failure cannot overwrite a newer approval's record or hold.
- A fresh destination write also re-observes the pinned current artifact, after receipt handling
  and ambiguous-write `externalEntryId` readback reconciliation and before the operation key is
  persisted or `adapter.write` is called. The run-start clock is refreshed through the injected
  `ContentJobDeps.now` clock after that await; production wiring uses `Date.now` and tests inject
  a deterministic clock. One lease/owner/stage/approval/pin/hash/output/definition fence guards
  the write together with an unchanged delivery operation key and an empty receipt and external
  entry. An elapsed lease or lost owner returns `lease_lost`; a concurrent receipt, external
  entry, operation-key change or stage advance is preserved as reconciliation progress and never
  overwritten as `artifact_changed`; only unrelated artifact drift holds `artifact_changed`,
  without writing. After a successful fence the local run row is used directly, so there is no
  extra awaited SELECT between the fence and the destination write. A failed re-observation holds
  with a bounded reason and persists no delivery operation key, no write and no automatic retry.
  A run with a stored receipt or an external entry already written is still reconciled/read back
  without requiring current Editorial evidence, so delivery history stays readable when evidence
  later disappears. The re-observation is a point-in-time read: the platform fences its own run
  row, but it cannot lock Editorial's retained evidence across the final check and the external
  destination write.
- Locales are lowercased on the wire (`en-US` → `en-us`, `es-419` → `es-419`) and mapped back on
  read. One generation key is one submit: `409` is `generation_key_conflict` and is never retried
  under a new key.

**Honest gaps in the deployed service, not papered over here:**

- `Brief.deliverable` has no `collection_entry` literal. The client sends
  `format:"page_update", deliverable:"collection_entry"` as decided, and the deployed service
  answers `422` (`editorial_invalid_brief`) until its branch ships the document schema. The
  collection_entry run therefore ends `failed` today; it cannot be claimed to produce an entry.
- `Policy.approval` accepts `none|auto|owner`; the decision's `platform` value is sent as decided,
  so a real call answers `422` until Editorial adds it. With `publish:false` the field is inert
  either way; the platform's approval authority is unaffected.
- `Target.mode` accepts `new|update|auto`, so a create is sent as `new` (the decision's word
  `create` is the same fact, spelled as the service spells it).
- `format:"social"` requires `social.copy_by_locale` for every locale, which a content job does
  not supply. The client sends the decided shape; the service answers `422`, never a guessed
  caption.
- Locales are validated by `^[a-z]{2}(-[a-z]{2})?$`, so a three-digit region (`es-419`) or a
  script subtag (`zh-Hant`) is a `422` even after lowercasing. The mapping is still correct; the
  service's validator is narrower than BCP 47.
- Failures and holds are prose in `post.error`; only the `evidence_*` prefix and `refusal`
  (on the envelope when present, otherwise legacy post read) are typed. Envelope refusals use
  bounded local copy; legacy prose stays on its existing fallback path.

### Evidence provider

- The real client is `apps/web/src/lib/evidence-client.ts`; `FakeProvider` is still used by the
  invariant tests. `compose` performs the two deployed calls: `POST /v1/manifests` (answers only
  `{id, hash}`) and `GET /v1/manifests/{hash}?tenantId=`.
- `itemCount` is derived from `passages.length`; there is no count in either response. `gaps` and
  `expiresAt` are carried from the document. A manifest with zero passages is an
  `evidence_empty` hold, not a crash. A manifest with passages and gaps proceeds; its gaps are
  stored on the run (`provider_gaps_json`) and reported on the artifact.
- Scope is `market` from the confirmed owner record, `city:null` (the record has no city),
  `topics` from the owner's topics plus the job subject (max 20), `languages` lowercased and
  capped at the provider's four, and `window:null`. A job with more than four locales records a
  visible `locale_limit` gap rather than dropping the rest in silence.
- `tenantId` is the platform customer id, `siteId`/`projectId` are the issued `crawlseo_site` and
  `crawlseo_project` mappings. `expected` is deliberately **not** sent: the provider's
  profile/knowledge revisions are not the platform's content revision.
- No research is started. A job that needs fresh evidence can only carry the provider's
  `research_unavailable` gap.

**Honest gap:** `purpose` has no `collection_entry` value in the deployed provider. The client
sends it, and a real provider answers `400` (`provider_bad_request`) naming `purpose` until its
branch adds the kind.

### Mapping

- A job resolves `editorialTenant`, `siteId` and `projectId` before any external call
  (`content-job-mapping.ts`), in this order: the site connection's own `editorial_tenant` (new,
  nullable, per-site), else the customer-level `editorial_tenant` binding the other app issued.
  `siteId`/`projectId` come from the existing `crawlseo_site`/`crawlseo_project` bindings.
- A missing Editorial tenant holds with `editorial_tenant_unmapped`; a missing or ambiguous
  site/project mapping holds with `destination_not_mapped`. Neither is ever filled with the
  customer id or another value's id. Both holds happen before any provider or Editorial request.

### Credentials

One Editorial credential for the app (`read,write`, tenant named in the brief) and one provider
credential for every tenant. They are Worker settings, read when a call is made:

- `EDITORIAL_URL`, `EDITORIAL_TOKEN`
- `EVIDENCE_PROVIDER_URL`, `EVIDENCE_PROVIDER_TOKEN`

With either pair unset, `defaultContentJobDeps` returns a coded hold
(`editorial_not_configured` / `evidence_provider_not_configured`) and makes no request. There is
no per-tenant token and no per-tenant enable flag.

### Destination adapters

- `DestinationAdapter` declares `draft`, `update`, `publish`, `readback`, `revalidate`, `rollback`
  and is expected to reject an unsupported schema and a stale base revision.
- The real adapter is `apps/web/src/lib/wix-content-destination.ts` (`wix-headless-cms`), with its
  HTTP calls in `apps/web/src/lib/wix-data-client.ts`. It reads the collection's schema, refuses a
  required slot a text entry cannot fill, writes Draft Items / legacy-publish / plain collections,
  and treats a changed `_updatedDate` as a conflict. `defaultContentJobDeps` registers it; a
  destination that is not a connected Wix project still holds at `destination_setup_required`.
- `CmsDestination` and `UnsupportedDestination` remain as test doubles. Their tests use a local
  127.0.0.1 CMS stub; no request leaves the machine.

## What is deliberately not done

- No real Wix, EmDash, Editorial, evidence-provider or model call is made by the tests: the
  client tests use a local 127.0.0.1 stub that answers recorded bodies. No live service is
  contacted, and no production write or publish exists.
- The per-destination `draftsCollection`/`visibilitySlot` mapping is carried on `ContentTarget`
  (inside the existing `target_json` column, so no migration), through `normalizeTarget`, the
  frozen definition and `targetOf`, and reaches the adapter's `DestinationTarget`. Issuing the
  values is an external setup step. A collection's Draft Items pair is read from its live plugin.
  Editorial's `publish`/`approve` are not reachable from the client.
- The artifact carries generic title/body text unless it names the destination's slots in
  `fields`; the adapter never invents a slot name. A collection that requires another slot (such as
  `slug`) needs that slot named by the artifact.
- Every requested locale must be expressed in the delivery. A locale with no artifact output holds
  the run (`locale_not_delivered`); a collection entry that names slots for one requested locale and
  not another, or where two locales claim the same slot with different values, holds the same way.
  The Wix adapter's conventional `title_<locale>`/`body_<locale>` fallback refuses a second locale
  whose slots the collection does not have (`destination_locale_unmapped`) instead of skipping it,
  so no run reports success for a language that was never written.
- No job input is clipped. An overlong instruction, subject, destination reference or target part
  is a coded `ContentJobError` before anything is stored (`invalid_instruction`, `invalid_subject`,
  `invalid_destination`, `invalid_target`, `invalid_schedule`); whitespace normalisation is
  unchanged.
- No cron trigger in `wrangler.jsonc`; no queue configuration added. `scheduled()` is present but
  inert until approved.
- No production schedule activation, deployment, publication or send.
- No new tenant flags, rollout list or per-tenant onboarding step. Jobs are work records; the
  destination reference and the Editorial tenant are externally issued mappings.

## Proof commands

```bash
cd /home/admin/headless-platform
npm run lint                                   # ESLint CLI (next lint is gone in Next 16)
cd apps/web
npx tsc --noEmit --incremental false
npx vitest run                                 # full suite
npx vitest run tests/content-jobs.test.ts tests/content-job-schedule.test.ts \
  tests/content-job-routing.test.ts tests/content-job-queue.test.ts tests/content-jobs-page.test.tsx
npx vitest run tests/editorial-client.test.ts tests/evidence-client.test.ts \
  tests/editorial-wire-contract.test.ts tests/editorial-evidence.test.ts \
  tests/content-job-evidence.test.ts tests/content-job-refusal.test.ts \
  tests/content-job-revalidation.test.ts \
  tests/content-job-mapping.test.ts tests/content-job-real-clients.test.ts
npx vitest run tests/wix-content-destination.test.ts
```

The executor tests run against the real migrations in an in-memory SQLite database
(`tests/fixtures/fake-d1.ts`), not a hand-written query fake, because the duplicated-claim and
revision-fencing proofs depend on the actual constraints. `tests/content-job-real-clients.test.ts`,
`tests/content-job-evidence.test.ts` and `tests/content-job-refusal.test.ts` drive the executor
with the real HTTP clients and the real mapping resolver; only the destination adapter is a
double. The evidence test also closes and reopens a file-backed SQLite database to prove persisted
counts and owner-scoped reads; the refusal test uses the vendored quality-wire retention fixtures
and proves the envelope refusal is honoured before any raw lookup. The revalidation test injects
an in-process `fetch` into the real `HttpEditorialClient` and drives the real executor/approval
against the vendored producer fixtures with no network: it proves re-observation before approval
and before a fresh write, evidence loss at each boundary, unchanged-hash typed-content changes,
missing pins, outage/pending/malformed/refused answers, actor/customer isolation, a newer
approval not superseded by a late failure, lease/CAS fencing after awaits on the fresh clock,
concurrent receipt/external-entry/operation-key history preserved without a fresh write, and
evidence-independent receipt/readback reconciliation.

## Before anything may be scheduled, deployed, spent or published

1. Agree the SPEC amendment (`docs/spec-amendment-content-jobs.md`) with the SPEC owner.
2. Ship Editorial's `collection_entry` deliverable and its `platform` approval value, and the
   provider's `collection_entry` purpose (one branch each), before claiming either lane works.
3. Implement and verify one real draft destination (CMS create/update/read-back) on a disposable
   tenant, with its own capability inventory.
4. Obtain explicit approval for a queue deployment, a cron activation, paid calls and any
   publication; none of those approvals exists yet.
