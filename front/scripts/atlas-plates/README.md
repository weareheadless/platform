# Atlas plates

Server-rendered stills of the Atlas map, so a content page needs no MapLibre at runtime: it
shows one image and moves it with a CSS transform. The interactive Explorer keeps the live
map on its own page.

A plate is one fixed camera of the existing Atlas style, rendered in headless Chromium +
SwiftShader, then encoded as AVIF + WebP in three widths, with one metadata JSON beside it.

## Run

```bash
# from the repo root, with the shared map assets already at /home/admin/hp-atlas/.map-assets
node --experimental-strip-types front/scripts/atlas-plates/render.mjs --proof --twice
node --experimental-strip-types front/scripts/atlas-plates/render.mjs --all
node --experimental-strip-types front/scripts/atlas-plates/render.mjs --verify
```

`--catalogue <file>` reads a saved `{listings, places}` dump; without it the script fetches the
site's published rows using `WH_DEV_SITE` and `WH_DEV_TOKEN` (a token file), read-only.
`--assets <dir>` points at another copy of the map set (default `.map-assets` in the repo,
falling back to `/home/admin/hp-atlas/.map-assets`).
`--port` defaults to 4387: the preview on 4341 is never touched.

`--encode-only --from <set>` re-encodes the kept source PNGs at the current quality table
without rendering again (`sources/` lives under `/tmp/opencode/plates`).

## Cameras

| class | camera | size |
| --- | --- | --- |
| `coast` | the Explorer's coast: the town with the most points, `[lng − 0.06, lat − 0.08]`, pitch 57, bearing −18 | 2560×1440 |
| `town/<slug>` | the mean of the town's published listings that carry coordinates, z13.7, pitch 68, bearing −14 | 1600×1000 |
| `listing/<slug>` | the listing's own coordinates at the same city camera, z13.7, pitch 68, bearing −14 | 1600×1000 |

The coast is rendered at **z10.2, not 9.4**. At 2560 px the 9.4 camera spans 2.66°, but the
shared basemap extract is 1.9° wide (−88.5..−86.6), so the frame leaves 200–600 px of empty
basemap at the sides — the ivory void this set must not have. z10.2 is the same ground field
as the design's 1440-wide coast capture (1.5°) at 1.78× the pixels, and the ground reaches
every edge. The listing/town camera is z13.7 rather than the Explorer's z13 because the
heights layer's own minzoom is 13.2: at z13 a listing would show no building at all.

## Determinism

One fixed local time (`2026-12-07T12:30`, the same `?t=` the coast capture uses), the calm
marine default (wave height 0.3 m, period 6 s, from 90°, one fixed dot radius), no live clock,
no random, no animation, `fadeDuration: 0`, and a fresh page per plate. `--twice` renders each
plate twice and compares the **SHA-256 of the decoded pixels** — the screenshot and the final
AVIF — never the file bytes.

## Output

`front/public/atlas-plates/<set-hash>/`, content-addressed and immutable, the same manifest
shape as the existing `atlas-map` set:

```
manifest.json                     { base, hash, files: { path: { size, sha256, contentType } } }
plates/coast/coast/plate-2560.avif|webp, plate-1600…, plate-1024…, plate.json
plates/town/<slug>/plate-1600.avif|webp, plate-1000…, plate-640…, plate.json
plates/listing/<slug>/…            (only listings with coordinates)
plates/listing/<slug>/plate.json   (a listing without coordinates: { fallback: "town/<slug>" })
```

The set hash is the SHA-256 of every file's name, size and content hash, exactly like
`atlas-map`; a changed plate is a new path and an old hash is a 404. Nothing is uploaded.

This tree is the **render source** and is never shipped as-is. What the front serves is the
subset `plate-index.json` references, vendored under `front/vendor/atlas-plates/<set>/` and
packaged into `front/public/_front/atlas-plates/<set>/` by
`front/scripts/atlas-plates/build.mjs` at build time, so a page asks for
`/_front/atlas-plates/<set>/...`. Keep the render tree out of `front/public/` while building:
the front build refuses to run if it finds one there, because it would ship a second,
unverified copy at the old URL.

## Metadata

Each `plate.json` carries: `slug`, `class`, the camera read back from MapLibre (`center`,
`zoom`, `pitch`, `bearing`), pixel dimensions and the three widths, the `projection` (below),
the attribution string, the style commit and map-set hash, the fixed sun/sea values, the
content hash of the decoded largest width, and every file with its byte size.

**Projection.** A pitched camera is projective, not affine, so the exact lon/lat→pixel map is
the 3×3 `homography` (fitted by projecting a lon/lat grid with MapLibre itself; its residual
is reported, typically 0.03 px). The 6-number `affine` is the tangent at the camera centre —
exact where a listing's beam sits — with the radius inside which it stays within 2 px
(`validRadiusDeg`). An overlay that places beams should use the homography; one that only
needs a local linear map can use the affine and its stated radius.

## Budgets

Largest-width AVIF: coast ≤ 250 KB, town ≤ 140 KB, listing ≤ 120 KB; the whole set ≤ 45 MB.
`--verify` checks them and the ground/horizon/colour invariants on the coast plate.
