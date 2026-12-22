# First-light follow-up — neighbourhood labels, visible bounds and FX audit

Local-only follow-up on top of the pushed first-light commits `ec96460f` and
`79ecb811bf7a58ef222f6f9d66da31382e043d58`. No deploy or push was performed.
Browser evidence is Chromium headless + SwiftShader software WebGL (diagnostic, not
device timings).

## Changes

- **Neighbourhood labels.** In the neighbourhood view, listings with an ask show
  `Name · price`; listings without a published ask show the name only, so the
  repeated `Price on request` / `Precio bajo consulta` pills are gone there. The
  listing-level view keeps the existing `Name · price` format (including honest
  on-request wording). The payload now carries an explicit `priceOnRequest` flag
  through `buildExploreView` → `explore-client` → `WorldV4Pin.normalizePins`.
- **Visible label bounds.** Label boxes are measured with the real DOM size and
  must fit inside the canvas with a 4 px inset, excluding the visible host overlays
  (subject/side panels, phone head, sheet body, compare panel, sheet). A label
  whose candidate boxes cross those bounds is not drawn; pin dots are untouched.
  The label-size cache now keys on `labelLevel` as well as text and max width so
  neighbourhood (`price`) and listing (`name-price`) labels cannot reuse stale
  measurements for the same pin.
- Built world package hash: `7fa3f0e542bb` (`build-check.log`,
  `opening-test.json`).

## FX / data question (evidence in `fx-audit.json`)

The 47 Tulum staging rows showing "No current exchange rate" / price-on-request
are not a missing listing field and not an Atlas code bug:

- Staging Tulum has 145 rows / 145 world listings; 47 are `no_fx`.
- All 47 `no_fx` rows have `currency: "MXN"` (0 missing), a valid `price_from`
  and `price_to` (0 missing), and all source asks are in MXN.
- The staging FX dataset is present (`base: "USD"`, `rates.MXN: 19.8474`,
  `CAD`, `EUR`), but its `as_of` is `2026-12-14T11:15:06.990192+00:00`, about
  196 h old relative to 2026-12-22. Atlas `FX_MAX_AGE_MS` is 48 h, so `fxOf`
  marks the snapshot not fresh and withholds USD conversion as designed. The
  local fixture likewise carries a stale FX row (`stale: true`).
- No Atlas code change was made for this.

## Proof

- **Local fixture** `verify-atlas-first-light.mjs` on `http://127.0.0.1:4393`:
  **115/115 passed** (`local/report.json`, `local/report.log`,
  `local/screenshots/`, `local/films/`, `local/frames/`). Screenshots cover
  desktop 1440×900 and phone 375×667, EN and ES, at city, neighbourhood,
  neighbourhood-centered-on-a-priced-listing, listing, and selected-listing POI
  views. Neighbourhood EN/ES labels were `Brahma`, `Fruits`, `Casa Chichil`,
  `Kataleya` (name-only); priced neighbourhood showed
  `Sands Tulum · MXN 3,100,000` / `Sands Tulum · $3,100,000` plus other unpriced
  names; listing level showed one `Name · price` label (`Fruits · Price on
  request` / `Fruits · Precio bajo consulta`); every level reported `clipped: []`
  and zero overlaps with ≤8 labels.
- **Staging-content local tree** `verify-atlas-first-light.mjs` on
  `http://127.0.0.1:4395` (staging content read-only through the `:4394` proxy),
  focused pins/labels scope (`ATLAS_FIRST_LIGHT_PINS_ONLY=1`): **76/76 passed**,
  saved as `staging/` (desktop 1440×900 and phone 375×667, EN/ES: all four
  profile pin/label/POI/visible-bounds blocks passed with 20 screenshots; the
  unchanged opening contract is covered by the full local run above).
- **SSR** `verify-atlas-w2-ssr.mjs`: local fixture **61/61**, staging content
  **61/61** (`ssr-local.log`, `ssr-staging.log`, `ssr-staging.json`).
- **HTTP** `verify-atlas-w3-http.mjs`: local fixture **164/164**, staging content
  **164/164** (`http-local.log`, `http-staging.log`, `http-local/`,
  `http-staging/`).
- **Node checks:** `test-atlas-world-v4-opening.mjs` **267 assertions passed**
  on `7fa3f0e542bb` (`opening-test.json`, `opening-test.log`);
  `test-atlas-explore-model.mjs` **481 assertions passed** (local projection
  `:4391`, `explore-model-test.log`); `test-atlas-w6-adapter.mjs` **324
  assertions passed** (`w6-adapter-test.log`); `test-atlas-listing-media.mjs`
  **43/43 passed** (`listing-media-test.log`); `build.mjs --check` passed
  (`build-check.log`).
