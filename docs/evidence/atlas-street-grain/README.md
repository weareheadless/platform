# Street grain: drawing the streets that are already in the tiles

The question was whether the map could look more like a city — more diversity, better roads,
POIs. The data was already there: `basemap.pmtiles` (24,899,240 bytes, the Protomaps spike file
byte for byte) carries road classes, street names, landuse kinds and street furniture that the
style never drew. What it is *worth* turned out to be a measurement.

Captured 2026‑12‑10 on `feat/street-grain` (from `c919e77`, look C), dev preview
`http://localhost:4338`, 1440×1000, software WebGL under Xvfb, one cold context per camera.
Cameras: the landing the app frames itself (`/explore?city=tulum`), the workspace area and home
cameras (z15.2 / 54, z16.4 / 56), and two fixed street cameras added for this round — Tulum
centre (z16.2 / 52 at −87.4654, 20.2114) and Playa's Fifth Avenue (z16.1 / 52 at −87.0739,
20.6296).

## The measurement that framed the round

Hide one group of layers at a time and count the pixels that change by more than 12 levels. The
number is how much of the picture that group owns — the ceiling on what styling it can do.

| group | Tulum centre z16.2 | landing z14.6 |
|---|---|---|
| buildings (`buildings`, `buildings-flat`, `buildings-edge`, `baked-light`) | **75.5 %** | **19.5 %** |
| ground (`landcover`, `landcover-coarse`, `canopy-grain`) | 38.1 % | 57.1 % |
| roads (all 12 layers) | 5.6 % | 5.9 % |
| landuse detail (`vegetation-*`, `landuse-*`, `beach`, `urban`) | 2.1 % | 8.0 % |
| furniture (trees, lamps, POI ticks) | **0.5 %** | **0.0 %** |

A share understates structural importance — hiding every road does not remove 5.6 % of the
impression, it removes the structure — but it is the honest ceiling for *texture*. Street
furniture owns half a percent at the closest camera the workspace reaches and nothing at the
landing: 702 lamps, 287 crossings, 81 benches and 163 trees in three tiles are real, and they
cannot move the picture.

So the first version of this round (road classes, landuse kinds, trees, lamps, POI ticks, street
names) measured **1.4–4.1 %** of map pixels. The user's verdict on it: *"I honestly barely see a
difference, but streets are streets, we just draw them better."* He was reading the measurement
back to us. The second version is that instruction taken literally, and it is the version in the
tree.

## Roads: a carriageway is a surface with a width, in asphalt grey

The old style drew every road as translucent ink on the ground — a dark hairline, the same
weight whatever the street was. At the town frame that is right, because a 1 px line is all a
road is. At street zoom it is wrong twice over: the line has no width, and nothing in the map
said a street is a *surface*. The user's reading of the first attempt was exact: *"they still
look like lines on the ground, an actual road as width, and isn't white either."*

So at street zoom a road is a ribbon whose width is its own: 3.6 px for a residential street,
5.6 for an arterial, 2.0 for an alley at z16 — at 2.15 m per pixel that is 7.7 m, 12 m and 4 m,
which is what those streets measure. `line-color` is a zoom interpolation: below z14.6 every
road keeps the old ink unchanged, so the landing, the plates and the city arrival are untouched;
from 14.6 to z16 it lifts to `#b7afa0` residential, `#c0b8a9` arterial, `#aaa192` service, which
renders at about **168,160,160** — a warm mid grey, not white and not a tint of the sand.

Two ordering decisions make it read as a road and not as two lines:

- **All casings first, then all fills.** The dark kerb (`rgba(18,49,59,0.45)`, 1.2 px wider) is
  drawn for every class before any carriageway, so a junction has no kerb cutting across it; the
  arterial's fill is last, so the main road stays continuous through a side-street mouth.
- **`line-cap`/`line-join: round` in `layout`, not `paint`.** They are layout properties; in
  `paint` MapLibre drops the entire layer. That mistake cost this round a build where the map
  rendered no roads at all and no error beyond a console warning.

A divided avenue stays two parallel carriageways, because that is what OSM maps and what the
street is; drawing each at its true width is what makes the pair read as one road with a median
rather than two hairlines.

