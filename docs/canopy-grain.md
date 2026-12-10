# The canopy grain: tree cover only

`canopy-grain.pmtiles` is a soft mottle drawn on the jungle, and only on the jungle. It exists
because the landing frame is mostly flat green land cover, and a flat green field is the
opposite of a forest. The earlier round's painted canopy was rejected because it painted where
no survey said trees are; this one cannot: every alpha value outside ESA WorldCover class 10
(tree cover) is zero.

It is its **own content-addressed asset**, not a member of the map asset set. The set hash stays
`a07d87a4219a`.

## Source and method

- The classification is ESA WorldCover 2021 v200, class 10, the same class
  `landcover.pmtiles` paints as `COL[10] = (155,186,133)`. The builder reads the two source
  sheets that cover each town and reprojects the class to Web Mercator at z14 (256 px,
  ~9 m/px at Tulum's latitude).
- The grain is a thresholded 3-octave value noise (2, 4 and 8 source pixels, i.e. ~18, 36 and
  72 m clumps), not per-pixel randomness: the alpha plane is clumps of shade, which is both
  what a canopy looks like and what compresses. Two alpha levels, 0 and 0.30, encoded as one
  straight-alpha WebP tile.
- Tiles are written only for an 8 km square around each of the 14 published town points, so the
  asset is 2.06 MB instead of carrying the whole 2 x 3.2 degree corridor. At the city landing
  one source pixel is ~1.5 screen px; at home it is ~5 px, where it reads as tree crowns.
- No other class is painted: not grass, shrub, crop, built-up, bare, wetland, mangrove or water.
  The style draws the layer over the WorldCover raster and the OSM greens, at opacity 0.8; the
  alpha clamp is the only strength knob.
- The classification is 10 m. A single tree, a clearing smaller than a class cell, or a roof
  inside a tree cell cannot be resolved. It is a canopy texture, not a tree survey.

The builder and its `--verify` pass are in `tools/canopy-grain/build.py`. The verify pass reads
the grain and `landcover.pmtiles` back and checks that every grain pixel sits on a landcover
pixel within tolerance of the tree colour.

## The asset

| | |
|---|---|
| URL | `/atlas-map/6a74f6eb53d9/canopy-grain.pmtiles` |
| Fingerprint | `6a74f6eb53d9` (first 12 hex of sha256) |
| Archive | 2,064,334 B, 545 tiles, z14 only |
| Median / p95 / max tile | 4,732 / 5,882 / 5,988 B |
| Attribution | Derived from ESA WorldCover 2021 v200 (CC BY 4.0) |
| In the style | source `canopy-grain` (minzoom 14, maxzoom 14), layer `canopy-grain` over the greens, opacity 0.8 |

A 1440-wide city frame asks for ~20-25 z14 tiles: ~100-150 KB typical, ~150 KB at p95. It is
requested only at z14 and above, i.e. at the city landing and closer, never on the opening.

## Rebuild

```sh
python3 tools/canopy-grain/build.py --out out/canopy-grain.pmtiles
python3 tools/canopy-grain/build.py --only tulum --out out/tulum.pmtiles   # inspect one town
```

The output's sha256 prefix is the new URL; the dev preview serves it from
`/home/admin/hp-atlas/.map-assets/<fingerprint>/canopy-grain.pmtiles`, production from the same
prefix in `wh-atlas-map`. The old asset is never overwritten.

## Limits

- The town boxes are squares, not the towns' built extents; outside them there is no grain.
- The 8 km box is a neighbourhood, not the whole coast. A frame wider than 16 km at the top
  edge is outside the grain; at that distance a 10 m tree is sub-pixel anyway.
- The pattern is a texture, not a species or density measurement. It uses the class mask only;
  it does not claim a canopy height, a coverage percentage or a species.
- It is baked from the 2021 WorldCover edition; new clearings and new growth are not in it.
