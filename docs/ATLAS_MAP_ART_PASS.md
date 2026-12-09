# Atlas map: the art pass

How the Costa Atlas map stops looking like an empty plain and starts looking like an
illustrated coast — what to change, in which file, and why each number is what it is.

Companion prompt for a coding agent: `docs/prompts/atlas-map-art-pass.md`.
Feasibility and licensing evidence: `docs/research/stylised-3d-imagery.md`.

> **Superseded premise.** The measurements below were taken on the OSM-only archive
> (110,742 footprints) that shipped before 2026-12-09. The archive was rebuilt with Overture
> footprints in every town that carries listings (393,212 features; 424 within 600 m of a
> La Veleta site where OSM had 12). The styling argument stands — a 5 m house is still a few
> pixels of wall — but the density tables here describe the old, sparse tiles. Current
> provenance and build steps: `docs/BUILDING_FOOTPRINTS.md`.

---

## 1. The problem this fixes

The map shipped with `heights.pmtiles` (110,742 footprints, 94.6% with a real height) and a
`fill-extrusion` layer, and still read as empty. Measured on Tulum:

| Fact | Value |
|---|---|
| Footprints in the Tulum area | ~13,500 |
| Median height | 5.6 m |
| Share under 8 m | 81% |
| Buildings pinned at the 22 m area cap | 71 |
| Apparent height of a median building at z13.7, 45° pitch | **0.33 px** |
| Town plate frame at z13.7 | 19 km across; the built area is ~3% of it |

So the layer was either below its own `minzoom`, or extruded by a third of a pixel, or drawn
in `#fffdf8` on `#f4ecdd`. The only things that read were the 71 buildings clamped to 22 m —
which is why the map looked like "a few official buildings" and nothing else.

Two consequences that govern the whole design:

1. **This is a styling problem, not a data problem.** Nothing here needs new geometry, a new
   tile build, or a vision model.
2. **The map is an illustration of massing, never a survey.** Anything added is a rendering
   convention applied uniformly, stated in the UI where it matters, and reversible.

---

## 2. Rules that constrain every change

- **No new geometry.** Every polygon, line and height comes from `basemap.pmtiles` (OSM,
  Overture, Foursquare via Protomaps) or `heights.pmtiles`. No traced imagery, no invented
  footprints, no per-building random shapes.
- **Licence.** Google, Esri, Mapbox, Nearmap and Maxar imagery may not be cached, traced or
  used as a model input. Only OSM, Open Buildings, Sentinel-2, Landsat, NASA and INEGI are
  clean. A single developer pulling Google tiles "as reference" contaminates the set.
- **Determinism.** Plates are content-addressed and compared by the SHA-256 of decoded
  pixels. No `Math.random()`, no live clock, no time-dependent sun. Patterns are generated
  from fixed parameters.
- **Two surfaces, one look.** The live map (`map-client.ts`) and the pre-rendered plates
  (`plate-style.js`) mirror each other layer for layer. A change to one is a change to both,
  or the still and the interactive map disagree.
- **Phones and the sub-1024 px band drop the volumes.** The layer set is filtered, not merely
  hidden, so a small screen never pays for geometry it cannot show.

Naming in this codebase is worth stating once, because it reads backwards: `variant: "coast"`
is the **workspace** (`Workspace.astro` passes it), and it owns the `COAST` palette, the
harder light and the exaggerated volumes. The reading pages use `variant: "dots"` — the
editorial dot matrix, plain measured extrusion, no exaggeration.

---

## 3. The five moves

### A. Built extent at town scale

Below the zoom where a volume can be seen, the town still has to read as a town.

```js
{
  id: "urban",
  type: "fill",
  source: "basemap",
  "source-layer": "landuse",
  filter: ["in", ["get", "kind"], ["literal", ["residential", "commercial", "retail", "industrial"]]],
  maxzoom: 15,
  paint: { "fill-color": "rgba(20,20,19,0.10)" },
}
```

