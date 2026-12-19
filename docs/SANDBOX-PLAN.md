# Sandboxes: implementation plan

Rev 2, 2026-12-11. Replaces rev 1 after reading the code. Supersedes the "workspace runs on
the box" row of `TARGET-ARCHITECTURE.md` when phase 5 lands.

## 0. The goal, in your words

> The platform connects to the tenant's own sandbox. The agent is spawned when the user is
> active, can trigger subagents for processing, delivers, and if the user goes inactive the
> sandbox is killed.

Concretely that is four acceptance statements, and nothing else is in scope:

1. Sending a message runs the turn **inside the tenant's sandbox**; nothing on the box executes
   an agent.
2. Opening the chat **starts** the sandbox before she types (`POST /v1/workspace/wake`).
3. **Subagents are the harness's job**, unchanged: `opencode` spawns them inside the turn. The
   platform does not schedule, lease or merge them.
4. **5 minutes after a turn ends with no new activity the container is destroyed**, and the
   dashboard says so in one line.

## 1. What the code actually does today — the facts that decide the design

Read in `/srv/headless-platform/apps/platform-workspace/` and the dashboard.

| Fact | Where | Consequence for the sandbox |
| --- | --- | --- |
| One thread per job, a per-tenant `locks[]` held for the whole turn; duplicate messages dedupe onto the running job | `app.py:254–335` | One turn per tenant is already the rule. No leases to invent. |
| The agent is `opencode run` as a subprocess; stdout is JSON lines parsed in Python; a watchdog kills the process **group**; transcript kept in `agent-runs/last-turn.jsonl` | `runner.py:543–658` | The box must still parse the stream and write steps/timings. The sandbox streams lines over HTTP; the parser does not move. |
| Turn `HOME` is destroyed each turn; the **session store lives outside it** at `<checkout>.parent/agent-opencode` (15 MB `opencode.db`), exposed as `XDG_DATA_HOME` | `runner.py:78–99, 405–416` | This is the memory of the conversation. If it dies with the container, every turn starts cold. It must be persisted. |
| Credentials are seeded per attempt from the operator's store into that data dir (`opencode.db` `credential` rows); `auth.json` is not read | `runner.py:428–440`, `providers.seed_credential` | The key travels per attempt, in memory, and is written inside the container only for the attempt. |
| `revisions.prepare` builds a snapshot from `git archive HEAD` + the working diff, then **symlinks the tenant's `node_modules`** (measured 1.5 GB) installed by `npm ci` from the lockfile, timeout 1800 s | `revisions.py:359–434, 472–490` | A cold sandbox **cannot** re-install dependencies on every start. This is the single biggest correction to rev 1. |
| `preview.env` (Wix/Payload secrets) is copied into each snapshot as `.env.local` and read only by the site's loopback runtime | `revisions.py:439–454` | Secrets must travel per tenant into the sandbox, never into the image. |
| `serve` starts one `astro dev` **per prepared identity**, on a free port; `render` captures six viewports synchronously in the request thread | `revisions.py:1258+`, `preview.py` | In the container: fixed internal port, and **at most two** site servers — the current identity and the one the turn just left, which is what an edit-then-look needs. A third stops the oldest. |
| The site needs node ≥ 22.23.4 and today runs it as `npx -y node@24` | `revisions.py:874–894` | The image ships node 24. |
| Browser tools, `bin/render`, `bin/preview` and `skills/` are on the turn's PATH from the box | `runner.py:342–400` | All of it must be in the image; none of it is tenant-specific. |
| Dashboard: polls `/chat/conversations/{id}`, and reads `/working-copy`, `/preview`, `/revision/{id}/files` | `apps/web/src/lib/site-agent-api.ts` | Those four must keep working from wherever they are served. |

The checkout is cloned with **one org-wide read-only deploy key** (`~/.ssh/github_weareheadless_ed25519`
on the box), the same key for every tenant, with the tenant mapped by repository name — the
private repository needs it, an anonymous clone is refused. Pushing is the dashboard's GitHub
integration, never the workspace. So the sandbox needs the read key as one Worker secret and no
write access anywhere, which rules out a draft branch and points at R2.

