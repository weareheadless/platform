# weareheadless platform — Specification

Status: phase 1 is ready to implement. Phases 2 and later are fixed at contract level only.
Owner: the lead session on /SEO. Any change to this document goes through that session.

## 0. What this is

### Owner workspace interface

The dashboard uses horizontal primary navigation (Today, Website, SEO, Analytics, Posts,
Settings); secondary records remain under More. Page headings are compact so the first
viewport is reserved for useful widgets and decisions, not a marketing headline.
Today separates owner decisions on a light, high-contrast surface from the website and search
intelligence widgets, with activity below. Website edits and SEO recommendations remain
separate destinations.

The dashboard is a working product, not a brochure. Do not label a website preview "Your
website" or introduce controls with promotional headings and explanatory filler. Show the
action or the data directly. The shell inherits the front site's floating navigation, restrained
cyan/violet material accents, and its actual animated stickman, built from the same source.
Motion must respect reduced-motion preferences, leave controls usable without JavaScript,
and never obscure a decision or action.

Analytics is a separate advanced-user screen. The current platform read contract exposes
recommendation briefs and their query evidence, not the complete Search Console dataset.
Its initial screen shows paginated recommendation-level evidence, each finding's supplied
reporting window and coverage, impressions, clicks, derived CTR and average position.
Overlapping evidence must not be summed into site-wide totals; missing data and failed reads
are explicit. Complete site-wide analytics, trends and date-range reports require a supported
CrawlSEO app-to-app analytics endpoint; the interface must not fabricate those capabilities.

One system, one root, several lines. The root holds a registry (who the customers are and
how each one is known to every other system), a run ledger (what each line did for each
customer), and one web interface over both. The lines (website updates, social, articles,
newsletter) keep running where they run today.

The initial platform release was view-only. The current scope also includes owner-directed site
creation and guarded site changes through the platform's own workflows. Such changes must use
the approved queue and verification paths; they must not directly modify editorial, Cicero,
HubSpot or other lane-owned systems.

### What moves in phase 1 and what stays

Moves to Cloudflare in phase 1:
- customer identity and the mapping to every other system (bindings);
- run history from every lane (collected, normalized, stored in D1);
- the web interface, its login, and the agent-prompt rendering for opportunities.

Stays on the VPS, unchanged:
- CrawlSEO (Postgres, crawler, worker, MCP) — the data engine and the source of business
  context and opportunities. The interface reads it over HTTP and never copies it.
- editorial (`/SOCIAL/editorial`, and `/home/admin/editorial` until it is retired),
  Cicero (`/CICERO`), the social cycle (`/SOCIAL/social-cycle`), the newsletter
  (`/MCP/mcp_server/hubspot_newsletter`), the article cron (`/REAIupdate`).

### Current non-goals

No changes to lane-owned code or databases, and no unguarded site publishing. CrawlSEO remains
an app-to-app integration; tenant-specific settings must not duplicate integration endpoints,
tokens or enable flags.

## 1. Locked decisions

| Decision | Value |
|---|---|
| Repo | `github.com/weareheadless/platform`, local checkout `/home/admin/headless-platform` |
| Runtime | One Cloudflare Worker (`headless-platform`), Next.js App Router through OpenNext |
| Database | Cloudflare D1, `headless-platform`; migrations are plain SQL in `migrations/` |
| Domain | `app.weareheadless.com`, as a custom domain on the Worker. The marketing site on `weareheadless.com` is not touched |
| Interface | One interface for everyone. A user sees the customers they may see; the operator also has an "All customers" entry. There is no `/admin` vs `/app` split |
| Auth, phase 1 | One operator password (§9). Clerk replaces it in phase 2 |
| Auth, phase 2 | Clerk. One Clerk organization per customer, plus the weareheadless organization for operators |
| Getting data | Lane records are **pulled**: a VPS collector reads each lane's own records read-only and pushes normalized runs to the Worker. Two services are **called** app-to-app instead, never read through a filesystem or database: the evidence provider (research, crawl and the owner's context, composed into a pinned manifest — §7.8) and Editorial (writing and assessment — §7.8). Cicero and the VPS databases stay uncalled |
| CrawlSEO access | New read-only internal endpoints on CrawlSEO `main` (§7), called by the Worker with one bearer token |
| Agent prompt | A fixed template filled from CrawlSEO's `WorkBrief` (§8.4). No model call in phase 1 |

## 2. Architecture

```
            app.weareheadless.com (Cloudflare Worker + D1)
            ┌──────────────────────────────────────────────┐
 browser ──▶│ UI (Next/OpenNext)   /api/ingest   D1         │
            └──────▲───────────────────▲───────────────────┘
                   │ HTTPS, bearer     │ HTTPS, bearer
                   │ PLATFORM_         │ INGEST_TOKEN
                   │ INTERNAL_TOKEN    │
       ┌───────────┴─────────┐   ┌─────┴──────────────────────────────┐
       │ CrawlSEO (VPS)      │   │ headless-collector (VPS, systemd   │
       │ /api/internal/      │   │ timer, every 5 min, read-only)     │
       │   platform/*        │   │  ├ CrawlSEO jobs (via §7 endpoint)  │
       └─────────────────────┘   │  ├ social: journal + publications   │
                                 │  ├ editorial: both SQLite DBs       │
                                 │  ├ article cron report JSON         │
                                 │  └ newsletter: mcp_catalog.db       │
                                 └────────────────────────────────────┘
```

The collector is a phase 1 compromise. It reads each lane's private record, so it inherits
each lane's blind spots. Phase 2 replaces it lane by lane with runs the lanes report
themselves (§12). Keep collector code per source in its own module so a source can be
deleted without touching the others.

## 3. Rules for the implementer

1. **Do not edit** anything under `/CICERO`, `/SOCIAL/social-cycle`, `/SOCIAL/editorial`,
   `/home/admin/editorial`, `/MCP`, `/srv/content-platform` or `/REAIupdate`. Another agent
   is working in Cicero and the social cycle. You only read their files.
2. Open every SQLite source read-only: `file:<path>?mode=ro` as a URI. Never run
   `executescript`, `CREATE` or a migration against them. Note that `store.connect()` in
   the newsletter code runs `CREATE TABLE IF NOT EXISTS`; do not import it.
3. CrawlSEO work happens in a worktree of `/SEO` on a branch from `origin/main`, never in
   the `/SEO` checkout (it is on a feature branch 91 commits behind main). The CrawlSEO
   release procedure is `/SEO/deploy/README.md`; start the worker with `--env-file`
   (positional arguments silently skip the env).
4. `/tmp` is mounted `noexec`. Build and run under `/home/admin`.
5. No tenant names, domains or ids in code. They exist only in the D1 seed (§4.3) and in
   test fixtures. A rule that needs a per-customer exception is wrong.
6. **No silent truncation.** Paginate or batch everything. Where a bound is unavoidable,
   name it as a constant and show the dropped count in the UI.
7. Unknown is shown as unknown. A collector line it cannot parse becomes a run with
   `status = 'unknown'` and the raw text, never a dropped line. A source key with no
   binding becomes an unmapped run, never a guessed customer.
8. Secrets: never print them, never commit them. Worker secrets go through
   `wrangler secret put`. The collector reads `/SOCIAL/configs/headless-collector.env`.
9. Each pull request maps to one slice in §11 and states which acceptance checks it ran
   and what they showed.

