# P06b verification — material production and light contract

**Scope:** P06 step **06b only** in `/home/admin/hp-atlas-living-light` (branch `feat/first-light`, HEAD `6aeda05a0224765c1f0e49a4ce17e136679e73b6`; work left uncommitted for lead review). Runtime-derived material kit from the five P05 raw sheets, manifest/hashes/measurements, pure-CPU material + light contract against P06a mesh/material groups, raw-WebGL2 diagnostic render harness (no Three.js), deterministic tests, and default-route isolation evidence. **No deploy, upload/R2 write, wh-dispatch, map-set rebuild, paid image call/spend, provider switch, Three.js install/library decision, P06c integration/edits, P06d/e or P07 work was done.**

Machine-readable manifest: [`run.json`](run.json).

## 1. Checkout, isolation and boundaries

- **Branch / HEAD:** `feat/first-light` / `6aeda05a0224765c1f0e49a4ce17e136679e73b6`.
- **Runtime kit (new versioned dir):** `front/public/atlas-world/bebe1761b8cd/` — 24 WebP files, `6,197,520` bytes total, kit id `atlas-world-kit-p06b-1`, kit digest `bebe1761b8cd2567991bc49d2e18feae3045047d5630a6282ac1f1bc810c5d1f`, hash12 `bebe1761b8cd`. P05 frozen kit `atlas-world-kit-p05-frozen-1`, `front/public/atlas-materials/ddd62d6449a6/` and P05 mesh/fixture evidence are untouched; P05 kit manifest sha256 remains `939b8b1d4d011535cfad59b628cbc212022b6484281098bd6564f43a08cfdc4a`.
- **Production contract (pure CPU, not imported by any route/page):** `front/src/designs/atlas/lib/world/materials.ts` + generated `front/src/designs/atlas/lib/world/kit-manifest.ts`. P06a `mesh.ts` was not modified.
- **Builder:** `front/scripts/atlas-materials/build_world_kit.py` (local Python/NumPy/Pillow/scipy only; deterministic; verifies every raw sheet SHA-256 against the P05 raw ledger on every run). Raw sheets stay offline under `docs/evidence/atlas-world-focus/P05/sheets-raw/` and are never shipped as runtime files.
- **Test integration:** new `scripts/test-atlas-world-materials.mjs`, loaded by `scripts/test-atlas-world.mjs`; materials suite checks kit hashes/dimensions/mips/gutters/color spaces/channels/UV contracts/roof neutrality/wall tan/canopy alpha/sky/sea/light/night/default-route isolation.
- **Default-route isolation:** four dev-SSR routes are **byte-identical to the P03 baseline (4/4)** (`logs/default-ssr-check.log`, `logs/default-route-check.log`). A headed Chromium visit to `/explore?city=tulum&hood=aldea%20zama&dev=muwan` recorded **205 requests, 0 P06b/world-kit/material/fixture/GLB/GLTF/WASM requests, 0 error responses, 0 page errors**, workspace/rail/context visible, h1 `Tulum`, no world-preview hooks (`checks/default-route-check.json`, pass `true`). Static checks confirm default-route modules do not import P06b world modules and `front/package.json` has no Three.js.
- **No customer/tenant constants** in `materials.ts` / `kit-manifest.ts`; no raw PNG shipped at runtime; no paid calls (`paidCallsInP06b: 0`, `spendInP06bUsd: 0`).
- **Parallel P06c work left alone:** `docs/evidence/atlas-world-focus/P06c/`, `front/src/designs/atlas/lib/sea-layer.mjs`, `map-client.ts`, `skysea*` and P06c scripts were not modified by this work.

## 2. Derived material kit (`kit/kit-manifest.json`, `kit/checks.json`)

Raw inputs verified against `docs/evidence/atlas-world-focus/P05/sheets-raw/ledger.json`:

| Raw family | Raw SHA-256 | Raw mode / dims |
| --- | --- | --- |
| `sea-water-planes` | `20e5686e…61e489` | RGB 1024² |
| `sky-cloud-density` | `7528baf4…69797` | RGB 1024² (cloud band + middle black gap) |
| `facade-modular` | `4f1ad91f…27c5b` | RGB 1024² |
| `roofscape-modular` | `874ed5d4…37b5045` | RGB 1024² |
| `canopy-cutout` | `c56f0f2d…70d3c6` | RGB 1024² (baked checkerboard, no alpha) |

