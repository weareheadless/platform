# Atlas immersive neighbourhood experience — coding-agent implementation and validation plan

## Current design brief — living atlas, resource-first

This is the latest direction and supersedes conflicting composition, opening-camera,
loading-order and phase recommendations below. **Documentation and draft only:** no
implementation, delegation, publishing, integration provisioning or spending is authorized.
The earlier drift audit remains relevant; its compact-rail proposal is not a fixed layout.

The user's ideal:

> entry screen is the map from far away ... leave time for the maps to load in the
> background ... select a city ... zoom from space down to the neighborhood with the 3d
> elements giving this satellite zoom in effect.
>
> full width map with no data to the most detailed intel ... hierarchy tree of information
>
> being smart about resources is key ... effects ... allow some delay before downloading maps

**Thesis: not a workspace containing a map, but a map that progressively becomes an
information-rich experience.** Begin with geography and almost no information chrome.
Reveal city, neighbourhood, home, places and contextual news through deliberate depth,
camera continuity and progressive disclosure. Do not begin with the existing two walls
of catalogue and record. Preserve their useful capabilities, not their permanent presence.

### A. Proposed visual journey

1. **Arrival / region:** viewport-filling, far-away view of the covered coast, city names,
   one concise invitation and accessible city selection. Small brand/navigation controls;
   no automatically selected home, listing columns, prices or news panel. “From space”
   describes perceived distance and descent, not a requirement for a globe, satellite
   photography, terrain or a second rendering engine. Existing data is regional: do not
   fly across unsupported world geography or invent global coverage.
2. **City approach:** selection responds immediately. Coastline approaches, settlement
   and streets resolve, pitch increases gradually, neighbourhood names become available.
   Treat this as the signature continuous descent, not an unrelated fade to a dashboard.
   Default arrival is a useful city/neighbourhood overview; do not choose an arbitrary
   neighbourhood or home. An explicit neighbourhood choice can continue the approach.
3. **Neighbourhood exploration:** streets and building volumes are legible at rest.
   Reveal actual listings and a ranked, collision-aware subset of POIs. A compact scope
   summary and category controls appear only now. Give one subject visual prominence;
   quieter anchors offer further discovery. Moving the map exposes relevant existing
   information, never fabricated activity or guaranteed results in empty areas.
4. **Home / place preview:** a small anchored preview provides photo, price and key facts,
   or place name/category. The selected ground anchor stays visible. Detail can expand
   into a larger editorial reading surface without replacing or recreating the map.
   Collapse restores the previous framing and reading position.
5. **Deeper intelligence:** extended listing facts, comparison, local places and relevant
   news are discoverable on demand. “What's happening here” uses the available feed only
   after its adapter, freshness, geographic relevance and attribution are verified.
   Pin only genuinely geolocated stories; area-level news belongs in the area reading
   layer. Missing/unavailable feed gets an honest empty/error state, never sample news.
   No new feed integration or acquisition is part of this prototype.
6. **Return:** a small region → city → neighbourhood location trail provides explicit
   outward navigation. Returning removes irrelevant detail rather than accumulating
   permanent panels. Preserve selection where appropriate, manual-camera state, history,
   filters, comparison and existing deep links.

Information increases with depth, but equal-weight clutter must not. Reuse the current
warm atlas palette and typography; the signature is the spatial descent, not glass cards.
Ground the 2.5D model in existing licensed footprints/ground, with estimated heights
disclosed. No imagery tracing, new imagery pipeline, decorative particles or idle orbit.

**Phone:** arrival and map exploration can fill the available viewport. Selected content
opens in one explicit, closeable sheet with clear collapsed/expanded states. Reading
inside it never also drives the camera. Preserve stable layout, accessible list access
and scroll position; no two competing scroll regions or undiscoverable handle-only action.
“Full screen” means a viewport-filling composition, not a requirement to use Fullscreen API.

### B. Camera and scroll choreography

- Camera is part of the information hierarchy. City selection descends; neighbourhood
  selection approaches; nearby-home selection makes only a small, purposeful move.
  Depth must remain convincing after motion stops.
- **Scroll is the camera (implemented).** Inside a neighbourhood, scroll progress along the
  area's homes *is* the camera: one continuous path from the area frame through every home
  with a pin, in list order. There is no transition per selection to stop and restart, so
  there are no steps. See `docs/evidence/camera-journey/` for the filmstrip, the timings and
  the render counts, and `front/src/designs/atlas/lib/journey.ts` for the geometry.
  - Progress is a pure function → pose (centripetal Catmull-Rom centre; `1 + cos` zoom and
    pitch that breathe between homes), so the same progress always produces the same camera,
    and reversing the wheel reverses the travel exactly.
  - The reading surface, the list and the record follow the home the journey is *passing*; a
    scroll replaces the URL, a click pushes it.
  - A jump (a flicked scrollbar, a distant row, Next, Back) is **walked at a capped rate**
    (2.2 homes/s) instead of cut. Deep links and area changes open at their own stop.
  - Pins are DOM, anchored by `map.project()` and moved with `transform`/`opacity`: the rise
    from the ground costs the compositor, not a map render, and at most three ever exist.
  - Reading inside the record or the places card is not navigation: their wheel belongs to
    them. A manual map drag suspends the journey; the next scroll re-anchors into the path
    with a short decaying offset rather than snapping back onto it.
  - Reduced motion takes the position and skips the walk: no rise, one pin, instant framing.
  - This supersedes the earlier caution against driving the camera from the wheel: the wheel
    is the choreography, and it is a single bounded path rather than a free-running tour.
- Map/list clicks and accessible next/previous controls remain equivalent to scrolling to
  that home.
