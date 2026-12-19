# Atlas plates — build report

> Superseded: the shipped set is `f0a06e909cee`, delivered as front assets under
> `/_front/atlas-plates/f0a06e909cee/` (see `front/vendor/atlas-plates/README.md`). This report
> records the earlier `0cefaf2d6d7f` render and its numbers.

Set `0cefaf2d6d7f`, base `/atlas-plates/0cefaf2d6d7f/`, from `design/atlas` (style commit
`4b44a35317e201c16a883a2ccce242eb287d56e2`), map set `14fd2d0e0ff4`, sun fixed at
`2026-12-07T12:30` (midday, azimuth 176.0–176.1°, altitude 47.1°), sea fixed at the calm
default (0.3 m / 6 s / 90°, one dot radius).

## Counts and bytes

| class | plates | largest-width AVIF max / mean | budget | all files (AVIF + WebP × 3 widths) |
| --- | --- | --- | --- | --- |
| coast | 1 | 190,860 / 190,860 B | 256,000 B | 478,015 B |
| town | 14 | 71,790 / 47,038 B | 143,360 B | 2,113,933 B |
| listing | 241 | 82,296 / 48,515 B | 122,880 B | 38,546,866 B |
| **set** | **256** | — | — | **41,666,189 B (39.74 MiB)** |

286 published listings: 241 with coordinates get their own plate, 45 without coordinates get a
metadata-only `fallback` to their town plate (e.g. `listing/xandria → town/tulum`). 1837 files
in the set (1536 images, 256 `plate.json`, 45 fallback JSON).

## Determinism

`--proof --twice` rendered coast, tulum, playa-del-carmen, bacalar, kolmena and yuum-lum twice
on fresh pages, encoded each run, and compared the **SHA-256 of the decoded pixels**: 6/6
identical, both the screenshot and the final AVIF. The final batch's `contentHash` for those
six plates equals both proof runs, so the stored images reproduce from the inputs.

## Colour samples (coast, decoded AVIF, 2560×1440)

| field | expected (design / current coast capture) | decoded | delta |
| --- | --- | --- | --- |
| sea | rgb(195,229,223) `#c3e5df` | rgb(194,228,222) | 1 |
| land / jungle | rgb(212,227,200) `#d4e3c8` | rgb(211,226,200) | 1 |
| earth | rgb(248,241,227) `#f8f1e3` | rgb(247,240,225) | 2 |
| fog / sky base | rgb(250,246,238) `#faf6ee` | rgb(249,245,238) | 1 |

The source PNG is exact (the AVIF delta is the lossy encode, ≤2/255).

## Ground and horizon (coast)

- Empty basemap at the left/right edge below the horizon: **0 px** (rows 30–99%).
- Horizon arc: **23.3% – 27.9%** from the top (target 22–28%).
- No trapezoid, no disc edge: the map fills the frame; the sky arc is the design's own
  `M0,100 C28,78 72,78 100,100` at 28% height.

## Coordinate matrix — `listing/kolmena`

Camera: centre `[-87.104733, 20.622293]`, z13.7, pitch 68, bearing −14, 1600×1000.

`affine` (lon/lat → px; exact at the centre, ≤2 px inside ±0.002°):

```
x = 18364.667765·lng + 4892.421603·lat + 1499556.529592
y =  1715.258386·lng - 7350.692138·lat +  301495.252240
```

At the centre this gives (799.999, 500.001); max residual 0.95 px, rms 0.38 px over 121
samples. The exact projective map for beams anywhere in the plate is the homography (max
residual 0.03 px over ±0.0338°):

```
[ 16100.253275  14594.480551  1102236.611555
   300.148189   -1286.402445   53172.888363
    -2.830184      12.127886    -495.627278 ]
```

Every plate's `plate.json` carries both, plus the camera, pixel sizes, attribution, style
commit, sun/sea and content hash.

## Proof shots

`shots/plates/` (AVIF + JPG, largest width):

- `coast-coast.*`
- `town-tulum.*`
- `town-playa-del-carmen.*`
- `town-bacalar.*`
- `listing-kolmena.*` (has coordinates)
- `listing-yuum-lum.*` (expired / no price)
- `listing-xandria-fallback-tulum.*` (no coordinates → its town plate)

## One deviation, stated

The coast is rendered at **z10.2, not 9.4**. At 2560 px the 9.4 camera spans 2.66° while the
shared basemap extract is 1.9° wide, leaving 200–600 px of empty basemap at the sides. z10.2 is
the same ground field as the design's 1440-wide coast capture (1.5°) at 1.78× the pixels, and
the ground reaches every edge. Listings/towns use z13.7 (the design's city camera), not z13,
because the heights layer's own minzoom is 13.2: at z13 no building would render.
