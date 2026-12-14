# Art reference comparison

> R8 (canopy sway) reads this report for V.9: see [README-r8.md](README-r8.md). The still
> metrics below are the round's record; the sway does not change them by design.

Generated 2026-12-14T03:33:59.176Z against `http://127.0.0.1:4348` with `?miniature=on&reveal=off`.

Command:

```bash
node scripts/compare-art-reference.mjs http://127.0.0.1:4348 --query miniature=on&reveal=off --out docs/evidence/atlas-life --poses 01
```

Reference values are measured on the reference frame (scaled to the capture size) with the app's masks; `ref` for V.1 is 0 by
construction (the metric is the app-vs-reference distance). Tolerances are PLAN.md section V verbatim.

`redefined`: the criterion actually applied differs from PLAN.md's form because the reference fails the absolute form on itself (or the plan form is not measurable); see NOTES.md.

| pose | metric | reference | app | tolerance | verdict | redefined |
|---|---|---|---|---|---|---|
| 01-close-day | V1.whole | 0 | 8.32 | mean matched dE2000 <= 10.0 | PASS |  |
| 01-close-day | V1.buildings | 0 | 15.75 | mean matched dE2000 <= 12.0 | FAIL |  |
| 01-close-day | V1.ground | 0 | 9.63 | mean matched dE2000 <= 12.0 | PASS |  |
| 01-close-day | V1.sea | 0 | 9.28 | mean matched dE2000 <= 12.0 | PASS |  |
| 01-close-day | V2.L | 43.68 | 47.64 | |dL*| <= 5.0 | PASS |  |
| 01-close-day | V2.a | -0.29 | -4.48 | |da*| <= 3.0 | FAIL |  |
| 01-close-day | V2.b | 23.71 | 18.12 | |db*| <= 4.0 | FAIL |  |
| 01-close-day | V3.top_over_mid | 0.008 | 0.159 | ref below noise floor 0.02: app <= 0.02 (1/4 res) | FAIL | REDEFINED: reference band is textureless; +-25% of a value inside the resampling noise is not measurable |
| 01-close-day | V3.bottom_over_mid | 0.159 | 0.237 | within +-25% of ref (1/4 res) | FAIL | REDEFINED: measured at 1/4 resolution (full-res ratio is resampling noise) |
| 01-close-day | V4.shadow_share | 11.85 | 9.15 | within +-30% of ref (% land px > 12 L* under local median) | PASS |  |
| 01-close-day | V5.green_share | 64.27 | 89.27 | within +-8 points | FAIL |  |
| 01-close-day | V5.ground_texture | 7.72 | 7.45 | within +-25% of ref (mean 9px local L* sd, ground) | PASS |  |
| 01-close-day | V6.grey_share | 0.6 | 1.59 | <= 3% and <= ref + 2 points | PASS |  |
| 01-close-day | V7.sea_hue | 210.40 | 204.70 | within +-6 deg | PASS |  |
| 01 at rest | V9.at_rest_visible | - | 0.6 | 25..31 renders/s over 10 s | FAIL | |
| 01 at rest | V9.water_moves | - | 1.33 | frame-to-frame change > 0 (mean |dL*|, 400 ms apart) | PASS | |
| 01 at rest | V9.canopy_moves | - | 0.801 | frame-to-frame change > 0 (mean |dL*|, 400 ms apart) | PASS | |
| 01 at rest | V9.hidden | - | 0.4 | 0 renders/s at rest | N/A | |
| 01 at rest | V9.reduced_motion | - | 0 | 0 renders/s at rest | PASS | |
| 01 at rest | V9.battery_low | - | 0 | 0 renders/s at rest | PASS | |
| - | V8.reveal | - | - | see note | NOT-YET | |
| - | V11.cost | - | - | see note | NOT-YET | |

Capture seconds per browser step (open + settle + frame + 5 solo-mask pairs): {'01+04': 718, '02': None, '03': None}; total capture 1075 s.

NOT-YET:

- **V8.reveal**: NOT-YET: no lantern, photo card or beacon exists (R7). Needs the R7 hooks (hero lit, lantern, card rect, card shown-at time) to wire the scroll/click/deep-link/phone checks.
- **V11.cost**: NOT-YET: per-round deltas (draws, frame ms, cold bytes, opening flight) against this R0; use measure-atlas-cold.mjs / measure-fps.mjs, to be folded in when R1 reports its deltas.

Sheets: `sheet-01-close-day.jpg`; masks in `masks/`; app frames `app-*.jpg`.

Registration (reference -> capture, bounded affine; overlap = app sea mask vs reference sea IoU, app outlines vs reference edges NCC):

- 01-close-day: sea IoU 0.748 -> 0.811, boundary NCC -0.032 -> -0.028 (tx 44.0, ty 0.0, sx 0.85, sy 1.0016, rot -0.0)
