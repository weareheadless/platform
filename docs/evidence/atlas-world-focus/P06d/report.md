# P06d report — default-off live preview of native world A, foliage and wired sea/sky

**Status:** evidence complete for P06d; evidence captured on headed Chromium 145.0.7632.6 under
Xvfb + SwiftShader (one browser at a time); work left **uncommitted** for lead review. This is
**not** Stop C or art sign-off.

**Scope gates honoured:** P06d only in `/home/admin/hp-atlas-living-light` on `feat/first-light`.
No Three.js install/renderer decision, no P07, no deploy/upload/R2/wh-dispatch/map-set rebuild,
no paid image generation/spend/provider switch, no P06e work. Pre-existing dirty docs and
untracked P00/P02/concept assets were left untouched. `P06c` evidence and `P06c/asset-contract.md`
were not modified; only the runtime asset contract module was updated to the real P06b hashes/bytes
and the P06d report records both historical P06c evidence and the new wiring.

## 1. Door and default-off isolation

- **World flag:** `parseWorldFlag(search)` in `front/src/designs/atlas/lib/skysea.mjs` accepts
  `?world=architecture`, `foliage`, `both` (and `on`/`1` → `both`); absent, `off` or unknown → `null`.
  `map-client.ts` gates it as `WORLD = MODEL_LOOK && initial.variant === "coast" ? parseWorldFlag(search) : null`.
- **No default work:** with no flag, `map-client.ts` never dynamically imports `./world/native.ts`,
  never requests the preview block fixture or world kit, never compiles the world shaders and never
  changes native filters. The sea/sky preview remains gated by `?atmosphere`; `seaLayer` receives
  `assets: ATMOSPHERE ? selectSkySeaAssets(phone) : null`.
- **Default SSR / browser controls:** see `run.json.defaultOffInvariance` and section 6. Working-tree
  SSR is **4/4 byte-identical** to the committed-HEAD control dev server on the same live content
  after replacing only dev-injected origin/port and worktree path strings. The historical P05/P03
  baseline hashes are recorded separately: the root `/explore` still matches, while the city routes
  differ because the live remote dev-fixture content changed since P05/P06c (the control server
  proves this is not a P06d code change). Browser default-route controls (desktop + phone, day +
  night, with no `world`/`atmosphere`/`enhance` parameters) stay `world.on:false`,
  `atmosphere.on:false`, `sea.preview:false`, request **zero preview assets**, and have zero errors.
- **Preview block fixture:** the frozen P06 seam fixture is served only by the dev-only route
  `/atlas-world-preview/block.json` in `front/scripts/atlas-dev/plugin.mjs` directly from
  `docs/evidence/atlas-world-focus/P06/geometry/fixtures/seam-block-real.json`; it is not copied
  into `front/public`.

## 2. Architecture ablation

- **Geometry:** the seam block (3 frozen real footprints, clay-tested in P06b) is built by P06a's
  `buildWorldMesh` from the dev fixture and converted to two non-indexed `drawArrays` batches:
  facade sheet walls and roof sheet + roof-prop cube, **2 draw calls, 108 triangles, 324 vertices**
  (`geometryBytes` 28,512 desktop). Roof props are folded into the roof batch, so they add no draw
  call. Cull face is disabled for the closed shell so ENU handedness can never hide walls/roofs.
- **Materials/light:** the shader samples the committed P06b facade albedo/mask and roof albedo
  sheets through the same P06b plan/material-cell mapping (`planMaterial` + manual mip uploads) and
  applies the P06b light/contact shading contract (`u_contactSun`, `u_contactSky`, `u_hiStrength`,
  `u_opacity`). Runtime stats report `doubleShadow:false` and no coincident opaque shells; the
  normal native roof mesh is untouched (`WORLD_OWNERSHIP_GAPS.roofMesh.seamHits === 0`).
- **Night hide/restore:** `lightContractFor` was extended with `sunElevationDeg`/`dayElevationDeg`
  (historical callers without the field are unchanged) so live moon light keeps the day/night
  blend from the sun elevation. At night architecture draws **0** calls, hides optional day
  surfaces (`optionalDaySurfacesVisible:false`, opacity 0, night factor 1) and restores the native
  lit windows (`nativeWindowsVisibility: 1.0`).
