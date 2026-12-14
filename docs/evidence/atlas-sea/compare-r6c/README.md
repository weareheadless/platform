# Art reference comparison

Generated 2026-12-14T02:43:12.840Z against `http://127.0.0.1:4348` with `?miniature=on&reveal=off`.

Command:

```bash
node scripts/compare-art-reference.mjs http://127.0.0.1:4348 --query miniature=on&reveal=off --out docs/evidence/atlas-sea/compare-r6c --poses 01,02 --skip-motion
```

Reference values are measured on the reference frame (scaled to the capture size) with the app's masks; `ref` for V.1 is 0 by
construction (the metric is the app-vs-reference distance). Tolerances are PLAN.md section V verbatim.

`redefined`: the criterion actually applied differs from PLAN.md's form because the reference fails the absolute form on itself (or the plan form is not measurable); see NOTES.md.

| pose | metric | reference | app | tolerance | verdict | redefined |
|---|---|---|---|---|---|---|
| 01-close-day | V1.whole | 0 | 8.19 | mean matched dE2000 <= 10.0 | PASS |  |
| 01-close-day | V1.buildings | 0 | 14.09 | mean matched dE2000 <= 12.0 | FAIL |  |
| 01-close-day | V1.ground | 0 | 9.40 | mean matched dE2000 <= 12.0 | PASS |  |
| 01-close-day | V1.sea | 0 | 8.84 | mean matched dE2000 <= 12.0 | PASS |  |
| 01-close-day | V2.L | 43.60 | 47.63 | |dL*| <= 5.0 | PASS |  |
| 01-close-day | V2.a | -0.27 | -4.48 | |da*| <= 3.0 | FAIL |  |
| 01-close-day | V2.b | 23.76 | 18.11 | |db*| <= 4.0 | FAIL |  |
| 01-close-day | V3.top_over_mid | 0.0086 | 0.157 | ref below noise floor 0.02: app <= 0.02 (1/4 res) | FAIL | REDEFINED: reference band is textureless; +-25% of a value inside the resampling noise is not measurable |
| 01-close-day | V3.bottom_over_mid | 0.161 | 0.236 | within +-25% of ref (1/4 res) | FAIL | REDEFINED: measured at 1/4 resolution (full-res ratio is resampling noise) |
| 01-close-day | V4.shadow_share | 11.82 | 9.14 | within +-30% of ref (% land px > 12 L* under local median) | PASS |  |
| 01-close-day | V5.green_share | 64.38 | 89.27 | within +-8 points | FAIL |  |
| 01-close-day | V5.ground_texture | 7.70 | 7.44 | within +-25% of ref (mean 9px local L* sd, ground) | PASS |  |
| 01-close-day | V6.grey_share | 0.6 | 1.59 | <= 3% and <= ref + 2 points | PASS |  |
| 01-close-day | V7.sea_hue | 209.80 | 204.60 | within +-6 deg | PASS |  |
| 02-coast-day | V1.whole | 0 | 10.12 | mean matched dE2000 <= 10.0 | FAIL |  |
| 02-coast-day | V1.ground | 0 | 9.52 | mean matched dE2000 <= 12.0 | PASS |  |
| 02-coast-day | V1.sea | 0 | 9.07 | mean matched dE2000 <= 12.0 | PASS |  |
| 02-coast-day | V2.L | 40.32 | 39.04 | |dL*| <= 5.0 | PASS |  |
| 02-coast-day | V2.a | -6.59 | -4.52 | |da*| <= 3.0 | PASS |  |
| 02-coast-day | V2.b | 25.57 | 17.54 | |db*| <= 4.0 | FAIL |  |
| 02-coast-day | V3.top_over_mid | 0.001 | 0.229 | ref below noise floor 0.02: app <= 0.02 (1/4 res) | FAIL | REDEFINED: reference band is textureless; +-25% of a value inside the resampling noise is not measurable |
| 02-coast-day | V3.bottom_over_mid | 0.931 | 1.15 | within +-25% of ref (1/4 res) | PASS | REDEFINED: measured at 1/4 resolution (full-res ratio is resampling noise) |
| 02-coast-day | V5.green_share | 93.69 | 94.10 | within +-8 points | PASS |  |
| 02-coast-day | V5.ground_texture | 10.38 | 5.11 | within +-25% of ref (mean 9px local L* sd, ground) | FAIL |  |
| 02-coast-day | V6.grey_share | 0 | 0.21 | <= 3% and <= ref + 2 points | PASS |  |
| 02-coast-day | V7.sea_hue | 199.80 | 203.60 | within +-6 deg | PASS |  |
| 02-coast-day | V7.shallow_band_dL | 8.93 | 8.29 | 6..15 L* (shore 0-12px vs 190-210px offshore) | PASS |  |
| 02-coast-day | V7.glitter_pct | 1.85 | 0.366 | >= 0.3% of sun-side sea px above L* 90 | PASS |  |
| 01 at rest | V9.* | - | - | see PLAN V.9 | SKIPPED (not run: --skip-motion or pose 01 not selected) | |
| - | V8.reveal | - | - | see note | NOT-YET | |
| - | V11.cost | - | - | see note | NOT-YET | |

Capture seconds per browser step (open + settle + frame + 5 solo-mask pairs): {'01+04': 558, '02': 158, '03': None}; total capture 716 s.

NOT-YET:

- **V8.reveal**: NOT-YET: no lantern, photo card or beacon exists (R7). Needs the R7 hooks (hero lit, lantern, card rect, card shown-at time) to wire the scroll/click/deep-link/phone checks.
- **V11.cost**: NOT-YET: per-round deltas (draws, frame ms, cold bytes, opening flight) against this R0; use measure-atlas-cold.mjs / measure-fps.mjs, to be folded in when R1 reports its deltas.

Sheets: `sheet-01-close-day.jpg`, `sheet-02-coast-day.jpg`; masks in `masks/`; app frames `app-*.jpg`.

Registration (reference -> capture, bounded affine; overlap = app sea mask vs reference sea IoU, app outlines vs reference edges NCC):

- 01-close-day: sea IoU 0.749 -> 0.816, boundary NCC -0.027 -> -0.022 (tx 45.2, ty 0.0, sx 0.8508, sy 0.9962, rot -0.0)
- 02-coast-day: sea IoU 0.728 -> 0.886, boundary NCC -0.002 -> 0.005 (tx -0.0, ty -45.1, sx 0.8509, sy 0.9502, rot -0.0)
