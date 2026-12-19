# OpenCode parity: the deployed workspace against the operator's own session

Status: evidence for Slice B of `docs/WORKSPACE-EDITING-IMPLEMENTATION-PLAN.md`. Read-only
investigation plus the changes it justified. No deployment.

The owner's correction governs this: she runs OpenCode through the platform API, so she has
the same harness the operator has and must behave like it. This file records where the
deployed invocation differed, what it cost, what was changed, and what proves it. Each row
carries **Evidence**, **Why it matters**, **Correction** and **Test**.

## How this was measured

| | |
|---|---|
| OpenCode | `v2.4.6` at `/home/admin/.opencode/bin/opencode` (`opencode --version`, `opencode run --help`) |
| Platform invocation | `/srv/headless-platform/apps/platform-workspace/platform_workspace/runner.py`, `opencode run --standalone --auto --format json --print-logs --log-level error --model <p/m>` |
| Operator invocation | the same binary, the same subcommand, plus the operator's own config, skills and MCP servers |
| Model | `openrouter/deepseek/deepseek-v4.1-flash` (the tenant's configured model; also this session's) |
| Scratch repository | `/home/admin/scratch-sliceb/checkout` (a throwaway git repo; no site, no tenant data) |
| Probe isolation | `env -i` with only the variables `runner.py::_PASSTHROUGH` allows, a fresh `HOME` per turn and a persistent `XDG_DATA_HOME` |

Two traps had to be cleared before any of it was trustworthy:

- **Ambient environment.** `openchamber` exports `OPENCODE_CONFIG`, `OPENCODE_CLIENT`,
  `OPENCODE_SESSION_ID`, `OPENCHAMBER_*` and `OPENCODE_PASSWORD` into every shell. A probe that
  inherits them registers the OpenChamber client's tool providers and its managed config, so it
  measures the operator's harness by accident. Every probe below uses `env -i`. The platform's
  `_PASSTHROUGH` whitelist already excludes all of them, so a real tenant turn does not inherit
  them either — this is verified below, not assumed.
- **The named session.** `--session <id>` accepts any id and *creates* it when it does not exist.
  Every event in `--format json` carries `sessionID`, and the session row is in
  `$XDG_DATA_HOME/opencode/opencode.db` (tables `session_v2`, `session`).

## Findings

| Dimension | Verdict |
|---|---|
| CLI vs API transport | **Same harness; no change needed** — see §1 |
| Session creation and continuation | **Differed; corrected** — see §2 |
| History and prior tool results | **Differed; corrected** — see §2 |
| Image input end to end | **Works; verified** — see §3 |
| PATH and browser/runtime | **Differed; corrected** — see §4 |
| Tool discovery and schemas | **Differs by design** (operator MCP/skills vs tenant `render`) — see §5 |
| Working directory and AGENTS.md | Same — see §6 |
| Agent, provider/model, variant | Same — see §7 |
| Compaction | **Differs; not corrected** (no measured behavioural cost) — see §8 |
| Skills and MCP availability | **Deliberate difference** — see §5 |
| Permissions and credentials | Same shape, tenant-scoped — see §9 |
| Error, timeout, cancellation | **Improved** — see §10 |

## §1 CLI versus API transport: the CLI already is the API

**Evidence.** `opencode run --standalone` starts OpenCode's own private HTTP server and talks to
it over that API; `--print-logs` marks the stream with the server's role. Events on stdout are
the server's event stream (`step_start`, `tool_use`, `text`, `step_finish`, `error`), each
carrying `sessionID`, `messageID`, `partID` and, for tools, `state.time.start/end`. The
deployed invocation and the operator's own are the same subcommand of the same binary.

**Why it matters.** Switching the platform to drive the HTTP API directly would add a server
lifecycle, port allocation, health checks and its own auth to manage, and would not move the
session boundary — which the probes show is `XDG_DATA_HOME`, not the transport (§2).

**Correction.** None. Transport is unchanged, on evidence.

**Test.** No test: a change that is not made does not need one. The session probes below run
through the CLI and prove the boundary.

## §2 Session creation and continuation (the central difference)

**Evidence.**

