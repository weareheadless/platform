# The camera is the scroll

One continuous scroll through Aldea Zama, Tulum — 17 homes with a published pin.
Captured on 2026-12-10 at http://localhost:4337.

## The filmstrip

`filmstrip.jpg` is 15 frames of **one** scroll, taken from the browser's own
compositor 0.41–2.22 s apart, at the area zoom. Between every pair of frames the camera
moves (3 m of centre at the least, 255 m at most, and the zoom breathes), the record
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
| 1080 px | 19.8 s | 0.85 | 1271 px | 23.27 s |
| 2160 px | 39.4 s | 1.79 | 1208 px | 22.04 s |
| 3240 px | 57.8 s | 2.73 | 1188 px | 21.21 s |
| 4320 px | 76.4 s | 3.67 | 1178 px | 20.83 s |
| 5400 px | 94.7 s | 4.61 | 1172 px | 20.55 s |

- Whole run: 5400 px of scroll, 96.2 s, 4.70 homes passed.
  **1150 px of wheel per home**, measured — the constant is 1150 px, so the
  scroll → camera mapping is exactly what it claims to be whatever the machine does.
- The clock is the machine's: 20.5 s per home here, because each wheel event
  round-trip cost about a second while the map was rendering in software. At a normal 500 px/s
  wheel the same mapping is 2.3 s per home, and a 22-home neighbourhood is
  51 s of travel.
- Path: 17 homes in list order.
- The first rows are cumulative, measured while the camera is still catching up with the
  wheel (the follow lags by about a tenth of a second); the ratio converges on the constant.

## Reverse

Eighteen wheel steps forward, eighteen back: progress 2.76 → -1.00, and the
return crosses the ground the way out crossed, to within 8 m at equal progress.

## Jump

One 5750 px flick (five homes in a single event): walked 5.00 homes in 6.5 s,
fastest 1.70 homes/s on this box (the cap is 2.2), every home on the way visited in
order — never a cut.

## Frame cost and map renders

| run | frames | map renders | mean frame | p95 | worst |
| --- | --- | --- | --- | --- | --- |
| 10 s scroll, pins on | 41 | 39 | 305.8 ms | 433.3 ms | 433.4 ms |
| 10 s scroll, pins not painted | 41 | 43 | 301.2 ms | 400 ms | 450.1 ms |
| 2 s at rest, pin standing | — | 0 | — | — | — |

**The map re-renders once per camera frame, and never once per pin frame.** Those are different
claims. The camera is moving, so the map must draw the new camera: 39 renders for
41 frames, 0.95 per frame. The pins are DOM elements moved with
`transform` and `opacity`, so they add no render at all: the identical scroll with the pin layer
`display:none` produced 43 renders for 41 frames — the same one per frame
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
  as many runs the same code at the same 1150 px per home, but was not scrolled end to end.
