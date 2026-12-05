# Status: the hosted site builder (track A)

Updated 2026-12-05 evening (after the design merges). The working state for whoever continues.
Product and rules: `docs/ROADMAP.md`. This file: what exists, where, how to run it, what was
decided, what is next. Repo `weareheadless/platform`, local `/home/admin/headless-platform`.

## Now: design packs (merged on main, NOT yet released to customer sites or deployed)

The user's ask: first builds must be fast AND wow. Decision: one engine, several fully designed
"design packs"; each is designed in advance (layout, effects, starter content, a recipe the AI
follows), so DeepSeek fills slots instead of inventing a design. Chosen at creation.

**Engine** (`site/src/designs/`, contract in `site/src/designs/README.md`): a design is one folder
`<id>/`: `design.json` (name, tagline, bestFor, ecommerce, fonts, pages), `blocks.json` (section
types `<id>_*`), `blocks/*.astro`, `Shell.astro` (header/footer), optional `Product.astro` /
`Post.astro`, `design.css` (inlined only when active, scoped `html[data-design]`), `motion.ts`
(loaded after paint, only when active; GSAP + Lenis), `pack.json` (starter pages, menus, theme,
collection entries; built by `make-pack.py` with `scripts/pack_photo.py`), `recipe.md`.
Shared: `_shared/motion-kit.ts`, `_shared/liquid.ts` (raw WebGL liquid image transition).
- `scripts/compose-seed.mjs` builds `seed/seed.json` from `seed/base.json` + designs (seed.json is
  generated and gitignored; duplicate field slugs fail the build). Theme field `design`; theme
  colours reach designs as `--t-brand` etc.
- `Base.astro` switches to the design's Shell; `PageView` skips its h1 when a section ends `_hero`/`_shop`.
- `/wh-apply-design` (platform only): theme + menus + pack pages (keys prefixed `<id>-`; other
  pages trashed) + starter entries into empty collections. `applyDesign()` in packages/sites (retries).
- `wh-schema-sync` now also updates existing section types (BlockTypeRegistry) and answers 500
  with the reason instead of the 404 page.
- Tools: `site/scripts/photos.mjs` (Unsplash search, cached in `.photo-cache.json`),
  `contact-sheet.py`, `preview-design.sh <id>` (build → `release.mjs --no-promote` →
  `update-sites.mjs --release <v> --design <id> demo-<id>`). Screenshots
  `/home/admin/shot/design-shots.mjs <id> <paths>`, thumbnails `design-thumbs.mjs <id>` →
  `apps/web/public/designs/<id>.jpg` (only atelier.jpg exists so far).
- Release manifest now carries `designs` (name, tagline, bestFor, ecommerce, pages, recipe).

**Designs** (demo sites `https://wh-site-demo-<id>.weareheadless.workers.dev`, all on non-promoted
release `a846b9b30cf9`):
- `atelier` (mine, reference): editorial luxury shop; WebGL liquid hero reel, word reveals,
  clip reveals, pinned lookbook, velocity marquee; shop + product page with Stripe Payment Link
  button (`buy_url`). Reworked after user feedback "fonts too big, one colour, cheap details":
  smaller type, bone/parchment/stone/ink + clay + gold hairline, announcement bar, framed hero,
  roman numerals, N° cards, figure captions, specs table, grain.
- `volt` (e-commerce, streetwear/sneakers): pinned rail with outlined type, cursor-follow index,
  countdown, tickers. `hearth` (local: bakery/café/salon/trades): sticky stacking deck, curved
  scroll ribbon, menu card, Visit with directions, phone Call/Directions bar, open-now.
  `meridian` (professional services): split sticky services with clip wipes, counters, booking
  follower, service page. Built by subagents in worktrees `/home/admin/hp-<id>` (branches
  `design/<id>`), merged into main.
- `prism` (studio/tech, dark, WebGL shader hero, scramble, pinned process): still unfinished in
  `/home/admin/hp-prism` (uncommitted, recipe present). Its agent session `ses_db85c2331ffe67Neuabl7MJ3DS`
  hit a usage limit; resume it or finish by hand, commit on `design/prism`, merge.
