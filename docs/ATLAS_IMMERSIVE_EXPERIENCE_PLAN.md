# Atlas immersive neighbourhood experience — coding-agent implementation and validation plan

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

The map fills the workspace behind the editorial UI. Desktop: compact context/selection
rail on the left, detail panel on demand on the right; the geography remains the visual
center. Keep the existing shell and use the measured uncovered map rectangle.

At 1440 px width, target at least 55% unobscured workspace width; at 1024 px, at least 50%.
If the content cannot meet that, collapse one panel into a drawer rather than shrink the
map further. Insets are measured from actual panels, not guessed viewport constants.

Phone: a stable map band above a readable sheet. Keep the current scroll handoff until
validated; no simultaneous competing page and sheet scroll. A deliberate “Explore map”
control may expand the map, with a visible return control and preserved sheet position.
Do not depend on dragging an undiscoverable sheet handle.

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
type Scope = "city" | "neighbourhood" | "home";
type ExplorerState = {
  city: string;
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

Build city → one representative neighbourhood → one home → one POI in the existing
workspace, desktop and phone. Real data, same state owner, one map. Include first-load
still and marker hierarchy. A representative location is a fixture, not a tenant branch.

Deliver screenshots at each state and a short interaction recording; compare with baseline
at identical size, camera and data. Include dense and sparse subareas.

Gate: user visual review of the working slice before broad art tuning or full expansion.
Do not equate passing selectors with approval of immersion.

### Phase 2 — complete interaction model

Apply the proven journey to every available city and area through shared code. Implement
request cancellation, URL/history, manual camera, category filters, missing data, accessible
list equivalents and phone expansion/return if approved in Phase 1.

Gate: deterministic transition tests, race/failure cases and existing regressions pass.

### Phase 3 — loading and plates

Share appropriate map/plate styling; regenerate versioned stills, including the accepted
town-plate refresh. Add responsive delivery and honest ready states. Fix critical-path
requests based on evidence. Validate a deliberately stalled raster and failed tiles.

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

> Read AGENTS.md and docs/ATLAS_IMMERSIVE_EXPERIENCE_PLAN.md. Implement the immersive Atlas
> neighbourhood journey in the existing workspace, retaining one map and the existing
> controller contracts. Start with Phase 0 evidence, then deliver the Phase 1 desktop/phone
> vertical slice for visual review. Do not continue broad visual implementation past that
> gate without approval. Prioritise useful first pixels, honest readiness, cancellation
> and frame pacing over added detail. Preserve EN/ES, accessibility, history and fallbacks.
> Use real data; never invent boundaries, walking times or property facts. Document what
> you ran and what you observed. This instruction authorizes local implementation and
> validation, not publication, integration provisioning or platform-wide changes.
