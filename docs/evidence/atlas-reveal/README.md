# R7 — the listing reveal: beacon, lantern, hero, card

PLAN §R7, measured against §V.8. Parent commit: **`f937c2a`** (`atlas-sea: the 02 pose measured by
the instrument itself`) on `feat/first-light`. Everything below was measured on 13 Dec 2026 with
`scripts/verify-reveal.mjs` (11 checks, 0 failed): `xvfb-run -a node scripts/verify-reveal.mjs`.

## What the round does

The product moment: the spatial walk settles on a home, and that home becomes the frame. Its
building is lit in the map (a warm halo and an outline through the listing's own feature id, and
the town outside it loses 15 % saturation), a thin beacon stands on every other home, a lantern
rises from the roof over 400 ms, and a warm paper card unfolds above it with the photograph, the
price, the beds, the area and the way to the listing. Nothing navigates: the map stays the
background, the card is the record brought to the ground it describes.

- **Beacons** — `front/src/designs/atlas/lib/beacon-layer.mjs`, a custom WebGL2 layer on the
  catalogue's own coordinates. One thin stem with a small warm light on the roof, drawn inside
  the map canvas before the lens composite (`places`), so it takes the tilt and the miniature
  pass like the roofs it stands on. Every beacon in one batched `drawArrays`: **+1 draw**.
  The brief expected a symbol layer with a generated icon; that was built first and measured at
  **+4 draws** at the close pose (the GeoJSON source is tiled, so a symbol layer draws once per
  source tile: 440 → 444). The batched layer is one draw and no image at all.
- **Selection** — feature-state, not new geometry: `listing-halo` grows a blurred warm disc and
  `listing-dot` becomes a warm ring large enough to circle the footprint, both gated on
  `feature-state.reveal` for the listing's existing id. No new layer, no new source, no new tile,
  no extra draw. The beacon of the selected home is not drawn: the lantern stands there instead.
- **Lantern** — `front/src/designs/atlas/lib/reveal.ts`: DOM, `map.project()`-anchored, one at a
  time, rising 400 ms from the roof with a ground shadow and a clickable target that opens the
  home's record (`atlas:reveal-activate` → the workspace focuses its Open-listing action).
- **Card** — DOM, anchored above the lantern's light and clamped inside the map's padding (the
  safe area the panels leave free), never the window. Photograph + price + beds + area + the open
  link. The photograph is created on `show()` only (`loading="lazy"`, `decoding="async"`, 560×380
  slot), so nothing of the reveal is fetched before the reveal. On a phone the card docks into the
  reading sheet and the lantern stays in the map.
- **Wiring** — settle (`final` / `arrival-settled` / `moveend`) reveals; travel, a selection
  change, the home leaving the safe area (80 px) and Escape fold it. The fold is back to beacons,
  not a blank map. A deep link arrives revealed (the workspace now sends the selection before the
  pose, so the map knows the home when the camera settles). The active journey pin hides under the
  reveal (`html[data-design="atlas"] .cw[data-reveal] .cw__pin--active`).

## The switch

`?reveal=off` restores today's behaviour exactly: no beacon layer, no lantern, no card, no
feature-state paint, `__atlasMap.reveal` is `{ on: false }`. It is read once at boot
(`map-client.ts`, `REVEAL`/`REVEAL_PAGE`), and the reveal is also workspace-only
(`[data-workspace]` + the coast variant), so reading pages are untouched. The 04 reference still
in this folder is captured with the switch off.

## V.8 — the walk, measured

1440×900 page, `.ca-map` 1440×833, one wheel step per row. `settle→DOM` is
`state.shownAt − state.settledAt`; the card is inserted synchronously at the settle and its unfold
is the stylesheet's `transition-delay: 90 ms` + `duration: 240 ms` (no JS timer to be postponed).

| listing | settle→DOM | unfold end | frame interval | beacons | card in viewport | card in safe area |
|---|---|---|---|---|---|---|
| the-curve | 8 ms | 3002 ms | 1750 ms | 12 | yes | yes |
| casa-chichil | 4 ms | 3385 ms | 13 ms | 6 | yes | yes |
| hermitage-keej-tulum | 7 ms | 3362 ms | 152 ms | 9 | yes | yes |

The V.8 criterion is **≤ 700 ms to visible**, and the DOM path is 4–8 ms on every listing. The
`unfold end` column is wall clock, and on this box it includes waiting for the compositor: the
first settle's next frame took 1.75 s (SwiftShader, close pose), so a 330 ms transition cannot
finish sooner than that frame. `frameMs` is reported next to the DOM number so the two are never
confused.

## The rest of the acceptance

