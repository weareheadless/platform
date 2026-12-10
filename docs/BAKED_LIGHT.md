# The light on the ground: baked shadow and ambient occlusion

`baked-light.pmtiles` is a raster of the shade the buildings cast and the shade their streets
hold, computed from the archive the map already draws its volumes from. The volumes shade their
own walls, but nothing darkens the ground beside them, and at street width the town read as pale
blocks on flat clay.

It is its **own content-addressed asset**, not a member of the map asset set. Adding it cannot
change the set hash a released front names, and a bake can be replaced without rebuilding the
basemap, the ground or the heights.

## The sun it is baked with

The map already has a light. `front/src/designs/atlas/lib/map-client.ts` (coast variant) draws
it at

```ts
light: { anchor: "viewport", color: "#fff6ea", intensity: 0.56, position: [1.3, 140, 30] }
```

MapLibre packs `position` as `[radial, azimuth, polar]` into
`x = r·cos(A+90)·sin(p)`, `y = r·sin(A+90)·sin(p)`, `z = r·cos(p)`; an azimuth sweep against
the bundled engine (`tools/azimuth-sweep.mjs`) confirms that `A` is the sun's compass bearing —
a south-facing wall is brightest at `A = 180`. So this light is **azimuth 140° (south-east),
60° above the horizon**, and every wall the map draws is graded against it.

The bake uses the same vector: shadow toward **azimuth 320° (north-west)**, length
`h / tan 60° = 0.577 h`, on the *drawn* height rather than the measured one — the style
multiplies heights by 2.6 at z14, 1.9 at z15.5, 1.3 at z16.6 and 1 from z17.4, so the ground
shadow is scaled by the same factor and a roof edge and its shadow tip agree at each zoom.

Measured on the tallest footprint in Tulum (30 m): its shade lands on the ground 13 m west and
15 m north of its centroid, which is the vector above.

## Method

Per 256 px tile, from `heights.pmtiles` alone (no third-party imagery):

1. decode the archive's z15 footprints with their `height` — the geometry the map draws;
2. rasterise them into a heightfield at twice the tile's pixel size, padded by the longest
   shadow plus the AO radius, so a tile edge never cuts a shadow;
3. rotate the field so the shadow runs along one axis and sweep it once: the shadow height at a
   cell is `max` over upwind cells of `h − distance·tan 60°`; the cell is shaded where that
   exceeds its own height;
4. ambient occlusion from the same field: 8 azimuths, horizon angle out to 16 m, sky
   visibility `1 − mean(sin(horizon))`, applied to ground cells only (a roof sees sky, and the
   extrusion already shades its own walls);
5. rotate back onto the tile, combine both as one straight-alpha ink layer in `COAST.ink` —
   the colour of the map's existing screen-space shadow pass — blur 0.9 px, quantise to 12
   shade steps, encode WebP.

A tile is written only where the bake produced shade: 2,756 tiles carry data, every one of them
has a footprint within 300 m. There is no tile over the ocean, over jungle, or anywhere
`heights.pmtiles` has no footprint.

## The archive

| | |
|---|---|
| Zooms | z11–z15, 256 px raster, WebP (lossless; q90 only above 9 KB) |
| Corridor | −88.5 … −86.6, 18.4 … 21.6, the same bounds as `landcover.pmtiles` |
| URL | `/atlas-map/<fingerprint>/baked-light.pmtiles` |
| Attribution | derived from OSM (ODbL), Google Open Buildings 2.5D (CC BY 4.0), GHSL (CC BY 4.0) and Overture footprints |
| Archive | 4,134,974 B (3.94 MB), 2,756 tiles, fingerprint `b9a7388bf6a8` |

| zoom | tiles | median tile | p95 tile | max tile | total |
|---|---|---|---|---|---|
| z11 | 2 | 65 B | 71 B | 72 B | 0 KB |
| z12 | 7 | 82 B | 190 B | 200 B | 1 KB |
| z13 | 301 | 114 B | 2.8 KB | 7.0 KB | 152 KB |
| z14 | 728 | 184 B | 6.4 KB | 13.7 KB | 797 KB |
| z15 | 1,718 | 296 B | 10.5 KB | 17.3 KB | 3,082 KB |

A 1440 × 900 viewport asks for 24 tiles. Over a town at z15 that is **~40 KB typical, ~250 KB
if every tile on screen is a p95 one** (mean tile 1.8 KB, most tiles are almost empty); at z14
~27 KB typical; at z13 ~12 KB. The whole archive is 3.94 MB, about a third of the heights
archive it is derived from (11.38 MB) and a fraction of the basemap (24.9 MB).

The fingerprint is the first 12 hex of the file's sha256. The file sits at its own prefix in the
same bucket (`wh-atlas-map`) under the same served route, so serving it needs no dispatcher,
Worker or front change. Drawing it needs one source and one layer in the style, exactly as
`landcover` is declared; the manifest entry is `docs/research/baked-light.asset.json`.

## Rebuild

