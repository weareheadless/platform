# Status: the hosted site builder (track A)

Updated 2026-12-05. This is the working state for whoever continues. The
product and the rules are in `docs/ROADMAP.md`; this file says what exists, where, how to run
it and what is next.

## What works today (live on app.weareheadless.com)

A customer's Website page (`/c/<customerId>/opportunities`) offers a hosted site when the
customer has no site elsewhere (no `platform` or `wix_site` binding).

1. **Create my site**: a form (business name, what you do and for whom, where, feel). The site
   is online in about 17-20 s: own Worker `wh-site-<id>`, own D1 and R2.
2. **First build**: starts by itself when the site is ready. Code reads the whole site; one
   short call plans the pages (voice + a brief per page); then one writer per page (photos +
   rewrite) and one call for theme, motion, menus and tagline run in parallel, with low
   reasoning; a last call writes the owner's message from what actually happened. Measured
   88-123 s from pressing "Create my site" (site online ~16 s, build 70-105 s); was ~3.5 min.
3. **Webmaster chat**: every change is a draft shown as a card (Preview, Throw away,
   Publish). It can write code: site-wide CSS, head and body-end HTML, and custom sections
   (HTML + CSS + module JS, so GSAP works). "Publish my site" / "Publish all" on multi-card
   replies.
4. **Publish / Undo** per card, **What went live** history, **Saved versions**: a whole-site
   snapshot is taken before anything goes live; Restore (saves the current state first) and
   Download (the JSON file).
5. **Open the editor**: single sign-on into the site's EmDash admin.

Tested only on disposable customers (see below). No real customer has a hosted site.

## Architecture in one screen

- **Template** `site/` (Astro 7 + EmDash 1.7 on Workers). Built once, released to R2, uploaded
  per site. Design is content: pages are blocks, the look is `theme/site`, code is `code/site`,
  custom sections are block `marketing_custom` (`src/components/blocks/Custom.astro`). Motion
  levels none / calm / lively are CSS scroll-driven animations in `src/layouts/Base.astro`.
  Sign-in: ES256 platform token (`src/auth/`), `/wh-sso` for the admin. `src/worker.ts`
  refuses every write under `/_emdash/api/setup` without a platform administrator token, so
  only the platform can set up a new site. Schema catch-up route
  `src/pages/wh-schema-sync.ts`.
- **Provisioning** `packages/sites/` (plain fetch, runs on the app Worker and in Node):
  `release.ts` (release layout in R2), `provision.ts` (createSite, uploadSiteScript,
  syncSiteSchema, deleteSite, siteApi, mintMcpToken), `token.ts`, `cloudflare.ts`.
- **Admin sign-in** (#24): "Open the editor" makes a one-time code (60 s, jti, `use: "sso"`,
  `signInCode` in packages/sites); `/wh-sso` accepts it once and sets the site's own 8-hour
  HttpOnly session (`site/src/auth/session.ts`, HMAC key generated per site in its database).
  Codes are refused as API credentials.