| check | result |
|---|---|
| exactly one hero / lantern / card per settled listing | 1 / 1 / 1 on all three rows |
| click on a beacon | `cheen-luum` selected *and* revealed; path `/explore` → `/explore`; 1 navigation before and after (no document load); URL gains `dev=cheen-luum`; one `atlas:select-property` event |
| deep link (`&dev=the-curve`) | arrives revealed, 1 card / 1 lantern / 1 lit hero, card in the safe area |
| Escape / leaving | 0 cards, 0 lanterns, 0 lit heroes, card and lantern gone from the DOM; 6 beacons remain; the selection is kept |
| phone 390×844 | card inside the sheet (`231–317` in a sheet at `177–785`), lantern bulb at y 49 in the map above it |
| console | 0 script errors, 0 media failures in this run |
| WebGL | 0 context losses across the run |

## Cost (against `f937c2a`)

Same walk, once with `?reveal=off` and once on, fresh context each time (so the cache cannot hide
a request). Draw calls are the median of three rendered frames at rest.

| item | `?reveal=off` | reveal on | delta |
|---|---|---|---|
| style layers (`style._order`) | 79 | 80 | **+1** |
| sources | 11 | 11 | **0** |
| draw calls at rest | 440 | 441 | **+1** |
| card photograph | — | 29 008 B transfer / 28 708 B encoded (**28.3 KB**) | fetched after the settle |
| beacon geometry | — | procedural shader, **0 image bytes** | |
| map data assets over the whole walk | 15 | 15 | **0 added** |
| label glyph pages | — | +1 (`glyphs/costa-mono/0-255.pbf`) | labels at the settled pose |

- The halo and the outline are feature-state paint on existing layers, so the selection itself
  adds **0 draws**; the desaturation is a uniform in the R1 lens composite, so it adds **0 draws**
  and no CSS filter on the canvas. The budget of "≤ +2 draws" is used by the beacons alone (+1).
- Nothing is fetched until the reveal: the card's photograph is the only non-map request that
  starts after the settle (verified by URL and start time), and no source was added.
- The settled repaint (the feature-state change needs one frame) lets MapLibre fetch the settled
  pose's own tile ranges — 43 requests after `settledAt` in this run. They are the camera's, not
  the reveal's: the whole walk fetches the **same 15 map data assets** with the switch off, and
  the only page the reveal's frame adds is one label glyph range. The beacons have no data of
  their own — they are drawn from coordinates the catalogue already shipped.
- The photograph's file is 285×380: the fixture hero is portrait and the dev image service does
  not upscale into the 560×380 request, so the card crops it with `object-fit: cover`. At 2× it
  is 28.3 KB, well under the 120 KB ceiling.

## Stills

All captured by the verifier into this folder:

| file | what |
|---|---|
| `desktop-reveal.png` | the first settled home revealed, full page |
| `desktop-reveal-map.png` | the same frame cropped to `.ca-map`: lantern, card, lit roof, beacons, quiet town |
| `click-reveal.png` | a beacon clicked: the same reveal on another home, no navigation |
| `fold-back.png` | Escape: the card and lantern gone, the beacons back, the home still selected |
| `deep-link.png` | `&dev=the-curve` arriving revealed |
| `phone-reveal.png` | 390×844: card docked in the sheet, lantern in the map |
| `live-desktop.png` | the deployed test tenant, day 12:30, desktop |
| `live-phone.png` | the deployed test tenant, phone: docked card, lantern clear of the header |
| `04-card-hidden.png` | the compare script's close pose with `?reveal=off` — the frame for the four art poses |

`json/verify.json` carries every number above (and per-check rows); `json/cost.json`,
`json/click.json`, `json/fold.json`, `json/deep-link.json`, `json/phone.json`,
`json/pose-04.json` and `json/live.json` (the deployed tenant, 7/7) are the same measurements per
section.

## Decisions worth knowing

- **Desaturation lives in the lens pass** (`miniature-layer.mjs`: `u_spot` = the home in uv,
  `u_veil` = 0.15). It therefore only runs when the lens runs (pitch ≥ 30 with the miniature on,
  `?miniature=off` disables both). A CSS `filter` on the canvas was rejected: it would desaturate
  the card's own pixels and cannot keep the lit area coloured.
- **The beacon is a custom layer, not a symbol layer.** The +4 draws of the symbol layer were
  measured, not assumed; the custom layer is +1 and does not need a generated image (0 bytes).
  It is inserted before `atlas-miniature`, so the lens samples it.
- **The beacon hit test is screen space.** A custom layer is not queryable, so a click is matched
  against the same stem box the shader draws (`beaconMetrics`). The roof's dot keeps the existing
  listing handler; the stem above it belongs to the beacon. One click, one selection.
