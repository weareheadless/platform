# P07d report — shared Three.js B lifecycle and Stop D decision package

**Status:** Evidence for **P07d only** on `feat/first-light` (base commit `1851c34`), captured on headed Chromium 145.0.7632.6 under Xvfb + SwiftShader software WebGL2 (one browser at a time), all changes **uncommitted** for lead review. **Stop D is NOT CLAIMED and no owner verdict is recorded; `decision.md` is intentionally absent/empty.** This package supplies evidence and a recommendation only: **A on a passing visual tie (recommended)**. Hardware GPU and physical-phone budgets remain **UNVERIFIED**; no device pass is claimed.

**Scope gates honoured:** only P07d work in `/home/admin/hp-atlas-living-light`. Default-off `?world=shared` preview B only; default routes, dashboard, camera and native A untouched. No deploy/upload/R2 spend/wh-dispatch/map-set rebuild/paid generation/runtime AI/commit. Committed P05/P06/P07/P07c evidence and frozen P06 fixtures untouched; pre-existing dirty docs/untracked P00/P02/concept assets untouched.

## 0. Side-by-side first, variants and costs disclosed after

All matched comparison stills (`frames/comparison/<cell>-<stage>-ab.jpg`) and the four outside-git 1× journey films (`/home/admin/atlas-p07d-films/journey/<cell>-ab-1x.mp4`) are **unlabelled left A native / right B enhanced**; no renderer names are burned into comparison frames or films. Labels appear only in the separate labelled contact sheet (`frames/contact/contact-sheet.jpg`) and labelled diagnostic LOD frames (`frames/lod/labeled/`). The four cells use the same clock (`date=2026-12-12`, `America/Cancun`; day `t=12:30`, night `t=21:00`) and viewport (desktop 1440×900 DPR1; phone 390×844 DPR2 Chromium emulation) for both variants. The complete journey stage order is `region -> city -> hood -> home-open -> dashboard-closed -> baktun-open -> reverse-muwan -> coast-out`. `capture.json` is assembled by section-scoped captures (controls, lifecycle, journey, visual) that merge prior sections; the visual reverse subsection was recaptured alone after the overlay/padding harness fix and then merged under `--only reverse` (final all-section `failures:0`).

- **Variants disclosed after the comparison:** A native uses `?world=both&enhance=none&focus=unfolded`; B enhanced uses `?world=shared&enhance=none&focus=unfolded` (P07c default all enhancements). The close/LOD/coast diagnostic poses are harness diagnostics calling `map.setMaxZoom(22)` beyond the committed style `maxZoom:17`; they never change the default camera/door. Clay, albedo-only and lit are P07d `u_diagMode` shader diagnostics exposed only through `world.shared.setDiagnosticMode`, not a production UI mode.
- **Matched A|B journey still difference** (meanAbs per pixel, 0–255, from `comparison.json` journey checks; left A vs right B):
| Cell | region | city | hood | home-open | dashboard-closed | baktun-open | reverse-muwan | coast-out |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| desktop-day | 0 | 3.1051 | 2.2611 | 2.8826 | 2.2626 | 3.2294 | 3.1132 | 0 |
| phone-day | 0 | 1.4851 | 1.3381 | 2.6572 | 2.4478 | 2.346 | 2.9295 | 0 |
| desktop-night | 0 | 0.712 | 1.1923 | 1.2169 | 1.1963 | 1.6284 | 1.3368 | 0 |
| phone-night | 0 | 0.4905 | 0.7786 | 1.3175 | 1.2003 | 1.1265 | 1.5192 | 0 |
- **Four side-by-side 1× journey films (outside git, stable hashed paths):**

| Cell | Path | Bytes | Duration s | fps | Staged frames | SHA-256 | Stage static fallback |
| --- | --- | ---: | ---: | ---: | ---: | --- | --- |
| desktop-day | `/home/admin/atlas-p07d-films/journey/desktop-day-ab-1x.mp4` | 26230772 | 111.334 | 6 | 668 | `8be67baa63a39911…` | none |
| phone-day | `/home/admin/atlas-p07d-films/journey/phone-day-ab-1x.mp4` | 6137957 | 69.667 | 6 | 418 | `d97bf77122f96b1a…` | none |
| desktop-night | `/home/admin/atlas-p07d-films/journey/desktop-night-ab-1x.mp4` | 16595354 | 99.667 | 6 | 598 | `a3a2ee5d284e200c…` | none |
| phone-night | `/home/admin/atlas-p07d-films/journey/phone-night-ab-1x.mp4` | 4740759 | 70 | 6 | 420 | `2c5039e2aedbcb0b…` | none |

  Films encode at 6 fps for the **full real 1× stage duration** (no cap/time-lapse) aligned on max(A,B) stage duration using nearest CDP screencast frame per tick. No stage in the final four films needed static fallback (`stillFallback` none for all stages); the fallback mechanism would apply only if a stage had no changed CDP frame inside its window. Raw per-run CDP clips and marks live under `/home/admin/atlas-p07d-films/clips/journey/` and are listed in `motion/journey-films.json`:

| Run | Clock | Stage JPEGs | Clip frames | Last clip ms | Coast-out end ms |
| --- | --- | ---: | ---: | ---: | ---: |
| desktop-day-A | day | 8 | 348 | 112232 | 112218 |
| desktop-day-B | day | 8 | 340 | 70514 | 70510 |
| phone-day-B | day | 8 | 271 | 50825 | 51653 |
| phone-day-A | day | 8 | 282 | 69364 | 70046 |
| desktop-night-A | night | 8 | 341 | 100324 | 100318 |
| desktop-night-B | night | 8 | 328 | 75152 | 75143 |
| phone-night-B | night | 8 | 293 | 52557 | 53268 |
| phone-night-A | night | 8 | 285 | 70378 | 70425 |

- **Unobstructed diagnostic replay without moving the camera:** `frames/visual/stationary-A-t0.jpg`/`t1.jpg` and `stationary-B-t0.jpg`/`t1.jpg` plus raw clips `/home/admin/atlas-p07d-films/clips/stationary/<A|B>/clip.json` show the clean map (all overlays hidden) at one fixed pose. Both variants record `cameraStayed:true`, identical centre/zoom/pitch/bearing before and after, and different pixel frames over 1.2 s of normal-motion ambient time.

## 1. P07d lifecycle wiring and observed proofs

Wiring lives in `front/src/designs/atlas/lib/map-client.ts` and `front/src/designs/atlas/lib/world-shared/adapter.ts`:
- `world.shared` exposes `remove()`, `reinsert()`, `hasLayer()`, `lifecycle()`, `getDiagnosticMode()`/`setDiagnosticMode()`, plus the existing stats/project/readiness surface. `world.stats()` includes `sharedLifecycle {adds, removes, reinserts, styleRecoveries}`.
- `retireSharedLayer` disposes a shared instance at most once through the adapter's `onRemove`; the adapter tracks geometries/materials/textures/renderer, counts `doubleDispose`, aborts its fetch controller (`state.controller?.abort?.()`), increments `onRemoveCount`, and never calls `forceContextLoss`, `setAnimationLoop`, `setSize` or `setPixelRatio`. `disposeSceneResources` guards every tracked object with `once(...)`.
- `recoverCoastStyle` on `style.load` rebuilds the coast runtime layers (images, sea, trees, shadows, roofmesh, materials, beacon, bloom, miniature, shared), restores baseline layer order (work-from-end anchoring), re-applies the selection/label/capsule state and `reveal` featureState, retires a stale shared layer once with `styleRecoveries`, and records the recovery. Context restore reattaches native A foliage/architecture and calls `ensureSharedAfterDisruption("context-restore")` only when the shared instance is genuinely gone/disposed.
- Ten journey loops run desktop/phone × day/night reduced-motion (3+2+2+2) and one desktop-day normal-motion loop, each doing a route loop through Muwan → Baktun → reverse Muwan → dashboard close/reopen. Reduced loops assert ambient `paused:"reduced-motion", running:false, ticks:0`, `settledRenderEvents:0`; the normal loop asserts ambient time and rendered frames advance. Day loops assert ownership masked + native filter masked; night loops assert the R9 contract instead (`dayVisible:false`, `opacity:0`, ownership unmasked, native windows restored) while still requiring selection, R7 reveal/card/lantern, labels, picking, order, coarse-tree ownership and GL proofs.

**Lifecycle capture result:** `46/46` checks pass, `unexpectedPageErrors:0`, `knownMapLibreContextRaceErrors:0` (paths/frames below; raw capture and check table in `capture.json`/`checks/lifecycle.json`). The adapter owns no animation loop or DOM listeners (`setAnimationLoop:0`, no rAF/listener registrations in `adapter.ts`), aborts its fetch controller on remove, and `framesStayed:true` proves no draws/frames leak after removal.

| Operation | Observed proof |
| --- | --- |
| Baseline | draws `11`, triangles `9181`, frames `5`, 4 ownership keys, R7 reveal/card/lantern Muwan, picking hit, labels and layer order recorded; frame `frames/lifecycle/baseline.jpg` sha256 `796fdd068e7b2795…` |
| Remove (`world.shared.remove`) | disposed `{"geometries":15,"materials":8,"textures":4,"renderer":1,"total":28,"doubleDispose":0}`, `context.onRemoveCount=1`, forbidden `{"setSize":0,"setPixelRatio":0,"setAnimationLoop":0,"shadowTarget":0,"forceContextLoss":0,"newContext":0}`; no leaked frames/draws (`framesStayed:True`, layer removed); native filter/ownership/coarse trees restored; no separate after-remove frame was saved — the no-leak proof is `framesStayed:true` and the restored frame is proved by byte-identical after-reinsert |
| Reinsert (`world.shared.reinsert`) | `adds=2`, `removes=1`, `reinserts=1`, ready, draws `11`, triangles `9181`; sentinel `{"match":true,"before":[255,0,255,255],"after":[255,0,255,255],"maxDelta":0}` (maxDelta 0), GL boundary `{"boundaryFrames":4,"totalMismatches":0,"constructorMismatches":0,"lastMismatches":[],"lastPreDigest":"226366569","lastPostDigest":"226366569","constructorMismatchesList":[],"passed":true}`; ownership/coarse/layer-order/labels/R7/picking restored; frame `frames/lifecycle/after-reinsert.jpg` **byte-identical** to baseline |
| Full style reload (`setStyle(getStyle(), {diff:false})` + `style.load`) | `styleRecoveries=1`, stale shared instance retired once (`disposedOnce:True`, `doubleDispose:0`, `onRemoveCount:1`), adds `3` / removes `2`; sentinel `{"match":true,"before":[255,0,255,255],"after":[255,0,255,255],"maxDelta":0}`; GL mismatches `0`, framebuffer failbacks `0`; ownership/order/labels/R7/picking restored; frame `frames/lifecycle/after-style-reload.jpg` **byte-identical** to baseline |
| Context loss during **fixture** decode (block.json held 9 s, phase `loading-data`) | `{"fixture": {"preLossPhase": "loading-data", "onRemoveCount": 1, "disposedTotal": 0, "doubleDispose": 0, "forbidden": {"setSize": 0, "setPixelRatio": 0, "setAnimationLoop": 0, "shadowTarget": 0, "forceContextLoss": 0, "newContext": 0}, "ready": true, "sentinelMaxDelta": 0, "glMismatches": 0, "unexpectedPageErrors": 0}, "texture": {"preLossPhase": "loading-data", "onRemoveCount": 1, "disposedTotal": 0, "doubleDispose": 0, "forbidden": {"setSize": 0, "setPixelRatio": 0, "setAnimationLoop": 0, "shadowTarget": 0, "forceContextLoss": 0, "newContext": 0}, "ready": true, "sentinelMaxDelta": 0, "glMismatches": 0, "unexpectedPageErrors": 0}}` — the old instance is retired once (`history[0].disposedOnce:true`) while still in decode, so 0 tracked geometries/materials/textures were constructed yet; a fresh instance restores ready with GL/sentinel proof. |
| Context loss during **texture** decode (facade-modular-albedo mip0 held 9 s, phase `loading-data`) | Included above; both restores retire the old instance once (`history[0].disposedOnce:true`, reason `style-reload`), restore ownership/coarse/order/labels/R7/picking and produce `frames/lifecycle/after-decode-loss-fixture.jpg` / `after-decode-loss-texture.jpg` |
| Ten journey loops | 10/10 ok across desktop-day-reduced (3), phone-day-reduced (2), desktop-night-reduced (2), phone-night-reduced (2), desktop-day-normal (1); 0 unexpected page errors, 0 console errors; reduced loops `paused:reduced-motion`, `ticks:0`, `settledRenderEvents:0`; normal loop ambient time advanced and frames advanced (see table) |

