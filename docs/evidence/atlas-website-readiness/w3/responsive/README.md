# W3 responsive / keyboard / sheet proof — page owner strand

Date: 2026-12-18. Local only, uncommitted; no deploy, upload, restart, spend or real-device claim.
Chromium headless with SwiftShader is a **software WebGL diagnostic**, not W4 phone/iOS acceptance.

**Command:** `PLAYWRIGHT_REQUIRE_FROM=/home/admin/shot/ node scripts/verify-atlas-w3-responsive.mjs http://127.0.0.1:4348`
**Result:** **406/406 passed, 0 failed** ([report.json](report.json), [report.log](report.log), [run.log](run.log)).

## What it proves

- SSR / no-JS Explore and detail at desktop 1280×800, phone 390×844, narrow 320×568 and short
  568×320: no horizontal overflow, catalogue rows and detail links usable, no renderer nodes.
- Live world at all four viewports (plus landscape 844×390): one canvas, no horizontal overflow,
  stage controls, compass and Move stay inside the stage and pass an `elementFromPoint` unobscured
  check against the dashboard panels and coverage strip; desktop controls were moved into the
  visible centre-map band above the 196 px coverage strip.
- Phone/compact sheet: SSR toggle hidden until JS (`is-sheet-ready`), subject/compare/browser/geo
  wrapped in `#ce-sheet-body[data-explore-sheet-body]`; expand/collapse persists in
  `sessionStorage` `atlas:explore:sheet`, selection while collapsed expands the sheet, stage height
  is preserved while collapsed.
- Keyboard and focus: visible `:focus-visible` rings, tab order reaches sheet/controls/rows, focus
  skips the live-world fallback surface (`aria-hidden` + `inert` + `visibility:hidden`).
- Reduced motion disables transitions/smooth scroll; full-height/safe-area and short-height
  (`max-width:700px and max-height:560px`) stage rules hold.
- Touch/gesture does not move the camera when used on dashboard controls (camera stability on
  selection is finite, selection frames the listing as intended).

Screenshots: [screenshots/](screenshots/) (SSR and live desktop/phone/narrow/short/landscape).
