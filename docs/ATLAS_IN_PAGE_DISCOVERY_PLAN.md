# Atlas: neighbourhood and property discovery without leaving home

> **Next revision:** `ATLAS_DISCOVERY_UX_REVISION_PLAN.md` is the authoritative coding-agent
> brief for the user's UX corrections. It supersedes this document's large-card active layout,
> secondary-only quick view, title/image full-page navigation, and implicit POI presentation.
> This document records the implemented first iteration and its original constraints.

## Assignment

Extend the existing content-first homepage, not replace it with a map application.

User requirements:

- Clicking a homepage neighbourhood brings the background closer to that neighbourhood.
- Clicking a listing connects the listing visually to its map pin and reveals advanced information in place.
- Show nearby POIs where the data supports it.
- Visitors can browse neighbourhoods and listings without leaving the homepage.
- Retain an explicit link to the full listing on its own page.
- Explore more transparency to connect information with geography.

This is an implementation brief, not deployment authorization. Read current `AGENTS.md` and inspect the checkout before editing. Preserve unrelated changes. This plan extends `ATLAS_CONTENT_FIRST_IMPLEMENTATION_PLAN.md`; it does not reinstate its rejected journey controls.

## Status

Implemented on the homepage: neighbourhood selection, in-page inventory with honest paging, the property inspector, the desktop connector, nearby places, URL/history, the single camera owner with restrained choreography, and the bounded `/api/atlas.json` read. The implemented contract is documented in `front/src/designs/atlas/README.md` ("Browsing a city in place"). Verified by `scripts/verify-atlas-discovery.mjs`, `scripts/test-atlas-discovery-state.mjs`, the focused background suite and the full harness.

## 1. Non-negotiable hierarchy

Content remains the interface. The map explains location.

- Keep the normal homepage, city blocks and comparable property cards.
- No journey/explore/resume modes.
- No mandatory map interaction or hover-only facts.
- No navigation that waits for camera travel.
- The site must remain useful if the map never loads.
- No geolocation permission: location means browsing context.

## 2. Interaction contract

### Neighbourhood selection

1. Activate an existing neighbourhood link inside a city block.
2. Keep the visitor in that city block on the homepage.
3. Show a clear selected neighbourhood and its actual matching inventory/count.
4. Fit the background to its valid coordinates, closer than the city.
5. Remove unrelated property dots **and clusters** from the map source.
6. Provide “All neighbourhoods” to restore the city's inventory and framing.

Match exact catalogue names, including accents and punctuation. Do not merge similar spellings or invent boundaries.

The current homepage features only a subset of neighbourhood links and four property cards. Once investigating a neighbourhood, expose its full inventory through honest pagination or a “Show more” action with counts. Do not silently retain four cards and imply that they are all the results.

Unknown neighbourhoods remain available in city inventory with an explicit label; do not assign them to a named neighbourhood.

### Listing selection

1. Activate a dedicated “Quick view” action on a card.
2. Show an in-page property inspector associated with that city block.
3. Focus and highlight the property's actual pin.
4. Once framed, draw one restrained connector between the selected content and pin, where feasible.
5. Reveal available property details and optional nearby POIs.

Keep the card's name/full-details link as an ordinary link to the property page. Distinguish quick view and navigation explicitly; do not nest a button inside a card-wide anchor.

The inspector is an expansion of the page, not a full-screen modal or a second app. Only one property inspector is open at a time.

### Close, next and return

- Closing the inspector returns to its neighbourhood/city context without losing filters, loaded results or the originating card.
- Restore keyboard focus to the quick-view action when appropriate.
- Previous/next uses the current filtered inventory in a stable, documented order.
- Show position, e.g. “3 of 20”; unlocated properties are included.
- At list endpoints disable the corresponding action; do not silently wrap.
- Selecting another neighbourhood clears an incompatible selected property.
- Leaving the city block clears its active inspector/POIs/connector and lets normal scroll context take over. Retain that block's filter for return.
- Passive scrolling does not repeatedly write browser history.

