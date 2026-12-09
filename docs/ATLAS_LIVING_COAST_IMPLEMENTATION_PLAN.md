# Atlas living coast — coding-AI implementation plan

## 1. Assignment and authority

Design and implement a separate candidate for Costa Atlas: an information-rich coastal atlas for discovering and comparing properties, understanding places and developers, and seeing relevant research, updates and environmental conditions together.

This is not a request to add widgets to the existing homepage. Information, its relationships, and the decisions it enables are the design.

The user’s assessment of the existing experience:

> The experience is closer, but not practical enough. A city screen of grey buildings and black dots looks cheap. The intended experience was a dashboard with moving maps and transparency, showing much information at once and browsing properties in an original way.

The user also requires:

- Keep the current baseline intact.
- Do not make the initial experience slower.
- Account for city research, developer research and market news that are not fully connected yet.
- Account for future weather and marine API data: waves, sun, wind and related conditions.
- Work with the existing automated listing ingestion/update pipeline.
- Demonstrate design skill and original thinking, not just technical completeness.

### Authority boundaries

This handoff authorizes isolated implementation, local tests and evidence preparation. It does **not** authorize committing, pushing, publishing, changing live defaults, upgrading the shared dispatcher, provisioning external integrations, spending money, contacting providers or replacing the current site. Obtain explicit authorization for those actions.

The first decision gate is a convincing city-screen prototype, not a fleet deployment or a new backend project. Later phases below are sequenced requirements, not permission to skip approval gates.

The proposed creative direction here is a recommendation, not a claim that the user approved a finished visual design.

### Repository rules

Read `/home/admin/hp-atlas/AGENTS.md` and relevant package instructions before editing. Inspect git status and preserve unrelated work.

Apply the one-app/many-tenants rule:

- The candidate design behaves identically for every tenant using it.
- Tenant variation is identity, isolation or an externally issued mapping only.
- Do not hardcode customer names, town names, coordinates, domains, provider tokens or content in runtime components.
- Costa Atlas/Tulum examples belong in approved seed/test fixtures.
- Do not add per-tenant feature switches, provider URLs, credentials, rollout lists or release steps.
- Design tokens are part of the design, not tenant configuration.
- Provider connections are app-to-app; ingestion and releases are separate concerns.

## 2. Baseline preservation — gate zero

Recorded reference state, to be verified rather than blindly assumed:

- Repository: `/home/admin/hp-atlas`.
- Existing branch: `design/atlas`.
- Recorded baseline commit: `766575e`.
- Recorded test front: `d26e9149e632`.
- Recorded compatible engine: `2ec18d13a7ed`.
- Existing test hostname: `wh-test-adapter-emdash.weareheadless.site`.

Before work:

1. Record current commit, branch, git status, live response front/engine headers and relevant asset versions.
2. If the checkout or live site differs from this reference, document the difference. Never reset it to the recorded state.
3. Make the candidate in a separate worktree/branch from the verified baseline. Keep the original checkout usable. Do not stash or carry unrelated changes without permission.
4. Use a separate local port. Do not replace or restart the baseline preview while comparisons are underway.
5. Keep existing baseline scripts and evidence intact. Add candidate tests rather than weakening old assertions to manufacture success.
6. Do not change `release-front.mjs` defaults or run it merely to obtain a preview: it can change the front assigned to new sites.
7. Do not add a public query-parameter switch or tenant flag to distinguish baseline and candidate. Isolation belongs in the branch/preview deployment.
8. Keep candidate assets versioned and isolated if an approved preview deployment is later used.

Gate zero passes only when the baseline can still be opened, its reference is recorded, candidate traffic is separate, and no shared/live settings changed.

## 3. Definition of success

The candidate must do all of the following:

1. Explain a place at a glance instead of presenting a large anonymous map texture.
2. Keep a useful property shortlist, spatial context and selected information available together.
3. Make comparison and recovery easy: users know what is selected, what filters apply and how to return.
4. Make each information layer spatially and semantically relevant.
5. Look unmistakably like a coastal property intelligence product, not a generic admin dashboard, glassmorphism demonstration or listing portal.
6. Stay fast before the map loads, after it loads and while interacting.
7. Tell the truth about missing, stale, estimated, modelled and sample data.
8. Preserve bilingual access, units/currency integrity, direct links, browser navigation and fallback content.

Passing a build, matching a screenshot, or keeping a pin inside a rectangle is not sufficient.

### Initial delivery scope

The first production-quality slice is the city discovery workspace on the candidate homepage, including selection, shortlist, comparison, contextual information and progressive conditions.

Preserve existing listing/town/pulse/method routes and their content contracts. Integrate links and return context, but do not silently redesign every route or add a CRM, account system, mortgage calculator or recommendation engine.

Full external-provider wiring is a separately gated strand. The workspace must be credible without it and must not imply it already exists.

## 4. Read the existing system before replacing it

Read at least:

