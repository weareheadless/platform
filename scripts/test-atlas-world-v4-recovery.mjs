#!/usr/bin/env node
/**
 * Focused W3 native world-v4 recovery / page-hook checks — jsdom only, no Chromium/browser,
 * no dev server, no network. Complements test-atlas-world-v4-lifecycle.mjs (module failure /
 * in-place retry) and test-atlas-world-v4-opening.mjs (flight + controller).
 *
 * Covers: opening/pins option forwarding, opening event forwarding, skipOpening/replayOpening
 * hooks, restore camera preserving return (restore/restoreCamera) without replaying opening,
 * destroy during opening teardown, visible reduced-motion template/CSS hooks, and source-contract
 * checks for hidden zero-render, revision-guarded stale worker responses and context-loss
 * opening interrupt in the generated same-site runtime.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const ROOT = resolve(HERE, "..");
const require = createRequire(import.meta.url);
function loadJsdom() {
	for (const c of [process.env.JSDOM_PATH, "jsdom", "/home/admin/.hermes/hermes-agent/node_modules/jsdom", "/home/admin/shot/node_modules/jsdom"].filter(Boolean)) {
		try { return require(c).JSDOM; } catch {}
	}
	throw new Error("jsdom not found; set JSDOM_PATH to a jsdom package directory");
}
const JSDOM = loadJsdom();
const dom = new JSDOM("<!doctype html><html lang=\"en\"><body></body></html>", { url: "http://localhost/explore?town=tulum", pretendToBeVisual: true });
for (const key of ["window", "document", "HTMLElement", "Element", "Node", "Event", "CustomEvent", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "matchMedia"]) globalThis[key] = dom.window[key];

let assertions = 0;
const ok = (v, m) => { assert.ok(v, m); assertions++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); assertions++; };
const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, label, ms = 2500) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout ${label}`)), ms))]);
const unhandled = [];
process.on("unhandledRejection", (e) => unhandled.push(e));

const fakeRuntimeSource = `
export function createWorldRuntime(env) {
	globalThis.__w3Env = env;
	globalThis.__w3Calls = [];
	globalThis.__w3Starts = 0;
	globalThis.__w3Destroys = 0;
	const calls = globalThis.__w3Calls;
	let opening = {
		active: true, phase: "approach", elapsedS: 0, durationS: 15.6, progress: 0,
		waitingForScenery: false, held: false, heldReason: null, interruptedBy: null,
		pinProgress: 0, pinsVisible: false, restView: env.initialCamera && env.initialCamera.restView ? env.initialCamera.restView : "city",
		redirects: 0, paused: false, reducedMotion: !!env.reducedMotion,
	};
	let pose = env.initialCamera && env.initialCamera.pose ? { ...env.initialCamera.pose } : { x: -994.747, y: 430, z: -623.085, headingDeg: 104, pitchDeg: -25 };
	const api = {
		getState() {
			return {
				ready: true, loadedSectors: 1, totalSectors: 56, failedSectors: [], failedPriority: false,
				activeView: "city", restView: "city", pose: { ...pose }, language: "en",
				metrics: { bytesFetchedTiles: 1, bytesFetchedTileBodies: 1, bytesDecodedTiles: 1, requestsStarted: 1, requestsCompleted: 1, requestsFailed: 0, retries: 0, readyAt: 1 },
				opening: { ...opening },
			};
		},
		setNativeSelection(sel) { calls.push(["setNativeSelection", sel]); },
		focusNativeSelection(sel, opts) { calls.push(["focusNativeSelection", sel, opts || {}]); },
		nativeSelection() { return null; },
		setView(id, opts) { calls.push(["setView", id, opts || {}]); },
		setLanguage(lang) { calls.push(["setLanguage", lang]); },
		setEffects(effects) { calls.push(["setEffects", effects]); },
		setClockPreset(preset) { calls.push(["setClockPreset", preset]); },
		setClockTime(t, d, o) { calls.push(["setClockTime", t, d, o]); },
		restoreCamera(cam) { calls.push(["restoreCamera", cam]); if (cam && cam.pose) pose = { ...cam.pose }; opening = { ...opening, active: false, phase: "end", interruptedBy: "restore" }; return cam; },
		getCamera() { return { pose: { ...pose }, restView: "city", activeView: "city", free: false }; },
		resizeView() { calls.push(["resizeView"]); },
		skipOpening() { calls.push(["skipOpening"]); opening = { ...opening, active: false, phase: "end", progress: 1, interruptedBy: "skip" }; },
		replayOpening(opts) { calls.push(["replayOpening", opts || {}]); opening = { ...opening, active: true, phase: "approach", progress: 0, elapsedS: 0, interruptedBy: null, redirects: 0 }; },
		getOpening() { return { ...opening }; },
		__setOpening(patch) { opening = { ...opening, ...patch }; },
		__emit(type, info) { env.onEvent({ type, at: Date.now(), ...(info || {}) }); },
		debug: {},
	};
	globalThis.__w3Emit = api.__emit;
	globalThis.__w3SetOpening = api.__setOpening;
	return {
		start() { globalThis.__w3Starts++; env.onEvent({ type: "opening-start", durationS: 15.6, restView: opening.restView, profile: "desktop", at: Date.now() }); return Promise.resolve(); },
		destroy() { globalThis.__w3Destroys++; },
		get api() { return api; },
		getState() { return api.getState(); },
	};
}
`;
const tmp = mkdtempSync(join(tmpdir(), "atlas-v4-w3-recovery-"));
writeFileSync(join(tmp, "runtime.mjs"), fakeRuntimeSource, "utf8");
const base = `${pathToFileURL(tmp).href}/`;

const { mountWorldV4 } = await import("../front/src/designs/atlas/client/world-v4/index.ts");

function mount(container, extra = {}) {
	const events = [];
	const handle = mountWorldV4(container, {
		assetBase: base, locale: "en", view: "city", clock: "day", autoStart: true,
		onEvent: (e) => events.push(e), ...extra,
	});
	const handled = [];
	for (const type of ["opening-start", "opening-phase", "opening-redirect", "opening-interrupted", "opening-held", "opening-end"]) handle.on(type, (e) => handled.push(e));
	return { handle, events, handled };
}
const validCamera = { pose: { x: 12.5, y: 64, z: -99.25, headingDeg: 41.5, pitchDeg: -31 }, restView: "listing", activeView: "listing", free: true };

// 1. Hooks forwarded, real pins normalized (invalid/no-coordinate dropped), events + state exposed.
{
	const container = document.createElement("div"); document.body.appendChild(container);
	const pins = [
		{ id: "a", slug: "a", name: "Real A", lng: -87.46, lat: 20.21 },
		{ id: "b", slug: "b", name: "Real B", anchor: [10.5, -20.25] },
		{ id: "bad1", name: "No coordinates" },
		{ id: "bad2", name: "Empty coords", lng: null, lat: null },
	];
	const m = mount(container, { opening: "auto", pins });
	const state = await withTimeout(m.handle.ready, "ready hooks");
	eq(state.status, "ready", "fake runtime ready");
	eq(globalThis.__w3Env.opening, "auto", "opening option forwarded to runtime env");
	eq(globalThis.__w3Env.pins.length, 2, "only real-coordinate pins forwarded (no fabricated pins)");
	eq(globalThis.__w3Env.pins.map((p) => p.slug), ["a", "b"], "pin order/identity preserved");
	eq(globalThis.__w3Env.initialCamera, null, "normal visit starts with no restored camera (opening allowed)");
	eq(state.opening.active, true, "getState exposes opening state");
	eq(state.opening.restView, "city", "opening rest view exposed");
	eq(m.handle.getOpening().phase, "approach", "getOpening returns live opening snapshot");
	ok(m.handled.some((e) => e.type === "opening-start"), "handle.on observes opening-start event");
	ok(container.querySelector("#openingPins"), "pin layer exists in template");
	// Forward every opening event type from the fake runtime through the handle/event listeners.
	for (const [type, info] of [
		["opening-phase", { phase: "close-pass", elapsedS: 8.5 }],
		["opening-redirect", { toView: "neighbourhood", durationS: 5.6 }],
		["opening-interrupted", { reason: "pointer", phase: "approach" }],
		["opening-held", { reason: "failed-priority", phase: "approach" }],
		["opening-end", { durationS: 15.6, restView: "city" }],
	]) {
		globalThis.__w3Emit(type, info);
		ok(m.handled.some((e) => e.type === type), `opening event forwarded via handle.on: ${type}`);
		ok(m.events.some((e) => e.type === type), `opening event forwarded via onEvent: ${type}`);
	}
	m.handle.skipOpening();
	eq(globalThis.__w3Calls.at(-1)[0], "skipOpening", "skipOpening calls runtime skipOpening");
	eq(m.handle.getOpening().active, false, "skipOpening settles opening state");
	m.handle.replayOpening({ immediate: false });
	eq(globalThis.__w3Calls.at(-1)[0], "replayOpening", "replayOpening calls runtime replayOpening");
	eq(m.handle.getOpening().active, true, "replayOpening restarts opening in state");
	// update({camera}) during live world preserves camera return and stops opening.
	m.handle.update({ camera: validCamera });
	ok(globalThis.__w3Calls.some((c) => c[0] === "restoreCamera" && c[1].pose.x === 12.5), "update({camera}) calls runtime restoreCamera with exact pose");
	eq(m.handle.getCamera().pose.x, 12.5, "camera return preserved exactly");
	m.handle.restoreCamera(validCamera);
	eq(globalThis.__w3Calls.at(-1)[0], "restoreCamera", "restoreCamera passes through to runtime");
	m.handle.destroy();
	eq(globalThis.__w3Destroys, 1, "destroy tears down runtime once");
	eq(m.handle.getState().status, "destroyed", "destroy sets destroyed");
	container.remove();
}

// 2. opening:"off" and restore camera are forwarded unchanged; restore skips normal opening env.
{
	const container = document.createElement("div"); document.body.appendChild(container);
	const m = mount(container, { opening: "off", restore: validCamera });
	await withTimeout(m.handle.ready, "ready off/restore");
	eq(globalThis.__w3Env.opening, "off", "opening:off forwarded");
	eq(globalThis.__w3Env.initialCamera.pose, validCamera.pose, "restore camera forwarded to runtime as seed camera");
	eq(globalThis.__w3Env.initialCamera.restView, "listing", "restore rest view forwarded");
	eq(m.handle.getCamera().pose.y, 64, "seeded restored camera pose read back");
	m.handle.destroy(); container.remove();
}

// 3. Offline opening-event forwarding contract (via real index emit path using fake runtime events):
//    verify client source handles all opening event types and template/CSS hooks exist.
{
	const indexSrc = readFileSync(resolve(ROOT, "front/src/designs/atlas/client/world-v4/index.ts"), "utf8");
	for (const type of ["opening-start", "opening-phase", "opening-redirect", "opening-interrupted", "opening-held", "opening-end"]) {
		ok(indexSrc.includes(`"${type}"`), `index forwards ${type}`);
	}
	ok(/id="openingPins"/.test(indexSrc), "index template contains opening pin layer");
	const css = readFileSync(resolve(ROOT, "front/src/designs/atlas/client/world-v4/world-v4.css"), "utf8");
	ok(css.includes(".aw4-root #openingPins") && css.includes(".aw4-root .aw4-pin") && css.includes(".aw4-root .aw4-pin-dot"), "world-v4.css defines opening pin layer/pin styles");
	ok(/@media \(prefers-reduced-motion: reduce\)[\s\S]*#openingPins/.test(css), "reduced-motion CSS disables opening pin transition");
}

// 4. Generated same-site runtime source-contract checks for W3 recovery hooks.
{
	const manifestText = readFileSync(resolve(ROOT, "front/src/designs/atlas/client/world-v4/manifest.generated.ts"), "utf8");
	const hash = /"hash":\s*"([0-9a-f]{12})"/.exec(manifestText)?.[1];
	ok(!!hash, "generated package hash present");
	const runtimePath = resolve(ROOT, `front/public/_front/atlas-world-v4/${hash}/runtime.mjs`);
	ok(existsSync(runtimePath), "generated runtime package exists");
	const runtimeSrc = readFileSync(runtimePath, "utf8");
	const locSrc = readFileSync(resolve(ROOT, `front/public/_front/atlas-world-v4/${hash}/locations.mjs`), "utf8");
	ok(runtimeSrc.includes("if (!v || state.contextLost || state.hidden) return;"), "renderFrame guarded against hidden-tab frames");
	ok(runtimeSrc.includes("if (!state.hidden) renderFrame(now());"), "first paint guarded against hidden tab");
	ok(runtimeSrc.includes("if (state.loop.running) cancelAnimationFrame(state.loop.rafId);"), "hidden cancels active render loop");
	ok(runtimeSrc.includes("(p.revision || 0) !== (state.revision || 0)"), "worker responses revision-guarded (stale responses dropped)");
	ok(runtimeSrc.includes("state.pending.set(requestId, { resolve, reject, revision: state.revision || 0 })"), "worker requests tagged with revision");
	ok(runtimeSrc.includes("state.revision = (state.revision || 0) + 1;"), "context restore advances revision");
	ok(runtimeSrc.includes("reason: \"context-lost\""), "context loss interrupts opening");
	ok(runtimeSrc.includes("startOpeningFlight({ hasSeedCamera: !!seedCam })"), "opening starts only without seed camera");
	ok(runtimeSrc.includes("state.openingCtl.setReducedMotion(REDUCED_MOTION)"), "reduced-motion change updates opening controller");
	ok(runtimeSrc.includes("updateOpening(t);"), "animation tick updates opening shot");
	ok(runtimeSrc.includes("opening: openingStateNow(now())"), "runtime state exposes opening snapshot");
	ok(locSrc.includes("export function createOpeningController") && locSrc.includes("export function makeOpeningShot") && locSrc.includes("export function makeRedirectPath"), "generated locations.mjs ships opening controller/shot/redirect");
	ok(locSrc.includes("export function projectWorldToScreen"), "generated locations.mjs ships real-coordinate pin projection");
}

// 4b. Destroy during an active opening tears down once and returns current camera snapshot.
{
	const container = document.createElement("div"); document.body.appendChild(container);
	const m = mount(container, {});
	await withTimeout(m.handle.ready, "ready destroy-opening");
	globalThis.__w3SetOpening({ active: true, phase: "approach", elapsedS: 2.2, progress: 0.14 });
	ok(m.handle.getOpening().active === true && m.handle.getOpening().elapsedS === 2.2, "opening active before destroy");
	const snap = m.handle.destroy();
	eq(globalThis.__w3Destroys, 1, "destroy during opening disposes runtime once");
	ok(snap && snap.camera && Number.isFinite(snap.camera.pose.x), "destroy returns camera restore snapshot");
	eq(document.querySelectorAll(".aw4-root").length, 0, "destroy removes world root/opening pins layer");
	container.remove();
}

// 5. Package tests unchanged: existing lifecycle/metrics counts are separate scripts; no unhandled here.
{
	await settle(20);
	eq(unhandled.length, 0, "no unhandled rejections during hook/recovery tests");
}
dom.window.close();
for (const dir of [tmp]) rmSync(dir, { recursive: true, force: true });
console.log(`test-atlas-world-v4-recovery: ${assertions} assertions passed (jsdom + generated source contract; no Chromium)`);
