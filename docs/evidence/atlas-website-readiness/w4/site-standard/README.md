# W4 · WeAreHeadless site standard — evidence

**Date:** 18 December 2026 (local only). **Verdict:** the Costa Atlas front now
follows `/home/admin/headless-platform/docs/SITE-STANDARD.md`: theme, design,
header/footer menus and the site's pages are code in this repository, the CMS is
read for collections only, `siteStandard: 1` is declared, and the platform's
collection route manifest is declared in `front/front-routes.json`. Existing
Atlas routes, visuals and W1–W3 behaviour are unchanged.

Nothing here was deployed, uploaded or published. No platform checkout was
edited; the platform was read through `git show`/`ls-tree` and a scratch clone.
The real-device W4 acceptance is **not** part of this evidence and remains open.

## What moved into code

| File | Role |
| --- | --- |
| `front/src/site/config.ts` (new) | Site-owned configuration: theme (`design: "atlas"`, `motion: "calm"`), global CSS/head/body code (empty, as shipped), and the four menus (primary Index + three footer columns) with the labels and links Atlas already displayed. URLs are written once, unprefixed and canonical; `Shell.astro` localizes them per request. |
| `front/src/site/pages/index.ts` (new) | The generic code-page contract (`CodePage`, `SITE_PAGES`, `pageOf`). `SITE_PAGES` is empty: every public Atlas page is drawn by `front/src/designs/atlas/pages/`, and adding `/contact` or `/pricing` would create public routes that do not exist. |
| `front/src/utils/theme.ts` | Theme comes from `SITE_CONFIG.theme`; the CMS `theme` entry is no longer read. |
| `front/src/utils/code.ts` | Global CSS/head/body come from `SITE_CONFIG.code`; the CMS `code` entry is no longer read. |
| `front/src/layouts/Base.astro` | Menus come from `SITE_CONFIG.menus`; site settings (title, locales) are read once from the CMS as the template does. |
| `front/src/designs/index.ts` | Design-pack glob and `packOf` removed; the design comes from `SITE_CONFIG.theme.design`. |
| `front/src/pages/index.astro`, `front/src/pages/[...path].astro`, `front/src/components/PageView.astro`, `front/src/pages/home.astro` | Home renders the design page, then `pageOf("home")`; the catch-all resolves design route → code page → true 404, never a CMS page lookup, and keeps synthetic SEO entries and locale alternates. |
| `front/package.json` | `siteStandard: 1` added; `contentContract: "content-v2"` unchanged. |
| `front/astro.config.mjs` | `buildDeclarations()` writes `dist/content-contract.txt` and `dist/site-standard.txt` (deleting the latter when undeclared); `frontRoutes()` validates the collection route manifest. |
| `front/front-routes.json` | 14 bilingual routes unchanged, plus the reserved `collections` object. |
| `front/src/utils/sitemap.ts` | Collection sitemap patterns mirror the `collections` declaration in `front/front-routes.json` (site-relative, unprefixed); the comment names the file the engine reads so the two stay in sync. |

## Collection route manifest

```json
"collections": {
  "listings": { "en": "/listings/{slug}", "es": "/listings/{slug}" },
  "places":   { "en": "/towns/{slug}",    "es": "/towns/{slug}" }
}
```

The platform defines this slot in engine `c5de73358430`; local platform commit
`4ae2664` ("List front-declared collection sitemaps") carries
`site/src/lib/front-routes.ts` + `sitemap-i18n.ts`, which parse it and prefer it
over the CMS `url_pattern`.

**Why the patterns are unprefixed.** The engine derives `/es/...` from the site's
locales and takes alternates from translation groups. Writing `/es/listings/{slug}`
would double the prefix. `front/astro.config.mjs` therefore refuses a pattern
whose first segment is a locale:

```
[astro] Unable to load your Astro config

front-routes.json collections.listings pattern for "es" starts with a locale prefix:
"/es/listings/{slug}" (write it unprefixed, e.g. /listings/{slug})
    at frontRoutes (.../astro.config.mjs:171:12)
```

That failure was reproduced in the scratch clone against a deliberately bad
manifest and the good manifest restored; the build log then reports
`(14 routes, 2 collections)`.

