# Contact test

A cheap uniform contact term was tried at 12:30 on the day model: one 512² radial gradient
image, added as an image source over a bbox of 0.014° × 0.011° around the town centre and drawn
as one raster layer before `buildings-flat` (so it only darkens the ground below the volumes).
The gradient went from black at alpha 0.38 in the centre to 0.20 at 55% and transparent at the
edge; the raster layer opacity was 0.9. Cost: one image, one draw.

`12-30-no-contact.jpg` is the control; `12-30-contact.jpg` has the gradient. It darkens the town
mass, but it reads as a soft oval vignette rather than a contact shadow: it is not tied to the
building footprints, and it dims the roads and terrain under it. It was not kept. A real contact
term needs a depth/AO pass of the building geometry, or a footprint mask generated from the roof
archive; a uniform world or screen gradient is not enough.
