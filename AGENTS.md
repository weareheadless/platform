# Agent rules — weareheadless platform

Read `docs/SPEC.md` first. It is the requirement. If code and spec disagree, the spec wins;
if the spec is wrong, stop and say so instead of working around it.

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
- One PR per slice in SPEC §11, stating the acceptance checks you ran and what they showed.
