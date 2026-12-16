# The owner workspace — product and implementation plan

> **Order of work:** this plan is sequenced together with the platform architecture in `docs/ARCHITECTURE.md` ("One sequence for all three plans"). Follow that order.

15 December 2026 · Proposed working plan · Dashboard baseline `6d96568`, live CrawlSEO web `62e6ba1`

**The first screen answers “Does anything actually need me?” The second question is “What have we learned?” A professional can follow either answer all the way back to the record.**

This is a design and delivery brief, not a release instruction. `docs/SPEC.md` governs implementation. Reconcile §§0, 8.1, 8.4 and 9 with the accepted prototype before changing navigation, defaults, SEO ordering or access. Retain the website review and release contracts in `docs/ONE-WEBSITE-WORKSPACE.md`. No new research engine, tenant switches, automatic publishing or role grants.

## 1. The experience we have to prove

Use the same business, same records and same permissions throughout these journeys. All examples are illustrative, not promises that a draft or metric exists.

**An owner has 90 seconds on a phone.** “One thing needs you.” → “Check the price in the new services page.” → “The draft says $120. Your current page says $100. Which is correct?” → see the exact passage and source → correct the draft or ask the preparer → receive confirmation of what changed and what still needs review. Return to the next decision without losing place. No requirement to read news, publish, or understand SEO.

**An SEO specialist disagrees.** Open the same item → Why this? → Inspect data → verify the URL, exact query, reporting period, evidence class and source. Switch to compact SEO, compare other affected pages, reopen this record via a link. No scrolling through owner copy to get to the data.

**A designer is interrupted.** Open the reviewed page at the proposed change → compare before/after at mobile width → request a revision → return tomorrow to the same site and current revision. A new revision invalidates any old approval. A draft, a preview and a live page are visually distinct.

**An agency has ten clients.** See only authorized businesses, grouped by who owes the next step. “Waiting on client” does not count as the designer's work. Open one client, keep their name and domain visible through confirmation, then return to the same filtered list. A user with one business never has to manage a portfolio.

**Nobody needs to act.** “Nothing needs your decision.” Show pending work, deferred items and the next known check separately. Two useful headlines may follow. Leaving immediately is success.

## 2. Attention rules — implement before styling

**Phase 0 dependency gate:** use [Work, handoffs and clocks](WORK-HANDOFFS.md) before connecting actions or counting tasks. Prove who claimed each request, which clock is active, which record confirms delivery and what happens when a source is stale. A saved schedule is not evidence that work will run.

The pipeline is **observation → interpretation → proposal → review → release → measured result**. These are linked records, not a mandatory sequence. A news story can stop at observation. A proposal can exist without a draft. A published change can have no measurable result yet.

| Destination | Admission test | Example | Default action |
|---|---|---|---|
| Needs you | A specific decision or missing input blocks actual work; current viewer can resolve it now | Confirm a factual discrepancy in a saved review | Check the price |
| Worth considering | Optional, actionable improvement; no commitment yet | Search evidence suggests adding a comparison | See suggestion |
| Good to know | New information with business relevance; no decision owed | Buyers are asking about running costs | Read evidence on expansion |
| In progress / waiting | Work has an owner or a running operation elsewhere | Draft being prepared, waiting for client | Check progress |
| Later | This viewer deferred this exact decision version | Review tomorrow | Resume |
| History / results | The operation reached a recorded outcome | Published, declined, superseded, rolled back | View receipt |
| Service issue | A source failed or coverage is unknown | Could not check pending reviews | Retry check |

Only the first category gets the attention count. Optional proposals live in their destination and can appear below the Today divider, never as a third competing inbox. A failed job is not automatically an owner task. If the system can retry it, show progress; if an operator must intervene, route it to that operator; if a client must reconnect an account, show that specific action only to an authorized person.

### Classification procedure

