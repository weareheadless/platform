# Work, handoffs and clocks

Phase 0 dependency review · 15 December 2026 · dashboard `6d96568`, CrawlSEO web `62e6ba1`, worker release link `e73ac21`. Read-only inspection of code, unit configuration, recent service results and Cloudflare schedules. This is a proposed contract, not permission to activate automation. `SPEC.md` §§7.8 and 8.6 and the website review contract still apply.

**One work history, several executors.** The dashboard should answer: What was requested? Who accepted it? What is waiting on me? When will it run? What actually reached each destination? Each answer needs a record from the system responsible for it.

## 1. What actually picks up the work

| Entry point | What happens today | What is not established |
|---|---|---|
| Research → Draft article, SEO → Write article | Dashboard creates a manual, draft-only D1 content job, claims a run, dispatches via `wh-site-jobs`. The executor requests evidence and submits a brief to Editorial `/v1/generations`, then observes the generation. | Creating the job does not mean Editorial accepted it. The recommendation create call carries subject/instructions, not a structured opportunity ID. A finished draft has no publishing destination here. |
| Dashboard Jobs / assistant | A definition names kind, locales, delivery, optional destination and schedule. Immediate requests use the same queue. The Editorial client maps social to `social_copy`. | Social copy is not a booked Cicero post. A saved recurrence does not arm the clock. Check actual adapter capabilities per operation. |
| CrawlSEO article task | The Wix article path can submit an Editorial post via `/v1/posts`; `EDITORIAL_ARTICLE` jobs reconcile the post against an `AgentTask`. | Separate submitter and recovery path. No evidence that a dashboard draft and this task share a claim. Check eligibility and deployed configuration before offering either action. |
| Timed social cycle | Reads brand→site mapping and Cicero weekly receipts. If due, reuses or makes weekly briefs, can search CrawlSEO findings, calls Editorial for copy and verification, then Cicero for render and delivery. The normal timer path requests live publication and Instagram too. | The inspected editor does not claim a dashboard social job or a specific opportunity by ID. A consumed brief/render is not a delivery receipt. Verify each channel separately. |
| CrawlSEO social opportunity | `SocialPost` has a unique opportunity ID; `lib/social/publish.ts` defines a direct opportunity operation. | No caller of `publishOpportunity()` found in the inspected release's app/lib/scripts outside its definition. Do not infer the timer uses it. Check external callers and historical receipts. |
| Website Autopilot / editor | Autopilot selects detected opportunities, checks context, records `idea_runs` and may ask for input or start a website turn. Research can prefill an unsent editor instruction. | Neither a suggestion nor prefilled text is a submitted turn. An editor turn is not publication. Verify the current automation release policy separately. |
| Collector → dashboard | Reads lane records, posts normalized runs, then imports content. Observation only. | A missing imported record proves neither failure nor success. Never redispatch from an empty feed. |

Editorial is a writer and assessor, not the shared opportunity inbox. Its inspected `CandidateSource` supports local candidates or none, not a CrawlSEO client. Cicero owns render and social receipts; the social cycle decides what to attempt. The dashboard currently observes Cicero via the collector. Preserve that read boundary. No dashboard-to-Cicero write client is proposed.

### Runtime findings to resolve before relying on counts

