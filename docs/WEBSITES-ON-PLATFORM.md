# Step 5 — Every website on weareheadless

Decided 2026-12-17 (user). Serves the one-website workspace (owners edit every site the same way)
and the content platform (articles land on every site). Inventory: evidence report of 2026-12-17
(summarised below). Rules: ARCHITECTURE.md rules 1–7; one mechanism for every site; prove on a
disposable site or our own (weareheadless.com), never first on a customer; every customer domain
switch waits for the user's press.

## Decisions
1. **Every site = one repo + one container** (rule 7). The container edits, previews (dev server)
   and publishes. What differs per site is only its **hosting**, one of three, chosen by what the
   site is, never by tenant:
   - `platform` — EmDash site on `wh-sites` (shared engine, fleet-updated by inheritance; the
     site's **front** lives in its own repo). Publish: the container builds the front from the
     granted commit in a clean dir and uploads the packed artifact to the dashboard under the
     grant (`POST /api/internal/site-front`, gateway caller + tenant assertion); the dashboard,
     which already holds the sites credential, stores it (`release-front --site` semantics) and
     installs it on that site only (`install-front`). No Cloudflare credential in the gateway or
     container. Content changes are EmDash writes (drafts free, publish on the owner's press).
   - `wix` — Wix-managed headless (Susi; atelier-headless later): `wix release` as built in 4c.
   - `worker` — the site's own Worker (alaguillotine: a data app, D1 + 9 crons, no CMS). Publish:
     `wrangler deploy` in the container from the granted commit; the gateway attaches a Workers
     deploy token only under the grant and only for that Worker's script name.
   (TENANT-FROM-ZERO.md's "`wrangler deploy` of the site Worker" for platform sites is replaced by
   the artifact upload above.)
2. **Legacy HelloAda sites become platform sites** with one importer: astridrincon, oceanicvibes,
   inmersion, superincompetence, casamigo. Payload content (pages, posts, media, settings,
   navigation, products/categories) → EmDash; media R2 copied to `wh-site-<id>-media`; pages that
   today are static files or hard-coded source (astrid's static manifest, inmersion's `page.tsx`
   pages, casamigo's 1,200 generated property/dashboard/city routes) go into the site's own repo
   front, generated from its data where they were generated before.
3. **alaguillotine.com / fuckyouelon.net** keep their own Worker (`worker` hosting) and gain the
   workspace: repo `weareheadless/alaguillotine` (exists), container, publish as above. Its D1,
   crons and data are untouched.
4. **atelier-headless** is a `wix` site (same account key settings as Susi); it is connected when
   atelier-harmonie.com moves off the Wix Editor site (not in this step's cut-overs). The Editor
   site stays untouched.
5. **Delete** `superincompetence-weekly-directive` and its D1 `superincompetence` (the live site no
   longer reads it) and the old repo `weareheadless/superincompetence` is archived.

## Mechanism (one, for every legacy site)
1. Create the platform site through the normal path (as sign-up does), its repo from the front
   template, `sites.code_repo`, `site_agents` workspace row — no operator step.
2. Import: one script, input = legacy D1 id + R2 bucket + repo static/source pages; output =
   EmDash content + media + the site's front repo commit. Idempotent; re-runnable until switch.
3. **Parity report** against the live legacy domain, crawled by us: every URL in the old sitemap
   and static manifest (plus internal links) → same status (200, or 301 to its new URL when a URL
   must change), same `<title>`, meta description, canonical, hreflang, OG tags, H1, main text
   (normalised), image count and every image resolving, robots/sitemap equivalent, forms working
   (submission to a test inbox). Zero unexplained diffs. For a switch, explanations may only be
   `platform` (tags the new site adds, e.g. canonical/og:url) or `legacy-defect` (the old value was
   broken, e.g. localhost OG images); `front-repo` and `design` diffs must be zero (the site's own
   front is built to match), main text is compared on the page's main content, and an explanation
   names exact URLs, never a wildcard.
4. **Switch on the user's press:** add the hostnames to `wh-hosts`, move the Workers Custom
   Domains from the legacy Worker to `wh-dispatch`, verify live parity again, keep the legacy
   Worker deployed (no domain) as the rollback for 14 days.
5. After 14 clean days: delete the legacy Worker, its D1s (content + mail), R2 buckets, the repo's
   `.github/helloada-release.json` + release workflows, and its legacy receipts.

## Phases
- **5a Platform hosting under rule 7, proven on weareheadless.com** (ours): repo for its front,
  container, preview = front dev server against its EmDash, publish = artifact upload + install
  under a grant; dry run then one real publish of a trivial change we choose. Also the
  `site_agents` row and sign-up creating repo + workspace for new platform sites.
- **5b Content jobs deliver to platform sites** (EmDash destination beside Wix), proven on
  weareheadless.com (draft only; publish on press).
- **5c Importer + parity report**, proven on a disposable platform site built from oceanicvibes'
  data (the live domain is not touched).
- **5d Customer sites**: run 5c's mechanism for each legacy site; each switch on the user's press.
- **5e alaguillotine** to `worker` hosting with its workspace.
- **5f Retire**: legacy Workers (`helloada`, `helloada-*`, `oceanicvibes`, `susi-payload` and
  `susi-elements` after a page-level check that nothing live loads them, the weekly directive),
  legacy services and files (`site-agent-api`, `site-intel`, `social-cycle-api` — disabled
  2026-12-17 after a reboot had restarted them; `/srv/headless-platform/legacy`, `/SOCIAL/
  site-agent-api`, release receipts, helloada nginx vhosts, `helloada-cleanup` cron, content-platform
  paths into legacy tenants), per-repo legacy pipelines, legacy D1/R2, stale `platform` bindings.

## Acceptance
Each domain answers from `wh-dispatch` (alaguillotine from its own Worker) with the parity report
clean; the owner edits it through the workspace (preview + publish under a grant); an Editorial
article reaches it as a draft; no legacy Worker, service, pipeline or credential is left.

## Open (to settle inside the phases)
- `costa-atlas-*` Workers belong to the active Costa Atlas session (/home/admin/hp-atlas-living-light):
  not leftovers, leave them. `wh-hosts` key `whpaidplhmcu.com`: identify; delete if a test leftover.
- The Cloudflare token cannot read DNS or zone routes; the switch needs a token that can (issuer
  batch) or Workers Custom Domains only (sufficient for all sites found).

## Status
- 2026-12-18 5a live: dashboard 83d14bc4 (b961038), sandbox 4395dcfd, proof f5eb2be6, coordinator
  32f45b9. weareheadless.com has repo `weareheadless/weareheadless-com-site` + workspace; preview
  through the dashboard frame; real publish of a meta-tag change (HTML diff = that tag only),
  dashboard rollback (byte-identical to before); gateway pushes main. Publish ~3–4 min, npm ci ~2/3.
  Susi regression clean (preview, dry run, www unchanged). Follow-ups: npm cache for publish;
  runner removes `/workspace/publish` after a run (1.4 GB left behind).
- 2026-12-18 5b live: dashboard edcdfbcc (eee1726), sandbox 490712df, proof 064e0b3b, coordinator
  44232ee. Content jobs deliver to a site by its hosting: a platform site (weareheadless-com) gets
  EmDash draft posts through the site's own MCP token (article title/body/excerpt/SEO/locale and a
  featured image uploaded to media), never `content_publish`; a publish-authority job against that
  destination holds `destination_publish_unsupported`. Live proof job `790b090e-a33c-45f3-82e9-
  692d724124ad` run `16a6ab49-c901-4ebc-8531-d3ba815174e7` delivered draft
  `01MA3ETRE5SHV3ZCWVNTW63A8G` on weareheadless.com with cover media and SEO, recorded the entry
  id/receipt, and left `/blog` at 404; the draft, media and temporary token were deleted after the
  proof. Runner follow-ups live: dry runs `ce27853c-5b69-49d7-8d65-bc24e60e8792` and
  `36bed477-e32c-42ef-90f1-8f1d92913045` took 67.5 s (npm ci 46.6 s cold) and 51.1 s (npm ci 30.1 s
  warm) with `/workspace/publish` absent and `/workspace/npm-cache` (279 MB) kept. Rollback versions:
  dashboard 83d14bc4, sandbox 4395dcfd, proof f5eb2be6, coordinator 32f45b9.
- 5c done on `feat/legacy-import` (fcf2456): importer + `--plan` + parity `--gate switch`, generic
  schema in site/seed/base.json, additive schema sync on engine update. Not yet released.
- 2026-12-18 5d superincompetence switched: site `superincompetence-c8fb`, repo
  `weareheadless/superincompetence-c8fb-site` main `61bf9d9`, front `f7b05c164302` published through
  the container/grant path (engine `c5d561773a9a`); parity switch gate PASS before switch (2 pages
  `/`, `/about`; 4 structural diffs all exact-URL `platform`: engine robots.txt/sitemap.xml; zero
  design/main-text/image diffs) and re-verified live after switch. Switched 2026-12-18 04:06Z:
  `wh-hosts` keys `superincompetence.com`/`www.superincompetence.com` → `superincompetence-c8fb`,
  `canonical:superincompetence-c8fb` → `superincompetence.com`; Workers Custom Domains apex + www
  moved from `helloada-site-be8225c72f3ba01a` to `wh-dispatch` (legacy Custom Domain records
  snapshotted first at `archive/superincompetence-legacy-custom-domains-2026-12-18.json`); apex
  answers x-wh-engine/x-wh-front, www and the platform address 301 to apex. Legacy Worker
  `helloada-site-be8225c72f3ba01a`, its D1 (content `eea1ddeb…`, mail `d97349ce…`) and R2 buckets
  are untouched as rollback and stay until **2027-01-01** (delete-after date; legacy reachable at
  its workers.dev URL). **ON HOLD (2026-12-18, Mailflare/email-routing audit): deletion of the mail
  resources — Mailflare D1 `d97349ce-bca7-447e-b75f-0647b339ad26`, R2 buckets
  `helloada-site-be8225c72f3ba01a-{email,mail-files}`, queues
  `helloada-site-be8225c72f3ba01a-mail-{inbound,outbound,agent}`, the `MAILFLARE_REALTIME` DO and
  the `hello@superincompetence.com` Email Routing target — is on hold until the Mailflare /
  email-routing decision; do not delete those resources until decided.** Already removed/archived:
  D1 `superincompetence` `2170dcee…` exported
  first to 0600 `archive/superincompetence-d1-2170dcee-2026-12-18.sql`, Worker
  `superincompetence-weekly-directive` deleted, repo `weareheadless/superincompetence` archived.
  Dashboard site row set `domain=superincompetence.com`, `domain_status=active` directly (the
  dashboard domain connect path is Cloudflare-for-SaaS customer CNAMEs, not in-account Workers
  Custom Domains); CrawlSEO site step blocked (409: host superincompetence.com still belongs to
  legacy crawlseo site `cmwkx7tfc012boyrnt9wev524`); stale `platform=payload_helloada` binding left
  (no dashboard path).
- 2026-12-18 root `/favicon.ico` on every platform site: engine release `25a53af4373a` was abandoned
  (snapshot-site name reuse after a failed run), released `2a8d25a075d5` (previous `c5d561773a9a`;
  new-sites front still `ddab8e5fe8d1`): `site/public/favicon.ico` (weareheadless mark, 16/32/48)
  plus `/favicon.ico` in compose `ENGINE_PATHS`; canary `split-b` (front `39e70e0e335c`) gate 24
  pages byte-identical; fleet updated all 8 sites (superincompetence, weareheadless-com, 5 demos,
  split-b), 0 failures; `/favicon.ico` 200 `image/x-icon` on the platform sites. Test site
  `wh-test-adapter-emdash` (not a dashboard site) deleted via `delete-sites.mjs`: namespace script
  `wh-site-wh-test-adapter-emdash`, D1 `16588cb2…`, R2 bucket `wh-site-wh-test-adapter-emdash-media`.
- 2026-12-18 per-site `/favicon.ico` (branch `feat/collection-entry-delivery`, commit `ed5effc`):
  the engine serves GET/HEAD `/favicon.ico` from the site's own front assets in order
  `/_front/favicon.ico`, `/_front/favicon.png`, `/_front/favicon.svg`, `/_front/icon.svg`, else a
  neutral generated ICO at `/_engine/favicon.ico` (3116 bytes, 16/32/48). Removed the engine
  brand `site/public/favicon.ico` and `front/public/_front/favicon.svg` from the default front
  template so new sites get the neutral fallback. Released front `793e0fe6d67e` (new sites only)
  and engine `c4004ee9791d` (prev `2a8d25a075d5`; canary `split-b` gate 24 pages byte-identical),
  fleet updated all 8 sites, 0 failures. Verified live: `superincompetence.com/favicon.ico` 200
  `image/x-icon` 32038 bytes sha256 `354f5aad…` equals the legacy icon; `weareheadless.com` 200
  `image/svg+xml` 950 bytes `fe49e9…` (its own front `/_front/favicon.svg`); `split-b` and demos
  200 `image/x-icon` 3116 bytes `a8659e…` neutral fallback; headers `x-wh-engine: c4004ee9791d`.
  Post-update superincompetence `/` and `/about` main text, title, description and H1 equal the
  legacy snapshots; `robots.txt` and `sitemap.xml` 200.
- 2026-12-18 gapless domain switch route `POST /api/ops/site-domain-switch` (`OPS_TOKEN`;
  `customerId`, `siteId`, `hostnames`, optional `canonical`, `legacyService`, `dryRun`,
  `mode:"rollback"`/`rollback:true`; commits `cad41fe`, `f12eb12`; dashboard `c36eb15c`, previous
  `59bf1adf`). Switch validates platform site + one legacy Worker, records the legacy Workers
  Custom Domain records, previous `wh-hosts` values and site row under
  `ops:domain-switch:<siteId>` (`wh-switch-v1:` + base64), writes host keys + `canonical:<id>`,
  waits out KV's 60s propagation window (default; `propagationMs` override, max 120s), re-points
  each Custom Domain in place with `PUT /accounts/{acct}/workers/domains/{id}` (same id, cert,
  DNS; no delete/attach gap), sets `sites.domain`/`domain_status='active'`, and queues the
  CrawlSEO site step. Rollback reverses from that record in place and restores KV/site row.
  Tested live on disposable `switch-probe15.weareheadless.com` (temp customer/site mapping to
  `split-b`, cleaned after): auth 403; dryRun 200; switch 200 with 234 polls at 150 ms **0
  non-2xx**, first `x-wh-engine: c4004ee9791d`, same domain id, KV `switch-probe15…`=`split-b`,
  `canonical:split-b`=`switch-probe15…`; rollback 200 with 11 polls **0 non-2xx**, same id back on
  legacy, KV keys deleted (KV list clean), site row null. Note: `wh-dispatch` caches KV lookups
  for 300s, so after rollback the platform address can still redirect to the old canonical for up
  to 5 minutes. Superincompetence (already switched manually 04:06Z) has no `ops:domain-switch`
  record; legacy records remain archived at `archive/superincompetence-legacy-custom-domains-2026-12-18.json`.
- 2026-12-18 CrawlSEO continuity (repo `crawlseo-portfolio-auth`, branch `feat/worker-drain-only`,
  commit `738b7c0`; web release `738b7c0-20261218053919`, previous
  `1129c7c-tenants-20261217092013`; `RELEASE_SHA` `738b7c09…`). `upsertPlatformSite` now adopts a
  legacy same-project site (`siteRef null`) that owns the requested host even when a
  platform-created placeholder already holds that `siteRef`: the placeholder's `siteRef` is
  cleared and it is retired in the same transaction, `siteRef` is assigned to the legacy site,
  and id/crawl history/Google grants are preserved. Route tests 17 passed. Re-ran
  `POST /api/ops/tenant-provision` for `superincompetence`: `crawlseo_site:superincompetence-c8fb`
  state done, `lastError:null`; CrawlSEO site `cmwkx7tfc012boyrnt9wev524` now
  `siteRef=superincompetence-c8fb`, retired null, counts crawls 17/jobs 107/grants 2/pages 11;
  placeholder `cmxsf2kgx0007oydyfac9zt5b` retired, `siteRef` null.

- 2026-12-18 engine sitemap includes the front's static pages: the front build plugin
  `frontRoutes()` in `front/astro.config.mjs` reads `front-routes.json` at the front root
  (`{version:1, routes:[{path, alternates?}]}`, every alternate must itself be a listed route)
  and writes `dist/client/_front/front-routes.json`; no file means no output change. The engine
  reads the manifest from `env.ASSETS` at `/_front/front-routes.json`, serves
  `/sitemap-front.xml` with `<xhtml:link rel="alternate" hreflang=…>` for each route, and
  `/sitemap.xml` appends `<sitemap><loc>{origin}/sitemap-front.xml</loc></sitemap>` only when the
  manifest exists (byte-identical otherwise; proven by the release gate). Engine release
  `7d05c2e71e36` (previous `e880b6d0ecce`; adds the front manifest routes, generic form/booking
  surfaces and a GET 405 for the form endpoint), canary `split-b` gate 24 pages byte-identical,
  fleet updated 9 sites 0 failures. Astrid front commit `8efa02e` (base `4d39d4e`) declares 8
  routes in 4 es/en pairs with alternates `es`, `en`, `x-default`; published front
  `fde525838b09`. Superincompetence front commit `a5edbb8` (base `61bf9d9`) declares `/` and
  `/about`; published front `159424419f40`. Live: astrid `/sitemap.xml` links
  `/sitemap-front.xml` (8 `<loc>`, 24 alternates, 8 legacy trailing-slash URLs all 200);
  superincompetence `/sitemap.xml` links `sitemap-pages.xml` and `sitemap-front.xml` (`/` and
  `/about`). The old astrid `/sitemap.xml` parity explanation is retracted; astrid parity
  `--gate switch` PASS (8 pages, 10 flows, 0 unresolved, 1 explained diff = robots). Super
  parity `--gate switch` PASS (2 pages, 2 flows, 0 unresolved, 4 explained diffs = robots/
  sitemap). Astrid is not switched; a fresh `dryRun` of `/api/ops/site-domain-switch` still
  returns the planned in-place move.
- 2026-12-18 parity `--gate switch` discovers live flows: from every compared page (following
  same-origin redirects for discovery) it extracts same-origin anchors, form actions, and inline
  script `fetch`/`sendBeacon`/`axios`/`Request`/`XMLHttpRequest` endpoints, then probes each
  exact path+query on both origins. A working 2xx/3xx new flow passes even when the old flow
  404s; a new >=400 fails unless the old status matches in {400,401,403,405,429}; when both
  resolve, status must match and 3xx targets must match normalized path+search. Unresolved flows
  are reported (`flows`, `unresolvedFlows`) and fail the gate unless an exact-URL explanation
  covers the target. Astrid flows (10): all 8 static pages plus both booking links
  `/booking/ha_booking_4e2631ae5767e3d17f03e3102faeb8c8?locale=es|en&stylesheet=/assets/style.css`
  old 200 / new 200; superincompetence flows (2): `/` (form,link) and `/about` (link), old/new 200.
- 2026-12-18 generic legacy form and booking surfaces (`feat/collection-entry-delivery`):
  `POST /api/helloada/forms/<slug>` reads the published enabled `contact_forms` entry by slug,
  validates the legacy `{answers, requestId, turnstileToken, website}` shape against the form's
  fields (`key,type,maps_to,required,max_length,label`) including email/length checks and the
  `website` honeypot, requires same-origin Origin/Referer when the browser sends one, rate-limits
  in the site's D1 (`wh_form_rate`), stores the message in `submissions` (`form`, `page`,
  `name`, `email`, `message`, `fields`) and notifies the hub (`POST
  https://app.weareheadless.com/api/hub/events`). GET answers 405 `Allow: POST` like the legacy
  route. `GET/POST /booking/<id>` serves a generic bilingual booking-request form (noindex, plain
  HTML, `locale=es|en`), stores a `submissions` entry with `form:"booking"` and
  `fields:{booking_id, preferred_date, preferred_time}`, notifies the hub and redirects 303 to
  `?booked=1` (JSON 202). Compose routes `/api/helloada/` and `/booking/` to the engine.
  Turnstile token is accepted unverified because the platform holds no Turnstile secret; the
  honeypot and rate limit still apply.
- 2026-12-18 owner notification fallback for sites without a Clerk organisation: hub
  `runHubEvent` first tries the organisation admins' verified emails; if there are none it reads
  the published `site_settings` entry's `email` via `siteContactEmail(siteId)` (site content
  API). Dashboard deployed `29dc813b-3649-4cbf-82a2-8a8836759ab9` (previous
  `571c9135-1190-488f-9688-9f741aa1298c`). Astrid `site_settings` entry
  `01MA41RYP951XFG1NHVXFVY8XZ` (`slug:"settings"`, `site_name:"Astrid Rincón"`, `email:
  "hello@astridrincon.com"`) created and published as site content. Proof: `POST
  /api/helloada/forms/consulta-novia` returned 202 receipt `01MA41SNZKZ14F3WZYZXV0EAD3`;
  `hub_runs` status `sent`; Mailflare D1 `messages` for mailbox `hello@astridrincon.com`
  (`ha_mailbox_1c0814955b0aee012327e778ff7c0345`, D1 `26459b22-0e0b-47bd-a785-de66d0f916b4`)
  received `msg_57f6fc10…` "New message from Luna Test (delete me) — Astrid Rincon" from
  `"Astrid Rincon via weareheadless" <forms@weareheadless.com>` (the inbox the owner reads
  today). Booking proof `01MA41TSZWK39XATK23245E60Z` also arrived as `msg_c71ca26b…` "New
  message from Luna Booking Test (delete me) — Astrid Rincon". Cleaned up: all test submission
  rows, revisions, `hub_runs` rows, and both Mailflare test messages deleted; `ec_submissions`
  count 0 and mailbox test subjects count 0. Proof record saved outside the repo at
  `.cache/opencode-tmp/opencode/astrid/form-proof.json`.

- 2026-12-18 astridrincon.com switched to the platform via `POST /api/ops/site-domain-switch`
  (`{customerId:"astridrincon", siteId:"astrid-rincon-6b89", hostnames:["astridrincon.com",
  "www.astridrincon.com"], canonical:"astridrincon.com"}`): 200 after 63.7 s, both Custom Domains
  re-pointed in place from `helloada-site-astridrincon` to `wh-dispatch` (same ids
  `0a7b88c4…`, `f184fadb…`), KV `wh-hosts` keys → `astrid-rincon-6b89`,
  `canonical:astrid-rincon-6b89` → `astridrincon.com`, switch record under
  `ops:domain-switch:astrid-rincon-6b89`, site row `domain=astridrincon.com`,
  `domain_status=active`. Live poll during the move (140 ms interval per host):
  apex **467/467 200, 0 non-2xx**; www **479 polls = 459 legacy 200 then 20 × 301 to
  `https://astridrincon.com/` (expected canonical redirect), 0 errors / 4xx / 5xx and 0
  non-2xx-or-3xx failures**. First platform response at 11:40:03.469Z. Verified live: www paths
  and query 301 to the same apex path+query; all 8 legacy pages 200; all 10 flows 200↔200 (both
  booking links); `/sitemap.xml` 200 links `sitemap-front.xml` (8 `<loc>`, 24 hreflang links) and
  `sitemap-products.xml`; robots.txt 200; `/favicon.ico` 200 `image/x-icon` (2988 bytes, the
  site's own `/_front/favicon.ico`); headers `x-wh-engine: 7d4e28049719`, `x-wh-front:
  209b85075710`. Parity `--gate switch` old `https://helloada-site-astridrincon.weareheadless.workers.dev`
  → new `https://astridrincon.com` **PASS** (8 pages, 10 flows, 0 unresolved, 2 explained
  platform diffs). CrawlSEO step `crawlseo_site:astrid-rincon-6b89` done: legacy site
  `cmwf8790t0044oy3rhdkd7zse` (created 2026-11-13; 20 crawls / 51 pages / 122 jobs) adopted with
  `siteRef=astrid-rincon-6b89`, `retiredAt=null`; the platform-URL placeholder
  `cmxslrdln0009oymtkcdk19ue` was retired (project `cmwf878vp0042oy3rn6vv6yl1`). **Contained
  2026-12-18:** the owner mounting the workspace triggered the first-build path at 11:39:03Z
  (`AutoStart` → `startFirstBuildAction`, guard only `status/brief/brief_used_at`; the imported
  site still had the intake brief with `brief_used_at=null`), and the first build went live
  directly because `finishTurn` defaults to `hold=false`. It published 5 `products` and 4 `faqs`
  (stock Unsplash photos, wording restating the owner brief, no prices) plus a theme palette and
  rewritten menus. The 9 entries were unpublished to draft (kept for inspection, not deleted):
  `/products/{balayage,haircut,root-touch-ups,bridal-hair-and-makeup,makeup-and-hairstyling}` and
  their `/products/<slug>` pages now 404; `sitemap-products.xml` 404; `/sitemap.xml` lists only
  `sitemap-front.xml` (8 routes). The product parity explanation was retracted
  (`astrid/parity/explanations.json` is robots-only); parity `--gate switch` PASS with 1
  explained diff (robots) in `astrid/parity/report-final.json`. Theme and menus from 11:39 were
  restored to the pre-first-build snapshot at 12:34Z (theme data restored and published, live
  revision `01MA4JC1BKNKH6VZMZPQWRQYJZ`; menus `primary`/`footer_product`/`footer_company`/
  `footer_support` items and labels `Primary`/`Bakery`/`About`/`Help` restored); post-restore
  parity PASS (8 pages, 10 flows, 1 explained robots diff), 8 front pages 200, `/products` and
  `/sitemap-products.xml` 404, zero `products` links in the 8 pages.
  **Delete-after date for the legacy Worker `helloada-site-astridrincon`, its D1s (content
  `e82b4627-071a-4906-8124-0d9a1c2b6519`, Mailflare `26459b22-0e0b-47bd-a785-de66d0f916b4`) and
  R2 buckets (`helloada-site-ff8e9af06f56201f-{media,email,mail-files}`): 2027-01-01 — ON HOLD
  (2026-12-18, Mailflare/email-routing audit) for the mail resources: deletion of Mailflare D1
  `26459b22-0e0b-47bd-a785-de66d0f916b4`, R2 buckets
  `helloada-site-ff8e9af06f56201f-{email,mail-files}`, queues
  `helloada-site-ff8e9af06f56201f-mail-{inbound,outbound,agent}`, the `MAILFLARE_REALTIME` DO and
  the `hello@astridrincon.com` Email Routing target is on hold until the Mailflare /
  email-routing decision; do not delete those resources until decided.**
- 2026-12-18 generic form path `/api/forms/<slug>`; booking stays `/booking/<id>`. Engine release
  `7d4e28049719` (previous `7d05c2e71e36`) moves the form intake to `site/src/pages/api/forms/`
  (log tag `[forms]`), routes `/api/forms/` to the engine, and keeps the old form path only as a
  308 compatibility redirect in `compose/main.mjs` (`COMPAT_FORM_PREFIX`, 14 days: **remove after
  2027-01-01**, at which point no `helloada` name remains in `site/src` or `compose`). The 308
  preserves method, body and query string; verified live POST through the old path followed to
  `/api/forms/consulta-novia`, returned 202 and delivered to `hello@astridrincon.com` (test row
  and Mailflare message deleted after check; `compat-form-proof.json`). New path GET 405
  `Allow: POST`, POST `{}` 400. Canary `split-b` gate 24 pages byte-identical; fleet updated 9
  sites 0 failures. Astrid front commit `ecbcca5` (posting `/api/forms/consulta-novia`, script
  query bumped to `v=20261218-forms`) published as front `209b85075710`; live site.js and both
  bridal pages verified. Superincompetence front has no legacy form path (its contact form posts
  `/wh-events-v1`) and is unchanged (`159424419f40`); its switch parity gate still PASSES after
  the engine update. Parity normalisation now treats both compared hosts as the same site for
  canonical/hreflang/og:url, redirects and robots Sitemap URLs, and reduces cross-host sitemap
  `<loc>` entries to paths, so a workers.dev legacy host naming its canonical domain compares
  correctly against the new host.

- 2026-12-18 containment and fix for the first-build and agent draft leaks: astrid theme/menus
  restored as above. Superincompetence `/chat` (`01MA4EN7GVFTVKK8AF3ZARAPKX`, created by an
  agent `content_create` with `status:"published"` at 11:30:07Z) unpublished to draft (live
  revision null, draft `01MA4JCQA6MVWZDY8BX3BYB8Q4`); live `/chat` 404 and
  `/sitemap-pages.xml` lists only `/`; the pending home change `c68327a7-f68f-48e1-9be6-e71f9e321b6f`
  remains pending; `idea_runs` `41b304d0-746d-4354-bd61-8c0c94b2c28c` reason corrected from
  "nothing went live". Fix (first-build eligibility): no new table/migration; eligibility is
  brief present, `brief_used_at` null, and site content still exactly the installed template
  (server check: all active and trashed entries in template collections and their revisions
  have null author; read errors fail closed); `claimFirstBuild` checks then atomically claims
  `brief_used_at`; gates both `startFirstBuildAction` and the `first-build` job; new
  `POST /api/ops/close-first-build` (OPS_TOKEN) and `import-legacy` close the first build before
  writing any imported content. Fix (agent drafts only): every agent turn holds drafts (no
  opt-out), the first build produces one `PendingChange`; EmDash agent tool guard rejects
  `status:"published"`, `publishedAt`, `content_publish` and `content_unpublish`, forces
  `status:"draft"` on `content_create`; `holdDrafts` fails loudly (`AlreadyLiveError`) on an
  already-live touched entry and handles a newly created EmDash draft with no staged revision
  (approval publishes its starting revision); first-build menus held and no direct live writes;
  `/chat` scenario covered end to end. Dashboard deployed
  `ed8ddd67-c971-4164-b084-0effa9738042` (previous `fa954719-e060-4ae0-a951-8dfab36ca3c8`,
  rollback target kept), `npm test` all workspaces pass (web 1345 passed/1 skipped, sites 4,
  other 5 + 25), web lint/typecheck/build pass. Live proof on `weareheadless-com`: agent chat
  turn created `/agent-hold-proof` draft and a menu item; before approval page status `draft`,
  live 404, no live revisions, one pending change `e822ae87-a3fb-43f0-9a8b-b24be3ee4186`; owner
  preview (review `94aab25d-fc02-4eb8-a75a-8336385ca864`) approval applied it: page published
  live revision `01MA4P1X1AXR0NPBP26DHCEEYK`, live 200, menu updated; test page and menu item
  removed after the proof (live 404, menu back to six items, sitemap has no proof page). Susi
  Wix site unaffected (200); astrid `/products` 404 and super `/chat` 404 remain contained.

- 2026-12-18 inmersionfreediving.com switched to the platform via
  `POST /api/ops/site-domain-switch` (`{customerId:"inmersion", siteId:"inmersion-freediving-ca93",
  hostnames:["inmersionfreediving.com", "www.inmersionfreediving.com"],
  canonical:"inmersionfreediving.com"}`). First switch attempt returned 200 after 65.0 s with
  apex **478/478 200, 0 non-2xx** and www 464 legacy 200 (0 failures), but a verification
  false positive (the Email Routing rules list includes the disabled catch-all rule, so the
  check treated 1 rule as an unexpected rule) fired `mode:"rollback"`; rollback returned 200,
  repointed both Custom Domains back to `helloada-inmersion-freediving-bb2a4e404a7fcea4` (same
  ids `efab60d2…`, `20c9a4ec…`), deleted the `wh-hosts` keys and restored the site row to
  `domain=null` (CrawlSEO binding reverted to placeholder `cmxt24n6c000foymtsiwp0z31`). After
  fixing the check, re-switched: 200 after 63.0 s, both Custom Domains repointed in place from
  `helloada-inmersion-freediving-bb2a4e404a7fcea4` to `wh-dispatch` (same ids `efab60d2…`,
  `20c9a4ec…`), KV `wh-hosts` `inmersionfreediving.com` / `www.inmersionfreediving.com` →
  `inmersion-freediving-ca93`, `canonical:inmersion-freediving-ca93` → `inmersionfreediving.com`,
  switch record `ops:domain-switch:inmersion-freediving-ca93`, site row
  `domain=inmersionfreediving.com, domain_id=null, domain_status=active`. Live poll during the
  second move (140 ms interval per host): apex **463/463 200, 0 non-2xx**; www **476 polls =
  464 legacy 200 then 12 × 301 to `https://inmersionfreediving.com/` (expected canonical
  redirect), 0 errors / 4xx / 5xx and 0 non-2xx-or-3xx failures**. First platform response at
  15:09:51.915Z. Verified live: **51 routes (48×200 + 3×308 `/courses/training`→`/depth`,
  `/es/courses/training`→`/es/depth`, `/fr/courses/training`→`/fr/depth`)** matching with
  `x-wh-engine: 7d4e28049719`, `x-wh-front: 58154f788047`; www paths and query 301 to the same
  apex path+query; trailing slash 308; 404 route 404; `/sitemap.xml` 200 links
  `/sitemap-front.xml` (51 `<loc>`, 204 alternates, no route missing); `robots.txt` 200;
  `/favicon.ico` and `/icon.svg` 200 `image/svg+xml` 490 bytes sha256 `b2161e33…` (legacy
  `icon.svg`); `/media/<legacy filename>` 302 to `/_emdash/api/media/file/<key>`. Parity
  `--gate switch` old `https://helloada-inmersion-freediving-bb2a4e404a7fcea4.weareheadless.workers.dev`
  → new `https://inmersionfreediving.com` **PASS** (51 pages, 48 flows, 0 unresolved, 2 explained
  diffs: `/sitemap.xml` legacy-defect and `/robots.txt` platform). CrawlSEO step
  `crawlseo_site:inmersion-freediving-ca93` done: legacy site `cmwfjga50001eoyf8adj3fqoc`
  adopted with binding `crawlseo_site=cmwfjga50001eoyf8adj3fqoc` note
  `site:inmersion-freediving-ca93`, `domain=inmersionfreediving.com`, `retiredAt=null` (CrawlSEO
  project `cmwfjga4w001coyf815prfo4s`, externalProjectId
  `inmersion-freediving-bb2a4e404a7fcea4`); placeholder `cmxt24n6c000foymtsiwp0z31` removed from
  the platform binding. Mail untouched by the move: `inmersionfreediving.com` stays GoDaddy MX
  (`smtp.secureserver.net`, `mailstore1.secureserver.net`, SPF `include:secureserver.net`),
  Cloudflare Email Routing remains `unconfigured` (0 user rules, disabled `drop` catch-all) and
  Mailflare D1 `3e416b20-6e38-4d99-b8e8-f89412759270` unchanged (4 inbound / 0 outbound,
  mailbox `inmersion-freediving-bb2a4e404a7fcea4@helloada.app` active).
  **Delete-after date for the legacy Worker `helloada-inmersion-freediving-bb2a4e404a7fcea4`, its
  D1s (content `8e48c514-0ed7-40ac-8362-a226ff9a8eed`, Mailflare `3e416b20-6e38-4d99-b8e8-f89412759270`)
  and R2 buckets (`helloada-inmersion-freediving-bb2a4e404a7fcea4-{media,email,mail-files}`):
  2027-01-01 — ON HOLD (2026-12-18, Mailflare/email-routing audit) for the mail resources:
  deletion of Mailflare D1 `3e416b20-6e38-4d99-b8e8-f89412759270`, R2 buckets
  `helloada-inmersion-freediving-bb2a4e404a7fcea4-{email,mail-files}`, queues
  `helloada-inmersion-freediving-bb2a4e404a7fcea4-mail-{inbound,outbound,agent}`, the
  `MAILFLARE_REALTIME` DO and the `helloada.app` Email Routing target
  `inmersion-freediving-bb2a4e404a7fcea4@helloada.app` is on hold until the Mailflare /
  email-routing decision; do not delete those resources until decided.**
- 2026-12-18 oceanicvibes built on the platform, **ready to switch; not switched** — waiting on the
  user's mail-forwarding gate (`peter@oceanicvibes.com`), so only the switch dry run was run. Site
  `oceanicvibes-7868` (customer `oceanicvibes`, design `meridian`, hosting `platform`,
  `code_repo=weareheadless/oceanicvibes-7868-site`), repo main `fe6e027` (base `f956b1c`); first
  build closed 15:30:04Z; tenant provisioning done (CrawlSEO project `cmuriqdgn00m6oyqf7wzdkxp6`
  adopted; CrawlSEO site, workspace and site repo steps done). Import from legacy content D1
  `56d3f277-fbaf-43d4-91e5-b3a195653a05` + R2 `helloada-oceanicvibes-media`: 2 pages (`home`,
  `about`) published, 7 posts (2 published, 5 draft), 30 media, site settings (title/tagline/social)
  and menus `primary:en(5)`/`footer_company:en(3)` (8 items); template entries pruned (page
  `contact`, 6 template products). Front: 5 live legacy routes (`/`, `/about`, `/blog`, the 2
  published posts) as imported legacy HTML with `/_next/` → `/_front/_next/`,
  `/oceanic/` → `/_front/oceanic/`, relative `/media/<legacy filename>` → 302 to the imported
  EmDash media file (13 media + 14 front assets on the 5 pages resolve 200), legacy 404 page,
  trailing-slash 308, legacy favicon at `/_front/favicon.ico` (11238 bytes, sha256 `7fb61dd7…`),
  and the 5 draft/dead legacy blog URLs return 404. `front-routes.json` declares the 5 live routes;
  `/sitemap.xml` is the index of pages, posts and front sitemaps (merged unique URLs = those 5
  live routes). First publish release `c449c4bd` (sha `f956b1c`) succeeded 15:59:16Z; OG fix
  release `ec3a4fc5` (sha `fe6e027`) succeeded 16:10:31Z; staging headers `x-wh-engine:
  7d4e28049719`, `x-wh-front: 16d05216a3e6`. Parity `--gate switch` old
  `https://oceanicvibes.com` → new `https://oceanicvibes-7868.weareheadless.site` **PASS**
  (10 pages, 5 flows, 0 unresolved, 12 diffs all exact-URL explained: 10× OG/twitter image
  `legacy-defect` — legacy emitted `http://localhost:3000/api/media/file/...`, new relative
  `/media/...` resolves; 1× `/sitemap.xml` `legacy-defect` — 5 legacy sitemap URLs are draft
  posts that 404, new sitemap has the 5 live routes; 1× `/robots.txt` `platform`). Switch dry
  run `POST /api/ops/site-domain-switch` (16:11:45Z, `{customerId:"oceanicvibes",
  siteId:"oceanicvibes-7868", hostnames:["oceanicvibes.com", "www.oceanicvibes.com"],
  canonical:"oceanicvibes.com", dryRun:true}`) returned 200 and would move Custom Domains
  `67516f8f…`/`9fe2673a…` in place from legacy Worker `oceanicvibes` to `wh-dispatch`, write
  `wh-hosts` keys + `canonical:oceanicvibes-7868`, set the site row domain, and queue
  `crawlseo_site:oceanicvibes-7868`; before/after state unchanged (domains still `oceanicvibes`,
  KV 404). Deployed legacy Worker `scheduled`/`queue`/`email` handlers are Mailflare
  maintenance/inbound only (no visitor-facing dependency; legacy `helloada-oceanicvibes-messages`
  queues are dead); no platform cron/queue was created and legacy Worker/D1/mail/crons/queues
  remain untouched. **Before live switch: user confirms `peter@oceanicvibes.com` mail forwarding
  is live.**
- 2026-12-18 oceanicvibes.com switched to the platform via `POST /api/ops/site-domain-switch`
  (`{customerId:"oceanicvibes", siteId:"oceanicvibes-7868", hostnames:["oceanicvibes.com",
  "www.oceanicvibes.com"], canonical:"oceanicvibes.com"}`): 200 after 62.8 s, both Custom Domains
  repointed in place from `oceanicvibes` to `wh-dispatch` (same ids `67516f8f…`, `9fe2673a…`),
  KV `wh-hosts` keys → `oceanicvibes-7868`, `canonical:oceanicvibes-7868` → `oceanicvibes.com`,
  record `ops:domain-switch:oceanicvibes-7868`, site row `domain=oceanicvibes.com,
  domain_id=null, domain_status=active`. Live poll during the move (140 ms interval per host):
  apex **386/386 200, 0 non-2xx**; www **371 polls = 350 legacy 200 then 21 × 301 to
  `https://oceanicvibes.com/`**, 0 errors/failures. First platform response at
  16:19:40.085Z. Live verified (`verify-live.json`): all 5 legacy pages 200 (`x-wh-engine:
  7d4e28049719`, `x-wh-front: 16d05216a3e6`); 5 dead draft-post URLs 404; 14 front assets and
  13 media refs 200; `/favicon.ico` 11238 bytes sha256 `7fb61dd7…`; trailing slash 308; www
  301 preserves path+query; `/sitemap.xml` index links pages/posts/front (5 live routes);
  robots 200. Pre-switch parity `--gate switch` PASS (10 pages, 5 flows, 12 exact-URL
  explanations); legacy Worker `oceanicvibes` has workers.dev disabled, so post-switch
  verification was the live route/content check rather than a second old-origin parity run.
  CrawlSEO step done 16:19:41Z: `crawlseo_site` binding `cmuriqdgv00m8oyqfit3vbvbw` note
  `site:oceanicvibes-7868` (project `cmuriqdgn00m6oyqf7wzdkxp6`, legacy site
  `oceanicvibes.com` adopted, `retiredAt=null`). Mail forwarding saved through the dashboard
  settings page (Site settings → Site email forwarding) at 16:20:30Z: the settings form
  requires `sites.domain`, which the switch sets, so the switch ran first and the forward was
  saved immediately after; `tenant_provisioning` `mail_forward:oceanicvibes-7868` is `pending`
  with `forwardTo=peter@oceanicvibes.com`, `addresses=["hello@oceanicvibes.com"]`,
  `destinationId=6f8452c5…`, Cloudflare destination `peter@oceanicvibes.com` is `unverified`
  (verification email sent; the minute sweep swaps the rule once verified). Email Routing
  rules are unchanged before/after switch and after saving the forward: enabled
  `HelloAda hello@oceanicvibes.com` (`152deda2…`) still forwards `hello@oceanicvibes.com` to
  Worker `oceanicvibes`, disabled catch-all drop unchanged. Legacy delete-after date:
  **2027-01-01** for Worker `oceanicvibes`, D1s (content `56d3f277…`, Mailflare
  `5e503625-c5a5-4a9a-ad28-be26dd602fd7`), R2 buckets `helloada-oceanicvibes-{media,email,
  mail-files}` and queues `helloada-oceanicvibes-mail-{inbound,outbound,agent}` —
  **condition: the legacy Worker must not be deleted while `mail_forward:oceanicvibes-7868`
  is still pending**, because the `hello@oceanicvibes.com` rule keeps targeting legacy Worker
  `oceanicvibes` until `peter@oceanicvibes.com` verifies and the sweep swaps it to forward.
- 2026-12-18 casamigo inventory — **on hold before any platform build; design decision needed.**
  No site created, no import run. Legacy content D1 `006a55f5-eb51-4aa5-b594-9e104417de7f`
  (`helloada-casamigo`): 0 pages, 26 posts, 469 products, 3232 media, 2 settings, 24 collection
  criteria / 12 product categories, 0 contact forms or appointment types; R2
  `helloada-casamigo-media`; legacy Worker `helloada-casamigo` has the standard Mailflare
  housekeeping/backup cron template (`0 2` + `*/5`); `casamigo.net` mail is Mailgun MX with
  Cloudflare Email Routing unconfigured (untouched). Front source `/home/admin/casamigo-web` is a
  static presentation repo (`public/` 719 HTML / 733 files, manifest `helloada-frontend.json`,
  source Webflow export 2026-11-02) plus Payload routes `/collections/*`, `/es/collections/*`,
  `/preview`, `/blog`, `/blog/<slug>`; route inventory 741 URLs (363 property, 314 es, 19 blog,
  12 daily-dashboards, 12 collections, 10 cities, remainder misc). **Blocking dependencies
  found:** (1) live data — static pages load `static.casamigo.net` artifacts generated by the
  separate `reaiupdate` pipeline, not the legacy Worker (`daily-pick.json` 2026-12-18,
  `market-ticker.json` 2026-12-17, `listing-signals.json`/`market-monitor.json` 2026-12-14,
  `/api/news/home-market-desk` 2026-12-18, `weekly-report.json` 2026-11-04, `exchange_rates.json`
  updated 2026-04-07) via `lead-engine.js`, `live-context.js`, `live-city-brief.js` and per-page
  live scripts; source `src/lib/city-brief.ts` fetches `home-market-desk` with revalidate 3600 and
  `CasamigoProperty.tsx` fetches `exchange_rates.json` with revalidate 3600. (2) assets — Webflow
  CSS/images/PDFs (~301k references) come from `cdn.casamigo.net` (R2 bucket `casamigo-cdn`), not
  `helloada-casamigo-media`. (3) forms — 0 platform contact forms; 708 HTML forms on 719 pages,
  705 reference HubSpot form `21881116/48ffb6c7…`, 719 reference a Make webhook
  (`hook.us2.make.com/...`), plus an external lead widget and HubSpot sign-up/login. Design
  needed before building: how the platform site gets live `reaiupdate` data and scheduled refresh
  (the platform has no cron/queue equivalent), how `cdn.casamigo.net` assets are served, whether
  `/collections/*` and `/blog/*` stay dynamic Payload routes or static, and how the
  HubSpot/Make/lead-engine forms are handled. Legacy mail, Worker, D1, R2, cron and domain are
  untouched.
- 2026-12-18 casamigo build — **stopped before creating a site or importing; platform
  mechanisms are missing.** User authorized the move with integrations external as-is
  (`static.casamigo.net`, `cdn.casamigo.net`, HubSpot/Make/lead-engine unchanged); disk check
  done: 30G free, legacy media 3,232 rows / 742,728,913 bytes (3,221 webp, 11 jpeg, max 3.0MB,
  R2 `helloada-casamigo-media`; 708MB fits). No site created, no import run, nothing changed.
  - **CMS reads cannot serve the bilingual, criteria-filtered pages with the deployed contract.**
    Release `7d4e28049719` serves only `content-v1` (`wh-content-v1.ts`: `site`,
    `entry(collection, slug)`, `entries(collection, limit, order)`; no locale, `where`, count or
    cursor; `entries` returns full entries), and `site/astro.config.mjs` has no i18n config.
    Casamigo content: 469 products (365 EN / 290 ES published, 289 ES with slug; 104 EN / 96 ES
    draft) with 6,855 published facts rows (7,513,680 chars of text) and 2,754 published gallery
    rels; 26 posts (19 EN / 18 ES published; ES shares the EN slug); 12 categories with 12 EN +
    12 ES criteria rows (same slug both locales). A slug lookup cannot select the ES row, and
    collection membership is criteria-derived (`readCategoryMembers`: city/region equality,
    `price_min >=`, `price_max` exclusive, sort by slug, locale-specific availability), so it
    needs server-side locale + filter + order. Fetching all products through v1 returns both
    locale rows and ~7.5MB facts per request. Content-v2 (locale, `where`, `orderBy`, `count`,
    cursor, i18n) exists only on stale unmerged branch `hp-data` (`616bbe8`, 2026-12-06; 331
    commits behind; different seed without `collection_criteria`); it is not in the deployed
    release. Even there `where`/`orderBy` accept only system columns and `indexed: true` fields,
    and `products` declares no indexed field.
  - **Static pages exceed the front artifact path.** 695 non-managed static HTML pages are
    190.1MB raw (`public/` has 719 HTML / 194.8MB); the front artifact wire shape posts every
    asset base64 in one JSON to `/api/internal/site-front` (~254MB base64 for those pages), past
    the dashboard Worker's 128MB isolate budget (`acceptSiteFront` parses the whole body in one
    Worker). Compression (35.55MB gzip; 14.96MB gzip + 104KB shared scripts after externalising
    shared inline JS) might fit (~20MB base64) but needs a new compressed-asset storage +
    decompression route and a test; it is not an existing mechanism.
  - **Runtime external fetches with `revalidate` have no cache.** Sites run in the dispatch
    namespace (no `caches.default`), front `Astro.cache` is not enabled and the engine exposes
    no cached-fetch helper; only the dispatcher's 60s visitor-HTML cache exists, not per-fetch
    revalidation. Legacy `next: { revalidate: 3600 }` fetches (`home-market-desk`,
    `exchange_rates.json`) would need client-side fetches or a new cache mechanism.
  - Decision needed before build: (1) locale-aware, filtered/counted/paginated CMS reads
    (content-v2 or equivalent) and `products`/criteria indexes; (2) how the 695 static pages
    are stored/served (compressed artifacts or another store/route); (3) client-side or cached
    external fetches. Legacy Worker, D1, R2, cron, mail and domain untouched.

- 2026-12-18 casamigo — **on hold (not migrated); likely replaced by Costa Atlas.** User
  deprioritized Casamigo; it stays on its legacy Worker (`helloada-casamigo`), D1, R2, mail and
  domain, untouched. No platform site was created and no import was run. Work started toward a
  Casamigo move (content-v2 queries, large front upload, cached fetch) was reverted rather than
  kept; nothing disposable was created. Revisit only if Casamigo is not replaced by Costa Atlas.

- 2026-12-18 5f retire — non-rollback items only; archived first under
  `/home/admin/.cache/opencode-tmp/opencode/archive/phase5f-2026-12-18` (0700 dirs, 0600 files,
  sha256 manifests). **weareheadless.com orphans:** content D1 `4fa76e96-6c6f-4537-8544-aec08ef45dbf`
  exported first to `weareheadless/helloada-weareheadless-content-d1-4fa76e96-2026-12-18.sql`
  (sha256 `09458a64c13f…`, 192,104 bytes, 252 tables / 13 rows); Mailflare D1
  `0a4e1fa9-2e93-4e93-a714-24bf2f5eae99` already archived under `archive/mailflare-2026-12-18`
  (checked: D1 106 rows, 5 messages, 4 `.eml` in R2 `mail-files` 72,711 bytes; `email` bucket empty);
  deleted both D1s (GET 404), the three R2 buckets `helloada-weareheadless-{email,mail-files,media}`
  (media/email empty; 4 mail-files objects already archived, objects then bucket deleted; GET 404),
  and the disabled Email Routing rule `c4f7a568…` `hello@weareheadless.com` → deleted Worker
  `helloada-weareheadless` (only catch-all left). Set the site's mail forward to `ben@jamin.io`
  through the live dashboard settings page (`/c/weareheadless/site/weareheadless-com/settings`):
  `mail_forward:weareheadless-com` state `done`, Cloudflare rule `b1ef0b97…`
  `Site mail hello@weareheadless.com` enabled literal → forward `ben@jamin.io`; catch-all
  `9fe43f2b…` (priority 2147483647) unchanged. **Box legacy:** proved no live reader before
  deleting (no listeners on 3014/3015/3020; units disabled/inactive; no references in enabled
  nginx, live units, live app source, env files or pm2 cwds; evidence snapshot in
  `box/evidence-before-delete-2026-12-18.json`); tarred `/srv/headless-platform/legacy`,
  `/srv/headless-platform/apps/site-intel`, `/srv/headless-platform/apps/social-cycle` to
  `box/box-legacy-2026-12-18.tar.zst` (4,984,945,376 bytes, sha256
  `937214e774dd…`, zstd -10, 1,679,082 entries, verified by listing; unit files + templates +
  stack.yaml copied alongside); deleted unit files `site-agent-api`, `site-intel`,
  `social-cycle-api`, their three directories, and `/SOCIAL/site-agent-api` (also removed the
  now-dangling `/SOCIAL/site-agent` and `/SOCIAL/social-cycle` symlinks); 24,697,143,296 bytes
  (23.0 GiB) freed, net 19,727,519,744 bytes (18.4 GiB) after the 4.7 GiB archive. Kept untouched
  as requested: `/SOCIAL/anticapitalist-bot/chat_server.py` and its nginx backup
  `/etc/nginx/sites-available/api.helloada.app.conf.bak` (no `ada-chat/chat_server.py` existed
  under the deleted paths). Left on the box (not in this deletion): `stack.yaml`/systemd `.in`
  templates still naming the retired apps, their env files `env/{legacy-site-agent,site-intel,social-cycle-api}.env`,
  and `social-cycle.service`. **Legacy GitHub repos archived** (reversible; live sites deploy from
  the new `weareheadless/*-site` repos per dashboard `sites.code_repo`):
  `helloada-site-be8225c72f3ba01a` (superincompetence), `astrid-rincon-website` (astridrincon),
  `helloada-inmersion-freediving-bb2a4e404a7fcea4` (inmersion), `oceanicvibes` (oceanicvibes);
  snapshot `github/legacy-repos-before-archive-2026-12-18.json`; each has
  `.github/helloada-release.json` and its release workflows stop with the archive; archived=true
  verified. **Stale dashboard `platform` bindings:** recorded in
  `bindings/platform-bindings-before-2026-12-18.json` and deleted 4 rows
  `platform=payload_helloada` for superincompetence, astridrincon, inmersion, oceanicvibes
  (0 left for those customers; `platformOf` callers checked: opportunities prompt falls back to
  `unknown`, website page redirects to the hosted site; alaguillotine `wordpress`, atelier/susi
  `wix`, casamigo `webflow`, weareheadless `repo` left). **CrawlSEO disposable projects:** archived
  to `crawleseo/project-research-smoke-disposable-cmxjh73ix0002oyzj2npqgq39-2026-12-18.json`
  (730 rows / 22 tables, sha256 `bad6d2dd…`) and
  `crawleseo/project-site-agent-evidence-disposable-cmxfcvmu70002oyz2sbmqtled-2026-12-18.json`
  (3 rows, sha256 `dd7baa40…`), then deleted through Prisma `project.delete` cascade (both empty
  workspaces removed; project/site/job/opportunity/evidence rows 0 verified). **KV `wh-hosts` key
  `whpaidplhmcu.com`:** value `clerk-test-paid-e2e-plhmcu-9660e5`, no matching dashboard site row
  or canonical key — test leftover, recorded and deleted (GET 404). Untouched: the four switched
  sites' legacy Workers/D1s/R2/mail resources (rollback until 2027-01-01; Mailflare on hold),
  casamigo, alaguillotine, `costa-atlas-*`, everything Susi.

- 2026-12-18 standard front migration for superincompetence, astridrincon and inmersion (branches
  only; **live fronts unchanged until the owner presses**). Each site repo has `feat/site-standard`
  pushed to `weareheadless/<site>-site` (commit + tree below), built on the platform content-v2
  front kit (`src/kit` copied from platform; `AGENTS.md` links SITE-STANDARD): page copy, design
  and chrome are code in the repo, all page images/videos reference the CMS media library by media
  id/storage key, template CMS page/theme/code readers and designs are gone, and the CMS is cleaned
  to media + `site_settings` + form plumbing. Each branch was packaged, stored and installed on a
  disposable proof site running the live engine `13362aeec6a4`, and passed `parity.mjs --gate switch`
  against the current live domain with zero diffs; nothing was installed or published on a live
  site. Work artifacts (parity reports, screenshots, artifacts, helper scripts) are under
  `/home/admin/.cache/opencode-tmp/opencode/migrate-work/`.
  - **superincompetence** — branch `feat/site-standard` commit `e199887189c31b9237225cee9344e96d97ee3c38`
    tree `d929ab0c5516b1a950a2e84ae826c828f558a3fc`, front `aa9285969403`. Proof
    `https://proof-super-standard.weareheadless.site` vs `https://superincompetence.com`: 2 pages
    (`/`, `/about`), 2 flows, 0 diffs, 0 unexplained, switch gate PASS
    (`parity/super-preview-final.json`); old/new desktop 1440x900 + mobile 390x844 screenshots in
    `screenshots/super/` (home pixel-identical; about layout/height identical, pixel diff only in
    the plate drawings because the CMS serves PNGs vs the legacy SVG rasterization). Live media now
    also holds the three uploaded drawings (`cat.png` id `01MA5NZTQDT4Q28MZFPTJS5T5M`,
    `lighthouse.png` id `01MA5NZVGF5C8J54Y0SRV6CVA6`, `moon.png` id `01MA5NZWDM0XQTGJPS9Q4Z0A98`);
    chat copy moved into `src/site/home-content.ts`. Live `ec_site_settings`
    `01MA3JFBFB9YZFM24CQMRCPM0S` is now published with `locales:["en"]`, `default_locale:"en"`
    (safe for the old front, which reads only options). **Deferred until the owner publishes the new
    front:** remove the remaining super CMS website entries — `ec_pages` `home`
    `01MA3JD9PPN69ZJX02XNW567AK`, `chat` `01MA4EN7GVFTVKK8AF3ZARAPKX`, trashed pricing/contact,
    four `ec_products`, four `ec_faqs`, `ec_theme` site, `ec_code` site, menus `primary`/
    `footer_product`/`footer_company`/`footer_support` — because the current live `/` still reads
    CMS `pages/home`; deleting them now would break the live page. Disposable
    `proof-super-standard` deleted after evidence.
  - **astridrincon** — branch `feat/site-standard` commit `ce362c864135a2ac4476a3c0c0c2c04bfb71afd3`
    tree `7d2c340b6d7ca38406b35863725e9d1bcd1487a7`, front `7195e3cf34d7`. All 8 pages are Astro
    components with shared `SiteLayout`/header/footer, SEO/JSON-LD in code, `color.webp`/`makeup.webp`
    on the CMS media route (legacy `/assets/*` and `/media/*` keep redirecting). Proof
    `https://proof-astrid-standard.weareheadless.site` vs `https://astridrincon.com`: 8 pages, 10
    flows, 0 diffs, 0 unexplained, switch gate PASS
    (`parity/astrid-preview.json`); old/new desktop+mobile screenshots in `screenshots/astrid/`
    (32 files; all dimensions identical, only antialias/animation pixel noise ≤1.6k px per shot).
    Live CMS cleaned permanently: pages, posts, products, faqs, theme, code and template menus
    removed; kept 9 media rows (4 template + 3 legacy + uploaded `color.webp` id
    `01MA5PGCTCE1CR84SR0YT8A05R` key `01MA5PGCJZ0RX1BFC76CMV02KT.webp`, `makeup.webp` id
    `01MA5PGDRWVZTN81116476R47E` key `01MA5PGDHXCEY9WV619M7TPCMT.webp`); published
    `site_settings` `01MA41RYP951XFG1NHVXFVY8XZ` updated to `locales:["es","en"]`,
    `default_locale:"es"`; kept `contact_forms/consulta-novia` `01MA3XPAQGCS97Q6S2XQ7RE7FM`.
    Disposable `proof-astrid-standard` deleted after evidence.
  - **inmersion** — branch `feat/site-standard` commit `5fda9855a3712d4bdd1126aff0e81cbea21cf720`
    tree `b6ad4f854574fa542b3ddb507750fe4fbfc7d989`, front `9da03d8dd9a7`. 48 content pages are
    Astro components (shared layout/chrome; copy, metadata and JSON-LD in code; Next hydration
    scripts/chunks removed; `front-routes.json` unchanged at 51 routes including the three
    `/courses/training` 308 redirects), with all page images/videos mapped to CMS media
    (`src/site/media.ts`; uploaded `adrien.webp` id `01MA5R37CVDMSKQ63PFNPPDV0V`, `mono.webp` id
    `01MA5R3843HPW7K41SN04E4R32`, `two-divers.webp` id `01MA5R38PGWDBSYJ1MY9E06VRJ`,
    `bull-shark-poster.webp` id `01MA5R39GWWK1E1DEX3AEFW2AZ`); logo/favicon stay front assets,
    CSS/fonts stay, `/media/*`, `/photos/*` (now redirecting to the media file), `/brand/*`,
    `/icon.svg` and middleware 308s kept. The legacy client motion is restored as Astro code —
    `src/site/motion.ts` (hero video autoplay and content `data-hero`/`data-reveal`/
    `data-reveal-group`/`data-parallax` choreography), `src/site/scene.ts` and
    `src/site/diver-rig.ts` (pinned home descent scene, depth counter, diver path and course
    panels), loaded from the layout after the document is ready, with the home hero film's 0.4
    playback rate declared on the video element. Proof
    `https://proof-inmersion-standard.weareheadless.site` vs `https://inmersionfreediving.com`:
    51 pages, 48 flows, 0 diffs, 0 unexplained, switch gate PASS
    (`parity/inmersion-preview.json`); old/new desktop 1440x900 + mobile 390x844 screenshots for 8
    routes (`/`, `/about`, `/courses`, `/depth`, `/excursions/bull-shark`, `/es`, `/fr`,
    `/fr/about`) in `screenshots/inmersion/` (32 files): all dimensions identical; `/about`,
    `/courses`, `/depth`, `/fr/about` pixel-identical, home pages differ only in the cue-fall arrow
    animation phase and the bull-shark page only in the autoplaying hero video frame. Live CMS
    cleaned permanently: pages, products, theme, code and template menus removed; created and
    published `site_settings` `01MA5R3NG2F525NSMW1CZDFXNK` (`site_name:"Inmersion Freediving"`,
    `email:"hola@inmersionfreediving.com"`, `locales:["en","es","fr"]`, `default_locale:"en"`);
    kept 37 media rows (33 imported + 4 uploaded). Disposable `proof-inmersion-standard` deleted
    after evidence. All three proof sites (`proof-super-standard`, `proof-astrid-standard`,
    `proof-inmersion-standard`) are deleted and no `proof-*` site rows remain.

- 2026-12-18 standard front migration for weareheadless-com, demo-atelier, demo-hearth,
  demo-meridian, demo-prism, demo-volt and split-b (branches only; **live fronts unchanged until
  the owner presses**). Each site repo now has `feat/site-standard` pushed to
  `weareheadless/<site>-site` (commit + tree below), built from the platform content-v1 template
  `weareheadless/platform@dfaf568`: page copy, navigation, design/theme and menus are code in
  `src/site/pages/*.ts` + `src/site/config.ts`; page images reference the live site's CMS media
  library by media id/storage key (`/_emdash/api/media/file/<storageKey>`); all page/product/post
  images from the dumps were uploaded to each site's media library from Unsplash JPEGs (≤2000px)
  before conversion; template CMS page/theme/code readers and the sample OG asset are gone. Live
  `ec_products` rows for atelier/hearth/meridian/volt/split-b now store those media objects in
  `image`/`image_2` (Unsplash `provider` + `meta.photographer*`/`photoUrl` kept so the existing
  credit line renders; split-b has `provider:"local"` like its old site, which showed no credit);
  demo-prism's four products have no image fields. Each branch was packaged, stored per site
  (not promoted) and installed on a fresh disposable proof site cloned from the live site's
  D1/R2 rows, running live engine `bbe86eae2ade`, and passed `parity.mjs --gate switch` against the
  live domain: 0 unexplained diffs, 0 design diffs, 0 unresolved flows. The one platform-category
  explanation across the demo proof runs is `/wh-events-v1` GET 404 on both old and new (the
  platform events endpoint is POST-only; the contact form posts JSON to it). Every proof site was
  deleted after evidence (D1/Worker cleanup checked; no `proof-*` site rows remain). Work artifacts
  (helper scripts `media-lib.mjs`/`migrate-media.mjs`/`clone-site-data.mjs`/`make-repo.mjs`,
  media maps, parity reports, screenshots, artifacts) are under
  `/home/admin/.cache/opencode-tmp/opencode/luna-site-standard/`. Live fronts stay
  `weareheadless-com` `86b63393e375`, demos `dc754653c8ac`, `split-b` `39e70e0e335c`; nothing was
  installed or published on a live site and `current.json` is unchanged.
  - **weareheadless-com** — repo `weareheadless/weareheadless-com-site` (existing `main`
    `0a4e2d55a1e3a8c8fdbd1a0335019a752c2a9ee6` untouched, rollback history kept), branch
    `feat/site-standard` commit `b1fa2b14e66e7e6e85604c75d5a4aa856977090b` tree
    `b08203090c5a9f70dd37cbdb84a50ccc35332698`, front `02b91b8c01cc`. Pages `/` and `/engine` are
    code; share image `public/_front/og.jpg` uploaded to live media (`og.jpg` id
    `01MA5XDTDVTC5WY9NFC9MHKQ8A` key `01MA5XDT71S5YVHQXBY5JSMJHA.jpg`) and set as each page's
    `image`; no Unsplash images. Proof vs `https://weareheadless.com`: 2 pages, 2 flows, 0 diffs,
    switch gate PASS (`parity/weareheadless-com-v2.json`); old/new desktop 1440x900 + mobile
    390x844 screenshots in `screenshots/weareheadless-com/` (8 files for `/`, `/engine`).
  - **demo-prism** — repo `weareheadless/demo-prism-site`, branch `feat/site-standard` commit
    `7a86994e0b35eec79f6bdf0ae97f87f8ebda7cc9` tree `4a17df5900e0a0be8943085d5531acf1acd094ac`,
    front `3170552f1836`. Pages `/`, `/contact` are code; two Unsplash page photos uploaded to
    live media (`unsplash-SS7y9ZtOYvc.jpg` id `01MA5WHFT87EQ53CPA6NW30E98` key
    `01MA5WHFN5PTFAS7EBGMTAGGZF.jpg`, `unsplash-OVbeSXRk_9E.jpg` id `01MA5WHHHA18HWNK21GZW92S19`
    key `01MA5WHHBRJ75DAWDVCQFDGSP1.jpg`), credit metadata kept with `provider:"unsplash"` and
    explicit media `src`. Proof vs `https://demo-prism.weareheadless.site`: 6 pages, 7 flows, 1
    explained platform diff (`/wh-events-v1`), 0 unexplained, switch gate PASS
    (`parity/demo-prism-v2.json`); old/new desktop+mobile screenshots in `screenshots/demo-prism/`
    (12 files for `/`, `/contact`, `/products/brand-identity`).
  - **demo-atelier** — repo `weareheadless/demo-atelier-site`, branch `feat/site-standard` commit
    `b317090010b941c302dee27eaffddd36b0216db8` tree
    `edb0f3ad255e7289baca12118eb4240247ab8c87`, front `0485c09680ac`. Pages `/`, `/shop` are
    code; 21 Unsplash images uploaded to live media (25 media rows total) and 6 live products'
    `image`/`image_2` mapped to the media library with credit metadata kept. Proof vs
    `https://demo-atelier.weareheadless.site`: 8 pages, 9 flows, 1 explained platform diff
    (`/wh-events-v1`), 0 unexplained, switch gate PASS (`parity/demo-atelier.json`); old/new
    desktop+mobile screenshots in `screenshots/demo-atelier/` (12 files for `/`, `/shop`,
    `/products/dune-vase`).
  - **demo-hearth** — repo `weareheadless/demo-hearth-site`, branch `feat/site-standard` commit
    `52b23375cebfd0ee0e2a5629de0dcf16c7216e81` tree
    `5ce2ff61900f6b960cfd2a5c4513646f26719926`, front `79b62a4eaa36`. Pages `/`, `/visit` are
    code; 16 Unsplash images uploaded to live media (20 media rows), 7 live products' `image`
    mapped with credit metadata kept. Proof vs `https://demo-hearth.weareheadless.site`: 10 pages,
    11 flows, 1 explained platform diff (`/wh-events-v1`), 0 unexplained, switch gate PASS
    (`parity/demo-hearth.json`); old/new desktop+mobile screenshots in
    `screenshots/demo-hearth/` (12 files for `/`, `/visit`, `/products/country-sourdough`).
  - **demo-meridian** — repo `weareheadless/demo-meridian-site`, branch `feat/site-standard`
    commit `a670b9bce0e2b73061086244736220c5761648aa` tree
    `f35c3d3ca55a65f590034ab26ce0839198a04bf9`, front `f86069438948`. Pages `/`, `/contact` are
    code; 9 Unsplash images uploaded to live media (13 media rows), 6 live products' `image`
    mapped with credit metadata kept. Proof vs `https://demo-meridian.weareheadless.site`: 8 pages,
    9 flows, 1 explained platform diff (`/wh-events-v1`), 0 unexplained, switch gate PASS
    (`parity/demo-meridian.json`); old/new desktop+mobile screenshots in
    `screenshots/demo-meridian/` (12 files for `/`, `/contact`,
    `/products/initial-assessment`).
  - **demo-volt** — repo `weareheadless/demo-volt-site`, branch `feat/site-standard` commit
    `2f644a423599454e112c5092c2592ff329960f3b` tree
    `4fb0123dca4dbf216d899f5de31618375a6bfdc3`, front `85f98a401b09`. Pages `/`, `/shop` are
    code; 14 Unsplash images uploaded to live media (18 media rows), 7 live products'
    `image`/`image_2` mapped with credit metadata kept. Proof vs
    `https://demo-volt.weareheadless.site`: 9 pages, 10 flows, 1 explained platform diff
    (`/wh-events-v1`), 0 unexplained, switch gate PASS (`parity/demo-volt.json`); old/new
    desktop+mobile screenshots in `screenshots/demo-volt/` (12 files for `/`, `/shop`,
    `/products/ember-runner`).
  - **split-b** — repo `weareheadless/split-b-site`, branch `feat/site-standard` commit
    `7720d1094d620994b00a69c61313414ac2b1199d` tree
    `d3f38453fe88c31b0e1904c0f2abe89d31cd1ba9`, front `d45a55c227f7`. Pages `/`, `/shop`,
    collections and chrome are code; 21 Unsplash images uploaded to live media (25 media rows), 6
    live products' `image`/`image_2` mapped as `provider:"local"` (this site showed no Unsplash
    credit line), post `own-photos` already used media library cover/body. Post `every-block`
    keeps its legacy image block referencing missing media `photo-1`, which 404s on old and new
    alike (legacy demo content, explained as `legacy-defect` in `explanations/split-b.json`).
    Proof vs `https://split-b.weareheadless.site`: 11 pages, 11 flows, 2 explained legacy-defect
    diffs, 0 unexplained, switch gate PASS (`parity/split-b-v3.json`); old/new desktop+mobile
    screenshots in `screenshots/split-b/` (16 files for `/`, `/shop`, `/products/dune-vase`,
    `/blog/own-photos`). **Deferred until the owner presses the standard front:** live
    `ec_pages`/`ec_theme`/`ec_code` rows (and any legacy remote image objects left inside
    `ec_pages.content` for old fronts on all seven sites) stay readable for the current live
    fronts; once the new fronts are installed, those collections can be dropped/cleaned under
    the SITE-STANDARD schema work.