- **Accounts (A2, Clerk)**: a customer is a Clerk organisation (binding `clerk_org`, migration
  0010). Sign-up at /sign-up (email + code; Clerk's own "set up your organisation" step), then
  `lib/accounts.ts` creates the customer on first arrival. `readSession` = operator password
  cookie, else Clerk (`src/proxy.ts`, bare `clerkMiddleware`; OpenNext calls Node middleware
  experimental, it works). The Clerk instance is HelloAda's (this app replaces HelloAda);
  organisations were switched on there. Automated tests use Clerk testing tokens
  (`/home/admin/shot/signup.mjs`, `billing-e2e.mjs`, `publish-as-user.mjs`).
- **Billing (A2, Stripe)**: free to build and preview; publish, undo and restore need an active
  subscription (operator exempt): `lib/billing.ts` sends the customer to Checkout, the webhook
  `/api/stripe/webhook` and the Checkout return record it in `subscriptions` (migration 0009),
  "Manage billing" opens Stripe's portal. Secrets STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET;
  var STRIPE_PRICE_ID. Sandbox "We Are Headless sandbox".
- **App** `apps/web/` (Next 16 on OpenNext/Workers):
  - `src/lib/sites.ts`: create (waitUntil + step on the `sites` row), MCP token sealed with
    `SITE_TOKEN_KEY`, editor link.
  - `src/lib/webmaster.ts`: `runLoop` (one tool loop, used by everything), `webmasterTurn`
    (chat) and `firstBuildTurn` (plan → parallel page writers + look → summary). Tools = the
    site's EmDash MCP (allowlist `WEBMASTER_TOOLS`; the look step adds `menu_set_items`,
    `settings_update`) + photo tools. An image field set to `{"photo_id","alt"}` is copied into
    the site by code (no separate photo_use round). Calls in one round run in parallel. Cards from touched entries. Logs one line per tool
    call (`[webmaster] …`, visible with `wrangler tail`).
  - `src/lib/llm.ts`: model chain OPENCODE → COMMANDCODE → OPENROUTER (order of
    `/SOCIAL/configs/llm.env`), DeepSeek V4.1 Flash; exhausted accounts fall through.
    `thinking: "minimal"` maps to `reasoning_effort: "low"` (Command Code) or
    `reasoning.effort: "none"` (OpenRouter).
  - `src/lib/photos.ts`: Unsplash, following its API guidelines: search (previews sent to the
    model as images, at most 8 per turn: the gateway's limit; after a rate-limit refusal every
    later call of the turn says photos are unavailable) and photo_use, which pings
    download_location and returns a value `{ provider: "unsplash", meta: { raw, photographer,
    photographerUrl } }`. Photos are hotlinked, never copied; the template's `unsplash` media
    provider (`site/src/media/unsplash.ts`) sizes them through Unsplash's CDN (srcset), and
    `site/src/components/PhotoCredit.astro` shows the linked credit with utm parameters.
  - `src/lib/site-publish.ts`: publish / undo (restores `live_before` revision or unpublishes) /
    discard; `site_publishes`.
  - `src/lib/snapshots.ts`: whole-site snapshot JSON in bucket `wh-site-snapshots`
    (`<siteId>/<time>.json`), `site_snapshots`; restore reads once (in parallel), reuses the
    pre-restore snapshot as "now" and writes only what differs, in parallel (~5-9 s).
  - UI: `src/components/your-site.tsx`, `webmaster-chat.tsx`, `chat-form.tsx`,
    `action-button.tsx`, `auto-start.tsx`, `refresh-while.tsx`;
    actions in `src/app/c/[customerId]/opportunities/site-actions.ts`; snapshot download route
    `src/app/c/[customerId]/snapshots/[snapshotId]/route.ts`.
- **Platform D1** migrations 0004-0008: `sites`, `chat_messages`, `model_usage`,
  `site_publishes`, `site_snapshots`, `sites.brief`/`brief_used_at`.

## Commands

Node 22 at `/home/admin/.local/bin`. All from `/home/admin/headless-platform`.

```bash
# Template change → every site
cd site && npm run build && cd ..
set -a; . /SOCIAL/configs/cloudflare.env; set +a
node packages/sites/scripts/release.mjs                       # store build + make empty.sql, promote
set -a; . /SOCIAL/configs/cloudflare-sites.env; set +a
PLATFORM_SIGNING_KEY_FILE=/home/admin/.platform-site-signing-key.json \
  node packages/sites/scripts/update-sites.mjs [siteId ...]   # upload + additive schema sync

# Timed creation on a disposable site
PLATFORM_SIGNING_KEY_FILE=... node packages/sites/scripts/create-site.mjs <id> "<title>" --delete

# App
cd apps/web && npx tsc --noEmit -p . && npx next build --webpack && npx opennextjs-cloudflare build && cd ../..
npx wrangler deploy --config apps/web/wrangler.jsonc          # with cloudflare.env loaded
# then re-enable workers.dev: POST accounts/{id}/workers/scripts/headless-platform/subdomain {"enabled":true}
npx wrangler d1 migrations apply headless-platform --remote --config apps/web/wrangler.jsonc
```

Push: `GIT_SSH_COMMAND="ssh -i /home/admin/.ssh/github_weareheadless_ed25519 -o IdentitiesOnly=yes" git push origin main`;
commit with `-c user.name=Ben -c user.email=noreply@weareheadless.com`.

Browser checks: scripts in `/home/admin/shot/` (Playwright; `PW` = `OPERATOR_PASSWORD` from
`/home/admin/.platform-secrets.local`, `CUST=<customerId>`, `OUT=<dir>`): `two-minutes.mjs`
(form → build → publish), `chat.mjs` (`MSG=`), `publish-all.mjs`, `restore2.mjs`,
`preview-full.mjs`, `preview-scroll.mjs`. After clicking an action button, wait for the POST
response (`waitForResponse`), not `waitForLoadState`, which returns at once.

