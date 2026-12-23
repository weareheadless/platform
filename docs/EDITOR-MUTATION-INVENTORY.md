# Editor mutation inventory

Every path in this repository that a person or the assistant can take and ends in a
write, what that write lands on, and the gate in front of it. Written from the code on
`feat/collection-entry-delivery`, not from intent: where a write's destination could not
be established from this checkout, the entry says **not established**; where no test
exists, it says **no test**.

Scope is the dashboard (`apps/web`) and the platform half of the engine (`site/`,
`packages/`). The EmDash CMS admin itself is a dependency (`@emdash-cms/cloudflare`,
`emdash`), so its own write path is only described as far as this repository reaches it
(§J).

Baseline: `e3b76a3`.

Step-1 status (14 December 2026; applies on top of this inventory):
`b2d300d` makes Wix preflight reject missing ids, empty or partial expectations and
unknown tools before any read or write. `cb225cd` removes the newest-site fallback
from `readSiteForPage` and reports a held change as awaiting approval instead of
failed. `b79e7f8` records draft and menu holds from one turn in one pending change,
and refuses both when the draft hold fails. `ec58b64` removes the chat-dock bulk
publish shortcut (`publishAllAction`/`publishAction`); the pending-review approval is
the publish control. This closes entry 17's incomplete checks, entry 19 and G1.3,
G2.2 for the removed actions, G2.5 for the idea path, and G3; the rest of this file
describes the baseline.

S9 status (22 December 2026; supersedes entries 1–2 and the menu-hold entries): a chat
turn no longer holds anything. Its CMS writes stay drafts that the owner publishes in
Content (`turn-drafts.test.ts`). Menu writes are refused because menus are code
(`menu-is-code.test.ts`). `holdDrafts`, `holdMenuWrite` and `freezeHeldReview` are gone.
The approval path for `pending_changes` rows recorded earlier (`applyPending`,
`withdrawPending`) stays until S10. On a connected Wix site the connector's hold is gone
too: `content_create`/`content_update` write a Draft Items draft through the
`wix-content-destination` lane, a collection without drafts refuses the write, and
`content_publish`/`content_unpublish` are refused because the owner publishes in Wix
(`wix-drafts-only.test.ts`). An older held Wix row is refused on approval rather than
replayed; none existed when this landed.

S10 status (22 December 2026; supersedes section E's entries 15–18 and every "held row"
destination): content is no longer held for approval anywhere. `applyPending`,
`withdrawPending`, `approvePendingAction`, `discardPendingAction`, the review freeze and
the `pending_changes` readers are gone, and a publish operation that names a content
change is refused with "Content changes are no longer held for approval, so nothing was
applied." (`publish-operations.test.ts`). Rows already in `pending_changes` stay in D1 and
are inert. A code review is the staged commit built on the review host over the live CMS,
published by the press (entry 12).

## How to read an entry

Each entry states the **trigger** (who or what starts it), the **write** (file:line),
what it **lands on** (live site, draft, held row, source repository, deploy dispatch, or
none), the **gate** in front of it, and the **test** that proves that gate, by name, from
`apps/web/tests/`.

Baseline note: `holdMenuWrite` held ordinary menu writes, but `webmaster.ts:1520`
selected the draft hold instead of recording `turn.holds` when both existed, and Wix
rejected absent expectations without establishing completeness (entry 17). See the
step-1 status above for the fixes.

## Summary

38 paths, by where the write lands:

