# W3 — SEO heads, preview noindex, favicon

Date: 2026-12-18. Local only; uncommitted. No Chromium, deploy, upload, commit, spend, shared platform checkout edit or restart of `:4348/:4349/:4390`.

## Landed locally

- `front/src/kit/emdash.ts` — `getSite()` reads the published content-v2 `site()` answer and normalizes its per-site `locales`/`defaultLocale`; absent/invalid configuration falls back to English only (`["en"]`/`"en"`), matching the platform engine.
- `front/src/layouts/Base.astro` — passes the request's published `siteLocales` to the Shell; page locale comes from the request's resolved locale (not a hardcoded `/es`).
- `front/src/kit/Head.astro` — keeps the platform SEO head (title/description/canonical/OG/twitter/JSON-LD, staging noindex) and falls back to the front's own `/_front/favicon.svg` icon when site settings carry no favicon.
- `front/src/pages/favicon.ico.ts` — local `/favicon.ico` serves the front's `/_front/favicon.svg` bytes (`image/svg+xml`), matching the composed Worker's front-icon precedence.
- `front/scripts/atlas-dev/engine-shim.mjs` — local preview settings mark `staging: true` by default so the local preview stays `noindex, nofollow` until launch (the platform clears staging at launch; `WH_DEV_STAGING=0` would be a disposable local launched-head check, requiring a restart and not run).
- `front/src/designs/atlas/components/ListingView.astro` — canonical/alternates use the resolved published slug per locale; JSON-LD emits Product facts only and no fabricated `Offer`/availability (price observations are not an availability contract); localized description/prose kept.
- `front/src/designs/atlas/components/TownView.astro` — canonical/alternates use translated place slugs; fallback town description is localized (`145 listados en Tulum`) instead of showing untranslated English prose on an ES page.

## Proof

Command: `node scripts/verify-atlas-w3-http.mjs http://127.0.0.1:4348 docs/evidence/atlas-website-readiness/w3`
Result: **164/164 HTTP checks passed** overall; this strand contributed **115 checks** (`http.json`, `http.log`). Verified on `/` `/es`, `/listings` `/es/listings`, `/towns` `/es/towns`, `/pulse` `/es/pulse`, `/method` `/es/method`, `/explore` `/es/explore`, `/map` `/es/map`, `/listings/muwan` `/es/listings/muwan`, `/towns/tulum` `/es/towns/tulum`:

- HTML `lang` `en`/`es`; localized title/description differ where localized; one H1 on every page.
- `<meta name="robots" content="noindex, nofollow">` on preview pages (staging true in dev shim); `/404` and NotFound also noindex.
- Self canonical on every page; `<link rel="icon" href="/_front/favicon.svg" type="image/svg+xml">`; favicon endpoints 200 `image/svg+xml`.
- `hreflang="en"`, `hreflang="es"` and `hreflang="x-default"` absolute links match the page's locale paths.
- JSON-LD parses on every page; `Product` has `inLanguage` and localized published description on ES, and contains no `offers` or `schema.org/InStock|LimitedAvailability` availability values; home `WebSite` has `inLanguage`.
- Tests run through `:4348` show canonical/sitemap origins as `http://127.0.0.1:4349` because the existing preview proxy rewrites `Host` to the Astro dev origin; production uses the request origin. This local proxy boundary was not edited.

## Gaps / not run

- Launch/indexable state (`staging: false`) was not HTTP-verified here because setting `WH_DEV_STAGING=0` needs a dev restart and the local stack must not be restarted; the existing platform Head `settings.staging` branch is unchanged and is the launch toggle. Production preview/launch state remains owned by the platform launch step.
- `og:locale` / `og:locale:alternate` are not emitted; localized title/description/canonical/alternates are. No fabricated og image is added where content has none.
- Real managed-site engine/D1, shared schema, and step 11/10b remain pending; this is local preview evidence.