- **Ownership masking:** `nativeOwnershipKeys` builds 3 reliable composite property tuples from the
  fixture; `nativeOwnershipFilter` excludes only those exact `(height,source,tone,roof,wall)`
  tuples. `map-client.ts` masks only direct building layers (`buildings-wall`, `buildings-bevel`,
  `buildings`, `buildings-flat`, plus material wall/roof overlays when present) only after the
  architecture layer is ready+validated; it restores the previous filters at night, error or
  fallback. Coastline/sea, roads, ground, beacons and the dashboard are never in the mask list.
- **Runtime mask proof:** `queryRenderedFeatures` over the whole canvas at the seam-close pose on
  `buildings-wall/bevel/buildings/buildings-flat` shows day architecture/both remove the 3 replaced
  seam tuples while non-replaced native features remain; night restores them (see
  `run.json.ownershipMaskQuery` and `checks/visual-metrics.json.nativeMaskQuery`).
- **Recorded gap:** `roofs.pmtiles` detail layers (`roof-rim`, `roof-step`, `roof-ridge`,
  `roof-gear`, `roof-openings`) stay native at seam features because the archive has no
  per-feature id and its property tuples match unrelated buildings; this is recorded in
  `run.json.gaps.roofDetail` (and the source `WORLD_OWNERSHIP_GAPS`), not hidden.

## 3. Foliage ablation

- **Surfaces:** `atlas-world-foliage` is a custom MapLibre layer using the committed P06b
  `canopy-cutout` RGBA atlas. Leaves are alpha-tested with depth writes (`discard`, `depthMask(true)`);
  a second soft contact pass draws with alpha 0.24 and `depthMask(false)`. That is **4 draw calls**
  per ready frame (broadleaf leaves + palm leaves + broadleaf contact + palm contact). The shader
  does not billboard or read camera/frag coordinates.
- **Variation/rooting:** `treeVariationFor` deterministically derives family, atlas cell (broadleaf
  0/1/2/3/5 or palm 4/6/7), understory/tall classification, scale/asymmetry/azimuth/tint/phase
  from the tree archive record only; trunks stay rooted while upper vertices bend with wind. All
  broadleaf/palm/understory families are reachable in deterministic tests and both broadleaf and
  palm counts occur live.
- **Archive reuse:** the layer reuses the existing tree archive URLs, Range/prefix loader and the
  helper functions `treesPerTile`, `treeFade`, `frustumPlanes`, `boxInFrustum`, `MAX_INSTANCES`;
  tiles are capped at 12,000 instances (4,843–12,000 live depending on settled tile state) and
  prefix-thinned/culled like the coarse layer. Coarse `atlas-trees` is disabled **only** after
  native foliage is ready and restored on fallback/error; the contract is asserted in source tests.
- **Wind and motion off:** wind uses the shared ambient clock (`u_time`), a shared spatial gust +
  per-crown phase; roots get zero displacement and tips carry the bend (palms slightly more).
  `advanceMotionPhase` freezes exactly and resumes without jumps. Under
  `prefers-reduced-motion: reduce` the ambient driver pauses (`paused:"reduced-motion"`), its
  accumulated time stays 0, and two clean frames 2 s apart are byte-identical (`run.json.reducedMotion`).

## 4. Wired P06b sea/sky sheets

- `skysea-assets.mjs` now carries real P06b desktop/mobile tier entries with exact hashes/bytes
  (`selectSkySeaAssets(phone)`); `skysea.mjs` adds `parseWorldFlag` and an anisotropy cap of 8.
  The P06c preview shader branches sample real compressed WebP textures (`u_hasWaterTex`/sky) and
  keep the procedural fallback when assets are missing/error (source tests cover both branches).
- **Request proof:** only preview-on cells request the sheets; the default-route controls request
  zero preview assets. Families follow the ablation (architecture: facade/roof + fixture; foliage:
  canopy + fixture-less; both: all; all preview cells: sea + sky). Every preview response is HTTP
  200 and each requested kit file exists on disk with matching byte length (no R2/upload). Exact
  per-cell request lists, response statuses/bytes and unique kit files are in
  `run.json.network` / `capture.json` / `checks/visual-metrics.json`. Observed: 24 unique kit files
(desktop + mobile facade/roof/canopy/sea/sky mips, all P06b `bebe1761b8cd`), 184 preview asset
responses all HTTP 200 with 0 disk byte mismatches, and 0 preview requests across the 4 default-route
controls (existing tree-archive requests 8/8/6/6 desktop/phone day/night remain, as shipped).

## 5. Draw budget and per-tier bytes/memory