Prior raw generation ledger preserved: five sheets `$1.132644`, probes `$0.449926`, cumulative `$1.58257`; P06b added **$0.00** and zero paid calls (the existing `$0.33257` overage vs the stated `$1.25` ceiling is already recorded in the raw README and unchanged).

| Family | Runtime format (lossless unless noted) | Desktop / mobile dims | Desktop / mobile transfer (B) | Desktop / mobile decoded (B) | Key measured checks |
| --- | --- | --- | --- | --- | --- |
| `sea-water-planes` | RGBA8 linear (R normal X, G normal Y `+V` up, B roughness, A height), WebP lossless | 1024² / 512² | `3,659,272` / `946,042` | `5,592,405` / `1,398,101` | rawChromaMax 6 (neutralised); raw seam ratio `1.4835/1.303` → desktop `0.8911/0.7519`, mobile `0.6172/0.6681`; baked sheen low-freq std `0.795 → 0.0044`; two scales 18 m / 2.4 m; **transfer exceeds first-visible ceilings** |
| `sky-cloud-density` | RGB8 lossless replicated single density channel (consume R), linear | 2048×512 / 1024×256 | `263,522` / `96,186` | `5,592,405` / `1,398,101` | derived from raw top band `y=2..258` only; raw middle gap `244` rows rejected; U seam ratio `0.0` desktop/mobile; interior low-row run `0` desktop/mobile; source detail honestly `1024×256` upscaled 2× |
| `facade-modular` | albedo RGB sRGB lossless + mask RGB linear one-hot lossless | 1024² / 512² | `699,496` / `202,588` (albedo+mask) | `11,173,888` / `2,785,280` | 4×4 cell atlas island 224×192 pad 16×32; 12 bay modules + 2 solid plaster + interior cell 11 + padding cell 15; mips `1024,512,256,128,64` desktop / `512,256,128,64` mobile (shared 512); wall mask Lab mean `L*=79.53, a*=1.60, b*=+10.10` (tan PASS); opening mask channel means R 0.2300 / G 0.2126 / B 0.5575 |
| `roofscape-modular` | neutral grayscale RGB lossless (R=G=B) sRGB | 1024² / 512² | `378,118` / `113,108` | `5,586,944` / `1,392,640` | 4 surface islands + 12 illustrative prop islands; decoded albedo `L* 68.12–95.84`, p1/p50/p99 `70.35/89.53/95.49`, mean L* `86.86`, `a*=b*=0`, 29 rounded L levels; surface 3×3 seam ratios all `0.0`; manual review PASS (no pools/amenities/listing features) |
| `canopy-cutout` | RGBA8 WebP lossless, sRGB albedo + true alpha | 512² / 256² | `154,884` / `41,232` | `1,396,736` / `348,160` | 8 crown islands (cells 0–7; 4 broadleaf + 4 fan palm), cells 8–15 transparent; alpha segmentation from RGB checkerboard; coverage preserved per mip within `<=0.035`; mips `512,256,128,64,32` desktop / `256,128,64,32` mobile (shared 256); fringes: `bgLeakShareInsideOpaque=0.0`, `edgeLocalOpaqueDeltaP90=43.48` (bright leaf highlights near silhouettes, reported honestly as residual limitation; status `PASS_WITH_MEASURED_HIGHLIGHTS`) |

**Memory ledger / budgets:** decoded counts are conservative estimates (atlas = exact sum of retained mip `w*h*4` RGBA8; repeat textures = `w*h*4*4/3`). All five families loaded at once would be `5,155,292 B` desktop transfer / `1,399,156 B` mobile transfer (exceeding `1 MiB` / `512 KiB` first-visible ceilings) and `29,342,378 B` / `7,322,282 B` decoded (within the `48 MiB` / `24 MiB` resident caps). The ledger explicitly says **DO NOT load all five at once** and requires tiering one family/mobile variant per visible phase; sea desktop/mobile transfer also individually exceeds the proposed first-visible ceilings (`desktopTransferWithin1MiB=false`, `mobileTransferWithin512KiB=false`) and is reported as a measured trade-off, not hidden. All per-entry anisotropy caps are **8**.

Views (raw-derived): `kit/views/{sea-water-planes,sky-cloud-density,facade-modular,roofscape-modular,canopy-cutout}-views.jpg` and `kit/contact-sheet.jpg`.

## 3. Material + light contract (`front/src/designs/atlas/lib/world/materials.ts`)

Pure CPU, deterministic, no DOM/GL/fetch/timers, no fixture/tenant constants. Exports:

