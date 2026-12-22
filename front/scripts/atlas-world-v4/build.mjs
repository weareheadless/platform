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
			layer.style.display = "none";
			layer.setAttribute("aria-hidden", "true");
			return;
		}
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
			card.innerHTML = "";
			delete card.dataset.slug;
		}
		state.openingCardKey = null;
	}
	function buildOpeningCard(home) {
		const card = $("#openingCard");
		if (!card) return;
		const btn = document.createElement("button");
		btn.type = "button";
		btn.className = "opening-card__btn";
		btn.dataset.openingSlug = String(home.slug || "");
		const pic = document.createElement("span");
		pic.className = "opening-card__pic";
		const img = document.createElement("img");
		img.src = home.photo;
		img.alt = home.photoAlt || home.title || home.slug || "";
		img.decoding = "async";
		img.loading = "eager";
		pic.appendChild(img);
		const body = document.createElement("span");
		body.className = "opening-card__body";
		const name = document.createElement("span");
		name.className = "opening-card__name";
		name.textContent = home.title || home.slug || "";
		const price = document.createElement("span");
		price.className = "opening-card__price";
		price.textContent = home.priceLabel || "";
		const when = document.createElement("span");
		when.className = "opening-card__when";
		when.textContent = home.updatedLabel || "";
		body.appendChild(name);
		if (home.priceLabel) body.appendChild(price);
		if (home.updatedLabel) body.appendChild(when);
		btn.appendChild(pic);
		btn.appendChild(body);
		card.innerHTML = "";
		card.appendChild(btn);
		card.dataset.slug = String(home.slug || "");
		card.setAttribute("aria-label", [home.title, home.priceLabel, home.updatedLabel].filter(Boolean).join(" · "));
	}
	function updateOpeningCard(op) {
		const card = $("#openingCard");
		if (!card) return;
		const ctl = state.openingCtl;
		if (!ctl || !ctl.isActive()) { hideOpeningCard(); return; }
		const o = op || ctl.getState(now(), state.hidden);
		const homes = env && Array.isArray(env.openingHomes) ? env.openingHomes : [];
		const idx = o && o.holdIndex != null ? o.holdIndex : null;
		const home = idx != null ? homes[idx] : null;
		if (!home) { card.hidden = true; return; }
		const key = String(home.slug || "") + "|" + String(idx);
		if (state.openingCardKey !== key) {
			state.openingCardKey = key;
			buildOpeningCard(home);
		}
		card.hidden = false;
		if (!state.view) return;
		const anchor = pinAnchorFromSpec(home);
		const canvas = state.view.canvas;
		const w = canvas.clientWidth || 1280, h = canvas.clientHeight || 800;
		const cw = card.offsetWidth || 250, ch = card.offsetHeight || 84;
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
		const canvas = state.view.canvas;
		const w = canvas.clientWidth || 1280, h = canvas.clientHeight || 800;
		const selSlug = nativeSelection && nativeSelection.slug ? String(nativeSelection.slug) : null;
		const viewLevel = state.activeView || state.restView || "city";
		const labelMode = viewLevel === "neighbourhood" ? "price" : viewLevel === "listing" ? "name-price" : "none";
		const maxLabels = 8;
		const maxLabelW = state.profile === "phone" ? 176 : 224;
		// Visible map bounds: labels must stay inside the page's visible map area, not just
		// the full canvas rect (desktop side panels and the phone sheet overlay the canvas).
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

const REQUIRED_RUNTIME_FILES = ["main.mjs", "locations.mjs", ...CODE_FILES];
const REQUIRED_DIST_FILES = [
	"three.module.min.js", "three.core.min.js", "sectors.json", "sea.json",
	"shared/kit.bin", "shared/coast-field.webp", "shared/textures/leaves.webp", "roof/roofs.json",
];
const REQUIRED_DIST_DIRS = ["tiles", "fallback", "assets/sky"];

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
	const runtimeOut = transformRuntime(mainSrc.toString("utf8"));
	const locationsOut = transformLocations(locSrc.toString("utf8"));
	for (const [rel, code, label] of [["runtime.mjs", runtimeOut, "main.mjs"], ["locations.mjs", locationsOut, "locations.mjs"]]) {
		// Syntax check is done by node --check in verify step; keep source hashes.
		add(rel, Buffer.from(code, "utf8"), `generated from ${SOURCE_ROOT_REPO}/runtime/${label}`);
		sourceInfo[`generated:${rel}`] = { from: `${SOURCE_ROOT_REPO}/runtime/${label}`, sha256: sha256(label === "main.mjs" ? mainSrc : locSrc) };
	}
	for (const rel of CODE_FILES) add(rel, readRuntime(rel), `${SOURCE_ROOT_REPO}/runtime/${rel}`);

	// Three.js pinned modules from the existing repo-local pin (no second copy).
	for (const rel of ["three.module.min.js", "three.core.min.js"]) add(rel, readThree(`build/${rel}`), `${THREE_ROOT_REPO}/build/${rel}`);

	// Data/assets from the versioned source tree.
	for (const rel of ["sectors.json", "sea.json", "shared/kit.bin", "shared/coast-field.webp", "shared/textures/leaves.webp", "roof/roofs.json"]) add(rel, readAssets(rel), `${SOURCE_ROOT_REPO}/assets/${rel}`);
	for (const rel of walkFiles(join(DIST_SRC, "tiles"))) add(`tiles/${rel}`, readAssets(`tiles/${rel}`), `${SOURCE_ROOT_REPO}/assets/tiles/${rel}`);
	for (const rel of walkFiles(join(DIST_SRC, "fallback"))) add(`fallback/${rel}`, readAssets(`fallback/${rel}`), `${SOURCE_ROOT_REPO}/assets/fallback/${rel}`);
	for (const rel of walkFiles(join(DIST_SRC, "assets/sky"))) add(`assets/sky/${rel}`, readAssets(`assets/sky/${rel}`), `${SOURCE_ROOT_REPO}/assets/assets/sky/${rel}`);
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
