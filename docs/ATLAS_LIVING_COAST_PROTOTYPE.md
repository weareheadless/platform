# The city workspace — prototype notes

`/explore` (and `/es/explore`) is the candidate city screen: a place, its homes and what is
published about it, in one view. It exists **beside** the current homepage, which is unchanged.
Nothing is deployed; this runs locally.

## What it is

Three regions under the site header:

- **Rail** — destination chips, the city's own neighbourhood chips, and the filtered homes with
  photograph, price state, size, bedrooms and delivery. Selecting a home is a real link
  (`?city=&hood=&dev=`), enhanced by script so no reload is needed.
- **Ground** — one MapLibre map, live immediately (this page is a tool, not a reading page).
  It opens framed on the town (10th–90th percentile of its mapped homes, with the rest counted
  honestly in the stage note), names the catalogue's own neighbourhoods over their published
  coordinates, and states a few real asking prices. Choosing a home eases to it once.
- **Record** — the selected home: photograph, price and its state, facts, developer, price per
  m², then three panes: *This home* (nearest published places, straight-line), *The place*
  (published summary and the city's neighbourhoods) and *Market* (median, per m², change,
  coverage, extracted signals).

Comparison takes up to three homes in a session and opens a table that shows `—` where the
catalogue has nothing, rather than a zero.

## Deliberate choices

- The workspace's ground drops the reading pages' dot matrix and shows water, vegetation,
  beach and the street network at full strength. Building volumes wait until z14.2 so a town
  does not read as a field of grey boxes.
- Homes with a published price carry the map; the rest fade until the map is close enough to
  tell them apart. No clustering in the workspace.
- The camera has one owner: the controller decides, the map module performs. Opening the page
  frames the city; only an explicit choice moves closer.
- Everything is server-rendered and usable without JavaScript: every home is a link, the
  record is in the HTML, and the panes stack.

## Evidence

- `scripts/verify-atlas-workspace.mjs` — layout ratio, one map instance, opening camera, row
  selection and URL, record panes, comparison, history, a home without coordinates, phone band
  and sheet, no-JS fallback, both locales.
- The existing `verify-atlas-discovery.mjs`, `verify-atlas-background.mjs`,
  `test-atlas-discovery-view.mjs` and the full `verify-atlas.mjs` harness (52 runs, 2,775
  checks) pass against this branch: the map changes are gated on the workspace variant.

## Not connected yet

Research feeds, developer records, market history and marine/weather are **not** wired. The
Market pane shows what the catalogue already publishes (medians, price change, freshness,
extracted signals) and says *not measured* where it is absent. No conditions reading is shown
until the pipeline publishes one.

## Running it

```
cd front
WH_DEV_SITE=https://wh-test-adapter-emdash.weareheadless.site \
WH_DEV_TOKEN=<token file> \
WH_DEV_TITLE="Costa Atlas" WH_DEV_TAGLINE="Riviera Maya, measured." \
WH_DEV_ASSETS=/home/admin/hp-atlas/.map-assets \
WH_DEV_POI=/home/admin/hp-atlas/.map-assets/poi \
WH_DEV_PLATES=/home/admin/hp-atlas/front/public/atlas-plates \
npx astro dev --port 4336 --config scripts/atlas-dev/atlas.dev.config.mjs
```

`/explore?city=tulum` on port 4336. The baseline preview stays on 4335.
