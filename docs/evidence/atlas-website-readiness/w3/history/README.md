# W3 history, detail return and locale continuity proof — page owner strand

Date: 2026-12-18. Local only, uncommitted; Chromium headless + SwiftShader software WebGL
diagnostic only.

**Command:** `PLAYWRIGHT_REQUIRE_FROM=/home/admin/shot/ node scripts/verify-atlas-w3-history.mjs http://127.0.0.1:4348`
**Result:** **40/40 passed, 0 failed** ([report.json](report.json), [report.log](report.log), [run.log](run.log)).

## What it proves

- Initial `pushHistoryState`; popstate reloads when path/filters differ from the current selection,
  selection/filters/URL/units stay in sync, resize/orientation call `world.resize()` and preserve
  one renderer, visibility state is reflected on the root.
- Detail return: opening a listing detail and returning restores query/selection and camera
  (`x=200,y=80,z=280,heading=37.5`), skips the opening only for the explicit return record, and
  consumes `atlas:explore:return`; plain warm revisit still plays the bounded opening.
- Locale links: EN unprefixed `/listings/...`, ES `/es/listings/...`, language switch preserves the
  full query string, entry/town links localized, unknown city remains the honest message.
- Enquiry integration: detail mounts `components/EnquiryForm.astro`; old `.ca-brochure` markup and
  CSS are gone, form is `no-send` with delivery disabled, submit makes zero requests, honest note
  shown, and the enquiry verifier's single-scoped-`<style>` expectation holds.

Screenshots: [screenshots/](screenshots/).
