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
- **Home `/` (narrow phone, `data-surface="home"`)**: a world-first landing that opens on the
  world at `peek` (or `half` if half would still leave ≥55% of the viewport uncovered; at the
  four test sizes half leaves ≤50%, so the computed initial snap is `peek`). The camera frame is
  the Explore city pose with sea/horizon visible under the 44px header; the canvas top equals
  the header bottom and no flat clear-colour band sits above it. Stacked page sections are
  hidden once the sheet is ready; there is no page scroll or horizontal overflow.
  - **Peek controls**: the three level chips (`City`/`Neighbourhood`/`Listing` or ES) stay in
    one compact row top-left beside compass/Move, even on crowded peek (Home overrides the
    Explore crowded-peek hide). At ≤360px they collapse into one segmented pill with the active
    level orange. `Aerial tour` and `Reset` are 34px icon-only buttons (`▶`/`■`, `↺`) with
    localized EN/ES `aria-label` and `title` (`Aerial tour`/`Recorrido aéreo`,
    `Reset view`/`Reiniciar vista`; changes to pressed state update the label).
  - **Half sheet**: only the one-line localized summary (plus tabs/close) and the “Start with a
    place” picker. The picker is single-column whole rows (name left, listing count/availability
    meta right, no clipped text or two-column squeeze); `.ce__subject` is the one inner scroll
    container, so every row is fully visible or reachable by scrolling inside the sheet. The
    stats, filters and ranked list (the rail) are hidden at half, not squeezed into it.
  - **Full sheet**: the same scroller shows stats, filters and the ranked listing rows; all
    world controls hide under the full sheet, as on Explore.
  - **Compositor root cause of the old light-blue top band**: it was not sky or camera. Chromium
    clipped the WebGL canvas top when Home had nested scrollers (`.ca-townpick` and `.rail .rows`)
    and an opaque `.ce__subject` background, letting `.aw4-root`’s clear colour
    `rgb(185,217,230)` show through below the header. Home now uses a single transparent
    `.ce__subject` scroller while `.ce__sheet-body` owns the opaque dark surface, the picker is
    `overflow: visible`, and the rail is not a nested scroller; the rendered top shows the same
    sea/horizon/terrain as Explore.
- **No-JS fallback** (existing responsive suite): still readable and scrollable because the
  world-first rules only apply once `.is-sheet-ready` is set.

## Files

- `front/src/designs/atlas/lib/explore-client.ts` — `isNarrowPhone()`, three-snap state machine,
  drag/tap/keyboard handlers, narrow detail framing (`fitCameraForSinglePoint` altitude/pitch,
  half-sheet band), camera capture/restore, shallow-pitch fallback for fitting a wide pick set
  in the portrait compare strip, skipOpening reframe, compact chrome state, Home initial-snap
  geometry (`narrowHomeInitialSnap`, ≥55% uncovered) and localized action-button labels.
- `front/src/designs/atlas/design-explore.css` — narrow `@media (max-width: 760px)` layout,
  sheet geometry, controls, detail/compare compact rules, short-landscape rules, and the Home
  stack (compact controls/segmented 320px levels, picker rows, single `.ce__subject` scroller,
  half/full content gating).
- `front/src/designs/atlas/components/ExploreDashboard.astro` — SSR `data-surface` (`home` /
  `explore`) and `data-snap` (`peek` for Home, `half` for Explore), plus the
  `145 homes · Tulum` / `145 casas · Tulum` summary line.

## Verification

New browser proof: `node scripts/verify-atlas-phone-world-sheet.mjs http://127.0.0.1:4393`
— **698/698 passed** across 375×667, 320×568, 390×844 portrait and 667×375 landscape in EN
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
- **Home `/`**: initial computed snap `peek`; world canvas top equals header bottom (±2px) and
  ≥55% of the viewport is uncovered; localized summary and 44×44 close/tabs; at peek the three
  level chips are one aligned compact row clear of compass/Move (segmented pill at 320px), and
  `Aerial tour` / `Reset view` are compact icon buttons with EN/ES ARIA labels; at half the
  rail and subject body are hidden, only the picker shows, every row is a whole single-column
  row inside the sheet and reachable by scroll, with no internal clipping; at full stats,
  filters and the ranked list appear inside the same scroller; stacked sections stay hidden and
  there is no page scroll.

