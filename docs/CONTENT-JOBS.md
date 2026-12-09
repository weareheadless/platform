# Content jobs — implemented slice

Status: vertical slice implemented and tested locally. Nothing is deployed, no cron trigger is
configured, no paid model or research call is made, and no publication or delivery is activated.

This is the first slice of the platform content-jobs layer: a durable job definition, one
claimable occurrence, one resumable executor, a destination adapter seam with explicit
capabilities, a bounded due sweep, the Jobs screens, and one typed assistant operation. The real
Wix/EmDash destination, the evidence provider and Editorial are **not wired**; they are injected
interfaces and the only implementations in this change are test doubles.

## What exists

| Piece | Where | State |
|---|---|---|
| Job + execution tables | `migrations/0030_content_jobs.sql` | implemented, applied by tests |
| Job create/validate, claim, due sweep, executor | `apps/web/src/lib/content-jobs.ts` | implemented |
| Five-field cron + IANA timezone calculation | `apps/web/src/lib/content-job-schedule.ts` | implemented |
| Destination capability seam and tenant mapping check | `apps/web/src/lib/content-destinations.ts` | seam implemented; no production adapter |
| Assistant routing rule and `content_job_create` tool | `apps/web/src/lib/content-job-routing.ts`, `webmaster.ts` | implemented |
| Jobs list and detail | `apps/web/src/app/c/[customerId]/jobs/` | implemented |
| Run now, pause/resume, approve, reconcile delivery | `apps/web/src/app/c/[customerId]/jobs/actions.ts` | implemented |
| Queue discriminator and `scheduled()` handler | `apps/web/worker.mjs`, `site-jobs.ts` | handler present; **no cron trigger configured** |
| Test doubles (CMS + needs-setup), fake provider/Editorial | `apps/web/tests/fixtures/content-jobs-fakes.ts` | test-only |

### Invariants the schema and code enforce

- `UNIQUE (job_id, definition_revision, occurrence_key)` on `content_job_runs`: one occurrence of
  one definition revision is claimed once. A duplicate manual submission with the same request id,
  or a duplicated due message, finds the existing row.
- Every execution stores a frozen `definition_json`; a later schedule edit cannot rewrite an
  already-started execution. `revision` fences an unstarted message from an older schedule.
- The generation key is derived from `(job, definition revision, occurrence)` and persisted before
  Editorial is called. A lost submit response is reconciled by that same key.
- The provider manifest id/hash is persisted before submission. No empty evidence set is sent to
  Editorial: an empty manifest is a visible hold.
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

- No Editorial endpoint is called or verified here. The `EditorialClient` interface is injected;
  tests use `FakeEditorial`. The typed output contract (post id, artifact hash, assessment,
  locale outputs) is the narrow shape this slice needs, not a verified deployment contract.
- **Blocker:** the deployed Editorial service's actual generation/observe API and tenant token
  scope must be confirmed before a real client is written. No lane repository was edited.

### Evidence provider

- No provider endpoint is called. `EvidenceProviderClient` is injected; tests use `FakeProvider`.
- **Blocker:** the provider's manifest submit/read contract (immutable pinning, gaps, budget) must
  be confirmed against `/home/admin/evidence-provider` before wiring. Paid research is never
  started implicitly.

### Destination adapters

- `DestinationAdapter` declares `draft`, `update`, `publish`, `readback`, `revalidate`, `rollback`
  and is expected to reject an unsupported schema and a stale base revision.
- Implemented doubles only: `CmsDestination` (create, update, publish, read-back, revision
  conflict) and `UnsupportedDestination` (needs setup). No real adapter is registered.

## What is deliberately not done

- No real Wix, EmDash, Editorial, evidence-provider or model call.
- No cron trigger in `wrangler.jsonc`; no queue configuration added. `scheduled()` is present but
  inert until approved.
- No production schedule activation, deployment, publication or send.
- No new tenant flags, rollout list or per-tenant onboarding step. Jobs are work records; the
  destination reference is an externally issued mapping checked against the tenant.

## Proof commands

```bash
cd /home/admin/headless-platform/apps/web
npx tsc --noEmit --incremental false
npx vitest run                                 # full suite
npx vitest run tests/content-jobs.test.ts tests/content-job-schedule.test.ts \
  tests/content-job-routing.test.ts tests/content-job-queue.test.ts tests/content-jobs-page.test.tsx
```

The executor tests run against the real migrations in an in-memory SQLite database
(`tests/fixtures/fake-d1.ts`), not a hand-written query fake, because the duplicated-claim and
revision-fencing proofs depend on the actual constraints.

## Before anything may be scheduled, deployed, spent or published

1. Agree the SPEC amendment (`docs/spec-amendment-content-jobs.md`) with the SPEC owner.
2. Confirm the deployed Editorial generation/observe contract and its tenant credential scope.
3. Confirm the evidence provider's manifest contract and budget authority.
4. Implement and verify one real draft destination (CMS create/update/read-back) on a disposable
   tenant, with its own capability inventory.
5. Obtain explicit approval for a queue deployment, a cron activation, paid calls and any
   publication; none of those approvals exists yet.
