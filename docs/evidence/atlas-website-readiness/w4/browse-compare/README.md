# Browse + Compare — live build evidence

Real Astro dev build (`http://127.0.0.1:4393`, local test media fixture) captured 21 Dec 2026.
Screenshots are 1440 × 900 (desktop) and 390 × 844 (phone). Each live capture is paired with the
owner-approved mockup shot of the same state in `mockup/`.

| State | Live capture from the build | Mockup reference |
|---|---|---|
| S1 desktop browse + selected | `live/desktop-s1-browse-selected.png` | `mockup/desktop-s1-browse-selected.png` (`docs/design/shots/desktop-s1-browse-selected.png`) |
| S2 desktop four picks, tray, pins | `live/desktop-s2-four-picks.png` | `mockup/desktop-s2-four-picks.png` (`docs/design/shots/desktop-s2-four-picks.png`) |
| S3 desktop compare open | `live/desktop-s3-compare-open.png` | `mockup/desktop-s3-compare-open.png` (`docs/design/shots/desktop-s3-compare-open.png`) |
| S3b desktop compare scrolled | `live/desktop-s3b-compare-scrolled.png` | `mockup/desktop-s3b-compare-scrolled.png` (`docs/design/shots/desktop-s3b-compare-scrolled.png`) |
| S4 phone Browse 60 % | `live/phone-s4-browse.png` | `mockup/phone-s4-browse.png` (`docs/design/shots/phone-s4-browse.png`) |
| S5 phone Detail 92 % | `live/phone-s5-detail.png` | `mockup/phone-s5-detail.png` (`docs/design/shots/phone-s5-detail.png`) |
| S6 phone Compare 30 % | `live/phone-s6-compare.png` | `mockup/phone-s6-compare.png` (`docs/design/shots/phone-s6-compare.png`) |
| Overview (mockup only) | — | `mockup/overview-all-states.png` (`docs/design/shots/overview-all-states.png`) |

## Proof

`node scripts/verify-atlas-browse-compare.mjs http://127.0.0.1:4393 --shots=docs/evidence/atlas-website-readiness/w4/browse-compare/live --report=docs/evidence/atlas-website-readiness/w4/browse-compare/report.json`

**Browse + Compare: 127/127 passed, 0 failed.** Raw results and measured geometry:
`report.json`. Chromium headless + SwiftShader software WebGL; not a real phone/GPU pass.

The suite covers: 320 px rail, summary strip, controls, 145 virtualised 64 px rows (14 ranked,
131 not ranked, none clipped), opaque (alpha 1) rail, right panel, desktop compare sheet and phone
sheet/header surfaces with no world UI showing through, phone Compare hiding the level chips,
Aerial tour and Reset (compass kept) with every in-extent pick inside the visible strip and no
pin box intersecting a visible world control, hover ↔ pin highlight, Add to compare / In compare toggle sync,
pick order in URL/chips/pins/columns, compare sheet geometry (220 px strip, 613 px sheet, 40 px
bar, 100 px header, 168 px label column, 4 × 318 px columns, 56 px footer), real projected GPS
pins, H/V bus lanes, sticky header/label, honest marks (USD-scoped Lowest and Lowest / m², no
Earliest when all picks are delivered), hidden all-null rows, "Not published by the developer",
Only differences, Ask about these (n) into the existing EnquiryForm in local no-send mode (zero
network requests), Escape restoring camera/rail/selection/focus, pick removal renumbering,
outside-world listings (`kinkax`, `kachava-jungla`; extent-derived) with no pin/camera move/bus,
URL history/back/forward/share, noindex + sitemaps, ES strings, reduced motion, normal-motion
camera easing, type floor ≥ 10 px, phone tabs/snaps/pair pager/swipe/sticky CTA/outside note.

Other required suites on the same build: `verify-atlas-w2-ssr` 61/61, `verify-atlas-w2-journey`
78/78, `verify-atlas-w4-home` 213/213, `verify-atlas-w3-opening` 74/74,
`verify-atlas-w3-responsive` 406/406, `verify-atlas-w3-enquiry` 109/109.

## What differs from the mockup, and why

- **Live 3D world vs mockup plate.** The mockup strip is a still plate standing in for the
  runtime; the build renders the live world camera at the strip height with real projected GPS
  pins (≤ 2 px) and H/V bus lines into the column headers. No pinned positions are hand-placed.
- **Missing local structured facts.** Local data lacks structured `bathrooms`, `lot`,
  `financing_plan` and `unit_types` for the four picks, so those all-null rows are hidden per the
  rule and blank remaining cells print `Not published by the developer` (4 desktop cells). 404
  Tulum's neighbourhood is prose-derived `Region 10`, qualified `Label in prose only`.
- **Right detail panel.** The live panel keeps the existing product `.ld__*` detail content and
  adds the 34 px `Add to compare` / `In compare ✓ n` control under its bar; the mockup is a
  stylised restyle of the same content, so type/spacing differ.
- **Phone S4 pin position.** The single selected pin is centred in the visible strip by the
  single-point camera fit, not at the mockup plate's hand-placed offset; it is the real GPS
  projection through the live camera.
- **World chrome on phone.** Live world controls sit in the visible strip above the sheet (keeps
  them reachable and unobscured); the static mockup does not draw world chrome.
- **No live world in catalogue-only towns.** Cross-town picks persist in URL/chips/rows (e.g.
  `/explore?city=playa-del-carmen&compare=hygge,mayan-view`), but with no mounted world there are
  no pins or bus lines to draw.
- **Local staging robots.** Local staging emits `noindex, nofollow` globally; selection/compare
  query URLs additionally get the route's `noindex` and never appear in the XML sitemaps.
- **Standalone `/listings` index and `/listings/<slug>` detail.** The design note's component change
  list scopes the rail/panel/compare work to the ExploreDashboard/Explore/Home surfaces; the
  separate static `/listings` catalogue and `/listings/<slug>` detail template keep their existing
  layouts. In-Explore detail links still open `/listings/<slug>`.
- **Data limits reported, not faked.** No per-m² aggregate (rail shows `MEDIAN FROM`), no current
  FX rate (2 currencies, USD-scoped marks, no `FX 2026-12-14`), no `Earliest` when all picks are
  delivered.
