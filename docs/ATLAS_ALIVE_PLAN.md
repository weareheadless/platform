# Atlas Alive — implementation plan

For: the coding agent (DeepSeek 4.1 Flash). Generative work (anything that produces an image,
a video or a prompt for one) is **not yours**: it goes to `openai/SOL` at **medium** effort.
The boundary is marked in each phase as **HAND-OFF → SOL**. You prepare inputs and integrate
outputs; you never call an image or video model and never write generation prompts.

## Why

The 3D town is correct but reads as white boxes on a board: the jungle is a flat colour and
nothing moves. This plan makes the map look alive with **real data and motion first**, and
uses generative AI only for a few fixed cinematic frames, made once and served as static files.
No model runs per visitor. Gaussian splats are out of scope — do not propose them.

## North star (owner, 2026-12-12)

This is the Caribbean: by day the map reads **warm and sunny** — turquoise sea, white/warm sand,
lush sunlit greens, warm limestone town. Light and motion exist to *enhance* that warmth and
make it lively, never to darken, cool or desaturate it. The daytime reference frame is
`docs/evidence/atlas-first-light/before/z16.3.jpg`. Every visual change is judged at the
owner's camera (the area page `/explore?city=tulum&hood=aldea%20zama`, UI on) and must not
lower frame luma, chroma or sea turquoise against that reference. Contrast or edge metrics
never justify a darker frame. Night is the only dark state.

## Ground rules (read before any code)

1. **Base branch.** Start from `feat/ship-flight` *after* `feat/first-light` (the day/night
   clock) has merged into it. If `front/src/designs/atlas/lib/clock.mjs` does not exist on
   your base, stop and report — every colour in this plan comes from the clock palette.
2. **One app, many tenants.** Nothing here is per tenant: no tenant config key, flag, env var
   or rollout list. Assets are shared. Prove on the disposable tenant `wh-test-adapter-emdash`
   only; never on a customer. You do not release — the lead releases.
3. **Assets are content-addressed.** New data files (trees, pools) follow the
   `canopy-grain.pmtiles` pattern (`docs/canopy-grain.md`): their own fingerprinted asset, *not*
   members of the map asset set, so the set hash does not move. Never upload to R2 yourself;
   write the file and its hash, the lead uploads.
4. **MapLibre owns the GL context.** Draw new 3D through a MapLibre custom layer, the way
   `front/src/designs/atlas/lib/roofmesh-layer.mjs` does (`onAdd`, `render(gl, args)`).
   three.js and deck.gl are rejected. Copy its fail-soft behaviour: a 404 or bad file draws
   nothing and logs one warning; the map never breaks.
5. **Budgets are deltas.** Measure every change against the same build without it, same
   pose, same cache state. Report deltas, never totals. Poses: home, mid-leg, z16.3/pitch 70,
   z17.5 (see `scripts/capture-atlas-walk-tilt.mjs` and `scripts/capture-ship.mjs`).
6. **Suites must stay green** on the bare URL (no query params): `scripts/test-atlas-journey.mjs`
   (3,675 assertions), `scripts/test-atlas-arrival.mjs`, `scripts/verify-atlas-workspace.mjs`
   (11 checks), `scripts/verify-atlas-entry.mjs` (2/2). One rerun is allowed for a flake; record it.
7. **Do not touch:** the camera/flight code (`journey.ts`, `arrival.ts`, `tour.ts`), the roof
   palette, the roof mesh, building footprints, the attribution lines (they must remain), the
   cold budget (3.5 s) and the full opening on every visit.
8. **Never** propose again: walls/tree rows from OSM, DEM relief, sargassum, tide, splats.
9. **Headless screenshots on phone sizes drop the WebGL canvas** — use a partial-height clip
   or a headed browser before concluding anything is blank.
10. Each phase ends with a commit, an evidence folder `docs/evidence/atlas-alive/<phase>/`
    (stills + `metrics.json` + a short README) and a report: what you ran, what you saw,
    the numbers, what is not done. A phase with no proof is not finished.

---

## Phase 1 — The real jungle (canopy trees)

Goal: replace the flat green floor with real trees at their real heights, so the town sits in
a forest. Not generative. Highest value; do it first.

### 1a. Data build (Python, in `/home/admin/costa-atlas-spikes/trees/`)

- Source: Meta + WRI *High Resolution Canopy Height Maps* (1 m, global, CC BY 4.0), AWS Open
  Data bucket `dataforgood-fb-data`, path `forests/v1/alsgedi_global_v6_float/`, Cloud-Optimized
  GeoTIFFs indexed by quadkey. **First step: verify the bucket path and the licence text and
  write both into `docs/CANOPY_TREES.md`.** If the licence is not CC BY 4.0 or compatible,
  stop and report.
- Extent: the same 8 km squares around the 14 published town points that `canopy-grain` uses.
  Reuse its town list; do not invent a new one.
