# P07 report — Three.js pin, default-off door, and live shared-context B preview (P07a + P07b)

**Status:** evidence complete for P07a + P07b on `feat/first-light` (base commit `b21e271`), captured on headed Chromium 145.0.7632.6 under Xvfb + SwiftShader software WebGL2 (one browser at a time). Work remains **uncommitted** for lead review. Stop D and any matched A/B comparison are **NOT CLAIMED** (P07c/P07d are out of scope).

**Scope gates honoured:** only P07a + P07b in `/home/admin/hp-atlas-living-light`. No P07c/P07d, no commit/deploy/upload/R2 spend/wh-dispatch/map-set rebuild, no paid generation. P06b/P06d/P06e evidence, committed P05/P06 frozen files, pre-existing dirty docs (`docs/ATLAS_IMMERSIVE_EXPERIENCE_PLAN.md`, `docs/ATLAS_LIVING_COAST_IMPLEMENTATION_PLAN.md`, `docs/art-direction/PLAN.md`) and untracked P00/P02/concept assets were not modified. The P06e test harness (`scripts/test-atlas-world-residency.mjs`) gained a narrow reconciliation for the committed owner decision in `b21e271` (filled `decision.md` with no P06e evidence edit); see §6.

## 1. P07a — dependency pin, provenance and default-off preview door

### Three.js pin (repo-local, no npm install, no symlinked node_modules mutation)

| Item | Observed value |
| --- | --- |
| Package / version / licence | `three` **0.180.0** / **MIT** (SPDX `MIT`) |
| Source | existing installed package copy at `/home/admin/scratch-inmers/node_modules/three` (no network fetch by P07a) |
| Recorded tarball integrity | `sha512-o+qycAMZrh+TsE01GqWUxUIKR1AL0S8pq7zDkYOQw8GqfX8b8VoCKYUoHbhiX5j+7hr8XsuHDVU6+gkQJQKg9w==` |
| Resolved URL (from existing scratch lockfile) | `https://registry.npmjs.org/three/-/three-0.180.0.tgz` |
| Repo-local vendor dir | `front/vendor/three-0.180.0` |
| Files (byte-exact) | `build/three.module.min.js` 338,908 B `e2b5ee6bccd3…`; `build/three.core.min.js` 381,124 B `61ba0df005b0…`; `LICENSE` 1,081 B `bfe119ea4fd4…`; `package.json` 4,635 B `aa42494664db…` |
| Vite alias | `find: /^three$/` -> `front/vendor/three-0.180.0/build/three.module.min.js` in `front/astro.config.mjs` |
| `front/package.json` dependency key | **none matching `/three/i`** (unchanged, sha256 `e2b3568a8e80…`) |
| npm lockfile | **no record added**; no repo lockfile diff; `front/package-lock.json` absent; root `package-lock.json` unchanged (`58fb2818c2f8…`, 315,512 B) |
| Installed MapLibre runtime | **5.24.1** `maplibre-atlas.js`, 1,067,111 B, sha256 `81f16e8e2217bbfcb547a075502933e4825f37e8ae344cf54504c8937f9d2768`, map asset set `857163f0c0d1` |

**Lazy compressed cost** (`front production build (astro build) dist/client/_front, gzip -9 via node zlib`; gzip -9):

| Chunk | Raw bytes | Gzip bytes | Note |
| --- | ---: | ---: | --- |
| Three chunk `three.module.min.CJPW1x2K.js` | 693,130 | 173,518 | vendored module+core 720,032 B bundled as one lazy chunk |
| Shared adapter chunk `adapter.BIpM-8iU.js` | 51,525 | 17,112 | world-shared adapter + geometry/projection/context |
| Existing shared CPU chunk `diagnostics.CV9ATWin.js` | 68,048 | 21,389 | P06a/P06b CPU modules reused by native A too |
| **Cold B total (worst case)** | **812,703** | **212,019** | excludes kit WebP textures (1,232,498 B transfer in the desktop capture) |