| Context | Device | Clock | Motion | Loop | ms | Shared draws | Shared tris | Frames | Ambient | Reduced settled / normal advanced | OK |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |
| desktop-day-reduced | desktop | day | reduced | 1 | 91452 | 11 | 9181 | 17 | reduced-motion | 0 | True |
| desktop-day-reduced | desktop | day | reduced | 2 | 6034 | 11 | 9181 | 29 | reduced-motion | 0 | True |
| desktop-day-reduced | desktop | day | reduced | 3 | 6027 | 11 | 9181 | 41 | reduced-motion | 0 | True |
| phone-day-reduced | phone | day | reduced | 1 | 22740 | 11 | 6779 | 20 | reduced-motion | 0 | True |
| phone-day-reduced | phone | day | reduced | 2 | 4134 | 11 | 6779 | 35 | reduced-motion | 0 | True |
| desktop-night-reduced | desktop | night | reduced | 1 | 85935 | 3 | 6638 | 13 | reduced-motion | 0 | True |
| desktop-night-reduced | desktop | night | reduced | 2 | 7170 | 3 | 6638 | 25 | reduced-motion | 0 | True |
| phone-night-reduced | phone | night | reduced | 1 | 22376 | 3 | 4236 | 15 | reduced-motion | 0 | True |
| phone-night-reduced | phone | night | reduced | 2 | 5018 | 3 | 4236 | 30 | reduced-motion | 0 | True |
| desktop-day-normal | desktop | day | normal | 1 | 51634 | 11 | 9181 | 116 | n/a | True | True |

## 2. §6 required visual checks (expected / observed / verdict / artifact / limitation)

`comparison.json` holds every check record with the full 11-field schema; the detailed blocks below reproduce the §6 visual checks and the diagnostic replay. Each block contains expected, observed, verdict, artifact and limitation.

### Coast and horizon

#### `coast-horizon/A` — **pass**

- **Variant:** A native
- **Fixture / device:** `99cf540f3871982fde7bd6d1935ef4bbf2bfae35f9287ce1fbc4cd3b205d193c` — desktop-1440x900-dpr1 (Chromium 145 SwiftShader)
- **Shot:** coast and horizon through 40-degree turn (bearings 155/175/195) + moving vs frozen fixed 175 pose
- **Expected:** no black horizon/dark band, shoreline/sun frame changes through turn, moving phase advances while frozen eye pose fixed, sea not blurred/empty
- **Observed:** `{"noBlack":true,"highlightTracks":true,"brightShiftPx":98.27,"tracksTurn":true,"movingOk":true,"edgeOk":true,"longestDarkRun":{"155":null,"175":null,"195":null},"bearingDiffs":{"155-175":{"meanAbs":8.4005,"maxAbs":144,"changedShare":0.48018},"175-195":{"meanAbs":8.2149,"maxAbs":169,"changedShare":0.4772}},"movingDiff":{"meanAbs":0.4692,"maxAbs":9,"changedShare":1e-05},"seaFrames0":36,"seaFrames1":50,"driverDelta":1.4,"edgeEnergy":{"155":1.4097,"175":1.3962,"195":1.4131},"brightCentroids":{"155":{"x":719,"y":261,"n":10073,"normX":0.4996},"175":{"x":719,"y":261,"n":10124,"normX":0.4995},"195":{"x":803,"y":210,"n":18147,"normX":0.5575}}}`
- **Unit / control delta:** boolean / n/a
- **Artifact:** `frames/coast/A-frozen-bearing-155.jpg`, `frames/coast/A-frozen-bearing-175.jpg`, `frames/coast/A-frozen-bearing-195.jpg`, `frames/coast/A-moving-t0.jpg`, `frames/coast/A-moving-t1.jpg`
- **Limitation:** Sun/highlight tracking measured via bright-pixel centroid and frame differences on SwiftShader; no hardware coastline/GPU timing claim. Atmosphere preview is used for both A and B so sea/sky can be judged; it is not a default-on claim.

#### `coast-horizon/B` — **pass**

- **Variant:** B enhanced
- **Fixture / device:** `99cf540f3871982fde7bd6d1935ef4bbf2bfae35f9287ce1fbc4cd3b205d193c` — desktop-1440x900-dpr1 (Chromium 145 SwiftShader)
- **Shot:** coast and horizon through 40-degree turn (bearings 155/175/195) + moving vs frozen fixed 175 pose
- **Expected:** no black horizon/dark band, shoreline/sun frame changes through turn, moving phase advances while frozen eye pose fixed, sea not blurred/empty
- **Observed:** `{"noBlack":true,"highlightTracks":true,"brightShiftPx":98.27,"tracksTurn":true,"movingOk":true,"edgeOk":true,"longestDarkRun":{"155":null,"175":null,"195":null},"bearingDiffs":{"155-175":{"meanAbs":8.4005,"maxAbs":144,"changedShare":0.48018},"175-195":{"meanAbs":8.2149,"maxAbs":169,"changedShare":0.4772}},"movingDiff":{"meanAbs":0.4673,"maxAbs":11,"changedShare":1e-05},"seaFrames0":58,"seaFrames1":70,"driverDelta":1.2,"edgeEnergy":{"155":1.4097,"175":1.3962,"195":1.4131},"brightCentroids":{"155":{"x":719,"y":261,"n":10073,"normX":0.4996},"175":{"x":719,"y":261,"n":10124,"normX":0.4995},"195":{"x":803,"y":210,"n":18147,"normX":0.5575}}}`
- **Unit / control delta:** boolean / see A record
- **Artifact:** `frames/coast/B-frozen-bearing-155.jpg`, `frames/coast/B-frozen-bearing-175.jpg`, `frames/coast/B-frozen-bearing-195.jpg`, `frames/coast/B-moving-t0.jpg`, `frames/coast/B-moving-t1.jpg`
- **Limitation:** Sun/highlight tracking measured via bright-pixel centroid and frame differences on SwiftShader; no hardware coastline/GPU timing claim. Atmosphere preview is used for both A and B so sea/sky can be judged; it is not a default-on claim.


### City to block (LOD tracking both directions)

#### `city-to-block-lod/A` — **pass**

