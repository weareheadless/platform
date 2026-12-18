# W3 live recovery proof — page owner strand

Date: 2026-12-18. Local only, uncommitted; Chromium headless + SwiftShader software WebGL
diagnostic only (not W4 real-device/GPU recovery acceptance). Renderer-owned lifecycle evidence
remains in the sibling files `lifecycle-48.log`, `metrics-29.log`, `package-build.log`,
`package-check.log`, `recovery-tests.log`, `README.md`, `w2-ssr-regression.log`.

**Command:** `PLAYWRIGHT_REQUIRE_FROM=/home/admin/shot/ node scripts/verify-atlas-w3-recovery.mjs http://127.0.0.1:4348`
**Result:** **27/27 passed, 0 failed** ([report.json](report.json), [report.log](report.log), [run.log](run.log)).

## What it proves

- WebGL context loss (ES/MXN, selection `muwan`, query state): honest localized message, catalogue
  and selection remain usable, no page errors; context restore returns the world to ready with the
  saved camera pose (`x=200,y=80,z=280,heading=52,pitch=-12`), locale/units/selection/URL preserved,
  exactly one canvas/renderer retained.
- Failed sector asset: retries are bounded (3 attempts, no request loop) while keeping a coherent
  live world and SSR catalogue; failure is reported via failed sectors + Retry notice + degraded
  state; explicit Retry reloads the failed tile and completes coverage (56 loaded, 0 failed) without
  navigation or losing selection.
- Missing optional sky asset disables only that upgrade; world stays ready, no error shown.
- Failed runtime import resolves the fallback with visible Retry, catalogue/filters/selection and
  document identity intact; explicit Retry mounts one world in place with zero page navigations and
  exactly one cache-busted runtime retry request.
- JS off (desktop + phone): SSR Explore browse/detail links usable, detail + no-send enquiry remain
  usable, no world nodes. Leaving Explore disposes the world; returning mounts exactly one
  renderer/canvas and keeps selection; resize keeps one renderer and no overflow.

Screenshots: [screenshots/](screenshots/) (`context-lost-es-phone.png`,
`failed-tile-fallback-retry.png`, `runtime-fallback-retry.png`).
