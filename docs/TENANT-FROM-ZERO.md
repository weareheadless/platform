# Step 4 — Tenant from zero

Status: spec, 2026-12-17. Sequenced by `ARCHITECTURE.md` step 4. Current-state map: every
cross-system link of a tenant is an operator action today (SQL bindings, CrawlSEO scripts, ops
routes, hand-edited `workspace.yaml`, host `preview.env`). This step makes sign-up the only input.

## Rules

- One mechanism for every tenant; the tenant id (dashboard `customers.id`) is the parameter.
  No per-tenant script, flag or file. Seeded tenants (Susi) are re-run through the same mechanism.
- Every step is idempotent, keyed by the customer id, recorded, and retried by a sweep; running it
  twice changes nothing. A step that fails leaves a visible reason, never a half-made tenant.
- Tenant credentials live only in the dashboard tenant store (sealed). Nothing tenant-specific on
  the box or in a container.
- Proof on a disposable tenant created through the real sign-up path, then deleted through the
  real deprovision path. Then Susi (Wix disconnect/reconnect). Atelier when its credentials arrive.

## Target flow

1. **Sign-up.** Clerk org → `customerForOrganization` (exists) creates the customer and its
   `clerk_org` / `editorial_tenant` bindings, and enqueues `tenant-provision` for the customer.
2. **Provisioning record.** D1 `tenant_provisioning(customer_id, step, state, attempts, last_error,
   updated_at)`; steps below run from a queue consumer and the existing minute cron sweeps
   anything `pending`/`failed` with backoff. Owner and ops see the steps and reasons.
3. **CrawlSEO project** (step `crawlseo_project`). New CrawlSEO platform route
   `PUT /api/internal/platform/tenants/{customerId}` (dashboard caller only): idempotent on
   `externalProjectId = platform:<customerId>`; creates workspace (`externalOrganizationId =
   platform:<customerId>`) and project; issues the project's `cseo_` credential
   (`project:read document:read document:write`) and returns it only on creation or on an explicit
   `?reissue=1`. The dashboard seals it in the tenant store (the `project_credentials.token`
   plaintext column goes) and writes the `crawlseo_project` binding.
4. **CrawlSEO site** (step `crawlseo_site`, runs when the tenant has a site: a platform site turns
   `ready`, a Wix site connects, or a domain connects/changes). `PUT
   /api/internal/platform/tenants/{customerId}/sites/{siteRef}` with the public URL; creates or
   updates the CrawlSEO site, queues the first crawl and PageSpeed (`VITALS_SYNC` gets a platform
   path), returns the id; the dashboard writes the `crawlseo_site` binding. One site per dashboard
   site; the profile sync (`syncProfile`) then publishes knowledge as today.
5. **Google** (owner action, step `google`). One platform service account (a platform credential
   in CrawlSEO, `SERVICE_ACCOUNT` connection in a platform workspace). The dashboard shows its
   email and asks the owner to add it to their Search Console property and GA4 property, then
   `POST .../sites/{id}/google {gscProperty?, ga4Property?}`: CrawlSEO checks the service account
   can read each one and that it belongs to the tenant's domain (GSC `sc-domain:<domain>` or a
   URL prefix on that host; GA4 web data stream `defaultUri` host = the site's host), creates the
   `IntegrationGrant`s and queues GSC/GA4 sync. A property that doesn't match is refused with the
   reason. Owner OAuth stays only for mail/calendar later.
6. **Workspace** (step `workspace`, for a tenant whose site has a code repository; repository
   creation itself is `ONE-WEBSITE-WORKSPACE.md` phase 3). The coordinator stops reading tenants
   from `workspace.yaml`/`tenants.json`: it reads them from the dashboard
   (`GET /api/internal/workspace-tenants`, platform token: customer id, workspace id, repository,
   branch, site URL). The tenant's workspace bearer is minted by the dashboard and sealed in the
   tenant store; the coordinator verifies through the dashboard, so no `tenant.env` exists.
