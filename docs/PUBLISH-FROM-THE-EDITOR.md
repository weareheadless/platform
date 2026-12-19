# Publishing from the editor, exact revision only

Slice D of `docs/WORKSPACE-EDITING-IMPLEMENTATION-PLAN.md` §6. Status: implemented and measured.
No deployment of a customer site, no release, no publish.

## The gap it closes

Slice C made the preview the site's own source, served by its own runtime, and named what it built
(`rev-<content>`). The change therefore existed twice and neither copy could be released: the
revision was a snapshot on the workspace host, and the change row was a working copy with no
branch, so `startRelease` refused and the page hid every button. The owner could see her own source
built and running and still had no way to publish exactly it.

## Staging: the snapshot as one commit

`lib/site-stage.ts` turns a prepared revision into a commit on a branch of its own, through the
platform's existing GitHub integration (`GITHUB_CODE_TOKEN`, the same credential a proposed change
uses). The snapshot is already the tree — HEAD, the working-copy diff, the untracked files the
revision took — so the workspace hands over only what differs, with content and mode
(`GET /v1/workspace/revision/<identity>/files`, `platform_workspace/revisions.py::stageable`), and
the commit is written as that tree over the **revision's own base commit**:

- `base_tree` is the base commit's tree, `parents` is `[base]`, so the commit's diff is the change
  and nothing else;
- the branch is named for the revision (`webmaster/<slug>-<revision8>`), so a branch that exists is
  this revision's branch and staging it again is a no-op returning the same commit;
- a review is opened for the same reason a proposal opens one; a credential that may write branches
  but not open pull requests still gets the comparison link.

Refusals are sentences, and each one means the same thing to the owner — a press would publish
something other than what she is looking at:

| Situation | What she reads |
|---|---|
| No repository mapping | "This site has no repository mapped, so there is nothing to stage." |
| No prepared revision / still preparing | "This change has no prepared revision yet…" / "…still being prepared…" |
| `main` is not the revision's base | "Your site's code has changed since this preview was built, so this revision is out of date. Ask for the change again…" |
| No workspace connected | "This site has no workspace connected, so its revision cannot be read." |
| The workspace refuses the revision | the workspace's own words (409) |
| A file larger than a request carries | "this change is larger than one release commits from here" |

## Publishing: one press, one revision

`startRelease` unchanged in shape, stricter in three places:

- it releases the **staged** branch, and only while `staged_revision` is still the row's revision
  (`releaseBranch` in `lib/code-proposals.ts`). A newer edit in the same checkout makes the stage
  stale and the button becomes "Stage" again;
- after the squash merge it reads the merged commit's tree and refuses unless it equals the staged
  tree ("the merged source is not the one you were shown. Nothing was released.") — a squash merge
  is a different commit with the same tree, and that tree is what has to be deployed;
- it records `staged_sha`, `staged_tree`, `staged_at`, and the release row's own `sha` is the merge
  commit whose tree was just verified.

`refreshRelease` refuses to call a run "live" when the run's `head_sha` is not the approved commit:
"the site's code moved while this was being released, so that build does not contain this change."

Nothing is merged or dispatched on render, on a turn or on a page load. The only callers of
`startRelease` are the two server actions behind the two buttons.

## Rolling back

`rollbackRelease` writes the tree of a release that already went live as one commit on top of the
site's current code, fast-forwards `main` to it, and dispatches the site's own build. It is its own
`site_releases` row (`kind='rollback'`, `restores=<release id>`) and is only offered when the change
is live and a verified release exists before it (`previousRelease`). There is no automatic rollback
and the editing checkout is never reset.

## Where it is offered

Both places the owner looks:

- **the design window**: the toolbar beside the preview reads `Publish <rev8>` when this revision is
  staged, `Stage <rev8>` when it is not, and `Roll back` once something is live;
- **the change page**: `Publish this revision <rev8>` / `Stage this revision <rev8>`, the note
  naming which build the press will publish, and, when live, "Roll back to the release from HH:MM
  UTC" with the note saying a rollback does not undo the change in the code.

## Proof

| | |
|---|---|
| `tests/site-stage-git.test.ts` — real git, disposable bare repository | the branch's tree **equals** the snapshot's tree, computed independently by `git read-tree` + `git add -A` + `git write-tree`; same paths, same bytes, the deleted file gone, `^` is the base commit, and no `/merge` or `/dispatches` call was made |
| `tests/site-stage.test.ts` — D1 + stubbed GitHub/workspace | 8 tests: the commit's `base_tree`/`parents`/blob content, a second stage is a no-op with zero new calls, a moved base refuses with no write, the workspace's 409 surfaces in its own words, a merged tree that differs refuses and dispatches nothing, a run on another commit is never "live", `previousRelease` picks the older verified release, a rollback restores the target's tree and records `kind/restores` |
| suites | `npx vitest run`: 68 files, 536 tests; `npx tsc --noEmit -p .` clean; `eslint --max-warnings 0` clean |
| the live workspace | `GET /v1/workspace/revision/rev-3bb2f8d53327c10b/files` on the owner's tenant returned `200`, base `db6e9511`, her two changed files (`docs/DESIGN.md` 7 221 chars, `src/components/Header.astro` 24 039 chars) |

## Not done, and named

- **No stage against a real GitHub repository.** The proof writes the branch with real git against a
  disposable bare remote; the API calls are stubbed at the boundary, so branch creation, the pull
  request and the `main` fast-forward in a rollback are proved in shape, not against
  github.com. Nothing was pushed to the owner's repository and nothing was released.
- **No live release and no live rollback.** Both end in the site's own workflow, which was not run.
- **Signed-in acceptance** is still unrun (Clerk cannot hydrate on this host), so the buttons have
  been rendered in tests, not pressed in a browser with a session.
- **`reconcile the workspace baseline after a release`** (plan §6) is not done: after a release the
  checkout still holds the change as uncommitted edits, so the next turn works on top of its own
  previous change until it is refreshed.
- The stage is refused while the site's `main` is not the revision's base. That is deliberate, and
  it means a second change made before the checkout is refreshed cannot be staged until the next
  turn re-prepares it.
