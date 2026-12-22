# Workspace coordinator

The workspace service is the FastAPI app in `apps/platform-workspace` (`/srv/headless-platform` on
the box, read-only here). It is the tenant's checkout, preview browser and chat runner, and it is
one app mounted in three roles (`platform_workspace/app.py:566`):

| Role | Mounts | Where it runs |
| --- | --- | --- |
| `coordinator` | Chat, jobs, wake and publish; forwards preview work to the container when the sandbox provider is `cloudflare` | The platform host |
| `site` | Working copy, revisions, preview rendering, `turn`, `live`, `look`; needs a checkout and a browser, no store | Inside the tenant container |
| `all` | Every route, both halves in one process | The box today |

`create_app` builds the same app for each role (`platform_workspace/app.py:566`); a route is
mounted by `if coordinator:` (`:725`) or `if site:` (`:1118`). The box runs `role="all"`.

## Connection

- Base path: `prefix` from `workspace.yaml`, default `/v1/workspace` (`platform_workspace/config.py:222`).
- Bind: `127.0.0.1:3025` by default (`platform_workspace/config.py:221`).
- Health: `GET /healthz` returns the tenant list and the code state (`platform_workspace/app.py:721`).
- Tenants: fetched from the dashboard, `GET /api/internal/workspace-tenants`, and cached with a
  periodic refresh (`TenantDirectory`, `platform_workspace/config.py:397`). A YAML `tenants` block
  is refused, so a stale local entry can never be read as a live tenant.

### Authentication

Every route except `/healthz` calls `require(request)` (`platform_workspace/app.py:665`). It reads
`Authorization: Bearer …`, hashes the value with SHA-256, and compares it to each tenant's
`bearer_sha256` (or its plaintext `token`) with `hmac.compare_digest`. No match is `401`. The
matched tenant is the request's only identity; no header or body can choose another.

`job_id_for` (`platform_workspace/app.py:687`) attributes a preview to a chat turn: the
`x-platform-job` header wins, otherwise the tenant's newest job is used. It is best effort and
never fails a preview.

## Preview delivery and browser checks

