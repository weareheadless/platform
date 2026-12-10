# Look C — air and coast together

Branch `design/atlas-living`, local preview only. Nothing was deployed or pushed; the test
tenant and the dispatcher were not touched. Dev preview `http://localhost:4336/explore`.

Look C is now the only code path. The round's question was not the palette but scale: the last
three rounds moved 3.1% of the landing frame by more than 12 levels and none by more than 32.
This round moves **60.6% / 31.3%** at the same camera.

## The switch, and why there is none

The round was specified as three looks behind one switch. Before A and B were captured, C was
chosen as the deliverable and the instruction was to collapse the switch to a single code path.
C is that path: there is no `look` parameter, no exported flag and no second style in the
committed code. No A or B build exists to show; the captures here are the control and C. The
lever table below is the substitute for the A/B comparison — it measures each lever on the same
frame, which is what the A/B captures were meant to reveal.

## What changed

| Lever | Constant |
|---|---|
| City landing | centre shifted **1,550 m east** of the catalogue centre (the coast runs N-S, so the sea is east of every town); z14.6, pitch 54, bearing 0. Tulum lands at `-87.451528, 20.197748` |
| Sun | baked light **elevation 35°**, azimuth 140° (shadow `1.43 × height`, toward 320°); volume light `position [1.3, 140, 55]`, same `#fff6ea` at 0.56 |
| Baked light asset | new fingerprint **`a8a6f97f1fe5`** (z14-15, 4,862,132 B); the 60° bake `b9a7388bf6a8` is untouched |
| Sea | `water #2fb7c2`, `shallow #9fe4dc`, beach `#f2e6c8` — a stated stylistic choice, not bathymetry |
| Haze | screen-space gradient on `.ca-map__fog`: warm at the top of the canvas, zero by 58% height; opacity 1 at the city, 0.38 at an area, 0.16 at a home. CSS only |
| Town shade | `urban` wash `rgba(18,49,59,0.17)` (was 0.10) |
| Roofs | value palette, cooled for the coastline light: white `#edf0ff`, pale `#d4d4e2`, light `#c0c0ce`, dark `#9e9eac`, mid `#adadbb`; flat fill uses the same values unlit |
| Jungle grain | new asset **`6a74f6eb53d9`** (WorldCover class 10 only, z14, 2,064,334 B), layer opacity 0.8 |

### The sky finding

The bundled engine is **MapLibre GL JS 5.24.1**, and its style spec does parse `sky` with
`sky-color`, `horizon-color`, `fog-color`, `horizon-fog-blend` and `atmosphere-blend`. It was
tested against the live map with an extreme sky (`fog-color: #ff0000`, every blend at 1): **no
map pixel changed**. At pitch 54-56 the horizon is above the top of the frame, so there is no
sky to draw, and this build's fog does not tint the flat Mercator plane. The haze is therefore a
screen-space gradient tied to the canvas — top strong, bottom none — not a fake vignette, and
not a style sky pretending to be one.

## Captures

1440 × 1000, headed Chromium 145 under Xvfb, software WebGL (SwiftShader), EN, deviceScaleFactor
1, one fresh browser per shot (cold cache). The city pair is at C's landing camera for both
builds, so the diff is style only; the control's own landing is the old town-centre frame.
Area and home are the workspace constants (z15.2/54, z16.4/56) reached through the app.

