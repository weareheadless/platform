# Acceptance questions

Twenty questions used to grade this reference. A reader who has `docs/dev/` and nothing else should
be able to answer every one of them from these pages. That is the test: if an answer here needs a
file, a shell or a checkout to find, the page that should carry it is incomplete.

The questions mix *locate* (which file, which module) with *explain* (what rule, what happens). Each
answer names the page it comes from, so a miss points at the page to fix rather than at the reader.

## Q1. You need to add an owner-facing HTTP endpoint. What file do you create, and which page lists every handler that already exists?

**Answer:** Add `apps/web/src/app/api/<name>/route.ts`; each exported HTTP method is a handler. The
complete list, generated from those files, is the table in `docs/dev/api/dashboard.md`. Prefixes
group the surface: `/api/ops/*` for operator runbooks and the dashboard's own server actions,
`/api/internal/*` for other platform components and site Workers, `/api/ingest/*` for the collector,
`/api/hub/events` for the hub lane.

**Page:** [api/dashboard.md](api/dashboard.md)

## Q2. Which function opens D1, and which binding must exist for it to work?

**Answer:** `db()` (`apps/web/src/lib/db.ts:5`) is the only connection helper. It reads the `DB`
binding from the OpenNext Cloudflare context and throws when the binding is missing. The binding is
declared in `apps/web/wrangler.jsonc` as D1 database `headless-platform`.

**Page:** [data-model.md](data-model.md)

## Q3. What are the only three things allowed to differ between tenants?

**Answer:** (1) identity — id, display name, repository, Worker, public domain; (2) isolation — D1
rows, R2 prefixes, queue messages, Worker secrets, credential rows; (3) mappings an external app
issued for that tenant, such as its CrawlSEO project/site id and client token
(`project_credentials`). Anything else — a per-tenant config key, env var, release step or rollout
list — is in the wrong layer.

**Page:** [architecture.md](architecture.md), [README.md](README.md)

## Q4. What does a `siteStandard: 1` site refuse to read, and where is that enforced?

**Answer:** It refuses to read page copy, design or code from the CMS. Page copy and design are
code; the CMS is a database of collections only. The check is `findForbiddenCmsReads`
(`packages/sites/src/front-artifact.ts:356`), applied when the build's declared standard is `>=`
`SITE_STANDARD_VERSION`, which is `1` (`:47`). A build declares its standard with `siteStandard` in
`front/package.json`.

**Page:** [site-standard.md](site-standard.md)

## Q5. How do you add a table, and what keeps `data-model.md` correct?

**Answer:** Add `migrations/00NN_name.sql` — migrations are append-only, never edit one that has
applied. For a constraint change use the rebuild pattern (`CREATE x_new` → copy → `DROP x` →
`ALTER TABLE x_new RENAME TO x`), and put indexes in the same file as the table they serve. Apply
locally with `npm run db:local`, then run `npm run docs:extract` and commit the regenerated
`data-model.md` with the migration.

**Page:** [data-model.md](data-model.md)

## Q6. What command proves the generated tables still match the code, and what does it compare?

**Answer:** `npm run docs:check`, which runs `scripts/docs/check-drift.mjs`. It regenerates the
route and table blocks in memory and diffs **both** ways: a route or table that exists in code but
not on the page, and one the page lists that the code no longer has. A mismatch exits non-zero and
prints the `+` / `-` lines.

**Page:** [contributing.md](contributing.md), [README.md](README.md)

## Q7. What does `npm run test:guard` run at the repo root?

**Answer:** First `node --test scripts/docs/drift.test.mjs` (the docs drift check under `node:test`),
then `npm --prefix front run test:guard` (the front guard tests). The root `npm test` runs the guard
first and only then fans out to every workspace's own tests.

**Page:** [contributing.md](contributing.md), [README.md](README.md)

## Q8. Which site job kinds act by id alone, without reading the site first?

**Answer:** `tenant-provision`, `site-create` and `publish-review`. Every other kind reads the site
and returns unless it is `ready`; `first-build` additionally requires a brief and an atomic
`claimFirstBuild`, because a brief alone also matches an imported site.

**Page:** [lifecycles.md](lifecycles.md)

## Q9. A content job run moves through which stages, in order?

**Answer:** `claimed` → `destination_resolved` → `context_read` → `manifest_pinned` →
`generation_submitted` → `generation_settled` → `draft_projected` → `delivered`. The run freezes the
job definition at claim time (`FrozenDefinition`), so a later edit cannot rewrite work in flight.

**Page:** [lifecycles.md](lifecycles.md)

## Q10. Two people press publish for the same site at once. What stops the second press?

**Answer:** `createPublishOperation` (`apps/web/src/lib/publish-operations.ts:280`) refuses when the
site already has an active operation **or** a release still `dispatched`/`running`, before any
operation row, grant or release exists (`:301-326`). The database enforces the same rule with a
partial unique index, `publish_operations_one_active_site`
(`migrations/0044_publish_operations.sql:38`).

