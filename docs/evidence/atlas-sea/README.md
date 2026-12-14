# R6b — the sea at the reference's colour, the lens at its numbers

> R6c (water swell, sun-side glitter, coast road fade) supersedes the sea in this file:
> see [README-r6c.md](README-r6c.md).

The round is PLAN §V's seventh criterion (sea) and the lens's own V.3, plus the owner's 13 Dec
verdict on the tilted lens. Poses (1440×900 page, 1440×833 `.ca-map` frame):

| pose | camera | clock |
|---|---|---|
| 01 | -87.4619, 20.1986 · z16.3 / 70° / 100.68° | 12:30, 2026-12-12 |
| 02 | -87.443, 20.185 · z13.2 / 60° / 100° | 12:30 |

Before: `01-close-look-before.png`, `02-coast-look-before.png`, `02-foam-before.png`,
`02-night-before.png`, `z13-entry-before.png` (the previous build, captured by the same harness).

## Read this first: the instrument lost its WebGL context on this box

Both runs of the plan's instrument (`scripts/compare-art-reference.mjs`) were captured today while
this shared machine was heavily loaded (load 10–14). On this box the instrument's Chromium is
launched **without** `--disable-gpu-watchdog`; the close pose's tree draw (1.8 M triangles) on
SwiftShader trips the watchdog, the WebGL context is lost and restored, and MapLibre's restored
style contains **no custom layer** — the sea pass and the miniature lens are simply not in the
frame afterwards.

Measured, not inferred (`gl-probe`, a fresh page on the instrument's exact URL):

```
{"tag":"before-jump","gl":{"lost":1,"restored":1},"ctxLostNow":false,
 "sea":{"frames":43,...,"sunX":0.249,"horizon":1,"look":"model"},
 "zoom":15.8}
{"tag":"after-jump", "gl":{"lost":1,"restored":1},"ctxLostNow":false,
 "sea":{"frames":43,...,"sunX":0.249,"horizon":1,"look":"model"},
 "zoom":16.3}
```

- `frames` is frozen at the pre-loss count while the map keeps rendering the new camera, and the
  last draw's `sunX`/`horizon` are the pre-jump (default-view) values.
- The tell in the reports themselves: the `?miniature=on` run reports **glitter 0.002 %** — the
  same number as `?miniature=off` — and its V.3 is the no-lens value (see below). A live lens
  cannot produce either.

So `compare-colour/` and `compare-look/` are kept for the record but are **not scored**. The two
tables below are `offline-report.py`: the instrument's own `analyse_pose` (same masks, reference
registration, tolerances and metric code) run on the settled stills that the capture harness shot
with the watchdog flag. No browser is involved in the scoring, so the context loss cannot reach it.

The capture harness (`capture-sea.mjs`) and the probes launch with that flag, which is why the
stills and the numbers in "Sea metrics" are from live frames.

## What changed

**The sea pass runs at the coast pose.** Its floor moves z13.4 → 12.6 (layer gate and the ambient
driver's `wants`), below the coast pose's 13.2.

**The shelf is geometry, read back.** The style's own `shallow` line is the shelf: at the coast it
is 22→40 px wide with a 4→8 px blur at 0.85 opacity; the pass reads that band out of the frame it
copies as luminance and mixes water towards the clock's `shallow` colour (gain 0.9 by day, 0 by
night). Four extra taps carry it ~9 CSS px into the water, because the line straddles the polygon
edge. It writes water pixels only, so land cannot be tinted and there is no screen-row ramp.

**Foam.** The surf line widens at the coast (2.5→5.5 px at z12, 5→9 at z15) and the pass restores
it as foam from the same read-back, one threshold above the shelf.

**Hue.** `sea.deep` is the near, greener turquoise (L\* 75, hue 195) and `sea.far` the far, bluer one
(L\* 67, hue 215); they join with `smoothstep` on the water's screen depth. The day `edge` is a pale
blue, and the sun path's gain drops 0.45 → 0.16 (at the coast bearing the sun's column is on
screen, and 0.45 read as a yellow band the reference does not have).

**Glitter** (ambient clock only): round glints in CSS-sized cells on the sun's side, each cell
twinkling on its own phase, gated to the top of the twinkle so the field is glitter and not haze;
the field is a wide Gaussian at the sun's screen column, clamped on screen.

