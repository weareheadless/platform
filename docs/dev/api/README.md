# HTTP surfaces

One page per surface. The first three are generated from this checkout and checked in CI; the
rest are documented from their deployed checkouts and are not part of the automated check.

| Surface | Page | Generated |
| --- | --- | --- |
| Dashboard Worker (`app.weareheadless.com`) | [dashboard.md](dashboard.md) | yes |
| Composed site Worker — engine endpoints | [engine.md](engine.md) | yes |
| Front template pages | [front.md](front.md) | yes |
| Workspace coordinator (`/v1/workspace`) | [workspace.md](workspace.md) | no |
| Tenant sandbox gateway | [gateway.md](gateway.md) | no |
| Evidence provider (`wh-evidence`) | [evidence.md](evidence.md) | no |
| CrawlSEO internal platform API | [crawlseo.md](crawlseo.md) | no |
| Editorial (`editorial.helloada.app`) | [editorial.md](editorial.md) | no |
| Cicero social API | [cicero.md](cicero.md) | no |

## Authentication at a glance

| Caller | Credential | Checked in |
| --- | --- | --- |
| Owner in a browser | Clerk session, or the legacy password session | `requireAccess`, `requireSession` (`apps/web/src/lib/auth.ts:200`, `:180`) |
| Operator / runbook | `OPS_TOKEN` bearer | each `/api/ops/*` handler |
| Platform app to dashboard | `PLATFORM_INTERNAL_TOKEN` bearer, plus a tenant assertion where the tenant matters | `/api/internal/*` |
| Collector | `INGEST_TOKEN` bearer | `authorizedIngest` (`apps/web/src/lib/ingest-auth.ts:10`) |
| Stripe | Stripe signature | `apps/web/src/app/api/stripe/webhook/route.ts` |
| Public reader | none; CORS GET | `apps/web/src/app/api/public/portfolio/route.ts` |
| Site Worker → dashboard | site token or tenant assertion (audience-scoped JWT) | `apps/web/src/lib/tenant-gateway-auth.ts` |
| Browser → coordinator | tenant workspace token | `require` in `platform_workspace/app.py:665` |
| Sandbox → external app | service token held by the gateway | `sandbox/src/outbound.ts` |

A token is always named, never shown. The registry of names is `ops/credentials.yaml`.
