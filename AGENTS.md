# Agent rules — weareheadless platform

Which document decides, in order:

1. `docs/ARCHITECTURE.md` holds the rules.
2. `docs/SITE-STANDARD.md` details rule 8 for sites.
3. `docs/INGESTION-API.md` is the ingestion contract (step 11).
4. `docs/dev/` describes the code as it is.

`docs/SPEC.md` holds product requirements and the CrawlSEO/Editorial contracts; it does not
override the rules. If code and a rule disagree, the code is wrong; if a rule is wrong, stop and
say so instead of working around it.

- **One website, one CMS.** The owner manages content in the CMS (EmDash/Wix); the AI writes code,
  and only code is reviewed. A preview is the full website running the unvalidated code against
  the same live CMS. Never hold, freeze or snapshot content for a preview or review, never add a
  content-only review, and never add platform rules that create or delete CMS items. See
  `docs/ARCHITECTURE.md` rule 8.
- Site creation and changes are permitted only through the platform's guarded workflows, with
  the owner's confirmation where required. Do not deploy without the user's word.
- Never edit `/CICERO`, `/SOCIAL/social-cycle`, `/SOCIAL/editorial`, `/home/admin/editorial`,
  `/MCP`, `/srv/content-platform`, `/REAIupdate`. Read their files; open SQLite read-only.
- CrawlSEO changes go in a worktree of `/SEO` from `origin/main`, released per
  `/SEO/deploy/README.md`.
- No customer names, domains or ids in code: only in `seed/` and test fixtures.
- Unknown is shown, never dropped or guessed. No silent truncation.
- Work longer than a few seconds never runs in the owner's request and never in `ctx.waitUntil`:
  a request from a page is cut at ~30 s (measured: a 34–60 s build killed mid-way, a half-built
  site, a chat waiting on an answer nobody would write) and the background window is ~30 s after
  the response. Making a site and its first build go on the **Cloudflare queue** `wh-site-jobs`
  (`src/lib/site-jobs.ts`, `worker.mjs`); the action enqueues and returns, the page polls.
  Two platform details: the queue handler must be on the **default export** (a named export makes
  the consumer attach fail with "Queue handler is missing"), and the job must run inside
  `runWithCloudflareRequestContext` — the bindings are an AsyncLocalStorage getter, not a global
  you can assign.
- Build under `/home/admin` (`/tmp` is noexec). Never print or commit secrets.
- One commit per slice, stating the acceptance checks you ran and what they showed.
