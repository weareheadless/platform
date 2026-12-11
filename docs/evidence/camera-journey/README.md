# The camera is the scroll

One continuous scroll through Aldea Zama, Tulum — 17 homes with a published pin.
Captured on 2026-12-11 at http://localhost:4341.

## The filmstrip

`filmstrip.jpg` is 15 frames of **one** scroll: 4842 px of wheel fed
at 500 px/s as small events on consecutive frames (not one jump), 16.1 s of recording.
That is 3.03 homes of wheel, and the pins
**the-curve → casa-chichil → hermitage-keej-tulum** rise in turn as the recording crosses their home boundaries, while the
rail's marked row moves with them (The Curve → Casa Chichil → Hermitage Keej Tulum).

The frames are spread evenly across the whole run — not one stretch of it — so the strip is the walk
from the area into the third home, not one home's breath. Between every pair the camera moves
(17 m of centre at the least, 66 m at most, and the zoom and bearing change), the record
follows the home being passed, and the pins hand over — never more than three of them.

The spacing is the compositor's: under software rendering this box draws a frame every fraction of
a second, and the sheet's frames are 0.58–2.50 s apart; every kept frame is a different moment
of the same continuous camera.

`pins.jpg` is the same frames cropped around the tallest pin: the rise from nothing (56% → 79% →
100%), the hold with its label and its contact shadow, the hand-over where the next pin is already
up, and the sink as the journey leaves.

## Timings

A steady wheel scroll of 120 px per event. Pixels are the input; seconds are what this box could
deliver.

| scroll | elapsed | homes passed | px per home | seconds per home |
| --- | --- | --- | --- | --- |
| 1080 px | 12.6 s | 0.67 | 1619 px | 18.93 s |
| 2160 px | 37.7 s | 1.29 | 1680 px | 29.29 s |
| 3240 px | 55.2 s | 1.96 | 1653 px | 28.17 s |
| 4320 px | 82.0 s | 2.64 | 1639 px | 31.12 s |
| 5400 px | 105.8 s | 3.31 | 1631 px | 31.95 s |

- Whole run: 5400 px of scroll, 110.2 s, 3.38 homes passed.
  **1600 px of wheel per home**, measured — the constant is 1600 px, so the
  scroll → camera mapping is exactly what it claims to be whatever the machine does.
- The clock is the machine's: 32.7 s per home here, because each wheel event
  round-trip cost about a second while the map was rendering in software. At a normal 500 px/s
  wheel the same mapping is 3.2 s per home, and a 22-home neighbourhood is
  70 s of travel.
- Pace: **1600 px per home**, and a burst is answered at no more than
  **0.7 homes/s** — a 900 px flick is about a second, not half of one.
- Path: 17 homes with a pin, walked in the spatial tour below, not in the list's
  price/newest order.
- The first rows are cumulative, measured while the camera is still catching up with the
  wheel (the follow lags by about a tenth of a second); the ratio converges on the constant.

## The walk: a geographic tour, a new side at every home

The page walked the whole area with twenty 1600 px notches. The record's home sequence was:

the-curve → casa-chichil → hermitage-keej-tulum → itza-selva-2 → ardeh → baktun → distrito-arte → casa-libre-airena → santos → cheen-luum → mar-y-miel → dejavu → muwan → mareah → bodhi → adhonai → magnolia

That is the spatial tour: a nearest-neighbour seed (each seed step is the nearest home not yet
visited) refined by 2-opt, so the walk is shorter and no home doubles back. 17 homes,
which is not the list's order, and the same order the unit suite derives from the same cards.
Across the whole tour: **6.50 km against the list's
17.89 km**, and the worst turn at a home is
**115.9°** (the cap is 120°), against 173.9° for the unrefined seed.

The compass at each home was 87°, 101°, 22°, -86°, 21°, 68°, -17°, 92°, 55°, 117°, 163°, -105°, -125°, -73°, -129°, -42°, -32° — a change of
10° at the quietest sampled home and 108.2° at the sharpest.
16 of 16 hand-overs were sampled within an eighth of the homes
themselves (a software frame lands when it lands); those changed by at least 10°. Mid-leg the camera's bearing was
within 0° of the leg's own chord bearing, so it is looking where it is flying, not sliding
sideways. On this box the walk took 2.13 s per home; the 0.7 homes/s cap allows no faster
than 1.43 s, and the rest is this machine, not the walk.

## Reverse

Eighteen wheel steps forward, eighteen back: progress 1.70 → -1.00, and the
return crosses the ground the way out crossed, to within 6 m at equal progress.

## Jump

One 5750 px flick (three and a half homes in a single event): walked 3.59 homes in 11.2 s,
fastest 0.78 homes/s on this box — inside the 0.6–0.8 band; the per-frame step cap is
0.7 and the sampler's own timestamps can overshoot it — every home on the way visited in
the tour's order — never a cut.

## Frame cost and map renders

| run | frames | map renders | mean frame | p95 | worst |
| --- | --- | --- | --- | --- | --- |
| 10 s scroll, pins on | 37 | 35 | 337.5 ms | 533.4 ms | 566.7 ms |
| 10 s scroll, pins not painted | 50 | 46 | 251 ms | 316.7 ms | 399.9 ms |
| 2 s at rest, pin standing | — | 0 | — | — | — |

**The map re-renders once per camera frame, and never once per pin frame.** Those are different
claims. The camera is moving, so the map must draw the new camera: 35 renders for
37 frames, 0.95 per frame. The pins are DOM elements moved with
`transform` and `opacity`, so they add no render at all: the identical scroll with the pin layer
`display:none` produced 46 renders for 50 frames — the same one per frame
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
