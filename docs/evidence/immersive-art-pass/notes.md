# Atlas art pass — before/after notes

No performance claim is made here: the canopy is a static fill pattern with no animation loop,
and the immersive suite's idle window still shows the map stops painting after settling. A
frame-time comparison is therefore not offered as a claim; the numbers below are visual and
luminance measurements only.

The coast workspace (`variant: "coast"`) only. The reading pages keep their live look
(light 0.32, minzoom 13.6, measured extrusion); the only plate change is the code mirror of
the canopy in `plate-style.js`, with no plate asset rendered or regenerated.

## Palette used

| Token | `PALETTE` (reading, dots) | `COAST` (workspace) |
|---|---|---|
| `vegDark` | `#7f9c72` | `#7f9c72` |
| `vegMid` | `#a9c08d` | `#a9c69b` |
| `vegPark` | `#c2d5a5` | `#c2d5a5` |
| `vegetation` | `#cfe0c2` (dot tile ground, **not** an alias) | — |
| `urban` | `rgba(20,20,19,0.10)` | `rgba(18,49,59,0.10)` |
| `roadCasing` | `rgba(110,86,60,0.38)` | `rgba(18,49,59,0.30)` |
| `roadMinor` | `#cdb99b` | `rgba(18,49,59,0.20)` |
| `roadMajor` | `#bfa37f` | `rgba(18,49,59,0.28)` |
| `edge` | `rgba(115,90,65,0.34)` | `rgba(18,49,59,0.34)` |
| `walls` | (reading keeps its measured colour) | `#f2e3cc → #e9d3b4 → #dcc196 → #c9a878` at 0/12/30/80 m |
| light | `#fff4e4`, 0.32, `[1.2,200,40]` | `#fff6ea`, **0.56**, `[1.3,140,30]` |

`sun.ts` already carried `vegDark/vegMid/vegPark/urban/road*/edge/walls`; no change was needed
there. `PALETTE.vegetation` stays the dot tile's ground colour: aliasing it to `vegMid` would
recolour the reading pages' jungle dot field, which the reconciled brief explicitly forbids.

## Camera per capture

Identical before and after — the art pass changes no camera or selection.

| Capture | Zoom / pitch | Centre | Canvas |
|---|---|---|---|
| 1440 area | 14.442 / 50 | −87.463797, 20.198267 | 1440×932 |
| 1440 home (The Curve) | 16.000 / 50 | −87.460756, 20.198724 | 1440×932 |
| 1024 area (drawer closed) | 14.260 / 50 | −87.463797, 20.198267 | 1024×932 |
| 390 area (band) | 13.321 / 40 | −87.463797, 20.198267 | 390×371 |
| 1440 city | 12.400 / 44 | −87.465330, 20.197536 | 1440×932 |

## What changed

- **Vegetation split.** Three coast fills over the WorldCover raster: dark (forest, wood,
  scrub, nature_reserve, national_park, wetland, marsh, swamp) at 0.75, mid (grassland, grass,
  golf_course, meadow, garden) at 0.38, park (park, recreation_ground) at 0.30. The union is
  the plate's `VEGETATION_KINDS` plus `meadow`; no kind was dropped.
- **Canopy.** Runtime `canopyPattern()` in `map-client.ts`, 64 px, seeded xorshift, 90 dots of
  radius 0.8–1.8 px, `rgba(74,100,70,175)`, wrapped at the tile edges. Applied to the three
  fills through `fill-pattern` in `ready()` (the existing `addImage` place), and included in
  `window.__atlasMap.patterns`. No PNG, no manifest change, no new set hash.
- **No animation loop.** The canopy is a static runtime image; the only moving graphics remain
  the existing one-shot selection ripple and the camera ease. The idle map still stops painting.
- **The 6 px grid was tried first** and is preserved in `after-*-grid.jpg`. At the city camera
  it read as a woven lattice — exactly the brief's §6 finding — so it was replaced with the
  seeded scatter. The scatter is less regular at z12.4 and still deterministic.
- **Urban.** The coast fill was the warm `fabric` wash; it is now `COAST.urban` (the coast's own
  ink at 0.10, maxzoom 15), as the reconciled brief's §3A correction requires. The town's warmth
  now comes from the flat roof layer and the volumes, not the landuse wash.
- **Roads.** Casings and widths were already in the tree; the coast casing was made darker than
  its carriageway (0.30 under 0.20/0.28) so it reads as an edge. The plate's `roads-path` pair
  was added to the workspace only; the reading pages keep their current roads.
