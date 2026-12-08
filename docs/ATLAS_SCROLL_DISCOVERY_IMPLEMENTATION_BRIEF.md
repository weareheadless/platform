# Atlas: scroll through homes, travel through their surroundings

## Status

Implemented on `design/atlas` and verified locally and live. A city block is a stage: the scope
overview and the filtered homes scroll in a feed, the map keeps a measured rectangle, and the
home at the reading line is selected and framed at the neighbourhood's scale: the camera pans to
it, the zoom stays the scope's, the homes around it state their price, and the selected home's
places are emphasised.

Evidence: `scripts/test-atlas-discovery-view.mjs` (scale, hierarchy, clamps, reading line,
boundary margins), `scripts/verify-atlas-discovery.mjs` (EN/ES at 1440 and 390: stage geometry,
scroll sequence, constant neighbourhood zoom with the pin inside the exposed ground, map
labels, a real
pointer click on a rendered pin, filter, history, missing coordinates, reduced motion, no-JS),
`scripts/verify-atlas-background.mjs` and the full `scripts/verify-atlas.mjs` harness.

The shared map and plate sets are now served by the site's own Worker (`compose/atlas.mjs`,
shipped in engine `2ec18d13a7ed`, bound to `ATLAS_MAP`/`ATLAS_PLATES` by the release template in
`packages/sites/src/provision.ts`). They used to be a route in the platform's dispatcher, which
is why a dispatcher deploy from `main` silently dropped them for every site: the front door is
platform code and the atlas route was never in `main`. A design's assets belong to the design,
so the route now ships with a site update and no dispatcher deploy can add or drop it. Buckets
are unchanged (`726a87e1a5ab` map, `f0a06e909cee` plates); live requests return 200 and PMTiles
range requests return 206 with the dispatcher still on a version that has no atlas route.

Deliberate deviations from this brief, all in the direction of a simpler, honest stage:

- A phone uses a split stage: a 42svh map band above a feed that scrolls in its own container,
  so the map stays visible. A single document scroll with a sticky band would scroll content
  under an opaque window and hide the section being read.
- On that phone layout the feed's ivory is a plain grid item (`.ca-stage::before`) behind the
  feed, and the feed itself is transparent. A scroller there is its own compositing layer and
  Chromium paints that layer's background past the scroller's top edge, over the map band, so
  a background on the scroller made the live map read as a blank cream card on a phone.
- Headless Chromium's full-viewport screenshots of the emulated phone can omit the WebGL canvas
  (a partial-height clip of the same frame shows it). Verify the phone band with a clipped
  screenshot before calling it blank.
- There is no separate compact result index. The filtered sequence, previous/next, the overview
  and the whole scoped inventory of pins are the direct access; a pin click loads the bounded
  pages until its section exists and places it.
- Long sequences are not virtualised; pages load eight at a time and a deep link walks them.
  Detail records are fetched only for the active home and the next one.
- A home is not framed close. The user asked for the neighbourhood's zoom to stay while the
  feed moves: reading a home pans the camera at the scope's scale, the nearest priced homes
  (within 2 km, six at most) state their price, the selected home's places are drawn larger, and
  one 900 ms coral ripple places the new subject. Reduced motion gets the static pin and no ripple.
- A price label that would be cut by the map's edge is not drawn (the home keeps its dot).
  MapLibre has no clamping, so the label is measured against the visible ground on every
  move and hidden through feature state; a clipped number reads as a broken one.
- That ground is the same 2.6 km on every device. The neighbourhood does not shrink with the
  screen: a phone's band shows the same area smaller, which is what keeps the priced homes
  around the selection in view there. A 1.5 km phone ground put Tulum's nearest priced
  neighbour (about 1.2 km away) outside the band, so the price labels never appeared.
- Nearby places are re-sent when the map goes live. A deep link fetches the property while the
  map is still a still, so its places arrived before anything was listening and the map showed
  the home without its POIs.
- The connector is gone: the selected pin is large, coral, named, and aligned with the section
  that describes it.

## 0. Assignment, authority and definition of done

Implement the journey described here in the existing Costa Atlas front. This is a
coding-AI handoff, not a claim that the work has been implemented.

The user wants a complete filtered browsing journey where scrolling selects homes
one after another and the map follows at a useful, attractive close-up scale.
City geography must not be hidden by cards; neighbourhoods must show their homes
up close; a selected home must show legible nearby places.