- **Door parsing:** `parseWorldFlag` maps absent/`off`/unknown -> `null` (default-off), `shared`/`three` -> `"shared"`, and keeps `architecture`/`foliage`/`both`/`on`/`1` -> existing values unchanged; `?atmosphere=on|water|sky|both` parsing unchanged. Deterministic tests cover all values and `atmosphere` parsing.
- **Retained across same-page navigation:** `workspace-state.urlFor` and `discovery-state.urlFor` both start from `new URL(current.href)` and only set their own selection keys, so `world=shared`, `t`, `date`, `enhance` survive workspace/discovery URL updates (asserted in `test-atlas-world-p07.mjs`).
- **Lazy isolation:** the default route (`/explore?...` with no `world`) and native A (`?world=both`) requested **zero** Three modules and **zero** world-shared adapter modules; the default route also requested zero preview fixture/kit asset families (the 8 treesArchive requests are existing baseline map archive traffic). On shared cells Three was requested only after useful geography (see §3).

## 2. P07b — shared-context Three.js adapter (MapLibre layer)

- **Isolation and order:** `map-client.ts` has no static `three` or `world-shared` import; `startWorldShared()` dynamically imports `./world-shared/adapter.ts` inside the post-`performance.mark("atlas:handover")` `reveal()` path, and the native branch early-returns for `WORLD === "shared"`. Inside the adapter, `await import("three")` runs only after the fixture, P06a mesh, P06b kit textures, and tree archive records have loaded.
- **MapLibre custom layer:** `createSharedWorldLayer` implements `onAdd`/`render(gl, args)`/`onRemove` against installed MapLibre 5.24.1 (`args.modelViewProjectionMatrix`, `map.transform.worldSize/width/height`, `cameraPosition`). It constructs `new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl, ... })` with `autoClear=false`; it never calls `setSize`, `setPixelRatio`, `setAnimationLoop`, never creates a shadow render target/context, and never calls `forceContextLoss`. It updates the viewport only when the map's drawing-buffer size changes. `renderer.resetState()` is called before each draw; `renderer.dispose()` on teardown/context restore.
- **Projection:** `clipFromLocal = clipFromMap * mapFromLocal` is composed in `Float64Array` per frame before one Float32 upload. `mapFromLocal` follows the required world-pixel XY / metre Z convention once: `(W*x + W*s*e, W*y - W*s*n, baseMetres + u)` with north reflection explicit (`m[5] < 0`); no second convention or extra base-height translation is applied. `projectionSupported` rejects globe/vertical-perspective/non-Mercator projections and bad/non-finite inputs before composing.
- **Camera:** a matrix-driven `THREE.Camera` with `matrixAutoUpdate=false`, `matrixWorldAutoUpdate=false`, identity `matrix`/`matrixWorld`/`matrixWorldInverse`, projection and inverse maintained from the composed matrix; shaders receive explicit local eye (`u_camPosENU`) and sun/light uniforms (`u_lightDir`, etc.). `scene.matrixWorldAutoUpdate=false`. Architecture is single-sided (`FrontSide`, winding/reflection accounted); foliage cards are explicitly `DoubleSide` canopy cutouts.
- **Scene content:** existing P06a seam-block mesh (3 fixture features) + validated roof-prop instance rendered with P06b facade/roof textures (albedo + mask DataTextures, anisotropic capped), plus deterministic world-anchored canopy cutout cards built from real tree-archive tile records (desktop cap 190 / mobile cap 120, 4 palm/5 broadleaf cards per tree). At the seam pose the live scene reports [{"sheet":"facade","vertices":108,"triangles":36},{"sheet":"roof","vertices":216,"triangles":72}], roof props 1, foliage {"trees":190,"vertices":5520,"triangles":1840,"archiveRecords":43811}.
- **Ownership / no duplicated native draws:** on day frames the shared layer masks the 4 native building layers for the 3 replaced fixture tuples (`ownership.masked:true`, 4 layers, reliable 3-key filter) and owns the coarse canopy (`coarseTreesDisabled:true`), restoring native filters/trees on fallback, context loss, teardown or at night. `queryRenderedFeatures` over the masked native layers at the seam pose returned **0** features matching the owned tuples (no duplicated native draws underneath B). Native neighbour buildings outside the seam block remain visible. At night (`dayVisible:false`) the B day surfaces are hidden, ownership is unmasked so native windows render, and B foliage remains drawn (night draw call count < day).
- **Framebuffer / GL state / sentinel / teardown:** every boundary frame snapshots GL state before and after rendering and compares digests; `framebufferPolicy` refuses a non-default framebuffer binding (fail-back restores state and records a fallback instead of binding null). A labelled magenta sentinel (`P07B-SENTINEL`) is read before and after `resetState` + state restore; owned geometries/materials/textures/renderer are disposed once (double-dispose counter recorded). The live MapLibre pass always targets the default framebuffer, so the non-default fail-back branch is verified by pure policy tests/source contract rather than triggered live; live framebuffer checks all matched the default target.

