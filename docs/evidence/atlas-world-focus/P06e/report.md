# P06e report — projected-size LOD, residency/caps/eviction, failure recovery and Stop C package

**Status:** evidence complete for P06e; captured on headed Chromium 145.0.7632.6 under Xvfb +
SwiftShader software WebGL2 (one browser at a time); work left **uncommitted** for lead review.
Stop C remains **OPEN** — `decision.md` is an intentionally unfilled skeleton, not a verdict,
approval or art sign-off.

**Scope gates honoured:** P06e only in `/home/admin/hp-atlas-living-light` on `feat/first-light`.
No Three.js install/renderer decision, no P07, no deploy/upload/R2/wh-dispatch/map-set rebuild, no
paid image generation/spend/provider switch. P06b/P06c evidence and committed P05/P06 frozen
files were not modified; pre-existing dirty docs (`docs/ATLAS_IMMERSIVE_EXPERIENCE_PLAN.md`,
`docs/ATLAS_LIVING_COAST_IMPLEMENTATION_PLAN.md`, `docs/art-direction/PLAN.md`) and untracked
P00/P02/concept assets were left untouched. One pre-existing P06d manifest artefact hash mismatch
(`docs/evidence/atlas-world-focus/P06d/run.json` recorded a stale `report.md` sha256/bytes from
before that report was finalised) was corrected to the existing file's hash/bytes so
`test-atlas-world.mjs` passes; no P06d evidence content was edited for P06e.

## 1. Door and default-off isolation

- **World flag:** unchanged from P06d (`parseWorldFlag(search)`); absent/`off`/unknown → `null`,
  `architecture`/`foliage`/`both` (and `on`/`1` → `both`) gated on coast model look in
  `map-client.ts`; `?atmosphere=on` remains the sea/sky preview gate.
- **Default route:** no `world`/`atmosphere`/`enhance` flags means no dynamic import of
  `world/native.ts`, no preview block fixture, no world kit/sea/sky preview request and no world
  masks/shaders. Working-tree SSR is **4/4 byte-identical** to the committed-HEAD control dev
  server serving the same live content after replacing only dev-injected origin/port and worktree
  path strings (`run.json.defaultOffInvariance`, `capture.json.ssr`). Browser default-route
  controls (desktop + phone, day + night; no world/atmosphere/enhance) report `world.on:false`,
  `atmosphere.on:false`, `sea.preview:false`, **zero preview asset requests**, zero page errors,
  and non-blank dashboard/clean frames; existing shipped tree-archive requests remain recorded.
- **Evidence containment:** both capture and analysis scripts refuse output outside
  `docs/evidence/atlas-world-focus/P06e/`.

## 2. Projected-size LOD

- **Projection:** `front/src/designs/atlas/lib/world/residency.ts` projects the eight transformed
  ENU bounds corners through the supplied map matrix into clip space, clips each box edge against
  the near planes (`w >= eps` and `z + w >= 0`) **before** dividing by W, then measures the CSS
  pixel extent from NDC and the map's CSS viewport (`map.transform.width/height`). No per-frame
  DOM measurement, DPR or zoom-only heuristic is used (asserted in `test-atlas-world-residency.mjs`
  and source checks). Tests cover transformed-matrix extent, DPR independence, resize, a box
  behind the camera and a box straddling the near plane.
- **Thresholds/hysteresis:** `LOD_THRESHOLDS` are material enter **8 px**, relief enter **48 px**,
  material exit **6.8 px**, relief exit **40.8 px**, hysteresis **0.15**. `nextLodTier` uses
  separate enter/exit decisions; threshold oscillation around 8 px enters material once and does
  not flap; rapid reverse cancels a pending upgrade.
- **Single opaque owner:** `createLodController` keeps the previous valid resident tier until the
  requested higher tier is resident and reports `singleOpaqueOwner:true`. The architecture layer
  draws only the active tier: massing = 1 flat-box draw (30 triangles, no texture),
  material = 2 textured draws (96 triangles, material-only
  opening mode), relief = 2 draw(s) (108 triangles, adds the validated
  roof-prop instance). The seam fixture has no reliable `floorCount`, so `openingMode` is
  material-only and relief adds the validated roof-prop mesh only (no invented recess storeys);
  this gap is recorded in stats/report.
