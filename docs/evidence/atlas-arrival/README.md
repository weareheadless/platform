# The arrival: a drop, a flyover, a landing

The opening used to be one crane: a 1.1 s ease from the region still to the city frame. This round
replaces it with three beats, because the camera should arrive the way a person looks at a town:
come down from high, bank over it while the volumes stand up, then close on where you pointed.

| phase | what the camera does | length |
| --- | --- | --- |
| drop | from the still's own pose down to the arc's first point: z14.05, pitch 52 | 1,500 ms |
| flyover | a banked arc across the town, z14.05 → 14.55, pitch 52 → 54, bank peaking at 32° | 5,200 ms |
| landing | ease to the latest frame the page named: the city centre, or the area you chose | 1,300 ms |
| cut | a wheel, a tap or a key: the same landing, taken in | 420 ms |

A drag cancels the film outright rather than cutting it, so the gesture is not answered with a jump
it did not ask for. A neighbourhood chosen during the flyover does not restart anything: it changes
the pose the arc lands on, and the same flight finishes into it.

## The numbers that make it read as a bird

- **The arc is built backwards from the landing.** Its last point *is* the landing pose's centre, so
  the landing only closes the height and the tilt. A centre-anchored orbit ends wherever it ends and
  then the landing has to carry the camera a kilometre sideways in 1.5 s, which is the one move that
  would break the illusion.
- **It travels.** Arc radius 1,150 m (820 m on the phone), sweeping −1.55 → −0.12 rad: 1.64 km of
  ground through the frame. The first version used a 180 m radius, which measured 65 m of real
  movement over six seconds — a swivel on the spot, not a flyover.
- **The bank peaks mid-flight and is zero at both ends** (`sin(πk)`), so the flight leaves the drop
  north-up and meets the landing north-up. The arc runs anticlockwise, so the map rotates with it.
- **The flight waits for the volumes.** The `heights` source declares minzoom 14: below it the town
  is extruded nothing at all. The first pass flew at z13.3 and the whole flyover was a pass over a
  flat wash, with the buildings layer correctly drawing nothing. The flight now happens at 14.05 and
  up, and it does not start until the heights source has loaded (capped at 8 s). While it waits the
  descent **creeps** along the first tenth of the arc, so the picture is never parked.

## The three behaviours, with the frames

Boarded from the real entry (`/explore` → Tulum), 1440×1000, Xvfb, software GL.

| case | what happened | frames |
| --- | --- | --- |
| nothing chosen | lands on the city view centre −87.45153, 20.19775 at z14.6, pitch 54, bearing 0, 7,952 building features drawn | `no-choice-00…05.png` |
| a neighbourhood clicked mid-flight | the flight continues and settles on Aldea Zama −87.46195, 20.19861 at z15.2, pitch 54 — never a jump back, no second film | `hood-midflight-00…03.png` |
| a wheel during the flyover | the film is cut: it settled at 8.2 s where the same run without a gesture settles at 11.6 s | `wheel-midflight-00…03.png` |
| reduced motion | instant: z14.6, no drop, no bank | `reduced-motion.png` |

The mid-flight frame (`no-choice-02.png`) is the one that answers the brief: banked −14.8°, at
z14.51, with 9,194 building features rendered under it. Before the zoom and gate fix the same frame
was the same angle over a town with no volumes at all.

## Measured on this box

```
intent 683 → handover 2,470 → descent-start 2,471 → settled 12,284     no choice, 9.8 s film
intent 616 → handover 2,457 → descent-start 2,458 → settled 13,124     hood mid-flight, 10.7 s film
intent 522 → handover 2,203 → descent-start 2,204 → settled  8,184     wheel, cut
```

Cold intent → settled is **11.6 s** for the city and **12.5 s** for a chosen neighbourhood, of which
about two seconds is the heights tiles arriving (the creep). `scripts/verify-atlas-living.mjs` gates
the two numbers that have owners — `intent → handover` at 3.5 s (the page swap, the engine, the
still's camera) and the film itself at 11.5 s — and reports `intent → first 3D volumes` and
`intent → settled` without gating them. Twenty cold runs on this box: handover p75 1,823 ms, film
p75 10,385 ms, volumes p75 6,811 ms, settled p75 12,153 ms.

## Not verified

- Real GPU frame times, and a real phone: the film's 60 fps writing of `jumpTo` per frame is a
  software-GL measurement here.
- Tile arrival on a slow connection. The creep keeps the picture moving while it waits, but on a
  link where heights take longer than 8 s the flight starts before the volumes do, by design.
- The phone's film visually. The suite covers the phone journey end to end (including the film
  settling), not the phone's framing of the arc.

## Live

`wh-test-adapter-emdash`, front `88f4006bdef6`, engine `2ec18d13a7ed`, map set `bbc7fe3cb5c4`,
19/19 live smoke, `/es/explore` and the phone entry included. Measured on the live site
(`/home/admin/shot/atlas-live-arrival.mjs`, captures in `/home/admin/atlas-live-check/arrival/`):

```
descent-start 2,990 → arrival settled 12,891   film 9.9 s
  z14.05 p52 b-0.7   at 4.8 s   creep, no volumes yet
  z14.06 p52 b-12.8  at 6.6 s   1,810 building features — the ground stands up during the creep
  z14.45 p54 b-26.0  at 10.2 s  9,920 features — the flyover is over the volumes
  z14.60 p54 b0      settled, city view centre -87.4515, 20.1977
```

The bank, measured while scrolling Aldea Zama on the live site (`__atlasMap.pose().bearing`):
0° at the area frame, **-10.5°** mid-approach at progress -0.49, back to 0° at the first home,
+4.4° on the next leg. North-up at every home, and the first leg — the longest swing — now banks
too.
