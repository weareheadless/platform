# Street grain: what the basemap already had, and what it is worth in pixels

The question was whether the map could look more like a city — more diversity, better roads,
POIs. The answer turned out to be a measurement rather than a feature: the detail is already in
`basemap.pmtiles`, and at the cameras the site actually shows it is worth a few percent of the
frame.

Captured 2026‑12‑10 on `feat/street-grain` (from `c919e77`, look C), dev preview
`http://localhost:4338`, 1440×1000, software WebGL under Xvfb, one cold context per camera.
Cameras: the landing the app frames itself (`/explore?city=tulum`), the area and home cameras of
the workspace (z15.2 / 54, z16.4 / 56), and two fixed street cameras added for this round —
Tulum centre (z16.2 / 52 at −87.4654, 20.2114) and Playa's Fifth Avenue (z16.1 / 52 at
−87.0739, 20.6296).

## The measurement that decided the round

Hide one group of layers at a time and count the pixels that change by more than 12 levels. The
number is how much of the picture that group owns — the ceiling on what any styling of it can
do.

| group | Tulum centre z16.2 | landing z14.6 |
|---|---|---|
| buildings (`buildings`, `buildings-flat`, `buildings-edge`, `baked-light`) | **75.5 %** | **19.5 %** |
| ground (`landcover`, `landcover-coarse`, `canopy-grain`) | 38.1 % | 57.1 % |
| roads (all 12 layers) | 5.6 % | 5.9 % |
| landuse detail (`vegetation-*`, `landuse-*`, `beach`, `urban`) | 2.1 % | 8.0 % |
| furniture (trees, lamps, POI ticks) | **0.5 %** | **0.0 %** |

A group's share understates its structural importance — hiding every road does not remove 5.6 %
of the impression, it removes the structure — but it is the honest ceiling for *texture*. Street
furniture owns half a percent at the closest camera the workspace reaches and nothing at the
landing: 702 lamps, 287 crossings, 81 benches and 163 trees in three tiles are real, and they
cannot move the picture.

## What was measured against the control

The whole round, map pixels only (UI hidden), versus `c919e77` at the same camera:

| camera | changed > 12 levels | > 32 levels | mean Δ |
|---|---|---|---|
| Tulum centre z16.2 | 4.1 % | 1.7 % | 1.97 |
| Playa 5th Av z16.1 | 3.1 % | 1.4 % | 1.45 |
| area z15.2 | 2.0 % | 0.9 % | 1.13 |
| home z16.4 | 1.4 % | 0.4 % | 0.65 |

Most of that is the street names. The road classing and the landuse kinds are legible where they
land (a pitch is a flat green, an alley is thinner than a street, Fifth Avenue is a band instead
of a hair) and they are inside the numbers above.

## What the round draws

All of it from `basemap.pmtiles` — no new archive, no new asset-set hash, no new request.

- **Road classes**, which the style had collapsed into three: a pedestrian street
  (`kind=path, kind_detail=pedestrian` — Fifth Avenue) is a paving band with an edge, a living
  street takes the same treatment, a service way is a thinner paler pair, a cycleway is a solid
  hair, a dirt track is dashed (the only way to say "unpaved" without a surface tag), and the
  footway/sidewalk/crossing family is the old hairline. Residential and major are wider than
  before (2.0 → 2.6 px, casing 3.4 → 4.0 at z16) so the grid carves blocks.
- **Street names** (`road-names`, z15+): 170 of the 211 mapped segments in the three town centres
  carry `name`; monospace, uppercase, on the line, collision-limited, in the map's own label
  family. This is the layer the user has an open choice on — captured both ways
  (`centre-named.jpg` / `centre-plain.jpg`, same for `avenue`, `area`, `home`).
- **Landuse kinds** the style never drew: `pitch`, `playground` / `dog_park` / `theme_park`,
  `cemetery`, `bare_rock` / `scree` / `sand`, and `pier` as planking over the water.
- **Street trees**: OSM's `natural=tree` nodes with a ground shadow, under the volumes — 146 in
  central Tulum, 522 in the area camera. Kept because they are the only furniture that earns its
  place; the lamp and POI-tick layers were written, measured at 0.2–0.3 %, and removed.

## What was dropped, and why

- **Street lamps, benches, bins, crossings, POI ticks.** 0.5 % of the frame including the trees.
  The POIs are already used as data: the record's "What is around" list carries the same places
  with distances, and a dot on the map that duplicates a row in the panel is noise.
- **Walls, fences, hedges, tree rows.** Not a styling choice, a coverage fact: one 1 km box per
  town holds 0 walls in Tulum, 29 in Playa, 4 in Cancun, 0 tree rows anywhere; Overture's
  `base/infrastructure` over central Tulum returns a single `barrier`. Houses are in Tulum, so a
  wall layer would give Playa texture and Tulum a hole.

## Where the "city" actually is

Buildings own three quarters of the close camera and the ground owns most of the landing. That is
where the remaining effort belongs, and it is where the per-house colour round already is
(`roof` and `wall` keys, `docs/BUILDING_FOOTPRINTS.md`). This round is legibility — the street
network reads and has names — not mass.

## Files

| file | what |
|---|---|
| `centre-named.jpg` / `centre-plain.jpg` | Tulum centre z16.2, names on and off, UI visible |
| `avenue-named.jpg` / `avenue-plain.jpg` | Playa Fifth Avenue z16.1, names on and off |
| `area-named.jpg` / `area-plain.jpg` | workspace area camera z15.2 |
| `home-named.jpg` / `home-plain.jpg` | workspace home camera z16.4 (The Curve) |

Scripts (throwaway, not in the repo): the capture is `street-shot2.mjs` and the layer budget is
`budget.mjs`, both under `/home/admin/.cache/opencode-tmp/opencode/`.