## 4. Data model (D1)

### 4.1 Tables — `migrations/0001_init.sql`

```sql
CREATE TABLE customers (
  id          TEXT PRIMARY KEY,          -- slug, e.g. chosen at seed time
  name        TEXT NOT NULL,
  domain      TEXT,
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','retired')),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- How one customer is known to each outside system. One value maps to one customer;
-- one customer may hold several values for a system (that is shown as a warning).
CREATE TABLE bindings (
  customer_id TEXT NOT NULL REFERENCES customers(id),
  system      TEXT NOT NULL CHECK (system IN (
                'crawlseo_project','crawlseo_site','editorial_tenant','cicero_brand',
                'site_agent_tenant','hubspot_portal','wix_site','platform')),
  value       TEXT NOT NULL,
  note        TEXT,
  PRIMARY KEY (system, value)
);
CREATE INDEX bindings_customer ON bindings(customer_id);

-- Lanes are shell configuration: the same four for every customer.
CREATE TABLE lanes (
  id            TEXT PRIMARY KEY CHECK (id IN ('website','social','articles','newsletter')),
  name          TEXT NOT NULL,
  description   TEXT NOT NULL,
  stale_after_h INTEGER NOT NULL          -- no run for this long => "no recent run" warning
);

CREATE TABLE lane_configs (
  customer_id          TEXT NOT NULL REFERENCES customers(id),
  lane_id              TEXT NOT NULL REFERENCES lanes(id),
  enabled              INTEGER NOT NULL DEFAULT 1,
  schedule_text        TEXT,              -- phase 1: observed schedule, display only
  schedule_controlled  INTEGER NOT NULL DEFAULT 0,  -- 0 = runs on the box's own clock
  adapter              TEXT,              -- e.g. 'wix_blog', 'hubspot', 'facebook_page'
  instruction_revision INTEGER,           -- phase 2
  updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (customer_id, lane_id)
);

-- Phase 2 writes this; phase 1 creates it empty so the shape is fixed.
CREATE TABLE instruction_revisions (
  customer_id TEXT NOT NULL REFERENCES customers(id),
  lane_id     TEXT NOT NULL REFERENCES lanes(id),
  revision    INTEGER NOT NULL,
  body        TEXT NOT NULL,
  author      TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (customer_id, lane_id, revision)
);

CREATE TABLE runs (
  id            TEXT PRIMARY KEY,         -- sha256(source || ':' || source_ref), hex
  customer_id   TEXT REFERENCES customers(id),   -- NULL = unmapped
  customer_key  TEXT NOT NULL,            -- 'system:value' as the source named it
  lane_id       TEXT NOT NULL REFERENCES lanes(id),
  stage         TEXT NOT NULL,            -- lane-specific step, see §5
  status        TEXT NOT NULL CHECK (status IN (
                  'running','succeeded','failed','skipped','waiting_human','stalled','unknown')),
  started_at    TEXT,
  finished_at   TEXT,
  trigger       TEXT NOT NULL DEFAULT 'unknown' CHECK (trigger IN ('schedule','manual','unknown')),
  summary       TEXT,
  error_code    TEXT,
  error_detail  TEXT,
  cost_micros   INTEGER,
  source        TEXT NOT NULL,            -- e.g. 'editorial:social', 'journal:social-cycle'
  source_ref    TEXT NOT NULL,
  raw           TEXT,                     -- unparsed text, only when status = 'unknown'
  observed_at   TEXT NOT NULL,
  UNIQUE (source, source_ref)
);
CREATE INDEX runs_customer_lane ON runs(customer_id, lane_id, started_at DESC);
CREATE INDEX runs_status ON runs(status, started_at DESC);

CREATE TABLE run_artifacts (
  run_id        TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  artifact_key  TEXT NOT NULL,          -- sha256 of kind:url:externalId; SQLite cannot key on NULLs
  kind          TEXT NOT NULL CHECK (kind IN ('url','post','draft','render','report')),
  label         TEXT,
  url           TEXT,
  external_id   TEXT,
  live_status   INTEGER,                  -- HTTP status of a HEAD without redirects
  live_location TEXT,                     -- Location header when 3xx
  checked_at    TEXT,
  PRIMARY KEY (run_id, artifact_key)
);

CREATE TABLE login_attempts (
  ip           TEXT NOT NULL,
  window_start TEXT NOT NULL,
  count        INTEGER NOT NULL,
  PRIMARY KEY (ip, window_start)
);
```

### 4.2 Lane seed — `migrations/0002_lanes.sql`

| id | stale_after_h | description |
|---|---|---|
| website | 48 | CrawlSEO syncs, crawls, research and monthly cycle |
| social | 96 | Editor brief → editorial gate → Cicero render → Facebook Page |
| articles | 216 | Article brief → editorial → Wix Blog |
| newsletter | 216 | Weekly issue composed into HubSpot drafts; a person sends it |

### 4.3 Customer seed — `seed/customers.sql` (not a migration; run once, reviewed)

The seed is data, not code. These values were verified on the box on 2026-12-04; the
implementer re-checks each before running the seed (commands in Appendix A).

| customer id | crawlseo_project (externalProjectId) | crawlseo_site | editorial_tenant | cicero_brand | site_agent_tenant | other |
|---|---|---|---|---|---|---|
| susimacdonald | susimacdonald | cmrxqmohr0005oyk6vm88zy65 | susimacdonald | susimacdonald | — (none exists) | wix_site 56c47f5c-d185-462a-9587-bccb201763a9; hubspot_portal from the newsletter config; platform `wix` |
| atelier-harmonie | atelier-harmonie | cmulsoosk000uoyqfntc58hx5 | atelier, atelier-harmonie, cmulsoosk000uoyqfntc58hx5 | cmulsoosk000uoyqfntc58hx5, atelier | look up | platform `wix` |
| oceanicvibes | oceanicvibes | cmuriqdgv00m8oyqfit3vbvbw | oceanicvibes, cmuriqdgv00m8oyqfit3vbvbw | cmuriqdgv00m8oyqfit3vbvbw, oceanicvibes | oceanicvibes | platform from site-agent |
| astridrincon | site-ff8e9af06f56201f | look up | site-ff8e9af06f56201f, astridrincon | astridrincon | site-ff8e9af06f56201f | platform `repo` |
| casamigo | casamigo | look up | — | — | casamigo | |
| inmersion-freediving | inmersion-freediving-bb2a4e404a7fcea4 | look up | inmersion-freediving-bb2a4e404a7fcea4 | — | inmersion-freediving-bb2a4e404a7fcea4 | |
| superincompetence | site-be8225c72f3ba01a | look up | — | — | site-be8225c72f3ba01a | |
| weareheadless | weareheadless | look up | — | — | — | |
| alaguillotine | alaguillotine | look up | — | — | alaguillotine | |

Store the CrawlSEO **internal** project id (`Project.id`) as the `crawlseo_project` value,
not `externalProjectId`. Resolve it through §7.1 at seed time.

Leave out test tenants: `demo`, `ada-e2e-studio-intake-*`, and the Cicero folders
`coralpark`, `testbrand`, `liveverify`, `repro`, `designverify`. Runs from them arrive
unmapped and appear under "Unmapped", which is the intended behavior.

`lane_configs` seed, for display only (`schedule_controlled = 0`):

