# W3 — True HTTP 404s and pre-stream resolution

Date: 2026-12-18. Local only; uncommitted. No shared platform checkout edit, restart, deploy/upload/commit/spend.

## Landed locally

- `front/src/pages/[...path].astro` (top-level catch-all): in page frontmatter **before any output**:
  1. reads the site's published `locales`/`defaultLocale` (`getSite()`);
  2. resolves the path against per-site locales; explicit default-locale prefixes are unsupported;
  3. matches the active design route (`designPageFor`);
  4. for dynamic routes calls the design's `resolveRoute` (`resolveDesignRoute`) and returns `Astro.rewrite("/404")` **only** when it returns `null`; read errors are thrown, never swallowed as 404;
  5. falls back to a CMS `pages` entry in the request locale; otherwise rewrites to `/404`.
  No nested page sets or rewrites status.
- `front/src/designs/router.ts` — route match carries `page`, `locale`, `params`, `path`, `dynamic`; `resolveDesignRoute` calls the optional `resolve.ts` convention (`front/src/designs/atlas/resolve.ts`) with `{ page, params, path, locale, url, site }`; design resolver returns `null` for real missing entries.
- `front/src/designs/atlas/resolve.ts` — pre-stream resolver for `Listing` (locale-exact entry + published translations fallback; `null` only when absent) and `Town` (place by localized slug or canonical `town_slug`, or listing town; `null` only when neither exists).
- `front/src/designs/atlas/pages/Listing.astro` / `Town.astro` — render the resolved entry/data handed down from the top-level page; no nested status mutation.
- `front/src/pages/404.astro` — top-level `/404` always sets `Astro.response.status = 404`, keeps the existing platform fallback bytes when no design NotFound exists, and renders the design's localized NotFound using the request's recorded locale (preserved across rewrite via `Astro.locals`). `NotFound.astro` is localized and noindex; no nested status write.
- `front/src/designs/atlas/pages/NotFound.astro` — localized EN/ES copy and locale links (`/`/`/es`, `/listings`/`/es/listings`), noindex.

## Proof

- HTTP status table in `http.json` / `http.log` (part of 164/164):
  - Known: `/listings/muwan`, `/es/listings/muwan`, `/towns/tulum`, `/es/towns/tulum`, `/listings`, `/es/listings` → **200**.
  - Unknown listing/town: `/listings/not-a-real-listing` → **404 EN** `This page is not part of the index.`; `/es/listings/not-a-real-listing` → **404 ES** `Esta página no forma parte del índice.`; `/towns/not-a-real-town` → **404 EN**; `/es/towns/not-a-real-town` → **404 ES**.
  - `/404` → **404 EN**; `/es/404` → **404 ES**; `/not-a-real-path` and `/es/not-a-real-path` → **404 localized**.
  - Unsupported locale prefixes: `/en`, `/en/listings`, `/fr`, `/fr/listings`, `/fr/towns/tulum`, `/de/explore` → **404** (default prefix invalid; unconfigured prefixes never match a route).
  - All 404 bodies are localized NotFound with `noindex`, correct `lang`, home/listings links staying in the locale; `HEAD` also returns 404 for unknown slots.
- Unknown/read-error distinction: `node scripts/test-atlas-w3-locales.mjs` (`../locales/fixtures.log`) — with a healthy fixture, unknown listing and town resolve `null`; with the engine returning 503, `resolveRoute` **throws** `content-v2 entry: 503 …` / `503` for both listing and town — no null/404 conversion. No catch wraps the resolver in the top-level page.
- W2 SSR regression **61/61**, W1 reader **84 assertions**; W1/W2 evidence unchanged.

## Gaps

- Live HTTP proof of 404-vs-read-error uses the local projection + healthy dev shim; the read-error branch is proven with the published-v2 fixture engine (503) in Node, not by killing/changing the running `:4390` server (must stay up).
- Withdrawn/expired rows still show their honest list/detail state (no 410) because the settled availability/withdrawal contract is not yet supplied; price-state rows are not treated as missing entries.
- Unsupported locale prefixes on `/products/*` or `/blog/*` legacy template routes are outside the Atlas design router; only the Atlas design routes and catch-all 404 path are covered here.
- No deploy/commit; local only.
