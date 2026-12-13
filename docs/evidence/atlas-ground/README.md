# R6: the ground is the reference's ground

The round: stop grading ESA WorldCover's class colours in the clock and put the reference's
ground in the archive itself — deep olive jungle, warm pale town fabric, sand beach — then read
the result against the concept frame at the two day poses.

Everything here is the two day poses of `PLAN.md` V, at `12:30` on `2026-12-12`, page 1440x900
with the map element at 1440x833 (the frame the reference shares):

| pose | camera | clock |
|---|---|---|
| 01 | -87.4619, 20.1986 · z16.3 / 70° / 100.68° | 12:30 |
| 02 | -87.443, 20.185 · z13.2 / 60° / 100° | 12:30 |

`before` is `77a5f66` (R4+R5 landed: subtracted roads and labels, the building palette). Its
stills and metrics are the R4+R5 round's `after` (`docs/evidence/atlas-palette/`), copied here
as `before-*` and `compare-before/` — same commit, same camera, same instrument.
`after` is this round's build, captured fresh, one browser, one page per pose.

## Files changed

- `front/src/designs/atlas/lib/clock.mjs` — `SUNNY_DAY.landcover` is the identity map
  (`opacity 1, min 0, max 1, contrast 0, saturation 0`) and loses `region`; the vector greens
  are re-keyed to the archive's own olive (`#3c4226` / `#474d2c` / `#525a36`, opacity 0.45).
- `front/src/designs/atlas/lib/clock.d.mts` — the now-unused `landcover.region` type is gone.
- `front/src/designs/atlas/lib/map-client.ts` — the region→area interpolation is collapsed (a
  class is one material at every zoom) and the vegetation wash's fade is now an expression the
  style validator accepts (see "Two R4 defects", below).
- `front/src/designs/atlas/map-assets.json` — the set hash, because `landcover.pmtiles` changed.
- `docs/LAND_COVER.md` — the class table is now the ground's palette, in hex and CIELAB.

No layer was added or removed (73 style layers and 11 sources before and after), no source, no
zoom range, no lens or grade setting, no road, label, roof or wall value.

## The archive

Rebuilt with `python3 build_landcover.py` in `/home/admin/costa-atlas-spikes/landcover` (the
`COL` dict; sources are local). Installed in the dev set through the existing symlink and
`front/scripts/atlas-map/manifest.mjs --write --assets …`; nothing was uploaded or deployed.

| | before | after |
|---|---|---|
| size | 10,079,177 B | **10,086,822 B** (+7,645 B, +0.076%) |
| sha256 | `e76d658b7b2b…` | `4e3e1e8edf9d…` |
| set hash | `14cb526d9801` | **`857163f0c0d1`** |

The class colours, and what they measure on the coast frame (mean of the pixels that belong to
that class, from `compare-after/app-02-coast-day.jpg`):

| class | hex | CIELAB (archive) | CIELAB (on the frame) |
|---|---|---|---|
| tree cover | `#464c2c` | 31.0, -8.5, 18.2 | L\* 31.0, a\* -7.5, b\* 17.1 |
| shrubland | `#55573b` | 36.1, -6.0, 16.1 | — |
| grassland | `#656344` | 41.4, -4.6, 17.9 | — |
| cropland | `#716d4c` | 45.6, -4.1, 19.0 | — |
| built-up | `#d0c5b6` | 80.0, 1.3, 8.9 | L\* 77.9, a\* -0.5, b\* 9.5 |
| bare / sparse | `#dbcfba` | 83.6, 0.7, 11.9 | — |
| herbaceous wetland | `#585c44` | 38.1, -6.2, 13.3 | — |
| mangroves | `#4c503a` | 33.1, -6.0, 12.5 | — |

The frame values sit 0.3–2 L\* under the archive's because of the hour's fog and cast shade; the
classes are otherwise exactly the hexes. The ±4.6 luminance grain on 8 px cells is unchanged:
it is the surface, not the material.

## Metrics, colour pass (`?miniature=off`)