| customer | lane | schedule_text | adapter |
|---|---|---|---|
| every customer with a crawlseo_project | website | "Worker cycle every 6 h; monthly cycle" | crawlseo |
| every customer with a cicero_brand | social | "Mon/Wed/Fri ~06:10 (systemd social-cycle.timer)" | facebook_page |
| susimacdonald | articles | "Mon 07:30 (REAIupdate cron)" | wix_blog |
| susimacdonald | newsletter | "Mon 09:00 (MCP cron)" | hubspot |

## 5. Collector (VPS)

Location: `collector/` in the repo. Node 22 + TypeScript, run with `tsx`. Dependencies:
`better-sqlite3`, `zod`. No dependency on CrawlSEO code or its Prisma client: version skew
in CrawlSEO's client is exactly what broke a `groupBy` in production.

Run: `headless-collector.service` (oneshot) + `headless-collector.timer` (`OnCalendar=*:0/5`),
user `admin`, `EnvironmentFile=/SOCIAL/configs/headless-collector.env` with `INGEST_URL`,
`INGEST_TOKEN`, `CRAWLSEO_URL`, `PLATFORM_INTERNAL_TOKEN`, `NEWSLETTER_HUBSPOT_PORTAL`.

Each source module exports `collect(since: Date): Promise<RunInput[]>`. The entrypoint runs
every source and catches errors **per source** (one broken source never stops the rest), then
posts in batches of at most `INGEST_BATCH = 500` to `/api/ingest/runs`, and logs per source:
read, sent, unmapped, unknown. A source that throws is itself reported as one run:
`lane = <its lane>`, `stage = 'collector'`, `status = 'failed'`, `source = 'collector:<name>'`,
`customer_key = 'system:collector'` (unmapped by design). That makes a broken collector
visible in the interface.

Re-reading is cheap and idempotent: every source re-reads a fixed lookback window
(`LOOKBACK_DAYS = 14`) and the Worker upserts on `(source, source_ref)`. No cursor state in
phase 1. The first run takes a `--backfill-days 120` flag.

### 5.1 Source `crawlseo-jobs` → lane `website`

Call `GET {CRAWLSEO_URL}/api/internal/platform/jobs?since=<iso>` (§7.2), following
`nextCursor` until it is null.

| Field | Value |
|---|---|
| source | `crawlseo:jobs` |
| source_ref | job id |
| customer_key | `crawlseo_project:<projectId>`, or `crawlseo_site:<siteId>` when the job has no project |
| stage | `kind` lowercased (`gsc_sync`, `crawl`, `bundle`, …) — taken as text, never as an enum |
| status | PENDING/RUNNING → running; COMPLETED → succeeded; FAILED → failed; CANCELLED → skipped |
| started_at / finished_at | `createdAt` / `updatedAt` when status is final, else null |
| error_code | `lastErrorCode` |

### 5.2 Source `social-journal` → lane `social`

Read with `journalctl -u social-cycle.service -o json --since "<since>" --no-pager`. Group
entries by `_SYSTEMD_INVOCATION_ID`; one invocation is one cycle.

Within a cycle, a tenant result is a `MESSAGE` that matches one of:
- `^(\S+): exit (\d+)$` → result for tenant `$1`; `0` → succeeded, anything else → failed;
- `^(\S+): (\d+)/(\d+) this week, not due$` → skipped, summary `"$2/$3 this week, not due"`.

For a failed tenant, the error is the JSON object that the same cycle printed on the lines
right before that tenant's exit line. Rebuild it by joining consecutive `MESSAGE`s from
`{` to the matching `}`, then read `post.outcome`, `post.code`, `post.detail`. If no JSON
parses, keep `error_code = null` and store the joined text in `error_detail`.

| Field | Value |
|---|---|
| source | `journal:social-cycle` |
| source_ref | `<invocation id>:<tenant>` |
| customer_key | `cicero_brand:<tenant>` (the cycle prints the brand folder name) |
| stage | `cycle` |
| started_at / finished_at | first / last entry of that tenant's block (`__REALTIME_TIMESTAMP`, µs) |
| trigger | `schedule` |

Lines from the cycle that match nothing above and are not part of a JSON block are ignored
when they are progress output. A cycle where **no** tenant result line parses becomes one
`unknown` run with the cycle's last 40 messages in `raw`. The social cycle is under active
development by another agent, so its output format may change; when it does, the
interface must show `unknown`, never silence.

### 5.3 Source `cicero-publications` → lane `social`

Glob `/CICERO/brands/*/social/publications/*.json` (read-only). Fields present today:
`idempotency_key, render_id, status, provider_post_id, draft, media, caption, published_at,
instagram`.

| Field | Value |
|---|---|
| source | `cicero:publication` |
| source_ref | `<brand folder>/<file name>` |
| customer_key | `cicero_brand:<brand folder>` |
| stage | `publish` |
| status | `published` → succeeded; `scheduled` → running; anything else → unknown, with `raw` |
| started_at / finished_at | `published_at` |
| summary | first 140 characters of `caption` |
| artifacts | `post` with `external_id = provider_post_id`; `render` with `external_id = render_id` |

### 5.4 Source `editorial` → lanes `articles` and `social`

Two installs, two sources, so the duplication stays visible:

| source | DB |
|---|---|
| `editorial:social` | `/SOCIAL/editorial/var/editorial.db` |
| `editorial:home` | `/home/admin/editorial/var/editorial.db` |

Tables: `posts`, `events(id, post_id, type, data, at)`, `receipts(post_id, locale,
adapter, external_id, url, revision, verified, doc, at)`. Read posts updated inside the
lookback window. Read `tenant`, `state`, `created_at`, `updated_at` and from `brief` (JSON):
`format`, `idempotency_key`, `topic.primary_keyword`, `policy.publish`. Verify the `posts`
column names with `.schema posts` before coding.

| Field | Value |
|---|---|
| source_ref | post id |
| customer_key | `editorial_tenant:<tenant>` |
| lane / stage | `format = 'article'` → `articles` / `editorial`; `format = 'social'` → `social` / `gate` |
| status | published → succeeded; ready → succeeded for `gate`, waiting_human for `editorial`; held → waiting_human; failed → failed; cancelled → skipped; planning/researching/drafting/verifying/publishing → running, or **stalled** if `updated_at` is older than `STALL_AFTER_H = 2` |
| error_detail | `data.reason` of the latest event with `type = 'failed'` |
| summary | `topic.primary_keyword`, else `idempotency_key` |
| artifacts | one `url` per receipt: `label = locale`, `url`, `external_id` |

### 5.5 Source `article-report` → lane `articles`

Read `/REAIupdate/data/weekly_market_article_report.json` (one file, overwritten each run).

| Field | Value |
|---|---|
| source | `reaiupdate:weekly-article` |
| source_ref | `completed_at` |
| customer_key | `wix_site:<site id from the receipts' brief>`; when the report carries no site id, use `editorial_tenant:susimacdonald` **from the collector config**, not from code (`ARTICLE_REPORT_CUSTOMER_KEY` in the env file) |
| stage | `cron` |
| status | `completion_status` success → succeeded, failed → failed, else unknown |
| summary | `state` + `editorial_outcome` |
| artifacts | one `url` per entry in `receipts` |

### 5.6 Live check for URL artifacts

