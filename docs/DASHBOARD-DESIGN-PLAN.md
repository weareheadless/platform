# Dashboard design plan — a working design studio

Status: available-platform UI deployed to https://app.weareheadless.com.

## Implementation record

The user authorised implementation and then explicitly said “deploy”.
The existing shared checkout is preserved; current work is uncommitted.

## Second pass: measurement and output

The owner rejected the first pass as still flat and said the useful output had been lost: the
large social CTA with pictures, a newsletter that reads like an email, real search information,
and an Analytics tab that follows the website with graphs. Every element must earn its place.

- Today opens with four measured facts — open recommendations, search clicks and impressions,
  on-site sessions, published output — each a door to the surface that owns it. A failed read is
  an em dash, never a zero that looks like a quiet site.
- Today keeps a real output strip: published social posts lead with their picture, newsletters
  render as paper email cards with a subject and a send action, and articles keep their opening.
  Coming-up items use the same cards.
- Posts cards are layered editorial objects: picture, lane, state, readable body, a real action.
  Newsletters are not shown with HubSpot's internal draft name; the subject is the headline.
- SEO opens with the state of the work (open, ready, delivered), says what the evidence labels
  mean, and marks the strongest row. The score orders the queue; it is not an impact promise.
- Analytics is the measurement detail view: 7/28/90-day windows, clicks, impressions, CTR,
  position, sessions, users and page views with previous-window deltas, separate honest scales
  for clicks, impressions, sessions and views, query and page tables, devices, countries,
  channels, events, coverage and sync notes. Missing or unconnected sources stay empty and say
  why. No estimate is drawn as a measurement.
- The data contract is app-to-app: CrawlSEO exposes
  `/api/internal/platform/projects/:projectId/analytics` for the platform's single
  `PLATFORM_INTERNAL_TOKEN`; the platform sends only the project and date range and CrawlSEO
  resolves the project's oldest site, the same site the board and briefs use. No per-tenant
  credential, flag or rollout list was introduced.
- The CrawlSEO route reuses the connector projection, so ownership, binding, freshness, row caps
  and truncation are the same rules the connector already enforces. It never calls Google and
  never starts a sync. It is deployed as CrawlSEO release `ae61f5f-20261208123833`; the previous
  release remains the rollback slot. The route is additive and read-only.
- Verification for this pass: 166 root tests pass (138 web), `npm run typecheck -w apps/web`
  passes, the production Next/OpenNext build passes, and `git diff --check` is clean. The
  assembled local Worker returns 200 on 12 routes at 1440px and 390px with no page or main
  overflow. Today renders 4 pulse facts and 4 showcase cards; Analytics renders 7 KPI cards,
  4 charts and 2 tables from the live CrawlSEO project. These checks use disposable local data
  and the operator-session adapter, not a signed-in customer session.

Deployment: Worker `headless-platform`, version `8ddce755-b618-49f7-ab50-90ba18850b13`.
The previous dashboard release was `1bc2b403-a7d0-46d1-a49c-6b447954244a`.
No remote migrations were pending; no seed, secret rotation or integration provisioning ran.
Existing custom-domain attachment, queues, remote variables and secrets were retained.
Live `/sign-in` and `/login` return 200; the workers.dev login returns 200.
The deployed analytics CSS contains the measurement-panel and chart rules, and the shared CSS
contains the pulse and showcase rules. The CrawlSEO analytics route is live on release
`ae61f5f-20261208123833`; its previous release remains the rollback slot.

- Shared system: new `workspace-system.css`, combined business/site context, explicit mobile
  Sections menu, keyboard/outside dismissal, skip link and compact Today decision desk.
- Motion: the shared front-site character now responds to live viewport and reduced-motion
  changes rather than checking preferences only at initial mount.
- Provider appearance: Clerk's documented appearance variables align its controls with the
  studio palette/type system; authentication behaviour is unchanged.
- Pages: compact SEO/evidence/detail, media/text Posts, channel Overview, Activity/list/detail,
  Autopilot, intake/review, profile-first Settings, CMS wrapper and authentication wrappers.
  Redirect-only entries remain redirects. Site creation now uses the saved intake rather than
  competing brief/design-selection entry points.
- Editor: full-height preview, mobile Site/Conversation modes, domain/DNS/purchase-review sheet,
  typed delete and disconnect confirmations, saved-version review/restore, complete change
  receipts and retry-safe composer with duplicate-submit protection. Restoring never claims
  success merely because the existing void-returning action resolved.
- Settings: dirty, pending, saved-here and error feedback, retained failed/in-flight edits and
  lost-edit protection. Downstream sync status stays separate from the platform save.
- Motion: explicit pause/resume, live reduced-motion and viewport changes; the shared character
  no longer prevents the business chooser's native click/keyboard toggle.
- Verification: root `npm test` passes 161 tests (133 web); Next/OpenNext production build and
  `git diff --check` pass. Populated/error/empty component fixtures cover additional evidence,
  operational, setup and editor states. Hydrated checks cover focus containment/return,
  confirmation transitions, draft retention, rapid-submit prevention and closable disclosures.
  Eight focused axe rules pass on the tested page/overlay fixtures; this is not a full
  accessibility certification.
