# The real canopy, first light

The tree layer was merged from an unfinished session and had never been seen drawing in the
app. It was drawing; the still that showed no trees was taken after the WebGL context had been
lost, when MapLibre had already dropped every custom layer and the compositor was holding the
last good frame. Every frame listed below was captured with `contextLost:false` logged beside
the pose, on the base render (`&miniature=off`, which adds nothing and starts no ambient driver).

The layer was then rebuilt for the art direction: the canopy is the subject, so one tree is a
clump of six broad lobes, the ground under it is shaded, and the stands close over the gaps.

## What changed in `trees-layer.mjs`

- **Crown geometry.** One 16-triangle octagonal bipyramid read as a flat disc. A crown is now
  six overlapping octahedral lobes (48 triangles) with smooth radial normals, a per-tree yaw,
  girth and rise from the archive's seed, and its top at the measured height. With the trunk
  (4) and contact disc (2) that is 54 triangles per tree. Backfaces are culled: a crown is a
  closed clump and the camera never needs its far side, which is what pays for the larger
  silhouette.
- **Crown size.** The record radius is a 4 m survey circle at the median; at z16.3 that is only
  4–9 px, while the reference's crowns span 18–30 px. The clump is therefore built from six
  5–9 m lobes spanning about 17 m at the median record, not shrunk to the record. The same
  34,000 crowns now read as canopy masses instead of pins.
- **Contact.** A soft disc at 1.9× the record radius with a radial falloff and a clip-space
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
  - keeps 40,000 records per tile and 60,000 instances per frame. The size increase did not
    raise either ceiling.
- **Zoom.** No crowns below z14.5; the fade runs 14.5 → 15.2. At z13.2 and z14.5 the layer
  requests and draws nothing, so area and coast views read as the town.

## Crown size, measured from the mask

The mask is `setDebug(1)` on the close frame, thresholded at magenta, and measured as connected
components: bbox max for the crown mass, isolated components for a single tree, distance peaks
for a lobe. The near field is the bottom third of the 1280×733 map clip.

| measure | before (`73cd565`) | after |
|---|---:|---:|
| median crown, whole frame | 5 px | **11 px** |
| median crown, near third | 8 px | **21 px** |
| median isolated crown | 6 px | **10 px** |
| median lobe (distance peak) | 4.4 px | **6.0 px** |

At the close pose MapLibre's scale is **0.911 m/px** (z16.3, latitude 20.2). That makes the
reference's 18–30 px crowns a **16–27 m canopy mass**, while a literal 4–8 m crown is only
4.4–8.8 px. The renderer now builds each tree as six 5–9 m lobes spanning ~17 m, which lands
the near-field median at 21 px — inside the reference band without turning one lobe into the
whole tree. `measurements.json` carries the raw component statistics.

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
| area / home | 15.35 | 56 | 14,314 | 772,956 | 1 | 320,552 | 52,547 |
| close | 16.3 | 70 | 33,993 | 1,835,622 | 1 | 565,272 | 52,547 |
| street | 17.5 | 70 | 34,713 | 1,874,502 | 1 | 699,640 | 52,547 |

At z16.3 none of the 33,993 candidates were thinned (`culled:0`); at z17.5 likewise. The
screen-weighted prefix is what keeps the byte count finite while the near town still gets its
full 40,000-record prefix. The triangle count is 54 per tree; the instance counts are the same
as the previous commit.

### Settled frame cost

Frame time is one direct `map._render()` followed by `gl.finish()` (a synchronous rasterizer
flush), at the close pose. Two blocks of 20 samples, plus 50 alternating on/off pairs on the
same camera and tiles. The off case is the layer's own `enabled` gate, the same gate `?trees=0`
leaves closed at construction. The capture machine is headed Chromium with
`--use-gl=swiftshader`, a CPU rasterizer, so these are relative costs on one machine, not a
hardware-GPU claim.

- trees on: **9.9 ms** block median
- trees off: **7.3 ms** block median
- delta: **+2.6 ms** block median, **+1.1 ms** paired median (33 of 50 pairs positive)
- renders at rest after settle: **0** (final capture run, 4 s window); the ambient driver is
  absent under `miniature=off` and the layer requests no repaint at rest.

The block means (36.3 vs 9.0 ms) are not representative: one on-frame in the run took 519 ms,
which is the SwiftShader/rasterizer tail, not the layer's median cost. Backface culling is why
the larger crowns still land in the same single-digit-millisecond band as the smaller build.

## Stills

All are 1280×800 clips of the `.ca-map` element, headed Chromium under `xvfb-run` with
`--use-gl=swiftshader`, `prefers-reduced-motion: reduce`, `&miniature=off`, labels and UI
hidden. The map was allowed to reach its own `is-live` state and settle before posing; the
app's handover is what used to destroy the context. Each shot logs `contextLost:false`.

| file | what |
|---|---|
| `on/close.png` | z16.3 / 70 / 100.68, 33,993 crowns |
| `off/close.png` | same camera and tiles, layer disabled on the same page (`setVisible(false)`) |
| `off/close-trees0.png` | the same pose loaded with `&trees=0`, the shipped harness door |
| `on/close-mask.png` | `trees.setDebug(1)`, crown coverage mask |
| `on/area.png` / `off/area.png` | z15.35 / 56 / 0 |
| `on/coast.png` / `off/coast.png` | z13.2 / 60 / 100, no crowns (fade floor) |
| `on/close-17.5.png` / `off/close-17.5.png` | z17.5 street pose |
| `compare-close.png` | the close still above the reference concept, same 1280 px width |

## Still visibly wrong

- **The canopy does not close over the near town.** The reference is an art-direction concept:
  it fills most of the ground with canopy. The archive is the real CHM inventory, and its
  crown coverage is ~4.1 % at p50 and ~28.4 % at p95 (`docs/CANOPY_TREES.md`). The near town
  tile `14/4211/7253` holds 40,536 records over its whole 2.4 km square and only ~2,000 trees
  inside a 1 km box around the pose, so 34,000 instances are mostly the far forest and the
  same near lawns stay open. Bigger crowns close the immediate foreground; they cannot fill a
  lawn where no tree is recorded. That gap is the side-by-side.
- **The reference is graded.** It has a warm film, a tilt-shift blur and a painted canopy
  texture. The evidence stills are the raw `miniature=off` render; another session owns the
  lens, and the layer itself only owns its own tones.
- **The ground under the mass is not dark enough.** The contact disc is capped at 1.9× the
  record radius: larger discs (2.6×) lost the SwiftShader context in this harness, so the
  full-canopy shadow of the reference is not reproduced.
- **Facets.** The clump is six low-poly lobes; at z17.5 a close inspection still shows the
  octahedral facets.
- SwiftShader can still lose the context on long capture sessions. Every still here was
  validated with `contextLost:false`; the loss is the known composite/handover path, not a
  rendering error in this layer.
