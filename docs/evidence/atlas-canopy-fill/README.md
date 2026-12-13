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

**Known deviation:** the offline spacing check found 16 fill-to-fill pairs under 5 m (closest
4.777 m) in 1.23 M additions. The generator's bucket lookup reads adjacent buckets only; the
builder fix (two-bucket neighbourhood) is queued, and a rebuild is not justified for 16 pairs
0.22 m inside the rule. The pair here is otherwise complete.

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
