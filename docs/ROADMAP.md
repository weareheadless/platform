# Roadmap

One interface (app.weareheadless.com) over one data engine (CrawlSEO). The platform
proposes and measures; the work is done either by the customer's own AI (through our MCP),
by a scheduled Claude in their repository, or by our connectors when there is no developer.

Tracked as GitHub milestones (one per phase) and issues in this repository. Work that lands
in another repository says so in the issue.

## The line we do not cross

**We never hold the site's state.** The customer's system is always the truth: their
repository, their WordPress, Wix or EmDash, their HubSpot. A card in the interface is a
pointer to something that lives there (a pull request, a draft post, a HubSpot draft), never
a copy. Every button asks that system to do one thing it already knows how to do.

- Sync: state is read from their system when shown. A merge in GitHub or a publish in
  WordPress done by hand simply shows up.
- Publish: one call (merge, set live, send). No deploy pipeline of ours.
- Undo: their system's own undo: GitHub's revert pull request, unpublish, CMS revisions.
  A sent email has none, so sending asks for confirmation.
- Previews: built by their host; we show the link.
- We own only briefs and goals, the approval record, receipts and measurement.

The test for any feature: does it need us to store a copy of the customer's site, content or
history, or to run their deploys? If yes, it is out. That is how HelloAda grew; we do not
rebuild it.

## Decisions

- **HelloAda (site-agent) is frozen.** Bug fixes only. Its provisioning modules (Cloudflare
  resources, domain, email routing, Search Console / CrawlSEO setup, GitHub import) are reused
  as the "create a site" job. Chat, design runs and growth agents are not carried forward:
  Claude plus the MCP replaces them.
- **Developers are served by the MCP, not by connectors.** Their workspace is the connector:
  their Claude reads the work and its brief, writes it their way, and reports back.
- **Customers without a developer are served by connectors** (WordPress, Wix) and a Publish
  button in the interface. For a code-based site, Publish merges a pull request.
- **Scheduled work runs in the customer's GitHub Actions** (`anthropics/claude-code-action`)
  on a workflow file we provide. The prompt in that file only says "ask weareheadless what is
  ready"; the instructions live in the MCP so we can improve them without editing anyone's repo.
- **The model bill is never spent silently.** A developer brings their own key; a managed
  customer runs on our key through a proxy with a monthly cap, priced into the plan.
- **Raw hosting uses EmDash** (Astro CMS on Workers + D1 + R2), with a Stripe commerce plugin
  only for customers who sell. Large stores use Shopify's headless storefront. Existing
  Next.js + Payload sites stay as they are.
- **Customer tokens are read-only plus one narrow write** ("I delivered X at URL Y"). Never
  `seo:research:request` or `crawl:run`. Our crawl verifies every reported URL.
- **The interface shows and links out; it does not re-implement** a CMS, a shop admin, the
  editorial gate or CrawlSEO. EmDash content and orders are summarised here and managed in
  EmDash's own admin, reached by single sign-on.

## Phases

| Phase | Outcome | Size |
| --- | --- | --- |
| 0 · Freeze and secure | HelloAda frozen with nobody stranded; publishing safe to repeat; CrawlSEO releases gated | 2 days |
| 1 · Accounts and billing | Clerk organisations replace `canSee`; Stripe plans and billing portal | 3–4 days |
| 2 · MCP for developers | Per-site tokens, ready-work / claim / report tools, Connect-your-AI page with the GitHub Action | 4–5 days |
| 3 · Review and publish | Why-and-goal panel; Publish / Edit / Drop through a command queue; newsletter → articles → social | 4–5 days |
| 3b · Webmaster chat | OpenCode per customer in a sandbox, webmaster instructions and skills, chat panel; output lands as cards | ~1 week, after phase 3 |
| 4 · CMS connectors | WordPress, per-customer Wix, post-publish revalidate + live check, Connect-your-site | ~1 week |
| 5 · Code-based sites | GitHub App installs the workflow; capped model proxy; Publish merges when the build passes | 3–4 days |
| 6 · Raw hosting | Provisioning job from site-agent; Astro + EmDash template; shop opt-in; proven on a disposable site | 1–2 weeks, when the next hosted site is sold |

Phases 1 and 2 run in parallel, as do 4 and 5. After 0–2 the product is sellable to developers;
3–4 add customers without a developer; 5–6 bring hosting back in its raw form.

## Rules that hold in every phase

- A release or a change is proven on a disposable tenant, never on a customer.
- A source that cannot be read says so on the page; it is never shown as an empty section.
- Nothing in code names a customer. Per customer: identity, isolation, and mappings an
  external system issued. Everything else is shared configuration.
- Every publish path is idempotent: a retry updates the same post, pull request or draft.
