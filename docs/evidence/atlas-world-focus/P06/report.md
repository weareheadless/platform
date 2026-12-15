# P06a verification — projection and geometry proof

**Scope:** P06 step **06a only** in `/home/admin/hp-atlas-living-light` (branch `feat/first-light`, HEAD `8cb82850c077bccd466bc7aeb4a1fd4a29163035`; P06a left uncommitted for lead review). Pure local-ENU CPU geometry builder and fixture/projection module, deterministic geometry checks, and diagnostic clay/albedo renders at two bearings on the real frozen seam block. **No commit, deploy, upload/R2 write, wh-dispatch, map-set rebuild, new geography generation, Three.js install/library decision, production renderer adoption, paid image generation/spend or provider switch. 06b–06e and P07 were not started.** Pre-existing dirty docs/P00/P02/P05 inputs and `docs/ATLAS_CINEMATIC_WORLD_BUILD.md` / `docs/ATLAS_WORLD_AND_DASHBOARD_PLAN.md` were left untouched. Machine-readable manifest: [`run.json`](run.json).

## 1. Checkout, isolation and boundaries

- **Branch / HEAD:** `feat/first-light` / `8cb82850c077bccd466bc7aeb4a1fd4a29163035`.
- **New production modules (not imported by any route/page):** `front/src/designs/atlas/lib/world/fixture.ts` (372 lines) and `front/src/designs/atlas/lib/world/mesh.ts` (1,821 lines). No existing application source, CSS, map asset, data pack, style, R7 reveal, R9 night, P05 `sea-layer.mjs` fix or default route was modified.
- **Test integration:** new `scripts/test-atlas-world-geometry.mjs`; `scripts/test-atlas-world.mjs` modified only to load/run the geometry suite.
- **Default-route isolation:** four dev-SSR documents (`/explore`, `/explore?city=tulum`, `/explore?city=tulum&hood=aldea+zama`, `/explore?city=tulum&hood=aldea+zama&dev=muwan`) remain **byte-identical** to the P03 baseline (`logs/default-ssr-check.log` and `logs/default-route-check.log`, 4/4 identical). A headed Chromium visit to `/explore?city=tulum&hood=aldea%20zama&dev=muwan` recorded **167 requests, 0 P06/world-builder/fixture/GLB/GLTF/WASM requests, 0 error responses, 0 page errors**, normal workspace/rail/context visible and no world-preview hooks (`checks/default-route-check.json`). Static checks confirm default-route modules do not import `lib/world/`.
- **CSS scope:** no CSS file changed (`p06_css_diff_files=0`); P04 scope audit carried unchanged (`design-focus.css` 249 top-level selectors, 0 unscoped) (`logs/css-scope-check.log`).
- **Fixture/tenant constants:** production world modules carry no `aldea/zama/muwan`, seam coordinates, tile ids, kit id or block ids; no tenant/customer data was added to production source.
- **Art sheets / paid generation:** no image generation, provider change or spend; the five P05 missing generated sheets remain **BLOCKED** (`runtimeAsset:false`, procedural placeholders only) and are recorded in `renders/render.json.blockedArtSheets`.
- **P05 preservation:** P05 frozen block/mesh/kit evidence is read-only input; P05 files were not modified. P05 sea-layer fix remains present untouched.

## 2. Fixtures and derivation

Generator: `scripts/build-fixtures.mjs` (deterministic; two independent runs produced identical files/index hash `8e2df901c9f6ae46bcad6d5e2041dda6122324d0637e3558bd72a9abd1de12d6`; see `logs/build-fixtures-repro.log`). Index: [`geometry/fixture-index.json`](geometry/fixture-index.json), schema `atlas-world-focus/P06/geometry-fixture-index/1`. Seven P05 frozen files are hashed in `contentHashes` and re-verified by the suite.

