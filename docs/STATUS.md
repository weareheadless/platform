# Status: the hosted site builder (track A)

Updated 2026-12-05 night (architecture decided: engine/front split, connectors hub, mail and
calendar through the owner's Google/Microsoft; all five designs merged). The working state for whoever continues.
Product and rules: `docs/ROADMAP.md`. This file: what exists, where, how to run it, what was
decided, what is next. Repo `weareheadless/platform`, local `/home/admin/headless-platform`.

## Plan vs done (read this first)

Original plan: `docs/ROADMAP.md` milestones A0-A3 and B. Since then the user added design packs,
the update architecture and connectors. Where each stands:

| Milestone / item | State |
| --- | --- |
| A0 Proof (#22) | Done. Left: HTML caching (Workers Cache), TTFB ~0.7 s. |
| A1 The loop (#26 chat tools, #27 chat panel, #30 two-minute start) | Done and live (changes go live with Undo instead of drafts/Publish). Close the issues. |
| A2 Accounts and billing (#4 Clerk, #5 Stripe) | Done in code and live. Left: the real price, Stripe live mode. Close the issues. |
| A3 #32 Custom domains | **Not built.** It is the only thing customers pay for. Goes with Workers for Platforms (one router, custom hostnames). |
| A3 #33 Search Console + GA4 + CrawlSEO | Not built. Decided: Search Console and GA4 are connected **through CrawlSEO** (it owns those connections); the app gets one CrawlSEO API connector and shows its data: opportunities, analytics, PSI results, crawl state. No direct Google connection in the app. |
| A3 #23 Shop opt-in | Replaced: design packs show products with Stripe Payment Links (`buy_url`); becomes the Stripe connector (owner's account, Stripe Connect). |
| A3 #24 SSO to the editor | Done (one-time code). Summaries part not built. |
| Design packs (added) | **Shipped 2026-12-05**: release `dab50489c42a` promoted, 19 sites updated (no failures), thumbnails, migration 0012, app deployed. E2E: sign-up → Hearth bakery 120-133 s, Volt shop 97 s; chat change + Undo verified on Hearth. PSI mobile: Hearth 98 (CLS 0), Volt 98 (**CLS 0.067**, fix). One chat turn hung with no reply (user message saved, none written; not reproduced). `/c/<id>/opportunities` redirect loop for new customers. |
| Workers for Platforms | User subscribed 2026-12-05; migration starts with step 3. |
| Engine/front split (added) | **Built and live 2026-12-05**: engine `f0da73d02f7a`, front `39e70e0e335c`; all 22 sites moved, no failures (16 moved in one run; a new sign-up too). Fresh Start's menu and footer were rebuilt by hand (see below). Releases now carry a gate. |
| Connectors + owner's Google/Microsoft for mail and calendar (added) | Decided. Not started. |
| B Growth for any site (#1-#3, #6-#18, #20) | Not touched in this track (MCP, WordPress/Wix, newsletter, articles, CrawlSEO gate). |

Recommended order: ~~(1) ship the design packs~~ (done), ~~(2) engine/front split~~ (done); (3)
Workers for Platforms with custom domains (A3 #32, makes the plan worth paying for); (4) events
v1 + hub + Google/Microsoft connectors (forms sent from the owner's mailbox, bookings into their
calendar); (5) Stripe connector, Google reviews, CrawlSEO connector (Search Console + GA4 through
CrawlSEO; opportunities, analytics, PSI, crawl state in the app; #33); (6) price + Stripe live
mode before the first real customer.

## Decided architecture (2026-12-05; any change here becomes legacy, so change it deliberately)

### A site's Worker is two parts: engine and front

- **Front** = the owner's public site: designs, sections, layout, renderers. Built once per front
  version, stored, and **never rebuilt or replaced by a platform release**. A new design version
  is opt-in by the owner. Its only door to data is the content contract.
- **Engine** = EmDash, the content manager, MCP, platform endpoints (`wh-*`), admin branding.
  The only thing a release updates on a site.
- One Worker, several modules: `compose/main.mjs` sends `/_emdash`, `/_astro/`, `/wh-*`, sitemap,
  robots to the engine and everything else to the front; the front calls the engine in process
  (`globalThis[Symbol.for("weareheadless:engine")]`). `/wh-content-v1` is refused from outside.
- **Front versions** are stored in R2 (`fronts/<fingerprint>/`), named by the SHA-256 of their
  modules and asset hashes, and checked against those bytes again before any upload. Each site's
  Worker carries `FRONT_VERSION` (and `ENGINE_VERSION`) as plain-text bindings; the fleet update
  reads the front back and uploads that same version. `update-sites.mjs` refuses a site that has
  no front (`--front-for-unsplit <v|current>` moves a pre-split site once) and refuses to change
  an existing site's front unless `--set-front <v|current>` names the sites. Responses carry
  `x-wh-engine` / `x-wh-front` for verification only.
- **Contracts**: an engine release lists the content contracts it serves (`contracts:
  ["content-v1"]`); a front manifest names the one it reads; `openRelease` combines them only
  when they match, so an old front is never paired with an engine that dropped its contract.
- **The release gate** (`release.mjs`, skippable with `--no-gate`): before promoting, the engine is
  installed on the canary site (default `split-b`, disposable) with the front it already has, and
  every public page reachable from the home page (two link levels, max 40) must be byte-identical;
  the engine routes those pages use (`/_image`, media files) must answer with the same status and
  content type. Any difference stops the release and nothing is promoted. Proven both ways: a
  harmless engine change passed (24 pages), a contract change that capitalised the tagline was
  blocked (11 pages).
- Updates never write owner data: schema additions only. Fixed `0f6abfa`: schema sync used to pass
  the whole seed and EmDash's seeding rewrites menu items even with "skip", so **every fleet
  update reset owners' menus**; it now applies collections and block types only.

### Three frozen contracts (each versioned; v1 never changes meaning, a new need is v2 beside it)

1. **Content v1** (engine → front): `site` (settings + named menus), `entry(collection, slug)`,
   `entries(collection, limit, order)`; published content only, plain JSON; media addresses under
   `/_emdash/api/media/file/`. `site/src/pages/wh-content-v1.ts` in the spike.
2. **Events v1** (front → engine → hub): form submitted, booking requested, order paid… one
   endpoint; the engine stores the submission in the owner's content first, then passes it on.
3. **Connector abilities** (rule → connector): each action/source declares a typed input, e.g.
   `mail.deliver v1 {to, subject, body, replyTo}`; rules name ability + version.

Everything else (EmDash internals, providers' APIs, hub code, prompts) may change freely.

### Engine/front split: what was built and how it was verified

- `front/` is the Astro project of the owner's public site: `designs/` (the only copy; the engine
  reads `design.json`, `pack.json`, `blocks.json` for applying and seeding), `components/`,
  `layouts/`, `pages/`, and `kit/` — the front's implementation of `emdash`, `emdash/ui`,
  `emdash/page` over the contract, including EmDash 1.7.0's Portable Text renderers (copied,
  markup and CSS byte-for-byte) and its SEO head (same order, escaping and JSON-LD). It pulls in
  no EmDash runtime. `front/package.json` lists the packages it builds with.
- `compose/compose.mjs` joins an engine build and a front build into one Worker; `main.mjs` routes
  `/_emdash`, `/_astro/`, `/_image`, `/wh-*`, sitemap, robots to the engine and the rest to the
  front, stamps the two versions, and never flushes a WebSocket.
- Content contract v1 now answers **settings and all menus in one call**, asked once per request
  (`siteOnce`), and covers `/_image` (href, w, h, fit, position) and the media file route, so the
  site's own photos are still resized by the engine (Cloudflare Images) — the front renders them
  through it.
- Verified: pixel comparison of every design demo (home + a second page, desktop 1440 and phone
  390) before and after its move: identical on all five (Volt's 0.02% is its live countdown
  clock); a second engine release through the gate left every demo, your Fresh Start site and a
  new sign-up's site byte-identical; fresh sign-up built a new site on the combined release in
  136 s with a chat change and Undo working; PageSpeed mobile unchanged (Hearth 98 CLS 0, Volt 98,
  Fresh Start 99); no script errors on any demo.
- **Found and fixed on the way**: EmDash's `EmDashImage` styles were missing from the front's copy
  (image fields rendered unstyled — caught by the pixel comparison); `Powered by EmDash` was
  hardcoded in the template footer (removed, so every site's footer changed once); a spike on
  `split-b` had been made with a hand copy of the design packs, and its content had been
  installed under a later engine version, which is why its menus differed — not a split defect.

### Connectors: the AI writes the wiring, code runs it

- **Connector** = one adapter per external app, the same for every tenant, in the app (hub):
  declares how it connects (platform, owner OAuth, or a key on a private card), its actions,
  events and sources (data synced into a site collection).
- **Rules** = per-tenant data in the hub DB: "when event [filter] → action with mapping". The AI
  writes them from the owner's words through chat tools (list connectors, ask to connect, list
  events, write rule, test event → result card); code validates them against the declared shapes
  and runs them; sending to customers or spending money needs one owner approval per rule.
- **Hub** (in app.weareheadless.com): holds all credentials, matches rules, queues and retries,
  keeps a run log (an "Activity" view: event, what ran, result). Sources write into the site's
  collections through its API, so designs render them as content.
- Prefer the app's native feature: bookings go into the owner's own Google/Microsoft calendar,
  which sends the invitations.
- Not done, on purpose: AI in the runtime path; per-site code; connectors or credentials in the
  site Worker; rules calling an app except through a versioned ability.
- Update lanes: front never (owner opt-in); engine by fleet release; hub + connectors by one app
  deploy (no site touched); rules never (owner data, one DB, migratable).
- First set: (1) events v1 + stored submissions + hub + Google/Microsoft mail connector (form →
  owner's mailbox, sent from their domain); (2) booking section + `booking v1` into their calendar; (3) chat wiring tools; (4) Stripe via
  Connect (replaces pasted payment links); (5) Google reviews → testimonials (real reviews; the
  full list needs Google Business Profile API access to apply for; Places API gives 5).

### Mail and calendar: the owner's own Google Workspace / Microsoft 365 (decided 2026-12-05)

Replaces the shared Mailflare decision (Qboxmail and Cal.com were also rejected). We host no mail
and no calendar; the platform is a middleware.
- **Connectors** (in the hub, owner OAuth, refresh token stored only in the hub): Google (Gmail API
  send, Calendar API events + free/busy) first, Microsoft Graph second. They implement
  `mail.deliver v1` (form notifications, confirmations; sent as hello@theirdomain from the owner's
  real mailbox) and `booking.create v1` (event in the owner's calendar, invitation to the customer,
  busy times block slots). The runtime calls the plain APIs, never an AI or MCP.
- **Email on a domain bought from us** (its DNS is a zone in our Cloudflare account): the owner
  picks Google or Microsoft and signs in; we write the provider's DNS records through the
  Cloudflare API and verify. Microsoft: Graph returns the verification and service records (admin
  consent). Google: standard MX/SPF/DMARC; verification token through the Site Verification API
  (to confirm that Workspace accepts it; else the owner pastes one value). Later option: Google
  Workspace reseller (Reseller API, partner program) to create customer/domain/mailboxes ourselves.
- Personal @gmail.com / Outlook.com accounts cannot use a custom domain (neither offers it any
  more). Fallback = Cloudflare Email Service from our domain with the owner's name and Reply-To
  (3,000/month included, then $0.35 per 1,000; needs Workers Paid); same for owners without a
  connected account.
- Booking: the front's booking section reads free slots and books through one small versioned
  hub endpoint (`booking v1`, frozen like the other contracts); one hub row per booking with a
  uniqueness rule against double booking.
- Costs: Google app verification (sensitive scopes `gmail.send`, calendar events: brand + privacy
  review, days to weeks; 100 test users until then), so start it early; Microsoft publisher
  verification; owners pay Workspace/365 themselves.
- First proof (disposable domain): Microsoft path end to end, then Google domain verification.

### Workers for Platforms (before ~400 sites; Paid accounts cap at 500 Workers)

One namespace, one dispatch Worker (routing + custom hostnames), tags per site (engine/front
version). Known limits to design for: **no cron triggers on namespaced Workers** (EmDash's
scheduled publishing uses one; use Durable Object alarms), **`caches.default` disabled** (plan HTML
caching another way), no gradual deployments (fine: all-at-once versions).

**Lost to the pre-fix menu reset:** Fresh Start (`weareheadless-38cc74`) menus were reset to the
template's at 17:21 UTC 2026-12-05 (before `0f6abfa`); its only snapshot (17:49) is after that.
Demo volt/hearth/meridian menus were restored by re-applying their designs. Fresh Start's menus
were rebuilt from its own pages and sections by hand (primary: Services, How it works, What's
included, Questions, Contact; footer columns Cleaning / Fresh Start Cleaning / Get in touch), and
placeholder phone/email entries were not recreated. Check them with the owner.

## Design packs (shipped 2026-12-05, release `dab50489c42a`)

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
- `prism` (studio/tech, dark, raw-WebGL field hero paused off-screen, CLS-safe scramble, pinned
  process): merged (`8818501`), demo on release `ebf8171ebf66`. Fixed with it: the design CSS
  minifier turned `html[data-design] :is(...)` into a compound selector (`9ca4508`).
- Agent-reported quirks: `entriesOf` is newest first (packs invert order); EmDash
  `img.emdash-image-media{height:auto}` needs a stronger rule for object-fit frames.

**Platform side** (committed `d3d54db`, NOT deployed): migration 0012 `sites.design`; creation
form shows designs from the current release manifest + "Choose for me" (model picks during
provisioning, `pickDesign` in `lib/sites.ts`); design installed before the site is shown
(step "design"); first build on a design site skips the planner, writers follow the recipe,
look picks a recipe palette, catalogue replaces sample products and always deletes sample
faqs; chat turns carry the recipe; theme keeps `design` (`keepDesign`).

**To ship** (in order): `npm run build` → `release.mjs` (promote) →
`update-sites.mjs` (all sites; read FAILED lines) → thumbnails for all five → apply migration
0012 → build + deploy app → e2e with `DESIGN=<id> /home/admin/shot/workspace-e2e.mjs` (Clerk
testing tokens) for at least one shop and one local design → PSI on a design demo.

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

## Superseded plans

"Next work" from the morning (warm pool, section library with GSAP, design directions, design
step) became the design packs above. Still open from it: a warm pool of pre-made sites and a
~10 s first pass so the first minute feels instant.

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

1. Design packs built but not shipped (see To ship).
2. Custom domains (A3 #32) not built, yet the plan charges for them.
3. Unsplash demo limit (user applies).
4. OpenCode balance empty (calls fall through to Command Code; cost_usd null for both).
5. PSI "Improve image delivery" still ~20 KiB on very busy photos at q40; no HTML caching
   (Workers Cache) yet, TTFB ~0.7 s.
6. A stuck EmDash migration lock (instance died mid-migration) shows as FAILED in
   update-sites; release by hand. Concurrent migrations are otherwise safe (row lock).
7. Live page ~1.4 s stale after publish (fine).
8. Stripe live mode (live keys, live webhook, real price).

GitHub issues closed: #21, #28, #29, #31 (and #24 done in `840ca5d`, #22 mostly). Open: #22
(rest), #26, #27, #30, #4/#5 done in code (`752c133`) but not closed on GitHub.
Pending suggestions not acted on: redirect Susi's dead article slugs (needs approval), expiry
rule for 106 approved-not-made Susi social ideas, rotate the GitHub PAT in
`/home/admin/ghbuild/site`, narrow site-agent's token.

## Rules that hold

- We hold no site state: content, revisions, media live in the site. We keep the conversation,
  publish record, snapshots, subscriptions; run no build or shell for a customer.
- Changes go live per chat turn with a snapshot first; Undo restores it (no drafts for owners).
- A platform release never changes the owner's public site (front) or data; see Decided
  architecture.
- The webmaster never invents business facts, not even placeholders.
- One app, many tenants: per customer only identity (site id, Clerk org, Stripe customer),
  isolation (D1, R2) and externally issued mappings. Engine changes reach every site through
  release + update-sites; connectors through one app deploy.
- Never spend money silently on a customer's behalf; customer MCP tokens read-only.
- Test on disposable customers only; don't bypass bot protection (use Clerk testing tokens).