- Scrolling expanded listing/news content is reading, not navigation. Manual map movement
  suspends passive following until explicit selection/recenter. Pointer/touch interrupts
  the approach immediately; Back does not replay the opening.
- Tune a region-to-city approach initially around 900–1600 ms, only if frame and latency
  evidence supports it. This replaces the ordinary ≤900 ms scope-move limit **only for
  the optional opening descent**. Near-home moves retain the existing fast budget.
  No minimum intro duration, artificial hold, compulsory animation or completion gate.
  Reduced motion goes directly to the relevant view and never waits for an effect.

### C. Resource strategy — cheap geography first, expensive map on intent

**Default policy:** render the region as a lightweight, licensed static/vector overview;
defer the interactive map engine and detailed map sources until explicit city selection.
This gives the opening a useful purpose while avoiding downloads for visitors who leave.
Do not preload every city in the name of “background loading.”

The opening overview must be real geography. Inspect existing assets first. If none fit,
the local prototype may produce one small, provenance-documented regional overview from
existing licensed data, with a plain labelled fallback. This is the minimum entry artifact,
not authorization to regenerate the town-plate fleet. Use semantic links/buttons over it.
No extra JS animation library, globe, video intro, new font, weather request or 3D engine.

Staged ownership:

- **Before city intent:** server-rendered overview, accessible city choices and minimal
  controller. No map-engine import/worker, archive metadata/ranges, live tiles, detailed
  multi-city POIs or news fetch. Audit modulepreload, existing auto-boot and CSS/image
  preloads; a delayed constructor alone does not prove deferred downloads. Existing SSR
  catalogue must remain usable without JS, but remove avoidable duplicate serialization.
- **On city selection:** immediately show selected name/state and retain useful geography.
  Start one shared map-engine import and the selected scope's minimum required data in
  parallel. Repeated choices reuse the engine and coalesce destination work. Once created,
  retain one map across all cities; do not pay initialization again.
- **First useful live view:** load only the chosen city's visible ground/context sources.
  Delay expensive building, POI and news sources until the selected scale/reading layer
  needs them. Inspect the renderer before promising tile-level control: opacity zero or
  layer visibility is not proof of zero source traffic. Defer source registration/loaders
  where necessary, and demonstrate the actual waterfall.
- **Neighbourhood/detail:** request current viewport/area geometry and data, then fetch
  expanded-record images/news on demand. Use responsive images and bounded lazy loading.
  At most one evidenced next-scope prefetch after current content is useful and the
  browser is idle; none on Save-Data/reduced-data where detectable. Never crawl a fleet.

**Useful transition tricks, in priority order:**

1. A short transform of the already decoded overview gives immediate approach feedback
   while destination work starts. Keep it brief: do not magnify a regional raster into
   fake street detail or imply that the still is an interactive/live home camera.
2. Match overview/live coastline, orientation and framing at a supported handover view.
   Crossfade only after the current target's useful geography is actually painted; then
   continue the same perceived descent in the one live map. Validate alignment; if it
   cannot be matched, use a restrained explicit handover rather than a false seamless claim.
3. Reveal real labels and volume layers as their scale/data become useful. This both
   creates depth and stages work; it must not postpone already-ready interactions.
4. If genuinely late, settle on the truthful overview with a small “Preparing map” state,
   accessible city/content navigation and retry. Do not loop a zoom, add a fake progress
   bar, cover a blank canvas with fog, or force the reveal when a timer expires.

Prefer transforms/opacity on a single small surface over full-screen blur, shader noise
or elaborate masks. Check compositing memory on phones. Motion stops when settled or
backgrounded; no permanent requestAnimationFrame. A cheap transition can use real loading
time; it cannot reduce network latency or justify making ready content wait.

### D. Progressive discovery without runaway downloads

During a pan, move existing anchors with the map; do not query on every camera frame.
On settled movement, update the ranked visible subset from loaded data first. Fetch only
if coverage is genuinely missing, keyed by scope/coverage/data version, with deduplication,
bounded caches, cancellation and stale-response rejection. Small pans within loaded
coverage issue no extra application-data request; renderer tile traffic is reported
separately. News refresh is scope-based, not tied to every drag. Preserve selected/focused
items and map-label stability. Present subset counts and an accessible route to all results.

### E. Resource and design acceptance — mandatory in the first slice

Loading strategy is part of the prototype, not work postponed until art is approved.
Retain the existing lab profile and budgets below with these explicit clock definitions:

- Region-entry useful geography p75 ≤2 s from navigation; entry overview ≤180 KB mobile /
  ≤300 KB desktop. Entry does not download the map engine or any live-map source before
  city selection, even after 30 s idle. Report full entry HTML/CSS/JS/image bytes separately.
- Mark `atlas:city-intent`, `atlas:engine-start`, `atlas:overview-transition-start` and
  `atlas:handover` alongside existing useful/target/settled marks, per navigation revision.
  Feedback ≤100 ms from intent. Cold city-intent → useful interactive city p75 ≤3.5 s,
  p95 ≤5 s across at least 20 runs; warm intent → useful city p75 ≤1.5 s across 10.
  Include engine download/initialization, data, handover and any animation delay.
- The previous navigation → useful-map budget still applies to direct city/area/home
  links, which immediately start their needed map path and bypass the region intro.
  Report navigation → entry, intent → city and navigation → target separately; never
  compare an intent-relative result with a navigation-relative baseline as an improvement.
- Apply the ≤1.2 MB cold map/font/still/initial-data and ≤45 map-request budgets to both
  initial deep links and entry-through-first-city flows, counting the overview and engine
  once and not resetting transferred bytes at the click. Report engine separately.
