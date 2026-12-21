# Atlas V4 world — versioned front source

Durable, git-eligible source for the native Atlas V4 world package, used by
`front/scripts/atlas-world-v4/build.mjs`. It is a **front release input**: a
front-only workspace (no `experiments/`, no ignored `dist/`) can generate and
verify the same-site package from this tree alone.

## Layout

- `PIN.json` — schema `atlas-world-v4-source/1`; names the active `version`
  (`607ab081556fd380c82916ea`), provenance, file count/bytes and the
  SHA-256 + byte length of every file.
- `<version>/runtime/` — the 13 combined runtime source modules read by
  `build.mjs` (transformed into `runtime.mjs`, `locations.mjs` and the worker /
  layer modules). These carry the 18 Dec W2 renderer fixes: `worker.mjs` /
  `main.mjs` distinguish actual tile wire transfer (`bytesFetchedTiles` from
  Content-Length, or the manifest tile size when a transparently decoded
  response exposes no length) from response body (`bytesFetchedTileBodies`) and
  post-gunzip (`bytesDecodedTiles`) bytes, with request/retry counters; the
  original copy is recorded under `PIN.json.provenance.patches`.
  W3 (18 Dec 2026) also extends `main.mjs` through `build.mjs` transforms and adds the
  opening flight/controller/projection helpers to `locations.mjs`: finite 15.6 s ground-led
  opening (approach, close pass orbit, climb-out), pose+velocity redirects, pin rise,
  hidden-tab zero-frame guards, scenery gate/hold, reduced-motion snap, stale-response
  revision guard and skip/replay hooks. 21 Dec 2026 Riviera Maya rooftop lead-review
  revision: every flat roof carries a raised parapet lip (24,288 building perimeters +
  940 stepped upper volumes; roof-derived darker top band, base roof paint unchanged) and
  `runtime/roof/*` is roof-kit 1.2.0 (build `f7411e5cf5587d7e`; city version
  `1b5e30d4a519ee2ccfd88d26`): grouped access box + 1-2 tinacos in one corner on most roofs
  (15,823 boxes, 13,779 with tinaco(s), 21,649 tinacos total), composed condo pool-deck
  roofs (4,381 condos, 4,412 decorative pools, 88.6% full pool+loungers+shade+planters),
  house terraces (~32% of houses: 6,167; 4,342 with malla/pergola + planters + 2 loungers),
  thatched palapa roofs (251) and beach palapa umbrellas on the rendered vector-coast sand
  strip (169), 87,486 instances, claim text unchanged. Beach/hotel classification and beach
  umbrella placement use `city/work/ocean.json`, the same vector coastline that builds the
  rendered sea mesh, so props sit on the visible sand strip. Package `d3e367077074`
  (137 files, 40,194,942 raw / 39,012,241 gzip bytes) is built from this tree; pin SHA-256
  `754d22a84dd91d9b4c73e25d2a430cbea10d18092e92f2515ac77666e9c44365`.
- `<version>/assets/` — the Tulum-only asset subset packaged with the native
  component: `sectors.json`, `sea.json`, `roof/roofs.json`, `shared/`
  (`kit.bin`, `coast-field.webp`, `textures/leaves.webp`), 56 `tiles/`,
  57 `fallback/` files and 2 `assets/sky/` WebP files.

Three.js is **not** duplicated here: the build reads
`front/vendor/three-0.180.0/build/three.module.min.js` and
`three.core.min.js` against that pin's own `PIN.json` (`front/vendor/three-0.180.0/PIN.json`).
The generated package (`front/public/_front/atlas-world-v4/<hash>/`) stays
git-ignored by `front/.gitignore`; nothing under `front/vendor/` is copied into
`dist/` except through that generated package.

Excluded from this source tree (dashboard/standalone only): frozen
`snapshot.json`, standalone `index.html`, `media/`, `assets/fonts/`,
`evidence/`, `tools/`, `work/`, `offline/` and duplicate `runtime/assets/sky/`
copies. No secrets or evidence are stored here.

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
or byte-mismatched, if the Three.js pin files do not match their pin, or if the
generated package/manifest/report differs from the deterministic rebuild.

To update the source for a new V4 build, copy the required runtime modules and
asset subset from the local V4 experiment tree into a new
`<version>/` directory, regenerate `PIN.json` with exact bytes/SHA-256 for
every file, update `version`, then run `build.mjs` and `--check`. This is a
local-only operation; it does not fetch, deploy, stage or commit.