- 2026-12-18 SITE-STANDARD schema removal and engine release: `site/seed/base.json` now carries
  only the 13 allowed collection types (no `pages`, `theme`, `code`, blockTypes, menus or seed
  content); `site/scripts/compose-seed.mjs` refuses those (the `/wh-apply-design` route has since been
  removed), and `site/tests/schema-allowlist.test.cjs` holds the allowlist.
  `SITE_STANDARD_REQUIRED` stays false in `packages/sites/src/front-artifact.ts` while
  astridrincon, inmersion, superincompetence and oceanicvibes still serve legacy fronts until
  their owners press: packaging refuses CMS pages/theme/code reads only for fronts declaring
  `siteStandard: 1` (the code-pages template and all seven migrated site branches declare it;
  front-artifact/install/staged fixtures now write `site-standard.txt`). Flip it to true only
  when no live platform site runs a non-standard front (recorded in `docs/SITE-STANDARD.md`).
  `packages/sites/scripts/release.mjs` stored engine `b4c229b749ce` and
  promoted it: the split-b canary gate compared 24 public pages before/after (front
  `39e70e0e335c`) byte-identical; the empty-DB snapshot site was deleted. Disposable
  `proof-schema-1` created on engine `b4c229b749ce` + template front `877b6f865d82` served 200
  with only the 13 `ec_*` collection tables (`pages`/`theme`/`code` API 404, `_emdash_menus`
  empty) and was deleted; no `proof-*`/`rel-*` D1 or Worker rows remain. Existing live sites keep
  their installed engine and front until updated or owner press; additive schema sync leaves
  legacy site data intact.

