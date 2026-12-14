# One website workspace — coding-agent implementation plan

Decision: one private source repository per editable website, one workspace
runtime, one frozen review, one Publish action. A site repository owns the
public website, **not** the shared CMS engine, production database or platform
credentials. Every supported site goes through the same orchestration. The
repository supplies the renderer and its release workflow; CMS operations use
the same held-change interface. No Wix/EmDash switch in the editor.

This replaces `PREVIEW-PUBLISH-IMPLEMENTATION.md`, especially the proposal to
build an independent hosted preview renderer. It is a plan, not evidence that
an isolated front build, private edge transport or CMS publish has passed.

## Start here

Read both checkouts' applicable instructions, `docs/SPEC.md`, `DEPLOYMENT.md`,
`docs/SANDBOX-PLAN.md`, `docs/PREVIEW-REVISION.md`,
`docs/PUBLISH-FROM-THE-EDITOR.md` and the previous brief's failure cases.
Dashboard, engine and packaging paths below are relative to
`/home/admin/headless-platform`; `runtime/` below means
`/srv/headless-platform/apps/platform-workspace/platform_workspace/` and
`sandbox/` is under `/srv/headless-platform`. Check both Git roots and dirty
files before editing. Use DeepSeek V4.1 Flash for coding; keep the existing
tools, timing guards and process kill paths. One tested commit per slice.
No customer changes, repo creation, deployment or release during investigation.
Use local fixtures first; authorized live proofs only on disposable sites.

## Architecture reset — 14 December 2026

This section controls implementation order. The earlier handoff below is
historical. Slices 0–2 remain open. Move the minimum durable review from
slice 4 ahead of release integration. Do not automate provisioning yet.

1. **Close write gaps first.** Reproduce a hosted draft plus menu in one
   turn (`webmaster.ts`, `held ??`), and Wix updates with no id or empty
   expectations (`site-pending.ts`). Keep every operation in one change or
   refuse the combination explicitly. Preflight the entire batch before the
   first public write. Test the actual connector calls, including stale input.
2. **Dashboard owns the decision.** Extend existing change storage with one
   site-scoped immutable review: source reference and tree, content snapshot
   reference and digest, exact held operations and expected bases. Reuse
   `identity@digest` for render inputs; approve by unique review id, since
   different operations can render alike. Persist inputs outside the sandbox.
   Freeze once after assembling proposed content, before showing Publish.
   Supersede explicitly. Never infer approval from timestamps or serving state.
3. **Workspace renders, never selects.** One warm checkout and browser for
   editing; isolate frozen source and content for review. Use a stable working
   snapshot path outside git, updated atomically on change. Remove digest-driven
   restarts and per-look review discovery after proving same-process updates.
   Serialize once; hash and transport those exact bytes, verifying before
   parsing instead of reproducing Python number formatting in JS. A review
   GET may restore the exact stored inputs, never recapture today's CMS.
   Frame and fullscreen use the same review id. Reject stale reviews with
   409; keep site query parameters separate. Only report a digest tied to
   the renderer's actual input. Keep the existing proxy until browser proof.
4. **One Publish command.** Atomically claim the current review once per site
   in existing storage. Recheck source and CMS bases. Skip builds for content
   only. Use the connected workflow or protected hosted build behind that
   command. Verify checkout tree independently, require expiry, and bind
   dispatch to the approved record. Preserve installed engine and resources.
   Record each external outcome; reconcile ambiguous results before retry.
   Never replay successful writes or rewrite a frozen review after approval.
   Remove the synchronous refresh in `506fe68` when switching reads over.
   Default promotion is a separate explicit operation requiring a complete,
   compatible pair. Ordinary artifact storage must not promote.

**Acceptance:** one disposable site, one mixed edit, two tabs. Compare actual
browser text, media, motion, links and outbound requests through the dashboard.
Change content without restarting the working PID; check the frozen tab stays
unchanged or reports supersession. Evict sandbox state and restore identical
inputs. Reject stale and duplicate presses, interrupt a publish, reconcile,
verify live output and rollback. Repeat content-only with zero builds. Keep
the existing release and shutdown gates. No new service or per-site flags.

**Debugging:** use site + review id to find the change, source tree, digest,
expected bases, status, failed step, timings, workflow run and verified live
versions. Log identifiers, not content or credentials. Compare the stored
inputs to renderer output first, then the publish record to live versions.

### Historical coding handoff — superseded by the reset above

**Start with `workspace-0a`. Slices 0, 1 and 2 are partial. Hold slice 3.**
Baseline: dashboard `0c95182`, runtime `b5488d8`. The assignments below
supplement the numbered acceptance tests, never replace them. Astra owns
investigation and acceptance. Give DeepSeek `opencode-go/deepseek-v4.1-flash`
one bounded assignment at a time with its run ID, scoped files and failing
example. Return commit, commands, results, evidence paths and unresolved
failures. Astra reviews the diff and independently repeats the decisive
checks before marking a gate passed. Keep commits local; no customer sites.

1. **`workspace-0a` — close review bypasses.** Start in `apps/web/src/lib/`
   at `webmaster.ts` and `site-pending.ts`. Trace `menu_set_items` and
   `menu_update` from an ordinary turn to the actual write. Reproduce both
   with recording clients, then hold the operations until approval or refuse
   before mutation if they cannot be held. Wix must preflight the entire batch
   before writing: a missing connection, unreadable baseline or unknown
   expectation must block approval, including on the last call. Test known
   null separately, stale values, discard, successful approval and first build.
   Assert zero live writes and dispatches on every refusal. Finish the slice
   0 mutation inventory and baseline measurements below.