- Assembled Worker: 12 local routes at 1440px and 390px return 200 with no page-level overflow,
  main-content overflow or captured page errors. Actual editor checks also confirm a noncollapsed
  iframe, Domain-sheet Escape/focus return and retained mobile drafts across mode changes.
  This caught and corrected a collapsed desktop preview, Overview's grid expansion and hidden
  mobile account controls that fragment-only screenshots missed.
- Test boundaries: the Worker uses disposable local D1/sample data, a clearly dummy Clerk
  secret binding and an operator-session HTML request adapter to avoid the development
  handshake redirecting to the public domain. The browser's local-network check is disabled
  only in this loopback fixture so its sample iframe can load. Authentication/application
  source guards and production configuration were not weakened or changed for these tests.
  These are not screenshots or authentication checks of a real signed-in customer.
- Evidence: `/home/admin/.cache/opencode-tmp/opencode/workspace-visual/` contains page fixtures,
  hydrated test scripts, screenshots and `worker-preview-results.json`. `worker-*.png` shows
  the assembled bundle with disposable data; the other screenshots show component fixtures.
- Still gated: real signed-in account/CMS/provider/checkout verification; full Analytics
  requires its supported data contract. No payment or destructive action is exercised on a
  customer as part of this pass.

## 1. Brief and scope

Make complicated work feel simple, with the craft and personality of an advanced design
agency. High-tech, not corporate; playful, not a toy. The interface should demonstrate design
skill through composition, responsiveness and useful interaction—not through decoration.

This plan covers all 23 current `page.tsx` route entries, their shared components, and the
menus, disclosures, forms and consequential actions they expose. Redirects are listed too.
It is based on the current source, not a claim that every live signed-in state was inspected.
The embedded content manager and hosted Clerk/Stripe screens need their own runtime audit;
their internal screens cannot be inferred from the platform wrapper.

This is one interface for every tenant. Only identity, isolation and externally issued mappings
vary. No tenant design flags, custom integration credentials, special routes or rollout lists.
Preserve concurrent work. This document proposes design work; it does not authorize deployment,
new paid actions, backend capabilities or changes to the locked specification.

## 2. The visual idea: precision tools, studio personality

**A dark studio desk with clear working surfaces.** Graphite surrounds provide continuity;
slightly lifted neutral surfaces hold controls; a warm, light surface focuses attention on an
actual decision. Real website previews, content and evidence supply visual richness.

### Design rules

- Compact page identity, usually 18–22px. Detail titles may reach 28px when meaningful.
  No large dashboard H1, repetitive eyebrow or introductory paragraph.
- Use the existing StudioSans and StudioMono assets. Mono is for measured values, dates,
  paths and identifiers, not every label. Comfortable body text at 14–16px; no tiny grey UI.
- Proposed palette: desk `#0B0D12`, surface `#141820`, raised `#1D2330`,
  focus paper `#F1F0E9`, primary text `#EFF1F5`, muted text `#ADB5C3`.
  Cyan is the action accent; violet is a sparse studio accent. Semantic colours remain
  distinct and always accompany words or icons. Verify contrast before adopting tokens.
- Use a 4px spacing scale: 8–12px within controls, 16–24px inside panels, 24–32px between
  meaningful groups. Density comes from hierarchy, not undersized text.
- Use nested frames only for real canvases: website preview, media and important decision
  surfaces. Do not put every label inside a double-bordered card.
- Soft highlights and restrained ambient depth, not neon outlines, giant gradients or
  glass everywhere. Radius families: 10–12px controls, 18–22px surfaces, pill status/action
  controls where appropriate. Nested radii remain concentric.
- Thin, consistent icons with an optical-size system. Never substitute an unexplained
  icon for a consequential action.
- The existing stickman is a signature, not a loading indicator for imaginary progress.
  Keep it around navigation/onboarding and quiet success moments, away from text and forms.
  No dancing next to payment failures or destructive confirmations.
- Every prominent box must answer a user question or support a task. Remove empty display
  panels, fake inputs, fake charts and repeated “Your website” labels.

### Interaction rules

- One visually dominant next action per task area. Secondary actions are quiet; dangerous
  actions are separated rather than competing with everyday work.
- A surface has recognisable hover, focus, pressed, disabled, pending, success and failure
  states. Disabled controls explain the missing prerequisite.
- Motion communicates cause: 120–180ms control feedback, 180–260ms menus, 220–320ms panel
  transitions. Animate opacity/transforms; avoid reflow and gratuitous entrance sequences.
  Content is readable immediately, including without animation.
- Prefer inline expansion for supporting evidence, a side sheet for an extended subtask,
  and a modal only for a bounded consequential decision. Do not stack overlays.
- Menus close on selection, Escape and outside click. Dialogs restore focus to their
  trigger. Modal sheets trap focus; ordinary menus do not pretend to be dialogs.
- Mobile is designed as a task sequence, not a shrunk desktop. Minimum 44px touch targets,
  no page-level horizontal overflow, safe-area spacing and keyboard-aware composers.

## 3. Shared shell and every shared box

### Navigation, context and account controls