## 3. Live browser observations (headed Chromium / SwiftShader)

### Matrix probes — origin/east/north/raised/seam vs `map.project`

All probes were measured in live pages at the seam block with the map's own transform. `visibleCount=5` at every wide pose means all five diagnostic points (origin, east 60 m, north 60 m, raised 18 m, seam on the tile boundary) were on screen and compared. The maximum visible error across **13** probe poses (DPR1 and DPR2, bearings, pitches, resize) was **8.63e-9 CSS px** (limit 1 CSS px).

| Pose | Browser DPR | Canvas pixelRatio | Zoom / pitch / bearing | Visible | Max visible error (CSS px) |
| --- | ---: | ---: | --- | ---: | ---: |
| `desktop-day-wide` | 1 | 1 | 17.20 / 35 / 0 | 5 | 6.33e-9 |
| `desktop-day-b60-p50` | 1 | 1 | 17 / 50 / 60 | 5 | 4.18e-9 |
| `desktop-day-b300-p20` | 1 | 1 | 17 / 20 / -60 | 5 | 6.21e-9 |
| `desktop-day-resize` | 1 | 1 | 17 / 40 / 30 | 5 | 4.45e-9 |
| `phone-day-wide` | 2 | 1.5 | 17.20 / 35 / 0 | 5 | 3.04e-9 |
| `phone-day-b60-p50` | 2 | 1.5 | 17 / 50 / 60 | 5 | 7.57e-9 |
| `phone-day-b300-p20` | 2 | 1.5 | 17 / 20 / -60 | 5 | 5.36e-9 |
| `phone-day-resize` | 2 | 1.5 | 17 / 40 / 30 | 5 | 6.90e-9 |
| `desktop-night-wide` | 1 | 1 | 17.20 / 35 / 0 | 5 | 6.33e-9 |
| `phone-night-wide` | 2 | 1.5 | 17.20 / 35 / 0 | 5 | 3.04e-9 |
| `desktop-dpr2-wide` | 2 | 2 | 16.80 / 35 / 0 | 5 | 5.06e-9 |
| `desktop-dpr2-b75` | 2 | 2 | 16.60 / 45 / 75 | 5 | 8.63e-9 |
| `desktop-dpr2-resize` | 2 | 2 | 16.50 / 40 / 30 | 5 | 4.31e-9 |

