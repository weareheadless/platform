# Atlas

A design pack for **data-led real-estate sites**: the catalogue is the site. Every page is
drawn from the content contract's structured collections (`listings`, `places`, `signals`,
`datasets`), in two locales, with the map as the signature.

This pack is generic. It names no customer, town or domain: a site using it supplies its own
title, tagline and catalogue, and the design renders whatever the collections hold. Costa
Atlas ("Riviera Maya, measured.") is the first site built on it.

## Pages (design-owned routes)

`routes.json` lists them; `pages/<Page>.astro` renders them; the front's catch-all route asks
the active design first and falls back to the `pages` collection. Spanish is the same paths
under `/es`.

| path | page | draws |
| --- | --- | --- |
| `/` | `Home` | the map as the page: a development tour with its data widget, headline/tagline as a HUD line; market numbers, pulse, towns and listings below |
| `/listings` | `Listings` | filters (town, type, price state, bedrooms), map, 24 rows a page |
| `/listings/[slug]` | `Listing` | an ink split (title, price and state, four figures) over the 3D map, a photo strip, description, what is around, price state/history, pulse, brochure form |
| `/towns` | `Towns` | every town with a published listing |
| `/towns/[slug]` | `Town` | median, price-position histogram, POI map + category filter, facts, listings |
| `/pulse` | `Pulse` | the signal wire: extracted updates only, no documents |
| `/method` | `Method` | what is measured and what the site refuses to claim |

A missing listing or town renders the design's `NotFound.astro` with a 404.

## Data

Everything comes through `emdash/content-v2` (`lib/data.ts`), read once per request and shared
by the page's components. Lists are read in both locales and merged: the Spanish row wins where
it exists, the English row is the fallback for facts. Facts are never translated, and an
untranslated row's prose is simply absent: no visitor-facing "not translated" notice, badge or
placeholder is ever shown.

- **Price states.** `fresh` shows the amount. `stale` shows it with the price list's date and a
  stale mark. `expired` shows **status unknown** and the last amount seen as secondary text.
  A listing with no price shows **status unknown**. Expired rows carry no verdict, rating or
  memo, and the page says so.
- **Currency and area.** Facts keep their source currency and m². English pages show USD + ft²,
  Spanish MXN + m²; the switch is `?units=usd|mxn`, stored in the `atlas_units` cookie. Price
  per area follows the same switch (per ft² in USD mode, per m² in MXN mode), and "what $100k
  buys" says square feet or square metres accordingly. A figure left in its source currency
  carries its code (`MXN 1,766,000`, `USD 310,000`), never a bare `$` under a USD toggle.
  When the rate is older than 48 h the site says so and shows source currency only for
  **quoted converted figures**: no town median or distribution, no per-area comparison. The
  beam height is a relative visual and uses the latest rate whatever its age. Conversion uses
  the `datasets` entry `fx` (base USD) and **only while that rate is younger than 48 hours**;
  older than that, prices stay in their source currency and the map draws no price beams. The
  source amount and the FX date are on hover (`title`), and JSON-LD keeps the source currency.
- **One source for a town's price.** The town median, the "with a price" count and the
  histogram all come from the town's own fresh + stale rows, converted at the same rate; the
  pipeline's per-m² sample stays a separate, labelled figure. The histogram covers p5–p95 and
  gives the tails their own labelled bars (`< $x`, `> $y`), so one outlier cannot empty it.
- **Price per area is one unit's price over that unit's size.** First the median of the
  published per-typology per-m² figures (values written in thousands are put in full units);
  otherwise the entry price over the entry size, and only when that unit is at least 20 m² and
  the result is within a factor of three of the town median. Never the first typology alone,
  never the minimum price over the maximum size, never a terrace-sized minimum. The figure and
  its comparison are suppressed for an expired or never-priced listing, and the comparison
  needs a rate younger than 48 h. The listing page says which basis it used on hover. The
  label follows the unit actually shown: `Price per m²` when a stale rate leaves the source
  per-m², `Price per ft²` when it is converted — in the tour widget, the listing panel and the
  town page alike.
- **Source lines carry the code first**: `Source MXN 3,071,326 · FX 7 Dec 2026`, never
  `$3,071,326 MXN`. A figure left in its source currency does the same (`MXN 3,071,326`).
