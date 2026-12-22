# Review host: a held review served from its own origin

**Shipped 2026-12-21.** Every held review is served from its own short-lived host, natively and
read-only. The host draws two inputs through one path: a front build (the production build of a
staged commit when there is one, otherwise the site's current stored live front, materialized
without a rebuild) and a content source (the review's frozen bytes, selected by its review id).
One mechanism applies to every tenant; there is no per-tenant host, flag, secret or rollout list in
it.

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
domains — as `<label>.weareheadless.site` → `review:<workspaceId>:<identity>:<reviewId>` with a
1800-second TTL, refreshed by a frame load (the trailing review id is optional for an older entry;
dispatch forwards it as `x-review-id`). It is removed when the review is superseded, promoted, closed,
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

- **The staged commit's production build.** A held source review records its `staged_commit` and
  `staged_tree`. The frame asks `POST /prepare { commit, tree, serve: false }`; the workspace
  fetches that commit into a scratch repository, builds the snapshot, verifies that the commit
  names the expected tree and that the snapshot's computed tree equals it, caches the snapshot and
  its production build per tree beside the snapshots, and records the built front's hash and
  manifest in the revision record. The build runs the site's own production build (`npm ci` plus
  the site's build script) and serves the built Worker natively under `wrangler dev --local`, with
  no HTML, module, CSS or Flight rewriting. Unsupported hosting is reported in a sentence; no
  development runtime is substituted.
- **The site's current live front for a content-only review.** A held content change has no
  staged commit. Its front is the site's installed live front artifact, read whole from the
  releases bucket through the dashboard's internal `GET /api/internal/site-front` (pinned to the
  tenant's own platform site and repository), materialized into the same per-front cache the
  runtime reads (`dist/server`, `dist/client`, `dist/content-contract.txt`) with no rebuild, and
  served through the same `wrangler dev --local` review runtime. No new Worker, service, KV
  namespace or second preview lane is involved.
- **Frozen review content.** The stored review's frozen content digest and bytes are restored to
  the prepared snapshot before the frame redirects, exactly as the review recorded them. The
  restore names the review id (`?review=<id>`), the workspace maps that id to its held digest in
  `.review/review-ids/<id>` beside the existing `.review/reviews/<digest>.json` store, and the
  runtime injects those exact bytes for this review. A staged code review with held content (both
  inputs) uses the staged build with its held content; a content-only review uses the live stored
  front with its held content; a code review with no staged build still refuses to draw.
- **Engine-owned media.** `/_emdash/api/media/file/…`, `/media/…`, `/_assets/…` and image
  endpoints that the production build does not answer are read from the site's live origin by
  their original paths, as live does.
- **The frame.** A held review's frame verifies the stored review's source identity and tree
  against the staged commit/tree, calls `/prepare`, restores content, mints or refreshes the host
  label and redirects (`307`) to `https://<label>.weareheadless.site<encoded route><query>`. If
  the container is asleep or still starting (503, or 500 "container is not listening"), it wakes the
  workspace and shows the starting document, which reloads itself every two seconds. No live page
  is ever drawn in place of a held review. A content-only held review prepares the working-copy
  snapshot (`POST /prepare { serve: false }`), restores its held content by review id, mints or
  refreshes the host label and redirects to `https://<label>.weareheadless.site<route>`; its front
  is the stored live front. A code review with no staged commit and tree still says so.
- **The workspace's live dev preview** keeps its own `/live` route and its own label. It is never
  presented as a review. Its document is now passed through without root-relative or module
  rewriting.

## 3. What was retired (done)

Removed after the gates below passed, with their tests updated:

| Item | Where |
| --- | --- |
| `rewriteMounted`, `rewriteModule`, `rewriteStylesheet` | `apps/web/src/lib/preview-assets.ts` |
| The frame's rewrite branch | `apps/web/src/app/c/[customerId]/preview/[proposalId]/frame/route.ts` |
| `passThrough`'s rewrite branch | `apps/web/src/app/c/[customerId]/preview/[proposalId]/asset/[...path]/route.ts` |
| `_root_relative`, `_module_absolute` and the mount rewrite helpers | `apps/platform-workspace/platform_workspace/revisions.py` |
| The prepared lane's `/live/${rest}` fetch | frame and asset routes (they fail closed for a stored review and never proxy the live server) |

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
- **Content-only review over the stored live front** (2026-12-22): on `weareheadless-com`,
  held change `7ee63370-6c9a-4438-a658-201e4946ff1a` / review
  `f3c1e411-4c11-442a-9cb5-059df9a8e924` (identity `rev-0fe11fdeaec6932d`, tree
  `f89cac2078b5d527ab858a3f4a30c4dae1ea1fb7`, content digest
  `733341db0d1c2187f786556690b29f94815ebe92bf0ac14f37254f15b96df25e`) drew the installed
  live front with the frozen held content and no rebuild. The review host served `/`,
  `/engine` and `/products` at 1100 px and 390 px with `x-preview-state: review`,
  `x-preview-revision: rev-0fe11fdeaec6932d`, no horizontal overflow, loaded fonts, and zero
  console errors, page errors, failed requests or requests outside the host. `/products`
  carried both the held title and the held summary; live `/products` stayed 404 before and
  after, and live `/` and `/engine` stayed 200 unchanged. The dashboard preview frame opened
  on that host with zero console errors. Clicking Discard withdrew the change, superseded the
  review and removed its host KV entries (both reads 404); the unpublished draft product was
  deleted, and nothing was published.
- **After retirement**: the gate was rerun on the deployed `main` commits (`42c2997` workspace
  runtime, `d97c0f07` dashboard) and passed overall. The proposal stayed `proposed`, the review
  stayed `ready`, and no content or release was written.