- `runner.py` passed no session flag. Each turn ran `opencode run … "<brief>\n\nOwner: …"`, so
  OpenCode created a new session; `_isolated_env` pointed `XDG_DATA_HOME` at `home/data` inside
  the turn's temporary HOME and then `shutil.rmtree`d it. Nothing OpenCode-side survived a turn.
  Only `history[-8:]` — eight flattened messages with no tool results, no screenshots, no session
  state — went into the prompt.
- Measured with `env -i`, a fresh HOME per turn and a persistent data directory: turn 1 in
  `home1` ("Remember this code: PLUMBUS") creates `ses_sliceb_xhome`; turn 2 from a **different**
  `home2` with the same `XDG_DATA_HOME` answers `PLUMBUS` (`select id,title,directory from
  session_v2` → `ses_sliceb_xhome|Code PLUMBUS|…`). The session survives HOME being thrown away;
  only the data directory has to persist.
- `--session <id>` with an id that exists continues it (turn 2 of the first probe answered
  `4711`); with an id that does not exist it creates it.

**Why it matters.** This is the whole gap the owner named. A follow-up turn that cannot see the
previous turn's tool results re-derives the design, re-reads the files and re-draws the pictures —
which is exactly the shape of the slow turn in the plan (36 tool calls, a repeated pixel
comparison). It is also why the earlier work needed a `_working_copy` diff pasted into the prompt:
prompt text standing in for state.

**Correction.** `runner.session_id_for(tenant, conversation)` derives one id per tenant and
platform conversation; `runner.session_data_dir(tenant)` moves `XDG_DATA_HOME` to
`<tenant checkout parent>/agent-opencode`, which `workspace.yaml` already isolates per tenant;
`run_turn` passes `--session <id>` and computes `session_exists()` from the tenant's own
`opencode.db` (read-only, defensive). A turn whose session exists is a continuation and replays
nothing; a turn whose session is missing (`session_exists` false: a new conversation, a wiped
state directory, or a conversation written before this change, which has no session stored) is
given the transcript fallback and the brief. The binding is stored on the conversation row
(`store.py` migration adds `conversations.opencode_session`) *before* the turn runs, so it
survives a service restart and a retried request reuses it.

**Test.** `tests/test_sessions.py` (determinism, tenant isolation, missing/wiped/unfamiliar
store, the data-directory contract, the resumed prompt replaying nothing) and
`tests/test_app.py` (one conversation keeps one session across two turns; two tenants never
share one; the binding survives `Store.close()`/reopen). The live continuity demonstration is in
"Measured" below.

## §3 Image input end to end: pixels, not a path

**Evidence.** `read` on a PNG returns a tool state whose metadata `content` is
`[{"type":"text","text":"Image read successfully"},{"type":"file","uri":"data:image/png;base64,…"}]`
— the picture itself, as an image part, not a description. Two fixtures with text-only content
were read by the model and returned correctly:

- `fixture.png` (ImageMagick, "ZORBA-7") → the model answered `ZORBA-7`.
- `fixture2.png` (a fresh random token, "QX9M2B") → the model answered `QX9M2B`.

The configured model is vision-capable: OpenRouter's `/models` reports
`architecture.input_modalities = ["text","image"]` for `deepseek/deepseek-v4.1-flash`, and the
metadata OpenCode resolves (models.dev) agrees (`{context: 1048576, output: 393216}`,
`{input:["text","image"]}`). So OpenCode knows both the vision modality and the 1M context for
this exact id; no config override is needed for either.

**Why it matters.** The plan's acceptance asks whether a picture the agent takes with `render`
actually reaches the model. It does.

**Correction.** None. This was a verification, not a defect.

**Test.** `tests/test_sessions.py` covers the environment contract; the image path itself is
covered by the two measured fixtures above (which is what "interpreted correctly" means). A
Python test cannot assert a model's vision without calling one.

## §4 PATH and browser/runtime: the host's browser was invisible to the turn

**Evidence.** `env -i` with the current environment, prompt "Take a screenshot of
https://example.com yourself with a headless browser …". The turn spent its first calls hunting:

```
  5.2s execute  search({query:"browser screenshot playwright headless"})   → []
  7.0s shell    which chromium chromium-browser google-chrome playwright node python3 curl
  8.5s execute  search({query:"screenshot image capture render"})          → []
  9.2s shell    python3 -c "import playwright …"                           → ModuleNotFoundError
```

