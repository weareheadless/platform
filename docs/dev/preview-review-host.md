# Review host: a staged build served over live content

**Shipped 2026-12-21.** Every held source review is served from its own short-lived host, from the
production build of its staged commit, natively and read-only. The review host has one input — the
staged build — and reads the site's live EmDash content through the tenant gateway's content route.
Content is never staged, held, frozen or selected by review id for a preview. One mechanism
applies to every tenant; there is no per-tenant host, flag, secret or rollout list in it.

## The three reports, and what each one was

| Report | Cause in the old code |
| --- | --- |
| A review's preview draws the live site | The frame fetched `${agent.baseUrl}/live${route}` and never used the revision `identity` it was given; the asset lane did the same. A held review has no prepared working copy to draw. |
| Images 404 on a legacy Next site | The path guards refused any route whose *text* contained `..` — and a legacy Next build names its chunks `app/(frontend)/[...slug]/page-<hash>.js`. Fixed: only a whole `.`/`..` segment climbs. |
| React #412, the page never hydrates | `rewriteMounted` matched `${mount}([^"'\s),<>]*)`, so its character class swallowed the trailing `\` of `\"/_next/…\"` and inserted `?r=<id>` between the backslash and the quote. |

The answer was not a better rewrite: the review host serves the document with its references
already correct.

## 1. The host

**Name.** One label under the sites zone: `<label>.weareheadless.site`, where `label` is `r`
followed by 80 random bits in lowercase base32 (matching `/^r[a-z2-7]{16}$/`). It is one DNS label,
no `www`, nothing per tenant. The zone's wildcard record and `*.<domain>/*` route already point at
`wh-dispatch`, so a review host needs no new DNS record or certificate.

**Authorization.** The dashboard writes `HOSTS` — the KV map dispatch already reads for owner
domains — as `<label>.weareheadless.site` → `review:<workspaceId>:<identity>` with a 1800-second
TTL, refreshed by a frame load. It is removed when the review is superseded, promoted, closed,
withdrawn, applied or deleted. The host itself is the capability: unguessable, short-lived, and
not found once its entry lapses.