From `compare-before/report.json` and `compare-after/report.json`. Tolerances are the plan's and
were not widened. V3 (lens) and V7 (sea) are not this round's and are measured with the
miniature layer off; their verdicts are unchanged and are in the reports.

### 01 close

| metric | before | after | ref | tolerance | verdict |
|---|---|---|---|---|---|
| V1 whole ΔE | 10.00 | 11.01 | 0 | mean ≤ 10 | **FAIL** |
| V1 ground ΔE | 11.63 | 11.16 | 0 | mean ≤ 12 | PASS |
| V1 buildings ΔE | 13.39 | 16.32 | 0 | mean ≤ 12 | FAIL |
| V1 sea ΔE | 11.05 | 11.05 | 0 | mean ≤ 12 | PASS |
| V2 L\* | 51.89 | 52.55 | 43.68 | ±5 | FAIL |
| V2 a\* | -7.50 | -5.15 | -0.34 | ±3 | FAIL |
| V2 b\* | 16.56 | 15.71 | 23.69 | ±4 | FAIL |
| V4 shadow share | 9.50 | 10.37 | 11.86 | ±30% | PASS |
| V5 green share | 82.40 | 79.29 | 64.42 | ±8 points | FAIL (high) |
| V5 ground texture | 8.29 | 8.31 | 7.71 | ±25% | PASS |
| V6 grey share | 2.02 | 2.05 | 0.59 | ≤ 3% and ≤ ref+2 | PASS |

### 02 coast

| metric | before | after | ref | tolerance | verdict |
|---|---|---|---|---|---|
| V1 whole ΔE | 10.85 | **8.45** | 0 | mean ≤ 10 | **PASS** |
| V1 ground ΔE | 12.36 | **10.22** | 0 | mean ≤ 12 | **PASS** |
| V1 sea ΔE | 8.78 | 8.78 | 0 | mean ≤ 12 | PASS |
| V2 L\* | 41.56 | 40.92 | 40.22 | ±5 | PASS |
| V2 a\* | -12.47 | -6.57 | -6.67 | ±3 | PASS |
| V2 b\* | 17.00 | 15.39 | 25.46 | ±4 | FAIL |
| V5 green share | 84.86 | 84.22 | 93.46 | ±8 points | FAIL (low) |
| V5 ground texture | 6.92 | 6.42 | 10.56 | ±25% (≥ 7.92) | FAIL |
| V6 grey share | 0.59 | 0.71 | 0.00 | ≤ 3% and ≤ ref+2 | PASS |

## Metrics, look pass (the page as it ships, miniature layer on)

The day key's `miniature` group (tint `[1.0, 0.94, 0.86]`, lift, vignette) is only on the
shipped page, and the reference is a warm noon, so a\* and b\* are judged fairly here. Same
land mask and same reference registration as the colour pass (the grade moves no geometry);
measured by `measure-look.py` from `after-<pose>-look.jpg`.

| pose | pass | L\* (ref) | ΔL | a\* (ref) | Δa | b\* (ref) | Δb |
|---|---|---|---|---|---|---|---|
| 01 | look | **47.05** (43.68) | +3.37 PASS | **-1.79** (-0.34) | -1.45 PASS | **20.84** (23.69) | -2.85 PASS |
| 01 | colour | 52.53 (43.68) | +8.85 FAIL | -5.15 (-0.34) | -4.81 FAIL | 15.70 (23.69) | -7.99 FAIL |
| 02 | look | **38.54** (40.22) | -1.68 PASS | **-3.32** (-6.67) | +3.35 FAIL (0.35 out) | **19.80** (25.46) | -5.66 FAIL |
| 02 | colour | 40.87 (40.22) | +0.65 PASS | -6.34 (-6.67) | +0.33 PASS | 15.44 (25.46) | -10.02 FAIL |