- `front/src/designs/atlas/README.md`.
- `front/src/designs/atlas/Shell.astro`, `design.css`, `routes.json`.
- `pages/Home.astro`, `pages/Listings.astro`, `pages/Listing.astro`, `pages/Town.astro`.
- `components/LivingBackground.astro`, `Map.astro`, `Photo.astro`, `Price.astro`, `LocalUpdates.astro`.
- `lib/data.ts`, `model.ts`, `request.ts`, `copy.ts`.
- `lib/discovery.ts`, `discovery-data.ts`, `discovery-state.ts`, `discovery-view.ts`.
- `lib/map-background.ts`, `map-client.ts`, `poi-overlay.ts`.
- `lib/local-updates.ts`, `sea.ts`, `sun.ts`, `local-updates` seed data and marine fixtures.
- `docs/ATLAS_SCROLL_DISCOVERY_IMPLEMENTATION_BRIEF.md`, particularly its status and deliberate deviations.
- `scripts/test-atlas-discovery-view.mjs`, discovery-state tests and all three existing browser verification suites.

Document existing reusable behavior and proposed replacements. Do not assume a module’s name describes its current behavior; older prose may be superseded.

Important findings already known:

- One map already serves the background journey. Preserve that architectural advantage.
- Selection currently uses a 42% reading line, 120 ms dwell and 24 px boundary margin.
- Selection pans at a 2.6 km neighbourhood ground span instead of repeatedly zooming.
- Existing URL keys include `city`, exact `neighbourhood`, `property` and `units`; Spanish routes use `/es`, not `?locale=es`.
- Listings load in bounded pages, with deep links resolving beyond the first page.
- Nearby places need replay when the map becomes ready, not just an early fire-and-forget event.
- There are already local-update parsing and marine/solar rendering primitives. Reuse or reconcile them; do not build competing weather systems.
- Existing local-update examples are sample/archived data, not a connected live news service.
- Solar position is computed locally; it is not a weather observation. Existing location/timezone assumptions must be audited before wider reuse.
- The marine renderer has calm/debug/lagoon fallbacks. Their synthetic numbers must never leak into observed-condition UI.
- Some baseline listing pages intentionally request no map library or tiles. Preserve that property unless a separately approved redesign changes it.

## 5. Creative specification

### 5.1 Visual thesis

**A living coastal atlas: property discovery, local field guide and coastal observatory in one view.**

The map is a spatial index and a representation of place, not a decorative wallpaper. Photography supplies the lived/architectural reality. Research supplies meaning. Conditions supply a restrained sense of time.

At city scale, the screen should communicate the relationship between coast, settlement, vegetation and neighbourhoods. At property scale, it should communicate the selected home, useful alternatives and relevant surroundings.

Do not force the sea into an inland camera composition or invent geography to satisfy the aesthetic.

### 5.2 Starting design system

Create scoped candidate tokens, not scattered CSS literals. The following is a starting palette to test on actual map tiles and photos, not an excuse to ignore contrast:

- Deep coastal ink: `#163C47`.
- Open-water teal: `#247F91`.
- Shallow-water aqua: `#A8D8D2`.
- Vegetation green: `#658574`.
- Mineral surface: `#EDF1ED`.
- Selection coral: `#D85A43`, restricted to selection/action rather than all highlights.

Allow derived accessible shades and neutral text/surface tokens. Avoid the current uniform cream veil, neon “trading terminal” styling and arbitrary rainbow categories.

Typography:

- Audit available local fonts first; reuse suitable existing assets.
- Use a characterful but readable display role sparingly for place identity.
- Use a highly legible sans-serif for browsing and research.
- Use tabular numerals and a restrained utility style for price, timestamps and conditions.
- No additional blocking font request. If a new face is needed, self-host a subset with a fallback and include it in performance budgets.
- Do not render entire panels in tiny uppercase tracking. Utility labels must remain readable at normal browser settings.

The signature is **linked information in geographic context**, not decorative glass.

### 5.3 Surface and transparency rules

- Use selective translucency for navigation, map tools and contextual edges.
- Main reading surfaces need predictable contrast over bright water, dark forest and photography.
- No full-screen animated blur, stacked backdrop filters or large moving shadows.
- Provide an opaque fallback for unsupported filters, forced-colour modes and low-power presentation.
- Transparency must not make text illegible or obscure the selected place.
- Avoid an outer grid of identical cards. Different information deserves different structures: a property row, a source excerpt, a comparison column, a conditions reading.

### 5.4 Map hierarchy

- Coast, water, vegetation, neighbourhoods and principal routes establish identity first.
- Neighbourhood boundaries must come from licensed/verified data. If absent, show names/centres without invented polygons.
- Avoid showing dense extruded buildings at city scale. Use existing geometry selectively at useful close scales; do not increase tile weight merely to add richness.
- Show a restrained number of informative price/name labels; collisions hide labels, not the property itself.
- Selection must win over surrounding labels and remain identifiable without colour alone.
- Do not use marker clusters or price labels that imply every listing has a fresh published price.
- Keep basemap attribution visible and licence-compliant.
- No satellite/aerial imagery by default. An optional future imagery lens needs separate licensing, transfer and performance approval.

## 6. Workspace layout

### 6.1 Desktop, 1280 px and wider

Use a stable working layout under a compact header:

- Shortlist rail, approximately 280–330 px.
- Central map, the largest individual region.
- Context pane, approximately 300–360 px when open.
- Compact conditions/status strip integrated without covering controls.