This brief supersedes the index-replaced-by-dossier interaction in
`ATLAS_DISCOVERY_UX_REVISION_PLAN.md` and the passive-scroll-does-not-write-URL rule
in earlier discovery plans. Keep their data honesty, single-map architecture,
bounded reads, accessibility, bilingual content and fallback requirements.

Read repository `AGENTS.md`; inspect git status before editing. Preserve unrelated
work. This handoff authorizes implementation and local validation, not deployment,
publishing, opening a PR, committing or pushing. Report the result for review first.
Do not add tenant-specific behavior, configuration keys, flags, credentials or
integration steps. This is one front-end behavior, identical for every tenant
using this design; tenant variation remains identity, isolation or issued mapping.

Done means working code, automated evidence, and inspected desktop/phone
screenshots of the real rendered journey. A plan, green build, or a pin inside a
rectangle is not sufficient.

## 1. Diagnosis to preserve during implementation

The live audit found:

- City: large comparison cards cover the useful geography.
- Aldea Zama selection: actual camera zoom about 13.06; still a broad town view.
- Akua selection: actual zoom about 14.77; nearby labels occupy a small cluster
  inside a large, washed-out map.
- Neighbourhood fitting includes all mapped records; a distant record can dominate.
- Property fitting includes every nearby POI with generous bounds padding. Existing
  `zoom` values are fit ceilings, not guaranteed close-up scales.
- The global cream veil suppresses the streets, buildings, home and POIs.
- Existing tests check geometry and events, not whether the view communicates place.
- The current pin test dispatches `atlas:select-property`; that proves the event
  consumer, not a real pointer being able to reach a rendered marker.

Do not fix this by changing three zoom constants, shrinking type, hiding outliers,
adding a second map, or adding explore/resume modes.

## 2. Product journey

### 2.1 Arrival and scope overview

Keep the editorial introduction and destination choices. Choosing a city takes the
reader to its discovery stage. Its overview introduces geography and provides the
neighbourhood filter and a compact direct-results index.

The overview is a real section at the head of the sequence, not a flash before
automatic selection of the first home. Selecting a neighbourhood updates that
overview and the complete ordered sequence. It does not immediately jump to a home.

At city scope show the city structure, coastline where relevant, mapped homes and
honest clusters. At neighbourhood scope show local streets and the matching homes.
State total and mapped counts separately. Do not draw invented neighbourhood borders.
Use existing exact catalogue values; do not silently merge similar names.

### 2.2 Scroll into the homes

Below the overview, render a sequence of actual home sections in the filtered,
stable newest-first order. As a section becomes the main one being read:

1. It becomes selected, updating its marker, position and shareable URL.
2. Its essential facts and nearby-place content are available in that section.
3. The one camera owner makes one move to its immediate surroundings.
4. Labels resolve after camera settlement, without delaying reading or navigation.

The next section takes over when scrolling forward; the previous section takes
over when reversing. Details expand inside the current section. Do not replace
the entire feed with a separate inspector.

A marker or direct-index entry jumps to that home's section. Previous/next does
the same. Only the explicitly labelled full-details link opens `/listings/<slug>`.
Photos and titles must not unexpectedly leave the sequence.

### 2.3 Return, change filters, leave

Provide clear parent actions: city, selected neighbourhood, and current home.
"Show neighbourhood" returns to that scope's overview; "Show all city homes"
clears the neighbourhood and shows the city overview.

Preserve loaded sequence state and reading position per scope during the current
visit. Returning explicitly to a previously visited scope can restore it via a
separately labelled return action; choosing a new filter always starts at its
overview, never at a hidden remembered home.

Scrolling out of the entire city stage releases its camera ownership so the
normal page context takes over. Re-entry resolves what is actually being read.
Do not invent an exit-confirmation, lock, resume control or mandatory journey.

## 3. Layout contract

### Desktop, >=900 CSS px

- One normal document scroll; no independent scroll trap in a narrow results panel.
- A stable content column and a sticky map area beside it. Reuse the existing
  single map instance if it remains a background implementation detail.
- Reserve at least 60% of stage width for unobstructed map at >=1280px and 55%
  at 900–1279px, including at city overview. Content never covers this rectangle.
- The map remains visible while the full home sequence scrolls.
- Home sections have a substantial, consistent collapsed reading footprint:
  starting target 65–85% of available viewport height, not giant artificial spacers.
- Show photo, title, canonical price/state, essential facts, nearby preview,
  expansion action and explicit full-page link. Long detail content is expandable.