- **Bindings for all P06a mesh materials:** `wall`, `slab-edge`, `interior-shadow`, `roof-cap`, `parapet`, `roof-prop` → kit sheet, channel, colour space, mask mode, UV mode, contact shade. `planMaterial(material, seed, openingMode)` resolves atlas cell/rect, repeat period, flip/offset, desktop/mobile URLs, mask URL and anisotropy cap 8.
- **UV contracts:** wall/slab-edge cumulative edge world metres U with V above base (wall flips V so the spandrel sits at base and courses align across corners), roof/parapet stable world dominant-axis metres (period 4 m), interior 2 m repeat, prop local UV into prop islands 4–15, sea 18 m / 2.4 m scales, world-metre ground/canopy with `tileOriginMetres` local-origin offsets stable across tiles. Repeating modules use `fract` **within the island tile before atlas remap**; prop/local UV remaps separately. No screen UVs.
- **Atlas islands:** `islandRectFor` + `FACADE_ISLANDS` (bay cells `0,1,2,4,5,6,8,9,10,12,13,14`, solid `3,7`, interior `11`, padding `15`), `ROOF_ISLANDS` (surface `0..3`, prop `4..15`), `CANOPY_ISLANDS` (`0..7`). Seeded facade/roof selection is deterministic (`roofArrangementFor` quantised key; seam block neighbours produce distinct keys `0:4:2`, `1:2:4`, `3:2:7`; wall seeds produce bay cells 9/12/8).
- **Colour spaces / normals:** `srgbToLinear`/`linearToSrgb` clarify sRGB albedo decoded once, masks/roughness/normals linear never sRGB-decoded, output sRGB encoded once with no automatic second tone map. `NORMAL_MAP_CONTRACT` records tangent `+U`, bitangent `+V` (+V up / OpenGL green), handedness `+1`, packing `R=n.x*0.5+0.5, G=n.y*0.5+0.5, B=roughness, A=height`; `decodeNormalXY`.
- **Sea/sky interfaces:** `SEA_SHEET_INTERFACE` (repeat both axes, scales 18/2.4 m, channel packing); `skyUV` + `SKY_STRIP_INTERFACE` (S repeat, T clamp, U=azimuth/360, V=(90-elevation)/90, row 0 top = zenith, consume R). `SKY_STRIP_INTERFACE` also mirrors the manifest's P06c contract.
- **Light contract (`lightContractFor`, `shadeWorldSample`):** consumes `clockPalette`/`clock.windows`/`clock.openings` from `clock.mjs`; one unit ENU sun direction, clock sun colour/intensity, diffuse sky fill with hemisphere ground tint, ambient floor, contact shade (`recessInteriorAmbient 0.26`, `openingRimOcclusion 0.38`) driven by authored geometry/no photographic interiors, restrained highlights (`strength 0.035`, `shininess 48`, roughness floor 0.22), **no double shadows**, exposure 1, no tone map, one sRGB encode, anisotropy cap 8. Optional day surfaces fade with `optionalDayBlend = smoothstep(4,20,elevation)` (`optionalDaySurfacesVisible` false at night); native windows use `clock.windows` visibility and `clock.openings.color`; night inhibits day albedo and restores window lighting.
- **Deterministic tests:** `node scripts/test-atlas-world.mjs` reports **764 checks, 764 passed, 0 failed** (includes P06b kit manifest/hash recomputation, 24 runtime file byte+SHA checks, mip chains/dimensions/gutters, rendered/decoded channel rules, UV/period/floor/roof-stability/offset/seed tests, roof L*/levels, wall tan, canopy alpha coverage, sky/sea seams, light states, no-double-shadow/highlight/no-tonemap/no-sRGB-redecode, night/day blend/window visibility, default-route isolation, cost/memory honesty). Two inherited measurement `unverified` notes remain (phone budgets not measured here; GPU resident bytes are decoded RGBA8 estimate, not driver VRAM).

## 4. Diagnostic material + light renders (`renders/render.json`)

Harness: `scripts/render-materials.mjs` + dev-only page `scripts/render-page.js`, raw **WebGL2** with actual derived kit textures and real per-island mip chains (no Three.js, no production route adoption). Bundles the **actual** `mesh.ts` + `materials.ts` + `kit-manifest.ts` + `clock.mjs` with esbuild; browser builder digests equal Node digests (`seam` `a7d7ec2d…51799`, `recess` `71622350…25180`). Browser: headed Chromium **145.0.7632.6** under Xvfb, SwiftShader software WebGL2, 1120×700 DPR1, anisotropy requested 8 / effective 8 (driver max 16). Kit identity matches browser (`hash12 bebe1761b8cd`). All 15 frames had GL error 0, non-blank entropy, and `failures: []`.

