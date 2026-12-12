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

## From two model passes to the clock

The first model pass is now the **night state**: ink ground, black-glass sea, a bone town that
lights itself, warm windows. The second pass supplied the **day state**, and the owner's
material study supplied the correction: slate earth, dark-green canopy, deep-teal sea and the
bone town, not the green landscape wash. That slate day was the first shipped default; the
owner's Caribbean note has since returned the shipped day to the `before` palette, and the slate
day remains behind `?day=model` for reference. The old green day is `?day=landscape`. All are
samples of one material system, sampled by the sun's elevation in
`front/src/designs/atlas/lib/clock.mjs`.

The default URL follows the real clock at Tulum and ships the sunny Caribbean day; `?look=landscape`
is the old landscape look for the A/B, `?day=model` is the slate model day for reference, and
`?day=landscape` swaps only the day key for the old green day. `?t=HH:MM&date=YYYY-MM-DD` freezes
a moment for a still. The landscape look never calls the
clock; its first-light stills are unchanged. An A/B
capture at z16.3 and at the sea pose — HEAD's sea shader against the clock's — produced
byte-identical JPEGs (equal md5; `clock/landscape-ab/`).

### One celestial light

Tulum, 20.2110 N, 87.4657 W, America/Cancun (UTC-5, no daylight saving). The solar position is
NOAA's calculator; the moon is Meeus' low-precision series (the six largest longitude terms and
the phase angle), good to a few tenths of a degree. The page computes at load and again when it
becomes visible or the window regains focus. It never ticks a light, so a settled map stays at
zero idle renders. `window.__atlasClock` exposes the moment, source and light for the evidence.

The same azimuth, elevation, colour and intensity go to three places: MapLibre's light block
(the fill-extruded walls and caps), the roof mesh's `u_lightpos` / `u_lightcolor` uniforms, and
the sea path. The roof mesh's light is **not baked into vertices**: the mesh carries positions,
normals and archive values; the light is a uniform set per frame, so a runtime relight costs one
repaint and no geometry upload.

At night the moon is the directional source and its intensity scales with the illuminated
fraction (`0.05 + 0.10 × fraction`). When the moon is below the horizon or near-new, the source
becomes a dim warm overhead ambient; the emissive town and the windows carry the image. No moon
disc is drawn: the silver sea path and the cool roof rim imply it. The 2026-12-11 23:00 moon is
below the horizon at −31.9°, so that night is the ambient case; the owner's note calls it 3%,
this low-precision series computes 8.2% (sources for the date are 4–6%), and either way it is
the near-moonless case the brief asks for.

**Sun and moon table.** Times are local Tulum wall clock; phase is the illuminated fraction
(Dec 11 waxing crescent, Dec 24 effectively full at 98.2%).

| date | time | sun az° | sun el° | moon az° | moon el° | moon lit | source | state |
|---|---|---|---|---|---|---|---|---|
| 12-11 | 06:00 | 108.78 | −17.25 | 106.85 | −43.74 | 5.0% | ambient | night |
| 12-11 | 07:10 | 113.85 | −1.95 | 109.00 | −28.61 | 5.2% | ambient | sunset |
| 12-11 | 08:00 | 118.49 | 8.58 | 111.41 | −17.95 | 5.3% | sun | golden |
| 12-11 | 10:00 | 135.31 | 31.24 | 120.25 | 6.69 | 5.7% | sun | day |
| 12-11 | 12:30 | 175.57 | 46.63 | 141.17 | 32.98 | 6.1% | sun | day |
| 12-11 | 14:00 | 204.37 | 42.87 | 162.89 | 42.85 | 6.4% | sun | day |
| 12-11 | 16:00 | 230.44 | 25.42 | 198.95 | 42.62 | 6.8% | sun | day |
| 12-11 | 17:20 | 240.81 | 9.89 | 218.48 | 33.93 | 7.1% | sun | golden |
| 12-11 | 18:10 | 245.57 | −0.58 | 227.57 | 26.23 | 7.2% | moon | sunset |
| 12-11 | 19:00 | 249.43 | −11.42 | 234.71 | 17.44 | 7.4% | moon | dusk |
| 12-11 | 21:00 | 256.05 | −38.32 | 246.49 | −6.27 | 7.8% | ambient | night |
| 12-11 | 23:00 | 258.49 | −65.83 | 253.71 | −31.86 | 8.2% | ambient | night |
| 12-24 | 23:00 | 257.83 | −64.36 | 74.45 | 48.60 | 98.2% | moon | night |

