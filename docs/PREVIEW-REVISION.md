> **Superseded (2026-12-17, ARCHITECTURE rule 7):** the preview/release path described in this document is replaced by container preview and publish; see [TENANT-FROM-ZERO.md](TENANT-FROM-ZERO.md) ("Preview and publish in the container").

# Slice C — one real, immutable preview revision

Status: implemented and measured. No deployment, no publish, no release. This file is the design
note Slice C asked for in `docs/WORKSPACE-EDITING-IMPLEMENTATION-PLAN.md` §5; the plan's own text is
unchanged except for the pointer at the end of §5.

The owner's two reports govern it:

- *"she changed the font that wasnt asked, hero isnt showing on preview"*
- *"no it's not, I still see the live site"*

Both came from the same cause: the preview was a **patch** — the live page fetched from her host,
with the change's CSS appended and the words it replaces swapped in
(`apps/platform-workspace/platform_workspace/preview.py`). Anything structural (an added element, a
deleted rule, a changed script, a new route, a CMS-driven block) either could not appear or appeared
wrong, and the iframe the owner looked at and the pictures the assistant took were two different
documents that were only assumed to agree.

## 1. The integration chosen, from her repository

Checked, not assumed. Her checkout is `instances/platform/data/websites/susimacdonald/site`:

| What | Evidence |
|---|---|
| Framework | `astro` `^7.4.13`, `package.json`; `astro.config.mjs` |
| Rendering | `output: 'server'` — on-demand rendering, there is no static HTML to patch |
| Adapter | `@wix/astro-wix-hosting-adapter` `3.0.5` (`astro.config.mjs`), which wraps `@astrojs/cloudflare` |
| Data | `src/lib/cms.ts` reads `data/snapshot/` at request time; a Wix credential merges the live CMS over it |
| The repo's own build | `npm run build` = `node scripts/inject-registry.mjs && wix build` (measured: **27.7 s** on this host, snapshot of her tree) |
| The repo's own local runtime | `npm run dev` = `astro dev --host 127.0.0.1 --port 4321` |
| Site env the runtime needs | `@wix/astro` refuses to start without `WIX_CLIENT_ID`, then `WIX_CLIENT_INSTANCE_ID`, then `WIX_CLIENT_SECRET` (each measured as a hard failure at `astro:config:setup`). The repository's own CI writes exactly this set into `.env.local` from the `SITE_ENV` secret before building |
| Output of a release build | `dist/client`, `dist/server/entry.mjs` (a Workers module), `dist/_wix` — and its asset URLs are the **release placeholders** `http://_wix_statics_url_placeholder_` / `_wix_server_url_placeholder_`, substituted only by `wix release` |

So a build of the source is available and cheap, but **serving it** locally would mean running the
Workers module under a workerd host and substituting the hosting placeholders ourselves — a
hand-rolled imitation of Wix hosting. The repository's own answer to "look at this source" is
`astro dev`, its SSR runtime, which renders every route per request from the same code and the same
`data/snapshot/` the deployed site reads. That is what a revision is served with:

- **snapshot**: `git archive HEAD` + the working-copy diff applied + untracked files, in
  `<checkout parent>/agent-revisions/<identity>` (beside the checkout, like `agent-runs` and
  `agent-opencode`);