- **Volumes.** Coast minzoom 14 (kept); `fill-extrusion-color` is now `COAST.walls` (height
  graded), and `buildings-edge` is 0.35/0.5/0.7 px at z14/16/17. The reading pages keep the
  measured extrusion and their 13.6 minzoom.
- **Light.** Coast 0.56 at `[1.3,140,30]`, `#fff6ea`; reading pages unchanged at 0.32.
- **Plate code.** `plate-style.js` gains the same `canopyPattern` and applies it to the single
  plate `vegetation` fill at 0.75. No plate was rendered, uploaded or regenerated.

## Visual judgement (from the pairs)

- **Improved.** The area frame now has a textured ground under a clay/cream massing model; the
  road casings and footprint outlines separate the volumes from the ground; the lower, harder
  light gives the walls a lit and a shaded side. The empty lots stay green and empty. The home
  frame reads as a street of small volumes rather than a field of white cubes.
- **City overview is not a dark carpet.** Mean luminance over the map's free ground fell by
  **5.1/255 (2 %)** at 1440 city (161.9 → 156.8) while the standard deviation rose (32.6 →
  35.5): more texture, not a darker screen. The area mean is unchanged (150.3 → 150.7); the home
  is brighter (146.4 → 153.1) because the wall ramp replaced the near-white first attempt.
- **Wall contrast.** The brief's first ramp (`#fffaf0` at 0 m) made every low house white; the
  warmer `#f2e3cc` start keeps the low house distinct from the green without repainting the
  town. This was the second iteration after looking.
- **Still wrong / least sure.** The wall grade is uniform by height, so the per-building roof
  tones that gave the old town its street character are only visible at the flat-roof edges;
  at z16 the town is a convincing model but a little uniform. The 64 px canopy tile still
  repeats perceptibly in the large vegetation areas at z12.4, though it no longer reads as a
  lattice. The urban tint is cooler than the old fabric wash; the flat roofs carry the town's
  warmth, and the city frame proves it is legible, but it is the most changed colour.

## Discrepancies with the brief/tree (what I chose)

- The brief's table says `urban` and `surf` are missing from `map-client.ts`; both were already
  present at HEAD. I retuned `urban` per §3A and left `surf`.
- The tree's coast light was 0.64; the task asks 0.56, so it is 0.56.
- The reading pages' `buildings` minzoom is 13.6, not the brief's 13.8; I kept 13.6 so the
  reading pages' measured extrusion is unchanged.
- The task summary says `PALETTE.vegetation` should be an alias of `vegMid`; the reconciled
  brief (§3, §6) says keep it as the dot-tile ground. I kept `#cfe0c2`.
- The tree has no single `vegetation` fill for the dots family; `boot()` still calls
  `setPaintProperty("vegetation", …)` as a no-op. I left the reading pages alone (their current
  look), as the scope requires.
- The 6 px grid vs the seeded scatter: the task names the grid, the brief's as-built §6 records
  the lattice and the scatter. I tried the grid, kept the evidence, and shipped the scatter.
- `plate-style.js` is mirrored; no plate output was rendered or replaced (rules).

## Files

- `front/src/designs/atlas/lib/map-client.ts`
- `front/scripts/atlas-plates/plate-style.js`
- `scripts/immersive-art-capture.mjs`

## Evidence

`before-*.jpg` / `after-*.jpg` for 1440 area, 1440 home, 1024 area, 390 area, 1440 city, plus
`after-*-grid.jpg` for the rejected first canopy and the two camera JSONs (`before.json`,
`after.json`). The six-script verification log is in
`docs/evidence/immersive-phase1/verification.log`.

## Second look: the city frame

After the pass was deployed and read at 1440 city again, the split's straight polygon edges were
too strong at 12 km: an OSM landuse polygon is a shape on the land cover there, not the land
cover itself, and at its area strength it drew the reserve boundary across the raster as
geometry. The three fills now fade towards the overview (`dark` 0.26 at z11.4 → 0.38 at z12.4 →
0.62 at z13.6 → 0.75 at 14.4; `mid` 0.16 → 0.28 → 0.38; `park` 0.12 → 0.22 → 0.30). The area and
home cameras are unchanged from the values above; `after-1440-city-faded.jpg` and
`after-1440-area-faded.jpg` are the same cameras after the fade. The overview is again the
raster's grain, and the split takes over where the camera is close enough to read it.
