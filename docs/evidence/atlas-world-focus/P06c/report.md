# P06c report — opt-in sea/sky preview behind `?atmosphere`

**Status:** complete for P06c; evidence captured and checked on headed Chromium 145.0.7632.6 under
Xvfb + SwiftShader (one browser at a time); work left **uncommitted** for lead review. Runtime
06b sea/sky sheets remain **unwired** (`SKYSEA_ASSETS` entries stay `null`; the preview exercises its
procedural fallback behind the documented 06b texture interface and requests zero runtime sheets).

**Scope gates honoured:** P06c only — no deploy, R2 upload, wh-dispatch, map-set rebuild, paid image
call/provider switch, Three.js install or renderer decision, P07, 06b asset authoring, or
06a/06d/06e work. Pre-existing dirty docs/assets and P06/P06b files were not touched or staged.

## 1. Preview door and default-off isolation

- **Flag:** `parseAtmosphereFlag(search)` in `front/src/designs/atlas/lib/skysea.mjs` parses
  `?atmosphere=on|1|both` → `"both"`, `?atmosphere=water` → `"water"`, `?atmosphere=sky` → `"sky"`;
  absent, `off` or any unknown value → `null` (OFF). `map-client.ts` gates it with
  `MODEL_LOOK && initial.variant === "coast"`, matching the existing Atlas A/B door convention.
- **Default route unchanged:** with the flag absent/false, `seaLayer` receives `preview:false` /
  `assets:null`. It links only the shipped legacy `FRAG` program (`state.program = linkProgram(gl, FRAG)`),
  never compiles `FRAG_PREVIEW`, never loads 06b/preview assets, and executes the shipped GL calls.
  The legacy `FRAG` shader source and P05 void-fill block are byte-for-byte unchanged. Default SSR
  documents for all four P03 routes are byte-identical (4/4 below); browser default-route controls
  keep `atmosphere.on:false`, `sea.preview:false`, zero preview/runtime-sheet requests and zero errors.
- **Reversible:** `?atmosphere=on` opens a render-time-only door. `__atlasMap.atmosphere` exposes
  `{ on:true, mode, stats(), setMode("both"|"water"|"sky") }` when enabled and `{ on:false }` otherwise;
  `seaLayer` exposes `setSun(az,el)`, `setPreviewMode`, `setEnabled` and richer stats (`preview`,
  `previewMode`, `hasWaterTex`, `hasSkyTex`, `assets`, `originMerc`, `waterBit`, `skyBit`). Removing the flag
  returns to the shipped shader with no state to clean up.
- **Shared context / copy count:** preview reuses `seaLayer`'s single full-screen framebuffer copy and
  single draw; no additional full-screen copy or pass is added (`frames`/`copies`/`draws` advance 1:1
  in capture stats). Layer order and style work remain inline in `map-client.ts`/`sea-layer.mjs`.

## 2. Sea implementation (world-anchored, masked, live-sun)

Implemented in the preview program in `front/src/designs/atlas/lib/sea-layer.mjs` with pure
math/constants in `front/src/designs/atlas/lib/skysea.mjs`:

- **Coastline mask preserved:** the existing style-derived water classification (`waterLo/Hi`,
  green test, bright cut, horizon logic) still decides every water pixel; no new water polygon,
  no data move, no coast edit. Near-parallel/backward rays use the distant-water limit only inside
  that water branch; the P05 void-fill/sky path remains.
- **View-ray / water-plane intersection:** `composePixelToLocalMatrix(pixInv, worldSize, originMerc, lat)`
  composes MapLibre's screen-pixel→world homogeneous inversion with the normalized-Mercator→local-ENU
  metre transform in CPU double precision before upload. This avoids float32 cancellation at ~10⁷ world
  pixel coordinates, which had quantized both wave positions (~1 m blocks) and steep-pitch sky rays
  (wedge bands). `viewRayLocal(cssPx)` unprojects near/far local points and normalizes `far - near`;
  `u_eyeLocal` is computed in double precision. Local ENU metres are anchored to the map origin
  captured at layer `onAdd`, so the same world point gets the same waves from any camera.
