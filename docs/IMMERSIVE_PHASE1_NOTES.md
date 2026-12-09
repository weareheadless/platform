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

## Round 2 — label soup, edges, hierarchy, 1024, settle time

This section supersedes the composition, label and settle rows above.

### 1. Why the labels collided (and the one real style bug)

Measured on the built style at Aldea Zama (z14.44, pitch 50) by toggling each symbol layer and
counting `queryRenderedFeatures` (`docs/evidence/immersive-phase1/collision-probe.json`):

| Frame | POI labels | Price labels |
|---|---|---|
| `poi-label` alone | 7 of 8 candidates | — |
| `poi-label` + `listing-price` | **5** | 9 of 12 candidates |
| all symbol layers | 5 | 9 |

Cross-layer placement **is** working: the POI layer loses two labels when the price layer shares
the frame, and the price layer loses three of its candidates. The soup was therefore not a
broken placement pass. It had two causes:

1. **Collision boxes were too tight.** `listing-price` had `text-padding: 2` and `poi-label` 4,
   while both draw halos of 1.7–2.4 px. Labels could legally touch and their halos could
   overlap. Raised to 8 (prices), 10 (places), 16 (areas) and 10 (city names).
2. **A real second render path:** `poi-selected-label` drew **all 40 POI names** with
   `text-allow-overlap: true` + `text-ignore-placement: true`, opacity 0 for every unselected
   place. It did not block other labels (ignore-placement), but it duplicated the selected
   place's label (the same feature was also drawn by `poi-label`) and put 40 invisible labels in
   the style. It is now filtered to `focused = 1`; `poi-label` excludes `focused = 1`. The
   selected place has exactly one label.

`listing-name` is still an intentional ignore-placement layer: the selected home's capsule must
win. It is one label, not a path for every home. Because it sits outside placement, the labels
around it yield explicitly: price labels within 90 px and place labels within 80 px of the
selected home are set to `nearFocus` and their text is hidden. The capsule is the only label at
the marker.

### 2. The new label budget

| Scope | Price labels | Place labels |
|---|---|---|
| Neighbourhood | 5 | 5 |
| Home | 6 alternatives | 6 |

Chosen by proximity to the area centre, with the selected/focused place first and then the
nearest; deterministic ties on id. The label set is forced into the 40-dot map subset
(`rankPois` must-include), so a dense category cannot squeeze a label out. Collision may show
fewer than the budget: the measured Aldea Zama frame shows **5 prices and 1 place label** — the
five nearest places cluster within a few metres and collide, which is the correct outcome of
“only where the label does not collide”. The “N of M” acknowledgement is kept and now also
states the label count: “40 on the map · 5 labelled · 253 in the list”.

### 3. Edge clipping

The `edge` feature state that the price layer already had is now applied to places and areas
too, with conservative text margins (prices 54 px, places 70 px, areas 96 px) against the
measured safe rectangle. A label whose anchor is near a panel loses its text and keeps its dot.
The same state is recomputed on `move`, `resize`, padding changes and after data changes. Area
labels and the city's own `places` label are hidden in area/home scope, so the breadcrumb is the
only place the current area is named. Verified after a manual pan at 1440 and 1024: every label
near a panel edge is marked, and no label inside the safe area is marked.

### 4. Area hierarchy

In neighbourhood and home scope the `hood-name` and `places` layers are set to
`visibility: none`. Other neighbourhoods no longer compete with the area the reader is in, and
the area's own name is not drawn twice: the breadcrumb and the dossier heading name it. At city
scope the area labels return.

### 5. 1024 composition: the record drawer

Three columns cannot keep the map at 50 % below 1232 px, so at **1024–1231 px** the record leaves
the grid and becomes a drawer. It is closed by default, opened by “Details”, by choosing an
area/home, or by keyboard (Enter on the control; Escape closes and returns focus to it). When
open it reserves its width in the camera padding, so the selected marker is left of it, never
under it. Below 1024 the existing phone band/sheet takes over; without JavaScript the record
stays a column.

Measured (`composition.json`):

| Width | Layout | Unobscured |
|---|---|---|
| 1440 | three columns | **55.3 %** (796/1440) |
| 1280 | three columns (280/300) | **51.9 %** (664/1280) |
| 1024 closed | rail + map + drawer closed | **68.6 %** (702/1024) |
| 1024 open | drawer on demand | 35.4 % (362/1024); pin at x485, drawer at x684 |
| 900 | phone band | **97.3 %** of width (876/900), band 420 px tall |

### 6. Settle time: the 2065 ms was the harness, not the controller

`measurements.json` now records an in-page timeline (click → controller camera command →
`moveend`) alongside the Playwright settle:

| Run | Controller (click→easeTo) | Camera (easeTo→moveend) | In-page click→move | Playwright settle |
|---|---|---|---|---|
| yuum-lum | 15.1 ms | 751.0 ms | 766 ms | 853 ms |
| xkaa-tulum | 13.0 ms | 724.9 ms | 738 ms | 1371 ms |
| xiimbal | 11.9 ms | 868.3 ms | 880 ms | 921 ms |

The controller is not delaying the camera: it dispatches the 700 ms ease in 12–15 ms, and the
fragment/record swap is inside that. The extra time in the Playwright measurement is the test
harness’s click/actionability and `waitForFunction` polling under software rendering (p50 frame
interval 83–200 ms). An earlier run measured 2065 ms by the same method; the in-page timeline
was not available then, but the same pattern applies. The in-page camera is 725–868 ms, inside
the plan’s 900 ms cached-camera budget; the Playwright number is not a camera measurement. Real
hardware remains unverified.