Per-point errors: `desktop-day-wide/origin` 3.34e-9 px, `desktop-day-wide/east` 3.19e-9 px, `desktop-day-wide/north` 6.33e-9 px, `desktop-day-wide/raised` 6.36e-10 px, `desktop-day-wide/seam` 2.68e-9 px, `desktop-day-b60-p50/origin` 1.28e-9 px, `desktop-day-b60-p50/east` 1.80e-9 px, `desktop-day-b60-p50/north` 1.05e-9 px, `desktop-day-b60-p50/raised` 7.99e-10 px, `desktop-day-b60-p50/seam` 4.18e-9 px, `desktop-day-b300-p20/origin` 5.68e-9 px, `desktop-day-b300-p20/east` 5.67e-9 px, `desktop-day-b300-p20/north` 6.21e-9 px, `desktop-day-b300-p20/raised` 9.68e-10 px, `desktop-day-b300-p20/seam` 5.41e-9 px, `desktop-day-resize/origin` 4.45e-9 px, `desktop-day-resize/east` 2.40e-9 px, `desktop-day-resize/north` 2.73e-9 px, `desktop-day-resize/raised` 1.32e-9 px, `desktop-day-resize/seam` 2.41e-9 px, `phone-day-wide/origin` 1.91e-9 px, `phone-day-wide/east` 1.83e-9 px, `phone-day-wide/north` 1.46e-9 px, `phone-day-wide/raised` 1.03e-9 px, `phone-day-wide/seam` 3.04e-9 px, `phone-day-b60-p50/origin` 6.69e-9 px, `phone-day-b60-p50/east` 5.45e-9 px, `phone-day-b60-p50/north` 3.52e-9 px, `phone-day-b60-p50/raised` 1.99e-12 px, `phone-day-b60-p50/seam` 7.57e-9 px, `phone-day-b300-p20/origin` 7.85e-10 px, `phone-day-b300-p20/east` 1.69e-9 px, `phone-day-b300-p20/north` 2.56e-9 px, `phone-day-b300-p20/raised` 1.66e-10 px, `phone-day-b300-p20/seam` 5.36e-9 px, `phone-day-resize/origin` 6.90e-9 px, `phone-day-resize/east` 4.43e-9 px, `phone-day-resize/north` 3.05e-9 px, `phone-day-resize/raised` 2.29e-9 px, `phone-day-resize/seam` 4.88e-9 px, `desktop-night-wide/origin` 3.34e-9 px, `desktop-night-wide/east` 3.19e-9 px, `desktop-night-wide/north` 6.33e-9 px, `desktop-night-wide/raised` 6.36e-10 px, `desktop-night-wide/seam` 2.68e-9 px, `phone-night-wide/origin` 1.91e-9 px, `phone-night-wide/east` 1.83e-9 px, `phone-night-wide/north` 1.46e-9 px, `phone-night-wide/raised` 1.03e-9 px, `phone-night-wide/seam` 3.04e-9 px, `desktop-dpr2-wide/origin` 2.44e-9 px, `desktop-dpr2-wide/east` 4.03e-9 px, `desktop-dpr2-wide/north` 1.78e-9 px, `desktop-dpr2-wide/raised` 7.60e-10 px, `desktop-dpr2-wide/seam` 5.06e-9 px, `desktop-dpr2-b75/origin` 8.63e-9 px, `desktop-dpr2-b75/east` 6.21e-9 px, `desktop-dpr2-b75/north` 3.85e-9 px, `desktop-dpr2-b75/raised` 1.73e-10 px, `desktop-dpr2-b75/seam` 5.36e-9 px, `desktop-dpr2-resize/origin` 3.07e-9 px, `desktop-dpr2-resize/east` 4.31e-9 px, `desktop-dpr2-resize/north` 3.29e-9 px, `desktop-dpr2-resize/raised` 3.79e-10 px, `desktop-dpr2-resize/seam` 2.09e-9 px.

### Per-cell B render state, GL proof and sentinel

| Cell | Viewport / DPR | Day visible | Draws / triangles | Ownership masked | Coarse trees disabled | GL mismatch frames | Pre/Post GL digest | Sentinel before/after (magenta) |
| --- | --- | --- | ---: | --- | --- | ---: | --- | --- |
| `desktop-day` | 1440×900 / 1 | true (opacity 1) | 3 / 1948 | true (4 layers) | true | 0 of 66 (constructor 0) | 399355341 / 399355341 | ok [255,0,255,255]->[255,0,255,255] Δ0, preMismatches 0 |
| `phone-day` | 390×844 / 2 | true (opacity 1) | 3 / 1266 | true (4 layers) | true | 0 of 96 (constructor 0) | 3854018581 / 3854018581 | ok [255,0,255,255]->[255,0,255,255] Δ0, preMismatches 0 |
| `desktop-night` | 1440×900 / 1 | false (opacity 0) | 1 / 1840 | false (0 layers) | true | 0 of 42 (constructor 0) | 809370573 / 809370573 | ok [255,0,255,255]->[255,0,255,255] Δ0, preMismatches 0 |
| `phone-night` | 390×844 / 2 | false (opacity 0) | 1 / 1158 | false (0 layers) | true | 0 of 55 (constructor 0) | 1846373192 / 1846373192 | ok [255,0,255,255]->[255,0,255,255] Δ0, preMismatches 0 |