`planWorldAssets` budgets architecture **2**, foliage **4**, both **6** draws — all within the
**+8** budget (and far below the P05 prototype's +47 draw regression; the roof props share the
roof batch and foliage uses four instanced/contact draws). Real per-frame WebGL draw calls were
instrumented in the browser before MapLibre boots (median of settled frames per cell vs the `off`
cell in the same viewport/clock):

| Cell | off | architecture (delta) | foliage (delta) | both (delta) |
| --- | ---: | ---: | ---: | ---: |
| desktop-day | 470 | 472 (+2) | 473 (+3) | 475 (+5) |
| phone-day | 275 | 277 (+2) | 278 (+3) | 280 (+5) |
| desktop-night | 506 | 506 (+0) | 509 (+3) | 509 (+3) |
| phone-night | 302 | 302 (+0) | 305 (+3) | 305 (+3) |

Observed median deltas from `off`: architecture **+2** day / **0** night; foliage **+3** all
cells; both **+5** day / **+3** night. Gross layer draws are 2 / 4 / 6; the net foliage delta is
+3 because native foliage replaces the single coarse `atlas-trees` draw; at night architecture
draws 0 (day surfaces hidden) so `both` falls to +3. Maximum delta is **+5**, within the **+8**
budget and nowhere near the P05 prototype's +47 regression.

Per-tier transfer/decoded-memory stats from live layer stats (decoded RGBA8/mip bytes are a
conservative estimate, not driver VRAM):

| Tier | Mode | Draws | Kit transfer bytes | Decoded RGBA8+mip bytes | Live stats bytes |
| --- | --- | ---: | ---: | ---: | ---: |
| desktop | architecture | 2 | 1,077,614 | 16,760,832 (15.98 MiB) | geometry 28,512; facade albedo 657,652 (5 mips, 1024²), mask 41,844 (5 mips, 1024²), roof albedo 378,118 (5 mips, 1024²) |
| desktop | foliage | 4 | 154,884 | 1,396,736 (1.33 MiB) | archive+texture 753,688; index 49,316; geometry 6,240; 12,000 instances / 250,388 tris; canopy texture 154,884 (5 mips, 512²) |
| desktop | both | 6 | 1,232,498 | 18,157,568 (17.32 MiB) | architecture + foliage kit; architecture 16,760,832 decoded + canopy 1,396,736 decoded |
| mobile | architecture | 2 | 315,696 | 4,177,920 (3.98 MiB) | geometry 28,512; facade albedo 173,424 (4 mips, 512²), mask 29,164 (4 mips, 512²), roof albedo 113,108 (4 mips, 512²) |
| mobile | foliage | 4 | 41,232 | 348,160 (0.33 MiB) | archive+texture 605,544; index 49,316; geometry 6,240; 12,000 instances / 252,082 tris; canopy texture 41,232 (4 mips, 256²) |
| mobile | both | 6 | 356,928 | 4,526,080 (4.32 MiB) | architecture 4,177,920 decoded + canopy 348,160 decoded |

Desktop fixture geometry is 28,512 bytes (108 triangles / 324 vertices) for architecture. Mobile
first-visible kit transfer stays under the proposed 512 KiB ceiling (architecture 308.3 KiB,
foliage 40.3 KiB, both 348.6 KiB) and mobile decoded resident estimate stays under 24 MiB
(4.32 MiB both); desktop decoded estimate is 17.32 MiB for both. `foliage.bytes` includes tree
archive range bytes fetched at the live pose (not only the canopy texture).

## 6. Evidence capture and measured checks

- **Harness:** `scripts/capture-atlas-world-native.mjs` launched headed Chromium 145 under Xvfb
  (`--no-sandbox --use-gl=swiftshader --enable-unsafe-swiftshader --disable-gpu-watchdog`), one
  browser at a time. Ablation cells use `atmosphere=on` + `world=<mode>` + `enhance=none` (existing
  enhance harness door to keep SwiftShader software capture tractable; default-route controls run
  with no `enhance` parameter and default SSR is untouched). Draw-call/request/ownership checks are
  pixel-ratio independent.
- **Matrix:** 16 ablation cells (`desktop-day`, `phone-day`, `desktop-night`, `phone-night` ×
  `off`, `architecture`, `foliage`, `both`) with dashboard frames, clean home frames, committed
  maxZoom-17 seam views, harness-only seam close-ups (`setMaxZoom(22)`, labelled diagnostic), sea/sky
  views and a stationary-camera CDP screencast clip each. Plus one `desktop-day` reduced-motion
  freeze cell and 4 default-route controls (desktop + phone, day + night).
