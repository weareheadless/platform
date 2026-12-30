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
| B1 · Tenant API keys | Every tenant creates its own API keys and does everything the dashboard does (preview, publish, SEO, analytics, content) from an external AI agent or script, through one MCP endpoint and one API (below) | ~2 weeks |

A0 → A1 is the critical path. A2 can start in parallel. Track B continues for the current
customers and plugs into hosted sites through EmDash. What ships to paying owners, and in what
order, is "Releases" below.

## Releases

**Standing direction from the owner:** the orchestrator continues implementation
without waiting for a prompt between steps. The orchestrator decides architecture,
assigns work to DeepSeek Eco workers on Open Design, reviews their work and starts
the next steps. Resume from `docs/AUDIT-2026-12.md`
after each handoff or context reset. Independently verify changes through live
acceptance, record blockers and continue the next available work. Hold only the
action that needs approval. Customer launches have separate owners and schedules;
they do not determine platform architecture or release order.

We sell early and add in steps. A release is a set of things an owner can rely on. It is proved
on the disposable tenant (`smoke-probe-36606e`) and on our own site (`weareheadless`), then
switched on for every tenant at once through the template and the fleet mechanism. There is no
pilot list and no per-tenant flag. The first paid version is R1 and R2 together, at $49 a month
per site (user, 2026-12-26): we charge once articles pass their gate too. R3–R5 never block it.

