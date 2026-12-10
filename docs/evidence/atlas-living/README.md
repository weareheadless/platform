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

- `four-before-*` — commit `f827d9a`, the current composition **before this review round**, at
  1440 × 1000, 1024 × 900 and 390 × 844: flat city, frozen loading still, preview + Read step,
  and the area before a pin selection.
- `four-after-*` — the same four moments after this round: volumetric city settle, creep +
  milestone progress, one-step complete record, and the pin/camera action.
- `after-*` mirrors the new `four-after-*` set; `before-*` remains the original three-column
  baseline and is historical, not the matched comparison for this round.
- `film-01-region` … `film-09-back`: region → intent/progress → approach → descent → 3D city →
  neighbourhood → settled pan → **home record** → record detail → back. `film-06b-pan` is the
  settled pan that re-reads the loaded place layer.
- `after-reading-1024`, `after-places-phone`, `after-poi-phone` — compact reading and the phone
  sheets. The old `film-07-home-preview`/`film-08-reading` were removed: they encoded the
  preview→Read two-step this round retires.

## Network (local lab)

`evidence.json` is the final gzip/Range proxy profile (20/10); `evidence-proxy.json` is the
earlier 10/5 proxy profile; `cost-breakdown.json` is the 12 cold / 10 warm stage breakdown.

| measure | result |
| --- | --- |
| Entry, 30 s idle | 0 map-engine / live-map requests; 50 HTTP resources, all page/CSS/JS/overview |
| Entry HTML, gzip | 21,254 B (dev proxy) |
| Entry overview | 65,092 B at 1600 px; 30,508 B at 960 px (WebP q80) |
| Entry region chunk, gzip | 2,150 B |
| Entry → first city, proxy | 1,330,287 B total (1.30 MB); 50 map requests (21 basemap, 14 landcover, 12 heights, 1 glyph, 1 engine) |
| Engine | 291,906 B transfer; one request, only after city intent |
| `heights.pmtiles` | 12 range requests / 172,590 B for the volumetric city; was 1 metadata request on the flat city |
| POI layer | 0 requests before a neighbourhood |
| Full archive | never; basemap 180,875 B of ranges, not the 24.9 MB archive |

The deeper 3D settle costs about 64 KB of heights data and 18 extra map requests over the flat
city. The result is **1.30 MB and 50 map requests**, over the provisional 1.2 MB / 45-request
budget. The plan's hard cold timing target is still met; the resource overage is the measured
price of keeping the volumes at the landing. Entry deferral is unchanged: zero engine/live-map
requests before intent.

## The four review fixes

1. **Volumetric city settle.** The city frame now targets the city centroid at z14.6 / pitch 54
   (phone z14.35 / pitch 50), not the bounds fit at z12.4 / pitch 44. The descent carries through
   to the scale where the heights extrusion is visible; the landing shows the built core with
   the trail and dock still available, no area or home selected. Tests query rendered
   `buildings` (>100 features at every size); `four-after-city-*` is the settle proof.
2. **Loading creep and honest progress.** On intent the decoded coast starts a 7-second creep
   capped at scale 1.09 (never fake street detail). The bar starts at 5% and moves only on real
   milestones: 30% fragment response, 52% fragment built, 65% engine ready, 80% map ready,
   100% useful geography/live. No timer increments it. The 9 s slow state retains the still,
   the bar and Retry/Continue. Reduced motion skips the creep and the descent.
3. **One selection = complete record.** The compact preview and its Read button are removed.
   A row, map pin, keyboard Enter or phone tap opens the full record immediately (photo, price
   and state, facts, panes, around, comparison) and starts the camera. Close returns to the
   area/city list; reopening the same home restores its record scroll position. The record can
   add to comparison and the tray moves to the free side while reading. The old assertions that
   encoded preview→Read were rewritten; none were deleted.
4. **Visible camera and pin action.** Home selection eases to z16.4 / pitch 56 (phone 15.9 /
   pitch 52) over ~850 ms; area selection to z15.2 / pitch 54 (phone 14.9 / pitch 50) over
   ~750 ms. A selected pin blooms: `listing-grow` expands from 9 px with ~0.94 opacity and the
   `listing-ripple` ring reaches 48 px. Under reduced motion there is a jump to the end state
   and no grow/ripple. Tests sample mid-flight at 1440, 1024 and 390; `four-after-pin-*` shows
   the ring and the moved camera.

