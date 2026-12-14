# AI material kit — runtime prototype (`?materials=on`)

Default-off, reversible A/B prototype on the coast model look. Off = the shipped
map runs its original shaders and layer list, with no `/atlas-materials/`
request. On = three material sheets from the kit
(`front/public/atlas-materials/b1343acf10de/`, hash `b1343acf10de`) are applied
to the existing geometry; no palette, day/night clock or new geometry changes.

## What the flag does

- **Walls**: `fill-extrusion-pattern` overlay `atlas-mat-walls` above
  `buildings-wall`, using `wall-detail.webp` (black/white RGB, alpha perturbs
  the already-coloured wall). 94% opacity, `pixelRatio: 4`.
- **Roof caps**: `fill-extrusion-pattern` overlay `atlas-mat-roofs` below
  `roof-rim` (above `buildings`), using `roof-detail.webp`, same settings.
- **Pitched roofs**: `roofmesh-layer.mjs` samples `roof-detail.webp` with
  world-anchored UVs (7 m repeat, gables use horizontal distance + height),
  multiplying the roof ramp before lighting at `strength: 1.4`. No extra draw.
- **Canopy**: `trees-layer.mjs` samples `canopy-foliage.webp` on crown-local,
  sway-independent UVs (6 m repeat), normalised by the sheet mean RGB
  `[105.23, 162.1, 29.42]`, `strength: 0.7`. Trunks and the contact quad keep
  the flat palette. No extra draw.
- **Fail-soft**: a failed image fetch/decode warns once and leaves the flat
  look; the map stays usable.

Alpha note: the generated wall/roof detail is smooth, so the kit's alpha
envelope (wall max 0.118, roof max 0.212) is rescaled once in the browser to
the target 0.35 / 0.30 before `addImage` (×2.975 / ×1.417, RGB remains pure
black/white). The roof sheet is fetched twice (pattern image + roof shader
texture); all three sheets total 207,910 bytes in the manifest, 260,936 bytes
transferred on the dev server (4 GETs, no cache there).

`ground-sand.webp` is in the kit for a later ground round and is not requested
by this prototype.

## Measured, pose 01 close day / 03 night (Tulum, Aldea Zama)

Pose: centre `-87.4619, 20.1986`, z16.3, pitch 70, bearing 100.68; viewport
1440×900, `.ca-map` 1440×833, headed Chromium/SwiftShader, `miniature=on&reveal=off`.
Full console clean (only the pre-existing `/favicon.ico` 404 on day-off), no
`webglcontextlost`.

| Run | mat requests | map layers | GL draws/render | roofmesh draws | trees draws | errors |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| day-off | 0 | 78 | 547 | 55 | 1 | 0 |
| day-on | 4 (3 unique) | 80 | 595 | 55 | 1 | 0 |
| night-off | 0 | 78 | 587 | — | — | 0 |
| night-on | 4 (3 unique) | 80 | 635 | — | — | 0 |

Mean absolute PNG diff off→on: day 2.72/255, night 0.77/255. Night mean
luminance 41.23 → 41.26 (R9 night preserved). Inspected at 1:1: plaster mottling
on walls, concrete grain on flat and pitched roofs, foliage variation in the
canopy; no black boxes, no hue shift, palettes read the same; day and night
both intact.

## Files

- `day-off.png`, `day-on.png`, `night-off.png`, `night-on.png` — full frames.
- `*-crop.png`, `*-crop2x.png` — 1:1 / 2× crops for grain scale.
- `review-day-full.jpg`, `review-night-full.jpg` — paired control/candidate.
- `review-day-crop.jpg`, `review-night-crop.jpg` — paired 1:1 crops.
- `run.json` — camera, URLs, console, layer list, requests, bytes, material
  diagnostics, file hashes.

## Re-run

Dev server on `:4348` (see `docs/evidence/atlas-reveal/README.md`), then a
headed Playwright capture of
`/explore?city=tulum&hood=aldea%20zama&t=12:30&date=2026-12-12&miniature=on&reveal=off&materials=on`
(and `materials=off`, plus `t=21:00` for night). Runtime diagnostics are on
`window.__atlasMap.materials`.

## Build

`cd front && npm run build` passes. `astro check` reports only pre-existing
errors; none in the touched files.