The collector checks each URL artifact from the last `LIVE_CHECK_DAYS = 60` once every
24 hours. The check is a `HEAD` without following redirects, 10 s timeout, a plain
`headless-collector` user agent and at most 4 requests at a time. It stores `live_status`
and `live_location`. This is a fact about the URL, not a judgment about the run.

This is what makes the 2026-12-01 Susi run visible. It reported `success` with six URLs,
and all six now return 301 to `/`.

### 5.7 Source `newsletter` → lane `newsletter`

Read `/MCP/data/mcp_catalog.db` (read-only URI), table `hubspot_newsletter_drafts
(newsletter_id, hubspot_email_id, master_email_id, content_hash, status, attempts,
last_error, created_at, updated_at)`.

| Field | Value |
|---|---|
| source | `mcp:newsletter` |
| source_ref | `newsletter_id` (e.g. `newsletter-2026-11-04-a`) |
| customer_key | `hubspot_portal:<NEWSLETTER_HUBSPOT_PORTAL>` from the env file; the table has no tenant column |
| stage | `draft` |
| status | VERIFIED → **waiting_human** (the draft exists; a person sends it); FAILED → failed; DISCARDED → skipped; anything else → running |
| error_detail | `last_error` |
| artifacts | `draft` with `external_id = hubspot_email_id` and `url = https://app.hubspot.com/email/<portal>/edit/<hubspot_email_id>/content` (verify the URL format on one real draft before shipping) |

## 6. Worker API

All JSON. Every response sets `X-Robots-Tag: noindex` and `Cache-Control: no-store`.

### 6.1 `POST /api/ingest/runs`

Auth: `Authorization: Bearer <INGEST_TOKEN>`, compared as SHA-256 digests in constant time.
401 when missing or wrong.

```ts
// packages/contracts/src/ingest.ts
const Artifact = z.object({
  kind: z.enum(["url", "post", "draft", "render", "report"]),
  label: z.string().max(200).nullish(),
  url: z.string().url().nullish(),
  externalId: z.string().max(200).nullish(),
  liveStatus: z.number().int().nullish(),
  liveLocation: z.string().max(2000).nullish(),
  checkedAt: z.string().datetime().nullish(),
});
const RunInput = z.object({
  sourceRef: z.string().min(1).max(500),
  lane: z.enum(["website", "social", "articles", "newsletter"]),
  customerKey: z.object({ system: z.string(), value: z.string() }),
  stage: z.string().min(1).max(60),
  status: z.enum(["running", "succeeded", "failed", "skipped", "waiting_human", "stalled", "unknown"]),
  startedAt: z.string().datetime().nullish(),
  finishedAt: z.string().datetime().nullish(),
  trigger: z.enum(["schedule", "manual", "unknown"]).default("unknown"),
  summary: z.string().max(500).nullish(),
  errorCode: z.string().max(100).nullish(),
  errorDetail: z.string().max(4000).nullish(),
  costMicros: z.number().int().nullish(),
  raw: z.string().max(20000).nullish(),
  artifacts: z.array(Artifact).max(50).default([]),
});
export const IngestBody = z.object({ source: z.string().min(1).max(100), runs: z.array(RunInput).max(500) });
```

Behavior: resolve `customerKey` against `bindings` (exact match on `system` and `value`;
`customer_id = NULL` when there is none). Upsert on `(source, source_ref)`. Replace the
run's artifacts wholesale, except that a `live_*` value is never overwritten with null.
One D1 batch per request. Response: `{ upserted, unmapped }`. A body that fails validation
returns 400 with the zod issues and writes nothing.

### 6.2 Read routes

Server components read D1 directly. There are no public read APIs in phase 1.

## 7. CrawlSEO endpoints (new, on CrawlSEO `main`)

All are GET and read-only, under `app/api/internal/platform/`. Auth is
`Authorization: Bearer <PLATFORM_INTERNAL_TOKEN>`, using the same digest comparison as
`app/api/internal/sites/[siteId]/crawl/route.ts`, through one shared helper. They need one
new env var, `PLATFORM_INTERNAL_TOKEN`, in `.env.local` and in each release's `.env`. They
run no paid calls and write nothing.

Use raw SQL with `kind::text` / `status::text` wherever an enum is read. The live database
holds `JobKind` values (`BUNDLE`) that `main`'s client does not know.

### 7.1 `GET /api/internal/platform/projects`
`{ items: [{ id, externalProjectId, name, status, sites: [{ id, domain, retiredAt }] }] }`

### 7.2 `GET /api/internal/platform/jobs?since=<iso>&cursor=<id>&limit=<1..500>`
`{ items: [{ id, projectId, siteId, kind, status, lastErrorCode, attempts, createdAt, updatedAt }], nextCursor }`,
ordered by `(updatedAt, id)`.

### 7.3 `GET /api/internal/platform/projects/:projectId/opportunities?status=&type=&ready=1&cursor=&limit=<1..100>`
This is a projection of `readOpportunityBoard` (`lib/opportunities/board.ts`) in its existing
order — evidence class, then score, then oldest. Filters are applied to that order, never as a
re-sort. `ready=1` keeps the rows a person can act on now; `type` keeps one detector's rows.
Response: `{ total, counts, items: [...], nextCursor }`. `total` is what the filters match.
`counts` is the whole project — `{ total, ready, byStatus, byClass, byType }` — so the
interface can say "42 new, 827 set aside" beside a page of 25 without counting the page and
calling it the project. Each item is
`{ id, title, summary, status, type, evidenceClass, score, pageUrl, newPage, queries, action, successMeasure, decisionReady, firstDetectedAt, updatedAt }`,
and carries its delivery history (`executions`, newest five) for the rows on the page.

`decisionReady` is a contract check, not a judgment. It is true when **all** of these hold:
status is `detected` or `accepted`; the row has `pageUrl` or `newPage`; `action` is
non-empty; `successMeasure` is non-empty.

### 7.4 `GET /api/internal/platform/projects/:projectId/opportunities/:id/brief`
Returns `readWorkBrief(db, projectId, id)` unchanged (`schemaVersion: "1.0"`). 404 when the
row is not in the project.

### 7.5 `GET /api/internal/platform/sites/:siteId/context`
`{ siteId, domain, language, country, audience, topics, services, competitors, brandVoice, updatedAt }`
comes from `SiteProfile`; it is the backend projection of the business facts the platform's
intake owns, and the knowledge revision it was published at, not a second editable copy. A site
without a profile returns those fields as null.

Tests: one route test per endpoint covering the 401 without a token, the 200 shape, and for
§7.2 a job whose kind is unknown to the client (seed a raw row in the test DB, or mock the
raw query). Release: `/SEO/deploy/README.md`. Verify the deployed SHA, then `curl` each
endpoint with and without the token.

### 7.6 Reading it: the platform remembers each answer for a minute
One page view used to be several reads of CrawlSEO — the feed's board, a brief per decision,
the SEO tab's board, the workspace's ready count — and every navigation paid for them again.
`lib/cache.ts` stores each response body in D1 (`integration_cache`, migration 0025) under the
request path and reuses it for the caller's TTL: 60 s for the board and a brief, 10 min for a
site's profile. The TTL is declared by the read, never guessed by the cache, and a cache that
cannot be read or written is a miss rather than an error. The table is a cache: deleting it
loses nothing, and rows older than a day are pruned as it is written to.

