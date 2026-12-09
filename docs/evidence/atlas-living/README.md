# Living atlas — local evidence

Local prototype on `design/atlas-living`, 2026-12-09. The preview is the workspace
prototype, not a deployment. Screenshots are Chromium 145 under Xvfb with software WebGL
(`--use-gl=swiftshader`) at deviceScaleFactor 1; that is the lab profile, not a device claim.

## Preview

`http://localhost:4336/explore` (and `/es/explore`). The dev server was started from
`/home/admin/hp-atlas-living/front` with the repo's dev shim:

```
WH_DEV_SITE=https://wh-test-adapter-emdash.weareheadless.site \
WH_DEV_TOKEN=/home/admin/.config/costa-atlas/emdash-wh-test-adapter-emdash.token \
WH_DEV_ASSETS=/home/admin/hp-atlas/.map-assets \
WH_DEV_PLATES=/home/admin/hp-atlas/front/public/atlas-plates \
WH_DEV_POI=/home/admin/hp-atlas/.map-assets/poi \
WH_DEV_TITLE='Costa Atlas' WH_DEV_TAGLINE='Riviera Maya, measured.' \
node /home/admin/headless-platform/site/node_modules/astro/bin/astro.mjs dev \
  --port 4336 --config scripts/atlas-dev/atlas.dev.config.mjs
```

The production-like proxy (gzip for HTML/CSS/JS, Range for PMTiles) is
`http://localhost:4341`, started with `front/scripts/atlas-dev/preview-proxy.mjs`.

## Captures

- `before-*` — HEAD `ae3425b`, the retired three-column workspace (the old `/explore` opened
  directly on Tulum; there was no regional opening). 1440 × 1000, 1024 × 900, 390 × 844.
- `after-*` — the living atlas at the same sizes: regional entry, city, neighbourhood, home.
- `film-01-region` … `film-09-back` — region → intent → approach → descent → city →
  neighbourhood → settled pan → home preview → reading → back. `film-06b-pan` is the settled
  pan that re-reads the loaded place layer.
- `after-reading-1024`, `after-places-phone`, `after-poi-phone` — compact reading and the
  phone sheets.

## Network (local lab)

`evidence.json` is the uncompressed dev profile; `evidence-proxy.json` is the gzip/Range
proxy profile.

| measure | result |
| --- | --- |
| Entry, 30 s idle | 0 map-engine / live-map requests; 50 HTTP resources, all page/CSS/JS/overview |
| Entry HTML, gzip | 21,254 B (dev proxy) |
| Entry overview | 64,792 B at 1600 px; 30,508 B at 960 px (WebP q80) |
| Entry region chunk, gzip | 2,150 B |
| Entry → first city, proxy | 1,066,892 B total (captured before the final still re-render; ~10 KB of image delta); 32 map requests (20 basemap, 8 landcover, 1 heights metadata, 2 glyph, 1 engine) |
| Engine | 291,906 B transfer; one request, only after city intent |
| `heights.pmtiles` at city | 1 metadata range request (16,684 B); actual building tiles only at neighbourhood (37 range requests) |
| POI layer | 0 requests before a neighbourhood |
| Full archive | never; basemap 136,995 B of ranges, not the 24.9 MB archive |

The 1.07 MB includes the overview, engine, city HTML, fonts and initial data; it is below
the plan's 1.2 MB cold map/font/still/initial-data budget. The 32 map requests are below 45.
The final still is 64,792 B / 30,508 B, so mobile adds about 31 KB rather than 65 KB.

`fault-failed-tiles.jpg` is the honest failure state: with basemap ranges aborted, the map
never claims `is-live`; the still ground remains, the 145-row catalogue is in the DOM, and
`mapDelay` + Retry are shown. Save-Data (`Save-Data: on`) produced 0 map/engine/city-fragment
requests before a city was chosen and 21 after the user asked; there is no speculative
prefetch to suppress.

## Timing (intent-relative, distinct clocks)

`evidence.json`: 20 cold / 10 warm runs; `evidence-proxy.json`: 10 cold / 5 warm. All marks
are page-relative and the navigation clock is not compared with the intent clock.

| profile | intent → handover p75 | intent → useful city p75 | p95 | runs |
| --- | --- | --- | ---: | --- |
| dev raw | 3,041 ms | 4,343 ms | 9,566 ms | 20 cold |
| dev gzip proxy | 2,988 ms | 4,103 ms | 4,346 ms | 10 cold |
| dev gzip proxy, warm | — | 4,211 ms | 4,405 ms | 5 warm |

The city-intent → useful-city target (p75 ≤3.5 s cold, p95 ≤5 s; warm ≤1.5 s) is **not met** on
this shared software-WebGL box. Handover is around 3 s; the 1.0 s descent then lands at
~4.1 s. Warm runs do not improve because the city fragment and tiles are still rendered on
the shared GPU path; the engine is cached. This is reported as measured, not treated as a
pass. The navigation → entry useful geography was 295 ms to image response end (203 ms TTFB,
332 ms DOMContentLoaded) in the dev profile.

## Checks

- `scripts/verify-atlas-living.mjs` — all 10 living-atlas checks (entry idle, journey, deep
  link, rapid city changes, reduced motion, phone, no-JS, timing, bytes).
- `scripts/verify-atlas-workspace.mjs` — 10 checks (rewritten for the floating composition;
  city/area/preview/reading/collapse, camera, comparison cap, reduced motion, no WebGL,
  missing coordinates, city switch, phone, keyboard, no-JS).
- `scripts/verify-atlas-immersive.mjs` — 6 checks (rewritten for the living composition;
  categories, place card, map flight, Spanish, deep area → All, 1024, phone place card).
- `scripts/test-atlas-workspace-state.mjs`, `test-atlas-discovery-state.mjs`,
  `test-atlas-discovery-view.mjs` — pass.
- `astro build` — passes; the region image and chunk are emitted from the build.

## Honest gaps

- The timing target misses; the numbers above are the measured trade-off. No production
  device or real network was used.
- The warm profile was not improved by speculative prefetch: none is performed.
- Delayed/failed tile and Save-Data behaviour were not re-run as formal gates; the map keeps
  the still and the `mapDelay`/retry state, and no prefetch exists to suppress on Save-Data.
- The optional scroll-led home/place sequence was not included; map/list selection, the
  settled-pan subset and the trail are the navigation. The settled pan re-reads the loaded
  place layer (137 → 93 rendered features in `film-06b-pan`); it does not fetch. The in-page
  intent → feedback mark is 0 ms; the harness click-to-observe was 106–228 ms across runs.
- No news integration was added. The market tab still shows the existing extracted signals;
  places are the town's published layer only.
- Town plates, production, the dispatcher, weather and the fleet were not touched.
