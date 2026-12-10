# The map's art layers: roofs, light and the town at distance

`/explore` has to survive two very different views. At the city arrival (z14.6) the whole
settlement is on screen and a single house is a few pixels; at the selected home (z16.4, pitch
56) a house is a box a few dozen pixels wide. The same style has to make the first read as a
town and the second as a place, without a second set of tiles and without animation.

Everything here is in `front/src/designs/atlas/lib/map-client.ts`, inside the `coast` variant.
The reading pages (`/`, `/map`, `/towns`) keep the plain ivory extrusion and are unaffected.

## Roofs

The palette is measured, not chosen. `docs/ROOF_PALETTE.md` reads 14,100 Cancún roofs on
INEGI's 20 cm orthophoto: 29% white, 28% pale stucco, 18% light grey, 16% mid grey, 7% shade,
and a 0.4% terracotta tail. `ROOF` in the style is those bands (`docs/research/roof-palette.json`)
inline; no tile is rebuilt and the map asset set does not change.

Each building carries one `tone` (0-7) from `heights.pmtiles`, keyed on its centroid. Tone is
a hash family, not a lightness, and its eight families are not equally frequent, so the style
does not map tone to band one-to-one: it assigns each family to a measured band so the mix
drawn on screen is the measured mix (30% white, 28% pale, 19% light, 16% mid, 6% shade). Whole
cells keep their family, so a block still shares a roof.

Terracotta is deliberately not drawn. The measured 0.4% is below the floor of an eight-way
family, the only per-building key in the archive; painting a family or two warm would put the
postcard back.

The wall's height grade is kept inside the same expression: a roof starts at its measured
colour at the eaves and reaches the wall's old clay (`COAST.wallClay`) at 80 m. One
`roofColor` paints both the flat roofs and the extrusions, so a house keeps its roof colour as
the camera closes in. `fill-extrusion-vertical-gradient` still separates the lit roof from the
shaded wall.

## Three passes over one source, one over the ground

| Layer | Type | Zoom | What it is for |
|---|---|---|---|
| `urban` | fill | 11.4 - 15 | OSM's residential/commercial landuse, in the coast's ink at a tenth. The raster's built-up class already carries the town; this sharpens its edges where OSM has them. |
| `baked-light` | raster | 14 + | The shade the footprints cast and the shade their lanes hold, baked from the same archive (`BAKED_LIGHT.md`). Own content-addressed asset, not part of the map set. |
| `buildings-flat` | fill | 14 - 14.6 | The roofs before there are volumes. At a town's scale a footprint is a pixel, and a pixel of roof colour is what turns a pale built-up area into streets of houses. |
| `buildings-edge` | line | 14.6 + | The footprint's silhouette under the volume: where the light does not separate a roof from its ground, the edge does. |
| `buildings` | fill-extrusion | 14.2 + | The volumes. Opaque and drawn after the flat roofs, so the two never both paint a building at full strength. |

There is no screen-space `buildings-shadow` pass any more. It translated the footprints a few
screen pixels and painted them in ink; under the baked light the town showed two shadows, and
the bake's proof crops were better with it off (`docs/evidence/baked-light/`). Contact
darkening now comes from the bake and the edge line.

## The town at city scale

Below z14 no footprint is drawn. The settlement still reads as a town there because the
ground's own classification paints WorldCover's built-up class warm (`LAND_COVER.md`), and
that costs nothing at runtime. The volumetric landing (z14.6) is the first camera where the
extrusions — and their roofs — carry the town.

## The baked light and the rotating map

The bake is world-fixed at bearing 0 and the map's light is `anchor: "viewport"`. The
region-to-city crane drifts 5°, which is invisible; a reader who rotates the map further would
see the ground shade on the wrong side of its own wall. The layer keeps full strength below
8° of bearing and fades to nothing by 20° (a 160 ms tween; reduced motion jumps). It is shade,
not geography: it is excluded from the handover test, so a slow bake tile can never hold the
still.

## Revealing the map

The map is revealed when **useful geography has painted** (the basemap drawn, no tile
outstanding, and a rendered frame with land, water, road or place under the camera), not on
MapLibre's `load`. The baked-light source is not part of that test. On a cold visit the
landcover alone is forty range requests, and waiting for all of them held the still in place
for ten to forty seconds. `is-live` still means "the map has taken over"; later tiles fill in
over the first frames.

## Light

`light` is a warm sun at intensity 0.56, position `[1.3, 140, 30]` — radial 1.3, azimuth 140°,
polar 30°. With `fill-extrusion-vertical-gradient` this is what separates a roof from a wall:
the roofs keep the measured colour, the shaded walls drop towards ink. At 0.56 the boxes read
flat; much above 0.7 the shaded faces go muddy.

This build of MapLibre has no `fill-extrusion-ambient-occlusion-*`, so contact darkening comes
from the baked light and the edge line rather than from AO.

## Height exaggeration

Unchanged from the selection-frame work, and the reason the close view has mass at all: heights
are multiplied by 2.6 at z14, 1.9 at z15.5, 1.3 at z16.6 and 1× from z17.4. It is uniform, so
relative height is untouched, and the stage says "volumes drawn taller than measured".

## Traps

- The `heights` source declares `minzoom: 14`. MapLibre's PMTiles path does not overzoom: if the
  source does not declare its floor, a z13 camera requests tiles the style does not want and the
  town silently has no roofs.
- `baked-light` must never gate `is-live`. It is a raster that can land after the town is
  readable; the handover waits for the basemap and the painted geography.
- The art layers are all `coast`-only. The reading pages must keep the plain extrusion they
  were proved with.
- A phone drops `buildings` and `buildings-edge` (no extrusion in a backdrop band) but keeps
  the flat roofs and the baked light: what makes the town legible at 390 px.
- Roof colour must never be interpolated by height *alone*. Height says how tall a building is,
  not what it is roofed with; the earlier height-to-ivory ramp was the reason every tall block
  read the same.
