# Lifecycles

Every long task in this platform is one queue message plus one D1 row that holds the state. The
row is the claim: a retried message, or a second delivery of the same message, finds the work
taken and does nothing. This page follows each kind from the request that creates it to the row
that records its end.

## The queue and the clock

`apps/web/worker.mjs` is the Worker entry. It re-exports OpenNext's handler and adds `queue`
(`apps/web/worker.mjs:31`) and `scheduled` (`:73`) under the default export — a named `queue`
export is not seen and attaching a consumer then fails.

One queue, `SITE_JOBS` (`wh-site-jobs`), carries two discriminated kinds: content-job work and
site work. A message runs only when its own guard validates it:

| Branch | Guard | Runs |
| --- | --- | --- |
| content job | `isContentJobMessage` (`apps/web/worker.mjs:40`) | `runContentJob` in a Cloudflare request context |
| site job | `isSiteJobMessage` (`:55`) | `runSiteJob` |
| anything else | fallthrough (`:61`) | logged and acked; never treated as a build |

A content job that comes back `running` with a live lease is re-sent after
`GENERATION_POLL_DELAY_SECONDS` (20 s, `apps/web/src/lib/content-jobs.ts:712`) so observing a
generation never starts a second one and never becomes a hot loop (`apps/web/worker.mjs:44-50`).
A thrown error retries the message after 30 s (`:67`); the row still says pending, and after the
last attempt the work reads as failed with its reason.

The cron is `* * * * *` (`apps/web/wrangler.jsonc:7`), and it does admission and lease recovery
only — the queue owns execution (`apps/web/worker.mjs:72`):

| Order | Sweep | Where |
| --- | --- | --- |
| 1 | Recover expired executions (batch of 10, scheduled drafts only), re-dispatch each | `recoverExpiredExecutions` (`content-jobs.ts:945`), `dispatchContentJob` (`:1842`) |
| 2 | Admit due scheduled drafts within a per-minute budget (claimed / missed / blocked) | `sweepScheduledDrafts` (`apps/web/src/lib/scheduled-drafts.ts:351`), `claimDueOccurrences` (`content-jobs.ts:868`) |
| 3 | Weekly market research | `sweepMarketResearch` |
| 4 | Tenant provisioning retries with backoff | `sweepTenantProvisioning` |
| 5 | Pending site mail-forwarding rows | `sweepMailForwarding` |
| 6 | Fail a container publish whose grant is >30 min past expiry | `sweepStalePublishGrants` (`apps/web/src/lib/publish-grants.ts:285`) |
| 7 | Staged-asset GC, only when the tick's UTC minute is 17 | `sweepSiteStagedAssets` (`apps/web/src/lib/site-assets-ops.ts`) |

Sweeps 3–7 are wrapped so a failure is logged and left for the next tick; none of them can stop
content-job admission.

## Site jobs

`SiteJob` is the union at `apps/web/src/lib/site-jobs.ts:31`; `runSiteJob` (`:241`) dispatches it.
Each kind claims its own row — the brief for a build, the step for a creation, the message and its
answer for a turn.

| Kind | Work |
| --- | --- |
| `tenant-provision` | `processDueTenantProvisioning(customerId)` — one idempotent provisioning step |
| `site-create` | `runSiteCreation(siteId)` |
| `first-build` | atomic `claimFirstBuild`, owner photos into media, then the build writers |
| `chat-turn` | `runChatTurn`; on a follow-up, schedules `chat-collect` |
| `chat-collect` | `collectChatTurn`; re-schedules itself with backoff until `shippedAt + COLLECT_UNTIL_MS`, then clears the progress line |
| `release-watch` | `watchRelease` polls the container run for the release |
| `publish-review` | `runPublishOperation`; a busy lease reschedules instead of acking the work away |
| `review-freeze` | `resumeProposalReviewFreeze` for a frozen review attempt |
| `media-analysis` | `runMediaAnalysisJob` for one uploaded asset, in the owner's profile language |