## 3. Inspector information

Audit `lib/model.ts`, property detail rendering and actual bundle data before deciding fields.

First layer:

- Name, exact city/neighbourhood and main photograph.
- Canonical price display, currency, freshness/date semantics.
- Bedrooms, area and delivery/status.
- Clear “Full property details” link.

Additional information, only when supplied:

- More photographs, property types, available size/bedroom ranges.
- Description excerpt with a clear way to read the full description.
- Amenities and available property specifications.
- Price provenance/history or source date using existing public presentation rules.
- Nearby places, distances and provenance.

Reuse formatters and shared detail components where possible. Do not duplicate price/freshness logic. Inspect whether raw source links/documents are intentionally excluded from the public design before exposing them.

Unknown values stay unknown. Do not invent yields, travel times, neighbourhood characteristics, availability or price freshness. An empty field is not a reason to fabricate content.

## 4. Visual connection to the pin

### Desired effect

On desktop, the selected inspector and selected pin read as one spatial object: restrained coral emphasis, a thin connector, readable content.

Implementation:

- Frame the pin in a real visible map region beside the foreground content.
- Use MapLibre `project()` for the endpoint, not geographic-to-CSS guesses.
- Render one SVG path above the background but below foreground controls.
- Its start attaches to a stable visible edge/anchor on the inspector.
- Use a quiet curve or elbow, not animated beams, particles or continuous pulses.
- Reveal once after camera settling; dismiss or update on selection.
- It must not intercept pointer events or enter the accessibility tree.

### Occlusion and lifecycle

- Measure actual content/header rectangles; do not hardcode one viewport's offsets.
- Recompute on camera movement, scroll, resize and inspector size changes.
- Schedule at most one geometry update per animation frame, only while dirty.
- No perpetual RAF loop and no idle MapLibre repaint loop.
- Hide the connector if its anchor or pin is offscreen, obscured or outside the map.
- Do not draw a line through text/buttons to satisfy an effect.
- During travel it may remain hidden until geometry becomes meaningful.
- Correctly account for the sticky map container's offset and clipping.

### Phone adaptation

Do not require a desktop connector on a narrow screen.

- Keep the inspector in normal document flow, not a fixed bottom sheet.
- Frame a useful map region above/near it only where that does not introduce artificial blank space.
- Where the pin is genuinely visible, use the connector.
- Otherwise use matching small location markers in inspector and map, plus explicit place text. Never imply an invisible line establishes a useful connection.
- Keep the full-details action visible and easy to tap.

Missing coordinates: show “Map location not supplied,” retain content and broader area context, and draw no precise pin, connector or property-centred POI radius.

## 5. POIs: useful and optional

Reuse existing POI layers and property nearby data; inspect `lib/explorer.ts`, `lib/poi-overlay.ts`, `lib/data.ts`, and the dedicated map route before adding code.

- Fetch a required town layer only after selection, if not already available.
- Cache and deduplicate requests; do not fetch per card or prefetch every town.
- Cancel or disregard stale responses after a newer selection.
- Use a small number of useful, existing categories with readable names.
- Show a bounded nearby list with a route to more if available; disclose any displayed limit.
- Distances must use actual coordinates/metrics and say straight-line where appropriate.
- Do not label straight-line distance as walking time.
- Exclude invalid coordinates; avoid duplicate places.
- Explain coverage/provenance with the existing attribution/date conventions.
- No data means “Nearby information unavailable,” not “No amenities nearby.”
- Keep property markers visually distinct from POIs; selected property remains the main spatial anchor.
- Remove stale POIs when the property changes or the inspector closes.
- POIs never block inspector rendering or property navigation.

No new provider, API key, live research integration or third-party mapping stack.

## 6. More transparency, selectively

Keep the Atlas palette and type system.