Choose actual widths using content and screenshots. The map’s exposed region must remain at least 40% of workspace width and 460 px wide at the tested 1280 px layout. At 1440 px target at least 45%.

If those constraints cannot be met, collapse secondary context into a clearly labelled tab/drawer; do not squeeze all three columns into unreadable slivers.

Keep the selected marker clear of panels, attribution and controls. Camera padding must use measured visible geometry, not assumed sidebar widths.

The initial workspace shows:

- Named city/scope and a clear way to change it.
- Active filters and result count.
- Several distinguishable property rows with real photography, price state and essential facts.
- Meaningful geographic context.
- One concise city context summary or honestly absent research state.
- A small conditions summary only when data supports it.

No enormous empty title band, long marketing hero above the tool, or compulsory introductory animation.

### 6.2 Tablet, 768–1279 px

Keep map plus shortlist together where readable. Context opens in an anchored pane or explicit tab; do not overlay the active marker with an unmeasured floating card.

Preserve filter/selection state while panes change. Touch controls must not depend on hover.

### 6.3 Phone, 360–767 px

Use a purpose-designed composition, not shrunken desktop:

- Compact place/filter header.
- Persistent visible map band while browsing properties, initially around the existing 42svh.
- Readable property feed below it.
- Explicit Properties / Place / Conditions views where needed.
- Comparison opens as a dedicated readable sheet/view with a clear close/return.

Validate against short landscape and browser-chrome changes; never assume `100vh` is the available reading height.

One primary reading scroller per mode. If retaining the nested feed, ensure touch users can leave the workspace and reach the rest of the page without a scroll trap. Define and test handoff at both ends.

No stacked bottom sheets with competing scroll regions. An opened dialog must not leave hidden interactive content focusable.

Selection, filters and reading position survive panel changes and orientation changes.

## 7. Browsing and state contract

### 7.1 Explicit state model

Extend the existing pure state module or create a clearly bounded successor. State should represent:

- City and exact neighbourhood scope.
- Property filters and sort.
- Selected property.
- Active information lens/pane.
- Comparison property IDs, maximum three.
- Bounded pagination and per-scope reading position.
- User camera ownership/manual exploration state.
- Locale and units using existing routing/cookie contracts.

Keep transient hover, loading and animation state out of canonical URLs. Do not make map camera coordinates continuously rewrite history.

Define state transitions and source-of-truth ownership before wiring DOM events. UI panes must derive from shared state; they must not independently guess the active property.

### 7.2 Selection

- Clicking a row, map marker or next/previous control selects the same property everywhere.
- Scroll-selection may remain, but is optional enhancement rather than the only route through the experience.
- Explicit actions take priority over passive observers.
- Passive selection must not change focus, open a modal or interrupt a manual map gesture.
- Coalesce rapid scrolling into the final committed selection; no queued camera flights.
- Programmatic scroll must not select intervening rows.
- Abort or ignore stale asynchronous results when selection changes.
- Keep surrounding alternatives visible; selecting a home must not replace the shortlist with a giant dossier.
- Preserve a direct link to full property details and a usable return journey.
- A missing-coordinate property remains selectable and readable, with an honest location note and no invented pin.

### 7.3 Camera

- Have exactly one camera owner and one MapLibre instance on the workspace page.
- Preserve the baseline principle: property-to-property browsing pans at a useful scope scale, not repeated dramatic zooms.
- Fit city/neighbourhood bounds when scope changes; do not frame every unrelated POI as part of the selected home.
- Respect user pan/zoom. While manually exploring, passive selection must not snap the map back.
- Offer an explicit “Return to selection” action when the user moves away.
- A deliberate property click may reframe; document that behavior consistently.
- Reduced motion uses immediate/short non-travelling changes without a ripple.
- Replay current selection, scope, labels and POIs after map initialization or context restoration.
- Outliers and invalid coordinates cannot destroy the camera. Do not silently delete outliers; expose unmapped/off-view counts honestly.

### 7.4 Filters and pagination

- Preserve existing exact neighbourhood semantics, including similarly named catalogue values.
- Display active filter chips, clear-all and counts with clear denominator semantics.
- Filtering updates map inventory and shortlist consistently.
- A selection excluded by a filter must be cleared with an understandable transition, not remain as an invisible “ghost.”
- Preserve the existing page size of eight initially unless measurement justifies a change.
- Detail fetches: active property plus at most one likely next property. Do not fetch full detail for every marker.
- Deep links beyond the first page resolve with bounded traversal and a defined limit, or a supported direct lookup.
- If the bound is reached, provide an honest unresolved state and full-page link; never loop indefinitely.
- No speculative new API endpoint without auditing existing supported content access.

### 7.5 URL and browser behavior

- Existing deep links continue to work.
- Explicit scope, filter and property actions push meaningful history entries.
- Passive scroll-selection replaces state rather than creating dozens of Back steps.
- Back/Forward restores the visible selection, filter, pane and reading position without request loops.
- Canonicalize invalid combinations without losing unrelated supported parameters.
- Respect locale paths and preserve units across relevant navigation.
- Comparison/lens state can use documented versioned query parameters if shareability is useful; validate values and cap URL size.
- No private user data or provider credentials in URLs.