- **Two world-anchored scales, different headings:** broad swell components 24 m/15 m/18 m/21 m
  (slope gain 0.55) and fine 1–3 m ripples 2.8/2.0/1.4/2.4 m (0.055), each with four travel headings
  and weights summing to one; broad and fine heading sets differ by >70°. The 12–25 m / 1–3 m bands
  are asserted in tests. Procedural wave height/normal/gradient matches the embedded GLSL equations.
- **Pixel-footprint attenuation:** `waveAtten(foot, lambda) = exp(-2.5 * (foot/lambda)^2)` per
  component; pixel footprint is `(dist * pixelAngle) / max(|dir.z|, 0.001)` with `pixelAngle` from the
  map vertical FOV and drawing-buffer height. Fine ripples flatten before broad swell at distance;
  attenuation is monotonic in footprint and near-zero for unresolved frequencies.
- **Wave shading from both scales and live light/view:** the world branch derives broad+fine slopes
  from the combined wave normal (`N.xy`, already footprint-attenuated) and multiplies the sea by
  `1 + 0.65 * waveShade` with a small sky-reflection lift on crests, where `waveShade` projects the
  slopes toward the live light and view (`L.xy`/`V.xy`, not screen space). This keeps broad swell
  and fine chop legible as light/dark water at every clock (including the moonlit night sea) rather
  than only through sparse glints; mean night blue stays at the shipped dark level.
- **Glints from view, normal and live sun:** world specular uses `N` from the two-scale surface,
  `V` from camera to world intersection, `L = normalize(u_sunDir)` from the live celestial sun/moon
  direction (`applyClockLight`/`paintClock` pass live az/el; harness `setSun` for tests). Broad,
  tight and broken sparkle lobes plus a broad warm sun path derive from `N·H`; the envelope moves
  with the sun across world positions, not with a screen-locked `u_sun` column or camera-centre clamp.
  The world branch never reads the legacy screen-space `u_sun`/sparkle grid.
- **Shore shelf/foam:** still read only from the style's own shallow/surf luminance (`shelfAt`,
  `smoothstep(u_foamFrom, lum) * u_foamGain`); no procedural shore foam was added.
- **Colour/framebuffer convention:** existing framebuffer byte/255 palette is consumed once; no
  second tone map or gamma decode. Night palette and R9 are preserved (day/night luma separation and
  night cloud gain below).

## 3. Sky implementation (wrapped, two bands, edge light, distance fade)

- **Sampling:** view-ray direction is reconstructed through the CPU-composed local matrix and mapped
  to wrapped azimuth/elevation (`u = fract(atan(dir.x, dir.y)/2π)`, `v = clamp(elev/(π/2),0,1)`). The
  procedural fallback uses periodic value noise whose x period is exactly `scale[0]` cells around the
  360° azimuth (`float period = su;`), so the north seam wraps without a discontinuity; the second
  depth band uses half the angular frequency and a slower drift (`band1Drift` 0.004, `band2Drift`
  0.0015), mixed 65/35. Cloud densities are sparse trade-wind cumulus with long clear gaps
  (measured mean/clear/dense in tests) and multiple headings/cell scales (band1 `[30,10]`, band2 `[15,5]`).
- **Sun-facing edge light:** density is sampled again toward the live sun direction
  (`dir + 0.18 * sunUnit`); the difference (`edgeGain 4`) lights sun-facing cloud edges and adds warm
  tint from the active clock.
- **View-distance fade (not a screen stripe):** cloud layer height is 2400 m above the water plane;
  distance is `max(1, cloudAlt - eyeLocal.z) / max(dir.z, 0.001)`, contrast fades with
  `exp(-dist / 32000)` and is multiplied into density/edge before colour mixing. No horizontal screen
  stripe or 2D screen-Y fade exists in the sky function.
