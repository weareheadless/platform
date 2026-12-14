# Canopy material archive (`canopy-mat.pmtiles`)

Builds the content-addressed tree-class ground texture used only by the
`?materials=on` prototype: the AI foliage sheet tiled in Web Mercator metres
and masked to ESA WorldCover 2021 v200 tree cover (class 10).

- Output: `out/canopy-mat.pmtiles` (fingerprint **`9a6eb0770083`**,
  10,694,373 bytes, 715 tiles: 167 at z13, 548 at z14, compression gzip,
  WebP texture tiles).
- Runtime URL: `/atlas-map/9a6eb0770083/canopy-mat.pmtiles` — a separate
  content-addressed pair in R2 `wh-atlas-map`, not a member of the map asset
  set. Upload it before releasing any front that names it.
- Inputs: `docs/evidence/ai-map/materials/raw/canopy-foliage.png` (seam-healed,
  graded to mean RGB `[78, 102, 46]`, one 512-texel repeat = 640 Mercator
  metres / 1.25 m per texel, periodic prefilter per zoom) and the WorldCover
  GeoTIFFs cached at `/home/admin/costa-atlas-spikes/landcover`.
- Mask: same Sources + `render_tree` reprojection as `tools/canopy-grain`;
  alpha is the tree mask feathered with a 3×3 box pass ×2 at 0.92, zeroed
  outside tree so no other class can be painted.
- Coverage: 14 published towns (same list as canopy-grain), 8 km radius.

```sh
python3 tools/canopy-material/build.py --out out/canopy-mat.pmtiles \
  --verify /home/admin/costa-atlas-spikes/landcover/out/landcover.pmtiles
```

`out/foliage-texture.png` is the graded tileable sheet; `out/preview-tile.png`
is a z14 preview tile. Runtime grading (clock path in
`front/src/designs/atlas/lib/map-client.ts`) fades and desaturates the layer at
night so the approved R9 night town is preserved.
