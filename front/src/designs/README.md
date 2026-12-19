# Designs

A design is one folder, `src/designs/<id>/`, that a new site can be built with. Nothing outside
the folder names a design: designs are added and changed independently, and every site runs the
same template, so one release still updates every site. `atelier/` is the reference: read it
first, then make something that looks and moves nothing like it.

## What a design is for

A non-technical owner describes their business, picks a design, and within seconds has a site
that already looks finished and expensive. The AI (DeepSeek) then rewrites the words and swaps
every photo for their business, following the design's `recipe.md`. So a design is judged on:

- **Wow in the first five seconds**: a distinctive layout, real typographic craft, and at least
  one signature effect nobody else's site has (WebGL, GSAP ScrollTrigger, canvas…).
- **Details**: contrast (WCAG AA for all text, also over photos), clear calls to action, a
  designed contact section (email, phone, address, hours: each disappears when empty), a real
  footer, a phone layout that is designed, not just stacked.
- **Robustness**: any text the AI writes must fit (long names, short headlines, missing photos,
  empty collections), and the page must be complete without JavaScript.

## The folder

| File | What it holds |
| --- | --- |
| `design.json` | `name`, `tagline`, `bestFor` (kinds of business), `ecommerce`, `fontVars` `{body, display}`, `fonts` (Google Fonts: `name`, `cssVariable`, `weights`, `styles`, `fallbacks`), `pages` |
| `blocks.json` | Its section types. Each `slug` is `<id>_<name>`; each has `label`, `description` (the AI reads it), `versions[0].fields`. Every section has an `anchor_id` string field. |
| `blocks/<Name>.astro` | One component per section type: `blocks/Hero.astro` renders `<id>_hero`, `blocks/ProductRail.astro` renders `<id>_product_rail`. Props: `{ value }` (the section's fields). |
| `Shell.astro` | Header, menu, `<main id="main">` with a `<slot />`, footer. Props: `ShellProps` (see `index.ts`): site title, tagline, logo, `nav`, `buttons` (menu items with class "button"), `footerColumns`, `year`, `path`. Menu items and footer columns arrive already filtered: a link whose URL is a contact scheme without its value (`tel:` with no number, `mailto:` with no address, `wa.me` with no number) or empty/`#` is dropped, and a column left with none is gone, heading included. The filter is `linkableItems`/`linkableColumns` in `src/kit/menu.ts`; never re-decide it from a label. |
| `Product.astro` | (e-commerce designs) the product page. Props `{ entry }`. |
| `Post.astro` | (optional) the blog post page. Props `{ entry }`. |
| `design.css` | All its CSS. Injected inline only on sites using this design. |
| `motion.ts` | `export default async function () {}`: its effects, loaded after first paint, only on sites using it. |
| `site/` | Its starter: the design's own page copy, theme and menus as code (`config.ts`, `pages/*.ts`), exactly the `src/site/` tree a site built on this design has. The first build copies it into `src/site/`. |
| `recipe.md` | The creative brief the AI follows: voice, palettes, slot by slot, never. |

### Field types (blocks.json)

`string`, `text` (multi-line), `image`, `url`, `integer`, `boolean`, `select` (top-level select
fields take `"validation": {"options": [...]}`; inside a repeater, sub-fields take `"options": [...]`),
`repeater` (`"validation": {"minItems", "maxItems", "subFields": [...]}`), `portableText`.
Keep fields few and named for owners ("Button text", "Headline (3 to 7 words)").

### Content from collections (headless)

Lists come from the content manager, never from a section's own fields:
`import { entriesOf } from "../../../utils/collections"` then `await entriesOf("products" | "posts" | "faqs" | "testimonials", limit?)`
returns `[{ id, data }]` (published, newest first; `id` is the slug for links: `/products/<id>`, `/blog/<id>`).

- products: `title`, `summary`, `price` (text as the owner writes it), `compare_at`, `badge`,
  `buy_url` (a Stripe Payment Link: the Buy button), `buy_label`, `image`, `image_2`, `body` (portable text)
- posts: `title`, `excerpt`, `cover`, `body`
- faqs: `title` (the question), `answer` (text; split paragraphs with `toParagraphs` from `../../../utils/text`)
- testimonials: `title` (name), `quote`, `detail`

A section with an empty collection renders nothing. A Buy button uses `buy_url`; without it, it
says "Ask about this" and links to the contact section. Images: `import { Image } from "emdash/ui"`,
`<Image image={value.image} alt=... width= height= sizes= />` (Unsplash, sized by the CDN).

## Rules

- **Scope everything.** Every selector starts with `html[data-design="<id>"]` or a class prefixed
  with a 2-letter code of the design (`at-` for atelier). Element resets go in `:where()` so they
  weigh nothing: `:where(html[data-design="x"]) :where(a) { color: inherit }`. The template's own
  base styles are in a CSS layer; unlayered design CSS wins over them.
- **Colours** come from the theme when the owner sets them: `var(--t-brand, <default>)`,
  `--t-on-brand`, `--t-accent`, `--t-bg`, `--t-surface`, `--t-text`. Offer 3 or 4 named palettes in
  the recipe instead of letting the AI invent colours.
- **Fonts**: declared in `design.json`; use `var(<cssVariable>)`. No Inter, Roboto, Arial, Open
  Sans. Two families at most.
- **Page title**: a section that carries the page's `<h1>` must be named `<id>_..._hero` or
  `<id>_shop` (otherwise the template adds its own heading). One `<h1>` per page.
- **Motion**: use `../_shared/motion-kit` (`gsapKit`, `smoothScroll`, `splitWords`, `reducedMotion`)
  and `../_shared/liquid` if useful; you may add new files to `_shared/` but don't change existing
  ones. Animate transform, opacity, clip-path, WebGL/canvas only. With `prefers-reduced-motion`,
  nothing moves. Never hide content with CSS waiting for JS; set start states from JS.
  No layout change above the fold after load (CLS 0). The hero's photo is a real `<img>`
  (`loading="eager"`, `fetchpriority="high"`): it is the page's LCP. GSAP and Lenis are installed;
  add no other runtime library (write raw WebGL/canvas instead of three.js).
- **Pinning**: pinned sections work (their parent is a plain block). Use `gsap.matchMedia` to pin
  on desktop only when it helps.
- **The starter (`site/`)** is the design's own site, as code: `config.ts` with its theme
  (`design`, `wordmark`, `font_pairing`, `corners`, `flat_panels`, `motion`), `code` and `menus`
  (`primary` with one item for the header CTA, `footer_product`, `footer_company`,
  `footer_support`), and `pages/` with one module per page plus `pages/index.ts` naming each slug.
  The slugs it maps must be exactly the `pages` in `design.json` (the every-design test enforces
  this). Two pages are enough: home and shop/contact.
- **Starter content is CMS-free.** The starter writes no collections, forms or settings: the CMS
  starts empty and the owner fills it. Never ship sample products, posts or reviews as entries;
  an e-commerce design's starter shows its product rail empty and a section with an empty
  collection renders nothing.
- **Starter images** are the demo site's own media ids, kept only so the design can be seen
  filled. The first build drops every image field (`src/site` must name no media the new site
  does not have), so a starter works with all of them removed.

## Try it

    # The live demo is the site built from weareheadless/demo-<id>-site, whose src/site/ is this
    # folder's site/ copied as-is: change the copy there and publish that demo site.
    node /home/admin/shot/design-shots.mjs <id> / /shop /products/<slug>   # screenshots, desktop and phone; prints errors and overflow

Then open the screenshots and fix what you see. Never run `release.mjs` without `--no-promote`
and never run `update-sites.mjs` without `--release`: customer sites must not change.