- **Mask and no land spill:** sky sampling only runs above the computed horizon on pixels matching
  the P05 pure-black void or the active clock's sky/background colour line (between `u_skyTop`,
  `u_skyHorizon` and `u_bg`, tolerance matched to the source framebuffer). The same mask is removed
  from the water mask (`water *= 1 - skyMask`), so bright sky is not classified as water by the legacy
  thresholds and land/sea colours are not painted as sky. The P05 pure-black void fill
  (`outEarly = mix(outEarly, skyFill, aboveFill * voidBlack)`) remains intact and is verified at the
  P00 defect pose with the preview flag on.
- **No blur added to V.3:** the preview changes colour/normal/glint/cloud maths only; it adds no
  screen-space blur, no second pass, no miniature lens change. Sharpness ratio vs default-off clean
  controls is measured below and remains retained on the land/water ROI.

## 4. 06b asset contract and procedural fallback

`front/src/designs/atlas/lib/skysea-assets.mjs` exports `SKYSEA_ASSET_CONTRACT` and
`SKYSEA_ASSETS = { sea: null, sky: null }`; `asset-contract.md` documents the exact handshake:
`/atlas-world/<kitHash>/sea-water-planes-{1024,512}.webp` (RGBA8 linear data: R/G normal X/Y +V up,
B roughness, A reserved; repeat; broad 18.0 m / fine 2.4 m authored scales; trilinear mips +
footprint attenuation; hashes TBD by 06b) and `/atlas-world/<kitHash>/sky-cloud-density-{2048x512,1024x256}.webp`
(single-channel R density linear on black; repeat S / clamp T; zenith-top image with loader Y flip so
T=0 horizon, T=1 zenith; azimuth U=0 north clockwise wrap; 2400 m layer with slower second band and
distance fade; mip/seam checks; hashes TBD by 06b). Both shader branches (`u_hasWaterTex`/`texture`
and procedural `grad_broad`/`grad_fine`; `u_hasSkyTex`/`texture` and procedural `cloudBand`) exist
behind the same uniforms. Null entries issue zero network requests and the live evidence exercises
the fallback only. The P06b kit is committed at `811e247` under
`front/public/atlas-world/bebe1761b8cd/` (manifest digest `bebe1761b8cd…0c5d1f`); P06c did not edit
or wire those files (runtime placeholders stayed null, contract hashes remain `TBD by 06b`).

## 5. Deterministic tests

`scripts/test-atlas-world-skysea.mjs` is loaded by `scripts/test-atlas-world.mjs` and covers:

- flag parsing/default-off isolation (absent/off/unknown → null; on/1/both/water/sky parse; map-client
  gating; only legacy `FRAG` linked by default and no preview uniforms on the default path);
- world anchoring (two cameras hitting the same water-plane point at the same local metres/waves),
  broad 12–25 m + fine 1–3 m scales, multiple headings/weights, travelling deterministic waves,
  pixel footprint growth with grazing/horizon/DPR and attenuation/flattening of unresolved normals;
- CPU pixel→local matrix zero-cancellation at screen centre and no float-cancellation unproject path
  left in the preview shader;
- glint peaks on mirror view/normal/sun geometry, vanishes away, moves with sun azimuth, ENU sun
  convention, world branch uses live `u_sunDir`/glintCol and never screen `u_sun`; world wave shading
  uses combined-scale `N.xy` toward live light/view with no `gl_FragCoord`/screen-space term;
- sky UV mapping (north S=0, east clockwise, T=elevation), seam continuity at 359.7°/0.3° and exact
  azimuth period in shader (`float period = su;`), 06b strip UV seam distance, sparse cloud
  density/clear-gap distribution, slower second depth band and time drift, sun-facing edge light,
  view-distance fade/horizon→0, no screen-stripe fade, sky mask accepts void/background and rejects
  land/below-horizon, mask order before water, P05 void fix preserved;
- forward / near-parallel / backward water-plane rays (distant limit only inside branch), shore foam
  from style luminance only;