## 8. Information features

### 8.1 Property shortlist

Each row should expose enough to distinguish alternatives without opening it:

- Real cover photograph with reserved dimensions.
- Property name and neighbourhood.
- Price, currency and freshness state.
- Relevant size/bedroom/delivery facts only when published.
- A concise, sourced distinguishing fact when available.
- Selected and compare states.

Do not invent lifestyle tags, ratings, investment scores or travel times. A photograph must not quietly become evidence of delivery status.

Keep primary selection and “add to compare” as distinct accessible actions. Avoid nested buttons/links.

### 8.2 Comparison

- Compare up to three homes in the same session without an account.
- Show a compact persistent compare tray only after the first addition.
- Compare price state, source currency, normalized area where valid, bedrooms, delivery, developer and available relevant facts.
- Surface missing/different-basis values explicitly instead of showing zeros.
- Do not compare expired quotes as if current or mix entry prices with unit-specific prices without labels.
- Preserve shortlist and camera context on close.
- Permit remove, replace and clear; announce the three-home cap.
- Cross-city comparisons must retain each home’s location and must not fit a continent-spanning camera.
- Do not persist personal browsing indefinitely. Session memory is sufficient initially; any storage must be versioned and contain only public IDs/preferences.

### 8.3 Place/research lens

- Show a short sourced place description plus the most relevant research, not an unbounded news feed.
- Every item has title, publisher/source, publication time, geographic scope and source link.
- City content cannot masquerade as neighbourhood content. Broader context may appear only under an explicit “City context” label.
- Selecting research with a genuine geographic relation highlights that relation on the map.
- Research without geometry remains readable without a fabricated polygon.
- Distinguish source quotations, editorial summaries and computed facts.
- No browser-side scraping, request-time AI summarization or invented research.

### 8.4 Developer lens

- Relate the selected property to an explicit developer identifier.
- Show only published developer facts and linked projects.
- Distinguish developer, seller, brokerage and brand; matching names alone is not a reliable join.
- If delivered-project history exists, show source and date, not an unsupported “trusted developer” badge.
- Selecting another project preserves a route back.
- Missing developer information is a truthful absent state, not a synthetic company profile.

### 8.5 Changes/news lens

- Show actual published listing changes and relevant research with timestamps.
- A price change needs comparable before/after values, currency, dates and basis.
- “Newly added” is ingestion/publication status, not proof that a property is newly built.
- “Changed since last visit” requires a documented local reference time. If absent, use an explicit period such as “Last 7 days.”
- No “live” ticker that is merely looping archived content.
- Do not infer appreciation, returns, rental yield or investment advice from asking-price changes.

### 8.6 Reachability

Initial delivery can show published nearby places and explicitly labelled straight-line distances.

“Reachable in 10 minutes,” walking catchments and beach-access claims require a routing/network source. Do not derive them from a radius or straight-line speed assumption. Defer those controls rather than ship misleading ones.

## 9. Weather, marine and sun

### 9.1 Integration boundaries

Render cached published snapshots through the existing content path. No provider request may block HTML, property selection or map readiness.

The normal visitor browser must not call a weather/marine/news provider directly or receive its token.

First audit what the existing pipeline publishes. Adapter work should consume supported datasets. Provider selection, billing, scheduler provisioning and credentials require separate authorization. Do not edit protected pipeline repositories.

If a provider must be selected, document coverage, terms/attribution, rate limits, cost, model resolution and observation/forecast semantics before asking for approval.

### 9.2 Normalized data contract

Reuse existing marine/local-updates contracts where sound. Add a versioned normalized envelope rather than a second incompatible feed:

```ts
type PublishedSnapshot<T> = {
  schemaVersion: number;
  scope: { kind: "city" | "neighbourhood" | "coastal-point"; id: string };
  source: { name: string; url?: string; attribution?: string; licence?: string };
  fetchedAt: string;       // ingestion time, UTC ISO-8601
  issuedAt?: string;      // provider/model issue time
  validAt?: string;       // observation or forecast validity time
  expiresAt: string;      // explicit freshness boundary
  sample: boolean;
  payload: T;
};
```

Use distinct status dimensions:

- Origin: published / sample.
- Freshness: fresh / stale / unavailable.
- Measurement kind: observed / forecast / computed.

One field must not conflate these concepts. Validate at the boundary and return a safe typed result for malformed/unknown schema versions.

Environmental fields are nullable, unit-labelled and finite. Missing is not zero.

Minimum weather fields, when supported: temperature, weather code, wind speed/direction, validity time, location and timezone.

Minimum marine fields, when supported: significant wave height, period, direction convention, offshore sampling point, validity time and forecast/observation status.

Audit the existing `Marine` schema and `SEA_MAX_AGE_HOURS` instead of blindly replacing them. Keep a documented six-hour upper freshness bound for the existing marine summary unless the provider contract requires a shorter one. A future weather feed defaults to a one-hour UI freshness bound unless its documented issuance interval requires otherwise. Forecast validity and model age are separate checks.

### 9.3 Honesty and location

