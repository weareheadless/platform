# Atlas V4 native world component — same-site interface (W1/W2)

Status: **local only, uncommitted** (W1/W2 native component; W3 opening/interruption/recovery landed locally). Source of the world: the Tulum-only versioned
tree `front/vendor/atlas-world-v4/abf64164bbaaf4544a08a97a/` with its byte pin
`front/vendor/atlas-world-v4/PIN.json` (read at build time; no `experiments/`
tree and no ignored `dist/` needed). Generated package:
`front/public/_front/atlas-world-v4/<hash>/`, built by
`node front/scripts/atlas-world-v4/build.mjs`.

The module is a progressive enhancement. Importing it has no DOM side effects and
makes no request. Nothing is fetched until the page calls `mountWorldV4()` (or
`handle.start()` with `autoStart: false`). The native path never requests the
frozen P02 `snapshot.json`, never renders the frozen dashboard/topbar/geo strip,
and never mutates history or page-level state. The page owns URL/history,
filters, listings, price coverage and its own dashboard.

## Import

```ts
import {
  mountWorldV4,
  preloadWorldV4,
  WORLD_V4_MANIFEST,
  type WorldV4Handle,
  type WorldV4Options,
  type WorldV4Selection,
  type WorldV4Camera,
  type WorldV4State,
  type WorldV4Event,
} from "../client/world-v4/index.ts";
```

The page imports this from an Astro client script (or a small client module it
dynamically imports on engagement). The component injects its scoped CSS from
the generated package on first mount and removes the link when the last instance
is destroyed.

## Mount

```ts
const world = mountWorldV4(container, {
  view: "city",                 // "city" | "neighbourhood" | "listing"
  locale: "en",                 // "en" | "es" (default from <html lang>)
  selection: null,              // WorldV4Selection | null
  restore: null,                // WorldV4Snapshot["camera"] saved from a previous destroy()
  clock: "day",                 // "day" | "sunset" | "night" | "live" | { time, date, advance, live }
  effects: undefined,           // undefined=all on, false/"none"=all off, or { traffic: true, ... }
  fallbackImage: "/plates/....",// optional still shown while loading / on WebGL fallback
  fallbackLabel: "...",         // optional localized message
  autoStart: true,              // false renders the still/fallback until handle.start()
  reducedMotion: undefined,     // default = prefers-reduced-motion media query
  opening: "auto",              // "auto" = bounded opening on normal visits; "off" = resting frame
  pins: [],                     // optional real-coordinate pins ({ slug, name, lng, lat } or { anchor })
  onEvent: (event) => {},       // see Events
});
```

`container` should be a positioned element (the component appends an absolutely
positioned root that fills it). The component does not replace existing children.

`mountWorldV4` returns synchronously:

```ts
interface WorldV4Handle {
  ready: Promise<WorldV4State>;        // resolves on first usable frame or fallback/error
  start(): Promise<WorldV4State>;      // idempotent; starts the deferred runtime if autoStart:false
  update(patch: WorldV4Patch): WorldV4State;
  getState(): WorldV4State;
  getCamera(): WorldV4Camera;
  restoreCamera(camera: WorldV4Camera): WorldV4State;
  select(selection: WorldV4Selection | null, opts?: { frame?: boolean; immediate?: boolean }): WorldV4State;
  setView(view: "city" | "neighbourhood" | "listing", opts?: { frameSelection?: boolean; immediate?: boolean }): WorldV4State;
  setLocale(locale: "en" | "es"): WorldV4State;
  setClock(clock: WorldV4Clock): WorldV4State;
  setEffects(effects: Record<string, boolean> | false | "none"): WorldV4State;
  resize(): WorldV4State;
  skipOpening(): WorldV4State;         // settle immediately at the destination, no replay
  replayOpening(opts?: { immediate?: boolean }): WorldV4State; // deliberate replay hook
  getOpening(): WorldV4OpeningState | null;
  retry(): Promise<WorldV4State>;       // rebuilds the runtime in place after failure/context loss
  destroy(): WorldV4Snapshot;          // full teardown, returns restore snapshot
  on(type: string, listener: (event: WorldV4Event) => void): () => void;
}
```

## Selection (approximate area only)