The cause is structural, not a missing package: `python3` resolves its user site-packages from
`HOME`, and the turn's `HOME` is a fresh temporary directory. Measured directly:

| environment | `from playwright.sync_api import sync_playwright` |
|---|---|
| operator `HOME` | OK, browser launches in 1.3 s |
| fresh turn `HOME` | `ModuleNotFoundError: No module named 'playwright'` |
| fresh turn `HOME` + `PLAYWRIGHT_BROWSERS_PATH` | still `ModuleNotFoundError` (the library, not the browser, is what is missing) |

The host's runtime is `/home/admin/.local/lib/python3.10/site-packages/playwright` with browsers
in `/home/admin/.cache/ms-playwright` (`chrome-linux64/chrome`,
`chrome-headless-shell-linux64/chrome-headless-shell`). Both are world-readable runtime,
identical for every tenant, holding no credential and no personal configuration.
`/usr/local/bin` does carry `node`, `npm` and `npx`, so Node tooling was fine — only the browser
was unreachable.

**Why it matters.** It is the "120-second browser search" the plan names, reproduced as a
sequence of failed discovery calls. It is platform-induced: the same binary finds the browser
immediately under the operator's `HOME`.

**Correction.** Three parts, all host-wide and identical for every tenant:

1. `runner._browser_runtime()` puts the host's browsers on `PLAYWRIGHT_BROWSERS_PATH` and the
   interpreter's user site-packages on `PYTHONPATH` (the library is what a fresh `HOME` hides).
2. `runner._link_browser_cache()` links `~/.cache/ms-playwright` inside the turn's `HOME` at the
   path the agent itself inspects first.
3. `runner._browser_shim()` writes one directory of symlinks named `chromium`, `chrome`,
   `google-chrome`, `google-chrome-stable`, `chromium-browser`, `chrome-headless-shell` and
   points the turn's `PATH` at it, so a `which chromium`-style check succeeds the way it would on
   a machine with a browser installed. Nothing is copied and nothing is per tenant.

The env vars alone were measured and are **not** sufficient: an agent that checks `which
chromium` and `ls ~/.cache/ms-playwright` still concludes there is no browser and installs one
(141.9 s, 11 tool calls, aborted, no screenshot). The named executables are what close it.

**Test.** `tests/test_sessions.py::test_the_turn_data_directory_is_the_tenant_not_the_turn`
covers the environment contract; the timing and tool sequence are in "Measured" below.

## §5 Tool discovery, skills and MCP: same mechanism, deliberately different set

**Evidence.** With a clean (`env -i`) environment the tenant's Code Mode catalog is:

```
namespaces: ["opencode","automation","browser","generate_image","generate_video","classify"]
tools:      automation.create/list/pause/resume/delete, classify, generate_image, generate_video,
            opencode.session.{interrupt,move,rename}, opencode.models, opencode.worktree_*,
            opencode.list_mcp_{events,resources}, opencode.read_mcp_resource
```

plus the ordinary coding tools (`read`, `write`, `edit`, `bash`/`shell`, `glob`, `grep`,
`webfetch`, `task`, `todowrite`, …). The `browser`, `generate_image`, `generate_video` and
`classify` namespaces are declared but empty in this environment: `search` returns nothing under
them, so nothing is advertised that cannot be called. The operator's own session additionally
has the `clerk` and `github` MCP servers and the operator's skills; those carry the operator's
credentials and are *not* available to a tenant turn, by design.

**Why it matters.** Discovery is the same mechanism (project/global config walked from the root
down to the cwd; `search()` over the Code Mode catalog), and no unreachable tool is offered. The
tenant's equivalent of "look at the page" is the platform's own `render` verb, which is on the
turn's PATH, plus the browser runtime from §4.

**Correction.** None. Copying the operator's MCP servers or skills would import operator
credentials into a customer session, which the tenant model forbids.

**Test.** The catalog above is the measurement; `tests/test_sessions.py` covers the environment
the catalog is discovered in.

## §6 Working directory and AGENTS.md

**Evidence.** `run_turn` runs `opencode` with `cwd=checkout`; the session row records
`directory = <checkout>` (`session_v2.directory`). OpenCode discovers `AGENTS.md` from the
working directory; the scratch checkout's `AGENTS.md` was a one-line probe file and the prompt
brief also names the checkout and its branch.

