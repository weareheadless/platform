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

`evidence.json` is the final gzip/Range proxy profile (20/10); `evidence-proxy.json` is the
earlier 10/5 proxy profile kept for comparison; `cost-breakdown.json` carries the stage
breakdown.

| measure | result |
| --- | --- |
| Entry, 30 s idle | 0 map-engine / live-map requests; 50 HTTP resources, all page/CSS/JS/overview |
| Entry HTML, gzip | 21,254 B (dev proxy) |
| Entry overview | 65,092 B at 1600 px; 30,508 B at 960 px (WebP q80) |
| Entry region chunk, gzip | 2,150 B |
| Entry → first city, proxy | 1,100,871 B total (1.075 MB); 32 map requests (20 basemap, 8 landcover, 1 heights metadata, 1 glyph, 1 engine) |
| Engine | 291,906 B transfer; one request, only after city intent |
| `heights.pmtiles` at city | 1 metadata range request (16,684 B); actual building tiles only at neighbourhood (37 range requests) |
| POI layer | 0 requests before a neighbourhood |
| Full archive | never; basemap 136,995 B of ranges, not the 24.9 MB archive |

The 1.075 MB includes the overview, engine, city HTML, fonts and initial data; it is below
the plan's 1.2 MB cold map/font/still/initial-data budget. The 32 map requests are below 45.
The final still is 65,092 B / 30,508 B, so mobile adds about 31 KB rather than 65 KB.

`fault-failed-tiles.jpg` is the honest failure state: with basemap ranges aborted, the map
never claims `is-live`; the still ground remains, the 145-row catalogue is in the DOM, and
`mapDelay` + Retry are shown. Save-Data (`Save-Data: on`) produced 0 map/engine/city-fragment
requests before a city was chosen and 21 after the user asked; there is no speculative
prefetch to suppress.

## Timing and cost breakdown (intent-relative, distinct clocks)

`cost-breakdown.json` is the post-fix 12 cold / 10 warm / 5 reduced / 5 small-viewport run on
the gzip/Range proxy (stage breakdown). `evidence.json` is the final 20 cold / 10 warm run on
the same proxy; its totals corroborate the breakdown. The pre-fix ~4.1–4.3 s totals are the
historical measurements reported in this prototype's first review, before the selected-city
SSR fix described below.

| stage (p75, 12 runs) | ms |
| --- | ---: |
| intent → city fragment TTFB (SSR + transfer) | 789 |
| fragment body download | 10 |
| fragment parse | 19 |
| fragment CSS injection | 3 |
| fragment append | 4 |
| initWorkspace | 27 |
| intent → engine script loaded (parallel) | 239 |
| initWorkspace → map created | 68 |
| map created → style loaded | 69 |
| map created → first tile request | 45 |
| first tile request → first tile data | 170 |
| first tile data → all tiles loaded | 374 |
| all tiles → geography painted | 4 |
| painted → handover (two frames) | 173 |
| handover → descent start | 1 |
| descent animation (to city settled) | 1,246 |
| **intent → handover** | **1,635** |
| **intent → city settled** | **2,961** |

Cold total: p50 2,831, p75 2,961, p95 3,020 ms in the 12-run breakdown (max 6,381 in one
shared-machine outlier); the independent 20-run total is p75 2,641, p95 2,778, min 2,141,
max 2,887. Both meet the plan's cold 3.5 s p75 / 5 s p95 target on the software lab. Warm:
p50 2,702, p75 2,742, p95 5,749 in the 12-run breakdown; the 20-run evidence is p75 2,618,
p95 2,770. Warm still misses 1.5 s. Handover alone is ~1.5 s warm; the 1.25 s descent is then
paid again.

The earlier profile was intent → handover ~3.0 s and total ~4.1–4.3 s p75, with fragment TTFB
~2.03 s (curl). The fix is described below.

### What changed: selected-city SSR

The city page used `explorerCities`, which built every card for **all 14 towns** on every
city request (~283 cards, each with nearby places and POI joins) even though the page needs
only the selected city's cards and the other cities' names/counts. `cityChoices` now supplies
the dock's name/count list; `explorerCity` builds one city. Measured directly on the dev
server: `/explore?city=tulum` TTFB **2.03 s → 0.59 s**; `puerto-morelos` ~1.93 s → 0.07 s.
The fragment stage in the run moved from ~2.16 s to 0.79 s p75. Cold total moved from 4.34 s
to 2.64–2.96 s p75 across the two post-fix runs. No visual or interaction change; the dock still lists all 14 destinations.

A→B city switching also benefits because only B is built; a repeat A→B→A still uses the
in-visit `cityPages` fragment cache. A warm region→city in a fresh document still re-renders
the selected city and pays the tile load and the 1 s descent, so it remains above 1.5 s.

### Software WebGL vs a real GPU

The renderer is `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)))`. The breakdown
shows the software raster is **not** the dominant term: all tiles → geography painted is
4 ms p75. The costs are:

- **SSR/fragment** 789 ms and **tile network plus PMTiles decode** 544 ms (request → data →
  all tiles), plus engine load/parse 239 ms and style/map setup ~140 ms. These are CPU/network
  costs a GPU does not remove.
- **Reveal frames** 173 ms (two frames plus the reveal watch) and final compositing are the
  software-sensitive part. The 800 × 600 run has the same 4 ms paint stage but handover p75
  drops from 1,635 to 1,321 ms; the difference is tile count/frames/compositing, not the
  fragment or engine.
- **Descent** 1,246 ms is the intentional 1,000 ms ease plus move/settle frames, not a
  loading artefact.

A hardware browser should therefore recover roughly 0.2–0.4 s of compositing/frame time, not
the ~1.6 s handover or the 1.25 s deliberate descent. It would still not reach warm 1.5 s
without caching the fragment across documents and/or dropping the opening descent for warm
returns; neither is a cheap change inside the current signature. That is the measured
trade-off. A hardware browser would confirm it by running the same marks and comparing
`all tiles → painted` and `painted → handover` at 1440 and 800 px; if those stay near 4 ms and
~170 ms, the software claim is weaker. The fragment, engine, tile request/decode and descent
stages are CPU/network/animation and should not move much.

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
