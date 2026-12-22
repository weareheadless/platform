# First light — listings-first Costa Atlas

Local-only opening, latest-home cards, prominent pins/labels and listing-level nearby POIs.
No deploy or push was performed; browser evidence is Chromium headless + SwiftShader software
WebGL (diagnostic, not device timings).

## Proof in this folder

- `verify-atlas-first-light.mjs` → **99/99 passed** (`report.json`, `report.log`):
  - real-time opening WebM films at 1440×900 and 375×667 (`films/`);
  - 12-still frame strips extracted from each film (`frame-strip-*.jpg`, `frames/`);
  - opening monotonic altitude, ~12 s duration, 2.5 s hold windows, real updated dates/prices
    and cover photos from the payload, input/card cancel latency, phone peek and half-sheet
    Latest homes row;
  - city/neighbourhood/listing pins and selected-listing nearby POIs at desktop and 375,
    EN and ES (`screenshots/pins-*.png`).
- `test-atlas-world-v4-opening.mjs` → **267 assertions passed** (60 fps no-pause/altitude
  contract; `build.mjs --check` ok, package `c6d3f09f6c17`).
- Node model/detail/model checks: `test-atlas-w6-adapter` 324, `test-atlas-listing-media` 43,
  `test-atlas-explore-model` 481.

## Verification reruns after the first-light changes

Run against the local fixture stack `http://127.0.0.1:4393` (content fixture on `:4391`,
media fixture on `:4392`); test reports are kept under `reruns/` locally.

- `verify-atlas-phone-world-sheet.mjs` — **698/698 passed** (`reruns/phone-world-sheet/report.json`).
- `verify-atlas-phone-close.mjs` — **45/45 passed** (`reruns/phone-close/report.json`).
- `verify-atlas-w2-ssr.mjs` — **61/61 passed** (`reruns/ssr.json`).
- `verify-atlas-w3-http.mjs` — **164/164 passed** (`reruns/http/`).
- `verify-atlas-w4-home.mjs --media-base=http://127.0.0.1:4393` — **323/323 passed**
  (`reruns/home-media-listing/`).
- `verify-atlas-browse-compare.mjs` — **154/154 passed** (`reruns/browse-compare.json`).
- `verify-atlas-w3-responsive.mjs` — **433/433 passed** (`reruns/responsive/report.json`).
- `verify-atlas-w3-opening.mjs` — **74/74 passed** (`reruns/opening/report.json`).

## Deliberately updated test expectations

- `scripts/test-atlas-world-v4-opening.mjs` rewritten for the continuous <=12 s descent with
  hold cards, phase names `descent`/`hold`/`finish`, and input cancel.
- `scripts/verify-atlas-w3-opening.mjs` updated for the new phase names/duration/redirect timing.
- `scripts/verify-atlas-phone-world-sheet.mjs` and `scripts/verify-atlas-w4-home.mjs` assert
  `#controls` (level/view/tour/reset chrome) is hidden while compass/Move and DOM power guards
  stay; clicks on hidden view/tour controls use their JS click path.
- `scripts/verify-atlas-browse-compare.mjs`: point selection scans the visible canvas band when
  dense 44 px pin hit targets cover the centre/fallback offsets, and wheel retries compare
  against the pre-wheel altitude; projection/tolerance assertions unchanged.
- `scripts/verify-atlas-w3-responsive.mjs`: the Latest homes strip is treated as an intentional
  horizontal scroller (off-screen cards are not page clipping), world chrome is expected hidden
  with compass/Move visible, and the narrow-phone sheet cycle starts from the opening's `peek`
  state (peek → half → full → peek) while asserting no camera/canvas jump.
- `scripts/verify-atlas-w3-opening.mjs`: under throttled software-GL frame sampling, a missed
  `opening-phase:finish` event is accepted only with a finite `end` state and `opening-end`;
  planned duration (12 s) is checked alongside sampled active frames; warm revisit accepts a
  completed bounded opening when the start event is present. The 60 fps phase/timing contract
  remains exact in `test-atlas-world-v4-opening.mjs`.
