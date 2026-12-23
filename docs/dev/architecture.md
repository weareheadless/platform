# Architecture

The dashboard is one Next.js app on one Worker, and a site is a build artifact plus rows in one
D1 database. Everything below is current behaviour; the reasoning and the history are in
`docs/ARCHITECTURE.md`, which this page does not replace.

## The tenant model

A tenant is configuration and isolation, never a branch in the code. Every route, job, template,
release step and integration applies to all tenants; the tenant id is a parameter. Per-tenant state
is limited to:

1. identity — id, display name, repository, Worker, public domain;
2. isolation — D1 rows, R2 prefixes, queue messages, Worker secrets, credential rows;
3. mappings issued by another app for that tenant — for example its CrawlSEO project/site id and
   client token (`project_credentials`).

If a change adds a per-tenant config key, env var, release step or rollout list, it is in the
wrong layer. The full rule is `AGENTS.md` → "One app, many tenants".

## Where a dashboard request lands

- **Pages** — `apps/web/src/app/**/page.tsx` under `/c/[customerId]/…`. They are server
  components; access is checked by `requireAccess` (`apps/web/src/lib/auth.ts:200`) or
  `requireSession` (`apps/web/src/lib/auth.ts:180`). Clerk supplies the session; a legacy password
  login still exists at `POST /api/login`.
- **Route handlers** — `apps/web/src/app/**/route.ts`. The full list, with methods and handler
  lines, is [api/dashboard.md](api/dashboard.md). Four auth patterns are used:
  `requireAccess` for an owner, `requireOps`/`OPS_TOKEN` for operator routes,
  `PLATFORM_INTERNAL_TOKEN` for app-to-app routes under `/api/internal/`, and `INGEST_TOKEN` for
  collector routes. Stripe's webhook verifies its signature; the public portfolio route is
  deliberately unauthenticated.
- **Middleware** — `apps/web/src/proxy.ts`. Clerk's middleware stays bare: it records the request
  path and nothing else. `/api/internal`, `/api/public` and `/.well-known/` are excluded from it
  because they authenticate themselves or are public by construction.
- **D1 access** — every handler goes through `db()` (`apps/web/src/lib/db.ts:5`); there is no
  second database.

## Jobs and the queue

`apps/web/worker.mjs` composes OpenNext's handler with:

- `queue(batch, env, ctx)` at `apps/web/worker.mjs:31`: one message per job, run to the end. Two
  message families share the queue: `site-jobs.ts` jobs and content jobs.
- `scheduled(controller, env, ctx)` at `apps/web/worker.mjs:73`: the every-minute sweep described
  in [lifecycles.md](lifecycles.md).

`SiteJob` (`apps/web/src/lib/site-jobs.ts:31`) is the message union; `runSiteJob`
(`apps/web/src/lib/site-jobs.ts:241`) dispatches by `kind`. A job that must outlive a request is
enqueued with `enqueueSiteJob`; a lease plus delayed re-delivery keeps two runners from doing the
same work.

## The publish path

Publishing is an operation with durable steps, not a request that holds a lock:

1. A change is proposed and reviewed — `site_reviews`, `code_proposals`, preview frames
   (`apps/web/src/lib/site-release.ts`, `apps/web/src/app/c/[customerId]/preview/**`).
2. `createPublishOperation` (`apps/web/src/lib/publish-operations.ts:280`) writes a
   `publish_operations` row with `kind` `publish` or `rollback`; one active operation per site is
   enforced by a partial index (`migrations/0044_publish_operations.sql:38`).
3. `runPublishOperation` (`apps/web/src/lib/publish-operations.ts:880`) executes the steps and
   records each in `steps_json`: one `content:call:N` per content hook, plus the code release
   steps from `startRelease` (`apps/web/src/lib/site-release.ts:603`).
4. A container or Wix site gets a grant: `issuePublishGrant`
   (`apps/web/src/lib/publish-grants.ts:134`) and `requestContainerPublish`
   (`apps/web/src/lib/container-publish.ts:57`). The publisher reports back through
   `POST /api/internal/publish-result`, and `saveReleaseResult`
   (`apps/web/src/lib/site-release.ts:313`) closes the release.
