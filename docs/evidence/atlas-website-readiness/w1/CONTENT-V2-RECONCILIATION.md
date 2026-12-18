# Atlas reads vs published content-v2 API — read-only reconciliation

Date: 2026-12-18. **Baseline analysis (read-only when written; its front-side read gaps were resolved locally on 18 Dec 2026 — see status note).**
**Resolution status (updated 18 Dec 2026):** the Atlas front-side read gaps below (kit contract
routing/defines, published entry/entries/translations shapes, envelope slug vs ULID,
translationGroup pairing, cursor pagination, dataset slug resolution, projection isolation and
published-v2-shaped fixtures/local regression) are now addressed locally in the Atlas checkout;
see [CONTENT-V2-READER-COMPATIBILITY.md](CONTENT-V2-READER-COMPATIBILITY.md) for the landed fixes,
proof (84 reader assertions, SSR 61/61, journey 78/78, build) and remaining platform/schema/route
blockers. The analysis below is retained as the baseline record; shared-platform and step 11
items remain outside this checkout.

Inputs: platform update that live engine `119ce65caa87` serves `content-v2`; platform docs
`/home/admin/headless-platform/docs/CONTENT-V2.md` (local checkout HEAD `d716940364a5`),
platform `site/src/pages/wh-content-v2.ts`, `site/src/lib/content-v2.ts`,
`site/src/lib/site-locales.ts`, `front/src/kit/{engine,emdash,dev-content}.ts`, and Atlas front
`front/src/designs/atlas/lib/data.ts`, `front/src/kit/*`, `front/scripts/atlas-dev/engine-shim.mjs`,
`front/astro.config.mjs`, `site/seed/base.json`. The live engine hash is a platform report; it is
not present in the local git object store, so live deployment was not independently exercised here.

## Bottom line

The published engine now has a real content-v2 contract, and Atlas declares `content-v2`, **but
Atlas is still built on the historical fork kit and a local shim shaped like an older v2 draft**.
The current W2 SSR/journey proof passed against that local shim and the reconstructed projection;
it is **not** a proof against the published API. Several exact mismatches below would break or
misrender managed-site data as soon as the real v2 engine is called, before any step 11 question.

## Exact read-call mismatches