- Compare immediate city choice, 30 s no-choice, deep link, warm return, rapid A→B→C,
  Save-Data, reduced motion, failed/10 s delayed sources and manual pan interruption.
  Prove no unused-city geometry, speculative news or full PMTiles archive download.
  Verify partial-content/range behavior in a production-equivalent serving environment.
- Show a recorded entry → descent → neighbourhood → preview → expanded detail → back
  journey on desktop/phone, plus settled states and pan-to-new-information. Passing
  tests or a beautiful loading animation cannot replace useful settled geography.

These are provisional product budgets to test, not measured promises. If engine/source
constraints defeat staging, report the measured trade-off before adding infrastructure
or silently loosening targets. No tenant-specific resource flag or rollout list.

Draft implementing prompt: [prompts/atlas-living-atlas-prototype.md](prompts/atlas-living-atlas-prototype.md).

## Revision checkpoint — immersion not delivered

**Current assignment: planning/handoff only.** The user explicitly stopped implementation:
“you're not supposed to do it, look at the plan, look at where we drifted, update the plan
so we can ask a coding AI.” Do not interpret this document update as a request to execute it.
A coding AI may implement only when separately asked. No deployment is authorized by this
revision.

The user's verdict on the delivered art pass:

> was that your immersive plan? I can barely see a difference

This verdict reopens the **visual gate**, not the already working journey. The requested
outcome is still the full-screen, content-first architectural-map experience, smooth and
fast. A palette adjustment is not that outcome.

### Where execution drifted

1. The vertical slice established city → area → home → place behavior. The user approved
   that interaction base with “Yes — make it immersive next.” That was approval to pursue
   immersion, **not proof that immersion was already delivered**.
2. Work then jumped to broad art completion: ground greens, canopy, road casings, wall
   grading and lighting. It left the dominant composition and the browsing experience
   substantially unchanged.
3. Passing 13 immersive and 9 workspace checks became the headline proof, although those
   checks prove functional contracts, not that the experience looks or feels immersive.
4. Art experiments were published to the test site before a convincing local visual
   comparison was accepted. The phase-1 visual gate should have blocked that sequence.
5. Town plates were announced as next. Matching stills are downstream of an accepted
   composition; regenerating them now would lock in a rejected visual result.

Do not respond by adding more information panels, more canopy, stronger exaggeration, or
another small opacity change and calling the plan complete.

### Actual starting point — inspect, do not rebuild

Recorded checkout: `/home/admin/hp-atlas-living`, branch `design/atlas-living`.
Recorded test release: engine `2ec18d13a7ed`, front `a8f68a7fc366`. These are reference
identifiers, not a substitute for reading current git status and live state.

- Journey and state: one map, city/area fragment swaps, area dossier, home record, POIs,
  category toggles, comparison, manual interrupt/recenter, EN/ES and phone sheet exist.
- Shared links boot into the named scope (`23ef260`): an area link opens its dossier;
  an explicit home link opens the home. Preserve this.
- The canvas **already spans the workspace behind the panels**. In `design-workspace.css`,
  `.cw__stage` spans all grid columns; the rail and record overlay it. Do not claim a new
  full-width canvas as the missing deliverable.
- Current side surfaces have alpha 0.88 (dark rail) and 0.93 (paper record), plus edge
  gradients. They technically transmit the map but still read as two full-height walls.
  The main reading area still looks like a boxed central map.
- Desktop home framing already reaches z16 / pitch 50; city z12.4 / pitch 44. Area fit
  varies with data and safe area. Do not promise immersion by merely restoring these
  existing numbers or replaying the existing ease.
- Map-art commits `30912cd` and `ae3425b` added canopy/vegetation overlays, path/casing
  treatment, wall grading, outline and light 0.56, with vegetation faded at city zoom.
  They are baseline work, **not a visually accepted design**. Keep, reduce or remove
  optional treatments based on the next prototype; do not rerun the stale art brief.
- WorldCover classified ground and OSM/Overture footprints predate that art pass. Preserve
  their provenance and coverage. Do not replace classified ground with invented greenery.
- Pre-rendered town plates still have older styling. Leave them alone for this prototype.
- Six local scripts passed in the art handoff; 13 immersive checks passed on the final
  test release. Workspace's 9 live checks passed before the final vegetation fade.
  None of this is evidence of visual approval or representative-device performance.
- The old homepage's phone-neighbour failure was reproduced on the previous front too.
  Track separately; do not spend the immersion prototype fixing unrelated reading routes.

Evidence to inspect: `docs/evidence/immersive-art-pass/{before-*,after-*,notes.md}`,
`docs/IMMERSIVE_PHASE1_NOTES.md`, and the two implementation plans. Existing screenshots
are reference material, not a fresh matched benchmark.

### Next coding-AI outcome — a visibly different local prototype

Keep the approved journey, but revisit **composition, content prominence and settled
perspective together**. The map must feel like the place being explored, not an illustration
between an index and a dossier.

1. Capture the current reference and identify why it reads as three columns. Verify the
   existing canvas, panel rectangles, opacity layers, actual map exposure and camera
   targets before deciding what to change.
2. Build one coherent local desktop/phone prototype, not a collection of subtle map
   variants. On desktop, make the geography visibly continuous and dominant: minimal
   entry chrome, progressive context, secondary on-demand detail, deliberate negative space
   and tinted surfaces through which place remains perceptible. Reconsider panel height,
   persistence and information density rather than relying on alpha alone.