- Keep a compact scope/position strip visible without covering the selected home
  or its immediate POIs. Allow direct access to the result index.

### Phone and narrow tablet, <900 CSS px

- Sticky map beneath the site header; starting target 40–45svh, capped so at least
  280px of readable content remains on common 390x844 and 360x740 viewports.
- Home sections scroll below it in the document, not under an opaque overlay.
- On short landscape screens, reduce map height further or use an intentional
  inline layout; no unreadable sliver of content.
- The compact filter and position UI must fit without blocking map labels.
- Opening details is explicit. Never auto-scroll the title/photo offscreen merely
  to measure or frame the map. No forced scroll on passive section selection.
- Pinch/page zoom remains available; no gesture-only controls or swipe-only cards.

Use the existing warm editorial identity. Remove the wash from the protected map
rectangle; keep readability treatments localized behind text. Do not add a long
connector across the screen. The selected marker and aligned section communicate
the relationship without it.

## 4. Deterministic selection state

Extract the selection decision into testable pure logic. Separate at least:
scope, ordered identities, active section, selection origin, expanded details,
loading state and navigation-in-progress. Selection origin distinguishes passive
scroll, explicit jump, history restore and filter change.

Use one observation/selection owner, not competing scroll listeners in discovery,
map-background and component code.

Suggested initial rules, to implement and verify:

- Read line at 42% of the visible content region. On phones calculate the content
  region below the sticky map and header, not from the whole viewport.
- Select the section containing that line. In a gap choose the nearest section,
  with deterministic order-based tie breaking.
- Boundary hysteresis: a new section must advance at least 40px beyond the old
  boundary and remain the candidate for 120ms. Explicit actions bypass dwell.
- The overview participates as a section, so initial scope selection remains an
  overview until the reader scrolls into the first home.
- Tall expanded sections retain selection throughout their readable extent.
- At the last section, remain there; never wrap.
- Sample layout once per animation frame as needed; do not scan every record on
  every scroll event. Use IntersectionObserver to maintain nearby candidates.
- Passive selection never moves keyboard focus or scroll position.
- Explicit programmatic scrolling has a target token. Do not select or fly through
  intervening sections. Release on arrival; user wheel/touch/key interruption
  cancels the token and resolves the actual visible section.
- Scope generation tokens invalidate pending timers, fetches, observers and
  animation settlement callbacks. A late old response cannot change the new scope.

Do not let the current explicit-discovery hold prevent passive selection of the
next home. Retain one camera owner in `lib/map-background.ts`; the section resolver
requests state changes rather than calling MapLibre from each home section.

## 5. Camera and cartography

### Scope overview

Frame the mapped inventory within the protected map rectangle. Neighbourhood
overview must visibly differ from city overview: local roads and individual
home positions must be readable on a geographically compact fixture.

For dispersed inventory, an overview may legitimately be wide. Do not falsify
geography to force a close-up. If offering a closer main-group view, use a
documented, deterministic geographic grouping and disclose offscreen counts with
an accessible "Show all locations" action. All records remain in the sequence.

No invented polygon, centroid described as a boundary, or hidden outlier.

### Home close-up

Anchor on the home's supplied coordinates, not the centroid of its nearby POIs.
Start with a local ground span around 500–900m across the usable map width on
desktop and 300–650m on phone. Tune against real screenshots and different areas;
these are screen-ground targets, not a universal fixed zoom.

- Measure on-screen geographic distances using projection/unprojection and a
  geodesic distance helper. At pitch, measure around the subject, not the horizon.
- Default pitch about 35–45 degrees; enough depth without turning local ground
  into an unreadable sliver. Keep bearing stable within a scope; do not swivel
  left and right on every home.
- The home should be near the centre of the usable map, with label-safe margins.
- The six nearest places must never force the default camera backwards.
- Keep other matching homes as quieter markers; the active home is unmistakable.
- Supply an honest scale indicator. Buildings are source-provided context, not
  a fabricated representation of the listing or its exact footprint.

### Nearby places

Reuse published names, categories, locations, distances, attribution and dates.
Use a category icon plus legible name; numbers can link list and map, but are not
the only explanation.

Local places that fit may label immediately, subject to collision management.
Keep every available nearby row readable in the section even when its map label
cannot fit. Indicate a farther/offscreen place; do not shrink the entire map to fit it.
Selecting a visible POI emphasizes it without moving the camera. Selecting an
offscreen POI may make one minimum reframe that includes both home and that POI;
"Back to home" restores the exact home close-up without changing the feed selection.
No automatic POI tour.

