#!/usr/bin/env node
/**
 * Focused Atlas V4 smooth-load checks — Node only, no Chromium/browser.
 *
 * Checks the generated same-site worker/runtime contracts for the base-sector loading
 * and reveal work:
 *  - worker separate first-byte and inter-chunk idle stall timeouts (legacy numeric timeout
 *    still maps to both), timeoutPhase reported, streaming with pauses inside the idle
 *    window is not aborted;
 *  - runtime separate timeout constants passed in the load-sector message, queue-drain
 *    retry pass with backoff, MAX_ATTEMPTS 4;
 *  - query flag `baseload=budget` (default off): base-sector frame-budget build queue,
 *    sliced view boot, program warm queue and one-tile-per-frame reveal behind the flag;
 *    flag off keeps the pinned base-sector build/reveal path;
 *  - input guard + reduced-motion/low-power/save-data snap policy always on;
 *  - reveal progress event + getter (runtime api + wrapper capabilities/state/event).
 *
 *   node scripts/test-atlas-world-v4-smooth-load.mjs
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const manifestText = readFileSync(resolve(ROOT, "front/src/designs/atlas/client/world-v4/manifest.generated.ts"), "utf8");
const hash = /"hash":\s*"([0-9a-f]{12})"/.exec(manifestText)?.[1];
assert.ok(hash, "generated package hash present");
const pkgDir = resolve(ROOT, `front/public/_front/atlas-world-v4/${hash}`);
const runtimeSrc = readFileSync(resolve(pkgDir, "runtime.mjs"), "utf8");
const workerPath = resolve(pkgDir, "worker.mjs");
const indexSrc = readFileSync(resolve(ROOT, "front/src/designs/atlas/client/world-v4/index.ts"), "utf8");

let checks = 0;
function ok(cond, msg) { assert.ok(cond, msg); checks++; }

// --- runtime source contract
ok(runtimeSrc.includes("const MAX_ATTEMPTS = 4;"), "MAX_ATTEMPTS is 4");
ok(runtimeSrc.includes("const FIRST_BYTE_TIMEOUT_MS = 25000;"), "first-byte timeout 25s");
ok(runtimeSrc.includes("const IDLE_TIMEOUT_MS = 45000;"), "idle timeout 45s");
ok(runtimeSrc.includes("const RETRY_BACKOFF_MS = [750, 2500, 8000];"), "retry backoff constant");
ok(runtimeSrc.includes("timeoutMs: IDLE_TIMEOUT_MS, firstByteTimeoutMs: FIRST_BYTE_TIMEOUT_MS, idleTimeoutMs: IDLE_TIMEOUT_MS"), "load-sector message passes separate timeouts");
ok(runtimeSrc.includes("sec.status = \"retry-wait\";") && runtimeSrc.includes("sec.retryDueAt = now() + delay;"), "network failure schedules retry-wait after backoff");
ok(runtimeSrc.includes("if (state.inflightCount > 0 || state.retryQueue.length > 0) return;"), "retry pass waits for queue drain");
ok(runtimeSrc.includes("state.drainRetryTimer = setTimeout("), "single earliest-due retry timer");
ok(runtimeSrc.includes("function baseLoadBudgetEnabled()") && runtimeSrc.includes("new URLSearchParams(location.search).get(\"baseload\") === \"budget\""), "baseload=budget query flag defaults off");
ok(runtimeSrc.includes("if (!baseLoadBudgetEnabled()) return Promise.resolve();"), "flag off boot yields resolve as microtasks (pinned boot)");
ok(runtimeSrc.includes("slice = slice || null;") && runtimeSrc.includes("if (slice) await buildYield(slice, phase, sec);"), "flag off build checkpoints do not frame-yield");
ok(runtimeSrc.includes("function buildSectorArtifactPinned(sec, msg)") && runtimeSrc.includes("if (!baseLoadBudgetEnabled()) {\n\t\t\ttry {\n\t\t\t\tconst tb = now();\n\t\t\t\tconst art = buildSectorArtifactPinned(sec, msg);"), "flag off builds the pinned synchronous artifact in the worker response path");
ok(runtimeSrc.includes('sec.status = budget ? "warming" : "ready";') && runtimeSrc.includes("if (!budget) scheduleReveal(sec, t1);"), "flag off installs ready and reveals like pinned runtime");
ok(runtimeSrc.includes("sec.group.visible = !budget;") && runtimeSrc.includes("// Pinned runtime behavior: every due tile starts its rise in the same frame."), "flag off restores pinned base-sector rise scheduling");
ok(runtimeSrc.includes("if (baseLoadBudgetEnabled()) {\n\t\ttry { if (typeof _atlasReleaseSectorLayerReveals") && runtimeSrc.includes("if (baseLoadBudgetEnabled()) {\n\t\t// ATLAS-SMOOTH-LOAD: due tiles start outward"), "layer release + one-per-frame pacing only behind flag");
ok(indexSrc.includes('URLSearchParams(window.location.search).get("baseload")') && indexSrc.includes('params.set("baseload", baseload)'), "wrapper forwards ?baseload= to runtime query");
ok(runtimeSrc.includes("const BUILD_BUDGET_MS = 5;") && runtimeSrc.includes("const BUILD_BACKLOG_MAX = 3;") && runtimeSrc.includes("const LOAD_BUDGET_MIN_MS = 1;"), "build budget/backlog constants");
ok(runtimeSrc.includes("async function buildSectorArtifact(sec, msg, slice)"), "buildSectorArtifact is async/sliced");
ok(runtimeSrc.includes("await __by(\"trees\")") && runtimeSrc.includes("await __by(\"forest\")"), "build yields inside trees/forest loops");
ok(runtimeSrc.includes("function pumpBuildQueue()") && runtimeSrc.includes("state.buildBusy = true;"), "serialized build queue");
ok(runtimeSrc.includes("function frameAwareBudgetMs()") && runtimeSrc.includes("function schedulePumpBuild()") && runtimeSrc.includes("function nextLoadTurn()"), "adaptive budget + turn scheduling");
ok(!runtimeSrc.includes("slowFrameRender()") && !runtimeSrc.includes("return 60000") && !runtimeSrc.includes("Promise.resolve().then(pump"), "no burst/microtask fallback");
ok(runtimeSrc.includes("requestAnimationFrame(function () { setTimeout(go, 0); })") && runtimeSrc.includes("if (slice.frame !== frame) { slice.frame = frame; slice.startMs = now(); }"), "slices resume once per frame (one unit per frame, per-frame budget)");
ok(runtimeSrc.includes("function pumpWarmQueue()") && runtimeSrc.includes("compileAsync(view, v.camera, v.scene)") && !runtimeSrc.includes("slow && typeof job.renderer.compile"), "warm queue always uses compileAsync (no sync compile burst)");
ok(runtimeSrc.includes("function supportsParallelCompile(renderer)") && runtimeSrc.includes("KHR_parallel_shader_compile") && runtimeSrc.includes("if (!supportsParallelCompile(v.renderer)) return;"), "warm splitting gated on parallel shader compile (sync-link driver compiles in the render task)");
ok(runtimeSrc.includes("if (!supportsParallelCompile(state.view.renderer)) { finishSectorWarm(sec); return; }"), "base sector warm gate skipped without parallel compile");
ok(runtimeSrc.includes("scheduleWarmTurn(Math.max(syncMs, dur))"), "heavy warm compile defers next warm job");
ok(runtimeSrc.includes("async function warmSceneBeforeFirstFrame()"), "scene material warm before first frame");
ok(runtimeSrc.includes("async function createView(fieldTex, fieldMeta, leavesTex, seaJson)"), "createView async/sliced");
ok(runtimeSrc.includes("await createAmbientLife(scene);"), "ambient life awaited");
ok(runtimeSrc.includes("await smoothBootYield(\"boot-shared\")") && runtimeSrc.includes("await smoothBootYield(\"boot-roof-kit\")"), "boot yields between stages");
ok(runtimeSrc.includes("await warmSceneBeforeFirstFrame();"), "boot awaits scene warm before opening/first paint");
ok(runtimeSrc.includes("state.viewBuilding") && runtimeSrc.includes("async function restoreFromManifest()"), "view building guard + async restore");
ok(runtimeSrc.includes("function revealAnimationAllowed()") && runtimeSrc.includes("state.power && (state.power.lowPower || state.power.saveData)"), "reveal animation policy");
ok(runtimeSrc.includes("function bindRevealInputGuards()") && runtimeSrc.includes("window, \"pointerdown\"") && runtimeSrc.includes("window, \"pointercancel\"") && runtimeSrc.includes("window, \"touchstart\"") && runtimeSrc.includes("window, \"wheel\"") && runtimeSrc.includes("window, \"keydown\""), "pointer/touch/wheel/key input guards stop reveal");
ok(runtimeSrc.includes("finishRevealNow(\"input-\" + kind)") && runtimeSrc.includes("if (typeof _atlasFinishSectorLayerReveals === \"function\") _atlasFinishSectorLayerReveals(reason || \"static\")"), "input snap finishes base and layer reveals at once");
ok(runtimeSrc.includes("function finishRevealNow(reason)"), "finishRevealNow snap helper");
ok(runtimeSrc.includes("_atlasReleaseSectorLayerReveals(sec.key, \"base-reveal\")"), "base reveal releases sector layer roots");
ok(runtimeSrc.includes("function computeRevealProgress()") && runtimeSrc.includes("function getRevealProgress()"), "reveal progress compute/getter");
ok(runtimeSrc.includes("ev(\"reveal-progress\", Object.assign({ reason: reason || null }, p));"), "reveal-progress event emitted");
ok(runtimeSrc.includes("getRevealProgress() { return getRevealProgress(); }"), "runtime api exposes getRevealProgress");
ok(runtimeSrc.includes("reveal: getRevealProgress()"), "runtime getState exposes reveal snapshot");
ok(runtimeSrc.includes("if (sec.group && (sec.status === \"waiting\" || sec.status === \"settling\"))") && runtimeSrc.includes("sec.group.position.y = 0; sec.group.visible = true; sec.status = \"active\";"), "suppress snaps waiting/settling sectors");
ok(runtimeSrc.includes("if (p.lowPower) suppressAssembly(\"low-power\");"), "low-power/save-data suppresses reveal");
ok(runtimeSrc.includes("if (t >= sec.revealAt)") && runtimeSrc.includes("due.sort("), "reveal starts due tiles outward by camera distance");
ok(runtimeSrc.includes("// ATLAS-SMOOTH-LOAD"), "smooth-load transform marker present");

// --- adaptive budget + liveness unit checks (extracted generated functions)
{
	const fnSrc = runtimeSrc.slice(runtimeSrc.indexOf("function frameAwareBudgetMs()"), runtimeSrc.indexOf("function scheduleLoadTurn("));
	const mk = new Function("state", "now", "BUILD_BUDGET_MS", "LOAD_BUDGET_MIN_MS", "setTimeout", "requestAnimationFrame", "Promise", fnSrc + "\nreturn { frameAwareBudgetMs, nextLoadTurn };");
	const state = { loadBudgetMs: undefined, loadBudgetFrame: undefined };
	let timers = [];
	const fakeSetTimeout = (fn, ms) => { timers.push({ fn, ms, raf: false }); };
	const rafs = [];
	const fakeRaf = (fn) => { rafs.push(fn); };
	const api = mk(state, () => 1000, 5, 1, fakeSetTimeout, fakeRaf, Promise);
	assert.equal(api.frameAwareBudgetMs(), 5, "initial budget is max");
	state.loadFrameGapMs = 60; state.loadFrameSeq = 1;
	assert.equal(api.frameAwareBudgetMs(), 2.5, "budget halves on long frame");
	state.loadFrameSeq = 2;
	assert.equal(api.frameAwareBudgetMs(), 1.25, "budget keeps shrinking");
	state.loadFrameSeq = 3;
	assert.equal(api.frameAwareBudgetMs(), 1, "budget clamps at minimum 1ms");
	for (let f = 4; f < 12; f++) { state.loadFrameGapMs = 16.7; state.loadFrameSeq = f; api.frameAwareBudgetMs(); }
	assert.equal(api.frameAwareBudgetMs(), 5, "budget grows back under 60 fps headroom");
	assert.ok(state.loadBudgetMs >= 1 && state.loadBudgetMs <= 5, "budget bounded");
	// nextLoadTurn must wait for requestAnimationFrame, not resolve via timer alone
	state.loadFrameGapMs = 60; state.loadFrameSeq = 20; state.loadBudgetMs = 1; state.loadBudgetFrame = undefined;
	assert.equal(api.frameAwareBudgetMs(), 1, "slow frame budget at floor");
	// A multi-second unrelated blocking task gap is not a frame budget signal; render cost decides.
	state.loadFrameGapMs = 4000; state.loadFrameSeq = 21; state.metrics = { renderTimesMs: [5] };
	assert.equal(api.frameAwareBudgetMs(), 2, "4s task gap ignored; fast render grows the budget");
	state.loadFrameSeq = 22; assert.equal(api.frameAwareBudgetMs(), 4, "doubles under headroom");
	state.metrics = { renderTimesMs: [60] }; state.loadFrameSeq = 23;
	assert.equal(api.frameAwareBudgetMs(), 2, "halves when render frame time is high");
	state.metrics = { renderTimesMs: [2] }; state.loadFrameSeq = 24; state.loadFrameGapMs = 70;
	assert.equal(api.frameAwareBudgetMs(), 1, "a genuinely slow 70ms frame reaches the floor");
	state.metrics = { renderTimesMs: [4000] }; state.loadFrameSeq = 25; state.loadFrameGapMs = 16.7;
	assert.equal(api.frameAwareBudgetMs(), 1, "a slow render call keeps the budget at the floor");
	state.metrics = { renderTimesMs: [2] }; state.loadFrameSeq = 26; state.loadFrameGapMs = 16.7;
	assert.equal(api.frameAwareBudgetMs(), 2, "healthy frames grow the budget back after a stall");
	timers = []; rafs.length = 0;
	let resolved = 0;
	const p1 = api.nextLoadTurn(); p1.then(() => resolved++);
	await Promise.resolve();
	assert.equal(rafs.length, 1, "schedules a frame boundary");
	assert.equal(timers.length, 1, "does not resume in same task; fallback timer armed");
	assert.ok(timers[0].ms === 150, "rAF-starvation fallback is bounded");
	rafs[0]();
	assert.equal(timers.length, 2, "resume scheduled after frame callback");
	timers[1].fn();
	await p1;
	assert.equal(resolved, 1, "resumes after frame callback");
	timers = []; rafs.length = 0;
	const p2 = api.nextLoadTurn(); p2.then(() => resolved++);
	assert.equal(timers.length, 1, "fallback armed for each turn");
	timers[0].fn();
	await p2;
	rafs[0]();
	await p2;
	assert.equal(resolved, 2, "rAF starvation fallback still delivers one unit");
	// buildYield: no yield under budget (at least one unit runs), yields exactly once at budget
	const bySrc = runtimeSrc.slice(runtimeSrc.indexOf("async function buildYield("), runtimeSrc.indexOf("function revealAnimationAllowed()"));
	let turns = 0;
	let clock = 0;
	const bstate = { revision: 0, metrics: {} };
	const bApi = new Function("state", "now", "frameAwareBudgetMs", "nextLoadTurn", "ensureFrameProbe", bySrc + "\nreturn { buildYield };")(bstate, () => clock, () => 5, async () => { turns++; }, () => {});
	const slice = { startMs: 0, gen: 0 };
	clock = 2; await bApi.buildYield(slice, "unit", {});
	assert.equal(turns, 0, "unit runs while inside budget");
	clock = 8; await bApi.buildYield(slice, "unit", {});
	assert.equal(turns, 1, "yield exactly once after budget");
	assert.equal(bstate.metrics.buildSlices, 1, "yield counted");
	clock = 9; await bApi.buildYield(slice, "unit", {});
	assert.equal(turns, 1, "at least one unit runs before next yield");
}

// --- wrapper contract
ok(indexSrc.includes("reveal-progress") && indexSrc.includes("getRevealProgress"), "wrapper forwards reveal progress event/getter");
ok(indexSrc.includes("revealFraction: Number(revealState?.fraction) || 0") && indexSrc.includes("sectorsPending: Number(revealState?.sectorsPending) || 0"), "wrapper capabilities expose reveal fraction/pending");
ok(indexSrc.includes("reveal: WorldV4RevealProgress | null;") && indexSrc.includes("reveal: revealState,"), "wrapper state exposes reveal snapshot");

// --- generated worker stall timeout behavior
let resolveResult = null;
let nextFetch = null;
globalThis.self = { postMessage(message) { if (resolveResult) resolveResult(message); }, onmessage: null };
globalThis.fetch = async (url, opts) => {
	if (!nextFetch) throw new Error("unexpected fetch " + url);
	return nextFetch(url, opts);
};
await import(`${pathToFileURL(workerPath).href}?smooth-load-test=${Date.now()}`);
let seq = 0;
function runWorker(opts, fetchImpl) {
	return new Promise((resolveMsg, reject) => {
		const timer = setTimeout(() => reject(new Error("worker test timed out")), 4000);
		resolveResult = (m) => { clearTimeout(timer); resolveMsg(m); };
		nextFetch = fetchImpl;
		globalThis.self.onmessage({ data: { type: "load-sector", requestId: ++seq, key: "0_0", url: "https://same-site.invalid/tiles/sector_0_0.bin.gz", version: "vtest", ...opts } });
	});
}
{
	const t0 = Date.now();
	const msg = await runWorker({ firstByteTimeoutMs: 70, idleTimeoutMs: 500 }, (url, opts) => new Promise((resolve, reject) => {
		opts.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
	}));
	ok(msg.ok === false && msg.code === "timeout" && msg.timeoutPhase === "first-byte", "worker reports first-byte timeout phase");
	ok(Date.now() - t0 < 1500, "first-byte timeout fires on its own timer");
}
{
	const msg = await runWorker({ firstByteTimeoutMs: 500, idleTimeoutMs: 90 }, async (url, opts) => {
		const stream = new ReadableStream({
			start(controller) {
				controller.enqueue(new Uint8Array([1, 2, 3]));
				opts.signal.addEventListener("abort", () => { try { controller.error(new Error("aborted")); } catch (_) {} });
			},
		});
		return { ok: true, status: 200, headers: { get: () => null }, body: stream };
	});
	ok(msg.ok === false && msg.code === "timeout" && msg.timeoutPhase === "idle", "worker reports inter-chunk idle timeout phase");
}
{
	const msg = await runWorker({ firstByteTimeoutMs: 500, idleTimeoutMs: 120 }, async (url, opts) => {
		const stream = new ReadableStream({
			async start(controller) {
				for (let i = 0; i < 4; i++) { await new Promise((r) => setTimeout(r, 40)); controller.enqueue(new Uint8Array([1, 2, 3, 4])); }
				controller.close();
			},
		});
		return { ok: true, status: 200, headers: { get: () => "4" }, body: stream };
	});
	ok(msg.code !== "timeout", "streaming body with chunks inside the idle window is not aborted as timeout");
}
{
	// legacy numeric timeoutMs remains accepted: still times out after that many ms
	const msg = await runWorker({ timeoutMs: 80 }, (url, opts) => new Promise((resolve, reject) => {
		opts.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
	}));
	ok(msg.ok === false && msg.code === "timeout", "legacy numeric timeoutMs still times out");
}
console.log(`test-atlas-world-v4-smooth-load: ${checks} assertions passed (${hash}; Node worker/runtime contract, no Chromium)`);
