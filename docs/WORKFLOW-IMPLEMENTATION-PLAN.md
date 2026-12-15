# Scheduler and Cloudflare Workflows — implementation contract

15 December 2026 · proposed against dashboard `6d96568` · local design and proofs only.

Read `AGENTS.md`, `SPEC.md` §§7.8, 8.6, `WORK-HANDOFFS.md` and `ONE-WEBSITE-WORKSPACE.md`. SPEC governs. Resolve conflicts before implementation. Each numbered slice is a separate review. The first assignment is 0A and 0B only. No live triggers, migrations, customer jobs, model calls, publishing, provisioning or deployment. Do not change external service repositories. Use general DeepSeek Flash agents; coordinator accepts evidence independently.

## Architecture and scope

The Worker admits due occurrences. D1 owns commitments, authorization and receipts. The existing queue transports instructions. A Workflow coordinates **one occurrence**, not a tenant or a perpetual recurrence. External systems own their actual results. The first Workflow ends at an article draft; it cannot call a publishing adapter. Existing manual jobs, website builds, external timers and in-flight jobs retain their current executor. Never select an engine by business ID.

| Question | Authoritative answer |
|---|---|
| Is a suggestion work? | Only after a committed request with a stable origin; no automatic work from feed membership. |
| Who owes a decision? | Current actionable hold, authorized resolver and exact revision, not Workflow status. |
| Is a schedule active? | Enabled dispatch owner, healthy heartbeat and eligible job; show unavailable or paused otherwise. |
| Has work started? | External acceptance ID or executor acknowledgement, not a queue send. |
| Was it delivered? | Destination receipt per channel, not an artifact, approval or provider booking. |

## 0A · Read-only baseline

Implement the first-PR brief in `WORK-HANDOFFS.md` §4 exactly. Use `apps/web/src/lib/content-job-shadow.ts` and `apps/web/tests/content-job-shadow.test.ts`; prefer no production edits outside the new module. Defaults 20 due, 10 recovery, 15-minute grace (strictly greater is missed). Test preview vs real operations in separate disposable DBs; simulate 500 simultaneous one-off jobs with no generation. Report counts, first/last admission, oldest lag and query budget. A simulation showing missed work is expected, not permission to change policy.

## 0B · Independent reliability investigation

Reproduce `apps/web/tests/content-job-real-clients.test.ts` lost submit against the local HTTP stub. Trace generation key, serialized payload, timeouts, retry classification and replay. Determine whether failure is deterministic, timing-sensitive or stale contract. No edits until cause is reviewed. Separately track the collector 502/500 failure and missing worker environment in `WORK-HANDOFFS.md`; neither is fixed by scheduling more work. Require per-source freshness and healthy generation dependencies before activation.

**Gate 0:** coordinator replays focused tests, reviews diff, records baseline failures and confirms no external writes. Resolve ambiguity about paid resubmission before generation proof.

**0B source review, 15 December:** The local failure checked a poll counter that resets on confirmed queue acceptance. Test replay identity instead. The Editorial service checkout (`src/editorial/api.py:create_generation`, `service.py:create_post/_replay`, `store.py`) returns 202 on creation and 200 for a matching replay, rejects changed payloads, and uniquely indexes nonempty keys **within the Editorial tenant**. This is code inspection, not a live submission. `content-jobs.ts` resolves mapping again on retry. Before any Workflow submission persist the resolved external tenant and brief digest alongside the generation key. Revalidate current authorization; if tenant or digest changed, hold rather than sending even the same key. Test remapping after a timeout. Creation and enqueue are separate calls in Editorial; prove recovery from interruption between them or surface a stuck queue for reconciliation. A queued response proves identity, not eventual execution. Never switch keys to escape a hold.

## 1 · Disposable admission proof

**0A measured baseline:** 500 simultaneous one-off slots, first tick exactly on time: 320 claimed by minute 15 inclusive, 180 missed, backlog cleared at minute 24. Local claim path only: 2,025 statements (81 per page), no dispatch or generation. For the first simulation budget three 20-slot pages per minute, each a separate invocation, deadline before next tick. At baseline density that is 243 claim statements per full minute plus coordination; measure actual transactional costs separately. Target all 500 admitted by minute 8 under ideal conditions, within grace with delays. Do not run recovery on every continuation.

