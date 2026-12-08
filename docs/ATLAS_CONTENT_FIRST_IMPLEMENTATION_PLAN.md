# Costa Atlas: content-first living background

## 1. Assignment and authority

Implement a property-discovery website whose **content leads and geographical background follows**.

The user's direction:

> The map is supposed to be an immersive artefact in the background. When I scroll, the map is scroll-triggered behind the content. When I browse, it follows my location. When I select a city, it travels there in the background.
>
> It needs to look futuristic, be extremely easy to use, and show the useful information at a glance.

“Location” means the user's **browsing context**, not device geolocation. Do not request geolocation permission.

This document is a coding-agent handoff, not permission to deploy, publish, commit, push, purchase services or change external configuration. Confirm current authorization before any of those operations. Implement locally first.

Read the repository's current `AGENTS.md`, relevant package guidance and Atlas README before changing anything. Inspect the actual checkout: the baseline below is context, not a guarantee that files remain unchanged. Preserve unrelated and pre-existing work.

### The central acceptance criterion

With the map disabled, the result must still be an excellent, complete, navigable property website. With it enabled, visitors understand geography more naturally without learning another interface.

Passing map movement tests alone is not success.

## 2. Why the existing approach must change

The previous implementation made the homepage a sequence of map stops, with one floating content panel at a time. It included journey/explore/resume modes and artificial reading intervals.

That is the wrong hierarchy. Do not polish that interaction or rename its controls.

Replace:

- Map-led chapters with ordinary, useful editorial and catalogue sections.
- One-property-at-a-time reveals with comparable property previews.
- Long scroll distances designed for camera travel with natural content height.
- Journey/explore/resume modes with normal navigation.
- A floating investigation dock with content integrated into the page.

Keep reusable rendering, data integrity, map assets and fallback behaviour where appropriate. Remove obsolete runtime and CSS only after identifying their consumers.

## 3. Current repository baseline

- Repository: `/home/admin/hp-atlas`, historically branch `design/atlas`.
- Design: `front/src/designs/atlas/`.
- Stack: Astro, existing MapLibre map assets, GSAP/ScrollTrigger.
- Existing local preview: `http://localhost:4335`; confirm it is still running.
- Current test-site baseline at handoff: front `1adb67295a0d`, engine `6c68a149f74f`.
- Prior work includes uncommitted mock-news and immersive-journey changes. Do not revert them wholesale.
- Existing archived research samples are published content, not a live research integration.
- No approved image baseline exists. Image generation failed because of provider permissions. Do not describe a generated design as approved.

Relevant files:

| File | Current responsibility / treatment |
| --- | --- |
| `pages/Home.astro` | Replace journey-led composition with content-led discovery. |
| `pages/Towns.astro`, `pages/Town.astro` | Destination index/detail and neighbourhood entry points. |
| `pages/Listings.astro`, `pages/Listing.astro` | Browsing and property detail; preserve full inventory and information. |
| `pages/Map.astro` | Existing dedicated map route; optional direct exploration can remain here. |
| `lib/map-journey.ts` | Old journey controller; replace its ownership model rather than layering another controller over it. |
| `lib/map-client.ts` | Existing activation, source data, layers and selection; isolate background mode from dedicated map mode. |
| `lib/model.ts`, `lib/copy.ts` | Canonical data shapes, formatting and translation rules; reuse. |
| `components/JourneyProperty.astro` | Potential source of reusable property facts; remove journey coupling. |
| `components/Photo.astro`, `components/Price.astro`, `components/Row.astro` | Existing media, pricing and listing rendering conventions. |
| `components/LocalUpdates.astro`, `lib/local-updates.ts` | Explicitly scoped, dated, source-linked research samples. |
| `design.css`, `README.md` | Update design contract and remove obsolete journey styles after replacement. |
| `scripts/verify-atlas*.mjs` | Existing regression harnesses; adapt genuinely obsolete expectations, retain safety coverage. |

Paths in the table are relative to `front/src/designs/atlas/`, except `scripts/`.

