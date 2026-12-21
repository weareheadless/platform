# Engine API

The engine is EmDash plus the platform's own endpoints, built as `engine/entry.mjs` and composed
with the front into one site Worker (`compose/main.mjs:1`). Every `site/src/pages/**` route is
listed below; the table is generated from the files themselves.

<!-- docs:routes engine -->
| Method | Path | Handler |
| --- | --- | --- |
| `GET,POST` | `/api/forms/:slug` | [`site/src/pages/api/forms/[slug].ts:37`](../../../site/src/pages/api/forms/[slug].ts#L37) |
| `GET,POST` | `/booking/:id` | [`site/src/pages/booking/[id].ts:140`](../../../site/src/pages/booking/[id].ts#L140) |
| `GET` | `/robots.txt` | [`site/src/pages/robots.txt.ts:16`](../../../site/src/pages/robots.txt.ts#L16) |
| `GET` | `/sitemap-:collection.xml` | [`site/src/pages/sitemap-[collection].xml.ts:39`](../../../site/src/pages/sitemap-[collection].xml.ts#L39) |
| `GET` | `/sitemap-front.xml` | [`site/src/pages/sitemap-front.xml.ts:16`](../../../site/src/pages/sitemap-front.xml.ts#L16) |
| `GET` | `/sitemap.xml` | [`site/src/pages/sitemap.xml.ts:33`](../../../site/src/pages/sitemap.xml.ts#L33) |
| `POST` | `/wh-content-v1` | [`site/src/pages/wh-content-v1.ts:32`](../../../site/src/pages/wh-content-v1.ts#L32) |
| `POST` | `/wh-content-v2` | [`site/src/pages/wh-content-v2.ts:29`](../../../site/src/pages/wh-content-v2.ts#L29) |
| `POST` | `/wh-events-v1` | [`site/src/pages/wh-events-v1.ts:172`](../../../site/src/pages/wh-events-v1.ts#L172) |
| `POST` | `/wh-schema-sync` | [`site/src/pages/wh-schema-sync.ts:20`](../../../site/src/pages/wh-schema-sync.ts#L20) |
| `GET` | `/wh-sso` | [`site/src/pages/wh-sso.ts:22`](../../../site/src/pages/wh-sso.ts#L22) |
<!-- /docs:routes -->

## What is reachable from outside

The composed Worker (`compose/main.mjs:19`) sends only these prefixes to the engine:

`/_emdash`, `/_astro/`, `/_image`, `/_server-islands`, `/wh-`, `/sitemap`, `/robots.txt`,
`/.well-known/`, `/api/forms/`, `/booking/`.

Anything else is answered by the front. The content contract is the deliberate exception:
`/wh-content-*` is refused at the Worker before the engine sees it (`compose/main.mjs:78`), and
the engine's own version handlers say so (`site/src/pages/wh-content-v1.ts:9`). The front calls
the contract in process, not over HTTP.

| Path | Reached by | What it does |
| --- | --- | --- |
| `POST /api/forms/:slug` | Site form page, same origin | Validates against the site's published `contact_forms` entry, stores the message in `submissions`, tells the hub. `GET` answers 405. `site/src/pages/api/forms/[slug].ts:37` |
| `GET,POST /booking/:id` | Legacy booking links | Generic booking-request form; stores in `submissions` as form `booking`. `site/src/pages/booking/[id].ts:140` |
| `POST /wh-content-v1` | Front, in process only | Frozen content contract 1: published entries, menus, settings. `site/src/pages/wh-content-v1.ts:32` |
| `POST /wh-content-v2` | Front, in process only | Content contract 2: locale, `where`, `orderBy`, cursor pagination, translations. Shapes in `docs/CONTENT-V2.md`; handler `site/src/pages/wh-content-v2.ts:29` |
| `POST /wh-events-v1` | Public pages | Form submission event; validates, stores in `submissions`, then notifies the hub (`/api/hub/events`). `site/src/pages/wh-events-v1.ts:172` |
| `POST /wh-schema-sync` | Platform, after an engine upload | Additively brings the site's schema to this template release; platform administrator token only. `site/src/pages/wh-schema-sync.ts:20` |
| `GET /wh-sso` | `app.weareheadless.com` | Exchanges a one-minute `use: "sso"` platform token for the site's own admin session cookie; single use. `site/src/pages/wh-sso.ts:22` |
| `GET /robots.txt` | Public | EmDash's answer with the request's own origin rewritten onto `Sitemap:`. `site/src/pages/robots.txt.ts:16` |
| `GET /sitemap.xml` | Public | Sitemap index; adds `/sitemap-front.xml` and per-collection sitemaps when the front declares them. `site/src/pages/sitemap.xml.ts:33` |
| `GET /sitemap-front.xml` | Public | The front's own pages, read from `/_front/front-routes.json`; 404 when the site has none. `site/src/pages/sitemap-front.xml.ts:16` |
| `GET /sitemap-:collection.xml` | Public | Per-collection sitemap; home rewritten to `/`, locale alternates when configured. `site/src/pages/sitemap-[collection].xml.ts:39` |

## The Worker in front of EmDash

The site Worker (`site/src/worker.ts:1`) adds two behaviours before EmDash's own handler:

- Every write under `/_emdash/api/setup` needs a platform administrator token
  (`verifyPlatformToken`, role 50, `site/src/auth/weareheadless.ts`); reading setup status stays
  open so the platform's first request works.
- EmDash's maintenance tick runs from a per-site Durable Object alarm once a minute
  (`SiteClock`, `site/src/worker.ts:60`), because a Worker in a Workers for Platforms namespace
  has no Cron Trigger of its own.

The composed Worker (`compose/main.mjs`) adds one gate ahead of the front: a request for a
collection detail route the front declares in `/_front/front-routes.json` whose published row is
a withdrawn tombstone (`withdrawn = 1`) answers HTTP 410 with a small localized page ("No longer
listed" / "Ya no está publicado") and a link to the row's town/place page, with no redirect
(`compose/withdrawn-gate.mjs`). Every other request falls through to the front unchanged, so
sites without a collection declaration (and all sites before the additive `withdrawn` column)
keep byte-identical public pages. The content-v2 reads and sitemap helpers exclude withdrawn rows
from lists, translations and sitemaps; `entry` still resolves a tombstone for the 410.

## Sitemaps and the front manifest

`/sitemap-front.xml` and the extra collection entries read `/_front/front-routes.json`, written by
the front build from the front repository's own `front-routes.json`. The engine never keeps a
list of front pages. When that manifest is absent the index and `/sitemap-front.xml` behave as
they did before the front existed: the front sitemap answers 404 and the index is EmDash's own.

A front collection declaration may include `require`: field slugs that must be non-null for a
row's URL to exist (for example `"listings": { "en": "/listings/{slug}", "require": ["cover"] }`).
The collection sitemap (`site/src/lib/sitemap-i18n.ts`) filters rows with `IS NOT NULL` for every
required column (per locale row, so alternates only include qualifying siblings), and the sitemap
index (`collectionSitemapEntries`) counts only qualifying rows, omitting an all-filtered
collection. Content-v2 reads are never filtered by it: held rows remain data for other consumers.
The front must apply the same rule to its own collection routes; the build validator in
`front/scripts/front-routes-manifest.mjs` checks each required slug against the front kit's
`src/kit/collection-fields.json`, generated from `site/seed/base.json` by
`site/scripts/build-collection-fields.mjs` (guarded by `site/tests/collection-fields.test.cjs`).
Sites without `require` keep byte-identical sitemaps.