**Why it matters.** It is the difference between an agent that knows the repository's rules and
one that does not. A session's directory is fixed when it is created, so the session must be
created in the checkout — which it now is, and always is for one tenant.

**Correction.** None; recorded so a later change does not move the cwd.

**Test.** Covered by the run_turn probes (the session row for a real turn carries the tenant's
checkout).

## §7 Agent, provider/model and variant

**Evidence.** The deployed command passes `--model <provider>/<model>` and no `--agent`, so the
default agent is used — the same thing the operator's own `opencode run` does with no `--agent`.
No `#variant` is passed by either. `runner._qualified` prefixes `openrouter/` only when the
configured model has no provider.

**Why it matters.** The model is the capability; a variant would change reasoning effort. Neither
differs.

**Correction.** None.

## §8 Compaction: a configuration difference with no measured cost

**Evidence.** The operator's `~/.config/opencode/opencode.jsonc` sets
`compaction: {auto: false, buffer: 650000, keep: {tokens: 30000}}`. The turn's isolated config
directory is empty, so OpenCode's own defaults apply there. Nothing measured a conversation long
enough to reach either policy, and the model's window (1M, §3) is known to both.

**Why it matters.** In a very long conversation the tenant's session may compact (summarise) its
history earlier than the operator's, which can replace exact tool results with a summary — the
opposite of the continuity this slice restores.

**Correction.** Not made. The behavioural cost is unmeasured, and setting `auto:false` on a
customer session is a real decision (a session that never compacts can fail on a full window).
Recorded as an open question with its exact remedy: mirror `compaction` into the turn's
`opencode.json`, or name a deliberate tenant policy.

**Test.** Would need a conversation run to the compaction threshold, logging
`session.compaction` events; not run here.

## §9 Permissions and credentials

**Evidence.** The deployed command passes `--auto`, which auto-approves permissions that are not
explicitly denied — the same effective policy as the operator's session, which has no deny rules.
The turn's environment carries the platform's model key (`OPENROUTER_API_KEY`, from
`SITE_AGENT_LLM_API_KEY`), the tenant's own service token (`PLATFORM_RENDER_TOKEN`) and the
platform's `render` verb. It carries no operator token, no operator `HOME`, no operator config
and no other tenant's values: `_PASSTHROUGH` is a whitelist and the two OpenChamber variables
that would register the operator's client (`OPENCODE_CONFIG`, `OPENCODE_CLIENT`) are not on it.
The durable state directory holds no credential: a probe turn's `auth.json` is not written when
the key arrives by environment (measured: `data/opencode/` contains only `opencode.db`,
`log/`, `repos/`, `snapshot/`).

**Why it matters.** Autonomy must not be narrowed, and isolation must not be widened.

**Correction.** None; recorded as the contract the session change has to keep.

**Test.** The `env -i` probes and `tests/test_sessions.py`'s environment assertions.

## §10 Error, timeout and cancellation propagation

**Evidence.** `run_turn` runs OpenCode with `start_new_session=True` and kills the whole process
group on timeout (SIGTERM, then SIGKILL after 8 s); an `error` event's message is kept as
`terminal_error` and used when no answer was produced. In `app.py`, `TurnError` becomes job
status `error` with the reason. What was missing: a turn that failed wrote *no* message, so the
conversation's newest assistant message was still the **previous** turn's — and any reader that
takes "the newest assistant message" as this turn's answer would return it. `fail_stale_jobs`
had the same hole after a restart.

**Why it matters.** It is the plan's acceptance "a failed or disconnected job can never return a
previous turn's answer as its own".

**Correction.** A failed turn now writes its own assistant message (`STOPPED_TURN`), and a job
left running by a restart writes `RESTARTED_TURN` at startup, so the newest message belongs to
the turn that stopped. Retries are made idempotent at the API: an explicit `request_id` maps to
exactly one job, and a request that arrives while this conversation's (or this tenant's) turn is
still queued or running returns that job instead of starting a second turn.

**Test.** `tests/test_store.py::test_a_stale_job_is_failed_with_its_own_answer`,
`tests/test_app.py::test_a_failed_turn_answers_as_itself`,
`...::test_a_retried_request_id_runs_one_turn`,
`...::test_a_request_while_the_turn_runs_is_the_same_turn`.