2. **`workspace-1a` — isolate and version snapshots.** Exercise the actual
   in-checkout `.review/` layout over HTTP, both directly and through the
   preview mount. Prove content, digest, logs and virtual module cannot be
   downloaded. In `review-content.ts`, the frame route and runtime revisions,
   make the server authoritative for `identity@digest`. A stale or fabricated
   valid `c` must never trigger recapture or replace another review. Drive a
   content-only change through the dashboard, then reopen the old URL: serve
   its original bytes or refuse it. Verify rendered words and version together
   during reload and failure; a digest read from disk is not render evidence.
   Cross-check canonical bytes for decimals and exponents in JS and Python.
3. **`workspace-1b` — finish browser acceptance.** Use `proof-parity.mjs`
   and the real dashboard reader. Resolve missing publication dates from
   actual API responses; prove both sort directions and paging. Follow an
   encoded nested link through the Next page, frame and runtime. Run slice 1
   steps 3–4 on warm checkout and frozen revision with the same source and
   content. Save before/after CSS screenshots, timings, media requests,
   empty-state and SEO assertions. Compare external origins and query strings
   intact. Record process ownership at launch and verify shutdown on success,
   timeout and error. Measured on 14 December, so nobody chases a non-bug: a
   SIGTERM to the service stops its dev server and frees both ports in 0.2 s
   when that server answers; `_stop_entry` waits up to 10 s per stalled server
   before SIGKILL, so a supervisor whose stop timeout is shorter than that will
   report a forced stop that is really its own grace period. Still to prove:
   the same on the timeout and error paths, and no orphan when the wait expires.
   Never stop processes by name or port.
4. **`workspace-2a` — finish the trusted release path offline.** Implement
   dashboard ES256 approval (`aud: front-release`, site/repo/sha/tree) and
   queued dispatch from the approved server record. Verify mapping, actual
   checkout commit and Git tree independently of dispatch metadata. Use a
   short-lived repository-scoped checkout credential. Validate artifact bytes
   in the trusted job. Replace `update-sites.mjs --set-front` and the default
   engine equality check with the single-site install in slice 2 below.
   Test concurrent engine changes, stale base, partial stores, identical builds
   from different commits and invalid approvals. Run the exact workflow Node
   commands against fixtures, including TypeScript imports, not just YAML checks.
5. **`workspace-2b` — stop for authorization before pushing or configuring
   GitHub.** Once authorized, prove the protected workflow on a disposable
   private repo and repeat the SSR probe. Record visible A → B → engine
   update retaining B → A, with the slice 2 sentinels, control site and
   default checked at every step. Verify cleanup. Only proceed to provisioning
   after Astra records passing evidence for slices 0–2 here.

### Acceptance evidence — component results only

**Platform state, 14 December: `current.json` names front `786a92c7e15f`
(`content-v2`, stored 14:08Z) beside engine `ffedbf761b99` (`content-v1`), so
creating a hosted site fails — `openRelease` refuses the pair and a parity proof
could not run. The pair was pinned to `52bf893aacca` for today's proof. Repairing
the default is a platform write and needs the owner's word.**

Slice 0 remains open. Two narrower regressions were reproduced:
reverting `8fb190b`'s four source files made six of the new tests fail (the menu
write reached the connector; a Wix batch applied unchecked), and with it they
pass. Still open from slice 0: the mutation inventory and the baseline
measurements ("Capture baseline cold start, warm look, tab shell, frame paint,
failed network requests and observed live revisions").

1. **Slice 1 — seven normalized HTML comparisons passed; gate open.** Seven
   URLs of a seeded disposable site were rendered by both the review (an
   isolated runtime, `SANDBOX_PROVIDER=local`, its own port and data dir) and
   the composed Worker: home, a nested page, a list, two details, the posts
   index and a 404. **All seven matched** on status, visible text, links and
   head (title, description, canonical path). The comparator stripped all
   HTTP(S) origins and query strings from links, normalized the mount and
   build paths and excluded fonts. It did not prove browser rendering,
   external destinations or asset loading. Three fixtures were created and
   all deleted with Worker, D1 and R2 verified gone.
   What the gate cost, and what it caught:
   - entries carried no `slug` and no `published_at`, and were sorted by id, so
     **every detail route 404'd** and a list rendered in the wrong order
     (`99597e1`); the hand-written fixture in `check-standalone.mjs` had a
     `data.slug`, which is why a green standalone check never saw it;
   - an entry's contract `id` is its **slug** — the front draws
     `/products/parity-alpha` from `entry.id`, and the review was drawing a
     ULID (`f41f975`);
   - the review mount **decoded `%2F`** before forwarding, so a page whose slug
     holds a slash (`/about%2Fteam`, the only URL the site serves it at) 404'd;
     the runtime now forwards `raw_path` inside its own mount (`b5488d8`) and
     the dashboard carries the route as encoded text (`d518eb8`);
   - the **first** content write of a fresh revision was missed because the
     front's watcher was armed before `.review/` existed, so the page answered
     the reader's refusal until the file changed again (`d084882`: the
     directory is made before the server starts).
   Re-measured on `proof-parity-20261214` (23 s to create, deleted with Worker,
   D1 and R2 verified gone, pinned pair): **7/7 URLs identical** again after the
   encoder and transport changes, snapshot 7 060 bytes, capture 4 957 ms,
   **25 reads** (7 collection pages, 10 entry details, 6 menus, 1 settings,
   1 schema). The 6 menu reads are an inefficiency, not a requirement:
   `readLive` reads menus and `readMenus` reads them again. The dashboard's
   encoder and the runtime's re-encode name the same digest
   (`0c859955…`), and a separate fuzz of **3 014** random and boundary numbers
   round-trips byte-identically through both.
   Runtime HTTP: two digests retained, current 200 and stale 409. The frame
   ignores stale selectors. Filesystem checks around a render do not prove
   what the renderer used. Direct GSAP 200 does not prove browser loading:
   the runtime blocks node_modules. Review JSON was 404 on both paths.
   **The warm-checkout lane, measured rather than assumed.** It answered 500 on
   every page until `44360f7`: the front's only development engine is the
   review reader, and that lane was never told where a review is. Now it renders
   the working copy's review: a page renders, a CSS edit
   (`padding-block-start` 56→57 px) appears on the next request with the same
   pid, the frozen revision beside it keeps its snapshot, a content-only freeze
   moves the digest and the words with no new revision, and the repo edition is
   0.48–0.52 s warm (11.8 s for the first look after a replacement, which pays
   the compile). A browser look on that lane reported `source: live`, real
   computed styles and the page's own text, and wrote an 8.8 KB PNG.
   Same-path updates worked before `d9935b3`. The later restart probe mixed
   frozen and live ports; discard its restart count. `506fe68` awaits two
   sequential calls with 30 s timeouts after apply; fake workspace only. The
   front approval and its dispatch now exist (`66858cf`: ES256, `aud:
   front-release`, site/repo/sha/tree, ten minutes, raw `r||s`, verified in
   tests against the public half the way the workflow verifies it).
   Open, and each is stated rather than assumed:
   - **ascending order**: `published_at` reaches `data` only when the CMS states
     it, and the real fixture's entries state none, so a collection asked for
     `asc` cannot be ordered as the engine would order it;
   - **a nested-slug link from the page**: Next decodes `searchParams`, so a page
     that seeds the frame from a decoded `?path=/about/team` cannot recover the
     encoded form; the frame route and the runtime do preserve it;
   - **shutdown on timeout and error**: only the healthy path is measured
     (0.2 s, ports free); the error paths and an expired 10 s wait are not;
   - **empty state and media** are in the snapshot but not asserted on a page,
     and the parity comparator still normalises origins, query strings and fonts
     rather than proving external destinations or browser rendering.