- **Observed matrix checks:** all 16 frames are non-blank (phone DPR2 frames included, dimensions
  780×1040 clean map (780×1688 dashboard) / desktop 1440×833 clean map (1440×900 dashboard)); no page errors, no GL errors, every preview
  asset response 200. Mode-isolation diffs show day architecture changes the seam block, day
  foliage changes the canopy, night architecture matches native off closely while night foliage
  remains moonlit/visible, and day/night home luma separates on desktop and phone (full numbers in
  `checks/visual-metrics.json`).
- **Clips:** every clip has ≥5 real screencast frames, a stationary camera (`cameraMoved:false`,
  `moved:0`), advancing ambient time, advancing sea frames and (for foliage/both) advancing foliage
  wind time; first/last frame diffs are non-zero. Reduced-motion cell: `driverPaused:"reduced-motion"`,
  driver/foliage time stay 0, `framesEqual:true`.
- **Events/commands/exits:**

| Command | Exit | Observed result |
| --- | ---: | --- |
| `xvfb-run -a node scripts/capture-atlas-world-native.mjs --base http://127.0.0.1:4348 --ssr-control http://127.0.0.1:4349 --ssr-control-prefix /home/admin/.cache/opencode-tmp/opencode/p06d-head/` | 1 | 17 cells (16 matrix + reduced) + 4 controls captured; 1 harness failure: `phone-day/architecture` clip had `driverAdvance` 0.14 s below the 0.15 s threshold (`seaFrames` advanced 64→66, frame hashes differed; architecture has no foliage so `windTimeAdvanced:false` is expected) |
| single-cell recapture (`--out .../_recap --cells phone-day --modes architecture --skip-controls --skip-reduced`) | 0 | clip min duration >=900 ms: 5 frames, `driverAdvance:0.3 s`, `seaFramesAdvance:4`, `motionObserved:true`, `stationaryCamera:true`; merged into `capture.json` (failures 0), `_recap` removed; initial log kept as `logs/capture-native.log`, recapture as `logs/capture-native-recap.log` |
| `node scripts/analyze-atlas-world-native.mjs` | 0 | 510/510 required checks passed, 0 failed; `checks/visual-metrics.json`, `run.json`; final manifest indexes 200 artifacts and its own `logs/analyze-native.log` |
| `node scripts/test-atlas-world.mjs` | 0 | 812 checks, 812 passed, 0 failed (P06b + P06c + P06d; `logs/test-atlas-world.log`) |
| 8 P04 suites (`focus-motion`, `focus-view`, `arrival`, `discovery-state`, `discovery-view`, `focus`, `journey`, `workspace-state`) | 0 each | all 8 exit 0 (`logs/suites-p04.log`) |
| default SSR recheck (working tree vs committed-HEAD control on live content, dev origin/worktree-path normalised) | 0 | 4/4 byte-identical (`logs/ssr-recheck.log`; capture SSR also 4/4 identical); historical P05 baseline remains recorded with city-route drift from live dev fixture, root route identical |
| default-route browser recheck (no `world`/`atmosphere`/`enhance`) | 0 | `worldOn:false`, `atmosphereOn:false`, `seaPreview:false`, `previewRequests:[]`, `pageErrors:[]` (`logs/default-route-recheck.log`) |
| `npm --prefix front run build` | 0 | Astro/Cloudflare build complete (`logs/front-build.log`) |
| `git diff --check` | 0 | empty output, no whitespace errors (`logs/git-diff-check.log`) |

**Session notes:** all 17 cells + 4 controls were captured in one headed Chromium/Xvfb run (plus one single-cell clip/dev-frame recapture merged below).
The only harness failure was the short-window `phone-day/architecture` clip assertion: motion was
present (`seaFrames` 64→66, 5 frames, first/last hashes differ) but the ambient clock advanced
0.14 s in a fast software-rendered clip window, just under the 0.15 s threshold. Architecture has
no foliage layer, so `windTimeAdvanced:false` is expected there; the analysis requires wind time
advance only for foliage/both. The single cell was recaptured with a >=900 ms clip floor
(`driverAdvance:0.3 s`, `seaFramesAdvance:4`, `motionObserved:true`) and merged; no production code
was changed for it. `capture.json` therefore has 0 failures and a `recaptureNote`. The optional
`enhance=none` door on ablation cells kept total software-render wall time tractable; default-route
controls and SSR recheck use the unmodified default route. `front/dist` was rebuilt and is ignored
by git.

## 7. Defects, gaps and UNVERIFIED

