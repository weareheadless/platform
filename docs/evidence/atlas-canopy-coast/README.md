# Art reference comparison

Generated 2026-12-14T05:13:49.052Z against `http://127.0.0.1:4348` with `?miniature=on&reveal=off`.

_(README.md regenerated from report.json after the hand-written round note replaced the instrument's copy; the round note is README-r6d.md.)_

| pose | metric | reference | app | verdict |
|---|---|---|---|---|
| 01-close-day | V1.whole | 0 | 8.56 | PASS |
| 01-close-day | V1.buildings | 0 | 13.65 | FAIL |
| 01-close-day | V1.ground | 0 | 9.79 | PASS |
| 01-close-day | V1.sea | 0 | 9.91 | PASS |
| 01-close-day | V2.L | 43.62 | 47.77 | PASS |
| 01-close-day | V2.a | -0.28 | -4.57 | FAIL |
| 01-close-day | V2.b | 23.76 | 18.13 | FAIL |
| 01-close-day | V3.top_over_mid | 0.0085 | 0.1538 | FAIL |
| 01-close-day | V3.bottom_over_mid | 0.1632 | 0.2363 | FAIL |
| 01-close-day | V4.shadow_share | 11.82 | 9.15 | PASS |
| 01-close-day | V5.green_share | 64.41 | 89.31 | FAIL |
| 01-close-day | V5.ground_texture | 7.7 | 7.44 | PASS |
| 01-close-day | V6.grey_share | 0.6 | 1.59 | PASS |
| 01-close-day | V7.sea_hue | 209.9 | 204.6 | PASS |
| 02-coast-day | V1.whole | 0 | 9.83 | PASS |
| 02-coast-day | V1.ground | 0 | 9.24 | PASS |
| 02-coast-day | V1.sea | 0 | 9.24 | PASS |
| 02-coast-day | V2.L | 40.38 | 39.8 | PASS |
| 02-coast-day | V2.a | -6.63 | -5.68 | PASS |
| 02-coast-day | V2.b | 25.5 | 16.75 | FAIL |
| 02-coast-day | V3.top_over_mid | 0.001 | 0.1985 | FAIL |
| 02-coast-day | V3.bottom_over_mid | 0.9979 | 1.2664 | FAIL |
| 02-coast-day | V5.green_share | 93.49 | 93.54 | PASS |
| 02-coast-day | V5.ground_texture | 10.51 | 6.5 | FAIL |
| 02-coast-day | V6.grey_share | 0.0 | 0.21 | PASS |
| 02-coast-day | V7.sea_hue | 200.0 | 203.6 | PASS |
| 02-coast-day | V7.shallow_band_dL | 7.19 | 8.22 | PASS |
| 02-coast-day | V7.glitter_pct | 1.597 | 0.503 | PASS |

| V.9 | app | verdict |
|---|---|---|
| V9.at_rest_visible | 0.5 | FAIL |
| V9.water_moves | 1.4041 | PASS |
| V9.canopy_moves | 0.8109 | PASS |
| V9.hidden | 0 | PASS |
| V9.reduced_motion | 0 | PASS |
| V9.battery_low | 0 | PASS |

Registration (reference -> capture):
- 01-close-day: sea IoU 0.751 -> 0.815, boundary NCC -0.016 -> -0.011 (tx 43.1, ty 0.0, sx 0.8544, sy 0.9967, rot -0.0)
- 02-coast-day: sea IoU 0.727 -> 0.888, boundary NCC -0.011 -> -0.007 (tx 0.0, ty -46.3, sx 0.8504, sy 0.9303, rot -0.0)

Masks in `masks/`; app frames `app-*.jpg`; sheets `sheet-*.jpg` where present.