All cells report `glError:0`, `renderer.autoClear:false`, `suppliedContext:true`, `forbiddenCalls` all zero, `framebuffer.failbacks:0`, `framebuffer.lastBindingKind:default`, and `framebuffer.matchedFrames === framebuffer.checks`; sentinel proofs report `stateResetCalled:true` and `restoreCalled:true`. `glState.totalMismatches` was **0** across all observed boundary frames; no cell recorded fallback events or page/console errors. Day cells draw 3 calls (facade + roof + foliage) and night cells draw 1 (foliage), matching the day-surface/night-ownership contract.

### B on/off frame diffs (visibility, foreground occlusion vs native neighbours, no native duplicate)

Each seam frame was captured with `atlas-world-shared` visible and then with only that layer's visibility set to `none` (ownership masks remain in place; the diff therefore measures B's own foreground contribution over the same masked map).

| Cell | Seam frame | Changed pixel share | Mean abs diff | Unchanged share | Detail gain (ΔstdLuma) |
| --- | --- | ---: | ---: | ---: | ---: |
| `desktop-day` | `frames/integrated/desktop-day-seam.jpg` | 0.1229 | 3.549 | 0.8771 | 0.247 |
| `phone-day` | `frames/integrated/phone-day-seam.jpg` | 0.0998 | 1.954 | 0.9002 | 1.528 |
| `desktop-night` | `frames/integrated/desktop-night-seam.jpg` | 0.0539 | 0.758 | 0.9461 | 0.516 |
| `phone-night` | `frames/integrated/phone-night-seam.jpg` | 0.0714 | 1.143 | 0.9286 | 0.877 |

B visibly contributes in all 4 cells (day architecture + canopy, night canopy). B's foreground covers the replaced seam-block area while the remainder of the frame (native neighbours) is unchanged; combined with the 0 masked-native query matches and 4 masked layers, there are no duplicated native draws underneath B. Masked-native query layers: {"layers":["buildings-wall","buildings-bevel","buildings","buildings-flat"],"matchingMaskedFeatures":0}.

### Lazy loading and network isolation

| Route/cell | Three requests | Adapter module requests | Fixture / kit texture / tree archive requests | Three request after useful geography |
| --- | ---: | ---: | --- | --- |
| `desktop-day` (shared) | 2 | 4 | 1 / 20 / 17 | yes (handover mark 2977.4 ms, three start 64231.6 ms, data loaded 64231.1 ms, three imported 67767.5 ms) |
| `phone-day` (shared) | 2 | 4 | 1 / 16 / 8 | yes (handover mark 2965 ms, three start 24054.1 ms, data loaded 24053.7 ms, three imported 25159.1 ms) |
| `desktop-night` (shared) | 2 | 4 | 1 / 20 / 10 | yes (handover mark 3020.3 ms, three start 63842.8 ms, data loaded 63842.4 ms, three imported 66771.4 ms) |
| `phone-night` (shared) | 2 | 4 | 1 / 16 / 8 | yes (handover mark 3570.3 ms, three start 26580.7 ms, data loaded 26580.3 ms, three imported 28104.8 ms) |
| default route (`/explore?...` no world) | **0** | **0** | 0 / 0 / 8 (existing archive only) | n/a |
| native A (`?world=both`) | **0** | **0** | 1 / 20 / 16 | n/a |

