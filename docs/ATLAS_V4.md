# Costa Atlas V4 — The Living Riviera

**Sole active plan. Start here.** Status: **18 December 2026 (W1/W2 local implementation landed; W3 local integration + software proof landed; W4 WeAreHeadless site-standard migration landed locally with the collection route manifest; content-v2 read layer reconciled locally to published kit/envelopes/fixtures; kit locale/resolve helpers synced verbatim from platform `4ce634c`; renderer/opening/recovery rechecked; schema/step 11 and platform step 10b pending; W4 real-device acceptance still to run)**. Active sequence: **W1–W7** below. Earlier Atlas plans are historical references, not parallel backlogs. This document replaces the earlier reset plan and the prior P1–P6 active sequence while retaining their engineering constraints, decision record and evidence (the prior P1–P6 contract is kept below as superseded reference).

## Resume block (read first; self-contained handoff)

- **Round 3 accepted (25 Dec 2026; `feat/first-light` @ `60744281`, staging publish requested).**
  Package `a72d02fc48d4` (693 files, 81,215,677 raw / 79,876,590 gzip bytes; source pin
  `1b841f67479ffabe15fba84b`), replacing staging `1df58d422fa6`. Contents:
  - **Live panel** (`31c54915`, `854efd75`, `7e55564c`, `be48b368`, merged in `7b9580be`): a Live
    now strip with wave, weather (short WMO labels) and traffic. Vehicles follow corridor
    traffic. Traffic comes only through the platform `INTEGRATIONS` binding
    (`env.INTEGRATIONS.trafficFlow`). The site has no TomTom key, and without the binding the
    tiles show `estimated`. The `dist/client` scan finds no key or binding strings.
  - **City-r3 world:** beach walkers on the sand (0 path violations), sunbathers at palapas, and
    a few moving swimmers (≤ 3 per 300 m). Nobody stands or wades in the sea. There are 18 cenotes
    in 9 sectors as an in-layer landmark layer. Their labels hide while a pin is selected, show
    at most 8 on screen and never sit over a pin; the pin/POI code is untouched. Settled
    centro is pixel-identical to r2.
  - **Opening r3:**
    - First layer: all 56 fallback aerial tiles load before any sector bundle (1.8–2.0 s fast
      4G, 9 s slow 4G on the DevTools profiles), so the first frame after the splash shows
      aerial Tulum.
    - Hold: at most `OPENING_HOLD_CAP_S = 15` s from the first rendered frame, loading in
      screen-importance order.
    - Full sectors crossfade over their fallbacks, which retire only after the fade (`crossfade-complete`).
    - During motion: a 4 ms per-frame attach budget, 0 build/warm/compile starts and 0
      pop-ins. The timing curve stretches rather than reshaping or jumping.
    - Edge skirt: a 2 km mirrored-band skirt beyond the world extent, in the opening and in
      the settled view.
    - Reduced motion waits for `reveal.complete` or the cap before the snap.
  - **Gates (SwiftShader host):**
    - Outside render per motion frame: phone 4× capped fast 4G peaks at 34.7 ms (gate 50).
      Desktop stays ≤ 10 ms, apart from one 20.7 ms host spike against the 16 ms gate.
    - One settled full-world phone 4× frame: JS 127 → 45 ms.
    - Settled parity at centro/coast/overview: MAE 0.
    - Suites: opening 395, smooth-load 54, recovery 62, lifecycle 48, metrics 29,
      `atlas-live` 6/6, `front-routes` 5/5.
    - Evidence: `r3-acceptance/final-report.md` (session cache) with its contact sheets,
      recordings and `dev/skirt/`.
  - **Accepted deviation:** the 15 s hold cap with fallback-first cover replaces "descend only
    when path sectors are warmed". Coverage is full from the first frame, pop-ins are 0 and
    motion frames stay under 50 ms.
  - **Open, decided on staging:** real-phone hold and smoothness, the listing-card photo at the
    opening stops (broken in headless recordings, likely the harness), and whether
    `?baseload=budget` stays opt-in.
  - **Backlog:** beyond the extent, the skirt reads as soft jungle with a visible line where the
    detailed canopy stops. The first descent segment still needs 25.8 MB (phone) / 37.6 MB
    (desktop) of full sectors. Both are fixed by far-LOD base tiles (≤ 200 KB gzip per sector,
    used beyond ~1.5 km), due before or with the next city. The realism backlog that holds
    this item is kept in the city-builder workspace, not in this repository.
- **Browse + Compare implemented locally (21 Dec 2026; owner-approved design built, lead-review fixes applied, committed locally).**
  The design in `docs/design/browse-compare.md` / `browse-compare.html` is now wired into the
  Explore surfaces on `/` (world-first home) and `/explore` at desktop 1440 and phone 390: 320 px rail with summary strip, town/In-view/sort controls, 64 px virtualised rows,
  compare checkboxes and pinned tray (disabled below 2), row hover ↔ pin highlight, right-panel
  `Add to compare` / `In compare ✓ n` synced with checkbox/tray/URL pick order, desktop compare
  sheet (live 3D world strip with real projected GPS pins, H/V bus lines, sticky 100 px headers
  and 168 px label column, honest marks/scopes, `Only differences`, Esc restore, `Ask about
  these (n)` into the existing no-send EnquiryForm), phone Browse/Detail/Compare tabbed sheet
  with 30/60/92 % snaps and pair pager/swipe/sticky CTA, URL history/share, extent-derived
  outside-world handling (`kinkax`, `kachava-jungla`: no pin/camera move, labelled `Outside the
  3D area`), noindex query URLs excluded from sitemaps, reduced motion, ES strings and ≥10 px
  type floor. Lead review fixes: every sheet, rail and panel surface is fully opaque (alpha 1,
  no world UI visible through it); phone Compare (and tall sheets above the 30% line) hides the
  level chips, Aerial tour and Reset while keeping the compass, fits every in-extent pick inside
  the visible strip and draws no pin over a visible world control. Files: `explore-compare.ts`, `explore-rail.ts`, `world-extent.ts`,
  `explore-page.ts`, `explore-client.ts`, `listing-detail*.ts`, `ExploreDashboard.astro`,
  `design-explore.css`, `Explore.astro`, `Home.astro`, and the generated world manifest extent
  (`build.mjs` + `manifest.generated.ts`). Proof: new `scripts/verify-atlas-browse-compare.mjs`
  **127/127** at 1440×900 and 390×844; existing suites green: `verify-atlas-w2-ssr` **61/61**,
  `verify-atlas-w2-journey` **78/78**, `verify-atlas-w4-home` **213/213**,
  `verify-atlas-w3-opening` **74/74**, `verify-atlas-w3-responsive` **406/406**,
  `verify-atlas-w3-enquiry` **109/109**. Evidence and mockup pairing:
  `docs/evidence/atlas-website-readiness/w4/browse-compare/` (`live/`, `mockup/`, `report.json`,
  `README.md`). Known mismatches vs mockup (all in `README.md`): live 3D strip replaces the still
  plate; local data lacks structured `bathrooms`/`lot`/`financing_plan`/`unit_types` so those
  all-null rows are hidden and remaining blank cells say `Not published by the developer` (404
  Tulum hood is prose-derived `Region 10`, qualified `Label in prose only`); the existing
  `.ld__*` detail panel keeps its product styling with the compare control added; phone S4 pin
  is centred by the single-point fit; world controls sit in the phone strip; catalogue-only
  towns/cross-town picks have no pins/bus because no world is mounted; local staging is noindex
  globally. No push, deploy, publish, upload or spend was performed.
- **Browse + compare design delivered (20 Dec 2026; design only, nothing implemented).**
  `docs/design/browse-compare.html` (six states, self-contained, `#s1`–`#s6`) with its note
  `docs/design/browse-compare.md` and screenshots in `docs/design/shots/` draw the rail
  selection/compare tray, the desktop compare sheet and the phone Browse/Detail/Compare sheets
  from the real 145-listing Tulum payload, using four real picks (Hygge, Mayan View, 404 Tulum,
  Sands Tulum). No production file changed; no deploy, upload, spend, publish or push; committed
  locally on `feat/first-light`. Four lead decisions could not be drawn literally and are reported
  in note §9 instead of being faked: there is no current FX rate (USD and MXN picks cannot be
  ranked together), there is no per-m² region aggregate, two of the four picks have no photo at
  all, and the fourth pick sits below the ranked fold because its price is withheld.
- **Active milestone (18 Dec 2026): W1/W2 local implementation landed (uncommitted); W3 local integration and software proof landed; W4 next.**
  The sole active sequence is **W1 → W2 → W3 → W4**, with **W5 after W4 plus a
  separate approval**, **W6 in parallel from W1 when the agreed step 11 ingestion
  API is available**, and **W7 after W4/W6 plus the required remote approvals**
  (see **Active delivery sequence — W1–W7** below). W1/W2 work was local only:
  no deploy, upload, commit, spend, preview update, shared-platform checkout edit
  or remote change. The working tree was pre-existing dirty; concurrent work is
  preserved.
  - **W1 landed locally (awaiting platform lead acceptance):** written convention
    reconciliation in [w1/README.md](evidence/atlas-website-readiness/w1/README.md)
    and interface in [w1/FRONT_INTERFACE.md](evidence/atlas-website-readiness/w1/FRONT_INTERFACE.md).
    `front/package.json` declares `contentContract: "content-v2"` and the build
    writes `dist/content-contract.txt`. **Platform update (18 Dec 2026): live
    engine `119ce65caa87` adds `content-v2` per
    `/home/admin/headless-platform/docs/CONTENT-V2.md` (local checkout `d716940`);
    the earlier "engine declares v1 only / opt-in pending" status is superseded
    for the engine.** The Atlas read layer is now reconciled locally to the
    published contract (see the content-v2 compatibility bullet below).
    `front/front-routes.json` (14 EN/ES routes with alternates) is emitted to
    `dist/client/_front/front-routes.json` and served in dev at the same path;
    `compose/main.mjs` reconciled with platform engine paths (`/api/forms/`,
    `/api/helloada/forms/*` 308 compatibility, `/booking/`, `/_emdash`, `/_engine`,
    robots/sitemap), `/_front` favicon and engine/front stamping while retaining
    Atlas map/plate routes. Internal Explore model `lib/atlas-explore-model.ts`
    (data worker) is authoritative over the local reconstructed 286 projection;
    page adapter is `lib/explore-page.ts`; production `lib/data.ts` reads only
    the published `datasets` collection (the dev-only projection publishes the
    upstream separate `fx` collection as a `datasets` row). Renderer component
    landed at `front/src/designs/atlas/client/world-v4/`; same-site content-
    addressed package is `front/public/_front/atlas-world-v4/6bb455d71901/`
    (137 files, 36,649,356 raw bytes / 35,508,240 gzip bytes), built by
    `front/scripts/atlas-world-v4/build.mjs` and verified/copied into
    `dist/client/_front/`. Local package id is SHA-256 prefix (BLAKE3 not
    available locally); platform step 10b names blobs by full BLAKE3.
  - **Content-v2 compatibility reconciled locally (18 Dec 2026):** baseline
    analysis [w1/CONTENT-V2-RECONCILIATION.md](evidence/atlas-website-readiness/w1/CONTENT-V2-RECONCILIATION.md);
    landed fixes/proof [w1/CONTENT-V2-READER-COMPATIBILITY.md](evidence/atlas-website-readiness/w1/CONTENT-V2-READER-COMPATIBILITY.md).
    **Atlas kit aligned with the released platform kit:** `astro.config.mjs`
    compiles `__WH_CONTENT_CONTRACT__` from package.json; `kit/engine.ts` routes
    the declared contract; `kit/emdash.ts` exposes v2 locale/where/order/cursor/
    offset, normalized entries (`id`/`slug`/`rowId`/`locale`/`translationGroup`)
    and `getTranslations`; `kit/content-v2.ts` carries only the published shapes
    (`site` locales/default, `entry` `{entry,locale}`, `entries` `nextCursor`/
    `hasMore`/`locale`, `translations`; no `count` or old `fallbackLocale`).
    **Data reader fixed:** uses released-kit calls; envelope slug required (throws
    instead of ULID fallback) for slugs/links/dataset keys; rows paired by
    `translationGroup`; `listing()` uses locale-exact `entry` then
    `translations` for published EN fallback; pagination walks `nextCursor` while
    `hasMore` with loud failure on broken/repeated cursors (no 8-page cap);
    production reads only `datasets` keyed by envelope slug (`fx`, `poi-*`).
    **Dev reader aligned/isolated:** `scripts/atlas-dev/engine-shim.mjs` answers
    the published v2 shapes/locales/translations and returns 400 for unknown
    functions; `scripts/atlas-dev/projection-v2.mjs` holds projection-only
    assumptions (missing `translation_group`, default en/es locales, upstream
    `fx` -> `datasets` row, synthetic POI/marine/updates).
    **Proof:** published-shape fixture `scripts/fixtures/atlas-content-v2-published.mjs`
    (807 EN rows over 9 cursor pages, locale-specific slugs/translation groups,
    EN-only/ES-only rows, datasets, no `fx` collection) + `scripts/test-atlas-content-v2-reader.mjs`
    **84 assertions passed**; local projection through the published-shape dev
    shim: SSR **61/61**, journey **78/78** software Chromium, model 481, check-model
    42/0, check-prose 4/0, build passes.
    **Remaining blockers:** shared platform schema still lacks Atlas collections
    `listings`/`places`/`signals`/`datasets` (real managed `entries("listings")`
    still 400 unknown collection); FX/POI/marine publication on managed site is
    not in step 11 inputs; real engine/D1 not exercised locally (published-shape
    fixture + dev shim only); platform workspace dev reader remains v1-only
    (shared platform unchanged); kit/shim expose `site.locales`/`defaultLocale`
    but Atlas routes/language switch/hreflang remain fixed EN `/` + ES `/es`;
    step 11 fields (dev_slug+revision, price observation date, normalized
    neighbourhood, location precision, availability/withdrawal state, media
    URL+hash, rentals, etc.) and step 10b remain pending. No step 11 mapping was
    invented; shared platform unchanged.
  - **W2 landed locally (acceptance evidence in [w2/README.md](evidence/atlas-website-readiness/w2/README.md)):**
    bilingual Tulum `/explore` + `/es/explore` SSR dashboard/filter/listing surface
    over the complete deduplicated 145-listing Tulum population (12-row pagination),
    honest stale-FX price coverage (**61/145 have an active ask, but only 14/145
    are USD-comparable under the stale FX snapshot**: 9 no price, 75 withdrawn/
    expired, 47 no current FX), native MXN prices preserved, `From`/`Desde` only for
    ranges, exact neighbourhood filter and invalid drop, selection/URL/Back history,
    real `/listings/[slug]` + `/es/listings/[slug]` detail links and return
    preserving filters/selection/camera, no-pin/unknown-precision honesty, lazy
    same-site world on engagement only, no-JS/WebGL-off/boot-error retry/context
    loss-restore fallbacks. Actual local checks: `test-atlas-explore-model` 481
    assertions; `verify-atlas-w2-ssr` **61/61**; `verify-atlas-w2-journey` **78/78**
    on package `b199755fed0a` in Chromium headless + SwiftShader **software only**
    (desktop 1280×800 + phone 390×844, EN/ES; not a real phone/iOS Safari/GPU
    pass); `front` build passes, emits `content-v2` + 14 routes and verifies the
    world package copy `b199755fed0a`. Evidence: `w2/ssr.json`,
    `w2/journey.json` (structured `evidence`), logs, model log, `w2/screenshots/`.
    **Renderer metric/retry verification (18 Dec 2026, package `b199755fed0a`):**
    obsolete front page-reload/session-storage workaround removed; explicit Retry
    uses native in-place `handle.retry()`. Proof: (a) completed world 56/56
    sectors, 56 unique gzip tile responses, 0 retries/failures; `bytesFetchedTiles`
    **30,445,506 B** equals encoded tile bodies from Content-Length only
    (30,445,506 B), not total package responses (34,589,142 B across 102 URLs in the latest run),
    headers or cached bytes; decoded counters `bytesFetchedTileBodies` =
    `bytesDecodedTiles` = **100,969,220 B** reported separately; all responses had
    Content-Length so no manifest-estimate fallback was used. (b) Aborted runtime
    import → `fallback`/`runtime-load-failed` + visible Retry with catalogue,
    selection and filters intact; one explicit Retry requested one cache-busted
    `runtime.mjs?retry=2` and reached a ready live canvas with **0 navigations**
    (navigation entries stayed 1, URL/filters/selection preserved, no retry
    session key, no page errors). Focused renderer Node checks pass (lifecycle 48,
    metrics 29 assertions; build check ok).
    **Remaining gaps/defects:** EN precision caveat uses the established W1
    middle-dot phrase (`Location precision unknown · no verified rooftop point`)
    while the world ring uses `— not a rooftop point` — reconcile copy/tests if
    the em-dash phrase is required everywhere; `/explore?city=unknown` still 200
    honest copy (404/SEO is W3). **Content-v2 caveat:** these local checks ran
    through the published-shape dev shim over the local projection and the
    published-v2 fixture reader tests; they are not managed-site evidence
    because the shared schema, real engine/D1 and step 11 are still pending (see
    [w1/CONTENT-V2-READER-COMPATIBILITY.md](evidence/atlas-website-readiness/w1/CONTENT-V2-READER-COMPATIBILITY.md)).
  - **Platform dependency confirmed — step 10b before step 11, not implemented:**
    `/home/admin/headless-platform/docs/STAGED-ASSETS.md` (draft, slotted as step
    **10b** in `ARCHITECTURE.md`) defines generic gateway pre-stage of immutable
    blobs into the site's own R2 plus an owner-grant-bound asset manifest validated
    against R2 metadata, identical for every platform site and with no tenant flag.
    **Requested before step 11 and before the first managed Tulum staging; not yet
    built.** Single-request front packaging (base64 JSON) is **transitional only**
    for Tulum: estimated request **61.74 MB** (45.13 MB unique static bytes, of
    which 36.63 MB raw world), below the nominal request cap but unsafe to assume
    because the dashboard Worker buffers the whole body within its isolate/memory
    (128 MB) and a grant lasts at most 10 minutes. Nothing was uploaded; local
    proof only. See W5 design for the regional asset architecture.
  - **W3 landed locally (software proof in `docs/evidence/atlas-website-readiness/w3/`):** opening/interruption (finite 15.6 s shot on cold and warm visits, real-coordinate pins, live gesture interrupt, early/late redirects, reduced motion, hidden-tab pause/zero draws, stall gate/hold, failed-scenery Retry without replay), responsive (406/406, desktop 1280×800 / 390×844 / 320×568 / 568×320 / landscape; unobscured world controls, accessible phone sheet, keyboard/focus, reduced motion), history/detail return and no-send enquiry integration (40/40), recovery (27/27 live context loss/restore, bounded tile retry, runtime fallback+in-place Retry, JS-off SSR), SEO/404s/sitemap (HTTP 164/164), controlled no-send enquiry (109/109, 0 external), renderer Node checks (opening 203, recovery 62). Real-time WebM films + `PAGE_OWNER_PROOF.md` under `w3/opening/`; `w3/owner-regressions/` holds regression logs. Locale kit helpers `front/src/kit/locales.ts` + `resolve.ts` copied verbatim from platform commit `4ce634c` (`front/src/utils/locales.ts` removed; imports repointed; [w3/locales/KIT_SYNC.md](evidence/atlas-website-readiness/w3/locales/KIT_SYNC.md)); locale tests 55, HTTP 164/164, SSR 61/61 after sync. Local Chromium used SwiftShader **software WebGL only** — not W4 device acceptance. **Remaining W3 gaps:** real managed-site engine/D1/schema/step 11+10b pending; withdrawn rows no 410 until availability contract; launch/indexable state not HTTP-verified without restart; non-EN/ES prose falls back to English; W4 real-phone/iOS Safari + desktop acceptance still required.
  - **W4 site standard landed locally (18 Dec 2026; real-device acceptance still pending).**
    The front now follows `/home/admin/headless-platform/docs/SITE-STANDARD.md`:
    theme, default design/motion, header/footer menus and the site's pages are
    code in this repository (`front/src/site/config.ts`, `front/src/site/pages/`)
    and the front no longer reads the CMS `pages`, `theme`, `code` or menu
    entries anywhere; the CMS keeps only collections (`listings`, `places`,
    `signals`, `datasets`). `front/package.json` declares **`siteStandard: 1`**
    and the build writes `dist/site-standard.txt` (`contentContract` stays
    `content-v2`). The platform's **collection route manifest** is declared in
    `front/front-routes.json` and validated by `front/astro.config.mjs`:
    `listings` → `/listings/{slug}`, `places` → `/towns/{slug}` for `en` and
    `es`, written **unprefixed** because the engine adds `/es` from the site
    locales and takes alternates from translation groups; a pattern whose first
    segment is a locale is refused at config load. Atlas routes, visuals and
    W1–W3 behaviour are unchanged (14 routes, home/contact/pricing stay code
    pages — Atlas has no `/contact` or `/pricing` route and `SITE_PAGES` is
    empty rather than fabricating new public routes). Proof: SSR **61/61**,
    W3 HTTP **164/164**, W2 journey **78/78**, history/responsive/opening/
    recovery/enquiry browser verifiers, Node tests **84/481/203/62**, grep
    proving no page/theme/code/menu/pack read from the CMS, front-only scratch
    build, platform `pack-front --no-source` gate (**`front 69b8eaaacde8`,
    34 modules, 1769 assets**) and a whole-front JSON body estimate of
    **112,717,488 B**. Evidence:
    [w4/site-standard/README.md](evidence/atlas-website-readiness/w4/site-standard/README.md).
    **Remaining W4 gaps:** real physical phone (iOS Safari) and desktop
    acceptance, managed-site engine/D1, step 10b/11 and the platform checks
    still to run (`SITE_STANDARD_REQUIRED` is still `false` upstream, so the
    declaration is accepted but not yet enforced by the platform).
  - **W4:** integrated Tulum acceptance on a real full-screen phone (iOS Safari)
    and desktop.
  - **W5:** regional pipeline preparation only; generation/rollout separately
    approved. **W6:** production data connection in parallel when agreed step 11
    is available. **W7:** managed-site recovery, staging and launch gates.
  - **No speculative polish.** Fix failed gates only.