| Fixture id | Provenance | Features | SHA-256 (file) | Purpose / expected behavior |
| --- | --- | ---: | --- | --- |
| `seam-block-real` | Real (derived from P05 mesh-sample wall shells; tile convention z15 extent 4096 y-down) | 3 | `46df8e8cc9e9eb37836a698449a24aa13db65ec0c607fc473dd0c3826dde0a58` | Real seam block `15/8422/14506#349/#350` + `15/8423/14506#356`; builds whole footprints with P05-matching areas/heights and 0 gaps |
| `courtyard` | Synthetic (P05 synthetic courtyard fixture, flat lon/lat rings) | 1 shell + 1 hole | `c075fe8f243d50f5a5ff2f700e667b32b67c78936b9d63011cdadc66ba2fe647` | Hole/shell containment, 336 m² area, inward hole wall normals, triangulation with hole |
| `multipart` | Real (P05 3-part MultiPolygon record) | 1 feature, 3 shells + 1 hole | `e6581739193cb73fbc735a6e4e6ce436a1f6a21ace8646b25fd45c9c43135317` | 3 shells + 1 hole preserved; 2438.824 m² vs P05 2438.822 m² |
| `edge-fragments` | Real (P05 tile-edge clipped fragment pair) | 2 deferred | `a8772fbdd9b633301d788c9eefca45f38c887a1154e7ff374306f077d34c9b8e` | Per-tile clipped fragments deferred with `clipped-fragment-unreliable`, no geometry across seam |
| `gable` | Synthetic (14×8 m, eave 7.5 m, ridge 10.5 m at 20°) | 1 | `a80cde3a5cb313129f0b7ae811dc2cffc7ecf1c0524d397884402b92d01e05e9` | Gable roof geometry, upward varying normals, 20° ridge direction, gable-end infill, no props |
| `two-shells` | Synthetic (8×9 m + 7×7 m disjoint shells) | 1 feature, 2 shells | `5c96f86f4b36995a9cbe57caaa06689e1bc3fcc1ad57baf87c05bbe90e18c871` | Two disjoint shells preserved under one building, 121 m² |
| `narrow-wing` | Synthetic (16×1.2 m reversed ring) | 1 | `9f2463364497980b54440e7f3ff11ee9981a71083dbfbb650599c03b3a92a4aa` | Reversed-ring normalization and narrow triangulation, 19.2 m² |
| `unknown-height` | Synthetic-derived from real seam footprint `15/8422/14506#350` with height removed | 1 deferred | `adf242bc6604a49fd8bc00db688d5667d9aebaae9ddb1f04e5b9122b77ba9cb9` | Unknown height stays unknown: no walls/caps, no invented storeys, gap `unknown-height` |

`seam-block-real` uses recorded tile-axis decoding (extent 4096, y-down) and flat lon/lat rings; `edge-fragments` is auto-detected as clipped geometry. `courtyard`, `gable`, `two-shells`, `narrow-wing` and `unknown-height` are explicitly labelled synthetic/synthetic-derived; synthetic fixtures are test/diagnostic inputs only.

## 3. P06a geometry proof

Implemented in `front/src/designs/atlas/lib/world/fixture.ts` and `front/src/designs/atlas/lib/world/mesh.ts`; tested by `scripts/test-atlas-world-geometry.mjs` inside `node scripts/test-atlas-world.mjs`.

### Fixture boundary / projection

- Validates schema, kit version, content hashes, stable canonical ids, bounds, finite numbers, tile extent/axis and roof metadata (ridge above eave); builder throws typed `invalid-fixture` on invalid metadata.
- Local equirectangular ENU projection about the fixture origin (metres), preserving P05 survey base; tile y-down decode maps NW/NE/SW corners correctly and encode/decode round-trips; optional `yDown:false` north-increasing convention also tested.
- Supports lon/lat polygons, flat lon/lat rings with containment hole association, GeoJSON-like polygon arrays, and tile-coordinate rings.

### Shells, holes, fragments and determinism

