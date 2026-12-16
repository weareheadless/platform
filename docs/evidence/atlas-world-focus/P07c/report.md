# P07c report — shared Three.js B synthetic-world enhancements

**Status:** P07c evidence complete on `feat/first-light` (base commit `676068a`), captured on headed Chromium 145.0.7632.6 under Xvfb + SwiftShader software WebGL2 (one browser at a time), all changes **uncommitted** for lead review. P07d lifecycle/Stop D is **NOT CLAIMED**.

**Scope gates honoured:** only P07c in `/home/admin/hp-atlas-living-light`. Default-off `?world=shared|three` preview B only; default routes/dashboard/camera untouched; native A unchanged; no deploy/upload/R2 spend/wh-dispatch/map-set rebuild/paid generation/runtime AI; committed P06/P07 evidence and frozen P06 fixtures untouched; pre-existing dirty docs/untracked P00/P02/concept assets untouched.

## 1. Shared geometry parity and ownership

- **Source of geometry:** the combined preview fixture is built deterministically from the frozen P06 fixtures `seam-block-real.json` + `courtyard.json` + `multipart.json` + `gable.json` (6 features; 4 real ownership tuples, 2 labelled synthetic courtyard/gable features excluded from native ownership). No geometry is hardcoded in production source.
- **Material batches (shared P06a arrays):** 5 batches built as `BufferGeometry` data with P06b atlas rect/period/offset/flags plus `a_meta` (seed, materialId, cavity, featureIndex):

| Material | Sheet | Features | Triangles | Vertices | Batch bytes |
| --- | --- | ---: | ---: | ---: | ---: |
| `wall` | facade | 6 | 430 | 1290 | 123,840 |
| `slab-edge` | roof | 1 | 58 | 174 | 16,704 |
| `interior-shadow` | facade | 1 | 238 | 714 | 68,544 |
| `roof-cap` | roof | 6 | 175 | 525 | 50,400 |
| `parapet` | roof | 3 | 110 | 330 | 31,680 |

  Mesh total: **1,011 triangles** + 3 base prop cubes (36 triangles) = 1,047 triangles parity geometry. Props are instanced from P06a metadata: 1 `shade` pergola on `#350` and 2 `tank` instances on `#9` (deterministic matrices/seeds).
- **Parity state:** `?worldEnh=none` / `setEnhancements(all false)` reports all five enhancements false, `list:"none"`, geometry triangles 1,047, trim triangles 0, foliage `cutout-cards` with 190 trees; parity draws/triangles are **7 / 2,885** desktop-day and **1 / 1,838** desktop-night. Enhanced state adds trim/props/instanced foliage: **11 / 9,181** desktop-day, **11 / 6,779** phone-day, **3 / 6,638** desktop-night, **3 / 4,236** phone-night.
- **Ownership mask:** reliable keys = 4 native tuples (`#350`, `#349`, `#356`, `#9`; no missing); filter excludes exactly those 4 all-clauses under `NOT any` in 4 native layers (`buildings-wall`, `buildings-bevel`, `buildings`, `buildings-flat`); coarse trees disabled while B foliage owns canopy. On day seam frames, `queryRenderedFeatures` over the masked layers returned **115** (desktop) / **63** (phone) features and **0** matching replaced tuples (`matchingMaskedFeatures:0`), proving the query was non-vacuous and no replaced native tuple is duplicated underneath B.
- **Night R9:** all four night cells report `dayVisible:false`, `opacity:0`, facade/roof/trim/props hidden, `ownership.masked:false` (native lit windows restored) and B enhanced foliage remaining drawn (3 draw calls). Native A night cells likewise report architecture draws 0 and ownership unmasked. Day/night ownership and layer order are asserted per cell in `run.json`.

## 2. Named P07c enhancements — mechanism, A reproducibility, incremental cost

Built once during scene build (even when disabled, so live toggles work); `cpuMs`/`gpuMs` are adapter build/upload timings on SwiftShader; bytes are new geometry/instance/uniform buffers (P06b textures reused; no new textures).

