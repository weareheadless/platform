# First light

A prototype of the atlas map as a Caribbean morning, and a second material study of the same
map as a luminous architectural model. Not a release: the stills, the numbers and the method
are here so the look can be judged and priced before it is shipped.

Everything was produced in the worktree `/home/admin/hp-atlas-living-light` on branch
`feat/first-light`, served only on port 4348. The main checkout, the live site and the map
bucket were not touched.

## The thesis

The shipped map is accurate but every surface has equal weight: the ground is a pale wash, the
town is tan, the sea is a flat band, and the light follows the camera. The image to make is
**first light over the Caribbean**: a limestone town in a dark textured jungle, on a luminous
sea, under a pale warm sky. A dark mass (jungle), a bright mass (town), a luminous plane (sea),
one coral subject. The town is the only bright thing in the frame; the light is a property of
the ground, not of the lens.

The changes that carry that thesis:

| | shipped | first light |
|---|---|---|
| light anchor | `viewport` (rotates with the camera) | `map` (one sun in the world) |
| sun | azimuth 140°, 35° up | azimuth 110° (ESE), 20° up |
| light colour / intensity | `#fff6ea` / 0.56 | `#ffebd2` / 0.38 |
| mesh shade | none: a face turned from the sun went dark | cool sky fill (`#aec4e0`, 0.78) + wrap lighting |
| canopy | pale WorldCover green | dark greens + darkened grain |
| sea | one `fill-color` | depth ramp + warm sun path (screen pass) |
| sky | pale grey-blue | pale blue above, peach at the horizon |
| ground shade | 35° bake, faded out above 20° bearing | 20° bake, no bearing fade (world-fixed sun) |

## The sun, exactly

One sun, fixed in the world. MapLibre packs `light.position` as `[radial, azimuth, polar]`:

```ts
{ anchor: "map", color: "#ffebd2", intensity: 0.38, position: [1.3, 110, 70] }
```

- **azimuth 110°** clockwise from north — east-south-east, sunrise over the sea.
- **polar 70°** = **elevation 20°** above the horizon.
- **shadow azimuth 290°** — west-north-west, inland from a sunrise sun.
- **shadow length 2.75 h** at the drawn height (`1 / tan 20°`), against 1.43 h for the old
  35° bake.
- The same vector is in `COAST_LIGHT` (`roofmesh-layer.mjs`), the style's `light` block
  (`map-client.ts`) and the bake (`tools/bakelight/bake_light.py`). The style's intensity is
  the same number; its shader has no sky fill, which is why the mesh carries the cool term.

The mesh shader was the known failure: a map-anchored light with no ambient darkened the whole
town brown. It now computes a **sky fill** for faces turned from the sun:

```glsl
float wrap   = clamp((dot(n, L) + 0.18) / 1.18, 0.0, 1.0); // soft terminator
vec3 sunlit  = (col + 0.03) * d * u_lightcolor;            // warm, as the style
vec3 shade   = (col + 0.02) * u_skyfill * u_skycolor;      // cool sky, never black
vec3 c       = mix(shade, sunlit, wrap);
```

`u_skyfill = 0.78`, `u_skycolor = #aec4e0`. A flat roof at 20° elevation receives
`d = 1 - 0.38 + 0.38·sin 20° ≈ 0.75`, a sun-facing slope 1.0, and a slope turned from the sun
the sky term — so a roof plane reads at every bearing, not only when the camera happens to face
the old viewport sun. Gable ends and pitched slopes take the same term.

## The stills

At `/explore?city=tulum&hood=aldea%20zama`, UI hidden with the brief's selector, 1440×900,
2× supersampling + grain. `before/` is the shipped light; `after/` is this branch.

| still | pose | what it shows |
|---|---|---|
| `after/home.jpg` | at a home, pitch 70°, z16.4 | the town as the bright mass, a dark green jungle, long shade bands on the ground, a warm sea path at the top |
| `after/midleg.jpg` | mid-leg, pitch 78°, z15.74 | the walk band: the same light, the sea and sky both in frame |
| `after/z16.3.jpg` | z16.3, pitch 70°, bearing 100.7° | roof planes, walls, long shadows, the sun path; the closest to the owner's reference image |
| `after/z17.5.jpg` | z17.5, pitch 70° | roof detail and window openings hold at the home camera; long shadows are clearest here |
| `after/sea.jpg` | z16, pitch 78°, bearing 100° | the sea/sky still: pale blue above, peach at the horizon, a warm path on the water |

