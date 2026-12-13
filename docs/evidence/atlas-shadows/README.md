# R2 — the town's cast shadows

The owner's complaint was "why no shades, it looks weird": at midday the map had no cast
shadow at all. This round draws the real ones, from the published `shadows.bin` set
(`14cb526d9801`), projected along the live sun. They turn with the clock, they are geometry, and
`?shadows=off` still gives exactly the frame without them.

![12:30, shadows on](close-12-30.jpg)

## What was built

`front/src/designs/atlas/lib/shadow-layer.mjs` — one MapLibre custom layer (`atlas-shadows`,
`renderingMode: "3d"`), created after the canopy and added immediately before `buildings-wall`:

- the index (`shadows.index.json`, 123,938 B) is read once; each visible tile is a **range
  request** on `shadows.bin` for the byte prefix that tile draws, never the whole 7.5 MB;
- a record is `<B h_half><B n>(<H x><H y>)×n`; the layer decodes it and builds the **convex hull
  of the footprint and its offset copy**, `h / tan(elevation)` away from the sun's azimuth in
  tile units (`÷ 0.2985821 · cos lat`). For a convex footprint that swept region *is* the hull,
  so each record is one flat polygon at 0.22 m above the ground, no depth writes, one blended
  draw for every visible tile;
- the hull *topology* depends only on the sun's azimuth, so it is cached per tile and rebuilt
  only when the sun turns; a camera move re-emits vertices. Elevation only scales each record's
  offset at emit time;
- `setSun(az, el)` is fed from `applyClockLight` (the same azimuth and elevation the walls, the
  roofs and the crowns obey); `setPalette(clock.shadow)` colours it. **No art value lives in the
  layer**;
- `?shadows=off` creates no layer, so there is no index request and no range request. Default on.

Wiring in `map-client.ts`: the layer, the `setSun`/`setPalette` calls in `applyClockLight`, and
`__atlasMap.shadows.stats()` (`ready, tiles, records, triangles, draws, requestedBytes,
elevation, azimuth, failures, visible`, plus bytes/pending/zoom), because a custom layer is
invisible to `map.getStyle().layers`.

### The clock

Every keyframe carries a `shadow` group — colour and alpha — so the shade is the palette's, not
the layer's:

| key | sun elevation | colour | alpha |
|---|---|---:|---:|
| night | ≤ −22° | `#1e2228` | 0 |
| dusk | −12° | `#1e2228` | 0 |
| sunset | 0° | `#221f1c` | 0.05 |
| golden | 6° | `#242220` | 0.17 |
| sunny-golden (16°) | 16° | `#242220` | 0.19 |
| model day / landscape day | 28°+ | `#242220` | 0.20 |
| sunny day (shipped) | 28°+ | `#242220` | 0.20 |

The layer itself draws nothing below 2° of elevation, and fades in between z13.4 and z14.2 under
the growing volumes.

## The proof

Stills are 1440×833 `.ca-map` frames, headed chromium under xvfb with swiftshader and
`--disable-gpu-watchdog`, UI hidden, `?miniature=off` (the lens blurs the frame edge; shadows are
judged sharp here and must draw in this mode). The page waited for the layer's pending requests
to reach 0 before each shutter.

| | 09:00 | 12:30 | 16:30 |
|---|---|---|---|
| sun azimuth / elevation | 125.65° / 20.39° | 175.42° / 46.55° | 234.69° / 19.87° |
| shadow away from the sun | north-west | north | north-east |
| shadow of a 10 m building | 26.9 m | 9.5 m | 27.7 m |
| still | `close-09-00.jpg` | `close-12-30.jpg` | `close-16-30.jpg` |

The direction and the length both change: 26.9 m at 09:00 to the north-west, 9.5 m at noon to
the north, 27.7 m at 16:30 to the north-east. `close-12-30-shadows-off.jpg` is the same camera
and the same tile set with `?shadows=off`; the pair differs on 651,722 pixels.

`contextLost: false` and no `CONTEXT_LOST` / `GL_INVALID` line on the 12:30 close session, and
0 lost contexts on the z14.5 area session; the 09:00 and 16:30 pages logged no page error.