- Ring cleaning/validation rejects degenerate/self-intersecting rings with typed gaps while valid features still build; non-contained holes are rejected with `hole-not-contained` and the shell preserved.
- Shell/hole containment, orientation normalization (reversed exterior + holes produce identical geometry), multipart grouping and two-shell preservation.
- Clipped-fragment policy: unmatched real edge-fragment pair deferred with 2 gaps and zero geometry; an authorized whole feature replaces a clipped fragment (`clipped-fragment-replaced-by-whole`); a stable neighbouring pair with matching seam reconstructs as one built shell with **no wall along the internal seam**; mismatching pairs defer with gaps and no geometry.
- Canonical sorting and dedupe by `canonicalId + part`: draw-order/ring-order shuffles produce the **same typed-array geometry digest**; duplicate feature+parts dedupe; different `part` values remain separate features.
- Deterministic seeded families (`plaster`, `concrete`, `quiet`) and feature seeds depend on `kitVersion + canonicalId + part`, not draw order, zoom, locale or selection.

### Triangulation, roofs, openings, parapets, props and materials

- Ear-clipping triangulation with holes area-checked; gable roofs with ridge direction/upward normals/gable infill; projected roof areas = footprints within tolerance.
- Parapets (concrete family): inward offset, recessed deck and inner vertical parapet faces; material-only walls when floor count is absent or ambiguous, no invented storeys.
- Reliable floor counts produce recessed openings: wall face cut into opaque strips (area balance perimeter × height − opening area), no wall face over any opening, recessed back plane at inset 0.15–0.45 m matching each opening area, jambs/sill/lintel connecting front rim to back plane, intact piers/corners ≥0.35 m, whole bays per edge/floor, opening params inside starting art bounds.
- Terraces / thin slab-edge bands for concrete family (deeper than normal openings, slab-edge + interior-shadow faces); plaster family deep reveals ≥0.35 m without slab bands/terrace; quiet family material-only, no recess/slab/props/parapet.
- Sparse roof props (`vent`/`tank`/`shade` only; no pools/amenities): placement rejects setback/edge/hole/neighbour/neighbouring-prop/gable-ridge conflicts; sparse deterministic selection (`<=2/roof`, some roofs quiet); stride-16 `Float32Array` instance transforms + `Uint32Array` seeds matching metadata; instanced prop geometry validates.
- Output is indexed typed arrays (`Float32Array` positions/normals/uv, `Uint32Array` indices), finite unit normals, valid winding, contiguous material-major indexed groups/batches, no coincident shells, within footprint hull, outward wall normals, upward cap normals, vertical parapet faces. `validateBlockMesh` passes across built fixtures; payload digests are deterministic across reloads and change when geometry changes.
- Neutral levels: `NEUTRAL_ROOF_RAMP` has 24 distinct grayscale levels, L* 68.0–96.0, |a*|,|b*| < 3; `MATERIAL_ALBEDO` roof/slab/parapet/prop materials neutral; tan wall ramp intact (b* positive). `triangleNormal` and `surfaceTangentBasis` verified against P05 sloped patch (normal match, handedness sign +1, rotating light response flips).

### Key observed geometry results

| Fixture | Observed |
| --- | --- |
| `seam-block-real` | 3 real whole footprints built, 0 gaps; areas **124.0958 / 116.1011 / 145.5846 m²** and heights match P05; local ENU bounds match P05; 96 mesh triangles + 1 prop instance; 8 material groups; prop transform validates |
| `courtyard` | 1 shell + 1 hole built; footprint/cap/triangulated area **336 m²**; hole wall normals point into hole; bounds match P05 |
| `multipart` | 3 shells + 1 hole in one feature; footprint/triangulated/roof area **2438.824 m²** vs P05 2438.822 m²; bounds match P05 |
| `edge-fragments` | Both features deferred (`clipped-fragment-unreliable`), 2 gaps, 0 vertices/triangles/groups |
| `gable` | Projected roof area **112 m²**, max z **10.5 m**; upward normals vary across ridge; 20° ridge direction preserved; gable infill wall closes above eave; 0 props |
| `two-shells` | 2 disjoint shells preserved under one feature; **121 m²** |
| `narrow-wing` | Reversed input ring normalized; **19.2 m²**; finite built geometry |
| `unknown-height` | Deferred (`unknown-height`), `heightM=null`, no triangles/groups/instances, no invented storeys |