- Extraction:
  1. Gaussian-smooth the height raster (sigma ~1 m).
  2. Local maxima with min height 3 m and min separation 3 m → one tree per maximum.
  3. Height = local max value; crown radius from height (start: `r = clamp(0.25*h + 0.8, 1.5, 7)` m;
     tune by eye against aerial and write the final rule in the doc).
  4. Drop any tree whose crown centre falls inside a building footprint (the footprint archive
     used by `roofs.pmtiles`) or within 2 m of a road centreline (`roads.pmtiles`).
  5. Keep a stable per-tree `seed` (hash of quantized position) for variation; no randomness
     that changes between builds.
- Output: one binary container `trees.bin` + `trees.index.json`, same layout idea as
  `roofmesh.bin` (`/home/admin/costa-atlas-spikes/roofmesh/build_roofmesh.py`): z14 tile key →
  byte range; per tree: tile-local x/y (u16), height dm (u8/u16), radius dm (u8), seed (u8).
  Store LOD thinning in the order: sort each tile's trees by a priority (tallest first, then
  seed) so a client can draw the first N for a lower zoom.
- Report: tree count per town, bytes total, bytes per z14 tile p50/p95, build time.
  Sanity check: in Tulum centre the 146 OSM-mapped single trees should mostly coincide with an
  extracted tree within 4 m — report the match rate.

### 1b. Rendering (`front/src/designs/atlas/lib/trees-layer.mjs` + `.d.mts`)

- A custom layer added below the buildings and above the ground, using WebGL2 instancing:
  one shared low-poly crown (a squashed icosphere, ≤ 40 triangles) plus a short trunk, one
  instanced draw per loaded tile batch (merge batches when possible).
- Fetch by byte range only the tiles in view, exactly as the roof mesh does; cancel on move.
  Frustum-cull tiles (the roof mesh draws its padded bbox — do better here).
- Zoom: no trees below z14.5; fade in z14.5 → 15.2 (opacity and scale from 0), full from 15.2.
  Thin with the per-tile priority order: draw `N(z)` trees per tile, all of them from z16.
- Colour and light come from the clock: add a `trees` group to the clock keyframes in
  `clock.mjs` (lush sunlit green by day — saturated, warm, crown tops catching the sun clearly
  lighter than the ground under them; deep green at night, never black)
  and light the crowns with the same light vector the roof mesh receives
  (`applyClockLight` in `map-client.ts`). Per-tree hue/value jitter from `seed`, small (±4% L).
- Contact: draw a soft dark disc under each crown (same instance, flat quad, alpha ≤ 0.35).
  This is the "trees sit on the ground" term; it is not a cast shadow.
- Remove nothing yet: the canopy-grain raster stays; once trees draw from z15.2, fade the grain
  to 0.4 of its opacity above z15.5 so the floor reads under the trees, not instead of them.

### 1c. Budgets and acceptance

- Per pose deltas: z16.3 ≤ +6 draws and ≤ +450k triangles; z17.5 ≤ +6 draws; home ≤ +4 draws.
- Cold opening: ≤ +600 KB transferred from `trees.bin` + index; cold-start delta ≤ +150 ms
  (`scripts/measure-atlas-cold.mjs`).
- 0 renders at rest after settle (phase 1 adds no motion).
- Fail-soft: 404 on `trees.bin` → the map is identical to today (pixel diff with
  `scripts/pixel-diff.mjs`).
- Stills at the four poses × 12:30 and 23:00, plus A/B with `?trees=0` (a harness door, not a
  feature flag). Suites green.

---

## Phase 2 — Motion

Goal: things move, so it looks alive. Not generative. Ships only behind the rule below.

**The rule.** Today the map renders 0 frames at rest. Motion breaks that, so it runs only
when *all* are true: tab visible, map canvas in the viewport, `prefers-reduced-motion` not
set, `navigator.connection.saveData` not set. It ticks at a capped 30 fps through a single
scheduler (`front/src/designs/atlas/lib/motion.ts`) that calls `map.triggerRepaint()`; every
moving layer reads one shared `time` from it. When any condition fails the scheduler stops and
the map returns to 0 idle renders. **The owner has not yet approved idle animation — build it
behind `?motion=1` and default it off; the lead asks the owner before flipping the default.**

Build in this order, each its own commit with a still pair and a 5-second capture:

1. **Canopy sway** — vertex offset in the trees shader: crown top displaced by
   `sin(time*f + seed)` with amplitude ∝ height, ≤ 0.25 m. Free (same draw).
2. **Surf** — in the sea layer (`sea-layer.mjs`), animate the existing surf/shallow band:
   a slow travelling brightness along the reef line, period 6–9 s. No new draw.
3. **Sun glint** — the sun/moon path on the sea flickers with a scrolling noise. No new draw.
4. **Cloud shadows** — one full-screen pass multiplying the ground by a slow-drifting
   2-octave noise (darken ≤ 12%), drifting with a fixed wind. Clock-driven: off at night.
   ≤ +1 draw.
5. **Traffic** — small light points moving along major/minor road centrelines from
   `roads.pmtiles` z14 geometry. Instanced, ≤ 400 dots on screen, speed 20–40 km/h scaled
   to screen, headlights at night. ≤ +2 draws.