- 2026-12-19 new-site end-to-end proof on the live dashboard + head deploy: dashboard at
  `feat/collection-entry-delivery` head `331cfdf` deployed as version
  `0213fe40-a416-4618-ae2a-71198efb05ae` (previous `909b963e-03ea-44fd-8b78-84f350c04cd2`
  checked first; `SITE_STANDARD_REQUIRED` stays false). A real live intake chat + Build my site
  (disposable "Copper Kettle Tea House" `copper-kettle-tea-house-cc2e`) created the draft,
  auto-picked design `hearth` / direction `restaurant-cafe`, provisioned repo
  `weareheadless/copper-kettle-tea-house-cc2e-site` (template commit `02bb7895…`) and workspace;
  its D1 held exactly the 13 allowed `ec_*` collections, 0 `ec_pages`/`ec_theme`/`ec_code` and
  `_emdash_menus` 0 rows. First build (~5m50s) produced one proposal `43fe53d1…` and one ready
  review `8f04f6e5…` (`rev-b931da3eb649138a`); Stage `webmaster/build-your-new-site-from-your-
  descriptio-b931da3e` + Publish through the container path succeeded (release `be66f34a…`,
  commit `ca41163…` on `main`), live served engine `b4c229b749ce` + front `b21dc055dff1`, title
  "Copper Kettle Tea House", Hearth/Sage design as code, no Halden sample, CMS diff `[]`.
  Disposable site deleted after proof (Worker/D1/R2/rows, GitHub repo, draft profile and intake
  messages, coordinator conversation/jobs/messages); empty leftover D1
  `wh-site-proof-prism-standard` deleted; no `copper-*`/`proof-*` rows remain.

