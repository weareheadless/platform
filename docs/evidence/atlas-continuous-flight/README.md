# Continuous flight correction

Direction: [ATLAS_FLIGHT_DIRECTION.md](../../ATLAS_FLIGHT_DIRECTION.md), including
"Round two: an eagle in, a walk through, a climb out".

This file records two rounds. Round one replaced three independently eased camera
moves with one continuous shot. The owner rejected that shot's *feel*: "the fly from
top still feels like an awkward drop, not an eagle flying from the sky", and "the
final back to angle from the first drop doesnt work ... the camera comes back like a
zoom out, that's not what a bird would do". Round two reshapes the first third into a
glide and the last third into a climb-out, and keeps everything round one got right.

## Round one: what was rejected, and what the replacement fixed

The old code independently eased the descent, the flyover and the landing. Each
reached zero velocity before the next move began. A five-level zoom change was
compressed into a 1.5-second descent. An asynchronous tile-readiness wait added a
near-stop between descent and flyover. Bearing swung through 32 degrees as a stand-in
for aircraft bank, but MapLibre bearing rotates heading, not roll.

The opening never populated the DOM property-pin layer. Its pins belonged only to the
later scroll journey. That journey could also issue `jumpTo` during the opening, and a
late neighbourhood choice could append a separate landing ease. Finally, the desktop
destination was shifted 1,550 metres away from the town to include coast: a scenic
wide frame, not the close view the user requested.

The acceptance checks at the time mostly proved the end coordinates, building counts
and elapsed time. They did not prove continuous motion or visible pins.

## Round two: a glide in, a walk through, a climb out

Measured on the shot itself (numbers below are the pure-geometry plan; the recording
confirms them):

### The first third is a glide, not a drop

The region still is a top-down plate 36 km from the town where a kilometre is four
pixels, so a camera that only descends has nothing to show for its first seconds and
then tips the world up all at once. The shot now spends its opening moving *across*
that plate:

- the ground is travelling from the first frame — the first half second covers 1.4 km,
  and no half-second window in the whole shot moves the centre less than 12 m (the
  quietest is the intended slow beat of the orbit, 28 m desktop / 13 m phone);
- pitch stays shallow while it travels: 13.5 deg at 4.4 s, under 32 for the whole
  opening, peak pitch rate 7.9 deg/s (round one peaked at 15.7 deg/s two seconds in);
- the zoom opens slower at the start than in the middle and never in a step: 0.46
  levels/s over 0-4 s, 0.65 over 6-10 s, peak 0.85 anywhere;
- by the time the pitch passes 30 deg (7.8 s) 88% of the 36 km is already behind the
  camera, so the tipping is the arrival, not the journey.

### The close pass is unchanged

Roof height z16.28 desktop (15.95 phone), pitch 60 (58), held for 6.2 s on a ring of
650 -> 520 -> 470 m radius, heading sweeping 31 deg from -17 to +14. Inside +/-20, so
the world-fixed baked ground shade still agrees with the buildings'
viewport-anchored light. Three real-coordinate pins rise from z15.25 during the pass.

### The last third is a climb-out, not a zoom-out

The old ending moved the centre 470 m into the town while the zoom fell, over 2.6 s,
with the heading straightening: the centre nearly stood still and the frame widened
symmetrically. That is the tell the owner named. The ending is now a path with a speed
profile rather than a pose pair:

- it leaves the orbit, arcs *away* — out to 1.21 orbits (648 m) — and comes in to the
  landing, 1,215 m of ground for 468 m of closing distance: an arc, not a radial shrink;
- it keeps flying while it widens: the least ground covered in any half second of the
  climb-out is 51 m (34 m phone), and the zoom falls in every one of those windows
  (16.22 -> 15.35 desktop, 15.89 -> 15.05 phone);
- the heading turns a further 26 deg after the orbit's sweep (14 -> -12 -> 0), still
  inside +/-20 and at no more than 10.7 deg/s;
- the camera really retreats and climbs: its own ground distance from the town goes
  1.8 -> 3.9 km and its altitude 1.34 -> 2.66 km, both monotone through the pull-back;
