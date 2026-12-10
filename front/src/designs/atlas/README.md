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
| `/` | `Home` | a content-first coast: statement, destination chooser, four city blocks of comparable homes over a living map; market numbers, pulse, towns and listings below |
| `/listings` | `Listings` | filters (town, neighbourhood, type, price state, bedrooms), a still of the filtered set, 24 rows a page |
| `/listings/[slug]` | `Listing` | an ink split (title, price and state, four figures) over the plate of that place, a photo strip, description, what is around, price state/history, pulse, brochure form |
| `/towns` | `Towns` | every town with a published listing |
| `/towns/[slug]` | `Town` | the city's own ground, a neighbourhood index that walks the map, median, price-position histogram, POI map + category filter, facts, listings |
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

Local research preview: the homepage's destination cards read an optional
`local-updates` dataset through `LocalUpdates.astro`. Entries have an explicit
`townSlug`, optional `neighbourhood`, headline, publisher, publication date, language
and HTTPS source URL. No browser fetch or extra map work is involved. A neighbourhood
request never falls back to town-level headlines; no match means no news panel.
The local dev harness supplies `seed/atlas-local-updates.json`: three archived
research headlines, visibly labelled as a sample. That fixture is not imported by
the production design. A future research module can publish the same dataset without
changing the map or adding credentials to the front. This does not yet implement
neighbourhood navigation or a live news feed.

The homepage is a **content-first website with a living background**, not a map
experience. The page leads: an opening statement, a destination chooser, then one block
per leading published town with its own counts, asking floors, neighbourhood links and
four comparable property cards. The map is a single sticky layer behind that reading,
with no controls of its own and no claim on the wheel.

`lib/map-background.ts` owns the camera. It reads the section the reader is actually in
(`[data-context]` with a JSON `data-focus`) and travels there once, so scrolling is never
scrubbed pixel by pixel and never hijacked. A 24 px enter and 72 px leave margin stop a
boundary from oscillating. Selecting a city is an ordinary anchor to that city's block:
the content is already there, and the ground moves to it. A city block also scopes the
GeoJSON source to its own town (`data-scope-town`), so unrelated dots and clusters leave.

The first paint is still an image and the map loads on engagement, not on page load.
Reduced motion and Save-Data keep the still; no JavaScript keeps the still, the copy and
every link. There is no “explore freely”, “resume” or journey mode: direct map
exploration lives on `/map`, where it belongs.

A city page opens on its own ground and then lists the neighbourhoods it actually
contains, each with its own camera target, so reading down the list walks the city.
`/listings?neighbourhood=` filters on the catalogue's exact value, never a fuzzy match.

No invented neighbourhood boundaries, merged spellings, percentages, yields or research.
Missing neighbourhoods and map locations are labelled. Property facts keep their
canonical currency, freshness and delivery state.
`scripts/verify-atlas-background.mjs` checks the content-first contract: still first, no
map requests before engagement, context travel, town scoping, neighbourhood rows,
exact filtering, phone layout, reduced motion and no-JS.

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
is wrong. One copy lives in a bucket, and the **site's own Worker** serves it (compose/atlas.mjs,
part of the engine release) from the binding `ATLAS_MAP`; the plates use `ATLAS_PLATES`. The
route therefore ships with the site update, never with the platform's dispatcher: a deploy of the
shared front door can neither add nor drop it. The binding is shell configuration — one bucket,
the same path, no per-site setting. Responses are served `Cache-Control: public,
max-age=31536000, immutable` with Range support; the pack only names the path.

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
| `/atlas-map/<hash>/roads.pmtiles` | the basemap's roads, z14–15, one-way pairs collapsed | 6.4 MB, range-served |
| `/atlas-map/<hash>/roads.pmtiles` | the basemap's roads, z14–15, one-way carriageway pairs collapsed | 6.7 MB, range-served |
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

## Browsing a city in place (the homepage)

The homepage is still the interface, and the map stays visible while you browse it. A city
block is a **stage**: the scope overview and the filtered homes scroll in a feed, while the map
keeps its own measured ground — beside the feed on a wide screen, above it on a phone.

- **The page leads.** A city's overview states its inventory, its neighbourhoods and its asking
  floors. Choosing an exact catalogue neighbourhood filters the stage in place: the feed
  reloads, the scope bar names the filter, and the map's GeoJSON source is filtered to the same
  city and neighbourhood. "All neighbourhoods" restores the city.
- **The homes are a sequence, not a grid.** The filtered homes render newest first as sections:
  photograph, name, place, canonical price and state, and the short facts. The stage never
  covers the map with cards, so the city's geography stays readable at every scope.
