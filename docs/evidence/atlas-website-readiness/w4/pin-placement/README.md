# Listing pin placement — lat/lng → world anchor

Status: fixed locally on `feat/first-light`; the "before" evidence is the shipped buggy package
`c81339e75688`, the "after" evidence is the rebuilt package `18dc66ff3e45`.

## Cause

`front/scripts/atlas-world-v4/build.mjs` converted a listing's lat/lng to a world anchor as
`z = +(lat − originLat) · m_lat`, but the world's own coordinate frame declares **z axis = south**
(`assets/sectors.json` → `coordinateFrame.axes: { x: "east", y: "up", z: "south" }`, and the
authoritative exporter `experiments/miniature/v4/city/offline/extract_city.py` `to_local` writes
`z = −(lat − LAT0) · m_lat`), so every listing was mirrored across the origin's northing: a listing
`d` metres north of the origin was drawn `d` metres south of it, an error of `2·d` (up to 15.7 km in
the Tulum seed). Three sign sites carried the wrong sign — `selectionAnchor`
(`build.mjs:290`, generated runtime patch), `pinAnchorFromSpec` (`build.mjs:503`, the pins
themselves) and `worldAnchorFromLngLat` (`build.mjs:1086`, the exported helper) — and the checker
`scripts/verify-atlas-w4-home.mjs:476` mirrored the same sign in its expected-position math, which
is why the suite stayed green while the product was wrong.

2D plate pins and the MapLibre map pins were never affected: they read lon/lat in their own frames
and never use `worldAnchorFromLngLat` or `mPerDeg` (grep: `mPerDeg` occurs only in
`front/src/designs/atlas/lib/world-v4/index.ts` and the `explore-client.ts` type declaration).

## Frame

| field | value |
| --- | --- |
| origin lon/lat | `-87.458228, 20.193837` |
| m/deg | `m_lon 104518.385`, `m_lat 110706.706` |
| axes | x east, y up, **z south** |
| cell / sector | 200 m / 1600 m (8×8) |
| modelled region (x, z) | x ∈ [−4800, 6400], z ∈ [−6400, 6400] |

## Result

`scripts/analyze-atlas-pin-placement.mjs` imports the shipped package's own
`worldAnchorFromLngLat`, back-projects each drawn anchor to lat/lng under the frame's own axes
(`lat = lat0 − z / m_lat`, `lng = lon0 + x / m_lon`) and compares it with the source coordinate;
land/sea comes from triangulating the world's own `sea.json` coastline. No listing in the seed
carries a precision field, so every placed pin is an unknown-precision pin: the world draws it at
its published coordinate and the panel/sheet says the location is an approximate area, never a
surveyed rooftop point.

| | before `c81339e75688` | after `18dc66ff3e45` |
| --- | --- | --- |
| Tulum listings | 145 (131 with coordinates, 14 without) | same seed |
| pins in the sea | **7** (6 inside the modelled sea; `kachava-jungla` is both in the sea and outside the modelled region) | **0** |
| mean error | 2235.4 m | 0.0 m |
| max error | 15718.3 m | 0.0 m |
| over 1 km | 92 | 0 |

The seven listings drawn into the sea under the old sign:

| Listing | source lat | source lng | old anchor (x, z) | old error (m) |
| --- | --- | --- | --- | --- |
| ekabtulum | 20.2176491 | -87.4416463 | 1733.1, 2636.2 | 5272 |
| icht | 20.2147304 | -87.4395568 | 1951.5, 2313.0 | 4626 |
| kachava-jungla | 20.2648277 | -87.3922119 | 6899.9, 7859.1 | 15718 |
| mayan-view | 20.2124289 | -87.440956 | 1805.2, 2058.2 | 4117 |
| peregrina | 20.2252113 | -87.443635 | 1525.2, 3473.3 | 6947 |
| sagrad-ha | 20.225794 | -87.4431539 | 1575.5, 3537.9 | 7076 |
| vernal | 20.2142236 | -87.4401686 | 1887.5, 2256.9 | 4514 |

Full per-listing table: [`table.md`](table.md) / [`table.json`](table.json) (after) and
[`table-before.md`](table-before.md) / [`table-before.json`](table-before.json) (before; that run
predates the rendered-lat/lng columns and keeps the anchor-pair columns it was captured with).
Every placed listing now back-projects to its source coordinate with 0.0 m error.

### Source coordinates that are themselves outside the model

Two listings have coordinates outside the packaged Tulum region. They are left at their source
coordinates — this is a coverage question, not a projection error, and moving them would invent
data:

| Listing | lat | lng | anchor (x, z) |
| --- | --- | --- | --- |
| kachava-jungla | 20.2648277 | -87.3922119 | 6899.9, −7859.1 |
| kinkax | 20.1950081 | -87.5136619 | −5793.9, −129.6 |

The 14 listings with no published coordinates are not placed at all (`akasha`, `chaanha-2`,
`meek`, `mona-vie`, `namas-tulum`, `nayal`, `neo-plus-by-areia`, `regina-tulum`, `shanti-villas`,
`siwa-elev`, `twolum`, `tzunun`, `villa-samana`, `xandria`); their selection shows the
"approximate area only" label instead of a fake exact pin.

## Stills

Same page state, same selected listing (`sagrad-ha`, lat 20.225794 / lng -87.4431539), same
camera views; SwiftShader software renders of the real page.

| view | before (buggy package) | after (fixed package) |
| --- | --- | --- |
| City | `before/city.png` — pin out over open water south of the coast | `after/city.png` — pin on the Kabuy development, roads and buildings under it |
| Neighbourhood | `before/neighbourhood.png` — same water, no ground | `after/neighbourhood.png` — pin on the street inside the development |

Reproduce with:

```
PLAYWRIGHT_REQUIRE_FROM=/home/admin/shot/ \
  node scripts/capture-atlas-pin-placement.mjs http://127.0.0.1:4402 <label> <outDir> \
  sagrad-ha "/explore?town=tulum&sort=name&page=10"
```

## Suites

| suite | result |
| --- | --- |
| `verify-atlas-w2-ssr.mjs` | 63/63 ok |
| `verify-atlas-w2-journey.mjs` | 78/78 passed, 0 failed |
| `verify-atlas-w4-home.mjs` | 213/213 passed, 0 failed |
| `verify-atlas-w3-opening.mjs` | 74/74 passed, 0 failed |
| `verify-atlas-w3-responsive.mjs` | 406/406 passed, 0 failed |

The verifier's expected anchor now mirrors the frame (`scripts/verify-atlas-w4-home.mjs:476`).
The opening and responsive lanes were already waiting for the world's press-to-engage button,
which HEAD no longer shows for a default visitor; they now open as save-data visitors so the
button exists and the press path is what is driven. The responsive desktop gesture check takes
its wheel/drag point from a visible dashboard panel's own box instead of a fixed bottom-centre
coordinate: the dashboard is side rails at 1280, so that old point is canvas, where a drag is
supposed to pan.
