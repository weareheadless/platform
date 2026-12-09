# Immersive Atlas — Phase 1 notes

The working vertical slice: city → one neighbourhood → one home → one place, in the existing
`/explore` workspace, desktop and phone, EN and ES. This is local implementation and
validation only; nothing was deployed and no integration was provisioned.

Phase 0 evidence and the measured baseline are in `docs/IMMERSIVE_PHASE0_BASELINE.md`.

## 1. What changed

| File | Change |
|---|---|
| `front/src/designs/atlas/lib/workspace-state.ts` | **new** — pure state: scope transitions, stale-answer rule, area summaries (box, centroid, price sample), place filtering/ranking, home-label inclusion |
| `front/src/designs/atlas/lib/workspace.ts` | the controller now owns scope as well as selection: area commit, place overlay, category state, area dossier, place card, hover preview, camera-following state, on-demand POI fetch, in-place area changes, popstate sync |
| `front/src/designs/atlas/lib/map-client.ts` | readiness split from reveal; honest useful-geography check; camera-following guard; area hover/click; curated POI source + selected label; home capsule with price; scoped map text sanitising |
| `front/src/designs/atlas/lib/explorer.ts` | cards carry the shown numeric price and currency, so an area range is computed from data rather than parsed from a formatted string |
| `front/src/designs/atlas/pages/Explore.astro` | area summaries and the POI layer URL are prepared server-side; no POI points are serialised |
| `front/src/designs/atlas/components/Workspace.astro` | area/POI/camera props, area dossier and place-card containers, hood preview, map-delay notice, per-row area key, price sample in the payload |
| `front/src/designs/atlas/lib/copy.ts` | EN/ES strings for the area dossier, categories, place detail, camera and degradation |
| `front/src/designs/atlas/design-workspace.css` | area dossier, category chips, place list, hood preview, place card, degradation notice; panel widths at 1440 now meet the plan's 55 % target |
| `scripts/test-atlas-workspace-state.mjs` | **new** — pure tests for the new logic |
| `scripts/verify-atlas-immersive.mjs` | **new** — browser journey, camera contract, reduced motion, keyboard, ES, phone, no-WebGL, no-JS |
| `scripts/immersive-baseline.mjs`, `scripts/immersive-measure.mjs` | **new** — reproducible evidence tooling |

No reading route (`/`, `/map`, `/towns`, `/listings`) was intentionally changed. The homepage
and town map still use the existing style variant; the workspace capsule, curated places and
area layers are gated on the workspace's `coast` variant.

## 2. The journey and its contracts

### State owner

`workspace.ts` remains the only coordinator; `map-client.ts` only renders and moves the camera.
The pure rules live in `workspace-state.ts` so they are testable without a browser.

```ts
type Scope = "city" | "neighbourhood" | "home";
type WorkspaceState = {
  city; hood; home; poi; categories; scope; camera: "following" | "manual"; revision;
};
```

- **City → area** clears the home and place, pushes `hood`, frames the area.
- **Area → home** preserves the open area; a home chosen from the city does **not** open its
  area by inference — the record names the neighbourhood, the city stays the context.
- **Home → place** keeps the home and the area. Closing the place restores the home camera.
- **Close record** returns to the open area, or to the city when no area was open.
- **Manual pan/zoom** sets `camera: "manual"`; a passive update cannot move the camera;
  an explicit selection, recenter or "Show on map" resumes following.
- **URL** keeps the existing `city` / `hood` / `dev` semantics and `/es/explore`. `poi` and
  `categories` are session state only in this phase (no undocumented query format).
- **History**: explicit area/home changes push; passive updates and camera moves do not.
  Back/forward restore the area and home without adding entries. On a page that holds every
  city card, an area change is applied in place; on a server-filtered area deep link, a
  different area is still a page swap, exactly as before.

### City

- Area names and counts at the overview; one selected home marker, no cloud of individual
  prices (`labels: []` at city scope; the price layer has nothing to draw).
- Area hover/focus is a preview card with count, supported price range and sample size. It
  never moves the camera. Click, tap or Enter commits the area.
- The 14 Tulum area labels are catalogue strings over the centroid of their published homes;
  the rail lists the same groups. 78 of 145 Tulum homes publish no area and are not guessed
  into one.

### Neighbourhood

- The camera fits the area's published-home box (10th–90th percentile, padded), pitch 50°
  desktop; measured zoom 14.3–14.5 on Aldea Zama at 1440×1000.