Use `apps/web/src/lib/content-job-schedule.ts`, `content-jobs.ts`, `worker.mjs` and migration 0030 as baseline. Keep existing `scheduled()` unbound. Inject clock, store and send function. Test on a disposable SQLite/D1 fixture, never remote production. No native Workflow schedule alongside Worker cron.

1. Enumerate eligible active due rows ordered by `(next_due_at,id)`, not offset. Compare current wall time for lateness; keep scheduled tick time for diagnostics. UTC instants, existing IANA recurrence rules. Test DST gaps/folds against existing behavior. If an outage spans many slots, report missed work using current policy; never generate catch-up bursts. Do not activate previously saved dormant schedules without a reviewed cutover inventory.
2. One bounded page per invocation. Begin with 20 admissions; add a versioned continuation message to the same queue when backlog remains. Bound a chain by tick ID, page budget and absolute deadline. Deduplicate pages with a D1 claim, expire abandoned claims, and yield to the next tick on exhaustion. Keep recovery bounded separately. No recursively unbounded queue loop. Reserve capacity for site builds; measure starvation with a skewed multi-business workload before choosing final caps.
3. For Workflow-owned slots use a single D1 transactional `batch`: guarded `INSERT … SELECT` from the current active definition matching revision and due instant, insert dispatch intent only for the newly generated run ID, advance `next_due_at` by compare-and-swap only when that occurrence exists. Guard hold/missed outcomes as well. Do not use `INSERT OR REPLACE`. Check affected rows; duplicate collisions reread the existing occurrence. Stale revisions do not dispatch. If a batch fails, no partial claim. Reconcile pre-existing orphan claims without creating a new run.
4. Admission and generation are separate. Persist accepted slots within grace; pace sends using measured provider limits. If limits are unknown, stop at a fake sink. Measure D1 queries/rows, CPU, queue lag, max active starts and per-business wait; compare against actual account limits. Stop if 500 simultaneous due jobs cannot be admitted within grace without starving other lanes.

**Gate 1:** two overlapping ticks, duplicated continuation, queue outage, expired page claim, stale definition, hold, pause/resume and 500 due slots. One occurrence per valid slot, zero repeated side effects. Prove bounded load on local Workers runtime before proposing activation.

**Local continuation experiment:** `tests/content-job-capacity.test.ts` admitted 500/500 by minute 8 (2,026 statements including empty scan). With continuation sends failing after tick zero, 140 missed. Under 400/75/25 simultaneous demand the last tenant first got work after seven minutes in one SQLite ordering. Fake queue and in-memory dedup only. Next compare two direct admission pages per tick plus one optional continuation, with round-robin selection within each due instant. Require all three tenants on page one and 500/500 within grace without continuations. Prove the direct-page D1 budget and atomic ownership before adoption; no provider calls.

**Fairness fixture:** 400/75/25 split, 7/7/6 on page one. All 500 admitted by minute 8 with continuations, minute 12 without. Test-local SQL, synthetic latency, no generation. Not a general fairness proof: recomputing rank on each page and breaking ties by job ID can repeatedly select the same 20 customers when more than 20 are due. Window ranking also sorts the entire due set. Before selecting production SQL, test adversarial IDs across 50 customers, older slots first, and bound first service to one round (three pages for 50) using a cursor across pages and ticks. Measure scanned rows, not only statements.

**50-customer result:** With grouped IDs, recomputing rank reached 20 customers in three pages; rotating after the last customer reached all 50 by minute 1. Both admitted 500 by minute 12 without continuations. The rotating query still sorts 300 candidates on the first page; actual scans unknown. Adopt rotation for the next proof only. Carry `(due_at,last_customer,sequence)` across ticks and advance only on committed admission. A page must also fill across sparse due instants, not spend a page per timestamp. Test restart, contention and rollback separately from selection.

**Atomic admission proof:** `tests/content-job-atomic-admission.test.ts` exercises a single one-off draft in local Miniflare D1. Run, pending dispatch, due clearance and cursor commit together; a stale snapshot changes zero rows. An instance ID collision must raise a constraint error, not be ignored: D1 rolled back the run and allowed retry after fixture repair. SQLite separately covers injected failures after each write. This is test-local SQL, not a production migration. Gate 1 remains open: combine rotation, sparse due times, recurrence and real executor fencing in a bounded page; measure local Worker load alongside site builds. Do not extrapolate local timings to hosted D1.