### 7.7 Writing the owner's record: the knowledge document
WAH owns the attributed owner facts and accepted story. The site context above is a flat
projection, last write wins. Keep the source fact revision distinct from the revision of
CrawlSEO's scoped `business-knowledge/1` projection, written through its existing
`POST /api/projects/knowledge` — not a new route. `lib/owner-knowledge.ts` publishes it on the same
save as the site context:

- Preserve a stale or reordered reply separately with its author, time, scope and original
  revision for reconciliation. It cannot replace a newer fact. Rebasing a projection write
  does not make a stale owner reply current.
- `business_profiles.revision` (migration 0028) names the declarations, not the row. It moves only
  when the declared words change, so "the revision this article was written from" is answerable and
  a save that changed nothing opens no revision.
- Each write carries `expectedRevision`, a stable `idempotencyKey` (`weareheadless:<profile>:<rev>:<hash>`)
  and provenance `{kind: "owner_input", originSystem: "weareheadless", originRecordId: <profile>,
  originRevision: <revision>}`. A 409 is rebased onto the revision the other end reported and
  retried once; it is never resent with no precondition.
- A field the owner cleared is named in `published_json.withdrawn`. The write merges submitted
  fields and cannot remove one, so this list is the only place a removal is expressible.
- The mapping is the account's single `crawlseo_project`/`crawlseo_site` binding. An account with
  two is a failure, never "use the first".
- Only exact correspondences are published: `name→businessName`, `services→services`, `market→market`,
  `brand_voice→voice`, `goals→conversionGoals`, `language→audienceLanguages`, `facts→ownerStatements`
  (the owner's own statements, the proof pool) and `brandscript→brandscript` (the story the owner
  accepted). Nothing is renamed into a field it does not mean; `audience`, `topics` and `competitors`
  stay unpublished until there is a field that means them. The order of the story's segments is the
  owner's priority order, and CrawlSEO's plan ranks its work by it (CrawlSEO docs/SPEC.md §3). Settings
  keeps the order the owner sets and never sorts it.

The route needs a `cseo_` service credential per project, with `document:write`. CrawlSEO stores
only its hash, so it is recorded once, at issuance, through `POST /api/ops/project-credential`
(operator, `OPS_TOKEN`) into `project_credentials`, which also carries the `workspace_id` the write
names. A tenant with no row publishes nothing and says `not-credentialed` in Settings; nothing is
guessed.

### 7.8 The evidence provider and Editorial (called, not read)

A content job is the platform's own workflow: the Worker asks the evidence provider for one pinned
manifest, submits that evidence to Editorial as a brief, and stores Editorial's artifact against
the job. Both are app-to-app calls with one credential each; the Worker never reads either
service's filesystem, database or a local path it returns. The tenant is a parameter of the call,
never a second endpoint or a per-tenant token.

**The evidence provider** (`EVIDENCE_PROVIDER_URL`, `EVIDENCE_PROVIDER_TOKEN`) composes a
`manifest/1` from the owner's context, the site's live crawl and research findings. The platform
names the finished research runs it wants pinned (`researchRunIds`, at most 20 on the frozen
request); a run that is not finished is a named `research_not_pinned` gap, never silently dropped.
Starting a run is `/v1/research-runs` — its own contract (purpose, question, scope, profile
revision and hash, budget, idempotency key) — and is not implicit in a compose call.
Compose is a
`POST` that answers with the manifest's id, then a `GET` returns the document the job pins — the
compose answer carries no item count, so the Worker does not read one there. The id is a
deterministic hash of what the manifest contains, so a job records the exact evidence its draft
was written from, and two jobs over unchanged evidence name the same manifest. Composing spends
money, so the budget is checked before every paid call. Gaps are named and travel in the manifest
— `site_unmapped` for a tenant with no site, `research_unavailable` for a project with no research,
`crawl_unavailable` for a crawl that could not be read — and a 5xx answer is a coded failure
(`502`), never an empty evidence set.

**Editorial** (`EDITORIAL_URL`, `EDITORIAL_TOKEN`) writes and assesses. Only its `/v1/` surface and
`/healthz` are reachable; its operator console stays internal. The platform holds one app
credential (`tenant: platform`, `tenants: ["*"]`, `read` + `write`) because it writes for whichever
tenant it is orchestrating; it cannot publish or approve. A brief carries an `idempotency_key`:
replaying it returns the same request id — a post id — with `200`, and a different payload under
the same key is `409`, so a retried job cannot produce a second article. The artifact is read by
post id through the artifact route; its assessment is Editorial's own artifact status plus the
evidence counts it was judged against, not a claim the platform makes. Wire locales are lowercase
BCP-47 (`es-419` travels whole). A `collection_entry` brief also carries the collection schema the
destination resolved — id, revision, its writable slots — and a `schemaRevision` string that is
stamped from the brief, never from the model.

**Generation ends at an artifact.** Delivery — approval, a CMS write, a receipt — is a separate
milestone with its own gates: approval names one exact artifact hash, a delivery attempt reuses one
operation key so a retry cannot create a second entry, and an attempt whose outcome is unknown is
reconciled before it is retried.

## 8. Interface

Next.js App Router, server components and Tailwind. Tables and lists over cards. No
charts in phase 1. Every page shows when its data was last ingested ("collected 3 min ago")
from `max(observed_at)`.

### 8.1 Layout
The top bar holds the customer switcher (every customer the user may see; the operator also
gets "All customers" first) and a sign-out link. The rail has Today, Website, SEO, Posts and
Settings; Autopilot, Pages and Activity sit under More. Pages open with a compact header
(name and its numbers on one line), never a statement that pushes the work down. The current customer lives in the path: `/c/<customerId>/...`,
and "All customers" is `/c/all/...`. `/` redirects to the last customer used (stored in a
cookie), or to `/c/all` for the operator.

### 8.2 Overview — `/c/:id`
- One row per lane with a config: last run (status chip, time, summary), runs in 30 days
  by status, `schedule_text` with the label "runs on the box's own clock", and a "no recent
  run" warning when `now - last started_at > stale_after_h`.
- An **Attention** list, made of facts only:
  - runs from the last 14 days that are failed, stalled, waiting_human or unknown;
  - succeeded runs whose URL artifacts **all** have `live_status` 3xx with `live_location`
    `/` or the site root ("reported success, nothing live at these URLs");
  - binding warnings: more than one value for `editorial_tenant` or `cicero_brand`; a lane
    with a config but no binding for its source system;
  - for `/c/all`, the count of unmapped runs from the last 14 days, linking to the list.

### 8.3 Runs — `/c/:id/runs`
Filters: lane, status, stage, date range. Server-side pagination, 50 per page, with the total
shown. Columns: started, customer (on `/c/all`), lane, stage, status, summary, error code.
A row opens `/c/:id/runs/:runId` with every field, `error_detail`, `raw`, artifacts with
their live status, and the source and source ref. An "Unmapped" view (`/c/all/runs?unmapped=1`)
groups unmapped runs by `customer_key` with counts.

### 8.4 SEO — `/c/:id/seo`
The recommendations are their own tab, because they are their own job: the Website tab is the
site and its editor, this is what to change about it. `/c/:id/opportunities` forwards here, so
old links, feed links and the workspace's link keep working. An account with no
`crawlseo_project` binding is told the site is not connected; nothing is invented.

The page is a work table, not a statement: one header line (name, domain, open and ready
counts), one filter line, then rows.