**Cloud shadows**: one low-frequency value-noise field multiplied into the sea, drifting with the
clock, amplitude 0.11 by day and 0 at night.

**The swell is gated on the driver** (`step(0.0001, u_swell)`): with the miniature off the water is
flat, so a still photograph no longer carries a frozen wave pattern. That frozen pattern, not
grain, was what the palette pass's V.3 top band measured (0.139 at 1/4 res; grain moved it 0.0007).

**The sea above the horizon**: the projected 12 km horizon now bounds only the sky band where the
source is not water, so at the coast the sea reaches the top of the frame with no bright cut line;
night keeps the strict cut.

**A settled frame after a camera move** (`?miniature=off`): one repaint on `moveend`, which cannot
loop.

## The lens (owner's 13 Dec verdict)

`miniature-layer.mjs`, `clock.mjs`:

- **No top band.** Blur is zero above the focus row; the sea, the horizon and the far shore are
  crisp in both stills. No horizon plumbing was needed because there is no upward blur left.
- **A soft foreground falloff.** The sharp band widens 0.09 → 0.28 of the frame; blur starts at
  28 % below the focus row, reaches full strength only in the last ~2 % (rampDown 0.20); the
  half-res radius is 7.7 CSS px against 17.4 before; the composite mixes by `k` directly rather
  than through `smoothstep(0, 0.55, k)`, which is where the visible transition line came from.
- **Water keeps its own colour.** The grade's warm tint and lift fade out over water, so the sea is
  not rotated green and the two passes agree about its hue. The vignette still covers the frame.

## Sea metrics (V.7) on the live stills