Frames (full manifest + hashes in `renders/render.json`; contact sheet `renders/contact-sheet.jpg`):

- **Real seam block:** `seam-noon-bearingA.jpg`, `seam-noon-bearingB.jpg`, `seam-low-bearingA.jpg`, `seam-transition-bearingA.jpg`, `seam-night-bearingA.jpg` — actual P06a geometry + facade/roof textures lit with `lightContractFor` at noon (`az 180° el 60°`, day), low sun (`az 110° el 18°`, golden, day opacity `0.957`), transition (`az 100° el 8°`, day opacity `0.15625`, window visibility `0.15625`), and night (`moon`, el `-15°`; day surfaces hidden, **0 world draws**, native window colour swatches shown using `clock.openings.color` linear `[1, 0.665, 0.319]`, `nativeWindowsVisibility=1`, `nightDayAlbedoInhibited=true`). Bearing A/B show all three real footprints from distinct bearings; material coverage includes wall, roof-cap, parapet and roof-prop (slab/interior only in recessed fixture).
- **Synthetic gable/recess diagnostic (labelled synthetic):** `recess-synthetic-noon-bearingA.jpg`, `recess-synthetic-noon-bearingB.jpg` — 24 recessed openings, 4 material groups; material pixel counts: wall 68,196, slab-edge 1,704, interior-shadow 19,878, roof-cap 25,095 (bearing A), with recessed interior dark contact shaded by `openingRimOcclusion`/`recessInteriorAmbient`. Clearly labelled SYNTHETIC, not the real seam block.
- **Sloped patch rotating light (synthetic):** `slope-sun-south.jpg`, `slope-sun-west.jpg` — two tilted patches textured with actual roof albedo; south-facing patch mean L* `61.916` vs west-facing `57.643` under southern sun (`az 180°`), flipping to `57.849` vs `61.699` under western sun (`az 270°`): PASS, catches inverted normals/handedness.
- **Tiled sheet/grazing checks:** `roof-3x3-tile.jpg` (roof surface island 3×3), `facade-bay-3x3.jpg` (bay module 3×3), `sky-strip-wrap.jpg` (S repeat 2×, T clamp), `sea-3x3-wrap.jpg` (normal/roughness plane 3×3), `canopy-atlas-checker.jpg` (RGBA atlas composited over checkerboard), `facade-grazing-gutter.jpg` (facade bay left + roof surface right, V wrapped 8× under grazing filtering).

### Measured render checks (`renders/render.json.checks`, separated lit vs albedo)

- **Rendered unlit albedo roof neutral palette: PASS** — 25,906 roof-mask pixels at seam bearing A, mean RGB `[229,229,229]`, mean Lab `[91.03, 0, 0]`, L* **72.21–95.49**, max |a*|/|b*| **0/0**, **24** rounded L levels (rule: within 68–96, >=22 levels, |a*|,|b*|<3). Bearing B and recess synthetic also neutral (e.g. bearing B L* 71.47–94.45, 24 levels, a*/b* 0). This proves the derived roof texture stays neutral in the rendered albedo path.
- **Rendered unlit albedo wall tan: PASS tan** — 53,954 wall-mask pixels, mean Lab `[55.48, 2.71, 12.64]`, b* > 3.
- **Lit roof clusters measured separately:** 3 connected roof clusters at seam bearing A (largest 14,264 px mean Lab `[74.02, -0.46, -10.50]`; 9,850 px `[70.97, -0.99, -10.19]`; 1,792 px `[60.60, -0.39, -9.11]`). Lit sky fill gives a cool bias; the lit frames are kept separate from the unlit neutral albedo check.
- **GPU gutter/no-bleed check: PASS** — actual kit mip chains sampled on GPU with `textureLod` at texel centers of every island border and adjacent gutter across facade albedo/mask cells and all 16 roof cells, all 5 mip levels: **1,760 samples, 0 mismatches, max channel delta 0** under tolerance 4. Combined with the explicit file-level gutter tests (base + mip4) and grazing render frame, this verifies the dilated islands do not bleed adjacent modules.
- **Light contract states: PASS** — noon/low/transition/night opacity and window visibility as above; no double shadow, exposure 1, no tone map, one sRGB encode, night day-albedo inhibited, native window colour from clock openings. Night frame draws 0 day surfaces (`nightFrameDaySurfacesHidden: true`); page errors `[]`.