**Current:** floating primary navigation, separate site/customer selectors, More menu,
section strip and character mount. The separate context controls can make it unclear which
business/site is active; the strip can repeat the page heading.

**Plan**

- One compact context area shows business and selected site together. Keep the current
  access model; distinguish business selection from site selection inside the chooser.
- Main navigation: Today, Website, SEO, Analytics, Posts, Settings. More contains Pages,
  Autopilot and operator Activity. No additional top-level tabs.
- Make the selected destination feel seated in the navigation using tonal depth and a
  precise active marker; hover never looks like selection.
- Remove duplicate page-name strips. Use that space for actual context or freshness.
- At narrow widths show the active destination and an explicit Sections button opening
  a compact sheet. Do not compress seven tiny links onto one line.
- Keep context visible in all-customer mode; show customer identity on every mixed record.

**Open states**

- Site chooser: searchable when useful, grouped by business, selected checkmark, domain and
  textual build state. Empty search has Clear search. Create site is a separated footer.
- Customer chooser: current selection, operator-only All customers, usable long list.
  Preserve a compatible destination when switching; never carry a previous site's ID.
- More: anchored, short destination list with active state, not a full-screen spectacle.
- Account menu: inspect the actual provider surface, then align its theme and focus states
  through supported configuration. Never style undocumented provider DOM.

### Common components

- Buttons: primary filled control with restrained depth; arrow capsule only when it helps
  communicate navigation. Busy copy says what is happening. Preserve labels during pending.
- Forms: visible persistent labels, useful examples as help rather than essential placeholder
  text, field-level errors plus a linked summary for multiple errors.
- Notices: inline near the relevant task. Toasts supplement persistent state; they never carry
  the sole payment, deletion or failure outcome.
- Tables: aligned numbers, readable row rhythm, sticky header only within a clearly bounded
  long table. Explicit links and keyboard access, not mouse-only clickable rows.
- Pagination: range/total and clear previous/next controls; preserve filters and return position.
- Disclosures: count/short summary while closed; one consistent chevron and focus treatment.
- Loading: layout-matched skeletons, truthful status and recoverable failure. Never fake a
  percentage, estimated impact or completion time.
- Empty: distinguish no work, no results, not connected, no permission and failed fetch.
  Offer only an action the user can actually take.

## 4. Page-by-page plan

### 4.1 Today — `/c/:customerId/feed`

Also the ready-site screen at `/c/:customerId/site/:siteId`.

**Job:** know what needs me, do it, leave.

**Composition:** compact date/context row; decision area occupies roughly two thirds of the
desktop width; a narrow tool column links to editing and search evidence; activity runs below.
Use asymmetry only when the content warrants it. An empty queue should become smaller, not
leave a large congratulatory billboard.

**Every box**

- Decision surface: warm paper, concise title, the actual proposed change, one-line reason,
  consequence and direct action. Avoid repeated nested “Why / If you act” furniture when a
  sentence is clearer. Multiple decisions form a readable queue, not one giant hero each.
- Website shortcut: compact real editing action; no pretend composer or decorative preview
  passed off as the customer's site.
- Analytics shortcut: show coverage/freshness if available; otherwise only the destination.
  No invented performance number or trend.
- Activity: quieter chronological rows with real media thumbnails where useful, expandable
  detail and a stable route to the full record.
- Relevance controls: clear selected state and reversible feedback; technical data remains
  under Advanced. Preserve recorded feedback after navigation.
- Missing research/partial fetch: a small persistent source notice without hiding other work.

**Mobile:** decisions, editing shortcut, analytics, then activity. No advanced filter wall.
**States:** zero/one/many decisions, partial upstream failure, long titles, absent media,
working action, success and failure.
**Proof:** a new user can identify and open the next decision without reading introductory copy.

### 4.2 Operator Today — `/c/all/feed`

**Job:** find exceptions across customers, not admire fleet statistics.

- Compact exception list with customer, problem, age and direct destination.
- Group by actionability/severity supported by facts, not invented AI urgency.
- Customer directory becomes compact searchable rows if scale warrants it; count badges
  distinguish failures from ordinary activity.
- All-clear is a small quiet state. Unknown/unmapped work remains visible.
- Expanded rows reveal source context; detailed diagnostics belong in Activity.
- Mobile prioritises customer + issue + status, with secondary numbers in expansion.
**Proof:** the operator reaches the relevant record from any flagged exception in one action.

### 4.3 Website resolver — `/c/:customerId/website`

**Job:** reach the editor or understand why editing is unavailable.

- Hosted site redirects straight to its editor; avoid an intervening promotional screen.
- External site: show known domain/platform, concise editing limitation, and a direct SEO
  destination. Do not invent an external editor URL.
- No site: one Create site action leading to the intake. Reconcile the existing direct brief
  form/design picker with the conversational creation path rather than maintaining competing
  onboarding experiences without a product reason.
- All customers: open the context chooser from a concise Choose a business state.
**Proof:** no hosted-site owner encounters a redundant “Your website” heading or landing page.

### 4.4 Website editor — `/c/:customerId/site/:siteId/edit`

**Job:** request a change, see what happened, recover safely.