- 2026-12-19 seven standard fronts published live and on engine `b4c229b749ce` (this is the
  owner-press install for the branches recorded above; legacy `ec_pages`/`ec_theme`/`ec_code` rows
  are left in place for the old fronts and `REVIEW_COLLECTIONS` still includes pages/theme/code):
  - **weareheadless-com** — owner press in the dashboard preview of a held revision
    (`ed49eb61…` proposal, `17dc41c8…` review, `rev-standard-ed49eb61`, branch
    `feat/site-standard` at `b1fa2b1…` tree `b0820309…`); the container publish (release
    `df3cf624…`, source `container`, sha `b1fa2b1…`) rebuilt the front as `1a6190786503` and
    installed it; dashboard release `03:04:10Z`.
  - **demo-prism** `3170552f1836`, **demo-atelier** `0485c09680ac`, **demo-hearth** `79b62a4eaa36`,
    **demo-meridian** `f86069438948`, **demo-volt** `85f98a401b09`, **split-b** `d45a55c227f7` —
    these six are platform sites without a dashboard `sites` row/workspace (design demos and the
    canary), so their stored fronts (manifest provenance matching each `feat/site-standard`
    commit/tree) were installed with the protected `install-front.mjs` per site; demo-prism's
    installed front is exactly its proof front.
  - Engine `b4c229b749ce` was then applied to all seven with `update-sites.mjs` (fleet mechanism,
    7 sites updated, 0 failures, "added: nothing"; split-b was already on it).
  - Verified live before and after the engine update against the pre-change live page-fact
    baseline for every parity URL set: weareheadless-com 2 pages, demo-prism 6, demo-atelier 8,
    demo-hearth 10, demo-meridian 8, demo-volt 9, split-b 11; all statuses 200, 0 unexplained
    diffs; split-b `/blog/every-block` only has its 2 explained `legacy-defect` imageResolve diffs
    (`photo-1`). Headers after: engine `b4c229b749ce` on all seven with the fronts above.
    Evidence: `/home/admin/.cache/opencode-tmp/opencode/luna-site-standard/proof3/{baseline,live,
    verify}-*.json`, `wh-publish.log`, `update-sites.log`.