- Label offshore model readings as offshore/modelled; do not imply beach-level measurements.
- Define whether directions mean “from” or “toward”; test cardinal cases.
- Never show ocean wave height as a lagoon reading.
- A fallback calm animation is illustrative, not a measured `0.3 m` condition.
- Stale data shows its last valid time and cannot be described as “now/live.”
- No data: omit the numeric conditions reading and offer a quiet unavailable state where a user explicitly opened Conditions.
- Do not add empty placeholder cards to the initial screen.
- Sample data has a persistent visible “Example data — not connected” label.
- Do not fabricate tides, swimming safety, surf quality, storm warnings or beach access.
- Source dates must not be replaced with the current time during rendering.

### 9.4 Ambient rendering

- Reuse local solar calculations for lighting; distinguish astronomy from weather.
- Resolve coordinates and timezone from supported place data. Do not add town-specific `if` branches.
- Time-of-day appearance must retain readable text and map labels at night.
- Update local clock at minute-level cadence; do not recompute the page every second.
- Marine direction traces stay over relevant water geometry and appear only when useful.
- No full-screen wave shader, particle field, continuous camera drift or autoplay video.
- Stop ambient work when hidden, offscreen or reduced motion is requested.
- Prefer static data-driven rendering. Any continuous effect needs measured justification and a static fallback.

## 10. Data, caching and security

- Continue using the supported `emdash/content-v2` boundary; no direct database access from components.
- Read shared data once per request where the existing bundle supports it.
- Keep large research bodies, histories and galleries out of initial HTML/serialized state.
- Distinguish mapped count, total results and count with usable price data.
- Preserve fresh/stale/expired price behavior and the existing 48-hour FX rule.
- Do not mix sample and real values in one computed summary.
- Aggregations must state sample/basis and exclude invalid comparisons consistently.
- Preserve unknown values; no invented zeros or guessed coordinates/developer joins.
- Validate strings, dates, numeric ranges, geographic IDs and safe HTTPS source URLs.
- Sanitize rich content using the existing renderer; no unsanitized HTML injection.
- Prevent provider URL fetches from becoming SSRF/open proxies; use approved server-side destinations.
- No secrets in browser bundles, fixtures, screenshots, logs, URLs or committed configuration.
- Shared/public caches must not contain session-specific comparison or browsing state.
- Use cache keys including schema, locale, scope and relevant units/data version.
- Collapse duplicate concurrent reads; bounded retry with backoff; no retry storm.
- Serve the last valid snapshot during refresh/failure when permitted, marking freshness honestly.
- Never let a refresh failure replace a good published snapshot with an empty success.
- Missing integrations must not create repeated browser polling or server errors.
- Images use existing responsive transforms, accurate `sizes`, reserved aspect ratios and no duplicate cover download.
- Only the actual likely LCP image receives priority; below-fold images are lazy.
- Any new ingest job must be idempotent, bounded, observable and separate from release. Do not implement it in this front-end strand without approved ownership.

## 11. Loading and runtime architecture

### Initial render

Server-render scope identity, shortlist content, links, price state and a lightweight place/map still. The page must be useful before map JavaScript initializes.

Do not wait for weather, marine, research detail, developer detail or external APIs to return HTML.

Reserve all geometry so late enhancement cannot move the shortlist or map band.

### Enhancement sequence

1. Render HTML/CSS and essential responsive photography.
2. Enable lightweight state, filters and selection.
3. Initialize the existing single map without delaying the primary reading experience.
4. Replay current state once ready.
5. Load only opened detail/lens data; conditions summary may already be cached in HTML.
6. Idle prefetch at most the next likely property, respecting data-saving preferences.

Do not implement every stage as a new framework/island. Reuse the current Astro/lightweight module architecture unless measurement demonstrates a need.

### Runtime constraints

- No new map library, chart framework, animation framework or date library merely for convenience.
- Use existing MapLibre layers, CSS and small SVG where appropriate.
- DOM reads/writes are batched; no layout measurement in an unbounded loop.
- Coalesce camera/label work with animation frames and update only changed state.
- No source-wide `setData` on every animation frame.
- Cancel superseded fetches; cap data and DOM growth for long browsing sessions.
- Remove listeners, observers and timers on teardown.
- WebGL failure/context loss leaves useful HTML and a still, not a blank critical region.

## 12. Accessibility, content and localization

- WCAG 2.2 AA target for new UI, including contrast, keyboard use, focus visibility and target sizing.
- Normal text at least 4.5:1 contrast; large text and meaningful non-text UI at least 3:1.
- Essential touch controls target 44×44 CSS px; smaller visual icons can have larger hit areas.
- All map selections have keyboard-accessible list equivalents.
- No information conveyed only through colour, hover, map position or animation.
- Provide a skip link and meaningful landmarks/headings.
- Dialogs/sheets have accessible names, focus management, Escape behavior and focus restoration.
- Announce explicit selection/filter result changes politely; do not flood live regions during passive scrolling.
- Async loading/error/empty states must be understandable with a screen reader.
- Respect reduced motion, zoom, text enlargement, forced colours and data-saving preferences where exposed.
- Validate at 200% text zoom and 320 CSS px reflow.
- EN and ES have complete interface copy in the existing copy system; no hardcoded English controls.
- Spanish route detection uses `/es`; preserve source language for factual content under existing translation rules.
- Do not synthesize translations or introduce untranslated prose placeholders.
- Format dates/numbers/units by locale without altering source facts.
- Keep accessible attribution/source links and indicate external links appropriately.
- No-JS retains property links, published facts and useful navigation. Client-only comparison may degrade to an explanation, not dead buttons.