- **Why this order:** shortest path to a functioning listing website with real
  browse/detail and a usable SSR fallback. The local reconstructed 286
  projection proves the front read/render path now, while the shared
  contract/schema is unsettled and production step 11 ingestion is pending.
  Do not block W1/W2 on the remote source (still HTTP 500) or on schema
  settlement; do not bypass them for production either.
- **Prior decisions preserved (18 Dec 2026):**
  - **R4** is the frozen visual reference. **P1** is the accepted performance
    baseline on the six-year-old iPhone small embedded test only: warm median
    900 ms; 303 renders over 7.829 s. Full-screen performance and all other
    devices/checks remain **UNVERIFIED**, not passed.
  - Foundation pass completed locally (28/28 gates; owner waived preview);
    **P2A is owner-accepted as the subtle living-world foundation** (27/27 gates).
  - **P2B/P2C combined living-world checkpoint is complete locally: 36/36 local
    gates PASS**, but the evidence is **Chromium headless + SwiftShader software
    only** — a diagnostic, **not a physical-phone, real-GPU or iOS Safari pass**.
    Real phone, real iOS Safari and full-screen frame rate remain **UNVERIFIED**.
    The 3D world is finalised locally for this pass; no further 3D polish rounds.
  - The live preview URL below is unchanged by local work and still serves the
    **rejected original P2 build**, not R4, not P2A and not the combined world.
  - **FULL WeAreHeadless integration:** Costa Atlas is a **native managed
    WeAreHeadless site with its included EmDash**; listing pages and the 3D
    world are delivered as **one website** through standard platform routing,
    assets and release lifecycle. A standalone Worker is prototype evidence
    only — never production and never a separate embedded app. No separate
    hosting and no scope change to remote permissions.
  - **Shared source credential and unsettled schema:** step 11 uses **one
    credential per source** in the credentials registry, tenant named per
    request and checked. The shared additive product schema lives in
    `site/seed/base.json` on `feat/collection-entry-delivery`; **the contract is
    NOT settled**. No per-site pipeline token, no assumption that the platform
    adopts the five legacy Atlas collections or `content-v2`, no direct
    `publish_emdash.py` republish, no legacy stored pair
    `2ec18d13a7ed`/`3f23e3a113e2`, no alternative API or bypass.
  - **Regional rollout (W5/P6) is not authorised.** Separate approval is still
    required for density/V2-character trade-offs, spend, paid generation,
    deployment/preview update, migration, product cutover, publish and domain
    switch.
- **Current local vs deployed state:** the live URL
  **https://costa-atlas-city-9f5a4a.weareheadless.workers.dev/** has been
  redeployed twice since R4 and still serves the **rejected original P2 build**;
  live proof remains
  `/home/admin/.cache/opencode-tmp/opencode/city-v4-p2-9f5a4a-live-proof/REPORT.md`
  (140/140 assets match the P2 staging build). Locally,
  `experiments/miniature/v4/city/runtime/` and `dist/` hold the completed P2
  foundation + P2A + combined P2B/P2C revision, synced byte-for-byte and **not
  deployed** (`dist/` 36 MB, 56 sector tiles). Evidence: P2A under
  `experiments/miniature/v4/city/evidence/p2-living-world/p2a/`, combined under
  `experiments/miniature/v4/city/evidence/p2-living-world/combined/`, foundation
  under `experiments/miniature/v4/city/evidence/p2-revision-1/`. The real Atlas
  front and its local read-path proof live under `front/src/designs/atlas/` and
  `docs/evidence/atlas-website-readiness/`; the local scratch projection of the
  286 listing slugs, stack notes and saved HTTP proofs are in
  `/home/admin/.cache/opencode-tmp/atlas-content-mirror/`. Record live state by
  URL, build/manifest hash and evidence path, never by transient Worker IDs.
- **Precise next action:** W1/W2 local implementation is landed and evidenced
  (`w1/README.md`, `w2/README.md`); the platform content-v2 engine is reported
  live (`119ce65caa87`) and the Atlas read layer is reconciled locally to the
  published contract (84 published-shape reader assertions; see
  `w1/CONTENT-V2-READER-COMPATIBILITY.md`). Before any managed-site claim:
  platform/ingestion settle the shared additive schema (current seed lacks
  listings/places/signals/datasets/fx) and the pending step 11 fields
  (dev_slug+revision, locale pairing, price observed date, normalized
  neighbourhood, location precision, availability/withdrawal state, media
  URL+hash); route-level per-site locale/hreflang and the platform workspace
  v1-only dev reader remain open. **Do not start W3/W4 or any deploy/upload** without
  the owner's word. Platform lead: accept/close the W1 reconciliation and
  implement **step 10b** (`/home/admin/headless-platform/docs/STAGED-ASSETS.md`)
  before step 11/managed Tulum staging; single-request packaging stays
  transitional only (61.74 MB estimate, dashboard buffering not safe to assume).
  Renderer metric/retry fixes were delivered as package `b199755fed0a` and
  rechecked 78/78 (no reload workaround); front owner: decide the EN precision
  phrase reconciliation and preserve established W1 tests. W3 local integration and software proof
  landed (see the W3 resume bullet and section below). The WeAreHeadless
  site-standard migration landed locally on 18 Dec 2026 (code-owned theme, menus
  and pages; collections-only CMS; `siteStandard: 1`; collection route manifest
  in `front/front-routes.json`) — see the W4 resume bullet and section, evidence
  in `w4/site-standard/README.md`. Home/Explore layout redesign landed locally on
  19 Dec 2026: the world fills the stage; compact 248px left rail (towns + city line), one 380px
  collapsible right panel holding the asking-price comparison, coverage and listings; no middle
  chart window or bottom band; 56% of 1440 unobstructed (82% collapsed) — evidence in
  `w4/home-layout/`. Level-3 listing experience landed locally on 19 Dec 2026: pin and panel select
  each other; the selected listing opens a detail view in the right panel / phone sheet (photos
  first from `cover`/`gallery`, honest no-photos state, price, facts, history, full-details link);
  its pin is anchored at its lat/lng and stays visible at City / Neighbourhood / Listing (views
  re-centre on it), with an orthogonal 1px leader line (`lib/leader-router.ts`, N-pin router,
  tested by `scripts/test-atlas-leader-router.mjs`) that runs into the lit panel border, and an
  edge indicator when off-screen. Photos read `cover`/`gallery` only, built from `meta.storageKey` via the
  kit's `resolveMedia` (an id-only image is skipped; none left = "No photos published yet"); the
  platform loaded test media for 8 listings on staging; extra facts (bathrooms, land, financing, unit
  types) show when non-null. Fixture binaries in `w4/test-media/` are not committed.
  Evidence in `w4/listing-level/`; proof `scripts/verify-atlas-w4-home.mjs`. Next local sequence step is **W4**
  real-device acceptance on a named phone/desktop, only on owner go-ahead. Work stays
  local/preview-only: no deploy, upload, commit, spend or remote change. State
  the plain-text question and stop if an owner decision is needed.
- **Listing pins were mirrored across the world origin (fixed locally 20 Dec 2026).**
  The generated world runtime wrote `z = +(lat − originLat) · m_lat`, but the package
  frame is `coordinateFrame.axes = { x: east, y: up, z: south }`, so every pin was
  drawn as far south as its true northing is north — an error of twice the northing,
  up to 15.7 km, and 7 Tulum listings (ekabtulum, icht, kachava-jungla, mayan-view,
  peregrina, sagrad-ha, vernal) sat in the sea. Fixed at the three sign sites
  (`front/scripts/atlas-world-v4/build.mjs:290/503/1086`) and in the verifier's
  expected-position math (`scripts/verify-atlas-w4-home.mjs:476`); package rebuilt to
  `18dc66ff3e45`. Proof: 131/131 placed listings back-project to their source
  coordinate (0.0 m mean/max), 0 in the sea, two listings outside the modelled region
  left at their source coordinates, 14 without coordinates still unplaced; before/after
  stills and the full table in `w4/pin-placement/`. Only a front publish is needed —
  no re-seed.
- **Combined Three world checkpoint facts (local software diagnostic only):**
  2,365 land vehicles on 547 closed lane circuits (1,612 cars / 147 colectivos /
  606 scooters; 0 continuity jumps over 354,750 0.1 s steps); 6 boats / 42 birds;
  10,156 street lights / 1,689 junctions; roof life 37 sectors / 2,045 cloth
  instances / 237 pools; 17 independent switches; context loss/restore
  (2,370 ms); 0 console/page/shader errors; matched city-rest cost desktop
  day/night 1,749,931/1,921,639 triangles at 169/173 draws (+207,760/+379,740
  tris, −3/+19 draws vs P2A); added module payload ≈151.9 KB gzip-9, `main.mjs`
  71.7 KB gzip-9. These are **not hardware performance numbers** and do not
  replace W4. Full detail:
  [combined REPORT.md](../experiments/miniature/v4/city/evidence/p2-living-world/combined/REPORT.md).
- **Repo/evidence paths:** plan `docs/ATLAS_V4.md`; readiness evidence
  [README.md](evidence/atlas-website-readiness/README.md) and
  [WEAREHEADLESS.md](evidence/atlas-website-readiness/WEAREHEADLESS.md); W1
  reconciliation [w1/README.md](evidence/atlas-website-readiness/w1/README.md)
  and interface
  [w1/FRONT_INTERFACE.md](evidence/atlas-website-readiness/w1/FRONT_INTERFACE.md);
  W2 evidence [w2/README.md](evidence/atlas-website-readiness/w2/README.md),
  `w2/ssr.json`, `w2/journey.json`, `w2/screenshots/`, plus scripts
  `scripts/verify-atlas-w2-ssr.mjs`, `scripts/verify-atlas-w2-journey.mjs`,
  `scripts/test-atlas-explore-model.mjs`, `scripts/test-atlas-content-v2-reader.mjs`,
  `scripts/fixtures/atlas-content-v2-published.mjs`; W1 content-v2 reader evidence
  [w1/CONTENT-V2-READER-COMPATIBILITY.md](evidence/atlas-website-readiness/w1/CONTENT-V2-READER-COMPATIBILITY.md);
  W4 site-standard evidence
  [w4/site-standard/README.md](evidence/atlas-website-readiness/w4/site-standard/README.md)
  (`ssr.json`, `journey.json`, browser verifier reports, grep/dev-CMS proof,
  packaging log); site-owned configuration `front/src/site/config.ts` and
  `front/src/site/pages/index.ts`; collection route manifest
  `front/front-routes.json` (validated in `front/astro.config.mjs`);
  Atlas
  front `front/src/designs/atlas/` (`lib/data.ts`, `lib/focus-metrics.ts`,
  `lib/focus-unfolded.ts`, `lib/model.ts`, `lib/copy.ts`, `lib/atlas-explore-model.ts`,
  `lib/explore-page.ts`, `lib/explore-client.ts`, `pages/`, `components/`,
  `client/world-v4/`); combined world package `front/public/_front/atlas-world-v4/6bb455d71901/`
  (137 files, 36,649,356 raw bytes; built by `front/scripts/atlas-world-v4/build.mjs`); combined runtime
  `experiments/miniature/v4/city/runtime/` and `dist/`; evidence
  [P2A REPORT.md](../experiments/miniature/v4/city/evidence/p2-living-world/p2a/REPORT.md),
  [combined REPORT.md](../experiments/miniature/v4/city/evidence/p2-living-world/combined/REPORT.md),
  [foundation REPORT.md](../experiments/miniature/v4/city/evidence/p2-revision-1/REPORT.md);
  frozen references `.../evidence/round4-snapshot/`, `.../evidence/p1-performance/`.
- **Owner gates and constraints:** zero spend; no deploy, publish, domain switch,
  migration, preview update or commit without the owner's explicit word; one
  shared source credential with tenant checked per request; no per-tenant config
  key, flag, env var, release step or rollout list; touch only task-scope files
  and never overwrite pre-existing dirty or frozen work; report acceptance
  checks and what they showed; unknown stays null/withheld, never guessed.
  Owner working constraint retained from the prior plan: orchestrate only and
  delegate implementation/evidence work to model
  `opencode-go/deepseek-v4.1-flash`; no speculative polish.
  Full-screen real-phone validation is required for W4 and does not block local
  work; advanced WebGPU/other experiments only after the working website and
  W4 exist.

## Current decision and next deliverable

- **Owner decision (19 Dec 2026): build on the 3D map — the front door is the
  world.** `/` and `/es` open on the published Tulum miniature, and the miniature
  is the way in: pick a town, then read the dashboard, the listings and a
  listing's data in the same panel. This supersedes the earlier "world on
  engagement only" lane for the modelled town; the still plate, then MapLibre,
  then the SSR catalogue remain the fallback order.
  - **What ships:** `Home.astro` renders the existing Explore surface
    (`ExploreDashboard` + the `explore-client` DOM contract) in place of the old
    living-coast hero, with a town picker above the city dashboard; the
    editorial market/pulse/towns/latest sections stay below the first screen.
    The picker names all four lead towns. Tulum enters in place (the miniature
    zooms to the city); the other three state **catalogue only** honestly and
    hand off to `/explore?city=<slug>`, where the catalogue, asking-price
    comparison and detail links are complete. `lib/world-coverage.ts` is the only
    list of modelled towns — nothing per-tenant, no slug hardcoded in the client.
  - **Mounting:** a modelled town auto-mounts on `/` and on `/explore`. The
    module import waits for idle (1600 ms timeout) so the still plate stays the
    LCP, then the bounded opening plays on every visit. Reduced motion still
    mounts and the renderer drops the shot; save-data keeps the still until the
    visitor asks; no WebGL keeps the plate, drops the automatic-open promise and
    leaves the catalogue complete. `/explore?city=<unmodelled>` never mounts a
    world it does not have.
  - **Same data and history as `/explore`:** the home surface seeds
    `buildExploreView` from `?city=`/`?neighbourhood=`/`?property=`, keeps one
    `h1` (the dashboard subject), and its filters/pagination/detail links point
    at `/explore`, so browse and Back/Forward keep working.
  - **Proof (19 Dec 2026, software Chromium/SwiftShader against a local dev
    server — not a device or GPU pass):** `scripts/verify-atlas-w4-home.mjs`
    (27 checks: mount, opening, picker, dashboard → listing → detail, EN/ES,
    1440×900 and 390×844, catalogue-only town, reduced motion, save-data,
    no WebGL); `verify-atlas-w3-http` **164/164**; `verify-atlas-w2-ssr`
    **61/61**; stills and report in
    `docs/evidence/atlas-website-readiness/w4/home/`. The W2/W3
    world suites (`verify-atlas-w2-journey`, `verify-atlas-w3-*`) still assert
    the superseded click-to-engage step and are retained as the record of that
    lane, not re-run as acceptance for this contract; their non-engagement
    checks (SSR, HTTP, SEO, prices) stay covered by the two suites above.

- **Owner decision (18 Dec 2026): W1 and W2 are next, documentation first.**
  W1/W2 produce the first working bilingual Tulum listing surface from the local
  reconstructed 286 data through the internal presentation adapter, with the
  combined Three world delivered as a progressive enhancement inside the same
  managed site. W1/W2 are not a licence to deploy, commit, spend or bypass the
  unsettled shared contract.
