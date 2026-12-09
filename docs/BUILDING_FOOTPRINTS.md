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
- `build_tiles2.py` — combined PMTiles writer (same layers, simplification, area floor)
- `verify2.py` — decodes z15 tiles and counts footprints in a radius
- `out2/REPORT.md` — query counts, per-town source mix, budgets
- `out2/heights.csv` — audit table for every feature

The archive is a shared map asset, not a debt: replacing it changes the asset set hash, which
must be regenerated and uploaded before the front that names it is released:

```sh
ln -sfn /home/admin/costa-atlas-spikes/heights/out2/heights.pmtiles /home/admin/hp-atlas/.map-assets/heights.pmtiles
node front/scripts/atlas-map/manifest.mjs --write --assets /home/admin/hp-atlas/.map-assets
# upload the printed set to R2 bucket wh-atlas-map under /<hash>/
```

The set shipped for this rebuild is `4c0422b8936d`; the set in production now also carries
the land-cover ground (`e3187dd6069e`, see `LAND_COVER.md`). Anything that changes the tiles
changes that hash, so a page can never mix an old style with new heights or the reverse.
