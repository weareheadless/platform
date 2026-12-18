# W3 real-time opening / interruption / stall proof — page owner live run

Date: 2026-12-18. Local only, uncommitted; Chromium headless + SwiftShader is a **software**
recording diagnostic, not W4 real-phone/iOS Safari or hardware-GPU acceptance. Renderer-owned
Node/telemetry evidence remains in `README.md`, `PAGE_OWNER_HOOKS.md`, `opening-test.log`,
`opening-telemetry.json`; this file records the page-owner live browser run.

**Command:** `PLAYWRIGHT_REQUIRE_FROM=/home/admin/shot/ node scripts/verify-atlas-w3-opening.mjs http://127.0.0.1:4348`
**Result:** **74/74 passed, 0 failed** ([report.json](report.json), [report.log](report.log),
[page-owner-run.log](page-owner-run.log)). Package `b199755fed0a`.

## What it proves (live Chromium, real-time recordings from navigation)

| Area | Evidence |
| --- | --- |
| Full real-time opening | `recordings/desktop-opening-full.webm` (1280×800) and `recordings/phone-390-opening-full.webm` (390×844); opening-start → approach/close-pass/climb-out → opening-end; bounded 15.6 s shot; camera settles at rest with zero drift over the post-end interval (no idle loop). |
| SSR usable first | Desktop catalogue 12 rows/heading present before engagement; zero world nodes before engagement. |
| Real-coordinate pins | Run log: 131 pins in DOM matching 131 coordinate-bearing listings only; rise during shot; no synthetic pins. |
| Warm revisit | `recordings/phone-390-warm-opening.webm`: leaving and revisiting the same URL in-tab starts the full opening again (no restore from stored pose). |
| Interruption | `desktop-opening-interrupt.webm`, `phone-390-opening-interrupt.webm`: pointer drag on the canvas emits `opening-interrupted`, sets `active:false`, keeps world live, pose stays where the gesture left it. |
| Early/late redirects | `desktop-opening-early-redirect.webm`, `desktop-opening-late-redirect.webm`, `phone-390-opening-early-redirect.webm`, `phone-390-opening-late-redirect.webm`: selecting a listing mid-shot emits one `opening-redirect`, continues without `opening-interrupted`, ends on its own, and lands on selected `404-tulum` + `dev=404-tulum` in URL/state. |
| Reduced motion | `phone-390-reduced-motion.webm`: settled composition immediately, no opening events, camera pose spread 0 over >0.8 s. |
| Hidden tab | `desktop-hidden-tab.webm`: forced hidden state detected, opening clock frozen (`5.459 s` held across hidden interval), zero WebGL draw calls while hidden, pose unchanged; visible again resumes from paused time and rendering continues. |
| Network stall at scenery gate | `desktop-stall-hold.webm`: delayed tile responses reach the 6 s gate, opening waits at gate pose (`elapsedS 6.019` frozen, pose unchanged); after load the shot resolves to a finite rest or holds the same coherent gate pose (no flight into missing scenery, no page error). |
| Failed scenery + Retry | `desktop-stall-failure-retry.webm`: aborted tiles hold the broader view (`opening-held: failed-priority`), catalogue stays usable, visible unobscured Retry notice; Retry recovers coverage (0→27 loaded, status complete, failed cleared) without replaying the opening. |

Screenshots: [screenshots/](screenshots/). Recordings: [recordings/](recordings/) (named `.webm` only;
Playwright temp UUID copies removed).

## Gaps

- Software SwiftShader frame sampling is coarse; trajectory continuity is asserted from the
  opening clock/event log and post-end settle rather than from per-frame visual measurement. The
  renderer's 60 fps Node telemetry in `../opening-telemetry.json` covers shot geometry.
- No audio, no real network shaping device and no real phone/GPU acceptance; W4 remains the
  device/Safari/desktop acceptance gate.
