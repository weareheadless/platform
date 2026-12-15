# P05b — paired controls, P00 black-horizon fix, Muwan source check and shake trace

All runs are live headed Chromium 145.0.7632.6 under `xvfb-run -a` + SwiftShader against the P05 dev server `http://127.0.0.1:4348`, one browser at a time, desktop `1440×900` DPR1, locale `en-US`, timezone `America/Cancun`, date `2026-12-12`, clocks `t=12:30` (day) and `t=21:00` (night). Both variants are captured with `focus=unfolded` and the exact home URL builder used by the paired runs: `/explore?focus=unfolded&city=tulum&hood=aldea%20zama&dev=muwan&t=…&date=2026-12-12` plus `&materials=on` for the materials variant.

The raw paired runs are:

- **Pre-fix snapshot:** `../controls/pre-fix/control/` and `../controls/pre-fix/materials/` (captured on the unmodified source as the paired baseline; see caveat below).
- **Post-fix refreshed controls:** `../controls/control/` and `../controls/materials/` (captured after the independent `sea-layer.mjs` horizon fix; day + night both).
- **Normalized analysis:** `summary.json` (deterministic re-analysis by `../scripts/analyze-controls.py`, no browser).

## 1. Paired shipped control vs `?materials=on`

| Run | Variant | Clock | `materials=on` | Material responses | Loaded images / diagnostics | Errors | Asset proof |
| --- | --- | --- | --- | ---: | --- | ---: | --- |
| `control` | shipped | day | false | 0 | `on:false`, requested `{wall:false,roof:false,canopy:false}`, `roofmesh.active:false`, `trees.active:false` | 0 | `assetsLoaded:true` (shipped requests no sheets) |
| `control` | shipped | night | false | 0 | same as day | 0 | `assetsLoaded:true` |
| `materials` | `?materials=on` | day | true | 4 (`3` distinct 200 WebPs) | `on:true`, images `atlas-mat-wall`, `atlas-mat-roof`; requested wall/roof/canopy all true; `roofmesh.active:true` (71,502 B), `trees.active:true` (94,066 B) | 0 | `assetsLoaded:true` |
| `materials` | `?materials=on` | night | true | 4 (`3` distinct 200 WebPs) | same as day | 0 | `assetsLoaded:true` |

Asset-loaded proof is not just the switch value: `control.json.runs[*].materialResponses` records each network response (`/atlas-materials/ddd62d6449a6/{wall-detail,roof-detail,canopy-foliage}.webp`, HTTP 200, `image/webp`, content-length headers `61,916` / `71,502` / `94,066`), and `runs[*].materials` records the live diagnostics (`requested`, `images`, `roofmesh`, `trees`, `errors: []`). Shipped control issues **zero** requests under `/atlas-materials/`, confirming no sheet loads without the opt-in query flag.

Frames (JPEG, real `page.screenshot`): `control/frames/{day,night}-{home,home-map}.jpg`, `materials/frames/{day,night}-{home,home-map}.jpg`; pre-fix equivalents under `pre-fix/`. All frame hashes are in `summary.json.frameHashes`.

### Day/night palette separation and R9 night preservation

`summary.json.palette` measures the saved map frames (PIL/numpy):

- Shipped control: day home mean luma **90.03**, night home **50.15**; day map **78.20**, night map **35.13** (Δ 43.07).
- `?materials=on`: day home **78.56**, night home **50.19**; day map **65.84**, night map **35.17**.
- Night materials-vs-control: mean absolute pixel difference **1.17** (home) / **1.32** (map out of 255) — the material overlays do not leak daytime palette into the night clock.
- The P04 night home reference (`../../P04/frames/home-desktop-night.jpg`) measures mean luma **50.16**, matching P05 post-fix night **50.15**; the R7 reveal host and R9 night clock/style paths were not edited by the horizon fix.

Status: **PASS** — night stays night and the material wiring changes day surface detail only.

## 2. P00 black-horizon defect: reproduction, independent fix, refreshed controls

**Pose:** z17 / pitch 85 / bearing 100.68 centered `[-87.4619, 20.1986]` — the exact P00 defect pose (`../../P00/defects/roof-up-z17-p85-b100.68.jpg`; P00 probe recorded an 18-row dark run at z16.3 and the same dark run at z17).

**Reproduction caveat (recorded honestly):** under `focus=unfolded` home framing, the focus dashboard padding (`top/bottom 223`, `left 887`, `right 51` in the post-fix pose snapshot; map padding is applied by the workspace) changes the effective clear frame and sea-layer horizon (`0.594` → `0.624` in the earlier focus probe), so the P00 dark band does **not** appear at the same pose on the focus-framed route (`pre-fix/control/frames/day-defect.jpg`, `pre-fix/materials/frames/day-defect.jpg` show no horizon dark rows). The defect is captured truthfully on its original P00 context, the default `/explore?city=tulum&hood=aldea%20zama&…` route with no focus padding, in a separate page in the same build/browser session.

| Stage | File | Pose / route | Result (horizon zone rows 12%–78% of height) |
| --- | --- | --- | --- |
| P00 history | `../../P00/defects/roof-up-z17-p85-b100.68.jpg` | z17/p85/b100.68 default route | dark horizon band reported in P00 probe |
| Pre-fix live probe | `pre-fix/defect-p00-before.jpg` (+ `.json`) | exact pose, default route, pre-fix source | **13 dark rows, 324–336**, detector `detectedBlackHorizon:true`; raw probe row 324 = `[8,4,1]` |
| Post-fix refreshed control | `control/frames/day-defect.jpg` | exact pose, default route, fixed source | **0 dark horizon rows** (`detectedBlackHorizon:false`) |
| Post-fix refreshed materials=on | `materials/frames/day-defect.jpg` | exact pose, default route + `&materials=on`, fixed source | **0 dark horizon rows** (`detectedBlackHorizon:false`) |