| Lands on | Entries |
|---|---|
| **Live site** (a visitor sees it, or a deploy is dispatched) | 8, 12, 13, 14, 15, 16, 17, 19, 21, 22, 23, 24, 25, 26, 27, 28, 34 — 17 |
| **Held row** (a prepared change a person must approve) | 2, 3, 7, 30, 31, 33 — 6 |
| **Draft** (the engine's draft revision; the live site is unchanged) | 1, 5, 18, 35 — 4 |
| **Source repository / proposal branch** (nothing deploys) | 9, 10, 11, 20 — 4 |
| Nothing (refused, a pointer, or messages only) | 4, 6, 32, 38 — 4 |
| Mixed or forwarded: the destination depends on the tool | 29, 37 — 2 |
| Not established from this checkout | 36 — 1 |

---

## A. An ordinary chat turn on a site we host (`emdash`)

### 1. The turn's content writes
- **Trigger** — the owner sends a message; `sendMessageAction` stores it and enqueues a
  `chat-turn` job (`apps/web/src/app/c/[customerId]/assistant-actions.ts:55`,
  `lib/site-jobs.ts:197-205`), which runs `runChatTurn` → `webmasterTurn`
  (`lib/webmaster.ts:1801`, `2128`).
- **Write** — `turn.connector.call(call.function.name, args)` (`lib/webmaster.ts:1153`),
  tool set `WEBMASTER_TOOLS` (`lib/webmaster.ts:45-68`).
- **Lands on** — draft. The engine keeps a draft revision; `readEntryView` reads
  `draft` and `live` separately (`lib/site-publish.ts:57-72`).
- **Gate** — the turn alone never publishes (see entry 2); the write tool list has no
  publish tool.
- **Test** — `turn-hold.test.ts`, "holds a change it could prepare, and shows it as the
  card the owner approves".

### 2. The publish of what the turn wrote
- **Trigger** — the end of the same turn: `answerTurn` → `finishTurn(..., hold = true)`
  (`lib/webmaster.ts:1609`, `2161`, `1434`).
- **Write** — `holdDrafts` (`lib/site-pending.ts:284`), called at
  `lib/webmaster.ts:1471`; the publish path `goLive` → `publishEntry`
  (`lib/webmaster.ts:1482-1485`, `1379`, `site-publish.ts:85`) is skipped by
  `if (!review)` (`lib/webmaster.ts:1466`, `1482`).
- **Lands on** — held row (`pending_changes`) plus a `pending` card. Nothing live.
- **Gate** — `review = hold && site.provider === "emdash"` (`1466`); a failed hold keeps
  the drafts and publishes nothing (`1469-1479`, `1486`).
- **Test** — `turn-hold.test.ts`: "changes nothing live when the hold fails, and says to
  ask again", "publishes nothing when the hold found nothing to approve", "is a no-op when
  the turn touched nothing". Helper: `site-drafts.test.ts`, "records the publish, the
  words it changes, and the revisions it was prepared from".

### 3. A menu write in the same turn
- **Trigger** — the model calls `menu_set_items` / `menu_update` during an ordinary turn.
- **Write** — `holdMenuWrite` (`lib/webmaster.ts:839`), reached from the loop branch at
  `lib/webmaster.ts:1109-1113`. It reads the menu through `menu_get` and records the
  call; it sends nothing.
- **Lands on** — held row (`turn.holds`), then `createPending`
  (`lib/webmaster.ts:1521-1526`, `site-pending.ts:405`).
- **Gate** — `turn.hold && MENU_WRITES.has(name)` (`1109`); only the first build reaches
  the branch that sends the call, because `hold` is false there (`1318`, `2436`).
- **Test** — `menu-hold.test.ts`: "is held, and the owner's approval is what performs
  it", "refuses before the site is written when the menu cannot be read".

### 4. A settings write in the same turn
- **Trigger** — the model calls `settings_update` on an ordinary hosted turn.
- **Write** — none. `settings_update` is absent from `WEBMASTER_TOOLS`
  (`lib/webmaster.ts:45-68`), so the call throws at `lib/webmaster.ts:1115`
  (`"… is not available to the webmaster"`).
- **Lands on** — nothing.
- **Gate** — the allow-list, checked twice (`1112`, `1115`).
- **Test** — **no test** (the refusal is only implied by the tool list).

### 5. A draft discard in the same turn
- **Trigger** — the model calls `content_discard_draft`.
- **Write** — `content_discard_draft` is in `DRAFT_TOOLS` (`lib/webmaster.ts:71`) and so
  is recorded as a touched entry (`461-479`); `holdDrafts` reads the entry and skips it
  when no draft is pending (`site-pending.ts:310-311`). The live revision is untouched.
- **Lands on** — draft (removal).
- **Gate** — none needed: a discarded draft is not live.
- **Test** — **no test** for the in-turn call (`site-drafts.test.ts` covers the
  `discardDraft` gateway, not this tool path).

### 6. Not a hosted write: the workspace's own edits
A chat turn on a site that has a workspace does not go through this section at all — see
§C, entry 10. The paths above are the ones a turn without a workspace takes.

---

## B. An ordinary chat turn on a connected site (Wix Headless)

### 7. Content writes
- **Trigger** — same chat path as entry 1; `connectorFor` returns the Wix connector
  (`lib/site-connector.ts:531-539`).
- **Write** — the hold branch `if (hooks.onHold && HOLDABLE.has(name)) return hold(...)`
  (`lib/site-connector.ts:330-333`). `HOLDABLE` is `content_create`, `content_update`,
  `content_publish`, `content_unpublish` (`330`). `hold()` reads the item with `wixGet`
  and records it; it does not write (`286-329`).
- **Lands on** — held row.
- **Gate** — `onHold` is passed only when the turn is a holding turn
  (`lib/webmaster.ts:1328-1330`), and `webmasterTurn` always passes `hold = true`
  (`2161`).
- **Test** — `site-hold.test.ts`: "is recorded with the words it replaces instead of
  being sent"; "is sent, and written to the undo ledger, only when the owner approves it".

### 8. The live branches that remain in the connector
- **Trigger** — any connector call made **without** `onHold`.
- **Write** — `content_create` → `wixCreate` (`lib/site-connector.ts:353-359`),
  `content_update` → `wixUpdate` (`361-373`), `content_publish` → `wixPublishItem`
  (`375-379`), `content_unpublish` → `wixUnpublishItem` (`380-383`). These return
  "Written. It is live on the site as soon as the site next reads the collection."
- **Lands on** — live site.
- **Gate** — only `onHold`'s absence. In production that means `startTurn(..., hold=false)`,
  i.e. the first build (`lib/webmaster.ts:2436`) — a path a connected site cannot reach
  because the first-build job requires a brief (`lib/site-jobs.ts:236`) and
  `site-connect.ts:87` creates a Wix site without one. See gap G1.
- **Test** — **no test** for the no-hold branch on Wix.

### 9. A code proposal in the same turn
- **Trigger** — the model calls `code_propose` on a site with `code_repo` mapped and a
  GitHub credential (`lib/site-connector.ts:538`).
- **Write** — `codePropose` (`lib/site-code.ts:114`): blobs, tree, commit, then the branch
  ref (`site-code.ts:134-156`) and a pull request; the row is `createProposal`
  (`lib/site-connector.ts:411`).
- **Lands on** — source repository (a branch and, usually, a PR). Nothing deploys.
- **Gate** — none during the turn: `code_propose` is not in `HOLDABLE`, so it is written
  while the owner watches the chat. It is a proposal, not a release — the note the model
  gets says so (`site-connector.ts:426-428`).
- **Test** — `site-code.test.ts`, "makes a branch and a pull request from exact
  replacements, and says nothing is live"; `code-proposals.test.ts`, "is not shown to
  another site".

---

## C. The owner's workspace turn (`agentTurn`)

### 10. The workspace's edit of the checkout
- **Trigger** — the same chat message, when `readSiteAgent` finds a workspace
  (`lib/webmaster.ts:1796-1800`). `askSiteAgent` runs the turn on the site's box
  (`lib/site-agent-api.ts:247`).
- **Write** — the turn edits the checkout; this repository records a proposal row with no
  branch: `createProposal` in `recordWorkingCopy` (`lib/webmaster.ts:1945-1991`).
- **Lands on** — proposal (a prepared revision and a preview), no live change.
- **Gate** — a release needs a staged branch: `startRelease` refuses a proposal with no
  branch (`lib/site-release.ts:266-272`).
- **Test** — `review-record-preparing.test.tsx`, "records one ready review once prepared";
  `site-review.test.ts`, "offers no press for a proposal that has no revision
  to publish".

### 11. The collecting job's write
- **Trigger** — a turn that outlived its job (`lib/site-jobs.ts:204`, `207-234`).
- **Write** — `saveMessage` and `recordWorkingCopy` only (`lib/webmaster.ts:2120-2123`);
  the turn itself already ran in the workspace.
- **Lands on** — proposal (same as entry 10) plus the answer row.
- **Gate** — none; it cannot reach a site write.
- **Test** — `site-job-chat.test.ts`, "answers the stored message on a ready site with no
  brief, without touching the build path".

---

## D. The first build

### 12. Pages, look, catalogue and sample removal
- **Trigger** — the owner's "build my site" press enqueues `first-build`
  (`app/c/[customerId]/opportunities/site-actions.ts:137`), which runs `firstBuildTurn`
  (`lib/site-jobs.ts:248`, `lib/webmaster.ts:2405`) → `buildFirstVersion` (`2434`).
- **Write** — `startTurn(database, site, deadline)` with `hold` defaulting to `false`
  (`lib/webmaster.ts:1318`, `2436`); `goLive` for the look's theme and code (`2505-2506`),
  the catalogue (`2568-2570`), each page (`2727-2728`), and `finishTurn(... hold=false)`
  at the end (`2769`, `1482-1485`); sample entries deleted with
  `siteApi(..., { method: "DELETE" })` (`2579`).
- **Lands on** — live site, as it goes.
- **Gate** — the first build itself: the owner pressed it, and the brief is claimed once
  (`lib/site-jobs.ts:237`, `claimBrief`).
- **Test** — `turn-hold.test.ts`, "still publishes as it goes on the explicit first
  build" (`finishTurn(..., false)` publishes; cards are attached, no pending row).

### 13. Clearing staging after the build
- **Trigger** — a first build that finished (`lib/webmaster.ts:2428`).
- **Write** — `setIndexable` → `POST /_emdash/api/settings` with `{ staging: false }`
  (`lib/sites.ts:240-242`).
- **Lands on** — live site (the site becomes indexable; visitors and crawlers).
- **Gate** — none beyond "the build finished"; not a held change and not shown as one.
- **Test** — **no test**.

### 14. Operator rebuild
- **Trigger** — `POST /api/ops/rebuild` with `OPS_TOKEN`
  (`app/api/ops/rebuild/route.ts:23-42`).
- **Write** — a snapshot, the conversation deleted, `rebuildSite`, then
  `firstBuildTurn(..., "weareheadless")` (`route.ts:36-42`).
- **Lands on** — live site.
- **Gate** — the shared operator token; no owner approval, no review.
- **Test** — **no test**.

---

## E. The owner's approval presses

### 15. Approve a held change on a site we host
- **Trigger** — the Approve form (`components/workspace-toolbar.tsx:47`,
  `app/c/[customerId]/preview/[proposalId]/page.tsx:224`) →
  `approvePendingAction` (`app/c/[customerId]/preview/actions.ts:86`).
- **Write** — a snapshot (`actions.ts:115-120`), then `applyPending` →
  `applyDrafts` → `gateway.publish` = `publishEntry` (`site-pending.ts:327`, `364`;
  `site-publish.ts:85`).
- **Lands on** — live site.
- **Gate** — `requireAccess(customerId)` (`87`), `readSiteForCustomer` (`89`),
  `change.site_id !== site.id` (`96`), `status !== "pending"` (`100`),
  `isCurrentReview(...)` (`104`, `lib/site-review.ts:107`), and per-call revision checks
  that refuse a stale change (`site-pending.ts:339-361`).
- **Test** — `site-review.test.ts`: "refuses a pending change belonging to another site,
  and says so", "refuses a change that is no longer pending, and says what it is",
  "refuses a superseded change from a stale page, so it cannot be published", "refuses a
  change the site has moved past, even in another table". `site-drafts.test.ts`:
  "publishes exactly the version the owner was shown, when she approves it", "refuses when
  the page moved under the change, and sends nothing". `site-pending-approval.test.ts`:
  "refuses a change held without knowing what is live".

### 16. Approve a held menu change
- **Trigger** — the same press on a change whose call is `menu_set_items` /
  `menu_update`.
- **Write** — `menus.apply` → `connector.call(tool, args)`
  (`site-pending.ts:198-201`, applied at `365-367`).
- **Lands on** — live site, in place (the engine has no menu revision;
  `site-pending.ts:143-148`).
- **Gate** — the menu must still hold exactly what the owner was shown
  (`site-pending.ts:352-357`, refusing with `stale`).
- **Test** — `menu-hold.test.ts`: "is held, and the owner's approval is what performs
  it"; "refuses to apply a held menu change once the menu moved".

### 17. Approve a held change on a connected site
- **Trigger** — the same press, `site.provider === "wix"`.
- **Write** — `connectorFor(database, site, { onWrite })` then
  `connector.call(call.tool, call.args)` in order (`site-pending.ts:517-525`), each one
  landing in `site_writes` (`site-connector.ts:274-282`).
- **Lands on** — live site.
- **Gate** — baseline: connection present, every call has an `expect` block, supplied
  fields compared before writes; non-create calls without an id skipped the read and
  `{}` compared no fields. Step 1 (`b2d300d`): whole-batch structural checks reject
  empty expectations, missing/blank ids, unknown tools and uncovered update fields
  before any read or write.
- **Test** — `wix-approval-preflight.test.ts`: "refuses the whole batch when the site has
  no connection", "refuses the whole batch when any call has no expect block", "refuses
  the whole batch when a current value cannot be read", "applies a value that is
  legitimately null when null is what was expected", "marks the change stale when the
  value genuinely moved". `site-pending.test.ts`: "replays the calls in order when the
  owner approves, and keeps every write", "refuses to apply over words that changed since
  it was prepared", "cannot be applied twice".

### 18. Discard a held change
- **Trigger** — the Discard form (`preview/[proposalId]/page.tsx:229`) →
  `discardPendingAction` (`preview/actions.ts:148`).
- **Write** — `withdrawPending` → `discardDrafts` → `gateway.discard` =
  `discardDraft` (`site-pending.ts:534-545`, `378-399`, `site-publish.ts:112`).
- **Lands on** — draft (removal). The live site is unchanged.
- **Gate** — status must be `pending`; a newer turn's draft is never thrown away
  (`site-pending.ts:387-393`).
- **Test** — `site-drafts.test.ts`: "throws the draft away when she discards it", "keeps
  a draft a later turn has built on, even when the older change is discarded".

### 19. Publish an entry from the workspace (removed in step 1, `ec58b64`)
- **Trigger** — baseline: `publishAction` / `publishAllAction` from the chat dock.
- **Write** — baseline: `publishEntry` per card id, after a snapshot.
- **Gate** — baseline: `requireAccess` + `readSiteForCustomer`; no `isCurrentReview`
  check, and `publishAllAction` trusted the entry ids in one message's `cards_json`.
  Removed in step 1; held changes are published only through pending-review approval.
- **Test** — `workspace-surfaces.test.tsx`: no separate bulk publish control.

---

## F. Code presses: the source repository and the deploy

### 20. Stage
- **Trigger** — the Stage press → `stageRevisionAction` (`preview/actions.ts:164`).
- **Write** — `stageRevision`: blobs, a tree, a commit and a branch ref
  (`lib/site-stage.ts:71`, `153-187`). Nothing is merged or dispatched.
- **Lands on** — source repository.
- **Gate** — `proposal.site_id !== site.id` (`174`), `status !== "proposed"` (`178`),
  `isCurrentReview` (`182`), and the same status guard again at the writing boundary
  (`site-stage.ts:82`).
- **Test** — `site-review.test.ts`: "refuses a proposal belonging to another site, and
  says so", "refuses a proposal that is no longer proposed, and says what it is",
  "refuses a proposal the site has moved past, so a stale page cannot branch it" (stage
  press). `site-stage-git.test.ts`: "commits the snapshot as one branch, over its base,
  and dispatches nothing".

### 21. Publish a revision
- **Trigger** — the Publish press in the design window → `publishRevisionAction`
  (`preview/actions.ts:212`).
- **Write** — `startRelease`: squash-merges the PR (`site-release.ts:284-301`), compares
  the merged tree with the staged tree (`313-325`), then dispatches `build.yml`
  (`327-333`). The release row is written after.
- **Lands on** — deploy dispatch (the site's own build publishes).
- **Gate** — `proposal.site_id !== site.id` (`221`), status (`225`), `isCurrentReview`
  (`230`), the tree comparison, and `WORKFLOW` existing in the repository
  (`site-release.ts:274-280`).
- **Test** — `site-stage.test.ts`: "merges the staged branch and builds it, after proving
  the merged tree is the staged tree", "refuses when the merged source is not the tree she
  was shown, and dispatches nothing".

### 22. Release a proposal from its own page
- **Trigger** — the release form on the change page → `releaseProposalAction`
  (`preview/actions.ts:287`).
- **Write** — the same `startRelease`, then a `release-watch` job
  (`preview/actions.ts:309-317`, `site-jobs.ts:88`).
- **Lands on** — deploy dispatch.
- **Gate** — `proposal.site_id !== site.id` (`293`), status (`297`), `isCurrentReview`
  (`302`).
- **Test** — `site-review.test.ts`: "refuses a proposal belonging to another site, and
  says so", "refuses a proposal that is no longer proposed, and says what it is", "refuses
  a proposal the site has moved past, so a stale page cannot publish it" (publish press).
  `site-release.test.ts`: "merges the pull request, then asks the repository to build that
  commit", "refuses a change that no longer applies instead of releasing something else".

### 23. Roll back to an earlier release
- **Trigger** — the Restore press → `rollbackReleaseAction` (`preview/actions.ts:258`).
- **Write** — `rollbackRelease`: a commit whose tree is the target release's, a
  fast-forward ref update, then `build.yml` dispatch (`lib/site-stage.ts:239-262`).
- **Lands on** — deploy dispatch.
- **Gate** — `!site || !target || target.siteId !== site.id` → redirect (`263`); the
  owner's own press; nothing automatic.
- **Test** — `site-stage.test.ts`, "restores the tree of the previous verified release, as
  its own row".

### 24. Front release dispatch
- **Trigger** — `dispatchFrontRelease` (`lib/front-dispatch.ts:74`).
- **Write** — a GitHub workflow dispatch of the platform's `build.yml` with a minted
  approval (`99-107`).
- **Lands on** — deploy dispatch.
- **Gate** — `frontApproval` mints it for exactly this dispatch.
- **Test** — `front-dispatch.test.ts` exists; **no production caller**: the only importer
  is the test (`grep` for `front-dispatch` finds no route or action).

---

## G. Undo, history and whole-site restore

### 25. Undo one chat turn
- **Trigger** — the Undo button (`components/webmaster-chat.tsx:120`) →
  `undoTurnAction` (`site-actions.ts:326-349`).
- **Write** — hosted: `restoreSnapshot` (`site-actions.ts:333`); connected:
  `revertWrites` → `applyTo` → `wixUpdate` / `wixPublishItem` / `wixUnpublishItem`
  (`lib/site-undo.ts:103-109`, `115-151`).
- **Lands on** — live site.
- **Gate** — the message must carry an undo point (`site-actions.ts:330-337`,
  `lib/site-undo.ts:154-165`); the point is cleared after use so it cannot run twice
  (`site-actions.ts:344`); every read is scoped `site_id = ?1` (`site-undo.ts:95`).
- **Test** — `site-undo.test.ts`: "turns a publish back into an unpublish, and the other
  way round", "leaves out what cannot be put back instead of guessing", "reads the undo
  point a message carries", "applies the plan and records the reversal in the same
  ledger". **No test** for the hosted `restoreSnapshot` branch.

### 26. Undo one change from the history
- **Trigger** — `undoHistoryAction`
  (`app/c/[customerId]/site/[siteId]/history/actions.ts:20`).
- **Write** — `revertWrites` (`:28`).
- **Lands on** — live site.
- **Gate** — `requireAccess` + `readSiteForCustomer` (`:21-24`); the ids are the turn's
  own ledger rows, re-read with `site_id = ?1`.
- **Test** — `site-undo.test.ts`, "applies the plan and records the reversal in the same
  ledger"; `site-history.test.ts`, "groups the writes a turn made into one entry, newest
  first".

### 27. Restore a saved version
- **Trigger** — "Review restore" in Saved versions →
  `restoreAction` (`site-actions.ts:293`).
- **Write** — `restoreSnapshot` (`lib/snapshots.ts:265`), called at
  `site-actions.ts:296`: `PUT` each entry then
  `POST …/publish` (`288-289`), `unpublish` (`292`), `menu_set_items` (`298`),
  `settings_update` (`303`).
- **Lands on** — live site, including menus and settings (which have no draft at all).
- **Gate** — the owner's own press inside a confirm surface
  (`components/webmaster-chat.tsx:154-172`); the snapshot is read with
  `site_id = ?2` (`snapshots.ts:257`).
- **Test** — **no test**.

### 28. Undo one publish
- **Trigger** — `undoAction` (`site-actions.ts:310`).
- **Write** — `undoPublish`: restore the earlier revision, then publish or unpublish
  (`lib/site-publish.ts:90-110`).
- **Lands on** — live site.
- **Gate** — the event must be this site's `publish` row (`site-publish.ts:92-94`).
- **Test** — **no test**.

---

## H. Paths that run without a person present

### 29. The queue consumer
- **Trigger** — `wh-site-jobs` (`apps/web/wrangler.jsonc:39`), consumer at
  `apps/web/worker.mjs:32-71` → `runSiteJob` (`lib/site-jobs.ts:185`).
- **Write** — every §D and §A path above, depending on the job kind: `first-build`
  publishes as it goes; `chat-turn` holds; `release-watch` writes a chat message only
  (`site-jobs.ts:88-115`).
- **Lands on** — live (first build), held (chat), nothing (release watch, site-create's
  own provisioning aside).
- **Gate** — the message shape (`isSiteJobMessage`, `site-jobs.ts:50-78`) and the row
  claims (`claimBrief`, `pendingChatTurn`, `site.status !== "ready"`).
- **Test** — `content-job-queue.test.ts`, "rejects an unknown message rather than running
  a site build with it" (by name: the shape cases at `:16-26`); `site-job-chat.test.ts`,
  "does nothing on a site that is not ready".

### 30. The autopilot lane
- **Trigger** — the timer or ops: `POST /api/ops/autopilot` with `OPS_TOKEN`
  (`app/api/ops/autopilot/route.ts`), `runLocked`/`fleet`
  (`lib/autopilot-lane.ts`).
- **Write** — `webmasterTurn(database, site, instruction, "autopilot")`
  (`lib/autopilot-lane.ts:255`), i.e. the held chat path (§A), and a second look that may
  correct it (`lib/autopilot-settle.ts:127`).
- **Lands on** — held row on a hosted site, held row on a connected one.
- **Gate** — the turn holds (`webmaster.ts:2161`); the idea itself passed
  `checkIdea` (`lib/idea-implement.ts`).
- **Test** — **no test** for the lane's write path (`idea-implement.test.ts` covers the
  verdict shape, not the turn).

### 31. An idea the owner implements
- **Trigger** — `implementIdeaAction`
  (`app/c/[customerId]/opportunities/implement-action.ts:64`).
- **Write** — `webmasterTurn(..., session.sub)` (`:166`) — the held chat path.
- **Lands on** — held row.
- **Gate** — the same hold. **But** `:185-189` treats "no `snapshot_id` on the reply" as
  "nothing went live" and marks the run failed; a held change never carries
  `snapshot_id` (`webmaster.ts:1490`, `1546` only set it when `changed.length`). See gap
  G3.
- **Test** — **no test**.

### 32. The scheduled sweep
- **Trigger** — `scheduled` (`apps/web/worker.mjs:78-90`). **No cron trigger is
  configured** (`wrangler.jsonc` has none; the comment at `worker.mjs:12-13` says so).
- **Write** — `sweepContentJobs` only, which enqueues content jobs; it never calls
  `runSiteJob`.
- **Lands on** — nothing on a site by itself.
- **Gate** — not activated.
- **Test** — `content-job-schedule.test.ts` covers the sweep's claims.

### 33. The operator assistant
- **Trigger** — `POST /api/ops/assistant` with `OPS_TOKEN`
  (`app/api/ops/assistant/route.ts:39`).
- **Write** — `webmasterTurn(database, site, text, "weareheadless")` inline.
- **Lands on** — held row (the same turn).
- **Gate** — the operator token; no customer session.
- **Test** — **no test**.

---

## I. Content jobs and CMS delivery

### 34. Publishing a delivered artifact
- **Trigger** — the queue (`worker.mjs:41-54`) after the owner approved the artifact
  (`app/c/[customerId]/jobs/actions.ts:123-130` sets the approval hash and dispatches).
- **Write** — `adapter.write({ …, action: "publish" })` (`lib/content-jobs.ts:1667`),
  which for Wix inserts/updates and publishes into the mapped collection
  (`lib/wix-content-destination.ts:531`, `539`, `546-547`).
- **Lands on** — live CMS of the destination. With a Draft Items or legacy-publish
  plugin, publish is an explicit call (`531`, `539`); with **no** draft surface the write
  is live at once (`546-547`, comment at `12-17`).
- **Gate** — `definition.delivery === "publish"` (`1623`), `run.assessment ===
  "verified"` (`1626`), `run.approvalHash` present (`1629`) and equal to the current
  artifact hash (`1632`); destination authorised for the tenant
  (`lib/content-destinations.ts:163`).
- **Test** — `content-jobs.test.ts`: "never delivers a held or unassessed artifact",
  "delivers an approved artifact once and never regenerates on a retry", "rejects a claim
  for another tenant and never exposes its job or run".
  `wix-content-destination.test.ts`: "creates a live item and returns its Wix timestamp".

### 35. A draft delivery
- **Trigger** — the same job with a draft-authority destination.
- **Write** — `insertItem`/`updateItem` into the drafts collection or with the visibility
  slot false (`lib/wix-content-destination.ts:512-519`).
- **Lands on** — draft.
- **Gate** — `wantsDraft`, and the draft surface must exist or the delivery is refused
  (`lib/wix-content-destination.ts:15-17`).
- **Test** — `wix-content-destination.test.ts`: "writes a Draft Items delivery into the
  paired drafts collection", "keeps a legacy publish-plugin draft unpublished", "refuses
  a draft action on a collection that can hold no unpublished delivery".

---

## J. Manual editing and the MCP surface

### 36. Editing an entry by hand in Content
- **Trigger** — a person in the engine's own admin at `/_emdash` on the site's hostname.
- **Write** — the engine's, not this repository's. The engine is a dependency
  (`site/package.json:21`, `25`); this repository only reaches it as a client
  (`lib/site-mcp.ts:11`, `packages/sites/src/provision.ts:317`).
- **Lands on** — **not established** here. In-repo evidence only says a data write is not
  live until a publish: `restoreSnapshot` `PUT`s data and then calls `/publish`
  (`lib/snapshots.ts:288-289`), and `publishEntry` is the `/publish` call
  (`lib/site-publish.ts:85`). Whether the admin's Save button publishes is not in this
  checkout.
- **Gate** — **not established**.
- **Test** — **no test**.

### 37. The MCP tool surface
- **Trigger** — any caller of `mcp(siteUrl, token, "tools/call", …)`
  (`lib/site-mcp.ts:11`), used by the connector (`lib/site-connector.ts:471`) and by
  snapshots (`lib/snapshots.ts:104-114`).
- **Write** — forwarded verbatim: `menu_set_items`, `settings_update` and every content
  tool. **No hold exists at this layer**: the hold decisions live in `runLoop`
  (`webmaster.ts:1109`) and in `finishTurn` (`1466`).
- **Lands on** — whatever the named tool does: live for menus and settings (see entry 27,
  where a restore writes them directly), draft otherwise.
- **Gate** — the caller's. There is no approval inside `site-mcp.ts`.
- **Test** — **no test**.

### 38. The internal read contract
- **Trigger** — the composed Worker's front (`site/src/pages/wh-content-v1.ts`).
- **Write** — none: the file exposes `site`, `entry` and `entries` reads of **published**
  content only (`wh-content-v1.ts:32-57`).
- **Lands on** — nothing.
- **Gate** — read-only by construction.
- **Test** — the browser checks in `docs/ONE-WEBSITE-WORKSPACE.md` (step 2); **no unit
  test** for the endpoint itself.

---

## The three questions

### 1. Can an ordinary chat turn on a hosted site change anything a visitor sees before the owner approves?

**No.** Every writing tool an ordinary hosted turn can call lands on a draft or a held
row; the two writes such a turn makes without approval are both non-live (a code
proposal, on a connected site only, and a draft discard). The chain that stops it:

- the tool list has no publish tool and no `settings_update`
  (`lib/webmaster.ts:45-68`), and both are enforced at `1112` / `1115`;
- menu calls, which have no engine draft, are turned into a held call before anything is
  sent (`lib/webmaster.ts:1109-1113`, `839-922`);
- the turn's drafts are held, not published: `review` at `1466`, `holdDrafts` at `1471`,
  and the publish loop behind `if (!review)` at `1482-1485`;
- on a connected site, every writing tool is `HOLDABLE` and `onHold` is set for every
  `webmasterTurn` (`lib/site-connector.ts:330-333`, `lib/webmaster.ts:1328-1330`,
  `2161`).

The two write paths a turn *does* perform without approval are both non-live:
`code_propose` writes a branch and a PR in the site's repository
(`lib/site-connector.ts:399-430`), and a draft discard removes a draft
(`lib/webmaster.ts:71`, `461-479`).

Proof: `turn-hold.test.ts` asserts `state.published` is empty after a full `finishTurn`
with `hold = true`, including when the hold itself fails; `site-hold.test.ts` asserts the
connector's `wixUpdate` is not called until approval; `menu-hold.test.ts` asserts the menu
call is not sent.

### 2. Can any path write to a *different* site than the one named?

**Not across tenants, and not to another customer's site — but a path can land on a
different site of the *same* customer.** The guards:

- `readSiteForCustomer` (`lib/sites.ts:169`) — the site must belong to the account; used
  at the top of every action (`preview/actions.ts:89`, `site-actions.ts:270`,
  `history/actions.ts:22`).
- the row's own site: `change.site_id !== site.id` (`site-pending.ts:471`,
  `preview/actions.ts:96`), `proposal.site_id !== site.id` (`174`, `221`, `293`),
  `target.siteId !== site.id` (`263`).