- **The listing page.** On desktop the first viewport is a split: an ink panel (title, price
  with its state, size, bedrooms, delivery and price per area against the town median) beside
  the 3D map framed on the building, its beam lit, with the nearest published neighbours and
  the coast. The panel is top-aligned under a capped lead, so the four figures sit in the
  first viewport. On a phone the map leads as a 38vh strip, then the panel with no empty lead.
  Then a horizontal photo strip (panoramas excluded, the cover kept once), the description
  when there is one, what is around (the listing's own POI metrics, nearest place per
  category, straight-line, with attribution), the price state/history, that listing's pulse,
  and a brochure form that asks only for an email. The size cell carries the range in the
  other unit (`48.6 – 289.4 m²` under a ft² range); a withheld field is absent, never a
  placeholder. The map loads after paint; the LCP is the title or the price; the page is
  complete without JavaScript.
- **The map readout is the camera's own centre**, server-rendered from the page's centre and
  updated on every move. A listing page must never show the coast-wide default coordinates
  while naming a different town.
- **Town/coordinate agreement** is a data check, not a front rule: `scripts/check-towns.mjs`
  compares each listing's stated `town_slug` with the nearest published town centroid and
  lists every disagreement (slug, stated town, coordinate town, distances). The front never
  guesses a town from coordinates.
- **Indicators.** "Since the price list" is the town's `price_change.median_change_pct_usd`.
  The developer/currency split is only shown when the `fx` dataset has a series covering the
  same window; otherwise it says *not measured* and names the reason. "What $100k buys" is
  `100,000 / price_per_sqm_usd.median`. No "appreciation", no advice.
- **Withheld fields render nothing.** No placeholder boxes.

## The map

Two stages, both fed by the same server-rendered data:

1. **First paint, no library**: `components/Map.astro` draws a 2D point map on a canvas from
   the inline JSON — a dot matrix, a beam per price, town labels.
2. **After paint, near the viewport**: `lib/map-client.ts` loads the self-hosted MapLibre
   bundle. The ground is read at a glance: a real **turquoise sea** with a pale shallow band
   along the coast, **pale-to-mid green jungle**, a **warm sand band** at the waterline and
   ivory land, each field carrying its own darker **dot texture** (never grey). The coast is a
   crisp ink hairline over a soft white surf glow. A radial mask and an ivory fog dissolve the
   canvas into the page — the tile extract never shows an edge. The fog and the fields follow
   the real sun (dawn pink-gold, midday neutral, golden amber, night blue-ink). Buildings from
   `heights.pmtiles` are **solid ivory extrusions** lit by that sun's azimuth and altitude
   (walls shade differently, taller is a touch warmer) with thin ink footprint edges — ivory
   edges at night; the phone keeps the volumes and drops only the edge line, at a z13 tile
   cap. The sea dot field drifts with the live wave direction, period and height (see below).
   Listings are **screen-space light filaments**: a hairline with a gradient fading upward, an
   additive glow, an ivory halo so they read over the fields, and a base ring; coral for the
   top tenth of the view, a hollow ring when the status is unknown; at night the non-coral
   filaments turn ivory and glow brighter. The active tour stop is taller and brighter with a
   soft pulse at its base and a thin leader to the widget; the others dim. A slow scan sweeps
   the ground and birds glide over it; under reduced motion the frame is static. Hover or tap
   a beam for its name and price in the HUD. A small coast inset shows the town ticks and the
   current view.

Default framing is per page, never a coast plane:

| page | camera |
| --- | --- |
| home | the tour (below): one development at a time, z14.2 / pitch 70 (66 on a phone), flying from stop to stop |
| listings | the filtered set's own bounds; zoomed out, one tick and a count per town instead of 300 filaments; at z ≤ 10 the globe projection |
| town | that town's centre, z13.7 (13.2 on a phone), pitch 68, where the buildings read |
| listing | that building, its nearest published neighbours and the coast, z14.6, pitch 68 |

