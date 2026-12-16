# P07e — Dynamic shared-world runtime (live buildings + archive foliage)

Generated 2026-12-16T14:04:26.526Z from headed Chromium + SwiftShader WebGL2 on local dev `http://127.0.0.1:4348`.
No deploy, upload, spend or commit was performed. This evidence complements, and does not replace or modify, the P07d diagnostic-fixture lifecycle/Stop D package.

## What changed

- Default `?world=shared` now runs the dynamic runtime in `front/src/designs/atlas/lib/world-shared/adapter.ts`: it queries the live MapLibre `heights` source (`sourceLayer: "buildings"`), ingests complete real footprints through `world-shared/dynamic.ts`, and builds the existing shared Three.js architecture/foliage geometry from them. There is no `block.json` request on the default route and no synthetic geometry.
- Canonical identity is derived from the source property tuple plus canonical geometry; clipped tile-edge fragments with matching tuple/seam are merged, exact/cross-zoom duplicates are dropped, and entire property-tuple groups stay native when any fragment is unresolved or not yet accepted. Native ownership masks only complete built tuples and is refreshed when batches change (`onOwnershipUpdate` in `map-client.ts`).
- Up to 1,200 desktop (600 mobile) nearest in-view footprints are filled in progressive 240 (120) batches on idle/camera events; the kit textures and WebGLRenderer are reused across batch rebuilds (only old geometries/materials are disposed). Tree archive z14 index tiles are loaded with bounded byte `Range` requests around the camera, capped at 6 active / 12 cached desktop (4 / 8 mobile) tiles, and fed to the existing `buildSharedFoliageInstanced`/`buildSharedFoliage` builders (190 desktop / 120 mobile trees).
- Explicit diagnostic fixture mode is preserved: `?world=shared&worldFixture=/atlas-world-preview/block.json` passes `fixtureUrl` and takes the old fixture path; the literal preview path is not present in `map-client.ts`.

## Observed desktop day journey (1440×900, reduced motion)

| Stage | Centre (lon, lat) | Zoom / pitch | Source features | Footprints | Accepted / built | Archive tree tiles / records | Foliage trees | Built tris | Mask filter |
|---|---|---|---:|---:|---|---:|---:|---:|---|
| City | -87.466364, 20.197748 | 15.35 / 56 | 20646 | 20255 | 1200 / 1199 | 4 / 20347 | 190 | 29357 | true (1199 keys) |
| Hood | -87.461947, 20.198614 | 15.8 / 54 | 18646 | 18284 | 1200 / 1200 | 4 / 14065 | 190 | 29427 | true (1200 keys) |
| Home | -87.460141, 20.193747 | 16.4 / 70 | 3055 | 2938 | 1200 / 1199 | 4 / 11607 | 190 | 28148 | true (1199 keys) |

- Clipped fragments resolved by seam merge / unresolved kept native: city 317 merged, 63 unresolved; hood 270 merged, 81 unresolved; home 23 merged, 92 unresolved.
- Fixture representations on all three stages contain **0 synthetic features** (city fixture 1199, hood 1200, home 1199 features; schema `atlas-world-focus/dynamic/1`).
- Default route network: **13** bounded `trees.bin` byte-range requests, **0** `block.json`/preview requests, **0** bad responses, **0** page/console errors. Kit textures are loaded from the existing `atlas-world` kit assets.
- Tree archive requests observed (byte ranges): bytes=13225112-13228311; bytes=15788296-15791495; bytes=16123352-16152807; bytes=18025280-18028479; bytes=18352320-18453015; bytes=18538728-18663935; bytes=20537616-20540815; bytes=20791680-20863383; bytes=20934576-21072575; bytes=20934576-21285063; bytes=20791680-20934575; bytes=18538728-18905639; bytes=18352320-18538727.

## Night, phone, selection, camera moves, empty view, recovery, fallback

