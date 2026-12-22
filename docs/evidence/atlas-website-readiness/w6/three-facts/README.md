# Three-facts contract — confidence, sales progress and price position

Local-only work on top of the follow-up commit `fa41009a` (parent `79ecb811`).
No push, deploy or staging write was performed. Browser evidence is Chromium
headless + SwiftShader software WebGL (diagnostic, not device timings).

## Changes

- **Model (`front/src/designs/atlas/lib/model.ts`).** Normalizes the nullable
  shared fact columns `confidence`, `sales_progress` and `price_position`
  (camelCase stored JSON keys, plus tolerant snake_case aliases and JSON-string
  columns). Invalid required pieces normalize to `null`; nothing is invented.
  The photo-only hold is unchanged:
  `held = contract && !withdrawn && !usableImage(cover)` — no listing is held
  back for missing facts.
- **Detail surfaces.** Full SSR `/listings/[slug]` (`ListingView.astro`) and the
  Explore side panel + client (`listing-detail.ts` → `listing-detail-html.ts`)
  render the same three facts in the page locale:
  - confidence badge, reasons (`reasonsEs` on `/es`, never an English fallback)
    and `sourcesNewest` formatted as a calendar date;
  - sales progress line `X% sold (sold/unitsPrinted) · as of <date>`, with a
    change line only when `change` is non-null (never `changeNullReason`);
  - price position per unit type `price/m² vs <town> median, n=<cohortSize>`,
    with a visible Indicative/Indicativo marker only when `indicative` is true.
- **Browse rows.** Confidence appears when present on Explore browser cards
  (`[data-explore-row]`), Explore rail rows (`[data-rail-row]`), the selected
  subject header (SSR and client), and listing index rows (`Row.astro`, used by
  `/listings`, town pages and home latest rows). Null renders nothing.
- **Separation.** The three facts stay out of `ListingDetail.facts`,
  `worldListings`, dashboard, latest-home and compare payloads.
- **Fixtures/tests.** `scripts/fixtures/atlas-w6-ingestion.mjs` covers
  high/medium/low confidence, EN + ES reasons, non-null and null `change`,
  `indicative` true/false and an all-null row. `scripts/test-atlas-w6-adapter.mjs`
  and `scripts/test-atlas-explore-model.mjs` assert normalization, exact EN/ES
  wording, null omission, publishing (bundle/sitemap/detail/route), and no
  world/dashboard/compare leak.

## Proof

### Node checks

- `node scripts/test-atlas-w6-adapter.mjs` — **412 assertions passed**
  (`adapter-test.log`).
- `ATLAS_MIRROR_URL=http://127.0.0.1:4391 node scripts/test-atlas-explore-model.mjs`
  — **481 assertions passed** (`explore-model-test.log`).
- `node scripts/test-atlas-listing-media.mjs --offline` — **41/41 passed**
  (`listing-media-test.log`).

### Local three-facts browser proof

A temporary, read-only local mirror on `http://127.0.0.1:4496` served the genuine
local catalogue with the fixture fact values injected onto existing rows; the
local working tree served it at `http://127.0.0.1:4497`. This mirror is outside
the repository and is not committed.

`local/report.json` and `local/report.log`: **51/51 passed**, with screenshots
in `local/screenshots/`:

- full detail EN/ES: high/medium/low badges, EN/ES reasons and dates, exact
  sales + non-null change lines, null change with no change line or reason,
  both price-position rows with Indicative only on the true row, ES with no
  English fallback;
- all-null row and all-null Explore selection: no fact markup anywhere;
- Explore browser cards, rail rows, selected subject and side-panel detail show
  matching badges/facts; rail rows stay **64px** tall with unclipped badges;
- listing index rows show High/Medium/Low badges and omit the all-null row;
- desktop 1440×900 and phone 390×844: no horizontal overflow, new fact text at
  or above 10px, no page errors.

### Staging-content read-only proof (null/absent facts)

Staging content was read through a GET-only local proxy (`:4394`), served by the
local working tree on `http://127.0.0.1:4395`. Both EN and ES first pages
(100 rows each) had **0** non-null or present `confidence` / `sales_progress` /
`price_position` values (`staging-null-check.json`). Probed pages returned 200
with **0** new fact hooks: `/listings/404-tulum`, `/es/listings/404-tulum`,
`/explore?city=tulum`, `/es/explore?city=tulum`, `/listings?town=tulum&sort=name`.

- `verify-atlas-w2-ssr.mjs` — **61/61 passed** (`ssr-staging.log`,
  `ssr-staging.json`).
- `verify-atlas-w3-http.mjs` — **164/164 passed** (`http-staging.log`,
  `http-staging/`).
- `verify-atlas-w2-journey.mjs` — **78/78 passed** (`journey.log`,
  `journey/journey.json`).
- `verify-atlas-w3-responsive.mjs` — **433/433 passed**
  (`responsive-staging.log`, `responsive/report.json`).

Staging null rows render cleanly with the new facts omitted; the three-facts
markup and interaction proof is the local browser run above.