Map assets are **one shared set, not per tenant**. The pack reads them from one
content-addressed base, `/atlas-map/<set-hash>/`, and every page and every site using the design
reads the same bytes. The set is identical for every tenant, so it is not part of a site's
build: a front is built once and uploaded per site, and 28 MB of tiles multiplied by every site
is wrong. The deployment maps `/atlas-map/` to one shared bucket (R2 behind the asset host),
served `Cache-Control: public, max-age=31536000, immutable` with Range support; the pack only
names the path. Nothing here is a tenant setting: the base and the hash are the same for every
site.

`front/scripts/atlas-map/manifest.mjs` writes `map-assets.json` (each file's SHA-256, size and
content type, plus the set hash over all of them) from the files themselves. `--check` fails
when the files and the manifest differ, so the hash changes when — and only when — a file
changes: a cached page can never mix two versions of the set, and an old hash is a 404.

| path | file | size |
| --- | --- | --- |
| `/atlas-map/<hash>/maplibre-atlas.js` | MapLibre GL JS 5 + pmtiles, bundled | 1.02 MB (292 KB gzip) |
| `/atlas-map/<hash>/maplibre-atlas.css` | MapLibre's stylesheet | 68 KB |
| `/atlas-map/<hash>/basemap.pmtiles` | Protomaps 20261201 extract, bbox −88.5..−86.6, 18.4..21.6, z15 | 24 MB, range-served |
| `/atlas-map/<hash>/heights.pmtiles` | building footprints + heights, z13–15 | 2.5 MB, range-served |
| `/atlas-map/<hash>/glyphs/costa-mono/*.pbf` | map labels (mono, gzip on the wire) | 364 KB |
| `/atlas-map/<hash>/sprites/*` | MapLibre sprites | 60 KB |
| `/atlas-map/poi/<town>.json` | one town's POI layer (points, categories, attribution) | 11–492 KB |

The POI layer is the one thing **not** in the immutable set: it is the site's own data, so it
stays at `/atlas-map/poi/<town>.json`, outside the hashed base, and is not cached forever. Its
metadata (town, date, attribution, categories, counts, well-established names) also arrives as
the `datasets` entry `poi-<town_slug>`, so the page is complete without JavaScript; the point
set itself is fetched only when the map goes live.

## The home tour

The home page has no photo banner: the map fills the first viewport edge to edge under a
transparent header, and a tour flies from development to development.

- **Stops**: listings with a fresh or stale price, the ones with a recent pulse signal first,
  towns alternating. About 7 s per stop (a 2 s flight, then a slow orbit while the widget is
  shown). The counter reads `07 / 148`.
- **Widget**: an ink card with ivory text and coral accents. Town, name, price with its state
  (fresh / stale + date / status unknown + last seen), price per ft² or m² against the town
  median, bedrooms, delivery formatted per locale (`Ready · Oct 2026`, `Ready now`), the
  change since the price list, the nearest beach and cenote from the listing's own POI metrics
  (the town layer only as a fallback; straight-line), the latest pulse signal for that
  listing, and an Open link. A missing field keeps an invisible slot, so the widget never
  shifts when stops swap; the card itself has a fixed height per breakpoint.
- **Map**: the active beam is coral with a white base halo and the others dim. With no current
  FX rate there are no price beams: every listing is a ring and the active stop gets a coral
  ring with a white halo.
- **Controls**: pause/play, previous/next, the counter, and "Open the index". Any drag, scroll
  or zoom pauses the tour and it resumes after 15 s idle; space toggles, arrows step.
- **Reduced motion / Save-Data**: no flying and no auto-advance; prev/next jump the framing
  (Save-Data keeps the data-drawn poster and moves the widget only). Without JavaScript the
  poster, the first stop's widget and the index link are the page.

## The Explorer (the home page)

The home page is the Explorer, not the tour. It opens on the coast: the map at the coast
overview (globe projection at z6.4), the instrument readouts, and one surface on the left
(desktop) or a bottom sheet (phone) with the areas that have published listings. The city
list is built from the catalogue's own towns and counts; "All areas" is the default.

Choosing an area is a real link (`/?city=<town>`), so a reload, a shared URL and the browser's
Back all restore it without JavaScript. The map makes one framing move to the city's bounds;
the surface lists that city's developments in a scrollable rail (desktop) or the sheet
(phone), including listings without coordinates (they say so and have no pin). A neighbourhood
filter appears only when the city's own listings carry distinct `neighbourhood` values.