**The light at each still.** Wall is MapLibre's single light (the fill-extrusions); mesh is the
roof-mesh shader. Intensity is the shader scalar, not a photometric value. The wall stays warm
after dark so the town holds its bone value; the mesh takes the silver moon when the moon is up.

| time | source | wall colour | wall I | mesh colour | mesh I |
|---|---|---|---|---|---|
| 06:00 | ambient | `#fff4e4` | 0.32 | `#fff4e4` | 0.34 |
| 07:10 | ambient | `#fff4e4` | 0.32 | `#fff4e4` | 0.34 |
| 08:00 | sun | `#ffe2c4` | 0.333 | `#ffe2c4` | 0.333 |
| 10:00 | sun | `#fffaf4` | 0.18 | `#fffaf4` | 0.18 |
| 12:30 | sun | `#fffaf4` | 0.18 | `#fffaf4` | 0.18 |
| 14:00 | sun | `#fffaf4` | 0.18 | `#fffaf4` | 0.18 |
| 16:00 | sun | `#fff7ee` | 0.194 | `#fff7ee` | 0.194 |
| 17:20 | sun | `#ffe2c4` | 0.34 | `#ffe2c4` | 0.34 |
| 18:10 | moon | `#fff4e4` | 0.32 | `#b9cbe8` | 0.06 |
| 19:00 | moon | `#fff4e4` | 0.32 | `#b9cbe8` | 0.06 |
| 21:00 | ambient | `#fff4e4` | 0.32 | `#fff4e4` | 0.34 |
| 23:00 | ambient | `#fff4e4` | 0.32 | `#fff4e4` | 0.34 |
| 23:00 full | moon | `#fff4e4` | 0.32 | `#b9cbe8` | 0.15 |

State names are elevation bands, not clock directions: the `sunset` band at 07:10 is the same
low-sun palette used at 18:10 — at dawn it is a sunrise, and the evidence keeps the palette's
name.

### The material system

- **Town, night.** The roof-mesh shader has an emissive term (`u_emissive`, colour
  `#fff0d6`, gain 1.1) that mixes the material toward a warm bone value independent of the
  moon; the fill-extrusion walls take a warm overhead ambient (`#fff4e4`, intensity 0.32).
  The 23:00 still samples a roof highlight at `#f1eae2` (241,234,226), a lit wall at `#a59990`
  (165,157,144) and a shade wall at `#70614c` (112,97,76). The walls keep a warm cast (R−B
  21–36) but sit 33% and 58% below the roof highlight in luminance. That is the remaining gap
  to the study; the town reads warm-bone, not the study's near-white self-lit surface.
- **Windows.** `roof-openings` is the town's real city lighting: a data expression gives
  windows the amber `#ffe0a8` and doors the dimmer `#e0a060`. At z16.3 the 0.30 m slab is
  sub-pixel and coplanar with the wall, so after dark it is grown upward by 4.2 m and lifted
  3.5 screen pixels; by day it returns to the measured slab. This is a deliberate prototype
  exaggeration, not new geometry. No point lights and no street lamps were added.
- **Ground.** Ink/slate, not black: the classified raster is kept at 0.30 opacity and graded
  dark; the jungle stays a very dark green; the roads are thin warm lines (`#e8cfa4` night,
  `#f0e4c8` model day, `#e8dfc9` landscape A/B) with casings dropped into the field.
- **Sea.** Black glass with one bright horizon and a silver moon path at full moon; a warm sun
  path by day and a faint afterglow for the first degrees after sunset. The shipped day is deep
  teal glass (`deep` 0.02/0.09/0.10, `far` 0.06/0.22/0.24), not the model2 black; the landscape
  A/B keeps its old 0.03/0.10/0.11 and 0.10/0.28/0.30.
- **Sky.** Deep blue at night (`#0d1a2c`) with a faint warm horizon (`#1a2436` above the sea
  edge, `#2a2226` fog); the pale dawn band returns at sunset and the day key keeps the sampled
  daylight sky (`#bed6e8`, horizon `#f2e6d4`). At a 70° pitch the geometric sky is just above
  the canvas, so the model paints its own thin sky band in the sea quad, using the clock's
  colours. No extra pass.
- **Labels.** The map's own type flips to warm light (`#f6e8d2`) with a thin dark halo at night;
  the HTML UI stays ivory, the pins stay coral. The light type is legible in the 23:00 still.
