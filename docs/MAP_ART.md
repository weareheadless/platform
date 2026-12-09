# The map's art layers: roofs, light and the town at distance

`/explore` has to survive two very different views. At the city arrival (z12.4) the whole
settlement is on screen and a single house is a tenth of a pixel; at the selected home (z16,
pitch 50) a house is a box a few dozen pixels wide. The same style has to make the first read
as a town and the second as a place, without a second set of tiles and without animation.

Everything here is in `front/src/designs/atlas/lib/map-client.ts`, inside the `coast` variant.
The reading pages (`/`, `/map`, `/towns`) keep the plain ivory extrusion and are unaffected.

## Roofs

`ROOF` is an eight-colour palette; each building's `tone` property (0-7, baked into
`heights.pmtiles`, see `BUILDING_FOOTPRINTS.md`) picks one with a `match` expression. The
palette is weighted the way a town is: five pale stucco / cream / sand / concrete tones and
terracotta as the accent. An even split made whole blocks read as red roofs, which is a
postcard, not Tulum.

The same expression paints both the flat roofs at distance and the extrusions up close, so a
house keeps its roof colour as the camera closes in.

## Three passes over one source

The archive is drawn three times, each pass faded in and out by zoom so only the one that
matters is doing work at any scale:

| Layer | Type | Zoom | What it is for |
|---|---|---|---|
| `urban` | fill | 11.4 - 15 | OSM's residential/commercial landuse, warm clay at 8-18%. The raster's built-up class already carries the town; this sharpens its edges where OSM has them. |
| `buildings-shadow` | fill | 12 - 17.4 | The same footprints translated 4 px left and 3 px up, in ink at 6-17% opacity. A town from above is read by its shadows as much as its roofs: this gives every block a lit side and a shaded side. |
| `buildings-flat` | fill | 12.2 - 14.6 | The roofs before there are volumes. At a town's scale a footprint is a pixel, and a pixel of roof colour is what turns a pale built-up area into streets of houses. |
| `buildings` | fill-extrusion | 14 + | The volumes. Opaque and drawn after the flat roofs, so the two never both paint a building at full strength. |

The shadow's offset is in screen pixels, so it stays a plausible shadow length as the camera
closes, and it fades to 5% by z17.4 where the extrusion shades itself. The light's azimuth
(140°, i.e. the sun in the south-east) is the direction the offset must agree with.

## The town at city scale

At 12.4 a house is a fifth of a pixel wide, so no footprint layer can draw a town there. Two
things do, and neither is an invention:

- **The ground's built-up class.** WorldCover's class 50 is painted warm clay in the raster
  (`LAND_COVER.md`). The settlement therefore reads as a warm, textured patch against the
  jungle before any roof is drawn — the single biggest change in this pass, and it costs
  nothing at runtime.
- **The roofs on top.** The flat fill and its shadow still draw where a footprint is big enough
  to survive z12's area floor (300 m²), which is the larger blocks and the newer apartment
  rows.

## Revealing the map

The map is revealed when the **basemap source has loaded** (the ground, water, roads and
labels are drawn), not on MapLibre's `load`, which waits for every tile in the viewport. On a
cold visit the landcover alone is forty range requests, and waiting for all of them held the
still in place for ten to forty seconds. A 3.5 s cap means a slow tile can never hold it at
all. `is-live` still means "the map has taken over"; the tiles after the basemap fill in over
the first frame.

## Light

`light` is a warm, low sun at intensity 0.64, position `[1.3, 140, 30]` — radial 1.3,
azimuth 140°, polar 30°. With `fill-extrusion-vertical-gradient` this is what separates a
roof from a wall: the roofs stay the palette colour, the shaded walls drop towards ink. At
0.56 the boxes read flat; much above 0.7 the shaded faces go muddy.

This build of MapLibre has no `fill-extrusion-ambient-occlusion-*`, so contact darkening comes
from the shadow pass and the edge line (`buildings-edge`, 0.35-0.85 px) rather than from AO.

## Height exaggeration

Unchanged from the selection-frame work, and the reason the close view has mass at all: heights
are multiplied by 2.6 at z14, 1.9 at z15.5, 1.3 at z16.6 and 1× from z17.4. It is uniform, so
relative height is untouched, and the stage says "volumes drawn taller than measured".

## Traps

- The `heights` source declares `minzoom: 12`. MapLibre's PMTiles path does not overzoom: if the
  source does not declare its floor, a z12.4 camera requests z12 tiles that the archive may not
  contain and the town silently has no roofs.
- The flat, warm and shadow layers are all `coast`-only. The reading pages must keep the plain
  extrusion they were proved with.
- A phone drops `buildings` and `buildings-edge` (no extrusion in a backdrop band) but keeps
  the flat roofs and their shadow: two fills, and they are what makes the town legible at 390 px.
- Roof colour must never be interpolated by height. Height says how tall a building is, not what
  it is roofed with; the earlier height-to-ivory ramp was the reason every tall block read the
  same.
