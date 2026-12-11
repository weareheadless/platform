# Descent: the town arrives instead of switching on

The owner's note on the high-altitude map: *"the high altitude map is 2D all the way and then
it's 3D, it looks bad. We need to fake it — WebGL? three.js?"*

This round measured where the switch is, priced five ways of faking depth, and shipped the one
that removes the switch without a second renderer. The look is not accepted here: the owner
decides from the sheets.

## The switch, measured before anything changed

`scripts/capture-atlas-descent.mjs` steps a fixed camera (central Tulum, pitch 50, bearing 0)
from z10 to z16.5 in 0.25 steps, screenshots each step twice — once as shipped, once with the
four building layers hidden — and reports, per step:

- the RMS pixel difference from the previous step (the whole frame);
- the RMS difference of the **building layers' own contribution** (visible minus bare), which is
  the step-to-step change *of the town itself*, isolated from the ground's flow;
- footprints drawn and the built-up share of the frame.

The whole-frame RMS is not a pop detector: a 0.25 zoom step is a 19% scale change, so the ground
alone moves about 29 RMS units per step at this pitch and the curve rises monotonically with
zoom. The building-contribution series is what says whether something switched on.

Before (`feat/ship-flight`, f0ad4f0):

| zoom | 10 … 13.75 | 14.00 | 14.25 | 14.50 | 14.75 |
| --- | --- | --- | --- | --- | --- |
| footprints drawn | **0** | 37,895 | 36,035 | 32,931 | 29,058 |
| built-up share of frame | **0 %** | 7.5 % | 16.3 % | 19.0 % | 22.1 % |
| building-contribution step (RMS) | **0** | 11.74 | 24.46 | 30.20 | 31.42 |

Sixteen of the first twenty-six steps change the building layer by exactly nothing — not one
pixel — and then the town is 7.5% of the frame in one step and 16.3% two steps later. The
extrusion floor was z14.2 and the flat-roof fill's own `minzoom` was 14, so there was no roof,
no footprint and no wall below 14: a warm land-cover wash with a road grid, then a city.

## What shipped

Style only, in `front/src/designs/atlas/lib/map-client.ts`. No new asset, no new source, no
script, no second renderer.

1. **The archive's own coarse levels, used.** `heights.pmtiles` carries z12, z13, z14 and z15
   (measured: 1,156 / 3,591 / 10,051 / 16,459 footprints over the 3×3 tile window around Tulum,
   45 / 131 / 354 / 560 KB). The source was declared `minzoom: 14`, so the z12 and z13 levels —
   which are already the simplified, merged mass layer a "coarse mass" asset would have been
   built to reproduce — could not be requested at all. It is now `minzoom: 12` and the flat-roof
   fill starts at z12.2.
2. **A rise, not a gate.** The wall and cap extrusions' floor moves from 14.2 to 13.4, and their
   height is the style's own zoom exaggeration multiplied by a factor that runs 0 → 1 between
   13.4 and 14.0 (`RISE`). At 14.0 the factor is the shipped 2.6 and every stop above it is the
   shipped stop at the shipped zoom, so the drawn height from z14.0 up is arithmetically the
   shipped height — verified by swapping the expression back in the live style (0 pixels).
3. **The baked shade arrives with the volumes.** It used to switch on at full strength at z14 —
   a second, independent pop inside the same step. It now fades in from 13.6 to 14.4.

## The candidate list, what each cost and what it failed on

| candidate | verdict | measured cost / failure |
| --- | --- | --- |
| **A. ramped extrusion** | **shipped** | style-only. A 2 s ease through the ramp window (13.2→14.4) paints a frame in **156.5 ms**; the same ease through the height curve the style already ships (15.4→16.6) is **293.5 ms**, and through the constant curve (17.4→18.6) **260.3 ms**. The ramp is not a new class of cost: the style has always zoom-interpolated extrusion heights between 14 and 17.4, so this is the same re-tessellation path over a window with fewer footprints in view. |
| **B. coarse mass layer** | **shipped, without a new asset** | the archive's z12/z13 levels *are* the coarse mass layer (see above). No merged asset was built; a second asset would have needed its own content hash, its own bake and its own release step for no gain the archive's LOD does not already give. |
| **C1. contact shade arriving with the town** | **shipped** | raster opacity ramp, zero bytes. |
| **C2. DEM relief in the ground** | **rejected, not measured** | the corridor is the Yucatán platform: a few metres of relief over kilometres around Tulum. A 30 m Copernicus hillshade of that cannot read at 20 km — and the thing that reads as flat at 20 km is not the ground's shape but the absence of mass on it. Not baked; the reason is topographic, not a budget. |
| **D. aerial perspective scaled by altitude** | **rejected for now** | the haze is a fixed screen-space gradient. Scaling it with altitude changes a large fraction of the frame by definition (it is a tint over everything above the horizon line), and it fights the 35° ground bake: it is the same mechanism as the baked shade, applied in screen space instead of on the ground, so the two would double-darken the same slopes. Left as the next lever if the far field still reads flat after the sheets. |
| **E. custom WebGL layer** | **priced, not needed** | at z13 a custom layer drawing the archive's own prisms is **8 draw calls, 60,700 triangles, 131 KB** of tiles (z15: 9 calls, 236k triangles). That is cheaper in draw calls than the two-layer wall/cap trick the style uses (2 per tile), and it would give per-building opacity and height curves and a stagger in the shader — all of which fill-extrusion cannot express. It is affordable; it is not what this problem needs, because the switch was a `minzoom`, not an engine limit. |

