# Agent rules — hp-atlas

`docs/SPEC.md` describes the separate weareheadless platform phase-1 project.
Its view-only lane restriction and slice-based PR workflow do not govern this
repository's Atlas front-end work. Follow the relevant package documentation
and the user's authorized scope for implementation and test-site deployment.

- Never edit `/CICERO`, `/SOCIAL/social-cycle`, `/SOCIAL/editorial`, `/home/admin/editorial`,
  `/MCP`, `/srv/content-platform`, `/REAIupdate`. Read their files; open SQLite read-only.
- CrawlSEO changes go in a worktree of `/SEO` from `origin/main`, released per
  `/SEO/deploy/README.md`.
- No customer names, domains or ids in code: only in `seed/` and test fixtures.
- Unknown is shown, never dropped or guessed. No silent truncation.
- Build under `/home/admin` (`/tmp` is noexec). Never print or commit secrets.
- State the acceptance checks you ran and what they showed.
- For Atlas camera work, read `docs/ATLAS_FLIGHT_DIRECTION.md` first. "Cinematic"
  means a directed continuous shot, not independently eased moves. Endpoint
  suites cannot approve motion: record the whole shot and check continuity,
  actual pin visibility, and early/late destination changes.
