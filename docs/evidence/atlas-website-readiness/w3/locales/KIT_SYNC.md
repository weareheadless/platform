# W3 locale kit sync — platform commit `4ce634c`

Date: 2026-12-18. Local only; no edit to `/home/admin/headless-platform`, no stack restart, no
deploy/upload/commit.

## What changed

- Copied verbatim from the platform checkout with `git show`, never reading the platform working tree:
  - `front/src/kit/locales.ts` ← `4ce634ccc4a16f5d9d255584132c072c0d27cb85:front/src/kit/locales.ts`
  - `front/src/kit/resolve.ts` ← `4ce634ccc4a16f5d9d255584132c072c0d27cb85:front/src/kit/resolve.ts`
- Byte-for-byte verification against `git show 4ce634c:<path>`: both **verbatim**.
- Repointed every locale import (Atlas pages/components/lib, `designs/router.ts`, `middleware.ts`,
  `layouts/Base.astro`, `utils/sitemap.ts`, `kit/emdash.ts`, and `scripts/test-atlas-w3-locales.mjs`)
  to `front/src/kit/locales.ts` / `../kit/locales.ts`.
- Removed the local duplicate `front/src/utils/locales.ts`; no re-export shim remains.
- Kept Atlas's design resolver `front/src/designs/atlas/resolve.ts` (pre-stream listing/town lookup
  and `resolveRoute`, design logic); the kit `resolve.ts` is available for generic route use.
- Engine `a59911247e56` makes `/api/forms` and `/booking` idempotent on `requestId`; no Atlas form
  change was needed, and the brochure form remains `no-send` by default.

## Re-run proof after sync

| Command | Result | Log |
| --- | --- | --- |
| `node scripts/test-atlas-w3-locales.mjs` | **55 assertions passed** | [kit-locales-55.log](kit-locales-55.log) |
| `node scripts/verify-atlas-w3-http.mjs http://127.0.0.1:4348 docs/evidence/atlas-website-readiness/w3` | **164/164 passed** | [kit-http-164.log](kit-http-164.log) |
| `node scripts/verify-atlas-w2-ssr.mjs http://127.0.0.1:4348` | **61/61 passed** | [kit-w2-ssr-61.log](kit-w2-ssr-61.log) |

The earlier `fixtures.log`, `http.json`, `http.log` and `w2-ssr-regression.log` are preserved as
historical pre-sync evidence.
