# Art reference comparison

Generated 2026-12-13T06:00:16.966Z against `http://127.0.0.1:4348` with `?miniature=off`.

Command:

```bash
node scripts/compare-art-reference.mjs http://127.0.0.1:4348 --query miniature=off --poses 01,02 --skip-motion --out docs/evidence/atlas-palette/compare-after
```

Reference values are measured on the reference frame (scaled to the capture size) with the app's masks; `ref` for V.1 is 0 by
construction (the metric is the app-vs-reference distance). Tolerances are PLAN.md section V verbatim.

`redefined`: the criterion actually applied differs from PLAN.md's form because the reference fails the absolute form on itself (or the plan form is not measurable); see NOTES.md.

| pose | metric | reference | app | tolerance | verdict | redefined |
|---|---|---|---|---|---|---|
| 01-close-day | V1.whole | 0 | 10.00 | mean matched dE2000 <= 10.0 | PASS |  |
| 01-close-day | V1.buildings | 0 | 13.39 | mean matched dE2000 <= 12.0 | FAIL |  |
| 01-close-day | V1.ground | 0 | 11.63 | mean matched dE2000 <= 12.0 | PASS |  |
| 01-close-day | V1.sea | 0 | 11.05 | mean matched dE2000 <= 12.0 | PASS |  |
| 01-close-day | V2.L | 43.68 | 51.89 | |dL*| <= 5.0 | FAIL |  |
| 01-close-day | V2.a | -0.34 | -7.50 | |da*| <= 3.0 | FAIL |  |
| 01-close-day | V2.b | 23.69 | 16.56 | |db*| <= 4.0 | FAIL |  |
| 01-close-day | V3.top_over_mid | 0.0081 | 0.149 | ref below noise floor 0.02: app <= 0.02 (1/4 res) | FAIL | REDEFINED: reference band is textureless; +-25% of a value inside the resampling noise is not measurable |
| 01-close-day | V3.bottom_over_mid | 0.163 | 0.606 | within +-25% of ref (1/4 res) | FAIL | REDEFINED: measured at 1/4 resolution (full-res ratio is resampling noise) |
| 01-close-day | V4.shadow_share | 11.86 | 9.50 | within +-30% of ref (% land px > 12 L* under local median) | PASS |  |
| 01-close-day | V5.green_share | 64.42 | 82.40 | within +-8 points | FAIL |  |
| 01-close-day | V5.ground_texture | 7.71 | 8.29 | within +-25% of ref (mean 9px local L* sd, ground) | PASS |  |
| 01-close-day | V6.grey_share | 0.59 | 2.02 | <= 3% and <= ref + 2 points | PASS |  |
| 01-close-day | V7.sea_hue | 211.30 | 198.60 | within +-6 deg | FAIL |  |
| 02-coast-day | V1.whole | 0 | 10.85 | mean matched dE2000 <= 10.0 | FAIL |  |
| 02-coast-day | V1.ground | 0 | 12.36 | mean matched dE2000 <= 12.0 | FAIL |  |
| 02-coast-day | V1.sea | 0 | 8.78 | mean matched dE2000 <= 12.0 | PASS |  |
| 02-coast-day | V2.L | 40.22 | 41.56 | |dL*| <= 5.0 | PASS |  |
| 02-coast-day | V2.a | -6.67 | -12.47 | |da*| <= 3.0 | FAIL |  |
| 02-coast-day | V2.b | 25.46 | 17.00 | |db*| <= 4.0 | FAIL |  |
| 02-coast-day | V3.top_over_mid | 0.0011 | 0.0129 | ref below noise floor 0.02: app <= 0.02 (1/4 res) | PASS | REDEFINED: reference band is textureless; +-25% of a value inside the resampling noise is not measurable |
| 02-coast-day | V3.bottom_over_mid | 1.02 | 3.33 | within +-25% of ref (1/4 res) | FAIL | REDEFINED: measured at 1/4 resolution (full-res ratio is resampling noise) |
| 02-coast-day | V5.green_share | 93.46 | 84.86 | within +-8 points | FAIL |  |
| 02-coast-day | V5.ground_texture | 10.56 | 6.92 | within +-25% of ref (mean 9px local L* sd, ground) | FAIL |  |
| 02-coast-day | V6.grey_share | 0 | 0.59 | <= 3% and <= ref + 2 points | PASS |  |
| 02-coast-day | V7.sea_hue | 200.70 | 204.40 | within +-6 deg | PASS |  |
| 02-coast-day | V7.shallow_band_dL | 7.61 | -0.28 | 6..15 L* (shore 0-12px vs 190-210px offshore) | FAIL |  |
| 02-coast-day | V7.glitter_pct | 1.10 | 0.001 | >= 0.3% of sun-side sea px above L* 90 | FAIL |  |
| 01 at rest | V9.* | - | - | see PLAN V.9 | SKIPPED (not run: --skip-motion or pose 01 not selected) | |
| - | V8.reveal | - | - | see note | NOT-YET | |
| - | V11.cost | - | - | see note | NOT-YET | |

Capture seconds per browser step (open + settle + frame + 5 solo-mask pairs): {'01+04': 449, '02': 461, '03': None}; total capture 911 s.

NOT-YET:

- **V8.reveal**: NOT-YET: no lantern, photo card or beacon exists (R7). Needs the R7 hooks (hero lit, lantern, card rect, card shown-at time) to wire the scroll/click/deep-link/phone checks.
- **V11.cost**: NOT-YET: per-round deltas (draws, frame ms, cold bytes, opening flight) against this R0; use measure-atlas-cold.mjs / measure-fps.mjs, to be folded in when R1 reports its deltas.

Sheets: `sheet-01-close-day.jpg`, `sheet-02-coast-day.jpg`; masks in `masks/`; app frames `app-*.jpg`.

Registration (reference -> capture, bounded affine; overlap = app sea mask vs reference sea IoU, app outlines vs reference edges NCC):

- 01-close-day: sea IoU 0.777 -> 0.832, boundary NCC 0.172 -> 0.174 (tx 40.9, ty 0.0, sx 0.8658, sy 1.0038, rot 0.0)
- 02-coast-day: sea IoU 0.752 -> 0.916, boundary NCC 0.289 -> 0.338 (tx -0.0, ty -44.9, sx 0.8503, sy 0.9125, rot 0.0)
