# P05 implementation-ready task list and acceptance checks

**Prep status:** no P05 task has been executed. P05 starts only after P04 / Stop B is complete (see [`../../P04`](../../) — currently absent; plan status says P04 interrupted/uncommitted). Do not rely on current P04 dirty files. No P05 application source, test or asset changes are authorised by this prep note.

## 0. Entry preconditions (verify before 05a)

- **Stop B recorded** for an exact reviewed P04 build/commit; P03 commit `80943a4` alone is not Stop B. Record owner verdict in `docs/evidence/atlas-world-focus/P04/decision.md` (path per plan) before P05a.
- Reviewed checkout/build hashes recorded; `node scripts/test-atlas-focus-motion.mjs` and completed P04 suite pass on that build; default route still unchanged.
- `sha256sum -c docs/evidence/atlas-world-focus/P00/refs-sha256.txt` exits 0 (both refs OK).
- **Do not use** current dirty P04 files as the fixture baseline: `M front/src/designs/atlas/components/FocusScale.astro`, `Region.astro`, `Workspace.astro`, `design-focus.css`, `lib/journey.ts`, `lib/map-client.ts`, `lib/region.ts`, `lib/workspace.ts`; `?? front/src/designs/atlas/components/FocusBoot.astro`, `lib/focus-layout.ts`, `lib/focus-motion.ts`, `lib/focus-view.ts`, `scripts/test-atlas-focus-motion.mjs`; plus pre-existing dirty docs (`M docs/ATLAS_IMMERSIVE_EXPERIENCE_PLAN.md`, `M docs/ATLAS_LIVING_COAST_IMPLEMENTATION_PLAN.md`, `M docs/art-direction/PLAN.md`). Leave them untouched; read the reviewed commit after Stop B.
- No library decision, Three.js install, spend, upload, deploy or paid generation in P05.

## 1. Proposed new P05 evidence/schema files (all outside `prep/`)

All real P05 evidence goes under `docs/evidence/atlas-world-focus/P05/`; **refuse output outside the requested evidence directory**. Keep heavy raw frames/traces outside git if large with stable checksum/retrieval path.

| Proposed path | Task | Purpose |
| --- | --- | --- |
| `P05/fixture.schema.json` | 05a | JSON schema/validator contract for the route fixture |
| `P05/fixture.json` | 05a | Live-journey fixture: IDs, order, known-area framing, build/data hashes, layers, clock, locale, units, switches, viewport/DPR, cache, device, animation seed, timestamped poses/events |
| `P05/route/` + `P05/clips/` + `P05/frames/` | 05a | Named frames, matched crops, diagnostic clips (1440×900 DPR1 and 390×844 DPR2; 12:30 and 21:00 America/Cancun 2026-12-12) |
| `P05/controls/{control,materials}/` + `P05/controls/README.md` | 05b | Paired shipped vs `?materials=on` with `focus=unfolded`, asset-loaded proof, P00 defect comparison/fix refresh, Muwan range check, shake tracking |
| `P05/block/block.json` + `P05/block/README.md` + `P05/block/mesh-sample.*` | 05c | Frozen contiguous block: origin/bounds, tile z/x/y, IDs, schema/units/clipping/ownership/licence, hashes, courtyard/multipart fixture, smallest viable mesh sample and reproduction commands |
| `P05/kit/kit-manifest.json` + `P05/kit/contact-sheet.*` + `P05/kit/views/` + `P05/kit/cost-ledger.json` | 05d | Inventory/contact sheet raw/tiled/oblique/mip-reduced, proposed crops, rights, transfer, decoded memory, price per missing sheet, frozen kit version + shared mesh fixture |
| `P05/decision.md` + `P05/run.json` | 05 | Approval ledger / manifest and machine-readable evidence index; no approval inferred from tests/silence |