- **Recorded ownership gap:** roof-detail archive layers stay native on the seam features (no
  per-feature id and tuples match unrelated buildings). The architecture layer masks only exact
  replaced building tuples, never whole layers.
- **Zoom cap:** the shipped map style caps zoom at 17, so the committed-route seam view shows the
  16.8 m seam block at that limit. The sharper `seam-close-*.jpg` views are harness-only
  diagnostics explicitly labelled `diagnosticBeyondCommittedMaxZoom` (the harness calls
  `map.setMaxZoom(22)`); they are not a shipped camera.
- **Software rendering:** all captures are SwiftShader software WebGL2 stills/clips, not hardware
  GPU performance, device mobile FPS or driver VRAM. `decodedBytes` is a conservative RGBA8/mip
  estimate. Hardware/GPU budgets remain UNVERIFIED.
- **Capture enhance door:** ablation cells used `enhance=none` (documented above); this is a
  render-scale/grain harness choice, not a world-preview feature flag and not used on the default
  route controls. Visual beauty sign-off remains out of scope.
- **SSR baseline drift:** historical P05/P03 city-route hashes differ because live dev-fixture
  content changed; the committed-HEAD control comparison is 4/4 byte-identical (recorded in
  `defaultOffInvariance`). The root route still matches the historical baseline.
- **Lead review notes (visual inspection of seam-close frames, before Stop C):** at the harness close pose (`seam-close-*`) the foliage-only/both cells show far sparser stand-level tree cover than the dense coarse canopy in `off`/`architecture` (replacing the single coarse `atlas-trees` draw loses coverage at this pose); the textured architecture walls read subtly flat at 1:1; and the night sea view is still near-black. These are visual defects to weigh at Stop C/P06e, not fixed here.
- No Stop C or art sign-off is claimed. P06e/P07 are not started.

## 8. Files changed (uncommitted)

Changed / new production and test files (all **uncommitted**):

- `front/src/designs/atlas/lib/skysea.mjs`, `skysea.d.mts` — `parseWorldFlag`, anisotropy cap 8.
- `front/src/designs/atlas/lib/skysea-assets.mjs`, `skysea-assets.d.mts` — real P06b sea/sky tier
  entries hashes/bytes and `selectSkySeaAssets(phone)`.
- `front/src/designs/atlas/lib/world/materials.ts` — `sunElevationDeg` / `dayElevationDeg` in the
  light contract (historical callers unchanged).
- `front/src/designs/atlas/lib/world/native.ts` (new) — architecture + foliage custom GL layers,
  shaders, ownership and teardown.
- `front/src/designs/atlas/lib/world/foliage.ts` (new) — pure flag/family/variation/wind/freeze helpers.
- `front/src/designs/atlas/lib/world/diagnostics.ts` (new) — tier asset plan, budgets, ownership
  filter and recorded gap (`WORLD_OWNERSHIP_GAPS`).
- `front/src/designs/atlas/lib/map-client.ts` — `WORLD` door, dynamic import, layer wiring,
  masking/restore, light/clock updates, `__atlasMap.world` diagnostics, sea/sky tier selection.
- `front/scripts/atlas-dev/plugin.mjs` — dev-only `/atlas-world-preview/block.json` fixture route.
- `scripts/test-atlas-world-native.mjs` (new), `scripts/test-atlas-world-skysea.mjs`,
  `scripts/test-atlas-world.mjs` — deterministic P06d checks wired into the aggregate suite.
- `scripts/capture-atlas-world-native.mjs`, `scripts/analyze-atlas-world-native.mjs` (new) —
  headed Chromium/Xvfb capture harness and deterministic evidence analysis.
- `docs/evidence/atlas-world-focus/P06d/` (new, uncommitted) — `README.md`, `report.md`,
  `run.json`, `capture.json`, `checks/visual-metrics.json`, `frames/`, `views/`, `clips/`,
  `controls/`, `logs/`.

Not touched: committed P06b/P06c evidence and `P06c/asset-contract.md`; pre-existing dirty
`docs/ATLAS_IMMERSIVE_EXPERIENCE_PLAN.md`, `docs/ATLAS_LIVING_COAST_IMPLEMENTATION_PLAN.md`,
`docs/art-direction/PLAN.md`; untracked `docs/evidence/atlas-world-focus/P00/`, `P02/`,
`docs/art-direction/concepts/atlas-focus-unfolded.png`. No commit, upload, R2, deploy,
wh-dispatch, map-set rebuild, paid generation/spend, Three.js/P07 or P06e work.
