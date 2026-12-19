# Inventory, 2026-12-10

> **Dated snapshot (2026-12-10)** — decision history, not current truth; the developer reference in `docs/dev/` is current.

Reference for `TARGET-ARCHITECTURE.md`. Verified on the live host: 6 vCPU, 15 GiB RAM,
25 GiB swap (22 in use), 300 GB disk (253 used), load average 19–22 under normal
concurrent agent work.

## Product boundaries

| Product | Serves | Runtime | Data of record | Source |
| --- | --- | --- | --- | --- |
| Platform app | customers, operator | Cloudflare Worker `headless-platform` | D1 `headless-platform` | `weareheadless/platform` |
| Customer sites | visitors | WfP `wh-sites` via `wh-dispatch` | per-site D1 + R2 | engine/front releases in R2 |
| Workspace | owner chat and edits | box :3025 | SQLite `workspace.db`, tenant checkouts | `/srv/headless-platform` |
| CrawlSEO | platform + its users | box | Postgres `seo-db-1` | `weareheadless/crawlseo` (`/SEO`) |
| Editorial | lanes | box :8790 | SQLite | `weareheadless/editorial` |
| Social cycle | lanes | box :3020 | SQLite | `weareheadless/crawlseo` |
| CICERO | lanes | box :8101 | its own store | `weareheadless/cicero` |
| Site Intel | operator | box :3015 (stack, since 2026-12-10) | none — reads CrawlSEO | `weareheadless/site-intel` |
| Wix headless (target) | customers | Cloudflare / customer repo | the site repo | `<customer>-headless` |
| Wix editor (transition) | customers still on Editor | box builds packets, Wix serves | Wix, packets | `weareheadless/wix-site-bridge` |

## Running now, with resident memory

| Process | Port | RSS | Declared |
| --- | --- | --- | --- |
| nginx | 80/443 | — | not in `stack.yaml` |
| `headless-platform-api` | 3025 | 208 MB + turns | yes |
| `editorial` | 8790 | 17 MB | yes |
| `social-cycle-api` (CrawlSEO API) | 3020 | 21 MB | yes |
| `cicero-web` | 8101 | 7 MB | yes |
| `site-intel` | 3015 | ~200 MB | yes (moved 2026-12-10) |
| `site-agent-api` (legacy) | 3014 | 114 MB | yes, legacy |
| Postgres `seo-db-1` | 5432 on 0.0.0.0 | steady | docker |
| pm2 `crawlseo` | 3001 | Next app | no |
| pm2 `crawlseo-mcp` | 3006 | 3 MB | no |
| systemd `crawlseo-worker` (00:00–06:00) | — | **1.4 GB**, only during the window | yes, timer `crawlseo-worker.timer` |
| pm2 `admin_app`, `mcp_server`, `mcp_jobs`, `mcp_scanner`, `mcp_landing` | 8002 | 30–100 MB | no |

A workspace turn is one process tree: `opencode run` (~0.6 GB), the tenant's `astro dev`
(~0.3–0.6 GB) after a render, a Playwright Chromium per render. Turns are serialised per
tenant, **unbounded across tenants**.

## Debt running today

- CrawlSEO's internal platform read contract is cached in nginx
  (`/etc/nginx/conf.d/crawlseo-cache.conf` + a location in `helloada.app.conf`; copies in
  `/srv/headless-platform/nginx/`). Verified MISS then HIT. Reads and the collector's poll
  survive the nightly window and app restarts; writes wait.
- **Stopped 2026-12-10, retained for rollback:** `lemmy-*` containers (1 user, 1 post,
  no comments — an unused install), `lead_engine-api-1` (was on 0.0.0.0:8080; the UFW
  allowance is gone), `codex-unified-intelligence-validation`. Containers and volumes
  are kept; delete them after a week of quiet.
- content-platform is **declared** as of 2026-12-10 (`research-*` entries; pm2 names
  `admin_app`, `mcp_server`, `mcp_jobs`, `mcp_scanner`, `mcp_landing`, `mcp_admin`). Its
  two pollers are the first candidates for a timer when that group is next touched.
- **Reaped 2026-12-10:** 23 processes with a deleted working directory (ad-hoc
  `http.server`s under `/tmp`, two orphaned Next servers from deleted `/SEO` releases,
  one on 0.0.0.0:3012). `/home/admin/bin/reap-deleted-servers.sh` runs daily at 05:10 and
  only touches `/tmp` processes older than an hour.
- **Ada:** `ada-chat` is live and serving (`/ada/chat/meta` 200). `ada-main` (autonomous
  loop, failing since 25 Sep on an unopenable database) and `ada-opencode` (515 MB, 0
  connections) were stopped and disabled; restart them with `systemctl enable --now
  ada-main ada-opencode` if the bot is revived.
- `/SOCIAL` (56 GB) has **no git remote**; `/SOCIAL/editorial` and `/SOCIAL/social-cycle`
  are second checkouts of repos also deployed from `/srv`.
- nginx confs enabled for retired hosts (`chat.casamigo.net.retired`, forum, astrid preview).
  The forum conf is disabled (2026-12-10); `forum.alaguillotine.com` now falls to the default
  server and answers 502 until its DNS record is removed or a 410 page is served.
