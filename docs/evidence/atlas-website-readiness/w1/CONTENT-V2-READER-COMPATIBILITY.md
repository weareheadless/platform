# Atlas content-v2 read compatibility — local reconciliation landed (W1)

Date: 2026-12-18. **Atlas checkout only, local only**; no shared-platform edit, deploy, upload, commit or spend. No step 11 mapping invented. This closes the front-side read gaps from [CONTENT-V2-RECONCILIATION.md](CONTENT-V2-RECONCILIATION.md) against the published contract (`/home/admin/headless-platform/docs/CONTENT-V2.md`, live engine `119ce65caa87`, local platform checkout `d716940`).

## What changed

- **Released-platform-kit alignment**
  - `front/src/kit/engine.ts`: builds the engine endpoint from the build's declared `contentContract` (`__WH_CONTENT_CONTRACT__`) and exports `CONTENT_CONTRACT`/`IS_CONTENT_V2`; `front/astro.config.mjs` compiles the declaration into `vite.define` (still writes `dist/content-contract.txt`).
  - `front/src/kit/emdash.ts`: ported to the released platform kit surface — contract-aware `getEmDashCollection`/`getEmDashEntry` with v2 locale/where/order/cursor/offset, normalized entries (`id` slug, `slug`, `rowId` ULID, `locale`, `translationGroup`, merged `data`), page `nextCursor`/`hasMore`/`locale`, and `getTranslations`.
  - `front/src/kit/content-v2.ts`: replaced old-draft types/helpers with the published envelopes (`V2Entry {id,slug,locale,translationGroup,data}`, `site` with `locales`/`defaultLocale`, `entry` with `{entry,locale}`, `entries` with `nextCursor`/`hasMore`/`locale`, `translations` with `translationGroup`/`translations`); removed unsupported `count` and old `fallbackLocale`/`translations` entry fields. It calls the declared-contract endpoint instead of hardcoding v1.
- **Data reader (`front/src/designs/atlas/lib/data.ts`)**
  - Uses the released-kit `getEmDashCollection`/`getEmDashEntry`/`getTranslations`; all code paths read the published contract, not a local shape.
  - **Slug vs ULID:** `slugOf()` requires the envelope `slug` (the kit provides it) and throws if missing; it never falls back to a row ULID. Links, listing identity, place/signal slugs and dataset keys all use envelope slugs.
  - **Locale/translation identity:** list rows merge by `translationGroup` (not `source_id`/slug guesses); the requested locale row wins, English fallback is kept and marked untranslated; the requested-locale row is marked translated. `listing()` reads `entry` in the requested locale only, then uses `translations` to find the published English fallback variant when the requested slug/locale is missing (no invented fallback; EN-only/ES-only behavior proved).
  - **Pagination:** walks `nextCursor` while `hasMore` is true (no fixed 8-page cap); throws explicitly on `hasMore` without `nextCursor` or a repeated cursor instead of silently truncating.
  - **Datasets:** reads only the standard `datasets` collection and keys it by envelope slug (`fx`, `poi-*`). The separate upstream `fx` collection is no longer read by production code; the dev reader publishes it as a `datasets` row (see below). Core data has no projection-only branches.
- **Dev reader isolation (`front/scripts/atlas-dev/`)**
  - `engine-shim.mjs` now answers the **published** content-v2 shapes from the upstream REST projection: `site` returns `{settings,menus,locales,defaultLocale}`; `entries` returns envelope rows with `nextCursor`/`hasMore`/resolved `locale`; `entry` is locale-exact and returns `{entry,locale}`; `translations` lists published variants; unknown functions (including `count`) return HTTP 400 `{error}`. No old draft fallback or synthetic `fallbackLocale`/`translations` remains.
  - `projection-v2.mjs` isolates every projection-only assumption: stable projection translation group when upstream REST lacks `translation_group`, default en/es site locales only when no upstream `site_settings` exists, and publishing upstream `fx` (plus synthetic POI/marine/local-updates) as standard `datasets` envelopes. Production code never imports it.
