# W6 ingestion-contract compatibility

Local-only compatibility work for the step-11 content contract. No deployment or write to
staging was performed.

## Changes proven

- `neighbourhood_slug` resolves to the canonical display name for contract rows and for raw
  slug-like legacy names; unknown slugs show no neighbourhood (the raw slug is preserved on
  `neighbourhoodSlug`). The Explore selector/filter uses the resolved name.
- `price_history` accepts both the existing legacy wrapper (unchanged output) and the contract
  array `[{ date, price, priceMax|null, currency }]` (sorted oldest-first, deduped per date +
  currency keeping the last input row; change % only when at least two points share a currency).
  `priceMax` renders as a range in the listing detail.
- `amenityLabel` translates common snake_case keys (EN/ES) and falls back to underscores shown
  as spaces with original case preserved.
- `pricePerSqm` contract object `{ currency, indicative, values }` normalises to the existing
  view shape.

## Evidence

No push or deploy was performed: `https://costa-atlas-824e.weareheadless.site` still serves the old
staging code/data; the staging-content proof below is the local working tree reading staging
content through a read-only GET proxy.

- Fixtures: `scripts/fixtures/atlas-w6-ingestion.mjs` (jade contract row + legacy-row wrapper).
- Adapter/contract fixture test: `node scripts/test-atlas-w6-adapter.mjs` — **324 assertions passed** (`adapter-test.log`).
- Listing media/detail test: `node scripts/test-atlas-listing-media.mjs` — **43/43 passed** (`listing-media-test.log`).
- Explore model/selector test against the local fixture projection (`ATLAS_MIRROR_URL=http://127.0.0.1:4391`): **481 assertions passed** (`explore-model-test.log`).
- SSR against the local working tree serving **staging content read-only**:
  `http://127.0.0.1:4395` (content GETs proxied to `https://costa-atlas-824e.weareheadless.site`,
  GET only) — **61/61 passed** (`ssr-staging.json`, `ssr-staging.log`, `staging-ssr.json`).
  - `staging-ssr.json` records `/explore?city=tulum`: selector option `Aldea Zama (20)`,
    magnolia `neighbourhood: "Aldea Zama"`, detail page shows Aldea Zama and no raw `aldea-zama`.
- HTTP against the same local working tree + staging content read-only — **164/164 passed**
  (`http-staging/`, `http-staging.log`).
- Local fixture SSR `verify-atlas-w2-ssr.mjs http://127.0.0.1:4393` — **61/61 passed**.
- Local fixture HTTP `verify-atlas-w3-http.mjs http://127.0.0.1:4393` — **164/164 passed**.
- Detail journey suite `verify-atlas-w2-journey.mjs http://127.0.0.1:4393` — **78/78 passed**
  (`journey.json`, `journey.log`). Two deliberate harness expectation updates for the
  current app chrome (no product change): the "detail page does not mount the world" check
  counts world markers and the world stage canvas, excluding the listing plate's own
  `.ca-plate__leaders` canvas (non-world leader lines); and the phone ES no-coordinates
  journey switches to the Browse tab first so the stage fallback action is above the
  Detail half-sheet, then engages the world and returns to Detail with the same selection.
- Detail / world-return journey `verify-atlas-w2-journey.mjs http://127.0.0.1:4393` — **78/78 passed** (`journey.json`, `journey.log`).
  - Deliberate harness expectation updates, with no product code change: the detail page
    "does not mount the world" check now counts world markers and the world stage canvas
    (`.ce__world canvas`), not the listing plate's pre-existing 2D leader-line canvas
    (`.ca-plate__leaders`); on the 390 px deep-linked ES selection, the test taps the Browse
    tab (where the opt-out fallback action sits above the sheet) to engage the world, then
    returns to Detail with the same selection. Layout, selection, no-pin, overflow and
    precision-wording assertions are unchanged.