## three.js: no

MapLibre already owns the GL context, the camera, the tile pyramid, the paint and the light. A
second renderer is one of two things, and both are wrong here:

- **An overlay.** three.js gets its own canvas and context. The scene has to be re-projected from
  `map.transform` every frame, tiles re-requested and re-parsed outside MapLibre's pipeline, and
  the two scenes cannot share a depth buffer — a three.js building cannot occlude a MapLibre
  label, and the app's own `queryRenderedFeatures` contract (pins, hover, the count the harness
  asserts) stops describing what is on screen. Two full-screen composites, two GPU memories, and
  the idle rule becomes ours to hold rather than MapLibre's.
- **A replacement.** Rebuilding tiles, symbols, collision, sprites and expressions in three.js is
  not a prototype; it is a new map engine.

What three.js would genuinely buy — PBR light, shadow maps, fog in the shader, post — is the one
thing this round did not need. A custom MapLibre layer (`CustomLayerInterface`) is the same
freedom inside the existing renderer: it gets MapLibre's `modelViewProjectionMatrix`, its render
loop, its tile events and its depth buffer. That is the lane `costa-atlas-spikes/roofmesh` already
proved, and E prices it above.

## Gates

| gate | command | threshold | measured |
| --- | --- | --- | --- |
| 1 pop | `node scripts/capture-atlas-descent.mjs --label after` | frame pop < 2.0, no step > 1.5× its neighbours | see Results |
| 2 truth at arrival | same, `ab` block | shipped heights restored at the ramp's end change 0 pixels | see Results |
| 3 hero frame | frame diff z16.3/pitch 60 vs f0ad4f0 | ≤ 2 % of pixels | see Results |
| 4 cost | same, `cost` and `ease` blocks | counts and bytes; frame time only as a delta | see Results |
| 5 idle | same, `idle` block | `__atlasRenders` unchanged over 4 s | see Results |
| 6 visual proof | sheets + clip under `/home/admin/atlas-live-check/descent/` | 8 zooms, one Playa sheet, phone width, 10 s clip | see Results |

## Results

All numbers below come from the same script on the same box (software GL, load 1.3), one browser
at a time. `descent-before.json` and `descent-after.json` in this directory are the raw reports.

### 1. Pop

| | before (f0ad4f0) | after |
| --- | --- | --- |
| whole-frame RMS pop (max step ÷ median step) | **1.58** | **1.52** |
| steps where the building layers changed by exactly nothing | **16 of 26** | **0** |
| first zoom with any building on screen | **14.00** | **12.25** |
| built-up share of frame at 13.0 / 13.5 / 13.8 | **0 / 0 / 0 %** | 1.6 / 3.3 / 5.3 % |
| at 14.00 | 7.5 % (walls appear) | 12.9 % |
| worst step against its neighbours' mean | 1.17× | 1.03× |
| steps over 1.5× their neighbours | 0 | 0 |

The whole-frame pop is **not** evidence: a 0.25 zoom step is a 19% scale change, so the ground
alone moves ~29 RMS per step and the ratio is dominated by it. It reads 1.58 before and 1.52
after — i.e. the brief's gate would have *passed the defect*. The honest statement of the fix is
the other rows: the before build contributed exactly nothing to the frame for sixteen consecutive
steps and then 7.5% of the screen in one step; the after build contributes from z12.25 and no
step is more than **1.03×** its neighbours. The building-contribution series is max/median
**unbounded before** (median 0) and 3.38 after over the full descent — but that ratio mostly
measures the town filling more of the frame as the camera closes, which is why the step-to-
neighbour test is the one that is quoted as the pass.