5. `refreshRelease` (`apps/web/src/lib/site-release.ts:399`) reconciles a running release with
   GitHub and the publisher; `sweepStalePublishGrants`
   (`apps/web/src/lib/publish-grants.ts:285`) fails a grant whose report never arrived.

A publish result is never inferred from a request going quiet: a lease, a grant expiry and a
reconciliation read decide the state.

## The site Worker

`compose/main.mjs` joins two independently built parts:

- **engine** — Astro/EmDash plus platform endpoints (`site/src`). It is replaced by an engine
  release.
- **front** — the owner's public site (`front/src` and the tenant repository). It is never rebuilt
  by an engine release and reads content only through the content contract.

The router sends `ENGINE_PATHS` (`compose/main.mjs:19`) to the engine and everything else to the
front. `/wh-content-…` is the contract, `/api/forms/` and `/booking/` are platform mechanisms that
keep the legacy URLs working after a host switch. A cached legacy form prefix answers `308` until
2027-01-01 (`compose/main.mjs:23`).

Staged assets are served only when the installed release manifest references them: the manifest
is `assets-releases/<FRONT_VERSION>.json` and blobs are `assets/<blake3>` in the site's R2 bucket
(`compose/staged.mjs:10`). A blob in R2 that no manifest references is invisible. This is why a
front asset upload is a staging call followed by a release, not a direct write to the live bucket.

## The workspace and the gateway

The dashboard does not run code on the owner's site. `/srv/headless-platform/apps/platform-workspace`
owns a checkout per tenant and runs `opencode run` in it; its HTTP surface is
[api/workspace.md](api/workspace.md). The checkout's dev server is the live preview
(`GET /v1/workspace/live/{route}`), while a prepared revision is the release candidate
(`GET /v1/workspace/preview/{identity}/{route}`).

The sandbox around that checkout has no direct egress. `sandbox/src/outbound-services.ts` defines
`SERVICE_DEFS` — host, base URL, token variable and an exact method+path allowlist — and anything
else is refused. The gateway never forwards an arbitrary URL. Its current surface is
[api/gateway.md](api/gateway.md).

## Content jobs

A content job (`content_jobs`, `content_job_runs`) is a scheduled or manual request to generate a
piece and deliver it to a destination. Its run walks fixed stages, each persisted so a retry is
idempotent: `claimed` → `destination_resolved` → `context_read` → `manifest_pinned` →
`generation_submitted` → `generation_settled` → `draft_projected` → `delivered`
(`apps/web/src/lib/content-jobs.ts:1445` onward). Editorial generation is polled, never held open
in one request; `recoverExpiredExecutions` and the every-minute sweep put an interrupted run back
on the queue.

## Modules worth knowing

| Behaviour | Module |
| --- | --- |
| Session, access, operator checks | `apps/web/src/lib/auth.ts` |
| Site rows, readiness, domain and provider | `apps/web/src/lib/sites.ts`, `apps/web/src/lib/domain.ts` |
| Site jobs and leases | `apps/web/src/lib/site-jobs.ts` |
| Content contract client and publish hooks | `apps/web/src/lib/site-publish.ts` |
| Publish operation state machine | `apps/web/src/lib/publish-operations.ts` |
| Publish grants and their expiry | `apps/web/src/lib/publish-grants.ts` |
| Releases, GitHub dispatch, reconciliation | `apps/web/src/lib/site-release.ts` |
| Front asset staging upload | `apps/web/src/lib/site-assets.ts` |
| Container publisher requests | `apps/web/src/lib/container-publish.ts` |
| Content jobs and stages | `apps/web/src/lib/content-jobs.ts` |
| Tenant provisioning | `apps/web/src/lib/tenant-provisioning.ts` |
| Market research | `apps/web/src/lib/market-research.ts` |
| Evidence and Editorial clients | `apps/web/src/lib/evidence-client.ts`, `apps/web/src/lib/editorial-client.ts` |
| Environment and secret resolution | `apps/web/src/lib/env.ts` |