3. Use the existing data, controller and single map. Give city arrival, area approach and
   settled home distinct, useful spatial roles. The settled home must show legible
   streets and volumes; do not manufacture immersion with a dramatic transient flyover.
   Close-home moves remain short; scope changes provide context; manual interruption
   and reduced motion remain first-class.
4. Phone must show a considered map-and-reading composition, not transparent desktop
   walls squeezed into a band. Preserve stable band/list access, one closeable sheet,
   readable facts and touch targets. Do not add a fullscreen mode unless it is necessary
   to the proposed composition and has an explicit return preserving reading position.
5. Tune from matched images **and an actual journey recording**. If a viewer must inspect
   road edges or palette values to find the difference, the visual gate has failed.
   This does not mean making the map noisy: the change must come from spatial composition,
   hierarchy and useful depth, not gratuitous decoration.
6. Run functional regressions and the matched performance gates below, then stop for user
   visual review. Deliver the local preview address, before/after captures, a short
   city → area → home → nearby-home → place → back recording, measured costs and explicit
   unverified gates. Do not publish, regenerate town plates or continue broad art tuning.

The coding AI owns implementation choices inside these constraints; it must explain how
its proposed composition addresses the rejected result. Do not prescribe an untested new
opacity or pitch as if it were the design solution.

### Gate reset and order

- **Existing behavior:** preserve and regression-test; do not restart Phases 0–2 from zero.
- **Next:** refresh the baseline evidence, then reopen Phase 1 for the composition/depth
  prototype above. Visual review is required again.
- **In the first prototype:** prove entry deferral, selected-city staging and still/live
  handover alongside the visual journey; loading is not a downstream polish phase.
- **Only after explicit visual acceptance:** close remaining interaction/fault-injection
  gaps, then fleet-wide matching plates and optional art completion.
- **Release:** separate publication authority and checks against the exact built artifact.

This checkpoint supersedes conflicting progress labels, queued “plates next” instructions,
old art-pass prompts and the execution order of historical notes below.

## 1. Assignment and authority

Turn the existing Atlas workspace into a useful, immersive 2.5D neighbourhood explorer.
The user's direction:

> An immersive experience, 3Dish or 2.5D, showing pins in a sexy way, useful to scan
> neighbourhoods and their POIs, slick and futuristic in an old way; likes the
> anthropic.com design style. Main requirement: smooth and fast.

Interpretation: a living architectural model inside a warm editorial atlas. The city is
the context, the neighbourhood is the main unit of exploration, the home is a detail.
Use the reference's restraint, typography and spacing as inspiration, not copied branding.

This document is a **plan**, not implementation or deployment authorization. On a subsequent
instruction to implement, build and validate locally, present the vertical-slice prototype
for visual review, and obtain publication authority before deploying. Do not deploy
successive experiments to discover whether they work.

This is the primary handoff for the next experience revision. It supersedes conflicting
future-work recommendations in `ATLAS_LIVING_COAST_IMPLEMENTATION_PLAN.md` and the old
art-pass briefs. Those documents retain historical rationale and baseline contracts.
Do not restart already delivered functionality.

### In scope

- City → neighbourhood → home navigation, and POI exploration within that journey.
- Marker hierarchy, contextual labels, deliberate 2.5D styling and cancellable camera.
- A useful immediate still, progressive live-map loading, measured performance.
- EN/ES, desktop and phone, keyboard, reduced motion, missing data, no-WebGL and no-JS.
- Previously accepted work: matching town plates, road casings/wall treatment, subtle
  close-range roof texture. Integrate these in the phases below, not as separate redesigns.

### Deferred

Weather, perpetual environmental animation, generated roof geometry, photogrammetry,
custom 3D engines, new imagery acquisition, walking-route computation, and platform-wide
caching changes. Never add sargassum or tide. Do not replace the reading homepage.

All behavior is identical for every tenant using the design. Identity, isolation and
externally issued mappings are the only tenant-specific inputs. No tenant-specific
feature switch, style, integration URL, rollout list or onboarding step.

## 2. Establish the actual baseline

Work in `/home/admin/hp-atlas-living`; read its `AGENTS.md` and any applicable nested rules.
Inspect branch, status and running servers before editing. Do not discard unfamiliar work.
The older `/home/admin/hp-atlas` repository is not the implementation target.

Read these files first; paths under `front/src/designs/atlas/` unless otherwise stated:

- `pages/Explore.astro`, `components/Workspace.astro`, `components/Map.astro`.
- `lib/workspace.ts`, `lib/map-client.ts`, `lib/map-background.ts`, `lib/poi-overlay.ts`.
- `lib/model.ts`, `lib/data.ts`, `lib/discovery-data.ts`, `lib/copy.ts`.
- `lib/plate.ts`, `lib/plate-pins.ts`, `lib/map-assets.ts`.
- `design-workspace.css`, `design.css`, `routes.json`.
- `front/scripts/atlas-plates/{README.md,render.mjs,plate-style.js,plate.js}`.
- `docs/{MAP_ART,LAND_COVER,BUILDING_FOOTPRINTS}.md`.
- Existing `scripts/verify-atlas-*.mjs` and `scripts/test-atlas-discovery-view.mjs`.

Record the actual build, asset manifest, browser version and test environment in a baseline
report. Re-read deployment state when needed; old front hashes in documents are not authority.

### Preserve

One live map across city/area changes; server-rendered catalogue; URL/history; units/currency;
comparison up to three; missing-location listings; selected record; nearby alternatives;
manual pan/recenter; and navigation without JS. Preserve unaffected reading routes.

Existing geometry includes OSM plus Overture building footprints, estimated heights with
provenance, WorldCover classified ground and a synthetic roof-tone property. Roof tones
are illustrative, not observed materials. Heights may be exaggerated and must remain
disclosed. Never market either as a measured digital twin.