| Release | The owner gets | Blocks the next? |
| --- | --- | --- |
| R1 · A site that brings leads | site in two minutes, chat edits, preview, Publish; every form and booking reaches their mailbox and the dashboard; their story (SB7) and the SEO plan for the site | first paid version, with R2 |
| R2 · Written for you | Editorial prepares authorized copy from the shared business plan using market research and the owner's story, subject to Google's spam policies and owner control | first paid version, with R1 |
| R3 · Connections | leads into HubSpot and other CRMs, a signed webhook, mailing tools; tenant API keys (B1) | no |
| R4 · Other hosts | WordPress first (Hostinger's WordPress hosting included), then Webflow and repository-hosted sites (Vercel, Netlify), the same way as Wix | no |
| R5 · Social | The social media manager contributes ideas and uses Cicero for authorized posts, carousels and reels; LinkedIn; HeyGen avatars | no |

Across releases, follow [one marketing team per business](ARCHITECTURE.md#one-marketing-team-per-business).
First agree the [handoff](MARKETING-TEAM.md), then prove a shared question and revised priority
on a disposable business, then one opportunity across channels. Inventory overlapping production
triggers before replacing any. Preserve research, monitoring and approved schedules.

The owner experience (O) is designed once, across all five, and built in the release that
needs each part. It starts now, beside R1.

### R1 · A site that brings leads

Built and live: sign-up to a site, chat edits, previews and Publish (A1); billing code and one
Stripe plan (test mode); the owner's story in Settings (one-liner, segments in priority order,
desire, problems, proof, plan, CTAs, stakes, success), published to CrawlSEO as business
knowledge; CrawlSEO's story map, plan, monthly review and board, in story order, shown in WAH
without re-ranking; the weekly market investigation (CrawlSEO spec §4.1, deployed; its blind
judging gate failed on 2026-12-26, 69 against 72 for the old pipeline, and CrawlSEO is fixing it). Forms store in the site's own D1 and the hub emails the owner's
organisation admins from `forms@weareheadless.com` (Cloudflare Email Service); domain mail is
forwarded through Cloudflare Email Routing.

To build:

1. **Leads that cannot get lost.** A minute sweep retries every failed or missing hub delivery
   (today a failed `hub_runs` row is never retried and a lost `notifyHub` call leaves a stored
   message nobody is told about); one delivery per message, kept by `hub_runs`. The visitor gets
   an acknowledgement from the same sender. A booking request's email to the owner carries an
   `.ics` (the requested slot, tentative, the visitor as attendee, the reply going to the
   visitor) that opens in Google Calendar, Outlook and Apple Calendar. Spam protection stays what every
   intake already has and needs no per-site key: the rate table and a honeypot (a minimum fill
   time was dropped: pages are cached, so a render timestamp proves nothing). SPF, DKIM
   (`cf-bounce`) and DMARC (`p=reject`) are published for the sender domain. Tests for the hub,
   the sweep, the `.ics` and the email connector.
2. **Leads in the dashboard.** One list of messages and bookings with who, what, when and
   whether the email arrived; a failed delivery is the first thing on the owner's home until it
   is resent.
3. **Taking money.** Stripe live mode, a Clerk production instance, one plan at $49 a month per
   site (USD), and a pricing,
   terms and privacy page on weareheadless.com (none exist today), including what we do with
   visitors' messages (we process them for the owner: retention, deletion on request).
   AI, research and crawl work metered against the plan. Whether a plan limit may ever stop the
   monthly review or the weekly investigation is the user's decision; today that work always runs.
4. **One id per tenant** (T1-1 … T2-2) and the platform reached on weareheadless hostnames
   only (T4-1; `EDITORIAL_URL` and `CRAWLSEO_URL` still name `helloada.app`).
5. **The owner's first screens** (O below, the R1 part): sign-up, the home that answers "does
   anything need me?", messages, the story in Settings.

Done when, on a disposable tenant: a stranger signs up, pays with a live card (refunded), and
gets a site; a contact message and a booking request reach a real mailbox, and the booking's
`.ics` opens in all three calendars; both are in the dashboard; a hub call killed mid-way is
retried and delivered exactly once; reordering the story's segments reorders the SEO plan; no
request goes to a `helloada` host.

### R2 · Written for you (Editorial)

The copywriter can propose an idea or challenge one from another specialist. The director
reconciles it with the business strategy. The owner decides what proceeds. Editorial writes
authorized copy; the website specialist implements page code through the site workflow.

```
Specialist proposal, CrawlSEO finding or owner request → recommendation or hold
  → owner decision in the WAH plan → explicit authorization for the scoped preparation
  → brief (segment, role, next page, trusted proof, SB7 elements; CrawlSEO phase 5)
  → WAH Jobs runs only the authorized assignment or covered schedule occurrence
  → Editorial: reads the sources, writes, checks, returns a draft or holds it with a reason
  → owner publishes in the CMS, or separately reviews and publishes website code
  → verify actual delivery → observe the agreed measure → feed evidence or gaps into review
```

**Why Editorial is critical now.** Google's spam policies
(developers.google.com/search/docs/essentials/spam-policies) demote, or remove from results,
*scaled content abuse*: "many pages generated for the primary purpose of manipulating search
rankings and not helping users … no matter how it's created", including AI pages without added
value, stitched or lightly rewritten sources, and many sites hiding the scaled nature of their
content. Also *doorway abuse* (near-identical pages per city or query) and the *site reputation
policy* (authorship, editorial oversight, consistency with the host site). Enforcement in 2026
spam and core updates has been strict. A platform that writes for many sites is exactly what
these policies watch for, so Editorial's checks are the product, not a nicety:

- **Only from an accepted brief.** Nothing is written for a keyword alone or for a topic WAH
  chose. Never a near-identical page per city or query variant; a place page needs its own job in
  the story map.
- **Every fact sourced.** A claim quotes a document read in that run or a trusted owner
  statement (`owner_input` / `owner_confirmed`); an unproved claim is removed, and a draft left
  with nothing sourced is held, as today.
- **First-hand material.** Each draft carries something only the business has: an owner
  statement, a case, a number, a photo. A draft without one is held, and the owner is asked one
  short question in the dashboard or the chat; the answer becomes an owner statement.
- **Original.** No near-duplicate of the site's own pages, of the sources read, or of any other
  tenant's draft. The cross-tenant check is one platform check, not per site.
- **Paced.** New pages per site per week are bounded (by the plan and the site's size); the bound
  only delays, it never drops or reorders CrawlSEO's items; no bulk runs.
- **Authored.** A named author with an author page, the business as editorially responsible,
  published and updated dates.
- **A person confirms.** Agents prepare, never publish (already the rule).
- **Kept current.** One dated note of Google's spam policies and recent core and spam updates; a
  monthly job compares it with Google's Search Status Dashboard and asks us to review it when a
  new update lands. It is a CrawlSEO item (its SPEC first, as a new analyst input); Editorial's
  checks read it once it exists.

These are checks on the draft, outside the writer: Editorial's own rule is that the desk is
not steered with checklists or phrase lists, and that stays. They hold or return a draft; they
do not rewrite it.

A page without impressions is a reason to investigate, never to prune: the goal is to rank it.
A merge or a removal is a CrawlSEO monthly-review proposal the owner accepts, not an Editorial check.

State today (2026-12-26): the lane exists end to end (`content-jobs.ts` → `editorial-client.ts`
→ `POST /v1/generations` → `emdash-content-destination.ts`, a draft in the site's own `posts`,
never published by the job) and was proved once on 2026-12-18. It does not yet run unattended:
of `weareheadless`'s 9 Editorial posts since 2026-12-15, 3 are ready, 5 failed and 1 is held;
the latest scheduled runs failed (`weareheadless` 2026-12-22: "the draft attributed none of its
facts to a source"; `susimacdonald` 2026-12-21: evidence timeout), earlier ones on the provider
chain (no JSON from one provider, 429 from the next). Editorial checks facts only: a claim needs
a verbatim quote from a source read in the run, and unproved claims are removed after two
correction rounds. Nothing checks originality, duplication or the policies above. The brief
carries the owner's profile and confirmed facts and up to three market findings, but not the
story or its segments (CrawlSEO phase 5 not built), and CrawlSEO opportunities reach Editorial
only through CrawlSEO's own Wix lane. No standing test reaches the live Editorial. Editorial runs
on this box (`editorial.service`, `/srv/headless-platform/apps/editorial`) behind
`editorial.helloada.app`. The unmerged `integration/editorial-quality` (34 commits, 214 behind
`main`) is reviewed and landed or closed in this release. CJ-1 in the audit tracks the failing
runs.

To build, in order:

1. Make the current lane reliable (CJ-1): the provider chain, the evidence timeout, and a standing
   weekly probe job on the disposable tenant whose failure alerts us.
2. The story in the brief: CrawlSEO phase 5 (segment, role, next page, trusted proof), and WAH's
   content job passing the brief to Editorial as CrawlSEO issued it.
3. Jobs from the plan: keep the recommendation key, decision revision and shared measure.
   Record acceptance separately from permission to prepare a particular deliverable. A request
   in chat can start discovery; an answer or a recommendation cannot cause production by itself.
4. The checks above, each with a test that holds a draft breaking it, and the one question to the
   owner when first-hand material is missing.
5. Editorial reached on a weareheadless hostname; `editorial.helloada.app` removed.

Done when: on the disposable tenant and our own site, a scheduled job writes an article and a new
plan page from an accepted brief, with research and the story in it, lands them as drafts, and the
owner uses the appropriate CMS or code Publish path; three consecutive authorized weekly runs complete
unattended on three businesses; each check above has a test that holds a draft breaking it; blind
expert judging of the drafts averages at least 80/100, as in CrawlSEO's 4.1 gate. The research in
the drafts waits on that 4.1 gate passing.

### O · The owner experience

A complex system run by someone who is not technical. The design problem is attention, not
screens: the owner should spend a few minutes a week and always know what needs them. It builds
on `docs/OWNER-EXPERIENCE-PLAN.md` (attention rules) and replaces nothing there.

- **One place for decisions.** Home lists only what needs the owner, in one order: a lead not
  delivered, a draft to confirm, a question only they can answer, a CrawlSEO card or initiative
  to accept (SEO items keep CrawlSEO's order among themselves). Each
  decision is one screen with the evidence one tap away. Everything else is results.
- **Results, not machinery.** Research, opportunities and the plan read as "what we learned"
  and "what we will do next and why", in CrawlSEO's order, with dates and sources; jobs, briefs
  and runs stay behind "details".
- **The chat can do everything the screens do,** through the same server functions (B1's rule:
  the API is the dashboard). "Write an article about X" (a request CrawlSEO places or declines,
  as in R2), "what came in this week", "publish the page" work in the chat, and the chat links to
  the screen.
- **The owner's knowledge, asked fluidly.** CrawlSEO's brandscript drafter drafts the story from
  the site and the research; the owner accepts it segment by segment, in Settings or in the chat.
  An audience the research found is a hypothesis and joins only as a segment the owner adds.
  Missing proof is asked one question at a time, when a draft needs it, never as a long form.
  Every answer is stored with its provenance and published to CrawlSEO's business knowledge in
  the same save; every lane, Editorial included, reads it from there.
- **Monitoring is the home.** For the owner, monitoring is knowing that a job failed, a lead was
  not delivered, or the AI needs an answer or a confirmation; those are the home's decisions, not
  a separate screen. We see the same for every tenant on the operator's monitoring page.
- **Several sites, one view.** An owner with more than one site gets `/all`: every site's open
  decisions and problems in one list, each linking into its site.
- **Speed.** A Performance tab in Analytics: PageSpeed (lab and field Core Web Vitals) for the
  home page and the top landing pages, as graphs over time. CrawlSEO already measures it
  (`VitalsReport`, `VITALS_SYNC`); WAH reads it through the one CrawlSEO connection and stores
  nothing. A page that got slower is a result, unless the owner can act on it.
- **Phone first,** for the home, a lead and a confirmation.

Deliverable before building: the journeys (first day, the weekly five minutes, a lead arrives,
confirming an article on a phone, asking in the chat), a clickable prototype, and a test with three
owners who are not technical. Investigated with the CrawlSEO lead, because the story, the plan and
the board are CrawlSEO's.

### R3 · Connections

A lead goes where the owner already works. One signed outbound webhook for any tool (Zapier and
Make included), then HubSpot (contact plus a note per message, through a HubSpot app the owner
installs), then the mailing tools (Brevo, Mailchimp) for newsletter sign-ups. Mail and calendar
through the owner's own Google or Microsoft account come after. Tenant API keys (B1) ship here.
Each connector is app-to-app: one app registration, the tenant mapped inside it.

### R4 · Other hosts

The Wix connector's shape (`apps/web/src/lib/site-connector.ts`: honest capabilities, read
tools, drafts, a publish mechanism) for WordPress first, through its REST API and an application
password: posts and pages as drafts, publish, media. That also covers Hostinger, whose sites are
mostly WordPress. Then Webflow's CMS API, and sites on Vercel or Netlify through their GitHub
repository, as code sites already work.

### R5 · Social (Cicero)

Today Cicero renders posts, carousels and narrated reels and publishes to a Facebook Page and
Instagram through the owner's Meta grant (drafts by default), on loopback, called by nothing in
WAH. To build: social proposals from independent discovery or relevant articles, selected in
the shared plan and separately authorized for delivery; Meta publishing live;
LinkedIn; Cicero reached by WAH like Editorial (one connection, the tenant mapped); then HeyGen
avatars through the existing `speak()` seam in `social_render.py`.

### Also needed for the first paid version

- **Monitoring** is part of the owner's UI (O: the home, `/all`) and of the operator's monitoring
  page; a site that is down shows there too.
- **Restore:** the code is in each site's GitHub repository and Undo rolls it back, but its pages,
  articles and visitors' messages are in the site's own D1, not in Git. D1 Time Travel already
  keeps every minute of the last 30 days on our plan with no setup; what is missing is an operator
  restore for one site, tried once on the disposable tenant. Uploaded media in R2 is not covered.
- **Support:** an obvious way for an owner to reach us.
- **The monthly email:** what came in, what was published, what changed in search.
- **Moving the current customers** onto a paid plan.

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
- **Customer tokens are tenant API keys (B1)**: a key can do anything the tenant's owner can
  do in the dashboard, publishing included, unless the owner made it read-only. Supersedes
  "read-only plus one narrow write" and the old ban on `seo:research:request` / `crawl:run`
  from customer tokens; those now count against the tenant's plan like any owner request.

## B1 · Tenant API keys for external agents

**The API is the dashboard.** Everything an owner can do in app.weareheadless.com, an external
AI agent can do with that tenant's key: one capability set, one mechanism, the same for every
tenant. The dashboard and the API call the same server functions; a capability added to one is
in the other, never a second implementation.

- **What a key covers (from day one):** the site and its content (read, edit drafts, sections,
  theme, media); previews; Publish, Unpublish and undo through the same press code
  (`lib/site-press.ts`), recorded with the key as the actor; SEO through CrawlSEO (findings,
  opportunities, crawl issues, research and crawl requests); analytics (Search Console and GA4
  through CrawlSEO, which holds those grants); content jobs (articles, newsletter, social);
  domains and site settings; the owner's briefs, goals and history. Billing and organisation
  membership stay in the dashboard.
- **Where the owner gets one:** the tenant's settings, "API keys". An organisation admin creates
  a key with a name and one of two presets, **Full access** (default) or **Read only**, sees it
  once, and can revoke it. The page lists name, preset, created by, created and last used.
- **Two ways in, one tool set:** `https://app.weareheadless.com/mcp` (MCP over streamable
  HTTP) for agents, and `https://app.weareheadless.com/api/v1/...` (JSON, the same operations)
  for scripts. `Authorization: Bearer whk_...`. The key resolves the tenant; the tenant is never
  an argument, and a call naming another tenant's site fails. No per-tenant endpoint, URL, flag
  or env var. The container agent's `platform` MCP tools become this same set.
- **What is stored:** one platform D1 table, `tenant_api_keys` (id, customer_id, name,
  token_sha256, preset, created_by, created_at, last_used_at, revoked_at), next migration
  number. Only the SHA-256 is kept, compared in constant time. The fixed `whk_` prefix lets
  secret scanners recognise a leaked key.
- **Safety that comes with full access:** every call recorded (key, tool, target, result) and
  shown to the owner beside the site's history; every publish undoable from the dashboard;
  per-key rate limits, and research, crawl and AI work metered against the tenant's plan;
  revocation takes effect on the next call; an email to the owner when a key first publishes.
- **Not this:** `OPS_TOKEN` stays the operator's single app-wide credential for `/api/ops/*`
  and is never issued to a tenant.
- **Done when:** on a disposable tenant, a dashboard-created Full access key lets an external
  MCP client read the site, edit a draft, get its preview, publish it, undo it, list SEO
  opportunities and read analytics; a Read only key cannot write or publish; a revoked key and a
  key used against another tenant's site both fail; each of those calls is in the tenant's
  history.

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