- Agent-reported quirks: `entriesOf` is newest first (packs invert order); EmDash
  `img.emdash-image-media{height:auto}` needs a stronger rule for object-fit frames.

**Platform side** (committed `d3d54db`, NOT deployed): migration 0012 `sites.design`; creation
form shows designs from the current release manifest + "Choose for me" (model picks during
provisioning, `pickDesign` in `lib/sites.ts`); design installed before the site is shown
(step "design"); first build on a design site skips the planner, writers follow the recipe,
look picks a recipe palette, catalogue replaces sample products and always deletes sample
faqs; chat turns carry the recipe; theme keeps `design` (`keepDesign`).

**To ship** (in order): finish/merge prism → `npm run build` → `release.mjs` (promote) →
`update-sites.mjs` (all sites; read FAILED lines) → thumbnails for all five → apply migration
0012 → build + deploy app → e2e with `DESIGN=<id> /home/admin/shot/workspace-e2e.mjs` (Clerk
testing tokens) for at least one shop and one local design → PSI on a design demo.

## Next decision: the update process (proposed, waiting for go-ahead)

Problem: updates fan out from the platform (upload per site + schema sync per site): races
(old version answers right after upload), silent failures, partial fleets, and a hard cap of
500 Workers per Workers Paid account (one Worker per site). Proposal, no AI agent for updates
(it must be deterministic), no Cloudflare token on tenant Workers (security):
1. Sites self-migrate: on the first request after a code change, the site compares its build
   version with the one stored in its DB and runs schema sync/pack upkeep itself (with a lock).
   Platform uploads as a Worker *version* and deploys atomically; rollback = redeploy previous.
2. Tenant-triggered: opening the app updates a site that is behind (snapshot first); a nightly
   trickle catches idle sites. "Release" = make a version current.
3. Before ~400 sites: Workers for Platforms dispatch namespace (unlimited user Workers, one
   router Worker; also the path for custom domains A3).
4. Later, to evaluate: Dynamic Workers (Worker Loader) so a stable per-site loader runs the
   current template version from R2; open question whether D1/R2 bindings can be passed in.
   ~$0.002/site/day beyond 1,000.

## Earlier today (still true)

- Workspace (`components/workspace.tsx`, `site-frame.tsx`, `webmaster-chat.tsx`): chat docked
  beside the live site; changes go live per turn with a snapshot; Undo restores it; plan pays
  for the custom domain only. Shell v2: icon rail + thin strip, compact headers on every tab.
- Content tab: EmDash embedded, branded weareheadless, dark, content only (products, posts,
  testimonials, faqs, media); pages/theme/code hidden; customers are editors (role 40).

## Headless content model (release `01deefaeca16`)

- The CMS (EmDash, Content tab) holds content only: collections `products` (Products &
  services: title, summary, price as written, image, body; pages /products, /products/<slug>),
  `posts` (Blog: /blog, /blog/<slug>), `testimonials` (name, quote, detail), `faqs` (Questions),
  plus Media and categories. `pages`, `theme`, `code` are hidden: layout, look and code are the
  AI's. Section `marketing_collection` ("From your content", source products/posts/
  testimonials/faqs) shows a collection on a page (`blocks/Collection.astro`, reuses the FAQ and
  testimonial designs; nothing shows while a collection is empty).
- First build adds a "catalogue" helper in parallel: creates products/services and questions
  from the owner's own words only (no invented prices, never testimonials or posts), with one
  looked-at photo each, published as soon as created; writers place collection sections.
  Measured on a new bakery: 6 products, 5 questions, home shows them.
- EmDash branded: name "weareheadless", logo `/wh-mark.svg`, forced dark, brand colours via CSS
  variables injected by `src/worker.ts` (HTMLRewriter on /_emdash/admin).
