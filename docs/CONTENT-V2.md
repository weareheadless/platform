# Content contract v2

The engine → front content contract, version 2. `content-v1` (`site/src/pages/wh-content-v1.ts`)
is frozen and keeps its exact meaning; v2 sits beside it (`site/src/pages/wh-content-v2.ts`) and
adds locale-aware reads, indexed-field filters, ordering, cursor/offset pagination and published
translations. This file is the contract to build a front against.

- Engine: `site/src/pages/wh-content-v2.ts`, logic in `site/src/lib/content-v2.ts` and
  `site/src/lib/site-locales.ts`.
- Front kit: `front/src/kit/engine.ts`, `front/src/kit/emdash.ts`.
- Sitemap hreflang: `site/src/pages/sitemap-[collection].xml.ts`, `site/src/lib/sitemap-i18n.ts`.
- Tests: `site/tests/schema-sync.test.cjs`, `site/tests/content-v2.test.cjs`,
  `site/tests/real-estate-content.test.cjs`, `site/tests/withdrawn-gate.test.cjs`.

## Transport

The composed Worker mounts the engine and front in one Worker (`compose/main.mjs`). The front's
only door to content is an in-process request to the engine:

```
POST https://engine.internal/wh-content-v2
content-type: application/json

{ "fn": "entries", "args": { ... } }
```

`/wh-content-*` is refused from outside the Worker. Responses are JSON, `cache-control:
no-store`, no HTML. A successful call is `200` with the shape below. A validation or contract
error is `400` with `{ "error": "<message>" }`; an unexpected engine failure is `500` with
`{ "error": "<message>" }`.

Every read is **published-only** and excludes trashed (`deleted_at` set) rows. Drafts and
scheduled rows are never returned by `entries`, `entry` or `translations`.

Withdrawn listing tombstones (`withdrawn = true`, step 11) are excluded from `entries` and
`translations` (and from every sitemap); `entry` still resolves a withdrawn row so the site can
answer its 410. The composed Worker's generic withdrawn gate (`compose/withdrawn-gate.mjs`) answers
HTTP 410 for a declared collection detail route whose published row is withdrawn, with a localized
page ("No longer listed" / "Ya no está publicado") linking to its town/place page and no redirect.
`sold_out` and `delivered` availability rows stay normal 200 entries.

**Policy split, every site and tenant:** the platform/engine owns withdrawal and its public
consequences — excluding withdrawn rows from content-v2 lists/sitemaps and serving the 410 —
and it never hides a listing for missing photos or other presentation rules. The front owns
display holds: hiding a listing without an eligible cover, deriving "awaiting photos" from the
absence of a cover, and showing the honest no-photo state when it displays the listing.

## Opting a front into content-v2

A front declares the contract in its own `front/package.json`:

```json
{ "contentContract": "content-v2" }
```

`front/astro.config.mjs` compiles that declaration in as `__WH_CONTENT_CONTRACT__` and writes it
to `dist/content-contract.txt`. `front/src/kit/engine.ts` builds the endpoint from it
(`/wh-content-v1` or `/wh-content-v2`); `packages/sites` stores only builds whose declaration is
a supported contract (`content-v1`, `content-v2`). An engine release lists the contracts it
serves (`packages/sites/scripts/release.mjs`: currently `["content-v1", "content-v2"]`);
`openRelease` pairs a front only with an engine that serves its declared contract. Changing a
front's contract requires rebuilding the front, never a request flag.

`front/src/kit/emdash.ts` keeps the existing templates working on either contract:

```ts
import {
  getEmDashEntry,
  getEmDashCollection,
  getTranslations,
  getSiteSettings,
  getSiteSettingsWithCacheHint,
  getMenuWithCacheHint,
  decodeSlug,
} from "emdash";

// v2-aware, v1 unchanged when the option is omitted
const { entry } = await getEmDashEntry("products", slug, { locale: "es" });
const page = await getEmDashCollection("products", {
  locale: "es",
  where: { availability: "ready", price_minor: { gte: 10000, lte: 50000 } },
  orderBy: { price_minor: "asc" },
  limit: 24,
  cursor,
});
// page: { entries, nextCursor, hasMore, locale, error: undefined, cacheHint }
const { translationGroup, translations } = await getTranslations("products", entry.rowId);
```

