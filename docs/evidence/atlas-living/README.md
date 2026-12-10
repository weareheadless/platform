# Living atlas — local evidence

> **Recaptured on `cam/choreography`.** The plates in this folder were taken again by
> `verify-atlas-living.mjs` after the scroll-camera round: the selected home is now marked by
> the DOM pin that rises out of the ground, not by the paint-side ripple, and the record
> follows the home the journey is passing. That round's own proof — the filmstrip, the pin
> close-ups, the timings and the render counts — is in
> [`../camera-journey/`](../camera-journey/README.md).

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

- `askA-selected-{desktop,compact,phone}.jpg` — map + homes list + complete record at
  1440 × 1000, 1024 × 900, 390 × 844; the current row is marked and the record is narrow.
- `askA-stepped-{desktop,compact,phone}.jpg` — after Next: the record swaps in place, the list
  follows, and the camera has moved.
- `four-before-*` — the previous composition before the last review round; kept as historical.
- `four-after-*` — the last round's four moments (volumetric city, loading, record, pin). The
  current selected-state widths supersede the `four-after-record-*` layout.
- `film-01-region` … `film-09-back` — region → progress → approach → city → neighbourhood →
  pan → home record → record detail → back. `film-06b-pan` is the settled-pan subset.
- `film-approach-01..07` — the moment of intent through the loading state and the live city.
- `film-bloom-01..04` — a settled pan and the staggered photo/price cards appearing.
- `after-reading-1024`, `after-places-phone`, `after-poi-phone` — compact reading and phone
  sheets. `fault-failed-tiles.jpg` remains the honest failure state.

## Network (local lab)

`evidence.json` is the final 20 cold / 10 warm gzip/Range proxy run. `cost-breakdown.json` is
the 12/10 stage run. `bloom-cost.json` is the thumbnail/bloom measurement.

**Profile note (2026-12-10, roofs and ground shade round):** the `evidence.json` captured in
this refresh was measured against the **dev server** (uncompressed HTML and app JS), not the
gzip/Range proxy, so its byte totals are larger than the rows below and are not comparable to
them. The before/after deltas that matter are in `docs/evidence/atlas-roofs/README.md`; both
sides were measured the same way. The rows below keep the previous round's proxy numbers.

| measure | result |
| --- | --- |
| Entry, 30 s idle | 0 map-engine / live-map requests; 50 HTTP resources, all page/CSS/JS/overview |
| Entry HTML, gzip | 21,254 B |
| Entry overview | 65,092 B at 1600 px; 30,508 B at 960 px |
| Entry region chunk, gzip | 2,150 B |
| Entry → first city | 1,356,193 B (1.36 MB); 62 map requests; 18 heights ranges (176,870 B) |
| Engine | 291,906 B transfer, one request, only after city intent |
| Settle-time bloom | 5 image requests, 31,684 B; 5 cards; build 1 ms; 0 map renders during the bloom |
| Bloom payload | 22 photo URLs at a hood, 145 at a city; images are not requested until a settle |
| POI layer | 0 requests before a neighbourhood |
| Full archive | never; basemap 180,875 B of ranges, not the 24.9 MB archive |

The deeper 3D landing and the wider camera vocabulary cost **62 map requests and 1.36 MB**, over
the provisional 1.2 MB / 45-request budget. Entry deferral and the hard cold timing target are
still met; the overage is measured and stated.

## Ask A — the selected state keeps all three surfaces

At 1440 the record is **400 px**, the index **258 px**, and the map keeps ~782 px. At 1024 the
record gives first to **340 px**, then the index to **216 px**, leaving ~468 px of map — the map
is still the largest surface. On a phone the list yields to the 72 svh sheet; Next/Previous in
the record is the way to browse.

- The list remains visible, scrollable and marks the current row while a record is open.
- Clicking another row swaps the record and camera without closing anything.
- The record has static Prev/Next controls, a `n / m` position, and the list scrolls the new row
  into view. Stepping skips homes without a pin rather than pretending the camera moved.
- Stepping keeps the record open, the active reading tab and (where the next record is tall
  enough) the scroll position; focus stays on Next/Previous. Close returns to the area/city.
- The record stays the full record: photo, price/state, facts, panes, around, comparison.

## Ask B — camera vocabulary and pin bloom