- **Published-shape fixture + regression**
  - `scripts/fixtures/atlas-content-v2-published.mjs`: an in-memory engine returning the exact published v2 API shapes from the docs — envelopes with ULID `id` + locale `slug` + `translationGroup` + custom-only `data`, 807 EN listings (9 cursor pages) with 302 ES variants (different ES slugs) plus EN-only/ES-only rows, places/signals translations, `fx` and `poi-tulum` datasets, published `site`, locale-exact `entry`, `translations`, and `count` rejected 400. No `fx` collection exists in the fixture.
  - `scripts/test-atlas-content-v2-reader.mjs`: **84 assertions passed**.

## Proof

- `node scripts/test-atlas-content-v2-reader.mjs` → **84 assertions passed**:
  - declared contract/kit surface: `content-v2`, `IS_CONTENT_V2`, `site.locales/defaultLocale`, normalized entry `id=slug`, separate ULID `rowId`, `translationGroup`, envelope `data` has no slug, low-level `entry` is locale-only (`casa-en-slug` in `es` → `{entry:null,locale:"es"}`), `translations` resolves by row id and slug, no `count` export/call;
  - bundle reads: all 807 EN listings across 9 cursor pages (past old 8-page cap), final page row present, no ULID slugs, datasets keyed `fx`/`poi-tulum` (no ULID keys, no `fx` collection request), fx/POI resolve; ES bundle 808 merged listings with 302 translated rows, ES slug wins for paired groups, EN-only fallback marked untranslated, ES-only kept; places/signals pair by translationGroup;
  - detail reads: own-locale translated, locale-exact lookup, `translations`-based EN fallback for missing ES slug/EN-only row, no invented EN fallback for ES-only, missing → null;
  - broken pagination (`hasMore` with null `nextCursor`) rejects loudly; projection helper keeps upstream id separate from envelope slug and publishes fx as `datasets` row slug `fx`.
- Local projection through the published-shaped dev shim:
  - `node scripts/verify-atlas-w2-ssr.mjs http://127.0.0.1:4348 --report .../w2/ssr.json` → **61/61 passed** (`w2/ssr.json`, `w2/ssr.log`): same 145 Tulum / 14 USD-comparable stale-FX counts, filters, selection, detail, package checks.
  - `PLAYWRIGHT_REQUIRE_FROM=/home/admin/shot/ node scripts/verify-atlas-w2-journey.mjs ... --report .../w2/journey.json` → **78/78 passed** (`w2/journey.json`, `w2/journey.log`), Chromium headless + SwiftShader software only: all existing responsive/SSR/selection/detail-return/world/retry/metric checks intact.
  - `node scripts/test-atlas-explore-model.mjs` → **481 assertions passed**; `check-model` **42 checks, 0 failed**; `check-prose` **4 cases, 0 failed**.
  - `cd front && npm run build` → passes; emits `dist/content-contract.txt` (`content-v2`), 14-route `front-routes.json`, verified world package copy `f149106feeb7`.

## Remaining blockers (not closed by this local read pass)

1. **Managed/shared schema is still not present.** The platform shared `site/seed/base.json` defines `products`/`collection_criteria`/`site_settings` but not Atlas's `listings`, `places`, `signals`, `datasets` collections. A real managed-site `entries("listings")` still answers 400 `unknown collection` until the shared additive schema/step 11 is settled and built; the historical Atlas seed is not assumed adopted.
2. **FX/POI/marine publication on a managed site.** Core reads `datasets` rows (`fx`, `poi-*`); the local projection publishes upstream `fx` via the dev shim. Step 11's input list does not cover FX/POI/marine, and platform source gaps remain (media manifest, price observation date, normalized neighbourhood, withdrawal event). No step 11 mapping was invented here.
3. **Real engine not exercised locally.** The proof uses the published docs-shaped fixture and the dev-only REST shim over the local projection, not the live engine/D1. Platform workspace `front/src/kit/dev-content.ts` remains v1-only (shared platform, unchanged here).
4. **Per-site locale routing/hreflang is still static.** Kit/shim now expose `site.locales`/`defaultLocale`, and reads pair locales properly, but Atlas routes/language switcher/`alternatesFor()` still serve fixed EN `/` + ES `/es` and en/es hreflang; arbitrary configured locales/default swaps and translation-driven hreflang remain a separate route/UI task.
5. **Platform step 10b and step 11 remain not built**; single-request packaging stays transitional only (61.74 MB estimate, dashboard buffering unsafe to assume). No deploy/upload/commit/spend occurred.
