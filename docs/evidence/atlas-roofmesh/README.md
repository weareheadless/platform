# The roof mesh in the app

One MapLibre custom layer drawing the pitched-roof mesh over the coast style's flat
roof-cap boxes. This round proves that the layer ships in the real app on the real dev
server, prices it there, and records what still differs from the estimate that priced the
idea in `docs/evidence/atlas-descent/README.md` (option E).

**The look is not accepted here.** The owner judges it from the sheets.

- layer: `front/src/designs/atlas/lib/roofmesh-layer.mjs`
- wiring: `front/src/designs/atlas/lib/map-client.ts` (coast variant only, `minzoom 13`,
  above `buildings`, exposed as `api.roofmesh`)
- asset: `roofmesh.bin` in the shared immutable set (`front/src/designs/atlas/map-assets.json`)
- harnesses: `tools/` in this directory (they run against a dev server and use the same
  Playwright/sharp install as `scripts/`)
- full-resolution stills: `/home/admin/atlas-live-check/roofmesh-app/stills/` (not committed)

Everything below was measured on this machine against `http://127.0.0.1:4341`, the dev
server that serves the real content env, with software GL. Nothing was deployed, uploaded
or released.

## The asset path

The app asks for `/atlas-map/08185791824d/`. The dev server serves that prefix from
`WH_DEV_ASSETS=/home/admin/.cache/opencode-tmp/opencode/street-assets`, keyed by the
manifest hash.

- The farm was **missing `roofmesh.bin`**: every other file matched, `manifest --check`
  failed only on that file. Copied `/home/admin/costa-atlas-spikes/roofmesh/out/roofmesh.bin`
  in (13,069,166 B, `f2498d2307…6bd002f83`, the size and hash the manifest claims).
- The running dev server still held the **previous** manifest (`bbc7fe3cb5c4`, read at
  plugin start), so `/atlas-map/08185791824d/…` 404'd and the server treated the new hash as
  a one-off directory. Restarted it with the same env (`WH_DEV_*` unchanged); the same URL
  then returns `200` and `206` for `Range: bytes=0-31`, with the file's ETag.
- Set hash, regenerated from the bytes:
  `node front/scripts/atlas-map/manifest.mjs --assets <farm> --print-base` →
  `/atlas-map/08185791824d/`; `--check` → `map asset set 08185791824d matches the manifest
  (15 files)`. The hash is content-addressed over every file's name, size and SHA-256, so
  reproducing it from the farm's bytes is the proof the manifest describes what is served.

## What one frame costs

1440 × 900, `api.roofmesh.setVisible(false)` for the "off" column; the delta is the layer's
own work. It agrees exactly with the renderer's `stats()` (draws / triangles), which is the
cross-check that the GL counter sees the same thing the layer does.

| pose | tile zoom | visible tiles = added draws | added triangles | frame calls on / off | frame triangles on / off | share of frame changed |
| --- | --- | --- | --- | --- | --- | --- |
| z13.0 Tulum, pitch 50 | 13 (coarse) | 19 | 9,753 | 559 / 540 | 80,050 / 70,297 | 0.21 % |
| z14.0 Tulum, pitch 50 | 14 (coarse) | 30 | 37,844 | 765 / 735 | 667,762 / 629,918 | 1.19 % |
| z15.0 Tulum, pitch 52 | 15 (full) | 43 | 70,576 | 706 / 663 | 1,079,898 / 1,009,322 | 3.78 % |
| z16.3 Tulum, pitch 60 | 15 (full) | 30 | 67,931 | 420 / 390 | 945,278 / 877,347 | 5.69 % |
| z17.5 Tulum, pitch 55 | 15 (full) | 12 | 54,602 | 238 / 226 | 830,004 / 775,402 | 7.03 % |
| z16.3 Playa, pitch 60 | 15 (full) | 21 | 78,135 | 502 / 481 | 1,127,586 / 1,049,451 | 3.69 % |
| 390 × 700, z13.0 Tulum | 13 | 15 | 9,622 | 190 / 175 | 55,561 / 45,939 | 1.02 % |
| 390 × 700, z16.3 Tulum | 15 | 16 | 55,636 | 286 / 270 | 840,630 / 784,994 | 4.88 % |

`stats()` at each pose — `visible / drawn / triangles / fetched (cumulative) / failures`:
z13 19/19/9,753/62/0; z14 30/30/37,844/92/0; z15 43/43/70,576/101/0;
z16.3 30/30/67,931/101/0; z17.5 12/12/54,602/101/0; Playa 21/21/78,135/122/0.