Shared cells requested 2 Three modules (`three.module.min.js` and `three.core.min.js`) and the adapter/geometry/projection/context modules only on the shared door; preview fixture/kit responses were HTTP 200 and treesArchive range fetches 200/206 with zero 4xx/5xx and zero fixture/kit/tree 404s. Default route reports `worldOn:false`, `atmosphere.on:false`, live/useful true, zero errors; native A reports `mode:"both"`, architecture ready, foliage ready/owner native, ownership masked, coarse trees disabled, zero fallback events, zero errors. The native route requested the native module (`1`) and no Three/adapter.

### Default SSR 4/4 vs committed-HEAD control

Working-tree dev SSR was fetched for the 4 P04 routes and compared byte-for-byte with the committed-HEAD (`b21e271`) control dev server on the same live content after normalizing only dev-injected origin/port and worktree path strings. **4/4 identical.**

| Route | Working status | Control status | Identical | Working sha256 |
| --- | ---: | ---: | --- | --- |
| `/explore` | 200 | 200 | **yes** | `43d3065357dda6989d45fe2dcf3f3fc52d23fd3b9a261655f329228adceb7f0a` |
| `/explore?city=tulum` | 200 | 200 | **yes** | `539e7e42e2fd57e97452ff392e42920787654adbcb425710bb166c3845728efd` |
| `/explore?city=tulum&hood=aldea%20zama` | 200 | 200 | **yes** | `a54ced812b7c9eacc126601b2c79bcfbb42252e10b2f5676de326d405fadeb0d` |
| `/explore?city=tulum&hood=aldea%20zama&dev=muwan` | 200 | 200 | **yes** | `690adfb456a19765e13f960f16453cecd042bb3c2c1208de9bc7f619e574fd5b` |

### DPR2 diagnostics: probes, context loss/restore, teardown

- **DPR2 probes:** `desktop-dpr2-wide`: DPR 2, canvas `1600×922` pixelRatio 2, visible 5, maxVisibleError 5.06e-9 px; `desktop-dpr2-b75`: DPR 2, canvas `1600×922` pixelRatio 2, visible 5, maxVisibleError 8.63e-9 px; `desktop-dpr2-resize`: DPR 2, canvas `1400×802` pixelRatio 2, visible 5, maxVisibleError 4.31e-9 px.
- **Context loss/restore:** before loss ready true, ownership masked true, coarse trees disabled true; on loss `contextLost:true`, `world.context.loss:1`, ownership masked false, coarse disabled false; restore succeeded `true`, `restoreCount:1`, ready true, ownership masked true, coarse disabled true, GL mismatches 0, framebuffer failbacks 0, probes pass true (max 1.25e-8 px). The known MapLibre context-race page error `Cannot read properties of null (reading 'projection')` occurred 1 time(s), matching the committed-HEAD control recorded in P06e; unexpected page errors: 0.
- **Teardown/dispose:** `removeLayer` observed `onRemoveCount:2`, phase `disposed`, ready false, disposed {"geometries":10,"materials":10,"textures":8,"renderer":2,"total":30,"doubleDispose":0}; ownership masked false, coarse trees disabled false, native filter restored (no ownership keys: true), layer absent `false`.

## 4. Frames

| Frame id | File | Dimensions | Bytes | sha256 (prefix) |
| --- | --- | --- | ---: | --- |
| `desktop-day-dashboard` | `frames/integrated/desktop-day-dashboard.jpg` | 1440×900 | 235682 | `27539851f5448241…` |
| `desktop-day-seam` | `frames/integrated/desktop-day-seam.jpg` | 1440×833 | 117818 | `bf52fe4646202d23…` |
| `phone-day-dashboard` | `frames/integrated/phone-day-dashboard.jpg` | 780×1688 | 162054 | `f34fffd045a0ac7e…` |
| `phone-day-seam` | `frames/integrated/phone-day-seam.jpg` | 780×1040 | 36473 | `83d0b4191f1e54e3…` |
| `desktop-night-dashboard` | `frames/integrated/desktop-night-dashboard.jpg` | 1440×900 | 198278 | `0bd950afbbc4a87b…` |
| `desktop-night-seam` | `frames/integrated/desktop-night-seam.jpg` | 1440×833 | 76178 | `5a675277d7c2dc45…` |
| `phone-night-dashboard` | `frames/integrated/phone-night-dashboard.jpg` | 780×1688 | 135853 | `48e9b1e4eb40d63f…` |
| `phone-night-seam` | `frames/integrated/phone-night-seam.jpg` | 780×1040 | 24956 | `c18da773a31330ec…` |

