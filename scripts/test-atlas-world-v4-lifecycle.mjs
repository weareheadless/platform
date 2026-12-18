#!/usr/bin/env node
/**
 * Focused native world-v4 lifecycle tests — jsdom only, no Chromium, no dev server, no network.
 *
 * Covers the W2 renderer defects:
 *  - runtime module import failure resolves `ready` into fallback, emits error + fallback,
 *    and does not leave a pending promise/unhandled rejection;
 *  - explicit in-place `retry()` bypasses a failed module URL with a fresh query URL,
 *    keeps retry attempts finite/explicit, and reuses a cached successful module URL;
 *  - initial deferred autoStart emits `loading` after `mountWorldV4()` returns so
 *    `handle.on("loading", ...)` sees it; autoStart:false emits it only on start();
 *  - destroy during a pending load settles and does not start/emit later.
 *
 *   node scripts/test-atlas-world-v4-lifecycle.mjs
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
function loadJsdom() {
	const candidates = [
		process.env.JSDOM_PATH,
		"jsdom",
		"/home/admin/.hermes/hermes-agent/node_modules/jsdom",
		"/home/admin/shot/node_modules/jsdom",
	].filter(Boolean);
	for (const candidate of candidates) {
		try {
			return require(candidate).JSDOM;
		} catch {
			// try next location
		}
	}
	throw new Error("jsdom not found; set JSDOM_PATH to a jsdom package directory");
}
const JSDOM = loadJsdom();

const dom = new JSDOM("<!doctype html><html><body><div id=\"mount\"></div></body></html>", {
	url: "http://localhost/explore?town=tulum",
	pretendToBeVisual: true,
});
for (const key of ["window", "document", "HTMLElement", "Element", "Node", "Event", "CustomEvent", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "matchMedia"]) {
	globalThis[key] = dom.window[key];
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const unhandled = [];
process.on("unhandledRejection", (reason) => unhandled.push(reason));

const { mountWorldV4 } = await import("../front/src/designs/atlas/client/world-v4/index.ts");

let assertions = 0;
const ok = (value, message) => {
	assert.ok(value, message);
	assertions += 1;
};
const eq = (actual, expected, message) => {
	assert.deepEqual(actual, expected, message);
	assertions += 1;
};

const settle = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
const withTimeout = (promise, label, ms = 2000) =>
	Promise.race([
		promise,
		new Promise((_, reject) => setTimeout(() => reject(new Error(`timeout waiting for ${label}`)), ms)),
	]);

function makeFakeRuntimeSource({ label }) {
	return `
globalThis.__moduleLoads = globalThis.__moduleLoads || [];
globalThis.__moduleLoads.push({ label: ${JSON.stringify(label)}, url: import.meta.url, t: Date.now() });
const failFlag = new URL("./ready.flag", import.meta.url);
import { existsSync } from "node:fs";
if (!existsSync(failFlag.pathname)) throw new Error("simulated runtime module failure");
export function createWorldRuntime(env) {
	let destroyed = false;
	let ready = true;
	const api = {
		getState() {
			return { ready, loadedSectors: 1, totalSectors: 56, failedSectors: [], failedWebgl: false, failedPriority: false, activeView: "city", restView: "city", pose: { x: 0, y: 64, z: 420, headingDeg: 41.5, pitchDeg: -12 }, language: "en", metrics: { bytesFetchedTiles: 1234, bytesFetchedTileBodies: 4321, bytesDecodedTiles: 4321, requestsStarted: 2, requestsCompleted: 1, requestsFailed: 0, retries: 1, readyAt: 5 } };
		},
		setNativeSelection() {},
		focusNativeSelection() {},
		setView() {},
		setLanguage() {},
		setEffects() {},
		setClockPreset() {},
		setClockTime() {},
		restoreCamera() {},
		getCamera() { return api.getState().pose; },
		resizeView() {},
	};
	return {
		start() {
			globalThis.__runtimeStarts = globalThis.__runtimeStarts || [];
			globalThis.__runtimeStarts.push({ label: ${JSON.stringify(label)}, destroyed });
			if (typeof env.onEvent === "function") {
				env.onEvent({ type: "first-paint", triangles: 1, calls: 1, ms: 1 });
				env.onEvent({ type: "ready", loaded: 1, total: 56, bytesFetchedTiles: 1234, ms: 5 });
			}
			return Promise.resolve();
		},
		destroy() {
			destroyed = true;
			globalThis.__runtimeDestroys = (globalThis.__runtimeDestroys || 0) + 1;
		},
		get api() { return api; },
		getState() { return api.getState(); },
	};
}
`;
}

const roots = [];
function makePackage(label) {
	const dir = mkdtempSync(join(tmpdir(), `atlas-v4-lifecycle-${label}-`));
	roots.push(dir);
	writeFileSync(join(dir, "runtime.mjs"), makeFakeRuntimeSource({ label }), "utf8");
	return dir;
}
const baseFor = (dir) => `${pathToFileURL(dir).href}/`;

function mount(container, base, extra = {}) {
	const all = [];
	const handle = mountWorldV4(container, {
		assetBase: base,
		locale: "en",
		view: "city",
		clock: "day",
		autoStart: true,
		onEvent: (event) => all.push({ origin: "option", type: event.type, event }),
		...extra,
	});
	const on = [];
	for (const type of ["loading", "error", "fallback", "ready", "retry", "mount"]) {
		handle.on(type, (event) => on.push({ origin: "handle", type, event }));
	}
	return { handle, all, on, types: () => ({ option: all.map((e) => e.type), handle: on.map((e) => e.type) }) };
}

// 1. Initial mount: loading is emitted after mountWorldV4 returns (visible to handle.on),
//    and module import failure settles ready into fallback with error + fallback.
{
	const dir = makePackage("initial-failure");
	globalThis.__moduleLoads = [];
	const container = document.createElement("div");
	document.body.appendChild(container);
	const m = mount(container, baseFor(dir));
	eq(m.handle.getState().status, "loading", "autoStart mount starts in loading before deferred boot");
	eq(m.types().option, ["mount"], "mount emitted synchronously; loading not missed before listeners attach");
	let timeout = false;
	const state = await withTimeout(m.handle.ready, "ready after module failure").catch((error) => {
		timeout = true;
		throw error;
	});
	ok(!timeout, "ready resolves after module import failure");
	eq(state.status, "fallback", "module import failure resolves ready to fallback");
	eq(m.handle.getState().fallbackReason, "runtime-load-failed", "module import failure carries fallbackReason");
	const optionTypes = m.types().option;
	const handleTypes = m.types().handle;
	eq(optionTypes.slice(0, 4), ["mount", "loading", "error", "fallback"], "option events: mount, loading, error, fallback");
	ok(handleTypes.includes("loading"), "handle.on sees initial loading emitted after mount returned");
	ok(handleTypes.includes("error") && handleTypes.includes("fallback"), "handle.on sees error and fallback");
	const errorEvent = m.on.find((e) => e.type === "error").event;
	ok(errorEvent.kind === "runtime-load-failed" && /simulated runtime module failure/.test(errorEvent.message), "error event carries module failure message");
	ok(m.on.find((e) => e.type === "fallback").event.reason === "runtime-load-failed", "fallback event reason matches state");
	const firstUrl = globalThis.__moduleLoads.at(-1).url;
	ok(!/[?&]retry=/.test(firstUrl), "first import uses the plain runtime.mjs URL");

	// Explicit retry after failure (flag still absent) uses a fresh URL and fails cleanly again.
	const retryFailedPromise = m.handle.retry();
	const retryFailed = await withTimeout(retryFailedPromise, "failed retry");
	eq(retryFailed.status, "fallback", "explicit retry still falling back when module fails");
	const secondUrl = globalThis.__moduleLoads.at(-1).url;
	ok(secondUrl !== firstUrl && /[?&]retry=2\b/.test(secondUrl), `retry uses a fresh cache-busted module URL (${firstUrl} -> ${secondUrl})`);
	ok(m.types().option.includes("retry"), "retry event emitted before loading/error");
	const retryStart = m.types().option.lastIndexOf("retry");
	const retryLoading = m.types().option.indexOf("loading", retryStart);
	ok(retryStart >= 0 && retryLoading > retryStart, "loading precedes the retry attempt's result events");

	// Now make the module loadable; the next explicit retry must succeed in place.
	writeFileSync(join(dir, "ready.flag"), "ok\n", "utf8");
	const readyAgain = await withTimeout(m.handle.retry(), "successful retry");
	eq(readyAgain.status, "ready", "in-place explicit retry reaches ready after the module becomes available");
	ok(m.handle.getState().fallbackReason === null, "successful retry clears fallbackReason");
	const thirdUrl = globalThis.__moduleLoads.at(-1).url;
	ok(thirdUrl !== secondUrl && /[?&]retry=\d+\b/.test(thirdUrl), `successful retry uses a new cache-busted URL (${secondUrl} -> ${thirdUrl})`);
	eq(globalThis.__moduleLoads.length, 3, "exactly one module import per explicit attempt (no automatic infinite retry)");
	eq(globalThis.__runtimeStarts.length, 1, "successful module creates/starts one runtime");
	// Another explicit retry now reuses the cached successful module URL (no extra module import).
	const runtimeBefore = globalThis.__runtimeStarts.length;
	const again = await withTimeout(m.handle.retry(), "second successful retry");
	eq(again.status, "ready", "retry after being ready returns ready");
	eq(globalThis.__moduleLoads.length, 3, "successful cached module URL is reused on later explicit retry");
	eq(globalThis.__runtimeStarts.length, runtimeBefore + 1, "later explicit retry rebuilds the runtime once");
	eq(globalThis.__runtimeDestroys, 1, "previous runtime was destroyed before replacement");
	const snapshot = m.handle.destroy();
	ok(snapshot && m.handle.getState().status === "destroyed", "destroy settles state and disposes");
	eq(globalThis.__runtimeDestroys, 2, "destroy disposes the live runtime");
	container.remove();
}

// 2. autoStart:false: no boot/loading until start() is called; start emits loading once.
{
	const dir = makePackage("deferred-start");
	writeFileSync(join(dir, "ready.flag"), "ok\n", "utf8");
	globalThis.__moduleLoads = [];
	globalThis.__runtimeStarts = [];
	globalThis.__runtimeDestroys = 0;
	const container = document.createElement("div");
	document.body.appendChild(container);
	const m = mount(container, baseFor(dir), { autoStart: false });
	await settle();
	eq(m.handle.getState().status, "idle", "autoStart:false stays idle until start()");
	eq(m.types().option, ["mount"], "autoStart:false emits only mount before start()");
	const startPromise = m.handle.start();
	const state = await withTimeout(startPromise, "explicit start");
	eq(state.status, "ready", "explicit start reaches ready");
	ok(m.types().option.includes("loading"), "start emits loading");
	const start2 = await withTimeout(m.handle.start(), "idempotent start");
	eq(start2.status, "ready", "start is idempotent");
	eq(globalThis.__moduleLoads.length, 1, "start called twice loads the module once");
	m.handle.destroy();
	container.remove();
}

// 3. destroy during the deferred initial boot prevents a late load/event after destroy.
{
	const dir = makePackage("destroy-early");
	writeFileSync(join(dir, "ready.flag"), "ok\n", "utf8");
	globalThis.__moduleLoads = [];
	globalThis.__runtimeStarts = [];
	const container = document.createElement("div");
	document.body.appendChild(container);
	const m = mount(container, baseFor(dir));
	m.handle.destroy();
	await settle();
	eq(globalThis.__moduleLoads.length, 0, "destroy before deferred boot prevents the module request");
	eq(m.handle.getState().status, "destroyed", "destroyed state wins over deferred boot");
	ok(!m.types().option.includes("loading"), "no loading event after early destroy");
	container.remove();
}

// 4. Retry while a load is already in flight joins that attempt instead of stacking attempts.
{
	const dir = makePackage("join-inflight");
	writeFileSync(join(dir, "ready.flag"), "ok\n", "utf8");
	globalThis.__moduleLoads = [];
	globalThis.__runtimeStarts = [];
	const container = document.createElement("div");
	document.body.appendChild(container);
	const m = mount(container, baseFor(dir));
	const first = m.handle.start();
	const second = m.handle.retry();
	const firstState = await withTimeout(first, "in-flight start");
	const secondState = await withTimeout(second, "joined retry");
	eq(firstState.status, "ready", "in-flight attempt reaches ready");
	eq(secondState.status, "ready", "retry during loading joins the same attempt");
	eq(globalThis.__moduleLoads.length, 1, "no duplicate module import from retry while loading");
	eq(globalThis.__runtimeStarts.length, 1, "no duplicate runtime from retry while loading");
	m.handle.destroy();
	container.remove();
}

// 5. Capability fields expose transfer/body/decoded/request counters separately.
{
	const dir = makePackage("capabilities");
	writeFileSync(join(dir, "ready.flag"), "ok\n", "utf8");
	globalThis.__moduleLoads = [];
	globalThis.__runtimeStarts = [];
	const container = document.createElement("div");
	document.body.appendChild(container);
	const m = mount(container, baseFor(dir));
	await withTimeout(m.handle.ready, "ready capabilities");
	const caps = m.handle.getState().capabilities;
	eq(caps.bytesFetchedTiles, 1234, "capabilities expose actual tile transfer bytes");
	eq(caps.bytesFetchedTileBodies, 4321, "capabilities expose response body bytes separately");
	eq(caps.bytesDecodedTiles, 4321, "capabilities expose decoded bundle bytes separately");
	eq(caps.tileRequestsStarted, 2, "capabilities expose tile request attempts");
	eq(caps.tileRequestsCompleted, 1, "capabilities expose completed tile requests");
	eq(caps.tileRequestsFailed, 0, "capabilities expose failed tile requests");
	eq(caps.tileRetries, 1, "capabilities expose retry attempts");
	m.handle.destroy();
	container.remove();
}

// 6. Explicit retry after a failed module can succeed once; no automatic extra attempts.
{
	const dir = makePackage("one-success");
	writeFileSync(join(dir, "ready.flag"), "ok\n", "utf8");
	globalThis.__moduleLoads = [];
	globalThis.__runtimeStarts = [];
	const container = document.createElement("div");
	document.body.appendChild(container);
	const m = mount(container, baseFor(dir));
	await withTimeout(m.handle.ready, "ready");
	const loads = globalThis.__moduleLoads.length;
	await settle();
	eq(globalThis.__moduleLoads.length, loads, "no automatic retry/module reload while healthy");
	eq(unhandled.length, 0, "no unhandled promise rejections during lifecycle tests");
	m.handle.destroy();
	container.remove();
}

dom.window.close();
for (const dir of roots) rmSync(dir, { recursive: true, force: true });
console.log(`test-atlas-world-v4-lifecycle: ${assertions} assertions passed`);