| # | Actual Atlas read | Published content-v2 behaviour | Impact / remaining mismatch |
| --- | --- | --- | --- |
| 1 | `lib/data.ts` imports `entries, entry` from `emdash/content-v2`, resolved by `front/astro.config.mjs` to Atlas's own `front/src/kit/content-v2.ts`, which posts directly to `https://engine.internal/wh-content-v2`. | A front declares `contentContract` in `package.json`; `astro.config.mjs` defines `__WH_CONTENT_CONTRACT__`; `kit/engine.ts`/`kit/emdash.ts` route all `emdash` calls through the declared contract and only `kit` exposed helpers. | **Atlas kit is the old platform kit.** `front/astro.config.mjs` has no `__WH_CONTENT_CONTRACT__` define and no platform `devContent` integration; `kit/engine.ts` hardcodes `/wh-content-v1`; `kit/emdash.ts` has no `IS_CONTENT_V2`, no locale/where/cursor/offset support and no `getTranslations`. Site settings, menus, theme, code, generic pages, products and posts still call v1 even though the build declares `content-v2`. The engine serves both today, but Atlas does not follow the published kit contract and cannot use v2 features through `emdash`. |
| 2 | `all(collection, locale)` calls `entries(collection, { locale, limit: 100, cursor })` for `listings`, `places`, `signals` (en + es for `es` locale), `datasets` (en), `fx` (en, `.catch(() => [])`). | `entries` returns `{ entries: [{ id: row ULID, slug, locale, translationGroup, data }], nextCursor, hasMore, locale }`; `data` carries custom fields only, **not** `id`/`slug`/`locale`/`translationGroup`. | **Slug bug.** `Row` is typed `{id,data}`; `slugOf(row) = row.data.slug ?? row.id`. Published v2 has no `data.slug`; every list row therefore gets its ULID row id as `slug`. Listing/town/signal detail links generated from lists, listing `sourceId` when `source_id` is missing, and **dataset keys** (`datasets.get("fx")`, `datasets.get("poi-*")`) all become ULIDs. Direct `entry(collection, slug)` can still work for a real slug, but list-driven `/listings/[slug]` links break. |
| 3 | `all()` ignores `hasMore` and stops after a fixed `MAX_PAGES = 8` (max 800 rows per locale/collection), keeping only `answer.entries`/`nextCursor`. | `entries` pages up to `limit: 100` (default 50), with opaque `nextCursor`, `hasMore`, stable ordering; callers must walk until `nextCursor` is null. | Current projection fits (286 listings / 272 signals), but a larger catalogue/signals set would silently truncate at 800 without an error. The published response `hasMore`, `locale` and per-row `slug`/`locale`/`translationGroup` are unused. |
| 4 | `listing(slug, locale)` calls `entry("listings", slug, locale)` and reads `answer.fallbackLocale` and `answer.translations`; `normalizeListing(..., answer.fallbackLocale === null)`. | `entry` returns `{ entry: V2Entry \| null, locale }`; it looks up the slug **in the resolved locale only and never falls back**; another-locale/missing row answers `entry: null`. Published translations need the separate `translations({collection,id})` call, which returns `{translationGroup, translations:[{id,locale,slug}]}`. | **Entry fallback mismatch.** There is no `fallbackLocale` or `translations` on `entry`. `answer.fallbackLocale` is `undefined`, so `undefined === null` is `false`: every detail listing is normalised with `translated = false`, hiding ES prose on ES detail pages (`ListingView` `showProse = locale === "en" || item.translated`). A missing ES row makes `entry` answer null, so the ES detail route renders `NotFound` instead of the intended EN fallback. `fallbackLocale`/`translations` are also `undefined` for any caller. `translations` is not exposed by Atlas's kit and the dev shim does not implement it. |
| 5 | Atlas's kit exports `count(collection, options)` (calls `fn: "count"`), `site(locale)` (types `{settings,menus,locale}`), and `entry`/`entries` types including old `fallbackLocale`/`translations`/`V2Entry {id,data}`. | The engine route switch implements only `site`, `entries`, `entry`, `translations`; `fn: "count"` is an unknown function (HTTP 400 `{error:"unknown function"}`). `site` returns `{settings, menus, locales, defaultLocale}` (no `locale`); `V2Entry` includes `slug/locale/translationGroup`. | `count()` (unused today) would fail with 400 on the real engine; the dev shim implements it, masking the mismatch. `site()` type is wrong and unused. No `offset` option or `translations` wrapper in Atlas kit. |
| 6 | `all("fx","en").catch(() => [])`; `datasets` map key `slugOf(row)`. | `entries` with an unknown collection returns HTTP 400 `unknown collection: fx`. `datasets` rows carry `slug` in the envelope, not in `data`. | `fx` is a local-projection collection only: neither the platform shared seed nor Atlas's historical seed defines `fx`. The catch silently turns it into no FX (honest UI, but no FX for real site unless ingested another way). If FX were published as a `datasets` row, the dataset slug bug in #2 means `datasets.get("fx")` would still miss it. |
| 7 | `bundle(locale)` reads EN lists plus requested-locale lists and merges by `data.source_id ?? slugOf(row)` for listings/signals and `data.town_slug ?? slugOf(row)` for places. | v2 rows carry `translationGroup` and per-locale `slug`; slug may differ by locale; published locale variants are exposed by `translations`. Locale rows are strictly single-locale. | List merging currently ignores `translationGroup` and pairs by `source_id`/`town_slug`; if `source_id` is absent it falls back to the ULID slug (same ULID across locales only if the row is the same group, otherwise breaks). If locale slugs differ, list links use each locale's row slug only after #2 is fixed; no translation group/alternate handling exists. |

## Locales

- **Site locales are not read from `site_settings`.** Published v2 reads `locales` and
  `default_locale` from the published `site_settings` entry (`slug = "settings"`) and resolves an
  omitted `locale` to `defaultLocale`; `site` returns `{ settings, menus, locales, defaultLocale }`.
  Atlas never calls v2 `site`, `kit/emdash.ts` uses v1 `siteOnce` (which returns settings/menus),
  and `lib/request.ts` hardcodes locale from the path (`/es` → `es`, everything else → `en`).
  Atlas always passes an explicit `locale` to `entries`/`entry`.