- **Shadows.** The bake is sun-only, at azimuth 110° and 20° elevation. Its opacity is
  `0.82 × shadeStrength(elevation, azimuth)`, which fades out by 30° of angular distance and is
  zero below 8° elevation. **Noon and night carry no cast shade**, and none of the eight
  delivered times is near the bake's sun: `10:00` is 0.025, `08:00` (filmstrip only) is 0.66,
  every other delivered time is 0. A runtime ground-shadow pass would need a second render of
  the fill-extrusions into a depth texture and a full-screen composite: roughly +45–70 draws,
  +0.6M triangles and one pass at this pose, not measured. The same light vector would feed it.
- **Bloom.** Tested at 23:00 at strength 0.10, threshold 0.62, downscale 4. The bloom layer's
  own stats show **1 copy + 2 draws** per settled frame and a 720×450 glow. The on/off pair
  `23-00-bloom-on.jpg` / `23-00-bloom-off.jpg` is indistinguishable at this strength: it does
  not veil, but it also does not add a visible halo around the windows or roofs. It is left off
  in the delivered stills; the cost is known if a later grade wants it stronger.
- **The one line for later.** A single glow-sprite layer along the main avenue would be one
  symbol layer with a radial texture and one draw per visible tile/segment, roughly +10–20
  draws at z16.3 plus the bloom; it was not built.

**Wall against roof, 23:00.** Samples from `clock/23-00.jpg`; luma is Rec. 709.

| sample | pixel | luma | below roof |
|---|---|---|---|
| roof highlight | `#f1eae2` (241,234,226) | 235 | — |
| lit wall | `#a59990` (165,157,144) | 158 | −33% |
| shade wall | `#70614c` (112,97,76) | 99 | −58% |

### The verdict

Against `/home/admin/atlas-live-check/art/model-study.jpg`, the 23:00 still gets the frame
right — ink ground, black-glass sea with one bright horizon, a town that is the only lit thing
— but not the town: the study's roofs are near-white and self-lit, ours are warm bone, with the
walls another third to a half darker, and the windows read as warm vertical slats rather than
the study's bright scattered lights. It reads as a carefully lit architectural model rather than
a town that is the light source. The full moon reads as night, not blue day: the silver path stays on the sea, the roofs
take a cool rim, the ground stays ink and the windows stay warm; the light is dim and
directional enough that it never becomes a blue daylight. The day state proves the cycle; the
sunny Caribbean day is now the shipped default, the slate model day is `?day=model` for
reference, and the landscape day is `?day=landscape` for the A/B, with one condition below.

### The day question

The first model-day test was the night palette warmed, and it read as night with the lights on:
earth `#1a2020`, sea near-black, light intensity 0.30 at noon. It has been replaced with a true
daylight model; that slate day is now the `?day=model` reference (`?look=landscape` for the old
look; `?day=landscape` for the old green day). The shipped day is the `before` palette in
`sunny-day/`:

- **Ground** slate `#2a3130`, landcover at 0.72 opacity, brightness 0.08–0.34, saturation −0.40;
  canopy dark green; roads light `#f0e4c8`. The terrain and jungle read, but there is no pale
  green wash.
- **Sea** deep teal: `deep` 0.02/0.09/0.10, `far` 0.06/0.22/0.24, edge 0.82/0.92/0.90. Black
  glass is the night rule only. The dark band in the old test was the near-black sea, not the
  sky; the sky band is the sampled daylight sky.
- **Town** bone wall ramp `#fbf6ec … #c6b79e`, roof mesh desaturation 0.55; the roof value ramp
  is unchanged.
- **Light** is where the fill-extrusion shader fights the obvious knob. Its shader does
  `directional = mix(1 - u_lightintensity, max(1 - colorvalue + u_lightintensity, 1),
  directional)`, so `intensity` is an **ambient subtraction**, not a gain. Raising it takes
  ambient out of the shade faces and darkens the walls — exactly the result measured at night.
  The shipped day ramps it **0.30 at 16° down to 0.18 by 28°** and whitens the colour to
  `#fffaf4`: at 16:00 (25.4°) that is 0.194 and `#fff7ee`, at 12:30 0.18 and `#fffaf4`. The
  shade wall brightens monotonically through the ramp — 5×5 mean luma 109 at 15.9°, 111 at
  18.1°, 117 at 20.0°, 126 at 21.9°, 136 at 24.0°, 144 at 26.0°, 148 at 28.1° — so no degree of
  the climb darkens the town again. The shader still has no ambient-colour control; this is the
  closest the style can get to a high-sun wall lift without a custom pass.