**Composition:** dominant live canvas, narrower conversation dock, compact canvas toolbar.
Use the nested material frame here, not on every chat bubble. No introductory hero.

**Every box**

- Toolbar: textual Online/Updating/Just updated status, current address, desktop/phone
  preview controls, domain entry and secondary site menu.
- Canvas: actual website iframe; stable dimensions, no decoration covering page controls.
  Update feedback is a subtle edge pulse, not an aggressive scan across readable content.
- Conversation: editorial transcript, clear user/assistant distinction, readable paragraphs,
  change receipts with page/title and actual outcome.
- Composer: multiline input, visible send control, keyboard hint on desktop. Preserve a
  failed message for retry; do not silently erase it before delivery is confirmed.
- Working: actual known stage/status; show elapsed time only if sourced. Keep the last result
  visible. Explain failure and recovery without claiming the site was updated.
- Change receipts: concise summary with expandable complete changed-item list; do not hide
  essential changes solely in a hover tooltip.
- Undo: beside the relevant eligible change, with scope explained; completion and failure
  remain in the conversation.
- Saved versions: compact history trigger opens a readable sheet with date, reason,
  download and restore. See confirmation plan below.
- Legacy pending changes: clearly labelled exceptional state, separate from the current
  auto-live flow. Do not suggest every new edit requires Publish if that is untrue.
- SEO link below editor: compact count/action, not another explanatory panel.

**Mobile:** explicit Site / Conversation mode switch, retained draft and scroll position.
Keep status and return path visible; do not stack two unbounded panes.
**Proof:** desktop/phone preview, chat failure, undo, restore and long conversation remain usable.

### 4.5 Editor domain, billing and dangerous actions

These are full design tasks, not leftover native `<details>` boxes.

**Domain sheet**

- Replace the long anchored popover with a spacious side sheet; mobile uses a full-height
  sheet with its own scroll and clear close control.
- First choice: Connect a domain / Find a domain. Show current domain and plan context once.
- Connect: one labelled input, validation, then exact DNS records with individually labelled
  Copy buttons. Show type/name/value clearly and explain the next check.
- Search results: domain, availability, actual annual price/currency, selection and explicit
  purchase review. Do not turn every result into an ambiguous instant-buy button.
- Registration/connection: distinct paid/registering/registered/connecting/active/failed
  states. Payment success is not domain success.
- Owned but disconnected: Reconnect existing domain before selling another.
- Charged-but-failed: persistent factual notice and existing support/recovery path;
  no automatic paid retry.
- Disconnect: bounded confirmation explaining what address remains live and that registration
  or billing may continue. No implication that disconnect cancels the domain subscription.

**Plan and payment**

- Compact plan review shows actual amount, currency, interval, current status and known renewal
  or cancellation date. Primary CTA explicitly opens secure checkout.
- Stripe Checkout/customer portal remain hosted flows. Audit real handoff/return states,
  not a fictional in-app payment form.
- Success, cancelled and pending verification are separate. Do not assert “no payment”
  until the backend establishes that fact.
- Resolve existing conflicting copy about free live sites versus paid publishing before
  visual implementation; design must reflect the actual product contract.

**Delete**

- Move Delete site to separated site options, away from daily preview controls.
- Dedicated modal: exact site identity, irreversible scope, active-plan prerequisite and
  typed confirmation. Default focus is safe; final control is explicitly destructive.
- Wrong name preserves input with a field error; blocked plan offers the existing billing path.

**Restore**

- Review chosen version/date/reason and whole-site scope in a confirmation modal.
- Explain that the current site is saved first. Show pending and the confirmed resulting state.
- Do not add comparison previews unless snapshot data actually supports them.
**Proof:** no purchase, disconnect, restore or deletion is mistaken for a harmless menu selection.

### 4.6 Create site intake — `/c/:customerId/site/new`

**Job:** turn a business description into a trustworthy brief with little effort.

- One question at a time in a generous but compact conversation area; no long welcome block.
- Desktop: conversation plus a quiet evolving brief summary; mobile summary behind a
  Review brief control. Separate supplied facts from missing information.
- Composer and photo attachment share one action area; upload constraints are available
  before selecting files.
- Photos: thumbnails when available, descriptive label, upload/error state and remove action.
  Keep original content and upload feedback visible after validation failure.
- Ready state: review business, audience, services, voice, goals and facts; correct via the
  existing conversation. Build my site is the single primary action.
- Free limit notice explains the existing constraint and links to an actual management path.
- Do not fabricate a fixed number of questions or a guaranteed build duration.
**Proof:** returning to a draft retains answers/photos; correcting the brief is obvious.

### 4.7 Design selection and site creation states

Appears through `YourSite` on Website and the site root.

- If retained, design selection becomes a purposeful gallery: real screenshots, selected
  state, name, short distinguishing trait and separate live-demo link.
- “Choose for me” is a legitimate selection, not a blank tile with a generic AI symbol.
- Preview opens without accidentally selecting or submitting the form. Mobile uses readable
  full-width tiles, not postage stamps.
- Creating: show actual provisioning/build phase in plain language, completed stages only
  when recorded, and a stable place to return. Infrastructure detail is secondary.