Before/after pairs are the same camera and the same tiles for `home`, `midleg`, `z16.3` and
`sea`; `z17.5` is z17.0 in `before/` (the product's 17 ceiling) and z17.5 in `after/` (the
capture raises the ceiling to 18), so it is a roof-detail check rather than a like-for-like
pair. `metrics.json` in each folder records every pose. Side-by-side: `compare-*.jpg`.
The most useful pair is `z16.3` and `home`.

What the stills actually show, honestly: the town is brighter and warmer than the shipped
frame, the jungle is a dark textured mass, the sea has a sun path and a depth ramp instead of
one flat turquoise value, and the long shadows read as dark cool bands under the buildings.
The shade is still a dark blue-green rather than a pure blue, because it is blended over a
green ground; the style's walls still shade warm-grey, because MapLibre's fill-extrusion shader
has no sky-fill term (only the mesh and the ground shade can be cooled). The sea path is a
screen-space glow, not a specular BRDF: it is warm and narrow, but it does not sparkle.

## Shadows: method and cost

The prototype bake is a **raster mask** from the same heights archive the volumes are drawn
from, not vector shadow geometry. `tools/bakelight/bake_light.py` was extended with
`--azimuth`, `--elevation`, `--bbox` and `--name`; the method is unchanged:

1. decode the z15 footprints with their heights;
2. rasterise a padded heightfield at 2× the tile's pixel size;
3. rotate so the shadow runs along +u, sweep once, `shadow = max(h − distance·tan 20°)`;
4. ambient occlusion from the same field (sky visibility, 8 azimuths);
5. one straight-alpha ink layer in a cool blue (`rgb(10, 36, 50)`), blurred 0.9 px and
   quantised to 12 levels, WebP.

The new sun changes the length, not the method: at 20° the shadow is **2.75 h** instead of
1.43 h, so the bake pads and sweeps roughly twice as far.

**Bake command** (the shipped defaults are untouched; `--first-light` selects the prototype's
stronger ink):

```sh
python3 tools/bakelight/bake_light.py \
  --out front/public/atlas-first-light/baked-light.pmtiles \
  --zooms 15,16,17 --azimuth 110 --elevation 20 --first-light \
  --bbox -87.472,20.186,-87.444,20.212 \
  --name "Riviera Maya first light (prototype, Aldea Zama)"
```

**Prototype asset** — `/front/public/atlas-first-light/baked-light.pmtiles`:

| | |
|---|---|
| window | Aldea Zama, `-87.472,20.186 … -87.444,20.212` (8.4 km²) |
| zooms | z15 (44 tiles) + z16 (95) + z17 (251) = 390 tiles |
| bytes | **2,328,760 B (2.2 MB)** |
| tile p95 | 16.9 KB (z15), 17.1 KB (z16), 14.6 KB (z17) |
| bake time | **448 s** serial on this box |
| sun | azimuth 110°, elevation 20° |
| layer | `first-light-shade`, fades in 14.6→15.2, `raster-opacity` 1 in landscape, 0.55 in model |
| shipped 35° bake | hidden (`visibility: none`) in this build — a mismatched ground shadow is worse than none |

It is a **local file** under `front/public`, served by the dev server; it is not in the map
bucket, not content-addressed, and only this branch names it.

**Production path and cost.** The prototype covers 8.4 km² at z15–17, at ~0.28 MB/km². A
whole-corridor z16+17 archive would be tens of MB (the mapped Tulum–Playa–Cancún coast is
hundreds of km², and only built-up tiles carry shade), so the production bake should not be a
straight extension. Two cheaper paths are open: (a) rebake the existing **z11–15** archive at
20° (the same 2,756 tiles, ~1.9× the shadow reach; expect ~6–8 MB, a modest increase on the
current 3.94 MB) and overzoom at z16+; the shade is then soft at home zoom but still long, and
the whole cost is one archive swap; (b) bake **z16 only** over the settlement mask (the
built-up classes, not jungle or sea) and overzoom at z17. The prototype proves the look; it
does not prove a full-corpus bake.

