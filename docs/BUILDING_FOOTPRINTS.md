# Building footprints and heights: what the map extrudes

`heights.pmtiles` is the archive behind every `fill-extrusion` on the site. This note records
what is in it, where it came from, and how to rebuild it. The measurements that led to the
current style (which heights look wrong and why) stay in `ATLAS_MAP_ART_PASS.md`; that file
describes the **OSM-only** archive and is kept as the historical argument.

## What changed (2026-12-09)

The original archive was built from OpenStreetMap footprints only: 110,742 features, 94.6%
with a real height. In the fast-growing parts of Tulum — Aldea Zama, La Veleta, Region 15,
where the newest listings sit — OSM has almost no buildings: **12 within 600 m** of the Xacte
site, against 571 Overture polygons and hundreds of visible buildings on 2023 imagery. A
selected home therefore stood on ground the map drew as empty jungle, and the user read that
as "most houses are not 3D".

The archive now keeps every OSM footprint exactly as it was and adds Overture footprints where
OSM has none, in the ten towns that carry listings:

| | Before | After |
|---|---|---|
| Unique footprints | 110,742 | 393,212 |
| Archive | 2.57 MB | 8.72 MB |
| Footprints within 600 m of Xacte (z15) | 12 | 424 |
| z15 tile p95 (gzip) | 1.4 KB mean | 20,336 B p95 |

## Roof tone and the zooms below the street (2026-12-09, second pass)

Two things were added after the first rebuild, both aimed at the same complaint: from a town's
scale the map looked like a pale patch, and up close every volume was a white cube.

**`tone`, 0-7, on every footprint.** A roof family, not a colour: two thirds of the value comes
from a ~180 m cell and one third from the building's own centroid, so a street tends to share a
family and a block is never one flat colour. Keyed on the centroid, so a building keeps its tone
in every tile and at every zoom. The palette lives in the style (`ROOF` in `map-client.ts`), is
weighted the way a town is — five pale stucco/cream/sand/concrete tones, terracotta as the
accent — and can be retuned without touching the tiles.

**z12.** The archive now starts at z12 (min area 300 m²; z13 150 m², z14 60 m², z15 0 m²), and
the style's `heights` source declares `minzoom: 12`. Without both, the city arrival at z12.4
requested z12 tiles that did not exist and the town had no roofs at all until z13. The archive
is 11.38 MB (z12 adds ~0.6 MB).

| | Before this pass | After |
|---|---|---|
| Archive | 8.72 MB | 11.38 MB |
| Zooms stored | 13-15 | 12-15 |
| z13 tile p95 (gzip) | 13.0 KB | 30.8 KB |
| z14 tile p95 (gzip) | 22.0 KB | 30.3 KB |

The style draws those footprints three ways: a warm wash at city scale (12.4-14.2), a flat roof
fill that hands over to the extrusion (12.2-14.6), and a translated dark copy under both that
reads as a cast shadow (12-17.4). The layers are described in `MAP_ART.md`.

Rural corridor outside those towns stays OSM-only on purpose: it has no listings, and sampling
Overture across the whole coast would cost ~90 min of raster reads for geometry nobody reads.

## Provenance

| Source | Use | Licence |
|---|---|---|
| OpenStreetMap | footprints outside the ten towns; every `height` / `building:levels` tag | ODbL |
| Overture Maps `2026-11-18.0` buildings | footprints where OSM has none (Google Open Buildings + Microsoft ML Buildings) | CDLA-Permissive-2.0 |
| Google Open Buildings 2.5D Temporal 2023 | per-footprint height: p75 of the height band where presence > 0.5, per-area correction and cap | CC BY 4.0 |
| GHSL ANBH 2018 | 100 m cell floor value where Open Buildings has no pixels | CC BY 4.0 |
| Catalogue floors | stated floors × 3.2 m, gated to records whose floors are published | — |

Overture rows that already name an OSM record, or whose centroid is within 4 m of an OSM
footprint at a similar area, are dropped: the OSM geometry and height stay authoritative.
Footprints under 15 m² are left out at every zoom.