- Failed: preserve business brief, show a plain outcome and safe retry. Do not promise retry
  behaviour beyond the workflow's actual guarantees.
- Ready transitions to the working editor without celebratory interruption.
**Proof:** refresh during creation neither restarts work nor loses progress context.

### 4.8 SEO recommendations — `/c/:customerId/seo`

**Job:** choose the most credible useful change.

- Dense, beautifully aligned work list, not a wall of cards. One header with domain/counts.
- Open / Ready / Done / Everything is a compact segmented filter; Kind is a separate menu
  with counts, selection and Clear. Make project counts versus visible rows unambiguous.
- Row hierarchy: recommendation first, affected page second; evidence and status precisely
  aligned. Priority is supporting metadata, not a decorative success gauge.
- Preserve evidence-first ordering; explain score on focus/click as well as hover.
- Evidence labels distinguish measured/estimated/checked/unconfirmed without relying on colour.
- Mobile row shows title, page, status and evidence; less-used metadata expands.
- Preserve list filters and position when returning from a recommendation.
- Not connected, upstream failed and no recommendations are visually distinct.
**Proof:** title, credibility and next state can be scanned without opening every row.

### 4.9 Recommendation detail — `/c/:customerId/opportunities/:opportunityId`

**Job:** understand the proposal and act safely.

- Compact title/URL/state header; light action surface beside a clear reading column.
- Start with the proposed change and why. Supporting query evidence follows, with source,
  reporting window, supplied/total counts and unknown values.
- Decision box states the actual action, prerequisite and consequence. Replace promotional
  “Put this recommendation to work” language with the task.
- After action, replace the CTA area with recorded queued/held/refused/checked outcome.
  A hold foregrounds the actual question and link to the relevant conversation.
- Target searches, previous executions and verification steps use short disclosures.
- Manual editor instructions are a secondary Copy instructions section with copy feedback;
  clearly state that copying does not alter the website.
- Externally hosted/not-ready/insufficient-detail cases retain useful evidence and explain
  why the automatic action is unavailable.
- Mobile puts decision after the short proposal, before lengthy evidence.
**Proof:** measured evidence cannot be confused with a prediction, and a refused action cannot
look like a successful implementation.

### 4.10 Analytics — `/c/:customerId/analytics`

**Job:** inspect actual search performance without confusing partial evidence with totals.

**Available now**

- Label the working view Search evidence with an explicit, compact persistent coverage note.
  Do not imply that the requested full analytics product already exists.
- One coherent table-led workbench grouped by finding/page rather than repeated large
  promotional headers. Expand a finding to inspect its supplied queries and reporting window.
- Numeric alignment, query-first reading order, missing position distinguished from zero,
  derived CTR clearly defined. No site-wide sums across overlapping evidence.
- Pagination says recommendations, not all search queries. Partial brief failures remain
  attached to the affected finding.

**Conditional future layout—blocked on supported app-to-app analytics contract**

- Actual date range + comparison, small metric rail, one informative trend and a primary
  Queries / Pages work table. Filters live beside the table, not across Today.
- Query/page drilldown connects performance to available recommendations.
- Country/device filters, exports, sorting and complete reports only if the endpoint supports
  their scope and pagination. No dead controls or chart scaffolding shipped as capability.
- Charts require an agreed spec update; the current phase-1 spec explicitly excludes them.
**Mobile:** metrics wrap, table has its own scroll or focused column mode, never page overflow.
**Proof:** users can name the scope/window of any displayed number. Full analytics remains
unfinished until the supported data contract and end-to-end checks exist.

### 4.11 Posts & emails — `/c/:customerId/content`

**Job:** review what is ready, published or blocked, as real creative work.

- Compact filter row, useful counts and channel selection. Avoid ambiguous nested More
  menus; separate content state from channel.
- Media-led composition when images/video exist; typographic list treatment for text-only
  output. Do not manufacture empty artwork bands of equal height on every record.
- Each item presents actual asset, title, short copy, destination, date and state.
- Read all expands the full body without showing duplicate teaser and full copy together.
- Details opens technical notes as a quieter inset, not another card stack.
- Link problems are persistent beside the destination; “published” cannot mask a broken URL.
- Newsletter actions explicitly open HubSpot; do not imply the platform sends it.
- Retain visible customer identity in aggregate views and stable paging/filter state.
**Mobile:** single-column real content; videos keep native controls and never autoplay.
**Proof:** a user can distinguish “draft exists”, “needs you”, “published” and “link failed”.

### 4.12 Pages resolver — `/c/:customerId/cms`

- Ready hosted site routes to its content manager.
- No site/not ready/external site have distinct compact states and real next actions.
- Fix the misleading creation path before implementation: do not send Create my website to
  an SEO alias if the intended destination is the intake.
**Proof:** Pages never drops users into an unrelated recommendations screen.

### 4.13 Content manager — `/c/:customerId/site/:siteId/cms`

**Job:** edit structured words/photos without entering design or code.

- Remove the explanatory toolbar paragraph; retain a compact Pages & photos identity,
  real site context and Open in new tab.
