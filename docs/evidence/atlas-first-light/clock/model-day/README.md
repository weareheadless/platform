# Model day, 2026-12-11

A true daylight model, against the green landscape and the first (night-warmed) model test.

Each time has three files:

- `12-30-day.jpg`, `16-00-day.jpg` — `?look=model&day=model`, the daylight model material:
  slate ground, dark green canopy, light roads, deep teal sea, bone town.
- `12-30-landscape.jpg`, `16-00-landscape.jpg` — the delivered landscape day, copied from
  `clock/` (md5s in `metrics.json`).
- `12-30-night.jpg`, `16-00-night.jpg` — the previous model test (night palette warmed), kept
  as the "night with the lights on" comparison.

Same pose for all nine: z16.3, pitch 70°, bearing 100.68°, map 1440×900, UI hidden, 2× SS +
grain. The dark band in the night-warmed test was the near-black sea, not the sky.

The short answer: 12:30 now reads as midday at first glance, and the day model is stronger than
the green landscape. It is not finished: without cast shade the town still reads as a bright
model rather than a street. The light fix is a **lower** fill-extrusion intensity (0.18), because
MapLibre's `u_lightintensity` is an ambient subtraction, not a gain; the light colour is whitened
toward `#fffaf4` as the sun climbs. Wall/roof samples and the contact attempt are in the full
report, `../../README.md`, "The day question".