**Request path.** `wh-dispatch` matches a review-label host before site lookup, canonical redirects
and the page cache. Only `GET`/`HEAD` reach the review; anything else is `405` ("A review host is
read-only."). Dispatch forwards over the `SANDBOX` service binding with the service token; the
tenant's Durable Object adds the per-container `REVIEW_INGRESS_TOKEN` and forwards to
`/v1/workspace/review-root/<identity>/<route>` inside the container. The workspace verifies that
ingress token and tenant, refuses traversal and bookkeeping paths (decoded and double-encoded)
before asking any runtime, and answers every route with `cache-control: no-store, no-transform`,
`x-robots-tag: noindex`, `referrer-policy: no-referrer` and
`access-control-allow-origin: *`. The frame is sandboxed with an opaque origin, so CORS-open
answers are what let its fonts load; `no-transform` keeps Cloudflare from injecting its analytics
beacon into a capability host.

## 2. What the host serves

- **The staged commit's production build, built once at stage time.** A held source review
  records its `staged_commit` and `staged_tree`. The staging action calls
  `POST /review-stage { commit, tree, retry }` (or the coordinator's sandbox forwarding route),
  which answers `202` at once and prepares the snapshot and builds the staged production build in
  one background job. A view only serves the finished build: the workspace, the legacy preview
  link and the frame call `/review-stage` with `retry: false` when they offer or open a ready
  staged review, never blocking on a build, so a container that came up on a fresh disk recovers a
  lost build on the next page load. The workspace
  fetches the commit into a scratch repository, verifies that the commit names the expected tree
  and that the snapshot's computed tree equals it, caches the snapshot and its production build per
  tree beside the snapshots, and records the built front's hash and manifest in the revision
  record. The build reuses the tenant's `agent-node-modules` install when the lockfile is
  unchanged, or caches one install per lockfile digest under `agent-review-builds`; each build
  directory links those packages (with its own `.vite` directory) instead of copying another
  gigabyte into every snapshot. The site's own production build (`npm ci` only when needed, plus
  the site's build script) is served natively under `wrangler dev --local`, with no HTML, module,
  CSS or Flight rewriting. Unsupported hosting is reported in a sentence; no development runtime
  is substituted.
- **Live site content.** The prepared snapshot carries no review content file. The workspace
  generates the front's development content engine in the staged build: each content call POSTs
  `{siteId, repository, contract, fn, args}` to `WH_PLATFORM_CONTENT_URL`
  (`http://platform.internal/api/internal/site-content`), the tenant gateway's gateway content
  route. The dashboard proves the gateway caller and tenant assertion, pins the site and
  repository to the tenant, holds the CMS token server-side and reads the same live published
  EmDash content the live site reads. `contract` is the value the front declares in its build
  (`content-v1` or `content-v2`) and selects the contract semantics; a v2 front gets the same
  locale, filter, ordering, cursor and translation behaviour on the review host as on live.
  Content edits in EmDash appear on the next reload. No review id, content digest or frozen bytes
  are sent to or read by the preview.
- **Engine-owned media.** `/_emdash/api/media/file/…`, `/media/…`, `/_assets/…` and image
  endpoints that the production build does not answer are read from the site's live origin by
  their original paths, as live does.
- **The frame.** A held review's frame verifies the stored review's source identity and tree
  against the staged commit/tree, probes `/preview`, calls `/review-stage` with `retry: false`, mints
  or refreshes the host label and redirects (`307`) to
  `https://<label>.weareheadless.site<encoded route><query>`. No content is restored or selected
  by review id. If the container is asleep or still starting (503, or 500 "container is not
  listening"), it wakes the workspace and shows the starting document, which polls the same URL
  with `Accept: application/json` and updates in place; it never meta-refreshes the window. No live
  page is ever drawn in place of a held review; a review with no staged build says so. A build or
  runtime failure is recorded as a file beside the build cache (so a wake or restart still reports
  it) and the page shows that error once and stops polling; a later view never retries it, and
  only an explicit new stage (`retry: true`) clears it. Runtime start is serialised per review
  revision, so concurrent polls reuse one production runtime instead of starting or killing a
  second.
- **The workspace's working copy has its own host.** A site with a workspace gets a random
  `w`-label under the same sites zone (`working:<tenant>:<site>` in `HOSTS`, 30-minute TTL); dispatch
  sends it through the sandbox Worker, whose Durable Object forwards it with the per-container
  ingress credential to the container site role's `/live` dev server with no path rewriting. The
  workspace iframe uses that host directly (no `/c/.../live/<token>` rewrite route), and the
  container site role reads a platform site's live content through the same gateway content route.
  A held review is shown only when the owner opens it: the workspace "Open preview" link goes
  straight to `https://<review-label>.weareheadless.site/`, and the old
  `/c/<customer>/preview/<id>` page redirects there when a staged build exists or answers plain
  status text while there is no build. Iframes on `*.weareheadless.site` are ordinary frames (no
  `sandbox`), so their own scripts, storage and menus work as they do on production.
- **Publish progress in the window.** A container publish reports its real phases (`verify`,
  `build`, `upload`, `swap`, `verify-live`) to `POST /api/internal/publish-progress`; the dashboard
  writes them monotonically on the release row (`migrations/0068_release_progress.sql`, columns
  `progress_step`, `progress_status`, `progress_detail`, `progress_at`). The workspace renders a
  slim bottom-centre overlay inside the site stage with the current step, completed/total bar and
  elapsed time. Success shows `Live ✓` for 3 seconds, then unmounts and reloads the iframe once; a
  failure shows its real error with a Dismiss button (client state only). The working-copy view
  stays during a publish, and a successful publish syncs the working copy to the pushed release
  tree (keeping genuinely newer uncommitted edits).

## 3. What was retired (done)

Removed after the gates below passed, with their tests updated:

| Item | Where |
| --- | --- |
| `apps/web/src/app/c/[customerId]/site/[siteId]/live/[token]/[[...rest]]/route.ts` and `apps/web/src/lib/live-preview.ts` | dashboard (working copy now served on its own host) |
| `rewriteMounted`, `rewriteModule`, `rewriteStylesheet` | `apps/web/src/lib/preview-assets.ts` |
| The frame's rewrite branch | `apps/web/src/app/c/[customerId]/preview/[proposalId]/frame/route.ts` |
| `passThrough`'s rewrite branch | `apps/web/src/app/c/[customerId]/preview/[proposalId]/asset/[...path]/route.ts` |
| `_root_relative`, `_module_absolute` and the mount rewrite helpers | `apps/platform-workspace/platform_workspace/revisions.py` |
| The prepared lane's `/live/${rest}` fetch | frame and asset routes (they fail closed for a stored review and never proxy the live server) |
| Content-only held-review live-front preview (`GET .../live-front`, `readLiveSiteFront*`) | dashboard review routes and lib |
| Review-id held-content selection on the review host (`x-review-id`, review-id KV values, review-id restore) | dashboard frame/host routes and workspace preview routes |
| Frozen content restore before preview (the content digest request and response headers, `?c=` digest selection, `content`/`review` preview state) | dashboard frame/actions/page and workspace `app.py`/`revisions.py` |

The held-review content layer is gone too (audit slices S10 and S12): the content write/read
endpoints on the workspace, the dashboard's review freeze and restore, pending held-content
creation and approval, the per-revision dev server and its `/preview/{identity}` proxy, and the
front's snapshot transport. A review is the staged commit built on the review host over the live
CMS.

## 4. Deploy order

Deployed from merged `main` only, checking each live version before deploying:

1. `wh-dispatch` — review-label branch, sandbox binding, read-only guard.
2. `headless-sandbox` — the image carrying review root mode, engine media fallback, CORS-open
   review answers and native serving.
3. Coordinator — `headless-platform-api` restarted to load the commit lane, `_IDENTITY` widening,
   review-root CORS headers and the retired rewrite helpers.
4. Dashboard — held-review frame, cold-wake starting state, and removal of the retired rewrite
   lane.

## 5. Acceptance gates (passed 2026-12-21)

Live proof used astridrincon's held review `3e02cded-94e3-4d29-b5cb-d1ae9084ebd6`, proposal
`8f7746de-91e3-49f5-972f-c4ade57a56b8`, staged commit
`872f93170ebc1410d951a70bb115a54ec6c5ae77`, tree
`196c9b5f30213f14830b2d46b6d03b3e29d1cc3a` (review source identity `rev-872f93170ebc`). Nothing
was pressed or published; proposal stayed `proposed` and review stayed `ready`. Inmersion was not
touched.

- **Frozen replay** `/home/admin/.cache/opencode-tmp/opencode/preview-replay-76dQoV` at 1100 px
  and 390 px: the captured `photos.html`, `native.css` and media are unchanged; the harness
  (`replay.py`) dropped the imports of the retired rewrite helpers and serves the captured page
  as-is. Legacy-Next `photos.html` hydrates with 0 console errors, 5/5 images decoded and visible.
  The only outside URL attempted by the page is its own GTM script declared in the captured HTML;
  the replay handler blocks it locally. No request reaches `app.weareheadless.com` or any other
  origin.
- **Live astrid review** at 1100 px and 390 px across `/`, `/color-y-corte/`,
  `/maquillaje-y-peinado/`, `/novias/`, `/en/`, `/en/color-and-cuts/`, `/en/makeup-and-hair/`,
  `/en/bridal/`: every page returns 200 with the review headers, hydrates (GSAP object and hero
  lines), and loads every image it declares (2–3 per page, natural width > 0). Six widget-free
  pages × 2 widths have zero console errors and zero requests outside the review host; fonts
  load in the sandboxed frame. The two bridal pages carry the site's own Cloudflare Turnstile
  embed, which the browser attempts at `challenges.cloudflare.com` in the production bytes; its
  domain-bound widget rejects a preview hostname (`Turnstile Error 110200`) and is reported
  separately, not as a page or platform leak. Neither the frozen page nor astrid's pages declare
  a `<video>` element, so video playback was not exercised on this tenant.
- **Traversal** on the review host (`/../`, `/%2e%2e/`, `/%2e%2e%2fetc/passwd`,
  `/%252e%252e%252f.review/content.json`, `/..%2f..%2fetc/passwd`, `/%2e%2e%5cwindows`,
  `//app.weareheadless.com/`, `/.review/content.json`, `/revision.json`, `/.env`) is refused
  (400/404); `POST /` is 405 "A review host is read-only." The dashboard asset route refuses the
  same traversal spellings (404/409) with or without the exact review id and never leaks bytes.
- **Review build provenance**: the staged commit tree, the staged tree and the review source tree
  match; the review root's live response names `x-preview-revision: rev-872f93170ebc` and
  `x-preview-state: review`. The live built front is `content-v2`, hash
  `c1742598b40af884df387142ba0afea2d53e4f205ca4351d025e323cf2bb4318`, 26 server modules,
  19 client assets, 45 files, 2,109,579 bytes. The snapshot's `revision.json`, `.review/front.json`
  and the tree's `review-build.json` agree; recomputing the manifest from the build's `dist/`
  files matched every digest, size and the overall hash (0 mismatches).
- **Live content, not frozen content**: the prepared snapshot carries only the staged build; the
  generated content engine answers every call through `POST /api/internal/site-content` with the
  front's declared contract, and the dashboard answers both `content-v1` and `content-v2` from
  the site's live published EmDash reads. A content-only change has no stored revision and no
  frozen content to restore; preview state carries no content digest and `?c=` is passed through
  as the site's own query parameter. The dashboard tests include a guard that fails if frozen or
  held review content returns to the preview paths.
- **After retirement**: the gate was rerun on the deployed `main` commits (`42c2997` workspace
  runtime, `d97c0f07` dashboard) and passed overall. The proposal stayed `proposed`, the review
  stayed `ready`, and no content or release was written.
