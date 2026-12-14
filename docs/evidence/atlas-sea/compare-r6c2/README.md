# Art reference comparison

Generated 2026-12-14T01:56:11.976Z against `http://127.0.0.1:4348` with `?miniature=on&reveal=off`.

Command:

```bash
python3 docs/evidence/atlas-sea/score-r6c2.py
```

Reference values are measured on the reference frame (scaled to the capture size) with the app's masks; `ref` for V.1 is 0 by
construction (the metric is the app-vs-reference distance). Tolerances are PLAN.md section V verbatim.

`redefined`: the criterion actually applied differs from PLAN.md's form because the reference fails the absolute form on itself (or the plan form is not measurable); see NOTES.md.

| pose | metric | reference | app | tolerance | verdict | redefined |
|---|---|---|---|---|---|---|
| 01-close-day | V1.whole | 0 | 8.63 | mean matched dE2000 <= 10.0 | PASS |  |
| 01-close-day | V1.buildings | 0 | 13.84 | mean matched dE2000 <= 12.0 | FAIL |  |
| 01-close-day | V1.ground | 0 | 9.66 | mean matched dE2000 <= 12.0 | PASS |  |
| 01-close-day | V1.sea | 0 | 9.56 | mean matched dE2000 <= 12.0 | PASS |  |
| 01-close-day | V2.L | 43.62 | 47.63 | |dL*| <= 5.0 | PASS |  |
| 01-close-day | V2.a | -0.28 | -4.48 | |da*| <= 3.0 | FAIL |  |
| 01-close-day | V2.b | 23.75 | 18.11 | |db*| <= 4.0 | FAIL |  |
| 01-close-day | V3.top_over_mid | 0.0085 | 0.16 | ref below noise floor 0.02: app <= 0.02 (1/4 res) | FAIL | REDEFINED: reference band is textureless; +-25% of a value inside the resampling noise is not measurable |
| 01-close-day | V3.bottom_over_mid | 0.161 | 0.236 | within +-25% of ref (1/4 res) | FAIL | REDEFINED: measured at 1/4 resolution (full-res ratio is resampling noise) |
| 01-close-day | V4.shadow_share | 11.80 | 9.15 | within +-30% of ref (% land px > 12 L* under local median) | PASS |  |
| 01-close-day | V5.green_share | 64.34 | 89.27 | within +-8 points | FAIL |  |
| 01-close-day | V5.ground_texture | 7.70 | 7.44 | within +-25% of ref (mean 9px local L* sd, ground) | PASS |  |
| 01-close-day | V6.grey_share | 0.6 | 1.59 | <= 3% and <= ref + 2 points | PASS |  |
| 01-close-day | V7.sea_hue | 210.30 | 204.50 | within +-6 deg | PASS |  |
| 02-coast-day | V1.whole | 0 | 10.11 | mean matched dE2000 <= 10.0 | FAIL |  |
| 02-coast-day | V1.ground | 0 | 10.35 | mean matched dE2000 <= 12.0 | PASS |  |
| 02-coast-day | V1.sea | 0 | 7.19 | mean matched dE2000 <= 12.0 | PASS |  |
| 02-coast-day | V2.L | 40.50 | 39.06 | |dL*| <= 5.0 | PASS |  |
| 02-coast-day | V2.a | -6.60 | -4.53 | |da*| <= 3.0 | PASS |  |
| 02-coast-day | V2.b | 25.49 | 17.53 | |db*| <= 4.0 | FAIL |  |
| 02-coast-day | V3.top_over_mid | 0.001 | 0.247 | ref below noise floor 0.02: app <= 0.02 (1/4 res) | FAIL | REDEFINED: reference band is textureless; +-25% of a value inside the resampling noise is not measurable |
| 02-coast-day | V3.bottom_over_mid | 0.995 | 1.12 | within +-25% of ref (1/4 res) | PASS | REDEFINED: measured at 1/4 resolution (full-res ratio is resampling noise) |
| 02-coast-day | V5.green_share | 93.46 | 94.04 | within +-8 points | PASS |  |
| 02-coast-day | V5.ground_texture | 10.49 | 5.12 | within +-25% of ref (mean 9px local L* sd, ground) | FAIL |  |
| 02-coast-day | V6.grey_share | 0 | 0.21 | <= 3% and <= ref + 2 points | PASS |  |
| 02-coast-day | V7.sea_hue | 200.40 | 203.40 | within +-6 deg | PASS |  |
| 02-coast-day | V7.shallow_band_dL | 5.98 | 8.29 | |app - ref| <= 4.5 L* (half the 6..15 band) | PASS | REDEFINED: reference fails the absolute 6..15 L* |
| 02-coast-day | V7.glitter_pct | 1.30 | 0.784 | >= 0.3% of sun-side sea px above L* 90 | PASS |  |
| 01 at rest | V9.* | - | - | see PLAN V.9 | SKIPPED (not run: --skip-motion or pose 01 not selected) | |
| - | V8.reveal | - | - | see note | NOT-YET | |
| - | V11.cost | - | - | see note | NOT-YET | |

Retries (page reloads etc.): 01+04 close day #1: Error: page.evaluate: TypeError: Cannot read properties of undefined (reading 'raw'); 02 coast day #1: TimeoutError: page.waitForFunction: Timeout 300000ms exceeded.

NOT-YET:

- **V8.reveal**: NOT-YET: no lantern, photo card or beacon exists (R7). Needs the R7 hooks (hero lit, lantern, card rect, card shown-at time) to wire the scroll/click/deep-link/phone checks.
- **V11.cost**: NOT-YET: per-round deltas (draws, frame ms, cold bytes, opening flight) against this R0; use measure-atlas-cold.mjs / measure-fps.mjs, to be folded in when R1 reports its deltas.

Sheets: `sheet-01-close-day.jpg`, `sheet-02-coast-day.jpg`; masks in `masks/`; app frames `app-*.jpg`.

Registration (reference -> capture, bounded affine; overlap = app sea mask vs reference sea IoU, app outlines vs reference edges NCC):

- 01-close-day: sea IoU 0.761 -> 0.828, boundary NCC 0.05 -> 0.054 (tx 45.4, ty 0.0, sx 0.8505, sy 0.9963, rot 0.0)
- 02-coast-day: sea IoU 0.736 -> 0.903, boundary NCC 0.072 -> 0.1 (tx -0.0, ty -47.2, sx 0.8509, sy 0.9371, rot -0.0)
