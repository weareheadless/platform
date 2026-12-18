# W3 — Per-site locale routing, Shell, alternate/translated slugs

Date: 2026-12-18. Local only; uncommitted. No Chromium, deploy, upload, commit, spend, shared platform checkout edit or stack restart.

## Landed locally

- `front/src/utils/locales.ts` (pure reusable locale helper): `parseSiteLocales`, `localeRoute`, `stripLocalePath`, `localizedPath`, `localeSlugFor`. Rules: published `locales`/`defaultLocale` from the site's own content; default locale unprefixed; other configured locales `/<locale>`; explicit default-locale prefix is unsupported; unconfigured prefixes are not stripped (router miss → 404); missing config falls back to en only. Same rules as the platform engine's `site-locales.ts`/`sitemap-i18n.ts`.
- `front/src/designs/atlas/lib/request.ts` — `siteLocalesFor(Astro)`, request locale from middleware, `alternatesFor()` over every configured locale with `x-default` and optional translated-slug `pathFor`.
- `front/src/middleware.ts` — resolves the site's published locales once per request before rendering, records `locals.siteLocales`, `locals.locale`, `locals.localeRouteUnsupported`; rewrites preserve the recorded locale; CSS purge rule is unchanged.
- `front/src/designs/atlas/Shell.astro` — language switch is generated for every configured non-current locale (EN/ES preserve the previous labels/classes, query string preserved), menu/nav/footer internal URLs are localized for the current locale, active state compares the unprefixed route, home/wordmark localized.
- `front/src/designs/atlas/lib/data.ts` — fallback locale follows the site's `defaultLocale` (not hardcoded `en`); `placeResolved()` resolves a town by localized place slug or canonical `town_slug`; `placeTranslations()` returns published place variants; towns expose `routeSlug`.
- Translated slugs: listing/town resolvers carry published `translations`; `ListingView`/`TownView` choose own-locale published slug, fall back to default-locale slug, set canonical to the translated slug, emit hreflang alternates to sibling translated slugs, and keep internal listing/town links on the resolved slug. `Home`/`Towns` town links use `routeSlug`.
- Mechanical `localeHref` calls in Atlas pages/components were bound to `localeHrefFor(Astro, …)` so links use the request's site locales; did not edit Explore client/dashboard, enquiry form or other strands' files.

## Proof

- `node scripts/test-atlas-w3-locales.mjs` → **55 assertions passed** (`fixtures.log`), against the published content-v2 fixture:
  - fallback en only for missing site config; `["es","en"]` default `es`; `default_locale` alias/case normalization; unlisted default prepended.
  - `/listings` unprefixed default, `/en/listings` non-default prefix, `/es/listings` rejected when es is default, `/fr/listings` not treated as a locale.
  - listing translated slugs `casa-en-slug` / `casa-es-slug`; ES own slug resolves own ES row; EN slug under `/es` stays the W1-compatible published fallback; canonical/alternate selection picks `casa-es-slug`; place translated slug `tulum-es` and canonical key `tulum` resolve the same town; unknown listing/town resolve `null`.
  - differing default (`es` default, `en` prefixed): data bundle uses site default fallback, EN-only row is not used for default-locale lookup, non-default EN falls back to default ES and marks `translated=false`; sitemap emits `/listings/casa-es-slug` + `/en/listings/casa-en-slug` with correct alternates and x-default.
- HTTP (`http.json`, `http.log`, 10 checks): EN nav unprefixed `/listings` `/towns` `/method`; ES nav `/es/listings` `/es/towns` `/es/method` `/es`; language switch from `/es/listings?town=tulum&sort=name` → `/listings?town=tulum&sort=name` and reverse; ES home wordmark `/es`, EN switch `/`; ES detail/detail-return links stay `/es/...`; ES town meta description `145 listados en Tulum`; `/explore?city=not-real` remains the W2 honest 200 message with no fake rows.
- Regression: `node scripts/verify-atlas-w2-ssr.mjs http://127.0.0.1:4348` → **61/61 passed** (`w2-ssr-regression.log`); `node scripts/test-atlas-content-v2-reader.mjs` → **84 assertions passed** (`w1-reader-regression.log`). W1/W2 evidence files were not modified.

## Gaps

- Local projection has identical EN/ES listing slugs and 14 EN-only places (no ES place rows), so the live HTTP run proves same-slug EN/ES routing; distinct translated slugs and a differing default locale are proven with the published-v2 fixture (`fixtures.log`), not live HTTP. A live HTTP run with a fixture server/different default was not started to avoid a second dev stack/cache disruption.
- Atlas copy/UI strings exist for EN and ES; another configured locale code (e.g. `fr`) routes/seo-generates generically, but Atlas prose labels would fall back to English — not a copy-localization claim.
- Some client-side/Explore helper strings still generate two-locale `/es` hrefs (explicitly out of scope: Explore client/dashboard/form); server-rendered Shell, nav, values, canonical, alternates, listing/town links and sitemap are generic.
- No shared platform edits; helper is ready to propose upstream as `utils/locales.ts` + top-level `resolve.ts` convention.
