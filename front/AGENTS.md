# Site front template

This directory is the front template for every weareheadless platform site. It follows the site
standard (SITE-STANDARD.md in the platform repository at
`weareheadless/headless-platform` under `docs/`).

- Page copy and design are code, in the site repository: `src/site/pages/` holds each page's own
  copy and sections, `src/site/config.ts` holds theme tokens, navigation labels and site code.
- All page images live in the CMS media library and are referenced by media id; only the logo
  and favicon may remain front assets.
- The CMS holds collections (`products`, `posts`, `faqs`, `testimonials`, `listings`, `places`,
  `signals`, `datasets`), `site_settings` and form plumbing only — never `pages`, `theme` or
  `code` entries.
- Use the front kit (`src/kit`: `emdash`, `media`, `collections`, `locales`, `resolve`,
  `collection-fields.json`); never read page copy, theme or code from the CMS. Packaging refuses a
  front that does, and the webmaster CMS tools refuse to write them. `src/kit/collection-fields.json`
  is generated from the platform seed; sync it with the kit rather than hand-editing it.
- Publishing is preview, then the owner's press; an agent never publishes CMS entries.
