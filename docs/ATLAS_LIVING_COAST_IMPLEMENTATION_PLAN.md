# Atlas — immersive workspace implementation handoff

> For the next neighbourhood-first experience revision, use
> [ATLAS_IMMERSIVE_EXPERIENCE_PLAN.md](ATLAS_IMMERSIVE_EXPERIENCE_PLAN.md).
> It supersedes this document's conflicting remaining-work recommendations and adds
> explicit useful-map performance, interaction, visual and release validation gates.
> The state references below are historical; verify the checkout before relying on them.
>
> **Latest design direction:** read the primary plan's opening “living atlas,
> resource-first” brief. Start with lightweight full-screen regional geography; select a
> city to trigger map downloads and a continuous descent, then progressively reveal
> neighbourhood, listings, POIs and expanded detail. Permanent translucent columns are
> not the target. Entry deferral and handover must be proven in the first local prototype.
> Coding-AI draft: [prompts/atlas-living-atlas-prototype.md](prompts/atlas-living-atlas-prototype.md).
>
> **Visual gate reopened:** the user rejected the subsequent art-only result (“I can
> barely see a difference”). Read the revision checkpoint at the top of the primary plan
> before assigning a coding AI. The canvas already spans the workspace and its panels
> already have alpha; the missing outcome is a visibly immersive composition, not those
> implementation details or another palette pass. Plates are not the next step. The
> current task is documentation only; implementation needs a separate instruction.

## 1. Assignment: restore immersion without losing speed

Continue the existing `/explore` workspace. Do not build another dashboard or start the
old implementation plan again.

The user's verdict on the delivered workspace:

> It's smooth, it's clean but we lost the 3d immersive effect and that was the whole idea.
> Now it's a nice map but it's just a map.

The requested direction is a full-screen map behind translucent columns, with a camera
approach that makes the place feel three-dimensional. The overriding requirement:

> It must be super light; everything needs to be smooth and fast.

**Next deliverable:** a working desktop-and-phone immersion prototype, with matched
before/after visual and performance evidence, ready for user review. Preserve the useful
browsing UI and its speed. Do not substitute a green test suite for visual approval.

This revision is a documentation handoff, not authorization to deploy another version,
replace `/`, provision integrations, spend money or change the shared dispatcher.
Local implementation and validation are the next work; seek approval before publishing.

## 2. Start here — actual state, not work to repeat

### Delivered

- `/explore` and `/es/explore`: city/neighbourhood rail, property rows, one live map,
  selected-home record, Home/Place/Market panes, comparison up to three homes.
- Selection synchronizes row, record, camera and URL. Browser history, missing-coordinate
  homes, phone map band/record sheet and server-rendered no-JS content exist.
- Reading homepage `/` is intentionally unchanged. The workspace is a separate route.
- Build-only stylesheet failure fixed: workspace CSS uses `?raw` and an inline style.
- Slow render fixed: measure nearby POIs first, format only the displayed subset; reuse
  `Intl.NumberFormat` per locale/precision. Do not reintroduce per-point formatters.
- Workspace suite passed against the deployed test site. Discovery/background suites
  and full harness previously passed on the workspace branch (52 runs / 2,775 checks).
  These are recorded results, not proof of future changes.

### Working location and release reference

- Continue in `/home/admin/hp-atlas-living`, branch `design/atlas-living`.
- Original reading baseline: `/home/admin/hp-atlas`, commit `766575e`.
- Workspace commits: `6762cbb`, `03cef3f`; deployment fixes: `03fea78`, `a37e85c`.
- Test origin: `https://wh-test-adapter-emdash.weareheadless.site`.
- Recorded deployed front: `ec4fa21e1681`; engine: `2ec18d13a7ed`.
- Local candidate port: `4336`; original baseline preview: `4335`.
- Verify git status, headers and server state before relying on these references.

The live page measured about 0.2 s warm TTFB and 6–7 s on first requests after deployment.
HTML was roughly 527 KB uncompressed / 71 KB gzip. These are diagnostic observations,
not controlled performance acceptance or a promise about every region/device.
The earlier 30-second render was a defect, **not normal cold-start behavior**.

### Dirty work is not an approved implementation

At this handoff, `front/scripts/atlas-plates/plate-style.js` and
`front/src/designs/atlas/lib/map-client.ts` contain uncommitted experiments: flat building
wash, extrusion/vertical exaggeration and related styling. Inspect the actual diff.
Do not discard, silently adopt, commit or deploy those edits. Establish their provenance
and isolate the intended immersion change before modifying overlapping code.
The same checkout may have another worker active; coordinate rather than racing it.