| Clock or reader | Observed on 15 Dec | Consequence and acceptance check |
|---|---|---|
| `headless-collector.timer` | Latest inspected pass: 502 CrawlSEO jobs exceeded ingest's 500-run maximum. HTTP 400 aborts the sequential loop before social, Cicero, Editorial and content import. | Mark imported activity stale, independently of direct API views. Bound batches, isolate source failures and track last complete success per source. Replay 502 + another source, fail batch two, recover without duplicates or false freshness. |
| `crawlseo-worker.timer` | Midnight host clock. Service failed; journal reports Prisma missing `DATABASE_URL`. The ten-minute drain unit checks whether to **stop** an idle worker. | Confirm actual launch environment and pending work before restart. A working web API or successful drain is not proof of research scheduling or Editorial reconciliation. Prove both on disposable work. |
| Worker `scheduled()` | Cloudflare schedules API returned `[]`; no cron in `wrangler.jsonc`. The due sweep exists. | Show “Saved · automatic runs not active” unless a separate proven dispatcher exists. Audit due and held work before enabling anything. Test missed slots, DST, lease recovery, pause and manual runs. Never replay historical slots on activation. |
| `social-cycle.timer` | Mon/Wed/Fri 06:10 host time plus timer delay. Uses `/SOCIAL/social-cycle`, not the separate API checkout. Weekly cap defaults to three; scheduled receipts consume slots. | This is an eligibility check, not three guaranteed posts or an exact delivery time. Inspect per-brand results; skipped, held and partial delivery differ. |
| `headless-autopilot.timer` | Mon/Wed/Fri 06:20 host time plus delay, calls `/api/ops/autopilot`. | Independent website lane, not an article scheduler. Timer order is not a dependency or a lock. |

The two active APIs `editorial.service` and `cicero-web.service` run from `/srv/headless-platform/apps/{editorial,cicero}`. Confirm collector DB/brand paths point at the same records as those services; verify with matched IDs, not similar filenames. The independent social API also runs under `/srv`, unlike its timer. No end-to-end customer job was run for this audit.

## 2. Proposed common vocabulary and ownership

| Record | Authoritative owner | Meaning |
|---|---|---|
| Signal / opportunity | CrawlSEO | Evidence and proposed improvement. Many signals can support one request; one opportunity may justify several outputs. |
| Task | Existing assigning workflow | A person owes a decision or action. CrawlSEO `Task` tracks human assignment and outcomes; `AgentTask`, `SeoResearchTask`, queue jobs and notifications are not interchangeable human tasks. |
| Work request | Originating workflow | An explicit commitment to produce a particular output. For new dashboard content requests use existing Jobs. Keep externally owned work external. |
| Schedule / occurrence | Exactly one dispatch owner per request | Schedule defines when to try; occurrence identifies one attemptable slot. Manual requests have their own stable request ID. |
| Generation / artifact | Editorial or existing website workspace; Cicero for rendered media | Accepted external ID, source manifest, exact revision/hash, assessment and limitations. Held is a result, not a transient error. |
| Review / authorization | Existing guarded approval workflow | Who may decide, exact artifact, destination, channel and effect. New versions invalidate prior approval. No implicit approval from picking a topic. |
| Delivery / outcome | Destination adapter or Cicero; CrawlSEO for subsequent measurements | Per-destination receipt, provider ID, actual status and time; measurements have separate windows and baselines. |

**Keep three dates separate:** when to prepare, when someone needs to review (only if real), when a provider has agreed to publish. A planning slot, a queued run, and a provider-scheduled post are three different facts. Show the owner’s timezone and retain the source timezone and timestamp in Inspect data.

### Minimal handoff, not a new job engine

Start with a read projection over existing records. For missing joins, specify an additive typed reference on the originating request or a small link record only after checking existing stores:

```text
scope       business + site + validated external mapping
origin      system + record kind + ID + revision + evidence references
intent      stable request ID + output kind + locale + destination/channel
execution   owning system + definition/revision + occurrence + external job ID
artifact    ID + version/hash + assessment + required review reference
delivery    operation ID + channel + provider receipt + verified state
freshness   source + observed time + last complete read + missing coverage
```

References are optional until observed. Never join by title, timestamp proximity, model text or shared customer alone. Validate scope server-side on every traversal. Show unlinked legacy activity as such. Use the same references for Guided, Compact and agency views. Inspect data shows permitted original IDs, times, transitions and evidence, not secrets or arbitrary payloads.