Fresh proof screenshots were written for every viewport×locale: `01-half-browse`, `02-peek`,
`03-half-detail`, `04-after-close`, `05-full-list`, `06-home-peek`, `06-home-half`,
`06-home-full` and `07-compare` (72 PNGs; the old single `06-home` shot was removed).

Existing suite reruns on the final tree (`:4393`, local test-media mirror):

| Suite | Result |
|---|---|
| `verify-atlas-w2-ssr.mjs` | 61/61 |
| `verify-atlas-w3-http.mjs` | 164/164 |
| `verify-atlas-w4-home.mjs` (no media arg) | 214/214 |
| `verify-atlas-w4-home.mjs --media-base=http://127.0.0.1:4393` | 323/323 |
| `verify-atlas-browse-compare.mjs` | 154/154 |
| `verify-atlas-w3-responsive.mjs` | 433/433 (406 + 27 new narrow-phone cycle/keyboard assertions) |
| `verify-atlas-phone-close.mjs` | 45/45 |

Staging read-only check: `verify-atlas-w2-ssr.mjs https://costa-atlas-824e.weareheadless.site`
(GET only, report written outside the repo) returned 58/61. The three failures are content
counts on the older staging data, not code changes; nothing was deployed or written:
1. `/explore?town=tulum&neighbourhood=Aldea%20Zama` returns 19 and the selector shows
   `Aldea Zama (19)` instead of expected 20.
2. The exact-neighbourhood filter check returns 19 instead of 20.
3. The Tulum no-coordinate assertion reports 19 instead of expected 14 (the message notes 31
   across the coast).
Read-only payload comparison of local vs staging `/explore?city=tulum` (both 145 homes) shows
the staging payload has 19 no-coordinate rows vs local 14, and the extra five are exactly
`canopia-villa`, `casa-makram`, `ensamble`, `lik-xelba` and `magnolia` (`lat: null, lng: null`
on staging). Those five are the only coordinate/neighbourhood deltas across all 145 rows;
staging also carries raw feed-style hood labels for them (`region-8` for `canopia-villa` and
`ensamble`, `region-15` for `casa-makram` and `lik-xelba`, and `aldea-zama` /
`Aldea-Zama` for `magnolia`). That is why Aldea Zama drops from 20 to 19 (`magnolia` leaves
the canonical `Aldea Zama` group) and why Tulum’s no-coordinate count rises from 14 to 19.
The frozen local seed (`w4/staging-seed/content-v2.json`) has coordinates for all five and
normalized neighbourhoods (`Region 8`, `Región 15 (Tulum)`, `Aldea Zama`), matching the local
payload; the staging payload itself carries no explicit feed/adopt flag, so from the served
data alone these are the five rows matching the “feed-adopted rows without coordinates”
hypothesis (and the only rows differing between local and staging).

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

`scripts/verify-atlas-w4-home.mjs` (phone Home only; desktop/tablet unchanged):
1. 390px Home flow now expects the new world-first `peek` landing, taps the sheet handle to
   `half` before checking the picker/summary sheet height, and lifts the sheet from `half` to
   `full` after picking Tulum so the ranked rail used by the listing test is present.
2. In the 390px listing-level section, Home `/` is lifted from `peek` to `full` before selecting
   the first `[data-rail-row]`; previously the rail was already visible in the first sheet.
3. In the `--media-base` photo/gallery checks at 390px (`?dev=<slug>` and `?dev=xacte`), the
   sheet is opened from `peek` to `half` before waiting for the detail hero/gallery image to be
   visible; the same photos, ratio/lazy/priority and lightbox assertions run. This adds one
   Home-initial-snap check per phone run: total assertions move from 213→214 (standard) and
   322→323 (media-base).