## 2. The split: coordinator and site worker

Both are the same repository and the same image. The difference is which routes are mounted.

| Path | Served by | Why there |
| --- | --- | --- |
| `/chat`, `/chat/status`, `/chat/conversations*` | **coordinator** (box) | Jobs and messages must outlive a killed sandbox; SQLite is on the box. |
| `/preview`, `/prepare`, `/preview/{identity}/{route}`, `/render`, `/working-copy`, `/revision/{identity}/files` | **site worker** (sandbox) | They need the checkout, the snapshot, the browser and `astro dev`. |
| `/healthz` | Worker | Edge answers before any container exists. |

```
owner ──▶ dashboard ──▶ workspace.weareheadless.com  (Worker `headless-workspace`)
                          ├─ /v1/workspace/chat*       ──▶ box:3025 (coordinator)
                          ├─ /v1/workspace/preview|render|prepare|working-copy|revision
                          │                              ──▶ TenantSandbox (DO) ──▶ container:8788
                          └─ /healthz                  ──▶ edge
```

Phase 0 does this split **on the box**: `create_app(role="coordinator"|"site")`, one config
value, both roles in one process today. Nothing about the product changes; it makes the
container a deployment rather than a rewrite.

## 3. The interface

Four methods. Rev 1 had six, including a generic `exec`; that was a shell for no reason and is
gone.

```python
class Sandbox(Protocol):
    def ensure(self, tenant: Tenant) -> SandboxState: ...      # start or wake; idempotent
    def status(self, tenant: Tenant) -> SandboxState: ...      # never starts anything
    def stop(self, tenant: Tenant) -> None: ...
    def run_attempt(self, tenant: Tenant, attempt: Attempt) -> Iterator[Event]: ...
```

```python
@dataclass(frozen=True)
class Attempt:
    prompt: str          # turn_prompt(...) output, already built by the coordinator
    history: list[dict]  # stored transcript, the fallback when the session is new
    session_id: str      # session_id_for(tenant, conversation)
    model: str           # e.g. "opencode/deepseek/deepseek-v4.1-flash"
    provider: str        # "opencode" | "commandcode" | ...
    credential: str      # this attempt's key, in memory only
    preview_env: dict[str, str] | None
    timeout_seconds: int
```

`Event` is the same three shapes the parser already produces: `{"step": text}`,
`{"tool": {name, start, end}}`, `{"done": {prose, returncode, terminal_error, timed_out}}`.

**The provider chain stays on the box.** `providers.candidates`, the exhaustion classifier and
the balance knowledge live there; the coordinator makes one `run_attempt` per provider, exactly
as it makes one subprocess per provider today. `LocalSandbox.run_attempt` is today's `_attempt`;
`CloudflareSandbox.run_attempt` POSTs to the sandbox and yields what comes back.

## 4. What runs in the container

Image (`Dockerfile.sandbox` at the repository root; built and pushed by `wrangler deploy` from
`sandbox/wrangler.sandbox.jsonc`):

- node 24, git, python3 with the workspace's dependencies in `/opt/venv`, ripgrep, jq
- two Chromium builds on purpose: 1234 for Python `playwright`, 1259 for `playwright-cli`
- `opencode` 2.4.6, and an empty store it created (`/opt/platform/opencode-empty.db`) so a fresh
  container can seed a credential before the CLI has ever run
- `bin/` and `skills/` from the one shared source (`/opt/platform/bin`, `/opt/platform/skills`)

There is **no warm npm cache**. The first bootstrap clones the tenant's repository and runs
`npm ci` (1.5 GB): ~100–147 s on Cloudflare. That work belongs to the snapshot, so a restore
skips it.

Entry: the container starts idle; `bin/sandbox-bootstrap` (run by the Worker) writes
`/workspace/state/workspace.yaml` and `preview.env`, starts
`PLATFORM_ROLE=site python3 -m platform_workspace` on 8788, and calls `/prepare` with
`{"serve": false}`. The site role is the same app as the coordinator, one role flag.

