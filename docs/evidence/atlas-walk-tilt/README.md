# The walk looks across the coast, not down at a tabletop

The owner's note on the camera was that it is *always angled down*. MapLibre's `pitch` is the
tilt **away from straight down**, so 0 is a plan view and 90 looks at the horizon: the shipped
band (54 mid-leg, 56 at a home) is a camera aimed 30-36 deg down, and at that angle the horizon
is 0.73 viewport-heights *above* the top of the frame. The walk never had a horizon in it.

Three bands were prototyped and shown side by side (`/home/admin/hp-atlas-living-horizon`,
`docs/evidence/atlas-horizon`); the owner picked **B — horizon: home 70, transit 78, pivot
250 m ahead**. This is that band, built into the app rather than as a URL switch.

## What changed, and only this

`front/src/designs/atlas/lib/journey.ts` carries the band:

| constant | value | what it does |
| --- | ---: | --- |
| `WALK_HOME_LIFT` | 14 deg | added to the page's home framing (56 → 70) |
| `WALK_LEG_LIFT` | 28 deg | added to the page's mid-leg framing (50 → 78) |
| `FLIGHT_ARC_LIFT` | 8 deg | the click flight's mid-arc, replacing the old -2.5 |
| `WALK_LEAD_M` | 250 m | the pivot leads the camera along its leg (capped at half the median leg) |
| `WALK_MAX_PITCH` | 85 | the tilt ceiling, so a drag can still pass the band |

The area frame is untouched: entering a neighbourhood keeps the pitch the page and the opening
film end on, and the band is reached over the first home of scroll. Lifting the area frame too
snapped the camera 14 deg on the first pixel of wheel.

The lead follows the leg's breath (zero at a home, largest mid-leg) instead of staying constant.
A constant 250 m lead would leave the camera 150 m past the home a click selected - the landing
pose sends the walk's own centre, so the first scroll would jump. Breathing it keeps the
hand-over exact, and at the walk's pace the drift is the same order as the ground movement it
accompanies.

`front/src/designs/atlas/lib/map-client.ts` raises `maxPitch` to 85 and turns on the map's sky:

```js
map.setSky({
  "sky-color": "#dde8ee", "horizon-color": "#e7efea", "fog-color": "#e2ebe5",
  "sky-horizon-blend": 0.4, "horizon-fog-blend": 0.7, "atmosphere-blend": 0.5,
});
```

Below the band, the map's data simply stops in a straight cut across the frame (measured at 189 px
into the canvas at mid-leg, straight to a few pixels across the whole width). The sky gradient is
what turns that cut into haze: it paints only where there are no tiles, so it costs nothing at the
zooms that never reach the horizon, and it is applied when the style loads.

## The measured frames

`walk-tilt-desktop.jpg` (contact sheet), `metrics.json` (every number), stills in this directory.
The horizon is read in pixels: the first row of each of six columns that stops being the style's
background. The geometric line is `0.5 - 1.5 / tan(pitch)` of the canvas; the gap between the two
is the distance to the last tile drawn.

| moment | pitch | zoom | horizon row (of an 833 px canvas) |
| --- | ---: | ---: | --- |
| at a home | 70.00 | 16.40 | 26 px - **3.1%** from the top |
| mid-leg | 78.00 | 15.74 | 189 px - **22.7%** |
| last twelfth of a leg | 71.08 | 16.31 | 50 px - **6.0%** |
| click flight, near mid-arc | 73.09 measured (78 at the exact mid-arc) | 15.9 | the sea runs across the frame |

The mid-leg row is the same 189 px the prototype measured at the same pose, so the built band is
the one that was approved, not an approximation of it.

The flight still was taken with the click aimed at a home that was not the one already selected:
the row for the home the record is on re-frames instead of flying, which is why `metrics.json`
records that first attempt as `"flew": false` and the still was re-taken. Its arc pitch was
sampled at 73.09 deg during the flight; the exact mid-arc is 78 by construction, and the sample
landed a few frames off it on this host.

## Phone

`still-walk-midleg-phone.jpg`: 390 x 844, clipped to 820 px so the WebGL canvas survives the shot,
sheet open. Pitch 74 at mid-leg. The phone's map band above the record is about 170 px, and the
horizon is a sliver at the top of it: the phone gets depth, not a horizon. That was known and
accepted when B was picked.

## Cost

| | mid-leg (78) | at 56, same pose |
| --- | ---: | ---: |
| draw calls | 1,142 | 731 (**+56%**) |
| idle renders in 2 s | 0 | 0 |

The prototype took that measurement on a quiet box; re-measuring here is not reliable (this host
ran at load 16 and the same pose reported 730-1,460 draws across three samples). The frame is
fill-bound, not geometry-bound: the band adds no triangles, only more of the map in shot.

## Suites

| suite | result |
| --- | --- |
| `scripts/test-atlas-arrival.mjs` | exit 0 - the opening film's own close pass is untouched (z16.28, pitch 60) |
| `scripts/test-atlas-journey.mjs` | **3,675 assertions**, exit 0 |
| `scripts/verify-atlas-workspace.mjs` | **11/11**, exit 0 |

Three journey assertions were re-baselined because the band inverts their premise: a home is no
longer framed at the page's home pitch, and the midpoint is now the *more open* frame, not the
flatter one. Two were added: the horizon has to be inside the mid-leg frame and must not leave a
home's frame, and a click flight has to land on exactly the pitch the walk rests at.

One workspace run failed `es: stepping changes the home` and passed on a rerun with no change; a
manual probe stepped `urbano → the-curve` at 70 deg. It is the same frame-rate sensitivity that
suite has shown before on this host.

## Re-running it

```sh
cd /home/admin/hp-atlas-living-ship
xvfb-run -a node scripts/capture-atlas-walk-tilt.mjs http://127.0.0.1:4341 /home/admin/atlas-live-check/walk-tilt
```
