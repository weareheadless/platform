# Operations

Deploying, migrating, configuring and verifying the dashboard. The rules here are the ones that
have already caused a live incident: a migration is append-only, a secret is read from a file and
never typed, `wrangler deploy` turns off the `workers.dev` hostname, and a publish is not a deploy.

## Deploy order

From the repo root. The Worker's config lives in `apps/web`, so every `wrangler` call needs
`--config apps/web/wrangler.jsonc`.

```bash
# 1. schema first — a Worker that reads a column the remote D1 does not have fails at request time
npx wrangler d1 migrations apply headless-platform --remote --config apps/web/wrangler.jsonc
npx wrangler d1 execute headless-platform --remote --config apps/web/wrangler.jsonc --file=seed/customers.sql

# 2. secrets (each value read from a file, never from a shell argument)
npx wrangler secret put OPERATOR_PASSWORD_HASH --config apps/web/wrangler.jsonc
npx wrangler secret put SESSION_SECRET --config apps/web/wrangler.jsonc
npx wrangler secret put INGEST_TOKEN --config apps/web/wrangler.jsonc
npx wrangler secret put PLATFORM_INTERNAL_TOKEN --config apps/web/wrangler.jsonc

# 3. build, then deploy
cd apps/web && npx next build --webpack && npx opennextjs-cloudflare build && cd -
npx wrangler deploy --config apps/web/wrangler.jsonc

# 4. `wrangler deploy` disables the workers.dev hostname; re-enable it
curl -X POST -H "authorization: Bearer $CLOUDFLARE_API_TOKEN" -H 'content-type: application/json' \
  -d '{"enabled":true}' \
  "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/scripts/headless-platform/subdomain"
```

The order matters: migrate before deploy, deploy before re-enabling the subdomain, and never run a
site publish and a deploy at once — a publish reads the Worker it started against.

`next build` runs `prebuild` (`apps/web/package.json:8`), which bundles the studio island and
resolves `gsap` from `front/node_modules`. A deploy worktree without the `front` workspace
installed fails there; install it or copy the gitignored outputs
(`apps/web/public/studio-character.js`, `apps/web/public/brand/brand-mark-*.png`).

The custom domain is attached once through `accounts/{id}/workers/domains` (PUT `hostname`,
`service`, `zone_id`). The `routes` block (`apps/web/wrangler.jsonc:78`) fails with a token that
lacks Workers Routes; the domains API is the supported path. Never add a CNAME to `*.workers.dev`
instead — a proxied CNAME answers 522.

## Local

| Command | Effect |
| --- | --- |
| `npm run dev` | `next dev --webpack` in `apps/web`, after `predev` builds the studio island |
| `npm run kit:fields` | regenerates `front/src/kit/collection-fields.json` from `site/seed/base.json` |
| `npm run db:local` | applies `migrations/*.sql` to the local D1 (`apps/web/.wrangler/state`) |
| `npm test` | runs the docs drift guard, then every workspace's tests |
| `npm run typecheck` | `tsc --noEmit` per workspace |
| `npm run lint` | per workspace; `apps/web` lints `src`, `tests`, `scripts` and `worker.mjs` |

`db:local` uses `--persist-to apps/web/.wrangler/state`, so the local database survives a restart
and is not shared with the remote one. `db:remote` is the same command with `--remote`.

## Migrations

Migrations are append-only: a change ships as a new `migrations/NNNN_name.sql`, and
`apps/web/wrangler.jsonc:86` points `migrations_dir` at the directory. Never edit a migration that
has been applied anywhere — the local state, the deployed D1 and every other checkout would then
disagree about the same file name.

Allowed in one file: `CREATE TABLE`, `ALTER TABLE … ADD COLUMN`, indexes, and the rebuild pattern
(`CREATE x_new` → copy → `DROP x` → `ALTER TABLE x_new RENAME TO x`). `DROP COLUMN` and
`DROP TABLE` are used, but they are irreversible. The effective schema after replay is generated
into [data-model.md](data-model.md); `npm run docs:extract` refreshes it and `npm run docs:check`
fails when it is stale.

## Bindings

Everything the Worker can reach is declared in `apps/web/wrangler.jsonc` and read through
`setting()` / `requireSetting()` (`apps/web/src/lib/env.ts:27`, `:40`), which resolve a Secrets
Store binding, a classic Worker secret or a var of the same name.

| Binding | Kind | What it is |
| --- | --- | --- |
| `DB` | D1 | `headless-platform`; `db()` is `apps/web/src/lib/db.ts:5` |
| `SITE_JOBS` | Queue | `wh-site-jobs`; producer and consumer, batch size 1, 2 retries, 30 s delay (`:75-76`) |
| `SITE_RELEASES` | R2 | release artifacts and installed staged-asset manifests (`:70`) |
| `SITE_SNAPSHOTS` | R2 | review-window frames and assets (`:72`) |
| `INGEST_EVIDENCE` | R2 | ingestion evidence JSON only (isolated by `sites/<siteId>/`; never media or intake bytes) |
| `ASSETS` | Assets | the OpenNext build output (`:12`) |
| `BROWSER` | Browser Rendering | the assistant's own preview shot (`:68`) |
| `EMAIL` | Send Email | platform mail (`:80`) |