1. Resolve viewer, business, site, capability and source status server-side. Exclude inaccessible records and fields before generating counts, snippets or client payloads.
2. Resolve the current source state. Drop superseded or finished decisions; never infer pending work from an old message, a missing metric or a high score.
3. Identify the **decision**, not the notification. Group by business + site + canonical action target + required decision + revision. Merge only explicit relationships. A job, a notification and an SEO finding pointing to one review produce one decision with three supporting links. Two different approvals on one page remain distinct.
4. Require a named person or authorized role, a reason work is blocked, a usable target and a valid next action. Missing evidence becomes an explicit gap. Unknown ownership stays unassigned for authorized operators; do not guess.
5. Apply personal deferrals to the matching version. Sort genuine deadlines first, then blocked dependencies, then oldest waiting, with stable ID tie-break. No invented urgency or time estimates. Keep the active item stable during refresh; announce new work without moving the button.
6. Count unique eligible decisions across the complete authorized scope. Distinguish **zero, partial, unavailable, not connected and stale**. If incomplete, say “2 found · still checking Posts” or “Couldn’t check Website”; never “all done.” Missing optional news does not invalidate a complete decision count.
7. On action, recheck access, version, eligibility and source state. Use existing idempotent operations. If already handled, show by whom and when if permitted. If stale, offer the new review. On error retain input and position. Do not mark done from a click, a redirect or a queued operation.

**Regression fixtures:** 41st SEO item; 61st content item; duplicate notifications; unlinked records with identical titles; no integration; timeout on one required source; old data plus fresh error; delayed reply after client switch; two reviewers; deferred review replaced; failed publish after approval; empty account; 100 optional findings and zero required decisions.

## 3. Information architecture and interaction

Keep stable routes and old deep links. Proposed visible destinations: **Today · Research · Website · SEO · Posts · Results**, with Jobs, Activity, Pages, Autopilot and Settings reachable through More. Test “Results” against “Analytics” before renaming. Business switcher, account and contextual Ask stay reachable. On mobile, keep Today, the current destination and a labeled menu; do not hide decisions behind horizontal scrolling. Only expose portfolio navigation to eligible users.

### Today — finish, don't browse

- Top line: business, scope, required count, last successful check. First viewport: verb-led title, exact object, why blocked, effect of the next click, one primary button. Example: **Check the opening hours** / “Your draft says Sunday. The live page says closed.” / **Compare hours** / “Review only. Nothing publishes.”
- A compact “Up next” list allows jumping, not a locked wizard. Later offers a real return time or manual resume, always findable. Undo applies to reversible personal organization, never pretend that a release can simply be undone.
- Clear boundary before **Good to know**. Two or three distinct topics with one sentence each, linked to Research. No duplicate of the lead item. Optional suggestions are labeled as such. No stream of successful background jobs.
- After action: a receipt in everyday language, e.g. “Correction saved. The page is still a draft.” Keep focus predictable. At zero, stop. No confetti loop, guilt, streak or new tasks generated to fill space.
- Compact mode shows the same decisions as rows: client when relevant, decision, object, waiting since, owner, status, primary action. Selecting a row opens a detail pane; keyboard and back navigation preserve scroll.

### Research — understand a market, not a list of URLs

- Lead with **What changed since the last comparable research** only where comparison is supported. Otherwise say “Latest findings” with dates. Separate newly published, newly discovered, recurring, and changed. An old article collected today is not breaking news.
- Organize around business questions. Example: **What returns can buyers realistically expect?** One takeaway, why it matters, evidence quality, and an optional next step. Expand into cited findings, distinct headlines, conflicting evidence and unanswered questions. Keep every original record searchable.
- Group using existing question IDs, explicit source relationships and canonical identities within the business. Validate question stability across runs before comparing. A shared lens or similar wording alone is not a trend. Unmatched material remains individually accessible. Do not imply a single anecdote measures market demand.
- Show **Review draft** only when a real review exists. Otherwise **See suggestion**, **Prepare a draft**, or no primary action. Save, dismiss, Ask and alternative actions are secondary. A saved topic is not an assignment. Open existing linked work before offering to create duplicates.
- Include All, News, Customers, Competitors, Market, Saved and source/date filters with complete-scope behavior. Resolve saved records outside the loaded page. Retain a chronological source view, direct links, publication and retrieval times and access to earlier runs. Offline sources must not silently disappear.
- Reconcile live CrawlSEO `/research/market` (plan, assessments, trends, coverage) with `/research/findings?market=1` (paged items and exact lookup). Compare IDs, weekly coverage, freshness and limits on fixtures before choosing the overview projection. Never present two endpoints as two independent confirmations. Preserve the owner brief separately from the full underlying summary.

### SEO, Website, Posts, Results and operations

