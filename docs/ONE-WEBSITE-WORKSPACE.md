> **Updated 2026-12-18 (ARCHITECTURE rules 7 and 8):** step 6 below is current. Earlier sections (2026-12-17): the preview/release path described in this document is replaced by container preview and publish; see [TENANT-FROM-ZERO.md](TENANT-FROM-ZERO.md) ("Preview and publish in the container").

# One website workspace

> **Order of work:** this plan is sequenced together with the platform architecture in `docs/ARCHITECTURE.md` ("One sequence for all three plans"). Follow that order.

**Edit the website. Deploy it privately. If the owner approves, publish that version.**

Use the same repository, lockfile, rendering code and build instructions for
preview and production. Change the target, credentials and content access.
Promote the tested artifact when possible. If a provider rebuilds, verify the
approved source tree and check the live result. A dev server is for fast edits;
it is not proof that the production build works.

## Final handoff — start here (step 6, rewritten 2026-12-18)

Two rules govern this: ARCHITECTURE rule 7 (the container edits, previews and publishes code under
a one-time owner grant; GitHub is only the remote) and rule 8 (content is live data, code is a
release). The earlier GitHub Actions workflow, `front-publish` environment and mixed
code+content approval are gone. Do not test, restore or harden them.

Rules for the run:
- Keep one workspace, one saved review per code version, and one publish lifecycle. Add no new
  services, queues or per-site switches.
- Reuse the existing pieces: `publish-operations.ts` journal, `site-jobs.ts` queue,
  `site-stage.ts` rollback target, the container publish path (`/api/internal/site-front`
  install, grants, `publish-result`) and `packages/sites/scripts/proof-lifecycle.mjs` for
  fixtures and retention.

### A. A code rollback cannot half-happen
A rollback publishes an earlier verified tree from the container as a new commit on `main`, under a
grant, exactly like a publish.

**Pass:**
- Interrupt after the commit is pushed, lose the publish-result response, restart and press twice.
  This must recover the same commit and the same release, with no second restore and no second
  publish.
- The site shows busy while the result is unknown.
- A failure after the push reports "source restored, not live".
- Only a verified live result completes the operation.
- A competing publish is refused and leaves no trace.
- Content is untouched throughout (rule 8).
- Platform and wix hostings are both covered; worker as a dry run unless the owner presses.

### B. Reverting one content revision is guarded
Undo of a CMS change restores one entry to a chosen earlier EmDash revision, as a conditional write
that compares the live and draft revisions the owner saw. It is never a whole-site rollback, and it
never publishes a draft the owner didn't choose.

**Pass:**
- A normal revert restores the intended content.
- A competing edit injected before staging, and again between staging and publish, is neither
  overwritten nor published; the owner sees a clear conflict.
- A lost response is reconciled before any retry.
- If the guard can't be expressed, the revert refuses before writing and says why.

### C. Retired
Wix credential delivery to the right preview was proven in step 4c (Susi: gateway-attached key,
refusals, container preview 7 routes / 0 errors).

### D. One code-only release cycle, end to end
On a disposable platform site, through the dashboard and the container path only:
1. code A;
2. code B;
3. engine fleet update keeping B;
4. dashboard rollback to A.

Throughout, content and media are edited live in the CMS and must stay exactly as edited across
every release and the rollback.

Also included:
- a stale or duplicate approval;
- an interrupted retry;
- an agent content write that stays a draft until published in the CMS.

Compare every approved tree with the anonymous live output. Check that the control site and fleet
defaults are unchanged, then delete every proof resource.

### Remove
- The mixed code+content approval path: one approval applying held CMS edits together with a
  release.
- UI copy that implies content needs the publish button.
- Agent content drafts go to the owner's "needs you" list and are published there or in the CMS.
  Pending changes that bundle content with code are no longer created.

### Stop rule
For each check record **PASS**, **FAIL** (reproduction, expected vs actual) or **BLOCKED** (the exact
permission, fixture or capability needed), with commit ids, test results, run ids and cleanup
evidence. Fix a reproduced failure against that check and rerun the affected path. When A, B and D
pass and the removal is shipped, step 6 is complete.

## What the owner sees

1. **Edit.** Show Live until an edit starts. Show workspace startup and retry
   if it fails. Keep one private repo per editable site, one sandbox, one
   coding agent, a warm dev server and browser. Keep every existing tool.