| Enhancement | Mechanism | A can reproduce? | CPU / GPU build ms | Incremental bytes | Vertices / tris / draws | Status |
| --- | --- | --- | ---: | ---: | ---: | --- |
| `recesses` | Derived sill/lintel/jamb trim boxes from P06a openings (24 gable openings) + cavity/screen relief on shared mesh | partial — A draws shared interior-shadow/recess + contact shade, not derived trim/cavity | 8.70 / 0.10 | 331,776 | 3,456 / 1,152 / 1 | built, live, A-partial |
| `roofscape` | Instanced detailed tank (112 tris) + pergola (156 tris) templates + parapet top/side & roof deck relief; vent (64 tris) template CPU-tested only (no frozen fixture emits vent) | no — A merges unit cubes into roof sheet | 1.80 / 0.20 | 26,112 (incl. 384 instance bytes) | 1,140 / 380 / 2 | built, live |
| `foliage` | Instanced irregular broadleaf (30 tris, multi-tier cards + trunk) and palm (48 tris, two-segment fronds) clusters + contact discs (2 tris) from real tree archive and P06b canopy cutout atlas; wind from ambient clock (frozen reduced-motion) | partial — A has 7-card/7-frond templates; B adds richer tiers/fronds/variation/contact | 19.20 / 0.30 | 31,112 (baseline cards CPU bytes 441,120) | 240 / 6,638 / 3 | built, live (190 trees desktop: 159 broadleaf/31 palm/19 understory; 120 phone: 98/22) |
| `materials` | World-metre P06b UV/anisotropy cap 8 + non-periodic world-space weathering/damp + out-of-phase roof sample mixing; zero added textures | no — A uses fixed P06b UV/light shader | 0 / 0 | 0 | 0 / 0 / 0 | shader-only, live |
| `lighting` | Analytic 3-jitter-ray sun visibility + bent sky visibility over up to 8 shared feature boxes (skips own feature); no shadow map/render target/context | no — A has direct sun + sky fill only | 0 / 0 | 192 (6 boxes × vec4+vec2) | 0 / 0 / 0 | shader-only, live |

Base data build in the same run was 2,711.4 ms; scene build base 5.2 ms. Additional details: `roofscape` kinds emitted by frozen fixtures are `shade` + `tank` only; neutral P06b roof ramp only, no pools/amenities; foliage uses `canopy-cutout` atlas only; materials adds zero texture URLs.

### Live enhancement ablations (one desktop DPR2 reduced-motion page, 1000×700 → 2000×1266 frames)

Each pair toggles only the named enhancement off while all others stay on; state restored between pairs. `changedPixels` threshold max-channel >2; `strong` >12.