## 5. Acceptance matrix and commands

| Area | Expected | Observed | Evidence | Status |
| --- | --- | --- | --- | --- |
| Kit derivation and provenance | All five raw sheets hashed/ledger-verified; deterministic derived kit; offline raw; 24 runtime files with manifest hashes/mips/measurements; no paid calls | Deterministic builder exit 0; kit `atlas-world-kit-p06b-1` digest `bebe1761…0c5d1f`; 24 files 6,197,520 B; raw hashes match P05 ledger; cost ledger 0/0 preserving `$1.58257` | `kit/kit-manifest.json`, `kit/checks.json`, `kit/cost-ledger.json`, `front/scripts/atlas-materials/build_world_kit.py` | PASS |
| Runtime encapsulation | New versioned dir, no raw PNG runtime, no P05 kit overwrite, anisotropy 8, mips per island with gutters | `front/public/atlas-world/bebe1761b8cd/` 24 WebP; P05 untouched; all entries anisotropy 8; file-level gutters base+mip4 exact | `scripts/test-atlas-world-materials.mjs` | PASS |
| Colour/channel/UV contracts | sRGB albedo decode once; masks/roughness/normals linear; tangent/handedness; wall cumulative/floor courses; roof stable axis; world ground/canopy offsets; wrap before atlas; no screen UV | All tests pass; WALL mask tan b* 10.10; facade/gable wall/interior binding; seam roofs distinct arrangements; offsets stable; 764/764 checks pass | `logs/test-atlas-world.log` | PASS |
| Light contract / night | Common sun+sky fill, recess contact shade, restrained highlights, no double shadows; noon/low/transition/night; R9 night hides day surfaces restores windows | Contract checks + rendered states pass; night 0 day draws + native window colour swatches; transition opacity/window visibility 0.15625 | `renders/render.json`, `logs/render.log` | PASS |
| Diagnostic renders | Real seam block at two bearings under noon/low/transition/night; synthetic recess labelled; sloped patch rotating light; 3×3 tiles; grazing gutter; roof palette/lit clusters separate; nonzero on blank/failed | 15 frames 1120×700, 0 failures, GL error 0; actual textures/mips; browser builder=Node; roof neutral PASS 72.21–95.49/24 levels; wall tan PASS; slope flip PASS; GPU gutter 1760/0; night hidden | `renders/render.json`, `renders/*.jpg`, `renders/contact-sheet.jpg`, `logs/render.log` | PASS |
| Tests | Deterministic suite extended; exit nonzero on failure | `node scripts/test-atlas-world.mjs`: **764 checks, 764 passed, 0 failed**; 2 inherited measurement unverified notes | `logs/test-atlas-world.log` | PASS |
| P04 regression suites | All 8 existing pure suites pass | 8/8 exit 0 (focus-motion, focus-view, arrival, discovery-state, discovery-view, focus, journey, workspace-state) | `logs/suites-p04.log` | PASS |
| Front build | `npm --prefix front run build` succeeds | exit 0; Astro/Cloudflare build complete | `logs/front-build.log` | PASS |
| Default-route isolation | 4 default SSR byte-identical; browser default route no P06b/world kit/material assets | 4/4 IDENTICAL; headed browser 205 requests, 0 forbidden P06b/world requests, 0 error responses, 0 page errors, workspace visible, no preview hooks | `logs/default-ssr-check.log`, `logs/default-route-check.log`, `checks/default-route-check.json` | PASS |
| Whitespace | `git diff --check` clean | exit 0 | `logs/git-diff-check.log` | PASS |
| Scope gates | No P06c/d/e or P07; no deploy/upload/R2/wh-dispatch/map-set rebuild; no Three.js; no commit | Only P06b files added/touched; P06c dirty files left alone; work uncommitted | `run.json`, `git status` | PASS |

### Commands and exits

