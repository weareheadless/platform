# R9 night — what changed and what the instrument says

The hour is the concept's own: a dark town with lit windows over a deep blue-violet sky, the sea
a dark field with the moon's path, and the street as the town's lit surface. Daylight, dusk,
sunset and golden are untouched; every colour below lives in the NIGHT keyframe of
`front/src/designs/atlas/lib/clock.mjs` and the night branch of `applyClockLight` /
`applyModelLook` in `map-client.ts`.

## The five defects this round fixes

1. **The town was a pale model.** The night roof ramp, the rim/ridge/gear detail and the wall
   families were never clocked, so the daylight creams survived after dark, lit by a 0.32 warm
   overhead and an 0.85 emissive floor. Measured against the concept, 85 % of the reference's
   building pixels sit below L\* 40. Night now has its own roof ramp, rim, ridge and gear values
   (neutral, L\* 17–30) and its own wall families, and the light is a dim warm floor; the windows
   and the street lamps are the frame's only bright values.
2. **The lit windows were on one façade.** The archive builds every opening 0.30 m proud of its
   own wall, and the style *also* translated the slab 4.4 m north. South- and east-facing windows
   were pushed inside the building and invisible; north ones floated off the wall as gold posts.
   The translate is gone, so every façade lights up.
3. **The `--merged` road twins kept daylight sand.** Above z14 the close pose draws the rebuilt
   merged carriageways, and those copies were never given the hour's paint. The night road paint
   now reaches them (`withMerged`), which is what the close pose actually reads.
4. **The sky rendered dusty rose.** Measured (100, 83, 85) at the top of the frame against the
   reference's (42, 40, 85). The night sky is now a deep blue-violet with a violet-pink horizon
   band.
5. **The sea was too light and too green.** The measured water read b\* −4 where the reference
   sits at −16; the palette is given more chroma and less value, not more lightness.

Two additions, both clock-gated and invisible by day (opacity 0 draws nothing):
`road-glow`, a wide pale-warm halo over each carriageway so the street is a lit surface rather
than a black ribbon with dots, and the lamps as warm points with a short halo inside it.

## Metrics (pose 03, `miniature=on&reveal=off`)

| metric | R0 | R9 | tolerance | verdict |
|---|---|---|---|---|
| V1.whole | 17.48 | 9.29 | ≤ 10.0 | PASS |
| V1.buildings | 25.43 | 8.46 | ≤ 12.0 | PASS |
| V1.ground | 11.97 | 9.30 | ≤ 12.0 | PASS |
| V1.sea | 20.66 | 11.64 | ≤ 12.0 | PASS |
| V10.warm_lit | 2.27 | 0.12 | app/ref in 0.5–1.5 | FAIL |
| V10.street_lights | 0.829 | 0.661 | app ≥ 0.7 × ref | PASS |

**`warm_lit` fails and the failure is structural, not a colour error.** The metric counts frame
area that is bright (L\* > 60) *and* saturated warm (C\* > 20): in practice lit glass. The
reference frame carries 15,180 such pixels (1.14 %); ours carries 1,600 (0.12 %). The cause is
the data, not the paint: `roofs.pmtiles` builds windows on `OPEN_FACADES = 2` façades per
building, ~1 window per 1.8 m of façade, so the lit glass of 21 m-wide residential blocks at
z16.3 is a fraction of an illustration's glazed resort towers. The reference frame carries 15,180
such pixels (1.14 % of the frame); ours carries about 1,500 (0.12 %). Two levers were measured and
both are wrong for the look: a saturated lit street (`#ff9d4d` at 0.45) reached 0.238 but read as
orange lava on every carriageway, and brightening the street further only trades the look for
the number. The honest fix is a rebuild of `roofs.pmtiles` with `OPEN_FACADES = 4` and denser
window bands — a data round, not a night round; it is queued, not smuggled in here.

## Method

`node scripts/compare-art-reference.mjs http://localhost:4362 --query miniature=on&reveal=off
--poses 03` against `docs/art-direction/concepts/03-close-night.png`; frames, masks and the
verdict sheet in this directory. `app-03-close-night.jpg` is the frame the numbers were measured
on.