`clock/ship/12-30.jpg` and `16-00.jpg` are the shipped stills. `clock/model-day/12-30-day.jpg`
and `16-00-day.jpg` keep the earlier flat-0.18 hard-cut test. `*-landscape.jpg` is the delivered
green day; `*-night.jpg` is the previous night-warmed test. All same pose: z16.3, pitch 70°,
bearing 100.68°, 1440×900, UI hidden, 2× SS + grain.

| time | draws / frame | triangles / frame | roof sample | lit wall | shade wall | lit gap | shade gap |
|---|---|---|---|---|---|---|---|
| 12:30 | 495 | 836,113 | `#e7e7e5` (231,231,229), luma 231 | `#b7b1a5` (183,177,165), 177 | `#7f735b` (127,115,91), 116 | −23% | −50% |
| 16:00 | 548 | 969,744 | `#e0dbd5` (224,219,213), 220 | `#b4ad9b` (180,173,155), 173 | `#7b6b51` (123,107,81), 109 | −21% | −50% |

One settled repaint each; the counts include tile/LOD variation and the model adds no pass. The
12:30 frame logged the same intermittent site 404 as the earlier captures; no map asset failed.
The wall samples are the same three pixels used for the night report, so the numbers compare
directly: the night is roof 235 / lit wall 158 / shade 99 (−33% / −58%). The day model is
brighter and the roof gap is smaller, but the town still has no cast shade of its own.

**Continuity.** The model day is not an elevation override. `clockPalette` samples one key list,
and the day material lives in the `at 28` and `at 90` keys; the 16→28° interpolation carries
golden into model day exactly as it carried the landscape day. `?day=landscape` only swaps
those two keys, and the old hard cut (`elevation > 8`) is gone.

`scripts/measure-clock-continuity.mjs` samples `clockPalette` at 1° steps from 4° to 22° and
renders the real map at the minutes whose solar elevation is closest to each step. Across
4→22° the largest per-channel material change in one degree is **0.0706** (`openings.color.r`,
22→23°) — identical for model and landscape, because that ramp is shared. The largest rendered
mean-luma step is **−0.0255** for model (8→9°) against **−0.0263** for landscape: the model day
is no less continuous than the landscape day. The 8→9° step is the window band fading, not a
material switch; at the old cut the model frame is 0.36427 at 7.96° and 0.33880 at 8.99°, and
the landscape frame is 0.36355 and 0.33724. The model is slightly brighter between 6° and 16°
because its golden key starts the light ramp at 0.30 instead of 0.34. Model and landscape are
pixel-identical at 07:10 and 18:10 (AE 0), so the day key changes nothing below 16°; dawn and
dusk are untouched. `clock/ship/continuity.json` carries every row. The dawn handover reads as
light changing rather than the map switching: the 07:10 still is the warm pre-sunrise palette,
the 10:00 still is model day, and the ground moves green→slate through the 16–28° ramp
(08:37–09:41 local) with no frame where a second material set appears.

**Contact.** A single soft raster gradient under the town was tried: one 512² radial image, one
raster draw, alpha to zero at the edge; the control and the gradient are in
`clock/model-day/contact-test/`. It darkens the town mass, but it reads as a vignette, not a
contact shadow — it is not tied to the building footprints and it dims the roads and terrain
under it. It was not kept. A real contact term needs a depth/AO pass of the building geometry
(the runtime shadow pass estimated at +45–70 draws and +0.6M triangles) or a footprint-mask
raster generated from the roof archive (one draw, but a mask build); a uniform screen or world
gradient is not enough.

At 12:30 the new material reads as **midday at first glance**: cream daylight band, deep teal
sea, slate terrain, bright bone town. It is stronger than the green landscape — the same town
crop measures 0.243 luminance standard deviation against 0.174, with 0.044 Laplacian edge detail
against 0.041 — and it keeps the atlas identity instead of returning to the wash. What it does
not do is give the town its own form: at high sun the only depth is the roof ramp and the wall
shading, so the blocks still read as a model rather than a street. 16:00 is slightly warmer and
the lower sun separates the walls a little more. The model day was the shipped default for this
study; it is now `?day=model`, and the current default is the `before` palette measured in
`sunny-day/`. `?day=landscape` keeps the old green day for comparison. Cast shade remains the
condition for calling the day finished.

### Clock stills