The old full harness achieved 52 runs / 2,775 checks; it is a regression baseline, not evidence that the new UX already exists.

## 4. Product and navigation contract

### Primary browsing flow

1. Arrive at a readable coast-wide property discovery page.
2. See a concise introduction, destination choices and actual property previews.
3. Select a city using ordinary navigation.
4. Immediately see that city's content while the background travels there.
5. Browse its neighbourhoods and developments.
6. Open a property, inspect details, and return without losing place or filters.

No step depends on touching a map pin.

### Navigation rules

- Use links for navigation and buttons for local actions.
- Retain existing public route contracts unless there is an explicit migration requirement.
- Show a compact, readable location trail such as `Riviera Maya / Tulum / Aldea Zamá`.
- Every trail item that represents an ancestor is a working navigation link.
- City and neighbourhood selection must have URL-addressable state using the existing route/query conventions.
- Search/filter controls have clear labels, visible selected values and an obvious reset.
- Back/forward restores location, filters and scroll using the router's existing semantics.
- Never delay navigation until a camera animation completes.
- No dropdown stack that makes users select a city, then a neighbourhood, then a development before seeing content.
- Do not modify CMS-managed menus just to support this redesign without authorization.

### Minimum foreground composition

Home:

- Clear value proposition and accessible destination navigation.
- Multiple useful property previews visible in the first meaningful browse region.
- Distinct destination sections with real information and relevant properties.
- Links to full inventory; featured selections must not hide the rest of the catalogue.

City:

- City name and short factual introduction, where available.
- Inventory count and understandable neighbourhood choices.
- Property grid/list with consistent comparison fields.
- Local context and research as secondary content, not a competing dashboard.

Neighbourhood:

- Clearly named city and exact neighbourhood.
- Actual matching inventory, visible result count and a way back.
- Contextual facts only if their source actually covers that neighbourhood.

Property:

- Strong photography, name, location trail, asking price and essential facts.
- Full description, gallery, available provenance/freshness and relevant local details.
- Existing useful enquiry/contact actions preserved.
- Background focuses the actual location when supplied; it must not imply a precise location when unknown.

## 5. Information hierarchy

Use a consistent property-preview anatomy:

1. Photograph.
2. Development/property name.
3. City and neighbourhood.
4. Price with clear currency and price state.
5. Bedrooms, area, delivery/status.
6. Clear link to full property.

Align comparable facts between adjacent previews. Do not force users to reveal each property individually to compare them. Desktop should normally show at least two previews side by side; phone previews remain legible without horizontal swiping.

Reuse canonical currency, units, freshness and delivery formatters. Never replace unknown or stale states with an invented current price. Never invent a range, yield, travel time, neighbourhood amenity or market statistic.

Missing neighbourhood and missing coordinates are separate states. An unpinned listing remains browseable.

“At a glance” means a disciplined first layer of essential facts, not every field crowded into the viewport. Put deeper material below, with clear headings; do not hide critical facts in hover interactions.

## 6. Visual direction

Use the existing Atlas identity as the foundation:

- Ivory `#f6f1e7`, paper `#fbf8f1`.
- Ink `#141413`, secondary ink `#565550`.
- Sea `#d7e9e6`, jungle `#dce6d5`.
- Coral `#d97757`, darker coral `#a8452a` where text contrast requires it.
- Existing Space Grotesk and JetBrains Mono font setup; do not add a font stack unnecessarily.

Futuristic means spatial continuity, precise alignment, restrained depth, crisp type and seamless geographical transitions. It does not mean neon, a cockpit UI, a constellation of badges or decorative dashboard instrumentation.

### Layering

- One viewport-scale geographical layer behind the content, not a bordered map panel.
- Foreground text and photography dominate contrast and attention.
- Use quiet gradients/scrims and high-opacity translucent reading surfaces where required.
- Transparent does not mean difficult to read. Test over busy roads, land and water.
- Avoid applying full-screen blur continuously; reserve small backdrop effects for bounded surfaces.
- Leave some geographical negative space, but do not sacrifice content density to display the map.
- Do not cover most of the viewport with an empty glass panel.
- Map labels, boundaries and unselected pins must visually recede.