- Filters: Open (default), Ready, Done, Everything, each with the project's own count from
  §7.3's `counts`, and a Kind menu for the detectors. Old `tab=todo|done` and `view=everything`
  links still land.
- Columns: priority (the finding's score, with a bar), the recommendation in two lines, the
  page, the kind in the owner's words, the evidence class (Measured, Estimated, Checked,
  Unconfirmed) and the status. The board's order is kept — evidence first, then score — so a
  measurement never sits below a projection; the Priority header says so.
- 50 rows a page with "N of M"; the table uses the full page width and collapses to
  priority, recommendation and status on a phone.
- The detail view (`/c/:id/opportunities/:oppId`) shows the brief from §7.4: why it matters
  (`rationale`), what to change, the success measure, the page, the queries the page is
  actually seen for with impressions, clicks and average position ("the 8 heaviest of 37"),
  the queries the finding itself names, and earlier executions. It also shows the
  **agent prompt** with a Copy button.
- The detail view is a compact two-column work surface: the finding, evidence and proposed
  change in the main column; the next action in a distinct decision panel. The page title,
  affected URL, status and evidence class appear together. Search evidence is labeled with its
  source and reporting window; missing values are not shown as zero. The primary action says
  what it does before submission, and its helper text explains that the site is checked before
  an instruction is sent. The manual prompt is secondary and explicitly does not change the
  site. On narrow screens, the decision panel moves below the summary and above the evidence.
- **Implement it.** Offered only when the account hosts the site the brief is about (the site
  whose domain or platform address matches the brief's `pageUrl`, else the account's newest
  site) and the brief carries both an `action` and a `successMeasure`. The button is not a
  second prompt renderer: the autopilot reads the brief, the business context (§7.5) and the
  site through its own read-only MCP tools, and answers one of four ways.
  - **accept** — the message goes to the site's webmaster as the engine wrote it;
  - **adapt** — the autopilot rewrites it into a change the business can back up, then sends that;
  - **hold** — the idea needs a fact nobody has given: the owner is asked one question in the
    site's conversation, the question is shown on the idea, and the lane takes the next idea.
    The idea is looked at again once the owner writes in that conversation;
  - **refuse** — nothing is sent, and the reason is shown on the idea.
  **The second look.** After the turn, the autopilot reads the site again and checks two things:
  the change is actually there, and it says only what the business facts and the page support. A
  wrong result gets one correction message (itself grounded the same way); the result is then
  checked again. The outcome is stored on the decision (`status`: `implemented`, `verified`,
  `corrected`, `unresolved`) and every step is written to `autopilot_steps`. When a correction
  cannot be backed up, or does not fix it, the owner is asked in the site's conversation instead
  of a fact being invented. The button and the programmatic lane settle through the same code
  (`lib/autopilot-settle.ts`), so they cannot drift apart.
  **Reporting the work to CrawlSEO.** When the turn settles as `verified` or `corrected`, the
  platform reports the delivery to CrawlSEO's platform work route
  (`/api/internal/platform/projects/:projectId/opportunities/:opportunityId/work`) as
  `delivered`; an `implemented` turn whose second look could not be made is reported
  `in_progress`; `unresolved` reports nothing. The id may be an opportunity or a monthly
  initiative. The report names the platform as executor (`weareheadless`), `workKind` `content`
  for its own hosted site and `external` for a connector site, the page as `deployedUrl`, the
  turn's own summary as `note`, and is idempotent per `idea_run`, so a retry never creates a
  second execution. The platform only reports what it did; CrawlSEO owns the opportunity,
  the status and the later outcome measurement.
  An instruction is grounded before it is sent: it must list the words it rests on (quotes from
  the business facts or from what the site returned), and a second, narrow reading checks that
  those words support each sentence. A quote that does not exist, or a sentence the words do not
  carry, gets one rewrite and then becomes a hold naming the claim. The model reasons at its own
  default effort — no call asks for the maximum — and each call's `max_tokens` has to hold the
  thinking and the answer together, so the ceilings are set in the thousands.
  The decision is written to `idea_runs` before the turn, so a refusal, a failed check and a
  turn that ran all leave a row (`verdict`, `reason`, `instruction`, `message_id`, `model`).
  The turn is the same turn the chat uses (the site's container, ARCHITECTURE rule 7): code it
  writes goes through preview and the owner's publish press; CMS writes are drafts the owner
  publishes in the CMS (rule 8). An idea about a site we do not host gets no
  button — the Copy prompt below is the whole of that path.
  **Nothing inside a turn is unbounded.** The owner waits on the turn, so every call it makes has
  its own ceiling: a model call 120 s, a call to the site's MCP server 30 s, a call to the site's
  own API 60 s, a photo-library call 15 s, and a page's photo resolution 45 s together. A call that
  hangs fails and the turn goes on without it. Before this, one unanswered photo search held a
  first build until the platform killed the invocation: the site was left half-built, no answer was
  stored, and the chat stayed on "working".
  **The build runs on a queue, not in a request.** The page's action enqueues a job on
  `wh-site-jobs` (`src/lib/site-jobs.ts`) and returns at once; the queue consumer in `worker.mjs`
  makes the site and writes its first version, retrying a failed message. Measured: a request from
  a page — a `fetch` from an effect, a Server Action, even a form posted into an iframe — is cut at
  ~30 s, and the build takes 34–60 s, so it was killed mid-way, leaving a half-built site and a chat
  waiting on an answer nobody would write. `ctx.waitUntil` is shorter still (~30 s after the
  response). The page never waits on the result: it polls the site's row and conversation.
  Two platform details: the queue handler must sit on the Worker's **default export** (a named
  export leaves the consumer unattachable — "Queue handler is missing"), and the job runs inside
  `runWithCloudflareRequestContext`, because the bindings are an AsyncLocalStorage getter rather
  than a global that can be assigned.
  **A chat turn runs on the queue too.** A turn is model rounds and publishes as it goes and may
  take minutes; it used to run inside the composer's request, which is cut at ~30 s, so the send
  button greyed out and the owner's message looked ignored while the turn went on to write its
  answer, or did not. The request now stores the message and enqueues
  `{kind: "chat-turn", siteId, author, messageId}`; the job answers exactly that message
  (`runChatTurn`), and a retried delivery finds it already answered and does nothing. The chat
  shows the words and "Working on it…" at once and polls until the answer lands.
- The prompt renderer is `packages/prompt/src/render.ts`:
  `renderAgentPrompt(brief: WorkBrief, ctx: { domain: string; platform: Platform }): string`,
  where `Platform = 'wix' | 'wordpress' | 'webflow' | 'repo' | 'unknown'` comes from the
  `platform` binding (`unknown` when there is none). It is a pure function with no network
  and no model, so each output is a snapshot test. The sections, in order:
  1. **Goal**: the brief's `title`, then `action`.
  2. **Page**: `pageUrl`, or "create a new page" when `newPage` is set.
  3. **Evidence**: up to the brief's own measured queries (the brief already carries the
     count), each line with query, impressions and position, and the window in days.
  4. **What to change**: `action`, verbatim.
  5. **Do not**: a fixed list, the same for every customer. Change only this page; keep its
     URL; invent no facts, prices or claims that are not on the site; no new dependencies.
  6. **How you'll know it worked**: `successMeasure`, verbatim.
  7. **Platform notes**: a fixed text per `Platform` (Appendix B). This is shell
     configuration, not per customer.
  8. **When you're done**: report the change (URL, what changed, when). The manual prompt
     still says "send this summary to your weareheadless contact"; an Implement-it turn on a
     hosted site is reported to CrawlSEO automatically by the platform (above) instead of
     waiting for customer MCP tokens.

  A field the brief does not have renders as "not recorded". The renderer never fills a
  gap.