6. **Birds** (optional, last) — a few flocks of 5–12 instanced chevrons over the jungle/sea at
   altitude, boids-lite. ≤ +1 draw. Skip if it reads as gimmicky in the stills; say so.

Acceptance: with motion on, frame time at the z16.3 pose stays under 16.7 ms on this box at
30 fps cap (`scripts/measure-fps.mjs`), and total added draws ≤ +6. With motion off or any
gate condition false, renders at rest = 0 and frames are pixel-identical to Phase 1.
Suites green with `?motion=1` and without.

---

## Phase 3 — Pools and palapas (gated)

Goal: Tulum's signature details — turquoise pools that catch the sun, thatched palapa roofs.
Not generative: a segmentation model tags pixels, it does not draw them.

**Gate: imagery licence.** Do not start until the lead confirms an imagery source we may
derive data from (own drone capture or a licensed provider). Most satellite/basemap terms
forbid derived data; never scrape a web map. Until then, do only 3a.

- 3a (allowed now): pools from OSM (`leisure=swimming_pool`) — count them per town in
  `docs/POOLS.md` and draw them as a flat water material with the sun glint from the sea layer.
  Report coverage honestly; it will be low.
- 3b (after the gate): run an off-the-shelf open segmentation model over the licensed tiles
  for classes pool and thatch roof; vectorize, simplify, snap palapas to building footprints
  (a palapa attribute on the roof, using a thatch roof material in the roof mesh), pools as
  polygons. Precision first: report precision/recall on 200 hand-checked samples; ship only if
  precision ≥ 0.9.
- One rented GPU run, compute cost expected in single-digit dollars; report the real cost.

---

## Phase 4 — Cinematic frames (generative → SOL)

Goal: the opening film per city and the hero frame per area look art-directed, then hand off
to the live map. Generated once, stored as static, content-addressed files; never per visitor.

### 4a. Yours: the control frames

- Extend the capture tooling (start from `scripts/capture-ship.mjs`) to export, for a given
  camera path at fixed timesteps: the beauty frame (current renderer), a **depth** buffer
  (linear, 16-bit PNG), a **normal** buffer, and a building/road/water/tree **ID mask**.
  Depth/normal/ID come from a capture-only render mode of the existing layers; it must not
  change the shipped render path (pixel-diff proof).
- Paths: the arrival film per published city (22.8 s; export at 12 fps → ~274 frames) and
  one hero pose per area. Write `docs/evidence/atlas-alive/control/<city|area>/`.
- Write a manifest per path: camera keyframes, timesteps, resolution, clock moment.

### 4b. HAND-OFF → SOL (openai/SOL, medium)

SOL owns: choosing the model/provider, the prompts and style direction, generating stills
and video conditioned on the depth/normal/ID frames, retakes, and cost tracking. SOL must
deliver with each output: the exact conditioning inputs used, cost, and a **truth check** —
edge/ID agreement between the generated frame and our ID mask (target IoU ≥ 0.85 on buildings
and coastline; no invented buildings, no removed ones). Outputs that fail are not delivered.
Expected spend: tens of dollars for stills, low hundreds for the films including retakes.

### 4c. Yours again: the hand-off player

- The opening plays the generated film (or a still with slow parallax) as a `<video>`/image
  under the UI, then crossfades to the live map at the film's last frame. The live camera must
  be at that frame's exact pose before the crossfade starts (the film's end keyframe *is*
  the arrival camera's end state). Crossfade 600–900 ms.
- A small "Illustration" label is visible while generated imagery is on screen
  (EN/ES copy via `copy.ts`); real-estate listings must never be represented by generated pixels.
- Cold budget: the film must not delay the map — the live map loads behind it; if the film
  is not ready by first paint, play the live arrival as today. Video ≤ 2.5 MB per city at
  1440 px, AV1 + H.264 fallback, phone variant at 720 px.
- Full opening on every visit stays (owner rule): the film replaces nothing on repeat visits
  unless the lead says so.
- Acceptance: entry test 2/2, arrival suite green, no CLS from the swap, crossfade has no
  visible jump (pixel-diff of last film frame vs first live frame, report the mean delta).

---

## Order and hand-offs

| Phase | Who | Depends on | Ships to test when |
|---|---|---|---|
| 1 Trees | DeepSeek | clock merged | budgets met, suites green, lead review |
| 2 Motion | DeepSeek | Phase 1 | built behind `?motion=1`; default needs the owner |
| 3a OSM pools | DeepSeek | Phase 1 | with Phase 2 or alone |
| 3b Segmentation | DeepSeek | imagery licence (owner) | precision ≥ 0.9 |
| 4a Control frames | DeepSeek | Phase 1 (trees in the frames) | evidence only |
| 4b Generation | SOL medium | 4a | truth check passed |
| 4c Player | DeepSeek | 4b | entry/arrival green, lead review |

Stop and report instead of guessing when: a source path or licence differs from this plan;
a budget is exceeded by more than 20%; a suite fails twice; or a step needs anything
generative. Report format each time: what you changed (files, commit), what you ran, what you
saw (numbers, stills), what is not done.