### Phone

- Content occupies the useful width, in ordinary document flow.
- No fixed bottom investigation panel, nested scrolling sheet or competing control rail.
- Navigation remains compact; touch targets are at least 44 CSS pixels where practical.
- Maintain legibility at 390px and test down to 360px.
- Do not shrink typography to squeeze desktop columns onto a phone.
- The background is allowed to be less visible on phones; usability wins.

## 7. Background-map architecture

### One semantic context, one camera owner

Create an explicit browsing-context model shared by page rendering, section observation and the camera adapter. Suggested shape, to refine against existing types:

```ts
type BrowsingContext = {
  kind: "coast" | "city" | "neighbourhood" | "property";
  key: string;
  citySlug?: string;
  neighbourhood?: string; // exact catalogue value
  propertySlug?: string;
  center?: [number, number];
  bounds?: [[number, number], [number, number]];
  precision: "exact" | "derived-area" | "unknown";
};
```

Do not put secrets, content copies or new per-tenant enable flags in this model. Presentation behaviour applies identically to all tenants; only existing identity, isolation and externally issued mappings vary.

Recommended responsibilities:

- `browsing-context.ts`: pure context resolution, exact inventory matching and bounds validation.
- `map-background.ts`: lifecycle, active-section arbitration and one camera controller.
- Existing `map-client.ts`: map instance, rendered sources/layers and camera application.
- A shared background shell component: poster, map root, reading scrim and attribution.

These filenames are proposals, not a demand to duplicate an existing equivalent abstraction. Inspect before adding.

### Rendering and lifecycle

- Inspect the actual Astro layout/router before deciding where the shared shell lives.
- Exactly one active background map per document; never create one per section/card.
- Each route declares its initial semantic context server-side.
- In-page sections declare stable semantic context keys, not independently instantiated maps.
- Preserve the map across routes only if the existing router supports it safely.
- If navigation performs a full page load, reconstruct from route context and poster gracefully. Do not introduce a new SPA router just to keep a map alive.
- Keep progressive enhancement: meaningful HTML, links, photographs and facts work without JS.
- Cancel animations, detach listeners and release resources on teardown.
- Map loading/failure must not affect navigation, layout or content availability.

## 8. Scroll and camera behaviour

Retain GSAP/ScrollTrigger for scroll-driven context and optional restrained interpolation. Do not revive a single ten-stop timeline.

### Activation

- First paint is a correctly sized static background/poster.
- Lazy-load the map on real engagement after first paint, consistent with existing performance rules.
- If an interaction happens before map readiness, apply only the latest requested context when ready.
- Reduced-motion, Save-Data and unavailable WebGL use the still/content fallback.

### Active-section policy

- Observe actual content sections, not spacer elements created for the camera.
- Choose the dominant relevant section near a reading line around the upper-middle viewport.
- Use hysteresis/debounce so small scroll changes at a boundary do not alternate contexts.
- On a property grid, focus the city/neighbourhood section, not whichever tiny card edge crosses a trigger.
- Property-level focus normally follows opening/selecting a property, not every incidental card scroll.
- Reverse scrolling resolves the previous context naturally.
- Long reading sections hold their context without idle movement.

### Priority and race prevention

1. Route navigation and explicit user selection win immediately.
2. Scroll updates may resume only once the resulting content position settles and matches the new scope.
3. Do not use an arbitrary long timer that leaves the map detached from the page.
4. Cancel previous camera travel when a newer valid context arrives.
5. Use a request/generation id or equivalent so a stale completion cannot overwrite a newer selection.
6. Repeated requests for the same resolved target do nothing.
7. Resize adjusts framing, not semantic selection.

Use one documented source-of-truth controller, not competing `jumpTo`, `flyTo` and ScrollTrigger tweens in unrelated components.

### Motion character

