# Atlas V4 world — versioned front source

Durable, git-eligible source for the native Atlas V4 world package, used by
`front/scripts/atlas-world-v4/build.mjs`. It is a **front release input**: a
front-only workspace (no `experiments/`, no ignored `dist/`) can generate and
verify the same-site package from this tree alone.

## Layout

- `PIN.json` — schema `atlas-world-v4-source/1`; names the active `version`
  (`0fc42594c33085123442fb65`, the V4 package `baseVersion`), provenance,
  file count/bytes and the SHA-256 + byte length of every file.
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
  revision guard and skip/replay hooks. Package `8225354911ed` (137 files, 36,647,823 raw
  bytes) is built from this tree; pin SHA-256 `25b06f441bac5bda1b11a76b7bbaab54be3e140d9fbba6e93645d498430a2480`.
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