Paths inside: `/workspace/site` (checkout), `/workspace/agent-revisions` (prepared snapshots),
`/workspace/agent-node-modules` (1.5 GB, per tenant), `/workspace/agent-opencode` (session store),
`/workspace/state` (config, `preview.env`, site-role log).

## 5. Persistence and lifecycle

The filesystem question has a one-answer solution: **snapshots**. `snapshotContainer()` saves the
writable root filesystem — checkout, `node_modules`, the session store, everything except mounted
buckets and running processes — and `start({snapshot})` creates the next instance from it.
Cloudflare does not restore on its own, so the app does it: snapshot before the instance stops,
pass the id on the next start.

That means **no tar, no R2 for the 1.5 GB or the 15 MB**. The filesystem is simply not rebuilt.

| What | How it survives |
| --- | --- |
| checkout, edits, `node_modules`, session store | one snapshot at idle stop; `start({snapshot})` on wake |
| the turn's own state | processes do not survive a snapshot, so `astro dev` is started again on wake (~3 s), and no turn is ever resumed mid-flight |
| anything the snapshot cannot save (mounted buckets, `/run`) | nothing of ours lives there |
| a snapshot older than 30 days | it expires. One small R2 object per tenant — `HEAD + diff`, 28 MB, written on each stop — restores the *work*; dependencies reinstall with `npm ci` (minutes, rare, and only for a tenant dormant for a month) |

Lifecycle, using the platform's own primitives:

- `ensure` on `POST /v1/workspace/wake` (the dashboard opening the chat) and on every chat send.
- `setInactivityTimeout()` is **not** used as the idle mechanism: an idle instance is billed, up to
  6 hours, which is exactly what "kill when inactive" is meant to avoid.
- **Heartbeat while a turn runs.** A quiet stream is not activity: the model can think for
  minutes and a tool can run for ninety seconds, and Cloudflare does not count code inside the
  instance as activity. So while `state=working` an alarm runs **every 60 s** and only reschedules
  — handling an alarm is what keeps the DO, and therefore the instance, active. This is
  Cloudflare's own documented pattern for background work.
- The idle alarm (5 minutes after the last use) snapshots and calls `destroy()`. A running turn is
  never killed by it: `state=working` reschedules.
- A turn may not run forever. `turn_timeout_seconds` is 1800 today; the DO enforces a 35-minute
  ceiling *and* "no turn event for 10 minutes" → snapshot, `destroy()`, job ends with "the
  workspace stopped", retryable. That is the only path that can kill a live turn.
- The DO restarts (deploy, eviction) without its timeout, so the constructor re-arms the alarm from
  stored `lastUsedAt` and the last snapshot id. The snapshot id lives in DO storage, not memory.
- One sandbox per tenant, `TenantSandbox` named `tenant:<id>`.

Billing consequence, stated honestly: a snapshot is free (beta), an idle instance is not. Killing
at 5 minutes is what makes idle cost $0; a 6-hour timeout would cost ~22¢ per idle stretch.

### A turn that is cut mid-work

This is already the behaviour today, not something the sandbox introduces: `workspace.yaml` sets
`turn_timeout_seconds: 1800`, so a turn past 30 minutes is killed on the box. The heaviest turn
measured (26 min 40 s) came within four minutes of it. What changes with the sandbox is that a cut
can be made lossless and invisible:

1. **Snapshot before the kill, never after.** At the ceiling the DO snapshots, then destroys. The
   working tree, the session store and `node_modules` come back exactly as they were.
2. **The files were never lost in the first place.** The turn edits a real working tree; the
   snapshot is of that tree. A cut loses *the agent's plan*, not its work.
3. **Auto-continue once.** The coordinator sees the job end at the ceiling with a dirty tree and
   enqueues one continuation with the same session and prompt "you were interrupted; continue from
   the working copy". The dashboard shows `Continuing — your workspace was restarted`. Capped at
   two continuations, then it stops and says so.
4. **The continuation verifies before it edits.** Its first look is the preview: a cut mid-edit can
   leave the tree not building, and the agent must see that error before adding to it.
5. **One safety copy per turn.** At turn start the coordinator writes `git stash create`-equivalent
   (`HEAD + diff`, 28 MB) to `/workspace/checkpoints/turn-<id>.tar`. A cut that leaves a broken
   tree can be reverted to the state the owner last saw. Local only, no credential.

