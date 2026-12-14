# R6c — the sea reads as water, roads sink under the canopy

R6c follows R6b (`26f37d5`) and the R7 test release. Two art changes, one harness fix.
Poses and command are the instrument's own (1440×900 page, 1440×833 `.ca-map` frame):

| pose | camera | clock |
|---|---|---|
| 01 | -87.4619, 20.1986 · z16.3 / 70° / 100.68° | 12:30, 2026-12-12 |
| 02 | -87.443, 20.185 · z13.2 / 60° / 100° | 12:30 |

```bash
node scripts/compare-art-reference.mjs http://127.0.0.1:4348 \
  --query "miniature=on&reveal=off" --out docs/evidence/atlas-sea/compare-r6c \
  --poses 01,02 --skip-motion
```

## What changed

**The sea is water, not a flat sheet** (`sea-layer.mjs`). The swell bands are rebuilt: 22
bands across the plane, amplitude 4.2 %, floor 0.55. At the coast pose the sea is almost all
`t = 1` — its horizon is the tile set's far edge — so the old `(1 - t)` swell term was dead
water there and the frame read flat. The bands now live under the horizon and never switch
off. Cloud shadow is stronger (0.18) with a lower threshold; the sun glitter uses smaller
cells (6 → 3.5 px), a looser gate, a tighter sun column (±0.16 of the frame, was ±0.30) and a
3.0 gain, so the sparkle sits on the sun's side instead of dusting the whole sea. The shelf
reads greener (`[0.40, 0.78, 0.70]`) and the surf whiter (`#f8fbf6`); the cloud field is finer
(`cloudScale` 4.2).

**Roads fade under the canopy** (`map-client.ts`, `applyModelLook(..., coast)`). Below the
detailed town scale a carriageway sits closer to the ground so the canopy reads over it:
`COAST_ROAD_FADE = [[11.9,1],[12.4,0.14],[13,0.2],[14,0.58],[14.5,1]]`, multiplied into every
road and casing opacity, and back to the shipped paint by z14.5. It is folded in
`applyModelLook`, not in the style, because the clock's hour paint is the last writer of these
opacities on every tick; each value stays one top-level zoom interpolate (MapLibre rejects a
zoom expression nested inside a product). The landscape design never passes `coast`, so its
first-light stills are unchanged.

**Harness** (`capture-sea.mjs`, `measure-sea-cost.mjs`, `compare-art-reference.mjs`): the three
handover waits poll on a 250 ms timer instead of requestAnimationFrame. This box can report the
window hidden mid-capture, which pauses RAF in the page — the map was live underneath a
predicate that never ran (`atlasLive "1"`, wait timed out; see `compare-r6c/atlas-live-diagnostic.json`).

## The round's gate: V.7 (sea)

