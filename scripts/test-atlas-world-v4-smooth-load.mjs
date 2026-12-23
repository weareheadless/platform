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
 *  - frame-budgeted sector artifact build + sliced view boot + program warm queue;
 *  - one-tile-per-frame outward reveal coordinated with sector-layers roots, input guard
 *    and reduced-motion/low-power/save-data snap policy;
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
ok(runtimeSrc.includes("const BUILD_BUDGET_MS = 5;") && runtimeSrc.includes("const BUILD_BACKLOG_MAX = 3;"), "build budget/backlog constants");
ok(runtimeSrc.includes("async function buildSectorArtifact(sec, msg, slice)"), "buildSectorArtifact is async/sliced");
ok(runtimeSrc.includes("await __by(\"trees\")") && runtimeSrc.includes("await __by(\"forest\")"), "build yields inside trees/forest loops");
ok(runtimeSrc.includes("function pumpBuildQueue()") && runtimeSrc.includes("state.buildBusy = true;"), "serialized build queue");
ok(runtimeSrc.includes("function slowFrameRender()") && runtimeSrc.includes("function schedulePumpBuild()"), "slow-frame renderer detection + pump scheduling");
ok(runtimeSrc.includes("job.renderer.compile(view, v.camera, v.scene)"), "slow frames compile synchronously instead of timer-polled compileAsync");
ok(runtimeSrc.includes("function pumpWarmQueue()") && runtimeSrc.includes("compileAsync(view, v.camera, v.scene)"), "budgeted program warm queue");
ok(runtimeSrc.includes("async function warmSceneBeforeFirstFrame()"), "scene material warm before first frame");
ok(runtimeSrc.includes("async function createView(fieldTex, fieldMeta, leavesTex, seaJson)"), "createView async/sliced");
ok(runtimeSrc.includes("await createAmbientLife(scene);"), "ambient life awaited");
ok(runtimeSrc.includes("await smoothBootYield(\"boot-shared\")") && runtimeSrc.includes("await smoothBootYield(\"boot-roof-kit\")"), "boot yields between stages");
ok(runtimeSrc.includes("await warmSceneBeforeFirstFrame();"), "boot awaits scene warm before opening/first paint");
ok(runtimeSrc.includes("state.viewBuilding") && runtimeSrc.includes("async function restoreFromManifest()"), "view building guard + async restore");
ok(runtimeSrc.includes("function revealAnimationAllowed()") && runtimeSrc.includes("state.power && (state.power.lowPower || state.power.saveData)"), "reveal animation policy");
ok(runtimeSrc.includes("function bindRevealInputGuards()") && runtimeSrc.includes("window, \"pointerdown\"") && runtimeSrc.includes("window, \"wheel\"") && runtimeSrc.includes("window, \"keydown\""), "input guards stop reveal");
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
