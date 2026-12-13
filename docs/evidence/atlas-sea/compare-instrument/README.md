# Art reference comparison

Generated 2026-12-13T17:47:12.765Z against `http://127.0.0.1:4348` with `?miniature=on`.

Command:

```bash
node scripts/compare-art-reference.mjs http://127.0.0.1:4348 --query miniature=on --out docs/evidence/atlas-sea/compare-instrument --poses 02 --skip-motion
```

Reference values are measured on the reference frame (scaled to the capture size) with the app's masks; `ref` for V.1 is 0 by
construction (the metric is the app-vs-reference distance). Tolerances are PLAN.md section V verbatim.

`redefined`: the criterion actually applied differs from PLAN.md's form because the reference fails the absolute form on itself (or the plan form is not measurable); see NOTES.md.

| pose | metric | reference | app | tolerance | verdict | redefined |
|---|---|---|---|---|---|---|
| 02-coast-day | V1.whole | 0 | 9.46 | mean matched dE2000 <= 10.0 | PASS |  |
| 02-coast-day | V1.ground | 0 | 10.90 | mean matched dE2000 <= 12.0 | PASS |  |
| 02-coast-day | V1.sea | 0 | 6.97 | mean matched dE2000 <= 12.0 | PASS |  |
| 02-coast-day | V2.L | 40.28 | 40.13 | |dL*| <= 5.0 | PASS |  |
| 02-coast-day | V2.a | -6.66 | -4.42 | |da*| <= 3.0 | PASS |  |
| 02-coast-day | V2.b | 25.46 | 17.42 | |db*| <= 4.0 | FAIL |  |
| 02-coast-day | V3.top_over_mid | 0.0011 | 0.161 | ref below noise floor 0.02: app <= 0.02 (1/4 res) | FAIL | REDEFINED: reference band is textureless; +-25% of a value inside the resampling noise is not measurable |
| 02-coast-day | V3.bottom_over_mid | 1.02 | 1.30 | within +-25% of ref (1/4 res) | FAIL | REDEFINED: measured at 1/4 resolution (full-res ratio is resampling noise) |
| 02-coast-day | V5.green_share | 93.44 | 94.37 | within +-8 points | PASS |  |
| 02-coast-day | V5.ground_texture | 10.56 | 6.42 | within +-25% of ref (mean 9px local L* sd, ground) | FAIL |  |
| 02-coast-day | V6.grey_share | 0 | 0.21 | <= 3% and <= ref + 2 points | PASS |  |
| 02-coast-day | V7.sea_hue | 200.40 | 204.40 | within +-6 deg | PASS |  |
| 02-coast-day | V7.shallow_band_dL | 7.66 | 8.89 | 6..15 L* (shore 0-12px vs 190-210px offshore) | PASS |  |
| 02-coast-day | V7.glitter_pct | 1.34 | 0.508 | >= 0.3% of sun-side sea px above L* 90 | PASS |  |
| 01 at rest | V9.* | - | - | see PLAN V.9 | SKIPPED (not run: --skip-motion or pose 01 not selected) | |
| - | V8.reveal | - | - | see note | NOT-YET | |
| - | V11.cost | - | - | see note | NOT-YET | |

Capture seconds per browser step (open + settle + frame + 5 solo-mask pairs): {'01+04': None, '02': 173, '03': None}; total capture 174 s.

NOT-YET:

- **V8.reveal**: NOT-YET: no lantern, photo card or beacon exists (R7). Needs the R7 hooks (hero lit, lantern, card rect, card shown-at time) to wire the scroll/click/deep-link/phone checks.
- **V11.cost**: NOT-YET: per-round deltas (draws, frame ms, cold bytes, opening flight) against this R0; use measure-atlas-cold.mjs / measure-fps.mjs, to be folded in when R1 reports its deltas.

Sheets: `sheet-02-coast-day.jpg`; masks in `masks/`; app frames `app-*.jpg`.

Registration (reference -> capture, bounded affine; overlap = app sea mask vs reference sea IoU, app outlines vs reference edges NCC):

- 02-coast-day: sea IoU 0.743 -> 0.905, boundary NCC 0.099 -> 0.127 (tx -0.0, ty -45.4, sx 0.8505, sy 0.9162, rot 0.0)
