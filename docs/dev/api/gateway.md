# Tenant sandbox gateway

The sandbox has no direct internet. Every outbound request a tenant container makes is
intercepted and answered by one `WorkerEntrypoint` class; the class decides whether the request
is allowed and, if it is, attaches the app credential. The classes live in
`sandbox/src/gateway.ts` and are registered on the container in
`sandbox/src/tenant-sandbox.ts:853`. Paths on this page are in the deployed headless-platform
checkout (`/srv/headless-platform`).

`props` — `{ tenant, customerId }` — is the only identity a handler trusts
(`sandbox/src/gateway.ts:1`). No request header, `Host` value or body can choose a tenant:
a handler refuses when `validProps(props)` fails.

## Intercepts

| Destination | Entrypoint | Handler | Credential |
| --- | --- | --- | --- |
| `http://llm.internal` | `LlmGateway` (`gateway.ts:82`) | `handleLlm` (`outbound-llm.ts:9`) | `AI_GATEWAY_TOKEN`, or the provider's `LLM_KEY_*` (including `LLM_KEY_OPEN_DESIGN`) |
| `https://github.com` | `GitHubGateway` (`gateway.ts:90`) | `handleGitHub` (`outbound-github.ts:26`) | `GITHUB_READ_TOKEN`; `GITHUB_PUSH_TOKEN` only under a live grant |
| `https://api.cloudflare.com` | `CloudflareGateway` (`gateway.ts:171`) | `handleCloudflare` (`outbound-cloudflare.ts:236`) | the site's own Cloudflare credentials |
| the three Wix hosts + the upload host | `WixGateway` (`gateway.ts:132`) | `handleWix` (`outbound-wix.ts:715`) | the tenant's Wix credential, or a CLI key under a grant |
| `*.internal` service hosts | `ServiceGateway` (`gateway.ts:206`) | `handleService` (`outbound-services.ts:280`) | the service's token variable |
| everything else | `EgressGateway` (`gateway.ts:241`) | `handleEgress` (`outbound-egress.ts:136`) | none — public reads only |

Registration order matters: the service hosts are plain HTTP, so they are registered after the
named HTTPS hosts and before `interceptAllOutboundHttp` / `interceptOutboundHttps("*")`
(`tenant-sandbox.ts:853`).

## LLM

`llm.internal` is the only host this handler serves, and only `POST /v1/chat/completions` and
`GET /v1/models` (`outbound-llm.ts:29`). The provider key is read inside the handler and never
returned to the container: the request is rewritten with that key and forwarded to the configured
provider, and the response body is passed back. Upstream errors are redacted before they leave
(`redactSecrets`, `outbound-common.ts:144`). Accounts are resolved by `resolveLlmAccounts` (`outbound-common.ts:177`); the
platform model name is mapped per provider by `gatewayModelForProvider` (`outbound-common.ts:218`) —
the default chain is `open-design`, `opencode`, `commandcode`, `openrouter`
(`DEFAULT_LLM_ORDER`, `outbound-common.ts:95`), and `LLM_CHAIN` overrides it for every tenant
identically.

## GitHub

A read is a smart-HTTP fetch using `GITHUB_READ_TOKEN` and is restricted to the tenant's own
repository. A push is allowed only while a live, unused publish grant exists for this tenant
(`evaluatePublishGrant`, `outbound-wix.ts:62`); the handler verifies the repo, the commit and the
grant purpose, uses `GITHUB_PUSH_TOKEN`, and consumes the grant after the push
(`outbound-github.ts:113`).

## Wix

Exactly three HTTPS hosts are reachable: `www.wixapis.com`, `edge.wixapis.com` and
`manage.wix.com` (`WIX_GATEWAY_HOSTS`, `outbound-wix.ts:16`), plus the presigned upload host
`wix-code-file-storage.s3.amazonaws.com` (`WIX_S3_UPLOAD_HOST`, `outbound-wix.ts:19`). Anything else under a Wix domain is
refused by the catch-all, with one exception: Wix media hosts stay readable through public egress
(`isWixHost`, `outbound-wix.ts:247`; `isWixMediaHost`, `:256`).