- Fixed: `wh-schema-sync` had silently failed on some sites before (that is why the owner's own
  site still showed Theme/Code); block select fields need `validation.options`. update-sites
  prints FAILED per site: always read its output.
- Remaining EmDash noise: "Staging" badge, "All bylines" filter, version label.

## Shell v2 and the content manager

- App shell (`app/layout.tsx`, `components/section-nav.tsx`): 76 px icon rail (Website, Content,
  Posts, Today, Settings; Activity for the operator) and one 52 px strip (customer / section).
  Becomes a bottom bar on phones. Every tab's old big headline is now a compact header (CSS on
  `.hero`/`.display*`), so all tabs line up. Look: black, cyan/violet light, grain, glass in
  double-edged bezels, spring easing (`--ease`), all in the "Shell v2" block of `globals.css`.
- Website: the live site in the centre (`site-frame.tsx`: status, address, Computer/Phone,
  "Use my own domain" popover), the AI docked on the right (`webmaster-chat.tsx`).
- Content tab (`app/c/[id]/cms`): EmDash embedded, content only. Template: `admin.siteName
  "Content"`, `hiddenNavItems` (calendar, comments, menus, redirects, widgets, sections, bylines,
  import), collections `theme` and `code` `hidden` (seed + `wh-schema-sync` keeps the flag in
  step), customers sign in as editors (role 40, synced each sign-in), so no users/plugins/
  settings. Public pages, `/_emdash/admin` and `/wh-sso` may be framed by the app; the session
  cookie is `SameSite=None; Partitioned`. Template release `7138f4c28242`.
- Known: EmDash's dashboard "Recent activity" still lists "Site theme"/"Site code" edits; its
  admin is light while the app is dark.

## The workspace (done, `see git log`)

The user's verdict: the creation UX was broken (unclear whether to publish to preview, EmDash
felt like another website, chat not visible). Decided on a mockup: **changes go live at once
with Undo; the plan pays for the custom domain**, not for publishing.

- One screen (`components/workspace.tsx`): chat left (`webmaster-chat.tsx`), the real live site
  right in an iframe (`site-frame.tsx`, Computer/Phone toggle, reloads the page the owner was on
  when a change goes live; the site posts its path from `Base.astro`). Top bar: Online + address,
  "Use my own domain" (plan: Checkout / Manage billing), "•••" → advanced editor (EmDash, new tab,
  `/c/<id>/editor`, labelled as the full content manager).
- Every turn: snapshot of the live site in parallel with the model, then code publishes every
  touched entry (look first). First build publishes the look and each page as its writer
  finishes. `chat_messages.snapshot_id` (migration 0011); Undo on the latest change restores it
  (`undoTurnAction`). "Saved versions" moved into a collapsed list under the chat.