The height `source` vocabulary in the tiles is unchanged (`ob25d`, `ghsl`, `osm_levels`,
`osm_height`, `catalog`, `default`), so the style needs no new branch. Overture provenance is
carried in the audit ids (`overture:<id>`).

## Rebuild

The build scripts and the full report live outside the repository, in
`/home/admin/costa-atlas-spikes/heights`:

- `overture_add.py` — pinned Overture release query, duplicate filtering, height chain
- `build_tiles2.py` — combined PMTiles writer (same layers, tone, simplification, area floor)
- `verify2.py` — decodes z15 tiles and counts footprints in a radius
- `out2/REPORT.md` — query counts, per-town source mix, budgets
- `out2/heights.csv` — audit table for every feature

## Per-footprint roof and wall keys (2026-12-10)

The style cannot hash a per-building key out of a tile: every feature `id` is 0 and the heights
are quantised (most houses are exactly 2.9 m), so any runtime hash collides. Two integer
properties are written into the archive instead, on every feature of the `buildings` layer:

| Property | Range | Meaning |
|---|---|---|
| `roof` | 0-255 | this house's point on the measured roof ramp; **255 is the terracotta tail** |
| `wall` | 0-255 | this house's point on the warm stucco wall ramp (independent seed) |

Both come from a hash of the footprint's **own centroid in absolute lon/lat**, rounded to
1e-6° (~0.11 m), with two seeds. `roof` is flat over 0-249 and the top 0.4% is 255: the measured
share of genuinely orange roofs is 0.4% and 1/256 is 0.39%, so the tail is reserved rather than
taken out of the ramp.

The archive is not rebuilt: `roofwall.py` post-processes each MVT tile at the protobuf level and
re-emits the geometry bytes, the feature order and `height`/`source`/`tone` unchanged, adding two
tags plus their key/value entries. A footprint that a tile edge clips into two fragments has two
different clipped centroids, and the same building is stored again at every zoom with a different
simplification, so the key is taken per *building*: fragments are merged across the shared tile
edge (their clip intervals, height, source and tone have to agree), the merged footprint's
centroid is hashed once, and z12-z14 inherit the z15 footprint's value by bbox + height match.
The check pass reopens the written archive and verifies every feature has both keys, the ramp is
flat (χ² 267 on 249 dof over 389,554 z15 footprints), the 255 tail is 0.397%, no footprint has
fragments with different values, feature count / geometry / `height` / `source` / `tone` are
unchanged from the source, and `roof`/`wall` are uncorrelated (r = -0.003).

```sh
python3 roofwall.py --in out5/heights.pmtiles --out out6/heights.pmtiles
python3 roofwall.py --check out5/heights.pmtiles out6/heights.pmtiles
```

The archive grew from 11.38 MB to 15.47 MB (two properties on every one of 742,950 tile
features). `out5/` is untouched; the round that introduced the keys published `out6/` as the new
set `85525619c70a`.

The archive is a shared map asset, not a debt: replacing it changes the asset set hash, which
must be regenerated and uploaded before the front that names it is released:

```sh
ln -sfn /home/admin/costa-atlas-spikes/heights/out6/heights.pmtiles /home/admin/hp-atlas/.map-assets/heights.pmtiles
node front/scripts/atlas-map/manifest.mjs --write --assets /home/admin/hp-atlas/.map-assets
sh /home/admin/costa-atlas-spikes/heights/upload_set.sh <hash> /home/admin/hp-atlas/.map-assets \
  front/src/designs/atlas/map-assets.json     # put + read back + sha256 per file
```

`upload_set.sh` uploads every file of the set under `/atlas-map/<hash>/` with immutable caching
and reads each one back to compare its sha256. It never rewrites an older prefix. The set in
production is `a07d87a4219a` and is untouched; the round that added `roof`/`wall` published
`85525619c70a` beside it. Anything that changes the tiles changes the set hash, so a page can
never mix an old style with new heights or the reverse.
