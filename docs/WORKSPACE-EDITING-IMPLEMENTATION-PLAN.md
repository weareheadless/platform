# Workspace editing: implementation contract

Status: proposed implementation plan for a coding AI. Not permission to deploy or publish.

## Outcome

The owner asks for a change; Ada works as a normal OpenCode coding agent; the
preview stays still with the existing scan animation while work runs; the
completed revision appears once; the owner can Publish it explicitly; a failed
build leaves production unchanged; a successful release can be rolled back.

This is one platform workflow for every tenant. Tenant-specific inputs are only
identity, isolation and externally issued mappings. No customer branches in code,
per-tenant feature flags, integration repair during release or fleet rollout lists.

Read `AGENTS.md` and `docs/SPEC.md` before implementation. Preserve unrelated
shared-tree work, especially `docs/SPEC.md` and `front/st-test.html`. Reconcile
this plan against current source before editing: the workspace may have advanced.

## 1. What is established, and what is not

Confirmed by source inspection:

- `apps/web/src/components/webmaster-chat.tsx` mounts `RefreshWhile` at 3 seconds.
- `workspace.tsx` mints `frameToken()` on each server render. The token expiry uses
  `Date.now()`, so the preview URL changes even for an unchanged proposal.
- `site-frame.tsx` watches `preview.src` and assigns `iframe.src`. Its JSX also
  supplies the changing URL. Polling therefore navigates the iframe.
- Frame `version` includes message count, not only page revisions.
- The scan is gated by `working && !showing`, hiding it when a proposal exists.
- Workspace changes are recorded as branchless proposals; `startRelease` refuses
  them. The editor toolbar has no Publish action.
- `platform_workspace/preview.py` overlays CSS/text on production HTML. It is
  not a source build: added markup, removed rules and script changes are not
  faithfully represented.

Observed in one slow turn, not a universal timing claim: more than six minutes
and 36 completed tool calls, including a 120-second browser search, a 67-second
stash/render/restore command and repeated image comparisons.

Not established: the precise OpenCode configuration differences causing those
choices, model vision parity, signed-in browser acceptance or a reliable latency
baseline. Do not present the observed detours as proof of a specific model defect.

## 2. Non-negotiable OpenCode requirement

The owner's correction: she already uses OpenCode through the API and should
behave like the coding agent in this session. Fix the actual session boundary,
not her autonomy.

Do NOT introduce a narrower assistant loop, step ceiling, tool ban list, forced
tool order, special-purpose tool for each capability, or a second model loop.
Do not substitute prompt instructions for missing session state or runtime access.
Keep normal OpenCode tools, judgement and unrestricted investigation within the
existing authorization and tenant isolation boundaries.

### First implementation deliverable: evidence-based parity report

Compare the deployed workspace invocation with the operator's actual OpenCode
runtime, using supported OpenCode interfaces and documentation:

- Executable/version, CLI versus API transport, agent, provider/model, effective
  configuration, tool discovery and tool schemas.
- Image input capability end to end: reading an image must deliver pixels to a
  vision-capable model, not just a path or a textual description.
- Session creation/continuation, conversation IDs, history, compaction and
  prior tool results. Check what survives `_prompt` and fresh isolated HOME
  creation in `runner.py`; distinguish platform conversation from OpenCode session.
- Working directory, repository instructions, PATH, installed browser/runtime,
  allowed file access, skills and relevant MCP connections.
- Permissions and credentials available inside this tenant, without importing
  operator-wide secrets or access to another tenant.
- Error, timeout, cancellation and tool-result propagation.

For each difference, record evidence, relevance, proposed correction and a test.
Do not copy the operator's entire HOME/configuration into customer sessions.
A shared harness does not imply shared credentials.

Implement only differences supported by that evidence. Preserve the agent's own
answer; surface actual errors. Do not say "nothing changed" after a failure
unless the checkout was checked and proves it.

## 3. Slice A — stop reloads and restore the scan

Primary files:

- `apps/web/src/components/site-frame.tsx`
- `apps/web/src/components/workspace.tsx`
- `apps/web/src/components/refresh-while.tsx`
- `apps/web/src/lib/preview-frame-token.ts`
- `apps/web/src/app/globals.css`

Separate three identities: conversation progress, preview revision and access
credential. Progress changes do not mean that the preview document changed.

Give `PreviewFrame` an explicit stable revision identity. Keep the mounted
iframe's URL stable for that revision and selected route. Refreshing an access
token must not navigate a currently loaded document. Retain expiry validation;
reopening/reloading must obtain a valid credential. Avoid both an imperative
navigation and a JSX src update for the same revision.