- No payment gate on publish/undo/restore any more. Old-model drafts get a "Put them on my site"
  button (the user's Fresh Start site has them).
- Template: public pages send `frame-ancestors 'self' https://app.weareheadless.com` instead of
  EmDash's `X-Frame-Options: SAMEORIGIN` (admin unchanged). Release `3b5678e817b6` on all sites.
- Creation form: name + one description box + feel; creating screen says ~20 s.
- Measured (`/home/admin/shot/workspace-e2e.mjs`, new Clerk customer): workspace with live site
  18 s after submit; first build done 99 s; a chat change live in 57 s; Undo restored exactly.
  Phone layout has no horizontal overflow (`look-as-user.mjs`).
- Not done yet: domain connection itself (A3), so "Start my plan" charges for a domain step that
  isn't built; pages still appear late in the first build (writers take 60-90 s each), so the
  "in control in seconds" goal needs the design-step work below; click-to-point at an element.

## Next work (agreed direction, not started)

The user's verdict on the first build: fast, but not custom enough. Proposal given, waiting for
go-ahead and reference sites. In order:

1. ~~Whole-site preview~~: gone, changes go live (see The workspace). Instead: make the first
   minute feel instant: a warm pool of pre-made sites (creation 0 s), and a fast first pass
   (~10 s: name, headline, colours, logo) before the writers.
2. **Section library with built-in GSAP motion.** Several genuinely different variants per
   section kind: heroes (split, full-bleed, pinned photo reveal, editorial big type), services
   (cards, list, horizontal scroll, bento), process (sticky scroll story, timeline), stats with
   counters, galleries, marquee, quotes. GSAP + ScrollTrigger inside the template sections, not
   per site: loaded only on pages that use them, after first paint, transform/opacity only
   (CLS 0), content visible without JS, prefers-reduced-motion respected. Keep PSI 98-99.
3. **Design directions**: 4-6 complete visual systems (type pairing, colour logic, spacing,
   shapes, image framing, motion personality), e.g. bold editorial, soft friendly, dark
   luxury, clean corporate, playful colour blocks. Start with two very different ones.
4. **Design step in the first build** (~10 s): the model picks a direction from the brief and
   feel, plans each page's sections and order, makes a text logo (SVG wordmark in the
   direction's fonts; the Fresh Start brief asked for a logo and got none). The parallel
   writers then fill sections with content from the description and one looked-at photo each.
   All data, no build: still ~90 s, and releases still upgrade every site.

Diagnosis that led here (site `weareheadless-38cc74`, "Fresh Start Cleaning", built by the user
as a Clerk customer at 17:20): the build wrote all 3 pages + theme as drafts (cards), nothing was
published (customer → Publish asks for the plan), so the live workers.dev address showed the
template with only title/menus changed. The preview had real copy and fitting photos, but the
same skeleton as every other site (same hero, cards, alternating rows, FAQ, closing banner).

## Open decisions for the user

- **Price** of the one plan (Stripe has a placeholder: 29 USD/month, test mode). Set with
  `apps/web/scripts/stripe-setup.mjs <cents> <currency>` (prints the new STRIPE_PRICE_ID; update
  the var in `apps/web/wrangler.jsonc`, redeploy).
- **weareheadless.com offer page** (reviewed, not changed; page source is not in this repo):
  sells an agency only. Missing: the self-serve plan and a sign-up link. Outdated: "HelloAda is
  where you approve it", "Ada, the assistant…" (now app.weareheadless.com + webmaster chat).
  Website Care $49/mo is undercut by the self-serve plan. Growth $39/$59/$89 distinguish "we
  tell you" vs "we do it", which means little on hosted sites (the webmaster implements as
  cards): keep the tiers for outside sites (WordPress/Wix), offer Growth as one add-on for
  hosted. Everything says "billed yearly"; self-serve should be monthly. Operated $449 and
  per-piece content still work as human-checked services. Offered to draft new copy.
- **Unsplash production application**: user applies (we now meet hotlinking, linked credit,
  download ping). Suggested wording for the "non-automated" rule: owners build their own site
  with an AI assistant that suggests photos for specific sections; the owner previews every
  change and publishes; photos hotlinked and credited; previews used only to choose, never
  stored or used for training. Demo key = 50 req/h (~3 builds).

## What works today (live on app.weareheadless.com)

1. **Sign-up** (Clerk): /sign-up (email + code), Clerk's own "set up your organisation" step,
   then the customer is created and lands on its Website page (`/c/<id>/opportunities`).
   Operator still signs in at /login (password).
2. **Create my site**: form (name, what you do, where, feel). Online in ~16-20 s: own Worker
   `wh-site-<id>`, own D1 and R2. Only the platform can run EmDash setup.
3. **First build** (automatic): code preloads the site; a planner gives a voice + brief per page
   (~10-16 s); one writer per page (photos + full rewrite) and a look call (theme, motion, menus,
   tagline, labels matching the plan) run in parallel with low reasoning; a summary call writes
   the owner's message from what actually happened. 88-123 s from pressing the button.
4. **Webmaster chat**: every change is a draft card (Preview, Throw away, Publish). It can write
   code (site CSS, head/body-end HTML, custom sections with module JS, e.g. GSAP).