- 2026-12-19 proof scripts adapted to standard fixtures (no CMS pages/theme/code/menus):
  `packages/sites/scripts/proof-parity.mjs` seeds 2 products, a published and a draft post,
  settings and one media image, and reads `/`, `/contact`, `/products`, `/products/parity-alpha`,
  `/blog`, `/blog/parity-published`, missing 404; live run `proof-parity-std` on engine
  `b4c229b749ce` + front `877b6f865d82` captured a 1113-byte snapshot (digest `1c2b87df…`, 15
  reads, draft excluded), served 200/404, deleted and verified gone.
  `packages/sites/scripts/proof-lifecycle.mjs` seeds a published product sentinel at
  `/products/<slug>` and makes proof reads bypass the dispatcher's 60 s visitor cache
  (`sec-fetch-dest: iframe`) so baseline and post-update bytes are fresh; live run
  `proof-lifecycle-std2` (engine a `bbe86eae2ade`/front a `877b6f865d82` → engine b
  `b4c229b749ce`/front b `3170552f1836`) passed every stage including front/engine rollback,
  preserved sentinels and fleet defaults, and deleted/verified fixture. Tests: packages/sites 68
  pass; site 28 pass; apps/web 1393 pass / 1 skipped; front-artifact 41 pass; review-body 11
  pass; proof-lifecycle safety 16 pass.

