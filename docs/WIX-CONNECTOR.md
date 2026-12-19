> **Superseded (2026-12-17, ARCHITECTURE rule 7):** the preview/release path described in this document is replaced by container preview and publish; see [TENANT-FROM-ZERO.md](TENANT-FROM-ZERO.md) ("Preview and publish in the container").

# Wix Headless connector: research, design and experiment

Status: decision document. No product code was changed. No Wix app, OAuth client, token or
account was created; the only write made anywhere was one media file on susimacdonald's project,
created and then deleted (results in §7). No secret value appears in this document.

Date: 2026-12-08.

Scope: connect an **existing Wix Headless project** to the platform, so the webmaster and the
SEO autopilot can work on a site whose pages are code and whose content lives in Wix. The
strategic goal is the one the owner stated: prove the platform is provider-agnostic, with Wix
Headless as the first provider other than its own EmDash stack.

The editor-site path (an unlisted app installed on a Wix Editor site) is **not** the chosen
path. Its findings are kept as Appendix A because the button placement and the API limits there
are still true.

## 0. The short answer

Wix Headless is a genuinely different proposition from an editor site, and it fits the
platform's shape far better:

- The project is **its own Wix app**, so a backend can authenticate as the project itself with
  OAuth `client_credentials` — a 4-hour token, minted on demand, with nobody present and no
  refresh token to lose. That is exactly what the autopilot's Mon/Wed/Fri timer needs.
- The content the site renders — CMS collections, blog posts, media, site properties — is
  reachable and writable through documented REST APIs. Proven on the real site in §7.
- But **the pages themselves are code in a repository**, built and released with
  `npm run deploy` (`wix build` + `wix release`). Changing page copy or structure is a build and
  a deploy, not an API call. The platform's own rule — "we run no shell, build or deploy for any
  customer" (`docs/ROADMAP.md`) — puts that out of bounds.

So the honest claim is: **the AI can own the content and the SEO data of a Wix Headless site end
to end, and cannot own its pages without a deploy.** "Fully managed by the AI" is true for
everything the site reads from Wix, and false for everything that lives in the repo.

The exception that matters to an owner is the **header's own words** — the name beside the mark,
the line under it and the place. They are not page copy: they are on every page, and "change the
line beside my logo" is the first thing an owner asks for. Since 2026-12-09 they are rows in the
Wix collection `SiteText` (`key`, `en`, `es`), read per request by the site
(`src/lib/siteText.ts`, 60 s cache, never throws) and edited by the connector's existing CMS
tools, so that change needs no release. Everything else in the header and footer — the menu, the
phone numbers, a new page — is still code.

That is still a strong v1: connect, read the whole site, read/write CMS items, blog posts and
media, read/write per-item SEO tags, publish/unpublish content, and verify from the rendered
HTML — with one prompt loop and one tool surface shared with hosted sites.

## 1. The site to prove it on: susimacdonald

`/home/admin/susimacdonald-headless`, branch `main`, remote
`git@github.com:weareheadless/susimacdonald-headless.git`. Read: `AGENTS.md`, `README.md`,
`package.json`, `astro.config.mjs`, `wix.config.json`, `.wix/`, `.env.local` (names only),
`src/lib/{cms,seo,blog,wixPages,live}.ts`, `src/pages/**`, `scripts/{pull-listings,export-blog}.mjs`.

### Framework and deploy target

| Fact | Value | Where |
| --- | --- | --- |
| Framework | Astro 7, `output: 'server'` (on-demand rendering) | `astro.config.mjs` |
| Host | Wix-managed headless hosting, not Cloudflare | adapter `@wix/astro-wix-hosting-adapter`; integrations `@wix/astro`, `@wix/astro-pages` |
| Build | `node scripts/inject-registry.mjs && wix build` | `package.json` `build` |
| Deploy | `npm run deploy` = build + `wix release` | `package.json` `deploy`; `AGENTS.md` |
| Deploy requirements | Node 24 (pinned via `npx`), the Wix CLI, a clean tree, whole `dist/` under 20 MB | `AGENTS.md`; `astro.config.mjs` (sourcemaps off for size) |
| Deploy state | `.wix/topology.json`, `.wix/wrangler.json`, `.wix/build-metadata.json` (generated, git-ignored) | `.wix/` |
| Repo | GitHub, `weareheadless/susimacdonald-headless` | `git remote -v` |
| Preview | `wix preview` | `package.json` |

### The Wix binding

