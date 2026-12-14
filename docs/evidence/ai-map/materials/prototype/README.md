# AI material kit — runtime prototype (`?materials=on`, v2)

Default-off, reversible A/B prototype on the coast model look. Off = the shipped
map runs its original shaders, layer list and clock with no `/atlas-materials/`
or `canopy-mat` request. On = the v2 material kit
(`front/public/atlas-materials/ddd62d6449a6/`, hash `ddd62d6449a6`) is applied to
the existing geometry, the textured canopy ground archive is added, and the C
cinematic daylight calibration (`clock.mjs` `CINEMATIC_DAY`) is blended in by
sun elevation. Night keeps the approved R9 palette.

v1 evidence (the rejected first pass, kit `b1343acf10de`) stays in this
directory: `day-off.png`, `day-on.png`, `night-off.png`, `night-on.png`,
`run.json`. v2 evidence is in `v2/`.

## What the flag does (v2)

- **Walls**: `fill-extrusion-pattern` overlay `atlas-mat-walls` above
  `buildings-wall`, using the v2 `wall-detail.webp` (black/white RGB, alpha is
  the signed perturbation; v2 adds a deterministic tileable weathering field).
  Opacity is clock-graded: `1.0 - 0.7 * night` (1.0 day, 0.3 night), so the
  night town stays dark.
- **Roof caps**: `fill-extrusion-pattern` overlay `atlas-mat-roofs` below
  `roof-rim` (above `buildings`), using v2 `roof-detail.webp`, same opacity
  rule.
- **Pitched roofs**: `roofmesh-layer.mjs` samples `roof-detail.webp` with
  world-anchored UVs (18 m repeat, gables use horizontal distance + height),
  multiplying the roof ramp before lighting at `strength: 1.1`. A roof-only
  neutral value scale (`u_roofScale`, 0.97 day → 1.0 night) mildly shades roof
  planes without changing hue or walls. No extra draw.
- **Canopy crowns**: `trees-layer.mjs` samples v2 `canopy-foliage.webp` on
  crown-local sway-independent UVs (12 m repeat), normalised by sheet mean RGB
  `[105.18, 162.06, 29.77]`, `strength: 0.9`, widened detail clamp. Trunks and
  the contact quad keep the flat palette. No extra draw.
- **Canopy ground material**: a content-addressed raster PMTiles source
  `canopy-mat` (`/atlas-map/9a6eb0770083/canopy-mat.pmtiles`, 10.69 MB, 715
  tiles z13/z14; builder `tools/canopy-material/`) painted under the 3D crowns
  and graded by the clock: day opacity 0.94, brightness max 1.0, contrast 0.16,
  saturation −0.16; night fades to opacity 0.36, brightness max 0.34,
  contrast 0.18, saturation −0.53. One extra raster layer (+1 layer when on).
- **C cinematic daylight (sea + sky focus)**: `clockPalette(..., { cinematic:
  MATERIALS })` blends `CINEMATIC_DAY` in by sun elevation
  (`clamp((elev−4)/16)` smoothstep); night untouched. Sky/atmosphere: cyan-blue
  `skyColor #70afc6`, `horizonColor #4d97ae`, `fogColor #cadfe4`. Sea:
  `deep [0.10, 0.34, 0.47]`, `far [0.17, 0.50, 0.68]`, `warm [1.0, 0.86,
  0.68]`, `edge [0.54, 0.78, 0.88]`, `pathGain 0.72`, `horizonGain 1.0`,
  sparkle 1.35 — a deeper blue sea with a brighter sun path, cyan horizon line
  and a clear sky band instead of the cream haze. Town: paler tan walls
  (`#fff8e8`..`#7d5d47`), deeper shadows (alpha 0.40, AO 0.66), stronger sun
  light (0.40), roof mesh skylight 0.74 / desat 0.52, stronger crown contact
  (0.45); miniature grade tint `[1.045, 0.965, 0.845]`, exposure 1.12,
  contrast 1.36 around the 0.34 pivot, saturation 0.50, vignette 0.36.
- **Fail-soft**: a failed image fetch/decode or texture compile warns once and
  leaves the flat look; a 404 of `canopy-mat` costs only that raster.

## Measured, pose 01 close day / 03 night (Tulum, Aldea Zama)

Pose: centre `-87.4619, 20.1986`, z16.3, pitch 70, bearing 100.68; viewport
1440×900, `.ca-map` 1440×833, headed Chromium/SwiftShader under Xvfb,
`miniature=on&reveal=off`, date `2026-12-12`.