Reuse glyph-safe label handling without corrupting exact DOM names. Check label
contrast at actual display size; no cream overlay above markers and labels.

### Motion and rapid scroll

One interruptible ease per committed selection, initially 500–800ms. Never scrub
camera coordinates against scroll position; never queue a tour of skipped homes.
While the reader rapidly skips sections, coalesce camera requests until the
candidate settles for the selection dwell; if input continues, defer travel until
roughly 150ms of scroll quiet. Content selection remains responsive meanwhile.
No stale overlays during travel: clear old POI emphasis immediately; reveal only
the current home's overlays after a matching settlement event or bounded fallback.

For a long geographic jump, use a short restrained transition or direct reframe,
not a multi-second flight. Same-target selections must not restart the camera.

## 6. Complete filtered sequence and bounded data

Reuse `GET /api/atlas.json` and `lib/discovery-data.ts`. Do not embed the whole
catalogue's details/gallery/POIs in homepage HTML.

- Exact city + neighbourhood scope and stable sort across all reads, with slug as
  final tie-breaker. Verify the existing sort and extend it if ties are ambiguous.
- All filtered records are reachable, including unmapped and beyond page one.
- Load inventory pages incrementally; retain bounded page size (currently 8,
  maximum 24). Prefetch the next inventory page near the loaded end.
- An explicit "Load next homes" remains available on failure and as a fallback.
  Never strand the user at a silent first-page cap.
- At most current and adjacent home details are prefetched; deduplicate requests.
  Do not download galleries for all homes or hundreds of detail records at once.
- For long sequences use a bounded detailed-section window with measured placeholders
  or an equivalent strategy preserving document geometry and accessible traversal.
  Do not remove the focused element or lose expansion/position on recycling.
- A compact index must reach a late or unloaded record without sequentially fetching
  every full detail page. Add a bounded summary-index/locate API operation if needed;
  paginate summaries and return position for exact slug+scope. No unbounded endpoint.
- An explicit late-record jump mounts its neighbouring sections at the correct
  ordered position and retains access to earlier and later records.
- Separate inventory availability from detail availability. Detail fetch failure
  leaves the summary and retry/full-page link usable; no wrong home's stale details.
- Validate finite integer offset/limit, coordinate ranges, unknown slugs and exact
  scope membership. Do not silently fall back to whole-city ordering on bad input.

Resolve contradictory deep links deliberately. A valid property owns its city;
if it is outside the requested neighbourhood, clear the incompatible filter with
an explanation rather than showing it as a member. A removed property leaves a
usable valid scope and an unavailable notice. Preserve unknown data as unknown.

For missing coordinates: select and show the home normally; clear previous home
and POIs, display "Map location not supplied", and show the scope overview with a
visible explanation. Never leave the previous home's close-up looking like this home.

## 7. URL, history and restoration

Retain localized `/?city=…&neighbourhood=…&property=…` links.

- Explicit filter, direct-index, marker and previous/next selections push history.
- Settled passive scroll selection replaces the current entry, never pushes one
  per home. Throttle writes to committed identity changes, not animation frames.
- Store scope/section/reading-offset restoration metadata in history state.
  Passive replacements must not overwrite the saved scroll target of older entries.
- Browser Back/Forward restores the URL's scope and section, mounts required data,
  positions once, and frames once. Do not generate another history entry.
- Parent overview actions clear `property` and push an explicit overview state.
- A reload/shared home URL resolves a late record, not only the first eight.
- Passive departure from a city stage releases the map without adding history;
  preserve its last shareable selection until another scope is explicitly selected.
- Preserve locale, unit choice and supported unrelated parameters.

Keep Ctrl/Cmd-click and open-in-new-tab semantics. Use anchors for selection URLs
with progressive enhancement; only prevent navigation on an ordinary primary click.

## 8. Accessibility, fallback and performance

- Native scrolling, visible focus, semantic headings/sections, buttons for local
  expansion, links for navigation, and a skip-to-results link.
- All pointer interactions have a keyboard/list equivalent. No scroll-dependent
  requirement for reaching full details.
- Announce explicit filter/result changes politely. Do not announce every
  passive scroll tick or steal focus.
- Expansion state and position survive selection changes and return navigation.
- Reduced motion: preserve the existing still-map policy, readable filtered feed,
  explicit navigation and nearby text. No flight, forced scroll or connector.