## 2 · Persistence and transport

Use the next free migration numbers (0046 onward at baseline). Add **only** the fields needed by the slice. Additive schema, no conversion of historical executions. Validate `tests/fixtures/fake-d1.ts` and local Wrangler D1 from both fresh and previously migrated DBs.

| Slice | Proposed D1 delta and constraints |
|---|---|
| Admission | `content_job_runs.executor TEXT NOT NULL DEFAULT 'queue_v1' CHECK(executor IN ('queue_v1','workflow_v1'))`, `transition_seq INTEGER NOT NULL DEFAULT 0`; index `(executor,outcome,lease_expires_at)`. `content_sweep_pages(tick_id,page_no,claim_token,expires_at,completed_at)` primary key `(tick_id,page_no)`; prune completed pages after the dedupe horizon. |
| Dispatch | `content_dispatch(run_id PRIMARY KEY REFERENCES content_job_runs(id),instance_id UNIQUE NOT NULL,state,attempt,next_attempt_at,claim_token,claim_until,last_code,updated_at)`; state restricted to pending/sent/started/uncertain/held; index `(state,next_attempt_at)`. One row per Workflow run. |
| Origin | `content_requests(customer_id,request_id,payload_hash,job_id,origin_system,origin_id,origin_revision,created_at)` primary key `(customer_id,request_id)`, FK to job. Verify site/project mapping and payload under authenticated scope. Same request + different payload → conflict. Preserve many explicit evidence links separately where needed. |
| Review, later | `content_decisions(run_id,version,artifact_hash,target_hash,state,actor,decided_at,event_sent_at)` primary key `(run_id,version)`; reuse canonical existing approval record where sufficient rather than storing two approvals. `content_deliveries(run_id,channel,target_hash,operation_key UNIQUE,state,external_id,receipt,updated_at)` unique `(run_id,channel,target_hash)` only if one receipt cannot represent all destinations. |

```ts
type StartV2 = { kind: "content-workflow"; version: 2; executionId: string; definitionRevision: number };
type SweepPage = { kind: "content-sweep"; version: 1; tickId: string; page: number; deadlineMs: number };
type WorkflowInput = { executionId: string; definitionRevision: number };
type ReviewWake = { executionId: string; decisionVersion: number };
```

Add validators beside the current queue discriminator. Reject unknown versions, oversized identifiers and non-integer revisions. Payloads contain IDs only. Load scope and authoritative fields from D1, never trust caller-supplied tenant or destinations. Every v1 consumer, lease recovery scan, resume and manual retry must reject Workflow-owned rows **before** executing effects. A v2 message cannot adopt a v1 row. Leave `site-jobs.ts` behavior intact.

**Dispatch transitions:** pending → sent after queue acceptance → started after creation or confirmation of the matching instance. Consumer may advance pending directly to started. Never regress started on a late send response. Use stable `article-v1-<run-id>` within Cloudflare ID constraints, token-fenced claims, capped backoff and a timed reconciliation scan for pending/sent. On ambiguous create, inspect the same ID before retry. If absence is inconclusive or retention elapsed, hold for reconciliation; never mint a replacement ID. A started instance that subsequently fails requires status reconciliation, not a second create. Persist only sanitized error codes. Ack after durable acceptance, terminal rejection or durable recovery ownership.

**Gate 2:** inject crashes before/after every batch, send, ack and create. Replay v1/v2 out of order. Verify wrong-scope IDs, stale leases and duplicate requests cannot start an effect. No prior-release consumer may receive v2 messages during mixed deployments.

## 3 · Cloudflare binding and draft-only Workflow

Add a named `ArticleDraftWorkflow extends WorkflowEntrypoint<Env, WorkflowInput>` in `apps/web/src/workflows/article-draft.ts`, re-export from `apps/web/worker.mjs` without replacing the default OpenNext handler. Proof config only: isolated bindings for D1, queue and `{ "binding":"ARTICLE_DRAFT","name":"article-draft-proof","class_name":"ArticleDraftWorkflow" }` under `workflows`. No `triggers.crons` or binding schedules. Confirm installed Wrangler schema, Worker types and OpenNext tracing. Use explicit `env` dependencies, not request globals surviving a sleep. If bundling or binding fails, stop and report; no extra Worker/service without review.