Do not key iframe reloads to message count, progress text or every completed
question. Navigate once only when a different prepared revision is available,
or the owner explicitly changes route or reloads. Preserve selected route and
desktop/phone setting through polling.

Show `.scan` whenever editing is active, including over an existing proposal.
Retain the existing vertical sweep, pointer-events:none and reduced-motion
support. Working state must take precedence over the static proposal label.
Stop the scan on terminal job state; show an error separately if work failed.
Keep the last valid preview visible while the next one is prepared.

Acceptance:

- Ten status polls with changing tokens cause zero iframe navigations.
- A new ready revision causes exactly one navigation.
- Sending a question with no code change causes no preview navigation.
- Scan is visible while working over an existing proposal; absent when idle.
- The owner can still use preview controls while the scan runs.
- Expired credentials cannot read a document; refreshing credentials does not
  weaken customer/proposal/revision authorization.

## 4. Slice B — real OpenCode continuity and measured latency

Primary files:

- `/srv/headless-platform/apps/platform-workspace/platform_workspace/runner.py`
- `platform_workspace/app.py`, `store.py` and `config.py` in that application
- `apps/web/src/lib/site-agent-api.ts`
- `apps/web/src/lib/webmaster.ts`

Apply the parity report. If the current process launch discards useful OpenCode
session state, use supported session continuation or the supported API rather
than reconstructing a lossy transcript. Bind session identity to tenant and
conversation; prove no cross-tenant reuse. Persist it through service restarts.
Do not change transport just because API transport sounds preferable: show the
actual behavioral difference first.

Instrument timestamps for request accepted, queue start, OpenCode start, first
event, each tool start/end, final answer, preview preparation and preview ready.
Expose meaningful stages, not raw secrets or full shell output. Timing should
distinguish tool execution from provider/event gaps; do not label all gaps
"reasoning" without evidence.

Run a repeatable disposable-site comparison of the same small edit in the
workspace and a normal OpenCode session with equivalent model/context. Report
several runs, tool behavior and elapsed time. No arbitrary speed promise and
no smaller budget as the fix. Investigate the differences that remain.

Acceptance:

- A follow-up understands the previous edit and tool results.
- An image-only fixture is correctly interpreted through the real model path.
- A normal small edit needs no platform-induced environment rediscovery.
- The dashboard shows progress promptly; all delay phases can be attributed.
- A failed or disconnected job cannot return a previous turn's answer as its own.
- Queue retries do not submit a duplicate OpenCode turn.

## 5. Slice C — one real, immutable preview revision

Primary files:

- `platform_workspace/preview.py`, API/store and the platform preview service
- `apps/web/src/lib/code-proposals.ts`, `change-view.ts`, `webmaster.ts`
- `apps/web/src/app/c/[customerId]/preview/[proposalId]/frame/route.ts`
- `/srv/headless-platform/bin/render`

Replace the patch-as-truth mechanism with a revision-backed preview of the
actual repository source. Select the build/dev-serving integration after
checking the repository's framework and existing platform preview infrastructure.
Do not claim static HTML is sufficient for an SSR/CMS-backed site.

Create an isolated snapshot from the working copy, including new files and
deletions. Do not stash, reset or rewrite the active editing checkout to take a
before picture. Record its base commit, content identity, changed-file manifest,
preview status and preparation failure. Exclude secrets and generated junk.
Use an explicit artifact allowlist/repository rules, not blind `git add -A`.

Build/serve this snapshot with the site's normal runtime and tenant-scoped
dependencies. Reuse prepared artifacts by content identity. Preserve fonts,
scripts, routes, locale handling and CMS behavior. Keep preview isolated from
the dashboard; do not forward privileged cookies or expose server credentials.

The owner iframe and Ada's screenshots must refer to the same revision and
route. Keep render as a normal available capability, not a mandatory prescribed
sequence. Make help report usage without triggering a render. Return revision
identity and screenshot errors explicitly.

Retain the patch preview only as a clearly labelled temporary approximation;
never mark it verified or publish-ready. Retire it from the truth path when the
real preview is available.

Acceptance:

- Added elements, removed CSS and changed client scripts appear correctly.
- Both locales and representative CMS routes work at desktop and 390px.
- Screenshots and iframe identify the same revision.
- Failed preparation leaves the last good preview displayed with an error.
- Preparing preview never changes the active checkout or production.