## Credentials and secrets (never print them)

- App Worker secrets: `CLOUDFLARE_SITES_TOKEN`, `SITE_SIGNING_JWK`, `SITE_TOKEN_KEY`,
  `OPENCODE`, `COMMANDCODE`, `OPENROUTER`, `UNSPLASH_ACCESS_KEY` (+ existing ones). Var
  `CLOUDFLARE_ACCOUNT_ID`. R2 bindings `SITE_RELEASES`, `SITE_SNAPSHOTS`.
- Box: `/SOCIAL/configs/cloudflare.env` (deploy token "atelier-harmonie-deploy", has KV),
  `/SOCIAL/configs/cloudflare-sites.env` (token "weareheadless-sites": Workers, D1, R2, KV),
  `/SOCIAL/configs/llm.env`, Unsplash key in `/SOCIAL/configs/editorial.env`,
  platform signing key `/home/admin/.platform-site-signing-key.json` (kid `wh-site-1`),
  GitHub `/SOCIAL/configs/github.env` (`GITHUB_PROJECTS_TOKEN`).
- site-agent's token (`/SOCIAL/site-agent/.env`) can manage account API tokens; it was used
  to add KV to the deploy token and to create `weareheadless-sites`.

## Disposable sites (all safe to break or delete)

`wh-site-proof-a`, `proof-c`, and customers `wh-test-bakery`, `wh-test-florist`,
`wh-test-fleurs`, `wh-test-surf`, and Clerk test customers `clerk-test-bakery-*` (rows in platform `customers`, sites on
`https://wh-site-<id>.weareheadless.workers.dev`). Current release `79dd714ec71b`. Photos placed before it on the test sites are still copies in
their media libraries (only disposable sites have them). Delete a
site with `deleteSite()` from `packages/sites/src/provision.ts` and remove its rows.

## Known gaps, in the order I would take them

1. **First build 70-105 s** (target met, with variance from the gateway's speed). The critical
   path is the longest page's writer (one ~2-4k-token update). Further cut: split the home page
   writer by sections.
2. **Unsplash demo key: 50 requests/hour** (about 3 builds). Hotlinking, linked attribution
   and the download ping now meet their technical guidelines; the user applies for production
   (5,000/hour), describing the AI selection with human preview (their "non-automated" rule).
3. **OpenCode balance is empty**: every call tries it first (0.2 s). Command Code answers.
   Command Code and OpenCode report no cost, so `model_usage.cost_usd` is null for them.
5. **Live page ~1.4 s stale after a publish** (measured). Fine; don't verify sooner.
7. Template migrations: EmDash 1.7's D1 adapter takes a row lock and waits for a concurrent
   migrator, so concurrent first requests after an update are safe. A lock left by an instance
   that died mid-migration shows as a FAILED schema sync in update-sites; release it by hand
   (EmDash docs, "release a stuck migration lock").
9. PageSpeed (#22): PSI mobile 98-99 on a published site (LCP 2.1 s, CLS 0 with lively motion,
   TBT 0, ~250 KiB). Left: "Improve image delivery" still estimates ~20 KiB on a very busy
   photo at AVIF quality 40; HTML is rendered per request (no Workers Cache yet; TTFB ~0.7 s
   from this box). PSI key: GOOGLE_PAGESPEED_KEY in /SEO/.env.local (CrawlSEO's).
10. Custom domains (A3). Stripe is in test mode with a placeholder price ($29 USD/month): set
    the real price with `apps/web/scripts/stripe-setup.mjs <cents> <currency>` and update
    STRIPE_PRICE_ID; going live needs Stripe live keys and a live webhook.

GitHub issues closed in this track: #21, #28, #29, #31. Open with notes: #22, #24, #26, #27, #30.
Pending suggestions not acted on: redirect Susi's dead article slugs (Wix write, needs
approval), expiry rule for 106 approved-not-made Susi social ideas, rotate the GitHub PAT in
`/home/admin/ghbuild/site`, narrow site-agent's token.

## Rules that hold

- We hold no site state: content, revisions and media live in the site. We keep the
  conversation, the publish record and snapshots (backups), and run no build or shell for a
  customer.
- Every change is a draft until the person presses Publish. Exception: menus and tagline in
  the first build, when nothing real is live.
- The webmaster never invents business facts, not even placeholders.
- One app, many tenants: nothing per customer except identity (site id) and isolation (D1,
  R2). Template changes reach every site through release + update-sites.
- Test on disposable customers only.
