# Atlas V4 world — versioned front source

Durable, git-eligible source for the native Atlas V4 world package, used by
`front/scripts/atlas-world-v4/build.mjs`. It is a **front release input**: a
front-only workspace (no `experiments/`, no ignored `dist/`) can generate and
verify the same-site package from this tree alone.

## Layout

- `PIN.json` — schema `atlas-world-v4-source/1`; names the active `version`
  (`cf803fd6879a5786f1322fed`), provenance, file count/bytes (674 files /
  77,633,983 bytes) and the SHA-256 + byte length of every file. The pin
  SHA-256 is `3d770ce455fe8221efff4c5565473d476ac8e3fb6daf4746078febf7be922430`.
- `<version>/runtime/` — the 13 combined runtime source modules (copied unchanged
  from the previous source tree, `607ab081556fd380c82916ea`) read by `build.mjs`
  and transformed into `runtime.mjs`, `locations.mjs` and the worker / layer
  modules. These carry the 18 Dec W2 renderer fixes: `worker.mjs` /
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
  `replaceOnce` transforms on the feat/first-light runtime and base code files
  (anchors fail loudly if missing): sector-layer hook v2 install, per-sector
  attach/update/detach calls and the core-yield render tick; conditions, facade,
  canopy, roof-clutter, yards, coast, people and parked-vehicle layer hooks;
  city zone-profile traffic mix + per-instance far-LOD in `land-traffic.mjs`;
  and `WATER_Y = -0.75` plus two validated Playa Pescadores nearshore loops and
  boats in `marine-life.mjs`. Built runtime files are never copied into this
  source tree.
- `<version>/assets/` — the Tulum-only base asset subset (`sectors.json`,
  `sea.json`, `roof/roofs.json`, `shared/kit.bin`,
  `shared/coast-field.webp`, `shared/textures/leaves.webp`, 56 `tiles/`,
  57 `fallback/`, 2 `assets/sky/` WebPs) plus the generated city realism layer
  inputs produced by `tools/block.mjs` city stages:
  - `architecture/`, `frontages/`, `people/`, `roofs/`, `vehicles/`,
    `streets/`, `yards/`, `canopy/`, `coast/` — per-layer module(s),
    `manifest.json` and per-sector `.bin`/`.png` data (including
    `vehicles/kit.mjs`, `yards/yards-decode-worker.mjs`); no `INFERRED.md`
    evidence files.
  - `sector-layers.mjs` (shared sector hook with core-yield gating and the
    frame-budgeted attach/warm/reveal waves), `streets-layer.mjs`,
    `conditions.json` (fixture weather/sea state; the runtime also embeds it
    through a build transform), `shared/zones.json` and `shared/zones.png`.

Package `ca4cb77cafcc` (677 files, 78,521,175 raw / 76,631,195 gzip bytes) is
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
`offline/` and duplicate `runtime/assets/sky/` copies. No secrets or evidence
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
