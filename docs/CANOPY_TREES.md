# Canopy trees

`trees.bin` + `trees.index.json` are the real tree inventory for the Atlas jungle: every tree is a
canopy-height maximum from a satellite survey, not a painted texture. They are their **own
content-addressed pair**, not members of the map asset set, so the set hash does not move.

This is Phase 1a of `docs/ATLAS_ALIVE_PLAN.md`. The renderer (Phase 1b) is not built yet; this
file records the data so the renderer can trust it.

## Source and licence

- **Dataset:** High Resolution Canopy Height Maps by WRI and Meta.
- **Registry:** https://registry.opendata.aws/dataforgood-fb-forests/
- **Licence:** [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) — verified 2026-12-12
  from the AWS Open Data registry entry and by listing the bucket; compatible, build proceeded.
- **Bucket:** `arn:aws:s3:::dataforgood-fb-data/forests/v1/alsgedi_global_v6_float/`, us-east-1,
  files `chm/<z9 quadkey>.tif`.
- **Attribution to carry** (map credit and `/method`): "High Resolution Canopy Height Maps by WRI
  and Meta (CC BY 4.0); source imagery for CHM © 2016 Maxar".

The sheets are GeoTIFFs but **not Cloud-Optimized** (`tiled: false`, one 64 KB row per range
read), 65,536² px, uint8 metres, EPSG:3857, 1.1943 m/px. The build downloads the six covering
sheets (2.23 GB) once. Value `0` means no canopy.

## Extent

The same 14 town points and 8 km squares as `tools/canopy-grain/build.py`, union 3,267 km².
A tile carries trees only inside the squares, so the tree tiles stop at 8 km while the grain
continues to ~12.8 km. 701 z14 tiles intersect; 410 hold trees.

## Method

1. Resample each z14 tile to a 1.0 m EPSG:3857 grid with 4 px margin.
2. Gaussian smooth, σ = 1 m.
3. **Weak local maxima ≥ 3 m, then exact 3 m greedy non-maximum suppression** (tallest wins,
   ties by raster order, computed over the padded tile so tile edges do not matter).
   The source is terraced in 1 m steps over 4–12 m blocks, so the plan's literal "one maximum per
   terrace" gives 15 trees/ha — far too sparse. The NMS rule gives 39 trees/ha in dense jungle.
   16.5 % of candidates survive.
4. Drop trees inside a building footprint (z15 `buildings` layer of
   `heights/out6/heights.pmtiles`) or within 2 m of a road centreline (`roads.pmtiles`).
   This removes 0.36 % / 0.25 % of in-square trees: the canopy model already reads low over roofs
   and asphalt.
5. Crown radius `r = clamp(0.25·h + 0.8, 1.5, 7)` m. Height in decimetres (u8).
6. Seed = splitmix64 of the position quantised to 0.1 m, low byte. No build-to-build randomness.

### Container

8 bytes per tree, flat concatenation:

```
<HHBBBB   x u16, y u16, h_dm u8, r_dm u8, seed u8, pad u8
```

Tile-local, z14 extent **8192** → **0.2986 m/unit**. `trees.index.json` maps `"14/tx/ty"` to
`{o, n, max_h}`; byte ranges are contiguous and cover the file exactly. Records within a tile are
sorted **height descending, then seed ascending**, so drawing the first N of a tile draws the N
tallest — a pure prefix cut. The client range-requests `[o, o + min(n, N)·8)`.

## Counts

7,181,967 surveyed trees, 54.8 MiB. Per town (nearest point; squares overlap): puerto-aventuras
1.73 M, playa 822 k, tulum 777 k, cozumel 720 k, cancun 605 k, tulum-country 592 k, bacalar 494 k,
puerto-morelos 382 k, tankah 373 k, chemuyil 352 k, mahahual 264 k, holbox 57 k, isla-mujeres
8.2 k, soliman 2.2 k.

Survey density 15 trees/ha in the median tile, 39/ha in dense jungle. **Crown coverage p50 4.1 %,
p95 28.4 %** of the ground: at this crown rule the jungle reads as scattered crowns over the
grain, not a closed canopy. A denser look is a crown-radius or density decision, not a data bug.

## The fill pass (closed canopy, 2026-12-13)