- **Region → city:** a slow-in, long-tail crane with a 5° bearing drift and a short settle to
  north, pitch ramping to 54. **Measured approach: 1.76 s p75**, not the requested 2.5–3.5 s.
  A 2.5 s approach measured ~4.0–4.2 s intent → settled, over the hard 3.5 s budget; the
  approach was capped at a 1.4 s target (1.76 s measured) to keep cold at 3.42 s p75. This is a
  stated compromise, not a silent shortening.
- **City → area:** 1.0 s crane to the area centre at z15.2 / pitch 54 (phone z14.9 / pitch 50).
- **Area → home:** 0.85 s dolly to z16.4 / pitch 56; **stepping** uses 0.62 s and replaces the
  in-flight target, so repeated Next is continuous travel.
- **Browsing:** drag and rotate are enabled. On every settled view, up to 5 pins (3 on phone)
  inside the safe area bloom with a 168 × 126 photo and price, staggered by distance from the
  centre. Cards appear 140 ms after `moveend`, capped, and clear on the next movement. Reduced
  motion shows none. A touch, wheel or key press cancels the camera immediately.
- **Measured bloom cost:** 5 requests / 31,684 B; build 1 ms; 0 map renders during the 420 ms
  DOM animation. The thumbnail images are the only extra requests; the photo URLs are already
  in the map payload.

## Timing and cost breakdown (intent-relative)

`cost-breakdown.json`: 12 cold / 10 warm / 5 reduced / 5 small-viewport runs, gzip/Range proxy.
Renderer: `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)`.

| stage (p75, 12 runs) | ms |
| --- | ---: |
| intent → fragment TTFB | 888 |
| fragment body + parse + CSS + append + init | 64 |
| intent → engine loaded (parallel) | 303 |
| initWorkspace → map created | 64 |
| map created → style loaded | 70 |
| map created → first tile request | 51 |
| first tile request → first data | 184 |
| first tile data → useful geography | 314 |
| painted → handover (two frames) | 205 |
| handover → descent start | 0 |
| descent animation → 3D city settled | 1,755 |
| **intent → handover** | **1,777** |
| **intent → city settled** | **3,419** |

Cold: 12-run p50 3,298, **p75 3,419, p95 3,520**, max 3,803; 20-run p75 **3,412**, p95
**3,542** (min 2,833, max 3,879). Under the 3.5 s p75 / 5 s p95 target. Warm: 12-run p75 3,783;
20-run p75 3,319 — still far over 1.5 s. Warm misses; no pass is claimed.

Software attribution: fragment/engine/tile costs and the 1.76 s camera dominate; raster paint
is single-digit ms. A hardware browser would not remove the SSR, network/decode or camera time.
The requested 2.5–3.5 s approach cannot coexist with the 3.5 s total on this box without
starting it during loading or shortening the loading; that trade-off is above.

## Checks

- `verify-atlas-living` — **10/10**
- `verify-atlas-workspace` — **11/11** (selected state list+record, step, camera, comparison,
  reduced motion, no WebGL, phone, keyboard, no-JS)
- `verify-atlas-immersive` — **6/6** (categories, place card, map flight, Spanish, deep area,
  1024, phone, bloom)
- `verify-atlas` — **52 runs / 2,775 checks / 0 failed** (one CLS-only flake on
  `listings-en-desktop` was reproduced once at 0.45 and cleared on the full re-run; no code in
  that route changed)
- Pure state/view suites and `astro build` — pass.

## Honest gaps

- The 2.5–3.5 s region approach was reduced to a 1.4 s target / 1.76 s measured because a 2.5 s
  approach put cold at ~4.0–4.2 s p75. The hard 3.5 s budget was kept; the cinematic request is
  only partially met.
- Warm 1.5 s is not met. The hard resource budget is exceeded (62 requests / 1.36 MB); the
  extra is 3D heights plus the wider approach. No budget was lowered.
- Real hardware/GPU, real devices and production Cloudflare range delivery are unverified.
  Bloom/thumbnail numbers are lab measurements under SwiftShader.
- The optional scroll-led sequence is not included. No news integration. Roof palette and
  shadow work were not touched (separate subagent). Town plates, production, dispatcher,
  weather and the fleet were not touched.
