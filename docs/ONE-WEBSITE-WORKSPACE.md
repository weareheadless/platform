> **Superseded (2026-12-17, ARCHITECTURE rule 7):** the preview/release path described in this document is replaced by container preview and publish; see [TENANT-FROM-ZERO.md](TENANT-FROM-ZERO.md) ("Preview and publish in the container").

# One website workspace

> **Order of work:** this plan is sequenced together with the platform architecture in `docs/ARCHITECTURE.md` ("One sequence for all three plans"). Follow that order.

**Edit the website. Deploy it privately. If the owner approves, publish that version.**

Use the same repository, lockfile, rendering code and build instructions for
preview and production. Change the target, credentials and content access.
Promote the tested artifact when possible. If a provider rebuilds, verify the
approved source tree and check the live result. A dev server is for fast edits;
it is not proof that the production build works.

## Final handoff — start here

Finish the four checks below, in order. The three steps further down are the
acceptance contract, not a backlog to restart. Keep one workspace, one saved
review and one publish lifecycle. Preserve all tools. No new services, queues,
provider frameworks or per-site switches.

Baseline: dashboard `d1b13d0`, runtime `08a9abb`. Carry forward the disposable
workspace/browser proof (72/72), isolated native Wix preview (40/40), hosted
content-only proof (41/41, zero builds), direct hosted lifecycle proof and
offline workflow checks. These do not prove cloud Wix credential delivery or
the protected dashboard-to-live path. Rerun only checks affected by a change
or a demonstrated regression.

### A. Rollback is a publish of a previously verified tree

In `apps/web/src/lib/site-stage.ts`, keep rollback target selection and the
history-preserving restore commit. Reuse the existing `publish-operations.ts`
journal, `site-jobs.ts` queue, `front-dispatch.ts` reconciliation and
`site-release.ts` watcher. Remove the dispatch-time success and the rollback
exception to operation settlement. A rollback has no new review to settle.

**Pass:** interrupt after moving `main`, lose the dispatch response, restart
and click twice. Recover the same commit and exact run without a second
restore or dispatch. Keep the site busy while the result is unknown. A refusal
after moving `main` reports source restored but not deployed. A failed build
fails the operation; only verified live success completes it successfully.
Cover these cases in the existing rollback/release tests, including a competing
publish and an unrelated run. Preserve connected-site routing.

### B. Undo only the intended CMS revision

In `site-publish.ts`, bind undo to the expected live **and draft** state.
The restore endpoint lacks `_rev`; rereading afterward and publishing whatever
draft is present is unsafe. Prefer staging the exact historical content with
the existing conditional write, then conditionally publish that specific
result. If exact restoration cannot be guarded, refuse before writing and
report the missing capability. Do not silently count refusal as working undo.

**Pass:** normal undo restores the intended content. Inject a competing edit
before staging and again between staging and publish. Neither overwrites nor
publishes the competing draft. A lost response is reconciled before retry.

### C. Deliver Wix credentials to the right preview

Trace the existing site credential boundary through `sandbox_cloudflare.py`
and `revisions.py`. Resolve the pair for the authenticated site only, scoped
to its isolated CLI invocation. No shared fallback, new credential service
or secrets in the checkout, agent environment, logs or saved review.

**Pass:** exercise the cloud bootstrap path with two isolated identities.
Missing, incomplete or mismatched credentials fail closed. Confirm the
intended marker in native preview using an authorized isolated fixture.
Verify child processes and temporary credentials are gone after success,
failure and timeout. A manually seeded parent environment is not proof.

### D. One integrated acceptance run

First run affected tests, dashboard type/lint checks, runtime checks for
changed modules and `node packages/sites/scripts/check-workflow.mjs`.
Before changing GitHub, obtain explicit authorization for the exact default
branch workflow, `front-publish` environment, reviewers, keys, secrets and
dispatch permissions. No push, merge or production deployment by implication.

On a disposable hosted site use the dashboard approval action, real queue,
protected workflow and watcher. Reuse `packages/sites/scripts/proof-lifecycle.mjs`
for fixture and retention checks, not as a substitute for dashboard publishing.
Exercise code A → B, engine update retaining B, mixed code + CMS, then
dashboard rollback to A. Compare each approved tree and expected content with
anonymous live output; frontend rollback must retain current CMS data and
media. Include stale/duplicate approval, interrupted retry and another edit.
Verify control site and fleet defaults unchanged and delete proof resources.

### Stop rule

For each check record **PASS**, **FAIL** (reproduction and expected vs actual)
or **BLOCKED** (exact permission, fixture or capability needed) in one change
report with commit IDs, test results, run IDs and cleanup evidence. Fix a
reproduced failure against that check and rerun the affected path. Finish
independent work before requesting missing access together. Resume at the
blocked check, not step 1. Record unrelated findings separately; do not turn
them into new gates. The known `content-job-real-clients.test.ts` lost-submit
failure is baseline unless this work changes that behavior.

When A–D pass, **stop and report complete**. No further architecture review
or implementation round is required. Provisioning and rollout are separate
decisions, never part of this assignment.

## What the owner sees

1. **Edit.** Show Live until an edit starts. Show workspace startup and retry
   if it fails. Keep one private repo per editable site, one sandbox, one
   coding agent, a warm dev server and browser. Keep every existing tool.
2. **Preview.** When the edit is ready, save the version before enabling
   Publish. Serve the actual site at one private URL in the frame and in
   fullscreen. Later edits must never silently change what a tab approves.
3. **Publish.** One click approves the version on screen. Code changes deploy
   code. Content changes apply held CMS edits without a build. A mixed edit
   does both under the same approval. Show progress and the verified result.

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