## The model-material variant

`?look=model` (with `?enhance=ss,grain,bloom`) is the same map, the same fixed sun, the same
bake, drawn as a luminous architectural model: bone volumes, a dark ink field, black-glass
sea, light road lines, a thin warm edge on the footprints, the existing bloom layer at a
restrained 0.12. The UI, the type, the coral pins and the photography are untouched.

Stills: `model/midleg.jpg` and `model/z16.3.jpg` (the same poses as the landscape stills), plus
`model/home.jpg`, `model/z17.5.jpg`, `model/sea.jpg` and a bloom pair
`model/z16.3-bloom-off.jpg` / `model/z16.3-bloom-on.jpg`.

What it does:

- **Town**: the measured roof/wall ramps are kept, never blown to white. A thin warm
  `buildings-edge` line (1.1 px, 0.9 opacity) gives the silhouettes their rim.
- **Ground**: the WorldCover raster is switched off, so no bright land class survives. The
  earth fill is near-black; the three vector greens and their `fill-pattern` images are dark;
  the canopy grain is a very dark mottle. Roads become thin ivory lines with the casings
  dropped into the field.
- **Plinth**: a slate disc in world coordinates under the town. This is the one addition not
  in the brief. It exists because a shadow cannot be seen on a near-black jungle: the disc is
  the plane where the long shade reads, and it makes the town sit on a model base. Its hard
  circular edge is visible at the frame corners; a production version would use the built-up
  polygon or a baked base.
- **Sea**: `#0a2028` black glass, a thin luminous far edge and a warm specular path from the
  same sea pass in its `model` palette.
- **Sky**: dark blue-black above, a pale band at the horizon.

**Verdict.** The model variant reads more distinctive and more expensive: it makes the town
an object, and the coral pin and the ivory type finally have a dark field to sit on. The
landscape still reads better as *first light over the Caribbean*: it has atmosphere, a real
sky, a sea with a horizon and a town that belongs to the ground. The model loses the sense of
place — the landcover evidence is gone, the plinth is an invented base, and the long shadows
survive only on the plinth, not in the jungle. If the product wants a signature skin, the model
is the stronger identity; if the brief is the owner's first-light image, the landscape is the
one to pursue. They are not the same product, and the model should not replace the landscape
on the strength of these stills.

**Bloom cost.** The existing bloom layer is off by default and was enabled only in the model
run at `strength 0.12`, `threshold 0.72`, `downscale 4`. Measured on one settled repaint at
z16.3: **+2 draw calls** and **+4 triangles**; it copies the 2880×1666 frame and builds a
720×416 glow, then one 16-tap upsample. It does not sample labels (it is inserted before the
first symbol layer), and the roofs do not blow out: `z16.3-bloom-on.jpg` is visually the same
town as `z16.3-bloom-off.jpg`, with only the very brightest roof faces lifted. The model's
real extra cost is the **plinth: ~124 draw calls at z16.3** (745 with the plinth vs 621
without in the isolated run, bloom off; the final capture is 744 vs 621). That is the number to
fix before shipping the model look — bake the base into the shade asset, or draw it as one
custom quad.

## Numbers

Measured at z16.3, pitch 70°, bearing 100.68°, 1440×900 CSS at 2× (2880×1666 device), one
settled frame, WebGL draw calls and triangles patched at the context.

| | draws / frame | triangles / frame | mesh |
|---|---|---|---|
| shipped light (`before/`) | 550 | 1,035,592 | — |
| first light (`after/`) | **608** | **1,035,708** | 35 draws, 61,858 tris, 660,786 B fetched |
| model, bloom off | 744 | 1,036,025 | same mesh |
| model, bloom on | **746** | **1,036,029** | same mesh |

The +58 landscape draws over the shipped light are the **first-light shade raster** (about 50
visible raster tiles) and the sea pass (1), plus tile LOD; MapLibre draws one quad per raster
tile, not one per asset. The sea pass adds **1
draw and one full-resolution colour copy per settled frame**, ~4.8 Mpx of fill; it is skipped
while a flight or walk is travelling, so it cannot slow the entry film. Triangles are
unchanged apart from the model's plinth (~321).

