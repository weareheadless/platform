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
  its workers.dev URL). Already removed/archived: D1 `superincompetence` `2170dcee…` exported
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

## Migration reservations
- `0061` reserved 2026-12-18 for content-job evidence (editorial-quality integration branch,
  renumbered from its `0059_content_job_editorial_evidence.sql`). Architecture work takes `0062`+
  and announces each number before use.