```ts
interface WorldV4Selection {
  id?: string | null;          // real listing id/slug from the page adapter; never invented here
  slug?: string | null;
  name?: string;               // listing display name
  areaLabel?: string;          // area label shown on the ring card (defaults to name)
  lng?: number | null;         // real coordinates if the adapter publishes them
  lat?: number | null;
  anchor?: [number, number] | null; // explicit V4 ground metres [x, z] (optional override)
  precisionNote?: string;      // default EN/ES: “Location precision unknown — not a rooftop point”
  href?: string;               // optional real detail URL; shown only as text in the ring card
}
```

- The marker is drawn only for the `listing` view and only when a finite anchor
  can be derived from explicit `anchor` or finite `lng`/`lat` converted with the
  manifest coordinate frame. With no coordinates **no marker is drawn**; the
  world does not guess a location or reuse the frozen Muwan/Aldea Zama anchor.
- The ring is dashed, non-pinned and labelled approximate area with the explicit
  precision note. It is not a verified rooftop point and is never fed from roof
  kit data.
- `select(selection, { frame: true })` (or `setView("listing", { frameSelection: true })`)
  frames the listed anchor with the V4 listing rest orientation (50 m desktop /
  68 m phone, clamped by `clampPose`). With no anchor it does not move the camera.
  `frame` defaults to `false` for `update({ selection })` and `select()`.
- Marker updates are DOM/state updates only; camera moves still pass the runtime’s
  single `clampPose()` gate.

## Camera, views, history

```ts
interface WorldV4Camera {
  pose: { x: number; y: number; z: number; headingDeg: number; pitchDeg: number };
  restView: "city" | "neighbourhood" | "listing";
  activeView: "city" | "neighbourhood" | "listing" | null; // null = free view
  free: boolean;
}
```

- `getCamera()` / `restoreCamera(camera)` and `destroy()` snapshot let the page
  restore the exact camera (pose, preset/free state, rest view) after remount or
  Back/Forward. `restore` passed to `mountWorldV4` seeds the initial boot pose
  before the first render.
- Filters, selected listing, locale, clock and history remain page-owned. The
  component never calls `history.pushState`/`replaceState` and never reads the
  page URL query. The page updates the world via `update()`/methods and listens
  to `viewchange`/`selectionchange` for user-driven control changes.
- View controls inside the component: City / Neighbourhood / Listing presets,
  Back, aerial tour, Reset, compass/north, accessible Move pad, keyboard (when
  focus is inside the component), pointer pan/orbit/pinch/wheel, and retry.

## Clock and effects

`clock`: `"day" | "sunset" | "night" | "live"` or `{ time?: "HH:MM", date?: "YYYY-MM-DD", advance?: boolean, live?: boolean }`.
`effects`: runtime switch keys (`water`, `glints`, `atmosphere`, `daynight`,
`windows`, `boat`, `colectivo`, `traffic`, `boats`, `wakes`, `birds`,
`streetlights`, `rooflife`, `ambient`, `cloudshade`, `wind`, `surf`). `false` or
`"none"` turns all off. The page’s day/night choice can be stored in its own
state/URL and passed back via `update({ clock })`.

## Progressive loading and fallback

- `mountWorldV4` immediately renders a lightweight still/fallback surface
  (optional `fallbackImage`, localized label, loading text) and the world
  runtime mounts on top. Sectors stream through the existing bounded worker
  queue; controls and page content stay usable.
- Without WebGL, on boot error or failed context restore the component emits
  `fallback`/`error`, keeps the still and Retry button visible, and never blanks
  the page. The page’s SSR listing/dashboard content stays usable independently.
- `autoStart: false` keeps only the still/fallback until the page calls
  `handle.start()` (engagement).
- `retry()` disposes and restarts the runtime in the same root.

## Events

`onEvent(event)` and `handle.on(type, fn)` receive `{ type, ...detail, at }`:

`mount`, `loading`, `first-paint`, `ready` (`degraded`, `failedPriority`),
`complete`, `progress` (`loadedSectors`, `totalSectors`), `fallback` (`reason`),
`error` (`message`), `retry`, `viewchange` (`view`, `activeView`, `source`),
`selectionchange` (`selection`), `camera` (`camera`), `languagechange`,
`clockchange`, `effectchange`, `contextlost`, `contextrestored`, `destroy`,
`opening-start`, `opening-phase`, `opening-redirect`, `opening-interrupted`,
`opening-held`, `opening-end` (see W3 section below).

