# W4 world-first home proof — page owner strand

Date: 2026-12-19. Local only; Chromium headless + SwiftShader software WebGL
diagnostic only. **Not a device or GPU pass, and nothing was deployed.**

**Command:** `PLAYWRIGHT_REQUIRE_FROM=/home/admin/shot/ node scripts/verify-atlas-w4-home.mjs http://127.0.0.1:4349`
**Result:** **27/27 passed, 0 failed** ([report.json](report.json), [run.log](run.log)).

## What it proves

- `/` mounts the published Tulum miniature with **no press**: `.ce` reaches
  `is-opening is-world-live` and the bounded opening runs
  `starting → running → done` (17.9 s of software time at 1440×900, so the
  state log — not a fixed sleep — is what the check reads).
- The picker is the way in. Tulum is the modelled entry and enters in place;
  Playa del Carmen, Cancún and Puerto Morelos are honest **catalogue only**
  links to `/explore?city=<slug>`. Counts on the page: 145 / 102 / 8 / 8.
- The dashboard, the listings and a listing's data are the same surface as
  `/explore`: 12 rows per page with the asking-price comparison, a selected
  listing with facts and a `/listings/xacte` detail link, and a detail page that
  keeps one `h1`, ships no world payload and returns to
  `/explore?city=tulum&dev=xacte`.
- One `h1` on the home page, the dashboard subject ("Tulum"), not a second hero.
- EN and ES (`html lang=es`, localized picker copy, `/es/explore?city=…` links);
  1440×900 and 390×844 with no horizontal overflow, the picker and city panel
  inside the first phone sheet, and a listing opening in the sheet with facts.
- A catalogue-only town (`/explore?city=playa-del-carmen`) never mounts a
  canvas, keeps the honest still and the coverage note, and still ships the
  catalogue and comparison.
- `/explore?city=tulum` auto-mounts without a click; reduced motion mounts the
  world and never plays the opening (`started`, not `running`); save-data keeps
  the still and the explicit control; no WebGL keeps the plate and the SSR
  catalogue and **drops the automatic-open promise** instead of leaving it.

## Stills

Desktop 1440×900: [opening](stills/desktop-01-home-opening.jpg) ·
[dashboard](stills/desktop-02-dashboard.jpg) ·
[after choosing Tulum](stills/desktop-03-tulum.jpg) ·
[listing in the panel](stills/desktop-04-listing.jpg) ·
[detail page](stills/desktop-05-detail-page.jpg) ·
[catalogue-only town](stills/desktop-06-catalogue-only.jpg).

Phone 390×844: [opening](stills/phone-01-home-opening.jpg) ·
[after choosing Tulum](stills/phone-02-tulum.jpg) ·
[listing in the sheet](stills/phone-03-listing.jpg) ·
[detail page](stills/phone-04-detail-page.jpg).

Spanish: [home](stills/es-01-home.jpg).

## Not proven here

- Real phone, iOS Safari, real GPU, frame times, thermals and cost — the W4
  device acceptance is unchanged and still open.
- Deployment: the commit is for the platform owner to publish, not the agent.
- The opening-era world suites (`verify-atlas-w2-journey`, `verify-atlas-w3-*`)
  assert the superseded click-to-engage lane and fail at
  `[data-world-activate]`, which this contract hides and disables once the world
  auto-mounts. They are kept as the record of that lane.