2. **Slice 2 — closer, still short of its gate.** Proven on a disposable site
   (`proof-front-engine-20261213`, created 22 s, then deleted with its Worker,
   D1 and R2 verified gone): a front stored **for one site** with locally
   supplied metadata (`weareheadless/platform` `f8478e9` / tree `292978e`), created
   with that front, `x-wh-front: f7555edad447` while `current.json` stayed on
   `52bf893aacca`; engine `ffedbf761b99` → `9ae20b9697d4` → back to
   `ffedbf761b99` with the same front header throughout. Homepage hash
   `5ce58fda3f313b9f` was compared only before and after the round trip.
   D1 sentinel checked only after the first switch. Still missing: a live run
   of the protected `build.yml` (needs a push and the `front-publish`
   environment), the dashboard minting the approval token, the SSR probe, a
   visible A → B → engine update → A, D1/R2 sentinels at every step, an
   unchanged control fixture and default.
   Two findings from that run, neither introduced here: an engine update
   rewrote **75 section types** and reported `studio_hero` as an incompatible
   stored contract. SQL exports on this fixture were 332 061 bytes initially
   and 332 186 after restoration; the sentinel table was added in between.
   So "the engine update preserves the front" is the property to hold; "the
   database is unchanged" is not one it can have.
   Neither fixture independently attested the supplied source metadata.
3. **Slices 3–6.** Only after both gates pass, provision from verified source,
   combine held edits, prove private preview and finish queued Publish.
   The existing toolbar selects a record, not a frozen source+content version.

- **Every review surface answers for the change's site** (`49f63e0`): the
  frame, the preview page and the asset proxy all resolve the change's own
  site now and refuse a change whose site is not the customer's, before any
  workspace call. The digest the iframe carries is bounded to 64 lowercase
  hex. That checks syntax only; see `workspace-1a` for stale valid digests.
  Assets ignore it. The asset-proxy guard was left without a test by the run that wrote it,
  so the test was written and run separately: two refusals, no workspace asked.
- **One protected build workflow** (`1fe5162`, merged as `3a05718`):
  `pack-front.mjs` packages a build directory with no credentials and no store,
  `release-front.mjs --from` stores an already-built artifact, and
  `.github/workflows/build.yml` runs packaging unprivileged and stores in a
  job behind `environment: front-publish`. The publish job refuses, in order,
  an artifact whose declared source differs from the dispatch, an approval
  token whose ES256 signature does not verify against the public JWK or whose
  claims name a different site/repo/sha/tree, a contract the default engine
  does not serve, a site whose engine differs from the verified one (a front
  release never moves the engine), and finally an `x-wh-front` that does not
  change after the install. The build job holds one credential — the site
  checkout's read token, which never reaches a step that runs repository code;
  the publish job holds the rest. `check-workflow.mjs` asserts that structure
  offline, and the real commands pass: `tsc` 0, 42 PASS lines, 29 artifact
  tests.
  Not proven: a live run. It needs a push, the `front-publish` environment
  with reviewers, and the approval token minted by the dashboard — none of
  which is authorized or written yet.

### Evidence by component

- **Front artifact hardened** (`fe2aa67`): a build now declares the content
  contract it reads (`front/package.json` → `dist/content-contract.txt`) and
  the store refuses a build without one, an override that disagrees, a
  per-site or promoted front with no provenance, a manifest that differs only
  inside a nested asset or design, asset bytes that do not hash to the name
  they are stored under, a promotion the current engine cannot serve, a
  promotion under an engine with no manifest, and modules without a manifest.
  Still open: manifest without modules and promotion without a named engine.
