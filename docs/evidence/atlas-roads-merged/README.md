# Roads: one street, one centreline

In Aldea Zama, Tulum, OSM maps the neighbourhood's streets as **two parallel `oneway=yes` ways**
3–26 m apart with the same name — usually no name at all. The shipped basemap tiles carry both, so
the style drew two pale ribbons with a strip of ground between them where there is one road:
`it is a data problem, not a styling one`. No paint, width or filter can collapse two geometries
into one street, so this round collapses the geometry.

Captured 2026‑12‑10 on `feat/roads-merged` (from `6c41a44`), dev preview
`http://localhost:4339`, 1440×1000, software WebGL under Xvfb. The dev map reads the rebuilt
archive through `map-assets.json` like every other map asset.

## The rule

Two line parts in one source tile collapse into one centreline when **all** of these hold:

| condition | value |
| --- | --- |
| kind | `major_road` or `minor_road` |
| oneway | both `yes` or `-1` |
| name | equal, case-insensitive; two empty names count as equal |
| gap | minimum distance 3–26 m at the corridor's latitude |
| direction | the two end-to-end directions run against each other, dot < −0.55 |
| overlap | ≥ 80 % of the shorter line has a partner within `max(1.6 × gap, 8 m)` |

The pair is resampled every 2 tile units, each sample of the longer line is matched to the nearest
sample of the shorter one (cKDTree), and the two are averaged where the distance is within 26 m.
Unmatched ends follow their own line, so a pair whose arms end at different points keeps both
ends. The result is re-simplified with Douglas–Peucker at 0.4 units (0.11 m at z15).

Tile units are converted to metres at the corridor's middle latitude (20.0°); a tile at the
north or south end of the bbox has a cosine 0.2 % away from that, so a 26 m limit is 25.9–26.1 m
in practice — under a pixel at every zoom the merge is used.

Two more rules, from the prototype in `merge_pairs.py`:

- **Exact twins** — the same geometry in one tile (< 2 m apart, > 80 % overlap, same name) — are
  dropped, keeping one. 13 across the corridor.
- **Everything else passes through unchanged**, including every feature kind that is not a
  carriageway (paths, tracks, cycleways) and every pair that fails a rule.

A merged feature keeps every source property (`kind`, `kind_detail`, `name`, `oneway`,
`min_zoom`, `sort_rank`) and adds `merged: 1`. The style does not read that flag; it is there so
a later round can tell a collapsed road from a mapped one.

## The build

