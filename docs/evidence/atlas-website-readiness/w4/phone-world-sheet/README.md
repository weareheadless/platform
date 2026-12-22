# Phone world-first sheet (narrow phones, <=760px)

Makes Costa Atlas usable on small/old phones: the 3D world fills the viewport under a slim
44px site header, and all browsing UI lives in one bottom sheet with three snap states
(`peek` / `half` / `full`). Tablet 768×1024 and every 761–1023 layout/behaviour is untouched
(the new CSS is `@media (max-width: 760px)` and JS gates on `isNarrowPhone()`).

## Behaviour proven

- **Slim header + full-bleed world**: `.ca-head` is 44px (+ safe-area-top); the stage starts at
  the header's bottom and runs to the viewport bottom. `document.documentElement.scrollHeight
  === innerHeight` in every state; body does not scroll; horizontal overflow is zero.
- **Sheet snaps**
  - `peek`: handle + one summary line (`145 homes · Tulum` / `145 casas · Tulum`) + Browse/Detail/
    Compare tabs, 86px (76px on short landscape) at the bottom; sheet body hidden. Crowded peek
    (width ≤480px or height ≤480px) hides secondary world controls, keeps compass + Move.
  - `half`: head at 50% of the stage, body scrolls only inside the sheet (listing rows, detail,
    compare values). Detail opens here with the selected pin framed in the world above.
  - `full`: head at the stage top under the site header, body runs to the bottom; all world
    controls (secondary controls, compass/Move, navPad) are hidden.
- **Snap controls**: tap the handle cycles `peek → half → full → peek`; drag the handle tracks
  the pointer live (`--p-top`, `data-sheet-dragging`) and snaps to the nearest state; keyboard
  on the handle supports Enter/Space and ArrowUp/Down/Left/Right, Home/End; transitions are
  disabled under `prefers-reduced-motion: reduce`.
- **Pin → half Detail → Close → peek**: tapping a world pin selects that listing, opens Detail
  at half height, keeps the selected pin anchored on its runtime GPS projection (`projectGround`,
  error ≤1.5px) with its leader and hides the redundant world popup card on the narrow sheet.
  The 44×44 Close button (same path as Escape) clears selection, returns to peek Browse, and
  restores the pre-detail camera pose.
- **Compare**: opens at the half sheet with compact chrome (secondary controls hidden, compass +
  Move visible); all four numbered pins fit the visible strip above the sheet, map tools stay
  clear, values scroll in the sheet, and the Ask CTA stays inside the sheet/viewport on short
  landscape (667×375) where the half body is only ~90px tall.
- **Home `/`**: stacked page sections are hidden once the sheet is ready; the town picker and
  listings scroll inside the half sheet; no page scroll or horizontal overflow.
- **No-JS fallback** (existing responsive suite): still readable and scrollable because the
  world-first rules only apply once `.is-sheet-ready` is set.

## Files

- `front/src/designs/atlas/lib/explore-client.ts` — `isNarrowPhone()`, three-snap state machine,
  drag/tap/keyboard handlers, narrow detail framing (`fitCameraForSinglePoint` altitude/pitch,
  half-sheet band), camera capture/restore, shallow-pitch fallback for fitting a wide pick set
  in the portrait compare strip, skipOpening reframe, compact chrome state.
- `front/src/designs/atlas/design-explore.css` — narrow `@media (max-width: 760px)` layout,
  sheet geometry, controls, detail/compare compact rules, short-landscape rules.
- `front/src/designs/atlas/components/ExploreDashboard.astro` — SSR `data-snap="half"` and the
  `145 homes · Tulum` / `145 casas · Tulum` summary line.

## Verification

New browser proof: `node scripts/verify-atlas-phone-world-sheet.mjs http://127.0.0.1:4393`
— **616/616 passed** across 375×667, 320×568, 390×844 portrait and 667×375 landscape in EN
and ES. For each viewport/locale it asserts:

- canvas coverage ≥85% of the viewport at peek (actual: 375×667 = 93.4%, 320×568 = 92.3%,
  390×844 = 94.8%, 667×375 = 88.3%) and the canvas fills the stage below the header;
