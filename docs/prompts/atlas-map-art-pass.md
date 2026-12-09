# Prompt: implement the Atlas map art pass

Paste everything below the line into a coding agent working in the Costa Atlas repository.

---

You are working in the Costa Atlas repo (`hp-atlas-living`). The map currently renders
110,742 real building footprints from `heights.pmtiles` and still looks empty: at the camera
the town pages use, a median Tulum building (5.6 m) is 0.33 px tall, and the volumes are
`#fffdf8` on a `#f4ecdd` ground. Your job is a **styling pass only** that makes the map read
as an illustrated coast.

Read first, in this order:

1. `docs/ATLAS_MAP_ART_PASS.md` — the spec, the palette, and the reasoning. This prompt is
   its implementation checklist.
2. `front/src/designs/atlas/lib/map-client.ts` — `PALETTE`, `COAST`, `dotPattern()`,
   `styleFor()`, `boot()`.
3. `front/src/designs/atlas/lib/sun.ts` — the `ground` palette per sky state.
4. `front/scripts/atlas-plates/plate-style.js` — `build()` and `dress()`.
5. `front/scripts/atlas-map/manifest.mjs` — the shared asset set.

## Non-negotiable constraints

- **No new geometry.** Every polygon, line and height comes from `basemap.pmtiles` or
  `heights.pmtiles`. Do not invent footprints, do not trace imagery, do not add a random
  number to any coordinate or shape.
- **No Google / Esri / Mapbox / Nearmap / Maxar imagery**, not even as reference.
- **Deterministic.** No `Math.random()`, no live clock, no time-dependent sun. Plates are
  compared by the SHA-256 of decoded pixels.
- **Both surfaces.** Every visual change goes into the live map *and* the plate style. If they
  diverge, a town page and its still are different maps.
- **Keep the variants.** `variant: "coast"` is the **workspace** (`Workspace.astro` passes it):
  it owns the `COAST` palette, the harder light and the exaggerated volumes. The reading pages
  are `variant: "dots"`: the editorial dot matrix and plain measured extrusion. Phones and the
  sub-1024 px band drop the volume layers by filtering the layer array, not by hiding them.

## What to change

**1. Palette.** Replace the warm tokens in `PALETTE` (`map-client.ts`) and in each
`PALETTE[state].ground` (`sun.ts`) with the table in `docs/ATLAS_MAP_ART_PASS.md` §4. Add the
new tokens the style needs: `vegDark`, `vegMid`, `vegPark`, `urban`, `roadCasing`,
`roadMinor`, `roadMajor`, `edge`. Leave the coast palette (`COAST`) and the coast `ground`
alone except where a token is missing.

**2. Built extent.** In `styleFor()`, workspace variant only, insert a `fill` layer from
`basemap` / `landuse` filtered to `residential, commercial, retail, industrial`, `maxzoom: 15`,
paint `rgba(20,20,19,0.10)`. It sits above `beach` and below `water`.

**3. Vegetation, three greens.** Replace the single `vegetation` layer with three fills:
wood/forest/scrub/wetland → `vegDark`; grassland/meadow/golf/garden → `vegMid`; park → `vegPark`.

**4. Roads with casings.** For each of `minor_road`/`rail` and `major_road`/`highway`, add a
casing `line` layer underneath the existing carriageway layer, colour `roadCasing`, widths
1.1/2.0/3.4 and 1.4/2.6/5.2 at z10/z13/z16. Recolour the carriageways to `roadMinor` and
`roadMajor` and widen them per §3D.

**5. Volumes.** `minzoom: 14` in the workspace, `13.8` on the reading pages. In the workspace
the height is a zoom-scaled exaggeration that returns to 1× by z16.5, exactly as in §3B; the
reading pages keep the measured extrusion. Wall colour is graded by height through `walls`;
add a `line` layer over the footprints in `edge` at 0.35–0.7 px.

**6. Canopy texture.** Add a canopy tile for the three vegetation layers. Prefer a runtime
pattern built like `dotPattern()` — 64 px, transparent, `rgba(74,100,70,175)`, 6 px staggered
grid, ±1 px jitter from a fixed seed, wrapped at the edges — so no new asset is needed. Apply
at `fill-opacity` 0.75 / 0.38 / 0.30 for dark / mid / park.

**7. Coast.** Keep the existing `shallow` and `sand-band`; add the `surf` line
(`rgba(255,255,255,0.9)`, width 1.5/2.5/5, blur 1.5/3, opacity 0.8) between them. The
workspace light is already `intensity: 0.55`; take it to 0.56 with
`position: [1.3, 140, 30]` and leave the reading pages' light at 0.32.

**8. Mirror it.** Apply the same layers, in the same order, in `plate-style.js` `build()`, and
the same pattern images in `dress()`.

## Gotchas that will cost you an hour each

- **`zoom` inside an expression.** `["*", featureExpr, ["interpolate", ["linear"], ["zoom"], …]]`
  fails validation with *"zoom expression may only be used as input to a top-level step or
  interpolate"*. The map then never fires `load` and you get a blank canvas with no console
  error. Put the multiplier inside each interpolate stop.
- **`setStyle()` clears images.** A `fill-pattern` layer that references an image added before
  `setStyle()` draws nothing, silently. Add images in the `load` handler and attach them with
  `setPaintProperty`, as `boot()` already does for the dot fields.
- **Missing pattern = invisible layer.** There is no warning you will notice. Assert the image
  exists (`map.hasImage(name)`) before attaching it, and keep
  `window.__atlasMap.patterns` truthful — `scripts/verify-atlas.mjs` reads it.
- **The set hash.** If you add a PNG to the asset set, add `"textures"` to `DIRS` in
  `manifest.mjs` and run `node front/scripts/atlas-map/manifest.mjs --write --assets <set dir>`.
  In this checkout the set lives at `/home/admin/hp-atlas/.map-assets`, not in the repo.

## Verify

```bash
node front/scripts/atlas-map/manifest.mjs --check --assets /home/admin/hp-atlas/.map-assets
node --experimental-strip-types front/scripts/atlas-plates/render.mjs --only town/tulum \
  --catalogue /tmp/opencode/plates/catalogue.json
node scripts/verify-atlas.mjs
```

Then look at the rendered plate, not just the exit codes. The pass has failed if the town
still reads as grey gravel, if the jungle is a flat green block, or if a road is a single
hairline.

## Definition of done

- Tulum at z15: individual volumes read, the density gradient is visible, empty lots are empty.
- Town plate camera: the built area is legible without the volumes.
- Coast: turquoise shelf, sand band, textured jungle, hotel strip along the beach.
- Phone and coast-band: no `buildings`, `urban` or volume layers in `window.__atlasMap.layers`.
- Plate render is pixel-identical across two runs (`--twice`).
- `verify-atlas.mjs` passes on the map pages.
- The diff contains no new footprint, no new height, and no random number.

Report back with: the files changed, the plate image path, and any place where the spec and
the existing code disagreed.