## W3 opening, interruption and recovery

`WorldV4State.opening` / `getOpening()` return `{ active, phase, elapsedS, durationS, progress,
waitingForScenery, held, heldReason, interruptedBy, pinProgress, pinsVisible, restView,
redirects, paused, reducedMotion }`.

- **Opening shot** (`locations.mjs` `makeOpeningShot`, `createOpeningController`): one finite,
  continuous 15.6 s ground-led shot generated for the current profile and resting frame:
  high/shallow approach with visible ground travel from the first second, descent over the
  first five seconds (never a multi-level zoom drop; max ~1.07 level/s, slower at start than
  middle), broad shallow curve into a roof-height steep-pitch close pass (~2.4 s slow shallow
  orbit, heading change 32°), then a 4.8 s climb-out with real ground speed and a further 32°
  heading change onto the exact resting frame. Endpoint velocity is zero; no idle camera loop.
- **Warm/cold:** every normal visit (cold or warm cache) builds the identical full shot; no
  cache flag shortens or skips it. Passing `restore`/`camera` is the explicit "return" signal
  and skips the opening. Page owner should pass `restore` only for detail/Back return, not for
  a plain warm revisit (see `docs/evidence/atlas-website-readiness/w3/opening/PAGE_OWNER_HOOKS.md`).
- **Restore/return:** `restore` seeds the camera before first render and skips the opening;
  `restoreCamera()` / `update({ camera })` interrupt any active opening and apply the exact
  saved pose. `destroy()` during the opening snapshots the current camera pose.
- **Immediate control:** pointer/wheel/key/touch input interrupts the opening at the current
  pose, puts the camera in free view, suppresses sector construction animation and never
  replays. `skipOpening()` settles at the destination; `opening: "off"` never starts it.
- **Redirects:** `setView`, `update({ view })`, `select(..., { frame: true })` and
  `update({ selection, view, frameSelection: true })` during the opening redirect the
  remaining curve from the current pose **and velocity** (C1 Hermite, adaptive duration up to
  the remaining shot time, finite end on the new target) — one shot, no jump/replay.
- **Reduced motion:** no opening/travel/sway; the resting composition is set immediately and
  reduced-motion changes mid-shot snap to the destination and stop the shot.
- **Hidden tab:** render frame, first paint, ambient and opening are guarded; hidden changes
  cancel the render loop, pause the opening clock, and resume without advancing or skipping.
- **Network stall/gate:** at 6.0 s (still ~240 m broad view) the shot checks priority scenery;
  while loading it waits at the coherent broader gate pose (no frames loop while waiting);
  permanent failure/stall holds that broader view, emits `opening-held`, exposes the existing
  Retry UI and never flies into missing scenery. If scenery becomes ready it resumes and
  still finishes on the rest frame. Retry never replays the opening/reveal.
- **Pins:** optional `pins` are real coordinates only (lng/lat via manifest frame or explicit
  anchor); no coordinates = no pin. They rise from their projected real anchor as altitude
  becomes readable, stay anchored during the close pass, and fade out for the resting view;
  the selected listing ring still appears only at the listing rest view. No random pins.
- **Recovery:** context loss interrupts the opening, restores from the manifest at the last
  coherent pose, never replays the opening, increments the runtime revision so stale worker
  responses are dropped, and reuses existing bounded sector retry/fallback. Destroy clears
  runtime listeners/timers/workers/RAF/fetches plus the opening pin DOM and restores container
  position. Failed runtime module/import retry remains in-place with a cache-busted URL.
- **Focused tests (Node/jsdom only, no Chromium):**
  `node scripts/test-atlas-world-v4-opening.mjs` (185 assertions, 60 fps desktop+phone shot
  sampling, warm/cold, reduced motion, hidden pause, stall gate/hold, interrupt, early/late
  redirect continuity, pin rise/projection); `node scripts/test-atlas-world-v4-recovery.mjs`
  (62 assertions, jsdom hooks/events/restore/destroy + generated package source contract);
  existing `test-atlas-world-v4-lifecycle.mjs` (48) and `test-atlas-world-v4-metrics.mjs` (29).
  Evidence: `docs/evidence/atlas-website-readiness/w3/opening/` and `.../w3/recovery/`.

## Restore snapshot