- day/night clock separation, night cloud gain dims, map-client night gain wiring;
- 06b contract fields (paths, channels, linear colour space, wrap, orientation, periods, mip policy,
  TBD hashes), null placeholders, no fetch when null, fallback + texture branches, mode bits;
- harness containment (capture refuses output outside P06c; analysis is deterministic/no-browser and
  writes only P06c), asset-contract doc presence;
- when `run.json` exists: manifest schema/checks, all listed artifacts exist with matching SHA-256,
  full capture matrix (water/sky/both × desktop/phone × day/night), sweep north/away-sun/pitch85,
  clips and default-off invariance recorded.

Test failures exit nonzero (exercised during development; final run below exits 0). Because the
runner aggregates all checks, every failed `check()` is collected and `process.exitCode = 1` when the
failed list is non-empty.

## 6. Evidence capture and measured checks

**Final analysis result:** `PASS (evidence complete; artefacts uncommitted)` — 104 required checks passed, 0 failed; 117 artifact files hash-indexed in [`run.json`](run.json). Build `feat/first-light` @ `811e2470490a` (dirty worktree, P06c changes uncommitted), Chromium `145.0.7632.6`, map asset set `857163f0c0d1`.

**Capture volume:** 4 preview cells, 24 main frames, 36 sweep frames, 60 captured mode pose states, 2 default-off control cells, 3 screencast clips, 0 capture failures, 0 preview errors, 0 preview runtime sheet requests, 0 preview responses >= 400.

| Capture cell | Main frames | Sweep frames | Mode states | Day/night sun (az / el) | Errors | Responses | Asset requests | State |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| desktop-day | 6 | 9 | 15 | 175.42° / 46.55° | 0 | 0 | 0 | ok |
| phone-day | 6 | 9 | 15 | 175.42° / 46.55° | 0 | 0 | 0 | ok |
| desktop-night | 6 | 9 | 15 | 245.83° / 4.66° | 0 | 0 | 0 | ok |
| phone-night | 6 | 9 | 15 | 245.83° / 4.66° | 0 | 0 | 0 | ok |

**Clip motion traces (real CDP screencast of live `easeTo` sweeps, desktop 1440×900, clean):**

| Clip | Mode | Frames | North | Away-sun | Pitch 85 | min abs bearing | min away delta | max pitch |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| sweep-water | water | 10 | yes | yes | yes | 0.000° | 0.000° | 85.00° → 85.00° |
| sweep-sky | sky | 9 | yes | yes | yes | 0.000° | 0.000° | 85.00° → 85.00° |
| sweep-both | both | 9 | yes | yes | yes | 0.000° | 0.000° | 85.00° → 85.00° |

**Default-off SSR isolation (4 P03 routes, byte identity vs P05 baseline):**

| Route | Identical | SHA-256 prefix |
| --- | --- | --- |
| /explore | yes | 43d3065357dda698 |
| /explore?city=tulum | yes | f582da87af625253 |
| /explore?city=tulum&hood=aldea%20zama | yes | 9fd62595d0caa20c |
| /explore?city=tulum&hood=aldea%20zama&dev=muwan | yes | c2b38dac0a3de142 |

**Default-off browser controls (default route, no `?atmosphere`):** day/night full page + map-with-UI + clean poses; each control kept `atmosphere.on=false`, `sea.preview=false`, `previewMode=null`, 0 preview/runtime-sheet requests and 0 errors; the clean P00 defect frame with `?atmosphere=on` (`controls/day-defect-preview.jpg`) preserved the P05 void fill (no dark horizon band).

**P05 shipped control comparison** (same-pose saved JPEGs; dims match 4/4, hashes differ by ambient clock/waves advancing between captures while pixel diffs stay small):

