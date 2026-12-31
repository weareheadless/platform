# Dashboard API

Every `route.ts` under `apps/web/src/app` is listed below. The table is generated from the files
themselves; `npm run docs:extract` rewrites it and `npm run docs:check` fails when it is stale.

<!-- docs:routes dashboard -->
| Method | Path | Handler |
| --- | --- | --- |
| `GET` | `/.well-known/tenant-assertions/jwks.json` | [`apps/web/src/app/.well-known/tenant-assertions/jwks.json/route.ts:16`](../../../apps/web/src/app/.well-known/tenant-assertions/jwks.json/route.ts#L16) |
| `POST` | `/api/hub/events` | [`apps/web/src/app/api/hub/events/route.ts:12`](../../../apps/web/src/app/api/hub/events/route.ts#L12) |
| `POST` | `/api/ingest/items` | [`apps/web/src/app/api/ingest/items/route.ts:16`](../../../apps/web/src/app/api/ingest/items/route.ts#L16) |
| `GET,POST` | `/api/ingest/newsletter-actions` | [`apps/web/src/app/api/ingest/newsletter-actions/route.ts:20`](../../../apps/web/src/app/api/ingest/newsletter-actions/route.ts#L20) |
| `POST` | `/api/ingest/runs` | [`apps/web/src/app/api/ingest/runs/route.ts:13`](../../../apps/web/src/app/api/ingest/runs/route.ts#L13) |
| `PUT,HEAD` | `/api/ingest/v1/media/:sha256` | [`apps/web/src/app/api/ingest/v1/media/[sha256]/route.ts:25`](../../../apps/web/src/app/api/ingest/v1/media/[sha256]/route.ts#L25) |
| `POST` | `/api/ingest/v1/sites/:siteId/batches` | [`apps/web/src/app/api/ingest/v1/sites/[siteId]/batches/route.ts:22`](../../../apps/web/src/app/api/ingest/v1/sites/[siteId]/batches/route.ts#L22) |
| `GET` | `/api/ingest/v1/sites/:siteId/batches/:batchId` | [`apps/web/src/app/api/ingest/v1/sites/[siteId]/batches/[batchId]/route.ts:11`](../../../apps/web/src/app/api/ingest/v1/sites/[siteId]/batches/[batchId]/route.ts#L11) |
| `GET` | `/api/ingest/v1/sites/:siteId/batches/:batchId/items` | [`apps/web/src/app/api/ingest/v1/sites/[siteId]/batches/[batchId]/items/route.ts:14`](../../../apps/web/src/app/api/ingest/v1/sites/[siteId]/batches/[batchId]/items/route.ts#L14) |
| `POST` | `/api/ingest/v1/sites/:siteId/batches/:batchId/retry` | [`apps/web/src/app/api/ingest/v1/sites/[siteId]/batches/[batchId]/retry/route.ts:11`](../../../apps/web/src/app/api/ingest/v1/sites/[siteId]/batches/[batchId]/retry/route.ts#L11) |
| `GET` | `/api/ingest/v1/sites/:siteId/items/:externalId` | [`apps/web/src/app/api/ingest/v1/sites/[siteId]/items/[externalId]/route.ts:10`](../../../apps/web/src/app/api/ingest/v1/sites/[siteId]/items/[externalId]/route.ts#L10) |
| `GET` | `/api/internal/owner-context` | [`apps/web/src/app/api/internal/owner-context/route.ts:34`](../../../apps/web/src/app/api/internal/owner-context/route.ts#L34) |
| `POST` | `/api/internal/photos` | [`apps/web/src/app/api/internal/photos/route.ts:29`](../../../apps/web/src/app/api/internal/photos/route.ts#L29) |
| `GET` | `/api/internal/platform/ingest/retention` | [`apps/web/src/app/api/internal/platform/ingest/retention/route.ts:52`](../../../apps/web/src/app/api/internal/platform/ingest/retention/route.ts#L52) |
| `GET` | `/api/internal/platform/sites/:siteId/ingest/evidence` | [`apps/web/src/app/api/internal/platform/sites/[siteId]/ingest/evidence/route.ts:58`](../../../apps/web/src/app/api/internal/platform/sites/[siteId]/ingest/evidence/route.ts#L58) |
| `GET` | `/api/internal/platform/sites/:siteId/market-research` | [`apps/web/src/app/api/internal/platform/sites/[siteId]/market-research/route.ts:62`](../../../apps/web/src/app/api/internal/platform/sites/[siteId]/market-research/route.ts#L62) |
| `POST` | `/api/internal/publish-progress` | [`apps/web/src/app/api/internal/publish-progress/route.ts:27`](../../../apps/web/src/app/api/internal/publish-progress/route.ts#L27) |
| `POST` | `/api/internal/publish-result` | [`apps/web/src/app/api/internal/publish-result/route.ts:35`](../../../apps/web/src/app/api/internal/publish-result/route.ts#L35) |
| `POST,PUT,HEAD` | `/api/internal/site-assets/:siteId/:blake3` | [`apps/web/src/app/api/internal/site-assets/[siteId]/[blake3]/route.ts:154`](../../../apps/web/src/app/api/internal/site-assets/[siteId]/[blake3]/route.ts#L154) |
| `POST` | `/api/internal/site-assets/:siteId/missing` | [`apps/web/src/app/api/internal/site-assets/[siteId]/missing/route.ts:91`](../../../apps/web/src/app/api/internal/site-assets/[siteId]/missing/route.ts#L91) |
| `POST` | `/api/internal/site-content` | [`apps/web/src/app/api/internal/site-content/route.ts:32`](../../../apps/web/src/app/api/internal/site-content/route.ts#L32) |
| `POST` | `/api/internal/site-front` | [`apps/web/src/app/api/internal/site-front/route.ts:40`](../../../apps/web/src/app/api/internal/site-front/route.ts#L40) |
| `POST` | `/api/internal/tenant-assertions` | [`apps/web/src/app/api/internal/tenant-assertions/route.ts:26`](../../../apps/web/src/app/api/internal/tenant-assertions/route.ts#L26) |
| `POST` | `/api/internal/wix-cli-api-key` | [`apps/web/src/app/api/internal/wix-cli-api-key/route.ts:26`](../../../apps/web/src/app/api/internal/wix-cli-api-key/route.ts#L26) |
| `POST` | `/api/internal/wix-token` | [`apps/web/src/app/api/internal/wix-token/route.ts:25`](../../../apps/web/src/app/api/internal/wix-token/route.ts#L25) |
| `GET` | `/api/internal/workspace-tenants` | [`apps/web/src/app/api/internal/workspace-tenants/route.ts:21`](../../../apps/web/src/app/api/internal/workspace-tenants/route.ts#L21) |
| `POST` | `/api/login` | [`apps/web/src/app/api/login/route.ts:17`](../../../apps/web/src/app/api/login/route.ts#L17) |
| `POST` | `/api/logout` | [`apps/web/src/app/api/logout/route.ts:5`](../../../apps/web/src/app/api/logout/route.ts#L5) |
| `GET,POST` | `/api/ops/assistant` | [`apps/web/src/app/api/ops/assistant/route.ts:70`](../../../apps/web/src/app/api/ops/assistant/route.ts#L70) |
| `POST` | `/api/ops/autopilot` | [`apps/web/src/app/api/ops/autopilot/route.ts:23`](../../../apps/web/src/app/api/ops/autopilot/route.ts#L23) |
| `POST` | `/api/ops/close-first-build` | [`apps/web/src/app/api/ops/close-first-build/route.ts:22`](../../../apps/web/src/app/api/ops/close-first-build/route.ts#L22) |
| `POST` | `/api/ops/content-job` | [`apps/web/src/app/api/ops/content-job/route.ts:37`](../../../apps/web/src/app/api/ops/content-job/route.ts#L37) |
| `POST` | `/api/ops/crawlseo-workspaces` | [`apps/web/src/app/api/ops/crawlseo-workspaces/route.ts:19`](../../../apps/web/src/app/api/ops/crawlseo-workspaces/route.ts#L19) |
| `POST` | `/api/ops/first-build` | [`apps/web/src/app/api/ops/first-build/route.ts:27`](../../../apps/web/src/app/api/ops/first-build/route.ts#L27) |
| `POST` | `/api/ops/profile-sync` | [`apps/web/src/app/api/ops/profile-sync/route.ts:18`](../../../apps/web/src/app/api/ops/profile-sync/route.ts#L18) |
| `GET,POST` | `/api/ops/project-credential` | [`apps/web/src/app/api/ops/project-credential/route.ts:18`](../../../apps/web/src/app/api/ops/project-credential/route.ts#L18) |
| `POST` | `/api/ops/publish-dry-run` | [`apps/web/src/app/api/ops/publish-dry-run/route.ts:33`](../../../apps/web/src/app/api/ops/publish-dry-run/route.ts#L33) |
| `POST` | `/api/ops/rebuild` | [`apps/web/src/app/api/ops/rebuild/route.ts:22`](../../../apps/web/src/app/api/ops/rebuild/route.ts#L22) |
| `POST` | `/api/ops/reseal-site-secrets` | [`apps/web/src/app/api/ops/reseal-site-secrets/route.ts:28`](../../../apps/web/src/app/api/ops/reseal-site-secrets/route.ts#L28) |
| `GET,POST,DELETE` | `/api/ops/site-agent` | [`apps/web/src/app/api/ops/site-agent/route.ts:30`](../../../apps/web/src/app/api/ops/site-agent/route.ts#L30) |
| `POST` | `/api/ops/site-assets-gc` | [`apps/web/src/app/api/ops/site-assets-gc/route.ts:19`](../../../apps/web/src/app/api/ops/site-assets-gc/route.ts#L19) |
| `POST` | `/api/ops/site-connect` | [`apps/web/src/app/api/ops/site-connect/route.ts:17`](../../../apps/web/src/app/api/ops/site-connect/route.ts#L17) |
| `POST` | `/api/ops/site-connection-config` | [`apps/web/src/app/api/ops/site-connection-config/route.ts:24`](../../../apps/web/src/app/api/ops/site-connection-config/route.ts#L24) |
| `POST` | `/api/ops/site-create` | [`apps/web/src/app/api/ops/site-create/route.ts:31`](../../../apps/web/src/app/api/ops/site-create/route.ts#L31) |
| `POST` | `/api/ops/site-delete` | [`apps/web/src/app/api/ops/site-delete/route.ts:20`](../../../apps/web/src/app/api/ops/site-delete/route.ts#L20) |
| `POST` | `/api/ops/site-domain-switch` | [`apps/web/src/app/api/ops/site-domain-switch/route.ts:36`](../../../apps/web/src/app/api/ops/site-domain-switch/route.ts#L36) |
| `POST` | `/api/ops/site-front-rollback` | [`apps/web/src/app/api/ops/site-front-rollback/route.ts:21`](../../../apps/web/src/app/api/ops/site-front-rollback/route.ts#L21) |
| `POST` | `/api/ops/site-indexable` | [`apps/web/src/app/api/ops/site-indexable/route.ts:10`](../../../apps/web/src/app/api/ops/site-indexable/route.ts#L10) |
| `POST` | `/api/ops/site-publish` | [`apps/web/src/app/api/ops/site-publish/route.ts:42`](../../../apps/web/src/app/api/ops/site-publish/route.ts#L42) |
| `POST` | `/api/ops/site-register-worker` | [`apps/web/src/app/api/ops/site-register-worker/route.ts:116`](../../../apps/web/src/app/api/ops/site-register-worker/route.ts#L116) |
| `POST` | `/api/ops/site-token-check` | [`apps/web/src/app/api/ops/site-token-check/route.ts:16`](../../../apps/web/src/app/api/ops/site-token-check/route.ts#L16) |
| `POST` | `/api/ops/site-workspace` | [`apps/web/src/app/api/ops/site-workspace/route.ts:35`](../../../apps/web/src/app/api/ops/site-workspace/route.ts#L35) |
| `POST` | `/api/ops/stage-review` | [`apps/web/src/app/api/ops/stage-review/route.ts:91`](../../../apps/web/src/app/api/ops/stage-review/route.ts#L91) |
| `GET,POST,DELETE` | `/api/ops/tenant-provision` | [`apps/web/src/app/api/ops/tenant-provision/route.ts:76`](../../../apps/web/src/app/api/ops/tenant-provision/route.ts#L76) |
| `POST` | `/api/ops/wix-cli-api-key` | [`apps/web/src/app/api/ops/wix-cli-api-key/route.ts:23`](../../../apps/web/src/app/api/ops/wix-cli-api-key/route.ts#L23) |
| `GET,OPTIONS` | `/api/public/portfolio` | [`apps/web/src/app/api/public/portfolio/route.ts:25`](../../../apps/web/src/app/api/public/portfolio/route.ts#L25) |
| `POST` | `/api/stripe/webhook` | [`apps/web/src/app/api/stripe/webhook/route.ts:11`](../../../apps/web/src/app/api/stripe/webhook/route.ts#L11) |
| `GET` | `/c/:customerId/editor` | [`apps/web/src/app/c/[customerId]/editor/route.ts:9`](../../../apps/web/src/app/c/[customerId]/editor/route.ts#L9) |
| `GET` | `/c/:customerId/preview/:proposalId/asset/*` | [`apps/web/src/app/c/[customerId]/preview/[proposalId]/asset/[...path]/route.ts:58`](../../../apps/web/src/app/c/[customerId]/preview/[proposalId]/asset/[...path]/route.ts#L58) |
| `GET` | `/c/:customerId/preview/:proposalId/frame` | [`apps/web/src/app/c/[customerId]/preview/[proposalId]/frame/route.ts:428`](../../../apps/web/src/app/c/[customerId]/preview/[proposalId]/frame/route.ts#L428) |
| `GET` | `/c/:customerId/site/:siteId/editor` | [`apps/web/src/app/c/[customerId]/site/[siteId]/editor/route.ts:8`](../../../apps/web/src/app/c/[customerId]/site/[siteId]/editor/route.ts#L8) |
<!-- /docs:routes -->

When no Workers Custom Domains exist and no `legacyService` is supplied, the site-domain-switch route can attach each hostname in a matching Cloudflare account zone directly to `wh-dispatch`.

## How the list is grouped

| Prefix | Who calls it | Auth |
| --- | --- | --- |
| `/api/ops/*` | Operator runbooks, the dashboard's own server actions | `OPS_TOKEN` |
| `/api/internal/*` | Other platform components and site Workers | `PLATFORM_INTERNAL_TOKEN`; a site token or tenant assertion where the tenant is pinned |
| `/api/ingest/*` | `collector/` | `INGEST_TOKEN` |
| `/api/hub/events` | Hub lane push | None by design; re-reads stored submission |

`POST /api/hub/events` intentionally has no event token: the hub re-reads the stored submission
from the site, so a forged call can only make a real message be read again. Alongside the owner
delivery (`mail.deliver`), it sends a fixed visitor confirmation under `mail.deliver:ack`; the
confirmation contains no visitor-supplied text and may be skipped for invalid email, owner address,
unsafe recipient, or the hourly rate limit. Failed deliveries retry up to three attempts, and a
minute sweep recovers missed notifications.
When a stored submission includes a valid `date` and optional `time` field, the owner delivery
also attaches `booking.ics` as a tentative calendar request; the time is floating, and the visitor
acknowledgement remains unchanged without an attachment.
| `/api/login`, `/api/logout` | Owner browser (legacy) | password check; session cookie |
| `/api/public/portfolio` | Public marketing page | none, CORS GET |
| `/api/stripe/webhook` | Stripe | signature |
| `/.well-known/tenant-assertions/jwks.json` | Any verifier of tenant assertions | none |
| `/c/:customerId/...` | Owner browser redirects and preview frames | Clerk session + `requireAccess` |

## Routes worth reading first

- **`POST /api/internal/site-front`** — receives a packed front artifact from a container
  publisher's own site Worker; verifies the live publish grant, the site/repository and the commit
  tree. Code: `apps/web/src/app/api/internal/site-front/route.ts`.
- **`GET|POST /api/internal/site-content`** — the live content read a platform site's dev server
  and review host make against the tenant's published CMS; the dashboard holds the CMS token
  server-side. The body carries the front's declared `contract` (`content-v1` default or
  `content-v2`) plus `siteId`, `repository`, `fn` and `args`; nothing frozen is read. Code:
  `apps/web/src/app/api/internal/site-content/route.ts`.
- **`POST|PUT|HEAD /api/internal/site-assets/:siteId/:blake3`** — staged asset upload, presence
  head and batch presence (`.../missing`). No publish grant is needed to stage; only the tenant
  assertion. Code: `apps/web/src/app/api/internal/site-assets/[siteId]/[blake3]/route.ts`.
- **`POST /api/internal/publish-result`** — the synchronous fallback report from a publisher; the
  async report has its own path in `publish-grants.ts`. Code:
  `apps/web/src/app/api/internal/publish-result/route.ts:35`.
- **`POST /api/internal/publish-progress`** — the container publisher's real phase reports
  (`verify`, `build`, `upload`, `swap`, `verify-live` with `running`/`succeeded`/`failed` and an
  optional detail), authenticated with the tenant gateway assertion (`read write`). The body's
  `grantId` must belong to the assertion's tenant and name a release row on its site; writes are
  forward-only and monotonic, never overwrite a recorded failure or touch a terminal release. Code:
  `apps/web/src/app/api/internal/publish-progress/route.ts`.
- **`GET /c/:customerId/site/:siteId/live/:token`** — the signed live working-copy preview proxy
  (owner browser); rewrites root-relative document/CSS/JS references under the capability path and
  proxies to the tenant workspace's `/live` dev server. Code:
  `apps/web/src/app/c/[customerId]/site/[siteId]/live/[token]/[[...rest]]/route.ts`.
- **`GET /api/internal/platform/sites/:siteId/market-research`** — the CrawlSEO-facing read of a
  site's market research. Code:
  `apps/web/src/app/api/internal/platform/sites/[siteId]/market-research/route.ts:62`.
- **`POST /api/ops/site-register-worker`** — registers a Worker-hosted site. Code:
  `apps/web/src/app/api/ops/site-register-worker/route.ts:116`.
- **`POST /api/ops/site-create`** — `{customerId | newCustomer: {name}, name, brief?, design?}`, `OPS_TOKEN`:
  starts a platform site through the owner's own path (`startSiteCreation` + `site-create` job);
  `newCustomer` first runs the sign-up path's `createCustomer` with no Clerk org (409 if the id
  exists); without a brief it stays the noindex starter. `design` must be `auto` or a current
  design id; omitted means `auto`. Code: `apps/web/src/app/api/ops/site-create/route.ts:31`.
- **`POST /api/ops/site-delete`** — `{customerId, siteId}`, `OPS_TOKEN`: deletes one site through the
  owner's own `deleteSiteForCustomer` (Cloudflare resources, rows, `onSiteDeleted`); the customer stays.
  Code: `apps/web/src/app/api/ops/site-delete/route.ts:20`.
- **`POST /api/ops/first-build`** — `{customerId, siteId}`, `OPS_TOKEN`: starts the site's first
  build through the owner trigger's own checks (`firstBuildEligible`) and queues the `first-build`
  job with author `weareheadless`; 409 names the failed check. Code:
  `apps/web/src/app/api/ops/first-build/route.ts:27`.
- **`POST /api/ops/site-publish`** — `{customerId, siteId}`, `OPS_TOKEN`: finds and wakes the
  site's workspace, then makes the next owner press on the waiting change (`latestReview`,
  `reviewPress`, `stageChange`/`publishChange`), answering `waking`, `staged`, `preparing`
  (stored review), `publishing`, `nothing-waiting`, or a 409 refusal sentence. Code:
  `apps/web/src/app/api/ops/site-publish/route.ts:38`.

## UI routes

The owner UI is `apps/web/src/app/c/[customerId]/…/page.tsx`. These are server components; they
are not part of the generated table because only `route.ts` handlers are an API. Access is
enforced in the page or its layout with `requireAccess` / `requireSession`.