- Embedded editor gets a clean maximum-area frame, not a heavy decorative enclosure.
- Loading/auth expiry/iframe failure offer a usable new-tab fallback, not an empty rectangle.
- Inventory actual embedded pages, post/product/service forms, categories, media picker,
  upload, save/delete dialogs and validation at runtime before specifying internal changes.
- Theme only through supported CMS extension points. Preserve the boundary: content here,
  design/layout in the webmaster.
- Check iframe keyboard navigation, nested scrolling and mobile editor behaviour.
**Proof:** edit/save/media selection and return to Website work in the actual embedded product.

### 4.14 Autopilot — `/c/:customerId/autopilot`

**Job:** understand what automation did and where it needs help.

- A calm action ledger: title, recorded outcome, reason and date. No sci-fi agent theatre.
- Outcome filters with counts; manual Run once is separated from historical filters and
  explains its existing scope/guards.
- Each row expands into a truthful timeline: instruction, check, correction and settlement.
  A correction is visible, never buried beneath an overall green badge.
- “What it asked for” is a readable inset transcript; model/technical fields are secondary.
- Holds show the question and conversation destination; refusal explicitly says no change sent.
- Running/failed/unresolved states remain distinct. No false “autopilot enabled” toggle if the
  page only reads history and triggers a guarded run.
**Proof:** an owner understands why a change stopped without reading internal model metadata.

### 4.15 Settings — `/c/:customerId/settings`

**Job:** maintain business facts and understand service configuration.

- Business profile first: identity, offer, audience, market, voice, goals and facts in clearly
  grouped sections. Short anchor navigation is sufficient; avoid more top-level tabs.
- Form width stays readable. Desktop can pair short related fields; long factual text remains
  full width. Show dirty/saving/saved/error state and prevent accidental lost edits.
- Save feedback distinguishes local saved state from CrawlSEO sync success/failure.
- Channel rows show actual state/schedule. Do not draw switches for settings the user cannot
  change. Replace disabled “coming soon” textareas with concise informational text.
- Read-only CrawlSEO fallback states its source; unknown facts remain unknown.
- Operator connections disclosure uses aligned system/value/note fields and warnings.
  Never show secrets or add per-tenant integration enable flags.
**Mobile:** single-column labelled fields; save controls never obscure the keyboard.
**Proof:** saving a fact cannot falsely claim that downstream synchronisation succeeded.

### 4.16 Overview — `/c/:customerId/overview`

**Job:** inspect channel health; it is not a second competing Today.

- Keep as secondary/operator-oriented legacy overview unless product ownership explicitly
  decides otherwise. No new primary destination.
- Compact channel status matrix, attention list, published/upcoming output and recommendation
  shortcuts. Remove repeated website headings and brochure descriptions.
- Real output previews use the same Posts component; operational status uses Activity semantics.
- Clarify stale, failed, unknown and successful-with-broken-artifact states.
- All-customer view retains identity on every exception.
**Proof:** no metric or action contradicts Today, Posts or Activity for the same record.

### 4.17 Activity — `/c/:customerId/runs`

**Job:** diagnose operational exceptions quickly.

- Replace the large hero and inline link cloud with a compact toolbar: lane, status, stage;
  add date range only with corresponding query support.
- Active filters appear as removable chips; Clear all and range/total stay visible.
- Full-width precise table, muted identifiers, strong status words, readable summary.
- Operator unmapped view labels exact source keys and groups/counts only when supported.
- Mobile rows present time, lane/status and summary, with secondary metadata expandable.
- No decorative charts, scores or fake command-centre graphics.
**Proof:** a filtered run can be opened and navigated back to without losing context.

### 4.18 Activity detail — `/c/:customerId/runs/:runId`

**Job:** understand what happened and inspect the actual output.

- Compact breadcrumb and outcome header; summary/error before metadata.
- Main surface contains result and artifacts; smaller facts column contains times, trigger,
  source/reference and cost when recorded.
- Artifact rows show destination, actual HTTP status, redirect target and last checked time.
  Reported success and verified live output are separate facts.
- Raw/error output is a bounded, copyable disclosure with wrapping/controlled scroll;
  do not let a long identifier or stack trace break the layout.
- No retry button unless an authorised backend operation exists.
**Proof:** a nominal success whose URLs redirect home is visibly suspicious without reading raw logs.

### 4.19 Sign in — `/sign-in/[[...sign-in]]`

- Small supported Clerk component on a beautifully composed neutral surface, with restrained
  brand artwork outside the form. Avoid a split-screen sales pitch.
- Theme type, controls, focus and errors through Clerk's supported appearance configuration.
- Audit sign-in, alternate factors, recovery, provider return and expired states in the real
  component. Keep security messages unambiguous and password-manager support intact.
- No decorative motion behind inputs or character covering provider controls.
**Proof:** every authentication substep works on keyboard and 390px.

### 4.20 Sign up — `/sign-up/[[...sign-up]]`

- Same visual system as sign-in; a concise factual expectation, no guaranteed “two minutes”.
- Audit validation, verification, social-provider return, duplicate account and sign-in link.
- Explain any required business setup when it occurs, not as a large pre-form paragraph.
**Proof:** handoff into business setup is continuous and errors preserve entered information.

### 4.21 Business setup — `/start`

