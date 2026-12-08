# Atlas discovery UX revision — coding-agent implementation brief

## Status

Superseded by `ATLAS_SCROLL_DISCOVERY_IMPLEMENTATION_BRIEF.md` (implemented): the index
and dossier are now one scrolling sequence, so reading a home selects it instead of replacing
the index. The neighbourhood/POI data honesty, single camera owner and fallbacks below still
hold; the layout and dossier parts describe the earlier revision.

Implemented and verified locally. The neighbourhood is a compact index beside measured map
ground; a home opens as a dossier in the same column; its photograph, name, row and pin are the
primary action and only the labelled full-details link navigates; nearby places are named and
numbered on the map as well as in the list; phones get a location window instead of a connector.
`scripts/verify-atlas-discovery.mjs` covers EN/ES at 1440, 1024 and 390, the primary-action and
pin paths, the exposed-ground ratio, pin-in-ground, POI emphasis, history, rapid selection,
missing coordinates, reduced motion and the no-JS server-rendered selection. The implemented
contract is documented in `front/src/designs/atlas/README.md`.

Two deliberate details: the phone location window sits between the dossier's summary card and
its nearby card (the one place a transparent element can reveal the fixed map), and map label
text is folded to the glyph ranges the basemap ships while the DOM list keeps the exact name.

## Task and authority

Improve the existing implementation, not rebuild the site or add a map application.
This document is the next implementation brief. **This planning turn changes no runtime
code and authorizes no deployment, commit or push.** Read the current `AGENTS.md`, inspect
the working tree, and preserve existing work before implementing.

This brief supersedes the layout and listing-activation decisions in
`ATLAS_IN_PAGE_DISCOVERY_PLAN.md`. Retain that plan's data honesty, single camera owner,
restrained choreography, fallback and performance constraints where not changed below.

The user's corrections:

- Selecting a neighbourhood currently puts property cards over the map.
- Neighbourhood browsing and inspecting a listing should feel different.
- A neighbourhood shows its listings; choosing one displays that property in place.
- Property focus shows nearby POIs with text explaining what they are.
- **Quick view is the default. Only a special, explicit action opens the full listing page.**

### Product thesis

Help a buyer understand **which homes are in this neighbourhood**, then **what surrounds
this particular home**, without losing their place or leaving the homepage.

Content still leads. These are two presentation states of normal browsing, not new
user-facing modes, a mandatory map journey, or an explore/resume system.

## 1. Diagnosis: what must actually change

The present implementation is functionally sound but spatially wrong:

- Neighbourhood selection reuses the large two-column photo-card grid. The city summary
  plus this grid occupy almost the whole viewport; making cards translucent is not a fix.
- Property selection adds an inspector above the results rather than replacing the
  neighbourhood inventory surface. The two levels compete.
- `.has-inspector` currently reserves only a narrow third column for the map, and only
  above 1100px. The intermediate widths need an intentional layout too.
- Images and names in `PropertyCard.astro`, generated cards in `discovery.ts`, and the
  inspector title currently navigate to the full page. Quick view is secondary.
- Homepage nearby POIs are coloured dots without explanatory map labels. The data
  builder carries a preformatted `label`; an unnamed café can currently read only
  `130 m`. Distance alone does not explain a place.
- A fixed property zoom and a timer-based overlay reveal do not prove that the property,
  POIs and labels are visible beside the content.

Do not solve this by reducing opacity, adding a second map, shrinking type, or moving the
same oversized cards into a floating drawer.

## 2. Shared design language

Use the site's existing typefaces and `--ca-*` tokens; do not introduce a rebrand or fonts.
Keep ivory reading surfaces, dark text, quiet rules, and coral for the selected property.
Use the existing POI category colours only as secondary cues, never as the sole identifier.

The signature is a **spatial index**: a narrow, readable list beside genuinely exposed
ground. Selection transforms that same rail into a property dossier; the map explains its
surroundings. Photos support comparison, not consume the neighbourhood view.

## 3. Neighbourhood presentation