Use stable versioned step names. Persist D1 transitions conditional on executor, stage and transition sequence. Read existing results on replay. No network side effects outside `step.do`; no whole-executor wrapping, serialized secrets, content in step results or ten-minute leases across sleeps.

| Logical transition | Action and failure rule |
|---|---|
| admitted → evidence ready | Validate frozen article/draft/no destination and current eligibility before starting. Resolve mappings and evidence. Pin manifest/hash and context version. Empty evidence or unmapped identity → held. |
| evidence ready → submitted | Persist immutable submission identity and payload digest before HTTP. Reconstruct the same verified payload on retry or hold. Use existing `generation_key`. Persist Editorial ID. Never retry an ambiguous write until same-key semantics are proven. |
| submitted → assessed | Observe the saved post ID only. `step.sleep` between bounded reads; preserve current observation budget initially. Timeout → visible observation hold, never regenerate. Use unique step names by observation index. |
| assessed → draft receipt | Reuse existing assessment, artifact hash and locale output semantics. Verified draft → success; held/unassessed → explicit non-publishable status per SPEC. No destination write. |

Map these logical transitions to existing stage names before editing; do not create parallel UI statuses. Retry transient reads with explicit caps, never retry a business refusal as infrastructure failure. Initial proof uses local fake provider and Editorial only. Measure polls, steps, CPU, retained bytes, D1 and queue operations per successful, held and timeout run. Compare against §4 cost check in `WORK-HANDOFFS.md`.

**Gate 3:** build OpenNext, validate isolated Wrangler bundle and exercise queue → actual local Workflow runtime → stub → D1 receipt; kill/restart and replay. Assert one accepted generation, no CMS/live write, no orphan processes. Record any runtime limitations; remote disposable proof needs separate authorization.

## 4 · Review and delivery, separately approved scope

Do not retrofit publishing into the draft-only Workflow. For delivery-capable runs, validate existing adapter capability, exact artifact, target, base revision, locale, actor and authorization on the server. Save the decision transactionally before `sendEvent`; use `waitForEvent` with explicit timeout and a durable unsent-event scan. A wake is only a hint. Re-read D1 before waiting, after wake and after timeout. Early, duplicate, lost or stale events cannot authorize a write. Timeout leaves a findable pending decision; provide an explicit reconciliation path when the instance is no longer waiting.

Separate immediate generation, scheduled delivery and cancellation. Recheck scope and approval at the last guarded transition before dispatch. Once the destination may have accepted, mark unknown until read-back; never infer cancellation. Per-channel failures remain separate. Social stays draft-only until the existing cycle accepts a scoped, idempotent brief, reserves capacity, supports withdrawal and returns independent receipts. Do not add a dashboard-to-Cicero writer. No takeover of external clocks without a verified stop/start boundary.

**Gate 4:** two reviewers, changed revision, role removal, late event, cancelled booking, ambiguous receipt and mixed-channel outcomes. Test only against disposable adapters. Verify the same decision is counted once in Today and traceable through Jobs and Inspect data.

## 5 · Release and rollback checklist for a later approval

1. Record baseline version, active clocks, outstanding work, account limits and restore procedure. Resolve all earlier gates. Test rollback with queued v2, sleeping and uncertain runs. Protect unrelated working-tree changes.
2. Add schema, then deploy compatible readers/consumers with dispatch off, then verify isolated proofs. Only after approval start admissions at a recorded UTC boundary for the supported job class. Do not silently enable unsupported jobs, backfill old slots or use tenant flags. One shared Worker cron `* * * * *` only after load proof. Keep native Workflow schedules absent.
3. Observe heartbeat, oldest unclaimed due slot, dispatch age, unknown outcomes, duplicate effects, stale sources and marginal cost. Stop admissions immediately on duplicate external effects, scope mismatch or false approval. A missing heartbeat is an incident, not an empty inbox.
4. Rollback stops new admissions and continuation first, retaining compatible consumers, Workflow class/binding and reconciliation until all owned executions are terminal or explicitly quarantined. Never move in-flight work to v1, delete the ledger or roll back to a consumer that silently discards v2. Verify remaining external bookings independently.

For each PR return files, commands, pass/fail totals, baseline differences, forbidden-side-effect assertions, unresolved assumptions and cleanup. Coordinator independently verifies before progressing. No release is implied by passing tests.
