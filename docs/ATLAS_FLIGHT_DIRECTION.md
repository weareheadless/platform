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

## Round two: an eagle in, a walk through, a climb out

The owner's note on the first continuous shot: "the fly from top still feels
like an awkward drop, not an eagle flying from the sky". The drop is the first
third: at the still's zoom a kilometre of ground is a few pixels, so there is
nothing to see move, and then zoom and pitch rise together and the world tips up
under the reader. A crane, not a bird. The ending has the same fault in reverse:
returning to the high top-down angle reads as a zoom-out, because the centre
stays put and both sides widen equally.

So:

- **The ground travels from the first second.** Fly high and shallow, not
  top-down: the coast, the road and the town approach beneath a camera whose
  pitch stays low early, so the motion is translation, not a dive. Zoom rises
  steadily and never in a step: about a level a second at most, slower at the
  start than in the middle. The town grows ahead of the camera because the camera
  is going toward it, not because the lens is lengthening.
- **The way out is a climb-out, not a zoom.** After the close pass the camera
  keeps flying: real ground speed through the pull-back, a further heading
  change of at least 25 degrees, and the widening is what flying away from the
  town does. At no point may the centre stand still while only the zoom
  changes — that is the tell of a zoom-out.

The same note on the walk between homes ("animation between these steps is still
too fast ... it should use 3d, like changing angle each time ... like a bird
would fly", and a click on a listing that "jumps to 5 different listings because
they are not ordered by location") sets the second half of the direction:

- **The walk is geographic.** The scroll journey follows a spatial tour of the
  area's homes, not the list's price/newest order, so consecutive steps are
  neighbours on the ground. The list keeps its own order; the row it marks still
  tracks the home the camera is at.
- **A choice is one flight, not a walk through other homes.** A click, Next or a
  deep link flies directly to that home on one curved, angled leg and never
  passes over, or raises the pins of, the homes in between.
- **Slow, and seen from a new side each time.** The pace is a walk: a burst of
  the wheel answers over seconds, not in half a second. The camera looks along
  its own flight path, so each home is framed from the direction the bird flew
  in, and the heading changes from home to home instead of settling north-up at
  every one. Pitch and zoom still breathe between homes; the motion is calm.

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