| Control | Dims | P06c SHA-256 | P05 SHA-256 | Mean abs diff | Max abs diff | Changed share |
| --- | --- | --- | --- | --- | --- | --- |
| day full page | 1440×900 | b2773e6e5669b67c4a8393db33362dd152d3ae5c7ac8301bf5375c4dc7b3047f | dc92b3de87cfb3d23efadca490838ef553c7ec8d7c8740fd166d3ffbd4fb37ed | 1.2191 | 137 | 0.2665 |
| day map with UI | 1440×833 | 4472f53329c77a558477db71da253c1237087670b305ea4c16c175441dd9af5e | 1ce8fe3b971852c27bd74ec74a6b7ad4ce6a188cacc0fa3e1439bb00fe4932b1 | 1.1579 | 152 | 0.3033 |
| night full page | 1440×900 | a6473f6da4101ee1fffd5b3810cca4d1ae0c54e552c8fdd37bea52ae1b22dfdd | 60cd0908672a4656054d25aebe331f26596277764ff1582efb0bd0268480f699 | 0.4172 | 96 | 0.1079 |
| night map with UI | 1440×833 | e2ed239ca9c6f09d5ae2db37800a43127298bf7799db76babef7cb854e49ca1d | 2295a6f5683fe61484f9b068ec8f620d566058018f52ee872f70abb5384e3ee7 | 0.5051 | 90 | 0.1396 |

**Visual gates:** sharpness bottom-40 ROI median ratio `2.8554` (min `0.7752`, rows 32; gate median > 0.85, min > 0.5); sky pure-black max share `0.0046` (file `frames/phone-night/water-home.jpg`, gate `<= 0.02 of top 35% rows`); day/night palette desktop day `174.0643` → night `10.465` (Δ `163.5993`), phone day `177.4459` → night `8.5144` (Δ `168.9315`); P00 defect analysis `{"width": 1440, "height": 833, "horizonZone": {"start": 100, "end": 650}, "nearBlackRows": 0, "darkRuns": [], "horizonDarkRuns": [], "longestDarkRun": null, "nearBlackShare": 0, "detectedBlackHorizon": false}`; water-vs-both bottom-40 max mean abs diff `3.9741` over 82 isolation rows.

**Required checks:** 104/104 passed, failures 0. Full check list is in [`run.json`](run.json) (`checks`).

## 7. Acceptance matrix, commands and exits

**Commands and observed exits:**

| Command | Exit | Observed result |
| --- | --- | --- |
| `xvfb-run -a node scripts/capture-atlas-world-skysea.mjs --base http://127.0.0.1:4348` | 0 | 4 preview cells, 2 controls, 3 clips, 0 failures; `logs/capture-skysea.log` + `capture.json` |
| `node scripts/analyze-atlas-world-skysea.mjs` | 0 | 104/104 required checks passed, 0 failed; `logs/analyze-skysea.log`, `checks/visual-metrics.json`, `run.json` |
| `node scripts/test-atlas-world.mjs` | 0 | 769 checks, 769 passed, 0 failed (`logs/test-atlas-world.log`) |
| 8 P04 suites (`focus-motion`, `focus-view`, `arrival`, `discovery-state`, `discovery-view`, `focus`, `journey`, `workspace-state`) | 0 each | all 8 exit 0 (`logs/suites-p04.log`) |
| default SSR comparison (inside capture/analysis) | 0 | 4/4 routes byte-identical to P03/P05 baseline; `run.json.defaultOffInvariance.ssrIdentical=true` |
| `npm --prefix front run build` | 0 | Astro build complete (`logs/front-build.log`) |
| `git diff --check` | 0 | no whitespace errors, empty output (`logs/git-diff-check.log`) |

**Full frame matrix (hashes are full SHA-256; sweeps and clips are in `run.json` artifacts):**