### Desktop and tablet at 900px and above

- Collapse the active city block's large summary/facts into a compact context header:
  city, selected neighbourhood, real result count, and an obvious route back to all
  neighbourhoods. Keep neighbourhood switching available, using the exact catalogue names.
- Place a **single compact result rail at the left**, targeting 320–380px on desktop.
  Adapt its width at intermediate viewports rather than keeping the old city-summary
  column beside it.
- Reserve at least **55% of the usable content width** as exposed map ground at 900px
  and above, and at least 60% at 1280px and above. Measure actual rectangles, including
  page gutters; these are acceptance requirements, not illustrative grid fractions.
- No result cards, city facts, giant summary or opaque panel may occupy that reserved
  map rectangle. A small scope caption and collision-managed map labels are allowed.
- Results are compact rows: small thumbnail, name, canonical price/state, and a short
  line of supplied bedroom/area/delivery information. Target roughly 84–108px per row.
  Do not simply make the old cards narrower.
- Each row has one primary in-page activation target and a separate full-details link.
  Missing coordinates remain visible in the list with an honest location note.
- Keep document scrolling. Do not introduce a separately scrolling desktop list as the
  default; the map remains sticky behind the page while the rail is read.

### Inventory and geography

- Show the actual matching inventory through counted pagination or “Show more”.
  Say “8 of 21 shown”, not “21 homes” beside eight rows with no way to reach the rest.
- Scope all map listing features and clusters to the exact city/neighbourhood, including
  results not yet loaded into the rail. Loading more rows must not change map scope.
- Distinguish result count from mapped count: for example “21 homes · 18 mapped”, computed
  from the entire scoped inventory, not just the current page.
- Cluster honestly where pins overlap; do not imply every home is separately visible.
  Never displace a property to false coordinates to resolve collisions.
- A quiet sentence such as “Choose a home to see its surroundings” explains the next action.
- No property-specific POIs or connector in this state.
- “All neighbourhoods” restores city inventory and framing, still using compact results
  once the visitor has started browsing. Unselected initial city sections may retain their
  editorial featured cards.

## 4. Property presentation: replace, do not stack

- Selecting a home replaces the result rail with a **single property dossier** in the same
  footprint. Do not leave the full result list underneath it in the active presentation.
  Preserve the list's data and browsing position for return.
- Keep a visible textual “Back to [neighbourhood]” action (or “Back to homes in [city]”
  without a neighbourhood), not an unexplained × as the only way back.
- Keep the broad exposed map rectangle. Do not bring back the old two-foreground-column
  layout on property selection.
- Dossier order:
  1. Back action and context.
  2. Property name, one restrained main photo, canonical price/freshness and key facts.
  3. “Nearby places”: a readable named/category list linked to the map's POI identifiers.
  4. Explicit “Full property details ↗”, previous/next and “N of M”.
  5. Optional expanded description, amenities and additional photos, using a native
     disclosure if needed. Do not put six paragraphs and a photo gallery before nearby.
- The primary property summary and the start of “Nearby places” must be visible together
  at 1440×900 and 1024×768 once the property is opened.
- Keep one restrained connector to the selected property where both ends are visible.
  The connector is secondary; it cannot compensate for a hidden map or anonymous POIs.
- Selected property is the main coral anchor. Other listings recede; POIs are visually
  distinct and explained with text. No repeating pulses.
- Close/back restores the exact filter, loaded pages, originating row and local reading
  position. Opening property 30 must not reset the list to its first eight results.
- Previous/next follows the same stable filtered order, includes unlocated homes, does
  not wrap, and does not replay the city-establishing camera movement.

## 5. Default activation and navigation contract

Apply consistently to server-rendered homepage cards, enhanced result rows, selected
property chrome and any homepage listing-pin interaction.

- Ordinary click/tap on a listing image, name, primary row/card surface or listing pin
  opens the in-page property view. No full-page navigation or reload.