```ts
const snapshot = world.destroy();
// { camera: WorldV4Camera, selection, locale, view, clock, effects, wasReady }
```

Pass `restore: snapshot.camera` to the next `mountWorldV4()` to seed the same
pose/view/free state. Selection and locale/clock are passed through their normal
options (`selection`, `locale`, `clock`, `effects`), so the page remains the
source of truth.

## Packaging / asset facts

- Build: `node front/scripts/atlas-world-v4/build.mjs` (`--check` read-only verify,
  `--ensure` verify-or-regenerate). It reads only:
  - `front/vendor/atlas-world-v4/PIN.json` — schema `atlas-world-v4-source/1`,
    `version` `abf64164bbaaf4544a08a97a`, 679 files / 78,905,998 bytes, SHA-256 +
    bytes for every file (pin SHA-256
    `4637c7821eb9229bd4068743f22f1aeaa248832e97d01bc1c646d4cb957235f4`).
  - `front/vendor/atlas-world-v4/<version>/runtime/` — 13 base runtime modules
    (city realism edits are `build.mjs` transforms: sector hook v2 install +
    yield tick, layer hooks, conditions, city traffic mix, marine `WATER_Y` and
    nearshore loops; round-2 r2 transforms add the Tulum stucco/block facade
    palette, ATLAS-GRADE import/attach/render markers, ruins import, and the
    land-traffic `live-traffic-v1` hunks; smooth-load transforms apply on top; base
    tiles/sectors.json match the accepted city-final/city-r2 bytes).
  - `front/vendor/atlas-world-v4/<version>/assets/` — Tulum-only base assets
    (`sectors.json`, `sea.json`, `roof/roofs.json`,
    `shared/{kit.bin,coast-field.webp,textures/leaves.webp}`, 56 `tiles/`,
    57 `fallback/`, 2 `assets/sky/` WebPs) plus the 2026-12-23 city realism
    layer inputs: `architecture/`, `canopy/`, `coast/`, `frontages/`, `grade/`
    (`atlas-grade.mjs`), `people/`, `roofs/`, `ruins/` (`ruins-layer.mjs`,
    `manifest.json`, `s_4_2.bin`), `streets/`, `vehicles/`, `yards/` (modules,
    manifests, sector data), `sector-layers.mjs`, `streets-layer.mjs`,
    `conditions.json`, `shared/zones.json`, `shared/zones.png`; includes
    `coast/headland-height.json`.
  - `front/vendor/three-0.180.0/` — existing repo-local Three.js pin (no second
    copy); `build/three.module.min.js` and `build/three.core.min.js` are verified
    against `front/vendor/three-0.180.0/PIN.json`.
  It writes only `front/public/_front/atlas-world-v4/<hash>/`,
  `front/src/designs/atlas/client/world-v4/manifest.generated.ts` and
  `front/src/designs/atlas/client/world-v4/build-report.generated.json`.
  Before packaging it rejects any missing, extra, symlinked or byte-mismatched
  file in the versioned source or Three.js pin; `--check` is read-only.
- Excluded from this source/package (dashboard/standalone only): frozen
  `snapshot.json`, standalone `index.html`, `media/`, `assets/fonts/`,
  `evidence/`, `tools/`, `work/`, `offline/` and duplicate `runtime/assets/sky/`.
  No secrets or evidence are stored in `front/vendor/atlas-world-v4/`; README
  there documents the source layout and local update procedure.
- The component never depends on a standalone server, iframe, separate Worker
  hosting or a platform checkout edit. Assets are served same-site from
  `/_front/atlas-world-v4/<hash>/` (see package `manifest.json` for hash, sizes,
  bytes and source hashes). The generated package is git-ignored by
  `front/.gitignore`; the source tree is git-eligible (`git check-ignore` does
  not match it) and is not copied into `dist/` except through that package.

## Automatic normal-build packaging (18 Dec 2026)

Normal front build closes the ignored-package gap without a manual step, without
platform-checkout changes and without changing dev-server/preview/sync behaviour:

- `front/scripts/atlas-world-v4/astro-integration.mjs` is registered first in
  `front/astro.config.mjs` as `atlasWorldV4Package()`. Its `astro:config:setup`
  hook runs only for `command === "build"` and executes
  `node front/scripts/atlas-world-v4/build.mjs --ensure` in `front/`.
