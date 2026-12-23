# The site standard

This is the canonical definition of what a weareheadless site is: the detail of rule 8 in
[`ARCHITECTURE.md`](ARCHITECTURE.md), which holds the rules. Every template, migration, agent
instruction and check follows it. If code or any document other than ARCHITECTURE disagrees, this
document wins and the other one is wrong.

## In one picture: a website builder, made headless

In a website builder you open a page and type text onto it, drop pictures on it, and arrange
sections. Separately, a database holds the things the site lists (products, articles), and the
pages display them.

A weareheadless site is the same thing, made headless:

| In a website builder | On weareheadless |
| --- | --- |
| Typing text on a page, arranging sections, styling | **The front's code** in the site repository (components with their own copy). The AI edits it. You see it in preview, and your press publishes it. |
| Uploading a picture and placing it | **The CMS media library** (upload). The front references the image by its media id. The AI places it in code. |
| The database of things the site lists | **The CMS collections**: articles/posts, products, listings (and places, signals, datasets), FAQs, testimonials. Edited live, with no release. |
| Forms and their submissions | Platform plumbing: `contact_forms`, `submissions`, `/api/forms/<slug>`, `/booking/<id>` |
| Site name, languages, owner email | `site_settings` |

## Rules
1. **Page copy is code.** Headings, sections, the text of the home, about and service pages, and
   navigation labels live in the front's components. There is no CMS field, entry or collection
   for page text.
2. **Design is code.** Layout, styles, theme tokens, fonts, and head HTML/CSS are in the repository.
   There is no CMS collection for design or code.
3. **All images are in the media library.** That includes page images (hero, photos,
   backgrounds), so the owner can upload an image and ask for it to be used. Only the logo and
   favicon may stay as front assets.
4. **The CMS is a database of collections**, the list above and nothing else. A site with no
   collections is purely headless: code plus its media library.
5. **Collections are live data** (ARCHITECTURE rule 8). Publishing an entry in the CMS puts it live.
   Code goes live only through preview and the owner's press (rule 7). Agents never publish CMS
   entries: their writes are drafts.
6. **One schema for every site** (`site/seed/base.json`): collection types only, the same for every
   tenant, empty where unused.

## Enforcement (a deviation is refused, not discussed)
- **Schema test:** `site/seed/base.json` may contain only collection types from the allowlist in
  this document; a page-copy or design/code collection fails the test.
- **Front check:** front packaging refuses a front that reads page copy from the CMS (for example
  `getEmDashEntry("pages", …)`, or a `theme`/`code` entry). While any live platform site still
  serves a non-standard front — including migrated sites whose branch waits for the owner's
  press — this refusal applies only to builds that declare `siteStandard: 1`;
  `SITE_STANDARD_REQUIRED` in `packages/sites/src/front-artifact.ts` is set to true only once no
  live platform site runs a non-standard front. As of 2026-12-23, weareheadless.com and split-b
  run standard fronts (the five demo sites' Cloudflare resources were removed that day; their
  repositories remain); astridrincon, inmersion, superincompetence and oceanicvibes still run
  legacy fronts until their owners press.
- **Agent tools:** the webmaster's CMS tools refuse to create page-text, design or code entries.
  Page edits are code edits.
- **Template:** the front that new sites get (`front/`) follows this standard, and first build writes
  code, not CMS pages.
- **Instructions:** every site repository's `AGENTS.md`, the template, and the webmaster prompt link
  here.

## Collection URLs are front code

A collection's public URL shape belongs to the front that serves those pages, not to the CMS
fields. The front declares it in `front-routes.json`, beside its hand-written pages:

```json
{
  "version": 1,
  "routes": [{ "path": "/" }],
  "collections": {
    "listings": { "en": "/listings/{slug}", "es": "/listings/{slug}", "require": ["cover"] },
    "places": { "en": "/towns/{slug}", "es": "/towns/{slug}" }
  }
}
```

A pattern is site-relative, has a `{slug}` placeholder, and never carries a locale prefix: the
engine adds `/<locale>` for non-default locales, so a localized route path is written as the
locale's own segment (`"es": "/propiedades/{slug}"`). The engine's `/sitemap.xml` lists a declared
collection and builds its entry URLs from the declaration before the CMS `url_pattern`; a
collection the CMS keeps `routable: false` is listed because of the declaration alone.

A collection may also declare `require`, a list of field slugs that must be non-null for a row's
URL to exist (for example a listing without a `cover` has no page). The engine applies it to the
collection sitemap and sitemap index, never to content-v2 reads; the front must apply the same
rule to its own collection routes. The front build validates `require` against the front kit's
`src/kit/collection-fields.json` at build time; the file is generated from `site/seed/base.json`
by `npm run kit:fields` and guarded against drift by `site/tests/collection-fields.test.cjs`.

The declaration is a statement, not a build check of the front's routes: keep it in sync with the
routes the front actually serves (a design's catch-all route or an Astro page). A manifest without
`collections`, or a collection without `require`, changes nothing and keeps byte-identical
sitemaps.

## Migrating an existing site
A migration is done only when the site is on the standard front, following this document, **and**
passes `parity.mjs --gate switch` against the old site.