The first three kinds (`tenant-provision`, `site-create`, `publish-review`) act by id alone. Every
other kind reads the site and returns unless it is `ready`; `first-build` then requires a brief and
an atomic `claimFirstBuild` — the brief alone also matches an imported site, and a build over
imported content has overwritten a customer's catalogue before.

## Content jobs

A content job is a standing definition (kind, instruction, locales, destination, schedule,
delivery authority), stored as `ContentJob` (`apps/web/src/lib/content-jobs.ts:78`). Claiming a
due slot freezes the definition into the run (`FrozenDefinition`, `:141`), so a later edit cannot
rewrite work already in flight. `DeliveryAuthority` is `draft` or `publish` (`:59`); a `draft` job
projects into the content ledger, and only a `publish` job writes through the destination.

An execution is a `ContentJobRun` (`:98`) with `stage`, `outcome`, `attempt` and its lease.
`runContentJob` (`:1410`) refuses to proceed unless the run is `running`, the message's
`definitionRevision` matches, and the lease is the caller's and unexpired; otherwise it returns
`lease_lost` / `not_running` without side effects.

Stages, in order:

| Stage | Written at | Meaning |
| --- | --- | --- |
| `claimed` | `claimDueOccurrences` (`:868`) or `claimManualOccurrence` (`:796`) | the slot is taken, lease issued |
| `destination_resolved` | `:1450`, `:1488` | adapter and capability check before any spend |
| `context_read` | `:1503` | the owner's context profile revision is pinned |
| `manifest_pinned` | `:1540` | the evidence manifest id/hash and its gaps are stored |
| `generation_submitted` | `:1622` | the editorial generation key is recorded |
| `generation_settled` | `:1649` | the generation result became an artifact hash |
| `draft_projected` | `:1684` | the draft exists in the content ledger |
| `delivered` | `:1769` | the destination entry id and revision are recorded |

Outcomes: `running`, `succeeded`, `held` (for example `approval_required` for a `publish` job whose
draft is ready, `:1699-1701`), `failed`, `missed` (a stale-revision slot retired before it spent
anything), and `delivery_unknown` — the write may or may not have landed.
`retryContentJobDelivery` (`:1080`) reconciles that last one by operation key instead of writing
twice. A generation handoff goes through the queue, not an inline poll.

## Held content changes

A turn on a site we host writes drafts and holds them in one `pending_changes` row
(`holdDrafts`, `apps/web/src/lib/site-pending.ts:369`); approving (`applyPending`) publishes the
exact revisions the owner was shown. Discarding (`withdrawPending`, `:958`) is not only a status
change: for an item with a live revision it clears that item's pending draft revision through
the content API (`discardDraft`, `site-publish.ts:624`), while an item the change created and
that has never been published has no staged revision to clear, so `discardDrafts` deletes the
row through the same content API (`deleteDraft`, `site-publish.ts:663`). A draft built on by a
later change, or a created item that has since been published or staged, is kept.

## Publish operations

One `publish_operations` row is one press. `createPublishOperation` (`publish-operations.ts:280`)
writes it as `queued`, and refuses when the site already has an active operation **or** a release
still `dispatched`/`running` — a competing press is stopped before any grant or release exists
(`:301-326`).

`runPublishOperation` (`:880`) claims the row atomically with a `run_token` and a lease. A duplicate
delivery while the lease is live calls `onBusy`, which the queue turns into a delayed reschedule; a
row left `running` by a crash is claimable once its lease expires.

| Field | Values |
| --- | --- |
| operation status (`:31`) | `queued`, `running`, `succeeded`, `partial`, `failed` |
| step status (`:32`) | `pending`, `running`, `succeeded`, `failed`, `uncertain` |
| content step names (`:563`) | `content:call:<n>` |

The steps are the operation's journal: a release step can be `uncertain` (the dispatch may have
run), which is why a rollback waits for `provesSameRun` rather than re-dispatching blindly.
`canRetryOperation` (`:369`) and `retryPublishOperation` (`:380`) are the only way a terminal
operation runs again.

## Releases

`site_releases` tracks a code release from dispatch to result. `ReleaseState` (`site-release.ts:48`)
is `dispatched`, `running`, `succeeded`, `failed`.