The rasters show closed jungle over the towns while the survey reads low over roofs and urban
fabric, so the shipped pair appends **procedural crowns** to the same arrays: 1,230,312 of them
(8,412,279 records in total), on a seeded ~5 m grid where WorldCover is tree, shrub or grass, the
smoothed survey density is under 25 trees/ha, the local total is under a 32-44 trees/ha noise
target, and the point is outside footprints (2 m margin), roads (2 m) and sand/water (4 m). Height
4-8 m from the same noise, radius by the formula above, seed splitmix64 of the 0.1 m position.
Caps: 2.5 M additions, 90 MB — neither hit (1.23 M, 67.3 MB).

Closed-canopy share of tree-class ground rises per town, e.g. bacalar 46.8 → 77.6 %, cancun
53.9 → 77.3 %, tulum 65.7 → 71.7 %; the full table, the filter evidence and the two proof
drawings are in `docs/evidence/atlas-canopy-fill/`. Spacing re-checked on the shipped pair
(`check-spacing.py` there): 16 fill-to-fill pairs sit under 5 m in 1,230,305 placements, closest
4.777 m — a 0.223 m shortfall inside the 0.2986 m record quantisation, so no rebuild is needed. At
the close pose the renderer draws 33,331 instances / 1 draw / 617,288 B of prefix.

The fill is data only: the renderer takes the pair by URL. Its terrain has no surveyed height, so
below the z14.5 crown fade-in there is still nothing — that is the impostor LOD's job.

## Bytes and the cold-view budget

| per tile | p50 | p95 | max |
|---|---:|---:|---:|
| full density | 73 KB | 485 KB | 1.22 MB |

Full density is **over budget** (31 % of tiles > 150 KB). Because the prefix cut is free, the
renderer thins by fetch size:

| fetch cap | 6 tiles p50 / p95 | 12 tiles p50 / p95 |
|---|---|---|
| first 10,000 | 304 / 424 KB | 597 / 775 KB |
| first 5,000 | 171 / 234 KB | **345 / 428 KB** |
| first 2,000 | 78 / 94 KB | **152 / 180 KB** |

5,000/tile fits the 600 KB cold budget at an area view; 2,000 is comfortable. Use `N(z)` to go
from 2,000 at the z14.5 fade-in to 5,000+ near z17. If finer control is ever needed, a z15
sub-tile index (~53 % of the bytes for a 4 km view) or a 6-byte record (−25 %) are the documented
next levers, in `/home/admin/costa-atlas-spikes/trees/REPORT.md`.

## The Tulum OSM check: not met, source-limited

The plan's sanity check asked whether Tulum's 146 mapped single trees coincide with an extracted
tree within 4 m. **11.0 % do.** The source's own ceiling is 41.1 %: at those positions the CHM
reads p50 0.4 m, and only 41 % have ≥3 m anywhere within 4 m. Tulum's mapped trees are street and
garden trees that a 1 m canopy model does not resolve. Matches that happen are tight (median
2.66 m). This is a source limitation with a measured ceiling, not a filter failure; in continuous
jungle the same rule yields the 39 trees/ha above.

## Assets

| file | bytes | sha256 |
|---|---:|---|
| `trees.bin` | 67,298,232 | `9e1c84b17c90…` |
| `trees.index.json` | 49,316 | `3ae481027e0a…` |

- URL prefix: `/atlas-map/a462a1a40b5c/` → `trees.bin`, `trees.index.json`
- The previous surveyed-only pair (`2b8e9b70bd0a`, 7,181,967 trees) remains in the bucket; the
  fill pair of 2026-12-13 supersedes it in `map-client.ts` (`bdc4787`).
- Pair fingerprint: first 12 hex of `sha256("trees.bin:<sha> trees.index.json:<sha>")`; both files
  share the prefix so an index can never pair with a different container.
- Uploaded and read back by digest on 2026-12-12 (`upload.sh` in the build folder).
- Builder: `/home/admin/costa-atlas-spikes/trees/build_trees.py`; verification:
  `verify_trees.py` (records, ranges, order, radius, closest pair, footprint/road clearance).

## Not done

- Renderer (`trees-layer.mjs`), clock `trees` keyframes, contact discs, grain fade — Phase 1b.
- Attribution lines on the map credit and `/method` (EN + ES).