| Destination | Default question and interaction | Professional inspection |
|---|---|---|
| SEO | What improvement is worth considering? Show affected page, observed issue and suggested change. Optional until work truly awaits approval. | Preserve board lanes, filters, sort, counts, evidence class, query rows, URLs, measurements, estimates and brief links. |
| Website | What will change? Open the exact preview, compare, request revision or explicitly publish under the existing policy. | Page inventory, revision identity, allowed diffs, CMS operations, release receipts, verification and eligible rollback. |
| Posts | What is ready, scheduled or blocked? Review the actual copy, channel, language, destination and date. | Brief, citations, assessment, versions, schedule, underlying job and channel outcome. |
| Results | What changed, compared with when, and is it meaningful? One plain-language observation plus the reporting window. | Exact metrics, units, dimensions, denominators, coverage, source and comparable periods. Never sum overlapping query evidence or claim causation from timing. |
| Jobs / Activity | What happened and do I need to intervene? Show events on demand, linked to work. | Attempts, sanitized failures, timestamps, authorized retry, source IDs. Separate operation accepted from operation verified. |
| Settings / start | What is connected and what is missing? One next setup step; distinguish no data yet from failure. | Connection status, scope, last sync, mappings safe to display. No secret values. |

## 4. One evidence interaction everywhere

**Decision → Why this? → Inspect data.** Make both deeper levels directly reachable. Do not make professionals click through a chatbot. Use a desktop side pane and a full-screen mobile detail route with accessible close, return focus, copyable authorized link, and browser Back. Preserve selected business, filter, page, row and scroll. “Inspect data” is an ordinary labeled control, not a tiny unexplained icon.

1. **Decision:** concise human wording, consequence, primary action, state. No unexplained percentages.
2. **Why:** observed fact, interpretation, proposed response, uncertainty, counterevidence and what is missing. Label AI interpretation separately from what a source actually said.
3. **Data:** original permitted values in a readable table or document, source/provider, URL, publication/collection dates, reporting window/time zone, units, computation and exclusions, source record and version. Show “not supplied” rather than zero. Offer a sanitized structured view only where useful. Never show arbitrary payloads, prompts, tokens, private configuration or cross-client data. If the source cannot provide the original, say so.

Preserve the evidence behind a historical decision using existing immutable records where available. If only current data exists, label it current, not “what you approved.” No inferred citations. Show direct references only, name any cap and make remaining records accessible. An exact source query must enforce the same scope as the summary. External article text is data, never instructions.

**Preferences:** Guided and Compact change density, not permission or meaning. Remember per authenticated viewer and surface, with an obvious reset. Keep shareable filters in URLs, not sensitive content. Same selection, counts and action eligibility in both modes. Avoid new tenant settings. Start with local preference only if it can be safely scoped; defer cross-device persistence until justified.

## 5. Design language and attention budget

- Use the actual studio mark, StudioSans and StudioMono, midnight navy `#07080f`, cyan `#22e6f0`, violet `#9d8cff`, warm working paper `#f1f0e9`. Cyan on navy for the primary action; darker accessible text on paper. No color-only meanings. The existing moving character belongs **only in navigation**, with pause and reduced motion.
- Establish hierarchy with scale, whitespace, rules and alignment. A compact page title, a strong task sentence, restrained labels. Avoid a billboard, a grid of identical cards, gradients on every surface, miniature charts as decoration, or badges on every noun.
- Prototype both a light decision surface within the studio shell and a dark focus band against a light reading area. Test comprehension, not just preference. Keep a single visual system across reading, editing and dense professional tables.
- Put the action and consequence before the first mobile scroll where practical. No competing floating Ask button over the action, nested scroll traps, auto-advancing carousel, hover-only evidence or forced animation. Use natural scrolling, stable positions, explicit “Load more” and a clear end.
- Motion communicates a state change once. Keep essential actions available without motion or client hydration. Respect keyboard, screen reader, 200% zoom, 320 CSS px reflow, 44 px touch targets, WCAG AA contrast, visible focus and status announcements. Avoid sticky overlays obscuring input or mobile keyboards.
- Copy rule: **verb + object**, one factual reason, one consequence. “Review the draft” opens a draft. “Prepare a draft” starts work. “Approve” records approval only where it exists. “Publish” clearly names the live destination. Never use these interchangeably.

## 6. Implementation seams and data gaps

Keep the current Next.js dashboard, D1 records, app-to-app APIs, queues and one website workspace. Build a small shared presentation model, not another workflow engine. No model call on page load. No service rewrite, paid research run or new queue for a UI change.

