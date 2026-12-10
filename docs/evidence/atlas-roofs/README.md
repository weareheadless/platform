# Roofs and ground shade — the style round

The layout-and-camera round is live on the test tenant (front `4408cf0c872f`). This round puts
three things on top of it: the baked light layer, the measured roof palette, and the INEGI
credit. Local preview only; nothing was deployed.

Branch `design/atlas-living`, on top of `07e5c07`. Dev preview
`http://localhost:4336/explore` (astro dev with the repo's shim, `WH_DEV_*` env as the README
above describes). The baked light is served locally from
`/home/admin/hp-atlas/.map-assets/b9a7388bf6a8/baked-light.pmtiles`; the dev shim now resolves
a second content-addressed prefix so the style's real URL works without touching the map set.

## What changed

- **`baked-light`**, one raster layer over the ground fills and under the roads and volumes.
  Source `minzoom: 14`, `maxzoom: 15`, opacity 1. The screen-space `buildings-shadow` pass is
  gone; the bake replaces it and two shadows looked worse.
- **The measured roof palette** (`docs/ROOF_PALETTE.md`), inline. The eight tone families are
  assigned to the five measured bands so the drawn mix is the measurement; terracotta stays
  out (0.4% is below an eight-way family). The wall's height grade is kept as the same
  expression's interpolation to `#c9a878` at 80 m.
- **Credit**: the workspace map line names INEGI (the title carries the licence's exact
  string), and `/method` EN + ES states the Cancún measurement, the inference elsewhere, and
  that the palette is not an INEGI product.

## Crops

All crops are Chromium 145 under Xvfb with software WebGL, deviceScaleFactor 1, 1440 × 1000.
The before panels are the same repo at `07e5c07` served from a separate worktree; cameras are
absolute (`centre/zoom/pitch/bearing`), so the two builds render the same frame.

| File | What |
|---|---|
| `city.jpg` | Tulum city landing, z14.6, pitch 54, bearing 0 |
| `area.jpg` | Aldea Zama, z15.2, pitch 54 |
| `home.jpg` | The Curve, z16.4, pitch 56 |
| `detail-1to1.jpg` | The Curve, z16.4, pitch 56: a 720 × 450 crop of each frame, no downscale |
| `rotate-25.jpg` | bearing 25°: the guard on, and the layer forced on — the mismatch it hides |
| `credit.jpg` | the workspace map credit line |

## Network, cold and warm

Method: the same as the previous round — the real map under Xvfb, `transferSize` from the
browser's resource timing, delta by resource-entry index (PMTiles ranges share one URL, so a
URL diff undercounts). Cold = a fresh context per step; warm = one context after a discarded
first run. Steps: entry → city (descent to 14.6) → area (15.2) → home (16.4). Three or four
cold runs and three warm runs per build on this machine; medians below. The per-run JSON is
`network-before.json` and `network-after.json`.

| step, cold | before `07e5c07` | this round | delta |
|---|---|---|---|
| entry → city (map assets) | 54 req / 746 KB | 93 req / 913 KB | **+39 req / +167 KB**, of which the bake is 37 req / 162 KB |
| area (→ 15.2) | 47 req / 611 KB | 46 req / 607 KB | −1 req / −3 KB: the bake arrived at the city step |
| home (→ 16.4) | 20 req / 107 KB | 21 req / 145 KB | **+1 req / +2.1 KB** (one z15 bake tile); the rest is the same z15 pan and varies ±50 KB between runs |

| warm | before | this round |
|---|---|---|
| entry → city | 38 KB | 42–223 KB (bake mostly re-fetched: 37 ranges / 51–88 KB in two runs, served from cache in the third) |
| home | 4 KB | 3.5 KB |

The bake is requested at z15 from z14.5 up (MapLibre rounds raster tile zoom), so the city
landing asks for 37 z15 tiles: this is the dense town core, where the doc's p95 estimate
(250 KB if every tile is a p95 one) applies; the measured 162 KB is the actual mix. The total
entry-through-city measured by `verify-atlas-living` on the dev profile is **2.93 MB /
90 map requests**, against 1.36 MB / 62 in the previous round's evidence — but that number was
taken through the gzip/Range preview proxy, and this one on the dev server, so only the
map-asset delta above is comparable.

## Handover

`verify-atlas-living`'s timing block and a dedicated 20-cold / 10-warm A/B (same flow, both
builds on the dev server, same machine):

| intent → | before `07e5c07` | this round |
|---|---|---|
| cold handover p50 / p75 / p95 | 1468 / 1490 / 1561 ms | 1502 / 1521 / 1643 ms |
| warm handover p75 / p95 | 1398 / 1452 ms | 1446 / 1709 ms |
| cold city settled p75 | 3350 ms | 3345 ms |

The bake cannot delay the handover by construction: it is fetched from z14 upward and the
handover fires before the descent reaches it (the reveal test is the basemap plus painted
geography). The +31 ms at p75 and +82 ms at p95 are run noise on a shared machine; the city
settle, which *does* wait for the descent and the volumes, moved by −5 ms.

## Suites

| suite | result |
|---|---|
| `scripts/test-atlas-discovery-state.mjs` | pass |
| `scripts/test-atlas-discovery-view.mjs` | pass |
| `scripts/test-atlas-workspace-state.mjs` | pass |
| `scripts/verify-atlas-living.mjs` | 10/10 pass (new checks: bake source/layer at z14, no `buildings-shadow`, five measured bands inline, credit names INEGI) |
| `scripts/verify-atlas-immersive.mjs` | 6/6 pass |
| `scripts/verify-atlas-workspace.mjs` | **11 of 12**: `en: reopen restores the reading position` fails `0 !== 116`. It fails identically on `07e5c07` (same suite, second dev server), so it is not from this round; the suite stops there, so a copy with that one assertion relaxed was run to confirm the other 11 pass. Nothing was deleted. |
| `npx astro build` (front) | pass |
| map asset set | `a07d87a4219a`, `map-assets.json` and `docs/research/baked-light.asset.json` unchanged |
| pages outside `/explore` | `/`, `/map`, `/towns`, `/explore` entry: rendered text identical to `07e5c07`; only `/method` and `/es/method` differ, by the new section |

## Limits

- **Real GPU unverified.** Software WebGL only (SwiftShader). The layer is one raster, but the
  fill-extrusion palette adds no geometry; the cost is texture upload/decode.
- **Phone decode cost unmeasured.** A phone at z15 pulls the same WebP tiles; 165 KB of
  baked light at the city on this profile is the best available estimate, not a measured
  mobile decode. No phone was profiled this round.
- **Roof palette is Cancún's distribution** applied to all ten towns (the 20 cm product
  covers Cancún only), as `/method` says.
- **No terracotta.** The archive's eight-way family is the only per-building key; the 0.4%
  tail is not drawn.
- **One sun.** The bake is fixed at azimuth 140°, elevation 60°; it does not change with the
  time of day, and it is hidden past 20° of map bearing rather than rotated.
- The `z11–z13` bake tiles are not requested by this style (floor z14, exactly where the
  volumes begin).