- City selection: a short, smooth geographical travel, typically 700–1,100ms.
- Neighbourhood/property changes: shorter, typically 400–700ms.
- These are starting ranges; tune against real distances and device performance.
- Avoid spinning bearings, aggressive pitch changes and zooming out to a globe between nearby destinations.
- Ordinary scroll must remain ordinary scroll: no hijacking, page snapping or forced delays.
- No movement on hover; no autonomous orbit; no background animation loop while idle.
- Wheel/touch gestures over the background scroll the page.
- Keep direct manipulation on the dedicated map route rather than adding a background exploration mode.

## 9. Geography and source scoping

- City focus uses the existing reliable city context or validated bounds of its located inventory.
- Neighbourhood focus uses exact catalogue matching; do not merge similar spellings automatically.
- Derived inventory bounds are not official neighbourhood boundaries. Never draw them as such.
- Fit bounds with padding based on real foreground occlusion. Keep the meaningful location visible where possible without pushing content aside.
- Validate coordinates and handle no valid points, one point, identical points and implausible extents.
- Do not let one outlier produce an unusable camera; investigate rather than silently reclassifying data.
- Unknown location preserves readable content and a broader honest context.
- Only relevant property dots should remain after city/neighbourhood selection; filter source data so unrelated clusters disappear too.
- Property selection can highlight its own marker, but a dense field of dots must not dominate.
- Keep map attribution accessible and unobscured.

## 10. Research and data integrity

Costa Atlas is intended to have its own research module. That module is outside this implementation.

- Reuse the existing optional dataset contract.
- Archived sample headlines retain sample labelling, original language, date and source link.
- City samples must never masquerade as neighbourhood facts.
- Empty research data produces no empty decorative panel.
- No live CrawlSEO integration, new fetch loop or per-tenant token configuration.
- Do not manufacture “local life” copy to fill a visual slot.

## 11. Implementation stages and gates

### Stage A — Audit and define the replacement

Inspect current layouts, route transitions, map creation, event names, data resolution and all journey consumers. Record:

- What is retained.
- What is replaced.
- How route state and scroll restoration currently work.
- Which existing assertions are genuinely obsolete.

Deliver a short change map before editing. Do not expand into unrelated backend, CMS or integration work.

### Stage B — Build one complete local vertical slice

Use a real catalogue city with actual neighbourhoods and pinned/unpinned properties. Demonstrate:

`Coast content → city → exact neighbourhood → property → back`

Implement the foreground first, with the map off. Then connect the single background controller.

The slice must show a useful multi-property comparison region and property detail. It must not be just a beautiful hero.

Gate: capture desktop/phone screenshots and a short scroll/navigation recording. Review hierarchy, readability and spatial behaviour before expanding the pattern.

### Stage C — Extend consistently

Apply the verified composition to the existing destination/catalogue/property routes and both EN/ES locales.

Keep search, filters, saved state if present, units, pricing states, galleries, enquiries and full inventory accessible. Do not drop existing functionality because it does not fit the first mockup.

### Stage D — Remove the superseded journey

Remove homepage journey controls, floating dock, artificial chapter heights, obsolete listeners and old data attributes only after their replacements work.

Search for `data-journey`, `data-trip`, `is-guided`, `is-exploring` and old custom events. Classify every remaining occurrence rather than blindly replacing strings.

The dedicated map page may retain its purposeful map-specific interface.

### Stage E — Regression, evidence and handoff

Run functional and visual verification, update documentation, and provide a truthful summary of remaining limitations. No deployment until authorized.

## 12. Acceptance tests

### Foreground usefulness

- Map disabled: coast, city, neighbourhood and property routes remain complete and navigable.
- At desktop width, the first browse region shows at least two comparable properties together.
- At phone width, names, prices, key facts and main actions remain readable without sideways scrolling.
- No multi-screen gaps exist solely for map travel.
- No property facts depend on hovering or selecting a map dot.
- No journey, free-explore or resume controls remain on content routes.

### Context and camera

