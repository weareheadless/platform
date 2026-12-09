# Immersive Atlas — Phase 0 baseline

Measured, not inferred. Everything below comes from the repository at the stated commit, the
dev server on port 4336, and a fresh Chromium context. Where a figure is derived from source
or CSS rather than observed, it says so. Nothing here is a production measurement.

## 1. Repository and environment

| | |
|---|---|
| Repository | `/home/admin/hp-atlas-living` |
| Branch | `design/atlas-living` |
| Commit | `c75cb06` — *docs: immersive neighbourhood experience plan for the coding agent* |
| Working tree at measurement | clean |
| Dev server | `astro dev --port 4336 --config scripts/atlas-dev/atlas.dev.config.mjs` |
| Dev content | `WH_DEV_SITE=https://wh-test-adapter-emdash.weareheadless.site`, site token from `/home/admin/.config/costa-atlas/emdash-wh-test-adapter-emdash.token` |
| Map assets | `/home/admin/hp-atlas/.map-assets`, set hash `a07d87a4219a` (`front/src/designs/atlas/map-assets.json`) |
| POI layers | `/home/admin/hp-atlas/.map-assets/poi` → `/dev/shm/poi-atlas/layers`, served at `/atlas-map/poi/<town>.json` |
| Browser | Chromium bundled with `/home/admin/shot` Playwright, `--use-gl=swiftshader --enable-unsafe-swiftshader --no-sandbox` |
| Profile | 1440×1000, DPR 1, software WebGL, fresh context (empty HTTP cache), no throttling |
| Measured at | 2026-12-09, local machine |

The dev server compiles Astro on demand. Its TTFB is not a production TTFB; it is reported so
the waterfall is read in the right order, not as a performance claim.

## 2. Existing verification, run once on this baseline

Commands (dev server at `http://localhost:4336`):

```bash
node scripts/test-atlas-discovery-view.mjs
node scripts/verify-atlas-workspace.mjs http://localhost:4336
node scripts/verify-atlas-discovery.mjs http://localhost:4336
node scripts/verify-atlas-background.mjs http://localhost:4336
```

Result on `c75cb06`: all four pass.

```
test-atlas-discovery-view: OK
verify-atlas-workspace: 9 checks passed
  en 1440, es 1440, camera coalescing/pan/recenter, reduced motion,
  no WebGL, missing coordinates, city switch (cozumel, 3431 ms), phone 390, no-JS
verify-atlas-discovery: en/es 1440 and 390, missing location, reduced motion, no-JS — OK
verify-atlas-background: en/es 1440 and 390, town filter, reduced motion, no-JS — OK
```

Raw log: `/home/admin/.cache/opencode-tmp/opencode/baseline-verifications.log`.

## 3. Cold load of `/explore?city=tulum` — request waterfall

Captured with `scripts/immersive-baseline.mjs`. Raw data:
`docs/evidence/immersive-phase1/baseline/baseline.json`. The browser's PerformanceResourceTiming
is the source; transfer sizes are `transferSize` (headers + encoded body).

### Totals

| | |
|---|---|
| Navigation transfer (HTML) | 531,230 B (530,930 B decoded) |
| All requests | 176 |
| All transfer | 1,830,077 B |
| Map requests (`/atlas-map/`) | 75 |
| Map transfer | 568,132 B |
| Scripts | 50 requests, 1,071,061 B |
| Images (listing thumbnails) | 48 requests, 392,310 B |
| Fonts | 5 requests, 100,872 B |

The script total is dev-only module loading (`@vite/client` alone is 331 KB). It is not the
production bundle and must not be compared with the plan's 40 KB gzip budget.

### The critical path, in order

| t (ms from navigation) | Event | Evidence |
|---|---|---|
| 2,818 | HTML response starts (dev compile) | navigation entry `responseStart` |
| 3,558 | DOMContentLoaded | navigation entry |
| 3,882–3,908 | `maplibre-atlas.css` (10 KB) | resource entry |
| 3,883–6,059 | `maplibre-atlas.js` (285 KB dev) | resource entry |
| 6,202 | first PMTiles request (`basemap`, `heights`, `landcover` headers) | resource entries |
| 6,650 | `window.__atlasMap` exists — style parsed, camera applied, `liveAt=6199` | probe timeline |
| 6,581–7,205 | glyph range + 43 `landcover.pmtiles` + 17 `basemap.pmtiles` range requests | resource entries |
| 8,814 | `isSourceLoaded("basemap")` true → `.is-live` added, still fades | probe + class |
| 9,523 | `map.isStyleLoaded()` true and `map.areTilesLoaded()` true | probe |