- **Live transitions (`frames/lod`, `capture.json.lod`):** at the seam block, massing (far),
  material and relief (harness-only close pose; committed style caps zoom at 17) were captured as
  real frames; the slow-approach trace crossed all three tiers; threshold oscillation held the
  material owner; rapid reverse kept one valid owner each step and settled relief; a live resize
  from 1440 to 780 CSS width changed the projected CSS extent/width (`projection.viewportCss`)
  without DPR tricks. See `run.json.lod` / `checks/visual-metrics.json.lod` for the exact extent
  values, transitions, logs and frame metrics.

## 3. Shared residency, byte ledger, caps and eviction

- **Shared immutable keys + per-view revision tokens:** resources are keyed by immutable content
  identity (for example `texture:facade-modular:albedo:bebe1761b8cd:desktop` and tier/geometry
  keys). `createResidencyManager` reuses one loader/promise per key across views, holds
  reference counts, issues per-view revision tokens, discards stale late results once, and never
  disposes a resource still referenced by another view; aborting one view releases only its refs.
  Tests cover shared promise/refusal of one-view disposal, stale revision disposal once, shared
  pending result delivered to renewed current view, and context invalidation without disposing
  through dead GL.
- **Byte accounting before allocation:** RGBA8 texture bytes count every mip level as
  `w × h × 4` per level (array slices multiply), geometry counts vertex/index/instance buffers and
  temporary staging overlap; `admitTierResources`/`request` check caps before allocation and
  include pending staging overlap. `rgba8MipLevels/Bytes`, `textureResourceSpec`,
  `geometryResourceSpec` and `bufferResourceBytes` are unit-tested. Estimated resident bytes are
  a conservative RGBA8/mip ledger, **not** directly observed driver VRAM.
- **Eviction and lower-detail fallback:** invisible unreferenced entries are evicted oldest-first
  before visible/referenced resources; if the visible set still cannot fit, detail is lowered and
  the reason is appended to logs. Foliage also halves instance detail with a logged
  `lowered-instance-detail` reason when the resident cap cannot fit the visible instance set.
- **Caps:** mobile strictly `512 KiB` first-visible / `24 MiB` resident; desktop `1 MiB` /
  `48 MiB`. The measured P06b/P06d desktop architecture combined first-visible transfer
  (`1,077,614 B`, 29,038 B / 2.8% over 1 MiB) is a known P06b/P06d trade-off: desktop architecture
  uses an explicit `allowFirstVisibleOverflow` trade-off flag and logs `first-visible-overage`;
  mobile stays under 512 KiB (phone architecture first-visible 315,696 B; shared kit entries
  including canopy sum to 356,928 B) and both tiers stay far under the resident cap (desktop-day
  shared ledger resident 18,182,912 B = 17.34 MiB decoded RGBA8/mip estimate; phone-day shared
  ledger 4,551,424 B = 4.34 MiB). Desktop shared entries including canopy sum to 1,232,498 B
  transfer; the cap check is reported against the architecture kit first-visible set. The P06b
  sea/sky forward-transfer overage is handled by the existing
  one-family tiering (sea/sky are separately tiered and loaded behind `atmosphere`), recorded here
  rather than hidden; it is not silently folded into the mobile cap.
- **Draw budget:** `DRAW_BUDGET = 8`; architecture massing 1 / material 2 / relief 2 draws plus
  foliage 4 draws (broadleaf/palm leaves + contact passes) = at most 6 layer draws, within the +8
  budget. Real per-frame GL draw-call measurements (desktop-day 1440×900 DPR1, day,
  `enhance=none`, 4-6 frames each) and deltas against `off` are in `run.json.drawCalls` /
  `checks/visual-metrics.json`:

| Ablation mode (desktop-day) | Draw calls (median) | Delta vs `off` |
| --- | ---: | ---: |
| `off` | 470 | 0 |
| `architecture` | 472 | +2 |
| `foliage` | 473 | +3 |
| `both` | 475 | +5 |
| `atmosphere-only` | 470 | 0 |
| `combined` | 475 | +5 |

  `off` and `atmosphere-only` draw counts were measured by the targeted supplemental draw probe
  (`logs/draw-supplement.log`) because the main capture initially recorded draws only for modes
  with world layers enabled; the probe measured 470 on 4 frames for each.

## 4. Failure injection, fallback and context recovery