Existing P05 suite checks continue to pass: final `node scripts/test-atlas-world.mjs` reports **636 checks, 636 passed, 0 failed** (`logs/test-atlas-world.log`). The two `unverified` notes are inherited P05 measurement limits: phone budgets not measured here; GPU resident texture bytes measured as decoded RGBA8 estimate, not driver VRAM (not P06a render/geometry defects).

## 4. Diagnostic clay/albedo renders

Harness: `scripts/render-geometry.mjs` (dev-only local HTTP preview page; no production route modified). It bundles the **actual** `mesh.ts`/`fixture.ts` with esbuild for the browser and compares browser builder typed-array SHA-256 digests to the same builder imported directly in Node. Browser builder digests equal Node digests (`browserEqualsNode:true`): seam block `a7d7ec2d7d872800c51d493d7ace43e1eb4bf2ed4bac0eca6cbbcedc7a951799`, synthetic recess fixture `71622350228f5d937dfd8c7c0e64a1250068dab55a5ad0b5da5755d2b2745180`. Renderer: raw WebGL2 + small procedural clay/albedo/material-ID/feature-ID shaders, **no Three.js, no textures, no mock imagery**. Browser: headed Chromium **145.0.7632.6** under Xvfb + SwiftShader software WebGL2, one browser at a time, 1120×700 DPR1.

Manifest: [`renders/render.json`](renders/render.json) (`schema: atlas-world-focus/P06/render/1`), final run failures `[]`; log: `logs/render.log`.

| Frame id | Scene / camera | Mode | File | Dimensions | Bytes | SHA-256 |
| --- | --- | --- | --- | --- | ---: | --- |
| `seam-clay-bearingA` | Real seam block, bearing A (az 225°, el 28°, dist 128 m, FOV 36°) | clay | `renders/seam-clay-bearingA.jpg` | 1120×700 | 18593 | `a2f2f23fdf5290f7eb3a5cf48807b1cbc80e6577bf6cbacc92b8c0effaacbc88` |
| `seam-clay-bearingB` | Real seam block, bearing B (az 330°, el 26°, dist 128 m, FOV 36°) | clay | `renders/seam-clay-bearingB.jpg` | 1120×700 | 17703 | `4cac560083ca0cbf8f85c56fed20334a43442645669ca5496e775d75abd10a94` |
| `seam-albedo-bearingA` | Real seam block, bearing A | unlit albedo | `renders/seam-albedo-bearingA.jpg` | 1120×700 | 10785 | `bf07f5d3ebeec8ccbf2a3148091b2a964fe15ccac53fb1596d70670dc179ae45` |
| `seam-id-bearingA` | Real seam block, bearing A | feature-ID diagnostic | `renders/seam-id-bearingA.jpg` | 1120×700 | 16046 | `8ebb33818e3bd5285f54d82ced0ee7dd581ade7299b48602f039cb650548af29` |
| `recess-synthetic-clay-bearingA` | **SYNTHETIC** gable/recess diagnostic (labelled synthetic, not seam block), bearing A | clay | `renders/recess-synthetic-clay-bearingA.jpg` | 1120×700 | 24683 | `9cfa013a813e5273fca25356b310062acb585bc5de409245982c6da67ebfdf4e` |
| `recess-synthetic-albedo-bearingA` | **SYNTHETIC** gable/recess diagnostic, bearing A | unlit albedo | `renders/recess-synthetic-albedo-bearingA.jpg` | 1120×700 | 25702 | `7e7b8a2f57ba2594f00231e70704154f044a64e2a5c1a169e0313196acdd81a2` |

### Render checks (measured from actual pixels)