Proposed harness names per plan §6/§15.2 (not yet present): `scripts/capture-atlas-world.mjs`, `scripts/test-atlas-world.mjs`, `scripts/measure-atlas-world.mjs`. P05a may extend the P04 recorder per §15.2; existing scripts remain read-only inputs until a later implementation task explicitly edits/creates them. Do not create production constants from fixture names/coordinates.

## 2. 05a — Capture the route

**Inputs:** reviewed P04 recorder / `scripts/test-atlas-focus-motion.mjs` on the reviewed commit; P03 capture convention `docs/evidence/atlas-world-focus/P03/scripts/capture-focus.mjs`; P02 `scripts/build-snapshot.mjs`; P00 `scripts/phone-route-capture.mjs`, `layer-order-probe.mjs`, `defect-probe.mjs`; `docs/ATLAS_CINEMATIC_WORLD_BUILD.md` §2.

**Work:**
1. Extend the P04 recorder; accept `--base`, `--out`, `--variant`, `--fixture`; refuse output outside `P05/`; exit nonzero on failed required check; report unavailable capabilities as `UNVERIFIED`.
2. Save `P05/fixture.json` from a **live journey** (not synthetic poses): start at region → enter Tulum → approach Aldea Zama → select Muwan → next eligible home in existing journey order → reverse to first → out to coast. Verify both records against the current snapshot; record IDs and known-area framing, never infer a rooftop. If a listing/view is unavailable, document substitution with same coverage.
3. Capture separately at **1440×900 DPR1** and **390×844 DPR2** at **12:30** and **21:00 America/Cancun, 2026-12-12**. Keep normal opening intact.
4. Diagnostic clips: slow turn **≥30°** at close range; north crossing; P00 **z17 / pitch 85 / bearing 100.68** defect; reported low-zoom shake interval. Label diagnostic block/shot separately from listing views.
5. Save named frames: **coast, city, canopy handover, near façade, side bearing, second area, return**. Record actual world anchors and screen crops for **roof edge, recessed bay, crown, shore point, sun path**. Use a diagnostic block in the same neighbourhood only if listing view cannot expose detail; label it separately.
6. Save both **input events and resulting poses**; timestamped live centre, zoom, unwrapped bearing, pitch, padding, camera lift where used, selected scope, revision, visible dashboard rectangles, projected beacon bounds. Save build/data hashes, layer order, clock, locale, units, active switches, viewport, DPR, cache state, device, animation seed. Replay poses for image comparisons only; use real inputs for timing/interruption.

**Acceptance checks for 05a:**
- Fixture validates against `fixture.schema.json`; both homes selected in existing order and verified against current snapshot; no inferred rooftop or invented location; no fixture name/coordinate constant added to production code.
- All metadata fields listed in §2 05a present; both viewports and both clock times captured separately; locale/units/switch/cache/device recorded.
- Named frames and required anchor crops exist; diagnostic clips labelled separately; normal opening intact; timestamps and both events+poses recorded; replay-vs-input distinction honoured.
- Output containment respected; failures exit nonzero; missing capabilities reported `UNVERIFIED`.

## 3. 05b — Establish controls

**Inputs:** P00 `report.md`, `defects/defect-probe.json`, `layer-order/layer-order.json`, `refs-sha256.txt`, `control/`; `scripts/compare-art-reference.mjs/.py`; `front/src/designs/atlas/lib/clock.mjs`, `sea-layer.mjs`, `map-client.ts`, `materials-manifest.ts`, `material-kit.mjs` (read-only).

**Work:**
1. Record shipped appearance and `?materials=on` separately, both with `focus=unfolded`, same reviewed build/pose/clock/viewport; confirm assets actually loaded via network responses + material diagnostics, not just switch value.
2. Compare P00 defects to this build. **Reproduce and fix the black horizon independently before art tuning**, then refresh both controls with the same fix.
3. Check source of Muwan “From” vs single-ask/range discrepancy; retain audited single ask unless source data changes. P00/P02/P03 currently show single `price_from=price_to=2,887,500 MXN`, `isFrom=false`.
4. Shake: track fixed ground points against projected positions through zoom; distinguish camera drift from tile swaps; report unresolved defects. Never conceal defects in a new shader.
5. Save controls under `P05/controls/` with paired frames and evidence; retain P00/P02/P03 as baseline history.

