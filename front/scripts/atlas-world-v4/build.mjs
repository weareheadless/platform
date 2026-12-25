#!/usr/bin/env node
/**
 * Dedicated local build for the native Atlas V4 world component package.
 *
 * Reads one durable git-eligible versioned source tree read-only:
 *   front/vendor/atlas-world-v4/PIN.json                  (version, provenance, byte hashes)
 *   front/vendor/atlas-world-v4/<version>/runtime/        (runtime source modules)
 *   front/vendor/atlas-world-v4/<version>/assets/         (data, textures, tiles, fallback, sky)
 *   front/vendor/three-0.180.0/build/                     (existing repo-local Three.js pin)
 * Emits:
 *   front/public/_front/atlas-world-v4/<hash>/...  (same-site content-addressed package)
 *   front/src/designs/atlas/client/world-v4/manifest.generated.ts
 *   front/src/designs/atlas/client/world-v4/build-report.generated.json
 *
 * No deploy, upload, commit, network or shared-platform edit. Deterministic: no
 * timestamps in the package; the package id is a SHA-256 digest prefix over the
 * sorted relative path + file SHA-256 pairs (BLAKE3 is not available locally).
 * Every source file is verified against PIN.json before packaging.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, copyFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { transformCityRuntimeLiveTraffic } from "./live-traffic.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FRONT = resolve(HERE, "../..");
const VENDOR_DIR = join(FRONT, "vendor");
const WORLD_V4_VENDOR = join(VENDOR_DIR, "atlas-world-v4");
const SOURCE_PIN_PATH = join(WORLD_V4_VENDOR, "PIN.json");
const CLIENT_DIR = join(FRONT, "src/designs/atlas/client/world-v4");
const PUBLIC_ROOT = join(FRONT, "public/_front/atlas-world-v4");
const CHECK_ONLY = process.argv.includes("--check");
const ENSURE = process.argv.includes("--ensure");
const EVIDENCE_JSON = join(CLIENT_DIR, "build-report.generated.json");

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

function fail(message) {
	throw new Error(`[atlas-world-v4] ${message}`);
}

function isSafeRel(rel) {
	return typeof rel === "string" && rel.length > 0 && !rel.startsWith("/") && !rel.includes("\\") && rel.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

function loadSourcePin() {
	if (!existsSync(SOURCE_PIN_PATH)) fail("versioned source pin missing: front/vendor/atlas-world-v4/PIN.json");
	let pin;
	try {
		pin = JSON.parse(readFileSync(SOURCE_PIN_PATH, "utf8"));
	} catch (error) {
		fail(`versioned source pin is not valid JSON: front/vendor/atlas-world-v4/PIN.json (${error instanceof Error ? error.message : String(error)})`);
	}
	if (!pin || pin.schema !== "atlas-world-v4-source/1") fail("versioned source pin has unsupported schema (expected atlas-world-v4-source/1)");
	if (!/^[0-9a-f]{24}$/.test(String(pin.version))) fail("versioned source pin version must be 24 lowercase hex characters");
	if (!pin.files || typeof pin.files !== "object" || Array.isArray(pin.files) || Object.keys(pin.files).length === 0) fail("versioned source pin lists no files");
	for (const rel of Object.keys(pin.files)) {
		if (!isSafeRel(rel)) fail(`versioned source pin has unsafe path: ${rel}`);
		const entry = pin.files[rel];
		if (!entry || !Number.isInteger(entry.bytes) || entry.bytes < 0 || !/^[0-9a-f]{64}$/.test(String(entry.sha256))) fail(`versioned source pin entry is invalid: ${rel}`);
	}
	if (!pin.three || pin.three.vendorDir !== "front/vendor/three-0.180.0" || pin.three.pin !== "front/vendor/three-0.180.0/PIN.json" || !Array.isArray(pin.three.files) || pin.three.files.length === 0) fail("versioned source pin has an invalid Three.js reference");
	for (const rel of pin.three.files) if (!isSafeRel(rel)) fail(`versioned source pin has unsafe Three.js path: ${rel}`);
	return pin;
}

const SOURCE_PIN = loadSourcePin();
const SOURCE_VERSION = SOURCE_PIN.version;
const SOURCE_VERSION_DIR = join(WORLD_V4_VENDOR, SOURCE_VERSION);
const RUNTIME_SRC = join(SOURCE_VERSION_DIR, "runtime");
const DIST_SRC = join(SOURCE_VERSION_DIR, "assets");
const THREE_VENDOR_DIR = join(VENDOR_DIR, "three-0.180.0");
const THREE_PIN_PATH = join(THREE_VENDOR_DIR, "PIN.json");
const SOURCE_ROOT_REPO = `front/vendor/atlas-world-v4/${SOURCE_VERSION}`;
const THREE_ROOT_REPO = "front/vendor/three-0.180.0";

function replaceOnce(text, needle, replacement, label) {
	const first = text.indexOf(needle);
	if (first < 0) fail(`runtime patch point missing: ${label}`);
	if (text.indexOf(needle, first + 1) >= 0) fail(`runtime patch point not unique: ${label}`);
	return text.slice(0, first) + replacement + text.slice(first + needle.length);
}

function replaceOnceAll(text, needle, replacement, label, expected) {
	const parts = text.split(needle);
	const count = parts.length - 1;
	if (count !== expected) fail(`runtime patch point count ${count} != ${expected}: ${label}`);
	return parts.join(replacement);
}

function replaceRegion(text, startNeedle, endNeedle, replacement, label) {
	const start = text.indexOf(startNeedle);
	if (start < 0) fail(`runtime region start missing: ${label}`);
	if (text.indexOf(startNeedle, start + 1) >= 0) fail(`runtime region start not unique: ${label}`);
	const end = text.indexOf(endNeedle, start + startNeedle.length);
	if (end < 0) fail(`runtime region end missing: ${label}`);
	return text.slice(0, start) + replacement + text.slice(end);
}

/* ------------------------------------------------------------------ source transforms */
function transformLocations(src) {
	let out = replaceOnce(
		src,
		`export function restPoseFor(profile) {\n\tconst v = new URLSearchParams(location.search).get("view");`,
		`export function restPoseFor(profile, search = (typeof location !== "undefined" ? location.search : "")) {\n\tconst v = new URLSearchParams(search).get("view");`,
		"locations.restPoseFor search parameter",
	);
	// ATLAS-OPENING-R3: pre-roll hold at the first frame of the existing opening path.
	// The path/timing curve is untouched; only the start time becomes a hold that releases
	// when the runtime reports path sectors ready/budget-clear (or the measured hold cap)
	// and snap for reduced motion / low power / save-data.
	out = replaceOnce(
		out,
		"export const OPENING_GATE_S = 6.0;",
		"export const OPENING_GATE_S = 6.0;\nexport const OPENING_HOLD_CAP_S = 15; // ATLAS-OPENING-R3: visitor hold cap measured from the first rendered frame; at the cap the descent starts with whatever is ready and missing sectors arrive during motion under the per-frame budget\nexport const OPENING_HOLD_CAP_MS = Math.round(OPENING_HOLD_CAP_S * 1000);",
		"locations.opening hold cap",
	);
	out = replaceOnce(
		out,
		"\t\tcompletionReason: null, events: [], holdIndex: null, holdSlug: null, holdProgress: 0, stopCount: 0,\n\t};",
		"\t\tcompletionReason: null, events: [], holdIndex: null, holdSlug: null, holdProgress: 0, stopCount: 0,\n\t\tpreRoll: false, preRollReason: null, holdStartedAt: null, holdFirstFrameAt: null, holdCapMs: OPENING_HOLD_CAP_MS, immediate: !!opts.immediate, timelineWarpMs: 0, timelineWarpLastAt: null, timelineScale: 1,\n\t};",
		"locations.opening preRoll state",
	);
	out = replaceOnce(
		out,
		"\tfunction elapsedAt(now) {\n\t\tconst base = state.waiting ? state.waitingAt : (state.pausedAt != null ? state.pausedAt : now);\n\t\treturn Math.max(0, (base - state.startedAt) / 1000);\n\t}",
		"\tfunction elapsedAt(now) {\n\t\tif (state.preRoll) return 0;\n\t\tconst base = state.waiting ? state.waitingAt : (state.pausedAt != null ? state.pausedAt : now);\n\t\treturn Math.max(0, (base - state.startedAt - (state.timelineWarpMs || 0)) / 1000);\n\t}",
		"locations.opening elapsedAt preRoll",
	);
	out = replaceOnce(
		out,
		"\t\t\tactive: state.active,\n\t\t\tphase: state.phase,\n\t\t\telapsedS: state.phase === \"end\" ? state.durationS : Math.round(elapsed * 1000) / 1000,",
		"\t\t\tactive: state.active,\n\t\t\tphase: state.phase,\n\t\t\tpreRoll: state.preRoll,\n\t\t\tpreRollReason: state.preRollReason,\n\t\t\tpreRollElapsedS: state.preRoll && state.holdStartedAt != null ? Math.round(Math.max(0, (state.pausedAt != null ? state.pausedAt : now) - state.holdStartedAt) / 10) / 100 : 0,\n\t\t\tholdCapS: Math.round(state.holdCapMs) / 1000,\n\t\t\ttimelineScale: state.timelineScale != null ? state.timelineScale : 1, timelineWarpS: Math.round((state.timelineWarpMs || 0) / 10) / 100,\n\t\t\telapsedS: state.phase === \"end\" ? state.durationS : Math.round(elapsed * 1000) / 1000,",
		"locations.opening snapshot preRoll",
	);
	out = replaceOnce(
		out,
		"\t\tstate.reducedMotion = opts.reducedMotion != null ? !!opts.reducedMotion : state.reducedMotion;\n\t\tstate.events = [];\n\t\tif (state.reducedMotion) {\n\t\t\tstate.active = false;\n\t\t\tstate.phase = \"end\";\n\t\t\tstate.pinProgress = 0;\n\t\t\tstate.completionReason = \"reduced-motion\";\n\t\t\tstate.progress = 1;\n\t\t\treturn { pose: { ...state.restPose }, done: true, reducedMotion: true, events: [] };\n\t\t}\n\t\tstate.active = true;\n\t\tpushEvent(\"opening-start\", { durationS: state.durationS, restView: state.restView, profile, stopCount: state.stopCount });",
		"\t\tstate.reducedMotion = opts.reducedMotion != null ? !!opts.reducedMotion : state.reducedMotion;\n\t\tstate.events = [];\n\t\tif (state.immediate) {\n\t\t\tstate.active = false;\n\t\t\tstate.preRoll = false;\n\t\t\tstate.phase = \"end\";\n\t\t\tstate.pinProgress = 0;\n\t\t\tstate.completionReason = \"immediate\";\n\t\t\tstate.progress = 1;\n\t\t\treturn { pose: { ...state.restPose }, done: true, immediate: true, events: [] };\n\t\t}\n\t\tstate.preRoll = true;\n\t\tstate.preRollReason = null;\n\t\tstate.timelineWarpMs = 0;\n\t\tstate.timelineWarpLastAt = null;\n\t\tstate.timelineScale = 1;\n\t\tstate.holdStartedAt = null;\n\t\tstate.holdFirstFrameAt = null;\n\t\tstate.holdCapMs = opts.holdCapMs != null && Number.isFinite(Number(opts.holdCapMs)) && Number(opts.holdCapMs) > 0 ? Number(opts.holdCapMs) : (shot && shot.holdCapMs != null && Number.isFinite(Number(shot.holdCapMs)) ? Number(shot.holdCapMs) : OPENING_HOLD_CAP_MS);\n\t\tstate.active = true;\n\t\tpushEvent(\"opening-start\", { durationS: state.durationS, restView: state.restView, profile, stopCount: state.stopCount, preRoll: true, reducedMotion: state.reducedMotion });",
		"locations.opening start preRoll",
	);
	out = replaceOnce(
		out,
		"\t\tif (state.pausedAt != null) {\n\t\t\tconst delta = Math.max(0, now - state.pausedAt);\n\t\t\tstate.startedAt += delta;\n\t\t\tstate.pausedAt = null;\n\t\t\tif (state.waiting && state.waitingAt != null) state.waitingAt = now;\n\t\t}\n\t}\n\tfunction finish(now, reason) {\n\t\tstate.active = false;",
		"\t\tif (state.pausedAt != null) {\n\t\t\tconst delta = Math.max(0, now - state.pausedAt);\n\t\t\tstate.startedAt += delta;\n\t\t\tif (state.preRoll && state.holdStartedAt != null) state.holdStartedAt += delta;\n\t\t\tstate.pausedAt = null;\n\t\t\tstate.timelineWarpLastAt = now;\n\t\t\tif (state.waiting && state.waitingAt != null) state.waitingAt = now;\n\t\t}\n\t}\n\tfunction markFirstFrame(at) {\n\t\tif (!state.active || !state.preRoll) return { marked: false, active: false };\n\t\tif (state.holdStartedAt != null) return { marked: false, active: true, holdStartedAt: state.holdStartedAt };\n\t\tstate.holdStartedAt = Number.isFinite(Number(at)) ? Number(at) : 0;\n\t\tstate.holdFirstFrameAt = state.holdStartedAt;\n\t\treturn { marked: true, active: true, holdStartedAt: state.holdStartedAt };\n\t}\n\tfunction finish(now, reason) {\n\t\tstate.active = false;\n\t\tstate.preRoll = false;\n\t\tstate.holdStartedAt = null;\n\t\tstate.holdFirstFrameAt = null;\n\t\tstate.timelineWarpMs = 0;\n\t\tstate.timelineWarpLastAt = null;\n\t\tstate.timelineScale = 1;",
		"locations.opening setHidden/finish preRoll",
	);
	out = replaceOnce(
		out,
		"\t\tif (state.reducedMotion) {\n\t\t\tconst pose = finish(now, \"reduced-motion\");\n\t\t\tflush();\n\t\t\treturn { active: false, pose, done: true, events, opening: snapshot({ now, hidden }) };\n\t\t}\n\t\tif (hidden) {\n\t\t\tif (state.pausedAt == null) state.pausedAt = now;\n\t\t\tconst pose = poseAtElapsed(elapsedAt(now));\n\t\t\tflush();\n\t\t\treturn { active: true, pose, waiting: state.waiting, events, opening: snapshot({ now, hidden }) };\n\t\t}\n\t\tif (state.pausedAt != null) {\n\t\t\tconst delta = Math.max(0, now - state.pausedAt);\n\t\t\tstate.startedAt += delta;\n\t\t\tstate.pausedAt = null;\n\t\t\tif (state.waiting && state.waitingAt != null) state.waitingAt = now;\n\t\t}\n\t\tif (state.waiting) {",
		"\t\tif (hidden) {\n\t\t\tif (state.pausedAt == null) state.pausedAt = now;\n\t\t\tstate.timelineWarpLastAt = null;\n\t\t\tconst pose = state.preRoll ? { ...poseAtElapsed(0) } : poseAtElapsed(elapsedAt(now));\n\t\t\tflush();\n\t\t\treturn { active: true, pose, waiting: state.waiting, preRoll: state.preRoll, events, opening: snapshot({ now, hidden }) };\n\t\t}\n\t\tif (state.pausedAt != null) {\n\t\t\tconst delta = Math.max(0, now - state.pausedAt);\n\t\t\tstate.startedAt += delta;\n\t\t\tif (state.preRoll && state.holdStartedAt != null) state.holdStartedAt += delta;\n\t\t\tstate.pausedAt = null;\n\t\t\tstate.timelineWarpLastAt = now;\n\t\t\tif (state.waiting && state.waitingAt != null) state.waitingAt = now;\n\t\t}\n\t\tif (state.preRoll) {\n\t\t\tconst holdElapsed = Math.max(0, now - (state.holdStartedAt != null ? state.holdStartedAt : now));\n\t\t\tconst stillDegraded = state.reducedMotion && input.stillDegraded === true;\n\t\t\tconst timedOut = input.holdTimeout === true || (state.holdCapMs > 0 && input.holdTimeout !== false && holdElapsed >= state.holdCapMs);\n\t\t\tif (input.pathReady === true || timedOut || stillDegraded) {\n\t\t\t\tstate.preRoll = false;\n\t\t\t\tstate.preRollReason = input.pathReady === true ? \"ready\" : (stillDegraded && !timedOut ? \"reduced-motion-degraded\" : \"timeout\");\n\t\t\t\tstate.holdStartedAt = null;\n\t\t\t\tstate.startedAt = now;\n\t\t\t\tstate.timelineWarpMs = 0;\n\t\t\t\tstate.timelineWarpLastAt = now;\n\t\t\t\tstate.timelineScale = 1;\n\t\t\t\tstate.pausedAt = null;\n\t\t\t\tif (state.preRollReason === \"timeout\") pushEvent(\"opening-hold-timeout\", { holdS: Math.round(holdElapsed) / 1000, capS: Math.round(state.holdCapMs / 10) / 100 });\n\t\t\t\tif (state.reducedMotion) {\n\t\t\t\t\tconst pose = finish(now, \"reduced-motion\");\n\t\t\t\t\tflush();\n\t\t\t\t\treturn { active: false, pose, done: true, events, opening: snapshot({ now, hidden }) };\n\t\t\t\t}\n\t\t\t} else {\n\t\t\t\tconst pose = { ...poseAtElapsed(0) };\n\t\t\t\tstate.progress = 0;\n\t\t\t\tstate.pinProgress = openingPinRise(pose.y, profile);\n\t\t\t\tflush();\n\t\t\t\treturn { active: true, pose, waiting: false, preRoll: true, events, opening: snapshot({ now, hidden }) };\n\t\t\t}\n\t\t} else if (state.reducedMotion) {\n\t\t\tconst pose = finish(now, \"reduced-motion\");\n\t\t\tflush();\n\t\t\treturn { active: false, pose, done: true, events, opening: snapshot({ now, hidden }) };\n\t\t}\n\t\tif (state.waiting) {",
		"locations.opening frame preRoll",
	);
	out = replaceOnce(
		out,
		"\t\tstate.active = false;\n\t\tstate.waiting = false;\n\t\tstate.waitingAt = null;\n\t\tstate.interruptedBy = input.reason || \"input\";",
		"\t\tstate.active = false;\n\t\tstate.waiting = false;\n\t\tstate.waitingAt = null;\n\t\tstate.preRoll = false;\n\t\tstate.holdStartedAt = null;\n\t\tstate.holdFirstFrameAt = null;\n\t\tstate.timelineWarpMs = 0;\n\t\tstate.timelineWarpLastAt = null;\n\t\tstate.timelineScale = 1;\n\t\tstate.interruptedBy = input.reason || \"input\";",
		"locations.opening interrupt preRoll",
	);
	out = replaceOnce(
		out,
		"\t\tstate.redirects++;\n\t\tstate.waiting = false;\n\t\tstate.waitingAt = null;",
		"\t\tstate.redirects++;\n\t\tstate.waiting = false;\n\t\tstate.waitingAt = null;\n\t\tif (state.preRoll) { state.preRoll = false; state.preRollReason = \"redirect\"; state.holdStartedAt = null; state.holdFirstFrameAt = null; state.startedAt = now; state.pausedAt = null; state.timelineWarpMs = 0; state.timelineWarpLastAt = null; } else { state.startedAt = now - elapsed * 1000; state.timelineWarpMs = 0; state.timelineWarpLastAt = null; state.timelineScale = 1; }",
		"locations.opening redirect preRoll release",
	);
	out = replaceOnce(
		out,
		"\treturn {\n\t\tstart, frame, redirect, interrupt, snapToRest, setHidden, setReducedMotion,\n\t\tisActive: () => state.active,\n\t\tisWaiting: () => state.waiting,\n\t\tisHeld: () => state.held,\n\t\tgetState: (now = 0, hidden = false) => snapshot({ now, hidden }),\n\t\tgetPose: (now = 0) => poseAtElapsed(Math.min(state.durationS, elapsedAt(now))),\n\t\tgetVelocity: (now = 0) => pathVelocity(Math.min(state.durationS, elapsedAt(now))),\n\t};",
		"\treturn {\n\t\tstart, frame, redirect, interrupt, snapToRest, setHidden, setReducedMotion, markFirstFrame,\n\t\tisActive: () => state.active,\n\t\tisWaiting: () => state.waiting,\n\t\tisPreRoll: () => state.preRoll,\n\t\tisHeld: () => state.held,\n\t\tgetState: (now = 0, hidden = false) => snapshot({ now, hidden }),\n\t\tgetPose: (now = 0) => poseAtElapsed(Math.min(state.durationS, elapsedAt(now))),\n\t\tgetVelocity: (now = 0) => state.preRoll ? [0, 0, 0, 0, 0] : pathVelocity(Math.min(state.durationS, elapsedAt(now))),\n\t\tgetPathPoses: (count = 25) => {\n\t\t\tif (!state.path) return state.restPose ? [{ ...state.restPose }] : [];\n\t\t\tconst n = Math.max(2, Math.min(64, Math.round(Number(count) || 25)));\n\t\t\tconst out = [];\n\t\t\tfor (let i = 0; i < n; i++) out.push({ ...state.path.at((state.path.durationS * i) / (n - 1)) });\n\t\t\treturn out;\n\t\t},\n\t};",
		"locations.opening controller methods",
	);
	out = replaceOnce(
		out,
		"\t\tlet elapsed = elapsedAt(now);\n\t\t// Scenery gate: never advance into close missing ground; hold a coherent broader view.",
		"\t\tif (state.timelineWarpLastAt == null) state.timelineWarpLastAt = now;\n\t\tif (input.timeScale != null) {\n\t\t\tconst __dtWarp = Math.max(0, Math.min(1000, now - state.timelineWarpLastAt));\n\t\t\tconst __sc = Math.max(0, Math.min(1, Number(input.timeScale)));\n\t\t\tstate.timelineScale = __sc;\n\t\t\tstate.timelineWarpMs = (state.timelineWarpMs || 0) + __dtWarp * (1 - __sc);\n\t\t}\n\t\tstate.timelineWarpLastAt = now;\n\t\tlet elapsed = elapsedAt(now);\n\t\t// Scenery gate: never advance into close missing ground; hold a coherent broader view.",
		"locations.opening timing stretch accumulation",
	);
	return out;
}

const PRELUDE = String.raw`
	const root = env && env.root;
	if (!root) throw new TypeError("world-v4: env.root element is required");
	const assetBase = String((env && env.assetBase) || "./");
	const ASSET_BASE = assetBase.endsWith("/") ? assetBase : assetBase + "/";
	const query = String((env && env.query) || "");
	const emitEvent = env && typeof env.onEvent === "function" ? env.onEvent : null;
	const realWin = globalThis.window || null;
	const realDoc = globalThis.document || null;
	const realNav = globalThis.navigator || null;
	const location = { search: query, href: (env && env.href) || (realWin && realWin.location ? realWin.location.href : ""), origin: (env && env.origin) || (realWin && realWin.location ? realWin.location.origin : "") };
	let destroyed = false;
	let exposedApi = null;
	let nativeSelection = null;
	let pickedPinOrders = new Map();
	const frameHook = env && typeof env.onFrame === "function" ? () => { try { env.onFrame(); } catch (_) {} } : null;
	const nativeCleanups = [];
	const tracked = {
		timers: new Set(), rafs: new Set(), fetches: new Set(), workers: new Set(), observers: new Set(), listeners: [], intervals: new Set(),
	};
	const nativeSetTimeout = (fn, ms, ...args) => {
		const id = globalThis.setTimeout(() => {
			tracked.timers.delete(id);
			if (destroyed) return;
			try { fn(...args); } catch (err) { try { console.error("[atlas-world-v4]", err); } catch (_) {} }
		}, ms);
		tracked.timers.add(id);
		return id;
	};
	const nativeClearTimeout = (id) => { tracked.timers.delete(id); try { globalThis.clearTimeout(id); } catch (_) {} };
	const nativeSetInterval = (fn, ms, ...args) => {
		const id = globalThis.setInterval(() => { if (!destroyed) try { fn(...args); } catch (_) {} }, ms);
		tracked.intervals.add(id);
		return id;
	};
	const nativeClearInterval = (id) => { tracked.intervals.delete(id); try { globalThis.clearInterval(id); } catch (_) {} };
	const nativeRequestAnimationFrame = (fn) => {
		const id = globalThis.requestAnimationFrame((t) => {
			tracked.rafs.delete(id);
			if (!destroyed) fn(t);
		});
		tracked.rafs.add(id);
		return id;
	};
	const nativeCancelAnimationFrame = (id) => { tracked.rafs.delete(id); try { globalThis.cancelAnimationFrame(id); } catch (_) {} };
	const nativeFetch = (input, init = {}) => {
		const Ctl = globalThis.AbortController;
		let controller = new Ctl();
		const outer = init && init.signal;
		let detach = null;
		if (outer) {
			if (outer.aborted) controller.abort();
			else {
				detach = () => controller.abort();
				try { outer.addEventListener("abort", detach, { once: true }); } catch (_) {}
			}
		}
		tracked.fetches.add(controller);
		const opts = { ...init, signal: controller.signal };
		return globalThis.fetch(input, opts).finally(() => {
			tracked.fetches.delete(controller);
			if (outer && detach) { try { outer.removeEventListener("abort", detach); } catch (_) {} }
		});
	};
	class NativeWorker {
		constructor(url, opts) {
			const Real = globalThis.Worker;
			if (!Real) throw new Error("Worker unavailable");
			this._w = new Real(url, opts);
			tracked.workers.add(this._w);
			this._w.addEventListener("error", () => tracked.workers.delete(this._w), { once: true });
		}
		postMessage(...args) { return this._w.postMessage(...args); }
		terminate() { tracked.workers.delete(this._w); try { this._w.terminate(); } catch (_) {} }
		set onmessage(fn) { this._w.onmessage = fn; }
		get onmessage() { return this._w.onmessage; }
		set onerror(fn) { this._w.onerror = fn; }
		get onerror() { return this._w.onerror; }
	}
	const RealResizeObserver = typeof globalThis.ResizeObserver === "function" ? globalThis.ResizeObserver : null;
	const NativeResizeObserver = RealResizeObserver ? class {
		constructor(cb) { this._ro = new RealResizeObserver(cb); tracked.observers.add(this); }
		observe(el, ...rest) { return this._ro.observe(el, ...rest); }
		unobserve(el) { return this._ro.unobserve(el); }
		disconnect() { try { this._ro.disconnect(); } catch (_) {} tracked.observers.delete(this); }
	} : undefined;
	const windowProxy = {
		get innerWidth() { return (realWin && realWin.innerWidth) || 1280; },
		get innerHeight() { return (realWin && realWin.innerHeight) || 800; },
		get devicePixelRatio() { return (realWin && realWin.devicePixelRatio) || 1; },
		get ResizeObserver() { return NativeResizeObserver; },
		get matchMedia() {
			if (env && typeof env.reducedMotion === "boolean") {
				return (query) => {
					if (/prefers-reduced-motion/i.test(String(query))) {
						return { matches: env.reducedMotion, media: String(query), addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} };
					}
					return realWin && realWin.matchMedia ? realWin.matchMedia(query) : { matches: false, media: String(query), addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} };
				};
			}
			return realWin && realWin.matchMedia ? realWin.matchMedia.bind(realWin) : undefined;
		},
		addEventListener(type, fn, opts) {
			if (!realWin) return;
			realWin.addEventListener(type, fn, opts);
			tracked.listeners.push({ target: realWin, type, fn, opts });
		},
		removeEventListener(type, fn, opts) {
			if (!realWin) return;
			realWin.removeEventListener(type, fn, opts);
			tracked.listeners = tracked.listeners.filter((l) => !(l.target === realWin && l.type === type && l.fn === fn));
		},
		get atlasCity() { return exposedApi; },
		set atlasCity(value) { exposedApi = value; },
	};
	const documentProxy = {
		get documentElement() { return root; },
		get hidden() { return !!(realDoc && realDoc.hidden); },
		get activeElement() { return realDoc ? realDoc.activeElement : null; },
		addEventListener(type, fn, opts) {
			if (!realDoc) return;
			realDoc.addEventListener(type, fn, opts);
			tracked.listeners.push({ target: realDoc, type, fn, opts });
		},
		removeEventListener(type, fn, opts) {
			if (!realDoc) return;
			realDoc.removeEventListener(type, fn, opts);
			tracked.listeners = tracked.listeners.filter((l) => !(l.target === realDoc && l.type === type && l.fn === fn));
		},
		querySelector(sel) { return root.querySelector(sel); },
		querySelectorAll(sel) { return root.querySelectorAll(sel); },
		createElement(tag) { if (!realDoc) throw new Error("document unavailable"); return realDoc.createElement(tag); },
	};
	const navigatorProxy = {
		get connection() { return realNav ? realNav.connection : undefined; },
		get getBattery() {
			if (!realNav || typeof realNav.getBattery !== "function") return undefined;
			return realNav.getBattery.bind(realNav);
		},
	};
	const navigator = navigatorProxy;
	const setTimeout = nativeSetTimeout;
	const clearTimeout = nativeClearTimeout;
	const setInterval = nativeSetInterval;
	const clearInterval = nativeClearInterval;
	const requestAnimationFrame = nativeRequestAnimationFrame;
	const cancelAnimationFrame = nativeCancelAnimationFrame;
	const fetch = nativeFetch;
	const Worker = NativeWorker;
	const ResizeObserver = NativeResizeObserver;
	const window = windowProxy;
	const document = documentProxy;
`;

const NATIVE_HELPERS = String.raw`
	function normalizeNativeSelection(selection) {
		if (!selection || typeof selection !== "object") return null;
		const s = selection;
		const anchor = Array.isArray(s.anchor) && s.anchor.length >= 2 && Number.isFinite(Number(s.anchor[0])) && Number.isFinite(Number(s.anchor[1]))
			? [Number(s.anchor[0]), Number(s.anchor[1])] : null;
		const nearbyPois = [];
		if (Array.isArray(s.nearbyPois)) {
			for (const poi of s.nearbyPois) {
				if (!poi || typeof poi !== "object" || nearbyPois.length >= 12) continue;
				const lng = Number(poi.lng), lat = Number(poi.lat);
				if (poi.lng === null || poi.lat === null || !Number.isFinite(lng) || !Number.isFinite(lat)) continue;
				const meters = Number.isFinite(Number(poi.meters)) ? Number(poi.meters) : 0;
				if (meters > 1500) continue;
				nearbyPois.push({
					lng, lat,
					name: typeof poi.name === "string" && poi.name ? poi.name : null,
					category: typeof poi.category === "string" && poi.category ? poi.category : "other",
					meters,
					distance: typeof poi.distance === "string" ? poi.distance : "",
					label: typeof poi.label === "string" ? poi.label : String(poi.name || poi.distance || ""),
				});
			}
		}
		return {
			id: s.id != null ? String(s.id) : null,
			slug: s.slug != null ? String(s.slug) : null,
			name: s.name != null ? String(s.name) : "",
			areaLabel: s.areaLabel != null ? String(s.areaLabel) : (s.name != null ? String(s.name) : ""),
			precisionNote: typeof s.precisionNote === "string" && s.precisionNote ? s.precisionNote : null,
			href: typeof s.href === "string" && s.href ? s.href : null,
			priceLabel: typeof s.priceLabel === "string" && s.priceLabel ? s.priceLabel : null,
			lng: Number.isFinite(Number(s.lng)) && s.lng !== null ? Number(s.lng) : null,
			lat: Number.isFinite(Number(s.lat)) && s.lat !== null ? Number(s.lat) : null,
			anchor,
			nearbyPois,
			approximate: true,
		};
	}
	function selectionAnchor(sel) {
		if (!sel) return null;
		if (Array.isArray(sel.anchor) && sel.anchor.length >= 2 && Number.isFinite(sel.anchor[0]) && Number.isFinite(sel.anchor[1])) return sel.anchor;
		if (sel.lng != null && sel.lat != null && Number.isFinite(sel.lng) && Number.isFinite(sel.lat) && state.manifest && state.manifest.coordinateFrame) {
			const f = state.manifest.coordinateFrame;
			// The frame's z axis is SOUTH (sectors.json coordinateFrame.axes), so northing is negative z.
			if (f.originLonLat && f.mPerDeg) return [(sel.lng - f.originLonLat[0]) * f.mPerDeg.m_lon, -(sel.lat - f.originLonLat[1]) * f.mPerDeg.m_lat];
		}
		return null;
	}
	// Keep the selected listing inside a view preset's frame: re-centre the preset on it when its
	// ground point is farther from the preset's centre than the preset can show.
	function framePresetOnSelection(pose, id) {
		const anchor = nativeSelection ? selectionAnchor(nativeSelection) : null;
		if (!anchor) return pose;
		const c = groundTargetFromPose(pose);
		const reach = id === "city" ? 700 : id === "neighbourhood" ? 260 : 40;
		if (Math.hypot(anchor[0] - c.x, anchor[1] - c.z) <= reach) return pose;
		return clampPose(poseFromTarget(anchor, pose.y, pose.headingDeg, pose.pitchDeg));
	}
	// Ground-point projection through the real camera (the same one the canvas renders with).
	function projectGroundPoint(x, y, z, w, h) {
		_projVec.set(x, y, z);
		const cam = state.view.camera;
		const behind = _projVec.clone().applyMatrix4(cam.matrixWorldInverse).z > 0;
		_projVec.project(cam);
		return { x: (_projVec.x * 0.5 + 0.5) * w, y: (-_projVec.y * 0.5 + 0.5) * h, behind };
	}
	function pickedOrderFor(slug) {
		const key = String(slug == null ? "" : slug);
		const order = pickedPinOrders.get(key);
		return order && order > 0 ? order : 0;
	}
	function setPickedPinOrders(entries) {
		const next = new Map();
		if (Array.isArray(entries)) {
			for (let i = 0; i < entries.length; i += 1) {
				const entry = entries[i];
				if (!entry) continue;
				const slug = typeof entry === "string" ? entry : (entry.slug != null ? String(entry.slug) : entry.id != null ? String(entry.id) : "");
				if (!slug) continue;
				const order = typeof entry === "object" && Number.isFinite(Number(entry.order)) ? Number(entry.order) : i + 1;
				if (order > 0) next.set(slug, order);
			}
		}
		pickedPinOrders = next;
		if (state.view) updateAreaPin();
		return pickedPinOrders.size;
	}
	function pinAnchorForSlug(slug) {
		const key = String(slug == null ? "" : slug);
		const selSlug = nativeSelection && nativeSelection.slug ? String(nativeSelection.slug) : null;
		if (selSlug && selSlug === key) {
			const selAnchor = selectionAnchor(nativeSelection);
			if (selAnchor) return selAnchor;
		}
		const list = state.openingPinList || [];
		for (const p of list) {
			if (!p || !p.spec) continue;
			if (String(p.spec.slug || p.spec.id || "") === key) return p.anchor;
		}
		const supplied = env && Array.isArray(env.pins) ? env.pins : [];
		for (const spec of supplied) {
			if (!spec || String(spec.slug || spec.id || "") !== key) continue;
			const anchor = pinAnchorFromSpec(spec);
			if (anchor) return anchor;
		}
		return null;
	}
	function pinAnchorHeight(slug) {
		const key = String(slug == null ? "" : slug);
		const selSlug = nativeSelection && nativeSelection.slug ? String(nativeSelection.slug) : null;
		// Scene pins sit at 0.2 m; the selected listing's pin and leader sit at its anchored
		// 0.5 m point. Every projection uses the runtime camera.
		return selSlug && selSlug === key ? 0.5 : 0.2;
	}
	function pinScreenFor(slug) {
		if (!state.view) return null;
		const anchor = pinAnchorForSlug(slug);
		if (!anchor) return null;
		const c = state.view.canvas;
		const w = c.clientWidth || 1, h = c.clientHeight || 1;
		const height = pinAnchorHeight(slug);
		const q = projectGroundPoint(anchor[0], height, anchor[1], w, h);
		return { x: q.x, y: q.y, behind: !!q.behind, onScreen: !q.behind && q.x >= 0 && q.x <= w && q.y >= 0 && q.y <= h, height, width: w, heightPx: h };
	}
	function projectionFor() {
		if (!state.view) return null;
		const c = state.view.canvas;
		const cam = state.view.camera;
		return { fovDeg: cam.fov, aspect: cam.aspect, width: c.clientWidth || 0, height: c.clientHeight || 0 };
	}
	let lastPinReport = "";
	// The page draws the leader line and the off-screen indicator from these screen coordinates, so
	// they are pushed in the same frame as the pin itself (never a frame behind it).
	function reportSelectedPin(info) {
		if (typeof emitEvent !== "function") return;
		const key = info ? [info.x.toFixed(1), info.y.toFixed(1), info.w, info.h, info.behind ? 1 : 0, info.inside ? 1 : 0].join("|") : "none";
		if (key === lastPinReport) return;
		lastPinReport = key;
		try { emitEvent({ t: Math.round(now() * 10) / 10, type: "pin-screen", visible: !!info, x: info ? info.x : null, y: info ? info.y : null, w: info ? info.w : null, h: info ? info.h : null, behind: info ? info.behind : false, inside: info ? info.inside : false }); } catch (_) {}
	}
	// Level-3 status names the listing the page selected. The frozen copy table still says
	// "Muwan in Aldea Zama", which stays true only for the P02 snapshot, never for the page.
	function nativeLevelStatus(av, C) {
		if (!av) return C.levelStatus.free;
		if (av !== "listing") return C.levelStatus[av] || C.levelStatus.free;
		const es = state.language === "es";
		const sel = nativeSelection;
		if (sel && sel.name) {
			const area = sel.areaLabel && sel.areaLabel !== sel.name ? (es ? " en " : " in ") + sel.areaLabel : "";
			return (es ? "Nivel 3 de 3 · Anuncio — " : "Level 3 of 3 · Listing — ") + sel.name + area + (es ? " · solo área aproximada" : " · approximate area only");
		}
		return es ? "Nivel 3 de 3 · Anuncio — elige un listado · solo área aproximada" : "Level 3 of 3 · Listing — choose a listing · approximate area only";
	}
	function selectionSummary() {
		if (!nativeSelection) return null;
		const anchor = selectionAnchor(nativeSelection);
		return {
			id: nativeSelection.id, slug: nativeSelection.slug, name: nativeSelection.name,
			areaLabel: nativeSelection.areaLabel, precisionNote: nativeSelection.precisionNote,
			href: nativeSelection.href, priceLabel: nativeSelection.priceLabel, lng: nativeSelection.lng, lat: nativeSelection.lat,
			anchor: anchor ? anchor.slice() : null,
			nearbyPois: Array.isArray(nativeSelection.nearbyPois) ? nativeSelection.nearbyPois.slice(0, 12) : [],
			approximate: true, pinned: !!anchor,
		};
	}
	function applyNativeSelection(selection, opts = {}) {
		nativeSelection = normalizeNativeSelection(selection);
		updateAreaPinText();
		syncOpeningSelectionPin();
		if (state.view) updateAreaPin();
		if (!opts.silent && typeof emitEvent === "function") {
			try { emitEvent({ t: Math.round(now() * 10) / 10, type: "native-selection", selection: selectionSummary() }); } catch (_) {}
		}
		return selectionSummary();
	}
	function focusNativeSelection(selection, opts = {}) {
		const normalized = normalizeNativeSelection(selection);
		applyNativeSelection(selection, { silent: true });
		if (!normalized) return { selection: null, framed: false, reason: "no-selection" };
		const anchor = selectionAnchor(normalized);
		if (!anchor || opts.frame === false) {
			if (state.view) { updateAreaPin(); requestRender(); }
			return { selection: selectionSummary(), framed: false, reason: anchor ? "frame-disabled" : "no-anchor" };
		}
		const def = VIEW_DEFS.listing[state.profile] || VIEW_DEFS.listing.desktop;
		const target = clampPose(poseFromTarget(anchor, def.alt, def.heading, def.pitch));
		if (!state.view) {
			state.pose = target; markActiveView("listing"); updateAreaPin(); requestRender();
			return { selection: selectionSummary(), framed: true, mode: "fallback-no-webgl", pose: { ...target } };
		}
		if (state.openingCtl && state.openingCtl.isActive()) {
			if (opts.immediate || REDUCED_MOTION || ASSEMBLY_DISABLED || state.contextLost || state.restoring) {
				stopOpening("selection-immediate", { free: false, applyPose: false });
			} else {
				suppressAssembly("native-selection");
				state.heldView = null;
				const od = Math.max(2.2, Math.min(4.2, 1.4 + poseDistance(state.pose, target) / 3200));
				redirectOpening("listing", target, od);
				updateAreaPin(); requestRender();
				return { selection: selectionSummary(), framed: true, mode: "opening-redirect", durationS: od, pose: { ...target } };
			}
		}
		if (!opts.force && !prioritySceneryReady()) {
			const held = holdBroaderView("listing", "scenery-not-ready");
			updateAreaPin();
			return { selection: selectionSummary(), framed: true, mode: held.mode, pose: { ...state.pose } };
		}
		stopOngoingForTransition(); state.heldView = null; suppressAssembly("native-selection");
		if (REDUCED_MOTION || opts.immediate || ASSEMBLY_DISABLED || state.contextLost || state.restoring) {
			state.pose = target; markActiveView("listing"); applyPose(); updateAreaPin(); requestRender();
			return { selection: selectionSummary(), framed: true, mode: "immediate", pose: { ...target } };
		}
		const dist = poseDistance(state.pose, target);
		const dur = Math.max(1.8, Math.min(3.6, 1.4 + dist / 3200));
		state.transition = { path: makePath([state.pose, target], dur), startAt: now(), targetView: "listing" };
		setFreeView(); updateAreaPin(); requestRender();
		return { selection: selectionSummary(), framed: true, mode: "flight", durationS: dur, pose: { ...target } };
	}
	function captureNativeCamera() {
		return { pose: clampPose({ ...state.pose }), restView: state.restView, activeView: state.activeView, free: state.activeView == null };
	}
	function applyNativeCamera(camera) {
		if (!camera || !camera.pose) return captureNativeCamera();
		const restId = resolveViewId(camera.restView) || state.restView || "city";
		const activeId = camera.free ? null : (resolveViewId(camera.activeView) || null);
		if (state.openingCtl && state.openingCtl.isActive()) stopOpening("restore", { free: false, applyPose: false });
		state.flight = null; state.transition = null; state.inertia = null;
		state.restView = restId;
		state.pose = clampPose(camera.pose);
		state.activeView = activeId;
		state.level = activeId && VIEW_DEFS[activeId] ? VIEW_DEFS[activeId].level : VIEW_DEFS[restId].level;
		state.activeArea = (activeId && VIEW_DEFS[activeId] && VIEW_DEFS[activeId].area) || VIEW_DEFS[restId].area;
		updateNavUI(); updateAreaPinText();
		if (state.view) { applyPose(); updateAreaPin(); updateCompass(true); requestRender(); }
		const cam = captureNativeCamera();
		ev("native-camera", cam);
		return cam;
	}
	function disposeRuntime(reason) {
		try { stopAmbient("destroy"); } catch (_) {}
		if (state.openingCtl) {
			try { if (state.openingCtl.isActive()) state.openingCtl.interrupt({ now: now(), reason: reason || "dispose" }); } catch (_) {}
			state.openingCtl = null;
		}
		if (state.openingPinEls) {
			for (const p of state.openingPinEls) { try { if (p.el && p.el.parentNode) p.el.parentNode.removeChild(p.el); } catch (_) {} }
		}
		state.openingPinEls = [];
		state.openingPinList = [];
		if (state.ambient) {
			clearTimeout(state.ambient.timer); state.ambient.timer = 0;
			if (state.ambient.rafId) { try { cancelAnimationFrame(state.ambient.rafId); } catch (_) {} state.ambient.rafId = 0; }
			state.ambient.running = false;
		}
		if (state.loop) {
			if (state.loop.running && state.loop.rafId) { try { cancelAnimationFrame(state.loop.rafId); } catch (_) {} }
			state.loop.running = false; state.loop.rafId = 0;
		}
		if (state.loadRenderTimer) { clearTimeout(state.loadRenderTimer); state.loadRenderTimer = 0; }
		if (state.fallbackTimer) { clearTimeout(state.fallbackTimer); state.fallbackTimer = 0; }
		if (state.worker) { try { state.worker.terminate(); } catch (_) {} state.worker = null; }
		if (state.pending) {
			for (const p of state.pending.values()) { try { p.reject(Object.assign(new Error("world-v4 destroyed"), { name: "AbortError" })); } catch (_) {} }
			state.pending.clear();
		}
		for (const sec of state.sectionStates ? state.sectionStates.values() : []) {
			if (sec.retryTimer) clearTimeout(sec.retryTimer);
			if (sec.revealTimer) clearTimeout(sec.revealTimer);
			sec.retryTimer = 0; sec.revealTimer = 0;
		}
		if (state.power) state.power.cleanup = null;
		try { disposeOldView(); } catch (_) {}
		try {
			for (const key of ["leaves", "coastField", "skyCloud"]) {
				const t = state.textures && state.textures[key];
				if (t && typeof t.dispose === "function") t.dispose();
			}
		} catch (_) {}
		try { if (state.roofKit && typeof state.roofKit.dispose === "function") state.roofKit.dispose(); } catch (_) {}
		state.view = null; state.manifest = null; state.seaJson = null; state.kit = null; state.prototypes = {};
		state.roofKit = null; state.ready = false; state.allLoaded = false; state.allSettled = false;
		state.failedWebgl = true; state.contextLost = true; state.hidden = true; state.retryQueue = [];
		state.pendingShadow = null; state.events = state.events.slice(-50);
	}
	function startRuntimeBoot() {
		if (destroyed) return Promise.resolve(null);
		return boot().catch((err) => handleBootFailure(err));
	}
`;


const OPENING_NATIVE = String.raw`
	function openingEventsEmit(events) {
		if (!Array.isArray(events)) return;
		for (const e of events) {
			if (!e || !e.type) continue;
			const info = Object.assign({}, e);
			delete info.type;
			ev(e.type, info);
		}
	}
	function openingTargetPose(viewId) {
		const id = resolveViewId(viewId) || "city";
		const anchor = selectionAnchor(nativeSelection);
		if (id === "listing" && anchor) {
			const def = VIEW_DEFS.listing[state.profile] || VIEW_DEFS.listing.desktop;
			return clampPose(poseFromTarget(anchor, def.alt, def.heading, def.pitch));
		}
		return poseForView(id, state.profile);
	}
	function ensureOpeningBuilt() {
		if (!state.openingPinsBuilt) {
			state.openingPinsBuilt = true;
			state.openingPinList = [];
			state.openingPinEls = [];
			state.openingCardKey = null;
			state.nearbyPoiKey = null;
			state.nearbyPoiEls = [];
		}
	}
	function pinAnchorFromSpec(p) {
		if (!p || typeof p !== "object") return null;
		if (Array.isArray(p.anchor) && p.anchor.length >= 2 && Number.isFinite(Number(p.anchor[0])) && Number.isFinite(Number(p.anchor[1]))) return [Number(p.anchor[0]), Number(p.anchor[1])];
		if (p.lng != null && p.lat != null && Number.isFinite(Number(p.lng)) && Number.isFinite(Number(p.lat)) && state.manifest && state.manifest.coordinateFrame) {
			const f = state.manifest.coordinateFrame;
			// The frame's z axis is SOUTH (sectors.json coordinateFrame.axes), so northing is negative z.
			if (f.originLonLat && f.mPerDeg) return [(Number(p.lng) - f.originLonLat[0]) * f.mPerDeg.m_lon, -(Number(p.lat) - f.originLonLat[1]) * f.mPerDeg.m_lat];
		}
		return null;
	}
	function lngLatToAnchor(lng, lat) {
		if (!Number.isFinite(lng) || !Number.isFinite(lat) || !state.manifest || !state.manifest.coordinateFrame) return null;
		const f = state.manifest.coordinateFrame;
		if (!f.originLonLat || !f.mPerDeg) return null;
		return [(lng - f.originLonLat[0]) * f.mPerDeg.m_lon, -(lat - f.originLonLat[1]) * f.mPerDeg.m_lat];
	}
	const POI_GLYPHS = {
		beach: '<path d="M1 7c1-1.1 2.1-1.1 3.1 0s2.1 1.1 3.1 0 2-1.1 2.6 0"/><circle cx="7.4" cy="2.6" r="1.1"/>',
		cenote: '<circle cx="5" cy="5" r="3.1"/><circle cx="5" cy="5" r="1"/>',
		restaurant: '<path d="M3.1 1.2v7.6M3.1 1.2c-1.1 1.2-1.1 3 0 4.1M6.9 1.2c1.2 1.2 1.2 3 0 4.2v3.4"/>',
		cafe: '<path d="M1.9 4.1h5.1v2.6a2 2 0 0 1-2 2H3.9a2 2 0 0 1-2-2z"/><path d="M7 4.8h1a1.2 1.2 0 0 1 0 2.4H7"/>',
		nightlife: '<path d="M6.2 1.1a4 4 0 1 0 2.7 5.6 4.3 4.3 0 0 1-2.7-5.6z"/>',
		grocery: '<path d="M1.9 3.9h6.2l-.8 4.6H2.7z"/><path d="M3.5 3.9V2.7a1.5 1.5 0 0 1 3 0v1.2"/>',
		pharmacy: '<path d="M5 2.1v5.8M2.1 5h5.8"/>',
		health: '<circle cx="5" cy="5" r="3.6"/><path d="M5 3.2v3.6M3.2 5h3.6"/>',
		school: '<path d="M1 3.9 5 1.8l4 2.1-4 2.1z"/><path d="M3.1 5.4v1.7c0 .7.9 1.2 1.9 1.2s1.9-.5 1.9-1.2V5.4"/>',
		gym: '<path d="M2.1 5h5.8M2.1 3.1v3.8M7.9 3.1v3.8"/>',
		coworking: '<rect x="1.4" y="2.2" width="7.2" height="4.6"/><path d="M3.8 8.6h2.4"/>',
		bank: '<path d="M1 3.9 5 1.5l4 2.4z"/><path d="M2.1 4.4v3.2M5 4.4v3.2M7.9 4.4v3.2M1.2 8.5h7.6"/>',
		town: '<circle cx="5" cy="5" r="2.4"/><path d="M5 1.2v1M5 7.8v1M1.2 5h1M7.8 5h1"/>',
		other: '<circle cx="5" cy="5" r="1.8"/>',
	};
	function poiGlyphSvg(category) {
		const path = POI_GLYPHS[category] || POI_GLYPHS.other;
		return '<svg viewBox="0 0 10 10" aria-hidden="true">' + path + '</svg>';
	}
	function updateNearbyPois() {
		const layer = $("#nearbyPois");
		if (!layer) return;
		const sel = nativeSelection;
		const list = sel && Array.isArray(sel.nearbyPois) ? sel.nearbyPois.slice(0, 12) : [];
		const openingActive = !!(state.openingCtl && state.openingCtl.isActive());
		// POI labels belong to the settled listing view only (level 3), never during the
		// opening/flight (whose camera may still be at city altitude) or a transition. Phone
		// listing framing fits the selected pin above the half sheet at a higher altitude, so
		// altitude is not the gate: activeView/level plus settled state is.
		const atListingZoom = !!state.view && state.activeView === "listing" && state.level === 3 && !openingActive && !state.transition && !state.flight && !state.inertia;
		const show = atListingZoom && !!sel && list.length > 0 && state.pinsVisible !== false;
		if (!show) {
			if (state.nearbyPoisShown !== false) {
				state.nearbyPoisShown = false;
				layer.style.display = "none";
				layer.setAttribute("aria-hidden", "true");
			}
			return;
		}
		state.nearbyPoisShown = true;
		const key = String(sel.slug || sel.id || "selection") + "|" + list.map((p) => [p.lng, p.lat, p.category, p.label || p.name || ""].join(",")).join(";");
		if (state.nearbyPoiKey !== key) {
			state.nearbyPoiKey = key;
			layer.innerHTML = "";
			state.nearbyPoiEls = [];
			for (const poi of list) {
				const anchor = lngLatToAnchor(poi.lng, poi.lat);
				if (!anchor) continue;
				const el = document.createElement("div");
				el.className = "aw4-poi";
				el.dataset.category = poi.category || "other";
				el.setAttribute("aria-hidden", "true");
				const icon = document.createElement("span");
				icon.className = "aw4-poi-icon";
				icon.innerHTML = poiGlyphSvg(poi.category || "other");
				const label = document.createElement("span");
				label.className = "aw4-poi-label";
				label.textContent = poi.label || poi.name || poi.distance || "";
				el.appendChild(icon);
				el.appendChild(label);
				layer.appendChild(el);
				state.nearbyPoiEls.push({ el, anchor, meters: Number.isFinite(Number(poi.meters)) ? Number(poi.meters) : 0 });
			}
		}
		layer.style.display = "block";
		layer.setAttribute("aria-hidden", "false");
		const canvas = state.view.canvas;
		const w = canvas.clientWidth || 1280, h = canvas.clientHeight || 800;
		const canvasRect = canvas.getBoundingClientRect();
		const overlays = [];
		const host = root && root.closest ? root.closest("[data-explore]") : null;
		const view = realDoc && realDoc.defaultView;
		if (host && host.querySelectorAll && canvasRect && view && view.getComputedStyle) {
			const nodes = host.querySelectorAll("[data-explore-subject],[data-explore-side],[data-phone-head],[data-explore-sheet-body],[data-phone-panel],.p-panel--compare,.sheet");
			for (const el of nodes) {
				const cs = view.getComputedStyle(el);
				if (!cs || cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) continue;
				const rr = el.getBoundingClientRect();
				if (!rr || rr.width <= 0 || rr.height <= 0) continue;
				const ox = rr.left - canvasRect.left, oy = rr.top - canvasRect.top;
				if (ox >= w || oy >= h || ox + rr.width <= 0 || oy + rr.height <= 0) continue;
				overlays.push({ x: ox, y: oy, right: ox + rr.width, bottom: oy + rr.height });
			}
		}
		const boxes = [];
		const visibleAt = (el, cs) => {
			if (!el || el.hidden) return false;
			const inline = el.style || {};
			const inlineOpacity = inline.opacity;
			if (inline.visibility === "hidden" || inline.display === "none" || (inlineOpacity !== "" && inlineOpacity != null && Number(inlineOpacity) === 0)) return false;
			return !cs || (cs.display !== "none" && cs.visibility !== "hidden" && Number(cs.opacity) > 0.05);
		};
		const addRect = (el, computedStyle, pad) => {
			if (!canvasRect || !visibleAt(el, computedStyle)) return;
			const rr = el.getBoundingClientRect();
			if (!rr || rr.width <= 0 || rr.height <= 0) return;
			const x = rr.left - canvasRect.left, y = rr.top - canvasRect.top;
			if (x >= w || y >= h || x + rr.width <= 0 || y + rr.height <= 0) return;
			boxes.push({ x: x - pad, y: y - pad, right: x + rr.width + pad, bottom: y + rr.height + pad });
		};
		// Pins (dot + any visible label) and the selected area popup are obstacles: a POI
		// label never sits on top of a listing label or the selected listing marker.
		if (view && view.getComputedStyle && host && host.querySelectorAll) {
			for (const el of host.querySelectorAll("#openingPins .aw4-pin-dot")) addRect(el, view.getComputedStyle(el), 2);
			for (const el of host.querySelectorAll("#openingPins .aw4-pin-label")) addRect(el, view.getComputedStyle(el), 2);
			const areaPin = host.querySelector("#areaPin");
			if (areaPin) {
				const apcs = view.getComputedStyle(areaPin);
				// The pin's opacity CSS-transitions over 180ms; use the inline intended value when
				// present so a newly shown pin is an obstacle on the same frame the POIs are placed.
				const apOpacity = areaPin.style.opacity !== "" ? Number(areaPin.style.opacity) : Number(apcs && apcs.opacity);
				if (apcs && apcs.display !== "none" && apcs.visibility !== "hidden" && apOpacity > 0.05) {
					for (const el of areaPin.querySelectorAll(".area-card")) addRect(el, view.getComputedStyle(el), 2);
					for (const el of areaPin.querySelectorAll(".ring")) addRect(el, view.getComputedStyle(el), 2);
				}
			}
		}
		const boxVisible = (box, pad) => {
			if (box.x < 4 + pad || box.y < 4 + pad || box.x + box.w > w - 4 - pad || box.y + box.h > h - 4 - pad) return false;
			for (const o of overlays) {
				if (box.x < o.right + 4 + pad && box.x + box.w + 4 + pad > o.x && box.y < o.bottom + 4 + pad && box.y + box.h + 4 + pad > o.y) return false;
			}
			for (const b of boxes) {
				if (box.x < b.right + pad && box.x + box.w + pad > b.x && box.y < b.bottom + pad && box.y + box.h + pad > b.y) return false;
			}
			return true;
		};
		// Read sizes while all POIs are laid out, then place nearest-first into free space.
		const items = [];
		for (const p of state.nearbyPoiEls || []) {
			p.el.style.visibility = "hidden";
			p.el.style.opacity = "0";
		}
		for (const p of state.nearbyPoiEls || []) {
			items.push({ p, iw: Math.ceil(p.el.offsetWidth || 0), ih: Math.ceil(p.el.offsetHeight || 0), meters: p.meters });
		}
		items.sort((a, b) => (a.meters - b.meters) || (a.iw - b.iw));
		const placed = [];
		for (const item of items) {
			const p = item.p;
			const q = projectGroundPoint(p.anchor[0], 0.35, p.anchor[1], w, h);
			if (q.behind || q.x < -24 || q.x > w + 24 || q.y < -24 || q.y > h + 24) continue;
			const iw = item.iw || 96, ih = item.ih || 18;
			const offsets = [
				[0, 0], [0, -24], [0, 24], [-iw / 2 - 10, 0], [iw / 2 + 10, 0],
				[-iw / 2 - 10, -20], [iw / 2 + 10, -20], [0, -46], [0, 46],
				[-iw / 2 - 10, 20], [iw / 2 + 10, 20],
			];
			let chosen = null;
			for (const off of offsets) {
				const box = { x: q.x - iw / 2 + off[0], y: q.y - ih / 2 + off[1], w: iw, h: ih };
				if (!boxVisible(box, 2)) continue;
				if (placed.some((b) => box.x < b.x + b.w + 6 && box.x + box.w + 6 > b.x && box.y < b.y + b.h + 6 && box.y + box.h + 6 > b.y)) continue;
				chosen = box;
				break;
			}
			if (!chosen) continue;
			placed.push(chosen);
			p.el.dataset.screenX = q.x.toFixed(1);
			p.el.dataset.screenY = q.y.toFixed(1);
			p.el.style.transform = "translate3d(" + chosen.x.toFixed(1) + "px, " + chosen.y.toFixed(1) + "px, 0)";
			p.el.style.visibility = "visible";
			p.el.style.opacity = "1";
		}
	}
	function hideOpeningCard() {
		const card = $("#openingCard");
		if (card) {
			card.hidden = true;
			delete card.dataset.slug;
		}
		state.openingCardKey = null;
		state.openingCardSize = null;
		state.openingCardsPrebuilt = false;
	}
	function ensureOpeningCard() {
		let parts = state.openingCardParts;
		if (parts) return parts;
		const btn = document.createElement("button");
		btn.type = "button";
		btn.className = "opening-card__btn";
		const pic = document.createElement("span");
		pic.className = "opening-card__pic";
		const img = document.createElement("img");
		img.alt = "";
		img.decoding = "async";
		img.loading = "eager";
		pic.appendChild(img);
		const body = document.createElement("span");
		body.className = "opening-card__body";
		const name = document.createElement("span");
		name.className = "opening-card__name";
		const price = document.createElement("span");
		price.className = "opening-card__price";
		price.hidden = true;
		const when = document.createElement("span");
		when.className = "opening-card__when";
		when.hidden = true;
		body.appendChild(name);
		body.appendChild(price);
		body.appendChild(when);
		btn.appendChild(pic);
		btn.appendChild(body);
		parts = { btn: btn, pic: pic, img: img, name: name, price: price, when: when };
		state.openingCardParts = parts;
		return parts;
	}
	function buildOpeningCard(home) {
		const card = $("#openingCard");
		if (!card) return;
		// ATLAS-PERF-R3: one opening-card node tree is built during the pre-roll hold and then
		// updated in place, so a stop transition creates no DOM, image request or forced layout.
		const p = ensureOpeningCard();
		const slug = String(home.slug || "");
		p.btn.dataset.openingSlug = slug;
		if (home.photo) { if (p.img.getAttribute("src") !== home.photo) p.img.src = home.photo; }
		else if (p.img.hasAttribute("src")) p.img.removeAttribute("src");
		p.img.alt = home.photoAlt || home.title || home.slug || "";
		p.name.textContent = home.title || home.slug || "";
		p.price.textContent = home.priceLabel || "";
		p.price.hidden = !home.priceLabel;
		p.when.textContent = home.updatedLabel || "";
		p.when.hidden = !home.updatedLabel;
		if (p.btn.parentNode !== card) {
			while (card.firstChild) card.removeChild(card.firstChild);
			card.appendChild(p.btn);
		}
		card.dataset.slug = slug;
		card.setAttribute("aria-label", [home.title, home.priceLabel, home.updatedLabel].filter(Boolean).join(" · "));
	}
	function updateOpeningCard(op) {
		const card = $("#openingCard");
		if (!card) return;
		const ctl = state.openingCtl;
		if (!ctl || !ctl.isActive()) { hideOpeningCard(); return; }
		const o = op || ctl.getState(now(), state.hidden);
		const homes = env && Array.isArray(env.openingHomes) ? env.openingHomes : [];
		if (homes.length && !state.openingCardsPrebuilt) {
			state.openingCardsPrebuilt = true;
			ensureOpeningCard();
			const preloads = state.openingCardPreloads || (state.openingCardPreloads = []);
			for (const h of homes) {
				if (!h || !h.photo || typeof Image !== "function") continue;
				const im = new Image();
				im.decoding = "async";
				im.src = h.photo;
				preloads.push(im);
			}
		}
		const idx = o && o.holdIndex != null ? o.holdIndex : null;
		const home = idx != null ? homes[idx] : null;
		if (!home) { card.hidden = true; return; }
		const key = String(home.slug || "") + "|" + String(idx);
		if (state.openingCardKey !== key) {
			state.openingCardKey = key;
			buildOpeningCard(home);
			// ATLAS-PERF-R3: measure the card once outside the opening tick; the planned CSS
			// sizes match the profile exactly so the first frame never forces a synchronous layout.
			state.openingCardSize = null;
			if (typeof setTimeout === "function") {
				const __cardEl = card, __cardKey = key;
				setTimeout(function () {
					if (state.openingCardKey === __cardKey && __cardEl && __cardEl.offsetWidth) state.openingCardSize = { w: __cardEl.offsetWidth, h: __cardEl.offsetHeight };
				}, 0);
			}
		}
		card.hidden = false;
		if (!state.view) return;
		const anchor = pinAnchorFromSpec(home);
		const __lc = state.lastCanvas;
		const w = (__lc && __lc.w) || 1280, h = (__lc && __lc.h) || 800;
		const __cardSize = state.openingCardSize || (state.profile === "phone" ? { w: 218, h: 68 } : { w: 252, h: 82 });
		const cw = __cardSize.w, ch = __cardSize.h;
		const q = anchor ? projectGroundPoint(anchor[0], 0.5, anchor[1], w, h) : { x: w * 0.5, y: h * 0.45, behind: false };
		let left = q.x + 22;
		if (left + cw > w - 8) left = q.x - cw - 22;
		left = Math.max(8, Math.min(w - cw - 8, left));
		const safeBottom = state.profile === "phone" ? 100 : 8;
		let top = q.y - ch / 2;
		top = Math.max(8, Math.min(h - ch - safeBottom, top));
		card.style.transform = "translate3d(" + left.toFixed(1) + "px, " + top.toFixed(1) + "px, 0)";
		card.dataset.screenX = q.x.toFixed(1);
		card.dataset.screenY = q.y.toFixed(1);
	}
	function addOpeningPin(spec, kind, seen) {
		const layer = $("#openingPins");
		if (!layer || !spec) return;
		const anchor = pinAnchorFromSpec(spec);
		if (!anchor) return;
		const key = (spec.slug || spec.id || spec.name || kind || "pin") + "|" + anchor[0].toFixed(1) + "," + anchor[1].toFixed(1);
		if (seen && seen.has(key)) return;
		if (seen) seen.add(key);
		if (state.openingPinList.some((p) => p.key === key)) return;
		const el = document.createElement("div");
		el.className = "aw4-pin" + (kind === "selection" ? " is-selection" : "");
		el.dataset.slug = String(spec.slug || spec.id || "");
		el.dataset.anchor = anchor[0].toFixed(2) + "," + anchor[1].toFixed(2);
		el.style.opacity = "0";
		el.style.visibility = "hidden";
		el.innerHTML = '<span class="aw4-pin-stem"></span><span class="aw4-pin-dot"></span><span class="aw4-pin-num"></span><span class="aw4-pin-label" hidden></span><button type="button" class="aw4-pin-hit" tabindex="-1"></button>';
		if (spec.name || spec.slug) {
			el.title = String(spec.name || spec.slug);
			const hit = el.querySelector(".aw4-pin-hit");
			if (hit) hit.setAttribute("aria-label", String(spec.name || spec.slug));
		}
		layer.appendChild(el);
		state.openingPinList.push({ anchor, el, key, spec, numEl: el.querySelector(".aw4-pin-num"), labelEl: el.querySelector(".aw4-pin-label"), labelText: "" });
		state.openingPinEls.push({ el });
	}
	function initOpeningPins() {
		ensureOpeningBuilt();
		const pinLayer = $("#openingPins");
		if (pinLayer && !pinLayer.dataset.wired) {
			pinLayer.dataset.wired = "1";
			// A resting pin selects its listing in the page (the page owns selection and panel).
			const onPinClick = (event) => {
				const hit = event.target && event.target.closest ? event.target.closest(".aw4-pin-hit") : null;
				if (!hit || !pinLayer.classList.contains("is-rest")) return;
				const el = hit.closest(".aw4-pin");
				const slug = el && el.dataset.slug;
				if (!slug) return;
				event.preventDefault();
				event.stopPropagation();
				ev("pin-select", { slug, name: el.title || "" });
			};
			pinLayer.addEventListener("click", onPinClick);
			nativeCleanups.push(() => { try { pinLayer.removeEventListener("click", onPinClick); } catch (_) {} });
		}
		const areaGo = $("#areaGo");
		if (areaGo && !areaGo.dataset.wired) {
			areaGo.dataset.wired = "1";
			// The popup's link opens the listing's data in the page panel, not a page jump.
			const onGo = (event) => {
				if (!nativeSelection || !nativeSelection.slug) return;
				event.preventDefault();
				event.stopPropagation();
				ev("pin-open", { slug: nativeSelection.slug, name: nativeSelection.name || "" });
			};
			areaGo.addEventListener("click", onGo);
			nativeCleanups.push(() => { try { areaGo.removeEventListener("click", onGo); } catch (_) {} });
		}
		const card = $("#openingCard");
		if (card && !card.dataset.wired) {
			card.dataset.wired = "1";
			let lastOpenAt = -1;
			const openFromCard = (event) => {
				if (lastOpenAt >= 0 && now() - lastOpenAt < 500) return;
				const slug = card.dataset.slug || (event.target && event.target.closest && event.target.closest("[data-opening-slug]") && event.target.closest("[data-opening-slug]").dataset.openingSlug) || "";
				if (!slug) return;
				event.preventDefault();
				event.stopPropagation();
				lastOpenAt = now();
				if (state.openingCtl && state.openingCtl.isActive()) stopOpening("card", { free: true });
				hideOpeningCard();
				ev("opening-card-open", { slug });
			};
			const onCardDown = (event) => {
				if (event.button != null && event.button !== 0) return;
				openFromCard(event);
			};
			const onCardClick = (event) => {
				if (event.detail === 0) openFromCard(event);
			};
			card.addEventListener("pointerdown", onCardDown);
			card.addEventListener("click", onCardClick);
			nativeCleanups.push(() => {
				try { card.removeEventListener("pointerdown", onCardDown); } catch (_) {}
				try { card.removeEventListener("click", onCardClick); } catch (_) {}
			});
		}
		const seen = new Set();
		const supplied = env && Array.isArray(env.pins) ? env.pins : [];
		for (const spec of supplied) addOpeningPin(spec, "listing", seen);
		if (nativeSelection && selectionAnchor(nativeSelection)) {
			addOpeningPin({ id: nativeSelection.id, slug: nativeSelection.slug, name: nativeSelection.name, anchor: selectionAnchor(nativeSelection) }, "selection", seen);
		}
	}
	function syncOpeningSelectionPin() {
		if (!state.openingPinsBuilt || !nativeSelection) return;
		const anchor = selectionAnchor(nativeSelection);
		if (!anchor) return;
		addOpeningPin({ id: nativeSelection.id, slug: nativeSelection.slug, name: nativeSelection.name, anchor }, "selection", null);
	}
	function updateOpeningPins() {
		if (!state.openingPinsBuilt) return;
		const ctl = state.openingCtl;
		const active = !!(ctl && ctl.isActive());
		const op = ctl ? ctl.getState(now(), state.hidden) : null;
		const rise = active && op ? Math.max(0, Math.min(1, op.pinProgress)) : 0;
		const layer = $("#openingPins");
		const pinList = state.openingPinList || [];
		// After the opening the real published pins stay as solid coral markers with labels by level.
		const rest = !active && !!state.view && state.pinsVisible !== false && pinList.length > 0;
		if (layer) {
			layer.classList.toggle("show", rise > 0.001 || rest);
			layer.classList.toggle("is-rest", rest);
		}
		if (!pinList.length) return;
		if ((rise <= 0.001 && !rest) || !state.view) {
			for (const p of pinList) { if (p.el) { p.el.style.opacity = "0"; p.el.style.visibility = "hidden"; } if (p.labelEl) p.labelEl.hidden = true; }
			return;
		}
		const __lc = state.lastCanvas;
		const w = (__lc && __lc.w) || 1280, h = (__lc && __lc.h) || 800;
		const selSlug = nativeSelection && nativeSelection.slug ? String(nativeSelection.slug) : null;
		const viewLevel = state.activeView || state.restView || "city";
		const labelMode = viewLevel === "neighbourhood" ? "price" : viewLevel === "listing" ? "name-price" : "none";
		const maxLabels = 8;
		const maxLabelW = state.profile === "phone" ? 176 : 224;
		// ATLAS-PERF-R3: overlay rects are only needed when labels are placed (rest listing/
	// neighbourhood views) and are cached briefly; opening/first-frame frames skip DOM layout
	// queries entirely.
		let overlays = [];
		if (rest && labelMode !== "none") {
			const __ovKey = w + "x" + h + "|" + (nativeSelection && nativeSelection.slug || "") + "|" + viewLevel + "|" + state.language;
			const __ovNow = now();
			const __ovCache = state.openingOverlayCache;
			if (__ovCache && __ovCache.key === __ovKey && __ovNow - __ovCache.at < 450) overlays = __ovCache.rects;
			else {
				const canvas = state.view && state.view.canvas;
				if (canvas) {
					const canvasRect = canvas.getBoundingClientRect();
					const host = root && root.closest ? root.closest("[data-explore]") : null;
					const view = realDoc && realDoc.defaultView;
					if (host && host.querySelectorAll && canvasRect && view && view.getComputedStyle) {
						const nodes = host.querySelectorAll("[data-explore-subject],[data-explore-side],[data-phone-head],[data-explore-sheet-body],[data-phone-panel],.p-panel--compare,.sheet");
						for (const el of nodes) {
							const cs = view.getComputedStyle(el);
							if (!cs || cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) continue;
							const rr = el.getBoundingClientRect();
							if (!rr || rr.width <= 0 || rr.height <= 0) continue;
							const ox = rr.left - canvasRect.left, oy = rr.top - canvasRect.top;
							if (ox >= w || oy >= h || ox + rr.width <= 0 || oy + rr.height <= 0) continue;
							overlays.push({ x: ox, y: oy, right: ox + rr.width, bottom: oy + rr.height });
						}
					}
					state.openingOverlayCache = { key: __ovKey, at: __ovNow, rects: overlays };
				}
			}
		}
		const boxVisible = (box) => {
			if (box.x < 4 || box.y < 4 || box.x + box.w > w - 4 || box.y + box.h > h - 4) return false;
			for (const o of overlays) {
				if (box.x < o.right + 4 && box.x + box.w + 4 > o.x && box.y < o.bottom + 4 && box.y + box.h + 4 > o.y) return false;
			}
			return true;
		};
		const candidates = [];
		for (const p of pinList) {
			const isSel = !!selSlug && p.el.dataset.slug === selSlug;
			if (p.sel !== isSel) { p.sel = isSel; p.el.classList.toggle("is-selected", isSel); }
			const pick = pickedOrderFor(p.el.dataset.slug);
			if (p.pick !== pick) {
				p.pick = pick;
				p.el.classList.toggle("is-pick", pick > 0);
				if (pick > 0) p.el.dataset.pick = String(pick);
				else delete p.el.dataset.pick;
				if (p.numEl) p.numEl.textContent = pick > 0 ? String(pick) : "";
			}
			const height = rest && isSel ? 0.5 : 0.2;
			const q = projectGroundPoint(p.anchor[0], height, p.anchor[1], w, h);
			const onScreen = !q.behind && q.x >= 0 && q.x <= w && q.y >= 0 && q.y <= h;
			if (!onScreen) {
				p.el.style.opacity = "0";
				p.el.style.visibility = "hidden";
				if (p.labelEl) p.labelEl.hidden = true;
				continue;
			}
			const r = rest ? 1 : Math.max(0, Math.min(1, rise));
			// A picked selection is represented by its numbered scene pin; the anchored selection
			// pin (areaPin) takes the selected listing's place at every other view.
			const covered = rest && isSel && pick <= 0;
			p.el.style.visibility = covered ? "hidden" : "visible";
			p.el.style.opacity = covered ? "0" : Math.min(1, r * 1.6).toFixed(3);
			p.el.style.setProperty("--rise", r.toFixed(3));
			p.el.style.transform = "translate3d(" + q.x.toFixed(1) + "px, " + q.y.toFixed(1) + "px, 0)";
			if (p.labelEl) p.labelEl.hidden = true;
			if (rest && !covered && pick <= 0 && labelMode !== "none") {
				const name = String(p.spec.name || p.spec.slug || "");
				const price = String(p.spec.priceLabel || "");
				const onRequest = p.spec.priceOnRequest === true || price === "Price on request" || price === "Precio bajo consulta";
				// Neighbourhood: name only for unpriced listings, "Name · price" when priced.
				// Listing: keep the "Name · price" format (including honest price-on-request).
				const text = labelMode === "price"
					? (name + (price && !onRequest ? (name ? " · " : "") + price : ""))
					: (name + (price ? (name ? " · " : "") + price : ""));
				if (text) {
					const stamp = p.spec.updatedAt ? Date.parse(String(p.spec.updatedAt)) : NaN;
					candidates.push({ p, x: q.x, y: q.y, text, dist: Math.hypot(q.x - w / 2, q.y - h / 2), freshness: Number.isFinite(stamp) ? stamp : 0 });
				}
			}
		}
		if (!candidates.length) return;
		candidates.sort((a, b) => (a.dist - b.dist) || (b.freshness - a.freshness));
		const placedBoxes = [];
		const intersects = (a, b) => a.x < b.x + b.w + 4 && a.x + a.w + 4 > b.x && a.y < b.y + b.h + 4 && a.y + a.h + 4 > b.y;
		let placedCount = 0;
		for (const c of candidates) {
			const label = c.p.labelEl;
			if (!label) continue;
			if (placedCount >= maxLabels) { label.hidden = true; continue; }
			label.dataset.level = labelMode;
			label.style.maxWidth = maxLabelW + "px";
			let size = c.p.labelSize;
			if (!size || c.p.labelText !== c.text || c.p.labelMaxW !== maxLabelW || c.p.labelLevel !== labelMode) {
				if (c.p.labelText !== c.text) { c.p.labelText = c.text; label.textContent = c.text; }
				label.hidden = false;
				const measuredW = Math.ceil(label.offsetWidth || 0);
				const measuredH = Math.ceil(label.offsetHeight || 0);
				const fallbackW = Math.max(42, Math.round(c.text.length * 5.8 + 20));
				size = { w: Math.min(maxLabelW, measuredW || fallbackW), h: measuredH || 20 };
				c.p.labelSize = size;
				c.p.labelMaxW = maxLabelW;
				c.p.labelLevel = labelMode;
				label.hidden = true;
			}
			const width = size.w, height = size.h;
			const offsets = [
				[12, -30], [-width - 12, -30], [12, 10], [-width - 12, 10],
				[-width / 2, -34], [-width / 2, 12], [12, -10], [-width - 12, -10],
			];
			let chosen = null;
			for (const off of offsets) {
				const dx = off[0], dy = off[1];
				const box = { x: c.x + dx, y: c.y + dy, w: width, h: height };
				if (!boxVisible(box)) continue;
				if (placedBoxes.some((b) => intersects(box, b))) continue;
				chosen = { dx, dy, box };
				break;
			}
			if (!chosen) { label.hidden = true; continue; }
			if (c.p.labelText !== c.text) { c.p.labelText = c.text; label.textContent = c.text; }
			label.style.left = Math.round(chosen.dx) + "px";
			label.style.top = Math.round(chosen.dy) + "px";
			label.hidden = false;
			placedBoxes.push(chosen.box);
			placedCount++;
		}
	}
	function initOpeningInputGuards() {
		if (state.openingInputGuards) return;
		state.openingInputGuards = true;
		const onOpeningKey = (event) => {
			if (!state.openingCtl || !state.openingCtl.isActive()) return;
			if (!event || event.defaultPrevented) return;
			if (event.key === "Tab" || event.key === "Shift" || event.ctrlKey || event.metaKey || event.altKey) return;
			stopOpening("key");
		};
		window.addEventListener("keydown", onOpeningKey, true);
		nativeCleanups.push(() => { try { window.removeEventListener("keydown", onOpeningKey, true); } catch (_) {} });
	}
	function stopOpening(reason, opts = {}) {
		const ctl = state.openingCtl;
		if (!ctl || !ctl.isActive()) return { interrupted: false };
		const res = ctl.interrupt({ now: now(), reason: reason || "input" });
		if (res.pose && opts.applyPose !== false) state.pose = clampPose(res.pose);
		openingEventsEmit(res.events);
		if (opts.free !== false) setFreeView();
		hideOpeningCard();
		if (state.view) updateAreaPin();
		requestRender();
		return res;
	}
	function startOpeningFlight(opts = {}) {
		ensureOpeningBuilt();
		const force = !!opts.force;
		if (!state.view) return { started: false, reason: "no-view" };
		if (!force) {
			if (opts.hasSeedCamera) return { started: false, reason: "restore" };
			if (REDUCED_MOTION) return { started: false, reason: "reduced-motion" };
			if (ASSEMBLY_DISABLED) return { started: false, reason: "assembly-off" };
			if (env && env.opening === "off") return { started: false, reason: "opening-off" };
			if (state.metrics.inputEvents > 0) return { started: false, reason: "input" };
		}
		const homes = env && Array.isArray(env.openingHomes) ? env.openingHomes.slice(0, 3) : [];
		const stops = [];
		for (const home of homes) {
			if (!home) continue;
			const anchor = pinAnchorFromSpec(home);
			if (anchor) stops.push({ slug: home.slug, name: home.title, anchor });
		}
		if (opts.immediate || REDUCED_MOTION) {
			const restView = resolveViewId(state.restView) || "city";
			const ctl = createOpeningController({ profile: state.profile, restView, reducedMotion: true });
			state.openingCtl = ctl;
			const target = openingTargetPose(restView);
			ctl.start({ shot: makeOpeningShot(state.profile, target, { restView, stops }), restView, now: now() });
			state.pose = target;
			hideOpeningCard();
			updateOpeningPins();
			updateNearbyPois();
			return { started: false, reason: "immediate" };
		}
		const restView = resolveViewId(state.restView) || "city";
		const target = openingTargetPose(restView);
		const anchor = selectionAnchor(nativeSelection);
		const shotOpts = { restView, stops };
		if (restView === "listing" && anchor) { shotOpts.center = anchor; shotOpts.restTarget = anchor; }
		const shot = makeOpeningShot(state.profile, target, shotOpts);
		const ctl = createOpeningController({ profile: state.profile, restView, reducedMotion: REDUCED_MOTION });
		state.openingCtl = ctl;
		if (state.hidden) ctl.setHidden(true, now());
		const res = ctl.start({ shot, restView, now: now() });
		openingEventsEmit(res.events);
		if (res.pose) state.pose = clampPose(res.pose);
		state.heldView = null;
		updateNearbyPois();
		updateAreaPin();
		updateOpeningCard();
		requestRender();
		return { started: !!res.active, durationS: shot.durationS, restView, stopCount: stops.length };
	}
	function updateOpening(t) {
		const ctl = state.openingCtl;
		if (!ctl || !state.view) return;
		if (!ctl.isActive()) { hideOpeningCard(); return; }
		const res = ctl.frame({
			now: t, hidden: !!state.hidden,
			priorityReady: prioritySceneryReady(),
			stalled: !!state.stalled,
			failedPriority: !!state.failedPriority,
			reducedMotion: REDUCED_MOTION,
		});
		openingEventsEmit(res.events);
		if (res.pose) state.pose = clampPose(res.pose);
		if (res.held) {
			state.heldView = state.restView;
			updateOpeningCard(res.opening);
			updateRetryNotice();
			if (state.failedSectors && state.failedSectors.length) renderLoadError();
			else showToast(state.language === "es" ? "Escenario cargando — se mantiene la vista más amplia" : "Scenery loading — holding the broader view");
			announceMap();
			return;
		}
		if (res.done) {
			const op = ctl.getState(t, state.hidden);
			if (op && op.restView) state.restView = resolveViewId(op.restView) || state.restView;
			hideOpeningCard();
			markActiveView(state.restView);
			ev("view-change", { view: state.restView, mode: "opening-end" });
			populateDashboard();
			announceMap();
			syncAmbient();
			return;
		}
		updateOpeningCard(res.opening || ctl.getState(t, state.hidden));
		if (res.waiting) {
			updateRetryNotice();
			return;
		}
	}
	function redirectOpening(viewId, targetPose, durationS) {
		const ctl = state.openingCtl;
		if (!ctl || !ctl.isActive()) return false;
		const res = ctl.redirect({ now: now(), targetPose, targetView: viewId, durationS: durationS || 3.6 });
		if (!res.redirected) return false;
		state.restView = resolveViewId(viewId) || state.restView;
		state.heldView = null;
		if (res.pose) state.pose = clampPose(res.pose);
		hideOpeningCard();
		requestRender();
		return true;
	}
	function openingStateNow(t) {
		const ctl = state.openingCtl;
		if (!ctl) return null;
		const o = ctl.getState(t != null ? t : now(), state.hidden);
		return {
			active: o.active, phase: o.phase, elapsedS: o.elapsedS, durationS: o.durationS, progress: o.progress,
			waitingForScenery: o.waitingForScenery, held: o.held, heldReason: o.heldReason,
			interruptedBy: o.interruptedBy, pinProgress: o.pinProgress, pinsVisible: o.pinsVisible,
			restView: o.restView, redirects: o.redirects, paused: o.paused, reducedMotion: o.reducedMotion,
			holdIndex: o.holdIndex, holdSlug: o.holdSlug, holdProgress: o.holdProgress, stopCount: o.stopCount,
			preRoll: !!o.preRoll, preRollReason: o.preRollReason || null, preRollElapsedS: o.preRollElapsedS || 0, holdCapS: o.holdCapS || 0,
		};
	}
`;

function transformRuntime(src) {
	const importEnd = 'import { createLayer as createRoofLifeLayer } from "./roof-life.mjs";\n';
	const importIdx = src.indexOf(importEnd);
	if (importIdx < 0) fail("main.mjs import block end not found");
	let imports = src.slice(0, importIdx + importEnd.length);
	imports = imports.replace('} from "./locations.mjs";', "\tmakeOpeningShot, makeRedirectPath, createOpeningController, openingPinRise, projectWorldToScreen,\n} from \"./locations.mjs\";");
	let body = src.slice(importIdx + importEnd.length);

	const bootCall = "\nboot().catch((err) => {";
	const bootIdx = body.lastIndexOf(bootCall);
	if (bootIdx < 0) fail("main.mjs boot().catch block not found");
	const catchBlock = body.slice(bootIdx + 1);
	body = body.slice(0, bootIdx);
	if (!catchBlock.trim().endsWith("});")) fail("main.mjs boot catch terminator not found");
	let catchFn = catchBlock
		.replace(/^boot\(\)\.catch\(\(err\) => \{/, "function handleBootFailure(err) {\n\tif (destroyed) return;")
		.replace(/\}\);\s*$/, "}\n");
	catchFn = replaceOnce(
		catchFn,
		`\ttry {\n\t\tconst t = $("#toast");\n\t\tif (t) { t.textContent = "Map unavailable — property details and selection remain usable."; t.classList.add("show"); }\n\t} catch (_) {}\n\ttry { if (!window.atlasCity) window.atlasCity = buildApi(); } catch (_) {}\n\tif (state.snapshot) { try { populateDashboard(); } catch (_) {} }`,
		`\ttry { const t = $("#toast"); if (t) t.classList.remove("show"); } catch (_) {}`,
		"boot failure native fallback (no frozen toast/snapshot)",
	);

	body = replaceOnce(
		body,
		`function ev(type, info = {}) {\n\tconst e = { t: Math.round(now() * 10) / 10, type, ...info };\n\tstate.events.push(e);\n\tif (state.events.length > 600) state.events.splice(0, state.events.length - 600);\n}`,
		`function ev(type, info = {}) {\n\tconst e = { t: Math.round(now() * 10) / 10, type, ...info };\n\tstate.events.push(e);\n\tif (state.events.length > 600) state.events.splice(0, state.events.length - 600);\n\tif (typeof emitEvent === "function") { try { emitEvent(e); } catch (_) {} }\n}`,
		"ev event forwarding",
	);

	body = replaceRegion(
		body,
		"\nfunction populateDashboard() {",
		"\nfunction updateNavUI() {",
		`
function populateDashboard() {
	const C = COPY[state.language];
	const lang = state.language;
	const vr = $("#viewRow");
	if (vr) {
		if (!vr.querySelector("[data-view]")) {
			for (const id of VIEW_ORDER) {
				const b = document.createElement("button");
				b.type = "button"; b.dataset.view = id; b.id = "view-" + id;
				b.textContent = VIEW_DEFS[id].label[lang];
				b.setAttribute("aria-pressed", id === state.activeView ? "true" : "false");
				b.addEventListener("click", () => { suppressAssembly("view-button"); goToView(id); });
				vr.appendChild(b);
			}
		} else {
			vr.querySelectorAll("[data-view]").forEach((b) => {
				const def = VIEW_DEFS[b.dataset.view];
				if (def) b.textContent = def.label[lang];
				b.setAttribute("aria-pressed", b.dataset.view === state.activeView ? "true" : "false");
			});
		}
	}
	const fly = $("#btn-fly");
	if (fly) {
		fly.textContent = state.flight && state.flight.kind === "tour" ? C.flyOn : C.fly;
		fly.setAttribute("aria-pressed", state.flight ? "true" : "false");
	}
	const reset = $("#btn-reset");
	if (reset) reset.textContent = C.reset;
	const bootText = $("#bootText");
	if (bootText) bootText.textContent = C.boot;
	updateNavUI();
	updateMapToolsCopy();
	updateAreaPinText();
	updateRetryNotice();
}
`,
		"populateDashboard native stub",
	);

	body = replaceRegion(
		body,
		"\nfunction updateAreaPinText() {",
		"\nfunction setFreeView() {",
		`
function updateAreaPinText() {
	const C = COPY[state.language];
	const k = $("#areaK"), s = $("#areaS"), go = $("#areaGo"), pin = $("#areaPin"), pr = $("#areaP");
	if (!k || !s) return;
	const es = state.language === "es";
	let title, sub, price = "";
	if (nativeSelection) {
		// The popup names the listing the page selected, its starting price when one exists, then
		// the honest precision line: an approximate area, never a rooftop point.
		const area = nativeSelection.areaLabel && nativeSelection.areaLabel !== nativeSelection.name ? nativeSelection.areaLabel : "";
		title = nativeSelection.name || nativeSelection.areaLabel || (es ? "Área aproximada" : "Approximate area");
		price = nativeSelection.priceLabel || "";
		sub = (es ? "Área aproximada" : "Approximate area") + (area ? " · " + area : "") + " — " + (nativeSelection.precisionNote || C.areaS);
	} else if (state.activeArea) {
		const nm = state.activeArea.name[state.language] || state.activeArea.name.en;
		title = C.areaK(nm);
		sub = C.areaS;
	} else return;
	k.textContent = title;
	s.textContent = sub;
	if (pr) { pr.textContent = price; pr.hidden = !price; }
	const apx = $("#areaApx");
	if (apx) apx.textContent = es ? "Área aproximada" : "Approximate area";
	const goLabel = nativeSelection && nativeSelection.slug ? (es ? "Ver datos →" : "View data →") : "";
	if (go) { go.textContent = goLabel; go.hidden = !goLabel; }
	if (pin) {
		pin.classList.remove("is-action");
		pin.removeAttribute("tabindex");
		pin.setAttribute("role", "group");
		pin.setAttribute("aria-label", title + (price ? " · " + price : "") + " · " + sub);
	}
}
`,
		"updateAreaPinText native selection",
	);

	body = replaceRegion(
		body,
		"\nfunction updateAreaPin() {",
		"\nfunction markActiveView(id) {",
		`
function updateAreaPin() {
	const pin = $("#areaPin");
	if (state.openingCtl && state.openingCtl.isActive()) {
		if (pin) pin.style.opacity = "0";
		updateOpeningPins();
		updateNearbyPois();
		reportSelectedPin(null);
		return;
	}
	updateOpeningPins();
	if (!pin) { updateNearbyPois(); return; }
	const anchor = selectionAnchor(nativeSelection);
	// The selected listing's pin is anchored in world space at its published lat/lng (through the
	// manifest's origin and metres-per-degree) and re-projected every frame. It never follows the
	// camera or the screen centre, is never culled by distance (it is a DOM overlay with a fixed
	// screen size, drawn above buildings and canopy), and stays at every view, zoom and tour.
	// With no coordinates there is no pin: the world does not guess a location.
	if (!state.pinsVisible || !nativeSelection || !anchor || !state.view) { pin.style.opacity = "0"; reportSelectedPin(null); updateNearbyPois(); return; }
	const canvas = state.view.canvas;
	const rect = canvas.getBoundingClientRect();
	const wa = canvas.clientWidth || rect.width, ha = canvas.clientHeight || rect.height;
	const q = projectGroundPoint(anchor[0], pinAnchorHeight(nativeSelection && nativeSelection.slug ? nativeSelection.slug : ""), anchor[1], wa, ha);
	const margin = 14;
	const inside = !q.behind && q.x >= margin && q.x <= wa - margin && q.y >= margin && q.y <= ha - margin;
	reportSelectedPin({ x: q.x, y: q.y, w: wa, h: ha, behind: q.behind, inside });
	if (!inside) { pin.style.opacity = "0"; updateNearbyPois(); return; }
	pin.style.transform = "translate3d(" + q.x.toFixed(1) + "px, " + q.y.toFixed(1) + "px, 0)";
	pin.style.opacity = "1";
	// The full card belongs to the listing level; at wider views the pin keeps its ring, halo and name.
	pin.classList.toggle("is-compact", state.activeView !== "listing");
	pin.classList.toggle("flip", q.x > wa - (state.profile === "phone" ? 180 : 260));
	// POIs are placed after the pin transform/opacity update, so the selected marker/ring is a
	// current-frame obstacle rather than last-frame geometry.
	updateNearbyPois();
}
`,
		"updateAreaPin native selection",
	);

	// Asset URL rebasing / remove frozen snapshot fetch.
	body = replaceOnce(body, `fetch("./sectors.json"`, `fetch(ASSET_BASE + "sectors.json"`, "sectors.json asset URL");
	body = replaceOnce(
		body,
		`\tconst snapP = fetch("./snapshot.json", { cache: "default" }).then((r) => { if (!r.ok) throw new Error("snapshot HTTP " + r.status); return r.json(); }).then((s) => { state.snapshot = s; state.metrics.usableAt = now(); populateDashboard(); ev("snapshot-ready", { generatedUtc: s.generatedUtc, ms: Math.round(now()) }); return s; }).catch((err) => { ev("snapshot-error", { error: String((err && err.message) || err) }); return null; });\n`,
		"",
		"remove frozen snapshot fetch",
	);
	body = replaceOnce(body, `fetch("./sea.json"`, `fetch(ASSET_BASE + "sea.json"`, "sea.json asset URL");
	body = replaceOnce(body, `fetchBuffer("./shared/kit.bin")`, `fetchBuffer(ASSET_BASE + "shared/kit.bin")`, "kit.bin asset URL");
	body = replaceOnce(body, `texLoader.loadAsync("./shared/textures/leaves.webp")`, `texLoader.loadAsync(ASSET_BASE + "shared/textures/leaves.webp")`, "leaves asset URL");
	body = replaceOnce(body, `texLoader.loadAsync("./shared/coast-field.webp")`, `texLoader.loadAsync(ASSET_BASE + "shared/coast-field.webp")`, "coast field asset URL");
	body = replaceOnce(body, "load(`./assets/sky/${file}`", "load(`${ASSET_BASE}assets/sky/${file}`", "sky asset URL");
	body = replaceOnce(body, `url: "./" + meta.url`, `url: ASSET_BASE + meta.url`, "sector worker asset URL");
	body = replaceOnce(body, "url: `./fallback/sector_${sec.key}.webp`", "url: `${ASSET_BASE}fallback/sector_${sec.key}.webp`", "fallback asset URL");
	body = replaceOnceAll(body, `state.roofKit.setManifest(manifest, "./")`, `state.roofKit.setManifest(manifest, ASSET_BASE)`, "roof manifest asset base", 2);


	body = replaceOnce(
		body,
		`\tupdateAreaPin();\n\tupdateCompass();\n}`,
		`\tupdateAreaPin();\n\tupdateCompass();\n\tif (frameHook) frameHook();\n}`,
		"applyPose frame hook",
	);
	// W3 opening flight runtime patches (source main.mjs).
	body = replaceOnce(
		body,
		`function updateAnimations(t) {\n\t// flight or view transition`,
		`function updateAnimations(t) {\n\tupdateOpening(t);\n\t// flight or view transition`,
		"updateAnimations opening",
	);
	body = replaceOnce(
		body,
		`function needsMore(nowMs) {\n\tif (state.flight || state.transition || state.inertia) return true;`,
		`function needsMore(nowMs) {\n\tif (state.openingCtl && state.openingCtl.isActive() && !state.openingCtl.isWaiting()) return true;\n\tif (state.flight || state.transition || state.inertia) return true;`,
		"needsMore opening",
	);
	body = replaceOnce(
		body,
		`function beginInteraction(kind) {\n\tstate.metrics.inputEvents++;\n\tstate.lastInputAt = now();\n\tif (state.flight) {`,
		`function beginInteraction(kind) {\n\tstate.metrics.inputEvents++;\n\tstate.lastInputAt = now();\n\tif (state.openingCtl && state.openingCtl.isActive()) stopOpening(kind);\n\tif (state.flight) {`,
		"beginInteraction opening interrupt",
	);
	body = replaceOnce(
		body,
		`function goToView(id, opts = {}) {\n\tid = resolveViewId(id) || "city";\n\tstate.metrics.viewRequests++;\n\tstate.activeArea = VIEW_DEFS[id].area;\n\tupdateAreaPinText();`,
		`function goToView(id, opts = {}) {\n\tid = resolveViewId(id) || "city";\n\tstate.metrics.viewRequests++;\n\tstate.activeArea = VIEW_DEFS[id].area;\n\tupdateAreaPinText();\n\tif (state.openingCtl && state.openingCtl.isActive() && state.view) {\n\t\tconst opTarget = openingTargetPose(id);\n\t\tif (opts.immediate || REDUCED_MOTION || ASSEMBLY_DISABLED) {\n\t\t\tstopOpening("view-immediate", { free: false, applyPose: false });\n\t\t} else {\n\t\t\tsuppressAssembly("view-redirect");\n\t\t\tstate.heldView = null;\n\t\t\tconst opDist = poseDistance(state.pose, opTarget);\n\t\t\tconst opDur = Math.max(2.2, Math.min(4.0, 1.5 + opDist / 3200));\n\t\t\tredirectOpening(id, opTarget, opDur);\n\t\t\tev("view-change", { view: id, mode: "opening-redirect", plannedDurationS: Math.round(opDur * 100) / 100 });\n\t\t\tannounceMap();\n\t\t\treturn { view: id, mode: "opening-redirect", durationS: opDur };\n\t\t}\n\t}`,
		"goToView opening redirect",
	);
	// A selected listing's pin must stay in view at every zoom: view presets are fixed poses, so when
	// the selection's ground point would fall outside the preset's frame, the same preset (altitude,
	// heading, pitch) is re-centred on the selection instead.
	body = replaceOnce(
		body,
		`\tconst target = poseForView(id, state.profile);\n\tif (!state.view) {\n\t\tstate.pose = target; markActiveView(id);\n\t\tev("view-change", { view: id, mode: "fallback-no-webgl" });`,
		`\tconst target = framePresetOnSelection(poseForView(id, state.profile), id);\n\tif (!state.view) {\n\t\tstate.pose = target; markActiveView(id);\n\t\tev("view-change", { view: id, mode: "fallback-no-webgl" });`,
		"goToView frame on selection",
	);
	body = replaceOnce(
		body,
		`function resetView() {\n\tif (state.view && !prioritySceneryReady()) return holdBroaderView(state.restView, "reset-held");\n\tstopOngoingForTransition();`,
		`function resetView() {\n\tif (state.openingCtl && state.openingCtl.isActive()) stopOpening("reset", { free: false, applyPose: false });\n\tif (state.view && !prioritySceneryReady()) return holdBroaderView(state.restView, "reset-held");\n\tstopOngoingForTransition();`,
		"resetView opening stop",
	);
	body = replaceOnce(
		body,
		`\tbeginInteraction("tour-request");\n\tconst restPose = poseForView("city", state.profile);`,
		`\tif (state.openingCtl && state.openingCtl.isActive()) stopOpening("tour", { free: false, applyPose: false });\n\tbeginInteraction("tour-request");\n\tconst restPose = poseForView("city", state.profile);`,
		"toggleTour opening stop",
	);
	body = replaceOnce(
		body,
		`\tdocument.addEventListener("visibilitychange", () => {\n\t\tstate.hidden = !!document.hidden;\n\t\tev("visibility", { hidden: state.hidden });\n\t\tif (state.hidden) {\n\t\t\tif (state.loop.running) cancelAnimationFrame(state.loop.rafId);\n\t\t\tstate.loop.running = false; state.loop.rafId = 0;\n\t\t\tstopAmbient("hidden");\n\t\t\tstate.world.lastSimUpdateAt = null;\n\t\t} else { requestRender(); }\n\t});`,
		`\tdocument.addEventListener("visibilitychange", () => {\n\t\tstate.hidden = !!document.hidden;\n\t\tev("visibility", { hidden: state.hidden });\n\t\tconst visNow = now();\n\t\tif (state.hidden) {\n\t\t\tstate.hiddenAt = visNow;\n\t\t\tif (state.openingCtl) state.openingCtl.setHidden(true, visNow);\n\t\t\tif (state.loop.running) cancelAnimationFrame(state.loop.rafId);\n\t\t\tstate.loop.running = false; state.loop.rafId = 0;\n\t\t\tstopAmbient("hidden");\n\t\t\tstate.world.lastSimUpdateAt = null;\n\t\t} else {\n\t\t\tconst hiddenDelta = state.hiddenAt != null ? Math.max(0, visNow - state.hiddenAt) : 0;\n\t\t\tstate.hiddenAt = null;\n\t\t\tif (state.openingCtl) state.openingCtl.setHidden(false, visNow);\n\t\t\tif (state.flight && hiddenDelta) state.flight.startAt += hiddenDelta;\n\t\t\tif (state.transition && hiddenDelta) state.transition.startAt += hiddenDelta;\n\t\t\trequestRender();\n\t\t}\n\t});`,
		"visibility pause/resume opening",
	);
	body = replaceOnce(
		body,
		`function renderFrame(t) {\n\tconst v = state.view;\n\tif (!v || state.contextLost) return;`,
		`function renderFrame(t) {\n\tconst v = state.view;\n\tif (!v || state.contextLost || state.hidden) return;`,
		"renderFrame hidden guard",
	);
	body = replaceOnce(
		body,
		`\t\t\t\tflight: state.flight ? { kind: state.flight.kind, elapsedS: Math.round((now() - state.flight.startAt) / 10) / 100, durationS: state.flight.path.durationS } : null,`,
		`\t\t\t\tflight: state.flight ? { kind: state.flight.kind, elapsedS: Math.round((now() - state.flight.startAt) / 10) / 100, durationS: state.flight.path.durationS } : null,\n\t\t\t\topening: openingStateNow(now()),`,
		"api getState opening",
	);

	// Boot: remove frozen dashboard language/property handlers.
	body = replaceOnce(
		body,
		`\t$("#lang-en").addEventListener("click", () => { state.language = "en"; populateDashboard(); ev("language-change", { language: "en" }); });\n\t$("#lang-es").addEventListener("click", () => { state.language = "es"; populateDashboard(); ev("language-change", { language: "es" }); });\n\t$("#subjView").addEventListener("click", (e) => { e.preventDefault(); showToast(state.language === "es" ? "Vista previa: la página de la propiedad no está conectada en esta prueba." : "Preview only — the property page is not connected in this proof."); });\n`,
		"",
		"remove frozen dashboard boot handlers",
	);

	// Boot: initial view + optional restored camera/selection.
	body = replaceOnce(
		body,
		`\tconst rp = restPoseFor(state.profile);\n\tstate.restView = rp.view; state.pose = rp.pose; state.activeView = rp.view; state.level = VIEW_DEFS[rp.view].level; state.activeArea = VIEW_DEFS[rp.view].area;\n`,
		`\tconst rp = restPoseFor(state.profile, location.search);\n\tconst seedCam = env && env.initialCamera && typeof env.initialCamera === "object" ? env.initialCamera : null;\n\tconst seedRest = seedCam ? resolveViewId(seedCam.restView) : null;\n\tconst seedActive = seedCam ? (seedCam.free ? null : resolveViewId(seedCam.activeView)) : null;\n\tstate.restView = seedRest || rp.view;\n\tstate.pose = seedCam && seedCam.pose ? clampPose(seedCam.pose) : rp.pose;\n\tstate.activeView = seedCam ? seedActive : rp.view;\n\tstate.level = state.activeView && VIEW_DEFS[state.activeView] ? VIEW_DEFS[state.activeView].level : VIEW_DEFS[state.restView].level;\n\tstate.activeArea = (state.activeView && VIEW_DEFS[state.activeView] && VIEW_DEFS[state.activeView].area) || VIEW_DEFS[state.restView].area;\n`,
		"boot seeded camera/restore",
	);

	// Boot: media query listener cleanup.
	body = replaceOnce(
		body,
		`\t\tif (REDUCED_MOTION_QUERY.addEventListener) REDUCED_MOTION_QUERY.addEventListener("change", onRM);\n\t\telse if (REDUCED_MOTION_QUERY.addListener) REDUCED_MOTION_QUERY.addListener(onRM);\n`,
		`\t\tif (REDUCED_MOTION_QUERY.addEventListener) {\n\t\t\tREDUCED_MOTION_QUERY.addEventListener("change", onRM);\n\t\t\tnativeCleanups.push(() => { try { REDUCED_MOTION_QUERY.removeEventListener("change", onRM); } catch (_) {} });\n\t\t} else if (REDUCED_MOTION_QUERY.addListener) {\n\t\t\tREDUCED_MOTION_QUERY.addListener(onRM);\n\t\t\tnativeCleanups.push(() => { try { REDUCED_MOTION_QUERY.removeListener(onRM); } catch (_) {} });\n\t\t}\n`,
		"media query listener cleanup",
	);

	// Boot: destroy guard after shared loads; initial selection after manifest.
	body = replaceOnce(
		body,
		`\tconst [manifest, seaJson, , leaves, field] = await Promise.all([manifestP, seaP, kitP, leavesP, fieldP]);\n\tstate.manifest = manifest;\n\tstate.seaJson = seaJson;\n`,
		`\tconst [manifest, seaJson, , leaves, field] = await Promise.all([manifestP, seaP, kitP, leavesP, fieldP]);\n\tif (destroyed) { try { leaves.dispose(); field.dispose(); } catch (_) {} return; }\n\tstate.manifest = manifest;\n\tstate.seaJson = seaJson;\n\tif (env && env.initialSelection) applyNativeSelection(env.initialSelection, { silent: true });\n\telse if (nativeSelection) applyNativeSelection(nativeSelection, { silent: true });\n`,
		"boot destroy guard and manifest selection",
	);
	body = replaceOnce(
		body,
		`\t// create scene with first-paint sky/sea/horizon\n\tcreateView(field, manifest.shared.coastField, leaves, seaJson);\n`,
		`\t// create scene with first-paint sky/sea/horizon\n\tif (destroyed) return;\n\tcreateView(field, manifest.shared.coastField, leaves, seaJson);\n`,
		"boot destroy guard before createView",
	);
	body = replaceOnce(
		body,
		`\tsetupSections();\n\tinitWorker();\n\tpumpLoad();\n\t// first paint (sky + sea + horizon)\n\trenderFrame(now());`,
		`\tsetupSections();\n\tinitWorker();\n\tpumpLoad();\n\tinitOpeningPins();\n\tinitOpeningInputGuards();\n\tstartOpeningFlight({ hasSeedCamera: !!seedCam });\n\t// first paint (sky + sea + horizon)\n\tif (!state.hidden) renderFrame(now());`,
		"boot opening start and hidden first-frame guard",
	);
	body = replaceOnce(
		body,
		`\t\tstate.metrics.contextLostCount++;\n\t\tif (state.loop.running) cancelAnimationFrame(state.loop.rafId);\n\t\tstate.loop.running = false; state.loop.rafId = 0;\n\t\tstate.transition = null; state.flight = null; state.inertia = null; state.drag = null; state.pinch = null;`,
		`\t\tstate.metrics.contextLostCount++;\n\t\tif (state.openingCtl && state.openingCtl.isActive()) { try { const r = state.openingCtl.interrupt({ now: now(), reason: "context-lost" }); openingEventsEmit(r.events); } catch (_) {} state.openingCtl = null; }\n\t\tif (state.loop.running) cancelAnimationFrame(state.loop.rafId);\n\t\tstate.loop.running = false; state.loop.rafId = 0;\n\t\tstate.transition = null; state.flight = null; state.inertia = null; state.drag = null; state.pinch = null;`,
		"context loss opening interrupt",
	);
	body = replaceOnce(
		body,
		`\tstate.contextLost = false;\n\tif (state.worker) { try { state.worker.terminate(); } catch (_) {} state.worker = null; }\n\tstate.pending.clear();`,
		`\tstate.contextLost = false;\n\tstate.revision = (state.revision || 0) + 1;\n\tstate.openingCtl = null;\n\tstate.heldView = null;\n\tif (state.worker) { try { state.worker.terminate(); } catch (_) {} state.worker = null; }\n\tstate.pending.clear();`,
		"restore revision and no opening replay",
	);
	body = replaceOnce(
		body,
		`\t\tconst p = state.pending.get(msg.requestId);\n\t\tif (!p) return;`,
		`\t\tconst p = state.pending.get(msg.requestId);\n\t\tif (!p || (p.revision || 0) !== (state.revision || 0)) return;`,
		"worker stale response revision guard",
	);
	body = replaceOnce(
		body,
		`\t\tstate.pending.set(requestId, { resolve, reject });`,
		`\t\tstate.pending.set(requestId, { resolve, reject, revision: state.revision || 0 });`,
		"worker request revision tag",
	);
	body = replaceOnce(
		body,
		`\t\t\tif (REDUCED_MOTION) suppressAssembly("reduced-motion");\n\t\t\tev("reduced-motion-change", { reduced: REDUCED_MOTION });`,
		`\t\t\tif (REDUCED_MOTION) suppressAssembly("reduced-motion");\n\t\t\tif (state.openingCtl) {\n\t\t\t\tstate.openingCtl.setReducedMotion(REDUCED_MOTION);\n\t\t\t\tif (REDUCED_MOTION && state.openingCtl.isActive()) {\n\t\t\t\t\tconst rr = state.openingCtl.snapToRest({ now: now(), reason: "reduced-motion" });\n\t\t\t\t\tif (rr.pose) state.pose = clampPose(rr.pose);\n\t\t\t\t\tconst rv = resolveViewId(rr.opening && rr.opening.restView) || state.restView;\n\t\t\t\t\tmarkActiveView(rv);\n\t\t\t\t\tpopulateDashboard();\n\t\t\t\t\topeningEventsEmit(rr.events);\n\t\t\t\t\tupdateAreaPin();\n\t\t\t\t\tapplyPose();\n\t\t\t\t}\n\t\t\t}\n\t\t\tev("reduced-motion-change", { reduced: REDUCED_MOTION });`,
		"reduced motion opening snap",
	);

	// Keyboard only when focus is inside the component (or focus is on its root/canvas).
	body = replaceOnce(
		body,
		`function bindKeyboard() {\n\twindow.addEventListener("keydown", (e) => {\n\t\tif (e.defaultPrevented) return;`,
		`function bindKeyboard() {\n\twindow.addEventListener("keydown", (e) => {\n\t\tif (e.defaultPrevented) return;\n\t\tconst activeEl = realDoc ? realDoc.activeElement : null;\n\t\tconst tgtNode = e.target && typeof e.target === "object" && typeof e.target.nodeType === "number" ? e.target : null;\n\t\tif (!(tgtNode && root.contains(tgtNode)) && !(activeEl && (activeEl === root || root.contains(activeEl)))) return;`,
		"keyboard focus scope guard",
	);
	body = replaceOnce(
		body,
		`\tcanvas.addEventListener("pointerdown", (e) => {\n\t\tlet mode = "pan";`,
		`\tcanvas.addEventListener("pointerdown", (e) => {\n\t\tif (state.openingCtl && state.openingCtl.isActive()) stopOpening("pointer");\n\t\tlet mode = "pan";`,
		"pointerdown opening guard before pointer filtering",
	);

	// Native UI copy + legacy dashboard branches stripped from the active path.
	body = replaceOnce(
		body,
		`canvas.setAttribute("aria-label", state.language === "es" ? "Miniatura aérea de Tulum con mar y panel de Costa Atlas" : "Tulum whole-city aerial miniature with sea and Costa Atlas dashboard");`,
		`canvas.setAttribute("aria-label", state.language === "es" ? "Miniatura aérea de Tulum con mar y costa" : "Tulum whole-city aerial miniature with sea and coast");`,
		"native canvas aria label",
	);
	body = replaceOnce(
		body,
		`\tif (status) status.textContent = av && C.levelStatus[av] ? C.levelStatus[av] : C.levelStatus.free;`,
		`\tif (status) status.textContent = nativeLevelStatus(av, C);`,
		"level status names the selected listing",
	);
	body = replaceOnce(
		body,
		`\tif (state.snapshot) populateDashboard(); else updateNavUI();`,
		`\tupdateNavUI();`,
		"markActiveView no snapshot branch",
	);
	body = replaceOnce(
		body,
		`\t\t\tif (b.addEventListener) { b.addEventListener("levelchange", () => read("levelchange")); b.addEventListener("chargingchange", () => read("chargingchange")); }`,
		`\t\t\tif (b.addEventListener) { const onLevel = () => read("levelchange"), onCharging = () => read("chargingchange"); b.addEventListener("levelchange", onLevel); b.addEventListener("chargingchange", onCharging); nativeCleanups.push(() => { try { b.removeEventListener("levelchange", onLevel); b.removeEventListener("chargingchange", onCharging); } catch (_) {} }); }`,
		"battery listener cleanup",
	);

	// API additions for native component.
	body = replaceOnce(
		body,
		`\t\tgetArea() { return state.activeArea ? { name: state.activeArea.name[state.language], anchor: state.activeArea.anchor.slice(), precision: "approximate-area-only", label: $("#areaS") ? $("#areaS").textContent : "" } : null; },`,
		`\t\tgetArea() { if (nativeSelection) { const anchor = selectionAnchor(nativeSelection); return { id: nativeSelection.id, slug: nativeSelection.slug, name: nativeSelection.name, areaLabel: nativeSelection.areaLabel, anchor: anchor ? anchor.slice() : null, precision: "approximate-area-only", label: $("#areaS") ? $("#areaS").textContent : "" }; } return state.activeArea ? { name: state.activeArea.name[state.language], anchor: state.activeArea.anchor.slice(), precision: "approximate-area-only", label: $("#areaS") ? $("#areaS").textContent : "" } : null; },`,
		"api getArea native selection",
	);
	body = replaceOnce(
		body,
		`\t\tdebug: { state,`,
		`\t\tprojectGround(x, z, y) { if (!state.view) return null; const c = state.view.canvas; return projectGroundPoint(Number(x), Number.isFinite(Number(y)) ? Number(y) : 0.5, Number(z), c.clientWidth, c.clientHeight); },\n\t\tcoordinateFrame() { const f = state.manifest && state.manifest.coordinateFrame; return f ? JSON.parse(JSON.stringify(f)) : null; },\n\t\tpinScreen(slug) { return pinScreenFor(slug); },\n\t\tprojection() { return projectionFor(); },\n\t\tsetPickedPins(entries) { return setPickedPinOrders(entries); },\n\t\tsetNativeSelection(sel, opts) { return applyNativeSelection(sel, opts || {}); },\n\t\tfocusNativeSelection(sel, opts) { return focusNativeSelection(sel, opts || {}); },\n\t\tnativeSelection() { return selectionSummary(); },\n\t\trestoreCamera(cam) { return applyNativeCamera(cam); },\n\t\tgetCamera() { return captureNativeCamera(); },\n\t\tresizeView() { handleResize("api"); return { width: state.view ? state.view.canvas.clientWidth : null, height: state.view ? state.view.canvas.clientHeight : null }; },\n\t\tskipOpening() { const c = state.openingCtl; if (c && c.isActive()) { suppressAssembly("skip-opening"); const r = c.snapToRest({ now: now(), reason: "skip" }); if (r.pose) state.pose = clampPose(r.pose); const rv = resolveViewId(r.opening && r.opening.restView) || state.restView; state.restView = rv; openingEventsEmit(r.events); markActiveView(rv); applyPose(); updateAreaPin(); requestRender(); } return api.getState(); },\n\t\treplayOpening(opts) { startOpeningFlight(Object.assign({ force: true, immediate: !!(opts && opts.immediate) }, opts || {})); return api.getState(); },\n\t\tgetOpening() { return openingStateNow(now()); },\n\t\tdebug: { state,`,
		"api native methods",
	);

	const moduleBody = `${imports}
export function worldAnchorFromLngLat(lng, lat, frame) {
	if (!Number.isFinite(lng) || !Number.isFinite(lat) || !frame || !frame.originLonLat || !frame.mPerDeg) return null;
	// The frame's z axis is SOUTH (sectors.json coordinateFrame.axes), so northing is negative z.
	return [(lng - frame.originLonLat[0]) * frame.mPerDeg.m_lon, -(lat - frame.originLonLat[1]) * frame.mPerDeg.m_lat];
}

export function createWorldRuntime(env = {}) {
${PRELUDE}${body}
${catchFn}
${NATIVE_HELPERS}
${OPENING_NATIVE}
	function destroyRuntime() {
		if (destroyed) return;
		destroyed = true;
		try { disposeRuntime("destroy"); } catch (_) {}
		for (const fn of nativeCleanups.splice(0)) { try { fn(); } catch (_) {} }
		for (const { target, type, fn, opts } of tracked.listeners.splice(0)) { try { target.removeEventListener(type, fn, opts); } catch (_) {} }
		for (const controller of tracked.fetches) { try { controller.abort(); } catch (_) {} }
		tracked.fetches.clear();
		for (const id of tracked.timers) { try { globalThis.clearTimeout(id); } catch (_) {} }
		tracked.timers.clear();
		for (const id of tracked.intervals) { try { globalThis.clearInterval(id); } catch (_) {} }
		tracked.intervals.clear();
		for (const id of tracked.rafs) { try { globalThis.cancelAnimationFrame(id); } catch (_) {} }
		tracked.rafs.clear();
		for (const observer of tracked.observers) { try { observer.disconnect(); } catch (_) {} }
		tracked.observers.clear();
		for (const worker of tracked.workers) { try { worker.terminate(); } catch (_) {} }
		tracked.workers.clear();
		exposedApi = null;
	}
	return {
		start() { return startRuntimeBoot(); },
		destroy() { destroyRuntime(); },
		get api() { return exposedApi; },
		getState() { return exposedApi ? exposedApi.getState() : null; },
		getEvents() { return state.events.slice(); },
		isDestroyed() { return destroyed; },
	};
}
`;
	return moduleBody;
}


/* ------------------------------------------------------------------ city realism transforms */
// Applied on the built feat/first-light runtime and vendor base code files. Every anchor is
// exact and unique; build.mjs fails loudly if the base source no longer matches.
function transformCityRuntime(src) {
	let out = src;
	out = replaceOnce(
		out,
		" * Listing uses approximate-area labelling only (never a verified rooftop pin).\n */\nimport * as THREE from \"./three.module.min.js\";\nimport { createRoofKit } from \"./roof/roof-runtime.mjs\";\nimport {\n\tCLAMP, FOV_DEG, VIEW_DEFS, VIEW_ORDER, clampPose, clampReport, makePath, makeTour,\n",
		" * Listing uses approximate-area labelling only (never a verified rooftop pin).\n */\nimport * as THREE from \"./three.module.min.js\";\nimport { updateRoofClutter, disposeRoofClutter } from \"./roofs/roofs-layer.mjs\"; /* ROOF-CLUTTER:import */\nimport { installCanopyCityLayer } from \"./canopy/canopy-city-layer.mjs\"; /* CANOPY-CITY-LAYER: sector-registered canopy */\nimport { updateArchitectureCells } from \"./architecture/architecture-layer.mjs\"; /* ARCHITECTURE:import */\nimport { updateFrontagesCells } from \"./frontages/frontages-layer.mjs\"; /* FRONTAGES:import */\nimport { createRoofKit } from \"./roof/roof-runtime.mjs\";\nimport {\n\tCLAMP, FOV_DEG, VIEW_DEFS, VIEW_ORDER, clampPose, clampReport, makePath, makeTour,\n",
		"city realism runtime hunk 0",
	);
	out = replaceOnce(
		out,
		"import { createLayer as createMarineLifeLayer } from \"./marine-life.mjs\";\nimport { createLayer as createCityLightsLayer } from \"./city-lights.mjs\";\nimport { createLayer as createRoofLifeLayer } from \"./roof-life.mjs\";\n\nexport function worldAnchorFromLngLat(lng, lat, frame) {\n\tif (!Number.isFinite(lng) || !Number.isFinite(lat) || !frame || !frame.originLonLat || !frame.mPerDeg) return null;\n",
		"import { createLayer as createMarineLifeLayer } from \"./marine-life.mjs\";\nimport { createLayer as createCityLightsLayer } from \"./city-lights.mjs\";\nimport { createLayer as createRoofLifeLayer } from \"./roof-life.mjs\";\nimport { createCityCoastLayer } from \"./coast/coast-city-layer.mjs\"; /* COAST-CITY:import */\nimport { createCityPeopleLayer, setCityPeopleEnabled } from \"./people/people-layer.mjs\"; /* PEOPLE-CITY:import */\nimport { createCityVehiclesLayer, setCityVehiclesEnabled } from \"./vehicles/vehicles-layer.mjs\"; /* VEHICLES-CITY:import */\nimport \"./streets-layer.mjs\"; /* streets-city-layer */\nimport \"./yards/yards-layer.mjs\"; /* yards-city-layer */\nimport { attachSectorLayers as _atlasAttachSectorLayers, detachSectorLayer as _atlasDetachSectorLayer, detachAllSectorLayers as _atlasDetachAllSectorLayers, registerSectorLayer as _atlasRegisterSectorLayer, sectorLayerEvents as _atlasSectorLayerEvents, sectorLayerState as _atlasSectorLayerState, sectorLayerNeedsYield as _atlasSectorHookNeedsYield, updateSectorLayers as _atlasUpdateSectorLayers, setLayerMaxDistance as _atlasSetLayerMaxDistance } from \"./sector-layers.mjs\"; /* ATLAS-SECTOR-HOOK v2 */\nexport { _atlasRegisterSectorLayer as registerSectorLayer };\nif (typeof globalThis !== \"undefined\") {\n\tglobalThis.registerSectorLayer = _atlasRegisterSectorLayer;\n\tglobalThis.__atlasSectorHook = {\n\t\tregisterSectorLayer: _atlasRegisterSectorLayer,\n\t\tattachSectorLayers: _atlasAttachSectorLayers,\n\t\tdetachSectorLayer: _atlasDetachSectorLayer,\n\t\tdetachAllSectorLayers: _atlasDetachAllSectorLayers,\n\t\tsectorLayerEvents: _atlasSectorLayerEvents,\n\t\tsectorLayerState: _atlasSectorLayerState,\n\t\tupdateSectorLayers: _atlasUpdateSectorLayers,\n\t\tsetLayerMaxDistance: _atlasSetLayerMaxDistance,\n\t\tsectorLayerTaskTimings: _atlasSectorLayerTaskTimings,\n\t};\n}\n\nexport function worldAnchorFromLngLat(lng, lat, frame) {\n\tif (!Number.isFinite(lng) || !Number.isFinite(lat) || !frame || !frame.originLonLat || !frame.mPerDeg) return null;\n",
		"city realism runtime hunk 1",
	);
	out = replaceOnce(
		out,
		"const PROFILE0 = profileForWidth(window.innerWidth);\nconst AMBIENT_FPS_CAP = 30;\nconst AMBIENT_FRAME_MS = Math.ceil(1000 / AMBIENT_FPS_CAP) + 1; // 35 ms slot => guaranteed <= 30 fps\nconst EFFECT_KEYS = [\"water\", \"glints\", \"atmosphere\", \"daynight\", \"windows\", \"boat\", \"colectivo\", \"traffic\", \"boats\", \"wakes\", \"birds\", \"streetlights\", \"rooflife\", \"ambient\", \"cloudshade\", \"wind\", \"surf\"];\n// P2B layer switches (new layers); legacy `boat`/`colectivo` remain as AND-gates for those subsets.\nconst LAYER_KEYS = [\"traffic\", \"boats\", \"wakes\", \"birds\", \"streetlights\", \"rooflife\"];\nfunction hasAnimatedEffect(fx) {\n\tif (!fx) return false;\n\t// streetlights only animate (twinkle) when the night phase is actually on\n\tconst streetNight = !!(fx.streetlights && state.world.light && state.world.light.phase.night > 0.01);\n\treturn !!(fx.water || fx.boat || fx.colectivo || fx.atmosphere || fx.cloudshade || fx.wind || fx.surf || fx.traffic || fx.boats || fx.wakes || fx.birds || streetNight || fx.rooflife);\n",
		"const PROFILE0 = profileForWidth(window.innerWidth);\nconst AMBIENT_FPS_CAP = 30;\nconst AMBIENT_FRAME_MS = Math.ceil(1000 / AMBIENT_FPS_CAP) + 1; // 35 ms slot => guaranteed <= 30 fps\nconst EFFECT_KEYS = [\"water\", \"glints\", \"atmosphere\", \"daynight\", \"windows\", \"boat\", \"colectivo\", \"traffic\", \"boats\", \"wakes\", \"birds\", \"streetlights\", \"rooflife\", \"ambient\", \"cloudshade\", \"wind\", \"surf\", \"people\"];\n// P2B layer switches (new layers); legacy `boat`/`colectivo` remain as AND-gates for those subsets.\nconst LAYER_KEYS = [\"traffic\", \"boats\", \"wakes\", \"birds\", \"streetlights\", \"rooflife\", \"people\"];\nfunction hasAnimatedEffect(fx) {\n\tif (!fx) return false || fx.people;\n\t// streetlights only animate (twinkle) when the night phase is actually on\n\tconst streetNight = !!(fx.streetlights && state.world.light && state.world.light.phase.night > 0.01);\n\treturn !!(fx.water || fx.boat || fx.colectivo || fx.atmosphere || fx.cloudshade || fx.wind || fx.surf || fx.traffic || fx.boats || fx.wakes || fx.birds || streetNight || fx.rooflife);\n",
		"city realism runtime hunk 2",
	);
	out = replaceOnce(
		out,
		"\t\tlife: { boat: null, colectivo: null },\n\t\tbootApplied: false,\n\t},\n\tlayers: { land: null, marine: null, cityLights: null, roofLife: null },\n\tambient: { running: false, timer: 0, rafId: 0, lastScheduleAt: 0, lastFrameAt: 0, pausedReason: \"init\" },\n\tpower: { supported: false, level: null, charging: null, lowPower: false, saveData: false, error: null },\n\tassembly: {\n",
		"\t\tlife: { boat: null, colectivo: null },\n\t\tbootApplied: false,\n\t},\n\tlayers: { land: null, marine: null, cityLights: null, roofLife: null, coast: null },\n\tambient: { running: false, timer: 0, rafId: 0, lastScheduleAt: 0, lastFrameAt: 0, pausedReason: \"init\" },\n\tpower: { supported: false, level: null, charging: null, lowPower: false, saveData: false, error: null },\n\tassembly: {\n",
		"city realism runtime hunk 3",
	);
	out = replaceOnce(
		out,
		"\tuDayNightOn: { value: 1 }, uAtmosphereOn: { value: 1 }, uGlintsOn: { value: 1 }, uWindowsOn: { value: 1 },\n\tuCloudShadeOn: { value: 1 }, uCloudShadeAmt: { value: 1 }, uWindOn: { value: 1 }, uWindStrength: { value: 1 },\n\tuSurfOn: { value: 1 }, uSurfStrength: { value: 1 }, uWaterOn: { value: 1 },\n\tuCoverBBox: { value: new THREE.Vector4(-4800, -6400, 11200, 12800) }, uCoverFade: { value: 0.085 },\n\tuGroundCoastField: { value: null }, uGroundFieldBBox: { value: new THREE.Vector4(-9000, -9000, 25000, 23000) },\n};\n",
		"\tuDayNightOn: { value: 1 }, uAtmosphereOn: { value: 1 }, uGlintsOn: { value: 1 }, uWindowsOn: { value: 1 },\n\tuCloudShadeOn: { value: 1 }, uCloudShadeAmt: { value: 1 }, uWindOn: { value: 1 }, uWindStrength: { value: 1 },\n\tuSurfOn: { value: 1 }, uSurfStrength: { value: 1 }, uWaterOn: { value: 1 },\n\tuDamp: { value: 0 }, uWaveDir: { value: new THREE.Vector2(0.82, 0.57) }, uWaveAmp: { value: 1 }, uBreakerWidth: { value: 1 },\n\tuCoverBBox: { value: new THREE.Vector4(-4800, -6400, 11200, 12800) }, uCoverFade: { value: 0.085 },\n\tuGroundCoastField: { value: null }, uGroundFieldBBox: { value: new THREE.Vector4(-9000, -9000, 25000, 23000) },\n};\n",
		"city realism runtime hunk 4",
	);
	out = replaceOnce(
		out,
		"\treturn new THREE.Vector3(Math.sin(az) * c, Math.sin(el), -Math.cos(az) * c);\n}\nfunction setThreeColor(target, rgb) { target.setRGB(rgb[0], rgb[1], rgb[2], THREE.SRGBColorSpace); return target; }\nfunction computeWorldLight() {\n\tconst fx = state.world.effects;\n\tconst clock = state.world.clock;\n",
		"\treturn new THREE.Vector3(Math.sin(az) * c, Math.sin(el), -Math.cos(az) * c);\n}\nfunction setThreeColor(target, rgb) { target.setRGB(rgb[0], rgb[1], rgb[2], THREE.SRGBColorSpace); return target; }\n/* ATLAS-CONDITIONS */\nconst ATLAS_CONDITIONS = {\"schema\":\"atlas-v4-conditions/1\",\"observedAt\":\"2026-12-22T17:00:00.000Z\",\"source\":{\"provider\":\"fixture\",\"note\":\"Deterministic test conditions for the Atlas preview; not a live observation.\"},\"attribution\":\"Weather data by Open-Meteo.com (CC BY 4.0)\",\"sea\":{\"waveHeightM\":0.25,\"periodS\":8.5,\"directionDeg\":95},\"sky\":{\"cloudCover\":5,\"lowCloud\":0,\"precipMmH\":0,\"visibilityM\":24000},\"wind\":{\"speedMs\":2.2,\"gustMs\":3.4,\"directionDeg\":110}};\nconst ATLAS_CONDITIONS_ATTRIBUTION = \"Weather data by Open-Meteo.com (CC BY 4.0)\";\nfunction _condClamp(x, a, b) { return Math.min(b, Math.max(a, x)); }\nfunction _condSmooth(a, b, x) { const t = _condClamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }\nfunction _condMix(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }\nfunction _condLum(c) { return c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722; }\nfunction _condDesat(c, amt) { const l = _condLum(c); return _condMix(c, [l, l, l], _condClamp(amt, 0, 1)); }\nfunction _condScale(c, k) { return [c[0] * k, c[1] * k, c[2] * k]; }\nfunction _condDirVec(deg) { const r = (Number(deg) || 0) * Math.PI / 180; return [-Math.sin(r), Math.cos(r)]; }\nfunction applyAtlasConditions(p, fx) {\n\tconst U = WORLD_U;\n\tif (!ATLAS_CONDITIONS) {\n\t\tU.uDamp.value = 0; U.uWaveAmp.value = 1; U.uBreakerWidth.value = 1; U.uWaveDir.value.set(0.82, 0.57);\n\t\treturn { applied: false, observedAt: null, attribution: null, values: null };\n\t}\n\tconst C = ATLAS_CONDITIONS, sea = C.sea || {}, sky = C.sky || {}, wind = C.wind || {};\n\tconst waveM = _condClamp(Number.isFinite(sea.waveHeightM) ? sea.waveHeightM : 0.6, 0, 8);\n\tconst periodS = _condClamp(Number.isFinite(sea.periodS) ? sea.periodS : 8, 3, 20);\n\tconst cloudPct = _condClamp(Number.isFinite(sky.cloudCover) ? sky.cloudCover : 0, 0, 100);\n\tconst lowPct = _condClamp(Number.isFinite(sky.lowCloud) ? sky.lowCloud : 0, 0, 100);\n\tconst precip = _condClamp(Number.isFinite(sky.precipMmH) ? sky.precipMmH : 0, 0, 20);\n\tconst visM = Number.isFinite(sky.visibilityM) ? sky.visibilityM : 24000;\n\tconst windMs = _condClamp(Number.isFinite(wind.speedMs) ? wind.speedMs : 4, 0, 40);\n\tconst gustMs = _condClamp(Number.isFinite(wind.gustMs) ? wind.gustMs : windMs, 0, 60);\n\tconst cloudNorm = _condSmooth(0.12, 0.92, cloudPct / 100);\n\tconst lowNorm = _condSmooth(0.15, 0.95, lowPct / 100);\n\tconst cloudAmt = _condClamp(cloudNorm * 0.75 + lowNorm * 0.25, 0, 1);\n\tconst rain = _condSmooth(0.02, 1.8, precip);\n\tconst damp = _condSmooth(0.05, 1.2, precip);\n\tconst visHaze = _condClamp((12000 - visM) / 12000, 0, 1);\n\n\tconst surfFactor = _condClamp(0.55 + 0.55 * waveM, 0.45, 1.95);\n\tconst foamFactor = _condClamp(0.68 + 0.28 * waveM, 0.55, 1.5);\n\tconst breakerWidth = _condClamp(0.60 + 0.28 * waveM + 0.025 * (periodS - 8), 0.55, 1.85);\n\tconst waveAmp = _condClamp(0.55 + 0.42 * waveM, 0.45, 1.75);\n\tconst glintFactor = _condClamp(1.02 - 0.45 * cloudAmt - 0.38 * rain, 0.22, 1.08);\n\tconst windFactor = _condClamp(0.25 + 0.075 * windMs + 0.025 * gustMs, 0.2, 1.85);\n\tconst sunFactor = _condClamp(1 - 0.55 * cloudAmt - 0.35 * rain, 0.16, 1.02);\n\tconst hemiFactor = 1 + 0.18 * cloudAmt + 0.14 * rain;\n\tconst exposureFactor = 1 - 0.10 * cloudAmt - 0.12 * rain;\n\tconst desat = _condClamp(0.42 * cloudAmt + 0.38 * rain, 0, 0.78);\n\tconst darken = 1 - 0.18 * cloudAmt - 0.22 * rain;\n\tconst grey = [0.64, 0.68, 0.72];\n\tconst hazeMix = _condClamp(0.40 * cloudAmt + 0.30 * rain + 0.35 * visHaze, 0, 0.8);\n\tconst shadeAmt = _condClamp(0.95 + 0.35 * cloudAmt - 0.35 * rain, 0.5, 1.3);\n\tconst cloudOpacityFactor = 1 + 1.25 * cloudAmt + 0.35 * rain;\n\n\t// Palette modulation on the freshly blended preset (WORLD_PALETTES stay untouched).\n\tp.skyZenith = _condMix(_condScale(_condDesat(p.skyZenith, desat), darken), _condScale(grey, 0.78), rain * 0.35);\n\tp.skyMid = _condMix(_condScale(_condDesat(p.skyMid, desat), darken), _condScale(grey, 0.84), rain * 0.35);\n\tp.skyLow = _condMix(_condScale(_condDesat(p.skyLow, desat), darken), _condScale(grey, 0.90), rain * 0.35);\n\tp.haze = _condMix(_condDesat(p.haze, desat * 0.7), _condScale(grey, 0.95), hazeMix);\n\tp.sunInt *= sunFactor;\n\tp.sunColor = _condMix(_condDesat(p.sunColor, 0.35 * cloudAmt + 0.25 * rain), [0.88, 0.90, 0.93], 0.35 * rain);\n\tp.hemiInt *= hemiFactor;\n\tp.hemiSky = _condMix(_condDesat(p.hemiSky, desat * 0.6), [0.80, 0.84, 0.88], 0.35 * cloudAmt);\n\tp.exposure *= exposureFactor;\n\tp.cloudOpacity = _condClamp(p.cloudOpacity * cloudOpacityFactor, 0, 0.98);\n\tp.cloudColor = _condMix(_condDesat(p.cloudColor, 0.35 * cloudAmt + 0.35 * rain), [0.55, 0.58, 0.62], 0.55 * cloudAmt + 0.25 * rain);\n\tp.cloudShadeAmt *= shadeAmt;\n\tp.windStrength *= windFactor;\n\tp.surfStrength *= surfFactor;\n\tp.foamStrength *= foamFactor;\n\tp.glintStrength *= glintFactor;\n\tp.landTint = _condScale(_condDesat(p.landTint, 0.25 * damp), 1 - 0.22 * damp);\n\tp.sandTint = _condScale(_condDesat(p.sandTint, 0.22 * damp), 1 - 0.20 * damp);\n\tp.seaFoam = _condMix(_condDesat(p.seaFoam, 0.35 * rain), [0.82, 0.85, 0.86], 0.35 * rain);\n\tfor (const k of [\"seaShallow\", \"seaTurq\", \"seaLagoon\", \"seaReef\", \"seaMid\", \"seaDeep\"]) {\n\t\tif (Array.isArray(p[k])) p[k] = _condScale(_condDesat(p[k], 0.35 * rain + 0.15 * cloudAmt), 1 - 0.18 * rain - 0.06 * cloudAmt);\n\t}\n\n\tU.uDamp.value = damp;\n\tU.uWaveAmp.value = waveAmp;\n\tU.uBreakerWidth.value = breakerWidth;\n\tconst waveDirDeg = Number.isFinite(sea.directionDeg) ? sea.directionDeg : (Number.isFinite(wind.directionDeg) ? wind.directionDeg : 305);\n\tconst waveDir = _condDirVec(waveDirDeg);\n\tU.uWaveDir.value.set(waveDir[0], waveDir[1]);\n\tconst windDir = _condDirVec(Number.isFinite(wind.directionDeg) ? wind.directionDeg : 305);\n\tconst shadowRadius = 1.2 + 2.8 * cloudAmt + 2.2 * rain;\n\tconst v = state.view;\n\tif (v && v.sun && v.sun.shadow) v.sun.shadow.radius = shadowRadius;\n\n\treturn {\n\t\tapplied: true,\n\t\tobservedAt: C.observedAt || null,\n\t\tattribution: ATLAS_CONDITIONS_ATTRIBUTION,\n\t\tvalues: {\n\t\t\twaveHeightM: waveM, periodS: periodS, waveDirectionDeg: Number.isFinite(sea.directionDeg) ? sea.directionDeg : null,\n\t\t\tcloudCoverPct: cloudPct, lowCloudPct: lowPct, precipMmH: precip, visibilityM: visM,\n\t\t\twindSpeedMs: windMs, gustMs: gustMs, windDirectionDeg: Number.isFinite(wind.directionDeg) ? wind.directionDeg : null,\n\t\t\tcloudAmount: Math.round(cloudAmt * 1000) / 1000, rainAmount: Math.round(rain * 1000) / 1000, damp: Math.round(damp * 1000) / 1000,\n\t\t\tsurfStrength: Math.round(p.surfStrength * 1000) / 1000, foamStrength: Math.round(p.foamStrength * 1000) / 1000,\n\t\t\tbreakerWidth: Math.round(breakerWidth * 1000) / 1000, waveAmp: Math.round(waveAmp * 1000) / 1000,\n\t\t\tglintStrength: Math.round(p.glintStrength * 1000) / 1000,\n\t\t\twindStrength: Math.round(p.windStrength * 1000) / 1000,\n\t\t\twindDir: [Math.round(windDir[0] * 1000) / 1000, Math.round(windDir[1] * 1000) / 1000],\n\t\t\twaveDir: [Math.round(waveDir[0] * 1000) / 1000, Math.round(waveDir[1] * 1000) / 1000],\n\t\t\tcloudShadeAmt: Math.round(p.cloudShadeAmt * 1000) / 1000, cloudOpacity: Math.round(p.cloudOpacity * 1000) / 1000,\n\t\t\tsunInt: Math.round(p.sunInt * 1000) / 1000, hemiInt: Math.round(p.hemiInt * 1000) / 1000,\n\t\t\texposure: Math.round(p.exposure * 1000) / 1000, shadowRadius: Math.round(shadowRadius * 100) / 100,\n\t\t\tskyDesaturation: Math.round(desat * 1000) / 1000, hazeMix: Math.round(hazeMix * 1000) / 1000,\n\t\t},\n\t};\n}\nfunction computeWorldLight() {\n\tconst fx = state.world.effects;\n\tconst clock = state.world.clock;\n",
		"city realism runtime hunk 5",
	);
	out = replaceOnce(
		out,
		"\tif (!force && w.light && w.bootApplied) return;\n\tconst L = computeWorldLight();\n\tconst p = L.pal, fx = w.effects, U = WORLD_U;\n\tw.light = L; w.palette = p; w.bootApplied = true;\n\tw.phaseLabel = L.phase.night > 0.8 ? \"night\" : L.phase.day > 0.8 ? \"day\" : L.phase.sunset > 0.5 ? \"sunset\" : \"dusk\";\n\tU.uSunDir.value.copy(L.sunDir); U.uMoonDir.value.copy(L.moonDir); U.uLightDir.value.copy(L.keyDir);\n",
		"\tif (!force && w.light && w.bootApplied) return;\n\tconst L = computeWorldLight();\n\tconst p = L.pal, fx = w.effects, U = WORLD_U;\n\tw.conditions = applyAtlasConditions(p, fx);\n\tw.light = L; w.palette = p; w.bootApplied = true;\n\tw.phaseLabel = L.phase.night > 0.8 ? \"night\" : L.phase.day > 0.8 ? \"day\" : L.phase.sunset > 0.5 ? \"sunset\" : \"dusk\";\n\tU.uSunDir.value.copy(L.sunDir); U.uMoonDir.value.copy(L.moonDir); U.uLightDir.value.copy(L.keyDir);\n",
		"city realism runtime hunk 6",
	);
	out = replaceOnce(
		out,
		"// phase travels across the jungle/palms. All time comes from the single shared clock uniform\n// uTime (0 under reduced motion / low power / save-data / hidden tab / manual freeze).\nconst CLOUD_SHADE_COMMON = `\nuniform float uTime, uCloudShadeOn, uCloudShadeAmt;\nfloat csHash(vec2 p) { p = fract(p * vec2(123.34, 345.45)); p += dot(p, p + 34.345); return fract(p.x * p.y); }\nfloat csNoise(vec2 p) {\n\tvec2 i = floor(p), f = fract(p);\n\tf = f * f * (3.0 - 2.0 * f);\n\treturn mix(mix(csHash(i), csHash(i + vec2(1.0, 0.0)), f.x), mix(csHash(i + vec2(0.0, 1.0)), csHash(i + vec2(1.0, 1.0)), f.x), f.y);\n}\nfloat cloudShadeAt(vec2 P, float t) {\n\tvec2 dir = vec2(0.82, 0.57);\n\tvec2 p = (P - dir * t * 22.0) / 380.0;\n\tp += vec2(sin(t * 0.090 + p.y * 2.6), cos(t * 0.075 + p.x * 2.3)) * 0.09;\n\tfloat n = csNoise(p) * 0.58 + csNoise(p * 2.07 + vec2(3.1, 1.7)) * 0.27 + csNoise(p * 4.30 - vec2(1.3, 5.2)) * 0.15;\n",
		"// phase travels across the jungle/palms. All time comes from the single shared clock uniform\n// uTime (0 under reduced motion / low power / save-data / hidden tab / manual freeze).\nconst CLOUD_SHADE_COMMON = `\nuniform float uTime, uCloudShadeOn, uCloudShadeAmt, uDamp;\nfloat csHash(vec2 p) { p = fract(p * vec2(123.34, 345.45)); p += dot(p, p + 34.345); return fract(p.x * p.y); }\nfloat csNoise(vec2 p) {\n\tvec2 i = floor(p), f = fract(p);\n\tf = f * f * (3.0 - 2.0 * f);\n\treturn mix(mix(csHash(i), csHash(i + vec2(1.0, 0.0)), f.x), mix(csHash(i + vec2(0.0, 1.0)), csHash(i + vec2(1.0, 1.0)), f.x), f.y);\n}\nfloat cloudShadeAt(vec2 P, float t) {\n\tvec2 dir = vec2(-0.9397, -0.3420);\n\tvec2 p = (P - dir * t * 22.0) / 380.0;\n\tp += vec2(sin(t * 0.090 + p.y * 2.6), cos(t * 0.075 + p.x * 2.3)) * 0.09;\n\tfloat n = csNoise(p) * 0.58 + csNoise(p * 2.07 + vec2(3.1, 1.7)) * 0.27 + csNoise(p * 4.30 - vec2(1.3, 5.2)) * 0.15;\n",
		"city realism runtime hunk 7",
	);
	out = replaceOnce(
		out,
		"\tfloat csAmt = clamp(uCloudShadeAmt, 0.0, 1.2) * uCloudShadeOn;\n\tdiffuseColor.rgb *= mix(1.0 + 0.09 * csAmt, 1.0 - 0.36 * csAmt, csV);\n\tdiffuseColor.rgb *= mix(vec3(1.0), vec3(1.04, 1.018, 0.965), csAmt * (1.0 - csV) * 0.55);\n}`;\n}\nconst WIND_COMMON = `\nuniform float uTime, uWindOn, uWindStrength;\nvec2 windDirXZ() { return vec2(0.82, 0.57); }\nfloat windGustAt(vec2 P, float t) {\n\tfloat along = dot(P, windDirXZ());\n\tfloat cross = dot(P, vec2(-0.57, 0.82));\n",
		"\tfloat csAmt = clamp(uCloudShadeAmt, 0.0, 1.2) * uCloudShadeOn;\n\tdiffuseColor.rgb *= mix(1.0 + 0.09 * csAmt, 1.0 - 0.36 * csAmt, csV);\n\tdiffuseColor.rgb *= mix(vec3(1.0), vec3(1.04, 1.018, 0.965), csAmt * (1.0 - csV) * 0.55);\n\tfloat damp = clamp(uDamp, 0.0, 1.0);\n\tdiffuseColor.rgb *= mix(vec3(1.0), vec3(0.72, 0.75, 0.78), damp * 0.85);\n\tdiffuseColor.rgb = mix(vec3(dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722))), diffuseColor.rgb, 1.0 - 0.28 * damp);\n}`;\n}\nconst WIND_COMMON = `\nuniform float uTime, uWindOn, uWindStrength;\nvec2 windDirXZ() { return vec2(-0.9397, -0.3420); }\nfloat windGustAt(vec2 P, float t) {\n\tfloat along = dot(P, windDirXZ());\n\tfloat cross = dot(P, vec2(-0.57, 0.82));\n",
		"city realism runtime hunk 8",
	);
	out = replaceOnce(
		out,
		"\t\tshader.uniforms.uTime = WORLD_U.uTime;\n\t\tshader.uniforms.uCloudShadeOn = WORLD_U.uCloudShadeOn;\n\t\tshader.uniforms.uCloudShadeAmt = WORLD_U.uCloudShadeAmt;\n\t\tif (needsVarying) {\n\t\t\tshader.vertexShader = shader.vertexShader\n\t\t\t\t.replace(\"#include <common>\", \"#include <common>\\nvarying vec3 vCloudW;\")\n",
		"\t\tshader.uniforms.uTime = WORLD_U.uTime;\n\t\tshader.uniforms.uCloudShadeOn = WORLD_U.uCloudShadeOn;\n\t\tshader.uniforms.uCloudShadeAmt = WORLD_U.uCloudShadeAmt;\n\t\tshader.uniforms.uDamp = WORLD_U.uDamp;\n\t\tif (needsVarying) {\n\t\t\tshader.vertexShader = shader.vertexShader\n\t\t\t\t.replace(\"#include <common>\", \"#include <common>\\nvarying vec3 vCloudW;\")\n",
		"city realism runtime hunk 9",
	);
	out = replaceOnce(
		out,
		"\t\t\tuGlintColor: WORLD_U.uGlintColor, uGlintStrength: WORLD_U.uGlintStrength, uGlintsOn: WORLD_U.uGlintsOn, uFoamStrength: WORLD_U.uFoamStrength,\n\t\t\tuCloudShadeOn: WORLD_U.uCloudShadeOn, uCloudShadeAmt: WORLD_U.uCloudShadeAmt,\n\t\t\tuSurfOn: WORLD_U.uSurfOn, uSurfStrength: WORLD_U.uSurfStrength, uWaterOn: WORLD_U.uWaterOn,\n\t\t\tuFogNear: { value: 2000 }, uFogFar: { value: 16000 }, uCamPos: { value: new THREE.Vector3() },\n\t\t},\n\t\tvertexShader: `varying vec3 vWorld; void main(){\n",
		"\t\t\tuGlintColor: WORLD_U.uGlintColor, uGlintStrength: WORLD_U.uGlintStrength, uGlintsOn: WORLD_U.uGlintsOn, uFoamStrength: WORLD_U.uFoamStrength,\n\t\t\tuCloudShadeOn: WORLD_U.uCloudShadeOn, uCloudShadeAmt: WORLD_U.uCloudShadeAmt,\n\t\t\tuSurfOn: WORLD_U.uSurfOn, uSurfStrength: WORLD_U.uSurfStrength, uWaterOn: WORLD_U.uWaterOn,\n\t\t\tuWaveDir: WORLD_U.uWaveDir, uWaveAmp: WORLD_U.uWaveAmp, uBreakerWidth: WORLD_U.uBreakerWidth, uDamp: WORLD_U.uDamp,\n\t\t\tuFogNear: { value: 2000 }, uFogFar: { value: 16000 }, uCamPos: { value: new THREE.Vector3() },\n\t\t},\n\t\tvertexShader: `varying vec3 vWorld; void main(){\n",
		"city realism runtime hunk 10",
	);
	out = replaceOnce(
		out,
		"\t\t\tprecision highp float;\n\t\t\tuniform sampler2D uCoastField; uniform vec4 uFieldBBox;\n\t\t\tuniform vec3 uSunDir, uLightDir, uHaze, uGlintColor, uCamPos; uniform float uFogNear, uFogFar, uGlintStrength, uGlintsOn, uFoamStrength;\n\t\t\tuniform float uSurfOn, uSurfStrength, uWaterOn;\n\t\t\tuniform vec3 uSeaFoam, uSeaShallow, uSeaTurq, uSeaLagoon, uSeaReef, uSeaMid, uSeaDeep;\n\t\t\tvarying vec3 vWorld;\n\t\t\t${CLOUD_SHADE_COMMON}\n",
		"\t\t\tprecision highp float;\n\t\t\tuniform sampler2D uCoastField; uniform vec4 uFieldBBox;\n\t\t\tuniform vec3 uSunDir, uLightDir, uHaze, uGlintColor, uCamPos; uniform float uFogNear, uFogFar, uGlintStrength, uGlintsOn, uFoamStrength;\n\t\t\tuniform float uSurfOn, uSurfStrength, uWaterOn, uWaveAmp, uBreakerWidth;\n\t\t\tuniform vec2 uWaveDir;\n\t\t\tuniform vec3 uSeaFoam, uSeaShallow, uSeaTurq, uSeaLagoon, uSeaReef, uSeaMid, uSeaDeep;\n\t\t\tvarying vec3 vWorld;\n\t\t\t${CLOUD_SHADE_COMMON}\n",
		"city realism runtime hunk 11",
	);
	out = replaceOnce(
		out,
		"\t\t\t\tfloat t = uTime;\n\t\t\t\tfloat tw = uTime * uWaterOn;\n\t\t\t\tvec3 col = oceanColor(vWorld, d, reef, tw);\n\t\t\t\tfloat dist = length(vWorld - uCamPos);\n\t\t\t\tfloat farFade = smoothstep(2200.0, 7600.0, dist);\n\t\t\t\t// calm far-field surface: drop the fine wave-band modulation with distance, keep the horizon sharp\n",
		"\t\t\t\tfloat t = uTime;\n\t\t\t\tfloat tw = uTime * uWaterOn;\n\t\t\t\tvec3 col = oceanColor(vWorld, d, reef, tw);\n\t\t\t\tfloat dampSea = clamp(uDamp, 0.0, 1.0);\n\t\t\t\tcol *= mix(1.0, 0.80, dampSea);\n\t\t\t\tcol = mix(vec3(dot(col, vec3(0.2126, 0.7152, 0.0722))), col, 1.0 - 0.25 * dampSea);\n\t\t\t\tfloat dist = length(vWorld - uCamPos);\n\t\t\t\tfloat farFade = smoothstep(2200.0, 7600.0, dist);\n\t\t\t\t// calm far-field surface: drop the fine wave-band modulation with distance, keep the horizon sharp\n",
		"city realism runtime hunk 12",
	);
	out = replaceOnce(
		out,
		"\t\t\t\tfloat e2 = cos(Q.y * 0.97 + Q.x * 0.69 + tw * 1.69) * (0.30 * (1.0 - 0.66 * farFade));\n\t\t\t\tfloat e3 = cos(Q.x * 1.91 - Q.y * 1.59 - tw * 2.13) * (0.12 * (1.0 - 0.84 * farFade));\n\t\t\t\tfloat warp = sin(P.x * 0.031 + sin(P.y * 0.027 - tw * 0.13) * 1.4) * cos(P.y * 0.029 + sin(P.x * 0.023 + tw * 0.11) * 1.2);\n\t\t\t\tvec3 N = normalize(vec3((w1 * 0.13 + w2 * 0.085 + w3 * 0.07 + w4 * 0.045) * (1.0 + 0.20 * warp), 1.0, (e1 * 0.11 + e2 * 0.085 + e3 * 0.05) * (1.0 + 0.20 * warp)));\n\t\t\t\tvec3 V = normalize(uCamPos - vWorld);\n\t\t\t\tvec3 L = normalize(uLightDir);\n\t\t\t\t// physical mirror glint: the highlight sits on the sun/moon reflection path instead of\n",
		"\t\t\t\tfloat e2 = cos(Q.y * 0.97 + Q.x * 0.69 + tw * 1.69) * (0.30 * (1.0 - 0.66 * farFade));\n\t\t\t\tfloat e3 = cos(Q.x * 1.91 - Q.y * 1.59 - tw * 2.13) * (0.12 * (1.0 - 0.84 * farFade));\n\t\t\t\tfloat warp = sin(P.x * 0.031 + sin(P.y * 0.027 - tw * 0.13) * 1.4) * cos(P.y * 0.029 + sin(P.x * 0.023 + tw * 0.11) * 1.2);\n\t\t\t\tvec3 N = normalize(vec3((w1 * 0.13 + w2 * 0.085 + w3 * 0.07 + w4 * 0.045) * uWaveAmp * (1.0 + 0.20 * warp), 1.0, (e1 * 0.11 + e2 * 0.085 + e3 * 0.05) * uWaveAmp * (1.0 + 0.20 * warp)));\n\t\t\t\tvec3 V = normalize(uCamPos - vWorld);\n\t\t\t\tvec3 L = normalize(uLightDir);\n\t\t\t\t// physical mirror glint: the highlight sits on the sun/moon reflection path instead of\n",
		"city realism runtime hunk 13",
	);
	out = replaceOnce(
		out,
		"\t\t\t\tfloat glintAmt = (glint + broad) * uGlintStrength * uGlintsOn * (1.0 - 0.78 * farFade) * (1.0 - 0.72 * csV * csSee);\n\t\t\t\tcol += uGlintColor * glintAmt;\n\t\t\t\t// subtle swell shading + turquoise lagoon variation\n\t\t\t\tfloat swell = 0.5 + 0.5 * sin(P.x * 0.028 + P.y * 0.021 - tw * 0.17 + sin(P.y * 0.017) * 1.2);\n\t\t\t\tcol *= 0.992 + 0.016 * swell * (1.0 - 0.6 * farFade);\n\t\t\t\t// near-shore whitewater + P2A travelling breakers rolling toward the real shoreline\n\t\t\t\tfloat foam = exp(-pow(d / 2.8, 2.0)) * (0.68 + 0.32 * (0.5 + 0.5 * sin(P.x * 0.105 + P.y * 0.061 + tw * 0.42)));\n\t\t\t\tfloat surf2 = exp(-pow((d - 5.6) / 2.0, 2.0)) * 0.28 * smoothstep(0.35, 0.8, 0.5 + 0.5 * sin(P.x * 0.085 + P.y * 0.071 + tw * 0.34));\n\t\t\t\tfloat foamAmt = clamp(foam * 0.9 + surf2, 0.0, 0.9) * uFoamStrength * uWaterOn;\n\t\t\t\tif (uSurfOn > 0.001) {\n\t\t\t\t\tfloat surfZone = (1.0 - smoothstep(95.0, 178.0, d)) * smoothstep(1.0, 4.0, d);\n\t\t\t\t\tfloat dw = d + sin(P.x * 0.013 + P.y * 0.017 + t * 0.18) * 4.5 + sin(P.x * 0.033 - P.y * 0.029 - t * 0.31) * 2.0;\n\t\t\t\t\tfloat br = 0.0;\n\t\t\t\t\tfor (int i = 0; i < 3; i++) {\n\t\t\t\t\t\tfloat fi = float(i);\n",
		"\t\t\t\tfloat glintAmt = (glint + broad) * uGlintStrength * uGlintsOn * (1.0 - 0.78 * farFade) * (1.0 - 0.72 * csV * csSee);\n\t\t\t\tcol += uGlintColor * glintAmt;\n\t\t\t\t// subtle swell shading + turquoise lagoon variation\n\t\t\t\tfloat wavePhase = dot(P, uWaveDir);\n\t\t\t\tfloat swell = 0.5 + 0.5 * sin(wavePhase * 0.036 - tw * 0.17 + sin(dot(P, vec2(-uWaveDir.y, uWaveDir.x)) * 0.017) * 1.2);\n\t\t\t\tcol *= 1.0 - 0.008 * uWaveAmp + 0.016 * swell * uWaveAmp * (1.0 - 0.6 * farFade);\n\t\t\t\t// near-shore whitewater + P2A travelling breakers rolling toward the real shoreline\n\t\t\t\tfloat foam = exp(-pow(d / (2.8 * uBreakerWidth), 2.0)) * (0.68 + 0.32 * (0.5 + 0.5 * sin(P.x * 0.105 + P.y * 0.061 + tw * 0.42)));\n\t\t\t\tfloat surf2 = exp(-pow((d - 5.6 * uBreakerWidth) / (2.0 * uBreakerWidth), 2.0)) * 0.28 * smoothstep(0.35, 0.8, 0.5 + 0.5 * sin(P.x * 0.085 + P.y * 0.071 + tw * 0.34));\n\t\t\t\tfloat foamAmt = clamp(foam * 0.9 + surf2, 0.0, 0.9) * uFoamStrength * uWaterOn;\n\t\t\t\tif (uSurfOn > 0.001) {\n\t\t\t\t\tfloat surfZone = (1.0 - smoothstep(95.0 * uBreakerWidth, 178.0 * uBreakerWidth, d)) * smoothstep(1.0, 4.0, d);\n\t\t\t\t\tfloat dw = d + sin(wavePhase * 0.021 + t * 0.18) * 4.5 + sin(dot(P, vec2(-uWaveDir.y, uWaveDir.x)) * 0.044 - t * 0.31) * 2.0;\n\t\t\t\t\tfloat br = 0.0;\n\t\t\t\t\tfor (int i = 0; i < 3; i++) {\n\t\t\t\t\t\tfloat fi = float(i);\n",
		"city realism runtime hunk 14",
	);
	out = replaceOnce(
		out,
		"\treturn g;\n}\nconst SECTOR_GROUND_GEOM = buildGroundGeometry(1600);\nfunction patchBuildingMaterial(mat) {\n\tmat.onBeforeCompile = (shader) => {\n\t\tshader.uniforms.uGlassLow = WORLD_U.uGlassLow;\n\t\tshader.uniforms.uGlassHigh = WORLD_U.uGlassHigh;\n\t\tshader.uniforms.uWarmWindow = WORLD_U.uWarmWindow;\n",
		"\treturn g;\n}\nconst SECTOR_GROUND_GEOM = buildGroundGeometry(1600);\nconst CITY_FACADE_V2_GLSL = String.raw`\nuniform sampler2D uZonesTex;\nuniform vec4 uZonesRect; // x0, z0, 1/(x1-x0), 1/(z1-z0)\nstruct FacadeZone { float pCentro; float pRes; float pFront; float pCoast; float pCondo; float commercial; float weight; };\nfloat facadeZoneWeight(vec2 xz) {\n\tvec2 uv = (xz - uZonesRect.xy) * uZonesRect.zw;\n\tvec4 z = texture2D(uZonesTex, clamp(uv, vec2(0.0), vec2(1.0)));\n\tfloat inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);\n\treturn z.b * inside;\n}\nFacadeZone facadeZoneAt(vec2 xz) {\n\tvec2 uv = (xz - uZonesRect.xy) * uZonesRect.zw;\n\tvec4 z = texture2D(uZonesTex, clamp(uv, vec2(0.0), vec2(1.0)));\n\tfloat inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);\n\tfloat r = z.r * 255.0;\n\tfloat w0 = 1.0 - clamp((r - 0.0) / 51.0, 0.0, 1.0);\n\tfloat w1 = clamp((r - 0.0) / 51.0, 0.0, 1.0) - clamp((r - 51.0) / 51.0, 0.0, 1.0);\n\tfloat w2 = clamp((r - 51.0) / 51.0, 0.0, 1.0) - clamp((r - 102.0) / 51.0, 0.0, 1.0);\n\tfloat w3 = clamp((r - 102.0) / 51.0, 0.0, 1.0) - clamp((r - 153.0) / 51.0, 0.0, 1.0);\n\tfloat w4 = clamp((r - 153.0) / 51.0, 0.0, 1.0);\n\tfloat pCentro = w0;\n\tfloat pRes = w1;\n\tfloat pFront = w2;\n\tfloat pCoast = w3;\n\tfloat pCondo = w4;\n\treturn FacadeZone(pCentro, pRes, pFront, pCoast, pCondo, z.g * inside, z.b * inside);\n}\n\n\nfloat facHash(vec2 p) {\n\tvec3 p3 = fract(vec3(p.xyx) * 0.1031);\n\tp3 += dot(p3, p3.yzx + 33.33);\n\treturn fract((p3.x + p3.y) * p3.z);\n}\nfloat facNoise(vec2 p) {\n\tvec2 i = floor(p), f = fract(p);\n\tf = f * f * (3.0 - 2.0 * f);\n\tfloat a = facHash(i);\n\tfloat b = facHash(i + vec2(1.0, 0.0));\n\tfloat c = facHash(i + vec2(0.0, 1.0));\n\tfloat d = facHash(i + vec2(1.0, 1.0));\n\treturn mix(mix(a, b, f.x), mix(c, d, f.x), f.y);\n}\nvec3 cityFacadeWall(vec3 col, vec3 P, vec3 N, float dist) {\n\t// original renderer colour: kept outside the pilot radius and blended through the fade\n\tfloat cityNear = 1.0 - smoothstep(160.0, 620.0, dist);\n\tvec3 origWall = col;\n\tif (cityNear > 0.001) {\n\t\tfloat ograin = sin(P.x * 3.9 + P.y * 3.1) * sin(P.z * 3.7 + P.y * 2.3);\n\t\tfloat ofy = fract(P.y / 3.0);\n\t\tfloat ostorey = 1.0 - smoothstep(0.0, 0.05, min(ofy, 1.0 - ofy));\n\t\tfloat oplinth = 1.0 - smoothstep(0.05, 1.25, P.y);\n\t\torigWall *= 1.0 + cityNear * (0.035 * ograin - 0.07 * ostorey - 0.075 * oplinth + 0.045);\n\t} else {\n\t\torigWall *= 1.04;\n\t}\n\tFacadeZone fz = facadeZoneAt(P.xz);\n\tfloat siteMask = fz.weight;\n\tif (siteMask < 0.002) return origWall;\n\n\tvec3 nW = normalize(N);\n\tvec2 n2 = nW.xz;\n\tfloat nl = length(n2);\n\tif (nl < 0.05) return origWall;\n\tn2 /= nl;\n\tvec2 tg = vec2(-n2.y, n2.x);\n\tfloat hu = dot(P.xz, tg);\n\tfloat hp = floor(dot(P.xz, n2) * 4.0 + 0.5) * 0.25;\n\tvec2 nq = floor(n2 * 8.0 + 0.5) * 0.125;\n\tfloat y = P.y;\n\tfloat ndv = abs(dot(normalize(cameraPosition - P), nW));\n\tfloat facing = smoothstep(0.12, 0.34, ndv);\n\tfloat detail = (1.0 - smoothstep(560.0, 1350.0, dist)) * facing;\n\tfloat mpp = clamp(max(length(dFdx(P)), length(dFdy(P))), 0.02, 0.9);\n\t// distance LOD for fine surface texture so small features average out instead of aliasing\n\tfloat texFine = 1.0 - smoothstep(0.030, 0.10, mpp);\n\tfloat texMid = 1.0 - smoothstep(0.055, 0.17, mpp);\n\tfloat aa = clamp(mpp * 0.36, 0.03, 0.12);\n\tfloat vis = smoothstep(0.03, 0.30, detail);\n\n\tfloat pCentro = fz.pCentro;\n\tfloat pRes = fz.pRes;\n\tfloat pFront = fz.pFront;\n\tfloat pCoast = fz.pCoast;\n\tfloat pCondo = fz.pCondo;\n\tfloat commercial = fz.commercial;\n\n\tfloat sA = facHash(vec2(hp * 0.173 + 1.7, nq.x * 17.0 + nq.y * 23.0));\n\tfloat sB = facHash(vec2(hp * 0.317 + 5.3, nq.x * 11.0 - nq.y * 7.0));\n\tfloat sC = facHash(vec2(hp * 0.089 + 4.4, nq.x * 5.1 + nq.y * 2.9));\n\tfloat sD = facHash(vec2(hp * 0.127 + 8.8, nq.y * 3.7 - nq.x * 6.1));\n\tfloat sE = facHash(vec2(hp * 0.053 + 2.2, nq.x * 4.0 + nq.y * 8.0));\n\n\tfloat isComm = step(1.0 - commercial, sC);\n\tfloat pPair = 0.22 * pCentro + 0.18 * pRes + 0.08 * pFront + 0.24 * pCoast + 0.30 * pCondo;\n\tfloat pGroup = 0.22 * pCentro + 0.14 * pRes + 0.07 * pFront + 0.14 * pCoast + 0.34 * pCondo;\n\tfloat pTall = 0.15 * pCentro + 0.14 * pRes + 0.08 * pFront + 0.16 * pCoast + 0.22 * pCondo;\n\tfloat pScreen = 0.22 * pCentro + 0.26 * pRes + 0.12 * pFront + 0.28 * pCoast + 0.30 * pCondo;\n\tfloat pBlank = (0.14 * pCentro + 0.20 * pRes + 0.30 * pFront + 0.10 * pCoast + 0.08 * pCondo) * (1.0 - 0.35 * commercial);\n\n\tfloat sF = facHash(vec2(hp * 0.211 + 3.9, nq.x * 7.3 - nq.y * 9.1));\n\tfloat sG = facHash(vec2(hp * 0.331 + 6.1, nq.x * 13.0 + nq.y * 4.7));\n\tfloat sH = facHash(vec2(hp * 0.047 + 9.2, nq.x * 3.1 + nq.y * 6.3));\n\tfloat sI = facHash(vec2(hp * 0.193 + 12.7, nq.x * 2.3 + nq.y * 5.9));\n\n\tfloat lum = dot(col, vec3(0.299, 0.587, 0.114));\n\tfloat cmax = max(col.r, max(col.g, col.b));\n\tfloat cmin = min(col.r, min(col.g, col.b));\n\tfloat chroma = cmax - cmin;\n\tfloat neutral = 1.0 - smoothstep(0.035, 0.12, chroma);\n\n\t// default cream wall gradient (#f5eedd top -> 0.86x base); observed/inferred photo hues are kept\n\tvec3 creamDir = normalize(vec3(0.913, 0.855, 0.723));\n\tfloat creamProj = dot(col, creamDir);\n\tfloat creamDist = distance(col, creamDir * creamProj);\n\tfloat isDefaultCream = (1.0 - smoothstep(0.018, 0.060, creamDist)) * smoothstep(0.55, 0.75, creamProj) * (1.0 - smoothstep(1.62, 1.78, creamProj));\n\tfloat topFrac = clamp((creamProj / 1.445 - 0.86) / 0.14, 0.0, 1.0);\n\n\t// finish weights: pale render, warm chukum, painted, exposed concrete, raw block\n\tfloat wRender = 0.27 * pCentro + 0.34 * pRes + 0.08 * pFront + 0.44 * pCoast + 0.52 * pCondo;\n\tfloat wChukum = 0.25 * pCentro + 0.26 * pRes + 0.05 * pFront + 0.24 * pCoast + 0.20 * pCondo;\n\tfloat wPainted = 0.31 * pCentro + 0.15 * pRes + 0.04 * pFront + 0.16 * pCoast + 0.12 * pCondo;\n\tfloat wConcrete = 0.12 * pCentro + 0.13 * pRes + 0.21 * pFront + 0.12 * pCoast + 0.12 * pCondo;\n\tfloat wBlock = 0.05 * pCentro + 0.12 * pRes + 0.62 * pFront + 0.04 * pCoast + 0.04 * pCondo;\n\t// observed light/painted photo walls keep their hue and mostly plaster/render; grey observed may be concrete/block\n\t// raw concrete/block stays grey: only neutral observed walls or default cream\n\tfloat rawAllow = mix(1.0, neutral, 1.0 - isDefaultCream);\n\twConcrete *= rawAllow;\n\twBlock *= rawAllow;\n\tfloat wSum = wRender + wChukum + wPainted + wConcrete + wBlock;\n\twRender /= wSum; wChukum /= wSum; wPainted /= wSum; wConcrete /= wSum; wBlock /= wSum;\n\tfloat thRender = wRender;\n\tfloat thChukum = thRender + wChukum;\n\tfloat thPainted = thChukum + wPainted;\n\tfloat thConcrete = thPainted + wConcrete;\n\tfloat fin = 1.0;\n\tfin = mix(fin, 2.0, step(thRender, sE));\n\tfin = mix(fin, 3.0, step(thChukum, sE));\n\tfin = mix(fin, 4.0, step(thPainted, sE));\n\tfin = mix(fin, 5.0, step(thConcrete, sE));\n\tfloat fRender = 1.0 - step(1.5, fin);\n\tfloat fChukum = step(1.5, fin) * (1.0 - step(2.5, fin));\n\tfloat fPainted = step(2.5, fin) * (1.0 - step(3.5, fin));\n\tfloat fConcrete = step(3.5, fin) * (1.0 - step(4.5, fin));\n\tfloat fBlock = step(4.5, fin);\n\tfloat rawFinish = clamp(fConcrete + fBlock, 0.0, 1.0);\n\n\tfloat floorH = mix(3.04, 3.64, sA);\n\tfloat bayW = mix(3.40, 4.45, sB);\n\tfloat baseY = mix(0.66, 1.00, facHash(vec2(sA * 13.0, sB * 7.0)));\n\tfloat winH = floorH * mix(0.46, 0.60, facHash(vec2(sA * 7.1, sB * 3.2)));\n\tfloat colOff = facHash(vec2(sA * 23.0, sB * 9.0)) * bayW;\n\tfloat rowF = (y - baseY) / floorH;\n\tfloat row = floor(rowF);\n\tfloat v = fract(rowF);\n\tfloat floorOk = step(0.0, rowF);\n\tfloat isGround = step(0.0, rowF) * step(rowF, 1.0);\n\tfloat darkWall = 1.0 - smoothstep(0.17, 0.36, lum);\n\n\tvec3 limestoneCol = vec3(0.79, 0.725, 0.60);\n\tvec3 creamCol = vec3(0.89, 0.87, 0.81);\n\tvec3 darkCol = vec3(0.16, 0.125, 0.095);\n\tvec3 teakCol = vec3(0.47, 0.30, 0.16);\n\tvec3 tealCol = vec3(0.075, 0.365, 0.385);\n\n\t// hashed Tulum palette only for default cream; photo-coloured walls keep their vertex hue\n\tfloat wallGrad = mix(0.86, 1.0, topFrac);\n\tvec3 renderPal = mix(vec3(0.955, 0.94, 0.90), vec3(0.89, 0.875, 0.83), sA);\n\trenderPal = mix(renderPal, vec3(0.935, 0.915, 0.86), step(0.70, sB) * 0.5);\n\tvec3 chukumPal = mix(vec3(0.80, 0.64, 0.53), vec3(0.71, 0.555, 0.445), sA);\n\tchukumPal = mix(chukumPal, vec3(0.83, 0.68, 0.57), step(0.70, sB) * 0.45);\n\tvec3 paintedPal = vec3(0.66, 0.35, 0.20);\n\tpaintedPal = mix(paintedPal, vec3(0.78, 0.59, 0.32), step(0.22, sB));\n\tpaintedPal = mix(paintedPal, vec3(0.80, 0.46, 0.32), step(0.46, sB));\n\tpaintedPal = mix(paintedPal, vec3(0.58, 0.27, 0.15), step(0.68, sB));\n\tpaintedPal = mix(paintedPal, vec3(0.86, 0.72, 0.48), step(0.86, sB));\n\tvec3 concretePal = mix(vec3(0.60, 0.595, 0.575), vec3(0.48, 0.48, 0.47), sA);\n\tvec3 blockPal = mix(vec3(0.57, 0.575, 0.56), vec3(0.45, 0.46, 0.45), sA);\n\tvec3 paletteRaw = renderPal * fRender + chukumPal * fChukum + paintedPal * fPainted + concretePal * fConcrete + blockPal * fBlock;\n\tvec3 paletteCol = paletteRaw * wallGrad;\n\n\t// non-default photo hues stay dominant; finish adds a bounded material tint\n\tfloat tintAmt = fRender * 0.16 + fChukum * 0.30 + fPainted * 0.34 + fConcrete * 0.72 + fBlock * 0.72;\n\ttintAmt *= mix(1.0, 0.55, smoothstep(0.06, 0.20, chroma));\n\tvec3 palForObs = paletteRaw * mix(0.88, 1.0, clamp(lum / 0.84, 0.0, 1.0));\n\tvec3 obsBase = mix(col * mix(0.97, 1.03, sA), palForObs, tintAmt * (1.0 - isDefaultCream));\n\tvec3 base = mix(obsBase, paletteCol, isDefaultCream);\n\n\tfloat mott = facNoise(vec2(hu, y) * 0.30 + hp * 0.37) * 0.68 + facNoise(vec2(hu, y) * 0.55 + hp * 1.3) * 0.32;\n\tfloat mott2 = facNoise(vec2(hu * 0.75 + hp * 0.9, y * 0.60 + 4.2));\n\tfloat grain = facNoise(vec2(hu, y) * 1.7 + hp * 1.9);\n\tfloat streak = facNoise(vec2(hu * 1.9 + hp * 3.0, y * 0.16 + hp * 0.7));\n\n\t// plaster / lime / paint render\n\tvec3 plasterCol = base;\n\tplasterCol *= 0.955 + 0.075 * mott + 0.030 * (grain - 0.5) * texFine;\n\tplasterCol *= mix(vec3(1.012, 1.002, 0.988), vec3(0.990, 0.998, 1.008), mott * 0.7 + sB * 0.3);\n\tvec2 tuv = vec2(hu * 0.72 + y * 0.19, y * 1.05 - hu * 0.26) + hp * 0.47;\n\tfloat trowel = facNoise(tuv) * 0.62 + facNoise(tuv * 2.1 + 5.3) * 0.38;\n\tplasterCol *= 1.0 + (trowel - 0.5) * (0.03 * fRender + 0.10 * fChukum + 0.045 * fPainted) * texFine;\n\tvec3 chukumTint = mix(vec3(1.07, 0.975, 0.915), vec3(0.93, 0.97, 1.0), mott2);\n\tplasterCol *= mix(vec3(1.0), chukumTint, 0.8 * fChukum);\n\tplasterCol *= 1.0 - 0.05 * fPainted * smoothstep(0.58, 0.86, streak) * texMid;\n\tplasterCol *= 1.0 - 0.06 * detail * smoothstep(0.52, 0.86, streak) * smoothstep(0.3, 2.8, y) * texMid;\n\n\t// exposed grey concrete\n\tvec3 concreteBase = base * (0.92 + 0.13 * mott + 0.035 * (grain - 0.5) * texFine);\n\tfloat lift = y / 1.35;\n\tfloat liftD = min(fract(lift), 1.0 - fract(lift)) * 1.35;\n\tfloat liftLine = 1.0 - smoothstep(0.012, 0.030 + mpp * 0.24, liftD);\n\tconcreteBase *= 1.0 - 0.11 * liftLine * detail;\n\tconcreteBase *= 1.0 - 0.10 * detail * smoothstep(0.55, 0.88, streak) * texMid;\n\tconcreteBase *= 0.97 + 0.06 * mott2;\n\n\t// raw grey concrete block with visible coursing\n\tfloat blockH = 0.40;\n\tfloat blockW = 0.60;\n\tfloat bCourses = y / blockH;\n\tfloat bRow = floor(bCourses);\n\tfloat bfY = fract(bCourses);\n\tfloat bU = hu / blockW + mod(bRow, 2.0) * 0.5 + hp * 0.13;\n\tfloat bCol = floor(bU);\n\tfloat bfX = fract(bU);\n\tfloat jx = min(bfX, 1.0 - bfX) * blockW;\n\tfloat jy = min(bfY, 1.0 - bfY) * blockH;\n\tfloat jaa = clamp(mpp * 0.42, 0.009, 0.050);\n\tfloat joint = 1.0 - smoothstep(0.026 - jaa, 0.026 + jaa, min(jx, jy));\n\tfloat blockLod = 1.0 - smoothstep(0.06, 0.18, mpp);\n\tfloat bTone = mix(0.5, facHash(vec2(bCol * 2.71 + bRow * 5.3, hp * 0.23 + 4.1)), blockLod);\n\tvec3 blockBase = base * (0.80 + 0.30 * bTone) * (0.93 + 0.12 * grain);\n\tblockBase = mix(blockBase, blockBase * vec3(0.965, 0.98, 1.005), 0.45);\n\tvec3 mortarCol = mix(vec3(0.70, 0.69, 0.66), vec3(dot(base, vec3(0.299, 0.587, 0.114))) * 1.30, 0.4 * (1.0 - isDefaultCream));\n\tmortarCol *= 0.92 + 0.12 * mott2;\n\tblockBase = mix(blockBase, mortarCol, joint * blockLod * 0.90);\n\tfloat missingBlock = step(0.955, facHash(vec2(bCol * 3.7 + 1.1, bRow * 4.3 + hp * 0.11))) * blockLod;\n\tblockBase *= 1.0 - 0.15 * missingBlock;\n\n\tvec3 matCol = plasterCol * (fRender + fChukum + fPainted) + concreteBase * fConcrete + blockBase * fBlock;\n\n\t// per-floor tone variation; commercial ground floors get their own finish/colour\n\tfloat rowTone = mix(0.97, 1.03, facHash(vec2(hp * 0.41 + row * 2.7, nq.x * 5.1 + nq.y * 2.7)));\n\tmatCol *= mix(1.0, rowTone, step(0.5, row) * (1.0 - 0.55 * rawFinish));\n\tvec3 groundPal = vec3(0.74, 0.58, 0.47);\n\tgroundPal = mix(groundPal, vec3(0.64, 0.35, 0.21), step(0.24, sI));\n\tgroundPal = mix(groundPal, vec3(0.78, 0.59, 0.33), step(0.36, sI));\n\tgroundPal = mix(groundPal, vec3(0.90, 0.885, 0.85), step(0.54, sI));\n\tgroundPal = mix(groundPal, vec3(0.80, 0.46, 0.32), step(0.64, sI));\n\tgroundPal = mix(groundPal, vec3(0.53, 0.525, 0.51), step(0.76, sI));\n\tgroundPal = mix(groundPal, vec3(0.71, 0.60, 0.36), step(0.88, sI));\n\tgroundPal *= wallGrad * (0.94 + 0.10 * mott);\n\tvec3 groundObs = base * mix(vec3(0.80, 0.77, 0.73), vec3(1.03, 1.0, 0.96), sI);\n\tvec3 groundCol = mix(groundObs, groundPal, isDefaultCream);\n\tfloat groundAmt = isGround * isComm;\n\tmatCol = mix(matCol, groundCol, groundAmt * 0.92);\n\n\t// dark wood cladding accents (partial upper/ground zones)\n\tfloat pClad = 0.17 * pCentro + 0.14 * pRes + 0.04 * pFront + 0.20 * pCoast + 0.28 * pCondo;\n\tfloat cladOn = step(1.0 - pClad, sH) * (1.0 - rawFinish);\n\tfloat cladUpper = step(0.35, sG);\n\tfloat cladZone = mix(1.0 - step(baseY + floorH * 1.04, y), step(baseY + floorH * 0.96, y), cladUpper);\n\tfloat cladMask = cladOn * cladZone;\n\tfloat cladPeriod = 0.16;\n\tfloat cladHoriz = step(0.72, sI);\n\tfloat cu = mix(hu, y, cladHoriz) / cladPeriod + hp * 0.17;\n\tfloat cf = fract(cu);\n\tfloat cid = floor(cu);\n\tfloat cBoard = facHash(vec2(cid * 1.3 + hp * 0.07, 4.7 + nq.x * 3.1));\n\tfloat cGap = 1.0 - smoothstep(0.0, 0.15, min(cf, 1.0 - cf));\n\tvec3 cladCol = mix(vec3(0.24, 0.15, 0.082), vec3(0.37, 0.235, 0.13), cBoard);\n\tcladCol *= 0.90 + 0.16 * facNoise(vec2(hu * 3.1, y * 0.8) + hp * 0.6);\n\tcladCol = mix(cladCol, vec3(0.10, 0.065, 0.038), cGap * 0.8);\n\tcladCol *= 1.0 - 0.22 * cGap;\n\tfloat cladLod = 1.0 - smoothstep(0.045, 0.14, mpp);\n\tcladCol = mix(vec3(0.31, 0.195, 0.105), cladCol, 0.25 + 0.75 * cladLod);\n\tmatCol = mix(matCol, cladCol, cladMask * 0.95);\n\tmatCol *= 1.0 - 0.10 * cladMask * (1.0 - smoothstep(0.0, 0.09, abs(y - (baseY + floorH))));\n\n\t// stone / limestone accent probability\n\tfloat stoneAccent = step(sF, 0.28 * pCentro + 0.22 * pRes + 0.06 * pFront + 0.12 * pCoast + 0.10 * pCondo) * (1.0 - rawFinish);\n\n\t// trim palette: harmonised with wall finish; raw walls get muted cement or timber\n\tvec3 trimCol = mix(vec3(0.84, 0.82, 0.77), base * 1.05, 0.55);\n\tfloat tr = sD;\n\ttrimCol = mix(trimCol, limestoneCol, step(0.30, tr) * (1.0 - step(0.52, tr)) * (fRender + fChukum * 0.8 + fPainted * 0.55));\n\ttrimCol = mix(trimCol, mix(darkCol, teakCol, 0.25), step(0.52, tr) * (1.0 - step(0.72, tr)));\n\ttrimCol = mix(trimCol, teakCol, step(0.72, tr) * (1.0 - step(0.84, tr)));\n\ttrimCol = mix(trimCol, tealCol, step(0.84, tr) * (1.0 - step(0.92, tr)) * (0.55 + 0.45 * pCentro));\n\ttrimCol = mix(trimCol, vec3(0.66, 0.33, 0.22), step(0.84, tr) * (1.0 - step(0.92, tr)) * (0.45 * (pRes + pFront + 0.5 * pCoast)));\n\tvec3 rawTrim = mix(base * 1.04, vec3(0.58, 0.57, 0.54), 0.45);\n\trawTrim = mix(rawTrim, darkCol * 1.25, step(0.78, tr) * 0.75);\n\ttrimCol = mix(trimCol, rawTrim, rawFinish);\n\ttrimCol = mix(trimCol, trimCol * 0.72, 0.32 * darkWall);\n\tfloat trimStyle = facHash(vec2(hp * 0.417 + 7.3, nq.x * 4.7 + 1.9));\n\tfloat trimPresent = mix(step(0.18, trimStyle), step(0.52, trimStyle), rawFinish);\n\tfloat trimScale = mix(mix(0.82, 1.15, sG), 0.55, rawFinish);\n\n\t// raw block rebar-stub tops at the unfinished top course\n\tfloat topKnown = isDefaultCream * fBlock;\n\tfloat topBand = topKnown * smoothstep(0.95, 0.985, topFrac);\n\tfloat stubU = fract((hu + hp * 0.73) / 0.85);\n\tfloat stubId = floor((hu + hp * 0.73) / 0.85);\n\tfloat stubOn = step(0.56, facHash(vec2(stubId * 1.7 + hp * 0.13, 9.1)));\n\tfloat stubLine = 1.0 - smoothstep(0.026, 0.026 + jaa, abs(stubU - 0.5) * 0.85);\n\tfloat stub = topBand * stubOn * stubLine * (0.20 + 0.80 * texFine);\n\tvec3 rebarCol = vec3(0.23, 0.12, 0.065) * (0.8 + 0.35 * grain) + vec3(0.03, 0.012, 0.0) * smoothstep(0.5, 0.9, mott);\n\tmatCol = mix(matCol, rebarCol, stub * 0.9);\n\tmatCol = mix(matCol, matCol * vec3(0.86, 0.86, 0.84), topKnown * smoothstep(0.972, 0.995, topFrac) * 0.5);\n\n\t// plinth: damp plaster base or limestone ashlar on stone-accent walls\n\tfloat plinthH = mix(0.55, 0.88, sG);\n\tfloat plinth = 1.0 - smoothstep(plinthH - 0.05, plinthH + 0.035, y);\n\tfloat course = floor(y / 0.38);\n\tfloat blockId = floor((hu + mod(course, 2.0) * 0.62) / 1.24);\n\tfloat blockH2 = facHash(vec2(blockId * 3.17 + hp * 0.071, course * 5.3 + 1.7));\n\tvec3 ashlar = limestoneCol * (0.82 + 0.22 * blockH2) * mix(vec3(1.03, 1.01, 0.97), vec3(0.95, 0.97, 1.02), mott);\n\tashlar *= 0.93 + 0.12 * grain;\n\tvec3 plCol = mix(matCol * vec3(0.80, 0.775, 0.74), ashlar, stoneAccent * 0.9);\n\tvec3 wcol = mix(matCol, plCol, plinth);\n\n\t// floor slab shadow lines + limestone string course on stone-accent walls\n\tfloat slabY = baseY - 0.42;\n\tfloat slabPh = fract((y - slabY) / floorH);\n\tfloat dBelow = (slabPh > 0.5) ? (1.0 - slabPh) * floorH : 4.0;\n\tfloat dAbove = slabPh * floorH;\n\tfloat slabShadow = 1.0 - smoothstep(0.0, 0.28, dBelow);\n\tfloat slabHi = 1.0 - smoothstep(0.0, 0.08, dAbove);\n\tfloat slabLine = 1.0 - smoothstep(0.0, 0.05, min(dBelow, dAbove));\n\twcol *= 1.0 - detail * (0.17 * slabShadow + 0.12 * slabLine);\n\twcol += vec3(0.044, 0.041, 0.034) * slabHi * detail;\n\tfloat bandH = 0.15;\n\tfloat bandMask = smoothstep(-0.01, 0.02, dAbove) * (1.0 - smoothstep(bandH - 0.02, bandH + 0.02, dAbove)) * stoneAccent * detail * smoothstep(0.3, 1.0, y);\n\tvec3 bandCol = limestoneCol * (0.90 + 0.14 * facNoise(vec2(hu * 0.9, y * 3.0) + hp));\n\twcol = mix(wcol, bandCol, bandMask * 0.88);\n\twcol *= 1.0 - 0.12 * step(bandH, dAbove) * (1.0 - smoothstep(bandH, bandH + 0.13, dAbove)) * stoneAccent * detail;\n\n\t// weathering: irregular damp base, vertical rain streaks and parapet runoff\n\tfloat dampH = 0.45 + 1.00 * facNoise(vec2(hu * 0.75 + hp * 2.1, 2.7));\n\tfloat dampBase = 1.0 - smoothstep(0.0, dampH, y);\n\tfloat dampWick = smoothstep(0.42, 0.80, facNoise(vec2(hu * 2.3 + hp * 1.1, y * 0.55 + 1.3)));\n\tfloat dampAmt = (0.24 + 0.16 * rawFinish + 0.06 * fChukum) * dampBase * (0.62 + 0.38 * dampWick);\n\twcol *= 1.0 - dampAmt;\n\twcol = mix(wcol, wcol * vec3(0.86, 0.90, 0.84), dampBase * 0.55 * (0.55 + 0.45 * rawFinish));\n\tfloat topFall = isDefaultCream * smoothstep(0.62, 1.0, topFrac);\n\tfloat topStreak = smoothstep(0.52, 0.82, facNoise(vec2(hu * 3.4 + hp * 0.6, 6.4))) * topFall;\n\twcol *= 1.0 - 0.22 * topStreak * detail;\n\twcol *= 1.0 - 0.10 * detail * smoothstep(0.56, 0.86, streak) * smoothstep(0.4, 3.0, y) * (1.0 - 0.25 * rawFinish) * texMid;\n\twcol += vec3(0.042, 0.038, 0.030) * (1.0 - smoothstep(0.0, max(0.06, mpp * 0.45), abs(y - plinthH))) * detail * (0.4 + 0.6 * stoneAccent);\n\n\t// bay and floor grid\n\tfloat colF = (hu + colOff) / bayW;\n\tfloat bay = floor(colF);\n\tfloat u = fract(colF);\n\tfloat wx0 = (u - 0.5) * bayW;\n\tfloat mH1 = facHash(vec2(hp * 0.571 + bay * 3.17 + 11.0, row * 5.71 + nq.x * 2.3 + nq.y * 4.13));\n\tfloat mH2 = facHash(vec2(bay * 7.13 + hp * 0.11, row * 9.27 + 3.1 + nq.x * 1.7));\n\tfloat mH3 = facHash(vec2(bay * 2.91 + hp * 0.37, row * 4.03 + 7.7 + nq.y * 2.9));\n\tfloat dPick = facHash(vec2(mH1 * 31.7 + 2.0, mH2 * 17.3 + 5.0));\n\tfloat visOk = vis * floorOk;\n\n\t// residential ground-floor door selection\n\tfloat doorPick = step(facHash(vec2(hp * 0.57 + bay * 3.17 + 11.0, nq.x * 2.3 + nq.y * 4.1)), 0.15) * (1.0 - isComm);\n\tfloat isBlank = step(mH1, pBlank) * (1.0 - isComm * isGround) * (1.0 - doorPick * isGround);\n\tfloat isBlankSlot = isBlank * step(mH2, 0.22) * (1.0 - isComm * isGround);\n\tfloat isBlankPlain = isBlank - isBlankSlot;\n\tfloat modOn = visOk * (1.0 - isBlankPlain) * (1.0 - isComm * isGround) * (1.0 - doorPick * isGround);\n\n\t// grouped glazing / tall balcony doors / wood screens\n\tfloat gacc = 0.0;\n\tfloat isPair = step(gacc, dPick) * step(dPick, gacc + pPair); gacc += pPair;\n\tfloat isGroup = step(gacc, dPick) * step(dPick, gacc + pGroup); gacc += pGroup;\n\tfloat isTall = step(gacc, dPick) * step(dPick, gacc + pTall) * step(0.5, row); gacc += pTall;\n\tfloat isScreen = step(mH2, pScreen) * max(step(0.5, row), 0.35 * isGround) * (1.0 - isComm * isGround) * (1.0 - isBlank);\n\n\tfloat openW = bayW * mix(0.44, 0.53, mH2);\n\tfloat openH = winH * mix(0.92, 1.06, mH3);\n\tfloat panes = 1.0;\n\tfloat transom = 0.0;\n\topenW = mix(openW, bayW * mix(0.64, 0.72, mH2), isPair);\n\tpanes = mix(panes, 2.0, isPair);\n\topenW = mix(openW, bayW * mix(0.74, 0.84, mH2), isGroup);\n\tpanes = mix(panes, 2.0 + step(0.45, mH3), isGroup);\n\ttransom = max(transom, isGroup * step(0.40, mH2));\n\topenW = mix(openW, bayW * mix(0.40, 0.48, mH2), isTall);\n\topenH = mix(openH, floorH * 0.72, isTall);\n\tpanes = mix(panes, 2.0, isTall * step(0.62, mH3));\n\topenW = mix(openW, bayW * 0.16, isBlankSlot);\n\topenH = mix(openH, winH * 0.55, isBlankSlot);\n\t// wood screens always get a wide opening so boards resolve instead of shimmering\n\topenW = mix(openW, bayW * mix(0.62, 0.72, mH2), isScreen);\n\tpanes = mix(panes, 1.0, isScreen);\n\ttransom *= (1.0 - isScreen);\n\topenW = min(openW, bayW * 0.84);\n\n\tfloat ox = (mH2 - 0.5) * 0.07 * bayW * (1.0 - max(isGroup, isTall));\n\tfloat hx = openW * 0.5;\n\tfloat hy = openH * 0.5;\n\tfloat px = wx0 - ox;\n\tfloat py = v * floorH - hy;\n\n\tvec2 qn = vec2(abs(px), abs(py)) - vec2(hx, hy);\n\tfloat sd = length(max(qn, 0.0)) + min(max(qn.x, qn.y), 0.0);\n\n\t// variable inset depth, surround, reveal and sash widths\n\tfloat inset = mix(0.32, 1.0, facHash(vec2(mH2 * 23.1 + 4.0, mH3 * 11.3 + 2.0)));\n\tinset = mix(inset, min(1.0, inset * 1.22 + 0.10), 0.35 * pCentro + 0.25 * pRes + 0.20 * pCoast + 0.30 * pCondo);\n\tfloat minDim = min(hx, hy);\n\tfloat trimW = max(mix(0.09, 0.15, mH3) * mix(0.85, 1.22, inset) * trimScale, mpp * mix(0.95, 0.70, rawFinish));\n\ttrimW = min(trimW, minDim * 0.24);\n\tfloat revW = max(mix(0.06, 0.14, inset), mpp * 0.62);\n\trevW = min(revW, minDim * 0.17);\n\tfloat frameW = max(mix(0.055, 0.085, mH2), mpp * 0.50);\n\tframeW = min(frameW, minDim * 0.11);\n\n\t// sun direction projected on the wall tangent (sun is roughly +x/+z, above)\n\tfloat sunTan = dot(vec2(0.36, 0.60), tg);\n\tfloat sunSign = sunTan >= 0.0 ? 1.0 : -1.0;\n\n\t// exterior wall shadows: lintel above, sill shadow below, sun-side edge\n\tfloat sideSpan = 1.0 - smoothstep(hx + trimW, hx + trimW + 0.06, abs(px));\n\tfloat aboveD = py - (hy + trimW);\n\tfloat belowD = -(py + hy + trimW);\n\tfloat lintel = (1.0 - smoothstep(0.0, max(0.20, mpp * 0.9), aboveD)) * step(0.0, aboveD) * sideSpan;\n\tfloat sillDrop = (1.0 - smoothstep(0.0, max(0.16, mpp * 0.7), belowD)) * step(0.0, belowD) * sideSpan;\n\twcol *= 1.0 - modOn * detail * (0.24 + 0.12 * inset) * lintel;\n\twcol *= 1.0 - modOn * detail * 0.20 * sillDrop;\n\t// rain runoff streaks below openings and sills\n\tfloat sillRun = (1.0 - smoothstep(0.0, 1.55, belowD)) * step(0.0, belowD) * sideSpan;\n\tfloat dripN = facNoise(vec2(px * 2.3 + bay * 1.9 + hp * 0.41, hp * 0.7 + 2.3));\n\tfloat drip = smoothstep(0.46, 0.76, dripN) * sillRun;\n\twcol *= 1.0 - 0.28 * drip * detail * (0.35 + 0.65 * texMid);\n\twcol *= 1.0 - 0.08 * sillRun * detail;\n\n\tfloat opac = 1.0 - smoothstep(-aa, aa, sd);\n\tfloat trimOuter = 1.0 - smoothstep(-aa, aa, sd - trimW);\n\tfloat trimMask = clamp(trimOuter - opac, 0.0, 1.0);\n\tfloat insideRev = 1.0 - smoothstep(-aa, aa, sd + revW);\n\tfloat revMask = clamp(opac - insideRev, 0.0, 1.0);\n\tfloat insideGlass = 1.0 - smoothstep(-aa, aa, sd + revW + frameW);\n\tfloat frameMask = clamp(insideRev - insideGlass, 0.0, 1.0);\n\n\t// limestone or trim surround, shaded by height (upper edge catches sky/sun)\n\tvec3 surroundCol = mix(trimCol, limestoneCol, stoneAccent * 0.25);\n\tsurroundCol = mix(surroundCol, base * 1.04, 0.20 * (1.0 - stoneAccent) * step(0.72, mH2));\n\tsurroundCol *= 0.86 + 0.24 * smoothstep(0.0, 1.0, (py / max(hy + trimW, 0.1)) * 0.5 + 0.5);\n\tsurroundCol *= 0.94 + 0.12 * facNoise(vec2(hu, y) * 1.4 + hp);\n\twcol = mix(wcol, surroundCol, trimMask * modOn * trimPresent);\n\n\t// sill ledge\n\tfloat sillH = max(0.12, mpp * 0.9);\n\tfloat sillCy = -(hy + sillH * 0.5);\n\tvec2 qs = vec2(abs(px) - (hx + trimW * 1.15), abs(py - sillCy) - sillH * 0.5);\n\tfloat sillSd = length(max(qs, 0.0)) + min(max(qs.x, qs.y), 0.0);\n\tfloat sillMask = (1.0 - smoothstep(-aa, aa, sillSd)) * modOn;\n\tvec3 sillCol = mix(surroundCol, limestoneCol, 0.45 * stoneAccent) * 1.03;\n\twcol = mix(wcol, sillCol, sillMask);\n\n\t// reveal jambs: dark on top and sun side, bounce-lit on bottom/opposite\n\tfloat rnx = px / max(hx, 0.1);\n\tfloat rny = py / max(hy, 0.1);\n\tvec3 revBase = mix(base, surroundCol, 0.55) * 0.56;\n\tfloat revShade = 1.0 - 0.55 * inset * smoothstep(0.05, 0.85, rny);\n\trevShade *= 1.0 - 0.38 * inset * smoothstep(0.10, 0.90, rnx * sunSign);\n\trevShade += 0.16 * (1.0 - smoothstep(0.0, 0.50, rny));\n\tvec3 revCol = revBase * clamp(revShade, 0.28, 1.22);\n\twcol = mix(wcol, revCol, revMask * modOn);\n\n\t// sash frame: same family as the surround so layers read as one bevel, not glyphs\n\tvec3 frameCol = surroundCol * mix(0.86, 0.98, mH2);\n\tframeCol = mix(frameCol, darkCol, step(0.70, mH2) * 0.55 * (1.0 - isScreen));\n\tframeCol = mix(frameCol, teakCol * 0.95, isScreen * 0.85);\n\tfloat gx = max(hx - revW - frameW, 0.05);\n\tfloat gy = max(hy - revW - frameW, 0.05);\n\tfloat nx = clamp(px / gx, -1.0, 1.0);\n\tfloat ny = clamp(py / gy, -1.0, 1.0);\n\tvec3 frameShade = frameCol * (0.86 + 0.22 * smoothstep(-1.0, 1.0, ny));\n\twcol = mix(wcol, frameShade, frameMask * modOn);\n\n\t// glass interior with strong recess shadow (top + sun side)\n\tvec3 skyTint = mix(uGlassLow, uGlassHigh, 0.25 + 0.35 * mH2);\n\tvec3 interior = mix(vec3(0.030, 0.040, 0.048), skyTint * 0.58, 0.30 + 0.14 * mH2);\n\tinterior *= mix(0.74, 1.28, mH3);\n\tfloat cur = step(0.68, facHash(vec2(mH1 * 37.0, mH3 * 19.0 + row * 2.0)));\n\tinterior = mix(interior, mix(vec3(0.13, 0.12, 0.10), vec3(0.22, 0.20, 0.17), mH2), cur * 0.48);\n\tfloat topSh = smoothstep(0.05, 0.90, ny);\n\tfloat sideSh = smoothstep(0.10, 0.95, nx * sunSign);\n\tfloat deepAmt = inset * (0.55 + 0.45 * pCentro);\n\tinterior *= 1.0 - deepAmt * (0.46 * topSh + 0.28 * sideSh);\n\tinterior += skyTint * 0.055 * deepAmt * smoothstep(0.10, 0.90, -ny) * smoothstep(0.10, 0.90, -nx * sunSign);\n\tinterior = mix(interior, skyTint * 0.50, 0.52 * darkWall);\n\n\t// wood screen overlay: teak boards (vertical or horizontal) with dark gaps\n\tfloat slatPeriod = max(0.42, mpp * 2.8);\n\tfloat horiz = step(0.55, mH3);\n\tfloat sc = mix(px, py, horiz);\n\tfloat sf = fract(sc / slatPeriod + 0.5);\n\tfloat slatId = floor(sc / slatPeriod + 0.5);\n\tfloat boardH = facHash(vec2(slatId * 1.7, hp * 0.09 + mH1 * 3.0));\n\tfloat board = step(sf, 0.66);\n\tvec3 woodCol = mix(vec3(0.40, 0.245, 0.125), vec3(0.58, 0.38, 0.20), boardH);\n\twoodCol *= 0.84 + 0.22 * smoothstep(0.0, 0.66, sf);\n\tvec3 screenCol = mix(interior * 0.50, woodCol, board);\n\tscreenCol *= 1.0 - deepAmt * (0.34 * topSh + 0.20 * sideSh);\n\tvec3 glassCol = mix(interior, screenCol, isScreen);\n\n\t// grouped-glazing mullions and transom\n\tfloat mullW = max(mix(0.045, 0.11, isPair * mH2), mpp * 0.55);\n\tfloat mullMask = 0.0;\n\tif (panes >= 1.5) {\n\t\tfloat paneW = max((2.0 * gx) / panes, 0.05);\n\t\tfloat fx = (px + gx) / paneW;\n\t\tfloat k = floor(fx);\n\t\tfloat distEdge = min(fract(fx), 1.0 - fract(fx)) * paneW;\n\t\tfloat hasDiv = step(0.5, k) * step(k, panes - 0.5);\n\t\tmullMask = max(mullMask, (1.0 - smoothstep(mullW - aa, mullW + aa, distEdge)) * hasDiv);\n\t}\n\tif (transom > 0.5) {\n\t\tmullMask = max(mullMask, 1.0 - smoothstep(mullW - aa, mullW + aa, abs(py - gy * 0.44)));\n\t}\n\tmullMask *= (1.0 - 0.55 * isScreen);\n\n\twcol = mix(wcol, glassCol, insideGlass * modOn);\n\twcol = mix(wcol, frameShade * 0.92, mullMask * insideGlass * modOn);\n\n\t// commercial storefronts on ground floors of commercial walls\n\tfloat cB = 0.26;\n\tfloat cH = min(floorH * 0.80, 2.48);\n\tfloat cw = bayW * 0.80;\n\tfloat cy = y - (cB + cH * 0.5);\n\tvec2 qc = vec2(abs(px), abs(cy)) - vec2(cw * 0.5, cH * 0.5);\n\tfloat cSd = length(max(qc, 0.0)) + min(max(qc.x, qc.y), 0.0);\n\tfloat cIn = 1.0 - smoothstep(-aa, aa, cSd);\n\tfloat cFrameW = max(0.11, mpp * 1.05);\n\tfloat cFrameOut = 1.0 - smoothstep(-aa, aa, cSd - cFrameW);\n\tfloat cRing = clamp(cFrameOut - cIn, 0.0, 1.0);\n\tfloat commMask = isComm * step(y, cB + cH + 0.30) * visOk;\n\tvec3 shopFrame = mix(vec3(0.09, 0.10, 0.10), teakCol * 0.72, step(0.45, sD));\n\tshopFrame = mix(shopFrame, mix(limestoneCol, trimCol, 0.25) * 0.92, step(0.78, sD) * (0.35 + 0.45 * pCentro) * (0.4 + 0.6 * stoneAccent));\n\t// shop piers: limestone on stone-accent walls, otherwise wall-coloured plaster\n\tfloat pierX = smoothstep(bayW * 0.40, bayW * 0.46, abs(wx0));\n\tfloat pierMask = pierX * isComm * step(y, cB + cH + 0.50) * visOk;\n\tvec3 pierCol = mix(base * (0.92 + 0.10 * facNoise(vec2(hu, y) * 1.3 + hp)), limestoneCol * (0.86 + 0.14 * facNoise(vec2(hu, y) * 1.3 + hp)), stoneAccent * 0.9);\n\twcol = mix(wcol, pierCol, pierMask * (0.55 + 0.35 * stoneAccent));\n\tvec2 cr = vec2(clamp(px / max(cw * 0.5, 0.1) * 0.5 + 0.5, 0.0, 1.0), clamp(cy / max(cH, 0.1) * 0.5 + 0.5, 0.0, 1.0));\n\tvec3 shopGlass = mix(uGlassLow, uGlassHigh, 0.34 + 0.38 * cr.y) * 0.72;\n\tshopGlass *= 0.84 + 0.24 * smoothstep(0.05, 0.55, cr.y);\n\tshopGlass = mix(shopGlass, vec3(0.032, 0.042, 0.048), 0.20 + 0.22 * mH1);\n\tfloat paneN = 2.0 + floor(mH2 * 2.0);\n\tfloat paneF = fract(cr.x * paneN);\n\tfloat divM = 1.0 - smoothstep(0.035, 0.07, min(paneF, 1.0 - paneF) / paneN * cw);\n\tfloat transM = 1.0 - smoothstep(0.03, 0.06, abs(cr.y - 0.78) * cH);\n\tfloat botY = cy + cH * 0.5;\n\tfloat kickM = 1.0 - smoothstep(0.20 - aa, 0.20 + aa, botY);\n\tfloat signY0 = cB + cH + 0.06;\n\tfloat signX = 1.0 - smoothstep(bayW * 0.43, bayW * 0.43 + aa, abs(px));\n\tfloat signM = (smoothstep(signY0 - aa, signY0 + aa, y) - smoothstep(signY0 + 0.48 - aa, signY0 + 0.48 + aa, y)) * signX * isComm * visOk;\n\tfloat signH = facHash(vec2(bay * 5.3 + hp * 0.2, cB * 7.7 + 1.0));\n\tvec3 signCol = mix(vec3(0.62, 0.24, 0.10), vec3(0.05, 0.40, 0.42), step(0.2, signH));\n\tsignCol = mix(signCol, vec3(0.78, 0.54, 0.16), step(0.4, signH));\n\tsignCol = mix(signCol, vec3(0.87, 0.83, 0.73), step(0.6, signH));\n\tsignCol = mix(signCol, vec3(0.20, 0.13, 0.08), step(0.82, signH));\n\tsignCol *= 0.88 + 0.20 * facNoise(vec2(px, y) * 1.2 + bay * 3.0);\n\tfloat awnProb = 0.55 * pCentro + 0.35 * pRes + 0.12 * pFront + 0.25 * pCoast + 0.22 * pCondo;\n\tfloat awnOn = step(1.0 - awnProb, signH);\n\tfloat awnM = (smoothstep(cB + cH - 0.52 - aa, cB + cH - 0.52 + aa, y) - smoothstep(cB + cH - aa, cB + cH + aa, y)) * (1.0 - smoothstep(cw * 0.5 + 0.18, cw * 0.5 + 0.24, abs(px))) * isComm * visOk;\n\tvec3 awnCol = mix(vec3(0.62, 0.27, 0.14), vec3(0.88, 0.83, 0.72), step(0.5, fract(px * 1.55 + bay * 0.5)));\n\twcol = mix(wcol, signCol, signM * smoothstep(0.08, 0.30, detail));\n\twcol = mix(wcol, shopFrame, cRing * commMask);\n\twcol = mix(wcol, shopGlass, cIn * commMask);\n\twcol = mix(wcol, shopFrame, clamp(divM + transM, 0.0, 1.0) * cIn * commMask);\n\twcol = mix(wcol, mix(pierCol, teakCol, 0.45) * 0.72, kickM * cIn * commMask);\n\twcol = mix(wcol, awnCol, awnM * awnOn * 0.92);\n\n\t// ground-floor residential wooden door with limestone/trim surround\n\tfloat doorHalfW = 0.46;\n\tfloat dBot = 0.03, dTop = 2.18;\n\tfloat dy = y - (dBot + dTop) * 0.5;\n\tvec2 qd = vec2(abs(px), abs(dy)) - vec2(doorHalfW, (dTop - dBot) * 0.5);\n\tfloat dSd = length(max(qd, 0.0)) + min(max(qd.x, qd.y), 0.0);\n\tfloat dIn = 1.0 - smoothstep(-aa, aa, dSd);\n\tfloat dSurW = max(0.13, mpp * 1.0);\n\tfloat dOut = 1.0 - smoothstep(-aa, aa, dSd - dSurW);\n\tfloat dRing = clamp(dOut - dIn, 0.0, 1.0);\n\tfloat doorActive = doorPick * visOk * step(y, dTop + 1.45);\n\tvec3 dFrame = mix(trimCol, limestoneCol, 0.45 * stoneAccent);\n\tvec3 dPanel = mix(vec3(0.20, 0.135, 0.085), teakCol, 0.35) * (0.86 + 0.24 * facNoise(vec2(px * 4.0, y * 1.6)));\n\twcol = mix(wcol, dFrame, dRing * doorActive);\n\twcol = mix(wcol, dPanel, dIn * doorActive);\n\twcol *= 1.0 - 0.15 * (1.0 - smoothstep(0.10, 0.30, abs(dy) / max(dTop - dBot, 0.1) * 2.0)) * dIn * doorActive;\n\n\t// soft blend with the previous renderer outside the pilot fade\n\treturn mix(origWall, wcol, siteMask);\n}\nvec3 cityFacadeRoof(vec3 col, vec3 P, vec3 N, float dist) {\n\tvec3 origRoof = col * (1.05 + 0.035 * sin(P.x * 0.6 + P.z * 0.8));\n\tfloat siteMask = facadeZoneWeight(P.xz);\n\tif (siteMask < 0.002) return origRoof;\n\tvec3 nW = normalize(N);\n\tvec2 q = P.xz;\n\tfloat detail = 1.0 - smoothstep(560.0, 1350.0, dist);\n\tfloat mpp = clamp(max(length(dFdx(P)), length(dFdy(P))), 0.02, 0.9);\n\tvec3 gn = normalize(cross(dFdx(P), dFdy(P)) + vec3(0.0, 1e-5, 0.0));\n\tfloat cap = 1.0 - smoothstep(0.93, 0.975, abs(gn.y));\n\n\t// flat roof: clean warm concrete with structured marks instead of cloudy blotches\n\tvec3 flatC = col;\n\tfloat tone = facNoise(q * 0.05 + 4.1) * 0.55 + facNoise(q * 0.15 + 9.3) * 0.45;\n\tflatC *= 0.955 + 0.07 * tone;\n\tflatC *= mix(vec3(1.02, 1.005, 0.975), vec3(0.985, 0.995, 1.015), tone);\n\n\t// sparse rectangular repair patches with crisp edges and slight tone difference\n\tvec2 patchP = vec2(q.x * 0.21, q.y * 0.27) + vec2(3.7, 8.1);\n\tvec2 pcell = floor(patchP), pf = fract(patchP);\n\tfloat patchRole = facHash(pcell + 17.0);\n\tfloat patchOn = step(0.82, patchRole);\n\tfloat edgeIn = smoothstep(0.03, 0.09, min(min(pf.x, 1.0 - pf.x), min(pf.y, 1.0 - pf.y)));\n\tvec3 patchTint = mix(vec3(0.88, 0.86, 0.81), vec3(0.72, 0.73, 0.73), facHash(pcell + 31.0));\n\tflatC *= mix(vec3(1.0), patchTint, patchOn * edgeIn * detail * 0.64);\n\t// crisp patch border shadow\n\tfloat pEdge = 1.0 - smoothstep(0.0, 0.035, min(min(abs(pf.x - 0.03), abs(pf.x - 0.97)), min(abs(pf.y - 0.03), abs(pf.y - 0.97))));\n\tflatC *= 1.0 - 0.07 * patchOn * pEdge * detail;\n\n\t// directional runoff streaks along the prevailing weather direction\n\tvec2 qd = vec2(dot(q, vec2(0.72, 0.69)), dot(q, vec2(-0.69, 0.72)));\n\tfloat runA = facNoise(vec2(qd.x * 1.25, qd.y * 0.10) + 5.0);\n\tfloat runB = facNoise(vec2(qd.x * 2.3 + 2.0, qd.y * 0.07 + 11.0));\n\tfloat runoff = smoothstep(0.60, 0.74, runA) * 0.65 + smoothstep(0.66, 0.78, runB) * 0.45;\n\tflatC *= 1.0 - 0.18 * runoff * detail;\n\t// sparse small damp spots with tighter edges\n\tfloat damp = smoothstep(0.69, 0.77, facNoise(q * 0.24 + 1.7)) * smoothstep(0.55, 0.66, facNoise(q * 0.55 + 7.3));\n\tflatC *= 1.0 - 0.16 * damp * detail;\n\tflatC *= 1.0 + 0.035 * (facNoise(q * 2.1 + 19.7) - 0.5) * detail;\n\tflatC *= 0.965;\n\n\t// parapet coping: bright warm limestone edge with light dust and chipping\n\tvec3 capC = col;\n\tfloat cn = facNoise(q * 0.9 + 7.7);\n\tcapC *= 0.98 + 0.06 * cn;\n\tcapC = mix(capC, vec3(0.79, 0.725, 0.60) * 1.03, 0.22);\n\tcapC *= 1.12;\n\tcapC += vec3(0.030, 0.027, 0.022) * detail;\n\tcapC *= 1.0 + 0.06 * (facNoise(q * 2.7) - 0.5) * detail;\n\tvec3 outC = mix(flatC, capC, cap);\n\treturn mix(origRoof, outC, siteMask);\n}\n`;\nconst CITY_ZONE_U = (() => {\n\tconst blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, THREE.RGBAFormat);\n\tblank.flipY = false; blank.colorSpace = THREE.NoColorSpace;\n\tblank.magFilter = THREE.NearestFilter; blank.minFilter = THREE.NearestFilter; blank.generateMipmaps = false; blank.needsUpdate = true;\n\tconst u = {\n\t\tuZonesTex: { value: blank },\n\t\tuZonesRect: { value: new THREE.Vector4(-5250, -6800, 0.00009009009009009009, 0.00007352941176470588) },\n\t};\n\ttry {\n\t\tnew THREE.TextureLoader().load(ASSET_BASE + \"shared/zones.png\", (tex) => {\n\t\t\ttex.flipY = false; tex.colorSpace = THREE.NoColorSpace;\n\t\t\ttex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearFilter;\n\t\t\ttex.generateMipmaps = false; tex.wrapS = THREE.ClampToEdgeWrapping; tex.wrapT = THREE.ClampToEdgeWrapping;\n\t\t\ttex.needsUpdate = true;\n\t\t\tu.uZonesTex.value = tex;\n\t\t}, undefined, () => {});\n\t} catch (_) {}\n\treturn u;\n})();\nfunction patchBuildingMaterial(mat) {\n\tmat.onBeforeCompile = (shader) => {\n\t\tshader.uniforms.uZonesTex = CITY_ZONE_U.uZonesTex;\n\t\tshader.uniforms.uZonesRect = CITY_ZONE_U.uZonesRect;\n\t\tshader.uniforms.uGlassLow = WORLD_U.uGlassLow;\n\t\tshader.uniforms.uGlassHigh = WORLD_U.uGlassHigh;\n\t\tshader.uniforms.uWarmWindow = WORLD_U.uWarmWindow;\n",
		"city realism runtime hunk 15",
	);
	out = replaceOnce(
		out,
		"\t\tshader.uniforms.uTime = WORLD_U.uTime;\n\t\tshader.uniforms.uCloudShadeOn = WORLD_U.uCloudShadeOn;\n\t\tshader.uniforms.uCloudShadeAmt = WORLD_U.uCloudShadeAmt;\n\t\tshader.vertexShader = shader.vertexShader\n\t\t\t.replace(\"#include <common>\", \"#include <common>\\nvarying vec3 vCityWPos;\\nvarying vec3 vCityWNrm;\")\n\t\t\t.replace(\"#include <begin_vertex>\", \"#include <begin_vertex>\\nvCityWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\\nvCityWNrm = normalize(mat3(modelMatrix) * objectNormal);\");\n\t\tshader.fragmentShader = shader.fragmentShader\n\t\t\t.replace(\"#include <common>\", \"#include <common>\\nvarying vec3 vCityWPos;\\nvarying vec3 vCityWNrm;\\nuniform vec3 uGlassLow; uniform vec3 uGlassHigh; uniform vec3 uWarmWindow; uniform float uWindowLevel; uniform float uWindowsOn;\\nfloat gCityGlass; vec3 gCityGlassOrig;\\n\" + CLOUD_SHADE_COMMON)\n\t\t\t.replace(\"#include <color_fragment>\", `#include <color_fragment>\n{\n\tfloat cityLum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));\n",
		"\t\tshader.uniforms.uTime = WORLD_U.uTime;\n\t\tshader.uniforms.uCloudShadeOn = WORLD_U.uCloudShadeOn;\n\t\tshader.uniforms.uCloudShadeAmt = WORLD_U.uCloudShadeAmt;\n\t\tshader.uniforms.uDamp = WORLD_U.uDamp;\n\t\tshader.vertexShader = shader.vertexShader\n\t\t\t.replace(\"#include <common>\", \"#include <common>\\nvarying vec3 vCityWPos;\\nvarying vec3 vCityWNrm;\")\n\t\t\t.replace(\"#include <begin_vertex>\", \"#include <begin_vertex>\\nvCityWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\\nvCityWNrm = normalize(mat3(modelMatrix) * objectNormal);\");\n\t\tshader.fragmentShader = shader.fragmentShader\n\t\t\t.replace(\"#include <common>\", \"#include <common>\\nvarying vec3 vCityWPos;\\nvarying vec3 vCityWNrm;\\nuniform vec3 uGlassLow; uniform vec3 uGlassHigh; uniform vec3 uWarmWindow; uniform float uWindowLevel; uniform float uWindowsOn;\\nfloat gCityGlass; vec3 gCityGlassOrig;\\n\" + CITY_FACADE_V2_GLSL + \"\\n\" + CLOUD_SHADE_COMMON)\n\t\t\t.replace(\"#include <color_fragment>\", `#include <color_fragment>\n{\n\tfloat cityLum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));\n",
		"city realism runtime hunk 16",
	);
	out = replaceOnce(
		out,
		"\t\tvec3 skyRef = mix(uGlassLow, uGlassHigh, 0.30 + 0.55 * gr);\n\t\tdiffuseColor.rgb = mix(diffuseColor.rgb, skyRef, 0.62);\n\t} else if (abs(vCityWNrm.y) < 0.55) {\n\t\tif (cityNear > 0.001) {\n\t\t\tfloat grain = sin(vCityWPos.x * 3.9 + vCityWPos.y * 3.1) * sin(vCityWPos.z * 3.7 + vCityWPos.y * 2.3);\n\t\t\tfloat fy = fract(vCityWPos.y / 3.0);\n\t\t\tfloat storeyLine = 1.0 - smoothstep(0.0, 0.05, min(fy, 1.0 - fy));\n\t\t\tfloat plinth = 1.0 - smoothstep(0.05, 1.25, vCityWPos.y);\n\t\t\tdiffuseColor.rgb *= 1.0 + cityNear * (0.035 * grain - 0.07 * storeyLine - 0.075 * plinth + 0.045);\n\t\t} else {\n\t\t\tdiffuseColor.rgb *= 1.04;\n\t\t}\n\t} else {\n\t\tdiffuseColor.rgb *= 1.05 + 0.035 * sin(vCityWPos.x * 0.6 + vCityWPos.z * 0.8);\n\t}\n\t${cloudShadeFactorExpr(\"vCityWPos\")}\n}`)\n",
		"\t\tvec3 skyRef = mix(uGlassLow, uGlassHigh, 0.30 + 0.55 * gr);\n\t\tdiffuseColor.rgb = mix(diffuseColor.rgb, skyRef, 0.62);\n\t} else if (abs(vCityWNrm.y) < 0.55) {\n\t\tdiffuseColor.rgb = cityFacadeWall(diffuseColor.rgb, vCityWPos, vCityWNrm, cityDist);\n\t} else {\n\t\tdiffuseColor.rgb = cityFacadeRoof(diffuseColor.rgb, vCityWPos, vCityWNrm, cityDist);\n\t}\n\t${cloudShadeFactorExpr(\"vCityWPos\")}\n}`)\n",
		"city realism runtime hunk 17",
	);
	out = replaceOnce(
		out,
		"\t}\n}`)\n\t};\n\tmat.customProgramCacheKey = () => \"city-building-v4-p2a\";\n}\nfunction patchGroundMaterial(mat) {\n\t// Ground tiles overlap the vector ocean mesh (0.45 m above the tile plane). At high\n",
		"\t}\n}`)\n\t};\n\tmat.customProgramCacheKey = () => \"city-building-v4-p2a-facades2\";\n}\nfunction patchGroundMaterial(mat) {\n\t// Ground tiles overlap the vector ocean mesh (0.45 m above the tile plane). At high\n",
		"city realism runtime hunk 18",
	);
	out = replaceOnce(
		out,
		"\t\tshader.uniforms.uTime = WORLD_U.uTime;\n\t\tshader.uniforms.uCloudShadeOn = WORLD_U.uCloudShadeOn;\n\t\tshader.uniforms.uCloudShadeAmt = WORLD_U.uCloudShadeAmt;\n\t\tshader.vertexShader = shader.vertexShader\n\t\t\t.replace(\"#include <common>\", \"#include <common>\\nvarying vec3 vCityGPos;\")\n\t\t\t.replace(\"#include <begin_vertex>\", \"#include <begin_vertex>\\nvCityGPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\");\n",
		"\t\tshader.uniforms.uTime = WORLD_U.uTime;\n\t\tshader.uniforms.uCloudShadeOn = WORLD_U.uCloudShadeOn;\n\t\tshader.uniforms.uCloudShadeAmt = WORLD_U.uCloudShadeAmt;\n\t\tshader.uniforms.uDamp = WORLD_U.uDamp;\n\t\tshader.vertexShader = shader.vertexShader\n\t\t\t.replace(\"#include <common>\", \"#include <common>\\nvarying vec3 vCityGPos;\")\n\t\t\t.replace(\"#include <begin_vertex>\", \"#include <begin_vertex>\\nvCityGPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\");\n",
		"city realism runtime hunk 19",
	);
	out = replaceOnce(
		out,
		"\t\tshader.uniforms.uWindStrength = WORLD_U.uWindStrength;\n\t\tshader.uniforms.uCloudShadeOn = WORLD_U.uCloudShadeOn;\n\t\tshader.uniforms.uCloudShadeAmt = WORLD_U.uCloudShadeAmt;\n\t\tshader.vertexShader = shader.vertexShader\n\t\t\t.replace(\"#include <common>\", \"#include <common>\\nattribute vec4 aCanopy;\\nvarying vec3 vCanopyWorld;\\nvarying float vCanopyShade;\\n\" + WIND_COMMON)\n\t\t\t.replace(\"#include <begin_vertex>\", `#include <begin_vertex>\n",
		"\t\tshader.uniforms.uWindStrength = WORLD_U.uWindStrength;\n\t\tshader.uniforms.uCloudShadeOn = WORLD_U.uCloudShadeOn;\n\t\tshader.uniforms.uCloudShadeAmt = WORLD_U.uCloudShadeAmt;\n\t\tshader.uniforms.uDamp = WORLD_U.uDamp;\n\t\tshader.vertexShader = shader.vertexShader\n\t\t\t.replace(\"#include <common>\", \"#include <common>\\nattribute vec4 aCanopy;\\nvarying vec3 vCanopyWorld;\\nvarying float vCanopyShade;\\n\" + WIND_COMMON)\n\t\t\t.replace(\"#include <begin_vertex>\", `#include <begin_vertex>\n",
		"city realism runtime hunk 20",
	);
	out = replaceOnce(
		out,
		"\t\tshader.uniforms.uWindStrength = WORLD_U.uWindStrength;\n\t\tshader.uniforms.uCloudShadeOn = WORLD_U.uCloudShadeOn;\n\t\tshader.uniforms.uCloudShadeAmt = WORLD_U.uCloudShadeAmt;\n\t\tshader.vertexShader = shader.vertexShader\n\t\t\t.replace(\"#include <common>\", \"#include <common>\\nuniform vec3 uNearCam;\\nuniform float uFadeBase;\\nvarying float vNearFade;\\nvarying vec3 vCloudW;\\n\" + windDecl + WIND_COMMON + (opts.sway ? \"\" : \"\"))\n\t\t\t.replace(\"#include <begin_vertex>\", `#include <begin_vertex>\n",
		"\t\tshader.uniforms.uWindStrength = WORLD_U.uWindStrength;\n\t\tshader.uniforms.uCloudShadeOn = WORLD_U.uCloudShadeOn;\n\t\tshader.uniforms.uCloudShadeAmt = WORLD_U.uCloudShadeAmt;\n\t\tshader.uniforms.uDamp = WORLD_U.uDamp;\n\t\tshader.vertexShader = shader.vertexShader\n\t\t\t.replace(\"#include <common>\", \"#include <common>\\nuniform vec3 uNearCam;\\nuniform float uFadeBase;\\nvarying float vNearFade;\\nvarying vec3 vCloudW;\\n\" + windDecl + WIND_COMMON + (opts.sway ? \"\" : \"\"))\n\t\t\t.replace(\"#include <begin_vertex>\", `#include <begin_vertex>\n",
		"city realism runtime hunk 21",
	);
	out = replaceOnce(
		out,
		"\t\tshader.uniforms.uWindStrength = WORLD_U.uWindStrength;\n\t\tshader.uniforms.uCloudShadeOn = WORLD_U.uCloudShadeOn;\n\t\tshader.uniforms.uCloudShadeAmt = WORLD_U.uCloudShadeAmt;\n\t\tshader.vertexShader = shader.vertexShader\n\t\t\t.replace(\"#include <common>\", \"#include <common>\\nattribute float sway;\\nvarying vec3 vCloudW;\\n\" + WIND_COMMON)\n\t\t\t.replace(\"#include <begin_vertex>\", `#include <begin_vertex>\n",
		"\t\tshader.uniforms.uWindStrength = WORLD_U.uWindStrength;\n\t\tshader.uniforms.uCloudShadeOn = WORLD_U.uCloudShadeOn;\n\t\tshader.uniforms.uCloudShadeAmt = WORLD_U.uCloudShadeAmt;\n\t\tshader.uniforms.uDamp = WORLD_U.uDamp;\n\t\tshader.vertexShader = shader.vertexShader\n\t\t\t.replace(\"#include <common>\", \"#include <common>\\nattribute float sway;\\nvarying vec3 vCloudW;\\n\" + WIND_COMMON)\n\t\t\t.replace(\"#include <begin_vertex>\", `#include <begin_vertex>\n",
		"city realism runtime hunk 22",
	);
	out = replaceOnce(
		out,
		"\t\t\tconst T = tierRich ? T_RICH : T_MID;\n\t\t\tif (px < T * 0.78) continue;\n\t\t\tconst wxw = x0 + ax[i] * 0.1, wzw = z0 + az[i] * 0.1;\n\t\t\tconst qxi = Math.round(wxw * 10), qzi = Math.round(wzw * 10);\n\t\t\tif (px >= T_MID * 0.78) {\n\t\t\t\tconst item = {\n",
		"\t\t\tconst T = tierRich ? T_RICH : T_MID;\n\t\t\tif (px < T * 0.78) continue;\n\t\t\tconst wxw = x0 + ax[i] * 0.1, wzw = z0 + az[i] * 0.1;\n\t\t\t/* CANOPY-LAYER:near-tree */\n\t\t\tif (state.canopyLayer && typeof state.canopyLayer.nativeHiddenAt === \"function\" && state.canopyLayer.nativeHiddenAt(wxw, wzw)) continue;\n\t\t\tconst qxi = Math.round(wxw * 10), qzi = Math.round(wzw * 10);\n\t\t\tif (px >= T_MID * 0.78) {\n\t\t\t\tconst item = {\n",
		"city realism runtime hunk 23",
	);
	out = replaceOnce(
		out,
		"\t\t\tconst dist = Math.sqrt(hd2 + camY * camY);\n\t\t\tconst px = crown / (dist * 0.84805);\n\t\t\tif (px < T_FLOWER * 0.78) continue;\n\t\t\tconst qx = Math.round((x0 + lx) * 10), qz = Math.round((z0 + lz) * 10);\n\t\t\tconst key = `t-${qx}-${qz}`;\n\t\t\tif (hash32(key + \"|bloom\") / 4294967296 > 0.085) continue;\n",
		"\t\t\tconst dist = Math.sqrt(hd2 + camY * camY);\n\t\t\tconst px = crown / (dist * 0.84805);\n\t\t\tif (px < T_FLOWER * 0.78) continue;\n\t\t\t/* CANOPY-LAYER:near-flower */\n\t\t\tif (state.canopyLayer && typeof state.canopyLayer.nativeHiddenAt === \"function\" && state.canopyLayer.nativeHiddenAt(x0 + lx, z0 + lz)) continue;\n\t\t\tconst qx = Math.round((x0 + lx) * 10), qz = Math.round((z0 + lz) * 10);\n\t\t\tconst key = `t-${qx}-${qz}`;\n\t\t\tif (hash32(key + \"|bloom\") / 4294967296 > 0.085) continue;\n",
		"city realism runtime hunk 24",
	);
	out = replaceOnce(
		out,
		"\t_layerFx.streetlights = !!fx.streetlights;\n\t_layerFx.rooflife = !!fx.rooflife;\n\t_layerFx.ambient = !!fx.ambient; _layerFx.cloudshade = !!fx.cloudshade; _layerFx.wind = !!fx.wind; _layerFx.surf = !!fx.surf;\n\treturn _layerFx;\n}\n// P2B integration: update every registered world layer from the one shared clock.\n",
		"\t_layerFx.streetlights = !!fx.streetlights;\n\t_layerFx.rooflife = !!fx.rooflife;\n\t_layerFx.ambient = !!fx.ambient; _layerFx.cloudshade = !!fx.cloudshade; _layerFx.wind = !!fx.wind; _layerFx.surf = !!fx.surf;\n\t{\n\t\tconst _peopleOn = fx.people === undefined ? true : !!fx.people;\n\t\t_layerFx.people = _peopleOn && ok && !state.hidden;\n\t\t_layerFx.coastBoats = !!(fx.boats !== false && fx.boat !== false) && ok && !state.hidden;\n\t}\n\treturn _layerFx;\n}\n// P2B integration: update every registered world layer from the one shared clock.\n",
		"city realism runtime hunk 25",
	);
	out = replaceOnce(
		out,
		"\tconst fx = effectiveLayerEffects(w.effects);\n\tconst hour = localHourAt(w.clock);\n\tconst args = { time: t, hour, night, camera: v ? v.camera : null, effects: fx };\n\tfor (const key of [\"land\", \"marine\", \"cityLights\", \"roofLife\"]) {\n\t\tconst layer = layers[key];\n\t\tif (layer && typeof layer.update === \"function\") {\n\t\t\ttry {\n",
		"\tconst fx = effectiveLayerEffects(w.effects);\n\tconst hour = localHourAt(w.clock);\n\tconst args = { time: t, hour, night, camera: v ? v.camera : null, effects: fx };\n\tfor (const key of [\"land\", \"marine\", \"cityLights\", \"roofLife\", \"vehicles\", \"people\", \"coast\"]) {\n\t\tconst layer = layers[key];\n\t\tif (layer && typeof layer.update === \"function\") {\n\t\t\ttry {\n",
		"city realism runtime hunk 26",
	);
	out = replaceOnce(
		out,
		"\t\tconst L = w.light;\n\t\tconst amb = state.ambient.running ? `ambient ${AMBIENT_FPS_CAP} fps cap` : `ambient paused (${state.ambient.pausedReason})`;\n\t\tst.textContent = `${w.clock.label} \u00b7 sun ${L.cel.sun.azimuth.toFixed(0)}\u00b0/${L.cel.sun.elevation.toFixed(0)}\u00b0 \u00b7 ${L.source} \u00b7 ${w.phaseLabel || \"\"} \u00b7 ${amb} \u00b7 frames ${state.metrics.ambientFrames}`;\n\t}\n\tfor (const b of el.querySelectorAll(\"[data-clock]\")) b.setAttribute(\"aria-pressed\", w.clock.mode === \"live\" ? String(b.dataset.clock === \"live\") : String(w.clock.preset === b.dataset.clock));\n\tfor (const c of el.querySelectorAll(\"[data-fx]\")) c.checked = !!w.effects[c.dataset.fx];\n",
		"\t\tconst L = w.light;\n\t\tconst amb = state.ambient.running ? `ambient ${AMBIENT_FPS_CAP} fps cap` : `ambient paused (${state.ambient.pausedReason})`;\n\t\tst.textContent = `${w.clock.label} \u00b7 sun ${L.cel.sun.azimuth.toFixed(0)}\u00b0/${L.cel.sun.elevation.toFixed(0)}\u00b0 \u00b7 ${L.source} \u00b7 ${w.phaseLabel || \"\"} \u00b7 ${amb} \u00b7 frames ${state.metrics.ambientFrames}`;\n\t\tif (w.conditions && w.conditions.applied) st.textContent += \" \u00b7 weather \" + w.conditions.observedAt + \" \u00b7 \" + ATLAS_CONDITIONS_ATTRIBUTION;\n\t}\n\tfor (const b of el.querySelectorAll(\"[data-clock]\")) b.setAttribute(\"aria-pressed\", w.clock.mode === \"live\" ? String(b.dataset.clock === \"live\") : String(w.clock.preset === b.dataset.clock));\n\tfor (const c of el.querySelectorAll(\"[data-fx]\")) c.checked = !!w.effects[c.dataset.fx];\n",
		"city realism runtime hunk 27",
	);
	out = replaceOnce(
		out,
		"\tstate.materials = { treeMat, forestMat, buildingMat, roadMat };\n\tstate.fallbackRoot = fallbackRoot;\n\tstate.view = { renderer, scene, camera, hemi, sun, sky, horizon, ocean, oceanMat, horizonMat, sectorRoot, fallbackRoot, canvas };\n\tcreateAmbientLife(scene);\n\trefreshWorld(true);\n\tapplyWorldTimeUniforms();\n\tensureSkyCloudTexture();\n",
		"\tstate.materials = { treeMat, forestMat, buildingMat, roadMat };\n\tstate.fallbackRoot = fallbackRoot;\n\tstate.view = { renderer, scene, camera, hemi, sun, sky, horizon, ocean, oceanMat, horizonMat, sectorRoot, fallbackRoot, canvas };\n\tstate.requestRender = requestRender; /* COAST-CITY:request */\n\tcreateAmbientLife(scene);\n\t/* COAST-CITY:attach */\n\ttry {\n\t\tif (state.layers.coast && typeof state.layers.coast.dispose === \"function\") { try { state.layers.coast.dispose(); } catch (_) {} }\n\t\tstate.layers.coast = createCityCoastLayer();\n\t\tif (state.layers.coast) ev(\"layer-ready\", { layer: \"coast\", ...state.layers.coast.stats() });\n\t} catch (err) { ev(\"layer-error\", { layer: \"coast\", error: String((err && err.message) || err) }); }\n\t/* PEOPLE-CITY:attach */\n\ttry {\n\t\tif (state.layers.people && typeof state.layers.people.dispose === \"function\") { try { state.layers.people.dispose(); } catch (_) {} }\n\t\tconst _peopleOff = /^(0|off|false)$/i.test(String(URL_PARAMS.get(\"people\") || \"\"));\n\t\tsetCityPeopleEnabled(!_peopleOff);\n\t\tstate.layers.people = _peopleOff ? null : createCityPeopleLayer();\n\t\tif (state.layers.people) ev(\"layer-ready\", { layer: \"people\", ...state.layers.people.stats() });\n\t} catch (err) { ev(\"layer-error\", { layer: \"people\", error: String((err && err.message) || err) }); }\n\t/* VEHICLES-CITY:attach */\n\ttry {\n\t\tif (state.layers.vehicles && typeof state.layers.vehicles.dispose === \"function\") { try { state.layers.vehicles.dispose(); } catch (_) {} }\n\t\tconst _vehParkedOff = /^(0|off|false)$/i.test(String(URL_PARAMS.get(\"parked\") || \"\"));\n\t\tsetCityVehiclesEnabled(!_vehParkedOff);\n\t\tstate.layers.vehicles = _vehParkedOff ? null : createCityVehiclesLayer();\n\t\tif (state.layers.vehicles) ev(\"layer-ready\", { layer: \"vehicles\", ...state.layers.vehicles.stats() });\n\t} catch (err) { ev(\"layer-error\", { layer: \"vehicles\", error: String((err && err.message) || err) }); }\n\trefreshWorld(true);\n\tapplyWorldTimeUniforms();\n\tensureSkyCloudTexture();\n",
		"city realism runtime hunk 28",
	);
	out = replaceOnce(
		out,
		"\tstate.forestStats = { masses: 0, variants: [0, 0, 0, 0], trianglesDetail: 0, trianglesActive: 0, chunks: 0, detailedChunks: 0, lodSwaps: 0 };\n\tstate.near = initNearDetail(scene, leavesTex);\n\tstate.crownVersion = 1;\n\tev(\"view-created\", { profile: state.profile });\n\treturn state.view;\n}\n",
		"\tstate.forestStats = { masses: 0, variants: [0, 0, 0, 0], trianglesDetail: 0, trianglesActive: 0, chunks: 0, detailedChunks: 0, lodSwaps: 0 };\n\tstate.near = initNearDetail(scene, leavesTex);\n\tstate.crownVersion = 1;\n\t/* CANOPY-CITY-LAYER: sector-registered canopy controller (meshes attach per sector). */\n\tif (state.canopyLayer && typeof state.canopyLayer.dispose === \"function\") { try { state.canopyLayer.dispose(); } catch (_) {} }\n\tstate.canopyLayer = installCanopyCityLayer(THREE, scene, { base: ASSET_BASE, camera, state, onReady: () => { state.shadowDirty = true; requestRender(); }, onError: (err) => ev(\"canopy-city-error\", { error: String((err && err.message) || err) }) });\n\tev(\"view-created\", { profile: state.profile });\n\treturn state.view;\n}\n",
		"city realism runtime hunk 29",
	);
	out = replaceOnce(
		out,
		"\t\t}\n\t\tprof.roof = now() - pMark6;\n\t}\n\tgroup.userData = { key: sec.key, stats: header.stats };\n\treturn { group, tex, ownTextures, ownGeometries, ownMaterials, instanced, triangles: Math.round(tris), draws, gpuBytes, header, treesList, dense, roof, prof };\n}\n",
		"\t\t}\n\t\tprof.roof = now() - pMark6;\n\t}\n\t// ATLAS-SECTOR-HOOK:attach (next to roofKit.attachBatch)\n\ttry {\n\t\tconst _slStats = _atlasAttachSectorLayers(sec.key, group, { THREE, meta, header, state, sec, sectorKey: sec.key, assetBase: ASSET_BASE });\n\t\tif (_slStats) { draws += _slStats.draws || 0; tris += _slStats.triangles || 0; gpuBytes += _slStats.gpuBytes || 0; }\n\t} catch (err) { ev(\"sector-layer-error\", { key: sec.key, phase: \"attach\", error: String((err && err.message) || err) }); }\n\tgroup.userData = { key: sec.key, stats: header.stats };\n\treturn { group, tex, ownTextures, ownGeometries, ownMaterials, instanced, triangles: Math.round(tris), draws, gpuBytes, header, treesList, dense, roof, prof };\n}\n",
		"city realism runtime hunk 30",
	);
	out = replaceOnce(
		out,
		"\tupdateAmbientLife();\n\tupdateAreaPin();\n\tupdateCompass();\n\tif (frameHook) frameHook();\n}\nconst _projVec = new THREE.Vector3();\n",
		"\tupdateAmbientLife();\n\tupdateAreaPin();\n\tupdateCompass();\n\t// ATLAS-SECTOR-HOOK:update-camera\n\ttry { _atlasUpdateSectorLayers(v.camera, state); } catch (err) { ev(\"sector-layer-error\", { phase: \"update\", error: String((err && err.message) || err) }); }\n\t/* FRONTAGES:update */\n\ttry { updateFrontagesCells(v.camera); } catch (_) {}\n\t/* ARCHITECTURE:update */\n\ttry { updateArchitectureCells(v.camera); } catch (_) {}\n\t/* CANOPY-LAYER:update */\n\tif (state.canopyLayer && typeof state.canopyLayer.update === \"function\") state.canopyLayer.update(cam, p);\n\t/* ROOF-CLUTTER:update */\n\ttry { updateRoofClutter(cam); } catch (_) {}\n\tif (frameHook) frameHook();\n}\nconst _projVec = new THREE.Vector3();\n",
		"city realism runtime hunk 31",
	);
	out = replaceOnce(
		out,
		"\tadvanceWorldSim(t);\n\tupdateAnimations(t);\n\trenderFrame(t);\n\tif (needsMore(t)) requestRender();\n\telse {\n\t\tstate.dirty = false;\n\t\tif (state.ambient.running) { state.ambient.lastScheduleAt = now(); scheduleAmbient(); }\n",
		"\tadvanceWorldSim(t);\n\tupdateAnimations(t);\n\trenderFrame(t);\n\t// ATLAS-SECTOR-HOOK:yield\n\tif (needsMore(t)) { if (typeof _atlasSectorHookNeedsYield === \"function\" && _atlasSectorHookNeedsYield()) setTimeout(function () { requestRender(); }, 0); else requestRender(); }\n\telse {\n\t\tstate.dirty = false;\n\t\tif (state.ambient.running) { state.ambient.lastScheduleAt = now(); scheduleAmbient(); }\n",
		"city realism runtime hunk 32",
	);
	out = replaceOnce(
		out,
		"\t\tgetState() {\n\t\t\tconst m = state.metrics;\n\t\t\treturn {\n\t\t\t\tready: state.ready, allLoaded: state.allLoaded, allSettled: !!state.allSettled, loadedSectors: state.loadedSectors, totalSectors: state.sectionStates ? state.sectionStates.size : 0,\n\t\t\t\tpriorityKeys: state.priorityKeys ? [...state.priorityKeys] : [],\n\t\t\t\tfailedWebgl: !!state.failedWebgl, contextLost: !!state.contextLost, restoring: !!state.restoring, stalled: !!state.stalled,\n\t\t\t\tfailedPriority: !!state.failedPriority, heldView: state.heldView || null, loadingComplete: !!(state.metrics && state.metrics.completeAt),\n",
		"\t\tgetState() {\n\t\t\tconst m = state.metrics;\n\t\t\treturn {\n\t\t\t\tready: state.ready, allLoaded: state.allLoaded, allSettled: !!state.allSettled, viewSettled: _atlasSectorLayerState().viewSettled, loadedSectors: state.loadedSectors, totalSectors: state.sectionStates ? state.sectionStates.size : 0,\n\t\t\t\tpriorityKeys: state.priorityKeys ? [...state.priorityKeys] : [],\n\t\t\t\tfailedWebgl: !!state.failedWebgl, contextLost: !!state.contextLost, restoring: !!state.restoring, stalled: !!state.stalled,\n\t\t\t\tfailedPriority: !!state.failedPriority, heldView: state.heldView || null, loadingComplete: !!(state.metrics && state.metrics.completeAt),\n",
		"city realism runtime hunk 33",
	);
	out = replaceOnce(
		out,
		"\t\tsetEffect(key, on) { return setEffect(key, on); },\n\t\tsetEffects(next) { return setEffects(next || {}); },\n\t\tgetWorld() { return api.getState().world; },\n\t\tsetClockPreset(name) { setClockPreset(name); return { ...state.world.clock }; },\n\t\tsetClockTime(time, date, opts) { return setClockTime(time, date, opts || {}); },\n\t\tselectLevel(levelOrId) {\n",
		"\t\tsetEffect(key, on) { return setEffect(key, on); },\n\t\tsetEffects(next) { return setEffects(next || {}); },\n\t\tgetWorld() { return api.getState().world; },\n\t\tconditions() { return state.world.conditions || { applied: false, observedAt: null, attribution: null, values: null }; },\n\t\tsetClockPreset(name) { setClockPreset(name); return { ...state.world.clock }; },\n\t\tsetClockTime(time, date, opts) { return setClockTime(time, date, opts || {}); },\n\t\tselectLevel(levelOrId) {\n",
		"city realism runtime hunk 34",
	);
	out = replaceOnce(
		out,
		"\nfunction disposeOldView() {\n\tconst old = state.view;\n\t// P2B/C layers first: rooflife must unwrap kit hooks/tags before roof geometry/material disposal\n\tfor (const key of [\"roofLife\", \"land\", \"marine\", \"cityLights\"]) {\n\t\tconst layer = state.layers && state.layers[key];\n\t\tif (layer && typeof layer.dispose === \"function\") { try { layer.dispose(); } catch (_) {} }\n\t\tif (state.layers) state.layers[key] = null;\n\t}\n\tif (!old) return;\n\ttry {\n\t\tconst geos = new Set(), mats = new Set(), texs = new Set();\n",
		"\nfunction disposeOldView() {\n\tconst old = state.view;\n\t/* COAST-CITY:dispose */\n\ttry { if (state.layers && state.layers.coast && typeof state.layers.coast.dispose === \"function\") state.layers.coast.dispose(); if (state.layers) state.layers.coast = null; } catch (_) {}\n\t/* PEOPLE-CITY:dispose */\n\ttry { if (state.layers && state.layers.people && typeof state.layers.people.dispose === \"function\") state.layers.people.dispose(); if (state.layers) state.layers.people = null; } catch (_) {}\n\t/* VEHICLES-CITY:dispose */\n\ttry { if (state.layers && state.layers.vehicles && typeof state.layers.vehicles.dispose === \"function\") state.layers.vehicles.dispose(); if (state.layers) state.layers.vehicles = null; } catch (_) {}\n\t// P2B/C layers first: rooflife must unwrap kit hooks/tags before roof geometry/material disposal\n\tfor (const key of [\"roofLife\", \"land\", \"marine\", \"cityLights\"]) {\n\t\tconst layer = state.layers && state.layers[key];\n\t\tif (layer && typeof layer.dispose === \"function\") { try { layer.dispose(); } catch (_) {} }\n\t\tif (state.layers) state.layers[key] = null;\n\t}\n\t// ATLAS-SECTOR-HOOK:detach\n\ttry { _atlasDetachAllSectorLayers(); } catch (err) { ev(\"sector-layer-error\", { phase: \"detach-all\", error: String((err && err.message) || err) }); }\n\t/* CANOPY-LAYER:dispose */\n\tif (state.canopyLayer && typeof state.canopyLayer.dispose === \"function\") { try { state.canopyLayer.dispose(); } catch (_) {} }\n\tstate.canopyLayer = null;\n\tif (!old) return;\n\ttry {\n\t\tconst geos = new Set(), mats = new Set(), texs = new Set();\n",
		"city realism runtime hunk 35",
	);
	return out;
}

// Round-2 city realism transformed runtime hunks (applied after transformCityRuntime, before smooth-load).
function transformCityR2Runtime(src) {
	let out = src;
	out = replaceOnce(
		out,
		" * Listing uses approximate-area labelling only (never a verified rooftop pin).\n */\nimport * as THREE from \"./three.module.min.js\";\nimport { updateRoofClutter, disposeRoofClutter } from \"./roofs/roofs-layer.mjs\"; /* ROOF-CLUTTER:import */\nimport { installCanopyCityLayer } from \"./canopy/canopy-city-layer.mjs\"; /* CANOPY-CITY-LAYER: sector-registered canopy */\nimport { updateArchitectureCells } from \"./architecture/architecture-layer.mjs\"; /* ARCHITECTURE:import */",
		" * Listing uses approximate-area labelling only (never a verified rooftop pin).\n */\nimport * as THREE from \"./three.module.min.js\";\nimport { attachAtlasGrade } from \"./grade/atlas-grade.mjs\"; /* ATLAS-GRADE:import */\nimport \"./ruins/ruins-layer.mjs\"; /* RUINS:import */\nimport { updateRoofClutter, disposeRoofClutter } from \"./roofs/roofs-layer.mjs\"; /* ROOF-CLUTTER:import */\nimport { installCanopyCityLayer } from \"./canopy/canopy-city-layer.mjs\"; /* CANOPY-CITY-LAYER: sector-registered canopy */\nimport { updateArchitectureCells } from \"./architecture/architecture-layer.mjs\"; /* ARCHITECTURE:import */",
		"city-r2 runtime import ATLAS-GRADE + ruins",
	);
	out = replaceOnce(
		out,
		"\tfloat isDefaultCream = (1.0 - smoothstep(0.018, 0.060, creamDist)) * smoothstep(0.55, 0.75, creamProj) * (1.0 - smoothstep(1.62, 1.78, creamProj));\n\tfloat topFrac = clamp((creamProj / 1.445 - 0.86) / 0.14, 0.0, 1.0);\n\n\t// finish weights: pale render, warm chukum, painted, exposed concrete, raw block\n\tfloat wRender = 0.27 * pCentro + 0.34 * pRes + 0.08 * pFront + 0.44 * pCoast + 0.52 * pCondo;\n\tfloat wChukum = 0.25 * pCentro + 0.26 * pRes + 0.05 * pFront + 0.24 * pCoast + 0.20 * pCondo;",
		"\tfloat isDefaultCream = (1.0 - smoothstep(0.018, 0.060, creamDist)) * smoothstep(0.55, 0.75, creamProj) * (1.0 - smoothstep(1.62, 1.78, creamProj));\n\tfloat topFrac = clamp((creamProj / 1.445 - 0.86) / 0.14, 0.0, 1.0);\n\n\t// Brick-red / brown base-package wall colours (NYC-derived archive walls) do not occur in Tulum.\n\t// Remap them, weighted by the zone profile, to the Tulum wall palette inferred from aerial\n\t// imagery (artistic, not surveyed): stucco in white/cream/sand/ochre/pale pastels, raw grey\n\t// concrete block (mostly frontier), chukum and timber (hotel zone/coast), a little terracotta.\n\tfloat brickRed = step(0.14, col.r) * step(col.r, 0.78) * step(col.g * 1.35, col.r) * step(col.b * 1.15, col.g) * step(col.g, 0.36) * step(col.b, 0.24);\n\tfloat brickOn = brickRed;\n\tfloat bStucco = 0.78 * pCentro + 0.72 * pRes + 0.26 * pFront + 0.52 * pCoast + 0.74 * pCondo;\n\tfloat bBlock  = 0.14 * pCentro + 0.18 * pRes + 0.66 * pFront + 0.06 * pCoast + 0.06 * pCondo;\n\tfloat bChukum = 0.04 * pCentro + 0.05 * pRes + 0.02 * pFront + 0.24 * pCoast + 0.12 * pCondo;\n\tfloat bWood   = 0.00 * pCentro + 0.00 * pRes + 0.01 * pFront + 0.14 * pCoast + 0.06 * pCondo;\n\tfloat bTerra  = 0.04 * pCentro + 0.05 * pRes + 0.05 * pFront + 0.04 * pCoast + 0.02 * pCondo;\n\tfloat bSum = max(bStucco + bBlock + bChukum + bWood + bTerra, 1e-4);\n\tbStucco /= bSum; bBlock /= bSum; bChukum /= bSum; bWood /= bSum; bTerra /= bSum;\n\tfloat bT0 = bStucco;\n\tfloat bT1 = bT0 + bBlock;\n\tfloat bT2 = bT1 + bChukum;\n\tfloat bT3 = bT2 + bWood;\n\tfloat bStuccoOn = 1.0 - step(bT0, sE);\n\tfloat bBlockOn  = step(bT0, sE) * (1.0 - step(bT1, sE));\n\tfloat bChukumOn = step(bT1, sE) * (1.0 - step(bT2, sE));\n\tfloat bWoodOn   = step(bT2, sE) * (1.0 - step(bT3, sE));\n\tfloat bTerraOn  = step(bT3, sE);\n\tvec3 stPal = mix(vec3(0.88, 0.84, 0.76), vec3(0.83, 0.74, 0.56), step(0.24, sB)); // white / cream\n\tstPal = mix(stPal, vec3(0.77, 0.61, 0.38), step(0.52, sB));                       // sand\n\tstPal = mix(stPal, vec3(0.69, 0.45, 0.16), step(0.72, sB));                       // ochre\n\tstPal = mix(stPal, vec3(0.80, 0.55, 0.42), step(0.82, sB));                       // pale rose\n\tstPal = mix(stPal, vec3(0.62, 0.74, 0.65), step(0.88, sB));                       // pale mint\n\tstPal = mix(stPal, vec3(0.60, 0.71, 0.78), step(0.94, sB));                       // pale blue\n\tstPal = mix(stPal, mix(vec3(0.88, 0.84, 0.76), vec3(0.84, 0.76, 0.60), sA), 0.65 * pCondo); // condo: white/cream modern stucco\n\tvec3 blkPal = mix(vec3(0.55, 0.55, 0.52), vec3(0.42, 0.43, 0.42), sA);\n\tvec3 chkPal = mix(vec3(0.80, 0.64, 0.53), vec3(0.71, 0.555, 0.445), sA);\n\tvec3 wdPal = mix(vec3(0.30, 0.19, 0.10), vec3(0.24, 0.15, 0.082), sA);\n\tvec3 trPal = vec3(0.60, 0.33, 0.16);\n\tvec3 brickPal = stPal * bStuccoOn + blkPal * bBlockOn + chkPal * bChukumOn + wdPal * bWoodOn + trPal * bTerraOn;\n\n\t// finish weights: pale render, warm chukum, painted, exposed concrete, raw block\n\tfloat wRender = 0.27 * pCentro + 0.34 * pRes + 0.08 * pFront + 0.44 * pCoast + 0.52 * pCondo;\n\tfloat wChukum = 0.25 * pCentro + 0.26 * pRes + 0.05 * pFront + 0.24 * pCoast + 0.20 * pCondo;",
		"city-r2 facade brick palette",
	);
	out = replaceOnce(
		out,
		"\tfin = mix(fin, 3.0, step(thChukum, sE));\n\tfin = mix(fin, 4.0, step(thPainted, sE));\n\tfin = mix(fin, 5.0, step(thConcrete, sE));\n\tfloat fRender = 1.0 - step(1.5, fin);\n\tfloat fChukum = step(1.5, fin) * (1.0 - step(2.5, fin));\n\tfloat fPainted = step(2.5, fin) * (1.0 - step(3.5, fin));",
		"\tfin = mix(fin, 3.0, step(thChukum, sE));\n\tfin = mix(fin, 4.0, step(thPainted, sE));\n\tfin = mix(fin, 5.0, step(thConcrete, sE));\n\tfin = mix(fin, 1.0, brickOn * (1.0 - bBlockOn)); // brick-red -> stucco/chukum/timber/terracotta plaster\n\tfin = mix(fin, 5.0, brickOn * bBlockOn);         // brick-red -> raw grey concrete block in frontier/block zones\n\tfloat fRender = 1.0 - step(1.5, fin);\n\tfloat fChukum = step(1.5, fin) * (1.0 - step(2.5, fin));\n\tfloat fPainted = step(2.5, fin) * (1.0 - step(3.5, fin));",
		"city-r2 facade finish remap",
	);
	out = replaceOnce(
		out,
		"\trenderPal = mix(renderPal, vec3(0.935, 0.915, 0.86), step(0.70, sB) * 0.5);\n\tvec3 chukumPal = mix(vec3(0.80, 0.64, 0.53), vec3(0.71, 0.555, 0.445), sA);\n\tchukumPal = mix(chukumPal, vec3(0.83, 0.68, 0.57), step(0.70, sB) * 0.45);\n\tvec3 paintedPal = vec3(0.66, 0.35, 0.20);\n\tpaintedPal = mix(paintedPal, vec3(0.78, 0.59, 0.32), step(0.22, sB));\n\tpaintedPal = mix(paintedPal, vec3(0.80, 0.46, 0.32), step(0.46, sB));\n\tpaintedPal = mix(paintedPal, vec3(0.58, 0.27, 0.15), step(0.68, sB));\n\tpaintedPal = mix(paintedPal, vec3(0.86, 0.72, 0.48), step(0.86, sB));\n\tvec3 concretePal = mix(vec3(0.60, 0.595, 0.575), vec3(0.48, 0.48, 0.47), sA);\n\tvec3 blockPal = mix(vec3(0.57, 0.575, 0.56), vec3(0.45, 0.46, 0.45), sA);\n\tvec3 paletteRaw = renderPal * fRender + chukumPal * fChukum + paintedPal * fPainted + concretePal * fConcrete + blockPal * fBlock;",
		"\trenderPal = mix(renderPal, vec3(0.935, 0.915, 0.86), step(0.70, sB) * 0.5);\n\tvec3 chukumPal = mix(vec3(0.80, 0.64, 0.53), vec3(0.71, 0.555, 0.445), sA);\n\tchukumPal = mix(chukumPal, vec3(0.83, 0.68, 0.57), step(0.70, sB) * 0.45);\n\tvec3 paintedPal = vec3(0.80, 0.55, 0.42);                 // pale rose\n\tpaintedPal = mix(paintedPal, vec3(0.62, 0.74, 0.65), step(0.16, sB)); // pale mint\n\tpaintedPal = mix(paintedPal, vec3(0.60, 0.71, 0.78), step(0.30, sB)); // pale blue\n\tpaintedPal = mix(paintedPal, vec3(0.86, 0.76, 0.46), step(0.42, sB)); // pale yellow\n\tpaintedPal = mix(paintedPal, vec3(0.69, 0.45, 0.16), step(0.58, sB)); // ochre\n\tpaintedPal = mix(paintedPal, vec3(0.84, 0.74, 0.58), step(0.74, sB)); // sand\n\tpaintedPal = mix(paintedPal, vec3(0.60, 0.33, 0.16), step(0.90, sB)); // terracotta accent (10%)\n\tvec3 concretePal = mix(vec3(0.60, 0.595, 0.575), vec3(0.48, 0.48, 0.47), sA);\n\tvec3 blockPal = mix(vec3(0.57, 0.575, 0.56), vec3(0.45, 0.46, 0.45), sA);\n\tvec3 paletteRaw = renderPal * fRender + chukumPal * fChukum + paintedPal * fPainted + concretePal * fConcrete + blockPal * fBlock;",
		"city-r2 facade painted palette",
	);
	out = replaceOnce(
		out,
		"\tvec3 palForObs = paletteRaw * mix(0.88, 1.0, clamp(lum / 0.84, 0.0, 1.0));\n\tvec3 obsBase = mix(col * mix(0.97, 1.03, sA), palForObs, tintAmt * (1.0 - isDefaultCream));\n\tvec3 base = mix(obsBase, paletteCol, isDefaultCream);\n\n\tfloat mott = facNoise(vec2(hu, y) * 0.30 + hp * 0.37) * 0.68 + facNoise(vec2(hu, y) * 0.55 + hp * 1.3) * 0.32;\n\tfloat mott2 = facNoise(vec2(hu * 0.75 + hp * 0.9, y * 0.60 + 4.2));",
		"\tvec3 palForObs = paletteRaw * mix(0.88, 1.0, clamp(lum / 0.84, 0.0, 1.0));\n\tvec3 obsBase = mix(col * mix(0.97, 1.03, sA), palForObs, tintAmt * (1.0 - isDefaultCream));\n\tvec3 base = mix(obsBase, paletteCol, isDefaultCream);\n\tbase = mix(base, brickPal * wallGrad, brickOn);\n\n\tfloat mott = facNoise(vec2(hu, y) * 0.30 + hp * 0.37) * 0.68 + facNoise(vec2(hu, y) * 0.55 + hp * 1.3) * 0.32;\n\tfloat mott2 = facNoise(vec2(hu * 0.75 + hp * 0.9, y * 0.60 + 4.2));",
		"city-r2 facade brickPal mix",
	);
	out = replaceOnce(
		out,
		"\tfloat rowTone = mix(0.97, 1.03, facHash(vec2(hp * 0.41 + row * 2.7, nq.x * 5.1 + nq.y * 2.7)));\n\tmatCol *= mix(1.0, rowTone, step(0.5, row) * (1.0 - 0.55 * rawFinish));\n\tvec3 groundPal = vec3(0.74, 0.58, 0.47);\n\tgroundPal = mix(groundPal, vec3(0.64, 0.35, 0.21), step(0.24, sI));\n\tgroundPal = mix(groundPal, vec3(0.78, 0.59, 0.33), step(0.36, sI));\n\tgroundPal = mix(groundPal, vec3(0.90, 0.885, 0.85), step(0.54, sI));\n\tgroundPal = mix(groundPal, vec3(0.80, 0.46, 0.32), step(0.64, sI));\n\tgroundPal = mix(groundPal, vec3(0.53, 0.525, 0.51), step(0.76, sI));\n\tgroundPal = mix(groundPal, vec3(0.71, 0.60, 0.36), step(0.88, sI));\n\tgroundPal *= wallGrad * (0.94 + 0.10 * mott);\n\tvec3 groundObs = base * mix(vec3(0.80, 0.77, 0.73), vec3(1.03, 1.0, 0.96), sI);\n\tvec3 groundCol = mix(groundObs, groundPal, isDefaultCream);",
		"\tfloat rowTone = mix(0.97, 1.03, facHash(vec2(hp * 0.41 + row * 2.7, nq.x * 5.1 + nq.y * 2.7)));\n\tmatCol *= mix(1.0, rowTone, step(0.5, row) * (1.0 - 0.55 * rawFinish));\n\tvec3 groundPal = vec3(0.74, 0.58, 0.47);\n\tgroundPal = mix(groundPal, vec3(0.66, 0.45, 0.24), step(0.24, sI)); // warm ochre\n\tgroundPal = mix(groundPal, vec3(0.78, 0.59, 0.33), step(0.40, sI)); // sand\n\tgroundPal = mix(groundPal, vec3(0.90, 0.885, 0.85), step(0.56, sI)); // white stucco\n\tgroundPal = mix(groundPal, vec3(0.68, 0.48, 0.36), step(0.68, sI)); // muted terracotta accent\n\tgroundPal = mix(groundPal, vec3(0.53, 0.525, 0.51), step(0.78, sI)); // concrete\n\tgroundPal = mix(groundPal, vec3(0.71, 0.60, 0.36), step(0.88, sI)); // ochre\n\tgroundPal *= wallGrad * (0.94 + 0.10 * mott);\n\tvec3 groundObs = base * mix(vec3(0.80, 0.77, 0.73), vec3(1.03, 1.0, 0.96), sI);\n\tvec3 groundCol = mix(groundObs, groundPal, isDefaultCream);",
		"city-r2 facade ground palette",
	);
	out = replaceOnce(
		out,
		"\tstate.materials = { treeMat, forestMat, buildingMat, roadMat };\n\tstate.fallbackRoot = fallbackRoot;\n\tstate.view = { renderer, scene, camera, hemi, sun, sky, horizon, ocean, oceanMat, horizonMat, sectorRoot, fallbackRoot, canvas };\n\tstate.requestRender = requestRender; /* COAST-CITY:request */\n\tcreateAmbientLife(scene);\n\t/* COAST-CITY:attach */",
		"\tstate.materials = { treeMat, forestMat, buildingMat, roadMat };\n\tstate.fallbackRoot = fallbackRoot;\n\tstate.view = { renderer, scene, camera, hemi, sun, sky, horizon, ocean, oceanMat, horizonMat, sectorRoot, fallbackRoot, canvas };\n\t/* ATLAS-GRADE:attach */\n\ttry {\n\t\tstate.grade = attachAtlasGrade({ THREE, renderer, scene, camera, canvas, state, urlParams: URL_PARAMS });\n\t} catch (err) {\n\t\tconsole.error(\"ATLAS-GRADE: attach failed\", err);\n\t\tstate.grade = { active: false, grade: 0, error: String((err && err.message) || err) };\n\t}\n\tstate.requestRender = requestRender; /* COAST-CITY:request */\n\tcreateAmbientLife(scene);\n\t/* COAST-CITY:attach */",
		"city-r2 ATLAS-GRADE attach",
	);
	out = replaceOnce(
		out,
		"\tconst shadowUpdated = !!state.shadowDirty;\n\tif (shadowUpdated) { v.renderer.shadowMap.needsUpdate = true; state.shadowDirty = false; }\n\tconst r0 = now();\n\tv.renderer.render(v.scene, v.camera);\n\tconst r1 = now();\n\tif (shadowUpdated) {\n\t\tif (state.pendingShadow) state.shadowState = { ...state.pendingShadow };",
		"\tconst shadowUpdated = !!state.shadowDirty;\n\tif (shadowUpdated) { v.renderer.shadowMap.needsUpdate = true; state.shadowDirty = false; }\n\tconst r0 = now();\n\tif (state.grade && state.grade.active && state.grade.render) state.grade.render(v, t); else v.renderer.render(v.scene, v.camera); /* ATLAS-GRADE:render */\n\tconst r1 = now();\n\tif (shadowUpdated) {\n\t\tif (state.pendingShadow) state.shadowState = { ...state.pendingShadow };",
		"city-r2 ATLAS-GRADE render call",
	);
	return out;
}

// Round-3 city realism runtime hunks (city-r3): cenotes layer import, coast reduced-motion option,
// attach hook getApi accessor. Applied after the r2 runtime transform.
function transformCityR3Runtime(src) {
	let out = src;
	out = replaceOnce(
		out,
		"import \"./ruins/ruins-layer.mjs\"; /* RUINS:import */\n",
		"import \"./ruins/ruins-layer.mjs\"; /* RUINS:import */\nimport \"./cenotes/cenotes-layer.mjs\"; /* CENOTES:import */\n",
		"city-r3 cenotes import",
	);
	out = replaceOnce(
		out,
		"\tstate.layers.coast = createCityCoastLayer();",
		"\tstate.layers.coast = createCityCoastLayer({ isReducedMotion: function () { return !!(REDUCED_MOTION || state.power.lowPower || state.power.saveData); } });",
		"city-r3 coast isReducedMotion",
	);
	out = replaceOnce(
		out,
		"const _slStats = _atlasAttachSectorLayers(sec.key, group, { THREE, meta, header, state, sec, sectorKey: sec.key, assetBase: ASSET_BASE });",
		"const _slStats = _atlasAttachSectorLayers(sec.key, group, { THREE, meta, header, state, sec, sectorKey: sec.key, assetBase: ASSET_BASE, getApi: function () { /* CENOTES:api */ try { return (typeof exposedApi !== \"undefined\" && exposedApi) || (typeof window !== \"undefined\" && window && window.atlasCity) || null; } catch (_) { return null; } } });",
		"city-r3 attach getApi",
	);
	out = replaceOnce(
		out,
		"\t/* FRONTAGES:update */\n\ttry { updateFrontagesCells(v.camera); } catch (_) {}\n\t/* ARCHITECTURE:update */\n\ttry { updateArchitectureCells(v.camera); } catch (_) {}\n\t/* CANOPY-LAYER:update */",
		"\t/* FRONTAGES:update */\n\ttry { updateFrontagesCells(v.camera, state); } catch (_) {}\n\t/* ARCHITECTURE:update */\n\ttry { updateArchitectureCells(v.camera, state); } catch (_) {}\n\t/* CANOPY-LAYER:update */",
		"perf-r3 frontages/architecture runtime state arg",
	);
	out = replaceOnce(
		out,
		"\t/* ROOF-CLUTTER:update */\n\ttry { updateRoofClutter(cam); } catch (_) {}",
		"\t/* ROOF-CLUTTER:update */\n\ttry { updateRoofClutter(cam, state); } catch (_) {}",
		"perf-r3 roofs runtime state arg",
	);
	out = replaceOnce(
		out,
		"\tconst args = { time: t, hour, night, camera: v ? v.camera : null, effects: fx };",
		"\tconst __openingMotionLayer = !!(state.openingHold && state.openingHold.active && (state.openingHold.motion || state.openingHold.quiescing));\n\tconst args = { time: t, hour, night, camera: v ? v.camera : null, effects: fx, openingMotion: __openingMotionLayer, openingSlow: !!state.openingSlowFrame, openingFrame: state.openingMotionFrameIndex | 0 };",
		"perf-r3 updateWorldLayers motion args",
	);
	return out;
}

// Round-2 land-traffic hunks carried verbatim from the city-r2 preview (applied after transformCityLandTraffic).
function transformCityR2LandTraffic(src) {
	let out = src;
	out = replaceOnce(
		out,
		"const triCount = (g) => (g.index ? g.index.count / 3 : g.attributes.position.count / 3);\n\n// ------------------------------------------------------------------ layer\nexport function createLayer({ THREE, scene }) {\n\tconst group = new THREE.Group();\n\tgroup.name = \"land-traffic\";\n\tgroup.visible = false;",
		"const triCount = (g) => (g.index ? g.index.count / 3 : g.attributes.position.count / 3);\n\n// ------------------------------------------------------------------ layer\nexport function createLayer({ THREE, scene, traffic: initialTraffic = null }) {\n\tconst group = new THREE.Group();\n\tgroup.name = \"land-traffic\";\n\tgroup.visible = false;",
		"city-r2 land-traffic createLayer traffic input",
	);
	out = replaceOnce(
		out,
		"\t}\n\t// deterministic order by id (data file is sorted; re-sort defensively)\n\troutes.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));\n\n\t// --- allocate vehicles deterministically: stable id = type + route id + slot\n\tconst vehicles = [];",
		"\t}\n\t// deterministic order by id (data file is sorted; re-sort defensively)\n\troutes.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));\n\t/* live-traffic-v1 */\n\tlet trafficInput = null;\n\tlet trafficRevision = 0;\n\tconst trafficState = { mode: \"simulated\", feedState: \"simulated\", fetchedAt: null, matchedRoutes: 0, corridors: [] };\n\tconst trafficCorridorStats = new Map();\n\tfunction _liveSegDist2(px, pz, ax, az, bx, bz) {\n\t\tconst dx = bx - ax, dz = bz - az;\n\t\tconst l2 = dx * dx + dz * dz;\n\t\tlet t = l2 > 1e-9 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;\n\t\tt = t < 0 ? 0 : t > 1 ? 1 : t;\n\t\tconst qx = ax + dx * t, qz = az + dz * t;\n\t\treturn (px - qx) * (px - qx) + (pz - qz) * (pz - qz);\n\t}\n\tfunction _liveRouteDist(route, corridor) {\n\t\tif (route.maxX < corridor.minX - corridor.radius || route.minX > corridor.maxX + corridor.radius || route.maxZ < corridor.minZ - corridor.radius || route.minZ > corridor.maxZ + corridor.radius) return Infinity;\n\t\tlet best = Infinity;\n\t\tconst path = corridor.path;\n\t\tfor (let i = 0; i < route.n; i++) {\n\t\t\tconst px = route.x[i], pz = route.z[i];\n\t\t\tfor (let p = 0; p + 3 < path.length; p += 2) {\n\t\t\t\tconst d = _liveSegDist2(px, pz, path[p], path[p + 1], path[p + 2], path[p + 3]);\n\t\t\t\tif (d < best) best = d;\n\t\t\t}\n\t\t}\n\t\treturn Math.sqrt(best);\n\t}\n\tfunction _coerceTraffic(next) {\n\t\tif (!next || typeof next !== \"object\") return null;\n\t\tconst source = next.traffic && Array.isArray(next.traffic.corridors) ? next.traffic : next;\n\t\tif (!Array.isArray(source.corridors)) return null;\n\t\treturn {\n\t\t\tstate: source.state, fetchedAt: source.fetchedAt || null,\n\t\t\tcorridors: source.corridors.map((c) => ({\n\t\t\t\tid: c.id, label: c.label || c.nameEn || c.id, state: c.state,\n\t\t\t\tworldPath: Array.isArray(c.worldPath) ? c.worldPath : [], matchRadiusM: c.matchRadiusM,\n\t\t\t\tdensityFactor: c.densityFactor, speedFactor: c.speedFactor, confidence: c.confidence,\n\t\t\t})),\n\t\t};\n\t}\n\tfunction applyTraffic(next) {\n\t\ttrafficInput = _coerceTraffic(next);\n\t\tconst rawCorridors = trafficInput && Array.isArray(trafficInput.corridors) ? trafficInput.corridors : [];\n\t\tconst liveCorridors = [];\n\t\tfor (let ci = 0; ci < rawCorridors.length; ci++) {\n\t\t\tconst c = rawCorridors[ci];\n\t\t\tif (!c || c.state !== \"live\" || !Array.isArray(c.worldPath) || c.worldPath.length < 4) continue;\n\t\t\tconst path = c.worldPath;\n\t\t\tlet minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;\n\t\t\tfor (let p = 0; p + 1 < path.length; p += 2) {\n\t\t\t\tif (path[p] < minX) minX = path[p]; if (path[p] > maxX) maxX = path[p];\n\t\t\t\tif (path[p + 1] < minZ) minZ = path[p + 1]; if (path[p + 1] > maxZ) maxZ = path[p + 1];\n\t\t\t}\n\t\t\tliveCorridors.push({\n\t\t\t\tid: String(c.id || (\"corridor-\" + ci)),\n\t\t\t\tlabel: String(c.label || c.id || \"corridor\"),\n\t\t\t\tpath, minX, maxX, minZ, maxZ,\n\t\t\t\tradius: Number.isFinite(Number(c.matchRadiusM)) ? Number(c.matchRadiusM) : 35,\n\t\t\t\tdensityFactor: Math.max(0.35, Math.min(1.9, Number.isFinite(Number(c.densityFactor)) ? Number(c.densityFactor) : 1)),\n\t\t\t\tspeedFactor: Math.max(0.25, Math.min(1.6, Number.isFinite(Number(c.speedFactor)) ? Number(c.speedFactor) : 1)),\n\t\t\t\tmatched: 0,\n\t\t\t});\n\t\t}\n\t\tfor (let ri = 0; ri < routes.length; ri++) {\n\t\t\tconst route = routes[ri];\n\t\t\troute.trafficDensity = 1;\n\t\t\troute.trafficSpeed = 1;\n\t\t\troute.trafficCorridor = null;\n\t\t\tif (!liveCorridors.length) continue;\n\t\t\tlet best = null, bestD = Infinity;\n\t\t\tfor (let ci = 0; ci < liveCorridors.length; ci++) {\n\t\t\t\tconst corridor = liveCorridors[ci];\n\t\t\t\tconst d = _liveRouteDist(route, corridor);\n\t\t\t\tif (d <= corridor.radius && d < bestD) { best = corridor; bestD = d; }\n\t\t\t}\n\t\t\tif (best) {\n\t\t\t\troute.trafficDensity = best.densityFactor;\n\t\t\t\troute.trafficSpeed = best.speedFactor;\n\t\t\t\troute.trafficCorridor = best.id;\n\t\t\t\tbest.matched++;\n\t\t\t}\n\t\t}\n\t\ttrafficCorridorStats.clear();\n\t\tfor (let ci = 0; ci < liveCorridors.length; ci++) {\n\t\t\tconst c = liveCorridors[ci];\n\t\t\ttrafficCorridorStats.set(c.id, { id: c.id, label: c.label, matchedRoutes: c.matched, densityFactor: c.densityFactor, speedFactor: c.speedFactor });\n\t\t}\n\t\tlet matchedRoutes = 0;\n\t\tfor (const route of routes) if (route.trafficCorridor) matchedRoutes++;\n\t\tconst feedState = trafficInput ? String(trafficInput.state || \"unknown\") : \"simulated\";\n\t\tconst liveActive = liveCorridors.length > 0;\n\t\ttrafficState.mode = liveActive ? \"live\" : \"simulated\";\n\t\ttrafficState.feedState = feedState;\n\t\ttrafficState.fetchedAt = trafficInput && typeof trafficInput.fetchedAt === \"string\" ? trafficInput.fetchedAt : null;\n\t\ttrafficState.matchedRoutes = matchedRoutes;\n\t\ttrafficState.corridors = Array.from(trafficCorridorStats.values()).map((c) => ({ ...c }));\n\t\ttrafficRevision++;\n\t\treturn { mode: trafficState.mode, state: trafficState.feedState, fetchedAt: trafficState.fetchedAt, matchedRoutes, corridors: trafficState.corridors.map((c) => ({ ...c })) };\n\t}\n\tfor (let ri = 0; ri < routes.length; ri++) {\n\t\tconst r = routes[ri];\n\t\tlet minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;\n\t\tfor (let i = 0; i < r.n; i++) { const x = r.x[i], z = r.z[i]; if (x < minX) minX = x; if (x > maxX) maxX = x; if (z < minZ) minZ = z; if (z > maxZ) maxZ = z; }\n\t\tr.minX = minX; r.maxX = maxX; r.minZ = minZ; r.maxZ = maxZ;\n\t}\n\tapplyTraffic(initialTraffic || (typeof globalThis !== \"undefined\" ? globalThis.__ATLAS_LIVE_TRAFFIC__ : null));\n\tif (typeof window !== \"undefined\" && window.addEventListener) {\n\t\twindow.addEventListener(\"atlas:live-data\", (ev) => { try { applyTraffic(ev && ev.detail); } catch (_) {} });\n\t}\n\n\t// --- allocate vehicles deterministically: stable id = type + route id + slot\n\tconst vehicles = [];",
		"city-r2 land-traffic live-traffic-v1 apply",
	);
	out = replaceOnce(
		out,
		"\n\tlet lastWriteTime = NaN, lastWriteHour = NaN, lastWriteNight = NaN, lastColectivoOn = null, wasShown = false;\n\tlet lastCamX = NaN, lastCamZ = NaN, lastCamY = NaN, lastNear = 0, lastFar = 0, lastCulled = 0, lastDrawnTris = 0, lastDrawMeshes = 0;\n\tconst statsObj = {\n\t\tlayer: \"land-traffic\", routes: routes.length, vehicles: vehicles.length,\n\t\tbyType: Object.fromEntries(TYPES.map((t) => [t, typeBuckets[t].length])),\n\t\tactive: 0, visible: 0, activeByType: Object.fromEntries(TYPES.map((t) => [t, 0])),\n\t\tactivity: 0, hour: 0, night: 0, lights: 0, time: 0, drawMeshes: 0, triangles, near: 0, far: 0, culled: 0, farLodM: FAR_LOD_M, rangeM: TRAFFIC_RANGE_M, mixMode: VEH_CITY_MODE ? \"zone-profile\" : \"legacy\", profileCounts: VEH_PROFILE_COUNTS,\n\t\tsource: \"work/roads.json\", schema: LAND_ROUTE_META.schema, totalRouteM: LAND_ROUTE_META.totalLengthM,\n\t\tgate: \"off\",\n\t};\n\n\tfunction update({ time, hour, night, camera, effects } = {}) {",
		"\n\tlet lastWriteTime = NaN, lastWriteHour = NaN, lastWriteNight = NaN, lastColectivoOn = null, wasShown = false;\n\tlet lastCamX = NaN, lastCamZ = NaN, lastCamY = NaN, lastNear = 0, lastFar = 0, lastCulled = 0, lastDrawnTris = 0, lastDrawMeshes = 0;\n\tlet lastWriteTrafficRevision = -1;\n\tconst statsObj = {\n\t\tlayer: \"land-traffic\", routes: routes.length, vehicles: vehicles.length,\n\t\tbyType: Object.fromEntries(TYPES.map((t) => [t, typeBuckets[t].length])),\n\t\tactive: 0, visible: 0, activeByType: Object.fromEntries(TYPES.map((t) => [t, 0])),\n\t\tactivity: 0, hour: 0, night: 0, lights: 0, time: 0, drawMeshes: 0, triangles, near: 0, far: 0, culled: 0, farLodM: FAR_LOD_M, rangeM: TRAFFIC_RANGE_M, mixMode: VEH_CITY_MODE ? \"zone-profile\" : \"legacy\", profileCounts: VEH_PROFILE_COUNTS,\n\t\tsource: \"work/roads.json\", schema: LAND_ROUTE_META.schema, totalRouteM: LAND_ROUTE_META.totalLengthM,\n\t\tgate: \"off\", trafficMode: \"simulated\", trafficState: \"simulated\", trafficMatchedRoutes: 0, trafficCorridors: [],\n\t};\n\n\tfunction update({ time, hour, night, camera, effects } = {}) {",
		"city-r2 land-traffic stats traffic fields",
	);
	out = replaceOnce(
		out,
		"\t\tfor (let vi = 0; vi < vehicles.length; vi++) {\n\t\t\tconst v = vehicles[vi];\n\t\t\tconst route = routes[v.routeIndex];\n\t\t\tconst s = v.phase + v.cruise * timeFactor * t;\n\t\t\tv.dist = s % route.length;\n\t\t\tsampleRoute(route, s, _smp);\n\t\t\tv.x = _smp.x; v.z = _smp.z; v.headingRad = _smp.headingRad + v.yawJitter;\n\t\t\tv.speed = v.cruise * timeFactor;\n\t\t\tlet sc = smoothstep(v.duty, v.duty + 0.10, A);\n\t\t\tif (v.type === \"colectivo\" && !colectivoOn) sc = 0;\n\t\t\tv.scale = sc;\n\t\t\tconst act = sc > 0.001 ? 1 : 0;",
		"\t\tfor (let vi = 0; vi < vehicles.length; vi++) {\n\t\t\tconst v = vehicles[vi];\n\t\t\tconst route = routes[v.routeIndex];\n\t\t\tconst factor = A * (route.trafficSpeed || 1);\n\t\t\tif (v.trafficFactor === undefined) { v.trafficFactor = factor; v.trafficOffset = 0; v.trafficLastTime = t; }\n\t\t\telse if (v.trafficFactor !== factor) {\n\t\t\t\tconst prevT = Number.isFinite(v.trafficLastTime) ? v.trafficLastTime : t;\n\t\t\t\tv.trafficOffset = (v.trafficOffset || 0) + v.cruise * (v.trafficFactor - factor) * prevT;\n\t\t\t\tv.trafficFactor = factor;\n\t\t\t}\n\t\t\tv.trafficLastTime = t;\n\t\t\tconst densityScale = route.trafficDensity || 1;\n\t\t\tconst s = v.phase + (v.trafficOffset || 0) + v.cruise * factor * t;\n\t\t\tv.dist = s % route.length;\n\t\t\tsampleRoute(route, s, _smp);\n\t\t\tv.x = _smp.x; v.z = _smp.z; v.headingRad = _smp.headingRad + v.yawJitter;\n\t\t\tv.speed = v.cruise * factor;\n\t\t\tconst dutyAt = v.duty / densityScale;\n\t\t\tlet sc = smoothstep(dutyAt, dutyAt + 0.10, A);\n\t\t\tif (v.type === \"colectivo\" && !colectivoOn) sc = 0;\n\t\t\tv.scale = sc;\n\t\t\tconst act = sc > 0.001 ? 1 : 0;",
		"city-r2 land-traffic route traffic factors",
	);
	out = replaceOnce(
		out,
		"\t\tconst camZ = camera && camera.position ? camera.position.z : 0;\n\t\tconst camY = camera && camera.position ? camera.position.y : 0;\n\t\tconst camMoved = Math.abs(camX - lastCamX) > 0.05 || Math.abs(camZ - lastCamZ) > 0.05 || Math.abs(camY - lastCamY) > 0.05;\n\t\tconst stateChanged = t !== lastWriteTime || h !== lastWriteHour || ng !== lastWriteNight || colectivoOn !== lastColectivoOn || camMoved;\n\t\tif (show && (stateChanged || !wasShown)) {\n\t\t\tconst lampsOn = lights > 0.01;\n\t\t\tlampMat.color.setRGB(lights, lights, lights);",
		"\t\tconst camZ = camera && camera.position ? camera.position.z : 0;\n\t\tconst camY = camera && camera.position ? camera.position.y : 0;\n\t\tconst camMoved = Math.abs(camX - lastCamX) > 0.05 || Math.abs(camZ - lastCamZ) > 0.05 || Math.abs(camY - lastCamY) > 0.05;\n\t\tconst stateChanged = t !== lastWriteTime || h !== lastWriteHour || ng !== lastWriteNight || colectivoOn !== lastColectivoOn || camMoved || trafficRevision !== lastWriteTrafficRevision;\n\t\tif (show && (stateChanged || !wasShown)) {\n\t\t\tconst lampsOn = lights > 0.01;\n\t\t\tlampMat.color.setRGB(lights, lights, lights);",
		"city-r2 land-traffic stateChanged traffic revision",
	);
	out = replaceOnce(
		out,
		"\t\t\tlastDrawnTris = trisNow; lastDrawMeshes = drawsNow;\n\t\t\tlastWriteTime = t; lastWriteHour = h; lastWriteNight = ng; lastColectivoOn = colectivoOn;\n\t\t\tlastCamX = camX; lastCamZ = camZ; lastCamY = camY;\n\t\t}\n\t\twasShown = show;\n\t\tstatsObj.active = activeCount; statsObj.visible = show ? activeCount : 0;",
		"\t\t\tlastDrawnTris = trisNow; lastDrawMeshes = drawsNow;\n\t\t\tlastWriteTime = t; lastWriteHour = h; lastWriteNight = ng; lastColectivoOn = colectivoOn;\n\t\t\tlastCamX = camX; lastCamZ = camZ; lastCamY = camY;\n\t\t\tlastWriteTrafficRevision = trafficRevision;\n\t\t}\n\t\twasShown = show;\n\t\tstatsObj.active = activeCount; statsObj.visible = show ? activeCount : 0;",
		"city-r2 land-traffic write traffic revision",
	);
	out = replaceOnce(
		out,
		"\t\tstatsObj.near = show ? lastNear : 0; statsObj.far = show ? lastFar : 0; statsObj.culled = show ? lastCulled : 0;\n\t\tstatsObj.gate = !on ? \"effect-off\" : altGate ? \"altitude-gate\" : \"visible\";\n\t\tstatsObj.colectivoOn = colectivoOn;\n\t\treturn statsObj;\n\t}\n",
		"\t\tstatsObj.near = show ? lastNear : 0; statsObj.far = show ? lastFar : 0; statsObj.culled = show ? lastCulled : 0;\n\t\tstatsObj.gate = !on ? \"effect-off\" : altGate ? \"altitude-gate\" : \"visible\";\n\t\tstatsObj.colectivoOn = colectivoOn;\n\t\tstatsObj.trafficMode = trafficState.mode;\n\t\tstatsObj.trafficState = trafficState.feedState;\n\t\tstatsObj.trafficMatchedRoutes = trafficState.matchedRoutes;\n\t\tstatsObj.trafficCorridors = trafficState.corridors.map((c) => ({ ...c }));\n\t\treturn statsObj;\n\t}\n",
		"city-r2 land-traffic stats traffic report",
	);
	out = replaceOnce(
		out,
		"\t\t\tconst route = routes[v.routeIndex];\n\t\t\treturn {\n\t\t\t\tid: v.id, type: v.type, routeId: v.routeId, slot: v.slot,\n\t\t\t\tx: Math.round(v.x * 100) / 100, z: Math.round(v.z * 100) / 100,\n\t\t\t\theadingDeg: Math.round(((v.headingRad * 180 / Math.PI) * 100)) / 100,\n\t\t\t\tspeedMps: Math.round(v.speed * 100) / 100, distanceAlong: Math.round(v.dist * 100) / 100,",
		"\t\t\tconst route = routes[v.routeIndex];\n\t\t\treturn {\n\t\t\t\tid: v.id, type: v.type, routeId: v.routeId, slot: v.slot,\n\t\t\t\ttrafficCorridor: route.trafficCorridor || null,\n\t\t\t\ttrafficDensity: Math.round((route.trafficDensity || 1) * 1000) / 1000,\n\t\t\t\ttrafficSpeed: Math.round((route.trafficSpeed || 1) * 1000) / 1000,\n\t\t\t\tx: Math.round(v.x * 100) / 100, z: Math.round(v.z * 100) / 100,\n\t\t\t\theadingDeg: Math.round(((v.headingRad * 180 / Math.PI) * 100)) / 100,\n\t\t\t\tspeedMps: Math.round(v.speed * 100) / 100, distanceAlong: Math.round(v.dist * 100) / 100,",
		"city-r2 land-traffic getVehicles traffic fields",
	);
	out = replaceOnce(
		out,
		"\t\t}\n\t}\n\n\treturn { update, dispose, stats: () => statsObj, getVehicles, routes: () => routes, meta: LAND_ROUTE_META };\n}",
		"\t\t}\n\t}\n\n\treturn { update, dispose, stats: () => statsObj, getVehicles, routes: () => routes, meta: LAND_ROUTE_META, setTraffic: applyTraffic, trafficInfo: () => ({ mode: trafficState.mode, state: trafficState.feedState, fetchedAt: trafficState.fetchedAt, matchedRoutes: trafficState.matchedRoutes, corridors: trafficState.corridors.map((c) => ({ ...c })) }) };\n}",
		"city-r2 land-traffic setTraffic/trafficInfo return",
	);
	return out;
}

function transformCityLandTrafficR2(src) {
	return transformCityPerfLandTraffic(transformCityR2LandTraffic(transformCityLandTraffic(src)));
}

function transformCityLandTraffic(src) {
	let out = src;
	out = replaceOnce(
		out,
		" * createLayer({ THREE, scene }) -> { update({time,hour,night,camera,effects}), dispose(), stats(), getVehicles() }\n */\nimport { LAND_ROUTES, LAND_ROUTE_META } from \"./land-routes.mjs\";\n\nconst CORE_XZ = [-120, -360]; // Tulum town core (deterministic density weighting, never camera/view dependent)\nconst DENSITY_TIERS = [[450, 110], [900, 160], [1500, 230], [Infinity, 340]]; // [max min-distance to core, spacing m]\n",
		" * createLayer({ THREE, scene }) -> { update({time,hour,night,camera,effects}), dispose(), stats(), getVehicles() }\n */\nimport { LAND_ROUTES, LAND_ROUTE_META } from \"./land-routes.mjs\";\n/* vehicles-enhance-v1 */\n// Shared vehicle prototypes + liveries live in ./vehicles/kit.mjs.\nimport { LIVERY as KIT_LIVERY, PROTOTYPE_TYPES, PROTOTYPE_INFO, prototypeGeometry, buildFarBoxGeometry } from \"./vehicles/kit.mjs\";\n\nconst CORE_XZ = [-120, -360]; // Tulum town core (deterministic density weighting, never camera/view dependent)\nconst DENSITY_TIERS = [[450, 110], [900, 160], [1500, 230], [Infinity, 340]]; // [max min-distance to core, spacing m]\n",
		"city realism land-traffic hunk 0",
	);
	out = replaceOnce(
		out,
		"\treturn geo;\n}\n\nconst TYPE_DEFS = {\n\tcar: {\n\t\tlen: 4.7, width: 1.9, lampY: 0.74, yawOffset: 0,\n\t\tbuildGeo: buildCarGeometry,\n\t\tlights: { len: 4.7, width: 1.9, lampY: 0.74 },\n\t\tglow: { len: 4.7, width: 1.9, headReach: 8.6, headSpread: 1.35, tailReach: 2.8, tailSpread: 0.85 },\n\t\tcolours: CAR_COLOURS, sizeBase: 1.0, sizeJitter: 0.10,\n\t},\n\tcolectivo: {\n\t\tlen: 7.9, width: 2.26, lampY: 0.86, yawOffset: 0,\n\t\tbuildGeo: buildColectivoGeometry,\n\t\tlights: { len: 7.9, width: 2.26, lampY: 0.86 },\n\t\tglow: { len: 7.9, width: 2.26, headReach: 11.5, headSpread: 1.25, tailReach: 3.6, tailSpread: 0.78 },\n\t\tcolours: COLECTIVO_COLOURS, sizeBase: 1.0, sizeJitter: 0.04,\n\t},\n\tscooter: {\n\t\tlen: 2.05, width: 0.62, lampY: 0.92, yawOffset: 0,\n\t\tbuildGeo: buildScooterGeometry,\n\t\tlights: { len: 2.05, width: 0.62, lampY: 0.92 },\n\t\tglow: { len: 2.05, width: 0.62, headReach: 6.0, headSpread: 2.0, tailReach: 2.2, tailSpread: 1.0 },\n\t\tcolours: SCOOTER_COLOURS, sizeBase: 1.22, sizeJitter: 0.08, // slightly enlarged rider/scooter for miniature legibility\n\t},\n};\n\n// ------------------------------------------------------------------ layer\nexport function createLayer({ THREE, scene }) {\n",
		"\treturn geo;\n}\n\n// City zone-profile moving-traffic mix (city mode).\nconst VEH_CITY_MODE = true;\nconst VEH_PROFILE_NAMES = [\"centro\",\"residential\",\"frontier\",\"coast\",\"condo\"];\nconst VEH_FALLBACK_PROFILE = \"residential\";\nconst VEH_TRAFFIC_MIX = {\"centro\":{\"major\":{\"car\":26,\"colectivo\":24,\"scooter\":10,\"taxi\":26,\"coach\":1.5,\"beetle\":6,\"pickup\":4,\"pickup_cargo\":2.5},\"mixed\":{\"car\":31,\"colectivo\":20,\"scooter\":12,\"taxi\":20,\"coach\":1,\"beetle\":7,\"pickup\":6,\"pickup_cargo\":3},\"avenue\":{\"car\":35,\"colectivo\":14,\"scooter\":16,\"taxi\":12,\"coach\":0.6,\"beetle\":9,\"pickup\":10,\"pickup_cargo\":3.4},\"lane\":{\"car\":50,\"colectivo\":0,\"scooter\":20,\"taxi\":10,\"coach\":0,\"beetle\":10,\"pickup\":7.5,\"pickup_cargo\":2.5}},\"residential\":{\"major\":{\"car\":27,\"colectivo\":20,\"scooter\":14,\"taxi\":13,\"coach\":1.5,\"beetle\":13,\"pickup\":8,\"pickup_cargo\":3.5},\"mixed\":{\"car\":31,\"colectivo\":15,\"scooter\":16,\"taxi\":11,\"coach\":1,\"beetle\":14,\"pickup\":8,\"pickup_cargo\":4},\"avenue\":{\"car\":35,\"colectivo\":11,\"scooter\":18,\"taxi\":9,\"coach\":0.6,\"beetle\":14,\"pickup\":8,\"pickup_cargo\":4.4},\"lane\":{\"car\":40,\"colectivo\":0,\"scooter\":27,\"taxi\":4,\"coach\":0,\"beetle\":18,\"pickup\":8,\"pickup_cargo\":3}},\"frontier\":{\"major\":{\"car\":34,\"colectivo\":6,\"scooter\":17,\"taxi\":4,\"coach\":0.5,\"beetle\":12,\"pickup\":20.5,\"pickup_cargo\":6},\"mixed\":{\"car\":36,\"colectivo\":4,\"scooter\":19,\"taxi\":3,\"coach\":0.2,\"beetle\":12,\"pickup\":19,\"pickup_cargo\":5.8},\"avenue\":{\"car\":38,\"colectivo\":3,\"scooter\":21,\"taxi\":2,\"coach\":0,\"beetle\":12,\"pickup\":18,\"pickup_cargo\":6},\"lane\":{\"car\":40,\"colectivo\":0,\"scooter\":25,\"taxi\":2,\"coach\":0,\"beetle\":12,\"pickup\":17,\"pickup_cargo\":4}},\"coast\":{\"major\":{\"car\":24,\"colectivo\":16,\"scooter\":22,\"taxi\":18,\"coach\":1,\"beetle\":6,\"pickup\":9,\"pickup_cargo\":4},\"mixed\":{\"car\":28,\"colectivo\":12,\"scooter\":24,\"taxi\":14,\"coach\":0.5,\"beetle\":7,\"pickup\":9,\"pickup_cargo\":5.5},\"avenue\":{\"car\":33,\"colectivo\":10,\"scooter\":24,\"taxi\":11,\"coach\":0.4,\"beetle\":8,\"pickup\":9,\"pickup_cargo\":4.6},\"lane\":{\"car\":42,\"colectivo\":0,\"scooter\":30,\"taxi\":8,\"coach\":0,\"beetle\":6,\"pickup\":11,\"pickup_cargo\":3}},\"condo\":{\"major\":{\"car\":18,\"colectivo\":24,\"scooter\":8,\"taxi\":12,\"coach\":1,\"beetle\":4,\"pickup\":21,\"pickup_cargo\":12},\"mixed\":{\"car\":24,\"colectivo\":20,\"scooter\":10,\"taxi\":11,\"coach\":0.5,\"beetle\":5,\"pickup\":19,\"pickup_cargo\":10.5},\"avenue\":{\"car\":31,\"colectivo\":15,\"scooter\":14,\"taxi\":10,\"coach\":0.5,\"beetle\":6,\"pickup\":15,\"pickup_cargo\":8.5},\"lane\":{\"car\":35,\"colectivo\":0,\"scooter\":18,\"taxi\":6,\"coach\":0,\"beetle\":7,\"pickup\":21,\"pickup_cargo\":13}}};\nconst VEH_TYPE_ORDER = [\"car\", \"colectivo\", \"scooter\", \"taxi\", \"coach\", \"beetle\", \"pickup\", \"pickup_cargo\"];\nconst VEH_PROFILE_COUNTS = {};\nconst _vehWarnedProfiles = new Set();\nfunction vehNormalizeProfile(name) {\n\tconst p = String(name == null ? \"\" : name).trim().toLowerCase();\n\tif (VEH_PROFILE_NAMES.indexOf(p) >= 0) return p;\n\tif (!_vehWarnedProfiles.has(p)) {\n\t\t_vehWarnedProfiles.add(p);\n\t\tconsole.warn('vehicles: unknown zone profile \"' + p + '\"; treating as ' + VEH_FALLBACK_PROFILE);\n\t}\n\treturn VEH_FALLBACK_PROFILE;\n}\nasync function vehLoadZones() {\n\ttry {\n\t\tconst [mj, png] = await Promise.all([\n\t\t\tfetch(new URL(\"./shared/zones.json\", import.meta.url)).then((r) => (r.ok ? r.json() : null)),\n\t\t\tfetch(new URL(\"./shared/zones.png\", import.meta.url)).then((r) => (r.ok ? r.arrayBuffer() : null)),\n\t\t]);\n\t\tif (!mj || !png) { console.warn(\"vehicles: shared zones texture missing; using \" + VEH_FALLBACK_PROFILE + \" mix\"); return null; }\n\t\tconst bytes = new Uint8Array(png);\n\t\tif (bytes.length < 33 || bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) throw new Error(\"not a PNG\");\n\t\tconst dv = new DataView(png);\n\t\tlet pos = 8, w = 0, h = 0, bitDepth = 0, colorType = 0, interlace = 0;\n\t\tconst idats = [];\n\t\tlet idatLen = 0;\n\t\twhile (pos + 8 <= bytes.length) {\n\t\t\tconst len = dv.getUint32(pos);\n\t\t\tconst type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);\n\t\t\tif (type === \"IHDR\") {\n\t\t\t\tw = dv.getUint32(pos + 8); h = dv.getUint32(pos + 12);\n\t\t\t\tbitDepth = bytes[pos + 16]; colorType = bytes[pos + 17]; interlace = bytes[pos + 20];\n\t\t\t} else if (type === \"IDAT\") {\n\t\t\t\tidats.push(bytes.subarray(pos + 8, pos + 8 + len)); idatLen += len;\n\t\t\t} else if (type === \"IEND\") break;\n\t\t\tpos += 12 + len;\n\t\t}\n\t\tif (bitDepth !== 8 || colorType !== 6 || interlace !== 0) throw new Error(\"unsupported PNG layout\");\n\t\tconst packed = new Uint8Array(idatLen);\n\t\tlet off = 0;\n\t\tfor (const part of idats) { packed.set(part, off); off += part.length; }\n\t\tconst stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream(\"deflate\"));\n\t\tconst rawBuf = await new Response(stream).arrayBuffer();\n\t\tconst raw = new Uint8Array(rawBuf);\n\t\tconst bpp = 4, stride = w * bpp;\n\t\tif (raw.length < (stride + 1) * h) throw new Error(\"truncated PNG data\");\n\t\tconst px = new Uint8Array(w * h * 4);\n\t\tconst prev = new Uint8Array(stride), cur = new Uint8Array(stride);\n\t\tlet rp = 0;\n\t\tfor (let y = 0; y < h; y++) {\n\t\t\tconst filter = raw[rp++];\n\t\t\tfor (let x = 0; x < stride; x++) {\n\t\t\t\tconst rv = raw[rp++];\n\t\t\t\tconst a = x >= bpp ? cur[x - bpp] : 0;\n\t\t\t\tconst b = prev[x];\n\t\t\t\tconst c = x >= bpp ? prev[x - bpp] : 0;\n\t\t\t\tlet v;\n\t\t\t\tif (filter === 0) v = rv;\n\t\t\t\telse if (filter === 1) v = rv + a;\n\t\t\t\telse if (filter === 2) v = rv + b;\n\t\t\t\telse if (filter === 3) v = rv + ((a + b) >> 1);\n\t\t\t\telse if (filter === 4) {\n\t\t\t\t\tconst pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);\n\t\t\t\t\tv = rv + ((pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c));\n\t\t\t\t} else throw new Error(\"bad PNG filter \" + filter);\n\t\t\t\tcur[x] = v & 255;\n\t\t\t}\n\t\t\tpx.set(cur, y * stride);\n\t\t\tprev.set(cur);\n\t\t}\n\t\tconst names = Array.isArray(mj.profiles) && mj.profiles.length ? mj.profiles.slice() : VEH_PROFILE_NAMES.slice();\n\t\tconst reds = new Set();\n\t\tfor (let i = 0; i < px.length; i += 4) reds.add(px[i]);\n\t\tconst vals = Array.from(reds).sort((a, b) => a - b);\n\t\tlet stops;\n\t\tif (vals.length === names.length) stops = vals;\n\t\telse if (names.length <= 1) stops = [0];\n\t\telse {\n\t\t\tlet step = Math.round(255 / (names.length - 1));\n\t\t\tconst enc = mj.encoding && typeof mj.encoding.R === \"string\" ? mj.encoding.R : \"\";\n\t\t\tconst mm = /index\\s*\\*\\s*(\\d+)/i.exec(enc);\n\t\t\tif (mm && Number(mm[1]) > 0 && Number(mm[1]) * (names.length - 1) <= 255) step = Number(mm[1]);\n\t\t\tstops = names.map((_, i) => i * step);\n\t\t}\n\t\treturn { meta: mj, px, w, h, names, stops };\n\t} catch (err) {\n\t\tconsole.warn(\"vehicles: could not read shared zones texture (\" + String((err && err.message) || err) + \"); using \" + VEH_FALLBACK_PROFILE + \" mix\");\n\t\treturn null;\n\t}\n}\nconst VEH_ZONE_DATA = await vehLoadZones();\nfunction vehZoneAt(x, z) {\n\tconst d = VEH_ZONE_DATA;\n\tif (!d) return { profile: VEH_FALLBACK_PROFILE, commercial: 0, weight: 0 };\n\tconst m = d.meta || {};\n\tconst b = Array.isArray(m.bounds) ? m.bounds : null;\n\tif (!b || b.length < 4) return { profile: VEH_FALLBACK_PROFILE, commercial: 0, weight: 0 };\n\tconst cellM = Number(m.cellM) || 50;\n\tconst col = Math.floor((x - b[0]) / cellM), row = Math.floor((z - b[1]) / cellM);\n\tif (col < 0 || row < 0 || col >= d.w || row >= d.h) return { profile: VEH_FALLBACK_PROFILE, commercial: 0, weight: 0 };\n\tconst o = (row * d.w + col) * 4;\n\tconst r = d.px[o];\n\tlet best = 0, bd = 1e9;\n\tfor (let i = 0; i < d.stops.length; i++) { const dd = Math.abs(d.stops[i] - r); if (dd < bd) { bd = dd; best = i; } }\n\tconst rawName = d.names[best] != null ? d.names[best] : VEH_FALLBACK_PROFILE;\n\treturn { profile: vehNormalizeProfile(rawName), commercial: Math.max(0, Math.min(1, d.px[o + 1] / 255)), weight: Math.max(0, Math.min(1, d.px[o + 2] / 255)) };\n}\nconst _vehMixCache = new Map();\nfunction vehMixCumulative(profile, cls, commercial) {\n\tconst band = Math.round(Math.max(0, Math.min(1, Number(commercial) || 0)) * 4) / 4;\n\tconst key = profile + \"|\" + cls + \"|\" + band;\n\tlet hit = _vehMixCache.get(key);\n\tif (hit) return hit;\n\tconst prof = VEH_TRAFFIC_MIX[profile] || VEH_TRAFFIC_MIX[VEH_FALLBACK_PROFILE];\n\tconst row = (prof && (prof[cls] || prof.avenue || prof.major || prof.lane)) || {};\n\tconst boost = 1 + 0.55 * band;\n\tconst cum = [];\n\tlet total = 0;\n\tfor (const type of VEH_TYPE_ORDER) {\n\t\tlet w = Number(row[type]) || 0;\n\t\tif (type === \"taxi\" || type === \"colectivo\") w *= boost;\n\t\tif (cls === \"lane\" && (type === \"coach\" || type === \"colectivo\")) w = 0;\n\t\ttotal += w; cum.push(total);\n\t}\n\thit = { total, cum };\n\t_vehMixCache.set(key, hit);\n\treturn hit;\n}\nfunction pickTrafficTypeCity(profile, commercial, route, major, mixed, t) {\n\tconst p = vehNormalizeProfile(profile);\n\tconst wide = route.w >= 8;\n\tconst cls = wide ? (major ? \"major\" : mixed ? \"mixed\" : \"avenue\") : \"lane\";\n\tconst mix = vehMixCumulative(p, cls, commercial);\n\tconst pick = Math.max(0, Math.min(0.999999, Number(t) || 0)) * mix.total;\n\tfor (let i = 0; i < mix.cum.length; i++) if (pick < mix.cum[i]) return VEH_TYPE_ORDER[i];\n\treturn \"car\";\n}\nfunction routePointAt(route, s, out) {\n\tconst L = route.length;\n\tlet d = s % L; if (d < 0) d += L;\n\tconst cum = route.cum, n = route.n;\n\tlet lo = 0, hi = n;\n\twhile (lo + 1 < hi) { const mid = (lo + hi) >> 1; if (cum[mid] <= d) lo = mid; else hi = mid; }\n\tconst i = lo, j = (i + 1) % n;\n\tconst seg = cum[i + 1] - cum[i];\n\tconst tt = seg > 1e-6 ? (d - cum[i]) / seg : 0;\n\tout.x = route.x[i] + (route.x[j] - route.x[i]) * tt;\n\tout.z = route.z[i] + (route.z[j] - route.z[i]) * tt;\n}\nconst _vehZp = { x: 0, z: 0 };\nconst TYPES = PROTOTYPE_TYPES;\nconst UNIFORM = [[1, 1, 1]];\nfunction makeKitDef(type, colours, sizeJitter) {\n\tconst inf = PROTOTYPE_INFO[type];\n\treturn {\n\t\tlen: inf.len, width: inf.width, lampY: inf.lampY, yawOffset: 0, bigLamps: !!inf.bigLamps,\n\t\tbuildGeo: (THREE) => prototypeGeometry(THREE, type),\n\t\tlights: { len: inf.len, width: inf.width, lampY: inf.lampY },\n\t\tglow: { len: inf.len, width: inf.width, headReach: inf.glowHeadReach, headSpread: inf.glowHeadSpread, tailReach: inf.glowTailReach, tailSpread: inf.glowTailSpread },\n\t\tcolours, sizeBase: 1.0, sizeJitter,\n\t};\n}\nconst TYPE_DEFS = {\n\tcar: makeKitDef(\"car\", KIT_LIVERY.car.colours, 0.07),\n\ttaxi: makeKitDef(\"taxi\", UNIFORM, 0.03),\n\tcolectivo: makeKitDef(\"colectivo\", UNIFORM, 0.03),\n\tcoach: makeKitDef(\"coach\", UNIFORM, 0.03),\n\tbeetle: makeKitDef(\"beetle\", KIT_LIVERY.beetle.colours, 0.05),\n\tpickup: makeKitDef(\"pickup\", KIT_LIVERY.pickup.colours, 0.04),\n\tpickup_cargo: makeKitDef(\"pickup_cargo\", KIT_LIVERY.pickup_cargo.colours, 0.04),\n\tscooter: {\n\t\tlen: 2.05, width: 0.62, lampY: 0.92, yawOffset: 0,\n\t\tbuildGeo: buildScooterGeometry,\n\t\tlights: { len: 2.05, width: 0.62, lampY: 0.92 },\n\t\tglow: { len: 2.05, width: 0.62, headReach: 6.0, headSpread: 2.0, tailReach: 2.2, tailSpread: 1.0 },\n\t\tcolours: KIT_LIVERY.scooter.colours, sizeBase: 1.22, sizeJitter: 0.08,\n\t},\n};\n// Road-class mix: major avenues carry more colectivos/taxis and a few coaches\n// (coaches only on >=8 m mapped roads); residential streets stay mostly cars,\n// beetles, pickups and scooters. Returns a prototype type for t in [0,1).\nfunction pickTrafficType(route, major, mixed, t) {\n\tconst wide = route.w >= 8;\n\tif (wide && major) {\n\t\tif (t < 0.015) return \"coach\";\n\t\tif (t < 0.225) return \"colectivo\";\n\t\tif (t < 0.425) return \"taxi\";\n\t\tif (t < 0.515) return \"beetle\";\n\t\tif (t < 0.575) return \"pickup\";\n\t\tif (t < 0.595) return \"pickup_cargo\";\n\t\tif (t < 0.715) return \"scooter\";\n\t\treturn \"car\";\n\t}\n\tif (wide && mixed) {\n\t\tif (t < 0.012) return \"coach\";\n\t\tif (t < 0.192) return \"colectivo\";\n\t\tif (t < 0.352) return \"taxi\";\n\t\tif (t < 0.452) return \"beetle\";\n\t\tif (t < 0.522) return \"pickup\";\n\t\tif (t < 0.550) return \"pickup_cargo\";\n\t\tif (t < 0.710) return \"scooter\";\n\t\treturn \"car\";\n\t}\n\tif (wide) {\n\t\tif (t < 0.005) return \"coach\";\n\t\tif (t < 0.115) return \"colectivo\";\n\t\tif (t < 0.215) return \"taxi\";\n\t\tif (t < 0.365) return \"beetle\";\n\t\tif (t < 0.435) return \"pickup\";\n\t\tif (t < 0.460) return \"pickup_cargo\";\n\t\tif (t < 0.680) return \"scooter\";\n\t\treturn \"car\";\n\t}\n\t// residential (narrow 5.5 m lanes): mostly cars, beetles, pickups, scooters\n\tif (t < 0.260) return \"scooter\";\n\tif (t < 0.440) return \"beetle\";\n\tif (t < 0.540) return \"pickup\";\n\tif (t < 0.570) return \"pickup_cargo\";\n\tif (t < 0.620) return \"taxi\";\n\treturn \"car\";\n}\n// Moving-fleet LOD: full models inside 250 m, one 10-tri bevelled box beyond,\n// per-instance cull past the old land-route traffic range (2600 m).\nconst FAR_LOD_M = 250;\nconst TRAFFIC_RANGE_M = Number(LAND_ROUTE_META && LAND_ROUTE_META.radiusM) || 2600;\nconst triCount = (g) => (g.index ? g.index.count / 3 : g.attributes.position.count / 3);\n\n// ------------------------------------------------------------------ layer\nexport function createLayer({ THREE, scene }) {\n",
		"city realism land-traffic hunk 1",
	);
	out = replaceOnce(
		out,
		"\n\t// --- allocate vehicles deterministically: stable id = type + route id + slot\n\tconst vehicles = [];\n\tconst typeBuckets = { car: [], colectivo: [], scooter: [] };\n\tfor (const route of routes) {\n\t\tif (route.length < MIN_ROUTE_M) continue;\n\t\tconst major = route.maj >= 0.5;\n",
		"\n\t// --- allocate vehicles deterministically: stable id = type + route id + slot\n\tconst vehicles = [];\n\tconst typeBuckets = {};\n\tfor (const t of TYPES) typeBuckets[t] = [];\n\tfor (const route of routes) {\n\t\tif (route.length < MIN_ROUTE_M) continue;\n\t\tconst major = route.maj >= 0.5;\n",
		"city realism land-traffic hunk 2",
	);
	out = replaceOnce(
		out,
		"\t\tfor (let j = 0; j < n; j++) {\n\t\t\tconst seed = fnv1a(route.id + \"|slot|\" + j);\n\t\t\tconst rng = mulberry32(seed);\n\t\t\tconst tPick = rng();\n\t\t\tlet type;\n\t\t\t// colectivos only on 8 m mapped roads (never squeezed into 5.5 m residential lanes)\n\t\t\tconst canColectivo = route.w >= 8;\n\t\t\tif (major) type = canColectivo && tPick < 0.20 ? \"colectivo\" : tPick < 0.36 ? \"scooter\" : \"car\";\n\t\t\telse if (mixed) type = canColectivo && tPick < 0.16 ? \"colectivo\" : tPick < 0.38 ? \"scooter\" : \"car\";\n\t\t\telse type = tPick < 0.30 ? \"scooter\" : \"car\";\n\t\t\tconst def = TYPE_DEFS[type];\n\t\t\tconst colour = def.colours[Math.floor(rng() * def.colours.length) % def.colours.length];\n\t\t\tconst size = def.sizeBase * (1 - def.sizeJitter + 2 * def.sizeJitter * rng());\n\t\t\tconst jitter = (rng() - 0.5) * 0.16; // fraction of a cell\n\t\t\tconst phase = ((j + 0.5 + jitter + n) % n) / n * route.length;\n\t\t\tconst duty = DUTY_LO + (MAX_DUTY - DUTY_LO) * rng();\n\t\t\tconst yawJitter = (rng() - 0.5) * 0.0; // keep exact lane tangent\n\t\t\tconst v = {\n",
		"\t\tfor (let j = 0; j < n; j++) {\n\t\t\tconst seed = fnv1a(route.id + \"|slot|\" + j);\n\t\t\tconst rng = mulberry32(seed);\n\t\t\tlet type, def, colour, size, phase;\n\t\t\tif (VEH_CITY_MODE) {\n\t\t\t\tconst tPick = rng();\n\t\t\t\tconst colourPick = rng(), sizePick = rng();\n\t\t\t\tconst jitter = (rng() - 0.5) * 0.16; // fraction of a cell\n\t\t\t\tphase = ((j + 0.5 + jitter + n) % n) / n * route.length;\n\t\t\t\troutePointAt(route, phase, _vehZp);\n\t\t\t\tconst zone = vehZoneAt(_vehZp.x, _vehZp.z);\n\t\t\t\ttype = pickTrafficTypeCity(zone.profile, zone.commercial, route, major, mixed, tPick);\n\t\t\t\tVEH_PROFILE_COUNTS[zone.profile] = (VEH_PROFILE_COUNTS[zone.profile] || 0) + 1;\n\t\t\t\tdef = TYPE_DEFS[type];\n\t\t\t\tcolour = def.colours[Math.floor(colourPick * def.colours.length) % def.colours.length];\n\t\t\t\tsize = def.sizeBase * (1 - def.sizeJitter + 2 * def.sizeJitter * sizePick);\n\t\t\t} else {\n\t\t\t\tconst tPick = rng();\n\t\t\t\ttype = pickTrafficType(route, major, mixed, tPick);\n\t\t\t\tdef = TYPE_DEFS[type];\n\t\t\t\tcolour = def.colours[Math.floor(rng() * def.colours.length) % def.colours.length];\n\t\t\t\tsize = def.sizeBase * (1 - def.sizeJitter + 2 * def.sizeJitter * rng());\n\t\t\t\tconst jitter = (rng() - 0.5) * 0.16; // fraction of a cell\n\t\t\t\tphase = ((j + 0.5 + jitter + n) % n) / n * route.length;\n\t\t\t}\n\t\t\tconst duty = DUTY_LO + (MAX_DUTY - DUTY_LO) * rng();\n\t\t\tconst yawJitter = (rng() - 0.5) * 0.0; // keep exact lane tangent\n\t\t\tconst v = {\n",
		"city realism land-traffic hunk 3",
	);
	out = replaceOnce(
		out,
		"\tconst meshes = {};\n\tconst disposables = [bodyMat, lampMat, glowMat];\n\tlet triangles = 0;\n\tfor (const type of [\"car\", \"colectivo\", \"scooter\"]) {\n\t\tconst def = TYPE_DEFS[type];\n\t\tconst list = typeBuckets[type];\n\t\tconst count = list.length;\n",
		"\tconst meshes = {};\n\tconst disposables = [bodyMat, lampMat, glowMat];\n\tlet triangles = 0;\n\tfor (const type of TYPES) {\n\t\tconst def = TYPE_DEFS[type];\n\t\tconst list = typeBuckets[type];\n\t\tconst count = list.length;\n",
		"city realism land-traffic hunk 4",
	);
	out = replaceOnce(
		out,
		"\t\t\tv.instIndex = i;\n\t\t}\n\t\tif (body.instanceColor) body.instanceColor.needsUpdate = true;\n\t\tconst lampGeo = buildLampGeometry(THREE, def.lights, type === \"colectivo\");\n\t\tconst lamps = new THREE.InstancedMesh(lampGeo, lampMat, count);\n\t\tlamps.name = `land-traffic:${type}:lamps`;\n\t\tlamps.instanceMatrix.setUsage(THREE.DynamicDrawUsage);\n",
		"\t\t\tv.instIndex = i;\n\t\t}\n\t\tif (body.instanceColor) body.instanceColor.needsUpdate = true;\n\t\tconst lampGeo = buildLampGeometry(THREE, def.lights, !!def.bigLamps);\n\t\tconst lamps = new THREE.InstancedMesh(lampGeo, lampMat, count);\n\t\tlamps.name = `land-traffic:${type}:lamps`;\n\t\tlamps.instanceMatrix.setUsage(THREE.DynamicDrawUsage);\n",
		"city realism land-traffic hunk 5",
	);
	out = replaceOnce(
		out,
		"\t\tglow.frustumCulled = false; glow.castShadow = false; glow.receiveShadow = false;\n\t\tglow.renderOrder = 3; glow.visible = false;\n\t\tgroup.add(body, lamps, glow);\n\t\tmeshes[type] = { body, lamps, glow, list, count };\n\t\tdisposables.push(bodyGeo, lampGeo, glowGeo);\n\t\tconst tris = (geo) => (geo.index ? geo.index.count / 3 : geo.attributes.position.count / 3);\n\t\ttriangles += count * (tris(bodyGeo) + tris(lampGeo) + tris(glowGeo));\n\t}\n\tscene.add(group);\n\n\t// scratch objects\n",
		"\t\tglow.frustumCulled = false; glow.castShadow = false; glow.receiveShadow = false;\n\t\tglow.renderOrder = 3; glow.visible = false;\n\t\tgroup.add(body, lamps, glow);\n\t\tmeshes[type] = { body, lamps, glow, list, count, bodyTris: triCount(bodyGeo), lampTris: triCount(lampGeo), glowTris: triCount(glowGeo) };\n\t\tdisposables.push(bodyGeo, lampGeo, glowGeo);\n\t\tconst tris = (geo) => (geo.index ? geo.index.count / 3 : geo.attributes.position.count / 3);\n\t\ttriangles += count * (tris(bodyGeo) + tris(lampGeo) + tris(glowGeo));\n\t}\n\t// one shared far-LOD instanced mesh: single bevelled box with roof colour (10 tris)\n\tconst farGeo = buildFarBoxGeometry(THREE);\n\tconst farBodies = new THREE.InstancedMesh(farGeo, bodyMat, vehicles.length);\n\tfarBodies.name = \"land-traffic:far:bodies\";\n\tfarBodies.instanceMatrix.setUsage(THREE.DynamicDrawUsage);\n\tfarBodies.frustumCulled = false; farBodies.castShadow = false; farBodies.receiveShadow = false;\n\tfarBodies.renderOrder = 1; farBodies.count = 0; farBodies.visible = false;\n\tconst _fc = new THREE.Color();\n\tfor (let fi = 0; fi < vehicles.length; fi++) {\n\t\tconst v = vehicles[fi];\n\t\t_fc.setRGB(v.colour[0], v.colour[1], v.colour[2], THREE.SRGBColorSpace);\n\t\tfarBodies.setColorAt(fi, _fc);\n\t}\n\tif (farBodies.instanceColor) farBodies.instanceColor.needsUpdate = true;\n\tgroup.add(farBodies);\n\tdisposables.push(farGeo);\n\tconst farBoxTris = triCount(farGeo);\n\tscene.add(group);\n\n\t// scratch objects\n",
		"city realism land-traffic hunk 6",
	);
	out = replaceOnce(
		out,
		"\tconst _smp = { x: 0, z: 0, headingRad: 0 };\n\n\tlet lastWriteTime = NaN, lastWriteHour = NaN, lastWriteNight = NaN, lastColectivoOn = null, wasShown = false;\n\tconst statsObj = {\n\t\tlayer: \"land-traffic\", routes: routes.length, vehicles: vehicles.length,\n\t\tbyType: { car: typeBuckets.car.length, colectivo: typeBuckets.colectivo.length, scooter: typeBuckets.scooter.length },\n\t\tactive: 0, visible: 0, activeByType: { car: 0, colectivo: 0, scooter: 0 },\n\t\tactivity: 0, hour: 0, night: 0, lights: 0, time: 0, drawMeshes: 0, triangles,\n\t\tsource: \"work/roads.json\", schema: LAND_ROUTE_META.schema, totalRouteM: LAND_ROUTE_META.totalLengthM,\n\t\tgate: \"off\",\n\t};\n",
		"\tconst _smp = { x: 0, z: 0, headingRad: 0 };\n\n\tlet lastWriteTime = NaN, lastWriteHour = NaN, lastWriteNight = NaN, lastColectivoOn = null, wasShown = false;\n\tlet lastCamX = NaN, lastCamZ = NaN, lastCamY = NaN, lastNear = 0, lastFar = 0, lastCulled = 0, lastDrawnTris = 0, lastDrawMeshes = 0;\n\tconst statsObj = {\n\t\tlayer: \"land-traffic\", routes: routes.length, vehicles: vehicles.length,\n\t\tbyType: Object.fromEntries(TYPES.map((t) => [t, typeBuckets[t].length])),\n\t\tactive: 0, visible: 0, activeByType: Object.fromEntries(TYPES.map((t) => [t, 0])),\n\t\tactivity: 0, hour: 0, night: 0, lights: 0, time: 0, drawMeshes: 0, triangles, near: 0, far: 0, culled: 0, farLodM: FAR_LOD_M, rangeM: TRAFFIC_RANGE_M, mixMode: VEH_CITY_MODE ? \"zone-profile\" : \"legacy\", profileCounts: VEH_PROFILE_COUNTS,\n\t\tsource: \"work/roads.json\", schema: LAND_ROUTE_META.schema, totalRouteM: LAND_ROUTE_META.totalLengthM,\n\t\tgate: \"off\",\n\t};\n",
		"city realism land-traffic hunk 7",
	);
	out = replaceOnce(
		out,
		"\n\t\t// update vehicle states\n\t\tlet activeCount = 0;\n\t\tconst activeByType = { car: 0, colectivo: 0, scooter: 0 };\n\t\tfor (let vi = 0; vi < vehicles.length; vi++) {\n\t\t\tconst v = vehicles[vi];\n\t\t\tconst route = routes[v.routeIndex];\n",
		"\n\t\t// update vehicle states\n\t\tlet activeCount = 0;\n\t\tconst activeByType = Object.fromEntries(TYPES.map((t) => [t, 0]));\n\t\tfor (let vi = 0; vi < vehicles.length; vi++) {\n\t\t\tconst v = vehicles[vi];\n\t\t\tconst route = routes[v.routeIndex];\n",
		"city realism land-traffic hunk 8",
	);
	out = replaceOnce(
		out,
		"\t\t\tif (act) { activeCount++; activeByType[v.type]++; }\n\t\t}\n\n\t\t// write instance matrices only when needed (hidden layers and unchanged frames do no work)\n\t\tconst stateChanged = t !== lastWriteTime || h !== lastWriteHour || ng !== lastWriteNight || colectivoOn !== lastColectivoOn;\n\t\tif (show && (stateChanged || !wasShown)) {\n\t\t\tconst lampsOn = lights > 0.01;\n\t\t\tlampMat.color.setRGB(lights, lights, lights);\n\t\t\tglowMat.opacity = 0.9 * lights;\n\t\t\tfor (const type of [\"car\", \"colectivo\", \"scooter\"]) {\n\t\t\t\tconst m = meshes[type];\n\t\t\t\tif (!m) continue;\n\t\t\t\tconst list = m.list, body = m.body, lamps = m.lamps, glow = m.glow;\n\t\t\t\tlamps.visible = lampsOn; glow.visible = lampsOn;\n\t\t\t\tfor (let i = 0; i < m.count; i++) {\n\t\t\t\t\tconst v = list[i];\n\t\t\t\t\tconst sc = v.scale;\n\t\t\t\t\tif (sc <= 0.001) {\n\t\t\t\t\t\t_m.makeScale(0, 0, 0); _m.setPosition(v.x, 0, v.z);\n\t\t\t\t\t\tbody.setMatrixAt(i, _m);\n\t\t\t\t\t\tif (lampsOn) { lamps.setMatrixAt(i, _m); glow.setMatrixAt(i, _m); }\n\t\t\t\t\t\tcontinue;\n\t\t\t\t\t}\n\t\t\t\t\t_p.set(v.x, ROAD_Y, v.z);\n\t\t\t\t\t// THREE rotation about Y: +X forward headingRad = atan2(-dz, dx) maps +X to (dx,dz)\n\t\t\t\t\t_q.setFromAxisAngle(_up, v.headingRad);\n\t\t\t\t\t_s.set(sc * v.size, sc * v.size, sc * v.size);\n\t\t\t\t\t_m.compose(_p, _q, _s);\n\t\t\t\t\tbody.setMatrixAt(i, _m);\n\t\t\t\t\tif (lampsOn) { lamps.setMatrixAt(i, _m); glow.setMatrixAt(i, _m); }\n\t\t\t\t}\n\t\t\t\tbody.instanceMatrix.needsUpdate = true;\n\t\t\t\tif (lampsOn) { lamps.instanceMatrix.needsUpdate = true; glow.instanceMatrix.needsUpdate = true; }\n\t\t\t}\n\t\t\tlastWriteTime = t; lastWriteHour = h; lastWriteNight = ng; lastColectivoOn = colectivoOn;\n\t\t}\n\t\twasShown = show;\n\t\tstatsObj.active = activeCount; statsObj.visible = show ? activeCount : 0;\n\t\tstatsObj.activeByType = activeByType; statsObj.activity = Math.round(A * 1000) / 1000;\n\t\tstatsObj.hour = Math.round(h * 1000) / 1000; statsObj.night = Math.round(ng * 1000) / 1000;\n\t\tstatsObj.lights = Math.round(lights * 1000) / 1000; statsObj.time = Math.round(t * 1000) / 1000;\n\t\tstatsObj.drawMeshes = show ? 3 * 3 : 0; // body+lamps+glow per type (lamps/glow hidden by day)\n\t\tstatsObj.gate = !on ? \"effect-off\" : altGate ? \"altitude-gate\" : \"visible\";\n\t\tstatsObj.colectivoOn = colectivoOn;\n\t\treturn statsObj;\n",
		"\t\t\tif (act) { activeCount++; activeByType[v.type]++; }\n\t\t}\n\n\t\t// per-instance distance LOD/cull + compacted instance matrices\n\t\tconst camX = camera && camera.position ? camera.position.x : 0;\n\t\tconst camZ = camera && camera.position ? camera.position.z : 0;\n\t\tconst camY = camera && camera.position ? camera.position.y : 0;\n\t\tconst camMoved = Math.abs(camX - lastCamX) > 0.05 || Math.abs(camZ - lastCamZ) > 0.05 || Math.abs(camY - lastCamY) > 0.05;\n\t\tconst stateChanged = t !== lastWriteTime || h !== lastWriteHour || ng !== lastWriteNight || colectivoOn !== lastColectivoOn || camMoved;\n\t\tif (show && (stateChanged || !wasShown)) {\n\t\t\tconst lampsOn = lights > 0.01;\n\t\t\tlampMat.color.setRGB(lights, lights, lights);\n\t\t\tglowMat.opacity = 0.9 * lights;\n\t\t\tconst nearCount = {};\n\t\t\tfor (const type of TYPES) nearCount[type] = 0;\n\t\t\tlet farCount = 0, culledCount = 0, drawsNow = 0, trisNow = 0;\n\t\t\tfor (let vi = 0; vi < vehicles.length; vi++) {\n\t\t\t\tconst v = vehicles[vi];\n\t\t\t\tconst sc = v.scale;\n\t\t\t\tif (sc <= 0.001) { v.lod = 0; continue; }\n\t\t\t\tconst dx = v.x - camX, dz = v.z - camZ;\n\t\t\t\tconst d2 = dx * dx + dz * dz;\n\t\t\t\tif (d2 > TRAFFIC_RANGE_M * TRAFFIC_RANGE_M) { v.lod = -1; culledCount++; continue; }\n\t\t\t\t_p.set(v.x, ROAD_Y, v.z);\n\t\t\t\t_q.setFromAxisAngle(_up, v.headingRad);\n\t\t\t\tif (d2 > FAR_LOD_M * FAR_LOD_M) {\n\t\t\t\t\tconst inf = PROTOTYPE_INFO[v.type] || { len: 4.5, width: 1.9, lodH: 1.5 };\n\t\t\t\t\tconst fi = farCount++;\n\t\t\t\t\t_s.set(sc * v.size * inf.len, sc * v.size * (inf.lodH || 1.5), sc * v.size * inf.width);\n\t\t\t\t\t_m.compose(_p, _q, _s);\n\t\t\t\t\tfarBodies.setMatrixAt(fi, _m);\n\t\t\t\t\t_fc.setRGB(v.colour[0], v.colour[1], v.colour[2], THREE.SRGBColorSpace);\n\t\t\t\t\tfarBodies.setColorAt(fi, _fc);\n\t\t\t\t\tv.lod = 2;\n\t\t\t\t} else {\n\t\t\t\t\tconst m = meshes[v.type];\n\t\t\t\t\tif (!m) { v.lod = 0; continue; }\n\t\t\t\t\tconst ni = nearCount[v.type]++;\n\t\t\t\t\t_s.set(sc * v.size, sc * v.size, sc * v.size);\n\t\t\t\t\t_m.compose(_p, _q, _s);\n\t\t\t\t\tm.body.setMatrixAt(ni, _m);\n\t\t\t\t\t_fc.setRGB(v.colour[0], v.colour[1], v.colour[2], THREE.SRGBColorSpace);\n\t\t\t\t\tm.body.setColorAt(ni, _fc);\n\t\t\t\t\tif (lampsOn) { m.lamps.setMatrixAt(ni, _m); m.glow.setMatrixAt(ni, _m); }\n\t\t\t\t\tv.lod = 1;\n\t\t\t\t}\n\t\t\t}\n\t\t\tfor (const type of TYPES) {\n\t\t\t\tconst m = meshes[type];\n\t\t\t\tif (!m) continue;\n\t\t\t\tconst nc = nearCount[type];\n\t\t\t\tm.body.count = nc; m.body.visible = nc > 0;\n\t\t\t\tm.body.instanceMatrix.needsUpdate = true;\n\t\t\t\tif (nc > 0 && m.body.instanceColor) m.body.instanceColor.needsUpdate = true;\n\t\t\t\tif (nc > 0) {\n\t\t\t\t\tdrawsNow++;\n\t\t\t\t\ttrisNow += nc * m.bodyTris;\n\t\t\t\t\tif (lampsOn) trisNow += nc * (m.lampTris + m.glowTris);\n\t\t\t\t}\n\t\t\t\tm.lamps.count = lampsOn ? nc : 0; m.lamps.visible = lampsOn && nc > 0;\n\t\t\t\tm.glow.count = lampsOn ? nc : 0; m.glow.visible = lampsOn && nc > 0;\n\t\t\t\tif (lampsOn) { m.lamps.instanceMatrix.needsUpdate = true; m.glow.instanceMatrix.needsUpdate = true; }\n\t\t\t\tif (lampsOn && nc > 0) drawsNow += 2;\n\t\t\t}\n\t\t\tfarBodies.count = farCount; farBodies.visible = farCount > 0;\n\t\t\tfarBodies.instanceMatrix.needsUpdate = true;\n\t\t\tif (farCount > 0 && farBodies.instanceColor) farBodies.instanceColor.needsUpdate = true;\n\t\t\tif (farCount > 0) { drawsNow++; trisNow += farCount * farBoxTris; }\n\t\t\tlet nearTotal = 0;\n\t\t\tfor (const type of TYPES) nearTotal += nearCount[type];\n\t\t\tlastNear = nearTotal; lastFar = farCount; lastCulled = culledCount;\n\t\t\tlastDrawnTris = trisNow; lastDrawMeshes = drawsNow;\n\t\t\tlastWriteTime = t; lastWriteHour = h; lastWriteNight = ng; lastColectivoOn = colectivoOn;\n\t\t\tlastCamX = camX; lastCamZ = camZ; lastCamY = camY;\n\t\t}\n\t\twasShown = show;\n\t\tstatsObj.active = activeCount; statsObj.visible = show ? activeCount : 0;\n\t\tstatsObj.activeByType = activeByType; statsObj.activity = Math.round(A * 1000) / 1000;\n\t\tstatsObj.hour = Math.round(h * 1000) / 1000; statsObj.night = Math.round(ng * 1000) / 1000;\n\t\tstatsObj.lights = Math.round(lights * 1000) / 1000; statsObj.time = Math.round(t * 1000) / 1000;\n\t\tstatsObj.drawMeshes = show ? lastDrawMeshes : 0;\n\t\tstatsObj.triangles = show ? lastDrawnTris : 0;\n\t\tstatsObj.near = show ? lastNear : 0; statsObj.far = show ? lastFar : 0; statsObj.culled = show ? lastCulled : 0;\n\t\tstatsObj.gate = !on ? \"effect-off\" : altGate ? \"altitude-gate\" : \"visible\";\n\t\tstatsObj.colectivoOn = colectivoOn;\n\t\treturn statsObj;\n",
		"city realism land-traffic hunk 9",
	);
	out = replaceOnce(
		out,
		"\n\tfunction dispose() {\n\t\tscene.remove(group);\n\t\tfor (const g of disposables) { try { g.dispose(); } catch (_) {} }\n\t\tfor (const type of Object.keys(meshes)) {\n\t\t\tconst m = meshes[type];\n",
		"\n\tfunction dispose() {\n\t\tscene.remove(group);\n\t\ttry { if (farBodies && farBodies.dispose) farBodies.dispose(); } catch (_) {}\n\t\tfor (const g of disposables) { try { g.dispose(); } catch (_) {} }\n\t\tfor (const type of Object.keys(meshes)) {\n\t\t\tconst m = meshes[type];\n",
		"city realism land-traffic hunk 10",
	);
	return out;
}

function transformCityMarineLife(src) {
	let out = src;
	out = replaceOnce(
		out,
		" */\n\nexport const MARINE_SCHEMA = \"atlas-v4-marine-life/1\";\nexport const WATER_Y = 0.45; // sea mesh plane in runtime/main.mjs\n\n/*\n * Closed, smoothed (2x Chaikin) nearshore loops. Each loop comes from an archive ocean lane:\n",
		" */\n\nexport const MARINE_SCHEMA = \"atlas-v4-marine-life/1\";\nexport const WATER_Y = -0.75; // sea mesh plane in runtime/main.mjs\n\n/*\n * Closed, smoothed (2x Chaikin) nearshore loops. Each loop comes from an archive ocean lane:\n",
		"city realism marine-life hunk 0",
	);
	out = replaceOnce(
		out,
		"\n\treturn { update, dispose, stats };\n}\n",
		"\n\treturn { update, dispose, stats };\n}\n\n/* COAST-LOOPS:start */\n// Added for the coast site: extra validated nearshore loops (generated by tools/coast.mjs).\nMARINE_ROUTES[\"pescadores-panga\"] = {\"id\":\"marine-pescadores-panga-loop\",\"kind\":\"water\",\"closed\":true,\"source\":\"CoastField shoreline(z) + 145-220 m seaward lane, z -1850..-1250 (validated)\",\"points\":[[3072.15,-1812.5],[3071.8,-1787.5],[3071.54,-1762.5],[3071.36,-1737.5],[3071.27,-1712.5],[3071.27,-1687.5],[3071.27,-1662.5],[3071.27,-1637.5],[3071.27,-1612.5],[3071.27,-1587.5],[3070.51,-1562.5],[3068.98,-1537.5],[3066.69,-1512.5],[3063.64,-1487.5],[3060.59,-1462.5],[3057.54,-1437.5],[3054.48,-1412.5],[3051.43,-1387.5],[3048.65,-1362.5],[3046.13,-1337.5],[3043.89,-1312.5],[3041.91,-1287.5],[3040.61,-1267.85],[3039.97,-1253.56],[3040.01,-1244.62],[3040.73,-1241.03],[3041.77,-1237.58],[3043.14,-1234.27],[3044.85,-1231.09],[3046.88,-1228.05],[3049.16,-1225.26],[3051.7,-1222.72],[3054.49,-1220.44],[3057.53,-1218.4],[3060.71,-1216.7],[3064.02,-1215.33],[3067.47,-1214.28],[3071.06,-1213.57],[3074.65,-1213.21],[3078.24,-1213.21],[3081.82,-1213.57],[3085.41,-1214.28],[3088.86,-1215.33],[3092.18,-1216.7],[3095.36,-1218.4],[3098.4,-1220.44],[3101.19,-1222.72],[3103.72,-1225.26],[3106.01,-1228.05],[3108.04,-1231.09],[3109.74,-1234.27],[3111.12,-1237.58],[3112.16,-1241.03],[3112.87,-1244.62],[3113.9,-1253.56],[3115.25,-1267.85],[3116.91,-1287.5],[3118.89,-1312.5],[3121.13,-1337.5],[3123.65,-1362.5],[3126.43,-1387.5],[3129.48,-1412.5],[3132.54,-1437.5],[3135.59,-1462.5],[3138.64,-1487.5],[3141.69,-1512.5],[3143.98,-1537.5],[3145.51,-1562.5],[3146.27,-1587.5],[3146.27,-1612.5],[3146.27,-1637.5],[3146.27,-1662.5],[3146.27,-1687.5],[3146.27,-1712.5],[3146.36,-1737.5],[3146.54,-1762.5],[3146.8,-1787.5],[3147.15,-1812.5],[3147.24,-1832.15],[3147.06,-1846.44],[3146.62,-1855.38],[3145.9,-1858.97],[3144.86,-1862.42],[3143.49,-1865.73],[3141.78,-1868.91],[3139.75,-1871.95],[3137.47,-1874.74],[3134.93,-1877.28],[3132.14,-1879.56],[3129.1,-1881.6],[3125.92,-1883.3],[3122.61,-1884.67],[3119.16,-1885.72],[3115.57,-1886.43],[3111.98,-1886.79],[3108.39,-1886.79],[3104.8,-1886.43],[3101.22,-1885.72],[3097.77,-1884.67],[3094.45,-1883.3],[3091.27,-1881.6],[3088.23,-1879.56],[3085.44,-1877.28],[3082.91,-1874.74],[3080.62,-1871.95],[3078.59,-1868.91],[3076.89,-1865.73],[3075.51,-1862.42],[3074.47,-1858.97],[3073.76,-1855.38],[3073.13,-1846.44],[3072.6,-1832.15]]};\nMARINE_ROUTES[\"pescadores-approach\"] = {\"id\":\"marine-pescadores-approach-loop\",\"kind\":\"water\",\"closed\":true,\"source\":\"landing tip 24 m off Playa Pescadores shoreline, lobe 145-230 m offshore, z -1780..-1280 (validated; landing-approach exception inside 130 m of tip)\",\"points\":[[2935.61,-1309.37],[2942.11,-1315.62],[2949.79,-1322.5],[2958.67,-1330],[2968.73,-1338.12],[2979.98,-1346.87],[2991.99,-1356.56],[3004.77,-1367.19],[3018.31,-1378.75],[3032.61,-1391.25],[3044.54,-1406.25],[3054.1,-1423.75],[3061.28,-1443.75],[3066.1,-1466.25],[3069.89,-1490],[3072.67,-1515],[3074.42,-1541.25],[3075.16,-1568.75],[3075.72,-1596.25],[3076.08,-1623.75],[3076.27,-1651.25],[3076.27,-1678.75],[3078.77,-1703.12],[3083.77,-1724.37],[3091.27,-1742.5],[3101.27,-1757.5],[3111.27,-1766.87],[3121.27,-1770.62],[3131.27,-1768.75],[3141.27,-1761.25],[3148.77,-1750.62],[3153.77,-1736.87],[3156.27,-1720],[3156.27,-1700],[3156.27,-1679.37],[3156.27,-1658.12],[3156.27,-1636.25],[3156.27,-1613.75],[3155.19,-1591.25],[3153.04,-1568.75],[3149.82,-1546.25],[3145.52,-1523.75],[3141.04,-1502.5],[3136.39,-1482.5],[3131.56,-1463.75],[3126.56,-1446.25],[3118.97,-1430],[3108.77,-1415],[3095.98,-1401.25],[3080.6,-1388.75],[3065.89,-1377.19],[3051.87,-1366.56],[3038.52,-1356.87],[3025.85,-1348.12],[3013.67,-1339.69],[3001.96,-1331.56],[2990.73,-1323.75],[2979.98,-1316.25],[2969.67,-1309.19],[2959.79,-1302.56],[2950.36,-1296.37],[2941.36,-1290.62],[2934.48,-1287.44],[2929.73,-1286.81],[2927.11,-1288.75],[2926.61,-1293.25],[2927.86,-1298.19],[2930.86,-1303.56]]};\nBOATS.push({ id: \"fishing-pescadores\", name: \"Panga pescadora de Playa Pescadores\", model: \"fishing\", route: \"pescadores-panga\", length: 8.2, speed: 4.1, phase: 240, seed: 7.3, windows: [[5.2, 16.5, 0.7]], wake: { length: 40, stern: 3.4, halfWidth: 1.3, spread: 1.4, opacity: 0.94, seed: 7.7 }, maxDist: 6200, maxAlt: 3000 });\nBOATS.push({ id: \"panga-approach\", name: \"Panga de Playa Pescadores\", model: \"panga\", route: \"pescadores-approach\", length: 6.4, speed: 3.1, phase: 18, seed: 8.1, windows: [[5.5, 18.5, 0.75]], wake: { length: 32, stern: 2.8, halfWidth: 1.0, spread: 1.15, opacity: 0.9, seed: 8.4 }, maxDist: 6200, maxAlt: 3000 });\n/* COAST-LOOPS:end */\n",
		"city realism marine-life hunk 1",
	);
	return out;
}

/* ------------------------------------------------------------------ per-frame CPU transforms (r3) */
// ATLAS-PERF-R3: all-sector/all-instance iterators cache by camera/cadence, cull distance first,
// and skip work when hidden or unchanged. Applied to runtime code and layer modules via build
// transforms (vendor generated files are never edited in place).
function transformCityPerfLandTraffic(src) {
	let out = src;
	out = replaceOnce(
		out,
		"function update({ time, hour, night, camera, effects } = {}) {",
		"function update({ time, hour, night, camera, effects, openingMotion, openingSlow, openingFrame } = {}) {\n\t\t// ATLAS-PERF-R3: live-traffic simulation runs at ~15 Hz during opening motion (skipping the\n\t\t// first 3 of every 4 motion frames); on a very slow display cadence the paused-motion frame\n\t\t// cost is skipped like the static layers. Holds/rest and the first frame keep full cadence.\n\t\tif (openingMotion && (openingSlow || (((openingFrame | 0) + 1) & 3) !== 0)) return statsObj;",
		"perf-r3 land-traffic opening motion cadence",
	);
	out = replaceOnce(
		out,
		"\t\t// time-dependent speed: shared-clock pure function (deterministic stills, smooth live advance)\n\t\tconst timeFactor = A;\n\n\t\t// update vehicle states\n\t\tlet activeCount = 0;",
		"\t\t// time-dependent speed: shared-clock pure function (deterministic stills, smooth live advance)\n\t\tconst timeFactor = A;\n\t\tif (!show) {\n\t\t\tstatsObj.visible = 0; statsObj.drawMeshes = 0; statsObj.triangles = 0;\n\t\t\tstatsObj.near = 0; statsObj.far = 0; statsObj.culled = 0;\n\t\t\tstatsObj.gate = !on ? \"effect-off\" : \"altitude-gate\"; statsObj.colectivoOn = colectivoOn;\n\t\t\twasShown = false; lastWriteTime = NaN;\n\t\t\treturn statsObj;\n\t\t}\n\t\tconst camX = camera && camera.position ? camera.position.x : 0;\n\t\tconst camZ = camera && camera.position ? camera.position.z : 0;\n\t\tconst camY = camera && camera.position ? camera.position.y : 0;\n\t\tconst camMoved = Math.abs(camX - lastCamX) > 0.05 || Math.abs(camZ - lastCamZ) > 0.05 || Math.abs(camY - lastCamY) > 0.05;\n\t\tconst stateChanged = t !== lastWriteTime || h !== lastWriteHour || ng !== lastWriteNight || colectivoOn !== lastColectivoOn || camMoved || trafficRevision !== lastWriteTrafficRevision;\n\t\tif (!stateChanged && wasShown) return statsObj;\n\n\t\t// update vehicle states\n\t\tlet activeCount = 0;",
		"perf-r3 land-traffic skip hidden/unchanged states",
	);
	out = replaceOnce(
		out,
		"\t\t// per-instance distance LOD/cull + compacted instance matrices\n\t\tconst camX = camera && camera.position ? camera.position.x : 0;\n\t\tconst camZ = camera && camera.position ? camera.position.z : 0;\n\t\tconst camY = camera && camera.position ? camera.position.y : 0;\n\t\tconst camMoved = Math.abs(camX - lastCamX) > 0.05 || Math.abs(camZ - lastCamZ) > 0.05 || Math.abs(camY - lastCamY) > 0.05;\n\t\tconst stateChanged = t !== lastWriteTime || h !== lastWriteHour || ng !== lastWriteNight || colectivoOn !== lastColectivoOn || camMoved || trafficRevision !== lastWriteTrafficRevision;\n\t\tif (show && (stateChanged || !wasShown)) {",
		"\t\t// per-instance distance LOD/cull + compacted instance matrices\n\t\tif (show && (stateChanged || !wasShown)) {",
		"perf-r3 land-traffic shared stateChanged",
	);
	return out;
}

function transformArchitectureAsset(src) {
	let out = src;
	out = replaceOnce(
		out,
		"export function updateArchitectureCells(cam) {\n\tif (!cam) return;\n\tstate.cam = cam;\n\tsyncCells(cam);\n}",
		"let __archPerfSig = \"\", __archPerfAt = 0;\nexport function updateArchitectureCells(cam, runtimeState) {\n\tif (!cam) return;\n\t// ATLAS-PERF-R3: opening motion updates this static layer every 8th frame (hold/rest keep full cadence).\n\tif (runtimeState && runtimeState.openingHold && runtimeState.openingHold.active && (runtimeState.openingHold.motion || runtimeState.openingHold.quiescing)) { if (runtimeState.openingSlowFrame || ((((runtimeState.openingMotionFrameIndex | 0) + 1) & 31) !== 17)) return; }\n\tstate.cam = cam;\n\t// ATLAS-PERF-R3: cells are static; re-scan only on camera change and at a bounded cadence.\n\tconst p = cam.position;\n\tconst me = cam.matrixWorld && cam.matrixWorld.elements ? cam.matrixWorld.elements : null;\n\tconst nowT = (typeof performance !== \"undefined\" && performance.now) ? performance.now() : Date.now();\n\tconst sig = (p ? p.x.toFixed(1) + \",\" + p.y.toFixed(1) + \",\" + p.z.toFixed(1) : \"0\") + \"|\" + (me ? me[8].toFixed(2) + \",\" + me[9].toFixed(2) + \",\" + me[10].toFixed(2) : \"\") + \"|\" + state.sectors.size;\n\tif (sig === __archPerfSig) return;\n\tif (__archPerfAt && nowT - __archPerfAt < 45) return;\n\t__archPerfSig = sig; __archPerfAt = nowT;\n\tsyncCells(cam);\n}",
		"perf-r3 architecture update cache",
	);
	return out;
}

function transformFrontagesAsset(src) {
	let out = src;
	out = replaceOnce(
		out,
		"export function updateFrontagesCells(cam) {\n\tif (!cam) return;\n\tstate.cam = cam;\n\tsyncCells(cam);\n}",
		"let __fronPerfSig = \"\", __fronPerfAt = 0;\nexport function updateFrontagesCells(cam, runtimeState) {\n\tif (!cam) return;\n\t// ATLAS-PERF-R3: opening motion updates this static layer every 8th frame (hold/rest keep full cadence).\n\tif (runtimeState && runtimeState.openingHold && runtimeState.openingHold.active && (runtimeState.openingHold.motion || runtimeState.openingHold.quiescing)) { if (runtimeState.openingSlowFrame || ((((runtimeState.openingMotionFrameIndex | 0) + 1) & 31) !== 18)) return; }\n\tstate.cam = cam;\n\t// ATLAS-PERF-R3: cells are static; re-scan only on camera change and at a bounded cadence.\n\tconst p = cam.position;\n\tconst me = cam.matrixWorld && cam.matrixWorld.elements ? cam.matrixWorld.elements : null;\n\tconst nowT = (typeof performance !== \"undefined\" && performance.now) ? performance.now() : Date.now();\n\tconst sig = (p ? p.x.toFixed(1) + \",\" + p.y.toFixed(1) + \",\" + p.z.toFixed(1) : \"0\") + \"|\" + (me ? me[8].toFixed(2) + \",\" + me[9].toFixed(2) + \",\" + me[10].toFixed(2) : \"\") + \"|\" + state.sectors.size;\n\tif (sig === __fronPerfSig) return;\n\tif (__fronPerfAt && nowT - __fronPerfAt < 45) return;\n\t__fronPerfSig = sig; __fronPerfAt = nowT;\n\tsyncCells(cam);\n}",
		"perf-r3 frontages update cache",
	);
	return out;
}

function transformRoofsAsset(src) {
	let out = src;
	out = replaceOnce(
		out,
		"export function updateRoofClutter(cam) {",
		"export function updateRoofClutter(cam, runtimeState) {",
		"perf-r3 roofs update signature",
	);
	out = replaceOnce(
		out,
		"\tstate.cam = cam;\n\tsyncSectors(cam);",
		"\t// ATLAS-PERF-R3: roof-clutter cell LOD rebuilds are skipped on non-cadence opening motion frames.\n\tconst __roofMotionState = runtimeState || null;\n\tconst __roofHoldState = __roofMotionState && __roofMotionState.openingHold;\n\tif (__roofHoldState && __roofHoldState.active && (__roofHoldState.motion || __roofHoldState.quiescing)) { if (__roofMotionState.openingSlowFrame || (((__roofMotionState.openingMotionFrameIndex | 0) + 1) & 31) !== 19) { state.stats.motionSkips = (state.stats.motionSkips || 0) + 1; return; } }\n\tstate.cam = cam;\n\t// ATLAS-PERF-R3: static roof clutter re-scans only on camera/sector change, bounded cadence.\n\tconst __perfNow = (typeof performance !== \"undefined\" && performance.now) ? performance.now() : Date.now();\n\tconst __perfSig = (pos ? pos.x.toFixed(1) + \",\" + pos.y.toFixed(1) + \",\" + pos.z.toFixed(1) : \"0\") + \"|\" + (me ? me[8].toFixed(2) + \",\" + me[9].toFixed(2) + \",\" + me[10].toFixed(2) : \"\") + \"|\" + state.sectors.size;\n\tif (state.__roofPerfSig !== __perfSig && (!state.__roofPerfAt || __perfNow - state.__roofPerfAt >= 45)) {\n\t\tstate.__roofPerfSig = __perfSig; state.__roofPerfAt = __perfNow;\n\t\tsyncSectors(cam);\n\t}",
		"perf-r3 roofs update cache",
	);
	out = replaceOnce(
		out,
		"\t\t\t\tif (state.cam) syncSectors(state.cam);",
		"\t\t\t\tif (state.cam && !(__roofMotionState && __roofMotionState.openingHold && __roofMotionState.openingHold.motion && __roofMotionState.openingCtl && __roofMotionState.openingCtl.isActive())) syncSectors(state.cam);",
		"perf-r3 roofs far timer motion guard",
	);
	out = replaceOnce(
		out,
		"function applyKitOps(rec, ctx) {\n\tconst batch = ctx && ctx.header && ctx.header.roofBatch;",
		"function applyKitOps(rec, ctx) {\n\t// ATLAS-PERF-R3: roof-kit swaps build merged geometry; defer them while the opening camera moves.\n\tconst __stKit = ctx && ctx.state;\n\tif (__stKit && __stKit.openingHold && __stKit.openingHold.motion && __stKit.openingCtl && __stKit.openingCtl.isActive()) {\n\t\tif (!rec.__openingKitRetry) {\n\t\t\trec.__openingKitRetry = setTimeout(function () {\n\t\t\t\trec.__openingKitRetry = 0;\n\t\t\t\tconst oh = __stKit.openingHold;\n\t\t\t\tif (oh && oh.motion && __stKit.openingCtl && __stKit.openingCtl.isActive()) { try { applyKitOps(rec, ctx); } catch (_) {} return; }\n\t\t\t\ttry { applyKitOps(rec, ctx); } catch (_) {}\n\t\t\t}, 400);\n\t\t}\n\t\treturn;\n\t}\n\tconst batch = ctx && ctx.header && ctx.header.roofBatch;",
		"perf-r3 roofs kit ops motion deferral",
	);
	out = replaceOnce(
		out,
		"\t\tconst cam = state.cam || (ctx.state && ctx.state.view && ctx.state.view.camera) || null;\n\t\tif (cam) syncSectors(cam);",
		"\t\tconst __stAttach = ctx && ctx.state;\n\t\tconst cam = state.cam || (__stAttach && __stAttach.view && __stAttach.view.camera) || null;\n\t\tconst __attachMotion = !!(__stAttach && __stAttach.openingHold && __stAttach.openingHold.motion && __stAttach.openingCtl && __stAttach.openingCtl.isActive());\n\t\tif (cam && !__attachMotion) syncSectors(cam);\n\t\telse if (cam && __stAttach && !__stAttach.__roofDeferredSync) {\n\t\t\tconst __runRoofDeferredSync = function () {\n\t\t\t\t__stAttach.__roofDeferredSync = 0;\n\t\t\t\tconst oh = __stAttach.openingHold;\n\t\t\t\tif (oh && oh.motion && __stAttach.openingCtl && __stAttach.openingCtl.isActive()) { __stAttach.__roofDeferredSync = setTimeout(__runRoofDeferredSync, 300); return; }\n\t\t\t\tif (state.cam) { try { syncSectors(state.cam); } catch (_) {} }\n\t\t\t};\n\t\t\t__stAttach.__roofDeferredSync = setTimeout(__runRoofDeferredSync, 300);\n\t\t}",
		"perf-r3 roofs attach sync motion deferral",
	);
	return out;
}

function transformCoastAsset(src) {
	let out = src;
	out = replaceOnce(
		out,
		"\t\t\tif (!S.THREE || !S.material || !S.protos) return;\n\t\t\tsyncAll(S.camera, S.fx, S.hour);\n\t\t},",
		"\t\t\tif (!S.THREE || !S.material || !S.protos) return;\n\t\t\t// ATLAS-PERF-R3: opening motion updates beach cells every 8th frame (uniforms keep animating).\n\t\t\tif (a.openingMotion) { if (a.openingSlow || a.openingFrame == null || (((a.openingFrame | 0) + 1) & 31) !== 21) { S.stats.motionSkips = (S.stats.motionSkips || 0) + 1; return; } }\n\t\t\tconst __cam = S.camera;\n\t\t\tconst __me = __cam.matrixWorld && __cam.matrixWorld.elements ? __cam.matrixWorld.elements : null;\n\t\t\tconst __pe = __cam.projectionMatrix && __cam.projectionMatrix.elements ? __cam.projectionMatrix.elements : null;\n\t\t\tconst __sig = (__me ? __me[12].toFixed(1) + \",\" + __me[13].toFixed(1) + \",\" + __me[14].toFixed(1) + \",\" + __me[0].toFixed(3) + \",\" + __me[2].toFixed(3) + \",\" + __me[8].toFixed(3) + \",\" + __me[10].toFixed(3) : \"0\") + \"|\" + (__pe ? __pe[0].toFixed(3) + \",\" + __pe[5].toFixed(3) : \"0\") + \"|\" + (S.fx.boats ? 1 : 0) + \",\" + (S.fx.people ? 1 : 0) + \"|\" + Math.round(S.hour * 1000) + \"|\" + S.sectors.size;\n\t\t\tconst __nowPerf = (typeof performance !== \"undefined\" && performance.now) ? performance.now() : Date.now();\n\t\t\tif (S.__syncSig === __sig) { S.stats.cachedSkips = (S.stats.cachedSkips || 0) + 1; return; }\n\t\t\tif (S.__syncSig && S.__syncAt && __nowPerf - S.__syncAt < 45) { S.stats.throttleSkips = (S.stats.throttleSkips || 0) + 1; return; }\n\t\t\tS.__syncSig = __sig; S.__syncAt = __nowPerf;\n\t\t\tS.stats.syncRuns = (S.stats.syncRuns || 0) + 1;\n\t\t\tsyncAll(S.camera, S.fx, S.hour);\n\t\t},",
		"perf-r3 coast update cache",
	);
	return out;
}

function transformCanopyAsset(src) {
	let out = src;
	out = replaceOnce(
		out,
		"\t\tupdate: function (camera, pose) {\n\t\t\tif (disposed || !camera || !camera.position) return;\n\t\t\tlastCameraSeen = camera;\n\t\t\tif (!loaded) return;\n\t\t\tconst changed = cameraChanged(camera, dirty);",
		"\t\tupdate: function (camera, pose) {\n\t\t\tif (disposed || !camera || !camera.position) return;\n\t\t\tlastCameraSeen = camera;\n\t\t\tif (!loaded) return;\n\t\t\t// ATLAS-PERF-R3: canopy cell LOD/instance rebuilds are skipped on non-cadence opening\n\t\t\t// motion frames (camera moves every frame) so a full spatial re-scan never lands there;\n\t\t\t// holds, dirty attaches and rest keep the full cadence.\n\t\t\tconst __h = stateRef && stateRef.openingHold;\n\t\t\tif (__h && __h.active && (__h.motion || __h.quiescing)) {\n\t\t\t\tif (stateRef.openingSlowFrame || (((stateRef.openingMotionFrameIndex | 0) + 1) & 31) !== 20) return;\n\t\t\t}\n\t\t\tconst changed = cameraChanged(camera, dirty);",
		"perf-r3 canopy update cadence",
	);
	return out;
}

function transformCenotesAsset(src) {
	let out = src;
	out = replaceOnce(
		out,
		"\tconst w = cvs.clientWidth || 1280, h = cvs.clientHeight || 800;\n\tconst cam = st.view.camera;\n\tconst api = state.getApi ? state.getApi() : null;\n\tconst selApi = api && typeof api.nativeSelection === \"function\" ? (() => { try { return api.nativeSelection(); } catch (_) { return null; } })() : null;\n\tlet selDom = false;\n\ttry {\n\t\tconst root = state.labelHost && state.labelHost.parentElement;\n\t\tif (root && root.querySelector) selDom = !!root.querySelector(\".aw4-pin.is-selected, .aw4-pin.is-selection\");\n\t} catch (_) {}\n\tconst selected = !!(selApi && (selApi.slug || selApi.name || selApi.anchor)) || selDom;\n\tif (selected) {\n\t\thideAllLabels(); setLayerVisibleStats(lb, \"hidden-selected\"); lb.hiddenSelected = 1; lb.pins = 0; state.labelLastKey = \"\";\n\t\treturn scheduleLabelTick();\n\t}\n\tlb.hiddenSelected = 0;\n\tconst activeView = st.activeView || null;\n\tconst alt = cam.position && Number.isFinite(cam.position.y) ? cam.position.y : (st.pose ? st.pose.y : 0);\n\tconst zoomOK = (activeView === \"neighbourhood\" || activeView === \"listing\") || (activeView == null && alt <= LABEL_ALT_MAX_M && (st.restView === \"neighbourhood\" || st.restView === \"listing\" || (st.level || 1) <= 3));\n\tif (!zoomOK || (activeView === \"city\")) {\n\t\thideAllLabels(); setLayerVisibleStats(lb, \"hidden-zoom\"); lb.hiddenZoom = 1; state.labelLastKey = \"\";\n\t\treturn scheduleLabelTick();\n\t}\n\tlb.hiddenZoom = 0;",
		"\tconst w = cvs.clientWidth || 1280, h = cvs.clientHeight || 800;\n\tconst cam = st.view.camera;\n\t// ATLAS-PERF-R3: at settled city view the cenote labels are already hidden; skip the\n\t// per-frame label scan and selection DOM query until the view/sector set changes.\n\tconst activeView = st.activeView || null;\n\tconst alt = cam.position && Number.isFinite(cam.position.y) ? cam.position.y : (st.pose ? st.pose.y : 0);\n\tconst zoomOK = (activeView === \"neighbourhood\" || activeView === \"listing\") || (activeView == null && alt <= LABEL_ALT_MAX_M && (st.restView === \"neighbourhood\" || st.restView === \"listing\" || (st.level || 1) <= 3));\n\tif (!zoomOK || (activeView === \"city\")) {\n\t\tconst __hideKey = (activeView || \"\") + \"|\" + (st.language || \"en\") + \"|\" + state.sectors.size;\n\t\tif (state.__labelHiddenKey !== __hideKey || lb.hiddenZoom !== 1) {\n\t\t\thideAllLabels(); setLayerVisibleStats(lb, \"hidden-zoom\"); lb.hiddenZoom = 1; lb.hiddenSelected = 0; lb.pins = 0; state.__labelHiddenKey = __hideKey; state.labelLastKey = \"\";\n\t\t}\n\t\treturn scheduleLabelTick();\n\t}\n\tstate.__labelHiddenKey = \"\";\n\tconst api = state.getApi ? state.getApi() : null;\n\tconst selApi = api && typeof api.nativeSelection === \"function\" ? (() => { try { return api.nativeSelection(); } catch (_) { return null; } })() : null;\n\tlet selDom = false;\n\ttry {\n\t\tconst root = state.labelHost && state.labelHost.parentElement;\n\t\tif (root && root.querySelector) selDom = !!root.querySelector(\".aw4-pin.is-selected, .aw4-pin.is-selection\");\n\t} catch (_) {}\n\tconst selected = !!(selApi && (selApi.slug || selApi.name || selApi.anchor)) || selDom;\n\tif (selected) {\n\t\thideAllLabels(); setLayerVisibleStats(lb, \"hidden-selected\"); lb.hiddenSelected = 1; lb.pins = 0; state.labelLastKey = \"\";\n\t\treturn scheduleLabelTick();\n\t}\n\tlb.hiddenSelected = 0;\n\tlb.hiddenZoom = 0;",
		"perf-r3 cenotes hidden label cache",
	);
	return out;
}

function transformYardsAsset(src) {
	let out = src;
	out = replaceOnce(
		out,
		"  w.onmessage = (ev) => {\n    const m = ev.data || {};\n    const p = decodePending.get(m.id);",
		"  w.onmessage = (ev) => {\n    const m = ev.data || {};\n    if (m && m.type === \"__atlasFetch\") { try { if (typeof globalThis !== \"undefined\" && typeof globalThis.__atlasOpeningNoteFetch === \"function\") globalThis.__atlasOpeningNoteFetch(m.url, m.ms, m.bytes, false, m.startEpoch, m.endEpoch); } catch (_) {} return; }\n    const p = decodePending.get(m.id);",
		"perf-r3 yards worker fetch note",
	);
	return out;
}

function transformYardsWorker(src) {
	let out = src;
	out = replaceOnce(
		out,
		"async function decodeGray(url, signal) {\n  check(signal);\n  const res = await fetch(url, { cache: \"default\", signal: signal || undefined });\n  check(signal);\n  if (!res.ok) throw new Error(\"HTTP \" + res.status);\n  const blob = await res.blob();\n  check(signal);",
		"async function decodeGray(url, signal) {\n  check(signal);\n  const __wall0 = Date.now();\n  const __t0 = (typeof performance !== \"undefined\" && performance.now) ? performance.now() : __wall0;\n  const res = await fetch(url, { cache: \"default\", signal: signal || undefined });\n  check(signal);\n  if (!res.ok) throw new Error(\"HTTP \" + res.status);\n  const blob = await res.blob();\n  try { const __t1 = (typeof performance !== \"undefined\" && performance.now) ? performance.now() : Date.now(); let __startEpoch = __wall0, __endEpoch = Date.now(), __netMs = Math.max(0, __t1 - __t0), __bytes = blob && blob.size || 0; try { const __rl = (typeof performance !== \"undefined\" && performance.getEntriesByName) ? performance.getEntriesByName(url) : []; const __re = __rl && __rl.length ? __rl[__rl.length - 1] : null; if (__re && __re.responseEnd > 0) { const __orig = performance.timeOrigin || 0; if (__orig) { __startEpoch = __orig + __re.startTime; __endEpoch = __orig + __re.responseEnd; } __netMs = Math.max(0, __re.responseEnd - __re.startTime); __bytes = Number(__re.transferSize) || Number(__re.encodedBodySize) || __bytes; } } catch (_) {} self.postMessage({ type: \"__atlasFetch\", url: url, ms: __netMs, bytes: __bytes, startEpoch: __startEpoch, endEpoch: __endEpoch }); } catch (_) {}\n  check(signal);",
		"perf-r3 yards worker fetch timing",
	);
	return out;
}

function transformPerfR3(src) {
	let out = src;
	out = replaceOnce(
		out,
		"\tconst h = state.pose.headingDeg;\n\tconst deg = ((Math.round(h) % 360) + 360) % 360;\n\tconst rose = $(\"#compassRose\");\n\tif (rose) rose.setAttribute(\"transform\", `rotate(${(-h).toFixed(2)} 24 24)`);",
		"\tconst h = state.pose.headingDeg;\n\tconst deg = ((Math.round(h) % 360) + 360) % 360;\n\t// ATLAS-PERF-R3: DOM projection writes only on change.\n\tconst rose = state.__compassRose || (state.__compassRose = $(\"#compassRose\"));\n\tconst __rot = `rotate(${(-h).toFixed(2)} 24 24)`;\n\tif (rose && state.__compassRot !== __rot) { state.__compassRot = __rot; rose.setAttribute(\"transform\", __rot); }",
		"perf-r3 compass DOM cache",
	);
	out = replaceOnce(
		out,
		"\tconst moveThr = moving ? Math.max(2.5, p.y * 0.006) : Math.max(6, p.y * 0.018);",
		"\tconst moveThr = moving ? Math.max(2.5, p.y * 0.006) : Math.max(6, p.y * 0.018);\n\t// ATLAS-PERF-R3: dense-tree near detail is throttled while the opening camera is in motion;\n\t// distance/altitude culling above still applies and holds/rest update at full cadence.\n\tif (!force && state.openingHold && state.openingHold.active && (state.openingHold.motion || state.openingHold.quiescing)) {\n\t\tif (state.openingSlowFrame || ((((state.openingMotionFrameIndex | 0) + 1) & 15) !== 11)) return;\n\t}",
		"perf-r3 near detail opening motion cadence",
	);
	out = replaceOnce(
		out,
		"\tconst thr = Math.max(FOREST_LOD.MIN_M, Math.min(FOREST_LOD.MAX_M, p.y * FOREST_LOD.ALT_K));\n\tconst lo = thr * (1 - FOREST_LOD.HYST), hi = thr * (1 + FOREST_LOD.HYST);",
		"\t// ATLAS-PERF-R3: forest LOD swaps are throttled during opening motion.\n\tif (state.openingHold && state.openingHold.active && (state.openingHold.motion || state.openingHold.quiescing)) { if (state.openingSlowFrame || ((((state.openingMotionFrameIndex | 0) + 1) & 15) !== 13)) return; }\n\tconst thr = Math.max(FOREST_LOD.MIN_M, Math.min(FOREST_LOD.MAX_M, p.y * FOREST_LOD.ALT_K));\n\tconst lo = thr * (1 - FOREST_LOD.HYST), hi = thr * (1 + FOREST_LOD.HYST);",
		"perf-r3 forest LOD cadence",
	);
	return out;
}

/* ------------------------------------------------------------------ smooth-load transforms */
// ATLAS-SMOOTH-LOAD: own transforms for base-sector loading/reveal on top of the built runtime
// and worker. Every anchor is exact and unique; build.mjs fails loudly if the base source changes.
const SMOOTH_LOAD_NATIVE = String.raw`
// ATLAS-SMOOTH-LOAD: base-sector loading/reveal helpers.
// Slow links get separate first-byte and inter-chunk idle timeouts; sector artifact builds,
// boot/view construction and base shader program warm-up are sliced into an adaptive per-turn
// budget (shrinks on slow frames to one unit per frame, grows under headroom; never batches);
// reveal is paced outward from the camera one tile per frame and coordinated with sector layer
// roots; any input or reduced-motion/low-power/save-data snaps everything pending into place;
// progress is exposed as event + getter.
const BASE_LAYER_SYNC_HOLD_MS = 150;
const WARM_COMPILE_MAX_MS = 3000;
const warmDoneByRenderer = new WeakMap();
const warmPendingByRenderer = new WeakMap();
const parallelCompileByRenderer = new WeakMap();

// Query flag: ?baseload=budget opts into the base-sector frame-budget build queue and
// base-sector reveal pacing (default off: pinned base-sector build/scheduling behavior).
function baseLoadBudgetEnabled() {
	try { return new URLSearchParams(location.search).get("baseload") === "budget"; } catch (_) { return false; }
}
function smoothBootYield(label) {
	if (!baseLoadBudgetEnabled()) return Promise.resolve();
	return new Promise(function (resolve) { setTimeout(resolve, 0); });
}
function retryBackoffMs(attempt) {
	const i = Math.max(0, Math.min((attempt || 1) - 1, RETRY_BACKOFF_MS.length - 1));
	return RETRY_BACKOFF_MS[i];
}
function loadWorkPending() {
	if (!state.sectionStates) return true;
	if (state.loadedSectors < state.sectionStates.size) return true;
	if (state.buildQueue && state.buildQueue.length) return true;
	if (state.warmQueue && state.warmQueue.length) return true;
	if (state.inflightCount > 0) return true;
	for (const sec of state.sectionStates.values()) {
		if (!sec) continue;
		if (sec.status === "building" || sec.status === "warming" || sec.status === "waiting" || sec.status === "settling" || sec.status === "loading" || sec.status === "retry-wait") return true;
	}
	return false;
}
function ensureFrameProbe() {
	if (state.probeRaf || typeof requestAnimationFrame !== "function") return;
	const step = function (ts) {
		state.probeRaf = 0;
		if (destroyed || state.hidden || (typeof document !== "undefined" && document.hidden)) { state.probeLastAt = 0; return; }
		const t = typeof ts === "number" ? ts : now();
		const last = state.probeLastAt;
		state.probeLastAt = t;
		if (last) {
			state.loadFrameGapMs = Math.max(0, t - last);
			state.loadFrameSeq = (state.loadFrameSeq || 0) + 1;
		}
		if (loadWorkPending()) {
			try { state.probeRaf = requestAnimationFrame(step); } catch (_) { state.probeRaf = 0; }
		}
	};
	try { state.probeRaf = requestAnimationFrame(step); } catch (_) { state.probeRaf = 0; }
}
function frameAwareBudgetMs() {
	// Frame cost: the runtime render call time plus display frame cadence. A display gap of
	// hundreds of ms is an unrelated blocking task (shader compile, host stall) and is not a
	// load-budget frame; any slow frame, including a slow render call, shrinks the JS slice
	// toward the floor. Healthy frames double it back up to the cap.
	const m = state.metrics || {};
	const rt = m.renderTimesMs;
	const renderLast = rt && rt.length ? rt[rt.length - 1] : 16.7;
	const gap = state.loadFrameGapMs;
	const last = Math.max(16.7, renderLast || 0, (gap != null && gap < 200) ? gap : 0);
	const frameMark = state.loadFrameSeq || 0;
	if (state.loadBudgetFrame === frameMark && state.loadBudgetMs != null) return state.loadBudgetMs;
	state.loadBudgetFrame = frameMark;
	let b = state.loadBudgetMs != null ? state.loadBudgetMs : BUILD_BUDGET_MS;
	// Adaptive frame budget: shrink while frames run long, grow back under headroom.
	// Slow frames keep the minimum slice/one unit per frame; never batch to catch up.
	if (last > 40) b = Math.max(LOAD_BUDGET_MIN_MS, b * 0.5);
	else if (last > 24) b = Math.max(LOAD_BUDGET_MIN_MS, b - 1);
	else if (last < 21) b = Math.min(BUILD_BUDGET_MS, b * 2);
	state.loadBudgetMs = Math.round(b * 100) / 100;
	if (typeof openingMotionActive === "function" && openingMotionActive()) return Math.min(state.loadBudgetMs, 4);
	return state.loadBudgetMs;
}
function supportsParallelCompile(renderer) {
	// Splitting shader compilation into separate warm jobs only pays off when the driver can
	// compile in parallel (KHR_parallel_shader_compile); without it compileAsync still links
	// synchronously, so warming each material as its own task just multiplies long stalls.
	// Unknown renderers (tests) keep the warm gate.
	if (!renderer) return false;
	const cached = parallelCompileByRenderer.get(renderer);
	if (cached != null) return cached;
	let ok = true;
	try {
		const gl = typeof renderer.getContext === "function" ? renderer.getContext() : null;
		if (!gl || typeof gl.getExtension !== "function") ok = true;
		else ok = !!gl.getExtension("KHR_parallel_shader_compile");
	} catch (_) { ok = true; }
	parallelCompileByRenderer.set(renderer, ok);
	return ok;
}
function nextLoadTurn() {
	return new Promise(function (resolve) {
		let fired = false;
		let fallback = 0;
		const go = function () { if (fired) return; fired = true; if (fallback) { try { clearTimeout(fallback); } catch (_) {} } resolve(); };
		// ATLAS-OPENING-R3: on a very slow display cadence (software rasterizer, multi-second frames)
		// one build unit per animation frame would stretch the held opening to minutes; before the
		// descent/motion queue drains turn-by-turn via timers instead. Real 60 fps keeps one unit per frame.
		const __slowLoadTurn = !!(state.openingSlowFrame && typeof openingMotionActive === "function" && !openingMotionActive());
		if (!__slowLoadTurn && typeof requestAnimationFrame === "function" && !(typeof document !== "undefined" && document.hidden)) {
			// Resume on the next frame: one budgeted unit per frame, never a burst.
			try {
				requestAnimationFrame(function () { setTimeout(go, 0); });
				// Liveness: if other main-thread work (shader compile, layer attach) starves rAF,
				// still resume one unit after this fallback instead of waiting whole seconds.
				fallback = setTimeout(go, 150);
				return;
			} catch (_) {}
		}
		setTimeout(go, __slowLoadTurn ? 0 : 16);
	});
}
function scheduleLoadTurn(fn) {
	ensureFrameProbe();
	nextLoadTurn().then(fn);
}
function schedulePumpBuild() {
	if (!state.buildQueue.length) return;
	// Always one scheduler turn per pump; no microtask/burst draining of the queue.
	scheduleLoadTurn(pumpBuildQueue);
}
function scheduleWarmTurn(unitMs) {
	ensureFrameProbe();
	if ((unitMs || 0) > 12 || frameAwareBudgetMs() <= 2) {
		let fired = false;
		const run = function () { if (fired) return; fired = true; setTimeout(pumpWarmQueue, 0); };
		if (typeof requestAnimationFrame === "function") {
			try { requestAnimationFrame(run); return; } catch (_) {}
		}
	}
	setTimeout(pumpWarmQueue, 0);
}
async function buildYield(slice, phase, sec) {
	if (!slice) return;
	ensureFrameProbe();
	if (slice.gen != null && (state.revision || 0) !== slice.gen) throw new Error("sector build cancelled"); /* context restore */
	const frame = (state.metrics && state.metrics.frames) || 0;
	if (slice.frame !== frame) { slice.frame = frame; slice.startMs = now(); }
	const t = now();
	if (t - slice.startMs < frameAwareBudgetMs()) return;
	slice.startMs = t;
	state.metrics.buildSlices = (state.metrics.buildSlices || 0) + 1;
	if (sec) sec.buildSlices = (sec.buildSlices || 0) + 1;
	await nextLoadTurn();
	slice.frame = (state.metrics && state.metrics.frames) || 0;
	slice.startMs = now();
}
function revealAnimationAllowed() {
	return !!(state.assembly && state.assembly.enabled && !state.assembly.suppressed && !REDUCED_MOTION && !(state.power && (state.power.lowPower || state.power.saveData)));
}
function syncSectorLayerRevealPolicy(reason) {
	const allowed = revealAnimationAllowed();
	try { if (typeof _atlasSetSectorLayerRevealAnimation === "function") _atlasSetSectorLayerRevealAnimation(allowed); } catch (_) {}
	if (!allowed) { try { if (typeof _atlasFinishSectorLayerReveals === "function") _atlasFinishSectorLayerReveals(reason || "static"); } catch (_) {} }
	return allowed;
}
function computeRevealProgress() {
	const all = state.sectionStates ? [...state.sectionStates.values()] : [];
	const total = all.length;
	let revealed = 0, settled = 0, sectorsPending = 0, waiting = 0, settling = 0, building = 0, loading = 0, warming = 0, failed = 0;
	for (const s of all) {
		if (!s) continue;
		if (s.status === "failed") failed++;
		else if (s.status === "building") building++;
		else if (s.status === "warming") warming++;
		else if (s.status === "loading" || s.status === "retry-wait" || s.status === "idle") loading++;
		if (s.status === "waiting") waiting++;
		if (s.status === "settling") settling++;
		const vis = !!(s.group && s.group.visible && s.status !== "failed");
		if (vis) revealed++;
		if (s.status === "active") settled++;
		if (!vis && s.status !== "failed") sectorsPending++;
	}
	let layerState = null;
	try { if (typeof _atlasSectorLayerState === "function") layerState = _atlasSectorLayerState(); } catch (_) {}
	const layersPending = layerState ? ((layerState.revealHidden || 0) + (layerState.revealQueued || 0) + (layerState.attaching ? layerState.attaching.length : 0)) : 0;
	const fraction = total ? Math.round((revealed / total) * 10000) / 10000 : 0;
	const settledFraction = total ? Math.round((settled / total) * 10000) / 10000 : 0;
	return {
		fraction: fraction, settledFraction: settledFraction, revealed: revealed, settled: settled, total: total,
		sectorsPending: sectorsPending, pending: sectorsPending, waiting: waiting, settling: settling,
		building: building, warming: warming, loading: loading, failed: failed,
		layersPending: layersPending, layersRevealing: layerState ? (layerState.revealing || 0) : 0,
		layersHidden: layerState ? (layerState.revealHidden || 0) : 0,
		animation: !!(state.assembly && state.assembly.active),
		suppressed: !!(state.assembly && state.assembly.suppressed),
		complete: total > 0 && settled >= total && layersPending === 0,
		startedAt: state.assembly && state.assembly.startAt ? Math.round(state.assembly.startAt) : null,
	};
}
function emitRevealProgress(reason, force) {
	const p = computeRevealProgress();
	const prev = state.revealProgress;
	if (!force && prev && prev.fraction === p.fraction && prev.revealed === p.revealed && prev.settled === p.settled && prev.total === p.total && prev.sectorsPending === p.sectorsPending && prev.layersPending === p.layersPending && prev.waiting === p.waiting && prev.settling === p.settling && prev.warming === p.warming && prev.building === p.building && prev.animation === p.animation && prev.suppressed === p.suppressed && prev.complete === p.complete) return p;
	state.revealProgress = p;
	state.metrics.revealProgressEvents = (state.metrics.revealProgressEvents || 0) + 1;
	ev("reveal-progress", Object.assign({ reason: reason || null }, p));
	return p;
}
function getRevealProgress() {
	return computeRevealProgress();
}
function finishRevealNow(reason) {
	suppressAssembly(reason || "input");
	state.shadowDirty = true;
	if (state.view && !state.hidden && !state.contextLost) requestRender();
	emitRevealProgress(reason || "input", true);
}
function bindRevealInputGuards() {
	const onRevealInput = (e) => {
		const kind = e && e.type ? String(e.type) : "input";
		finishRevealNow("input-" + kind);
	};
	const targets = [
		[window, "pointerdown", { capture: true, passive: true }],
		[window, "pointercancel", { capture: true, passive: true }],
		[window, "touchstart", { capture: true, passive: true }],
		[window, "wheel", { capture: true, passive: true }],
		[window, "keydown", true],
	];
	for (const entry of targets) {
		try {
			entry[0].addEventListener(entry[1], onRevealInput, entry[2]);
			nativeCleanups.push(function () { try { entry[0].removeEventListener(entry[1], onRevealInput, entry[2]); } catch (_) {} });
		} catch (_) {}
	}
}
function warmStateFor(renderer) {
	let done = warmDoneByRenderer.get(renderer);
	if (!done) { done = new Set(); warmDoneByRenderer.set(renderer, done); }
	let pending = warmPendingByRenderer.get(renderer);
	if (!pending) { pending = new Map(); warmPendingByRenderer.set(renderer, pending); }
	return { done: done, pending: pending };
}
function warmSignatureFor(mat, obj) {
	if (!mat) return "";
	let key = "";
	try { key = typeof mat.customProgramCacheKey === "function" ? mat.customProgramCacheKey() : ""; } catch (_) {}
	const tex = (t) => t ? (t.isTexture ? "t" + String(t.colorSpace == null ? "" : t.colorSpace) : "o") : "-";
	return [
		mat.type || "?", mat.isMeshStandardMaterial ? "std" : (mat.isMeshLambertMaterial ? "lam" : "other"),
		key, mat.side || 0, mat.vertexColors ? 1 : 0, mat.transparent ? 1 : 0,
		tex(mat.map), tex(mat.alphaMap), mat.alphaTest || 0, mat.alphaToCoverage ? 1 : 0,
		obj && obj.isInstancedMesh ? 1 : 0,
	].join("|");
}
function collectMaterialWarmJobs(roots, renderer, outJobs, visibleOnly) {
	if (!renderer) return;
	const ws = warmStateFor(renderer);
	const bySig = new Map();
	const waitSeen = new Set();
	const shown = (o, root) => {
		let p = o;
		while (p && p !== root) {
			if (p.visible === false) return false;
			p = p.parent;
		}
		return true;
	};
	for (let ri = 0; ri < roots.length; ri++) {
		const root = roots[ri];
		if (!root || typeof root.traverse !== "function") continue;
		root.traverse(function (o) {
			if (!o || !(o.isMesh || o.isPoints || o.isLine || o.isSprite)) return;
			if (visibleOnly && !shown(o, root)) return;
			const mats = Array.isArray(o.material) ? o.material : [o.material];
			for (let mi = 0; mi < mats.length; mi++) {
				const mat = mats[mi];
				if (!mat) continue;
				const sig = warmSignatureFor(mat, o);
				if (ws.done.has(sig)) continue;
				if (ws.pending.has(sig)) {
					if (!waitSeen.has(sig)) {
						waitSeen.add(sig);
						outJobs.push({ signature: sig, objects: [], renderer: renderer, wait: ws.pending.get(sig) });
					}
					continue;
				}
				const bucket = bySig.get(sig);
				if (bucket) { if (bucket.objects.length < 3) bucket.objects.push(o); }
				else bySig.set(sig, { signature: sig, objects: [o], renderer: renderer });
			}
		});
	}
	for (const bucket of bySig.values()) {
		if (ws.done.has(bucket.signature) || ws.pending.has(bucket.signature)) continue;
		let resolveFn = null;
		const p = new Promise(function (resolve) { resolveFn = resolve; });
		ws.pending.set(bucket.signature, p);
		bucket.resolve = resolveFn;
		outJobs.push(bucket);
	}
}
function pumpWarmQueue() {
	if (state.warmBusy || !state.warmQueue.length || !state.view) return;
	const job = state.warmQueue.shift();
	if (!job) return;
	const v = state.view;
	if (!job.renderer || job.renderer !== v.renderer) {
		if (job.resolve) { try { job.resolve(); } catch (_) {} }
		scheduleWarmTurn(0);
		return;
	}
	if (!supportsParallelCompile(job.renderer)) {
		// Driver links synchronously; let the render compile it instead of one warm task per material.
		try { const ws = warmStateFor(job.renderer); ws.done.add(job.signature); ws.pending.delete(job.signature); } catch (_) {}
		if (job.resolve) { try { job.resolve(); } catch (_) {} }
		state.metrics.warmJobs = (state.metrics.warmJobs || 0) + 1;
		if (job.onDone) { try { job.onDone(); } catch (_) {} }
		scheduleWarmTurn(0);
		return;
	}
	state.warmBusy = true;
	const t0 = now();
	let syncMs = 0;
	let finished = false;
	const done = function () {
		if (finished) return;
		finished = true;
		if (job.timer) { clearTimeout(job.timer); job.timer = 0; }
		if (job.resolve) {
			try {
				const wsDone = warmStateFor(job.renderer);
				wsDone.done.add(job.signature);
				wsDone.pending.delete(job.signature);
			} catch (_) {}
			try { job.resolve(); } catch (_) {}
		}
		state.warmBusy = false;
		state.metrics.warmJobs = (state.metrics.warmJobs || 0) + 1;
		const dur = Math.max(0, now() - t0);
		state.metrics.warmMs = (state.metrics.warmMs || 0) + dur;
		if (job.onDone) { try { job.onDone(); } catch (_) {} }
		// One warm compile per turn; a heavy compile defers the next one to the next frame.
		scheduleWarmTurn(Math.max(syncMs, dur));
	};
	if (job.wait && typeof job.wait.then === "function") {
		job.wait.then(done, done);
		return;
	}
	let p = null;
	try {
		const view = {
			traverse: function (cb) { for (let i = 0; i < job.objects.length; i++) cb(job.objects[i]); },
			traverseVisible: function () {},
		};
		const cf0 = now();
		if (typeof job.renderer.compileAsync === "function") p = job.renderer.compileAsync(view, v.camera, v.scene);
		else if (typeof job.renderer.compile === "function") job.renderer.compile(view, v.camera, v.scene);
		syncMs = now() - cf0;
	} catch (_) { p = null; }
	// Promise polling for async programs is Three's own compileAsync timer; the next warm job is scheduled when it settles.
	if (p && typeof p.then === "function") {
		p.then(done, done);
		job.timer = setTimeout(done, WARM_COMPILE_MAX_MS);
	} else done();
}
function queueWarmJobs(jobs, onAllDone) {
	if (!jobs.length) { if (onAllDone) { try { onAllDone(); } catch (_) {} } return; }
	let left = jobs.length;
	for (let i = 0; i < jobs.length; i++) {
		const job = jobs[i];
		let counted = false;
		job.onDone = function () { if (counted) return; counted = true; left--; if (left === 0 && onAllDone) { try { onAllDone(); } catch (_) {} } };
		state.warmQueue.push(job);
	}
	scheduleWarmTurn(0);
}
async function warmSceneBeforeFirstFrame() {
	if (!baseLoadBudgetEnabled()) return;
	const v = state.view;
	if (!v || !v.renderer || !v.scene) return;
	if (!supportsParallelCompile(v.renderer)) return;
	const roots = [];
	for (const child of v.scene.children) {
		if (!child || child === v.sectorRoot || child === v.fallbackRoot) continue;
		if (child.visible === false) continue;
		roots.push(child);
	}
	const jobs = [];
	collectMaterialWarmJobs(roots, v.renderer, jobs, true);
	if (!jobs.length) return;
	await new Promise(function (resolve) { queueWarmJobs(jobs, resolve); });
}
function enqueueSectorWarm(sec) {
	if (!sec || !sec.group || !state.view || !state.view.renderer) { finishSectorWarm(sec); return; }
	if (!supportsParallelCompile(state.view.renderer)) { finishSectorWarm(sec); return; }
	const jobs = [];
	collectMaterialWarmJobs([sec.group], state.view.renderer, jobs, false);
	sec.warmJobs = jobs.length;
	if (!jobs.length) { finishSectorWarm(sec); return; }
	queueWarmJobs(jobs, function () { finishSectorWarm(sec); });
}
function finishSectorWarm(sec) {
	if (!sec || sec.status !== "warming") return;
	if (destroyed || !state.view || !state.sectionStates || state.sectionStates.get(sec.key) !== sec) return;
	scheduleReveal(sec, now());
	if (state.ready) requestRenderCoalesced(state.slowFrameDetected ? 1200 : 160);
	else requestRender();
}
function enqueueSectorBuild(sec, msg, t0, t1) {
	sec.status = "building";
	sec.buildQueuedAt = now();
	state.buildQueue.push({ sec: sec, msg: msg, t0: t0, t1: t1 });
	pumpBuildQueue();
}
function pumpBuildQueue() {
	if (state.buildBusy || !state.buildQueue.length || !state.view || state.viewBuilding) return;
	const job = state.buildQueue.shift();
	const sec = job && job.sec;
	if (!sec || sec.status !== "building" || !state.sectionStates || state.sectionStates.get(sec.key) !== sec) { schedulePumpBuild(); return; }
	state.buildBusy = true;
	const gen = state.revision || 0;
	const buildStart = now();
	const slice = { startMs: buildStart, gen: gen };
	(async function () {
		let art = null;
		try {
			art = await buildSectorArtifact(sec, job.msg, slice);
		} catch (err) {
			state.buildBusy = false;
			if (destroyed || (state.revision || 0) !== gen) return;
			failSectorBuild(sec, err);
			schedulePumpBuild();
			pumpLoad();
			return;
		}
		state.buildBusy = false;
		if (destroyed || (state.revision || 0) !== gen || !state.sectionStates || state.sectionStates.get(sec.key) !== sec) return;
		const buildMs = now() - buildStart;
		installSectorArtifact(sec, job.msg, art, job.t0, job.t1, buildMs);
		schedulePumpBuild();
		pumpLoad();
	})();
}
function installSectorArtifact(sec, msg, art, t0, t1, buildMs) {
	if (!state.sectionStates || state.sectionStates.get(sec.key) !== sec) return;
	art.buildMs = buildMs;
	state.metrics.gpuBytesLoaded = (state.metrics.gpuBytesLoaded || 0) + (art.gpuBytes || 0);
	state.metrics.buildMsTotal += buildMs;
	state.metrics.buildMsMax = Math.max(state.metrics.buildMsMax, buildMs);
	if (art.prof) { state.metrics.buildGroundMs += art.prof.ground; state.metrics.buildForestMs += art.prof.forest; state.metrics.buildTreesMs += art.prof.trees; }
	ev("sector-built", { key: sec.key, rank: sec.rank, core: !!sec.core, attempt: sec.attempts, buildMs: Math.round(buildMs), forestMs: Math.round(art.prof ? art.prof.forest : 0), groundMs: Math.round(art.prof ? art.prof.ground : 0) });
	sec.artifact = art;
	sec.trees = art.treesList || [];
	sec.dense = art.dense || null;
	state.crownVersion = (state.crownVersion || 0) + 1;
	sec.group = art.group;
	state.view.sectorRoot.add(art.group);
	state.shadowDirty = true;
	const budget = baseLoadBudgetEnabled();
	sec.status = budget ? "warming" : "ready";
	state.loadedSectors++;
	if (!budget) scheduleReveal(sec, t1);
	if (state.retryPendingKeys && state.retryPendingKeys.has(sec.key)) {
		state.retryPendingKeys.delete(sec.key);
		if (!state.retryPendingKeys.size) {
			state.retrying = false;
			ev("retry-recovered", { failedRemaining: state.failedSectors.length, loaded: state.loadedSectors });
			updateRetryNotice();
		}
	}
	if (state.loadedSectors === state.sectionStates.size) {
		state.allLoaded = true;
		state.retrying = false;
		if (state.retryPendingKeys) state.retryPendingKeys.clear();
		ev("all-sectors-loaded", { loaded: state.loadedSectors });
		updateRetryNotice();
	}
	if (budget) {
		checkReady(now());
		enqueueSectorWarm(sec);
	} else {
		checkReady(t1);
	}
	if (state.ready) requestRenderCoalesced(state.slowFrameDetected ? 1200 : 160);
	else if (!state.firstLoadRenderRequested) { state.firstLoadRenderRequested = true; requestRender(); }
}
function failSectorBuild(sec, err) {
	if (!state.sectionStates || state.sectionStates.get(sec.key) !== sec) return;
	sec.status = "failed"; sec.failedReason = String((err && err.message) || err);
	sec.failedAt = now();
	if (!state.failedSectors.includes(sec.key)) state.failedSectors.push(sec.key);
	state.metrics.requestsFailed++;
	ev("sector-build-failed", { key: sec.key, error: sec.failedReason });
	ensureFallback(sec);
	if (state.retryPendingKeys) state.retryPendingKeys.delete(sec.key);
	state.retrying = false;
	renderLoadError();
	requestRender();
	checkReady(now());
}
`;

function transformWorkerSmoothLoad(src) {
	let out = src;
	out = replaceOnce(
		out,
		`async function fetchBuffer(url, signal, timeoutMs) {\n\t// Fetch with a stall timeout: abort when headers do not arrive or the body stops\n\t// making progress for timeoutMs. Legitimately slow-but-streaming downloads continue.\n\tconst timeout = timeoutMs || 5000;\n\tconst ctrl = new AbortController();\n\tlet timedOut = false;\n\tlet timer = 0;\n\tconst arm = () => {\n\t\tclearTimeout(timer);\n\t\ttimer = setTimeout(() => { timedOut = true; try { ctrl.abort(); } catch (_) {} }, timeout);\n\t};`,
		`async function fetchBuffer(url, signal, timeoutMs) {\n\t// ATLAS-SMOOTH-LOAD: separate first-byte and inter-chunk idle timeouts for slow links.\n\t// A flat 5 s stall timer aborted legitimate slow-4G streams and restarted multi-MB tiles;\n\t// headers get firstByteTimeoutMs and the body may pause idleTimeoutMs between chunks.\n\tconst opts = timeoutMs && typeof timeoutMs === "object" ? timeoutMs : { firstByteTimeoutMs: 25000, idleTimeoutMs: 45000 };\n\tconst firstByteTimeoutMs = Math.max(1, Number(opts.firstByteTimeoutMs || 25000));\n\tconst idleTimeoutMs = Math.max(1, Number(opts.idleTimeoutMs || 45000));\n\tconst ctrl = new AbortController();\n\tlet timedOut = false;\n\tlet timeoutPhase = "first-byte";\n\tlet timer = 0;\n\tconst arm = (ms, phase) => {\n\t\tclearTimeout(timer);\n\t\ttimeoutPhase = phase || timeoutPhase;\n\t\ttimer = setTimeout(() => { timedOut = true; try { ctrl.abort(); } catch (_) {} }, ms);\n\t};`,
		"smooth-load worker fetchBuffer timeouts",
	);
	out = replaceOnce(
		out,
		"\tarm();\n\ttry {\n\t\tconst res = await fetch(url, { signal: ctrl.signal, cache: \"default\" });",
		"\tarm(firstByteTimeoutMs, \"first-byte\");\n\ttry {\n\t\tconst res = await fetch(url, { signal: ctrl.signal, cache: \"default\" });",
		"smooth-load worker first-byte arm",
	);
	out = replaceOnce(
		out,
		"\t\tconst contentEncoding = encodingRaw ? String(encodingRaw).trim().toLowerCase() : null;\n\t\tarm();\n",
		"\t\tconst contentEncoding = encodingRaw ? String(encodingRaw).trim().toLowerCase() : null;\n\t\tarm(idleTimeoutMs, \"idle\");\n",
		"smooth-load worker body idle arm start",
	);
	out = replaceOnce(
		out,
		"\t\t\t\tchunks.push(value); total += value.byteLength;\n\t\t\t\tarm();\n",
		"\t\t\t\tchunks.push(value); total += value.byteLength;\n\t\t\t\tarm(idleTimeoutMs, \"idle\");\n",
		"smooth-load worker body idle arm chunk",
	);
	out = replaceOnce(
		out,
		"\t\tif (timedOut) {\n\t\t\tconst err = new Error(`request timeout after ${timeout}ms for ${url}`);\n\t\t\terr.code = \"timeout\";\n\t\t\tthrow err;\n\t\t}",
		"\t\tif (timedOut) {\n\t\t\tconst waitMs = timeoutPhase === \"first-byte\" ? firstByteTimeoutMs : idleTimeoutMs;\n\t\t\tconst err = new Error(`request ${timeoutPhase} timeout after ${waitMs}ms for ${url}`);\n\t\t\terr.code = \"timeout\";\n\t\t\terr.timeoutPhase = timeoutPhase;\n\t\t\tthrow err;\n\t\t}",
		"smooth-load worker timeout error",
	);
	// ATLAS-OPENING-R3: worker fetch wall/network timings feed the opening hold breakdown.
	out = replaceOnce(
		out,
		"async function handleSector(msg) {\n\tconst { requestId, url, version, key, timeoutMs } = msg;\n\tconst t0 = performance.now();",
		"async function handleSector(msg) {\n\tconst { requestId, url, version, key, timeoutMs } = msg;\n\tconst t0 = performance.now();\n\tlet __wireStartEpoch = Date.now(), __wireEndEpoch = __wireStartEpoch, __wireNetMs = 0, __wireRTBytes = 0;",
		"opening-r3 worker timing locals",
	);
	out = replaceOnce(
		out,
		"\t\tconst fetched = await fetchBuffer(url, controller.signal, timeoutMs);\n\t\tconst tFetch = performance.now();",
		"\t\tconst fetched = await fetchBuffer(url, controller.signal, timeoutMs);\n\t\t__wireEndEpoch = Date.now();\n\t\ttry {\n\t\t\tconst __rl = (typeof performance !== \"undefined\" && performance.getEntriesByName) ? performance.getEntriesByName(url) : [];\n\t\t\tconst __re = __rl && __rl.length ? __rl[__rl.length - 1] : null;\n\t\t\tif (__re && __re.responseEnd > 0) {\n\t\t\t\tconst __orig = (typeof performance !== \"undefined\" && performance.timeOrigin) ? performance.timeOrigin : 0;\n\t\t\t\tif (__orig) { __wireStartEpoch = Math.round((__orig + __re.startTime) * 1000) / 1000; __wireEndEpoch = Math.round((__orig + __re.responseEnd) * 1000) / 1000; }\n\t\t\t\t__wireNetMs = Math.max(0, Number(__re.responseEnd) - Number(__re.startTime));\n\t\t\t\t__wireRTBytes = Number(__re.transferSize) || Number(__re.encodedBodySize) || 0;\n\t\t\t}\n\t\t} catch (_) {}\n\t\tconst tFetch = performance.now();",
		"opening-r3 worker timing entry",
	);
	out = replaceOnce(
		out,
		"\t\t\ttiming: {\n\t\t\t\tfetchMs: +(tFetch - t0).toFixed(2), gunzipMs: +(tGunzip - tFetch).toFixed(2),\n\t\t\t\tparseDecodeMs: +(tEnd - tGunzip).toFixed(2), totalWorkerMs: +(tEnd - t0).toFixed(2),\n\t\t\t},",
		"\t\t\ttiming: {\n\t\t\t\tfetchMs: +(tFetch - t0).toFixed(2), gunzipMs: +(tGunzip - tFetch).toFixed(2),\n\t\t\t\tparseDecodeMs: +(tEnd - tGunzip).toFixed(2), totalWorkerMs: +(tEnd - t0).toFixed(2),\n\t\t\t\tfetchStartEpoch: __wireStartEpoch, fetchEndEpoch: __wireEndEpoch, fetchNetMs: +__wireNetMs.toFixed(2), wireRTBytes: __wireRTBytes,\n\t\t\t},",
		"opening-r3 worker timing fields",
	);
	out = replaceOnce(
		out,
		"\tconst { requestId, url, version, key, timeoutMs } = msg;",
		"\tconst { requestId, url, version, key, timeoutMs, firstByteTimeoutMs, idleTimeoutMs } = msg;",
		"smooth-load worker handleSector timeout destructure",
	);
	out = replaceOnce(
		out,
		"\t\tconst fetched = await fetchBuffer(url, controller.signal, timeoutMs);",
		"\t\tconst fetched = await fetchBuffer(url, controller.signal, {\n\t\t\tfirstByteTimeoutMs: firstByteTimeoutMs || (typeof timeoutMs === \"number\" ? timeoutMs : 25000),\n\t\t\tidleTimeoutMs: idleTimeoutMs || (typeof timeoutMs === \"number\" ? timeoutMs : 45000),\n\t\t});",
		"smooth-load worker handleSector fetchBuffer args",
	);
	out = replaceOnce(
		out,
		"\t\t\tcode: (e && e.code) || null, status: (e && e.status) || null,\n\t\t\tfailedPhase: phase, wireBytes, bodyBytes, rawBytes, contentEncoding,",
		"\t\t\tcode: (e && e.code) || null, status: (e && e.status) || null, timeoutPhase: (e && e.timeoutPhase) || null,\n\t\t\tfailedPhase: phase, wireBytes, bodyBytes, rawBytes, contentEncoding,",
		"smooth-load worker timeoutPhase report",
	);
	return out;
}

function transformSmoothLoad(src) {
	let out = src;
	// 1. registry imports for base/layer reveal coordination.
	out = replaceOnce(
		out,
		`import { attachSectorLayers as _atlasAttachSectorLayers, detachSectorLayer as _atlasDetachSectorLayer, detachAllSectorLayers as _atlasDetachAllSectorLayers, registerSectorLayer as _atlasRegisterSectorLayer, sectorLayerEvents as _atlasSectorLayerEvents, sectorLayerState as _atlasSectorLayerState, sectorLayerNeedsYield as _atlasSectorHookNeedsYield, updateSectorLayers as _atlasUpdateSectorLayers, setLayerMaxDistance as _atlasSetLayerMaxDistance } from "./sector-layers.mjs"; /* ATLAS-SECTOR-HOOK v2 */`,
		`import { attachSectorLayers as _atlasAttachSectorLayers, detachSectorLayer as _atlasDetachSectorLayer, detachAllSectorLayers as _atlasDetachAllSectorLayers, registerSectorLayer as _atlasRegisterSectorLayer, sectorLayerEvents as _atlasSectorLayerEvents, sectorLayerState as _atlasSectorLayerState, sectorLayerNeedsYield as _atlasSectorHookNeedsYield, updateSectorLayers as _atlasUpdateSectorLayers, setLayerMaxDistance as _atlasSetLayerMaxDistance } from "./sector-layers.mjs"; /* ATLAS-SECTOR-HOOK v2 */\nimport { setSectorLayerRevealAnimation as _atlasSetSectorLayerRevealAnimation, finishSectorLayerReveals as _atlasFinishSectorLayerReveals, sectorLayerRevealStatus as _atlasSectorLayerRevealStatus, releaseSectorLayerReveals as _atlasReleaseSectorLayerReveals } from "./sector-layers.mjs"; /* ATLAS-SMOOTH-LOAD */`,
		"smooth-load registry imports",
	);

	// 2. slow-link constants and base build/warm budgets.
	out = replaceOnce(
		out,
		`const CONCURRENCY = 8;\nconst MAX_ATTEMPTS = 3;\nconst REQUEST_TIMEOUT_MS = 5000; // abort a tile request with no response/body progress\nconst RETRY_BACKOFF_MS = [250, 750];`,
		`const CONCURRENCY = 8;\nconst MAX_ATTEMPTS = 4;\nconst FIRST_BYTE_TIMEOUT_MS = 25000; // slow-4G: allow response headers to arrive\nconst IDLE_TIMEOUT_MS = 45000; // slow-4G: allow 30-60 s of quiet between body chunks\nconst RETRY_BACKOFF_MS = [750, 2500, 8000]; // retry passes start after the queue drains, with backoff\nconst BUILD_BUDGET_MS = 5; // max per-turn slice for frame-budgeted base sector artifact builds\nconst LOAD_BUDGET_MIN_MS = 1; // floor when frames are slow (one unit per frame, never a burst)\nconst BUILD_BACKLOG_MAX = 3; // max decoded-but-unbuilt sector backlog`,
		"smooth-load constants",
	);

	// 3. state additions for build/warm queues and reveal progress.
	out = replaceOnce(
		out,
		"\tretrying: false,\n\tretryPendingKeys: new Set(),\n\thidden: !!document.hidden,",
		"\tretrying: false,\n\tretryPendingKeys: new Set(),\n\tbuildQueue: [],\n\tbuildBusy: false,\n\twarmQueue: [],\n\twarmBusy: false,\n\tviewBuilding: false,\n\tbuildSlices: 0,\n\trevealProgress: null,\n\tdrainRetryTimer: 0,\n\thidden: !!document.hidden,",
		"smooth-load state queues",
	);
	out = replaceOnce(
		out,
		"\t\tbuildMsTotal: 0, buildMsMax: 0, buildGroundMs: 0, buildForestMs: 0, buildTreesMs: 0, slowRenders: [], authorityWrites: 0,",
		"\t\tbuildMsTotal: 0, buildMsMax: 0, buildGroundMs: 0, buildForestMs: 0, buildTreesMs: 0, slowRenders: [], authorityWrites: 0,\n\t\tbuildSlices: 0, warmJobs: 0, warmMs: 0, revealProgressEvents: 0, lastRevealProgressAt: 0, retryPasses: 0,",
		"smooth-load metrics fields",
	);

	// 4. helper block before initPowerWatch, then createView becomes async/sliced.
	out = replaceOnce(out, "function initPowerWatch() {", SMOOTH_LOAD_NATIVE + "\nfunction initPowerWatch() {", "smooth-load helper block");
	out = replaceOnce(
		out,
		"\t\tif (prev !== p.lowPower) {\n\t\t\tev(\"power-state\", { lowPower: p.lowPower, batteryLow, level: p.level, charging: p.charging, saveData: p.saveData, reason });\n\t\t\tsyncAmbient();",
		"\t\tif (prev !== p.lowPower) {\n\t\t\tev(\"power-state\", { lowPower: p.lowPower, batteryLow, level: p.level, charging: p.charging, saveData: p.saveData, reason });\n\t\t\tif (p.lowPower) suppressAssembly(\"low-power\");\n\t\t\tsyncAmbient();",
		"smooth-load low-power reveal suppression",
	);

	// 5. createView: async, yields between construction stages, viewBuilding guard.
	out = replaceOnce(
		out,
		"function createView(fieldTex, fieldMeta, leavesTex, seaJson) {",
		"async function createView(fieldTex, fieldMeta, leavesTex, seaJson) {\n\tstate.viewBuilding = true; /* ATLAS-SMOOTH-LOAD: frame-budgeted view construction */",
		"smooth-load createView async",
	);
	out = replaceOnce(
		out,
		"\tscene.add(ocean);\n\t// materials",
		"\tscene.add(ocean);\n\tawait smoothBootYield(\"view-sky-sea\"); /* ATLAS-SMOOTH-LOAD */\n\t// materials",
		"smooth-load createView sky/sea yield",
	);
	out = replaceOnce(
		out,
		"\tstate.requestRender = requestRender; /* COAST-CITY:request */\n\tcreateAmbientLife(scene);\n\t/* COAST-CITY:attach */",
		"\tstate.requestRender = requestRender; /* COAST-CITY:request */\n\tawait smoothBootYield(\"view-core\"); /* ATLAS-SMOOTH-LOAD */\n\tawait createAmbientLife(scene);\n\tawait smoothBootYield(\"view-coast\");\n\t/* COAST-CITY:attach */",
		"smooth-load createView ambient yield",
	);
	out = replaceOnce(
		out,
		"\t} catch (err) { ev(\"layer-error\", { layer: \"coast\", error: String((err && err.message) || err) }); }\n\t/* PEOPLE-CITY:attach */",
		"\t} catch (err) { ev(\"layer-error\", { layer: \"coast\", error: String((err && err.message) || err) }); }\n\tawait smoothBootYield(\"view-people\");\n\t/* PEOPLE-CITY:attach */",
		"smooth-load createView coast yield",
	);
	out = replaceOnce(
		out,
		"\t} catch (err) { ev(\"layer-error\", { layer: \"people\", error: String((err && err.message) || err) }); }\n\t/* VEHICLES-CITY:attach */",
		"\t} catch (err) { ev(\"layer-error\", { layer: \"people\", error: String((err && err.message) || err) }); }\n\tawait smoothBootYield(\"view-vehicles\");\n\t/* VEHICLES-CITY:attach */",
		"smooth-load createView people yield",
	);
	out = replaceOnce(
		out,
		"\t} catch (err) { ev(\"layer-error\", { layer: \"vehicles\", error: String((err && err.message) || err) }); }\n\trefreshWorld(true);",
		"\t} catch (err) { ev(\"layer-error\", { layer: \"vehicles\", error: String((err && err.message) || err) }); }\n\tawait smoothBootYield(\"view-refresh\");\n\trefreshWorld(true);",
		"smooth-load createView vehicles yield",
	);
	out = replaceOnce(
		out,
		"\trefreshWorld(true);\n\tapplyWorldTimeUniforms();\n\tensureSkyCloudTexture();\n\tstate.forestProtos = { broad: buildCanopyGeometry(0), palm: buildCanopyGeometry(3) };",
		"\trefreshWorld(true);\n\tapplyWorldTimeUniforms();\n\tensureSkyCloudTexture();\n\tawait smoothBootYield(\"view-forest\");\n\tstate.forestProtos = { broad: buildCanopyGeometry(0), palm: buildCanopyGeometry(3) };",
		"smooth-load createView forest yield",
	);
	out = replaceOnce(
		out,
		"\tstate.forestStats = { masses: 0, variants: [0, 0, 0, 0], trianglesDetail: 0, trianglesActive: 0, chunks: 0, detailedChunks: 0, lodSwaps: 0 };\n\tstate.near = initNearDetail(scene, leavesTex);",
		"\tstate.forestStats = { masses: 0, variants: [0, 0, 0, 0], trianglesDetail: 0, trianglesActive: 0, chunks: 0, detailedChunks: 0, lodSwaps: 0 };\n\tawait smoothBootYield(\"view-near\");\n\tstate.near = initNearDetail(scene, leavesTex);",
		"smooth-load createView near yield",
	);
	out = replaceOnce(
		out,
		"\tstate.crownVersion = 1;\n\t/* CANOPY-CITY-LAYER: sector-registered canopy controller (meshes attach per sector). */",
		"\tstate.crownVersion = 1;\n\tawait smoothBootYield(\"view-canopy\");\n\t/* CANOPY-CITY-LAYER: sector-registered canopy controller (meshes attach per sector). */",
		"smooth-load createView canopy yield",
	);
	out = replaceOnce(
		out,
		"\tstate.canopyLayer = installCanopyCityLayer(THREE, scene, { base: ASSET_BASE, camera, state, onReady: () => { state.shadowDirty = true; requestRender(); }, onError: (err) => ev(\"canopy-city-error\", { error: String((err && err.message) || err) }) });\n\tev(\"view-created\", { profile: state.profile });\n\treturn state.view;",
		"\tstate.canopyLayer = installCanopyCityLayer(THREE, scene, { base: ASSET_BASE, camera, state, onReady: () => { state.shadowDirty = true; requestRender(); }, onError: (err) => ev(\"canopy-city-error\", { error: String((err && err.message) || err) }) });\n\tstate.viewBuilding = false;\n\tsyncSectorLayerRevealPolicy(\"view-created\");\n\tev(\"view-created\", { profile: state.profile });\n\treturn state.view;",
		"smooth-load createView finish",
	);

	// 6. createAmbientLife sliced (async).
	out = replaceOnce(out, "function createAmbientLife(scene) {", "async function createAmbientLife(scene) {", "smooth-load createAmbientLife async");
	out = replaceOnce(
		out,
		"\t\t// marine life: boats, wakes, birds (replaces legacy single boat)\n",
		"\t\tawait smoothBootYield(\"ambient-land\");\n\t\t// marine life: boats, wakes, birds (replaces legacy single boat)\n",
		"smooth-load createAmbientLife land yield",
	);
	out = replaceOnce(
		out,
		"\t\t// streetlight network: warm pools, halos, junction emphasis\n",
		"\t\tawait smoothBootYield(\"ambient-marine\");\n\t\t// streetlight network: warm pools, halos, junction emphasis\n",
		"smooth-load createAmbientLife marine yield",
	);
	out = replaceOnce(
		out,
		"\t\t// rooflife: pool glints + shade-sail/hammock cloth on the existing roof kit\n",
		"\t\tawait smoothBootYield(\"ambient-lights\");\n\t\t// rooflife: pool glints + shade-sail/hammock cloth on the existing roof kit\n",
		"smooth-load createAmbientLife lights yield",
	);

	// 7. setupSections fields + reset queues + initial progress.
	out = replaceOnce(
		out,
		"\t\t\tsettledAt: null, failedReason: null, firstRequestAt: null, lastAttemptAt: null, retryTimer: 0,\n",
		"\t\t\tsettledAt: null, failedReason: null, firstRequestAt: null, lastAttemptAt: null, retryTimer: 0,\n\t\t\tretryDueAt: 0, buildQueuedAt: null, buildStartedAt: null, warmJobs: 0, buildSlices: 0,\n",
		"smooth-load sector state fields",
	);
	out = replaceOnce(
		out,
		"\tstate.loadCursor = 0;\n\tstate.retryQueue = [];\n\tstate.inflightCount = 0;\n}",
		"\tstate.loadCursor = 0;\n\tstate.retryQueue = [];\n\tstate.inflightCount = 0;\n\tstate.buildQueue = [];\n\tstate.buildBusy = false;\n\tstate.warmQueue = [];\n\tstate.warmBusy = false;\n\tif (state.drainRetryTimer) clearTimeout(state.drainRetryTimer);\n\tstate.drainRetryTimer = 0;\n\tstate.revealProgress = null;\n\temitRevealProgress(\"setup\", true);\n}",
		"smooth-load setupSections reset",
	);

	// 8. workerLoadSector: pass separate timeouts.
	out = replaceOnce(
		out,
		"state.worker.postMessage({ type: \"load-sector\", requestId, key, url: ASSET_BASE + meta.url, version: state.manifest.buildVersion, timeoutMs: REQUEST_TIMEOUT_MS });",
		"state.worker.postMessage({ type: \"load-sector\", requestId, key, url: ASSET_BASE + meta.url, version: state.manifest.buildVersion, timeoutMs: IDLE_TIMEOUT_MS, firstByteTimeoutMs: FIRST_BYTE_TIMEOUT_MS, idleTimeoutMs: IDLE_TIMEOUT_MS });",
		"smooth-load worker request timeouts",
	);

	// 9. pumpLoad: build backlog + queue-drain retry pass.
	out = replaceRegion(
		out,
		"function pumpLoad() {",
		"function startSectorLoad(sec) {",
		`function loadStartableIdle() {
	if (!state.sectionStates) return false;
	for (const s of state.sectionStates.values()) {
		if (s && s.status === "idle" && (s.core || state.ready)) return true;
	}
	return false;
}
function pumpLoad() {
	if (!state.sectionStates) return;
	if (state.buildQueue.length) schedulePumpBuild();
	while (state.inflightCount < CONCURRENCY) {
		if (state.buildQueue.length + (state.buildBusy ? 1 : 0) >= BUILD_BACKLOG_MAX) break;
		let sec = null;
		// retried bundles keep priority over the non-priority barrier so a failed
		// foreground tile can never deadlock behind background scrolling
		while (state.retryQueue.length) {
			const key = state.retryQueue.shift();
			const s = state.sectionStates.get(key);
			if (s && s.status === "idle") { sec = s; break; }
		}
		if (!sec) {
			while (state.loadCursor < state.loadOrder.length) {
				const key = state.loadOrder[state.loadCursor];
				const s = state.sectionStates.get(key);
				if (!s || s.status !== "idle") { state.loadCursor++; continue; }
				// hold non-priority sectors until the foreground core sectors are settled and the app is interactive
				if (!state.ready && !s.core) break;
				state.loadCursor++;
				sec = s; break;
			}
		}
		if (!sec) break;
		startSectorLoad(sec);
	}
	// Queue-drain retry: only after the initial network queue has no in-flight/startable
	// requests (or the pre-ready core pass has nowhere left to go) do retry-wait sectors
	// re-enter the queue, each after its own backoff from the failure time.
	if (state.inflightCount > 0 || state.retryQueue.length > 0) return;
	if (state.buildQueue.length + (state.buildBusy ? 1 : 0) >= BUILD_BACKLOG_MAX) return;
	if (loadStartableIdle()) return;
	const tnow = now();
	const due = [];
	let earliest = Infinity;
	for (const s of state.sectionStates.values()) {
		if (!s || s.status !== "retry-wait" || s.attempts >= MAX_ATTEMPTS) continue;
		const at = s.retryDueAt || 0;
		if (at <= tnow) due.push(s);
		else if (at < earliest) earliest = at;
	}
	if (due.length) {
		state.metrics.retryPasses = (state.metrics.retryPasses || 0) + 1;
		for (const s of due) { s.status = "idle"; state.retryQueue.push(s.key); }
		pumpLoad();
		return;
	}
	if (Number.isFinite(earliest) && !state.drainRetryTimer) {
		const delay = Math.max(16, Math.ceil(earliest - tnow));
		state.drainRetryTimer = setTimeout(() => { state.drainRetryTimer = 0; pumpLoad(); }, delay);
	}
}
`,
		"smooth-load pumpLoad",
	);

	// 10. startSectorLoad: async sliced builds queued and serialized; queue-drain retry wait.
	out = replaceRegion(
		out,
		"function startSectorLoad(sec) {",
		"function buildSectorArtifact(sec, msg) {",
		`function startSectorLoad(sec) {
	sec.status = "loading";
	sec.attempts++;
	state.inflightCount++;
	state.metrics.requestsStarted++;
	if (sec.attempts > 1) state.metrics.retries++;
	const t0 = now();
	sec.firstRequestAt = sec.firstRequestAt || t0;
	sec.lastAttemptAt = t0;
	workerLoadSector(sec.key, sec.meta).then((msg) => {
		if (!state.sectionStates || state.sectionStates.get(sec.key) !== sec) return;
		state.inflightCount = Math.max(0, state.inflightCount - 1);
		const t1 = now();
		state.metrics.requestsCompleted++;
		// bytesFetchedTiles is actual transfer bytes: worker Content-Length when present, raw body
		// when no content-encoding, or the manifest's expected compressed tile bytes as fallback
		// when a transparently decoded response exposed no length. Body/decoded bytes are separate.
		const wireBytes = msg.wireBytes != null && Number.isFinite(Number(msg.wireBytes))
			? Number(msg.wireBytes)
			: (Number.isFinite(Number(sec.meta && sec.meta.bytes)) ? Number(sec.meta.bytes) : (msg.bodyBytes || 0));
		state.metrics.bytesFetchedTiles += wireBytes;
		state.metrics.bytesFetchedTileBodies += Number(msg.bodyBytes) || 0;
		state.metrics.bytesDecodedTiles += Number(msg.rawBytes) || 0;
		state.metrics.workerGunzipMs += (msg.timing && msg.timing.gunzipMs) || 0;
		state.metrics.workerDecodeMs += ((msg.timing && msg.timing.parseDecodeMs) || 0) + ((msg.ground && msg.ground.decodeMs) || 0);
		sec.bytes = wireBytes;
		sec.requestMs = t1 - t0;
		sec.loadedAt = t1;
		ev("sector-loaded", { key: sec.key, rank: sec.rank, core: !!sec.core, attempt: sec.attempts, bytes: sec.bytes, bodyBytes: Number(msg.bodyBytes) || 0, rawBytes: Number(msg.rawBytes) || 0, ms: Math.round(sec.requestMs) });
		// ATLAS-SMOOTH-LOAD: with baseload=budget build on a serialized, frame-budgeted
		// queue; otherwise build right here like the pinned runtime (microtask-sliced only).
		if (!baseLoadBudgetEnabled()) {
			try {
				const tb = now();
				const art = buildSectorArtifactPinned(sec, msg);
				const buildMs = now() - tb;
				installSectorArtifact(sec, msg, art, t0, t1, buildMs);
			} catch (err) {
				failSectorBuild(sec, err);
			}
			pumpLoad();
			return;
		}
		enqueueSectorBuild(sec, msg, t0, t1);
		pumpLoad();
	}).catch((err) => {
		if (!state.sectionStates || state.sectionStates.get(sec.key) !== sec) return;
		state.inflightCount = Math.max(0, state.inflightCount - 1);
		const status = err.status;
		const code = err.code || null;
		if (code === "timeout") state.metrics.timeouts = (state.metrics.timeouts || 0) + 1;
		// A response that was transferred and then failed in gunzip/parse/decode still spent wire
		// and body bytes; count them as attempts without conflating them with decoded payload.
		if (err && err.wireBytes != null && Number.isFinite(Number(err.wireBytes))) state.metrics.bytesFetchedTiles += Number(err.wireBytes);
		if (err && Number(err.bodyBytes) > 0) state.metrics.bytesFetchedTileBodies += Number(err.bodyBytes);
		if (err && Number(err.rawBytes) > 0) state.metrics.bytesDecodedTiles += Number(err.rawBytes);
		ev("sector-request-failed", { key: sec.key, attempt: sec.attempts, error: String(err.message || err), status: status || null, code, phase: (err && err.phase) || null, timeoutPhase: (err && err.timeoutPhase) || null, wireBytes: (err && err.wireBytes) ?? null, bodyBytes: (err && err.bodyBytes) || 0, rawBytes: (err && err.rawBytes) || 0 });
		if (sec.attempts < MAX_ATTEMPTS) {
			sec.status = "retry-wait";
			const delay = retryBackoffMs(sec.attempts);
			sec.retryDueAt = now() + delay;
			ev("sector-retry-scheduled", { key: sec.key, attempt: sec.attempts, delayMs: delay, code, retryPass: true });
		} else {
			sec.status = "failed"; sec.failedReason = String(err.message || err);
			sec.failedAt = now();
			if (!state.failedSectors.includes(sec.key)) state.failedSectors.push(sec.key);
			state.metrics.requestsFailed++;
			ev("sector-failed-final", { key: sec.key, core: !!sec.core, error: sec.failedReason, code });
			ensureFallback(sec);
			if (state.retryPendingKeys) state.retryPendingKeys.delete(sec.key);
			state.retrying = false;
			renderLoadError();
			requestRender();
			checkReady(now());
		}
		pumpLoad();
	});
}
`,
		"smooth-load startSectorLoad",
	);

	// 11. buildSectorArtifact: keep the pinned synchronous function for flag off; async + checkpoints for flag on.
	const pinnedStart = src.indexOf("function buildSectorArtifact(sec, msg) {");
	const pinnedEnd = src.indexOf("function scheduleReveal(sec, tReady) {", pinnedStart);
	if (pinnedStart < 0 || pinnedEnd < 0) throw new Error("smooth-load pinned buildSectorArtifact anchors missing");
	const pinnedBuildFn = src.slice(pinnedStart, pinnedEnd).trim().replace("function buildSectorArtifact(sec, msg) {", "function buildSectorArtifactPinned(sec, msg) {");
	out = replaceOnce(
		out,
		"function buildSectorArtifact(sec, msg) {\n\tconst prof = { ground: 0, static: 0, trees: 0, forest: 0, dense: 0 };\n\tconst pMark0 = now();",
		"async function buildSectorArtifact(sec, msg, slice) {\n\tslice = slice || null;\n\tsec.buildStartedAt = now();\n\tconst __by = async (phase) => { if (slice) await buildYield(slice, phase, sec); };\n\tconst prof = { ground: 0, static: 0, trees: 0, forest: 0, dense: 0 };\n\tconst pMark0 = now();",
		"smooth-load buildSectorArtifact async",
	);
	out = replaceOnce(
		out,
		"\tconst pMark1 = now(); prof.ground = pMark1 - pMark0;\n",
		"\tconst pMark1 = now(); prof.ground = pMark1 - pMark0;\n\tawait __by(\"ground\");\n",
		"smooth-load build ground checkpoint",
	);
	out = replaceOnce(
		out,
		"\tconst pMark2 = now(); prof.static = pMark2 - pMark1;\n",
		"\tconst pMark2 = now(); prof.static = pMark2 - pMark1;\n\tawait __by(\"static\");\n",
		"smooth-load build static checkpoint",
	);
	out = replaceOnce(
		out,
		"\tconst addInstanced = (hdrGroups, arrGroups, tag) => {\n\t\tfor (let i = 0; i < hdrGroups.length; i++) {\n\t\t\tconst h = hdrGroups[i], a = arrGroups[i];\n",
		"\tconst addInstanced = async (hdrGroups, arrGroups, tag) => {\n\t\tfor (let i = 0; i < hdrGroups.length; i++) {\n\t\t\tconst h = hdrGroups[i], a = arrGroups[i];\n\t\t\tawait __by(\"trees-group\");\n",
		"smooth-load build trees group checkpoint",
	);
	out = replaceOnce(
		out,
		"\t\t\tfor (let ti = 0; ti < h.count; ti++) {\n\t\t\t\tconst o = ti * 16;\n",
		"\t\t\tfor (let ti = 0; ti < h.count; ti++) {\n\t\t\t\tif ((ti & 127) === 127) await __by(\"trees\");\n\t\t\t\tconst o = ti * 16;\n",
		"smooth-load build trees loop checkpoint",
	);
	out = replaceOnce(
		out,
		"\taddInstanced(header.treeGroups || [], msg.treeGroups || [], \"trees\");\n\tconst pMark3 = now(); prof.trees = pMark3 - pMark2;\n",
		"\tawait addInstanced(header.treeGroups || [], msg.treeGroups || [], \"trees\");\n\tconst pMark3 = now(); prof.trees = pMark3 - pMark2;\n\tawait __by(\"trees-done\");\n",
		"smooth-load build trees call checkpoint",
	);
	out = replaceOnce(
		out,
		"\t\tfor (let i = 0; i < cntTotal; i++) {\n\t\t\tconst o = i * 16;\n",
		"\t\tfor (let i = 0; i < cntTotal; i++) {\n\t\t\tif ((i & 1023) === 0) await __by(\"forest-parse\");\n\t\t\tconst o = i * 16;\n",
		"smooth-load build forest parse checkpoint",
	);
	out = replaceOnce(
		out,
		"\t\tfor (const [ck, arr] of chunkMap) {\n\t\t\tconst [kind, cxs, czs] = ck.split(\":\");\n",
		"\t\tfor (const [ck, arr] of chunkMap) {\n\t\t\tawait __by(\"forest-chunk\");\n\t\t\tconst [kind, cxs, czs] = ck.split(\":\");\n",
		"smooth-load build forest chunk checkpoint",
	);
	out = replaceOnce(
		out,
		"\t\t\tfor (let i = 0; i < cnt; i++) {\n\t\t\t\tconst b = i * 9;\n",
		"\t\t\tfor (let i = 0; i < cnt; i++) {\n\t\t\t\tif ((i & 1023) === 1023) await __by(\"forest\");\n\t\t\t\tconst b = i * 9;\n",
		"smooth-load build forest loop checkpoint",
	);
	out = replaceOnce(
		out,
		"\tconst pMark4 = now(); prof.forest = pMark4 - pMark3;\n",
		"\tconst pMark4 = now(); prof.forest = pMark4 - pMark3;\n\tawait __by(\"forest-done\");\n",
		"smooth-load build forest done checkpoint",
	);
	out = replaceOnce(
		out,
		"\t// rooftop diversity kit: batch embedded in this sector bundle, attached synchronously as a child\n",
		"\tawait __by(\"roof\");\n\t// rooftop diversity kit: batch embedded in this sector bundle, attached synchronously as a child\n",
		"smooth-load build roof checkpoint",
	);
	out = replaceOnce(
		out,
		"\t// ATLAS-SECTOR-HOOK:attach (next to roofKit.attachBatch)\n",
		"\tawait __by(\"layers-attach\");\n\t// ATLAS-SECTOR-HOOK:attach (next to roofKit.attachBatch)\n",
		"smooth-load build hook-attach checkpoint",
	);
	out = replaceOnce(
		out,
		"async function buildSectorArtifact(sec, msg, slice) {",
		pinnedBuildFn + "\n" + "async function buildSectorArtifact(sec, msg, slice) {",
		"smooth-load pinned build fn",
	);

	// 12. reveal scheduling/settle/suppression/update with unified layer release, pacing, input/power policy.
	out = replaceRegion(
		out,
		"function scheduleReveal(sec, tReady) {",
		"// ------------------------------------------------------------------ provisional coverage for missing sectors",
		`function scheduleReveal(sec, tReady) {
	if (state.assembly.startAt == null) state.assembly.startAt = tReady;
	const budget = baseLoadBudgetEnabled();
	// baseload=budget keeps the tile hidden until its reveal slot so geometry/texture upload
	// is frame-budgeted; with the flag off the pinned runtime shows it immediately.
	sec.group.visible = !budget;
	retireFallback(sec.key, "sector-visible");
	if (!revealAnimationAllowed()) {
		settleNow(sec, tReady, state.assembly.suppressed ? "suppressed" : REDUCED_MOTION ? "reduced-motion" : (state.power.lowPower || state.power.saveData) ? "low-power" : "immediate");
		return;
	}
	// Opening drop-in is reserved for the first foreground wave on a device that can
	// present frames quickly. Late arrivals (after ready/retry/stall) and slow-frame
	// renderers snap straight to the settled composition: never hide geography behind a
	// slow animation or replay the reveal on late tiles.
	const times = state.metrics.renderTimesMs;
	const lastRender = times.length ? times[times.length - 1] : 0;
	if (lastRender > 80) state.slowFrameDetected = true;
	const lateArrival = state.ready || sec.attempts > 1 || (sec.firstRequestAt != null && tReady - sec.firstRequestAt > LATE_REVEAL_MS);
	if (lateArrival) {
		state.metrics.lateSettles = (state.metrics.lateSettles || 0) + 1;
		ev("sector-late-settled", { key: sec.key, attempt: sec.attempts, waitedMs: Math.round(tReady - (sec.firstRequestAt || tReady)) });
		settleNow(sec, tReady, "late");
		return;
	}
	if (state.slowFrameDetected) {
		ev("assembly-skipped-slow-frame", { key: sec.key, lastRenderMs: lastRender });
		settleNow(sec, tReady, "slow-frame");
		return;
	}
	sec.revealAt = state.assembly.startAt + sec.waveDelayMs;
	sec.status = "waiting";
	emitRevealProgress("schedule", false);
	if (tReady >= sec.revealAt) startSettle(sec, tReady);
}
function startSettle(sec, t) {
	if (!sec.group) { settleNow(sec, t, "no-group"); return; }
	state.shadowDirty = true;
	sec.status = "settling";
	sec.settleStart = t;
	sec.settleFrom = -14;
	if (baseLoadBudgetEnabled()) sec.group.position.y = -14;
	sec.group.visible = true;
	retireFallback(sec.key, "sector-visible");
	state.assembly.active = true;
	// ATLAS-SMOOTH-LOAD: with baseload=budget release this sector's ready layer roots exactly
	// as its base group starts rising from -14; their world drop becomes zero, so tile and
	// layers ride the same 680 ms rise. Flag off keeps pinned independent layer reveal.
	if (baseLoadBudgetEnabled()) {
		try { if (typeof _atlasReleaseSectorLayerReveals === "function") _atlasReleaseSectorLayerReveals(sec.key, "base-reveal"); } catch (_) {}
	}
	ev("cluster-reveal", { key: sec.key, rank: sec.rank, tMs: Math.round(t - (state.assembly.startAt || t)) });
	emitRevealProgress("reveal-start", false);
}
function settleNow(sec, t, reason) {
	if (!sec.group) return;
	state.shadowDirty = true;
	sec.group.position.y = 0;
	sec.group.visible = true;
	retireFallback(sec.key, "sector-visible");
	if (baseLoadBudgetEnabled()) {
		try { if (typeof _atlasReleaseSectorLayerReveals === "function") _atlasReleaseSectorLayerReveals(sec.key, "base-settled"); } catch (_) {}
	}
	sec.status = "active";
	if (sec.settledAt == null) {
		sec.settledAt = t;
		state.assembly.settledCount++;
		state.metrics.clusterReveals++;
		if (reason !== "immediate-no-log") ev("sector-settled", { key: sec.key, rank: sec.rank, reason });
	}
	checkReady(t);
	emitRevealProgress("settled", false);
}
function suppressAssembly(reason) {
	state.assembly.suppressed = true;
	syncSectorLayerRevealPolicy(reason || "suppressed");
	if (!state.sectionStates) { emitRevealProgress(reason || "suppressed", true); return; }
	const t = now();
	let snapped = 0;
	for (const sec of state.sectionStates.values()) {
		if (sec.group && (sec.status === "waiting" || sec.status === "settling")) {
			sec.group.position.y = 0; sec.group.visible = true; sec.status = "active";
			retireFallback(sec.key, "sector-visible");
			if (sec.settledAt == null) { sec.settledAt = t; state.assembly.settledCount++; state.metrics.clusterReveals++; }
			snapped++;
		}
	}
	if (snapped) ev("assembly-suppressed", { reason, snapped });
	checkReady(t);
	emitRevealProgress(reason || "suppressed", true);
}
function updateAssembly(t) {
	if (!state.sectionStates) return;
	let animating = false;
	const animate = revealAnimationAllowed();
	if (!animate) {
		for (const sec of state.sectionStates.values()) {
			if (!sec.group) continue;
			if (sec.status === "waiting" || sec.status === "settling") {
				settleNow(sec, t, state.assembly.suppressed ? "suppressed" : "static");
			}
		}
		state.assembly.active = false;
		emitRevealProgress("frame", false);
		return;
	}
	if (baseLoadBudgetEnabled()) {
		// ATLAS-SMOOTH-LOAD: due tiles start outward from the live camera, at most one per frame,
		// so the ground texture / geometry upload of a new tile never stacks with the previous one.
		const due = [];
		const cam = state.view && state.view.camera ? state.view.camera.position : null;
		for (const sec of state.sectionStates.values()) {
			if (!sec.group) continue;
			if (sec.status === "waiting") {
				if (t >= sec.revealAt) {
					let st = null;
					try { if (typeof _atlasSectorLayerRevealStatus === "function") st = _atlasSectorLayerRevealStatus(sec.key); } catch (_) {}
					if (st && st.attaching > 0 && (t - sec.revealAt) < BASE_LAYER_SYNC_HOLD_MS) { animating = true; continue; }
					due.push(sec);
				} else animating = true;
			}
		}
		if (due.length > 1) {
			const px = cam ? cam.x : state.pose.x, pz = cam ? cam.z : state.pose.z;
			due.sort((a, b) => {
				const ad = rectDistToPoint(a.meta.bounds, px, pz), bd = rectDistToPoint(b.meta.bounds, px, pz);
				return ad !== bd ? ad - bd : a.rank - b.rank;
			});
		}
		if (due.length) {
			startSettle(due[0], t);
			if (due.length > 1) animating = true;
		}
		for (const sec of state.sectionStates.values()) {
			if (!sec.group) continue;
			if (sec.status === "settling") {
				const u = Math.max(0, Math.min(1, (t - sec.settleStart) / 680));
				const e = 1 - Math.pow(1 - u, 3);
				sec.group.position.y = sec.settleFrom * (1 - e);
				if (state.metrics.firstGeographyAt == null && sec.group.visible) {
					state.metrics.firstGeographyAt = now();
					ev("first-geography", { key: sec.key, rank: sec.rank, msSinceLoadStart: Math.round(now() - (state.assembly.startAt || now())) });
				}
				if (u >= 1) settleNow(sec, t, "settled"); else { animating = true; state.shadowDirty = true; }
			}
		}
	} else {
		// Pinned runtime behavior: every due tile starts its rise in the same frame.
		for (const sec of state.sectionStates.values()) {
			if (!sec.group) continue;
			if (sec.status === "waiting") {
				if (t >= sec.revealAt) startSettle(sec, t); else animating = true;
			}
			if (sec.status === "settling") {
				const u = Math.max(0, Math.min(1, (t - sec.settleStart) / 680));
				const e = 1 - Math.pow(1 - u, 3);
				sec.group.position.y = sec.settleFrom * (1 - e);
				if (state.metrics.firstGeographyAt == null && sec.group.visible) {
					state.metrics.firstGeographyAt = now();
					ev("first-geography", { key: sec.key, rank: sec.rank, msSinceLoadStart: Math.round(now() - (state.assembly.startAt || now())) });
				}
				if (u >= 1) settleNow(sec, t, "settled"); else { animating = true; state.shadowDirty = true; }
			}
		}
	}
	state.assembly.active = animating;
	if (!state.metrics.lastRevealProgressAt || t - state.metrics.lastRevealProgressAt > 120) {
		state.metrics.lastRevealProgressAt = t;
		emitRevealProgress("frame", false);
	}
}
`,
		"smooth-load reveal/assembly functions",
	);

	// 13. needsMore/tick guard.
	out = replaceOnce(
		out,
		"function tick(rafNow) {\n\tstate.loop.running = false; state.loop.rafId = 0;\n\tif (state.hidden || state.contextLost) return;\n",
		"function tick(rafNow) {\n\tstate.loop.running = false; state.loop.rafId = 0;\n\tif (state.hidden || state.contextLost) return;\n\tif (state.viewBuilding) { state.dirty = true; return; } /* ATLAS-SMOOTH-LOAD */\n",
		"smooth-load tick viewBuilding guard",
	);

	// 14. prioritySceneryReady treats building/warming as not ready.
	out = replaceOnce(
		out,
		"\t\tif (!sec || !sec.group || sec.status === \"failed\" || sec.status === \"loading\" || sec.status === \"retry-wait\" || sec.status === \"idle\") return false;",
		"\t\tif (!sec || !sec.group || sec.status === \"failed\" || sec.status === \"loading\" || sec.status === \"retry-wait\" || sec.status === \"idle\" || sec.status === \"building\" || sec.status === \"warming\") return false;",
		"smooth-load prioritySceneryReady statuses",
	);

	// 15. getState reveal + getRevealProgress getter.
	out = replaceOnce(
		out,
		"\t\t\t\tready: state.ready, allLoaded: state.allLoaded, allSettled: !!state.allSettled, viewSettled: _atlasSectorLayerState().viewSettled, loadedSectors: state.loadedSectors, totalSectors: state.sectionStates ? state.sectionStates.size : 0,",
		"\t\t\t\tready: state.ready, allLoaded: state.allLoaded, allSettled: !!state.allSettled, viewSettled: _atlasSectorLayerState().viewSettled, reveal: getRevealProgress(), loadedSectors: state.loadedSectors, totalSectors: state.sectionStates ? state.sectionStates.size : 0,",
		"smooth-load getState reveal",
	);
	out = replaceOnce(
		out,
		"\t\tgetEvents() { return state.events.slice(); },\n\t\tgetManifestInfo() {",
		"\t\tgetEvents() { return state.events.slice(); },\n\t\tgetRevealProgress() { return getRevealProgress(); }, /* ATLAS-SMOOTH-LOAD */\n\t\tgetManifestInfo() {",
		"smooth-load api getRevealProgress",
	);

	// 16. boot: yields between stages, awaited sliced view, scene material warm before first paint, input guards.
	out = replaceOnce(
		out,
		"\tif (env && env.initialSelection) applyNativeSelection(env.initialSelection, { silent: true });\n\telse if (nativeSelection) applyNativeSelection(nativeSelection, { silent: true });\n",
		"\tif (env && env.initialSelection) applyNativeSelection(env.initialSelection, { silent: true });\n\telse if (nativeSelection) applyNativeSelection(nativeSelection, { silent: true });\n\tawait smoothBootYield(\"boot-shared\"); /* ATLAS-SMOOTH-LOAD: leave texture onload task */\n\tif (destroyed) return;\n",
		"smooth-load boot shared yield",
	);
	out = replaceOnce(
		out,
		"\tev(\"manifest-ready\", { version: manifest.buildVersion, sectors: manifest.tileCount || Object.keys(manifest.sectors).length, ms: Math.round(now()) });\n\t// create scene with first-paint sky/sea/horizon\n\tif (destroyed) return;\n\tcreateView(field, manifest.shared.coastField, leaves, seaJson);\n",
		"\tawait smoothBootYield(\"boot-roof-kit\");\n\tev(\"manifest-ready\", { version: manifest.buildVersion, sectors: manifest.tileCount || Object.keys(manifest.sectors).length, ms: Math.round(now()) });\n\t// create scene with first-paint sky/sea/horizon\n\tif (destroyed) return;\n\tawait createView(field, manifest.shared.coastField, leaves, seaJson);\n\tif (destroyed || !state.view) return;\n",
		"smooth-load boot awaited createView",
	);
	out = replaceOnce(
		out,
		"\tbindCanvasEvents($(\"#c\"));\n\tbindKeyboard();\n\tbindContextRecovery($(\"#c\"));",
		"\tbindCanvasEvents($(\"#c\"));\n\tbindKeyboard();\n\tbindContextRecovery($(\"#c\"));\n\tbindRevealInputGuards(); /* ATLAS-SMOOTH-LOAD: any input snaps the reveal */",
		"smooth-load boot reveal input guards",
	);
	out = replaceOnce(
		out,
		"\tsetupSections();\n\tinitWorker();\n\tpumpLoad();\n\tinitOpeningPins();\n\tinitOpeningInputGuards();\n\tstartOpeningFlight({ hasSeedCamera: !!seedCam });\n\t// first paint (sky + sea + horizon)\n\tif (!state.hidden) renderFrame(now());",
		"\tsetupSections();\n\tinitWorker();\n\tawait warmSceneBeforeFirstFrame(); /* ATLAS-SMOOTH-LOAD: budgeted program warm */\n\tif (destroyed) return;\n\tinitOpeningPins();\n\tinitOpeningInputGuards();\n\tstartOpeningFlight({ hasSeedCamera: !!seedCam });\n\tstate.bootLoadGateOpen = true;\n\tpumpLoad(); /* ATLAS-OPENING-R3: first fetches follow the screen-importance hold order */\n\t// first paint (sky + sea + horizon)\n\tif (!state.hidden) renderFrame(now());\n\tif (typeof openingMarkFirstFrame === \"function\") { try { openingMarkFirstFrame(now()); } catch (_) {} }",
		"smooth-load boot warm and first frame",
	);

	// 17. restoreFromManifest: async createView + reset build/warm queues.
	out = replaceOnce(out, "function restoreFromManifest() {", "async function restoreFromManifest() { /* ATLAS-SMOOTH-LOAD: async sliced view */", "smooth-load restore async");
	out = replaceOnce(
		out,
		"\tstate.assembly.suppressed = true;\n\tcreateView(state.textures.coastField, manifest.shared.coastField, state.textures.leaves, state.seaJson);\n\trenderFrame(now());\n\tsetupSections();\n\tinitWorker();\n\tpumpLoad();\n\trequestRender();",
		"\tstate.assembly.suppressed = true;\n\tstate.buildQueue = [];\n\tstate.buildBusy = false;\n\tstate.warmQueue = [];\n\tstate.warmBusy = false;\n\tstate.drainRetryTimer = 0;\n\tawait createView(state.textures.coastField, manifest.shared.coastField, state.textures.leaves, state.seaJson);\n\tif (!state.view) throw new Error(\"restore view missing\");\n\trenderFrame(now());\n\tsetupSections();\n\tinitWorker();\n\tpumpLoad();\n\trequestRender();",
		"smooth-load restore awaited createView",
	);
	out = replaceOnce(
		out,
		"\t\ttry {\n\t\t\trestoreFromManifest();\n\t\t} catch (err) {\n\t\t\tstate.restoring = false;\n\t\t\tstate.failedWebgl = true;\n\t\t\tdocument.documentElement.classList.add(\"webgl-failed\");\n\t\t\tev(\"restore-failed\", { error: String((err && err.message) || err) });\n\t\t\tconst el = $(\"#toast\");\n\t\t\tif (el) { el.textContent = \"Map restore failed — property details remain usable\"; el.classList.add(\"show\"); }\n\t\t}",
		"\t\tconst onRestoreError = (err) => {\n\t\t\tstate.restoring = false;\n\t\t\tstate.viewBuilding = false;\n\t\t\tstate.failedWebgl = true;\n\t\t\tdocument.documentElement.classList.add(\"webgl-failed\");\n\t\t\tev(\"restore-failed\", { error: String((err && err.message) || err) });\n\t\t\tconst el = $(\"#toast\");\n\t\t\tif (el) { el.textContent = \"Map restore failed — property details remain usable\"; el.classList.add(\"show\"); }\n\t\t};\n\t\ttry {\n\t\t\tvoid restoreFromManifest().catch(onRestoreError);\n\t\t} catch (err) { onRestoreError(err); }",
		"smooth-load restore async call",
	);

	// 18. handleBootFailure resets viewBuilding; mark transformed output.
	out = replaceOnce(
		out,
		"function handleBootFailure(err) {\n\tif (destroyed) return;\n\tstate.failedWebgl = true;",
		"function handleBootFailure(err) {\n\tif (destroyed) return;\n\tstate.viewBuilding = false;\n\tstate.failedWebgl = true;",
		"smooth-load boot failure viewBuilding reset",
	);
	return out;
}


function transformSectorLayersR3(src) {
	let out = src;
	// ATLAS-OPENING-R3 / ATLAS-PERF-R3: motion work budget for attach/compile starts (no strict
	// pause), path-segment readiness and task timings for hold breakdown.
	out = replaceOnce(
		out,
		"let warmedByRenderer = new WeakMap();",
		"let warmedByRenderer = new WeakMap();\n// ATLAS-OPENING-R3: motion budget (attach/compile starts paced inside a per-16ms budget;\n// no strict pause: later opening segments keep prefetching during holds and motion).\nlet openingMotionBudget = false;\nlet openingMotionBudgetMs = 4;\nlet motionBudgetWindow = -1;\nlet motionBudgetSpent = 0;\nlet attachStartsTotal = 0;\nlet compileStartsTotal = 0;\nlet motionGateBlocks = 0;\nlet motionAttachStarts = 0;\nlet motionCompileStarts = 0;\nlet attachCancelledTotal = 0;\nlet lastUpdateSig = \"\";\nlet lastUpdateAt = 0;\nfunction motionBudgetOk() { const w = Math.floor(nowMs() / 16); if (w !== motionBudgetWindow) { motionBudgetWindow = w; motionBudgetSpent = 0; } return !openingMotionBudget || motionBudgetSpent < openingMotionBudgetMs; }\nfunction motionBudgetSpend(ms) { const w = Math.floor(nowMs() / 16); if (w !== motionBudgetWindow) { motionBudgetWindow = w; motionBudgetSpent = 0; } if (openingMotionBudget) motionBudgetSpent += Math.max(0, ms); }",
		"opening-r3 motion budget vars",
	);
	out = replaceOnce(
		out,
		"\t\t\tconst st = typeof oc.getState === \"function\" ? oc.getState(now) : null;\n\t\t\tconst durMs = st && Number.isFinite(st.durationS) ? st.durationS * 1000 : 0;\n\t\t\tconst elapsedMs = st && Number.isFinite(st.elapsedS) ? st.elapsedS * 1000 : 0;\n\t\t\tconst remaining = Math.max(0, durMs - elapsedMs);\n\t\t\tif (st && !st.waitingForScenery && typeof oc.getPose === \"function\") {\n\t\t\t\tdest = oc.getPose(now + remaining + 1000);\n\t\t\t\tconst fs = [0.06, 0.15, 0.35, 0.65, 1];\n\t\t\t\tfor (let i = 0; i < fs.length; i++) samples.push(oc.getPose(now + remaining * fs[i]));\n\t\t\t}\n\t\t} catch (_) {}",
		"\t\tconst allPoses = typeof oc.getPathPoses === \"function\" ? oc.getPathPoses(25) : null;\n\t\tif (allPoses && allPoses.length) {\n\t\t\tsamples = allPoses;\n\t\t\tdest = { ...allPoses[allPoses.length - 1] };\n\t\t} else {\n\t\t\tconst st = typeof oc.getState === \"function\" ? oc.getState(now) : null;\n\t\t\tconst durMs = st && Number.isFinite(st.durationS) ? st.durationS * 1000 : 0;\n\t\t\tconst elapsedMs = st && Number.isFinite(st.elapsedS) ? st.elapsedS * 1000 : 0;\n\t\t\tconst remaining = Math.max(0, durMs - elapsedMs);\n\t\t\tif (st && !st.waitingForScenery && typeof oc.getPose === \"function\") {\n\t\t\t\tdest = oc.getPose(now + remaining + 1000);\n\t\t\t\tconst fs = [0.06, 0.15, 0.35, 0.65, 1];\n\t\t\t\tfor (let i = 0; i < fs.length; i++) samples.push(oc.getPose(now + remaining * fs[i]));\n\t\t\t}\n\t\t}\n\t} catch (_) {}",
		"opening-r3 explicitFlightInfo path sweep",
	);
	out = replaceOnce(
		out,
		"\t\tdestPoses = explicit.destination ? [explicit.destination] : [];\n\t\tpathPoses = explicit.samples || [];",
		"\t\tdestPoses = explicit.destination ? [explicit.destination] : [];\n\t\tpathPoses = explicit.samples || [];\n\t\t// ATLAS-OPENING-R3: the opening path sweep is a full sequence of poses; every sector it\n\t\t// sees (and each layer within its layer distance of any pose) is a destination priority.\n\t\tif (explicit.kind === \"opening\" && explicit.samples && explicit.samples.length) { destPoses = explicit.samples.slice(); pathPoses = []; }",
		"opening-r3 opening path sweep as destination poses",
	);
	out = replaceOnce(
		out,
		"\t\tif (destList.length) {\n\t\t\tfor (const rec of sectors.values()) {\n\t\t\t\tconst b = sectorBounds(rec);\n\t\t\t\tif (!b) continue;\n\t\t\t\tlet include = false;\n\t\t\t\tfor (let i = 0; i < destList.length; i++) {\n\t\t\t\t\tconst p = destList[i];\n\t\t\t\t\tif (!p) continue;\n\t\t\t\t\tif (p.x >= b[0] && p.x <= b[2] && p.z >= b[1] && p.z <= b[3]) { include = true; break; }\n\t\t\t\t\tif (flightCtx.explicit && inFrustumAtPose(p, b, fov, aspect)) { include = true; break; }\n\t\t\t\t}\n\t\t\t\tif (!include) continue;\n\t\t\t\tlet md = Infinity;\n\t\t\t\tfor (let i = 0; i < destList.length; i++) {\n\t\t\t\t\tconst p = destList[i];\n\t\t\t\t\tif (!p) continue;\n\t\t\t\t\tconst dd = distToBounds(p, b);\n\t\t\t\t\tif (dd < md) md = dd;\n\t\t\t\t}\n\t\t\t\tdestKeys.add(rec.key);\n\t\t\t\tdestDistByKey.set(rec.key, md);\n\t\t\t}\n\t\t}",
		"\t\t// ATLAS-OPENING-R3: the runtime path-segment plan (0.1 s poses with arrival order) is\n\t\t// the single source of truth for which opening sectors/layers are needed and when.\n\t\tconst openingPlan = (flightCtx.explicit && flightCtx.kind === \"opening\" && lastState && lastState.openingPlan && Array.isArray(lastState.openingPlan.required)) ? lastState.openingPlan : null;\n\t\tif (openingPlan) {\n\t\t\tif (flightCtx.openingPlanRef !== openingPlan) {\n\t\t\t\tconst layerSets = new Map();\n\t\t\t\tconst byKey = new Map();\n\t\t\t\tfor (const entry of openingPlan.required) {\n\t\t\t\t\tif (!entry || !entry.key) continue;\n\t\t\t\t\tlayerSets.set(entry.key, new Set(entry.layers || []));\n\t\t\t\t\tbyKey.set(entry.key, Number.isFinite(entry.arrivalS) ? entry.arrivalS : (Number.isFinite(entry.minD) ? entry.minD : 0));\n\t\t\t\t}\n\t\t\t\tconst keys = new Set(Array.from(layerSets.keys()));\n\t\t\t\tflightCtx.openingPlanRef = openingPlan;\n\t\t\t\tflightCtx.openingLayerSets = layerSets;\n\t\t\t\tflightCtx.destKeysPlan = keys;\n\t\t\t\tflightCtx.destDistPlan = byKey;\n\t\t\t\tconst firstPairs = new Set();\n\t\t\t\tconst firstKeys = new Set();\n\t\t\t\tif (openingPlan.first) {\n\t\t\t\t\tfor (const fe of (openingPlan.first.required || [])) {\n\t\t\t\t\t\tif (!fe || !fe.key) continue;\n\t\t\t\t\t\tfirstKeys.add(fe.key);\n\t\t\t\t\t\tfor (const fl of (fe.layers || [])) firstPairs.add(fl + \":\" + fe.key);\n\t\t\t\t\t}\n\t\t\t\t}\n\t\t\t\tconst holdRank = new Map();\n\t\t\t\tif (Array.isArray(openingPlan.holdOrder)) for (let i = 0; i < openingPlan.holdOrder.length; i++) holdRank.set(openingPlan.holdOrder[i], i);\n\t\t\t\tflightCtx.openingHoldRank = holdRank;\n\t\t\t\tflightCtx.openingFirstPairs = firstPairs;\n\t\t\t\tflightCtx.openingFirstKeys = firstKeys;\n\t\t\t}\n\t\t\tdestKeys = new Set(flightCtx.destKeysPlan);\n\t\t\tdestDistByKey = flightCtx.destDistPlan;\n\t\t} else {\n\t\t\tflightCtx.openingPlanRef = null;\n\t\t\tflightCtx.openingLayerSets = null;\n\t\t\tflightCtx.destKeysPlan = null;\n\t\t\tflightCtx.destDistPlan = null;\n\t\t\tflightCtx.openingFirstPairs = null;\n\t\t\tflightCtx.openingFirstKeys = null;\n\t\t\tflightCtx.openingHoldRank = null;\n\t\t}\n\t\tif (!openingPlan && destList.length) {\n\t\t\tfor (const rec of sectors.values()) {\n\t\t\t\tconst b = sectorBounds(rec);\n\t\t\t\tif (!b) continue;\n\t\t\t\tlet include = false;\n\t\t\t\tfor (let i = 0; i < destList.length; i++) {\n\t\t\t\t\tconst p = destList[i];\n\t\t\t\t\tif (!p) continue;\n\t\t\t\t\tif (p.x >= b[0] && p.x <= b[2] && p.z >= b[1] && p.z <= b[3]) { include = true; break; }\n\t\t\t\t\tif (flightCtx.explicit && inFrustumAtPose(p, b, fov, aspect)) { include = true; break; }\n\t\t\t\t}\n\t\t\t\tif (!include) continue;\n\t\t\t\tlet md = Infinity;\n\t\t\t\tfor (let i = 0; i < destList.length; i++) {\n\t\t\t\t\tconst p = destList[i];\n\t\t\t\t\tif (!p) continue;\n\t\t\t\t\tconst dd = distToBounds(p, b);\n\t\t\t\t\tif (dd < md) md = dd;\n\t\t\t\t}\n\t\t\t\tdestKeys.add(rec.key);\n\t\t\t\tdestDistByKey.set(rec.key, md);\n\t\t\t}\n\t\t}",
		"opening-r3 opening plan destination sectors",
	);
	out = replaceOnce(
		out,
		"function pumpCompileQueue() {\n\tif (compileBusy || !compileQueue.length) return;",
		"function pumpCompileQueue() {\n\tif (openingMotionBudget && !motionBudgetOk()) { motionGateBlocks++; if (!compileBusy && compileQueue.length && typeof setTimeout === \"function\") setTimeout(function () { pumpCompileQueue(); }, 16); return; }\n\tif (compileBusy || !compileQueue.length) return;",
		"opening-r3 compile budget gate",
	);
	out = replaceOnce(
		out,
		"\tcompileBusy = true;\n\tcurrentCompileJob = job;",
		"\tcompileStartsTotal++;\n\tif (openingMotionBudget) motionCompileStarts++;\n\tcompileBusy = true;\n\tcurrentCompileJob = job;",
		"opening-r3 compile start count",
	);
	out = replaceOnce(
		out,
		"\t} catch (_) { p = null; }\n\tif (p && typeof p.then === \"function\") {",
		"\t} catch (_) { p = null; }\n\tif (openingMotionBudget) motionBudgetSpend(nowMs() - t0);\n\tif (p && typeof p.then === \"function\") {",
		"opening-r3 compile budget spend",
	);
	out = replaceOnce(
		out,
		"\tconst task = { id: id, layer: layer.name, key: key, status: \"attaching\", cancelled: false, aborted: false, gen: generation, priority: !!(info && info.tier === 0), controller: controller, roots: null, revealQueued: false, revealDone: false };\n\ttasks.set(id, task);",
		"\tattachStartsTotal++;\n\tif (openingMotionBudget) motionAttachStarts++;\n\tconst task = { id: id, layer: layer.name, key: key, status: \"attaching\", startedAt: nowMs(), finishedAt: 0, cancelled: false, aborted: false, gen: generation, priority: !!(info && info.tier === 0), controller: controller, roots: null, revealQueued: false, revealDone: false };\n\ttasks.set(id, task);",
		"opening-r3 attach start count",
	);
	out = replaceOnce(
		out,
		"\t\tres.then(function (val) {\n\t\t\tif (task.cancelled || task.gen !== generation) return;\n\t\t\tif (tasks.get(id) !== task) return;",
		"\t\tres.then(function (val) {\n\t\t\tif (task.cancelled || task.gen !== generation) return;\n\t\t\tif (tasks.get(id) !== task) return;\n\t\t\ttask.finishedAt = nowMs();",
		"opening-r3 attach finish timing",
	);
	out = replaceOnce(
		out,
		"\t\t}, function (err) {\n\t\t\tif (task.cancelled || task.gen !== generation) return;\n\t\t\tif (tasks.get(id) !== task) return;",
		"\t\t}, function (err) {\n\t\t\tif (task.cancelled || task.gen !== generation) return;\n\t\t\tif (tasks.get(id) !== task) return;\n\t\t\ttask.finishedAt = nowMs();",
		"opening-r3 attach reject timing",
	);
	out = replaceOnce(
		out,
		"\t} else {\n\t\ttask.status = \"attached\";\n\t\taddAttached(layer.name, key);",
		"\t} else {\n\t\ttask.finishedAt = nowMs();\n\t\ttask.status = \"attached\";\n\t\taddAttached(layer.name, key);",
		"opening-r3 attach sync timing",
	);
	out = replaceOnce(
		out,
		"\t\tstartQueue: pendingCands.length, compileQueue: compileQueue.length, compileBusy: compileBusy,",
		"\t\tstartQueue: pendingCands.length, compileQueue: compileQueue.length, compileBusy: compileBusy,\n\t\tmotionPaused: false, motionBudget: openingMotionBudget, motionBudgetMs: openingMotionBudgetMs, attachStarts: attachStartsTotal, compileStarts: compileStartsTotal, attachCancelled: attachCancelledTotal, motionBlocks: motionGateBlocks, attachStartsWhilePaused: 0, compileStartsWhilePaused: 0, motionAttachStarts: motionAttachStarts, motionCompileStarts: motionCompileStarts,",
		"opening-r3 sectorLayerState counters",
	);
	out = replaceOnce(
		out,
		"function pumpStarts(cands, now) {\n\tconst gate = currentGate();",
		"function pumpStarts(cands, now) {\n\tconst gate = currentGate();",
		"opening-r3 pumpStarts anchor check",
	);
	out = replaceOnce(
		out,
		"\t\tif (!sectors.has(c.key) || !layers.has(c.layer.name)) continue;\n\t\tif (tasks.has(taskId(c.layer.name, c.key))) continue;\n\t\tconst t0 = nowMs();\n\t\tstartAttach(c.layer, c.key, c.sector, c);\n\t\tpumpWindowMs += Math.max(0.05, nowMs() - t0);\n\t\tpumpWindowStarts++;",
		"\t\tif (openingMotionBudget && !motionBudgetOk()) { motionGateBlocks++; break; }\n\t\tif (!sectors.has(c.key) || !layers.has(c.layer.name)) continue;\n\t\tif (tasks.has(taskId(c.layer.name, c.key))) continue;\n\t\tconst t0 = nowMs();\n\t\tstartAttach(c.layer, c.key, c.sector, c);\n\t\tconst __stMs = Math.max(0, nowMs() - t0);\n\t\tif (openingMotionBudget) motionBudgetSpend(__stMs);\n\t\tpumpWindowMs += Math.max(0.05, __stMs);\n\t\tpumpWindowStarts++;",
		"opening-r3 pumpStarts motion budget",
	);
	out = replaceOnce(
		out,
		"\t// detach with hysteresis beyond maxDistance + DETACH_MARGIN_M, keeping origin/destination/path\n\t// sectors attached for the duration of a flight or pose transition\n\tfor (const task of Array.from(tasks.values())) {",
		"\t// detach with hysteresis beyond maxDistance + DETACH_MARGIN_M, keeping origin/destination/path\n\t// sectors attached for the duration of a flight or pose transition (no detach while the\n\t// opening camera is moving)\n\tfor (const task of (openingMotionBudget ? [] : Array.from(tasks.values()))) {",
		"opening-r3 motion detach gate",
	);
	out = replaceOnce(
		out,
		"\t\t\tconst id = taskId(layer.name, sector.key);\n\t\t\tif (tasks.has(id)) continue;",
		"\t\t\tconst id = taskId(layer.name, sector.key);\n\t\t\tif (tasks.has(id)) continue;\n\t\t\tif (flightCtx && flightCtx.openingLayerSets && flightCtx.openingPlanRef) {\n\t\t\t\tconst __allowed = flightCtx.openingLayerSets.get(sector.key);\n\t\t\t\tif (!__allowed || !__allowed.has(layer.name)) continue;\n\t\t\t\t// ATLAS-OPENING-R3: before descent attach only the first segment's required pairs;\n\t\t\t\t// later segments prefetch from quiesce and while camera holds/moves.\n\t\t\t\tconst __preRollStill = !!(lastState && lastState.openingHold && lastState.openingHold.still);\n\t\t\t\t// ATLAS-OPENING-R3: while holding for motion only the first segment\'s pairs attach;\n\t\t\t\t// the reduced-motion still hold loads every plan pair before snapping.\n\t\t\t\tconst __preRollHold = !!(lastState && lastState.openingHold && lastState.openingHold.active && !lastState.openingHold.motion && !lastState.openingHold.quiescing && !__preRollStill);\n\t\t\t\tif (__preRollHold && flightCtx.openingFirstPairs && flightCtx.openingFirstPairs.size && !flightCtx.openingFirstPairs.has(layer.name + \":\" + sector.key)) continue;\n\t\t\t}",
		"opening-r3 opening plan layer restriction",
	);
	out = replaceOnce(
		out,
		"let inflight = 0;\nlet inflightPriority = 0;",
		"let inflight = 0;\nlet inflightPriority = 0;\nlet taskEpoch = 0; // ATLAS-PERF-R3: task status/add/delete revision for the rest cache",
		"perf-r3 sector task epoch decl",
	);
	out = replaceOnce(
		out,
		"\ttasks.set(id, task);\n\tconst taskCtx = {",
		"\ttasks.set(id, task);\n\ttaskEpoch++;\n\tconst taskCtx = {",
		"perf-r3 sector task epoch start",
	);
	out = replaceOnce(
		out,
		"\t\t\ttask.status = \"attached\";\n\t\t\taddAttached(layer.name, key);\n\t\t\tconst vi = currentViewInfo(key);\n\t\t\trecord(\"attach\"",
		"\t\t\ttask.status = \"attached\";\n\t\t\ttaskEpoch++;\n\t\t\taddAttached(layer.name, key);\n\t\t\tconst vi = currentViewInfo(key);\n\t\t\trecord(\"attach\"",
		"perf-r3 sector task epoch resolved",
	);
	out = replaceOnce(
		out,
		"\t\t\ttask.status = \"error\";\n\t\t\tconst msg = String((err && err.message) || err);",
		"\t\t\ttask.status = \"error\";\n\t\t\ttaskEpoch++;\n\t\t\tconst msg = String((err && err.message) || err);",
		"perf-r3 sector task epoch error",
	);
	out = replaceOnce(
		out,
		"\t\ttask.status = \"attached\";\n\t\taddAttached(layer.name, key);",
		"\t\ttask.status = \"attached\";\n\t\ttaskEpoch++;\n\t\taddAttached(layer.name, key);",
		"perf-r3 sector task epoch sync",
	);
	out = replaceOnce(
		out,
		"\tif (tasks.get(id) === task) tasks.delete(id);\n}",
		"\tif (tasks.get(id) === task) { tasks.delete(id); taskEpoch++; }\n}",
		"perf-r3 sector task epoch delete",
	);
	out = replaceOnce(
		out,
		"\tconst cam = lastCamera && lastCamera.position;\n\tif (!cam) return;\n\tensureFlightPoller();\n\tconst now = nowMs();",
		"\tconst cam = lastCamera && lastCamera.position;\n\tif (!cam) return;\n\tensureFlightPoller();\n\tconst now = nowMs();\n\tif (lastState && lastState.openingStillSuspended) return; /* ATLAS-OPENING-R3: reduced-motion snap holds new layer starts briefly so none stay attaching */\n\t// ATLAS-PERF-R3: at rest with nothing pending and an unchanged camera/sector/task set,\n\t// repeated render frames need no full layer re-scan (explicit attach/detach changes the set).\n\tconst __sig = cam.x + \"|\" + cam.y + \"|\" + cam.z + \"|\" + (lastCamera.fov || 0) + \"|\" + (lastCamera.aspect || 0) + \"|\" + (lastCamera.matrixWorld ? lastCamera.matrixWorld.elements[8].toFixed(4) + \",\" + lastCamera.matrixWorld.elements[9].toFixed(4) + \",\" + lastCamera.matrixWorld.elements[10].toFixed(4) : \"\") + \"|\" + sectors.size + \"|\" + tasks.size + \"|\" + taskEpoch + \"|\" + generation;\n\tif (!flightCtx && !openingMotionBudget && !pendingCands.length && !compileBusy && !inflight && !releaseQueue.length && !activeReveals.length && lastState && __sig === lastUpdateSig && now - lastUpdateAt < 60000) return;\n\tlastUpdateSig = __sig; lastUpdateAt = now;",
		"perf-r3 updateSectorLayers rest cache",
	);
	out = replaceOnce(
		out,
		"export function sectorLayerRevealStatus(key) {",
		"export function setSectorLayerMotionBudget(active, budgetMs) {\n\topeningMotionBudget = !!active;\n\tconst b = Number(budgetMs);\n\tif (Number.isFinite(b) && b > 0) openingMotionBudgetMs = b;\n\tmotionBudgetWindow = -1; motionBudgetSpent = 0;\n\tif (!openingMotionBudget) {\n\t\ttry { pumpCompileQueue(); } catch (_) {}\n\t\tif (lastCamera && lastState) {\n\t\t\tconst __cam = lastCamera, __st = lastState;\n\t\t\tsetTimeout(function () { if (!openingMotionBudget && __cam && __st) { try { updateSectorLayers(__cam, __st); } catch (_) {} } }, 0);\n\t\t}\n\t}\n\treturn openingMotionBudget;\n}\nexport function setSectorLayerMotionPaused(paused) {\n\t// Compatibility alias: opening r3 no longer pauses all motion work; it paces it inside the budget.\n\treturn setSectorLayerMotionBudget(!!paused, openingMotionBudgetMs);\n}\nexport function sectorLayerPathReady(required) {\n\tconst list = Array.isArray(required) ? required : [];\n\tlet total = 0, attached = 0, warmed = 0, missingAttach = 0, missingWarm = 0, pendingReveal = 0, missingSectors = 0;\n\tconst missing = [];\n\t// Path readiness counts only this segment's required layer pairs; extra layers that\n\t// are prefetching for later segments on the same sector never block a segment.\n\tconst pairKey = function (layerName, key) { return layerName + \":\" + key; };\n\tconst pendingPair = new Set();\n\tfor (const task of tasks.values()) if (task && task.status === \"attaching\") pendingPair.add(pairKey(task.layer, task.key));\n\tfor (let i = 0; i < releaseQueue.length; i++) { const e = releaseQueue[i]; if (e && e.sector) pendingPair.add(pairKey(e.task ? e.task.layer : \"*\", e.sector.key)); }\n\thiddenRoots.forEach(function (rec) { if (rec && !rec.released && !rec.finished) pendingPair.add(pairKey(rec.layer || \"*\", rec.key)); });\n\tfor (let i = 0; i < activeReveals.length; i++) { const rec = activeReveals[i]; if (rec && !rec.finished) pendingPair.add(pairKey(rec.layer || \"*\", rec.key)); }\n\tfor (const entry of list) {\n\t\tif (!entry || !entry.key) continue;\n\t\tconst rec = sectors.get(entry.key);\n\t\tif (!rec || !rec.group) missingSectors++;\n\t\tlet entryPending = false;\n\t\tfor (const layerName of (entry.layers || [])) {\n\t\t\ttotal++;\n\t\t\tconst task = tasks.get(taskId(layerName, entry.key));\n\t\t\tif (!task || task.status !== \"attached\") { missingAttach++; if (missing.length < 24) missing.push(layerName + \":\" + entry.key); continue; }\n\t\t\tattached++;\n\t\t\tif (task.warmPending) { missingWarm++; if (missing.length < 24) missing.push(\"warm:\" + layerName + \":\" + entry.key); continue; }\n\t\t\twarmed++;\n\t\t\tif (pendingPair.has(pairKey(layerName, entry.key))) entryPending = true;\n\t\t}\n\t\tif (entryPending) pendingReveal++;\n\t}\n\treturn { ready: missingSectors === 0 && total === warmed && pendingReveal === 0 && missingAttach === 0 && missingWarm === 0, total: total, attached: attached, warmed: warmed, missingAttach: missingAttach, missingWarm: missingWarm, pendingReveal: pendingReveal, missingSectors: missingSectors, missing: missing };\n}\nexport function sectorLayerTaskTimings() {\n\tconst out = {};\n\tfor (const task of tasks.values()) {\n\t\tif (!task || task.startedAt == null) continue;\n\t\tconst endAt = task.finishedAt || (task.status === \"attaching\" ? nowMs() : task.finishedAt || 0);\n\t\tout[task.layer + \":\" + task.key] = { layer: task.layer, key: task.key, status: task.status, startedAt: task.startedAt, finishedAt: task.finishedAt || 0, ms: Math.max(0, endAt - task.startedAt), warmPending: !!task.warmPending };\n\t}\n\treturn out;\n}\nexport function sectorLayerRevealStatus(key) {",
		"opening-r3 path readiness + motion budget + task timings",
	);
	out = replaceOnce(
		out,
		"\t\t\tlet destEligible = false, destD = Infinity;\n\t\t\tif (flightCtx && destKeys && destKeys.has(sector.key)) {\n\t\t\t\tdestD = destDistByKey.has(sector.key) ? destDistByKey.get(sector.key) : Infinity;\n\t\t\t\tdestEligible = !Number.isFinite(maxD) || destD <= maxD;\n\t\t\t}",
		"\t\t\tlet destEligible = false, destD = Infinity;\n\t\t\tif (flightCtx && destKeys && destKeys.has(sector.key)) {\n\t\t\t\tdestD = destDistByKey.has(sector.key) ? destDistByKey.get(sector.key) : Infinity;\n\t\t\t\tconst __planLayers = flightCtx.openingLayerSets ? flightCtx.openingLayerSets.get(sector.key) : null;\n\t\t\t\tdestEligible = __planLayers ? __planLayers.has(layer.name) : (!Number.isFinite(maxD) || destD <= maxD);\n\t\t\t}",
		"opening-r3 opening plan layer eligibility",
	);
	// ATLAS-OPENING-R3: on a very slow display cadence, release reveal waves due in this frame
	// back-to-back (bounded by the upload budget) instead of one wave per multi-second frame.
	out = replaceOnce(
		out,
		"\t\t\tif (releasedHere > 0) { nextWaveAt = now + REVEAL_WAVE_MS; break; }",
		"\t\t\tif (releasedHere > 0) {\n\t\t\t\tnextWaveAt = now + REVEAL_WAVE_MS;\n\t\t\t\tif (!(lastState && lastState.openingSlowFrame) || (lastState.openingHold && lastState.openingHold.motion)) break;\n\t\t\t\tnextWaveAt = now;\n\t\t\t\tcontinue;\n\t\t\t}",
		"opening-r3 slow cadence reveal wave catch-up",
	);
	out = replaceOnce(
		out,
		"\t\tif (!bypassBudget && (pumpWindowStarts >= MAX_STARTS_PER_PUMP || (pumpWindowStarts > 0 && pumpWindowMs >= WORK_BUDGET_MS))) break;",
		"\t\t// ATLAS-OPENING-R3: on a very slow display cadence before the descent (software rasterizer),\n\t\t// start all queued candidates per pump instead of two per multi-second frame; holds, moves\n\t\t// with the motion budget, and real 60 fps keep the normal pump window.\n\t\tconst __slowHeld = !!(lastState && lastState.openingSlowFrame && !openingMotionBudget && !(lastState.openingHold && lastState.openingHold.motion));\n\t\tif (!bypassBudget && !__slowHeld && (pumpWindowStarts >= MAX_STARTS_PER_PUMP || (pumpWindowStarts > 0 && pumpWindowMs >= WORK_BUDGET_MS))) break;",
		"opening-r3 slow cadence start pump catch-up",
	);
	out = replaceOnce(
		out,
		"\tif (typeof requestAnimationFrame === \"function\") pumpRaf = requestAnimationFrame(fire);\n\tif (typeof setTimeout === \"function\") pumpTimer = setTimeout(fire, PUMP_FALLBACK_MS);",
		"\t// ATLAS-OPENING-R3: very slow display cadence before the descent drains queued starts via timers.\n\tconst __slowHeldPump = !!(lastState && lastState.openingSlowFrame && !openingMotionBudget && !(lastState.openingHold && lastState.openingHold.motion));\n\tif (typeof requestAnimationFrame === \"function\" && !__slowHeldPump) pumpRaf = requestAnimationFrame(fire);\n\tif (typeof setTimeout === \"function\") pumpTimer = setTimeout(fire, __slowHeldPump ? 0 : PUMP_FALLBACK_MS);",
		"opening-r3 slow cadence pump turn catch-up",
	);
	out = replaceOnce(
		out,
		"function beginRootReveal(rec, now, reduced) {\n\tif (!rec || !rec.obj) return;\n\thiddenRoots.delete(rec);",
		"function beginRootReveal(rec, now, reduced) {\n\tif (!rec || !rec.obj) return;\n\t// ATLAS-OPENING-R3: on a very slow display cadence before the descent, place roots at\n\t// their final height immediately; real 60 fps keeps the animated rise.\n\tif (lastState && lastState.openingSlowFrame && !(lastState.openingHold && lastState.openingHold.motion)) reduced = true;\n\thiddenRoots.delete(rec);",
		"opening-r3 slow cadence reveal root instant",
	);
	out = replaceOnce(
		out,
		"\t\t\t\t\tconst cost = rec.bytes || 0;\n\t\t\t\t\tif (uploadedRootsInBucket > 0 && cost > uploadBudget) { budgetHit = true; break; }",
		"\t\t\t\t\tconst cost = rec.bytes || 0;\n\t\t\t\t\t// ATLAS-OPENING-R3: slow held pre-roll drains reveal waves without the upload budget.\n\t\t\t\t\tif (!(lastState && lastState.openingSlowFrame && !(lastState.openingHold && lastState.openingHold.motion)) && uploadedRootsInBucket > 0 && cost > uploadBudget) { budgetHit = true; break; }",
		"opening-r3 slow cadence reveal upload budget bypass",
	);
	out = replaceOnce(
		out,
		"\tif (activeReveals.length) {\n\t\tconst reduced = prefersReducedMotion() || !revealAnimate;",
		"\tif (activeReveals.length) {\n\t\tconst reduced = prefersReducedMotion() || !revealAnimate || !!(lastState && lastState.openingSlowFrame && !(lastState.openingHold && lastState.openingHold.motion));",
		"opening-r3 slow cadence active reveal finish",
	);
	out = replaceOnce(
		out,
		"\tlastViewSettled = computeViewSettled();\n\tpumpReveals(nowMs());",
		"\tif (!flightCtx && !openingMotionBudget) lastViewSettled = computeViewSettled(); /* ATLAS-PERF-R3: motion frames skip the all-sector settled scan */\n\tpumpReveals(nowMs());",
		"perf-r3 updateSectorLayers motion viewSettled skip",
	);	out = replaceOnce(
		out,
		"export function sectorLayerRevealStatus(key) {",
		`export function cancelSectorLayerAttaches(reason) {
	const why = reason || "cancel";
	let cancelled = 0;
	for (const task of Array.from(tasks.values())) {
		if (task && task.status === "attaching") { detachTask(task, why); cancelled++; }
	}
	pendingCands = [];
	compileQueue = [];
	for (let i = releaseQueue.length - 1; i >= 0; i--) { const e = releaseQueue[i]; if (e && e.task) cancelTaskReveal(e.task); }
	releaseQueue = [];
	hiddenRoots.forEach(function (rec) {
		if (!rec || !rec.obj) return;
		rec.released = true; rec.finished = true; rec.hidden = false;
		try { rec.obj.visible = rec.origVisible || rec.layerVisible; } catch (_) {}
		applyRootY(rec, rec.baseY);
	});
	hiddenRoots = new Set();
	activeReveals = [];
	motionBudgetWindow = -1; motionBudgetSpent = 0;
	taskEpoch++;
	record("attach-cancel", "*", "*", { reason: why, cancelled: cancelled });
	return cancelled;
}
export function sectorLayerRevealStatus(key) {`,
		"opening-r3 cancel layer attaches export",
	);
	out = replaceOnce(
		out,
		"\t\t\tconst inView = planes ? boxInFrustum(planes, b[0], -5, b[1], b[2], 80, b[3]) : true;\n\t\t\tlet tier = 3;\n\t\t\tif (destEligible) tier = 0;\n\t\t\telse if (currentEligible && inView) tier = 1;\n\t\t\telse if (pathEligible) tier = 2;\n\t\t\tconst rankDist = tier === 0 ? destD : tier === 2 ? pathD : d;",
		"\t\t\t// ATLAS-OPENING-R3: while holding, candidate layer attaches follow the plan's screen\n\t\t\t// importance order (descent target and frame centre first, edges/far side last).\n\t\t\tconst __holdRank = (flightCtx && flightCtx.openingHoldRank && lastState && lastState.openingHold && lastState.openingHold.active && !lastState.openingHold.motion && !lastState.openingHold.quiescing) ? flightCtx.openingHoldRank : null;\n\t\t\tconst inView = planes ? boxInFrustum(planes, b[0], -5, b[1], b[2], 80, b[3]) : true;\n\t\t\tlet tier = 3;\n\t\t\tif (destEligible) tier = 0;\n\t\t\telse if (currentEligible && inView) tier = 1;\n\t\t\telse if (pathEligible) tier = 2;\n\t\t\tconst rankDist = (tier === 0 && __holdRank && __holdRank.has(sector.key)) ? __holdRank.get(sector.key) : (tier === 0 ? destD : tier === 2 ? pathD : d);",
		"opening-r3 hold screen importance candidate order",
	);
	return out;
}

const OPENING_R3_NATIVE = String.raw`
// ATLAS-OPENING-R3 helpers: opening pre-roll hold, path-segment plan, motion work budget,
// timing-curve stretch, hold wire/build/pacing breakdown.
const OPENING_QUIESCE_FRAMES = 2;
const OPENING_QUIESCE_MAX_MS = 6000;
const OPENING_MOTION_WORK_BUDGET_MS = 4;
const OPENING_TIME_STRETCH_MIN = 0.05;
const OPENING_STRETCH_RAMP_MS = 180;
function openingHoldActive() { return !!(state.openingHold && state.openingHold.active); }
function openingMotionActive() { return !!(state.openingHold && state.openingHold.motion); }
function openingStrictMotionGate() { return !!(state.openingHold && (state.openingHold.quiescing || state.openingHold.motion)); }
function openingHeldRise() { return !!(state.openingHold && state.openingHold.active && !state.openingHold.quiescing && !state.openingHold.motion && revealAnimationAllowed()); }
function openingStillMode() { return !!(REDUCED_MOTION || (state.power && (state.power.lowPower || state.power.saveData))); }
function openingMarkFirstFrame(t) {
	const hold = state.openingHold;
	if (!hold || !hold.active || hold.firstRenderedAt != null) return false;
	let at = Number.isFinite(Number(t)) ? Number(t) : now();
	const ctl = state.openingCtl;
	if (ctl && typeof ctl.markFirstFrame === "function") {
		try {
			const r = ctl.markFirstFrame(at);
			if (r && r.active === false) return false;
			if (r && r.marked === false) return false;
			if (r && Number.isFinite(Number(r.holdStartedAt))) at = Number(r.holdStartedAt);
		} catch (_) {}
	}
	hold.firstRenderedAt = at;
	hold.startedAt = at;
	state.metrics.openingFirstFrameAt = Math.round(at);
	ev("opening-first-frame", { tMs: Math.round(at), capS: hold.capS || 0 });
	try { openingScheduleCapCheck(); } catch (_) {}
	return true;
}
function openingClearCapTimer(hold) {
	const h = hold || state.openingHold;
	if (h && h.capTimer) { try { clearTimeout(h.capTimer); } catch (_) {} h.capTimer = 0; }
}
function openingScheduleCapCheck() {
	const hold = state.openingHold;
	if (!hold || !hold.active || hold.motion || hold.capTimer) return;
	const capS = Number(hold.capS) || 0;
	if (!(capS > 0)) return;
	const tickCap = function () {
		hold.capTimer = 0;
		if (state.openingHold !== hold || !hold.active || hold.motion || hold.quiescing) return;
		const ctl = state.openingCtl;
		if (!ctl || !ctl.isActive()) return;
		let st = null;
		try { st = ctl.getState(now(), state.hidden); } catch (_) {}
		if (!st || !st.preRoll) return;
		if (state.hidden) { hold.capTimer = setTimeout(tickCap, 250); return; }
		const cap = Number(hold.capS) || capS;
		const elapsed = Number(st.preRollElapsedS) || 0;
		if (elapsed + 1e-6 >= cap) {
			try { updateOpening(now()); } catch (_) {}
			try { if (hold.active && (hold.motion || !ctl.isActive()) && typeof requestRender === "function") requestRender(); } catch (_) {}
			return;
		}
		const remaining = Math.max(25, Math.min(2000, (cap - elapsed) * 1000 + 5));
		try { hold.capTimer = setTimeout(tickCap, remaining); } catch (_) { hold.capTimer = 0; }
	};
	try { hold.capTimer = setTimeout(tickCap, Math.max(25, capS * 1000 + 5)); } catch (_) { hold.capTimer = 0; }
}
function openingFrameGateMs() { return state.profile === "phone" ? 45 : 14; }
function openingAspect() {
	const c = state.view && state.view.canvas;
	const w = (c && c.clientWidth) || window.innerWidth || 1440;
	const h = (c && c.clientHeight) || window.innerHeight || 900;
	return w / Math.max(1, h);
}
function openingFrustumHit(pose, b, aspect) {
	if (!pose || !b) return false;
	const x = pose.x, y = pose.y, z = pose.z;
	if (x >= b[0] && x <= b[2] && z >= b[1] && z <= b[3]) return true;
	const h = pose.headingDeg * Math.PI / 180, p = pose.pitchDeg * Math.PI / 180;
	const cp = Math.cos(p);
	const fx = Math.sin(h) * cp, fy = Math.sin(p), fz = -Math.cos(h) * cp;
	const rx = Math.cos(h), ry = 0, rz = Math.sin(h);
	const ux = -Math.sin(h) * Math.sin(p), uy = cp, uz = Math.cos(h) * Math.sin(p);
	const tv = Math.tan(FOV_DEG * Math.PI / 360) * 1.04;
	const th = tv * aspect * 1.04;
	const xs = [b[0], b[2]], ys = [-5, 120], zs = [b[1], b[3]];
	for (let ix = 0; ix < 2; ix++) for (let iz = 0; iz < 2; iz++) for (let iy = 0; iy < 3; iy++) {
		const dx = xs[ix] - x, dy = ys[iy] - y, dz = zs[iz] - z;
		const f = dx * fx + dy * fy + dz * fz;
		if (f <= 1) continue;
		const r = dx * rx + dy * ry + dz * rz, u = dx * ux + dy * uy + dz * uz;
		if (Math.abs(r) <= f * th && Math.abs(u) <= f * tv) return true;
	}
	const cx = (b[0] + b[2]) * 0.5, cy = 40, cz = (b[1] + b[3]) * 0.5;
	const dx = cx - x, dy = cy - y, dz = cz - z;
	const f = dx * fx + dy * fy + dz * fz;
	if (f > 1) {
		const r = dx * rx + dy * ry + dz * rz, u = dx * ux + dy * uy + dz * uz;
		if (Math.abs(r) <= f * th && Math.abs(u) <= f * tv) return true;
	}
	return false;
}
function openingRectDist(b, x, z) {
	const dx = x < b[0] ? b[0] - x : x > b[2] ? x - b[2] : 0;
	const dz = z < b[1] ? b[1] - z : z > b[3] ? z - b[3] : 0;
	return Math.hypot(dx, dz);
}
function openingShotSegments(shot) {
	const list = Array.isArray(shot && shot.stops) ? shot.stops : [];
	const bounds = [0];
	for (const st of list) {
		const t = Number(st && st.startS);
		if (Number.isFinite(t) && t > bounds[bounds.length - 1] + 0.001 && t < shot.durationS - 0.0001) bounds.push(t);
	}
	bounds.push(shot.durationS);
	const segs = [];
	for (let i = 0; i + 1 < bounds.length; i++) segs.push({ index: i, startS: bounds[i], endS: bounds[i + 1] });
	return segs;
}
function openingSegmentPoses(shot, seg) {
	const count = Math.max(1, Math.ceil((seg.endS - seg.startS) / 0.1));
	const poses = [];
	for (let i = 0; i <= count; i++) {
		const t = seg.startS + (seg.endS - seg.startS) * (i / count);
		const p = shot.at(t);
		poses.push({ t: t, x: p.x, y: p.y, z: p.z, headingDeg: p.headingDeg, pitchDeg: p.pitchDeg });
	}
	return poses;
}
function computeOpeningPathPlan(shot) {
	const aspect = openingAspect();
	const p0 = shot.at(0);
	const __groundOf = function (p) {
		const hh = p.headingDeg * Math.PI / 180, pp = p.pitchDeg * Math.PI / 180;
		const dd = p.y / Math.tan(-pp);
		return { x: p.x + Math.sin(hh) * dd, z: p.z - Math.cos(hh) * dd };
	};
	const __framePoint = __groundOf(p0);
	const __restPoint = __groundOf(shot.at(shot.durationS));
	const __segDefs = openingShotSegments(shot);
	const __firstEndPoint = __segDefs.length ? __groundOf(shot.at(__segDefs[0].endS)) : __restPoint;
	const __h0 = p0.headingDeg * Math.PI / 180, __pitch0 = p0.pitchDeg * Math.PI / 180;
	const __cp = Math.cos(__pitch0), __sp = Math.sin(__pitch0), __ch = Math.cos(__h0), __sh = Math.sin(__h0);
	const __fx = __sh * __cp, __fy = __sp, __fz = -__ch * __cp, __rx = __ch, __rz = __sh;
	const __tanH = Math.tan(FOV_DEG * Math.PI / 360) * aspect;
	const __screenScore = function (s) {
		const b = s.bounds;
		const dFrame = openingRectDist(b, __framePoint.x, __framePoint.z);
		const dTarget = Math.min(openingRectDist(b, __restPoint.x, __restPoint.z), openingRectDist(b, __firstEndPoint.x, __firstEndPoint.z));
		const dCam = openingRectDist(b, p0.x, p0.z);
		const cx = (b[0] + b[2]) * 0.5, cz = (b[1] + b[3]) * 0.5;
		const dx = cx - p0.x, dy = 30 - p0.y, dz = cz - p0.z;
		const forward = dx * __fx + dy * __fy + dz * __fz;
		const lateral = Math.abs(dx * __rx + dz * __rz);
		const off = forward > 1 ? Math.min(2, lateral / (forward * __tanH)) : 2;
		// ATLAS-OPENING-R3: while holding, the descent target and the centre of the held frame load
		// first; screen edges (off-axis) and the far side (camera distance) load last.
		return Math.round((Math.min(dFrame, dTarget) + dCam * 0.22 + off * 650) * 100) / 100;
	};
	let md = {};
	try { const sl = _atlasSectorLayerState(); if (sl && sl.maxDistance) md = sl.maxDistance; } catch (_) {}
	const layerNames = Object.keys(md);
	const sectors = state.manifest && state.manifest.sectors ? Object.values(state.manifest.sectors) : [];
	const segDefs = __segDefs;
	const union = new Map();
	const segments = [];
	let posesTotal = 0;
	for (const def of segDefs) {
		const poses = openingSegmentPoses(shot, def);
		posesTotal += poses.length;
		const required = [];
		let baseBytes = 0, layerPairs = 0;
		const firstByKey = new Map();
		for (const s of sectors) {
			if (!s || !s.bounds) continue;
			let firstT = Infinity;
			for (let i = 0; i < poses.length; i++) {
				if (openingFrustumHit(poses[i], s.bounds, aspect)) { firstT = poses[i].t; break; }
			}
			if (!Number.isFinite(firstT)) continue;
			let minD = Infinity;
			for (let i = 0; i < poses.length; i++) {
				const d = openingRectDist(s.bounds, poses[i].x, poses[i].z);
				if (d < minD) minD = d;
				if (d === 0) break;
			}
			const layers = [];
			for (const name of layerNames) {
				const raw = md[name];
				const maxD = raw == null ? Infinity : Number(raw);
				if (name === "coast" || name === "ruins") {
					// coast/ruins count at far LOD (their registered far distance) unless close;
					// their own layer draws the near/far switch when the path comes close.
					if (!Number.isFinite(maxD) || minD <= maxD + 1e-6) layers.push(name);
				} else if (!Number.isFinite(maxD) || minD <= maxD + 1e-6) layers.push(name);
			}
			const entry = { key: s.key, layers: layers, minD: Math.round(minD), arrivalS: Math.round(firstT * 1000) / 1000, baseBytes: Number(s.bytes) || 0 };
			if (def.index === 0) entry.screenScore = __screenScore(s);
			required.push(entry);
			baseBytes += entry.baseBytes;
			layerPairs += layers.length;
			firstByKey.set(s.key, entry);
			let u = union.get(s.key);
			if (!u) { u = { key: s.key, layers: new Set(), arrivalS: firstT, minD: minD, baseBytes: entry.baseBytes, segments: [] }; union.set(s.key, u); }
			for (const L of layers) u.layers.add(L);
			if (firstT < u.arrivalS) u.arrivalS = firstT;
			if (minD < u.minD) u.minD = minD;
			u.segments.push(def.index);
		}
		required.sort(function (a, b) { return a.arrivalS !== b.arrivalS ? a.arrivalS - b.arrivalS : a.minD !== b.minD ? a.minD - b.minD : (a.key < b.key ? -1 : a.key > b.key ? 1 : 0); });
		const keys = required.map(function (e) { return e.key; });
		segments.push({ index: def.index, startS: def.startS, endS: def.endS, arrivalS: def.endS, required: required, keys: keys, keySet: new Set(keys), baseBytes: baseBytes, layerPairs: layerPairs, posesCount: poses.length });
	}
	const unionList = [];
	for (const u of union.values()) {
		unionList.push({ key: u.key, layers: Array.from(u.layers), minD: Math.round(u.minD), arrivalS: Math.round(u.arrivalS * 1000) / 1000, baseBytes: u.baseBytes, segments: u.segments });
	}
	unionList.sort(function (a, b) { return a.arrivalS !== b.arrivalS ? a.arrivalS - b.arrivalS : a.minD !== b.minD ? a.minD - b.minD : (a.key < b.key ? -1 : a.key > b.key ? 1 : 0); });
	const keys = unionList.map(function (e) { return e.key; });
	const arrivalByKey = new Map();
	for (const e of unionList) arrivalByKey.set(e.key, e.arrivalS);
	const first = segments[0] || null;
	const holdOrder = first && first.required ? first.required.slice().sort(function (a, b) {
		const sa = a && Number.isFinite(a.screenScore) ? a.screenScore : Infinity;
		const sb = b && Number.isFinite(b.screenScore) ? b.screenScore : Infinity;
		if (sa !== sb) return sa - sb;
		return a.arrivalS !== b.arrivalS ? a.arrivalS - b.arrivalS : a.minD !== b.minD ? a.minD - b.minD : (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
	}).map(function (e) { return e.key; }) : [];
	if (first) first.holdOrder = holdOrder;
	const holdScores = new Map();
	if (first) for (const e of (first.required || [])) if (e && e.key && Number.isFinite(e.screenScore)) holdScores.set(e.key, e.screenScore);
	const layerPairsTotal = unionList.reduce(function (n, e) { return n + (e.layers ? e.layers.length : 0); }, 0);
	return {
		keys: keys, keySet: new Set(keys), required: unionList, arrivalByKey: arrivalByKey, segments: segments, first: first, holdOrder: holdOrder, holdScores: holdScores,
		layerNames: layerNames, posesCount: posesTotal, aspect: aspect, createdAt: Math.round(now()),
		baseBytesTotal: unionList.reduce(function (n, e) { return n + (e.baseBytes || 0); }, 0),
		layerPairsTotal: layerPairsTotal,
		firstBaseBytes: first ? first.baseBytes : 0, firstLayerPairs: first ? first.layerPairs : 0,
		pose0: p0 ? { x: Math.round(p0.x * 100) / 100, y: Math.round(p0.y * 100) / 100, z: Math.round(p0.z * 100) / 100, h: Math.round(p0.headingDeg * 100) / 100, p: Math.round(p0.pitchDeg * 100) / 100 } : null,
	};
}
function openingSegmentReady(index) {
	const plan = state.openingPlan;
	const idx = index || 0;
	const seg = plan && plan.segments ? plan.segments[idx] : null;
	if (!seg || !seg.keys || !seg.keys.length) return { ready: true, index: idx, startS: seg ? seg.startS : 0, endS: seg ? seg.endS : 0, baseReady: 0, baseTotal: 0, layerReady: true, layerWarmed: 0, layerTotal: 0, missingBase: [], missingLayers: [] };
	let baseReady = 0;
	const missingBase = [];
	for (const key of seg.keys) {
		const sec = state.sectionStates && state.sectionStates.get(key);
		if (sec && sec.group && sec.status === "active") baseReady++;
		else if (missingBase.length < 12) missingBase.push(key + ":" + (sec ? sec.status : "none"));
	}
	let layerState = { ready: true, total: 0, warmed: 0, missing: [] };
	try { if (typeof _atlasSectorLayerPathReady === "function") layerState = _atlasSectorLayerPathReady(seg.required); } catch (_) {}
	return {
		ready: baseReady === seg.keys.length && !!layerState.ready,
		index: seg.index, startS: seg.startS, endS: seg.endS,
		baseReady: baseReady, baseTotal: seg.keys.length,
		layerReady: !!layerState.ready, layerWarmed: layerState.warmed || 0, layerTotal: layerState.total || 0,
		baseAttached: layerState && layerState.attached ? layerState.attached : 0,
		missingBase: missingBase, missingLayers: layerState.missing || [],
	};
}
function openingPathReady() { return openingSegmentReady(0); }
function openingSegmentAtElapsed(plan, elapsedS) {
	if (!plan || !plan.segments || !plan.segments.length) return null;
	for (const seg of plan.segments) if (elapsedS < seg.endS - 1e-4) return seg;
	return plan.segments[plan.segments.length - 1];
}
function openingStillReady() {
	if (!state.sectionStates || !state.sectionStates.size) return false;
	let settled = 0;
	for (const sec of state.sectionStates.values()) { if (sec && sec.group && sec.status === "active") settled++; }
	let rp = null, sl = null, planReady = false;
	try { rp = getRevealProgress(); } catch (_) {}
	try { sl = typeof _atlasSectorLayerState === "function" ? _atlasSectorLayerState() : null; } catch (_) {}
	try {
		if (state.openingPlan && Array.isArray(state.openingPlan.required) && typeof _atlasSectorLayerPathReady === "function") {
			const pr = _atlasSectorLayerPathReady(state.openingPlan.required);
			planReady = !!(pr && pr.ready);
		}
	} catch (_) {}
	// ATLAS-OPENING-R3: reduced-motion still waits for reveal.complete over the whole plan:
	// all sectors active, every plan layer pair attached and warmed, and no queued, attaching,
	// compiling or revealing layer work left.
	const pendingWork = sl ? ((sl.startQueue || 0) + (sl.compileQueue || 0) + (sl.attaching ? sl.attaching.length : 0) + (sl.revealHidden || 0) + (sl.revealQueued || 0) + (sl.revealing || 0) + (sl.inflight || 0) + (sl.compileBusy ? 1 : 0)) : 1;
	const complete = !!(rp && rp.complete && rp.layersPending === 0 && pendingWork === 0 && planReady);
	return settled === state.sectionStates.size && complete;
}
function openingFrameWorkOk() {
	const rec = state.openingRecentFrames || [];
	if (rec.length < 2) return false;
	const limit = openingFrameGateMs();
	const n = Math.min(3, rec.length);
	for (let i = rec.length - n; i < rec.length; i++) if (rec[i].outsideMs > limit) return false;
	return true;
}
function openingQuiesceHardDrained() {
	if (!state.view || state.viewBuilding) return false;
	return true;
}
function openingQuiesceDrained() {
	return openingQuiesceHardDrained() && openingFrameWorkOk();
}
function openingRecordFrameWork(tickStart, tickEnd, rafNow) {
	if (state.openingHold && state.openingHold.active && state.openingHold.firstRenderedAt == null && typeof openingMarkFirstFrame === "function") { try { openingMarkFirstFrame(tickEnd); } catch (_) {} }
	const renderMs = Number(state.lastRenderDurationMs) || 0;
	const outsideMs = Math.max(0, (tickEnd - tickStart) - renderMs);
	const prevRaf = state.openingRafLast;
	state.openingRafLast = typeof rafNow === "number" ? rafNow : tickEnd;
	const rafGapMs = (typeof rafNow === "number" && typeof prevRaf === "number") ? Math.max(0, rafNow - prevRaf) : null;
	// ATLAS-OPENING-R3: a very slow display cadence (software rasterizer / starved compositor)
	// cannot animate per-frame reveals; catch up to the settled composition instead of hiding
	// geography behind a minutes-long per-frame rise. Real 60 fps frames keep animated pacing.
	if (rafGapMs != null && rafGapMs > 250) state.openingSlowFrame = true;
	if (openingMotionActive()) state.openingMotionFrameIndex = (state.openingMotionFrameIndex | 0) + 1;
	const rec = state.openingRecentFrames || (state.openingRecentFrames = []);
	rec.push({ outsideMs: outsideMs, renderMs: renderMs, rafGapMs: rafGapMs, at: tickEnd });
	if (rec.length > 16) rec.shift();
	if (openingMotionActive()) {
		const perf = state.openingMotionPerf || (state.openingMotionPerf = { frames: [], startedAt: 0, endedAt: 0, maxOutsideMs: 0, maxRafGapMs: 0, starts: { build: 0, attach: 0, warm: 0, compile: 0 }, blocks: { build: 0, attach: 0, warm: 0, compile: 0 } });
		const __pf = state.pose ? { x: Math.round(state.pose.x * 10) / 10, y: Math.round(state.pose.y * 10) / 10, z: Math.round(state.pose.z * 10) / 10, h: Math.round(state.pose.headingDeg * 100) / 100, p: Math.round(state.pose.pitchDeg * 100) / 100 } : null;
		const __scale = state.openingStretch && state.openingStretch.scale != null ? Math.round(state.openingStretch.scale * 100) / 100 : 1;
		perf.frames.push({ t: Math.round(tickStart * 10) / 10, outsideMs: Math.round(outsideMs * 100) / 100, renderMs: Math.round(renderMs * 100) / 100, rafGapMs: rafGapMs != null ? Math.round(rafGapMs * 10) / 10 : null, altM: __pf ? __pf.y : null, x: __pf ? __pf.x : null, z: __pf ? __pf.z : null, h: __pf ? __pf.h : null, p: __pf ? __pf.p : null, scale: __scale });
		perf.maxOutsideMs = Math.max(perf.maxOutsideMs, outsideMs);
		if (rafGapMs != null) perf.maxRafGapMs = Math.max(perf.maxRafGapMs, rafGapMs);
		state.metrics.openingMotionFrames = perf.frames.length;
		state.metrics.openingMotionMaxOutsideMs = Math.round(perf.maxOutsideMs * 100) / 100;
		state.metrics.openingMotionMaxRafGapMs = Math.round(perf.maxRafGapMs * 10) / 10;
	}
}
function updateOpeningProgressLineText() {
	const el = $("#openingProgress");
	if (!el) return;
	let p = null;
	try { p = getRevealProgress(); } catch (_) {}
	const total = p && p.total ? p.total : (state.sectionStates ? state.sectionStates.size : 0);
	const done = p ? Math.max(0, Math.min(total, p.revealed || 0)) : 0;
	const text = state.language === "es"
		? ("Construyendo Tulum \u00b7 " + done + " de " + total)
		: ("Building Tulum \u00b7 " + done + " of " + total);
	if (el.textContent !== text) el.textContent = text;
	el.dataset.revealed = String(done);
	el.dataset.total = String(total);
	el.dataset.lang = state.language;
}
function showOpeningProgress() {
	const el = $("#openingProgress");
	if (!el) return;
	state.openingProgressVisible = true;
	el.classList.add("show");
	el.classList.remove("leaving");
	el.setAttribute("aria-hidden", "false");
	updateOpeningProgressLineText();
}
function hideOpeningProgress(reason) {
	const el = $("#openingProgress");
	if (!el) { state.openingProgressVisible = false; return; }
	state.openingProgressVisible = false;
	el.classList.remove("show");
	el.setAttribute("aria-hidden", "true");
	if (reason) el.dataset.hiddenReason = String(reason);
}
function prioritizeOpeningLoadOrder(plan, pose) {
	if (!plan || !state.loadOrder || !state.loadOrder.length || !state.sectionStates) return;
	const keys = plan.keySet || new Set(plan.keys || []);
	const arrival = plan.arrivalByKey || new Map();
	const arrivalOf = function (key) { if (arrival && typeof arrival.get === "function" && arrival.has(key)) return arrival.get(key); return Infinity; };
	const firstSet = plan.first && plan.first.keySet ? plan.first.keySet : null;
	const coreKeys = [], firstPathKeys = [], pathKeys = [], restKeys = [];
	for (const key of state.loadOrder) {
		const s = state.sectionStates.get(key);
		if (firstSet && firstSet.has(key)) firstPathKeys.push(key);
		else if (keys.has(key)) pathKeys.push(key);
		else if (s && s.core) coreKeys.push(key);
		else restKeys.push(key);
	}
	const byArrival = function (a, b) { const da = arrivalOf(a), db = arrivalOf(b); return da !== db ? da - db : (a < b ? -1 : a > b ? 1 : 0); };
	const holdRank = new Map();
	if (plan.holdOrder) plan.holdOrder.forEach(function (k, i) { holdRank.set(k, i); });
	const byHold = function (a, b) { const ra = holdRank.has(a) ? holdRank.get(a) : Infinity, rb = holdRank.has(b) ? holdRank.get(b) : Infinity; return ra !== rb ? ra - rb : byArrival(a, b); };
	// ATLAS-OPENING-R3: while holding, the first-segment sectors sort by screen importance
	// (descent target and frame centre first, edges and far side last); later path sectors
	// keep arrival order along the shot.
	firstPathKeys.sort(byHold);
	pathKeys.sort(byArrival);
	// First-segment base sectors load first, then later segments ordered by path arrival time,
	// then core/rest so the rest of the world still streams behind the shot.
	state.loadOrder = firstPathKeys.concat(pathKeys, coreKeys, restKeys);
	state.loadCursor = 0;
}
let openingFetchOriginal = null;
let openingFetchInstalled = false;
function openingLayerAssetInfo(url) {
	const s = String(url || "");
	const m = /\/(architecture|canopy|cenotes|coast|frontages|people|roofs|ruins|streets|vehicles|yards)\/(?:s|w|sector)_?(\d+_\d+)\.[a-z0-9]+/i.exec(s);
	if (m) return { layer: m[1].toLowerCase(), key: m[2] };
	return null;
}
function openingMotionWorkBlocked(cur) {
	const ph = cur && cur.phase;
	return !!(cur && cur.active && (cur.motion || cur.quiescing) && !cur.holdStretchActive && ph !== "hold" && ph !== "end");
}
function openingParseGateWait() {
	const h = state.openingHold;
	if (!openingMotionWorkBlocked(h)) return Promise.resolve();
	return new Promise(function (resolve) {
		const check = function () {
			if (!openingMotionWorkBlocked(state.openingHold)) resolve();
			else setTimeout(check, 24);
		};
		setTimeout(check, 0);
	});
}
function openingDeferHeavyWork() {
	const h = state.openingHold;
	if (!openingMotionWorkBlocked(h)) return Promise.resolve();
	return openingParseGateWait();
}
function openingInstallFetchTracker() {
	if (openingFetchInstalled || typeof globalThis === "undefined" || typeof globalThis.fetch !== "function") return;
	openingFetchOriginal = globalThis.fetch;
	openingFetchInstalled = true;
	globalThis.__atlasOpeningNoteFetch = function (url, ms, bytes, failed, startEpoch, endEpoch) { if (state.openingHold && state.openingHold.active) { const __n = now(); state.openingFetchLog.push({ url: String(url || ""), startedAt: __n - Math.max(0, Number(ms) || 0), headersAt: __n, endedAt: __n, bodyAt: __n, bytes: Math.max(0, Number(bytes) || 0), failed: !!failed, viaWorker: true, startEpoch: Number(startEpoch) || 0, endEpoch: Number(endEpoch) || 0 }); } };
	globalThis.fetch = function (input, init) {
		const url = typeof input === "string" ? input : (input && input.url) || "";
		const rec = { url: url, startedAt: now(), headersAt: 0, endedAt: 0, bytes: 0, failed: false };
		if (state.openingHold && state.openingHold.active) state.openingFetchLog.push(rec);
		let p;
		try { p = openingFetchOriginal.call(globalThis, input, init); } catch (e) { rec.failed = true; rec.endedAt = now(); throw e; }
		return p.then(function (res) {
			rec.headersAt = now();
			try { rec.status = res.status; } catch (_) {}
			const wrap = function (name, sizeFn) {
				try {
					const orig = res[name];
					if (typeof orig !== "function") return;
					res[name] = function () {
						const args = arguments;
						return openingParseGateWait().then(function () {
							return orig.apply(res, args).then(function (v) { rec.endedAt = now(); rec.bodyAt = rec.endedAt; try { rec.bytes = sizeFn(v); } catch (_) {} return v; });
						}).then(function (v) {
							return openingParseGateWait().then(function () { return v; });
						});
					};
				} catch (_) {}
			};
			wrap("arrayBuffer", function (v) { return v && v.byteLength || 0; });
			wrap("json", function (v) { try { return JSON.stringify(v).length; } catch (_) { return 0; } });
			wrap("text", function (v) { return String(v || "").length; });
			wrap("blob", function (v) { return v && v.size || 0; });
			return res;
		}, function (err) { rec.endedAt = now(); rec.failed = true; throw err; });
	};
}
function openingRestoreFetchTracker() {
	if (openingFetchInstalled && openingFetchOriginal) { try { globalThis.fetch = openingFetchOriginal; } catch (_) {} }
	try { if (typeof globalThis !== "undefined" && globalThis.__atlasOpeningNoteFetch) delete globalThis.__atlasOpeningNoteFetch; } catch (_) {}
	openingFetchInstalled = false;
	openingFetchOriginal = null;
}
function openingUnionMs(intervals) {
	if (!intervals || !intervals.length) return 0;
	const list = [];
	for (let i = 0; i < intervals.length; i++) {
		const iv = intervals[i];
		if (iv && Number.isFinite(iv[0]) && Number.isFinite(iv[1]) && iv[1] > iv[0]) list.push(iv);
	}
	if (!list.length) return 0;
	list.sort(function (a, b) { return a[0] - b[0]; });
	let total = 0, curS = list[0][0], curE = list[0][1];
	for (let i = 1; i < list.length; i++) {
		const s = list[i][0], e = list[i][1];
		if (s <= curE) { if (e > curE) curE = e; }
		else { total += curE - curS; curS = s; curE = e; }
	}
	total += curE - curS;
	return total;
}
function openingHoldBreakdown(t) {
	const hold = state.openingHold || {};
	const plan = state.openingPlan;
	const first = plan && plan.first ? plan.first : null;
	const wallMs = Math.max(0, t - (hold.startedAt || t));
	const out = {
		wallMs: Math.round(wallMs * 10) / 10, wireMs: 0, buildMs: 0, pacingMs: 0, overlapMs: 0, realDeviceEstimateMs: 0,
		wireBaseMs: 0, wireLayerMs: 0, buildBaseMs: 0, buildLayerMs: 0,
		bytesWire: 0, baseBytes: 0, layerBytes: 0,
		baseSectors: first ? first.keys.length : 0, layerPairs: first ? first.layerPairs : 0,
		wireRequests: 0, wireTimingSource: "none",
	};
	if (!first) { out.pacingMs = out.wallMs; out.realDeviceEstimateMs = 0; return out; }
	const holdStart = hold.startedAt != null && Number.isFinite(Number(hold.startedAt)) ? Math.min(Number(hold.startedAt), t) : t;
	const holdEnd = Math.max(holdStart, t);
	const perfNow = (typeof performance !== "undefined" && performance.timeOrigin) ? performance.timeOrigin : 0;
	const toRel = function (epoch) { return perfNow ? Number(epoch) - perfNow : NaN; };
	const clip = function (s, e) {
		if (!Number.isFinite(s) || !Number.isFinite(e) || !(e > s)) return null;
		const rs = Math.max(holdStart, s), re = Math.min(holdEnd, e);
		return re > rs ? [rs, re] : null;
	};
	const baseIntervals = [], layerIntervals = [], fallbackLayerIntervals = [];
	let baseBuild = 0, baseBytes = 0, baseRTBytes = 0, baseFallbackWire = 0, wireRequests = 0;
	for (const key of first.keys) {
		const sec = state.sectionStates && state.sectionStates.get(key);
		const tm = sec && sec.timing ? sec.timing : null;
		if (tm) {
			baseBuild += (Number(tm.gunzipMs) || 0) + (Number(tm.parseDecodeMs) || 0);
			const sE = Number(tm.fetchStartEpoch), eE = Number(tm.fetchEndEpoch);
			let pushed = false;
			if (perfNow && Number.isFinite(sE) && Number.isFinite(eE) && eE > sE) {
				const iv = clip(toRel(sE), toRel(eE));
				if (iv) { baseIntervals.push(iv); pushed = true; wireRequests++; }
			}
			if (!pushed) {
				const fm = Number(tm.fetchMs) || 0;
				if (fm > 0 && sec && Number.isFinite(Number(sec.lastAttemptAt))) {
					const iv = clip(Number(sec.lastAttemptAt) - fm, Number(sec.lastAttemptAt));
					if (iv) { baseIntervals.push(iv); pushed = true; wireRequests++; }
				}
				baseFallbackWire += fm;
			}
			baseRTBytes += Number(tm.wireRTBytes) || 0;
		}
		baseBuild += Number(sec && sec.buildMs) || 0;
		baseBytes += Number((sec && sec.bytes) || (sec && sec.meta && sec.meta.bytes) || 0);
	}
	const pairSet = new Set();
	for (const e of first.required) for (const L of (e.layers || [])) pairSet.add(L + ":" + e.key);
	const bodyAtByPair = new Map();
	const pairFetchWire = new Map();
	let layerFetchBytes = 0, layerRTBytes = 0, layerNetSum = 0;
	const mainRTUrls = new Set();
	let mainRTFound = 0;
	if (typeof performance !== "undefined" && typeof performance.getEntriesByType === "function") {
		let entries = [];
		try { entries = performance.getEntriesByType("resource") || []; } catch (_) {}
		for (const ent of entries) {
			if (!ent || !ent.name) continue;
			const info = openingLayerAssetInfo(ent.name);
			if (!info) continue;
			const pair = info.layer + ":" + info.key;
			if (!pairSet.has(pair)) continue;
			const s = Number(ent.fetchStart != null ? ent.fetchStart : ent.startTime);
			const e = Number(ent.responseEnd);
			const iv = clip(s, e);
			if (!iv) continue;
			layerIntervals.push(iv);
			mainRTFound++;
			mainRTUrls.add(String(ent.name));
			wireRequests++;
			const eb = Number(ent.transferSize) || Number(ent.encodedBodySize) || 0;
			layerRTBytes += eb;
			const dur = Math.max(0, e - s);
			pairFetchWire.set(pair, (pairFetchWire.get(pair) || 0) + dur);
			layerNetSum += dur;
		}
	}
	let workerIntervals = 0, fallbackMainIntervals = 0;
	for (const rec of (state.openingFetchLog || [])) {
		const info = openingLayerAssetInfo(rec.url);
		if (!info) continue;
		const pair = info.layer + ":" + info.key;
		if (!pairSet.has(pair)) continue;
		const bodyAt = Number(rec.bodyAt || rec.endedAt || 0);
		if (rec.viaWorker) {
			const sE = Number(rec.startEpoch), eE = Number(rec.endEpoch);
			let pushed = false;
			if (perfNow && Number.isFinite(sE) && Number.isFinite(eE) && eE > sE) {
				const iv = clip(toRel(sE), toRel(eE));
				if (iv) { layerIntervals.push(iv); workerIntervals++; wireRequests++; pushed = true; }
			}
			if (!pushed) {
				const iv = clip(Number(rec.startedAt) || 0, bodyAt);
				if (iv) { fallbackLayerIntervals.push(iv); workerIntervals++; wireRequests++; }
			}
			const ms = Number(rec.wireMs) || (Number.isFinite(sE) && Number.isFinite(eE) && eE > sE ? eE - sE : Math.max(0, bodyAt - (Number(rec.startedAt) || bodyAt)));
			layerNetSum += ms;
			pairFetchWire.set(pair, (pairFetchWire.get(pair) || 0) + ms);
			layerFetchBytes += Math.max(0, Number(rec.bytes) || 0);
		} else {
			if (mainRTFound === 0) {
				const iv = clip(Number(rec.startedAt) || 0, bodyAt);
				if (iv) { fallbackMainIntervals++; wireRequests++; }
				fallbackLayerIntervals.push(iv || [0, 0]);
				const dur = Math.max(0, bodyAt - (Number(rec.startedAt) || bodyAt));
				layerNetSum += dur;
				pairFetchWire.set(pair, (pairFetchWire.get(pair) || 0) + dur);
			}
			if (!mainRTUrls.has(String(rec.url || ""))) layerFetchBytes += Math.max(0, Number(rec.bytes) || 0);
		}
		if (bodyAt > 0) {
			const prev = bodyAtByPair.get(pair);
			if (!prev || bodyAt > prev) bodyAtByPair.set(pair, bodyAt);
		}
	}
	// Fallback intervals only count when the browser exposed no Resource Timing entries.
	if (!mainRTFound) {
		for (const iv of fallbackLayerIntervals) { if (iv && iv.length === 2) { const c = clip(iv[0], iv[1]); if (c) layerIntervals.push(c); } }
	}
	let taskTimings = {};
	try { if (typeof _atlasSectorLayerTaskTimings === "function") taskTimings = _atlasSectorLayerTaskTimings(); } catch (_) {}
	let layerBuild = 0;
	for (const pair of pairSet) {
		const tt = taskTimings[pair];
		if (!tt) continue;
		const bodyAt = bodyAtByPair.get(pair);
		if (bodyAt && Number.isFinite(Number(tt.finishedAt)) && Number(tt.finishedAt) > 0) {
			layerBuild += Math.max(0, Number(tt.finishedAt) - bodyAt);
		} else if (tt.ms > 0) {
			layerBuild += Math.max(0, Number(tt.ms) - (pairFetchWire.get(pair) || 0));
		}
	}
	const wireBaseMs = openingUnionMs(baseIntervals);
	const wireLayerMs = openingUnionMs(layerIntervals);
	const wireCombined = openingUnionMs(baseIntervals.concat(layerIntervals));
	const wireMs = wireCombined > 0 ? wireCombined : (baseFallbackWire + layerNetSum);
	const buildMs = baseBuild + layerBuild;
	out.wireBaseMs = Math.round(wireBaseMs * 10) / 10;
	out.wireLayerMs = Math.round(wireLayerMs * 10) / 10;
	out.buildBaseMs = Math.round(baseBuild * 10) / 10;
	out.buildLayerMs = Math.round(layerBuild * 10) / 10;
	out.wireMs = Math.round(wireMs * 10) / 10;
	out.buildMs = Math.round(buildMs * 10) / 10;
	const usedBase = baseRTBytes > 0 ? baseRTBytes : baseBytes;
	const layerBytes = layerRTBytes > 0 ? layerRTBytes + (layerFetchBytes - 0) : layerFetchBytes;
	out.baseBytes = Math.round(usedBase);
	out.layerBytes = Math.round(layerBytes);
	out.bytesWire = Math.round(usedBase + layerBytes);
	out.overlapMs = Math.max(0, Math.round((wireMs + buildMs - wallMs) * 10) / 10);
	out.pacingMs = Math.max(0, Math.round((wallMs - wireMs - buildMs) * 10) / 10);
	out.realDeviceEstimateMs = Math.round((wireMs + buildMs) * 10) / 10;
	out.wireRequests = wireRequests;
	out.wireTimingSource = wireCombined > 0 ? (mainRTFound ? "resource-timing+worker" : "worker+fallback") : "fallback";
	return out;
}
function startOpeningMotion(t, reason, hold) {
	if (!hold || !hold.active || hold.motion) return;
	if (typeof openingClearCapTimer === "function") openingClearCapTimer(hold);
	if (state.openingHoldWarmTimer) { try { clearTimeout(state.openingHoldWarmTimer); } catch (_) {} state.openingHoldWarmTimer = 0; }
	if (state.openingSlowRenderTimer) { try { clearTimeout(state.openingSlowRenderTimer); } catch (_) {} state.openingSlowRenderTimer = 0; }
	hold.quiescing = false;
	hold.motion = true;
	hold.descentAt = t;
	hold.reason = reason || "ready";
	hold.timeout = reason === "timeout";
	const plan = state.openingPlan;
	let planStatus = hold.planStatusAtQuiesce || null;
	if (!planStatus) { try { planStatus = openingPathReady(); } catch (_) {} }
	let sl = null;
	try { sl = _atlasSectorLayerState(); } catch (_) {}
	hold.attachStarts0 = sl && sl.attachStarts != null ? sl.attachStarts : 0;
	hold.compileStarts0 = sl && sl.compileStarts != null ? sl.compileStarts : 0;
	const __holdStart = hold.startedAt != null && Number.isFinite(Number(hold.startedAt)) ? Number(hold.startedAt) : t;
	const __preB = hold.preBreakdown;
	let breakdown;
	if (__preB && __preB.wallMs != null) {
		const __w = Math.max(0, t - __holdStart);
		__preB.wallMs = Math.round(__w * 10) / 10;
		__preB.overlapMs = Math.max(0, Math.round((__preB.wireMs + __preB.buildMs - __w) * 10) / 10);
		__preB.pacingMs = Math.max(0, Math.round((__w - __preB.wireMs - __preB.buildMs) * 10) / 10);
		breakdown = __preB;
	} else breakdown = openingHoldBreakdown(t);
	hold.breakdown = breakdown;
	state.metrics.openingHoldBreakdown = breakdown;
	state.metrics.openingHoldWireMs = breakdown.wireMs;
	state.metrics.openingHoldBuildMs = breakdown.buildMs;
	state.metrics.openingHoldPacingMs = breakdown.pacingMs;
	try { if (typeof _atlasSetSectorLayerMotionBudget === "function") _atlasSetSectorLayerMotionBudget(true, OPENING_MOTION_WORK_BUDGET_MS); } catch (_) {}
	const perf = state.openingMotionPerf || (state.openingMotionPerf = { frames: [], startedAt: 0, endedAt: 0, maxOutsideMs: 0, maxRafGapMs: 0, starts: { build: 0, attach: 0, warm: 0, compile: 0 }, blocks: { build: 0, attach: 0, warm: 0, compile: 0 } });
	perf.frames = [];
	perf.startedAt = t;
	perf.endedAt = 0;
	perf.maxOutsideMs = 0;
	perf.maxRafGapMs = 0;
	perf.starts = { build: 0, attach: 0, warm: 0, compile: 0 };
	perf.blocks = { build: 0, attach: 0, warm: 0, compile: 0 };
	state.openingRafLast = null;
	state.openingMotionFrameIndex = 0;
	state.openingProgressVisible = false;
	hideOpeningProgress(hold.reason);
	const holdMs = Math.max(0, t - __holdStart);
	state.metrics.openingHoldMs = Math.round(holdMs);
	state.metrics.openingDescentAt = Math.round(t);
	const planPairCount = plan && plan.first ? plan.first.layerPairs : (plan ? plan.required.reduce(function (n, r) { return n + (r.layers ? r.layers.length : 0); }, 0) : 0);
	ev("opening-descent-start", {
		reason: hold.reason, timeout: hold.timeout, holdMs: Math.round(holdMs),
		wallMs: breakdown.wallMs, wireMs: breakdown.wireMs, buildMs: breakdown.buildMs, pacingMs: breakdown.pacingMs, realDeviceEstimateMs: breakdown.realDeviceEstimateMs,
		wireBaseMs: breakdown.wireBaseMs, wireLayerMs: breakdown.wireLayerMs, buildBaseMs: breakdown.buildBaseMs, buildLayerMs: breakdown.buildLayerMs,
		bytesWire: breakdown.bytesWire, baseBytes: breakdown.baseBytes, layerBytes: breakdown.layerBytes,
		firstBaseSectors: breakdown.baseSectors, firstLayerPairs: breakdown.layerPairs,
		pathSectors: plan ? plan.keys.length : 0, layerPairs: planPairCount,
		segmentSectors: plan && plan.first ? plan.first.keys.length : 0, segmentLayerPairs: plan && plan.first ? plan.first.layerPairs : 0,
		pathReadyNow: !!(planStatus && planStatus.ready),
		baseReady: planStatus ? planStatus.baseReady : null, baseTotal: planStatus ? planStatus.baseTotal : null,
		layerWarmed: planStatus ? planStatus.layerWarmed : null, layerTotal: planStatus ? planStatus.layerTotal : null,
		frameWorkOk: openingFrameWorkOk(),
	});
	if (hold.timeout) {
		state.metrics.openingTimeout = true;
		state.metrics.openingTimeoutAt = Math.round(t);
	}
}
function finishOpeningHold(reason) {
	const hold = state.openingHold;
	if (!hold || !hold.active) { hideOpeningProgress(reason); return; }
	if (typeof openingClearCapTimer === "function") openingClearCapTimer(hold);
	// ATLAS-OPENING-R3: the reduced-motion still snaps with no layer attaches left pending;
	// new starts resume briefly after the snap so the rest world continues streaming.
	if (reason === "reduced-motion") {
		state.openingStillSuspended = true;
		if (typeof _atlasCancelSectorLayerAttaches === "function") { try { _atlasCancelSectorLayerAttaches("reduced-motion"); } catch (_) {} }
		if (state.openingStillSuspendTimer) { try { clearTimeout(state.openingStillSuspendTimer); } catch (_) {} }
		state.openingStillSuspendTimer = setTimeout(function () { state.openingStillSuspended = false; state.openingStillSuspendTimer = 0; try { if (typeof requestRender === "function") requestRender(); } catch (_) {} }, 4000);
	}
	hold.active = false;
	hold.quiescing = false;
	hold.motion = false;
	hold.holdStretchActive = false;
	hold.endedAt = now();
	if (state.openingHoldWarmTimer) { try { clearTimeout(state.openingHoldWarmTimer); } catch (_) {} state.openingHoldWarmTimer = 0; }
	hideOpeningProgress(reason);
	const perf = state.openingMotionPerf;
	let sl = null;
	try { sl = _atlasSectorLayerState(); } catch (_) {}
	const attachStarts = Math.max(0, (sl && sl.attachStarts != null ? sl.attachStarts : 0) - (hold.attachStarts0 || 0));
	const compileStarts = Math.max(0, (sl && sl.compileStarts != null ? sl.compileStarts : 0) - (hold.compileStarts0 || 0));
	// ATLAS-OPENING-R3: sample the motion-window attach/compile counters BEFORE releasing the budget,
	// so work the release itself starts is not counted as motion starts.
	try { if (typeof _atlasSetSectorLayerMotionBudget === "function") _atlasSetSectorLayerMotionBudget(false, 0); } catch (_) {}
	openingRestoreFetchTracker();
	if (perf && perf.startedAt) {
		perf.endedAt = now();
		perf.starts.attach = attachStarts;
		perf.starts.compile = compileStarts;
		state.metrics.openingMotionFrames = perf.frames.length;
		state.metrics.openingMotionMaxOutsideMs = Math.round(perf.maxOutsideMs * 100) / 100;
		state.metrics.openingMotionMaxRafGapMs = Math.round(perf.maxRafGapMs * 10) / 10;
		state.metrics.openingMotionStarts = { build: perf.starts.build, warm: perf.starts.warm, attach: attachStarts, compile: compileStarts };
		let minScale = 1, stretchFrames = 0;
		for (let i = 0; i < perf.frames.length; i++) { const sc = perf.frames[i].scale; if (sc != null) { if (sc < minScale) minScale = sc; if (sc < 0.999) stretchFrames++; } }
		state.metrics.openingMotionMinScale = minScale;
		state.metrics.openingMotionStretchFrames = stretchFrames;
		ev("opening-motion-summary", {
			frames: perf.frames.length,
			durationMs: Math.round(perf.endedAt - perf.startedAt),
			maxOutsideMs: Math.round(perf.maxOutsideMs * 100) / 100,
			maxRafGapMs: Math.round(perf.maxRafGapMs * 10) / 10,
			starts: { build: perf.starts.build, warm: perf.starts.warm, attach: attachStarts, compile: compileStarts },
			minScale: minScale, stretchFrames: stretchFrames,
			reason: reason || null,
			timeout: !!hold.timeout,
		});
	}
	if (state.contextLost || destroyed) return;
	try { pumpLoad(); } catch (_) {}
	if (state.buildQueue && state.buildQueue.length) { try { schedulePumpBuild(); } catch (_) {} }
	if (state.warmQueue && state.warmQueue.length) { try { scheduleWarmTurn(0); } catch (_) {} }
	try { requestRender(); } catch (_) {}
}
function openingPlanReadyPayload(planStatus) {
	if (!planStatus) return {};
	return {
		pathReady: !!planStatus.ready, baseReady: planStatus.baseReady, baseTotal: planStatus.baseTotal,
		layerWarmed: planStatus.layerWarmed, layerTotal: planStatus.layerTotal,
		segmentIndex: planStatus.index, segmentEndS: planStatus.endS,
		missingBase: planStatus.missingBase || [], missingLayers: planStatus.missingLayers || [],
	};
}

`;

function transformOpeningR3(src) {
	let out = src;
	// 1. registry imports for the strict motion gate + path readiness probe.
	out = replaceOnce(
		out,
		`import { setSectorLayerRevealAnimation as _atlasSetSectorLayerRevealAnimation, finishSectorLayerReveals as _atlasFinishSectorLayerReveals, sectorLayerRevealStatus as _atlasSectorLayerRevealStatus, releaseSectorLayerReveals as _atlasReleaseSectorLayerReveals } from "./sector-layers.mjs"; /* ATLAS-SMOOTH-LOAD */`,
		`import { setSectorLayerRevealAnimation as _atlasSetSectorLayerRevealAnimation, finishSectorLayerReveals as _atlasFinishSectorLayerReveals, sectorLayerRevealStatus as _atlasSectorLayerRevealStatus, releaseSectorLayerReveals as _atlasReleaseSectorLayerReveals } from "./sector-layers.mjs"; /* ATLAS-SMOOTH-LOAD */\nimport { setSectorLayerMotionBudget as _atlasSetSectorLayerMotionBudget, sectorLayerPathReady as _atlasSectorLayerPathReady, sectorLayerTaskTimings as _atlasSectorLayerTaskTimings, cancelSectorLayerAttaches as _atlasCancelSectorLayerAttaches } from "./sector-layers.mjs"; /* ATLAS-OPENING-R3 */`,
		"opening-r3 registry imports",
	);
	// 2. state fields.
	out = replaceOnce(
		out,
		"\trevealProgress: null,\n\tdrainRetryTimer: 0,\n\thidden: !!document.hidden,",
		"\trevealProgress: null,\n\tdrainRetryTimer: 0,\n\topeningHold: { active: false, quiescing: false, motion: false, startedAt: 0, descentAt: null, endAt: null, reason: null, timeout: false, pathWasReady: false, capS: 0, quiesceAt: null, quiesceFrames: 0, attachStarts0: 0, compileStarts0: 0 },\n\topeningPlan: null,\n\topeningFetchLog: [],\n\topeningStretch: { scale: 1, lastAt: 0 },\n\topeningMotionPerf: { frames: [], startedAt: 0, endedAt: 0, maxOutsideMs: 0, maxRafGapMs: 0, starts: { build: 0, attach: 0, warm: 0, compile: 0 }, blocks: { build: 0, attach: 0, warm: 0, compile: 0 } },\n\topeningRecentFrames: [],\n\topeningProgressVisible: false,\n\topeningRafLast: null,\n\tlastRenderDurationMs: 0,\n\thidden: !!document.hidden,",
		"opening-r3 state fields",
	);
	out = replaceOnce(
		out,
		"\topeningHold: { active: false, quiescing: false, motion: false, startedAt: 0, descentAt: null, endAt: null, reason: null, timeout: false, pathWasReady: false, capS: 0, quiesceAt: null, quiesceFrames: 0, attachStarts0: 0, compileStarts0: 0 },\n",
		"\topeningHold: { active: false, quiescing: false, motion: false, startedAt: 0, descentAt: null, endAt: null, reason: null, timeout: false, pathWasReady: false, capS: 0, quiesceAt: null, quiesceFrames: 0, attachStarts0: 0, compileStarts0: 0 },\n\topeningHoldWarmTimer: 0,\n\topeningSlowRenderTimer: 0,\n\topeningSlowRenderNow: false,\n\topeningSlowFrame: false,\n",
		"opening-r3 wake timer field",
	);
	out = replaceOnce(
		out,
		"\t\tbuildSlices: 0, warmJobs: 0, warmMs: 0, revealProgressEvents: 0, lastRevealProgressAt: 0, retryPasses: 0,",
		"\t\tbuildSlices: 0, warmJobs: 0, warmMs: 0, revealProgressEvents: 0, lastRevealProgressAt: 0, retryPasses: 0,\n\t\topeningHoldMs: null, openingHoldBreakdown: null, openingHoldWireMs: null, openingHoldBuildMs: null, openingHoldPacingMs: null, openingDescentAt: null, openingTimeout: false, openingTimeoutAt: null, openingMotionFrames: 0, openingMotionMaxOutsideMs: 0, openingMotionMaxRafGapMs: 0, openingMotionStarts: null, openingMotionMinScale: 1, openingMotionStretchFrames: 0,",
		"opening-r3 metrics fields",
	);
	// 3. inject helper block + budget mode for opening hold/motion.
	out = replaceOnce(out, "function initPowerWatch() {", OPENING_R3_NATIVE + "\nfunction initPowerWatch() {", "opening-r3 helper block");
	out = replaceOnce(
		out,
		"function baseLoadBudgetEnabled() {\n\ttry { return new URLSearchParams(location.search).get(\"baseload\") === \"budget\"; } catch (_) { return false; }\n}",
		"function baseLoadBudgetEnabled() {\n\tif (state && state.openingHold && state.openingHold.active) return true; /* ATLAS-OPENING-R3: hold and motion use frame-budgeted build/reveal */\n\ttry { return new URLSearchParams(location.search).get(\"baseload\") === \"budget\"; } catch (_) { return false; }\n}",
		"opening-r3 budget mode during opening",
	);
	out = replaceOnce(
		out,
		"function ambientReason() {\n\tconst fx = state.world.effects;\n\tif (state.manual) return \"manual\";\n\tif (!state.ready) return \"not-ready\";",
		"function ambientReason() {\n\tconst fx = state.world.effects;\n\tif (state.manual) return \"manual\";\n\tif (!state.ready) return \"not-ready\";\n\tif (state.openingHold && state.openingHold.active) return \"opening-hold\"; /* ATLAS-OPENING-R3: no idle render loop while held */",
		"opening-r3 ambient paused during hold",
	);
	// 4. reveal progress updates the DOM progress line.
	out = replaceOnce(
		out,
		"\tstate.metrics.revealProgressEvents = (state.metrics.revealProgressEvents || 0) + 1;\n\tev(\"reveal-progress\", Object.assign({ reason: reason || null }, p));",
		"\tstate.metrics.revealProgressEvents = (state.metrics.revealProgressEvents || 0) + 1;\n\tev(\"reveal-progress\", Object.assign({ reason: reason || null }, p));\n\tif (typeof updateOpeningProgressLineText === \"function\") { try { updateOpeningProgressLineText(); } catch (_) {} }",
		"opening-r3 reveal progress line",
	);
	// 5. strict motion gate on runtime warm/build queues.
	out = replaceOnce(
		out,
		"function pumpWarmQueue() {\n\tif (state.warmBusy || !state.warmQueue.length || !state.view) return;",
		"function pumpWarmQueue() {\n\tif (state.warmBusy || !state.warmQueue.length || !state.view) return;\n\tif (openingMotionActive()) state.openingMotionPerf.starts.warm++;",
		"opening-r3 warm queue gate",
	);
	out = replaceOnce(
		out,
		"function pumpBuildQueue() {\n\tif (state.buildBusy || !state.buildQueue.length || !state.view || state.viewBuilding) return;",
		"function pumpBuildQueue() {\n\tif (state.buildBusy || !state.buildQueue.length || !state.view || state.viewBuilding) return;\n\tif (openingMotionActive()) state.openingMotionPerf.starts.build++;",
		"opening-r3 build queue gate",
	);
	// 6. base reveal pacing pauses during quiesce/motion (handled inside updateAssembly's
	// held-rise pacing branch; no separate gate flag is needed).
	// 7. frame timing instrumentation for gate (a) rAF gap and (b) outside-render ms.
	out = replaceOnce(
		out,
		"\tstate.metrics.renderTimesMs.push(Math.round(dtRender * 100) / 100);",
		"\tstate.metrics.renderTimesMs.push(Math.round(dtRender * 100) / 100);\n\tstate.lastRenderDurationMs = dtRender;",
		"opening-r3 last render duration",
	);
	out = replaceOnce(
		out,
		"function tick(rafNow) {\n\tstate.loop.running = false; state.loop.rafId = 0;\n\tif (state.hidden || state.contextLost) return;\n\tif (state.viewBuilding) { state.dirty = true; return; } /* ATLAS-SMOOTH-LOAD */\n\tconst t = now();\n\tadvanceWorldSim(t);\n\tupdateAnimations(t);\n\trenderFrame(t);\n\t// ATLAS-SECTOR-HOOK:yield",
		"function tick(rafNow) {\n\tstate.loop.running = false; state.loop.rafId = 0;\n\tif (state.hidden || state.contextLost) return;\n\tif (state.viewBuilding) { state.dirty = true; return; } /* ATLAS-SMOOTH-LOAD */\n\tconst __openingTickStart = now();\n\tconst t = __openingTickStart;\n\tadvanceWorldSim(t);\n\tupdateAnimations(t);\n\trenderFrame(t);\n\tif (typeof openingRecordFrameWork === \"function\") { try { openingRecordFrameWork(__openingTickStart, now(), rafNow); } catch (_) {} }\n\t// ATLAS-SECTOR-HOOK:yield",
		"opening-r3 tick timing",
	);
	out = replaceOnce(
		out,
		"\tif (needsMore(t)) { if (typeof _atlasSectorHookNeedsYield === \"function\" && _atlasSectorHookNeedsYield()) setTimeout(function () { requestRender(); }, 0); else requestRender(); }",
		"\tif (needsMore(t)) {\n\t\t/* ATLAS-OPENING-R3: on a very slow display cadence during the held pre-roll, render requests\n\t\tcoalesce inside requestRender (one every 3500 ms) so worker decode, build and layer attach\n\t\twork can run between multi-second software frames; real 60 fps keeps the immediate loop. */\n\t\tif (typeof _atlasSectorHookNeedsYield === \"function\" && _atlasSectorHookNeedsYield()) setTimeout(function () { requestRender(); }, 0);\n\t\telse requestRender();\n\t}",
		"opening-r3 slow pre-roll render cadence",
	);
	out = replaceOnce(
		out,
		"function requestRender() {\n\tstate.dirty = true;\n\tif (state.hidden || state.contextLost) return;\n\t// an immediate render (input/flight/tile) owns the next frame; ambient resumes after it",
		"function requestRender() {\n\tstate.dirty = true;\n\tif (state.hidden || state.contextLost) return;\n\t// ATLAS-OPENING-R3: on a very slow display cadence during the held pre-roll, coalesce render\n\t// requests to one every 3500 ms so worker decode, build and layer attach work run between\n\t// multi-second software frames; real 60 fps and motion/input render immediately.\n\tif (state.openingSlowFrame && state.openingHold && state.openingHold.active && !state.openingHold.motion && !state.openingHold.quiescing && !state.openingSlowRenderNow && typeof setTimeout === \"function\") {\n\t\tif (!state.openingSlowRenderTimer) state.openingSlowRenderTimer = setTimeout(function () { state.openingSlowRenderTimer = 0; state.openingSlowRenderNow = true; try { requestRender(); } finally { state.openingSlowRenderNow = false; } }, 3500);\n\t\treturn;\n\t}\n\t// an immediate render (input/flight/tile) owns the next frame; ambient resumes after it",
		"opening-r3 slow pre-roll requestRender coalesce",
	);
	out = replaceOnce(
		out,
		"function needsMore(nowMs) {\n\tif (state.openingCtl && state.openingCtl.isActive() && !state.openingCtl.isWaiting()) return true;",
		"function needsMore(nowMs) {\n\tif (state.openingCtl && state.openingCtl.isActive() && !state.openingCtl.isWaiting()) {\n\t\tif (typeof openingStrictMotionGate === \"function\" && openingStrictMotionGate()) return true;\n\t\tif (typeof state.openingCtl.isPreRoll === \"function\" && state.openingCtl.isPreRoll()) {\n\t\t\tif (state.assembly && state.assembly.active) return true;\n\t\t\ttry { const sl = _atlasSectorLayerState(); if (sl && ((sl.revealing || 0) > 0 || (sl.revealQueued || 0) > 0)) return true; } catch (_) {}\n\t\t\treturn false;\n\t\t}\n\t\treturn true;\n\t}",
		"opening-r3 needsMore preRoll idle",
	);
	out = replaceOnce(
		out,
		"\t\tif (state.ambient.running) { state.ambient.lastScheduleAt = now(); scheduleAmbient(); }\n\t\telse syncAmbient();\n\t}\n\tupdateReviewPanel();",
		"\t\tif (state.ambient.running) { state.ambient.lastScheduleAt = now(); scheduleAmbient(); }\n\t\telse syncAmbient();\n\t}\n\tif (state.openingHold && state.openingHold.active && state.openingCtl && state.openingCtl.isActive() && typeof state.openingCtl.isPreRoll === \"function\" && state.openingCtl.isPreRoll() && !state.openingHoldWarmTimer) {\n\t\tstate.openingHoldWarmTimer = setTimeout(function () { state.openingHoldWarmTimer = 0; if (state.openingCtl && state.openingCtl.isActive()) requestRender(); }, state.openingSlowFrame ? 3500 : 250);\n\t}\n\tupdateReviewPanel();",
		"opening-r3 hold wake timer",
	);
	// 8. opening functions: stop, start, update, redirect, state snapshot, cleanup hooks.
	out = replaceOnce(
		out,
		"\tfunction stopOpening(reason, opts = {}) {\n\t\tconst ctl = state.openingCtl;\n\t\tif (!ctl || !ctl.isActive()) return { interrupted: false };\n\t\tconst res = ctl.interrupt({ now: now(), reason: reason || \"input\" });\n\t\tif (res.pose && opts.applyPose !== false) state.pose = clampPose(res.pose);\n\t\topeningEventsEmit(res.events);\n\t\tif (opts.free !== false) setFreeView();\n\t\thideOpeningCard();\n\t\tif (state.view) updateAreaPin();\n\t\trequestRender();\n\t\treturn res;\n\t}",
		"\tfunction stopOpening(reason, opts = {}) {\n\t\tconst ctl = state.openingCtl;\n\t\tif (!ctl || !ctl.isActive()) { if (typeof finishOpeningHold === \"function\") finishOpeningHold(reason || \"stop\"); return { interrupted: false }; }\n\t\tconst res = ctl.interrupt({ now: now(), reason: reason || \"input\" });\n\t\tif (res.pose && opts.applyPose !== false) state.pose = clampPose(res.pose);\n\t\topeningEventsEmit(res.events);\n\t\tif (typeof finishOpeningHold === \"function\") finishOpeningHold(\"stop:\" + (reason || \"input\"));\n\t\tif (opts.free !== false) setFreeView();\n\t\thideOpeningCard();\n\t\tif (state.view) updateAreaPin();\n\t\trequestRender();\n\t\treturn res;\n\t}",
		"opening-r3 stopOpening cleanup",
	);
	out = replaceRegion(
		out,
		"\tfunction startOpeningFlight(opts = {}) {",
		"\tfunction updateOpening(t) {",
		`	function startOpeningFlight(opts = {}) {
		ensureOpeningBuilt();
		const force = !!opts.force;
		if (!state.view) return { started: false, reason: "no-view" };
		if (!force) {
			if (opts.hasSeedCamera) return { started: false, reason: "restore" };
			if (ASSEMBLY_DISABLED) return { started: false, reason: "assembly-off" };
			if (env && env.opening === "off") return { started: false, reason: "opening-off" };
			if (state.metrics.inputEvents > 0) return { started: false, reason: "input" };
		}
		if (state.openingHold && state.openingHold.active) { try { finishOpeningHold("replay"); } catch (_) {} }
		state.openingHold = { active: false, quiescing: false, motion: false, startedAt: now(), descentAt: null, endAt: null, reason: null, timeout: false, pathWasReady: false, capS: 0, quiesceAt: null, quiesceFrames: 0, attachStarts0: 0, compileStarts0: 0, phase: null, holdStretchActive: false, breakdown: null };
		state.openingPlan = null;
		state.openingFetchLog = [];
		state.openingStretch = { scale: 1, lastAt: 0 };
		state.openingRecentFrames = [];
		const homes = env && Array.isArray(env.openingHomes) ? env.openingHomes.slice(0, 3) : [];
		const stops = [];
		for (const home of homes) {
			if (!home) continue;
			const anchor = pinAnchorFromSpec(home);
			if (anchor) stops.push({ slug: home.slug, name: home.title, anchor });
		}
		if (opts.immediate) {
			const restView = resolveViewId(state.restView) || "city";
			const ctl = createOpeningController({ profile: state.profile, restView, reducedMotion: true, immediate: true });
			state.openingCtl = ctl;
			const target = openingTargetPose(restView);
			ctl.start({ shot: makeOpeningShot(state.profile, target, { restView, stops }), restView, now: now() });
			state.pose = target;
			hideOpeningCard();
			hideOpeningProgress("immediate");
			updateOpeningPins();
			updateNearbyPois();
			return { started: false, reason: "immediate" };
		}
		const restView = resolveViewId(state.restView) || "city";
		const target = openingTargetPose(restView);
		const anchor = selectionAnchor(nativeSelection);
		const shotOpts = { restView, stops };
		if (restView === "listing" && anchor) { shotOpts.center = anchor; shotOpts.restTarget = anchor; }
		const shot = makeOpeningShot(state.profile, target, shotOpts);
		const still = openingStillMode();
		const ctl = createOpeningController({ profile: state.profile, restView, reducedMotion: still });
		state.openingCtl = ctl;
		state.openingPlan = computeOpeningPathPlan(shot);
		state.openingSlowFrame = false;
		openingInstallFetchTracker();
		const t0 = now();
		state.openingHold = { active: true, quiescing: false, motion: false, startedAt: null, firstRenderedAt: null, still: still, descentAt: null, endAt: null, reason: null, timeout: false, pathWasReady: false, capS: 0, quiesceAt: null, quiesceFrames: 0, attachStarts0: 0, compileStarts0: 0, phase: null, holdStretchActive: false, breakdown: null };
		state.openingMotionPerf = { frames: [], startedAt: 0, endedAt: 0, maxOutsideMs: 0, maxRafGapMs: 0, starts: { build: 0, attach: 0, warm: 0, compile: 0 }, blocks: { build: 0, attach: 0, warm: 0, compile: 0 } };
		state.openingRecentFrames = [];
		if (state.hidden) ctl.setHidden(true, t0);
		const res = ctl.start({ shot, restView, now: t0 });
		const ctlState = ctl.getState(t0, state.hidden);
		if (ctlState && ctlState.holdCapS != null) state.openingHold.capS = ctlState.holdCapS;
		openingEventsEmit(res.events);
		if (res.pose) state.pose = clampPose(res.pose);
		state.heldView = null;
		updateNearbyPois();
		updateAreaPin();
		updateOpeningCard();
		showOpeningProgress();
		prioritizeOpeningLoadOrder(state.openingPlan, res.pose || state.pose);
		ev("opening-plan", {
			sectors: state.openingPlan.keys.length,
			layerPairs: state.openingPlan.required.reduce(function (n, r) { return n + (r.layers ? r.layers.length : 0); }, 0),
			segments: state.openingPlan.segments ? state.openingPlan.segments.length : 1,
			segmentEndsS: state.openingPlan.segments ? state.openingPlan.segments.map(function (sg) { return Math.round(sg.endS * 1000) / 1000; }) : [],
			firstSectors: state.openingPlan.first ? state.openingPlan.first.keys.length : state.openingPlan.keys.length,
			firstLayerPairs: state.openingPlan.first ? state.openingPlan.first.layerPairs : 0,
			firstBaseBytes: state.openingPlan.firstBaseBytes,
			baseBytesTotal: state.openingPlan.baseBytesTotal,
			poses: state.openingPlan.posesCount, still: still, holdCapS: state.openingHold.capS, holdOrder: state.openingPlan.holdOrder || [],
		});
		requestRender();
		return { started: !!res.active, durationS: shot.durationS, restView, stopCount: stops.length, preRoll: !!res.active };
	}
`,
		"opening-r3 startOpeningFlight",
	);

	out = replaceRegion(
		out,
		"\tfunction updateOpening(t) {",
		"\tfunction redirectOpening(viewId, targetPose, durationS) {",
		`	function updateOpening(t) {
		const ctl = state.openingCtl;
		if (!ctl || !state.view) return;
		if (!ctl.isActive()) {
			hideOpeningCard();
			if (state.openingHold && state.openingHold.active) finishOpeningHold("inactive");
			return;
		}
		const hold = state.openingHold || (state.openingHold = { active: false, quiescing: false, motion: false, startedAt: t, descentAt: null, endAt: null, reason: null, timeout: false, pathWasReady: false, capS: 0, quiesceAt: null, quiesceFrames: 0, attachStarts0: 0, compileStarts0: 0, phase: null, holdStretchActive: false, breakdown: null });
		const still = openingStillMode();
		hold.still = still;
		let opening = ctl.getState(t, state.hidden);
		if (still && opening && opening.reducedMotion === false) { try { ctl.setReducedMotion(true); } catch (_) {} opening = ctl.getState(t, state.hidden); }
		hold.phase = opening ? (opening.phase || null) : hold.phase;
		let preRollPathReady = false, preRollTimeout = false, preRollDegraded = false;
		if (opening && opening.preRoll && hold.active) {
			if (opening.holdCapS != null) hold.capS = opening.holdCapS;
			let planStatus = null;
			if (still) {
				preRollPathReady = openingStillReady();
				preRollDegraded = !preRollPathReady && (!!state.stalled || !!state.failedPriority);
				planStatus = { ready: preRollPathReady, baseReady: null, baseTotal: null, layerWarmed: null, layerTotal: null };
			} else {
				planStatus = openingSegmentReady(0);
				preRollPathReady = !!planStatus.ready;
			}
			preRollTimeout = hold.capS > 0 && (opening.preRollElapsedS || 0) >= hold.capS;
			if (!hold.quiescing && !hold.motion && (preRollPathReady || preRollTimeout || preRollDegraded)) {
				hold.quiescing = true;
				hold.quiesceAt = t;
				hold.pathWasReady = preRollPathReady;
				hold.degraded = preRollDegraded && !preRollPathReady && !preRollTimeout;
				hold.timeout = preRollTimeout && !preRollPathReady && !preRollDegraded;
				// ATLAS-OPENING-R3 cap: descent starts at the cap with whatever is ready; the still
				// world snaps as soon as reveal.complete or the cap releases it. No quiesce wait.
				hold.immediateRelease = !!(hold.timeout || (still && (preRollPathReady || preRollDegraded)));
				hold.quiesceFrames = 0;
				hold.planStatusAtQuiesce = planStatus;
				hold.preBreakdown = null;
				const __preHold = hold;
				try { setTimeout(function () { if (__preHold.active && !__preHold.motion && __preHold.quiescing && !__preHold.preBreakdown) { try { __preHold.preBreakdown = openingHoldBreakdown(now()); } catch (_) {} } }, 0); } catch (_) {}
				try { if (typeof _atlasSetSectorLayerMotionBudget === "function") _atlasSetSectorLayerMotionBudget(true, OPENING_MOTION_WORK_BUDGET_MS); } catch (_) {}
				ev("opening-quiesce", Object.assign({ reason: preRollPathReady ? (still ? "world-complete" : "path-ready") : (preRollDegraded ? "reduced-motion-degraded" : "hold-timeout"), immediate: !!hold.immediateRelease, holdS: Math.round((opening.preRollElapsedS || 0) * 100) / 100, pathSectors: state.openingPlan ? state.openingPlan.keys.length : 0, firstSectors: planStatus && planStatus.baseTotal || 0, firstLayerPairs: planStatus && planStatus.layerTotal || 0, still: still }, openingPlanReadyPayload(planStatus)));
			}
			if (hold.quiescing && !hold.motion) {
				if (hold.immediateRelease) {
					preRollPathReady = !!hold.pathWasReady; preRollTimeout = !!hold.timeout; preRollDegraded = !!hold.degraded;
				} else {
					hold.timeout = hold.timeout || (!still && preRollTimeout && !hold.pathWasReady);
					hold.quiesceFrames = (hold.quiesceFrames || 0) + 1;
					const hardDrained = openingQuiesceDrained();
					const softAge = t - (hold.quiesceAt || t);
					const forcedDrain = !hardDrained && softAge >= OPENING_QUIESCE_MAX_MS && openingQuiesceHardDrained();
					const drained = hold.quiesceFrames >= OPENING_QUIESCE_FRAMES && (hardDrained || forcedDrain);
					if (drained) {
						if (forcedDrain) ev("opening-quiesce-timeout", { holdS: Math.round((opening.preRollElapsedS || 0) * 100) / 100, quiesceMs: Math.round(softAge), frames: hold.quiesceFrames, frameWorkOk: openingFrameWorkOk() });
						preRollPathReady = hold.pathWasReady; preRollTimeout = hold.timeout; preRollDegraded = !!hold.degraded;
					}
					else { preRollPathReady = false; preRollTimeout = false; preRollDegraded = false; }
				}
			} else if (hold.quiescing && hold.motion) {
				preRollPathReady = false; preRollTimeout = false; preRollDegraded = false;
			} else {
				preRollPathReady = false;
				preRollTimeout = false;
				preRollDegraded = false;
			}
		} else {
			preRollPathReady = false;
			preRollTimeout = false;
			preRollDegraded = false;
		}
		// ATLAS-OPENING-R3 timing-curve stretch: while a segment is in motion and its required
		// sector/layer set is not attached yet, slow the existing curve continuously (never
		// reshape it or jump the pose). Holds keep their exact 2.5 s window.
		const stretch = state.openingStretch || (state.openingStretch = { scale: 1, lastAt: 0 });
		let stretchTarget = 1;
		hold.holdStretchActive = false;
		if (opening && !opening.preRoll && !opening.reducedMotion && hold.active && state.openingPlan && state.openingPlan.segments && opening.phase !== "hold" && opening.phase !== "waiting" && opening.phase !== "end" && opening.phase !== "redirect") {
			const seg = openingSegmentAtElapsed(state.openingPlan, Number(opening.elapsedS) || 0);
			if (seg) {
				const segReady = openingSegmentReady(seg.index);
				if (!segReady.ready) { stretchTarget = OPENING_TIME_STRETCH_MIN; hold.holdStretchActive = true; }
			}
		}
		if (opening && opening.phase === "hold") { stretchTarget = 1; stretch.scale = 1; }
		if (stretch.lastAt && t > stretch.lastAt) {
			const dtStretch = Math.min(200, Math.max(0, t - stretch.lastAt));
			const alpha = Math.min(1, dtStretch / OPENING_STRETCH_RAMP_MS);
			stretch.scale = stretch.scale + (stretchTarget - stretch.scale) * alpha;
			if (Math.abs(stretch.scale - stretchTarget) < 0.002) stretch.scale = stretchTarget;
		} else stretch.scale = stretchTarget;
		stretch.lastAt = t;
		hold.stretchScale = stretch.scale;
		hold.stretchTarget = stretchTarget;
		if (stretchTarget < 0.999) hold.holdStretchActive = true;
		const openingTimeScale = opening && opening.preRoll ? 1 : stretch.scale;
		const timeoutOverride = !!(hold.active && (hold.timeout || (opening && opening.preRollReason === "timeout")));
		const priorityOK = timeoutOverride ? true : prioritySceneryReady();
		const wasPreRoll = !!(opening && opening.preRoll);
		const res = ctl.frame({
			now: t, hidden: !!state.hidden,
			pathReady: preRollPathReady,
			holdTimeout: preRollTimeout,
			stillDegraded: preRollDegraded,
			priorityReady: priorityOK,
			stalled: timeoutOverride ? false : !!state.stalled,
			failedPriority: timeoutOverride ? false : !!state.failedPriority,
			reducedMotion: still,
			timeScale: openingTimeScale,
		});
		openingEventsEmit(res.events);
		if (wasPreRoll && hold.active && !hold.motion && !res.done) {
			const after = res.opening || ctl.getState(t, state.hidden);
			if ((after && after.preRoll === false) || res.done) {
				const reason = (after && after.preRollReason) ? after.preRollReason : (hold.timeout ? "timeout" : "ready");
				startOpeningMotion(t, reason, hold);
			}
		}
		if (res.pose) state.pose = clampPose(res.pose);
		if (res.held) {
			finishOpeningHold("held");
			state.heldView = state.restView;
			updateOpeningCard(res.opening);
			updateRetryNotice();
			if (state.failedSectors && state.failedSectors.length) renderLoadError();
			else showToast(state.language === "es" ? "Escenario cargando — se mantiene la vista más amplia" : "Scenery loading — holding the broader view");
			announceMap();
			return;
		}
		if (res.done) {
			finishOpeningHold(still ? "reduced-motion" : "complete");
			const op = ctl.getState(t, state.hidden);
			if (op && op.restView) state.restView = resolveViewId(op.restView) || state.restView;
			hideOpeningCard();
			markActiveView(state.restView);
			ev("view-change", { view: state.restView, mode: "opening-end" });
			populateDashboard();
			announceMap();
			syncAmbient();
			return;
		}
		updateOpeningCard(res.opening || ctl.getState(t, state.hidden));
		if (res.waiting) {
			updateRetryNotice();
			return;
		}
	}
`,
		"opening-r3 updateOpening",
	);

	out = replaceOnce(
		out,
		"\tfunction redirectOpening(viewId, targetPose, durationS) {\n\t\tconst ctl = state.openingCtl;\n\t\tif (!ctl || !ctl.isActive()) return false;\n\t\tconst res = ctl.redirect({ now: now(), targetPose, targetView: viewId, durationS: durationS || 3.6 });\n\t\tif (!res.redirected) return false;\n\t\tstate.restView = resolveViewId(viewId) || state.restView;\n\t\tstate.heldView = null;\n\t\tif (res.pose) state.pose = clampPose(res.pose);\n\t\thideOpeningCard();\n\t\trequestRender();\n\t\treturn true;\n\t}",
		"\tfunction redirectOpening(viewId, targetPose, durationS) {\n\t\tconst ctl = state.openingCtl;\n\t\tif (!ctl || !ctl.isActive()) return false;\n\t\tconst res = ctl.redirect({ now: now(), targetPose, targetView: viewId, durationS: durationS || 3.6 });\n\t\tif (!res.redirected) return false;\n\t\tif (state.openingHold && state.openingHold.active && !state.openingHold.motion) {\n\t\t\tstartOpeningMotion(now(), \"redirect\", state.openingHold);\n\t\t}\n\t\tstate.restView = resolveViewId(viewId) || state.restView;\n\t\tstate.heldView = null;\n\t\tif (res.pose) state.pose = clampPose(res.pose);\n\t\thideOpeningCard();\n\t\trequestRender();\n\t\treturn true;\n\t}",
		"opening-r3 redirectOpening motion gate",
	);
	// 8b. getState metrics exposes motion gate numbers.
	out = replaceOnce(
		out,
		"\t\t\t\t\tclockChanges: m.clockChanges || 0, effectChanges: m.effectChanges || 0,\n\t\t\t\t},",
		"\t\t\t\t\tclockChanges: m.clockChanges || 0, effectChanges: m.effectChanges || 0,\n\t\t\t\t\topeningHoldMs: m.openingHoldMs ?? null, openingHoldBreakdown: m.openingHoldBreakdown || null, openingHoldWireMs: m.openingHoldWireMs ?? null, openingHoldBuildMs: m.openingHoldBuildMs ?? null, openingHoldPacingMs: m.openingHoldPacingMs ?? null, openingDescentAt: m.openingDescentAt ?? null, openingTimeout: !!m.openingTimeout, openingTimeoutAt: m.openingTimeoutAt ?? null,\n\t\t\t\t\topeningMotionFrames: m.openingMotionFrames || 0, openingMotionMaxOutsideMs: m.openingMotionMaxOutsideMs || 0, openingMotionMaxRafGapMs: m.openingMotionMaxRafGapMs || 0, openingMotionStarts: m.openingMotionStarts || null, openingMotionMinScale: m.openingMotionMinScale ?? 1, openingMotionStretchFrames: m.openingMotionStretchFrames || 0,\n\t\t\t\t\topeningHold: state.openingHold ? { active: !!state.openingHold.active, quiescing: !!state.openingHold.quiescing, motion: !!state.openingHold.motion, reason: state.openingHold.reason || null, timeout: !!state.openingHold.timeout, capS: state.openingHold.capS || 0, phase: state.openingHold.phase || null, holdStretchActive: !!state.openingHold.holdStretchActive, stretchScale: state.openingHold.stretchScale != null ? state.openingHold.stretchScale : 1, stretchTarget: state.openingHold.stretchTarget != null ? state.openingHold.stretchTarget : 1, breakdown: state.openingHold.breakdown || null } : null,\n\t\t\t\t\topeningPlan: state.openingPlan ? { sectors: state.openingPlan.keys.length, layerPairs: state.openingPlan.required.reduce(function (n, r) { return n + (r.layers ? r.layers.length : 0); }, 0), poses: state.openingPlan.posesCount, aspect: Math.round(state.openingPlan.aspect * 1000) / 1000, segments: state.openingPlan.segments ? state.openingPlan.segments.length : 1, segmentEndsS: state.openingPlan.segments ? state.openingPlan.segments.map(function (sg) { return Math.round(sg.endS * 1000) / 1000; }) : [], firstSectors: state.openingPlan.first ? state.openingPlan.first.keys.length : state.openingPlan.keys.length, firstLayerPairs: state.openingPlan.first ? state.openingPlan.first.layerPairs : 0, firstBaseBytes: state.openingPlan.firstBaseBytes || 0, baseBytesTotal: state.openingPlan.baseBytesTotal || 0, holdOrder: state.openingPlan.holdOrder || [] } : null,\n\t\t\t\t},",
		"opening-r3 getState opening metrics",
	);
	// 9. cleanup hooks: dispose, context loss, restore, skipOpening, language updates.
	out = replaceOnce(
		out,
		"\tfunction disposeRuntime(reason) {\n\t\ttry { stopAmbient(\"destroy\"); } catch (_) {}\n\t\tif (state.openingCtl) {",
		"\tfunction disposeRuntime(reason) {\n\t\ttry { stopAmbient(\"destroy\"); } catch (_) {}\n\t\tif (typeof finishOpeningHold === \"function\") { try { finishOpeningHold(\"dispose\"); } catch (_) {} }\n\t\tif (state.openingHoldWarmTimer) { try { clearTimeout(state.openingHoldWarmTimer); } catch (_) {} state.openingHoldWarmTimer = 0; }\n\t\tif (state.openingCtl) {",
		"opening-r3 dispose cleanup",
	);
	out = replaceOnce(
		out,
		"\t\tif (state.openingCtl && state.openingCtl.isActive()) { try { const r = state.openingCtl.interrupt({ now: now(), reason: \"context-lost\" }); openingEventsEmit(r.events); } catch (_) {} state.openingCtl = null;",
		"\t\tif (state.openingCtl && state.openingCtl.isActive()) { try { const r = state.openingCtl.interrupt({ now: now(), reason: \"context-lost\" }); openingEventsEmit(r.events); } catch (_) {} if (typeof finishOpeningHold === \"function\") { try { finishOpeningHold(\"context-lost\"); } catch (_) {} } state.openingCtl = null;",
		"opening-r3 context-lost cleanup",
	);
	out = replaceOnce(
		out,
		"\tstate.openingCtl = null;\n\tstate.heldView = null;",
		"\tstate.openingCtl = null;\n\tif (typeof finishOpeningHold === \"function\") { try { finishOpeningHold(\"restore\"); } catch (_) {} }\n\tstate.heldView = null;",
		"opening-r3 restore cleanup",
	);
	out = replaceOnce(
		out,
		"\t\tskipOpening() { const c = state.openingCtl; if (c && c.isActive()) { suppressAssembly(\"skip-opening\"); const r = c.snapToRest({ now: now(), reason: \"skip\" }); if (r.pose) state.pose = clampPose(r.pose); const rv = resolveViewId(r.opening && r.opening.restView) || state.restView; state.restView = rv; openingEventsEmit(r.events); markActiveView(rv); applyPose(); updateAreaPin(); requestRender(); } return api.getState(); },",
		"\t\tskipOpening() { const c = state.openingCtl; if (c && c.isActive()) { suppressAssembly(\"skip-opening\"); const r = c.snapToRest({ now: now(), reason: \"skip\" }); if (r.pose) state.pose = clampPose(r.pose); const rv = resolveViewId(r.opening && r.opening.restView) || state.restView; state.restView = rv; openingEventsEmit(r.events); if (typeof finishOpeningHold === \"function\") finishOpeningHold(\"skip\"); markActiveView(rv); applyPose(); updateAreaPin(); requestRender(); } return api.getState(); },",
		"opening-r3 skipOpening cleanup",
	);
	out = replaceOnce(
		out,
		"\t\tsetLanguage(lang) {\n\t\t\tstate.language = lang === \"es\" ? \"es\" : \"en\";\n\t\t\tpopulateDashboard();\n\t\t\tev(\"language-change\", { language: state.language });\n\t\t\treturn state.language;\n\t\t},",
		"\t\tsetLanguage(lang) {\n\t\t\tstate.language = lang === \"es\" ? \"es\" : \"en\";\n\t\t\tpopulateDashboard();\n\t\t\tev(\"language-change\", { language: state.language });\n\t\t\tif (typeof updateOpeningProgressLineText === \"function\") { try { updateOpeningProgressLineText(); } catch (_) {} }\n\t\t\treturn state.language;\n\t\t},",
		"opening-r3 setLanguage progress text",
	);
	out = replaceOnce(
		out,
		"\tconst lateArrival = state.ready || sec.attempts > 1 || (sec.firstRequestAt != null && tReady - sec.firstRequestAt > LATE_REVEAL_MS);",
		"\tconst __openingRise = !!(state.openingHold && state.openingHold.active); /* ATLAS-OPENING-R3: during the held opening and its descent, arriving tiles wait for the frame-budgeted rise slot instead of snapping in */\n\tconst lateArrival = !__openingRise && (state.ready || sec.attempts > 1 || (sec.firstRequestAt != null && tReady - sec.firstRequestAt > LATE_REVEAL_MS));",
		"opening-r3 opening hold tile rise",
	);
	out = replaceOnce(
		out,
		"\tif (state.slowFrameDetected) {\n\t\tev(\"assembly-skipped-slow-frame\", { key: sec.key, lastRenderMs: lastRender });\n\t\tsettleNow(sec, tReady, \"slow-frame\");\n\t\treturn;\n\t}",
		"\tif (state.slowFrameDetected && !__openingRise) {\n\t\tev(\"assembly-skipped-slow-frame\", { key: sec.key, lastRenderMs: lastRender });\n\t\tsettleNow(sec, tReady, \"slow-frame\");\n\t\treturn;\n\t}",
		"opening-r3 opening hold slow-frame rise",
	);
	out = replaceOnce(
		out,
		"function baseLoadBudgetEnabled() {\n\tif (state && state.openingHold && state.openingHold.active) return true; /* ATLAS-OPENING-R3: hold and motion use frame-budgeted build/reveal */\n\ttry { return new URLSearchParams(location.search).get(\"baseload\") === \"budget\"; } catch (_) { return false; }\n}",
		"function baseLoadBudgetEnabled() {\n\tif (state && state.openingHold && state.openingHold.active) {\n\t\tif (state.openingHold.quiescing || state.openingHold.motion) return true; /* ATLAS-OPENING-R3: quiesce and motion stay strictly frame-budgeted */\n\t\ttry { if (new URLSearchParams(location.search).get(\"baseload\") === \"budget\") return true; } catch (_) {}\n\t\treturn false; /* ATLAS-OPENING-R3: pre-roll hold keeps pinned base builds unless ?baseload=budget is asked for (forcing budget slicing during the hold measured much slower) */\n\t}\n\ttry { return new URLSearchParams(location.search).get(\"baseload\") === \"budget\"; } catch (_) { return false; }\n}",
		"opening-r3 budget mode only during quiesce/motion",
	);
	out = replaceOnce(
		out,
		"\tconst budget = baseLoadBudgetEnabled();\n\t// baseload=budget keeps the tile hidden until its reveal slot so geometry/texture upload\n\t// is frame-budgeted; with the flag off the pinned runtime shows it immediately.\n\tsec.group.visible = !budget;",
		"\tconst budget = baseLoadBudgetEnabled();\n\tconst __heldRise = typeof openingHeldRise === \"function\" && openingHeldRise();\n\t// baseload=budget keeps the tile hidden until its reveal slot so geometry/texture upload\n\t// is frame-budgeted; with the flag off the pinned runtime shows it immediately. During the\n\t// held opening the default path keeps pinned builds (measured far faster than budget slices\n\t// on a slow renderer) and keeps the tile hidden for the frame-budgeted rise slot.\n\tsec.group.visible = !budget;\n\tif (__heldRise) sec.group.visible = false;",
		"opening-r3 hold rise hidden tile",
	);
	out = replaceOnce(
		out,
		"\tsec.revealAt = state.assembly.startAt + sec.waveDelayMs;\n\tsec.status = \"waiting\";\n\temitRevealProgress(\"schedule\", false);\n\tif (tReady >= sec.revealAt) startSettle(sec, tReady);\n}",
		"\tsec.revealAt = state.assembly.startAt + sec.waveDelayMs;\n\tsec.status = \"waiting\";\n\temitRevealProgress(\"schedule\", false);\n\tif (!__openingRise && tReady >= sec.revealAt) startSettle(sec, tReady);\n}",
		"opening-r3 hold rise waits for frame slot",
	);
	out = replaceOnce(
		out,
		"\tif (baseLoadBudgetEnabled()) sec.group.position.y = -14;\n\tsec.group.visible = true;\n\tretireFallback(sec.key, \"sector-visible\");\n\tstate.assembly.active = true;\n\t// ATLAS-SMOOTH-LOAD: with baseload=budget release this sector's ready layer roots exactly\n\t// as its base group starts rising from -14; their world drop becomes zero, so tile and\n\t// layers ride the same 680 ms rise. Flag off keeps pinned independent layer reveal.\n\tif (baseLoadBudgetEnabled()) {\n\t\ttry { if (typeof _atlasReleaseSectorLayerReveals === \"function\") _atlasReleaseSectorLayerReveals(sec.key, \"base-reveal\"); } catch (_) {}\n\t}",
		"\tconst __settleHeld = typeof openingHeldRise === \"function\" && openingHeldRise();\n\tif (baseLoadBudgetEnabled() || __settleHeld) sec.group.position.y = -14;\n\tsec.group.visible = true;\n\tretireFallback(sec.key, \"sector-visible\");\n\tstate.assembly.active = true;\n\t// ATLAS-SMOOTH-LOAD: with baseload=budget release this sector's ready layer roots exactly\n\t// as its base group starts rising from -14; their world drop becomes zero, so tile and\n\t// layers ride the same 680 ms rise. Flag off keeps pinned independent layer reveal.\n\tif (baseLoadBudgetEnabled()) {\n\t\ttry { if (typeof _atlasReleaseSectorLayerReveals === \"function\") _atlasReleaseSectorLayerReveals(sec.key, \"base-reveal\"); } catch (_) {}\n\t}\n\tif (!baseLoadBudgetEnabled() && __settleHeld) {\n\t\ttry { if (typeof _atlasReleaseSectorLayerReveals === \"function\") _atlasReleaseSectorLayerReveals(sec.key, \"base-reveal\"); } catch (_) {}\n\t}",
		"opening-r3 hold rise paced startSettle",
	);
	out = replaceOnce(
		out,
		"\t\tstate.assembly.active = false;\n\t\temitRevealProgress(\"frame\", false);\n\t\treturn;\n\t}\n\tif (baseLoadBudgetEnabled()) {",
		"\t\tstate.assembly.active = false;\n\t\temitRevealProgress(\"frame\", false);\n\t\treturn;\n\t}\n\tconst __heldPace = (typeof openingHeldRise === \"function\" && openingHeldRise());\n\tif (__heldPace && !baseLoadBudgetEnabled()) {\n\t\t// ATLAS-OPENING-R3: during the held opening, due tiles start outward from the held\n\t\t// camera, at most one per frame; the tile/geometry upload of a new tile never stacks.\n\t\tconst due = [];\n\t\tconst cam = state.view && state.view.camera ? state.view.camera.position : null;\n\t\tfor (const sec of state.sectionStates.values()) {\n\t\t\tif (!sec.group) continue;\n\t\t\tif (sec.status === \"waiting\") {\n\t\t\t\tif (t >= sec.revealAt) {\n\t\t\t\t\tlet st = null;\n\t\t\t\t\ttry { if (typeof _atlasSectorLayerRevealStatus === \"function\") st = _atlasSectorLayerRevealStatus(sec.key); } catch (_) {}\n\t\t\t\t\tif (st && st.attaching > 0 && (t - sec.revealAt) < BASE_LAYER_SYNC_HOLD_MS) { animating = true; continue; }\n\t\t\t\t\tdue.push(sec);\n\t\t\t\t} else animating = true;\n\t\t\t}\n\t\t}\n\t\tif (due.length > 1) {\n\t\t\tconst px = cam ? cam.x : state.pose.x, pz = cam ? cam.z : state.pose.z;\n\t\t\tconst __holdRank = new Map();\n\t\t\tif (state.openingPlan && Array.isArray(state.openingPlan.holdOrder)) state.openingPlan.holdOrder.forEach((k, i) => __holdRank.set(k, i));\n\t\t\tdue.sort((a, b) => {\n\t\t\t\tconst ra = __holdRank.has(a.key) ? __holdRank.get(a.key) : Infinity, rb = __holdRank.has(b.key) ? __holdRank.get(b.key) : Infinity;\n\t\t\t\tif (ra !== rb) return ra - rb;\n\t\t\t\tconst ad = rectDistToPoint(a.meta.bounds, px, pz), bd = rectDistToPoint(b.meta.bounds, px, pz);\n\t\t\t\treturn ad !== bd ? ad - bd : a.rank - b.rank;\n\t\t\t});\n\t\t}\n\t\tif (due.length) {\n\t\t\tstartSettle(due[0], t); if (due.length > 1) animating = true; /* ATLAS-OPENING-R3: one budgeted tile start per frame, never an instant slow-held pop */\n\t\t}\n\t\tfor (const sec of state.sectionStates.values()) {\n\t\t\tif (!sec.group) continue;\n\t\t\tif (sec.status === \"settling\") {\n\t\t\t\tconst u = Math.max(0, Math.min(1, (t - sec.settleStart) / 680));\n\t\t\t\tconst e = 1 - Math.pow(1 - u, 3);\n\t\t\t\tsec.group.position.y = sec.settleFrom * (1 - e);\n\t\t\t\tif (state.metrics.firstGeographyAt == null && sec.group.visible) {\n\t\t\t\t\tstate.metrics.firstGeographyAt = now();\n\t\t\t\t\tev(\"first-geography\", { key: sec.key, rank: sec.rank, msSinceLoadStart: Math.round(now() - (state.assembly.startAt || now())) });\n\t\t\t\t}\n\t\t\t\tif (u >= 1) settleNow(sec, t, \"settled\"); else { animating = true; state.shadowDirty = true; }\n\t\t\t}\n\t\t}\n\t} else if (baseLoadBudgetEnabled()) {",
		"opening-r3 hold rise paced updateAssembly",
	);
	out = replaceOnce(
		out,
		"\tif (baseLoadBudgetEnabled()) {\n\t\ttry { if (typeof _atlasReleaseSectorLayerReveals === \"function\") _atlasReleaseSectorLayerReveals(sec.key, \"base-settled\"); } catch (_) {}\n\t}",
		"\tif (baseLoadBudgetEnabled()) {\n\t\ttry { if (typeof _atlasReleaseSectorLayerReveals === \"function\") _atlasReleaseSectorLayerReveals(sec.key, \"base-settled\"); } catch (_) {}\n\t}\n\tif (!baseLoadBudgetEnabled() && typeof openingHeldRise === \"function\" && openingHeldRise()) {\n\t\ttry { if (typeof _atlasReleaseSectorLayerReveals === \"function\") _atlasReleaseSectorLayerReveals(sec.key, \"base-settled\"); } catch (_) {}\n\t}",
		"opening-r3 hold rise settleNow release",
	);
	// 9b. per-sector worker timings + main-thread build time feed the hold wire/build breakdown.
	out = replaceOnce(
		out,
		"function installSectorArtifact(sec, msg, art, t0, t1, buildMs) {\n\tif (!state.sectionStates || state.sectionStates.get(sec.key) !== sec) return;\n\tart.buildMs = buildMs;",
		"function installSectorArtifact(sec, msg, art, t0, t1, buildMs) {\n\tif (!state.sectionStates || state.sectionStates.get(sec.key) !== sec) return;\n\tsec.buildMs = buildMs;\n\tif (msg && msg.timing) sec.timing = msg.timing;\n\tart.buildMs = buildMs;",
		"opening-r3 sector timing capture",
	);
	// 9c. heavy base roof-batch merge must not run inside a motion frame while the opening moves.
	out = replaceOnce(
		out,
		"\tawait __by(\"roof\");\n\t// rooftop diversity kit: batch embedded in this sector bundle, attached synchronously as a child",
		"\tawait __by(\"roof\");\n\tif (typeof openingDeferHeavyWork === \"function\") { try { await openingDeferHeavyWork(); } catch (_) {} }\n\t// rooftop diversity kit: batch embedded in this sector bundle, attached synchronously as a child",
		"opening-r3 base roof motion deferral",
	);

	// First fetches follow the hold order even before the world is marked ready: the
	// opening plan's sectors are the foreground, so pumpLoad must not stop at a
	// non-core hold-first sector and stall the pre-roll.
	out = replaceOnce(
		out,
		"\t\t\t\t// hold non-priority sectors until the foreground core sectors are settled and the app is interactive\n\t\t\t\tif (!state.ready && !s.core) break;",
		"\t\t\t\t// hold non-priority sectors until the foreground core sectors are settled and the app is interactive\n\t\t\t\t// ATLAS-OPENING-R3: opening plan sectors are the foreground and load in hold order before ready\n\t\t\t\tif (!state.ready && !s.core && !(state.openingPlan && state.openingPlan.keySet && state.openingPlan.keySet.has(key))) break;",
		"opening-r3 pumpLoad barrier allows opening plan sectors",
	);
	return out;
}


/* ------------------------------------------------------------------ ATLAS-OPENING-R3 fallback coverage */
const OPENING_FALLBACK_NATIVE = `
// ATLAS-OPENING-R3: fallback-first opening coverage. All 56 384 px fallback tiles are
// fetched before any sector bundle, assembled into one seam-feathered world atlas and
// draped below the terrain so the pre-roll reads as Tulum from the first non-splash frame.
const OPENING_FALLBACK_ATLAS_CELL = 384;
const OPENING_FALLBACK_FEATHER_PX = 10;
const OPENING_FALLBACK_FADE_MS = 480;
const OPENING_FALLBACK_SETTLE_MS = 680;
const OPENING_FALLBACK_SETTLE_FROM_U = 0.5;
const OPENING_FALLBACK_GATE_MAX_MS = 12000;
const OPENING_FALLBACK_Y = -0.4;
const OPENING_SKIRT_METERS = 2000;
const OPENING_SKIRT_BAND = 400;
function openingFallbackPending() {
	const fb = state.openingFallback;
	return !!(fb && fb.start && !fb.done);
}
function openingFallbackGate() { return openingFallbackPending(); }
function openingFallbackCellGeometry(u0, v0, u1, v1) {
	const g = new THREE.BufferGeometry();
	const size = 1600, y = 0;
	const pos = new Float32Array([0, y, 0, 0, y, size, size, y, 0, size, y, size]);
	const uv = new Float32Array([u0, v0, u0, v1, u1, v0, u1, v1]);
	const nrm = new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]);
	g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
	g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
	g.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
	g.setIndex([0, 1, 2, 2, 1, 3]);
	g.computeBoundingBox(); g.computeBoundingSphere();
	return g;
}
function openingFeatherAtlas(ctx, W, H, cols, rows, S) {
	const R = OPENING_FALLBACK_FEATHER_PX;
	if (!ctx || !(R > 0) || W < 4 || H < 4) return;
	const featherX = function (X) {
		const x0 = Math.max(0, X - 2 * R), x1 = Math.min(W, X + 2 * R);
		if (x1 - x0 < 3) return;
		const w = x1 - x0;
		const img = ctx.getImageData(x0, 0, w, H);
		const src = new Uint8ClampedArray(img.data);
		const out = img.data;
		const prefR = new Float64Array(w + 1), prefG = new Float64Array(w + 1), prefB = new Float64Array(w + 1);
		const xs = Math.max(0, X - R - x0), xe = Math.min(w - 1, X + R - x0);
		for (let y = 0; y < H; y++) {
			const row = y * w * 4;
			prefR[0] = 0; prefG[0] = 0; prefB[0] = 0;
			for (let x = 0; x < w; x++) {
				const o = row + x * 4;
				prefR[x + 1] = prefR[x] + src[o];
				prefG[x + 1] = prefG[x] + src[o + 1];
				prefB[x + 1] = prefB[x] + src[o + 2];
			}
			for (let x = xs; x <= xe; x++) {
				const gx = x0 + x, dist = Math.abs(gx - X);
				const wt = dist >= R ? 0 : Math.min(1, (R - dist) / Math.max(1, R * 0.45));
				if (wt <= 0) continue;
				const a = Math.max(0, x - R), b = Math.min(w - 1, x + R), inv = 1 / (b - a + 1);
				const o = row + x * 4;
				const br = (prefR[b + 1] - prefR[a]) * inv, bg = (prefG[b + 1] - prefG[a]) * inv, bb = (prefB[b + 1] - prefB[a]) * inv;
				out[o] = Math.round(src[o] * (1 - wt) + br * wt);
				out[o + 1] = Math.round(src[o + 1] * (1 - wt) + bg * wt);
				out[o + 2] = Math.round(src[o + 2] * (1 - wt) + bb * wt);
			}
		}
		ctx.putImageData(img, x0, 0);
	};
	for (let c = 1; c < cols; c++) featherX(c * S);
	const featherY = function (Y) {
		const y0 = Math.max(0, Y - 2 * R), y1 = Math.min(H, Y + 2 * R);
		if (y1 - y0 < 3) return;
		const h = y1 - y0;
		const img = ctx.getImageData(0, y0, W, h);
		const src = new Uint8ClampedArray(img.data);
		const out = img.data;
		const prefR = new Float64Array(h + 1), prefG = new Float64Array(h + 1), prefB = new Float64Array(h + 1);
		const ys = Math.max(0, Y - R - y0), ye = Math.min(h - 1, Y + R - y0);
		for (let x = 0; x < W; x++) {
			prefR[0] = 0; prefG[0] = 0; prefB[0] = 0;
			for (let y = 0; y < h; y++) {
				const o = (y * W + x) * 4;
				prefR[y + 1] = prefR[y] + src[o];
				prefG[y + 1] = prefG[y] + src[o + 1];
				prefB[y + 1] = prefB[y] + src[o + 2];
			}
			for (let y = ys; y <= ye; y++) {
				const gy = y0 + y, dist = Math.abs(gy - Y);
				const wt = dist >= R ? 0 : Math.min(1, (R - dist) / Math.max(1, R * 0.45));
				if (wt <= 0) continue;
				const a = Math.max(0, y - R), b = Math.min(h - 1, y + R), inv = 1 / (b - a + 1);
				const o = (y * W + x) * 4;
				const br = (prefR[b + 1] - prefR[a]) * inv, bg = (prefG[b + 1] - prefG[a]) * inv, bb = (prefB[b + 1] - prefB[a]) * inv;
				out[o] = Math.round(src[o] * (1 - wt) + br * wt);
				out[o + 1] = Math.round(src[o + 1] * (1 - wt) + bg * wt);
				out[o + 2] = Math.round(src[o + 2] * (1 - wt) + bb * wt);
			}
		}
		ctx.putImageData(img, 0, y0);
	};
	for (let r = 1; r < rows; r++) featherY(r * S);
}
function openingSkirtTri(d, B) {
	const p = B * 2;
	const t = ((d % p) + p) % p;
	return B - Math.abs(B - t);
}
function openingSkirtSampleAxis(c, lo, hi, B) {
	if (c < lo) return lo + openingSkirtTri(lo - c, B);
	if (c > hi) return hi - openingSkirtTri(c - hi, B);
	return c;
}
function openingSkirtGeometry(box, flags, band, reach, y, texBox) {
	const loX = box[0], loZ = box[1], hiX = box[2], hiZ = box[3];
	const tMinX = texBox[0], tMinZ = texBox[1], tSpanX = texBox[2], tSpanZ = texBox[3];
	const segs = Math.max(1, Math.round(reach / band));
	const pos = [], nrm = [], uvs = [], idx = [];
	const addQuad = function (xa, za, xb, zb) {
		const x0 = Math.min(xa, xb), x1 = Math.max(xa, xb), z0 = Math.min(za, zb), z1 = Math.max(za, zb);
		const sx0 = openingSkirtSampleAxis(x0, loX, hiX, band), sx1 = openingSkirtSampleAxis(x1, loX, hiX, band);
		const sz0 = openingSkirtSampleAxis(z0, loZ, hiZ, band), sz1 = openingSkirtSampleAxis(z1, loZ, hiZ, band);
		const u0 = (sx0 - tMinX) / tSpanX, u1 = (sx1 - tMinX) / tSpanX;
		const v0 = (sz0 - tMinZ) / tSpanZ, v1 = (sz1 - tMinZ) / tSpanZ;
		const b = pos.length / 3;
		pos.push(x0, y, z0, x0, y, z1, x1, y, z0, x1, y, z1);
		nrm.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
		uvs.push(u0, v0, u0, v1, u1, v0, u1, v1);
		idx.push(b, b + 1, b + 2, b + 2, b + 1, b + 3);
	};
	if (flags.w) for (let i = 0; i < segs; i++) addQuad(loX - (i + 1) * band, loZ, loX - i * band, hiZ);
	if (flags.e) for (let i = 0; i < segs; i++) addQuad(hiX + i * band, loZ, hiX + (i + 1) * band, hiZ);
	if (flags.n) for (let i = 0; i < segs; i++) addQuad(loX, loZ - (i + 1) * band, hiX, loZ - i * band);
	if (flags.s) for (let i = 0; i < segs; i++) addQuad(loX, hiZ + i * band, hiX, hiZ + (i + 1) * band);
	if (flags.w && flags.n) for (let i = 0; i < segs; i++) for (let j = 0; j < segs; j++) addQuad(loX - (i + 1) * band, loZ - (j + 1) * band, loX - i * band, loZ - j * band);
	if (flags.e && flags.n) for (let i = 0; i < segs; i++) for (let j = 0; j < segs; j++) addQuad(hiX + i * band, loZ - (j + 1) * band, hiX + (i + 1) * band, loZ - j * band);
	if (flags.w && flags.s) for (let i = 0; i < segs; i++) for (let j = 0; j < segs; j++) addQuad(loX - (i + 1) * band, hiZ + j * band, loX - i * band, hiZ + (j + 1) * band);
	if (flags.e && flags.s) for (let i = 0; i < segs; i++) for (let j = 0; j < segs; j++) addQuad(hiX + i * band, hiZ + j * band, hiX + (i + 1) * band, hiZ + (j + 1) * band);
	const g = new THREE.BufferGeometry();
	g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(pos), 3));
	g.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(nrm), 3));
	g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(uvs), 2));
	g.setIndex(idx);
	g.computeBoundingBox(); g.computeBoundingSphere();
	return g;
}
// ATLAS-OPENING-R3: 2 km skirt beyond the world extent; the outermost OPENING_SKIRT_BAND
// metres of the edge tile are mirrored outward in 400 m bands so jungle/road grain continues
// instead of stretching into stripes, and alpha fades to the far-ground plane over 2 km.
function openingSectorSkirtFlags(sec) {
	const b = sec && sec.meta && sec.meta.bounds;
	if (!b) return null;
	const flags = {
		w: Math.abs(b[0] + 4800) < 1, e: Math.abs(b[2] - 6400) < 1,
		n: Math.abs(b[1] + 6400) < 1, s: Math.abs(b[3] - 6400) < 1,
	};
	return (flags.w || flags.e || flags.n || flags.s) ? flags : null;
}
function openingAttachSectorSkirt(sec, tex, group, ownGeometries, ownMaterials) {
	if (!sec || !sec.meta || !group || !tex) return;
	const flags = openingSectorSkirtFlags(sec);
	if (!flags) return;
	const geom = openingSkirtGeometry([0, 0, 1600, 1600], flags, OPENING_SKIRT_BAND, OPENING_SKIRT_METERS, 0, [0, 0, 1600, 1600]);
	const mat = new THREE.MeshStandardMaterial({ name: "skirt-ground:" + sec.key, map: tex, color: 0xffffff, roughness: 0.97, metalness: 0.0, transparent: true, opacity: 1 });
	patchGroundMaterial(mat, { noCoverFade: true, skirtMeters: OPENING_SKIRT_METERS });
	const mesh = new THREE.Mesh(geom, mat);
	mesh.name = "skirt:" + sec.key; mesh.receiveShadow = false; mesh.castShadow = false; mesh.frustumCulled = true; mesh.renderOrder = -1;
	group.add(mesh);
	ownGeometries.push(geom); ownMaterials.push(mat);
	sec.skirtMesh = mesh; sec.skirtMat = mat;
	ev("sector-skirt-ready", { key: sec.key, meters: OPENING_SKIRT_METERS, band: OPENING_SKIRT_BAND, quads: geom.getAttribute("position").count / 4 });
}
function openingBuildFallbackSkirt() {
	const fb = state.openingFallback;
	if (!fb || !fb.atlasTex || fb.skirtMesh || !state.fallbackRoot) return;
	const geom = openingSkirtGeometry([-4800, -6400, 6400, 6400], { w: true, e: true, n: true, s: true }, OPENING_SKIRT_BAND, OPENING_SKIRT_METERS, OPENING_FALLBACK_Y, [-4800, -6400, 11200, 12800]);
	const mat = new THREE.MeshStandardMaterial({ name: "fallback-skirt", map: fb.atlasTex, color: 0xffffff, roughness: 0.97, metalness: 0.0, transparent: true, opacity: 1 });
	patchGroundMaterial(mat, { noCoverFade: true, skirtMeters: OPENING_SKIRT_METERS });
	const mesh = new THREE.Mesh(geom, mat);
	mesh.name = "fallback-skirt"; mesh.receiveShadow = false; mesh.castShadow = false; mesh.frustumCulled = true; mesh.renderOrder = -1; mesh.visible = true;
	state.fallbackRoot.add(mesh);
	fb.skirtMesh = mesh; fb.skirtMaterial = mat;
	ev("fallback-skirt-ready", { meters: OPENING_SKIRT_METERS, band: OPENING_SKIRT_BAND, quads: geom.getAttribute("position").count / 4, y: OPENING_FALLBACK_Y });
}
function openingBuildFallbackAtlas() {
	const fb = state.openingFallback;
	if (!fb || fb.atlasTex || !state.fallbacks || !state.sectionStates) return;
	const list = [];
	let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
	for (const rec of state.fallbacks.values()) {
		if (!rec || !rec.opening || rec.status !== "ready" || !rec.texture || !rec.texture.image) continue;
		const sec = state.sectionStates.get(rec.key);
		if (!sec || !sec.meta || !sec.meta.bounds) continue;
		const b = sec.meta.bounds;
		minX = Math.min(minX, b[0]); minZ = Math.min(minZ, b[1]);
		maxX = Math.max(maxX, b[2]); maxZ = Math.max(maxZ, b[3]);
		list.push({ key: rec.key, sec, rec, b });
	}
	if (!list.length) { ev("fallback-atlas-empty", { total: fb.total }); return; }
	const S = OPENING_FALLBACK_ATLAS_CELL;
	const cols = Math.max(1, Math.round((maxX - minX) / 1600));
	const rows = Math.max(1, Math.round((maxZ - minZ) / 1600));
	const W = cols * S, H = rows * S;
	let canvas = null, ctx = null;
	try {
		canvas = document.createElement("canvas");
		canvas.width = W; canvas.height = H;
		ctx = canvas.getContext("2d", { willReadFrequently: true });
	} catch (err) { ctx = null; ev("fallback-atlas-error", { error: String((err && err.message) || err) }); }
	if (!ctx) return;
	const t0 = now();
	for (const it of list) {
		const col = Math.max(0, Math.round((it.b[0] - minX) / 1600));
		const row = Math.max(0, Math.round((it.b[1] - minZ) / 1600));
		try { ctx.drawImage(it.rec.texture.image, col * S, row * S, S, S); } catch (_) {}
		try { it.rec.texture.dispose(); } catch (_) {}
		it.rec.texture = null;
	}
	try { openingFeatherAtlas(ctx, W, H, cols, rows, S); } catch (err) { ev("fallback-atlas-feather-error", { error: String((err && err.message) || err) }); }
	const tex = new THREE.CanvasTexture(canvas);
	tex.colorSpace = THREE.SRGBColorSpace;
	tex.flipY = false;
	tex.wrapS = THREE.ClampToEdgeWrapping; tex.wrapT = THREE.ClampToEdgeWrapping;
	tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearMipmapLinearFilter;
	tex.generateMipmaps = true; tex.anisotropy = state.profile === "phone" ? 2 : 4;
	tex.needsUpdate = true;
	fb.atlasTex = tex; fb.atlasCanvas = canvas; fb.cols = cols; fb.rows = rows; fb.cell = S; fb.minX = minX; fb.minZ = minZ;
	let meshes = 0;
	for (const it of list) {
		const rec = it.rec;
		if (!rec || rec.mesh) continue;
		const col = Math.max(0, Math.round((it.b[0] - minX) / 1600));
		const row = Math.max(0, Math.round((it.b[1] - minZ) / 1600));
		const u0 = col / cols, u1 = (col + 1) / cols, v0 = row / rows, v1 = (row + 1) / rows;
		const mat = new THREE.MeshStandardMaterial({ name: "fallback-ground:" + it.key, map: tex, color: 0xffffff, roughness: 0.97, metalness: 0.0, transparent: true, opacity: 1 });
		patchGroundMaterial(mat, { noCoverFade: true });
		const geom = openingFallbackCellGeometry(u0, v0, u1, v1);
		const mesh = new THREE.Mesh(geom, mat);
		mesh.name = "fallback:" + it.key;
		mesh.position.set(it.b[0], OPENING_FALLBACK_Y, it.b[1]);
		mesh.receiveShadow = false; mesh.castShadow = false; mesh.frustumCulled = true; mesh.renderOrder = -1;
		mesh.visible = false;
		state.fallbackRoot.add(mesh);
		rec.material = mat; rec.geometry = geom; rec.mesh = mesh; rec.usesAtlas = true; rec.status = "ready"; rec.loadedAt = rec.loadedAt || now();
		meshes++;
	}
	try { openingBuildFallbackSkirt(); } catch (_) {}
	fb.meshes = meshes;
	state.metrics.fallbackAtlasMs = Math.round(now() - t0);
	ev("fallback-atlas-ready", { meshes: meshes, cols: cols, rows: rows, cell: S, featherPx: OPENING_FALLBACK_FEATHER_PX, ms: state.metrics.fallbackAtlasMs });
	state.metrics.fallbackAtlas = { meshes: meshes, cols: cols, rows: rows, cell: S, featherPx: OPENING_FALLBACK_FEATHER_PX, atlasMs: state.metrics.fallbackAtlasMs };
}
function openingNoteFallbackLoaded(key, ok) {
	const fb = state.openingFallback;
	if (!fb || !fb.start || fb.done) return;
	const rec = state.fallbacks && state.fallbacks.get(key);
	if (!rec || !rec.opening || rec._loadNoted) return;
	rec._loadNoted = true;
	if (ok) fb.loaded++; else fb.failed++;
	if (fb.loaded + fb.failed >= fb.total && fb.total > 0) openingCompleteFallbackPreload("complete");
}
function openingCompleteFallbackPreload(reason) {
	const fb = state.openingFallback;
	if (!fb || !fb.start || fb.done) return;
	fb.done = true;
	fb.doneAt = now();
	fb.doneReason = reason || "complete";
	if (fb.gateTimer) { try { clearTimeout(fb.gateTimer); } catch (_) {} fb.gateTimer = 0; }
	try { if (!fb.atlasTex) openingBuildFallbackAtlas(); } catch (err) { ev("fallback-atlas-error", { error: String((err && err.message) || err) }); }
	state.metrics.fallbackCoverageMs = Math.round(fb.doneAt - fb.startedAt);
	state.metrics.fallbackCoverage = { loaded: fb.loaded, failed: fb.failed, total: fb.total, ms: Math.round(fb.doneAt - fb.startedAt), meshes: fb.meshes || 0, reason: fb.doneReason };
	ev("fallback-cover-ready", { loaded: fb.loaded, failed: fb.failed, total: fb.total, ms: Math.round(fb.doneAt - fb.startedAt), meshes: fb.meshes || 0, reason: fb.doneReason });
	try { updateOpeningProgressLineText(); } catch (_) {}
	if (state.view && state.openingHold && state.openingHold.active && !state.openingHold.motion) {
		try { state.openingSlowRenderNow = true; requestRender(); } catch (_) {} finally { state.openingSlowRenderNow = false; }
	}
	if (state.openingPlan) { try { pumpLoad(); } catch (_) {} }
	else if (state.bootLoadGateOpen) { try { pumpLoad(); } catch (_) {} }
}
function openingStartFallbackPreload() {
	const fb = state.openingFallback || (state.openingFallback = { start: false, done: false });
	if (fb.start) return;
	fb.start = true; fb.done = false; fb.doneAt = null; fb.doneReason = null;
	fb.startedAt = now(); fb.loaded = 0; fb.failed = 0; fb.total = 0;
	fb.atlasTex = null; fb.atlasCanvas = null; fb.cols = 0; fb.rows = 0; fb.cell = 0; fb.minX = 0; fb.minZ = 0; fb.meshes = 0;
	if (!state.sectionStates) { fb.done = true; return; }
	let total = 0;
	for (const sec of state.sectionStates.values()) {
		if (!sec) continue;
		try { ensureFallback(sec, true); } catch (_) {}
		const rec = state.fallbacks && state.fallbacks.get(sec.key);
		if (rec && rec.opening) total++;
	}
	fb.total = total;
	ev("fallback-preload-start", { total: total });
	if (total === 0) { openingCompleteFallbackPreload("empty"); return; }
	try { fb.gateTimer = setTimeout(function () { if (state.openingFallback === fb && fb.start && !fb.done) openingCompleteFallbackPreload("timeout"); }, OPENING_FALLBACK_GATE_MAX_MS); } catch (_) { fb.gateTimer = 0; }
}
`;
function transformOpeningFallback(src) {
	let out = src;
	// 0. the 2 km skirt replaces the old settled world-extent cover feather: keep the
	// cover-fade uniform at 0 so ground runs opaque to the extent edge and the skirt owns the fade.
	const coverInitOld = "uCoverBBox: { value: new THREE.Vector4(-4800, -6400, 11200, 12800) }, uCoverFade: { value: 0.085 }";
	if (!out.includes(coverInitOld)) throw new Error("transformOpeningFallback: missing uCoverFade initializer");
	out = out.split(coverInitOld).join("uCoverBBox: { value: new THREE.Vector4(-4800, -6400, 11200, 12800) }, uCoverFade: { value: 0.0 }");
	// 1. state fields for the fallback preload gate and progress line deferral.
	out = replaceOnce(
		out,
		"\tfallbackActiveKeys: [],\n",
		"\tfallbackActiveKeys: [],\n\topeningFallback: { start: false, done: false, startedAt: 0, doneAt: null, total: 0, loaded: 0, failed: 0, gateTimer: 0, atlasTex: null, atlasCanvas: null, cols: 0, rows: 0, cell: 0, minX: 0, minZ: 0, meshes: 0, doneReason: null, coverFadeBase: null, skirtMesh: null, skirtMaterial: null },\n\topeningProgressRequested: false,\n",
		"opening-fallback state fields",
	);
	// 2. helper block (atlas assembly, feathering, preload gate, progress splash guard).
	out = replaceOnce(out, "function initPowerWatch() {", OPENING_FALLBACK_NATIVE + "\nfunction initPowerWatch() {", "opening-fallback helper block");
	// 3. ground shader: fallback coverage is opaque across the world extent (no outer cover fade)
	// while full sectors keep the existing settle-edge feather.
	out = replaceOnce(out, "function patchGroundMaterial(mat) {", "function patchGroundMaterial(mat, opts) {", "opening-fallback patchGroundMaterial signature");
	out = replaceOnce(
		out,
		"\t\tshader.uniforms.uCoverFade = WORLD_U.uCoverFade;",
		"\t\tshader.uniforms.uCoverFade = (opts && opts.noCoverFade) ? { value: 0.0 } : WORLD_U.uCoverFade;",
		"opening-fallback cover fade uniform",
	);
	out = replaceOnce(
		out,
		"\tdiffuseColor.a *= smoothstep(0.0, uCoverFade, cedge);",
		"\tdiffuseColor.a *= uCoverFade > 0.0 ? smoothstep(0.0, uCoverFade, cedge) : 1.0;",
		"opening-fallback cover fade shader guard",
	);
	out = replaceOnce(
		out,
		"\t\tshader.uniforms.uCoverFade = (opts && opts.noCoverFade) ? { value: 0.0 } : WORLD_U.uCoverFade;",
		"\t\tshader.uniforms.uCoverFade = (opts && opts.noCoverFade) ? { value: 0.0 } : WORLD_U.uCoverFade;\n\t\tshader.uniforms.uSkirtFade = (opts && opts.skirtMeters) ? { value: opts.skirtMeters } : { value: 0.0 };",
		"opening-fallback skirt fade uniform value",
	);
	out = replaceOnce(
		out,
		"uniform vec4 uCoverBBox;\\nuniform float uCoverFade;\\nuniform sampler2D uGroundCoastField;",
		"uniform vec4 uCoverBBox;\\nuniform float uCoverFade;\\nuniform float uSkirtFade;\\nuniform sampler2D uGroundCoastField;",
		"opening-fallback skirt fade uniform declaration",
	);
	out = replaceOnce(
		out,
		"\tdiffuseColor.a *= uCoverFade > 0.0 ? smoothstep(0.0, uCoverFade, cedge) : 1.0;",
		"\tdiffuseColor.a *= uCoverFade > 0.0 ? smoothstep(0.0, uCoverFade, cedge) : 1.0;\n\tfloat skDist = max(max(uCoverBBox.x - vCityGPos.x, vCityGPos.x - (uCoverBBox.x + uCoverBBox.z)), max(uCoverBBox.y - vCityGPos.z, vCityGPos.z - (uCoverBBox.y + uCoverBBox.w)));\n\tfloat skD = max(0.0, skDist);\n\tdiffuseColor.a *= uSkirtFade > 0.0 ? (1.0 - smoothstep(0.0, uSkirtFade, skD)) : 1.0;\n\tif (uSkirtFade > 0.0) {\n\t\tfloat skN1 = sin(vCityGPos.x * 0.0021 + sin(vCityGPos.z * 0.0017) * 2.0) * sin(vCityGPos.z * 0.0026 + sin(vCityGPos.x * 0.0019) * 1.8);\n\t\tfloat skN2 = sin(vCityGPos.x * 0.0063 + vCityGPos.z * 0.0041 + sin(vCityGPos.z * 0.01) * 0.7) * sin(vCityGPos.z * 0.0077 - vCityGPos.x * 0.0052);\n\t\tfloat skMask = clamp(0.5 + 0.3 * skN1 + 0.2 * skN2, 0.0, 1.0);\n\t\tdiffuseColor.rgb *= mix(0.84, 1.12, skMask);\n\t\tvec3 skAvg = textureLod(map, vMapUv, 5.0).rgb;\n\t\tfloat skLuma = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));\n\t\tfloat skRamp = smoothstep(0.0, 60.0, skD);\n\t\tfloat skNear = skRamp * (1.0 - smoothstep(60.0, 1200.0, skD));\n\t\tfloat skFar = 1.0 - smoothstep(0.0, uSkirtFade, skD);\n\t\tfloat skFade = max(skNear * 0.75, 0.14 * skRamp * (0.6 + 0.4 * skFar));\n\t\tfloat skDev = length(diffuseColor.rgb - skAvg) / max(length(skAvg), 0.03);\n\t\tfloat skGap = diffuseColor.g - diffuseColor.r;\n\t\tfloat skRoad = max(smoothstep(0.42, 0.92, skDev), smoothstep(0.09, 0.18, skLuma) * (1.0 - smoothstep(0.02, 0.05, skGap)));\n\t\tfloat skRoadFade = skRoad * skRamp * (0.94 + 0.04 * skNear);\n\t\tfloat skBlend = clamp(max(skFade, skRoadFade), 0.0, 0.97);\n\t\tdiffuseColor.rgb = mix(diffuseColor.rgb, skAvg, skBlend);\n\t\tdiffuseColor.rgb = mix(diffuseColor.rgb, skAvg * 0.9, skRoad * skRamp * 0.35);\n\t\tfloat skPostLuma = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));\n\t\tdiffuseColor.rgb = mix(diffuseColor.rgb, vec3(skPostLuma), skRoad * skRamp * 0.30);\n\t}",
		"opening-fallback skirt fade shader alpha",
	);
	// 4. fallback subsystem: atlas drape, fade crossfade and deferred retirement.
	out = replaceRegion(
		out,
		"// ------------------------------------------------------------------ provisional coverage for missing sectors",
		"function checkReady(t) {",
		`// ------------------------------------------------------------------ provisional coverage for missing sectors
// ATLAS-OPENING-R3: opening fallback coverage is a seam-feathered atlas draped below the
// terrain; full sectors crossfade over it (ground first, buildings/canopy rising) and the
// fallback is retired only after the fade completes.
function sectorFullVisible(sec) { return !!(sec && sec.group && sec.group.visible && sec.status === "active" && !sec.fallbackFade); }
function maybeDisposeFallbackAtlas() {
	const fb = state.openingFallback;
	if (!fb || !fb.atlasTex) return;
	if (state.fallbacks) {
		for (const rec of state.fallbacks.values()) if (rec && rec.usesAtlas) return;
	}
	if (fb.skirtMesh) {
		try { fb.skirtMesh.visible = false; if (fb.skirtMesh.parent) fb.skirtMesh.parent.remove(fb.skirtMesh); } catch (_) {}
		try { fb.skirtMesh.geometry.dispose(); } catch (_) {}
		try { fb.skirtMesh.material.dispose(); } catch (_) {}
		fb.skirtMesh = null; fb.skirtMaterial = null;
		ev("fallback-skirt-retired", { reason: "atlas-disposed" });
	}
	try { fb.atlasTex.dispose(); } catch (_) {}
	fb.atlasTex = null; fb.atlasCanvas = null;
}
function retireFallback(key, reason) {
	const rec = state.fallbacks && state.fallbacks.get(key);
	if (!rec) return;
	if (rec.mesh) { try { rec.mesh.visible = false; if (rec.mesh.parent) rec.mesh.parent.remove(rec.mesh); } catch (_) {} }
	if (rec.geometry) { try { rec.geometry.dispose(); } catch (_) {} }
	if (rec.material) { try { rec.material.dispose(); } catch (_) {} }
	if (rec.texture) { try { rec.texture.dispose(); } catch (_) {} }
	state.fallbacks.delete(key);
	state.metrics.fallbackRetired = (state.metrics.fallbackRetired || 0) + 1;
	ev("fallback-retired", { key, reason: reason || "covered" });
	maybeDisposeFallbackAtlas();
}
function clearFallbacks(reason) {
	if (!state.fallbacks) return;
	for (const key of [...state.fallbacks.keys()]) retireFallback(key, reason || "clear");
	state.fallbackActiveKeys = [];
	if (state.sectionStates) for (const sec of state.sectionStates.values()) { if (sec) sec.fallbackFade = null; }
	maybeDisposeFallbackAtlas();
}
function ensureFallback(sec, opening) {
	if (!state.fallbacks || state.fallbacks.has(sec.key) || !state.view || !state.fallbackRoot) return;
	const rec = { key: sec.key, status: "loading", mesh: null, texture: null, material: null, geometry: null, opening: !!opening, usesAtlas: false, _loadNoted: false, startedAt: now(), url: ASSET_BASE + "fallback/sector_" + sec.key + ".webp" };
	state.fallbacks.set(sec.key, rec);
	state.metrics.fallbackRequests = (state.metrics.fallbackRequests || 0) + 1;
	if (!state.fallbackLoader) state.fallbackLoader = new THREE.TextureLoader();
	state.fallbackLoader.load(rec.url, (tex) => {
		if (!state.fallbacks || state.fallbacks.get(sec.key) !== rec) { try { tex.dispose(); } catch (_) {} return; }
		if (sectorFullVisible(sec) || !state.view || !state.fallbackRoot) {
			try { tex.dispose(); } catch (_) {}
			state.fallbacks.delete(sec.key);
			if (rec.opening && typeof openingNoteFallbackLoaded === "function") { try { openingNoteFallbackLoaded(sec.key, true); } catch (_) {} }
			return;
		}
		tex.colorSpace = THREE.SRGBColorSpace;
		tex.flipY = false;
		tex.wrapS = THREE.ClampToEdgeWrapping; tex.wrapT = THREE.ClampToEdgeWrapping;
		tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearMipmapLinearFilter;
		tex.generateMipmaps = true; tex.anisotropy = state.profile === "phone" ? 2 : 4;
		tex.needsUpdate = true;
		if (rec.opening) {
			rec.texture = tex; rec.status = "ready"; rec.loadedAt = now();
			state.metrics.fallbackLoaded = (state.metrics.fallbackLoaded || 0) + 1;
			ev("fallback-loaded", { key: sec.key, ms: Math.round(rec.loadedAt - rec.startedAt), opening: true });
			if (typeof openingNoteFallbackLoaded === "function") { try { openingNoteFallbackLoaded(sec.key, true); } catch (_) {} }
			return;
		}
		const mat = new THREE.MeshStandardMaterial({ name: "fallback-ground:" + sec.key, map: tex, color: 0xffffff, roughness: 0.97, metalness: 0.0, transparent: true, opacity: 1 });
		patchGroundMaterial(mat);
		const b = sec.meta.bounds;
		const mesh = new THREE.Mesh(SECTOR_GROUND_GEOM, mat);
		mesh.name = "fallback:" + sec.key;
		mesh.position.set(b[0], OPENING_FALLBACK_Y, b[1]);
		mesh.receiveShadow = false; mesh.castShadow = false; mesh.frustumCulled = true; mesh.renderOrder = -1;
		mesh.visible = false;
		state.fallbackRoot.add(mesh);
		rec.texture = tex; rec.material = mat; rec.mesh = mesh; rec.status = "ready"; rec.loadedAt = now();
		state.metrics.fallbackLoaded = (state.metrics.fallbackLoaded || 0) + 1;
		ev("fallback-loaded", { key: sec.key, ms: Math.round(rec.loadedAt - rec.startedAt), opening: false });
		requestRender();
	}, undefined, (err) => {
		if (!state.fallbacks || state.fallbacks.get(sec.key) !== rec) return;
		rec.status = "error"; rec.error = String((err && err.message) || err || "load failed");
		state.metrics.fallbackFailed = (state.metrics.fallbackFailed || 0) + 1;
		ev("fallback-failed", { key: sec.key, error: rec.error, opening: !!rec.opening });
		if (rec.opening && typeof openingNoteFallbackLoaded === "function") { try { openingNoteFallbackLoaded(sec.key, false); } catch (_) {} }
	});
}
const _fallbackFrustum = new THREE.Frustum();
const _fallbackProjScreen = new THREE.Matrix4();
const _fallbackBox = new THREE.Box3();
const _fallbackV = new THREE.Vector3();
function sectorInFrustum(sec, frustum) {
	const b = sec.meta.bounds;
	// Sector ground spans [x0,x0+1600] x [z0,z0+1600]; include low building height for horizon coverage.
	_fallbackBox.min.set(b[0], -2, b[1]);
	_fallbackBox.max.set(b[2], 24, b[3]);
	return frustum.intersectsBox(_fallbackBox);
}
function fallbackFadeEase(u, fromU) {
	const start = fromU != null ? fromU : 0;
	const p = u <= start ? 0 : Math.max(0, Math.min(1, (u - start) / Math.max(1e-6, 1 - start)));
	return p * p * (3 - 2 * p);
}
function updateFallbackFadeProgress(sec, t) {
	const f = sec && sec.fallbackFade;
	if (!f) return;
	const tt = t != null ? t : now();
	let u = f.duration > 0 ? Math.max(0, Math.min(1, (tt - f.startAt) / f.duration)) : 1;
	const surf = !sec.group || sec.status === "active" || sec.group.position.y > -0.05;
	if (!surf) u = Math.min(u, f.fromU != null ? f.fromU : 0);
	const e = fallbackFadeEase(u, f.fromU);
	const rec = state.fallbacks ? state.fallbacks.get(sec.key) : null;
	const gm = f.groundMesh || (sec.group ? sec.group.getObjectByName("ground:" + sec.key) : null);
	if (gm) { sec.__groundMesh = gm; if (gm.material) { gm.material.transparent = true; gm.material.opacity = e; } }
	if (sec.skirtMat) sec.skirtMat.opacity = e;
	if (rec && rec.material) { rec.material.opacity = 1 - e; if (rec.mesh) rec.mesh.visible = true; }
	if (u >= 1 && surf) {
		if (gm && gm.material) gm.material.opacity = 1;
		if (sec.skirtMat) sec.skirtMat.opacity = 1;
		sec.fallbackFade = null;
		if (rec) retireFallback(sec.key, f.settle ? "crossfade-complete" : "fade-complete");
	}
}
function beginFallbackCrossfade(sec, t, opts) {
	if (!sec) return;
	const tt = t != null ? t : now();
	const gm = sec.group ? sec.group.getObjectByName("ground:" + sec.key) : null;
	if (gm) sec.__groundMesh = gm;
	const rec = state.fallbacks ? state.fallbacks.get(sec.key) : null;
	const hasFallback = !!(rec && rec.material && rec.mesh && rec.status === "ready");
	if (!hasFallback) {
		if (gm && gm.material) { gm.material.transparent = true; gm.material.opacity = 1; }
		if (sec.skirtMat) sec.skirtMat.opacity = 1;
		if (sec.fallbackFade) sec.fallbackFade = null;
		return;
	}
	let f = sec.fallbackFade;
	if (!f) {
		f = {
			startAt: tt,
			duration: opts && opts.duration != null ? opts.duration : OPENING_FALLBACK_FADE_MS,
			fromU: opts && opts.fromU != null ? opts.fromU : 0,
			settle: !!(opts && opts.settle),
			groundMesh: gm,
		};
		sec.fallbackFade = f;
	} else {
		if (opts && opts.settle) f.settle = true;
		if (gm) f.groundMesh = gm;
	}
	if (opts && opts.force === true) {
		f.startAt = tt;
		f.duration = opts.duration != null ? opts.duration : OPENING_FALLBACK_FADE_MS;
		f.fromU = opts.fromU != null ? opts.fromU : 0;
	}
	if (rec.mesh) rec.mesh.visible = true;
	if (rec.material) rec.material.transparent = true;
	updateFallbackFadeProgress(sec, tt);
	const __sec = sec;
	if (sec.fallbackFade) {
		const remain = Math.max(20, (sec.fallbackFade.startAt + sec.fallbackFade.duration) - tt + 40);
		try { setTimeout(function () { if (__sec && __sec.fallbackFade) { try { requestRender(); } catch (_) {} } }, remain); } catch (_) {}
	}
}
function updateFallbackCrossfades(t) {
	if (!state.sectionStates) return;
	const tt = t != null ? t : now();
	for (const sec of state.sectionStates.values()) {
		if (sec && sec.fallbackFade) updateFallbackFadeProgress(sec, tt);
	}
}
function updateFallbackCoverage() {
	if (!state.view || !state.fallbackRoot || !state.sectionStates) return;
	const cam = state.view.camera;
	_fallbackProjScreen.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
	_fallbackFrustum.setFromProjectionMatrix(_fallbackProjScreen);
	const userActive = state.metrics.inputEvents > 0 || !!state.flight || !!state.transition || !!state.inertia || state.activeView === null;
	const readyAt = state.metrics.readyAt || now();
	const activeKeys = [];
	for (const sec of state.sectionStates.values()) {
		let rec = state.fallbacks ? state.fallbacks.get(sec.key) : null;
		if (sec.fallbackFade) {
			if (rec && rec.status === "ready" && rec.mesh) {
				if (!rec.mesh.visible) rec.mesh.visible = true;
				activeKeys.push(sec.key);
			}
			continue;
		}
		if (sectorFullVisible(sec)) {
			if (rec) {
				if (rec.status === "ready" && rec.mesh && rec.mesh.visible) {
					beginFallbackCrossfade(sec, now(), { duration: OPENING_FALLBACK_FADE_MS, fromU: 0 });
					activeKeys.push(sec.key);
					continue;
				}
				if (rec.mesh) rec.mesh.visible = false;
				retireFallback(sec.key, "sector-visible");
			}
			continue;
		}
		const openingRec = !!(rec && rec.opening);
		const failed = sec.status === "failed" && sec.attempts >= MAX_ATTEMPTS;
		const age = now() - (sec.firstRequestAt || readyAt);
		const visible = openingRec ? true : sectorInFrustum(sec, _fallbackFrustum);
		const showWanted = openingRec ? true : (failed || userActive || age >= FALLBACK_PENDING_MS);
		// Prefetch for permanently failed tiles and for started-but-slow tiles even before
		// they enter the frustum, so panning/touring into a delayed sector already has coverage.
		if (!rec && (failed || (visible && showWanted) || (sec.firstRequestAt && age >= FALLBACK_PREFETCH_MS))) {
			ensureFallback(sec);
			rec = state.fallbacks ? state.fallbacks.get(sec.key) : null;
		}
		if (!rec) continue;
		if (rec.status === "ready" && rec.mesh) {
			const wantVisible = visible && showWanted;
			if (wantVisible && !rec.mesh.visible) {
				rec.mesh.visible = true;
				state.metrics.fallbackReveals = (state.metrics.fallbackReveals || 0) + 1;
				ev("fallback-shown", { key: sec.key, opening: !!rec.opening });
			} else if (!wantVisible && rec.mesh.visible) {
				rec.mesh.visible = false;
			}
			if (wantVisible) activeKeys.push(sec.key);
		} else if (rec.status === "error" && visible && showWanted) {
			activeKeys.push(sec.key);
		}
	}
	state.fallbackActiveKeys = activeKeys;
}
`,
		"opening-fallback fallback subsystem",
	);
	// 5. crossfade instead of immediate fallback retirement on reveal/assembly transitions.
	out = replaceOnce(
		out,
		"\tsec.group.visible = !budget;\n\tif (__heldRise) sec.group.visible = false;\n\tretireFallback(sec.key, \"sector-visible\");",
		"\tsec.group.visible = !budget;\n\tif (__heldRise) sec.group.visible = false;",
		"opening-fallback scheduleReveal keeps fallback",
	);
	out = replaceOnce(
		out,
		"\tif (baseLoadBudgetEnabled() || __settleHeld) sec.group.position.y = -14;\n\tsec.group.visible = true;\n\tretireFallback(sec.key, \"sector-visible\");\n\tstate.assembly.active = true;",
		"\tif (baseLoadBudgetEnabled() || __settleHeld) sec.group.position.y = -14;\n\tsec.group.visible = true;\n\tbeginFallbackCrossfade(sec, t, { settle: true, duration: OPENING_FALLBACK_SETTLE_MS, fromU: OPENING_FALLBACK_SETTLE_FROM_U });\n\tstate.assembly.active = true;",
		"opening-fallback startSettle crossfade",
	);
	out = replaceOnce(
		out,
		"\tsec.group.position.y = 0;\n\tsec.group.visible = true;\n\tretireFallback(sec.key, \"sector-visible\");",
		"\tsec.group.position.y = 0;\n\tsec.group.visible = true;\n\tif (sec.fallbackFade) updateFallbackFadeProgress(sec, t); else beginFallbackCrossfade(sec, t, { duration: OPENING_FALLBACK_FADE_MS, fromU: 0 });",
		"opening-fallback settleNow crossfade",
	);
	out = replaceOnce(
		out,
		"\t\t\tsec.group.position.y = 0; sec.group.visible = true; sec.status = \"active\";\n\t\t\tretireFallback(sec.key, \"sector-visible\");",
		"\t\t\tsec.group.position.y = 0; sec.group.visible = true; sec.status = \"active\";\n\t\t\tif (sec.fallbackFade) updateFallbackFadeProgress(sec, t); else beginFallbackCrossfade(sec, t, { duration: OPENING_FALLBACK_FADE_MS, fromU: 0 });",
		"opening-fallback suppressAssembly crossfade",
	);
	// 5b. late arrivals settle at the actual build-completion time: the worker receive time
	// (t1) can be seconds stale on a slow main thread, which would expire the 480 ms fallback
	// crossfade before the first rendered frame and retire the fallback with no fade.
	out = replaceOnce(
		out,
		"\t\tev(\"sector-late-settled\", { key: sec.key, attempt: sec.attempts, waitedMs: Math.round(tReady - (sec.firstRequestAt || tReady)) });\n\t\tsettleNow(sec, tReady, \"late\");",
		"\t\tev(\"sector-late-settled\", { key: sec.key, attempt: sec.attempts, waitedMs: Math.round(tReady - (sec.firstRequestAt || tReady)) });\n\t\tsettleNow(sec, now(), \"late\");",
		"opening-fallback late settle starts crossfade now",
	);
	out = replaceOnce(
		out,
		"\t\tev(\"assembly-skipped-slow-frame\", { key: sec.key, lastRenderMs: lastRender });\n\t\tsettleNow(sec, tReady, \"slow-frame\");",
		"\t\tev(\"assembly-skipped-slow-frame\", { key: sec.key, lastRenderMs: lastRender });\n\t\tsettleNow(sec, now(), \"slow-frame\");",
		"opening-fallback slow-frame settle starts crossfade now",
	);
	// 6. crossfade processing runs every render frame before drawing.
	out = replaceOnce(
		out,
		"\tapplyPose();\n\tupdateFallbackCoverage();\n\tconst shadowUpdated",
		"\tapplyPose();\n\tupdateFallbackCoverage();\n\tupdateFallbackCrossfades(t);\n\tconst shadowUpdated",
		"opening-fallback render crossfade update",
	);
	// 7. splash stays until fallback coverage is ready and drawn; progress line starts counting after.
	out = replaceOnce(
		out,
		"\tif (state.metrics.firstPaintAt == null) {\n\t\tstate.metrics.firstPaintAt = now();\n\t\tev(\"first-paint\", { ms: Math.round(now()), triangles: info.triangles, calls: info.calls });\n\t\t$(\"#boot\").classList.add(\"hidden\");\n\t}",
		"\tif (state.metrics.firstPaintAt == null) {\n\t\tstate.metrics.firstPaintAt = now();\n\t\tev(\"first-paint\", { ms: Math.round(now()), triangles: info.triangles, calls: info.calls });\n\t\tif (typeof openingFallbackPending === \"function\" && openingFallbackPending()) state.bootHideDeferred = true;\n\t\telse $(\"#boot\").classList.add(\"hidden\");\n\t}\n\tif (state.bootHideDeferred && !(typeof openingFallbackPending === \"function\" && openingFallbackPending())) {\n\t\tstate.bootHideDeferred = false;\n\t\t$(\"#boot\").classList.add(\"hidden\");\n\t}",
		"opening-fallback splash waits for fallback coverage",
	);
	out = replaceOnce(
		out,
		"function updateOpeningProgressLineText() {\n\tconst el = $(\"#openingProgress\");\n\tif (!el) return;\n\tlet p = null;",
		"function updateOpeningProgressLineText() {\n\tconst el = $(\"#openingProgress\");\n\tif (!el) return;\n\tif (typeof openingFallbackPending === \"function\" && openingFallbackPending()) {\n\t\tif (el.textContent !== \"\") el.textContent = \"\";\n\t\tel.classList.remove(\"show\");\n\t\tel.setAttribute(\"aria-hidden\", \"true\");\n\t\tel.dataset.fallbackPending = \"1\";\n\t\treturn;\n\t}\n\tif (el.dataset.fallbackPending) delete el.dataset.fallbackPending;\n\tlet p = null;",
		"opening-fallback progress line waits for fallback coverage",
	);
	out = replaceOnce(
		out,
		"\tif (el.textContent !== text) el.textContent = text;\n\tel.dataset.revealed = String(done);\n\tel.dataset.total = String(total);\n\tel.dataset.lang = state.language;\n}",
		"\tif (el.textContent !== text) el.textContent = text;\n\tel.dataset.revealed = String(done);\n\tel.dataset.total = String(total);\n\tel.dataset.lang = state.language;\n\tif (state.openingProgressVisible) { el.classList.add(\"show\"); el.classList.remove(\"leaving\"); el.setAttribute(\"aria-hidden\", \"false\"); }\n}",
		"opening-fallback progress line reveals after fallback coverage",
	);
	// 8. fallback prefetch starts before the shader warm (and before any sector bundle).
	out = replaceOnce(
		out,
		"\tsetupSections();\n\tinitWorker();\n\tawait warmSceneBeforeFirstFrame(); /* ATLAS-SMOOTH-LOAD: budgeted program warm */",
		"\tsetupSections();\n\tinitWorker();\n\tif (typeof openingStartFallbackPreload === \"function\") { try { openingStartFallbackPreload(); } catch (_) {} }\n\tawait warmSceneBeforeFirstFrame(); /* ATLAS-SMOOTH-LOAD: budgeted program warm */",
		"opening-fallback preload before warm",
	);
	// 8b. during the opening, full-sector ground stays opaque across the whole world extent so
	// swapped edge sectors cannot reveal the flat-green horizon plane; the settled outer cover
	// feather is restored when the opening hold ends (and is unchanged when opening is off).
	out = replaceOnce(
		out,
		"\t\tstate.openingCtl = ctl;\n\t\tstate.openingPlan = computeOpeningPathPlan(shot);",
		"\t\tstate.openingCtl = ctl;\n\t\tstate.openingPlan = computeOpeningPathPlan(shot);\n\t\tif (state.openingFallback) { if (state.openingFallback.coverFadeBase == null) state.openingFallback.coverFadeBase = WORLD_U.uCoverFade.value; WORLD_U.uCoverFade.value = 0.0; }",
		"opening-fallback hold cover fade opaque",
	);
	out = replaceOnce(
		out,
		"function finishOpeningHold(reason) {\n\tconst hold = state.openingHold;\n\tif (!hold || !hold.active) { hideOpeningProgress(reason); return; }",
		"function finishOpeningHold(reason) {\n\tconst hold = state.openingHold;\n\tif (typeof WORLD_U !== \"undefined\" && state.openingFallback && state.openingFallback.coverFadeBase != null) { WORLD_U.uCoverFade.value = state.openingFallback.coverFadeBase; state.openingFallback.coverFadeBase = null; }\n\tif (!hold || !hold.active) { hideOpeningProgress(reason); return; }",
		"opening-fallback restore cover fade at hold end",
	);
	// 8c. settled world skirt: every sector on the world boundary gets a 2 km outward ring
	// using its own full ground texture, stretched by clamped UV and faded by the skirt uniform.
	{
		const m = "\tconst pMark1 = now(); prof.ground = pMark1 - pMark0;";
		const parts = out.split(m);
		if (parts.length !== 3) throw new Error("transformOpeningFallback: expected two sector ground markers, found " + (parts.length - 1));
		out = parts.join(m + "\n\topeningAttachSectorSkirt(sec, tex, group, ownGeometries, ownMaterials);");
	}
	// 9. no sector bundle starts until all fallback tiles are down.
	out = replaceOnce(
		out,
		"function pumpLoad() {\n\tif (!state.sectionStates) return;",
		"function pumpLoad() {\n\tif (!state.sectionStates) return;\n\tif (typeof openingFallbackGate === \"function\" && openingFallbackGate()) return; /* ATLAS-OPENING-R3: fallback tiles load before any sector bundle */",
		"opening-fallback pumpLoad gate",
	);
	return out;
}

/* ------------------------------------------------------------------ package inputs */
const CODE_FILES = [
	"worker.mjs",
	"land-traffic.mjs",
	"land-routes.mjs",
	"marine-life.mjs",
	"city-lights.mjs",
	"city-lights-network.mjs",
	"roof-life.mjs",
	"roof/roof-catalog.mjs",
	"roof/roof-layout.mjs",
	"roof/roof-prototypes.mjs",
	"roof/roof-runtime.mjs",
];

// City realism inputs generated by tools/block.mjs city stages: per-layer data + modules,
// shared zones texture and the sector-layer registry. Kept under assets/ in the version tree.
const CITY_ASSET_FILES = [
	"conditions.json", "sector-layers.mjs", "streets-layer.mjs",
	"shared/zones.json", "shared/zones.png",
];
const CITY_ASSET_DIRS = ["architecture", "canopy", "cenotes", "coast", "frontages", "grade", "people", "roofs", "ruins", "streets", "vehicles", "yards"];

function transformPeopleAsset(src) {
	let out = src;
	out = replaceOnce(
		out,
		"\t\tupdate(args) {\n\t\t\tif (!enabled) return;\n\t\t\tconst t = Number.isFinite(args && args.time) ? args.time : 0;",
		"\t\tupdate(args) {\n\t\t\tif (!enabled) return;\n\t\t\t// ATLAS-OPENING-R3: opening motion packs people on one staggered frame of each 8 (cheap, hitch-free camera); rest keeps full cadence.\n\t\t\tif (args && args.openingMotion && (((args.openingFrame | 0) + 1) & 7) !== 6) return;\n\t\t\tconst t = Number.isFinite(args && args.time) ? args.time : 0;",
		"opening-r3 people motion cadence",
	);
	return out;
}

function transformVehiclesAsset(src) {
	let out = src;
	out = replaceOnce(
		out,
		"\t\tupdate(args) {\n\t\t\tif (!enabled) return;\n\t\t\tconst cam = args && args.camera;",
		"\t\tupdate(args) {\n\t\t\tif (!enabled) return;\n\t\t\t// ATLAS-OPENING-R3: opening motion packs vehicles on one staggered frame of each 8; rest keeps full cadence.\n\t\t\tif (args && args.openingMotion && (((args.openingFrame | 0) + 1) & 7) !== 7) return;\n\t\t\tconst cam = args && args.camera;",
		"opening-r3 vehicles motion cadence",
	);
	return out;
}

const CITY_CODE_TRANSFORMS = {
	"land-traffic.mjs": transformCityLandTrafficR2,
	"marine-life.mjs": transformCityMarineLife,
	"worker.mjs": transformWorkerSmoothLoad,
};
const ASSET_CODE_TRANSFORMS = {
	"architecture/architecture-layer.mjs": transformArchitectureAsset,
	"frontages/frontages-layer.mjs": transformFrontagesAsset,
	"roofs/roofs-layer.mjs": transformRoofsAsset,
	"coast/coast-city-layer.mjs": transformCoastAsset,
	"canopy/canopy-city-layer.mjs": transformCanopyAsset,
	"cenotes/cenotes-layer.mjs": transformCenotesAsset,
	"yards/yards-layer.mjs": transformYardsAsset,
	"yards/yards-decode-worker.mjs": transformYardsWorker,
	"people/people-layer.mjs": transformPeopleAsset,
	"vehicles/vehicles-layer.mjs": transformVehiclesAsset,
};

const REQUIRED_RUNTIME_FILES = ["main.mjs", "locations.mjs", ...CODE_FILES];
const REQUIRED_DIST_FILES = [
	"three.module.min.js", "three.core.min.js", "sectors.json", "sea.json",
	"shared/kit.bin", "shared/coast-field.webp", "shared/textures/leaves.webp", "roof/roofs.json",
	...CITY_ASSET_FILES,
];
const REQUIRED_DIST_DIRS = ["tiles", "fallback", "assets/sky", ...CITY_ASSET_DIRS];

function walkAllFiles(dir, base = dir) {
	const out = [];
	if (!existsSync(dir)) return out;
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isSymbolicLink()) fail(`versioned source tree must not contain symlinks: ${relative(base, full)}`);
		if (entry.isDirectory()) out.push(...walkAllFiles(full, base));
		else if (entry.isFile()) out.push(relative(base, full).split(sep).join("/"));
	}
	return out.sort();
}

function assertSourceInputs() {
	if (!existsSync(SOURCE_VERSION_DIR)) fail(`versioned source tree missing: ${SOURCE_ROOT_REPO} (run from a front-only workspace that includes front/vendor)`);
	const expected = SOURCE_PIN.files;
	const actual = walkAllFiles(SOURCE_VERSION_DIR);
	const actualSet = new Set(actual);
	const missing = Object.keys(expected).filter((rel) => !actualSet.has(rel));
	const extra = actual.filter((rel) => !Object.prototype.hasOwnProperty.call(expected, rel));
	if (missing.length || extra.length) {
		const detail = [];
		if (missing.length) detail.push(`missing: ${missing.slice(0, 8).join(", ")}${missing.length > 8 ? ` (+${missing.length - 8})` : ""}`);
		if (extra.length) detail.push(`unexpected: ${extra.slice(0, 8).join(", ")}${extra.length > 8 ? ` (+${extra.length - 8})` : ""}`);
		fail(`versioned source tree ${SOURCE_ROOT_REPO} does not match front/vendor/atlas-world-v4/PIN.json (${detail.join("; ")})`);
	}
	const mismatched = [];
	for (const [rel, entry] of Object.entries(expected)) {
		const buf = readFileSync(join(SOURCE_VERSION_DIR, rel));
		if (buf.length !== entry.bytes || sha256(buf) !== entry.sha256) mismatched.push(rel);
	}
	if (mismatched.length) {
		fail(`versioned source bytes do not match front/vendor/atlas-world-v4/PIN.json: ${mismatched.slice(0, 8).join(", ")}${mismatched.length > 8 ? ` (+${mismatched.length - 8})` : ""}`);
	}
	if (!existsSync(THREE_PIN_PATH)) fail(`Three.js pin missing: ${THREE_ROOT_REPO}/PIN.json`);
	let threePin;
	try {
		threePin = JSON.parse(readFileSync(THREE_PIN_PATH, "utf8"));
	} catch (error) {
		fail(`Three.js pin is not valid JSON: ${THREE_ROOT_REPO}/PIN.json (${error instanceof Error ? error.message : String(error)})`);
	}
	for (const rel of SOURCE_PIN.three.files) {
		const entry = threePin && threePin.files && threePin.files[rel];
		if (!entry) fail(`Three.js pin ${THREE_ROOT_REPO}/PIN.json does not list ${rel}`);
		const file = join(THREE_VENDOR_DIR, rel);
		if (!existsSync(file)) fail(`Three.js pinned file missing: ${THREE_ROOT_REPO}/${rel}`);
		const buf = readFileSync(file);
		if (buf.length !== entry.bytes || sha256(buf) !== entry.sha256) fail(`Three.js pinned bytes do not match: ${THREE_ROOT_REPO}/${rel}`);
	}
	// Explicit required inputs (the versioned tree is normally complete; these give a
	// clearer error if the pin itself is edited away from the required set).
	const required = [
		...REQUIRED_RUNTIME_FILES.map((rel) => `runtime/${rel}`),
		...REQUIRED_DIST_FILES.filter((rel) => !["three.module.min.js", "three.core.min.js"].includes(rel)).map((rel) => `assets/${rel}`),
		...REQUIRED_DIST_DIRS.flatMap((dir) => [`assets/${dir}/`]),
	];
	const missingRequired = required.filter((rel) => (rel.endsWith("/") ? !Object.keys(expected).some((file) => file.startsWith(rel)) : !Object.prototype.hasOwnProperty.call(expected, rel)));
	if (missingRequired.length) fail(`versioned source pin is missing required inputs: ${missingRequired.join(", ")}`);
}

function walkFiles(dir, base = dir) {
	const out = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (entry.name === ".gitignore" || entry.name === ".") continue;
		const full = join(dir, entry.name);
		if (entry.isDirectory()) out.push(...walkFiles(full, base));
		else if (entry.isFile()) out.push(relative(base, full).split(sep).join("/"));
	}
	return out.sort();
}

function buildPackageFiles() {
	assertSourceInputs();
	const files = new Map(); // rel -> Buffer
	const sourceInfo = {};
	const add = (rel, buf, source) => {
		const prev = files.get(rel);
		if (prev) fail(`duplicate package file ${rel}`);
		files.set(rel, buf);
		sourceInfo[rel] = source;
	};
	const readRuntime = (rel) => readFileSync(join(RUNTIME_SRC, rel));
	const readAssets = (rel) => readFileSync(join(DIST_SRC, rel));
	const readThree = (rel) => readFileSync(join(THREE_VENDOR_DIR, rel));

	// Generated runtime modules.
	const mainSrc = readRuntime("main.mjs");
	const locSrc = readRuntime("locations.mjs");
	const runtimeOut = transformOpeningFallback(transformCityRuntimeLiveTraffic(transformOpeningR3(transformSmoothLoad(transformCityR3Runtime(transformCityR2Runtime(transformCityRuntime(transformRuntime(transformPerfR3(mainSrc.toString("utf8"))))))))));
	const locationsOut = transformLocations(locSrc.toString("utf8"));
	for (const [rel, code, label] of [["runtime.mjs", runtimeOut, "main.mjs"], ["locations.mjs", locationsOut, "locations.mjs"]]) {
		// Syntax check is done by node --check in verify step; keep source hashes.
		add(rel, Buffer.from(code, "utf8"), `generated from ${SOURCE_ROOT_REPO}/runtime/${label}`);
		sourceInfo[`generated:${rel}`] = { from: `${SOURCE_ROOT_REPO}/runtime/${label}`, sha256: sha256(label === "main.mjs" ? mainSrc : locSrc) };
	}
	for (const rel of CODE_FILES) {
		const raw = readRuntime(rel);
		const transform = CITY_CODE_TRANSFORMS[rel];
		if (transform) {
			add(rel, Buffer.from(transform(raw.toString("utf8")), "utf8"), `generated from ${SOURCE_ROOT_REPO}/runtime/${rel}`);
			sourceInfo[`generated:${rel}`] = { from: `${SOURCE_ROOT_REPO}/runtime/${rel}`, sha256: sha256(raw) };
		} else add(rel, raw, `${SOURCE_ROOT_REPO}/runtime/${rel}`);
	}

	// Three.js pinned modules from the existing repo-local pin (no second copy).
	for (const rel of ["three.module.min.js", "three.core.min.js"]) add(rel, readThree(`build/${rel}`), `${THREE_ROOT_REPO}/build/${rel}`);

	// Data/assets from the versioned source tree.
	for (const rel of ["sectors.json", "sea.json", "shared/kit.bin", "shared/coast-field.webp", "shared/textures/leaves.webp", "roof/roofs.json", ...CITY_ASSET_FILES]) {
		if (rel === "sector-layers.mjs") {
			const rawSl = readAssets(rel).toString("utf8");
			add(rel, Buffer.from(transformSectorLayersR3(rawSl), "utf8"), `generated from ${SOURCE_ROOT_REPO}/assets/${rel}`);
			sourceInfo[`generated:${rel}`] = { from: `${SOURCE_ROOT_REPO}/assets/${rel}`, sha256: sha256(readAssets(rel)) };
		} else add(rel, readAssets(rel), `${SOURCE_ROOT_REPO}/assets/${rel}`);
	}
	for (const rel of walkFiles(join(DIST_SRC, "tiles"))) add(`tiles/${rel}`, readAssets(`tiles/${rel}`), `${SOURCE_ROOT_REPO}/assets/tiles/${rel}`);
	for (const rel of walkFiles(join(DIST_SRC, "fallback"))) add(`fallback/${rel}`, readAssets(`fallback/${rel}`), `${SOURCE_ROOT_REPO}/assets/fallback/${rel}`);
	for (const rel of walkFiles(join(DIST_SRC, "assets/sky"))) add(`assets/sky/${rel}`, readAssets(`assets/sky/${rel}`), `${SOURCE_ROOT_REPO}/assets/assets/sky/${rel}`);
	for (const dir of CITY_ASSET_DIRS) {
		for (const rel of walkFiles(join(DIST_SRC, dir))) {
			const outRel = `${dir}/${rel}`;
			const transform = ASSET_CODE_TRANSFORMS[outRel];
			if (transform && outRel.endsWith(".mjs")) {
				const raw = readAssets(outRel).toString("utf8");
				add(outRel, Buffer.from(transform(raw), "utf8"), `generated from ${SOURCE_ROOT_REPO}/assets/${outRel}`);
				sourceInfo[`generated:${outRel}`] = { from: `${SOURCE_ROOT_REPO}/assets/${outRel}`, sha256: sha256(readAssets(outRel)) };
			} else add(outRel, readAssets(outRel), `${SOURCE_ROOT_REPO}/assets/${outRel}`);
		}
	}
	for (const rel of ["world-v4.css"]) add(rel, readFileSync(join(CLIENT_DIR, rel)), `client/world-v4/${rel}`);

	// Excluded by construction: snapshot.json, index.html, media/, fonts (dashboard only).
	return { files, sourceInfo };
}

function packageDigest(files) {
	const hash = createHash("sha256");
	for (const rel of [...files.keys()].sort()) {
		hash.update(rel, "utf8");
		hash.update("\0");
		hash.update(sha256(files.get(rel)), "utf8");
		hash.update("\n");
	}
	return hash.digest("hex").slice(0, 12);
}

function makeManifest(files, hash, sourceInfo) {
	const entries = {};
	let rawBytes = 0, gzipBytes = 0;
	for (const rel of [...files.keys()].sort()) {
		const buf = files.get(rel);
		const ext = rel.split(".").pop().toLowerCase();
		const compressible = ["mjs", "js", "json", "css"].includes(ext) && !rel.endsWith(".gz");
		const gz = compressible ? gzipSync(buf, { level: 9 }).length : buf.length;
		rawBytes += buf.length;
		gzipBytes += gz;
		entries[rel] = {
			bytes: buf.length,
			gzipBytes: gz,
			sha256: sha256(buf),
			source: sourceInfo[rel] || "unknown",
		};
	}
	const sourceHashes = {};
	for (const [k, v] of Object.entries(sourceInfo)) {
		if (k.startsWith("generated:")) sourceHashes[k.slice("generated:".length)] = v;
	}
	return {
		schema: "atlas-world-v4-package/1",
		hash,
		hashAlgorithm: "sha256-prefix-12 (BLAKE3 unavailable in this local environment)",
		base: `/_front/atlas-world-v4/${hash}/`,
		baseVersion: JSON.parse(files.get("sectors.json").toString("utf8")).buildVersion,
		sourceTree: {
			root: SOURCE_ROOT_REPO,
			runtime: `${SOURCE_ROOT_REPO}/runtime`,
			assets: `${SOURCE_ROOT_REPO}/assets`,
			three: `${THREE_ROOT_REPO}/build`,
			pin: "front/vendor/atlas-world-v4/PIN.json",
			pinSha256: sha256(readFileSync(SOURCE_PIN_PATH)),
			version: SOURCE_VERSION,
		},
		excluded: ["snapshot.json", "index.html", "media/", "assets/fonts/"],
		totals: { files: files.size, rawBytes, gzipBytes },
		sourceHashes,
		files: entries,
	};
}

/**
 * The packaged world's own extent, read from the shipped sectors.json. Explore needs this to
 * tell a listing whose source coordinates fall outside the modelled area from one that is
 * inside it: no pin, no camera move toward it, and the rail/detail say so. The detector is this
 * regional box, not the camera clamp (narrower, would wrongly keep a home at the box edge) and
 * not the plate (also keeps one). Emitted into the generated manifest so the browser build
 * never reads the package at runtime.
 */
function readWorldExtent() {
	const sectors = JSON.parse(readFileSync(join(DIST_SRC, "sectors.json"), "utf8"));
	const frame = sectors.coordinateFrame ?? {};
	const axes = frame.axes ?? {};
	const origin = frame.originLonLat;
	const mPerDeg = frame.mPerDeg ?? {};
	const region = sectors.region;
	const finite = (n) => typeof n === "number" && Number.isFinite(n);
	if (!Array.isArray(origin) || origin.length !== 2 || !origin.every(finite)) fail("sectors.json coordinateFrame.originLonLat is not a lon/lat pair");
	if (!finite(mPerDeg.m_lon) || !finite(mPerDeg.m_lat)) fail("sectors.json coordinateFrame.mPerDeg is incomplete");
	// The extent maths assumes northing = -z; a frame with a different z axis would silently
	// place every listing on the wrong side of the map.
	if (axes.z !== "south" || axes.x !== "east") fail(`sectors.json coordinateFrame.axes is ${JSON.stringify(axes)}, expected x=east and z=south`);
	if (!Array.isArray(region) || region.length !== 4 || !region.every(finite)) fail("sectors.json region is not [minX, minZ, maxX, maxZ]");
	if (!(region[0] < region[2] && region[1] < region[3])) fail("sectors.json region bounds are inverted");
	return {
		coordinateFrame: { originLonLat: [origin[0], origin[1]], mPerDeg: { m_lon: mPerDeg.m_lon, m_lat: mPerDeg.m_lat } },
		region: [region[0], region[1], region[2], region[3]],
	};
}

function expectedManifestText(hash, pkgManifest) {
	const relBase = `/_front/atlas-world-v4/${hash}/`;
	const extent = readWorldExtent();
	return `// Generated by front/scripts/atlas-world-v4/build.mjs — local, deterministic; do not hand edit.\nexport const WORLD_V4_MANIFEST = ${JSON.stringify({
		schema: pkgManifest.schema,
		hash,
		base: relBase,
		runtime: "runtime.mjs",
		css: "world-v4.css",
		baseVersion: pkgManifest.baseVersion,
		totals: pkgManifest.totals,
		coordinateFrame: extent.coordinateFrame,
		region: extent.region,
	}, null, "\t")} as const;\n`;
}

function expectedReportText(hash, pkgManifest) {
	const relBase = `/_front/atlas-world-v4/${hash}/`;
	const report = {
		schema: "atlas-world-v4-build-report/1",
		generatedBy: "front/scripts/atlas-world-v4/build.mjs",
		hash,
		base: relBase,
		baseVersion: pkgManifest.baseVersion,
		totals: pkgManifest.totals,
		excluded: pkgManifest.excluded,
		sourceTree: pkgManifest.sourceTree,
		sourceHashes: pkgManifest.sourceHashes,
		filesByArea: (() => {
			const areas = {};
			for (const [rel, entry] of Object.entries(pkgManifest.files)) {
				const area = rel.startsWith("tiles/") ? "tiles" : rel.startsWith("fallback/") ? "fallback" : rel.startsWith("shared/") ? "shared" : rel.startsWith("assets/") ? "assets" : "code+data";
				areas[area] = areas[area] || { files: 0, rawBytes: 0, gzipBytes: 0 };
				areas[area].files++; areas[area].rawBytes += entry.bytes; areas[area].gzipBytes += entry.gzipBytes;
			}
			return areas;
		})(),
	};
	return JSON.stringify(report, null, "\t") + "\n";
}

function writeGeneratedManifest(hash, pkgManifest) {
	writeFileSync(join(CLIENT_DIR, "manifest.generated.ts"), expectedManifestText(hash, pkgManifest));
	writeFileSync(EVIDENCE_JSON, expectedReportText(hash, pkgManifest));
}

function verifyExisting() {
	const tsPath = join(CLIENT_DIR, "manifest.generated.ts");
	if (!existsSync(tsPath)) fail("manifest.generated.ts missing; run build first");
	const tsText = readFileSync(tsPath, "utf8");
	const m = /"hash":\s*"([0-9a-f]{12})"/.exec(tsText);
	if (!m) fail("cannot read hash from manifest.generated.ts");
	const hash = m[1];
	const pkgDir = join(PUBLIC_ROOT, hash);
	if (!existsSync(join(pkgDir, "manifest.json"))) fail(`package ${hash} missing manifest`);
	const pkgManifest = JSON.parse(readFileSync(join(pkgDir, "manifest.json"), "utf8"));
	if (existsSync(join(PUBLIC_ROOT, ".gitignore"))) fail("legacy public/_front/atlas-world-v4/.gitignore would be copied into the build artifact; rebuild to remove it");
	const { files, sourceInfo } = buildPackageFiles();
	const expectedHash = packageDigest(files);
	if (expectedHash !== hash) fail(`source digest ${expectedHash} != built ${hash}; rerun build`);
	const expectedManifest = makeManifest(files, hash, sourceInfo);
	if (readFileSync(join(pkgDir, "manifest.json"), "utf8") !== JSON.stringify(expectedManifest, null, "\t") + "\n") fail("manifest.json out of date");
	let checked = 0;
	for (const [rel, buf] of files) {
		const file = join(pkgDir, rel);
		if (!existsSync(file)) fail(`missing package file ${rel}`);
		if (sha256(readFileSync(file)) !== sha256(buf)) fail(`package file out of date: ${rel}`);
		checked++;
	}
	const actualFiles = walkFiles(pkgDir).filter((rel) => rel !== "manifest.json");
	if (actualFiles.length !== files.size) fail(`package file count ${actualFiles.length} != ${files.size}`);
	const listed = Object.keys(pkgManifest.files);
	if (listed.length !== files.size) fail(`manifest entries ${listed.length} != ${files.size}`);
	for (const rel of listed) if (!files.has(rel)) fail(`manifest lists unknown file ${rel}`);
	if (tsText !== expectedManifestText(hash, expectedManifest)) fail("manifest.generated.ts out of date");
	if (!existsSync(EVIDENCE_JSON) || readFileSync(EVIDENCE_JSON, "utf8") !== expectedReportText(hash, expectedManifest)) fail("build-report.generated.json out of date");
	return {
		hash,
		base: expectedManifest.base,
		baseVersion: expectedManifest.baseVersion,
		files: checked,
		rawBytes: expectedManifest.totals.rawBytes,
		gzipBytes: expectedManifest.totals.gzipBytes,
		sourceRoot: SOURCE_ROOT_REPO,
		sourcePinSha256: expectedManifest.sourceTree.pinSha256,
	};
}

if (CHECK_ONLY && ENSURE) fail("--check and --ensure are mutually exclusive");

if (ENSURE) {
	try {
		const summary = verifyExisting();
		console.log(JSON.stringify({ ensure: "verified", ...summary }, null, 2));
		process.exit(0);
	} catch (error) {
		console.error(`[atlas-world-v4] existing package not current; rebuilding (${error instanceof Error ? error.message : String(error)})`);
	}
}

if (CHECK_ONLY) {
	const summary = verifyExisting();
	console.log(JSON.stringify({ check: "ok", ...summary }, null, 2));
	process.exit(0);
}

const { files, sourceInfo } = buildPackageFiles();
const hash = packageDigest(files);
const pkgManifest = makeManifest(files, hash, sourceInfo);
const pkgDir = join(PUBLIC_ROOT, hash);

// Write deterministic package. Keep stale content-addressed directories out of the way only
// when they were generated by this script (do not touch anything else in public/_front).
mkdirSync(pkgDir, { recursive: true });
const existing = walkFiles(pkgDir);
for (const rel of existing) {
	if (!files.has(rel)) rmSync(join(pkgDir, rel), { force: true });
}
for (const [rel, buf] of files) {
	const target = join(pkgDir, rel);
	mkdirSync(dirname(target), { recursive: true });
	writeFileSync(target, buf);
}
writeFileSync(join(pkgDir, "manifest.json"), JSON.stringify(pkgManifest, null, "\t") + "\n");
// Git ignores the generated tree via front/.gitignore; never leave a dotfile under public/
// that Astro would copy into the front artifact.
rmSync(join(PUBLIC_ROOT, ".gitignore"), { force: true });
writeGeneratedManifest(hash, pkgManifest);

// Clean previous generated hash directories so local front/public stays within budget and
// does not accumulate duplicate 36 MB copies. Only `<12 hex>/` directories are considered.
for (const entry of readdirSync(PUBLIC_ROOT, { withFileTypes: true })) {
	if (!entry.isDirectory() || entry.name === hash || !/^[0-9a-f]{12}$/.test(entry.name)) continue;
	rmSync(join(PUBLIC_ROOT, entry.name), { recursive: true, force: true });
}
console.log(JSON.stringify({
	built: true,
	hash,
	base: pkgManifest.base,
	baseVersion: pkgManifest.baseVersion,
	files: files.size,
	rawBytes: pkgManifest.totals.rawBytes,
	gzipBytes: pkgManifest.totals.gzipBytes,
	sourceRoot: SOURCE_ROOT_REPO,
	sourcePinSha256: pkgManifest.sourceTree.pinSha256,
	outDir: pkgDir,
}, null, 2));
