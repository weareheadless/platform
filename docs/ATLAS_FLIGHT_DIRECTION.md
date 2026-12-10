# Flight correction: direction and acceptance

The rejected opening was three independently eased camera commands. Its labels
called it a film; the motion was a plunge, a pause, a swivel and another move.
Endpoint checks cannot approve this work.

## Direction

One unbroken shot. The ground approaches gradually, then travels beneath the
viewer. Start high; spend the first five seconds descending into the town, not
dropping five zoom levels in a second and a half. Continue forward through the
descent into a broad, shallow curve. Keep descending during the curve: do not
park at the buildings' minimum zoom waiting for tiles.

The middle of the shot has momentum. No intermediate waypoint is a destination:
position, zoom, pitch and heading have continuous velocity across it. Turning
must follow the ground path, not spin the compass through thirty degrees to
simulate aircraft roll. MapLibre bearing is yaw, not roll. Keep the turn modest.

**The shot must be worth the trip.** Arriving at a wide overview is not enough:
the map is a literal 3D model, so the camera has to get down among the blocks.
Come to roof height (close zoom, steep pitch), stay there for a real beat, and
change heading while circling so the same buildings are seen from more than one
side. A flyover that only ever travels forward, at one angle, is a descent with
decorative turns. The close pass is a shallow orbit around the town, at a roughly
constant radius: the town turns under the camera instead of the camera sliding
over it. "Staying" is a slow beat, never a stop — the camera keeps moving in
position or heading.

Property pins rise from real coordinates as the ground becomes readable, during
the flight, at the close pass; no random decorative pins. Finish with one gentle
deceleration onto the frame the page rests on, not a stop followed by a second
landing. A neighbourhood selected during the flight redirects the remaining curve
from its current position AND velocity, without a jump or another shot.

The shot has a finite end and the resting map renders nothing. Reduced motion
goes directly to the destination. A deliberate gesture retains control.
Do not alter the typography, panels, listing order or other tenants' configuration.

## Proof, not names

- Record the complete shot in real time, without awaited screenshots in the
  recording loop. Inspect desktop and 390 px.
- Sample the actual camera on animation frames. Check for interior stops,
  discontinuities and competing camera writers, not only endpoints.
- Unit-test position and velocity continuity of the spline and its redirects.
- Check pins become visible during the approach and remain geographically
  anchored, without a burst of labels at the end.
- Check an early and a late neighbourhood choice, gesture interruption, reduced
  motion, deep links, English/Spanish and no idle camera loop.
- Report software-rendering limitations honestly. No weakened historical timing
  assertion is evidence of visual success.