- Use a real anchor for the primary target, pointing to the **homepage selection URL**:
  `/?city=<slug>&neighbourhood=<exact>&property=<slug>` (locale/units preserved).
  Enhance unmodified primary activation in place.
- Use one semantic primary target containing the row's image/name/summary where practical;
  keep the full-details link a sibling. No nested links/buttons or click-handler-only divs.
- Ctrl/Cmd-click and middle-click on the primary anchor open that same selected homepage
  URL in a new tab. They must not unexpectedly open the canonical listing page.
- Only the separately labelled **“Full property details ↗”** anchor navigates to
  `/listings/<slug>` (or its locale equivalent). No hidden title/image exceptions inside
  the inspector. Do not call the secondary link merely “Details” if that obscures the choice.
- Without JS, primary anchors must still lead to useful content: render a bounded selected
  property summary and full-details link from the homepage query state. Do not return the
  visitor to an unchanged hero with no selected content, and do not silently redirect the
  primary action to the full property page.
- Preserve ordinary full-page navigation in unrelated contexts such as the dedicated
  listings page. Inspect component call sites; do not change shared defaults globally.
- If a selected home belongs to a city without a current homepage block, provide a generic
  bounded selected-city/property context on home, not an automatic full-page redirect or a
  city-specific special case. Do not expand the entire homepage catalogue to achieve this.

### Pins are shortcuts, not a new navigation system

Allow tap/click on visible property pins in the reserved discovery map area to invoke the
same selection action. List browsing must remain complete without map interaction.
Do not enable map scroll-wheel zoom, drag capture or global pointer interception.
The current background wrapper is `aria-hidden` and non-interactive: do not place focusable
controls inside it without fixing that semantic boundary. The HTML result list remains the
keyboard-accessible equivalent. Cluster expansion, if provided, goes through the same
camera owner and has a list-based alternative; no raw competing `map.easeTo` path.

## 6. POIs that explain themselves

### Public data shape

Extend the bounded nearby response to preserve separate fields: stable identity where the
source provides it, `name` (nullable), raw category, localized category label, coordinates,
numeric distance and formatted distance. Do not reverse-parse a human label to recover a name.

Use actual published records. Reuse `nearbyPois` and existing category localization rather
than inventing copy or a second taxonomy. An unnamed record should say “Café · name not
supplied”, not just “130 m”. No invented business names, opening hours, ratings, walking
times, safety, lifestyle or investment claims.

### Visible relationship between list and map

- Retain a bounded nearest set (currently six); state the limit, e.g. “Up to 6 nearest
  published places”. This is not a complete local amenities directory.
- Give the displayed records consistent identifiers, such as 1–6, in the dossier and map.
  These numbers encode correspondence, not a subjective ranking.
- Each dossier row states name or honest fallback, category and distance. State
  “straight-line distance” once clearly, and retain attribution and source date.
- On exposed map ground, show text labels for the places that fit: name/category and a
  matching identifier, not only coloured dots or a legend requiring memorization.
- Resolve collisions against other labels, the selected marker, dossier, header and edges.
  Never cover the property pin. Do not force all six full labels into a dense cluster.
- Where labels cannot fit, keep compact corresponding identifiers and the complete named
  list. Selecting a nearby row reveals/emphasizes its label without moving the camera;
  make this available by tap and keyboard, not hover alone.
- Same-location duplicates must be deduplicated according to actual source identity or
  clear matching rules. Distinct businesses at the same coordinate remain distinct records;
  group their marker rather than falsifying location.
- Clear old POI labels, active row and connector immediately on property change, close,
  neighbourhood change or scroll-context release. No late response may resurrect them.
- If POIs fail, retain the property view and say “Nearby information unavailable”.
  If coordinates are missing, retain content and broader geography with no precise POI claim.

### Framing

Frame the selected property and the displayed nearby set within the **measured exposed
map rectangle**. Use meaningful bounds and bounded zoom, not a fixed zoom that clips POIs.
Keep the selected property visually primary. Validate coordinates and disclose/handle any
outlier that would destroy the local framing; do not silently drop it or claim it is on screen.
If all requested nearby records cannot fit usefully, show the represented subset/count and
keep the rest in the named list with a clear “outside this view” indication.