- Organisation chooser/create surface is the primary task, with existing businesses clearly
  separate from Create business. Theme supported Clerk surfaces rather than replacing auth.
- Waiting states say Signing in or Setting up, without pretending to show backend progress.
- Always offer the existing safe escape. Add timeout recovery only with actual state handling;
  do not introduce a new redirect loop or recreate the business on refresh.
- Personality may appear in a small brand gesture, not an animation blocking setup.
**Proof:** signed out, session arriving, business provisioning and existing-business selection
all resolve or offer a usable recovery path.

### 4.22 Legacy operator login — `/login`

- Quiet compact password form, clear operator context, no “Welcome back” billboard.
- Match input/button/error/focus tokens to current auth; preserve password-manager support.
- Rate-limit error is persistent, not a toast. Do not display a countdown without a known reset.
- Retain or retire only after checking its operational role; this plan does not remove access.
**Proof:** wrong password, rate limiting and successful sign-in remain distinguishable.

### 4.23 Redirect-only entries

- `/`: session-aware home/sign-in resolver.
- `/c/:customerId`: redirects to Today.
- `/c/:customerId/opportunities`: legacy SEO alias; preserve compatible filter semantics.

No designed landing page is needed. Avoid flashes of duplicate content; test stable back-button
behaviour and carry only applicable context. These three entries complete the 23-route inventory.

## 5. Overlay and expanded-state acceptance inventory

Every item below needs closed, open, keyboard, narrow-screen and overflow checks:

- Business/site chooser, search, no results and Create site footer.
- Navigation More, account/provider menu and mobile Sections sheet.
- SEO Kind menu, filter selection and priority/evidence explanation.
- Feed Advanced, feedback selection and expanded evidence.
- Post Read all, technical Details and native video controls.
- Autopilot instruction disclosure and complete verification timeline.
- Editor domain connect/search/DNS/owned-domain/reconnect/paid-failure states.
- Plan review, hosted checkout/portal handoff and return notices.
- Disconnect, typed delete and version restore confirmations.
- Saved versions, full change receipts, Undo and legacy pending publication.
- Intake attachments, upload errors, remove action and final brief review.
- Settings connections disclosure, field errors and save/sync outcomes.
- Activity raw output, artifact redirects and copy feedback.
- Actual embedded CMS dialogs/media picker and actual Clerk verification/recovery surfaces:
  runtime inventory required before claiming coverage.

New sheets/dialogs proposed here must not imply new backend functionality. Existing guarded
actions and factual statuses remain authoritative.

## 6. Implementation sequence

1. **Inventory and resolve product truth.** Signed-in capture of each page/open state at desktop
   and mobile. Audit embedded CMS and auth. Resolve conflicting publishing/plan copy.
   Record available data and unavailable capabilities.
2. **Design system and shell.** Establish tokens, typography, controls, overlay behaviour,
   responsive navigation and context selection in isolation. Validate contrast/focus first.
3. **One complete daily journey.** Today → decision → editor → receipt → undo/history.
   Design every state together, not separate attractive screenshots.
4. **Website subflows.** Intake/design selection, creation/failure, domain, billing, restore,
   delete and content-manager wrapper. Test consequential actions with disposable data.
5. **Evidence and output.** SEO list/detail, honest current Analytics, Posts and Autopilot.
   Full Analytics is a separate contract-dependent strand, not a visual completion claim.
6. **Configuration and operations.** Settings, Overview, Activity/list/detail, aggregate mode
   and legacy routes.
7. **End-to-end acceptance.** Actual signed-in desktop/mobile screens, all overlays, accessibility,
   performance and regression tests. Deploy only on the user's word.

The visual system applies uniformly; verification uses disposable/fixture accounts, not a
customer pilot or a per-tenant rollout mechanism.

## 7. Definition of a genuinely finished high-end pass

- Actual signed-in screens reviewed at 1440px, 1024px, 768px and 390px, plus 200% zoom.
  Sample-data fixtures support checks but are never presented as production verification.
- Each major page has real populated, empty, loading, partial, failure and long-content coverage.
- Every overlay has explicit placement, max height, scrolling, focus, dismissal and return focus.
- Touch targets, keyboard order, visible focus, reduced motion and text/non-text contrast pass
  relevant WCAG 2.2 AA checks. Automated tools supplement manual task checks.
- Website composer handles mobile keyboard and failure without losing the request.
- No horizontal page overflow; wide evidence tables scroll locally with a visible affordance.
- One obvious next action per task. No fake controls, misleading success, invented metrics,
  duplicated heading or coming-soon input disguised as functionality.
- Motion improves orientation, stays off the critical rendering path and disappears cleanly
  for reduced motion. No heavy blur layers across scrolling content.
- Authentication, tenant scope, guarded workflows, copy/download, undo/restore and all existing
  navigation remain intact. No unrelated shared-tree changes overwritten.
- Typecheck/tests/build pass; record runtime browser errors and key performance regressions.
  The final review judges complete journeys and state transitions, not just the shell.

## 8. Decision-surface pass (deployed)

