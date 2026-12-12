# The sunny day

The default day is the pre-first-light Caribbean again: turquoise water, warm sand and salmon
ground, sunlit greens and warm limestone. The clock only adds warmth and the sun path; the
slate/teal model day is now `?day=model`, and the old landscape look is `?look=landscape`.

## Acceptance

At `/explore?city=tulum&hood=aldea%20zama`, UI on, 1440×900 for the area camera; UI hidden for
the z16.3 and z17.5 crops. `before` is the same camera with `?look=landscape`; `after` is the
default sunny clock. Frame mean/chroma are the whole still; the area's map region excludes the
two UI panels. Sea is measured on the before frame's turquoise pixels (LCh H 170–230, C≥12, top
30%) and the same pixels in the after frame.

| time | pose | before L | after L | before C | after C | before <30 | after <30 | before sea H / C | after sea H / C |
|---|---|---|---|---|---|---|---|---|---|
| 10:00 | area | 51.91 | 64.66 | 10.12 | 13.39 | 25.5% | 19.8% | — | — |
| 10:00 | z16.3 | 46.01 | 70.33 | 14.39 | 21.49 | 9.2% | 0.1% | 202.7° / 16.91 | 193.1° / 29.22 |
| 10:00 | z17.5 | 46.91 | 70.37 | 14.38 | 19.78 | 6.1% | 0.1% | 199.9° / 16.74 | 195.9° / 30.82 |
| 12:30 | area | 51.86 | 64.94 | 10.11 | 13.42 | 25.5% | 19.8% | — | — |
| 12:30 | z16.3 | 46.01 | 71.15 | 14.39 | 21.75 | 9.2% | 0.1% | 202.7° / 16.91 | 196.1° / 30.07 |
| 12:30 | z17.5 | 46.91 | 71.62 | 14.38 | 20.02 | 6.1% | 0.1% | 199.9° / 16.74 | 196.2° / 30.94 |
| 16:00 | area | 51.91 | 64.21 | 10.12 | 13.46 | 25.5% | 19.8% | — | — |
| 16:00 | z16.3 | 46.01 | 71.26 | 14.39 | 22.22 | 9.2% | 0.1% | 202.7° / 16.91 | 196.4° / 29.29 |
| 16:00 | z17.5 | 46.91 | 72.08 | 14.38 | 20.77 | 6.1% | 0.1% | 199.9° / 16.74 | 196.5° / 29.88 |

Every after frame is brighter and more chromatic than its before frame, the under-30 share is
lower, and the sea is turquoise (193–196°, chroma 29–31) against the before's 16.7–16.9. The
z17.5 town crop stays below a 95-L* p95 (87–89) with only 0.1–0.3% of pixels above it, so the
close view does not wash out. The area frame's under-30 share is higher than the crops because
the dark UI panels are included in the whole still.

## Golden

At z16.3, UI hidden. The hue shift is the mean LCh hue minus noon; negative is toward orange.

| time | mean L | mean C | mean H | hue shift | luma vs noon |
|---|---|---|---|---|---|
| 12:30 | 71.26 | 21.77 | 120.5° | — | — |
| 07:10 | 40.29 | 10.38 | 103.2° | −17.3° | −30.97 |
| 17:20 | 51.83 | 17.10 | 114.2° | −6.3° | −19.43 |
| 18:10 | 40.08 | 10.42 | 105.6° | −14.9° | −31.18 |

All three golden hours are warmer than noon. The 17:20 frame is the brightest of them; 07:10 and
18:10 are the sun-below-horizon ends and sit within a point of the 21:00/23:00 night frame mean,
so the golden ramp never drops below the night it hands over to.

## Files

- `area-*`, `z16.3-*`, `z17.5-*` — before/after pairs at 10:00, 12:30, 16:00.
- `golden-07-10.jpg`, `golden-17-20.jpg`, `golden-18-10.jpg` and `golden.json`.
- `metrics.json` — every pose, the frame/map/ground/sea blocks and the masks.