- **Scrolling selects the home being read.** When a section becomes the one at the reading line
  it is selected, its section is marked, the URL follows it and the camera travels once to that
  home. Scrolling on selects the next home; scrolling back restores the previous one. The
  selection waits for a short dwell and a real margin past the boundary, so a boundary cannot
  oscillate and a fast scroll lands on where the reader stopped rather than flying through every
  home in between.
- **A home is read at its neighbourhood's scale.** The camera pans to the home's coordinates but
  keeps the zoom of the scope view (2.6 km across the exposed width on a wide screen, 1.5 km on
  a phone), so the homes around it and the shape of the area stay in the same view. A selection
  never zooms in: getting closer is the listing page's job, and a close-up hid the context the
  feed is about. The selected pin is drawn large and coral, named on the map, and its nearby
  places are labelled with their numbers and names.
- **The neighbourhood stays lived-in.** The five homes nearest the one being read (within 1.2 km,
  straight-line) state their price on the map, as small collision-managed labels; the rest stay
  dots. Each selection travels with a single 900 ms coral ripple at the pin, so the eye finds the
  new subject; it runs once, never in a loop, and reduced motion gets none of it.
- **Nearby places explain themselves.** Each row states name (or its category when the source
  has no name), category and straight-line distance, numbered 1–6; the same numbers and names
  are drawn as collision-managed map labels. Choosing a row emphasises its label without moving
  the camera. The limit, distance meaning, attribution and date are stated. A place without a
  published name is not given a business name, and a home without coordinates says so and keeps
  the scope overview rather than pointing at a guess.
- **The full page is the exception.** A section's photograph, name, whole row and map pin all
  open it in place; only the explicitly labelled **Full property details ↗** link navigates to
  `/listings/<slug>`. Primary anchors carry `/?city=…&neighbourhood=…&property=…`, so a shared
  link, a new tab and a no-JS visitor land on the same selection.
- **The filter is complete and bounded.** The first page is eight homes and the next page loads
  near the end of the loaded sequence; "Show more homes" remains an explicit fallback. Pins for
  the whole scoped inventory are drawn, so the bar states the real inventory and how much of it
  is mapped ("21 homes · 18 mapped"). A shared link to a later home walks those bounded pages
  until it is rendered, then places it. Description, amenities and extra photographs sit behind
  one disclosure inside the section.
- **The scope overview is a section too.** Selecting a filter or a home returns to it explicitly;
  "Overview" clears the property and frames the scope. A scope with a dispersed inventory uses
  a readable span and offers "Show all locations" for the full extent, rather than falsifying
  the geography to force a close-up.
- **Layout is measured, not guessed.** On wide screens the map keeps at least 55% of the stage
  at 900px and 60% at 1280px; padding is measured from the canvas and the exposed ground,
  intersected with the viewport, so the selected home stays inside the visible ground as the
  feed scrolls. On phones the stage is one screen tall: a 42svh map band above a feed that
  scrolls on its own, so the map stays visible while the homes pass beneath it.
- **One camera, one owner.** `lib/map-background.ts` still owns the camera; discovery only
  decides what is being read. Clicks on the transparent ground are forwarded to the one map
  owner, so a real pointer reaches a rendered pin. Reduced motion keeps the still and the
  sequence; the map loads on engagement rather than page load.
- **The URL is `/?city=<slug>&neighbourhood=<exact name>&property=<slug>`.** Explicit selections
  push history; passive scrolling replaces the current entry so a scroll through twenty homes
  does not fill the Back stack. Back/Forward restore the scope and the home; invalid values are
  dropped rather than guessed.
- **A selection URL is also rendered server-side** as a bounded `<noscript>` fallback: the
  selected home, its nearby list, its neighbourhood's first page of rows and the full-page
  link. Without JavaScript the stage shows the four comparison cards and their ordinary links.

### The data route

`GET /api/atlas.json` (`src/pages/api/atlas.json.ts`) is the homepage's own bounded read, so the
page never ships the whole catalogue or every description in hidden markup:

- `view=inventory&city=<slug>&neighbourhood=<exact>&offset=&limit=` → one page of compact card
  rows (8 by default, 24 maximum) for that exact scope, newest first, with `total` and `mapped`
  counts for the whole scope. Offset is clamped to the list length; past the end is an empty
  page with the real total, not a repeated last row.
- `view=property&slug=<slug>&city=&neighbourhood=&direction=prev|next` → one property's public
  inspector record, its position in the scoped order, and its nearest published places as
  separate fields (`id`, `name` or null, `category`, `categoryLabel`, coordinates, metres,
  formatted distance). An endpoint of the list answers `409` rather than wrapping.

It validates the city, the exact neighbourhood and the slug against the same content contract
the pages use, returns only fields the design already publishes, and caches for 30 seconds
(`stale-while-revalidate=300`). It carries no tenant configuration and no CMS credentials.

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