- Increase transparency in inspector margins, section chrome and secondary surfaces.
- Retain strong reading surfaces behind prices, body copy and controls.
- Use localized scrims; do not blur the entire viewport.
- Keep photographs crisp.
- Use coral primarily to connect selected content, pin and optional category focus.
- Check contrast over detailed roads, vegetation and water, not just a quiet screenshot.
- Avoid simultaneous stacks of glass cards, map labels and POI chips behind the same text.

The visual acceptance criterion is **a clearer relationship**, not a lower opacity number.

## 7. Architecture: extend the single camera owner

Current starting points:

- `pages/Home.astro`: city blocks, neighbourhood links and featured cards.
- `components/PropertyCard.astro`: add a distinct quick-view action without breaking links.
- `components/LivingBackground.astro`: one existing background instance.
- `lib/map-background.ts`: current scroll context/camera ownership.
- `lib/map-client.ts`: source scoping, selected highlighting and camera adapter.
- `lib/model.ts`: authoritative shapes/formatters.
- `scripts/verify-atlas-background.mjs`: baseline coverage.

Suggested separation:

1. Pure selection reducer/context resolver.
2. Homepage discovery controller and progressive enhancement.
3. Reusable inspector rendering.
4. Map adapter for focus/scope/selection/POIs.
5. Connector geometry/lifecycle.

Reuse existing equivalents rather than imposing filenames.

### State contract

Track city identity, exact neighbourhood or null, selected listing or null, stable result order, pagination, and a monotonically increasing selection generation.

Resolve effective context in one place:

1. An explicit valid selection inside the actively browsed city block.
2. Otherwise the ordinary scroll-derived city/coast context.

Normal scrolling *within* selected results must not repeatedly fly back to the city. Leaving that city's content releases its active spatial context. Returning can restore its filter without automatically reopening a closed inspector.

Separate state from effects. URL, content, source scope and camera must agree on the same resolved selection.

### Audit and fix current controller pitfalls

The present `map-background.ts` calls `apply()` on every scroll frame even for the same active target. Prevent repeated same-target camera requests.

Its source-cache key contains town/slugs but not selected property. Include selection identity so highlighting changes even when the visible result set is unchanged.

Continue updating context even when reduced motion/Save-Data disables the map: inspector browsing and URL state must not depend on map activation.

Do not add a competing camera listener in the inspector. Extend the existing owner with explicit selection precedence and newer-request cancellation.

### Asynchronous safety

- Latest selection wins before/during map activation.
- Map travel, detail responses and POI responses carry generation/request identity.
- Old completions cannot overwrite newer content, framing or overlays.
- Repeated activation creates at most one map.
- Close/route teardown removes listeners, observers, SVG, pending work and overlays.
- Resize recomputes framing without changing semantic selection.

## 8. Cinematic camera choreography

The user approved cinematic effects **between meaningful zoom/selection changes**. Implement this as a restrained extension of the single camera owner, not a separate journey or a second animation system.

### Direction

The camera establishes where the reader is, approaches the selected place, then settles so the information can be read. Motion is punctuation, not the experience itself.

- City → neighbourhood: a gentle approach with a small tilt change, making the transition from a wider place to a more intimate one legible.
- Neighbourhood → property: a short approach with subtle lateral movement, settling with the selected pin in the visible space beside the inspector.
- Property → nearby property: a direct, short glide; preserve orientation rather than replaying an establishing shot.
- Close property → neighbourhood: a modest retreat to the previous area framing.
- City → another city: a slightly wider geographical travel may be appropriate, but never a globe-scale detour.
- Passive scrolling: retain the existing quiet context-following behaviour. Do not replay cinematic sequences for every section boundary.

### Timing and restraint

Treat these as tuning ranges, not fixed durations for every distance:

- Neighbourhood approach: approximately 700–1,100ms.
- Property approach: approximately 450–800ms.
- Nearby property changes: approximately 300–600ms.
- Longer city travel: approximately 900–1,400ms.