- **Two bearings / real block:** seam block has 3 built buildings near E75–165, N92–176; camera poses and both clay bearings rendered. At both bearings all 3 buildings are visible (`visiblePixels > 500`) and at least 1 shows genuine depth occlusion (`occludedPixels > 100`): bearing A feature `#350` visible 25,247 / isolated 38,261 / occluded 13,014 px; bearing B feature `#349` visible 8,249 / isolated 17,130 / occluded 8,881 px.
- **Albedo neutral roof check:** unlit albedo frame under roof-material mask: 25,906 px, mean RGB `[213,213,213]`, mean Lab `[85.14, 0, 0]`, L* min/max **82.76–86.34**, max |a*|/|b*| **0/0**, 3 distinct rounded levels (one per building, all neutral). Status **PASS**. The 24-level neutral ramp itself is validated in the geometry suite.
- **Wall tan check:** unlit albedo wall mask: 53,954 px, mean RGB `[224,200,163]`, mean Lab `[81.81, 2.61, 21.54]` (b* positive > 3). Status **PASS tan**.
- **Lit roof clusters measured separately:** lit clay frame roof clusters analyzed separately from albedo neutral check (status `litRoofClustersSeparate:true`), 3 clusters for seam bearing A (largest 14,264 px mean Lab `[81.82,0.32,2.36]`; 9,850 px `[79.29,0.32,2.37]`; 1,792 px `[83.53,-0.03,2.22]`); lit frame is not mixed into the neutral albedo check.
- **Synthetic recess diagnostic:** labelled synthetic `gable` fixture rendered (24 recessed openings, 594 triangles, 4 material groups; material pixel counts include wall 68,196, slab-edge 1,704, interior-shadow 19,878, roof-cap 25,095), proving recess/interior/slab shading is visible in a diagnostic frame. It is explicitly labelled `SYNTHETIC diagnostic`, not the real seam block.
- **Missing sheets BLOCKED:** `blockedArtSheets` records all five P05 missing sheets (`sea-water-planes`, `sky-cloud-density`, `facade-modular`, `roofscape-modular`, `canopy-cutout`) with state `BLOCKED_MISSING_GENERATED_SHEET`, generation status `BLOCKED`, `runtimeAsset:false`.
- **Honest render status declaration:** manifest status is `CLAY / UNTEXTURED procedural diagnostic render (P06a geometry proof only)` with explicit limitations (untextured procedural clay/albedo; no generated sheets, no material production/06b, no lighting/AO pass, no sea/sky/vegetation/LOD, no Three.js; synthetic recess labelled separately; SwiftShader pixels are capture evidence only, not hardware performance or beauty sign-off).

**Harness note:** during development, headed SwiftShader/WebGL2 intermittently returned an all-blank first canvas context (software compositor artifact); the harness treats blank frames/entropy or missing coverage as failures and exits nonzero. The recorded final run (`logs/render.log`, manifest failures `[]`, hashes above) produced all six non-blank frames with GL error 0. The render harness has no production adoption.

## 5. Acceptance matrix and commands