| Check | Observed |
|---|---|
| Night home desktop | dayVisible=false, opacity=0, ownership.masked=false, filterMasked=false, keys=990, built=990, foliage trees=190, reveal open=true (muwan) |
| Phone home day (390×844 DPR2) | tier cap=600, batchSize=120, accepted=600, built=597, keys=597, foliage trees=120, reveal=muwan |
| Selection Muwan→Baktun | built=1196, keys=1196, fixture `dynamic:52bd661886eabd44`, reveal card/lantern=baktun/baktun |
| Selection return Baktun→Muwan | built=990, keys=990, fixture restored to `dynamic:22ae0692252d0d5e` (stable identity), reveal=muwan |
| Camera pan (no route change) | centre -87.457941, 20.194847 @ z16, source=4467, built=1197, keys=1197, new fixture `dynamic:99ed615c8f7a06f8`, foliage trees=190 |
| Empty open-sea view | built=0, fixture=dynamic:empty:1a8a4adedc56bca2 (0 features), accepted=0, ownership.masked=false, error=none, no exception; UI stays live |
| Return from empty to home | built=1194, keys=1194, foliage trees=190, mask=true |
| Remove → reinsert | remove restored native ownership/coarse and disposed once (geometries/materials/textures/renderer counted, doubleDispose=0); reinsert built=1194, keys=1194, reveal=muwan |
| Full style reload | lifecycle `{"adds":3,"removes":2,"reinserts":1,"styleRecoveries":1}`, built=1194, keys=1194, reveal=muwan |
| Context loss → restore | world context lossCount/restoreCount=1/1, after restore built=990, keys=990, same triangles=27824; one known MapLibre context-race page error `Cannot read properties of null (reading 'projection')` (same known race as P07d), no unexpected errors |
| Explicit diagnostic fixture | `worldFixture=/atlas-world-preview/block.json`: dynamic=null, fixture `p07c-seam-block-preview` (6 features, 2 synthetic frozen diagnostic), mask=true, block request seen=true, errors=0 |
| Kit texture outage fallback | route returned HTTP 500 for `/atlas-world/**`: fallback event `facade-modular-albedo-1024-mip0.webp: HTTP 500`, shared layer removed, mask=false, coarse=false, native map alive=true; no page errors (expected HTTP 500 resource console errors) |
| Tree archive outage degradation | route returned HTTP 500 for `trees.bin`: built=990, failed=false, foliage trees=0, archiveRecords=0, treeTilesFailed=1, ownership mask=true, error=none |

All **16/16** recorded dynamic browser checks pass. Full raw snapshots are in `raw/`; checks and compact stats are in `run.json`.

## Screenshots

