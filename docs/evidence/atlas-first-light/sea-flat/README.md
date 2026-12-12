# One sea colour

The seam this fixes: the sea shader mixed two colours by screen height — `deep` near the reader
and `far` under the horizon — so the same water was two colours in one frame. At the coast that
read as a band of dark teal under a pale turquoise sky-edge, and it is not how the Caribbean
looks: the owner's reference (`before/z16.3.jpg`) is one turquoise, with the only variation a
thin horizon line.

## What changed

`clock.mjs` only: the default sunny day and its 16° golden key now carry **equal** `deep` and
`far`, the reference turquoise, so the depth ramp has nothing to mix.

| key | before (deep / far) | after (deep = far) |
|---|---|---|
| sunny day | [0.10, 0.55, 0.60] / [0.28, 0.78, 0.80] | [0.231, 0.722, 0.757] |
| sunny golden (16°) | [0.06, 0.30, 0.33] / [0.16, 0.52, 0.54] | [0.225, 0.705, 0.741] |

The sea shader's values are framebuffer values, not linear ones: the palette number is the byte
over 255 (the old `far` [0.28, 0.78, 0.80] rendered as `#47c7cc`, matching the old frame's
`#50bdc2` after haze). The values above are therefore the sRGB fractions of `#3bb8c1`.

The sun path, the thin luminous horizon edge, the swell, the shoreline shallows line and every
night/dusk key are unchanged. `?look=landscape` is unchanged.

## Measured at the coast pose (`z14.6`, pitch 62, bearing 100, 1440×900, UI hidden)

Water sampled across the frame, top (far) to bottom (near):

| time | before | after |
|---|---|---|
| 12:30 | `#50bdc2` → `#32b6c2` (Δr 30) | `#5cbfc1` → `#4abac2` (Δr 18) |
| 16:30 | `#50bdc2` → `#32b6c2` | `#5bbdbf` → `#48b7be` (Δr 19) |

What remains is MapLibre's distance haze (fog toward `#f2ece0`), not the sea ramp; it is the
same aerial perspective the land receives. The 18:30 and 21:00 keys are unchanged (the sea is
part of the night image).

Stills: `day-coast-z14.6-12-30.jpg`, `golden-coast-z14.6-16-30.jpg`,
`dusk-coast-z14.6-18-30.jpg`.