Map requests by archive: `landcover.pmtiles` 43, `basemap.pmtiles` 17, `heights.pmtiles` 12,
`maplibre-atlas.js` 1, `maplibre-atlas.css` 1, glyph range 1.

The 43 landcover range requests are the known coarse/fine duplication: the style declares
`landcover-coarse` (z9–10) and `landcover` (z11–13) over the **same archive**, and both are
active at the city camera (z12.4). This baseline counts the requests; it does not yet attribute
them to zooms, because a PMTiles range request does not carry the tile zoom in its URL. That
attribution is an explicit unknown (§7).

### What this means for the critical path

The still (a data-drawn dot matrix, no plate on this route) is visible as soon as the HTML
paints. The map library is requested only after the controller's dynamic import, and it is the
longest single item (2.2 s dev). Geography becomes visible when the basemap source reports
loaded, 8.8 s after navigation in this environment. Useful geography is not gated on
`map.load` (which would wait for every tile), but it is gated on a 2.2 s library download plus
~2.6 s of tile ranges after the style parses.

## 4. Filmstrip: when the screen changes

22 frames at ~0.5 s intervals (`baseline/frame-*.jpg`, contact sheet
`baseline/contact-sheet.jpg`). For each frame the map's safe rectangle (x 372–1042, y 120–930)
was cropped and measured with PIL: channel standard deviation, mean luminance and distinct
quantised colours.

| t (s) | live | style | basemap | map region | reading |
|---|---|---|---|---|---|
| 3.5–6.0 | no | — | — | std 20.0, mean 222, 146 colours | dot-matrix still, unchanged |
| 6.6–7.1 | no | no | no | std 20.1, mean 222, 145 colours | map mounted behind the still; screen unchanged |
| 8.6 | yes | no | yes | std 31.0, mean 162, 297 colours | terrain painted; still fading |
| 9.5–15.5 | yes | yes | yes | identical (std 31.0, mean 162, 297 colours) | settled; no further visual change |

Frame-to-frame difference is 0.00 between 3.5 s and 7.1 s, then 60.8 between 7.1 s and 8.6 s,
then 0.00 for every later frame. There is **no gradual tile fill** visible in this run: the
canvas is either the still or the completed ground. The reveal is therefore honest in this
environment (basemap loaded before the class was added), but it is late.

Marks as they exist today:

| Mark | Meaning today | Value |
|---|---|---|
| `window.__atlasMap` | style parsed, camera applied, `ready()` ran | 6,650 ms |
| `__atlasMap.liveAt` | `performance.now()` inside `ready()` — **style-ready, not useful** | 6,199 ms |
| `.is-live` | basemap source loaded; still fades out | 8,814 ms |
| `map.isStyleLoaded()` / `areTilesLoaded()` | all sources/tiles loaded | 9,523 ms |

`liveAt` and `.is-live` disagree by 2.6 s: the audit's first weakness (a style-ready flag used
as if it meant geography visible) is confirmed. The existing 3.5 s `setTimeout(show, 3500)`
did **not** fire in this run because the basemap arrived later; if it had fired first, it would
have revealed an unpainted canvas. That is a race, not a loading strategy.

## 5. Camera framing and the safe area

Measured (`baseline/camera-framing.json`). Padding is the MapLibre transform padding written
from the real panel rectangles.

### City (opening)

| | Desktop 1440×1000 | Phone 390×844 |
|---|---|---|
| Zoom / pitch / bearing | 12.40 / 44° / 0 | 12.11 / 38° / 0 |
| Centre | −87.46533, 20.19754 | same |
| Padding | 366 left, 390 right, 56 top, 64 bottom | 12 / 12 / 46 / 20 |
| Canvas | 1440×932 | 390×371 |
| Unobscured width | **684 px = 47.5 %** | 366 px = 93.8 % |

The plan asks for ≥55 % unobscured at 1440 and ≥50 % at 1024. Measured/derived:

| Width | Rail | Record | Unobscured | Share |
|---|---|---|---|---|
| 1440 | 348 | 372 | 684 | **47.5 %** (measured) |
| 1280 | 348 | 372 | 524 | 40.9 % (measured panels) |
| 1024 | 286 | 300 | 402 | **39.3 %** (measured panels) |

So the current shell misses the composition target at both desktop widths. The plan's remedy
is a drawer, not a narrower map. This is recorded as a Phase 1 gap (§8) and is not silently
changed in this phase.

### Neighbourhood

