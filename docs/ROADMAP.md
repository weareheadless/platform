# Roadmap

**The product:** someone who is not technical signs up, describes their business, and has a
real website in about two minutes. They change it by chatting; each change goes live at once and
can be undone. They pay only for their own domain. One interface, app.weareheadless.com, for
everything. Current state and the decided architecture (engine/front split, connectors, mail and
calendar through the owner's Google/Microsoft): `docs/ARCHITECTURE.md`; the code as it is:
`docs/dev/`.

Built in the simplest way that is still clean. Tracked as GitHub milestones and issues in this
repository.

## How it works

```
app.weareheadless.com            one Worker: accounts, chat, cards, Publish
        │  EmDash API (drafts, publish, unpublish, revisions)
        ▼
site Worker × N                  the same template build for every site
  + its own D1 (content)         sections, theme, pages, posts, products
  + its own R2 (media)
```

- **One template for every hosted site.** Astro + EmDash. A page is a list of sections (hero,
  text and image, gallery, FAQ, testimonials, contact, product grid…) and the look is theme
  settings (colours, fonts, spacing, logo), all stored as content. So nearly every change a
  customer asks for is a content edit: no build, visible in seconds.
- **Built once, uploaded per site.** The template is built once; each site is a normal Worker
  running that build with its own D1 and R2. A template improvement reaches every site in one
  build and a loop of uploads. A customer who needs custom code gets their own repository as an
  upgrade; nobody else has one.
- **The chat runs on the app Worker.** A model with tools that call the site's EmDash API. It
  writes drafts, never publishes on its own, and has no shell. What it makes appears as a card
  with a preview link; the customer presses Publish.
- **Creating a site is a few API calls:** D1, R2, upload the Worker, attach a weareheadless
  subdomain, seed the first sections from the conversation. Domain, email and Search Console
  follow in the background.

## The line we do not cross

**We never hold the site's state, and we run no shell, build or deploy for any customer.**
The site's own system is the truth: EmDash in its D1 for hosted sites, the customer's
repository or WordPress / Wix for the others. A card is a pointer to a draft that lives there.

- Publish and Unpublish are one call to that system. Undo uses its own revisions.
- Previews are rendered by the site itself (EmDash drafts) or by the customer's host.
- We own only the conversation, briefs and goals, the record of who published what and when,
  receipts and measurement.

The test for any feature: does it need us to store a copy of a site or its history, or to run
someone's build or deploy? If yes, it is out. That is how the old site-agent grew; we do not rebuild it.

## Milestones

| Milestone | Outcome | Size |
| --- | --- | --- |
| A0 · Proof | EmDash runs as one build, one Worker per site with its own D1 and R2; design stored as content; timings measured | 2–3 days |
| A1 · The loop | Create a site from the app; two-minute start; chat edits drafts; preview; Publish, Unpublish, history | 1–1.5 weeks |
| A2 · Accounts and billing | Clerk organisations; Stripe plans | 3–4 days |
| A3 · Domains and extras | Custom domains; Search Console and CrawlSEO connected automatically; shop opt-in; EmDash admin by single sign-on | ~1 week |
| B · Growth for any site | What exists today, plugged into the same cards: content (newsletter, articles, social), SEO, connectors for WordPress and Wix, the MCP and GitHub for developers | ongoing |
| B1 · Tenant API keys | Every tenant creates its own API keys in the dashboard and drives the platform from an external AI agent through one public MCP endpoint (below) | ~1 week |

A0 → A1 is the critical path. A2 can start in parallel. Track B continues for the current
customers and plugs into hosted sites through EmDash.

## Decisions

- **The old site-agent is retired.** Its sites moved to the platform (`WEBSITES-ON-PLATFORM.md`).
  Its domain, email and Search Console setup code was reused in A3. Chat, design runs and growth
  agents are not carried forward.
- **EmDash, not Payload,** for new hosted sites. Existing Next.js + Payload sites stay.
- **The model is called with our key from the app Worker** and metered per customer; the cost
  is in the plan. Developers using the MCP bring their own key.
- **Shops:** the designs show products with Stripe payment links, moving to a Stripe connector
  on the owner's own account (Stripe Connect); Shopify's headless storefront for real stores.
- **A release never touches the owner's public site or data** (engine/front split, three frozen
  contracts); external apps are reached through connectors in the app, wired by the AI.
- **Developers are served by the MCP** (track B): their own Claude reads the work, does it in
  their own repository, and reports back. Scheduled work runs in their GitHub Actions on a
  workflow file we provide. None of this is part of the hosted product.
- **Customer tokens are tenant API keys (B1)** with the same scopes as the container agent:
  `read` and `write` (drafts, previews, the narrow "I delivered X at URL Y"). `publish` never
  from a key: the owner presses Publish in the dashboard. Never `seo:research:request`,
  `crawl:run` or `approve`. Supersedes "read-only plus one narrow write".

## B1 · Tenant API keys for external agents

One mechanism, the same for every tenant; the tenant id is a parameter, never a flag.

- **Where the owner gets one:** the tenant's settings page in the dashboard, "API keys". An
  organisation admin creates a key with a name and a scope (`read`, or `read` + `write`), sees
  it once, and can revoke it; the page lists name, scope, created by, created and last used.
- **What is stored:** one platform D1 table, `tenant_api_keys` (id, customer_id, name,
  token_sha256, scopes, created_by, created_at, last_used_at, revoked_at), next migration
  number. Only the SHA-256 is kept, compared in constant time, as the ingestion tokens are. The
  key carries a fixed prefix (`whk_`) so secret scanners recognise it.
- **What the key reaches:** one public endpoint, `https://app.weareheadless.com/mcp` (MCP over
  streamable HTTP), serving the same `platform` tool set the container agent uses
  (`ARCHITECTURE.md`, Agent tools). The key resolves the tenant; the tenant is never a tool
  argument, and a call naming another tenant's site fails. No second tool set, no per-tenant
  endpoint, URL or env var.
- **Limits:** per-key rate limit; every call recorded with key id, tool and result; revocation
  takes effect on the next call.
- **Not this:** `OPS_TOKEN` stays the operator's single app-wide credential for `/api/ops/*`
  and is never issued to a tenant.
- **Done when:** on a disposable tenant, a key created in the dashboard lets an external MCP
  client list the site, write a draft and get its preview; a `read` key cannot write; a revoked
  key and a key used against another tenant's site both fail; publishing still needs the
  owner's press.

## Targets that decide whether it works

- A new site is live on its subdomain in under 2 minutes from sign-up.
- A content edit from the chat is visible on the draft preview in under 5 seconds.
- An engine update reaches every site in under 10 minutes, with public pages byte-identical.
- Publish and Unpublish take effect in under 5 seconds.

## Rules in every milestone

- Proven on a disposable site, never on a customer.
- A source that cannot be read says so on the page; never an empty section.
- Nothing in code names a customer. Per site: identity, isolation, externally issued mappings.
- Every publish is idempotent: a retry updates the same draft or post.
- The interface uses the customer's words. No pull request, build or deploy is ever shown to a
  customer who did not ask for code.