- `--ensure` verifies the ignored generated package, `manifest.generated.ts` and
  `build-report.generated.json` against the pinned versioned source; if any is
  missing or stale it deterministically regenerates them before Vite/Astro builds.
  The same integration's `astro:build:done` hook proves the build output contains
  `_front/atlas-world-v4/<hash>/` with exactly the manifest's files, bytes and
  SHA-256 hashes, and no stray root entries (no `.gitignore` under `public/`).
- The generated package tree is ignored by `front/.gitignore`
  (`public/_front/atlas-world-v4/`). `build.mjs` never writes a `.gitignore` under
  `public/` (Astro would copy it into the artifact). A normal `astro build` or
  `npm run build` in `front/` is the only operation needed; `--check` remains
  available for read-only verification, and `dev`/`sync` do not invoke it.

### Isolated clean-build proof — front-only inputs, private caches (18 Dec 2026)

Two fresh sandboxes at different absolute paths (`.../w2-sandbox-a` and
`.../w2-b-9d3c/deep/sandbox-b`) each contained only the proposed `front` release
inputs (no repo root, no `experiments/`, no `front/dist`, no `.astro`, no
`wrangler`, no generated package/manifest/report) plus a private
`front/node_modules` directory of package symlinks (excluding shared `.astro`,
`.vite`, `.vite-temp`, `.cache`) and private `HOME`, `XDG_CACHE_HOME`, `TMPDIR`.
Each ran `astro build --outDir <sandbox>/dist`; both logged
`generated package f149106feeb7 (137 files, 36609715 bytes) from
front/vendor/atlas-world-v4/0fc42594c33085123442fb65 (pin 8a911e034195)` and
`verified build output copy /_front/atlas-world-v4/f149106feeb7/ (137 files,
36609715 bytes)`. The sandboxes' Vite/Astro font caches stayed under their private
`node_modules`/`.astro`; no dev-server or browser request was made.

- V4 package including root `manifest.json`: **138 files, 36,646,179 bytes**,
  canonical sorted-path/file-SHA-256 digest (SHA-256 of sorted
  `rel\0fileSha256\n` records) `443a3e88bed1eba9a38f880c7b9db8223e9e0f7f85d7e20630ca098dd779866f`.
  Byte-identical across sandbox A, sandbox B, the live workspace package and both
  build-output copies (`dist/client/_front/atlas-world-v4/f149106feeb7/`); zero
  file differences. Root `manifest.json` SHA-256
  `196b1b4057e5741ad68e0a42a1bb9262fc104f67e3255f815f624163117169a2` (its size
  grew by 7,781 bytes versus the pre-vendor manifest because `sourceTree`/pin/
  source paths are recorded; the package hash `f149106feeb7` comes from the
  pinned payload files).
- `manifest.generated.ts` (434 bytes, SHA-256
  `577024fb131b94d777b0c1d463c9105ac152be8feea2459acccbfe63bdf8b683`) and
  `build-report.generated.json` (1,688 bytes, SHA-256
  `5e866d5d8100b6dd8525a7ba62c111fbe96b4fcb64cfe361a26907515f509c47`) were
  byte-identical across A and B.
- Client output was byte-identical across A/B in this clean run: 262 files,
  54,303,211 bytes, zero differences (client source `index.ts` SHA-256 prefix
  `d60852223dda7154`, `world-v4.css` `548444483f97b7ee`).
- A second build in sandbox A with the package already present logged
  `verified package f149106feeb7 (137 files, 36609715 bytes)` and produced the
  same package/client bytes. Tampering one byte in a pinned source file failed
  with `versioned source bytes do not match front/vendor/atlas-world-v4/PIN.json:
  assets/sea.json`; moving a pinned file failed on the source-tree mismatch;
  restoring made `--ensure`/`--check` pass again.
- Not byte-reproducible across paths (pre-existing Astro/server behavior, not the
  V4 package): sandbox A `server` 7,015,038 bytes / dist 61,318,249 vs sandbox B
  `server` 7,022,556 bytes / dist 61,325,767; platform front versions
  `7a5ff56c49a2` vs `3bd8ffb25b7d`. Server `entry`/chunk names and absolute
  workspace/outDir strings remain path-dependent. The earlier Google-font cache
  variance did not appear in this clean private-cache pair, but the full build
  still fetches/caches Google fonts (see font reconciliation below).