Cost of a 30-minute turn is 2–4¢; a redesigned page that needs two continuations is under 10¢.

## 6. Parallel subagents

Nothing to build on the platform. `opencode` already spawns subagents inside a turn; they run
as child sessions in the same container and report to the same agent. What the sandbox must do
is not get in the way:

- **Memory**: `standard-1` is 4 GiB. One `astro dev` ≈ 400 MB, one Chromium ≈ 350 MB. Cap
  concurrent subagents at 3 in the instructions, not in infrastructure.
- **Browser sessions**: each subagent names its own `playwright-cli` session (`plan1`, `plan2`),
  which the harness supports; two agents on one session name fight over the same page.
- **Concurrency**: the tenant lock already allows one *turn* at a time. Subagents live inside
  that turn, so there is no second writer.

Measured today: three parallel proposal workers finished in 95 s against 893 s for the same
three plans sequentially. That is the business case for the CPU, and it needs no API.

## 7. Status

`GET {prefix}/chat/status` gains one field, read from the DO — no new stream:

```json
"sandbox": {
  "state": "absent|starting|ready|working|stopping|failed",
  "startedAt": "2026-12-11T16:02:11Z",
  "lastUsedAt": "2026-12-11T16:04:02Z",
  "warm": "snapshot|clone|install",
  "activeJobId": 42,
  "coldStartMs": 14200,
  "error": null
}
```

Dashboard, five strings and nothing else: `Starts when you send a message` · `Starting — about
20 s` · `Working` · `Ready` · `Could not start — try again`. No instance picker, no cost, no
phase names.

## 8. Phases

| # | Work | Est. | Acceptance |
| --- | --- | --- | --- |
| 0 | Split the app into coordinator/site roles; a `Sandbox` interface with `LocalSandbox`; the chain stays on the box | ½ d | 101 tests green; a real turn behaves exactly as today; no Cloudflare import outside `sandbox/cloudflare.py` |
| 1 | Image + `TenantSandbox` DO + `headless-workspace` routes `ensure`/`status`/`stop`; site role in the container | 1 d | disposable tenant: `ensure` → site role answers `/healthz` and `/preview` with a real revision; `stop` → 0 running; `ensure` again with snapshot `< 15 s` |
| 2 | `run_attempt` streaming; credential per attempt; steps and timings land in the same tables | 1 d | one real chat turn through the sandbox; `jobs.timings_json` shows `sandbox.ensure`, `turn.*`; the reply names a revision that matches the checkout; kill the container mid-turn → the job ends with a sentence, and a retry works |
| 3 | Edge routing for the site role; tenant token verified once and cached in the DO; dashboard base URL switched to `workspace.weareheadless.com` | ½ d | `bin/preview` and `bin/render` work from inside the turn; the owner's frame is served by the container, not the box; 401 without a token |
| 4 | Wake on chat open, idle alarm, snapshot before `destroy()`, `start({snapshot})`, R2 draft backup, status field + UI line | ½ d | open the chat: `starting` within 1 s and `ready` ≤ 20 s; idle 6 min → `absent`, 0 containers; the next message keeps the same conversation (session store restored from the snapshot) |
| 5 | Cutover by inheritance, delete the box's site routes, update `TARGET-ARCHITECTURE.md` | ½ d | every tenant on the sandbox without a per-tenant step; rollback is `SANDBOX_PROVIDER=local` |

`SANDBOX_PROVIDER` is one environment value for the whole platform, not a tenant key.

## 9. What rev 1 got wrong, and what is cut

**Wrong:**

- “The disk is disposable, a cold sandbox re-clones.” It cannot: 1.5 GB of dependencies and a
  15 MB session store. The whole filesystem is snapshotted and restored instead; nothing is
  rebuilt on wake.
- “A draft branch records uncommitted work.” The workspace holds no GitHub credential by
  design; a branch would need one. The snapshot carries the tree, and one small R2 `HEAD + diff`
  object covers the 30-day expiry.