**Known gap, dashboard side.** `apps/web/src/lib/site-agent-api.ts` (someone else's uncommitted
work; not edited here) still resolves the reply as
`[...conversation.messages].reverse().find(role === "assistant")` and reads
`conversation.jobs?.[0]` rather than the `job_id` the `POST /chat` already returns. With the
corrections above the newest assistant message is never a stale answer, so the misattribution
cannot happen; but the exact fix is to poll and read by the returned `job_id` (and to send a
`request_id` per attempt) — see the handoff.

## Measured

### Browser discovery (`browser_probe.py`, same prompt "take a screenshot yourself", clean environment)

| arm | elapsed | tool calls | outcome |
|---|---|---|---|
| before (turn `HOME` only) | 111.0 s | 5 | aborted: 5 discovery calls, no browser found, no screenshot |
| after, library + browsers only (`PLAYWRIGHT_BROWSERS_PATH`, `PYTHONPATH`) | 141.9 s | 11 | aborted: still installed a browser, no screenshot |
| after, the platform's `_isolated_env` (library + linked cache + named browsers) | 36.5 s | 10 | screenshot taken and read back |

In the last arm the agent's own tool log is the proof of "findable": `which chromium …` at 7.6 s
returned `/home/admin/.cache/opencode-browsers/bin/chrome`, and it drove that binary at 12.6 s.
Its answer names it: "I rendered https://example.com with the headless Chromium available in this
environment".

### Continuity, end to end through the API