- City click updates content immediately and requests the correct background target.
- Neighbourhood selection shows exact matching inventory and scoped markers.
- Opening a located property focuses its coordinates; unknown location remains honest.
- Scroll across content boundaries changes context; reverse scroll restores it.
- Boundary jitter does not produce oscillation.
- Fast consecutive selections end at the last selection.
- Navigation while a camera flight is in progress is not overwritten by the old flight.
- Selecting before map load applies the latest context once ready.
- A city/neighbourhood target is not overridden by stale triggers from the previous route.
- Back/forward restores browsing context and filters.
- Resize does not create another map or reset selection.
- No idle camera/render loop after assets have settled.

### Accessibility and fallback

- Keyboard navigation, visible focus, link semantics and labelled controls.
- Essential text meets WCAG AA contrast over the worst background region.
- Reduced motion produces no camera flights or scroll-scrubbed motion.
- No-JS, Save-Data, WebGL failure and map asset failure preserve content and navigation.
- No map gesture captures ordinary page scrolling.
- No focus jumps or unnecessary screen-reader announcements on passive camera changes.
- EN/ES and 1440/390 minimum verification; include a 360px overflow check.

### Data and performance

- Source-currency, stale/unknown price, units and missing fields retain existing semantics.
- Featured content does not duplicate properties unnecessarily; all inventory remains reachable.
- No new mapping stack or unnecessary dependency.
- Offscreen images remain lazy; hidden inventory does not eagerly load every image.
- Exactly one live map and no leaked listeners/instances after repeated navigation.
- First paint does not require map JS/tiles.
- No layout shift introduced by background activation.
- Record before/after HTML, JS, CSS, image and map transfer sizes using equivalent conditions.
- Large inert HTML templates are not automatically “lightweight”; measure their parsing/transfer cost.
- Do not use performance scores from this shared machine as production truth.

### Existing regression coverage

Keep the current full acceptance harness, pricing/data tests and map-route tests. Replace journey-specific tests with content-background tests where their interaction contract is intentionally removed.

Do not weaken checks to get a green result. For each changed expectation, explain which new contract replaces it. Test summaries and exit codes must agree.

Useful starting commands, from the repository root:

```bash
git status --short
git diff --check
node scripts/verify-atlas-local-updates.mjs
node scripts/verify-atlas.mjs http://localhost:4335
```

Build from `front/` with `npm run build`. Do not build or edit source during a Vite-backed browser acceptance run; HMR can invalidate results. Run old journey suites only while their contract still exists; create a focused `verify-atlas-background.mjs` for the replacement.

## 13. Visual review rubric

Reject the implementation if any answer is “no”:

1. Is this visibly a property website before it is visibly a map experience?
2. Can a first-time visitor understand what to click without instructions?
3. Can someone compare useful property facts without opening every property?
4. Is the map a continuous environmental layer rather than a separate product panel?
5. Does background motion agree with the foreground location?
6. Can someone read comfortably while the map is stationary?
7. Does the phone layout feel intentionally designed rather than compressed?
8. Is the futuristic quality coming from spatial continuity and precision rather than clutter?

Automated tests cannot settle these questions. Inspect actual screenshots and recordings, not just DOM assertions.

## 14. Scope boundaries and release safety

- This is shared front-end behaviour, not tenant-specific code.
- No new tenant flags, integration settings, provisioning steps or rollout lists.
- Preserve the existing engine version during a front-only test release.
- Never take an engine version from `current.json` without checking compatibility; the prior test release intentionally pinned `6c68a149f74f`.
- Use existing immutable front-release and disposable test-site tooling if deployment is later authorized.
- Do not publish against customer tenants as a visual experiment.
- Do not print credentials or copy them into the plan, source or test artifacts.
- Do not claim an image, screenshot, test run or deployment exists without producing/verifying it.

## 15. Required final handoff from the coding AI

Provide:

- Files changed and the new ownership of browsing context/camera state.
- What was removed from the old journey.
- Desktop/phone screenshots and a short recording of the complete vertical slice.
- Exact commands run, outcomes and any tests not run.
- Evidence for navigation races, fallback behaviour and idle rendering.
- Known limitations and data gaps.
- Whether changes are uncommitted, committed, pushed or deployed.

Do not call this complete because the camera moves. Call it complete only when content leads naturally, information is easy to scan, and the background follows reliably.
