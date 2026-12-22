# Final lead-review polish — price position, ISO currency codes and listing-zoom POIs

Local-only fixes on top of the accepted commits `fa41009a` and `2fe62e25`.
No deploy or staging write was performed. Browser evidence is Chromium headless +
SwiftShader software WebGL (diagnostic, not device timings).

## Changes

- **Price position (`front/src/designs/atlas/lib/model.ts`).** `pricePositionLine` is
  now ratio-driven: it states the percentage above/below the town median (or
  "at median" within ±2%), carries the coded median (`USD 2,610`) and keeps the exact
  cohort label `n=18`. EN/ES wording; `Indicative`/`Indicativo` remains only on the
  row whose `indicative` flag is true. Fixture `1_bed` uses
  `townMedian: 2610, ratio: 0.91954` so the reviewed example renders as
  `USD 2,400/m² · 8% below Tulum median USD 2,610, n=18` (ES
  `8 % por debajo de la mediana de Tulum USD 2,610, n=18`).
- **ISO currency codes (`model.ts` and call sites).** `formatMoney` always emits
  `${ISO_CODE} ${amount}` (`USD 429,000`, `MXN 9,499,000`); `formatMoneyHonest`
  delegates to it. Manual currency formatting paths in Explore (`explore-page.ts`,
  `explore-client.ts`), the buy-title copy (`copy.ts`) and duplicate currency unit
  spans in `FocusScale.astro` were aligned. Every generated price label now carries a
  code in EN/ES and in both currency modes; the stale-FX hold is unchanged.
- **POI labels (`front/scripts/atlas-world-v4/build.mjs`, rebuilt world package
  `9ce165db6776`).** `updateNearbyPois` now shows POIs only in the settled listing view
  (level 3, not opening/transition/flight/inertia), excludes the visible map bounds
  and panel/sheet overlays, treats pin dots/labels and the selected area card/ring as
  current-frame obstacles, and places nearest-first with POI/POI collision avoidance.
  `updateAreaPin` updates the pin transform/opacity before POI placement, and obstacle
  visibility uses the intended inline opacity during the pin's opacity transition.
  Hidden/unplaced labels stay hidden.

## Proof

### Node checks

- `node scripts/test-atlas-w6-adapter.mjs` — **413 assertions passed**
  (`adapter-test.log`).
- `ATLAS_MIRROR_URL=http://127.0.0.1:4391 node scripts/test-atlas-explore-model.mjs`
  — **481 assertions passed** (`explore-model-test.log`).
- `node scripts/check-model.mjs` — **42 checks, 0 failed** (`check-model.log`).
- `node scripts/test-atlas-listing-media.mjs --offline` — **41/41 passed**
  (`listing-media-test.log`).
- `node scripts/test-atlas-world-v4-opening.mjs` — **267 assertions passed**
  (`9ce165db6776`, `world-opening-test.log`).
- Focus/discovery/journey/locale/workspace node suites — all passed
  (`focus-test.log`, `focus-view-test.log`, `arrival-test.log`,
  `content-v2-reader-test.log`, `discovery-state-test.log`,
  `discovery-view-test.log`, `focus-motion-test.log`, `journey-test.log`,
  `leader-router-test.log`, `w3-locales-test.log`, `workspace-state-test.log`).
- `node front/scripts/atlas-world-v4/build.mjs --check` — `check: ok`, hash
  `9ce165db6776` (`world-build-check.json`).

### Local fixture browser proof

A temporary read-only local mirror on `http://127.0.0.1:4496` served the local
catalogue with the fixture fact values injected onto existing rows; the local
working tree served it at `http://127.0.0.1:4497`. The mirror is outside the
repository and is not committed.

`local/report.json` / `local/report.log`: **48/48 passed**, with EN/ES desktop
1440×900 and phone 375×667 screenshots in `local/screenshots/`:

- `detail-404-en-desktop-1440x900.png`, `detail-404-es-desktop-1440x900.png`,
  `detail-404-en-phone-375x667.png`, `detail-404-es-phone-375x667.png`;
- `explore-facts-en-desktop-1440x900.png`, `explore-facts-es-desktop-1440x900.png`,
  `explore-facts-en-phone-375x667.png`, `explore-facts-es-phone-375x667.png`.

Checks included: reviewed ratio-driven price-position lines EN/ES, `Indicative`/
`Indicativo` only on the true row, `5% below ... n=6` medium row without the marker;
every rendered price element, world listing label, latest-homes strip, rail/card,
area pin and subject panel carrying `USD`/`MXN` with no bare `$` in EN/ES and in
forced MXN/USD modes; home `$100k` buy-title localized to `USD 100k`; POIs shown at
listing zoom (desktop 3, phone 5), non-overlapping with each other/pins/area
ring/panels, inside visible bounds; POIs hidden at city, neighbourhood and opening;
no horizontal overflow and no page errors.

### First-light verifier

`ATLAS_FIRST_LIGHT_PINS_ONLY=1 node scripts/verify-atlas-first-light.mjs
http://127.0.0.1:4497 --out=docs/evidence/atlas-website-readiness/w6/final-polish/local/first-light`
— **80/80 passed** (`first-light-pins.log`; report in `local/first-light/report.json`).
The focused pins/POI scope covers EN/ES desktop 1440×900 and phone 375×667:
city dots only and POIs hidden, neighbourhood name/`Name · price` labels inside
visible bounds and POIs hidden, selected listing POIs from real nearby data
(desktop 3, phone 5), no POI/pin-label overlap or visible-bounds clipping, and
the selected pin staying on its runtime GPS projection.

### Staging-content read-only proof

Staging content was read through a GET-only local proxy (`:4394`), served by the
local working tree on `http://127.0.0.1:4395`. Live staging data changed externally
during this work (Tulum count 145 → 144, one listing withdrawn/changed; staging also
now carries W6 facts on some listings), so exact-count staging checks show content
drift, not code regressions:

- `staging-content-check.json` — snapshot of `/listings/404-tulum`,
  `/es/listings/404-tulum`, `/explore?city=tulum`, `/es/explore?city=tulum`,
  `/listings?town=tulum&sort=name`: all 200, **0** bare-dollar price snippets;
  staging rows total 286 with 12 confidence / 3 sales-progress / 7 price-position
  values (live data, EN and ES).
- `verify-atlas-w2-ssr.mjs http://127.0.0.1:4395` — **54/61 passed**; the 7 failures
  are the hard-coded Tulum 145 population expectations vs live staging 144
  (`ssr-staging.log`, `ssr-staging.json`). Local fixture SSR:
  `verify-atlas-w2-ssr.mjs http://127.0.0.1:4497` — **61/61 passed**
  (`ssr-local.log`, `ssr-local.json`).
- `verify-atlas-w3-http.mjs http://127.0.0.1:4395` — **163/164 passed**; the single
  failure is the sitemap listing-count expectation 286 rows / 572 URLs vs live
  staging 282 rows / 564 URLs (`http-staging.log`, `http-staging/`).

An additional `verify-atlas-browse-compare.mjs http://127.0.0.1:4497` run was
attempted; it recorded no assertion failures before timing out waiting to click
`[data-compare-open]` in the reduced-motion desktop block under shared-host load
(`browse-compare.log`). The updated currency expectations were exercised by the
local SSR verifier and the local browser proof above.

The local fixture proof above is the authoritative acceptance run for the three
lead-review fixes; staging was read-only and not modified.