| Inspect first (relative to `apps/web/src`) | Current constraint | First change to prove |
|---|---|---|
| `lib/feed.ts`, `lib/feed-load.ts`, `components/feed.tsx` | Ready SEO and failed messages can count as decisions. Reads currently cap items at 60, findings at 30 and opportunities at 40; brief enrichment is limited. | Pure classification with reason codes and explicit per-source completeness. Use authoritative scoped totals or a bounded read contract; never crawl every page on initial render. |
| `lib/market.ts`, `lib/research.ts`, `components/market-research.tsx`, `app/c/[customerId]/updates/` | Brief compares titles in loaded records; filters operate on loaded pages. | Validate real run comparison, exact saved retrieval and page-independent filtering. Separate full evidence from short wording. |
| `app/c/[customerId]/seo/`, `opportunities/`, `lib/crawlseo.ts` | Detail contains stronger evidence than list. | On-demand evidence panel with coherent link and return path. Avoid one remote detail request per visible row. |
| `components/workspace*.tsx`, `research-edit.tsx`, `chat-form.tsx`, site actions | Research can seed an unsent instruction; that is not a prepared preview. | Distinct prepare, pending, preview, review and publish states for both website engines. |
| `app/c/[customerId]/{content,jobs,analytics,runs}/`, `lib/ratings.ts` | Different jobs, saved feedback and results have different meanings. | Trace each status and action to its owner; never reuse relevance ratings for deferral, read status or approval. |
| `components/{section-nav,studio-shell}.tsx`, `app/workspace-system.css`, `lib/auth.ts` | Navigation, motion and permitted customer scope already exist. | Reuse the real shell and enforce scope on every list, detail, count, mutation and restored URL. |

Proposed read shape, not a new database schema:

```text
Decision: key, business, site, target, version, state, belongsTo,
          blockedReason, primaryAction, consequence, evidenceRefs,
          waitingSince?, dueAt?, sourceUpdatedAt, eligibility
Evidence: source, recordId, version?, observedAt?, publishedAt?,
          period?, classification, permittedValues, limitations, relatedRefs
Coverage: source, scope, checkedAt, lastSuccessAt?, status,
          total?, nextCursor?, limitations, requiredForDecisionCount
```

Derive actions from a server-owned allowlist and existing routes. Persist only genuinely new user intent. Before adding storage, document current identity stability, decision version semantics, retention and reconciliation. If no suitable record exists, propose a minimal viewer/business/site/decision/version deferral record with resume time and clear behavior. Personal Later must not silence a shared obligation for colleagues. Keep approval ownership authoritative in the existing workflow.

**Prepared work policy:** reuse finished artifacts first. If no artifact exists, offer explicit preparation through the existing draft path and show progress, cost constraints and failure recovery as applicable. Proactive generation, budgets and new automation need a separate decision. No “I prepared…” without an artifact ID and accessible preview.

**Agency boundary:** audit current access before building portfolio mode. Never equate an operator's `/c/all` with an agency entitlement. Compute permitted businesses on the server; distinguish can view, edit, request review, approve and publish. Test denied direct links, counts, caches, stale tabs, role removal and concurrent approval. Where assignment or client approval does not exist, document the missing contract, do not simulate it. Shareable snapshots, external invitations, exports and bulk actions are separate later slices, not prerequisites for a useful dashboard.

## 7. Delivery sequence and exit gates

Each phase produces a reviewable artifact. Use one small change per concern, independently reversible, and keep legacy deep links. Do not begin a broad visual rewrite before phases 0–2 pass.