## 13. Performance acceptance methodology

“No regression” is a measured gate, not a claim based on bundle size or a Lighthouse score.

### 13.1 Establish the reference

Before candidate changes, measure baseline from the preserved revision using a frozen data snapshot where possible.

Use the same route, content, viewport, device class, cache state, network profile and compatible engine for comparisons. Record browser/version and measurement origin.

Required workloads:

- Initial homepage/city entry.
- Direct property deep link.
- Open Place/Conditions/Developer detail.
- Select ten properties rapidly.
- Filter and restore with Back.
- Compare three homes.
- Long browse and return to the initial scope.

Measure:

- TTFB, FCP, LCP and CLS.
- Main-thread long tasks and interaction latency.
- HTML, CSS, JS, font, image and map transferred bytes separately.
- Request counts before LCP and before stable map readiness.
- Time to useful HTML and time to usable live map, separately.
- Number of map instances/WebGL contexts and data fetches.

Use at least five interleaved baseline/candidate runs per representative cold/warm case; report medians and the slowest run, not a selected best result. Repeat noisy comparisons. Do not run builds or other heavy tests during timings.

This shared machine is unsuitable for authoritative mobile TBT or scores. Use a stable external runner, PSI against approved reachable previews, or a controlled real device. Local browser timing remains diagnostic and must be labelled as such.

### 13.2 Hard gates

- No new blocking third-party API call or blocking font request.
- Initial compressed HTML+CSS+JS+fonts and pre-LCP request count must not exceed the measured baseline.
- Initial visible images and map transfer must be at or below the matched baseline; optional detail transfers are measured separately.
- Candidate median LCP, FCP, TTFB and map-ready time must not regress. Differences within the larger of 100 ms or 5% are a **measurement uncertainty band**, not permission for added delay; repeat before deciding.
- A repeatable regression outside that band blocks acceptance.
- Target mobile LCP ≤2.5 s under the agreed controlled profile. If baseline already fails, candidate must improve it and report remaining failure; do not claim the absolute gate passed.
- CLS target 0; reject any run above 0.05 or a repeatable increase relative to baseline.
- Controlled representative interaction latency target ≤200 ms; do not label a small synthetic sample as field INP.
- Local click/keyboard selection feedback target ≤100 ms before any network-dependent detail arrives.
- No new repeatable interaction long task >50 ms attributable to candidate code; investigate and eliminate or explicitly document a blocking exception for review.
- Exactly one workspace map instance. No map library/tiles newly introduced on routes that previously avoided them.
- No persistent ambient animation work while the page is hidden.
- Cached weather/research unavailable must have no measurable effect on initial critical path.

If the richer design exceeds a budget, remove weight or defer secondary work. Do not silently relax budgets or hide a regression behind a higher aggregate score.

### 13.3 Runtime soak

Browse at least 50 selections, 20 filter changes, 10 pane cycles, three comparison cycles and repeated Back/Forward transitions.

After garbage collection in a controlled diagnostic run, check for detached nodes, retained maps, increasing listeners/timers and unbounded detail caches. Retained heap after equivalent settled states should not grow more than 10% across repeated identical cycles; investigate outliers with retained-object evidence.

Capture a trace demonstrating responsive scrolling and no constant source updates while idle.

## 14. Validation fixtures and test matrix

Keep fixtures local/test-only and clearly labelled. Production rendering must not import them as a fallback.

Required data cases:

- Dense coastal city, sparse city, inland/lagoon place.
- City with and without trustworthy neighbourhood geometry.
- Similar neighbourhood names that must not be merged.
- Property beyond the first results page.
- Missing coordinates, invalid coordinates and distant outlier.
- Fresh/stale/expired/no price; stale FX; mixed source currencies.
- Missing image, very long title, missing developer, duplicate developer display names.
- No research; city-only research while neighbourhood selected; old research; unsafe URL.
- Fresh/stale/missing/malformed weather and marine snapshots.
- Forecast vs observed, offshore vs lagoon, unit conversion and direction cardinal cases.
- Sample data, unknown schema version, future/invalid timestamps.
- Slow response, rejected response, selection changed before response completes.
- Empty filters and catalogue growth after initial load.

Required presentation matrix:

- EN and ES.
- 1440×900 desktop, 1280×800 desktop, 1024×768 tablet.
- 768×1024 portrait tablet.
- 390×844 phone, 360×740 phone, 320 CSS px reflow.
- Short landscape phone and orientation change.
- Current Chromium, Firefox and Safari/WebKit; a real iOS Safari smoke test before release approval.
- Mouse, keyboard and touch.
- Normal/reduced motion, normal/data-saving, JS/no-JS, WebGL available/unavailable.
- Dawn/day/night controlled clocks.
- Cold/warm cache and slow/mobile network.

Do not run every expensive test for every cross-product combination. Cover all dimensions with documented representative combinations and run core selection/navigation/reading in every browser and locale.