5. **Billing**: free to build and preview; Publish / Undo / Restore need the plan for customers
   (operator exempt) → Stripe Checkout → back with the plan active; "Manage billing" → Stripe
   portal. Plan note above the chat shows the price or the renewal date.
6. **Publish / Undo**, "What went live", **Saved versions** (whole-site snapshot before anything
   goes live; Restore ~5-9 s; Download JSON).
7. **Open the editor**: one-time code (60 s, single use) → the site's own 8 h session.
8. **Photos** from Unsplash, hotlinked, sized via Unsplash's CDN, credited with links.
9. **PageSpeed** (mobile PSI, published florist site): 98-99, LCP 2.1 s, CLS 0, TBT 0, ~250 KiB.

## Architecture

- **Template** `site/` (Astro 7 + EmDash 1.7 on Workers), released once to R2, uploaded per site.
  Design is content: pages are blocks (`src/components/blocks/*`, `MarketingBlocks.astro`), look
  is `theme/site` (`src/utils/theme.ts`), code is `code/site` (`src/utils/code.ts`), custom
  sections are block `marketing_custom` (`blocks/Custom.astro`). Motion none/calm/lively = CSS
  scroll-driven animations in `src/layouts/Base.astro`. CSS inlined (`build.inlineStylesheets`).
  - `src/worker.ts`: EmDash's Worker + guard: writes under `/_emdash/api/setup` need a platform
    admin token.
  - `src/auth/weareheadless.ts`: platform ES256 token in header (API; `use: "sso"` codes refused)
    or the site session cookie. `src/auth/session.ts`: `wh_session` HMAC cookie, key generated
    per site in its DB (option `weareheadless:session-key`), used codes in
    `weareheadless:sso-used`. `src/pages/wh-sso.ts`: accepts a code once.
  - `src/media/unsplash.ts`: media provider "unsplash" (value has no `src`; base URL in
    `meta.raw`, because EmDash renders any value with a src as-is), imgix params
    `auto=format,compress&q=40`, srcset via getSrc. `src/components/PhotoCredit.astro` + global
    `.photo-credit` styles (overlay variant on hero/split/CTA). Hero `sizes` 150vw on phones.
  - `src/pages/wh-schema-sync.ts`: additive schema catch-up after a release.
- **Provisioning** `packages/sites/`: `release.ts`, `provision.ts` (createSite, uploadSiteScript,
  syncSiteSchema, deleteSite, siteApi, mintMcpToken; runSetup sends the platform token),
  `token.ts` (siteToken, `signInCode`), `cloudflare.ts`; scripts `release.mjs`,
  `update-sites.mjs`, `create-site.mjs`.
- **App** `apps/web/` (Next 16.3 on OpenNext 1.20 / Workers):
  - Auth: `src/proxy.ts` (bare `clerkMiddleware`; OpenNext warns Node middleware is
    experimental, it works), `src/lib/auth.ts` (`readSession`: operator cookie, else Clerk
    userId + active org → customer), `src/lib/accounts.ts` (org → customer, created on first
    arrival with binding `clerk_org`; `emailOf` for the editor identity), `src/lib/session.ts`
    (`canSee`, the only access rule). Pages `app/sign-in`, `app/sign-up`, `app/start`; layout
    wraps `ClerkProvider`, customers get `UserButton`.
  - Billing: `src/lib/billing.ts` (stripe(), canGoLive, checkoutUrl, portalUrl,
    applySubscription, recordCheckout, verifyWebhook), `app/api/stripe/webhook/route.ts`,
    `components/plan-note.tsx`; gate `requireLive` in `site-actions.ts` (`goesLive` on
    publish, publishAll, restore, undo); `scripts/stripe-setup.mjs` (plan by lookup key
    `weareheadless_site_monthly`, webhook, portal; idempotent).
  - Webmaster: `src/lib/webmaster.ts` (`runLoop`, `webmasterTurn`, `firstBuildTurn`: preload →
    plan → parallel writers + look → summary; `{photo_id, alt}` in an image field is resolved
    by code; writers own their page and get a fresh `_rev`), `src/lib/llm.ts` (chain OPENCODE →
    COMMANDCODE → OPENROUTER, DeepSeek V4.1 Flash; `thinking: "minimal"`), `src/lib/photos.ts`
    (search with image previews, max 8 images/turn; photo_use returns the unsplash value and a
    sized src + credit_html for custom sections; rate limit → "photos unavailable" for the rest
    of the turn).
  - Sites/publish/snapshots: `src/lib/sites.ts`, `site-publish.ts`, `snapshots.ts` (parallel
    read, reuse pre-restore snapshot, write only differences).
  - UI: `components/your-site.tsx`, `webmaster-chat.tsx`, `plan-note.tsx`, `action-button.tsx`,
    `auto-start.tsx`, `refresh-while.tsx`; actions `app/c/[customerId]/opportunities/site-actions.ts`.