### Local cache hash vs platform BLAKE3

- `f149106feeb7` is a **local asset-cache hash**: SHA-256 prefix-12 over sorted
  relative path + file SHA-256 pairs of the 137 payload files (excluding root
  `manifest.json`; `manifest.json.hashAlgorithm` says so; BLAKE3 is not available
  locally). It versions the same-site URL base `/_front/atlas-world-v4/<hash>/`
  and rejects stale local copies. It is not a platform asset hash, asset-set hash
  or platform front version.
- The platform (read-only `packages/sites/src/front-artifact.ts` on each isolated
  build, no edits) computes BLAKE3(32 hex) per static file under `/_front/` from
  `base64(bytes) + extension`, and the front fingerprint as SHA-256 prefix-12 over
  module sources and asset path/hash entries. All 138 V4 asset paths had distinct
  hashes; the platform front fingerprint differed across sandboxes only because
  the server module bytes/names differ (see above).

### Font and path reconciliation (remaining blockers)

- The V4 package itself ships no fonts and makes no CDN request; `.aw4-root` uses
  the inherited `"Space Grotesk"` family with `ui-sans-serif`/system fallbacks.
  Atlas `front/src/designs/atlas/design.json` and the shared `baseFonts` in
  `front/astro.config.mjs` still declare Google fonts (`Space Grotesk` and
  `JetBrains Mono`), so a cold full Astro build still fetches/caches them. The
  platform convention already supports pinned local fonts (`"provider": "local"`
  with variants under the design folder; `astro.config.mjs` maps that to
  `fontProviders.local()`). Switching Atlas to local pinned fonts requires a
  shared-config/design.json edit plus pinned JetBrains Mono files; the local
  `experiments/.../runtime/assets/fonts/` holds one identical Space Grotesk WOFF2 file repeated four times, not a vetted two-family pin. This was
  **not changed** because `front/astro.config.mjs` has concurrent page-owner
  edits and shared font changes need page-owner coordination through the user.
- `front/astro.config.mjs` was not edited in this round; `atlasWorldV4Package()`
  import/registration from the prior round remains intact alongside page-owner
  additions. Source-tree paths in the V4 manifest are repo-relative and stable
  across sandboxes; the remaining path-dependent output is Astro's server build,
  not this component.

### Platform asset-set split — URL/manifest constraints (regional delivery plan)

Current state is a Tulum-only portability proof; expanded geography is not in
git and no remote/platform changes were made. For the planned platform-managed
immutable geographic asset sets, these are the concrete constraints to resolve:

1. **One base URL assumption.** `runtime.mjs` resolves every geo/data URL
   relative to one `ASSET_BASE` (`sectors.json`, `sea.json`, `shared/*`,
   `tiles/*`, `fallback/*`, `assets/sky/*`, roof batch URLs and the sector worker
   URL). Splitting immutable geography to a separate asset-set origin/base needs
   either (a) the asset set mounted under the same relative layout at a base the
   runtime receives, or (b) a runtime change for separate code base and geo base,
   plus rewriting the relative URLs in the manifests.
2. **Manifest-embedded relative paths.** `sectors.json` sectors carry
   `url: "tiles/sector_X_Y.bin.gz"`; `sectors.json.shared` carries
   `shared/kit.bin`, `shared/textures/leaves.webp`, `shared/coast-field.webp`,
   `sea.json` and roof entry URLs/`batchPattern`; `fallback/manifest.json` carries
   `file: "fallback/sector_X_Y.webp"` (runtime also constructs
   `fallback/sector_${key}.webp` directly), and the roof kit resolves
   `roof/batches/...` against `ASSET_BASE`. An asset-set manifest can preserve
   these exact relative paths or the runtime must map them to asset-set URLs.
3. **Component base vs geo base.** `index.ts` derives `WORLD_V4_MANIFEST.base`
   from `manifest.generated.ts` (`/_front/atlas-world-v4/<hash>/`),
   `DEFAULT_PACKAGE_BASE`, and `resolveBase(options.assetBase)` takes one base
   string; `packageHash` is parsed from the trailing 12-hex segment of that base.
   An independent geo asset-set base must not be inferred from the component
   package URL: add a separate `geoBase`/asset-set version and keep
   `packageHash`/dataset identity separate from the asset-set id.