- Save-Data: keep the still, avoid speculative detail/image downloads.
- No JS: server-render the valid selected scope's first bounded page and the
  selected home when supplied, even if later in the order. Provide ordinary
  pagination links for all results and explicit full-page links.
- Reserve image dimensions and placeholder heights. Appending/expanding content
  must not unexpectedly shift the current reading anchor.
- Map failure or WebGL unavailable must not block the content.
- One map instance, one camera owner; no new provider, dependency or billing.
- Dispose observers/listeners/timers on teardown and scope replacement.

## 9. File map and integration seams

Inspect before changing; these are integration points, not instructions to duplicate code:

- `front/src/designs/atlas/pages/Home.astro`: stage, overview, progressive-enhancement
  content and feed markup.
- `components/PropertyCard.astro`: preserve explicit full-page-link semantics;
  either adapt or introduce a clearly named home section component.
- `lib/discovery.ts`: sequence, load window, explicit navigation, POI selection.
- `lib/discovery-state.ts`: pure state, scope validation, URL/history semantics.
- `lib/discovery-data.ts`: stable scoped order, summaries, locate, position and POIs.
- `front/src/pages/api/atlas.json.ts`: bounded validated data operations.
- `lib/map-background.ts`: sole camera owner and ownership handover.
- `lib/map-client.ts`: real marker hit-testing, camera requests and layers.
- `design.css`: stage geometry, sticky map, typography, localized veil and phone.
- `lib/copy.ts`: all new strings EN/ES.
- `scripts/test-atlas-discovery-state.mjs`: extend pure tests; create a separate
  pure selector/framing test module if that keeps the contracts understandable.
- `scripts/verify-atlas-discovery.mjs`: replace superseded dossier assertions with
  the new journey contract, retaining relevant data/fallback checks.
- `scripts/verify-atlas-background.mjs` and `scripts/verify-atlas.mjs`: regression
  coverage for ownership, unrelated routes and the full site.

Do not build/edit while running browser acceptance against a Vite-backed server.
Use isolated fixtures or a stable built preview for deterministic tests.

## 10. Implementation order and exit gates

1. **Baseline and design composition.** Capture current city, neighbourhood and
   home at desktop/phone. Establish the protected stage rectangle and actual
   close-up targets. Gate: city map visible without selecting anything.
2. **Pure state and bounded sequence.** Implement ordering, membership, locate,
   selector, history metadata and paging. Gate: pure tests including late records.
3. **Scroll selection and navigation.** Connect real sections to one camera owner;
   explicit jumps suppress intermediate selection. Gate: forward/reverse/rapid
   scrolling passes before visual polish.
4. **Spatial composition.** Home-centred scale, POIs, scope framing, real pointer
   access and mobile map. Gate: measured ground span and inspected screenshots.
5. **Resilience and fallbacks.** Failures, missing data, long catalogue, history,
   reduced motion, Save-Data and no JS. Gate: full adversarial matrix passes.
6. **Regression and handoff.** Run focused and full suites, build and diff checks;
   update README and this brief's status with evidence. Do not declare delivered
   if a required gate is skipped or awaiting review.

## 11. Required checks and validations

Use deterministic synthetic data in addition to the real catalogue. Required
fixtures: 0/1/2/25/200 results, equal sort keys, duplicate coordinates, two distant
groups, one outlier, missing location, missing photo, no POIs, one near POI and one
5km away, very long names/non-Latin names, and a late deep-linked home.

### Pure tests

- Exact filters; stable tie ordering; every page concatenates without omissions
  or duplicates; position/locate agree with that order.
- Empty/invalid scope and incompatible city/neighbourhood/property resolution.
- NaN, Infinity, decimals, negative and excessive paging inputs.
- Selection around boundaries in both directions; 1px jitter cannot oscillate.
- Dwell, rapid candidate changes, tall section and overview retention.
- Explicit-jump interruption and cancellation; old generation cannot commit.
- History reducer distinguishes passive replace from explicit push.
- Local framing is anchored on the home and unaffected by adding a far POI.

### Browser interaction tests

Run EN and ES at 1440x900, 1024x768, 390x844 and 360x740; also test a short
landscape viewport and 200% browser zoom.

- City: protected map rectangle meets width contract; no card intersects it.
- Filter: overview remains until scrolling; exact matching sequence and map source.
- Slow forward scroll: at least five homes select once each; map/section/position/
  URL agree after settlement. Reverse restores them in reverse order.