| Cell | Pose | water SHA-256 | sky SHA-256 | both SHA-256 | Dims | Sweeps |
| --- | --- | --- | --- | --- | --- | --- |
| desktop-day | home | cdfed9361bafd8ab99b36c285320f70414eb0b09b1f2292e10f5157782693d9b | 25588896fdfe1571744c825ce9d9e13af1ce4e32da937b44a8bf89ecc315d9b7 | 34fcce3e289a16a76b8d51cb6ae58d7433f4a643a6e5b9e10cdebf1cfc74d81a | 1440×833 | north, away-sun, pitch85 |
| desktop-day | coast | 6bac0f8eb3a533f5ca0a99fa13a672f3c24b6db866f01752208149d1cbb2ed13 | 1d9bf1c27250a7dace8b00caca4eeedbda0672b3c5756acdd43a874c0c889ad2 | b32ad4a6869aab597deffd63bb21eccab69bdc4754d0716088c963bc1bc3dd77 | 1440×833 | north, away-sun, pitch85 |
| phone-day | home | d244d2f7efd0d02727ad34ffeb7d9a50fca3a0af894d203aa5740d15c560d789 | 03a9c58897962803917112c1f34ad0a621b490ebe415321cf377c37ed0fcebcc | 91d0f23b32599c6ed48291bc9bcbd63b4e5a5183ca4808b58a9769d3519b0513 | 780×1040 | north, away-sun, pitch85 |
| phone-day | coast | ac181ee2f54f7f2c017b7d5f8dac25b85fdd9a80a11e0189addf6f4c90567c58 | 1af7ab328b3cef3f98233b3e9a9ff14b86289b68526ab3553d1090a77523e173 | ae68778fb6dcd4e492883489254434ed4afee8106d77d609ae0b7b4e6aa87ea2 | 780×1040 | north, away-sun, pitch85 |
| desktop-night | home | 888beddc646098bc4362f626d077ad33fce91cd4519f8ed7a7a5d79763cdc14d | 20e1e68432d1236d0c95d851b796ebfcf55e65d5fbef722eadd7c6fcbe3783c8 | abe3752be5c89a914c13b1519fccd1533e08af8b98c2c8807f70c9c70302f20e | 1440×833 | north, away-sun, pitch85 |
| desktop-night | coast | ed418b91d7fe86e864b09d54ddaeb786ae29b6f7ac46409be3645f5d7c78b59e | 20a61bd8706c5aa2f487f5cbdba4563c6e5f68deaba30017dd290a1fe736fb0d | 3869e7375433824e34ac38b5cb3c87f47002d91ba5c950113a30f05ce5cbde61 | 1440×833 | north, away-sun, pitch85 |
| phone-night | home | e42a8957452fca52161056784872eabe7c6a2a4208cc41c2ffbe19408966c9ea | e446c576899ae3452d68be9669abb6c45f25cb1ebcb633e1d019638d78ce7c4d | 5b3dab341fa001ed2b325e65f0e4ec61ccbf001772858c2188affce3dae1d004 | 780×1040 | north, away-sun, pitch85 |
| phone-night | coast | a77e1edbcb0d033656ec565e36f04434e3cadad57a400293324d31a61b465659 | 91d698951b2a2c01a92dcda505e9e725a2c8e1c0c43099d346543ef7db57aab9 | db6578e1d0faace12d45c619080bb40aa5ee66842dcb15ce639dc49dbca4721a | 780×1040 | north, away-sun, pitch85 |

Default-off control frames (desktop default route; `defectPreview` is the P00 pose with `?atmosphere=on` for the void-fill check):