### 8.4a Autopilot — `/c/:id/autopilot`
Keep this page a read of `idea_runs` and `autopilot_steps`, including the original reasons,
steps and uncertain-write recovery. Link a shared question to its dependent recommendations.
A question, hold, reply or unsolicited fact change informs reconsideration only. None grants
approval, replaces an earlier action or runs it again.

The autopilot's own record, in the rail for every account (an account without a
`crawlseo_project` is told it is not connected).

- Every action it took, newest first: the idea's title, its state (done / refused / waiting on
  you / failed / sent-checking), when, and the model.
- **Why**: the decision's own sentence — why it did it, why it refused, why it stopped. A hold
  shows the question it asked; the instruction it sent is one click open.
- **The process**: the steps from `autopilot_steps` in order — sent, checked, corrected,
  settled — each with what was found. A wrong result and the correction are both shown, so a
  reader can see it caught its own mistake, or that it could not.
- Filters: all / done / refused / waiting on you / failed, with counts.
- The page is a read of `idea_runs` and `autopilot_steps` only: no model writes it, so the
  story cannot drift from the record. Each card links to the idea.
- The idea page shows the same outcome in short form (verified, corrected, or unresolved) and
  links here.

### 8.5 Settings — `/c/:id/settings`
- Lanes: enabled, schedule text, adapter.
- Business context from §7.5 as plain fields. The business facts are owned by the
  platform's intake and Settings; CrawlSEO holds a projection. The operator also gets a link
  to the CrawlSEO site's settings.
- Bindings (operator only): every system and value, with the warnings from §8.2.
- A disabled "Guidance prompt" box per lane, with the note "editable in the next release".
  This fixes where it will be.

### 8.6 Jobs and schedules — `/c/:id/jobs`

Jobs sits beside Posts in the rail. A job is a request, not a writer: its kind (article,
collection_entry, social, newsletter), the instruction in the owner's words, an optional subject,
its locales, one destination with the target it names (collection, entry id, the revision the
owner saw), a schedule (manual, once, or a five-field cron with its timezone) and delivery
(`draft` by default; `publish` still needs the approval in §7.8).

- Jobs coordinates separately authorized assignments. A Jobs schedule permits only draft
  preparation. Publication or outreach requires explicit confirmation of the exact artifact,
  action and destination (§7.8). Reject stale approval at claim and again before dispatch,
  including a change to the destination revision the owner saw.