7. **Wix and other tenant credentials.** `site_connections` generalises to
   `tenant_credentials(customer_id, provider, kind, ref, secret_sealed, status, verified_at,
   last_error)`; Wix connect writes there (exists for the headless client). The container gets no
   Wix credential and no `preview.env`: the gateway attaches the tenant's Wix credential for Wix
   API hosts, and the 31-host Wix pass-through is removed. What the container actually calls on
   Wix (CLI preview vs REST) and which credential each call needs is investigated first (4c).
8. **Deprovision.** `DELETE` on the same CrawlSEO route (retires project/sites, revokes the
   `cseo_` credential and grants), dashboard removes bindings, credentials, provisioning rows and
   the platform site through the existing site deletion; workspace container destroyed. Used by
   the disposable proof.

Weekly market research and the CrawlSEO site cycle already run for every customer/site; they need
no step once bindings exist.

### 4c dashboard contract (feat/tenant-store-wix)

- `POST /api/internal/wix-token` (gateway bearer + platform assertion, scope `read`):
  body `{ siteId? }` (dashboard site id; default the customer's only Wix site) → 200
  `{ token, expiresAt, wixSiteId }` (ISO expiry), 404 `{ error: "no_wix_connection" }`, 409
  `{ error: "wix_site_required" }` when the customer has several Wix sites and none was named.
  Tokens are cached in memory per site until five minutes before expiry; the sealed client
  secret never leaves the dashboard. `wixSiteId` is `sites.external_ref` (or `wixSiteId`/`siteId`
  in the connection config for rows set through the ops route).
- `GET /api/internal/workspace-tenants` (`PLATFORM_INTERNAL_TOKEN`) → `{ tenants: [...] }`.
  A customer has a workspace when one of its sites has both a `site_agents` row carrying a
  bearer (sealed `token_sealed`, or legacy plaintext `token` until resealed) and a non-empty
  `sites.code_repo`; one entry per such site. `workspaceId` is `site_agents.workspace_id`
  (defaulting to the site id for new rows; existing sandboxes keep their own id, e.g.
  `susimacdonald`, set through `POST /api/ops/site-agent` which accepts `workspaceId`).
  `branch` is the site's configured branch from its connection config (`branch`, `frontBranch`,
  `defaultBranch`…) when present, otherwise `main`. `displayName` is the customer name (falling
  back to the site name), and `bearerSha256` is lowercase hex SHA-256 of the opened bearer.
  `wix` carries a non-secret subset (`siteId`, `clientId`, `publicKey?`, `instanceId?`,
  `config`) only for an active/readable Wix connection; no bearer or secret is returned.
  `site_agents.token` is sealed like `project_credentials` and covered by
  `POST /api/ops/reseal-site-secrets` (`siteAgents`, with `legacy`).
- `POST /api/internal/site-revision`, `POST /api/internal/site-preview`,
  `GET /api/internal/site-preview/{runId}` and the review-branch sweep are removed
  (ARCHITECTURE rule 7, 2026-12-17): preview is the tenant's running dev server on its working
  copy in the container, reached through the sandbox Worker under `/live/{route}` and shown
  privately to the signed-in owner via the dashboard frame. No review branch is committed, no
  `mode: preview` workflow is dispatched, and `site_reviews` no longer stores `preview_url` or
  `preview_retry_at` (migration 0055).
- `POST /api/ops/site-connection-config` (`OPS_TOKEN`) sets one existing site's non-secret
  `config_json` and optional Wix site id (`wixSiteId`/`siteId` in config → `sites.external_ref`);
  secret-like keys (secret/token/password/credential/key except `publicKey`) are refused.
  `POST /api/ops/site-connect` and the connect form accept the same optional non-secret fields.

## 4c findings and decisions (2026-12-17)

