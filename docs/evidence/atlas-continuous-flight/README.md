# Continuous flight correction

Direction: [ATLAS_FLIGHT_DIRECTION.md](../../ATLAS_FLIGHT_DIRECTION.md).

## Audit of the rejected shot

The old code independently eased the descent, the flyover and the landing.
Each reached zero velocity before the next move began. A five-level zoom change
was compressed into a 1.5-second descent. An asynchronous tile-readiness wait
added a near-stop between descent and flyover. Bearing swung through 32 degrees
as a stand-in for aircraft bank, but MapLibre bearing rotates heading, not roll.

The opening never populated the DOM property-pin layer. Its pins belonged only
to the later scroll journey. That journey could also issue `jumpTo` during the
opening, and a late neighbourhood choice could append a separate landing ease.
Finally, the desktop destination was shifted 1,550 metres away from the town to
include coast: a scenic wide frame, not the close view the user requested.

The previous acceptance checks mostly proved the end coordinates, building
counts and elapsed time. They did not prove continuous motion or visible pins.

## Replacement

- `lib/arrival.ts`: one 17.6-second Hermite shot, in beats that are not stops:
  descent (0-6.2 s), close pass and shallow orbit (8.8-15.2 s), pull-back to the
  city frame (17.6 s). Interior knots carry authored velocity in position, zoom,
  pitch and heading; only the two ends are at rest.
- Route geometry approaches from the region camera's actual incoming direction,
  on the side it is arriving from, so it does not overshoot the town and reverse.
- **It gets down among the blocks.** Close pass at z16.28, pitch 60 (the map's
  maxPitch), held for about six seconds while the camera circles the town at a
  roughly constant radius. Heading sweeps 31°, from -17° to +14°, so the same
  buildings are seen from a second and a third side. The town turns under the
  camera; the camera does not slide over it in one direction.
- The sweep stays inside +/-20°, where the baked ground shade still agrees with
  the buildings' viewport-anchored light. Past that the shade would sit on the
  wrong side of its walls.
- A destination change inherits the current position and velocity **and keeps
  the rest of the shot**: the close pass and orbit still happen, and only the
  landing that closes the shot changes. A late choice gets at least 4.5 s of
  approach. The earlier version spliced a straight line to the area, which
  silently deleted the flyover for anyone who chose early.
- One camera owner during the shot. Journey poses, selections, focus commands and
  framing feedback cannot insert independent moves.
- Three real-coordinate property pins rise during the close pass, from z15.25.
  They stay attached to the ground; pin selection is stable while they remain
  visible. Pin rise finishes on the compositor without keeping the camera alive.
- City finish is the actual catalogue town centre at z15.35/pitch56 desktop,
  z15.05/pitch52 phone, and the hierarchy still descends into a selection:
  area z15.8/15.5, home z16.4/15.9. Recenter and reduced motion name the same
  destination.

This deliberately changes the authored duration from about ten to 17.6 seconds.
It is not a performance improvement or a claim to meet the historical
3.5-second total-opening target. The pre-shot handover budget remains separate.

## Evidence and reproduction

```bash
node scripts/test-atlas-arrival.mjs
node scripts/test-atlas-journey.mjs
xvfb-run -a node scripts/audit-atlas-flight.mjs http://localhost:4341 /home/admin/atlas-live-check/continuous-flight city
```

Repeat the audit with `phone`, `hood`, `late` and `reduced`.

The audit records real-time WebM, raw camera traces, performance marks and an
end frame. It does not await screenshots while the film is running. It samples
actual map `move` events, not RAF timestamps that go stale when the renderer
stalls. Assertions, on every scenario unless noted:

- the shot never stands still: on every sampled interval at least one channel
  moves (ground position, zoom or heading), which is what allows the orbit's
  slow beat to count as motion rather than a stop;
- the close pass reaches roof height, looks steeply down, and sweeps at least 27°
  (skipped for `late`, where the pass has already happened before the choice);
- property pins are up while the camera is still flying;
- the settled map renders nothing, there is no horizontal overflow and no page
  error.

Files are under `/home/admin/atlas-live-check/continuous-flight/`. Video and
software-GL traces establish composition and camera control, not real-device GPU
frame-time performance. Do not describe this as real-phone smoothness validation.

## Harness corrections the closer hierarchy exposed

Two workspace/immersive checks had encoded the old, wider area zoom rather than
the behaviour they name. Both were corrected, not loosened:

- Pushing a price label to the map edge used one `panBy` and assumed a rigid
  screen translation. Under pitch a world translation is not rigid on screen (a
  point away from the centre moves by more pixels than the pan), so at z15.8 the
  label landed off-canvas and could not be tested. The check now measures the
  residual and corrects it, then asserts the same thing: the label is marked
  `edge`, the text yields, and the anchor dot is still rendered.
- Closing a place card asserted the camera returns to a 14.2-15.5 area view. The
  area framing is now 15.8 desktop (place detail 16.0), so the check asserts what
  the behaviour means: the camera pulls back from the place to the area frame.

## Results

Recorded against dev :4341 (software GL, this shared box):

| scenario | shot | notes |
| --- | --- | --- |
| city desktop | 18.1 s | z16.28, pitch 60, heading −17°→+13°, 24 samples with pins up |
| phone 390 | 17.7 s | z15.95, pitch 58, pins during flight |
| area chosen at 8 s | 18.0 s | orbit kept after the redirect, settles on Aldea Zama |
| area chosen at 14 s | 20.6 s | splice inherits pose and velocity, then a 4.5 s approach |
| reduced motion | instant | same 15.35/pitch 56 city frame, no descent |

Every scenario: no interior stop, no page error, no horizontal overflow, zero
map renders once settled.

Suites: arrival contract pass, journey 22/22, workspace 11/11, immersive 6/6,
living 13/13. Timing from the living suite: cold intent → handover p75 1,870 ms
(the 3.5 s budget, unchanged), the shot itself p75 17,840 ms, whole opening
p75 19,644 ms. The longer opening is the change, not a regression to hide.

Not verified: real-GPU frame pacing, real-phone decode and touch behaviour, and
the tile cost of coming closer. The recordings prove composition and camera
control on a software renderer.

## Checks

Pure geometry (no browser): endpoints, position/velocity continuity through every
interior knot, no interior stop, no plunge, no heading snap, roof-height close
pass, 31° sweep inside the shade tolerance, an orbit at a constant radius, no
geographic overshoot on the way in, and early/late redirect continuity with the
remaining beats preserved. Suite counts and live measurements live in this
session's digest; the test is `node scripts/test-atlas-arrival.mjs`.