- **Variant:** A native
- **Fixture / device:** `99cf540f3871982fde7bd6d1935ef4bbf2bfae35f9287ce1fbc4cd3b205d193c` — desktop-1440x900-dpr1 (Chromium 145 SwiftShader)
- **Shot:** three marked seam buildings (#349,#350,#356) + three archive crowns across 7 zoom LOD steps forward and reverse, plus rapid reverse
- **Expected:** all 3 buildings + 3 crowns present/tracked inside frame in both directions; reverse returns to same projection (<=2.5 px); single opaque owner/ownership masked; no missing frame or rapid-reverse owner gap
- **Observed:** `{"traceCount":14,"allInside":true,"countsOk":true,"returnOk":true,"stateOk":true,"tierOk":true,"tierFwd":["material","material","material","relief","relief","relief","relief"],"tierRev":["relief","relief","relief","relief","material","material","material"],"markerContrastOk":true,"rapidOwnerOk":true,"frameOk":true,"labelled":6,"returnDiffs":[{"zoom":13.6,"maxReturnDeltaPx":0},{"zoom":14.4,"maxReturnDeltaPx":0},{"zoom":15.2,"maxReturnDeltaPx":0},{"zoom":16.4,"maxReturnDeltaPx":0},{"zoom":17.4,"maxReturnDeltaPx":0},{"zoom":18.4,"maxReturnDeltaPx":0},{"zoom":19.2,"maxReturnDeltaPx":0}],"contrast":[{"step":"fwd-16_4","edge":7.7964,"lumaStd":38.794},{"step":"fwd-19_2","edge":2.5188,"lumaStd":36.988},{"step":"rev-19_2","edge":2.5188,"lumaStd":36.988},{"step":"rev-16_4","edge":7.7964,"lumaStd":38.794}],"traceTiers":[{"step":"fwd-13_6","tier":"material","draws":2,"triangles":1011},{"step":"fwd-14_4","tier":"material","draws":2,"triangles":1011},{"step":"fwd-15_2","tier":"material","draws":2,"triangles":1011},{"step":"fwd-16_4","tier":"relief","draws":2,"triangles":1047},{"step":"fwd-17_4","tier":"relief","draws":2,"triangles":1047},{"step":"fwd-18_4","tier":"relief","draws":2,"triangles":1047},{"step":"fwd-19_2","tier":"relief","draws":2,"triangles":1047},{"step":"rev-19_2","tier":"relief","draws":2,"triangles":1047},{"step":"rev-18_4","tier":"relief","draws":2,"triangles":1047},{"step":"rev-17_4","tier":"relief","draws":2,"triangles":1047},{"step":"rev-16_4","tier":"relief","draws":2,"triangles":1047},{"step":"rev-15_2","tier":"material","draws":2,"triangles":1011},{"step":"rev-14_4","tier":"material","draws":2,"triangles":1011},{"step":"rev-13_6","tier":"material","draws":2,"triangles":1011}]}`
- **Unit / control delta:** boolean / n/a
- **Artifact:** `frames/lod/A-fwd-19_2.jpg`, `frames/lod/A-rev-19_2.jpg`, `frames/lod/A-fwd-16_4.jpg`, `frames/lod/A-rev-16_4.jpg`, `frames/lod/A-rapid-mid.jpg`, `frames/lod/labeled/A-fwd-13_6-labelled.jpg`, `frames/lod/labeled/A-fwd-16_4-labelled.jpg`, `frames/lod/labeled/A-fwd-19_2-labelled.jpg`, `frames/lod/labeled/A-rev-19_2-labelled.jpg`, `frames/lod/labeled/A-rev-16_4-labelled.jpg`, `frames/lod/labeled/A-rev-13_6-labelled.jpg`
- **Limitation:** Diagnostic LOD poses call map.setMaxZoom(22) beyond committed style maxZoom 17; SwiftShader stills are diagnostic, no hardware GPU LOD timing claim.

#### `city-to-block-lod/B` — **pass**

- **Variant:** B enhanced
- **Fixture / device:** `99cf540f3871982fde7bd6d1935ef4bbf2bfae35f9287ce1fbc4cd3b205d193c` — desktop-1440x900-dpr1 (Chromium 145 SwiftShader)
- **Shot:** three marked seam buildings (#349,#350,#356) + three archive crowns across 7 zoom LOD steps forward and reverse, plus rapid reverse
- **Expected:** all 3 buildings + 3 crowns present/tracked inside frame in both directions; reverse returns to same projection (<=2.5 px); single opaque owner/ownership masked; no missing frame or rapid-reverse owner gap
- **Observed:** `{"traceCount":14,"allInside":true,"countsOk":true,"returnOk":true,"stateOk":true,"tierOk":true,"tierFwd":[null,null,null,null,null,null,null],"tierRev":[null,null,null,null,null,null,null],"markerContrastOk":true,"rapidOwnerOk":true,"frameOk":true,"labelled":6,"returnDiffs":[{"zoom":13.6,"maxReturnDeltaPx":0},{"zoom":14.4,"maxReturnDeltaPx":0},{"zoom":15.2,"maxReturnDeltaPx":0},{"zoom":16.4,"maxReturnDeltaPx":0},{"zoom":17.4,"maxReturnDeltaPx":0},{"zoom":18.4,"maxReturnDeltaPx":0},{"zoom":19.2,"maxReturnDeltaPx":0}],"contrast":[{"step":"fwd-16_4","edge":6.6556,"lumaStd":38.015},{"step":"fwd-19_2","edge":2.9073,"lumaStd":36.561},{"step":"rev-19_2","edge":2.9073,"lumaStd":36.561},{"step":"rev-16_4","edge":6.6556,"lumaStd":38.015}],"traceTiers":[{"step":"fwd-13_6","tier":null,"draws":11,"triangles":9181},{"step":"fwd-14_4","tier":null,"draws":11,"triangles":9181},{"step":"fwd-15_2","tier":null,"draws":11,"triangles":9181},{"step":"fwd-16_4","tier":null,"draws":11,"triangles":9181},{"step":"fwd-17_4","tier":null,"draws":11,"triangles":9181},{"step":"fwd-18_4","tier":null,"draws":11,"triangles":9181},{"step":"fwd-19_2","tier":null,"draws":11,"triangles":9181},{"step":"rev-19_2","tier":null,"draws":11,"triangles":9181},{"step":"rev-18_4","tier":null,"draws":11,"triangles":9181},{"step":"rev-17_4","tier":null,"draws":11,"triangles":9181},{"step":"rev-16_4","tier":null,"draws":11,"triangles":9181},{"step":"rev-15_2","tier":null,"draws":11,"triangles":9181},{"step":"rev-14_4","tier":null,"draws":11,"triangles":9181},{"step":"rev-13_6","tier":null,"draws":11,"triangles":9181}]}`
- **Unit / control delta:** boolean / B shared world has no separate LOD tier; A native architecture uses massing/material/relief tiers
- **Artifact:** `frames/lod/B-fwd-19_2.jpg`, `frames/lod/B-rev-19_2.jpg`, `frames/lod/B-fwd-16_4.jpg`, `frames/lod/B-rev-16_4.jpg`, `frames/lod/B-rapid-mid.jpg`, `frames/lod/labeled/B-fwd-13_6-labelled.jpg`, `frames/lod/labeled/B-fwd-16_4-labelled.jpg`, `frames/lod/labeled/B-fwd-19_2-labelled.jpg`, `frames/lod/labeled/B-rev-19_2-labelled.jpg`, `frames/lod/labeled/B-rev-16_4-labelled.jpg`, `frames/lod/labeled/B-rev-13_6-labelled.jpg`
- **Limitation:** Diagnostic LOD poses call map.setMaxZoom(22) beyond committed style maxZoom 17; SwiftShader stills are diagnostic, no hardware GPU LOD timing claim.


### Close and side bearing

#### `close-side/buildingA_bearing1` — **pass**

- **Variant:** B enhanced
- **Fixture / device:** `99cf540f3871982fde7bd6d1935ef4bbf2bfae35f9287ce1fbc4cd3b205d193c` — desktop-1440x900-dpr1 (Chromium 145 SwiftShader)
- **Shot:** buildingA_bearing1 (building #350, bearing 290) clay / albedo-only / lit + geometry on/off
- **Expected:** clay/albedo/lit all visibly distinct; clay geometry on/off differs at building poses (real relief from recess/roof geometry, not texture-only); crops saved
- **Observed:** `{"modeDiffs":{"litClay":{"meanAbs":14.7909,"maxAbs":174,"changedShare":0.19989},"litAlb":{"meanAbs":10.3748,"maxAbs":178,"changedShare":0.19899}},"clayGeometryDiff":{"meanAbs":0.0537,"maxAbs":73,"changedShare":0.00113},"clayGeoOn":{"edge":1.285,"lumaStd":37.192},"clayGeoOff":{"edge":1.2771,"lumaStd":37.116},"building":"350","foliage":null}`
- **Unit / control delta:** boolean / geometry on vs off same camera/clay mode
- **Artifact:** `frames/close/buildingA_bearing1-lit.jpg`, `frames/close/buildingA_bearing1-clay.jpg`, `frames/close/buildingA_bearing1-albedo.jpg`, `frames/close/buildingA_bearing1-clay-geo-on.jpg`, `frames/close/buildingA_bearing1-clay-geo-off.jpg`, `frames/close/crops/buildingA_bearing1-lit.jpg`, `frames/close/crops/buildingA_bearing1-clay.jpg`, `frames/close/crops/buildingA_bearing1-albedo.jpg`
- **Limitation:** Diagnostic close poses use harness setMaxZoom(22); clay/albedo-only are diagnostic shader modes added for P07d evidence, not a production UI mode.

#### `close-side/buildingA_bearing2` — **pass**

- **Variant:** B enhanced
- **Fixture / device:** `99cf540f3871982fde7bd6d1935ef4bbf2bfae35f9287ce1fbc4cd3b205d193c` — desktop-1440x900-dpr1 (Chromium 145 SwiftShader)
- **Shot:** buildingA_bearing2 (building #350, bearing 332) clay / albedo-only / lit + geometry on/off
- **Expected:** clay/albedo/lit all visibly distinct; clay geometry on/off differs at building poses (real relief from recess/roof geometry, not texture-only); crops saved
- **Observed:** `{"modeDiffs":{"litClay":{"meanAbs":13.5617,"maxAbs":180,"changedShare":0.18039},"litAlb":{"meanAbs":7.6129,"maxAbs":175,"changedShare":0.1778}},"clayGeometryDiff":{"meanAbs":0.0319,"maxAbs":67,"changedShare":0.00097},"clayGeoOn":{"edge":1.4025,"lumaStd":40.917},"clayGeoOff":{"edge":1.3975,"lumaStd":40.886},"building":"350","foliage":null}`
- **Unit / control delta:** boolean / geometry on vs off same camera/clay mode
- **Artifact:** `frames/close/buildingA_bearing2-lit.jpg`, `frames/close/buildingA_bearing2-clay.jpg`, `frames/close/buildingA_bearing2-albedo.jpg`, `frames/close/buildingA_bearing2-clay-geo-on.jpg`, `frames/close/buildingA_bearing2-clay-geo-off.jpg`, `frames/close/crops/buildingA_bearing2-lit.jpg`, `frames/close/crops/buildingA_bearing2-clay.jpg`, `frames/close/crops/buildingA_bearing2-albedo.jpg`
- **Limitation:** Diagnostic close poses use harness setMaxZoom(22); clay/albedo-only are diagnostic shader modes added for P07d evidence, not a production UI mode.

#### `close-side/buildingB_bearing1` — **pass**

- **Variant:** B enhanced
- **Fixture / device:** `99cf540f3871982fde7bd6d1935ef4bbf2bfae35f9287ce1fbc4cd3b205d193c` — desktop-1440x900-dpr1 (Chromium 145 SwiftShader)
- **Shot:** buildingB_bearing1 (building #9, bearing 200) clay / albedo-only / lit + geometry on/off
- **Expected:** clay/albedo/lit all visibly distinct; clay geometry on/off differs at building poses (real relief from recess/roof geometry, not texture-only); crops saved
- **Observed:** `{"modeDiffs":{"litClay":{"meanAbs":28.277,"maxAbs":137,"changedShare":0.60918},"litAlb":{"meanAbs":37.1328,"maxAbs":181,"changedShare":0.61065}},"clayGeometryDiff":{"meanAbs":0.0202,"maxAbs":76,"changedShare":0.00035},"clayGeoOn":{"edge":1.3377,"lumaStd":48.446},"clayGeoOff":{"edge":1.3399,"lumaStd":48.439},"building":"9","foliage":null}`
- **Unit / control delta:** boolean / geometry on vs off same camera/clay mode
- **Artifact:** `frames/close/buildingB_bearing1-lit.jpg`, `frames/close/buildingB_bearing1-clay.jpg`, `frames/close/buildingB_bearing1-albedo.jpg`, `frames/close/buildingB_bearing1-clay-geo-on.jpg`, `frames/close/buildingB_bearing1-clay-geo-off.jpg`, `frames/close/crops/buildingB_bearing1-lit.jpg`, `frames/close/crops/buildingB_bearing1-clay.jpg`, `frames/close/crops/buildingB_bearing1-albedo.jpg`
- **Limitation:** Diagnostic close poses use harness setMaxZoom(22); clay/albedo-only are diagnostic shader modes added for P07d evidence, not a production UI mode.

#### `close-side/buildingB_bearing2` — **pass**

- **Variant:** B enhanced
- **Fixture / device:** `99cf540f3871982fde7bd6d1935ef4bbf2bfae35f9287ce1fbc4cd3b205d193c` — desktop-1440x900-dpr1 (Chromium 145 SwiftShader)
- **Shot:** buildingB_bearing2 (building #9, bearing 245) clay / albedo-only / lit + geometry on/off
- **Expected:** clay/albedo/lit all visibly distinct; clay geometry on/off differs at building poses (real relief from recess/roof geometry, not texture-only); crops saved
- **Observed:** `{"modeDiffs":{"litClay":{"meanAbs":27.5099,"maxAbs":168,"changedShare":0.632},"litAlb":{"meanAbs":35.7303,"maxAbs":180,"changedShare":0.63236}},"clayGeometryDiff":{"meanAbs":0.0219,"maxAbs":69,"changedShare":0.00046},"clayGeoOn":{"edge":1.1375,"lumaStd":49.675},"clayGeoOff":{"edge":1.1387,"lumaStd":49.669},"building":"9","foliage":null}`
- **Unit / control delta:** boolean / geometry on vs off same camera/clay mode
- **Artifact:** `frames/close/buildingB_bearing2-lit.jpg`, `frames/close/buildingB_bearing2-clay.jpg`, `frames/close/buildingB_bearing2-albedo.jpg`, `frames/close/buildingB_bearing2-clay-geo-on.jpg`, `frames/close/buildingB_bearing2-clay-geo-off.jpg`, `frames/close/crops/buildingB_bearing2-lit.jpg`, `frames/close/crops/buildingB_bearing2-clay.jpg`, `frames/close/crops/buildingB_bearing2-albedo.jpg`
- **Limitation:** Diagnostic close poses use harness setMaxZoom(22); clay/albedo-only are diagnostic shader modes added for P07d evidence, not a production UI mode.

#### `close-side/gable_bearing1` — **pass**

- **Variant:** B enhanced
- **Fixture / device:** `99cf540f3871982fde7bd6d1935ef4bbf2bfae35f9287ce1fbc4cd3b205d193c` — desktop-1440x900-dpr1 (Chromium 145 SwiftShader)
- **Shot:** gable_bearing1 (building #synthetic:gable-20deg, bearing 290) clay / albedo-only / lit + geometry on/off
- **Expected:** clay/albedo/lit all visibly distinct; clay geometry on/off differs at building poses (real relief from recess/roof geometry, not texture-only); crops saved
- **Observed:** `{"modeDiffs":{"litClay":{"meanAbs":21.0431,"maxAbs":182,"changedShare":0.2462},"litAlb":{"meanAbs":7.8751,"maxAbs":175,"changedShare":0.24198}},"clayGeometryDiff":{"meanAbs":0.1149,"maxAbs":150,"changedShare":0.00248},"clayGeoOn":{"edge":2.2305,"lumaStd":40.249},"clayGeoOff":{"edge":2.1817,"lumaStd":40.198},"building":"synthetic:gable-20deg","foliage":null}`
- **Unit / control delta:** boolean / geometry on vs off same camera/clay mode
- **Artifact:** `frames/close/gable_bearing1-lit.jpg`, `frames/close/gable_bearing1-clay.jpg`, `frames/close/gable_bearing1-albedo.jpg`, `frames/close/gable_bearing1-clay-geo-on.jpg`, `frames/close/gable_bearing1-clay-geo-off.jpg`, `frames/close/crops/gable_bearing1-lit.jpg`, `frames/close/crops/gable_bearing1-clay.jpg`, `frames/close/crops/gable_bearing1-albedo.jpg`
- **Limitation:** Diagnostic close poses use harness setMaxZoom(22); clay/albedo-only are diagnostic shader modes added for P07d evidence, not a production UI mode.

#### `close-side/gable_bearing2` — **pass**

- **Variant:** B enhanced
- **Fixture / device:** `99cf540f3871982fde7bd6d1935ef4bbf2bfae35f9287ce1fbc4cd3b205d193c` — desktop-1440x900-dpr1 (Chromium 145 SwiftShader)
- **Shot:** gable_bearing2 (building #synthetic:gable-20deg, bearing 332) clay / albedo-only / lit + geometry on/off
- **Expected:** clay/albedo/lit all visibly distinct; clay geometry on/off differs at building poses (real relief from recess/roof geometry, not texture-only); crops saved
- **Observed:** `{"modeDiffs":{"litClay":{"meanAbs":15.4552,"maxAbs":185,"changedShare":0.18133},"litAlb":{"meanAbs":6.3765,"maxAbs":178,"changedShare":0.18}},"clayGeometryDiff":{"meanAbs":0.0814,"maxAbs":133,"changedShare":0.00198},"clayGeoOn":{"edge":1.8685,"lumaStd":39.958},"clayGeoOff":{"edge":1.8341,"lumaStd":39.913},"building":"synthetic:gable-20deg","foliage":null}`
- **Unit / control delta:** boolean / geometry on vs off same camera/clay mode
- **Artifact:** `frames/close/gable_bearing2-lit.jpg`, `frames/close/gable_bearing2-clay.jpg`, `frames/close/gable_bearing2-albedo.jpg`, `frames/close/gable_bearing2-clay-geo-on.jpg`, `frames/close/gable_bearing2-clay-geo-off.jpg`, `frames/close/crops/gable_bearing2-lit.jpg`, `frames/close/crops/gable_bearing2-clay.jpg`, `frames/close/crops/gable_bearing2-albedo.jpg`
- **Limitation:** Diagnostic close poses use harness setMaxZoom(22); clay/albedo-only are diagnostic shader modes added for P07d evidence, not a production UI mode.

#### `close-side/crown_bearing1` — **pass**

- **Variant:** B enhanced
- **Fixture / device:** `99cf540f3871982fde7bd6d1935ef4bbf2bfae35f9287ce1fbc4cd3b205d193c` — desktop-1440x900-dpr1 (Chromium 145 SwiftShader)
- **Shot:** crown_bearing1 (crown family close-up, bearing 200) clay / albedo-only / lit + geometry on/off
- **Expected:** clay/albedo/lit all visibly distinct; crown overlap/structure crops saved (roof/recess geometry toggle is recorded but not the crown-family proof)
- **Observed:** `{"modeDiffs":{"litClay":{"meanAbs":12.3422,"maxAbs":178,"changedShare":0.16698},"litAlb":{"meanAbs":6.5609,"maxAbs":159,"changedShare":0.16559}},"clayGeometryDiff":{"meanAbs":0.0359,"maxAbs":105,"changedShare":0.00066},"clayGeoOn":{"edge":2.2758,"lumaStd":37.321},"clayGeoOff":{"edge":2.2566,"lumaStd":37.302},"building":null,"foliage":{"broadleaf":159,"palm":31,"trees":190}}`
- **Unit / control delta:** boolean / geometry on vs off same camera/clay mode
- **Artifact:** `frames/close/crown_bearing1-lit.jpg`, `frames/close/crown_bearing1-clay.jpg`, `frames/close/crown_bearing1-albedo.jpg`, `frames/close/crown_bearing1-clay-geo-on.jpg`, `frames/close/crown_bearing1-clay-geo-off.jpg`, `frames/close/crops/crown_bearing1-lit.jpg`, `frames/close/crops/crown_bearing1-clay.jpg`, `frames/close/crops/crown_bearing1-albedo.jpg`
- **Limitation:** Diagnostic close poses use harness setMaxZoom(22); clay/albedo-only are diagnostic shader modes added for P07d evidence, not a production UI mode.

#### `close-side/crown_bearing2` — **pass**

- **Variant:** B enhanced
- **Fixture / device:** `99cf540f3871982fde7bd6d1935ef4bbf2bfae35f9287ce1fbc4cd3b205d193c` — desktop-1440x900-dpr1 (Chromium 145 SwiftShader)
- **Shot:** crown_bearing2 (crown family close-up, bearing 255) clay / albedo-only / lit + geometry on/off
- **Expected:** clay/albedo/lit all visibly distinct; crown overlap/structure crops saved (roof/recess geometry toggle is recorded but not the crown-family proof)
- **Observed:** `{"modeDiffs":{"litClay":{"meanAbs":7.003,"maxAbs":177,"changedShare":0.08814},"litAlb":{"meanAbs":3.6236,"maxAbs":150,"changedShare":0.08691}},"clayGeometryDiff":{"meanAbs":0.0129,"maxAbs":88,"changedShare":0.00023},"clayGeoOn":{"edge":1.6766,"lumaStd":39.971},"clayGeoOff":{"edge":1.6698,"lumaStd":39.967},"building":null,"foliage":{"broadleaf":159,"palm":31,"trees":190}}`
- **Unit / control delta:** boolean / geometry on vs off same camera/clay mode
- **Artifact:** `frames/close/crown_bearing2-lit.jpg`, `frames/close/crown_bearing2-clay.jpg`, `frames/close/crown_bearing2-albedo.jpg`, `frames/close/crown_bearing2-clay-geo-on.jpg`, `frames/close/crown_bearing2-clay-geo-off.jpg`, `frames/close/crops/crown_bearing2-lit.jpg`, `frames/close/crops/crown_bearing2-clay.jpg`, `frames/close/crops/crown_bearing2-albedo.jpg`
- **Limitation:** Diagnostic close poses use harness setMaxZoom(22); clay/albedo-only are diagnostic shader modes added for P07d evidence, not a production UI mode.

#### `close-side/two-buildings-two-bearings-two-crown-families` — **pass**

- **Variant:** B enhanced
- **Fixture / device:** `99cf540f3871982fde7bd6d1935ef4bbf2bfae35f9287ce1fbc4cd3b205d193c` — desktop-1440x900-dpr1 (Chromium 145 SwiftShader)
- **Shot:** relief/occlusion proof at two bearings for two distinct buildings and two crown families
- **Expected:** two distinct buildings (#350,#9) show relief/occlusion changes at two bearings; two crown families (broadleaf + palm) overlap changes at two bearings; not texture-only
- **Observed:** `{"buildings":["#350","#9"],"jambDiagnostic":{"poses":["gable_bearing1","gable_bearing2"],"feature":"synthetic:gable-20deg","openings":24,"note":"frozen P06 gable diagnostic labelled separately from real buildings"},"bearings":{"buildingA":[290,332],"buildingB":[200,245],"gable":[290,332],"crown":[200,255]},"bearingDiffs":{"building #350 two bearings":{"meanAbs":29.2953,"maxAbs":160,"changedShare":0.55204},"building #9 two bearings":{"meanAbs":31.4015,"maxAbs":154,"changedShare":0.64472},"crown two bearings":{"meanAbs":39.4925,"maxAbs":173,"changedShare":0.8076}},"foliageStats":{"broadleaf":159,"palm":31,"trees":190,"mode":"instanced-clusters"},"twoBuildingsOk":true,"twoCrownsOk":true,"cropPoses":["buildingA_bearing1","buildingA_bearing2","buildingB_bearing1","buildingB_bearing2","gable_bearing1","gable_bearing2","crown_bearing1","crown_bearing2"]}`
- **Unit / control delta:** boolean / two bearings same building, clay mode
- **Artifact:** `frames/close/buildingA_bearing1-clay.jpg`, `frames/close/buildingA_bearing2-clay.jpg`, `frames/close/buildingB_bearing1-clay.jpg`, `frames/close/buildingB_bearing2-clay.jpg`, `frames/close/crown_bearing1-clay.jpg`, `frames/close/crown_bearing2-clay.jpg`, `frames/close/crops/buildingA_bearing1-lit.jpg`, `frames/close/crops/buildingA_bearing1-clay.jpg`, `frames/close/crops/buildingA_bearing1-albedo.jpg`, `frames/close/crops/buildingA_bearing2-lit.jpg`, `frames/close/crops/buildingA_bearing2-clay.jpg`, `frames/close/crops/buildingA_bearing2-albedo.jpg`, `frames/close/crops/buildingB_bearing1-lit.jpg`, `frames/close/crops/buildingB_bearing1-clay.jpg`, `frames/close/crops/buildingB_bearing1-albedo.jpg`, `frames/close/crops/buildingB_bearing2-lit.jpg`, `frames/close/crops/buildingB_bearing2-clay.jpg`, `frames/close/crops/buildingB_bearing2-albedo.jpg`, `frames/close/crops/gable_bearing1-lit.jpg`, `frames/close/crops/gable_bearing1-clay.jpg`, `frames/close/crops/gable_bearing1-albedo.jpg`, `frames/close/crops/gable_bearing2-lit.jpg`, `frames/close/crops/gable_bearing2-clay.jpg`, `frames/close/crops/gable_bearing2-albedo.jpg`, `frames/close/crops/crown_bearing1-lit.jpg`, `frames/close/crops/crown_bearing1-clay.jpg`, `frames/close/crops/crown_bearing1-albedo.jpg`, `frames/close/crops/crown_bearing2-lit.jpg`, `frames/close/crops/crown_bearing2-clay.jpg`, `frames/close/crops/crown_bearing2-albedo.jpg`
- **Limitation:** Crown family counts come from adapter stats (broadleaf/palm instances) and overlap/structure changes from clay frame differences; per-instance family IDs are not separately labelled in 2D frames on SwiftShader.


Close diagnostic crops (`frames/close/crops/`) contain clay/albedo-only/lit crops for every building and crown pose; per-pose geometry-on/off and mode differences are in `checks/close-metrics.json` and summarized in §3. Real building #350 (seam block roof-shade/terrace/parapet relief) and real building #9 (roof tanks/parapet/roof-cap relief) are both probed at two bearings (290°/332° and 200°/245°), and crown poses at 200°/255° change overlap between the broadleaf/palm families (`broadleaf:159`, `palm:31`). The frozen P06 seam fixture has 0 recessed openings on its real buildings, so true jamb reveal/occlusion is shown only on the labelled synthetic `gable-20deg` diagnostic (24 recessed openings, bearings 290°/332°), not presented as a listing building; the real-building geometry-on/off deltas are correspondingly small/local (see §3).

| Pose | Marker | Bearing | lit–clay meanAbs | lit–albedo meanAbs | clay geo on–off meanAbs | geo maxAbs |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| buildingA_bearing1 | 350 | 290 | 14.7909 | 10.3748 | 0.0537 | 73 |
| buildingA_bearing2 | 350 | 332 | 13.5617 | 7.6129 | 0.0319 | 67 |
| buildingB_bearing1 | 9 | 200 | 28.277 | 37.1328 | 0.0202 | 76 |
| buildingB_bearing2 | 9 | 245 | 27.5099 | 35.7303 | 0.0219 | 69 |
| gable_bearing1 | synthetic:gable-20deg | 290 | 21.0431 | 7.8751 | 0.1149 | 150 |
| gable_bearing2 | synthetic:gable-20deg | 332 | 15.4552 | 6.3765 | 0.0814 | 133 |
| crown_bearing1 | crown | 200 | 12.3422 | 6.5609 | 0.0359 | 105 |
| crown_bearing2 | crown | 255 | 7.003 | 3.6236 | 0.0129 | 88 |

### Dashboard open (desktop and phone, day and night)

#### `dashboard-open/desktop-day` — **pass**

- **Variant:** A native vs B enhanced
- **Fixture / device:** `99cf540f3871982fde7bd6d1935ef4bbf2bfae35f9287ce1fbc4cd3b205d193c` — desktop-1440x900-dpr1 (Chromium 145 SwiftShader)
- **Shot:** desktop-day home dashboard open settled
- **Expected:** selected listing beacon complete bounds inside P04 clear frame (catalogue listing dots are not all expected in the clear frame); selected area/price/revision match A and B; R7 card/lantern/reading panel present
- **Observed:** `{"insideOk":true,"A":{"clear":{"left":886,"top":90,"right":1440,"bottom":611},"beacon":{"slug":"muwan","x":1137.999999996947,"y":416.5000000008587,"selected":true,"bounds":{"left":1121.999999996947,"top":388.5000000008587,"right":1153.999999996947,"bottom":428.5000000008587}},"inside":true,"catalogBeaconsInsideClear":false,"name":"Muwan","where":"Aldea Zama","price":null,"priceText":"$145,419","subjectPrice":"$145,419","revision":2,"readingOpen":true,"card":"muwan","lantern":"muwan"},"B":{"clear":{"left":886,"top":90,"right":1440,"bottom":611},"beacon":{"slug":"muwan","x":1137.999999996947,"y":416.5000000008587,"selected":true,"bounds":{"left":1121.999999996947,"top":388.5000000008587,"right":1153.999999996947,"bottom":428.5000000008587}},"inside":true,"catalogBeaconsInsideClear":false,"name":"Muwan","where":"Aldea Zama","price":null,"priceText":"$145,419","subjectPrice":"$145,419","revision":2,"readingOpen":true,"card":"muwan","lantern":"muwan"},"matchOk":true,"selOk":true}`
- **Unit / control delta:** boolean / 0 selection/price/revision delta
- **Artifact:** `frames/journey/desktop-day/A-home-open.jpg`, `frames/journey/desktop-day/B-home-open.jpg`, `frames/comparison/desktop-day-home-open-ab.jpg`
- **Limitation:** Phone is Chromium device emulation (390x844 DPR2), not physical phone hardware.

#### `dashboard-open/phone-day` — **pass**

- **Variant:** A native vs B enhanced
- **Fixture / device:** `99cf540f3871982fde7bd6d1935ef4bbf2bfae35f9287ce1fbc4cd3b205d193c` — phone-390x844-dpr2 (emulated) (Chromium 145 SwiftShader)
- **Shot:** phone-day home dashboard open settled
- **Expected:** selected listing beacon complete bounds inside P04 clear frame (catalogue listing dots are not all expected in the clear frame); selected area/price/revision match A and B; R7 card/lantern/reading panel present
- **Observed:** `{"insideOk":true,"A":{"clear":{"left":0,"top":92,"right":390,"bottom":412},"beacon":{"slug":"muwan","x":194.99999999877733,"y":223.999999999083,"selected":true,"bounds":{"left":178.99999999877733,"top":195.999999999083,"right":210.99999999877733,"bottom":235.999999999083}},"inside":true,"catalogBeaconsInsideClear":false,"name":"Muwan","where":"Aldea Zama","price":null,"priceText":"$145,419","subjectPrice":"$145,419","revision":2,"readingOpen":true,"card":"muwan","lantern":"muwan"},"B":{"clear":{"left":0,"top":92,"right":390,"bottom":412},"beacon":{"slug":"muwan","x":194.99999999877733,"y":223.999999999083,"selected":true,"bounds":{"left":178.99999999877733,"top":195.999999999083,"right":210.99999999877733,"bottom":235.999999999083}},"inside":true,"catalogBeaconsInsideClear":false,"name":"Muwan","where":"Aldea Zama","price":null,"priceText":"$145,419","subjectPrice":"$145,419","revision":2,"readingOpen":true,"card":"muwan","lantern":"muwan"},"matchOk":true,"selOk":true}`
- **Unit / control delta:** boolean / 0 selection/price/revision delta
- **Artifact:** `frames/journey/phone-day/A-home-open.jpg`, `frames/journey/phone-day/B-home-open.jpg`, `frames/comparison/phone-day-home-open-ab.jpg`
- **Limitation:** Phone is Chromium device emulation (390x844 DPR2), not physical phone hardware.

#### `dashboard-open/desktop-night` — **pass**

- **Variant:** A native vs B enhanced
- **Fixture / device:** `99cf540f3871982fde7bd6d1935ef4bbf2bfae35f9287ce1fbc4cd3b205d193c` — desktop-1440x900-dpr1 (Chromium 145 SwiftShader)
- **Shot:** desktop-night home dashboard open settled
- **Expected:** selected listing beacon complete bounds inside P04 clear frame (catalogue listing dots are not all expected in the clear frame); selected area/price/revision match A and B; R7 card/lantern/reading panel present
- **Observed:** `{"insideOk":true,"A":{"clear":{"left":886,"top":90,"right":1440,"bottom":611},"beacon":{"slug":"muwan","x":1137.999999996947,"y":416.5000000008587,"selected":true,"bounds":{"left":1121.999999996947,"top":388.5000000008587,"right":1153.999999996947,"bottom":428.5000000008587}},"inside":true,"catalogBeaconsInsideClear":false,"name":"Muwan","where":"Aldea Zama","price":null,"priceText":"$145,419","subjectPrice":"$145,419","revision":2,"readingOpen":true,"card":"muwan","lantern":"muwan"},"B":{"clear":{"left":886,"top":90,"right":1440,"bottom":611},"beacon":{"slug":"muwan","x":1137.999999996947,"y":416.5000000008587,"selected":true,"bounds":{"left":1121.999999996947,"top":388.5000000008587,"right":1153.999999996947,"bottom":428.5000000008587}},"inside":true,"catalogBeaconsInsideClear":false,"name":"Muwan","where":"Aldea Zama","price":null,"priceText":"$145,419","subjectPrice":"$145,419","revision":2,"readingOpen":true,"card":"muwan","lantern":"muwan"},"matchOk":true,"selOk":true}`
- **Unit / control delta:** boolean / 0 selection/price/revision delta
- **Artifact:** `frames/journey/desktop-night/A-home-open.jpg`, `frames/journey/desktop-night/B-home-open.jpg`, `frames/comparison/desktop-night-home-open-ab.jpg`
- **Limitation:** Phone is Chromium device emulation (390x844 DPR2), not physical phone hardware.

#### `dashboard-open/phone-night` — **pass**

- **Variant:** A native vs B enhanced
- **Fixture / device:** `99cf540f3871982fde7bd6d1935ef4bbf2bfae35f9287ce1fbc4cd3b205d193c` — phone-390x844-dpr2 (emulated) (Chromium 145 SwiftShader)
- **Shot:** phone-night home dashboard open settled
- **Expected:** selected listing beacon complete bounds inside P04 clear frame (catalogue listing dots are not all expected in the clear frame); selected area/price/revision match A and B; R7 card/lantern/reading panel present
- **Observed:** `{"insideOk":true,"A":{"clear":{"left":0,"top":92,"right":390,"bottom":412},"beacon":{"slug":"muwan","x":194.99999999877733,"y":223.999999999083,"selected":true,"bounds":{"left":178.99999999877733,"top":195.999999999083,"right":210.99999999877733,"bottom":235.999999999083}},"inside":true,"catalogBeaconsInsideClear":false,"name":"Muwan","where":"Aldea Zama","price":null,"priceText":"$145,419","subjectPrice":"$145,419","revision":2,"readingOpen":true,"card":"muwan","lantern":"muwan"},"B":{"clear":{"left":0,"top":92,"right":390,"bottom":412},"beacon":{"slug":"muwan","x":194.99999999877733,"y":223.999999999083,"selected":true,"bounds":{"left":178.99999999877733,"top":195.999999999083,"right":210.99999999877733,"bottom":235.999999999083}},"inside":true,"catalogBeaconsInsideClear":false,"name":"Muwan","where":"Aldea Zama","price":null,"priceText":"$145,419","subjectPrice":"$145,419","revision":2,"readingOpen":true,"card":"muwan","lantern":"muwan"},"matchOk":true,"selOk":true}`
- **Unit / control delta:** boolean / 0 selection/price/revision delta
- **Artifact:** `frames/journey/phone-night/A-home-open.jpg`, `frames/journey/phone-night/B-home-open.jpg`, `frames/comparison/phone-night-home-open-ab.jpg`
- **Limitation:** Phone is Chromium device emulation (390x844 DPR2), not physical phone hardware.


### Reverse and interruption

#### `reverse-interruption/determinism` — **pass**

- **Variant:** B enhanced
- **Fixture / device:** `99cf540f3871982fde7bd6d1935ef4bbf2bfae35f9287ce1fbc4cd3b205d193c` — desktop-1440x900-dpr1 (Chromium 145 SwiftShader)
- **Shot:** select Baktun -> reverse Muwan + camera jump away/back, and remove/reinsert rebuild at matched frozen pose
- **Expected:** same parts/batches, UV/texture stats and crown samples return after residency settles; same selection/R7 card/lantern; camera pose and workspace padding unchanged (no correction jump); clean frame restored
- **Observed:** `{"partsSameI":true,"partsSameR":true,"foliageSameI":true,"foliageSameR":true,"fixtureSame":true,"keysSame":true,"poseSameI":true,"poseSameR":true,"paddingSameI":true,"paddingSameR":true,"selOk":true,"frameDiffI":{"meanAbs":0,"maxAbs":0,"changedShare":0},"frameDiffR":{"meanAbs":0,"maxAbs":0,"changedShare":0},"paddingBefore":{"top":223,"bottom":223,"left":887,"right":51},"revealBefore":{"open":true,"slug":"muwan","cards":1,"lanterns":1,"rise":1,"settledAt":1474.6000003814697,"requestedAt":1474.8999996185303,"shownAt":1476.8999996185303,"openedAt":1476.8999996185303,"ms":2},"poseBefore":{"center":[-87.4601411,20.1937468],"zoom":16.4,"pitch":70,"bearing":160.8},"poseAfterInterruption":{"center":[-87.4601411,20.1937468],"zoom":16.4,"pitch":70,"bearing":160.8},"poseAfterRebuild":{"center":[-87.4601411,20.1937468],"zoom":16.4,"pitch":70,"bearing":160.8},"frames":{"before":"b892bc597e90","afterInterruption":"b892bc597e90","afterRebuild":"b892bc597e90"},"rebuild":{"remove":{"ok":true,"disposed":{"geometries":15,"materials":8,"textures":4,"renderer":1,"total":28,"doubleDispose":0},"disposedOnce":true},"reinsert":{"ok":true,"layerId":"atlas-world-shared"}}}`
- **Unit / control delta:** boolean / camera-away/reverse vs baseline
- **Artifact:** `frames/reverse/before.jpg`, `frames/reverse/after-interruption.jpg`, `frames/reverse/after-rebuild.jpg`
- **Limitation:** Reduced-motion frozen frames; software renderer cannot prove hardware residency timing, only deterministic state/visual return.


### Night and reduced motion (R9 + R7 at 21:00)

#### `night-reduced-motion/R9-R7` — **pass**

- **Variant:** B enhanced vs A native at 21:00
- **Fixture / device:** `99cf540f3871982fde7bd6d1935ef4bbf2bfae35f9287ce1fbc4cd3b205d193c` — desktop-1440x900-dpr1 + phone-390x844-dpr2 (emulated) (Chromium 145 SwiftShader)
- **Shot:** desktop + phone night 21:00 reduced-motion settled home: zero ambient repaints, R7 reveal, R9 day-surface hiding vs native A
- **Expected:** ambient driver paused/running false/ticks 0; settled render events 0 and explicit repaint works; B day surfaces hidden at night and ownership unmasked to restore native R9 windows; R7 reveal/card/lantern intact; B night matches native A night
- **Observed:** `{"ambientOk":true,"revealOk":true,"dayHiddenOk":true,"r9Ok":true,"nightDiff":{"meanAbs":1.2808,"maxAbs":199,"changedShare":0.04087},"runs":{"desktop-night-B-reduced":{"ambient":{"running":false,"paused":"reduced-motion","ticks":0,"time":0},"repaintTest":{"settledRenders":0,"framesBefore":2,"framesSettled":2,"framesAfter":3,"framesStable":true,"rendersAfterExplicitRepaint":1,"repaintWorks":true,"explicitRepaintFrameIncremented":true},"reveal":{"open":true,"slug":"muwan","revealState":{"open":true,"slug":"muwan","cards":1,"lanterns":1,"rise":1,"settledAt":1514,"requestedAt":1514.1999998092651,"shownAt":1516.1000003814697,"openedAt":1516.1000003814697,"ms":2},"beacons":3,"heroes":1,"layers":["atlas-beacon"],"datasetReveal":"muwan","home":"muwan","scope":"home","card":{"slug":"muwan","text":"Muwan · Aldea Zama$145,419 · 1–2 · 312 ft²Open listing ↗"},"lantern":{"slug":"muwan"},"subjectName":"Muwan","subjectPrice":"$145,419","readingOpen":true},"stats":{"shared":{"ready":true,"failed":false,"frames":3,"draws":3,"triangles":6638,"dayVisible":false,"opacity":0,"ownership":{"masked":false,"keys":4,"reliable":true},"glError":0,"glState":{"boundaryFrames":3,"totalMismatches":0,"constructorMismatches":0,"lastMismatches":[],"lastPreDigest":"38346328","lastPostDigest":"38346328","constructorMismatchesList":[],"passed":true},"framebuffer":{"checks":3,"failbacks":0,"lastBindingKind":"default","lastAllowed":true,"threeRenderTarget":"default/null","matchedFrames":3},"forbiddenCalls":{"setSize":0,"setPixelRatio":0,"setAnimationLoop":0,"shadowTarget":0,"forceContextLoss":0,"newContext":0}},"world":{"mode":"shared","ownership":{"masked":false,"layers":[],"previousFilters":0,"keys":{"reliable":true,"keys":[{"height":12.6,"source":"ob25d","tone":2,"roof":0,"wall":173,"canonicalId":"15/8422/14506#350"},{"height":12.6,"source":"ob25d","tone":2,"roof":243,"wall":13,"canonicalId":"15/8422/14506#349"},{"height":16.8,"source":"ob25d","tone":2,"roof":22,"wall":67,"canonicalId":"15/8423/14506#356"},{"height":18.9,"source":"ob25d","tone":4,"roof":26,"wall":56,"canonicalId":"15/8423/14506#9"}],"missing":[]}},"coarseTreesDisabled":true,"architecture":{"ready":false},"foliage":{"ready":false}}},"clean":{"file":"frames/night/desktop-night-B-reduced-clean.jpg","width":1440,"height":833,"bytes":187379,"sha256":"c3df60b42b92d3e96fd4eb501170dcf85ee8a006e24f1a2078f2db4315db87de","lumaMean":31.131,"lumaStd":20.415,"darkShare":0.65903,"warmShare":0.0163,"entropyBits":3.474,"edgeEnergy":3.4911,"brightCentroid":{"x":1023,"y":422,"n":194,"normX":0.7107},"horizonDarkRuns":[{"start":181,"end":270,"rows":90},{"start":274,"end":338,"rows":65},{"start":118,"end":152,"rows":35},{"start":100,"end":104,"rows":5},{"start":350,"end":352,"rows":3},{"start":106,"end":107,"rows":2},{"start":114,"end":114,"rows":1},{"start":272,"end":272,"rows":1}],"longestDarkRun":{"start":181,"end":270,"rows":90},"detectedBlackHorizon":true}},"phone-night-B-reduced":{"ambient":{"running":false,"paused":"reduced-motion","ticks":0,"time":0},"repaintTest":{"settledRenders":0,"framesBefore":2,"framesSettled":2,"framesAfter":3,"framesStable":true,"rendersAfterExplicitRepaint":1,"repaintWorks":true,"explicitRepaintFrameIncremented":true},"reveal":{"open":true,"slug":"muwan","revealState":{"open":true,"slug":"muwan","cards":1,"lanterns":1,"rise":1,"settledAt":1380.9000005722046,"requestedAt":1381.2000007629395,"shownAt":1383.9000005722046,"openedAt":1383.9000005722046,"ms":3},"beacons":0,"heroes":1,"layers":["atlas-beacon"],"datasetReveal":"muwan","home":"muwan","scope":"home","card":{"slug":"muwan","text":"Muwan · Aldea Zama$145,419 · 1–2 · 312 ft²Open listing ↗"},"lantern":{"slug":"muwan"},"subjectName":"Muwan","subjectPrice":"$145,419","readingOpen":true},"stats":{"shared":{"ready":true,"failed":false,"frames":3,"draws":3,"triangles":4236,"dayVisible":false,"opacity":0,"ownership":{"masked":false,"keys":4,"reliable":true},"glError":0,"glState":{"boundaryFrames":3,"totalMismatches":0,"constructorMismatches":0,"lastMismatches":[],"lastPreDigest":"1247800359","lastPostDigest":"1247800359","constructorMismatchesList":[],"passed":true},"framebuffer":{"checks":3,"failbacks":0,"lastBindingKind":"default","lastAllowed":true,"threeRenderTarget":"default/null","matchedFrames":3},"forbiddenCalls":{"setSize":0,"setPixelRatio":0,"setAnimationLoop":0,"shadowTarget":0,"forceContextLoss":0,"newContext":0}},"world":{"mode":"shared","ownership":{"masked":false,"layers":[],"previousFilters":0,"keys":{"reliable":true,"keys":[{"height":12.6,"source":"ob25d","tone":2,"roof":0,"wall":173,"canonicalId":"15/8422/14506#350"},{"height":12.6,"source":"ob25d","tone":2,"roof":243,"wall":13,"canonicalId":"15/8422/14506#349"},{"height":16.8,"source":"ob25d","tone":2,"roof":22,"wall":67,"canonicalId":"15/8423/14506#356"},{"height":18.9,"source":"ob25d","tone":4,"roof":26,"wall":56,"canonicalId":"15/8423/14506#9"}],"missing":[]}},"coarseTreesDisabled":true,"architecture":{"ready":false},"foliage":{"ready":false}}},"clean":{"file":"frames/night/phone-night-B-reduced-clean.jpg","width":780,"height":1040,"bytes":94667,"sha256":"ce5176dface51f8165b9117e41cc4e66029031ebfae1f8b3022a292b0a74bc60","lumaMean":36.691,"lumaStd":23.155,"darkShare":0.59141,"warmShare":0.05262,"entropyBits":3.56,"edgeEnergy":2.4773,"brightCentroid":{"x":395,"y":450,"n":427,"normX":0.5065},"horizonDarkRuns":[{"start":218,"end":315,"rows":98},{"start":125,"end":159,"rows":35},{"start":162,"end":188,"rows":27},{"start":191,"end":209,"rows":19},{"start":331,"end":344,"rows":14},{"start":350,"end":357,"rows":8}],"longestDarkRun":{"start":218,"end":315,"rows":98},"detectedBlackHorizon":true}},"desktop-night-A-reduced":{"ambient":{"running":false,"paused":"reduced-motion","ticks":0,"time":0},"repaintTest":{"settledRenders":0,"framesBefore":null,"framesSettled":null,"framesAfter":null,"framesStable":true,"rendersAfterExplicitRepaint":1,"repaintWorks":true,"explicitRepaintFrameIncremented":null},"reveal":{"open":true,"slug":"muwan","revealState":{"open":true,"slug":"muwan","cards":1,"lanterns":1,"rise":1,"settledAt":1380,"requestedAt":1380.1999998092651,"shownAt":1381.9000005722046,"openedAt":1381.9000005722046,"ms":2},"beacons":3,"heroes":1,"layers":["atlas-beacon"],"datasetReveal":"muwan","home":"muwan","scope":"home","card":{"slug":"muwan","text":"Muwan · Aldea Zama$145,419 · 1–2 · 312 ft²Open listing ↗"},"lantern":{"slug":"muwan"},"subjectName":"Muwan","subjectPrice":"$145,419","readingOpen":true},"stats":{"shared":null,"world":{"mode":"both","ownership":{"masked":false,"layers":[],"previousFilters":0,"keys":{"reliable":true,"keys":[{"height":12.6,"source":"ob25d","tone":2,"roof":0,"wall":173,"canonicalId":"15/8422/14506#350"},{"height":12.6,"source":"ob25d","tone":2,"roof":243,"wall":13,"canonicalId":"15/8422/14506#349"},{"height":16.8,"source":"ob25d","tone":2,"roof":22,"wall":67,"canonicalId":"15/8423/14506#356"},{"height":18.9,"source":"ob25d","tone":4,"roof":26,"wall":56,"canonicalId":"15/8423/14506#9"}],"missing":[]}},"coarseTreesDisabled":true,"architecture":{"ready":true},"foliage":{"ready":true}}},"clean":{"file":"frames/night/desktop-night-A-reduced-clean.jpg","width":1440,"height":833,"bytes":229978,"sha256":"f68891018478f3bc941e6dd2995d7d367266e24361335e85cfbb1227dd843f47","lumaMean":30.461,"lumaStd":20.746,"darkShare":0.65987,"warmShare":0.01607,"entropyBits":3.661,"edgeEnergy":4.3033,"brightCentroid":{"x":1022,"y":422,"n":194,"normX":0.7101},"horizonDarkRuns":[{"start":274,"end":338,"rows":65},{"start":225,"end":270,"rows":46},{"start":182,"end":223,"rows":42},{"start":118,"end":152,"rows":35},{"start":100,"end":104,"rows":5},{"start":106,"end":108,"rows":3},{"start":350,"end":352,"rows":3},{"start":114,"end":114,"rows":1},{"start":272,"end":272,"rows":1}],"longestDarkRun":{"start":274,"end":338,"rows":65},"detectedBlackHorizon":true}}}}`
- **Unit / control delta:** boolean / meanAbs B-A=1.2808
- **Artifact:** `frames/night/desktop-night-B-reduced-dashboard.jpg`, `frames/night/desktop-night-B-reduced-clean.jpg`, `frames/night/phone-night-B-reduced-dashboard.jpg`, `frames/night/phone-night-B-reduced-clean.jpg`, `frames/night/desktop-night-A-reduced-clean.jpg`
- **Limitation:** Reduced-motion pause/zero repaint proven on desktop and phone emulation under SwiftShader; physical phone behavior/battery/thermal remains UNVERIFIED.


### Unobstructed diagnostic replay without moving the camera

#### `diagnostic-replay-stationary/A` — **pass**

- **Variant:** A native
- **Fixture / device:** `99cf540f3871982fde7bd6d1935ef4bbf2bfae35f9287ce1fbc4cd3b205d193c` — desktop-1440x900-dpr1 (Chromium 145 SwiftShader)
- **Shot:** unobstructed clean-map diagnostic replay at home, camera unchanged
- **Expected:** camera pose identical before/after replay; overlays hidden; ambient motion advances frames without camera movement
- **Observed:** `{"cameraStayed":true,"pose0":{"center":[-87.4601411,20.1937468],"zoom":16.4,"pitch":70,"bearing":160.8},"pose1":{"center":[-87.4601411,20.1937468],"zoom":16.4,"pitch":70,"bearing":160.8},"framesDiffer":true,"diff":{"meanAbs":1.27,"maxAbs":176,"changedShare":0.03024},"clipFrames":12}`
- **Unit / control delta:** boolean / n/a
- **Artifact:** `frames/visual/stationary-A-t0.jpg`, `frames/visual/stationary-A-t1.jpg`, `/home/admin/atlas-p07d-films/clips/stationary/A/clip.json`
- **Limitation:** Normal-motion stationary replay on SwiftShader; ambient frame timing is diagnostic only.

#### `diagnostic-replay-stationary/B` — **pass**

- **Variant:** B enhanced
- **Fixture / device:** `99cf540f3871982fde7bd6d1935ef4bbf2bfae35f9287ce1fbc4cd3b205d193c` — desktop-1440x900-dpr1 (Chromium 145 SwiftShader)
- **Shot:** unobstructed clean-map diagnostic replay at home, camera unchanged
- **Expected:** camera pose identical before/after replay; overlays hidden; ambient motion advances frames without camera movement
- **Observed:** `{"cameraStayed":true,"pose0":{"center":[-87.4601411,20.1937468],"zoom":16.4,"pitch":70,"bearing":160.8},"pose1":{"center":[-87.4601411,20.1937468],"zoom":16.4,"pitch":70,"bearing":160.8},"framesDiffer":true,"diff":{"meanAbs":0.6292,"maxAbs":176,"changedShare":0.01671},"clipFrames":14}`
- **Unit / control delta:** boolean / n/a
- **Artifact:** `frames/visual/stationary-B-t0.jpg`, `frames/visual/stationary-B-t1.jpg`, `/home/admin/atlas-p07d-films/clips/stationary/B/clip.json`
- **Limitation:** Normal-motion stationary replay on SwiftShader; ambient frame timing is diagnostic only.


## 3. Improvements by geometry, art, lighting and renderer convenience

- **Geometry:** at close poses the clay geometry on/off proof changes pixels for the two real buildings — #350 (`buildingA_bearing1/2`: meanAbs 0.0537/0.0319, maxAbs 73/67) and #9 (`buildingB_bearing1/2`: meanAbs 0.0202/0.0219, maxAbs 76/69) — and strongly for the labelled P06 gable jamb diagnostic (`gable_bearing1/2`, 24 recessed openings: meanAbs 0.1149/0.0814). The real-building deltas are small and local (changedShare 0.00113–0.00046): #350/#9 gain roof-cap/parapet relief and #9 roof tanks/props, not recessed walls (their frozen fixture features have 0 openings). The gable diagnostic shows actual jamb reveal/occlusion but is synthetic and labelled separately. At two bearings the two buildings' clay frames move (bearing diffs `{"building #350 two bearings":{"meanAbs":29.2953,"maxAbs":160,"changedShare":0.55204},"building #9 two bearings":{"meanAbs":31.4015,"maxAbs":154,"changedShare":0.64472},"crown two bearings":{"meanAbs":39.4925,"maxAbs":173,"changedShare":0.8076}}`), and crown overlap changes at two bearings; the adapter reports `broadleaf=159` and `palm=31` instanced crown records (limitation: per-instance family IDs are not separately segmented in 2D frames).
- **Art and materials:** P06b facade/roof/canopy textures plus the P07c `materials` enhancement (world-metre UV, non-periodic weathering, out-of-phase roof samples) make the clay/albedo/lit diagnostic trio visibly distinct (lit–albedo meanAbs ranges from 3.62 to 37.13). Art/materials account for surface color variation; geometry accounts for relief/crown structure; the albedo-only mode strips lighting to separate them.
- **Lighting:** P07c analytic sun/sky visibility boxes and clock-driven materials/lighting change the lit vs clay frames (lit–clay meanAbs 7.00–28.28). At 21:00 B hides optional day surfaces (`dayVisible:false`, `opacity:0`) and unmasks ownership so native R9 windows remain lit; night B vs A clean difference is meanAbs 1.2808.
- **Renderer convenience:** the matrix-driven Three.js camera/supplied context and shader path are convenience/engineering changes; they are not credited for asset improvements. Native A already renders P06d architecture/foliage from the same frozen kit and real tree archive. B's shared adapter adds the P07c enhancements at the preview seam and diagnostic poses, but across the complete dashboard journey the comparison shows no demonstrated worthwhile end-to-end visual gain over A, while B adds lazy Three.js/adapter transfer and lifecycle/resource burden and its software-only budgets cannot establish a device pass. Per §6 the recommendation is **A on a passing visual tie (recommended)**; the owner records the actual Stop D verdict.
- **Human judgement note:** these checks are necessary, not a substitute for viewing the unlabelled side-by-sides and films; rejection of subjective defects (e.g. floating bases, moving texture seams, repeating sky seams, blurred sea, flat facade art) still needs the owner/lead viewing the frames and films.

## 4. §15 budgets as far as the box allows

All measurements are headed Chromium 145.0.7632.6 + SwiftShader software WebGL2 on a shared Linux box, from the local Vite dev server (unminified modules/no production compression). They are diagnostic, not hardware GPU or physical-phone measurements. Frame pacing is noisy and non-ranking on this shared software renderer (A/B medians and p95 invert across cells); the tables are reported as observed, not as a performance claim.

**Frame pacing (rAF intervals and adapter renderTiming; adapter avg is CPU submission time, not GPU frame time):**

| Cell | A median / p95 / max ms | A fps | A map renders | A adapter avg ms | B median / p95 / max ms | B fps | B map renders | B adapter avg ms | Δ median / p95 ms (B−A) |
| --- | --- | ---: | ---: | ---: | --- | ---: | ---: | ---: | --- |
| desktop-day | 50 / 833.3 / 833.3 | 3.33 | 3 | n/a | 333.3 / 350 / 350 | 5 | 6 | 2.12 | 283.3 / -483.3 |
| phone-day | 16.7 / 466.7 / 466.7 | 5 | 4 | n/a | 166.8 / 216.6 / 216.6 | 8.57 | 8 | 1.54 | 150.1 / -250.1 |
| desktop-night | 50 / 916.6 / 916.6 | 2.22 | 2 | n/a | 50 / 366.6 / 366.6 | 5.56 | 5 | 0.64 | 0 / -550 |
| phone-night | 16.7 / 516.6 / 516.6 | 3.57 | 3 | n/a | 183.3 / 250 / 250 | 7.86 | 8 | 0.43 | 166.6 / -266.6 |

**Cold transfer bytes (fresh context dev resources; includes unminified lazy modules):**

| Cell | A total | B total | Δ total | A lazy engine | B lazy engine | Δ lazy engine | A atlas | B atlas | B kit | B fixture | B modules | B fonts |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| desktop-day | 8448939 | 12399032 | 3950093 | 327722 | 4345840 | 4018118 | 2526999 | 7225501 | 1238498 | 7525 | 3708353 | 90480 |
| phone-day | 7763200 | 11821933 | 4058733 | 327722 | 4345840 | 4018118 | 2184512 | 6682686 | 361728 | 7525 | 3708353 | 90480 |
| desktop-night | 8055513 | 12381881 | 4326368 | 327722 | 4345840 | 4018118 | 2442541 | 7208350 | 1238498 | 7525 | 3708353 | 90480 |
| phone-night | 8386497 | 12323810 | 3937313 | 327722 | 4345840 | 4018118 | 2807809 | 7184563 | 361728 | 7525 | 3708353 | 90480 |

**Resident memory ledger (B decoded textures/transfer bytes + geometry + foliage buffer bytes vs A architecture memory):**

| Cell | B textures transfer | B textures decoded | B geometry | B foliage | B resident estimate | A ledger resident | A first visible | A draws |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| desktop-day | 1232498 | 18157568 | 622944 | 31112 | 18811624 | 18706640 | 1077614 | 2 |
| phone-day | 356928 | 4526080 | 622944 | 23832 | 5172856 | 5075152 | 315696 | 2 |
| desktop-night | 1232498 | 18157568 | 622944 | 31112 | 18811624 | 18706640 | 1077614 | 0 |
| phone-night | 356928 | 4526080 | 622944 | 23832 | 5172856 | 5075152 | 315696 | 0 |

**Recovery:** `pass` — {"recoveryOk":true,"contextLossClasses":["fixture decode (block.json held 9s)","texture decode (facade-modular-albedo mip0 held 9s)"],"restoreSentinel":[{"kind":"fixture","ready":true,"sentinel":true,"glPassed":true},{"kind":"texture","ready":true,"sentinel":true,"glPassed":true}],"styleReloadRecovered":true,"removeReinsertRestored":true}

**UNVERIFIED device budgets:** hardware GPU frame times and driver VRAM are **UNVERIFIED**; physical-phone FPS/VRAM/thermal/battery/network budgets and production compressed-CDN/HAR transfer are **UNVERIFIED**. Phone 390×844 DPR2 is Chromium device emulation, not physical phone hardware. Software-only measurements cannot establish a device pass; none is claimed.

## 5. Rollback and default-route isolation

**How to remove B and the dependency:** remove the shared B adapter directory `front/src/designs/atlas/lib/world-shared/` (adapter/geometry/enhancements/projection/context as applicable), remove the vendored Three.js tree `front/vendor/three-0.180.0/`, and remove the lazy `./world-shared/adapter.ts` import, `?world=shared`/`world=three` preview branches, `worldShared*` lifecycle helpers and the P07d diagnostic-mode forwarding in `front/src/designs/atlas/lib/map-client.ts` (plus the dev preview fixture/asset references used only by that door). Leave the default route, dashboard, camera and native A path untouched; `?world=shared` is default-off. Native A (`?world=both&enhance=none`) still works with zero Three.js/adapter requests, and the default route/control is unchanged.

| Route | Status | Control status | Identical vs `1851c34` | Working sha256 | Control normalized sha256 |
| --- | ---: | ---: | --- | --- | --- |
| `/explore` | 200 | 200 | true | `43d3065357dda698…` | `43d3065357dda698…` |
| `/explore?city=tulum` | 200 | 200 | true | `539e7e42e2fd57e9…` | `539e7e42e2fd57e9…` |
| `/explore?city=tulum&hood=aldea%20zama` | 200 | 200 | true | `a54ced812b7c9eac…` | `a54ced812b7c9eac…` |
| `/explore?city=tulum&hood=aldea%20zama&dev=muwan` | 200 | 200 | true | `690adfb456a19765…` | `690adfb456a19765…` |

| Control | worldOn | worldMode | Three requests | Adapter requests | Native module requests | Page errors | Console errors |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| default route (no world flag) | false | n/a | 0 | 0 | 0 | 0 | 0 |
| native A `world=both&enhance=none` | true | both | 0 | 0 | 1 | 0 | 0 |

Normalization replaces only the dev origin/port and the committed `1851c34` checkout path prefix `/home/admin/p07d-base-1851c34` → `/home/admin/hp-atlas-living-light`; no markup differences were hidden. Default SSR is **4/4 identical** to committed `1851c34`; default route is `worldOn:false` with **0 Three.js / 0 adapter requests**; native A has `worldOn:true`, `mode:"both"` with **0 Three.js / 0 adapter requests**.

## 6. Honest defects, limitations, failures and UNVERIFIED

- **Inherited P06b roofscape repeated motif:** close roof diagnostics still show the repeated weathered surface motif baked into the frozen P06b roofscape surface tile; P07c out-of-phase mixing/weathering does not erase it. Frozen P06b kit untouched; no new stain texture added.
- **Inherited flat/subtle tan facade at seam:** the seam buildings are material-only (`#350`, `#349`, `#356`, `#9` have 0 recessed openings in the frozen fixture); neighboring tan/flat walls visible in close frames remain subtle/flat, and only roof props/gable synthetic diagnostic provide geometry relief. The gable jamb diagnostic is labelled separately and is not a real listing building.
- **Inherited flat dark night buildings:** at 21:00 the building volumes are dark (window lighting/lamps/roads carry the night scene); B hides day surfaces and matches A closely but does not add night facade depth.
- **Software renderer only:** all browser measurements/renders are headed Chromium 145.0.7632.6 + SwiftShader software WebGL2 on a shared box. **Hardware GPU, physical-phone FPS/VRAM/thermal/battery/network budgets are UNVERIFIED.** Phone 390×844 DPR2 is Chromium/Playwright emulation (MapLibre phone tier), not physical phone hardware.
- **Harness `setMaxZoom(22)`:** coast/LOD/close diagnostic poses call `map.setMaxZoom(22)` beyond the committed style `maxZoom:17`; they are labelled harness diagnostics only and never change the default camera/door.
- **Unused vent template:** frozen P06 fixtures emit only `shade` and `tank` props; the vent template is implemented/CPU-tested (P07c) but no vent appears in live frozen-fixture frames.
- **Diagnostic shader modes:** clay and albedo-only are P07d harness diagnostics (`u_diagMode`), not a production user mode; only B has them.
- **Coast pose A/B tie:** the shared B preview fixture is localized at the Tulum seam, so at the coast diagnostic pose both variants show the common map/sea/sky (A and B frozen frames are byte-identical); the coast check therefore validates common horizon/highlight tracking, moving-vs-frozen sea phase and rejection of black bands, not a B seam enhancement.
- **Night diagnostic coverage split:** the dedicated night reduced-motion stills cover desktop B, desktop A and phone B; phone A has no separate clean/dashboard still in that diagnostic section, but is covered by the matched phone-night A|B journey stills/film and both phone-night reduced lifecycle loops.
- **Real-building geometry scope:** #350/#9 frozen seam buildings have no recessed openings; their geometry-on/off differences are small (meanAbs 0.020–0.054, local roof/parapet/props). The stronger jamb-reveal proof comes from the labelled synthetic P06 gable fixture, and roofscape relief is shader-assisted parapet/deck treatment plus instanced props; no claim is made that the real seam block has recessed jambs.
- **Crown family isolation:** counts come from adapter stats (broadleaf/palm instances) and overlap/structure change from two-bearing clay differences; per-instance family IDs are not separately labelled/segmented in 2D frames on SwiftShader.
- **LOD pixel rejection:** programmatic checks track three marked buildings + three crowns, projection return, A tier hysteresis (`material`↔`relief`), single owner/rapid reverse and B single shared instance; pixel-level rejection of floating bases/moving texture seams/one-frame flashes relies on the labelled LOD frames and human review.
- **Reverse UV/seed proof scope:** the browser fingerprint proves identical parts/batches/crown samples/fixture/ownership/pose/selection and byte-identical restored frames; full per-UV buffers are proven deterministic in the pure-CPU rebuild test (`scripts/test-atlas-world.mjs`, wired P07d suite) using frozen P06 fixtures, not exported from the live browser.
- **Film sampling/fallback:** SwiftShader CDP screencast emits at low frame rate; films are 6 fps encodings over full real 1× stage durations, aligned on max(A,B) stage duration, with static still fallback where no changed clip frame landed (region before screencast start; tail of some phone coast-out stages). No loading stalls were trimmed; no production compressed-HAR bandwidth claim.
- **Diagnostic capture failures resolved during harness development (final runs exit 0):** early lifecycle iteration hit a shadowed local `base` variable in the harness; the night-loop invariant initially asserted daytime ownership masking instead of the R9 night contract; frame checks referenced the wrong wrapper path; phone CDP clips were capped at 420 frames (raised cap to 1200 and used `everyNthFrame:2` for phone, then recaptured journey); reverse clean shots recreated overlay/pin chrome and compared padded vs zero-padding projections (the reverse attempt now navigates Baktun→Muwan through the live workspace, preserves padding, hides `.cw__pins`/context/reveal overlays and recaptures `--only reverse`; final `before`/`after-interruption`/`after-rebuild` frames are byte-identical with meanAbs 0); building `#356` was material-only with zero geometry toggle difference (replaced second real building with `#9` roof tanks and added labelled gable jamb diagnostic); the night repaint test already compared before vs after explicit repaint (now measures `framesSettled` before triggering repaint, yielding `framesStable:true`, `settledRenders:0`). Final capture sections all report `failures:0`, and `run.json` keeps zero failing checks.
- **Stop D is open:** `decision.md` is absent/empty by design; no agent verdict is recorded. The recommendation is **A on a passing visual tie (recommended)**; the owner records the actual verdict before P08.

## 7. Commands and exits (observed)

All commands below were run from `/home/admin/hp-atlas-living-light` at base commit `1851c34`.

| Command | Exit | Observed result |
| --- | ---: | --- |
| `xvfb-run -a -s "-screen 0 1600x1000x24" node scripts/capture-atlas-world-p07d.mjs --base http://127.0.0.1:4348 --ssr-control http://127.0.0.1:4350 --ssr-control-prefix /home/admin/p07d-base-1851c34 --only controls` | 0 | controls section: SSR 4/4 identical vs 1851c34; default worldOn=false 0 Three/adapter requests; native A worldOn=true 0 Three/adapter requests; 0 failures |
| `xvfb-run -a -s "-screen 0 1600x1000x24" node scripts/capture-atlas-world-p07d.mjs --base http://127.0.0.1:4348 --ssr-control http://127.0.0.1:4350 --ssr-control-prefix /home/admin/p07d-base-1851c34 --only lifecycle` | 0 | 46/46 lifecycle checks pass; remove/reinsert, style reload, fixture+texture decode loss, 10 journey loops; 0 unexpected errors; 0 failures |
| `xvfb-run -a -s "-screen 0 1600x1000x24" node scripts/capture-atlas-world-p07d.mjs --base http://127.0.0.1:4348 --ssr-control http://127.0.0.1:4350 --ssr-control-prefix /home/admin/p07d-base-1851c34 --only journey` | 0 | 8 runs (4 cells x A/B) x 8 stages complete; 0 errors; 0 failures; outside-git clips written |
| `xvfb-run -a -s "-screen 0 1600x1000x24" node scripts/capture-atlas-world-p07d.mjs --base http://127.0.0.1:4348 --ssr-control http://127.0.0.1:4350 --ssr-control-prefix /home/admin/p07d-base-1851c34 --only visual` | 0 | coast/stationary/LOD/close/night completed; initial reverse clean mismatch found and later recaptured; 0 section failures |
| `xvfb-run -a -s "-screen 0 1600x1000x24" node scripts/capture-atlas-world-p07d.mjs --base http://127.0.0.1:4348 --ssr-control http://127.0.0.1:4350 --ssr-control-prefix /home/admin/p07d-base-1851c34 --only reverse` | 0 | reverse before/after-interruption/after-rebuild frameDiff meanAbs=0, padding/pose/parts/R7 selection match; merged over visual.reverse; 0 failures |
| `node scripts/test-atlas-world.mjs` | 0 | 982 checks, 982 passed, 0 failed (includes wired P07d lifecycle/Stop D package suite + pure-CPU deterministic rebuild test) |
| `node scripts/analyze-atlas-world-p07d.mjs` | 0 | 120 checks: 107 pass, 0 fail, 13 UNVERIFIED; 0 failures; 4 outside-git films hash-verified; artifact manifest hashed |
| `node scripts/test-atlas-focus-motion.mjs` | 0 | test-atlas-focus-motion: all assertions passed |
| `node scripts/test-atlas-focus-view.mjs` | 0 | test-atlas-focus-view: all assertions passed |
| `node scripts/test-atlas-arrival.mjs` | 0 | arrival: 22.8s - glide in (0.46 -> 0.65 levels/s), roof-height close pass at z16.28/pitch 60 sweeping 31 deg, climb-out 1166 m of ground turning a further 26 deg |
| `node scripts/test-atlas-discovery-state.mjs` | 0 | discovery state: URL validation, selection replacement and canonical URLs OK |
| `node scripts/test-atlas-discovery-view.mjs` | 0 | discovery view: zoom for scale, hierarchy, clamps, reading line and boundary margins OK |
| `node scripts/test-atlas-focus.mjs` | 0 | focus metrics: medians, counts, reasons, domain, delta, keys, subjects and revisions OK |
| `node scripts/test-atlas-journey.mjs` | 0 | 3675 journey assertions passed (the original 22 check groups kept, plus the geographic tour, the direct flight and the heading) |
| `node scripts/test-atlas-workspace-state.mjs` | 0 | workspace state: scope, stale answers, area summaries, ranking and labels OK |
| `npm --prefix front run build` | 0 | Astro/Cloudflare build complete; Server built in 3.48s |
| `git diff --check` | 0 | no whitespace errors (empty output) |

All commands were run from `/home/admin/hp-atlas-living-light` on the working tree at base commit `1851c34`; all P07d changes remain uncommitted. Capture commands were run sequentially (one Chromium at a time under Xvfb + SwiftShader); gate logs are in `logs/gate-*.log`, capture logs in `logs/capture-*.log`, and analyzer log in `logs/analyze-p07d.log`. No commit, deploy, upload, R2 spend, paid generation, wh-dispatch or map-set rebuild was performed.

Capture commands used to assemble `capture.json` (all under Xvfb + SwiftShader, one Chromium at a time, exit 0): `--only controls` (final controls), `--only lifecycle` (lifecycle, 46/46), `--only journey` (8 runs × 8 stages), `--only visual` (coast/stationary/LOD/close/night) and `--only reverse` (recapture after the harness fix; final reverse `frameDiff` 0). Raw gate logs are under `logs/` and `/home/admin/p07d-*.log`; artifact hashes for the package are in `run.json` (excluding `run.json` itself and the analyzer log).

## 8. Files changed/added (all uncommitted)

Production/source: `front/src/designs/atlas/lib/map-client.ts` (P07d lifecycle/recovery wiring, order/label restore, diagnostic forwarding), `front/src/designs/atlas/lib/world-shared/adapter.ts` (diagnostic clay/albedo shader uniform + API/stats). Scripts/tests: `scripts/capture-atlas-world-p07d.mjs` (new), `scripts/analyze-atlas-world-p07d.mjs` (new), `scripts/test-atlas-world-p07d.mjs` (new), `scripts/test-atlas-world.mjs` (wires P07d suite). Evidence: `docs/evidence/atlas-world-focus/P07d/` (`README.md`, `report.md`, `capture.json`, `comparison.json`, `run.json`, `checks/`, `frames/`, `motion/`, `logs/`). Large 1× films/clips live outside git at `/home/admin/atlas-p07d-films/` with stable paths + sha256 in `run.json`/`motion/journey-films.json`. Not touched: committed P05/P06/P07/P07c evidence and frozen P06 fixtures, pre-existing dirty docs/untracked P00/P02/concept assets, `front/package.json`, vendored Three pin content (unchanged dependency); no commit/deploy/upload/R2/paid generation.