| | control | C |
|---|---|---|
| city | `city-control.jpg` (and `city-control-bcam.jpg` at C's camera) | `city-c.jpg` |
| area, Aldea Zama | `area-control.jpg` | `area-c.jpg` |
| home, The Curve | `home-control.jpg` | `home-c.jpg` |

The `-map` diff images are the same frames with the rail, sheet, floating cards and HUD hidden;
`diff-city.png`, `diff-area.png`, `diff-home.png` mark pixels over 12 levels in red. `diff.json`
holds the numbers.

## Pixel diff: control → C, same camera, map pixels only

| | mean ΔR / ΔG / ΔB | >12 levels | >32 levels | mean Δ luminance |
|---|---|---|---|---|
| city landing | 25.39 / 13.93 / 13.57 | **60.55%** | **31.31%** | −2.24 |
| area | 16.11 / 15.04 / 12.28 | **52.32%** | **20.64%** | −4.54 |
| home | 19.96 / 17.82 / 13.20 | **58.32%** | **24.34%** | −12.01 |

The last round's best style pass was 3.1% over 12 and 0% over 32 at the landing. This is the
same measurement, not a new one. The home loses 12 levels of mean luminance because the 35° sun
makes the roofs darker; the city nearly holds its luminance because the sea and haze replace
the dark roofs' loss with light.

## Which lever moved the pixels

Two measurements, both the 12/32-level one. **Reframe:** the control build at its own town-centre
landing vs the same control build at C's landing camera — one camera change, no style change.
**Style levers:** C at the landing, then remove one lever and diff against full C. These are
footprints in the frame, not additive shares (they overlap).

| lever removed | mean Δ (max channel) | >12 | >32 |
|---|---|---|---|
| reframe (control town centre → C camera) | 38.68 | **68.85%** | **50.18%** |
| whole C style (control → C, same camera) | 17.63 | **60.55%** | **31.31%** |
| haze gradient off | 13.00 | 33.89% | 17.49% |
| canopy grain off | 5.33 | 18.54% | 3.66% |
| sea colour reverted | 10.45 | 11.98% | 11.67% |
| roofs reverted to the creams | 2.71 | 10.27% | 3.20% |
| 60° volume light instead of 35° | 2.73 | 10.35% | 1.40% |

The composition is the largest single lever, then the haze; the palette alone is 10% of the
frame. That is the diagnosis the last three rounds missed. The 35° baked shadow is not isolated
here — it is part of the whole-style row and cannot be toggled without swapping the source.

## Roof acceptance, on rendered pixels

Method: the home camera, overlays hidden, every drawn footprint projected to its roof top,
brightest pixel in a ±2 px window, roof-like filter = height 2-14 m (the measured population),
`|a*| ≤ 8`, `L* ≥ 55`, clusters under 2% dropped; 5-means in Lab with k-means++ and 12 restarts.
The current build and C are measured by the same script, in one run each.

**C, as shipped (35° sun):**

| L* | a* | b* | share | ΔL to next |
|---|---|---|---|---|
| 80.7 | 1.9 | 3.2 | 11% | 7.2 |
| 73.5 | 1.9 | 2.2 | 5% | 5.0 |
| 68.6 | 2.1 | 2.4 | 49% | 2.1 |
| 66.4 | 2.1 | 10.6 | 4% | 7.7 |
| 58.7 | 1.8 | 1.8 | 31% | – |

**Control (60° sun, warm creams):**

| L* | a* | b* | share | ΔL to next |
|---|---|---|---|---|
| 89.7 | 0.3 | 15.1 | 4% | 6.5 |
| 83.3 | 1.8 | 14.4 | 42% | 8.4 |
| 74.9 | 2.9 | 10.5 | 50% | 17.8 |
| 57.1 | 1.4 | 11.9 | 2% | – |

**Verdict: C fails the stated pass, and the reason is the sun, not the palette.** Three C
clusters are neutral (|a*| ≤ 2.1, |b*| ≤ 3.2) and separated by 7.2-9.9 L, but the pale/light
gap is 5.0 L and the tall-roof cluster (4%, b* 10.6) is the 80 m wall grade doing what it was
asked to do. The white band is L 80.7, not 96. With the **same hexes and a 60° volume light**
the measurement was L 91.3 / 83.5 / 77.1 / 66.2, a* 2.1-2.5, b* 1.4-2.7, gaps 7.8 / 6.3 /
10.9 — four clusters, every centre neutral, pass. A 35° sun puts `sin 35° = 0.574` on a
horizontal roof instead of `sin 60° = 0.866`; a pure-white top then renders L ~84 with b* ~+8,
and a neutral top caps at L ~80. A hex cannot be brighter than 255, so **L 96 neutral is not
reachable at 35°**. The honest choice is the long shadows, not a claimed pass.

Terracotta is still **0**: the archive still has no second per-building key independent of
height, and 0.4% is below an eight-way family. The wall stays tan (`#c9a878` at 80 m); the
neutrals did not force it to change, and the tall roofs that grade into it are the 4% cluster
above.

## Cost, cold

`transferSize` from resource timing, one fresh browser per shot. Area and home are the same
frame and the same app path in both builds, so they are the like-for-like delta; the city
landing is the look's own (different geography).

| step | control | C | delta |
|---|---|---|---|
| city at its landing | 108 req / 891 KB | 97 req / 262 KB | −11 req / −629 KB — C's frame is sea and jungle, not the dense town core |
| area (same frame) | 125 req / 1,509 KB | 117 req / 1,499 KB | −8 req / −10 KB |
| home (same frame) | 132 req / 1,578 KB | 138 req / 1,655 KB | **+6 req / +77 KB** |

The added assets are the 35° bake and the canopy grain; at home the bake is denser (longer
shadows raise alpha entropy) and the grain adds ~25 z14 ranges. The handover does not wait for
either: both sources start at z14 and the reveal test is the basemap plus painted geography.
The haze is a CSS gradient; it adds no request and no script, and `.is-live` is unchanged.

## Handover and first paint

The haze is a CSS gradient on an element that already exists in the map figure: no request, no
script, no new class, and `.is-live` keeps its definition (`docs/evidence/atlas-living/` still
asserts the entry page makes zero engine/live-map requests). The grain and the new bake are both
`minzoom: 14`, and the journey's own marks put `atlas:handover` before `atlas:descent-start`, so
neither is requested on the handover path; they load as the descent approaches the town.

On this shared machine (load average 10-11), 20 cold runs per build give:

| intent → | control | C |
|---|---|---|
| handover p75 / p95 | 1,448 / 1,574 ms | 2,289 / 2,473 ms |
| city settled p75 | 3,160 ms | 4,254 ms |

The C run's city fragment took 1.19 s against the control's 0.74 s, and its tile fetch/paint was
also slower in that window. The delta is in that request and in the shared machine, not in the
haze or the new sources (both start after the handover mark). It is **not** established as a
stable regression; a quieter machine is needed to attribute it. It is also not hidden: if the
next round needs the old handover number, this pair is the baseline to beat.

## Suites

| suite | result |
|---|---|
| `scripts/test-atlas-discovery-state.mjs` | pass |
| `scripts/test-atlas-discovery-view.mjs` | pass |
| `scripts/test-atlas-workspace-state.mjs` | pass |
| `scripts/verify-atlas-living.mjs` | **10/10** (updated: 35° bake fingerprint, value palette, canopy-grain source/layer) |
| `scripts/verify-atlas-workspace.mjs` | **11/11** |
| `scripts/verify-atlas-immersive.mjs` | **6/6** |
| `npx astro build` (front) | pass |
| map asset set | still `a07d87a4219a`; `map-assets.json` unchanged |

## What still does not read at the landing

- **The town is still a speckle.** At z14.6, at Tulum's latitude, the ground is ~5.9 m/px: a
  5 m house is sub-pixel and a 30 m block is ~5 px. White roofs and a longer shadow make the
  fabric legible, but the blocks do not become masses. The frame reads as a coast with a
  speckled town, not as a 3D city.
- **The 35° shadows are contact shade at this zoom.** A 30 m block throws ~43 m, ~7 px; a 5 m
  house ~7 m, just over 1 px. They read at area and home, and as clumped darkening at the city.
- **The town core is partly under the reading card.** The reframe keeps the catalogue town in
  the frame, but the west neighbourhoods sit behind the card at 1440.
- **The haze is a screen gradient, not a horizon.** It fades the top of whatever is there; at
  area and home it also lightens far roofs. It is tied to the canvas, not to the sky line.
- **The sea is one flat turquoise.** The coast line, the surf line and the sand band carry it;
  there is no bathymetry, no wave texture and no horizon.

## Unverified

- **Real GPU.** Software WebGL only (SwiftShader). The new work is one raster layer and one CSS
  gradient; the bake and grain add texture upload/decode, not geometry.
- **Phone decode.** A phone at home pulls the same z14 grain and z15 bake; the 77 KB delta is
  the desktop measurement, not a phone profile.
- **Sky/terrain.** The engine's `sky` was tested on the flat map only; with terrain enabled its
  fog may behave differently. Nothing here uses terrain.
- **Canopy mask at the archive's edge.** The 6.98 M grain pixels were checked against the
  landcover z13 parent tile: **1.0%** land on a parent pixel that is not within ±8 of the tree
  colour, all at class boundaries after the 2× parent-tile comparison. The grain is built from
  the class-10 mask itself, not from the upsampled archive.
- **The 35° bake's new fingerprint is uploaded and read back byte-identical** from the bucket
  (`a8a6f97f1fe5…`, 4,862,132 B) and the grain likewise (`6a74f6eb53d9…`, 2,064,334 B). The
  local assets were served under the same prefixes; no release or dispatcher change was made.