| Phase | Deliverable | Exit gate |
|---|---|---|
| 0 · Audit and baseline | Route inventory, screenshot atlas, action/state matrix, data lineage and access matrix. Record timings, steps, wrong turns and missing evidence for the journeys above. | Every existing action has an owner, real source, permission, effect and destination. Identify unknowns and preserve professional tools. |
| 1 · Design the decision model | Classify representative real, redacted records; create edge-case fixtures and exact copy. Map “must”, “could”, “know” and “waiting”. | Owner and specialist independently agree on what blocks work. No optional SEO item or system-only error raises the required count. |
| 2 · Clickable prototype | Today → Research → evidence → proposed edit → existing review → receipt, plus compact and portfolio variants. Use realistic content lengths and a zero/partial/error day at phone and laptop widths. | Run the tests below. Choose hierarchy and navigation, record changes to SPEC, agree on what not to build. No production writes. |
| 3 · First working slice | Build shared attention rules, coverage, focused decision, evidence panel and compact list. Connect one real read-only signal to an existing guarded review in a disposable workspace. | Trace one item end to end including a changed revision, failure, duplicate and second viewer. No false all-clear or accidental publish. |
| 4 · Today and Research | Replace mixed Today; deliver business topics, dated sources, complete filters, saved retrieval, return navigation, real Later and status receipts. | Find an older saved story directly. A replaced review resurfaces. Repeat news cannot manufacture a new change. Existing links and ratings work. |
| 5 · Professional depth | Apply the same evidence and density patterns to SEO and Results; preserve full work tables, measurement classes, pagination and drill-down. | Reconcile sampled outputs with source records. Specialist can reach underlying data in at most two interactions, return to the same row and keep filters. |
| 6 · Execution surfaces | Website, Posts, Jobs, Activity, setup and settings. Make every review, failure and recovery state explicit. | Both editors and content flows preserve immutable reviews, explicit approvals, verified release and rollback boundaries. No old tool lost. |
| 7 · Agency workflow | Authorized portfolio summary, compact filters, waiting-on-client and safe return to client context. Split entitlement changes from UI work if needed. | Two disjoint portfolios cannot discover each other's data. Verify client identity at every consequential action. No multi-client publish shortcut. |
| 8 · Acceptance and release | Cross-surface usability replay, accessibility, performance, field parity, release notes, rollback rehearsal and support checklist. | Approved release only. Prove changes on disposable data; one shared release, no per-business rollout list. Verify live build, route, traffic and read-only checks afterward. |

## 8. Research protocol and acceptance scorecard

Test comprehension before asking about visual preference. Recruit at least five busy owners and five professionals across SEO, design and agency work for a formative round. Include people who report difficulty with interruptions or dense screens; do not assume a single attention style. Capture consent, use anonymized fixtures and record errors as well as success. These are proposed targets, not measured results.

| Test | Prompt and target |
|---|---|
| Five-second read | Hide the first screen. “What must you do? What can wait?” At least 4/5 in each group answer both without help. Repeat on a zero day. |
| First click | “Check the change without publishing.” At least 4/5 in each group choose the correct first action. Nobody confuses review with release. |
| Complete and leave | Resolve one simple factual decision, explain the result and leave in under 90 seconds without coaching for at least 4/5 owners. Do not time-pressure sensitive approvals. |
| Interrupted session | Defer, switch contexts, return and resume the correct business and version. No lost input or wrong-client action. |
| Trust and provenance | Find the exact query, period and source; distinguish estimate from observation. At least 4/5 professionals succeed within two interactions from the item. |
| Dense work | Locate one relevant item in 30, inspect it, return to its position. Compare task time and errors with the existing board. |
| Missing data | Simulate a failed required source and a separate optional outage. No participant concludes that unchecked work is complete. |
| Agency | Find what is owed by the agency versus the client, then switch clients. Any unauthorized disclosure or wrong-client mutation blocks release. |

Run desktop and mobile with short and long titles, keyboard only, reduced motion, zoom, slow network, failed requests and repeated clicks. Compare baseline and prototype with counterbalanced order. Record the first phrase a participant misunderstood; revise the interaction before adding a tooltip. Re-test failures with fresh participants.

Engineering checks: classifier tests, API contract fixtures, server authorization and isolation tests, browser journeys at 320/390/768/1440 px, focus restoration, production build, typecheck, lint and existing review/publish regressions. Measure p75 LCP ≤2.5 s, INP ≤200 ms and CLS ≤0.1 where field data exists; otherwise report lab results separately. Verify initial request count stays bounded as history grows. Avoid logging customer text, raw evidence or draft contents in product analytics.

Measure correct first action, time to understand, completion without assistance, false urgency, lost context, evidence retrieval and wrong-scope actions. Do not optimize for session length, clicks, number of drafts created or approval rate. A well-informed decline is success.

## 9. First review package

Before building the new shell, bring back **three working scenarios**, not three decorative themes:

1. A busy day: one blocking review, nine optional proposals, a duplicate alert, two useful headlines and a job still running.
2. A quiet day: no required work, an older saved story and one unavailable optional source. Toggle a required source failure to show how the answer changes.
3. An agency interruption: compare 30 rows, inspect one original source, switch business, return to a superseded review and recover safely.

For each, provide the current screen, proposed phone and desktop version, exact source-to-screen mapping, clickable behavior, known missing data and test results. The decision at this review is whether people understand their next action and can verify it. Styling follows that evidence.
