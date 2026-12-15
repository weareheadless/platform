# P07 — Three.js pin, default-off preview door, and live shared-context B preview (P07a + P07b)

Evidence for **P07a + P07b only** on `feat/first-light` (base commit `b21e271`), left uncommitted for lead review. No P07c/P07d, no matched A/B comparison claim, no Stop D verdict, no commit/deploy/upload/R2 spend/wh-dispatch/map-set rebuild, and no changes to P06b/P06d/P06e evidence or pre-existing dirty docs/untracked assets.

- **P07a — dependency pin + default-off door:** Three.js `0.180.0` MIT is vendored repo-locally at `front/vendor/three-0.180.0/` (exact source tag/version/tarball integrity/licence/file hashes/installed MapLibre `5.24.1` hash/lazy compressed cost in [`PIN.json`](../../../../front/vendor/three-0.180.0/PIN.json)). `front/package.json` has no `three` dependency key, no npm lockfile was added, and the symlinked `front/node_modules` was not mutated; Vite aliases `^three$` to the vendored module. The preview door is `?world=shared` or `?world=three` (whitelisted, default-off, preserved across same-page workspace/discovery URL updates), while `architecture|foliage|both` and `atmosphere` parsing are unchanged.
- **P07b — lazy shared-context Three.js B preview:** `front/src/designs/atlas/lib/world-shared/` is dynamically imported by `map-client.ts` only after useful geography on the shared door; Three is dynamically imported inside the adapter only after fixture/kit/tree data loads. The MapLibre custom layer renders the existing P06a seam-block mesh (3 features, 108 triangles) with the P06b facade/roof/canopy kit plus real tree-archive canopy cards through a matrix-driven `THREE.Camera` on MapLibre's own canvas and WebGL2 context (`autoClear=false`, no `setSize`/`setPixelRatio`/`setAnimationLoop`/shadow target/context creation). Projection composes `clipFromMap * mapFromLocal` in double precision with the world-pixel XY / metre Z convention; GL state is snapshotted, reset/restored and diffed every boundary frame; a labelled magenta sentinel renders before/after reset and restore; non-default framebuffer targets fail back rather than binding null; owned resources dispose cleanly on teardown.
- **Default-off and A controls:** default routes (`/explore?...` without `world`) and native A (`?world=both`) request zero Three/adapter modules; default SSR is byte-identical to the committed-HEAD control across the 4 P04 routes.

**Status:** P07a/P07b evidence complete (uncommitted, awaiting lead review). Stop D and matched comparison remain **NOT CLAIMED**.

| Path | Contents |
| --- | --- |
| [`report.md`](report.md) | Full P07a/P07b report: pin/provenance, door/isolation, projection/GL/sentinel/teardown observations, browser network isolation, frame metrics, commands/exits, honest defects/UNVERIFIED, file list |
| [`run.json`](run.json) | Machine-readable manifest (`atlas-world-focus/P07/run/1`): required checks, matrix probes (DPR1 + DPR2), network isolation, SSR 4/4 comparison, frame list, UNVERIFIED, artifact hashes |
| [`capture.json`](capture.json) | Raw headed Chromium/Xvfb capture manifest: per-cell frames/probes/state/network/perf entries, DPR2 diagnostics/context-loss/teardown, default/A controls, SSR rows |
| [`checks/visual-metrics.json`](checks/visual-metrics.json) | Deterministic frame analysis: dimensions/hashes/luma/entropy, B-on/off visibility diffs, probe tables, diagnostics and checks |
| `frames/integrated/<cell>-dashboard.jpg` | Integrated dashboard frames for desktop/phone × day/night |
| `frames/integrated/<cell>-seam.jpg` | Clean seam-close B frames for desktop/phone × day/night (probes hidden) |
| `frames/diagnostics/` | B-off comparison frames, desktop probe overlay frame, DPR2 probes, after-context-restore frame |
| `logs/` | Capture, analysis, deterministic test suite, 8 P04 suites, front build, SSR/default-route recheck and `git diff --check` logs |

## Capture notes

- Headed Chromium under Xvfb with SwiftShader software WebGL2, one browser at a time. Phone frames use 390×844 DPR2 (MapLibre phone tier, canvas pixel ratio 1.5); the DPR2 probe proof also includes a desktop 800×520 DPR2 context (canvas pixel ratio 2).
- Preview frames use the existing `&enhance=none` harness door so SwiftShader capture completes; default-route controls and SSR comparison run with no preview/world/atmosphere parameters.
- The seam-close pose is a harness-only diagnostic that calls `map.setMaxZoom(22)` (committed style caps zoom at 17); it is labelled `diagnosticBeyondCommittedMaxZoom` in `capture.json`/`report.md`.
- All captures are software-rendered diagnostics, not hardware GPU or physical-phone measurements. The injected context-loss page error `Cannot read properties of null (reading 'projection')` is the known MapLibre context race recorded in P06e and reproduced on the committed-HEAD control; it is classified separately from unexpected errors.