| Clock | Role | File | Dims | SHA-256 |
| --- | --- | --- | --- | --- |
| day | full | controls/day-home.jpg | 1440×900 | b2773e6e5669b67c4a8393db33362dd152d3ae5c7ac8301bf5375c4dc7b3047f |
| day | mapWithUi | controls/day-home-map.jpg | 1440×833 | 4472f53329c77a558477db71da253c1237087670b305ea4c16c175441dd9af5e |
| day | cleanHome | controls/day-home-clean.jpg | 1440×833 | 888746df2231e00fa475e015a277b7b79f4159c28e04b80ca73916c9e10a0b57 |
| day | clean-coast | controls/day-coast-clean.jpg | 1440×833 | 2068e9cfc25642f4b100dbd314cddea2cdd60afd96af681e422c85a9510ed397 |
| day | clean-north | controls/day-north-clean.jpg | 1440×833 | 25b7194b8fbde34a70b34d0d50f08fd6d6003bbd27cae51410048e21f3ec92fb |
| day | clean-away-sun | controls/day-away-sun-clean.jpg | 1440×833 | 6b0c06b3aee8acedb54fc830876898bcf37db181b187f14b3f0a585935ef6e3f |
| day | clean-pitch85 | controls/day-pitch85-clean.jpg | 1440×833 | 54648bf4224d3e4ef98199eece63572511907915a8c50edf48c427f63c25cc05 |
| day | defectPreview | controls/day-defect-preview.jpg | 1440×833 | a5ec03a786460df92b065650752c1cabe5fb5bb1d493af47f87c032a2e1da81e |
| night | full | controls/night-home.jpg | 1440×900 | a6473f6da4101ee1fffd5b3810cca4d1ae0c54e552c8fdd37bea52ae1b22dfdd |
| night | mapWithUi | controls/night-home-map.jpg | 1440×833 | e2ed239ca9c6f09d5ae2db37800a43127298bf7799db76babef7cb854e49ca1d |
| night | cleanHome | controls/night-home-clean.jpg | 1440×833 | ffe8d52da334e77a5b864b3c214e39a46688a3289e67f0ee0f3f7f06f7a40f6e |
| night | clean-coast | controls/night-coast-clean.jpg | 1440×833 | e8f8a8bfe747da16431fe914a75b19be1f3838bca4af9e648df52327a38599d3 |
| night | clean-north | controls/night-north-clean.jpg | 1440×833 | 85de8b185e2689d7ac8c690f3176cea6144216ddbb2fc38cd961b482eec97adc |
| night | clean-away-sun | controls/night-away-sun-clean.jpg | 1440×833 | 8061c4d0ca3eb4ad35b234f74bc3fe402026a7d1762b2fa65988ecc695b18905 |
| night | clean-pitch85 | controls/night-pitch85-clean.jpg | 1440×833 | 14cb26d006f623cbd9657fcf88e21c623fa34d3acbc2b4e343a82aeb8a54c337 |

Every frame/sweep/clip/log/control file is hash-indexed with bytes and SHA-256 in [`run.json`](run.json) (`artifacts`, 117 entries). Capture matrix present: `frames/<desktop|phone>-<day|night>/<water|sky|both>-<home|coast>.jpg`; `sweep/<capture>-<north|away-sun|pitch85>-<mode>.jpg`; `clips/sweep-<mode>/clip.json` + `frame-*.jpg`; `controls/*`; `checks/visual-metrics.json`; `logs/*`.

## 8. Limits, defects and explicit UNVERIFIED