There is no neighbourhood camera today. `hood` is a server-side filter: the page re-renders
with the area's cards, but the opening camera is still the city frame (measured:
`/explore?city=tulum&hood=aldea zama` → z12.40, pitch 44°, 22 rows). The only area-level
camera is the home camera.

### Home

| | Desktop | Phone |
|---|---|---|
| Zoom / pitch | 16.00 / 50° | 14.40 / 40° |
| Selected pin | (708, 462), inside safe 366–1050 × 56–868 | (195, 153), above the sheet top (260) |
| Record | right column | sheet open, band padding bottom 111 |

### Where the safe area comes from

`workspace.ts` measures `.cw__rail` and `.cw__context` rectangles on load, resize, sheet
open/close, and sends `atlas:workspace-padding`; `map-client.ts` clamps it to 46 % of canvas
width / 42 % of height and calls `map.setPadding`. Nothing is hard-coded except the fallbacks.
The measured values above match the CSS columns (348/372 + 18 px gaps), so the mechanism is
sound; the widths themselves are the composition problem.

## 6. Neighbourhood and place data — what actually exists

### Neighbourhoods

Source: catalogue `listings.neighbourhood` strings, canonicalised by `hoodKey()` in
`explorer.ts`. A neighbourhood is a **group of published listings**, not an administrative
area.

Tulum, `/explore?city=tulum`:

| | |
|---|---|
| Published homes | 145 |
| Homes with coordinates | 122 |
| Homes with a neighbourhood string | 67 |
| Homes with **no** neighbourhood | **78 (53.8 %)** |
| Distinct named neighbourhoods | 14 |
| Neighbourhood labels on the map | 13 (only groups with a mapped home get a centroid) |

Largest areas: Aldea Zama 22 (17 mapped), Region 15 19 (17), La Veleta 7 (7), Holistika 5 (2),
Region 8 4 (2). Ten areas have one or two homes.

| Area | Homes | Mapped | Centroid (lng, lat) | Approx. box POIs |
|---|---|---|---|---|
| Aldea Zama | 22 | 17 | −87.46195, 20.19861 | 253 |
| Region 15 | 19 | 17 | −87.46974, 20.19043 | 33 |
| La Veleta | 7 | 7 | −87.47673, 20.20178 | 61 |
| Holistika | 5 | 2 | −87.47213, 20.16653 | 314 (box spans two settlements) |
| Region 8 | 4 | 2 | −87.46226, 20.17641 | 0 |

- **No boundary geometry exists.** The map draws a name at the mean of that group's published
  coordinates (`hoodPoints`), with the count. Any area box is an approximate cue and must be
  labelled as one.
- **Names are catalogue strings**, not surveyed names: "Region 15", "Region 8", "Region 7" are
  how the source writes them.
- **The page serialises display price strings only** (`cards[].price`, e.g. "US$155,384").
  A client-side price range would need numeric amounts; they are not in the payload today.
  Price state counts for Tulum: fresh 20, stale 46, expired 72, unknown 7 — i.e. only 66 of 145
  homes have a current display price, and an area's range must state its sample size.

### Places (POIs)

Source: `/atlas-map/poi/tulum.json`, `poi-layer-v1`, as of `2026-12-06T23:16:30Z`, attribution
"© OpenStreetMap contributors · Overture Maps Foundation · Foursquare".

| | |
|---|---|
| Points | 3,162 |
| Named | 3,129 (33 carry only a category) |
| Categories | 12: restaurant 1,602 · nightlife 425 · cafe 271 · grocery 189 · cenote 151 · beach 134 · gym 119 · health 113 · school 70 · bank 37 · pharmacy 29 · coworking 22 |
| Bounding box | south 20.1199, north 20.2828, west −87.5328, east −87.3731 |
| Fields per point | `[lng, lat, categoryIndex, wellEstablished, name]` |

There are **no opening hours, accessibility, price or service fields**. Those stay unknown.
`wellEstablished` is the pipeline's prominence flag (two sources or an own website), not a
rating.

The workspace does not load this layer at all today. The record's "What is around" list is
`card.nearby`, computed server-side as the nearest 12 published places (8 serialised) by
straight-line distance. The map's `pois` source exists in the style but is empty on this route.

### What is not data

- No area polygons, no administrative boundaries, no walk times, no ratings, no opening hours.
- No weather, no marine observation on this route (`workspace.marineNote` says so).
- Roof tones and exaggerated heights are synthetic illustration; the stage already discloses
  the height exaggeration.

## 7. State transitions today, and where the races are

### Current transition inventory

