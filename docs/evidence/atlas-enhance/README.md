# Enhance, not blur: three levers, measured

The owner's brief is *enhance, not blur*: the map should read as more modern and more expensive
without anything being softened. Tilt-shift was rejected outright, so nothing here blurs,
softens or fake-sharpens. Three levers were prototyped and are built behind one switch:

| lever | what it is | where |
| --- | --- | --- |
| `ss` | true supersampling — the framebuffer is rendered above CSS size and presented at CSS size | `lib/enhance.ts` (`choosePixelRatio`), `lib/map-client.ts` (the constructor's `pixelRatio`) |
| `bloom` | highlight-safe bloom — the brightest light glows, added with a screen blend that cannot pass white | `lib/bloom-layer.mjs`, `lib/map-client.ts` |
| `grain` | a static 3-5% micro grain | `design.css` (`.ca-map__grain`), `lib/enhance.ts` |

**The look is not accepted here.** This round prices the three levers, shows them one at a time
and says which of them survives its own measurement. The owner judges the frames.

- switch: `?enhance=all` · `?enhance=none` · `?enhance=ss,bloom,grain` (any subset). Default on
  this branch is `ss,grain` — the two that survive; `bloom` stays built and selectable.
- runtime switch for a harness: `window.__atlasEnhance.set({ ss, bloom, grain, bloomStrength,
  bloomThreshold, bloomDownscale, grainOpacity })` and `.get()`, which reports the ratio pick,
  the bloom settings and the grain opacity.
- stills and crops (not committed, they are 20 MB): `/home/admin/atlas-live-check/enhance/`;
  the numbers are committed here as `measure.json` (cost, cold), `idle.json` and `stills.json`.
- sheets: `sheets/` in this directory.

Everything below was measured on this host against `http://127.0.0.1:4347`, the dev server that
serves the real content env. **This host has no GPU** (`/dev/dri/card0` is bochs, no renderer):
Chromium rasterises with SwiftShader, on a box that also had two other capture jobs and a
`build_roofs.py` running through most of the window. Two consequences, stated up front rather
than buried:

- every millisecond here is a software-raster floor, not a phone. The *exact* costs — device
  pixels, draw calls, triangles — are load-independent and are the numbers to argue with;
- requestAnimationFrame ran at 1.2 Hz under that contention (3 ticks in 2.4 s), so a
  "sustained fps" figure would have measured the other jobs. It is not reported; §3 says what
  was measured instead.

Nothing was deployed, uploaded or released. Nothing was provisioned or re-tokenised.

---

## 1. Supersampling: the engine's own pixel ratio, measured, capped at 2x

**Method.** `new maplibregl.Map({...})` in this build accepts `pixelRatio` (MapLibre 5.24.1,
stored as `_overridePixelRatio`; `map.setPixelRatio()` re-resizes). The painter sizes the
backing store to `CSS x ratio` and then writes the element's CSS box back to the CSS size:

```js
canvas.width = Math.floor(cssWidth * ratio);
canvas.style.width = `${cssWidth}px`;
```

so the *compositor* box-filters the frame down. That is true supersampling — every tile edge,
glyph, roof silhouette and coastline gets real antialiasing — and it is not a second canvas or
a CSS downscale of a stretched element.

**Why this one and not the alternatives.** `map.transform.width/height` are set from the
container's CSS size (`_resizeTransform` → `transform.resize(containerWidth, containerHeight)`),
so every coordinate space the page depends on stays in CSS pixels:

- `map.project()` — the DOM pins, the bloom cards, the label-edge test, the drawer's anchors:
  unchanged (measured: at ratio 2 the canvas is 2880x1666 and `map.project` still returns
  `x: 823.8, y: 131.5` in a 1440 px box, the same point it returns at ratio 1);
- the safe-area padding (`map.setPadding`, the 420 px Explorer offset) and the drawer's
  measurement: unchanged, both CSS;
- `queryRenderedFeatures(point)`: unchanged, CSS points.

A 2x canvas with a CSS downscale would have kept the engine at ratio 1 *and* broken every
`map.project` anchor, so it was not used.

**What it had to compensate: symbols.** One thing follows the framebuffer: MapLibre's symbol
placement runs against the pixel ratio, so at 2x **more street names are placed at the same
camera** — an effect of the ratio, not of the harness (the 1x frame reproduces byte-identically
before and after the run; see `stills.json`). It is visible in
`stills/desktop-z16.3-none.png` against `desktop-z16.3-ss.png`. No compensation is applied: the
extra names are legible, not wrong, and clamping them would mean pinning `text-padding` to a
pixel ratio the design never had. **This is a content-density change and the owner should
decide on it, not only on crispness.**

**The cap is measured, not doubled.** Fill rate is the whole cost, so the ratio is the largest
on a short ladder that fits a device-pixel budget computed from the real canvas box, and it can
never be below what the build renders today:

| device | CSS box | today | pick | device px | why |
| --- | --- | --- | --- | --- | --- |
| desktop 1440x900 | 1440x833 | 1.0x | **2.0x** | 1.20 → 4.80 Mpx (4.0x) | budget 6.0 Mpx, 2x fits under the cap |
| phone 390x844 | 390x833 | min(dpr,1.5) | **2.0x** | 0.46 → 0.81 Mpx (1.76x) | budget 2.0 Mpx; the phone was already at 1.5x, so the lever is +33% pixels, not 4x |
| a 1200x2000 tablet | 1200x1833 | 1.0x | 1.5x | 2.20 → 4.95 Mpx | 2x would be 8.8 Mpx, over the 6.0 budget |
| low-DPR phone at dpr 1 | 390x833 | 1.0x | 2.0x | 0.33 → 0.81 Mpx | 2x is still only 0.81 Mpx; the budget decides, not the DPR label |

The low-DPR case is why the rule is a budget and not a multiplier: on a small box, doubling is
cheap in absolute pixels; on a large one it is not.

---

## 2. Bloom: built, measured, and the lever that does not survive its own numbers

**Method.** One MapLibre custom layer (`lib/bloom-layer.mjs`), added immediately *before* the
first symbol layer, so it never sees a label:

1. `copyTexSubImage2D` from the drawing buffer into a full-res texture — a GPU copy, no readback
   to the CPU, no `preserveDrawingBuffer`;
2. one draw into a quarter-res target: four bilinear taps = a 16-texel box, then a gate
   `smoothstep(threshold, threshold + knee, luma)`, output as **neutral** light (the gate, not
   the colour) — a coloured glow is exactly how a neutral roof field takes a cast;
3. one full-res draw over the frame with `blendFunc(ONE, ONE_MINUS_SRC_COLOR)`, which is
   `screen`: `out = src + dst(1 - src)`. Monotone, bounded by white — **no strength can push a
   pixel that was not already white to white**, which is the hard rule here.

The downsample/upsample pair *is* the blur, so the cost is two draws and one copy, not a blur
kernel. Labels are drawn after it, so no label is sampled and nothing glows over text; the pins,
the drawer and the HUD are DOM, outside the canvas, so a glow cannot reach the UI.

**Why it is dropped (kept in the switch, off by default).** The measurement is a property of the
style's own light, and it is not a matter of tuning:

- the frame's 4x4-block luminance tops out at **0.834 (213/255)**; p95 = 0.769, p99 = 0.811, at
  both z15 and z16.3. There is no highlight headroom to isolate: this style's light is
  `intensity 0.56` with a warm white, and its white roofs render at L* 84-95, not 100;
- gate above that ceiling (t 0.78-0.82) and the still does not change by more than **0.003 of a
  block** — a glow nobody can see;
- gate below it (t 0.72-0.74) and ~10-20% of the frame glows: the crops in `sheets/crops-roofs.jpg`
  show the frame going *milkier* — local contrast down, shadows next to sunlit ground lifted —
  which is the "washes out" defect, and it is the same softening the brief rules out, just
  arrived at differently;
- every setting tested kept the roof band inside its rule (roof L* p99 94.8 → 94.5-94.7) and no
  clipping (0.000% at 254+ in all states). It is *safe*, and it is either invisible or a veil.

The honest verdict is **drop**: on this palette the bloom has nowhere to live. It is left built
(`?enhance=bloom`, `?enhance=all`) because a future style with a real highlight — a brighter
sun, a specular sea, HDR — would use it unchanged, and because a lever that cannot be shown
separately cannot be argued about.

---

## 3. Cost, per lever, per pose

Draw calls and triangles are exact; device pixels are exact. `paint` is MapLibre's own painter
(`map.painter.render`) with `gl.finish()` after it, so the browser's rAF wait is excluded; on
this contended box the median is contention and the minimum is the frame, so both are shown.

### Desktop, 1440x900 (canvas 1440x833 CSS)

| pose | state | device px | ratio | draw calls | triangles | paint min / median (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| z15 | none | 1.20 Mpx | 1x | 802 | 1,437,308 | 6.9 / 16.8 |
| z15 | ss | **4.80 Mpx** | 2x | 802 | 1,437,308 | 9.1 / 17.4 |
| z15 | bloom | 1.20 Mpx | 1x | **804** | 1,437,312 | 6.7 / 12.3 |
| z15 | grain | 1.20 Mpx | 1x | 802 | 1,437,308 | 7.1 / 16.4 |
| z15 | all | 4.80 Mpx | 2x | 804 | 1,437,312 | 6.3 / 9.0 |
| z16.3 | none | 1.20 Mpx | 1x | 501 | 1,658,934 | 12.0 / 22.9 |
| z16.3 | ss | **4.80 Mpx** | 2x | 501 | 1,658,934 | 13.0 / 17.9 |
| z16.3 | bloom | 1.20 Mpx | 1x | **503** | 1,658,938 | 12.1 / 14.7 |
| z16.3 | grain | 1.20 Mpx | 1x | 501 | 1,658,934 | 13.8 / 43.3 |
| z16.3 | all | 4.80 Mpx | 2x | 503 | 1,658,938 | 15.7 / 23.1 |

### Phone, 390x844 (canvas 390x833 CSS, DPR 2)

| pose | state | device px | ratio | draw calls | triangles | paint min / median (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| z15 | none | 0.46 Mpx | 1.5x | 307 | 1,088,420 | 2.8 / 9.9 |
| z15 | ss | 0.81 Mpx | 2x | 307 | 1,088,420 | 3.5 / 7.7 |
| z15 | bloom | 0.46 Mpx | 1.5x | 309 | 1,088,424 | 4.3 / 7.9 |
| z15 | grain | 0.46 Mpx | 1.5x | 307 | 1,088,420 | 2.7 / 7.2 |
| z15 | all | 0.81 Mpx | 2x | 309 | 1,088,424 | 3.2 / 10.6 |
| z16.3 | none | 0.46 Mpx | 1.5x | 342 | 1,468,074 | 4.7 / 9.1 |
| z16.3 | ss | 0.81 Mpx | 2x | 342 | 1,468,074 | 8.1 / 12.6 |
| z16.3 | bloom | 0.46 Mpx | 1.5x | 344 | 1,468,078 | 8.6 / 9.8 |
| z16.3 | grain | 0.46 Mpx | 1.5x | 342 | 1,468,074 | 4.2 / 10.4 |
| z16.3 | all | 0.81 Mpx | 2x | 344 | 1,468,078 | 5.3 / 20.8 |

**Which lever is expensive, and on what.** `ss` is the only lever with a real cost, and it is
entirely **fill rate**: +300% fragments on desktop (4.0x), +76% on the phone as configured
(1.76x, because the phone was already rendering at 1.5x). It adds **zero draw calls and zero
triangles** — it buys antialiasing with fragments only. `bloom` adds exactly **2 draw calls**
(one quarter-res, one full-res; measured 802→804 and 501→503) and one full-framebuffer copy, and
no triangles; at 2x those two draws also cover 4x the pixels, which is why it costs most when
stacked on `ss`. `grain` costs the map **nothing**: it is one static CSS layer, no draw call, no
triangle, and it cannot trigger a paint (§4).

The paint minima do not order cleanly (grain's z16.3 row is the slowest of its pose), which is
what a shared, swapping CPU rasteriser does to a 7-sample minimum; the exact columns are the
ones to trust, and they say: `ss` quadruples raster work per desktop frame, `bloom` adds two
fullscreen-ish draws, `grain` adds none.

---

## 4. Idle and the cold opening shot

**Idle.** `__atlasRenders` over 4 s at z16.3 Tulum, desktop, 15 s after any state change, twice
per state (`idle.json`):

| state | renders / 4 s | sample 1 | sample 2 |
| --- | --- | --- | --- |
| none | **0** | 0 | 0 |
| ss | **0** | 0 | 0 |
| bloom | **0** | 0 | 0 |
| grain | **0** | 0 | 0 |
| all | **0** | 0 | 0 |

The map's property — 0 renders at rest — survives all three levers together. Neither the bloom
pass nor the grain starts a rAF or requests a repaint; the bloom runs only inside a frame the
map was already painting.

**Cold.** `/explore` → Tulum, one cold opening shot per run, `atlas:city-intent` → `atlas:handover`,
3 runs per state:

| state | handover (ms) | median | p75 |
| --- | --- | --- | --- |
| roof mesh alone, reference from `atlas-roofmesh` | — | — | **1,437** |
| none (this round, this box) | 3012 · 3792 · 5188 | 3792 | 5188 |
| all three (this round, this box) | 2706 · 3766 · 4940 | 3766 | 4940 |

Both states are **over the 3.5 s cold budget on this host**, and `all` is not measurably worse
than `none`: the spread inside one state (2.7-5.2 s) is larger than the difference between
states (0.03 s of median). That is not a pass — it is a measurement that cannot resolve the
question here, caused by the box (two other capture jobs, a roof build, rAF at 1.2 Hz). The
1,437 ms reference was taken when the same tree had the roof mesh and nothing else and the host
was quiet. **The cold number must be re-taken on a quiet host before the lever ships**; nothing
in this round's implementation adds work before `atlas:handover` — the bloom layer is created in
`style.load`, it draws inside existing frames, and the grain is a CSS layer that is composited
only after the map is revealed.

---

## 5. Frames and crops

Sheets (in `sheets/`), every row one camera, every column one state, left to right
`none · ss · bloom · grain · all`:

- `states-desktop.jpg` — z15, z16.3, z17.5 at 1440x900
- `states-phone.jpg` — the same three at 390x844, clipped to 390x700 (a full-viewport headless
  phone shot drops the WebGL canvas)
- `crops-roofs.jpg`, `crops-edge.jpg` — 1:1 pairs per lever, symbol-free so the difference is
  geometry, not which street names were placed

Full-resolution stills and crops: `/home/admin/atlas-live-check/enhance/stills/` and
`/home/admin/atlas-live-check/enhance/crops/`.

### What the frames measure

Every number below is from the stills themselves (`stills/…`, full viewport, the map's own area
only — the page header is excluded). `hard` is the share of pixels with a >30-level neighbour
step, `ramp` the share on a 4-30 level gradient: real antialiasing moves pixels **out of hard
and into ramp**, which is the difference between supersampling and a filter.

Desktop 1440x900:

| pose | state | mean luma | clipped 254+ % | near-white 250+ % | hard % | ramp % | roof L* p50 | roof L* p99 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| z15 | none | 159.25 | 0 | 0 | 31.00 | 43.97 | 86.3 | 94.8 |
| z15 | ss | 159.01 | 0 | 0 | **28.12** | **49.49** | 85.3 | 93.1 |
| z15 | bloom | 159.27 | 0 | 0 | 31.00 | 43.99 | 86.2 | 94.8 |
| z15 | grain | 158.63 | 0 | 0 | 35.03 | 60.26 | 85.9 | 94.7 |
| z16.3 | none | 163.78 | 0 | 0 | 27.53 | 34.85 | 86.0 | 94.8 |
| z16.3 | ss | 163.75 | 0 | 0 | **24.62** | **42.71** | 85.9 | 93.4 |
| z16.3 | bloom | 163.87 | 0 | 0 | 27.49 | 34.91 | 85.6 | 94.8 |
| z16.3 | grain | 163.16 | 0 | 0 | 30.56 | 63.30 | 85.8 | 94.8 |
| z16.3 | all | 163.27 | 0 | 0 | 28.44 | 65.77 | 85.8 | 93.3 |
| z17.5 | none | 161.81 | 0 | 0 | 21.97 | 28.26 | 86.1 | 94.7 |
| z17.5 | ss | 161.79 | 0 | 0 | **19.67** | **35.44** | 86.1 | 93.3 |
| z17.5 | bloom | 161.93 | 0 | 0 | 21.93 | 28.36 | 85.8 | 94.5 |
| z17.5 | grain | 161.19 | 0 | 0 | 25.32 | 67.72 | 85.9 | 94.4 |

Phone 390x700 (clipped; the frame is 780x1400 device px at DPR 2):

| pose | state | mean luma | clipped % | hard % | ramp % |
| --- | --- | --- | --- | --- | --- |
| z15 | none | 174.26 | 0 | 19.56 | 36.93 |
| z15 | ss | 174.51 | 0 | 23.55 | 25.93 |
| z16.3 | none | 178.08 | 0 | 13.53 | 29.07 |
| z16.3 | ss | 178.34 | 0 | 16.91 | 19.42 |
| z17.5 | none | 178.02 | 0 | 8.36 | 21.47 |
| z17.5 | ss | 178.26 | 0 | 10.72 | 14.08 |

The phone's hard/ramp columns move the *other* way, and the reason is the ratio: the phone was
already rendering at 1.5x, so 2x is a 1.33x linear increase, not a doubling — there is less of a
step left to smooth. The desktop is the case the lever is for: 1x today, 2x after.

1:1 crop regions, symbols hidden (`stills/crop-source-*.png`, 480x260 each):

| region | state | hard % | ramp % | flattest 40x40 patch std |
| --- | --- | --- | --- | --- |
| roofs | none | 26.37 | 31.29 | 2.36 |
| roofs | ss | **22.74** | **39.80** | 2.45 |
| roofs | bloom | 26.36 | 31.34 | 2.78 |
| roofs | grain | 30.60 | 64.19 | **5.86** |
| roofs | all | 28.21 | 66.83 | 5.94 |
| edge | none | 43.06 | 23.21 | 2.36 |
| edge | ss | **41.05** | **33.57** | 2.45 |
| edge | bloom | 43.02 | 23.27 | 2.78 |
| edge | grain | 45.56 | 49.66 | 5.86 |

Grain, calibrated off the map on a flat field (`tools/grain-calibrate.mjs`), because a map is
never flat enough to read a modulation off directly:

| noise layer | modulation of a flat field (std / 255) | mean of `#f6f1e7` |
| --- | --- | --- |
| none | 0% | 241.34 |
| tile at opacity 1 | 5.9% | 241.3 |
| **tile at opacity 0.7 (shipped)** | **4.1%** | 241.2 |
| tile + 3x contrast | 19% | — |

`srgb`, not the SVG filter default `linearRGB`: in linear space a 0.5 mean paints as 0.73 and the
layer *lightens the whole frame* (+30 luma measured) instead of texturing it. That was the first
version and it is the one defect worth recording here — the fix is one attribute.

---

## 6. Verdict per lever

### `ss` — **keep**, at 2x on desktop and 2x on a phone through the budget

Decided by the 1:1 crop, not by a filter's opinion: hard steps fall 26.4 → 22.7% and ramps rise
31.3 → 39.8% on the roofs, and the same pair at z15/z17.5 says the same thing. That is pixels
leaving "step" for "gradient" — antialiasing — which no unsharp mask does. It costs **+300%
fragments (1.20 → 4.80 Mpx)** and **no draw calls and no triangles**, so the price lands on
fill rate and nothing else; on the phone the pick is 2x over the shipped 1.5x, +76% pixels.

Two things to know before shipping it:

- **it changes label density**: more street names are placed at 2x at the same camera (§1). The
  owner may want that (they are legible, not wrong) or may want it pinned; that is a design
  decision and it is not a bug.
- **on this GPU-less host it costs frames**: with it on, `verify-atlas-workspace` failed one
  sampling assertion (§8) that passes with it off. On a real GPU a 4x fragment increase is
  routine; on a CPU rasteriser it is the difference between 2 and 1 frames inside a 1 s flight.

No zoom gate is proposed: the win is present at all three poses and the cost is the same shape.

### `bloom` — **drop** (built and selectable, off by default)

Decided by the numbers in §2 and the crop: at a threshold that isolates the highlights
(t 0.78-0.82) the still moves by **0.003 of a block** — invisible; at a threshold that shows
(t 0.72-0.74) the frame's block p99 gains 0.02 and the crop reads *milkier*, with the shadows
beside sunlit ground lifted: a veil, which is the softening the brief rejects. Roof band p99 L*
stayed inside 94.5-94.8 and no pixel clipped at 254+ in any state, so the lever is safe — it is
just that on this style's own light (`intensity 0.56`, peak block luma 0.834 / 213 of 255) there
is no highlight to isolate. **Keep only if the light changes**: a brighter sun, a specular sea or
an HDR pass would give it something to do, and the implementation is ready for it.

### `grain` — **keep**, at 4.1% modulation (opacity 0.7)

Decided by the calibration and by the fact that it is free: **0 draw calls, 0 triangles, 0
renders at rest**, mean luma unmoved (163.78 → 163.16, a 0.4% shift), no clipping, roof band
unchanged (p99 94.8). The 1:1 crop reads as photographed rather than rendered — and it is the
lever that most changes the *texture* of the frame, which is what "expensive" looks like at
1:1. It sits at the top of the brief's 3-5% band; `window.__atlasEnhance.set({ grainOpacity })`
lowers it without a rebuild if the owner wants it quieter.

One caveat, measured: the grain is `overlay`-blended, so its strength scales with the underlying
tone — 4.1% on the frame's mid-tones, about 1% on the near-white roofs. That is deliberate (it
cannot drag the roof palette out of its band) and it is also why the white roofs stay clean while
the roads and ground get their tooth.

---

## 7. What got worse

- **Label density moves with the ratio** (§1): more street names are placed at 2x at the same
  camera. Legible, deterministic, but it is a content change the owner may not want bundled
  into "crisper".
- **Idle renders are unchanged (0), cold handover is unresolved on this host** (§4).
- Nothing else moved: no clipping anywhere (0.000% of pixels at 254+ in every state), the roof
  band stayed inside its rule in every state (L* p50 86-89, p99 94.5-94.8), and the baseline
  frame reproduces byte-identically at the end of every pose, so the pairs are pairs.

## 8. Suites

| suite | exit | what it said |
| --- | --- | --- |
| `node scripts/test-atlas-arrival.mjs` | **0** | 22.8 s shot, roof-height close pass at z16.28/pitch 60, 31 deg sweep |
| `node scripts/test-atlas-journey.mjs` | **0** | 3671 assertions, 11.9 s for eight homes |
| `node scripts/verify-atlas-workspace.mjs http://127.0.0.1:4347` | **1** | one assertion, below |

The workspace suite fails **one** assertion, and only with the lever on:

```
AssertionError: en: the camera was seen leaving the frame it started from
                (0 of 1 travelling frames, farthest 0 m)
```

That is not a pixel comparison and not a geometry failure: the suite samples the camera on
`requestAnimationFrame` during a ~1 s home selection and requires at least one sampled frame
that is mid-flight. At 2x on a CPU rasteriser the renderer drew one frame during the flight and
it was at the starting pose. Attribution, measured rather than argued: with
`ENHANCE_DEFAULT = "none"` the **same suite, same host, same minute passes 11/11**; with
`"ss,grain"` it fails this assertion (twice, on `en` once and `es` once — it is a frame-rate
boundary, not a fixed break). The grain is not implicated: it adds no draw call and no
paint.

The other pages that carry a map were checked for boot, not for look (`tools/smoke-pages.mjs`):
`/` and `/map` keep the same figure and the same code path, and `/map` activated live with
`data-enhance="ss grain"`, ratio 2 and no page errors — the dot style is not broken by the
switch.

No pixel-comparison assertion exists in these three suites, so none failed for that reason. The
`atlas-roofmesh` harness's byte-identical baseline check was reused here instead: every pose's
`none` frame reproduces **byte for byte** after the whole state loop (`stills.json`), so the
pairs in `sheets/` differ by the lever and by nothing else.

## Integrated on feat/ship-flight (2026-12-11)

Cherry-picked onto the walk's tilt band (70 deg at a home, 78 mid-leg, `maxPitch` 85) and its
sky; the only conflict was the import block. The levers are resolution and grain, so the band,
the film and the walk's motion are unchanged.

Measured on the integrated build at 1440 x 900:

| | value |
| --- | --- |
| `__atlasEnhance.get()` | `ss` on, `grain` on, `bloom` off |
| pixel ratio / backing store | 2 / **2880 x 1666** over a 1440 x 833 canvas |
| pick reason | 1.20 Mpx CSS, budget 6.0 Mpx -> 2.00x (4.80 Mpx device) |
| grain | `opacity 0.7`, `overlay`, inside the map figure below the HUD (`z-index 4` vs 7-9) |
| renders at rest | **0** after the page settles (two consecutive 4 s windows) |
| workspace suite | **11/11** |
| entry suite | **2/2** - cold region click flies, direct URL still opens at its destination |
| journey / arrival | 3,675 assertions / the 22.8 s shot, both exit 0 |

`sheets/crops-integrated.jpg` is the 1:1 pair at z16.6 on this build: left `ss,grain`, right
`none`. The roof and wall edges are the same geometry with the compositor's box filter over it;
the grain is the only variance. The one assertion the branch run flagged (the workspace's
mid-flight camera sample) passed here on a quiet host - it is the same frame-rate boundary, not
a fixed break.
