# Atlas map — art pass, reconciled brief

Supersedes `atlas-map-art-pass.md` where they disagree. Read
`docs/ATLAS_MAP_ART_PASS.md` for the palette table, the measurements and the reasoning; this
file is the implementation order and the corrections.

**Why it was rewritten:** the original prompt was measured on commit `766575e` (the reading
pages). By the time it is run, the immersion pass will already have moved `minzoom`, the light,
the volume exaggeration and the plate's edge line, and `plate-style.js` already carries the
`urban` fill and the `surf` line. Replaying the original prompt double-adds layers and
re-numbers work that is done.

## 0. Preconditions

- Run **after** the immersion pass is committed on `design/atlas-living`. Do not run it
  concurrently: both passes edit `lib/map-client.ts` layer array, `styleFor()`, `boot()`'s
  `load` handler and `scripts/atlas-plates/plate-style.js` `build()`/`dress()`.
- Branch from that commit. Record what the immersion pass already did before changing
  anything (`git log -1 --stat`, `git diff HEAD~1 -- front/src/designs/atlas/lib/map-client.ts`).
- **The footprint archive changed on 2026-12-09** (set `4c0422b8936d`): Overture footprints
  were added in the ten listing towns, 393,212 features instead of 110,742. The density and
  "empty map" numbers in `docs/ATLAS_MAP_ART_PASS.md` predate it; see
  `docs/BUILDING_FOOTPRINTS.md`. The volume styling work below is unchanged — the tiles still
  carry `height` and `source`, and the style still needs no new branch.
- The map asset set is `/home/admin/hp-atlas/.map-assets` (not in the repo).
- The catalogue for plate renders is `/tmp/opencode/plates/catalogue.json`.

## 1. What is already in the tree — do not re-add

Verify each of these, then leave it alone:

| Already present | Where |
|---|---|
| `urban` fill (`residential/commercial/retail/industrial`, maxzoom 15) | `plate-style.js` — **missing in `map-client.ts`**, port it |
| `surf` line, width 1.5/2.5/5, blur 1.5/3, opacity 0.8 | `plate-style.js` — **missing in `map-client.ts`**, port it |
| Workspace light `intensity` 0.55 | `map-client.ts` `light` (spec's target is 0.56) |
| Workspace `minzoom` 14, zoom-scaled exaggeration | `map-client.ts` `buildings` |
| Plate `minzoom` 13.8, exaggeration 3.4/1.6/1×, `heights-line` in `edge` | `plate-style.js` |
| `dots-jungle` canopy-ish dot field | `map-client.ts` `boot()` `load` handler |

## 2. What is actually left

1. **Tokens.** Add `vegDark`, `vegMid`, `vegPark`, `urban`, `roadCasing`, `roadMinor`,
   `roadMajor`, `edge` to both families (`PALETTE` and `COAST`; `sun.ts` `ground` per sky
   state). The dots family takes the warm values from `ATLAS_MAP_ART_PASS.md` §4; the coast
   family keeps its cool family and gets the structural equivalent, because `/explore` is the
   screen the user is judging. `PALETTE.vegetation` stays as an alias of `vegMid` so the
   existing dot images keep working.
2. **Vegetation split.** One `vegetation` fill becomes three: wood/forest/scrub/wetland →
   `vegDark`; grassland/meadow/golf/garden → `vegMid`; park → `vegPark`. Keep the union of
   kinds the current filter already carries — dropping a kind silently un-greens it.
3. **Road casings.** Casing under each carriageway (`roads-minor`+`rail`, `roads-major`+
   `highway`), widths per §3D, carriageway recoloured and widened. The plate also has a
   `roads-path` class that the live map does not; give it a casing too or it stays a hair.
4. **Volumes.** `map-client.ts`: `minzoom` 14 workspace / 13.8 reading pages; wall colour
   graded through `walls`; an `edge` outline line over the footprints at 0.35–0.7 px (the
   plate's `heights-line` is the model for it). Reading pages keep the **measured**
   extrusion: the spec's prose says so; its code block (which is the plate's) does not.
5. **Canopy pattern.** Runtime canvas in the `load` handler beside `dotPattern()` — 64 px,
   transparent, `rgba(74,100,70,175)`, 6 px staggered grid, ±1 px jitter from a fixed seed,
   wrapped. Applied at 0.75 / 0.38 / 0.30. **No PNG, so no `manifest.mjs` change and no set
   hash regeneration.** Mirror the same pattern into `plate-style.js` `dress()`.
6. **Light.** Workspace 0.56 at `[1.3, 140, 30]`; reading pages stay 0.32.
7. **Wall grading.** `walls` for the workspace per §3E; the plate's `WALLS_DAY` already holds
   the helper.

## 3. Corrections to the original prompt

- **`urban` colour.** §3A says `rgba(20,20,19,0.10)`, §4 says `rgba(150,115,75,0.12)`.
  Use `rgba(20,20,19,0.10)` for the dots family (it is the value the plate already ships and
  the one that reads as shade rather than as paint) and the coast family's own ink at 0.10.
- **Exaggeration numbers.** Spec §3B: 13.8→3.4×, 15→1.6×, 16.5→1×. `map-client.ts` currently
  uses 14→2.6×, 15.5→1.9×, 16.6→1.3×, 17.4→1×. Keep the plate at the spec's stops (it is
  rendered at fixed zooms and was tuned there) and keep the live map's as they are unless a
  rendered plate and a live camera at the same zoom disagree. Do not "fix" one to the other
  without looking at both.