Design and measured evidence: `docs/PREVIEW-REVISION.md`. The chosen integration is the
repository's own SSR runtime (`astro dev`, the repo's `npm run dev`) over a snapshot of the working
copy, on a port of its own per revision; the site's own app environment comes from the tenant's
credential store (`<checkout parent>/preview.env`).

## 6. Slice D — Publish from the editor, exact revision only

Status: implemented and measured. See `docs/PUBLISH-FROM-THE-EDITOR.md` for what was built, the
refusals, the proof and the gaps. The acceptance below is met except where that note names a gap.

Primary files:

- `apps/web/src/components/workspace.tsx`
- Preview page and its release server actions under `apps/web/src/app/c/`
- `apps/web/src/lib/site-release.ts`, `site-jobs.ts`, `code-proposals.ts`
- Workspace snapshot/staging API and persistence
- Required additive D1 migrations and the repository release workflow

Preparation and publishing are different. A completed edit should automatically
prepare a committed revision for review; it must not publish automatically.
The owner should not need to choose Git mechanics or ask a second time to make
an otherwise valid change publishable.

Use the isolated snapshot from Slice C to stage the revision safely. Record an
immutable commit SHA and its base; a moving branch name alone is not approval.
Push review branches through the platform's existing scoped GitHub integration.
Keep the active working copy intact, including unrelated or newer edits.

Add a visible Publish control beside the preview:

- No change: disabled.
- Editing/preparing: disabled with a concise preparation state.
- Preview ready and verified revision staged: enabled.
- Publishing: disabled with durable queued/building state.
- Failed: explicit error and safe retry of the same approved revision.
- Live: confirmed only after the deployment and live verification succeed.

The owner's click authorizes that revision only. Authenticate and authorize
server-side, check site ownership, readiness and base freshness, durably record
approval, enqueue and return promptly. Run long staging/build/release work on
`wh-site-jobs`, never inside a page request or ctx.waitUntil.

Make enqueue, staging, dispatch and retries idempotent. Reject stale approval
when the base has moved unless the resulting revision is re-prepared and reviewed.
New edits made during a build must not enter the approved release.

Reuse the existing repo runner and credentials. Audit `startRelease` first:
it currently sets status "released" after dispatch and can resolve a run from
a mutable branch. Separate requested/building/live/failed state and correlate
the workflow with the exact approved commit and release ID. Account for squash
merges: verify the deployed source tree matches the reviewed source, not just
that some workflow succeeded.

Rollback is an explicit owner action to a previously verified deployment or
revision. Use the same queue/ledger, retain the current release on failure,
and do not reset the editing checkout. Reconcile the workspace baseline after
a successful release without discarding subsequent edits.

Acceptance:

- Publish is discoverable in the editor, not only a secondary proposal page.
- Repeated clicks/queue delivery start one release.
- Approval for revision A never publishes later revision B.
- A stale base, failed staging or failed build never claims success.
- "Live" requires exact-revision deployment proof and a live check.
- Rollback restores the chosen verified revision and records its own event.

## 7. Delivery order and proof

Implement Slice A independently first. Then the parity corrections and timing
instrumentation in B. C and D share the revision contract: define it once,
prepare actual previews, then enable Publish for those revisions.

For each slice include changed files, tests run, observed results and known gaps.
Use existing web test conventions (`tests/site-frame.test.tsx`,
`workspace-change.test.ts`, `site-agent-api.test.ts` and release tests).
Add actual mounted-browser tests: static markup tests cannot detect iframe
navigations, polling interaction, animation state or browser authentication.
Add Python tests for session mapping, snapshot fidelity, isolation and retries.

Run the existing full web suite and type check; do not treat the historical
487-test count as current proof.

Final acceptance is a disposable tenant, using the actual signed-in dashboard:

1. Request a visible change; observe immediate working feedback and a stable
   iframe with the vertical scan.
2. See one revision update; confirm Ada's image and the window show that revision.
3. Ask a follow-up without an edit; prove continuity and zero preview reloads.
4. Click Publish; reload the dashboard during the build and retain its state.
5. Verify the approved revision live, then explicitly roll back and verify.
6. Repeat with a build failure, duplicate queue delivery and edits during release.

Record timings and browser navigation counts as evidence. If signed-in
acceptance is blocked, state that blocker; do not substitute operator-adapter
markup as proof. Obtain deployment authorization before shipping platform
changes. Do not test publishing against the customer's live site.