## 15. Automated test requirements

### Pure tests

Add tests for:

- State transitions, filter invalidation, URL parse/serialize and history intent.
- Compare cap, deduplication, missing IDs and currency/basis handling.
- Manual camera ownership vs passive selection.
- Snapshot validation, stale boundaries, timezone formatting and future timestamps.
- Direction conventions, conversions and null handling.
- Research scope matching and developer ID relations.
- Price/FX behavior using existing model tests where available.

### Component/data tests

- SSR has useful content without provider calls.
- Sample/stale labels are correctly present and fresh/live claims absent where inappropriate.
- Missing fields do not produce fabricated values or misleading empty cards.
- Unsafe source URLs/rich content are rejected or safely rendered.
- Bilingual controls and long content fit.
- Full research/detail bodies are absent from initial serialized payload.

### Browser tests

- Test real pointer clicks on visible map pins, not only synthetic custom events.
- Test selection by row and keyboard, then assert matching map/UI/URL state.
- Test scroll-selection coalescing and no intermediate flights on explicit jumps.
- Test manual map exploration and explicit return.
- Test context pane opening without hiding selection.
- Test compare add/remove/cap/close/restore.
- Test scope/filter changes, empty results and selection invalidation.
- Test direct links, reload and Back/Forward beyond the first page.
- Test rejected/late fetches and map-ready replay.
- Test phone feed escape/handoff and no scroll trap.
- Test focus handling, no-JS and WebGL failure.
- Assert no horizontal overflow, console exceptions, unhandled rejections or unexpected 4xx/5xx.
- Assert no direct external provider requests.

Run the existing pure state/view tests and:

```bash
node scripts/verify-atlas-discovery.mjs <baseline-or-candidate-origin>
node scripts/verify-atlas-background.mjs <baseline-or-candidate-origin>
node scripts/verify-atlas.mjs <baseline-or-candidate-origin>
```

Baseline tests must still pass against the baseline. For the candidate, keep invariants and add new layout-specific assertions in separate suites. Where an old layout assertion is intentionally obsolete, document its replacement; do not weaken it globally.

Use a package build and `git diff --check`. Run the supported typecheck/lint commands discovered in the package. If pre-existing type errors remain, list them separately with baseline proof; a successful build is not evidence that types pass.

## 16. Visual and practical acceptance gates

### Visual evidence

Capture baseline and candidate with matched data, camera/scope, locale, viewport and controlled time. Include city overview, selected home, Place, Conditions, comparison, phone and night.

Inspect rendered screenshots, not just DOM geometry.

Known capture hazard: headless Chromium full-viewport emulated-phone screenshots can omit the WebGL canvas. Use a headed browser and a partial-height map clip as cross-checks before diagnosing a blank map.

Known compositing hazard: a phone feed background previously painted over the map band. Preserve the sibling/pseudo-element paper technique or prove the replacement in full-frame headed captures and real touch browsing.

### Visual pass criteria

- City overview visibly explains geography and neighbourhood identity; grey extrusions do not dominate.
- Properties are distinguishable by photography and facts, not just dots.
- The map remains the largest individual desktop region.
- Selection is obvious in both shortlist and map, without relying on coral alone.
- Panels have a clear reading hierarchy, not a collection of identical glass cards.
- All labels, prices, sources and touch targets are legible.
- No clipped prices, intersecting important labels, truncated essential facts or hidden attribution.
- Day/night/transparency combinations maintain contrast.
- Conditions feel integrated and restrained, not like unrelated dashboard widgets.
- No invented coastline, neighbourhood boundary or fabricated data used to make the screen look rich.
- Sparse/missing data still produces a deliberate, useful composition.

### Task-based practical pass criteria

Have a reviewer unfamiliar with the implementation attempt:

1. Identify the active place, result count and selected home.
2. Find two alternatives and compare them without losing context.
3. Open place research and identify its source, date and scope.
4. Identify the developer and another linked project, when data supports it.
5. Distinguish a current quote from an expired one.
6. Explain whether displayed marine conditions are observed/modelled, where and when.
7. Pan the map, then return to the selected home.
8. Change filters, use Back and recover the previous view.
9. Complete the same core property journey on a phone.

Each task must have an obvious discoverable path without implementation coaching. Record completion, confusion and failures. Missing underlying data is not a task failure if the interface states that honestly; pretending the task succeeded with sample facts is a failure.

The user must review the visual prototype before broad implementation, and must approve the finished candidate before baseline replacement. Automated success cannot substitute for that approval.

## 17. Implementation phases and stop gates

### Phase A — inventory and baseline evidence

Deliver:

- Verified baseline manifest and isolated candidate setup.
- Existing data/integration audit: connected, available-but-unused, sample, missing.
- Baseline screenshots, performance measurements and route/test results.
- State ownership and module-boundary proposal.

Stop if isolation is unsafe, data assumptions are contradictory or baseline cannot be reproduced. Resolve evidence gaps before aesthetic work.

### Phase B — one convincing city-screen prototype

Build one complete composition using real inventory/photos, the existing map and approved sample fixtures only for unwired information.

