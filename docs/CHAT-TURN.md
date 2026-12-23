# The chat turn

One owner message becomes one turn, and the turn is not a request. This is how it runs, what may
limit it, and what the owner sees while it does.

## The path

1. The composer's action stores the message (`chat_messages`, role `user`) and enqueues a
   `chat-turn` job on `wh-site-jobs`. The page polls; the request that took the click is over.
2. `runSiteJob` → `runChatTurn` (`lib/webmaster-turn.ts`). A site with a workspace row (`site_agents`)
   sends the message to the platform API; a site without one is answered by the Worker's own loop.
3. **Workspace lane.** `askSiteAgent` posts the message and the dashboard's context, then waits up
   to `INLINE_TURN_MS` (150 s) inside this job for the answer.
   - Settled: the answer is stored, the working copy is recorded as a proposal, done.
   - Still running: `runChatTurn` returns a `ChatFollowUp` (`conversationId`, `jobId`, `shippedAt`)
     and `runSiteJob` sends a `chat-collect` job with a 5 s `delaySeconds`.
4. **Collecting jobs.** `collectChatTurn` reads the same conversation and job back
   (`readAgentTurn`). Still running → it writes the next working line and the job re-queues itself.
   Done → the answer is stored, the working copy recorded, the line cleared. Failed → one plain
   sentence in the owner's chat and the workspace's own error only in the log.
5. Nothing is answered twice: the read is guarded by `pendingChatTurn`, and a second read of a
   stored turn returns `stored` without writing.

## What may limit a turn

Only the workspace's own budget: `turn_timeout_seconds` in `instances/platform/workspace.yaml`
(1800 s). A Worker request never waits for a whole turn, so the queue's fifteen minutes and the
platform's are no longer the same number competing for the same work — which is what cut the
owner's 10 m 28 s turn at 10 m 00 s and reported "the workspace did not finish this turn in time.
Nothing was changed." while the turn had finished.

The collecting chain asks for 35 minutes from `shippedAt` (`COLLECT_UNTIL_MS`). Past that the
workspace has answered or failed in its own words; the line comes off the owner's message and the
read path (`answerCutOffTurn`) makes the conversation honest. `WORKING_CEILING_MS` (40 min) is the
crash net for a chain that died with its line still on the message.

A cap that is tighter than the work is the failure this replaced. Do not add one: no step ceiling,
no smaller per-call room, no ban list (`AGENTS.md`).

## What the owner sees

A vague line, never the machinery. The workspace's steps are the commands it runs —
`sed -n '320,350p' src/components/Header.astro`, `npm run build` — and those used to be copied into
her chat as they arrived. They are not shown any more: `lib/working-lines.ts` holds the lines
("Poking at it…", "Consulting the rubber duck…", "Measuring twice…"), the collecting job advances
one every 5 s, and a turn that stored its answer clears it. None of them names a file, a command
or a tool.

## Tests

`tests/chat-collect.test.ts` — the sending job lets go while the turn runs, the answer is collected
later, a failure never carries the command, and a message is answered once.
`tests/chat-progress.test.ts` — the lines carry no script, path or tool name, and they move on.
`tests/site-agent-api.test.ts` — an unsettled turn returns `unsettled` with no reply, never another
job's answer.