### Audit these known weaknesses before building on them

1. `is-live` and `__atlasMap.liveAt` have been used for different moments. A style-ready flag
   is not proof that geography is visible or useful.
2. A timer forcing reveal can expose an empty/partial canvas. It is not a loading fix.
3. Two raster sources pointing to one archive can fetch duplicate coverage or be overridden
   by PMTiles metadata. Verify actual requested zooms, deduplication and bytes.
4. A source's `isSourceLoaded` can describe a previous camera or be true before useful
   content is rendered. Check the current viewport and first rendered frame.
5. Neighbourhood names/centroids derived from listings are not surveyed boundaries.
6. The current map has a maximum zoom of 17. “Texture at z17+” requires either an explicit
   decision to extend that limit or a narrow fade ending at the existing limit.
7. PMTiles supports overzooming above its maximum stored zoom; underzooming below its
   minimum is a different issue. Inspect actual protocol behavior. Do not repeat the
   blanket claim that PMTiles cannot overzoom.
8. Previous 60 fps measurements of other routes are not proof of workspace performance,
   nor does a static rAF counter prove that a moving WebGL scene renders smoothly.

## 3. Experience and visual specification

### 3.1 Composition

The map is the viewport-filling primary surface. Region entry has city choices but no
persistent catalogue/record columns. City/area scope reveals compact context and selected
content reveals on-demand detail. Preserve shell capabilities, not the old panel geometry.
Use the measured uncovered rectangle whenever content overlays the live map.

The existing canvas already does this technically. Acceptance is perceptual too: it must
not still look like three adjacent opaque regions. Rework the panels' persistence, density,
extent and hierarchy where needed; transparency alone is not the implementation.

At 1440 px width, target at least 55% unobscured workspace width; at 1024 px, at least 50%.
If the content cannot meet that, collapse one panel into a drawer rather than shrink the
map further. Insets are measured from actual panels, not guessed viewport constants.

Phone: viewport-filling entry/exploration and one closeable content sheet as described in
the current brief. Preserve stable reading/map access and position when changing sheet
state; no competing page/sheet scroll or handle-only interaction.

Warm off-white surfaces, charcoal/dark teal ink, restrained coral selection, muted greens,
clay/chalk volumes. Reuse current fonts initially. If a display face is essential, use one
licensed subsetted WOFF2 and include it in the byte budget. No massive backdrop blur,
neon effects, glass-card grid or permanent animation. Small labels must remain readable.

### 3.2 City

- Show neighbourhood names, modest area markers and an intelligible settlement.
- Suppress individual property prices at overview; show a selected deep-linked home when
  necessary, never an unexplained cloud of identical pins.
- Neighbourhood preview: available-home count and price range only where supported,
  with sample size/currency and missing prices acknowledged.
- Area hover is a preview on pointer devices; focus has equivalent treatment. Only click,
  tap or Enter commits navigation. No camera movement on hover.
- Display actual boundaries only when a licensed, authoritative source exists. Otherwise
  show a named centroid and explicitly approximate area cue, not an invented polygon.

### 3.3 Neighbourhood

- Select from the map or accessible list; both update the same state.
- Frame the area, tilt enough to expose walls and retain street legibility.
- Show homes and a curated visible subset of useful POIs, with category controls.
- Panel carries factual summary, home count, available price range and “places nearby.”
  Avoid invented descriptions such as “walkable,” “quiet” or “safe.”
- List all matching results in accessible pagination/virtualized browsing if necessary.
  Label the map subset (“8 of 42 places shown”) rather than silently dropping results.
- Provide city breadcrumb, selected-area indicator and recenter.

### 3.4 Home

- One selected coral marker with stable name/price capsule; nearby alternatives stay quiet.
- Record opens without moving the marker under the panel. Preserve compare and panes.
- Relevant POIs rank by selected categories and distance; show straight-line distance
  explicitly, never fabricated walking time.
- Selecting a nearby home commits once; quick successive choices coalesce.
- Closing the record returns to neighbourhood context, not an unrelated city reset.

### 3.5 POI

- Compact anchored symbol; selected POI gains name/category and a small detail surface.
- Keep the selected home and neighbourhood in state. Closing the POI restores their view.
- A POI outside the current frame gets an explicit “Show on map” action, not an automatic
  long flight as a side effect of scrolling text.
- Unknown opening hours, accessibility and service availability remain unknown.
- Missing coordinates: list entry remains useful, with no fabricated marker.
- Category filters are real toggles with counts, keyboard access and clear-all.

## 4. State, data and camera contracts

### 4.1 One state owner

Retain `workspace.ts` as coordinator; extract pure state/geometry helpers where complexity
justifies it. `map-client.ts` executes rendering and camera commands. Neither independently
decides navigation. Do not introduce a second map, router, animation loop or global store.

Conceptual state (adapt to current types; not a demand for this exact schema):

```ts
type Scope = "region" | "city" | "neighbourhood" | "home";
type ExplorerState = {
  city: string | null;
  neighbourhood: string | null;
  home: string | null;
  scope: Scope;
  poi: string | null;
  categories: string[];
  cameraMode: "following" | "manual";
  navigationRevision: number;
};
```

Transitions and acceptance:

- Region has no committed city/home. Inspect how bare-route defaults are currently
  serialized before changing them; documented explicit city/area/home links bypass entry.
- City select clears incompatible area/home/POI, retains appropriate preferences.
- Area select clears incompatible home/POI and frames that area.
- Home select preserves its area; absent area remains null rather than guessed.
- POI select does not destroy home selection.
- Manual pan cancels camera following; future passive events cannot pull the user back.
  Explicit selection or recenter resumes following.
