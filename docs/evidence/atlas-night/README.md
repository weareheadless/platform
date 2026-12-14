# Art reference comparison

Generated 2026-12-14T13:38:14.984Z against `http://localhost:4362` with `?miniature=on&reveal=off`.

Command:

```bash
node scripts/compare-art-reference.mjs http://localhost:4362 --query miniature=on&reveal=off --out docs/evidence/atlas-night-run8 --poses 03
```

Reference values are measured on the reference frame (scaled to the capture size) with the app's masks; `ref` for V.1 is 0 by
construction (the metric is the app-vs-reference distance). Tolerances are PLAN.md section V verbatim.

`redefined`: the criterion actually applied differs from PLAN.md's form because the reference fails the absolute form on itself (or the plan form is not measurable); see NOTES.md.

| pose | metric | reference | app | tolerance | verdict | redefined |
|---|---|---|---|---|---|---|
| 03-close-night | V1.whole | 0 | 9.29 | mean matched dE2000 <= 10.0 | PASS |  |
| 03-close-night | V1.buildings | 0 | 8.46 | mean matched dE2000 <= 12.0 | PASS |  |
| 03-close-night | V1.ground | 0 | 9.30 | mean matched dE2000 <= 12.0 | PASS |  |
| 03-close-night | V1.sea | 0 | 11.64 | mean matched dE2000 <= 12.0 | PASS |  |
| 03-close-night | V10.warm_lit | 1.33 | 0.122 | app/ref in 0.5..1.5 (L*>60, hue 40-90, C*>20) | FAIL | REDEFINED: saturation floor C*>20: without it pale lit walls count as lit (plan form in info) |
| 03-close-night | V10.street_lights | 0.399 | 0.661 | app >= 0.7 x ref coverage | PASS | REDEFINED: reference fails the absolute >= 0.70 |
| 01 at rest | V9.* | - | - | see PLAN V.9 | SKIPPED (not run: --skip-motion or pose 01 not selected) | |
| - | V8.reveal | - | - | see note | NOT-YET | |
| - | V11.cost | - | - | see note | NOT-YET | |

Capture seconds per browser step (open + settle + frame + 5 solo-mask pairs): {'01+04': None, '02': None, '03': 387}; total capture 390 s.

NOT-YET:

- **V8.reveal**: NOT-YET: no lantern, photo card or beacon exists (R7). Needs the R7 hooks (hero lit, lantern, card rect, card shown-at time) to wire the scroll/click/deep-link/phone checks.
- **V11.cost**: NOT-YET: per-round deltas (draws, frame ms, cold bytes, opening flight) against this R0; use measure-atlas-cold.mjs / measure-fps.mjs, to be folded in when R1 reports its deltas.

Sheets: `sheet-03-close-night.jpg`; masks in `masks/`; app frames `app-*.jpg`.

Registration (reference -> capture, bounded affine; overlap = app sea mask vs reference sea IoU, app outlines vs reference edges NCC):

- 03-close-night: sea IoU 0.655 -> 0.678, boundary NCC 0.265 -> 0.278 (tx 0.0, ty 0.0, sx 0.9939, sy 1.0268, rot -0.0)