- Jitter: small scrolls around a boundary cause no repeated A/B flights.
- Rapid scroll: skip five sections; final home wins, no queued intermediate flights,
  no old labels flashing after the final settlement.
- Explicit jump to a late home: correct section and neighbours; no intermediate
  camera tour; earlier/later results remain reachable.
- Marker test: use `page.mouse.click`/touch at the marker's projected screen point.
  Verify real hit target and resulting section. Do not dispatch an internal event
  as a substitute. Test after scrolling and after detail expansion.
- Keyboard: filter, index, expand, previous/next and full page work; no focus loss
  on paging/recycling; passive selection leaves focus unchanged.
- Detail expansion: current home stays selected; collapse restores sane geometry.
- Parent overview: exact scope restored; Back/Forward and reload restore correct
  state including late homes. Passive browsing does not add dozens of entries.
- Far POI: default close-up does not zoom out; selecting it is explicit; return
  restores home. Visible POI selection does not move the camera.
- Missing location: no previous home marker/POIs or implied precise location.
- Scope switched during a slow fetch: no old response or observer can win.
- Page/detail request fails: retry works, current content remains usable.
- Complete 200-home traversal/direct jump: no cap, no repeated records, bounded
  detail requests and retained mounted geometry.
- Mobile: map remains visible, readable home content remains below, no forced
  passive scrolling, no horizontal overflow, controls clear safe areas.
- Leaving/re-entering stage: camera ownership transfers cleanly; other city
  sections/routes remain functional.
- Reduced motion, Save-Data, no JS, delayed map-ready, map load failure: meaningful
  content, exact filters and ordinary navigation remain available.

### Spatial and visual assertions — mandatory, not optional polish

For the compact neighbourhood and local-home fixtures, capture:

- actual camera center/zoom/pitch/bearing;
- canvas and protected rectangle;
- projected selected marker and POIs;
- measured local ground span through the home;
- rendered label count, dimensions/positions or equivalent collision evidence;
- which DOM element receives a real pointer at the marker.

Require the selected home inside the central 60% of the usable map rectangle,
not just barely inside an edge. Home close-up must meet the ground-span targets
in section 5; distant POIs must not change it. Verify street context and at least
three readable POI labels on a desktop fixture that supplies three well-spaced
local places; on phone use a fixture with two non-colliding local places.
Do not demand fabricated labels where the real data is empty or positions coincide.

Inspect screenshots of city, compact neighbourhood, home, expanded home and mobile
for map clarity, selected-home prominence, readable streets, label collisions,
content density and hierarchy. Include an outlier scope and missing-location view.
A screenshot showing an empty expanse with a tiny home/POI cluster is a failure
even if every geometric assertion passes.

### Performance and regression

- Build succeeds; `git diff --check` clean.
- Pure tests and focused discovery/background suites pass.
- Run the complete existing `scripts/verify-atlas.mjs` harness. Explain any changed
  expectation as a product-contract change; do not delete failing coverage to pass.
- No new console errors, style errors, glyph 404s, accidental API 4xx or invalid
  padding. Expected error fixtures must assert their specific responses.
- No duplicate map initialization or unbounded request/DOM growth after repeated
  filter switches. Record request counts and mounted detailed-section count.
- No whole-catalogue details in initial HTML; no 200-detail prefetch burst.
- Reserve layout so images/page append do not move the current reading anchor
  more than 8px in deterministic tests (intentional detail expansion excluded).
- Record CLS for initial load and unexpected shifts during passive traversal;
  target <=0.05, excluding only genuinely user-requested expansion.
- Compare map/render behavior and transferred assets with baseline. Shared-machine
  timing is diagnostic, not evidence of a production performance score.

## 12. Required coding-AI handoff

Return:

1. What the user can now do, and any deliberate deviations from this brief.
2. Changed files and architecture ownership.
3. Exact commands run, exit results, matrix coverage and skipped checks.
4. Screenshot paths for the required visual states.
5. Measured home ground spans, protected-map ratios and real pointer-hit evidence.
6. Pagination completeness, late-jump and request/DOM-bound evidence.
7. Remaining issues and working-tree state; state explicitly that nothing was
   deployed, committed or pushed unless separately authorized.

Do not summarize mechanical success as UX approval. The final review must judge
whether scrolling now feels like moving between homes and understanding their
surroundings, rather than watching a distant background change.