4. **Front manifest schema and path prefix.** `packageFront` requires every front
   asset path to be under `/_front/` and checks collisions after normalization.
   The V4 package manifest (`atlas-world-v4-package/1`, 137 payload files + root
   `manifest.json`) lists all files and their hashes under that prefix. If
   platform asset sets live outside `/_front/`, they cannot ride inside the
   current front manifest; if they stay under `/_front/`, the front artifact size
   budget still counts them (current measured static `/_front` bytes 45,524,908;
   V4 is 36,646,179 bytes / 138 paths = 80.50%, base64 wire contribution
   48,861,572 bytes = 46.60% of 100 MiB).
5. **Version/pin alignment.** The package pins `baseVersion`
   `0fc42594c33085123442fb65` (sectors `buildVersion`), source pin SHA-256 and
   local hash `f149106feeb7`; tiles, sectors, fallback and roof manifests must
   stay mutually consistent (same V4 build version). If geo assets move to a
   platform asset set, the front release must record/pin the exact asset-set
   version/id (and platform content hashes use BLAKE3, not this local SHA-256
   prefix), and a geo update must not silently pair a new asset set with an
   incompatible runtime/manifest schema.

### W2 renderer defects fixed — metric, module failure/retry, loading lifecycle (18 Dec 2026)

Two W2 renderer defects were fixed in the versioned source (and regenerated package
`f149106feeb7`) without browser/Chromium or dev-server contact:

1. **`bytesFetchedTiles` inflation (`~85 MB` vs `~34.9 MB` network).** Root cause:
   when a static host serves `.bin.gz` with `Content-Encoding: gzip` (or the browser
   transparently decodes the response), `fetch().arrayBuffer()` / `res.body`
   yields the *decoded* bundle bytes, so the worker's old `fetchedBytes =
   fetched.ab.byteLength` summed bundle payload bytes (~85 MB for the decoded
   sectors), not the compressed transfer. The worker now records:
   - `wireBytes`: `Content-Length` when exposed (compressed wire size), or raw
     body bytes when the response is not content-encoded, or `null` when a
     transparently decoded response exposes no length;
   - `bodyBytes`: response body bytes after browser content-decoding;
   - `rawBytes`: bundle bytes after the worker's own gunzip.
   `main.mjs` now adds actual transfer bytes to `bytesFetchedTiles` (falling back
   to the manifest's expected compressed tile `sec.meta.bytes` only when
   `wireBytes` is null), and records `bytesFetchedTileBodies` and
   `bytesDecodedTiles` separately. Failed attempts that fetched a response count
   their transfer/body/raw bytes and `failedPhase`; request/retry/failure
   counters (`requestsStarted`, `requestsCompleted`, `requestsFailed`, `retries`)
   remain separate, and all tile metrics reset on world restore. `getState()`
   and `WorldV4Capabilities` expose `bytesFetchedTileBodies`, `bytesDecodedTiles`,
   `tileRequestsStarted`, `tileRequestsCompleted`, `tileRequestsFailed`,
   `tileRetries` alongside `bytesFetchedTiles`. Package tile raw file bytes are
   30,445,506 B (56 tiles); `bytesFetchedTiles` now tracks wire transfer, not
   decode/payload size.
2. **Runtime module import failure / in-place retry.** `mountWorldV4` now catches
   a `loadRuntimeModule()` rejection: `ready` resolves with status `fallback`
   and `fallbackReason: "runtime-load-failed"`; it emits `error`
   (`kind: "runtime-load-failed"`, message) then `fallback`
   (`reason: "runtime-load-failed"`), with no unhandled rejection and no pending
   `ready`. Explicit `handle.retry()` uses a fresh cache-busted import URL
   (`runtime.mjs?retry=<N>`) after a module failure, because browsers cache a
   failed module URL in the module map; a module-level generation map means a
   later new mount also bypasses a previously failed URL. Failed promises are
   removed from the cache, a successful retry URL is reused by later explicit
   retries, retry while a load is in flight joins that attempt, destroy during
   deferred boot prevents the load/events, and retries are explicit only (no
   automatic/infinite loop).
3. **`loading` event lifecycle.** Initial `autoStart` boot is queued in a
   microtask after `mountWorldV4()` returns, so `mount` emits synchronously and
   `handle.on("loading", ...)` observes `loading` before `error`/`fallback`/
   `ready`. `autoStart: false` stays `idle` with only `mount` until
   `handle.start()` emits `loading`; retry emits `retry` then `loading`.
   `loading` carries `attempt` and `freshModule`; `retry` carries `freshModule`.

Focused tests (Node/jsdom only, no Chromium, no dev server, no network):

- `node scripts/test-atlas-world-v4-lifecycle.mjs` → **48 assertions passed**
  (module failure settles ready/fallback with events, cache-busted in-place
  retry, successful URL reuse, finite explicit attempts, deferred loading
  visibility, autoStart:false, destroy-during-boot, in-flight retry join,
  capability fields, no unhandled rejections).
- `node scripts/test-atlas-world-v4-metrics.mjs` → **29 assertions passed**
  (worker wire/body/raw separation for transport-decoded, raw-gzip and
  unknown-length chunked responses, failed parse phase, fetch failure phase).
- `node front/scripts/atlas-world-v4/build.mjs --check` passes; the package was
  regenerated to `f149106feeb7` (137 files, 36,609,715 payload bytes; source pin
  `8a911e034195…`). Ready for the page/owner browser recheck of
  `scripts/verify-atlas-w2-journey.mjs`.

### Front artifact size vs ~100 MB ceiling (isolated clean builds)

Measured with the platform's read-only `packageFront` over sandboxes A and B
(`dist` + `front/src/designs`), plus direct byte counts:

| Metric | Sandbox A | Sandbox B |
| --- | ---: | ---: |
| Whole `dist` | 61,318,249 B / 311 files | 61,325,767 B / 311 files |
| `dist/client` | 54,303,211 B / 262 files | 54,303,211 B / 262 files |
| `dist/server` | 7,015,038 B / 49 files | 7,022,556 B / 49 files |
| Platform front version | `7a5ff56c49a2` | `3bd8ffb25b7d` |
| Server modules / source bytes | 26 / 3,184,833 B | 26 / 3,190,191 B |
| `modules.json.gz` estimate | 671,771 B | 671,994 B |
| Manifest JSON bytes | 142,822 B | 142,822 B |
| Static `/_front` assets | 231 paths / 228 unique / 45,524,908 B all / 45,142,092 B unique | same |
| Stored bytes (unique assets + gzip modules + manifest) | 45,956,685 B (~43.82 MiB) | 45,956,908 B (~43.82 MiB) |
| Estimated single-request JSON body (base64 all asset paths + base64 gzip modules + manifest + 2 KB envelope) | 61,740,446 B (~58.87 MiB) | 61,740,742 B (~58.87 MiB) |
| Same estimate using unique assets | 61,230,022 B | 61,230,318 B |

V4 package contribution: 36,646,179 B across 138 paths (137 payload files +
root manifest) = **80.50%** of static `/_front` bytes (non-V4 static assets
8,878,729 B); base64 per-path wire contribution 48,861,572 B = 46.60% of 100 MiB.
Headroom vs 100 MiB is ~43.1 MB (~38.3 MB vs 100 MB) before real gateway overhead;
still below the ceiling. Package `manifest.json` totals remain 137 files /
36,609,715 B excluding its own root manifest; `gzipBytes` 35,498,562 is a mixed
estimate for code/json/css only, not wire size. No upload/deploy/commit was made.

### Handoff state (not committed)

- New untracked source tree: `front/vendor/atlas-world-v4/` (`PIN.json`,
  `README.md`, `0fc42594c33085123442fb65/{runtime,assets}` = 135 files,
  Tulum-only). New untracked scripts/component folder:
  `front/scripts/atlas-world-v4/` and
  `front/src/designs/atlas/client/world-v4/`. Modified from prior rounds:
  `front/.gitignore` (ignores generated package) and `front/astro.config.mjs`
  (registers `atlasWorldV4Package()`; also carries page-owner edits). Nothing was
  staged or committed.
- Remaining decisions for the user/page owner: (1) approve any shared font/config
  change to local pinned fonts (and supply pinned JetBrains Mono files);
  (2) accept that full front versions remain path-dependent due to Astro server
  output, while the V4 package is byte-identical across paths; (3) align the
  regional asset-set URL/manifest/pin contract before moving Tulum geo assets out
  of the front source tree.