| Step | Exact command | Exit | Result |
| --- | --- | ---: | --- |
| Build kit | `python3 front/scripts/atlas-materials/build_world_kit.py` | 0 | 24 files, digest `bebe1761…0c5d1f`, total 6,197,520 B (final deterministic rebuild after status-note edit kept identical digest) |
| World test suite | `node scripts/test-atlas-world.mjs` | 0 | 764 checks, 764 passed, 0 failed (`logs/test-atlas-world.log`) |
| P04 suites | `for t in test-atlas-focus-motion test-atlas-focus-view test-atlas-arrival test-atlas-discovery-state test-atlas-discovery-view test-atlas-focus test-atlas-journey test-atlas-workspace-state; do node scripts/$t.mjs; done` | 0 each | all pass (`logs/suites-p04.log`) |
| Front build | `npm --prefix front run build` | 0 | Complete! 5.17 s (`logs/front-build.log`) |
| Material renders | `xvfb-run -a node docs/evidence/atlas-world-focus/P06b/scripts/render-materials.mjs` | 0 | 15 frames, failures `[]` (`logs/render.log`, `renders/render.json`) |
| Default-route browser check | `xvfb-run -a node docs/evidence/atlas-world-focus/P06b/scripts/check-default-route.mjs` | 0 | pass true, SSR 4/4, 205 requests / 0 forbidden / 0 errors (`checks/default-route-check.json`) |
| Whitespace | `git diff --check` | 0 | clean (`logs/git-diff-check.log`) |

## 6. Limits, BLOCKED and UNVERIFIED

- **Sea first-visible transfer overage (measured):** desktop `3,659,272 B` vs `1 MiB`, mobile `946,042 B` vs `512 KiB`; decoded bytes fit resident caps. The kit is lossless RGBA8 for exact normals/height/roughness, so compression trade-offs (lossy sea or smaller base) remain a future decision; not hidden. Loading all five families at once also exceeds first-visible ceilings (`5,155,292 B` / `1,399,156 B`); ledger says **DO NOT load all five at once** and P06c/P07 must tier.
- **Sky detail limit:** source raw top band is `1024×256`; desktop `2048×512` is a 2× upscale (honest detail limit), no middle black gap or interior low-density run; mobile `1024×256` has seam ratio 0.
- **Canopy residual highlights:** `PASS_WITH_MEASURED_HIGHLIGHTS` — `bgLeakShareInsideOpaque=0`, alpha coverage preserved across all mips, but `edgeLocalOpaqueDeltaP90=43.48` from bright yellow-green leaf highlights near silhouettes (edge P99 212 vs opaque P99 171). This is reported as a measured residual, not hidden; if a stricter edge-halo threshold is desired, a future art pass can re-derive crown edges from raw rather than the current core color-bleed.
- **UNVERIFIED:** phone budgets and GPU driver VRAM were not measured on real hardware (decoded bytes are conservative RGBA8 estimates; desktop context only). SwiftShader software pixels are capture evidence only, not hardware FPS or beauty sign-off. No real-device/native or live-map integration was performed; P06c sea/sky integration, P06d vegetation, P06e LOD/failure and P07 Three.js decision remain out of scope and not started.
- **No commit:** all P06b work remains uncommitted on `feat/first-light` for lead review.

## 7. Files changed / created

- **New production/contract:** `front/src/designs/atlas/lib/world/materials.ts`, `front/src/designs/atlas/lib/world/kit-manifest.ts` (generated).
- **New builder/tests:** `front/scripts/atlas-materials/build_world_kit.py`, `scripts/test-atlas-world-materials.mjs`.
- **Modified:** `scripts/test-atlas-world.mjs` (loads/runs P06b materials suite; check count now 764).
- **New runtime kit:** `front/public/atlas-world/bebe1761b8cd/` (24 WebP files).
- **New evidence:** `docs/evidence/atlas-world-focus/P06b/**` (README, report, run.json, kit-manifest/checks/cost-ledger/contact-sheet/views, renders/render.json + 15 JPEGs + contact-sheet.jpg, checks/default-route-check.json, logs/*, scripts/render-materials.mjs, scripts/render-page.js, scripts/check-default-route.mjs; the deterministic kit builder itself lives at `front/scripts/atlas-materials/build_world_kit.py`).
- **Untouched pre-existing dirty/P06c files:** `docs/ATLAS_IMMERSIVE_EXPERIENCE_PLAN.md`, `docs/ATLAS_LIVING_COAST_IMPLEMENTATION_PLAN.md`, `docs/art-direction/PLAN.md`, `front/src/designs/atlas/lib/map-client.ts`, `front/src/designs/atlas/lib/sea-layer.mjs`, `front/src/designs/atlas/lib/sea-layer.d.mts`, `front/src/designs/atlas/lib/skysea*`, `scripts/capture-atlas-world-skysea.mjs`, `scripts/test-atlas-world-skysea.mjs` and `docs/evidence/atlas-world-focus/P06c/` belong to parallel P06c work and were left alone. P05 raw sheets, P05 frozen kit and P06a evidence were also left untouched.