The acceptance line for V2 is pose 01, and on the shipped frame all three channels are inside
tolerance (L +3.37 / ±5, a -1.45 / ±3, b -2.85 / ±4). The colour pass does not pass them and is
not expected to: it is the same frame with the grade and the lift taken out, which is where
+8.5 L\* and -8 b\* of the reference's warmth lives.

## What did not reach its target, with the number and the owner

1. **V5 ground texture at 02: 6.92 → 6.42 against 10.56 (needs ≥ 7.92).** The owner is *which
   raster level paints at z13.2*, not the palette. The `landcover` source is declared
   `minzoom 13, maxzoom 13` but the *layer* starts at 13.4, so at the coast pose the z9
   `landcover-coarse` tile is drawn overzoomed 18×: its ±4.6 grain on 8 px cells becomes ~130 px
   blobs, and a 9 px window sees a flat surface. The R4+R5 build's higher number was partly the
   vector wash's polygon edges; the wash now fades above 12.9 as designed (see below), so that
   texture went with it. The prescribed lever — `canopy-grain` overzoomed to the coast pose — was
   built and measured and does not pay: at opacity 0.23 / 0.55 / 1.0 the frame reads 6.49 / 6.61
   / 6.90, and at 13.2 its 18–72 m clumps are 1–4 screen px, i.e. grain, not canopy
   (`grain-ramp023.png`, `grain-full055.png`, `grain-max100.png` in this directory; the 1.0 frame
   is the TV-noise case the brief names). The layer therefore keeps its z14 floor and the lane
   stops here; filling the gap is the fill-crown work in `trees-layer.mjs`, not this round.
2. **V1 whole at 01: 10.00 → 11.01 (tolerance 10).** The owner is the *town's ground class*. At
   the close pose ~22% of the frame is pale fabric (built-up, L\* 81), where the reference has
   canopy between its houses; WorldCover classifies the whole Aldea Zama block as built-up, so
   the pale ground competes with the pale roofs and shifts the frame's palette. Making built-up
   darker would buy V1 back but is exactly what the brief forbids ("it must NOT read as clay;
   never by making built-up darker than pale"). V1 ground improves (11.63 → 11.16) and the
   coast pose's V1 whole improves 10.85 → 8.45.
3. **V2 b\* is 5.7–8.0 short of the reference on both passes.** The owner is the reference's own
   warmth against the brief's class targets: the archive renders tree cover at b\* 17.1 and
   built-up at 9.5, which are the brief's stated targets (17–19 and 8–10), and no mix of them
   reaches a land mean of 25.5. Warming the classes past their stated ranges would have been
   working around the target, so it was not done.
4. **V5 green share at 01 is 79.29 against 64.42, and at 02 84.22 against 93.46.** Not this
   round's target: at 01 it fails high (a coverage difference, unchanged in kind from R4+R5's
   82.40) and at 02 it fails low for the same missing-canopy reason as (1). The ground change
   moves both in the direction the brief asked for (01 down 3.1 points, 02 up 0.6).

## Two R4 defects this round found

The style validator rejects a `zoom` expression nested inside a product, and a rejected
`setPaintProperty` is silent apart from a console `map error`. Two R4 expressions were written
that way:

- `vegetation-*.fill-opacity` = `["*", opacity, zoomFade]` — so the greens **never faded above
  z12.9**, contrary to the R4 evidence, and at the close pose they were painting a 0.75-opacity
  wash of the hour's vegetation colour over the town's landuse polygons. Fixed here: one
  top-level interpolate, `12.2 → 0.45`, `12.9 → 0`. This is why the R4+R5 `02` texture number
  was higher and why the frame's land mean moves: the wash is gone from the area view, as the
  R4 report said it already was.
- `road-casing-*.line-opacity` and `road-walk-edge.line-opacity` = `casingAt(zoomInterpolate)`
  — the day-mode casing drop above z14 is **not applied** either. Not touched: roads are outside
  this round, and fixing it would change the reviewed road appearance in the same commit as the
  ground. It is reported for a road round.

## Budget

- **0 extra draws**: 73 style layers, 11 sources before and after; no layer added, removed or
  re-ordered; no new source, no zoom range change.
