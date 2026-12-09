# Deployment

## State

Live at `https://app.weareheadless.com` (Cloudflare Worker `headless-platform`, D1 `headless-platform`,
account `weareheadless`). Login: one operator password; the password was handed over privately and
is not in this repo.

Deployed 2026-12-09 from `f8db023`: Worker version `687df4a9-85ff-4f47-9ccd-7d613df1ad75`, with
migrations `0030`–`0032` applied to the remote D1 (content jobs, their mappings, the destination
schema). The branch carrying it is still local; the deploy worktree is a detached checkout of that
commit.

## Steps, in order

```bash
# 1. schema, from the repo root; the Worker's config lives in apps/web
export CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=...   # from /SOCIAL/configs/cloudflare.env
npx wrangler d1 migrations apply headless-platform --remote --config apps/web/wrangler.jsonc
npx wrangler d1 execute headless-platform --remote --config apps/web/wrangler.jsonc --file=seed/customers.sql

# 2. secrets (each read from a file, never typed into a shell history)
npx wrangler secret put OPERATOR_PASSWORD_HASH --config apps/web/wrangler.jsonc
npx wrangler secret put SESSION_SECRET --config apps/web/wrangler.jsonc
npx wrangler secret put INGEST_TOKEN --config apps/web/wrangler.jsonc
npx wrangler secret put PLATFORM_INTERNAL_TOKEN --config apps/web/wrangler.jsonc

# 3. build and deploy
cd apps/web && npx next build --webpack && npx opennextjs-cloudflare build && cd -
npx wrangler deploy --config apps/web/wrangler.jsonc

# 4. re-enable the workers.dev hostname; `wrangler deploy` turns it off
curl -X POST -H "authorization: Bearer $CLOUDFLARE_API_TOKEN" -H 'content-type: application/json' \
  -d '{"enabled":true}' \
  "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/scripts/headless-platform/subdomain"
```

`next build` runs `prebuild` — `scripts/build-studio.mjs`, which bundles the studio island from
`front/src/designs/studio/islands/egg.ts` and resolves `gsap` from `front/node_modules`. A deploy
worktree with no installed front workspace fails there; run the script in a checkout that has it
and copy `apps/web/public/studio-character.js` and `apps/web/public/brand/brand-mark-*.png` over
(the outputs are gitignored), or install `front`.

The custom domain is attached once through `accounts/{id}/workers/domains` (PUT `hostname`,
`service`, `zone_id`). `wrangler deploy`'s `routes` block fails with this account's token, which
lacks Workers Routes; the domains API works and is the supported way to keep the domain attach
permanent. Do not add a CNAME for the hostname instead: a proxied CNAME to `*.workers.dev`
answers 522.

## Password hashes

PBKDF2-SHA256 at 100,000 iterations — the maximum Workers' WebCrypto accepts. A hash made at
210,000 (Node allows it) fails at login with "iteration counts above 100000 are not supported".
Generate with `node apps/web/scripts/hash-password.mjs '<password>'`.

## Collector

`systemd/headless-collector.{service,timer}`, environment from
`/SOCIAL/configs/headless-collector.env` (see `systemd/env.example`). It reads each lane's own
record read-only and posts to `/api/ingest/runs`; re-running is safe because the ingest upserts on
`(source, source_ref)`.

## CrawlSEO side

The read API is on branch `feat/platform-read-api` in `weareheadless/crawlseo` and is deployed
through the release procedure (`/SEO/deploy/README.md`). It needs `PLATFORM_INTERNAL_TOKEN` in
the release's `.env`. Endpoints: `/api/internal/platform/{projects,jobs}` and
`/projects/:id/opportunities[/:oppId/brief]`, `/sites/:id/context`, all GET, all read-only, all
401 without the token.
