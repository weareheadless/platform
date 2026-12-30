# Platform architecture — components, paths, tenant access

Revised 2026-12-16. This is the current, authoritative map: every component, every path between
components, how credentials work, and how a tenant's workspace container reaches the platform.
Evidence (file:line) for the "today" state was gathered read-only on 2026-12-16; the target is what
the work below must make true.

## What this is for

Nothing here is a goal of its own. It exists so three things work, identically and reliably for
every tenant:

1. **The owner workspace** (`OWNER-EXPERIENCE-PLAN.md`): "Does anything need me?" → research and
   evidence → a proposed edit → review → publish.
2. **One website workspace** (`ONE-WEBSITE-WORKSPACE.md`): edit in the tenant's container, preview
   privately, publish the approved version.
3. **One marketing team per business**: specialists investigate and propose, the owner decides,
   and WAH Jobs carries authorized assignments through existing production and verification paths.

An architecture change that does not unblock one of these, or remove a source of mix-ups for them,
waits. The single sequence at the end of this file is the order of work for all three plans.

**Placement.** Customer-facing and stateful-at-request work runs on Cloudflare (high availability).
This box is a development box. What must stay off Cloudflare moves to one clean production box with
nothing else on it; legacy is retired completely, not left running beside the new system.

## One marketing team per business