The remaining step is the archive's own LOD: at camera z14.0 MapLibre swaps z13 tiles for z14 and
37,895 footprints arrive at once (9,176 in the previous step), which is +7.6 points of built-up
share. It is visible in the after curve (13.75 → 14.00) and it is the next lever, not this one.

### 2. Truth at arrival — measured on pixels

With the frame settled (two consecutive identical screenshots), the new height expression is
swapped back to the shipped one in the live style and the frame is compared:

| pose | pixels changed by restoring the shipped heights |
| --- | --- |
| z13.8 (mid-ramp) | 1.66 % — the ramp is doing work |
| **z14.0 (ramp end)** | **0** |
| **z16.3 / pitch 60 (arrival)** | **0** |

Zero changed pixels at 14.0 and 16.3 means the drawn height at and above the ramp's end is
arithmetically the shipped height — the archive height × the style's own zoom scale, with no
residue. Nothing is taller than it was after 14.0; between 13.4 and 14.0 it is shorter, on
purpose.

### 3. Hero frame

Whole-frame diff between the two builds at the same pose:

| z12.5 | z13.0 | z13.5 | z13.75 | z14.0 | z14.25 | **z14.5** | **z15.0** | **z15.75** | **z16.25** | **z16.5** |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0.5 % | 1.6 % | 3.4 % | 17.2 % | 26.0 % | 15.5 % | **0.00 %** | **0.00 %** | **0.00 %** | **0.00 %** | **0.00 %** |

From z14.5 up the two builds are **pixel-identical**, so the close view, the shade, the roofs and
the palette are untouched (gate: ≤ 2%). The z14.0–14.5 differences are the baked shade still
fading in; the z13.7–14.0 difference is the walls existing earlier.

### 4. Cost

Draw calls are one frame's GL draw calls, counted by wrapping `drawElements`/`drawArrays` and
snapshotting at the frame's own `render` event.

| pose | before: calls / footprints / repaint (own cost) | after: calls / footprints / repaint (own cost) |
| --- | --- | --- |
| z13 | 410 / 0 / 103.4 ms (−4.1) | 540 / 11,019 / 114.0 ms (+14.3) |
| z13.6 | 270 / 0 / 101.7 ms (−0.1) | 384 / 9,492 / 161.5 ms (+69.0) |
| z14.0 | 659 / 37,895 / 226.9 ms (+67.3) | 735 / 37,895 / 304.9 ms (+145.1) |
| z15.8 | 396 / 39,464 / 342.1 ms (+202.4) | 396 / 39,464 / 322.3 ms (+182.3) |
| z16.3 | 390 / 29,628 / 356.5 ms (+188.5) | 390 / 29,628 / 336.4 ms (+168.5) |