`measure-sea.py` (the instrument's own `sea_metrics`) on `01-close-look.png` / `02-coast-look.png`:

| metric | window | 01 | 02 |
|---|---|---|---|
| sea hue | 01 211.3 ± 6 → 205.3–217.3 · 02 200.7 ± 6 → 194.7–206.7 | **206.26** PASS | **204.21** PASS |
| shallow band (02) | 6–15 L\* | — (no 190 px of water at 01) | **8.71** PASS |
| glitter (02) | ≥ 0.3 % of sun-side sea px above L\* 90 | 0.569 % (not a criterion at 01) | **0.744** PASS |

## Tables

Both passes, scored by `offline-report.py` with the instrument's own `analyse_pose`, registration,
masks and tolerances (`report-look/report.json`, `report-colour/report.json`). The app frames are
the live stills; the reference registration is recomputed from the app masks exactly as the
instrument does.

**Look pass (`?miniature=on`, the owner's frame), live stills**

| metric | tol | 01 ref | 01 app | 01 | 02 ref | 02 app | 02 |
|---|---|---|---|---|---|---|---|
| V1.whole | dE2000 ≤ 10 | 0 | 8.06 | PASS | 0 | 9.75 | PASS |
| V1.buildings | dE2000 ≤ 12 | 0 | 10.81 | PASS | — | — | — |
| V1.ground | dE2000 ≤ 12 | 0 | 9.61 | PASS | 0 | 10.97 | PASS |
| V1.sea | dE2000 ≤ 12 | 0 | **7.01** | PASS | 0 | **6.76** | PASS |
| V2.L | \|dL\*\| ≤ 5 | 43.73 | 47.65 | PASS | 40.27 | 40.13 | PASS |
| V2.a | \|da\*\| ≤ 3 | -0.28 | -4.48 | FAIL | -6.66 | -4.42 | PASS |
| V2.b | \|db\*\| ≤ 4 | 23.72 | 18.12 | FAIL | 25.46 | 17.42 | FAIL |
| V3.top_over_mid | ≤ 0.02 | 0.0081 | 0.0972 | FAIL | 0.0011 | 0.1714 | FAIL |
| V3.bottom_over_mid | ±25 % of ref | 0.1608 | 0.2365 | FAIL | 1.0276 | 1.3035 | FAIL |
| V4.shadow_share | ±30 % of ref | 11.84 | 9.17 | PASS | — | — | — |
| V5.green_share | ±8 points | 64.25 | 89.26 | FAIL | 93.43 | 94.38 | PASS |
| V5.ground_texture | ±25 % of ref | 7.74 | 7.57 | PASS | 10.56 | 6.43 | FAIL |
| V6.grey_share | ≤ 3 % and ≤ ref+2 | 0.6 | 1.59 | PASS | 0.0 | 0.21 | PASS |
| V7.sea_hue | ±6° | 211.2 | **206.3** | PASS | 200.7 | **204.2** | PASS |
| V7.shallow_band_dL | 6–15 L\* | — | — | — | 7.21 | **8.6** | PASS |
| V7.glitter_pct | ≥ 0.3 % | — | — | — | 1.091 | **0.752** | PASS |

**Colour pass (`?miniature=off`, the palette pass), live frames**

| metric | tol | 01 ref | 01 app | 01 | 02 ref | 02 app | 02 |
|---|---|---|---|---|---|---|---|
| V1.whole | dE2000 ≤ 10 | 0 | 10.75 | FAIL | 0 | 7.93 | PASS |
| V1.buildings | dE2000 ≤ 12 | 0 | 15.68 | FAIL | — | — | — |
| V1.ground | dE2000 ≤ 12 | 0 | 12.13 | FAIL | 0 | 11.96 | PASS |
| V1.sea | dE2000 ≤ 12 | 0 | **10.23** | PASS | 0 | **6.84** | PASS |
| V2.L | \|dL\*\| ≤ 5 | 43.73 | 50.87 | FAIL | 40.27 | 41.4 | PASS |
| V2.a | \|da\*\| ≤ 3 | -0.28 | -6.85 | FAIL | -6.66 | -6.49 | PASS |
| V2.b | \|db\*\| ≤ 4 | 23.72 | 15.87 | FAIL | 25.46 | 15.34 | FAIL |
| V3.top_over_mid | ≤ 0.02 | 0.0081 | 0.0816 | FAIL | 0.0011 | 0.0111 | PASS |
| V3.bottom_over_mid | ±25 % of ref | 0.1608 | 0.5847 | FAIL | 1.0276 | 3.0013 | FAIL |
| V4.shadow_share | ±30 % of ref | 11.84 | 10.88 | PASS | — | — | — |
| V5.green_share | ±8 points | 64.25 | 82.22 | FAIL | 93.43 | 83.8 | FAIL |
| V5.ground_texture | ±25 % of ref | 7.74 | 8.89 | PASS | 10.56 | 7.42 | FAIL |
| V6.grey_share | ≤ 3 % and ≤ ref+2 | 0.6 | 2.04 | PASS | 0.0 | 0.72 | PASS |
| V7.sea_hue | ±6° | 211.2 | **207.5** | PASS | 200.7 | **205.0** | PASS |
| V7.shallow_band_dL | 6–15 L\* | — | — | — | 7.21 | **8.89** | PASS |
| V7.glitter_pct | ≥ 0.3 % | — | — | — | 1.091 | 0.002 | FAIL (no clock) |

The colour pass has no ambient clock by definition, so it cannot draw glitter; that FAIL is the
pass's definition, not a regression. The glitter criterion is scored on the look pass (0.752 %).

**Against the canopy-fill baseline at 01** (the brief's four numbers): V1.ground 12.00 → **12.13**
(+0.13 dE), V5.green_share 82.21 → **82.22** (+0.01 pt), V5.ground_texture 8.82 → **8.89** (+0.07),
V4 10.88 → **10.88** (equal). The three deltas are one capture's noise on frames from different
page loads; this round touched no land layer, and the canopy baseline's own repeat captures vary by
this much. Strictly, all three are a hair above the baseline rather than at or below it.

## Cost

`sea-cost-after.json`, pose 02, SwiftShader:

- **1 colour copy + 1 full-screen draw per painted frame** (`copies` and `draws` advance exactly
  with `frames`).
- Per repaint: **576 ms with the pass on vs 298 ms off** (Δ 278 ms) — a shared CPU rasteriser, so
  this is the pass's own cost here, not a GPU's.
- Cold load: **6,277,070 bytes over 250 resources**; the pass adds no asset.
- **0 renders at rest** with `?miniature=off`; the ambient driver is the only source of live frames
  (~30/s) when the miniature is on.

## Budget

- No new asset, no new source, no new layer beyond the pass's own geometry; the shelf and foam
  reuse the style's own `shallow` and `surf` lines.
- `npm run build` in `front/`: exit 0.
- No upload, no deploy.

## Known misses

1. **V.3 top, both poses** — look 01 **0.0972**, 02 **0.1714** (colour: 0.0816 / 0.0111), against a
   0.02 ceiling. The lens adds no upward blur by construction (`k = 0` for `dy < 0`), so this is
   content in the top band: at both poses the sea reaches the top of the frame, and its foam line,
   shore edge and glitter are high-frequency at 1/4 res. The colour pass (no lens at all) reads
   0.0816 at 01 on the same sea, which confirms the top texture is the sea, not the lens. The
   owner's actual criterion — no smear over the sea, no visible band edge — is met on the stills;
   the metric cannot separate "crisp sea" from "blurred sea" when the sea itself is textured.
2. **V.3 bottom, 01 — 0.2365 against 0.1608** (+47 %; the ±25 % window tops out at 0.201, so it is
   18 % over the window). This is the owner's sharper foreground: the falloff starts 28 % below the
   focus row and reaches full strength only in the last ~2 %, which leaves the near town crisper
   than the reference. Choosing the look over the number was the owner's instruction; the bottom
   band is no longer the flat 0.011 the shipped lens gave.
3. **V.3 bottom, 02 — 1.3035 against 1.0276** (+27 %; window max 1.2845, so 1.5 % over).
4. **V.2.b at both poses** — 18.1/17.4 against 23.7/25.5. Land palette (yellow-b), present in the
   R6a baseline and untouched by this round.
5. **V.2.a at 01 in the look pass** — -4.48 against -0.28: the grade's green cast on land. The
   colour pass is -6.85, so the lens moves it the right way but not to the reference; land grade,
   outside this round.
6. **V.5.green_share** — 82.2 (colour) / 89.3 (look) against a 64.3 reference: the canopy fill is
   greener than the reference jungle. Pre-existing class, untouched.
7. **V.5.ground_texture at 02** — 7.4 against 10.6 (-30 %). Pre-existing.
8. **V.1 whole/buildings/ground at 01 (colour)** — 10.75 / 15.68 / 12.13. Over tolerance, and
   present in the R6a baseline for whole/buildings; ground sits 0.13 dE above the canopy baseline's
   exactly-at-tolerance 12.00.
9. **The instrument's own runs** (`compare-colour/`, `compare-look/`) are invalid on this box
   today: their Chromium loses the WebGL context at load (no `--disable-gpu-watchdog`) and the
   restored style has no custom layer, so the sea pass and lens are absent from every frame. Their
   numbers are kept for the record and are not scored. This is a capture-environment fault, not a
   product one, but it also means **the shipped instrument cannot be trusted on this box at the
   close pose** until that flag is added to it.

## Reproducing

```
xvfb-run -a node docs/evidence/atlas-sea/capture-sea.mjs   http://127.0.0.1:4348 docs/evidence/atlas-sea
xvfb-run -a node docs/evidence/atlas-sea/night-shot.mjs    http://127.0.0.1:4348 docs/evidence/atlas-sea
xvfb-run -a node docs/evidence/atlas-sea/measure-sea-cost.mjs http://127.0.0.1:4348 docs/evidence/atlas-sea --tag after
python3 docs/evidence/atlas-sea/offline-report.py
```

`offline-report.py` is the instrument's own `analyse_pose` on those stills (same masks, reference
registration and tolerances); it exists because the browser instrument cannot hold a WebGL context
on this machine. On a quiet box, `node scripts/compare-art-reference.mjs … --query miniature=on`
should give the same numbers with the lens on.

## Files

- `sea-layer.mjs`, `miniature-layer.mjs`, `clock.mjs`, `map-client.ts` — the change.
- `01-close-look.png`, `02-coast-look.png`, `02-foam.png`, `02-night.png`, `z13-entry.png`,
  `02-glitter-cloud.webm` — after; `*-before.png` the same frames on the previous build.
- `report-look/`, `report-colour/` — the offline comparison tables above.
- `compare-colour/`, `compare-look/` — the shipped instrument's runs (invalid here, see above).
- `sea-cost-after.json` — draws, per-repaint ms, cold bytes, idle renders.
- `capture-sea.mjs`, `night-shot.mjs`, `probe-sea.mjs`, `measure-sea.py`, `measure-sea-cost.mjs`,
  `offline-report.py`, `check-v1.py` — the harness.