- 2026-12-19 open-design is the first AI provider for every site: sandbox commit `1c7b234`,
  deployed as version `82f87a7d-929a-47ef-96f6-99cda8f0b1f4` at 12:51Z (previous `b96c20bb`
  checked first, left in place if newer). `sandbox/src/outbound.ts` defines provider
  `open-design` (OpenAI-compatible `https://amr-link.open-design.ai/v1`, model
  `deepseek-v4.1-flash`, secrets `LLM_KEY_OPEN_DESIGN` / `LLM_OPEN_DESIGN_BASE_URL` /
  `LLM_OPEN_DESIGN_MODEL`), maps it to gateway provider `custom-open-design` and model
  `custom-open-design/deepseek-v4.1-flash`, and leads `DEFAULT_LLM_ORDER`: `open-design` →
  `opencode` → `commandcode` → `openrouter` (gateway `/v1/models` lists it first; explicit
  `LLM_CHAIN` still selects a fallback). `docs/TENANT-GATEWAY.md` carries the same order. This
  is shell configuration, identical for every tenant: no site config, flag, env var or rollout
  step was added. Provider probe through the gateway returned 200 (`chatcmpl-od-4c6898…`,
  12:50Z); `npm --prefix sandbox test` 111 pass / 0 fail. `apps/platform-workspace` has no
  provider chain (one `platform` provider at `http://llm.internal/v1`), so no coordinator change
  or restart. Editorial (`apps/editorial/src/editorial/providers/llm.py`) keeps its own order
  `opencode` → `commandcode` → `openrouter`; adding open-design there is a separate change and
  was not made.