Note the z13 row: the layer draws 19 tiles and 9,753 triangles and changes 0.21 % of the
frame. At that scale a 1.5 m ridge is well under a pixel, so the mesh is not a visible
feature at its own minzoom — it reads from z14 (1.2 %) and is the town at z15–17.5 (3.8–7 %).

## What a cold opening shot fetches

`/explore` → click Tulum → wait for `atlas:city-settled`, fresh context per run, bytes from
CDP `encodedDataLength` (n = 6 with the mesh, n = 6 with every `roofmesh.bin` request
aborted):

| | with mesh | without mesh |
| --- | --- | --- |
| `roofmesh.bin` bytes | **684,727 B p50** (635,450–698,081), 60–62 range requests | 0 |
| layer `stats().bytes` at rest | 655,761 B / 58 tiles | — |
| intent → handover | p50 1,341 ms, **p75 1,437 ms**, max 1,881 ms | p50 1,387 ms, p75 1,579 ms |
| intent → city settled | p50 24,488 ms, p75 24,695 ms | p50 24,528 ms, p75 24,649 ms |

The 13.07 MB container is **never downloaded whole**: 684,727 B is 5.2 % of it, plus the
110,208 B index read once when the layer is added. The bytes arrive across the 24.5 s film,
not at handover, and handover p75 is under the 3.5 s budget either way (the budget is
`verify-atlas-living`'s cold intent → handover ≤ 3,500 ms). **The mesh does not break the
cold budget.**

The totals cannot be compared directly (5.58 MB with vs 5.97 MB without, p50): PMTiles range
traffic varies by up to ±10 % between runs, and the runs with aborted mesh requests happened
to pull fewer tile ranges. The attributable number is the `roofmesh.bin` column.

Per view, the pose's own bytes (fresh page, camera jump, wire measurement):

| view | range requests | bytes |
| --- | --- | --- |
| z13 Tulum | 19 | 78,099 B |
| z14 Tulum | 30 | 266,258 B |
| z15 Tulum | 9 new (43 drawn; the rest were already resident from the landing pose) | 13,151 B |
| z16.3 / z17.5 | 0 (same z15 tiles) | 0 |

## Against the estimate that priced the idea

The promise in `docs/evidence/atlas-descent/README.md` (option E) is *z13: 8 draw calls,
60,700 triangles, 131 KB; z15: 9 calls, 236k triangles*, plus the spike's gate 6 caps
(*≤ 60,000 triangles and ≤ 60 KB per z16 tile*).

| claim | measured | verdict |
| --- | --- | --- |
| z13: 8 draw calls | **19** | **deviation, 2.4×.** The estimate assumed a 3 × 3 tile window; a 1440 × 900 view at pitch 50 spans 19 z13 tiles (the layer uses the camera's bounds plus 0.75 tile). |
| z13: 60.7k triangles | **9,753** | **not comparable.** The estimate priced flat prisms from the archive (walls + roof + floor). The container carries pitched roof planes only, and z13 is the coarse LOD (no gable ends). The densest z13 tile in the container is 14,037 triangles. |
| z13: 131 KB | **78,099 B** | below, for the z13 view. But the z14 view costs **266,258 B** — 2× the z13 estimate, because the coarse LOD is coarse in geometry, not in bytes (z14 tiles carry the dense footprints). |
| ≤ 60k triangles per z16 tile | z15 parent p95 4,680, max 14,785 | **met** with a wide margin (a z16 tile holds a subset of its z15 parent). |
| ≤ 60 KB per z16 tile | z15 parent p95 29,610 B, **max 90,036 B** | **met at p95, not at the max**: ranges are per z15 block, so a single request can be 90 KB. |
| one draw call per visible tile | yes, exactly `draws == visible` in every pose | **met** |
| no per-frame work at rest | see Idle | **met** |

Container per-tile distribution (from `roofmesh.bin`, 2,296 tiles):

| z | tiles | tris p50 / p95 / max | bytes p50 / p95 / max |
| --- | --- | --- | --- |
| 13 | 217 | 64 / 5,422 / 14,037 | 602 / 35,874 / 92,228 |
| 14 | 577 | 80 / 6,313 / 16,219 | 658 / 41,408 / 106,701 |
| 15 | 1,502 | 82 / 4,680 / 14,785 | 650 / 29,610 / 90,036 |

Other deviations, stated plainly:

- **Draw calls scale with the bounding box, not the frustum.** At z15 the layer adds 43 calls
  where the spike's own frame had 25, and at pitch the bounding box includes ground beyond
  the horizon. It is correct, it is not free, and a frustum cull would be a new feature — not
  done here.
- **z13 adds 19 draw calls for 0.21 % of the frame.** Below z13.4 the town is still a flat
  plan, so this is the layer's most expensive and least visible pose.
- The layer stores tiles at z13/z14/z15 only, so z16.3 and z17.5 draw z15 geometry; that is
  the spike's LOD design, unchanged.

## Idle

`__atlasRenders` at z15.8, pitch 52, mesh drawn: **251 before, 251 after 4 s** (delta 0),
`stats().fetched` unchanged (122). The layer requests a repaint only when a tile lands; its
`render()` does no per-frame work.

## The layer fails soft

Simulated by 404ing `roofmesh.bin` (the bad-hash case), two ways:

| failure | layer | map | console |
| --- | --- | --- | --- |
| header + index 404 | `failures 1`, draws nothing | 30,883 features rendered, 53 renders, frame non-blank | `roofmesh index failed Error: range 404` |
| index OK, every tile 404 | `visible 30 / drawn 0`, `failures 59` | 30,883 features rendered, 48 renders, frame non-blank | 59 × `roofmesh tile failed 15/…: Error: range 404` |

A shader that cannot compile is caught where the layer is added (`roofmesh layer failed`),
so a broken program costs the mesh, not the map.

## What had to be repaired

1. **The farm did not serve the new set** (missing `roofmesh.bin`; the running server held
   the old manifest). Fixed in the farm and by restarting the dev server; see above.
2. **`api.roofmesh.setVisible(false)` was a no-op.** This MapLibre builds a custom layer's
   style layer with empty paint/layout, so `setLayoutProperty(…, "visibility", …)` set a
   property nothing reads — the mesh kept drawing (413 calls before, 396 after: noise). It
   now gates the layer's own render (`enabled`) and requests a repaint; the measured on/off
   delta is exactly `stats().draws` / `stats().triangles`.
3. **The roof planes floated during the rise.** The layer applied only the shipped volume
   stops (2.6× everywhere below z14), while the style *rises* 0 → 2.6 between z13.4 and 14.
   In that band the roofs sat well above boxes still coming out of the plan — visible at
   z13.4–13.8 as pale rooftops detached from their footprints. The layer now uses the
   style's own `RISE` table (0 at 13.4, 0.3 at 13.6, 0.95 at 13.8, 2.6 at 14), so the eave
   rides the cap through the whole descent. Above z14 nothing changed.
4. **A failed index was swallowed** (`loadIndex().catch(() => {})`): a 404'd set left the
   layer silently dead and `failures` at 0. It now warns and counts the failure.
5. **`map.addLayer` was unguarded**: a shader compile error would have thrown out of the
   style-load handler and taken the map with it. Now caught, warned, `api.roofmesh` is null.

## Suites

From the repo root against `http://127.0.0.1:4341` (the scripts live in `scripts/`, not
`front/scripts/`):

```
node scripts/test-atlas-arrival.mjs        exit 0
node scripts/test-atlas-journey.mjs        exit 0   (3,671 assertions)
xvfb-run -a node scripts/verify-atlas-workspace.mjs http://127.0.0.1:4341   exit 0   (11 checks)
```

The workspace suite includes its own *no WebGL* and *phone 390* checks; both still pass with
the layer added.

## Files here

| file | what |
| --- | --- |
| `measure.json` | per-pose on/off frame counts, `stats()`, idle |
| `cold.json` | 6 + 6 cold opening shots: marks, bytes by asset |
| `bytes-zoom.json` | each view's own wire bytes and the container's per-tile distribution |
| `failsoft-index.json`, `failsoft-tiles.json` | the two 404 cases |
| `sheets/roofmesh-desktop-on-off.jpg` | z13 → z17.5, Tulum and Playa, mesh on vs off |
| `sheets/roofmesh-phone-on-off.jpg` | 390 wide, partial-height clip (a full-height headless phone shot drops the canvas) |
| `sheets/roofmesh-gable-z17.5-2x.jpg` | the z17.5 gable frame, 2× crop, for comparison with `atlas-live-check/roofmesh-r3/` |
| `sheets/roofmesh-z13-crop-2x.jpg` | the z13 frame, 2× crop |
| `sheets/roofmesh-rise-band-on-off.jpg` | z13.6 / 13.8 / 13.95 after the rise fix: roofs on the cap |
| `sheets/roofmesh-failsoft-404.jpg` | the map with the mesh 404ing |

## Not done

- The look is not called accepted.
- No frustum culling, no byte budget enforcement, no container split; the two deviations
  that need one (draw calls at pitch, the 90 KB z15 block) are recorded, not fixed.
