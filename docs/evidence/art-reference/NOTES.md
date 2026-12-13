# compare-art-reference: notes

Instrument for PLAN.md section V: `scripts/compare-art-reference.mjs` (capture, solo-render
masks, V.9 render counts) + `scripts/compare-art-reference.py` (registration, metrics, sheets,
report.json, README). Run it only when the branch is quiet: a dev-server HMR reload restarts
a step (up to 3 tries), and edits landing mid-run give a mixed build.

Full run (R0 baseline):

```bash
node scripts/compare-art-reference.mjs http://127.0.0.1:4348 --query miniature=off --out docs/evidence/art-reference/r0
```

Poses: 01 close day (12:30, plus V.9 at rest: visible, hidden tab, reduced motion, battery
0.15), 02 coast day, 03 close night (21:00), 04 listing reveal (01 pose, nearest listing to the
reference hero marked with feature-state `selected`; `COMPARE_ART_SELECT=event` drives the real
reveal once R7 exists). `--poses 02 --skip-motion` gives a single-pose dry run.

Free parameters the plan leaves open are in `PARAMS` in the .py (same for app and reference):
k-means sample/seed, middle lens band = central 15% rows, local median 31 px (V.4), shore band
0-12 px vs 190-210 px from land (V.7), sun side = screen half towards the NOAA sun azimuth,
lamp = amber (C* > 20) local peak (L* > 15 over a 15 px median) within 12 px of a primary road
(V.10). Masks are eroded 2 px. "Land" = rendered ground minus sea; "ground" = land minus
buildings.

## Registration (reference -> capture)

The PNG references carry no metadata (no pose, no text chunks). Their frame geometry is known
from the plan and the concept-base captures: 1440x833 map element, restyled to 1536x864; the
plain resize back to 1440x833 undoes that. What remains is the restyle's own drift (horizon
height, coast line, town extent). The .py removes it with a bounded affine (shift <= 120 px,
per-axis scale 0.85-1.18, rotation <= 3 deg), chosen to maximise 0.5 x sea IoU + 0.5 x
boundary NCC against the app's own sea and building masks, at 1/4 resolution, grid start +
Nelder-Mead. Pixels the warp pulls from outside the reference are excluded from every metric.

Tried and rejected: SIFT + RANSAC homography against the concept-base captures (6 inliers at
02 and 04, the fit flips the frame), unbounded ECC homography on class images (stretches the
02 coast over the frame: sea IoU 0.99 with the town gone), dense optical flow on top (raises
edge correlation but lowers sea IoU at 01 and 03, so it invents correspondences).

Overlap, plain resize -> registered (from the trial captures at the same poses):

| pose | sea IoU | boundary NCC | affine |
|---|---|---|---|
| 01 | 0.777 -> 0.837 | 0.172 -> 0.169 | tx 41, sx 0.858, sy 1.002 |
| 02 | 0.752 -> 0.917 | 0.288 -> 0.337 | ty -45, sx 0.851, sy 0.917 |
| 03 | 0.655 -> 0.677 | 0.268 -> 0.283 | sx 0.994, sy 1.027 |
| 04 | 0.582 -> 0.772 | 0.121 -> 0.204 | tx 43, sx 0.931, sy 1.061 |

Limits: (a) the x-scale sits on its 0.85 bound at 01 and 02; (b) 03's sea IoU is capped by
segmenting a dark-blue night sea on the reference, not by alignment; (c) building outlines do
not overlap at any alignment (boundary NCC <= 0.34): the restyle redrew and densified the town,
so building/road masks select "the same region", not the same buildings. Per-mask palette and
share metrics are distribution comparisons and survive that; nothing in V compares buildings
one to one.

## Redefined because the reference fails the absolute form (or the plan form is unmeasurable)

The .py checks each absolute criterion on the reference itself. If the reference fails it, the
applied criterion becomes "app within the reference's own value +- the stated tolerance" and
the README row says REDEFINED. The rules are fixed in code; no tolerance number was widened.

| metric | plan form | applied form when the reference fails it | status after registration |
|---|---|---|---|
| V3 lens ratios | +-25% of ref, full res | measured at 1/4 res (full-res reference ratio moves 48-118% under resampling/JPEG alone; 4-28% at 1/4). If the reference band is below the 0.02 noise floor (textureless), the criterion is app <= 0.02. | always redefined (resolution); floor rule active at 01 top (ref 0.008) and 02 top (ref 0.001) |
| V7 shallow band | 6..15 L* | \|app - ref\| <= 4.5 L* (half the band) | reference 7.21 after registration: absolute form applies. Was -36.6 before registration (mask on canopy) |
| V7 glitter | >= 0.3% | \|app - ref\| <= 0.3 points | reference 1.09% after registration: absolute form applies |
| V10 street lights | >= 0.70 of primary-road length | app >= 0.70 x reference coverage | redefined: reference 0.42 |
| V10 warm-lit | L* > 60, hue 40-90, app/ref 0.5..1.5 | same with a saturation floor C* > 20 (reference passes; without it the app's pale walls read 9.9% vs 1.4%). Plan form kept in report info. | always redefined |
| V6 grey share | <= 3% and <= ref + 2 | <= ref + 2 only | reference 0-0.6%: absolute form applies |

V.1 stays a distance metric: its reference value is 0 by construction.

V.1 buildings at 02 does not apply: at z13.2 there are no extrusions and the flat footprints
cover 98 px. 02 compares whole, ground and sea only.
