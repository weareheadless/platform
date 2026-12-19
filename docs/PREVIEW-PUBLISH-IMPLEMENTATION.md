# Website editor: one preview, one Publish button

**Superseded by [One website workspace](ONE-WEBSITE-WORKSPACE.md).** Keep the
failure cases below as reference. Do not build the separate hosted preview lane.

Implementation brief for the coding agent. Start with slice 0. Read `AGENTS.md`,
`docs/SPEC.md`, `docs/PREVIEW-REVISION.md` and `docs/PUBLISH-FROM-THE-EDITOR.md`.
Dashboard, hosted front and CMS: `/home/admin/headless-platform`. Coordinator,
runtime and sandbox Worker: `/srv/headless-platform` (separate checkout; check
its instructions and branch). Use DeepSeek V4.1 Flash for coding. Work locally;
no deploy or customer changes. Live proofs require approval and disposable
fixtures only. Record commands, results, timings and remaining gaps per slice.

## Decision

Open Website → see the site → ask for an edit → review it in the same window
or full screen → Publish → see confirmation or a recoverable error. A second
edit replaces the review only when ready. No owner-facing stage, commit,
branch, build or container controls. No background publish on edit or preview.

Use the renderer and publisher the site already has. A repository change is a
frozen source revision; a CMS change is a set of held writes. **Select by the
change, not by hosting provider**: a hosted site can have code too. Never invent
a repository for an EmDash content edit or assume every repository uses Wix.
No new tenant settings, per-site DNS, deployment pipeline or universal build
format. The coding agent retains its warm working-copy server and browser.
Never show that moving checkout as the approved revision.

## 0. Close the accidental publish path first

- In `apps/web/src/lib/webmaster.ts`, ordinary `finishTurn(..., true)` calls
  `holdDrafts`, catches failure as null, then `if (!held)` calls `goLive`.
  Branch on **intent**, not the result. In review mode, failure means retain
  drafts, report the error and allow retry; no changes means no-op. Keep the
  existing explicit first-build path separate. Check actual callers and align
  stale prompt text. Preserve unrelated scheduled, first-build and manual flows.
- In `site-pending.ts`, a failed entry read can produce a `publish_draft`
  without `expect`. Make that unreviewable until reread. Distinguish unknown
  from a known null live revision (new entry). Audit every ordinary mutating
  tool, especially menus/settings: hold immediate writes as proposed operations
  using existing held-call plumbing; do not execute them against live on edit.
  Keep tools available. Trace `site-connector.ts` and `webmaster.ts` separately.
- Test thrown hold, null hold, missing metadata, no-op, menu edit and explicit
  first build. Spy on actual writes, not just returned text. Zero live writes
  before approval in every ordinary edit case. Report any SPEC conflict before
  changing policy (notably the idea-run wording in §7).

## 1. One source of truth for the window and button

In `apps/web/src/components/workspace.tsx` replace independent `newest` and
`shown` selection and duplicated toolbars with one shared review object and
toolbar passed to `site-frame.tsx`. Keep the two existing record types and
history. No new review database. Suggested pure resolver:

```ts
type Review = {
  siteId: string;
  kind: "source" | "drafts";
  id: string;        // proposal or pending id, scoped to this site
  version: string;   // source identity or digest of held operations + revision pairs
  phase: "starting" | "preparing" | "ready" | "publishing" | "failed" | "stale";
  url: string | null;
  reason?: string;
};
```

- Read pending by customer **and site** (`latestPending` currently takes customer).
  Choose the newest applicable change once. Same URL for iframe and Open preview.
  Bind Publish to exactly the visible kind/id/version; reload and authorize on
  the server. Disable during transitions, unknown status, stale, failed, approximate
  or mismatched preview. In particular a held iframe of A must never approve B.
  No change: show the live site labelled Live, no Publish, no wake for viewing.
  Mixed source + CMS edits are two explicit reviews, never silently publish both.
- Stream the shell before remote work; parallelize independent local reads.
  Move sandbox/preview checks out of blocking page render. Use one bounded
  status loop for the active review, not repeated full-page refreshes from
  multiple components. Show connecting, preparing, ready or retry inside the
  window, with real state. Keep the last good view labelled while waiting.
  `prepared` is not `serving`: require exact identity and successful document
  response. No readiness based solely on iframe `load`. Cancel old requests
  when changing review, stop polling on terminal state/unmount. Long work goes
  through existing queue/jobs, never a page request or `waitUntil`.
- Test source A then pending B, reversed order, two sites under one customer,
  stale tab, failed preparation and last-good fallback. Confirm server rejects
  wrong site/version even if the button is bypassed.

## 2. Real hosted previews without a container

`apps/web/src/lib/sites.ts` provisions from `SITE_RELEASES`. The public
`front/` reads `site/src/pages/wh-content-v1.ts` in process through the
composed Worker. V1 is published-only and frozen; `packages/sites/scripts/release.mjs`
guards it. `site-pending.ts` already holds drafts and `site-publish.ts` reads
live/draft versions. A text replacement on the live HTML is not a rendered draft.

First prove one changed heading on a disposable hosted site. Trace the composed
Worker's front/content binding and use the **same front** with a request-local
content reader for authorized preview requests. Reuse its normal reads and
overlay only the held versions, fetched server-side. Pass the review scope
through a trusted internal call, never a public header or query toggle. Keep
v1 byte-identical; if the boundary needs a new contract, add one beside it.
Do not expose the CMS API or send a signing key to the browser.