Each card shows the cover photo (an existing variant, dimensions reserved), the name, the
starting price under the usual price/freshness/unit rules, and the delivery status when the
catalogue has one. The selected card expands to a larger photo, a clear link to the listing,
and the nearest verified places from the listing's own POI records (joined to the town layer
for coordinates), drawn as quiet markers and connectors where a point exists. Ordinary
scroll, hover and focus never move the map: only choosing a card or a pin does, once.

The tour is still there, behind the "Play tour" action: it starts at the current stop and
shows the old timeline and transport; pausing it returns to the Explorer with the city
selection intact. Legacy `#<stop>` links still start the tour at that stop. EN and Mexican ES
labels are in the design's copy; the page is server-rendered and browsable without JavaScript.

## The instrument

The map is the ground; the surface over it is the instrument. Four hairline corner marks, a
mono readout block at the top right (camera centre, local time and sun state, azimuth, units),
a right-hand rail of six live readouts, and the stop timeline along the bottom with the
transport controls and the index link. Ivory paper, ink, one coral accent, hairlines only; at
night the same surface inverts to ink. The tour card keeps its place at the lower left.

The rail is interactive: each readout is a button (`01`–`06`, or keys `1`–`6`) that draws its
layer on the ground with the data already on the page:

| readout | layer |
| --- | --- |
| Waves | the sea dot field drifts with the live wave direction, period and height |
| Sea temperature | the sea tints to its SST band for a moment, then restores |
| Sun | a hairline needle from the development to the sun's azimuth; a scrubber moves the sun through today and releases to now |
| Nearest beach | hairline arcs from the development to the nearest beach and cenote, with the distances |
| Town median | a ring on each comparable listing in the town and a tick at the town median |
| Currency | the beams rescale for a moment, the same prices re-read |

Extras: the price numeral ticks to its value on arrival (≤360 ms, tabular, off under reduced
motion), the camera centre updates live during a flight (rAF-throttled), one scan line crosses
the map on each arrival (CSS transform only), dragging the timeline jumps to a stop, and the
URL hash keeps the view: `#maia/waves` is the first stop with the Waves readout open. Without
JavaScript the server-rendered card, the first stop and the index link are the page.

The map is idle when nothing moves: the tour's arrival ease is the only continuous camera
motion, the sea animates only while Waves is selected, and the scan line runs once per arrival.
A frame counter (`window.__atlasFrames`) stays flat over five seconds with the tour paused.
Save-Data and reduced motion are static (no flying, no orbit, no scan, no ticking).

## The sky and the sea

The map follows the real hour. `lib/sun.ts` computes the sun's azimuth and altitude for the
camera's centre and the visitor's current time (America/Cancun, UTC-5; no library, no
network). The sun drives MapLibre's light position, colour and intensity, so the building
faces shade as they would at that hour. **Day** and **midday** are neutral bright. **Dawn**
and **golden hour** are a 12–14% warm grade over the same fields, a low warm light on the
walls and a thin haze in the fog — never a recolour: the sea stays turquoise, the jungle
green, the coast crisp and the building faces light. The light's polar angle is clamped below
20° and its intensity kept low, so shaded faces and roofs stay a light warm-grey (luminance
≥0.55) rather than brown; the low sun reads as the lit/shaded contrast and a warm lit side.
**Night** is a deep blue-ink ground with ivory building edges and brighter filaments. A tiny
HUD line reads
`Playa del Carmen 17:30 · golden hour`. At night the home header turns ivory over the map and
the tour controls (←, pause, →, the counter, the index) invert to ivory fill with ink text;
all HUD text stays on its ivory pill or the ink tour card, so every text pair keeps AA.

The horizon is MapLibre's own atmosphere (`setSky` with the state's fog and ground colours),
not a post-processing pass: the ground fades into the sky at the far edge and the map reads as
a landscape receding into distance. At street zoom curvature is physically invisible, so it is
drawn where it shows: a very wide elliptical arc masks the map's top edge, with one thin ink
hairline along it; at z ≤ 10 (the debug overview, `?zoom=9`) the real globe projection is used.

