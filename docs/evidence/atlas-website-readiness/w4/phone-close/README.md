# Phone sheet close control — proof

Visible close button on the phone Browse/Detail/Compare sheet header, 44×44 px, localized
`aria-label` (`Close` / `Cerrar`), keyboard focusable, matching the panel rule and warm lit top
edge. It calls the same close path as `Escape` (no second close implementation):

1. close the compare enquiry composer when open;
2. leave Compare / close the desktop compare sheet;
3. clear the selected listing (same as Escape);
4. on phone Browse with nothing left open, collapse the sheet and reveal the world.

Desktop keeps its existing panel controls; the phone-only button is `display: none` at ≥1024 px.

## Checks run

- `node scripts/verify-atlas-phone-close.mjs http://127.0.0.1:4393` — **45/45 passed**.
  - 390×844 and 430×932, EN and ES: button visible, 44×44, unobscured, inside viewport,
    localized label, does not cover tabs, no horizontal overflow, reduced motion disables sheet
    and close transitions. Screenshots: `screenshots/phone-{390,430}-{en,es}-sheet-open.png`.
  - Tapping Close in Detail returns the exact same state as Escape (URL, selection, tab, world
    selection, camera pose) and raises no page errors.
  - Tapping Close on Compare returns the exact same state as Escape, restores Detail/selection/
    pre-compare camera, and keeps the selected listing's pin on its runtime GPS projection
    (≤1.5 px).
  - Tapping Close on Browse (ES) collapses the sheet exactly like Escape and reveals the world.
  - ES button is keyboard focusable (`Cerrar`) and Enter activates the same close path.
  - 1440×900 desktop: phone close is hidden and the existing panel control is unchanged.
- `node scripts/verify-atlas-w2-ssr.mjs http://127.0.0.1:4348` — **61/61 passed**.
- `node scripts/verify-atlas-w3-http.mjs http://127.0.0.1:4349 <out>` — **164/164 passed**.
- `node scripts/verify-atlas-w4-home.mjs http://127.0.0.1:4349 --out=<out>` — **213/213 passed**.
- `node scripts/verify-atlas-browse-compare.mjs http://127.0.0.1:4393` — **154/154 passed**
  (test-media mirror :4393).
- `ATLAS_EVIDENCE_ROOT=<out> node scripts/verify-atlas-w3-responsive.mjs http://127.0.0.1:4393`
  — **406/406 passed**.
- Read-only staging fetch (`curl`, GET only, no writes): `/explore?city=tulum` EN returned 200
  with 141 listings, `/es/explore?city=tulum` ES returned 200 with 145 listings; all 145 local
  keys match staging ES with 0 title/price mismatches; EN staging's 141 are a subset of the
  local 145 (staging EN lacks `canopia-villa`, `casa-makram`, `ensamble`, `magnolia`). Staging
  still serves the old build without the new close control (expected; nothing deployed).

Chromium headless + SwiftShader software WebGL, one Chromium instance at a time.