Keep bearing changes small, normally within 8–12 degrees, and pitch changes subtle, normally within 4–8 degrees from the established view. These are upper design guides, not obligatory motion. If a direct transition is clearer, use it.

No full rotations, dramatic overshoots, elastic easing, repeated zoom-outs, artificial loops, autonomous orbit or camera movement on hover. Do not add a pause or resume control.

### How to implement it

- First compute the truthful final target and usable framing from real coordinates, map dimensions and foreground occlusion.
- Derive an optional modest approach from current camera state, target distance and transition type.
- Use the existing MapLibre camera facilities through the one controller; reuse GSAP only if it is genuinely needed for coordinated phases. Do not run competing MapLibre flights and GSAP camera tweens.
- Prefer one continuous ease/flight. Use two phases only where a real visual review shows that they improve geographical understanding.
- Any lateral shift must come from measured framing/padding/offset, not fake property coordinates.
- Do not force a fixed bearing if it puts the pin behind content or makes neighbouring selections disorienting.
- Keep framing within existing zoom/pitch limits and available map coverage; do not expose unloaded space just for a cinematic arc.
- Do not require new terrain, imagery, tile providers, dependencies or a rendering loop for this effect.

### Sequence with the content and connector

1. Update selected content, URL and result state immediately.
2. Clear stale connector/POIs/highlighting and establish the new selected marker.
3. Travel towards the resolved target without moving or blocking the page.
4. Once the final camera and inspector layout are settled, reveal the connector and available nearby context.

Data may finish before or after travel. The inspector must never wait for choreography, and a failed animation must not leave an indefinite loading state. Use the current selection generation to decide whether a completion may reveal anything.

### Interruption and fallback

- A new selection stops the old choreography and travels from the actual current camera state to the latest target.
- Old completion callbacks cannot reveal an old connector, restore an old camera or overwrite new POIs.
- Leaving the city block, closing the inspector or route teardown cancels its obsolete phases.
- Back/Forward restores context without forcing a long replay.
- Resize preserves the semantic target and recomputes framing; do not restart a cinematic sequence.
- Reduced motion means instant framing or the existing still fallback, with no tilt/zoom animation and no animated connector reveal.
- Save-Data/WebGL/map failure retain content-first browsing. Cinematic motion is always optional enhancement.

### Additional acceptance evidence

Record city → neighbourhood → property → next property → close on desktop and phone. Verify:

- Content is available before travel completes.
- The arrival leaves the actual selected pin visible where the layout permits it.
- A rapid A → B → C sequence finishes only at C, with C's connector and POIs.
- Close/scroll-away during travel leaves no delayed reveal or camera snap-back.
- Returning to an already-selected target does not replay the sequence.
- No camera or connector animation continues while idle.
- Motion feels spatially coherent, restrained and comfortable; reject it if it distracts from reading.

## 9. URL, history and accessibility

Use a documented homepage state convention, for example:

`/?city=<slug>&neighbourhood=<exact encoded name>&property=<slug>#place-<city>`

Finalize names after auditing existing query contracts; preserve locale/units and unrelated recognized parameters.

- Explicit meaningful selections update history; Back/Forward restores inspector/filter/context without full reload where enhanced.
- Parse and validate on first request and `popstate`.
- Invalid/deleted/mismatched selections degrade to the nearest valid context with an honest empty/error state.
- Share/reload restores the selected place/property.
- Neighbourhood links retain a functional server-rendered destination without JS.
- Quick view must have a usable no-JS fallback, such as an ordinary selected-state URL or the full property page.
- Ctrl/Cmd-click on navigation links still works normally.
- Use `aria-expanded`/`aria-controls` for inspector actions, a labelled region, visible focus and restrained live announcements for explicit results changes.
- Passive map motion must not continually announce itself.
- Escape closes an inspector only when focus is in its interaction context; do not globally hijack typing.

## 10. Data delivery and performance