**Acceptance checks for 05b:**
- Two separate control runs recorded with asset-loaded proof (URLs/status/bytes/diagnostics) and matched build/clock/viewport; `focus=unfolded` explicit.
- P00 black-horizon pose reproduced and fixed independently; both controls refreshed with same fix; artifact before/after and pose recorded.
- Muwan discrepancy checked at source; audited single ask retained unless data changed; evidence path recorded.
- Fixed-ground-point shake analysis reports drift vs tile-swap results; unresolved items listed; no shader masking of defects.

## 4. 05c — Freeze one real block

**Read-only inputs to inspect and record:**
- `front/src/designs/atlas/lib/map-client.ts` — `styleFor`, material overlays, `seaLayer` insertion before `buildings-flat`, walls/caps/roofs layers, `ROOF_STOPS/ROOF_HEX`, `WALL_STOPS/WALL_HEX`, light; note P04 dirty changes present on entry—re-inspect reviewed commit after Stop B.
- `front/src/designs/atlas/lib/trees-layer.mjs`, `clock.mjs`, `materials-manifest.ts`, `reveal.ts`, `roofmesh-layer.mjs`, `material-kit.mjs`.
- `docs/BUILDING_FOOTPRINTS.md`, `docs/CANOPY_TREES.md`, `docs/ROOF_PALETTE.md`, `front/src/designs/atlas/map-assets.json`.
- `/home/admin/costa-atlas-spikes/roofmesh/{FORMAT.md,REPORT.md,VALIDATION.md,out/manifest.json,out/roofmesh.bin,build_roofmesh.py}`; `/home/admin/costa-atlas-spikes/heights/out6/heights.pmtiles`; `/home/admin/costa-atlas-spikes/roofs/{README.md,roofs.pmtiles}`; `/home/admin/costa-atlas-spikes/trees/{REPORT.md,trees.bin}`; `/home/admin/costa-atlas-spikes/landcover/out/landcover.pmtiles`.

**Known facts to re-verify and record at freeze time:**
- `heights.pmtiles` layer `buildings`, zooms 12–15 stored, feature `id` is 0; properties `height`, `source`, `tone`, `roof` 0–255, `wall` 0–255 (centroid hash; `roof=255` terracotta tail ~0.4%). MVT tile-edge clipping creates fragments; merged centroid hash gives consistent values across fragments/zooms; tiles simplified by zoom. Height units/quantisation (cm/0.1 m) recorded from source; current active set in `map-assets.json` is `857163f0c0d1` (`heights.pmtiles` sha256 `7f686497dd8f1fafa1e7324c86c6a8efebdf895de53112dff2dc39558acf595c`, 15,467,150 B).
- `roofs.pmtiles` layers `roof-rim`, `roof-step`, `roof-ridge`, `roof-gear`, `openings`, z15 overzoomed; properties `kind`, `roof`, `wall`, `h` cm, `b`/`t` cm relative to wall top; style gates at z15/15.5/16.2.
- `roofmesh.bin` RMSH v2 container: 32-byte header, 48-byte index, zlib per tile, 9-byte records, 5-byte tile-local u16 vertices, LOD z13–14 coarse / z15 full; eave = style `volumeHeight(zoom)` × `max(height,3)` + 0.25 m cap, `dz` ridge rise; gable ends last `wallIndexCount` indices use wall ramp. Spike manifest: 389,589 buildings, 2,296 tiles, 13,069,166 B, sha256 `f2498d2307fae4bf65c924cf7ec773b8e458af4b63c31e8a4ebd6306bd002f83` (matches active map-assets.json roofmesh.bin).
- `trees.bin`: z14 tile-local extent 8192 (~0.2986 m/unit), 8-byte records `<HHBBBB x,y,h_dm,r_dm,seed,pad>`, sorted by height descending for prefix cuts; 8,412,279 records incl. fill; index `{o,n,max_h}`; licence WRI/Meta CHM CC BY 4.0, Maxar credit.
- Geometry source licences: OpenStreetMap ODbL; Overture `2026-11-18.0` CDLA-Permissive-2.0 (content per-source OSM/MS ODbL, Google CC BY 4.0/ODbL); Google Open Buildings 2.5D CC BY 4.0; GHSL CC BY 4.0; exclude CC BY-NC GlobalBuildingAtlas; ESA WorldCover CC BY 4.0 for landcover/canopy-mat. No scraped imagery or generated scenery as geometry.
- Existing roof/wall ownership: style draws wall prism/bevel/cap and roof detail; `roofmesh` additive pitched planes above cap; material overlays `atlas-mat-walls` above `buildings-wall`/before `buildings-bevel`, `atlas-mat-roofs` below `roof-rim`; `atlas-sea` before `buildings-flat`; `atlas-trees` before `buildings-flat`; `atlas-shadows` before `buildings-wall`; `roofmesh` before `places`; beacon/miniature near `places`. Record actual layer order at capture, including merged road twins.