- it flares onto the named landing pose — the town centre, z15.35 (15.05), pitch 56
  (52), north-up — and stops there, with the ground speed falling monotonically over
  the last 1.6 s. No second move after the end.

The shot is therefore one unbroken 22.8-second Hermite flight (was 17.6). The glide and
the climb-out both need more time than a drop and a zoom-out did. The pre-shot handover
budget is untouched and still measured separately.

Nothing else moved: one camera owner during the shot, journey poses and selections
cannot insert independent moves, a destination change inherits position **and**
velocity and keeps the remaining beats (the close pass and orbit still happen), reduced
motion jumps to the same frame, and pin selection stays stable while pins are visible.

## Evidence and reproduction

```bash
node scripts/test-atlas-arrival.mjs
node scripts/test-atlas-journey.mjs
xvfb-run -a node scripts/audit-atlas-flight.mjs http://localhost:4341 /home/admin/atlas-live-check/round2-glide city
xvfb-run -a node scripts/audit-atlas-flight.mjs http://localhost:4341 /home/admin/atlas-live-check/round2-glide phone
```

Repeat the audit with `hood`, `late` and `reduced`. The audit records real-time WebM,
raw camera traces, performance marks and an end frame. It does not await screenshots
while the film is running. It samples actual map `move` events, not RAF timestamps that
go stale when the renderer stalls.

Assertions, on every scenario unless noted:

- the shot never stands still: on every sampled interval at least one channel moves
  (ground position, zoom or heading), which is what allows the orbit's slow beat to
  count as motion rather than a stop;
- **the glide**: every half second of the first five moves the centre at least 40 m on
  the ground, the pitch at 4.4 s is under 32 deg, and no whole second of the sampled
  zoom changes by more than 1.1 levels (a per-sample rate on this box measures the
  renderer's jitter, not the shot: the pose a `move` handler reads can lag its
  timestamp by most of a frame);
- **the climb-out**: over the final 4.8 s the camera has to fly real ground (at least
  600 m of it) at a real speed (never under 50 m/s before the final flare), so it cannot
  hover while the lens moves, and every half second of it that the recording can measure
  widens the view whenever the shot lands on a frame wider than its orbit. A reader who
  picks an area mid-flight names a closer frame (z15.8 rather than the city's 15.35), so
  on `hood` and `late` the lens comes the reader's way at the end while the ground keeps
  travelling;
- the climb-out's half-second gates are measured between real samples rather than in
  half-second windows, because at roof height this renderer emits a `move` about twice a
  second and a window can hold a single pose: the fine gates are in the pure test, and
  the recording is asked whether the camera betrayed them. A window is skipped, and
  counted, only when the renderer stalled for more than 0.4 s inside it;
- the close pass reaches roof height, looks steeply down, and sweeps at least 27 deg
  (skipped for `late`, where the pass has already happened before the choice);
- property pins are up while the camera is still flying;
- the settled map renders nothing, there is no horizontal overflow and no page error.

Files are under `/home/admin/atlas-live-check/round2-glide/`: `city.webm`,
`city.json`, `city-sheet.jpg` (the shot at 1.5 s intervals), `city-head.jpg` (the first
6 s), `city-tail.jpg` (the last 6 s) and the same for `phone`. The contact sheets are
made with `ffmpeg -vf "fps=1/1.5,scale=520:-1,tile=4x4"` (and `fps=1` for head/tail).
Inspected: the opening frames are a sloping plate with the coast sliding across it and
the town growing ahead — not a hovering still — and the closing frames are a pitched
view whose blocks slide sideways and change while the frame widens.

## Results

Recorded against dev :4341 (software GL, this shared box):

| scenario | shot | glide: least ground in a 0.5 s window, pitch at 4.4 s | climb-out: ground flown in the last 4.8 s, slowest speed before the flare | widening | notes |
| --- | --- | --- | --- | --- | --- |
| city desktop | 22.94 s | 1,560 m, 13.5 deg | 1,105 m, 153 m/s | yes (16.22 → 15.35) | z16.28, pitch 60, heading −17°→+14°, 36 samples with pins up |
| phone 390 | 22.88 s | 1,576 m, 13.5 deg | 687 m, 147 m/s | yes (15.89 → 15.05) | z15.95, pitch 58, 108 samples with pins up |
| area chosen at 7.5 s | 23.43 s | 1,568 m, 13.5 deg | 1,374 m, 157 m/s | no, by choice | orbit and climb-out kept after the redirect, settles on Aldea Zama z15.8/pitch 54 |
| area chosen at 14 s | 23.07 s | 1,559 m, 13.5 deg | 1,334 m, 158 m/s | no, by choice | splice inherits pose and velocity mid-orbit, same frame |
| reduced motion | instant | — | — | — | the same city frame, no descent |

Every recorded scenario: no interior stop, no page error, no horizontal overflow, zero
map renders once settled, and no whole second of the zoom changes by more than 0.99
levels (0.99 is the redirect at 7.5 s bending the shot; city and phone are 0.79 and
0.77). One half-second window of `hood`'s glide is unmeasurable (the renderer stalled
for 0.6 s); every measured window in every scenario passes.