- **dependencies**: one `npm ci` per tenant from the snapshot's own `package-lock.json`, in
  `<checkout parent>/agent-node-modules`, reached by every snapshot through one `node_modules`
  symlink (`--prefer-offline`; the repository's own lockfile decides the toolchain);
- **runtime**: `astro dev` (the repo's `npm run dev` command, on its own port, with node 24 the way
  the repo's scripts use it) started per revision;
- **not** a patch of the live page, and not static HTML.

The dev server's own chrome — the Vite client and the Astro dev toolbar — is removed from every
document the preview serves; the site's own scripts, styles, fonts and elements are untouched, which
is what makes a changed client script visible.

## 2. Snapshot rules

Read-only git commands only: `rev-parse HEAD`, `status --porcelain`, `diff HEAD --name-status -z`,
`diff HEAD --binary`, `ls-files --others --exclude-standard -z`. Nothing stashes, resets, checks out
or rewrites the active editing checkout, and no "before" picture is taken by moving her tree: the
HEAD side comes from `git archive HEAD`, the changed side from the diff.

| Taken | How |
|---|---|
| Every tracked file | `git archive HEAD`, then `git apply -p1` of the working-copy diff on top (modifications, additions and deletions all carried by that one diff) |
| Untracked files | Only when git itself does not ignore them **and** they pass the explicit allowlist: a known source suffix (`.ts .js .astro .css .json .md .svg .png .woff2 …`), not one of `.env*`/`.dev.vars`, not inside `node_modules dist .astro .wix .wrangler media-backup agent-* …`, and at most 8 MB each |
| The site's own app environment | `<checkout parent>/preview.env` (the tenant's credential store, one file per tenant, mode 600) copied into the snapshot as `.env.local`, exactly as the repository's CI does. Key **names** are recorded in the revision; values never are |

Everything refused is **named** in the revision record (`refused: [{path, why}]`) — never silently
dropped: `git status --porcelain` and a content digest of the checkout are identical before and
after every preparation.

## 3. Revision identity and reuse

```
identity = "rev-" + sha256(base_commit + "\0" + content_id)[:16]
content_id = sha256(base commit, sha256(`git diff HEAD --binary`), each changed path with its
                      per-file diff digest, each taken untracked file's bytes, the snapshot rules)
```

Content, not the clock: a `touch` of every file leaves the identity alone (measured in
`tests/test_revisions.py`), so several edits in one turn are one revision and a second look is not a
second build. The artifact (`<identity>/revision.json` + the tree) is reused by identity; the
revision record carries **base commit**, **content identity**, **changed-file manifest**
(`path`, `change` = `modified`/`added`/`deleted`/`untracked`, with the total and a truncation flag),
**artifact location**, **status** and, when it fails, the **reason**.

Serving is per tenant: the last good revision stays up while the next is prepared, and older
servers and snapshots are stopped and pruned (the serving one and the newest few are kept).

## 4. Routes and what each returns

| Route | Returns |
|---|---|
| `GET {prefix}/working-copy` | the diff and the approximation patch (`approximation: true, verified: false, publish_ready: false`) **and** `revision` (identity, state, base commit, manifest, reason). It starts a preparation in the background when the checkout holds a revision that is not prepared yet — never in a request the owner waits for |
| `GET {prefix}/preview` | `{attempt, serving}`: what is being prepared, and which revision is actually being served |
| `GET {prefix}/preview/{identity}/{route}` | that route of the resolved revision, as the site's own runtime answered it. Headers: `x-preview-revision` (what was **served**), `x-preview-requested`, `x-preview-state`, `x-preview-note`, `x-preview-mount`. The document carries `<meta name="preview-revision">`, `<meta name="preview-route">` and any note, and its root-relative references are pointed at this service's own preview prefix |
| `POST {prefix}/render` (`bin/render`) | **prepares the working copy first**, then serves it and photographs it: `source: revision` with `revision`, `route` and the pictures, taken from **the frame's own URL and route**. Preparation is idempotent by content, so a look with no edit reuses the revision and its warm server. `source: approximation` (labelled, never verified) only when no revision can be served, and a picture of the last good revision says in its note that it is not the working copy |
| Dashboard `…/preview/{id}/frame?k=…&path=…` | the revision's own document, re-served under this change's asset proxy, with `x-preview-revision` and `x-preview-source: revision \| state \| approximation` |
| Dashboard `…/preview/{id}/asset/{path}` | the revision's files through our own origin (CORS open, bounded, size-capped), fetched from the workspace's preview with the tenant credential held server-side. The browser never sees a workspace credential |
| `bin/render --help` | usage, exit 0, **no request to the service at all** |

## 5. Failure states

| State | What the owner sees |
|---|---|
| preparing (first revision) | the workspace's own state document, in the document's own words, refreshing itself every 3s — the window keeps its URL and the revision appears in it without the frame navigating. Never the live page |
| prepared, its own runtime still starting | **the last good revision**, with a note saying the newest change is not ready and, in its own words, that it is *ready and its preview is starting*; the document looks at itself again every 3s, so the window reaches the change without the owner reloading |
| a preparation failed, a last good revision exists | **the last good revision**, with a note naming which revision failed and why (`x-preview-note`, `<meta name="preview-note">`, and a visible note element); the window stops looking at itself — the reason stays until the owner acts |
| a preview revision is not serving and none ever was | the state document (preparing / failed with the reason). Never the live page under a Preview flag |
| the workspace cannot be reached at all | the frame falls back to the **labelled approximation** — the live page with the change applied, marked `x-preview-source: approximation`, `x-preview-verified: false`, with the label in the document. When nothing of the change lands, it says it cannot be drawn instead |
| a preparation failed | `attempt.state = "failed"` with the reason; `serving` still names the last good revision. A failed preparation never claims a change landed |

The approximation is never marked verified and never publish-ready; a change in the workspace carries
no branch, so nothing offers it for release (Slice D's concern).

## 6. Measured

Measured on a **disposable tenant**, never on her checkout: the repository cloned from her checkout
at `db6e951` into a scratch tenant with its own revision directory, dependency store, service
instance, data directory and port, and its `site_url` pointed at a dead loopback port so production
could not be reached even by accident. Her checkout was read only; before and after,
`git status --porcelain` is the same two lines and HEAD is unchanged.

One turn's edit was made in the disposable checkout, of exactly the three kinds the acceptance
names: a **new element** (`src/components/ProbeBanner.astro`, a new file, included in `Base.astro`),
a **removed CSS declaration** (`.phones { gap: 34px }`, a flex row of two phone links), and a
**changed client script** (`document.documentElement.dataset.probeScript = "changed"` added to the
inline script in `WhatsAppLauncher.astro`).

### Preparation and reuse

| | |
|---|---|
| The tenant's own dependencies (`npm ci` from the snapshot's lockfile) | **25.7 s** (warm npm cache) |
| Snapshot (`git archive HEAD` + the diff + untracked files) | **0.3 s** — identity `rev-5eac4cabeb4f5d09`, base `db6e9511475f`, 4 files: `Header.astro` modified, `WhatsAppLauncher.astro` modified, `Base.astro` modified, `ProbeBanner.astro` untracked |
| The site's own runtime up (`astro dev`, the repository's `npm run dev`) | **30.6 s** on its own port (first start of that snapshot; it compiles pages on demand) |
| One route proxied after that | **0.61 s**, 1 338 242 bytes |
| A second look at the same content | the artifact's own `prepared_at` unchanged (**no second build**), and the service's `working-copy.revision.identity` is the same identity |
| A second revision (the removed declaration put back) | identity `rev-065dc22524e884af`, 3 files: `Header.astro` back to its committed content is not a change, so the manifest names `WhatsAppLauncher.astro`, `Base.astro` and `ProbeBanner.astro` |
| `working-copy` | `approximation: true, verified: false, publish_ready: false` **beside** the revision, so nothing can mistake the patch for the build |

