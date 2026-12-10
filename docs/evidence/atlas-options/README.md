# Roofs, one value per house — and a wall that is not the roof

Branch `design/atlas-living`, on top of `c919e77` (this round's commit is the one that carries this file). Local preview only: nothing was deployed,
pushed, or written to production, the dispatcher or the live tenant. Dev preview
`http://localhost:4336/explore`.

The complaint this round answers: *"you just colour a percentage of the whole city in one
colour… walls and roofs are never the same colour… not a single house is the same colour, walls
and roof are different"*. Both faults were in the code, and both are now measured on pixels.

| | before (`c919e77`) | this round |
|---|---|---|
| roof key | `tone` 0-7, a ~180 m spatial hash in the archive (one tile in Tulum is 68% tone 1) | `roof` 0-255 per footprint, hashed from the footprint's own centroid |
| roof painting | 8-way `match` on `tone` | continuous ramp over `roof / 255`, six stops at the measured shares |
| walls | the same `fill-extrusion`: side faces were a darkened, height-graded version of the roof hex | a second extrusion in its own warm stucco ramp over `wall`; the roof is a 0.25 m cap on top |
| terracotta | 0% (no per-building key existed) | 0.4% of footprints (`roof == 255`), drawn as its own case |

## 1. The archive carries the key (`docs/BUILDING_FOOTPRINTS.md`)

`/home/admin/costa-atlas-spikes/heights/roofwall.py` post-processes every MVT tile at the
protobuf level: geometry bytes, feature order and `height`/`source`/`tone` are re-emitted
unchanged, and two integer properties are added. The centroid is taken per *building* — fragments
clipped by a tile edge are merged across the shared edge, and z12-z14 inherit the z15 footprint's
value — so a house keeps one value in every tile and at every zoom.

The written archive was reopened and checked:

| check | result |
|---|---|
| features with both keys, in range | 742,950 of 742,950 |
| geometry / `height` / `source` / `tone` changed from the source | 0 / 0 |
| `roof` flat over 0-249, 389,554 z15 footprints | χ² 267.2 on 249 dof (uniform = 249 ± 22) |
| `roof == 255` | 0.397% of footprints (measured warm share 0.4%) |
| a footprint whose fragments disagree | 0 |
| z12-z14 footprints carrying the z15 value | 340,692; 61 (0.018%) have no z15 counterpart and take their own centroid |
| `roof` / `wall` correlation | r = −0.003 |

Cost: the archive grew 11,377,953 → 15,467,150 bytes (+36%). Per-tile gzip means: z12 +29%, z13
+32%, z14 +34%, z15 +39% (p95 z15 20.7 KB → 29.1 KB). The two bytes per feature are the whole
of that growth.

## 2. Publishing the set, not overwriting one

`heights.pmtiles` in `/home/admin/hp-atlas/.map-assets` was replaced, `manifest.mjs --write`
produced **`85525619c70a`** (13 files), and all 13 files were uploaded to `wh-atlas-map` under
`/atlas-map/85525619c70a/` and read back, sha256 compared
(`/home/admin/costa-atlas-spikes/heights/upload_set.sh`). The old prefixes still answer:

| prefix | Range request |
|---|---|
| `a07d87a4219a` (old set, heights without the keys) | 206 |
| `85525619c70a` (new set) | 206 |
| `a8a6f97f1fe5` (bake) | 206, untouched |
| `6a74f6eb53d9` (canopy grain) | 206, untouched |

## 3. Acceptance, measured on rendered pixels

1440 × 1000, headed Chromium 145 under Xvfb (software WebGL), a fresh browser context per
camera, the same overlays hidden in both builds. Scripts: `scripts/measure-atlas-roofs.mjs`,
`scripts/measure-atlas-patches.mjs`; JSON: `metrics-control.json`, `metrics-round.json`,
`patches.json` in this folder.

### a. Per-house variation, home camera (z16.4, pitch 56)

Every rendered footprint in the block is projected to the top of its volume; the sample is the
medoid of five pixels inside that lifted ring. Colour is quantised to 32 levels per channel
(8 sRGB steps); clusters are 12-means in Lab.

| | control `c919e77` | this round |
|---|---|---|
| roof samples | 3,460 | 2,380 |
| share of the single most common colour | **29.9%** | **15.5%** |
| colours holding more than 5% | **3** | **8** |
| 12-means clusters / L\* span | 11 / 24.1 | 12 / 22.8 |
| mean L\* / b\* | 65.6 / +2.3 | 78.6 / +2.7 |
| single most common *exact* colour | 2.1% | 1.0% |

Pass: no single colour above ~20% (15.5%) and at least 8 clusters with visible L separation (12
clusters; the ramp's rendered stops are L 84.6 / 81.1 / 76.3 / 71.6 / 65.6 / 59.8, and the
distribution between them is continuous). The control's largest cluster is 19.6% *plus* its
neighbour 19.5% — one tone family split by the clustering, i.e. the "~5 spikes".

### b. Town patchiness, city landing (z14.6, pitch 54)

At z14.6 a house is about one pixel, so a pixel census cannot separate a block-painted town from
a town of roofs — it is dominated by antialiasing and by the walls of a pitched view. All three
measures are reported, with that limit stated:

| measure | control | this round |
|---|---|---|
| per-footprint roof sample, share of most common colour | 20.3% | 21.3% |
| same camera from above (pitch 0), per-pixel census | 7.2% | 6.7% |
| per 24 × 24 px block, median roof-ish colour, share of most common | 13.4% | 9.6% |
| **the town's houses, modal roof colour** (the archive values the pixels are drawn from, 26,866 footprints in the landing view) | **30.9%** | **12.9%** |

The house-level row is the one that matches what the user saw: the control paints 30.9% of the
view's houses with one hex (tones 1 and 5 both map to white; tone 3 alone is 21.8%), while the
new ramp's fullest eighth holds 12.9% and every eighth of 0-249 holds 12.4-12.9% — flat, as the
tile check says. The captures at this camera are the visual proof; the patchwork of one-hex
blocks is gone.

### c. Walls are not roofs, home camera (z16.4, pitch 56)

The wall sample is the near wall face, between the footprint's lowest screen vertex and the roof
edge above it; the roof sample is the top face. Same method in both builds.

| | roof mean L\* / b\* | wall mean L\* / b\* | ΔL\* | Δb\* |
|---|---|---|---|---|
| control | 65.6 / +2.3 | 57.4 / +3.6 | −8.2 | **+1.3** |
| this round | 78.6 / +2.7 | 63.4 / +14.3 | **−15.2** | **+11.6** |

Pass: walls warmer by at least 4 in b\* (11.6) and darker by at least 5 in L\* (15.2). The
control fails the hue test: its walls were the roof's own colour, graded — that is the fault the
user described. The reported control wall L is lower only because a wall is a side face in the
light; its b\* is the roof's.

(The isolated-block diagnostic in the harness, `wallsBlocks`, sampled the 0.25 m eave band
rather than the top face at this scale and is not used for the gate; its wall readings agree
with the town's, its roof readings do not.)

### d. Terracotta, about 0.4% and not more

| measure | control | this round |
|---|---|---|
| archive: footprints with `roof == 255` | — (no key) | **0.397%** |
| rendered roof pixels at the city camera, pitch 0 | 0% | 0.59% |
| houses sampled at home | 0 of 3,615 | 2 of 3,615 |

The archive number is exact and is the gate: 0.397% of footprints, by construction 0.4%. The
pixel classifier over-counts (0.59%) because at one pixel a warm eave or a wall edge lands in the
terracotta hue bin; it is reported as a cross-check, not as the share.

## 4. The mechanism, and its cost

MapLibre paints **one colour per `fill-extrusion`**: the side faces and the top face of a solid
share `fill-extrusion-color`, and the vertical gradient only darkens the sides. Two colours on
one footprint therefore need two solids: the wall prism (base 0, full height) and a roof cap
(base = the wall's top, 0.25 m thick) whose top face is the roof and whose side band is the eave.
The height expressions are the same interpolation, with +0.25 m added inside each zoom stop (a
`["zoom"]` expression may only sit at the top level of a property).

Cost measured here:

- **Network / tiles**: the same source and the same requests; the archive is +36% (above).
- **Geometry**: 6,914 rendered volumes at home → 13,626 extrusion features (each footprint
  submitted twice), one extra draw call per tile batch. The cap's own fill area is the roof face
  and a 0.25 m band.
- **Frame time**: **not a usable number on this machine.** Software WebGL (SwiftShader) is
  fill-rate bound and the box is shared: three paired runs gave control 529/565/602 ms and round
  506/805/935 ms at the home camera — the delta is inside run noise and its sign flips. There is
  no hardware-GPU measurement, so no performance claim is made.
- If a real GPU ever shows a material cost at z16, the fallback is already in the style: the
  flat, unlit fill carries roofs below 14.6 and the cap could be restricted above z15.5, leaving
  the wall prism only — roofs would then be the flat fill's colour, walls still the stucco.

## 5. Captures

`compare-home.jpg`, `compare-area.jpg`, `compare-city.jpg`: control left, this round right, same
absolute cameras (home z16.4/pitch 56, area z15.2/54, city landing z14.6/54), 1440 × 1000,
overlays hidden, built by `scripts/atlas-roofs-montage.mjs` from the raw frames in
`docs/evidence/atlas-roofs-living/raw-*/` (not committed).

## 6. Suites

| suite | result |
|---|---|
| `scripts/test-atlas-discovery-state.mjs` | pass |
| `scripts/test-atlas-discovery-view.mjs` | pass |
| `scripts/test-atlas-workspace-state.mjs` | pass |
| `scripts/verify-atlas-living.mjs` | 10/10 pass (art block now asserts the per-house ramp, the terracotta case, the wall ramp and no height grade) |
| `scripts/verify-atlas-workspace.mjs` | 11/11 pass |
| `scripts/verify-atlas-immersive.mjs` | 6/6 pass |
| `manifest.mjs --check --assets /home/admin/hp-atlas/.map-assets` | `85525619c70a` matches (13 files) |
| `npx astro build` (front) | pass |

The suite's timing block reports cold intent → city p75 5,793 ms on this run (20 cold runs); the
machine was shared with the capture runs and that figure is not comparable to the previous
round's 3,345 ms city-settle number, which measured a different interval.

## 7. Not verified

- **Real GPU.** No hardware WebGL frame time, so the cost of the second extrusion is stated
  structurally (2× geometry, +1 draw per tile batch), not measured.
- **Phone decode.** The archive is 36% larger; z15 tiles +39% (p95 29.1 KB). No phone was
  profiled.
- **61 lower-zoom footprints** (0.018%) whose z15 counterpart could not be matched by bbox +
  height got their own centroid hash; at z12/13 they are one or two pixels and share a roof
  value with at most their own fragment group.
- **Terracotta pixel share**: the 0.59% rendered census is a hue classification at one pixel per
  house, not an exact count; the archive's 0.397% is exact.
- **Wall palette warmth** at city and area scale is denser than the control's grey town by
  design (warm stucco). No acceptance threshold exists for the town's overall hue; the captures
  state it.