## 3. Relevant code and contracts

Read `AGENTS.md` and applicable package instructions, then:

- `front/src/designs/atlas/pages/Explore.astro`
- `components/Workspace.astro`, `components/Map.astro`
- `design-workspace.css`
- `lib/workspace.ts`, `lib/map-client.ts`
- `lib/explorer.ts`, `lib/model.ts`, `lib/data.ts`, `lib/copy.ts`, `lib/request.ts`
- `front/src/layouts/Base.astro`, design `Shell.astro` and `routes.json`
- `scripts/verify-atlas-workspace.mjs`
- `docs/ATLAS_LIVING_COAST_PROTOTYPE.md`

Paths above are relative to the Atlas design directory unless fully specified.
Inspect actual code: some older notes describe an earlier stage.

Keep controller/state ownership in `workspace.ts`; map rendering/camera execution belongs
in the map module. Exactly one owner decides camera changes. Do not create a second map,
controller or animation loop.

Workspace links use `city`, `hood`, `dev`; Spanish uses `/es/explore`.
The reading homepage has different existing parameter semantics. Do not unify them by
silently breaking either route. Preserve units/currency and compare state.

Everything applies identically to all tenants using the design. Only identity, isolation
and externally issued mappings vary. No customer-specific runtime branches, camera
coordinates, provider secrets, per-tenant flags or release lists.

## 4. New visual/layout contract

### Desktop

Replace the **boxed central-map composition**, not the working property experience:

- One viewport-scale map canvas underneath both side columns, starting beneath the compact
  site header and filling the workspace. This is not three adjacent opaque regions.
- Keep property rail at left and selected-home information at right as overlays.
- Make both columns visibly translucent so the continuous geography is perceptible behind
  them. Use tinted surfaces and local opaque text/photo surfaces where needed.
- Use alpha backgrounds/gradients, not `opacity` on the entire panel (which fades text).
- No large `backdrop-filter`, stacked blur, animated filters or giant composited shadows.
- Retain an unobstructed central reading area. Selected pin and key nearby labels must
  sit outside panel footprints, controls and attribution, not merely behind translucent UI.
- Measure panel rectangles and derive camera padding/safe area. Handle panel open/close,
  resize and long translations without hardcoded pixel guesses.
- Retain useful map exposure at 1280 and 1440 widths. If columns crowd it, collapse secondary
  context explicitly rather than shrinking everything or sacrificing legibility.

The old requirement that the *canvas* occupy only a central 40–45% region is superseded.
Tests must now distinguish the full canvas from the safe, unobstructed geographic area.
Do not globally weaken homepage geometry tests: the change is workspace-only.

### Phone/tablet

- Do not put two desktop columns over a small map.
- Preserve the working phone map band + readable feed and single closeable record sheet
  as the safe starting point. Adapt tint and camera depth without regressing this journey.
- A full-screen phone map mode is optional, not required for this slice. It must not replace
  list access or introduce stacked sheets/scroll traps.
- Bound tilt and motion on small screens; keep the selected subject above the sheet.
- Test browser chrome, short landscape, orientation changes, touch and Escape/close.
- Reading text needs 4.5:1 contrast; meaningful non-text/large text needs 3:1. Verify over
  actual bright water and dark vegetation. Provide opaque/forced-colour fallback.

## 5. Camera and real 3D — the heart of the change

Use MapLibre's existing geographic perspective and footprint/height tiles. No CSS
perspective/warp of the canvas: it misaligns geography, markers and pointer targets.
No satellite images, generative scenery, new 3D engine or new animation dependency.

Prototype these states with real catalogue coordinates:

1. **City arrival:** a contextual view that explains the city/coast, with perspective where
   useful. It is not required to show tiny buildings from an unreadable city-wide altitude.
2. **Explicit home selection:** one bounded approach from the current view into a close,
   tilted view where building volume and surrounding streets are visibly legible.
3. **Settled reading:** stationary camera; selected home, alternatives and surroundings
   remain readable. A short transition is not an excuse for a bad final composition.
4. **Next nearby home:** a short spatial move at useful close scale, not a city-wide
   zoom-out/zoom-in every time.
5. **Scope change / return to overview:** controlled return to context.

Initial tuning ranges, **not fixed acceptance requirements**:

- Desktop settled pitch around 45–60°; phone lower when needed.
- Approach around 700–1,200 ms. Bound the duration/distance: distant selections must not
  create a multi-second tour or request a corridor of unnecessary tiles.