**Work:** select one contiguous block with **≥3 distinct usable footprints, mature canopy and a tile edge**. Include a courtyard or multipart test fixture even if absent from the block. Use existing authorised geometry only; no map-set rebuild. Record hashes and local reproduction commands. Keep smallest viable mesh sample for both paths.

**Acceptance checks for 05c:**
- `block.json` records origin/bounds, tile z/x/y, selected feature IDs/parts, source hashes (heights/roofs/roofmesh/trees/landcover), source licences/attribution, tile schema, units, IDs, clipping handling, existing roof/wall ownership, canopy data, tile edge, and local reproduction commands.
- Block contiguous and includes ≥3 distinct usable footprints, mature canopy, tile edge; courtyard or multipart fixture exists (selected or explicit synthetic fixture) with provenance.
- No map-set rebuild; no generated/scraped geometry; no listing rooftop claim; unknown height gets no invented storeys.
- Mesh fixture validates finite values, winding/normals, index bounds, groups and stable hashes; uses local metres/one origin per mesh; smallest viable sample recorded for shared A/B use.
- Local reproduction commands and hashes verified against current mirror/spike; capture-time drift from this prep noted.

## 5. 05d — Prepare the kit

**Inputs:** P05 prep [`asset-inventory.md`](asset-inventory.md), [`art-kit-manifest.proposed.json`](art-kit-manifest.proposed.json), [`art-kit-proposal.md`](art-kit-proposal.md); `front/scripts/atlas-materials/build_kit.py`; `tools/canopy-material/`; `docs/evidence/ai-map/materials/**`; references/controls. Existing builder is read-only in P05 prep.

**Work:**
1. Inventory existing sheets against §14 (start from prep inventory; re-verify hashes/dims/bytes and rights at freeze time).
2. Produce contact sheet of **raw, tiled, oblique and mip-reduced** views with proposed crops, dimensions, rights, transfer bytes, decoded memory and **price per missing sheet**. Start with existing sheets + procedural masks; identify placeholders explicitly.
3. Freeze **one versioned kit and one mesh fixture** shared for both paths; do not optimise one candidate with different art.
4. Stop for **owner approval before paid generation**. No generation in 05d without approval; if blocked, leave placeholders and mark missing assets/price/fence as `UNVERIFIED`/blocked.

