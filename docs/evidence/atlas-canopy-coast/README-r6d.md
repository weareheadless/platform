# R6d — the coast jungle reads as canopy, not as a wash

The coast pose (z13.2) draws no 3D crowns: `treesPerTile()` returns 0 below z14.5, because at
16 m/px a 17 m tree is sub-pixel. The ground there is the classified raster, and at 10 m it was
one flat olive sheet. This round gives that sheet a canopy mottle with a lit side and a shaded
side, and fixes why R6's earlier attempt at the same lane could not work.

## What changed

**The archive now carries z13 and z14** (`tools/canopy-grain/build.py`), for the same 14 town
boxes, at the same 8 km radius. Uploaded as its own content-addressed asset
`/atlas-map/3fd0afa88174/canopy-grain.pmtiles` (4,392,099 B, 4.4 MB, read back byte-identical).

**Two tones, not one.** Shade keeps the archive ink `#12313b` at alpha 0.44; the sunlit crown
takes the tree renderer's own leaf `#a8d47d` at alpha 0.55, where the noise field is high. Below
the crowns the raster is the whole canopy, so it needs both sides. Zero alpha outside ESA
WorldCover class 10, as before: a road, a roof, a field or the sea can never be painted.

**The noise is keyed on world metres** (a 9.55 m unit, one z14 pixel), not on the tile's pixel
grid, so the same clump appears at z13 and z14 and a zoom handover moves no pattern.

**Why z14 is the zoom that matters at the coast.** A 256 px raster source is asked for tiles at
zoom `round(mapZoom + 1)`: at 13.2 the map draws **z14** tiles, minified 0.57×, and only the
12.2–12.5 band draws z13. R6 drew the z14-only archive at the coast and measured no gain
(6.42 → 6.49 / 6.61 / 6.90 at opacity 0.23 / 0.55 / 1.0) — the painted tiles were the z14 ones,
and they carried no lit side and a fraction of the intended contrast. The layer's source is now
`minzoom 13, maxzoom 14` and its floor is 12.2, so no request is ever made for a tile the
archive does not have.

**The style** (`map-client.ts`): the layer's paint takes the archive's own levels (identity) and
the hour's opacity, as before; below the crowns it stays at the hour's 0.55, under them it fades
to 0.22 at z16. `docs/canopy-grain.md` is rewritten for the new asset and method.

## Official instrument — 01 and 02, motion on

```bash
node scripts/compare-art-reference.mjs http://127.0.0.1:4348 \
  --query "miniature=on&reveal=off" --out docs/evidence/atlas-canopy-coast --poses 01,02
```

| pose | metric | before (R6c/R8) | now | ref | verdict |
|---|---|---|---|---|---|
| 02 | V5.ground_texture | 5.11 | **6.50** | 10.51 | FAIL (−38 %) |
| 02 | V1.whole | 10.12 | **9.83** | 0 | PASS (≤ 10) |
| 02 | V1.ground | 9.52 | 9.24 | 0 | PASS |
| 02 | V1.sea | 9.07 | 9.24 | 0 | PASS |
| 02 | V2.L | 39.04 | 39.80 | 40.38 | PASS |
| 02 | V2.a | −4.52 | −5.68 | −6.63 | PASS |
| 02 | V2.b | 17.54 | 16.75 | 25.50 | FAIL |
| 02 | V5.green_share | 94.10 | 93.54 | 93.49 | PASS |
| 02 | V6.grey_share | 0.21 | 0.21 | 0 | PASS |
| 02 | V7.sea_hue | 203.6 | 203.6 | 200.0 | PASS |
| 02 | V7.shallow_band_dL | 8.29 | 8.22 | 7.19 | PASS |
| 02 | V7.glitter_pct | 0.366 | 0.503 | 1.597 | PASS (min 0.3) |
| 01 | V1.buildings | 15.75 | 13.65 | 0 | FAIL (≤ 12) |
| 01 | V1.whole | 8.32 | 8.56 | 0 | PASS |
| 01 | V5.ground_texture | 7.45 | 7.44 | 7.70 | PASS |
| 01 | V5.green_share | 89.27 | 89.31 | 64.41 | FAIL (carried) |

V.9 in the same run: water_moves 1.4041 PASS, canopy_moves 0.8109 PASS, hidden 0 PASS (the
visibility override added to the instrument this round), reduced motion 0 PASS, battery low 0
PASS; at_rest_visible 0.5 FAIL is the SwiftShader host limit (R1 recorded 0.63 at this pose).

**The 02 registration moved again** (`ty −46.3, sy 0.9303` vs R6c `−45.1, 0.9502`), because the
grain changed the ground the fit locks onto. The app's 02 camera did not change. Read 02 V1/V5
against their own run, never across rounds; the sea checks (V7) are computed on the capture's
own masks and are stable.

## What it looks like

`canopy-crop.png`: the same 02 crop before (R6c) and now. The flat khaki sheet becomes clumps
with sunlit tops and deep gaps; the town, its streets and the beach keep their own surfaces
(the grain is tree-class only). `app-02-coast-day.jpg` and `app-01-close-day.jpg` are the full
frames; `masks/` are the instrument's own.

## Cost

The archive is 4.4 MB for 14 towns at z13+z14; a coast frame asks for ~20–25 z14 tiles, roughly
180 KB. It is requested only from z12.2 up, never on the opening approach, and it is its own
prefix — the shared map set hash does not move. No new draw: one raster layer that already
existed, now with tiles at one more zoom.

## Known misses, carried

- 02 V5.ground_texture 6.50 vs 10.51 and V2.b 16.75 vs 25.50: the reference's canopy has more
  contrast and more yellow in it than a 10 m classification can carry. The next lane is real
  crowns at this zoom (the fill-crown/impostor question), not a stronger raster: pushing the
  mottle further reads as camouflage, not canopy.
- 01 V5.green_share 89.31 vs 64.41 and V1.buildings 13.65: crowns over the building mask, as
  carried since the canopy fill. The grain moved 01 buildings the right way (15.75 → 13.65).
- The 8 km town boxes are neighbourhoods; a coast frame wider than ~16 km is outside the grain.