- **Next deliverable:** W1 reconciliation + adapter + same-site asset plan, then
  W2 working bilingual Tulum browse/filter/price coverage dashboard + selection,
  real detail, approximate/no-pin honesty, preserved camera/filters/history and
  SSR fallback. The next preview acceptance journey and current checks/blockers
  are specified below.
- **What is already evidenced locally (do not redo as a prerequisite):**
  R4 visual baseline; P1 small-embedded performance baseline; local P2
  foundation + P2A + combined living world 36/36 local software gates; existing
  Atlas SSR browse/detail/town/explore/map routes rendering over HTTP from a
  read-only local projection of the 286 listing slugs; two narrow front fixes
  (`formatAreaRange`, `locationPrecisionNote`) applied in the uncommitted tree;
  plates present outside the repo; map manifest check passes 18 files.
- **What is not delivered:** no production data connection (W6); no real
  full-screen phone/Safari or desktop acceptance (W4); W3 local pass is evidenced
  above but device acceptance remains W4; no integrated
  Three-world assets in the site lifecycle (W1); no managed staging, backup/
  restore rehearsal or launch (W7); no regional pipeline generation (W5).
- **No spend, paid generation, deployment, migration, product cutover or shared
  dispatcher change is authorised by this plan.** The noindex preview URL is a
  test preview, not a release channel, and currently serves the rejected
  original P2 build.

## What the visitor should experience — preserved product frame

From above, the reef, shore, jungle, streets and warm rooftops should make Tulum
recognisable before any label appears. The whole of Tulum is a visible 3D world at three
selection levels — **City (Tulum) → Neighbourhood (Aldea Zama) → Listing (Muwan)** and
back — with free pan/zoom from **32–3600 m altitude**, pitch **−82°…−12°** (actual
code clamp, i.e. maximum −12° to minimum −82°), and **no street-level detail or
downloads**. Closest listing rest pose is 50 m desktop / 68 m
phone. Use [Cinematic C](evidence/ai-map/candidate-C-cinematic.png) for composition,
colour and atmosphere, [Unfolded](art-direction/concepts/atlas-focus-unfolded.png) for
the interface and V2 for the miniature's botanical character. Neither reference image
is geography. Keep the sea and horizon sharp.

**Preserve the approved R4 look while the sequence runs:**

- Jungle and canopy density/character: all 610,759 retained real trees, 162,806 canopy
  masses, near V2 rich/mid pools, foliage cards and flowering accents, and the R4
  matched 3D canopy coverage (city 14.99%, neighbourhood 12.03%, listing 6.89%,
  oblique 13.40%, wide 3600 m 27.29%, closest 32 m 5.17%). Do not trade density or V2
  character for speed without stopping and presenting the trade-off.
- Artistic rooftop pools, palapas, mallas and shade structures are **generic artistic
  urban decoration seeded deterministically from building ids**, never verified
  property amenities and never listing data. Keep the [roof claim and display rules](../experiments/miniature/v4/roofs/HANDOFF.md):
  zero rooftop-amenity terms in listing facts, cards, compare rows, snapshot data, media
  alt text or tooltips; no prop/label/highlight attached to the listing ring/pin; no
  derivation from listing ids, selected area, camera pose, snapshot rows or tenant/site
  data; fictional showcase fixtures stay separate. Preserve `manifest.shared.roof.claim`.
- Listing precision remains unknown/approximate area only: frame the known area, label
  “Location precision unknown — not a rooftop point”, and never imply a verified roof.
- The standalone P02 Unfolded dashboard, EN/ES copy, snapshot values and geographic strip
  are the approved visual baseline; the real app's server data contract applies at P4.
- No scraped maps, generated geographic backdrops, invented listing details, runtime
  inference, new purchases or paid generation. Preserve licences and attribution.

**R4 baseline facts (local SwiftShader evidence):** 56 sector tiles, 30,445,506 B gzip
with embedded roof batches; 24,288 buildings; 12,465 roof instances / 585,185 tris /
37 sectors; 0 separate roof-batch requests; peak proof triangles 5,570,882 desktop /
4,792,141 phone; 0 console/page/request/HTTP errors; allowed paths only. **Historical
R4 live test-preview proof (at time of R4; not current live):** 81/81 assets and 56/56
tile hashes matched, manifest SHA-256
`5cb7690b60a7e3ed29c229377d2b9ad18be4316c891cb59886a3df1c5c0ac385`
matched local frozen dist, desktop 1280×800@1× and phone 390×844@2× completed the
three-level and ES journey. These remain historical standalone-preview evidence only.
**Current live state:** the same URL has been redeployed twice since R4 and now serves
the rejected original P2 build; its proof
(`/home/admin/.cache/opencode-tmp/opencode/city-v4-p2-9f5a4a-live-proof/REPORT.md`)
records 140/140 live assets matching the P2 staging build, not R4.

## Active delivery sequence — W1–W7 (W1/W2 next; documentation first)

This is the sole active backlog. The prior P1–P6 sequence is superseded and
retained below as contract detail and evidence, not as parallel work. Sequence
rules:

- **Documentation first:** this sequence, its owners/dependencies/gates and the
  readiness crosslinks are updated before W1/W2 implementation. W1 itself starts
  with a written reconciliation note.
- **Order:** W1 → W2 → W3 → W4; **W5** only after W4 acceptance and a separate
  explicit owner approval; **W6** in parallel from W1 once the agreed step 11
  ingestion API is available; **W7** after W4/W6 and the required remote
  approvals. W6 availability never blocks W1–W4 local work, and W1–W4 never
  bypass W6 for production.
- **No speculative polish:** fix failed gates only. Do not add motion, art,
  density changes, redesigns, extra routes or experiments that are not needed
  for the gates below. Advanced WebGPU/other experiments wait until the working
  website and W4 exist.
- **Owners:** **Atlas lead** = this repo's Atlas front/world work; **platform
  lead** = current WeAreHeadless platform checkout/conventions and native
  managed site; **ingestion lead** = `srv-content-platform` shared step 11
  ingestion API; **3D/integration owner** = combined world integration;
  **owner** = Costa Atlas business owner for approvals/acceptance.
- **No implementation, deploy, publish, commit, spend or remote change** is
  authorised by this document update.

| Step | Outcome | Owner (accountable) | Depends on | Gate |
| --- | --- | --- | --- | --- |
| **W1** | Native front conventions reconciled; internal presentation adapter (local reconstructed 286 now, bundled EmDash later); unified same-site lifecycle/assets for combined Three world | Atlas lead + platform lead | Current platform checkout conventions; local reconstructed 286; no contract settlement needed | Written reconciliation accepted by platform lead; adapter and asset/lifecycle tests local |
| **W2** | Working bilingual Tulum browse/filter/price coverage dashboard + selection, real detail, approximate/no-pin, preserved camera/filters/history, SSR fallback | Atlas lead (+ combined-world integration owner) | W1 | Next preview acceptance journey local, desktop + 390 px, EN/ES, JS on/off |
| **W3** | Bounded opening/interruption, responsive, SEO/404s, controlled enquiry test only, recovery | Atlas lead (+ platform lead for shared catch-all/404) | W2 | Real-time opening films, 404 statuses, controlled enquiry test, recovery runs |
| **W4** | Integrated Tulum acceptance on real full-screen phone (iOS Safari) + desktop | Atlas lead + owner acceptance | W1–W3 integrated build; named physical device | Full journey on real devices; 36/36 software gates are only the starting diagnostic |
| **W5** | Regional pipeline preparation only | Atlas lead (prep) + owner (separate approval) | W4 acceptance + separate explicit approval | Preparation reviewed; **no generation or rollout** until approved |
| **W6** | Production data connection in parallel when agreed step 11 available | Ingestion lead + platform lead; Atlas lead for adapter cutover | Agreed step 11 API + settled shared contract; parallel to W1–W4 | Disposable-site contract/ingestion tests; adapter switch without UI regression |
| **W7** | Managed site recovery, staging, launch gates | Platform lead + Atlas lead + owner approvals | W4, W6, backup/restore capability, remote approvals | Disposable-site verification, restore/rollback rehearsal, owner launch gates |

### W1 · Native front conventions, internal presentation adapter, same-site assets for the combined Three world

**Status (18 Dec 2026):** local implementation and written reconciliation landed
uncommitted — see [w1/README.md](evidence/atlas-website-readiness/w1/README.md).
**Platform update:** live engine `119ce65caa87` now serves `content-v2` per
`/home/admin/headless-platform/docs/CONTENT-V2.md` (local checkout `d716940`);
the earlier "contract opt-in pending" note is superseded for the engine. A
baseline reconciliation
([w1/CONTENT-V2-RECONCILIATION.md](evidence/atlas-website-readiness/w1/CONTENT-V2-RECONCILIATION.md))
identified the old-draft kit/data/dev-shape gaps; those front-side read gaps are
now fixed locally against published v2 shapes (released-platform-kit alignment,
envelope slug vs ULID, translationGroup pairing, cursor/hasMore pagination,
translations-based detail fallback, dataset slug resolution, projection-only
dev normalization; published-v2 fixture **84 assertions**, SSR 61/61, journey
78/78). Remaining gaps are platform/schema/route-level: shared seed lacks
listings/places/signals/datasets/fx; real engine/D1 not exercised; platform
workspace dev reader v1-only; static EN/ES routes/hreflang; step 11 fields
pending. See [w1/CONTENT-V2-READER-COMPATIBILITY.md](evidence/atlas-website-readiness/w1/CONTENT-V2-READER-COMPATIBILITY.md).
Platform lead acceptance and confirmed step 10b (`/home/admin/headless-platform/docs/STAGED-ASSETS.md`;
gateway pre-stage to site R2 + grant-bound asset manifest, before step 11) remain
open; single-request Tulum packaging is transitional only (61.74 MB estimated
request; not uploaded). No deploy/commit/spend; docs-only this pass.

**Owner:** Atlas lead (accountable), platform lead (co-signs conventions and
lifecycle). **Depends on:** current platform checkout and the local reconstructed
286 projection; **not** on contract settlement or the remote source. **Does not
authorise:** deploy, new API/contract, per-site credential, separate hosting or
Worker.

**Work (actionable):**

1. **Write the convention reconciliation with the platform lead.** Compare the
   Atlas fork against current native WeAreHeadless front conventions and record
   one decision per gap: front `contentContract` declaration and emitted
   `content-contract.txt`; `front-routes.json` + sitemap/robots/favicon; current
   `compose/` route set (forms/booking/middleware) without dropping Atlas
   routes; `en`/`es` i18n declaration; `_front/` release artifact and static
   world paths (`atlas-world`, `atlas-first-light`, `atlas-materials`); current
   shared shell bindings/routes for `/atlas-map/<set-hash>/`,
   `/atlas-plates/<hash>/` and site-scoped POI. Generic Atlas design changes go
   through the shared platform template; no tenant config key, flag, env var,
   release step or rollout list. The historical stored pair
   `2ec18d13a7ed`/`3f23e3a113e2` is not a workaround.
2. **Define the internal presentation adapter inside the Atlas front.** One
   server-side, read-only, versioned presentation model used by the Atlas pages
   and dashboard: locale merge (ES wins, EN fallback, nothing invented for
   missing ES), published price states/FX, size range, coordinates/pin-or-none,
   neighbourhood exact values, POI/marine when present, source/freshness dates.
   Feed it **now** from the local reconstructed 286 projection
   (`mirror.json`: 286 EN + 286 ES listings, 14 EN places/0 ES places, 272+272
   signals, 2 frozen FX rows, 0 POI, 0 marine; not a live source), and **later**
   from the bundled EmDash under the settled shared contract (W6). The adapter
   is not a public API, credential, contract decision, publisher or bypass; it
   has no per-site token and preserves null/unknown rather than inventing
   values. Record the swap point and adapter tests; ensure pages/components depend
   only on the adapter rather than directly on `emdash/content-v2` + five legacy
   collection reads (the adapter may wrap existing read plumbing internally
   until the bundled EmDash swap).
3. **Settle the unified same-site lifecycle and assets for the combined Three
   world.** One native managed site carries listing pages and the 3D world:
   decide and document with the platform lead whether the combined world bundle
   (`experiments/miniature/v4/city/dist/`, 36 MB, 56 sector tiles, plus its
   modules and pinned Three.js) ships in the site's own front artifact or a
   shared content-addressed route served by the site's own Worker — either way
   through the standard release lifecycle, lazily loaded as progressive
   enhancement, never a standalone Worker, separate preview host, embedded app
   or per-tenant duplicate build. Record ownership/budget/cache/range/404 rules
   for: front `_front/` static world files; shared immutable map/plate sets
   (`wh-atlas-map` set `857163f0c0d1`, 18 files; `wh-atlas-plates` set
   `f0a06e909cee`, 1,536 image files, 38.72 MB, 301 index entries; plates remain
   outside the repo); site-scoped POI (absent today, honest 404); and the world
   bundle. Use existing shared buckets; no new per-site bucket/binding/flag.
   Local file/hash inventory and budget now; live serving verified at W7.
4. **Record the reconciliation and open gaps** in a new W1 note under
   `docs/evidence/atlas-website-readiness/w1/` (planned) and update
   [README.md](evidence/atlas-website-readiness/README.md) /
   [WEAREHEADLESS.md](evidence/atlas-website-readiness/WEAREHEADLESS.md) status.

**Acceptance gates:**

- Platform lead accepts the written convention/asset/lifecycle reconciliation;
  every unresolved platform gap has a named owner and blocking step.
- Adapter contract tests pass for both locales, all published price states,
  missing size/coordinates, stale FX (source currency, converted medians
  suppressed), exact neighbourhood strings, null values, revision drop of stale
  reads, and independence from tile/world readiness.
- No per-site credential, API, env var, flag, release step or separate host is
  introduced; no contract is declared settled; no deploy/commit.
- Local front builds against current platform conventions; asset inventory
  matches file hashes and recorded byte budget; world assets have a named
  same-site route in the plan.

### W2 · Working bilingual Tulum browse/filter, price coverage dashboard, selection, real detail, approximate/no-pin, SSR fallback

**Status (18 Dec 2026):** local implementation landed uncommitted with evidence
in [w2/README.md](evidence/atlas-website-readiness/w2/README.md): SSR checks
61/61, Chromium-headless/SwiftShader software journey 78/78 on package
`b199755fed0a` (renderer tile-metric + native in-place retry recheck; model tests
481 assertions), front build passes. **These local checks ran against Atlas's old
draft dev shim/local projection, not the published content-v2 API** (see
[w1/CONTENT-V2-RECONCILIATION.md](evidence/atlas-website-readiness/w1/CONTENT-V2-RECONCILIATION.md)):
live engine `119ce65caa87` now serves v2, but Atlas's v1-hardcoded kit, old
kit/content-v2 types, ULID list-slug bug, entry fallback/translations mismatch,
hardcoded en/es locales/hreflang, v1-only platform dev reader and old-shim dev
reader mean W2 is not yet v2-compatible evidence; shared seed collections and
step 11 fields, shared schema, real engine and route-level locale/hreflang are
also pending. Real phone/iOS Safari/GPU acceptance is still W4; platform step
10b remains open; nothing deployed, uploaded, committed or spent.

**Owner:** Atlas lead; combined-world integration owner for world/dashboard
selection; platform lead for route/assets. **Depends on:** W1 adapter and
conventions. **Goal:** the shortest usable listing website — a visitor can
browse, filter, read price coverage, select a Tulum listing in the dashboard,
open its real detail page, and use the same experience without JavaScript or
WebGL.

**Work (actionable):**

- Bind the approved Unfolded dashboard to the W1 presentation model and the
  real Tulum catalogue (not the standalone P02 `snapshot.json`), with the
  combined Three world auto-mounted on a modelled town by the world-first front
  door (`/`, 19 Dec 2026), with the still plate → MapLibre → SSR catalogue as the
  fallback order.
- Keep/complete the bilingual Tulum routes and states: town, listings, listing
  detail, explore/map and the combined dashboard. Filters: town, exact
  neighbourhood, type, price state, bedrooms, sort; query/form GET links work
  without JavaScript; invalid values are dropped, never guessed.
- Price coverage dashboard per scope (city/neighbourhood/listing): complete
  deduplicated published population, priced/total, withheld reasons
  (expired/withdrawn, never priced, missing), exclusions, published starting
  asks with `From`/`Desde` only when `priceFrom !== priceTo`, one FX snapshot
  with date, 48 h FX rule, EN/ES labels, “listings/listados” not units, no
  missing price as zero, no median of medians, no mixed currency/period.
  Reuse `front/src/designs/atlas/lib/focus-metrics.ts` and
  `focus-unfolded.ts`; listing data stays independent of tile readiness.
- Selection across world/dashboard/detail: one camera/scene/render cycle (no
  competing renderer), selection tied to real listing id/slug; camera, filters,
  selection and Back/Forward history are preserved across selection and
  return; reload/shared URL restore the same scope; day/night state (if shown)
  survives selection/history. Real detail link goes to
  `/listings/[slug]` (and `/es/listings/[slug]`).
- Real detail page from the adapter: published price state and date/source,
  area range/single bound or omitted, approximate/no-pin rules, description,
  plate fallback; no map/Three request on detail.
- SSR fallback: without JavaScript every browse/filter/dashboard scope,
  selection fallback, price coverage and real detail link is server-rendered
  HTML; without WebGL/failed world the page stays usable, offers retry/fallback
  and keeps route/data/selection; never a blank screen.

**Acceptance gates (run the Next preview acceptance journey below):**

- EN and ES at desktop 1280×800 and phone 390×844: one H1, correct `lang`, no
  horizontal overflow, correct units (`?units=usd|mxn`, `atlas_units` cookie),
  route/title/description parity, zero console/page errors.
- Filters and pagination are exact, bounded and SSR-usable; counts reflect the
  live adapter data remeasured at test time.
- Price coverage dashboard passes every rule above; expired/withdrawn prices
  are withheld, never shown as current; stale FX is honest.
- Selection ↔ detail ↔ history works both directions; camera/filters/history
  preserved; direct links and invalid values behave honestly.
- Approximate/no-pin: `Location precision unknown — not a rooftop point` /
  `Precisión de ubicación desconocida · sin techo verificado` on default
  surfaces (`data-location-precision="unknown"`); no coordinates shows
  `No coordinates: listed without a pin` / `Sin coordenadas: aparece sin pin`
  and no pin marker; no verified rooftop, synthetic location or invented
  neighbourhood.
- SSR/no-JS and WebGL-failure fallback pass; no map/Three request on listing
  detail; missing media/plate does not break copy, facts or price.
- Evidence recorded under `docs/evidence/atlas-website-readiness/w2/` (planned):
  saved EN/ES HTML, screenshots/recordings both viewports, route matrix,
  remeasured counts, console log, WebGL-off/no-JS proof. Local only.

### W3 · Opening/interruption, responsive, SEO/404s, controlled enquiry test only, recovery