[Owner decision #41](https://github.com/weareheadless/platform/issues/41) governs the target.
The component inventory below describes existing timers and services. It grants no authority to
choose work. Use the [proposed handoff and disposable tests](MARKETING-TEAM.md) before changing producers.

- WAH owns business facts, accepted stories, the asynchronous owner conversation, one current
  plan with decision history, permissions, assignments and delivery records. The owner sets
  objectives and constraints and decides what proceeds. An answer updates knowledge only.
- CrawlSEO owns evidence, investigations, strategic reasoning, recommendations and outcome
  analysis. The director reconciles competing proposals across channels into one living strategy.
  WAH records the accepted decisions against that reasoning. Neither side keeps a second backlog
  of independently authorized production.
- The copywriter, social media manager and website specialist each discover opportunities,
  challenge priorities, request facts and carry out assigned work. Editorial, Cicero and Site Agent
  (the existing website tools) supply capabilities. Keep their checks. Do not revive the retired
  site-agent service. WAH Jobs coordinates authorized execution through existing queues and
  guarded workflows. A hold is a valid decision. There is no output quota.
- Share context within its authorized business scope. Verify the specific site and destination
  separately for each action. One plan never combines permissions across channels or changes
  the code review, CMS, Publish, rollback or recovery rules below.

## Rules this architecture enforces

1. **One app, many tenants.** A tenant is the customer id. It is a parameter, never a branch in code,
   a config key, a flag or a rollout list. Per tenant there is only identity, isolation (D1, R2,
   container, secrets store) and mappings another app issued (CrawlSEO site id, Cicero brand, Meta
   page). Shell behaviour is identical for every tenant.
2. **One credential per app-to-app connection.** Each caller has its own token at each callee, named
   by the caller (`actor`). No token is borrowed from a tenant, shared under several names, or
   reused across callers. Rotating one caller never touches another.
3. **The callee enforces the tenant.** A shared app never trusts a body field alone: every call from
   tenant context carries a short-lived, signed tenant assertion that the callee verifies.
4. **Untrusted code holds no secret.** A tenant container (agent runs as root, can read anything on
   its disk) receives no platform, provider or cross-tenant credential. Credentials are attached
   outside the container.
5. **Nothing is published without the owner's approval.** Drafts are free. The owner's press in the
   dashboard issues a one-time publish grant for that tenant and that revision; without a live
   grant no publish credential is attached anywhere.
6. **Loopback by default.** A host service binds `127.0.0.1`. Public ingress is an explicit nginx
   server over HTTPS for a Cloudflare caller, and nothing else.
7. **The tenant's container is the tenant's machine.** One container per website does the whole
   loop: edit, preview (the site's own dev server, shown privately in the dashboard), build and
   publish (`wix publish`, `wrangler deploy`, whatever the site's hosting uses). No second build
   system: no preview or release pipeline in GitHub Actions, no host-side preview. The container
   holds no secret; the gateway attaches each credential on its own routes (rule 4), and publish
   routes only under a grant (rule 5). GitHub is the code's remote and history: after a publish
   the container pushes the published commit to `main` through the gateway (write limited to the
   tenant's own repository), so rollback is publishing an earlier commit from the same container.
8. **Content is live data; code is a release.** Canonical: [`SITE-STANDARD.md`](SITE-STANDARD.md). CMS content means **collections**: posts/articles,
   products, listings, FAQs, forms, settings, and **all images** (the media library, page images
   included; only logo/favicon may stay front assets). Page copy (headings, sections, the text of
   home or about pages) is part of the front's code, not CMS fields. A site with no articles or
   products is purely headless: code plus its media library. A site's CMS content (EmDash on platform sites,
   the Wix CMS on Wix sites) goes live when it is published in the CMS. It never needs a build, a
   release or the workspace's publish button, and the front reads it on each request. EmDash keeps
   every revision, so undo restores an earlier revision of one entry, guarded against a newer edit.
   Only code and design (the site repository) go through preview and the owner's publish press
   (rule 7). A code rollback never touches content. A schema change that a code change needs is
   additive and ships with that release (`syncSiteSchema`). Agents never publish content: their
   CMS writes are drafts, which the owner publishes with the CMS's own publish. There is no
   approval that bundles code and content.

   **One website, one CMS.** Content is managed by the owner in EmDash (or the Wix CMS); code is
   written by the AI and is what gets reviewed. A **preview is the full website running the
   unvalidated code against the same live CMS the live site reads**: nothing else. Do not build
   any of these, and remove them where found: held, frozen, snapshotted or staged content for a
   preview or review; a content-only review or preview; platform rules that create, discard or
   delete CMS items (that is the CMS's job); a second content source for preview. If a design
   needs one of them, the design is wrong.

9. **Everything the platform creates carries the owner's id in its name.** The owner is the live
   `sites` or `customers` row in D1; nothing else (no allowlist) decides whether a resource is ours.
   A name outside this table belongs to something the platform did not create and is never touched
   by the reconciler.

   | Service | Resource | Name | Owner |
   |---|---|---|---|
   | Cloudflare | D1 database | `wh-site-<siteId>` | site |
   | Cloudflare | R2 media bucket | `wh-site-<siteId>-media` | site |
   | Cloudflare | Dispatch Worker (namespace `wh-sites`) | `wh-site-<siteId>` | site |
   | Cloudflare | Hosts KV | `<domain>` / `www.<domain>` → siteId; `canonical:<siteId>`; `ops:domain-switch:<siteId>`; `r…`/`w…` review and working labels (expire after 30 min) | site |
   | GitHub | Site repository | `weareheadless/<siteId>-site` | site |
   | Containers | Tenant container (Durable Object) and workspace | `tenant:<workspaceId>`, workspace id = siteId | site |
   | CrawlSEO | Workspace and project | `platform:<customerId>` | customer |
   | CrawlSEO | Site | `siteRef` = siteId; the platform calls it `platform:<customerId>:<siteId>` | site |
   | Editorial | Tenant | customerId (or the `editorial_tenant` a site connection or binding names) | customer |
   | Cicero | Brand (`brands/<brand>/`, `week/<brand>/`, `cicero.db` meta rows) | customerId | customer |
   | Clerk | Organization | Clerk's own id, mapped by binding `clerk_org` (Clerk issues it) | customer |
   | D1 `headless-platform` | Rows keyed by `site_id` / `customer_id` | — | site / customer |

   Only platform-hosted sites (`hosting = 'platform'`) get the Cloudflare and GitHub rows; a Wix or
   worker-hosted site is registered, not provisioned. `siteNames()` (`packages/sites/src/provision.ts`)
   and `siteRepository()` (`apps/web/src/lib/site-repo.ts`) are the only places these names are made.

   The daily reconciler (`apps/web/src/lib/reconciler.ts`, run from the dashboard Worker's cron at
   04:41 UTC) lists these names in Cloudflare, GitHub, CrawlSEO (projects only), Editorial
   (`GET /v1/tenants`), Cicero (`GET /v1/brands`, which Cicero does not serve yet) and the
   dashboard's own D1, and takes the owner from the name. A customer row with no site owns its
   customer-level resources like any other. Editorial and Cicero are report-only: listed and
   quarantined, never deleted by the sweep (an Editorial tenant is deleted with its customer). A name whose owner row is gone is recorded in
   `reconcile_quarantine` and removed through the service's API after 7 days (a GitHub repository is
   archived; a subscription row only once Stripe says it has ended); a live site's missing resource
   is reported, never created. Deletion is off (`RECONCILE_DELETES`) until the owner approves the
   first list; the last run's summary is on the agency monitoring page.

## Components

| # | Component | Runs as today | Owns | Target home |
|---|---|---|---|---|
| 1 | **Dashboard** `headless-platform` Worker, `app.weareheadless.com` | Cloudflare Worker; D1 `headless-platform`, queue `wh-site-jobs`, R2 releases/snapshots | Customers (tenant ids), mappings, jobs, approvals, publishing, the tenant assertion issuer | Cloudflare (as is) |
| 2 | **Workspace coordinator** `headless-platform-api` :3025 | systemd, `/srv/headless-platform/apps/platform-workspace` | Chat turns, revisions, preview lifecycle | Cloudflare: folded into the sandbox Worker/DO |
| 3 | **Tenant sandbox** `headless-sandbox` Worker + `TenantSandbox` DO + one container per tenant | Cloudflare Containers | The tenant's working copy, agent, preview; **the tenant gateway** (outbound handlers) | Cloudflare (as is); gateway is new |
| 4 | **Editorial** :8790 | systemd, `/srv/headless-platform/apps/editorial` | Bilingual articles, City Guides and social copy: research → draft → verify → approval → publish | Cloudflare: Container driven by Workflows, state in D1/R2 (Python and its tests kept) |
| 5 | **CrawlSEO** web :3001, MCP :3006, worker (timers), Postgres | pm2 + systemd + docker, `/SEO/.releases/*/current` | Crawls, search/analytics, findings, weekly research, brand records | Production box (Postgres + crawler) |
| 6 | **Evidence** `wh-evidence` Worker, `evidence.weareheadless.com` | Cloudflare Worker + Workflow + D1/R2 | Market research runs, source manifests | Cloudflare (as is) |
| 7 | **Cicero** :8101 | systemd, `/srv/headless-platform/apps/cicero` | Rendering social media; Facebook/Instagram delivery | Cloudflare: Container driven by Workflows, D1 store, media in R2 |
| 8 | **Site-intel** :3015 | — | Search Console/GA4/crawl portfolio view for operators | **Retired 2026-12-16.** Its view becomes part of the dashboard (agency portfolio, owner-experience phase 7); CrawlSEO keeps crawls fresh itself |
| 9 | **Social cycle** timer | systemd timer | Schedules social posts: copy from Editorial → render/deliver via Cicero | Dashboard job (cron + queue) |
| 10 | **Collector** + **autopilot** timers | systemd timers | Lane records → dashboard ledger; autopilot trigger | Autopilot → dashboard cron; collector retired once lanes report directly |
| 11 | **City Guides** (today REAI/content-platform scripts) | cron, `/srv/content-platform` | Real-estate City Guide pages built from research | A content job type on the platform for the tenant (purpose `guide`), like weekly articles; its market data arrives through the ingestion API. The scripts are retired |
| 12 | `wh-dispatch` + `wh-sites` | Cloudflare | Customer sites on `weareheadless.com`/`.site` | Cloudflare (as is) |
| 13 | **Platform integrations** `wh-integrations` Worker + `TrafficFlow` Durable Object | Cloudflare Worker, SQLite Durable Object; no public URL | Traffic Flow cache and one global daily cap for all hosted sites | Cloudflare (as is) |
| 14 | **Currency conversion** `fx-rates` | Cloudflare Worker, KV, Secrets Store, daily cron | Daily rates and cross-currency estimates at `fx.weareheadless.com` | Cloudflare (as is) |

Platform integrations are reached by hosted sites only through the `INTEGRATIONS` service binding;
`wh-integrations` has no public URL. One integration credential (for example `TOMTOM_API_KEY`) lives
on that Worker, and its cache and daily cap are global, identical for every site, with no tenant id,
flag or list. It must be deployed before any site release that carries the binding.
Every hosted site also gets `FX`, a service binding to the shared `fx-rates` Worker.
The platform owns its [read contract and refresh](dev/api/fx-rates.md) in `fx-rates/`.
Browser and pipeline reads use its production domain. Only that Worker holds the provider and
refresh credentials. It must exist before a release carries the binding.

The production box ends up with CrawlSEO (web, MCP, worker, Postgres) and, out of scope for now, the
REAI listings pipeline and its MCP, which reach the platform only through the ingestion API.

**Retired** (stopped and disabled once their last consumer is moved; files stay on disk):
legacy `site-agent-api` :3014 and its restart broker, `helloada-release` timer, nginx sites
`preview.helloada.app`, `preview-origin.helloada.app`, `preview.astridrincon.com`, the `/v1/` route on
`api.helloada.app`, the `helloada` Worker, `social-cycle-api` (a `next dev` copy of CrawlSEO on
:3020), the stray Cicero on :8152, nginx `opencode-internal` :8100, ad-hoc listeners on
3012/8123/8191/8199/8877/8914/8917/8918/18077, Ada (chat, OpenCode, feed and prune timers, the
`/ada/` routes), `oceanicvibes-admin` and its `api.oceanicvibes.com` routes. REAI's public routes on
`static.casamigo.net` are locked down (dead upstreams removed, unauthenticated routes closed).

## Paths and credentials (target)

Every row is one connection with one credential. "Tenant assertion" = rule 3.

| Caller → callee | Transport | Credential (callee-side identity) | Tenant scoping |
|---|---|---|---|
| Dashboard → Editorial | `https://editorial.helloada.app/v1` | `EDITORIAL_TOKEN` → actor `platform-worker`, read+write (+publish/approve only on the owner's press) | tenant in body; all tenants |
| Dashboard → CrawlSEO | `https://crawlseo.helloada.app/crawlseo/api/internal/platform/*` | `PLATFORM_INTERNAL_TOKEN` → actor `platform` | mapping site id |
| Dashboard → Evidence | `https://evidence.weareheadless.com` | `EVIDENCE_PROVIDER_TOKEN` → `PROVIDER_TOKEN` | tenant in body |
| Dashboard → coordinator | `https://workspace.weareheadless.com` (Worker) → coordinator | one app token `WORKSPACE_TOKEN` (replaces per-site tokens in D1 `site_agents`) | tenant in path |
| Dashboard → Cicero | `https://cicero.helloada.app/v1` (new, HTTPS, nginx) | `CICERO_TOKEN` → actor `platform-worker` | tenant in body |
| Coordinator → sandbox Worker | `headless-sandbox` workers.dev | `SANDBOX_TOKEN` | tenant in path |
| Evidence → Dashboard / CrawlSEO | HTTPS | `PLATFORM_INTERNAL_TOKEN` (own actor at each) | tenant in body |
| CrawlSEO → Editorial | loopback :8790 | actor `crawlseo`, read+write | tenant in body |
| City Guide lane → Editorial | loopback :8790 | actor `reai-city-guide` | its mapped tenant |
| Social cycle / dashboard job → Cicero | loopback :8101 | actor `social-cycle` | tenant in body |
| Cicero → CrawlSEO brand | loopback **:3001** | actor `cicero` | mapping site id |
| Site-intel → CrawlSEO | loopback :3001 | actor `site-intel` | mapping site id |
| Collector / autopilot → Dashboard | HTTPS | `INGEST_TOKEN` / `OPS_TOKEN` (header from a file, not argv) | — |
| **Tenant container → any platform service** | **only through the tenant gateway** (next section) | none in the container | **signed tenant assertion** |

Shared-secret aliases (`INTERNAL_SERVICE_TOKEN`, `SITE_INTEL_INTERNAL_TOKEN`,
`HELLOADA_PROVISIONING_TOKEN`) are replaced by per-caller entries in a token registry at each callee,
the way `EDITORIAL_TOKENS` already works: token → `{actor, scopes, tenants}`. CrawlSEO and Cicero
gain the same registry.

## Tenant access: the gateway

Today a tenant container has unrestricted internet, no platform tools, and holds secrets it should
not: the shared AI-provider key (seeded into its OpenCode database) and the organisation-wide GitHub
deploy key. Target, built on Cloudflare Containers outbound interception
(developers.cloudflare.com/containers/configuration/outbound-traffic):

```
 tenant container (no secrets)          TenantSandbox DO + outbound handlers (Worker, trusted)
 ─────────────────────────────          ─────────────────────────────────────────────────────
 platform MCP tools ── http://platform.internal ─┐
                       http://crawlseo.internal ─┤  props = {tenant} fixed at container start
                       http://editorial.internal ┤  route allowlist per service, method check
                       http://cicero.internal ───┤  mints tenant assertion (aud = service, 5 min)
                       http://evidence.internal ─┤  attaches gateway app token, redirect: manual
 OpenCode model calls ─ http://llm.internal ─────┤  provider chain + keys live here only
 git ───────────────── https://github.com ───────┤  read-only org token; gateway allows the tenant's repo only
 npm / webfetch ─────── https://* (GET/HEAD) ────┘  public internet only; private ranges and
                                                    platform hosts denied
```

- The container starts with `enableInternet: false`. Only intercepted HTTP(S) leaves it; DNS resolves
  only intercepted names; other protocols are denied. The entrypoint trusts the ephemeral CA.
- The handler's tenant comes from `props` set by the DO, never from the request. Every call to a
  platform service carries a tenant assertion: a JWT signed by the dashboard's key
  (`iss` platform, `sub` tenant id, `aud` service, `scope`, `exp` ≤ 5 min), verified by the callee
  against the dashboard's JWKS. The gateway's own app token proves the caller is the gateway; the
  assertion proves which tenant. A request naming another tenant fails at the callee.
- Scopes from a container are `read` and `write` (drafts, renders, research requests). `approve`
  never; `publish` only while a dashboard-issued grant for this tenant is live (owner's press,
  one revision, minutes, single use): then the gateway attaches the site's hosting credential
  (Wix CLI API key, the site Worker's deploy token) on that hosting's publish routes only.
- **Agent tools:** one MCP server (`platform`) shipped in the image and registered in the turn's
  `opencode.json`. Tools for CrawlSEO (site, search, crawl issues, findings), Editorial (create and
  read drafts, social copy), Cicero (render previews), Evidence (research runs) and the platform
  (owner context, jobs). The tenant is never a tool argument. The MCP server holds no secret.
- **AI calls:** OpenCode uses a provider with base URL `http://llm.internal`; the gateway applies the
  same ordered chain as Editorial (`opencode, commandcode, openrouter`) and keeps the keys. Keys are
  removed from tenant OpenCode stores and snapshots.
- **Git:** HTTPS with fine-grained tokens for the org's site repositories (read; push only under a publish grant, to `main` of the tenant's own repository), held by the gateway and never by the container; the gateway's route check limits each tenant to its own repository (no GitHub App: fewer dependencies). The org-wide deploy key is removed from images, bootstrap and snapshots.
- **Site credentials** (`preview.env`, Wix keys): read from the tenant's isolation store by the
  gateway and attached for their own host (e.g. `www.wixapis.com`), instead of living on the
  container's disk. This is isolation, not shell config.

## Credentials: one place, one owner, one way to rotate

Today credentials live in ~30 env files, per-Worker secrets, a host YAML, tenant `preview.env` and
`tenant.env` files, Cicero's SQLite, git remotes and copies on container disks, often the same value
under several names. Target: every credential is in exactly one of three places, listed in one
registry, and nothing else holds a copy.

| Class | What | Single home | Who can read it |
|---|---|---|---|
| **Platform** | app-to-app tokens (one per connection), AI provider keys, GitHub fine-grained tokens (read for the gateway, code for the dashboard), Meta app secret, Stripe, Clerk, Cloudflare API tokens, tenant-assertion signing key, the tenant-store master key | **Cloudflare Secrets Store** (account level), bound by name to the Workers that use them. AI provider keys sit behind **AI Gateway** (BYOK from the store) so every model call, Editorial's, Evidence's and the workspace gateway's, uses one provider chain and one set of keys | only the bound Workers; values are not readable back through the API or dashboard |
| **Tenant** | credentials an external app issued for one tenant: Wix API key or headless OAuth client, Meta user/page tokens, Google/Microsoft OAuth for mail and calendar, CrawlSEO project token. Google Search Console/GA4 grants are the exception: they live in CrawlSEO (its encrypted `GoogleConnection`/`IntegrationGrant`), because CrawlSEO is the only app that calls those APIs; the dashboard only starts and shows the connection | **dashboard tenant credential store**: `site_connections` generalised to one row per (tenant, provider), sealed with AES-GCM under the master key, status/verified/last-error kept beside it. The owner connects in the dashboard; nobody pastes a tenant credential into a file | the dashboard, and the tenant gateway for that tenant only (it attaches the credential for its own host). Never a container, never a box file |
| **Derived** | tenant assertions, GitHub installation tokens, AI Gateway request tokens | minted on demand, minutes long | the one request they were minted for |

- **Registry.** `docs/CREDENTIALS.md` lists every credential: name, class, owner app, consumers,
  scopes, rotation command, last rotated. A check fails CI and the host audit when a credential-
  shaped value appears anywhere else (repo, env files, git remotes, unit files, argv, logs,
  container images or snapshots).
- **Rotation is one command per credential**: write the new value to its home, switch every
  consumer, verify each, revoke the old one, record it in the registry. No consumer keeps a copy,
  so rotation never chases files.
- **Box services** (CrawlSEO, City Guide lane) are the only exception while they stay off
  Cloudflare: each gets one root-only env file written by the rotation command from the registry,
  never edited by hand, and holding only its own tokens.
- **Migrated in:** Cicero's Meta tokens, the coordinator's tenant `preview.env`/`tenant.env`, the
  plaintext `project_credentials` tokens, D1 `site_agents` per-site tokens, `/SOCIAL/configs/*`,
  `host-credentials.yaml`, the shared GitHub token. Each is deleted from its old place once its
  consumer reads from the new home.

## Cicero on Editorial's model

Keep what only Cicero does (rendering, Meta delivery, per-brand Meta credentials); adopt Editorial's
operating model: `CICERO_TOKENS` registry (actor, scopes, tenants) and tenant assertions; tenant =
customer id with Cicero's own tenant → brand mapping (no folder-name guessing, no auto-created
brands); durable SQLite store of renders, publications, events and receipts; a hash-bound approval
gate — publish requires `publish` scope and an approval recorded for the exact render hash; draft
by default; the same ordered provider chain; delivery adapters (`facebook_page`, `instagram`) with
capability reporting; HTTPS ingress for the dashboard; media at one working public URL.

## Host hygiene (part of the target)

Editorial and Postgres bind `127.0.0.1`; CrawlSEO web runs `NODE_ENV=production` and the MCP runs
the current release; Cicero reads brands from production CrawlSEO (:3001); no literal secrets in
nginx; no credentials in git remotes or argv; secret backups are removed after rotation; UFW allows
22, 80, 443 and Tailscale only; one checkout per running service.

## One sequence for all three plans

This is the order of work for this file, `ONE-WEBSITE-WORKSPACE.md` and `OWNER-EXPERIENCE-PLAN.md`.
Each step says which product outcome it serves. Each is proved on the disposable tenant
(`cust_disposable_intake`) or our own (`weareheadless`), then reaches every tenant by changing the
template and running the fleet mechanism once. Standing check throughout: every Monday's research
and articles complete unattended, verified, for every tenant.

| # | Step | Serves | Gate |
|---|---|---|---|
| 1 | **Clean slate.** Portfolio served by the dashboard; site-agent, helloada, Ada, oceanicvibes-admin, social-cycle-api, strays retired; REAI public routes locked; loopback binds; Cicero reads production CrawlSEO; stale tokens, nginx literal, git credential rotated; one checkout per running service | removes mix-ups for all three | marketing portfolio live; nothing calls a retired port for 24 h; `ss -tlnp` matches this file |
| 2 | **Tenant gateway + signed tenant assertions.** Container without internet or secrets; credentials, AI keys, per-repo GitHub tokens and the tenant's Wix credentials attached by the gateway | workspace (closes its check C, credential delivery) | disposable container: no secret on disk; cross-tenant call refused; Wix preview marker for two isolated identities; a normal design turn still passes |
| 3 | **Credentials centralised.** Secrets Store + AI Gateway for platform credentials; tenant credential store in the dashboard; `CREDENTIALS.md` registry and the leak check; every listed source migrated in and deleted | one way to hold and rotate every credential, for every tenant | the leak check is clean on the box, repos and a container snapshot; each credential rotates with its one command |
| 4 | **Tenant from zero.** The product is the headless platform site (a Worker on `wh-sites`); Wix is only an optional connector for owners who keep a Wix site. (a) **Automatic at sign-up, no credentials needed:** the dashboard creates the customer and its platform site, then CrawlSEO's project and site through a platform-caller provisioning route (replacing the legacy-only `/api/internal/projects/provision`), writes the `crawlseo_project`/`crawlseo_site`/`editorial_tenant` bindings, queues the first crawl and PageSpeed run; weekly research starts on its own (`crawler_assumed` scope until the owner speaks); the workspace (repo + container) is provisioned with the site. (b) **Owner connections, each optional, all from the dashboard:** Google Search Console and GA4 either by adding the platform's service-account address to their property (works today, no Google review) (sign-in with Google comes later, its own step); Meta; GitHub; and, only for an owner who keeps one, Wix. A property is accepted only when it proves it belongs to the tenant's own verified domain (GSC `sc-domain:`/URL-prefix match; GA4 data-stream URL match), because one service account can see every owner's shared property. (c) **Proof:** a brand-new disposable tenant goes from sign-up to its live platform site, crawl, findings, research, a draft and an edit in its workspace with no operator step, and connects Google by itself through the service-account path. Then the optional Wix connector: Susi's Wix connection is removed from the platform (her live site's deployment untouched) and reconnected as an owner would; atelier connects with its own, different Wix credentials | every tenant starts the same way and connects its own data itself; isolation proven | no operator step anywhere; each connection reaches only its own tenant's site/property; a property or Wix site id of another tenant is refused; no tenant credential on any container disk |
| 5 | **Every website on weareheadless** (spec `WEBSITES-ON-PLATFORM.md`). astridrincon.com, oceanicvibes.com, inmersionfreediving.com, superincompetence.com, casamigo.net (legacy site-agent/HelloAda Workers), alaguillotine.com / fuckyouelon.net (own Next.js Worker) and `atelier-headless` (repo `weareheadless/atelier-headless`, today a Wix-hosted headless build; it becomes atelier-harmonie.com at the domain switch) become platform sites on `wh-sites` with one migration mechanism, the same for each; then the `helloada`, `helloada-*`, `susi-*`, `oceanicvibes`, `alaguillotine` Workers and the legacy Payload pipeline are deleted. Not touched: the atelier-harmonie.com Wix Editor site, managed through wix-bridge until the domain moves to the headless build. Test sites are already deleted Content jobs deliver to platform (EmDash) sites too: a platform-site destination beside Wix, found missing by the step 4 proof (2026-12-17). | one architecture serves every website; owners edit again (site-agent is stopped) | each domain served by `wh-dispatch` with content, media, URLs and SEO tags identical; owner edits through the workspace; no legacy Worker left |
| 6 | **Workspace acceptance** under rule 8 (`ONE-WEBSITE-WORKSPACE.md` "Final handoff"): A code rollback that cannot half-happen; B guarded single-entry content revert; C retired (proven in 4c); D one code-only release cycle on a disposable site through the container path | workspace | A, B, D pass; the mixed code+content approval path is removed **Done 2026-12-18:** A, B, D PASS; mixed approval removed; agent drafts in "needs you" (dashboard fec88a5, platform c9c65db; evidence `/home/admin/.cache/opencode-tmp/opencode/step6d/`). |
| 6b | **Developer documentation** (`docs/dev/`, one entry point `docs/dev/README.md`): the official reference a coding AI reads first to know where everything is, what it does and how to propose a change in the right layer. Contents: system map (every service, repo, checkout, port, Worker, bucket, database and who owns it); architecture and the rules above; the site standard; data model (D1 tables, collections, per-site stores); every API contract with auth, request/response and errors (dashboard public and internal routes, `/api/internal/site-front`, staged assets, forms, content-v2, gateway, sandbox/coordinator, CrawlSEO platform routes, Editorial, Evidence, Cicero, publication inventory, ingestion); lifecycles end to end (sign-up → site → first build → edit → preview → press → release → rollback, domain switch, mail forwarding, content jobs); deploy and release paths per component; credentials registry pointer; glossary. Contracts and schema are generated from code where possible, with a check that fails when code and docs drift. Plans and specs (`*-PLAN.md`, `ONE-WEBSITE-WORKSPACE.md`, `STAGED-ASSETS.md`, …) stay as decision history, linked from the reference, never the place to learn current behaviour | every coding AI and operator, all three plans | a fresh coding AI given only `docs/dev/` answers a fixed set of locate/explain questions (where is X, what calls Y, how does Z publish) correctly and places a sample change in the right layer; the drift check passes and fails on a deliberate mismatch |
| 7 | **Platform tools in the container** (one MCP server: CrawlSEO, Editorial, Evidence, Cicero previews, owner context) | owner journey "research → proposed edit" | the agent answers from its tenant's findings and drafts an edit and an article for that tenant only |
| 7b | **Publication inventory API** (provider contract `PUBLICATION-INVENTORY.md`): scoped read-only list of what each site has published, through the site connector, with snapshot-stable pages, body digest, revision, locale group, lifecycle status and explicit completeness | content platform (coverage for Editorial and every consumer) | a consumer pages one snapshot of a platform site and of Susi; completeness is reported, never implied; another tenant is refused |
| 8 | **Owner experience phases 0–3** (audit, decision model, prototype, first working slice) on those tools | owner workspace | as in `OWNER-EXPERIENCE-PLAN.md` §7 |
| 9 | **Sign in with Google.** One platform OAuth client under the weareheadless brand (redirect to app.weareheadless.com), the full connect flow built into the owner experience and used in Google's testing mode (≤100 test users); then submitted for verification with the privacy policy and terms on weareheadless.com, the verified domain, scope justifications and a demo video of the working flow | owners connect Google in one click instead of adding an address | a test owner connects GSC and GA4 by signing in, the domain check holds, the grant lands in CrawlSEO; Google approves the app |
| 10 | **Cicero on Editorial's model, on Cloudflare**; social becomes a dashboard job with owner approval | content platform (Posts) | disposable brand: render → approval → draft publish → receipt; media URLs resolve |
| 10b | **Staged asset delivery** (`STAGED-ASSETS.md`): immutable hash-addressed blobs in the site's R2, pre-staged through the gateway (streamed PUT or multipart), committed by a small manifest under the single-use grant, served same-origin at `/_assets/<blake3>`, invisible until referenced, rollback and retention; front-release dependency for the first managed Costa Atlas staging | every platform site's front | a 60 MB+ set stages, commits under one grant and rolls back; an unreferenced blob is 404 on every route; nothing buffers a whole file |
| 11 | **Ingestion API.** One public, versioned weareheadless API for external scripts to push data (first: REAI market and listings data): one credential per source in the registry, tenant named per request and checked, idempotent batches with content hashes, dated records stored as evidence that research and content jobs can cite | external data reaches every tenant's research and jobs one way | REAI pushes a week of market data; a City Guide job cites it; a source cannot write to a tenant it is not allowed |
| 12 | **Off the box.** Editorial and Cicero as Containers driven by Workflows (AI Gateway carries long calls when they stream: 848 s verified 2026-12-16; OpenCode Go itself cuts non-streaming calls at 600 s, so every call streams); coordinator into the sandbox Worker; City Guides as a content job; autopilot as a dashboard cron; collector retired; CrawlSEO on a clean production box | reliability for all three | this box can be switched off without any customer or owner effect |
| 13 | **Owner experience phases 4–8** | owner workspace | as in `OWNER-EXPERIENCE-PLAN.md` §7 |

**Status 2026-12-16.** Step 1 done: site-agent, Ada, oceanicvibes-admin, site-intel, social-cycle-api, helloada release timer and restart broker, FTP and 11 stray listeners stopped; 12 test Workers and their queues deleted; preview/opencode-internal/oceanicvibes/chat vhosts disabled; Editorial and Postgres on loopback; firewall 22/80/443 (+ Tailscale proxy); portfolio served by the dashboard (CrawlSEO `58b111d`, platform token only); credentials out of git remotes and argv. Left: delete rotation backups after a clean day; the front's new default endpoint ships with the next normal front release; seven CrawlSEO routes that only legacy site-agent called (provisioning, connector credentials, legacy budget import) are removed in step 3. Step 2 done and live (2a lockdown, 2b tenant assertions; `/srv/headless-platform/docs/TENANT-GATEWAY.md`); open items carried: disposable CrawlSEO positive case (step 4), key rotation drill (step 3), Wix pass-through (step 4).

Out of order only for a live regression. New ideas are recorded and slotted here, not started.

## Step 11 inputs (collected, not started)

Listings source `srv-content-platform`, 2026-12-18. Source docs:
`/srv/content-platform/docs/listing-pipeline-implementation.md` and `listing-pipeline-contract-repair.md`.

What the source already provides:
- **Identity:** a protected `dev_slug` and a monotonic revision ID per slug.
- **Languages:** one frozen publication carries both EN and ES.
- **Prices:** a project's "From" price and a unit's asking price are distinct; unknown is null.
- **Location:** a place-level pin or none. Never infer an exact location.
- **Rentals:** a separate stream.

What it does not provide yet: a neutral media manifest, a price observation date, a normalized
neighbourhood, or a withdrawal event.

Consumers: Costa Atlas (lead `ses_dad3ebbb0ffefbRZx46pUSfLuj`). The contract announcement goes to
that lead and to the pipeline lead `ses_da9bc45d4ffeTPjnaMy1BDVjeE`.

Platform gaps to close as additive schema, the same for every site (sent to Costa Atlas 2026-12-18):
- source + external ID;
- locale pairing;
- price min/max and observed date;
- location precision;
- an availability/withdrawal state set (withdrawn answers 410 or redirects);
- media by URL + hash.

Step-11 listing ingestion targets the generic `listings` collection (keyed by `source_id` per
locale), not `products`. The shared `site/seed/base.json` now defines `listings`, `places`,
`signals` and `datasets` for every site (hidden, non-routable, empty where unused); EN and ES
rows of one listing share a `translation_group` and `source_id`, and the content-v2 filter
fields (`town_slug`, `price_from`, `currency`, `delivery_status`, `bedrooms_min`) plus
`source_id` are indexed. `products` remains the commerce/service catalogue. See
`docs/CONTENT-V2.md`.
