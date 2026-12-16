# P07c — shared Three.js B synthetic-world enhancements (recesses, roofscape, foliage, materials, lighting)

Evidence for **P07c only** on `feat/first-light` (base commit `676068a`), left **uncommitted** for lead review. No P07d lifecycle/Stop D claim, no commit/deploy/upload/R2 spend/wh-dispatch/map-set rebuild, no new paid generation or runtime AI, and no edits to committed P06/P07 evidence, frozen P06 fixtures, or pre-existing dirty docs/untracked assets.

- **Optional enhancements on the existing preview B lane only:** `?world=shared|three` remains default-off. The new `worldEnh` query is parsed only inside the lazy shared adapter (`recesses,roofscape,foliage,materials,lighting`; absent/empty = all on, `none` = draw parity, unknown tokens ignored). Default routes and native A keep zero Three/adapter requests and unchanged SSR.
- **Draw parity first:** the full frozen-fixture union (seam block + courtyard + multipart + gable) is built from shared P06a arrays into five material batches (`wall`, `slab-edge`, `interior-shadow`, `roof-cap`, `parapet`) plus instanced repeated props, rendered with P06b facade/roof/canopy textures, clock lighting and ownership masks. Native A remains the unchanged reference; B parity uses the same runtime geometry/kit and masks only the four native tuples it replaces.
- **Five named individually toggleable enhancements:**
  - `recesses` — derived sill/lintel/jamb trim from shared P06a openings (24 gable openings) plus cavity/screen relief;
  - `roofscape` — instanced detailed tank/pergola prop templates (vent supported; frozen fixtures emit shade + tank only) plus parapet/deck shader relief on neutral P06b roof ramp, no pools/amenities;
  - `foliage` — instanced multi-tier irregular broadleaf clusters, two-segment palm fronds, trunks and contact discs from the real tree archive and P06b canopy cutout atlas; wind uses the existing ambient clock and freezes with reduced motion;
  - `materials` — world-metre P06b UV/anisotropy + non-periodic world-space weathering/damp and out-of-phase roof sample mixing (zero new textures/bytes);
  - `lighting` — analytic sun/sky visibility rays over up to 8 shared feature boxes (no shadow map/render target/context) with R9 night rules preserved.
- **Matched A/B evidence:** desktop 1440×900 DPR1 and phone 390×844 DPR2 (MapLibre phone tier/canvas pixel ratio 1.5), day `t=12:30` and night `t=21:00` (`2026-12-12`, `America/Cancun`), reduced-motion frozen frames, fitted seam poses framing all three seam features on desktop and phone, per-enhancement on/off ablations on one live DPR2 page, close wall/roof/crown diagnostics, contact sheet, diagnostics (context loss/restore, teardown, sentinel, GL/framebuffer, probes at DPR2 poses + resize), normal-motion wind control, injected failure fallback, default/A network controls, and SSR 4/4 vs committed `676068a`.

**Status:** P07c evidence captured and checks passing (uncommitted, awaiting lead review). P07d/Stop D **NOT CLAIMED**; hardware GPU and physical-phone budgets **UNVERIFIED**.

| Path | Contents |
| --- | --- |
| [`report.md`](report.md) | Full P07c report: observed numbers, per-enhancement costs/ablation deltas, A/B cause split, framing, diagnostics, commands/exits, honest defects/UNVERIFIED, file list |
| [`run.json`](run.json) | Machine-readable manifest (`atlas-world-focus/P07c/run/1`): 95 checks, network/laziness, SSR 4/4, frames, cost/ablation summary, diagnostics, UNVERIFIED, artifact hashes |
| [`capture.json`](capture.json) | Raw headed Chromium/Xvfb capture manifest: cells, native A cells, cause-split frames, ablations, diagnostics/context/teardown, motion, failure, controls, SSR rows |
| [`checks/visual-metrics.json`](checks/visual-metrics.json) | Deterministic sharp frame analysis: dimensions/hashes/luma/entropy, A-vs-parity and parity-vs-enhanced diffs, part contributions, ablation diffs, diagnostics and checks |
| [`frames/integrated/`](frames/integrated) | Integrated dashboard B frames: desktop/phone × day/night |
| [`frames/seam/`](frames/seam) | Matched seam frames: A native, B parity, B enhanced per cell; desktop-day B part frames and A architecture/foliage cause-split frames |
| [`frames/ablations/`](frames/ablations) | Per-enhancement on/off pairs at diagnostic poses (recesses gable, roofscape tanks + shade, foliage crown, materials gable, lighting pair) |
| [`frames/diagnostics/`](frames/diagnostics) | Probes overlay, context restore, reduced-motion freeze, normal-motion wind, injected-failure fallback |
| [`frames/contact/contact-sheet.jpg`](frames/contact/contact-sheet.jpg) | Labelled contact sheet (seam A/parity/enhanced rows, ablation pairs, diagnostics thumbnails) |
| [`logs/`](logs) | Capture, analysis, deterministic suite, 8 P04 suites, front build, git diff check logs |

## Capture notes

- Headed Chromium 145.0.7632.6 under Xvfb with SwiftShader software WebGL2, one browser at a time. All browser measurements are software-rendered diagnostics, not hardware GPU or physical-phone measurements.
- Deterministic visual evidence uses a `reducedMotion: "reduce"` context: ambient driver `running:false, paused:"reduced-motion", ticks:0, time:0`; repeated screenshots are byte-identical. A separate normal-motion control confirms wind/frames advance.
- Seam and close diagnostic poses call `map.setMaxZoom(22)` beyond the committed style `maxZoom:17`; they are labelled harness diagnostics only and never change the default door/camera.
- The desktop-day page exceeded the browser's default 250-entry resource timing buffer, so its `threeStart` resource entry is absent; lazy ordering is proved by the adapter timeline marks plus actual network requests, and the other three shared cells also report resource timing after handover.
- The injected HTTP 500 failure case intentionally logs one browser console resource error for `/atlas-world-preview/block.json`; page errors are zero and ownership/coarse-tree state restores.
- Known MapLibre context-race page error `Cannot read properties of null (reading 'projection')` occurs once during injected context loss, matching prior P06e/P07 control observations; unexpected page errors are zero.