- **Missing architecture texture:** intercepting `facade-modular-albedo-1024-mip0.webp` with HTTP
  404 fails only the architecture upgrade; the layer is detached, fallback is recorded, native
  building ownership filter is restored (`ownership.masked:false`), original layer order and
  selection (`muwan`) are restored, and the frame remains a clean map with no page errors.
- **Missing foliage texture:** intercepting `canopy-cutout-512-mip0.webp` with HTTP 404 fails only
  the foliage upgrade; coarse `atlas-trees` is restored (`coarseTreesDisabled:false`), order and
  selection restore, frame is clean, no page errors.
- **Stale tile response / view abort:** the harness held the first-view `trees.bin` range
  responses while the camera left the view (with AbortSignal stripped from the requests to model
  late responses). The main capture's first attempt was weak (it left the view before the held
  request registered), so a targeted recapture of only this failure case was run after gating on
  map live/home/useful and camera settle (`logs/capture-p06e-supplement.log`,
  `capture.json.recaptureNote`). In the recaptured run, pending old-view requests were
  aborted/cancelled (`cancelledTileRequests:2`), `pending:0`, `visible:0`, `ready:false`, and
  `fetched:0`; after releasing the held responses, both late responses were discarded without
  applying tile data (`staleResponsesDiscarded:2`, `fetched:0`, `ready:false`). After returning to
  the close pose, foliage recovered cleanly (`ready:true`, no errors). The deterministic
  revision-fence tests (`createRevisionFence`, stale result disposal) and source contract check
  also cover the late-response discard branch.
- **Mid-upload cancellation:** intercepting and delaying the facade texture fetch, then removing
  `atlas-world-architecture` while the texture was in flight, cancelled the in-flight
  upload/decode (`cancelledUploads:5`) without leaving a half-built layer; ownership
  was released and the frame remained clean with no page errors.
- **Two WebGL context loss/restore cycles:** `WEBGL_lose_context` was used twice. On each loss the
  manager invalidated stale GL handles without disposing through dead GL, layers stopped drawing,
  ownership filters and coarse trees were restored, fallback events were recorded; on restore the
  layers were re-added once through the existing lifecycle (`onAdd` count 2 then 3, `onRemove`
  count 1 then 2, generation 2 then 3), ownership/filters, coarse swap, selection `muwan`, foliage
  owner and architecture active tier all restored. Proof frames before and after both cycles are
  non-blank (`frames/context/`).
- **Known pre-existing context error (honest defect):** each loss cycle logs MapLibre's internal
  `TypeError: Cannot read properties of null (reading 'projection')` from a pending source tile
  `loadTile` racing `style = null` during context loss. The same error was reproduced on the
  committed-HEAD control server (`capture.json.context.controlHeadContextLoss`), and no unexpected
  page errors were observed. This is recorded as a pre-existing MapLibre context-loss race, not
  hidden; state recovery still passed both cycles.

## 5. Stop C evidence package and capture matrix

- **Order:** integrated films were captured first, then ablations, LOD transitions, failure
  injection, context proof, default controls and SSR comparison.
- **Integrated films (4 cells: desktop 1440×900 DPR1 / phone 390×844 DPR2; day 12:30 and night
  21:00, 2026-12-12, America/Cancun; `?atmosphere=on&world=both&enhance=none`):** each cell has a
  dashboard frame, a clean home frame, and 4 real CDP screencast clips:
  - `approach` / `reverse`: dashboard-visible real `easeTo` camera moves between seam zoom 15 and
    committed maxZoom 17, with direction verified from recorded camera traces;
  - `wind` / `sea`: stationary-camera clean-map screencasts at home / sea-sky diagnostic pose,
    showing real foliage wind time and sea/sky frame advancement (not static/blank frames).
  All 16 clips have >=4 saved frames with sha256 hashes in `clip.json`; first/last frame diffs are
  nonzero and frames are non-blank (`checks/visual-metrics.json.integrated`).
- **Ablation frames (4 cells × 6 modes = 24 cells):** `off`, `architecture`, `foliage`, `both`,
  `atmosphere-only`, `combined`; dashboard, clean home, harness-only seam-close (labelled
  `diagnosticBeyondCommittedMaxZoom`) and desktop-day sea pose. Request families match each mode
  (off = zero preview requests; architecture = facade/roof/fixture; foliage = canopy + archive;
  both = facade/roof/canopy/fixture; atmosphere-only = sea/sky; combined = all). Mode-isolation
  pixel diffs are recorded; frames are non-blank including phone DPR2 frames.