- `frames/desktop-day-city.jpg` — desktop-day-city (256599 bytes, sha256 `636b0d312663d21826fea57322c0ac13d4690dcc72439d349f3d46753da9fb5f`)
- `frames/desktop-day-hood.jpg` — desktop-day-hood (281121 bytes, sha256 `a1b85655c40332df66c3b3c1555055efad21e6392dd84ee401df78eb29cb9ae0`)
- `frames/desktop-day-home.jpg` — desktop-day-home (163166 bytes, sha256 `67e7ffd1f9bb9fb3e607a56b253ba6c82c6304be3cd15002a74dfb49d28725dd`)
- `frames/desktop-night-home.jpg` — desktop-night-home (148037 bytes, sha256 `44d4e2ccd54b101d9400654c3e78c3020c036cfccc673b2aa3164dc402bb7759`)
- `frames/phone-day-home.jpg` — phone-day-home (126724 bytes, sha256 `caa4461b45faa2038eab1703cff79a1f99249f23ef535705faf633330a2ffa27`)
- `frames/desktop-day-home-reveal.jpg` — desktop-day-home-reveal (177598 bytes, sha256 `8c2bfd013e35d2060b9c1bb71de00968f21ca41c207435be698f7937b8399e4a`)
- `frames/desktop-day-select-baktun.jpg` — desktop-day-select-baktun (237852 bytes, sha256 `a76c47f9f57c0e343604a74e0a558282e2fc3f2ffc7adc7abcb908f58e8d2e5c`)
- `frames/desktop-day-select-muwan.jpg` — desktop-day-select-muwan (177598 bytes, sha256 `8c2bfd013e35d2060b9c1bb71de00968f21ca41c207435be698f7937b8399e4a`)
- `frames/desktop-day-pan.jpg` — desktop-day-pan (228077 bytes, sha256 `db85ff0bbebb0a6dcac4b5a8d207ca14e803854bf601879093d9015406c70a8f`)
- `frames/desktop-day-empty-sea.jpg` — desktop-day-empty-sea (87623 bytes, sha256 `8123cb31cf7bc35e0255810038470ac2cacce99f4afd0064f981b4c4a733301f`)
- `frames/desktop-day-return-home.jpg` — desktop-day-return-home (206161 bytes, sha256 `5216ed0ef634c3f49d7b36360568ded6a505fcaf74585c8c90942d09b94af426`)
- `frames/desktop-day-after-reinsert.jpg` — desktop-day-after-reinsert (206161 bytes, sha256 `5216ed0ef634c3f49d7b36360568ded6a505fcaf74585c8c90942d09b94af426`)
- `frames/desktop-day-after-style-reload.jpg` — desktop-day-after-style-reload (205807 bytes, sha256 `fb128db455591128497e9d29b629d09e378fd95562db9b0067300e541fb6aad8`)
- `frames/desktop-day-context-loss-before.jpg` — desktop-day-context-loss-before (177598 bytes, sha256 `8c2bfd013e35d2060b9c1bb71de00968f21ca41c207435be698f7937b8399e4a`)
- `frames/desktop-day-after-context-restore.jpg` — desktop-day-after-context-restore (177598 bytes, sha256 `8c2bfd013e35d2060b9c1bb71de00968f21ca41c207435be698f7937b8399e4a`)
- `frames/desktop-day-explicit-fixture.jpg` — desktop-day-explicit-fixture (176965 bytes, sha256 `10331a68fc1665557c2081692a1e1bebb066161e8e901ea00c3ab3315c8128ce`)
- `frames/desktop-day-kit-fallback-native.jpg` — desktop-day-kit-fallback-native (239024 bytes, sha256 `4c55b6822a6c7af0effc7402183633c5a0d93df47542059146344a5db0dea801`)
- `frames/desktop-day-tree-archive-failure.jpg` — desktop-day-tree-archive-failure (187932 bytes, sha256 `64150196ab8e3882ccf1cf990e8c9d500c179337a8e0a47ee3f7d4cfa9eeba94`)

## Pure CPU / source checks

`node scripts/test-atlas-world.mjs` → **1010 checks, 1010 passed, 0 failed** (includes new `scripts/test-atlas-world-dynamic.mjs`: synthetic seam merge, duplicate drop, deterministic ids, tuple-complete ownership, dynamic fixture/mesh/geometry, empty view, tree bounds/range, fixture-vs-default source contract; plus all existing P05–P07d and native tests).

## Known limitations / honest notes

- Browser measurements are headed Chromium + SwiftShader software WebGL2 on a shared Linux box; hardware GPU/phone FPS, VRAM and thermal budgets are UNVERIFIED. Screenshots are visual observations, not a hardware performance benchmark.
- Desktop caps at 1,200 owned footprints (phone 600); at city/hood the source has ~18–20k valid features in renderable tiles, so the nearest 1,200 complete tuples are replaced by the shared Three.js mesh and the remaining real native MapLibre buildings stay visible (hybrid). Unresolved clipped tuples stay native by design.
- The dynamic runtime does not synthesize roof props (`props: false`); live buildings use measured architecture/recess/roof geometry only. Existing diagnostic fixture mode still builds its frozen props/templates.
- Full `setStyle(..., {diff:false})` reload emits WebGL `INVALID_OPERATION: drawArrays` warning lines (46 with shared enabled); the same warning class also occurs with `world=off` (26 lines) on the same route, so it is a pre-existing style-reload/MapLibre warning, not a page error and not introduced by the dynamic ingestion. No console errors or bad responses occurred in normal journeys.
- Context-loss recovery intentionally shows one known MapLibre context-race page error matching P07d's allowlist; all unexpected page errors were zero.
- The shared runtime remains gated by the existing `?world=shared` door/selection constants; no default-route activation, deploy, upload, commit or spend was made here.