Kit entry shape on v2 (`ContentEntry`): `id` is the slug (as templates expect), `slug` is the
slug, `rowId` is the row id, `locale` and `translationGroup` are present, and `data` is the
entry's field data with `id` (row id), `locale` and `translationGroup` merged in. The engine's
own response envelope is narrower: `{ id: <row id>, slug, locale, translationGroup, data }`.
Using a v2-only option (`locale`, `where`, `cursor`, `offset`) on a `content-v1` build, or calling
`getTranslations` on it, throws a message saying the front must declare `content-v2` and rebuild.

Local `astro dev` against a review snapshot uses the same contract (`front/src/kit/dev-content.ts`):
the snapshot's `settings.locales` / `settings.default_locale` set the site's locales; entries may
carry `slug`, `locale`, `translation_group`/`translationGroup` and `status` at the top level (or
in `data`), and entries without them use the default locale, their own id as the translation
group and published status. A content-v2 front's `entries` (`locale`, `where`, `orderBy`, `cursor`,
`offset`), `entry`, `translations` and `site` calls are answered from that snapshot with the
shapes above, published-only. The platform content-route transport (`WH_PLATFORM_CONTENT_URL`)
carries the front's declared contract: the workspace's generated engine sends
`{siteId, repository, contract, fn, args}` to `POST /api/internal/site-content`, and the dashboard
answers `content-v1` or `content-v2` from the site's live published EmDash content. A
`content-v2` front therefore gets v2 semantics on a review or dev preview exactly as it does on
live, with no frozen snapshot.

## Site locales: `site_settings`

A site's languages are its own data, not shared build configuration. They live on the shared
`site_settings` collection (`ec_site_settings`), entry slug `settings`:

| field | type | meaning |
| --- | --- | --- |
| `locales` | JSON list of locale codes | configured locales, e.g. `["en", "es"]` |
| `default_locale` | string | the locale an omitted request locale resolves to, e.g. `"en"` |

Both fields are generic additions to `site/seed/base.json` (non-translatable). They are additive
and optional: a site without a published `settings` entry, or without the columns (before schema
sync), answers `{ locales: ["en"], defaultLocale: "en" }`.

Parsing (`site/src/lib/site-locales.ts`):

- Only the **published**, non-deleted `ec_site_settings` row with `slug = 'settings'` is read
  (latest `updated_at` wins if several). Draft settings are ignored.
- A JSON column may arrive parsed (Postgres) or as text (D1); strings are lowercased and trimmed
  and must match `/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i` (`en`, `es`, `pt-br`). Duplicates are
  dropped, order is kept.
- Empty/missing `locales` falls back to `[default_locale]` when one is set, else `["en"]`.
- A missing `default_locale` becomes `"en"` if listed, else the first locale. A `default_locale`
  that is not listed is prepended to `locales`, so the default is always one of the locales.
- There is no hard-coded default locale in the shared `site/astro.config.mjs`; resolution is per
  site and per request from that site's published `site_settings`.

An omitted `locale` on `entries`/`entry` resolves to the site's `defaultLocale`. An explicit valid
locale is used as given (it need not be among the site's configured locales; a query for an
unconfigured locale simply finds no rows in it). A page or entry never mixes locales.

## Calls

### `site`

Request args: `{ menus?: string[] | "all", locale?: string }` (same as v1; `siteOnce` sends
`{ menus: "all" }` once per request).

Response:

```json
{
  "settings": { "...": "site settings" },
  "menus": { "<name>": { "name": "...", "items": [] } },
  "locales": ["en", "es"],
  "defaultLocale": "en"
}
```

`settings` and `menus` are EmDash's published settings and menus (`locale` selects a localized
menu where EmDash supports it). `locales` and `defaultLocale` are the parsed site locale
configuration.

### `entries`

Request args:

```ts
{
  collection: string;            // collection slug, e.g. "products"
  locale?: string;               // omitted = site defaultLocale
  where?: Record<string, Condition>; // indexed fields only
  orderBy?: Record<string, "asc" | "desc">; // exactly one field
  limit?: number;                // integer 1..100; default 50
  cursor?: string;               // opaque nextCursor from the previous page
  offset?: number;               // integer >= 0; cannot be combined with cursor
  fields?: string[];             // optional non-empty list of up to 200 unique declared custom field slugs
}
```

Response:

