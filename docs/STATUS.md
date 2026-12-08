# Status: the hosted site builder (track A)

Updated 2026-12-06 early morning (UTC), before a context compaction. The working state for
whoever continues: what exists, where, how to run it, what was decided, what is next.
Product and rules: `docs/ROADMAP.md`. Repo `weareheadless/platform`, local
`/home/admin/headless-platform` (branch `main`, last commit `5b7d1a8`).

## Where we are (read this first)

Today shipped three things on top of the earlier work: the five design packs, the engine/front
split (every site), and a first-build pipeline that picks a design and a creative direction per
business. The next step in the agreed order is **Workers for Platforms with custom domains**.

| Milestone / item | State |
| --- | --- |
| A0 Proof (#22) | Done. Left: HTML caching (Workers Cache is disabled under WfP: plan another way), TTFB ~0.3-0.9 s. |
| A1 The loop (#26 chat tools, #27 chat panel, #30 two-minute start) | Done and live. Changes go live per chat turn with a snapshot and Undo. Close the issues. |
| A2 Accounts and billing (#4 Clerk, #5 Stripe) | Done in code and live (test mode). Left: the real price, Stripe live mode. Close the issues. |
| Design packs (added) | **Live.** Five designs (atelier, volt, hearth, meridian, prism), picker with thumbnails, "Choose for me". Demos: see "Links". |
| Engine/front split (added) | **Live on all sites since 2026-12-05.** Engine `f0da73d02f7a`; new sites get front `603f93380940`. Release gate proven both ways. See "Decided architecture". |
| First-build pipeline (added) | **Live.** Design + creative direction picked in one model call; direction text and its photo set drive writers and look. Measured: physiotherapy 80 s (Meridian), cleaning 126 s (Hearth + cleaning direction); chat change 24-52 s. Target < 2 min. |
| A3 #32 Custom domains + Workers for Platforms | **Live (2026-12-06).** Every site is a Worker in the `wh-sites` namespace (trusted), served by `wh-dispatch` at `https://<id>.weareheadless.site`; no account `wh-site-*` Workers remain. Sites zone `weareheadless.site` (c77da3a5…, sites only): wildcard + `*.weareheadless.site/*`, Cloudflare for SaaS with fallback origin `domains.weareheadless.site` and catch-all `*/*`; apex → weareheadless.com. Owners' domains: CNAME to `domains.weareheadless.site`, connected from the app's domain panel (paying customers); proven: active in 80 s, HTTPS, platform address 301s to it. Visitor page cache in the dispatcher (60 s; never the app frame, editors, engine paths). Site clock (DO) replaces the cron. Verified after the move: all 31 sites 200 at their new address (`migrate-to-namespace.mjs`), sign-up → site online 26 s → first build 123 s → chat change 28 s → Undo, release gate in the namespace (24 pages identical). **Never put a catch-all route on weareheadless.com** (zone routes beat Workers Custom Domains; it took the app down for ~1 min). |
| Connectors + owner's Google/Microsoft for mail and calendar (added) | Decided (see architecture). Not started. Google OAuth app verification needs the user and takes weeks: start early. |
| A3 #33 Search Console + GA4 + CrawlSEO | Not built. Decided: Search Console and GA4 come **through CrawlSEO** (it owns those connections); the app gets one CrawlSEO API connector showing opportunities, analytics, PSI, crawl state. |
| A3 #23 Shop opt-in | Replaced: designs show products with Stripe Payment Links (`buy_url`); becomes the Stripe connector (owner's account, Stripe Connect). |
| A3 #24 SSO to the editor | Done (one-time code). Summaries part not built. |
| B Growth for any site (#1-#3, #6-#18, #20) | Not touched in this track. |

### Shipped 2026-12-06 afternoon (`522eb62`; engine 39c78c4babcf, front e4938e860cc9)

- **Buy a domain** in the app's domain panel: Cloudflare Registrar API (beta), owner price = cost + $10 rounded to .99/year, yearly Stripe Checkout (collects registrant details, requires accepting Cloudflare's Domain Registration Agreement, stored as terms_accepted_at), registration only for an active subscription, exclusive claim, idempotent, then custom hostname (+ zone CNAME live). `REGISTRAR_MODE = "sandbox"` (packages/sites/src/registrar.ts); the token has Registrar Sandbox admin + Registrar read only. **Exactly one real registration test, only with the user's go**, on a domain worth keeping; grant Registrar write for that run only. User dashboard steps before it: default registrant contact, accept the agreement, payment method. Sandbox registrations send real-looking "You've successfully registered" emails: reuse one test name. Auto-renew is set at purchase; it can't be turned off via the API yet (a cancelled domain plan records a note to do it in the dashboard).
- **Plan $19/month** (Stripe test price `price_1Ujf9iCSkp4EL8o9AenetndE`).
- **No invented contacts by construction**: packs carry no contact facts or contact menu items; `front/src/kit/menu.ts` hides contact-less links/empty columns; apply-design sets the design's footer headings; the first build writes headings for the business (`menu_update`) and adds contact items only from the owner's facts. EmDash rejects empty-URL menu items.
- **Volt CLS 0** (own display-font fallback); **sign-in loop** for new customers fixed (`homeFor`, /start waits).
- **Ops**: `POST /api/ops/rebuild` (OPS_TOKEN in /SOCIAL/configs/headless-ops.env) rebuilds a site from its brief with today's pipeline; Fresh Start rebuilt with it (Hearth + cleaning-service, footer "Our cleans / Fresh Start / Practical", no contact links).
- Verified: sign-up → online 23 s → first build 93 s → chat 30 s → Undo (yoga studio, deleted after).
- Working mode: the orchestrator plans/reviews; coding goes to DeepSeek subagents (`commandcode/deepseek/deepseek-v4.1-flash`, `deepseek-v4-pro` for larger work), no commits/deploys by workers.

### Shipped 2026-12-06 evening (`9905115` … `fccbbca`)

- **Multisite**: `/c/<customer>/site/<site>`, WH switcher (operator sees every account), site ids from the business name, $19 plan per site (subscriptions.site_id), 3 free sites per account (operators exempt), owner deletion. Tests: `shot/multisite-e2e.mjs` (7/7).
- **Admin**: `PLATFORM_ADMIN_EMAILS` = valle.benjamin@gmail.com (verified Clerk email → operator everywhere, admin in every editor). Password `/login` kept for old test scripts.
- **Contact forms**: ContactForm in every design's contact section; Events v1 `POST /wh-events-v1` stores into `submissions` then pings the hub with ids; hub re-reads, claims once (`hub_runs`), `mail.deliver v1` via the `send_email` binding (EMAIL) to the account's verified admin emails, Reply-To the visitor. Proven live on Fresh Start.
- **First build**: home page written by 2–3 parallel group writers merged by key; measured 67–95 s (bakery 78 s, dentist 67 s), chat 10–14 s. Chat edits merge by block key, short write confirmations.
- **Photos**: shared Unsplash catalogue (photo_catalog/photo_queries, 30-day cache, strict relevance fallback), images hotlinked, one download ping per (site, photo) after the response, credits on every image + footer line. The demo key's 50/hour is the binding limit in testing; production access pending (describe the AI as suggesting photos the owner reviews). The cleaning set lacks download_location/profile links (data to fill).
- **Ops**: schema sync/apply-design wait for the uploaded engine (x-wh-engine); tests delete their sites and Clerk org/user (`shot/clerk-cleanup.mjs`); `delete-sites.mjs --customer`.
- Another session works in this repo (it created `wh-test-adapter-emdash`): commit only your own files.
- Remaining before domain purchase: Stripe live (user's keys), Unsplash production + Google OAuth (outside reviews). Domain purchase last, one real test with the user's go.

### Shipped 2026-12-07 (`0d53564` … `e322f1e`; engine 9ae20b9697d4, front d58a636f48dd)

- **weareheadless.com is on the platform**: site `weareheadless-com` (owner's account, design `studio`), English only. Cutover 2026-12-07: Workers Custom Domains weareheadless.com + www → wh-dispatch (override_existing_origin), HOSTS `weareheadless.com`/`www…` → weareheadless-com, `canonical:weareheadless-com` = weareheadless.com (www and the platform address 301 to it), /es, /fr → 302 English (EmDash redirects, reached via compose's 404 fallback), indexable. **Rollback**: reattach both hostnames to `helloada-weareheadless` (kept deployed ~30 days); KV/canonical can stay.
- **Owner home = one feed** (Feed · Website · Pages · Posts · Settings): weekly story, pinned decisions with previews/why/what happens, research rating, advanced data. Research findings + ratings need CrawlSEO PR weareheadless/crawlseo#278 (draft; merge + deploy pending the user).
- **Platform fixes found by the move**: redirects reach the engine (compose: front 404 → engine 3xx), sitemap home `/`, sitemap/robots on the request host, canonical-host 301 for any host, og:title from the SEO title, theme `wordmark`, MCP token minted on first use, **sites indexable once the first build completes** (every site had been noindex; Fresh Start fixed; `set-indexable.mjs`).
- Follow-ups: studio og.jpg/favicon live in front/public (shared) — move to the site's media; translations (EN only; multilingual is platform work, ~2–4 weeks); stickman reacting to live platform events, live research hero, homepage changelog margin notes (website ideas 1, 5, 2) now build on the platform site.

### Atlas: content first, map behind it (2026-12-08, `design/atlas`)

The map-led journey was the wrong hierarchy. The homepage is a website that happens to
have a living background:

- **The page leads.** Statement, destination chooser, then four city blocks. Each block
  carries its own counts, asking floors, exact neighbourhood links and four comparable
  property cards (photo, name, place, price state, beds, area, delivery).
- **One camera owner.** `lib/map-background.ts` reads the section the reader is in
  (`[data-context]` + JSON `data-focus`) and travels there once, with a 24 px enter and
  72 px leave margin so a boundary cannot oscillate. It never scrubs scroll pixel by pixel
  and never captures the wheel. There is no explore/resume mode; direct exploration stays
  on `/map`.
- **A city is a place.** Selecting one is an ordinary anchor to its block, so the content
  is there before the camera moves. The block scopes the GeoJSON source to its own town
  (`data-scope-town`), so unrelated dots and clusters leave.
- **A city page walks its neighbourhoods.** `/towns/[slug]` opens on the city's ground and
  lists the neighbourhoods it actually publishes; each row is its own camera target.
  `/listings?neighbourhood=` filters on the catalogue's exact value.
- **Still first.** First paint is the plate; the map loads on engagement (scroll, pointer
  or key), not on page load. Reduced motion and Save-Data keep the still; no JavaScript
  keeps the still, the copy and every link.
- `scripts/verify-atlas-background.mjs` covers both locales at 1440/390: still-first, no
  map bytes before engagement, city travel and reverse, town scoping, neighbourhood rows,
  exact filtering, no scroll hijack, reduced motion and no-JS. `verify-atlas.mjs` keeps the
  52-run page harness; its homepage assertions now read the living background.

The Atlas map was doing too much: a seven-second tour, price filaments redrawn every frame,
an animated sea, a live sun that repainted the whole ground, a scan line, an inset, a six-item
readout rail and a globe that had no world behind it. The data it drew was good; the machinery
was not.

- **Still first, everywhere.** Home, listings, town and listing pages show the pre-rendered
  plate and its pins. `/map` shows the city's plate (the coast when no city), a coral pin on the
  selected development, and one control: *Explore the map*. No MapLibre bundle, tile, glyph or
  POI fetch before that press; Save-Data keeps the still.
- **One live map, demand-driven.** The tour, beams, sea animation, sun/sky, scan, inset and
  rail are gone. The catalogue is native MapLibre layers — clusters with counts at the coast,
  one dot per development up close, coral for the top tenth and the selection, hollow for an
  unknown price — plus the POI chips that were already DOM. Buildings are ivory extrusions at
  z ≥ 13.6 on desktop only. The camera makes one framing move, then idles; the map renders only
  when something changes.
- `verify-atlas.mjs` follows the new contract: `/map` inert until the control is pressed, live
  after it, clusters and dots present, buildings on desktop only, no beams/tour/sun/sea.

### Next steps, in the agreed order

1. ~~**Workers for Platforms + custom domains (A3 #32).**~~ Done 2026-12-06 (see the table). Original plan kept below for reference. Moves sites off the 500-Workers cap (31
   `wh-site-*` Workers today) and gives the plan its product.
   - One dispatch namespace (`wh-sites`), one dispatch Worker routing a hostname to its site
     script; `uploadSiteScript` uploads to
     `/workers/dispatch/namespaces/<ns>/scripts/<name>` instead of `/workers/scripts/<name>`
     (same multipart metadata; bindings D1/R2/Images/DO must be checked under WfP). Tags per
     script: site id, engine, front.
   - Namespaced scripts have **no workers.dev URL, no cron triggers, no `caches.default`, no
     gradual deployments**. So: a platform hostname per site through the dispatcher (e.g.
     `<id>.sites.weareheadless.com`, wildcard on a zone we own), EmDash scheduled publishing via a
     Durable Object alarm instead of cron (check what EmDash's cron does: `manifest.crons`), HTML
     caching designed separately.
   - Custom hostnames: Cloudflare for SaaS on the platform zone (fallback origin = dispatcher);
     owner points a CNAME, or a domain bought from us has its DNS as a zone in our account (then
     mail records for Google Workspace / Microsoft 365 can be written automatically, see
     architecture). Registrar for "buy a domain from us": open (check Cloudflare Registrar API
     availability for resale; else a registrar with a reseller API).
   - Migration = move each site's script into the namespace with its own D1/R2 and front; the
     release gate's canary and `update-sites` must speak both until done; then the app's links,
     iframe origins (`frame-ancestors`), the editor SSO URL and `siteNames().url` change.
   - App: "Use my own domain" flow (connect existing domain, or buy), status of DNS/SSL, the
     plan's Checkout tied to it.
2. **Events v1 + hub + Google/Microsoft connectors**: forms sent from the owner's own mailbox,
   bookings into their calendar (`booking v1` endpoint for slots), Cloudflare Email Service
   fallback from our domain. User action first: Google Cloud project + OAuth consent screen
   verification (gmail.send, calendar events).
3. **Stripe connector** (Connect), **Google reviews** → testimonials (full list needs Business
   Profile API access), **CrawlSEO connector** (#33).
4. **Price + Stripe live mode** before the first real customer.

Small items that should not wait for those: Volt home CLS 0.067 (> 0.05); the one chat turn
that never got a reply (not reproduced); `/c/<id>/opportunities` redirect loop for brand-new
customers (seen in a log); close GitHub issues #4, #5, #22 (rest), #26, #27, #30.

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
   `/_emdash/api/media/file/`. `site/src/pages/wh-content-v1.ts`.
   **Content v2** sits beside it and answers the same plus locale (`en`/`es`), field filters,
   ordering and cursor pages, for the structured collections an external pipeline writes
   (`listings`, `places`, `signals`, `lists`, `datasets`). `site/src/pages/wh-content-v2.ts`;
   the front's client is `front/src/kit/content-v2.ts` (`emdash/content-v2`). An engine release
   lists both (`contracts: ["content-v1","content-v2"]`), so a v1 front still pairs. Sites are
   bilingual: Astro i18n, default `en` unprefixed, `es` under `/es`, `es` falls back to `en`.
   The pipeline import contract (REST writes, media, a narrow token) is `docs/CONTENT-V2.md`.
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


## First build: design, creative direction, photos (live, `5b7d1a8`)

**What the user expects (2026-12-06, said plainly):** the owner clicks Create and a finished,
original site appears in **under two minutes**, with its own copy and Unsplash photos. Nobody on
our side touches a page. Fixes go into the pipeline, never into a customer's site by hand.

How it runs (`apps/web/src/lib/sites.ts`, `webmaster.ts`):
1. **Create** (`startSiteCreation`): the site is provisioned (~16-20 s) while `pickDesign`
   (one model call, JSON `{design, direction}`) chooses a design from the release manifest and,
   within it, a creative direction from those that design offers. Only the id's format is
   normalised; an unknown direction stays null (the recipe alone guides). Stored in
   `sites.design` and `sites.direction` (migration 0013). The design's pack goes on before the
   owner sees the site.
2. **First build** (`firstBuildTurn`): reads the site in one go; on a design site no planner
   (the recipe plans); in parallel: the look (palette from the recipe/direction, menu labels,
   title + tagline), the catalogue (products and questions from the owner's words only), one
   writer per page; a summary call writes the owner's message from what actually happened.
   - Each writer gets only the fields of the section types on its page (was all 58) and 4
     rounds; that took a build from 126-182 s to 80 s.
   - The recipe and the direction are in every system prompt (`designSystem`), also for later
     chat turns, so changes stay in the business's voice.
3. **Photos**: with a direction that ships a photo set (`directions/<kind>.photos.json`), writers
   write `{"photo": "<keywords>", "alt": …}` and code resolves it from the set by tag overlap
   (`resolvePhotoKeywords`); any image field left empty gets the next unused photo
   (`fillEmptyImages`). Otherwise the photo tools search Unsplash live (`photos.ts`); the demo key
   allows 50 requests/hour (~3 builds), after which a build keeps the sample photos and says so.
   The catalogue helper always searches Unsplash for product photos.

Directions that exist: **one**, `hearth/directions/cleaning-service.md` + `.photos.json` (8
cleaning photos). Every other business kind runs on its design's recipe alone.

**Open question for the user (photos):** they want Unsplash photos chosen per site, not a
curated set. The photo set was added because the demo key's hourly limit wrecked builds; with
Unsplash production access (user is applying) live search stops failing and sets could be
dropped or kept only as the fallback. Don't author more sets by hand without agreeing this.

Still wrong in the last cleaning build: one bakery label survived ("4 on the counter", now named
in the direction); the cleaning direction is the only one.

Tools: `apps/web/scripts/pick-design-test.mjs "<brief>"` (which design/direction the picker
chooses; one model call over the same provider chain), `/home/admin/shot/workspace-e2e.mjs`
(`DESIGN=auto|<id> ABOUT=… CHANGE=… OUT=…`: sign-up → create → first build → chat change → Undo,
with Clerk testing tokens), `visual-snap.mjs <out> <base> [paths]` (full-page reduced-motion
screenshots for before/after pixel comparisons).

## Links

- App: https://app.weareheadless.com
- Design demos (all on the split): `https://demo-<id>.weareheadless.site` for
  atelier, volt, hearth, meridian, prism. Second pages: atelier/volt `/shop`, meridian/prism
  `/contact`, hearth `/visit`.
- The user's own site (Fresh Start Cleaning, don't delete):
  https://weareheadless-38cc74.weareheadless.site

## Atlas: a data-led design pack (2026-12-06, `design/atlas`)

The first design pack for **data-led real-estate sites**: pages drawn from the structured
collections (`listings`, `places`, `signals`, `datasets`), bilingual, with the map as the
signature. It is generic — Costa Atlas ("Riviera Maya, measured.") is the first site using it,
not a special case.

- `front/src/designs/atlas/` — `routes.json` + `pages/*.astro` (home, listings, listing, towns,
  town, pulse, method, 404), `Shell.astro`, `design.css`, `motion.ts`, `pack.json`,
  `make-pack.py`, `recipe.md`, `README.md`. The front now has one catch-all route
  (`src/pages/[...path].astro`) that asks the active design's routes first and then the
  `pages` collection; `Base` accepts `lang`, `alternates` and a `head` slot. A design without
  routes behaves exactly as before.
- The home page is the map: no photo banner. A tour flies development to development (fresh /
  stale first, recent pulse first, towns alternating, ~7 s a stop) with that stop's widget
  (price and state, per ft² vs the town median, beds, delivery, change since the price list,
  nearest beach and cenote from the POI layer, latest pulse, Open). Pause/play, prev/next, a
  counter, "Open the index"; drag/scroll pauses and it resumes after 15 s idle; space and
  arrows; reduced motion / Save-Data do not fly. The headline and tagline are a thin HUD line
  with live figures. The first paint is the data-drawn poster plus the first widget; the
  widget's price is the LCP, never MapLibre.
- The signature map: a no-library canvas point map at first paint, then self-hosted MapLibre +
  Protomaps drawn as colour fields with a dot texture: turquoise sea with a pale shallow band,
  green jungle, a warm sand band at the waterline, ivory land, a crisp ink coast over a white
  surf glow, masked and fogged into the page so the tile extract has no edge. Buildings are
  solid ivory `heights.pmtiles` extrusions lit by a warm south-west sun (thin ink footprint
  edges; phones keep the volumes at a z13 cap); listings are screen-space light filaments
  (gradient, additive glow, ivory halo, base ring, coral for the top tenth of the view, hollow
  when unknown) with name + price in the HUD. The active tour stop is taller and brighter with
  a base pulse and a leader to the ink widget; the others dim. The camera is per page: home
  tours one development at a time at pitch 60, listings frames the filtered set (clusters when
  zoomed out), town and listing sit where buildings read. Scan sweep, coast inset, birds;
  static frame under reduced motion.
- The listing page is the same quality as the home: on desktop the first viewport is an ink
  panel (`#141413`, ivory text, coral accents) with the title, the price and its state, and
  four figures (size range, bedrooms, delivery, price per area against the town median),
  beside the 3D map framed on the building with its beam lit, the nearest published
  neighbours and the coast; the panel is top-aligned under a capped lead. On a phone the map
  leads as a 38vh strip, then the panel with no empty lead. Then a large horizontal photo
  strip (scanline, panoramas excluded, the cover kept once), the description when present,
  what is around from the listing's own POI metrics (nearest place per category, straight-line,
  attribution), price state/history, that listing's pulse, and an email-only brochure form.
  The map loads after paint; the LCP is the title or the price; CLS 0; the skip link is clipped
  until focused. No visitor-facing "not translated" notice or badge is shown: missing prose is
  absent. `scripts/check-towns.mjs` reports every listing whose stated town disagrees with the
  nearest published town centroid (a data report; the front never guesses a town).
- The map follows the real sun (`lib/sun.ts`, a low-precision solar position, no library): its
  azimuth/altitude drive MapLibre's light. Day and midday are neutral bright; dawn and golden
  hour are a 12–14% warm grade over the same fields, a low warm light on the walls and a thin
  haze in the fog — never a recolour, so the sea stays turquoise, the jungle green, the coast
  crisp and the building faces light. The light's polar angle is clamped below 20° and its
  intensity kept low, with a light warm-grey base on the extrusions, so shaded faces and roofs
  stay above 0.55 luminance instead of going brown; the grade check samples the home view, the
  town map and the listing map at dawn, golden hour and noon. Night is a deep blue-ink ground
  with ivory building edges and brighter filaments; the home header and the tour controls
  invert to ivory, and every text pair keeps AA. The price-per-area label follows the unit
  actually shown (m² when a stale rate leaves the source per-m²), in the tour widget, the
  listing panel and the town page. The sea reads
  the pipeline's `datasets/marine` row (the `stale` flag or an `as_of` older than 6 h, or a
  missing/town-less row → a calm default) and drifts the sea dot field by wave direction,
  period and height — one small pattern pass, off under reduced motion and Save-Data, slower
  on phones. A HUD line reads `Waves 1.54 m · 8.5 s · from ESE (113°) · sea 28.7 °C`; the
  `attribution` string is in the map's attribution box (the `licence` on hover), and a lagoon
  town (Bacalar) reads `Lagoon · calm` with the offshore temperature labelled as the
  Caribbean. Debug values: `?t=2026-12-07T06:30` (local Cancun time) and `?sea=rough`. The
  marine fixture is loaded by the dev shim only when the live row is absent; the shipped
  front never shows a fake observation.
- Data rules live in `lib/model.ts` and are checked by `scripts/check-model.mjs`: price states
  (fresh / stale + date / expired → status unknown + last seen), the 48-hour FX window (an
  older rate shows source currency only and removes the beams), m² canonical with ft² a
  conversion, price per area from one unit (median of published typologies, or entry price ÷
  entry size ≥ 20 m² within 3× the town median; never the first typology, never min ÷ max;
  suppressed when the pair is not one unit or the price is expired), source lines with the
  currency code first (`Source MXN 3,071,326 · FX 7 Dec 2026`), JSON-LD in source currency,
  no "appreciation"/"best"/document links.
- Spanish pages never show English prose: where an `es` row is missing, the page renders the
  English row's facts (labels, types, amenities and categories from code) and omits the prose.
- Preview: `front/scripts/atlas-dev/` (dev-only engine shim over the site's REST API, a Vite
  plugin, a built-preview proxy). Acceptance: `scripts/verify-atlas.mjs` (48 runs: 12 pages ×
  en/es × 1440/390; screenshots, CLS, overflow, one h1, console errors, forbidden strings,
  price states, locale currency, hreflang).

## Design packs (live)

A design is one folder `front/src/designs/<id>/` (contract in its `README.md`): `design.json`
(name, tagline, bestFor, ecommerce, fonts, pages), `blocks.json` (section types `<id>_*`, read by
the engine's seed), `blocks/*.astro`, `Shell.astro`, optional `Product.astro`/`Post.astro`,
`design.css` (inlined only when active, scoped `html[data-design]`), `motion.ts` (after paint,
GSAP + Lenis), `pack.json` (starter pages, menus, theme, entries; built by `make-pack.py`),
`recipe.md`, optional `directions/<kind>.md` (+ `.photos.json`). Shared `_shared/motion-kit.ts`,
`_shared/liquid.ts`.
- `atelier` editorial luxury shop (liquid WebGL reel, pinned lookbook, Payment Link button);
  `volt` streetwear shop (pinned rail, countdown, tickers); `hearth` local business (stacking deck,
  curved ribbon, menu card, Visit with directions, phone bar, open-now); `meridian` professional
  services (sticky services, counters, booking follower); `prism` studio/tech (raw-WebGL field,
  scramble, pinned process).
- Engine side: `site/scripts/compose-seed.mjs` builds `seed/seed.json` (gitignored) from
  `seed/base.json` + every design's `blocks.json`; `site/src/designs.ts` reads `design.json` /
  `pack.json` for `/wh-apply-design` (theme, menus, pack pages, starter entries).
- Release manifest `designs` (per front version) carries name, tagline, bestFor, ecommerce,
  pages, recipe, directions (text + photos). The app reads it for the picker and the prompts.
- Preview a design change on its demo only: `site/scripts/preview-design.sh <id>` (builds front +
  engine, stores both unpromoted, `update-sites --release <e> --set-front <f> --design <id>`).
- PSI mobile after the split: hearth 98 (CLS 0), volt 98 (CLS 0.067), Fresh Start 99.

## What works today (app.weareheadless.com)

1. **Sign-up** (Clerk, email + password/code; Clerk's organisation step), lands on the Website
   page. Operator signs in at /login.
2. **Create my site**: name + description + design picker ("Choose for me" default). Online in
   ~16-20 s: own Worker `wh-site-<id>`, own D1 and R2, engine + front.
3. **First build** (automatic, above): 80-130 s measured today.
4. **Workspace**: the live site beside the webmaster chat; every turn snapshots first, then goes
   live; Undo on the latest change; Saved versions (restore, download). Computer/Phone toggle.
5. **Content tab**: EmDash embedded, content only (products, posts, testimonials, faqs, media),
   customers are editors.
6. **Billing** (test mode): "Use my own domain" → Stripe Checkout / portal. The domain step itself
   is not built yet.
7. **Editor SSO** (one-time code → site session).

## Architecture (code map)

- **Engine** `site/` (Astro 7 + EmDash 1.7 on Workers; renders no public pages):
  `src/worker.ts` (EmDash Worker + setup guard + admin branding), `src/auth/*` (platform ES256
  token or the site's session cookie; `wh-sso`), `src/media/unsplash.ts` (provider "unsplash":
  base URL in `meta.raw`), `src/pages/wh-content-v1.ts` (the content contract),
  `src/pages/wh-content-v2.ts` (locale/filter/page reads, beside v1),
  `wh-schema-sync.ts` (schema-only additive sync), `wh-apply-design.ts`, `src/designs.ts`.
- **Front** `front/` (the owner's public site): `src/pages`, `layouts/Base.astro`,
  `components/`, `designs/`, `kit/` (the front's `emdash`, `emdash/ui`, `emdash/page`: data over
  the contract via `engine.ts` / `siteOnce`, EmDash 1.7.0's Portable Text renderers in `kit/pt`,
  `Head.astro` = EmDash's SEO head, `Image.astro` + `media.ts` incl. the engine's `/_image` for the
  site's own photos; `kit/content-v2.ts` is content contract v2, imported as
  `emdash/content-v2`). `front/scripts/link-deps.sh` links `site/node_modules` (shared install).
- **Composition** `compose/main.mjs` (routes engine paths, stamps `x-wh-engine`/`x-wh-front`).
- **Provisioning** `packages/sites/`: `src/release.ts` (`openRelease(store, engine?, front?)`,
  `frontFingerprint`, `currentVersions`), `src/provision.ts` (`uploadSiteScript` with
  `FRONT_VERSION`/`ENGINE_VERSION` bindings, `siteFront`, `createSite`, `syncSiteSchema`,
  `applyDesign`, `siteApi`, `mintMcpToken`, `mintPipelineToken`, `deleteSite`), scripts
  `release.mjs` (engine + gate),
  `release-front.mjs`, `update-sites.mjs`, `create-site.mjs`, `mint-pipeline-token.mjs`,
  `build-store.mjs`.
- **App** `apps/web/` (Next 16.3 on OpenNext / Workers): `lib/sites.ts` (creation, `pickDesign`,
  `readDesigns`), `lib/webmaster.ts` (`runLoop`, `webmasterTurn`, `firstBuildTurn`, photo
  resolution), `lib/photos.ts`, `lib/llm.ts` (chain OPENCODE → COMMANDCODE → OPENROUTER, DeepSeek
  V4.1 Flash), `lib/billing.ts`, `lib/snapshots.ts`, `site-publish.ts`, `auth.ts`, `accounts.ts`;
  UI `components/workspace.tsx`, `site-frame.tsx`, `webmaster-chat.tsx`, `your-site.tsx`.
- **Platform D1** `headless-platform`: migrations through `0013_site_direction.sql`.
- **Releases bucket** `wh-site-releases`: `current.json` `{version: <engine>, front: <for new
  sites>}`, `releases/<engine>/`, `fronts/<front>/`, `assets/<hash>`.

## Commands

Node 22 at `/home/admin/.local/bin`. From `/home/admin/headless-platform`.

```bash
# Engine change → every site (front bytes untouched; the gate blocks any public-page change)
cd site && npm run build && cd ..
set -a; . /SOCIAL/configs/cloudflare.env; set +a
PLATFORM_SIGNING_KEY_FILE=/home/admin/.platform-site-signing-key.json node packages/sites/scripts/release.mjs   # [--no-promote] [--canary split-b] [--no-gate]
set -a; . /SOCIAL/configs/cloudflare-sites.env; set +a
PLATFORM_SIGNING_KEY_FILE=/home/admin/.platform-site-signing-key.json node packages/sites/scripts/update-sites.mjs [siteId ...]
#   read every FAILED line; update-sites waits for the new engine before the schema sync, since a
#   site right after upload answers with the old version for ~20 s and the old seed would apply

# One site's content pipeline token (content/media read+write only); written to the file, mode 0600
PLATFORM_SIGNING_KEY_FILE=/home/admin/.platform-site-signing-key.json node packages/sites/scripts/mint-pipeline-token.mjs <siteId> <tokenFile> [--name <label>]
#   what to call with it: docs/CONTENT-V2.md

# Front change (designs, layout, rendering): a new front version; no site changes by itself
cd front && sh scripts/link-deps.sh && npx astro build && cd ..
node packages/sites/scripts/release-front.mjs            # promotes it for NEW sites; --no-promote
update-sites.mjs --set-front <front|current> <siteId ...>  # the owner's choice / disposable sites only

# App
export NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=$(grep -oP '^NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=\K.*' /SOCIAL/configs/clerk.env | tr -d "\"'")
cd apps/web && npx tsc --noEmit -p . && npx next build --webpack && npx opennextjs-cloudflare build && cd ../..
npx wrangler deploy --config apps/web/wrangler.jsonc   # then POST .../workers/scripts/headless-platform/subdomain {"enabled":true}
npx wrangler d1 migrations apply headless-platform --remote --config apps/web/wrangler.jsonc
#   check the deploy really happened (an interrupted build once left the old app live)

# Logs: npx wrangler tail headless-platform --format pretty | grep webmaster   (box token can't read observability)
# PageSpeed: PSI_KEY from /SEO/.env.local (GOOGLE_PAGESPEED_KEY; never print it)
```

Push: `GIT_SSH_COMMAND="ssh -i /home/admin/.ssh/github_weareheadless_ed25519 -o IdentitiesOnly=yes" git push origin main`;
commit with `-c user.name=Ben -c user.email=noreply@weareheadless.com`.

Browser tests in `/home/admin/shot/` (Playwright; run scripts from that folder so `playwright`
resolves): `workspace-e2e.mjs`, `visual-snap.mjs`, `design-shots.mjs` (`BASE=`),
`design-thumbs.mjs <id>`, older operator/customer scripts (`two-minutes.mjs`, `chat.mjs`,
`billing-e2e.mjs`, `signup.mjs`, …). Clerk pages never reach networkidle (use "load").

## Credentials (never print them)

- App Worker secrets: CLOUDFLARE_SITES_TOKEN, SITE_SIGNING_JWK, SITE_TOKEN_KEY, OPENCODE,
  COMMANDCODE, OPENROUTER, UNSPLASH_ACCESS_KEY, CLERK_SECRET_KEY, STRIPE_SECRET_KEY,
  STRIPE_WEBHOOK_SECRET, SESSION_SECRET, OPERATOR_PASSWORD_HASH. Vars: CLOUDFLARE_ACCOUNT_ID,
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY, STRIPE_PRICE_ID. R2: SITE_RELEASES, SITE_SNAPSHOTS.
- Box: `/SOCIAL/configs/cloudflare.env` (releases, app deploy), `cloudflare-sites.env` (sites;
  for create-site export `CLOUDFLARE_API_TOKEN=${CLOUDFLARE_API_TOKEN:-$CLOUDFLARE_SITES_TOKEN}`),
  `llm.env` (OPENCODE, COMMANDCODE, OPENROUTER), `editorial.env` (Unsplash), `clerk.env` (dev
  instance shared with HelloAda), `stripe.env`, `github.env`; platform signing key
  `/home/admin/.platform-site-signing-key.json` (`.private`).

## Side effects to remember

- Enabling organisations in the shared Clerk instance makes every signing-in user, HelloAda's
  included, set up an organisation (accepted).
- Stripe webhook `https://app.weareheadless.com/api/stripe/webhook`; its secret exists only as the
  Worker secret.
- The template footer no longer says "Powered by EmDash" (every site's footer changed once).
- Fresh Start's menus were rebuilt by hand after the pre-fix menu reset (primary: Services, How
  it works, What's included, Questions, Contact; footer columns Cleaning / Fresh Start Cleaning /
  Get in touch). No phone or email was invented. Check them with the owner.

## Sites (7 Workers in the wh-sites namespace, cleaned 2026-12-06)

- **Don't delete:** `weareheadless-38cc74` (the user's Fresh Start Cleaning, rebuilt with the
  pipeline 2026-12-06: Hearth + cleaning-service).
- Kept on purpose: `demo-<design>` ×5 (the picker's "See it live" links), `split-b` (release-gate
  canary: keep it on the split with a front).
- Everything else is test residue and is deleted: `packages/sites/scripts/delete-sites.mjs <id ...>`
  (Worker, D1, bucket, app rows, snapshot files; refuses anything not matching the disposable
  prefixes clerk-test-/wh-test-/proof-/split-a/wfp-probe/rel-) and `--orphans` (databases and
  buckets without a Worker, e.g. a release snapshot whose cleanup hit the rate limit).
  `workspace-e2e.mjs` deletes its own site after the run unless `KEEP=1`. Mind the API limit
  (1200 calls / 5 min) on bulk deletes.

## Known gaps

1. Custom domains / WfP not built (next), yet the plan charges for a domain.
2. Unsplash demo key: 50 requests/hour (user applying for production; wording suggested earlier:
   owners build their own site with an AI that suggests photos per section, previewed by the
   owner, hotlinked and credited, previews never stored).
3. OpenCode balance empty: every call falls through to Command Code (cost_usd null).
4. Volt home CLS 0.067.
5. One chat turn got no reply (message saved, nothing written; not reproduced).
6. `/c/<id>/opportunities` redirect loop seen for a new customer.
7. Only one creative direction exists; bakery sample words can survive in non-bakery Hearth
   builds outside it.
8. No HTML caching; owner-uploaded photos resized by the engine's `/_image` (works), Unsplash via
   its CDN.
9. Stripe live mode, the real price.
10. A stuck EmDash migration lock shows as FAILED in update-sites; release by hand.

## Open decisions for the user

- **Price** of the one plan (placeholder 29 USD/month, test mode): `apps/web/scripts/stripe-setup.mjs <cents> <currency>`.
- **Photos**: live Unsplash only (after production access) vs. direction photo sets as fallback.
- **Google OAuth app** for the mail/calendar connectors: Google Cloud project owned by
  weareheadless, privacy policy page, verified domain; then we prepare the consent screen.
- **Domains**: registrar for selling domains; whether bought domains always get their DNS in our
  Cloudflare account (enables automatic mail setup).
- weareheadless.com offer page copy (reviewed earlier, not changed; source not in this repo).

## Background (earlier work, still true)

- Workspace (`components/workspace.tsx`): chat docked beside the live site; changes go live per
  turn with a snapshot; Undo restores it; plan pays for the custom domain only. Shell v2: icon
  rail + thin strip, compact headers. Content tab: EmDash embedded, branded weareheadless, dark,
  content only; pages/theme/code hidden.
- Headless content model: collections `products`, `posts`, `testimonials`, `faqs` hold content;
  layout, look and code are the AI's (`pages`, `theme`, `code` hidden). The catalogue helper fills
  products and questions from the owner's words only.
- Schema sync applies schema only (`0f6abfa`): it used to reset owners' menus on every fleet
  update.
- Superseded: shared Mailflare, Qboxmail, Cal.com (mail/calendar now through the owner's
  Google/Microsoft); drafts-then-Publish (changes go live with Undo).

GitHub: closed #21, #28, #29, #31; done but open #4, #5, #24, #26, #27, #30, #22 (mostly).
Pending suggestions not acted on: redirect Susi's dead article slugs, expiry rule for Susi's
approved-not-made social ideas, rotate the GitHub PAT in `/home/admin/ghbuild/site`, narrow
site-agent's token.

## Rules that hold

- The owner clicks Create; everything after is the pipeline. Never fix a customer's site by hand
  as a substitute for fixing the pipeline. First build under two minutes.
- We hold no site state: content, revisions, media live in the site. We keep the conversation,
  publish record, snapshots, subscriptions; run no build or shell for a customer.
- Changes go live per chat turn with a snapshot first; Undo restores it.
- A platform release never changes the owner's public site (front) or data (the gate enforces
  the first, schema-only sync the second).
- The webmaster never invents business facts, not even placeholders.
- One app, many tenants: per customer only identity, isolation and externally issued mappings.
- Never spend money silently on a customer's behalf; customer MCP tokens read-only.
- Test on disposable customers only; Clerk testing tokens, no bot-protection bypass.