**Explicit UNVERIFIED items (also in `run.json.unverified`):**
- UNVERIFIED — P06b runtime sea/sky sheets are not wired by P06c; preview evidence uses the procedural fallback behind the documented 06b texture interface.
- UNVERIFIED — Visual review is on SwiftShader software WebGL2 stills/clips, not hardware GPU performance or device mobile FPS; visual quality is not art sign-off.
- UNVERIFIED — Hardware/GPU frame-time and device phone budgets were not measured by P06c; SwiftShader software captures prove raster behaviour only.
- UNVERIFIED — P06b content-sheet sampling path is covered by shader/source + contract tests but not exercised with real 06b textures in the live evidence (placeholders null by scope).
- UNVERIFIED — Hardware GPU frame-time, device phone performance/FPS/resident memory and real-device touch/mobile browser budgets were not measured; all browser evidence is headed Chromium 145.0.7632.6 under Xvfb with SwiftShader software WebGL2 (desktop 1440×900 DPR1 and phone viewport 390×844 DPR2 emulation).
- UNVERIFIED — Art-direction/visual sign-off is outside P06c; evidence is technical visual acceptance on stills/clips (no seam, no black strip, no cloud-over-land, no blur added/evidence-sharpness retained, P05 void fill preserved, day/night palette separation), not an art review.
- UNVERIFIED — Real P06b runtime sheet sampling (compressed textures, mip generation, wrap at GPU) is not exercised live because `SKYSEA_ASSETS` stays `null` by P06c scope; the texture sampling branches are covered by source/contract tests and the live preview runs the procedural fallback behind the same interface. P06b hashes remain TBD by 06b.
- Note — the diagnostic sea pose (`center [-87.405, 20.195], zoom 16.2, pitch 82, bearing 175`) and the sweep poses are diagnostic camera poses, not shipped listing views; the live Muwan home route pose is captured alongside them.
- Note — `controls/day-defect-preview.jpg` is captured with `?atmosphere=on` at the P00 defect pose (the control is “default route on” only for the P05 void-fill check; the shipped default-off route is the separate `controls/day-home*`/`night-home*` captures and SSR isolation).
- Capture harness note — an earlier draft run hit a typo in the new clip helper (`ReferenceError: m is not defined` wiring `setMode`); after fixing it (and adding `--clips-only` resume support), the final evidence was produced by a clean full capture run with exit 0 (`capture.json` failures 0).
- Pre-existing dirty docs (`docs/ATLAS_IMMERSIVE_EXPERIENCE_PLAN.md`, `docs/ATLAS_LIVING_COAST_IMPLEMENTATION_PLAN.md`, `docs/art-direction/PLAN.md`) and concurrent P06/P06b/P00/P02/concept assets were not modified or staged by P06c; work remains uncommitted on `feat/first-light`.

## 9. Files changed / created and commit status

**P06c production files (modified/created, uncommitted):**
- `front/src/designs/atlas/lib/skysea.mjs`, `front/src/designs/atlas/lib/skysea.d.mts` (new: flag parsing, pure wave/cloud/glint/math helpers, CPU pixel→local matrix, 06b texture loader interface)
- `front/src/designs/atlas/lib/skysea-assets.mjs`, `front/src/designs/atlas/lib/skysea-assets.d.mts` (new: 06b contract + null runtime placeholders)
- `front/src/designs/atlas/lib/sea-layer.mjs`, `front/src/designs/atlas/lib/sea-layer.d.mts` (modified: preview `FRAG_PREVIEW` program, CPU local matrix, world sea + wrapped cloud sky, live sun/setMode/stats; legacy shader/default path preserved)
- `front/src/designs/atlas/lib/map-client.ts` (modified: `?atmosphere` flag wiring, preview palette/live sun, `__atlasMap.atmosphere`/sea API; P04/P05 behavior preserved)

**P06c tests/evidence files (new, uncommitted):**
- `scripts/test-atlas-world-skysea.mjs` (new, uncommitted); the hook in `scripts/test-atlas-world.mjs` is already present in HEAD `811e247` and was not modified by this session
- `scripts/capture-atlas-world-skysea.mjs`, `scripts/analyze-atlas-world-skysea.mjs`
- `docs/evidence/atlas-world-focus/P06c/` — `README.md`, `report.md`, `run.json`, `capture.json`, `asset-contract.md`, `checks/visual-metrics.json`, `frames/`, `sweep/`, `clips/`, `controls/`, `logs/`

**Explicitly not touched/staged:** `front/src/designs/atlas/lib/world/{mesh.ts,fixture.ts,kit-manifest.ts}`, `docs/evidence/atlas-world-focus/P06/`, P06b committed files and `front/public/atlas-world/bebe1761b8cd/` kit, P05 frozen evidence/scripts, the three pre-existing dirty docs, and the concurrent P00/P02/concept untracked files.

**Commit status:** no commit created; all changes left uncommitted on `feat/first-light` for lead review. No deploy, R2 upload, wh-dispatch, map-set rebuild, paid image call/provider switch, Three.js install/library decision, P07, 06b authoring or 06a/06d/06e work.