**Status (18 Dec 2026): local implementation landed, uncommitted; software Chromium/Node proof
passes; W4 real-device acceptance next.** Evidence under
`docs/evidence/atlas-website-readiness/w3/`: opening 74/74 live run (films + telemetry,
[opening/PAGE_OWNER_PROOF.md](evidence/atlas-website-readiness/w3/opening/PAGE_OWNER_PROOF.md)),
responsive 406/406, history 40/40, recovery 27/27 live (+ renderer Node 62), enquiry 109/109
no-send, HTTP 164/164 (SEO/404s/sitemap/locales), W2 SSR 61/61, W2 journey 78/78 software,
renderer opening Node 203, locale kit sync from platform `4ce634c`
([locales/KIT_SYNC.md](evidence/atlas-website-readiness/w3/locales/KIT_SYNC.md)) with locale
tests 55. Remaining gaps are recorded in each strand README: SwiftShader is software only (not
W4 phone/iOS/GPU); managed-site engine/D1/schema/step 11+10b still pending; withdrawn rows stay
honest without 410 until the availability contract; launch/indexable state not HTTP-verified
without a dev restart; Atlas prose only EN/ES.

**Redirect-once correction (18 Dec 2026):** selecting a listing early in the opening fired a
second `opening-redirect`, resetting the flight clock and jumping the camera (staging
`desktop-early`/`phone-390-early`; `elapsedS 1.411 → 1.165`, ~2555-unit pose step). Two causes
were fixed together: the client requested the framed selection twice (the queued click update
plus `mountWorld`'s post-boot framed update), and the controller's `redirect()` was not
idempotent and restarted the shot from zero. The client now issues one framed request per
selection; the controller keeps `startedAt`, anchors the remaining path at the current elapsed
instant (`pathOffsetS`), sets `durationS = elapsed + path.durationS`, and ignores a duplicate
redirect to the same target/pose while already redirecting. The live W3 run now shows one
`opening-redirect` and `elapsedRegressions: 0` on all four early/late cases; package
`6bb455d71901`, Node opening 203 / recovery 62, SSR 61/61, HTTP 164/164.

**Owner:** Atlas lead; platform lead for shared catch-all/404 status and SEO
routes; owner for any real enquiry destination. **Depends on:** W2 usable
surface; `ATLAS_FLIGHT_DIRECTION.md` opening contract.

**Acceptance gates:**

- **Opening/interruption:** bounded opening on every normal visit including warm
  loads, overlapping assembly/download, no timer padding; content, controls and
  selection usable immediately; input settles/redirects from current pose and
  suppresses construction animation; reduced motion gets the settled
  composition with no automatic travel/sway; hidden tab renders zero frames;
  network stall holds a coherent broader view with retry and never flies into
  missing scenery, blanks or replays the reveal; one unbroken ground-led shot
  with a finite end. Record the **complete real-time shot** on desktop and
  390 px from navigation (not endpoint assertions), including interruption and
  early/late destination changes; preview/SSR remains usable before/without the
  world.
- **Responsive:** desktop and phone layouts (390 px, and narrow/short heights)
  have no horizontal overflow, clipped controls or camera-moving dashboard
  gestures; phone sheet expands/collapses accessibly; keyboard/touch/focus order
  works; safe-area and reduced-motion states hold.
- **SEO/404s:** localized title/description/canonical/alternates, sitemap,
  robots, favicon and JSON-LD with no fabricated offers; preview stays noindex
  until launch. Unknown listing/town must return a real **HTTP 404** with the
  localized NotFound page; `/404` and `/es/404` stay 404. **Known current
  blocker:** the Astro 7 streaming catch-all returns HTTP 200 with NotFound
  markup for unknown dynamic slugs; fix belongs in the shared catch-all/router
  with the platform lead, not by faking status in the design page. Withdrawn
  rows return 410 or redirect only when the settled contract supplies an
  availability/withdrawal state (not yet). `/explore?city=not-real` is handled
  honestly, not as a fake place.
- **Controlled enquiry test only:** the brochure/enquiry form stays no-send by
  default until configured. Test only against a controlled test destination/
  inbox with an explicit test marker and allowlist; verify success, failure,
  duplicate/rate-limit, retry/recovery, accessibility and that no real lead,
  customer data, third-party account or spend is involved. No production lead
  routing; that is a separate approval.
- **Recovery:** WebGL context loss restores from manifest/fallback; failed
  individual assets retry within a limit and retain the last coherent view;
  stale responses dropped by revision; missing optional asset disables only
  its upgrade; JS failure keeps SSR browse/detail; locale/units/history survive
  recovery; no leaked renderer, loop or listener after leaving/returning.

Evidence under `docs/evidence/atlas-website-readiness/w3/` (planned): real-time
desktop/phone films, 404 HTTP status table, SEO head/sitemap checks, controlled
enquiry transcript (no real addresses), recovery/context-loss runs.

### W4 · Integrated Tulum acceptance — real full-screen phone (iOS Safari) + desktop

**Owner:** Atlas lead + owner acceptance. **Depends on:** W1–W3 integrated
local build; named physical mid-range phone and desktop browser. **Not satisfied
by:** local Chromium/SwiftShader captures, the 36/36 combined software gates, or
the P1 small-embedded test.

**Acceptance gates:**

- Run the full integrated Tulum journey in EN and ES on a **real full-screen
  named phone in iOS Safari** and on desktop: Tulum browse → filter → price
  coverage dashboard → world selection → real detail → back/reverse; camera,
  filters, selection and history preserved; approximate/no-pin wording correct;
  SSR/no-JS fallback; reduced motion and hidden tab.
- Record device/OS/browser/GPU/effective DPR/connection/cache state/battery and
  thermal conditions; cold + warm starts (5 each), throttled/interrupted
  network, failure/context-loss recovery. Report first painted scene,
  recognisable geography, first usable input separately; frame-time median/p95,
  longest freeze, dropped frames and an unabridged film. Preserve P1 accepted
  baseline scope and record full-screen performance separately; mark anything
  not actually run **UNVERIFIED**.
- Cost: transferred bytes before interaction and full route, decode/upload
  time, draws, triangles, textures/memory, peak residency; matched deltas
  against P1/P2A; verify density/roof/canopy parity and no day/night leak.
- Fix failed gates only; no speculative polish. Owner accepts integrated
  Tulum as the first Riviera Maya standard; acceptance does not itself
  authorise deployment or regional expansion.
- Evidence under `docs/evidence/atlas-website-readiness/w4/` (planned) with raw
  metrics, film/stills, verdicts and explicitly UNVERIFIED items.

#### W4 · World-first front door — landed locally 19 Dec 2026

Runs on the local `/` and `/es` routes; like everything in this section it is
software Chromium/SwiftShader proof and does not satisfy the device acceptance
above.

- **Contract:** `/` opens on the Tulum miniature inside the existing light home
  shell — town picker, city dashboard, listings and a listing's detail in one
  surface — with the editorial sections below it. Mounting rules, the fallback
  order and the catalogue-only towns are under "Current decision and next
  deliverable".
- **Proof:** `scripts/verify-atlas-w4-home.mjs` — **27/27** at 1440×900 and
  390×844 in EN and ES: mount without a press, `starting → running → done`
  opening, the picker (Tulum in place, three catalogue-only links), dashboard →
  listing → detail page, a catalogue-only town that never mounts, reduced
  motion, save-data and no WebGL. `verify-atlas-w3-http` **164/164** and
  `verify-atlas-w2-ssr` **61/61** are unchanged by the move.
- **Stills and raw report:** `docs/evidence/atlas-website-readiness/w4/home/`.
- **Superseded assertions:** `verify-atlas-w2-journey` and `verify-atlas-w3-*`
  were written for the click-to-engage lane and assert "no world runtime before
  engagement"; they fail at `[data-world-activate]`, which is hidden and
  disabled once the world auto-mounts. They stay as the record of that lane and
  are not re-run as acceptance for this contract; their non-engagement checks
  (SSR, HTTP, SEO, prices) remain covered by the two suites above.

#### W4 · WeAreHeadless site standard conformance — landed locally 18 Dec 2026

Runs ahead of the device acceptance above and does not replace it. Costa Atlas
now follows `/home/admin/headless-platform/docs/SITE-STANDARD.md` (the standard
the owner pointed at), using branch `feat/collection-entry-delivery` of the
platform as the template for `front/src/site/`, the kit locale helpers, the
layouts and the code-page machinery.

- **What moved into code.** `front/src/site/config.ts` owns the theme
  (`design: "atlas"`, `motion: "calm"`), the global CSS/head/body code (empty, as
  shipped) and the four menus (primary Index plus the three footer columns) with
  the labels and links Atlas already displayed. `front/src/site/pages/` owns the
  site's generic code pages; it is empty because every public Atlas page is
  already drawn by `front/src/designs/atlas/pages/` and adding `/contact` or
  `/pricing` would create public routes that do not exist. Site settings
  (site title, locales) stay in the CMS, as in the template.
- **What the front stopped reading.** No `getEmDashEntry("pages" | "theme" |
  "code")`, no menu read and no design-pack glob remain in `front/src` outside
  the released kit; the remaining `getEmDashEntry` calls are the collection
  detail routes (`listings`, `posts`, `products`). The catch-all route resolves
  design route → code page → true 404, never a CMS lookup.
- **Declarations.** `front/package.json` adds `siteStandard: 1`
  (`contentContract: "content-v2"` unchanged). The build writes
  `dist/content-contract.txt` and `dist/site-standard.txt` and deletes the
  latter when the key is absent, matching the platform's `front-artifact`
  reader.
- **Collection route manifest (new platform contract, engine `c5de73358430`).**
  `front/front-routes.json` declares the reserved `collections` object:
  `listings` → `/listings/{slug}` and `places` → `/towns/{slug}` for `en` and
  `es`; the 14 existing bilingual routes are untouched. Patterns are
  **unprefixed** (`/listings/{slug}`, not `/es/listings/{slug}`): the engine
  localizes from the site locales and derives alternates from translation
  groups. `front/astro.config.mjs` validates the object (known-safe shape:
  collection names, locale keys lowercased, site-relative `{slug}` pattern) and
  **refuses a pattern whose first segment is a locale** with
  `starts with a locale prefix: "..." (write it unprefixed, e.g.
  /listings/{slug})`; the build log reports `(14 routes, 2 collections)`. The
  engine's own parser (`site/src/lib/front-routes.ts` at platform `4ae2664`)
  accepts the emitted manifest and resolves `en`/`es` for both collections.
- **Unchanged:** Explore, listings, listing/town detail, map, method, pulse,
  true 404s, SEO/hreflang/noindex, enquiry (still no-send) and the world/plate
  packages (`6bb455d71901`, `f0a06e909cee`). `<base>`, `lang`, alternates, the
  theme switcher and the content-driven blog/product routes keep working.

**Proof.** SSR **61/61**, W3 HTTP **164/164**, W2 journey **78/78**, browser
verifiers history **40/40**, responsive **406/406**, opening **74/74**, recovery
**27/27** and enquiry **109/109** (0 external attempts), Node tests
**84/481/203/62**, grep proving no CMS page/theme/code/menu/pack read, a
front-only scratch-clone build (twice, exit 0; declarations and 2 collections
emitted), the platform `pack-front.mjs --no-source` gate run against the built
front in a platform scratch clone (**`front 69b8eaaacde8`, 34 modules, 1769
assets**, contract `content-v2` read from the build), and a whole-front JSON
body estimate of **112,717,488 B** (assets 83,842,584 B raw → 111,790,112 B
base64; modules 693,995 B gz → 925,328 B; +2 KB envelope). Detail and raw logs:
[w4/site-standard/README.md](evidence/atlas-website-readiness/w4/site-standard/README.md).

**Gaps (explicitly not claimed).** Real full-screen phone (iOS Safari) and
desktop acceptance is still the open W4 gate. No managed-site engine/D1 run:
the proof is the dev shim over the local projection plus the published-shape
fixture. Upstream `SITE_STANDARD_REQUIRED` is still `false`, so the platform
records the declaration without enforcing it yet. Step 10b/11 remain pending.
The release-size estimate is still dominated by the same-site world (36.6 MB)
and plate (38.7 MB) packages, not by this migration, which is source-only.

### W5 · Regional pipeline preparation only — generation/rollout separately approved

**Status (18 Dec 2026, design only; proposal pending architecture review).**
The scalable Riviera architecture is designed in this section now. Nothing here is
built, uploaded, generated, deployed or approved for execution. **Not authorised:**
region/town generation or bake, paid generation, spend, tenant rollout, remote
staging/upload, deployment, or a per-tenant special case. **Execution gates are
unchanged:** W4 real-device acceptance plus a separate explicit owner approval
covering scope, evidence, assets, cost and rollout. This section designs the
pipeline now; it does not run it.

The architecture is generic for every tenant and site: a town/region is a dataset
parameter inside manifests, never a tenant or code fork. Costa Atlas stays **one
native managed WeAreHeadless site** with its included EmDash; listing pages and
the world are one website through standard routing, assets and release lifecycle,
with no standalone Worker or embedded app in production.

#### Earlier prerequisite — platform step 10b, before step 11 and first managed Tulum staging

- **Requested now, not deferred to W5 execution.** The generic front-release
  feature **staged asset delivery** is draft step **10b** in
  `platform:docs/ARCHITECTURE.md`, before step **11** (W6) and before the first
  managed Tulum staging. It is an earlier W1/W4-path prerequisite for putting the
  full V4 world on a managed site; local W1/W2 work is unaffected and does not
  wait on it. W5 generation/rollout still requires W4 plus separate approval.
- **Draft reference:** `platform:docs/STAGED-ASSETS.md` at commit `c594dcd`
  (status: draft, **nothing built**; architecture lead confirmed this sequencing).
  The draft is generic, the same for every platform site, with no tenant flag.
- **Why the current path is not enough:** a front release is today one JSON body
  with base64 assets that the dashboard Worker buffers whole
  (`platform:packages/sites/src/front-artifact.ts:178-190,501-509`;
  `platform:apps/web/src/lib/site-front.ts:64-75,78-127`), committed under a
  single-use owner grant of at most 10 minutes
  (`platform:apps/web/src/lib/site-front.ts:236-241,252-287`). The current
  Tulum set is ~61.74 MB as that encoded request and needs 45.13 MB of unique
  static bytes, of which 36.63 MB is the raw V4 world. The dashboard Worker has
  a 128 MB isolate and a request-body limit; **being below a request ceiling
  does not establish safe 128 MB isolate buffering**, and a 10-minute grant
  cannot cover a slow upload.
- **What is inspected and reused:** the existing tenant-gateway-only route
  (`platform:apps/web/src/app/api/internal/site-front/route.ts:1-14,35-65`), the
  owner-granted store/install path (`platform:apps/web/src/lib/site-front.ts`;
  `platform:packages/sites/src/install.ts:28-46,58-100`), and the existing
  content-addressed front assets/loader (`front-artifact.ts:128-139,501-507`;
  `atlas:front/src/designs/atlas/client/world-v4/index.ts`;
  `atlas:front/scripts/atlas-world-v4/build.mjs`;
  `atlas:front/scripts/atlas-world-v4/astro-integration.mjs`). The proposal
  extends the same release lifecycle; it does not add a second hosting path or
  Cloudflare credentials in the tenant container.

#### Quantities to design against (local estimates, not regional or visitor measurements)

| Quantity | Size | What it is / caveat |
| --- | --- | --- |
| Current whole-front single request | **61.74 MB** (61,737,419 B estimated JSON body incl 2 KB envelope) | Already encoded JSON (base64 assets + base64 gzip modules), not raw bytes and **not** a visitor download. Below 100 MB does not make whole-body buffering in a 128 MB isolate safe. |
| V4 share of that encoded request | **48.86 MB** (48,855,531 B) | Base64 contribution of the V4 package to the 61.74 MB estimate; not a separate additive total. |
| Unique static bytes in the whole front | **45.13 MB** (45,129,076 B) | 228 unique hashes across 231 front assets (45,511,892 asset bytes before dedupe), including non-V4 assets. Upload bytes are not equal to visitor bytes. |
| Raw V4 package | **36.63 MB** (36,634,634 B incl root `manifest.json`; 36,605,951 B across 137 payload files) | The generated Tulum V4 package before base64; the heavy part that should not travel in the small front. |
| V4 sector tiles | **30.45 MB** (30,445,506 B, 56 `.bin.gz` tiles) | A subset of the 36.63 MB, not an additional amount. |
| Riviera region | **not measured** | No regional world bake exists; byte/cost/visitor estimates require an approved disposable build, not extrapolation presented as fact. |

These are upload/build figures, not a visitor budget. No visitor transfer size has
been measured for the combined world; the intended visitor path is the small
front plus only the root descriptor and selected destination/cell/LOD chunks, not
the 61.74 MB request and not the whole region.

#### Proposed architecture — pending architecture review, not built

**1. One native site, a small front, and immutable large asset sets.**

- **Small front (`/_front/`, existing front release):** runtime code, styles,
  SSR/no-JS fallback, entry points and a **pinned root descriptor**. It stays in
  the standard front artifact and is committed under the existing single-use
  owner grant. Proposed control-body budget: **≤ 8 MiB** for the front release
  JSON excluding already-staged blobs (pending review); manifest itself ≤ 2 MB.
  Front files keep the legacy `front-asset-v1` identity.
- **Heavy immutable sets (site's isolated R2, `assets/<blake3-raw>`):** V4
  geometry/containers, sector tiles, textures, and **town-specific route/light
  data** are data blobs in the site's own R2 bucket, never executable assets in
  the front bundle. The draft's manifest entry is
  `{path, blake3, size, contentType, contentEncoding?, sourceBlake3?}`; blob
  identity is the named scheme `{"id":"<64 hex>","scheme":"blake3-raw"}` (the
  short form is `{path, blake3, size, type, encoding}` with the same meaning).
  `size` is the stored byte length; `sourceBlake3` optionally traces the
  decoded file when `contentEncoding` is declared. The same bytes reused by a
  later release are not uploaded again; changed bytes are new blobs.
- **No arbitrary executable assets:** the asset-set MIME allowlist admits
  declarative data, geometry, images and encoded data only. JavaScript, HTML,
  CSS, SVG and WASM are refused in sets; reviewed runtime code lives only in
  the small front. Paths are normalised, relative, unique, without `..`; data
  is fetched as data, never evaluated, and served `nosniff`.

**2. Deterministic descriptor hierarchy, not a flat tile dump.**

- **Root → destination → cell/LOD → blob.** The small front pins the root
  descriptor (schema/version, coordinate frame, destination IDs, each child
  digest). The root points to destination manifests (for example one town),
  destinations to cells and LOD levels, and cells/LODs to blob IDs, byte ranges
  and shared-boundary references. A client reads the root and one destination
  path, not a region-wide index.
- **Canonical and deterministic:** canonical JSON ordering, stable IDs derived
  from inputs/parameters (no wall-clock timestamps, random IDs or iteration-order
  dependence), and a digest chain from root through children. Rebuilding with
  identical pinned inputs must yield identical manifests/blob IDs; changing one
  cell or town changes only its affected blobs/manifests and the descriptor
  chain above them.
- **Shared boundaries:** adjacent cells reference one canonical boundary blob
  (one owner, one `blake3-raw` digest) instead of duplicating seam geometry;
  boundary stitching is tested for matching vertices/edges and no gaps or
  overlaps. Town routes and lights live in immutable blobs referenced by that
  town's destination/cell manifests, not in town-specific code.
- **Version and integrity:** schema version, root/set/cell versions and all
  content IDs are explicit; every descriptor names its children's digest and
  size. Client checks the pinned root, then each fetched manifest/blob against
  that chain (or at least the fetched chunk/range) and discards mismatches;
  server preflight checks completeness before any activation.

**3. Two hash identities, named and never mixed.**

- **`front-asset-v1` (32 hex):** existing platform front files, as implemented
  by `assetDigest` (`front-artifact.ts:128-139`, mirrored by
  `build-store.mjs` `readAssets`): BLAKE3 over **`base64(bytes) + extension`**,
  first 32 hex. The front version remains the 12-hex SHA-256 fingerprint over
  module sources and path/hash entries. It stays valid for small-front files;
  it is not the staged blob id.
- **`blake3-raw` (64 hex):** BLAKE3 over the **raw stored bytes as served**, full
  64 hex. For precompressed `.br`/`.gz` served with `Content-Encoding`, it is
  the hash of the **encoded** bytes; `sourceBlake3` may record the decoded
  hash. Site R2 key is `assets/<blake3-raw>`.
- **Never compare, alias or derive one scheme from the other without the
  bytes.** Moving a file from `/_front/` into an asset set is a migration:
  re-stream/rehash raw bytes to `blake3-raw`, write the new manifest/release,
  and leave old `front-asset-v1` names valid only for old fronts. Manifest
  entries carry their scheme; mixing schemes in one entry or using a
  `front-asset-v1` id as a blob id is refused.
- **Negative verifier tests are required:** the same file under both schemes
  has different IDs and each passes only its own verifier; a reused
  `front-asset-v1` id as blob id is refused; truncated 32-hex/partial IDs are
  refused for `blake3-raw` (and 64-hex for front ids); unknown/mixed/empty
  schemes are refused. These are acceptance tests for 10b implementation, not
  evidence that it is built.

**4. Staged upload, bounded preflight, owner commit, standard activation.**

1. **Pre-stage (no owner grant):** the tenant container, holding **no
   Cloudflare credential**, writes only through the existing tenant gateway
   context (authenticated tenant+site+commit, gateway write scope). Small
   blobs **≤ 16 MB** use one streamed `PUT` to the draft's
   `/api/internal/site-assets/{siteId}/{blake3}`; the platform hashes while
   streaming directly to the site's R2 and rejects a mismatch. Blobs **> 16 MB**
   use R2 multipart in **16–32 MB parts**, each part streamed and
   length-checked, with resume and whole-object hash verified on completion; an
   upload unstaged after **24 h** is aborted. `HEAD`/metadata says "already
   present", so unchanged blobs are skipped; only changed blobs are uploaded.
   Pre-grant staging is **private and invisible**, including its paths; it is
   never routed as public media.
2. **Bounded preflight (all-or-nothing):** the draft limits the release manifest
   to **≤ 2 MB** and initially **≤ 20,000 entries**, normalises paths, refuses
   `..`/duplicates and non-allowlisted types, and checks every referenced hash
   exists with its declared size through a bounded R2 metadata index in
   batches, **not by reading whole objects**. A missing, extra, wrong-size,
   corrupt or unreferenced/unknown entry refuses the whole release and installs
   nothing.
3. **Owner commit grant:** only after every blob is staged and preflight passes
   does the owner issue the existing **single-use, commit-bound grant, ≤ 10
   minutes**, covering only the small front manifest commit and install
   (`platform:apps/web/src/lib/site-front.ts:252-287` and
   `platform:packages/sites/src/install.ts:58-100` semantics; tenant/site/
   repository/commit/tree and dry-run checks stay). Long uploads never run
   under this grant.
4. **Atomic activation through the standard release:** commit/install records
   the asset manifest as the installed release's reference list; the standard
   front install switches the site Worker to that release. Visitors see only
   what the installed manifest references; an old front keeps resolving its
   own referenced blobs and a refused manifest changes nothing. There is no
   second "go live" endpoint or per-tenant release step.

**5. Proposed initial budgets (marked draft-fixed vs pending review).**

| Bound | Proposed value | Status |
| --- | --- | --- |
| Single streamed blob PUT | ≤ 16 MB | Draft 10b |
| Multipart part size | 16–32 MB; whole-object hash verified | Draft 10b |
| Manifest size / entry count | ≤ 2 MB / initial ≤ 20,000 entries | Draft 10b |
| Abandoned staging upload | abort after 24 h | Draft 10b |
| Per-blob cap | ≤ 256 MiB | Proposed, pending review |
| Total asset set per release | ≤ 1 GiB | Proposed, pending review |
| Per-site staging quota / concurrency | ≤ 2 GiB; ≤ 4 concurrent uploads, ≤ 2 parts per upload | Proposed, pending review; same for every site, no tenant flag |
| Small-front control body | ≤ 8 MiB excluding staged blobs | Proposed, pending review |
| Visitor fetch unit | target 0.25–2 MiB per cell/LOD chunk, tuned in W4/phone tests | Proposed, not measured |

Budgets are platform-wide and identical for every site; they are not tenant
configuration. Correctness does not rely on a request being "small enough":
every route streams and every validation batch is bounded.

**6. Same-origin cached delivery, streaming and cancellation.**

- **Serve:** draft `/_assets/<blake3-raw>` (and the draft's optional extension
  alias) from the site's own Worker and isolated R2 binding, same-origin, with
  `Cache-Control: public, max-age=31536000, immutable`, strong hash ETag,
  `Accept-Ranges: bytes`, Range/206 (and 416 on bad range), `HEAD`,
  `Content-Encoding` only when declared, `nosniff`, and no cross-origin bucket
  URL. Front paths mapped to a blob use the same bytes.
- **Unreferenced is 404 everywhere:** a blob the installed manifest does not
  reference returns 404 on `/_assets`, on manifest-mapped front paths, **and**
  on EmDash media routes (`/_emdash/api/media/*`, `/media/*`). The `assets/`
  prefix is never a media key and media routes refuse it. The engine checks
  installed-release references, not R2 existence; staged-but-unreferenced
  blobs and pre-grant media/staging paths are not publicly discoverable.
- **Fetch priority and no region prefetch:** small front/SSR/fallback first;
  then root descriptor and the selected destination's first visible cell/low
  LOD; then nearby visible cells and higher LOD as needed. Never fetch the full
  region, every town, or off-screen/background destinations by default; no
  speculative region preload. Use Range for partial containers and progressive
  LOD. Cancellation is explicit on camera/view/filter change, route change,
  hidden tab and `destroy()` (abort in-flight requests/worker jobs, drop queued
  low-priority work). Bound request concurrency and decoded/GPU caches; evict
  least-recently-used unused chunks; retry with a bounded budget and never loop.
- **Honest fallback:** without JavaScript, WebGL, with Save-Data/reduced motion
  (keep the still), on 404/network failure, corrupt/metadata mismatch,
  cancellation or context loss, the SSR listings, text, controls and links stay
  usable; show the still and a clear unavailable/Retry state, never a blank
  canvas or a forever-loading overlay. Manifest data cannot become executable.

**7. Rollback, retention and GC protection.**

- **Rollback is the standard front reinstall:** install the previously verified
  front release on that site (`install-front` semantics); its referenced blobs
  remain in R2, so nothing is re-uploaded or regenerated. No rollback-specific
  tenant path.
- **Retention:** draft keeps blobs referenced by the **current release and the
  last 10 releases**; GC deletes only blobs outside that set and older than a
  **14-day grace**, and aborts multipart uploads unstaged after 24 h. A
  platform-managed **pin/lease** protects any release or blob referenced by an
  active rollback window or active visitor session during grace/GC; pins are
  bounded and generic, never a tenant config flag. An old front still working
  must not lose blobs mid-session; once unpinned and past grace, GC may reclaim.

**8. Testable gates (to be implemented and run later; not run by this design).**

- **Offline >100 MB synthetic:** a deterministic synthetic set of at least
  **128 MiB** (e.g. cells/LODs plus shared boundary and town route/light data,
  including one >16 MB blob and one ≤16 MB blob), built with no network. Assert:
  no whole-object buffering in any Worker/request path; bounded memory; identical
  rebuild gives identical manifests/IDs; only changed blobs upload; interrupted
  multipart resumes; hash/size/part failure rejects; missing/extra/duplicate/path
  escape/type/scheme failure refuses the whole install; activation is atomic;
  rollback and GC pins work.
- **Failure and tenant isolation:** a second site/tenant cannot read, reference
  or overwrite another site's blob or grant; wrong tenant/commit/expired/replayed
  grant is refused; pre-grant staging and unreferenced blobs are 404 on all
  three route families including media; corrupt bytes, truncated/reused/mixed
  hash IDs and executable/unknown content types are refused; concurrent
  GC/upload does not delete active references; the tenant container holds no
  Cloudflare credential; dry-run installs nothing.
- **Phone and disposable gates:** W4 remains the real full-screen phone (iOS
  Safari) + desktop acceptance for Tulum; no headless/software gate substitutes
  for it. On a **disposable platform site only**, never a customer, run the 10b
  end-to-end stage → bounded preflight → one small commit under one ≤10-minute
  grant → install → rollback rehearsal, then measure visitor bytes/requests for
  first view and each further cell on the phone: no full-region fetch, bounded
  memory, cancellation on Back/rotate/tab hide, cache/range behaviour, and
  honest no-JS/no-WebGL/offline fallback. Run the same W4 checklist per town
  before any regional acceptance. Regional byte/cost figures are recorded from
  this approved disposable run, not guessed.
- **Scope of this proof:** a passing synthetic/offline test proves the pipeline
  mechanism only, not regional quality, device performance or authorisation to
  roll out.

#### Regional pipeline shape to build later (same template, town as parameter)

1. **Inputs and parameters:** pinned source data, precision/coverage rules and
   deterministic generator version; region/town IDs and coordinate frames as
   parameters. No per-town or per-tenant code, config key, flag, env var,
   release step or rollout list. Unknown/missing facts stay absent, never
   guessed.
2. **Deterministic build:** emit destination/cell/LOD descriptors, shared
   boundary blobs and town route/light blobs; canonical manifest chain and
   integrity checks; re-run only affected cells/towns and rehash moved files
   where required.
3. **Stage and activate:** stream changed blobs pre-grant, bounded preflight,
   one owner commit-bound grant for the small front/manifest via the standard
   release, then the W4 checklist on a disposable target. One native site can
   hold multiple town sets; delivery remains same-origin and on demand.
4. **Estimate and evidence:** keep upload (encoded/request vs raw/unique blob)
   and visitor (first view vs incremental cells) separate; record bytes, cell
   counts, unique/shared blobs, peak memory and cost only from an approved
   disposable run. Planned evidence layout:
   `docs/evidence/atlas-website-readiness/w5/<town>/<release>/` (raw metrics,
   manifests, verdicts, UNVERIFIED items). Do not run a region-wide bake or
   paid generation to answer a local/corridor question.
5. **Rollback/GC:** the same current+last-10 reference set, 14-day grace and
   active-session pins as above; prior front reinstall is the rollback.

#### Responsibilities and dependencies

| Party | Responsibility in this design |
| --- | --- |
| **Architecture lead** | Review/accept or revise the 10b draft, budgets, hash schemes and this W5 design; confirm sequencing before implementation. Proposal only now. |
| **Platform lead** | Own generic step 10b implementation: gateway-only pre-stage route, streamed PUT/multipart to site R2, bounded preflight, validation, reference-gated `/_assets` + media-route 404s, GC/pins, synthetic/offline/isolation tests and release integration. Same feature for every site. |
| **Atlas lead (accountable for W5 prep)** | Own deterministic set/manifest generator and root descriptors, world loader integration (`front/src/designs/atlas/client/world-v4/*` and build/loader scripts), priority/cancel/eviction/fallback, rehash migration tests, local estimate accounting and W4 evidence; no tenant forks. |
| **Owner** | Separate explicit approval for W5 scope, generation, spend and rollout; each commit/install uses the existing single-use commit-bound grant. Existing publish/domain gates remain. |
| **W4 acceptance** | Real full-screen phone (iOS Safari) + desktop gate for Tulum before any regional execution; disposable-target runs never substitute for it. |

Dependencies: architecture review of this proposal and 10b; platform 10b built
and tested before first managed Tulum staging and before step 11/W6 integration
(step 10b before step 11); W4 acceptance; then separate owner approval. Local
W1/W2 proceed independently. W6 production content stays on the settled shared
contract and step 11 path; it does not supply or bypass world-asset delivery.
Exit only on recorded separate owner approval for generation/rollout; this
preparation authorises no build, upload, generation, spend, remote change or
rollout.

### W6 · Production data connection — parallel when agreed step 11 API is available

**Owner:** ingestion lead (`srv-content-platform`) + platform lead; Atlas lead
for adapter cutover. **Depends on:** agreed shared step 11 ingestion API,
settled shared contract and additive schema, platform tenant authorization.
**Runs in parallel from W1** when available; does not block W1–W4 local preview
and is not bypassed for production.

**Work and gates:**

- Use the one path: `/srv/content-platform/mcp` → shared, versioned WeAreHeadless
  step 11 ingestion API → dedicated site's bundled EmDash (site Worker, D1, R2)
  → Atlas internal presentation adapter (W1) under the settled contract.
  **One credential per source** in the registry; tenant named per request and
  checked; idempotent batches with content hashes and dated evidence.
- Start from the shared additive product schema in `site/seed/base.json` on
  `feat/collection-entry-delivery` (`products` collection); the contract is not
  settled and this plan does not choose a legacy `content-v2` port or
  five-collection adoption. Include/settle step 11 inputs and gaps: source +
  external ID, `dev_slug` + monotonic revision, paired EN/ES frozen
  publication, sale/presale stream with unit-vs-project price scope, unknown as
  null, place-level pin or none (never infer exact location), price min/max and
  observation date, normalized neighbourhood, availability/withdrawal states
  (withdrawn answers 410 or redirect), media URL + hash/manifest.
- Record explicitly where the source still lacks a neutral media manifest,
  price observation date, normalized neighbourhood or withdrawal event. Missing
  media stays honestly absent; POI/marine stay absent/404 until supplied; FX
  follows the 48 h rule with source currency otherwise.
- Prohibited: per-site pipeline token, legacy stored pair, direct
  `publish_emdash.py` republish, alternative API, invented rows/precision/media.
- Gates: tenant-authorization refusal test; idempotent re-ingest by content
  hash; paired-locale and null/unknown tests; price/date/withdrawal/FX honesty;
  adapter cutover from local reconstructed 286 to bundled EmDash with no route,
  UI or count regression; remeasured counts recorded with date. Production
  publish/cutover waits for owner approval (W7).

### W7 · Managed-site recovery, staging and launch gates

**Owner:** platform lead (managed site, backup/restore, staging) + Atlas lead
(site verification) + owner (all remote approvals). **Depends on:** W4, W6,
platform backup/deletion protection, required remote approvals.

**Work and gates:**

- **Disposable platform site first** (never a customer), created only through
  the guarded workflow after the required remote approval: verify the settled
  contract end to end (paired EN/ES, `dev_slug`+revision, unit vs project price,
  null/unknown omitted, precision/pin-or-none, withdrawal 410/redirect, media
  URL+hash, observed date); public routes `/`, `/explore`, `/map`, `/listings`,
  `/listings/[slug]`, `/towns`, `/towns/[slug]`, `/pulse`, `/method` and `/es`
  equivalents; one H1, SSR usable with JS disabled, real 404s, no overflow
  desktop/390 px; shared assets `/atlas-map/857163f0c0d1/...` Range 206,
  immutable cache/404, plate 200/304, POI 404 when absent; combined Three
  world loads as same-site progressive enhancement; sitemap/robots/favicon;
  existing forms/booking routes unaffected; `x-wh-engine`/`x-wh-front` identify
  candidate versions; no tenant config keys.
- **Recovery/backup:** current snapshots cover pages/theme/code/menus/settings
  only, **not** structured product/collection rows or R2 media; deletion is
  destructive and guarded only by an active paying plan. Before the durable
  site holds catalogue/media: operational “do not delete” hold; shared
  platform-wide deletion guard/retention; D1 SQL + R2 media read-only export to
  an approved encrypted location with counts/sizes/hashes (never committed);
  restore rehearsed on a disposable site comparing rows/locales/media hashes
  and public routes/locales. Never call the platform delete endpoint; the old
  snapshots/Undo are not a catalogue backup. Re-delivery via ingestion is not a
  substitute for owner edits/media history.
- **Rollback rehearsed:** previous verified front on that site only; container
  code/front history-preserving release; engine previous verified release;
  content re-delivery/backup restore; domain switch reversal planned. No
  separate hosting.
- **Launch gates:** durable native managed site (with included EmDash) created
  through the guarded workflow with owner confirmation; owner preview on its
  platform URL (`<id>.weareheadless.site`); publish and domain switch only on
  the owner's press / one-time publish grant; monitoring and rollback window
  agreed. No launch before W4 acceptance, W6 connection and restore rehearsal.

## Next preview acceptance journey (W2 local preview, repeated at W4 on real devices)

Run in order on desktop (1280×800) and phone (390×844), EN and ES, with a clean
profile and then a warm/returning visit; record HTTP status, H1, counts, console/
page errors, horizontal overflow and evidence paths. Use the local preview stack
from [README.md](evidence/atlas-website-readiness/README.md) (scratch projection,
not production). Do not accept endpoint checks alone for motion.

1. **Tulum lands server-rendered.** Open `/towns/tulum` and `/es/towns/tulum`.
   With JavaScript disabled: one H1, the town's listing scope, priced/withheld
   coverage consistent with the remeasured counts, the EN/ES precision caveat,
   a plate/still with pins only for rows that have coordinates, real listing
   links, and no map/Three request. Stale FX is shown honestly (“Not measured”
   where a converted median needs a fresh rate), not as a render bug.
2. **Browse and filter.** Open `/listings?town=tulum` and `/es/listings?town=tulum`;
   apply exact neighbourhood (Aldea Zama), type, price state, bedrooms and sort;
   confirm URL-backed SSR results, bounded pagination, omitted missing size,
   range/single-bound formatting, no-coordinate no-pin wording, and no
   horizontal overflow at 390 px. Invalid values are dropped, not guessed.
3. **Price coverage dashboard.** On the Tulum/preview dashboard confirm the
   scope population, priced/total and missing reasons, exclusions, published
   “From/Desde” only for ranges, one FX snapshot/date, EN/ES labels, and that
   prices never imply a rooftop or verified amenity. Toggle city → Aldea Zama →
   selected listing; counts change with scope and match the adapter data.
4. **Select and keep state.** Select a Tulum listing from the dashboard/world;
   confirm one renderer/camera, visible selection, live dashboard scope, real
   detail link, and preserved camera, filters, selection and Back/Forward
   history. Reload, share the URL and use Back to return: same scope; invalid
   values dropped. Switch EN ↔ ES: selection/locale behaviour is coherent and
   links remain correct.
5. **Open the real detail.** Open a range row (`/listings/abund`), an expired/
   stale/never-priced row as available, a no-size row (`/listings/adhonai`),
   a no-coordinates row (`/listings/almenara`) and a range row with coordinates
   (`/listings/akasha`), in EN and ES. Confirm price state/date/source, range or
   omitted size, `Location precision unknown — not a rooftop point`, no pin
   when coordinates are absent, no fabricated photo/location/rooftop, and no
   map library/tile request on the detail page.
6. **Interrupt, recover, resize.** During the opening, drag/wheel/key/touch;
   confirm control takes priority, no stall blank, no replay. Repeat with
   reduced motion, hidden tab, throttled/offline network, missing asset and
   WebGL context loss: content/selection/SSR remain usable, retry is bounded,
   stale data is dropped and no animation continues hidden. Resize desktop ↔
   390 px and open/close the phone sheet without camera jumps or overflow.
7. **Route honesty and enquiry.** Unknown listing/town (`/listings/not-a-real-slug`,
   `/towns/not-a-real-town`, `/es/...`) and `/404`, `/es/404` show localized
   NotFound with the required real HTTP 404 (currently a W3 blocker); the
   enquiry/brochure path sends nothing by default and is exercised only against
   a controlled test destination with no real lead or spend.
8. **W4 real-device repeat.** Repeat 1–7 on the integrated build on the named
   real full-screen phone (iOS Safari) and desktop, with full recording, cold +
   warm starts, network interruption, recovery and cost/frame metrics. Record
   the 36/36 combined software gates only as the starting local diagnostic —
   not as the device verdict.

## Remeasured counts (18 Dec 2026, local reconstructed projection — not live source data)

Measured from `/home/admin/.cache/opencode-tmp/atlas-content-mirror/mirror.json`
(`builtAt 2026-12-18T15:04:47Z`), English rows unless noted; re-measure at every
preview and record the date. Priced = fresh + stale with a published price;
withheld = expired/withdrawn prices plus rows with no price; dates moved because
freshness is recomputed with the 90-day rule.

| Scope | Rows | Priced (fresh+stale) | Withheld | Expired | No price field | No coordinates | No size | Size range | Single size |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| All English listings | 286 | 162 | 124 | 110 | 18 | 31 | 86 | 172 | 28 |
| Tulum | 145 | 61 | 84 | 78 | 9 | 14 | 41 | 84 | 20 |
| Aldea Zama (Tulum) | 22 | 9 | 13 | 13 | 0 | 2 | 7 | 12 | 3 |

- Locales/collections: **286 EN + 286 ES listings** (572 rows), **14 EN
  places / 0 ES places** (ES pages fall back to EN facts), **272 EN + 272 ES
  signals**, **1 EN + 1 ES `fx`**, **0 POI**, **0 marine**. FX is frozen at
  **1 USD = 19.8474 MXN, as of 2026-12-14T11:15:06Z**, so it is older than 48 h
  on 18 Dec and converted figures are honestly suppressed.
- Town rows (EN): Tulum 145, Playa del Carmen 102, Cancún 8, Puerto Morelos 8,
  Bacalar 4, Tulum Country 4, Tankah 4, Cozumel 4, Puerto Aventuras 2, Mahahual
  1, Holbox 1, Soliman 1, Isla Mujeres 1, Chemuyil 1 (14 towns).
- These differ from the older **Dec-14 audited bundle** (Tulum 66 priced / 72
  withdrawn / 7 no price; Aldea Zama 10 priced / 17 mapped; region 45 no
  coordinates / 78 no size): those were a different freshness/merge snapshot.
  Never carry any count forward as live without remeasuring; exact live counts
  await W6.
- Assets/checks as recorded in [README.md](evidence/atlas-website-readiness/README.md):
  plates set `f0a06e909cee` 301 index entries (1,536/1,536 image files present
  outside the repo, 38,723,422 bytes; 45 town-fallback entries); map set
  `857163f0c0d1` manifest check 18 files; POI absent (404); listing/town SSR
  checks, 18/18 `test-atlas-*`, prose 4/0, model 42/0 and the two precision/size
  fixes are local-projection evidence only.

## Known blockers and unverified items

1. **Remote source API is down.** `https://wh-test-adapter-emdash.weareheadless.site/`
   and its content endpoint return HTTP 500; the local proof is a read-only
   deterministic reconstruction, not a live source. Production connection is
   W6, when agreed step 11 is available.
2. **Shared contract/schema unsettled; step 11 not started.** One credential per
   source with tenant checked per request; additive `products` schema in
   `site/seed/base.json` on `feat/collection-entry-delivery`; source gaps remain
   (media manifest, price observation date, normalized neighbourhood, withdrawal
   event; missing location precision in rows). Do not invent, bypass or adopt
   legacy collections by assumption. W1's adapter keeps local work moving
   without deciding the contract.
3. **Native front/platform gaps (W1).** Atlas fork lacks current front
   `contentContract` declaration, `front-routes.json`/sitemap/robots and current
   compose routes; provisioning does not yet provide shared `ATLAS_MAP`/
   `ATLAS_PLATES` bindings or the shared `atlasAssets` route; current engine
   release declares only `content-v1`; `wh-dispatch` is not the asset layer.
   Combined Three world assets are not yet in the site lifecycle.
4. **Local assets.** Plates exist only outside the repo (`front/public/atlas-plates`
   absent) and are served in dev through `WH_DEV_PLATES`/preview proxy; POI
   layer is an absent symlink (`/dev/shm/poi-atlas` absent) and 0 rows/POI 404;
   `.map-assets/baked-light.pmtiles` symlink target is missing while
   `front/public/atlas-first-light/baked-light.pmtiles` exists; media uploads
   are absent in the projection (photo strip empty); 0 marine.
5. **Data omissions are honest, not zero.** Globally 31/286 lack coordinates and
   86/286 lack size (Tulum 14 and 41); expired prices are withheld; stale FX
   suppresses converted medians/comparisons. Missing ES places fall back to EN
   facts; no untranslated prose placeholder.
6. **Unknown dynamic routes return HTTP 200 in dev streaming.** Astro 7
   catch-all/streaming captures the response status before the design page can
   set 404; fix in shared catch-all/router in W3. `/404` and `/es/404` already
   return 404.
7. **Enquiry is not connected.** The brochure/enquiry form defaults to no-send
   (“Email delivery is not connected yet. Nothing is sent.”). Only a controlled
   test is allowed in W3; production delivery needs separate approval.
8. **Device/performance remains unverified.** The combined checkpoint's 36/36
   gates are Chromium headless + SwiftShader software only; full-screen real
   phone, real iOS Safari, real GPU frame rate, cold starts, throttled network
   and context recovery on device are UNVERIFIED until W4. P1 acceptance covers
   only the six-year-old iPhone small embedded test (warm median 900 ms; 303
   renders over 7.829 s).
9. **Managed-site recovery gap (W7).** No Atlas platform row/site exists; no
   Atlas D1/R2 site bucket; current snapshots exclude structured rows and R2
   media; deletion is destructive. Launch, publish, domain switch and any
   regional generation need separate owner approval.
10. **Site standard: declared and evidenced locally, not yet enforced or
    managed.** The front follows `SITE-STANDARD.md` and declares
    `siteStandard: 1` with the collection route manifest, but upstream
    `SITE_STANDARD_REQUIRED` is still `false`, the managed engine/D1 has not run
    the front, and the collection manifest has only been exercised through the
    dev shim and the engine's parser, not a release. The whole-front release
    body is estimated at 112.72 MB, dominated by the world (36.6 MB) and plate
    (38.7 MB) packages; step 10b remains the place to fix that, not this
    migration.

## Prior P1–P6 sequence — superseded by W1–W7 (retained contract detail and evidence)

> **Historical reference only; not active instructions.** This prior sequence (R4/P1/P2/P2A/four tracks/P3/P4/P5/P6) is retained for its acceptance detail, recorded decisions and evidence links. Where it conflicts with W1–W7 above, W1–W7 governs. In particular: the 4-track queue and repeated polish are retired; website work is W1/W2/W3 using the internal presentation adapter over the local reconstructed 286 (real server data is W6); real-phone acceptance is W4; regional work is W5 preparation only with separate approval.

### P1 · Freeze R4 and prove performance, streaming and failure (accepted performance baseline — small embedded iPhone test)

**Disposition (18 Dec 2026):** historical accepted baseline only; scope unchanged; no active work.

**Goal:** establish R4's measured device truth and fix gate failures without losing R4
density or character. R4 is frozen as the control: do not mutate
`evidence/round4-snapshot/` or historical evidence; compare candidates against the same
fixed build, device, network, cache and pose conditions.

**Owner acceptance:** accepted on a six-year-old iPhone small embedded test: warm median
900 ms; 303 renders over 7.829 s. The test was the small embedded view only. Full-screen
performance is **UNVERIFIED**, and desktop, other devices, cold starts, network
throttling/interruption, streaming/failure and context-loss checks not covered by that
test remain **UNVERIFIED**, not passed. Earlier P1 hard gates that conflict with this
accepted test scope are retired.

**Recorded measurement criteria (reference for future passes):**

- Record device, OS/browser version, GPU/renderer, effective DPR, connection, cache
  state, battery and thermal conditions; real iOS Safari is reported separately and
  unavailable checks are marked **UNVERIFIED**. Emulated Chromium profiles are not a
  phone pass.
- Measure from navigation start including real network and shader work; record first
  painted scene, recognisable geography and first successful input response separately.
  A loading title does not count.
- Report frame-time median/p95, longest freeze and dropped frames; inspect the complete
  recording for visible discontinuities, LOD pops or camera stalls. Do not lose R4
  jungle/near-V2/roof density: compare matched poses, canopy coverage, near-detail counts
  and roofs on/off.
- Streaming and failure checks: continuous round trip across tile boundaries including a
  delayed tile, a failed request and a mid-flight redirect; no cracks, duplicates,
  missing forest, colour swaps, jumps or unbounded residency. On network stall, hold a
  coherent broader view with usable content; never fly into missing scenery, wait on a
  blank screen or replay the reveal on late arrivals. Retry individual bundles within a
  limit, retain the last coherent view and offer retry. Restore from manifest after WebGL
  context loss; hidden tabs render zero frames; a failed WebGL start still leaves the
  property journey usable.
- Report transferred bytes before interaction and for the full route, decode/upload
  time, worker timings, draws, triangles, texture/GPU memory and peak residency; compare
  matched map-only deltas, not total page cost.

**Files and evidence:** frozen baseline
[`evidence/round4-snapshot/`](../experiments/miniature/v4/city/evidence/round4-snapshot/SHA256SUMS.txt)
and R4 evidence above; runtime metrics/loading in
`experiments/miniature/v4/city/runtime/main.mjs`, `runtime/worker.mjs`,
`runtime/locations.mjs`; harness in `tools/proof.mjs` or a new P1 harness under
`experiments/miniature/v4/city/tools/`; P1 evidence under
`experiments/miniature/v4/city/evidence/p1-performance/` records device/network/cache/
frame-time raw data and full film. Existing R4 report/proof/live JSON are historical
baseline evidence (R4 live proof is not current live state); P1 acceptance is the
accepted performance baseline.

**Dependencies:** frozen R4 snapshot integrity, named physical phone and desktop
reference, local review server; no product-site dependency.

**Approval boundary:** P1 is accepted for the small embedded iPhone test scope only.
Full-screen and other unverified checks require separate evidence if reopened. Any
proposed change that reduces canopy/roof density or V2 character requires a separate
owner trade-off decision. No deploy, spend or migration.

### P2 · Living world — P2A accepted foundation; four concurrent tracks for the bounded first Riviera Maya standard

**Disposition (18 Dec 2026):** local P2A/combined work complete (36/36 software gates); the four-track active queue and per-pass reviews are retired. The combined Three world is input to W1/W2/W4; no further polish.

**Status (18 Dec 2026):** The deployed live preview (`https://costa-atlas-city-9f5a4a.weareheadless.workers.dev/`,
redeployed twice since R4) currently serves the rejected original P2 static build and
is unchanged by local work. Owner waived the foundation visual preview and instructed
proceeding to P2A without deploying; the reopened foundation pass is **completed
locally with 28/28 proof gates PASS** (evidence:
`experiments/miniature/v4/city/evidence/p2-revision-1/`). **P2A (living world:
travelling cloud shade/sunlight, coordinated jungle/palm wind, coastal breakers and
ocean motion) is completed locally with 27/27 proof gates PASS and is owner-accepted
as the subtle foundation.** The owner authorises all highly achievable first-standard
items now, local Tulum first, in **4 concurrent tracks** (land; marine + birds; roofs +
night; website integration readiness) with shared integration and **one combined
visual/performance checkpoint**; serial P2B/P2C/P2D passes and per-pass visual reviews
are retired. Evidence:
`experiments/miniature/v4/city/evidence/p2-living-world/p2a/`
([REPORT.md](../experiments/miniature/v4/city/evidence/p2-living-world/p2a/REPORT.md),
[review.html](../experiments/miniature/v4/city/evidence/p2-living-world/p2a/review.html),
[proof.json](../experiments/miniature/v4/city/evidence/p2-living-world/p2a/proof.json),
[image-metrics.json](../experiments/miniature/v4/city/evidence/p2-living-world/p2a/image-metrics.json),
[report.json](../experiments/miniature/v4/city/evidence/p2-living-world/p2a/report.json),
[integrity.json](../experiments/miniature/v4/city/evidence/p2-living-world/p2a/integrity.json)).
Neither the foundation nor P2A is deployed. Foundation evidence remains
[REPORT.md](../experiments/miniature/v4/city/evidence/p2-revision-1/REPORT.md),
[review.html](../experiments/miniature/v4/city/evidence/p2-revision-1/review.html),
[proof.json](../experiments/miniature/v4/city/evidence/p2-revision-1/proof.json),
[motion.json](../experiments/miniature/v4/city/evidence/p2-revision-1/motion.json),
[integrity.json](../experiments/miniature/v4/city/evidence/p2-revision-1/integrity.json).
Preserve the frozen R4 composition (visual reference),
P1 accepted performance baseline, geography, illustrative details, approved P02
Unfolded dashboard, power/reduced-motion behaviour and no-spend/no-deploy boundaries.
The rejected P2 candidate supplies the existing clock/effect infrastructure where
useful, but its sparse boat/colectivo trial and any conflicting static-build gates are
retired.

**Approved three perspectives (also the stationary ordinary comparison cameras; normal
dashboard visible; hold each pose 15 s per clock, day/sunset/night, against frozen P1):**

| Perspective | Desktop rest: target, altitude, heading, pitch | Phone rest: target, altitude, heading, pitch |
|---|---|---|
| City (Tulum) | `[-100,-400]`, 430 m, 104°, −25° | `[40,-430]`, 500 m, 104°, −26° |
| Neighbourhood (Aldea Zama) | `[-170,-260]`, 220 m, 82°, −35° | `[-170,-260]`, 260 m, 84°, −37° |
| Listing (Muwan) | `[-185,-290]`, 50 m, 70°, −28° | `[-185,-290]`, 68 m, 72°, −30° |

These rest poses come from `VIEW_DEFS` in `runtime/locations.mjs`; preserve them unless
the owner explicitly changes a perspective.

**Camera limits (every writer passes through `clampPose` in `runtime/locations.mjs`):**
altitude **32–3600 m AGL**; heading free **360°** (normalize/wrap, shortest path on
transitions); pitch clamp **−82° … −12°** — the actual code clamp
(`CLAMP.maxPitchDeg = -12`, maximum −12° to minimum −82°), verified in the completed
foundation pass; the earlier −10° wording in this plan was stale and is corrected
here, and any remaining README −10° wording is not authoritative; centred ground target inside
**x ∈ [-4500, 6200], z ∈ [-5900, 6000]** (the actual city/coast bounds); closest listing
rest 50 m desktop / 68 m phone; no street-level detail or downloads. Traversal, tilt and
turn stay inside these limits.

**Pricing placement spec:** remove the asking price from the map-centre overlay. Place
it in a **context-sensitive desktop side panel** whose price/basis follows the current
selection scope (City median, Neighbourhood median, Listing single published ask) and in
the **approved phone bottom sheet**; keep units, “published starting asks/median/single
ask” semantics, priced/total counts, exclusions, FX snapshot date/rate and EN/ES copy
identical to P1. The panel/sheet must not cover the centre world view, listing actions or
controls; no duplicate conflicting price; no price implies a rooftop or verified
amenity; listing data stays independent of world animation.

**Gesture spec:** map drag (mouse/one finger) = ground-plane traversal within the actual
city; wheel or two-finger pinch = continuous zoom anchored at the pointer (32–3600 m);
two-finger twist or `Q`/`E` = continuous free 360° turn around the ground target;
two-finger vertical drag or `Z`/`X` (and a desktop right-drag/modifier-drag if chosen) =
continuous tilt within the pitch clamp; arrow keys traverse, `+`/`-` zoom, `F` optional
tour, `R` reset. Gestures on the dashboard/side panel/phone sheet/controls belong to the
UI and never move the camera. Manual input immediately interrupts a tour/transition and
suppresses inertia for reduced motion; preserve focus/keyboard access and touch-action
isolation.

**P2 review switches (local review server `node tools/review-server.mjs` on
`127.0.0.1:4311`):** interactive review
`http://127.0.0.1:4311/app/?review=1`; clock presets `?clock=day|sunset|night|live`,
reproducible `?t=HH:MM&date=YYYY-MM-DD`, `?advance=1`; effects
`?fx=none|all|water,glints,...` and per-layer flags (`?water=0`, `?glints=0`,
`?atmosphere=0`, `?daynight=0`, `?windows=0`, `?boat=0`, `?colectivo=0`, `?ambient=0`,
`?cloudshade=0`, `?wind=0`, `?surf=0`; extend the same pattern for new P2 layers);
existing deep links
`?view=city|neighbourhood|listing`, `?lang=en|es`, `?hud=0`, `?pins=0`, `?assembly=0`.
P2 foundation revision 1 evidence page: `http://127.0.0.1:4311/evidence/p2-revision-1/review.html`
(local report `experiments/miniature/v4/city/evidence/p2-revision-1/REPORT.md`).
Rejected original P2 candidate evidence page:
`http://127.0.0.1:4311/evidence/p2-living-world/review.html`.
Frozen comparison builds use `node tools/p2-server.mjs`: `/base/` R4, `/p1/` frozen P1,
`/app/` current local dist. Keep review switches opt-in and never alter product defaults.

**Practical implementation approach — 4 concurrent tracks and one combined checkpoint
(no per-pass visual review, no repeated polish rounds):**

**Foundation and P2A (completed, preserved):** the foundation provides the desktop
edge panel / collapsible phone sheet asking price, free 360° turn, tilt and traversal
inside the actual clamp, and edge/distant-scenery fixes; P2A adds world-space
cloud-shade/sunlight, coordinated jungle/palm wind, coastal breakers and ocean motion
with toggleable `cloudshade`/`wind`/`surf` layers. Both remain the local base and are
not deployed.

1. **Foundation — pricing placement and free city exploration.**
   - *Status (18 Dec 2026):* **completed locally — 28/28 local proof gates PASS;
     owner waived foundation visual preview and instructed proceeding to P2A without
     deploying; not deployed; live preview unchanged.**
     Evidence package: `experiments/miniature/v4/city/evidence/p2-revision-1/`
     (`REPORT.md`, `review.html`, `proof.json`, `motion.json`, `integrity.json`).
     Local review:
     `http://127.0.0.1:4311/app/?review=1` and
     `http://127.0.0.1:4311/evidence/p2-revision-1/review.html`. Proof covers desktop
     1280×800 and phone 375×549, EN/ES, review mode, integrated pricing in the desktop
     edge panel / collapsible phone sheet, free 360° navigation, actual pitch clamp
     −82°…−12°, edge/distant-scenery checks, preserved P1/P2 effects/density and reduced
     motion; all 176 copy/fact assertions pass; 0 console/page errors; prior evidence
     untouched; `runtime/` == `dist/`. Physical phone, real iOS Safari and real GPU
     frame rate remain **UNVERIFIED**. No deploy, spend or commit.
   - *Approach:* in `runtime/index.html` + `runtime/main.mjs`, move `#subject .price` out
     of the centre overlay into a responsive context-sensitive desktop side panel and
     the existing phone sheet, bound to the same scope data in `populateDashboard`
     (City/Neighbourhood/Listing, EN/ES, FX/exclusions unchanged). In `runtime/main.mjs`
     + `runtime/locations.mjs`, keep one pose state/clamp, add continuous orbit (360°
     heading) and tilt/traversal inputs per the gesture spec, keep drag-pan/pinch/wheel/
     keys, and make tour/transition interruption and reduced-motion inertia work. Add
     review toggles for the pricing panel/gesture state if needed for proof.
   - *Acceptance / regression:* asking price exists only in side panel/phone sheet at all
     three levels, matches P1 values and EN/ES labels, no map-centre price, no overlap or
     horizontal overflow at desktop/390 px; free 360° rotation (wraps cleanly), tilt
     reaches clamp, traversal reaches every city bound and stops without cracks/missing
     scenery; pointer/touch/keyboard work; dashboard gestures do not move camera; manual
     input interrupts tour. Capture the three stationary 15 s day/sunset/night
     comparisons vs P1 with normal dashboard and record visual review. Preserve listing
     approximate-area wording, density/roofs, reduced motion, hidden-tab zero animation,
     failure/WebGL fallback and no street-level detail. Dependencies: P1 accepted
     baseline, frozen P1 `/p1/` comparison build, existing runtime and review servers.
2. **P2A — travelling cloud shadows/sunlight, coordinated jungle/palm wind, coastal
   waves and sea.**
   - *Status (18 Dec 2026):* **completed locally — 27/27 local proof gates PASS;
     owner-accepted as the subtle foundation; not deployed; live preview unchanged.**
     Evidence package: `experiments/miniature/v4/city/evidence/p2-living-world/p2a/`
     (`REPORT.md`, `review.html`, `proof.json`, `image-metrics.json`, `report.json`,
     `integrity.json`, `cost-supplement.json`, `sheets/`, `stills/`, `live/`, `source/`).
     Local review: `http://127.0.0.1:4311/app/?clock=day&review=1` and
     `http://127.0.0.1:4311/evidence/p2-living-world/p2a/review.html`. Implemented in
     `runtime/main.mjs` (synced to `dist/main.mjs`): one world-space cloud-shade field
     (380 m base patches, 22 m/s wind drift) modulating ground, roads, buildings, roof
     kit solid/water materials, V2/near canopy, foliage cards and sea, with horizon
     fade; one world-space travelling wind gust + per-crown ripple driving forest canopy,
     V2 far trees via `sway`, near V2 rich/mid trees and base-pivoted foliage/palm cards;
     three shoreward breaker sets plus existing swell/glints with `uWaterOn`/`uSurfOn`
     separation. New toggleable layer keys `cloudshade`, `wind`, `surf` (review panel now
     11 switches); palette strengths day 1.0/1.0/1.0, sunset 0.95/0.95/0.95, night
     0.72/0.88/0.70. Proof covers desktop 1280×800 and phone 375×549: frozen P1 day
     references plus 72 deterministic shared-clock 15 s stills (3 views × day/sunset/
     night × t=0/5/10/15 s), compact matched contact sheets (`sheets/sheet-{desktop,phone}-
     {day,sunset,night}.jpg`), isolated layer attribution (cloudshade changes
     built/roofs/terrain + canopy + sea; wind vegetation only; surf/water sea only;
     `?fx=none` frozen), live 15 s ambient run (SwiftShader diagnostic: ~2–3 s sim
     advance in 15 s wall because software fps ~1–2 under the 30 fps cap), reduced-motion
     and low-power/save-data/hidden-tab freeze/settle, free rotation (desktop right-drag
     orbit + wheel; phone two-finger twist + sheet collapse), density/dashboard parity vs
     P1 (56 sectors, 12,465 roofs/585,185 tris, 162,806 canopy masses, near V2 counts,
     dashboard copy/price/rows identical), night/day luma ratios, sharp horizon gradient
     ratios vs P1, HUD-off coast/inland/wide edge stills, zero console/page errors,
     prior evidence untouched (1,388 files incl. foundation snapshot), `runtime/` ==
     `dist/`. P2A-specific bytes/triangles/draws delta vs new-layers-off = 0; P1→P2A
     matched delta (+272 tris, +18 draws, +263,522 B desktop / +96,186 B phone sky
     texture) is the existing P2 foundation (sky texture + boat/colectivo). Recorded
     gaps: frozen P1 has no sunset/night clocks (uses P1 day reference for
     composition/density); physical phone/real GPU frame rate **UNVERIFIED**.
   - *Approach:* use the existing shared Tulum clock/`WORLD_U` in `runtime/main.mjs`.
     Add a world-space travelling cloud-density/sunlight modulation (sample cloud field
     scrolled along wind in world coordinates; affect key/direct and ambient/shadow
     consistently across ground, roofs, buildings and sea) visible over 15 s. Drive all
     vegetation wind from one shared phase/time: canopy chunks plus near V2 foliage
     cards/palms sway in a coordinated direction with height/LOD weighting and no
     geometry detachment. Extend the ocean shader with world-anchored waves, surf/foam
     bands, glints and coherent sea/sky reflection while keeping the horizon sharp.
     Expose per-layer review flags; gate all motion by reduced motion, power/save-data,
     hidden tab and ≤30 fps ambient cap.
   - *Acceptance / regression:* stationary 15 s comparisons show visible travelling cloud
     shadow/sunlight, coordinated jungle/palm wind, and moving coastal waves/sea at day,
     sunset and night; no flicker, popping, detached foliage, black horizon or daytime
     leak at night; sun/glint/sky consistent; steep pitch and both bearings pass; matched
     P1 canopy/roof density, near-V2 counts, dashboard/data isolation and frame/bytes
     deltas recorded; reduced-motion/low-power/hidden-tab freeze/settle checks pass.
     Dependencies: accepted foundation pass; existing licensed local sky/sea assets and
     clock conventions; no new spend/assets.
3. **Track 1 — Land: distributed traffic/scooters, vehicle lights (“traffic lights on
   vehicles”) and time-dependent activity.**
   - Use real archive geometry (`work/roads.json` centerlines) to run distributed,
     deterministic traffic including scooters on mapped roads; genuinely visible across
     the city (not one token vehicle), with visibility/altitude/distance/frustum/phone-
     sheet gating and shared-clock motion. Vehicle lights move with vehicles; traffic
     and activity vary with time of day (and night illumination as below). No invented
     routes. Independent review switches (`traffic`, vehicle lights, scooter/activity
     as appropriate) and power/save-data/reduced-motion/hidden-tab gates.
   - *Acceptance:* stationary 15 s comparisons show distributed traffic/scooters and
     moving vehicle lights in plausible places; routes stay on archive roads;
     deterministic on reload; time-dependent activity visible without blocking the
     baseline; bounded draws/triangles/bytes and no density loss; dashboard isolation.
4. **Track 2 — Marine + birds: multiple boats with procedural wakes and flocking birds.**
   - Use real archive geometry (`work/ocean.json` water polygon) for multiple
     deterministic boats on valid water paths, each with aligned, fading procedural
     wakes; add flocking birds seeded deterministically from world ids with plausible
     motion across coast/city. No invented routes or water. Independent review switches
     (`boats`, `wakes`, `birds`) and the same pause/freeze/power gates; no sound.
   - *Acceptance:* stationary 15 s comparisons show multiple boats with coherent wakes
     and flocking birds; routes stay on archive water; wakes align and fade;
     deterministic on reload; no UI obstruction or invented route; bounded cost and
     density parity.
5. **Track 3 — Roofs + night: animated rooftop details, streetlight network, moving
   headlights/taillights, time-dependent activity and improved window illumination.**
   - Animate generic rooftop details (pools/palapas/mallas/shade structures strictly
     under the preserved deterministic illustrative rule, never listing amenities or
     data). Build plane-view night on the shared clock/day-night state: derived
     streetlight network along mapped roads and intersections, moving headlights/
     taillights coupled to Track 1 traffic, improved warm window illumination tied to
     real building geometry, time-dependent activity, generic illustrative terrace/
     pool lighting and a genuinely dark jungle canopy/ground palette so lights read
     against dark vegetation and sea. Keep one consistent mood/colour balance; expose
     independent night/review switches for proof.
   - *Acceptance:* night at the approved perspectives visibly shows a coherent
     streetlight network, readable intersections, moving headlights/taillights,
     improved windows, terraces/pools, animated rooftop details and dark jungle; no
     daytime art leak, black horizon, overbright wash, UI obstruction or amenity
     implication; geography and illustrative-claim isolation preserved; dashboard
     legible; reduced-motion/low-power/hidden-tab and 15 s day/sunset/night checks pass.
6. **Track 4 — Website integration readiness (historical; now W1/W2/W3/W6):
   functioning listing website, shortest
   path to real listings with usable fallback, bounded opening work.**
   - Runs concurrently from now (full contract in P4 below), not after a serial P2
     queue: connect the real product to real server listings/pricing and keep its
     current application as usable fallback so the listing website functions as soon
     as possible. Opening work is bounded to the P3 contract and must not delay real
     listings or become an open-ended polish loop. Preserve data accuracy, precision
     wording, EN/ES and fallback; no deploy or spend without separate owner approval.
   - *Acceptance:* real server listings/pricing reachable through the working listing
     website with usable fallback, bounded opening, data/route parity and no
     console/page errors; P4 regression gates below.
7. **Shared integration and one combined visual/performance checkpoint.**
   - Integrate all tracks into one coherent scene/clock/ordering (visibility,
     brightness, motion balance, no additive clutter) and run **one** combined
     checkpoint using the existing P2/P1 harnesses: stationary ordinary three-camera
     15 s day/sunset/night comparisons against P1 with the normal dashboard,
     per-system isolate/off deltas and baseline preservation (P1 accepted baseline,
     P2A parity, canopy/roof/near-V2 density, zero console/page errors), cost/
     frame/bytes/draws/triangles/texture memory, collector compatibility, dashboard
     data isolation, reduced-motion/low-power/hidden-tab freeze/settle, and full-screen
     real-phone validation (required for the first standard; does not block local
     work; mark **UNVERIFIED** until actually run on a real phone). Fix failed gates,
     not aesthetic polish rounds; no further improvement treadmill. No new spend or
     deploy.

**Preserved constraints:**

- **Geography:** keep the actual Tulum world, coastline, roads, archive water paths and
  city bounds. No invented routes, geography or listing details; free turn, tilt and
  traversal stay within the actual city. No scraped maps, generated geographic backdrops
  or street-level downloads.
- **Illustrative details:** artistic rooftop pools, palapas, mallas and shade structures
  remain generic artistic urban decoration seeded deterministically from building ids,
  never verified amenities or listing data. Preserve `manifest.shared.roof.claim`, zero
  rooftop-amenity terms in listing facts/cards/compare rows/snapshot data/media alt/
  tooltips, no prop attached to the listing ring/pin and no derivation from listing ids,
  selected area, camera pose, snapshot rows or tenant/site data. Night lights of
  terraces/pools are illustrative only, never property amenities.
- **Dashboard:** keep the approved P02 Unfolded dashboard, EN/ES copy, snapshot values,
  geographic strip and legibility. Relocating the centre asking price must preserve
  dashboard data, selection semantics and claim isolation; listing data stays independent
  of world animation. Listing precision remains unknown/approximate area: frame the known
  area and label “Location precision unknown — not a rooftop point”.
- **Power and reduced motion:** reduced motion freezes motion and goes to the settled
  composition; hidden tabs have zero animation; any approved ambient loop is capped at
  ≤30 fps and paused for reduced motion/low power; rest semantics remain explicit and
  verified. Respect power state for every new motion layer.
- **No spend/deploy:** no paid generation, deployment, preview update, migration,
  product change or new asset purchase.
- **No improvement treadmill:** advanced WebGPU or other experiments only after a
  working listing website and the first Riviera Maya standard exist; one combined
  checkpoint, fix failed gates rather than repeated polish rounds.

**Evidence and combined checkpoint:** capture stationary ordinary three-camera 15 s
comparisons with the normal dashboard at day, sunset and night against P1 (three
approved perspectives above), plus per-system isolate/off deltas so each track's cost
and visual contribution is attributed and the P1 accepted performance baseline is
preserved. Review at the single combined checkpoint; stop and fix only regressions in
geography, illustrative details, dashboard legibility, data accuracy or power/reduced-
motion behaviour. Re-check cost, frame-time, hidden-tab and reduced-motion behaviour;
compare matched P1 metrics and preserve canopy/roof density and near-V2 detail. Store
the combined checkpoint evidence in a clearly named subfolder under
`experiments/miniature/v4/city/evidence/p2-living-world/` (P2A lives in `p2a/`; the
completed local foundation revision stays under
`experiments/miniature/v4/city/evidence/p2-revision-1/`) and update this plan/resume
block; never overwrite frozen P1/R4 or historical evidence. Full-screen real-phone
validation is required for the first standard but does not block local work; do not
use Chromium-only assertions as physical-device proof — label unavailable physical-
device checks **UNVERIFIED**.

**Files and evidence:** `runtime/main.mjs` (ocean/sky/lighting/clock and world motion),
`runtime/index.html` and `runtime/locations.mjs` (side panel/phone sheet, free 360°
turn, tilt and traversal within the actual city; foundation revision evidence in
`experiments/miniature/v4/city/evidence/p2-revision-1/` and P2A `experiments/miniature/v4/city/evidence/p2-living-world/p2a/`); archive path sources
`work/ocean.json`, `work/roads.json` / existing runtime geometry; evidence for the
combined checkpoint under `experiments/miniature/v4/city/evidence/p2-living-world/`
with the required stationary ordinary three-camera 15 s day/sunset/night comparisons
against P1, per-system deltas, reduced-motion and hidden-tab checks, and frame/bytes
deltas. Live test-preview URL:
https://costa-atlas-city-9f5a4a.weareheadless.workers.dev/ — redeployed twice since R4
and currently serving the **rejected original P2 build** (not R4, not current local
reopened foundation work); live proof at
`/home/admin/.cache/opencode-tmp/opencode/city-v4-p2-9f5a4a-live-proof/REPORT.md`
(140/140 assets match P2 staging). `evidence/round4/live/` is historical R4 live
evidence only. Do not deploy or treat live as current local work.

**Dependencies:** P1 accepted baseline and frozen R4; existing licensed local sea/sky/
road assets and clock conventions; P2 runtime files; P1 measurement harness for matched
comparisons; local review/P2 servers and existing evidence tools; named physical device
if claiming device proof (otherwise mark UNVERIFIED).

**Approval boundary:** subtle P2A is accepted as the foundation; all listed
first-standard items are authorised now in the 4 concurrent tracks, local Tulum first.
Their result is one combined visual/performance checkpoint after shared integration,
not repeated per-pass visual reviews or polish rounds. The owner still separately
approves any density/V2-character trade-off, new spend, deployed preview update,
product change, verified-Tulum rollout or P6 regional work. Full-screen real-phone
validation is required for the first standard and does not block local work.

### P3 · Bounded progressive opening on every visit, immediate control, optional flight, reduced motion

**Disposition (18 Dec 2026):** the opening contract now runs in W3; the standalone P3 gate is retired.

**Goal:** keep the opening bounded while making it a continuous arrival above the same
runtime on every normal visit including warm loads, without blocking content,
delaying the functioning listing website or test-hiding a stall. Opening work is
bounded to this contract and must not become a repeated polish loop.

**Acceptance gates**

- Start the full opening on every normal visit including warm loads; overlap assembly,
  download and camera preparation; no artificial timer to occupy fast connections.
  Initial approach completes within 1.76 s once started; the longer directed exploration
  shot is optional and not a blocking intro. Controls, selection and content work
  immediately.
- Input takes priority: settle visible clusters, redirect from the current pose and
  suppress further construction animation. Reduced motion gets the settled composition
  with no automatic travel or sway. Network stall holds a coherent broader view with
  usable content; never fly into missing scenery, blank the screen or replay the reveal
  on late arrivals. Failure retries individual bundles within a limit, retains the last
  coherent view and offers retry; failed WebGL leaves the property journey usable.
- Camera and opening follow [Flight direction](ATLAS_FLIGHT_DIRECTION.md): one unbroken
  ground-led shot, no interior waypoint pause or zoom-only exit; full opening on repeat
  visits; deliberate gestures retain control; finite end with no idle camera loop.
  Endpoint suites cannot approve motion: record the complete shot in real time on desktop
  and 390 px from navigation, check continuity, actual pin visibility and early/late
  destination changes, plus warm revisit, deep links, EN/ES and interruption.
- Re-run P1 startup/motion/cost/reliability gates; preserve R4 density and P2 ambient
  rules.

**Files and evidence:** `runtime/main.mjs` (assembly/transitions/input priority),
`runtime/locations.mjs` (camera contract/tour), `tools/proof.mjs` and recording harness
(existing R3 motion tools are historical; make a new R4-current recorder), `docs/ATLAS_FLIGHT_DIRECTION.md`;
planned evidence under `experiments/miniature/v4/city/evidence/p3-opening/` with full
real-time desktop/phone films, pose/frame telemetry, interruption and reduced-motion
captures.

**Dependencies:** P1 budget/harness and P2 world state; approved flight direction.
Opening work is bounded and runs within the website integration readiness track.

**Approval boundary:** uninterrupted desktop and phone films plus matched opening
on/off evidence are reviewed at the combined checkpoint / website readiness gate, not
as an open-ended sequence of polish rounds. No weakened historical timing assertion is
evidence of visual success; the current app remains the usable fallback.

### P4 · Website integration readiness — shortest path to real listings with usable fallback in the real app

**Disposition (18 Dec 2026):** replaced by W1 (conventions/adapter/assets), W2 (working Tulum browse/filter/dashboard/detail/SSR), W3 (opening/SEO/enquiry/recovery) and W6 (production data connection in parallel when step 11 is available). Historical wording that waits for real server listings before the front works is superseded: W1/W2 use the internal presentation adapter over the local reconstructed 286; real server data remains W6. No second renderer.

**Track 4, historical wording (superseded by W1/W2/W3/W6); original priority:
functioning listing website ASAP.** Bind
the approved Unfolded dashboard to one persistent V4 Three.js camera and scene inside
the product, using real server listings/pricing and keeping the existing app as usable
fallback. This runs in parallel with the three world tracks (not after a serial
P1–P3 queue), delivers the shortest path to real listings with a usable fallback, and
keeps opening work bounded. It also completes persistent Three.js integration evidence
for the combined checkpoint.

**Acceptance gates**

- One persistent camera, scene, light rig and render loop; no second renderer painting
  competing buildings. Same-page browsing, scroll selection, desktop and phone sheet,
  back navigation, accessible keyboard/controls and the approved R7 beacon/veil reveal;
  protect day/night state across selection and history. Preserve direct links and
  history/unfold behaviour; free zoom alone does not change the comparison population.
- Listing precision stays unknown/approximate area: frame the known area, label it and
  never imply a verified rooftop. Preserve “Location precision unknown — not a rooftop
  point”.
- Real server-side listings and pricing, not the standalone P02 `snapshot.json`: complete
  published populations, published starting asks with “From” semantics where applicable,
  priced/total coverage, missing reasons, exclusions, source date, one FX snapshot and
  correct EN/ES labels. Reuse and test
  [`focus-metrics.ts`](../front/src/designs/atlas/lib/focus-metrics.ts); never treat
  missing prices as zero, never take a median of medians or mix incompatible currency/
  periods. Keep listing data independent of tile readiness; stale responses dropped by
  revision; unknown/missing geography shown honestly.
- Fallback remains the current app and usable HTML/still: missing optional asset disables
  only its upgrade; WebGL unavailable/lost keeps property content and selection usable
  and offers retry/fallback without changing routes or data. Keep the prior front and
  immutable assets together. No production cutover implied.
- Regression gates: matched desktop/phone P1–P3 journeys with dashboard open and hidden,
  EN/ES, day/night, reduced motion, network interruption, context loss/restore, matched
  metrics against current app and server data, bytes/draws/memory budgets, no leaked
  animation or renderer, title/description/route parity.

**Files and evidence:** product code anchors under `front/src/designs/atlas/`:
`pages/Explore.astro`, `components/Region.astro`, `components/Workspace.astro`,
`components/Map.astro`, `components/Photo.astro`, `lib/workspace.ts`,
`lib/workspace-state.ts`, `lib/focus-metrics.ts`, `lib/focus-layout.ts`,
`lib/focus-view.ts`, `lib/map-client.ts`, `lib/reveal.ts`, `lib/clock.mjs`,
`lib/sun.mjs`, `lib/sea-layer.mjs`, `lib/trees-layer.mjs`, shared world adapter
`lib/world-shared/`; standalone V4 source/snapshot in `experiments/miniature/v4/city/`;
planned integration evidence under `docs/evidence/atlas-v4-integration/` (or an agreed
equivalent) plus P1–P3 evidence refreshed against the integrated build. Any front
dependency/package change requires explicit owner approval; do not install packages as
part of planning.

**Dependencies:** P1 accepted baseline; product server data/API contract and
server-side FX snapshot access; existing Unfolded/R7 components; approved Three.js
dependency path. Opening work is bounded and concurrent.

**Approval boundary:** at the one combined checkpoint / website readiness gate, the
integrated experience is compared with the current app at region, city, neighbourhood
and property before deciding broader coverage, migration, rollback or release scope.
The usable fallback and real server listings must work before any website release.
No migration, production cutover, deployment, tenant configuration or spend without
separate approval. Advanced WebGPU/other experiments only after the working website
and first standard; no further improvement treadmill.

### P5 · Verified Tulum acceptance on desktop and a real phone (first Riviera Maya standard)

**Disposition (18 Dec 2026):** acceptance scope now W4 (integrated Tulum on a real full-screen phone in iOS Safari + desktop); 36/36 local software gates are not a device pass.

**Goal:** verify the complete integrated whole-Tulum experience on desktop and a named
physical mid-range phone after the working listing website and combined checkpoint;
this is the first standard before any separately authorised regional work. Full-screen
real-phone validation is required here and does not block local work; mark it
**UNVERIFIED** until actually run.

**Acceptance gates:** complete City → Neighbourhood → Listing and reverse plus free
pan/zoom 32–3600 m and street-free constraint; R4 jungle/roof density and artistic-claim
isolation preserved; real server listings/pricing and Unfolded dashboard same-page,
EN/ES, R7 approximate-area reveal, deep links/back history, accessible controls and
fallback all pass; startup ≤3.5 s, 30 fps without density loss, cost/reliability gates
from P1–P3 repeated on the integrated build on desktop and real phone (5 cold + 5 warm
starts, throttled/interrupted network, failure/context-loss recovery, reduced motion,
hidden tab); all 4 track items verified together (land traffic/scooters and vehicle
lights/time activity, multiple boats with wakes and flocking birds, animated rooftop
details, streetlight network, moving headlights/taillights, time-dependent activity,
improved windows) with per-system deltas and preserved baselining; complete journey
visual review, not endpoints only. One combined checkpoint, not repeated polish rounds.

**Files and evidence:** consolidated acceptance report/recordings under the agreed
evidence directory (planned `docs/evidence/atlas-v4-acceptance/`), linked from this plan
with device, build/data hashes, raw metrics, films/stills, verdicts and any explicitly
UNVERIFIED items.

**Dependencies:** P1–P4 accepted and integrated; real phone and desktop hardware.

**Approval boundary:** owner acceptance of full Tulum. Acceptance does not itself
authorise deployment, migration or regional expansion.

### P6 · Regional expansion — only after separate approval, same standard

**Disposition (18 Dec 2026):** replaced by W5 (regional pipeline preparation only; generation/rollout require separate explicit approval). Not authorised.

**Not authorised; do not start.** Requires successful P5 verified-Tulum acceptance
plus a separate explicit owner approval covering scope, evidence, assets, cost and
rollout, and must use the same Riviera Maya standard. Advanced WebGPU/other
experiments begin only after the working listing website and first standard exist; no
further improvement treadmill. Regional expansion is inheritance, not a per-region/
per-tenant code path: no tenant config keys, flags, env vars, release steps or rollout
lists; only identity/isolation/externally issued mappings are tenant-specific. Never
begin a region-wide bake to answer a corridor or local question.

## Measurement and stop rules

These are measurement guards and stop rules, not reported results. P1 owner acceptance
is the six-year-old iPhone small embedded test only; old hard gates that conflict with
that accepted scope are retired. Measure from navigation start including real network
and shader work; label unavailable checks **UNVERIFIED**, not pass. Local
software-renderer (SwiftShader) captures are diagnostic/correctness evidence only.

| Check | Guard |
|---|---|
| Cold opening | Report visible scene, meaningful geography and usable experience separately; P1 accepted evidence is warm median 900 ms on the six-year-old iPhone small embedded test; full-screen and cold-start checks remain **UNVERIFIED** until W4 |
| Motion | Report median/p95 frame times, longest freeze, dropped frames and full recording; P1 accepted evidence is 303 renders over 7.829 s on the six-year-old iPhone small embedded test; full-screen remains **UNVERIFIED** |
| Cost | Report transferred bytes before interaction and for the full route, decode/upload time, draws, triangles, texture memory and peak residency; compare matched map-only deltas |
| Reliability | Repeat the round trip five times; bounded residency, no duplicate assets, restored context, no hidden-tab animation; delayed/failed tile and mid-flight redirect survive with retry |
| Coverage | P1 accepted scope is the six-year-old iPhone small embedded test only; full-screen real phone (iOS Safari), desktop, other devices and throttled/interrupted-network runs are **UNVERIFIED** unless separately tested (W4) |
| Combined world | 36/36 local gates PASS is Chromium headless + SwiftShader software-only diagnostic, not device acceptance; real iOS Safari/GPU/full-screen remain **UNVERIFIED** until W4 |
| First standard | Active sequence is W1–W7 (W1/W2 next; documentation first): W1 conventions/adapter/same-site assets; W2 working bilingual Tulum browse/filter/dashboard/detail/SSR; W3 opening/SEO/enquiry/recovery; W4 real full-screen phone/Safari + desktop acceptance; W5 regional preparation only (separate approval); W6 production data connection in parallel when agreed step 11 is available; W7 managed-site recovery/staging/launch. Full-screen real-phone validation is required for W4 and does not block local work; no speculative polish; advanced WebGPU/other experiments only after the working website and W4 |
| Preserve | R4 visual approval, P1 accepted baseline, per-system deltas, canopy/near-V2 density, jungle/roof character, geography, illustrative-detail isolation, dashboard, power/reduced motion, approximate-area listing precision, data accuracy, no street-level downloads and no spend/deploy without approval |

Documentation lands before W1/W2 implementation. Fix failed gates only; no speculative
polish. Re-measure data counts at every preview and record the date instead of copying
older figures. If the opening is late, reduce critical bytes, shadow work or initial view complexity
within the bounded opening contract. If the reveal reads as a loading grid, change
choreography once rather than polishing repeatedly. If exploration exposes
replacements, fix identity and prefetch. If speed requires losing V2 character or R4
density, stop and present the trade-off. Prioritise the shortest path to real listings
with a usable fallback over further world polish. Do not begin region-wide work to
answer a single-corridor question, and do not start advanced WebGPU/other experiments
before the working website and first standard exist.

## Handoff protocol — fresh session, no chat history

1. Read the **Resume block**, the **Active delivery sequence — W1–W7**, and the
   **Next preview acceptance journey** first. Treat the working repo, remeasured
   counts and evidence as truth over stale prose. Distinguish history from
   current state: R4 under `evidence/round4/` (including `round4/live/`) is the
   frozen visual reference and historical live proof; P1 under
   `evidence/p1-performance/` is the accepted performance baseline for the
   small embedded iPhone test only; the live URL has been redeployed twice
   since R4 and still serves the rejected original P2 build (140/140-asset live
   proof in
   `/home/admin/.cache/opencode-tmp/opencode/city-v4-p2-9f5a4a-live-proof/REPORT.md`);
   foundation `evidence/p2-revision-1/`, P2A `evidence/p2-living-world/p2a/`
   (owner-accepted subtle foundation) and combined
   `evidence/p2-living-world/combined/` (36/36 local Chromium/SwiftShader gates
   only) are all local and not deployed. Existing front read-path proof lives in
   [README.md](evidence/atlas-website-readiness/README.md) and hosting facts in
   [WEAREHEADLESS.md](evidence/atlas-website-readiness/WEAREHEADLESS.md).
2. Inspect `git status`/diff before editing, preserve pre-existing dirty/frozen
   files, make only task-scope edits, and do not commit unless the owner asks.
   Do not edit `/CICERO`, `/SOCIAL/...`, `/MCP`, `/srv/content-platform` or
   other protected paths (read-only inspection only).
3. Execute **W1/W2 next, documentation first**: W1 written reconciliation with
   the platform lead + internal presentation adapter (local reconstructed 286
   now, bundled EmDash later) + unified same-site lifecycle/assets for the
   combined Three world; then W2 working bilingual Tulum browse/filter/price
   coverage dashboard + selection, real detail, approximate/no-pin, preserved
   camera/filters/history and SSR fallback. Then W3 opening/interruption,
   responsive, SEO/404s, controlled enquiry test only, recovery; W4 real
   full-screen phone (iOS Safari) + desktop acceptance; W5 preparation only
   (separate approval); W6 production data connection in parallel when agreed
   step 11 is available; W7 managed-site recovery/staging/launch gates.
   Orchestrator constraint: **orchestrate only**; delegate implementation and
   verification to model **`opencode-go/deepseek-v4.1-flash`**. **Zero spend**;
   **no deploy**, publish, domain switch, preview update, migration or commit
   without explicit owner approval. **No speculative polish**; fix failed gates
   only. Shared source credential (one per source, tenant checked), unsettled
   contract, no separate hosting/app/Worker, no bypass.
4. For any preview/acceptance run record: date/time, stamp/build/runtime hashes,
   data source (local reconstructed 286 vs bundled EmDash) and remeasured
   counts, switches and URLs, viewport/device/DPR/locale/units, raw results,
   preserved R4/P1/P2A baselines, regressions and anything **UNVERIFIED**. Store
   new evidence under the agreed `docs/evidence/atlas-website-readiness/w<N>/`
   subfolder (documentation-only evidence may stay in the existing readiness
   files); never overwrite frozen P1/R4 or historical combined evidence.
5. Update this document on handoff: rewrite the Resume block’s active step,
   local vs deployed state, completed decisions, precise next action,
   evidence paths and owner gates; update W step status and links; retire
   obsolete gates instead of leaving contradictions; verify markdown links
   resolve. Record deployed state by URL, build/manifest hash and evidence path,
   never transient Worker IDs; label historical vs current live. Keep counts
   dated and remeasured.
6. A handoff is complete only when a fresh session can open this file, find the
   exact next W step, owners/dependencies/gates, files, commands/switches,
   preview journey and stop conditions without prior chat. If an owner decision
   is needed, state the plain-text question and end the turn rather than
   assuming approval.

## Retained engineering constraints and historical record

These constraints remain binding; earlier active backlogs have become historical record,
not parallel work.

- **Offline and identity:** one projected metre grid and local tile origins; extract
  across archive boundaries with margin; reconstruct split footprints; stable owner and
  full bounds; join roads/shorelines at shared edges; deduplicate trees by archive
  identity; no clipped roofs/branches. Derive species, tint, roof tone, architectural
  family and placement from stable world IDs, never local list order, batch count,
  camera distance or download order. Versioned manifest with source/kit hashes,
  coordinates, bounds, errors by detail level, byte sizes and content hashes; rebuild
  changed tiles only; reject mixed versions; shared textures/prototypes load once.
- **Runtime:** one camera, scene, light rig and render loop; prioritise visible overview,
  destination, predicted path, then neighbours; decode off main thread; bounded
  concurrency/uploads; cancel stale work; pin visible coverage/return path; evict by
  measured CPU/GPU bytes; projected-size LOD with separate enter/exit thresholds; keep
  coarse coverage until refinement is ready; no grey proxies or paint swaps; broad
  contact shading; expensive shadows only in foreground; pause hidden tabs; restore from
  manifest after context loss; no unbounded residency.
- **Opening and motion:** download in tiles, reveal in geographic clusters with one
  shared clock and stable cluster offsets; full opening each normal visit including warm
  loads; assemble/overlap without timer padding; controls/content immediately usable;
  input priority settles clusters/redirects from pose and suppresses construction;
  reduced motion settled with no auto travel/sway; hold coherent broader view on stall;
  retry bounded bundles and keep last coherent view; no fly into missing scenery or blank
  screen; failed WebGL leaves property usable. “Cinematic” means a directed continuous
  shot, not independently eased moves; full-shot recording and actual pin visibility are
  required.
- **Repair contract and archives:** `experiments/miniature/v4/repair/` remains read-only;
  roads all-up, openings clearance and tree clearance are re-verified in R4
  (`verify-dist.json`, `verify-repair.json`, `verify-forest.json`); the forest volume is
  an offline canopy model from retained-tree clusters plus land-cover-constrained infill,
  not per-tree photogrammetry; painted ground remains overview quality with understory
  darkening; no street-level downloads.
- **Historical evidence (preserve untouched):** round-1 `evidence/final/`,
  `evidence/journey/`, `evidence/motion*`; round-2 `evidence/round2/` and
  `evidence/round2-snapshot/`; round-3 `evidence/round3/` and
  `evidence/round3-snapshot/`; round-4 `evidence/round4/`, `evidence/round4-snapshot/`
  and `evidence/round4/live/` (historical R4 live proof, not current live); rejected
  original P2 candidate `evidence/p2-living-world/` (top-level files; preserved); completed
  local P2 foundation revision `evidence/p2-revision-1/` (owner-waived preview, not
  deployed); P2A living-world package `evidence/p2-living-world/p2a/` (owner-accepted
  subtle foundation, not deployed); combined P2B/P2C living-world checkpoint
  `evidence/p2-living-world/combined/` (36/36 local software gates; not deployed; kept
  as the combined local input to W1/W2/W4); website readiness evidence
  `docs/evidence/atlas-website-readiness/README.md` and `WEAREHEADLESS.md` (local
  projection read-path proof, hosting facts and W1–W7 crosslinks); roof-kit
  `experiments/miniature/v4/roofs/` and `HANDOFF.md`. Earlier plans (`ATLAS_WORLD_AND_DASHBOARD_PLAN.md`,
  `ATLAS_CINEMATIC_WORLD_BUILD.md`, `ATLAS_IMMERSIVE_EXPERIENCE_PLAN.md`,
  `ATLAS_LIVING_COAST_IMPLEMENTATION_PLAN.md`, `ATLAS_ALIVE_PLAN.md`/other deleted or
  archived notes) are historical references only. Do not revive them as active backlogs.
  `docs/ATLAS_V4.md` is the sole active plan; its active sequence is W1–W7.
- **Working agreement:** one plan, one active step (W1/W2 next), one review package per
  gate. Keep source, licences, locked fixtures, decisions and evidence; keep generated
  builds and repeat captures out of version control; preserve old site/previews until
  explicit replacement approval. Update this document with decisions and evidence links;
  record acceptance checks and what they showed. Do not start another competing plan.
  No speculative polish; documentation first; no deploy, publish, commit or spend
  without explicit owner approval.
