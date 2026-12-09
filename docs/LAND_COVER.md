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

The set shipped with this layer is `e3187dd6069e`.

## Not covered

The town and listing plates on `/towns` (still images rendered by
`front/scripts/atlas-plates/plate-style.js`) still draw the old blank ground. They are a
separate, unshipped surface and need the same class colours and the same source before they
match.