- Back/forward restores the selected content and appropriate camera without adding history.
- Passive scroll changes use replace; explicit scope/selection actions use push, preserving
  current route semantics. No history entry for every camera frame or hover.

Keep `city`, `hood`, `dev` behavior compatible with existing links. Add a POI/category query
representation only after documenting parsing, validation, defaults and canonical output.
Unknown IDs produce readable fallback, not an error or unrelated selection.

### 4.2 Requests and data

Use stable feature IDs, never array index as a durable identity across fragment swaps.
Maintain a mapping if MapLibre feature-state requires numeric IDs.

Every async request captures a revision and scope key. Abort obsolete requests where
possible; ignore stale responses even if abort is unsuccessful. Deduplicate in-flight loads.
Cache by city/data version/locale where needed with bounded retention.

Extend existing data adapters rather than introduce a parallel dataset:

- Area: stable ID, localized name, optional verified geometry/bounds, representative point,
  geometry provenance, listing membership.
- POI: stable ID, localized name, category, optional point, source/attribution, optional
  observed details. Separate “no matching places” from “data unavailable.”
- Price summary: comparable currency/unit basis, valid sample count and exclusions.

Do not serialize full multi-city POIs into the initial HTML. Fetch town/area details on
demand; prioritise current scope, then at most one likely next scope when idle.
Distance calculations and ranking happen once per committed scope/category change,
not on every render or pan frame. Reuse formatters.

### 4.3 Camera policy

Use measured safe-area fitting, not a fixed zoom for every town. Initial tuning ranges:

- City: pitch 30–42°, fit useful city context; roughly z11.8–13.2.
- Neighbourhood: pitch 45–55°, fit area; roughly z14.2–15.5.
- Home: pitch 48–56°, roughly z15.6–16.5, with the anchor clear of panels.
- Phone: lower pitch/detail; preserve orientation and readability.

These ranges are artistic starting points, not truth or acceptance substitutes.
Use a consistent bearing initially; avoid gratuitous spins. Camera travel 350–700 ms;
allow up to 900 ms only for an approved city-to-area approach.
The optional region-to-city descent has its separate 900–1600 ms initial tuning range
in the current brief; do not apply that longer duration to routine browsing.

On each new command: cancel old ease, apply changed padding only, calculate target,
start at most one transition. Reduced motion uses immediate camera state, no overshoot.
Pointer drag/wheel/touch cancels following immediately. Layout changes recalculate padding
without recentering repeatedly. Never issue identical padding during an active ease.

## 5. Marker and label implementation

Use MapLibre sources/layers for ordinary markers. Reserve HTML overlays for a very small
number of active, focusable details; do not create hundreds of DOM pins.

Priority order: selected home/POI → focused item → active-area label → useful nearby
places → alternate homes → contextual labels.

Visual grammar:

- Home: restrained ground dot and small stem; selected state adds coral capsule.
- POI: distinct category glyph, smaller neutral anchor; selected state gains label.
- Area: typographic name/compact count, no oversized real-estate bubble.
- Hover/focus: contrast/outline change, no looping ripple or camera movement.

Build an explicit collision/visibility policy. Selected labels remain inside the safe area;
others yield. Never clip price text at the edge: hide capsule and keep anchor.
Use existing glyph/sprite infrastructure and attribution. Marker stems must stay anchored
at all supported pitches/bearings; verify label offset does not imply false location.

Start with limits of 12 labelled homes and 8 labelled POIs in neighbourhood view, and
6 alternatives plus 6 POIs near a home. Treat these as presentation limits, not data limits.
Tune from visual/performance evidence; accessible list exposes the rest.

Hit targets at least 44 CSS px where practical, without rendering giant dots. Resolve
overlapping hit targets deterministically by selected state, then nearest screen center.
Test edge clicks, touch and keyboard equivalents. Add an accessible list-based path for
every canvas action; canvas itself must not be the only way to choose a place.

## 6. 2.5D art, ground and plates

Use current real footprints and classified ground. Improve depth through wall/roof contrast,
lighting, street casings and contact edges before increasing height exaggeration.
At city scale prioritise settlement legibility; full 3D is not mandatory there.

Keep synthetic style independent from data truth. All palette decisions are shared design
tokens. Share the applicable style fragments between live map and plate renderer, with
explicit differences for labels/markers. Avoid a second independently maintained palette.

Roads: casings create separation, not thick black grids. Check dense city centers and
sparse areas. Wall grading must use supported MapLibre properties; inspect the bundled
version before assuming AO, separate roof materials or modern lighting APIs.

Roof pattern is last and optional behind its acceptance gate:

- Static, subtle, no new network call during selection.
- Match the installed renderer's capability. An extrusion pattern may affect walls too;
  do not claim roof-only treatment unless demonstrated.
- Choose whether to fade near z16.7–17 or extend max zoom deliberately. Do not silently
  make an unreachable feature.
- Drop the pattern if it shimmers, obscures geometry or worsens frame pacing.

### Immediate still

Render city/area plates from the same ground, palette, camera and viewport family used
for the initial live view. Store versioned outputs with provenance. Provide responsive
sizes; preload only the selected initial image, with correct `sizes` and fetch priority.
No dynamic pins baked into imagery unless synchronized; render selected data separately.

The still must show useful geography on first paint, not the old dotted placeholder.
Transition only once sufficient live geography for the current camera is rendered.
On slow/offline tiles, retain the useful still and show a small loading/retry state.
A timeout reports degradation; it does not turn empty pixels into “ready.”