- Preserve transactional acceptance, generation identity, leases, mapping checks, due-slot
  handling, observation-only recovery and Editorial and Cicero safeguards until a tested
  replacement can take over without a second writer. Approved schedules outside Jobs,
  including the social-cycle timer and weekly article cron, stay in force pending the
  [inventory and cutover agreed with each producer owner](MARKETING-TEAM.md#existing-work-and-conflicts).
- A tenant with no mapping for the destination is refused before anything is recorded, with the
  missing piece named (`destination_not_mapped`, `editorial_tenant_unmapped`) — never a partial
  job that fails later.
- The list shows each job's kind, destination, next run and latest outcome. A row can be paused or
  resumed, which stops future runs and does not cancel an execution already running.
- The detail view is the record: the definition and its revision; what the last run needs from a
  person; every execution with its trigger, stage, outcome and coded reason in plain words; then
  the artifact — generation key, pinned evidence manifest, Editorial post id, artifact hash,
  assessment, approval and delivery receipt, with each locale's output.
- Controls appear only when a run actually needs a decision: approve this exact artifact, or check
  whether an ambiguous write reached the site.
- The schedule editor shows the next runs it would produce before it is saved, and the sweep is
  due-slot based: a slot missed while nothing was running is reported as missed, never replayed.

**One assistant, two operations.** The platform's assistant edits the website with the site tools
— a hero, an About page, a service page, a paragraph — and makes no Editorial call for that. When
the owner asks for an identifiable content item (a new article or a new edition, a collection
entry, a social post, a newsletter), it calls `content_job_create`. That explicit owner request
permits preparation of that one job only. Answering a question grants no such permission.
An immediate request records
the job and enqueues its first execution; a scheduled request records its schedule without
running early. The chat returns a job link immediately, never waits for generation, and reports
queue failure honestly. Draft-only requests need no destination; generation ends at the artifact,
not a CMS write. No copy is generated in the chat tool and nothing is published by that tool.
The boundary is pinned by a test table
(`content-job-routing.ts`) and stated to the model, so it does not depend on which tool happens to
be available in a turn.

A confirmed Editorial `queued` state remains visible and does not consume the writer's polling
window. Reads that fail or a writer that stops progressing still have the bounded polling
window; expiry retains the post id for observation-only recovery, never a second draft.

## 9. Auth, phase 1

- Worker secrets: `OPERATOR_PASSWORD_HASH` (PBKDF2-SHA256, 100,000 iterations, 16-byte salt,
  stored as `pbkdf2$<iter>$<salt b64>$<hash b64>`) and `SESSION_SECRET` (32 random bytes).
  Add `scripts/hash-password.ts` to produce the hash.
- `POST /login` takes a password form field. On success it sets the cookie `hp_session`
  (HttpOnly, Secure, SameSite=Lax, Path=/, 12 h), whose value is a base64url payload
  `{ sub: "operator", role: "operator", exp }` plus its HMAC-SHA256.
- Rate limit: 5 failed attempts per IP (`CF-Connecting-IP`) per 15-minute window, enforced in
  `login_attempts`. Over the limit it returns 429.
- Middleware: every route except `/login`, `/api/ingest/runs` and static assets requires a
  valid session; otherwise it redirects to `/login`.
- One access function for everything: `canSee(session, customerId): boolean`. In phase 1 it is
  true for the operator. Every page and query goes through it, so Clerk replaces only this
  function and the session reader.
- The password is generated at deploy time, set with `wrangler secret put`, and handed to the
  user privately. It never appears in the repo, a log or a PR.

## 10. Repo layout and tooling

```
apps/web/            Next.js app (OpenNext → Worker), wrangler.jsonc
packages/contracts/  zod schemas: ingest, WorkBrief (copied type of CrawlSEO's, versioned)
packages/prompt/     renderAgentPrompt + platform notes + snapshot tests
collector/           sources/*.ts, index.ts, systemd/ unit + timer
migrations/          D1 SQL
seed/                customers.sql (reviewed data, no secrets)
docs/SPEC.md         this file
AGENTS.md            rules for agents working in this repo
```

The repo uses npm workspaces, TypeScript strict, Vitest and ESLint. CI (GitHub Actions)
runs typecheck, lint, tests and `opennextjs-cloudflare build` on every PR. Deploys are by
hand with `wrangler deploy` from a clean checkout of `main`, recording the commit SHA in the
Worker's `vars.RELEASE_SHA`.

Cloudflare: the account behind the `weareheadless.workers.dev` subdomain. The API token
lives in `/SOCIAL/configs/cloudflare.env`; check it has Workers, D1 and DNS edit rights for
the `weareheadless.com` zone before PR 8.

## 11. Phase 1 slices (one PR each, in order)

| # | Slice | Done when (run it, paste what it showed) |
|---|---|---|
| 1 | Scaffold: workspaces, Next + OpenNext, D1 binding, migrations 0001–0002, contracts package, CI | `wrangler d1 migrations apply --local` succeeds; CI is green; `npm test` passes |
| 2 | Auth + layout + switcher + empty pages over local D1 with fixture rows | Login works; a wrong password 5× gives 429; every page redirects to `/login` without a session; `canSee` has a unit test |
| 3 | Ingest route + Runs + Overview reading D1 | Posting the fixture batch twice leaves row counts unchanged; an unknown binding lands as unmapped; an invalid body returns 400 and writes nothing |
| 4 | CrawlSEO endpoints §7.1–7.2 (in `/SEO`, its own PR) + collector `crawlseo-jobs` + release | `curl` without a token → 401; with it, jobs include `kind: "BUNDLE"` without error; the collector against a local Worker shows website runs for 9 customers |
| 5 | Collectors `social-journal` + `cicero-publications` | On the real box, 2026-12-04 shows atelier-harmonie **failed** `CICERO_REFUSED`, oceanicvibes **failed** `CICERO_REFUSED`, susimacdonald **skipped** "4/3 this week, not due" |
| 6 | Collectors `editorial` (both installs) + `article-report` + live check | `post_8482dab8baaf4674` (source `editorial:home`) shows **stalled** with 6 URL artifacts all 301 → `/`; the 2026-12-01 report run is succeeded and appears in Attention as "reported success, nothing live"; atelier-harmonie shows the "2 editorial tenants" warning |
| 7 | Collector `newsletter` | 4 or more issues since 2026-11-04, each in the status the DB holds; VERIFIED ones are waiting_human |
| 8 | CrawlSEO endpoints §7.3–7.5 (in `/SEO`) + Opportunities + Settings + prompt renderer | For susimacdonald, `total` equals the CrawlSEO board's count for the same filter; one Wix brief renders a prompt matching its snapshot; a brief missing `successMeasure` renders "not recorded" |
| 9 | Deploy: D1 remote, secrets, custom domain `app.weareheadless.com`, collector systemd timer, seed | Live login works; "collected N min ago" < 10 min; checks 5–7 hold on the live site; `git status` is unchanged in `/CICERO`, `/SOCIAL/social-cycle`, `/SOCIAL/editorial`, `/MCP` |

Slices 4 and 8 change CrawlSEO; each one is released through its procedure and verified on
the live host before the platform slice that depends on it ships.

## 12. Later phases (contract level, not ready to implement)

**Phase 2 — Clerk, guidance prompts and lanes reporting their own runs.**
- Clerk replaces §9: the `weareheadless` organization means operator; a customer
  organization's `publicMetadata.customerId` gives `canSee`.
- Guidance prompts become editable per customer and lane, each save a new
  `instruction_revisions` row.
- Lanes call `POST /api/runs` (start and finish) with the instruction revision they used. As
  each lane does, its collector module is deleted.
- Customers may hold CrawlSEO MCP tokens with `seo:read`, `analytics:read`, `crawl:read`,
  `connector:read`, `connector:write` (decide and report, no spend). They never get
  `seo:research:request` or `crawl:run`.

**Phase 3 — one scheduler.**
- The Worker's cron trigger decides what is due from `lane_configs`. One VPS
  `headless-runner` claims due runs with a lease, then runs the lane command with the customer
  and instruction.
- The systemd social timer and the article and newsletter crontabs are removed.
- CrawlSEO's `articleMinIntervalDays` and `articleTaskLimitPerMonth` stay as spending guards.

**Phase 4 — one home for instructions.**
- Editorial `voices/*.json` and the newsletter's voice constant are replaced by the lane
  instruction the runner passes in.
- The newsletter goes through the editorial gate.
- HubSpot becomes an adapter value, not code.

**Phase 5 — Stripe and optional ports.**
- Stripe billing on the Clerk organization.
- Lanes that are only HTTP plus a model may move to Worker consumers.
- Cicero rendering, the crawler and Postgres stay on the VPS.

## 13. Repairs track (outside this repo, in parallel; the interface shows each as a fact until fixed)

| # | Repair | Where | Owner / gate |
|---|---|---|---|
| R1 | Release gate: fail a CrawlSEO build when Prisma enums or migrations differ from the live DB; reconcile the 4 migrations applied live but missing on `main` (`20261111140000_agenda_snapshot`, `20261111140500_agenda_snapshot_meta`, `20261121150000_research_finding_demand_queries`, `20261121160000_job_kind_bundle`) | `/SEO` | lead |
| R2 | Editorial publish is idempotent: a retry for a post updates its existing Wix post, never creates a new slug | `/SOCIAL/editorial` | lead |
| R3 | Retire `/home/admin/editorial`: point the REAIupdate cron at `/SOCIAL/editorial` with a `susimacdonald`-scoped token | `/REAIupdate`, editorial | after R2 |
| R4 | 301 the six dead 2026-12-01 Susi slugs to the live article | Wix | **needs the user's approval** |
| R5 | Social cycle exits non-zero when a tenant fails; brand folders named consistently, with `brand.json` for every real brand | social cycle, Cicero | the agent working on Cicero; send it a note, don't edit |
| R6 | Susi's blog sitemap lists every post as `/post/post/…` (114/114), each a redirect | Wix | investigate |
| R7 | Rotate the GitHub token embedded in `/home/admin/ghbuild/site`'s `origin` URL | GitHub | the user |

## Appendix A — Re-check commands for the seed

```bash
# CrawlSEO projects and sites (after slice 4, prefer GET /api/internal/platform/projects)
cd /SEO && set -a && . ./.env.local && set +a && node -e 'const {PrismaClient}=require("@prisma/client");const p=new PrismaClient();p.project.findMany({select:{id:true,externalProjectId:true,sites:{select:{id:true,domain:true}}}}).then(r=>{console.log(JSON.stringify(r,null,1));return p.$disconnect()})'
# Editorial tenants per install
sqlite3 "file:/SOCIAL/editorial/var/editorial.db?mode=ro" "select tenant,count(*) from posts group by 1"
sqlite3 "file:/home/admin/editorial/var/editorial.db?mode=ro" "select tenant,count(*) from posts group by 1"
# Cicero brand folders and the site id each declares
for d in /CICERO/brands/*/; do echo "$(basename $d) $(python3 -c "import json;print(json.load(open('$d/brand.json')).get('crawlseo_site_id'))" 2>/dev/null || echo NO-brand.json)"; done
# site-agent tenants
python3 -c "import json;print(list(json.load(open('/SOCIAL/site-agent-api/websites/tenants.json'))))"
```

## Appendix B — Platform notes (shell configuration)

- **wix**: "This site runs on Wix. Edit the page in the Wix editor or through the Wix
  site's connected repository if it has one. Page SEO title and description are set per
  page in Wix's SEO settings. Publish the site after the change; Wix edits are drafts until
  published."
- **wordpress**: "This site runs on WordPress. Edit the page in the block editor; set the
  SEO title and description in the SEO plugin's panel for that page."
- **repo**: "This site is built from a code repository. Make the change on a branch, keep
  the URL unchanged, open a pull request, and deploy through the site's normal pipeline."
- **unknown**: "The platform is not recorded. Make the change wherever this page is
  edited, keep the URL unchanged, and publish."