- **The phone's safe area ends at the sheet's top edge** (`workspace.ts`, `measure()`). The
  reading sheet extends below the map and its height includes content the map never sees, so a
  height-based reservation left a 32 px band at the header and put the selected home on the top
  edge, its lantern behind the header. The padding is now measured from the map canvas to the
  sheet's top (96 px of free band reserved, capped by the canvas), and a ResizeObserver on
  `[data-context]` re-measures when the sheet opens or resizes. On a 390×844 phone the home sits
  at y 173.8 in the 59–236 map band and the bulb spans 86–112, both clear of the header and the
  sheet.
- **The card is inserted synchronously at the settle** and animated by CSS; there is no timer
  between the camera settling and the card being in the layout.
- **Escape folds the reveal first**, and only a second Escape closes the record (workspace
  keydown). The lantern is also its own way in: it opens the record and focuses the listing link.
- Reduced motion skips the rise and the unfold (`reveal.ts` `reduced()`), consistent with the
  pins and the journey.

## Known follow-up (not fixed in this round)

`webglcontextrestored` does not bring custom layers back: MapLibre restores its style without the
custom layers, so after a context loss the beacons (and the canopy, the shadows and the lens) are
absent until the style reloads. This is the same failure the sea round recorded in
`docs/evidence/atlas-sea/README.md`; R7 inherits it and does not fix it, per the brief. The
verifier launches with `--disable-gpu-watchdog` and saw 0 losses in this run.

## On test

Front **`4c73c0aa298c`** (built from `43e62af`) was released to `wh-test-adapter-emdash` on
13 Dec: `release-front.mjs` then `update-sites.mjs --release 2ec18d13a7ed --set-front
4c73c0aa298c`, 31.9 s, `x-wh-front: 4c73c0aa298c`. The first browser read found the map dead —
every `/atlas-map/857163f0c0d1/*` request answered 404 — because that set (R6's recoloured land
cover) had never been uploaded to the shared `wh-atlas-map` bucket. Dev serves the set from the
local directory, so the gap was invisible until the front was on a tenant. The set was uploaded
with `upload_set.sh 857163f0c0d1 …` (18 files, each read back by sha256) and the same front then
booted; no re-release was needed. **A front release must check its named set is published first.**

Front **`6445f8180384`** (built from `11ec79e`, the phone safe area) is the current test release.
The deep-link check passes **7/7** on desktop 1440×900 and phone 390×844: it arrives revealed at
`the-curve` with one card, one lantern and one lit hero (12 beacons); the desktop card sits at
376–664 × 177–435 inside the safe area 18–1022 × 143–874; the phone card is docked in the sheet
at 10–370 × 290–376 with the lantern bulb at 86–112, clear of the header (59) and the sheet (236)
— before the phone-band fix the bulb was 49–75, half behind the header. No script errors and no
5xx on either viewport; the only 4xx is the browser's own `/favicon.ico` probe (the head links
`/_front/favicon.svg`, which answers 200).

`front/scripts/atlas-map/verify-published.mjs <origin>` checks the set: it reads
`map-assets.json` and asks the site for all 18 files. It reports 18/18 at that origin.

## Re-running

The dev server needs the catalogue token and the shared map-asset set (the trees/roofmesh files
are not in `hp-atlas-living/.map-assets`; without them the map does not activate):

```bash
cd front
WH_DEV_SITE=https://wh-test-adapter-emdash.weareheadless.site \
WH_DEV_TOKEN=/home/admin/.config/costa-atlas/emdash-wh-test-adapter-emdash.token \
WH_DEV_TITLE="Costa Atlas" WH_DEV_TAGLINE="Riviera Maya, measured." \
WH_DEV_ASSETS=/home/admin/.cache/opencode-tmp/opencode/street-assets \
WH_DEV_POI=/home/admin/.cache/opencode-tmp/opencode/street-assets/poi \
npx astro dev --ignore-lock --host 127.0.0.1 --port 4348 \
  --config scripts/atlas-dev/atlas.dev.config.mjs
```

Then, from the repo root: `xvfb-run -a node scripts/verify-reveal.mjs` (about 25–35 minutes on
this box; one Chromium at a time). `astro check` is at the 1044-error baseline, `npm run build` is
clean.

## Environment

Headed Chromium on SwiftShader, 1440×900 (phone 390×844), `--disable-gpu-watchdog` for the
captures. This shared box paints the close pose slowly (the first reveal's frame interval was
1.75 s; later frames 13–152 ms), which is why V.8 reports the DOM latency and the frame interval
separately rather than claiming a painted deadline the machine cannot keep.
