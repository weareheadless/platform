# Contributing

How to change the platform without leaving this reference wrong. The rule that matters most: a
change to a route, a table or a job is a change to the code **and** to the page that lists it, in
the same commit.

## Before you choose a layer

One app, many tenants. Ask whether what you are changing applies to every tenant identically, and
whether the only per-tenant part is identity, isolation or a mapping some external app issued. If
you are adding a per-tenant config key, flag, env var, release step or rollout list, the change is
in the wrong layer. The full statement is in `AGENTS.md` and in `docs/ARCHITECTURE.md`.

| You are changing | It lives in | Its page |
| --- | --- | --- |
| Owner UI or dashboard API | `apps/web/src/app`, `apps/web/src/lib` | [api/dashboard.md](api/dashboard.md), [architecture.md](architecture.md) |
| Site rendering or routes | `site/` (engine), `front/` (template) | [api/engine.md](api/engine.md), [api/front.md](api/front.md), [site-standard.md](site-standard.md) |
| Schema | a new `migrations/NNNN_*.sql` | [data-model.md](data-model.md) |
| Queue or background work | `apps/web/worker.mjs`, `apps/web/src/lib/*-jobs.ts` | [lifecycles.md](lifecycles.md) |
| Deploy, secret, binding | `apps/web/wrangler.jsonc`, `systemd/` | [operations.md](operations.md) |
| A service outside the dashboard | `/srv/headless-platform` (read-only here) | the matching `api/*.md` |

## The edit, in order

1. Make the change.
2. Run `npm run docs:extract` when you added or removed a route under `apps/web/src/app/**/route.ts`,
   a page under `site/src/pages` or `front/src/pages`, or a migration. It rewrites the generated
   block; do not hand-edit inside the markers.
3. Update the prose on the page that owns the behaviour — the module, the lifecycle, the failure
   mode — with `path:line` pointers, not a summary of what you intended.
4. Run `npm run docs:check`. It must print `docs/dev in sync: N routes, M tables.`
5. Run `npm test` and `npm run typecheck`.

A stale generated block is a hard failure. A stale sentence is not, and is the one thing this
process cannot catch: if you change a behaviour and leave the page describing the old one, the
reference is now actively misleading.

## The drift check

`scripts/docs/lib.mjs` collects the surfaces and replays the migrations; `scripts/docs/extract.mjs`
rewrites the marker blocks; `scripts/docs/check-drift.mjs` regenerates in memory and diffs both
ways — a route or table in code that the page does not list, and one the page lists that the code
no longer has. `scripts/docs/drift.test.mjs` runs the check under `node:test`, so `npm run
test:guard` and therefore `npm test` fail on drift.

What is covered automatically:

| Surface | Collected from |
| --- | --- |
| dashboard routes | `apps/web/src/app/**/route.ts` |
| engine routes | `site/src/pages/**` |
| front routes | `front/src/pages/*.astro`, `front/src/pages/*.ts` |
| D1 tables | `migrations/*.sql`, replayed in filename order |

What is not: the workspace coordinator, the tenant gateway, the evidence provider, CrawlSEO,
Editorial and Cicero. Those are documented from read-only checkouts that CI does not have, so their
tables are maintained by hand. When you touch one of those services, update its page in the same
change and say which checkout you read.

To add a page with a generated table, add an entry to `DOCS_BLOCKS` keyed by the page path, with
the surfaces it carries and the relative-prefix depth, then put the markers in the page and run the
extractor.

## Tests

Each workspace owns its tests; the root only fans out.

| Command | Runs |
| --- | --- |
| `npm test` | the docs guard, then `npm run test --workspaces --if-present` |
| `npm run test:guard` | `scripts/docs/drift.test.mjs` plus the front guard tests |
| `npm run typecheck` | `tsc --noEmit` per workspace |
| `npm run lint` | eslint per workspace, zero warnings |

`apps/web` uses vitest (`vitest run`); `front` uses `node:test` with `.test.mjs` files. A guard test
is a test of a rule the runtime also applies — it imports the rule, it does not copy it.

## Commits and branches

- Work on `feat/collection-entry-delivery`; `main` is the same line and is fast-forwarded from it.
- Commit only the paths you changed. Another agent's uncommitted files are not yours, and `git add
  -A` will take them.
- Migrations are numbered in one global sequence. If `main` has gained a migration since you
  branched, renumber yours to follow it before pushing; two `0062_` files with different names
  apply in an order nobody chose.
- Fetch and rebase before pushing. Never force-push a shared branch.
- A commit message says what changed and why it is safe; the diff says how.

## Writing this reference

- State current behaviour, in the present tense, from code you read.
- Point at code as `path:line`. A claim without a pointer is a claim someone will have to
  re-verify.
- Link a plan or a decision record; never restate it as if it were shipped.
- Name a credential, never print one; write a placeholder for a value.
- Do not repeat a generated block's marker text in the prose of the same page — the extractor
  finds the block by that text.