| | |
| --- | --- |
| builder | `/home/admin/costa-atlas-spikes/roads/build_roads.py` (copy in this folder) |
| source | `/home/admin/costa-atlas-spikes/map3d/data/riviera-maya.pmtiles` (24,899,240 B, the site's `basemap.pmtiles` byte for byte) |
| output | `/home/admin/costa-atlas-spikes/roads/out/roads.pmtiles`, 6,665,324 B (6.4 MiB) |
| bbox | −88.5, 18.4, −86.6, 21.6 (the same constants as the height chain, `heights/common.py`) |
| zooms | z14 and z15 only, source-layer `roads`, 15,365 tiles |
| write | `mapbox_vector_tile` decode → merge → encode → gzip level 6 → `pmtiles.writer.Writer` |

The build reads the whole archive sequentially once (72,311 tiles, 0.7 s), decodes the ~15 k
corridor tiles at z14/z15, and writes a tile for every one that carries roads. Build time on this
box: **620 s**.

### Per zoom

| | z14 | z15 | both |
| --- | --- | --- | --- |
| tiles rebuilt (carry roads) | 4,201 | 11,164 | 15,365 |
| source features read | 26,807 | 43,918 | 70,725 |
| source line parts | 52,054 | 68,737 | 120,791 |
| pairs collapsed | 1,597 | 2,300 | **3,897** |
| exact twins dropped | 2 | 11 | 13 |
| features written | 27,459 | 44,651 | 72,110 |

A feature or a pair that crosses a tile edge is read and merged in both tiles (Protomaps keeps a
64-unit buffer), so these are **tile-level counts, not unique OSM ways**. In the Aldea Zama box
(−87.478, 20.185, −87.445, 20.215) there are 39 collapsed pairs at z15 and 33 at z14. The pair
gap is **10.8 m at the median** and **21.2 m at the 95th percentile**; the widest allowed is 26 m.

An example from the tile at Aldea Zama's home camera (z15/8423/14506): eleven pairs, mostly
unnamed residential — 3.5 m to 23.3 m apart, 82–100 % overlap — plus two 13.6 m and 17.2 m pairs
on Avenida Cobá.

## The style

`front/src/designs/atlas/lib/map-client.ts` registers the archive as the vector source
`roads-merged` (`minzoom 14`, `maxzoom 15`, like `heights`). The road group — every layer whose id
starts with `road`, from `road-casing-service` to `road-names` — is cloned: the shipped copy is
capped below the archive's first zoom (`maxzoom: 14`), the clone reads `roads-merged` from z14
(`minzoom: 14`, id suffixed `--merged`). A layer is visible below its `maxzoom` and from its
`minzoom`, so the two copies meet at exactly z14 and nothing is drawn twice. No colour, width or
order changed.

Below z14 the map keeps the shipped tiles unchanged: at the city and landing frames a pair is
two hairlines and merging it changes nothing, while up close two ribbons are all the eye sees.
These layers are coast-only, like the rest of the street grammar.

The archive is in the shared map asset set: `front/scripts/atlas-map/manifest.mjs` lists
`roads.pmtiles`, and `map-assets.json` was regenerated by
`node front/scripts/atlas-map/manifest.mjs --assets <dir> --write` to set hash
`bbc7fe3cb5c4` (14 files, 55.9 MB). The whole set was uploaded to R2 `wh-atlas-map` under
`/atlas-map/bbc7fe3cb5c4/` by `heights/upload_set.sh`, which puts every file with its content
type and immutable caching and reads each one back by sha256; all 14 matched. The previous set
`85525619c70a` is untouched and still serves every page that names it.

Live on `wh-test-adapter-emdash`, front `8cdd1dfc6b35` (engine `2ec18d13a7ed`): 19/19 live
smoke, and at the Aldea Zama home camera the doubled ribbons are one road. That front also
carries the camera-journey round and the roof/wall palette, because the three were rebased onto
one line before release.

## Evidence

`before` is the same page, camera and style with the `--merged` layers hidden and the shipped road
layers' zoom range restored (`setLayerZoomRange(..., 24)`): the two images differ only in which
archive the road group reads, not in how it is drawn.

| file | what |
| --- | --- |
| `aldea-zama-before.jpg` / `aldea-zama-after.jpg` | Aldea Zama home camera, z16.4 / 54°, `?city=tulum&hood=aldea%20zama`, The Curve selected |
| `aldea-detail-z16.6-before.jpg` / `-after.jpg` | the same ground, top-down z16.6, map canvas only |
| `aldea-junction-before.jpg` / `-after.jpg` | 2× crop of the roundabout above: the two ribbons into the circle become one |
| `aldea-junction-changed.png` | white where the same crop differs by more than 12 levels: only the road ribbons changed, no block or building moved |
| `aldea-detail-z15.3-before.jpg` / `-after.jpg` | top-down z15.3, where roads are still ink rather than ribbons |
| `playa-5av-before.jpg` / `playa-5av-after.jpg` | Playa del Carmen at z16.1 / 52° centred −87.0739, 20.6296 |

At the Aldea Zama home camera 0.9 % of pixels change by more than 12 levels, and the change is
exactly the doubled ribbons: in the junction crop the two parallel pale bands that ran into the
roundabout (and the green strip between them) are one band, and the street name sits on it.

## What this does not fix

- **A real divided avenue collapses too.** OSM gives no way to tell a dual carriageway with a
  median from a street that was mapped twice. Avenida Cobá at the Aldea Zama gate, Avenida Kabah,
  Luis Donaldo Colosio and the Carretera Reforma Agraria all collapse to one line. That is the
  rule working as asked, but it does remove the median from the map.
- **A pair with different names stays double.** Name equality is required, so `Calle 4` against
  `Calle 4 Sur` is left as two.
- **Only both-one-way pairs merge.** A one-way street beside a two-way one, a service lane beside
  a road, or a pair where only one way carries `oneway=yes` keeps both lines. Parking aisles and
  service ways are in scope (kind `minor_road`, detail `service`) and 280 of the 3,897 collapses
  are service ways; two aisles running opposite in one lot can be collapsed if they meet the
  numbers.
- **Pairs wider than 26 m stay double**, as do pairs whose overlap is below 80 % (a pair that
  splits around a block, or two streets that only touch at one junction).
- **Below z14 nothing changes**; z16+ is the z15 geometry stretched, as the basemap already was.
- **Tile edges.** A pair is merged inside one tile; if the other carriageway falls outside that
  tile's 64-unit buffer, that side stays a single ribbon for up to ~18 m. Two halves of the same
  pair merged in neighbouring tiles can differ by under a tile unit at the seam.
- **Exact twins with different names are not dropped** — the name check is deliberate, so a real
  pair is never deleted by the twin rule.
- **No road is added where OSM has only one carriageway.** This is a merge, not a completion.

## QA

`qa_roads.py` (copy in this folder) reads every merged z15 line and checks it against the source
tile and the building footprints:

- **off the source road:** 0 of 2,300 merged lines has a point farther than 60 tile units (17 m)
  from a source line. Every centreline is the median of its pair, within half the widest gap.
- **through a new block:** 56 of 2,300 merged lines cross a building footprint that no source road
  in the same tile crosses (14 merged lines cross a footprint the source roads also cross, which
  is bad OSM, not bad merging). The four cases inspected in detail overlap the roof by 5 to 38
  tile units (1.4 to 10.6 m), into small footprints (most under 12 × 10 m): the centreline clips
  a roadside or median building rather than running through a block. Buildings are drawn over
  roads, so in the render this reads as a road disappearing behind a roof edge.

The two checks are quantitative: no merged line leaves the road it was built from, and none cuts a
block (only short clips of small footprints). Junction continuity was checked by eye, not by a
metric: in the Aldea Zama crops above the roundabout's four arms meet as they did before, and the
two ribbons that ran into it are one band. A broader sweep for junctions where the two
carriageways end at different points (a merged line that keeps one arm's tail and stops short of
the other) was not measured; those ends are visible as a road that stops a few metres short of a
T, and none was found in the cameras captured here.

## Landed

Rebased onto the camera-journey round (`0567305`) and released as one front: the archive is
`roads.pmtiles` in the shared set **`bbc7fe3cb5c4`** (14 files, 55.9 MB, uploaded to R2
`wh-atlas-map` and read back by sha256), and front **`8cdd1dfc6b35`** carries it on
`wh-test-adapter-emdash`. Live smoke 19/19 on that front. The same front also carries the
per-house roof/wall palette (set `85525619c70a`) and the scroll journey, so the only way to see
this round alone is the layer toggle described above.

Live at the Aldea Zama home camera, `/home/admin/atlas-live-check/street-live/home.png`: the pairs
are gone from the roundabout above The Curve and from the Avenida Coba corridor, and the roads
that were two ribbons are one.