2. **Preview.** When the edit is ready, save the version before enabling
   Publish. Serve the actual site at one private URL in the frame and in
   fullscreen. Later edits must never silently change what a tab approves.
3. **Publish.** One click approves the code version on screen and deploys it.
   Content is not part of it: CMS edits are live when published in the CMS
   (rule 8). Show progress and the verified result.

## Acceptance contract — reference

### 1. Stop unintended writes

Start with [the mutation inventory](EDITOR-MUTATION-INVENTORY.md). In
`webmaster.ts`, preserve both drafts and menu edits or reject the combination
explicitly. In `site-pending.ts`, check the entire batch before any write:
reject missing update IDs, empty or incomplete expectations and unreadable
current values. Never guess another site when an idea's domain doesn't match.
Route editor publish shortcuts through the same approval check.

**Pass:** recording connectors show zero public writes before approval or
on a failed preflight, including a bad last item. No proposed edit disappears.

### 2. Save once, preview by ID

Reuse the dashboard's existing proposal storage. One site-scoped review ID
points to immutable source (commit and tree), content (stored bytes and hash),
exact proposed operations and the live versions they were based on. Keep these
outside the sandbox. The dashboard decides which review is current. A hash
checks bytes; it never grants approval.

The workspace renders the requested version. A preview read can restore it,
never recapture live data or select a different review. Reject superseded
requests with 409. Keep the existing private proxy. Use a stable file outside
Git for working content, replaced atomically. Verify the bytes as sent.
Remove duplicate number formatting, per-look review discovery and content
restarts as their replacements pass. No second renderer or new service.

**Use the site's native preview when available.** For previously published,
Git-connected Wix Editor/Studio sites, run `npx wix preview` once per code
review from the pinned checkout. Select **Local code**, not the default branch.
Save the returned URL with the review. Never use an HTML sketch for approval.
On a disposable Wix site verify access, embedding, latency and that the edited
code actually runs. Wix returns a shareable link, not a private access guarantee.
Its [CLI for Sites](https://dev.wix.com/docs/develop-websites-sdk/code-your-site/developer-environments/ides/git-integration/wix-cli-commands#wix-preview)
uses live HTTP functions. Don't assume it includes held CMS or Custom Code
changes. Block approval if the preview can't show the proposed result.

**Pass:** use two tabs through the dashboard. Check text, media, motion,
links, encoded paths, queries and network requests. A working edit appears
on the same reported PID and port; the old review stays fixed or returns 409.
Restore after sandbox deletion. Check access from another site is denied.
Target warm looks under 2 seconds, under 3 after edits, design turns 1–3 minutes.
Verify shutdown on success, failure and timeout, including child processes.

### 3. Publish the saved version

Claim the current review once per site in the existing job system. Recheck
source and CMS versions before writing. Reject stale approvals. Queue long
work; remove the blocking post-approval refresh. Record each external result
so a retry checks an uncertain outcome before repeating anything. Report
partial success honestly: a CMS write and a deployment aren't atomic.

Connected sites use their existing workflow. Hosted EmDash uses the protected
platform workflow: validate site, repo and expiring approval, verify the actual
checkout tree, and keep deployment secrets out of the build. Preserve the
installed compatible engine, database, media and bindings. Serialize against
engine updates. Storing a build must never change fleet defaults; promotion
requires an explicit compatible engine and frontend pair.

**Pass:** on disposable sites, compare the private preview with anonymous live
output for code, content (zero builds) and mixed edits. Try stale and duplicate
clicks, interrupt and retry, then edit again. Prove hosted A → B → engine
update retaining B → rollback to A. Check data, media, a control site and
fleet defaults. Component tests alone don't close this step.

## Delivery rules

Read `AGENTS.md` and `docs/SPEC.md`. Dashboard code is in `apps/web`, hosted
builds in `front`, `packages/sites` and `.github/workflows/build.yml`; runtime
code is in `/srv/headless-platform/apps/platform-workspace`. Follow each
checkout's instructions. Run affected tests and record observed results in
the change report, not this plan.

Debug by site and review ID: source tree, content hash, expected versions,
failed step, timings, workflow run and verified live versions. Never log secrets.

Keep automatic provisioning on hold until all three checks pass. Use verified
source, never reconstruct a repo from compiled assets. No per-site switches.
Use disposable fixtures only. No customer changes, pushes or rollout without
explicit authorization.