The container's Wix traffic is three hosts: `www.wixapis.com` (site data, forms, bookings,
contacts with `Authorization: <api key>` + `wix-site-id`; visitor and app token mints),
`edge.wixapis.com` (site scripts and SEO tags, GET, visitor token) and `manage.wix.com` (`wix
preview` only, with the CLI user's OAuth tokens). Media hosts are public reads. The other 24
pass-through hosts are telemetry, links or unused.

Decisions:
- One Wix credential per site, the headless client (client id + secret, plus instance id), sealed
  in the tenant store. If a `client_credentials` token is accepted on the API-key routes (test),
  the site API key is dropped; otherwise the API key is a second sealed field of the same row.
- The gateway owns Wix auth: it strips container auth headers on the allowed routes, mints and
  caches tokens from the sealed client, and injects them; the anonymous visitor grant passes
  through. Exact method+path rules on the three hosts; everything else on Wix is denied; media
  hosts move to the ordinary public read rule. The 31-host pass-through goes.
- (Superseded 2026-12-17, see "Preview and publish in the container" below.)
- The container gets only non-secret Wix identifiers (site id, client id, instance id, public key,
  form ids) from the dashboard; no `preview.env`, no `.env.local` secrets.
- Live checks run read-only against Susi's site from the host before the switch (token style,
  edge routes with a gateway-minted token, `astro dev` boot with placeholders); her first
  container run on the new rules is the cut-over, with the old path one revert away.

Live read-only checks on Susi's site (2026-12-17) settled the open points: an app token minted
from the headless client (client id + secret; instance id optional) is accepted on every route the
site reads, with or without `wix-site-id`, with identical results to the API key; the edge routes
accept it too; `astro dev` boots with only non-secret identifiers and placeholder secrets and
fails only at the Wix call. So:
- The tenant's Wix credential is the headless client already sealed in `site_connections`. The
  API key leaves the box and the container. Non-secret identifiers (site id, client id, public
  key, form ids) are stored beside it as connection config.
- The gateway gets Wix app tokens from the dashboard (`POST /api/internal/wix-token`, gateway
  caller + assertion, aud platform; the dashboard mints from the sealed client and returns the
  token and expiry; the secret never leaves the dashboard) and caches them until shortly before
  expiry. It replaces `Authorization` and drops `wix-site-id` on allowed routes.
- Allowed from a workspace: reads and token mints only (`www.wixapis.com` read routes the site
  uses, `oauth2/token` anonymous; `edge.wixapis.com` GET site-scripts and SEO). Writes to the live
  site (forms, bookings, contacts, CMS) are refused from a workspace: a preview must not create
  real contacts or bookings. `manage.wix.com` is refused.
- (Superseded 2026-12-17: preview and publish do not use GitHub Actions.)

## Preview and publish in the container (decision 2026-12-17, ARCHITECTURE rule 7)

The GitHub Actions preview path (review branch → `site-revision` → `site-preview` dispatch →
Wix dev-host URL read from a job log) failed at every hop and duplicated what the container
already does. It is removed. One mechanism for every tenant and every hosting:
- **Preview** is the site's own dev server in the tenant's container (`astro dev` on the working
  copy; proven 2026-12-17: `/`, `/es`, blog, post, city guide, contact, booking slots all 200 with
  live Wix data through the gateway, 0 denials). The dashboard shows it through the sandbox
  Worker's preview route to the owner's signed-in session only. Edits show on reload.
- **Publish** runs in the same container on the owner's press: the dashboard records the approval
  and issues a one-time publish grant (tenant, revision commit, ≤ 10 min, single use) to the
  sandbox; the agent is stopped for the publish; the container checks out the approved commit
  into a clean directory, installs from the lockfile and builds there (never the working copy, so
  what goes live is exactly what the owner approved), then runs the hosting's publish command
  (Wix: `npm run build`, which runs the site's build — Astro build + `wix build` on Susi — then
  `wix release`; platform sites: `wrangler deploy` of the site Worker); the gateway attaches the
  hosting credential only on that hosting's publish routes and only under the grant. Then the
  container pushes the published commit fast-forward to `main` of the tenant's repository (gateway
  push token, own repo only) and the DO reports the outcome to the dashboard, which records commit,
  time, result and URL (or `{previewId, previewUrl}` for a dry-run `wix preview --json`). Rollback
  to commit X = create one new commit on top of the current `main` whose tree is X's tree
  ("Roll back to <short X>"), name that commit in the grant, and publish/push it the same way so
  history stays linear and `main` always equals what is live.