- “Preview on port 4321.” `serve` assigns a port per identity; the container needs a fixed
  internal port and at most two site servers, as §1 describes.
- “Credentials seeded as today.” Today the seeding runs in the box process with access to the
  operator's store. In the sandbox the key must travel per attempt in the request and be
  scrubbed with the turn.

**Cut:** generic `exec` in the interface; writer/reader leases and revision pinning; the
`SandboxRegistry` DO and nightly reaper; a 5-minute autosave; cost in the status payload; a
container file API; moving the coordinator in this plan.

## 10. Numbers

| Measure | Target |
| --- | --- |
| `ensure` from snapshot | ≤ 20 s p50 (filesystem restore + `astro dev`) |
| `ensure` with no snapshot (30-day expiry) | ≤ 180 s, logged and rare |
| preview TTFB, edge → container | ≤ 400 ms p50 |
| idle | 0 containers, $0 |
| a 5-minute turn on `standard-1` | ≤ 0.6¢ |
| turn shape | unchanged: one writer, 3 subagents max |

If three Chromium plus `astro dev` push p95 over `standard-1`, move to `standard-2` before
adding any queue.

## 11. Open questions

1. Does `snapshotContainer()` + `start({snapshot})` round-trip a 1.5 GB filesystem within the
   target, and is the restore lazy? Phase 1 measures it; it is now the only persistence path.
2. Does a snapshot taken while `astro dev` is running leave a usable tree? It should (files only),
   but the plan starts the server fresh on wake so it does not depend on it.
3. Should the site role keep the full tenant token check, or trust the Worker's verification
   cached for 60 s? (Proposed: the Worker verifies once against the coordinator; the container
   trusts the Worker.)

## 12. Cost control: nothing is spawned without a kill path

The sandbox is the first part of this platform that costs money **while it exists**. The rules
below are part of the design, not hygiene:

1. **Phase 0 and the image build spawn nothing.** The first container in this plan is the phase-1
   probe, one instance, for minutes.
2. **Every test that starts a container destroys it in the same script** — `try/finally`, not an
   alarm. The 5-minute alarm is production idleness, not test cleanup.
3. **A probe is named `probe-<purpose>-<stamp>`.** The `TenantSandbox` name is the handle; there is
   no anonymous sandbox.
4. **The evidence is the last line of the test:** `wrangler containers list` shows the app and
   `wrangler containers instances <id>` shows zero running. Paste it into the commit message.
5. **No cron, no automation, no "sweeper" deploys before phase 4 is reviewed.** A buggy reaper that
   starts things is worse than no reaper.
6. **Probe turns use a dummy provider key.** A real key appears only in a real turn, only in the
   attempt's memory.
7. **Decommissioning is a command, not a habit:** `wrangler containers delete <id>`, then
   `wrangler delete` for the Worker; then `wrangler containers list` must be empty.
8. **One container at a time in tests.** Three Chromium inside one is the most a probe should ever
   do; parallel probes would prove nothing and bill twice.

## 13. Phase 4, specified

Written while phase 2 lands, so the next units are unambiguous.

### 4a. The coordinator boots a cold sandbox

`CloudflareSandbox.ensure(tenant)` becomes: `POST /sandbox/{t}/ensure`; if the answer is
`running: false` **and** the DO has no bootstrap in storage, send `POST /sandbox/{t}/bootstrap`
with exactly:

| Key | Source on the coordinator |
| --- | --- |
| `TENANT_ID`, `TENANT_REPO`, `TENANT_BRANCH` | the tenant record |
| `TENANT_TOKEN` | `tenant.token` |
| `PREVIEW_ENV_B64` | `base64(tenant.preview_env read as bytes)` — the file already exists per tenant |
| `SSH_KEY_B64` | `base64(PLATFORM_GITHUB_READ_KEY_PATH read as bytes)` — one platform value, not per tenant |
| `SITE_DIR=/workspace/site`, `STATE_DIR=/workspace/state`, `PORT=8788` | constants |

The DO stores a hash of the bootstrap (repo + branch + token) in its storage, so a second
`ensure` does not re-run the clone; a changed repository or token replaces it. Bootstrap failure
is a `TurnError` sentence: "your workspace could not be prepared: <step>".

