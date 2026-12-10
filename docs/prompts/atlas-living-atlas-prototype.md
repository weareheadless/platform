# Draft assignment — living atlas local prototype

**Not an execution instruction until the user separately asks a coding AI to implement.**
No deployment, spending, integration provisioning or town-plate fleet regeneration.

## Outcome

Read repository `AGENTS.md` and `docs/ATLAS_IMMERSIVE_EXPERIENCE_PLAN.md`, beginning with
“Current design brief — living atlas, resource-first.” It is the authoritative specification;
historical compact-rail/art-pass recommendations do not override it.

Deliver a visibly different desktop/phone **local** prototype of `/explore` and
`/es/explore`: a full-screen map that progressively becomes an information-rich experience,
not a dashboard with a map in the middle. The user rejected the last art-only change:
“I can barely see a difference.”

The experience starts with far-away regional geography and accessible city choices.
Choosing a city initiates a continuous, satellite-like descent toward its settlement;
neighbourhood selection reveals streets/3D building volumes, listings and POIs.
Selecting a home/place opens a compact preview; explicit expansion reveals deeper reading.
Returning restores context. Map movement discovers relevant real information. An optional
scroll-led home/place sequence may guide subtle camera changes; expanded-detail scrolling
must never move the map. Use the existing news feed only if an adapter and genuine scope
relevance are verified. Do not create another integration or invent news.

Keep the existing controller, one live map, city/area fragment navigation, deep links,
history, comparison, EN/ES, manual interruption/recenter, keyboard access, reduced motion,
missing-data honesty and no-JS/no-WebGL usefulness. Preserve capabilities, not permanent
panel geometry. Direct city/area/home links bypass the region opening.

## Resource-first implementation constraints

- Before city selection: a small real regional overview, semantic controls and minimal
  JS. No map-engine import/worker, live tiles/archive ranges, multi-city POIs or news.
  Inspect auto-boot, modulepreload and source registration, not only constructor timing.
- On selection: immediate feedback; start engine and minimal selected-scope data together.
  Reuse the engine/map thereafter. Cancel/coalesce obsolete choices; stale work cannot win.
- Stage geometry and details by current scale/view. Hiding layers is not proof of reduced
  downloads. Verify source-level deferral and actual requested tiles. No full archive
  downloads or speculative requests for every city.
- Use a short transform of the decoded overview to begin the approach while loading.
  Handover at a matched real geography frame, only when useful live content is painted.
  Do not stretch the still into fake street detail or reveal blank tiles on a timer.
  If slow, retain useful geography and honest preparing/retry feedback.
- No forced intro duration, fake progress, fog covering an empty map, video, idle orbit,
  new animation dependency or second 3D engine. Reduced motion bypasses camera effects.
- After settled pans, use loaded data first; fetch genuinely missing coverage with
  bounded caches/deduplication. Expanded photos/news load on demand. No per-frame query.
- The minimum regional entry asset may be made locally from existing licensed data if
  no suitable asset exists. Do not regenerate town plates before visual acceptance.

## Proof required

Inspect current git status, source, asset coverage and request waterfall first. Keep
unfamiliar changes intact. Document which existing contracts remain unchanged and any
necessary test changes; do not weaken tests merely to accept a redesign.

Deliver:

- Local preview address; matched baseline/new captures and a real desktop/phone recording:
  region → city → neighbourhood → home → place → expanded detail → back; also show
  manual pan revealing relevant information and an interruptible approach.
- Settled views proving streets, volumes, markers and reading are useful without motion.
- Network evidence for 30 s idle entry (zero map-engine/live-map requests), immediate
  city choice, direct deep link, warm return, rapid city changes and delayed/failed tiles.
  Count full entry-through-city bytes, including engine and overview, without resetting
  the byte counter at city intent. Verify production-equivalent range delivery.
- Timing distributions with the plan's distinct navigation/intent/useful/target marks,
  repeat counts and lab profile. Do not count time the user spends choosing a city as
  loading progress or compare different clock origins as a performance improvement.
- Functional regression results, keyboard/phone/reduced-motion/Save-Data checks, source
  provenance and resource/frame costs. Explicitly mark unavailable real-device/browser
  gates as unverified. Report failures, not just successful runs.

Loading behavior is part of this first prototype, not a later optimization phase.
Stop for user visual review. Do not publish, replace `/`, refresh the town-plate fleet,
add weather, change shared infrastructure or continue broad art tuning.
