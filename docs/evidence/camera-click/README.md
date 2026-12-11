# A choice is one flight

Landed on Aldea Zama at its area frame, then made two deliberate choices far down the
price/newest list. Captured on 2026-12-11 at http://localhost:4341 with Chromium
145.0.7632.6.

| choice | row in the list | position in the spatial tour | direct | sampled ground path | samples | pins raised |
| --- | --- | --- | --- | --- | --- | --- |
| `itza-selva-2` | 10 | 3 | 251 m | 255 m (1.017×) | 3 | itza-selva-2 |
| `adhonai` | 22 | 15 | 1559 m | 1658 m (1.064×) | 10 | adhonai |

- **One pin each, the destination's.** No other slug ever appeared in the DOM during either
  flight; the destination's pin rose 0.02 → 1 and 0.02 →
  1 and stood at 100%.
- **The leg is the chord.** The long choice (1559 m direct) was sampled over
  10 animation frames; the summed ground path is 1658 m,
  **1.064× direct**. The largest single sample step was 270 m, so the camera slid
  continuously instead of hopping.
- **Not the walk in between.** The old journey walked the list's order to the chosen row:
  8289 m through the rows before it, 32.5× the flight's
  255 m. The flight's nearest approach to those rows is asserted in the unit suite, which proves
  the geometry for exactly the seventh row.
- **The arrival is an angle, not a settle.** Bearings went 0° →
  -113° (113°) and -113° →
  -152° (38.7°): the leg bows, so the camera arrives on the
  side it flew in from.
- **The record is the choice.** For both, the record, the list row and the journey's position
  agreed during the flight; the position is the home's tour index, not its row index.

`click-sheet.jpg` is 10 frames pulled from the recorded screen at the sampled camera
frames of the long choice. `click-flight.webm` is that flight itself. Under software WebGL the
page itself only drew a handful of frames per second (10 camera frames over
4.2 s), which is the box, not the animation: the samples are
one per camera frame the page actually produced.

## Not verified here

- **Real GPU and real frame rate.** SwiftShader on a shared machine. The cadence above is not a
  device claim, and the video's smoothness is not evidence of 60 fps.
- **Touch.** A mouse click on a desktop viewport; the phone path calls the same `flyTo`, but a
  real tap was not recorded.
- **Every row.** Two far rows were flown on this area; the code path is the same for each, and
  the unit suite proves the leg's geometry for the seventh row.

## A row without coordinates

`urbano` was clicked afterwards: its record opened (`Urbano`), the row was marked, the camera did not move and no leg was flown — the journey's position stayed 15. A home without coordinates is not on the tour, but it is still a record.