Full console clean apart from the pre-existing `/favicon.ico` 404 on every run
(1 error each); no `webglcontextlost`; no HTTP ≥400 besides the favicon.

| Run | mat/canopy requests | map layers | GL draws/render | renders/s |
| --- | --- | ---: | ---: | ---: |
| day-off | 0 | 78 | 546 | 0.56 |
| day-on | 13 (4 unique URLs: wall, roof ×2, canopy, canopy-mat ×9 ranges) | 81 (+3) | 602 | 0.56 |
| night-off | 0 | 78 | 587 | 0.56 |
| night-on | 13 (same 4 unique URLs) | 81 (+3) | 642 | 0.56 |

Added layers when on: `atlas-canopy-mat` (raster ground layer),
`atlas-mat-walls`, `atlas-mat-roofs`. Off requests zero `/atlas-materials/`
or `canopy-mat` bytes and leaves `materials` diagnostics inactive.

Transferred on the dev server (no cache): kit sheets 298,986 B (wall 61,916;
roof 143,004 = 2 GETs; canopy 94,066) + `canopy-mat` range requests 135,720 B
over 9 requests = 434,706 B per on run; the kit's full kit bytes are 251,936 B
(ground sheet unused). `canopy-mat.pmtiles` itself is 10,694,373 B in R2 /
the asset mirror.

Day grade vs the C reference (same masks, full-frame stats in
`v2/run.json`/`compare`):

| Region | C lum / std / sat | off lum / std / sat | on lum / std / sat |
| --- | --- | --- | --- |
| full frame | 92.5 / 49.0 / .40 | 113.3 / 44.8 / .36 | 89.8 / 45.9 / .42 |
| buildings | 102.6 / 48.6 / .40 | 130.2 / 43.4 / .34 | 105.6 / 47.1 / .38 |
| ground | 89.8 / 47.3 / .40 | 109.7 / 41.1 / .37 | 88.5 / 45.9 / .42 |
| sea | 125.4 / 38.1 / .42 | 148.6 / 19.3 / .45 | 122.1 / 26.4 / .39 |

Mean absolute PNG difference day off→on: **27.10/255** (p95 61.3, 94.4% of
pixels differ by >5), versus v1's 2.72/255. Day-on building mean RGB
`(120.0, 104.0, 80.0)` vs C `(118.2, 101.0, 72.0)`; ground `(87.6, 90.7, 69.1)`
vs C `(93.4, 90.8, 68.5)`; sea `(91.4, 128.9, 145.7)` vs C `(92.0, 133.8,
141.1)`; full frame `(87.9, 92.2, 72.0)` vs C `(94.5, 93.9, 72.9)`. Two off
captures differ by ~3.2/255 because the ambient sea/canopy clock is live; the
art delta is an order of magnitude above that noise floor. The owner's second
look asked to push the sea and sky further; that's the calibration recorded
above (cyan-blue sky band, deeper blue sea with brighter path and horizon
line). Night captures were taken with the same night parameters (the nocturnal
keys did not change when the daytime sea/sky were pushed).

Night: `night-off` vs `night-on` mean absolute diff 1.41/255; mean luminance
41.9 → 41.9 (R9 night preserved). On-night layers are faded/desaturated by the
clock: canopy-mat opacity 0.36 / brightness max 0.34 / saturation −0.53,
pattern overlays opacity 0.30, roofScale 1.0.

## Files

- `v2/day-off.png`, `v2/day-on.png`, `v2/night-off.png`, `v2/night-on.png` —
  full frames (1440×833 `.ca-map`).
- `v2/review-*.jpg` — paired C / off / on panels.
- `v2/run.json` — camera, URLs, console, layer list, requests, bytes, material
  diagnostics, file hashes.
- `kit-v2-preview.jpg`, `kit-v2-tile-preview.jpg` — tiled kit sheets.
- v1 frames and `run.json` as above.

## Re-run

Dev server on `:4348` (see `docs/evidence/atlas-reveal/README.md`) with
`WH_DEV_ASSETS` pointing at the map asset mirror containing
`9a6eb0770083/canopy-mat.pmtiles`, then a headed Playwright capture of
`/explore?city=tulum&hood=aldea%20zama&t=12:30&date=2026-12-12&miniature=on&reveal=off&materials=on`
(and `materials=off`, plus `t=21:00` for night). Runtime diagnostics are on
`window.__atlasMap.materials`.

## Build

`cd front && npm run build` passes. `astro check` reports only pre-existing
errors; none in the touched files.