- Use one cancellable camera transition (`easeTo`/`flyTo` as justified by measurements),
  not chained timers or multiple independent camera effects.
- Do not jump to a far-away staging camera just to manufacture drama on every click.
- No compulsory entry flyover that delays useful HTML; no continual orbit, idle drift,
  parallax following the pointer or scroll hijacking.

An explicit selection may now change scale and pitch: the old blanket “always pan at
2.6 km” rule is superseded **for the workspace**, not the homepage.

Rapid selections cancel/coalesce to the latest target. Immediate row/record feedback
does not wait for the camera. Manual map gestures interrupt animation and are respected;
passive updates do not yank the camera back. Provide a discoverable return-to-selection
action if absent. Reduced motion uses an immediate non-travelling camera update.
Replay selection/padding/POIs after readiness or context restoration.

Use existing building geometry at a scale where it reads. Tune lighting, walls, ground
contrast and pitch before increasing geometry or exaggerating heights. If vertical
exaggeration is retained, explicitly identify it as illustration, test its output, and
do not present invented geometry/heights as a measured property fact. Do not infer
luxury, completion or investment value from an extrusion.

Satellite research is complete; do not restart it. Restricted imagery is not part of
this implementation. A separate massing/roof-generation pipeline is deferred.

## 6. Lightweight implementation constraints

- Reuse the existing one MapLibre canvas, sources and tile assets.
- No new dependency, raster layer, tile build, font or provider call in this slice.
- No extra map library/tiles on reading routes that previously avoided them.
- No source-wide `setData` or DOM layout reads on every animation frame.
- Map motion occurs only during bounded user-triggered transitions; settled/hidden states
  have no application-owned perpetual animation loop.
- Avoid dramatic flights that fetch many intermediate zoom levels/regions. Measure tile
  bytes and requests for the whole transition, not just the final screenshot.
- Do not rebuild all cards/POIs every camera frame. Batch geometry reads on layout changes.
- Preserve the POI/Intl render fixes. No weather, AI, imagery or research network request
  may block SSR or map readiness.
- Keep SSR content, reserved image dimensions, lazy below-fold images and WebGL fallback.
- Keep all strings in the existing EN/ES copy system; reuse current typography.

## 7. Remaining work, in execution order

### A. Freeze the current workspace reference

Record current git diff, deployed headers, asset versions, matched desktop/phone captures,
and reference measurements. Resolve overlapping experimental edits. Do not create another
worktree automatically or reset either checkout. Do not rerun the original dashboard build.

### B. Implement the immersion prototype only

Change workspace layering/translucency, measured safe area, camera states and close-scale
map styling. Preserve selection, compare, URL/history, facts, filters and mobile reading.
Gate styling/camera changes to the workspace; shared-map edits must not alter `/`.

### C. Prove it locally and from a production build

Add focused camera/safe-area tests and update workspace-specific layout assertions.
Inspect both dev and built HTML; dev CSS success is not production proof.
Run regression/visual/performance checks below. Fix failures before user review.

### D. Stop for visual review

Deliver working preview, before/after images, short interaction recording/trace, measured
costs, and remaining issues. Ask whether this restores the immersive effect while keeping
the clean workspace. Do not wire more information panels to make a failed map look rich.
No baseline replacement or automatic deployment at this gate.

## 8. Validation gates for the coding AI

### Interaction and correctness

- One canvas; map bounds fill the desktop workspace behind both panels.
- Overlay panels are translucent but all text stays legible; opaque fallback works.
- Selected pin and essential labels are inside the measured safe area at all tested sizes.
- Real pointer pin click, row click and keyboard selection agree with record and URL.
- Rapidly select ten homes: latest wins, no queued flights or intermediate record mismatch.
- Test city entry, nearby/far home, manual interrupt, return, overview, Back/Forward,
  direct link, filter invalidation and missing-coordinate property.
- Compare add/remove/cap/close preserves state. Phone sheet is closeable with focus restored.
- Reduced motion: no travelling flight, ripple or continued ambient work.
- No JS/WebGL: useful catalogue, links and facts; no blank critical region.
- No unexpected failed assets, page errors, overflow or direct provider requests.

### Visual evidence

Capture matched before/after for city arrival and settled home at 1440×900, 1280×800,
1024×768, 390×844 and 360×740, including EN/ES and light/dark terrain under panels.
Also test 200% zoom, short landscape and orientation change. Inspect rendered images.
Show that real building volume is visible in a useful settled composition, not only
for a split second in a transition.