- **Consequences:** configured locales and `default_locale` are ignored; a site whose default is
  `es` still renders `/` as hardcoded EN (and reads only EN rows for `/`, so an ES-only site would
  look empty on `/`); `/es` renders even if `es` is not configured; locale codes beyond
  `en`/`es` are unsupported (`Locale = "en" | "es"`). Published contract allows an explicit locale
  not configured in `site_settings` to return rows if published; Atlas has no guard.
- **hreflang/alternates are hardcoded.** `alternatesFor()` always emits `en` and `es` alternates
  for every page (including Explore/detail), regardless of configured locales or whether a
  published translation exists. Published sitemap hreflang instead uses configured locales and
  published `translationGroup` siblings with `x-default` for the default locale. `front-routes.json`
  likewise lists static EN/ES alternates without consulting `site_settings`.
- **Schema difference:** the platform shared seed (`site/seed/base.json` on
  `feat/collection-entry-delivery`) has `site_settings` with `locales`/`default_locale`; Atlas's
  historical fork `site/seed/base.json` does **not** have `site_settings` (and does not have `fx`).
  A managed site must use the platform seed/schema sync; copying the old Atlas seed would lose
  locale configuration.

## Dev readers (both mask the mismatches)

1. **Platform workspace dev reader is v1-only.** Platform `front/src/kit/dev-content.ts`
   (`virtual:wh-review-content`) implements only the v1 call shapes: `site` returns `{settings,menus}`
   without `locales`/`defaultLocale`; `entry` searches `data.slug` once with no locale and returns
   `{entry}`; `entries` returns `{entries}` with only `limit`/old `order`, no `cursor`, `offset`,
   indexed `where`, per-row `slug`/`locale`/`translationGroup`, `hasMore` or resolved `locale`;
   `translations` is absent and unknown calls are 400; the platform HTTP source says "content v1".
   A `content-v2` front previewed in platform workspace dev therefore receives v1 shapes even when
   it calls the v2 endpoint. This reader needs v2 support (or must explicitly refuse v2 rather
   than silently answer v1 shapes).
2. **Atlas local dev shim is shaped like the older draft, not published v2.**
   `front/scripts/atlas-dev/engine-shim.mjs` `v2()` returns `plain(item)` =
   `{id: item.slug ?? item.id, data}` with no `slug`/`locale`/`translationGroup`/`hasMore`; `entry`
   synthesises `fallbackLocale` and `translations` and performs EN fallback; `site` returns
   `{settings,menus,locale}` (no locales/defaultLocale); it implements non-contract `count` and
   lacks `translations`/`offset`; pagination is REST `p:N` over `/_emdash/api/content/...` (EmDash
   REST page/limit), not the engine's v2 cursor; unknown functions answer HTTP 200 `{error}`.
   Because `plain()` moves `slug` into `id` and the shim synthesises the old entry fallback, the
   W2 SSR/journey checks passed locally without exercising the published envelope.
3. **Consequence for W2 evidence:** `w2/ssr.json` and `w2/journey.json` prove the Atlas pages and
   Explore model over the local projection through this shim. They do **not** prove the published
   content-v2 engine. Re-running W2 against a faithful v2 reader or the real engine is still
   required before claiming v2 compatibility.

## Schema and pending step 11 fields

- **Collections Atlas reads are absent from the platform shared seed today.** Atlas calls
  `listings`, `places`, `signals`, `datasets`, and optionally `fx`. The platform shared
  `site/seed/base.json` defines `products`, `collection_criteria`, `site_settings`, pages/theme/code, etc.,
  but **not** `listings`, `places`, `signals`, `datasets` or `fx`. Atlas's historical fork seed
  defines listings/places/signals/lists/datasets (not fx/site_settings). The live v2 route rejects
  unknown collections with 400 (`unknown collection`), so the first real managed-site read of
  `listings` fails until the settled shared contract/additive schema creates them. Do not assume
  the historical five-collection schema or port is adopted.
