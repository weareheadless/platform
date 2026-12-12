# The warm night

The night keeps the sunset light. The dusk key holds down to −12°, the night key is a warm deep
twilight (violet-blue sky, amber horizon, brown-olive ground), the windows are larger and amber,
and the existing road casings become the pool of street light. No layer and no pass is added.

## Acceptance

At `/explore?city=tulum&hood=aldea%20zama`, UI on for the area camera and UI hidden at z16.3,
1440×900. `before` is the delivered night; `after` is the warm night. Land means the map pixels
that are not water or sky; the area's UI panels are excluded. Hue is LCh; warm share is the
share of land pixels at H 0–80°; glow is the share at H 20–75°, C≥15, L≥50 (windows and road
light).

| case / pose | before H | after H | before C | after C | before <20 | after <20 | before warm | after warm | after glow |
|---|---|---|---|---|---|---|---|---|---|
| 19:00 / area | 103.0° | 81.6° | 6.41 | 9.66 | 39.0% | 8.7% | 10.3% | 37.4% | 0.4% |
| 19:00 / z16.3 | 109.5° | 80.0° | 6.66 | 10.78 | 49.1% | 6.3% | 8.0% | 45.7% | 0.4% |
| 21:00 / area | 89.0° | 77.2° | 5.00 | 9.30 | 43.4% | 14.5% | 11.2% | 57.4% | 0.3% |
| 21:00 / z16.3 | 88.1° | 75.0° | 4.83 | 10.33 | 57.1% | 12.1% | 10.1% | 68.4% | 0.3% |
| 23:00 / area | 89.1° | 77.2° | 5.12 | 9.45 | 43.3% | 14.6% | 10.1% | 56.9% | 0.3% |
| 23:00 / z16.3 | 88.1° | 75.0° | 4.88 | 10.39 | 56.7% | 12.0% | 10.1% | 68.0% | 0.3% |
| full moon 23:00 / area | 88.9° | 77.2° | 4.93 | 9.20 | 43.3% | 14.4% | 11.3% | 57.6% | 0.3% |
| full moon 23:00 / z16.3 | 89.9° | 75.0° | 5.83 | 10.24 | 54.9% | 12.1% | 19.6% | 68.1% | 0.4% |

The land hue moves from green-yellow (88–109°) to the warm side (75–82°), chroma rises 1.5–2×,
the share under L20 falls from 39–57% to 6–15%, and the warm share rises from 8–20% to 37–68%.
The full-moon case keeps its silver sea path at z16.3; the warmth comes from the town, the cool
from the moon. `area-*` and `z16.3-*` carry the before/after pairs.

## Cost

The first pass (`cost-before.json` / `cost-after.json`) was taken 3.2 s after the jump, while
tiles were still arriving; its 321 → 340 pair is not a structural comparison. The controlled run
(`cost-after-settled.json`) waits for `map.loaded() && map.areTilesLoaded()`, measures the warm
night three times, then sets the same layers back to the delivered night's paint values on the
same page and tiles and measures again:

| night | draws / frame | triangles / frame | passes |
|---|---|---|---|
| warm night | 571 | 849,786 | 1 sea pass |
| delivered paint, same tiles | 571 | 849,786 | 1 sea pass |
| delta | **0** | **0** | **0** |

The implementation adds **0 layers and 0 passes**: the windows are the existing `roof-openings`
layer, the street glow is the existing road casings with `line-blur` and the existing road
lines, and the sea pass is unchanged. The same-tile toggle changes only paint values, and the
draw and triangle counts are identical.

## Ramp

`ramp.json` samples every degree from −40° to 30° and takes the largest per-channel material
change between neighbours. Including the sea's `greenInvert` flag, the sunny night step is
0.148, exactly the landscape day's own 0.148. Excluding that flag, both the sunny and landscape
maxima are **0.09176** (the same `sea.warm[2]` step at −18°), so the dusk-to-night ramp has no
step larger than the landscape day's own.

## Suites

| suite | result |
|---|---|
| journey | 3,675 assertions passed |
| arrival | 22.8 s |
| workspace | 11 checks passed |

Logs in `suites/`. The workspace suite also covers the choice flight: it now advances on its
own clock capped at 0.25 s per frame, like the walk, so a stalled software frame shows the arc
instead of landing the whole leg inside one frame. The suite passes at the default 1440
viewport.

## Files

- `area-*`, `z16.3-*` — before/after pairs at 19:00, 21:00, 23:00 and full-moon 23:00.
- `metrics-before.json`, `metrics-after.json`, `summary.json` — every land/water block.
- `cost-before.json`, `cost-after.json` — the draw/triangle measurement.
- `ramp.json` — the per-degree material sweep.
- `masks.json` — the before land/sea masks used by both runs.
