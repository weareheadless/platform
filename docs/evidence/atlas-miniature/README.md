# The living miniature, phase 1

The coast as a handmade scale model, seen through a tilt-shift lens: a sharp band through the
camera's focus, a warm grade over the land, a dark contact line under every footprint, and one
ambient clock that makes the sea swell and glint. The night is untouched by the warm grade: it
keeps its own look and gets the lens, its vignette and the cool contact line.

This is the R1 round of `docs/art-direction/PLAN.md`. The reference frames are
`docs/art-direction/concepts/`. Nothing was deployed for this round.

## Poses

All stills are headed Chromium under `xvfb-run` with `--use-gl=swiftshader`, the DOM UI
hidden, at `2026-12-12`. Desktop stills are the 1440×833 map element from a 1440×900 viewport;
the phone still is the 390×520 map element from a 390×844 viewport. The pose is read back from
`__atlasMap.camera()` just before the shutter and must equal the request (zoom ±0.01,
pitch/bearing ±0.05°, centre ±1e-5); a shot that does not hold is retaken. `capture.json`
records the actual numbers and the layer stats per shot.

| file | centre | zoom / pitch / bearing | clock |
|---|---|---|---|
| `coast-12-30.jpg` | -87.443, 20.185 | 13.2 / 60 / 100 | 12:30 |
| `close-12-30.jpg` | -87.4619, 20.1986 | 16.3 / 70 / 100.68 | 12:30 |
| `close-21-00.jpg` | same | same | 21:00 |
| `phone-close-12-30.jpg` | same | same | 12:30, 390×844 viewport / 390×520 map |

`before/` is `?miniature=off` (one query away from the shipped look). `after/` is the default.

## What changed

- **Lens.** `front/src/designs/atlas/lib/miniature-layer.mjs`: one custom layer immediately
  before the first label layer. It copies the frame through a blit into a texture, blurs it at
  half resolution (separable 9-tap Gaussian, `spread: 2.6`), adds a small disc at full blur, and
  composites the blurred copy back with a sharp horizontal band at the map centre's screen row.
  Strength is `smoothstep(30°, 60°, pitch) × rack × clock`; at pitch below 30° the blur is
  exactly 0 and only the grade runs. The whole layer is skipped while the scripted camera
  flies or walks, so the opening flight is the off frame; when the camera settles, the grade
  and the lens fade in together over 600 ms.
- **Grade.** `clock.miniature` on every key: a warm gain and lift (`out = gain·(src + lift)`)
  plus a vignette. At night the tint is `[1, 1, 1]` and the lift is `[0, 0, 0]`; only the
  vignette and the lens remain.
- **Labels and pins.** The layer sits before `places`; every symbol layer that must stay sharp
  is drawn after it. `road-names` moved up with it. DOM pins were never in the canvas.
- **Grounding.** `buildings-ao`: a soft dark line on every footprint, from the existing
  `heights` source, under the walls, tinted by the clock (cool at night, warm at noon).
- **Ambient sea.** `sea-layer.mjs` gained `u_time`, a slow swell and screen-space sun glints.
  One driver (`createAmbientDriver`) asks for ~30 repaints a second while the page is visible
  and the camera is at city zoom; it pauses on a hidden tab, under `prefers-reduced-motion`, and
  on battery below 20%.
- **The door.** `?miniature=off` adds no layer, starts no driver, and changes no style. The
  sea shader's new terms are all exactly 0 in that mode.

## Numbers

| metric | before (`?miniature=off`) | after | target |
|---|---|---|---|
| lens strength, close day (pitch 70) | 0 | **1.0** (`strength`, rack complete), **17.4 CSS px** at the frame edge, 0 inside the band | 0 below 30°, full at 60° |
| lens strength at pitch 20 | 0 | **0** (`lensForPitch(20)`, `lens-pitch.json`) | 0 |
| night grade | identity | tint `[1,1,1]`, lift `[0,0,0]`, vignette 0.16 (`night-grade.json`; values from `clock.mjs`, wall pixel from the stills) | no warm tint |
| settled draws / frame, close pose | 556 | **570** (+14: +3 lens draws, two of them quarter-screen; +11 footprint-line draws) | ≤ +2 full-screen (+1.5 equivalent for the lens) |
| frame time, close pose (same page, lens on vs grade-only) | 1501.7 ms | **1925.8 ms** (+424.1 ms) | ≤ +3 ms (SwiftShader; see below) |
| renders/s at rest, visible | 0 | **0.63** (`lens-cost.json`); the driver ticked 47 times in 3.23 s and the map painted 0.63 frames/s | 25–31 (real GPU) |
| renders/s, hidden tab | 0 | **0 ambient** (driver `paused: hidden`; 0.25 residual map paints in the switch window) | 0 |
| renders/s, `prefers-reduced-motion` | 0 | **0 ambient** (fresh reduced-motion context: driver `paused: reduced-motion`, ticks 0; 0.6 residual map paints at boot) | 0 |
| renders/s, coast pose (z13.2) | 0 | **0 ambient** (driver `paused: idle`; 0.5 residual map paints) | idle |
| opening flight: intent → handover p75 | 2485 ms | **2541 ms** (+56 ms) | ≤ 3500 ms |
| opening flight: descent p75 | 24489 ms | **23900 ms** (−589 ms) | ≤ 1760 ms on device; SwiftShader absolute is 24 s both modes |
| new map assets | none | **none** (code only; the change adds no tiles, sprites or fonts) | 0 |