- **Step 11 is not started.** `platform/docs/ARCHITECTURE.md` says the source provides:
  protected `dev_slug` + monotonic revision per slug, paired EN/ES frozen publication, project
  “From” price vs unit asking price, place-level pin or none, and a separate rentals stream. It
  **does not yet provide** a neutral media manifest, price observation date, normalized
  neighbourhood, or withdrawal event. Platform additive schema gaps to close: source + external ID;
  locale pairing; price min/max + observed date; location precision; availability/withdrawal state
  set (withdrawn answers 410/redirect); media URL + hash.
- **Gaps against Atlas's current adapter fields (mirror shape):**
  - **Identity/revision:** Atlas uses `source_id`; no `dev_slug` or monotonic `revision` field is in
    the seed/mirror/adapter, and no stale-read drop by revision exists.
  - **Locale pairing:** no `translationGroup` use in Atlas; pairing is by `source_id`/`town_slug`.
    Step 11 must map the frozen EN/ES publication to EmDash translation groups; Atlas must then read
    `translationGroup`/`translations` rather than guess.
  - **Price observation date:** Atlas has `price_sheet_date` and `freshness_as_of` (price-list and
    source freshness), not the step 11 price observation date; source does not provide it yet.
  - **Normalized neighbourhood:** Atlas `neighbourhood` is the raw free string (`Aldea Zama`,
    `Aldea Zamá`, `Region 15`, `Región 15`, …) and W2 exact filtering depends on those raw values;
    normalized neighbourhood is missing upstream and not in the schema.
  - **Location precision:** no precision field; Atlas labels every row unknown/approximate and
    never invents a rooftop point. Step 11's additive precision field is not implemented.
  - **Availability / withdrawal state:** Atlas derives fresh/stale/expired/unknown from price
    fields/freshness and currently has no explicit withdrawal event/availability state or
    withdrawn-410/redirect handling; source lacks the withdrawal event.
  - **Media:** local projection has no media uploads; Atlas expects EmDash `cover`/`gallery` media
    objects. Step 11 needs a neutral media URL+hash manifest and a mapping to the settled shape.
  - **FX / datasets / POI / marine:** step 11 input list does not cover FX, POI or marine; the
    local projection's `fx` collection is not in the platform seed; POI/marine stay absent/404.
  - **Rentals:** separate stream not represented in Atlas routes/model.
- **`site_settings.locales` / `default_locale`** exist in the platform seed; ingestion/schema work
  must leave them published and site-owned. No tenant flag/config key is involved.

## Minimal follow-ups (not changed in this docs-only pass)

1. **Front kit (W1/W2 owner):** adopt the current platform `kit/engine.ts` + `kit/emdash.ts`
   conventions (compile `__WH_CONTENT_CONTRACT__`, route `emdash` calls by declared contract, expose
   `IS_CONTENT_V2`, locale/where/order/cursor/offset, `getTranslations`); align or replace
   `kit/content-v2.ts` with the published envelopes and remove the unsupported `count`/old
   `fallbackLocale` types.
2. **Atlas data adapter:** use `row.slug` for list slugs; walk `nextCursor` until `hasMore` false
   with an explicit failure/guard; use `entry` strictly per locale plus `translations` (or a
   separate default-locale read) for fallback and `translated`; read `translationGroup` for
   pairing; read site locales/default from the declared-contract `site` call and drive routes/
   alternates accordingly; handle datasets by envelope slug; treat `fx` absence as optional only if
   the settled contract has no FX source.
3. **Dev readers:** make platform `front/src/kit/dev-content.ts` answer v2 or fail loudly for v2;
   make Atlas's dev shim answer published v2 shapes (or run the real engine locally). Re-run the
   W2 SSR/journey proof after that; the current pass did not touch code.
4. **Schema / W6:** settle the shared contract and additive schema (including the step 11 fields
   above) before any managed-site cutover; do not assume the historical Atlas seed/five collections
   or old v2 draft are compatible. **Step 10b staged assets remains preserved and separate**
   (`/home/admin/headless-platform/docs/STAGED-ASSETS.md`, before step 11, not built; single-request
   Tulum packaging transitional only, 61.74 MB estimated request, nothing uploaded).