`clock/ship/` is the delivered default set: `06-00.jpg`, `07-10.jpg`, `10-00.jpg`, `12-30.jpg`,
`16-00.jpg`, `17-20.jpg`, `18-10.jpg`, `19-00.jpg`, plus the landscape A/B
`07-10-landscape.jpg` and `18-10-landscape.jpg`. All are 1440×900, UI hidden, 2× SS + grain, at
the same z16.3 / pitch 70 / bearing 100.68 pose as `after/z16.3.jpg`. `metrics.json`,
`sun.json`, `palette.json` and `continuity.json` carry the numbers.

The earlier `clock/*.jpg` set is the landscape-day clock. `clock/23-00.jpg` remains the frozen
night reference; the default-look recapture is pixel-identical outside two live price labels
(see `ship/night-check/`). `model-day/` is the earlier 12:30/16:00 day/landscape/night A/B;
`landscape-ab/` is the byte-identical landscape check.

## The shipped default

The **sunny Caribbean day** is now the default on every map, and the **warm night** follows it
after sunset. The slate model day is `?day=model` for reference; `?look=landscape` is the old
landscape look and `?day=landscape` the old green day. `map-client.ts` reads those doors only.

The `ship/` stills and cold numbers below are the **previous slate default**, kept for
reference. The current default's evidence is `sunny-day/` (the `before` palette at 10:00,
12:30 and 16:00, with the sea's turquoise measured on the same pixels) and `warm-night/`
(19:00, 21:00, 23:00 and full-moon 23:00, with the land hue/chroma, the under-20 share, the
window/road glow, the draw/triangle cost and the dusk-to-night ramp). The first-light shade
source is registered only when the clock gives the bake more than 2% opacity, and its layer is
hidden whenever `shadeStrength` is at or below that, so a midday frame requests none of the
2.3 MB prototype archive.

The reading pages' dot matrix was the half-applied surface: the clock painted the ground under
an ivory `dots-land`/`dots-sea` pattern, so labels turned light on a light map. The pattern is
now rebuilt in the hour's colours (`model-earth-…`, `model-water-…`, `model-beach-…`) and
re-pointed per clock state. The home background keeps its ivory veil for the reading column; its
secondary ink is deepened at the clock's day and night so the lead and figures hold contrast.

**Five surfaces (previous slate default).** `ship/surfaces/` carries each surface at the real
clock and at a forced 23:00, desktop 1440×900 and phone 390×844 (20 stills):

| surface | URL | variant |
|---|---|---|
| home background | `/` | dots |
| region | `/map` | dots |
| city | `/map?city=tulum` | dots |
| area | `/explore?city=tulum&hood=aldea%20zama` | coast |
| listing/detail | `/map?city=tulum&dev=yuum-lum` | dots |

All five load the slate model day (`?day=model`); the dots pages carry its slate/deep-teal ground
and light labels, and the coast workspace keeps its bone town, sea pass and panels. The 404 in
the console is the missing `atlas-plates/.../tulum/plate-1600.avif` preview plate, not a map
asset. The current sunny day's dots are the `before` greens/sand, and the warm night's land is
brown-olive; see `sunny-day/` and `warm-night/`.

**Cold start.** `scripts/measure-cold.mjs`, three interleaved runs per case, fresh context and
`Network.setCacheDisabled`, `prefers-reduced-motion` so both looks open at the destination
camera. `usefulAt` is the map handover; bytes are `encodedBodySize`.

| time | look | usefulAt | total bytes | first-light bake |
|---|---|---|---|---|
| 12:30 | model | 3,563 ms | 4,422,102 | 0 requests, 0 B |
| 12:30 | landscape | 3,507 ms | 4,422,102 | 0 |
| 08:00 | model | 3,747 ms | 5,196,414 | 76 requests, 782,188 B |
| 08:00 | landscape | 3,981 ms | 4,422,102 | 0 |

The noon delta is **0 B** and **+56 ms** (within run-to-run noise); the golden delta is
**+774 KB** and **−234 ms**, all of it the shade tiles, and they load after the map handover.
`ship/cold/cold.json` carries every run. The `model` rows are the slate reference
(`?day=model`), not the current sunny default; the cold cost was not re-measured in this round.

**Suites, current default URL, no look query.** Journey 3,675 assertions; arrival 22.8 s;
workspace 11 checks; capture 8/8. The new logs are in `warm-night/suites/`; the earlier
`ship/suites/` set is the slate default. The 23:00 price-label note in `ship/night-check/` is
historical: the warm-night evidence supersedes the cold night, and the night is now intentionally
warm.

