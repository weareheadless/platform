# Costa Atlas: the living miniature, plan to the reference

Destination (owner, 2026-12-12): the coast as a handmade scale model seen through a tilt-shift
lens. It should be warm, alive at rest (capped), and stay the background. Listings appear one
after another on scroll, or on click, with pictures and data.

The reference is the four frames in `concepts/`. Each is a restyle of a real capture at a
fixed pose, so the app can be compared to them pixel for pixel at the same pose:

| frame | pose (center, zoom/pitch/bearing) | clock |
|---|---|---|
| `01-close-day.png` | -87.4619, 20.1986 · 16.3 / 70 / 100.68 | 12:30, 2026-12-12 |
| `02-coast-day.png` | -87.443, 20.185 · 13.2 / 60 / 100 | 12:30 |
| `03-close-night.png` | as 01 | 21:00 |
| `04-listing-reveal.png` | as 01, one listing selected | 12:30 |

Rule for every round: no new data layer unless a reference trait below needs it. Every round
ends with the comparison script (section V) run at the four poses, and a round that does not
move its metrics toward the reference does not ship.

## I. What the reference has that the app does not

Read from the frames against `concept-base/` (today's live look):

1. **Light.** One warm golden grade over everything; soft cast shadows; dark contact where a
   building meets the ground. Today: neutral, no midday shadow, buildings float.
2. **Lens.** Sharp band through the focus, blur growing to the top and bottom. Today: none.
3. **Canopy.** The ground almost disappears under dense, rounded, sunlit tree crowns. Lots
   read green and textured, not as flat colour washes. Today: flat green and salmon fills,
   with a grain pattern.
4. **Roads.** Thin, warm sand lines, quiet. No grey bands, no casings, almost no names.
   Today: grey casings, many names, price labels.
5. **Buildings.** A mixed model palette: warm white, cream, terracotta, a few brick red.
   Small dark window recesses; light roofs with small details; edges slightly darker. Today:
   uniform tan, little variation between buildings.
6. **Sea.** Luminous turquoise with a lighter shallow band and a white foam line at the beach,
   sun glitter, slow cloud shadows. Today: one flat turquoise (correct base), no foam, no
   glitter, no clouds.
7. **Night.** Black-green ground, windows glowing amber in most buildings, warm dots of
   street lights along the roads, a moon path. Today: brown ground, grey roads, few lit
   windows, no street lights.
8. **Listing moment.** The hero building glows warm with a light outline. A lantern on a thin
   stem rises from its roof, and a white photo card with one line of data floats above. Other
   listings are thin dim beacons. Today: flat dots and price text.
9. **Life (not in a still, required by the owner).** Water, trees and clouds move at rest,
   capped.

## II. Rounds, in order

Each round has an owner session, a "done when" and a budget. Budgets are deltas at the close
pose, settled, against the previous round.

### R1. Light and lens (in progress, child ses_d9389063affe4m0dGyH0FXgn9y)
- Tilt-shift post pass: focus band at the camera target, strength by pitch (0 below 30°, full
  at 60°); DOM labels and pins stay sharp.
- Contact occlusion: a soft dark halo under every footprint from the existing heights source.
- Warm grade and vignette as clock palette keys (day golden, night unchanged).
- Ambient driver: about 30 fps while visible; 0 when hidden, under reduced motion, or on
  battery below 20%. First consumer: sea glitter.
- `?miniature=off` gives today's look exactly.
- Done when: lens and warmth metrics (V.2, V.3) are within tolerance at 01 and 02.
- Budget: ≤ +2 full-screen draws, ≤ +3 ms frame on swiftshader, 0 bytes.

### R2. Sun shadows
- `shadows.bin` (per-building convex hull and height, z15, LOD prefix), data build running.
- Runtime layer: hulls swept along the clock sun by height / tan(elevation), alpha around
  0.20 (tuned against 01); none at night.
- Done when: the shadow metric (V.4) is within tolerance at 01 at 12:30, and shadows rotate
  with the clock (09:00 / 12:30 / 16:30 stills).
- Budget: ≤ 250 KB cold at z16.3, ≤ 400 KB at z14.5, ≤ +3 draws.

### R3. Canopy
- Tree renderer (child ses_d93c8735bffeCMt1NUbtz1ifsS) restyled to the reference: rounded,
  clumped crowns, sunlit top and shaded underside, slightly varied greens, a contact shadow.
- Density: in tree-cover land-cover cells, fill the gaps between the 7.18M real crowns with
  instanced fill crowns, so lots read as canopy, not as flat colour. Thinned with zoom.
- Land-cover flat fills go under the canopy and their saturation drops; the grain pattern
  retires once the canopy covers it.
- Done when: the green-share and ground-texture metrics (V.5) are within tolerance at 01
  and 02.
- Budget: ≤ +600 KB cold, ≤ +8 draws, ≤ +500k triangles at z16.3.

### R4. Subtract: ground, roads, labels
- Roads: one warm sand colour, no casing above z14, width −40%, contrast to the ground
  ≤ 1.3:1 by day.
- Labels: street names only at z ≥ 17 and only for primary roads; POI dots off by default.
  Price labels go; listings speak through the R7 beacons.
- Land-use washes (salmon built-up, etc.) removed or merged into the ground tone.
- Done when: the road-share metric (V.6) is within tolerance; the label count at 01 is ≤ 5.
- Budget: negative or zero.

### R5. Building palette
- Per-building colour from a stable hash over the reference palette: warm white 35%,
  cream 30%, sand 15%, terracotta 15%, brick 5%. Light roofs; walls take the grade.
- A darker band at the top of each wall and a slightly lighter roof rim read as a bevel.
  Windows stay from round 1 (openings), tinted as recesses.
- Done when: the building palette metric (V.1, building mask) is within tolerance at 01.
- Budget: 0 bytes (computed in the style), ≤ +1 draw.

### R6. Sea
- Keep one turquoise (owner rule). Add a lighter shallow band of about 60 m at the shore, a
  white foam line that moves, sun glitter on the sun-path side, and cloud shadows (shared with
  the land).
- Done when: the sea metrics (V.7) are within tolerance at 02, and glitter and foam move
  under the driver.
- Budget: inside the existing sea pass (+0 draws), ≤ +1 ms.

### R7. Listing reveal (the product moment)
- Beacons: every listing in view is a thin stem with a small dim light on its building roof,
  drawn in the map (so they take depth and tilt-shift), not as DOM dots.
- Selected listing: the building gets a warm glow and an outline (feature-state). The lantern
  rises (~400 ms, eased) and casts a small shadow. The photo card (DOM, anchored to the
  lantern top, kept inside the safe area) unfolds with photo, price, beds and area. The rest
  of the town drops 15% in saturation.
- Scroll: the existing spatial-tour walk; each home of scroll settles, then reveals. Leaving
  folds the card back into a beacon. Click on a beacon: the existing click arc, then the
  reveal. Deep link: arrive revealed.
- Phone: the card docks to the bottom sheet; the lantern stays in the map.
- Done when: the reveal checks (V.8) pass, and 04 compares within tolerance with the card
  hidden.
- Budget: ≤ +2 draws; card images lazy, ≤ 120 KB each at 2x.

### R8. Life
- On the R1 driver, all capped: canopy sway (vertex shader, by height, gusts), drifting cloud
  shadows (one noise texture over land and sea), sea glitter and foam (R6), night window
  flicker (a few percent of windows changing slowly), and a handful of boats on the sea along
  the shore.
- Done when: the motion checks (V.9) pass.
- Budget: alive at rest ≤ 30 renders/s, ≤ 4 ms per frame on swiftshader at the close pose; 0
  renders hidden or under reduced motion.

### R9. Night
- Lit windows on most buildings by night (hash, warm amber 2700 K). Street-light dots spaced
  ~30 m along the existing road lines (generated client-side from road geometry, no new data).
  Ground to a black-green; roads faint warm.
- Done when: the night metrics (V.10) are within tolerance at 03.
- Budget: ≤ +2 draws, 0 bytes.

### R10. Polish and the phone
- Full pass at 390×844 and 1440×900 on every pose: the cold opening flight, the walk, a
  reveal and the night.
- Real devices: one mid-range Android and one iPhone (frame pacing, battery drain over 5 min
  alive at rest, thermal).

## III. Order and parallelism

R1 and R2 run now (R2's data is building). R3 starts when the tree renderer lands. R4 and R5
are small and can run in parallel with R3. R6 follows R1 (same pass). R7 can start in parallel
after R1, since it touches its own layer and the DOM. R8 follows R3 and R6. R9 follows R5. R10
is last.

## IV. Cross-cutting rules

- Every round has `?miniature=off` (and its own sub-switch), so before and after compare at
  the same build.
- Nothing ships to test unless the lead has reviewed its stills and metrics. Release
  steps follow the brief's deploy path; the shared dispatcher is never touched without the
  owner's word.
- The cold opening budget stays 3.5 s, the approach 1.76 s; report deltas.
- The flight/walk camera, scroll selection and attribution are untouched except by R7's
  reveal.

## V. Validation (the finish line)

One script, `scripts/compare-art-reference.mjs`, captures the app at the four poses (headed,
swiftshader, UI hidden, 1440×900; the reveal with its card hidden), scales the reference to the
same size and computes the metrics below. It writes a sheet (app | reference side by side), a
JSON report and a PASS/FAIL per metric. The tolerances are set once from the reference itself
and do not move to fit a render.

Masks come from the app: sea, building and road masks read from the map (feature query
painted to an offscreen ID frame, or per-layer solo renders), and the same masks are applied to
the reference, which shares the geometry because it is a restyle of the same pose.

1. **Palette.** 8-colour k-means in CIELAB per mask (whole frame, buildings, ground, sea).
   Mean matched ΔE2000 between app and reference: ≤ 10 whole frame, ≤ 12 per mask.
2. **Warmth and tone.** Mean L*, a* and b* over land: |ΔL*| ≤ 5, |Δb*| ≤ 4, |Δa*| ≤ 3.
3. **Lens.** Laplacian variance in the top 15% and bottom 15% bands divided by the middle
   band: within ±25% of the reference ratio at 01 and 02. At pitch < 30 the ratio is ≥ 0.9
   (no blur).
4. **Shadow.** Share of land pixels darker than the local median by more than 12 L*: within
   ±30% of the reference at 01.
5. **Canopy.** Green share of land pixels (hue 75–150°, C* > 12): within ±8 points of the
   reference. Ground texture (local L* standard deviation, 9 px): within ±25%.
6. **Roads.** Share of near-neutral grey (|a*|, |b*| < 4, L* 55–85) on land: ≤ 3% and
   within +2 points of the reference.
7. **Sea.** Mean hue of sea within ±6°; shallow band lighter by 6–15 L* at the shore than
   200 px offshore; glitter: ≥ 0.3% of sea pixels above L* 90 on the sun side by day.
8. **Reveal (functional).** On scroll, every listing in order: exactly one hero lit, one
   lantern, one card, card fully inside the viewport; card visible ≤ 700 ms after the camera
   settles. Click on a beacon: the same, no navigation. Deep link: arrives revealed. Leaving:
   0 cards. Phone: the card is in the sheet, the lantern visible. 0 console errors.
9. **Motion.** At rest and visible: 25–31 renders/s for 10 s, and frame-to-frame pixel
   change > 0 in water and canopy. Hidden tab: 0 renders/s. `prefers-reduced-motion`: 0 at
   rest. Battery-low simulation: 0.
10. **Night.** Share of warm-lit pixels (L* > 60, hue 40–90°) on land within 0.5× to 1.5× of
    03; street-light dots present along ≥ 70% of primary road length in frame.
11. **Cost.** The deltas named in each round, summed, against the R0 baseline: draws, frame
    time, cold bytes, opening flight. Cold opening ≤ 3.5 s, approach ≤ 1.76 s.
12. **Owner verdict.** The sheet goes to the owner as app | reference pairs at all four poses
    plus a 20-second screen recording (opening flight → scroll through three listings →
    night). Finished means V.1 to V.11 PASS and the owner says the app reads like the
    reference.

R0 baseline: before R1 lands, the script runs once against today's look
(`?miniature=off`), so every round reports how far each metric moved and where it stands
against its tolerance.