Do not put the complete catalogue and every property's full details into hidden homepage templates. The last rewrite reduced homepage HTML from roughly 866 KB to 180 KB; preserve that improvement.

Audit existing content-v2/public data paths first. Reuse server rendering or a bounded same-origin public detail endpoint if needed. Never expose CMS credentials or unrestricted backend responses.

If a new endpoint is necessary, document its public field allowlist, validation, caching, limits and tenant isolation, and keep it generic.

- Initial homepage loads only its normal visible content.
- Selection loads only relevant inventory/details/POI data.
- Paginate large result sets.
- Cache details within the current session without stale-response races.
- Only chosen/visible photographs load eagerly.
- Existing still-first, map-failure, no-JS, reduced-motion and Save-Data behaviour survives.

## 11. Implementation sequence

### A. Audit and interaction skeleton

Confirm real data availability and route/query contracts. Build selection state and in-page neighbourhood filtering with map disabled. Establish missing/empty/loading/error states.

### B. One complete vertical slice

Use a real city and exact neighbourhood:

`City → neighbourhood → results → quick view → another property → close → all neighbourhoods`

Add map framing, scoped source and one selected pin through the existing controller.

### C. Inspector and connector

Add real advanced details, the explicit full-page link, desktop connector and honest phone alternative. Add the restrained camera choreography from section 8 through the existing camera owner. Inspect desktop/phone screenshots and a short interaction recording before expanding.

### D. POIs and history

Add available nearby context, caching and race handling. Prove share/reload/Back/Forward and keyboard use.

### E. Generalize and verify

Apply to all catalogue cities identically, both locales. Keep full inventory accessible. No per-tenant flags, special-city logic or customer-specific release steps.

Do not edit/build during a Vite-backed acceptance run. Do not publish or push without authorization.

## 12. Acceptance checklist

Functional:

- Homepage neighbourhood selection stays on home, shows exact results and closer map framing.
- Unrelated dots/clusters disappear; “All neighbourhoods” restores city scope.
- Quick view reveals advanced information without navigation.
- Full-details link still opens the canonical listing page.
- Close/next/previous preserve neighbourhood and stable order.
- Unlocated properties remain browseable with honest map states.
- Fast A → B → C selection ends with C in content, pin, POIs and URL.
- Same-neighbourhood property changes update the highlighted pin.
- Scrolling within results does not restart camera travel; leaving the block restores normal scroll context.
- Deep links, reload, Back/Forward, invalid state and Ctrl/Cmd-click behave correctly.

Spatial and visual:

- Connector endpoints match the selected inspector and projected pin after travel/scroll/resize.
- No connector crosses readable content or points to an occluded/offscreen pin.
- Only one inspector/connector/selected marker is active.
- POI scope, distances and provenance are correct; absent coverage is not misrepresented.
- Transparent surfaces retain contrast and content dominance.
- Phone browsing stays in document flow with no sideways overflow or map-gesture capture.

Reliability:

- EN/ES, desktop 1440px and phone 390/360px.
- Keyboard, focus restoration and explicit selection announcements.
- Reduced motion, Save-Data, no JS, failed map/detail/POI requests.
- One map instance; no leaked listeners or idle render/connector loop.
- Measure initial HTML/JS/image/map bytes against the current baseline.
- Build, diff check, existing full 52-run harness and focused background/discovery suites.
- Add pure tests for reducer, context precedence, URL validation and stale-response rejection.

Do not weaken tests to hide a regression. Report exactly what ran and what remains untested.

## 13. Deliverables

Provide the local implementation, updated documentation, focused tests and evidence:

- Desktop/phone screenshots of city, selected neighbourhood and inspector.
- Short recording of selection → camera → connector → next property → close.
- Test commands/results and performance comparison.
- Remaining data gaps and any deliberate mobile differences.
- Explicit commit/push/deploy status.

Do not call this successful merely because a line reaches a pin. It succeeds when people can understand the property, its neighbourhood and nearby places without losing their browsing position.