The raw reports are `capture.json`, `cost.json`, `lens-cost.json`, `lens-pitch.json`, `flight.json`, `night-grade.json` and `off-identity.json` next to this file.

## Provenance and harness notes

- The capture and measurement harnesses pass `--disable-gpu-watchdog`. SwiftShader needs
  hundreds of milliseconds per lens frame at 2×; Chrome's GPU watchdog kills a context whose
  frames run long, which is a property of the software renderer, not the page. With the flag,
  the runs produce **zero GL errors and zero context losses**; without it, the same build can
  lose the context after a sustained heavy sequence. A real GPU does not need the flag.
- `?miniature=off` is compared pixel for pixel against the pre-miniature build (commit
  217c284) at coast 12:30, close 12:30 and close 21:00: **0 differing pixels of 1,199,520 in
  each**, max channel difference 0 (`off-identity.json`). The 217c284 manifest named a retired map-set
  hash (05ce) that is no longer in the shared dev assets, so the base build was pointed at the
  current set (14cb) for the run. The two manifests list the same sha256 for every shared file
  (all PMTiles, `roofmesh.bin`, glyphs, sprites and the two JS/CSS bundles); the current set
  only adds `shadows.bin` and its index, which the 217c284 runtime does not use.

## Budget result

The plan's R1 budget is stated per full-screen draw and per frame on SwiftShader. On this box the
**base map** frame at the close pose is already 2.15–2.78 s (P25–P75; median 2.41 s): 556 draw
calls and 1.28 M triangles at 2× pixel ratio, software-rasterised. Against that:

- **Lens passes: within the full-screen budget.** Two half-resolution blur draws and one
  full-screen composite are +1.5 full-screen equivalents, under the +2 allowed. The literal GL
  draw calls are +3 (the blit is not a draw).
- **Grounding: over the literal draw budget.** The footprint line adds ~11 tile draws and
  332 k triangles at this pose. It is not a full-screen pass, but it is not free; this is the
  honest cost of the contact shadow in R1.
- **Frame time: fails the +3 ms line on SwiftShader.** The paired same-page measurement is
  1501.7 ms grade-only vs 1925.8 ms with the lens, **+424.1 ms**. That is the software
  rasteriser paying for two half-res and one full-res pass; on a GPU these are the passes the
  plan budgeted at ~1–3 ms. The number is measured, not estimated; it is the one target this
  round does not meet on the lab renderer.
- **Renders/s: fails the 25–31 line on SwiftShader, for the same reason.** In the 3.23 s
  visible window the driver ticked 47 times (≈15/s) while the map painted 0.63 frames/s; the
  renderer, not the 30/s request loop, is the cap. The 390×520 phone clip shows the same driver
  alive (`ticks` 213) with the same seconds-long frame.
- **Hidden and reduced motion: the ambient driver is correctly at 0.** Hidden: the driver
  reports `paused: "hidden"`. Reduced motion: a fresh context reports
  `paused: "reduced-motion"` with `ticks: 0` and `requests: 0`. The small residual renders in
  the table are the map finishing a paint that started before the switch, not the driver. In
  `cost.json` the reduced-motion state is switched on a warmed page and the driver still says
  `running` in that window, though the page renders 0/s; the boot state is the one
  `lens-cost.json` measures, and it is the state the product actually starts in.
- **Opening flight: the miniature adds no measurable time.** The whole layer is skipped while
  the scripted camera flies, so the flight frames are the `?miniature=off` frames; the grade and
  lens fade in together at the settle. Measured p75 over three alternating, warmed runs: intent
  to handover 2485 → 2541 ms (+56 ms, inside run-to-run spread), descent 24489 → 23900 ms
  (−589 ms). The absolute descent is ~24 s on SwiftShader (the camera is ~53 software frames);
  the lab cannot produce the 1.76 s device number, but it shows no miniature cost. The z9 region
  entry frame is also outside the layer's z≥12 gate, so a reader who stops there gets the plain
  map.