The polygon is OSM's own urban extent, already in the basemap — nothing is invented. It hands
over to the volumes at z15. Workspace only; the reading pages keep their dot-matrix ground.

### B. Massing that reads

`minzoom` 14 in the workspace, 13.8 on the reading pages. Height is exaggerated in the
workspace by a zoom-scaled multiplier that falls back to 1× by z16.5, where the true height
reads on its own; the reading pages keep the measured extrusion they were proved with:

```js
"fill-extrusion-height": ["interpolate", ["linear"], ["zoom"],
  13.8, ["*", ["max", ["coalesce", ["get", "height"], 6], 3], 3.4],
  15,   ["*", ["max", ["coalesce", ["get", "height"], 6], 3], 1.6],
  16.5, ["max", ["coalesce", ["get", "height"], 6], 3],
]
```

**MapLibre gotcha:** `zoom` may only be the input of a *top-level* `step` or `interpolate`.
Wrapping the interpolate inside a `*` fails style validation with
`"zoom" expression may only be used as input to a top-level "step" or "interpolate" expression`,
and the map never fires `load` — a blank canvas with no error in the console. The multiplier
must live inside each stop, as above.

The multiplier is uniform, so relative height is untouched: a 22 m hotel still stands above a
5.6 m house. It is a stated convention, like vertical exaggeration on a relief map.

### C. Surface texture

The map's texture language is a dot field: a tile of the ground's own colour with a darker dot
at its centre, tiled with `fill-pattern`. It already exists for land, sea, jungle and beach.

Extend it with a **canopy** tile for vegetation, so jungle reads as canopy rather than as a
flat green polygon:

- 64 × 64 px, transparent, seamless.
- Dots of `rgba(74,100,70,175)`, radius 0.8–1.4 px, on a 6 px staggered grid, jittered ±1 px,
  wrapped at the edges.
- Applied at `fill-opacity` 0.75 on wood/forest/scrub/wetland, 0.38 on grassland/meadow, 0.30
  on parks.

Patterns are runtime images, not style JSON. **Gotcha:** `map.setStyle()` clears images added
with `addImage`, so any layer that references a missing pattern silently draws nothing. Add
images in the `load` handler and attach them with `setPaintProperty`, exactly as the existing
dot fields do in `boot()`.

To ship a new pattern as a shared asset:

1. Put the PNG in the asset set under a new `textures/` directory.
2. Add `"textures"` to `DIRS` in `front/scripts/atlas-map/manifest.mjs`.
3. Regenerate the set hash: `node front/scripts/atlas-map/manifest.mjs --write --assets <set dir>`.
4. Load it with `map.loadImage(`${MAP_BASE}textures/canopy.png`)` then `addImage`.

A runtime-generated pattern (`dotPattern`-style canvas) avoids the asset step entirely and is
preferred where the tile can be computed from the palette.

### D. Roads

Two layers per road class: a casing under the carriageway.

| Layer | Colour | Width (z10 / z13 / z16) |
|---|---|---|
| `road-casing-minor` | `rgba(110,86,60,0.38)` | 1.1 / 2.0 / 3.4 |
| `roads-minor` | `#cdb99b` | 0.6 / 1.1 / 2.0 |
| `road-casing-major` | `rgba(110,86,60,0.38)` | 1.4 / 2.6 / 5.2 |
| `roads-major` | `#bfa37f` | 0.8 / 1.6 / 3.4 |

The casing is what makes a road read as a road at a glance; without it a 1 px line is a hair.

### E. Coast, light, grain

- Water `#86c8d0`, shallow `#cfeae4` (a wide, blurred line inside the coast), surf
  `rgba(255,255,255,0.9)`, sand band `#ecd3a4` at 8 px by z15.
- Light: `{ color: "#fff6ea", intensity: 0.56, position: [1.3, 140, 30] }` — lower and harder
  than the reading pages, so wall shading gives the volumes their edges.
