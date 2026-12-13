# R4 + R5: subtract, and the building palette

The round: take the pale mint wash, the cyan-grey roads, the scattered labels and the uniform tan
town out of the living map, and put the reference's materials in their place — deep green
classified ground, warm sand streets, a mixed warm building palette.

Everything here is at the two day poses of `PLAN.md` V, `?miniature=off`, 1440x900 (the map
element is 1440x833, the frame the reference shares):

| pose | camera | clock |
|---|---|---|
| 01 | -87.4619, 20.1986 · z16.3 / 70° / 100.68° | 12:30, 2026-12-12 |
| 02 | -87.443, 20.185 · z13.2 / 60° / 100° | 12:30 |

`before` is `2846f22` (cast shadows landed, tree quiet); `after` is this round's build. Both were
shot with the same instrument, one browser, one page per pose.

Files changed: `front/src/designs/atlas/lib/map-client.ts`, `…/clock.mjs`, `…/clock.d.mts`
(the optional `landcover.region` sample). No layer, source, zoom range or asset was added, so the
map set hash does not move and cold bytes do not change.

## Stills

`before-01-close.jpg`, `after-01-close.jpg`, `before-02-coast.jpg`, `after-02-coast.jpg` are the
page at 1440x900; the `-map.jpg` twins are the map element alone (1440x833), which is what the
instrument and the reference compare.

## R4 — subtract

**Roads.** One warm sand for every carriageway class (`#e0cda9`), no grey family split by road
class, width −40% on every road, casing and path layer. Above z14 a road has no casing by day; the
casing is restored by the clock's `windows` factor at night, because R9's street lights are drawn
on it. Footpaths, cycleways and tracks keep the same sand at 0.45 opacity — they are not
carriageways.

Road pixels as a share of land: 4.52% → 2.56% at 01, 16.25% → 10.46% at 02 (the masks count the
roads the style draws, so this is the width change plus the dropped casings).

Road-to-ground luminance contrast, measured on the frame's own road mask against the ground within
6 px of it: **1.10:1 → 2.09:1** at 01, 1.09:1 → 2.07:1 at 02. The plan's 1.3:1 form is not
reachable by a sand road on a deep canopy — the reference's own roads are pale sand on dark crowns,
several times 1.3:1 — so it is reported here, not reached. What the round did remove is the grey
band the brief objected to: before, the road had almost no luminance contrast and read as a cool
grey line on pale ground; now it is a sand line on jungle.

**Labels.** Street names are drawn from z17 up and only on primary roads. The basemap's POI dots
and their names (`pois`, `poi-label`) and the homes' price labels are off by default. The product
affordances stay: the nearby-place chips and their links in the drawer, the focused place's ring
and name, and the selected home's capsule.

Rendered label census, counted from the map's own collision result on the live frame (the
`--merged` roads copy included, because above z14 that is the layer that draws the names):

| pose | before | after |
|---|---|---|
| 01 | 17 (11 street names, 1 POI name, 5 prices) | 0 |
| 02 | 4 (1 POI name, 3 prices) | 0 |

`places` and `hood-name` are hidden at these zooms by the app itself, so the census reads zero for
them in both runs.

**Land-use washes.** The `urban` tint, the pitch, playground, cemetery and rock fills are kept only
for the region entry (`maxzoom 12.5`); from the area view up the ground is the classification.

**The classified ground.** The raster's own class colours are pale: ESA WorldCover's tree class is
(155,186,133), L\* 72. That is the mint, and no vector wash causes it. The clock's `landcover` group
is re-keyed for the day: this engine's raster brightness is a scale, not a levels stretch —
`out = in * (max - min) + min`, measured on the frame this round started from — so `max 0.44`
is what takes the class down, and `saturation 0.36` puts the chroma back. Measured on the archive's
own colours: tree → L\* 36, hue 130, C\* 17; built-up → a warm dark clay; bare → olive, which is why
the beach keeps its own `beach` layer and surf line.

The re-key is scoped by zoom: `region` is the same group at the z9 entry, and both raster layers
interpolate from it to the re-keyed values over z12.2–12.9, so the z9 frame keeps the ground it was
reviewed with. (Its road lines do move to the sand colour, because the road change is the round's
and applies at every zoom; the width change is the workspace's only — `RW` keeps the reading pages'
roads at their shipped widths.) The vector greens (`vegetation-dark/mid/park`) are a wash *over* the
raster and lighten it, so they fade out over the same window; from z12.9 up the ground is one
material.

The tree-only mottle (`canopy-grain`, RGB 18,49,59 at alpha 0.30) was painted with
`brightness-max 0.30`, which stretched its ink to (38,153,190) — a bright cyan wash on the canopy.
It takes identity levels now and reads as shade, at 0.55 opacity (0.4 × above z15.5 as before).

## R5 — the building palette

