# The real canopy, first light

The tree layer was merged from an unfinished session and had never been seen drawing in the
app. It was drawing; the still that showed no trees was taken after the WebGL context had been
lost, when MapLibre had already dropped every custom layer and the compositor was holding the
last good frame. Every frame listed below was captured with `contextLost:false` logged beside
the pose, on the base render (`&miniature=off`, which adds nothing and starts no ambient driver).

The layer was then rebuilt for the art direction: the canopy is the subject, so crowns are
clumps, the ground under them is shaded, and the forest is dense enough to read as the edge of
the town rather than as an accent.

## What changed in `trees-layer.mjs`

- **Crown geometry.** One 16-triangle octagonal bipyramid read as a flat disc. A crown is now
  three overlapping octahedral lobes (24 triangles) with smooth radial normals, a per-tree yaw,
  girth and rise from the archive's seed, and its top at the measured height. The trunk is
  four triangles, reaches inside the crown, and is thick enough to be a trunk at z16.3 instead
  of a sub-pixel stick.
- **Contact.** The single quad is a larger, softer disc with a radial falloff and a clip-space
  depth bias, so it sits on the ground instead of z-fighting it or a roof cap.
- **Light.** The crown receives the same world-fixed sun and sky fill as the roof mesh. The
  leaf is pulled toward `clock.trees.contact` for the canopy body, a vertical gradient puts the
  underside in its own shade, `clock.trees.topGain` lights the top, and `clock.trees.ambient`
  is the night floor. Every tone is a clock `trees` key; the shader has no new colour literal.
- **Density.** The old frame budget spread 20,000 instances over every visible tile, including
  the far forest, and cut each tile by height, so the short garden trees were never fetched.
  The layer now:
  - culls every instance against the frame's own frustum (not just the tile box);
  - allocates each tile's prefix by its **screen area**, so the near town tile gets its full
    prefix while a far sliver gets a few hundred;
  - raises the per-tile ceiling to 40,000 records and the frame ceiling to 60,000 instances.
  At the close pose this is 33,993 crowns / 1,019,790 triangles in one draw, up from the
  14,005 / 420,150 of the previous capture with the old budget.
- **Zoom.** No crowns below z14.5; the fade runs 14.5 → 15.2. At z13.2 and z14.5 the layer
  requests and draws nothing, so area and coast views read as the town.

## Numbers, measured

Pose: centre `[-87.4619, 20.1986]` except coast `[-87.443, 20.185]`, `t=12:30`,
`date=2026-12-12`. `requested bytes` is the sum of the byte ranges the layer asked for at that
pose (`stats.requestedBytes`); `index` is the 52,547-byte index text (11,188 bytes on the wire).
The session starts at the 15.8 landing pose, so its cumulative `stats.bytes` already contains
that pose's prefixes; `requestedBytes` is the per-pose number.

| pose | zoom | pitch | instances | triangles | draws | requested bytes | index bytes |
|---|---:|---:|---:|---:|---:|---:|---:|
| coast | 13.2 | 60 | 0 | 0 | 0 | 0 | 52,547 |
| fade-in edge | 14.5 | 70 | 0 | 0 | 0 | 0 | 52,547 |
| area / home | 15.35 | 56 | 14,314 | 429,420 | 1 | 320,552 | 52,547 |
| close | 16.3 | 70 | 33,993 | 1,019,790 | 1 | 565,272 | 52,547 |
| street | 17.5 | 70 | 34,713 | 1,041,390 | 1 | 699,640 | 52,547 |

At z16.3 none of the 33,993 candidates were thinned (`culled:0`); at z17.5 likewise. The
screen-weighted prefix is what keeps the byte count finite while the near town still gets its
full 40,000-record prefix.

### Settled frame cost

Frame time is one direct `map._render()` followed by `gl.finish()` (a synchronous rasterizer
flush), at the close pose, 12 samples in 6 alternating on/off rounds on the same camera and
tiles. The off case is the layer's own `enabled` gate, the same gate `?trees=0` leaves closed at
construction. The capture machine is headed Chromium with `--use-gl=swiftshader`, a CPU
rasterizer, so these are relative costs on one machine, not a hardware-GPU claim.

- trees on: **31.9 ms** median (mean 37.6 ms)
- trees off: **20.8 ms** median (mean 20.2 ms)
- delta: **+11.1 ms** median (mean +17.4 ms)
- renders at rest after settle: **0** in each of two 4 s windows (`renders` delta 0); the
  ambient driver is absent under `miniature=off` and the layer requests no repaint at rest.

The first on-sample of the run was 121 ms: it is the first draw after enabling the layer and
re-uploads the 33,993 × 12 byte instance buffer. Later samples reuse it. The median above is over
the settled samples; the mean includes that outlier.

## Stills

All are 1280×800 clips of the `.ca-map` element, headed Chromium under `xvfb-run` with
`--use-gl=swiftshader`, `prefers-reduced-motion: reduce`, `&miniature=off`, labels and UI
hidden. The map was put into its live state by adding `is-live` to its own `.ca-map` and hiding
the first-light canvas, before the app's reveal, so the capture never races the reveal's
context loss. Each capture logged `contextLost:false`.

| file | what |
|---|---|
| `on/close.png` | z16.3 / 70 / 100.68, 34k crowns |
| `off/close.png` | same camera and tiles, layer disabled on the same page (`setVisible(false)`) |
| `off/close-trees0.png` | the same pose loaded with `&trees=0`, the shipped harness door |
| `on/close-mask.png` | `trees.setDebug(1)`, crown coverage mask |
| `on/area.png` / `off/area.png` | z15.35 / 56 / 0 |
| `on/coast.png` / `off/coast.png` | z13.2 / 60 / 100, no crowns (fade floor) |
| `on/close-17.5.png` / `off/close-17.5.png` | z17.5 street pose |

## Still visibly wrong

- The source data is the limit on "canopy dominates": the canopy heights are real, but the
  CHM inventory's crown coverage is ~4.1 % at p50 and ~28 % at p95 of the ground
  (`docs/CANOPY_TREES.md`). The town still reads as a town with trees in the open lawns; a
  closed jungle would need more trees or larger crowns than the archive contains. The layer now
  draws every tree in the near tile's prefix rather than hiding the short ones.
- Some tall trees stand behind buildings, so their crowns show above a roof while the trunk is
  hidden. That is a building-footprint/CHM alignment edge, not a depth bug.
- The crowns are three-lobed low-poly clumps; at z17.5 a close inspection still shows facets.
- SwiftShader can still lose the context on long capture sessions. Every still here was taken
  before a loss and logs `contextLost:false`; the loss is the known composite/sea path, not
  this layer.