- Homes are drawn; up to 12 state a price. A curated set of places is drawn (max 40), of which
  at most 8 carry a label. The dossier and the stage both state “40 on the map · 253 in the
  list”, so the subset is never silent.
- Category chips are real toggles with counts. All categories start on; a chip turns its
  category off; “Clear” removes all; “All” restores. The empty state (“No published place
  matches these categories”) is distinct from “layer unavailable”.
- The place list is the accessible equivalent of the map: every rendered place is reachable,
  paged 20 at a time, with category and straight-line distance.
- Price range appears only with ≥3 current prices in one currency, with the sample size and
  the excluded cases acknowledged. Aldea Zama: `$101,865 – $326,944 · 10 of 22 priced`.

### Home

- One coral marker; the capsule carries the name and, where published, the price
  (`The Curve / $101,865`). The selected label is drawn last with overlap allowed; alternatives
  stay quiet (up to 6 price labels near a home).
- The camera centres the home in the measured safe area, so the record opens without the marker
  sliding under a panel. The record keeps its comparison and panes.
- The record back strip and the stage back control return to the area.

### Place

- A compact category-coloured anchor; the selected place gets a coral ring and its name in a
  label that ignores collisions.
- A detail card in the free ground: name, category, straight-line distance, “Opening hours not
  published”, “Accessibility not published”, source, and an explicit **Show on map**.
- Selecting a place never moves the camera and never clears the home. **Show on map** is the
  only place-driven flight. Closing it restores the home or area view.

### Readiness

- `atlas:map-ready` fires when the style is parsed and the camera applied; the controller can
  command the map from then on.
- `.is-live` / `atlas:map-live` fire only when `useful()` passes: basemap loaded, no tile
  outstanding, and a rendered frame has geography at three probe points. There is no
  “timeout means ready”. A 6 s timer only reports degradation and offers Retry; the still stays.
- `__atlasMap.liveAt` now means the useful reveal; `styleAt` and `usefulAt` are separate.

## 3. Measured numbers (and how they were measured)

Environment: Astro dev server on `localhost:4336`, Chromium 145 with SwiftShader, 1440×1000,
fresh browser context. **These are dev-server, software-WebGL numbers. They are not production
budgets and frame intervals are a floor, not a device claim.**

### First load (`docs/evidence/immersive-phase1/filmstrip/baseline.json`)

| | |
|---|---|
| TTFB / DOMContentLoaded / load | 2,479 / 3,073 / 4,615 ms |
| Map ready (style parsed) | 4,614 ms |
| Basemap source loaded | 5,645 ms |
| Useful geography (`liveAt`) | **6,050 ms** |
| Requests / transfer | 175 / 2,100,185 B |
| Map requests / transfer | 72 / 559,852 B |

The filmstrip (22 frames, ~0.5 s) shows the dot-matrix still unchanged (map-region std 20.3,
mean 222.9, 147 colours) until 5.6 s, then terrain (std 31.4, mean 163.2, 303 colours) at the
next captured frame. No blank/partial frame appears between them. The probe that caught the
reveal took 1.37 s under software GL, so the first captured terrain frame is at ~7.5 s page
time even though the mark is 6.05 s; that is capture latency, not a blank interval.

The Phase 0 baseline was 8.8 s to the same moment on the same machine; the difference is dev
variance (Vite module compilation/caching), not a production claim.

### Camera and idle (`docs/evidence/immersive-phase1/measurements.json`)

| | |
|---|---|
| Home-selection settle, 3 runs | 879 / 2,065 / 1,241 ms (includes click + software frames) |
| rAF intervals during the approach | p50 100–183 ms, p95 183–233 ms (software floor) |
| Map frames during the approach | 8–18 |
| Idle after settling | 95 → 96 renders over 2 s (one residual repaint), then stable |

The plan's 900 ms cached-selection gate is **unverified** in this environment; the 700 ms ease
is the designed duration, but software rendering makes wall-clock settle slower.

### Composition