### Round 2 evidence

```
desktop-area-en.jpg            refreshed: 5 prices, 1 place label, no area competition
desktop-area-es.jpg            refreshed
phone-area-sheet-en.jpg        refreshed
desktop-area-1024-en.jpg       drawer open, area dossier, marker clearance
desktop-city-1280-en.jpg       three columns at 1280
collision-probe.json           the layer-by-layer placement counts and style findings
composition.json               1440 / 1280 / 1024 closed+open / 900
measurements.json              controller vs camera vs Playwright settle
verification.log               the full suite after Round 2
```

## Round 3 — the drawer is a layout change, not a navigation

### 1. The scope jump: cause

At 1024, opening the record flew the camera. The cause was the drawer toggle itself:

```ts
on(root.querySelector("[data-drawer]"), "click", () => {
  ...
  openRecord();
  if (!mapReady) return;
  // Opening the drawer changes the free ground; an explicit action may reframe.
  if (state.home) sendSelection({ camera: true });
  else if (state.hood) frameHood();
  else frameCity();
});
```

`sendSelection({ camera: true })` is the home camera (z16); `frameHood()` and `frameCity()`
refit the scope. That block is removed. Opening and closing the drawer now call `measure()`
only: padding for the changed safe area and nothing else.

The padding path is deduplicated twice: the controller skips a padding write when the measured
keys are unchanged (`lastPad`), and `map-client` skips `setPadding` when the values equal
`map.getPadding()`. The drawer's reserved width is `context.offsetWidth`, not its
mid-transition rectangle, so the open and close measure the final safe area in one write.

Measured before → open → after close (`composition.json`):

| Scope | Zoom | Pitch | Centre | Marker x |
|---|---|---|---|---|
| City | 12.4 → 12.4 → 12.4 | 44 → 44 → 44 | unchanged | 557.6 → 387.6 → 557.6 |
| Area (deep link) | 14.26 → 14.26 → 14.26 | 50 → 50 → 50 | unchanged | 765.2 → 595.2 → 765.2 |

The marker moves by exactly half the padding delta (170 px) because the map's centre does not
move; it returns on close. No scope, zoom or target changes.

Two related camera-path races surfaced while re-running the suite. A city change now adopts a
ready map synchronously, so the new city is framed without waiting for the dynamic import's
microtask; and a home selection starts the camera before the record rebuilds its hero image.
Neither changes scope; both keep the camera's feedback ahead of slower DOM work.

If a selected marker would sit under the open drawer, `map-client` runs `nudgeFocused`: it
compares the projected marker with the measured safe rectangle (24 px margin) and pans by the
smallest offset that clears it, keeping zoom, pitch and bearing. A focused test pans the marker
to x 915, opens the drawer, and finds it at x 642 with the same z16 / pitch 50 (open safe right
666); a recenter would have put it at 485.

### 2. Overlay collision at 1024 open

The top-left stack and the top-right buttons cannot share the 362 px free width. In drawer-open
mode the tools now leave the head's row and stack under it on the left (`top: safe-top + 120px`),
the scale control yields, and the attribution stays bottom-right. The disclosure
"VOLUMES DRAWN TALLER THAN MEASURED" is unchanged. The test asserts no overlap between the head,
tools, attribution, scale and tray at 1024 open, 1024 closed, 1280 and 900.

### 3. Capture hygiene

`captureSettled` now waits for the drawer transition, waits for `moveend`, calls `map.resize()`
and `triggerRepaint()`, waits two frames, and asserts the canvas rectangle equals the map mount
rectangle before any screenshot. The torn 1024 capture was a mid-resize frame; the refreshed
`desktop-area-1024-en.jpg` is clean, and the closed and city pair are captured the same way.

### Round 3 evidence

```
desktop-area-1024-en.jpg          open, clean
desktop-area-1024-closed-en.jpg   closed, clean
desktop-city-1024-closed-en.jpg   city, drawer closed
desktop-city-1024-open-en.jpg     city, drawer open (camera unchanged)
composition.json                  camera before/open/after close, city and area
verification.log                  the full six-script suite after Round 3
```

The scale control is hidden only while the drawer is open at 1024; the attribution remains.

## Round 3 addendum: what a URL means at boot

A shared link now opens what it names. Three boot states, and the page and the controller agree
on all of them:

| URL | Scope | Record | Camera |
|---|---|---|---|
| `/explore?city=tulum` | city | the opening home | city frame (z12.4 / 44°) |
| `/explore?city=tulum&hood=aldea+zama` | area | the area dossier | area box (z14.44 / 50°) |
| `…&hood=aldea+zama&dev=muwan` | home | that home, back to its area | home (z16 / 50°) |

The area page still server-renders the opening home, so the page without JavaScript has a
record to read; with JavaScript the area scope clears it, which is the same screen clicking the
area chip gives. `bootScope` is decided by the page (the URL), and `bootState` takes it as an
argument instead of inferring it from the presence of an area.

Why it mattered: before this, a home link copied from an area (`…&hood=…&dev=…`) reopened the
area and hid the home; and an area link selected the area's opening home (capsule and
`aria-current`) while the record showed the area. Both were real, both were the same missing
piece: the URL named one thing and the page inferred another.