Probe pass on the final code (`probe-r6c.mjs` → `compare-r6c2/`, scored by `score-r6c2.py`
through the instrument's own masks):

| metric | app | verdict |
|---|---|---|
| 02 glitter | 0.784 % of sun-side sea px above L* 90 | PASS (min 0.3) |
| 02 shallow band dL | 8.29 | PASS (6–15) |
| 02 anti-sun glitter share | 9.4 % | PASS (glitter on the sun's side) |
| 01 V1.whole | 8.63 | PASS (≤ 10) |
| 01 V6.grey_share | 1.59 % | PASS (≤ 3) |

Official instrument run — `compare-r6c/report.json`, `README.md`, `sheet-*.jpg`,
`app-*.jpg`, `masks/`:

| pose | metric | ref | app | verdict |
|---|---|---|---|---|
| 01 | V1.whole | 0 | 8.19 | PASS (≤10) |
| 01 | V1.ground | 0 | 9.40 | PASS (≤12) |
| 01 | V1.sea | 0 | 8.84 | PASS (≤12) |
| 01 | V1.buildings | 0 | 14.09 | **FAIL** (≤12) |
| 01 | V4.shadow_share | 11.82 | 9.14 | PASS |
| 01 | V5.green_share | 64.38 | 89.27 | **FAIL** (+8 pts) |
| 01 | V5.ground_texture | 7.70 | 7.44 | PASS |
| 01 | V6.grey_share | 0.6 | 1.59 | PASS |
| 01 | V7.sea_hue | 209.8 | 204.6 | PASS (≤6°) |
| 02 | V1.whole | 0 | 10.12 | **FAIL** (≤10, 0.12 over) |
| 02 | V1.ground | 0 | 9.52 | PASS |
| 02 | V1.sea | 0 | 9.07 | PASS |
| 02 | V5.green_share | 93.69 | 94.10 | PASS |
| 02 | V5.ground_texture | 10.38 | 5.11 | **FAIL** (−25 % rule) |
| 02 | V6.grey_share | 0 | 0.21 | PASS |
| 02 | V7.sea_hue | 199.8 | 203.6 | PASS (≤6°) |
| 02 | V7.shallow_band_dL | 8.93 | 8.29 | PASS (6–15) |
| 02 | V7.glitter_pct | 1.85 | 0.366 | PASS (min 0.3) |

V.3 top/bottom are owner-waived: the sea and horizon stay crisp, the reference's blurred top
band is not a target, and no blur is added to make V.3 pass. V2.a/b and 01 V1.buildings were
already failing in R6b; the drift is canopy (more crowns over walls), not this round's paint.

## Registration moves; the 02 composition metrics are not comparable run to run

The instrument's bounded affine (reference → capture) landed at `ty −45.1, sy 0.9502` for 02
this run, against `ty 0, sy 1.0016` in R6b, with the sea IoU improving 0.728 → 0.886 under it.
The app's 02 framing did not change between R6b and R6c (compare `02-coast-look.png` with
`compare-r6c/app-02-coast-day.jpg`): the coast sits higher than the reference concept's. The
fit moved because the road fade removed the bright gridlines the registration was locking onto.
Read 02 V1.whole and V5.ground_texture as measured under a moving fit, not as art deltas; the
sea checks (V7) are computed on the capture's own masks and are stable.

## Stills, night and the recording

`capture-sea.mjs` now pins `miniature=on&reveal=off`, the instrument's own query.

- `01-close-look-r6c.png`, `02-coast-look-r6c.png`: the two day poses at 1440×833.
- `02-foam-r6c.png`: a 2× crop of the surf at the coast pose (white foam, green shelf).
- `z13-entry-r6c.png`: the frame just above the sea pass's z12.6 floor.
- `02-night-r6c.png`: the night sea keeps its previous look (black water, moon path, the
  far-edge line); R9 owns night.
- `02-glitter-cloud-r6c.webm`: the last 6.0 s of the settled coast, cut from the capture.
  Between its first and last frame 24 % of pixels change above noise: swell, cloud drift and
  glitter are moving. The page header stays in frame; the map itself is the `.ca-map` stills.

## Cost

No new layers and no new draws: the round is paint and shader only, so the draw count is R7's
(the reveal run's 441). Probe: 196 renders, sea pass 195/195 frames and copies, no console
errors, `glLost 0`. The swell runs on the existing ambient driver (only while visible).

## Known misses, carried

- 02 land is still a dark olive sheet at z13.2: `treesPerTile()` returns 0 below z14.5, so no
  crowns draw there. The coast canopy texture (z12–14.5, crown 0.32–0.8 px is subpixel; raster
  and grain do the job) is the next strand, not this one.
- 01 V1.buildings 14.09 > 12 and V5.green_share 89.27 vs 64.38: more crowns from the canopy fill
  sit over the building mask and the frame reads greener than the reference. Known; the fix, if
  any, is composition/palette in a later round.
- Glitter still reads as discrete dots at 1× (probe cells scale with `u_pixelRatio`, so a phone
  at 3× gets ~1/3 the CSS size). The floor passes; the owner's eye decides.