- **LOD tier frames:** `frames/lod/massing.jpg`, `material.jpg`, `relief.jpg` plus
  `capture.json.lod` trace/oscillation/rapid-reverse/resize records.
- **Failure/context frames and controls:** `frames/failure/*.jpg`, `frames/context/*.jpg`,
  `controls/default-*.jpg` (default route without `world`/`atmosphere`/`enhance`, desktop + phone,
  day + night, zero preview requests, `world.on:false`, `atmosphere.on:false`,
  `sea.preview:false`).

### Commands and exits (observed)

| Command | Exit | Observed result |
| --- | ---: | --- |
| `xvfb-run -a node scripts/capture-atlas-world-p06e.mjs --base http://127.0.0.1:4348 --ssr-control http://127.0.0.1:4349 --ssr-control-prefix /home/admin/.cache/opencode-tmp/opencode/p06e-head/` | 0 | 4 integrated cells / 16 clips, 24 ablation cells, 4 default controls, zero harness failures; SSR 4/4 identical. Stale-tile case later recaptured by the targeted probe below; see `logs/capture-p06e.log`, `logs/capture-p06e-supplement.log`, `capture.json.recaptureNote`. |
| targeted supplemental GL draw probe for `desktop-day` `off` / `atmosphere-only` (one browser at a time; no screenshots; see §3 and `logs/draw-supplement.log`) | 0 | median 470 draw calls on 4 frames for both `off` and `atmosphere-only`; merged into ablation cells and `run.json.drawCalls`. |
| `node scripts/analyze-atlas-world-p06e.mjs` | 0 | PASS: 826 required checks, 0 failed; complete artifact hash index in `run.json` / `logs/analyze-p06e.log`. |
| `node scripts/test-atlas-world.mjs` | 0 | 871 checks passed, 0 failed, including P06e evidence manifest assertions; `logs/test-atlas-world.log`. |
| 8 P04 suites (`focus-motion`, `focus-view`, `arrival`, `discovery-state`, `discovery-view`, `focus`, `journey`, `workspace-state`) | 0 | all 8 suites passed (focus-motion, focus-view, arrival, discovery-state, discovery-view, focus, journey with 3675 assertions, workspace-state); `logs/suites-p04.log`. |
| default SSR recheck (working tree vs committed-HEAD control on live content, dev origin/worktree-path normalised) | 0 | 4/4 routes HTTP 200 and byte-identical to the committed-HEAD control worktree on the same live content after normalizing only dev origin/port and worktree path prefix (`logs/ssr-recheck.log`; control worktree served on 4350 during this final recheck after the 4349 listener stalled; initial capture compared against 4349 in `capture.json.ssr`). |
| default-route browser recheck (no world/atmosphere/enhance) | 0 | 4 browser controls (desktop + phone, day + night, no world/atmosphere/enhance) report `world.on:false`, `atmosphere.on:false`, `sea.preview:false`, zero preview asset requests, zero errors, non-blank dashboard/clean frames; `logs/capture-p06e.log`, `controls/`, `run.json.defaultOffInvariance`. |
| `npm --prefix front run build` | 0 | Astro build complete (server built in 4.08 s); `logs/front-build.log`. |
| `git diff --check` | 0 | no whitespace errors; `logs/git-diff-check.log`. |

## 6. Lead review notes, defects, gaps and UNVERIFIED

- **Stop C is OPEN and not recorded as passed.** `decision.md` is an unfilled skeleton for the
  owner review; native success does not cancel the B comparison and native failure is not
  permission to silently change the scene.
- **Lead visual notes (carried from P06d and checked against P06e frames; still present):**
  - Sparse foliage coverage at the seam versus the dense coarse canopy in `off`/`architecture`
    (replacing the single coarse `atlas-trees` draw loses stand-level coverage at the seam close
    pose).
  - Textured architecture walls still read flat at 1:1.
  - Night sea view remains near-black.
  - Unmasked roof-detail archive layers remain native at seam features (recorded ownership gap:
    `roofs.pmtiles` detail layers have no per-feature id and property tuples match unrelated
    buildings; architecture masks only exact replaced building tuples, never whole layers).