**Page:** [lifecycles.md](lifecycles.md), [architecture.md](architecture.md)

## Q11. Which dashboard route receives a packed front artifact, and what does it verify before storing it?

**Answer:** `POST /api/internal/site-front`
(`apps/web/src/app/api/internal/site-front/route.ts`). It receives a packed front artifact and
verifies the live publish grant, the site/repository and the commit tree before storing it.

**Page:** [api/dashboard.md](api/dashboard.md)

## Q12. The composed site Worker receives a request. How does it decide between the engine and the front?

**Answer:** `compose/main.mjs` sends only these prefixes to the engine: `/_emdash`, `/_astro/`,
`/_image`, `/_server-islands`, `/wh-`, `/sitemap`, `/robots.txt`, `/.well-known/`, `/api/forms/`,
`/booking/`. Everything else is answered by the front. `/wh-content-*` is the exception — refused at
the Worker before the engine sees it, because the front calls the content contract in process.

**Page:** [api/engine.md](api/engine.md)

## Q13. Which pages does the front template ship, and what keeps that table honest?

**Answer:** `/`, `/:slug`, `/404`, `/blog`, `/blog/:slug`, `/home`, `/products`, `/products/:slug`
— one route per `front/src/pages/**` file. The table in `api/front.md` is generated from those files
by `npm run docs:extract` and checked by `npm run docs:check`, so adding a page without regenerating
fails the guard.

**Page:** [api/front.md](api/front.md)

## Q14. How does the workspace coordinator identify a tenant, and which role runs on the box?

**Answer:** Every route except `/healthz` calls `require(request)` (`platform_workspace/app.py:665`),
which hashes the presented bearer with SHA-256 and compares it to each tenant's `bearer_sha256` (or
plaintext `token`) in constant time; no header or body can choose a tenant. The app has three roles —
`coordinator`, `site` and `all` — built by the same `create_app`; the box runs `role="all"`.

**Page:** [api/workspace.md](api/workspace.md)

## Q15. How does a sandboxed container reach an LLM, and which providers are tried by default?

**Answer:** It sends the request to `http://llm.internal`, which `LlmGateway` intercepts; only
`POST /v1/chat/completions` and `GET /v1/models` are served. The handler reads the provider key
inside the gateway and never returns it to the container. The default chain is `open-design`,
`opencode`, `commandcode`, `openrouter` (`DEFAULT_LLM_ORDER`, `sandbox/src/outbound-common.ts:95`);
`LLM_CHAIN` overrides it for every tenant identically.

**Page:** [api/gateway.md](api/gateway.md)

## Q16. When may a sandbox container push to GitHub, and with which token?

**Answer:** A read is a smart-HTTP fetch with `GITHUB_READ_TOKEN`, restricted to the tenant's own
repository. A push happens only while a live, unused publish grant exists for that tenant: the
handler verifies the repository, commit and grant purpose, uses `GITHUB_PUSH_TOKEN`, and consumes
the grant after the push.

**Page:** [api/gateway.md](api/gateway.md)

## Q17. How does the evidence provider accept a read from a workspace container, and on which route?

**Answer:** Only on `GET /v1/research-runs/:id`, with `WORKSPACE_GATEWAY_TOKEN` plus
`X-Tenant-Assertion` — an ES256 JWT from the dashboard, audience `evidence`, verified against the
dashboard's JWKS. A run whose `tenantId` is not the assertion's `sub` is `403`, and the read scope
must cover `read`. Every other route takes `PROVIDER_TOKEN`.

**Page:** [api/evidence.md](api/evidence.md)

## Q18. CrawlSEO's platform API takes several tokens. What may each one read?

**Answer:** `PLATFORM_INTERNAL_TOKEN` (the dashboard) reads every route; `COLLECTOR_CRAWLSEO_TOKEN`
reads only the job list; `EVIDENCE_CRAWLSEO_TOKEN` reads only the project registry, a site's context
and a site's pages. An unknown token is `401`. The `/tenants/*` routes are provisioning, dashboard
caller only — the one place a tenant mapping is created.

**Page:** [api/crawlseo.md](api/crawlseo.md)

## Q19. How does a content job get a post written without holding an HTTP request open?

**Answer:** It calls Editorial's `POST /v1/generations`, which answers `202` immediately, then polls
`GET /v1/generations/{request_id}`. Editorial does not keep the request open while the model runs;
the content job's stages (`generation_submitted`, `generation_settled`) drive the wait, and a
generation handoff goes through the queue.

**Page:** [api/editorial.md](api/editorial.md), [lifecycles.md](lifecycles.md)

## Q20. Why can a browser not reach Cicero directly, and who does reach it?

**Answer:** Cicero is not a public site. It runs on loopback `127.0.0.1:8101` and nothing proxies a
public path to it. CrawlSEO reaches it at `CICERO_URL` with the inbound `INTERNAL_SERVICE_TOKEN` plus
the site id in `X-Crawlseo-Site-Id`; the site id is the tenant, not a credential.

**Page:** [api/cicero.md](api/cicero.md)