1. **Before dispatch:** resolve existing explicit work links. Reopen matching active work. Distinguish an intentional second output from a retry. Persist the request ID before job creation; enforce uniqueness at the owning write boundary, including concurrent clicks. Job-level occurrence uniqueness alone cannot deduplicate two newly created jobs.
2. **At pickup:** a queue acknowledgement means queued. Only a persisted executor acknowledgement means picked up. Reconcile a lost response with the original generation key; do not invent a new request. For Editorial verify same-key resubmission with the pinned brief, not a nonexistent lookup-by-key route.
3. **At review:** surface only a concrete actionable hold to its authorized resolver. A technical failure goes to operations. If a correction changes the artifact, require a new review. Keep draft, approved, scheduled, live and verified distinct.
4. **At delivery:** verify the exact approved output and destination. Unknown write → reconcile before retry. One successful channel cannot hide another channel's failure. A scheduled provider receipt is not proof of publication. Never close the source opportunity solely because writing finished.
5. **At read time:** show source freshness and last known state. With incomplete required coverage, no “all done.” Rebuild a history from the records without resubmitting work.

## 3. Routing decision before integration

**Articles:** prefer dashboard Jobs for new dashboard requests. Preserve existing CrawlSEO tasks and their worker for in-flight work. Before exposing a second start action, prove a shared claim or route both entry points to one owner. Do not silently migrate historical tasks.

**Social:** leave the existing automatic cycle independent. Dashboard copy remains draft-only. A future “Send to social” needs an explicit accepted-brief contract with the cycle: scoped request ID, channel, approved revision, reserved slot, cancellation rules, acknowledgement, render ID and per-channel receipts. A failed or withdrawn approval cannot fall through to the current live publishing path. Agree whether explicit briefs replace a weekly slot or add capacity before enabling this. No second publishing timer.

**Tasks and calendar:** one combined read view, not one scheduler. Filter by business, responsible person, channel, preparation, review and publication. Display “managed by …” on external schedules. Offer pause/resume only to the owning system and explain whether already booked posts are affected. Personal Later never changes shared due dates, automation or provider bookings.

## 4. Scheduler decision — Cloudflare (proposed)