- **Wix CLI API key** is the tenant's Wix hosting credential, sealed in the tenant store
  (`provider=wix, kind=cli_api_key`, secret `{key, accountId}`), like the headless client. It is
  an owner-created account API key in Wix's API Keys Manager with the permission
  **Wix CLI - Git Integration** (Wix CLI for Sites - Git Integration); the owner sets its scope,
  and there is no refresh token or rotation. The owner enters the key and account ID in the Wix
  connect form beside the headless client (or an operator sets them through the OPS_TOKEN
  `POST /api/ops/wix-cli-api-key` route); the dashboard verifies on save with the CLI's own
  read-only account call and stores status/last_error. The gateway injects the key on the
  `manage.wix.com` publish routes exactly as the CLI sends it and keeps it only in the tenant DO's
  memory for the grant's lifetime. The old account-wide user session (refresh token, token
  minting, refresh/rotation/locking and its import script/route) is removed.
- **Wix CLI facts (mapped 2026-12-17, `@wix/cli` 1.2.16, the repo-local CLI; `wix publish` is not
  a command for these sites, `wix release` is; Node >= 24.22.1):**
  - Auth file = `~/.wix/auth/api-key.json` `{token, accountId, userInfo: {userId, email}}`:
    `token` is the raw API key string, `accountId` and `userId` are UUIDs, `email` a string.
    `wix login --api-key <key>` validates the key with `GET
    https://manage.wix.com/_api/account-server/v1/accounts/my_account`, sending the key **raw** in
    `authorization` (no `Bearer`, no `wix-site-id`/`wix-account-id` on that call); the response
    `account {slug, accountId, accountOwner}` fills the file, and old auth files are deleted. No
    token is exchanged or minted from the key: `getAccessToken` returns the key itself,
    `getRefreshToken` throws, and there is no expiry or refresh. No local validation on load:
    preview/release read `api-key.json` and start without calling login, so the container writes a
    schema-valid placeholder (`token` fixed placeholder, real non-secret `accountId`, placeholder
    `userInfo`) and never holds the key.
  - On `wix preview --json` and `wix release` calls the CLI sends the key raw in `authorization`
    and, for a Site project, `wix-site-id: <siteId>` on every request (from `wix.config.json`);
    `wix-account-id: <accountId>` is used only when no siteId is available (account-scoped
    commands). The CLI also sends its own XSRF cookie/header and user-agent.
  - `wix preview --json` calls, all on `manage.wix.com`: `POST
    /_api/wix-code-app-deployments/v1/app-projects/{appId}/app-deployments` and `.../{id}/complete`,
    `GET /_api/app-versions/v1/app-versions/get-latest-production?appId=`, `POST
    /_api/components-overrides/v1/components-override` (JSON body is
    `{"componentsOverride":{"appId":…,…}}`, so the gateway reads the nested `appId`), and presigned
    static uploads (`PUT`/`POST wix-code-file-storage.s3.amazonaws.com`; the preview bucket upload
    is a multipart `POST`). `wix release` runs the preview upload first and then adds `POST
    /apps-release-manager-service-web/apps/release/{appId}/{overrideId}` (the live change), `GET
    /_api/wix-code-app-projects/v1/app-projects/{appId}`, and best-effort source save
    (`POST /_api/headless-business-setup/v1/headless-business/source-upload-url`,
    `.../source-upload/commit` + a response-supplied PUT URL). Telemetry (`panorama.wixapps.net`,
    `frog.wix.com`, Sentry) is off with `DO_NOT_TRACK=1` and denied.
  - Gateway rule: every `manage.wix.com` route and the S3 upload host are denied unless a publish
    grant is live for the tenant; under a grant only the routes above, with `{appId}` equal to the
    tenant's own app id from its connection config. The gateway strips the container's
    `authorization`, `cookie`, `wix-site-id` and `wix-account-id`, then sends the key raw in
    `authorization` with the tenant's own `wix-site-id` (or `wix-account-id` when no site id is
    configured). The key's permission is chosen by the owner in Wix; the gateway's appId check is
    what confines it to the tenant's site. `/oauth2/token` is always denied (API-key auth never
    calls it).
  - Site targeting comes only from `wix.config.json` (appId, siteId); `.wix/build-metadata.json`
    holds absolute paths, so build and release run in the same clean directory.
