# Agent rules — weareheadless platform

Read `docs/SPEC.md` first. It is the requirement. If code and spec disagree, the spec wins;
if the spec is wrong, stop and say so instead of working around it.

- Phase 1 is view-only. Nothing here starts, changes or publishes anything in a lane.
- Never edit `/CICERO`, `/SOCIAL/social-cycle`, `/SOCIAL/editorial`, `/home/admin/editorial`,
  `/MCP`, `/srv/content-platform`, `/REAIupdate`. Read their files; open SQLite read-only.
- CrawlSEO changes go in a worktree of `/SEO` from `origin/main`, released per
  `/SEO/deploy/README.md`.
- No customer names, domains or ids in code: only in `seed/` and test fixtures.
- Unknown is shown, never dropped or guessed. No silent truncation.
- Build under `/home/admin` (`/tmp` is noexec). Never print or commit secrets.
- One PR per slice in SPEC §11, stating the acceptance checks you ran and what they showed.