- the review must still be this site's (`preview/actions.ts:104`, `182`, `230`, `302`;
  `lib/site-review.ts:107`), and `latestPending` is read by `site_id`
  (`site-pending.ts:438-445`, test "is scoped by site, so two sites under one customer
  never share a change").
- the site id *is* the address: `siteApi` derives both URL and signed token from the id
  (`packages/sites/src/provision.ts:317-323`); a Wix call uses that site's stored
  connection (`lib/site-connector.ts:533`); undo reads `site_id = ?1`
  (`lib/site-undo.ts:95`); snapshots read `site_id = ?2` (`lib/snapshots.ts:257`).
- destinations are tenant-scoped: `destinationAuthorised` (`lib/content-destinations.ts:163`).

The exception is the idea/autopilot lane: `readSiteForPage` (`lib/sites.ts:133`) matches
the site by the idea's page host, and **falls back to the account's newest site** when no
host matches (`:157`). An idea about a page that is not on any of the account's sites is
implemented on the newest one. Guard: per customer, not per site. **No test.**

### 3. Which paths run without a person present, and can any of them publish?

| Path | Runs without a person | Can publish |
|---|---|---|
| queue consumer, `first-build` (`worker.mjs:57`, `site-jobs.ts:236-248`) | yes, once enqueued | **yes** — the first build publishes as it goes (entry 12) |
| queue consumer, `chat-turn` (`site-jobs.ts:197-205`) | yes | no — held (`webmaster.ts:1466`) |
| `chat-collect` (`site-jobs.ts:207-234`) | yes | no — writes the answer only |
| `release-watch` (`site-jobs.ts:88-115`) | yes | no — reads the run, writes a message |
| autopilot lane (`autopilot-lane.ts:255`, ops route) | yes, on a timer | no — held turn |
| idea implementation (`implement-action.ts:166`) | no (an owner press) | no — held turn |
| content-job delivery (`content-jobs.ts:1667`, `worker.mjs:41-54`) | yes, on the queue | **yes**, but only with a stored approval hash equal to the artifact (`1629-1632`) |
| scheduled sweep (`worker.mjs:78`) | handler exists, **no cron trigger** | no — content jobs only |

So two background paths can publish: the **first build** (no approval anywhere), and
**content-job delivery** (a person's approval recorded earlier, bound to the artifact hash,
`content-jobs.ts:1629-1632`). The first build is the only path that publishes with no
approval in the chain at all; it is the owner's own press that started it, and "live as it
goes" is the intended behaviour there (`webmaster.ts:1462-1465`).

---

## Gaps found, not fixed

### G1. Live writes outside the current-review check
1. `setIndexable` after a first build (`webmaster.ts:2428` → `sites.ts:240-242`): a live
   settings change made by code, not shown to the owner as a change and not reversible
   from Saved versions as a settings change.
2. The connector's non-hold branches (`site-connector.ts:353-383`) are guarded only by
   `onHold` being absent. `hold=false` is not provider-gated: if a Wix-provider site ever
   reaches `buildFirstVersion` (`webmaster.ts:2436`) — a brief is all it takes
   (`site-jobs.ts:236`) — its CMS is written live, unreviewed.
3. `publishAction` and `publishAllAction` use `siteAction` for account and site
   access. The bulk action (`site-actions.ts:91-101`) publishes every entry id in one site-scoped message's
   `cards_json` with no `isCurrentReview` and no per-entry stale check; it relies on the
   card list having been built correctly.
4. `POST /api/ops/rebuild` (`api/ops/rebuild/route.ts:42`) re-runs the first build — a
   live, publishing operation — behind a shared operator token with no owner approval.
5. `settings_update` and `menu_set_items` have no draft revision in the engine, so any
   path that calls them outside `runLoop`'s hold branch and `applyDrafts` writes live.
   `restoreSnapshot` (`snapshots.ts:298`, `303`) is such a path and it is correct only
   because a person pressed Restore.

### G2. Gates with no test
1. `restoreSnapshot` (hosted whole-site restore): `no test`.
2. `undoPublish` / `publishAction` / `publishAllAction`: `no test`.
3. `setIndexable`: `no test`.
4. `POST /api/ops/rebuild` and `POST /api/ops/assistant`: `no test`.
5. The autopilot lane's write path (`autopilot-lane.ts:255`) and the idea implementation
   (`implement-action.ts:166`): `no test`.
6. The connector's no-hold Wix branches (`site-connector.ts:353-383`): `no test`.
7. `settings_update` being refused in an ordinary turn (`webmaster.ts:1115`): `no test`.
8. `content_discard_draft` inside a turn: `no test`.

### G3. A report that contradicts the write path
`implementIdeaAction` decides the idea "failed" when the reply carries no `snapshot_id`
(`implement-action.ts:181-190`), but a **held** change never carries one: `snapshot_id` is
written only when the turn published (`webmaster.ts:1490`, `1546`). So on a hosted site an
idea whose change was correctly held is recorded as "nothing went live: …" and the run is
marked `failed`, while a pending change is waiting for the owner. `no test`. The same
shape exists in `autopilot-settle`'s reading of a turn's outcome.