- **Other gaps/defects:** seam fixture features have `openingMode` material-only (no reliable
  `floorCount`; relief tier adds validated roof-prop mesh only, recorded). Shipped style maxZoom is
  17; seam-close and LOD relief frames are harness-only `setMaxZoom(22)` diagnostics. Desktop
  architecture combined first-visible transfer is 1,077,614 B (29,038 B over 1 MiB), explicitly
  allowed/logged as a recorded P06b/P06d trade-off while mobile 512 KiB is strict. Pre-existing
  MapLibre context-loss `projection` TypeError is recorded and reproduced on HEAD control. The
  stale-tile case required a targeted recapture to reach the held/stale path (both late responses
  then discarded, `staleResponsesDiscarded:2`); the main capture log's earlier weak stale line is
  superseded by `capture-p06e-supplement.log` and `capture.json.recaptureNote`.
- **UNVERIFIED:** hardware GPU/mobile-device frame timings/FPS and driver VRAM; software SwiftShader
  WebGL2 frames/clips are diagnostics only. Decoded RGBA8/mip bytes are a conservative estimate,
  not directly observed VRAM. No hardware real-device mobile performance, real battery/thermal or
  network-cold lab measurement was performed. Stop C/art sign-off is pending owner review. P07
  Three.js shared-context comparison was not started.

## 7. Files changed (uncommitted)

Production/tests/scripts (all **uncommitted**):

- `front/src/designs/atlas/lib/world/residency.ts` (new) — pure projection, LOD thresholds and
  hysteresis controller, RGBA8 mip/slice and buffer byte arithmetic, residency manager with shared
  keys/revision tokens/refs/caps/eviction/lower-detail logs, foliage owner transition, revision
  fence, fallback restore helper, caps and draw budget.
- `front/src/designs/atlas/lib/world/native.ts` — architecture rewritten to three projected-size
  LOD tiers (massing flat box, material textured batch, relief + validated roof-prop instance),
  shared residency per kit/tier, resource ledger/caps/deduped requests, single active owner,
  context loss/restore, manager-based disposal; foliage updated to residency-managed canopy
  texture, revision fence, inflight cap 2, instance-cap lower-detail logs, owner transition,
  context handling.
- `front/src/designs/atlas/lib/world/diagnostics.ts` — extended diagnostics with `lod`, `memory`
  and `fallbacks` state/recorders.
- `front/src/designs/atlas/lib/map-client.ts` — fallback/detach helpers, original/live layer order
  and selection recording, foliage/architecture ownership/fallback/error callbacks, canvas
  WebGL context loss/restore reattach wiring, extended `__atlasMap.world.stats()`.
- `scripts/test-atlas-world-residency.mjs` (new), `scripts/test-atlas-world.mjs`,
  `scripts/test-atlas-world-native.mjs` — deterministic P06e checks wired into the aggregate suite
  (projection/near-clip/DPR/resize/no-DOM LOD, thresholds/hysteresis/oscillation/rapid reverse,
  byte math, shared keys/refs/tokens/stale/context, caps/overflow/eviction/lower-detail, foliage
  transition/fence/fallback, source contracts) and P06e evidence manifest assertions.
- `scripts/capture-atlas-world-p06e.mjs`, `scripts/analyze-atlas-world-p06e.mjs` (new) — headed
  Chromium/Xvfb capture harness and deterministic sharp-based analyzer.
- `docs/evidence/atlas-world-focus/P06e/` (new, uncommitted) — `README.md`, `report.md`,
  `decision.md`, `run.json`, `capture.json`, `checks/visual-metrics.json`, `frames/`, `clips/`,
  `controls/`, `logs/`.
- `docs/evidence/atlas-world-focus/P06d/run.json` — corrected pre-existing stale `report.md`
  artifact sha256/bytes to the existing file so the aggregate suite passes (no P06d content
  changed).

Not touched: P06b/P06c evidence, committed P05/P06 frozen files, pre-existing dirty docs
(`ATLAS_IMMERSIVE_EXPERIENCE_PLAN.md`, `ATLAS_LIVING_COAST_IMPLEMENTATION_PLAN.md`,
`art-direction/PLAN.md`), untracked P00/P02/concept assets. No commit, upload, R2, deploy,
wh-dispatch, map-set rebuild, paid generation/spend, Three.js/P07 work.