| Area | Expected | Observed | Evidence | Status |
| --- | --- | --- | --- | --- |
| Pure-CPU modules & boundary | No DOM/GL/fetch/timers/Three.js; no fixture/tenant constants; default route not importing world modules | `mesh.ts`/`fixture.ts` pure CPU; forbidden pattern scans pass; package.json has no Three.js; default route modules/text pass isolation checks | `scripts/test-atlas-world.mjs`, `front/src/designs/atlas/lib/world/*.ts` | PASS |
| Fixtures/projection | 8 deterministically derived fixtures (real + labelled synthetic); validation rejects bad kit/hash/tile/id/bounds/gable/finite; tile y-down and ENU projection correct | 8 fixtures written with index hash `8e2df901…de12d6`; reproduction deterministic; validation/roundtrip/decode checks pass | `geometry/fixture-index.json`, `geometry/fixtures/`, `logs/build-fixtures-repro.log` | PASS |
| Geometry builder | Shells/holes/multipart/fragments/dedupe/determinism/triangulation/gable/parapet/openings/terraces/props/materials/normals/winding/batches/validate/unknown height | All geometry checks pass; seam/real P05 areas+bounds match; courtyard 336 m²; multipart 2438.824 m²; gable 112 m² max z 10.5; two-shells 121 m²; narrow wing 19.2 m²; edge/unknown deferred with gaps; digest stable/shuffle-invariant | `scripts/test-atlas-world-geometry.mjs`, `logs/test-atlas-world.log` | PASS |
| Render evidence | Real seam block clay at two bearings; albedo-only + ID diagnostic; labelled synthetic recess; actual builder in browser equals Node; neutral roof/tan wall/lit separate; two visible buildings + occlusion at both bearings; blocked sheets recorded; honest clay/untextured labels | 6 frames 1120×700 with hashes above; browser=Node digests; albedo roof PASS L* 82.76–86.34 |a*|/|b*|=0; wall tan b*=21.54; lit clusters separate; 3 visible + 1 occluded at both bearings; 5 BLOCKED sheets | `renders/render.json`, `renders/*.jpg`, `logs/render.log` | PASS |
| Test suite | Deterministic validation; exit nonzero on failed required checks | `node scripts/test-atlas-world.mjs` exit 0; **636 checks, 636 passed, 0 failed**; 2 inherited P05 measurement unverified notes | `logs/test-atlas-world.log` | PASS |
| P04 suites | All 8 existing pure suites pass | 8/8 exit 0 (focus-motion, focus-view, arrival, discovery-state, discovery-view, focus, journey, workspace-state) | `logs/suites-p04.log` | PASS |
| Normal front build | `npm --prefix front run build` succeeds | exit 0; Astro/Cloudflare build complete in 3.49 s | `logs/front-build.log` | PASS |
| Default-route isolation | 4 default dev-SSR routes byte-identical to P03; browser default route no new world/P06/client assets or error responses | 4/4 IDENTICAL; headed browser 167 requests, 0 forbidden world/P06, 0 error responses, 0 page errors, workspace visible, no world preview hooks | `logs/default-ssr-check.log`, `logs/default-route-check.log`, `checks/default-route-check.json` | PASS |
| CSS scope / whitespace / P00 refs | No CSS changed; scope audit baseline unchanged; `git diff --check` clean; P00 refs checksum OK | CSS diff files 0; P04 baseline 249/0 unscoped; git diff --check exit 0; P00 refs 2/2 OK | `logs/css-scope-check.log`, `logs/git-diff-check.log`, `logs/p00-refs-check.log` | PASS |
| Scope gates | No 06b–06e/P07; no Three.js/renderer decision; no paid generation/spend; no deploy/upload/R2/wh-dispatch/map-set rebuild/new geography; no commit | Only P06a modules/tests/evidence added (plus P06 test-suite hook); no external calls or writes; work left uncommitted | `run.json`, `git status` | PASS |

### Commands and exits