- `scrollHeight === innerHeight`, no body scroll, no horizontal overflow in every state;
- half sheet geometry, one-line summary, localized tabs/close, internal list/detail/compare
  scrolling, 44×44 close;
- controls/map tools above the sheet, no control overlap, navPad opens above the sheet, hidden
  at full, compact at detail/compare;
- handle drag half→full and full→peek (live drag override), tap cycle, keyboard arrows/Home/
  Enter/Space;
- pin tap → half Detail with pin on runtime GPS projection (≤1.5px) above the sheet, leader on,
  popup card hidden, detail scrolls inside;
- Close → peek, selection cleared, pre-detail camera restored (≤0.05 world units, ≤0.2°);
- Compare half sheet: compact chrome, 4 pins inside strip, no map-tool overlaps, CTA inside
  the sheet (also at 667×375), no page scroll;
- Home `/`: picker/list inside half sheet, stacked sections hidden, no page scroll.

Fresh proof screenshots were written for every viewport×locale: `01-half-browse`, `02-peek`,
`03-half-detail`, `04-after-close`, `05-full-list`, plus `06-home` and `07-compare` (56 PNGs).

Existing suite reruns on the final tree (`:4393`, local test-media mirror):

| Suite | Result |
|---|---|
| `verify-atlas-w2-ssr.mjs` | 61/61 |
| `verify-atlas-w3-http.mjs` | 164/164 |
| `verify-atlas-w4-home.mjs` (no media arg) | 213/213 |
| `verify-atlas-w4-home.mjs --media-base=http://127.0.0.1:4393` | 322/322 |
| `verify-atlas-browse-compare.mjs` | 154/154 |
| `verify-atlas-w3-responsive.mjs` | 433/433 (406 + 27 new narrow-phone cycle/keyboard assertions) |
| `verify-atlas-phone-close.mjs` | 45/45 |

Staging read-only check: `verify-atlas-w2-ssr.mjs https://costa-atlas-824e.weareheadless.site`
(GET only, report written outside the repo) returned 58/61: the three failures are content
counts on the old staging data (Aldea Zama filter/selector 19 listings vs the expected 20, and
the published coordinate count reports 19 instead of the expected 31), not code changes. Nothing was deployed or written.

## Deliberate test expectation updates (phone only; tablet/desktop untouched)

`scripts/verify-atlas-browse-compare.mjs`:
1. Phone Browse sheet geometry: half sheet at 50% of stage (`y≈444`) replaces the old 60%
   sheet at 40% (`y≈373`).
2. Phone Browse surface opacity probe now composites ancestor layers: the selected row's 10%
   tint over the opaque sheet body counts as opaque (same requirement, no world showing
   through; avoids failing on a translucent row sitting on an opaque surface).
3. Phone sheet handle: click/Space now cycles half→full→peek→half (with aria-expanded/body
   hidden state checks and unchanged full-height stage) instead of the old collapse/expand pair.
4. Phone Detail: half-height sheet (400px at `y≈444`, world above) replaces the old 92% / 722px
   sheet at `y≈122`.
5. Phone Detail pin: selected Hygge pin stays in the visible world above the half sheet (and on
   its projection) instead of being hidden behind the old 92% sheet.
6. Phone Compare: half-height sheet with 50% world strip (`y≈444`) replaces the old 30% strip /
   70% sheet at `y≈295`; the pin-strip check message uses the actual strip height.

`scripts/verify-atlas-w3-responsive.mjs`:
1. Layout loop for viewports ≤760px (`phone-390x844`, `narrow-320x568`, `short-568x320`) expects
   click half→full, Space full→peek, Enter peek→half, with focus/overflow/no-stage-resize checks
   per step. `tablet-768x1024` and `landscape-844x390` keep the original collapse/expand checks
   unchanged.
2. Live-world loop for widths ≤760px opens full then peek (checking camera/canvas unchanged at
   both snaps) before the selection test; wider layouts keep the single collapse click.
3. Checks grew from 406 to 433 solely from the added per-snap assertions. No tablet/desktop
   expectation was changed.