- 2026-12-19 two end-to-end first-build proofs on that deployment, each through ordinary intake
  and deleted after. Both had their design pinned in the `sites` row between creation and the
  first build because the dashboard hard-codes "auto": the pin is the proof's, not the
  auto-picker's. Both repos began from template commit `a0f0d912e7e5`.
  - `copper-kettle-bakery-e2bc`, design `hearth` / `restaurant-cafe`: first build claimed
    12:53:52Z, one proposal and one ready review `rev-02e1e0d8d808f252` by 12:55. Stage pushed
    tree `f9083a2e…`, exactly the review's held tree; against base `4677816b…` the change is
    `src/site/{config.ts,pages/home.ts,pages/index.ts,pages/visit.ts}` only — the starter
    `src/designs/hearth/site` is unchanged, no design pack, no `src/content`/`src/data` writes.
    Publish release `ba75d10a…` (container, commit `85d4caae…` on `main`) succeeded 13:03:46Z;
    live 200, title "Copper Kettle Bakery", `he-` design classes, no generic marketing classes,
    127,861 bytes; CMS diff `[]` and 0 page/theme/code/menu writes.
  - `marlowe-clay-03be`, design `atelier` / `home-decor-crafts`: first build claimed 13:06:30Z,
    ready review `rev-e31080a4ecb360c9` at 13:09; staged tree `28377d8f…` equals the review
    tree, change is `src/site/{config.ts,pages/home.ts,pages/index.ts,pages/shop.ts}` only,
    starter unchanged, no CMS writes. Publish release `a0fbe65c…` (commit `eb3582c9…` on
    `main`) succeeded 13:11:45Z; live 200, title "Marlowe Clay", `at-` design classes, no
    generic marketing classes, 104,508 bytes; CMS diff `[]`.
  - Gateway proof for 12:53–13:13Z: `aiGatewayRequestsAdaptiveGroups` (gateway
    `weareheadless`) shows 29 requests to `custom-open-design | deepseek-v4.1-flash | 200` and
    no other provider serving a successful request; the Worker tail records 26 tenant `llm`
    events, all `provider: open-design`, status 200, 12 for run A and 14 for run B. The three
    non-200 rows at 13:05Z are one `opencode` 429 → `commandcode` 429 → `openrouter` 402
    fallback walk; neither site build made those calls.
  - Cleanup: both sites deleted through the dashboard — `sites` rows, bindings, connections,
    proposals, reviews, releases and `site_staged_bytes` rows gone; both GitHub repositories
    deleted (404); hosts returned the same deleted-host response as `copper-kettle-bakery-2b27`
    (500, 17 bytes); no D1 database, Worker or R2 bucket named for either site.
    Evidence: `luna-two-design/{gw-proof-runs.json,publish-a2.log,publish-b.log}` under
    `/home/admin/.cache/opencode-tmp/opencode/`.