**Acceptance:** with the container stopped and the DO storage cleared, one `ensure` reaches
`running: true` and the site role answers `/healthz` in ≤ 220 s cold; a second `ensure` inside the
same instance returns in ≤ 1 s and does not clone again.

### 4b. Wake on open, idle alarm, snapshot

- `POST {prefix}/wake` on the coordinator: `ensure(tenant)` and return the `SandboxState`.
  The dashboard calls it when the chat opens (fire-and-forget, ignore the result) and the composer
  shows `Starting — about 20 s`.
- The DO keeps `lastUsedAt` in storage, updated by `ensure`, `turn`, and every proxied preview
  request. An alarm at `lastUsedAt + 5 min` does: if `state == working` → reschedule `+60 s`;
  else `snapshotContainer({name: "tenant-<id>"})`, store the id, `destroy()`.
- While a turn streams: an alarm every 60 s, reschedule only. That is what keeps the instance
  alive through a quiet model.
- The constructor re-arms the alarm from `lastUsedAt` and starts from the stored snapshot when the
  instance is gone: `start({ containerSnapshot })`.
- Ceiling: a turn may not exceed `min(timeout_seconds + 300, 3600)`; past it, snapshot, destroy,
  `TurnError("the workspace stopped before finishing")`, retryable. No turn event for 10 minutes
  is the same outcome earlier.

**Acceptance:** open the chat with the container stopped → `starting` within 1 s, `ready` ≤ 220 s
cold / ≤ 20 s warm; six idle minutes → `absent`, 0 live instances, a snapshot id in storage; the
next `ensure` restores the same checkout and session store without cloning; a 12-minute quiet turn
is not destroyed (alarm evidence in the journal).

### 4c. The owner's status line

`GET {prefix}/chat/status` gains `sandbox: {state, startedAt, lastUsedAt, warm, coldStartMs,
activeJobId, error}`. The dashboard reads it from the poll it already makes and renders exactly
one of:

| State | Text |
| --- | --- |
| `absent` | `Starts when you send a message` |
| `starting` | `Starting your workspace — about 20 seconds` |
| `ready` | `Ready` |
| `working` | `Working` |
| `failed` | `Could not start — try again` (with a retry that calls `/wake`) |

No instance type, no cost, no revision, no phase names. When the field is missing, render nothing —
so the UI ships before the coordinator does.

**Acceptance:** each state appears for the right call; `absent` after six idle minutes; a killed
container shows `failed` with the retry; nothing about sandboxes appears outside this line.

## 14. Deployed and measured — 12 Dec

`headless-sandbox` (DO `TenantSandbox`, image `images.workspace`, `standard-2`: 1 vCPU / 6 GiB /
12 GB) is deployed. The probe is `sandbox/scripts/smoke.py`: a second coordinator on 3026, its
own store under `~/.cache/opencode-tmp/sandbox-test`, one tenant `probe-test` whose repository is
cloned read-only into the container. `smoke.py run` does wake → turn → six idle minutes → wake →
turn; `smoke.py preview` confirms the frame; `smoke.py stop` is the kill path. The live service
(`role=all`, provider unset, tenant `susimacdonald`) is untouched by all of it.

| Measured | Value |
| --- | --- |
| cold wake (clone + npm ci + prepare) | 68–87 s (141 s on the first, colder image pull) |
| wake from snapshot | 3.3–3.7 s |
| question turn ("what does the heading say") | 18.3–24.4 s, 5–9 tools, 1–5 s tool time |
| idle | 6 min → `absent`, `warm: "snapshot"`, 0 interfaces |
| second turn in the same session, restored disk | 6.3–8.3 s |
| frame through the coordinator | state 0.24 s; first frame 0.24 s "starting"; page 1.23 MB, 0.8–1.3 s |
| stop | 0 live instances once the last one settles |

The 400 s turn that prompted this section (12 Dec) was 359 s in tools: `preview` 104 s starting
the dev runtime, `render` 180.6 s drawing six viewports, the rest greps for a heading the source
already held. Two changes, no new mechanism: the every-turn brief now says content questions
come from the repository and the look tools are for appearance (19 lines, tour moved to
`site-design`), and `render` draws one width unless `--widths` asks for more.

