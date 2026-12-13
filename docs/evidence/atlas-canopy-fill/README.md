# Canopy fill: closed jungle where the survey sees none

The round: the reference's close frame is a jungle with buildings in it; ours had crowns only
outside the town, because the canopy-height survey reads low over roofs and asphalt. This round
fills the gaps procedurally — where ESA WorldCover says tree, shrub or grass and the survey's own
density is under 25 trees/ha — into the **same 8-byte record**, so the renderer takes only a new
URL. No layer, source, zoom range or shader changed.

| | before | after |
|---|---|---|
| pair | `2b8e9b70bd0a` | `a462a1a40b5c` |
| trees | 7,181,967 real | 7,181,967 real + 1,230,312 fill = 8,412,279 |
| `trees.bin` | 57,455,736 B | 67,298,232 B |
| `trees.index.json` | 52,547 B | 49,316 B |

The URL swap is commit `bdc4787` (`map-client.ts` `TREES` only). Both files were uploaded to R2
`wh-atlas-map/a462a1a40b5c/` and read back by digest before the commit; the local dev server
serves the same prefix from `street-assets/a462a1a40b5c/`.

The build is documented in `REPORT-FILL.md` (copied from the builder's folder): per-town real /
fill / total, trees per ha, closed-canopy share before and after, caps and the filter evidence.
Aggregate: filled share 1.23 M under the 2.5 M cap, 67.3 MB under the 90 MB cap — neither cap
hit. 4 m from sand/water, footprints and roads; 5 m fill-to-fill spacing.

**Spacing:** `check-spacing.py` (this folder) re-derives the fill placements from the shipped pair —
a record counts as a placement only if it is absent from the whole surveyed archive, with the
index's **byte** offsets — and finds **16 placement-to-placement pairs under 5 m in 1,230,305
placements, closest 4.777 m**, matching the builder's own report. The 0.223 m shortfall is inside
the record's 0.2986 m quantisation (up to 0.42 m on a diagonal), i.e. these pairs are as close as
the 16-bit container can represent a nominally 5 m-spaced placement; no rebuild is justified.

## Stills

`fill-colour-01-close.jpg`, `fill-look-01-close.jpg`, `fill-colour-02-coast.jpg`,
`fill-look-02-coast.jpg`: the two day poses (01: -87.4619, 20.1986, z16.3 / 70 / 100.68;
02: -87.443, 20.185, z13.2 / 60 / 100), 1440x900, `.ca-map` frame 1440x833, the palette rounds'
instrument (`capture-fill.mjs`, this folder). `fill-fill.json` is the camera and the tree layer's
own stats per pose.

The close frame now reads as canopy between and around the houses; the coast frame is unchanged,
because the crown layer draws nothing below z14.5 (`treesPerTile()` returns 0): crowns at that
zoom need the impostor LOD, not more data.

## Cost at the close pose

| | R3 (`2b8e…`) | this pair (`a462…`) |
|---|---:|---:|
| instances | 33,993 | 33,331 |
| draws | 1 | 1 |
| prefix demand (`requestedBytes`) | 565,272 B | 617,288 B |
| bytes read (`bytes`) | 565,272 B | 848,952 B |

+52,016 B demanded per frame at z16.3 (+9.2 %); the map asset set hash does not move and no tile
request is added. Zero instances and zero draws at the coast pose in both rounds.

`fill-close.png` / `fill-coast.png` are the archive-only proof drawings (real green, fill amber).
One console 404 in the look pass is the pre-existing missing `atlas-plates/.../plate-2560.avif`,
not this round.

## The finish-line instrument at pose 01

`compare/` is `scripts/compare-art-reference.mjs --poses 01 --skip-motion` (colour pass,
`?miniature=off`) against the previous round's numbers (`atlas-ground/compare-r6b`):

| metric | ref | before (`2b8e…`) | after (`a462…`) | tolerance | verdict |
|---|---:|---:|---:|---|---|
| V1.whole | 0 | 10.99 | 10.99 | ≤ 10 | FAIL |
| V1.ground | 0 | 11.05 | 12.00 | ≤ 12 | FAIL (0.003 over) |
| V1.buildings | 0 | 16.32 | 16.26 | ≤ 12 | FAIL |
| V1.sea | 0 | 11.02 | 10.95 | ≤ 12 | PASS |
| V2.L | 43.68 | 52.62 | 50.88 | ±5 | FAIL (−7.2) |
| V2.a | −0.34 | −5.13 | −6.85 | ±3 | FAIL |
| V2.b | 23.69 | 15.77 | 15.87 | ±4 | FAIL |
| V4.shadow_share | 11.86 | 10.40 | 10.88 | ±30 % | PASS |
| V5.green_share | 64.42 | 79.66 | 82.21 | ±8 pts | FAIL |
| V5.texture | 7.71 | 8.31 | 8.82 | ±25 % | PASS |
| V6.grey_share | 0.59 | 2.04 | 2.03 | ≤ 3 | PASS |

The fill moves the frame toward the reference where the stills say it should (canopy in the town,
L* 50.9 from 52.6, shadows closer) and it adds green, which V5 already read high — the crown
colour is the raster's dark olive (`#464c2c`), not the reference's brighter, texture-broken
canopy, so this round trades a little on that one metric for the composition. V1.ground sits
0.003 outside tolerance after being inside; that is the fill's crowns entering the ground mask,
and the next round (sea) is the one that moves V7 and V3 by a wide margin. No V8/V11 yet (R7 and
the cost fold-in).