## Timing and cost breakdown (intent-relative, distinct clocks)

`cost-breakdown.json` is the 12 cold / 10 warm / 5 reduced / 5 small-viewport run on the
gzip/Range proxy. `evidence.json` is the 20 cold / 10 warm confirmation. Renderer is
`ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)`.

| stage (p75, 12 runs) | ms |
| --- | ---: |
| intent → city fragment TTFB (SSR + transfer) | 734 |
| fragment body download | 10 |
| fragment parse | 16 |
| fragment CSS injection | 3 |
| fragment append | 3 |
| initWorkspace | 24 |
| intent → engine script loaded (parallel) | 214 |
| initWorkspace → map created | 52 |
| map created → style loaded | 47 |
| map created → first tile request | 29 |
| first tile request → first tile data | 163 |
| first tile data → all tiles loaded | 331 |
| all tiles → geography painted | 4 |
| painted → handover (two frames) | 170 |
| handover → descent start | 1 |
| descent animation (to 3D city settled) | 1,136 |
| **intent → handover** | **1,464** |
| **intent → city settled** | **2,649** |

Cold totals: 12-run **p50 2,508, p75 2,649, p95 2,673** (max 2,691); independent 20-run
**p75 2,519, p95 2,682** (min 2,253, max 2,699). Both meet the 3.5 s p75 / 5 s p95 target on
this software lab, with the deeper 3D settle. Warm: 12-run **p75 2,587, p95 2,685**; 20-run
**p75 2,568, p95 2,644**. Warm still misses 1.5 s because the handover alone is ~1.4 s and the
1.1 s descent is then paid again.

### Software WebGL vs a real GPU

- **Not software:** fragment SSR/transfer 734 ms, engine load/parse 214 ms, tile request plus
  PMTiles decode ~494 ms, and the deliberate 1,136 ms descent.
- **Software-sensitive:** painted time is only 4 ms, but reveal frames are 170 ms; the
  800 × 600 handover is 1,455 ms vs 1,464 ms p75 at 1440, so the pixel/frame difference is
  within noise here. A hardware browser should recover roughly 0.1–0.3 s of compositing; it
  cannot remove the SSR, network/decode or descent. Warm 1.5 s would require caching the
  fragment across documents and/or dropping the descent for warm returns — neither is a cheap
  change inside the current signature. That is the measured trade-off.
- A hardware browser should confirm with the same marks at 1440 and 800 px; if
  `all tiles → painted` and `painted → handover` remain near 4 ms / 170 ms, the software claim
  is weaker. The fragment/engine/tile/descent stages are CPU/network/animation.

## Checks

- `scripts/verify-atlas-living.mjs` — **10/10** (entry 30 s idle, 3D city, progress, journey,
  deep link, rapid changes, reduced motion, phone, no-JS, timing/bytes).
- `scripts/verify-atlas-workspace.mjs` — **11/11** (desktop EN/ES one-step record, close and
  reading position, comparison from record, area/city/hood camera travel, pin grow+ripple,
  map-pin click, reduced motion, no WebGL, missing coordinates, city switch, phone, keyboard,
  no-JS including a home deep link).
- `scripts/verify-atlas-immersive.mjs` — **6/6** (categories, place card, map flight, Spanish,
  deep area → All, 1024 camera/reading, phone place card).
- `scripts/verify-atlas.mjs` — **52 runs / 2,775 checks / 0 failed**.
- Pure state/view suites — pass. `astro build` — passes.

## Honest gaps

- The provisional 1.2 MB / 45-map-request resource budget is exceeded: 1.30 MB / 50 requests,
  because the 3D city now needs heights tiles at the landing. The hard cold timing target is met.
- Warm 1.5 s is not met; no budget was lowered or pass claimed. No speculative prefetch exists.
- Real hardware, real device and production Cloudflare range delivery are unverified;
  all captures/timings are Chromium 145 under Xvfb + SwiftShader.
- Delayed/failed tiles and Save-Data were exercised previously (`fault-failed-tiles.jpg`); they
  were not re-run as formal gates this round.
- The optional scroll-led home/place sequence is not included. No news integration was added;
  the market tab uses the existing extracted signals. Town plates, production, dispatcher,
  weather and the fleet were not touched.
