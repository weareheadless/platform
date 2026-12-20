# Review host: a held review served from its own origin

**Proposed 2026-12-20 — not shipped.** Nothing in this page exists yet: no host, no KV entry, no
removed rewrite. It is the design note the three preview reports need, written to be approved or
corrected before any of it is built. Everything it describes is one mechanism for every tenant;
there is no per-tenant host, flag, secret or rollout list in it.

## The three reports, and what each one actually was

| Report | Cause in code |
| --- | --- |
| A review's preview draws the live site | `frame/route.ts:166` fetches `${agent.baseUrl}/live${route}` and never uses the `identity` it was given (`fromRevision` takes it at `:142` and drops it); the asset lane does the same at `asset/[...path]/route.ts:121`. A held review has no prepared revision at all, so the live working copy is the only thing there is to draw. |
| Images 404 on a legacy Next site | The path guards refused any route whose *text* contained `..` — `_route` and `_raw_route` in `app.py`, `bounded`/`proxied` in `preview-assets.ts` — and a legacy Next build names its chunks `app/(frontend)/[...slug]/page-<hash>.js`. Fixed: only a whole `.`/`..` segment climbs. |
| React #412, the page never hydrates | `rewriteMounted` (`preview-assets.ts:224`) matches `${mount}([^"'\s),<>]*)`, so its character class swallows the trailing `\` of `\"/_next/…\"` and inserts `?r=<id>` between the backslash and the quote: `.jpeg\?r=…"` ends the string early and the Flight payload becomes invalid JavaScript. |

The third one is why this note exists. Escape-only repairs still leave the module graph naming the
dashboard's root (`app.weareheadless.com/_front/…`, 500, `ChunkLoadError`), and the frozen replay
shows that a native root serves the same bytes unmodified with 5/5 images and no console errors. The
answer is not a better rewrite; it is a document whose references are already correct.

## Why a held review has no runtime today

Confirmed by reading the lane, not assumed:

- `serve()` (`revisions.py:2142`) refuses `tenant.hosting == "worker"`, and the live lane
  (`_start_live`, `:2450`) runs `astro dev`, or `next dev` for a worker-hosted site, **over the
  workspace's working copy**.
- A site Worker is one composed script per site — engine plus one front version, uploaded per front
  version by `uploadSiteScript` (`packages/sites/src/install.ts`). Cloudflare cannot route a host to
  a non-active version, so a live site cannot also serve a review's front.
- A held review has nothing built. `/_front/` is a release artifact: the site's repository builds it
  (`build.yml`), `startRelease` runs no build (`site-release.ts:647`), and the staged manifest is
  keyed on the per-deployment `FRONT_VERSION` binding (`site/src/lib/staged-assets.ts`).
- So the only source-faithful runtime a held review can have is the workspace's own staging runtime
  over `revisions/<identity>/`, which is exactly what the revision document lane already starts —
  and then rewrites (`_root_relative` `revisions.py:3509`, `_module_absolute` `:3552`).

## 1. The host

**Name.** One label under the sites zone: `<label>.weareheadless.site`, where `label` is `r`
followed by 80 random bits in lowercase base32 (for example `r7xk2m4q9vb3htd5n`). One DNS label,
no `www`, nothing per tenant. The zone's wildcard record and its `*.<domain>/*` route already point
at `wh-dispatch` (`dispatch/setup-zone.mjs`), so a review host costs **no new DNS record and no new
certificate**; only a hostname that has never been looked up before.

**Why the label is random.** It removes the whole token problem. A review document is full of
root-relative references (`/_next/…`, `/_emdash/api/media/file/…`); a token in the query string
would be dropped by them, and a cookie is unreliable in the frame's opaque-origin iframe
(`sandbox="allow-scripts"`) and blocked outright by browsers that refuse third-party cookies. An
unguessable, short-lived hostname needs neither: the browser requests the host and everything under
it exactly as a site would.

**Authorization.** The dashboard writes `HOSTS` — the KV map dispatch already reads for owner
domains (`dispatch/src/index.js:54`) — as `<label>.weareheadless.site` → `review:<identity>`, with
expiry. It is written when the frame is drawn for a held review and deleted when the review is
superseded, promoted, closed, or its TTL (30 minutes, refreshed by a frame load) lapses. The host is
then the capability: unguessable and short-lived, and dispatch refuses a label it cannot find rather
than probing a Worker. Every answer carries `x-robots-tag: noindex`, `cache-control: no-store` and
`referrer-policy: no-referrer`.