```ts
{
  entries: Array<{
    id: string;              // row id (ULID); translation variants have different ids
    slug: string;            // slug in this locale (same slug across locales is allowed)
    locale: string;
    translationGroup: string; // group id shared by all locale variants (row id when ungrouped)
    data: Record<string, unknown>; // custom field values in this row
  }>;
  nextCursor: string | null; // present only when hasMore
  hasMore: boolean;
  locale: string;            // resolved locale actually queried
}
```

`where` conditions, for one indexed field (see "Indexed fields" below):

| condition | meaning |
| --- | --- |
| `"ready"` / `42` / `true` | equality |
| `null` | field is NULL |
| `["presale", "sold"]` | IN (non-empty array of scalar strings/numbers/booleans) |
| `{ gte: "2026-01-01", lt: "2027-01-01" }` | range: `gt`, `gte`, `lt`, `lte` (string or number bounds); at least one bound |

`orderBy` takes exactly one field and a direction. Allowed fields are the system order fields
(`published_at`/`publishedAt`, `created_at`/`createdAt`, `updated_at`/`updatedAt`, `slug`,
`locale`) and the collection's indexed custom fields. A custom field that is not indexed (or
unknown) is `400`; an unindexed/unknown `where` field is `400`. Rows are ordered by the field and
then row id (`ASC`/`DESC` matching the direction) so the order is total and stable.

With no `orderBy`, the engine's default applies: `createdAt` descending, then `id` descending.

Pagination:

- `cursor` is the exact `nextCursor` string from a previous answer. Re-sending the same
  `(collection, locale, where, orderBy, limit, cursor)` later returns the same page: rows ordered
  by `(orderField, id)`, never by offset, so inserts/edits do not skip or repeat rows.
- `nextCursor` is `null` and `hasMore` is `false` on the last page. A malformed cursor is `400`.
- `offset` gives numbered pages (`limit` rows after `offset` rows) and cannot be combined with
  `cursor`; ignore `nextCursor` when using offset paging.
- `limit` above 100 (or `< 1`, or non-integer) is `400`.
- `fields` projects the response to the listed custom fields (plus fields needed for filtering or ordering) and applies the projection in SQL; it must contain unique declared slugs.

### `entry`

Request args: `{ collection: string, slug: string, locale?: string }` (omitted `locale` =
site `defaultLocale`).

Response: `{ entry: V2Entry | null, locale: string }`.

`entry` looks up the slug **in the resolved locale only**; it never falls back to another locale.
A draft, missing, trashed or other-locale row answers `{ entry: null, locale }`. The entry has the
same envelope as an `entries` item (`id`, `slug`, `locale`, `translationGroup`, `data`).

### `translations`