- 2026-12-23 cleanup: the five demo sites' D1 databases, R2 buckets and dispatch Workers were
  deleted by the owner; their `demo-*-site` repositories remain while the owner decides whether to
  rebuild them, and the reconciler lists them. `packages/sites/scripts/delete-sites.mjs` is gone
  (platform `e025f298`): a site is deleted through `/api/ops/site-delete`, and leftovers are
  found by the daily reconciler (`docs/ARCHITECTURE.md`, rule 9).

## Migration reservations
- `0061` reserved 2026-12-18 for content-job evidence (editorial-quality integration branch,
  renumbered from its `0059_content_job_editorial_evidence.sql`). Architecture work takes `0062`+
  and announces each number before use.
- `0062` reserved 2026-12-18 for content-job assessment intent/result on `content_job_runs`
  (editorial-quality integration branch). Architecture work takes `0063`+.
- `0063_site_staged_bytes.sql` was first written as `0061_site_staged_bytes.sql`, which collided with
  the reservation above. It was renumbered on 2026-12-20; wrangler tracks migrations by file name, so
  the remote `d1_migrations` row (id 62) was renamed in place and the file is not re-run. Editorial's
  `0061`/`0062` still apply later, out of numeric order, which wrangler allows.
- `0064_media_analysis.sql` (owner media vision analysis, `feat/owner-chat-media`).
- `0065_ingest_api.sql` (step 11 ingestion API: `ingest_sources`, `ingest_batches`,
  `ingest_batch_items`, `ingest_records`, `ingest_events`, `ingest_media`).
- `0066_ingest_retention.sql`, `0067_ingest_warnings.sql`, `0068_release_progress.sql`.
- `0069_reconcile_quarantine.sql` (the daily reconciler's quarantine, cleanup C). Next free: `0070`.