**Request path.** `dispatch` → `headless-sandbox` (service binding, internal credential) → the
tenant's Durable Object → the container's workspace in **review root mode**. Dispatch needs two
things it does not have: a branch that takes a `review:` entry in `HOSTS` *before* the canonical
redirect and the page cache, and a service binding to the sandbox Worker. Both are deployment
constants, identical for every site. A site id can never collide with the reserved label prefix, and
provisioning should refuse a label that starts with `r` + 16+ base32 characters.

## 2. What the host serves

The review's **staged tree**, read-only, at a native root:

- **Which artifact.** The review row's `staged_commit` and `staged_tree`. The workspace gains the
  commit lane the queue already anticipates: `POST /prepare` with `commit` (and the expected
  `tree`), which fetches into a scratch bare repo, snapshots with `_snapshot_tree`, verifies the
  computed tree OID equals the stored one, and serves it under the review's identity — never the
  owner's working copy. `_IDENTITY` (`revisions.py:116`) must accept `rev-[0-9a-f]{12}` as well as
  `rev-[0-9a-f]{16}`; a workspace identity is content-derived (`identify()`, `:366`) and cannot
  collide.
- **No rewriting.** The request path, query and redirects go to the runtime unchanged, and its
  answers come back byte for byte. Removing the dev runtime's own injected client and toolbar tags
  stays (the site's own inline scripts are never touched) — that is the only edit, and it is the one
  the replay proves is safe. No path bases, no module specifiers, no Flight payloads.
- **Media stays engine-owned**, at its original paths: `/_emdash/api/media/file/…`, `/_front/…`,
  `/_assets/…` are answered by the platform media handler (`_platform_live_asset`, `:3136`) reading
  the site's own media, as live does. A review has no `/_front/` build; the staging runtime emits
  its own `/_next/…` paths, and both are the same origin, so neither is rewritten.
- **The frame** embeds that host, and labels the revision it draws from `x-preview-revision`
  (`rev-…`), not `source: live`. A review with no staged tree says so instead of drawing live, and a
  superseded review (409 at `frame/route.ts:447`) draws nothing.

The workspace's live dev preview keeps its own route and its own label; it is never presented as a
review.

## 3. What gets retired

Only after the gates in §4 pass, in this order, each with its tests:

| Item | Where |
| --- | --- |
| `rewriteMounted`, `rewriteModule`, `rewriteStylesheet` | `preview-assets.ts:224`, `:212`, `:188` |
| The frame's rewrite branch | `frame/route.ts:228` |
| `passThrough`'s rewrite branch | `asset/[...path]/route.ts:188-190` |
| `_root_relative`, `_module_absolute` | `revisions.py:3509`, `:3552` |
| The prepared lane's `/live/${rest}` fetch | `frame/route.ts:166`, `asset/[...path]/route.ts:121` |

## 4. Deploy order and gates

1. `dispatch` — reserved-label branch, sandbox binding. Inert until a `HOSTS` review entry exists.
2. `headless-sandbox` — the image carrying review root mode (`sg docker -c "npx wrangler deploy
   --config wrangler.sandbox.jsonc"`).
3. Coordinator — `sudo -n systemctl restart headless-platform-api`, after the commit lane and
   `_IDENTITY` widening.
4. Dashboard — frame mints the host entry, then the rewrites are removed once §5 is green.

Check the live version before each step and never overwrite a newer deployment.

## 5. Acceptance gates

The frozen replay at `/home/admin/.cache/opencode-tmp/opencode/preview-replay-76dQoV` is the gate,
run against the real host and extended, not replaced:

- a legacy-Next page and a standard page both hydrate: **0 console errors** and **no request to any
  origin but the review host** (a leak to `app.weareheadless.com` for a chunk fails the gate);
- every image the page declares loads (5/5 on the replay's page), and video plays;
- at 1100 px and 390 px;
- a traversal attempt (`/../`, `%2e%2e/`, encoded and double-encoded) is still refused on the new
  host and on the existing routes;
- live proof on a disposable held review — astridrincon's `rev-24556d3374a8`, never inmersion's.

## 6. Open questions for SOL

1. The signed-label auth (§1) instead of a query/cookie token: approve or replace.
2. The service binding `dispatch` → `headless-sandbox`: acceptable as a deployment constant?
3. Review root mode lives in the workspace process or in the sandbox Worker? (The workspace owns the
   runtime today.)
