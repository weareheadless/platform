# compare-art-reference: notes

Instrument for PLAN.md section V: `scripts/compare-art-reference.mjs` (capture, solo-render
masks, V.9 render counts) + `scripts/compare-art-reference.py` (metrics, sheets, report.json,
README). Run it only when the branch is quiet: a dev-server HMR reload restarts the step
(up to 3 tries), and edits landing mid-run give a mixed build.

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

## Tolerance findings (measured on the reference; tolerances not changed)

1. **Masks do not transfer exactly.** The references are restyles, not pixel-faithful: app sea
   mask vs the reference's own turquoise has IoU 0.77 (01, 02) and 0.58 (04; its horizon sits
   higher). Shore-based and sea metrics read the wrong pixels on the reference. Proposed fix:
   register each reference to its capture (ECC homography on edges) before applying masks, or
   for sea metrics use the reference's own colour-segmented sea.
2. **V.7 shallow band is degenerate at 02.** With the app mask the reference reads -36.6 L*
   (the mask's shore lands on the reference's dark canopy); with the reference's own sea mask
   it reads -0.6 L*. The reference does not meet 6-15 L* either way: its offshore sea is
   brightened by haze and glitter. Proposed fix: measure the band on chroma/hue (shallow =
   lighter *and* less saturated), or as "within ±X of the reference's value" after fix 1. At
   01 it is unmeasurable (no sea 190+ px from land).
3. **V.7 glitter is mask-sensitive.** Reference 2.12% with the app mask (includes misaligned
   beach/foam), 0.04% with its own sea mask (which drops the white glitter by its chroma
   floor). Fix 1 settles it.
4. **V.10 street lights is degenerate at 03.** The reference reaches 0.39 coverage of primary
   road pixels (0.53 at 20 px), below the ≥ 0.70 tolerance. Proposed fix: ≥ 0.7x the
   reference's own coverage measured the same way, after fix 1.
5. **V.3 lens ratios sit on a near-zero floor.** Reference top/mid 0.001-0.002, bottom/mid
   0.010-0.012: the top band is near textureless (heavy blur + sea/sky). ±25% of 0.002 is a
   band of 0.001 that resampling noise alone can cross. Proposed fix: measure on land pixels
   only (reference 0.015 / 0.010 at 01) or compare log-ratios (±0.3 in ln).
6. **V.10 warm-lit counts pale walls.** L* > 60, hue 40-90 with no chroma floor gives the app
   9.9% (bone walls) vs reference 1.4%; with C* > 20 the app is 0.13% vs 1.36%. Reported as
   specified; a chroma floor would make it a lit-window metric.
7. **V.1 buildings at 02 does not apply**: at z13.2 there are no extrusions and the flat
   footprints cover 98 px. 02 compares whole, ground and sea only.
