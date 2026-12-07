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
  needs a rate younger than 48 h. The listing page says which basis it used on hover.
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
   canvas into the page — the tile extract never shows an edge. Buildings from
   `heights.pmtiles` are **solid ivory extrusions** lit by a warm sun from the south-west
   (walls shade differently, taller is a touch warmer) with thin ink footprint edges; the
   phone keeps the volumes and drops only the edge line, at a z13 tile cap. Listings are
   **screen-space light filaments**: a hairline with a gradient fading upward, an additive
   glow, an ivory halo so they read over the fields, and a base ring; coral for the top tenth
   of the view, a hollow ring when the status is unknown. The active tour stop is taller and
   brighter with a soft pulse at its base and a thin leader to the widget; the others dim. A
   slow scan sweeps the ground and birds glide over it; under reduced motion the frame is
   static. Hover or tap a beam for its name and price in the HUD. A small coast inset shows
   the town ticks and the current view.

Default framing is per page, never a coast plane:

| page | camera |
| --- | --- |
| home | the tour (below): one development at a time, z15.2 / pitch 60, flying from stop to stop |
| listings | the filtered set's own bounds; zoomed out, one tick and a count per town instead of 300 filaments |
| town | that town's centre, z13.7 (13.2 on a phone), where the buildings read |
| listing | that building, its nearest published neighbours and the coast, z14.6 |

Map assets are **one shared set, not per tenant**: the pack reads them from `/atlas-map/` and
a deployment may point that path at a shared bucket or asset host. The set is:

| path | file | size |
| --- | --- | --- |
| `/atlas-map/maplibre-atlas.js` | MapLibre GL JS 5 + pmtiles, bundled | 1.02 MB (292 KB gzip) |
| `/atlas-map/maplibre-atlas.css` | MapLibre's stylesheet | 68 KB |
| `/atlas-map/basemap.pmtiles` | Protomaps 20261201 extract, bbox −88.5..−86.6, 18.4..21.6, z15 | 24 MB, range-served |
| `/atlas-map/heights.pmtiles` | building footprints + heights, z13–15 | 2.5 MB, range-served |
| `/atlas-map/glyphs/costa-mono/*.pbf` | map labels (mono, gzip on the wire) | 364 KB |
| `/atlas-map/poi/<town>.json` | one town's POI layer (points, categories, attribution) | 11–492 KB |

The POI layer's metadata (town, date, attribution, categories, counts, well-established names)
also arrives as the `datasets` entry `poi-<town_slug>`, so the page is complete without
JavaScript; the point set itself is fetched only when the map goes live.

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

## Local preview

`scripts/atlas-dev/` is a **dev-only** harness; it is not part of a build.

```bash
cd front
WH_DEV_SITE=https://<site> WH_DEV_TOKEN=/path/to/pipeline-token \
WH_DEV_TITLE="Costa Atlas" WH_DEV_TAGLINE="Riviera Maya, measured." \
  npx astro dev --config scripts/atlas-dev/atlas.dev.config.mjs --port 4335
```

The shim answers content v1/v2 from the site's REST API with the pipeline token, overlays the
pack's theme/menus (what applying the design would write), and adds the POI datasets from
`WH_DEV_POI` (default `.map-assets/poi`). It never writes. A production-weight run is a build
plus `astro preview` behind `scripts/atlas-dev/preview-proxy.mjs`, which serves the map assets
and proxies `/_image` and media to the site.

`scripts/verify-atlas.mjs` (repo root) takes the screenshots and runs the acceptance checks.

## Limits worth knowing

- The map assets are not in this folder: 26 MB of tiles per site is wrong. They belong to one
  shared, self-hosted asset base; the pack only names the path.
- The template's own CSS (Base, marketing blocks) is inlined on every page by the front's
  build setting, so a page carries ~60 KB of styles it does not use. That is a front-wide
  property, not this design's.
- The adapter currently writes some `construction` images without a storage key; the design
  renders that record as dated captions rather than broken images.
