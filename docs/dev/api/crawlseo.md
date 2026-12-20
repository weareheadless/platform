# CrawlSEO internal API

CrawlSEO is the deployed Next.js app at `https://crawlseo.helloada.app/crawlseo`; source
`/SEO/.releases/web/current` (read-only). The platform reaches it at base URL
`https://crawlseo.helloada.app/crawlseo` through the gateway's `crawlseo.internal` route. This page
documents the app-to-app surface under `app/api/internal/`. The product UI, the job workers and
the `/connector/v1/*` connector API are separate and are not repeated here.

## Platform routes

All under `app/api/internal/platform/`. The line is the exported handler.

| Method | Path | Behaviour | Handler |
| --- | --- | --- | --- |
| `GET` | `/jobs` | Jobs as the platform's website lane reads them, raw `kind::text` / `status::text` | `app/api/internal/platform/jobs/route.ts:35` |
| `GET` | `/projects` | The project registry; `externalProjectId` included, the binding value is `id` | `app/api/internal/platform/projects/route.ts:11` |
| `GET` | `/projects/:projectId/analytics` | Saved search and on-site measurements for the project's oldest site; never calls Google or starts a sync | `app/api/internal/platform/projects/[projectId]/analytics/route.ts:14` |
| `GET` | `/projects/:projectId/opportunities` | The opportunity board as a projection; `counts` is the whole project, `total` is the filtered read | `app/api/internal/platform/projects/[projectId]/opportunities/route.ts:25` |
| `GET` | `/projects/:projectId/opportunities/:opportunityId/brief` | One opportunity as the work brief, unchanged from `readWorkBrief` | `app/api/internal/platform/projects/[projectId]/opportunities/[opportunityId]/brief/route.ts:11` |
| `GET` | `/sites/:siteId/context` | The site's business-context projection | `app/api/internal/platform/sites/[siteId]/context/route.ts:19` |
| `POST` | `/sites/:siteId/context` | The owner's context arriving from the platform; last write wins, no revision precondition | `app/api/internal/platform/sites/[siteId]/context/route.ts:48` |
| `GET` | `/sites/:siteId/pages` | The latest completed crawl's pages and extracted text, read-only | `app/api/internal/platform/sites/[siteId]/pages/route.ts:68` |
| `GET` | `/sites/:siteId/research/findings` | Stored research findings with their cited sources; `market=1` adds the weekly news list | `app/api/internal/platform/sites/[siteId]/research/findings/route.ts:328` |
| `GET` | `/sites/:siteId/research/market` | The Research window: plan, trends, findings, assessments, news, open questions | `app/api/internal/platform/sites/[siteId]/research/market/route.ts:29` |
| `PUT` | `/tenants/:customerId` | Create or resolve the tenant's CrawlSEO workspace and project; returns a credential only on create or `?reissue=1` | `app/api/internal/platform/tenants/[customerId]/route.ts:24` |
| `DELETE` | `/tenants/:customerId` | Retire the tenant; a repeat reports zero rows changed | `app/api/internal/platform/tenants/[customerId]/route.ts:63` |
| `PUT` | `/tenants/:customerId/sites/:siteRef` | Create or update the site mapped to the dashboard's site ref; a new site or changed host queues the first crawl and vitals run | `app/api/internal/platform/tenants/[customerId]/sites/[siteRef]/route.ts:23` |
| `DELETE` | `/tenants/:customerId/sites/:siteRef` | Retire that site | `app/api/internal/platform/tenants/[customerId]/sites/[siteRef]/route.ts:60` |
| `POST` | `/tenants/:customerId/sites/:siteRef/google` | Connect requested Google properties after the service account proves they are readable and belong to the domain | `app/api/internal/platform/tenants/[customerId]/sites/[siteRef]/google/route.ts:20` |

The `/tenants/*` routes are provisioning, dashboard caller only. They are the one place a tenant
mapping is created; runtime reads take a project or site id and need no tenant token.

## Other internal routes

| Method | Path | Caller | Handler |
| --- | --- | --- | --- |
| `GET` | `/api/internal/portfolio` | Dashboard (public portfolio projection; percentages and dated series only) | `app/api/internal/portfolio/route.ts:181` |
| `GET` | `/api/internal/sites/:siteId/brand` | Cicero, `CICERO_BRAND_TOKEN` | `app/api/internal/sites/[siteId]/brand/route.ts:36` |
| `POST` | `/api/internal/sites/:siteId/crawl` | `SITE_INTEL_INTERNAL_TOKEN`, queues a crawl | `app/api/internal/sites/[siteId]/crawl/route.ts:15` |

## Authentication

`app/api/internal/platform/*` is guarded by `lib/platform/internal-auth.ts`. The bearer is
matched against named tokens, and each token's caller limits what it may read
(`PLATFORM_TOKEN_CALLERS`, `lib/platform/internal-auth.ts:60`): `PLATFORM_INTERNAL_TOKEN` is the
dashboard and reads every route; `COLLECTOR_CRAWLSEO_TOKEN` reads only the job list;
`EVIDENCE_CRAWLSEO_TOKEN` reads only the project registry, a site's context and a site's pages.
An unknown token is `401` (`authorizedPlatformRequest`, `lib/platform/internal-auth.ts:120`).
Route matching strips the app's `/crawlseo` base path first, so the same route answers with or
without it (`routePath`, `lib/platform/internal-auth.ts:78`).

`/api/internal/sites/:siteId/brand` has its own caller list — `CICERO_BRAND_TOKEN`, with
`INTERNAL_SERVICE_TOKEN` and `SITE_INTEL_INTERNAL_TOKEN` still accepted while they are present in
the environment (`app/api/internal/sites/[siteId]/brand/route.ts:17`). The site id is the only
tenant input; there is no per-tenant credential.