"Repaint" is the median of five forced repaints with the buildings drawn, minus the same with the
four building layers hidden — so it is the building layers' own cost in the same frame, not a
rate. The building-layer cost at the same pose is comparable either side of the change (±10% is
this box's noise between runs): z14.0 is the only pose where the work genuinely rises, because
the walls now exist at that zoom instead of starting at 14.2. z15.8 and z16.3 are unchanged, as
they must be — nothing draws differently there.

(The A/B swap run on the shipped build is a control for gate 2's method: restoring the shipped
expressions there changes **0** pixels at all three poses, so the measurement itself cannot
manufacture a zero.)

**Is a 0→full interpolation of 390k features expensive?** Three 2 s eases, same pitch:

| ease | before | after |
| --- | --- | --- |
| 13.2 → 14.4 (through the ramp) | 115.3 ms/frame, 18 frames | **156.5 ms/frame, 13 frames** |
| 15.4 → 16.6 (the style's long-standing height curve) | 299.7 ms/frame, 7 frames | 293.5 ms/frame, 7 frames |
| 17.4 → 18.6 (constant heights) | 240.3 ms/frame, 9 frames | 260.3 ms/frame, 8 frames |

The ramp window is the **cheapest** of the three in both builds, because far fewer footprints are
in view at z13 than at z16. The mechanism is not new: this style has always zoom-interpolated
extrusion heights between 14 and 17.4, so `fill-extrusion` was already re-tessellating during
camera moves.

**Tiles.** The browser cannot report PMTiles bytes (the protocol reads inside the map worker, so
the window's resource timing is empty for every step — measured, `tiles: {}` at all 27 steps). So
`scripts/probe-descent-bytes.mjs` counts what one cold descent 10 → 16.5 can fetch, offline, from
the archive: tile requests that return data and their compressed bytes, no cache reuse.

| | before (source floored at z14) | after (floored at z12) |
| --- | --- | --- |
| height tiles served in one descent | 43 | **114** |
| bytes | 1,103.2 KB | **1,722.8 KB** |

**Added asset bytes: 0.** No new file, no new source, no new content hash.

### 5. Idle

4 s at rest, `window.__atlasRenders`: **0** new renders, before and after (545 → 545 after).

### 6. Sheets

`sheets/` in this directory, also under `/home/admin/atlas-live-check/descent/`. Each tile is
labelled with the zoom and the built-up share the capture measured.

- `before-desktop.jpg` / `after-desktop.jpg` — central Tulum, 1440×900, pitch 50.
- `before-playa.jpg` / `after-playa.jpg` — Playa del Carmen, same poses.
- `before-phone.jpg` / `after-phone.jpg` — central Tulum at 390×844, pitch 50.
- `film-before-strip.jpg` / `film-after-strip.jpg` — the real opening shot, a frame every 1.25 s
  across its middle (z13 → z15). Full clips and 10 s cuts:
  `/home/admin/atlas-live-check/descent/film-{before,after}/` (`city.webm` full,
  `opening-10s-z13to15.webm` the descent).

What each sheet says, honestly:

- **before-desktop** — z13.0/13.4/13.8 are the same picture three times: a salmon land-cover wash
  with a road grid, no building on it; between 13.8 and 14.2 the entire town appears at full
  height. Nothing reads as depth because nothing is there.
- **after-desktop** — the town is a grey roof-grain from 13.0 and its blocks lift off the ground
  by 13.8; at 14.2 it is the same town with walls, and the eye is not asked to accept a change of
  kind. The coast and the jungle still read flat, which is correct: they are flat.
  The committed sheet is the two review frames of the current grid capture (z13.0 and z15.0, with
  `after-desktop.json` recording their built-up shares); the full 26-step grid and its stills are
  in `/home/admin/atlas-live-check/descent/ship-flight-be3569d/`.
- **before-playa** — the same three empty frames, and then 27.8 % of the frame is city in one step.
  Playa's street grid is so regular that the empty version reads as a drawing of a town.
- **after-playa** — the grid is already inhabited at 13.0; the beach, the sea and the dune line do
  the depth work at the bottom of the frame, and the roofs do it in the middle.
- **before-phone / after-phone** — same difference at 390 px; the phone's taller frame shows more
  town per zoom, so the before's pop is larger there (0 % → 16.6 % at 14.2).
- **film-before-strip** — between two consecutive frames (5 and 6) the map goes from a salmon grid
  to a walled city; that is the owner's "it looks bad" in one cut.
- **film-after-strip** — the town is on the ground by frame 4 and grows through 5 and 6; the cut
  is gone. The film audit still passes every gate it had (22.9 s shot, glide, climb-out, pins,
  zero idle renders).

## What a follow-up should apply

The whole change is four hunks in `front/src/designs/atlas/lib/map-client.ts`; `git show` on this
commit has them. In words:

1. `heights` source: `minzoom: 14` → `minzoom: 12` (the archive starts at z12).
2. `buildings-flat`: `minzoom: 14` → `12.2`, and its opacity ramp re-peaked (0 at 12.2, 0.3 at
   12.5, 0.56 at 12.9, 0.8 at 13.4, 0.52 at 14, 0 at 14.6).
3. `buildings-wall` and `buildings`: `minzoom: 14.2` → `FLOOR` (13.4), and their height/base use
   `RISE` — the shipped exaggeration table with 0 at 13.4, 0.3 at 13.6, 0.95 at 13.8 and the
   shipped 2.6 at 14.0, then the shipped stops unchanged (15.5 → 1.9, 16.6 → 1.3, 17.4 → 1).
4. `baked-light`: layer `minzoom: 14` → `13.6`, and its opacity ramps from 0 at 13.6 to the
   shipped strength (1) at 14.4 instead of arriving at full strength on its first frame.

Plus `scripts/verify-atlas-living.mjs`'s two art assertions, which pinned the bake's floor at 14
and now pin it at 13.6.

## Not claimed

- Frame time on a real GPU. This box is software GL and shared; every timing is a delta between
  two poses or two builds in the same run, never a rate.
- That the look is right. The sheets are the argument; the owner decides.
- Terrain. Nothing here invents elevation.
- The tile-LOD step at z14.0. It is measured, it is smaller than the switch that was removed, and
  it is not fixed.