## Numbers

Measured at z16.3, pitch 70°, bearing 100.68°, one settled frame, WebGL draw calls and
triangles patched at the context. The landscape table is the 1440×833 map at 2× (2880×1666
device); the clock stills are the 1440×900 map at 2× (2880×1800).

| | draws / frame | triangles / frame | mesh |
|---|---|---|---|
| shipped light (`before/`) | 550 | 1,035,592 | — |
| first light (`after/`) | **608** | **1,035,708** | 35 draws, 61,858 tris, 660,786 B fetched |
| model pass 1, bloom off | 744 | 1,036,025 | same mesh |
| model pass 1, bloom on | **746** | **1,036,029** | same mesh |

The model rows are the **first** model pass with its slate plinth (`model/`); the second,
plinth-free pass (`model2/`) settles at 602 draws / 950,738 triangles, and the clock stills
below are a separate capture. They are not a like-for-like delta: the renderer's tile/LOD work
differs between sessions, which is why the clock table's counts move by more than the clock.

The +58 landscape draws over the shipped light are the **first-light shade raster** (about 50
visible raster tiles) and the sea pass (1), plus tile LOD; MapLibre draws one quad per raster
tile, not one per asset. The sea pass adds **1 draw** and one full-resolution colour copy per
settled frame, ~4.8 Mpx of fill; it is skipped while a flight or walk is travelling, so it
cannot slow the entry film. Triangles are unchanged apart from tile LOD; the first model pass's
plinth (~321 triangles) is gone.

- **Idle renders after settle: 0 draws, 0 triangles over 2 s** (both looks).
- **Page errors: none.** Some runs log one console `Failed to load resource: 404`; a response
  listener did not reproduce it, and no map asset, style, shader or font failed. It is a site
  image/route, not the map.
- **Entry film** (`entry-film.json`): 50 samples with `descending: true`, zoom **9.1 →
  16.283**, settles at z15.35/pitch 56, no page errors. The walk band and the home pose are
  unchanged (`before/` and `after/` poses are identical).

### The `?day=model` reference

Same pose, 1440×900 CSS at 2× (2880×1800 device), one settled repaint. The count includes the
map's own tile/LOD variation; the clock itself adds no pass. These are the slate model day
stills, kept as the `?day=model` reference; the current sunny day is in `sunny-day/`.

| time | state / source | draws / frame | triangles / frame |
|---|---|---|---|
| 06:00 | night / ambient | 491 | 827,049 |
| 07:10 | sunset / ambient | 416 | 825,221 |
| 10:00 | day / sun | 390 | 784,225 |
| 12:30 | day / sun | 495 | 836,113 |
| 16:00 | day / sun | 548 | 969,744 |
| 17:20 | golden / sun | 543 | 961,551 |
| 18:10 | sunset / moon | 442 | 826,037 |
| 19:00 | dusk / moon | 448 | 828,430 |
| 07:10 landscape | sunset / ambient | 345 | 671,943 |
| 18:10 landscape | sunset / moon | 538 | 834,157 |

The three day frames are **390 / 784,225** at 10:00, **495 / 836,113** at 12:30 and
**548 / 969,744** at 16:00. The sea pass is one draw and one full-frame copy per settled frame;
the roof mesh is 30–42 draws and 66–73k triangles in these runs.

### The landscape-day clock (previous set)

Same pose, 1440×900 CSS at 2× (2880×1800 device), one settled repaint. The count includes the
map's own tile/LOD variation, so the state is not the only variable; the clock itself adds no
pass. The roof mesh is 33–55 draws and 60–76k triangles in these runs; the sea is 1 draw + 1
full-frame copy.

| time | state / source | draws / frame | triangles / frame |
|---|---|---|---|
| 06:00 | night / ambient | 533 | 840,860 |
| 07:10 | sunset / ambient | 341 | 671,935 |
| 08:00 | golden / sun | 444 | 817,019 |
| 10:00 | day / sun | 432 | 823,830 |
| 12:30 | day / sun | 546 | 838,249 |
| 14:00 | day / sun | 341 | 671,935 |
| 16:00 | day / sun | 389 | 859,866 |
| 17:20 | golden / sun | 334 | 669,595 |
| 18:10 | sunset / moon | 402 | 750,053 |
| 19:00 | dusk / moon | 337 | 671,453 |
| 21:00 | night / ambient | 359 | 744,698 |
| 23:00 | night / ambient | 450 | 837,594 |
| 23:00 full | night / moon | 442 | 838,255 |