The cron, `* * * * *` (`apps/web/wrangler.jsonc:7`), drives admission and recovery only; the queue
runs the work. See [lifecycles.md](lifecycles.md).

## Configuration names

Vars are public configuration; secrets are names only here and values live in the Secrets Store.
`ops/credentials.yaml` (in `hp-credential-registry`) is the registry of names and classes.

| Var | Meaning |
| --- | --- |
| `NEXT_PUBLIC_SITE_URL` | the dashboard's own base URL |
| `AI_GATEWAY_URL` | AI Gateway base for every model call |
| `RELEASE_SHA` | the build's commit, stamped at deploy |
| `GITHUB_PLATFORM_REPO` | the repository whose `front/` templates a new site's repo |
| `CRAWLSEO_URL` | CrawlSEO base URL used by the dashboard |
| `CLOUDFLARE_ACCOUNT_ID` | the account that owns the D1, R2, queue and browser |
| `EDITORIAL_URL` | Editorial base URL |
| `EVIDENCE_PROVIDER_URL` | evidence provider base URL |
| `PLATFORM_ADMIN_EMAILS` | verified Clerk emails treated as platform administrators |
| `GOOGLE_SERVICE_ACCOUNT_EMAIL` | the address shown on the owner's Google connect screen |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Clerk publishable key (public) |
| `STRIPE_PRICE_ID` | the one plan's price |

| Secret binding | Holder / consumer |
| --- | --- |
| `AI_GATEWAY_TOKEN` | the Worker's only model credential; provider keys are BYOK in the gateway |
| `CLOUDFLARE_SITES_TOKEN` | dashboard → Cloudflare for tenant sites |
| `EDITORIAL_TOKEN` | dashboard → Editorial |
| `EVIDENCE_PROVIDER_TOKEN` | dashboard → evidence provider |
| `CLOUDFLARE_EMAIL_ROUTING_TOKEN` | dashboard → Cloudflare Email Routing |
| `GATEWAY_ASSERTION_TOKEN` | the gateway's tenant assertion, shared name; see [api/gateway.md](api/gateway.md) |
| `INGEST_TOKEN` | the collector's token for `/api/ingest/*` |
| `OPS_TOKEN` | operator calls into `/api/ops/*` |
| `PLATFORM_INTERNAL_TOKEN` | service-to-service calls into `/api/internal/*` and CrawlSEO's read API |
| `SESSION_SECRET` | signing the dashboard session |
| `SITE_TOKEN_KEY_STORE` | sealing per-site tokens |
| `TENANT_ASSERTION_JWK` / `_PREVIOUS` | verified tenant assertions, current and previous key |
| `OPERATOR_PASSWORD_HASH` | legacy password login; PBKDF2-SHA256 at 100,000 iterations |
| `CLERK_SECRET_KEY` | classic secret; `@clerk/nextjs` reads it synchronously |

Generate a password hash with `node apps/web/scripts/hash-password.mjs '<password>'`. Any other
iteration count is rejected at login with "iteration counts above 100000 are not supported" —
Workers' WebCrypto cap, not a policy.

## Collector

`systemd/headless-collector.service` is a oneshot run every five minutes by
`systemd/headless-collector.timer` (`OnCalendar=*:0/5`, `RandomizedDelaySec=20`). It reads each
lane's own record read-only and posts to `/api/ingest/runs`; re-running is safe because ingest
upserts on `(source, source_ref)`.

Its environment is `/SOCIAL/configs/headless-collector.env`, mode 600, described by
`systemd/env.example`. Names: `INGEST_URL`, `INGEST_TOKEN`, `CRAWLSEO_URL`,
`COLLECTOR_CRAWLSEO_TOKEN`, `NEWSLETTER_HUBSPOT_PORTAL`, `ARTICLE_REPORT_CUSTOMER_KEY`,
`LOOKBACK_DAYS`, `LIVE_CHECK_DAYS`. The unit pins the interpreter
(`/home/admin/.local/bin/node`) because `node:sqlite` needs Node 22 and the system node is 20.

The collector also pulls the owner's newsletter picks from the authenticated collector lane
(`GET /api/ingest/newsletter-actions?portal=...` with `INGEST_TOKEN`; not a public endpoint). It
applies each durable `newsletter_actions` command in HubSpot with the composer's own token path
(`NEWSLETTER_HUBSPOT_ENV`, never copied into platform config), sets the subscriber list the last
published send used on the chosen draft, archives the other draft, reads both back and posts the
result to the same route. The platform never stores a HubSpot token and never sends or publishes a
marketing email; "sent" is only HubSpot's PUBLISHED state with a publish date, read back by the
collector's content pass.

## Verification

After a change, in this order:

1. `npm run docs:check` — the route and table tables still match the code.
2. `npm test` — the guard then every workspace.
3. `npm run typecheck`.
4. A live smoke: sign in, open one site, and let one `/api/ops/*` call return 2xx with
   `OPS_TOKEN`.

A failing drift check is a documentation failure, not a code failure: run `npm run docs:extract`
and commit the regenerated tables with the change.

## Rolling back

A code rollback is a release operation, not a redeploy: it goes through
`createPublishOperation({ kind: "rollback" })` and waits for `provesSameRun`
(`apps/web/src/lib/publish-operations.ts:280`). A schema change has no rollback — that is why a
removal needs its own migration and a deploy that no longer reads the column, in that order.
