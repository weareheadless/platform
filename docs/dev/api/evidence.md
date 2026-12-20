# Evidence provider

`wh-evidence` is the evidence Worker at `https://evidence.weareheadless.com`, source in
`/home/admin/evidence-provider` (`src/index.ts:50` is the entry). It composes a manifest for
Editorial and runs research. Everything it has not built answers `501 NOT_IMPLEMENTED` with the
reason, rather than a `200` nobody implemented (`src/index.ts:19`).

## Routes

| Method | Path | Behaviour | Handler |
| --- | --- | --- | --- |
| `POST` | `/v1/manifests` | Compose one `manifest/1` for a tenant and project; answers `201 {id, hash}` | `src/api/manifests.ts:364` |
| `GET` | `/v1/manifests/:hash` | Read a manifest back; the optional `tenantId` query must match the stored owner | `src/api/manifests.ts:392` |
| `POST` | `/v1/research-runs` | Start a run; answers a summary and enqueues the run id | `src/api/research-runs.ts:335` |
| `GET` | `/v1/research-runs` | List finished runs, filtered by the query | `src/api/research-runs.ts:336` |
| `GET` | `/v1/research-runs/:id` | One run | `src/api/research-runs.ts:350` |
| `GET` | `/healthz` | `{status: "ok", release}` | `src/index.ts:52` |

The Worker's own header comment says "five routes" (`src/index.ts:8`); the list route exists in
code (`src/api/research-runs.ts:336`), so the real surface is six. The rest of the path space is
the 501 fallback.

## Authentication

Two bearers, both app-to-app, never per tenant:

- `PROVIDER_TOKEN` — the platform/Editorial bearer. It authorises every route except the single
  run read's gateway path (`src/api/research-runs.ts:295`, `src/api/manifests.ts:355`). The
  comparison is constant-time (`bearerAuthorized`, `src/api/research-runs.ts:56`).
- `WORKSPACE_GATEWAY_TOKEN` plus `X-Tenant-Assertion` — accepted only on `GET
  /v1/research-runs/:id` (`src/api/research-runs.ts:296`). The assertion is an ES256 JWT from the
  dashboard, audience `evidence`, verified against the dashboard's JWKS
  (`src/tenant-assertion.ts:2`). A run whose `tenantId` is not the assertion's `sub` is `403`;
  the read scope must cover `read` (`src/api/research-runs.ts:304`).

The tenant is always a request parameter or a body field. There is no tenant token, no enable
flag, and no tenant inferred from a path or header.

## What a manifest contains

`POST /v1/manifests` reads the platform's owner context once, reads the named finished research
runs, and reads the site's crawl pages from CrawlSEO; it stores the document in R2, indexes it in
D1, and answers `{id, hash}` (`createManifest`, `src/api/manifests.ts:128`). The request is frozen
and strict: `expected` is a precondition that answers `409 stale_context` when the platform has
moved, and `freshnessHorizonSeconds` is clamped to `[1 hour, 365 days]`
(`src/api/manifests.ts:59`). A CrawlSEO failure is a `5xx`; a site CrawlSEO does not know composes
with `crawl_unavailable`. A document that claimed "no crawl evidence" after a broken read would
be wrong, so it is not written.

## Research runs

A run is minutes long, so `POST /v1/research-runs` only writes the `research_runs` row and puts
`{runId}` on the queue (`src/api/research-runs.ts:161`; consumer
`src/queue/research-steps.ts:53`). A fresh finished run for the same brief is returned without
spending anything, and a repeated idempotency key on a terminal run returns that run
(`src/api/research-runs.ts:190`). The queue starts the `ResearchRun` Workflow and acknowledges
only when the start succeeded; the ledger row is the payload, so a message cannot disagree with
the database (`src/queue/research-steps.ts:1`).