Reveal overlays after current camera settlement and layout readiness, not an unconditional
`setTimeout(700)`. Support data-before-map, map-before-data and zero-motion paths. A failed
map must never strand the textual property/nearby content in loading.

## 7. Phone and narrow tablet below 900px

- Use the same semantic states and actions, not a squeezed desktop rail.
- Neighbourhood: compact context header, a deliberately exposed location window (start
  around 220–280px tall, tuned to actual viewport), then compact result rows in normal flow.
  This is a useful view of the selected geography with a scope caption, not a blank spacer.
- Property: back action and compact summary, visible location window with the selected pin
  and corresponding POI identifiers, then named nearby list and details action.
- Reuse the existing map instance; expose the relevant part through layout/framing.
  Do not instantiate a second mobile map, fixed bottom sheet or nested scroll trap.
- Long names, Spanish copy and 360px width must not cause sideways overflow.
- Reserve tap targets of at least 44px. No connector is required on phone.
- Map-disabled paths use the existing still plus explicit location text and nearby list;
  never claim a static coast image depicts the selected property's exact position.
- Verify selection/return does not bounce the visitor through the page hero or unexpectedly
  close the inspector because layout movement was mistaken for leaving the city block.

## 8. State, URL, accessibility and implementation boundaries

Keep `lib/map-background.ts` as the one camera owner, MapLibre/Protomaps/OSM, one map
instance, and the existing still-first engagement/fallback behaviour. No new dependency,
provider, token, tenant key, special-city branch or platform integration. This is identical
front-end behaviour for every tenant; only existing content/identity/isolation varies.

Extend the existing discovery controller rather than build a parallel state machine:

- Semantic selection: city, exact neighbourhood, property or null.
- Presentation: derived from selection; do not add `mode=explore` or similar URL state.
- Per-scope cache: loaded rows/page cursor, total/mapped counts, source revision if available,
  originating row/focus and local scroll offset. Never reuse a different scope's rows.
- Detail/POI generation identity, pending vs fulfilled cache state, and teardown.
- POI focus is local presentation; it need not add a browser-history entry.

User selection, content, URL, selected marker and camera must agree. Clicks, Back/Forward
and shared selection URLs use the same resolver. Preserve locale/units. Unknown/deleted
slugs get an honest recoverable state; invalid neighbourhoods are not guessed.

Use labelled regions, `aria-expanded`/`aria-controls`, normal tab order, visible focus and
restrained announcements. On opening, move focus predictably to the property heading or
back action without trapping it. On return restore the originating primary anchor; if it
is not loaded, restore it from the scoped cache before focusing. Escape works within the
property interaction context. Do not globally hijack typing.

Audit these existing files before editing:

- `pages/Home.astro`, `components/PropertyCard.astro`: initial cards, activation/fallback URLs,
  active rail and bounded selected-state SSR.
- `lib/discovery.ts`, `lib/discovery-state.ts`: primary action, replace/return, scope caching,
  URL/history, focus, overlays and stale-response rejection.
- `lib/discovery-data.ts`, `lib/explorer.ts`, `lib/copy.ts`, `src/pages/api/atlas.json.ts`:
  full-scope mapped counts, separated nearby fields, labels, translations and paging.
- `components/LivingBackground.astro`, `lib/map-background.ts`, `lib/map-client.ts`,
  `lib/poi-overlay.ts`: interaction boundary, measured framing, shared pin selection and
  collision-aware labels. Reuse working overlay logic rather than duplicate it blindly.
- `design.css`: remove obsolete active three-column layout rules; keep default city cards
  and other page types intact.

Do not embed the entire catalogue or every description in homepage HTML. SSR fallback must
be bounded to the selected context. Keep public responses allowlisted, validated, cached
and isolated through the existing tenant content reads; no CMS credentials in the browser.

## 9. Execution order