A throwaway instance of the service (`acceptance_probe.py`: its own port, config and data
directory; the owner's instance, index and checkout untouched), same scratch checkout:

```
== turn 1: a small edit, fresh conversation ==
  accepted in 9 ms: job 1
  [  3.7s] step: reading note.txt
  [  4.5s] step: editing note.txt
  turn 1: turn finished after 5.7s
== a retried request must not open a second turn ==
  same job: True (deduplicated=True)
== turn 2: a follow-up in the same conversation ==
  turn 2: turn finished after 4.1s
  reply='PROBE ONE'
  resumed=True session=ses_ac8ea2007f867adb597a388cd8 same as turn 1: True
  tool calls this turn: 0 ([])
```

The follow-up answered `PROBE ONE` — the text turn 1 wrote — with **no tool call at all**: it
knew the previous edit and its result from the session, and did not re-read the file. A second
run of the same probe, after the instance was stopped and started again, produced the same
session id (`ses_ac8ea2007f867adb597a388cd8` — deterministic, and still there because the store
is the tenant's, not the turn's), turn 1 in 6.1 s and turn 2 in 3.2 s with `resumed=True`, the
reply `PROBE ONE` and again 0 tool calls. The session exists in the tenant's own store
(`agent-opencode/opencode/opencode.db`):

```
ses_ac8ea2007f867adb597a388cd8|Change note.txt so it says exactly 'PROBE ONE'…|/home/admin/scratch-sliceb/checkout
```

### The same small edit, workspace versus plain OpenCode (`comparison_probe.py`, 2 runs, 4 turns each)

| run | workspace, fresh | workspace, follow-up | plain session, fresh | plain session, follow-up |
|---|---|---|---|---|
| 1 | 6.6 s, 5 tools | 5.2 s, 2 tools (`resumed=True`) | 7.6 s, 3 tools | 6.1 s, 2 tools |
| 2 | 8.4 s, 4 tools | 5.2 s, 2 tools (`resumed=True`) | 6.3 s, 2 tools | 5.5 s, 2 tools |

The same owner message ("change `note.txt` so it says exactly 'SEVEN SEAS'") through
`runner.run_turn` and through `opencode run --session` directly, same model, same scratch
repository, a fresh `HOME` per turn in both. The workspace path costs about the same as a plain
OpenCode session (means: 7.5 s vs 6.9 s fresh, 5.2 s vs 5.8 s follow-up) and the follow-up turn
reads only what it needs in both. The workspace arm carries the platform's brief on a fresh
session; the plain arm carries the bare message — the difference is in the operator, not in a
narrowed harness, and it did not make the workspace slower.

### Timing instrumentation

The job payload a dashboard reads (`GET /chat/conversations/{id}` → `jobs[0].timings`), from the
live probe, with the turn's marks relative to when OpenCode started and the platform's marks on
the wall clock:

```json
{
  "accepted_at": 1796918416302,
  "queue_start_at": 1796918416310,
  "turn.opencode_start": 14,
  "turn.first_event": 3169,
  "turn.opencode_exit": 5616,
  "turn.final_answer": 5616,
  "turn.tool_count": 2,
  "turn.tool_ms": 55,
  "turn.session": "ses_ac8ea2007f867adb597a388cd8",
  "turn.resumed": false,
  "turn.tools": [{"tool": "read", "start": 3398, "end": 3428},
                 {"tool": "edit", "start": 4341, "end": 4366}],
  "preview_prepare_at": 1796918426168,
  "preview_ready_at": 1796918426169
}
```

Read as phases: 8 ms waiting to start, 3 155 ms to OpenCode's first event, 2 447 ms of the
turn's work (of which 55 ms inside the two tool calls), and the preview prepared and ready
1 ms apart. What is not measured is not named.

`apps/web/src/lib/workspace-timings.ts` is the client half of this contract
(`jobPhases`, `jobElapsedMs`, `jobToolCount`), with `tests/workspace-timings.test.ts`. Wiring it
into `site-agent-api.ts`'s `AgentAnswer` and `webmaster.ts`'s log is a change to another
worker's uncommitted files and is not made here (see the handoff).

### Platform tests

```
cd /srv/headless-platform/apps/platform-workspace && python3 -m pytest tests -q
22 passed
```

```
cd /home/admin/headless-platform/apps/web && npx tsc --noEmit -p .        # exit 0
cd /home/admin/headless-platform/apps/web && npx vitest run               # 64 files, 501 tests, all passed
```

(For reference, the same two commands before this slice: `tsc` exit 0 and 63 files / 496 tests
passed. The difference is this slice's one test file with five tests.)

## Probes, and the owner's data

Every probe above ran against a throwaway git repository (`/home/admin/scratch-sliceb/checkout`)
and, for the live API checks, a second instance of the service on its own port, config and data
directory. The owner's service index was read only for before/after counts; its conversations,
messages, jobs, checkout and the dashboard's `site_agents` row were never written. The one change
the owner's index did receive is the additive migration, run when the local
`headless-platform-api` was restarted onto this code: `conversations` 2, `messages` 3, `jobs` 3
before and after, and the two existing conversations carry no OpenCode session yet — they predate
this change, so their next turn creates one and is handed the stored transcript as the fallback.
The probes' own state directories were deleted and the browsers a probe installed into the shared
playwright cache (`chromium-1255`) were removed.

## Known gaps

- **The dashboard's read path.** `apps/web/src/lib/site-agent-api.ts` (uncommitted, another
  worker) still takes the newest assistant message as the reply and reads `jobs[0]` by position.
  It should carry the `job_id` `POST /chat` returns (and send a `request_id` per attempt), and
  pass `jobs[0].timings` through `AgentAnswer` for logging. Not edited here.
- **Compaction policy** (§8).
- **Cross-conversation visibility.** A continued session knows its own edits; a *different*
  conversation for the same tenant no longer receives the pasted working-copy diff, so it must
  read the checkout (or call `render`) to see edits made elsewhere. This is deliberate — the diff
  was prompt text standing in for state — but it is a behaviour change worth knowing.
- **Transport** was not switched, on evidence (§1).

### Acceptance, checked

| Acceptance | Evidence |
|---|---|
| A follow-up knows the previous edit and its tool results | §2 Measured: `resumed=True`, same session, answer `PROBE ONE`, 0 tool calls |
| An image-only fixture is interpreted by the model | §3: the `read` tool returns a base64 image part; two fixtures answered exactly |
| A normal small edit needs no environment rediscovery | §4 Measured: `which chromium` finds the host browser at 7.6 s; the edit itself measured 5–8 s with no discovery call |
| Progress is prompt and delay is attributable | Measure above: first step at 3.7 s, per-stage marks stored and read back |
| A failed or disconnected job cannot return a previous answer | §10 tests; the failure writes its own assistant message and the read reports status `error` |
| A retry cannot submit a duplicate turn | `same job: True (deduplicated=True)`, with the explicit `request_id`; the tenant-wide active-job guard covers a retry without one |
