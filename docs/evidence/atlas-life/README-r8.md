# R8 — the canopy breathes

R8 is the plan's "life" round (`docs/art-direction/PLAN.md`), and its gate is V.9: the motion
checks. The sea already moves (R6b/R6c); this round adds the canopy, on the same ambient clock.

## What changed

`trees-layer.mjs`, vertex shader only. A slow gust wave over the world plus a leaf-scale
rustle, each phase-offset by the tree's stable seed, displaces the crown horizontally by up to
~2.2 m at the top, a sixth of that at the crown's underside, and the trunk top follows the
crown base so a crown never detaches from its stem. The contact quad stays on the ground. The
gust field is keyed on world metres, so a stand moves as patches, not as one object, and the
pattern does not restart at a tile edge. `u_time` is the ambient driver's clock (the same
seconds the sea uses) and is 0 with `?miniature=off`, so that build is a still canopy.

Cost: no new layer, no new draw, no new request, no new buffer. The sway is two `sin` and one
`clamp` in a vertex program that already runs for the same 33,331 instances; the tree layer's
stats at the close pose are unchanged from R3 (33,331 instances, 1,799,874 triangles, 1 draw,
617,288 B of prefix at z16.3).

## The motion checks

Official instrument, pose 01, query `miniature=on&reveal=off`:

```bash
node scripts/compare-art-reference.mjs http://127.0.0.1:4348 \
  --query "miniature=on&reveal=off" --out docs/evidence/atlas-life --poses 01
```

| metric | app | verdict |
|---|---|---|
| V9.water_moves (mean \|dL*\|, sea, 400 ms) | 1.329 | PASS (> 0) |
| V9.canopy_moves (mean \|dL*\|, canopy, 400 ms) | 0.8015 | PASS (> 0) |
| V9.reduced_motion (renders/s) | 0 | PASS |
| V9.battery_low (renders/s) | 0 | PASS |
| V9.at_rest_visible (renders/s) | 0.6 | **FAIL** (25–31) — the host, not the driver |
| V9.hidden (renders/s) | — | see below |

`sway-crop.png` shows where the motion is: the difference between two frames 400 ms apart sits
on crown edges and nowhere on roofs, walls or roads.

**The visible render rate is a SwiftShader limit, measured before and after this round.** The
ambient driver requests 30 fps; a 1440×833 paint of this scene on the software rasteriser takes
~1.6 s, so the host completes ~0.6 paints/s (the same number R1's lens cost recorded at this
pose: 0.63). On a device the paint fits the 33 ms budget and the driver's 30 Hz cap is what is
observed; the lab cannot produce that number, exactly as the descent's 1.76 s line is a device
target (R6b README). The number is reported, not massaged: the check is FAIL here.

**Hidden.** The instrument's background-tab method does not work under Xvfb on this box: the
page kept reporting `visibilityState "visible"`, so the run marks V9.hidden N/A rather than
claiming a number (`report.json`, `hidden_state`). The driver reads `document.hidden` on
`visibilitychange`, so the visibility API is overridden for the window (the method R1's cost
harness used) and restored after — `hidden-probe.json`:

| state | visibilityState | renders/s | driver |
|---|---|---|---|
| visible | visible | 0.6 | running, fps setting 30, 325 ticks / 24.7 s |
| hidden (override) | hidden | 0 | `paused: "hidden"`, tick clock frozen |
| restored | visible | 0.67 | running |

The harness now uses that method (`scripts/compare-art-reference.mjs`), so the next round's
official run carries a valid V9.hidden. This round's report predates the change.

## The stills this round moves

`report.json` 01 numbers, for the record. They are not R8's gate and none of them changed by
design this round:

| metric | app | ref | verdict |
|---|---|---|---|
| V1.whole | 8.32 | 0 | PASS (≤ 10) |
| V1.ground | 9.63 | 0 | PASS (≤ 12) |
| V1.sea | 9.28 | 0 | PASS (≤ 12) |
| V1.buildings | 15.75 | 0 | FAIL (≤ 12), carried: crowns over the building mask |
| V4.shadow_share | 9.15 | 11.85 | PASS |
| V5.ground_texture | 7.45 | 7.72 | PASS |
| V5.green_share | 89.27 | 64.27 | FAIL, carried |
| V6.grey_share | 1.59 | 0.6 | PASS |
| V7.sea_hue | 204.7 | 210.4 | PASS |

Note on V1/M1 stability: the still is captured with the driver running, so crown phase differs
between runs and V1.buildings moved 14.09 → 15.75 with no building change. Treat it as the
known canopy-over-roofs miss plus a phase wobble, not as a new regression.

## Not in this round

- Land cloud shadows and the shore boats the plan lists under R8: the sea's cloud field already
  drifts; a screen-space shadow over the town is the risky part (it would darken roofs without
  depth) and is not needed for V.9. Boats at z13.2 are sub-pixel. Both stay as polish options,
  not gates.
- Night window flicker is R9's, with the night round.