Cover entry and collection reads (new, moved and removed slugs, ordering and
limits), theme/code, menus and settings as applicable. Apply before filtering
and pagination. Other drafts remain invisible. If an operation cannot be
rendered faithfully, name it and block approval rather than showing live as
preview. Test two simultaneous reviews and anonymous live reads for leaks.
Prove a new page linked from a menu, list → detail, media, mobile and fullscreen;
no sandbox wake, no production changes. Use the existing template release gates.

## 3. Repository previews: remove the slow byte path

Today `apps/web/src/app/c/[customerId]/preview/[proposalId]/{frame,asset/...}`
and the coordinator proxy individual assets. Prior sample: one module ~0.93 s
through dashboard vs ~0.29 s at sandbox edge. Measure a full page, not a sum
of parallel requests. Retain the current working path until the replacement passes.

1. Prove a private root origin using the existing wildcard dispatch
   (`dispatch/src/index.js`). Reserve a collision-checked **single DNS label**
   for preview hosts before canonical redirects. Check real wildcard coverage,
   TLS, route and Worker binding permissions first. No nested wildcard assumption.
   Use this same URL entry point for hosted reviews. If infeasible, report
   the precise blocker; don't build a second proxy scheme.
2. Reuse the authenticated frame grant mechanism (`lib/preview-frame-token.ts`)
   where suitable. Require high-entropy, short-lived access bound to site,
   review/version and expiry on **every** request. A predictable revision or
   site id is not authorization. Prove iframe and top-level access with
   third-party cookies disabled before choosing cookie-based sessions. A short
   opaque bearer host is possible only with expiry, redacted logs, no referrer,
   no shared caching and acceptance of link sharing. Never put tenant credentials
   in URLs. Set private/no-store, noindex, restrictive frame ancestors and
   isolate preview origins from app cookies. Reject unknown/expired hosts,
   non-read methods, admin/internal routes and unsafe redirects. No open proxy.
3. For source reviews route edge → sandbox Worker (`sandbox/src/sandbox.ts`,
   `tenant-sandbox.ts`) → exact frozen revision at `/`. Keep the coordinator
   for control only. Add an internal root-serving mode in `platform_workspace/app.py`
   and `revisions.py`: reuse runtime lifecycle and development UI stripping,
   bypass mount rewriting, preserve query strings, redirects, MIME and assets.
   Never forward arbitrary paths to workspace control APIs. Do not expose a raw
   dev server, filesystem, secrets or HMR control channels. Prove the runtime
   can enforce that boundary before enabling it. No fallback to another revision
   under a ready URL. No customer-specific adapter logic.
4. Wake once on demand, deduplicate starts. Keep a visible review alive within
   the existing idle policy, including fullscreen; stop keepalive on hide/close,
   bound every timer and provide explicit process shutdown. Prove sleep/restore
   retains the review. If missing, rehydrate from the exact saved source or
   show unavailable; never silently prepare today's checkout as yesterday's edit.
   Snapshot restores can retain old app code: test fresh and restored images.

Browser gate: root-relative modules, CSS/fonts, images, deep links, redirects,
reload, fullscreen, expired grant and two isolated sites. Zero broken requests,
no dashboard/box asset traffic, no cross-site access. Only then retire redundant
rewrites/proxies for migrated paths. Keep unrelated legacy consumers working.

## 4. One owner press, existing publishers

- Use the existing authorized actions and `site-jobs.ts`. Claim the reviewed
  version once before dispatch; duplicate clicks, queue retries and uncertain
  responses reconcile the same operation. Never blindly re-dispatch a publish.
- Source: compose `stageRevision` then `startRelease` behind Publish. Reuse an
  exact valid stage; check base, manifest and tree. `site-release.ts` currently
  passes a mutable branch as checkout input on the no-PR path. Pin checkout
  to the reviewed commit SHA on **both** paths; distinguish workflow dispatch
  ref/run head from checkout SHA. Verify workflow support and correlate the
  correct run. A repository's own build handles its hosting. This guarantees
  reviewed source, not identical build bytes or frozen external CMS data.
- Drafts: reuse pending approval. Preflight **all** expected live/draft pairs
  and held operations before any write. `publishEntry` posts `{}` to publish
  the current draft; check CMS support for conditional publish and enforce
  revision matching at the write boundary. A read followed by a blind publish
  is not atomic. Prove a concurrent edit cannot slip through. Record per-item
  outcomes, verify live versions, report partial success honestly and retry
  only outstanding matching items. Preserve existing undo/rollback history.
- Show Publishing until verified, then Live. On failure retain review and
  reason. On stale ask for fresh review. Never infer success from dispatch.

## Acceptance and handoff

Use one browser scenario twice: disposable repo-backed SSR probe and disposable
hosted EmDash site. Edit → inspect iframe and fullscreen → verify anonymous
live unchanged → publish once despite double click → verify expected live
content → undo → verify original. Repeat with stale edits, failed build/write
and lost response. Include a hosted site with no `code_repo`. Record shell
paint, ready time, cold/warm wake, requests and publish latency. Target visible
shell/status within 1 s and warm first preview paint within 3 s; report actuals.

From `apps/web` run `npx tsc --noEmit`, focused Vitest suites for workspace,
pending, release, frame and sandbox status plus new failure tests. Run affected
runtime/Worker tests in the other checkout and the hosted content contract
gate. Commit each passing slice separately. Stop on a failed proof, preserve
the working path and report the smallest unresolved decision.
