# Site standard

`docs/SITE-STANDARD.md` is the normative definition; this page is the developer's index to what
enforces it. A build declares the standard it follows with `siteStandard` in `front/package.json`;
the current version is `1` (`packages/sites/src/front-artifact.ts:47`) and the default template
declares it.

## What a standard site is

- **Page copy is code.** Headings, section text and navigation labels live in front components.
  There is no CMS field or collection for page text.
- **Design is code.** Layout, styles, theme tokens, fonts and head HTML/CSS live in the repository.
- **All images are in the media library.** Only the logo and favicon may stay as front assets.
- **The CMS is a database of collections**: articles, products, listings (and places, signals,
  datasets), FAQs, testimonials, plus `site_settings`. One schema for every site
  (`site/seed/base.json`); empty collections are not created.
- **Collections are live data.** Publishing an entry puts it live with no release. Code goes live
  only through preview and the owner's press. Agent writes to collections are drafts.
- **Collection URLs are front code.** A front declares its own pages and collection URL shapes in
  `front-routes.json`; a pattern is site-relative, has `{slug}`, and carries no locale prefix. The
  engine's `/sitemap.xml` uses the declaration before the CMS `url_pattern`; a collection's
  optional `require` list of field slugs filters its sitemap rows and sitemap index (never the
  content-v2 reads), and the front applies the same rule to its own routes. `require` slugs are
  validated at build time against the front kit's `src/kit/collection-fields.json`, generated from
  `site/seed/base.json` (`site/src/lib/sitemap-i18n.ts`, `site/src/lib/front-routes.ts`,
  `front/scripts/front-routes-manifest.mjs`, `site/scripts/build-collection-fields.mjs`).

## Where it is enforced

| Check | Code |
| --- | --- |
| Front build refuses a front that reads page copy, design or code from the CMS | `packages/sites/src/front-artifact.ts:356` (`findForbiddenCmsReads`) |
| A build must declare a contract; `siteStandard` is copied into `dist/site-standard.txt` | `front/astro.config.mjs:17` |
| Packaging refuses a build whose declaration disagrees with the caller | `packages/sites/src/front-artifact.ts:331` |
| Schema contains only allowlisted collection types | `site/seed/base.json` and its test |
| Agent CMS tools refuse page-text, design or code entries | `apps/web/src/lib/agent.ts` tool set |
| Template follows the standard | `front/` |
| `front-routes.json` `require` fields exist in the collection schema | `front/scripts/front-routes-manifest.mjs`, `front/astro.config.mjs`, `front/src/kit/collection-fields.json` |
| Kit collection fields match `site/seed/base.json` | `site/tests/collection-fields.test.cjs` (`npm run kit:fields` regenerates) |

The refusal is staged: `SITE_STANDARD_REQUIRED` is `false`
(`packages/sites/src/front-artifact.ts:46`) so a live site whose owner has not pressed yet can still
be published. The check applies immediately to any build that declares `siteStandard: 1`. Do not
turn the flag on in a tenant-specific way; it becomes `true` when no live platform site runs a
non-standard front.

## Content contract

A front declares `contentContract` in `front/package.json`; the template declares `content-v1`.
The build writes `dist/content-contract.txt` (`front/astro.config.mjs:36`) and packaging reads it.
The engine serves the matching endpoints:

| Contract | Endpoint | Code |
| --- | --- | --- |
| `content-v1` | `POST /wh-content-v1` | `site/src/pages/wh-content-v1.ts` |
| `content-v2` | `POST /wh-content-v2` | `site/src/pages/wh-content-v2.ts` |

`content-v2` is the collection-aware contract documented in `docs/CONTENT-V2.md`; `v1` remains for
sites whose front reads the older shape. The front reads its content in process, not over HTTP.

## Companion routes a site answers

| Route | Purpose | Code |
| --- | --- | --- |
| `/api/forms/:slug` | Form intake, keeps legacy URLs | `site/src/pages/api/forms/[slug].ts` |
| `/booking/:id` | Booking request page and submit | `site/src/pages/booking/[id].ts` |
| `/robots.txt`, `/sitemap.xml`, `/sitemap-front.xml`, `/sitemap-:collection.xml` | Crawler surface | `site/src/pages/` |
| `/wh-events-v1` | Owner-visible event intake | `site/src/pages/wh-events-v1.ts` |
| `/wh-schema-sync` | Schema push from the dashboard | `site/src/pages/wh-schema-sync.ts` |
| `/wh-sso` | Owner sign-in into the engine | `site/src/pages/wh-sso.ts` |

The generated route list for the engine is [api/engine.md](api/engine.md); the template's own
pages are [api/front.md](api/front.md).