**Acceptance checks for 05d:**
- Contact sheet contains raw, tiled, 3×3 repeat, oblique/grazing and mip-reduced views with proposed crops and labels; seams measured; no adjacent module bleed; alpha coverage/fringe checks where cutout exists.
- Manifest has per entry: logical ID, content digest, dimensions, channels, colour space, wrap, world period, GPU format, mip policy, decoded bytes, transfer bytes, fallback ID; two builds produce identical hashes (if builder run later); actual upload format counted for memory, not only WebP bytes.
- Neutral roof checks: L* ~68–96, ≥22 levels, |a*|,|b*| < 3 on neutral material samples; lit roof clusters reported separately; walls tan; no pools/amenities/listing claims; no coloured roofs/terracotta without owner decision.
- Normals handedness/Y sign tested on sloped patch under rotating light; world-metre UV continuity; day/night blend check with R9 preserved (no daytime texture leakage/window loss).
- Memory/transfer within §15 ceilings or explicitly measured trade-off; first visible upgrade ≤512 KiB phone / ≤1 MiB desktop; resident ≤24 MiB phone / ≤48 MiB desktop above control; no runtime inference.
- Cost ledger records per missing sheet: calls × worst-case unit price + input/reference fees + retries, prior cumulative spend, remaining cap; stop if bound unknown; **owner approval recorded before any paid call**.
- Kit version and mesh fixture frozen with matching digests; both `native` and `three` use same immutable CPU payload/art.

## 6. Read-only inputs and files not to modify in P05 prep

Read-only: `AGENTS.md`, `docs/ATLAS_CINEMATIC_WORLD_BUILD.md`, `docs/ATLAS_WORLD_AND_DASHBOARD_PLAN.md`, `docs/ATLAS_FLIGHT_DIRECTION.md`, `docs/art-direction/**`, `docs/evidence/ai-map/**`, `docs/evidence/atlas-world-focus/P00/**`, `P02/**`, `P03/**`, `front/src/designs/atlas/**`, `front/scripts/atlas-materials/**`, `scripts/**`, `tools/canopy-material/**`, `front/public/atlas-materials/**`, local spikes `/home/admin/costa-atlas-spikes/**`, local mirrors `/home/admin/.cache/opencode-tmp/opencode/street-assets/**`, `/home/admin/hp-atlas/.map-assets/**`.

Existing harnesses/scripts used as read-only inputs: `scripts/compare-art-reference.mjs/.py`, `scripts/test-atlas-focus*.mjs`, `scripts/verify-atlas-focus-p03.mjs`, `docs/evidence/atlas-world-focus/P03/scripts/{capture-focus.mjs,write-run.mjs}`, `P02/scripts/{build-snapshot.mjs,generate-frames.mjs,make-contact-sheet.mjs,measure_contrast.py}`, `P00/scripts/{defect-probe.mjs,layer-order-probe.mjs,phone-route-capture.mjs}`, `front/scripts/atlas-map/manifest.mjs`. `scripts/measure-atlas-cold.mjs` output path currently points at another checkout — inspect/parameterise before use (plan §15.2); never write evidence to old tree.

## 7. Owner approval gates and blockers

1. **Stop B (P04 motion review)** must be recorded for an exact reviewed build before P05a. Current checkout has interrupted/uncommitted P04 work; no Stop B `decision.md`.
2. **Black-horizon fix** must be reproduced and fixed independently before art tuning in 05b; P02 lists it as a tracked follow-up before world art tuning.
3. **Fresh raw-art/cost approval** required before any paid generation: 5 missing sheets proposed; prior ledger 7/10 calls used (3 remain) and provider/model availability + exact pricing unverified; no retries/upside without a known bound.
4. **No library decision / no Three.js install** until P07 after Stop D directives; P05 only prepares shared kit/fixture.
5. **No upload/deploy/R2 writes/commit** authorised by P05; any generated/processed runtime assets follow later release rules and attribution (WorldCover CC BY 4.0, WRI/Meta CHM, OSM/Overture/Google credits).
6. **Unconfirmed low-zoom shake** needs fixed-ground-point tracking on real hardware/GPU; SwiftShader stills cannot certify motion (P00 UNVERIFIED).