- **Build repeatability:** `f8478e9` pinned Astro's server-island AES key.
  Keep `f7555edad447` fixture-only. Removed the shared key; `check:standalone`
  generates a fresh key per test run for its two builds. Both trees matched
  (`351f3bf0c981884b`); this checks identical local inputs, not provenance
  or clean-clone reproducibility. Bind approved source to the actual artifact
  in the protected workflow and retain those bytes for rollback.
- **Review identity and review surfaces** (`8ceadbd`, `5462aa6`): a review is
  now the pair (source identity, content digest). The runtime reports both in
  `state()` and sends `x-preview-content` for the document it actually served;
  the dashboard compares the digest a draw expects with the frozen one and
  rewrites the content when they differ, so a content-only change is a
  different review under the same source. The same commit closed four audit
  defects: the frame resolved the customer's newest site instead of the
  change's own (a multi-site customer could be shown another site's review), a
  failed collection read was caught into an empty list (a review could be
  frozen with the content missing), a connected site with no EmDash CMS was
  refused instead of rendering source only, and the front's watcher gave up
  when `.review/` did not exist yet so the first write for a fresh checkout was
  never seen. Warm-up now reports `warm_status`, so an HTTP error answering is
  no longer recorded as a rendered document.

- **Review content, end to end** (slice 1's missing path):
  - `68830d8` (dashboard) builds the snapshot from published reads only
    (`readLive`/`readMenus`, entries by id, collections and menus by name,
    no timestamps), digests it with the runtime's own canonical encoding and
    posts it against the revision identity. I checked the encoder against
    Python by hand: the same body hashes to `d5ebbad5…aa410` on both sides.
  - `00d044b` + `c2cdfc2` (runtime) accept it at
    `POST /revision/{id}/review-content`, write it atomically (`os.replace`,
    0600), and **verify** the digest against the canonical bytes they store,
    refusing a digest that describes other content.
  - `3753e00` (runtime) answers `GET /revision/{id}/review-content`, so a
    caller can ask whether the freeze is already done — one small call
    instead of a read of the whole live site the next time it needs that
    revision too.
  - `3533e55` (runtime) sets `WH_REVIEW_SNAPSHOT` for a **revision** server
    whether or not the file exists yet, because the server starts during
    `prepare` and the content arrives after. The live server keeps the old
    rule: it must render with no review at all.
  - `9a87b2b` (front) watches that path, invalidates the virtual module and
    reloads, so a snapshot that arrives late is read without a restart. I
    re-ran `check:standalone` myself: with no snapshot the page answers 500
    with the reader's one sentence, and after the fixture appears it answers
    200 with its words in **1.06 s**, both process groups stopped.
  - `7e48a07` (dashboard) freezes in `recordWorkingCopy`, the one place every
    recording goes through, so a turn's own revision is frozen and not only
    the one the owner's window asks for. A refused freeze is logged and said
    in the conversation instead of being swallowed.

- **Slice 2, live proof on a disposable site** (`proof-front-20261213`, created
  21.9 s, then deleted: Worker, D1 and R2 verified gone). Storing a front with
  `--site` wrote it to the bucket and left `current.json` unchanged. Updating
  the site's front changed `x-wh-front` and kept the page at 200/102 KB with
  the identical body hash. With the schema sync skipped for a front-only
  release, the exported SQL before and after is byte-identical (331 927 bytes)
  — the first run had shown the sync rewriting section types, which is what
  `3805459` fixed.
- **Defect found and repaired — the default pair was incompatible.**
  `current.json` named engine `ffedbf761b99` (serves content-v1) with front
  `dd5b56073115` (reads content-v2), so `openRelease` refused and **new site
  creation failed** — dashboard and CLI alike, before any of this work.
  Repointed to front `52bf893aacca` (content-v1, already live on
  weareheadless-com) with the owner's word; `openRelease` now resolves.
  The original cause is unknown. The manifest said content-v2. A defaulted
  contract is a separate risk, not evidence of how that pair was promoted.
- **Found, not fixed — deleting a site leaves its pages cached.**
  Immediately after deletion the hostname still answered 200 from the edge
  cache (`x-wh-cache: HIT`) with the old Worker's content; it 500s once the
  entry expires. The platform token cannot purge that zone (`10000
  Authentication error`), so taking a site offline needs a purge-capable token
  or a dispatcher rule that ignores cache for a script that no longer exists.
- **Slice 2, offline half — landed**, `07cd036`, `3805459`. `packageFront` /
  `storeFront` / `validateFrontArtifact` in `packages/sites/src/front-artifact.ts`;
  `release-front.mjs` is a thin CLI with `--site` that refuses to promote; a
  stored front now records `source: {repo, sha, tree}`. Verified against the
  real build: the old code path and the new packaging give the same version
  (`9a468df9527c`) and the same 52 asset hashes; a per-site store wrote 53
  objects and no `current.json`, and a second store wrote nothing; 19 tests,
  `tsc` clean in both packages. The worker for this step stalled after writing
  the module, so the CLI, the types, the tests and these proofs were finished
  and checked here.
- **Slice 1 — mechanism landed**, commits `7084b70`, `82bab1a`. `front/`
  installs itself (`npm ci` from its own lockfile, `@types/node` override,
  `link-deps.sh` deleted), `engine.ts` has one resolver, and
  `src/kit/dev-content.ts` answers the frozen contract from a review snapshot
  under `astro dev` only. `npm run check:standalone` proves both halves;
  `release-front.mjs` refuses a bundle carrying a dev reader. I re-ran it:
  build 8.4 s, `/` 200 with the fixture's words, unknown route 404, both
  `/@id/…` module URLs 404, process group stopped. Two corrections were mine:
  the check needed `--ignore-lock` (a foreign dev server on the same project
  made Astro refuse to start) and `virtual:wh-review-content` needed an ambient
  type.
- **Measured cost of the first render:** 11.7–22 s for the first real request
  after the dev server answers `/@vite/client`, because that probe does not
  render. Warm requests are ~0.15–0.2 s. So "ready" has to mean "the document
  rendered", or the owner sees exactly the slow preview this work exists to
  remove. The runtime change does the warm.
- **Offline build risk:** with `fetch` blocked the build exits 0 and ships 2 of
  27 fonts. Designs already support `"provider": "local"`. A hermetic build
  needs vendored fonts; today a sandbox build needs egress.
- **Disk:** `front/node_modules` is now a real 1.1 GB install, not a symlink.
  The box was at 100% (2.5 GB free) mid-run; cleaned to 5.8 GB. A standalone
  checkout per revision must share one install or it will not fit.
- **Slice 0 — landed**, commit `601c9e7`. `finishTurn` now branches on review
  mode, not on the hold result; a failed hold keeps the drafts, publishes
  nothing and asks the owner to ask again; a hold with no `expect` is refused
  at approval; first build unchanged. Verified here: the two new test files
  fail on the pre-fix logic (`expected [ 'pages/home' ] to deeply equal []`),
  `tsc --noEmit` 0, eslint 0, 8 new + 54 existing tests pass. The full suite's
  one failure (`content-job-real-clients`) is pre-existing.
- **Workspace half of slice 5 — landed**, `756772c`, `033d9b3`. One resolver
  (`lib/site-review.ts`) chooses the site's review; `latestPending` and
  `latestProposalForSite` are site-scoped; the frame, the full-screen link and
  the one toolbar press are built from that choice; approve, publish, release
  and stage all re-check on the server and refuse a stale tab. Verified here:
  `tsc` 0, 32 tests in the three touched suites, 48 in the wider set.
- **Slice 2 design amended** — see the bullet in slice 2: hosted fronts build
  from one platform-owned workflow, so a site repository holds source and a
  lockfile and no workflow or token.
- **Found, not fixed — menus write live.** `menu_set_items`/`menu_update` are
  in `WEBMASTER_TOOLS` but not in `DRAFT_TOOLS`, and the engine's
  `handleMenuSetItems` writes `MenuRepository.setItems` directly with no draft
  revision. So on a hosted site an ordinary turn can change the live
  navigation before anyone approves it. Menus must be part of the same held
  review as content: hold the call, overlay the menu in the read model so the
  owner sees it, apply it at approval. Until that exists, do **not** hold menu
  calls without showing them — an unseeable applied change is the same defect.
  This belongs to slice 4 with content, not a standalone patch.
- **Found, not fixed — Wix approvals skip unknown checks.** `applyPending`
  reads `if (!call.expect || !connection) continue;` and then writes the call,
  so a Wix change recorded without expectations applies unverified.
- **Found, not fixed — SPEC drift.** `docs/SPEC.md` §7 still says a chat turn
  "publishes as the owner would". That is now false for a hosted ordinary
  turn. The spec is the requirement, so it needs an amendment rather than a
  silent divergence.
- **Proven front storage limit:** `fronts/<front>/modules.json.gz` holds built
  module text, so an existing site's repository cannot be reconstructed from
  the store.

**First assignment:** do 0 and 1, report evidence, then proceed in order only
if the gates pass. Don't start with DNS, a dashboard redesign or mass repo
creation. Stop at a failed gate with the smallest reproduction. Never silently
substitute a live page, a screenshot, placeholder data or a text patch.

## What exists and what must change

| Verified in source | Implementation consequence |
|---|---|
| `packages/sites/src/provision.ts` uploads `wh-site-${siteId}` with site-specific D1 and R2, `ENGINE_VERSION` and `FRONT_VERSION`. `compose/main.mjs` imports engine and front, passes the Worker environment to the front and stamps version headers. | No shared customer Worker to split. Preserve the existing resources. Treat production front code as privileged; do not deploy arbitrary unreviewed server code. |
| `packages/sites/scripts/update-sites.mjs` reads the installed front and keeps it on engine updates. `release-front.mjs` fingerprints built modules/assets, writes R2 manifests and normally changes `current.json`. | Keep fleet engine updates. A site publish must never promote the default front or replace another site. Built artifacts are not recoverable Git source. |
| `front/` has its own lockfile and a development snapshot reader. Production uses the composed Worker's engine. | Standalone install passed; prove real content before provisioning. |
| `site/src/pages/wh-content-v1.ts` exposes settings, menus, entry and collection reads internally, published only. The front aliases EmDash imports to its own kit. | Keep this frozen contract. Supply the same response shapes in the sandbox, with the review's changes. Do not expose the internal endpoint publicly. |
| `runtime/revisions.py` installs from npm lockfiles, invokes Astro directly for live and snapshot servers, rewrites mounted URLs. `runtime/sandbox_cloudflare.py` boots a repository from tenant identity. | Both current examples are Astro. Keep that working path first. Don't claim support for arbitrary frameworks or assume `npm run dev` is what runs. |
| `apps/web/src/lib/webmaster.ts` chooses `agentTurn` when `readSiteAgent` succeeds. `sites.code_repo`, `site_agents`, and coordinator `runtime/config.py` are separate lookups. | A GitHub repo alone does not enable editing. Derive these mappings together and test a fresh workspace with no local checkout. |
| `site-stage.ts`, `site-release.ts`, `site-jobs.ts` already stage Git trees, dispatch `build.yml` and watch a run. `site-pending.ts` and `site-publish.ts` hold and approve CMS revisions. | Extend these, don't add parallel queues, hosting products or a release service. |

## Fixed product contract

1. Website opens immediately. If nothing is under review, display **Live** and
   the latest verified release. An edit or an existing review opens the one
   sandbox; no need to wake one just to see Live. Show real connecting,
   preparing, ready, publishing, stale and failed states, with retry.
2. Chat edits the live working copy. The model uses its fast warm browser.
   At end of turn freeze source and proposed content together. The owner sees
   that frozen site in an iframe or the same private URL in a new tab. Keep
   the previous good view labelled while the next one prepares.
3. Publish approves exactly the visible review. Internally stage, verify,
   dispatch and reconcile. No separate Stage button. A CMS-only change uses
   the same approval/job, skipping an empty code build. A code-only change
   does not rewrite CMS data. A combined change has one approval, not two.
4. A single control flow does **not** imply a Git commit can atomically update
   an external CMS. Pin source and CMS inputs independently, verify both and
   report partial outcomes. Never call a rebuild the identical preview binary.

Use the current proposal record as the review envelope. Before adding columns,
trace `code-proposals.ts`, pending calls, migrations and release history. Reuse
existing identifiers; add only missing associations and durable job state.

```ts
type ReviewInputs = {
  siteId: string;
  baseCommit: string;          // clean source the edits started from
  sourceIdentity: string;      // frozen source, including unchanged source
  contentBase: string;         // immutable read model identifier, empty if none
  pending: Array<{ id: string; digest: string }>; // ordered held writes, no secrets
};
// reviewVersion = SHA-256(canonical JSON of ReviewInputs)
// Render, grant, approval and result all carry (siteId, reviewId, reviewVersion).
```

Use deterministic encoding, preserve operation order and include expected live
and draft versions in digests. If source identity is unchanged but content
changes, the runtime cache key and preview URL must still change. Record a
review's proposed operations privately, not in the site repository. Do not
hash tokens, time or random request IDs into the input version. A newer turn
must carry forward still-pending edits or explicitly supersede them; never
approve unrelated drafts. Validate customer membership and site ownership
server-side on every action; never trust a URL, client SHA or latest-by-customer.

## 0 — Safety regression and baseline

- Add a failure test around ordinary `finishTurn(..., true)` in `webmaster.ts`.
  Today a failed `holdDrafts` can return null and `if (!held)` reaches `goLive`.
  Branch on review intent. Hold failure preserves drafts and reports retry;
  empty change is a no-op. Missing `expect` after a failed read in
  `site-pending.ts` is not approvable. Distinguish unknown from known null.
  Keep explicit first build and unrelated approved publishing flows separate.
- Trace normal chat, `agentTurn`, menu/settings updates, connector writes,
  idea runs and manual CMS entry editing. Document which can mutate production.
  Resolve conflicts with SPEC before changing unrelated workflows. Every
  ordinary editor mutation must be held; prompts are not enforcement.
- Capture baseline cold start, warm look, tab shell, frame paint, failed
  network requests and observed live revisions on disposable fixtures. Include
  current repo-backed Astro probe and a hosted site with no `code_repo`.

**Gate:** force hold exception, unreadable entry, no-op, and stale approval.
Zero production writes or deploy dispatches. First-build behavior still passes.

## 1 — Prove a standalone hosted site repository locally

1. Export only tracked `front/` files from a pinned platform commit into a
   clean directory under `/home/admin`; do not copy symlinks, build output,
   untracked files, credentials or the engine. Use the same Node major as the
   sandbox. Generate and commit a real npm lockfile to the canonical seed,
   fix undeclared dependencies and remove reliance on `link-deps`. Check
   `astro.config.mjs`, font downloads, design files, media, redirects and
   `/_front/` asset paths. Require `npm ci` and `npm run build` in isolation.
2. Add a small **development content reader**, not a second front. Refactor
   `front/src/kit/engine.ts` so `v1` and `siteOnce` use one resolver. Production
   continues using the in-process engine. In sandbox development only, use a
   read-only review snapshot supplied outside Git by the workspace. Prove the
   Cloudflare Astro dev adapter can read it; if filesystem access isn't available,
   supply it via the dev integration's server-only virtual module. No browser
   secrets, public JSON dump, new per-site variables or production fallback.
   Cache by review, never a process-wide mutable current tenant.
3. Start with a synthetic fixture matching real `site`, `entry`, `entries`
   answers. Then export disposable CMS data through existing authenticated
   server-side reads. Compare the same URLs with the composed Worker: home,
   nested page, list/detail, empty state, 404, menus, theme, media, SEO.
   Include paging, order, slugs, image URLs and settings; verify external asset
   links don't accidentally send requests to the dashboard. Measure snapshot
   size and capture time. If a complete snapshot is infeasible, report numbers
   before designing a remote reader.
4. Run both actual Python runtime paths: warm checkout and frozen revision.
   Edit a visible CSS rule, then make a content-only change. Confirm independent
   review versions, correct rendered output and no interaction with live.
   Verify browser and server shutdown, including timeout/error cases.

**Gate:** clean clone with no sibling `site/`, no live credentials and no
local dependency symlink works under the existing sandbox launch command.
Production build contains no fixture, private data or development reader.
Record exact commands, HTML assertions, screenshots and timing. If the front
needs a different launcher, standardize a repo command with host/port and
process-group shutdown for both examples, not a provider condition.

## 2 — Prove publish and rollback before automating repo creation

- Refactor `packages/sites/scripts/release-front.mjs` into reusable packaging
  functions accepting an explicit build directory. Keep the default template
  command separate. Website builds **only** produce a front artifact; the
  trusted platform stores it without promotion. Verify file paths, module
  namespace, contract, byte hashes, assets and build provenance. Never allow
  artifacts to supply engine modules, Worker bindings, tenant IDs or scripts
  executed by the trusted deployer.
- Build hosted fronts with **one workflow in the platform repository**, not a
  copy in every site repository: `build.yml` dispatched with `{repo, sha}`, a
  job that checks that repository out at that SHA with no deployment
  credentials, and a protected publish step that validates the verified
  repo → site mapping, the approved tree and the artifact before uploading.
  A hosted site repository then carries source and a lockfile only, so there is
  no workflow or token in it to drift; a connected site keeps its own
  repository's workflow because its publisher (Wix, its own CI) is what builds
  it. Reuse platform credentials only in that protected step. Review the
  privilege boundary explicitly:
  composed front code can access `this.env` and Worker bindings. Keep platform
  code review controls for server changes; if untrusted arbitrary server code
  is required, stop for a real binding-isolation design before shipping it.
- Use `sitePlacement`, installed versions, `openRelease(store, engine, front)`
  and `uploadSiteScript` with existing IDs. Preserve installed compatible
  engine, DB, bucket, domain, placement, DO bindings and settings. No
  `createSite`, `deleteSite`, setup, fleet update, default promotion or CMS
  migration during a front release. Serialize against fleet engine changes
  and recheck the base before upload. Record immutable repo SHA/tree ↔ front
  fingerprint ↔ previous front in release history. Verify `x-wh-front`,
  `x-wh-engine` and changed page, not just Actions success.
- On a disposable target only, publish A → B, update the engine via the
  existing release gate, prove B survives, restore A with the compatible
  installed engine. Another fixture and `current.json` must be unchanged.
  Verify D1 sentinel rows, R2 object, media and hostname throughout.

**Gate:** a real hosted build can change one public front without cloning or
rolling back its CMS. Also run the same workflow contract against the existing
SSR release probe. Do not substitute a customer Wix release for a probe.

## 3 — Provision by inheritance; prove source provenance

- Store a reproducible source archive/commit, lockfile, seed version and
  digest alongside each **new default** front fingerprint. Keep artifacts
  immutable. Keep the hosted workflow in the platform repository.
  Derive every new hosted site's private repo from the matching seed, not
  the whole monorepo. Keep all designs needed by existing content. Connected
  sites retain their real source and workflow; never overwrite a repo.
- In the existing site creation queue (`sites.ts`, `site-jobs.ts`) reconcile
  repository identity, `code_repo`, site-agent access and coordinator registry
  via the existing provisioning path. Verify GitHub repo-create and workflow
  permissions separately from contents/dispatch. Use one app installation,
  not copied personal credentials. If permissions are missing, report the
  exact missing capability. Never give a sandbox the fleet read key after
  checkout; verify access isolation. A retry after each step must adopt only
  a verified owned resource, never duplicate, overwrite or delete one.
- For existing hosted sites, build a read-only fleet inventory of installed
  engine/front, repo mapping and provable source. Match by stored provenance
  or verified historical rebuild. Earlier manifests keep the *built* module
  text (`fronts/<front>/modules.json.gz`) and assets — a bundle, with no
  package.json, lockfile or authored `.astro` sources — so a standalone repo
  cannot be reconstructed from them. Never seed today's front over an unknown version,
  decompile it or silently change the design. Report unmatched sites and
  preserve their current experience. No cutover until all required mappings
  and compatibility proofs exist. One idempotent fleet mechanism, dry-run by
  default; no hand-maintained site list or per-tenant enable switches.
- A site edited after a branch-only publish must start from its **actual live
  commit**. Trace the default clone, `site-stage.ts` main-base check and
  no-PR release path. Either advance canonical main safely after verified
  release or consistently resolve the verified release SHA in checkout,
  staging and rollback. Never reset a dirty disk. On stale snapshot compare
  base and outstanding review; recover or report conflict before editing.

**Gate:** create a disposable site, retry provisioning twice, edit, publish,
destroy its sandbox after saving state, wake clean, edit again. The second
edit includes the first. Unknown provenance does not modify anything.

## 4 — One durable review for code and content

- Route editor turns through the existing `agentTurn` once mappings exist.
  Supply the same CMS tools through a scoped bridge: reads plus proposed writes,
  with all mutations held by the bridge, not a model instruction. No broad
  live-write credentials in development. Inspect current preview environment
  and remove production mutation capability before claiming this guarantee.
- Reuse `site-pending.ts` held calls and `site-publish.ts` revision reads.
  Build the read model from published data plus only this review's edits.
  Apply overlays before list order/pagination; support new items, slug changes,
  removals, menus, settings, theme/code and referenced assets. Use stable
  temporary IDs for related new objects. Pin existing draft and live versions.
  Another person's draft cannot appear. For externally rendered repositories,
  prove their data layer can consume a staged read model before offering CMS
  edits. A source-only repo needs no fake CMS. Unsupported writes fail closed
  with an explanation; never display production as a draft.
- Freeze source using the existing revision manifest; make approved input
  recoverable independently of sandbox snapshots. Prefer automatic private
  staging of a non-deploying immutable branch using existing `stageRevision`
  plus private review metadata/snapshot storage. Verify branch pushes cannot
  auto-deploy. If not safe, persist the bounded diff privately and stage only
  on approval. Test large/binary files against existing limits. Retain only
  referenced reviews, define expiry/cleanup and preserve rollback data.
- Use the same content snapshot for agent look and frozen preview. Recover
  from clean disk by verified base + stored change + matching content; compare
  digest before serving. If unavailable, report retry, not a new revision.

**Gate:** source-only, content-only and combined turns, successive edits,
two owners, unrelated draft, failed prepare, stale live data, sleep and
fresh-disk restore. Verify no customer-facing change before approval.

## 5 — One private preview URL and toolbar

- First wire the common review through the existing frame to decouple
  correctness from transport. In `workspace.tsx` replace independent `newest`
  and `shown` with one site-scoped resolver. Share `site-frame.tsx` and toolbar
  across layouts. Publish is bound to the rendered review version, not latest
  chat. Keep Live site separate. Same href for iframe and fullscreen.
- Stream the shell before remote calls. One bounded status loop, not multiple
  page refreshers. Wake through the existing queue/control path, deduplicate,
  show actual connection and preparation states, retry errors and cancel
  superseded requests. `prepared` is not serving; require a matching successful
  document, not merely iframe `load`. A last-good frame cannot approve the
  pending change. No blocking builds in requests or `waitUntil`.
- For speed, prove one private root origin per review via existing wildcard
  `dispatch/src/index.js` → `sandbox/src/sandbox.ts` → `tenant-sandbox.ts`
  → frozen runtime. Verify DNS, TLS, route precedence, service binding and
  permissions on a disposable host first. Use one DNS label, reserved before
  public routing/canonical redirects. The dashboard and box are control only.
  No per-site DNS. If blocked, retain the known working transport and report
  the gap rather than building another path-rewriting system.
- Authorize **every** request, including assets. Use an expiring high-entropy
  review grant bound to site and version, never a predictable hostname or
  tenant token. Test iframe with third-party cookies blocked and fullscreen.
  Keep grants out of logs/referrers and shared caches. Restrict framing to
  dashboard, isolate origins, noindex, deny admin/control routes, arbitrary
  filesystem access, unsafe redirects and mutations. Do not expose raw Vite.
  Test root imports, CSS, fonts, image URLs, query strings, redirects and deep
  links. Remove old mount rewrites only after equivalent browser proof.
- Visible preview activity keeps the workspace available. Stop on hide/close,
  preserve existing idle snapshot policy and explicit kill paths. Verify
  restored disks run compatible runtime code; never destroy the only copy
  of an outstanding review to install an image.

**Gate:** same browser test for both fixtures, no broken requests or preview
assets through the box after transport switch. Cross-site and expired requests
denied. Target shell/status <1 s, warm first paint <3 s, warm agent look <2 s.
Report cold start separately and actual timings, not inferred request sums.

## 6 — One publish transaction from the owner's perspective

1. Authenticate, resolve the visible review and atomically claim its version
   in D1. Enqueue existing job type or extend `site-jobs.ts` with one typed
   job. Include idempotency key and recorded phases. Recover an enqueue
   failure; do not strand a claim. Repeated clicks return the same job.
2. Preflight **all** base commits, tree, live/draft expectations and content
   dependencies before writing. Missing or changed inputs mean stale. Verify
   conditional writes at the CMS boundary: `publishEntry` currently posts
   `{}` after a read, which alone cannot prevent concurrent draft changes.
   Prove a version conflict at the actual write is rejected.
3. If source changed, stage/reuse exactly the reviewed tree. For `build.yml`
   pin checkout to the SHA even in the no-PR path; `site-release.ts` currently
   sends a mutable branch there. Distinguish dispatch ref, workflow run head
   and actual build checkout. Bind run ID and provenance, reconcile lost
   dispatch responses instead of sending another release. Verify output.
4. Apply held CMS changes only after successful compatible source deployment,
   in dependency order, recording each result. For combined changes require
   the new code to tolerate old data during transition. If not possible,
   block before any write until the destination supports atomic promotion.
   Never promise atomicity across two APIs. On partial failure state exactly
   which changes landed; resume only unmet matching operations. Do not blindly
   undo newer manual edits. CMS-only approvals skip the build.
5. Confirm both live source and content. Record previous verified release and
   content IDs for the existing undo flow, advance the workspace base, mark
   the review live and refresh the window. Rollback checks intervening edits
   and restores the intended front/content, not engine, database or bucket.

**Gate:** double click, queue redelivery, moved branch, changed draft mid-job,
failed build, lost response, partial CMS write, reload during publish, rollback
and a subsequent edit. One visible outcome and no duplicate live operation.

## Completion checklist for the implementing agent

Run `npx tsc --noEmit` and affected Vitest suites from `apps/web`; add tests
for the new invariants, run the actual workspace Python and sandbox Worker
suites, isolated `npm ci`/build, hosted content contract and engine update
gates. Follow checkout instructions for exact commands. No live release as
part of unit testing. Record pre-existing failures separately.

Deliver a two-column proof (disposable SSR repo / disposable hosted EmDash)
for cold open, warm edit, fullscreen, publish, undo and second edit. Include
review ID, source/tree, content versions, verified deployment, latency and
anonymous live checks before/after. Include a second isolated site as control.
List proof gaps explicitly. Retire legacy staging UI, duplicate pollers,
proxy paths and editor-only alternate turn logic only after their consumers
are covered. Preserve the CMS admin, shared engine lifecycle, platform first
build and unrelated connectors. No tenant rollout without explicit approval.