Wix API facts the connector relies on (from Wix's documentation, checked 2026-12):

- **Auth.** A headless project is its own Wix app. Admin calls use its OAuth client
  (`client_credentials`): the token lives 4 h (`expires_in: 14400`) and is minted again with the
  same call; there is no refresh token. A client belongs to exactly one project, so the credential
  is per site, never platform-wide. A site-restricted API key is the alternative. A deleted
  client, a regenerated secret or a deleted project shows as 401/403 on the next call.
- **CMS.** Query `POST /wix-data/v2/items/query`; create `POST /wix-data/v2/items`; update
  `PATCH /wix-data/v2/items/{id}`; publish and unpublish `POST /wix-data/v2/items/publish` and
  `/unpublish`, only where the collection has the Draft Items plugin. Blog posts go through the
  Blog API (`/blog/v3/posts`), with an author `memberId`. Media: `POST /site-media/v1/files/import`
  or `generate-upload-url` + `PUT`. Item SEO: `PATCH /promote/seo/v1/item-seo-tags/{itemType}/{itemId}`
  with the full tag set.
- **No API.** Wix has no site-revision API and no publish API for a headless front: page copy,
  static page titles and routes are code, released from the container (`wix publish`).

## Cloudflare

Worker-hosted sites publish with `wrangler deploy` and read D1 through the API. Only the wrangler
and read-only D1 routes are matched (`matchCloudflareRoute`, `outbound-cloudflare.ts:41`); a D1 query must
be a read (`isReadOnlyD1Sql`, `outbound-cloudflare.ts:221`).

## Service calls

`SERVICE_DEFS` (`outbound-services.ts:27`) is the exact allowlist: host, base URL, token variable and a
list of method + path segments. A request that does not match a route is refused; a request that
matches gets the service's token, and the target is reached over HTTPS by the handler, not by the
container.

| Service | Host | Routes | Token |
| --- | --- | --- | --- |
| `editorial` | `editorial.internal` | `GET /v1/posts`, `GET /v1/posts/:id`, `POST /v1/posts` | `EDITORIAL_GATEWAY_TOKEN` |
| `crawlseo` | `crawlseo.internal` | `GET /api/internal/platform/projects/:id/opportunities`, `…/analytics` | `CRAWLSEO_GATEWAY_TOKEN` |
| `evidence` | `evidence.internal` | `GET /v1/research-runs/:id` | `EVIDENCE_GATEWAY_TOKEN` |
| `platform` | `platform.internal` | `GET /api/internal/owner-context`, `POST /api/internal/site-front`, `POST /api/internal/site-content`, `POST /api/internal/photos`, `HEAD/PUT/POST /api/internal/site-assets/:siteId/:blake3`, `POST /api/internal/site-assets/:siteId/missing` | `GATEWAY_ASSERTION_TOKEN` |

The platform calls also carry a tenant assertion, because the dashboard needs to know which
tenant the request acts for. The other services receive the tenant as a request parameter.

`POST /api/internal/site-content` is the live content route: with the tenant assertion and
`{siteId, repository, contract, fn, args}` it reads the site's published EmDash content (with
`content-v1` or `content-v2` semantics as declared) and returns the answer. A platform site's dev
server and a held review's production build both reach it through their generated content engine;
no frozen review snapshot is sent or read.

## Public egress

`handleEgress` allows only `GET` and `HEAD`, only `http`/`https`, and no URL credentials
(`outbound-egress.ts:166`). It strips `host`, `authorization`, `proxy-authorization` and `cookie` before
forwarding. Telemetry hosts and the hosts listed by `isDeniedHost` are refused. This is how a
container reads an image or a public page; it is not a general proxy.

## Logs

Every decision writes one line through `logLine`, tagged with the gateway name and the tenant the
handler was constructed with. The line records host, method, outcome and, for a failure, a
redacted reason — never a token. That log is the audit trail for what a sandbox tried to reach.