The engine's own parser was run against the emitted manifest
(`node --experimental-strip-types`):

```
parsed version 1 routes 14 collections listings,places
listings declared {"en":"/listings/{slug}","es":"/listings/{slug}"} en-> /listings/{slug} es-> /listings/{slug}
places declared {"en":"/towns/{slug}","es":"/towns/{slug}"} en-> /towns/{slug} es-> /towns/{slug}
```

The same parser refuses a slug-less pattern (`/listings`) and a site-unrelative
one (`listings/{slug}`). Its check is deliberately loose about `/es/...`; the
front config is the guard for that case.

## Build and declarations

`front` build (Astro server output, Cloudflare adapter):

```
[atlas-world-v4-package] verified package 6bb455d71901 (137 files, 36649356 bytes)
[atlas-plates-package]  verified plate package f0a06e909cee (1536 files, 38723422 bytes)
[wh-build-declarations] content contract content-v2 written to dist/content-contract.txt
[wh-build-declarations] site standard 1 written to dist/site-standard.txt
[wh-front-routes] front routes manifest written to dist/client/_front/front-routes.json (14 routes, 2 collections)
[build] Complete!
```

A front-only scratch clone (copy of `front/` with `node_modules`, no platform,
no dev server) built twice — before and after the collections addition — both
exit 0, with the same declarations and 2 collections. Building the real front
while the dev server was up re-optimizes the shared `node_modules/.vite` and
breaks the running dev server's prebundled dep hashes, so the scratch clone is
the repeatable build proof.

## No CMS page, theme, code, menu or pack reads

`grep` over `front/src` (outside the released `src/kit`):

```
== all getEmDashEntry calls outside kit ==
src/pages/products/[slug].astro:11: ... getEmDashEntry("products" ...)
src/pages/blog/[slug].astro:11:     ... getEmDashEntry("posts" ...)

== getEmDashEntry("pages" | "theme" | "code") ==
(none)
== getMenuWithCacheHint / getMenu() ==
src/kit/emdash.ts:114 (definition only; no caller outside kit)
== design pack glob / packOf ==
(none)
```

The only CMS entry reads left are collection detail routes. `dist/` contains no
such call either.

## Dev CMS mirror still collections-only

The dev content mirror (`:4390`, the stand-in for the CMS in dev) serves the
collections and nothing else — which is why the front now works without the
other entries:

```
listings       success True total 286
places         success True total 14
signals        success True total 272
datasets       success True total 0
pages          success True total 0
theme          success True total 0
code           success True total 0
menus          success True total 0
site_settings  success True total 0
```

Dev stack health at the same time (preview proxy `:4348` → Astro dev `:4349`):

```
http://127.0.0.1:4349/            -> 200
http://127.0.0.1:4349/map         -> 200
http://127.0.0.1:4348/            -> 200
http://127.0.0.1:4348/es/map      -> 200
http://127.0.0.1:4348/listings/muwan -> 200
http://127.0.0.1:4348/towns/tulum -> 200
```

## Suite results

| Check | Result |
| --- | --- |
| `verify-atlas-w2-ssr` | **61/61** (`ssr.json`) |
| `verify-atlas-w2-journey` | **78/78** (`journey.json`, Chromium headless + SwiftShader software) |
| `verify-atlas-w3-http` (`ATLAS_SITE_ORIGIN=http://127.0.0.1:4349`) | **164/164** (`w3-http.txt`) |
| `verify-atlas-w3-history` | **40/40** (`browser/history`) |
| `verify-atlas-w3-responsive` | **406/406** (`browser/responsive`; desktop 1280×800, 390×844, 320×568, 568×320, landscape) |
| `verify-atlas-w3-opening` | **74/74** (`browser/opening`) |
| `verify-atlas-w3-recovery` | **27/27** (`browser/recovery`) |
| enquiry verifier | **109/109**, 19 local requests, 0 external attempts (`browser/enquiry`) |
| `test-atlas-content-v2-reader` | **84 assertions** |
| `test-atlas-explore-model` | **481 assertions** |
| `test-atlas-world-v4-opening` | **203 assertions** |
| `test-atlas-world-v4-recovery` | **62 assertions** |

