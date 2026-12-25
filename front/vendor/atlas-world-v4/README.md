# Atlas V4 world — versioned front source

Durable, git-eligible source for the native Atlas V4 world package, used by
`front/scripts/atlas-world-v4/build.mjs`. It is a **front release input**: a
front-only workspace (no `experiments/`, no ignored `dist/`) can generate and
verify the same-site package from this tree alone.

## Layout

- `PIN.json` — schema `atlas-world-v4-source/1`; names the active `version`
  (`1b841f67479ffabe15fba84b`), provenance, file count/bytes (690 files /
  80,175,363 bytes) and the SHA-256 + byte length of every file. The pin
  SHA-256 is `b84f48a1401def979ea6e6ef366867e84e453c26b5f2b847150874a1794d2239`.
- `<version>/runtime/` — the 13 combined runtime source modules read by
  `build.mjs` and transformed into `runtime.mjs`, `locations.mjs` and the worker
  / layer modules. These carry the 18 Dec W2 renderer fixes: `worker.mjs` /
  `main.mjs` distinguish actual tile wire transfer (`bytesFetchedTiles` from
  Content-Length, or the manifest tile size when a transparently decoded
  response exposes no length) from response body (`bytesFetchedTileBodies`) and
  post-gunzip (`bytesDecodedTiles`) bytes, with request/retry counters.
  W3 (18 Dec 2026) extends `main.mjs` through `build.mjs` transforms and adds the
  opening flight/controller/projection helpers to `locations.mjs`. 21 Dec 2026
  Riviera Maya rooftop lead-review revision: every flat roof carries a raised
  parapet lip and `runtime/roof/*` is roof-kit 1.2.0 (build `f7411e5cf5587d7e`;
  city version `1b5e30d4a519ee2ccfd88d26`): grouped corner service box + tinacos,
  composed condo pool-deck roofs, house terraces, thatched palapa roofs and beach
  palapa umbrellas (87,486 instances).
  **2026-12-23 Tulum city realism layers:** build.mjs applies exact
  `replaceOnce` transforms on the runtime and base code files (anchors fail
  loudly if missing): sector-layer hook v2 install, per-sector
  attach/update/detach calls and the core-yield render tick; conditions, facade,
  canopy, roof-clutter, yards, coast, people and parked-vehicle layer hooks;
  city zone-profile traffic mix + per-instance far-LOD in `land-traffic.mjs`;
  and `WATER_Y = -0.75` plus two validated Playa Pescadores nearshore loops and
  boats in `marine-life.mjs`. Built runtime files are never copied into this
  source tree.
  **2026-12-24 opening r3 and per-frame CPU transforms:** build.mjs adds the
  opening pre-roll hold on the existing path's first frame, now capped at 15 s
  from the first rendered frame (`opening-first-frame` starts the hold clock and
  schedules the cap timer; descent starts at path readiness or the cap with
  whatever is ready). While holding, first-segment sectors and layer attaches
  load in screen-importance order (descent target and frame centre first,
  edges/far side last; `holdOrder`), missing sectors arrive during stretched
  motion under the 4 ms work budget and rise one due tile per frame without
  popping (the slow-held instant settle is removed), and the segment-ordered
  path plan still stretches timeScale continuously when the camera's next
  segment is not ready (never reshaping the path). The reduced-motion still
  waits for `reveal.complete` (or the cap) and cancels pending layer attaches
  before snapping so none remain attaching; the merged live-panel chain keeps
  the live-traffic `setTraffic` hook. Also adds slow-display catch-up cadence,
  hold wire/build/pacing breakdown (resource timing + worker timing) and sector
  hook `sectorLayerTaskTimings`. It applies the ATLAS-PERF-R3 all-sector/
  all-instance iterator fixes: camera/state signatures and a bounded cadence for
  architecture, frontages, roofs, coast and canopy updates, overlay rect and
  compass DOM write caches, a settled layer-scan cache (carrying the sector task
  revision so attach resolution keeps pumping), a settled city-view cenote-label
  scan cache, staggered opening-motion cadences (plus slow-display skips) for
  those layers and people/vehicles/live traffic, land-traffic hidden/unchanged-
  state skip, roof kit/attach sync motion deferrals, and the cached opening card
  size and canvas reads (the single opening-card node tree is built during
  pre-roll with per-home photo preloads, then updated in place so stop
  transitions create no DOM, image request or forced layout.
  **2026-12-25 opening fallback-first pre-roll:** `build.mjs` wraps the runtime
  chain in `transformOpeningFallback`: all 56 384 px `fallback/sector_<key>.webp`
  tiles load at top priority before any sector bundle (the fallback gate holds
  `pumpLoad` until all 56 settle or the 12 s gate timeout), are drawn into one
  7x8 2688x3072 sRGB atlas whose internal seams are feathered +/-10 px each side
  (about 42 m per side, 83 m total; 4.17 m per texel), and drape below the
  terrain as 56 UV-cropped fallback meshes. The splash and progress line wait for
  fallback coverage; the progress line starts counting sectors only after
  `fallback-cover-ready`. Full sector ground fades in over its fallback (680 ms
  rise fade from u=0.5 while held, 480 ms fade from u=0 for late arrivals, which
  settle at build-completion time so a stale worker-response timestamp cannot
  expire the fade), and the fallback is retired only once that fade completes.
  The flat horizon plane outside the world extent is covered by a 2 km skirt
  (`OPENING_SKIRT_METERS`) sampled as a mirrored-repeat copy of the outermost
  `OPENING_SKIRT_BAND` (400 m) of the edge tile in five 400 m bands plus corner
  squares: the fallback atlas in the opening and every boundary sector's full
  ground texture in settled views, in both the pinned and sliced builders
  (opacity follows the ground crossfade, geometry and material are owned and
  disposed with the group). `openingSkirtGeometry` computes the mirrored UVs per
  quad (`openingSkirtTri`/`openingSkirtSampleAxis`) so jungle/road grain repeats
  instead of stretching into stripes. The shared ground shader (`uSkirtFade`)
  fades alpha to 0 over 2 km outside `uCoverBBox`; inside the skirt branch a
  low-frequency sin darken mask (`skN1`/`skN2`/`skMask`) breaks repetition, the
  contrast fades faster near the edge toward a coarse mip average
  (`textureLod(map, vMapUv, 5.0)`), and road-coloured or high-deviation texels
  are blended toward that local average and desaturated so roads crossing the
  edge do not mirror into symmetric shapes. The old cover-feather base is
  retired (`uCoverFade` 0.0, the hold still saves/restores it). The 15 s hold cap from the first rendered frame,
  importance order, motion budget, stretch, stops and settled-pose rendering
  stay unchanged.
- `<version>/assets/` — the Tulum-only base asset subset (`sectors.json`,
  `sea.json`, `roof/roofs.json`, `shared/kit.bin`,
  `shared/coast-field.webp`, `shared/textures/leaves.webp`, 56 `tiles/`,
  57 `fallback/`, 2 `assets/sky/` WebPs) plus the generated city realism layer
  inputs produced by `tools/block.mjs` city stages:
  - **2026-12-24 city realism round 3 (current source tree `1b841f67479ffabe15fba84b`):**
    adds the cenotes layer (`cenotes/cenotes-layer.mjs`, manifest and sector
    bins), the coast `isReducedMotion` option and sector-hook `getApi` accessor,
    beach people motion, and regenerated canopy/coast/roofs/ruins/yards inputs;
    `build.mjs` applies r3 transforms for the cenotes import, coast reduced-motion
    wiring and attach getApi, on top of the r2 content transforms.
  - **2026-12-23 city realism round 2:** adds the ruins landmark layer
    (`ruins/ruins-layer.mjs`, `ruins/manifest.json`, `ruins/s_4_2.bin`, with
    base-mesh/tree/forest suppression inside the OSM relation 16824245
    precinct), the coast headland cliff and published height grid
    (`coast/headland-height.json`, expanded `coast/coast-city-layer.mjs`, and
    regenerated coast/architecture/canopy/frontages/roofs/vehicles/yards
    manifests and sector bins), the Tulum stucco/block facade palette inside
    `build.mjs`'s `CITY_FACADE_V2_GLSL` transform, and the ATLAS-GRADE post
    pass (`grade/atlas-grade.mjs`, byte-identical to session
    `tools/grade.mjs` output from `tools/grade-runtime.mjs` + `tools/grade-lut.json`,
    LUT sha `19d6de78f92a7f14`; runtime `ATLAS-GRADE:import/attach/render`
    markers). `build.mjs` applies exact `replaceOnce` r2 transforms for runtime
    (imports, facade palette, grade attach/render) and `land-traffic.mjs`
    (including the `live-traffic-v1` hunks present in the r2 preview), with the
    smooth-load transforms still applied on top. It also refreshes the 20 base
    `tiles/*.bin.gz` and `assets/sectors.json` from the accepted
    city-final/city-r2 preview (the previous source tree still carried the
    earlier Dec 21 combined-p2a base tiles, whose building vertex colours
    differed); found and fixed by package-vs-preview settled pose pixel parity.
  - `architecture/`, `frontages/`, `people/`, `roofs/`, `vehicles/`,
    `streets/`, `yards/`, `canopy/`, `coast/`, `ruins/`, `grade/` — per-layer module(s),
    `manifest.json` and per-sector `.bin`/`.png` data (including
    `vehicles/kit.mjs`, `yards/yards-decode-worker.mjs`); no `INFERRED.md`
    evidence files.
  - `sector-layers.mjs` (shared sector hook with core-yield gating and the
    frame-budgeted attach/warm/reveal waves), `streets-layer.mjs`,
    `conditions.json` (fixture weather/sea state; the runtime also embeds it
    through a build transform), `shared/zones.json` and `shared/zones.png`.

Package `a72d02fc48d4` (693 files, 81,215,677 raw / 78,876,590 gzip bytes) is
built from this tree. `build.mjs` also applies the smooth-load transform to the
generated runtime/worker: separate first-byte/idle worker timeouts, queue-drain
retries with backoff, frame-budgeted sector build/view-boot/program-warm queues,
one-tile-per-frame outward base reveal coordinated with `sector-layers.mjs`
roots, input/reduced-motion/low-power/save-data snap policy, and a
`reveal-progress` event + `getRevealProgress()` getter. The generated package
(`front/public/_front/atlas-world-v4/<hash>/`) stays git-ignored by
`front/.gitignore`; nothing under `front/vendor/` is copied into `dist/` except
through that generated package.

Three.js is **not** duplicated here: the build reads
`front/vendor/three-0.180.0/build/three.module.min.js` and
`three.core.min.js` against that pin's own `PIN.json` (`front/vendor/three-0.180.0/PIN.json`).

## Credits and attribution

Where the front shows world credits (map/workspace/footer/method copy), it names:

- **Street-level appearance** (finishes, façade detail, planting and colour
  distributions): **Mapillary contributors, CC BY-SA 4.0, adapted — changes
  were made.**
- **Ground cover and vegetation index:** ESA WorldCover 10 m 2021 (CC BY 4.0)
  and Sentinel-2 L2A, **containing modified Copernicus Sentinel data processed
  by ESA**.
- **Coast headland elevation:** Copernicus DEM GLO-30, **© ESA/Airbus, AWS Open
  Data** (used by `coast/headland-height.json` and the coast cliff profile).
- **Weather and sea state:** **Weather data by Open-Meteo.com (CC BY 4.0).**
- **Map and places:** OpenStreetMap contributors (**ODbL**), Overture Maps
  Foundation (CDLA-Permissive-2.0; Google Open Buildings CC BY 4.0, Microsoft ML
  Buildings ODbL), Foursquare Open Source Places (Apache-2.0), Google Open
  Buildings 2.5D Temporal and GHSL (CC BY 4.0), Protomaps basemap.
- **Canopy trees:** High Resolution Canopy Height Maps by WRI and Meta
  (CC BY 4.0); source imagery for CHM © 2016 Maxar.
- **Roof palette:** Fuente: INEGI, Ortoimágenes con 20 cm de resolución del
  proyecto Mapa topográfico en la península de Yucatán (edición 2024);
  transformación no realizada por INEGI.

Excluded from this source tree (dashboard/standalone only): frozen
`snapshot.json`, standalone `index.html`, `media/`, `assets/fonts/`,
`poses/`, `INFERRED.md` evidence files, `evidence/`, `tools/`, `work/`,
`offline/` and duplicate `runtime/assets/sky/` copies. Round-2 ruins/coast
sources additionally cite OSM relation 16824245 (ODbL, already credited),
Wikipedia CC BY-SA 4.0 and INAH/tour references for published dimensions and
facts, and Esri World Imagery for research-only confirmation. No secrets or evidence
are stored here.

## Scope

Tulum-only current portability proof. Expanded geography / regional asset sets
are not stored here or in git; the regional delivery plan moves immutable
geographic assets to platform-managed asset sets.

## Verification and regeneration

From `front/` (Node 22):

```bash
node scripts/atlas-world-v4/build.mjs --check    # read-only: pin + package bytes
node scripts/atlas-world-v4/build.mjs --ensure   # verify or regenerate package
node scripts/atlas-world-v4/build.mjs            # deterministic regenerate
```

`build.mjs` refuses to run if any file listed in `PIN.json` is missing, extra
or byte-mismatched, if the Three.js pin files do not match their pin, if any
source transform anchor is missing or ambiguous, or if the generated
package/manifest/report differs from the deterministic rebuild.

To update the source for a new V4 build, copy the required runtime modules and
asset subset from the local V4 experiment tree into a new
`<version>/` directory, regenerate `PIN.json` with exact bytes/SHA-256 for
every file, update `version`, then run `build.mjs` and `--check`. This is a
local-only operation; it does not fetch, deploy, stage or commit.