```sh
cd /home/admin/costa-atlas-spikes/bakelight
python3 bake_light.py                 # decodes the archive, writes out/baked-light.pmtiles (~15 min)
python3 tools/verify.py               # header, per-zoom counts, bytes, coverage check
python3 tools/manifest.py             # out/baked-light.asset.json
sh tools/upload.sh                    # -> /atlas-map/<fingerprint>/baked-light.pmtiles
```

`bake_light.py` reads `/home/admin/costa-atlas-spikes/heights/out5/heights.pmtiles`. Rebuild
after any change to the heights archive, or the new buildings stay unlit.

## Proof

`docs/evidence/baked-light/` holds before/after stills of the same Tulum camera, rendered from
the style the workspace front builds (`tools/capture-style.mjs`) with the shared assets and the
bake declared exactly as `landcover` is:

- `city-z14-5.jpg` — the town at the first zoom where volumes are drawn; the built fabric sits
  in shade while the jungle stays bright.
- `neighbourhood-z15-8.jpg` — the same camera closer; lanes and courtyards shaded, roofs lit.
- `detail-z15-8.jpg` — 1:1, no downscale: the volume no longer floats on flat clay.

The left panel of each is the map as the front draws it now; the right panel is the same style
with the baked raster under the volumes and the screen-space `buildings-shadow` pass turned off
— that pass is what this layer replaces.

## What it cannot do

- **One sun, one time of day.** No sunrise, no season, no time control. It is the vector the
  style already shades with, frozen. At 60° a low house throws a short shadow — 6 m for a 5 m
  wall — so most of what the layer does is contact shade, not long afternoon shadows.
- **Heights are estimates.** Overture footprints without a measurement fall through GHSL and
  then a 3.2 m default; a wrong height is a wrong shadow length.
- **New buildings are unlit.** A footprint added to the archive after the bake casts nothing
  until `bake_light.py` runs again and publishes a new fingerprint.
- **The ground is flat.** The corridor is treated as a plane; a building on a rise casts as if
  it stood on the same plane as its neighbour.
- **The frame is fixed at bearing 0.** The bake is world-fixed; the map's light is
  `anchor: "viewport"`. If the front ever rotates the light — a different azimuth or elevation,
  or the bearing-relative anchor the reading pages use — the walls and the ground disagree by
  that rotation. If it lowers the sun, the shadow length changes and the archive must be baked
  again (`AZIMUTH` / `ELEVATION` in `bake_light.py`).
- **Nothing below z14.** The style's `heights` source floor is z14, so no footprint is drawn
  below it; z11–z12 are empty by geometry (a 3 m shadow is a twentieth of a pixel at z12) and
  z13 carries only a low-pass of the town. Declare the source with `minzoom: 14`, as the
  manifest entry does, so the layer never draws shade where the style draws no roof. The z11–z13
  tiles are there for a front that restores the lower floor, not for this one.

## In the style

The workspace draws it as `baked-light`, one raster layer between the ground fills and the
roads: source `minzoom: 14`, `maxzoom: 15`, `raster-opacity` 1 (`BAKED_LIGHT.strength` is the
one knob), no fade. The screen-space `buildings-shadow` pass it replaces is gone; two shadows
were worse than one.

It is shade, not geography. The handover to the live map does not wait for it, and the
reveal's painted-geography probe cannot see it: a slow tile can never hold the still.

Its world-fixed bearing 0 is guarded: below 8° of map bearing the layer is at full strength,
above 20° it is invisible, with a 160 ms tween between (reduced motion jumps). The
region-to-city crane drifts 5° and stays inside the shown band. At street zoom a reader who
rotates further would otherwise see the ground shade on the wrong side of its own wall.

The layer is coast-only: `/explore` draws the volumes and their ground; `/`, `/map` and
`/towns` keep their plain ground.

## The 35° bake (look C)

The living workspace now draws a second bake, `a8a6f97f1fe5`, with **elevation 35°** and the
same azimuth 140° (shadow toward 320°, length `h / tan 35° = 1.43 h`). The old 60° archive
(`b9a7388bf6a8`) is untouched and still served; a page that names it keeps it.

| | 60° (old) | 35° (look C) |
|---|---|---|
| fingerprint | `b9a7388bf6a8` | `a8a6f97f1fe5` |
| zooms | z11-15 | **z14-15** (the only zooms the style asks for) |
| archive | 4,134,974 B | 4,862,132 B |
| tiles | 2,756 | 2,450 (729 z14 + 1,721 z15) |
| z15 p95 / max | 10.5 / 17.3 KB | 12.7 / 19.7 KB |
| z14 p95 / max | 6.4 / 13.7 KB | 8.1 / 17.1 KB |

Longer shadows overlap more ground, so the alpha plane carries more entropy; the z15 p95 rises
from 10.5 to 12.7 KB. The style's light is `position [1.3, 140, 55]` (polar 55° = 35° above the
horizon), the same vector the bake uses. A style that keeps the 60° light must not draw this
bake, or the ground shade runs to the wrong length; the two are one decision.

The one consequence that is not fixable in the hexes: a horizontal roof receives `sin 35°` of
the directional light, so a pure-white top renders L ~84 (b* ~+8) and a neutral top caps at
L ~80. The white-roof target of L 96 belongs to a higher sun. See
`docs/evidence/atlas-looks/README.md` for the measured numbers.
