# One website workspace

**Edit the website. Deploy it privately. If the owner approves, publish that version.**

Use the same repository, lockfile, rendering code and build instructions for
preview and production. Change the target, credentials and content access.
Promote the tested artifact when possible. If a provider rebuilds, verify the
approved source tree and check the live result. A dev server is for fast edits;
it is not proof that the production build works.

This is the implementation plan. The previous handoff and measurements are
in Git at `7ffcee4`. End-to-end acceptance is still open. Start at step 1.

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

## What to implement, in order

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