Additional diagnostic frames: `frames/diagnostics/*-seam-b-off.jpg` for each cell, `frames/diagnostics/desktop-dpr2-probes.jpg`, `frames/diagnostics/desktop-dpr2-after-restore.jpg`.

Capture notes: phone frames are 390×844 CSS at DPR2 (dashboard 780×1688; clean map crop 780×height); desktop frames are 1440×900 CSS at DPR1 (dashboard 1440×900; clean seam crop 1440×833). All frames are non-blank (stdLuma/entropy checks in `checks/visual-metrics.json`). Seam-close crop calls the harness-only `setMaxZoom(22)`; committed style maxZoom is 17.

## 5. Commands and exits (observed)

| Command | Exit | Observed result |
| --- | ---: | --- |
| `xvfb-run -a node scripts/capture-atlas-world-p07.mjs --base http://127.0.0.1:4348 --ssr-control http://127.0.0.1:4349 --ssr-control-prefix /home/admin/.cache/opencode-tmp/opencode/p07-head/` | 0 | 4 shared cells + diagnostics + 2 controls captured; manifest failures 0; SSR 4/4 identical; `logs/capture-p07.log`, `capture.json`. |
| `node scripts/analyze-atlas-world-p07.mjs` | 0 | 59 checks passed, 0 failed; 25 artifacts hashed; `logs/analyze-p07.log`, `checks/visual-metrics.json`, `run.json`. |
| `node scripts/test-atlas-world.mjs` | 0 | aggregate suite passed (including P07a/P07b deterministic checks and P07 evidence manifest); `logs/test-atlas-world.log`. |
| 8 P04 suites (`focus-motion`, `focus-view`, `arrival`, `discovery-state`, `discovery-view`, `focus`, `journey`, `workspace-state`) | 0 | all 8 suites exited 0 (journey 3675 assertions); `logs/suites-p04.log`. |
| `npm --prefix front run build` | 0 | Astro build complete; chunk/lazy costs recorded in `PIN.json`; `logs/front-build.log`. |
| `git diff --check` | 0 | no whitespace errors; `logs/git-diff-check.log`. |

## 6. Lead review notes, defects, gaps and UNVERIFIED