| Width | Rail | Record | Unobscured ground | Share |
|---|---|---|---|---|
| 1440 | 296 | 312 | 796 | **55.3 %** (meets the plan's 55 %) |
| 1280 | 296 | 312 | 636 | 49.7 % |
| 1024 | 286 | 300 | 402 | **39.3 %** (misses the plan's 50 %) |

The 1440 target is met by giving the map its share (the panels are narrower, not the map). At
1024 the only honest remedy is a drawer; that is Phase 2, not a silent squeeze.

## 4. Evidence

All under `docs/evidence/immersive-phase1/` unless noted.

**Screenshots** (JPEG, 1440×1000 desktop; 390×844 phone):

```
desktop-city-en.jpg      desktop-city-es.jpg
desktop-area-en.jpg      desktop-area-es.jpg
desktop-home-en.jpg      desktop-home-es.jpg
desktop-poi-en.jpg       desktop-poi-es.jpg
phone-city-en.jpg        phone-area-sheet-en.jpg   phone-area-sheet-es.jpg
phone-poi-en.jpg         phone-home-sheet-en.jpg
```

**Interaction recording:** `desktop-journey.webm` — hover preview, area commit, place list,
Show on map, close, home, record back.

**First-load filmstrip:** `filmstrip/contact-sheet.jpg`, `filmstrip/frame-*.jpg`,
`filmstrip/baseline.json`, `filmstrip/still-3.1s.jpg`, `still-5.6s.jpg`, `reveal-7.5s.jpg`,
`settled-10.0s.jpg`, `idle-15.0s.jpg`.

**Phase 0 baseline:** `baseline/` (waterfall, camera framing, filmstrip, contact sheet).

**Measurements:** `measurements.json`.

**Verification log:** `verification.log`.

## 5. Commands

Dev server (already running on 4336; restart only if needed):

```bash
cd /home/admin/hp-atlas-living/front
WH_DEV_PLATES=/home/admin/hp-atlas/front/public/atlas-plates \
WH_DEV_ASSETS=/home/admin/hp-atlas/.map-assets \
WH_DEV_POI=/home/admin/hp-atlas/.map-assets/poi \
WH_DEV_TOKEN=/home/admin/.config/costa-atlas/emdash-wh-test-adapter-emdash.token \
WH_DEV_SITE=https://wh-test-adapter-emdash.weareheadless.site \
WH_DEV_TAGLINE="Riviera Maya, measured." WH_DEV_TITLE="Costa Atlas" \
setsid /home/admin/.hermes/node/bin/node \
  /home/admin/headless-platform/site/node_modules/astro/bin/astro.mjs dev \
  --port 4336 --config scripts/atlas-dev/atlas.dev.config.mjs
```

Verification (from the repository root):

```bash
node scripts/test-atlas-discovery-view.mjs
node scripts/test-atlas-workspace-state.mjs
node scripts/verify-atlas-workspace.mjs http://localhost:4336
node scripts/verify-atlas-discovery.mjs http://localhost:4336
node scripts/verify-atlas-background.mjs http://localhost:4336
node scripts/verify-atlas-immersive.mjs http://localhost:4336
```

Evidence tooling:

```bash
node scripts/immersive-baseline.mjs http://localhost:4336 docs/evidence/immersive-phase1/filmstrip
node scripts/immersive-measure.mjs http://localhost:4336 docs/evidence/immersive-phase1/measurements.json
node scripts/immersive-record.mjs http://localhost:4336
```

The screenshots are produced by `verify-atlas-immersive.mjs`; the journey video by
`immersive-record.mjs`.

## 6. Gates

| Gate | Status |
|---|---|
| One map across every transition | **pass** — same map and canvas object asserted through the journey |
| One state owner; map only executes | **pass** — pure state module + controller; map-client has no navigation decisions |
| City → area → home → place journey, EN/ES, desktop/phone | **pass** — `verify-atlas-immersive.mjs` |
| Area names/counts/price range with sample size | **pass** — Aldea Zama, 10 of 22 priced; no range under 3 prices |
| No price cloud at overview | **pass** — zero `listing-price` features at city scope |
| Hover preview without camera movement | **pass** — camera compared before/after hover |
| Category toggles with counts and explicit empty state | **pass** |
| “N of M shown” acknowledgement | **pass** — stage and dossier |
| Accessible list equivalent | **pass** — place list; keyboard Enter path tested |
| Selected home capsule inside the safe area | **pass** — projected pin and safe rect asserted |
| POI keeps home; closing restores home view | **pass** |
| “Show on map” only on request | **pass** |
| Drag cancels following; passive update cannot pull back | **pass** |
| Reduced motion immediate | **pass** |
| No-WebGL and no-JS remain useful | **pass** |
| Honest reveal: no `load` gate, no timeout-as-ready | **pass** — useful check; degradation only |
| No ongoing render loop after settling | **pass** — second idle window is flat |
| 1440 composition ≥55 % unobscured | **pass** — 55.3 % |
| 1024 composition ≥50 % | **fail / deferred** — 39.3 %; needs the drawer (Phase 2) |
| Useful still p75 ≤2.0 s, useful map p75 ≤3.5 s | **unverified** — dev server only |
| CLS ≤0.05, bytes, 40 KB gzip, ≤45 map requests | **unverified** — dev build only; 72 map requests counted, landcover duplication still present |
| Real mid-range device frame pacing | **unverified** — software WebGL floor only |
| Firefox/WebKit, 200 % zoom, long names, large prices | **unverified** |
| Fault injection (stalled tiles, failed POI, offline) | **partially verified** — no-WebGL and failed maplibre covered; stalled tiles, failed POI and offline are not yet exercised |
| Edge clicks, touch spot checks, 200 % zoom | **unverified** — keyboard and phone flows are covered, edge hit-testing is not |
| Plates / first-load geography still | **deferred to Phase 3** — no new imagery in this phase |

## 7. Known gaps

- **Phone area zoom is 13.3**, not the desktop 14.2–15.5: the whole area is fitted into a
  390×371 band. The band also keeps the existing phone policy of flat roofs (no extrusion), so
  walls are not exposed there. The plan allows lower phone detail; this is a review question.
- **The place card can cover the selected marker on phone.** Selecting from the list does not
  move the camera; the card sits at the top-left of the band. The marker is still in the list
  and on the map, but may be behind the card. A smaller card or a different anchor is Phase 2.
- **POI categories are colour + label, not glyphs.** The category glyph infrastructure exists
  for DOM overlays but not as MapLibre images; adding it is art work, not a Phase 1 contract.
- **No authoritative area geometry.** The area is an approximate box of published homes, stated
  as such. A named centroid and a fitted camera are the only area cues.
- **78 of 145 Tulum homes have no area.** The area view is incomplete by data; those homes are
  visible only at city scope.
- **1024 composition** misses the 50 % target; the drawer is not built.
- **`poi` and `categories` have no URL representation** (documented as session state). A
  canonical query format is Phase 2.
- **Same-city area changes share one POI fetch**, which is correct (the layer is city-wide).
  City changes are guarded by disposal and `data.city`; an explicit abort on city switch is
  still a Phase 2 improvement.
- **The first-load still is the data-drawn dot matrix**, not a geography plate. Plates and
  their honest handover are Phase 3; no new imagery was allowed here.
- **Hit targets are 30–38 CSS px**, below the plan's 44 px target. The compact editorial
  density was kept for visual review; raising the chips and rows is a Phase 2 change.
- **The named performance marks are partial.** `styleAt`, `liveAt` (useful) and `usefulAt` are
  exposed; `atlas:target-ready` and `atlas:camera-settled` are not. Settle is measured from
  `moveend`/`isMoving()` in the evidence rather than from a named mark.
- **Production budgets, real devices and non-Chromium browsers are unmeasured.** The numbers in
  §3 are dev/software.
- **`astro check` is not a usable gate in this repository**: 1,041 pre-existing errors across
  the project. The touched files add no new type errors beyond the pre-existing ones (the
  `Place` import in `Workspace.astro`, the `Place.lat/lng` reads in `explorer.ts`, and the
  existing duplicate `text-letter-spacing` in `map-client.ts`).

## 8. What remains for Phase 2

1. Apply the proven journey to every city and area through the same code; verify sparse towns,
   islands and areas with no POIs or no mapped homes.
2. A drawer/collapsible record at 1024 and below, so the 50 % target is met without squeezing
   the map.
3. POI/category URL representation (parse, validate, defaults, canonical output) and
   back/forward for them.
4. Request cancellation and revision keys for the city HTML and POI layer; fault injection
   (stalled raster, failed layer, offline, city switch mid-flight).
5. Phone expansion/return if approved in visual review; place-card placement that does not
   cover the selected anchor.
6. The full validation matrix: Firefox/WebKit, 200 % zoom, long names/large prices, CLS,
   production bytes and the plan's load budgets.

Phase 3 (plates, shared still styling, critical-path requests) and Phase 4 (road casings, wall
contrast, roof pattern) are untouched, as the plan requires.
