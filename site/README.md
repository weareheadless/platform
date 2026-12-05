# site — the template every hosted site runs

Astro + EmDash on Cloudflare Workers, D1 and R2. **Built once, uploaded per site.** Each site is
a normal Worker named `wh-site-<siteId>` with its own D1 database and R2 bucket; nothing else
differs between sites. See `docs/ROADMAP.md` at the repository root.

- **Design is content.** Pages are lists of blocks (hero, features, text and photo, pricing,
  FAQ, testimonials, logos, stats, CTA, contact). The look is the `theme` collection's `site`
  entry: colours, font pairing, corners (`src/utils/theme.ts`). Both have drafts and preview
  links, so a change never needs a build.
- **Sign-in comes from app.weareheadless.com** (`src/auth/`): an ES256 token for one site
  (audience = `SITE_ID`), in the `x-weareheadless-auth` header for API calls or the `wh_auth`
  cookie set by `/wh-sso` for the admin. The first identity on a fresh site becomes its admin.
  The private key lives only with the platform (`/home/admin/.platform-site-signing-key.json`
  on the operator box).
- **Sessions** use the site's own R2 bucket (`src/session-driver.ts`), so a site needs no KV.

## Releases and new sites

Sites are created by the app (Website → Create my site) through the Cloudflare API, with no
wrangler: `packages/sites`. After changing the template:

```bash
cd site && npm run build && cd ..
node packages/sites/scripts/release.mjs        # stores the build in R2 (wh-site-releases), makes empty.sql, promotes it
PLATFORM_SIGNING_KEY_FILE=... node packages/sites/scripts/update-sites.mjs   # uploads it to every site, then adds new collections, fields and section types
node packages/sites/scripts/create-site.mjs <siteId> "<title>" --delete   # timed creation on a disposable site
```

A new site imports the release's empty database instead of migrating on its first request
(~1 s instead of ~25 s). Existing sites catch up through `/wh-schema-sync` after each upload: additive only (new collections with their starting entries, new fields, new section types and allowed-section lists), never touching what the owner made. Measured: about 19-20 s from nothing to a signed-in site with its MCP token.

## Commands

```bash
npm install
npm run build                                   # once, for every site
node scripts/deploy-site.mjs <siteId> --url https://wh-site-<siteId>.weareheadless.workers.dev
PLATFORM_SIGNING_KEY_FILE=... node scripts/proof.mjs <siteId> --setup   # setup, sign in, draft, publish, timings
PLATFORM_SIGNING_KEY_FILE=... node scripts/proof-2.mjs <siteId>         # theme draft, MCP token, single sign-on
```

Needs `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` (D1, R2 and Workers edit). Node ≥ 22.16.

`AGENTS.md` is EmDash's own guide for coding agents working on this template.