The coordinator serves the site half through the Worker when `role="coordinator"` and the
provider is `cloudflare` (`/preview`, `/working-copy`, `/prepare`, `/render`,
`/preview/<id>/<route>`), so the dashboard's URLs do not change. The live flip still waits for
two things: a staging dashboard built with the wake/status line, and a release path from a
sandbox revision (nothing here pushes; a change lives in the container until that exists).

## 15. The release path, proven 13 Dec

A change that a turn writes in a container is not on the box, and the release code reads the
reviewed tree over the site-agent API. Two places still assumed otherwise:

* the coordinator had no `/revision/{identity}/files` route, so staging would have answered "the
  revision could not be read" for every sandbox revision;
* the Worker let `/preview`, `/working-copy`, `/prepare` and `/render` through with the tenant's
  token, but not the revision read, which fell through to the service-token check (401).

Both are one line each now, and the coordinator's turn thread no longer tries to prepare a
revision on a host that has no checkout (`site` guards the block; the container prepares its own).

The proof runs on a repository that is not a customer's: `weareheadless/release-probe`, a copy of
a site's source whose `build.yml` only prints the commit it was asked to build. The probe tenant
`release-probe` (port 3027, `~/.cache/opencode-tmp/release-probe`) clones it through the platform's
read key, and `sandbox/scripts/release-probe.py` does wake → a turn that writes one file →
prepare → reading that revision's files back **through the coordinator and the Worker**. The
dashboard's own `stageRevision` then commits those files over the revision's base commit
(`apps/web/tests/release-probe.integration.test.ts`, run only with `RELEASE_PROBE_RESULT` and
`RELEASE_PROBE_TOKEN` set).

| Measured | Value |
| --- | --- |
| wake from snapshot | 3.40 s |
| one turn, "write `release-probe.txt` containing probe" | 14.30 s |
| revision read through the Worker | `rev-b03a44792bf13842`, `release-probe.txt` = `probe`, 5 bytes |
| staging: blobs, tree, commit, branch | 4.36 s, branch `webmaster/add-the-release-probe-file-b03a4479` |

Staging was the half that was missing, and the press works too. `startRelease` merges the staged
tree and dispatches `build.yml`; without pull-request write on the credential it dispatches the
branch itself, which the review showed, so nothing weaker is built. The probe's run
(`49112351401`) is on `webmaster/add-the-release-probe-file-b03a4479` at `08cb05a`, succeeded,
and its commit contains exactly `release-probe.txt` — the file the turn wrote in the container.

| Pressed | Value |
| --- | --- |
| staging (blobs, tree, commit, branch) | 1.7 s |
| release: dispatch, run found, `succeeded` | 12.3 s |

One bug fell out of doing it for real. With no pull request the release row recorded the branch
*name* as `sha`, and `refreshRelease` looks for the run by `head_sha=<sha>` — a name matches no
run, so such a release would sit at "dispatched" forever however well the build went. The row now
names the staged commit and the dispatch uses that branch as its `ref`, so the run's head is the
commit that was reviewed and the release confirms itself. A test holds that path
(`site-stage.test.ts`, "builds its own branch…"). The credential needed Actions write, which the
platform token now has.

Nothing in the path touches a customer's repository, workflow or website: the probe repository
is the only remote it writes to. The live flip now waits only for a staging dashboard built with
the wake/status line (committed on `main` of the dashboard — `01fc01a`) and the user's go.

## 16. The flip, 13 Dec

The dashboard was deployed first (`headless-platform`, version `86a9d4d6`; migrations unchanged). The
status line is invisible there until the host reports a sandbox block, so that deploy changed
nothing an owner could see.

The switch itself is two app-level lines in `/srv/headless-platform/env/site-agent-platform.env`,
identical for every tenant, and a restart of `headless-platform-api`:

```
PLATFORM_ROLE=coordinator
SANDBOX_PROVIDER=cloudflare
```

