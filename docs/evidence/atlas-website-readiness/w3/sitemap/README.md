# W3 — Sitemap and robots (front-local, matching engine rules)

Date: 2026-12-18. Local only; uncommitted. No shared platform checkout edit, restart, deploy/upload/commit/spend.

## Landed locally

- `front/src/utils/sitemap.ts` — front sitemap renderer (same rules as platform `front-routes.ts`), collection sitemap reader/renderer (same URL/locale/translation-group/x-default rules as platform `sitemap-i18n.ts`), sitemap index renderer, XML escaping, W3C date normalization; collection route paths match the Atlas front routes (`listings` → `/listings/{slug}`, `places` → `/towns/{slug}`), configured locates only, default unprefixed, others `/<locale>`, 2,000 rows/page.
- `front/src/pages/sitemap-front.xml.ts` — `/sitemap-front.xml` from `front/front-routes.json` (all 14 EN/ES routes with alternates including `x-default`).
- `front/src/pages/sitemap-[collection].xml.ts` — `/sitemap-listings.xml`, `/sitemap-places.xml`, numbered pages; XML 404 for unknown/empty/page-out-of-range.
- `front/src/pages/sitemap.xml.ts` — index listing `/sitemap-front.xml` plus each non-empty collection sitemap (page index if multi-page), with published content `lastmod` when present.
- `front/src/pages/robots.txt.ts` — engine-equivalent default (allows `/`, disallows `/_emdash/`, `Sitemap: <request origin>/sitemap.xml`), supports custom `seo.robotsTxt` / `seo.disallowAiTraining`, `no-store` while staging, daily cache otherwise.
- `front/src/pages/favicon.ico.ts` — front icon endpoint.

Platform boundary: production `compose/main.mjs` reserves `/sitemap`, `/robots.txt` in `ENGINE_PATHS` and serves them from the engine; the front-local routes make the local preview verifiable and follow the same published rules. No platform file was changed.

## Proof

HTTP (`http.json`, `http.log`, 10 checks; part of 164/164):
- `/sitemap.xml` 200 XML index with `/sitemap-front.xml`, `/sitemap-listings.xml`, `/sitemap-places.xml` (request origin).
- `/sitemap-front.xml` 200 with 14 `<url>` entries, root `/` and `/es`, `hreflang` alternates and `x-default`.
- `/sitemap-listings.xml` 200 with **572 localized listing URLs** (286 EN + 286 ES in the current local projection), `/listings/muwan` + `/es/listings/muwan`, translation-group alternates incl. self and `x-default`; no non-default locale unprefixed.
- `/sitemap-places.xml` 200 lists published EN place rows only (e.g. `/towns/tulum`); no ES place rows fabricated (projection has no ES place rows). ES town pages still render as documented English-fact fallback.
- `/sitemap-unknown.xml` and `/sitemap-listings-2.xml` return XML 404.
- `/robots.txt` 200 text/plain, `Disallow: /_emdash/`, `Sitemap: http://127.0.0.1:4349/sitemap.xml`; `/favicon.ico` and `/_front/favicon.svg` 200 `image/svg+xml`.
- Fixture (`../locales/fixtures.log`): differing default (`es`, `en` prefixed) sitemap emits unprefixed default URLs, `/en/...` non-default URLs, translated slugs in alternates, x-default to default sibling, never non-default unprefixed.

## Gaps

- The published content-v2 envelope does not expose collection row `updated_at` / SEO `updated_at`; local `<lastmod>` is included only when a published content timestamp is present (`updated_from_source_at` for listings; places currently omit `<lastmod>`). Production engine's DB-backed sitemap keeps its own `lastmod`; this is local-preview-only metadata, not invented dates.
- Local `:4348` proxy rewrites Host, so XML carries app origin `http://127.0.0.1:4349`; production uses the request origin.
- No live rendered HTTP fixture server for a different default locale (fixture proof is the Node integration test); no Chromium/PSI/device claims.