| Fact | Value |
| --- | --- |
| Headless project (site id) | `56c47f5c-d185-462a-9587-bccb201763a9` (`wix.config.json` `siteId`, `WIX_SITE_ID`) |
| Project app / headless client id | `ae2e5568-9f2d-4209-97f7-bc3114ae37a6` (`wix.config.json` `appId`; the project's built-in client) |
| Retired editor project | `878460ca-c98c-402b-8a10-862023f67cce` — no runtime code calls it (`AGENTS.md`) |
| Domain | `https://www.susimacdonald.com/` (live, 200) |

### Environment variable names (values not printed)

`WIX_API_KEY`, `WIX_SITE_ID`, `WIX_CONTACT_FORM_ID`, `CMS_SOURCE`, `WIX_PAGE_SWITCH`,
`PAYLOAD_URL`, `PAYLOAD_TOKEN`, `WIX_CLIENT_ID`, `WIX_CLIENT_SECRET`, `WIX_CLIENT_INSTANCE_ID`,
`WIX_CLIENT_PUBLIC_KEY`, `WIX_CLOUD_PROVIDER`. There is no `.env.example`; `.env.local` is
`0600` and git-ignored. The Astro env schema declares only the first six plus the two Payload
ones (`astro.config.mjs`); the `WIX_CLIENT_*` names come from the Wix toolchain.

### What is code and what is Wix

| Part of the site | Lives in | Read at |
| --- | --- | --- |
| Page routes and page copy | **Code**: `src/pages/**`, `src/components/views/*.astro` (e.g. `AboutView.astro` holds the About copy inline), `src/page-content/*.json` (city pages), `src/templates/`, `data/live/*.json` (captured page text for hybrid pages) | build time |
| Listing catalogue | **Wix CMS** `Listings` (225 items) | request time, `src/lib/cms.ts` |
| City guides | **Wix CMS** `CityGuides` (9 items) + Spanish via translation schema/content | request time |
| Blog | **Wix Blog** (141 posts and their categories) | request time |
| Media | **Wix Media Manager** (`static.wixstatic.com` URLs) | request time / build |
| Bookings, contact form | **Wix Bookings / Forms** (`WIX_CONTACT_FORM_ID`, `/api/enquiry`) | request time |
| Site name, locale, currency, timezone | **Wix site properties** | request time |
| Blog post SEO tags | **Wix SEO** (`loadSEOTagsServiceConfig`, `@wix/seo/services`) with the code's title as fallback | request time |
| Static page titles/descriptions | **Code** (constants in each view, e.g. `AboutView.astro`) | build time |
| Sitemap | Wix serves `/sitemap.xml` (an index of 3 sub-sitemaps); the site adds `/sitemaps/site.xml` (703 URLs) from code | request time |
| JSON-LD | **Code** (`src/layouts/Base.astro`) | build time |

### How it reads Wix

`src/lib/cms.ts` is the whole story: `fetch` against `https://www.wixapis.com` with
`Authorization: WIX_API_KEY` and `wix-site-id: WIX_SITE_ID`. Calls:

- `POST /wix-data/v2/items/query` — `Listings`, `CityGuides`
- `GET /translation-schema/v1/schemas/site`, `POST /translation-content/v1/contents/query` — Spanish guides
- `POST /blog/v3/posts/query` (`fieldsets: RICH_CONTENT, CONTENT_TEXT, URL`), `POST /blog/v3/categories/query`

The snapshot in `data/snapshot/` is the declared source of truth; the live read is an optional
foreground refresh with a 5-minute cache. `CMS_SOURCE` (`snapshot` | `wix` | `payload`) and
`WIX_PAGE_SWITCH` (`off` | `all`, else the per-route allowlist in `src/lib/wixPages.ts`) decide
which pages read Wix. So whether a CMS edit appears without a release depends on that variable;
the code supports both, and the default when it is unset is the snapshot.

The pull scripts (`scripts/pull-listings.mjs`, `scripts/export-blog.mjs`) read the same APIs with
the same key and write `data/snapshot/*.json`, which the next release ships. That is the
"content edit → commit → deploy" path, and it exists precisely because the live read is optional.

## 2. Auth: what a platform must hold to act on that project

Wix documents three ways a backend can act on a headless project. Only one is right here.

| Method | Who authorises | What the platform holds | Lifetime | Background-safe | Verdict |
| --- | --- | --- | --- | --- | --- |
| **Headless OAuth client** (`client_credentials`) | The project owner creates a client in **Headless Settings** and generates its secret (or runs `wix env pull`) | `client_id` + `client_secret` for that project | Token 4 h (14,400 s); mint again with the same call | **Yes** — no refresh token, no owner present | **Chosen** |
| Site-restricted API key | Account owner in the API Keys Manager, scoped to selected sites | One long-lived key + the site id per call | Until revoked | Yes | Fallback (what the site itself uses today) |
| "Sign in with Wix" (authorization code) | A Wix user | Visitor/member tokens | Short | No admin scope | Not applicable |

Wix's own words: "Client credentials are the recommended way to authorize admin operations in a
headless project"; the token response is `expires_in: 14400`; "When it expires, request a new one
with the same `client_credentials` call" (Make Admin API Calls with Client Credentials). And: "A
headless project is its own Wix app, and it can authenticate as itself" (About Admin Operations).

Two consequences the design must carry:

1. **The credential is per project, not per platform.** A headless client "belongs to exactly one
   site" (REST Authentication), and `wix.config.json`'s `appId` is that client. So connecting N
   customers means N client id/secret pairs, each stored sealed, each revocable on its own. There
   is no single platform-wide Wix credential, short of the platform creating the projects itself.
2. **The owner's one action is a paste.** There is no OAuth screen that grants a third-party
   backend admin scope over someone's headless project; the documented path is a client secret
   generated in the project's own dashboard. That is the connect screen's job (§5).

Rotation and failure: nothing expires but the token, which is re-minted. What breaks is a deleted
client, a regenerated secret (the old one stops working), or a deleted project — all surface as
401/403 on the next call and must mark the connection `blocked`, not retry forever.

If the platform ever provisions the Wix project itself (v2), it would own the client and the
owner would click nothing — but that needs a Wix account or partner account and an account-level
key, which is a different product decision (reseller, not connector).

## 3. What the AI can and cannot manage on a headless Wix site

| Operation | Supported | How | Source |
| --- | --- | --- | --- |
| Read the page list and URLs | **Yes** | `GET /sitemaps/site.xml` (703 URLs) + Wix's `/sitemap.xml` index; `GET /urls-server/v2/published-site-urls` for the site's own addresses | site; Wix: Published Site URLs |
| Read a rendered page (HTML, title, meta, JSON-LD) | **Yes** | plain HTTP GET of the live URL | experiment §7 |
| Read CMS items | **Yes** | `POST /wix-data/v2/items/query` | `src/lib/cms.ts`; Wix: Data API |
| Create / update CMS items | **Yes** | `POST /wix-data/v2/items`, `PATCH /wix-data/v2/items/{id}`; draft/publish only where the collection has the Draft Items plugin | Wix: CMS Data Items |
| Publish / unpublish CMS items | **Yes** | `POST /wix-data/v2/items/publish`, `/unpublish`; drafts via `__drafts` shadow collection | Wix: CMS draft & publish |
| Read blog posts and categories | **Yes** | `POST /blog/v3/posts/query`, `/blog/v3/categories/query` | `src/lib/cms.ts`; Wix: Blog API |
| Create / update / publish a blog post | **Yes** | Blog API draft + `UPDATE_PUBLISH` action; author `memberId` required | Wix: Blog API |
| Upload media | **Yes** | `POST /site-media/v1/files/import` or `generate-upload-url` + `PUT` | experiment §7 |
| Per-item SEO (title, description, social, canonical, structured data) | **Yes** for items Wix owns (blog posts, store products); needs Manage SEO Settings | `PATCH /promote/seo/v1/item-seo-tags/{itemType}/{itemId}` with the full tag set | Wix: Item SEO Tags; site uses `@wix/seo/services` |
| **Static page** title/description | **No** — they are constants in the Astro views | Would be a code change + deploy | `src/components/views/*.astro` |
| Page copy, sections, layout | **No** — code | Repo write + `wix build` + `wix release` | `AGENTS.md`; `package.json` |
| Create a new route/page | **No** — code | Same | `src/pages/**` |
| Sitemap | Split | Wix serves `/sitemap.xml` from registered pages; `/sitemaps/site.xml` is generated by the site from CMS at request time | `src/pages/sitemaps/site.xml.ts` |
| Publish the site | **No API** — a release, not a publish | `wix release` | `package.json` |
| Verify a change | **Yes** | GET the rendered URL; for CMS, read the item back | experiment §7 |
| Snapshot / undo | **Own writes only** | Record before/after per write in our D1 and reverse them; Wix has no site-revision API | bridge `README.md` (no site rollback) |

**Where each product operation lands:**

- *Chat webmaster editing content* — CMS items, blog posts, media. Fully supported, no deploy.
- *Chat webmaster editing a page* — not supported. The tool must say so, in the owner's words,
  rather than pretend.
- *First-build style setup* — not applicable: the site already exists and looks like itself.
- *SEO autopilot (apply an idea)* — works when the idea is a content or item-SEO change, and can
  be verified from the rendered page. It cannot apply an idea that rewrites a static page's
  paragraphs; that idea must be refused with a reason, not attempted.
- *Snapshots and undo* — only of what the connector wrote.
- *Business record* — unaffected; it is the platform's own data and the SEO lane already uses it.

**The one structural fix that would make page copy AI-owned:** move page copy out of the Astro
views into a Wix CMS collection (or a content file the platform writes and the site renders), so
a copy change is a data write, not a deploy. That is a site-side change to the template, not a
connector feature, and it is the honest prerequisite for "the AI owns the pages too". Until then,
the platform's no-deploy rule and Wix Headless's code-based pages are in direct tension, and the
rule should win.

## 4. The connector seam (provider-agnostic, not a Wix special case)

The platform today has one kind of site: EmDash, reached through a site API and MCP tools, with
per-entry publish/undo and whole-site snapshots. A second provider must implement a smaller,
explicit contract — and be allowed to say "not supported" without the caller branching.

```ts
// apps/web/src/lib/site-connector.ts
export type Provider = "emdash" | "wix-headless";

export type Capabilities = {
  pages: "read" | "none";
  pageCopy: "write" | "deploy" | "none";     // tells the prompt what to refuse
  content: ("cms" | "blog" | "media")[];
  itemSeo: boolean;                          // per-item title/description
  siteText: boolean;                         // the header's words, in the CMS
  pageSeo: boolean;                          // static page title/description
  publish: "api" | "release" | "none";
  verify: "http" | "api";
  snapshot: "provider" | "own-writes" | "none";
};

export interface SiteConnector {
  capabilities(): Capabilities;
  readPages(): Promise<PageRef[]>;                       // url, title, kind
  readPage(url: string): Promise<RenderedPage>;          // html, title, meta, jsonld
  listContent(kind: ContentKind, q?: Query): Promise<ContentItem[]>;
  getContent(kind: ContentKind, id: string): Promise<ContentItem>;
  createContent(kind: ContentKind, draft: ContentDraft): Promise<ContentItem>;
  updateContent(kind: ContentKind, id: string, patch: ContentPatch): Promise<ContentItem>;
  publishContent(kind: ContentKind, id: string): Promise<void>;   // throws Unsupported
  unpublishContent(kind: ContentKind, id: string): Promise<void>; // throws Unsupported
  uploadMedia(file: Upload): Promise<MediaRef>;
  getSeo(target: SeoTarget): Promise<SeoTags>;
  setSeo(target: SeoTarget, tags: SeoTags): Promise<void>;
  publishSite?(): Promise<void>;                          // Wix: absent (a release)
  snapshot(reason: string): Promise<SnapshotRef>;
  restore(ref: SnapshotRef): Promise<void>;
}
```

`Unsupported` is a typed error carrying the owner-facing sentence ("Wix keeps this page's text
in its code, so I can't change it from here"). The webmaster hands it to the model as a tool
result; the autopilot treats it as a refusal.

**How a site records which connector serves it.** One column plus one table, so the site row
stays the single identity everything else already keys on (`subscriptions`, `site_publishes`,
`site_snapshots`, chat, idea runs, `readSiteForPage`'s host matching):

```sql
ALTER TABLE sites ADD COLUMN provider TEXT NOT NULL DEFAULT 'emdash';
ALTER TABLE sites ADD COLUMN external_ref TEXT;   -- Wix site id (metaSiteId)

CREATE TABLE site_connections (
  site_id      TEXT PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE,
  provider     TEXT NOT NULL,
  credential   TEXT NOT NULL,      -- 'headless-client' | 'api-key'
  secret_sealed TEXT NOT NULL,     -- AES-GCM with SITE_TOKEN_KEY (as sites.mcp_token is today)
  site_ref     TEXT NOT NULL,      -- the provider's site id, for the header
  status       TEXT NOT NULL CHECK (status IN ('pending','active','blocked','revoked')),
  connected_by TEXT,
  connected_at TEXT NOT NULL,
  verified_at  TEXT,
  last_error   TEXT,
  last_error_at TEXT
);

CREATE TABLE site_writes (            -- the undo ledger, provider-neutral
  id          TEXT PRIMARY KEY,
  site_id     TEXT NOT NULL REFERENCES sites(id),
  connector   TEXT NOT NULL,
  kind        TEXT NOT NULL,         -- 'cms-item' | 'blog-post' | 'seo-tags' | 'media'
  target      TEXT NOT NULL,
  before_json TEXT,
  after_json  TEXT,
  published   INTEGER NOT NULL DEFAULT 0,
  author      TEXT,
  created_at  TEXT NOT NULL
);
```

The secret is sealed with the existing `SITE_TOKEN_KEY` helper (`apps/web/src/lib/sites.ts`
`seal`/`decryptMcpToken`), so a second provider adds no new secret-handling path. `provider` on
the row is the only switch; `connectorFor(site)` returns the implementation.

**One prompt loop, not two.** The webmaster's tools are already a `Set` (`WEBMASTER_TOOLS`), the
reader's are another (`READ_TOOLS`), and the prompt already has per-platform notes
(`packages/prompt/src/index.ts`, whose `Platform` type includes `"wix"`). So:

- `WEBMASTER_TOOLS` / `READ_TOOLS` become functions of `capabilities()` — same names where the
  semantics exist (`content_list`, `content_get`, `content_create`, `content_update`, `media_*`,
  `search`), new neutral names where they do not (`seo_get`, `seo_set`, `page_list`, `page_read`,
  `verify_url`), and absent where the provider cannot do it.
- The model is never told "you are on Wix"; it is told what it can do. The platform note in the
  prompt states the one fact it must not get wrong: page text is code on this site.
- The autopilot's `checkIdea` already reads the site before deciding; `capabilities().pageCopy`
  becomes part of the decision frame, so an idea it cannot execute is refused before a turn is
  spent.

Files in `/home/admin/headless-platform` that change:

| File | Change |
| --- | --- |
| `apps/web/src/lib/site-connector.ts` | **New** — the interface, `Capabilities`, `Unsupported`, `connectorFor(site)` |
| `apps/web/src/lib/connectors/emdash.ts` | **New** — today's `webmaster.ts`/`site-reader.ts`/`snapshots.ts`/`site-publish.ts` calls moved behind the interface, behaviour unchanged |
| `apps/web/src/lib/connectors/wix-headless.ts` | **New** — Wix REST client (token cache, data, blog, media, SEO, HTTP verify) |
| `apps/web/src/lib/sites.ts` | `provider`/`external_ref` on `SiteRow` and `SITE_COLUMNS`; `siteMcpToken` only for `emdash` |
| `apps/web/src/lib/webmaster.ts` | Tool set from `capabilities()`; publish/snapshot through the connector |
| `apps/web/src/lib/site-reader.ts` | `READ_TOOLS` from `capabilities()` |
| `apps/web/src/lib/autopilot-lane.ts` | `fleet()` includes active non-EmDash sites; refuse ideas outside capabilities |
| `apps/web/src/lib/snapshots.ts` | EmDash path unchanged; Wix path = `site_writes` range |
| `apps/web/src/app/c/[customerId]/site/connect/{page,actions}.tsx` | **New** — the connect screen (§5) |
| `apps/web/src/app/c/[customerId]/settings/page.tsx` | Connection row: provider, status, who connected it, disconnect |
| `apps/web/src/components/{your-site,workspace-context}.tsx`, `app/c/[customerId]/website/page.tsx` | The three button placements (§5) |
| `packages/prompt/src/index.ts` | Rewrite the `wix` platform note for headless (page text is code; content is data) |
| `migrations/0029_site_connections.sql` | The SQL above |
| `apps/web/wrangler.jsonc` | Nothing per tenant. A platform-wide Wix credential is **not** added — the credential is per connection |

Nothing in `packages/sites` changes: a Wix Headless site is not provisioned by us.

## 5. The customer flow, and the button

### Button placement (unchanged from the earlier research; it is still correct)

1. **Primary** — `apps/web/src/components/your-site.tsx`, the `if (!site)` branch (lines 24–34):
   the `<section className="start">` headed "Create your website" with one `Link.btn` to
   `/c/<id>/site/new`. Add a quieter `Link` "Connect a Wix site" → `/c/<id>/site/connect`. This
   is what an account with no site sees on the Website tab
   (`app/c/[customerId]/website/page.tsx` renders `<YourSite site={null} />`).
2. **Secondary** — `apps/web/src/components/workspace-context.tsx` line 65, the `context-create`
   link in the business/site dropdown rendered by `app/layout.tsx` (rail: `StudioShell` →
   `WorkspaceContext` → `SectionNav`). Add a sibling link.
3. **Contextual** — `apps/web/src/app/c/[customerId]/website/page.tsx` lines 42–47, the "This
   site is managed elsewhere" panel that existing Wix customers already see. "Open SEO
   recommendations" becomes secondary; "Connect it so we can work on it" is primary.

`components/site-switcher.tsx:82` has a duplicate create link but is not imported anywhere — dead
code; leave it alone.

### What the connect screen asks for

**Client ID + client secret for the project's headless client**, plus the site URL to confirm
which site it is. Not a "sign in with Wix" button, because there is no Wix sign-in that grants a
third-party backend admin scope over a headless project: admin access is `client_credentials`
with the project's own client (§2).

The screen explains where the two values come from, in the owner's words:

> In your Wix project: **Settings → Development & integrations → Headless Settings**. Create a
> headless client (or use the one the project already has — its client ID is the `appId` in your
> `wix.config.json`). Open it, generate a **client secret**, and paste both here. If you use the
> Wix CLI, `wix env pull` gives you the same two values as `WIX_CLIENT_ID` and
> `WIX_CLIENT_SECRET`.

Then, on submit, the platform:

1. mints a token with those credentials;
2. calls `GET /site-properties/v4/properties` and `POST /wix-data/v2/items/query` on `Listings` (or
   any collection) to prove it can read the project;
3. stores the sealed secret, `site_ref` = the project's site id, `provider = 'wix-headless'`;
4. creates the `sites` row with `url` = the site's primary URL, `status = 'ready'`, and writes
   the `wix_site` binding the app already understands (`bindings.system` already allows it);
5. shows a readiness screen: pages found (from the sitemap), collections found, blog posts found,
   and the one honest limitation — "we can change your content and page titles for posts; your
   pages' own text lives in your site's code, so we'll ask before anything that needs a deploy."

Failure states: wrong secret → "Wix didn't accept those credentials"; project not reachable →
"check the client is enabled for this project"; already connected to another customer → refused
with the site name; revoked later → `blocked`, autopilot stops, Settings shows "reconnect".

## 6. Background use, revocation, and what "publish" means here

- **Timer:** mint on demand (cache 4 h in memory per isolate, 60 s early expiry). No owner
  present, no refresh token, no rotation window. A cold start mints again.
- **Revocation:** owner clicks Disconnect → delete the sealed secret, `status = 'revoked'`. Or the
  secret is regenerated in Wix → next call 401/403 → `blocked`, surfaced, not retried. Nothing is
  deleted from the owner's record or history.
- **Publish:** a Wix Headless site has no "publish" API call — content is live when written
  (subject to the site's own 5-minute cache and `CMS_SOURCE`), and pages go live on `wix release`.
  So `publishContent` means "publish this CMS item / blog post", not "publish the site", and the
  connector must never claim otherwise. `publishSite()` is absent for this provider.
- **Verification:** GET the rendered URL and look for the change (the bridge's proven pattern),
  or read the item back from the API for data that a page may not render yet.

## 7. The experiment on susimacdonald's site

Run from `/home/admin/susimacdonald-headless` with the credentials already on this box. Nothing
was printed except counts, statuses and public page titles; no secret appeared in any output.

**Read-only, with the site's own API key** (`WIX_API_KEY` + `wix-site-id`):

| Call | Result |
| --- | --- |
| `POST /wix-data/v2/items/query` `{dataCollectionId:"Listings", limit:3}` | **200**; 3 items, e.g. `Blume`, `Aurora Towers`, `One Laguna`; 225 items in the collection |
| same, `CityGuides` | **200**; 9 items |
| `POST /blog/v3/posts/query` | **200**; 141 posts; first `Más de 190 desarrollos irregulares en Quintana Roo…` |
| `GET /site-properties/v4/properties` | **200**; `siteDisplayName`, `locale`, `language`, `paymentCurrency`, `timeZone` |
| `GET https://www.susimacdonald.com/` | **200**, 760,401 bytes, `<title>` = "Susi MacDonald \| Riviera Maya Real Estate", meta description present |

**Read-only, with the project's headless client** (`client_credentials`, no site header):

| Call | Result |
| --- | --- |
| `POST /oauth2/token` | **200**, `expires_in: 14400` |
| `Listings` query, blog query, site properties | **200** each — the client alone is enough; the site id is resolved from the client |

**Write scope, without writing anything:** `POST /wix-data/v2/items` against a collection that
does not exist (`weareheadless_probe_does_not_exist`). Both credentials answered
**404 `WDE0025: The … collection does not exist`** — i.e. the permission check passed and only
the collection was missing. Nothing could be created by that call.

**The one reversible write:** an image was imported into the Media Manager as a copy of an image
the site already uses (`POST /site-media/v1/files/import`), id `c85a8a_…~mv2.jpeg`, name
`weareheadless-connector-test.jpg.jpeg`, status `PENDING`. It was then deleted
(`POST /site-media/v1/bulk/files/delete`, id without the `~mv2` suffix). It no longer appears in
the Media Manager's active listing (first 100 by `updatedDate`), and the site fetched 200
throughout. One residual detail, reported rather than hidden: `GET /site-media/v1/files/{id}`
still answers **200** for the deleted record — Wix's deletion is asynchronous/soft, and the record
may linger in a trash state. It is unreferenced and cannot appear on a page. If it shows in the
Media Manager UI, deleting it there is the last step.

**Why not a CMS item.** Neither `Listings` nor `CityGuides` has the Draft Items plugin
(`GET /wix-data/v2/collections/{id}` → `plugins: [EDITABLE_PAGE_LINK]`), and the site's query
carries no draft filter, so a created item would be **visible to the live site** on the next
cache fill. That is not a reversible write on a live client's site, so it was not made.

**What the owner's "change the line beside my logo" needed (2026-12-09).** The header's words
were in `Header.astro`, so the assistant correctly refused: a header is on every page, and
changing it was a release. They are now rows in a native Wix collection `SiteText`
(`key`, `en`, `es`; keys `wordmark`, `tagline`, `place`), created through the project's OAuth
client and seeded with the words the site already showed, so nothing changed visually when the
site's `lib/siteText.ts` started reading them. Measured on the site's dev server: a row patched in
Wix appeared in both languages on the next request after the site's 60 s cache, and the words were
restored.

**The patch body, learned from a refusal.** `PATCH /wix-data/v2/items/{id}` with
`{ dataCollectionId, dataItem: { id, data } }` (the shape the insert call takes) is rejected:
`WDE0080: Validation failed — patch.fieldModifications has size 0`. The accepted body is
`{ dataCollectionId, patch: { fieldModifications: [{ fieldPath, action: "SET_FIELD",
setFieldOptions: { value } }] } }`; the action enum values are `SET_FIELD`, `REMOVE_FIELD`,
`INCREMENT_FIELD`, `APPEND_TO_ARRAY`, `REMOVE_FROM_ARRAY`, and each carries its options object.
Both Wix writers in the platform (`connectors/wix-headless.ts` `wixUpdate`, `wix-data-client.ts`
`updateItem`) sent `dataItem` and therefore could never update an item; the content-job stub
implemented the same wrong shape, so its tests agreed with a client that could not work. Both are
fixed, and the stub now refuses what Wix refuses.

Consequence for the unknown in §8: when `CMS_SOURCE=wix`, a CMS write shows on the live site
within its 60 s cache, with no release. That is the answer the readiness screen promises.

**The code, read-only (2026-12-09).** The connector's tools could change content and could not
answer one question about how the site is built. Asked to make a header read as one lockup, the
assistant said the header "already reads" words it had never seen; nothing in the prompt carried
the page's actual markup. `sites.code_repo` now maps a site to the repository its pages are built
from (identity, like its Worker or its domain), and `lib/site-code.ts` reads it through two
GitHub calls: `code_tree` (the branch's file list, cached five minutes, dependencies, snapshots,
assets and lockfiles removed) and `code_read` (one file, raw, with line numbers, capped at
24 000 characters). Both are in the read-only set; neither writes. The credential is one
platform secret, `GITHUB_CODE_TOKEN`; the tools appear only when the mapping is set, so every
tenant is shaped the same and nothing is per-tenant in code.

What that changes in the answer: a layout request no longer ends at "that is code". The turn
reads the component and then writes the change itself with `code_propose`: exact replacements on
a new branch, a pull request, and a line that says it is proposed and not live. The merge, build and
release stay a deliberate act by a person; that rule stands (`docs/ROADMAP.md`).

**The credential is an option, never a requirement.** A site with a repository but no
`GITHUB_CODE_TOKEN` keeps every other tool; the note tells the model the code is not available and
to say what it would need to see instead of guessing. A credential that may write contents but not
open a pull request still works: the branch is made either way and the model is given the compare
link. Probed against the live repository on 2026-12-09: a branch and PR were created from
`codePropose`, then closed and deleted.

## 8. Unknowns worth one afternoon each

| Unknown | Why it matters | Cheapest test |
| --- | --- | --- |
| Can the headless client **write** CMS/blog/media, or is it read-only by default? | Decides whether one credential covers read and write, or the owner also needs a site-restricted API key | Create one CMS item in a scratch collection with the client token, delete it |
| Does a headless client's permission set differ per project, and can the owner narrow it? | The connect screen's wording and the blast radius of a leaked secret | Inspect Headless Settings on a test project |
| Blog post creation needs an author `memberId` — which one? | Blocking for "write a post"; the Blog API will not accept a contributor id | `POST /blog/v3/draft-posts` on a test project |
| Does a CMS write show on the live site without a release when `CMS_SOURCE=wix`, and after how long? | Decides whether "publish" means "write" for content, and what the readiness screen promises | Edit one field on a test item, poll the page |
| Is `/sitemaps/site.xml` always present, or specific to this site's template? | The generic page-list read for any headless site | Fetch it on a second Wix Headless project |
| Can the platform create the Wix project itself (v2)? | Would remove the paste and make the platform the owner of the client | One call to the Wix site-creation API with a test account |

## 9. What "fully managed by the AI" would actually cover

Covered, today, with a per-project credential: content (CMS items, blog posts, media), item SEO
for Wix-owned items, reading the whole site and verifying changes from the rendered HTML, and
undo of everything it wrote.

Not covered, and not coverable without a deploy: page copy, page structure, new routes, static
page titles/descriptions, JSON-LD, and the site's own sitemap entries. The platform's rule
against running a customer's build is the reason, and it is the right rule. The way to widen the
claim is to move copy into the CMS, not to add a deploy path.

---

## Appendix A — the editor-site findings (not the chosen path)

Kept because these facts remain true and the button placement above came from them.

- A Wix **Editor** site cannot be edited from outside: no public API for page text, sections,
  navigation, page creation, or site snapshots. Dashboard Custom Code (the Custom Embeds API) is
  the only injection point, and a placed custom element is the only delivery that meets the
  performance contract (`/home/admin/wix-site-bridge/docs/PAGE_DELIVERY.md`).
- The one route to an editor site is an **unlisted self-hosted app** installed by the owner
  through the external install flow (`tenantId`, `instanceId`, `signedInstance`; unlisted apps
  skip App Market review). Its credential is `client_credentials` with the app id, secret and
  `instance_id` — also a 4-hour token.
- That app token could not write Item SEO Tags on the bridge's app (403, with only Custom Embeds
  granted), so the bridge uses a site-scoped API key for SEO and publishing. That limitation is
  why the editor path was a compromise and the headless path is not.
- Editor sites also gate Custom Code behind "published site with a connected domain", and Wix's
  unpublish API has documented behaviour that can make an editor site publicly viewable — do not
  offer unpublish.

**A proposal the owner can see at once (2026-12-09).** A pull request is still a file and a line
number. The pages are static HTML served by the site's own host, so the rendered effect of a
source edit is the edit's strings swapped in that HTML: `code_propose` now also takes a `preview`
(`html` swaps plus optional `css`), and `lib/code-preview.ts` applies them to the page fetched
from the live site. The result is served to the owner in an iframe at
`/c/<customer>/preview/<proposal>` with the site's origin as `<base>`, scripts removed from both
the page and the replacement, and `noindex`. A swap that does not occur exactly once is reported
and not applied — a preview that silently shows nothing is worse than one that admits it.

The row `code_proposals` (migration 0034) is the approval record: branch, edits, sketch, status.
`code_propose` writes it and reports its id through `ConnectorHooks.onProposal`, so the turn's
chat card links to the sketch. Nothing about a proposal can go live; the release stays a person's
act. Probed against the live site: `brand__tag-part` found in the served HTML, patch applied, 0
scripts left.

Historical rationale: the sketch avoided creating a deployment on every edit.
For owner approval, [the workspace plan](ONE-WEBSITE-WORKSPACE.md) supersedes
this approach: create one native Wix preview per supported code review.

The editor opens on the sketch: `Workspace` reads this customer's latest `proposed` row and
passes it to `SiteFrame`, which opens in preview mode, labels the address bar `Preview` with the
site's own host, and offers a Live/Preview switch. The document behind it is
`/c/<customer>/preview/<proposal>/frame`, which returns the live page with the change applied —
the site's page, not our page around it.

**Undo, on the ledger that was already there (2026-12-09).** `site_writes` has recorded every
connector write since 0029 and nothing ever read it; a connected site's message therefore had no
undo point, while a hosted one had a whole-site snapshot. Every write now returns its id through
`ConnectorHooks.onWrite`, the turn collects them, and `chat_messages.undo_writes` (migration 0035)
keeps the turn's list. The same Undo button in the chat reverses either: a snapshot for EmDash, the
recorded writes for Wix.

`lib/site-undo.ts` turns the rows back into calls: newest first, only the fields the change sent,
with the value the item had, system fields never. A publish is reversed into an unpublish. An item
that could not be read before the change is left out of the plan rather than sent back half-right,
and the action refuses when nothing can be put back. `content_update` now records just the fields
it sent (the full item before was unusable as an undo: it would send the provider's own fields
back). The reversal is itself recorded in `site_writes`, so the history is one table and an undo is
auditable — the read side of that history is the next step, not built yet.

**The approval layer now covers the words (2026-12-09).** The sketch existed only for a source
change, but the owner's requests ("put Riviera Maya under my name") are content writes — and the
connector made them live on the spot, so there was never anything to preview. "I still see the live
site" was accurate: the editor showed the live page because the change had already been applied.

A Wix content write is now held. `ConnectorHooks.onHold` makes the connector record the call it
would make — tool and arguments — plus the strings it would change (read from the item, never
written) and the values those fields hold now. The turn keeps them, `createPending` stores them in
`pending_changes` (migration 0036) for the message's card, and a newer preparation supersedes an
older one so two cannot both be approved. Nothing is sent to the provider.

The page at `/c/<customer>/preview/<pending>` is the same page as a source proposal: the words
drawn on the page the site serves today, the fields as they would become, and — because this is the
change itself, not a build — **Approve and put it live** and **Discard**. Approving replays the
calls in the order the turn made them through the same connector, so a create whose id a later
update needs still works and every write lands in `site_writes`: Undo reverses it like any other
turn. Before replaying, each touched field is checked against the value it had when the change was
prepared; if somebody changed it since, nothing is applied and the record says `stale`. The editor
opens on whichever is newer, a source sketch or a held change, and the chat's card links to it.

What is still not covered: the EmDash sites we host (their writes go through their snapshot and
`pageCopy: "write"`; the hold is a Wix branch today), and a source proposal has no status after its
pull request is merged, so one older than two weeks is no longer offered in the frame.

**The design window is a preview, and rollback has buttons (2026-12-09).** Two things the owner
could not find. The editor frame no longer offers Live/Preview: it is always the preview, with the
Preview flag over the site's own host and the live site as a link out — that is what the window is
for, so it must not claim to be the live address, and a waiting change simply stays in it.

And Undo was a quiet chip in the chat that only appeared when the last message carried an undo
point, which the changes made before that list existed did not. `lib/site-history.ts` reads the
ledger itself: the writes a turn made are grouped into one entry, only the fields the call sent are
named, and each entry lists before -> after. `/c/<customer>/site/<site>/history` is the list, one
**Roll back** per entry, and the editor toolbar carries **Undo last change** for the newest one. A
reversal writes its own ledger rows and the chat gets a message whose undo point is that reversal,
so a rollback can be rolled back.

**The approval is one behaviour, for both kinds of site (2026-12-09).** A site we host serves its
published revision and a turn writes drafts, so publishing at the end of the turn is what put the
owner's change live before she had seen it. A turn now holds those drafts instead: `holdDrafts`
reads the entry (the live words and the draft's), records a `publish_draft` call with the
substitutions that draw it, and the two revisions it was prepared from. The same page shows it and
the same **Approve and put it live** publishes exactly that version; if either revision moved since
it was prepared the approval refuses and sends nothing. Discarding throws the draft away too, but
only while it is still the draft the change was prepared from — a later turn may have built on it.
The chat's Undo for a hosted site is the whole-site snapshot saved just before the publish. A first
build still publishes as it goes: there the owner is watching the site appear. This is
`lib/site-pending.ts`, `holdDrafts`/`applyDrafts`/`discardDrafts`, with tests in `site-drafts`.

## Sources

Wix documentation (read 2026-12-08; `.md` variants of the same URLs):

- About Admin Operations: https://dev.wix.com/docs/go-headless/authentication/admin/about-admin-operations
- Make Admin API Calls with Client Credentials (4-hour token, no instance id): https://dev.wix.com/docs/go-headless/authentication/admin/make-admin-api-calls-with-client-credentials
- Generate an API Key (site-restricted keys): https://dev.wix.com/docs/go-headless/authentication/admin/generate-an-api-key
- Set Up a Headless Client (`appId` is the client id; Headless Settings): https://dev.wix.com/docs/go-headless/authentication/setup/set-up-a-headless-client
- REST API Authentication (a headless client belongs to exactly one site): https://dev.wix.com/docs/api-reference/articles/rest-authentication/rest-api-authentication
- Create Access Token: https://dev.wix.com/docs/api-reference/app-management/oauth-2/create-access-token
- CMS Data API and data items (query/create/patch/publish, draft shadow collections): https://dev.wix.com/docs/api-reference/business-solutions/cms
- Blog API: https://dev.wix.com/docs/api-reference/business-solutions/blog
- Media Manager, Import File, Bulk Delete Files: https://dev.wix.com/docs/api-reference/assets/media
- Item SEO Tags (full-tag write, primary language only): https://dev.wix.com/docs/api-reference/business-management/seo/item-seo-tags-v1/set-item-seo-tags
- Published Site URLs: https://dev.wix.com/docs/api-reference/business-management/site-urls/published-site-urls/list-published-site-urls
- Troubleshooting (429/403/409): https://dev.wix.com/docs/api-reference/articles/work-with-wix-apis/troubleshooting/troubleshooting

Local evidence:

- `/home/admin/susimacdonald-headless/{AGENTS.md,package.json,astro.config.mjs,wix.config.json}`
- `/home/admin/susimacdonald-headless/src/lib/{cms,seo,blog,wixPages}.ts`
- `/home/admin/susimacdonald-headless/src/pages/sitemaps/site.xml.ts`, `src/pages/post/[slug].astro`
- `/home/admin/susimacdonald-headless/scripts/{pull-listings,export-blog}.mjs`
- `/home/admin/wix-site-bridge/README.md`, `docs/PAGE_DELIVERY.md`, `src/wix-client.mjs` (editor lane)
- `/home/admin/headless-platform/docs/ROADMAP.md` — "we run no shell, build or deploy for any customer"
- `/home/admin/headless-platform/apps/web/src/lib/{sites,webmaster,site-reader,snapshots,autopilot-lane,site-jobs}.ts`
- `/home/admin/headless-platform/apps/web/src/components/{your-site,workspace-context}.tsx`
