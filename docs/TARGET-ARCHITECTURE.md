# Target architecture (one page)

> **Dated snapshot (2026-12-10)** — decision history, not current truth; the developer reference in `docs/dev/` is current.

Decided 2026-12-10. This is the whole operating model. The current state, findings and
per-service detail are in `INVENTORY-2026-12-10.md` — that file is reference, not a plan.

The test for anything new: **does it make this page longer?** If yes, it is not the target.

## The target in one line

**Cloudflare serves every customer request. One box runs the batch, the state and the
interactive work. Nothing else runs.**

## What runs

| # | Thing | Where | Cadence | How it ships |
| --- | --- | --- | --- | --- |
| 1 | Platform app + customer sites (WfP) | Cloudflare | request | `npm run deploy` |
| 2 | Site engine/front releases | Cloudflare R2 | on change | `packages/sites/scripts/release.mjs` (canary gate) |
| 3 | Workspace — chat and edits | box :3025 | interactive, capped | `stack up platform-api` |
| 4 | CrawlSEO app + database | box | always-on read API | `/SEO/deploy/README.md` |
| 5 | CrawlSEO worker + crawler | box | **nightly window, 00:00–06:00** | timer, stops at RuntimeMaxSec |
| 6 | Lanes — editorial, social, Cicero, site-intel | box | small APIs | `stack up <name>` |

Wix editor sites are not a service: a build script, a packet, an API call. It exists until
headless has parity and then stops. Wix **headless** is the target, not a lane.

Six is the number of **shapes**, not the number of ideas. A product is not retired because
it is not in the table — it gets a home in one of the six, or a kill switch. What stops is
a process nobody declared: an always-on service with no owner, no schedule and no way to
pause it.

## Products are not processes

Every product the business runs fits one of three cheap shapes:

- **A timer** — starts, does the batch, exits. Costs nothing at rest. This is the default
  for content generation, crawls, lead scans, newsletters.
- **A small API** — only if something calls it while a user waits (editorial, social,
  Cicero, site-intel).
- **Always-on** — only for state that must answer at any moment (CrawlSEO's database and
  read API, the workspace).

An "always-on mystery", the fourth shape, is the one being removed. If Lemmy, lead_engine
or content-platform is still making money or customers, it stays — declared, on a timer or
a unit, with one command to stop it. If it is not, it stops and the repo stays.

## The rule

1. **Customer requests never touch the box.** Cloudflare or nothing.
2. **Work over ~30 seconds is a timer or a turn**, never inside a request or a page wait.
3. **One build or deploy at a time, none during 09:00–19:00.** Two concurrent deploys are
   what made the box unresponsive, not any single process.
4. **If it is not in the table above, it is not running.** A process not in `stack.yaml`
   is a finding.

## Capacity and money

- 2 workspace turns at once; 1 shared browser; queue the rest. The box has 15 GiB and the
  rest of it belongs to Postgres and the lanes.
- CrawlSEO's read contract is cached in nginx, so the collector's five-minute poll and the
  dashboard keep answering during the window, an app restart or a short outage. Writes are
  never cached; they wait for CrawlSEO to be up.
- Disk: a tenant costs ~1.6 GB. Keep at most 20 GB of checkouts and revisions.
- Money: Cloudflare (usage), the VPS (fixed), tokens (variable). Target for the $19 plan:
  **< $3/month per site** in tokens + hosted infra. That number does not exist yet —
  meter tokens per turn before selling more seats, because until then pricing is a guess.

## The only three phases

**Now (free):** stop the unowned processes — the 14 static servers, the retired nginx
hosts, `.bak` secrets, the orphaned shells. Every remaining side system gets a declared
home (timer or unit) **or** a stop-and-observe, never a delete. Restore check on the Vultr
snapshot, nightly logical dump. Rotate the PAT in `/CICERO`. Cap turns at 2. Meter tokens.

**This month:** one build/deploy lane outside working hours; CrawlSEO nightly window;
shared Chromium and idle server reaping; prune revisions and `/home/admin` archives.

**When it hurts:** move the workspace to an auto-stop container with a volume per tenant.
Only when turns exceed ~20/day. Never a second permanent server.

## What "simple" means here

Six runnables, one timer mechanism (`stack.yaml`), one secret file per service, one
backup, one deploy command each. No Kubernetes, no second box, no per-tenant branches,
no control plane, no queue service to babysit.

## The two decisions that make it smaller

1. For each side system — Lemmy, lead_engine, content-platform (`/REAIupdate`, `/MCP`) —
   say **"makes money/customers today"** or **"history"**. The first gets a declared home
   (a timer is enough); the second gets stopped and kept as a repo. Nothing is deleted on
   the first day.
2. What **headless parity** means for a Wix customer, so the editor lane has an end date
   instead of drifting forever.