- **Surf.** Not new work: it exists in the plate. Port it.
- **Manifest.** The original prompt's step 1 (add `textures/` to `DIRS`, regenerate the set
  hash) is unnecessary if the canopy is generated at runtime. It is, so skip it. If a PNG
  ever ships, then do it.
- **Which variant.** §4 says leave `COAST` alone. That leaves `/explore` looking as it does
  now, which is the screen the user complained about. Apply the **structure** (three greens,
  canopy, casings, edge, grading) to both families; apply the **warm colours** only to the
  dots family.
- **`PALETTE.vegetation`** is referenced by the `dots-jungle` image and the vegetation layer.
  Renaming it breaks the pattern silently (a missing image draws nothing), so keep the key.

## 4. Traps

- `zoom` may only feed a top-level `interpolate`/`step`. Wrapping it in `*` fails validation,
  `load` never fires, and the canvas is blank with no console error. Put the multiplier in
  each stop.
- `setStyle()` clears `addImage` images; a `fill-pattern` referencing a missing image draws
  nothing, silently. Add images in the `load` handler and attach with `setPaintProperty`, as
  `boot()` already does for the dot fields. Assert `map.hasImage(name)` and keep
  `window.__atlasMap.patterns` truthful — `verify-atlas.mjs` reads it.
- Phone and the coast band filter the **layer array**; they never hide layers. After this
  pass, no `buildings`, `urban` or volume outline may appear in `window.__atlasMap.layers`
  at those sizes. Three new vegetation fills must be filtered by the same rule if they are
  expensive — they are not, so leave them.

## 5. Verify

```bash
node front/scripts/atlas-map/manifest.mjs --check --assets /home/admin/hp-atlas/.map-assets
node --experimental-strip-types front/scripts/atlas-plates/render.mjs --only town/tulum \
  --catalogue /tmp/opencode/plates/catalogue.json --twice
node scripts/verify-atlas.mjs
node scripts/verify-atlas-workspace.mjs http://localhost:4336
```

Then look at the plate. Exit codes do not see "still grey gravel", "flat green block" or "a
road that is a hairline". Also open `/explore` and `/` and compare against pre-pass captures:
the art pass must not change camera, selection, panel layout or homepage behaviour.

Done when: Tulum at z15 shows individual volumes and a density gradient with empty lots empty;
the town plate camera makes the built area legible without volumes; the coast has a turquoise
shelf, sand band, textured jungle and the hotel strip; phone and coast band carry no volume
layers; `--twice` is pixel-identical; both suites pass; the diff adds no footprint, no height
and no random number.

Report: files changed, plate image path, live screenshots at 1440 and 390 for `/` and
`/explore`, the commands with results, and every place the spec and the code still disagree.

## 6. As built

What the implementation actually did, where the brief above was ambiguous:

- **Canopy.** A 64 px tile of the ground's own green, 90 dots of varying radius scattered
  by a fixed-seed xorshift. The brief's 6 px staggered grid was tried first and read as a
  woven lattice at the workspace's overview zoom (12.4), so the scatter replaced it. No PNG,
  no `textures/`, the manifest still matches.
- **Which family splits.** The workspace (`coast`) draws three greens under the canopy tile.
  The reading pages (`dots`) keep the single `vegetation` fill and the dot field: the dot
  tile is opaque, so a split under it would be invisible, and `PALETTE.vegetation` stays the
  dot tile's ground colour rather than an alias that would recolour `/`.
- **Phone band.** `buildings` and `buildings-edge` are filtered out of the layer array; the
  `urban` fill stays. It is one polygon set, not geometry per footprint, and it is what makes
  a town legible at a size where a volume cannot be seen.
- **Roads at regional zoom.** Casing and carriageway fade in between z8 and z10.5. Without
  it the homepage's coast view turns into a road map; the town scales are unaffected.
- **Plate.** Gets the built extent and the road casings, keeps its dot field and the measured
  extrusion, and is still pixel-identical across two runs (`--twice`).