| Step | Exact command | Exit | Result |
| --- | --- | ---: | --- |
| P06a test suite | `node scripts/test-atlas-world.mjs` | 0 | 636 checks, 636 passed, 0 failed (`logs/test-atlas-world.log`) |
| Geometry fixtures (×2) | `node docs/evidence/atlas-world-focus/P06/scripts/build-fixtures.mjs` | 0 each | deterministic index hash `8e2df901…de12d6` (`logs/build-fixtures-repro.log`) |
| Diagnostic render | `xvfb-run -a node docs/evidence/atlas-world-focus/P06/scripts/render-geometry.mjs` | 0 | 6 frames, 1120×700, manifest failures `[]` (`logs/render.log`, `renders/render.json`) |
| P04 suites | `for t in test-atlas-focus-motion test-atlas-focus-view test-atlas-arrival test-atlas-discovery-state test-atlas-discovery-view test-atlas-focus test-atlas-journey test-atlas-workspace-state; do node scripts/$t.mjs; done` | 0 each | all pass (`logs/suites-p04.log`) |
| Normal front build | `npm --prefix front run build` | 0 | built (`logs/front-build.log`) |
| Default SSR check | `curl` four default dev routes against P03 baseline hashes | 0 | 4/4 IDENTICAL (`logs/default-ssr-check.log`) |
| Default route browser check | `xvfb-run -a node docs/evidence/atlas-world-focus/P06/scripts/check-default-route.mjs` | 0 | pass true, 0 forbidden/error requests (`logs/default-route-check.log`, `checks/default-route-check.json`) |
| CSS scope | `git diff --name-only -- '*.css'` + carried P04 audit | 0 | 0 CSS files changed; 249 top-level/0 unscoped (`logs/css-scope-check.log`) |
| P00 refs checksum | `sha256sum -c docs/evidence/atlas-world-focus/P00/refs-sha256.txt` | 0 | both OK (`logs/p00-refs-check.log`) |
| Whitespace | `git diff --check` | 0 | clean (`logs/git-diff-check.log`) |

## 6. Limits, BLOCKED and UNVERIFIED

- **BLOCKED (unchanged P05 art gate):** five generated art sheets (`sea-water-planes`, `sky-cloud-density`, `facade-modular`, `roofscape-modular`, `canopy-cutout`) remain missing/BLOCKED; no generated sheet was used, produced or wired. Procedural clay/neutral albedo only. Art sheet production/material integration belongs to **06b**, which was not started.
- **Synthetic vs real:** the real seam block has material-only walls because P05 supplies no floor counts (`openings=0`); recessed opening, terrace/slab-edge, gable and narrow-wing proofs use explicitly labelled synthetic fixtures/tests and the synthetic recess diagnostic frame. The synthetic frame is not presented as the real seam block.
- **Diagnostic visual status:** clay/albedo renders are geometry proof only — **not** beauty, material-production, lighting/AO, sea/sky, vegetation, LOD or production renderer sign-off. No Three.js or library decision was made. Software SwiftShader pixels are capture evidence only and not hardware performance.
- **UNVERIFIED:** phone budgets (≤512 KiB first visible / ≤24 MiB resident) and GPU driver VRAM (decoded RGBA8+mip estimate only) remain UNVERIFIED (inherited P05 measure notes; not measured in P06a). No real-hardware performance/FPS capture was performed. Unknown-height geometry intentionally deferred, not placed on a map; no map-set rebuild/new geography.
- **No commit:** all P06a work remains uncommitted on `feat/first-light` for lead review.

## 7. Files changed / created

- **New:** `front/src/designs/atlas/lib/world/fixture.ts`, `front/src/designs/atlas/lib/world/mesh.ts`, `scripts/test-atlas-world-geometry.mjs`, `docs/evidence/atlas-world-focus/P06/**` (README, report, run.json, geometry fixtures/index, renders/render.json + 6 JPEGs, checks/default-route-check.json, logs/*, scripts/build-fixtures.mjs, scripts/render-geometry.mjs, scripts/check-default-route.mjs).
- **Modified:** `scripts/test-atlas-world.mjs` (loads/runs the geometry suite; summary check count now 636).
- **Untouched pre-existing dirty/untracked inputs:** `docs/ATLAS_IMMERSIVE_EXPERIENCE_PLAN.md`, `docs/ATLAS_LIVING_COAST_IMPLEMENTATION_PLAN.md`, `docs/art-direction/PLAN.md`, `docs/ATLAS_CINEMATIC_WORLD_BUILD.md`, `docs/ATLAS_WORLD_AND_DASHBOARD_PLAN.md`, `docs/art-direction/concepts/atlas-focus-unfolded.png`, `docs/evidence/atlas-world-focus/P00/`, `docs/evidence/atlas-world-focus/P02/`, `docs/evidence/atlas-world-focus/P05/sheets-raw/`, and all P05 evidence.