The second pass was rejected because Today opened with a full-width paper panel holding three
complete cards, SEO was a six-column table of labels, and each recommendation dumped every
section at once. The replacement follows `docs/DASHBOARD-UX-PLAN-V2.md`: one decision, one
proof row, one action.

- Today: a single 44px `PulseBar`; a dark `DecisionHero` for the top decision with a
  source-specific CTA and up to three measured proof chips; a two-row `DecisionQueue`; three
  output cards; six compact activity rows. The paper panel, the four pulse cards and the
  rating form on Today are gone. Rating remains on the filtered research view.
- SEO: a two-pane board. Priority is derived (`Now` / `Next` / `Later` / `Unscored`) from the
  evidence class, readiness and score, never a bare "No score". Every row shows the strongest
  measured query with impressions, clicks and position. The focused row previews why it was
  flagged, today's page totals, the change and one primary CTA. On mobile the preview is
  hidden and a row opens the full recommendation.
- Recommendation detail: `Do this`, `Why`, `Proof`, `What happens next`, with queries,
  previous attempts and developer instructions as disclosures. One primary
  `Send to site editor`; the rail holds status and the latest check.
- Data: CrawlSEO board rows now carry `evidence` (strongest query, impressions, clicks,
  impression-weighted position, 28 days) from two bounded reads, and the platform projection
  carries `evidenceClass`, `score`, `queries`, `evidence`, `firstDetectedAt` and `updatedAt`.
  No new credential, flag, env var or per-tenant setting.

Release record:

- CrawlSEO release `dfc0f93-evidence-20261208223651`; the previous release
  `93d91e0-20261208201137` remains the rollback slot. The board evidence is additive and
  read-only. The evidence projection is committed as `dfc0f93`, so a release built from main
  keeps it; the first evidence release (`ae61f5f-evidence-20261208153526`) was staged from an
  uncommitted worktree and was dropped when main was next deployed.
- Platform Worker version `60032b6a-3ae2-44a4-ad72-01eb65308822`. Previous dashboard version
  `cde143db-bee5-4668-9f18-a7fa09ba4ac0`; the pre-pass design was
  `8ddce755-b618-49f7-ab50-90ba18850b13`.
- Verification: 181 root tests pass (153 web), typecheck and the production Next/OpenNext
  build pass, and `git diff --check` is clean. The assembled Worker returns 200 on 13 routes
  at 1440 and 390 with no page or main overflow and no captured page errors. The SEO board
  renders 18 live recommendations with evidence, the preview is hidden at 390, and the
  recommendation page renders four cards. Local data is disposable sample data; real
  signed-in Clerk/customer acceptance remains outstanding.

## 9. Speed of the working surface

The owner reported that switching tabs took a long time and that the SEO tab often timed out.
Measured on the assembled Worker, the tab render itself was 0.04–0.12s warm, but three things
made a slow or briefly unreachable CrawlSEO the page's own latency:

- Today read fifteen briefs and the four-week analytics before it could paint; each read waited
  the full ten-second timeout, in batches, so one outage became twenty to thirty seconds.
- The SEO board waited ten seconds for the board and again for the focused row's brief.
- A tab switch left the previous screen in place until the whole render finished, so a second of
  reading looked like a dead click.

The changes:

- **The cache serves a recent answer at once and refreshes it behind the response.** A row past
  its reuse window but inside its stale window (board 6 hours, brief 1 hour, analytics 12 hours,
  site profile 24 hours) is shown immediately and refreshed through the Worker's `waitUntil`.
  A refusal (4xx that is not 429) deletes the stored answer instead, so a disconnected project
  is not hidden behind old rows.
- **Reads fail in five seconds, not ten.** CrawlSEO answers a board in about a quarter second.
- **Today reads four briefs, not fifteen.** The three decisions it shows have their full brief;
  the rest stand on `OpportunityRow.evidence`, which the board already carries. The Numbers view
  asks for the full fifteen.
- **Today skips the pulse when the board could not be read**, so one outage costs one five-second
  failure, not two.
- **The recommendation page reads customer, site and last decision in parallel** instead of one
  after another.
- **A loading outline at the customer route** (`app/c/[customerId]/loading.tsx`) paints the shape
  of the next tab immediately; the content replaces its own outline.

Measured on the assembled Worker, with CrawlSEO pointed at an unreachable address:

| Case | Before | After |
| --- | --- | --- |
| SEO tab, warm cache | 10.0s | 0.05–0.15s |
| Recommendation, warm cache | 5.0s+ | 0.04–0.11s |
| Analytics, warm cache | 5.0s+ | 0.07–0.19s |
| Today, warm cache | 10.0s+ | 0.09–0.70s |
| SEO or Today, nothing cached | 10–30s, Worker killed | 5s, then a plain message |
| Today, cold with CrawlSEO well | 1.25s | 0.96s |

Warm tabs with CrawlSEO well are 0.04–0.12s server-side; the browser-side transition is now
immediate because the outline paints first.

Deployed as Worker version `fba3c5d2-5e5b-4224-ab85-3b1661b7d333` (previous
`60032b6a-3ae2-44a4-ad72-01eb65308822`). The iOS-and-mobile loading outline, the stale windows
and the five-second timeout are all in that bundle; the deployed CSS carries `.tab-loading`.