| Pair (pose) | Toggle ok / remaining list | Changed pixels (share) | Strong pixels (share) | Diff bbox (x0,y0–x1,y1) | Draws on/off | 3-frame avg ms on/off |
| --- | --- | ---: | ---: | --- | ---: | ---: |
| `recesses-wall` (gable wall) | true / `roofscape,foliage,materials,lighting` | 204,067 (8.06%) | 17,207 (0.68%) | 744,208–1247,867 (504×660) | 11 / 10 | 3.214 / 3.387 |
| `roofscape-tanks` (#9 roof) | true / `recesses,foliage,materials,lighting` | 233,590 (9.23%) | 4,585 (0.18%) | full frame (parapet/deck relief on roof) | 11 / 10 | 0.483 / 0.567 |
| `roofscape-shade` (#350 roof) | true / `recesses,foliage,materials,lighting` | 33,117 (1.31%) | 4,474 (0.18%) | 792,89–1655,679 (864×591) | 11 / 10 | 0.367 / 0.317 |
| `foliage-crown` (crown diagnostic) | true / `recesses,roofscape,materials,lighting` | 292,475 (11.55%) | 109,673 (4.33%) | 0,0–1486,1265 (foliage region) | 11 / 9 | 0.388 / 0.300 |
| `materials-wall` (gable wall) | true / `recesses,roofscape,foliage,lighting` | 134,085 (5.30%) | 3,305 (0.13%) | 744,208–1247,871 (504×664) | 11 / 11 | 0.471 / 0.450 |
| `lighting-pair` (adjacent pair) | true / `recesses,roofscape,foliage,materials` | 47,853 (1.89%) | 7,611 (0.30%) | 912,200–1287,743 (376×544) | 11 / 11 | 0.467 / 0.714 |

**Visual observations from the frames (all in `frames/ablations/`):**
- `recesses`: gable shows 24 dark openings gaining projecting sill ledges, lintels and jamb frames plus deeper cavity shading; visibly not flat stickers.
- `roofscape`: two cylindrical tanks with legs/drum/top vent replace blocky unit cubes; pergola becomes open timber posts/beams/slats instead of a solid cube; parapet/top vs side relief changes across roof deck.
- `foliage`: dense multi-tier irregular crowns with varied silhouettes, trunks and palm fronds replace sparse uniform cards; contact discs shade ground; winds with ambient clock in normal motion.
- `materials`: gable facade shows world-space damp/weathering variation and subtle colour/tone breakup rather than flat beige; roofs receive out-of-phase sample mixing + noise; no added tiled stain texture.
- `lighting`: foreground buildings cast soft analytic sun occlusion/sky-fill reductions onto adjacent walls/ground; no shadow-map allocation; night still hides day surfaces and restores native windows.
- Live pace averages above are noisy 3-frame SwiftShader measurements and are reported only, never used to claim hardware GPU/phone budgets.

**Honest visual defect (inherited P06b atlas):** in the roof-close diagnostic, P06b `roofscape-modular` surface tile sampling still shows a repeated weathered surface motif across large roofs (the P06b surface cell contains baked weathered marks and repeats at 4 m). P07c adds no stain texture and applies out-of-phase sample mixing + world-space noise, but it does not fully erase that inherited atlas pattern. The frozen P06b kit was not modified; recorded here for lead review rather than hidden.

## 3. Matched seam A / B parity / B enhanced observations

All cells use the same fitted pose between A native and B, the same clock (`2026-12-12` 12:30 day / 21:00 night, `America/Cancun`), reduced motion, overlays hidden for seam crops. Poses/actual camera match within tolerance for all 4 cells (`matched-pose-a-b` checks pass).

| Cell | Map crop | Seam bbox in map (CSS) | Per-feature widths×heights (#349/#350/#356) | A native vs B parity changed (share) | B parity vs B enhanced changed (share / strong) |
| --- | --- | --- | --- | ---: | ---: |
| `desktop-day` | 1440×833 | x451.3–993.6, y76.6–756.8 (542×680) | 142×161 / 138×164 / 253×250 | 303,138 (25.27%) | 253,204 (21.11% / 80,973) |
| `phone-day` | 780×1040 (390×520 CSS DPR2) | x27.0–365.7, y57.0–486.2 (339×429) | 89×101 / 86×103 / 158×156 | 196,200 (24.19%) | 162,647 (20.05% / 34,357) |
| `desktop-night` | 1440×833 | x451.3–993.6, y76.6–756.8 (542×680) | 142×161 / 138×164 / 253×250 | 194,189 (16.19%) | 114,418 (9.54% / 35,864) |
| `phone-night` | 780×1040 (390×520 CSS DPR2) | x27.0–365.7, y57.0–486.2 (339×429) | 89×101 / 86×103 / 158×156 | 92,870 (11.45%) | 52,884 (6.52% / 15,328) |

- **Phone seam framing fixed:** phone map is 390×520 CSS; all three seam features (#349 89×101, #350 86×103, #356 158×156) lie inside with margins (left 27, right 24, top 57, bottom 34); both seam clusters are legible in day and night phone frames, matching desktop framing (margins left 451, right 446, top 77, bottom 76). The old pose/cluster domination is gone.
- **A vs B parity cause split (desktop-day, JPEG frames; thresholds >2 / >12):**
  - combined A native vs B parity: 303,138 changed (25.27%), strong 142,359 (11.87%), mean abs diff 3.39;
  - B parity part contributions on the same live page: B foliage full-vs-hidden 88,845 changed (7.41%, strong 55,733, bbox 16,16–1430,832); B architecture full-vs-foliage-only 57,909 changed (4.83%, strong 49,190, bbox 448,0–1023,751);
  - B parity vs B enhanced: 253,204 changed (21.11%, strong 80,973, mean 2.14);
  - labelled page-mode frames: A `?world=architecture` vs B parity architecture-only 606,624 changed (50.57%); A `?world=foliage` vs B parity foliage-only 303,073 changed (25.27%).
  These are rasterized JPEG frames from two renderers (native MapLibre fill-extrusion/layers vs shared-context Three.js) plus rasterizer/AA/JPEG differences; part-frame diffs additionally include mode/tree-ownership differences (A architecture-only leaves the base coarse canopy on, while B shared mode disables coarse trees for B foliage ownership). They are recorded as observed renderer/shading/silhouette differences, not an exact per-pixel ground-truth mask. Native tuple masking is proven separately by 0 rendered masked matches among 115/63 returned features.
- **Night:** B parity vs B enhanced still differs at night because enhanced foliage geometry remains drawn (draws 3 vs 1; 6,638 vs 1,838 tris desktop), while B day surfaces are hidden and native lit windows are visible. Native A and B night frames show the same lit-window/dark-mass behaviour (see contact sheet).
- **Frames and entropy:** all 12 seam/integrated frames are non-blank (`meanLuma` 31–89, `stdLuma` 18.9–69.3; see `checks/visual-metrics.json`). Frame paths and sha256 are in `run.json`.

## 4. Diagnostics, GL/sentinel, motion, failure, controls

- **DPR2 probes:** 800×520 DPR2 viewport (canvas 1600×922, pixelRatio 2 at wide/b75/b300; 700×460 → canvas 1400×802 after resize), 5 visible probes at every pose, max visible error **8.80e-9 CSS px** (limit 1): wide 3.36e-9, b75 8.80e-9, b300 6.89e-9, resize 4.31e-9.
- **Reduced-motion freeze:** two screenshots at fixed pose are byte-identical (`c6303d9b…` = `c6303d9b…`); ambient driver `running:false, paused:"reduced-motion", ticks:0, requests:0, time:0, fps:30`.
- **Normal-motion wind control:** separate non-reduced context has ambient running (ticks 61→81, time 4.42→6.42 s), `paused:null`, frames differ (hash differs), zero page/console errors; frame `frames/diagnostics/motion-normal.jpg`.
- **GL state / sentinel / framebuffer:** all 4 cells: 0 GL state mismatches across observed boundary frames (desktop-day 23 frames, phone-day 23, desktop-night 15, phone-night 23), framebuffer `failbacks:0`, last binding `default`, matched frames = checks; sentinel `P07B-SENTINEL` before/after `[255,0,255,255]` identical maxDelta 0 with `stateResetCalled/restoreCalled` true; `glError:0`; `forbiddenCalls` all 0 (`setSize`, `setPixelRatio`, `setAnimationLoop`, `shadowTarget`, `forceContextLoss`, `newContext`); renderer `suppliedContext:true, autoClear:false`, size/pixelRatio/animationLoop mutations 0, shadowMapEnabled false.
- **Context loss/restore:** before loss ready true, ownership masked true, coarse disabled true; on loss `contextLost:true`, ownership unmasked, coarse restored, fallback event `webgl context lost`; restore `ok:true`, `restoreCount:1`, ready true, GL mismatches 0, framebuffer failbacks 0, probes pass (max 2.80e-9), ownership re-masked, coarse disabled, all 5 enhancements still enabled. Known MapLibre race page error `Cannot read properties of null (reading 'projection')` happened 1× (matches prior P06e/P07 control); unexpected page errors 0.
- **Teardown/dispose:** `removeLayer("atlas-world-shared")` → layer absent, phase `disposed`, ready false, `onRemoveCount:2` (includes context-loss removal), disposed total 56 across loss+restore+teardown, `doubleDispose:0`, ownership unmasked, coarse trees restored, native filter restored (`filterAfter:"null"`, no ownership keys), context restoreCount 1.
- **Injected fixture failure fallback:** route returns HTTP 500 for `/atlas-world-preview/block.json`; result hasLayer false, 1 fallback event `fixture HTTP 500`, ownership masked false, coarse trees restored, layer order restored (`orderRestored:true`), page errors 0, one expected console resource error for the 500; shared state disposed/null.
- **Default route control:** `/explore?...` no `world`: live true, useful true, `worldOn:false`, atmosphere off, updated camera unchanged; **0** Three, **0** adapter, **0** native module, **0** fixture, **0** kit texture requests (8 existing baseline tree archive range requests only), total 217; 0 errors.
- **Native A control (`?world=both&enhance=none`):** mode `both`, architecture/foliage ready native, ownership masked true, coarse trees disabled true, 0 Three, 0 adapter, 1 native module, 1 fixture + 20 kit (P06b kit already used by A), total 254, 0 errors. Native A cells also cover phone/night (0 Three/adapter in all 4).
- **Shared lazy network:** each shared cell requested 2 Three modules (`three.module.min.js`, `three.core.min.js`), 5 adapter modules, 1 fixture, 16/20 kit textures, 8/10 tree archive requests, 0 native module, 0 HTTP errors, all asset responses 200/206. Adapter timeline order (handover→adapter start→data loaded→Three imported→ready) passes for all 4 cells; resource timing also shows Three after handover for phone-day, desktop-night, phone-night (desktop-day exceeded the browser's 250-entry resource timing buffer so `threeStart` is null there; timeline + network still prove lazy ordering).
- **Default SSR 4/4 vs committed-HEAD `676068a`:** working-tree dev SSR byte-identical to control after normalizing only dev-injected origin/port and control worktree path strings (4/4 `identical:true`, status 200 both sides):

| Route | Working = control normalized sha256 | Bytes |
| --- | --- | ---: |
| `/explore` | `43d3065357dda6989d45fe2dcf3f3fc52d23fd3b9a261655f329228adceb7f0a` | 128,792 |
| `/explore?city=tulum` | `539e7e42e2fd57e97452ff392e42920787654adbcb425710bb166c3845728efd` | 681,370 |
| `/explore?city=tulum&hood=aldea%20zama` | `a54ced812b7c9eacc126601b2c79bcfbb42252e10b2f5676de326d405fadeb0d` | 291,555 |
| `/explore?city=tulum&hood=aldea%20zama&dev=muwan` | `690adfb456a19765e13f960f16453cecd042bb3c2c1208de9bc7f619e574fd5b` | 295,208 |

## 5. Commands and exits (observed)

| Command | Exit | Observed result |
| --- | ---: | --- |
| `xvfb-run -a -s "-screen 0 1600x1000x24" node scripts/capture-atlas-world-p07c.mjs --base http://127.0.0.1:4348 --ssr-control http://127.0.0.1:4350 --ssr-control-prefix /home/admin/.cache/opencode-tmp/opencode/p07c-head/` | 0 | 4 B cells + 4 native A cells + 2 cause-split A pages + 6 ablation pairs + diagnostics/context/teardown/motion/failure + 2 controls; manifest failures 0; SSR 4/4 identical; `logs/capture-p07c.log` |
| `node scripts/analyze-atlas-world-p07c.mjs` | 0 | 95/95 checks passed, 0 failed; contact sheet built; visual metrics + artifact hashes in `checks/visual-metrics.json` / `run.json`; `logs/analyze-p07c.log` |
| `node scripts/test-atlas-world.mjs` | 0 | aggregate suite 940/940 checks passed incl. P07c CPU/geometry/parser/source contracts + manifest checks (extra `source mirror missing … hash UNVERIFIED` notes are non-failing local-mirror warnings); `logs/test-atlas-world.log` |
| 8 P04 suites (`focus-motion`, `focus-view`, `arrival`, `discovery-state`, `discovery-view`, `focus`, `journey`, `workspace-state`) | 0 | all 8 exited 0; `logs/suites-p04.log` |
| `npm --prefix front run build` | 0 | Astro/Vite client+server build complete; `logs/front-build.log` |
| `git diff --check` | 0 | no whitespace errors; `logs/git-diff-check.log` |

## 6. Honest defects, limitations and UNVERIFIED

- **Software renderer only:** all browser observations/renders are headed Chromium 145 + SwiftShader software WebGL2 on a shared Linux box. **Hardware GPU, physical-phone FPS/VRAM/thermal/battery/network budgets are UNVERIFIED.** Phone viewport 390×844 DPR2 is Chromium device emulation (MapLibre phone tier, canvas pixel ratio 1.5); the DPR2 probe diagnostics use a desktop 800×520 DPR2 context (canvas pixel ratio 2).
- **Inherited P06b roof motif:** close roof diagnostic shows repeated weathered surface motif baked into P06b roofscape surface tile sampled at 4 m; out-of-phase mixing/world noise does not erase it; frozen P06b kit untouched, no new stain texture added. Recorded for lead review.
- **Diagnostic poses:** seam/close poses call `map.setMaxZoom(22)` beyond committed style `maxZoom:17`; labelled harness diagnostic only; default camera/door unchanged.
- **Roofscape vent:** vent template implemented and CPU-tested (64 tris); frozen P06 fixtures emit only `shade` (1) and `tank` (2), so no live vent appears.
- **A/B cause-split interpretation:** A native vs B parity differences are large rasterizer/shading/ownership frame differences, and page-mode part frames are not pure masks (documented in §3); B part contributions and masked-tuple query provide the cleaner cause/ownership proof.
- **Live timing noise:** ablation on/off 3-frame averages are noisy SwiftShader measurements; hardware budgets not claimed. Desktop-day resource timing entry overflow noted in §4; timeline + network prove laziness.
- **Context-loss race and injected failure console noise:** one known MapLibre `projection` error on injected context loss (matches prior control); one expected 500 console resource error on injected fixture failure; page errors 0 in both.
- **Night foliage:** enhanced foliage remains drawn at night while day surfaces hide and native windows restore (R9 preserved; matches P07b night contract).
- **Local mirror warning in test log:** final aggregate suite reported non-failing `source mirror missing for roofs/roofmesh/trees_bin/trees_index/landcover — hash UNVERIFIED` notes because the ephemeral local map-asset mirror was not present for those optional source-hash checks; all 940 checks passed and no production/evidence asset check failed.
- **No P07d/Stop D:** no lifecycle/Stop D claim; only preview B lane evidence. Artifacts/hashes in `run.json`; docs/evidence remain uncommitted.

## 7. Files changed (all uncommitted)

Production/source: `front/src/designs/atlas/lib/world-shared/enhancements.ts` (new), `world-shared/geometry.ts`, `world-shared/adapter.ts`, `lib/map-client.ts`, `lib/world/diagnostics.ts`, `front/scripts/atlas-dev/plugin.mjs`. Scripts/tests: `scripts/capture-atlas-world-p07c.mjs` (new), `scripts/analyze-atlas-world-p07c.mjs` (new), `scripts/test-atlas-world-p07c.mjs` (new), `scripts/test-atlas-world.mjs` (wired P07c suite). Evidence: `docs/evidence/atlas-world-focus/P07c/` (README, report, capture.json, run.json, checks, frames, logs). Not touched: committed P05/P06/P07 evidence and frozen fixtures, `front/package.json`, vendored Three pin, pre-existing dirty docs/untracked assets; no commit/deploy/upload/R2/map-set rebuild/paid generation.