**Review host.** A held review is served from its own short-lived origin (the `<label>` host
described in [preview-review-host](../preview-review-host.md)) by the production build of its
staged commit. The review host has one input, the staged build: the workspace fetches the commit,
verifies its tree, builds it once per tree and serves the built Worker natively. The staging
action triggers the build once in the background via `POST /review-stage` (`retry: true` clears a
recorded failure); a view asks with `retry: false`, never blocks on a build, and reads the
finished build or the static polling/error state. A lockfile matching the tenant's existing
install reuses its `node_modules` through a linked layout, and a changed lockfile caches one
install per lockfile digest, so review builds no longer add a gigabyte to each snapshot. A build
or runtime failure is persisted beside the cache and reported once without retrying. Runtime
start is serialised per review revision, so concurrent polls never start or kill a second
runtime. Content is never frozen, restored or selected by review id for a preview; the generated
engine reads the site's live published EmDash content through the gateway content route (`POST
/api/internal/site-content`, `WH_PLATFORM_CONTENT_URL`, with the front's declared `content-v1` or
`content-v2` contract), the same database the live site reads. Engine-owned media falls back to
the site's live origin by original path. Do not edit JavaScript, HTML or CSS to carry a review
credential, and do not substitute `/live` for a held review.

**Working-copy preview.** The workspace opens on the signed live working copy
(`/c/:customerId/site/:siteId/live/:token?path=…`), not on a review; a review is opened through its
own link `/c/:customerId/preview/:proposalId?r=<reviewId>`. The live capability is a signed
`live` token scoped to customer, site and expiry; the proxy rewrites root-relative references under
the capability path and talks to the tenant's `/live` dev server. A publish operation keeps the
working-copy preview visible while the release runs and refreshes it after success, so the
preview never reverts to the pre-change live site. See
[preview-review-host](../preview-review-host.md).

In an earlier implementation the workspace mounted paths under its API and the dashboard moved
them again under the change's asset URL. In a sandboxed Chromium replay of legacy HTML, an
escaped quote in an inline Next payload lost its escape: the review query went between
the backslash and quote. The result was a syntax error and React #412 even though five JPEG
requests succeeded. Repairing that escape alone in the replay let the runtime request chunks
at the dashboard root; the browser then lost the rendered images. A sample root chunk
returned HTML (500). With unchanged HTML on an isolated test origin, mapping native paths
to the same review asset service, all five images decoded and were visible on scroll at
1100 and 390 CSS pixels. This was a controlled replay, not a signed end-to-end review.

**Review-host contract:**

- Keep the mutable editor preview separate from an approval preview. Prepare the latter
  once in the container from the selected source using the release build. Store the artifact
  and manifest keyed by tenant and tree digest. Promote that exact artifact on approval;
  if it is unavailable, show preparation or failure, never substitute `/live`.
- Give each review an isolated origin with a short-lived, revocable, review-scoped access
  grant. Resolve tenant and artifact on the server. No dashboard cookies, workspace secrets
  or write APIs. Preserve native paths, redirects, queries, module imports and range requests.
  Do not edit JavaScript, HTML or CSS to carry a review credential. Keep the iframe sandbox.
- Use the production router's ownership rules. Source files come only from the artifact;
  public media comes from the tenant's engine by storage key, resolved from the media id.
  Live content remains live through the gateway content route. A missing asset is an explicit
  error, not a fallback page.
- Verify in a real frame on a disposable tenant, including after stopping the workspace:
  change the checkout after staging, load a deep route on desktop and mobile, scroll through
  lazy images, check `currentSrc`, successful decode, visibility, fonts, dynamic chunks,
  hero video range responses and script errors. Require no dashboard-root asset requests.
  Check revoked and crossed tenant grants fail closed. On supersession replace the entire
  frame with a clear stale state; do not leave a document with half its assets unavailable.

## Routes

### Coordinator (chat and jobs)

| Method | Path | Behaviour |
| --- | --- | --- |
| `POST` | `/wake` | Start the tenant workspace, or answer `starting` when a wake is already preparing. Never two `ensure` calls at once. `app.py:767` |
| `POST` | `/publish` | Accept one granted publish in the container; verifies the grant names this tenant and commit before starting. `app.py:794` |
| `POST` | `/chat` | Accept a message, create the job, run the turn in a background thread, answer `{conversation_id, job_id}`. `app.py:995` |
| `GET` | `/chat/status` | The conversation's active job plus the sandbox state (`absent`, `starting`, `ready`, `working`, `failed`). Never starts anything. `app.py:2006` |
| `GET` | `/chat/conversations` | List conversations, `limit` default 50. `app.py:2019` |
| `GET` | `/chat/conversations/{id}` | One conversation with its messages and the last two jobs. `app.py:2030` |

When the role is `coordinator` and the sandbox provider is `cloudflare`, the same paths forward
the site role's routes into the tenant's container unchanged (`app.py:856`): `GET/HEAD /preview`,
`GET /working-copy`, `POST /prepare`, `POST /review-stage`, `POST /render`,
`GET/HEAD /preview/{identity}/{route}`, `GET/HEAD /review-root/{identity}/{route}`, `GET/HEAD
/live` and `/live/{route}`, `POST /d1/refresh`, `GET /revision/{identity}/files`, and `GET`/`POST
/revision/{identity}/review-content`. `POST /review-stage` answers `202` immediately and wakes a
sleeping sandbox under the wake lock; proxy paths that are neither `/live` nor `/preview` are
refused locally rather than treated as a live fallback. A local host mounts the real site half
instead, so forwarding and the local implementation never coexist.

### Site (checkout, revisions, preview)

| Method | Path | Behaviour |
| --- | --- | --- |
| `GET` | `/working-copy` | The checkout's diff, an approximating patch, and the current revision identity. `app.py:1119` |
| `GET` | `/preview` | Preview state: what is prepared and what is being served. `app.py:1145` |
| `POST` | `/prepare` | Build a revision from the working copy and serve it. `app.py:1155` |
| `POST` | `/review-stage` | Trigger the staged commit's snapshot, production build and preview runtime once in the background; returns `202` with `{accepted, identity, state, started}` and accepts `retry` (default `true`). `app.py:1316` |
| `GET` | `/preview/{identity}/{route}` | One route of a prepared revision, from the revision's own server, with the dev chrome removed and the preview marker injected. Live content is read through the gateway content route, never a frozen snapshot. `app.py:1431` |
| `GET/HEAD` | `/review-root/{identity}/{route}` | The held review's production build served natively and read-only. `Accept: application/json` on a building/failed page returns the state object (`state`, `title`, `message`, `refresh`) for same-URL polling instead of a document; a missing build triggers the background build once. `app.py:1546` |
| `GET` | `/revision/{identity}/files` | The reviewed tree; a release stages exactly the files this returns. `app.py:1223` |
| `GET` `POST` | `/revision/{identity}/review-content` | Read or write the held-review content record beside the revision's snapshot (approval/restore machinery; previews never read or restore it). `app.py:1281`, `:1313` |
| `POST` | `/d1/refresh` | Re-import the worker-hosted site's D1 snapshot into the container's preview; `409` when the site is not worker-hosted. `app.py:1408` |
| `POST` | `/render` | Render a route to HTML for the chat's frame. `app.py:1552` |
| `POST` | `/turn` | Run one chat turn against the checkout and return the reply. `app.py:1716` |
| `GET/HEAD` | `/live` and `/live/{route}` | The tenant's running dev server as the owner sees it. `app.py:1336`, `:1340`; `POST /live` warms it without waiting (`:1837`) |
| `POST` | `/look` | Take the screenshots the chat shows. `app.py:1862` |

Two bounds apply on every preview route: a `_bookkeeping` path (a revision's own review file,
`node_modules`, the service's internal trees) answers `404` rather than being forwarded
(`platform_workspace/app.py:912`), and `%2F` in a route is preserved through the container hop
(`_raw_route`).

## What the coordinator does not do

It has no checkout and no browser of its own. A preview, a revision file or a `look` is always the
container's answer, reached through the tenant Worker; the dashboard learns no second address.
The reverse is also true: the site role has no store, so a container keeps no chat history.