Classes the style had collapsed into three are drawn as what they are: a pedestrian street
(`kind=path, kind_detail=pedestrian`) and a living street are paving bands — Playa's Fifth
Avenue was a 0.3 px path — a service way is a thin alley, a cycleway a solid hair, a dirt track
dashed, and the footway/sidewalk family stays the old hairline.

Two intermediate versions were rejected by eye before this one: `#f3ecdd` at 3.0 px read as
white worms over the green in Aldea Zama, and a sand-toned `#ece1ca` still read as a pale line
rather than a road.

## Streets have names, from z16

170 of the 211 mapped segments in the three town centres carry `name`. `road-names` draws them
monospace, uppercase, on the line, collision-limited, in the map's own label family, **from z16
down only** (the user's choice on the review page: names at the home view, not at the area
overview). At z16.2 in Tulum centre 125 labels place; at the Aldea Zama home camera most are
culled by the price capsules and the photo cards, which is correct — the record is the thing
being read there.

## The rest of what the tiles had

- **Landuse kinds** the style never drew: `pitch`, `playground` / `dog_park` / `theme_park`,
  `cemetery`, `bare_rock` / `scree` / `sand`, and `pier` as planking over the water. They are the
  flat green and sand patches in the centre camera and the reason a block reads as a block.
- **Street trees**: OSM's `natural=tree` nodes with a ground shadow, under the volumes — 146 in
  central Tulum, 522 in the area camera. The only furniture that earned its place.

## What was dropped, and why

- **Street lamps, benches, bins, crossings, POI ticks.** 0.5 % of the frame including the trees.
  The POIs are already used as data: the record's "What is around" list carries the same places
  with distances, and a dot on the map that duplicates a row in the panel is noise.
- **Walls, fences, hedges, tree rows.** Not a styling choice, a coverage fact: one 1 km box per
  town holds 0 walls in Tulum, 29 in Playa, 4 in Cancun, 0 tree rows anywhere; Overture's
  `base/infrastructure` over central Tulum returns a single `barrier`. Houses are in Tulum, so a
  wall layer would give Playa texture and Tulum a hole.

## Result against the control

Map pixels only (UI hidden), versus `c919e77` at the same camera:

| camera | changed > 12 levels | > 32 levels | mean Δ |
|---|---|---|---|
| Tulum centre z16.2 | 9.1 % | 5.5 % | 5.18 |
| Playa 5th Av z16.1 | 7.7 % | 5.3 % | 4.87 |
| area z15.2 | 7.6 % | 2.7 % | 2.52 |
| home z16.4 | 6.2 % | 4.3 % | 3.69 |

Six to nine percent of the frame, against a first version that measured 1.4–4.1 %: the change is
now the road group's own pixel share. The landing is unchanged by construction — the
interpolation starts at 14.6.

## Where the "city" actually is

Buildings own three quarters of the close camera and the ground owns most of the landing. That is
where the remaining effort belongs, and it is where the per-house colour round already is
(`roof` and `wall` keys, `docs/BUILDING_FOOTPRINTS.md`). This round is legibility: the street
network reads, has a hierarchy, and has names.

## Files

| file | what |
|---|---|
| `centre-map-before.jpg` / `centre-map-after.jpg` | Tulum centre z16.2, map only |
| `avenue-map-before.jpg` / `avenue-map-after.jpg` | Playa Fifth Avenue z16.1, map only |
| `home-map-before.jpg` / `home-map-after.jpg` | workspace home camera z16.4, map only |
| `area-map-before.jpg` / `area-map-after.jpg` | workspace area camera z15.2, map only |
| `centre-named.jpg` / `centre-plain.jpg` | with the app's UI, street names on and off |
| `avenue-named.jpg` / `avenue-plain.jpg` | the same at Fifth Avenue |
| `home-named.jpg` / `home-plain.jpg` | the same at the home camera |

Scripts (throwaway, not in the repo): capture `street-shot2.mjs`, the layer budget `budget.mjs`,
both under `/home/admin/.cache/opencode-tmp/opencode/`.
