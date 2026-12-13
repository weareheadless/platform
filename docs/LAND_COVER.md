# The ground: land cover for the workspace map

`landcover.pmtiles` is the ground under every layer on `/explore`. It exists because the map
used to paint vegetation only where OpenStreetMap carries a `landuse` polygon, and OSM has
almost none across the Yucatán: Protomaps' own landcover layer stops at z7, so everything
unsurveyed was the bare earth colour. That read as blank paper between the towns, and when it
was papered over with a green texture the beach turned green with it.

The ground is now a real classification, so the map can be checked against the place.

## Source

| | |
|---|---|
| Product | ESA WorldCover 10 m 2021 v200 |
| Tiles | `ESA_WorldCover_10m_2021_v200_{N18W090,N18W087,N21W090,N21W087}_Map.tif` |
| Resolution | 10 m |
| Licence | CC BY 4.0 — attribution: "© ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA" |
| Access | public S3, `esa-worldcover.s3.eu-central-1.amazonaws.com`, no key |

Classes kept as colour: tree cover, shrubland, grassland, cropland, built-up, bare/sparse
(sand), water, herbaceous wetland, mangroves. Snow and moss never occur in the corridor and
fall back to tree.

**The class colour is the ground's final colour (R6).** The style draws this archive at
identity — the clock's `landcover` group is `max 1, min 0`, no contrast, no saturation — so a
class hex is what that class measures on the frame. One uniform scale cannot do the job: it can
take the jungle down or keep the town pale, never both (built-up and tree cover are within one
L\* of each other in ESA's own colours). So the palette lives here and nowhere else.

| class | hex | sRGB | CIELAB |
|---|---|---|---|
| tree cover | `#464c2c` | 70, 76, 44 | L\* 31.0, a\* -8.5, b\* 18.2 |
| shrubland | `#55573b` | 85, 87, 59 | L\* 36.1, a\* -6.0, b\* 16.1 |
| grassland | `#656344` | 101, 99, 68 | L\* 41.4, a\* -4.6, b\* 17.9 |
| cropland | `#716d4c` | 113, 109, 76 | L\* 45.6, a\* -4.1, b\* 19.0 |
| built-up | `#d0c5b6` | 208, 197, 182 | L\* 80.0, a\* 1.3, b\* 8.9 |
| bare / sparse | `#dbcfba` | 219, 207, 186 | L\* 83.6, a\* 0.7, b\* 11.9 |
| herbaceous wetland | `#585c44` | 88, 92, 68 | L\* 38.1, a\* -6.2, b\* 13.3 |
| mangroves | `#4c503a` | 76, 80, 58 | L\* 33.1, a\* -6.0, b\* 12.5 |
| water | `#8ecbd0` | 142, 203, 208 | the vector water layer's colour |

Tree cover is deep olive jungle — not mint, not black — and built-up is warm pale sand, the
reference's town fabric: lighter than every vegetation class, cooler than bare so a town cannot
read as a beach, and far from the clay it was before R6 (which read as a rust-red patch at the
coast pose). The classes stay ordered by lightness, so the mosaic still reads as land.

Water is painted rather than left transparent, in the same colour as the vector water layer:
WorldCover fills lagoons and cenotes OSM has not mapped, so a lagoon is water whether or not
anyone drew it.

## The archive

- z9–z13, 256 px raster tiles, lossless WebP, **9.6 MB**, 4,608 tiles addressed.
- All-water tiles are rendered flat, so they are byte-identical and the ocean dedupes to one
  entry instead of ~1,400.
- A coarse grain (±4.6 luminance on 8 px cells) is keyed on *global* cell coordinates, so it
  continues across tile edges instead of restarting every 256 px. It makes a class a surface
  rather than a flat wash, and it costs ~1 KB a tile in WebP.
- The corridor is the map's own frame: −88.5 … −86.6, 18.4 … 21.6. Outside it the earth fill
  is the fallback and is matched to the tree class.

Above z13 the raster is overzoomed (z16 is 8×), which reads as a soft ground under buildings,
roads and pins — deliberately, because the alternative is a 40 MB archive of ground nobody
looks at directly.

The style reads the archive through **two sources**. `landcover-coarse` (z9) is drawn at every
zoom under the fine one, so the first frame has ground within a couple of requests instead of
waiting for the forty a z12 screen needs; `landcover` (z13) takes over from 13.4 and is the
ground from 14.2 up. Same file, same classes, two levels of detail. At the coast pose (z13.2)
the coarse z9 tile is what paints, overzoomed 18× — that flatness is why its ground texture is
6.5 L\* sd against the reference's 10.6 (`docs/evidence/atlas-ground/README.md`).

## Rebuild

```sh
cd /home/admin/costa-atlas-spikes/landcover
python3 build_landcover.py                      # ~5 min, writes out/landcover.pmtiles
ln -sfn $PWD/out/landcover.pmtiles /home/admin/hp-atlas/.map-assets/landcover.pmtiles
node /home/admin/hp-atlas-living/front/scripts/atlas-map/manifest.mjs --write --assets /home/admin/hp-atlas/.map-assets
# copy the set out of the symlinks, then upload every file to R2 bucket wh-atlas-map under /<hash>/
```

`landcover.pmtiles` is a member of the shared map asset set, so changing it changes the set
hash: the whole set is uploaded under the new hash and the front that names it is released
after. A page must never mix an old style with a new ground.

The set shipped with this layer is `857163f0c0d1` (R6: the class colours above, built-up pale
sand, tree cover deep olive — 9.62 MB, the same 4,608 tiles). The R4+R5 set was `14cb526d9801`
(built-up warm clay; one scale in the clock) and the earlier one `a07d87a4219a`.

The clock no longer scales this archive: `landcover` in `clock.mjs` is the identity map
(`max 1, min 0, contrast 0, saturation 0`), and the vector greens that sit over the raster fade
out above z12.9, so from the area view up the ground is exactly the classes above.

## Not covered

The town and listing plates on `/towns` (still images rendered by
`front/scripts/atlas-plates/plate-style.js`) still draw the old blank ground. They are a
separate, unshipped surface and need the same class colours and the same source before they
match.