- `preflightRelease` (`:537`) checks the target, the template pin and the rollback rules before
  anything is dispatched.
- `startRelease` (`:603`) dispatches the container run and records the row.
- `saveReleaseResult` (`:313`) and `refreshRelease` (`:399`) read the run's journal back.
- `rollbackTargetProblem` (`:332`) and `previousRelease` (`:359`) decide what a rollback may target;
  `provesSameRun` (`:519`) decides whether an unresolved dispatch is the same run.
- The `release-watch` site job is the poll: the press does not wait inline.

A release never publishes content and a publish operation never carries both a release and a
content change (`publish-operations.ts:292-297`).

A press must build the commit the review was frozen from, not merely a branch of the same name.
`verifyStagedSource` (`:609`) reads the staged commit from the site's repository, compares its
tree with `staged_tree`, and proves the ref a press would read still names that commit: the opened
pull request's head, or the branch-only fallback's branch. It runs before any merge or dispatch,
so a difference — a moved pull request head, a branch that moved, a different tree — refuses the
press with "the source is not the one you were shown" and changes nothing on GitHub or in the
release rows. A legacy `code_propose` row with no staged revision has no frozen tree and keeps
releasing to the branch it names.

## Reviews

A review freezes exactly what the owner is about to publish. `SiteReviewStatus` (`site-reviews.ts:19`)
is `preparing`, `ready`, `publishing`, `published`, `failed`, `superseded`.

- `freezeReview` (`:236`) snapshots the source, proposal, change and content digest.
- `claimReview` (`:592`) takes it for publishing; `settleReview` (`:604`) /
  `settleClaimedReview` (`:627`) record the outcome.
- `reopenReviewForRetry` (`:646`) is the explicit retry path; `reviewContent` (`:675`) reads the
  frozen body back, and `restoreReviewContent` (`:700`) restores it.
- A review's `source` may not mix a proposal and a change (`mixedReviewProblem`, `:120`).

A branch that already exists can be held as a review without the workspace preparing a revision:
`POST /api/ops/stage-review` (operator token, `dryRun` allowed) reads the branch's ref, requires it
to be at the named commit, reads that commit's tree and first parent, and records the commit itself
as the revision (`rev-<sha12>`). It then calls `createProposal`, `freezeReview` and `markStaged` —
the same rows and the same supersede as the product's own staging — so the frozen review is what a
press would build and the next press is ordinary. Nothing is merged, dispatched or deployed.

### What can replace a review

`runChatTurn` routes owner messages. A workspace turn resumes a coding session. Both the
inline answer and `collectChatTurn` can call `recordWorkingCopy`, which considers a dirty
checkout, not whether the owner requested an edit. Freezing that proposal can supersede a
review staged from a different branch. An old document can then receive 409 on its remaining
asset requests. This is distinct from an asset missing in storage.

In a measured library question the workspace received the inventory after about six seconds.
It spent another 447 seconds on a 67-tool turn (100 seconds inside tools), produced derived
images in the checkout, and displaced an unrelated held review. Vision ran as separate jobs.
Diagnose this by comparing `chat_messages.created_at`, coordinator `jobs.timings_json`,
`chat_messages.turn_timings`, and `site_reviews.created_at` and `status`. A progress phrase
is not a timing or evidence that the corresponding action ran.

Library reads should use current `media_list` results plus stored analysis. A read must
not acquire an editable checkout or enter proposal creation. More generally, a write should
name the review it started from and its source tree. Compare both at freeze time: if the head
moved, preserve the work separately and show the conflict rather than replacing another draft.
This is a design constraint, not a claim that all workspace turns enforce it today.

See [preview delivery and browser checks](api/workspace.md#preview-delivery-and-browser-checks).

## Where a failure shows up

Nothing here relies on a log line to be correct after a crash. The queue retry is best effort; the
row is the truth. If the row says `running` with an expired lease, the next cron tick or the next
message claims it. If it says `delivery_unknown`, only `retryContentJobDelivery` may settle it.