- **Idle renders after settle: 0 draws, 0 triangles over 2 s** (both looks).
- **Page errors: none.** Some runs log one console `Failed to load resource: 404`; a response
  listener did not reproduce it, and no map asset, style, shader or font failed. It is a site
  image/route, not the map.
- **Entry film** (`entry-film.json`): 50 samples with `descending: true`, zoom **9.1 →
  16.283**, settles at z15.35/pitch 56, no page errors. The walk band and the home pose are
  unchanged (`before/` and `after/` poses are identical).
- **Tests**: `node scripts/test-atlas-journey.mjs` → **0**, 3,675 assertions;
  `node scripts/test-atlas-arrival.mjs` → **0** (22.8 s, close pass z16.28/pitch 60);
  `verify-atlas-workspace.mjs http://127.0.0.1:4348` → **11 workspace checks passed**, exit 0
  on the final clean run. (One intermediate rerun hit the test's journey-flight frame-sampler
  flake — `0 of 1 travelling frames` on this shared software renderer; the same check passed on
  the runs either side. It is recorded rather than hidden.)

## What is not done

- The first-light shade asset covers **Aldea Zama only**, z15–17. Outside that window the old
  35° bake is hidden, so there is no ground shade; a production build must rebake the corridor.
- The full-corridor bake cost is estimated, not measured (see above).
- The style's fill-extruded **walls** still shade with MapLibre's own formula: no sky fill, so
  a wall turned from the sun is a warm-grey tan rather than blue. The mesh and the ground
  shade are cool; the walls are not. A custom wall pass or an engine change is the next lever.
- The sea is a **screen-space pass**, not bathymetry. It detects water by colour, is restricted
  below the geometric horizon, and is skipped during flights. It has no waves, no glitter and
  no sun disk; the sky has a horizon band, not a sun.
- The model's plinth is a **circular invention** with a visible edge and a 124-draw cost; it is
  a prototype device, not a production layer.
- z17.5 needs `map.setMaxZoom(18)` in the capture; the product's ceiling is 17, so the z17.5
  still is an overzoom check, not a shipped camera.
- The model hides the WorldCover raster, so it gives up the land-cover evidence the landscape
  keeps. That is the trade, stated rather than hidden.
- No phone stills: full-viewport phone WebGL screenshots drop the canvas on this box; the
  brief's stills are desktop. The 70/78 walk band and the film are the same as the shipped
  build.

## Files

Changed:

- `front/src/designs/atlas/lib/roofmesh-layer.mjs` — map-anchored `COAST_LIGHT`, sky-fill and
  wrap term, `u_skycolor` / `u_skyfill`, `sky` option.
- `front/src/designs/atlas/lib/map-client.ts` — style light and sky, dark canopy palette and
  grain, first-light shade source/layer, sea layer creation and API, model look and plinth,
  baked-light fade removed, sea enabled only at rest.
- `front/src/designs/atlas/lib/sea-layer.mjs` — **new**: the framebuffer sea pass, landscape
  and model palettes, stats.
- `tools/bakelight/bake_light.py` — `--azimuth`, `--elevation`, `--bbox`, `--name`; stronger
  ink for the prototype; no change to the shipped defaults.
- `scripts/capture-first-light.mjs` — **new**: the five poses for both looks, draw/triangle/
  idle numbers, bloom pair.
- `scripts/probe-first-light-entry.mjs` — **new**: the region-entry film trace.
- `front/public/atlas-first-light/baked-light.pmtiles` — **new prototype asset** (2.2 MB,
  390 tiles, not published).
- `docs/evidence/atlas-first-light/` — this README, `before/`, `after/`, `model/`,
  `entry-film.json`, `entry-film-mid.jpg`.

Read-only references used: `/home/admin/atlas-live-check/light-look.mjs` (adapted into
`scripts/capture-first-light.mjs`), `scripts/capture-atlas-walk-tilt.mjs` (the walk band and
horizon method), `docs/BAKED_LIGHT.md`, `docs/ROOF_PALETTE.md`.