Suites run this round: arrival contract pass (22.8 s, glide 0.46 → 0.65 levels/s, close
pass z16.28/pitch 60 sweeping 31°, climb-out 1,215 m turning a further 26°), journey
22/22, workspace 11/11, immersive 6/6, and the five audit scenarios above. The living
suite (`verify-atlas-living.mjs`, 30 cold runs) was **not** re-run here: its timing
numbers in the session digest belong to round one, and its film gate imports
`FLIGHT_SECONDS`, so a stale reading would now fail its own upper bound (22.8 s + 1.5 s)
rather than pass quietly. The 3.5 s pre-shot handover budget is untouched by this
change: nothing before `atlas:handover` moved.

## Checks

Pure geometry (no browser), `node scripts/test-atlas-arrival.mjs`. Round one's checks
are kept — endpoints and rest at both ends, position and velocity continuity through
every interior knot, no interior stop, no plunge, no heading snap, roof-height close
pass, a 31° sweep inside the shade tolerance, an orbit at a constant radius, no
geographic overshoot on the way in, and early/late redirect continuity with the
remaining beats preserved. Round two adds:

| gate | what it encodes | value |
| --- | --- | --- |
| the ground never comes to rest | no half-second window is pitch-and-zoom over a still centre | least 28 m (desktop whole shot) |
| the glide travels | the first five seconds, every 0.5 s | least 1,376 m |
| the opening stays shallow | pitch through the first 4.4 s | 13.5 deg |
| pitch tips rather than falls | max pitch rate anywhere | 7.9 deg/s |
| the zoom opens faster in the middle | 0-4 s vs 6-10 s | 0.46 vs 0.65 levels/s |
| about a level a second at most | peak | 0.85 levels/s |
| the ground is covered while still shallow | distance behind when pitch passes 30 deg | 88% |
| the climb-out keeps flying | every 0.5 s of the final 4.8 s | least 51 m (1,215 m in all) |
| and widens while it flies | zoom in each of those windows | 16.22 → 15.35, every window |
| nothing widens under a standing centre | 0.1 s-stepped 0.5 s windows | least 51 m |
| the zoom never reopens | climb-out | monotone |
| the climb-out turns away | heading range | 26 deg, inside ±20 |
| it is flying away, not widening | camera ground distance and altitude | 1.8 → 3.9 km, 1.34 → 2.66 km, both monotone |
| the pull-back is a flight path | ground path ÷ closing distance | 2.6x |
| one gentle deceleration | ground speed over the last 1.6 s | monotone, no second move |

The phone plan is checked for the same shape: its own landing frame, a higher pass, the
same 31° sweep at pitch 58, a glide that travels and a climb-out that widens while it
flies.

## Not verified

- Real-GPU frame pacing and real phone decode/touch. The recordings are software GL on
  a shared box: they establish composition and camera control, not frame time. The
  recorded film runs at ~4-9 rendered frames a second here, so the video shows the
  choreography, not smoothness.
- The tile and decode cost of a 22.8-second opening at close zoom. Coming closer for
  longer can only cost more tiles than round one did; that has not been measured.
- Whether the owner accepts the new motion. That is theirs to decide from the
  recording; nothing here claims it looks right, only what it does and what was
  measured.