The sea is the pipeline's `datasets/marine` row: `{version, as_of, stale,
stale_after_hours, step_hours, horizon_hours, units, source, attribution, licence, towns:
{slug: {point: {lat, lng, note}, cells, now: {at, wave_height_m, wave_period_peak_s,
wave_direction_deg, wind_speed_ms, wind_direction_deg, sst_c, sst_at}, next: [8 readings]}}}`.
The sea dot pattern drifts with the wave direction, pulses on the period and grows with the
height; it is one small pattern pass, off under reduced motion and Save-Data and slower on
phones. The pipeline's `stale` flag or an `as_of` older than six hours (or a missing
dataset/town) falls back to a calm default and says so in the attribution. A HUD line reads
`Waves 1.54 m · 8.5 s · from ESE (113°) · sea 28.7 °C` (`Oleaje … del ESE (113°) … mar
28.7 °C`) on one line on desktop; the wave and sea-temperature times and the direction in
degrees are also on hover, and the box balances to two lines rather than orphaning the
degrees on a phone. The `attribution` string is in the map's attribution box, with the
`licence` on hover.

A town whose `point.note` says it is a lagoon (Bacalar: the point is the nearest open
Caribbean water, about 40 km east) keeps the lagoon calm and omits the wave line: the HUD
reads `Lagoon · calm` (`Laguna · en calma`), with the offshore temperature only when it is
labelled `Caribbean sea` / `mar Caribe`. The sea pattern is still for a lagoon.

Debug values for the acceptance run: `?t=2026-12-07T06:30` (a local time without a zone is
read as Cancun time) and `?sea=rough`. The marine fixture lives in `fixtures/marine.json`
with the row's shape and the main towns; the dev shim loads it only when the site has no live
marine row, with `as_of` set at build time. The live row wins, and the shipped front never
shows a fake observation: a missing or stale row falls back to the calm default.

## Local preview

`scripts/atlas-dev/` is a **dev-only** harness; it is not part of a build.

```bash
cd front
WH_DEV_SITE=https://<site> WH_DEV_TOKEN=/path/to/pipeline-token \
WH_DEV_TITLE="Costa Atlas" WH_DEV_TAGLINE="Riviera Maya, measured." \
  npx astro dev --config scripts/atlas-dev/atlas.dev.config.mjs --port 4335
```

The shim answers content v1/v2 from the site's REST API with the pipeline token, overlays the
pack's theme/menus (what applying the design would write), adds the POI datasets from
`WH_DEV_POI` (default `.map-assets/poi`) and the marine fixture from `fixtures/marine.json`
(with `as_of` set to the build time; a live `marine` dataset wins). It never writes. A
production-weight run is a build plus `astro preview` behind
`scripts/atlas-dev/preview-proxy.mjs`, which serves the map assets and proxies `/_image` and
media to the site.

`scripts/verify-atlas.mjs` (repo root) takes the screenshots and runs the acceptance checks,
including the sun's position at three known times (against an independent NOAA reference,
within 2°), the night contrast and controls, the calm/rough sea crops, the reduced-motion sea,
and the grade: the sea and jungle hues plus the shaded and lit building faces on the home
view, the town map and the listing map at dawn, golden hour and noon.

## Limits worth knowing

- The map assets are not in this folder: 28 MB of tiles per site is wrong. They belong to one
  shared, self-hosted, content-addressed base (`/atlas-map/<set-hash>/`); the pack only names
  the path and `map-assets.json` carries the hash.
- A design-owned route ships only the design's CSS. The front inlines every component's CSS on
  every page (`inlineStylesheets: "always"`, one SSR entry), so the default template's block,
  portable-text and page CSS used to ride along — about 52 KB a design page never used.
  `src/middleware.ts` removes the Astro-scoped bundle on a route the active design owns, and
  the design's page styles live in `design.css` (injected once) instead of in `<style>` blocks.
  Measured on the home page: inline CSS 109,328 → 56,819 bytes (−52.5 KB). Proof:
  `scripts/visual-capture.mjs` (before/after, 12 captures, map rect recorded) and
  `scripts/pixel-diff.mjs` (0 differing pixels outside the live map canvas); page weight with
  `scripts/measure-page-weight.mjs`.
- The live map canvas is not pixel-stable run to run (software WebGL, tile timing), so the
  capture tool records its rectangle and the diff skips it. Everything else must be identical.
- The adapter currently writes some `construction` images without a storage key; the design
  renders that record as dated captions rather than broken images.