| Action | Effect | Camera | URL |
|---|---|---|---|
| Page load | server-rendered rail + record; `selected` = `dev` or first fresh home | city frame (even with `hood` in URL) | rewritten with `dev` (`replaceState`) |
| City chip | `switchCity`: fetch same route, replace rail/record DOM, keep one map | city frame | push |
| Neighbourhood chip | `switchCity` page swap (server filters cards) | city frame | push |
| Row link | select home, record re-render | ease to home, z16/pitch50 desktop | push `dev` |
| Map pin click | `atlas:select-property` → controller selects | same as row | push |
| Keyboard focus on row | record preview only | none | none |
| `Esc` (phone) | closes sheet | none | none |
| Recenter | re-send selection with camera | home | none |
| Overview | city frame, keeps selection | city | none |
| Back/forward | `popstate`: city change → page swap; `dev` → select | home if `dev` | browser |
| Map drag/zoom | user moves map | manual (not tracked in state) | none |

### Races and honest-readiness problems found

1. **`liveAt` is style-ready, not useful.** Measured 2.6 s before the still was replaced.
2. **The 3.5 s reveal cap can expose an empty canvas.** It is a timer, not a rendering test.
   In this run the basemap won the race; on a slower tile path the timer would have revealed
   first.
3. **Reveal waits on `isSourceLoaded("basemap")` only.** Landcover (the actual ground) can
   still be loading; in this run it happened to be painted already. There is no check that
   the current camera has rendered geography.
4. **The controller adopts on `.is-live`.** Until then, selection changes update the record but
   cannot move the camera. There is no separate "map can be commanded" state.
5. **`switchCity` swaps the DOM while a POI/record request may be in flight.** There is no
   revision key on the city fetch; the last response wins only because the page is replaced
   synchronously after the fetch.
6. **No camera-mode state.** A manual pan is not recorded; the next selection always eases
   back. A passive update (for example the map becoming live late) can still frame the city
   over a user who has already moved.
7. **Neighbourhood selection is a page swap**, so a city → area journey tears down and
   rebuilds the rail/record and refetches HTML, even though the map is kept.
8. **Area hover does not exist**; area chips are links with no preview and no map focus path.
9. **At city overview, the selected home's six nearest prices are labelled** (`near` homes),
   because boot pushes a selection. That is the "cloud of prices" the plan asks to suppress.
10. **The POI layer is never fetched**, so no category filter, no "N of M shown" and no place
    detail surface exist on this route.

## 8. Unknowns (explicit)

- Production timings: this is Astro dev, uncompressed dev modules, software WebGL, a 2.8 s
  TTFB. None of the plan's budgets can be judged from it.
- Which tile zooms the 43 landcover range requests correspond to. PMTiles range URLs do not
  name a zoom; attribution needs request-header or protocol instrumentation (Phase 3).
- Whether the production Worker serves `/atlas-map/poi/<town>.json` for this site. The dev
  plugin does; `compose/atlas.mjs` and the design README document the route, but no live
  production request was made in this phase.
- Real device frame pacing. SwiftShader is a floor only; no Android/iOS device was measured.
- Firefox and WebKit behaviour. Only Chromium was exercised.
- Whether `map.areTilesLoaded()` can be trusted as a useful-map signal in every failure mode
  (a permanently failing tile keeps it false). Phase 1 must keep the still and report
  degradation rather than reveal empty pixels.
- The catalogue's area strings are not stable identifiers across source updates; `hoodKey()`
  canonicalises case/accents/town suffixes but a renamed area is a new key.
- 78 of 145 Tulum homes have no area; the city-level area view is therefore incomplete by
  data, not by design. No area may be inferred for them.

## 9. Evidence index

```
docs/evidence/immersive-phase1/baseline/baseline.json          raw waterfall, timeline, resources
docs/evidence/immersive-phase1/baseline/camera-framing.json    city/area/home camera + safe area
docs/evidence/immersive-phase1/baseline/contact-sheet.jpg      22-frame filmstrip with timestamps
docs/evidence/immersive-phase1/baseline/frame-*.jpg            individual frames
docs/evidence/immersive-phase1/baseline/still-3.5s.jpg         dot-matrix still
docs/evidence/immersive-phase1/baseline/map-mounted-6.6s.jpg   map mounted, still visible
docs/evidence/immersive-phase1/baseline/reveal-8.6s.jpg        first terrain frame
docs/evidence/immersive-phase1/baseline/settled-9.5s.jpg       settled
docs/evidence/immersive-phase1/baseline/idle-15.5s.jpg         idle
```