Request args: `{ collection: string, id: string }` where `id` is a published row id (for example
`entry.id` from `entry`/`entries`) or a slug (looked up in the site's locales).

Response:

```ts
{
  translationGroup: string | null; // null when no published source entry was found
  translations: Array<{ id: string; locale: string; slug: string | null }>;
}
```

Published locale variants of the same translation group, sorted by locale then row id. Draft,
trashed and missing rows are excluded; a draft row id is not a source (answers `{ translationGroup:
null, translations: [] }`). The entry itself is included when published. A published row with no
siblings answers a one-item list (its `translation_group` defaults to its own id). The same
translation group can legitimately include a locale the site did not configure (published content
exists); callers filter by `site.locales` if they need configured locales only.

## Indexed fields

Filtering and custom-field ordering require a field marked `indexed: true` in the collection
schema (the engine creates a physical index as part of schema sync/creation). The template marks
these scalar fields indexed in `site/seed/base.json`:

- `products`: `availability`, `currency`, `location_city`, `location_region`, `price_minor`
- `collection_criteria`: `city`, `region`, `availability`, `price_min_minor`, `price_max_minor`
- `listings`: `source_id`, `source`, `town`, `town_slug`, `neighbourhood_slug`, `price_from`,
  `currency`, `price_sheet_date`, `price_sheet_date_min`, `price_sheet_date_max`,
  `size_m2_min`, `lot_area_m2_min`, `bedrooms_min`, `delivery_status`, `developer`, `freshness`,
  `updated_from_source_at`, `location_precision`, `availability`, `withdrawn`, `last_activity_at`
- `places`: `town_slug`
- `signals`: `source_id`, `category`, `town_slug`, `listing_source_id`, `at`
- `datasets`: `as_of`

## Generic real-estate collections and step-11 listing ingestion

`site/seed/base.json` carries four generic real-estate collections next to `products`: the same
definition on every site, hidden from the content manager and non-routable, empty where unused:

- `listings` — a structured property, unit or offer. Text and per-locale values (`title`,
  `summary`, `brief`, `memo`, `verdict`, `rating`, `gallery`, `cover`, `financing_plan`,
  `unit_types`) are translatable — `cover` is translatable because its image value carries the
  locale's `alt`/`caption`; identity, coordinates, numbers, dates, price and fact payloads
  (`source_id`, `town`, `town_slug`, `neighbourhood`, `place_id`, `lat`, `lng`, `price_*`,
  `currency`, `size_m2_*`, `lot_area_m2_*`, `bedrooms_*`, `bathrooms`, `property_types`,
  `delivery_*`, `freshness*`, `price_per_sqm`, `price_history`, `construction`, `amenities`,
  `pois`, `updated_from_source_at`) are shared across locales. `source_id` is indexed and `slug`
  is the external id in each locale.

  Field shapes added for facts a source may state (all optional; an unknown value is `null`,
  never `0` and never an empty string):

  | field | type | meaning / example |
  | --- | --- | --- |
  | `bathrooms` | number, shared | bathrooms of the described unit, halves allowed: `2.5` |
  | `lot_area_m2_min`, `lot_area_m2_max` | number, shared (`min` indexed, like `size_m2_*`) | the private lot / land / plot (terreno) area in m², kept apart from the built area `size_m2_*`; one property states the same value in both: `357.48`, `357.48` |
  | `financing_plan` | text, translatable | the source's payment/financing terms as written, free text (the catalogue's values are not consistently structured): `"30% down, 20% on delivery, 50% over 12 months interest-free"` |
  | `unit_types` | string, translatable | the source's own label for the unit configurations, as one string: `"Studio, 1, 2 & 3 Bedrooms"` |

  `financing_plan` and `unit_types` are source text: a locale with no written text keeps the
  field null and the front falls back; nothing is machine-translated.

  Fields and extensions added for step-11 listing ingestion (all optional; unknown is `null`):

  | field | type | meaning |
  | --- | --- | --- |
  | `source` | string, shared, indexed | source key; identity is `(source, source_id)` with `slug` = external id per locale |
  | `place_id` | string, shared | optional source place identifier (`facts.placeId`); null when none; written verbatim, not a required foreign key to `places`; a non-null value matching no published `places` row still accepts with warning `unknown_place_id` (counted in `coverage.unknownPlaceId` on the ingest batch) |
  | `neighbourhood_slug` | string, shared, indexed | normalised neighbourhood within `town_slug` |
  | `location_precision` | select, shared, indexed: `place \| exact \| none` | precision of any supplied coordinates |
  | `availability` | select, shared, indexed: `available \| sold_out \| delivered` | listing-level evidenced availability; `reserved`/`sold` exist only in `unit_inventory`; never `withdrawn` |
  | `withdrawn` | boolean, shared, indexed, default `false` | withdrawal tombstone; true answers 410; excluded from `entries`, `translations` and sitemaps; the tombstone write merges and keeps every other stored field (notably `town_slug` for the 410 link) |
  | `withdrawn_at` | datetime, shared | when the withdrawal was accepted |
  | `replacement_source_id` | string, shared | optional verified replacement external id (a link, never a redirect) |
  | `price_sheet_date_min`, `price_sheet_date_max` | string with validation pattern `^[0-9]{4}-[0-9]{2}-[0-9]{2}$` (`YYYY-MM-DD`), shared, indexed | listing-level observed price date bounds, kept alongside per-unit dates |
  | `price_date_basis` | string, shared | `printed \| drive_modified \| first_seen` for the listing-level bound(s) |
  | `unit_inventory` | json, shared | per-unit/type inventory incl. per-unit date, basis and `available \| reserved \| sold` availability |
  | `notices` | json, translatable | source-stated notices per locale |
  | `construction_updates` | json, shared | ordered construction update references with `captured_at`, `captured_at_basis`, category `construction`, per-locale `caption: { en, es }` and `alt: { en, es }`, media identity and structured `usage_provenance`; outside gallery/cover |
  | `last_activity_at` | string with validation pattern `^[0-9]{4}-[0-9]{2}-[0-9]{2}$` (`YYYY-MM-DD`), shared, indexed | max of `price_sheet_date_max` and the date part of the newest construction update `captured_at` whose `captured_at_basis` is `camera` or `source_modified`; `updated_from_source_at` and `first_seen` do not count |
  | `cover_meta` | json, shared | cover provenance/classification metadata: `alt: { en, es }`, `caption: { en, es }`, `captured_at_basis` and structured `usage_provenance`; each locale row's `cover` image `alt`/`caption` are that locale's values (null when the source sent none, never EN/filename fallback) |

  `price_sheet_date` is **deprecated** and kept equal to `price_sheet_date_max` for existing
  readers; it is a plain string with **no** pattern so legacy ISO timestamp values on existing
  sites stay valid. New consumers read `price_sheet_date_min` / `price_sheet_date_max`. EmDash
  has no native date type, so the three date fields are strings with the `YYYY-MM-DD` pattern
  above and schema-sync applies that type/pattern in place to existing sites. `delivery_status`
  adds `delivered` beside `ready`, `under_construction`, `presale`, `unknown` (still 200).
  `gallery` subfields add `alt`, `source_page`, `captured_at`, `captured_at_basis`
  (`camera | source_modified | first_seen`), `content_hash`, `width`, `height`, `category`
  (`showroom | render | interior | exterior | amenity`), `is_real_estate`, `score`, `rank` and
  `usage_provenance`. EmDash repeaters allow scalar subfields only, so the structured
  `usage_provenance` record is stored in the gallery subfield as a JSON-encoded text value;
  consumers **must `JSON.parse`** that string (treat null/empty as absent). The top-level JSON
  fields (`cover_meta`, `construction_updates`) hold the same record structured.
  `syncSiteSchema` widens the existing `delivery_status` options and `gallery` subfields on
  existing sites additively, keeping anything already there. It also flips an existing shared
  `listings.cover` field to translatable (existing stored values stay; EmDash then keeps each
  locale's cover value instead of copying/syncing it across translations).
- `places` — a town or area; prose (`title`, `summary`) is translatable, `town_slug`, `facts`,
  `bounds` and `cover` are shared.
- `signals` — a dated event (price change, inventory, promotion, construction milestone);
  `headline` is translatable, the identity, category, links, date and `deltas` are shared.
- `datasets` — a site-level JSON snapshot keyed by slug (for example `fx`), with `title`
  translatable and `data` / `as_of` shared.

**Step-11 listing ingestion targets `listings`, keyed by `source_id` per locale — not
`products`.** One listing is one `translation_group` with a row per locale (EN and ES share
`slug`/`source_id` and the group; `source_id` stays the same across the locale variants). **The
ingested-row marker is `source` non-null and non-empty with `source_id` non-null** (identity
`(source, source_id)`): the ingestion writer sets both on every row it writes (including
withdrawal merges), `source` has no schema default, and legacy/owner rows carry `source: null`
(they may still have `source_id`, and their `withdrawn: false` default is harmless and does not
make them ingestion rows). When an ingested item arrives for a slug with a matching legacy row
(`source: null` and `slug == source_id` or legacy `source_id`), the writer adopts that row in
place (sets `source`/`source_id`, keeps id/slug/`translation_group`, no duplicate; conflicts
are never guessed); adopted rows then carry the marker and are read like any other ingestion
row. The site row does not store the ingest revision. See `docs/INGESTION-API.md` §10. The
content-v2 filters the Atlas front relies on (`town_slug`,
`price_from`, `currency`, `delivery_status`, `bedrooms_min`) are indexed on `listings`. `products` remains the commerce /
service catalogue and is never the destination for the listings pipeline. Unknown values stay
null/missing; `gallery` and `cover` stay empty unless the source provides real listing media.
`datasets` rows carry their own `as_of` and a stale snapshot is labelled stale wherever shown.

This is additive. `site/src/lib/schema-sync.ts` compares each existing site's fields with the
seed and turns on missing indexes via `SchemaRegistry.updateField(collection, field, { indexed:
true })` (it never removes an index or changes owner data), reporting them as `indexedFields` in
the sync result; `packages/sites/scripts/update-sites.mjs` logs them. New sites get the indexes
from the seed when created. No database migration is needed: EmDash 1.7.0 already has `locale`,
`translation_group`, `UNIQUE(slug, locale)` and the index machinery.

## CMS sitemap hreflang

EmDash 1.7.0 emits hreflang in its sitemap only when Astro's global i18n is enabled, which is a
build-time setting shared by every site (and per-request `setI18nConfig` is isolate-global), so
it cannot express per-site locales. Instead the platform wrapper
`site/src/pages/sitemap-[collection].xml.ts` reads the site's published locale configuration:

- **One locale (or none configured, every existing site):** the wrapper calls EmDash's own route
  untouched and applies its existing origin/`/home` rewrites, so output is byte-identical.
- **More than one locale:** `site/src/lib/sitemap-i18n.ts` renders the collection sitemap from
  the same published, non-deleted, non-noindex rows with a non-empty slug, from configured
  locales only (rows in unconfigured locales are omitted, including as alternates), ordered by
  row id, 2,000 rows per page. URLs use the collection's `url_pattern` (same `{slug}`/`{id}`/date
  token rules), the default locale unprefixed and every other configured locale under
  `/<locale>`, and the `pages` home entry at the root (`/` and `/<locale>`). `<lastmod>` is the
  later of content and SEO `updated_at`; SEO images are included like the engine's sitemap.
  Each `<url>` carries `<xhtml:link rel="alternate" hreflang="<locale>" href="…" />` for its
  published configured-locale siblings (including itself, from `translation_group`), plus
  `hreflang="x-default"` pointing at the default-locale sibling when the group has one.

