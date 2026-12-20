# Editorial

Editorial is the content service at `https://editorial.helloada.app`, source
`/srv/headless-platform/apps/editorial`. It turns a brief into a post, holds the approval state,
and publishes to the tenant's destination. The sandbox reaches three of its routes through the
gateway (`editorial.internal`); the platform reaches the rest directly. Its HTTP surface is
`src/editorial/api.py`.

## Routes

| Method | Path | Scope | Behaviour | Handler |
| --- | --- | --- | --- | --- |
| `GET` | `/healthz` | none | `{ok, service}` | `src/editorial/api.py:196` |
| `GET` | `/v1/capabilities` | `read` | What this caller's tenants may do | `src/editorial/api.py:200` |
| `POST` | `/v1/posts` | `write` | Create a post from a brief; `202` with `post_id` and `job_id` (idempotent replay is `200`) | `src/editorial/api.py:207` |
| `GET` | `/v1/posts` | `read` | List posts, filtered by `tenant`, `state`, `limit` (max 200) | `src/editorial/api.py:247` |
| `GET` | `/v1/posts/:post_id` | `read` | One post with its events and job | `src/editorial/api.py:234` |
| `POST` | `/v1/posts/:post_id/approve` | `approve` | Record approval and continue | `src/editorial/api.py:263` |
| `POST` | `/v1/posts/:post_id/publish` | `publish` | Publish; a destination refusal is `502`, not a `200` | `src/editorial/api.py:286` |
| `POST` | `/v1/posts/:post_id/cancel` | `write` | Cancel with a reason | `src/editorial/api.py:303` |
| `POST` | `/v1/posts/:post_id/retry` | `write` | Retry with a reason | `src/editorial/api.py:316` |
| `DELETE` | `/v1/tenants/:tenant` | `admin:tenants` | Deprovision a tenant; `dryRun`/`apply` decide whether it runs | `src/editorial/api.py:330` |
| `POST` | `/v1/generations` | `write` | Start a generation request; `202` | `src/editorial/api.py:352` |
| `GET` | `/v1/generations/:request_id` | `read` | Poll a generation | `src/editorial/api.py:365` |
| `POST` | `/v1/generations/:request_id/cancel` | `write` | Cancel a generation | `src/editorial/api.py:374` |
| `POST` | `/v1/social/copy` | `write` | Social copy for a post | `src/editorial/api.py:387` |
| `GET` | `/v1/candidates` | `read` | Candidate list | `src/editorial/api.py:423` |
| `GET` | `/v1/posts/:post_id/artifact/:locale` | `read` | The stored artifact for one locale | `src/editorial/api.py:435` |

## Operator console

`build_console()` mounts a second router under `/console` (`src/editorial/console.py:212`):
`GET ""` (overview, `:214`), `GET /posts` (`:284`), `GET /post/{post_id}` (`:345`),
`GET /queue` (`:588`), `GET /prompts` (`:630`) and `POST /prompts/{name}` (`:700`). The console is
a read view on a host that is not reachable from the internet; it has no login (`viewer`,
`console.py:123`). The API keeps its bearer tokens — writing or publishing still authenticates.

## Authentication

Every API route except `/healthz` depends on `_require(scope)` (`api.py:126`), which resolves the
bearer through the `EDITORIAL_TOKENS` registry (`config.py:97`). An entry names its tenant, its
scopes, the tenants it may see, an optional actor, and whether it also needs a dashboard tenant
assertion. A token with the wrong scope is `403`; an unknown or missing token is `401`. There is
no per-tenant token in the code path: the tenant is a property of the caller, and a body or path
that names another tenant is checked against it.

## Generation, not a held request

A generation is created, then polled (`POST /v1/generations`, `GET /v1/generations/{id}`). The
service does not keep an HTTP request open while a model runs. The platform's content-job stages
drive this: see [../lifecycles.md](../lifecycles.md).