- **Platform D1** (`headless-platform`) migrations 0004-0010: sites, chat_messages, model_usage,
  site_publishes, site_snapshots, brief, `subscriptions` (0009), bindings rebuilt with
  `clerk_org` (0010).

## Commands

Node 22 at `/home/admin/.local/bin`. From `/home/admin/headless-platform`.

```bash
# Template change → every site (template first when the app starts relying on it)
cd site && npm run build && cd ..
set -a; . /SOCIAL/configs/cloudflare.env; set +a
node packages/sites/scripts/release.mjs
set -a; . /SOCIAL/configs/cloudflare-sites.env; set +a
PLATFORM_SIGNING_KEY_FILE=/home/admin/.platform-site-signing-key.json \
  node packages/sites/scripts/update-sites.mjs [siteId ...]   # Cloudflare 500s happen: retry that site

# App (NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY must be in the build env)
export NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=$(grep -oP '^NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=\K.*' /SOCIAL/configs/clerk.env | tr -d "\"'")
cd apps/web && npx tsc --noEmit -p . && npx next build --webpack && npx opennextjs-cloudflare build && cd ../..
npx wrangler deploy --config apps/web/wrangler.jsonc        # cloudflare.env loaded, vars exported
# then re-enable workers.dev: POST accounts/{id}/workers/scripts/headless-platform/subdomain {"enabled":true}
npx wrangler d1 migrations apply headless-platform --remote --config apps/web/wrangler.jsonc

# PageSpeed (CrawlSEO's key; never print it)
PSI_KEY=$(grep -oP '^GOOGLE_PAGESPEED_KEY=\K.*' /SEO/.env.local) → runPagespeed?strategy=mobile&key=…
```

Push: `GIT_SSH_COMMAND="ssh -i /home/admin/.ssh/github_weareheadless_ed25519 -o IdentitiesOnly=yes" git push origin main`;
commit with `-c user.name=Ben -c user.email=noreply@weareheadless.com`.

**Browser tests** `/home/admin/shot/` (Playwright). Operator scripts: `PW` = OPERATOR_PASSWORD
from `/home/admin/.platform-secrets.local`, `CUST=`, `OUT=`: `two-minutes.mjs` (fresh site:
reset with deleteSite + delete rows, wait 65 s for R2 name cooldown), `chat.mjs` (`MSG=`),
`publish-all.mjs`, `restore2.mjs`, `restore-nth1.mjs`, `sso.mjs`. Customer scripts (Clerk
testing tokens via `@clerk/testing`, env CLERK_PUBLISHABLE_KEY + CLERK_SECRET_KEY):
`signup.mjs`, `billing-e2e.mjs` (sign-up → site → Publish → Checkout), `pay-existing.mjs`
(Checkout for a customer; fields are in iframes, search all frames), `publish-as-user.mjs`
(sign in with a Clerk sign-in token). Wait for the action's POST response, not load state;
Clerk pages never reach networkidle (use "load"). Helpers in the session scratchpad
(`run-build.sh`, `deploy-and-reset.sh`, `psi.sh`) are not durable.

## Credentials (never print them)