- **Bloom at 23:00**: the bloom layer reports **1 copy and 2 draws** per settled frame, a
  2880×1800 frame copied to a 720×450 glow, one 16-tap upsample; `bloom-cost.json` confirms it
  over consecutive repaints. The broad WebGL totals in `bloom.json` are **not** a like-for-like
  delta — the map drew a different number of internal passes in each 1 s window (325 vs 561
  draws per frame) — so the layer's own counters are the number quoted. The on/off pair is
  visually indistinguishable at strength 0.10 / threshold 0.62; it does not veil and does not
  add a visible halo. Kept off in the delivered stills.
- **Idle after settle: 0 draws, 0 triangles over 2 s** (`bloom.json`), with the clock's focus
  and visibility listeners installed.
- **Page errors: none**; the same intermittent console 404 as the landscape, not a map asset.

- **Tests**: `node scripts/test-atlas-journey.mjs` → **0**, 3,675 assertions;
  `node scripts/test-atlas-arrival.mjs` → **0** (22.8 s, close pass z16.28/pitch 60);
  `verify-atlas-workspace.mjs http://127.0.0.1:4348` → printed **11 workspace checks passed**
  on the clean rerun. (The first default-look run hit the known `en` journey-flight sampler,
  `0 of 1 travelling frames`; the rerun passed. An earlier run hit the `es` home-selection
  travel check, "the click left dev the-curve, progress −1". Both are recorded rather than
  hidden.)

## What is not done

- The first-light shade asset covers **Aldea Zama only**, z15–17. Outside that window the old
  35° bake is hidden, so there is no ground shade; a production build must rebake the corridor.
- The full-corridor bake cost is estimated, not measured (see above).
- The style's fill-extruded **walls** take a warm overhead ambient at night, not a separate
  moon rim; the moon rim is only on the roof mesh. The walls still sit 33% (lit) and 58%
  (shade) below the roof highlight in the 23:00 sample. MapLibre has one light and no ambient
  colour; a custom wall pass is the next lever if the town must be as self-lit as the study.
- The brief's **dim cool overhead ambient** for the moonless case is implemented **warm**
  (`#fff4e4`): a cool ambient turned the walls grey and undid the town's bone, so the cool
  night tone survives in the sea path and the moon rim instead. This is a deliberate deviation
  for the study's self-lit town, not an accident.
- The clock's **sky band is thin**: at pitch 70 the geometric sky is just above the canvas, so
  the model paints 3.4% of the frame (about 30 px at 900) with its own sky colours. A lower
  pitch would show more sky, but the brief fixes the pose at 70.
- **No cast shade at noon or night.** The bake is sun-only at 110°/20°; it is 0.66 at 08:00
  in the earlier landscape set, 0.025 at 10:00, and 0 at the other seven ship times. A runtime
  shadow pass is estimated at +45–70 draws and +0.6M triangles, not measured.
- The **sunny Caribbean day is the default**; `?day=model` is the slate reference, and
  `?look=landscape` keeps the old look with `?day=landscape` for its old green day. The dawn and
  dusk keys are shared, so the day selector changes the day state, not the handover. The sunny
  day's 16° golden key keeps 16:00 daylight (the sun is still 25.5° up) and gives the low sun a
  warm path; without the cast-shade pass it still reads as a model rather than a street at 12:30,
  and at 12:30/16:00 the real sun is behind the camera, so the sea's path is short. The next lever
  is the shadow pass, not another palette tweak.
- The moon is a **low-precision Meeus series** and its intensity is a hand-shaped curve
  (`0.05 + 0.10 × fraction`), not a photometric calibration. The 23:00 Dec 11 moon is below
  the horizon; the still is the ambient/window case, not a moonlit one.
- The sea is a **screen-space pass**, not bathymetry. It detects water by colour, is skipped
  during flights, and has no waves, glitter or sun/moon disc.
- **No street lamps.** A glow-sprite layer along the main avenue would cost roughly +10–20
  draws at z16.3 plus bloom; it was not built.
- z17.5 needs `map.setMaxZoom(18)` in the capture; the product's ceiling is 17, so the z17.5
  still is an overzoom check, not a shipped camera.
- The night keeps the WorldCover raster at 0.30 opacity, so the ground has detail rather than
  the pass-1 ink field; the cost is that a few land classes stay faintly green in the dark.