1. Audit the working tree and actual DOM/data. Capture the current neighbourhood and
   property at 1440×900, 1024×768 and 390×844.
2. Implement semantic primary anchors and bounded selected-state SSR with map disabled.
   Prove image/name/row activation, the explicit navigation exception and no-JS behaviour.
3. Implement compact neighbourhood rail and replacement property dossier. Prove return to
   a late, paginated row without losing filter, rows, focus or scroll position.
4. Measure the exposed ground and feed framing through the existing camera owner.
   Connect visible pins to the same selection path without enabling gesture capture.
5. Add separated POI fields, numbered map/list correspondence, readable collision-managed
   labels, accessible row selection and reliable settlement/cleanup.
6. Tune phone location windows, EN/ES copy and fallback presentation. Critique actual
   screenshots; correct occlusion rather than increase transparency.
7. Run and extend the focused suites and full harness, compare bytes, and provide evidence.
   Do not edit/build while Vite-backed browser acceptance is running.

## 10. Acceptance: prove the UX, not just DOM existence

Extend `scripts/test-atlas-discovery-state.mjs`, `scripts/verify-atlas-discovery.mjs` and
`scripts/verify-atlas-background.mjs`; retain `scripts/verify-atlas.mjs`.

### Interaction and state

- Independently activate image, name, main row surface and a real visible pin: each opens
  the correct in-page view without changing pathname or causing a document navigation.
- “Full property details ↗” alone opens the canonical listing page.
- Modified clicks on primary anchors point to selected homepage state; modified clicks on
  the explicit details link retain ordinary navigation semantics.
- Select neighbourhood → load at least three pages → open a late row → next/previous →
  back: correct inventory/order, loaded pages, originating row, scroll position and focus.
- Test reload, deep links, Back/Forward, city-only/property-only selection, an unfeatured
  city, missing coordinates, invalid state, fetch failures and rapid A → B → C.
- Closing/changing scope/scrolling away during load or travel leaves no stale connector,
  POI label, delayed focus move or camera snap-back.

### Spatial and visual

- EN/ES at 1440×900, 1280×800, 1024×768, 900px wide, 390×844 and 360px wide.
- Measure rail and exposed-map rectangles; prove the width percentages in section 3.
  Selected pin and represented POIs must project inside the exposed area, not just inside
  the full hidden map canvas.
- Neighbourhood shows compact rows with reachable full inventory, no inspector or property
  POIs. Property shows one dossier, not a dossier stacked over the inventory grid.
- Property summary and nearby heading/start are visible together at the specified desktops.
- At least one usable map text label where space permits; every represented POI matches a
  named/category row and identifier. An unnamed record never appears as only a distance.
- Check label/marker/foreground collisions, long names, overlapping businesses, few/no POIs
  and map edges. Exercise selecting a POI row with mouse, touch and keyboard.
- Verify desktop connector endpoint accuracy, hide on occlusion, no connector on phone,
  no horizontal overflow, readable contrast and no gesture/scroll trapping.

### Reliability and evidence

- Keyboard flow, focus return, no JS, reduced motion, Save-Data, WebGL/map failure.
- One map/camera owner, no continuous idle RAF/repaint, complete route teardown.
- Build and `git diff --check`; pure state tests; focused suites; full 52-run regression.
  Extend expectations for the intended new UX; do not remove existing regression assertions.
- Compare initial HTML/JS/CSS/image/map bytes against the currently deployed front. Explain
  any growth, especially bounded selected-state SSR. No eager full-catalogue/detail load.
- Provide neighbourhood and property screenshots side by side for desktop and phone, plus
  a short recording of neighbourhood → late listing → POI selection → back.
- State exact commands/results, remaining data gaps and commit/push/deploy status.
  Visual review is mandatory: passing selector assertions is not proof the map is visible.

## Definition of done

A buyer can scan homes while seeing their neighbourhood, select any home in place, understand
what the nearby markers represent, and return to exactly where they were. The full property
page is an explicit optional destination—not the accidental result of clicking the photograph.
