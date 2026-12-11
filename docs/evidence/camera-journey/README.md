# The camera is the scroll

One continuous scroll through Aldea Zama, Tulum — 17 homes with a published pin.
Captured on 2026-12-11 at http://localhost:4341.

## The filmstrip

`filmstrip.jpg` is 15 frames of **one** scroll, taken from the browser's own
compositor 0.15–0.59 s apart, at the area zoom. Between every pair of frames the camera
moves (2 m of centre at the least, 50 m at most, and the zoom breathes), the record
follows the home being passed, and the pins rise, hand over and sink — never more than three of
them.

The spacing is the compositor's: under software rendering this box draws one frame every
half-second to a second, so the film is coarser than a real GPU would give — every frame is still
a different moment of the same continuous camera.

`pins.jpg` is the same frames cropped around the tallest pin: the rise from nothing (56% → 79% →
100%), the hold with its label and its contact shadow, the hand-over where the next pin is already
up, and the sink as the journey leaves.

## Timings

A steady wheel scroll of 120 px per event. Pixels are the input; seconds are what this box could
deliver.

| scroll | elapsed | homes passed | px per home | seconds per home |
| --- | --- | --- | --- | --- |
| 1080 px | 12.0 s | 0.61 | 1769 px | 19.73 s |
| 2160 px | 25.6 s | 1.29 | 1680 px | 19.91 s |
| 3240 px | 39.6 s | 1.96 | 1653 px | 20.19 s |
| 4320 px | 59.1 s | 2.64 | 1639 px | 22.43 s |
| 5400 px | 77.9 s | 3.31 | 1631 px | 23.54 s |

- Whole run: 5400 px of scroll, 79.5 s, 3.38 homes passed.
  **1600 px of wheel per home**, measured — the constant is 1600 px, so the
  scroll → camera mapping is exactly what it claims to be whatever the machine does.
- The clock is the machine's: 23.5 s per home here, because each wheel event
  round-trip cost about a second while the map was rendering in software. At a normal 500 px/s
  wheel the same mapping is 3.2 s per home, and a 22-home neighbourhood is
  70 s of travel.
- Pace: **1600 px per home**, and a burst is answered at no more than
  **0.7 homes/s** — a 900 px flick is about a second, not half of one.
- Path: 17 homes with a pin, walked in the spatial tour below, not in the list's
  price/newest order.
- The first rows are cumulative, measured while the camera is still catching up with the
  wheel (the follow lags by about a tenth of a second); the ratio converges on the constant.

## The walk: nearest neighbour, a new side at every home

The page walked the whole area with twenty 1600 px notches. The record's home sequence was:

the-curve → casa-chichil → hermitage-keej-tulum → baktun → distrito-arte → casa-libre-airena → santos → cheen-luum → mar-y-miel → dejavu → muwan → mareah → itza-selva-2 → ardeh → adhonai → magnolia → bodhi

That is the nearest-neighbour tour (each step is the nearest home not yet visited), not the
list's order: 17 homes, and the same order the unit suite derives from the same
cards. Consecutive homes are neighbours on the ground instead of across the town.

The compass at each home was 84°, 101°, 14°, -24°, -6°, 98°, 61°, 117°, 163°, -106°, -137°, -67°, 1°, 17°, -124°, -35°, 139° — a change of
15.3° at the quietest home and 173.9° at the sharpest. Mid-leg the camera's
bearing was within 0° of the leg's own chord bearing, so it is looking where it is flying,
not sliding sideways. On this box the walk took 2.63 s per home; the 0.7 homes/s cap allows no
faster than 1.43 s, and the rest is this machine, not the walk.

## Reverse

Eighteen wheel steps forward, eighteen back: progress 1.70 → -1.00, and the
return crosses the ground the way out crossed, to within 7 m at equal progress.

## Jump

One 5750 px flick (three and a half homes in a single event): walked 3.59 homes in 11.0 s,
fastest 0.74 homes/s on this box (the cap is 0.7), every home on the way visited in
the tour's order — never a cut.

## Frame cost and map renders

| run | frames | map renders | mean frame | p95 | worst |
| --- | --- | --- | --- | --- | --- |
| 10 s scroll, pins on | 37 | 36 | 339.8 ms | 549.9 ms | 566.6 ms |
| 10 s scroll, pins not painted | 40 | 39 | 307.7 ms | 400 ms | 483.4 ms |
| 2 s at rest, pin standing | — | 0 | — | — | — |

**The map re-renders once per camera frame, and never once per pin frame.** Those are different
claims. The camera is moving, so the map must draw the new camera: 36 renders for
37 frames, 0.97 per frame. The pins are DOM elements moved with
`transform` and `opacity`, so they add no render at all: the identical scroll with the pin layer
`display:none` produced 39 renders for 40 frames — the same one per frame
(the frame count itself moves on a shared box, which is why the ratio is the claim). At rest the map renders
0 times in 2 s while the pin stands on screen.

The frame times above are software rendering (SwiftShader) on a shared machine whose load average
was between 16 and 19 during the capture, with other work running on it: an upper bound on cost,
not a device claim. Same lab profile as the rest of the atlas evidence.

## Not verified here

- **Real touch momentum.** The phone block dispatches synthetic `TouchEvent`s; a real iOS
  inertial swipe was not measured. The wheel path and the touch path call one function
  (`scrollBy`), so only the input differs — but that difference was not measured.
- **Real GPU.** No hardware-accelerated frame timings, no mid-range Android device, no claim of
  60 fps under software rendering.
- **Long neighbourhoods.** The measured hood has 17 pin homes. A hood with ten times
  as many runs the same code at the same 1600 px per home, but was not scrolled end to end.