- **Scope:** only P07a + P07b preview B lane evidence is claimed. Native A was rejected by owner decision `b21e271`; this evidence does **not** claim matched comparison, Stop D, or P07c/P07d, and leaves all changes uncommitted for lead review.
- **Software renderer only:** all browser measurements are headed Chromium 145.0.7632.6 + SwiftShader software WebGL2 on a shared Linux box. **GPU/hardware and physical-phone FPS/VRAM/budgets are UNVERIFIED**; phone frames use Chromium emulation at 390×844 DPR2 with MapLibre phone tier and canvas pixel ratio 1.5, while the DPR2 probe proof includes a desktop 800×520 DPR2 context with canvas pixel ratio 2.
- **Projection convention / fixture north scale:** the required guide world-pixel convention uses one latitude-scaled `s` for local XY (`W*x + W*s*e`, `W*y - W*s*n`). The seam fixture records `metresPerDegreeLat=110574` while the spherical guide scale differs by ~0.56% north–south (~1 m at the block's 176 m extent, a few CSS px at the harness-only close pose). Probes validate the required guide convention against `map.project` to ~e-8 CSS px; B's placement versus a per-vertex fixture-projection placement (native P06a) may carry that small north offset. This is recorded as a known convention gap rather than hidden or fixed with a second convention.
- **Ownership scope:** only the 3 replaced seam-block tuples are masked in 4 native building layers and the coarse canopy is disabled while B foliage owns it; unrelated native neighbour buildings/roof-detail archive layers remain native. Night correctly unmasks native windows; B day surfaces are hidden at night.
- **Framebuffer fail-back:** the non-default framebuffer fail-back path is verified by deterministic policy tests and source contract; live MapLibre always passed the default framebuffer, so `failbacks:0` is observed and the non-default branch is not exercised live.
- **Sentinel/teardown:** sentinel uses the labelled magenta square read before/after `resetState` + state restore; teardown via layer removal disposes owned resources with `doubleDispose:0`. A real `removeLayer` teardown was exercised after a context restore cycle; context-loss page error is the same known MapLibre race error reproduced on the committed-HEAD control in P06e.
- **Harness/diagnostic caveats:** the seam-close pose calls `map.setMaxZoom(22)` beyond committed `maxZoom:17` and is labelled diagnostic; preview frames use `&enhance=none` for SwiftShader capture; dev favicon `/favicon.ico` 404 console noise is filtered as ambient and is not a page error or preview asset.
- **P06e stale test reconciliation:** commit `b21e271` filled `P06e/decision.md` with the owner decision after the P06e manifest was frozen. P06e evidence files were not edited; `scripts/test-atlas-world-residency.mjs` now accepts only that committed owner-decision content for `decision.md` (still hash-exact for every other P06e artifact) and accepts owner-filled or skeleton decision state, so `test-atlas-world.mjs` passes without modifying P06b/P06d/P06e evidence.
- **UNVERIFIED sections:** hardware GPU/phone performance and driver VRAM; physical-device touch/battery/thermal/network-cold behavior; non-default framebuffer live trigger; visual art sign-off/Stop D; P07c/P07d matched comparison.

## 7. Files changed (uncommitted)

Production/tests/scripts (all **uncommitted**):

- `front/vendor/three-0.180.0/` (new) — vendored `three.module.min.js`, `three.core.min.js`, `LICENSE`, `package.json`, plus `PIN.json` (exact version/licence/integrity/files/MapLibre/lazy cost).
- `front/astro.config.mjs` — repo-local Vite alias `^three$` -> vendored minified module.
- `front/src/designs/atlas/lib/skysea.mjs`, `skysea.d.mts` — `parseWorldFlag` accepts `shared`/`three` -> `"shared"` while preserving existing modes.
- `front/src/designs/atlas/lib/world-shared/projection.ts`, `context.ts`, `geometry.ts`, `adapter.ts` (new) — pure projection/composition; GL snapshot/restore/framebuffer/sentinel/ledger; P06a/P06b architecture + tree foliage geometry; lazy Three.js MapLibre custom layer shared adapter.
- `front/src/designs/atlas/lib/map-client.ts` — shared door wiring, post-handover lazy import, ownership mask/restore (including context-loss filter retention), coarse-canopy ownership, light/context hooks, shared diagnostics API.
- `scripts/test-atlas-world-p07.mjs` (new), `scripts/test-atlas-world.mjs` — deterministic P07a/P07b checks wired into the aggregate suite; `scripts/test-atlas-world-residency.mjs` — narrow P06e decision reconciliation noted above.
- `scripts/capture-atlas-world-p07.mjs`, `scripts/analyze-atlas-world-p07.mjs` (new) — headed Chromium/Xvfb capture and sharp-based deterministic analyzer.
- `docs/evidence/atlas-world-focus/P07/` (new) — `README.md`, `report.md`, `run.json`, `capture.json`, `checks/visual-metrics.json`, `frames/`, `logs/`.

Not touched: `front/package.json` (no three dependency key), symlinked `front/node_modules`, repo lockfiles, P06b/P06d/P06e evidence, committed P05/P06 frozen files, pre-existing dirty docs (`ATLAS_IMMERSIVE_EXPERIENCE_PLAN.md`, `ATLAS_LIVING_COAST_IMPLEMENTATION_PLAN.md`, `art-direction/PLAN.md`), untracked P00/P02/concept assets. No commit, upload, R2, deploy, wh-dispatch, map-set rebuild, or paid generation/spend.