## Budgets, measured

| | close, z16.3 | area, z14.5 | limit |
|---|---:|---:|---:|
| visible z16 tiles | 33 | 80 | — |
| records drawn | 6,288 | 16,511 | — |
| requested bytes (`shadows.bin` ranges) | **120,880 B** | **222,896 B** | 250 KB / 400 KB |
| draws added | **+1** (layer's own count) | **+1** (GL delta) | ≤ +3 |
| triangles | 27,076 | 71,553 | — |
| renders at rest | **0/s** (720×560 session) | **0/s** | 0 |
| GL context lost | 0 | 0 | 0 |

The area row is one 1440×900 session; the close row's idle window (0 renders over 6 s) was taken
on the same close pose at 720×560, where the host could still afford a page. Both are 0: once the
prefixes have landed the layer asks for no repaint, and the map renders only on demand.

The close pose asks for 120,880 B against a 250 KB ceiling; the area pose 222,896 B against
400 KB. A cold descent downloads more than one pose's prefixes (the 09:00 and 16:30 sessions read
269 KB and 275 KB of ranges in total while flying in through lower zooms); the per-pose figure
above is what the settled camera asks for, which is the budget the plan states.

Draws were measured by patching `drawArrays`/`drawElements`, one render per side at a settled
camera: 744 draws with the layer and 743 without. The layer always submits exactly one
`drawArrays` when it has geometry and none when it does not (`stats.draws`), so +1 per frame is
the ceiling, not a sample.

No app code is added beyond the one module: 28,372 B of source inside the already-loaded
`map-client` chunk.

## The art metric: V.4 at 01, 12:30

```
node scripts/compare-art-reference.mjs http://127.0.0.1:4348 \
  --query miniature=off --poses 01 --skip-motion --out docs/evidence/atlas-shadows/compare
```

| | app | reference | rel | verdict |
|---|---:|---:|---:|---|
| `?shadows=off` (before) | 14.92 % | 11.84 % | +0.260 | PASS |
| shadows on (after) | **15.02 %** | 11.84 % | **+0.268** | **PASS** |

Within ±30 % of the reference, as the round requires. Both reports and the comparison sheet are
in `compare/`.

**Read the number with care.** V.4 is the share of land pixels more than 12 L\* below a 31 px
local median, so it looks at *local* contrast. This app already sits 26 % above the reference on
that metric before any cast shadow (the canopy's dark clumps and the ground's own texture), which
leaves 0.37 of a point of headroom, and a wide shadow moves the local median with it: a palette
sweep to alpha 0.6 changed 297,103 frame pixels and moved V.4 by about 0.1 of a point. The metric
therefore cannot choose the alpha. The shipped 0.20 is the PLAN's own value, tuned by eye against
`docs/art-direction/concepts/01-close-day.png`: at 12:30 it is a gentle tone on the ground, at
09:00 and 16:30 it is clearly a shadow. If the lead wants the reference's deeper shade, the day
keys' `alpha` is the one dial (0.30–0.35 would read like the concept).

## What it is not

- A ground silhouette only: the hulls overfill concave footprints and fill courtyards (the
  measured worst is +12.8 % of the true shadow on one L-shaped building), and there is no roof
  or wall receiver. That is in the data, not this layer (`docs/atlas-shadows.md`).
- The baked light (`first-light-shade`) is untouched; this layer is the runtime one.
- Below z13.4 nothing is drawn: a footprint there is sub-pixel.

## Harness

`scripts/capture-atlas-shadows.mjs` reproduces the stills, the budgets and the idle rate in one
run:

```
xvfb-run -a node scripts/capture-atlas-shadows.mjs http://127.0.0.1:4348 docs/evidence/atlas-shadows
```

On this box the combined run kept dying with `net::ERR_INSUFFICIENT_RESOURCES` while several
sessions shared 16 GB (load average 7–12, swap in use), so the frames above were taken one pose
per session with the same harness; `report.json` records the per-pose numbers and where each
frame came from.
