# The canopy grain: tree cover only

`canopy-grain.pmtiles` is a soft mottle drawn on the jungle, and only on the jungle. It exists
because the ground below the crowns' z14.5 floor is a flat classified raster, and a flat green
field is the opposite of a forest. The earlier round's painted canopy was rejected because it
painted where no survey said trees are; this one cannot: every alpha value outside ESA
WorldCover class 10 (tree cover) is zero.

It is its **own content-addressed asset**, not a member of the map asset set. The set hash does
not move for it.

## Source and method

- The classification is ESA WorldCover 2021 v200, class 10. The builder reads the four source
  sheets that cover the corridor and reprojects the class to Web Mercator.
- The mottle is a thresholded 3-octave value noise, keyed on **world metres** at a 9.55 m unit
  (one z14 pixel), so the same clump appears at z13 and z14 and a zoom handover moves no
  pattern. Clumps are ~19, 38 and 76 m.
- Two tones: **shade** (the archive ink, `#12313b`) where the noise is low, **sunlit crown**
  (`#a8d47d`, the tree renderer's own leaf) where it is high. Below the crowns no 3D tree draws,
  so the raster has to carry both sides; the grain gives it a lit side and a shaded side.
- Alpha is two levels (0.44 shade / 0.55 light), not a continuous field: the mottle is clumps
  of tone, and an 8-bit per-pixel alpha plane is pure entropy. A tile with no tree pixel is not
  written.
- No other class is painted: not grass, shrub, crop, built-up, bare, wetland, mangrove or water.
- The classification is 10 m. A single tree, a clearing smaller than a class cell, or a roof
  inside a tree cell cannot be resolved. It is a canopy texture, not a tree survey.

The builder is `tools/canopy-grain/build.py` (`--zooms 13,14 --out out/canopy-grain.pmtiles`,
`--only tulum` to inspect one town) and `upload.sh` publishes it. `--verify <landcover>` reads
the grain and `landcover.pmtiles` back and checks the grain's pixels against the archive's tree
colour: on the shipped archive 2,275,731 Tulum pixels were checked and 12,357 (0.54 %) read as
another class — the two resamplings disagree only on class-boundary pixels.

## Why z13 and z14

A 256 px raster source is asked for tiles at zoom `round(mapZoom + 1)`: the 13.2 coast camera
draws **z14** tiles (minified 0.57×), and only the 12.2–12.5 band draws z13. R6's coast test
(minzoom 12.2 against a z14-only archive) therefore measured the z14 grain, and the numbers did
not pay (9 px local L\* sd 6.42 with no layer; 6.49 / 6.61 / 6.90 at opacity 0.23 / 0.55 / 1.0).
The archive now carries both zooms and both tones; the coast pose's ground texture reads
5.93 → 7.09 on the same mask (measured on the instrument's 02 stills, see
`docs/evidence/atlas-canopy-coast/`). Still short of the reference's 10.38: the rest is the
fill-crown lane, not this one.

## The asset

| | |
|---|---|
| URL | `/atlas-map/3fd0afa88174/canopy-grain.pmtiles` |
| Fingerprint | `3fd0afa88174` (sha256 prefix of the archive) |
| Archive | 4,392,099 B, z13 + z14, ~600 tiles, 14 town boxes (8 km radius) |
| In the style | source `canopy-grain` (minzoom 13, maxzoom 14); layer `canopy-grain`, minzoom 12.2, over the greens, day opacity 0.55, 0.22 under the crowns at z16 |

A 1440-wide coast frame (z13.2) asks for ~20–25 z14 tiles, roughly 180 KB. It is requested only
from z12.2 up, never on the opening approach.

## Rebuild

```sh
python3 tools/canopy-grain/build.py --zooms 13,14 --out tools/canopy-grain/out/canopy-grain.pmtiles
sh tools/canopy-grain/upload.sh tools/canopy-grain/out/canopy-grain.pmtiles
```

The output's sha256 prefix is the new URL; dev serves it from
`<WH_DEV_ASSETS>/<fingerprint>/canopy-grain.pmtiles`, production from the same prefix in
`wh-atlas-map` (the upload script reads it back byte-identical). The old asset is never
overwritten, and the style names one fingerprint: a new archive is a front release.

## Limits

- The town boxes are squares, not the towns' built extents; outside them there is no grain.
- The 8 km box is a neighbourhood, not the whole coast. A frame wider than 16 km at the top
  edge is outside the grain; at that distance a 10 m tree is sub-pixel anyway.
- The pattern is a texture, not a species or density measurement. It uses the class mask only;
  it does not claim a canopy height, a coverage percentage or a species.
- It is baked from the 2021 WorldCover edition; new clearings and new growth are not in it.
- At z16+ the layer fades to 0.22 of its hour opacity under the real crowns; it is a shade
  between them, not a ground texture that competes with the trees.