Deep links without a matching plate use a truthful city/area plate until the target is
ready. Do not stretch a city plate and imply its pixels are the exact home camera.
After manual interaction do not suddenly switch back to an unrelated still.

## 7. Performance architecture and budgets

First instrument, then optimise measured bottlenecks. Avoid adding coarse/fine sources,
prefetch or caching layers on faith. Compare requested tile zooms and timings before/after.

Define separate marks:

- `atlas:still-visible`: decoded useful geography visibly painted.
- `atlas:style-ready`: style accepted; internal diagnostic only.
- `atlas:map-useful`: current camera shows continuous ground/coast and context roads or
  place labels, and selection controls work. Confirm with filmstrip, not event alone.
- `atlas:target-ready`: selected target and required labels rendered.
- `atlas:camera-settled`: final intended camera, no obsolete transition pending.

Associate marks with navigation revision. Record failures and incomplete runs; never
discard timeouts from the denominator. No analytic tracking service is needed.

### Initial acceptance budgets

Measure a production build, HTTPS with realistic range delivery, cache disabled for cold
runs. Controlled mobile profile: 390×844, DPR 2, 10 Mbps down, 2 Mbps up, 80 ms RTT,
4× CPU slowdown. This is a repeatable lab profile, not a claim about an actual phone.

- Useful still: p75 ≤2.0 s from navigation.
- Useful interactive map: p75 ≤3.5 s; p95 ≤5.0 s over at least 20 cold runs.
- Warm revisits: useful map p75 ≤1.5 s over at least 10 runs.
- For deferred region entry, use the explicit entry/intent/deep-link clocks and combined
  byte accounting in the current brief. User thinking time is not map-loading time.
- Selection feedback: ≤100 ms; no network dependency to highlight a loaded result.
- Cached selection camera: settles ≤900 ms including scheduling.
- Uncached POI detail: show pending feedback immediately; no blocked camera or scroll.
- CLS ≤0.05, target zero in the workspace.
- Initial still ≤180 KB mobile / ≤300 KB desktop transferred.
- New experience code ≤40 KB gzip beyond the measured current route bundle.
- Initial HTML ≤100 KB compressed; investigate duplicate catalogue serialization if exceeded.
- Cold initial map+fonts+still+initial data ≤1.2 MB transferred; map requests ≤45 before
  useful-map mark. Count HTTP overhead separately and report non-map images too.
- No ongoing map render loop after settling; no periodic visual animation.

On a documented real mid-range Android device, target 60 fps during the camera journey:
p95 frame interval ≤25 ms and <1% frames over 50 ms over ten repeated journeys.
Record device/browser/thermal conditions. Desktop software rendering is diagnostic only.
If real-device testing is unavailable, mark that gate unverified; do not substitute
SwiftShader rAF counts and claim device acceptance.

Budgets are product targets, not current measured promises. If missed, profile and fix;
do not rename marks, hide waiting, lower detail indiscriminately or silently relax budgets.
Propose a documented trade-off if the target cannot be met on the current serving layer.

### Resource lifecycle

Cancel requests/listeners/observers/timers on teardown. Bound tile/data caches and DOM
overlays. After 30 city/area/home transitions, map instances remain one and detached DOM
and retained listeners do not grow monotonically. Report heap trends, not one noisy reading.

Idle does not prefetch every city. Respect reduced-data/save-data where available.
On backgrounding, pause pending cosmetic work; resume without replaying old navigation.

## 8. Implementation phases and stop gates

### Phase 0 — evidence and contracts

Deliver baseline report, state-transition inventory, data availability/provenance audit,
current request waterfall and filmstrips. Identify current reveal/camera race conditions.
Run existing workspace/discovery/background checks once.

Gate: a reproducible baseline with timing definitions and unknowns. No new visual work
until the agent can explain the current critical path and neighbourhood data limitations.

### Phase 1 — visual vertical slice

**Reopened after the user's rejection of the art pass.** Apply the revision checkpoint at
the top of this document. The existing journey is the base, not work to rebuild.

Build region entry → city descent → one representative neighbourhood → one home → one
POI → expanded detail and return in the existing workspace, desktop and phone. Include
pan-based discovery, the optional scroll-selection experiment, and contextual news only
where the existing adapter supports it. Real data, same state owner, one map. Prove
intent-gated map downloads and truthful still/live handover now, not in Phase 3.
A representative location is a fixture, not a tenant branch.

Deliver screenshots at each state and a short interaction recording; compare with baseline
at identical size, camera and data. Include dense and sparse subareas.

Gate: user visual review of the working slice before broad art tuning or full expansion.
Do not equate passing selectors with approval of immersion.
The earlier approval of the journey did not accept the later art-only result. Matching
plates and further art completion remain blocked on this renewed gate.

### Phase 2 — complete interaction model

Apply the proven journey to every available city and area through shared code. Implement
request cancellation, URL/history, manual camera, category filters, missing data, accessible
list equivalents and phone expansion/return if approved in Phase 1.

Gate: deterministic transition tests, race/failure cases and existing regressions pass.

### Phase 3 — loading hardening and matching town plates

Harden the loading/ready states already proven in Phase 1; share appropriate map/plate
styling and regenerate accepted versioned town stills. No postponing entry resource
deferral or basic handover until this phase. Fix remaining critical-path requests from
evidence and validate stalled raster/failed tiles.

Gate: useful still/map targets met in a built environment, no empty reveal, no mismatched
plate jump. If serving changes are needed, stop at a bounded proposal; dispatcher changes
require separate authority.

### Phase 4 — art completion

Road casings, wall contrast, marker polish and optional close roof pattern. Validate
lighting and coastline/ground correctness at each zoom. No new perpetual animation.