**One shared clock for platform commitments. One Workflow per accepted occurrence that needs coordination.** Keep the existing Worker `scheduled()` as the only dispatcher, initially on a one-minute UTC tick, after approval and capacity proof. It already calls `sweepContentJobs`. A native [Workflow schedule](https://developers.cloudflare.com/changelog/post/2026-06-02-cron-workflows/) can replace that tick later, never supplement it. No cron per customer, job or channel. Avoid creating 43,200 mostly idle Workflow instances per 30-day month for a minute sweep.

| Layer | Owns | Does not own |
|---|---|---|
| D1 | User intent, timezone, next due time, revision, claimed occurrence, durable business status, approvals, external IDs, receipts | External facts that have not been confirmed |
| Worker cron | Find due work, reconcile dispatch gaps, report heartbeat and lateness | Long-running work or publication |
| Workflows | Sequence steps, sleep between observations, wait for decisions, apply timeouts and bounded recovery | Authoritative approvals or permanent history |
| Existing queue | Short, independently retryable work and existing site builds, preserving the platform queue contract | Another polling or retry loop for a Workflow-owned step |
| Existing services | Research, writing, verification, rendering, website releases and delivery | A second clock for the same commitment |

### First proof: a scheduled article, draft only

1. Save “Prepare a draft every Monday at 09:00 Europe/Paris.” Preview next local dates, including DST. `next_due_at` is the UTC index, not the user's recurrence rule. Run now and the clock share the claim path but have different occurrence IDs. A suggested opportunity alone creates neither.
2. Claim `(job, revision, slot)` once using the current unique constraint and frozen definition. Hand off through the existing queue. For Workflow-owned runs the consumer starts or reconciles an instance keyed by the run ID; it does **not** also run the legacy executor. Persist dispatch intent before sending. A crash between claim, send, create and acknowledgement must converge on that instance. Never recreate a completed effect after Workflow retention expires.
3. Extract reusable steps from `runContentJob` rather than wrapping the entire executor in `step.do`. Pin evidence, persist generation key, submit, persist Editorial ID. Observe with bounded `step.sleep` + status reads; later accept authenticated completion events if available. Do not hold a ten-minute D1 lease during a wait. Fence individual transitions and exclude Workflow-owned waits from the legacy expired-lease sweep.
4. Store the artifact and assessment. End draft-only runs with a draft receipt. If review is required for another delivery mode, commit the versioned decision to D1 first. Use [`waitForEvent`](https://developers.cloudflare.com/workflows/build/events-and-parameters/) only as a wake-up; re-read scope, permissions, version and approval before acting. On timeout reconcile the record, leave unresolved work visibly pending, never auto-approve. Test early, lost and duplicate events.
5. Future delivery: reserve a separate authorized operation per channel and exact revision. Check cancellation and expiry immediately before the write. Confirm the provider receipt; reconcile ambiguous writes, never blindly repeat. Changing a future recurrence, cancelling an active run and withdrawing an external booking are three different commands.

### Activation gates

- Read-only shadow sweep first: query due rows without calling the mutating claim/recovery functions. Report prospective claims, holds, late slots and recoveries. Check current mappings, downstream health and backlog. Do not enable a trigger merely to see what happens.
- Current bounds: 20 due rows and 10 recoveries per sweep, 15-minute lateness window, 10-minute lease; Editorial observation currently requeues up to 24 times at 20-second intervals. Simulate 500 simultaneous due jobs: at 20/minute the last batch cannot fit the window. Prove fair bounded continuation, downstream concurrency limits and recovery under outage. Distinguish timely admission from delayed generation. Do not silently backfill missed work.
- Prove duplicate ticks, schedule edits during dispatch, a paused schedule, winter/summer transitions, stalled executor and unknown submit. Monitor last successful sweep, oldest unclaimed slot, dispatch gaps, review age and last receipt by source. Rehearse stopping new admissions while preserving in-flight ownership.
- Prove queue → Workflow bindings with the actual OpenNext build on disposable infrastructure. Keep legacy jobs on their recorded execution path until terminal; no per-tenant rollout. Do not move social, Autopilot or CrawlSEO clocks until their owners expose claim, status and cancellation semantics and the previous dispatch path is disabled for that responsibility.

### Coding-agent handoff — first PR only: prove the clock without running it

Read `AGENTS.md`, `docs/SPEC.md` §§7.8, 8.6 and this section. Work in `apps/web`. This is a diagnostic and tests, not an activation. No schema changes, production reads, cron binding, queue messages, external HTTP, model calls or changes to downstream services. Leave `worker.mjs` and `wrangler.jsonc` untouched.

1. Baseline `npm test -- tests/content-job*.test.ts` and record any existing failures, especially lost-submit. Inspect `src/lib/content-jobs.ts` (`claimDueOccurrences`, `openHold`, `recoverExpiredExecutions`, `sweepContentJobs`) and `src/lib/content-job-schedule.ts`. Do not call a mutating sweep in a dry run.
2. Add `src/lib/content-job-shadow.ts` exporting `previewContentSweep(database, nowMs, limits?)`. No endpoint. Accept an explicit UTC instant. Reuse read-only queries and extract pure decisions where possible; keep live write semantics unchanged. Default bounds match production (20 due, 10 recovery). Return separate lists of `{jobId, revision, dueAt, decision}` and `{runId, decision}`, per-list `hasMore` via one extra row and oldest eligible age. No bodies, credentials or instructions. A bounded page is not a total.
3. Mirror actual precedence: inactive/future excluded; late by **more than** 15 minutes → missed; open blocking hold → blocked; otherwise claimable. Distinguish an existing `(job_id, definition_revision, occurrence_key)` from a new claim. For expired running executions distinguish exhausted from recoverable, including the submitted Editorial exception. Preview is advisory: never pass its result as authorization to execute.
4. Add `tests/content-job-shadow.test.ts` using the existing disposable DB harness. Compare preview against actual claim/recovery results on separate identical fixtures, with fake dependencies only. Assert unchanged tables and zero side effects on preview. Cover exact lateness boundary, paused and replaced revisions, duplicate slot, open hold, null/expired/live lease, exhausted attempts, submitted post, empty result and both page limits. For tied due times compare classifications without assuming undefined SQL ordering.
5. Simulate 500 simultaneous slots at one-minute intervals on fixtures. Report first/last admission time, missed count and backlog per tick. This PR must expose the capacity gap, not hide it by changing the lateness window. Include one proposed bounded continuation strategy and its D1 query budget for review.
6. Run `npm test -- tests/content-job*.test.ts`, `npm run typecheck`, `npm run lint`. Return changed paths, baseline vs final, simulation output and unresolved risks. Stop here. Do not commit generated build metadata. Approval of this diagnostic is not approval to activate a schedule.

**Before a Workflow implementation PR:** settle atomic dispatch/recovery transitions, queue message version and single-executor ownership, bounded admission under load, OpenNext binding proof, and lost-submit reconciliation. Provide a separate tested migration and rollback plan before changing live ownership. The proof above does not establish any of these.

### Cost check for the disposable Workflow proof

Use [Cloudflare pricing](https://developers.cloudflare.com/workflows/reference/pricing/) at review time. Record instances, steps per outcome (including long waits and polling), active CPU milliseconds and retained state size. Keep step outputs to IDs and compact status, not article bodies. Report queue operations, D1 reads/writes and paid generation separately. Waiting consumes no idle CPU but stored state counts. At December 2026 Paid rates, 100,000 runs × 20 steps = 2M steps, $12 step overage if all 500k included steps were available. This is not a total bill.

## 5. Acceptance order

1. **Reliability first:** resolve collector and worker failures separately. Inventory pending occurrences, leases, holds, booked posts and active clocks read-only. Check the existing lost-submit regression in `apps/web/tests/content-job-real-clients.test.ts`. Do not turn on a clock as a diagnostic.
2. **Trace before wiring:** reconstruct one real historical article and one social delivery end to end using authorized redacted IDs. Mark every missing link. Verify candidate sources, external callers, DB paths, clocks and approval ownership. Require evidence of pickup before promising it.
3. **Disposable proofs:** double click, two entry points, lost submit, stale approval, skipped slot, worker restart, partial channel success, unknown receipt, revoked access, failed collector. Assert no duplicate generation, no unintended live write, no wrong-client disclosure.
4. **Prototype gate:** show the same history on Today, Research, Jobs/calendar, Posts and Inspect data. Demonstrate “draft requested”, “waiting for you”, “booked externally”, “partly delivered” and “cannot check”. Count one decision once. Approve the ownership and social policy before implementing cross-system writes.

### Primary code references

- Dashboard: `apps/web/src/app/c/[customerId]/{opportunities/write-article-action.ts,site/[siteId]/feed-actions.ts,jobs/actions.ts}`, `apps/web/src/lib/{content-jobs,content-job-routing,editorial-client,autopilot-lane}.ts`, `apps/web/worker.mjs`, `collector/src/index.ts`, `packages/contracts/src/ingest.ts`.
- CrawlSEO release: `prisma/schema.prisma`, `scripts/job-worker.ts`, `lib/agent-tasks/wix-article.ts`, `lib/editorial-service/article-task.ts`, `lib/social/publish.ts`.
- Timed social checkout: `scripts/{start-social-cycle.sh,social-cycle.ts,editor-post.ts}`, `lib/social/editor-agent.ts`. Service checkouts: Editorial `src/editorial/{service,orchestrator,providers/candidates}.py`, Cicero `web/app/{meta_publish,instagram}.py`.