Known hazard: headless full-viewport mobile screenshots can omit WebGL. Cross-check with
headed Chromium or partial-height map clips before declaring a blank map.
A scroller background can paint beyond its box; inspect that it does not cover the map.

### Performance: matched evidence, not “it feels fast”

Compare the **delivered workspace**, not the old reading homepage, with the candidate:
same data snapshot, viewport, device/browser, network/cache state and engine. At least
five interleaved runs; report median and slowest, plus raw observations.

Measure initial TTFB/FCP/LCP/CLS, HTML/CSS/JS/font/image/map transferred bytes and requests,
map-ready time, selection feedback, frame pacing/long tasks during the complete flight,
and settled idle work. Measure cold and warm separately; state whether a response is cached.

Hard gates:

- No new critical-path dependency; no repeatable initial-load regression.
- Initial compressed application payload no larger than the matched current workspace.
- No repeatable tile-transfer/request regression for the same entry/selection workload;
  bound camera paths or remove effects if they fail.
- CLS target 0; reject above 0.05 or repeatable increase.
- Local selection feedback within 100 ms; controlled interaction target within 200 ms.
- Target smooth frame pacing on a representative real phone; inspect traces for candidate
  long tasks over 50 ms and sustained dropped frames. Shared-box software WebGL is diagnostic,
  not authoritative FPS or mobile TBT evidence.
- No extra canvas, idle source churn or hidden-page animation work.
- Soak 50 selections, repeated filters/panes/history/compare; no increasing maps/listeners,
  detached DOM or unbounded heap/cache growth.

Use a stable external runner/real device for final mobile performance. Repeat differences
within max(100 ms, 5%) before deciding; uncertainty is not permission to add delay.
If evidence cannot be collected, mark BLOCKED rather than PASS.

### Commands and built-output check

Run supported package lint/typecheck commands after inspecting package scripts, plus:

```bash
node scripts/test-atlas-discovery-view.mjs
node scripts/verify-atlas-workspace.mjs <candidate-origin>
node scripts/verify-atlas-discovery.mjs <candidate-origin>
node scripts/verify-atlas-background.mjs <candidate-origin>
node scripts/verify-atlas.mjs <candidate-origin>
git diff --check
```

Build with `npx astro build` in `front/`. Do not build/edit while timing browser acceptance.
Keep original reading-page assertions; add workspace-only safe-area/camera assertions.
Verify actual built output carries workspace CSS, not merely a generated unlinked chunk.
Existing suite success does not prove Safari, accessibility, no motion queues or performance;
add focused checks. Smoke test current Firefox/WebKit and real iOS before release approval.

## 9. Deferred backlog — not prerequisites for immersion

These were mixed into the older plan. They remain future work, not achieved features and
not instructions to expand this slice:

- Published city research/news with source, time and geographic scope.
- Developer research joined by explicit ID, not guessed display-name equality.
- Genuine listing-change history with comparable price basis.
- Cached weather/marine snapshots; provider, credentials, billing and scheduler approval.
- Ambient solar/marine appearance, only if it earns its rendering cost.
- Broader pagination/detail-payload restructuring if measured catalogue growth requires it.
- Generated roofs, stylised massing tiles or open-imagery palette work.
- Making `/explore` the landing page or linking it in navigation: separate user decision.

For future adapters: observed/forecast/computed, sample/published and freshness are distinct
dimensions. Missing is never zero; sample data is visibly labelled; offshore models are not
beach measurements; straight-line distance is not travel time. Providers stay app-to-app and
out of the critical rendering path. Do not modify protected ingestion repositories.

## 10. Completion report and release boundary

Return:

1. What changed to restore immersion, and what existing behavior was preserved.
2. Source checkout, exact changed files, handling of pre-existing edits.
3. Working preview and matched visual artifacts, including settled 3D and phone.
4. Tests/build/production-output checks actually run, with observed results.
5. Raw/matched performance evidence, including camera tile cost and real-device gaps.
6. Each gate PASS / FAIL / BLOCKED; no green-build-only readiness claim.
7. Clear remaining issues and the user-review decision needed.

If a later deployment is explicitly authorized: use the existing front-release lane with
`--no-promote`, verify compatible engine, and target only the named test site. Do not change
global defaults or deploy the shared dispatcher. Preserve a known-good front for rollback.
Verify live EN/ES desktop/phone, assets, map interaction and response timing after upload.
Never describe a 30-second render as an acceptable cold start.

**Reject the result if it is still only a clean flat map between columns, if the text is
unreadable over the geography, or if immersion comes at the cost of speed and smoothness.**