Include desktop and phone; city overview, selected home, context and compare state. It can use fixture adapters but must exercise real layout and interaction, not be a static marketing image.

Do not wire providers or alter ingestion yet. Keep example labels visible.

Deliver screenshots, working preview, design tokens, interaction notes and an initial weight/performance comparison.

**Stop for user visual review.** If it still reads as grey buildings plus panels, revise the visual thesis here rather than “finishing” backend work first.

### Phase C — production browsing core

After direction approval, implement shared state, shortlist, map selection/camera ownership, filters, history, comparison, responsive panes and fallback behavior.

Deliver pure/browser tests and a task-based review. Do not expand into unrelated routes.

### Phase D — published information adapters

Connect supported existing content for place research, developer relations and listing changes. Add schema validation, safe scope matching, source/freshness UI and bounded detail loading.

Where upstream fields do not exist, document the required contract and preserve honest absent states. Do not patch a protected pipeline to unblock the demo.

### Phase E — conditions

Reuse marine/solar primitives; add cached weather adapter where a published feed exists.

For unwired providers, deliver a provider/ingestion proposal and contract tests, not a fake live integration. Credentials and scheduled ingestion wait for explicit authorization.

Validate geographic sampling, direction, units, freshness, forecast semantics, failure behavior and reduced-motion rendering.

### Phase F — hardening and candidate acceptance

Run the full test matrix, visual review, real-device smoke tests, controlled performance comparison and runtime soak. Fix failures rather than weakening gates.

Produce a concise evidence report with every gate marked PASS / FAIL / BLOCKED and links to artifacts. BLOCKED is not PASS.

### Phase G — optional approved preview/replacement

Only after explicit permission:

- Use the supported isolated preview release lane.
- Keep baseline assets/revision available.
- Pair front with a verified compatible engine; recorded baseline engine compatibility is historical evidence, not an instruction to deploy an old engine blindly.
- Do not modify the shared dispatcher to host design assets.
- Do not run fleet changes as a design preview or test on a customer tenant.
- If changing shared platform release behavior, prove it on a disposable tenant.
- Measure remotely after deployment and verify live headers/assets/routes in both locales.
- Replacement of the baseline requires separate user approval of design and performance evidence.

Do not describe a candidate as shipped while approval or external integration gates remain open.

## 18. Suggested implementation boundaries

These names are suggestions, not a mandate to duplicate existing working modules:

- Pure workspace state/reducer and URL serialization.
- Workspace composition in Astro with SSR shortlist and context.
- Small client controller applying state to views.
- Existing map owner extended with an explicit camera-ownership contract.
- Shared measured exposed-map geometry utility.
- Reusable comparison model/presentation.
- Validated published research/developer/conditions adapters.
- Existing copy, price, image and source-rendering primitives.
- Scoped design token/layout styles.

Do not grow `map-client.ts` into the owner of comparison, research fetching and all business logic. Do not create two controllers that both move the camera.

Keep data adapters testable without DOM/MapLibre and state logic testable without network.

## 19. Observability and failure handling

- Use bounded diagnostic events for data-ready/map-ready, selection commits, failed detail loads and cache status in development/test.
- No personal browsing telemetry or new external analytics vendor without approval.
- Distinguish optional-data failure from application failure.
- Error UI offers retry only where a user action can help; retries are bounded.
- Keep useful previous content during selection/detail loading without mislabelling it as the new property.
- A detail response must be associated with its requested scope/ID before rendering.
- Do not spam logs for ordinary missing optional datasets.
- Include enough artifact metadata to reproduce tests without exposing credentials.

## 20. Handoff checklist and final report

The coding AI’s final report must include:

- What was implemented and what remains sample/unwired.
- Exact isolated branch/worktree/preview location and changed file list.
- Confirmation that baseline checkout/live settings/defaults were not changed.
- Visual artifacts for EN/ES desktop/phone and key information states.
- Tests run, commands, observed results and known baseline failures.
- Performance baseline/candidate comparison including raw runs, cache/network profile, bytes and methodology.
- Accessibility/browser/real-device coverage and any gaps.
- Source/licence/provider assumptions.
- Data contracts requiring upstream work and their owner/approval boundary.
- Every validation gate: PASS, FAIL or BLOCKED.
- No claim of readiness while hard gates fail.
- A clear rollback/reference procedure for any explicitly authorized later deployment.

### Immediate reject conditions

Reject the candidate if any of these are true:

- Baseline was overwritten, released by accident or made inaccessible.
- A new external API blocks initial render.
- Sample/weather fallback numbers appear as actual current conditions.
- The primary city screen is still mostly anonymous grey buildings and dots.
- Selection removes the alternatives needed to compare.
- Manual map exploration fights passive camera updates.
- Phone reading traps scrolling or hides the selected place under a sheet.
- Freshness, source, currency or geographic scope is misleading.
- Initial loading has a repeatable regression.
- The implementation requires tenant-specific logic or a per-tenant integration/release step.
- Only synthetic events were used to “prove” pin interaction.
- The only evidence is a green build or aggregate performance score.

The result should make the coast, the homes and the information feel like one product. Richness comes from useful relationships and deliberate composition—not heavier rendering, more panels or claims the data cannot support.
