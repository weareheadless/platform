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
| `/` | `Home` | hero cover, signature map, market numbers, latest pulse, towns, latest listings |
| `/listings` | `Listings` | filters (town, type, price state, bedrooms), map, 24 rows a page |
| `/listings/[slug]` | `Listing` | facts, price state, gallery, construction record, amenities, location, brochure form |
| `/towns` | `Towns` | every town with a published listing |
| `/towns/[slug]` | `Town` | median, price-position histogram, POI map + category filter, facts, listings |
| `/pulse` | `Pulse` | the signal wire: extracted updates only, no documents |
| `/method` | `Method` | what is measured and what the site refuses to claim |

A missing listing or town renders the design's `NotFound.astro` with a 404.

## Data

Everything comes through `emdash/content-v2` (`lib/data.ts`), read once per request and shared
by the page's components. Lists are read in both locales and merged: the Spanish row wins where
it exists, the English row is the fallback, and the UI marks a row that is still English. Facts
are never translated.

- **Price states.** `fresh` shows the amount. `stale` shows it with the price list's date and a
  stale mark. `expired` shows **status unknown** and the last amount seen as secondary text.
  A listing with no price shows **status unknown**. Expired rows carry no verdict, rating or
  memo, and the page says so.
- **Currency.** Facts keep their source currency and m². English pages show USD + ft², Spanish
  MXN + m²; the switch is `?units=usd|mxn`, stored in the `atlas_units` cookie. Conversion uses
  the `datasets` entry `fx` (base USD) and **only while that rate is younger than 48 hours**;
  older than that, prices stay in their source currency and the map draws no price beams. The
  source amount and the FX date are on hover (`title`), and JSON-LD keeps the source currency.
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
   bundle and draws the Protomaps basemap (sand land, pale turquoise water, hairline roads),
   the `heights.pmtiles` building layer as a translucent wireframe, and the listing beams as a
   screen-space canvas overlay (a thin filament per price; coral for the top tenth; a hollow
   ring when the status is unknown). Birds are a screen-space overlay, off under reduced motion
   and Save-Data and on phones. The ground fades into a dot matrix and a slow scan sweeps.

Map assets are **one shared set, not per tenant**: the pack reads them from `/atlas-map/` and
a deployment may point that path at a shared bucket or asset host. The set is:

| path | file | size |
| --- | --- | --- |
| `/atlas-map/maplibre-atlas.js` | MapLibre GL JS 5 + pmtiles, bundled | 1.02 MB (289 KB gzip) |
| `/atlas-map/maplibre-atlas.css` | MapLibre's stylesheet | 68 KB |
| `/atlas-map/basemap.pmtiles` | Protomaps 20261201 extract, bbox −88.5..−86.6, 18.4..21.6, z15 | 24 MB, range-served |
| `/atlas-map/heights.pmtiles` | building footprints + heights, z13–15 | 2.5 MB, range-served |
| `/atlas-map/glyphs/costa-mono/*.pbf` | map labels (mono) | 364 KB |
| `/atlas-map/poi/<town>.json` | one town's POI layer (points, categories, attribution) | 11–492 KB |

The POI layer's metadata (town, date, attribution, categories, counts, well-established names)
also arrives as the `datasets` entry `poi-<town_slug>`, so the page is complete without
JavaScript; the point set itself is fetched only when the map goes live.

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
