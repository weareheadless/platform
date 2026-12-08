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
| `/` | `Home` | a scroll-driven coast-to-destinations journey behind the content; market numbers, pulse, towns and listings below |
| `/listings` | `Listings` | filters (town, type, price state, bedrooms), a still of the filtered set, 24 rows a page |
| `/listings/[slug]` | `Listing` | an ink split (title, price and state, four figures) over the plate of that place, a photo strip, description, what is around, price state/history, pulse, brochure form |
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
  **quoted converted figures**: no town median or distribution, no per-area comparison.
  Conversion uses the `datasets` entry `fx` (base USD) and **only while that rate is younger
  than 48 hours**; older than that, prices stay in their source currency. The source amount and
  the FX date are on hover (`title`), and JSON-LD keeps the source currency.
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
  per-m², `Price per ft²` when it is converted — in the listing panel and the town page alike.
- **Source lines carry the code first**: `Source MXN 3,071,326 · FX 7 Dec 2026`, never
  `$3,071,326 MXN`. A figure left in its source currency does the same (`MXN 3,071,326`).
- **The listing page.** On desktop the first viewport is a split: an ink panel (title, price
  with its state, size, bedrooms, delivery and price per area against the town median) beside
  the plate of that place, with the nearest published neighbours and the coast. The panel is
  top-aligned under a capped lead, so the four figures sit in the first viewport. On a phone
  the plate leads as a strip, then the panel with no empty lead. Then a horizontal photo strip
  (panoramas excluded, the cover kept once), the description when there is one, what is around
  (the listing's own POI metrics, nearest place per category, straight-line, with attribution),
  the price state/history, that listing's pulse, and a brochure form that asks only for an
  email. The size cell carries the range in the other unit (`48.6 – 289.4 m²` under a ft²
  range); a withheld field is absent, never a placeholder. No map library or tile is requested
  on this page; the LCP is the title, the price or the plate.
- **The map readout is the camera's own centre**, server-rendered from the page's focus and
  updated on every move. The still shows the selected development's coordinates; the live map
  keeps them true.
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

The homepage is a **scroll-driven journey**, not an automatic tour. One sticky MapLibre
canvas stays behind the hero and three destination chapters (the leading published towns
with coordinates). GSAP ScrollTrigger scrubs longitude, latitude, zoom, pitch and bearing
through those chapters, forwards and backwards. It does not replace native scrolling.
The first paint is still an image; the engine loads on the first scroll. Reduced motion,
Save-Data and no JavaScript retain the still, readable chapters and real destination links.
“Explore freely” hands camera control to the visitor; the wheel still scrolls the page,
and “Resume the journey” rejoins the camera at the current scroll position.
`scripts/verify-atlas-journey.mjs` checks this homepage contract separately from the
content-page/Explorer acceptance harness. The homepage intentionally supersedes that
harness's former “no map requests on home after scroll” assertion.

Two stages, both fed by the same server-rendered data:

1. **The still, first paint, no library.** Every page with a map shows a pre-rendered plate
   (`components/Plate.astro`: the coast, a town or a listing) with its pins as ordinary HTML.
   `/map` shows the same plate in `components/Map.astro` — the city's own plate, or the coast —
   with a coral pin on the selected development and one control: *Explore the map*. Nothing
   map-related is requested until that control is pressed.
2. **The live map, on request.** `lib/map-client.ts` loads the self-hosted MapLibre bundle and
   the tiles. The ground is the Protomaps vector basemap drawn as an editorial relief: a
   turquoise sea with a pale shallow band, green jungle, warm sand at the waterline, ivory
   land, each field carrying its own darker dot texture; the coast is a crisp ink hairline.
   Buildings are ivory extrusions from `heights.pmtiles` at z ≥ 13.6 on desktop (the phone keeps
   the ground and drops the volumes). The catalogue is native MapLibre layers: clusters with
   counts at the coast, one dot per development up close, coral for the top tenth by price and
   for the selected development, a hollow ring when the status is unknown. Hover or tap a dot
   for its name and price; tap a cluster to zoom into it. The camera is demand-driven: no tour,
   no per-frame overlay, no animation loop, so an idle map costs nothing.

| page | still | live map (after *Explore*) |
| --- | --- | --- |
| home | coast plate | loads on first scroll for the background journey |
| listings, town, listing | the plate for that place | never loaded |
| map | the city's plate (coast when no city), selected pin | the coast at z8.6 / pitch 40, a city's bounds, or the selected development at z14.2 / pitch 52 |

The live map makes one framing move on load and then stays still until the visitor moves it.
Save-Data keeps the still and says the interactive map is paused. The readout at the top left
is the camera's own centre, updated at most once per frame while the camera moves.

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
| `/atlas-map/poi/<town>.json` | one town's POI layer (points, categories, attribution) | 11–492 KB |

The POI layer is the one thing **not** in the immutable set: it is the site's own data, so it
stays at `/atlas-map/poi/<town>.json`, outside the hashed base, and is not cached forever. Its
metadata (town, date, attribution, categories, counts, well-established names) also arrives as
the `datasets` entry `poi-<town_slug>`, so the page is complete without JavaScript; the point
set itself is fetched only when the map goes live.

## The Explorer (the `/map` page)

It opens on the coast with the still and one control. The left surface (desktop) or the flow
below the strip (phone) lists the areas that have published listings; "All areas" is the
default. Choosing an area is a real link (`/map?city=<town>`), so a reload, a shared URL and
Back all restore it without JavaScript. The map frames that city's bounds; the surface lists
its developments, including listings without coordinates (they say so and have no pin). A
neighbourhood filter appears only when the city's own listings carry distinct `neighbourhood`
values.

Each card shows the cover photo, the name, the starting price under the usual price rules and
the delivery status when the catalogue has one. The selected card expands to a larger photo, a
clear link to the listing, and the nearest verified places from the listing's own POI records
(joined to the town layer for coordinates), drawn as quiet markers and connectors. Ordinary
scroll, hover and focus never move the map: only choosing a card or a pin does, once.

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

`scripts/verify-atlas.mjs` (repo root) takes the screenshots and runs the acceptance checks:
one H1, no overflow, the plates and their pins, no map request on a content page, `/map`
inert until *Explore the map* is pressed and live after it, the map's layers (clusters, dots,
buildings on desktop only), the POI chips' boxes and contrast, both locales and both viewports.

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