- App Worker secrets: CLOUDFLARE_SITES_TOKEN, SITE_SIGNING_JWK, SITE_TOKEN_KEY, OPENCODE,
  COMMANDCODE, OPENROUTER, UNSPLASH_ACCESS_KEY, CLERK_SECRET_KEY, STRIPE_SECRET_KEY,
  STRIPE_WEBHOOK_SECRET, SESSION_SECRET, OPERATOR_PASSWORD_HASH. Vars: CLOUDFLARE_ACCOUNT_ID,
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY, STRIPE_PRICE_ID. R2: SITE_RELEASES, SITE_SNAPSHOTS.
- Box: `/SOCIAL/configs/cloudflare.env`, `cloudflare-sites.env`, `llm.env`, `editorial.env`
  (Unsplash), `clerk.env` (dev instance `integral-cub-9629`, shared with HelloAda),
  `stripe.env` (keys named `private`/`secret`, sandbox "We Are Headless sandbox", MX),
  `github.env`; platform signing key `/home/admin/.platform-site-signing-key.json`.
- Clerk MCP connection in chat is unauthorised; use the Backend API with the secret key (orgs
  were enabled via `PATCH /v1/instance/organization_settings`).

## Side effects to remember

- Enabling organisations in the shared Clerk instance makes Clerk ask every signing-in user,
  HelloAda's included, to set up an organisation (accepted: weareheadless replaces HelloAda).
- Stripe webhook endpoint `https://app.weareheadless.com/api/stripe/webhook` (4 events); its
  secret exists only as the Worker secret (roll in Stripe if needed).

## Disposable sites (safe to break or delete)

`proof-a`, `proof-c`, customers `wh-test-bakery`, `wh-test-florist`, `wh-test-fleurs`
(published, Fleurs version, used for PSI), `wh-test-surf`, Clerk test customers
`clerk-test-bakery-d99f17` (no site), `-e7b08d` (site, Stripe customer, no subscription),
`-eda2e9` (site published, active test subscription). The user's own `weareheadless-38cc74`
(Fresh Start Cleaning, drafts only) is theirs: don't delete. Sites at
`https://wh-site-<id>.weareheadless.workers.dev`; current template release `79dd714ec71b`.
Older test sites still hold copied (non-hotlinked) photos.

## Known gaps

1. Whole-site preview missing (see Next work 1).
2. Same layout for every business (Next work 2-4).
3. Unsplash demo limit (user applies).
4. OpenCode balance empty (calls fall through to Command Code; cost_usd null for both).
5. PSI "Improve image delivery" still ~20 KiB on very busy photos at q40; no HTML caching
   (Workers Cache) yet, TTFB ~0.7 s.
6. A stuck EmDash migration lock (instance died mid-migration) shows as FAILED in
   update-sites; release by hand. Concurrent migrations are otherwise safe (row lock).
7. Live page ~1.4 s stale after publish (fine).
8. Custom domains (A3); Stripe live mode (live keys, live webhook, real price).

GitHub issues closed: #21, #28, #29, #31 (and #24 done in `840ca5d`, #22 mostly). Open: #22
(rest), #26, #27, #30, #4/#5 done in code (`752c133`) but not closed on GitHub.
Pending suggestions not acted on: redirect Susi's dead article slugs (needs approval), expiry
rule for 106 approved-not-made Susi social ideas, rotate the GitHub PAT in
`/home/admin/ghbuild/site`, narrow site-agent's token.

## Rules that hold

- We hold no site state: content, revisions, media live in the site. We keep the conversation,
  publish record, snapshots, subscriptions; run no build or shell for a customer.
- Every change is a draft until Publish. Exception: menus and tagline in the first build.
- The webmaster never invents business facts, not even placeholders.
- One app, many tenants: per customer only identity (site id, Clerk org, Stripe customer) and
  isolation (D1, R2). Template changes reach every site through release + update-sites.
- Never spend money silently on a customer's behalf; customer MCP tokens read-only.
- Test on disposable customers only; don't bypass bot protection (use Clerk testing tokens).