The sitemap index adds `/sitemap-front.xml` when the front declares hand-written pages, plus one
`<sitemap>` per page of every collection the front declares in `front-routes.json` `collections`
(see below); it skips a `<loc>` EmDash already wrote, so no URL is listed twice. `robots.txt` is
unchanged.

### Front-declared collection URLs

A front may declare a collection's URL shape in its build manifest (`front-routes.json`
`collections`, see SITE-STANDARD.md, "Collection URLs are front code"). The declaration is read
before the CMS `url_pattern`, and it is enough on its own: a collection the CMS keeps `routable:
false` (its pages are front code, not CMS routes) is listed — with hreflang on a multilingual
site, in EmDash's single-locale shape otherwise — once the front says where its pages live.
Priority per row is the front's pattern for the row's locale, then the pattern for the site's
default locale, then the CMS `url_pattern`, then `/{collection}/{slug}`. A collection the
manifest does not declare follows the CMS fields exactly as described above, and a manifest
without `collections` changes no byte of any sitemap.

A declaration may also carry a publish requirement: `require` is a list of field slugs that
must be non-null for a row's URL to exist. For example:

```json
{
  "collections": {
    "listings": { "en": "/listings/{slug}", "es": "/listings/{slug}", "require": ["cover"] }
  }
}
```

