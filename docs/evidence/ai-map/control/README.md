# Art reference comparison

Generated 2026-12-14T15:33:33.894Z against `http://127.0.0.1:4348` with `?miniature=on&reveal=off`.

Command:

```bash
node scripts/compare-art-reference.mjs http://127.0.0.1:4348 --query miniature=on&reveal=off --poses 01 --skip-motion --out docs/evidence/ai-map/control
```

Reference values are measured on the reference frame (scaled to the capture size) with the app's masks; `ref` for V.1 is 0 by
construction (the metric is the app-vs-reference distance). Tolerances are PLAN.md section V verbatim.

`redefined`: the criterion actually applied differs from PLAN.md's form because the reference fails the absolute form on itself (or the plan form is not measurable); see NOTES.md.

| pose | metric | reference | app | tolerance | verdict | redefined |
|---|---|---|---|---|---|---|
| 01-close-day | V1.whole | 0 | 7.01 | mean matched dE2000 <= 10.0 | PASS |  |
| 01-close-day | V1.buildings | 0 | 9.32 | mean matched dE2000 <= 12.0 | PASS |  |
| 01-close-day | V1.ground | 0 | 9.94 | mean matched dE2000 <= 12.0 | PASS |  |
| 01-close-day | V1.sea | 0 | 9.93 | mean matched dE2000 <= 12.0 | PASS |  |
| 01-close-day | V2.L | 43.56 | 43.67 | |dL*| <= 5.0 | PASS |  |
| 01-close-day | V2.a | -0.28 | -4.66 | |da*| <= 3.0 | FAIL |  |
| 01-close-day | V2.b | 23.78 | 17.60 | |db*| <= 4.0 | FAIL |  |
| 01-close-day | V3.top_over_mid | 0.0091 | 0.143 | ref below noise floor 0.02: app <= 0.02 (1/4 res) | FAIL | REDEFINED: reference band is textureless; +-25% of a value inside the resampling noise is not measurable |
| 01-close-day | V3.bottom_over_mid | 0.163 | 0.224 | within +-25% of ref (1/4 res) | FAIL | REDEFINED: measured at 1/4 resolution (full-res ratio is resampling noise) |
| 01-close-day | V4.shadow_share | 11.82 | 9.66 | within +-30% of ref (% land px > 12 L* under local median) | PASS |  |
| 01-close-day | V5.green_share | 64.46 | 83.67 | within +-8 points | FAIL |  |
| 01-close-day | V5.ground_texture | 7.70 | 7.14 | within +-25% of ref (mean 9px local L* sd, ground) | PASS |  |
| 01-close-day | V6.grey_share | 0.6 | 1.62 | <= 3% and <= ref + 2 points | PASS |  |
| 01-close-day | V7.sea_hue | 209.60 | 204.60 | within +-6 deg | PASS |  |
| 01 at rest | V9.* | - | - | see PLAN V.9 | SKIPPED (not run: --skip-motion or pose 01 not selected) | |
| - | V8.reveal | - | - | see note | NOT-YET | |
| - | V11.cost | - | - | see note | NOT-YET | |

Capture seconds per browser step (open + settle + frame + 5 solo-mask pairs): {'01+04': 573, '02': None, '03': None}; total capture 574 s.

NOT-YET:

- **V8.reveal**: NOT-YET: no lantern, photo card or beacon exists (R7). Needs the R7 hooks (hero lit, lantern, card rect, card shown-at time) to wire the scroll/click/deep-link/phone checks.
- **V11.cost**: NOT-YET: per-round deltas (draws, frame ms, cold bytes, opening flight) against this R0; use measure-atlas-cold.mjs / measure-fps.mjs, to be folded in when R1 reports its deltas.

Sheets: `sheet-01-close-day.jpg`; masks in `masks/`; app frames `app-*.jpg`.

Registration (reference -> capture, bounded affine; overlap = app sea mask vs reference sea IoU, app outlines vs reference edges NCC):

- 01-close-day: sea IoU 0.75 -> 0.817, boundary NCC -0.024 -> -0.02 (tx 47.0, ty 0.0, sx 0.8522, sy 0.9939, rot -0.0)