- `/home/admin/*` archives: 7.8 GB media, 3.3 GB spikes, 2.2 GB scratch, 2 GB gbuild.
- Two orphaned CPU users found on 2026-12-10: a 21 h `wrangler tail` shell (killed) and a
  17 h `python3 -` in `/home/admin/costa-atlas-spikes/heights`.

Retirement is **stop, verify, then delete**, one item at a time. If stopping something
breaks a page, the finding is that it was a product nobody documented.

## Housekeeping

Two host jobs, both in `/home/admin/bin/` and in the admin crontab:

- `reap-deleted-servers.sh` — daily 05:10. Kills processes whose cwd is a deleted path
  under `/tmp` and that are older than an hour. Mounts nothing else.
- `housekeeping.sh --apply` — Sundays 05:40. Removes `/tmp/opencode` entries older than 7
  days, `~/.cache/opencode-tmp/opencode` worktrees older than 10, `node-compile-cache`
  older than 10, CrawlSEO releases beyond current + 2 that are older than 14 days, tenant
  preview revisions beyond the newest 2 older than 14 days, vacuums the journal to 14
  days, prunes dangling Docker images. Reports (never deletes) `/home/admin` archives and
  Docker volumes. Dry run with `housekeeping.sh` alone.

First run reclaimed ~0.9 GB from `/tmp/opencode` (4.6 → 3.7 GB); the 12 GB of agent
worktrees under `~/.cache/opencode-tmp` is all younger than the 10-day window.

## Filesystem and repos

| Path | What | Rule |
| --- | --- | --- |
| `/home/admin/headless-platform` | platform source monorepo | the only place platform code is edited |
| `/srv/headless-platform` | stack root: `apps/`, `env/`, `instances/`, `systemd/`, `stack.yaml` | one manifest, one CLI |
| `.../instances/platform/data/websites/<tenant>/` | checkout, `agent-node-modules`, `agent-revisions`, `agent-opencode` | one folder per tenant; owner's uncommitted work lives here |
| `/srv/headless-platform/apps/site-intel` | portfolio dashboard checkout | same rule as the other apps |
| `/SEO` | CrawlSEO checkout | never edit on `main`; releases per its README |
| `/SOCIAL`, `/CICERO`, `/MCP`, `/REAIupdate`, `/srv/content-platform` | lane sources | one deployed owner each; second checkouts removed |
| `/home/admin/<customer>-headless` | customer source repo | one repo per customer |
| `/home/admin/wix-site-bridge/sites/<alias>` | Wix manifest + state | packets built here |
| `/SOCIAL/configs`, `/srv/headless-platform/env` | secrets | one 0600 file per service |

Branches deployed on 2026-12-10 (a branch deployed for more than a day is an uncut release):

- `weareheadless/platform` @ `feat/collection-entry-delivery`
- `weareheadless/headless-platform` @ `main`
- `weareheadless/crawlseo` @ `release/analytics-totals-20261209` (`/SEO`), `storyboard-beats` (`/SOCIAL/social-cycle`)
- `weareheadless/editorial` @ `feat/collection-entry-schema`
- `weareheadless/cicero` @ `storyboard-beats`
- `weareheadless/content-platform` @ `p4-city-guides-editorial`

## Security findings

1. A GitHub PAT is embedded in a git remote URL (`/CICERO`). Rotate, purge the URL.
2. Backups are Vultr daily VM snapshots only. A snapshot covers disk failure, not a corrupt
   dump, a bad migration, or a folder deleted a week ago. Add logical dumps, keep 7 daily +
   4 weekly, restore one per month.
3. Postgres published on `0.0.0.0:5432` (`seo-db-1`). UFW blocks inbound except
   22/8080/50051, so it is not internet-open — still bind it to 127.0.0.1 and drop the
   `8080` allowance.
4. SSH allows root login and password auth. Key-only, no root.
5. Secret copies: `editorial.env.bak-*`, `host-credentials.yaml.bak*`, `.dev.vars`. One
   file per service, 0600, the rest deleted.
6. One Cloudflare token for DNS, Workers, R2, D1, Registrar and WfP. Split by purpose.
7. One LLM key for all tenants, no per-turn metering, no cap.
8. Tenant isolation is sound and worth keeping: fresh `HOME` per turn, allowlisted env,
   per-tenant `XDG_DATA_HOME`, one key passed in, no operator config.

## Cost lines

| Line | Amount | Status |
| --- | --- | --- |
| Cloudflare Workers Paid (Queues, D1, R2, Browser Rendering) | from $5 + usage | verify Billing → Workers |
| Workers for Platforms add-on | paid add-on | verify on the same page |
| VPS (6 vCPU / 15 GiB / 300 GB) | provider invoice | verify |
| Domains | registrar | verify |
| Clerk | free tier likely | verify |
| Stripe | 2.9% + 30¢ per charge | known |
| LLM tokens | **unmeasured** | measure per turn |
| Backups | Vultr snapshot included; logical dumps add storage | decide target |
| Usage container (later) | ~$0.03/h at 2 vCPU / 4 GB + volume | estimate |

$19 plan leaves ~$18.15 after Stripe. A site should cost under $3/month in tokens and
hosted infra to leave room for support.