The engine applies `require` per row to the collection's sitemap: a row is listed only when
every required field is non-null (`IS NOT NULL`) on that row (so coverage is per locale row,
and an uncovered sibling is absent from the URL list and from hreflang alternates). The sitemap
index reflects the filtered rows: it counts only qualifying rows for `<sitemap>` page entries,
omits the collection's `<sitemap>` when no rows qualify, and `/sitemap-<collection>.xml`
answers 404 for an all-filtered collection. A required field that does not exist as a column
makes the collection unlistable rather than emitting a URL the front would not serve.

The requirement filters only the crawler surface; it never filters content-v2 reads. `entries`,
`entry` and `translations` are data and still return held rows, because other consumers may
want them. The front must apply the same rule to its own collection routes (only serve the
detail page when the required fields are non-null), and `front/astro.config.mjs` validates
every `require` slug against the front kit's `src/kit/collection-fields.json` when it builds
`front-routes.json`. That file is generated from `site/seed/base.json` by
`site/scripts/build-collection-fields.mjs` (run `npm run kit:fields`), and a guard test in
`site/tests/collection-fields.test.cjs` fails on drift, so a tenant front repository can build
without a sibling `site/seed/`. A collection without `require` (and every manifest without
`require`) produces byte-identical sitemap output.

## What v1 keeps

`site/src/pages/wh-content-v1.ts` and its call shapes (`site`, `entry(collection, slug)`,
`entries(collection, limit, order)`) are frozen: no locale, no filters, no cursor, no
translations. A `content-v1` front keeps using it; the release gate proves its public pages remain
byte-identical across engine releases.
