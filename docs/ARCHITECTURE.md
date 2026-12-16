# Platform architecture — components, paths, tenant access

Revised 2026-12-16. This is the current, authoritative map: every component, every path between
components, how credentials work, and how a tenant's workspace container reaches the platform.
Evidence (file:line) for the "today" state was gathered read-only on 2026-12-16; the target is what
the work below must make true. `TARGET-ARCHITECTURE.md` (shapes and cadence) still holds;
`INVENTORY-2026-12-10.md` is superseded where it disagrees with this file.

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
5. **Nothing is published without the owner's approval.** Drafts are free; publish and approve
   are scopes that only the dashboard (on the owner's press) holds.
6. **Loopback by default.** A host service binds `127.0.0.1`. Public ingress is an explicit nginx
   server over HTTPS for a Cloudflare caller, and nothing else.

## Components

| # | Component | Runs as | Owns | Status |
|---|---|---|---|---|
| 1 | **Dashboard** `headless-platform` Worker, `app.weareheadless.com` | Cloudflare Worker; D1 `headless-platform`, queue `wh-site-jobs`, R2 releases/snapshots | Customers (tenant ids), mappings, jobs, approvals, publishing, the tenant assertion issuer | Current |
| 2 | **Workspace coordinator** `headless-platform-api` :3025 | systemd, `/srv/headless-platform/apps/platform-workspace` | Chat turns, revisions, preview lifecycle | Current |
| 3 | **Tenant sandbox** `headless-sandbox` Worker + `TenantSandbox` DO + one container per tenant | Cloudflare Containers | The tenant's working copy, agent, preview; **the tenant gateway** (outbound handlers) | Current; gateway is new |
| 4 | **Editorial** :8790 | systemd, `/srv/headless-platform/apps/editorial` | Bilingual articles and social copy: research → draft → verify → approval → publish | Current |
| 5 | **CrawlSEO** web :3001, MCP :3006, worker (timers), Postgres | pm2 + systemd + docker, `/SEO/.releases/*/current` | Crawls, search/analytics, findings, weekly research, brand records | Current |
| 6 | **Evidence** `wh-evidence` Worker, `evidence.weareheadless.com` | Cloudflare Worker + Workflow + D1/R2 | Market research runs, source manifests | Current |
| 7 | **Cicero** :8101 | systemd, `/srv/headless-platform/apps/cicero` | Rendering social media; Facebook/Instagram delivery; per-brand Meta credentials | Current; rebuilt on Editorial's model (below) |
| 8 | **Site-intel** :3015 | systemd | Audits, recrawl sweep | Current |
| 9 | **Social cycle** timer | systemd timer | Schedules social posts: copy from Editorial → render/deliver via Cicero | Current; becomes a dashboard job (phase E) |
| 10 | **Collector** + **autopilot** timers | systemd timers | Lane records → dashboard ledger; autopilot trigger | Current |
| 11 | **City Guide lane** (REAI/content-platform) | cron + pm2, `/srv/content-platform` | Real-estate City Guides through Editorial | Current lane, own caller token |
| 12 | `wh-dispatch` + `wh-sites` | Cloudflare | Customer sites on `weareheadless.com`/`.site` | Current |

**Retired** (stopped and disabled once their last consumer is moved; files stay on disk):
legacy `site-agent-api` :3014 and its restart broker, `helloada-release` timer, nginx sites
`preview.helloada.app`, `preview-origin.helloada.app`, `preview.astridrincon.com`, the `/v1/` route on
`api.helloada.app`, the `helloada` Worker, `social-cycle-api` (a `next dev` copy of CrawlSEO on
:3020), the stray Cicero on :8152, nginx `opencode-internal` :8100, ad-hoc listeners on
3012/8123/8191/8199/8877/8914/8917/8918/18077. Outside the platform and decided separately: Ada
(chat, feed), `oceanicvibes-admin`, REAI admin routes on `static.casamigo.net`.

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
 git ───────────────── https://github.com ───────┤  GitHub App token limited to the tenant's repo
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
- Scopes from a container are `read` and `write` (drafts, renders, research requests). Never
  `publish` or `approve`: those stay with the dashboard and the owner's press.
- **Agent tools:** one MCP server (`platform`) shipped in the image and registered in the turn's
  `opencode.json`. Tools for CrawlSEO (site, search, crawl issues, findings), Editorial (create and
  read drafts, social copy), Cicero (render previews), Evidence (research runs) and the platform
  (owner context, jobs). The tenant is never a tool argument. The MCP server holds no secret.
- **AI calls:** OpenCode uses a provider with base URL `http://llm.internal`; the gateway applies the
  same ordered chain as Editorial (`opencode, commandcode, openrouter`) and keeps the keys. Keys are
  removed from tenant OpenCode stores and snapshots.
- **Git:** HTTPS with a GitHub App installation token limited to the tenant's repository, minted per
  container start. The org-wide deploy key is removed from images, bootstrap and snapshots.
- **Site credentials** (`preview.env`, Wix keys): read from the tenant's isolation store by the
  gateway and attached for their own host (e.g. `www.wixapis.com`), instead of living on the
  container's disk. This is isolation, not shell config.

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

## Work order

Each phase is proved on a disposable tenant (`cust_disposable_intake`) or our own (`weareheadless`),
then reaches every tenant by changing the template and running the fleet mechanism once.

| Phase | Outcome | Gate |
|---|---|---|
| A · Hygiene + legacy | Portfolio served by the dashboard (CrawlSEO route accepts the platform caller); site-agent and other retired surfaces stopped; loopback binds; Cicero → :3001; stale tokens, nginx literal and git credential rotated | marketing site portfolio live; nothing calls retired ports for 24 h |
| B · Tenant assertions | Dashboard issuer + JWKS; verification in Editorial, CrawlSEO, Cicero, Evidence; token registries at CrawlSEO and Cicero | a wrong-tenant assertion is refused by each service |
| C · Gateway | `enableInternet: false`, outbound handlers, CA trust, `llm.internal`, per-repo GitHub tokens, public GET egress; secrets purged from images and snapshots | disposable container: no secret on disk, tools reach each service, cross-tenant call refused, a normal design turn still passes |
| D · Platform MCP | Tool catalogue in the image and `opencode.json` | the agent answers a CrawlSEO question and creates an Editorial draft for its own tenant |
| E · Cicero rebuild | Editorial-model Cicero; social cycle becomes a dashboard job with owner approval | disposable brand: render → approval → draft publish → receipt |
| F · Ingress consolidation | Dashboard reaches the workspace through `workspace.weareheadless.com`; per-site tokens leave D1 | no Worker calls `api.helloada.app` |