Gate: no frame/byte-budget regression and positive matched visual review. Remove optional
effects that fail their gate.

### Phase 5 — release candidate

Run the complete matrix below against built output. Document commands, artifacts, measured
budgets, failures and unresolved items. Prepare a clean release candidate and rollback
reference. Publish only with authority, then repeat smoke/visual/timing checks on the exact
deployed artifact. Never call local-only results “live verification.”

## 9. Validation matrix

### Automated correctness

Add meaningful tests for new pure state/geometry/ranking behavior:

1. Scope transitions, invalid IDs and missing coordinates.
2. Stable IDs and feature-state reset across city/area swaps.
3. Stale response A arriving after B cannot replace B.
4. Ten rapid selections produce only the final committed camera/record.
5. Drag during ease stops it; passive updates cannot resume following.
6. Changing panel size updates padding once and keeps anchor visible.
7. Back/forward restores city/area/home/POI/categories without duplicate history.
8. Distance/price aggregation excludes invalid values and exposes missing samples.
9. Label inclusion is deterministic; selected label wins and prices are not clipped.
10. Reduced motion has no flight/ripple; no-WebGL/no-JS preserve catalogue usefulness.
11. Region entry has no engine/worker/live-tile requests during 30 s idle; explicit city
    choice starts only destination work; direct links bypass the intro.
12. Expanded-detail scroll never moves the camera; stale pan/news responses cannot
    replace current content; no application-data requery inside loaded coverage.

Exercise actual browser clicks/taps, not only dispatchEvent or internal helper calls.
Assert content, URL, marker and camera agree after settling.

### Browser combinations

- EN and ES; desktop 1440×1000, compact desktop 1024×768, phone 390×844.
- Browser zoom/text enlargement at 200%; long names and large prices.
- Chromium, Firefox and Safari/WebKit; actual iOS/Android spot checks.
- Pointer, touch, keyboard-only; reduced motion; slow network; offline after load;
  no WebGL and no JS.
- Dense city, sparse town, long coastal geography, island, missing area geometry,
  no POIs, failed POI response, listing with no point.

### Visual checks

Capture first meaningful still, transition midpoint, settled city, neighbourhood, selected
home, selected POI, manual pan and phone sheet/expanded state.

Review images directly:

- Does the city read as a settlement at overview?
- Do neighbourhoods feel like places without fabricated boundaries?
- Is the selected anchor unambiguous and actually on its location?
- Are POIs distinguishable without looking like inventory clutter?
- Can roads, water, beach and buildings be told apart?
- Does depth come from model/light, not excessive height?
- Is the plate-to-live handover compositionally stable?
- Are panel text, label halos and contrast readable at real size?
- Is any coastline falsely green or any raster seam visible?
- Is there a blank canvas interval hidden behind an early readiness metric?

Headless full-viewport phone screenshots can omit WebGL. Use headed capture or partial
clips and independent browser confirmation before diagnosing a blank mobile map.

### Fault injection

Delay raster requests by 10 s; fail one source; abort navigation fetch; return empty POIs;
switch cities during a pending detail request; background mid-flight; resize mid-flight;
disconnect/reconnect. The current content stays readable, stale content never wins,
and retry is explicit where needed. No uncaught errors or endless loading.

### Regression commands

Run existing scripts from the repository with a production-equivalent candidate base URL:

```bash
node scripts/test-atlas-discovery-view.mjs
node scripts/verify-atlas-workspace.mjs "$BASE_URL"
node scripts/verify-atlas-discovery.mjs "$BASE_URL"
node scripts/verify-atlas-background.mjs "$BASE_URL"
node scripts/verify-atlas.mjs "$BASE_URL"
```

Confirm each script's current invocation/dependencies before running. Run the package's
documented build/type/lint checks for touched code. Add a focused immersive browser suite
for the new transitions and a repeatable performance runner rather than editing old
assertions merely to make changed behavior pass.

Inspect `/`, `/map`, `/towns`, a listing page and both locales for unintended changes.
The town plates are an intended change; other differences need an explanation.
Verify built HTML actually links/includes required CSS—page-level CSS imports previously
disappeared into a middleware chunk. Follow the existing inline raw-CSS pattern where used.

## 10. Delivery evidence and release discipline

Keep a report beside this plan, with:

- Actual implementation scope and changed files.
- Build/asset identifiers and dataset provenance.
- Commands run, pass/fail results and environment.
- Timing raw results and percentiles; network bytes and request counts.
- Before/after filmstrips and camera journey recordings with matching conditions.
- Accessibility, browser/device and fault-injection results.
- Explicit unverified gates; no “all passed” when hardware or browser was unavailable.
- Known trade-offs and a rollback procedure.

Content-addressed map/plate assets must be snapshotted from mutable build outputs before
release. Rebuild manifests from bytes, upload the complete new set, verify hashes/range
responses, then release a front that references it. Never mutate an existing public hash.
Preserve old sets for rollback. Use the repository's documented release lane and a clean
build export. Do not guess engine/front compatibility or deploy a shared dispatcher.

Definition of done: the approved journey is useful and visually convincing at city,
neighbourhood and home scales; every interaction has an accessible equivalent; real data
and uncertainty remain honest; measured loading/frame budgets pass; existing contracts
hold; and deployment, if authorized, has equivalent evidence.

## 11. Copyable instruction for the implementing AI

Use the following only when separately instructing a coding AI to implement:

The standalone draft at `docs/prompts/atlas-living-atlas-prototype.md` is the copyable
assignment. It starts with the current living-atlas brief, not the historical art pass.
Sending or executing it requires a separate implementation instruction from the user.
