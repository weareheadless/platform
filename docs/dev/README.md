# Developer reference

This is the map a coding agent needs before changing the platform: what runs where, which file
owns a behaviour, and which surface is generated so it cannot drift from the code. It describes
the code as it is on `feat/collection-entry-delivery`. It is not a plan and not a spec; where a
decision has a history, the page links to `docs/ARCHITECTURE.md`, `docs/SPEC.md` or the relevant
`docs/*.md` instead of restating it.

Start here:

| Page | Answers |
| --- | --- |
| [system-map](system-map.md) | Which repositories, Workers, containers and external apps exist, and how a request reaches each. |
| [architecture](architecture.md) | The request and job paths inside the dashboard, the tenant model, and which module owns which behaviour. |
| [site-standard](site-standard.md) | What `siteStandard: 1` and `contentContract: content-v1` require of a site. |
| [data-model](data-model.md) | The effective D1 schema, migration rules, and where credentials live (names only). |
| [api/](api/README.md) | One page per HTTP surface: dashboard, engine, front template, workspace coordinator, tenant gateway, evidence, CrawlSEO, Editorial, Cicero. |
| [lifecycles](lifecycles.md) | Queue jobs, publish operations, content jobs, releases, reviews, cron sweeps. |
| [operations](operations.md) | Deploy, migrate, configure, verify, and what each environment variable name means. |
| [contributing](contributing.md) | How to change code and the reference together; the drift check. |
| [QUESTIONS](QUESTIONS.md) | Twenty acceptance questions with answers, used to grade this reference. |
| [preview-review-host](preview-review-host.md) | **Shipped:** the origin a held review is served from — one staged-build input over live content, how it is authorized, what was retired, and the passed gates. |
| [ingestion-api](../INGESTION-API.md) | **Proposed, not shipped (step 11):** the shared external ingestion contract, schema additions and test plan. |

## Source of truth

| What | Where | Access |
| --- | --- | --- |
| Dashboard, engine, front template, migrations | `apps/web`, `site`, `front`, `migrations` in this checkout | read/write |
| Deployed services (coordinator, gateway, Editorial, Cicero) | `/srv/headless-platform` | read-only |
| CrawlSEO | `/SEO/.releases/web/current` (Next app) and `/SEO/.releases/worker/current` | read-only |
| Evidence provider | `../evidence-provider` (`/home/admin/evidence-provider`) | read/write |
| Credential names | `ops/credentials.yaml` in `hp-credential-registry` | names only |

When a page here and a checkout disagree, the checkout wins: run `npm run docs:extract` and
commit the result.

## Generated blocks

Four pages carry tables that are extracted from code, not typed by hand:

- `api/dashboard.md`, `api/engine.md`, `api/front.md` list every route the extractor finds in
  `apps/web/src/app/**/route.ts`, `site/src/pages/**` and `front/src/pages/**`.
- `data-model.md` lists the effective D1 tables after replaying `migrations/*.sql`.

`npm run docs:extract` rewrites those blocks; `npm run docs:check` fails when one is stale.
`npm run test:guard` runs the check, and the root `npm test` runs the guard first. External
surfaces (workspace, gateway, evidence, CrawlSEO, Editorial, Cicero) are documented from their
read-only checkouts and are not part of the automated check, because CI does not have those
checkouts.

## Conventions

- Point at code as `path:line` in backticks; links in generated blocks are relative and open the
  line on GitHub.
- Name a credential, never print it. Use the binding (for example `OPS_TOKEN`) or the store entry
  (`ops-token`), both of which are names.
- State current behaviour. If a document describes work that has not shipped, it belongs in the
  plan, not here.