- **Worker hosting facts (phase 5e, alaguillotine; mapped 2026-12-17, `wrangler` 4.158.0 in the
  site repo, Node 22+):**
  - Publish runs the same clean checkout of the granted commit, `npm ci --prefer-offline`, then
    `npm run build:worker` when `package.json` defines it (alaguillotine: `opennextjs-cloudflare
    build --dangerouslyUseUnsupportedNextVersion`) and otherwise `npm run build`; then
    `npx wrangler deploy` in the same clean directory. `PUBLISH_DRY_RUN=1` runs
    `npx wrangler deploy --dry-run` instead: it makes no Cloudflare API call, never pushes main
    and reports no URL. A live deploy parses the printed public URL, then pushes the commit
    fast-forward to `main` like Wix/platform publishes.
  - Non-secret worker identity comes from `site_connections.config_json`: `workerScript` (the
    one script, e.g. `alaguillotine`), `cloudflareAccountId` (32 hex) and `d1DatabaseId` (UUID).
    The dashboard's workspace tenant entry carries `worker: {script, accountId, d1DatabaseId}`;
    the coordinator validates them into `Tenant.worker_script`, `Tenant.cloudflare_account_id`,
    `Tenant.d1_database_id`, sends them on `ensure` (`TENANT_WORKER_SCRIPT`,
    `TENANT_CLOUDFLARE_ACCOUNT_ID`, `TENANT_D1_DATABASE_ID`), and bootstrap writes them into the
    site role's `workspace.yaml`. The container receives only the non-secret account id (and a
    placeholder `CLOUDFLARE_API_TOKEN`); no Cloudflare credential enters the container.
  - The gateway holds the deploy token as the Worker secret `CLOUDFLARE_DEPLOY_TOKEN` (registry
    `sandbox-cloudflare-worker-deploy-token`, scope **Workers Scripts:Edit + D1:Read + D1:Edit
    (D1 Write)** on account `a56e5e6ad51b52baa84d4c88a26c2161` only; D1 Write is required by the D1 export API, which
    refuses a D1:Read-only token with error 10000), intercepts `https://api.cloudflare.com`, and
    allows exactly these
    `/client/v4/accounts/{accountId}` routes, all confined to the tenant's account id and
    `workerScript`: `GET /workers/services/{script}`; `GET /workers/scripts/{script}/secrets`;
    `GET /workers/scripts/{script}/deployments`; `GET /workers/scripts/{script}/settings`;
    `GET /workers/scripts/{script}/versions/{id}`; `GET /workers/workers/{script}`;
    `POST /workers/scripts/{script}/assets-upload-session`;
    `POST /workers/scripts/{script}/versions` (query `bindings_inherit=strict` included);
    `POST /workers/scripts/{script}/deployments`; `PATCH /workers/scripts/{script}/script-settings`;
    `POST /workers/scripts/{script}/subdomain`; `PUT /workers/scripts/{script}/schedules`;
    `GET /workers/subdomain`; and the account-scoped asset uploads `POST /workers/assets/upload`
    (`?base64=true`) and `POST /workers/assets/upload/{hash}`. Every other Cloudflare API route,
    account or script name is refused (403). The D1 binding and the nine crons travel inside the
    versions request metadata from the repo's own `wrangler.jsonc`; deploy makes no separate D1
    or cron-configuration call beyond `PUT schedules` with those same crons.
  - Grant rule: all deploy routes require a live, non-dry-run publish grant. `GET`s and the
    post-promotion follow-ups (`PATCH script-settings`, `POST subdomain`, `PUT schedules`,
    `GET workers/{script}`) remain allowed after promotion; a successful
    `POST /workers/scripts/{script}/deployments` consumes the grant's `release` half, so a
    second upload/version/deployment with the same grant is refused while the same grant's
    single fast-forward `git push` stays allowed. The two asset-upload routes carry Cloudflare's
    own short-lived upload JWT returned by `assets-upload-session`; the gateway preserves that
    `authorization` header instead of attaching the account token (the container still gets only
    the returned JWT, never the account token).
  - Read-only D1 routes (for preview): all confined to the tenant's configured
    `d1DatabaseId` and account id, all grantless (preview runs outside a publish), all log without
    bodies or the token:
    - `POST /client/v4/accounts/{accountId}/d1/database/{d1DatabaseId}/query`: body JSON
      `{sql, params?}`; SQL must be one read-only `SELECT`/`WITH … SELECT` statement (no writes,
      DDL, PRAGMA, ATTACH, second statement; comments/strings handled by stripping) and params
      scalar; the gateway re-serializes the validated body and attaches the deploy token.
    - `POST /client/v4/accounts/{accountId}/d1/database/{d1DatabaseId}/export`: body strictly JSON
      `{output_format: "polling", current_bookmark?: string}` (unknown keys refused), re-serialized
      and forwarded with the deploy token. Cloudflare returns 202 active with `result.at_bookmark`
      and 200 complete with `result.status == "complete"` and `result.result.{signed_url, filename}`
      (the flat `result.signed_url` shape seen in Cloudflare's Workflows example is accepted too).
      Polling must continue with `current_bookmark` or Cloudflare auto-cancels the export; D1 is
      locked while export runs. The export API needs D1 Write (D1:Read alone fails error 10000).
    - `POST /client/v4/accounts/{accountId}/d1/database/{d1DatabaseId}/export/download` (gateway's
      own hop): body strictly JSON `{url: signed_url}`; the gateway validates the URL is public
      HTTPS (no credentials, no non-443 port, not a denied/platform/private host), then fetches it
      as a plain `GET` with no account token, no cookies, `redirect: manual`, following at most
      three redirects, each re-validated by the same rule. The `signed_url` hostname/redirect
      contract is undocumented (Cloudflare docs/community issue), so the workspace never fetches it
      directly; it posts it to this hop on the configured database. Every other D1 route, database,
      account or script name is refused (403).
  - Preview (implemented in `apps/platform-workspace/platform_workspace/preview_d1.py` and
    `revisions.py`): the alaguillotine Next app reads D1 through
    `getCloudflareContext({async:true})` → `wrangler getPlatformProxy()`, which opens a local
    Miniflare D1 at `<checkout>/.wrangler/state/v3/d1/miniflare-D1DatabaseObject/<hash>.sqlite`.
    The container therefore builds a read-only per-tenant snapshot under
    `<checkout parent>/agent-d1/`: `snapshot.sql` (the downloaded dump), `snapshot.json`
    (exported/fetched times, byte counts, sha256, table count, database id, bookmark) and the
    Miniflare state tree, with `<checkout>/.wrangler` a symlink to it (excluded in
    `.git/info/exclude`; `.next-dev` and the link also excluded from status). Steps: poll the
    export route through the gateway, POST the returned `signed_url` to the gateway download hop,
    point `.wrangler` at a staging directory, run a one-shot `getPlatformProxy()` probe script file
    (not `node -e`: wrangler's proxy fails under ESM eval on Node 22.23.1) to create the hash-named
    SQLite file, import the dump into that SQLite file with Python `sqlite3` `executescript` +
    `PRAGMA quick_check`, then atomically swap staging over the previous snapshot. Nothing is
    written to remote D1: the preview's writes hit only this local copy; the copy lives in the
    tenant's container and is deleted with the workspace/DO snapshot.
  - Worker live lane: `revisions.serve_live`/`fetch_live` (through the existing `/live` routes)
    runs `node ./node_modules/next/dist/bin/next dev --hostname 127.0.0.1 --port <port>` on the
    checkout with `NODE_ENV=development` and `NEXT_TELEMETRY_DISABLED=1`; readiness reads the
    next log case-insensitively (`Ready in …`) and requests `/` (60 s per attempt). `fetch_live`
    rewrites `/_next/...` references to the live mount, including inline RSC payloads, as well as
    the existing root-relative/module rewrites. The static revision lane (`serve()`) still refuses
    worker hosting with a clear sentence; prepare/snapshot still works for release staging.
  - Refresh policy: explicit only. A wake, a first look, or a live server start never exports the
    live D1 (an export locks the database while the site's own crons write). A worker `/live`
    start with no snapshot returns 503 JSON (`code: "snapshot_missing"`, `refresh` route) and the
    dashboard frame shows a refresh-needed document instead of looping on "starting". Refresh is
    requested only by `POST /v1/workspace/d1/refresh` (coordinator forwards it through the Worker;
    the Worker allows `POST /d1/refresh` to the site role with the tenant token; the dashboard
    preview page shows a "Refresh preview data" button for worker sites that calls it), which stops
    the live server (its Miniflare binding holds the old SQLite file open), refreshes the snapshot
    and returns its metadata; the next `/live` request starts the server from the new copy. A
    failed refresh returns 502 with the old snapshot kept and records the attempt in
    `<checkout parent>/agent-d1-attempt.json`.
  - Measurements (offline): a synthetic 137 MiB (144,309,024 bytes; 332,000 rows) SQL dump imported
    through `import_dump` in **2.74 s** into a **144,306,176-byte** SQLite file (quick_check ok),
    so budget roughly 2× the dump (dump + SQLite copy, plus transient WAL/journal during import)
    under `agent-d1`. The real alaguillotine export's wall time, poll count and signed-URL host
    were not measured: the token is `"to create"` and the live D1/crons must stay untouched.
  - Registration (existing worker-hosted site): `POST /api/ops/site-register-worker`
    (`Authorization: Bearer <OPS_TOKEN>`) validates and idempotently writes, with `dryRun` support
    and no Cloudflare/GitHub calls: a `sites` row (`provider: "worker"`, `hosting: "worker"`,
    status `ready`, https `url`, primary `domain`, `domain_status: "active"`, `code_repo`), an
    active `site_connections` row (`provider: "worker"`, `credential: "none"`,
    `secret_sealed: ""`, `site_ref: workerScript`, `config_json` carrying the non-secret
    `workerScript`, `cloudflareAccountId`, `d1DatabaseId`, `domains` array and `branch`), and a
    sealed `site_agents` workspace row via `ensureSiteWorkspace` when missing. Conflicts (site id
    of another customer/other hosting, non-worker connection, workerScript already registered to
    another site) are 409 and never overwritten. Provider `worker` is not EmDash: content
    destinations return null, `connectorFor` refuses it as having no CMS connector, `siteMcpToken`
    returns null, CrawlSEO provisioning skips it and uses the site's own recorded `url`,
    `deleteSiteForCustomer` deletes rows without Cloudflare `deleteSite` (hosting check), the
    platform front install refuses it (`not_a_platform_site`), and `update-sites.mjs` skips it
    even when named explicitly (its own Worker script is not the platform `wh-site-*` engine).
    `cleanConnectionConfig`/`parseStoredConfig` keep arrays of non-empty strings, and the ops
    `site-connection-config` route preserves a stored `domains` array when an edit does not name it.
  - Assumptions / open questions: the signed_url hostname/redirect behaviour and actual export
    latency need one real run once a D1 Write token exists; cron triggers and the D1 database are
    never touched by registration or refresh. `domains` has no dedicated `sites` column (the row
    keeps one primary `domain`); the array lives in `config_json`.
- Removed: the `preview` mode in the site repo's `build.yml`, `POST/GET /api/internal/site-preview`,
  `POST /api/internal/site-revision` and the review-branch sweep, the coordinator's
  `wix-preview` routes and host-side preview. The repo's `build.yml` release stays as a manual
  fallback until container publish is proven, then goes too.
- Removed (platform front release workflow, phase 5a): `.github/workflows/build.yml` (the platform
  `Build front artifact` / `front-publish` workflow), `apps/web/src/lib/front-dispatch.ts`,
  `apps/web/src/lib/front-approval.ts`, `packages/sites/scripts/check-workflow.mjs`, and the
  hosted-workflow release/rollback branches in `site-release.ts` and `site-stage.ts`.
  `site_releases.source` (migration 0060: `container` or `legacy`) now records how a release row
  was built; platform/worker sites release and roll back only through their tenant workspace
  container and are refused before any write or dispatch when no workspace is connected. Rollback
  targets for platform sites must be `container` rows from the site's own repository; Wix sites
  accept matching-repository `legacy` or `container` rows. The Wix site repository's own
  `build.yml` release stays only as the documented fallback for Wix sites (Susi) until her first
  container publish, then goes too.
- Follow-up removal (once container publish is proven on Susi): remove the GitHub release path for
  Wix workspace sites — the legacy non-container release branch in the dashboard — and the Wix
  site repo's `build.yml` release job. No other branch on tenant identity.

## Status (2026-12-17)
- 4a/4b live and proven on a disposable tenant via a real sign-up: project in ~11 s, site ready in
  ~27 s, first crawl + PageSpeed within 3 min (5-minute drain-only CrawlSEO wake), Google refusal
  for foreign/non-existent properties, full deprovision clean. The ten real customers adopted
  (`platform:<id>` projects); 62 test customers deleted.
- Google: interim service account `ada-google-provisioner@helloada-509616`; the user will create a
  weareheadless GCP project + service account; switching is `CRAWLSEO_PLATFORM_GOOGLE_CONNECTION_ID`
  and the dashboard var `GOOGLE_SERVICE_ACCOUNT_EMAIL`. Positive grant still unproven (no matching
  property for a disposable host).
- Content delivery to platform sites moved to step 5.
- 4c live 2026-12-17 20:19Z on Susi: no tenant file on the box (tenants from the dashboard), no
  secret in the container (scan 0/12,799 files), Wix reads via gateway token, writes and ungranted
  `manage.wix.com` refused; preview = her container's dev server through the dashboard frame (7
  routes, 0 site errors); dry-run publish in the container (clean checkout, npm ci, build, `wix
  preview` with the gateway-injected key) produced a working Wix preview in 162 s; www unchanged.
  Versions: dashboard 6708cab2 (de718a5), sandbox 2022dc82, coordinator ac77b9a. Credential: the
  account's existing Wix API key (the narrow "Wix CLI - Git Integration" key lacks the account-level
  app project/version rights `wix release` needs). Open: first real publish (needs
  `GITHUB_PUSH_TOKEN` and the owner's press), then remove the GitHub release path.

## Phases

- **4a CrawlSEO**: tenant route (PUT/DELETE), site route, Google connect with domain match,
  platform `VITALS_SYNC`, first-crawl queueing. Dashboard caller only.
- **4b Dashboard**: provisioning record, queue consumer + sweep, sealed project credential,
  bindings, site-ready / Wix-connected / domain-changed hooks, Google connect screen, owner/ops
  view, deprovision.
- **4c Tenant store and workspace**: `tenant_credentials`, coordinator tenants from the
  dashboard, workspace bearer from the store, Wix via gateway (investigation first), pass-through
  removed, `preview.env`/`tenant.env` gone from the box.
- **4d Proof**: disposable tenant via a real Clerk sign-up (test user), site, CrawlSEO project +
  site + first crawl, Google refused for a foreign property and granted for a matching one
  (if a test property exists; otherwise refusal only), content job end to end, then deprovision
  leaves nothing in any system. Then Susi: disconnect and reconnect Wix, provisioning re-run is a
  no-op, her workspace wakes from the dashboard's tenant list. Retire `cust_disposable_intake`
  and the orphan CrawlSEO projects.

Done when a sign-up with no operator step reaches: site, CrawlSEO project/site with a first
crawl, research scheduled, content job deliverable, workspace (when a repo exists), and the box
holds no tenant file.