`summary.json.defect` records the full before/after metrics and the exact pose. The post-fix default-route defect frame is re-captured inside each refreshed control run (`control.json.runs[day].defect` and `materials=on` equivalent) and also exists as `day-defect.jpg`; night runs reuse the same source and are covered by the night frame + palette check above.

**Root cause (independent, no shader masking of other defects):** MapLibre's sky/atmosphere pass leaves `fragColor` uninitialised pure black where its mathematical sky horizon cuts above the rendered ground data edge at steep pitch. `front/src/designs/atlas/lib/sea-layer.mjs` drew its sky band only on water pixels and returned early on `water < 0.004` with `src` untouched, so the no-data void stayed black. The fix adds a single early-return branch when `u_skyGain > 0.5`: any pure-black void pixel (`1 - smoothstep(0, 0.012, max(src.rgb))`) **above the sea horizon** is filled with the active clock's own `u_skyHorizon`/`u_skyTop` gradient (`mix(u_skyHorizon, u_skyTop, t)`); land, town, bright pixels and night palettes are untouched because the mask is both black-only and horizon-side-only. The probe verified rows 324–336 changed from black `[8,4,1]` to clock sky `[249,235,215]` with `darkRows: []` (`defect-p00-after-probe.json` / `.png`). This is a 14-line source change in `sea-layer.mjs` only; no other source file changed.

**P00 before/after completeness:** pre-fix paired control/material frames and probe frames are retained under `pre-fix/`; post-fix paired controls were refreshed after the fix with **both day and night** clocks. The earlier focus-framed pre-fix `day-defect.jpg` files are kept with a note that they did not reproduce the band because of dashboard padding, not to hide the failure.

## 3. Muwan “From” vs single-ask source check

`muwan-source-check.json` records a live SSR fetch of `/explore?focus=unfolded&city=tulum&hood=aldea%20zama&dev=muwan` (copy `muwan-focus-ssr.html.txt`, sha256 `cf832708…4df24`, 344,831 B) compared with the P00/P02 snapshot data:

- Live HTML contains `$145,485`, `"isFrom":false`, `MXN 2,887,500`, `Price list 17 Sept 2026`.
- No `From $145,485` prefix is rendered near the ask; `price_from == price_to == 2,887,500 MXN`, `isFrom=false` remains the source truth.
- Conclusion: the “From” vs single-ask conflict was a presentation discrepancy, not a source range. **The audited single ask is retained**; no production change was made.

## 4. Low-zoom shake tracking (drift vs tile swaps)

See `../fixture.json` → `clips.lowZoomShake` for the live trace recorded while easing `z12.4 → 15.8` (pitch 50, bearing 0) over 4.5 s at the Tulum low-zoom interval: each sample records time, zoom, pitch, bearing, live centre, fixed-ground-point screen projection (`map.project(fixed)`), plus all `map.on("data")` tile events. Analysis of the saved trace is summarised in section 4 of `../report.md` and `../run.json` (`shakeAnalysis`): it separates fixed-point screen motion correlated with zoom change from tile-add/load events. Visual shimmer certification on SwiftShader stills is **UNVERIFIED**; the trace is retained for real-hardware/GPU follow-up, and no shader masking was added.

## 5. Commands / exits

| Step | Command | Exit |
| --- | --- | ---: |
| Pre-fix control day | `xvfb-run -a node scripts/capture-atlas-world.mjs --mode control --variant control --clocks day --label pre-fix --out docs/evidence/atlas-world-focus/P05/controls/pre-fix/control --base http://127.0.0.1:4348` | 0 |
| Pre-fix materials day | same with `--variant materials --out …/pre-fix/materials` | 1* |
| Post-fix control day+night | `xvfb-run -a node scripts/capture-atlas-world.mjs --mode control --variant control --label post-fix --out docs/evidence/atlas-world-focus/P05/controls/control --base http://127.0.0.1:4348` | 0 |
| Post-fix materials day+night | same with `--variant materials --out docs/evidence/atlas-world-focus/P05/controls/materials` | 0 |
| Re-analysis | `python3 docs/evidence/atlas-world-focus/P05/scripts/analyze-controls.py` | 0 |
| Default SSR isolation | compare four default dev-SSR documents with P03 baseline (`default-ssr-check.json`) | 0 (4/4 identical) |

\* The pre-fix materials capture exited 1 only because its original `assetsLoaded` predicate expected `images.length >= 3` while the live diagnostic lists the two discrete GL image names (`atlas-mat-wall`, `atlas-mat-roof`) plus separate `roofmesh`/`trees` proofs; the raw capture JSON was re-evaluated against the actual recorded proof (3 distinct 200 WebP responses, both overlay images, active roofmesh using 71,502 B roof sheet, active trees using 94,066 B canopy sheet) and set to `assetsLoaded:true`. The post-fix script uses the corrected proof predicate; no capture data or frame was replaced.

## 6. Explicit limits / UNVERIFIED

- **Visual low-zoom shimmer** is UNVERIFIED on SwiftShader; the trace is recorded, not a motion certification.
- **P00 defect on focus-framed route** does not reproduce due to dashboard padding; reproduction and fix validation use the original default P00 route, as documented above.
- **Hardware/GPU memory** (texture VRAM) is estimated from decoded bytes, not driver memory; see `../controls/measure/measure.json` and `../report.md`.
- **Night P00 defect pose** was not separately re-captured at night (the day default-route before/after is the defect artifact; night palette continuity is checked via the refreshed night home/map frames).
- **No paid generation/spend/upload/deploy/commit** in P05b.
