# System map

One dashboard, one D1 database, one queue and one R2 bucket per platform deployment. A customer's
site is a pair of build artifacts in that deployment; tenants are rows, not separate stacks.

## What runs, and where

| Component | Code | Runtime | Public entry |
| --- | --- | --- | --- |
| Dashboard (owner UI + API) | `apps/web` | Cloudflare Worker `headless-platform`, Next.js via OpenNext; `apps/web/worker.mjs` is the entry | `https://app.weareheadless.com` |
| Dashboard database | `migrations/` | D1 `headless-platform`, binding `DB` | — |
| Site queue | `apps/web/worker.mjs` | Queue `wh-site-jobs`, producer/consumer binding `SITE_JOBS` | — |
| Release and snapshot storage | `apps/web/wrangler.jsonc` | R2 `wh-site-releases` (`SITE_RELEASES`) and `wh-site-snapshots` (`SITE_SNAPSHOTS`) | — |
| Composed site Worker | `site/` (engine) + `front/` (template) | One Worker per tenant site, built by `compose/main.mjs` | the site's own domain |
| Platform integrations | `integrations/` | Cloudflare Worker `wh-integrations` + `TrafficFlow` Durable Object; site Workers reach it through the `INTEGRATIONS` service binding | — |
| [FX rates](api/fx-rates.md) | `fx-rates/` | Shared Cloudflare Worker `fx-rates`, KV and daily refresh at 07:00 UTC; site Workers use the `FX` service binding | `https://fx.weareheadless.com` |
| Workspace coordinator | `/srv/headless-platform/apps/platform-workspace` | Python service; runs each tenant checkout and `astro`/`next` dev server | `WORKSPACE_SERVICE_URL`, prefix `/v1/workspace` |
| Tenant sandbox gateway | `/srv/headless-platform/sandbox` | Cloudflare Worker container in front of the sandbox; host allowlist in `sandbox/src/outbound-*.ts` (one file per destination) | reached through the coordinator's sandbox |
| Editorial | `/srv/headless-platform/apps/editorial` | Python (FastAPI) content service | `https://editorial.helloada.app` |
| Cicero | `/srv/headless-platform/apps/cicero` | Python (FastAPI) social renderer | loopback `127.0.0.1:8101` (`apps/cicero/deploy/README.md:9`) |
| Evidence provider | `/home/admin/evidence-provider` | Cloudflare Worker `wh-evidence` | `https://evidence.weareheadless.com` |
| CrawlSEO | `/SEO/.releases/web/current` | Next.js app + worker | `https://crawlseo.helloada.app/crawlseo` |
| Collector | `collector/` | VPS systemd service and timer | pushes into the dashboard |

`apps/web/worker.mjs:31` is the queue handler and `apps/web/worker.mjs:73` the cron handler; both
wrap OpenNext's `fetch`. The cron is `* * * * *` (`apps/web/wrangler.jsonc:7`).

## Request paths

- **Owner browser → dashboard.** Clerk session, then Next.js server components and the route
  handlers under `apps/web/src/app/api/`. Reads and writes go to D1 through `apps/web/src/lib/db.ts`.
- **Owner chat → workspace.** `POST /api/ops/site-workspace` (and the chat server action) call the
  coordinator at `WORKSPACE_SERVICE_URL`; the coordinator runs `opencode run` in the tenant's
  checkout and exposes preview, live and revision routes.
- **Sandbox → external app.** The sandbox has no direct internet. The gateway accepts only the
  hosts and route prefixes in `sandbox/src/outbound-services.ts` (`SERVICE_DEFS`) and attaches the app token
  for that service.
- **Site Worker → dashboard.** Engine endpoints call the dashboard with the site's stored token or
  the tenant assertion; `api/internal/*` verifies them. See [api/engine.md](api/engine.md).
- **Dashboard → site Worker.** Publish, front asset upload and content reads go through the
  composed site Worker's own endpoints, not through a shared control plane.
- **Collector → dashboard.** `POST /api/ingest/items` and `POST /api/ingest/runs` with
  `INGEST_TOKEN`, upserting on `(source, source_ref)`.

## Storage and identity

- D1 `headless-platform` holds the registry, jobs, releases, credentials metadata and site records.
  The effective schema is in [data-model.md](data-model.md).
- R2 `wh-site-releases` holds each release's artifact and, under `assets-releases/`, the installed
  staged-asset manifest; blobs live under `assets/` (`compose/staged.mjs:10`).
- R2 `wh-site-snapshots` holds the frames and assets used by the review window.
- Secrets are Cloudflare Secrets Store entries, with a few classic Worker secrets during
  transitions. `apps/web/wrangler.jsonc:26` onward binds them; `ops/credentials.yaml` is the
  registry of names and classes. Never copy a value into this reference.

## Deployment boundary

`/home/admin/headless-platform` is the live mainline checkout on `feat/collection-entry-delivery`.
`/srv/headless-platform` is the deployed copy of the services that run outside the dashboard; it
is read-only from here. `/SEO/.releases/*/current` is the deployed CrawlSEO release; never edit the
older source repositories under `/SEO/`.

Deploy commands and environment names are in [operations.md](operations.md).