- The clock's **film stills are desktop**; the per-surface default evidence now includes phone
  390×844 stills, but the 70/78 walk band and the film remain desktop. The 23:00 full-moon and
  bloom pair are unchanged.

## Files

Changed:

- `front/src/designs/atlas/lib/roofmesh-layer.mjs` — map-anchored `COAST_LIGHT`, sky-fill and
  wrap term, `u_skycolor` / `u_skyfill`, the emissive floor (`u_emissive`, `u_emissiveColor`,
  `u_emissiveGain`), `setLight` / `setSky` / `setDesat` / `setEmissive` runtime setters.
- `front/src/designs/atlas/lib/clock.mjs` — **new**: the elevation-sampled material system
  (night, dusk, sunset, golden, day), the shipped model day, the `?day=landscape` A/B key, the
  0.30→0.18 light ramp, the shade-angle rule, the wheel of sky/ground/sea colours and the warm
  night ambient.
- `front/src/designs/atlas/lib/sun.mjs` — **new**: NOAA solar position, Meeus moon position and
  illuminated fraction, the Tulum clock (`?t`, `?date`), and the sun/moon/ambient decision.
- `front/src/designs/atlas/lib/map-client.ts` — first-light style, sea layer creation, the
  clock wiring, the emissive/window/light application, label night colours, shade fade, model
  paint (no plinth), the sunny day as default with `?day=model` for the slate reference, the
  `?look=landscape` / `?day=landscape` doors, the clock-coloured dot patterns, and the
  conditional prototype-shade source.
- `front/src/designs/atlas/design.css` — the living background's day/night ink for the home
  lead and figures over the veiled map.
- `front/src/designs/atlas/lib/sea-layer.mjs` — the framebuffer sea pass: landscape and model
  palettes, sky band, sun/moon path, colour mask, stats.
- `scripts/capture-clock.mjs` — **new**: the 12-frame day, the full-moon still, the bloom pair,
  draw/triangle/idle numbers, the sun/moon table.
- `scripts/capture-model-day.mjs` — the 12:30/16:00 day-model stills, the landscape/night A/B
  copies, draws/triangles, the model-day palette (now the `?day=model` reference).
- `scripts/capture-ship.mjs` — **new**: the eight shipped stills, the two landscape A/B stills,
  draws/triangles, the night byte check, `ship/metrics.json`, `sun.json`, `palette.json`.
- `scripts/measure-clock-continuity.mjs` — **new**: the 1° material sweep, the rendered luma
  through the old 8° cut, the 16–28° ramp and the shade-wall monotonicity check.
- `scripts/capture-surfaces.mjs` — **new**: the five default surfaces at the real clock and
  forced 23:00, desktop and phone.
- `scripts/measure-cold.mjs` — **new**: cache-cleared default vs `?look=landscape` cold start,
  bytes, and the prototype-shade request check.
- `tools/bakelight/bake_light.py` — `--azimuth`, `--elevation`, `--bbox`, `--name`; stronger
  ink for the prototype; no change to the shipped defaults.
- `scripts/capture-first-light.mjs` — **new**: the five poses for both looks, draw/triangle/
  idle numbers, bloom pair.
- `scripts/probe-first-light-entry.mjs` — **new**: the region-entry film trace.
- `front/public/atlas-first-light/baked-light.pmtiles` — **new prototype asset** (2.2 MB,
  390 tiles, not published).
- `scripts/capture-sunny-day.mjs`, `capture-sunny-golden.mjs`, `measure-sunny-sea.mjs` — the
  sunny day's 18 before/after stills, the three golden hours, and the sea mask/metrics.
- `scripts/capture-warm-night.mjs`, `measure-warm-night.mjs`, `measure-warm-night-cost.mjs`,
  `measure-warm-night-ramp.mjs` — the warm night's before/after stills, land metrics, cost and
  per-degree ramp.
- `docs/evidence/atlas-first-light/` — this README, `before/`, `after/`, `model/`, `model2/`,
  `clock/` (stills, filmstrip, model-day, ship, metrics, sun, palette, bloom, continuity),
  `ship/` (surfaces, cold, suites, the previous slate default), `sunny-day/`, `warm-night/`,
  `entry-film.json`, `entry-film-mid.jpg`.

Read-only references used: `/home/admin/atlas-live-check/light-look.mjs` (adapted into
`scripts/capture-first-light.mjs`), `scripts/capture-atlas-walk-tilt.mjs` (the walk band and
horizon method), `docs/BAKED_LIGHT.md`, `docs/ROOF_PALETTE.md`.