### The served revision, in a real browser

Six loads — `/`, `/es/`, and the CMS-backed `/real-estate-listings`, at 1280 px and 390 px — all
`200`, all carrying `preview-revision` = the identity, and all showing:

- `banner='Added by the probe'` — **the added element appears**, on a page that had no such element;
- `client-script='changed'` — **the changed client script ran**;
- `phones-gap=0px` on every load at 1280 px with the declaration removed, and **34 px at 1280 px on
  all three routes** with it put back, in the second revision, whose document named itself
  (`rev-065dc22524e884af`) on every load — **the removed CSS appears, both ways, measured**. At
  390 px the row is hidden by the site's **own** `@media (max-width: 1020px) { .phones, .social {
  display: none } }`, so there is no distance to measure there; the site's own CSS, recorded rather
  than smoothed over;
- `sheets=8, rules=307` (6/203 on the listings page) with the site's own `--night` band
  (`rgb(15, 18, 17)`) and its self-hosted face (`Poppins, …`) — the revision's own stylesheets and
  fonts arrived, so what the browser drew is the site and not an unstyled skeleton;
- the site's own real titles in both languages (`Susi MacDonald | Riviera Maya Real Estate`,
  `Susi MacDonald | Bienes raíces en la Riviera Maya`).

### Prepared is not yet served

The state has two steps, and the frame says which one it is in: `attempt.state = prepared` means the
tree is ready, while `serving` moves only once the new revision's own runtime answers on its own port.

| | |
|---|---|
| the frame's URL for the prepared revision, before its runtime answers | **the last good revision** — `x-preview-revision: rev-5eac4cabeb4f5d09` — with the note *"The newest change is not ready, so this is the last good preview (rev-5eac4cabeb4f5d09). the newest change is ready and its preview is starting"*, and a 3 s self-refresh |
| the same URL once it answers | `x-preview-revision: rev-065dc22524e884af`, **no note** |
| the browser on it | the restored `gap: 34px` in force at 1280 px on all three routes — the change is served, not the revision before it |

The probe learned this the hard way and the note keeps the lesson: its first attempt measured the
*previous* revision's CSS (0 px) because it asked for the new revision's document the moment
`attempt.state` said `prepared` — which is before its own runtime answers. Prepared is not served.
The probe now waits for the revision the service says it is **serving**, and the owner's window is
told which of the two it is while it waits, without a reload.

### One revision, named by both readers

`bin/render` (`POST /render`, route `/es/`) answered `source: revision, approximation: False` with
`revision.identity = rev-5eac4cabeb4f5d09`, `route: /es/` and four pictures, and the document served
for that same route carried `x-preview-revision: rev-5eac4cabeb4f5d09` — the window and the picture
name one revision on one route.

`/render` **prepares the working copy before it photographs anything** (2026-12-10). It used to shoot
whatever revision happened to be serving — after an edit, the one from before it — so a turn that
changed a rule and rendered saw the old page, and then read this service's own code to find out why.
The same class of change took 10 m 22 s and 82 tool calls that way, and 65 s and 10 tool calls on a
disposable tenant afterwards. `prepare` is idempotent by content, so a second look with no edit reuses
the revision and its warm runtime; a picture of the last good revision, when the working copy could
not be prepared, says in its note that it is not the working copy and why.

| | |
|---|---|
| `render`, checkout unchanged (her tenant, runtime warm) | **16.7 s**, 4 pictures, `source: revision` |
| `render`, one rule edited | **37.3 s** (snapshot + the revision's own runtime + pictures), new identity |
| a whole one-line change through the API, disposable tenant | **65 s**, **10 tool calls**, one `render`, answer correct — the same class took **465 s** and 43 calls before |

### A preparation that fails

The lockfile the tenant's dependencies are installed from was taken away, and the revision that
followed failed to prepare:

| | |
|---|---|
| `attempt.state` | `failed`, with the reason (`the checkout has no package-lock.json to install a preview from`) |
| `serving.identity` | **still the last good revision** |
| the document served for the failed revision | `x-preview-revision` = the last good identity, a visible note and `<meta name="preview-note">` saying which revision failed and why, and the last good revision's own content (`Added by the probe`) in the body |
| the live site | never fetched and never served: the disposable tenant's `site_url` is a dead loopback port |

### The checkout, and production

| | |
|---|---|
| `git status --porcelain` + content digest of the checkout, before and after preparing a revision | **identical**, every time (measured around the first, the second and the failed preparation) |
| anything new inside the checkout | none: revisions, dependencies and state live beside it (`agent-revisions/`, `agent-node-modules/`) |
| her checkout | read only: `M docs/DESIGN.md`, `M src/components/Header.astro` and HEAD `db6e9511475f4061130c57ca453a1ae959652e14` before and after |
| production | never addressed by the probe (its tenant's site address is loopback); nothing is deployed, published or released by this slice |

### What the site's own runtime cost us, and what the code does about it

Three measured fragilities, all in the repository's own dev runtime, all now handled rather than
hoped away:

- **A request before its integrations exist kills `astro dev`**: `@wix/astro` asserts on the first
  request that arrives before its model is set up (`AssertionError: null == true`, then an unhandled
  rejection and the server exits). The readiness check therefore waits on the port **without** a
  request, then on the server's own "ready" line, then a settle, and only then requests a path; a
  server that dies while starting is started again once on a fresh port.
- **The runtime takes host-global ports** (Vite's HMR socket and the integration's own dev server).
  With one revision already serving, the next one's start was measured to survive it — `WebSocket
  server error: Port 24678 is already in use`, then `Port 6002 is in use, trying another one…`: HMR
  off, the revision still answered. A stray preview server from an *earlier* run made a later start
  crash. One preview runtime at a time per host is the safe assumption; the service stops every other
  revision's server when it starts a new one.
- **A revision server does not die with its parent** (it is started in its own session, so a turn's
  process-group kill can never reach it): measured, a plain SIGTERM left an `astro dev` orphaned
  with its port and its memory. The service now stops them on the signal (in its own lifespan
  handler, delegating to uvicorn's) and at interpreter exit.

The site's app environment is required to boot it at all (measured: `@wix/astro` refuses without
`WIX_CLIENT_ID`, then `WIX_CLIENT_INSTANCE_ID`, then `WIX_CLIENT_SECRET`), which is why it comes from
the tenant's credential store and is copied into the snapshot the way the repository's own CI does.


## 7. The first preview of the real tenant, measured

Everything above was measured on a disposable tenant. The first time the same code ran for the
owner's own tenant, it failed, and the failures were real:

- **The install came up without the platform's native binary.** `npm ci --prefer-offline` finished
  successfully against a cold cache and left the tree with no `@rolldown/binding-linux-x64-gnu`
  (npm's optional-dependency bug, npm/cli#4828). `astro dev` then died instantly with `Cannot find
  native binding`. A warm re-install produced a good tree, so the fix is a check and one retry: after
  installing, if the lock names a native optional package for this platform and **none** of the
  variants landed, the tree is thrown away and installed once more **without** `--prefer-offline`;
  if it is still missing the failure is named. (A lock may legitimately hold glibc and musl variants,
  so the question is whether any platform-matching optional package landed, not whether all did.)
- **The first revision after a service restart was never served.** `serve` was only reached from the
  resolution when a revision was *already* serving, so with nothing up a prepared revision answered
  "This change could not be prepared as a revision — the workspace did not say why" forever. A
  prepared revision with no runtime is now started behind the answer (`start_in_background`, one
  thread per tenant and identity), the frame is told it is *starting* and looks again in 3 s, and a
  runtime that fails is recorded (`serve_error`) and named once instead of being retried on every
  look. Three new tests in `tests/test_revisions.py` hold the three states apart: prepared and
  starting, prepared with a runtime that would not start, and an install that came up without the
  native binary.

Measured on her tenant, through the real service (`/v1/workspace/preview/rev-3bb2f8d53327c10b/`,
base `db6e951`):

| | |
|---|---|
| first look, runtime not up | `200`, `x-preview-state: starting`, 888 bytes, `http-equiv="refresh"` — never the live site |
| the same URL 28.6 s later | `200`, `x-preview-state: prepared`, 1 391 920 bytes, `<title>Susi MacDonald \| Riviera Maya Real Estate</title>`, `<meta name="preview-revision" content="rev-3bb2f8d53327c10b">` |
| her working copy in that document | her uncommitted `Header.astro` is in it: `class="brand__tag-part"` (2 in the markup), `.brand` `gap: 12px`, `.brand__type` `padding-left: 12px`, none of which is on the live page |
| the document's own asset references | pointed at `/v1/workspace/preview/rev-3bb2f8d53327c10b/…`; its fonts (`allura-wordmark-latin.woff2`), images (`brand/lotus-128.webp`) and client elements (`elements/home-about-v1.js`) resolve when asked for — the logo was still not drawn until the `srcset` rewrite below |
| prepared is not served | the `starting` answer, the 3 s refresh and the 28.6 s wait are the probe's own numbers, on her repository, not a fixture |

### Through the deployed dashboard

The dashboard half was deployed (`23bffb5b` at 100%) and probed from outside, with no session, on the
route the frame uses for the site's own files — the one lane that can be read without the signed
frame capability:

| | |
|---|---|
| `…/preview/<change>/asset/fonts/allura-wordmark-latin.woff2` | `200`, 13 952 bytes, `Access-Control-Allow-Origin: *`, `Content-Type: font/woff2` |
| `…/asset/brand/lotus-128.webp` | `200`, 9 460 bytes |
| `…/asset/elements/home-about-v1.js` | `200`, 15 951 bytes |

Those bytes come from the revision's own runtime, through the Worker and the platform service with
the tenant credential held server-side: the production path from the dashboard to her source is
live, not a fixture. The frame route itself is unchanged in how it is authorised, and it was **not**
probed through a signed-in session (Clerk cannot be driven from this host) — the same gap §8 below
already names.

That probe asked for the files and they answered, and the page still showed a broken logo — a
lesson about what a file probe proves. Her header's golden lotus is the only image on the site with
a `srcset` (`/brand/lotus-128.webp 2x, /brand/lotus-192.webp 3x`), and the document rewrite pointed
`src`, `poster` and `href` at the preview prefix but not `srcset`. A browser that is given a
`srcset` chooses from it and never asks for `src`, and the candidates were still root-relative, so
they resolved against the dashboard's own root — `https://app.weareheadless.com/brand/lotus-128.webp`,
`404` — and the mark drew as a broken image in an otherwise correct preview. The same gap was in the
labelled approximation lane (`lib/preview-assets.ts`, the live page's `srcset`).

Both now rewrite the candidate list: the platform's `_root_relative` (per revision) and
`rewriteUrls` (the sketch), leaving absolute and protocol-relative candidates alone, so a CDN image
in the same list keeps its own address. Proved by
`tests/test_revisions.py::test_a_srcset_is_pointed_at_the_preview_prefix_like_src` on her document's
own markup, and by `tests/code-preview.test.ts` for the sketch.

One repair went with it: the change row for her current header edit had been written before this
slice existed, so it carried the approximation and no revision. Its `preview_json` now names
`rev-3bb2f8d53327c10b` — exactly what the next turn under this code would have written — which is
what let the deployed asset route be probed above. Every turn from now on records the revision
itself (`recordWorkingCopy`).

## 8. What is deliberately not done here

- **Publishing** is Slice D's own note now (`docs/PUBLISH-FROM-THE-EDITOR.md`): a revision is
  committed on its own branch and released only on a press. This note stops at the revision.
- **The dashboard's `site-agent-api` timing payload** stays as Slice B left it.
- **The approximation** is kept, labelled, as the fallback the plan allows; it is retired from the
  truth path whenever a revision serves.
- **Evidence split.** The platform side above is live: a real service, a real browser, a real
  failure, her repository's own code. The dashboard side is fixture-level — the frame and asset
  routes, the recorded revision and the window's own rendering are covered by
  `apps/web/tests/preview-revision.test.ts` and the files it extends, which drive the real route
  handlers against a real SQLite database and a stubbed workspace. Signed-in acceptance through the
  deployed dashboard is `docs/WORKSPACE-EDITING-IMPLEMENTATION-PLAN.md` §7's own step and was not
  run here.
- **The resolution is pinned offline.** `tests/test_revisions.py` (part of the service's 50-test
  suite) covers the states the live probe exercised: the requested revision served when it is the one
  serving; the last good revision with its honest note while the newest is preparing or prepared and
  still starting; a self-refresh in those two states and none after a failure; secrets and generated
  output never taken; and the checkout byte-identical around every preparation.
- **The first preparation is slow** (dependencies 25.7 s, runtime 30.6 s): the owner's first look
  after an edit waits, with the workspace saying "preparing". Later revisions reuse the tenant's
  dependencies and the artifact is not rebuilt for the same content, but each changed revision does
  start the runtime afresh (that is what makes a revision immutable), which costs ~31 s on this host.
  Until it answers, the frame keeps the last good revision and says which of the two it is; the
  change's own words and CSS are then served without the owner reloading.
- **Dev-mode chrome is removed by name** (the Vite client and the Astro dev toolbar). If the runtime
  grows another injected script, the preview would show it; the removal list is explicit so that is
  visible in review rather than silent.
- **One preview runtime per host.** The site's runtime takes host-global ports; two tenants'
  revisions serving at the same second on one host can collide. The service serialises within a
  tenant; cross-tenant collision is unhandled (and unmeasured).