The unit has restarted since; `env/site-agent-platform.env.before-sandbox-flip` is the file without
them, and putting it back and restarting is the whole revert. The box checkout is left in place.

Measured on the live tenant (`susimacdonald`), first wake ever:

| Measured | Value |
| --- | --- |
| status before any wake | `absent` |
| cold wake (clone, `npm ci`, prepare) | 44 s |
| status after | `ready`, `warm: disk` |
| working copy through the coordinator | clean, revision `rev-d67c0a55` prepared from `db6e951` |
| preview through the coordinator | 1.22 MB, 200, the site's own title |
| `www.susimacdonald.com` | 200, untouched |

One thing the flip would have lost, and did not. The live checkout was not clean: `Header.astro`,
`views/HomeJournal.astro` and `docs/DESIGN.md` held an unreleased design change, the one a proposed
row in her dashboard still names (`rev-e6a580cea07da240`). A container starts from the repository,
so that working copy was not in it, and the window could no longer draw the revision she was
reviewing. The three files were copied into the container's checkout over the operator `exec`
route — byte for byte (same md5), which is why the prepared revision's identity is exactly the one
her row names and the design window shows her change again. This is a one-off preservation of a
tenant's uncommitted work during the switch, not a mechanism: the rule stays that a container's
working copy comes from the repository, and a change belongs on a staged branch before a tenant's
workspace moves.

What is left is her first real turn in the container, and then the same flip is already true for
every tenant: nothing in it is per-tenant but the identity in the config.

## 17. The preview's scripts, and a way out of the frame

Two things the owner reported from the live site, both in the design window.

**The preview's module graph 404'd.** The document arrived, the page's own HTML and CSS were
right, but the scripts never ran: the dev server writes its module specifiers root-absolute
(`import "/@id/astro:env/client"`, `from "/@fs/…/node_modules/…"`, `import "/src/scripts/x.ts"`,
and `url(/fonts/…)` inside a style module), and a root-absolute path resolves against whoever
served the document — the dashboard's own root, where none of those exist. The workspace now
points them at the revision's mount (`/v1/workspace/preview/<identity>/…`) in the document and in
every JS/CSS body it serves, and the dashboard's asset proxy moves that mount to its own asset
path (`rewriteModule`). Measured on her change: 22 failed requests before, **0 after**, 13 module
scripts running, the header lockup, hero motion and WhatsApp button all alive.

The trap in the fix is worth knowing: the document's attribute rewrite already mounts a
stylesheet's `url(/fonts/…)`, so the module pass must not prefix it again (a double-mounted URL
404s, which is what the first attempt did). A sentinel holds the mount aside while the patterns
run, and `test_revisions.py` pins both that and the escaped `url(\"/fonts/…\")` form Astro's dev
style modules use.

**A sleeping workspace is not a broken change.** The container is destroyed after five idle
minutes, and the owner's page draws the frame before its own wake has finished. That first request
used to come back 503, fall through to the approximation, and print "this change cannot be drawn"
about a change that was prepared and fine — likely the rest of what "broken" meant. The frame now
answers that 503 with "your preview is starting", asks the workspace to come up itself (the same
`POST /wake` the chat fires, so an open preview tab is enough), and looks again every two seconds.

**A way out of the frame.** The window is one panel; the owner asked to see a preview full
screen. The toolbar now carries `Open preview ↗` beside `Live site ↗`, pointing at the frame
document itself (same token, same revision) in a new tab. It is offered only while a change is
being previewed.

### What the image deploy taught us

Replacing the site role's code means deploying the image, and an image deploy does **not** reach a
container that is later restored from a snapshot: the snapshot is a disk, and the disk holds
`/opt/platform/app` as well as the checkout, so a snapshot taken before the deploy restores the old
code. Observed directly: after the deploy, a snapshot wake still answered with the previous
revisions.py (no sentinel); a fresh start (stop, then wake) answered with the new one. The cost of a
fresh start is the disk: the checkout is re-cloned and uncommitted work has to be carried again
(§16). So: stage or carry a tenant's working copy before an image deploy, or accept the cold
bootstrap. A marker that drops a snapshot taken with an older image is the obvious follow-up; it is
not built.