`ATLAS_SITE_ORIGIN=http://127.0.0.1:4349` is required for the HTTP verifier: the
`:4348` preview proxy rewrites generated absolute `loc` URLs to its own origin
without the port, which fails 4 sitemap/robots comparisons. Pointing the
verifier at the Astro dev origin checks the real absolute URLs.

The browser verifiers re-ran from scratch against the repaired dev stack after a
stale `.vite` re-optimization pass had broken `:4349`/`:4348`. Every result above
is from that clean run (all five processes exit 0, `04:46–04:58Z`). Screenshots
and opening films stay in the scratch evidence root
(`/home/admin/.cache/opencode-tmp/atlas-w4-run/w3browser/`); only the structured
reports are committed here.

## Release packaging and size

The platform's own gate was run from a platform scratch clone
(`platform-clone`, HEAD `4ae2664`, `node_modules` symlinked) with its
unprivileged `pack-front.mjs --no-source` against the built front. It runs
`packageFront`'s site-standard and forbidden-CMS-read gates:

```
packaged .../pack-out
front 69b8eaaacde8: 34 modules, 1769 assets
contract content-v2 (read from .../dist/content-contract.txt, not supplied by a caller)
no source (--no-source): this artifact names no revision, so it can be tested but never stored for a site or promoted
FRONT=69b8eaaacde8
```

`69b8eaaacde8` is the artifact id of the tree this evidence describes.

Whole-front JSON body estimate (base64, from the same artifact):

| Part | Raw / gz | Encoded |
| --- | --- | --- |
| 1740 assets | 83,842,584 B | 111,790,112 B |
| `modules.json.gz` | 693,995 B | 925,328 B |
| envelope + manifest | — | ~2,048 B |
| **Total** | | **112,717,488 B** |

The site-standard migration is source-only (tens of KB of client code). The size
is dominated by the same-site world package `6bb455d71901` (137 files,
36,649,356 B) and the plate package `f0a06e909cee` (1536 files, 38,723,422 B);
`front/public/_front/` is generated from tracked `front/vendor/atlas-plates/` and
is gitignored. This is still one-request transitional packaging, and step 10b is
where it is meant to be fixed.

## Not claimed / gaps

- **Real full-screen phone (iOS Safari) and desktop acceptance** — open W4 gate,
  unchanged by this migration. Every browser check here is Chromium headless
  with SwiftShader software WebGL.
- **Managed engine/D1** — not exercised. Proof runs through the dev shim over the
  local projection plus the published-shape fixture; `SITE_STANDARD_REQUIRED` is
  still `false` upstream, so the platform records the declaration without
  enforcing it yet.
- **Step 10b / step 11** — pending; the collection manifest has only been parsed
  by the engine parser and sitemap logic, not shipped in a release.
- `SITE_PAGES` is intentionally empty. Atlas has no `/contact` or `/pricing`
  route; creating them would fabricate content and change the counted route
  surface.
- `npx astro check` reports 1157 pre-existing errors/warnings in untouched
  files; none are in the files changed here.

## Reproduce

```bash
# from the repository root
cd front
node ../scripts/verify-atlas-w2-ssr.mjs http://127.0.0.1:4348
ATLAS_SITE_ORIGIN=http://127.0.0.1:4349 node ../scripts/verify-atlas-w3-http.mjs http://127.0.0.1:4348
node ../scripts/verify-atlas-w2-journey.mjs http://127.0.0.1:4348
node ../scripts/test-atlas-content-v2-reader.mjs
node ../scripts/test-atlas-explore-model.mjs
node ../scripts/test-atlas-world-v4-opening.mjs
node ../scripts/test-atlas-world-v4-recovery.mjs
```

The browser verifiers need a running dev stack (`:4349` Astro dev with the
`atlas.dev.config.mjs` shim, `:4348` preview proxy, `:4390` content mirror) and
`PLAYWRIGHT_REQUIRE_FROM` + `ATLAS_EVIDENCE_ROOT` set. Packaging requires a
platform checkout; it was run from a scratch clone, never the shared one.