Walls take five families by the stable `wall` value, as a step (a step, not a ramp: a town is
families in proportions, not a gradient): warm white 35%, cream 30%, sand 15%, terracotta 15%,
brick 5%, hexes sampled from 01. Roofs stay a near-neutral *value* ramp (the measured L\* range is
untouched); their hexes are warm instead of cool, because the reference's roofs are warm white and
cream and a roof under b\* 4 is counted as near-neutral grey by V.6. The roof rim (the parapet ring
that already exists) is a lighter step of the same roof value, so a roof has a pale edge.

The darker band at the top of each wall is the wall's own top half-metre, drawn as a second stacked
extrusion that starts exactly where the body stops — `base = body height`, so the two solids meet
at one plane. A band drawn *over* the same span would share its side faces with the wall and
z-fight. Cost: +1 draw layer (the wall volume is now two prisms; the lower one's top face is hidden
by the upper one).

## Metrics, before vs after

From `compare-before/report.json` and `compare-after/report.json` (full tables in each
`README.md`, registration and masks alongside):

| metric | 01 ref | 01 before | 01 after | 02 ref | 02 before | 02 after |
|---|---|---|---|---|---|---|
| V1 whole ΔE | 0 | 16.20 | **10.00 PASS** | 0 | 18.00 | 10.85 (tol 10) |
| V1 ground ΔE | 0 | 21.42 | **11.63 PASS** | 0 | 24.27 | 12.36 (tol 12) |
| V1 buildings ΔE | 0 | 17.40 | 13.39 (tol 12) | — | — | — |
| V2 L\* | 43.7 | 65.23 | 51.89 | 40.2 | 70.21 | **41.56 PASS** |
| V2 a\* | -0.3 | -8.67 | -7.50 | -6.7 | -14.37 | -12.47 |
| V2 b\* | 23.7 | 16.56 | 16.56 | 25.5 | 18.29 | 17.00 |
| V4 shadow | 11.9 | 15.02 PASS | 9.50 PASS | — | — | — |
| V5 green % | 64.4 | 78.10 | 82.40 | 93.5 | 74.68 | 84.86 |
| V5 texture | 7.7 | 9.50 PASS | 8.29 PASS | 10.6 | 4.03 | 6.92 |
| V6 grey % | 0.59 | 5.05 FAIL | **2.02 PASS** | 0.00 | 0.72 PASS | 0.59 PASS |

R4's stated finish line is met: **V.6 within tolerance at both poses** (01 5.05 → 2.02, tolerance
≤ ref + 2 = 2.59; 02 0.72 → 0.59) and **the label count at 01 is 0 ≤ 5**. R5's is met in direction
and only in direction: V1 whole and ground pass at 01 for the first time, V1 buildings moves
17.40 → 13.39 and is still 1.39 outside tolerance (the reference redrew the town, so that mask
selects "the same region", not the same buildings — see `art-reference/NOTES.md`).

### V5 cannot reach the reference without canopy fill crowns — the numbers

- **02, green share:** 74.68 → 84.86 against 93.46. Still 8.6 points short. The land that is not
  green in our frame is the town fabric and its street grid; the reference fills the same registered
  region with canopy. Closing it needs crowns over the gaps between the 7.18M real trees, i.e. the
  fill-crown lane of R3 in `trees-layer.mjs`. The tolerance was not widened.
- **02, ground texture:** 4.03 → 6.92 against 10.56 (needs ≥ 7.92 for ±25%). At z13.2 there is no
  crown tile (the layer starts at z14.5) and no canopy grain (asset starts at z14), so the texture
  is the raster's own grain, compressed by the re-key. The same fill-crown lane is the fix.
- **01, green share:** 78.10 → 82.40 against 64.42. It fails *high*: at the close pose our frame
  carries more canopy area than the restyle does, and deeper green counts as green under the same
  hue/chroma test. No palette change moves it toward the reference; it is a coverage difference.

These three are stated, not worked around.

## Budget and the rest of the gate

- **0 renders at rest** at 01, before and after (`__atlasMap.renders()` over 4 s: 0.00/s).
- **No new assets, no new source, no zoom range extension**; the only additions are paint
  expressions and one extrusion layer over an existing source. Cold bytes: unchanged.
- `?miniature=off` was the mode for every capture, as the plan requires; the lens grade is not in
  these frames.
- `?look=landscape` and the reading pages' dot look are untouched: the changed style paths are
  inside the `coast` branches, and `applyModelLook` only runs on the model look.

## Known deviations

1. **The town's ground is warm dark clay, not pale sand.** The archive gives tree cover and
   built-up almost the same luminance (L\* 72 vs 73), so one global raster scale cannot keep the
   town pale while the canopy goes deep. The town now reads through its roofs, its sand streets and
   its walls; the yards between them are darker than the reference's. The honest fix is recolouring
   the built-up class in `landcover.pmtiles`, which changes the map set hash — a new asset, outside
   this round's budget of zero.
2. **Street names are visible at z17+ only.** Below that the town is unlabelled, which is what the
   round asks for; the names return one zoom after the close pose stops.
3. **V2 a\* and b\* do not pass.** The reference's land is neutral-warm on average because its town
   covers more of the frame; ours is green-dominant at the same mask. V2.L at 02 passing (41.56 vs
   40.22) is the part a palette round can own.
