# Front template

The front is the owner's public site: an Astro app built once per front version and never
rebuilt by an engine release (`front/package.json:6`, `packages/sites/src/release.ts`). Every
`front/src/pages/**` file is a route; the table is generated from the files themselves.

<!-- docs:routes front -->
| Method | Path | Handler |
| --- | --- | --- |
| `GET` | `/` | [`front/src/pages/index.astro:1`](../../../front/src/pages/index.astro#L1) |
| `GET` | `/:slug` | [`front/src/pages/[slug].astro:1`](../../../front/src/pages/[slug].astro#L1) |
| `GET` | `/404` | [`front/src/pages/404.astro:1`](../../../front/src/pages/404.astro#L1) |
| `GET` | `/blog` | [`front/src/pages/blog/index.astro:1`](../../../front/src/pages/blog/index.astro#L1) |
| `GET` | `/blog/:slug` | [`front/src/pages/blog/[slug].astro:1`](../../../front/src/pages/blog/[slug].astro#L1) |
| `GET` | `/home` | [`front/src/pages/home.astro:1`](../../../front/src/pages/home.astro#L1) |
| `GET` | `/products` | [`front/src/pages/products/index.astro:1`](../../../front/src/pages/products/index.astro#L1) |
| `GET` | `/products/:slug` | [`front/src/pages/products/[slug].astro:1`](../../../front/src/pages/products/[slug].astro#L1) |
<!-- /docs:routes -->

## How the front reads content

The front has one door to the CMS: `front/src/kit/engine.ts:1`. The build's content contract
comes from `contentContract` in `front/package.json` and is compiled in as
`__WH_CONTENT_CONTRACT__` by `front/astro.config.mjs`; a `content-v1` build calls
`/wh-content-v1`, a `content-v2` build calls `/wh-content-v2`, in process through the handle the
composed Worker attaches (see [engine.md](engine.md)). There is no network call and no runtime
flag: changing the contract means rebuilding the front.

`siteOnce()` (`front/src/kit/engine.ts:56`) reads the site's settings once per request and shares
the answer. It asks for no menus: a standard front's navigation is its own code (`SITE_CONFIG`),
not a CMS menu, per `docs/SITE-STANDARD.md` rule 2.

## What each page is

| Route | Behaviour |
| --- | --- |
| `/` | Home page from the CMS `home` entry; title falls back to the site title. `front/src/pages/index.astro` |
| `/:slug` | A CMS page by slug; unknown or undecodable slugs rewrite to `/404`. `front/src/pages/[slug].astro` |
| `/blog` | Lists the `posts` collection; rewrites to `/404` when the collection is empty. `front/src/pages/blog/index.astro` |
| `/blog/:slug` | One post; a known design renders it, otherwise the default post layout. `front/src/pages/blog/[slug].astro` |
| `/products` | Lists the `products` collection; rewrites to `/404` when empty. `front/src/pages/products/index.astro` |
| `/products/:slug` | One product; design-selected layout like a post. `front/src/pages/products/[slug].astro` |
| `/home` | Permanent (301) redirect to `/`, keeping the query string so signed preview links still work. `front/src/pages/home.astro:3` |
| `/404` | The not-found page. `front/src/pages/404.astro` |

The collection pages are the default template's own choice, not a contract of the platform: an
owner's front may serve `places`, `towns` or any other collection from its own code, and declare
the URL shape in `front-routes.json` so the engine's sitemaps can list it; a collection may also
declare `require` field slugs that must be non-null before its URL exists, which the engine
applies to the collection sitemap and sitemap index (`front/astro.config.mjs`, `front/scripts/front-routes-manifest.mjs`).

## Build declarations

`front/astro.config.mjs` writes two files into the build root:

- `dist/content-contract.txt` — the declared contract. `packages/sites` stores a build only when
  this file exists and names the contract the engine serves.
- `dist/site-standard.txt` — the declared `siteStandard`, when the package declares one. The
  template declares `contentContract: "content-v1"`, `siteStandard: 1`.

`front-routes.json` at the front root, when present, is copied to `/_front/front-routes.json` so
the engine's sitemap can read the front's own pages and collection declarations at request time.
Its validator lives in `front/scripts/front-routes-manifest.mjs`: a collection's `require` list is
checked at build time against the front kit's `src/kit/collection-fields.json` (an unknown field
or non-list fails the build), and the list is emitted alongside the locale patterns.
`front/src/kit/collection-fields.json` is generated from the platform's `site/seed/base.json` by
`site/scripts/build-collection-fields.mjs` (`npm run kit:fields`), so a tenant front repository
builds without a sibling `site/seed/`. A tenant repository receives the file with the rest of
`src/kit/` when its kit is resynced from the platform; it is not generated in place there. The
template checkout has no such file; the route table above is discovered from `front/src/pages/**`
either way. What the standard asks of a site is in [../site-standard.md](../site-standard.md).
