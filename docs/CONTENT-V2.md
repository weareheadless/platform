# Content contract v2 and the pipeline import contract

Two audiences read this page: a **front** (the owner's public site), which reads content
through the engine's contract, and an **external pipeline** (a crawler, a sync, an import),
which writes content into a site through the site's REST API. Both are versioned the same
way: a new need is a new version beside the old one, and the old version never changes
meaning (`docs/STATUS.md`, "Three frozen contracts").

## 1. Bilingual sites

The engine's Astro config declares i18n (`site/astro.config.mjs`):

```js
i18n: { defaultLocale: "en", locales: ["en", "es"], routing: { prefixDefaultLocale: false }, fallback: { es: "en" } }
```

- English is the default and stays **unprefixed**: every existing URL, slug and entry id is
  unchanged. Spanish lives under `/es`.
- EmDash stores content one row per locale (`locale` + `translation_group` columns,
  `UNIQUE(slug, locale)`); a translation is a new row created with `translationOf`, joining
  the source row's group.
- A field is translatable unless its seed declares `translatable: false`. On the structured
  collections every non-text fact (prices, coordinates, statuses, media, timestamps) is
  non-translatable, so a Spanish row inherits those values from the English source and only
  the prose is translated.

## 2. Reading: content contract v2

`site/src/pages/wh-content-v2.ts`, called **in process only** by the composed Worker
(`compose/main.mjs` refuses `/wh-content-*` from outside). Published content only, plain JSON.

A front imports it as `emdash/content-v2` (`front/src/kit/content-v2.ts`, aliased in
`front/astro.config.mjs`). The kit's plain `emdash` export still reads v1, so a page that
does not opt in is untouched.

```ts
import { entries, entry, count, site } from "emdash/content-v2";

// A page of live listings in one town, in Spanish, cheapest first.
const { entries: pages, nextCursor } = await entries("listings", {
  locale: "es",
  where: { town_slug: "playa-del-carmen" },   // indexed fields only
  orderBy: { price_from: "asc" },
  limit: 24,
});

// One entry with its fallback and every published translation (hreflang).
const { entry: listing, fallbackLocale, translations } = await entry("listings", "villa-mar-2b");
// translations: [{ locale: "en", slug: "villa-mar-2b" }, { locale: "es", slug: "villa-mar-2b" }]

// How many match, counted in the database.
const total = await count("listings", { locale: "es", where: { town_slug: "playa-del-carmen" } });
```

Rules the engine enforces (an unknown collection, field or direction is a `400`):

| Function | Args | Answers |
| --- | --- | --- |
| `site` | `{ menus?: string[] \| "all", locale? }` | `{ settings, menus, locale }` |
| `entry` | `{ collection, slug, locale? }` | `{ entry, fallbackLocale, translations: [{locale, slug}] }` |
| `entries` | `{ collection, locale?, where?, orderBy?, limit?, cursor? }` | `{ entries, nextCursor, locale }` |
| `count` | `{ collection, locale?, where? }` | `{ count, locale }` |

- `where` is one condition per field: equality (`{town_slug: "x"}`), IN
  (`{delivery_status: ["ready","presale"]}`), or a range (`{price_from: {lte: 500000}}`).
- `orderBy` is `{"<field>": "asc"|"desc"}`; only system columns and `indexed: true` fields.
- `limit` is 1..100; omit it for the engine's default page. `cursor` is the opaque
  `nextCursor` from the previous answer of the same query; `null` means the last page.
- `count` is a database `COUNT` over the same filters (the content repository's `count`, as
  the REST list route uses), not a page read.
- EmDash does not apply drafts to a public contract read: a caller sees published rows only.

## 3. Writing: the import contract

An external pipeline writes through the site's REST API with a **narrow token**: content and
media read/write only, one site. Mint one with

```bash
PLATFORM_SIGNING_KEY_FILE=… CLOUDFLARE_API_TOKEN=… \
  node packages/sites/scripts/mint-pipeline-token.mjs <siteId> /secure/path/token [--name "crawlseo sync"]
```

`mintPipelineToken` in `packages/sites/src/provision.ts` is the function behind it
(`PIPELINE_SCOPES` is the scope list). The token is stored only in the file you name, mode
`0600`, and cannot be read back. Send it as `Authorization: Bearer <token>`; a Bearer request
needs no CSRF header (`site/node_modules/emdash/src/astro/middleware/auth.ts`).

### Create or update one entry

```
GET  /_emdash/api/content/{collection}/{slug}?locale=es
POST /_emdash/api/content/{collection}          # create
PUT  /_emdash/api/content/{collection}/{slug}   # update
POST /_emdash/api/content/{collection}/{id}/publish?locale=es
```

The body is `{ data: {...}, slug?, locale?, translationOf? }`. A create that would collide
on `(slug, locale)` answers `409 SLUG_CONFLICT`; there is no upsert, so a sync reads first:

1. `GET …/{collection}/{slug}?locale=en` → `404` means create, `200` means update.
2. Keep an external idempotency key on the entry itself: `listings.source_id` and
   `signals.source_id` are declared `unique`; the pipeline writes its own stable id there so a
   re-run resolves the same row even if the slug changed. (`slug + source_id` is the
   identity.) EmDash records a field's `unique` flag but creates no unique index for a custom
   field and enforces nothing on write, so the read-first step is what makes a sync
   idempotent; check `source_id` in your own query, do not rely on a `409` for a duplicate
   key.
3. Create in English (default locale), then the Spanish translation with
   `{ locale: "es", translationOf: "<the English row's id>", data: { …only the translatable fields } }`.
   Non-translatable fields are inherited from the source — do not resend them.
4. `publish` after writing, or the row stays a draft and no contract read sees it.

```bash
curl -sS -X POST "https://<siteId>.weareheadless.site/_emdash/api/content/listings" \
  -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"slug":"villa-mar-2b","data":{"title":"Villa Mar 2B","source_id":"crawlseo:123","town":"Playa del Carmen","town_slug":"playa-del-carmen","price_from":420000,"currency":"USD","delivery_status":"ready","updated_from_source_at":"2026-12-06T12:00:00Z"}}'
```

Field types worth knowing (all in `site/seed/base.json`):

- `json` holds structured facts: `amenities`, `pois`, `price_history`, `deltas`,
  `property_types`, `facts`, `bounds`, `criteria`, `data`. Send the object, not a string.
- `select` accepts exactly the options listed for that field (for example `currency` is one
  of `USD MXN CAD EUR`; `delivery_status` one of `ready under_construction presale unknown`).
- `datetime` is ISO 8601 with `Z` or an explicit offset.
- `image` is a media object (below); a bare `http(s)` URL is accepted and stored as an
  `external` provider without copying the file.

### Media

```
POST /_emdash/api/media           # multipart: file, deduplicate=true, alt, caption
```

Content-hash dedupe is on by default (`deduplicate=true`): re-uploading the same bytes
returns the existing item with `deduplicated: true` instead of a second copy. 50 MB default
ceiling. The response's `item` is what an `image` field takes (`{ id, src, alt, … }`).

### What the token cannot do

No `schema:*`, `menus:manage`, `settings:*` or `mcp:tools`. `content:write` implicitly covers
menus and taxonomies at the site's middleware, but this token never needs either; adding
content never changes a site's design, menus or settings.