- Walls graded by height: `0 #fffaf0 · 12 #f9edd6 · 30 #f0dcb9 · 80 #e0c69c`, edge
  `rgba(115,90,65,0.34)`.
- Paper grain: a 128 px noise PNG as a `raster` layer at `raster-opacity` 0.06, or a CSS
  overlay on the plate. Optional; it is what stops a flat render looking like a screenshot.

---

## 4. Palette

The live map's palette lives in two places — `PALETTE` / `COAST` in
`front/src/designs/atlas/lib/map-client.ts`, and the `ground` objects in
`front/src/designs/atlas/lib/sun.ts` for the plates. They must stay identical; if they drift,
a town page and its plate are two different maps.

| Token | Value | Used for |
|---|---|---|
| `bg` | `#f4ead7` | background, label halo |
| `earth` | `#f1e6d2` | land |
| `vegDark` | `#7f9c72` | wood, forest, scrub, wetland |
| `vegMid` | `#a9c08d` | grassland, meadow, golf |
| `vegPark` | `#c2d5a5` | parks, gardens |
| `beach` | `#ecd3a4` | sand |
| `water` | `#86c8d0` | sea, lagoon |
| `shallow` | `#cfeae4` | the shelf |
| `urban` | `rgba(150,115,75,0.12)` | built extent |
| `roadCasing` | `rgba(110,86,60,0.38)` | road edges |
| `roadMinor` | `#cdb99b` | streets |
| `roadMajor` | `#bfa37f` | highways |
| `walls` | `#fffaf0 → #e0c69c` | volumes by height |
| `edge` | `rgba(115,90,65,0.34)` | footprint outline |
| `label` | `rgba(40,36,30,0.66)` | place names |

The workspace (`COAST`) keeps its cooler family — `#e7efea` ground, `#8ecbd0` water, its own
harder light — and carries the exaggeration and the urban tint. The reading pages (`PALETTE`)
keep the warmer ivory ground, the dot matrix and the plain measured extrusion. The two are
deliberately different arguments about the same tiles; the shared tokens above are what keeps
them one map.

---

## 5. Where it goes

| Change | File | Anchor |
|---|---|---|
| palette | `map-client.ts` | `PALETTE`, `COAST` |
| plate palette | `sun.ts` | each `PALETTE[state].ground` |
| urban tint, vegetation split, road casings | `map-client.ts` | `styleFor()` layer array |
| volumes, minzoom, exaggeration | `map-client.ts` | the `buildings` layer |
| patterns | `map-client.ts` | `boot()` → `map.on("load")` |
| the same, for stills | `plate-style.js` | `build()`, `dress()` |
| asset set | `manifest.mjs` | `DIRS` |
| verification | `scripts/verify-atlas.mjs` | `heightsOk`, `mapOk` |

The verification contract reads `window.__atlasMap.patterns` (true when every named pattern
image is present) and `window.__atlasMap.layers`. Keep both accurate: they are the only proof
that the map drew what it claims.

---

## 6. Definition of done

- Tulum, z15: individual volumes read, density gradient visible, no grey gravel.
- Tulum, town plate camera: the built area is legible without the volumes.
- Coast: turquoise shelf, sand band, textured jungle, the hotel strip along the beach.
- Phone and coast-band layouts: no volume layers in `window.__atlasMap.layers`.
- `node front/scripts/atlas-map/manifest.mjs --check` passes.
- `node --experimental-strip-types front/scripts/atlas-plates/render.mjs --only town/tulum`
  renders without a style error and `--twice` is pixel-identical.
- `node scripts/verify-atlas.mjs` passes on the map pages.
- Nothing in the diff adds a footprint, a height, or a random number.

## 7. Rollback

Every change is in the style, not the data. Reverting `map-client.ts`, `plate-style.js`,
`sun.ts` and `map-assets.json` restores the previous look with no tile rebuild and no
migration. That is the point of keeping the art in the style.
