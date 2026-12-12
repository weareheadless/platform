# Sun shadows for the Atlas map

`shadows.bin` + `shadows.index.json` are the runtime building shadows for the living map: one
convex hull per merged building-footprint part, stored on the z16 grid, which the client projects
along the live sun. They are real geometry from the heights archive, not a baked raster and not a
painted texture, so the shadows turn with the clock instead of freezing one time of day.

Both files are members of the shared immutable map asset set, beside the basemap, heights, roads,
roofmesh and roofs. Adding them changed the set hash from `05cecf2c4f1a` to **`14cb526d9801`**;
the old prefix is untouched and does not contain these files.

| file | bytes | sha256 |
|---|---:|---|
| `shadows.bin` | 7,869,338 | `c725a20706df70b5779c6af1493c3f84e0482589cb504a61b5f9720ca7dfb764` |
| `shadows.index.json` | 123,938 | `0ed7033939f1ce29c4b96bae22c815b48fe4187fbbd352a543294f9fb8db3daf` |

Pair fingerprint: `sha256("shadows.bin:<sha> shadows.index.json:<sha>")[:12]` =
**`55fe76c54dd0`**.

## URL

Set-relative base: **`/atlas-map/14cb526d9801/`**

- `/atlas-map/14cb526d9801/shadows.bin`
- `/atlas-map/14cb526d9801/shadows.index.json`

Verified on the public test adapter on 2026-12-12:
`https://wh-test-adapter-emdash.weareheadless.site/atlas-map/14cb526d9801/` — both files HTTP
`200`, exact byte length and a matching sha256. The upload read every object back by digest;
the whole set is content-addressed, so a front that names this hash gets exactly these bytes.

## Format

Little-endian, flat concatenation, no file header; the index describes the container:

```
record := <B h_half> <B n> ( <H x> <H y> ) × n
```

| field | type | meaning |
|---|---|---|
| `h_half` | u8 | height in **half-metres**: `h = value / 2` (0–127.5 m) |
| `n` | u8 | hull vertices, 3–28 observed |
| `x`, `y` | u16 ×2 | tile-local, 0…2048 = the tile edge; x east, y south |

- **Grid:** z16, extent 2048, tile edge 611.496 Mercator m, **0.2985821 Mercator m per unit**
  (0.280196 real m at 20.2116°N). Heights are half-metres, not decimetres: a u8 decimetre field
  would cap at 25.5 m while the archive reaches 112 m. Nothing is clamped.
- **Geometry:** convex hull of one merged footprint part, strictly convex, positive shoelace in
  `(x east, y south)`. A hull that crosses a tile edge is clipped and stored in every tile it
  overlaps, so fetching both tiles reconstructs the footprint.
- **Index:** `tiles` is a list of `[tx, ty, o, b, n, hmax]` sorted by `(ty, tx)`, where `o`/`b`
  are the byte offset/length, `n` the record count and `hmax` the tile's max stored half-metre
  height. Ranges are contiguous and cover the file exactly: 3,906 tiles, 403,297 records,
  `sum(b) = 7,869,338`.
- **Client offset:** the shadow of a point is displaced along the sun by
  `(h_m / tan(elevation)) / (0.2985821 · cos(lat))` **tile units**. The hull and the offset use
  the same unit, so no second scale is needed.

## LOD order

Per tile, records are sorted by stored volume, descending:

```
score = h_half × floor(a2 / 2)          # a2 = twice the signed hull area
key   = (-score, round(cx×16), round(cy×16))
```

`h × area` is proportional to building volume, so the first records are the tall, bulky buildings
with the longest, most visible shadows. All keys are integers computed after quantisation, so a
rebuild reproduces the exact byte order. A byte-prefix cut lands on a record boundary; at the
proof frames a **60 % byte prefix keeps 61 % of the polygons and 87–90 % of the shadow area**,
because the cut removes small short shadows first.

## Fetch budget (published bytes)

Deterministic window centred on **-87.4619, 20.1986**, using the same frame rule as the spike's
`measure_fetch.py` (a 1200 m and a 4200 m box around that centre, every z16 tile the box
intersects). Bytes are the sum of the published per-tile lengths, with the 60 % cut applied at a
record boundary inside each tile:

| frame | tiles present / needed | full | 60 % prefix |
|---|---|---:|---:|
| 1.2 km z16.3 screen | 9 / 9 | **54,854 B** (53.6 KiB) | **32,996 B** (32.2 KiB) |
| 4.2 km area view | 56 / 64 | **376,316 B** (367.5 KiB) | **226,248 B** (220.9 KiB) |

The index is 123,938 B (gzip −9 38,173 B) and is fetched once and cached; counted cold with it,
the same two frames are 178,792 B and 350,186 B. For comparison, the spike's random-position p50
/ p95 are 20 / 119 KB at 1.2 km and 159 / 607 KB at 4.2 km full (96 / 365 KB at 60 %); this window
sits inside those p95s, and the 4.2 km full fetch is under 400 KB here.

## Attribution

Built from `heights.pmtiles` (z15 `buildings` layer), the same archive the map draws its volumes
from: OpenStreetMap (ODbL), Google Open Buildings 2.5D Temporal (CC BY 4.0), GHSL (CC BY 4.0) and
Overture Maps footprints. **The existing map attribution is unchanged** — the heights credit the
map already carries covers this derived geometry; no new credit line is required.

## Rebuild

The spike's exact commands:

```sh
cd /home/admin/costa-atlas-spikes/shadows

# the shipped z16 asset (~2 min)
python3 build_shadows.py                 # -> shadows.bin + shadows.index.json

# structure, ranges, LOD order and source coverage (~2 min, writes verify.log)
python3 verify_shadows.py

# sha256s and the pair fingerprint -> SHA256SUMS, PAIR
sh digest.sh
```

Then publish it into the set (the binaries are uploaded, never committed):

```sh
cp shadows.bin shadows.index.json /home/admin/.cache/opencode-tmp/opencode/street-assets/
cd /home/admin/hp-atlas-living-light
node front/scripts/atlas-map/manifest.mjs --write \
  --assets /home/admin/.cache/opencode-tmp/opencode/street-assets
sh /home/admin/costa-atlas-spikes/heights/upload_set.sh <new-hash> \
  /home/admin/.cache/opencode-tmp/opencode/street-assets \
  front/src/designs/atlas/map-assets.json
```

## What it is not

The hulls overfill concave footprints and fill courtyards (the measured worst is +12.8 % of the
true shadow on one L-shaped building); they are ground silhouettes only, with no roof or wall
receivers. `hmax` is the max stored half-metre value, a bound rather than the exact source height.
Those are renderer/look decisions, not data errors; the full measurements are in
`/home/admin/costa-atlas-spikes/shadows/REPORT.md`.