- **No extra bytes at either pose beyond the archive delta**: the set grows by 7,645 B, all of
  it `landcover.pmtiles`; every other file's hash is unchanged (`map-assets.json`).
- **0 renders at rest**: `__atlasMap.renders()` over 4 s at the coast pose (colour pass) reads
  0.00/s (`after-altitudes.json`). The look pass idles at 0.5/s — that is the miniature layer's
  own animation, unchanged this round (`after-look.json`, pose 01).
- `npx astro check` in `front/`: 1044 errors, 0 warnings, 28 hints — the same 1044 at
  `77a5f66` (the project's existing baseline, mostly the `.astro`/`any` typing), so this round
  adds none. `npm run build` exits 0.

## Stills

- `before-01-close.jpg` / `before-01-close-map.jpg` and their `02` twins: the page at 1440x900
  and the map element at 1440x833, colour pass, from `77a5f66` (the R4+R5 round's `after`).
- `after-01-close-map.jpg` / `after-02-coast-map.jpg`: the same map element after, colour pass
  (`compare-after/app-*.jpg`).
- `after-01-close.jpg` / `after-02-coast.jpg`: the page at 1440x900, shipped (miniature on);
  `after-01-close-look.jpg` / `after-02-coast-look.jpg` are the element of the same frame, which
  is what the look-pass table measures.
- `after-z9-entry.jpg`, `after-z10-5-entry.jpg`, `after-z11-5-entry.jpg`: the region entry and
  two descent frames at the coast pose's camera (`capture-altitudes.mjs`) — the ground did not
  turn muddy or patchy as the class colours reached the region view.
- `grain-ramp023.png`, `grain-full055.png`, `grain-max100.png`: the canopy-grain experiment
  behind (1), at the coast pose, opacities 0.23 / 0.55 / 1.0.
- `compare-after/` and `compare-before/`: `report.json`, the app frames, the registered sheets
  and the masks (`compare-after/masks/`).

---

# R6b addendum: the z13 ground level at the coast pose, and the casing expressions

Two leftovers from the R6a report. `before` here is R6a (`7e4db3e`) and is the `compare-after/`
report above; this round's report is `compare-r6b/`. Files changed:
`front/src/designs/atlas/lib/map-client.ts` only — no asset, no archive, no clock key.

## 1. The ground's z13 level

`landcover` (source z9–z13) drew only from 13.4, so the coast pose (z13.2) was the z9 tile
overzoomed 18×: that is the flat surface V5.5 named as the texture owner. The detail layer now
starts at 12 and takes over as the z9 coarse pass ends, over z11.8–12.3; the coarse layer is cut
at 12.3 where the detail is opaque. Both rasters take the same identity clock group, so only
sharpness crosses the join, not colour.

The coarse is **held at full opacity** while the detail fades in over it: a stacked crossfade.
Fading both toward each other (coarse 1→0 while detail 0→1) leaves ~24% of the `earth` fill
unpainted at the midpoint — a pale sage band across the jungle at z12, which is a colour shift,
not a handover. That was the first build of this change and it is why the ramps are not
symmetric.

| metric (colour pass) | R6a | R6b | ref | tolerance | verdict |
|---|---|---|---|---|---|
| V5 ground texture, 02 | 6.42 | **7.33** | 10.56 | ±25% (≥ 7.92) | FAIL, **−0.59** |
| V5 green share, 02 | 84.22 | 84.48 | 93.46 | ±8 points | FAIL (low, unchanged in kind) |
| V1 whole, 02 | 8.45 | **8.25** | 0 | ≤ 10 | PASS |
| V1 ground, 02 | 10.22 | 10.38 | 0 | ≤ 12 | PASS |
| V2 L\*, 02 | 40.92 | 41.15 | 40.22 | ±5 | PASS |
| V2 a\*, 02 | -6.57 | -6.35 | -6.67 | ±3 | PASS |
| V2 b\*, 02 | 15.39 | 15.52 | 25.46 | ±4 | FAIL (class warmth, R6a §3) |

Guards at the close pose (the level change must not move it, and it does not):

| metric | R6a | R6b | delta |
|---|---|---|---|
| V1 whole, 01 | 11.01 | 10.99 | −0.02 |
| V1 ground, 01 | 11.16 | 11.05 | −0.11 |
| V1 buildings, 01 | 16.32 | 16.32 | 0 |
| V2 L\* / a\* / b\*, 01 | 52.55 / -5.15 / 15.71 | 52.62 / -5.13 / 15.77 | +0.07 / +0.02 / +0.06 |
| V4 shadow, 01 | 10.37 | 10.40 | +0.03 |
| V6 grey, 01 | 2.05 | 2.04 | −0.01 |

Texture improved by 0.91 and still misses 7.92 by 0.59: stopped there, as instructed — no
opacity games and no new canopy masking. What the level change also did is visible in the still:
the town is a street grid again, the beach is a line and the class mosaic is 10 m instead of
1.2 km.

**Join and entry stills** (`capture-levels.mjs`, coast camera, colour pass):

- `levels-r6b-z9.jpg` is **byte-identical** to R6a's `after-z9-entry.jpg` (md5
  `890d018df29a9f8ebe65081ecdfacb19`), so the region entry did not move at all.
- `levels-r6b-z12.jpg` (mid-crossfade, coarse 1.0 + detail 0.4), `levels-r6b-z12-6.jpg` (detail
  only), `levels-r6b-z13-2.jpg` (the judged pose): no tile grid, no band at the join.

**Cost** (`levels-r6b.json`, browser cache cleared per pose): a cold z12 frame now asks for
**125 `landcover.pmtiles` range reads / 77,504 B** of z13 tiles (the z9 entry's coarse frame asks
13 reads / 41,112 B, unchanged in kind). At 12.6 and 13.2 the count is **0**: those z13 tiles are
already resident from the z12 frame, and the coarse z9 tiles are no longer requested above 12.3
because its layer is capped there. Draws are unchanged — 73 style layers before and after; at the
coast pose one raster ground layer draws, the detail instead of the coarse.

## 2. The casing expressions

`casingAt`/`noDayCasing` were a product with a `zoom` interpolate inside it, which the style
validator rejects, so **no casing opacity had ever applied** and the day drop above z14 did not
exist. Both are now one top-level interpolate per layer: base and the day factor are sampled at
the union of their stops plus 13.9 and 14.4 and the product is folded numerically. At night
(`glow ≥ 0.99`) the base ramp is emitted as it stands, since its multiplier is 1; intermediate
glow is folded into the same stop list. Applied to `road-casing-service/minor/major/path`,
`road-walk-edge`, **and their `--merged` twins** — above z14 those twins are the layers that
actually draw, and without them the first build changed nothing measurable at the close pose
(V6 stayed at exactly 2.05 and the still kept its casing edges).

- Emitted, by day: service `13:0, 13.9:0.63, 14:0.56, 14.4:0`; minor/major
  `8:0.3, 10.5:1, 13.9:1, 14.4:0`; path `0:1, 13.9:1, 14.4:0`; kerb `0:0.3, 13.9:0.3, 14.4:0`.
- **No `map error` about zoom remains**: `casing-r6b.json` records `mapErrors: []` for both
  page loads (the only console error either page produces is the pre-existing 404, R6a).
- Stills at the close pose: `casing-r6b-day.jpg` (roads are clean sand lines, no dark casing
  above z14) and `casing-r6b-night.jpg` (21:00 — casing/street-light pool present).
  Measured on the road mask's 5 px ring, day: ring L\* 53.25 → 53.92, dark-pixel share
  40.55% → 39.78%; the road centreline brightens 75.59 → 76.44 as the casing's dark overlap goes.
- **V6 grey share did not rise**: 2.05 → 2.04 at 01 (02: 0.71 → 0.73), both PASS.
