/*
 * Costa Atlas V4 City — whole-Tulum aerial overview runtime (standalone local preview).
 * One camera, scene, light rig and render loop. Real archive geography in 56 x 1.6 km
 * sectors streamed from the decoded citywide bundles; V2 far-prototype canopy + companion
 * canopy mass on selected real trees; real vector-ocean sea mesh; stage2-derived sky,
 * CoastField sea/reef palette and warm sun; approved Unfolded dashboard populated from the
 * P02 snapshot. Three selection levels (city -> neighbourhood -> listing) plus free
 * navigation; every camera writer passes clampPose() (elevated camera, min 32 m AGL).
 * Listing uses approximate-area labelling only (never a verified rooftop pin).
 */
import * as THREE from "./three.module.min.js";
import { attachAtlasGrade } from "./grade/atlas-grade.mjs"; /* ATLAS-GRADE:import */
import "./ruins/ruins-layer.mjs"; /* RUINS:import */
import "./cenotes/cenotes-layer.mjs"; /* CENOTES:import */
import { updateRoofClutter, disposeRoofClutter } from "./roofs/roofs-layer.mjs"; /* ROOF-CLUTTER:import */
import { installCanopyCityLayer } from "./canopy/canopy-city-layer.mjs"; /* CANOPY-CITY-LAYER: sector-registered canopy */
import { updateArchitectureCells } from "./architecture/architecture-layer.mjs"; /* ARCHITECTURE:import */
import { updateFrontagesCells } from "./frontages/frontages-layer.mjs"; /* FRONTAGES:import */
import { createRoofKit } from "./roof/roof-runtime.mjs";
import {
	CLAMP, FOV_DEG, VIEW_DEFS, VIEW_ORDER, clampPose, clampReport, makePath, makeTour,
	poseDistance, poseForView, poseNear, profileForWidth, restPoseFor, groundTargetFromPose, poseFromTarget, resolveViewId,
	TULUM, WORLD_TIME_PRESETS, resolveWorldClock, celestialLight, AMBIENT_ROUTES, sampleAmbientRoute,
	makeOpeningShot, makeRedirectPath, createOpeningController, openingPinRise, projectWorldToScreen,
} from "./locations.mjs";
import { createLayer as createLandTrafficLayer } from "./land-traffic.mjs";
import { createLayer as createMarineLifeLayer } from "./marine-life.mjs";
import { createLayer as createCityLightsLayer } from "./city-lights.mjs";
import { createLayer as createRoofLifeLayer } from "./roof-life.mjs";
import { createCityCoastLayer } from "./coast/coast-city-layer.mjs"; /* COAST-CITY:import */
import { createCityPeopleLayer, setCityPeopleEnabled } from "./people/people-layer.mjs"; /* PEOPLE-CITY:import */
import { createCityVehiclesLayer, setCityVehiclesEnabled } from "./vehicles/vehicles-layer.mjs"; /* VEHICLES-CITY:import */
import "./streets-layer.mjs"; /* streets-city-layer */
import "./yards/yards-layer.mjs"; /* yards-city-layer */
import { attachSectorLayers as _atlasAttachSectorLayers, detachSectorLayer as _atlasDetachSectorLayer, detachAllSectorLayers as _atlasDetachAllSectorLayers, registerSectorLayer as _atlasRegisterSectorLayer, sectorLayerEvents as _atlasSectorLayerEvents, sectorLayerState as _atlasSectorLayerState, sectorLayerNeedsYield as _atlasSectorHookNeedsYield, updateSectorLayers as _atlasUpdateSectorLayers, setLayerMaxDistance as _atlasSetLayerMaxDistance } from "./sector-layers.mjs"; /* ATLAS-SECTOR-HOOK v2 */
import { setSectorLayerRevealAnimation as _atlasSetSectorLayerRevealAnimation, finishSectorLayerReveals as _atlasFinishSectorLayerReveals, sectorLayerRevealStatus as _atlasSectorLayerRevealStatus, releaseSectorLayerReveals as _atlasReleaseSectorLayerReveals } from "./sector-layers.mjs"; /* ATLAS-SMOOTH-LOAD */
import { setSectorLayerMotionBudget as _atlasSetSectorLayerMotionBudget, sectorLayerPathReady as _atlasSectorLayerPathReady, sectorLayerTaskTimings as _atlasSectorLayerTaskTimings, cancelSectorLayerAttaches as _atlasCancelSectorLayerAttaches } from "./sector-layers.mjs"; /* ATLAS-OPENING-R3 */
export { _atlasRegisterSectorLayer as registerSectorLayer };
if (typeof globalThis !== "undefined") {
	globalThis.registerSectorLayer = _atlasRegisterSectorLayer;
	globalThis.__atlasSectorHook = {
		registerSectorLayer: _atlasRegisterSectorLayer,
		attachSectorLayers: _atlasAttachSectorLayers,
		detachSectorLayer: _atlasDetachSectorLayer,
		detachAllSectorLayers: _atlasDetachAllSectorLayers,
		sectorLayerEvents: _atlasSectorLayerEvents,
		sectorLayerState: _atlasSectorLayerState,
		updateSectorLayers: _atlasUpdateSectorLayers,
		setLayerMaxDistance: _atlasSetLayerMaxDistance,
		sectorLayerTaskTimings: _atlasSectorLayerTaskTimings,
	};
}

export function worldAnchorFromLngLat(lng, lat, frame) {
	if (!Number.isFinite(lng) || !Number.isFinite(lat) || !frame || !frame.originLonLat || !frame.mPerDeg) return null;
	// The frame's z axis is SOUTH (sectors.json coordinateFrame.axes), so northing is negative z.
	return [(lng - frame.originLonLat[0]) * frame.mPerDeg.m_lon, -(lat - frame.originLonLat[1]) * frame.mPerDeg.m_lat];
}

export function createWorldRuntime(env = {}) {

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

const $ = (s) => document.querySelector(s);
const URL_PARAMS = new URLSearchParams(location.search);
const LANG0 = (URL_PARAMS.get("lang") || "").toLowerCase() === "es" ? "es" : "en";
const HUD_OFF = URL_PARAMS.get("hud") === "0";
const PINS_VISIBLE = URL_PARAMS.get("pins") !== "0";
const ASSEMBLY_DISABLED = URL_PARAMS.get("assembly") === "0";
const CONCURRENCY = 8;
const MAX_ATTEMPTS = 4;
const FIRST_BYTE_TIMEOUT_MS = 25000; // slow-4G: allow response headers to arrive
const IDLE_TIMEOUT_MS = 45000; // slow-4G: allow 30-60 s of quiet between body chunks
const RETRY_BACKOFF_MS = [750, 2500, 8000]; // retry passes start after the queue drains, with backoff
const BUILD_BUDGET_MS = 5; // max per-turn slice for frame-budgeted base sector artifact builds
const LOAD_BUDGET_MIN_MS = 1; // floor when frames are slow (one unit per frame, never a burst)
const BUILD_BACKLOG_MAX = 3; // max decoded-but-unbuilt sector backlog
const LATE_REVEAL_MS = 2500; // arrivals later than this never replay the opening drop-in
const FALLBACK_PENDING_MS = 500; // show provisional low-res ground if a visible sector is still missing
const FALLBACK_PREFETCH_MS = 1200; // prefetch provisional ground for a started sector that is unusually slow
const FALLBACK_COVERAGE_NOTE = "low-res ground coverage only while full sector is delayed/failed";
const SUN_DIR = new THREE.Vector3(0.36, 0.56, 0.60).normalize();
const HAZE_DISPLAY = [0.84, 0.902, 0.875];
const PROFILE0 = profileForWidth(window.innerWidth);
const AMBIENT_FPS_CAP = 30;
const AMBIENT_FRAME_MS = Math.ceil(1000 / AMBIENT_FPS_CAP) + 1; // 35 ms slot => guaranteed <= 30 fps
const EFFECT_KEYS = ["water", "glints", "atmosphere", "daynight", "windows", "boat", "colectivo", "traffic", "boats", "wakes", "birds", "streetlights", "rooflife", "ambient", "cloudshade", "wind", "surf", "people"];
// P2B layer switches (new layers); legacy `boat`/`colectivo` remain as AND-gates for those subsets.
const LAYER_KEYS = ["traffic", "boats", "wakes", "birds", "streetlights", "rooflife", "people"];
function hasAnimatedEffect(fx) {
	if (!fx) return false || fx.people;
	// streetlights only animate (twinkle) when the night phase is actually on
	const streetNight = !!(fx.streetlights && state.world.light && state.world.light.phase.night > 0.01);
	return !!(fx.water || fx.boat || fx.colectivo || fx.atmosphere || fx.cloudshade || fx.wind || fx.surf || fx.traffic || fx.boats || fx.wakes || fx.birds || streetNight || fx.rooflife);
}
const WORLD_CLOCK0 = resolveWorldClock(location.search);
function parseWorldEffects(params) {
	const fx = {};
	for (const k of EFFECT_KEYS) fx[k] = true;
	const raw = params.get("fx");
	if (raw != null) {
		const v = raw.trim().toLowerCase();
		if (v === "none" || v === "off" || v === "0") for (const k of EFFECT_KEYS) fx[k] = false;
		else if (v !== "" && v !== "all" && v !== "on" && v !== "1") {
			for (const k of EFFECT_KEYS) fx[k] = false;
			for (const name of v.split(",")) { const n = name.trim(); if (fx[n] === false) fx[n] = true; }
		}
	}
	for (const k of EFFECT_KEYS) {
		const p = params.get(k);
		if (p != null) fx[k] = !(p === "0" || p.toLowerCase() === "off" || p.toLowerCase() === "false");
	}
	// `review=1` exposes the compact clock/effect panel; it never changes simulation defaults.
	return fx;
}
const EFFECTS0 = parseWorldEffects(URL_PARAMS);
const REVIEW_PANEL = URL_PARAMS.get("review") === "1";
const REDUCED_MOTION_QUERY = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
let REDUCED_MOTION = !!(REDUCED_MOTION_QUERY && REDUCED_MOTION_QUERY.matches);

// ------------------------------------------------------------------ state
const state = {
	manifest: null,
	roofKit: null,
	snapshot: null,
	kit: null,
	prototypes: {},
	textures: {},
	materials: null,
	view: null,
	worker: null,
	pending: new Map(),
	nextReqId: 1,
	profile: PROFILE0,
	language: LANG0,
	pinsVisible: PINS_VISIBLE,
	pose: { x: 0, y: 1900, z: 0, headingDeg: 112, pitchDeg: -17.5 },
	restView: "city",
	activeView: "city",
	level: 1,
	activeArea: VIEW_DEFS.city.area,
	flight: null,
	transition: null,
	inertia: null,
	pointers: new Map(),
	drag: null,
	pinch: null,
	dirty: true,
	ready: false,
	allLoaded: false,
	loadedSectors: 0,
	failedSectors: [],
	priorityKeys: new Set(),
	pendingRetry: new Map(),
	fallbacks: new Map(),
	fallbackRoot: null,
	fallbackLoader: null,
	fallbackTimer: 0,
	fallbackActiveKeys: [],
	openingFallback: { start: false, done: false, startedAt: 0, doneAt: null, total: 0, loaded: 0, failed: 0, gateTimer: 0, atlasTex: null, atlasCanvas: null, cols: 0, rows: 0, cell: 0, minX: 0, minZ: 0, meshes: 0, doneReason: null, coverFadeBase: null, skirtMesh: null, skirtMaterial: null },
	openingProgressRequested: false,
	retrying: false,
	retryPendingKeys: new Set(),
	buildQueue: [],
	buildBusy: false,
	warmQueue: [],
	warmBusy: false,
	viewBuilding: false,
	buildSlices: 0,
	revealProgress: null,
	drainRetryTimer: 0,
	openingHold: { active: false, quiescing: false, motion: false, startedAt: 0, descentAt: null, endAt: null, reason: null, timeout: false, pathWasReady: false, capS: 0, quiesceAt: null, quiesceFrames: 0, attachStarts0: 0, compileStarts0: 0 },
	openingHoldWarmTimer: 0,
	openingSlowRenderTimer: 0,
	openingSlowRenderNow: false,
	openingSlowFrame: false,
	openingPlan: null,
	openingFetchLog: [],
	openingStretch: { scale: 1, lastAt: 0 },
	openingMotionPerf: { frames: [], startedAt: 0, endedAt: 0, maxOutsideMs: 0, maxRafGapMs: 0, starts: { build: 0, attach: 0, warm: 0, compile: 0 }, blocks: { build: 0, attach: 0, warm: 0, compile: 0 } },
	openingRecentFrames: [],
	openingProgressVisible: false,
	openingRafLast: null,
	lastRenderDurationMs: 0,
	hidden: !!document.hidden,
	contextLost: false,
	failedWebgl: false,
	restoring: false,
	restorePromise: null,
	heldView: null,
	stalled: false,
	failedPriority: false,
	firstLoadRenderRequested: false,
	lastCanvas: null,
	shadowState: null,
	firstGeometryFrameAt: null,
	slowFrameDetected: false,
	loop: { running: false, rafId: 0 },
	shadowDirty: true,
	lastRenderAt: 0,
	lastInputAt: 0,
	manual: false,
	world: {
		effects: { ...EFFECTS0 },
		clock: { ...WORLD_CLOCK0 },
		simTime: 0,
		lastSimUpdateAt: 0,
		lastAmbientAt: 0,
		palette: null,
		light: null,
		skyLoaded: false,
		skyLoading: false,
		skyFailed: false,
		life: { boat: null, colectivo: null },
		bootApplied: false,
	},
	layers: { land: null, marine: null, cityLights: null, roofLife: null, coast: null },
	ambient: { running: false, timer: 0, rafId: 0, lastScheduleAt: 0, lastFrameAt: 0, pausedReason: "init" },
	power: { supported: false, level: null, charging: null, lowPower: false, saveData: false, error: null },
	assembly: {
		enabled: !ASSEMBLY_DISABLED && !REDUCED_MOTION,
		suppressed: false, startAt: null, active: false, settledCount: 0,
	},
	events: [],
	metrics: {
		frames: 0, renderCalls: 0, rendersDuringHidden: 0, frameIntervals: [], renderTimesMs: [],
		firstPaintAt: null, firstGeographyAt: null, usableAt: null, readyAt: null,
		peakTriangles: 0, peakDrawCalls: 0, lastTriangles: 0, lastDrawCalls: 0,
		requestsStarted: 0, requestsCompleted: 0, requestsFailed: 0, retries: 0,
		bytesFetchedTiles: 0, bytesFetchedTileBodies: 0, bytesDecodedTiles: 0, bytesShared: 0, workerGunzipMs: 0, workerDecodeMs: 0,
		clusterReveals: 0, visibleSwaps: 0, inputEvents: 0, wheelEvents: 0, pointerEvents: 0, keyEvents: 0,
		tourStarted: 0, tourCompleted: 0, viewRequests: 0,
		resizeCount: 0, contextLostCount: 0, contextRestoredCount: 0, restoreMs: 0,
		heldViews: 0, lateSettles: 0, shadowUpdates: 0, timeouts: 0,
		fallbackRequests: 0, fallbackLoaded: 0, fallbackFailed: 0, fallbackRetired: 0, fallbackReveals: 0, fallbackBytes: 0,
		firstGeometryFrameAt: null,
		ambientFrames: 0, ambientRenderCalls: 0, ambientFrameIntervals: [], ambientSimSteps: 0, ambientScheduledSkips: 0, ambientStartCount: 0, ambientStopCount: 0,
		skyCloudRequests: 0, skyCloudLoaded: 0, bytesWorldSky: 0, worldPeriodChanges: 0, clockChanges: 0, effectChanges: 0,
		buildMsTotal: 0, buildMsMax: 0, buildGroundMs: 0, buildForestMs: 0, buildTreesMs: 0, slowRenders: [], authorityWrites: 0,
		buildSlices: 0, warmJobs: 0, warmMs: 0, revealProgressEvents: 0, lastRevealProgressAt: 0, retryPasses: 0,
		openingHoldMs: null, openingHoldBreakdown: null, openingHoldWireMs: null, openingHoldBuildMs: null, openingHoldPacingMs: null, openingDescentAt: null, openingTimeout: false, openingTimeoutAt: null, openingMotionFrames: 0, openingMotionMaxOutsideMs: 0, openingMotionMaxRafGapMs: 0, openingMotionStarts: null, openingMotionMinScale: 1, openingMotionStretchFrames: 0,
	},
};
const profile = () => state.profile;
const now = () => performance.now();

function ev(type, info = {}) {
	const e = { t: Math.round(now() * 10) / 10, type, ...info };
	state.events.push(e);
	if (state.events.length > 600) state.events.splice(0, state.events.length - 600);
	if (typeof emitEvent === "function") { try { emitEvent(e); } catch (_) {} }
}

// ------------------------------------------------------------------ copy + snapshot dashboard
const LEVEL_IDS = ["city", "neighbourhood", "listing"];
const COPY = {
	en: {
		lang: "en", read: "READ ↗",
		kicker: { city: "02 / CITY · TULUM", neighbourhood: "03 / NEIGHBOURHOOD · ALDEA ZAMA", listing: "HOME · 04" },
		priceSmall: { city: "USD median", neighbourhood: "USD median", listing: "USD · single published ask" },
		facts: "Condo · 1–2 beds · 29 m² · Ready now<br>Price list 17 Sep 2026 · MXN 2,887,500",
		viewProp: "View property ↗",
		areaNoteListing: "Approximate area: Aldea Zama · Location precision unknown",
		areaNoteHood: "Approximate area: Aldea Zama",
		cmpTitle: "Asking price", cmpSub: "USD · published starting asks",
		deltaText: "<b>below neighbourhood median</b><br>n = 10 priced listings (22 total) · not a market index",
		scopes: { region: "The coast", cityTulum: "Tulum", hoodAldeaZama: "Aldea Zama" },
		subject: "Muwan", subjectSub: "1 listing · starting ask",
		viewLabel: "Views", fly: "▶ Aerial tour", flyOn: "■ Stop tour", reset: "↺ Reset",
		listingsWord: "listings", pricedWord: "priced",
		areaK: (n) => `Approximate area · ${n}`, areaS: "Location precision unknown — not a rooftop point",
		crumbs: ["The coast", "Tulum", "Aldea Zama", "Muwan"],
		boot: "Tulum · whole-city aerial overview",
		levelStatus: { city: "Level 1 of 3 · City — whole Tulum & coast", neighbourhood: "Level 2 of 3 · Neighbourhood — Aldea Zama district", listing: "Level 3 of 3 · Listing — Muwan in Aldea Zama · approximate area only", free: "Free view — choose a level to return to the journey" },
		backTo: { neighbourhood: "← City", listing: "← Neighbourhood" },
		retry: "Retry", retrying: "Retrying failed tiles…",
		loadFailed: (n, core) => `${n} sector${n > 1 ? "s" : ""} failed to load${core ? " — holding the broader view" : " — provisional coverage shown"}`,
		sheetExpand: "Expand details", sheetCollapse: "Collapse details",
		move: "Move", navOpenLabel: "Open accessible map movement controls", navCloseLabel: "Close accessible map movement controls",
		navTitle: "Move the map",
		navHint: "Drag to pan · Right-drag or Shift-drag to rotate / tilt · Scroll to zoom · Two fingers twist, pinch and tilt · Keys: arrows, Q/E, Z/X, N, R",
		mapHelp: "Drag to pan, right-drag or Shift-drag to rotate and tilt, scroll to zoom. Arrow keys pan, Q and E rotate, Z and X tilt, plus and minus zoom, N faces north, R resets, F starts the aerial tour. The compass button aligns north and the Move button opens accessible movement buttons.",
		compassTitle: "Align to north",
		compassAria: (heading, dir) => `Compass. Heading ${heading} degrees, facing ${dir}. Activate to align with north.`,
		dirs: ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"],
		mapStatus: (heading, dir, alt, free) => `${free ? "Free view" : "Preset view"} · facing ${dir} (${heading}°) · altitude ${alt} m`,
		navItems: [
			{ key: "pan-left", long: "◀ Pan", short: "◀", aria: "Pan left" },
			{ key: "pan-up", long: "▲ Pan", short: "▲", aria: "Pan up" },
			{ key: "pan-right", long: "Pan ▶", short: "▶", aria: "Pan right" },
			{ key: "pan-down", long: "Pan ▼", short: "▼", aria: "Pan down" },
			{ key: "rot-left", long: "↺ Rotate", short: "↺", aria: "Rotate left" },
			{ key: "rot-right", long: "Rotate ↻", short: "↻", aria: "Rotate right" },
			{ key: "tilt-up", long: "Tilt ▲", short: "T▲", aria: "Tilt toward horizon" },
			{ key: "tilt-down", long: "Tilt ▼", short: "T▼", aria: "Tilt toward top-down" },
			{ key: "zoom-in", long: "Zoom +", short: "+", aria: "Zoom in" },
			{ key: "zoom-out", long: "Zoom −", short: "−", aria: "Zoom out" },
			{ key: "north", long: "N North", short: "N", aria: "Face north" },
		],
	},
	es: {
		lang: "es", read: "LEER ↗",
		kicker: { city: "02 / CIUDAD · TULUM", neighbourhood: "03 / BARRIO · ALDEA ZAMA", listing: "HOGAR · 04" },
		priceSmall: { city: "USD mediana", neighbourhood: "USD mediana", listing: "USD · precio solicitado único publicado" },
		facts: "Condo · 1–2 rec. · 29 m² · Entrega inmediata<br>Lista de precios 17 sep 2026 · MXN 2,887,500",
		viewProp: "Ver propiedad ↗",
		areaNoteListing: "Área aproximada: Aldea Zama · Precisión de ubicación desconocida",
		areaNoteHood: "Área aproximada: Aldea Zama",
		cmpTitle: "Precio solicitado", cmpSub: "USD · precios solicitados publicados",
		deltaText: "<b>por debajo de la mediana de la colonia</b><br>n = 10 listados con precio (22 en total) · no es un índice de mercado",
		scopes: { region: "La costa", cityTulum: "Tulum", hoodAldeaZama: "Aldea Zama" },
		subject: "Muwan", subjectSub: "1 listado · precio inicial",
		viewLabel: "Vistas", fly: "▶ Recorrido aéreo", flyOn: "■ Detener recorrido", reset: "↺ Reiniciar",
		listingsWord: "listados", pricedWord: "con precio",
		areaK: (n) => `Área aproximada · ${n}`, areaS: "Precisión de ubicación desconocida — no es un punto de techo",
		crumbs: ["La costa", "Tulum", "Aldea Zama", "Muwan"],
		boot: "Tulum · vista aérea de la ciudad completa",
		levelStatus: { city: "Nivel 1 de 3 · Ciudad — Tulum y costa", neighbourhood: "Nivel 2 de 3 · Barrio — Aldea Zama", listing: "Nivel 3 de 3 · Anuncio — Muwan en Aldea Zama · solo área aproximada", free: "Vista libre — elige un nivel para volver al recorrido" },
		backTo: { neighbourhood: "← Ciudad", listing: "← Barrio" },
		retry: "Reintentar", retrying: "Reintentando sectores fallidos…",
		loadFailed: (n, core) => `${n} ${n === 1 ? "sector no se pudo cargar" : "sectores no se pudieron cargar"}${core ? " — se mantiene la vista más amplia" : " — cobertura provisional visible"}`,
		sheetExpand: "Ampliar detalles", sheetCollapse: "Contraer detalles",
		move: "Mover", navOpenLabel: "Abrir controles accesibles de movimiento del mapa", navCloseLabel: "Cerrar controles accesibles de movimiento del mapa",
		navTitle: "Mover el mapa",
		navHint: "Arrastra para desplazar · Botón derecho o Mayús para girar / inclinar · Rueda para acercar · Dos dedos giran, pellizcan e inclinan · Teclas: flechas, Q/E, Z/X, N, R",
		mapHelp: "Arrastra para desplazar, botón derecho o Mayús para girar e inclinar, rueda para acercar. Flechas desplazan, Q y E giran, Z y X inclinan, más y menos acercan, N orienta al norte, R reinicia, F inicia el recorrido aéreo. El botón de brújula orienta al norte y el botón Mover abre controles accesibles de movimiento.",
		compassTitle: "Orientar al norte",
		compassAria: (heading, dir) => `Brújula. Rumbo ${heading} grados, mirando al ${dir}. Activar para orientar al norte.`,
		dirs: ["norte", "noreste", "este", "sureste", "sur", "suroeste", "oeste", "noroeste"],
		mapStatus: (heading, dir, alt, free) => `${free ? "Vista libre" : "Vista predefinida"} · rumbo al ${dir} (${heading}°) · altitud ${alt} m`,
		navItems: [
			{ key: "pan-left", long: "◀ Mover", short: "◀", aria: "Desplazar a la izquierda" },
			{ key: "pan-up", long: "▲ Mover", short: "▲", aria: "Desplazar hacia arriba" },
			{ key: "pan-right", long: "Mover ▶", short: "▶", aria: "Desplazar a la derecha" },
			{ key: "pan-down", long: "Mover ▼", short: "▼", aria: "Desplazar hacia abajo" },
			{ key: "rot-left", long: "↺ Girar", short: "↺", aria: "Girar a la izquierda" },
			{ key: "rot-right", long: "Girar ↻", short: "↻", aria: "Girar a la derecha" },
			{ key: "tilt-up", long: "Incl. ▲", short: "T▲", aria: "Inclinar hacia el horizonte" },
			{ key: "tilt-down", long: "Incl. ▼", short: "T▼", aria: "Inclinar hacia vista cenital" },
			{ key: "zoom-in", long: "Acercar +", short: "+", aria: "Acercar" },
			{ key: "zoom-out", long: "Alejar −", short: "−", aria: "Alejar" },
			{ key: "north", long: "N Norte", short: "N", aria: "Orientar al norte" },
		],
	},
};
const MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_ES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
function dateParts(iso, lang) {
	const d = new Date(iso);
	const M = lang === "es" ? MONTHS_ES : MONTHS_EN;
	return { day: d.getUTCDate(), month: M[d.getUTCMonth()], year: d.getUTCFullYear(), hh: String(d.getUTCHours()).padStart(2, "0"), mm: String(d.getUTCMinutes()).padStart(2, "0") };
}
function fmtDateShort(iso, lang) { const p = dateParts(iso, lang); return `${p.day} ${p.month} ${p.year}`; }
function domainMaxFrom(snap) {
	const d = snap.domain || {};
	return (d.domainUsd && d.domainUsd[1]) || d.upperTick || 500000;
}
function dashboardLevel() {
	const av = state.activeView;
	if (av && VIEW_DEFS[av]) return av;
	return LEVEL_IDS[Math.max(0, Math.min(2, (state.level || 1) - 1))];
}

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

function updateNavUI() {
	const C = COPY[state.language];
	const av = state.activeView;
	document.querySelectorAll("#viewRow [data-view]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.view === av ? "true" : "false"));
	const status = $("#levelStatus");
	if (status) status.textContent = nativeLevelStatus(av, C);
	const back = $("#btn-back");
	if (back) {
		if (av === "neighbourhood" || av === "listing") { back.hidden = false; back.textContent = C.backTo[av]; }
		else back.hidden = true;
	}
	document.querySelectorAll("#crumbs [data-crumb]").forEach((li) => {
		const active = !!(av && ((av === "city" && li.dataset.crumb === "tulum") || (av === "neighbourhood" && li.dataset.crumb === "aldea") || (av === "listing" && li.dataset.crumb === "muwan")));
		li.classList.toggle("active", active);
	});
	updateAreaPinText();
}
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

function setFreeView() { if (state.activeView !== null) { state.activeView = null; updateNavUI(); } }

// ------------------------------------------------------------------ P2 revision: sheet toggle, compass, accessible map controls
let announceTimer = 0;
let lastAnnounce = "";
function cardinalIndex(h) { return Math.round((((h % 360) + 360) % 360) / 45) % 8; }
function sheetCollapsed() { return document.documentElement.classList.contains("sheet-collapsed"); }
function updateSheetCopy() {
	const C = COPY[state.language];
	const btn = $("#sheet-toggle");
	if (!btn) return;
	const col = sheetCollapsed();
	btn.setAttribute("aria-expanded", col ? "false" : "true");
	const label = col ? C.sheetExpand : C.sheetCollapse;
	btn.setAttribute("aria-label", label);
	btn.title = label;
}
function updateCompass(force = false) {
	const el = $("#compass");
	if (!el) return;
	const C = COPY[state.language];
	const h = state.pose.headingDeg;
	const deg = ((Math.round(h) % 360) + 360) % 360;
	// ATLAS-PERF-R3: DOM projection writes only on change.
	const rose = state.__compassRose || (state.__compassRose = $("#compassRose"));
	const __rot = `rotate(${(-h).toFixed(2)} 24 24)`;
	if (rose && state.__compassRot !== __rot) { state.__compassRot = __rot; rose.setAttribute("transform", __rot); }
	const d = $("#compassDeg");
	if (d && d.textContent !== `${deg}°`) d.textContent = `${deg}°`;
	const key = `${state.language}|${deg}`;
	if (force || el.dataset.ariaKey !== key) {
		el.dataset.ariaKey = key;
		el.setAttribute("aria-label", C.compassAria(deg, C.dirs[cardinalIndex(h)]));
		el.title = C.compassTitle;
	}
}
function updateMapToolsCopy() {
	const C = COPY[state.language];
	const mv = $("#btn-nav");
	const pad = $("#navPad");
	const open = !!(pad && !pad.hidden);
	if (mv) {
		mv.textContent = C.move;
		mv.setAttribute("aria-expanded", open ? "true" : "false");
		mv.setAttribute("aria-label", open ? C.navCloseLabel : C.navOpenLabel);
		mv.title = open ? C.navCloseLabel : C.navOpenLabel;
	}
	const closeBtn = $("#navPadClose");
	if (closeBtn) {
		closeBtn.setAttribute("aria-label", state.language === "es" ? "Cerrar controles de movimiento del mapa" : "Close map movement controls");
		closeBtn.title = closeBtn.getAttribute("aria-label");
	}
	const title = $("#navPadTitle");
	if (title) title.textContent = C.navTitle;
	const hint = $("#navPadHint");
	if (hint) hint.textContent = C.navHint;
	if (pad) pad.setAttribute("aria-label", C.navTitle);
	document.querySelectorAll("#navPad [data-nav]").forEach((b) => {
		const it = C.navItems.find((x) => x.key === b.dataset.nav);
		if (!it) return;
		const l = b.querySelector(".np-long"), s = b.querySelector(".np-short");
		if (l) l.textContent = it.long;
		if (s) s.textContent = it.short;
		b.setAttribute("aria-label", it.aria);
		b.title = it.aria;
	});
	const help = $("#mapHelp");
	if (help) help.textContent = C.mapHelp;
	const canvas = $("#c");
	if (canvas) {
		canvas.setAttribute("aria-label", state.language === "es" ? "Miniatura aérea de Tulum con mar y costa" : "Tulum whole-city aerial miniature with sea and coast");
		canvas.title = C.mapHelp;
	}
	updateCompass(true);
}
function announceMap() {
	const el = $("#mapStatus");
	if (!el) return;
	const C = COPY[state.language];
	const h = state.pose.headingDeg;
	const deg = ((Math.round(h) % 360) + 360) % 360;
	const txt = C.mapStatus(deg, C.dirs[cardinalIndex(h)], Math.round(state.pose.y), state.activeView == null);
	if (txt !== lastAnnounce) { lastAnnounce = txt; el.textContent = txt; }
}
function scheduleAnnounce() {
	clearTimeout(announceTimer);
	announceTimer = setTimeout(announceMap, 180);
}
function setNavPadOpen(open) {
	const pad = $("#navPad");
	if (!pad) return;
	pad.hidden = !open;
	updateMapToolsCopy();
}
function toggleSheet(force) {
	const root = document.documentElement;
	const collapsed = force != null ? !!force : !root.classList.contains("sheet-collapsed");
	root.classList.toggle("sheet-collapsed", collapsed);
	updateSheetCopy();
	ev("sheet-toggle", { collapsed });
	if (state.profile === "phone") {
		const relayout = () => { try { handleResize("sheet-toggle"); } catch (_) {} };
		requestAnimationFrame(relayout);
		setTimeout(relayout, 80);
	}
	requestRender();
	return collapsed;
}
function alignNorth() {
	if (!state.view) {
		beginInteraction("north");
		state.pose = clampPose({ ...state.pose, headingDeg: 0 });
		setFreeView(); scheduleAnnounce(); requestRender();
		return { mode: "immediate", headingDeg: 0 };
	}
	beginInteraction("north");
	const t = groundTargetFromPose(state.pose);
	const h0 = state.pose.headingDeg;
	const dh = ((0 - h0 + 540) % 360) - 180;
	if (Math.abs(dh) < 0.05) {
		setFreeView(); applyPose(); scheduleAnnounce(); requestRender();
		return { mode: "noop", headingDeg: state.pose.headingDeg };
	}
	const h1 = h0 + dh, y0 = state.pose.y, p0 = state.pose.pitchDeg;
	const target = [t.x, t.z];
	const dur = Math.max(0.22, Math.min(0.68, 0.22 + Math.abs(dh) / 360 * 0.42));
	const path = {
		durationS: dur,
		at(u) {
			const uu = Math.max(0, Math.min(1, u));
			const s = uu * uu * (3 - 2 * uu);
			return clampPose(poseFromTarget(target, y0, h0 + (h1 - h0) * s, p0));
		},
	};
	if (REDUCED_MOTION) {
		state.pose = path.at(1);
		setFreeView(); applyPose(); scheduleAnnounce(); requestRender();
		ev("north-align", { immediate: true, deltaDeg: Math.round(dh * 10) / 10 });
		return { mode: "immediate", headingDeg: state.pose.headingDeg };
	}
	state.transition = { path, startAt: now(), targetView: null, reason: "north" };
	setFreeView();
	ev("north-align", { durationS: Math.round(dur * 1000) / 1000, deltaDeg: Math.round(dh * 10) / 10 });
	requestRender();
	return { mode: "animated", durationS: dur, deltaDeg: Math.round(dh * 10) / 10 };
}

// ------------------------------------------------------------------ P2 living world: one shared clock, palettes, effects
const WORLD_U = {
	uTime: { value: 0 }, uSkyTime: { value: 0 },
	uSunDir: { value: SUN_DIR.clone() }, uMoonDir: { value: new THREE.Vector3(0, 1, 0) }, uLightDir: { value: SUN_DIR.clone() },
	uSunElev: { value: 39 }, uMoonUp: { value: 0 }, uMoonFrac: { value: 0.5 },
	uSkyZenith: { value: new THREE.Vector3(0.13, 0.40, 0.72) }, uSkyMid: { value: new THREE.Vector3(0.38, 0.66, 0.87) }, uSkyLow: { value: new THREE.Vector3(0.73, 0.86, 0.90) },
	uHaze: { value: new THREE.Vector3(...HAZE_DISPLAY) },
	uCloudColor: { value: new THREE.Vector3(0.97, 0.98, 0.99) }, uCloudOpacity: { value: 0.55 },
	uSkyTex: { value: null }, uSkyTexReady: { value: 0 },
	uSeaFoam: { value: new THREE.Vector3(0.93, 0.97, 0.94) }, uSeaShallow: { value: new THREE.Vector3(0.26, 0.80, 0.78) },
	uSeaTurq: { value: new THREE.Vector3(0.07, 0.64, 0.76) }, uSeaLagoon: { value: new THREE.Vector3(0.045, 0.47, 0.68) },
	uSeaReef: { value: new THREE.Vector3(0.035, 0.35, 0.52) }, uSeaMid: { value: new THREE.Vector3(0.032, 0.30, 0.60) },
	uSeaDeep: { value: new THREE.Vector3(0.022, 0.20, 0.48) },
	uGlintColor: { value: new THREE.Vector3(1.0, 0.90, 0.73) }, uGlintStrength: { value: 1.0 }, uFoamStrength: { value: 1.0 },
	uHorizonLandTint: { value: new THREE.Vector3(1, 1, 1) }, uSandTint: { value: new THREE.Vector3(1, 1, 1) },
	uGlassLow: { value: new THREE.Vector3(0.12, 0.22, 0.27) }, uGlassHigh: { value: new THREE.Vector3(0.46, 0.64, 0.70) },
	uWarmWindow: { value: new THREE.Vector3(1.0, 0.66, 0.34) }, uWindowLevel: { value: 0 },
	uDayNightOn: { value: 1 }, uAtmosphereOn: { value: 1 }, uGlintsOn: { value: 1 }, uWindowsOn: { value: 1 },
	uCloudShadeOn: { value: 1 }, uCloudShadeAmt: { value: 1 }, uWindOn: { value: 1 }, uWindStrength: { value: 1 },
	uSurfOn: { value: 1 }, uSurfStrength: { value: 1 }, uWaterOn: { value: 1 },
	uDamp: { value: 0 }, uWaveDir: { value: new THREE.Vector2(0.82, 0.57) }, uWaveAmp: { value: 1 }, uBreakerWidth: { value: 1 },
	uCoverBBox: { value: new THREE.Vector4(-4800, -6400, 11200, 12800) }, uCoverFade: { value: 0.0 },
	uGroundCoastField: { value: null }, uGroundFieldBBox: { value: new THREE.Vector4(-9000, -9000, 25000, 23000) },
};
const WORLD_PALETTES = {
	day: {
		skyZenith: [0.10, 0.36, 0.72], skyMid: [0.28, 0.59, 0.86], skyLow: [0.46, 0.72, 0.90], haze: [0.60, 0.78, 0.90],
		landTint: [1.0, 1.0, 1.0], sandTint: [1.0, 1.0, 1.0],
		seaFoam: [0.93, 0.97, 0.94], seaShallow: [0.22, 0.76, 0.75], seaTurq: [0.06, 0.61, 0.75], seaLagoon: [0.042, 0.45, 0.67],
		seaReef: [0.035, 0.35, 0.52], seaMid: [0.032, 0.30, 0.60], seaDeep: [0.022, 0.20, 0.48],
		glintColor: [1.0, 0.84, 0.58], glintStrength: 0.85, foamStrength: 1.0,
		cloudColor: [0.97, 0.98, 0.99], cloudOpacity: 0.36,
		hemiSky: [0.86, 0.93, 1.0], hemiGround: [0.78, 0.68, 0.52], hemiInt: 1.14,
		sunColor: [1.0, 0.89, 0.71], sunInt: 3.0, exposure: 1.14,
		glassLow: [0.12, 0.22, 0.27], glassHigh: [0.46, 0.64, 0.70],
		warmWindow: [1.0, 0.66, 0.34], windowLevel: 0.0,
		cloudShadeAmt: 1.0, windStrength: 1.0, surfStrength: 1.0,
	},
	sunset: {
		skyZenith: [0.18, 0.25, 0.48], skyMid: [0.55, 0.38, 0.46], skyLow: [1.0, 0.58, 0.34], haze: [0.93, 0.62, 0.42],
		landTint: [0.88, 0.72, 0.60], sandTint: [1.0, 0.84, 0.68],
		seaFoam: [0.95, 0.84, 0.74], seaShallow: [0.38, 0.60, 0.58], seaTurq: [0.16, 0.44, 0.52], seaLagoon: [0.11, 0.30, 0.44],
		seaReef: [0.14, 0.22, 0.30], seaMid: [0.08, 0.15, 0.32], seaDeep: [0.04, 0.08, 0.23],
		glintColor: [1.0, 0.66, 0.34], glintStrength: 0.95, foamStrength: 0.9,
		cloudColor: [1.0, 0.72, 0.52], cloudOpacity: 0.44,
		hemiSky: [1.0, 0.80, 0.70], hemiGround: [0.64, 0.49, 0.38], hemiInt: 2.60,
		sunColor: [1.0, 0.66, 0.38], sunInt: 3.20, exposure: 1.22,
		glassLow: [0.22, 0.17, 0.20], glassHigh: [0.78, 0.46, 0.30],
		warmWindow: [1.12, 0.55, 0.21], windowLevel: 0.55,
		cloudShadeAmt: 0.95, windStrength: 0.95, surfStrength: 0.95,
	},
	night: {
		skyZenith: [0.085, 0.075, 0.20], skyMid: [0.145, 0.12, 0.27], skyLow: [0.32, 0.24, 0.40], haze: [0.145, 0.115, 0.24],
		landTint: [0.30, 0.34, 0.48], sandTint: [0.36, 0.38, 0.52],
		seaFoam: [0.40, 0.48, 0.60], seaShallow: [0.13, 0.22, 0.33], seaTurq: [0.08, 0.15, 0.28], seaLagoon: [0.055, 0.10, 0.23],
		seaReef: [0.05, 0.085, 0.19], seaMid: [0.035, 0.06, 0.17], seaDeep: [0.022, 0.04, 0.13],
		glintColor: [0.62, 0.74, 1.0], glintStrength: 0.30, foamStrength: 0.45,
		cloudColor: [0.18, 0.20, 0.38], cloudOpacity: 0.17,
		hemiSky: [0.44, 0.50, 0.70], hemiGround: [0.22, 0.24, 0.32], hemiInt: 0.62,
		sunColor: [0.60, 0.66, 0.86], sunInt: 0.40, exposure: 1.04,
		glassLow: [0.02, 0.03, 0.08], glassHigh: [0.07, 0.10, 0.18],
		warmWindow: [1.35, 0.50, 0.12], windowLevel: 1.0,
		cloudShadeAmt: 0.72, windStrength: 0.88, surfStrength: 0.70,
	},
};
function worldSmooth(a, b, x) { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }
function worldPhase(sunElev) {
	const day = worldSmooth(8, 24, sunElev);
	const night = 1 - worldSmooth(-8, 2, sunElev);
	let sunset = Math.max(0, 1 - day - night);
	const sum = day + night + sunset || 1;
	return { day: day / sum, sunset: sunset / sum, night: night / sum };
}
function blendWorldPalette(w) {
	const out = {};
	for (const k of Object.keys(WORLD_PALETTES.day)) {
		const d = WORLD_PALETTES.day[k], s = WORLD_PALETTES.sunset[k], n = WORLD_PALETTES.night[k];
		if (Array.isArray(d)) out[k] = [d[0] * w.day + s[0] * w.sunset + n[0] * w.night, d[1] * w.day + s[1] * w.sunset + n[1] * w.night, d[2] * w.day + s[2] * w.sunset + n[2] * w.night];
		else out[k] = d * w.day + s * w.sunset + n * w.night;
	}
	return out;
}
function dirFromAzEl(azDeg, elDeg) {
	const az = azDeg * Math.PI / 180, el = elDeg * Math.PI / 180, c = Math.cos(el);
	return new THREE.Vector3(Math.sin(az) * c, Math.sin(el), -Math.cos(az) * c);
}
function setThreeColor(target, rgb) { target.setRGB(rgb[0], rgb[1], rgb[2], THREE.SRGBColorSpace); return target; }
/* ATLAS-CONDITIONS */
const ATLAS_CONDITIONS = {"schema":"atlas-v4-conditions/1","observedAt":"2026-12-22T17:00:00.000Z","source":{"provider":"fixture","note":"Deterministic test conditions for the Atlas preview; not a live observation."},"attribution":"Weather data by Open-Meteo.com (CC BY 4.0)","sea":{"waveHeightM":0.25,"periodS":8.5,"directionDeg":95},"sky":{"cloudCover":5,"lowCloud":0,"precipMmH":0,"visibilityM":24000},"wind":{"speedMs":2.2,"gustMs":3.4,"directionDeg":110}};
const ATLAS_CONDITIONS_ATTRIBUTION = "Weather data by Open-Meteo.com (CC BY 4.0)";
function _condClamp(x, a, b) { return Math.min(b, Math.max(a, x)); }
function _condSmooth(a, b, x) { const t = _condClamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
function _condMix(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }
function _condLum(c) { return c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722; }
function _condDesat(c, amt) { const l = _condLum(c); return _condMix(c, [l, l, l], _condClamp(amt, 0, 1)); }
function _condScale(c, k) { return [c[0] * k, c[1] * k, c[2] * k]; }
function _condDirVec(deg) { const r = (Number(deg) || 0) * Math.PI / 180; return [-Math.sin(r), Math.cos(r)]; }
function applyAtlasConditions(p, fx) {
	const U = WORLD_U;
	if (!ATLAS_CONDITIONS) {
		U.uDamp.value = 0; U.uWaveAmp.value = 1; U.uBreakerWidth.value = 1; U.uWaveDir.value.set(0.82, 0.57);
		return { applied: false, observedAt: null, attribution: null, values: null };
	}
	const C = ATLAS_CONDITIONS, sea = C.sea || {}, sky = C.sky || {}, wind = C.wind || {};
	const waveM = _condClamp(Number.isFinite(sea.waveHeightM) ? sea.waveHeightM : 0.6, 0, 8);
	const periodS = _condClamp(Number.isFinite(sea.periodS) ? sea.periodS : 8, 3, 20);
	const cloudPct = _condClamp(Number.isFinite(sky.cloudCover) ? sky.cloudCover : 0, 0, 100);
	const lowPct = _condClamp(Number.isFinite(sky.lowCloud) ? sky.lowCloud : 0, 0, 100);
	const precip = _condClamp(Number.isFinite(sky.precipMmH) ? sky.precipMmH : 0, 0, 20);
	const visM = Number.isFinite(sky.visibilityM) ? sky.visibilityM : 24000;
	const windMs = _condClamp(Number.isFinite(wind.speedMs) ? wind.speedMs : 4, 0, 40);
	const gustMs = _condClamp(Number.isFinite(wind.gustMs) ? wind.gustMs : windMs, 0, 60);
	const cloudNorm = _condSmooth(0.12, 0.92, cloudPct / 100);
	const lowNorm = _condSmooth(0.15, 0.95, lowPct / 100);
	const cloudAmt = _condClamp(cloudNorm * 0.75 + lowNorm * 0.25, 0, 1);
	const rain = _condSmooth(0.02, 1.8, precip);
	const damp = _condSmooth(0.05, 1.2, precip);
	const visHaze = _condClamp((12000 - visM) / 12000, 0, 1);

	const surfFactor = _condClamp(0.55 + 0.55 * waveM, 0.45, 1.95);
	const foamFactor = _condClamp(0.68 + 0.28 * waveM, 0.55, 1.5);
	const breakerWidth = _condClamp(0.60 + 0.28 * waveM + 0.025 * (periodS - 8), 0.55, 1.85);
	const waveAmp = _condClamp(0.55 + 0.42 * waveM, 0.45, 1.75);
	const glintFactor = _condClamp(1.02 - 0.45 * cloudAmt - 0.38 * rain, 0.22, 1.08);
	const windFactor = _condClamp(0.25 + 0.075 * windMs + 0.025 * gustMs, 0.2, 1.85);
	const sunFactor = _condClamp(1 - 0.55 * cloudAmt - 0.35 * rain, 0.16, 1.02);
	const hemiFactor = 1 + 0.18 * cloudAmt + 0.14 * rain;
	const exposureFactor = 1 - 0.10 * cloudAmt - 0.12 * rain;
	const desat = _condClamp(0.42 * cloudAmt + 0.38 * rain, 0, 0.78);
	const darken = 1 - 0.18 * cloudAmt - 0.22 * rain;
	const grey = [0.64, 0.68, 0.72];
	const hazeMix = _condClamp(0.40 * cloudAmt + 0.30 * rain + 0.35 * visHaze, 0, 0.8);
	const shadeAmt = _condClamp(0.95 + 0.35 * cloudAmt - 0.35 * rain, 0.5, 1.3);
	const cloudOpacityFactor = 1 + 1.25 * cloudAmt + 0.35 * rain;

	// Palette modulation on the freshly blended preset (WORLD_PALETTES stay untouched).
	p.skyZenith = _condMix(_condScale(_condDesat(p.skyZenith, desat), darken), _condScale(grey, 0.78), rain * 0.35);
	p.skyMid = _condMix(_condScale(_condDesat(p.skyMid, desat), darken), _condScale(grey, 0.84), rain * 0.35);
	p.skyLow = _condMix(_condScale(_condDesat(p.skyLow, desat), darken), _condScale(grey, 0.90), rain * 0.35);
	p.haze = _condMix(_condDesat(p.haze, desat * 0.7), _condScale(grey, 0.95), hazeMix);
	p.sunInt *= sunFactor;
	p.sunColor = _condMix(_condDesat(p.sunColor, 0.35 * cloudAmt + 0.25 * rain), [0.88, 0.90, 0.93], 0.35 * rain);
	p.hemiInt *= hemiFactor;
	p.hemiSky = _condMix(_condDesat(p.hemiSky, desat * 0.6), [0.80, 0.84, 0.88], 0.35 * cloudAmt);
	p.exposure *= exposureFactor;
	p.cloudOpacity = _condClamp(p.cloudOpacity * cloudOpacityFactor, 0, 0.98);
	p.cloudColor = _condMix(_condDesat(p.cloudColor, 0.35 * cloudAmt + 0.35 * rain), [0.55, 0.58, 0.62], 0.55 * cloudAmt + 0.25 * rain);
	p.cloudShadeAmt *= shadeAmt;
	p.windStrength *= windFactor;
	p.surfStrength *= surfFactor;
	p.foamStrength *= foamFactor;
	p.glintStrength *= glintFactor;
	p.landTint = _condScale(_condDesat(p.landTint, 0.25 * damp), 1 - 0.22 * damp);
	p.sandTint = _condScale(_condDesat(p.sandTint, 0.22 * damp), 1 - 0.20 * damp);
	p.seaFoam = _condMix(_condDesat(p.seaFoam, 0.35 * rain), [0.82, 0.85, 0.86], 0.35 * rain);
	for (const k of ["seaShallow", "seaTurq", "seaLagoon", "seaReef", "seaMid", "seaDeep"]) {
		if (Array.isArray(p[k])) p[k] = _condScale(_condDesat(p[k], 0.35 * rain + 0.15 * cloudAmt), 1 - 0.18 * rain - 0.06 * cloudAmt);
	}

	U.uDamp.value = damp;
	U.uWaveAmp.value = waveAmp;
	U.uBreakerWidth.value = breakerWidth;
	const waveDirDeg = Number.isFinite(sea.directionDeg) ? sea.directionDeg : (Number.isFinite(wind.directionDeg) ? wind.directionDeg : 305);
	const waveDir = _condDirVec(waveDirDeg);
	U.uWaveDir.value.set(waveDir[0], waveDir[1]);
	const windDir = _condDirVec(Number.isFinite(wind.directionDeg) ? wind.directionDeg : 305);
	const shadowRadius = 1.2 + 2.8 * cloudAmt + 2.2 * rain;
	const v = state.view;
	if (v && v.sun && v.sun.shadow) v.sun.shadow.radius = shadowRadius;

	return {
		applied: true,
		observedAt: C.observedAt || null,
		attribution: ATLAS_CONDITIONS_ATTRIBUTION,
		values: {
			waveHeightM: waveM, periodS: periodS, waveDirectionDeg: Number.isFinite(sea.directionDeg) ? sea.directionDeg : null,
			cloudCoverPct: cloudPct, lowCloudPct: lowPct, precipMmH: precip, visibilityM: visM,
			windSpeedMs: windMs, gustMs: gustMs, windDirectionDeg: Number.isFinite(wind.directionDeg) ? wind.directionDeg : null,
			cloudAmount: Math.round(cloudAmt * 1000) / 1000, rainAmount: Math.round(rain * 1000) / 1000, damp: Math.round(damp * 1000) / 1000,
			surfStrength: Math.round(p.surfStrength * 1000) / 1000, foamStrength: Math.round(p.foamStrength * 1000) / 1000,
			breakerWidth: Math.round(breakerWidth * 1000) / 1000, waveAmp: Math.round(waveAmp * 1000) / 1000,
			glintStrength: Math.round(p.glintStrength * 1000) / 1000,
			windStrength: Math.round(p.windStrength * 1000) / 1000,
			windDir: [Math.round(windDir[0] * 1000) / 1000, Math.round(windDir[1] * 1000) / 1000],
			waveDir: [Math.round(waveDir[0] * 1000) / 1000, Math.round(waveDir[1] * 1000) / 1000],
			cloudShadeAmt: Math.round(p.cloudShadeAmt * 1000) / 1000, cloudOpacity: Math.round(p.cloudOpacity * 1000) / 1000,
			sunInt: Math.round(p.sunInt * 1000) / 1000, hemiInt: Math.round(p.hemiInt * 1000) / 1000,
			exposure: Math.round(p.exposure * 1000) / 1000, shadowRadius: Math.round(shadowRadius * 100) / 100,
			skyDesaturation: Math.round(desat * 1000) / 1000, hazeMix: Math.round(hazeMix * 1000) / 1000,
		},
	};
}
function computeWorldLight() {
	const fx = state.world.effects;
	const clock = state.world.clock;
	const cel = celestialLight(new Date(clock.utcMs));
	let dayPhase = worldPhase(cel.sun.elevation);
	let pal = blendWorldPalette(dayPhase);
	let sunDir = dirFromAzEl(cel.sun.azimuth, cel.sun.elevation);
	let moonDir = dirFromAzEl(cel.moon.azimuth, cel.moon.elevation);
	let keyDir, source, sunElev, moonVis = 0;
	if (!fx.daynight) {
		// P1 fixed day rig (measurement baseline)
		dayPhase = { day: 1, sunset: 0, night: 0 };
		pal = blendWorldPalette(dayPhase);
		sunDir = SUN_DIR.clone();
		sunElev = Math.asin(SUN_DIR.y) * 180 / Math.PI;
		keyDir = sunDir.clone(); source = "sun"; moonVis = 0;
	} else {
		sunElev = cel.sun.elevation;
		moonVis = cel.moonUsable && cel.moon.elevation > 1 ? 1 : 0;
		if (cel.sunUp) { keyDir = sunDir.clone(); source = "sun"; }
		else if (moonVis) { keyDir = moonDir.clone(); source = "moon"; }
		else { keyDir = new THREE.Vector3(0.18, 0.92, 0.35).normalize(); source = "ambient"; }
	}
	if (!fx.atmosphere) {
		// no cloud layer / no extra atmospheric veil; keep lighting/sky coherent
	}
	return { utcMs: clock.utcMs, cel, phase: dayPhase, pal, sunDir, moonDir, keyDir, source, sunElev, moonVis, moonUsable: cel.moonUsable, sunUp: cel.sunUp };
}
function refreshWorld(force = false) {
	const w = state.world;
	if (!force && w.light && w.bootApplied) return;
	const L = computeWorldLight();
	const p = L.pal, fx = w.effects, U = WORLD_U;
	w.conditions = applyAtlasConditions(p, fx);
	w.light = L; w.palette = p; w.bootApplied = true;
	w.phaseLabel = L.phase.night > 0.8 ? "night" : L.phase.day > 0.8 ? "day" : L.phase.sunset > 0.5 ? "sunset" : "dusk";
	U.uSunDir.value.copy(L.sunDir); U.uMoonDir.value.copy(L.moonDir); U.uLightDir.value.copy(L.keyDir);
	U.uSunElev.value = L.sunElev; U.uMoonUp.value = L.moonVis; U.uMoonFrac.value = L.cel.moon.fraction;
	const v3 = (u, arr) => u.value.set(arr[0], arr[1], arr[2]);
	v3(U.uSkyZenith, p.skyZenith); v3(U.uSkyMid, p.skyMid); v3(U.uSkyLow, p.skyLow); v3(U.uHaze, p.haze);
	v3(U.uCloudColor, p.cloudColor); U.uCloudOpacity.value = fx.atmosphere ? p.cloudOpacity : 0;
	v3(U.uSeaFoam, p.seaFoam); v3(U.uSeaShallow, p.seaShallow); v3(U.uSeaTurq, p.seaTurq); v3(U.uSeaLagoon, p.seaLagoon);
	v3(U.uSeaReef, p.seaReef); v3(U.uSeaMid, p.seaMid); v3(U.uSeaDeep, p.seaDeep);
	v3(U.uGlintColor, p.glintColor); U.uGlintStrength.value = fx.glints ? p.glintStrength : 0; U.uFoamStrength.value = p.foamStrength;
	v3(U.uHorizonLandTint, p.landTint); v3(U.uSandTint, p.sandTint);
	v3(U.uGlassLow, p.glassLow); v3(U.uGlassHigh, p.glassHigh); v3(U.uWarmWindow, p.warmWindow);
	U.uWindowLevel.value = fx.windows && fx.daynight ? p.windowLevel : 0;
	U.uDayNightOn.value = fx.daynight ? 1 : 0; U.uAtmosphereOn.value = fx.atmosphere ? 1 : 0;
	U.uGlintsOn.value = fx.glints ? 1 : 0; U.uWindowsOn.value = fx.windows ? 1 : 0;
	// P2A living layers: soft travelling cloud shade/sunlight, coordinated wind, coastal surf
	U.uCloudShadeOn.value = fx.cloudshade ? 1 : 0; U.uCloudShadeAmt.value = p.cloudShadeAmt;
	U.uWindOn.value = fx.wind ? 1 : 0; U.uWindStrength.value = p.windStrength;
	U.uSurfOn.value = fx.surf ? 1 : 0; U.uSurfStrength.value = p.surfStrength;
	U.uWaterOn.value = fx.water ? 1 : 0;
	const v = state.view;
	if (v) {
		setThreeColor(v.hemi.color, p.hemiSky); setThreeColor(v.hemi.groundColor, p.hemiGround); v.hemi.intensity = p.hemiInt;
		setThreeColor(v.sun.color, p.sunColor); v.sun.intensity = p.sunInt;
		setThreeColor(v.scene.fog.color, p.haze); setThreeColor(v.scene.background, p.haze);
		v.renderer.toneMappingExposure = p.exposure;
		state.shadowDirty = true;
	}
	updateAmbientLife();
}
function effectiveAmbientTime() {
	if (state.manual && state.simTime != null) return state.simTime;
	if (REDUCED_MOTION || state.power.lowPower || state.power.saveData) return 0;
	return state.world.simTime;
}
function applyWorldTimeUniforms() {
	const t = effectiveAmbientTime();
	WORLD_U.uTime.value = t;
	WORLD_U.uSkyTime.value = state.world.effects.atmosphere ? t : 0;
}
// ------------------------------------------------------------------ P2A shared field shaders (cloud shade + wind + surf)
// One world-space cloud field dragged along the trade wind (soft 500–800 m shade patches
// crossing ground, roofs, canopy and sea together) and one coherent wind gust field whose
// phase travels across the jungle/palms. All time comes from the single shared clock uniform
// uTime (0 under reduced motion / low power / save-data / hidden tab / manual freeze).
const CLOUD_SHADE_COMMON = `
uniform float uTime, uCloudShadeOn, uCloudShadeAmt, uDamp;
float csHash(vec2 p) { p = fract(p * vec2(123.34, 345.45)); p += dot(p, p + 34.345); return fract(p.x * p.y); }
float csNoise(vec2 p) {
	vec2 i = floor(p), f = fract(p);
	f = f * f * (3.0 - 2.0 * f);
	return mix(mix(csHash(i), csHash(i + vec2(1.0, 0.0)), f.x), mix(csHash(i + vec2(0.0, 1.0)), csHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float cloudShadeAt(vec2 P, float t) {
	vec2 dir = vec2(-0.9397, -0.3420);
	vec2 p = (P - dir * t * 22.0) / 380.0;
	p += vec2(sin(t * 0.090 + p.y * 2.6), cos(t * 0.075 + p.x * 2.3)) * 0.09;
	float n = csNoise(p) * 0.58 + csNoise(p * 2.07 + vec2(3.1, 1.7)) * 0.27 + csNoise(p * 4.30 - vec2(1.3, 5.2)) * 0.15;
	return smoothstep(0.40, 0.62, n);
}
`;
function cloudShadeFactorExpr(posExpr) {
	return `{
	float csV = cloudShadeAt((${posExpr}).xz, uTime);
	float csAmt = clamp(uCloudShadeAmt, 0.0, 1.2) * uCloudShadeOn;
	diffuseColor.rgb *= mix(1.0 + 0.09 * csAmt, 1.0 - 0.36 * csAmt, csV);
	diffuseColor.rgb *= mix(vec3(1.0), vec3(1.04, 1.018, 0.965), csAmt * (1.0 - csV) * 0.55);
	float damp = clamp(uDamp, 0.0, 1.0);
	diffuseColor.rgb *= mix(vec3(1.0), vec3(0.72, 0.75, 0.78), damp * 0.85);
	diffuseColor.rgb = mix(vec3(dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722))), diffuseColor.rgb, 1.0 - 0.28 * damp);
}`;
}
const WIND_COMMON = `
uniform float uTime, uWindOn, uWindStrength;
vec2 windDirXZ() { return vec2(-0.9397, -0.3420); }
float windGustAt(vec2 P, float t) {
	float along = dot(P, windDirXZ());
	float cross = dot(P, vec2(-0.57, 0.82));
	float g = 0.55 + 0.45 * sin(along * 0.011 - t * 0.24 + sin(cross * 0.019) * 1.1);
	return 0.35 + 0.65 * (0.5 + 0.5 * g);
}
`;
function genericCloudPatch(mat, cacheKey, opts = {}) {
	const prev = mat.onBeforeCompile;
	const prevKey = mat.customProgramCacheKey;
	const varName = opts.worldVar || "vCloudW";
	const needsVarying = !opts.worldVar;
	mat.onBeforeCompile = (shader, renderer) => {
		if (prev) prev(shader, renderer);
		shader.uniforms.uTime = WORLD_U.uTime;
		shader.uniforms.uCloudShadeOn = WORLD_U.uCloudShadeOn;
		shader.uniforms.uCloudShadeAmt = WORLD_U.uCloudShadeAmt;
		shader.uniforms.uDamp = WORLD_U.uDamp;
		if (needsVarying) {
			shader.vertexShader = shader.vertexShader
				.replace("#include <common>", "#include <common>\nvarying vec3 vCloudW;")
				.replace("#include <project_vertex>", `#include <project_vertex>
#ifdef USE_INSTANCING
	vCloudW = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
#else
	vCloudW = (modelMatrix * vec4(transformed, 1.0)).xyz;
#endif`);
		}
		const vDecl = needsVarying ? "varying vec3 vCloudW;\n" : "";
		const cAnchor = shader.fragmentShader.includes("#include <color_fragment>") ? "#include <color_fragment>" : "#include <map_fragment>";
		shader.fragmentShader = shader.fragmentShader
			.replace("#include <common>", `#include <common>\n${vDecl}${CLOUD_SHADE_COMMON}`)
			.replace(cAnchor, `${cAnchor}\n${cloudShadeFactorExpr(varName)}`);
	};
	mat.customProgramCacheKey = () => `${prevKey ? prevKey.call(mat) : cacheKey}+cloud-v1`;
	return mat;
}
function windDisplaceBlock(kind) {
	// kind: "forest" uses unit crown geometry; "tree"/"near" use instanced local unit with
	// sway attribute; "card" bends around the card base (no sway attribute).
	if (kind === "forest") {
		return `{
#ifdef USE_INSTANCING
	vec3 cfBase = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
#else
	vec3 cfBase = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
#endif
	float cfGust = windGustAt(cfBase.xz, uTime);
	float cfH = smoothstep(0.06, 0.92, transformed.y);
	float cfRip = sin(dot(cfBase.xz, vec2(0.052, 0.039)) - uTime * 1.55 + aCanopy.x * 6.28318) * 0.60
		+ sin(dot(cfBase.xz, vec2(0.113, -0.071)) - uTime * 2.30 + aCanopy.z * 6.28318) * 0.40;
	float cfAmp = uWindOn * uWindStrength * 0.180 * cfH * (0.40 + 0.60 * cfGust) * (0.62 + 0.38 * cfRip);
	transformed.xz += windDirXZ() * cfAmp;
	transformed.y -= abs(cfAmp) * 0.20 * transformed.y;
}`;
	}
	if (kind === "tree" || kind === "near") {
		return `{
#ifdef USE_INSTANCING
	vec3 cfBase = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
	vec2 cfLx = normalize(instanceMatrix[0].xz + vec2(1e-6));
	vec2 cfLz = normalize(instanceMatrix[2].xz + vec2(1e-6));
	vec2 cfLd = vec2(dot(windDirXZ(), cfLx), dot(windDirXZ(), cfLz));
	float cfGust = windGustAt(cfBase.xz, uTime);
	float cfRip = sin(dot(cfBase.xz, vec2(0.083, 0.061)) - uTime * 1.80 + cfBase.y * 0.07) * 0.55
		+ sin(dot(cfBase.xz, vec2(0.17, -0.11)) - uTime * 2.70 + cfBase.x * 0.05) * 0.45;
	float cfAmp = uWindOn * uWindStrength * ${kind === "tree" ? "0.155" : "0.140"} * sway * (0.40 + 0.60 * cfGust) * (0.62 + 0.38 * cfRip);
	transformed.xz += cfLd * cfAmp;
	transformed.y -= abs(cfAmp) * 0.25 * sway;
#endif
}`;
	}
	if (kind === "card") {
		return `{
#ifdef USE_INSTANCING
	vec3 cfBase = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
	vec2 cfLx = normalize(instanceMatrix[0].xz + vec2(1e-6));
	vec2 cfLz = normalize(instanceMatrix[2].xz + vec2(1e-6));
	vec2 cfLd = vec2(dot(windDirXZ(), cfLx), dot(windDirXZ(), cfLz));
	float cfGust = windGustAt(cfBase.xz, uTime);
	float cfRip = sin(dot(cfBase.xz, vec2(0.083, 0.061)) - uTime * 1.80 + cfBase.y * 0.07) * 0.55
		+ sin(dot(cfBase.xz, vec2(0.17, -0.11)) - uTime * 2.70 + cfBase.x * 0.05) * 0.45;
	float cfPivot = clamp(position.y + 0.5, 0.0, 1.0);
	float cfAmp = uWindOn * uWindStrength * 0.160 * cfPivot * cfPivot * (0.40 + 0.60 * cfGust) * (0.55 + 0.45 * cfRip);
	transformed.xz += cfLd * cfAmp;
	transformed.y -= abs(cfAmp) * 0.22 * cfPivot;
#endif
}`;
	}
	return "";
}
// ------------------------------------------------------------------ view & materials
function buildSkyMaterial() {
	return new THREE.ShaderMaterial({
		side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false, toneMapped: false,
		uniforms: {
			uSunDir: WORLD_U.uSunDir, uMoonDir: WORLD_U.uMoonDir, uMoonUp: WORLD_U.uMoonUp, uMoonFrac: WORLD_U.uMoonFrac,
			uSunElev: WORLD_U.uSunElev, uHaze: WORLD_U.uHaze,
			uSkyZenith: WORLD_U.uSkyZenith, uSkyMid: WORLD_U.uSkyMid, uSkyLow: WORLD_U.uSkyLow,
			uCloudColor: WORLD_U.uCloudColor, uCloudOpacity: WORLD_U.uCloudOpacity, uSkyTex: WORLD_U.uSkyTex, uSkyTexReady: WORLD_U.uSkyTexReady,
			uAtmosphereOn: WORLD_U.uAtmosphereOn, uSkyTime: WORLD_U.uSkyTime,
		},
		vertexShader: `varying vec3 vWorldPos; void main(){
			vec4 wp = modelMatrix * vec4(position, 1.0);
			vWorldPos = wp.xyz;
			gl_Position = projectionMatrix * viewMatrix * wp;
		}`,
		fragmentShader: `
			precision highp float;
			uniform vec3 uSunDir, uMoonDir, uHaze, uSkyZenith, uSkyMid, uSkyLow, uCloudColor;
			uniform float uSunElev, uMoonUp, uMoonFrac, uCloudOpacity, uSkyTexReady, uAtmosphereOn, uSkyTime;
			uniform sampler2D uSkyTex;
			varying vec3 vWorldPos;
			float hash21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
			float vnoise(vec2 p) {
				vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
				float a = hash21(i), b = hash21(i + vec2(1.0, 0.0)), c = hash21(i + vec2(0.0, 1.0)), d = hash21(i + vec2(1.0, 1.0));
				return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
			}
			void main() {
				vec3 d = normalize(vWorldPos - cameraPosition);
				float h = clamp(d.y, -0.05, 1.0);
				vec3 c = mix(uSkyLow, uSkyMid, smoothstep(0.03, 0.22, h));
				c = mix(c, uSkyZenith, smoothstep(0.18, 0.78, h));
				float sunVis = smoothstep(-6.0, 2.0, uSunElev);
				float sunDot = max(dot(d, normalize(uSunDir)), 0.0);
				c += vec3(1.0, 0.80, 0.54) * pow(sunDot, 8.0) * 0.24 * sunVis;
				c += vec3(1.0, 0.92, 0.74) * pow(sunDot, 110.0) * 0.62 * sunVis;
				c += vec3(1.0, 0.95, 0.84) * smoothstep(0.99955, 0.99982, sunDot) * 0.85 * sunVis;
				// moon disc / soft glow after sunset (never a daytime sun)
				float moonDot = max(dot(d, normalize(uMoonDir)), 0.0);
				float moonVis = uMoonUp * (1.0 - smoothstep(-4.0, 1.5, uSunElev));
				c += vec3(0.62, 0.72, 0.95) * pow(moonDot, 26.0) * 0.10 * moonVis;
				c += vec3(0.88, 0.92, 1.0) * smoothstep(0.99955, 0.99986, moonDot) * (0.55 + 0.45 * uMoonFrac) * moonVis;
				if (uAtmosphereOn > 0.5 && uCloudOpacity > 0.001) {
					float az = atan(d.x, -d.z) / 6.28318530718; // 0 north, wraps east/south/west
					float v = clamp(asin(clamp(d.y, -1.0, 1.0)) / 1.57079632679, 0.0, 1.0); // 0 horizon, 1 zenith
					float u1 = fract(az + 1.0 + uSkyTime * 0.00055);
					float dens;
					if (uSkyTexReady > 0.5) {
						float d1 = texture2D(uSkyTex, vec2(u1, v)).r;
						float d2 = texture2D(uSkyTex, vec2(fract(u1 * 0.5 + 0.37), clamp(v * 0.5 + 0.22, 0.0, 1.0))).r;
						dens = clamp(d1 + d2 * 0.35, 0.0, 1.0);
					} else {
						float n = 0.62 * vnoise(vec2(u1 * 18.0, v * 7.0 + 1.3)) + 0.38 * vnoise(vec2(u1 * 41.0 + 3.1, v * 15.0 - 2.0));
						dens = smoothstep(0.56, 0.84, n) * 0.8;
					}
					float horizonFade = smoothstep(0.0, 0.07, h) * (1.0 - 0.35 * smoothstep(0.72, 0.96, h));
					float cloud = smoothstep(0.18, 0.66, dens) * uCloudOpacity * horizonFade;
					float lit = pow(sunDot, 4.0) * sunVis;
					vec3 cloudCol = mix(uCloudColor, uCloudColor + vec3(0.16, 0.09, 0.03), lit * 0.55);
					c = mix(c, cloudCol, cloud);
				}
				c = mix(c, uHaze, 1.0 - smoothstep(0.0, 0.035, h));
				c = mix(uHaze, c, smoothstep(-0.04, 0.0, d.y));
				gl_FragColor = vec4(c, 1.0);
			}`,
	});
}

// Shared stage2-derived CoastField data field (R ocean, G 255*sqrt(sea/500), B reef).
function decodeSeaFieldGLSL() {
	return `
		vec4 coastField(vec2 P) {
			vec2 uv = (P - uFieldBBox.xy) / uFieldBBox.zw;
			return texture2D(uCoastField, clamp(uv, 0.0, 1.0));
		}
		float seaDistanceM(vec4 f) { return pow(f.g, 2.0) * 500.0; }
		vec3 oceanBase(float d, float reef) {
			vec3 cFoam = uSeaFoam;
			vec3 cShallow = uSeaShallow;
			vec3 cTurq = uSeaTurq;
			vec3 cLagoon = uSeaLagoon;
			vec3 cReef = uSeaReef;
			vec3 cMid = uSeaMid;
			vec3 cDeep = uSeaDeep;
			vec3 c = cFoam;
			c = mix(c, cShallow, smoothstep(1.0, 18.0, d));
			c = mix(c, cTurq, smoothstep(12.0, 72.0, d));
			c = mix(c, cLagoon, smoothstep(55.0, 185.0, d));
			c = mix(c, cMid, smoothstep(145.0, 400.0, d));
			c = mix(c, cDeep, smoothstep(350.0, 740.0, d));
			float band = smoothstep(42.0, 92.0, d) * (1.0 - smoothstep(185.0, 320.0, d));
			float reefAmt = clamp((reef - 0.48) * 2.4, 0.0, 1.0) * band;
			c = mix(c, cReef, 0.14 * reefAmt);
			float shoal = exp(-pow((d - 34.0) / 26.0, 2.0)) * clamp((sin(d * 0.043) * 0.5 + 0.5 - 0.50) * 3.2, 0.0, 1.0);
			c = mix(c, cShallow, 0.30 * shoal);
			return c;
		}
		vec3 oceanColor(vec3 P, float d, float reef, float t) {
			vec3 c = oceanBase(d, reef);
			// gentle, non-directional colour breathing (no large long-wavelength stripe moire)
			float w1 = sin(P.x * 0.071 + P.z * 0.053 - t * 0.24 + sin(P.z * 0.031) * 1.7);
			float w2 = sin(P.x * 0.193 - P.z * 0.147 + sin(P.x * 0.041 + P.z * 0.037) * 1.3 + t * 0.39);
			float w3 = sin(P.x * 0.41 + P.z * 0.33 + t * 0.52) * cos(P.z * 0.29 - P.x * 0.23 - t * 0.31);
			c *= 0.988 + 0.014 * w1 + 0.008 * w2 + 0.006 * w3;
			// shallow lagoon caustic shimmer, subtle and only near shore
			float nearShore = 1.0 - smoothstep(18.0, 150.0, d);
			float caustic = 0.5 + 0.5 * sin(P.x * 0.83 + P.z * 0.61 + t * 0.55) * sin(P.z * 1.07 - P.x * 0.79 - t * 0.41);
			c += uSeaShallow * nearShore * 0.045 * smoothstep(0.55, 0.95, caustic);
			return c;
		}
	`;
}
function buildOceanMaterial(fieldTex, fieldMeta) {
	const bb = fieldMeta.bbox;
	return new THREE.ShaderMaterial({
		toneMapped: false, fog: false, side: THREE.DoubleSide,
		uniforms: {
			uCoastField: { value: fieldTex },
			uFieldBBox: { value: new THREE.Vector4(bb[0], bb[1], bb[2] - bb[0], bb[3] - bb[1]) },
			uTime: WORLD_U.uTime, uSunDir: WORLD_U.uSunDir, uLightDir: WORLD_U.uLightDir, uHaze: WORLD_U.uHaze,
			uSeaFoam: WORLD_U.uSeaFoam, uSeaShallow: WORLD_U.uSeaShallow, uSeaTurq: WORLD_U.uSeaTurq,
			uSeaLagoon: WORLD_U.uSeaLagoon, uSeaReef: WORLD_U.uSeaReef, uSeaMid: WORLD_U.uSeaMid, uSeaDeep: WORLD_U.uSeaDeep,
			uGlintColor: WORLD_U.uGlintColor, uGlintStrength: WORLD_U.uGlintStrength, uGlintsOn: WORLD_U.uGlintsOn, uFoamStrength: WORLD_U.uFoamStrength,
			uCloudShadeOn: WORLD_U.uCloudShadeOn, uCloudShadeAmt: WORLD_U.uCloudShadeAmt,
			uSurfOn: WORLD_U.uSurfOn, uSurfStrength: WORLD_U.uSurfStrength, uWaterOn: WORLD_U.uWaterOn,
			uWaveDir: WORLD_U.uWaveDir, uWaveAmp: WORLD_U.uWaveAmp, uBreakerWidth: WORLD_U.uBreakerWidth, uDamp: WORLD_U.uDamp,
			uFogNear: { value: 2000 }, uFogFar: { value: 16000 }, uCamPos: { value: new THREE.Vector3() },
		},
		vertexShader: `varying vec3 vWorld; void main(){
			vec4 wp = modelMatrix * vec4(position, 1.0);
			vWorld = wp.xyz;
			gl_Position = projectionMatrix * viewMatrix * wp;
		}`,
		fragmentShader: `
			precision highp float;
			uniform sampler2D uCoastField; uniform vec4 uFieldBBox;
			uniform vec3 uSunDir, uLightDir, uHaze, uGlintColor, uCamPos; uniform float uFogNear, uFogFar, uGlintStrength, uGlintsOn, uFoamStrength;
			uniform float uSurfOn, uSurfStrength, uWaterOn, uWaveAmp, uBreakerWidth;
			uniform vec2 uWaveDir;
			uniform vec3 uSeaFoam, uSeaShallow, uSeaTurq, uSeaLagoon, uSeaReef, uSeaMid, uSeaDeep;
			varying vec3 vWorld;
			${CLOUD_SHADE_COMMON}
			${decodeSeaFieldGLSL()}
			void main() {
				vec2 P = vWorld.xz;
				vec4 f = coastField(P);
				float d = seaDistanceM(f);
				float reef = f.b;
				float t = uTime;
				float tw = uTime * uWaterOn;
				vec3 col = oceanColor(vWorld, d, reef, tw);
				float dampSea = clamp(uDamp, 0.0, 1.0);
				col *= mix(1.0, 0.80, dampSea);
				col = mix(vec3(dot(col, vec3(0.2126, 0.7152, 0.0722))), col, 1.0 - 0.25 * dampSea);
				float dist = length(vWorld - uCamPos);
				float farFade = smoothstep(2200.0, 7600.0, dist);
				// calm far-field surface: drop the fine wave-band modulation with distance, keep the horizon sharp
				col = mix(oceanBase(d, reef), col, 1.0 - farFade);
				// world-anchored wind-wave normal: broad swell + fine ripples, organically warped so
				// the interference never forms a regular lattice / polka-dot sparkle field
				vec2 Q = P + vec2(
					sin(P.y * 0.043 + P.x * 0.017 + tw * 0.37) * 26.0 + sin(P.y * 0.113 - tw * 0.61) * 7.0,
					cos(P.x * 0.039 - P.y * 0.015 - tw * 0.29) * 24.0 + cos(P.x * 0.097 + tw * 0.53) * 6.0
				);
				float w1 = cos(Q.x * 0.39 + Q.y * 0.31 + tw * 1.18) * 0.46;
				float w2 = cos(Q.x * 0.83 - Q.y * 0.71 - tw * 1.52) * 0.30;
				float w3 = cos(Q.x * 1.57 + Q.y * 1.29 + tw * 1.87) * (0.19 * (1.0 - 0.74 * farFade));
				float w4 = cos(Q.x * 2.71 - Q.y * 2.33 - tw * 2.31) * (0.12 * (1.0 - 0.88 * farFade));
				float e1 = cos(Q.x * 0.37 - Q.y * 0.47 - tw * 1.07) * 0.44;
				float e2 = cos(Q.y * 0.97 + Q.x * 0.69 + tw * 1.69) * (0.30 * (1.0 - 0.66 * farFade));
				float e3 = cos(Q.x * 1.91 - Q.y * 1.59 - tw * 2.13) * (0.12 * (1.0 - 0.84 * farFade));
				float warp = sin(P.x * 0.031 + sin(P.y * 0.027 - tw * 0.13) * 1.4) * cos(P.y * 0.029 + sin(P.x * 0.023 + tw * 0.11) * 1.2);
				vec3 N = normalize(vec3((w1 * 0.13 + w2 * 0.085 + w3 * 0.07 + w4 * 0.045) * uWaveAmp * (1.0 + 0.20 * warp), 1.0, (e1 * 0.11 + e2 * 0.085 + e3 * 0.05) * uWaveAmp * (1.0 + 0.20 * warp)));
				vec3 V = normalize(uCamPos - vWorld);
				vec3 L = normalize(uLightDir);
				// physical mirror glint: the highlight sits on the sun/moon reflection path instead of
				// washing the whole sea with a half-vector sheen
				vec3 R = reflect(-V, N);
				float spec = max(dot(R, L), 0.0);
				float sparkle = 0.76 + 0.24 * sin(Q.x * 0.137 + Q.y * 0.091 + sin(Q.y * 0.043 + tw * 0.27) * 2.1 + tw * 0.63);
				float glint = pow(spec, 320.0) * 1.55 * sparkle;
				float broad = pow(spec, 26.0) * 0.22;
				// P2A soft travelling cloud shade over the sea; fades out before the far horizon
				float csV = cloudShadeAt(P, t);
				float csSee = clamp(uCloudShadeAmt, 0.0, 1.2) * uCloudShadeOn * (1.0 - 0.92 * smoothstep(1400.0, 4400.0, dist));
				col *= mix(1.0 + 0.055 * csSee, 1.0 - 0.30 * csSee, csV);
				float glintAmt = (glint + broad) * uGlintStrength * uGlintsOn * (1.0 - 0.78 * farFade) * (1.0 - 0.72 * csV * csSee);
				col += uGlintColor * glintAmt;
				// subtle swell shading + turquoise lagoon variation
				float wavePhase = dot(P, uWaveDir);
				float swell = 0.5 + 0.5 * sin(wavePhase * 0.036 - tw * 0.17 + sin(dot(P, vec2(-uWaveDir.y, uWaveDir.x)) * 0.017) * 1.2);
				col *= 1.0 - 0.008 * uWaveAmp + 0.016 * swell * uWaveAmp * (1.0 - 0.6 * farFade);
				// near-shore whitewater + P2A travelling breakers rolling toward the real shoreline
				float foam = exp(-pow(d / (2.8 * uBreakerWidth), 2.0)) * (0.68 + 0.32 * (0.5 + 0.5 * sin(P.x * 0.105 + P.y * 0.061 + tw * 0.42)));
				float surf2 = exp(-pow((d - 5.6 * uBreakerWidth) / (2.0 * uBreakerWidth), 2.0)) * 0.28 * smoothstep(0.35, 0.8, 0.5 + 0.5 * sin(P.x * 0.085 + P.y * 0.071 + tw * 0.34));
				float foamAmt = clamp(foam * 0.9 + surf2, 0.0, 0.9) * uFoamStrength * uWaterOn;
				if (uSurfOn > 0.001) {
					float surfZone = (1.0 - smoothstep(95.0 * uBreakerWidth, 178.0 * uBreakerWidth, d)) * smoothstep(1.0, 4.0, d);
					float dw = d + sin(wavePhase * 0.021 + t * 0.18) * 4.5 + sin(dot(P, vec2(-uWaveDir.y, uWaveDir.x)) * 0.044 - t * 0.31) * 2.0;
					float br = 0.0;
					for (int i = 0; i < 3; i++) {
						float fi = float(i);
						float period = 30.0 + fi * 11.0;
						float speed = 11.0 + fi * 1.8;
						float ph = fract((dw + t * speed) / period + fi * 0.31);
						float crest = exp(-pow((ph - 0.60) / 0.095, 2.0));
						float wake = smoothstep(0.60, 0.70, ph) * (1.0 - smoothstep(0.86, 0.985, ph));
						float seg = 0.42 + 0.58 * smoothstep(0.12, 0.86, 0.5 + 0.5 * sin(P.x * (0.026 + fi * 0.008) - P.y * (0.021 + fi * 0.006) + fi * 1.9 + t * 0.06));
						br += (crest * 0.68 + wake * 0.38) * seg * (0.88 - fi * 0.16);
					}
					foamAmt = clamp(foamAmt + br * surfZone * uFoamStrength * uSurfStrength, 0.0, 0.94);
				}
				col = mix(col, uSeaFoam, foamAmt);
				float fogF = smoothstep(uFogNear, uFogFar, dist);
				col = mix(col, uHaze, fogF);
				// Free 360 navigation can look away from the coast at wide altitude: fade the real
				// ocean mesh into the horizon haze before its archive-data boundary instead of
				// exposing a hard sea slab edge. Near Tulum (edge > 0.16) this is unchanged.
				vec2 huv = (P - uFieldBBox.xy) / uFieldBBox.zw;
				float edge = min(min(huv.x, 1.0 - huv.x), min(huv.y, 1.0 - huv.y));
				col = mix(uHaze, col, smoothstep(0.0, 0.16, edge));
				gl_FragColor = vec4(col, 1.0);
			}`,
	});
}
function buildHorizonMaterial(fieldTex, fieldMeta) {
	const bb = fieldMeta.bbox;
	return new THREE.ShaderMaterial({
		toneMapped: false, depthWrite: false,
		uniforms: {
			uCoastField: { value: fieldTex },
			uFieldBBox: { value: new THREE.Vector4(bb[0], bb[1], bb[2] - bb[0], bb[3] - bb[1]) },
			uHaze: WORLD_U.uHaze, uFogNear: { value: 2000 }, uFogFar: { value: 16000 },
			uCamPos: { value: new THREE.Vector3() },
			uSeaFoam: WORLD_U.uSeaFoam, uSeaShallow: WORLD_U.uSeaShallow, uSeaTurq: WORLD_U.uSeaTurq,
			uSeaLagoon: WORLD_U.uSeaLagoon, uSeaReef: WORLD_U.uSeaReef, uSeaMid: WORLD_U.uSeaMid, uSeaDeep: WORLD_U.uSeaDeep,
			uHorizonLandTint: WORLD_U.uHorizonLandTint, uSandTint: WORLD_U.uSandTint,
		},
		vertexShader: `varying vec3 vWorld; void main(){
			vec4 wp = modelMatrix * vec4(position, 1.0);
			vWorld = wp.xyz;
			gl_Position = projectionMatrix * viewMatrix * wp;
		}`,
		fragmentShader: `
			precision highp float;
			uniform sampler2D uCoastField; uniform vec4 uFieldBBox; uniform vec3 uHaze, uHorizonLandTint, uSandTint; uniform float uFogNear, uFogFar; uniform vec3 uCamPos;
			uniform vec3 uSeaFoam, uSeaShallow, uSeaTurq, uSeaLagoon, uSeaReef, uSeaMid, uSeaDeep;
			varying vec3 vWorld;
			${decodeSeaFieldGLSL()}
			vec3 landColor(vec3 P) {
				vec2 Q = P.xz;
				float n1 = 0.5 + 0.5 * (0.52 * sin(Q.x * 0.0091 + 0.7) * cos(Q.y * 0.0083 - 0.4) + 0.30 * sin((Q.x + Q.y) * 0.0205 + 1.3) * cos((Q.x - Q.y) * 0.0171 - 0.6) + 0.18 * sin(Q.x * 0.052 - 0.013) * sin(Q.y * 0.047 + 0.8));
				float n2 = 0.5 + 0.5 * (0.60 * sin(Q.x * 0.034 + sin(Q.y * 0.029) * 1.4) * cos(Q.y * 0.031 - Q.x * 0.021) + 0.40 * sin(Q.x * 0.093 + Q.y * 0.071) * sin(Q.y * 0.101 - Q.x * 0.063));
				vec3 dark = vec3(0.085, 0.15, 0.068); vec3 mid = vec3(0.16, 0.25, 0.10); vec3 lite = vec3(0.27, 0.35, 0.14); vec3 warm = vec3(0.38, 0.34, 0.20);
				vec3 c = mix(dark, mid, clamp(0.24 + 0.54 * n1 + 0.14 * n2, 0.0, 1.0));
				c = mix(c, lite, clamp((n2 - 0.56) * 0.95 + (n1 - 0.5) * 0.18, 0.0, 0.34));
				c = mix(c, warm, clamp((n1 - 0.68) * 1.5, 0.0, 0.24));
				float m1 = 0.5 + 0.5 * sin(Q.x * 0.018 + 2.1) * cos(Q.y * 0.021 - 0.9);
				float m2 = 0.5 + 0.5 * sin(Q.x * 0.047 - Q.y * 0.039 + sin(Q.y * 0.013) * 1.5) * cos(Q.y * 0.051 + Q.x * 0.023);
				float m3 = 0.5 + 0.5 * sin(Q.x * 0.113 + Q.y * 0.097) * sin(Q.y * 0.124 - Q.x * 0.083);
				float mott = clamp(0.34 + 0.30 * m1 + 0.24 * m2 + 0.14 * m3, 0.0, 1.0);
				c *= vec3(0.56, 0.58, 0.55) + vec3(0.92, 0.96, 0.90) * mott;
				float canopy = smoothstep(0.50, 0.76, m1 * 0.40 + m2 * 0.36 + m3 * 0.24);
				vec3 leaf = vec3(0.13, 0.24, 0.09) * (0.80 + 0.34 * m2);
				return mix(c, leaf, canopy * 0.42) * uHorizonLandTint;
			}
			void main() {
				vec2 P = vWorld.xz;
				vec4 f = coastField(P);
				vec2 huv = (P - uFieldBBox.xy) / uFieldBBox.zw;
				// Soft haze transition at the archive-field boundary (free 360 view away from the
				// original coast heading must never expose a rectangular slab edge against the sky).
				float edge = min(min(huv.x, 1.0 - huv.x), min(huv.y, 1.0 - huv.y));
				float inside = smoothstep(0.0, 0.16, edge);
				float oceanA = step(0.5, f.r) * inside;
				float d = seaDistanceM(f);
				// far-field colours are evaluated at the real shoreline (clamp the sample point
				// inside the field bbox) so the horizon never smears land into open sea
				vec2 Pc = uFieldBBox.xy + clamp(huv, 0.0, 1.0) * uFieldBBox.zw;
				vec3 oc = oceanBase(d, f.b);
				float sd = exp(-pow(d / 2.6, 2.0)) * 0.72 * oceanA;
				oc = mix(oc, uSeaFoam, clamp(sd, 0.0, 0.92));
				vec3 lc = landColor(vWorld);
				// sandy band just inland of the real vector shoreline (broad, far-field only)
				float sd2 = exp(-pow(d / 26.0, 2.0)) * (1.0 - oceanA);
				lc = mix(lc, vec3(0.72, 0.64, 0.48) * uSandTint, sd2 * 0.35);
				vec3 col = mix(lc, oc, oceanA);
				col = mix(uHaze, col, inside);
				float dist = length(vWorld - uCamPos);
				col = mix(col, uHaze, smoothstep(uFogNear, uFogFar, dist));
				gl_FragColor = vec4(col, 1.0);
			}`,
	});
}
function buildGroundGeometry(size) {
	const g = new THREE.BufferGeometry();
	const y = 0;
	const pos = new Float32Array([0, y, 0, 0, y, size, size, y, 0, size, y, size]);
	const uv = new Float32Array([0, 0, 0, 1, 1, 0, 1, 1]);
	const nrm = new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]);
	g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
	g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
	g.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
	g.setIndex([0, 1, 2, 2, 1, 3]);
	g.computeBoundingBox(); g.computeBoundingSphere();
	return g;
}
const SECTOR_GROUND_GEOM = buildGroundGeometry(1600);
const CITY_FACADE_V2_GLSL = String.raw`
uniform sampler2D uZonesTex;
uniform vec4 uZonesRect; // x0, z0, 1/(x1-x0), 1/(z1-z0)
struct FacadeZone { float pCentro; float pRes; float pFront; float pCoast; float pCondo; float commercial; float weight; };
float facadeZoneWeight(vec2 xz) {
	vec2 uv = (xz - uZonesRect.xy) * uZonesRect.zw;
	vec4 z = texture2D(uZonesTex, clamp(uv, vec2(0.0), vec2(1.0)));
	float inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
	return z.b * inside;
}
FacadeZone facadeZoneAt(vec2 xz) {
	vec2 uv = (xz - uZonesRect.xy) * uZonesRect.zw;
	vec4 z = texture2D(uZonesTex, clamp(uv, vec2(0.0), vec2(1.0)));
	float inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
	float r = z.r * 255.0;
	float w0 = 1.0 - clamp((r - 0.0) / 51.0, 0.0, 1.0);
	float w1 = clamp((r - 0.0) / 51.0, 0.0, 1.0) - clamp((r - 51.0) / 51.0, 0.0, 1.0);
	float w2 = clamp((r - 51.0) / 51.0, 0.0, 1.0) - clamp((r - 102.0) / 51.0, 0.0, 1.0);
	float w3 = clamp((r - 102.0) / 51.0, 0.0, 1.0) - clamp((r - 153.0) / 51.0, 0.0, 1.0);
	float w4 = clamp((r - 153.0) / 51.0, 0.0, 1.0);
	float pCentro = w0;
	float pRes = w1;
	float pFront = w2;
	float pCoast = w3;
	float pCondo = w4;
	return FacadeZone(pCentro, pRes, pFront, pCoast, pCondo, z.g * inside, z.b * inside);
}


float facHash(vec2 p) {
	vec3 p3 = fract(vec3(p.xyx) * 0.1031);
	p3 += dot(p3, p3.yzx + 33.33);
	return fract((p3.x + p3.y) * p3.z);
}
float facNoise(vec2 p) {
	vec2 i = floor(p), f = fract(p);
	f = f * f * (3.0 - 2.0 * f);
	float a = facHash(i);
	float b = facHash(i + vec2(1.0, 0.0));
	float c = facHash(i + vec2(0.0, 1.0));
	float d = facHash(i + vec2(1.0, 1.0));
	return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
vec3 cityFacadeWall(vec3 col, vec3 P, vec3 N, float dist) {
	// original renderer colour: kept outside the pilot radius and blended through the fade
	float cityNear = 1.0 - smoothstep(160.0, 620.0, dist);
	vec3 origWall = col;
	if (cityNear > 0.001) {
		float ograin = sin(P.x * 3.9 + P.y * 3.1) * sin(P.z * 3.7 + P.y * 2.3);
		float ofy = fract(P.y / 3.0);
		float ostorey = 1.0 - smoothstep(0.0, 0.05, min(ofy, 1.0 - ofy));
		float oplinth = 1.0 - smoothstep(0.05, 1.25, P.y);
		origWall *= 1.0 + cityNear * (0.035 * ograin - 0.07 * ostorey - 0.075 * oplinth + 0.045);
	} else {
		origWall *= 1.04;
	}
	FacadeZone fz = facadeZoneAt(P.xz);
	float siteMask = fz.weight;
	if (siteMask < 0.002) return origWall;

	vec3 nW = normalize(N);
	vec2 n2 = nW.xz;
	float nl = length(n2);
	if (nl < 0.05) return origWall;
	n2 /= nl;
	vec2 tg = vec2(-n2.y, n2.x);
	float hu = dot(P.xz, tg);
	float hp = floor(dot(P.xz, n2) * 4.0 + 0.5) * 0.25;
	vec2 nq = floor(n2 * 8.0 + 0.5) * 0.125;
	float y = P.y;
	float ndv = abs(dot(normalize(cameraPosition - P), nW));
	float facing = smoothstep(0.12, 0.34, ndv);
	float detail = (1.0 - smoothstep(560.0, 1350.0, dist)) * facing;
	float mpp = clamp(max(length(dFdx(P)), length(dFdy(P))), 0.02, 0.9);
	// distance LOD for fine surface texture so small features average out instead of aliasing
	float texFine = 1.0 - smoothstep(0.030, 0.10, mpp);
	float texMid = 1.0 - smoothstep(0.055, 0.17, mpp);
	float aa = clamp(mpp * 0.36, 0.03, 0.12);
	float vis = smoothstep(0.03, 0.30, detail);

	float pCentro = fz.pCentro;
	float pRes = fz.pRes;
	float pFront = fz.pFront;
	float pCoast = fz.pCoast;
	float pCondo = fz.pCondo;
	float commercial = fz.commercial;

	float sA = facHash(vec2(hp * 0.173 + 1.7, nq.x * 17.0 + nq.y * 23.0));
	float sB = facHash(vec2(hp * 0.317 + 5.3, nq.x * 11.0 - nq.y * 7.0));
	float sC = facHash(vec2(hp * 0.089 + 4.4, nq.x * 5.1 + nq.y * 2.9));
	float sD = facHash(vec2(hp * 0.127 + 8.8, nq.y * 3.7 - nq.x * 6.1));
	float sE = facHash(vec2(hp * 0.053 + 2.2, nq.x * 4.0 + nq.y * 8.0));

	float isComm = step(1.0 - commercial, sC);
	float pPair = 0.22 * pCentro + 0.18 * pRes + 0.08 * pFront + 0.24 * pCoast + 0.30 * pCondo;
	float pGroup = 0.22 * pCentro + 0.14 * pRes + 0.07 * pFront + 0.14 * pCoast + 0.34 * pCondo;
	float pTall = 0.15 * pCentro + 0.14 * pRes + 0.08 * pFront + 0.16 * pCoast + 0.22 * pCondo;
	float pScreen = 0.22 * pCentro + 0.26 * pRes + 0.12 * pFront + 0.28 * pCoast + 0.30 * pCondo;
	float pBlank = (0.14 * pCentro + 0.20 * pRes + 0.30 * pFront + 0.10 * pCoast + 0.08 * pCondo) * (1.0 - 0.35 * commercial);

	float sF = facHash(vec2(hp * 0.211 + 3.9, nq.x * 7.3 - nq.y * 9.1));
	float sG = facHash(vec2(hp * 0.331 + 6.1, nq.x * 13.0 + nq.y * 4.7));
	float sH = facHash(vec2(hp * 0.047 + 9.2, nq.x * 3.1 + nq.y * 6.3));
	float sI = facHash(vec2(hp * 0.193 + 12.7, nq.x * 2.3 + nq.y * 5.9));

	float lum = dot(col, vec3(0.299, 0.587, 0.114));
	float cmax = max(col.r, max(col.g, col.b));
	float cmin = min(col.r, min(col.g, col.b));
	float chroma = cmax - cmin;
	float neutral = 1.0 - smoothstep(0.035, 0.12, chroma);

	// default cream wall gradient (#f5eedd top -> 0.86x base); observed/inferred photo hues are kept
	vec3 creamDir = normalize(vec3(0.913, 0.855, 0.723));
	float creamProj = dot(col, creamDir);
	float creamDist = distance(col, creamDir * creamProj);
	float isDefaultCream = (1.0 - smoothstep(0.018, 0.060, creamDist)) * smoothstep(0.55, 0.75, creamProj) * (1.0 - smoothstep(1.62, 1.78, creamProj));
	float topFrac = clamp((creamProj / 1.445 - 0.86) / 0.14, 0.0, 1.0);

	// Brick-red / brown base-package wall colours (NYC-derived archive walls) do not occur in Tulum.
	// Remap them, weighted by the zone profile, to the Tulum wall palette inferred from aerial
	// imagery (artistic, not surveyed): stucco in white/cream/sand/ochre/pale pastels, raw grey
	// concrete block (mostly frontier), chukum and timber (hotel zone/coast), a little terracotta.
	float brickRed = step(0.14, col.r) * step(col.r, 0.78) * step(col.g * 1.35, col.r) * step(col.b * 1.15, col.g) * step(col.g, 0.36) * step(col.b, 0.24);
	float brickOn = brickRed;
	float bStucco = 0.78 * pCentro + 0.72 * pRes + 0.26 * pFront + 0.52 * pCoast + 0.74 * pCondo;
	float bBlock  = 0.14 * pCentro + 0.18 * pRes + 0.66 * pFront + 0.06 * pCoast + 0.06 * pCondo;
	float bChukum = 0.04 * pCentro + 0.05 * pRes + 0.02 * pFront + 0.24 * pCoast + 0.12 * pCondo;
	float bWood   = 0.00 * pCentro + 0.00 * pRes + 0.01 * pFront + 0.14 * pCoast + 0.06 * pCondo;
	float bTerra  = 0.04 * pCentro + 0.05 * pRes + 0.05 * pFront + 0.04 * pCoast + 0.02 * pCondo;
	float bSum = max(bStucco + bBlock + bChukum + bWood + bTerra, 1e-4);
	bStucco /= bSum; bBlock /= bSum; bChukum /= bSum; bWood /= bSum; bTerra /= bSum;
	float bT0 = bStucco;
	float bT1 = bT0 + bBlock;
	float bT2 = bT1 + bChukum;
	float bT3 = bT2 + bWood;
	float bStuccoOn = 1.0 - step(bT0, sE);
	float bBlockOn  = step(bT0, sE) * (1.0 - step(bT1, sE));
	float bChukumOn = step(bT1, sE) * (1.0 - step(bT2, sE));
	float bWoodOn   = step(bT2, sE) * (1.0 - step(bT3, sE));
	float bTerraOn  = step(bT3, sE);
	vec3 stPal = mix(vec3(0.88, 0.84, 0.76), vec3(0.83, 0.74, 0.56), step(0.24, sB)); // white / cream
	stPal = mix(stPal, vec3(0.77, 0.61, 0.38), step(0.52, sB));                       // sand
	stPal = mix(stPal, vec3(0.69, 0.45, 0.16), step(0.72, sB));                       // ochre
	stPal = mix(stPal, vec3(0.80, 0.55, 0.42), step(0.82, sB));                       // pale rose
	stPal = mix(stPal, vec3(0.62, 0.74, 0.65), step(0.88, sB));                       // pale mint
	stPal = mix(stPal, vec3(0.60, 0.71, 0.78), step(0.94, sB));                       // pale blue
	stPal = mix(stPal, mix(vec3(0.88, 0.84, 0.76), vec3(0.84, 0.76, 0.60), sA), 0.65 * pCondo); // condo: white/cream modern stucco
	vec3 blkPal = mix(vec3(0.55, 0.55, 0.52), vec3(0.42, 0.43, 0.42), sA);
	vec3 chkPal = mix(vec3(0.80, 0.64, 0.53), vec3(0.71, 0.555, 0.445), sA);
	vec3 wdPal = mix(vec3(0.30, 0.19, 0.10), vec3(0.24, 0.15, 0.082), sA);
	vec3 trPal = vec3(0.60, 0.33, 0.16);
	vec3 brickPal = stPal * bStuccoOn + blkPal * bBlockOn + chkPal * bChukumOn + wdPal * bWoodOn + trPal * bTerraOn;

	// finish weights: pale render, warm chukum, painted, exposed concrete, raw block
	float wRender = 0.27 * pCentro + 0.34 * pRes + 0.08 * pFront + 0.44 * pCoast + 0.52 * pCondo;
	float wChukum = 0.25 * pCentro + 0.26 * pRes + 0.05 * pFront + 0.24 * pCoast + 0.20 * pCondo;
	float wPainted = 0.31 * pCentro + 0.15 * pRes + 0.04 * pFront + 0.16 * pCoast + 0.12 * pCondo;
	float wConcrete = 0.12 * pCentro + 0.13 * pRes + 0.21 * pFront + 0.12 * pCoast + 0.12 * pCondo;
	float wBlock = 0.05 * pCentro + 0.12 * pRes + 0.62 * pFront + 0.04 * pCoast + 0.04 * pCondo;
	// observed light/painted photo walls keep their hue and mostly plaster/render; grey observed may be concrete/block
	// raw concrete/block stays grey: only neutral observed walls or default cream
	float rawAllow = mix(1.0, neutral, 1.0 - isDefaultCream);
	wConcrete *= rawAllow;
	wBlock *= rawAllow;
	float wSum = wRender + wChukum + wPainted + wConcrete + wBlock;
	wRender /= wSum; wChukum /= wSum; wPainted /= wSum; wConcrete /= wSum; wBlock /= wSum;
	float thRender = wRender;
	float thChukum = thRender + wChukum;
	float thPainted = thChukum + wPainted;
	float thConcrete = thPainted + wConcrete;
	float fin = 1.0;
	fin = mix(fin, 2.0, step(thRender, sE));
	fin = mix(fin, 3.0, step(thChukum, sE));
	fin = mix(fin, 4.0, step(thPainted, sE));
	fin = mix(fin, 5.0, step(thConcrete, sE));
	fin = mix(fin, 1.0, brickOn * (1.0 - bBlockOn)); // brick-red -> stucco/chukum/timber/terracotta plaster
	fin = mix(fin, 5.0, brickOn * bBlockOn);         // brick-red -> raw grey concrete block in frontier/block zones
	float fRender = 1.0 - step(1.5, fin);
	float fChukum = step(1.5, fin) * (1.0 - step(2.5, fin));
	float fPainted = step(2.5, fin) * (1.0 - step(3.5, fin));
	float fConcrete = step(3.5, fin) * (1.0 - step(4.5, fin));
	float fBlock = step(4.5, fin);
	float rawFinish = clamp(fConcrete + fBlock, 0.0, 1.0);

	float floorH = mix(3.04, 3.64, sA);
	float bayW = mix(3.40, 4.45, sB);
	float baseY = mix(0.66, 1.00, facHash(vec2(sA * 13.0, sB * 7.0)));
	float winH = floorH * mix(0.46, 0.60, facHash(vec2(sA * 7.1, sB * 3.2)));
	float colOff = facHash(vec2(sA * 23.0, sB * 9.0)) * bayW;
	float rowF = (y - baseY) / floorH;
	float row = floor(rowF);
	float v = fract(rowF);
	float floorOk = step(0.0, rowF);
	float isGround = step(0.0, rowF) * step(rowF, 1.0);
	float darkWall = 1.0 - smoothstep(0.17, 0.36, lum);

	vec3 limestoneCol = vec3(0.79, 0.725, 0.60);
	vec3 creamCol = vec3(0.89, 0.87, 0.81);
	vec3 darkCol = vec3(0.16, 0.125, 0.095);
	vec3 teakCol = vec3(0.47, 0.30, 0.16);
	vec3 tealCol = vec3(0.075, 0.365, 0.385);

	// hashed Tulum palette only for default cream; photo-coloured walls keep their vertex hue
	float wallGrad = mix(0.86, 1.0, topFrac);
	vec3 renderPal = mix(vec3(0.955, 0.94, 0.90), vec3(0.89, 0.875, 0.83), sA);
	renderPal = mix(renderPal, vec3(0.935, 0.915, 0.86), step(0.70, sB) * 0.5);
	vec3 chukumPal = mix(vec3(0.80, 0.64, 0.53), vec3(0.71, 0.555, 0.445), sA);
	chukumPal = mix(chukumPal, vec3(0.83, 0.68, 0.57), step(0.70, sB) * 0.45);
	vec3 paintedPal = vec3(0.80, 0.55, 0.42);                 // pale rose
	paintedPal = mix(paintedPal, vec3(0.62, 0.74, 0.65), step(0.16, sB)); // pale mint
	paintedPal = mix(paintedPal, vec3(0.60, 0.71, 0.78), step(0.30, sB)); // pale blue
	paintedPal = mix(paintedPal, vec3(0.86, 0.76, 0.46), step(0.42, sB)); // pale yellow
	paintedPal = mix(paintedPal, vec3(0.69, 0.45, 0.16), step(0.58, sB)); // ochre
	paintedPal = mix(paintedPal, vec3(0.84, 0.74, 0.58), step(0.74, sB)); // sand
	paintedPal = mix(paintedPal, vec3(0.60, 0.33, 0.16), step(0.90, sB)); // terracotta accent (10%)
	vec3 concretePal = mix(vec3(0.60, 0.595, 0.575), vec3(0.48, 0.48, 0.47), sA);
	vec3 blockPal = mix(vec3(0.57, 0.575, 0.56), vec3(0.45, 0.46, 0.45), sA);
	vec3 paletteRaw = renderPal * fRender + chukumPal * fChukum + paintedPal * fPainted + concretePal * fConcrete + blockPal * fBlock;
	vec3 paletteCol = paletteRaw * wallGrad;

	// non-default photo hues stay dominant; finish adds a bounded material tint
	float tintAmt = fRender * 0.16 + fChukum * 0.30 + fPainted * 0.34 + fConcrete * 0.72 + fBlock * 0.72;
	tintAmt *= mix(1.0, 0.55, smoothstep(0.06, 0.20, chroma));
	vec3 palForObs = paletteRaw * mix(0.88, 1.0, clamp(lum / 0.84, 0.0, 1.0));
	vec3 obsBase = mix(col * mix(0.97, 1.03, sA), palForObs, tintAmt * (1.0 - isDefaultCream));
	vec3 base = mix(obsBase, paletteCol, isDefaultCream);
	base = mix(base, brickPal * wallGrad, brickOn);

	float mott = facNoise(vec2(hu, y) * 0.30 + hp * 0.37) * 0.68 + facNoise(vec2(hu, y) * 0.55 + hp * 1.3) * 0.32;
	float mott2 = facNoise(vec2(hu * 0.75 + hp * 0.9, y * 0.60 + 4.2));
	float grain = facNoise(vec2(hu, y) * 1.7 + hp * 1.9);
	float streak = facNoise(vec2(hu * 1.9 + hp * 3.0, y * 0.16 + hp * 0.7));

	// plaster / lime / paint render
	vec3 plasterCol = base;
	plasterCol *= 0.955 + 0.075 * mott + 0.030 * (grain - 0.5) * texFine;
	plasterCol *= mix(vec3(1.012, 1.002, 0.988), vec3(0.990, 0.998, 1.008), mott * 0.7 + sB * 0.3);
	vec2 tuv = vec2(hu * 0.72 + y * 0.19, y * 1.05 - hu * 0.26) + hp * 0.47;
	float trowel = facNoise(tuv) * 0.62 + facNoise(tuv * 2.1 + 5.3) * 0.38;
	plasterCol *= 1.0 + (trowel - 0.5) * (0.03 * fRender + 0.10 * fChukum + 0.045 * fPainted) * texFine;
	vec3 chukumTint = mix(vec3(1.07, 0.975, 0.915), vec3(0.93, 0.97, 1.0), mott2);
	plasterCol *= mix(vec3(1.0), chukumTint, 0.8 * fChukum);
	plasterCol *= 1.0 - 0.05 * fPainted * smoothstep(0.58, 0.86, streak) * texMid;
	plasterCol *= 1.0 - 0.06 * detail * smoothstep(0.52, 0.86, streak) * smoothstep(0.3, 2.8, y) * texMid;

	// exposed grey concrete
	vec3 concreteBase = base * (0.92 + 0.13 * mott + 0.035 * (grain - 0.5) * texFine);
	float lift = y / 1.35;
	float liftD = min(fract(lift), 1.0 - fract(lift)) * 1.35;
	float liftLine = 1.0 - smoothstep(0.012, 0.030 + mpp * 0.24, liftD);
	concreteBase *= 1.0 - 0.11 * liftLine * detail;
	concreteBase *= 1.0 - 0.10 * detail * smoothstep(0.55, 0.88, streak) * texMid;
	concreteBase *= 0.97 + 0.06 * mott2;

	// raw grey concrete block with visible coursing
	float blockH = 0.40;
	float blockW = 0.60;
	float bCourses = y / blockH;
	float bRow = floor(bCourses);
	float bfY = fract(bCourses);
	float bU = hu / blockW + mod(bRow, 2.0) * 0.5 + hp * 0.13;
	float bCol = floor(bU);
	float bfX = fract(bU);
	float jx = min(bfX, 1.0 - bfX) * blockW;
	float jy = min(bfY, 1.0 - bfY) * blockH;
	float jaa = clamp(mpp * 0.42, 0.009, 0.050);
	float joint = 1.0 - smoothstep(0.026 - jaa, 0.026 + jaa, min(jx, jy));
	float blockLod = 1.0 - smoothstep(0.06, 0.18, mpp);
	float bTone = mix(0.5, facHash(vec2(bCol * 2.71 + bRow * 5.3, hp * 0.23 + 4.1)), blockLod);
	vec3 blockBase = base * (0.80 + 0.30 * bTone) * (0.93 + 0.12 * grain);
	blockBase = mix(blockBase, blockBase * vec3(0.965, 0.98, 1.005), 0.45);
	vec3 mortarCol = mix(vec3(0.70, 0.69, 0.66), vec3(dot(base, vec3(0.299, 0.587, 0.114))) * 1.30, 0.4 * (1.0 - isDefaultCream));
	mortarCol *= 0.92 + 0.12 * mott2;
	blockBase = mix(blockBase, mortarCol, joint * blockLod * 0.90);
	float missingBlock = step(0.955, facHash(vec2(bCol * 3.7 + 1.1, bRow * 4.3 + hp * 0.11))) * blockLod;
	blockBase *= 1.0 - 0.15 * missingBlock;

	vec3 matCol = plasterCol * (fRender + fChukum + fPainted) + concreteBase * fConcrete + blockBase * fBlock;

	// per-floor tone variation; commercial ground floors get their own finish/colour
	float rowTone = mix(0.97, 1.03, facHash(vec2(hp * 0.41 + row * 2.7, nq.x * 5.1 + nq.y * 2.7)));
	matCol *= mix(1.0, rowTone, step(0.5, row) * (1.0 - 0.55 * rawFinish));
	vec3 groundPal = vec3(0.74, 0.58, 0.47);
	groundPal = mix(groundPal, vec3(0.66, 0.45, 0.24), step(0.24, sI)); // warm ochre
	groundPal = mix(groundPal, vec3(0.78, 0.59, 0.33), step(0.40, sI)); // sand
	groundPal = mix(groundPal, vec3(0.90, 0.885, 0.85), step(0.56, sI)); // white stucco
	groundPal = mix(groundPal, vec3(0.68, 0.48, 0.36), step(0.68, sI)); // muted terracotta accent
	groundPal = mix(groundPal, vec3(0.53, 0.525, 0.51), step(0.78, sI)); // concrete
	groundPal = mix(groundPal, vec3(0.71, 0.60, 0.36), step(0.88, sI)); // ochre
	groundPal *= wallGrad * (0.94 + 0.10 * mott);
	vec3 groundObs = base * mix(vec3(0.80, 0.77, 0.73), vec3(1.03, 1.0, 0.96), sI);
	vec3 groundCol = mix(groundObs, groundPal, isDefaultCream);
	float groundAmt = isGround * isComm;
	matCol = mix(matCol, groundCol, groundAmt * 0.92);

	// dark wood cladding accents (partial upper/ground zones)
	float pClad = 0.17 * pCentro + 0.14 * pRes + 0.04 * pFront + 0.20 * pCoast + 0.28 * pCondo;
	float cladOn = step(1.0 - pClad, sH) * (1.0 - rawFinish);
	float cladUpper = step(0.35, sG);
	float cladZone = mix(1.0 - step(baseY + floorH * 1.04, y), step(baseY + floorH * 0.96, y), cladUpper);
	float cladMask = cladOn * cladZone;
	float cladPeriod = 0.16;
	float cladHoriz = step(0.72, sI);
	float cu = mix(hu, y, cladHoriz) / cladPeriod + hp * 0.17;
	float cf = fract(cu);
	float cid = floor(cu);
	float cBoard = facHash(vec2(cid * 1.3 + hp * 0.07, 4.7 + nq.x * 3.1));
	float cGap = 1.0 - smoothstep(0.0, 0.15, min(cf, 1.0 - cf));
	vec3 cladCol = mix(vec3(0.24, 0.15, 0.082), vec3(0.37, 0.235, 0.13), cBoard);
	cladCol *= 0.90 + 0.16 * facNoise(vec2(hu * 3.1, y * 0.8) + hp * 0.6);
	cladCol = mix(cladCol, vec3(0.10, 0.065, 0.038), cGap * 0.8);
	cladCol *= 1.0 - 0.22 * cGap;
	float cladLod = 1.0 - smoothstep(0.045, 0.14, mpp);
	cladCol = mix(vec3(0.31, 0.195, 0.105), cladCol, 0.25 + 0.75 * cladLod);
	matCol = mix(matCol, cladCol, cladMask * 0.95);
	matCol *= 1.0 - 0.10 * cladMask * (1.0 - smoothstep(0.0, 0.09, abs(y - (baseY + floorH))));

	// stone / limestone accent probability
	float stoneAccent = step(sF, 0.28 * pCentro + 0.22 * pRes + 0.06 * pFront + 0.12 * pCoast + 0.10 * pCondo) * (1.0 - rawFinish);

	// trim palette: harmonised with wall finish; raw walls get muted cement or timber
	vec3 trimCol = mix(vec3(0.84, 0.82, 0.77), base * 1.05, 0.55);
	float tr = sD;
	trimCol = mix(trimCol, limestoneCol, step(0.30, tr) * (1.0 - step(0.52, tr)) * (fRender + fChukum * 0.8 + fPainted * 0.55));
	trimCol = mix(trimCol, mix(darkCol, teakCol, 0.25), step(0.52, tr) * (1.0 - step(0.72, tr)));
	trimCol = mix(trimCol, teakCol, step(0.72, tr) * (1.0 - step(0.84, tr)));
	trimCol = mix(trimCol, tealCol, step(0.84, tr) * (1.0 - step(0.92, tr)) * (0.55 + 0.45 * pCentro));
	trimCol = mix(trimCol, vec3(0.66, 0.33, 0.22), step(0.84, tr) * (1.0 - step(0.92, tr)) * (0.45 * (pRes + pFront + 0.5 * pCoast)));
	vec3 rawTrim = mix(base * 1.04, vec3(0.58, 0.57, 0.54), 0.45);
	rawTrim = mix(rawTrim, darkCol * 1.25, step(0.78, tr) * 0.75);
	trimCol = mix(trimCol, rawTrim, rawFinish);
	trimCol = mix(trimCol, trimCol * 0.72, 0.32 * darkWall);
	float trimStyle = facHash(vec2(hp * 0.417 + 7.3, nq.x * 4.7 + 1.9));
	float trimPresent = mix(step(0.18, trimStyle), step(0.52, trimStyle), rawFinish);
	float trimScale = mix(mix(0.82, 1.15, sG), 0.55, rawFinish);

	// raw block rebar-stub tops at the unfinished top course
	float topKnown = isDefaultCream * fBlock;
	float topBand = topKnown * smoothstep(0.95, 0.985, topFrac);
	float stubU = fract((hu + hp * 0.73) / 0.85);
	float stubId = floor((hu + hp * 0.73) / 0.85);
	float stubOn = step(0.56, facHash(vec2(stubId * 1.7 + hp * 0.13, 9.1)));
	float stubLine = 1.0 - smoothstep(0.026, 0.026 + jaa, abs(stubU - 0.5) * 0.85);
	float stub = topBand * stubOn * stubLine * (0.20 + 0.80 * texFine);
	vec3 rebarCol = vec3(0.23, 0.12, 0.065) * (0.8 + 0.35 * grain) + vec3(0.03, 0.012, 0.0) * smoothstep(0.5, 0.9, mott);
	matCol = mix(matCol, rebarCol, stub * 0.9);
	matCol = mix(matCol, matCol * vec3(0.86, 0.86, 0.84), topKnown * smoothstep(0.972, 0.995, topFrac) * 0.5);

	// plinth: damp plaster base or limestone ashlar on stone-accent walls
	float plinthH = mix(0.55, 0.88, sG);
	float plinth = 1.0 - smoothstep(plinthH - 0.05, plinthH + 0.035, y);
	float course = floor(y / 0.38);
	float blockId = floor((hu + mod(course, 2.0) * 0.62) / 1.24);
	float blockH2 = facHash(vec2(blockId * 3.17 + hp * 0.071, course * 5.3 + 1.7));
	vec3 ashlar = limestoneCol * (0.82 + 0.22 * blockH2) * mix(vec3(1.03, 1.01, 0.97), vec3(0.95, 0.97, 1.02), mott);
	ashlar *= 0.93 + 0.12 * grain;
	vec3 plCol = mix(matCol * vec3(0.80, 0.775, 0.74), ashlar, stoneAccent * 0.9);
	vec3 wcol = mix(matCol, plCol, plinth);

	// floor slab shadow lines + limestone string course on stone-accent walls
	float slabY = baseY - 0.42;
	float slabPh = fract((y - slabY) / floorH);
	float dBelow = (slabPh > 0.5) ? (1.0 - slabPh) * floorH : 4.0;
	float dAbove = slabPh * floorH;
	float slabShadow = 1.0 - smoothstep(0.0, 0.28, dBelow);
	float slabHi = 1.0 - smoothstep(0.0, 0.08, dAbove);
	float slabLine = 1.0 - smoothstep(0.0, 0.05, min(dBelow, dAbove));
	wcol *= 1.0 - detail * (0.17 * slabShadow + 0.12 * slabLine);
	wcol += vec3(0.044, 0.041, 0.034) * slabHi * detail;
	float bandH = 0.15;
	float bandMask = smoothstep(-0.01, 0.02, dAbove) * (1.0 - smoothstep(bandH - 0.02, bandH + 0.02, dAbove)) * stoneAccent * detail * smoothstep(0.3, 1.0, y);
	vec3 bandCol = limestoneCol * (0.90 + 0.14 * facNoise(vec2(hu * 0.9, y * 3.0) + hp));
	wcol = mix(wcol, bandCol, bandMask * 0.88);
	wcol *= 1.0 - 0.12 * step(bandH, dAbove) * (1.0 - smoothstep(bandH, bandH + 0.13, dAbove)) * stoneAccent * detail;

	// weathering: irregular damp base, vertical rain streaks and parapet runoff
	float dampH = 0.45 + 1.00 * facNoise(vec2(hu * 0.75 + hp * 2.1, 2.7));
	float dampBase = 1.0 - smoothstep(0.0, dampH, y);
	float dampWick = smoothstep(0.42, 0.80, facNoise(vec2(hu * 2.3 + hp * 1.1, y * 0.55 + 1.3)));
	float dampAmt = (0.24 + 0.16 * rawFinish + 0.06 * fChukum) * dampBase * (0.62 + 0.38 * dampWick);
	wcol *= 1.0 - dampAmt;
	wcol = mix(wcol, wcol * vec3(0.86, 0.90, 0.84), dampBase * 0.55 * (0.55 + 0.45 * rawFinish));
	float topFall = isDefaultCream * smoothstep(0.62, 1.0, topFrac);
	float topStreak = smoothstep(0.52, 0.82, facNoise(vec2(hu * 3.4 + hp * 0.6, 6.4))) * topFall;
	wcol *= 1.0 - 0.22 * topStreak * detail;
	wcol *= 1.0 - 0.10 * detail * smoothstep(0.56, 0.86, streak) * smoothstep(0.4, 3.0, y) * (1.0 - 0.25 * rawFinish) * texMid;
	wcol += vec3(0.042, 0.038, 0.030) * (1.0 - smoothstep(0.0, max(0.06, mpp * 0.45), abs(y - plinthH))) * detail * (0.4 + 0.6 * stoneAccent);

	// bay and floor grid
	float colF = (hu + colOff) / bayW;
	float bay = floor(colF);
	float u = fract(colF);
	float wx0 = (u - 0.5) * bayW;
	float mH1 = facHash(vec2(hp * 0.571 + bay * 3.17 + 11.0, row * 5.71 + nq.x * 2.3 + nq.y * 4.13));
	float mH2 = facHash(vec2(bay * 7.13 + hp * 0.11, row * 9.27 + 3.1 + nq.x * 1.7));
	float mH3 = facHash(vec2(bay * 2.91 + hp * 0.37, row * 4.03 + 7.7 + nq.y * 2.9));
	float dPick = facHash(vec2(mH1 * 31.7 + 2.0, mH2 * 17.3 + 5.0));
	float visOk = vis * floorOk;

	// residential ground-floor door selection
	float doorPick = step(facHash(vec2(hp * 0.57 + bay * 3.17 + 11.0, nq.x * 2.3 + nq.y * 4.1)), 0.15) * (1.0 - isComm);
	float isBlank = step(mH1, pBlank) * (1.0 - isComm * isGround) * (1.0 - doorPick * isGround);
	float isBlankSlot = isBlank * step(mH2, 0.22) * (1.0 - isComm * isGround);
	float isBlankPlain = isBlank - isBlankSlot;
	float modOn = visOk * (1.0 - isBlankPlain) * (1.0 - isComm * isGround) * (1.0 - doorPick * isGround);

	// grouped glazing / tall balcony doors / wood screens
	float gacc = 0.0;
	float isPair = step(gacc, dPick) * step(dPick, gacc + pPair); gacc += pPair;
	float isGroup = step(gacc, dPick) * step(dPick, gacc + pGroup); gacc += pGroup;
	float isTall = step(gacc, dPick) * step(dPick, gacc + pTall) * step(0.5, row); gacc += pTall;
	float isScreen = step(mH2, pScreen) * max(step(0.5, row), 0.35 * isGround) * (1.0 - isComm * isGround) * (1.0 - isBlank);

	float openW = bayW * mix(0.44, 0.53, mH2);
	float openH = winH * mix(0.92, 1.06, mH3);
	float panes = 1.0;
	float transom = 0.0;
	openW = mix(openW, bayW * mix(0.64, 0.72, mH2), isPair);
	panes = mix(panes, 2.0, isPair);
	openW = mix(openW, bayW * mix(0.74, 0.84, mH2), isGroup);
	panes = mix(panes, 2.0 + step(0.45, mH3), isGroup);
	transom = max(transom, isGroup * step(0.40, mH2));
	openW = mix(openW, bayW * mix(0.40, 0.48, mH2), isTall);
	openH = mix(openH, floorH * 0.72, isTall);
	panes = mix(panes, 2.0, isTall * step(0.62, mH3));
	openW = mix(openW, bayW * 0.16, isBlankSlot);
	openH = mix(openH, winH * 0.55, isBlankSlot);
	// wood screens always get a wide opening so boards resolve instead of shimmering
	openW = mix(openW, bayW * mix(0.62, 0.72, mH2), isScreen);
	panes = mix(panes, 1.0, isScreen);
	transom *= (1.0 - isScreen);
	openW = min(openW, bayW * 0.84);

	float ox = (mH2 - 0.5) * 0.07 * bayW * (1.0 - max(isGroup, isTall));
	float hx = openW * 0.5;
	float hy = openH * 0.5;
	float px = wx0 - ox;
	float py = v * floorH - hy;

	vec2 qn = vec2(abs(px), abs(py)) - vec2(hx, hy);
	float sd = length(max(qn, 0.0)) + min(max(qn.x, qn.y), 0.0);

	// variable inset depth, surround, reveal and sash widths
	float inset = mix(0.32, 1.0, facHash(vec2(mH2 * 23.1 + 4.0, mH3 * 11.3 + 2.0)));
	inset = mix(inset, min(1.0, inset * 1.22 + 0.10), 0.35 * pCentro + 0.25 * pRes + 0.20 * pCoast + 0.30 * pCondo);
	float minDim = min(hx, hy);
	float trimW = max(mix(0.09, 0.15, mH3) * mix(0.85, 1.22, inset) * trimScale, mpp * mix(0.95, 0.70, rawFinish));
	trimW = min(trimW, minDim * 0.24);
	float revW = max(mix(0.06, 0.14, inset), mpp * 0.62);
	revW = min(revW, minDim * 0.17);
	float frameW = max(mix(0.055, 0.085, mH2), mpp * 0.50);
	frameW = min(frameW, minDim * 0.11);

	// sun direction projected on the wall tangent (sun is roughly +x/+z, above)
	float sunTan = dot(vec2(0.36, 0.60), tg);
	float sunSign = sunTan >= 0.0 ? 1.0 : -1.0;

	// exterior wall shadows: lintel above, sill shadow below, sun-side edge
	float sideSpan = 1.0 - smoothstep(hx + trimW, hx + trimW + 0.06, abs(px));
	float aboveD = py - (hy + trimW);
	float belowD = -(py + hy + trimW);
	float lintel = (1.0 - smoothstep(0.0, max(0.20, mpp * 0.9), aboveD)) * step(0.0, aboveD) * sideSpan;
	float sillDrop = (1.0 - smoothstep(0.0, max(0.16, mpp * 0.7), belowD)) * step(0.0, belowD) * sideSpan;
	wcol *= 1.0 - modOn * detail * (0.24 + 0.12 * inset) * lintel;
	wcol *= 1.0 - modOn * detail * 0.20 * sillDrop;
	// rain runoff streaks below openings and sills
	float sillRun = (1.0 - smoothstep(0.0, 1.55, belowD)) * step(0.0, belowD) * sideSpan;
	float dripN = facNoise(vec2(px * 2.3 + bay * 1.9 + hp * 0.41, hp * 0.7 + 2.3));
	float drip = smoothstep(0.46, 0.76, dripN) * sillRun;
	wcol *= 1.0 - 0.28 * drip * detail * (0.35 + 0.65 * texMid);
	wcol *= 1.0 - 0.08 * sillRun * detail;

	float opac = 1.0 - smoothstep(-aa, aa, sd);
	float trimOuter = 1.0 - smoothstep(-aa, aa, sd - trimW);
	float trimMask = clamp(trimOuter - opac, 0.0, 1.0);
	float insideRev = 1.0 - smoothstep(-aa, aa, sd + revW);
	float revMask = clamp(opac - insideRev, 0.0, 1.0);
	float insideGlass = 1.0 - smoothstep(-aa, aa, sd + revW + frameW);
	float frameMask = clamp(insideRev - insideGlass, 0.0, 1.0);

	// limestone or trim surround, shaded by height (upper edge catches sky/sun)
	vec3 surroundCol = mix(trimCol, limestoneCol, stoneAccent * 0.25);
	surroundCol = mix(surroundCol, base * 1.04, 0.20 * (1.0 - stoneAccent) * step(0.72, mH2));
	surroundCol *= 0.86 + 0.24 * smoothstep(0.0, 1.0, (py / max(hy + trimW, 0.1)) * 0.5 + 0.5);
	surroundCol *= 0.94 + 0.12 * facNoise(vec2(hu, y) * 1.4 + hp);
	wcol = mix(wcol, surroundCol, trimMask * modOn * trimPresent);

	// sill ledge
	float sillH = max(0.12, mpp * 0.9);
	float sillCy = -(hy + sillH * 0.5);
	vec2 qs = vec2(abs(px) - (hx + trimW * 1.15), abs(py - sillCy) - sillH * 0.5);
	float sillSd = length(max(qs, 0.0)) + min(max(qs.x, qs.y), 0.0);
	float sillMask = (1.0 - smoothstep(-aa, aa, sillSd)) * modOn;
	vec3 sillCol = mix(surroundCol, limestoneCol, 0.45 * stoneAccent) * 1.03;
	wcol = mix(wcol, sillCol, sillMask);

	// reveal jambs: dark on top and sun side, bounce-lit on bottom/opposite
	float rnx = px / max(hx, 0.1);
	float rny = py / max(hy, 0.1);
	vec3 revBase = mix(base, surroundCol, 0.55) * 0.56;
	float revShade = 1.0 - 0.55 * inset * smoothstep(0.05, 0.85, rny);
	revShade *= 1.0 - 0.38 * inset * smoothstep(0.10, 0.90, rnx * sunSign);
	revShade += 0.16 * (1.0 - smoothstep(0.0, 0.50, rny));
	vec3 revCol = revBase * clamp(revShade, 0.28, 1.22);
	wcol = mix(wcol, revCol, revMask * modOn);

	// sash frame: same family as the surround so layers read as one bevel, not glyphs
	vec3 frameCol = surroundCol * mix(0.86, 0.98, mH2);
	frameCol = mix(frameCol, darkCol, step(0.70, mH2) * 0.55 * (1.0 - isScreen));
	frameCol = mix(frameCol, teakCol * 0.95, isScreen * 0.85);
	float gx = max(hx - revW - frameW, 0.05);
	float gy = max(hy - revW - frameW, 0.05);
	float nx = clamp(px / gx, -1.0, 1.0);
	float ny = clamp(py / gy, -1.0, 1.0);
	vec3 frameShade = frameCol * (0.86 + 0.22 * smoothstep(-1.0, 1.0, ny));
	wcol = mix(wcol, frameShade, frameMask * modOn);

	// glass interior with strong recess shadow (top + sun side)
	vec3 skyTint = mix(uGlassLow, uGlassHigh, 0.25 + 0.35 * mH2);
	vec3 interior = mix(vec3(0.030, 0.040, 0.048), skyTint * 0.58, 0.30 + 0.14 * mH2);
	interior *= mix(0.74, 1.28, mH3);
	float cur = step(0.68, facHash(vec2(mH1 * 37.0, mH3 * 19.0 + row * 2.0)));
	interior = mix(interior, mix(vec3(0.13, 0.12, 0.10), vec3(0.22, 0.20, 0.17), mH2), cur * 0.48);
	float topSh = smoothstep(0.05, 0.90, ny);
	float sideSh = smoothstep(0.10, 0.95, nx * sunSign);
	float deepAmt = inset * (0.55 + 0.45 * pCentro);
	interior *= 1.0 - deepAmt * (0.46 * topSh + 0.28 * sideSh);
	interior += skyTint * 0.055 * deepAmt * smoothstep(0.10, 0.90, -ny) * smoothstep(0.10, 0.90, -nx * sunSign);
	interior = mix(interior, skyTint * 0.50, 0.52 * darkWall);

	// wood screen overlay: teak boards (vertical or horizontal) with dark gaps
	float slatPeriod = max(0.42, mpp * 2.8);
	float horiz = step(0.55, mH3);
	float sc = mix(px, py, horiz);
	float sf = fract(sc / slatPeriod + 0.5);
	float slatId = floor(sc / slatPeriod + 0.5);
	float boardH = facHash(vec2(slatId * 1.7, hp * 0.09 + mH1 * 3.0));
	float board = step(sf, 0.66);
	vec3 woodCol = mix(vec3(0.40, 0.245, 0.125), vec3(0.58, 0.38, 0.20), boardH);
	woodCol *= 0.84 + 0.22 * smoothstep(0.0, 0.66, sf);
	vec3 screenCol = mix(interior * 0.50, woodCol, board);
	screenCol *= 1.0 - deepAmt * (0.34 * topSh + 0.20 * sideSh);
	vec3 glassCol = mix(interior, screenCol, isScreen);

	// grouped-glazing mullions and transom
	float mullW = max(mix(0.045, 0.11, isPair * mH2), mpp * 0.55);
	float mullMask = 0.0;
	if (panes >= 1.5) {
		float paneW = max((2.0 * gx) / panes, 0.05);
		float fx = (px + gx) / paneW;
		float k = floor(fx);
		float distEdge = min(fract(fx), 1.0 - fract(fx)) * paneW;
		float hasDiv = step(0.5, k) * step(k, panes - 0.5);
		mullMask = max(mullMask, (1.0 - smoothstep(mullW - aa, mullW + aa, distEdge)) * hasDiv);
	}
	if (transom > 0.5) {
		mullMask = max(mullMask, 1.0 - smoothstep(mullW - aa, mullW + aa, abs(py - gy * 0.44)));
	}
	mullMask *= (1.0 - 0.55 * isScreen);

	wcol = mix(wcol, glassCol, insideGlass * modOn);
	wcol = mix(wcol, frameShade * 0.92, mullMask * insideGlass * modOn);

	// commercial storefronts on ground floors of commercial walls
	float cB = 0.26;
	float cH = min(floorH * 0.80, 2.48);
	float cw = bayW * 0.80;
	float cy = y - (cB + cH * 0.5);
	vec2 qc = vec2(abs(px), abs(cy)) - vec2(cw * 0.5, cH * 0.5);
	float cSd = length(max(qc, 0.0)) + min(max(qc.x, qc.y), 0.0);
	float cIn = 1.0 - smoothstep(-aa, aa, cSd);
	float cFrameW = max(0.11, mpp * 1.05);
	float cFrameOut = 1.0 - smoothstep(-aa, aa, cSd - cFrameW);
	float cRing = clamp(cFrameOut - cIn, 0.0, 1.0);
	float commMask = isComm * step(y, cB + cH + 0.30) * visOk;
	vec3 shopFrame = mix(vec3(0.09, 0.10, 0.10), teakCol * 0.72, step(0.45, sD));
	shopFrame = mix(shopFrame, mix(limestoneCol, trimCol, 0.25) * 0.92, step(0.78, sD) * (0.35 + 0.45 * pCentro) * (0.4 + 0.6 * stoneAccent));
	// shop piers: limestone on stone-accent walls, otherwise wall-coloured plaster
	float pierX = smoothstep(bayW * 0.40, bayW * 0.46, abs(wx0));
	float pierMask = pierX * isComm * step(y, cB + cH + 0.50) * visOk;
	vec3 pierCol = mix(base * (0.92 + 0.10 * facNoise(vec2(hu, y) * 1.3 + hp)), limestoneCol * (0.86 + 0.14 * facNoise(vec2(hu, y) * 1.3 + hp)), stoneAccent * 0.9);
	wcol = mix(wcol, pierCol, pierMask * (0.55 + 0.35 * stoneAccent));
	vec2 cr = vec2(clamp(px / max(cw * 0.5, 0.1) * 0.5 + 0.5, 0.0, 1.0), clamp(cy / max(cH, 0.1) * 0.5 + 0.5, 0.0, 1.0));
	vec3 shopGlass = mix(uGlassLow, uGlassHigh, 0.34 + 0.38 * cr.y) * 0.72;
	shopGlass *= 0.84 + 0.24 * smoothstep(0.05, 0.55, cr.y);
	shopGlass = mix(shopGlass, vec3(0.032, 0.042, 0.048), 0.20 + 0.22 * mH1);
	float paneN = 2.0 + floor(mH2 * 2.0);
	float paneF = fract(cr.x * paneN);
	float divM = 1.0 - smoothstep(0.035, 0.07, min(paneF, 1.0 - paneF) / paneN * cw);
	float transM = 1.0 - smoothstep(0.03, 0.06, abs(cr.y - 0.78) * cH);
	float botY = cy + cH * 0.5;
	float kickM = 1.0 - smoothstep(0.20 - aa, 0.20 + aa, botY);
	float signY0 = cB + cH + 0.06;
	float signX = 1.0 - smoothstep(bayW * 0.43, bayW * 0.43 + aa, abs(px));
	float signM = (smoothstep(signY0 - aa, signY0 + aa, y) - smoothstep(signY0 + 0.48 - aa, signY0 + 0.48 + aa, y)) * signX * isComm * visOk;
	float signH = facHash(vec2(bay * 5.3 + hp * 0.2, cB * 7.7 + 1.0));
	vec3 signCol = mix(vec3(0.62, 0.24, 0.10), vec3(0.05, 0.40, 0.42), step(0.2, signH));
	signCol = mix(signCol, vec3(0.78, 0.54, 0.16), step(0.4, signH));
	signCol = mix(signCol, vec3(0.87, 0.83, 0.73), step(0.6, signH));
	signCol = mix(signCol, vec3(0.20, 0.13, 0.08), step(0.82, signH));
	signCol *= 0.88 + 0.20 * facNoise(vec2(px, y) * 1.2 + bay * 3.0);
	float awnProb = 0.55 * pCentro + 0.35 * pRes + 0.12 * pFront + 0.25 * pCoast + 0.22 * pCondo;
	float awnOn = step(1.0 - awnProb, signH);
	float awnM = (smoothstep(cB + cH - 0.52 - aa, cB + cH - 0.52 + aa, y) - smoothstep(cB + cH - aa, cB + cH + aa, y)) * (1.0 - smoothstep(cw * 0.5 + 0.18, cw * 0.5 + 0.24, abs(px))) * isComm * visOk;
	vec3 awnCol = mix(vec3(0.62, 0.27, 0.14), vec3(0.88, 0.83, 0.72), step(0.5, fract(px * 1.55 + bay * 0.5)));
	wcol = mix(wcol, signCol, signM * smoothstep(0.08, 0.30, detail));
	wcol = mix(wcol, shopFrame, cRing * commMask);
	wcol = mix(wcol, shopGlass, cIn * commMask);
	wcol = mix(wcol, shopFrame, clamp(divM + transM, 0.0, 1.0) * cIn * commMask);
	wcol = mix(wcol, mix(pierCol, teakCol, 0.45) * 0.72, kickM * cIn * commMask);
	wcol = mix(wcol, awnCol, awnM * awnOn * 0.92);

	// ground-floor residential wooden door with limestone/trim surround
	float doorHalfW = 0.46;
	float dBot = 0.03, dTop = 2.18;
	float dy = y - (dBot + dTop) * 0.5;
	vec2 qd = vec2(abs(px), abs(dy)) - vec2(doorHalfW, (dTop - dBot) * 0.5);
	float dSd = length(max(qd, 0.0)) + min(max(qd.x, qd.y), 0.0);
	float dIn = 1.0 - smoothstep(-aa, aa, dSd);
	float dSurW = max(0.13, mpp * 1.0);
	float dOut = 1.0 - smoothstep(-aa, aa, dSd - dSurW);
	float dRing = clamp(dOut - dIn, 0.0, 1.0);
	float doorActive = doorPick * visOk * step(y, dTop + 1.45);
	vec3 dFrame = mix(trimCol, limestoneCol, 0.45 * stoneAccent);
	vec3 dPanel = mix(vec3(0.20, 0.135, 0.085), teakCol, 0.35) * (0.86 + 0.24 * facNoise(vec2(px * 4.0, y * 1.6)));
	wcol = mix(wcol, dFrame, dRing * doorActive);
	wcol = mix(wcol, dPanel, dIn * doorActive);
	wcol *= 1.0 - 0.15 * (1.0 - smoothstep(0.10, 0.30, abs(dy) / max(dTop - dBot, 0.1) * 2.0)) * dIn * doorActive;

	// soft blend with the previous renderer outside the pilot fade
	return mix(origWall, wcol, siteMask);
}
vec3 cityFacadeRoof(vec3 col, vec3 P, vec3 N, float dist) {
	vec3 origRoof = col * (1.05 + 0.035 * sin(P.x * 0.6 + P.z * 0.8));
	float siteMask = facadeZoneWeight(P.xz);
	if (siteMask < 0.002) return origRoof;
	vec3 nW = normalize(N);
	vec2 q = P.xz;
	float detail = 1.0 - smoothstep(560.0, 1350.0, dist);
	float mpp = clamp(max(length(dFdx(P)), length(dFdy(P))), 0.02, 0.9);
	vec3 gn = normalize(cross(dFdx(P), dFdy(P)) + vec3(0.0, 1e-5, 0.0));
	float cap = 1.0 - smoothstep(0.93, 0.975, abs(gn.y));

	// flat roof: clean warm concrete with structured marks instead of cloudy blotches
	vec3 flatC = col;
	float tone = facNoise(q * 0.05 + 4.1) * 0.55 + facNoise(q * 0.15 + 9.3) * 0.45;
	flatC *= 0.955 + 0.07 * tone;
	flatC *= mix(vec3(1.02, 1.005, 0.975), vec3(0.985, 0.995, 1.015), tone);

	// sparse rectangular repair patches with crisp edges and slight tone difference
	vec2 patchP = vec2(q.x * 0.21, q.y * 0.27) + vec2(3.7, 8.1);
	vec2 pcell = floor(patchP), pf = fract(patchP);
	float patchRole = facHash(pcell + 17.0);
	float patchOn = step(0.82, patchRole);
	float edgeIn = smoothstep(0.03, 0.09, min(min(pf.x, 1.0 - pf.x), min(pf.y, 1.0 - pf.y)));
	vec3 patchTint = mix(vec3(0.88, 0.86, 0.81), vec3(0.72, 0.73, 0.73), facHash(pcell + 31.0));
	flatC *= mix(vec3(1.0), patchTint, patchOn * edgeIn * detail * 0.64);
	// crisp patch border shadow
	float pEdge = 1.0 - smoothstep(0.0, 0.035, min(min(abs(pf.x - 0.03), abs(pf.x - 0.97)), min(abs(pf.y - 0.03), abs(pf.y - 0.97))));
	flatC *= 1.0 - 0.07 * patchOn * pEdge * detail;

	// directional runoff streaks along the prevailing weather direction
	vec2 qd = vec2(dot(q, vec2(0.72, 0.69)), dot(q, vec2(-0.69, 0.72)));
	float runA = facNoise(vec2(qd.x * 1.25, qd.y * 0.10) + 5.0);
	float runB = facNoise(vec2(qd.x * 2.3 + 2.0, qd.y * 0.07 + 11.0));
	float runoff = smoothstep(0.60, 0.74, runA) * 0.65 + smoothstep(0.66, 0.78, runB) * 0.45;
	flatC *= 1.0 - 0.18 * runoff * detail;
	// sparse small damp spots with tighter edges
	float damp = smoothstep(0.69, 0.77, facNoise(q * 0.24 + 1.7)) * smoothstep(0.55, 0.66, facNoise(q * 0.55 + 7.3));
	flatC *= 1.0 - 0.16 * damp * detail;
	flatC *= 1.0 + 0.035 * (facNoise(q * 2.1 + 19.7) - 0.5) * detail;
	flatC *= 0.965;

	// parapet coping: bright warm limestone edge with light dust and chipping
	vec3 capC = col;
	float cn = facNoise(q * 0.9 + 7.7);
	capC *= 0.98 + 0.06 * cn;
	capC = mix(capC, vec3(0.79, 0.725, 0.60) * 1.03, 0.22);
	capC *= 1.12;
	capC += vec3(0.030, 0.027, 0.022) * detail;
	capC *= 1.0 + 0.06 * (facNoise(q * 2.7) - 0.5) * detail;
	vec3 outC = mix(flatC, capC, cap);
	return mix(origRoof, outC, siteMask);
}
`;
const CITY_ZONE_U = (() => {
	const blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, THREE.RGBAFormat);
	blank.flipY = false; blank.colorSpace = THREE.NoColorSpace;
	blank.magFilter = THREE.NearestFilter; blank.minFilter = THREE.NearestFilter; blank.generateMipmaps = false; blank.needsUpdate = true;
	const u = {
		uZonesTex: { value: blank },
		uZonesRect: { value: new THREE.Vector4(-5250, -6800, 0.00009009009009009009, 0.00007352941176470588) },
	};
	try {
		new THREE.TextureLoader().load(ASSET_BASE + "shared/zones.png", (tex) => {
			tex.flipY = false; tex.colorSpace = THREE.NoColorSpace;
			tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearFilter;
			tex.generateMipmaps = false; tex.wrapS = THREE.ClampToEdgeWrapping; tex.wrapT = THREE.ClampToEdgeWrapping;
			tex.needsUpdate = true;
			u.uZonesTex.value = tex;
		}, undefined, () => {});
	} catch (_) {}
	return u;
})();
function patchBuildingMaterial(mat) {
	mat.onBeforeCompile = (shader) => {
		shader.uniforms.uZonesTex = CITY_ZONE_U.uZonesTex;
		shader.uniforms.uZonesRect = CITY_ZONE_U.uZonesRect;
		shader.uniforms.uGlassLow = WORLD_U.uGlassLow;
		shader.uniforms.uGlassHigh = WORLD_U.uGlassHigh;
		shader.uniforms.uWarmWindow = WORLD_U.uWarmWindow;
		shader.uniforms.uWindowLevel = WORLD_U.uWindowLevel;
		shader.uniforms.uWindowsOn = WORLD_U.uWindowsOn;
		shader.uniforms.uTime = WORLD_U.uTime;
		shader.uniforms.uCloudShadeOn = WORLD_U.uCloudShadeOn;
		shader.uniforms.uCloudShadeAmt = WORLD_U.uCloudShadeAmt;
		shader.uniforms.uDamp = WORLD_U.uDamp;
		shader.vertexShader = shader.vertexShader
			.replace("#include <common>", "#include <common>\nvarying vec3 vCityWPos;\nvarying vec3 vCityWNrm;")
			.replace("#include <begin_vertex>", "#include <begin_vertex>\nvCityWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvCityWNrm = normalize(mat3(modelMatrix) * objectNormal);");
		shader.fragmentShader = shader.fragmentShader
			.replace("#include <common>", "#include <common>\nvarying vec3 vCityWPos;\nvarying vec3 vCityWNrm;\nuniform vec3 uGlassLow; uniform vec3 uGlassHigh; uniform vec3 uWarmWindow; uniform float uWindowLevel; uniform float uWindowsOn;\nfloat gCityGlass; vec3 gCityGlassOrig;\n" + CITY_FACADE_V2_GLSL + "\n" + CLOUD_SHADE_COMMON)
			.replace("#include <color_fragment>", `#include <color_fragment>
{
	float cityLum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
	bool cityGlass = (diffuseColor.b > diffuseColor.r * 1.08) && (cityLum < 0.32);
	gCityGlass = cityGlass ? 1.0 : 0.0;
	gCityGlassOrig = diffuseColor.rgb;
	float cityDist = length(vCityWPos - cameraPosition);
	float cityNear = 1.0 - smoothstep(160.0, 620.0, cityDist);
	if (cityGlass) {
		float gr = 0.5 + 0.5 * sin(vCityWPos.x * 1.45 + vCityWPos.z * 1.15 + vCityWPos.y * 1.9);
		vec3 skyRef = mix(uGlassLow, uGlassHigh, 0.30 + 0.55 * gr);
		diffuseColor.rgb = mix(diffuseColor.rgb, skyRef, 0.62);
	} else if (abs(vCityWNrm.y) < 0.55) {
		diffuseColor.rgb = cityFacadeWall(diffuseColor.rgb, vCityWPos, vCityWNrm, cityDist);
	} else {
		diffuseColor.rgb = cityFacadeRoof(diffuseColor.rgb, vCityWPos, vCityWNrm, cityDist);
	}
	${cloudShadeFactorExpr("vCityWPos")}
}`)
			.replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
{
	// Night windows (P2C window-illumination snippet): facade-aligned window bays, per-room
	// occupancy and colour temperature, with a distance LOD so far glass glows softly instead
	// of shimmering. Emission only: still runs only when uWindowLevel > 0.005, which is 0 in
	// daylight, so day frames are unchanged. Only baked glass openings emit (gCityGlass).
	if (gCityGlass > 0.5 && uWindowLevel > 0.005 && uWindowsOn > 0.5) {
		vec3 nW = normalize(vCityWNrm);
		vec2 tang = vec2(-nW.z, nW.x) / max(length(nW.xz), 1e-3);
		if (dot(nW.xz, nW.xz) < 0.04) tang = vec2(1.0, 0.0); // roof / sloped glass fallback
		float hu = dot(vCityWPos.xz, tang);                 // facade-following horizontal coord
		vec2 bay = vec2(2.25, 2.95);                        // window bay x storey (metres)
		vec2 gc = vec2(hu, vCityWPos.y) / bay;
		vec2 cell = floor(gc);
		vec2 lc = fract(gc) - 0.5;                          // -0.5..0.5 inside the cell
		float plane = floor(dot(vCityWPos.xz, nW.xz) * 0.5 + 0.5);
		float h1 = fract(sin(dot(vec3(cell.x, cell.y, plane), vec3(127.1, 311.7, 74.7))) * 43758.5453);
		float h2 = fract(sin(dot(vec3(cell.y, plane, cell.x), vec3(269.5, 183.3, 246.1))) * 43758.5453);
		float h3 = fract(sin(dot(vec3(plane, cell.x, cell.y), vec3(419.2, 371.9, 167.3))) * 43758.5453);
		// window opening inside the bay (mullions/spandrel stay dark glass)
		vec2 q = abs(lc) * 2.0;
		float pane = (1.0 - smoothstep(0.50, 0.64, q.x)) * (1.0 - smoothstep(0.42, 0.56, q.y));
		float grad = 0.74 + 0.40 * smoothstep(-0.40, 0.40, lc.y * 2.0); // brighter toward ceiling light
		float blind = smoothstep(0.58, 0.78, h3);                       // some blinds pulled part-way
		grad *= mix(1.0, 0.52, blind * smoothstep(-0.20, 0.45, lc.y * 2.0));
		float building = fract(sin(dot(vec2(floor(hu / 13.0), plane), vec2(12.9898, 78.233))) * 43758.5453);
		float occ = mix(0.45, 1.0, building);                           // darker buildings stay quieter
		float lit = smoothstep(0.52, 0.62, h1) * occ;                   // ~36% of bays lit
		float bright = 0.55 + 0.75 * h3;
		// colour temperature: dim tungsten -> palette warm -> occasional cooler LED/TV relative to palette
		vec3 cTung = uWarmWindow * vec3(1.00, 0.80, 0.62);
		vec3 cCool = mix(uWarmWindow, vec3(0.72, 0.86, 1.00), 0.45);
		vec3 wcol = mix(cTung, uWarmWindow, smoothstep(0.15, 0.55, h2));
		wcol = mix(wcol, cCool, smoothstep(0.84, 0.97, h2) * 0.85);
		// distance LOD: near = pane pattern, far = stable average glow (no sub-pixel sparkle)
		float camDist = length(vCityWPos - cameraPosition);
		float detail = 1.0 - smoothstep(240.0, 720.0, camDist);
		float glow = mix(0.30 * occ, pane * grad * bright * lit, detail);
		totalEmissiveRadiance += wcol * glow * uWindowLevel * 1.55;
	}
}`)
	};
	mat.customProgramCacheKey = () => "city-building-v4-p2a-facades2";
}
function patchGroundMaterial(mat, opts) {
	// Ground tiles overlap the vector ocean mesh (0.45 m above the tile plane). At high
	// altitude the depth difference is sub-precision, so strict LessDepth keeps the ocean
	// (drawn first in the opaque pass) in front and prevents z-fight patches in the sea.
	mat.depthFunc = THREE.LessDepth;
	// Free 360 navigation can look across the archive sector coverage from max altitude:
	// feather the outer coverage edge into the far horizon/coast-field plane behind it so
	// the rectangular terrain slab never shows a hard edge against the surrounding land.
	mat.transparent = true;
	mat.depthWrite = true;
	mat.onBeforeCompile = (shader) => {
		shader.uniforms.uCoverBBox = WORLD_U.uCoverBBox;
		shader.uniforms.uCoverFade = (opts && opts.noCoverFade) ? { value: 0.0 } : WORLD_U.uCoverFade;
		shader.uniforms.uSkirtFade = (opts && opts.skirtMeters) ? { value: opts.skirtMeters } : { value: 0.0 };
		shader.uniforms.uGroundCoastField = WORLD_U.uGroundCoastField;
		shader.uniforms.uGroundFieldBBox = WORLD_U.uGroundFieldBBox;
		shader.uniforms.uTime = WORLD_U.uTime;
		shader.uniforms.uCloudShadeOn = WORLD_U.uCloudShadeOn;
		shader.uniforms.uCloudShadeAmt = WORLD_U.uCloudShadeAmt;
		shader.uniforms.uDamp = WORLD_U.uDamp;
		shader.vertexShader = shader.vertexShader
			.replace("#include <common>", "#include <common>\nvarying vec3 vCityGPos;")
			.replace("#include <begin_vertex>", "#include <begin_vertex>\nvCityGPos = (modelMatrix * vec4(transformed, 1.0)).xyz;");
		shader.fragmentShader = shader.fragmentShader
			.replace("#include <common>", "#include <common>\nvarying vec3 vCityGPos;\nuniform vec4 uCoverBBox;\nuniform float uCoverFade;\nuniform float uSkirtFade;\nuniform sampler2D uGroundCoastField;\nuniform vec4 uGroundFieldBBox;\n" + CLOUD_SHADE_COMMON)
			.replace("#include <map_fragment>", `#include <map_fragment>
{
	float gDist = length(vCityGPos - cameraPosition);
	float gNear = 1.0 - smoothstep(160.0, 640.0, gDist);
	float n1 = sin(vCityGPos.x * 0.83 + sin(vCityGPos.z * 0.61) * 2.2) * sin(vCityGPos.z * 0.97 + sin(vCityGPos.x * 0.73) * 1.9);
	float n2 = sin(vCityGPos.x * 2.65 + vCityGPos.z * 1.85 + sin(vCityGPos.z * 2.3)) * sin(vCityGPos.z * 3.05 - vCityGPos.x * 2.15);
	float fleck = smoothstep(-0.25, 0.72, n1 * 0.55 + n2 * 0.45);
	vec3 detail = mix(vec3(0.86, 0.93, 0.82), vec3(1.20, 1.25, 1.02), fleck);
	// painted canopy/terrain green reads as shaded forest floor under the 3D crown volume;
	// roads, plots, sand and sea keep their palette
	float gGreen = smoothstep(0.012, 0.105, diffuseColor.g - diffuseColor.r) * (1.0 - smoothstep(0.00, 0.05, diffuseColor.r - diffuseColor.g * 0.72));
	vec3 floorCol = diffuseColor.rgb * vec3(0.58, 0.66, 0.56);
	floorCol += vec3(0.010, 0.016, 0.006) * (0.35 + 0.65 * fleck);
	diffuseColor.rgb = mix(diffuseColor.rgb * 1.08, floorCol, gGreen);
	diffuseColor.rgb *= mix(vec3(1.0), detail, gNear * (1.0 - 0.55 * gGreen));
	diffuseColor.rgb += gNear * vec3(0.022, 0.036, 0.012) * (0.4 + 0.6 * fleck) * (1.0 - 0.5 * gGreen);
	// The vector ocean mesh + horizon plane own the sea. Drop ground-tile ocean fragments
	// (baked water texture) so high-altitude depth-precision can never expose rectangular
	// tile water patches over the ocean.
	vec2 fuv = clamp((vCityGPos.xz - uGroundFieldBBox.xy) / uGroundFieldBBox.zw, 0.0, 1.0);
	float oceanMask = texture2D(uGroundCoastField, fuv).r;
	diffuseColor.a *= 1.0 - smoothstep(0.25, 0.75, oceanMask);
	vec2 cuv = (vCityGPos.xz - uCoverBBox.xy) / uCoverBBox.zw;
	float cedge = min(min(cuv.x, 1.0 - cuv.x), min(cuv.y, 1.0 - cuv.y));
	diffuseColor.a *= uCoverFade > 0.0 ? smoothstep(0.0, uCoverFade, cedge) : 1.0;
	float skDist = max(max(uCoverBBox.x - vCityGPos.x, vCityGPos.x - (uCoverBBox.x + uCoverBBox.z)), max(uCoverBBox.y - vCityGPos.z, vCityGPos.z - (uCoverBBox.y + uCoverBBox.w)));
	float skD = max(0.0, skDist);
	diffuseColor.a *= uSkirtFade > 0.0 ? (1.0 - smoothstep(0.0, uSkirtFade, skD)) : 1.0;
	if (uSkirtFade > 0.0) {
		float skN1 = sin(vCityGPos.x * 0.0021 + sin(vCityGPos.z * 0.0017) * 2.0) * sin(vCityGPos.z * 0.0026 + sin(vCityGPos.x * 0.0019) * 1.8);
		float skN2 = sin(vCityGPos.x * 0.0063 + vCityGPos.z * 0.0041 + sin(vCityGPos.z * 0.01) * 0.7) * sin(vCityGPos.z * 0.0077 - vCityGPos.x * 0.0052);
		float skMask = clamp(0.5 + 0.3 * skN1 + 0.2 * skN2, 0.0, 1.0);
		diffuseColor.rgb *= mix(0.84, 1.12, skMask);
		vec3 skAvg = textureLod(map, vMapUv, 5.0).rgb;
		float skLuma = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
		float skRamp = smoothstep(0.0, 60.0, skD);
		float skNear = skRamp * (1.0 - smoothstep(60.0, 1200.0, skD));
		float skFar = 1.0 - smoothstep(0.0, uSkirtFade, skD);
		float skFade = max(skNear * 0.75, 0.14 * skRamp * (0.6 + 0.4 * skFar));
		float skDev = length(diffuseColor.rgb - skAvg) / max(length(skAvg), 0.03);
		float skGap = diffuseColor.g - diffuseColor.r;
		float skRoad = max(smoothstep(0.42, 0.92, skDev), smoothstep(0.09, 0.18, skLuma) * (1.0 - smoothstep(0.02, 0.05, skGap)));
		float skRoadFade = skRoad * skRamp * (0.94 + 0.04 * skNear);
		float skBlend = clamp(max(skFade, skRoadFade), 0.0, 0.97);
		diffuseColor.rgb = mix(diffuseColor.rgb, skAvg, skBlend);
		diffuseColor.rgb = mix(diffuseColor.rgb, skAvg * 0.9, skRoad * skRamp * 0.35);
		float skPostLuma = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
		diffuseColor.rgb = mix(diffuseColor.rgb, vec3(skPostLuma), skRoad * skRamp * 0.30);
	}
	${cloudShadeFactorExpr("vCityGPos")}
}`);
	};
	mat.customProgramCacheKey = () => "city-ground-v4";
}
// ------------------------------------------------------------------ 3D forest canopy volume prototypes
// Shared low-poly irregular crown masses (dome 24 tris, spread 20, tall 20, palm tuft 16).
// Real-tree cluster positions/radii/heights come from work/forest.bin (bake_forest.py).
const FOREST_TRIS = { broad: 30, palm: 16 };
const FOREST_CHEAP_TRIS = { broad: 18, palm: 10 };
const FOREST_LOD = { MIN_M: 280, ALT_K: 0.95, MAX_M: 640, HYST: 0.14 };
function buildCanopyGeometry(kind) {
	const P = [], C = [], U = [], I = [];
	const addV = (x, y, z, c, u, v) => { P.push(x, y, z); C.push(c[0], c[1], c[2]); U.push(u, v); return P.length / 3 - 1; };
	const tri = (a, b, c, nx, ny, nz) => {
		const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2];
		const bx = P[b * 3], by = P[b * 3 + 1], bz = P[b * 3 + 2];
		const cx = P[c * 3], cy = P[c * 3 + 1], cz = P[c * 3 + 2];
		const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
		const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
		if (fx * nx + fy * ny + fz * nz < 0) I.push(a, c, b); else I.push(a, b, c);
	};
	const sunX = 0.514, sunZ = 0.857;
	const sunLit = (x, z, y) => {
		const r = Math.hypot(x, z) || 1;
		return Math.max(0, (x * sunX + z * sunZ) / r) * (0.55 + 0.45 * y);
	};
	if (kind === 3) {
		// palm-like star crown: closed 16-tri volume with 8 drooping points and warm tips
		const S = 8;
		const top = addV(0.02, 0.96, -0.01, [1.12, 1.10, 0.78], 0.5, 0.5);
		const bot = addV(0.0, 0.14, 0.0, [0.46, 0.58, 0.44], 0.5, 0.5);
		const ring = [];
		for (let i = 0; i < S; i++) {
			const a = (i / S) * Math.PI * 2 + 0.17;
			const long = i % 2 === 0;
			const r = long ? 0.88 : 0.38;
			const y = long ? 0.24 : 0.66;
			const x = Math.sin(a) * r, z = Math.cos(a) * r;
			const sl = sunLit(x, z, y);
			const c = long ? [0.82 + 0.34 * sl, 0.98 + 0.22 * sl, 0.68 + 0.12 * sl] : [0.66, 0.84, 0.62];
			ring.push(addV(x, y, z, c, 0.755 + (x * 0.5 + 0.5) * 0.23, 0.76 + (z * 0.5 + 0.5) * 0.23));
		}
		for (let i = 0; i < S; i++) {
			const a = ring[i], b = ring[(i + 1) % S];
			tri(top, a, b, 0, 1, 0);
			tri(bot, b, a, 0, -1, 0);
		}
	} else {
		// 2-3 overlapping rounded 5-sided crown lobes per canopy mass (10 tris each)
		const layouts = [
			[[0.02, 0.0, 0.54, 0.05, 0.97], [0.40, 0.14, 0.42, 0.06, 0.80], [-0.34, -0.24, 0.38, 0.02, 0.72]],
			[[0.0, 0.0, 0.46, 0.04, 0.96], [0.43, 0.06, 0.40, 0.03, 0.85], [-0.36, -0.2, 0.36, 0.0, 0.70]],
			[[0.02, 0.02, 0.40, 0.03, 0.98], [0.30, 0.12, 0.34, 0.14, 0.84], [-0.25, -0.18, 0.32, 0.04, 0.74]],
			[[0.0, 0.0, 0.58, 0.02, 0.86], [0.34, -0.22, 0.32, 0.10, 0.70]],
		][kind];
		const S = 5;
		const jit = (x, y, z) => { const q = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453; return q - Math.floor(q); };
		const tone = [[1.0, 0.98], [0.92, 1.04], [1.06, 0.94], [0.95, 1.0]][kind] || [1, 1];
		for (let li = 0; li < layouts.length; li++) {
			const [cx, cz, rr, yb, yt] = layouts[li];
			const lseed = kind * 17 + li * 5.3;
			const hue = (li % 2 === 0 ? 1.0 : 0.90) * tone[0];
			const warm = li === 1 ? 1.08 : 1.0;
			const rad0 = rr * (0.90 + 0.16 * jit(li, kind + 1.7, 3.1));
			const bottom = addV(cx, yb, cz, [0.44 * hue, 0.58 * hue, 0.45 * hue], 0.5, 0.3);
			const ring = [];
			const ym = yb + (yt - yb) * (0.46 + 0.10 * jit(li, kind + 4.2, 7.7));
			for (let i = 0; i < S; i++) {
				const a = (i / S) * Math.PI * 2 + lseed;
				const rv = rad0 * (0.84 + 0.28 * jit(i, lseed + 2.1, kind + 5.5));
				const yv = ym + 0.07 * (jit(i, lseed + 6.3, kind + 2.2) - 0.5);
				const x = cx + Math.sin(a) * rv, z = cz + Math.cos(a) * rv;
				const sl = sunLit(x, z, yv);
				const c = [0.86 * hue + 0.30 * sl * warm, 0.98 * hue + 0.22 * sl, 0.72 * hue + 0.10 * sl * warm];
				ring.push(addV(x, yv, z, c, 0.5, 0.4));
			}
			const tx = cx + 0.06 * Math.sin(lseed * 1.9), tz = cz + 0.06 * Math.cos(lseed * 1.3);
			const top = addV(tx, yt, tz, [1.10 * hue * warm, 1.12 * hue, 0.78 * hue * warm], 0.5, 0.47);
			for (let i = 0; i < S; i++) {
				const r0 = ring[i], r1 = ring[(i + 1) % S];
				tri(bottom, r1, r0, cx, -0.4, cz);
				tri(top, r0, r1, tx, 1, tz);
			}
		}
	}
	const g = new THREE.BufferGeometry();
	// linear-space albedo: deep shaded underside -> lush green -> warm sunlit crown
	for (let ci = 0; ci < C.length; ci += 3) {
		C[ci] = C[ci] * 0.135; C[ci + 1] = C[ci + 1] * 0.215; C[ci + 2] = C[ci + 2] * 0.108;
	}
	g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(P), 3));
	g.setAttribute("color", new THREE.BufferAttribute(new Float32Array(C), 3));
	g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(U), 2));
	g.setIndex(I);
	g.computeVertexNormals();
	g.computeBoundingBox(); g.computeBoundingSphere();
	return g;
}
function buildCanopyCheapGeometry(kind) {
	const P = [], C = [], U = [], I = [];
	const addV = (x, y, z, c, u, v) => { P.push(x, y, z); C.push(c[0], c[1], c[2]); U.push(u, v); return P.length / 3 - 1; };
	const tri = (a, b, c, nx, ny, nz) => {
		const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2];
		const bx = P[b * 3], by = P[b * 3 + 1], bz = P[b * 3 + 2];
		const cx = P[c * 3], cy = P[c * 3 + 1], cz = P[c * 3 + 2];
		const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
		const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
		if (fx * nx + fy * ny + fz * nz < 0) I.push(a, c, b); else I.push(a, b, c);
	};
	const sunX = 0.514, sunZ = 0.857;
	const sunLit = (x, z, y) => { const r = Math.hypot(x, z) || 1; return Math.max(0, (x * sunX + z * sunZ) / r) * (0.55 + 0.45 * y); };
	if (kind === 1) {
		// cheap palm tuft: 5-point irregular star (10 tris), sun-warmed tips
		const S = 5;
		const top = addV(0.02, 0.94, -0.01, [1.10, 1.08, 0.76], 0.86, 0.88);
		const bot = addV(0.0, 0.16, 0.0, [0.46, 0.58, 0.44], 0.86, 0.77);
		const ring = [];
		for (let i = 0; i < S; i++) {
			const a = (i / S) * Math.PI * 2 + 0.34;
			const long = i % 2 === 0;
			const r = long ? 0.9 : 0.44;
			const y = long ? 0.24 : 0.62;
			const x = Math.sin(a) * r, z = Math.cos(a) * r;
			const sl = sunLit(x, z, y);
			const c = long ? [0.82 + 0.34 * sl, 0.98 + 0.22 * sl, 0.68 + 0.12 * sl] : [0.66, 0.84, 0.62];
			ring.push(addV(x, y, z, c, 0.755 + (x * 0.5 + 0.5) * 0.23, 0.76 + (z * 0.5 + 0.5) * 0.23));
		}
		for (let i = 0; i < S; i++) { const a = ring[i], b = ring[(i + 1) % S]; tri(top, a, b, 0, 1, 0); tri(bot, b, a, 0, -1, 0); }
	} else {
		// cheap broad crown: same 3-lobe silhouette as the detailed crown with 3-sided lobes (18 tris)
		const layouts = [
			[[0.02, 0.0, 0.54, 0.05, 0.97], [0.40, 0.14, 0.42, 0.06, 0.80], [-0.34, -0.24, 0.38, 0.02, 0.72]],
		][0];
		const S = 3;
		const jit = (x, y, z) => { const q = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453; return q - Math.floor(q); };
		for (let li = 0; li < layouts.length; li++) {
			const [cx, cz, rr, yb, yt] = layouts[li];
			const lseed = li * 5.3;
			const hue = (li % 2 === 0 ? 1.0 : 0.90);
			const warm = li === 1 ? 1.08 : 1.0;
			const rad0 = rr * (0.90 + 0.16 * jit(li, 1.7, 3.1));
			const bottom = addV(cx, yb, cz, [0.44 * hue, 0.58 * hue, 0.45 * hue], 0.5, 0.3);
			const ring = [];
			const ym = yb + (yt - yb) * (0.46 + 0.10 * jit(li, 4.2, 7.7));
			for (let i = 0; i < S; i++) {
				const a = (i / S) * Math.PI * 2 + lseed + 0.18;
				const rv = rad0 * (0.90 + 0.22 * jit(i, lseed + 2.1, 5.5));
				const yv = ym + 0.07 * (jit(i, lseed + 6.3, 2.2) - 0.5);
				const x = cx + Math.sin(a) * rv, z = cz + Math.cos(a) * rv;
				const sl = sunLit(x, z, yv);
				ring.push(addV(x, yv, z, [0.86 * hue + 0.30 * sl * warm, 0.98 * hue + 0.22 * sl, 0.72 * hue + 0.10 * sl * warm], 0.5, 0.4));
			}
			const tx = cx + 0.06 * Math.sin(lseed * 1.9), tz = cz + 0.06 * Math.cos(lseed * 1.3);
			const top = addV(tx, yt, tz, [1.10 * hue * warm, 1.12 * hue, 0.78 * hue * warm], 0.5, 0.47);
			for (let i = 0; i < S; i++) { const r0 = ring[i], r1 = ring[(i + 1) % S]; tri(bottom, r1, r0, cx, -0.4, cz); tri(top, r0, r1, tx, 1, tz); }
		}
	}
	// silhouette compensation: coarser low-poly lobes cover slightly less screen area than the
	// detailed 5/8-sided crowns, so widen far crowns ~12% in plan to preserve R3 density
	for (let pi = 0; pi < P.length; pi += 3) { P[pi] *= 1.12; P[pi + 2] *= 1.12; }
	const g = new THREE.BufferGeometry();
	for (let ci = 0; ci < C.length; ci += 3) { C[ci] = C[ci] * 0.135; C[ci + 1] = C[ci + 1] * 0.215; C[ci + 2] = C[ci + 2] * 0.108; }
	g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(P), 3));
	g.setAttribute("color", new THREE.BufferAttribute(new Float32Array(C), 3));
	g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(U), 2));
	g.setIndex(I);
	g.computeVertexNormals();
	g.computeBoundingBox(); g.computeBoundingSphere();
	return g;
}
function patchForestMaterial(mat) {
	mat.onBeforeCompile = (shader) => {
		shader.uniforms.uTime = WORLD_U.uTime;
		shader.uniforms.uWindOn = WORLD_U.uWindOn;
		shader.uniforms.uWindStrength = WORLD_U.uWindStrength;
		shader.uniforms.uCloudShadeOn = WORLD_U.uCloudShadeOn;
		shader.uniforms.uCloudShadeAmt = WORLD_U.uCloudShadeAmt;
		shader.uniforms.uDamp = WORLD_U.uDamp;
		shader.vertexShader = shader.vertexShader
			.replace("#include <common>", "#include <common>\nattribute vec4 aCanopy;\nvarying vec3 vCanopyWorld;\nvarying float vCanopyShade;\n" + WIND_COMMON)
			.replace("#include <begin_vertex>", `#include <begin_vertex>
{
	float ang = atan(transformed.x, transformed.z);
	float wob = sin(ang * 3.0 + aCanopy.x * 6.28318) * 0.085 + sin(ang * 2.0 + aCanopy.z * 4.0) * 0.05;
	float hMask = smoothstep(0.0, 0.30, transformed.y) * (1.0 - 0.45 * transformed.y);
	transformed.xz *= 1.0 + wob * hMask;
	transformed.x += (aCanopy.y - 0.5) * 0.08 * transformed.y;
	transformed.z += (aCanopy.w - 0.5) * 0.08 * transformed.y;
}
${windDisplaceBlock("forest")}`)
			.replace("#include <project_vertex>", `#include <project_vertex>
#ifdef USE_INSTANCING
	vCanopyWorld = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
#else
	vCanopyWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
#endif
	vCanopyShade = transformed.y;`);
		shader.fragmentShader = shader.fragmentShader
			.replace("#include <common>", "#include <common>\nvarying vec3 vCanopyWorld;\nvarying float vCanopyShade;\n" + CLOUD_SHADE_COMMON)
			.replace("#include <color_fragment>", `#include <color_fragment>
{
	vec3 cw = vCanopyWorld;
	float m1 = sin(cw.x * 0.63 + sin(cw.z * 0.47) * 2.1) * sin(cw.z * 0.59 + cw.y * 1.37);
	float m2 = sin(cw.x * 1.73 - cw.z * 1.31 + cw.y * 2.1) * sin(cw.z * 1.97 + cw.x * 0.83);
	float m3 = sin(cw.x * 3.7 + cw.z * 3.1 + cw.y * 4.3 + sin(cw.x * 1.9)) * sin(cw.z * 4.2 - cw.x * 2.7 + cw.y * 2.3);
	float m4 = sin(cw.x * 7.1 + sin(cw.z * 6.3) * 1.7) * sin(cw.z * 6.7 - cw.x * 5.9 + cw.y * 3.1);
	float lit = smoothstep(0.42, 0.95, vCanopyShade + 0.10 * m1);
	vec3 deep = vec3(0.72, 0.86, 0.80);
	vec3 lush = vec3(1.00, 1.02, 0.88);
	vec3 warm = vec3(1.22, 1.12, 0.80);
	diffuseColor.rgb *= mix(deep, lush, lit);
	diffuseColor.rgb *= 0.78 + 0.20 * m1 + 0.12 * m2 + 0.10 * m3 + 0.07 * m4;
	diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * warm, smoothstep(0.55, 1.0, lit) * (0.45 + 0.35 * m2));
	diffuseColor.rgb += vec3(0.030, 0.024, 0.006) * smoothstep(0.58, 0.96, vCanopyShade) * (0.45 + 0.55 * max(0.0, m3));
	${cloudShadeFactorExpr("vCanopyWorld")}
}`);
	};
	mat.customProgramCacheKey = () => "city-forest-v2";
}

// ------------------------------------------------------------------ near V2 tree detail + flowering accents (runtime, dense retained trees)
const NEAR_LOD = { T_RICH: 0.028, T_MID: 0.011, T_CARD: 0.0105, T_FLOWER: 0.0068, CAP_RICH: 360, CAP_MID: 950, CAP_CARD: 1150, CAP_FLOWER: 46 };
const DENSE_PROTO_NAMES = ["coconut:rich", "royal:rich", "fan:rich", "mango:rich", "umbrella:rich", "banana:rich", "pinnate:mid", "fan:mid", "dome:mid", "umbrella:mid", "palm:far", "broadleaf:far"];
const NEAR_PROTO_CAPS = {
	"coconut:rich": 120, "royal:rich": 100, "fan:rich": 120, "mango:rich": 190, "umbrella:rich": 190, "banana:rich": 110,
	"pinnate:mid": 440, "fan:mid": 330, "dome:mid": 700, "umbrella:mid": 660,
};
const CARD_CAPS = { broadA: 700, broadB: 480, palm: 380 };
function patchNearMaterial(mat, opts = {}) {
	const windKind = opts.card ? "card" : (opts.sway ? "near" : "");
	const windDecl = opts.sway ? "attribute float sway;\n" : "";
	mat.onBeforeCompile = (shader) => {
		shader.uniforms.uNearCam = state.nearUniforms.uNearCam;
		shader.uniforms.uFadeBase = mat.userData.fadeBase;
		shader.uniforms.uTime = WORLD_U.uTime;
		shader.uniforms.uWindOn = WORLD_U.uWindOn;
		shader.uniforms.uWindStrength = WORLD_U.uWindStrength;
		shader.uniforms.uCloudShadeOn = WORLD_U.uCloudShadeOn;
		shader.uniforms.uCloudShadeAmt = WORLD_U.uCloudShadeAmt;
		shader.uniforms.uDamp = WORLD_U.uDamp;
		shader.vertexShader = shader.vertexShader
			.replace("#include <common>", "#include <common>\nuniform vec3 uNearCam;\nuniform float uFadeBase;\nvarying float vNearFade;\nvarying vec3 vCloudW;\n" + windDecl + WIND_COMMON + (opts.sway ? "" : ""))
			.replace("#include <begin_vertex>", `#include <begin_vertex>
{
#ifdef USE_INSTANCING
	mat4 nearIM = instanceMatrix;
	vec4 nearW = modelMatrix * nearIM * vec4(0.0, 0.0, 0.0, 1.0);
	float nearD = max(1.0, distance(nearW.xyz, uNearCam));
	float nearScale = length(nearIM[0].xyz);
	float nearPx = nearScale / (nearD * 0.84805);
	vNearFade = clamp((nearPx - uFadeBase * 0.80) / (uFadeBase * 0.30), 0.0, 1.0);
#else
	vNearFade = 1.0;
#endif
}
${windDisplaceBlock(windKind)}
#ifdef USE_INSTANCING
	vCloudW = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
#else
	vCloudW = (modelMatrix * vec4(transformed, 1.0)).xyz;
#endif`);
		shader.fragmentShader = shader.fragmentShader
			.replace("#include <common>", "#include <common>\nvarying float vNearFade;\nvarying vec3 vCloudW;\n" + CLOUD_SHADE_COMMON)
			.replace("#include <map_fragment>", `#include <map_fragment>
if (vNearFade < 0.999) {
	float ndith = fract(sin(dot(floor(gl_FragCoord.xy), vec2(12.9898, 78.233))) * 43758.5453);
	if (ndith > vNearFade) discard;
}
${cloudShadeFactorExpr("vCloudW")}`);
	};
	mat.customProgramCacheKey = () => `city-near-fade-v2-${windKind || "none"}`;
}
function patchTreeMaterial(mat) {
	mat.onBeforeCompile = (shader) => {
		shader.uniforms.uTime = WORLD_U.uTime;
		shader.uniforms.uWindOn = WORLD_U.uWindOn;
		shader.uniforms.uWindStrength = WORLD_U.uWindStrength;
		shader.uniforms.uCloudShadeOn = WORLD_U.uCloudShadeOn;
		shader.uniforms.uCloudShadeAmt = WORLD_U.uCloudShadeAmt;
		shader.uniforms.uDamp = WORLD_U.uDamp;
		shader.vertexShader = shader.vertexShader
			.replace("#include <common>", "#include <common>\nattribute float sway;\nvarying vec3 vCloudW;\n" + WIND_COMMON)
			.replace("#include <begin_vertex>", `#include <begin_vertex>
${windDisplaceBlock("tree")}
#ifdef USE_INSTANCING
	vCloudW = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
#else
	vCloudW = (modelMatrix * vec4(transformed, 1.0)).xyz;
#endif`);
		shader.fragmentShader = shader.fragmentShader
			.replace("#include <common>", "#include <common>\nvarying vec3 vCloudW;\n" + CLOUD_SHADE_COMMON)
			.replace("#include <color_fragment>", `#include <color_fragment>
${cloudShadeFactorExpr("vCloudW")}`);
	};
	mat.customProgramCacheKey = () => "city-trees-v2-wind-cloud";
}
function patchPlainCloudMaterial(mat, key) {
	return genericCloudPatch(mat, key);
}
function buildCardGeometry(rect) {
	const u0 = rect[0], v0 = rect[1], u1 = rect[2], v1 = rect[3];
	const pos = [], nrm = [], uv = [], idx = [];
	for (let p = 0; p < 3; p++) {
		const a = (p * Math.PI) / 3;
		const ca = Math.cos(a), sa = Math.sin(a);
		const base = p * 4;
		const corners = [[-0.5, 0.5, u0, v1], [0.5, 0.5, u1, v1], [-0.5, -0.5, u0, v0], [0.5, -0.5, u1, v0]];
		for (const [px, py, uu, vv] of corners) {
			const x = ca * px, z = sa * px;
			pos.push(x, py, z);
			const nx = ca * px * 0.85, ny = 0.72, nz = sa * px * 0.85;
			const l = Math.hypot(nx, ny, nz) || 1;
			nrm.push(nx / l, ny / l, nz / l);
			uv.push(uu, vv);
		}
		idx.push(base, base + 1, base + 2, base + 2, base + 1, base + 3);
	}
	const g = new THREE.BufferGeometry();
	g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(pos), 3));
	g.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(nrm), 3));
	g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(uv), 2));
	g.setIndex(idx);
	g.computeBoundingSphere();
	return g;
}
function buildFlowerGeometry(rect) {
	const u0 = rect[0], v0 = rect[1], u1 = rect[2], v1 = rect[3];
	const pos = [], nrm = [], uv = [], idx = [];
	for (let p = 0; p < 3; p++) {
		const a = (p * Math.PI) / 3;
		const ca = Math.cos(a), sa = Math.sin(a);
		const base = p * 4;
		const corners = [[-0.5, 0.5, u0, v1], [0.5, 0.5, u1, v1], [-0.5, -0.5, u0, v0], [0.5, -0.5, u1, v0]];
		for (const [px, py, uu, vv] of corners) {
			const x = ca * px, z = sa * px;
			pos.push(x, py, z);
			const nx = ca * px * 0.7, ny = 0.75, nz = sa * px * 0.7;
			const l = Math.hypot(nx, ny, nz) || 1;
			nrm.push(nx / l, ny / l, nz / l);
			uv.push(uu, vv);
		}
		idx.push(base, base + 1, base + 2, base + 2, base + 1, base + 3);
	}
	const g = new THREE.BufferGeometry();
	g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(pos), 3));
	g.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(nrm), 3));
	g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(uv), 2));
	g.setIndex(idx);
	g.computeBoundingSphere();
	return g;
}
function initNearDetail(scene, leavesTex) {
	const makeTreeMat = (base, name) => {
		const m = new THREE.MeshStandardMaterial({ name, map: leavesTex, vertexColors: true, alphaTest: 0.30, side: THREE.DoubleSide, roughness: 0.82, metalness: 0.0 });
		m.userData.fadeBase = { value: base };
		patchNearMaterial(m, { sway: true });
		return m;
	};
	const richMat = makeTreeMat(NEAR_LOD.T_RICH, "near:rich");
	const midMat = makeTreeMat(NEAR_LOD.T_MID, "near:mid");
	const pools = {};
	const counts = {};
	for (const [name, cap] of Object.entries(NEAR_PROTO_CAPS)) {
		const geo = state.prototypes[name];
		if (!geo) continue;
		const mat = name.endsWith(":rich") ? richMat : midMat;
		const im = new THREE.InstancedMesh(geo, mat, cap);
		im.name = "near-tree:" + name; im.count = 0; im.frustumCulled = false; im.castShadow = true; im.receiveShadow = false; im.renderOrder = 2;
		im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
		im.setColorAt(0, new THREE.Color(1, 1, 1)); im.instanceColor.setUsage(THREE.DynamicDrawUsage);
		im.visible = true; scene.add(im);
		pools[name] = im; counts[name] = 0;
	}
	// near leafy crown/understory cards on real retained trees (existing leaves atlas, inside real crown radius)
	const cardMat = new THREE.MeshStandardMaterial({ name: "near:foliage-cards", map: leavesTex, alphaTest: 0.32, side: THREE.DoubleSide, roughness: 0.82, metalness: 0.0 });
	cardMat.userData.fadeBase = { value: NEAR_LOD.T_CARD };
	patchNearMaterial(cardMat, { card: true });
	const cardRects = { broadA: [0.015, 0.255, 0.238, 0.495], broadB: [0.512, 0.255, 0.742, 0.495], palm: [0.012, 0.755, 0.242, 0.992] };
	const cards = {};
	for (const [name, cap] of Object.entries(CARD_CAPS)) {
		const im = new THREE.InstancedMesh(buildCardGeometry(cardRects[name]), cardMat, cap);
		im.name = "near-cards:" + name; im.count = 0; im.frustumCulled = false; im.castShadow = true; im.receiveShadow = false; im.renderOrder = 2;
		im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
		im.setColorAt(0, new THREE.Color(1, 1, 1)); im.instanceColor.setUsage(THREE.DynamicDrawUsage);
		scene.add(im); cards[name] = im;
	}
	const flowerRects = [[0.012, 0.012, 0.242, 0.242], [0.258, 0.012, 0.488, 0.242], [0.508, 0.012, 0.738, 0.242]];
	const flowerMats = flowerRects.map((_, i) => {
		const m = new THREE.MeshStandardMaterial({ name: "near:flowers-" + i, map: leavesTex, alphaTest: 0.36, side: THREE.DoubleSide, roughness: 0.82, metalness: 0.0 });
		m.userData.fadeBase = { value: NEAR_LOD.T_FLOWER };
		patchNearMaterial(m);
		return m;
	});
	const flowers = flowerRects.map((r, i) => {
		const im = new THREE.InstancedMesh(buildFlowerGeometry(r), flowerMats[i], 96);
		im.name = "near-flowers:" + i; im.count = 0; im.frustumCulled = false; im.castShadow = false; im.receiveShadow = false; im.renderOrder = 3;
		im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
		im.setColorAt(0, new THREE.Color(1, 1, 1)); im.instanceColor.setUsage(THREE.DynamicDrawUsage);
		scene.add(im); return im;
	});
	return {
		richMat, midMat, cardMat, pools, cards, flowers, flowerMats, counts: { rich: 0, mid: 0, cards: 0, flowers: 0 },
		last: null, hidden: new Set(), updates: 0, lastMs: 0, maxMs: 0,
	};
}
const _nearV = new THREE.Vector3(), _nearS = new THREE.Vector3(), _nearQ = new THREE.Quaternion(), _nearE = new THREE.Euler(), _nearM = new THREE.Matrix4(), _nearCol = new THREE.Color();
function updateNearDetail(force) {
	const nd = state.near;
	if (!nd || !state.pose || !state.sectionStates || !state.view || !state.nearUniforms) return;
	const p = state.pose;
	const moving = !!(state.transition || state.flight || state.inertia || state.assembly.active);
	const last = nd.last;
	const ver = state.crownVersion || 0;
	const moveThr = moving ? Math.max(2.5, p.y * 0.006) : Math.max(6, p.y * 0.018);
	// ATLAS-PERF-R3: dense-tree near detail is throttled while the opening camera is in motion;
	// distance/altitude culling above still applies and holds/rest update at full cadence.
	if (!force && state.openingHold && state.openingHold.active && (state.openingHold.motion || state.openingHold.quiescing)) {
		if (state.openingSlowFrame || ((((state.openingMotionFrameIndex | 0) + 1) & 15) !== 11)) return;
	}
	const altLog = last ? Math.abs(Math.log(p.y / last.alt)) : 1;
	const moved = last ? Math.hypot(p.x - last.x, p.z - last.z) : 1e9;
	if (!force && last && last.ver === ver && moved < moveThr && altLog < (moving ? 0.006 : 0.02)) return;
	const t0 = now();
	nd.last = { ver, x: p.x, z: p.z, alt: p.y };
	const camX = p.x, camY = p.y, camZ = p.z;
	const T_RICH = NEAR_LOD.T_RICH, T_MID = NEAR_LOD.T_MID, T_FLOWER = NEAR_LOD.T_FLOWER;
	const richCands = [], midCands = [], cardCands = [];
	const Rg = Math.max(170, Math.min(560, p.y * 3.7));
	const Rg2 = Rg * Rg;
	for (const sec of state.sectionStates.values()) {
		const d = sec.dense;
		if (!d || d.count === 0 || !sec.group) continue;
		const [x0, z0] = sec.meta.bounds;
		const nx = Math.max(x0, Math.min(camX, x0 + 1600)), nz = Math.max(z0, Math.min(camZ, z0 + 1600));
		const rr = Rg + 25;
		if ((nx - camX) * (nx - camX) + (nz - camZ) * (nz - camZ) > rr * rr) continue;
		const ax = d.x, az = d.z, ah = d.h, ad = d.d, af = d.flags;
		for (let i = 0; i < d.count; i++) {
			const wx = x0 + ax[i] * 0.1 - camX, wz = z0 + az[i] * 0.1 - camZ;
			const hd2 = wx * wx + wz * wz;
			if (hd2 > Rg2) continue;
			const crown = ad[i] * 0.1;
			const dist = Math.sqrt(hd2 + camY * camY);
			const px = crown / (dist * 0.84805);
			if (px < T_MID * 0.78) continue;
			const protoIdx = af[i] & 15;
			if (protoIdx >= 10) continue;
			const tierRich = protoIdx < 6;
			const T = tierRich ? T_RICH : T_MID;
			if (px < T * 0.78) continue;
			const wxw = x0 + ax[i] * 0.1, wzw = z0 + az[i] * 0.1;
			/* CANOPY-LAYER:near-tree */
			if (state.canopyLayer && typeof state.canopyLayer.nativeHiddenAt === "function" && state.canopyLayer.nativeHiddenAt(wxw, wzw)) continue;
			const qxi = Math.round(wxw * 10), qzi = Math.round(wzw * 10);
			if (px >= T_MID * 0.78) {
				const item = {
					x: wxw, z: wzw, h: ah[i] * 0.1, d: crown, px, protoIdx, proto: DENSE_PROTO_NAMES[protoIdx],
					qx: qxi, qz: qzi,
				};
				(tierRich ? richCands : midCands).push(item);
			}
			if (px >= NEAR_LOD.T_CARD * 0.78) {
				const palmish = (protoIdx <= 2) || protoIdx === 6 || protoIdx === 7 || protoIdx === 10;
				const hh = hash32(`t-${qxi}-${qzi}|card`) / 4294967296;
				cardCands.push({ x: wxw, z: wzw, h: ah[i] * 0.1, d: crown, px, qx: qxi, qz: qzi, palmish, hh });
			}
		}
	}
	const pick = (cands, T, cap) => {
		if (!cands.length) return { list: [], base: T };
		cands.sort((a, b) => b.px - a.px || (a.qx - b.qx) || (a.qz - b.qz));
		let base = T;
		if (cands.length > cap) base = Math.max(T, cands[cap - 1].px);
		const list = [];
		for (const c of cands) { if (c.px >= base * 0.78) list.push(c); else break; }
		return { list, base };
	};
	const rPick = pick(richCands, T_RICH, NEAR_LOD.CAP_RICH);
	const mPick = pick(midCands, T_MID, NEAR_LOD.CAP_MID);
	nd.richMat.userData.fadeBase.value = rPick.base;
	nd.midMat.userData.fadeBase.value = mPick.base;
	for (const name in nd.pools) nd.counts[name] = 0;
	const toHide = new Set();
	const addList = (list, base) => {
		let added = 0;
		for (const c of list) {
			const im = nd.pools[c.proto];
			if (!im) continue;
			const n = nd.counts[c.proto] || 0;
			if (n >= im.instanceMatrix.count) continue;
			const ident = treeIdentity({ id: `t-${c.qx}-${c.qz}` });
			_nearV.set(c.x, 0, c.z);
			_nearE.set(0, ident.yaw, 0); _nearQ.setFromEuler(_nearE);
			_nearS.set(c.d, c.h, c.d);
			_nearM.compose(_nearV, _nearQ, _nearS);
			im.setMatrixAt(n, _nearM);
			_nearCol.setRGB(ident.tint[0], ident.tint[1], ident.tint[2]);
			im.setColorAt(n, _nearCol);
			nd.counts[c.proto] = n + 1; added++;
			const fade = Math.max(0, Math.min(1, (c.px - base * 0.80) / (base * 0.30)));
			if (fade >= 0.985) toHide.add(`${c.qx}|${c.qz}`);
		}
		return added;
	};
	nd.counts.rich = addList(rPick.list, rPick.base);
	nd.counts.mid = addList(mPick.list, mPick.base);
	// near leafy crown/understory cards from dense real trees (all tiers in the near view)
	for (const name in nd.cards) nd.counts["card_" + name] = 0;
	cardCands.sort((a, b) => b.px - a.px || (a.qx - b.qx) || (a.qz - b.qz));
	let cardBase = NEAR_LOD.T_CARD;
	if (cardCands.length > NEAR_LOD.CAP_CARD) cardBase = Math.max(NEAR_LOD.T_CARD, cardCands[NEAR_LOD.CAP_CARD - 1].px);
	nd.cardMat.userData.fadeBase.value = cardBase;
	let cardTotal = 0;
	for (const c of cardCands) {
		if (c.px < cardBase * 0.78) break;
		const name = c.palmish ? "palm" : (c.hh < 0.32 ? "broadB" : "broadA");
		const im = nd.cards[name];
		const addOne = (ox, oz, y, w, hh, yaw, cr, cg, cb) => {
			const n = nd.counts["card_" + name] || 0;
			if (n >= im.instanceMatrix.count) return;
			_nearV.set(c.x + ox, y, c.z + oz);
			_nearE.set(0, yaw, 0); _nearQ.setFromEuler(_nearE);
			_nearS.set(w, hh, w);
			_nearM.compose(_nearV, _nearQ, _nearS);
			im.setMatrixAt(n, _nearM);
			_nearCol.setRGB(cr, cg, cb); im.setColorAt(n, _nearCol);
			nd.counts["card_" + name] = n + 1; cardTotal++;
		};
		const h1 = (c.hh * 7.3) % 1, h2 = (c.hh * 3.7) % 1;
		const cr = 0.78 + 0.22 * h1, cg = 0.92 + 0.14 * h2, cb = 0.68 + 0.18 * h1;
		if (c.palmish) {
			const yaw = h1 * Math.PI * 2;
			addOne(0, 0, Math.max(2.4, c.h * 0.78), c.d * 0.96, c.d * 0.74, yaw, cr, cg, cb);
			if (cardTotal % 3 === 0) addOne(Math.cos(yaw + 1.1) * c.d * 0.14, Math.sin(yaw + 1.1) * c.d * 0.14, Math.max(2.0, c.h * 0.60), c.d * 0.66, c.d * 0.52, yaw + 1.2, cr * 0.92, cg, cb * 0.92);
		} else {
			const yaw = h1 * Math.PI * 2;
			addOne(0, 0, Math.max(2.2, c.h * 0.64), c.d * 0.94, c.d * 0.82, yaw, cr, cg, cb);
			const ox = Math.cos(yaw + 1.4) * c.d * 0.20, oz = Math.sin(yaw + 1.4) * c.d * 0.20;
			addOne(ox, oz, Math.max(1.7, c.h * 0.50), c.d * 0.70, c.d * 0.62, yaw + 0.9, cr * 0.90, cg * 0.97, cb * 0.92);
		}
	}
	for (const name in nd.cards) {
		const im = nd.cards[name], cnt = nd.counts["card_" + name] || 0;
		im.count = cnt;
		if (cnt > 0) { im.instanceMatrix.needsUpdate = true; im.instanceColor.needsUpdate = true; }
	}
	nd.counts.cards = cardTotal;
	// flowering accents on a deterministic minority of real trees near the camera
	const flowerCands = [[], [], []];
	const Rf = Math.max(120, Math.min(340, p.y * 2.6));
	const Rf2 = Rf * Rf;
	for (const sec of state.sectionStates.values()) {
		const d = sec.dense;
		if (!d || d.count === 0 || !sec.group) continue;
		const [x0, z0] = sec.meta.bounds;
		const nx = Math.max(x0, Math.min(camX, x0 + 1600)), nz = Math.max(z0, Math.min(camZ, z0 + 1600));
		const rr = Rf + 25;
		if ((nx - camX) * (nx - camX) + (nz - camZ) * (nz - camZ) > rr * rr) continue;
		const ax = d.x, az = d.z, ad = d.d, ah = d.h;
		for (let i = 0; i < d.count; i++) {
			const lx = ax[i] * 0.1, lz = az[i] * 0.1;
			const wx = x0 + lx - camX, wz = z0 + lz - camZ;
			const hd2 = wx * wx + wz * wz;
			if (hd2 > Rf2) continue;
			const crown = ad[i] * 0.1;
			const dist = Math.sqrt(hd2 + camY * camY);
			const px = crown / (dist * 0.84805);
			if (px < T_FLOWER * 0.78) continue;
			/* CANOPY-LAYER:near-flower */
			if (state.canopyLayer && typeof state.canopyLayer.nativeHiddenAt === "function" && state.canopyLayer.nativeHiddenAt(x0 + lx, z0 + lz)) continue;
			const qx = Math.round((x0 + lx) * 10), qz = Math.round((z0 + lz) * 10);
			const key = `t-${qx}-${qz}`;
			if (hash32(key + "|bloom") / 4294967296 > 0.085) continue;
			const v = hash32(key + "|bloom-type") % 3;
			flowerCands[v].push({ x: x0 + lx, z: z0 + lz, h: ah[i] * 0.1, d: crown, px, key });
		}
	}
	nd.counts.flowers = 0;
	for (let v = 0; v < 3; v++) {
		const im = nd.flowers[v];
		let cands = flowerCands[v];
		cands.sort((a, b) => b.px - a.px || (a.key < b.key ? -1 : 1));
		let base = T_FLOWER;
		if (cands.length > NEAR_LOD.CAP_FLOWER) base = Math.max(T_FLOWER, cands[NEAR_LOD.CAP_FLOWER - 1].px);
		nd.flowerMats[v].userData.fadeBase.value = base;
		let n = 0;
		for (const c of cands) {
			if (c.px < base * 0.78) break;
			if (n >= im.instanceMatrix.count) break;
			const hsh = hash32(c.key + "|bloom-pos") / 4294967296;
			const hsh2 = hash32(c.key + "|bloom-pos2") / 4294967296;
			const ang = hsh * Math.PI * 2;
			const off = c.d * (0.10 + 0.22 * hsh2);
			_nearV.set(c.x + Math.cos(ang) * off, c.h * (0.50 + 0.30 * hsh), c.z + Math.sin(ang) * off);
			_nearE.set(0, ang * 1.7, 0); _nearQ.setFromEuler(_nearE);
			const s = Math.max(1.5, Math.min(3.0, c.d * 0.38 + 0.7));
			_nearS.set(s, s, s);
			_nearM.compose(_nearV, _nearQ, _nearS);
			im.setMatrixAt(n, _nearM);
			_nearCol.setRGB(1.0, 0.97, 0.93);
			im.setColorAt(n, _nearCol);
			n++;
		}
		im.count = n; nd.counts.flowers += n;
		if (n > 0) { im.instanceMatrix.needsUpdate = true; im.instanceColor.needsUpdate = true; }
	}
	for (const name in nd.pools) {
		const im = nd.pools[name], cnt = nd.counts[name] || 0;
		im.count = cnt;
		if (cnt > 0) { im.instanceMatrix.needsUpdate = true; im.instanceColor.needsUpdate = true; }
	}
	// hide baked far selected duplicates while their near V2 detail is fully visible; restore otherwise
	const bakedMap = state.bakedTrees;
	if (bakedMap) {
		for (const key of nd.hidden) {
			if (toHide.has(key)) continue;
			const e = bakedMap.get(key);
			if (e && e.orig) {
				e.im.instanceMatrix.array.set(e.orig, e.idx * 16);
				e.im.instanceMatrix.needsUpdate = true;
				e.orig = null;
			}
		}
		for (const key of toHide) {
			if (nd.hidden.has(key)) continue;
			const e = bakedMap.get(key);
			if (!e) continue;
			const arr = e.im.instanceMatrix.array;
			const off = e.idx * 16;
			e.orig = arr.slice(off, off + 16);
			for (let k = 0; k < 16; k++) arr[off + k] = 0;
			e.im.instanceMatrix.needsUpdate = true;
		}
	}
	nd.hidden = toHide;
	nd.updates++;
	const ms = now() - t0;
	nd.lastMs = Math.round(ms * 100) / 100;
	nd.maxMs = Math.max(nd.maxMs, nd.lastMs);
}

function updateForestLod() {
	const chunks = state.forestChunks;
	if (!chunks || !chunks.length || !state.pose || !state.forestStats) return;
	const p = state.pose;
	// ATLAS-PERF-R3: forest LOD swaps are throttled during opening motion.
	if (state.openingHold && state.openingHold.active && (state.openingHold.motion || state.openingHold.quiescing)) { if (state.openingSlowFrame || ((((state.openingMotionFrameIndex | 0) + 1) & 15) !== 13)) return; }
	const thr = Math.max(FOREST_LOD.MIN_M, Math.min(FOREST_LOD.MAX_M, p.y * FOREST_LOD.ALT_K));
	const lo = thr * (1 - FOREST_LOD.HYST), hi = thr * (1 + FOREST_LOD.HYST);
	let changed = 0;
	for (let i = 0; i < chunks.length; i++) {
		const ch = chunks[i], b = ch.box;
		const dx = p.x < b[0] ? b[0] - p.x : p.x > b[1] ? p.x - b[1] : 0;
		const dz = p.z < b[2] ? b[2] - p.z : p.z > b[3] ? p.z - b[3] : 0;
		const dy = p.y > b[4] ? p.y - b[4] : 0;
		const want = ch.detail ? Math.sqrt(dx * dx + dz * dz + dy * dy) < hi : Math.sqrt(dx * dx + dz * dz + dy * dy) < lo;
		if (want === ch.detail) continue;
		ch.detail = want;
		ch.mesh.geometry = want ? ch.geoD : ch.geoC;
		const delta = ch.cnt * (ch.trisD - ch.trisC);
		state.forestStats.trianglesActive += want ? delta : -delta;
		state.forestStats.detailedChunks += want ? 1 : -1;
		state.forestStats.lodSwaps++;
		changed++;
	}
	if (changed) state.shadowDirty = true;
}
// ------------------------------------------------------------------ P2 ambient life (boat + colectivo) and shared clock loop
function ensureSkyCloudTexture() {
	const w = state.world;
	if (!w.effects.atmosphere || w.skyLoaded || w.skyLoading) return;
	w.skyLoading = true;
	const phone = state.profile === "phone";
	const file = phone ? "sky-cloud-density-1024x256.webp" : "sky-cloud-density-2048x512.webp";
	const bytes = phone ? 96186 : 263522;
	state.metrics.skyCloudRequests = (state.metrics.skyCloudRequests || 0) + 1;
	new THREE.TextureLoader().load(`${ASSET_BASE}assets/sky/${file}`, (tex) => {
		w.skyLoading = false;
		if (!w.effects.atmosphere) { try { tex.dispose(); } catch (_) {} return; }
		tex.colorSpace = THREE.NoColorSpace; tex.flipY = true; tex.wrapS = THREE.RepeatWrapping; tex.wrapT = THREE.ClampToEdgeWrapping;
		tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter; tex.generateMipmaps = true;
		tex.anisotropy = phone ? 2 : 4; tex.needsUpdate = true;
		state.textures.skyCloud = tex; w.skyLoaded = true; w.skyFailed = false;
		WORLD_U.uSkyTex.value = tex; WORLD_U.uSkyTexReady.value = 1;
		state.metrics.skyCloudLoaded = (state.metrics.skyCloudLoaded || 0) + 1;
		state.metrics.bytesWorldSky = bytes;
		ev("skycloud-loaded", { bytes, file, ms: Math.round(now()) });
		requestRender();
	}, undefined, (err) => {
		w.skyLoading = false; w.skyLoaded = false; w.skyFailed = true;
		ev("skycloud-failed", { error: String((err && err.message) || err) });
	});
}
function makeBoatMesh() {
	const g = new THREE.Group(); g.name = "ambient:boat";
	const hullMat = new THREE.MeshStandardMaterial({ color: 0xe9f1ee, roughness: 0.62, metalness: 0.0 });
	const trimMat = new THREE.MeshStandardMaterial({ color: 0x1d8b93, roughness: 0.7, metalness: 0.0 });
	const darkMat = new THREE.MeshStandardMaterial({ color: 0x16313a, roughness: 0.7, metalness: 0.0 });
	const wakeMat = new THREE.MeshBasicMaterial({ color: 0xeaf7f4, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide });
	const hull = new THREE.Mesh(new THREE.BoxGeometry(7.4, 0.85, 2.25), hullMat); hull.position.set(0, 0.55, 0); g.add(hull);
	const bow = new THREE.Mesh(new THREE.ConeGeometry(1.12, 2.6, 4, 1), hullMat); bow.rotation.z = -Math.PI / 2; bow.rotation.y = Math.PI / 4; bow.scale.set(1, 1, 0.72); bow.position.set(4.9, 0.55, 0); g.add(bow);
	const stripe = new THREE.Mesh(new THREE.BoxGeometry(7.42, 0.20, 2.28), trimMat); stripe.position.set(0, 0.82, 0); g.add(stripe);
	const cabin = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.78, 1.75), hullMat); cabin.position.set(-0.8, 1.36, 0); g.add(cabin);
	const windshield = new THREE.Mesh(new THREE.BoxGeometry(0.10, 0.44, 1.45), darkMat); windshield.position.set(0.55, 1.45, 0); g.add(windshield);
	const roof = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.12, 1.55), trimMat); roof.position.set(-0.9, 1.80, 0); g.add(roof);
	const wake = new THREE.Mesh(new THREE.PlaneGeometry(11.0, 2.2), wakeMat); wake.rotation.x = -Math.PI / 2; wake.position.set(-8.2, -0.06, 0); g.add(wake);
	g.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.receiveShadow = false; o.frustumCulled = false; } });
	g.userData = { wakeMat };
	return g;
}
function makeColectivoMesh() {
	const g = new THREE.Group(); g.name = "ambient:colectivo";
	const bodyMat = new THREE.MeshStandardMaterial({ color: 0xe8e4d8, roughness: 0.78, metalness: 0.0 });
	const stripeMat = new THREE.MeshStandardMaterial({ color: 0x1f8a91, roughness: 0.78, metalness: 0.0 });
	const glassMat = new THREE.MeshStandardMaterial({ color: 0x1a2a31, roughness: 0.4, metalness: 0.0 });
	const darkMat = new THREE.MeshStandardMaterial({ color: 0x1b1b1a, roughness: 0.9, metalness: 0.0 });
	const body = new THREE.Mesh(new THREE.BoxGeometry(7.2, 2.15, 2.45), bodyMat); body.position.set(0, 1.45, 0); g.add(body);
	const stripe = new THREE.Mesh(new THREE.BoxGeometry(7.24, 0.42, 2.48), stripeMat); stripe.position.set(0, 0.96, 0); g.add(stripe);
	const windowsSideL = new THREE.Mesh(new THREE.BoxGeometry(5.4, 0.66, 0.06), glassMat); windowsSideL.position.set(-0.3, 1.88, 1.24); g.add(windowsSideL);
	const windowsSideR = windowsSideL.clone(); windowsSideR.position.z = -1.24; g.add(windowsSideR);
	const windshield = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.68, 1.9), glassMat); windshield.position.set(3.61, 1.86, 0); g.add(windshield);
	const roof = new THREE.Mesh(new THREE.BoxGeometry(5.8, 0.12, 2.1), bodyMat); roof.position.set(-0.2, 2.58, 0); g.add(roof);
	for (const [x, z] of [[-2.3, 1.18], [-2.3, -1.18], [2.25, 1.18], [2.25, -1.18]]) {
		const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.26, 8), darkMat);
		wheel.rotation.x = Math.PI / 2; wheel.position.set(x, 0.44, z); g.add(wheel);
	}
	g.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.receiveShadow = false; o.frustumCulled = false; } });
	return g;
}
async function createAmbientLife(scene) {
	const w = state.world;
	// P2B/P2C: delivered layers own land traffic (cars/colectivos/scooters), marine (boats/wakes/birds),
	// streetlights and rooftop life. Legacy single boat/colectivo remain only as a bay fallback.
	w.life = { boat: null, colectivo: null };
	try {
		// land traffic: cars, colectivos, scooters, moving head/tail lights
		if (!state.layers.land) {
			try {
				const land = createLandTrafficLayer({ THREE, scene, traffic: state.liveTraffic !== undefined ? state.liveTraffic : (env && env.traffic ? env.traffic : null) });
				if (land) { state.layers.land = land; ev("layer-ready", { layer: "land-traffic", ...land.stats() }); }
			} catch (err) { ev("layer-error", { layer: "land-traffic", error: String((err && err.message) || err) }); }
		}
		await smoothBootYield("ambient-land");
		// marine life: boats, wakes, birds (replaces legacy single boat)
		if (!state.layers.marine) {
			try {
				const marine = createMarineLifeLayer({ THREE, scene });
				if (marine) {
					state.layers.marine = marine;
					const wakeGroup = scene.getObjectByName("marine-life:wakes");
					if (wakeGroup) marine.wakeGroup = wakeGroup;
					ev("layer-ready", { layer: "marine-life", ...marine.stats() });
				}
			} catch (err) { ev("layer-error", { layer: "marine-life", error: String((err && err.message) || err) }); }
		}
		await smoothBootYield("ambient-marine");
		// streetlight network: warm pools, halos, junction emphasis
		if (!state.layers.cityLights) {
			try {
				const lights = createCityLightsLayer({ THREE, scene });
				if (lights) { state.layers.cityLights = lights; ev("layer-ready", { layer: "city-lights", ...lights.stats() }); }
			} catch (err) { ev("layer-error", { layer: "city-lights", error: String((err && err.message) || err) }); }
		}
		await smoothBootYield("ambient-lights");
		// rooflife: pool glints + shade-sail/hammock cloth on the existing roof kit
		// (must bind roofKit BEFORE the first attachBatch on boot/restore)
		if (state.layers.roofLife) { try { state.layers.roofLife.dispose(); } catch (_) {} state.layers.roofLife = null; }
		try {
			const roofLife = createRoofLifeLayer({ THREE, scene, roofKit: state.roofKit });
			if (roofLife) { state.layers.roofLife = roofLife; ev("layer-ready", { layer: "rooflife", ...roofLife.stats() }); }
		} catch (err) { ev("layer-error", { layer: "rooflife", error: String((err && err.message) || err) }); }
		// legacy single boat only as a fallback when the marine layer could not be created
		if (!state.layers.marine) {
			const boat = makeBoatMesh();
			boat.visible = false;
			scene.add(boat);
			w.life.boat = { kind: "boat", group: boat, route: AMBIENT_ROUTES.boat, baseY: 0.50, phase: 240, maxDist: 5600, maxAlt: 2600, visual: 1.0, status: { visible: false, reason: "init" } };
		}
		state.ambientLifeTris = { boat: 0, colectivo: 0 };
	} catch (err) {
		ev("ambient-life-create-error", { error: String((err && err.message) || err) });
	}
}
// Local Tulum decimal hour from the shared clock (works for fixed presets, live and ?advance=1).
function localHourAt(clock) {
	if (!clock || !Number.isFinite(clock.utcMs)) return 12;
	const d = new Date(clock.utcMs + TULUM.utcOffsetMinutes * 60000);
	return d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600;
}
// Effective per-layer flags: new keys plus legacy boat/colectivo AND-gates.
const _layerFx = {};
function effectiveLayerEffects(fx) {
	// Shared power/lifecycle gate: powered-off, save-data, failed/lost WebGL or not-ready hide
	// the new motion layers; reduced motion keeps the settled t=0 composition (frozen), except
	// marine-life which per its contract hides birds/boats under reduced motion like the old boat.
	const ok = state.ready && !state.power.lowPower && !state.power.saveData && !state.failedWebgl && !state.contextLost;
	const marineMotion = ok && !REDUCED_MOTION && !state.hidden;
	_layerFx.water = !!fx.water; _layerFx.glints = !!fx.glints; _layerFx.atmosphere = !!fx.atmosphere; _layerFx.daynight = !!fx.daynight; _layerFx.windows = !!fx.windows;
	_layerFx.traffic = !!fx.traffic && ok;
	_layerFx.colectivo = !!(fx.traffic && fx.colectivo && ok);
	_layerFx.boats = !!(fx.boats && fx.boat && marineMotion);
	_layerFx.boat = _layerFx.boats;
	_layerFx.wakes = !!fx.wakes;
	_layerFx.birds = !!(fx.birds && marineMotion);
	_layerFx.streetlights = !!fx.streetlights;
	_layerFx.rooflife = !!fx.rooflife;
	_layerFx.ambient = !!fx.ambient; _layerFx.cloudshade = !!fx.cloudshade; _layerFx.wind = !!fx.wind; _layerFx.surf = !!fx.surf;
	{
		const _peopleOn = fx.people === undefined ? true : !!fx.people;
		_layerFx.people = _peopleOn && ok && !state.hidden;
		_layerFx.coastBoats = !!(fx.boats !== false && fx.boat !== false) && ok && !state.hidden;
	}
	return _layerFx;
}
// P2B integration: update every registered world layer from the one shared clock.
function updateWorldLayers(t, night) {
	const w = state.world, v = state.view;
	const layers = state.layers;
	if (!layers) return;
	const fx = effectiveLayerEffects(w.effects);
	const hour = localHourAt(w.clock);
	const __openingMotionLayer = !!(state.openingHold && state.openingHold.active && (state.openingHold.motion || state.openingHold.quiescing));
	const args = { time: t, hour, night, camera: v ? v.camera : null, effects: fx, openingMotion: __openingMotionLayer, openingSlow: !!state.openingSlowFrame, openingFrame: state.openingMotionFrameIndex | 0 };
	for (const key of ["land", "marine", "cityLights", "roofLife", "vehicles", "people", "coast"]) {
		const layer = layers[key];
		if (layer && typeof layer.update === "function") {
			try {
				layer.update(args);
				// independent wakes switch: hide marine wake trails without hiding boats
				if (key === "marine" && layer.wakeGroup) layer.wakeGroup.visible = fx.boats && fx.wakes && layer.wakeGroup.children.length > 0;
			} catch (err) {
				if (!layer._errLogged) { layer._errLogged = true; ev("layer-update-error", { layer: key, error: String((err && err.message) || err) }); }
			}
		}
	}
}
function sectorGroupVisibleAt(x, z) {
	if (!state.sectionStates || !state.sectionStates.size) return false;
	for (const sec of state.sectionStates.values()) {
		const b = sec.meta && sec.meta.bounds;
		if (!b) continue;
		if (x >= b[0] && x <= b[2] && z >= b[1] && z <= b[3]) return !!(sec.group && sec.group.visible);
	}
	return false;
}
const _lifeVec = new THREE.Vector3();
function updateAmbientLife() {
	const w = state.world, v = state.view;
	if (!v || !w.life) return;
	const fx = w.effects;
	const L = w.light;
	const phase = L ? L.phase : { night: 0, day: 1, sunset: 0 };
	const night = phase.night || 0;
	const t = effectiveAmbientTime();
	const cam = v.camera;
	const rect = v.canvas;
	// P2B layers (land traffic now; marine/city-lights/roof-life as delivered) share this clock
	updateWorldLayers(t, night);
	for (const life of Object.values(w.life)) {
		if (!life) continue;
		const fxOn = life.kind === "boat" ? !!(fx.boat && fx.boats) : !!(fx.traffic && fx.colectivo);
		let allowed = fxOn && !REDUCED_MOTION && !state.power.lowPower && !state.power.saveData && !state.failedWebgl && !state.hidden;
		if (allowed && night > 0.86) allowed = false;
		const distAlong = life.phase + life.route.speedMps * t;
		const pt = sampleAmbientRoute(life.route, distAlong);
		const y = life.baseY + (life.kind === "boat" ? Math.sin(t * 1.45 + 0.7) * 0.045 : 0);
		life.group.position.set(pt.x, y, pt.z);
		life.group.rotation.y = pt.headingRad;
		if (life.kind === "boat") {
			life.group.rotation.z = Math.sin(t * 1.1) * 0.022;
			const wm = life.group.userData && life.group.userData.wakeMat;
			if (wm) wm.opacity = 0.22 + 0.10 * (0.5 + 0.5 * Math.sin(t * 1.7));
		}
		let visible = false, reason = "ok";
		if (!fxOn) reason = "effect-off";
		else if (REDUCED_MOTION) reason = "reduced-motion";
		else if (state.power.lowPower) reason = "low-power";
		else if (state.power.saveData) reason = "save-data";
		else if (state.failedWebgl) reason = "failed-webgl";
		else if (state.hidden) reason = "hidden";
		else if (night > 0.86) reason = "night-settled";
		else if (!state.ready) reason = "not-ready";
		else {
			const alt = state.pose.y;
			const dist = Math.hypot(pt.x - state.pose.x, pt.z - state.pose.z);
			if (alt > life.maxAlt) reason = "altitude-gate";
			else if (dist > life.maxDist) reason = "distance-gate";
			else if (life.kind === "colectivo" && !sectorGroupVisibleAt(pt.x, pt.z)) reason = "sector-not-visible";
			else {
				_lifeVec.set(pt.x, y + 1.2, pt.z).project(cam);
				if (_lifeVec.z < -1 || _lifeVec.z > 1) reason = "behind-camera";
				else if (_lifeVec.x < -0.97 || _lifeVec.x > 0.97 || _lifeVec.y < -0.97 || _lifeVec.y > 0.97) reason = "frustum-gate";
				else {
					// avoid a vehicle under the opaque dashboard sheet on phone by requiring it above the sheet
					const r = rect.getBoundingClientRect();
					const sy = (-_lifeVec.y * 0.5 + 0.5) * r.height;
					const dash = state.profile === "phone" && !HUD_OFF ? $("#dashboard") : null;
					const dashRect = dash ? dash.getBoundingClientRect() : null;
					const dashShown = !!(dashRect && dashRect.height > 0 && getComputedStyle(dash).display !== "none");
					const dashTop = dashShown ? dashRect.top : r.height + 999;
					if (sy > dashTop - 20) reason = "ui-gate";
					else { visible = true; reason = "visible"; }
				}
			}
		}
		life.status = { visible, reason, x: Math.round(pt.x * 10) / 10, z: Math.round(pt.z * 10) / 10, headingDeg: Math.round(pt.headingDeg * 10) / 10, distanceAlong: Math.round(pt.distanceAlong * 10) / 10, routeId: life.route.id, night };
		if (life.group.visible !== visible) life.group.visible = visible;
	}
}
function updateReviewPanel() {
	const el = $("#reviewPanel");
	if (!el || el.hidden) return;
	const w = state.world;
	if (!w.light) return;
	const st = $("#rpStatus");
	if (st) {
		const L = w.light;
		const amb = state.ambient.running ? `ambient ${AMBIENT_FPS_CAP} fps cap` : `ambient paused (${state.ambient.pausedReason})`;
		st.textContent = `${w.clock.label} · sun ${L.cel.sun.azimuth.toFixed(0)}°/${L.cel.sun.elevation.toFixed(0)}° · ${L.source} · ${w.phaseLabel || ""} · ${amb} · frames ${state.metrics.ambientFrames}`;
		if (w.conditions && w.conditions.applied) st.textContent += " · weather " + w.conditions.observedAt + " · " + ATLAS_CONDITIONS_ATTRIBUTION;
	}
	for (const b of el.querySelectorAll("[data-clock]")) b.setAttribute("aria-pressed", w.clock.mode === "live" ? String(b.dataset.clock === "live") : String(w.clock.preset === b.dataset.clock));
	for (const c of el.querySelectorAll("[data-fx]")) c.checked = !!w.effects[c.dataset.fx];
}
function buildReviewPanel() {
	if (!REVIEW_PANEL) return;
	const el = $("#reviewPanel");
	if (!el) return;
	el.hidden = false;
	el.innerHTML = `<div class="rp-title">P2 review · shared Tulum clock</div>
		<div class="rp-row" role="group" aria-label="Clock preset">
			<button type="button" data-clock="day">Day</button><button type="button" data-clock="sunset">Sunset</button><button type="button" data-clock="night">Night</button><button type="button" data-clock="live">Live</button>
		</div>
		<div class="rp-status" id="rpStatus">…</div>
		<div class="rp-grid">${EFFECT_KEYS.map((k) => `<label><input type="checkbox" data-fx="${k}"> ${k}</label>`).join("")}</div>
		<div class="rp-hint">URL: ?clock=day|sunset|night|live · ?t=HH:MM&amp;date=YYYY-MM-DD · ?traffic=0&amp;boats=0&amp;wakes=0&amp;birds=0&amp;streetlights=0&amp;rooflife=0&amp;cloudshade=0&amp;wind=0&amp;surf=0&amp;water=0…</div>`;
	el.addEventListener("click", (e) => {
		const b = e.target.closest("[data-clock]");
		if (!b) return;
		setClockPreset(b.dataset.clock);
	});
	el.addEventListener("change", (e) => {
		const c = e.target.closest("[data-fx]");
		if (!c) return;
		setEffect(c.dataset.fx, c.checked);
	});
	updateReviewPanel();
}
function setClockPreset(name) {
	const key = String(name || "day").toLowerCase();
	if (key === "live") {
		const cur = new Date();
		const nowParts = new Intl.DateTimeFormat("en-CA", { timeZone: TULUM.timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(cur);
		const get = (type) => Number(nowParts.find((p) => p.type === type)?.value);
		const utcMs = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute")) + 300 * 60000;
		state.world.clock = { mode: "live", preset: null, live: true, advance: true, year: get("year"), month: get("month"), day: get("day"), hours: get("hour"), minutes: get("minute"), utcMs, label: `${get("year")}-${String(get("month")).padStart(2, "0")}-${String(get("day")).padStart(2, "0")} ${String(get("hour")).padStart(2, "0")}:${String(get("minute")).padStart(2, "0")} Tulum (UTC-5) · live` };
	} else {
		const c = resolveWorldClock(`?clock=${WORLD_TIME_PRESETS[key] ? key : "day"}`);
		state.world.clock = c;
	}
	state.metrics.clockChanges = (state.metrics.clockChanges || 0) + 1;
	ev("clock-change", { mode: state.world.clock.mode, preset: state.world.clock.preset, utcMs: state.world.clock.utcMs });
	refreshWorld(true);
	state.shadowDirty = true;
	requestRender();
	updateReviewPanel();
}
function setClockTime(time, date, opts = {}) {
	const params = new URLSearchParams(location.search);
	if (time) params.set("t", String(time));
	if (date) params.set("date", String(date));
	if (opts.advance) params.set("advance", "1"); else params.delete("advance");
	if (opts.live) { params.set("clock", "live"); } else params.delete("clock");
	const c = resolveWorldClock("?" + params.toString());
	state.world.clock = c;
	state.metrics.clockChanges = (state.metrics.clockChanges || 0) + 1;
	ev("clock-change", { mode: c.mode, preset: c.preset, utcMs: c.utcMs, time: time || null, date: date || null });
	refreshWorld(true);
	state.shadowDirty = true;
	requestRender();
	updateReviewPanel();
	return { ...c };
}
function setEffect(key, on) {
	const k = String(key || "");
	if (!(k in state.world.effects)) return { ...state.world.effects };
	const next = !!on;
	if (state.world.effects[k] === next) return { ...state.world.effects };
	state.world.effects[k] = next;
	state.metrics.effectChanges = (state.metrics.effectChanges || 0) + 1;
	if (k === "atmosphere" && next) ensureSkyCloudTexture();
	if (k === "atmosphere" && !next) WORLD_U.uSkyTexReady.value = state.world.skyLoaded ? 0 : 0;
	if (k === "atmosphere" && next && state.world.skyLoaded) WORLD_U.uSkyTexReady.value = 1;
	ev("effect-change", { key: k, on: next });
	refreshWorld(true);
	if (k === "ambient" || k === "water" || k === "boat" || k === "colectivo" || k === "atmosphere" || k === "cloudshade" || k === "wind" || k === "surf" || LAYER_KEYS.includes(k)) syncAmbient();
	requestRender();
	updateReviewPanel();
	return { ...state.world.effects };
}
function setEffects(next = {}) {
	for (const k of EFFECT_KEYS) if (k in next) setEffect(k, next[k]);
	return { ...state.world.effects };
}
function ambientReason() {
	const fx = state.world.effects;
	if (state.manual) return "manual";
	if (!state.ready) return "not-ready";
	if (state.openingHold && state.openingHold.active) return "opening-hold"; /* ATLAS-OPENING-R3: no idle render loop while held */
	if (!fx.ambient) return "ambient-off";
	if (REDUCED_MOTION) return "reduced-motion";
	if (state.power.lowPower) return "low-power";
	if (state.power.saveData) return "save-data";
	if (state.hidden) return "hidden";
	if (state.contextLost) return "context-lost";
	if (state.failedWebgl) return "failed-webgl";
	if (!state.view) return "no-view";
	if (!hasAnimatedEffect(fx)) return "no-animated-effect";
	return null;
}
function syncAmbient() {
	const reason = ambientReason();
	if (reason) {
		if (state.ambient.running) {
			stopAmbient(reason);
		}
		state.ambient.pausedReason = reason;
		state.world.lastSimUpdateAt = null;
		return;
	}
	state.ambient.pausedReason = "running";
	if (!state.ambient.running) startAmbient();
}
function stopAmbient(reason) {
	clearTimeout(state.ambient.timer); state.ambient.timer = 0;
	if (state.ambient.rafId) { cancelAnimationFrame(state.ambient.rafId); state.ambient.rafId = 0; }
	if (state.ambient.running) { state.ambient.running = false; state.metrics.ambientStopCount = (state.metrics.ambientStopCount || 0) + 1; ev("ambient-stop", { reason: reason || "stop" }); }
	state.ambient.pausedReason = reason || "stop";
	state.world.lastSimUpdateAt = null;
	updateReviewPanel();
}
function startAmbient() {
	if (state.ambient.running) return;
	const reason = ambientReason();
	if (reason) { state.ambient.pausedReason = reason; return; }
	state.ambient.running = true;
	state.metrics.ambientStartCount = (state.metrics.ambientStartCount || 0) + 1;
	state.ambient.lastScheduleAt = now();
	state.ambient.lastFrameAt = now();
	state.world.lastSimUpdateAt = now();
	ev("ambient-start", { cap: AMBIENT_FPS_CAP });
	scheduleAmbient();
	updateReviewPanel();
}
function scheduleAmbient() {
	if (!state.ambient.running || state.hidden || state.contextLost) return;
	if (state.ambient.timer || state.ambient.rafId) return;
	const since = now() - (state.ambient.lastScheduleAt || 0);
	const wait = Math.max(0, AMBIENT_FRAME_MS - since);
	state.ambient.timer = setTimeout(() => {
		state.ambient.timer = 0;
		if (!state.ambient.running) return;
		if (state.hidden || state.contextLost) { stopAmbient("hidden"); return; }
		if (state.loop.running) { state.ambient.lastScheduleAt = now(); scheduleAmbient(); return; }
		state.ambient.rafId = requestAnimationFrame(ambientTick);
	}, wait);
}
function advanceWorldSim(t) {
	const w = state.world;
	const fx = w.effects;
	const running = !state.manual && !REDUCED_MOTION && !state.power.lowPower && !state.power.saveData && !state.hidden && !state.contextLost && fx.ambient && hasAnimatedEffect(fx);
	if (!running) { w.lastSimUpdateAt = null; return 0; }
	if (w.lastSimUpdateAt == null) { w.lastSimUpdateAt = t; return 0; }
	const elapsed = t - w.lastSimUpdateAt;
	if (elapsed < AMBIENT_FRAME_MS - 1) return 0;
	const dt = Math.min(0.15, elapsed / 1000);
	w.lastSimUpdateAt = t;
	w.simTime += dt;
	state.metrics.ambientSimSteps = (state.metrics.ambientSimSteps || 0) + 1;
	if (w.clock.advance) {
		w.clock.utcMs += dt * 1000;
		w.ticksAdvance = (w.ticksAdvance || 0) + 1;
		if (!w.lastLiveLightAt) w.lastLiveLightAt = t;
		if (t - w.lastLiveLightAt > 5000) {
			w.lastLiveLightAt = t;
			state.metrics.worldPeriodChanges = (state.metrics.worldPeriodChanges || 0) + 1;
			refreshWorld(true);
		}
	}
	return dt;
}
function ambientTick() {
	state.ambient.rafId = 0;
	if (!state.ambient.running) return;
	const reason = ambientReason();
	if (reason) { stopAmbient(reason); return; }
	if (state.loop.running) { state.ambient.lastScheduleAt = now(); scheduleAmbient(); return; }
	const t = now();
	advanceWorldSim(t);
	state.metrics.ambientFrames = (state.metrics.ambientFrames || 0) + 1;
	state.metrics.ambientRenderCalls = (state.metrics.ambientRenderCalls || 0) + 1;
	if (state.ambient.lastIntervalAt) {
		state.metrics.ambientFrameIntervals.push(Math.round((t - state.ambient.lastIntervalAt) * 10) / 10);
		if (state.metrics.ambientFrameIntervals.length > 240) state.metrics.ambientFrameIntervals.shift();
	}
	state.ambient.lastIntervalAt = t;
	state.ambient.lastFrameAt = t;
	state.ambient.lastScheduleAt = t;
	renderFrame(t, true);
	updateReviewPanel();
	if (state.ambient.running) scheduleAmbient();
}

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
	if (state && state.openingHold && state.openingHold.active) {
		if (state.openingHold.quiescing || state.openingHold.motion) return true; /* ATLAS-OPENING-R3: quiesce and motion stay strictly frame-budgeted */
		try { if (new URLSearchParams(location.search).get("baseload") === "budget") return true; } catch (_) {}
		return false; /* ATLAS-OPENING-R3: pre-roll hold keeps pinned base builds unless ?baseload=budget is asked for (forcing budget slicing during the hold measured much slower) */
	}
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
	if (typeof updateOpeningProgressLineText === "function") { try { updateOpeningProgressLineText(); } catch (_) {} }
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
	if (openingMotionActive()) state.openingMotionPerf.starts.warm++;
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
	if (openingMotionActive()) state.openingMotionPerf.starts.build++;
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
	sec.buildMs = buildMs;
	if (msg && msg.timing) sec.timing = msg.timing;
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
	if (typeof openingFallbackPending === "function" && openingFallbackPending()) {
		if (el.textContent !== "") el.textContent = "";
		el.classList.remove("show");
		el.setAttribute("aria-hidden", "true");
		el.dataset.fallbackPending = "1";
		return;
	}
	if (el.dataset.fallbackPending) delete el.dataset.fallbackPending;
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
	if (state.openingProgressVisible) { el.classList.add("show"); el.classList.remove("leaving"); el.setAttribute("aria-hidden", "false"); }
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
	if (typeof WORLD_U !== "undefined" && state.openingFallback && state.openingFallback.coverFadeBase != null) { WORLD_U.uCoverFade.value = state.openingFallback.coverFadeBase; state.openingFallback.coverFadeBase = null; }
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

function initPowerWatch() {
	const p = state.power;
	try { p.saveData = !!(navigator.connection && navigator.connection.saveData); } catch (_) {}
	const apply = (reason) => {
		const prev = p.lowPower;
		const batteryLow = p.level != null && p.charging === false && p.level <= 0.2;
		p.lowPower = batteryLow || !!p.saveData;
		if (prev !== p.lowPower) {
			ev("power-state", { lowPower: p.lowPower, batteryLow, level: p.level, charging: p.charging, saveData: p.saveData, reason });
			if (p.lowPower) suppressAssembly("low-power");
			syncAmbient();
			requestRender();
			updateReviewPanel();
		}
	};
	const watch = async () => {
		try {
			if (!navigator.getBattery) return;
			const b = await navigator.getBattery();
			p.supported = true;
			const read = (reason) => { p.level = typeof b.level === "number" ? Math.round(b.level * 1000) / 1000 : null; p.charging = !!b.charging; apply(reason); };
			read("init");
			if (b.addEventListener) { const onLevel = () => read("levelchange"), onCharging = () => read("chargingchange"); b.addEventListener("levelchange", onLevel); b.addEventListener("chargingchange", onCharging); nativeCleanups.push(() => { try { b.removeEventListener("levelchange", onLevel); b.removeEventListener("chargingchange", onCharging); } catch (_) {} }); }
			else if (b.onlevelchange !== undefined) { b.onlevelchange = () => read("levelchange"); b.onchargingchange = () => read("chargingchange"); }
			ev("power-supported", { level: p.level, charging: p.charging });
		} catch (err) { p.error = String((err && err.message) || err); }
	};
	watch();
	apply("init");
}

async function createView(fieldTex, fieldMeta, leavesTex, seaJson) {
	state.viewBuilding = true; /* ATLAS-SMOOTH-LOAD: frame-budgeted view construction */
	if (fieldTex && fieldMeta && fieldMeta.bbox) {
		WORLD_U.uGroundCoastField.value = fieldTex;
		const gb = fieldMeta.bbox;
		WORLD_U.uGroundFieldBBox.value.set(gb[0], gb[1], gb[2] - gb[0], gb[3] - gb[1]);
	}
	const canvas = $("#c");
	let renderer;
	try {
		renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: "high-performance", preserveDrawingBuffer: false, logarithmicDepthBuffer: false });
	} catch (e) {
		throw new Error("WebGL unavailable: " + e.message);
	}
	const initDpr = Math.min(window.devicePixelRatio || 1, state.profile === "phone" ? 1.5 : 1.25);
	renderer.setPixelRatio(initDpr);
	const initW = canvas.clientWidth || window.innerWidth, initH = canvas.clientHeight || window.innerHeight;
	renderer.setSize(initW, initH, false);
	state.lastCanvas = { w: initW, h: initH, dpr: initDpr, profile: state.profile };
	renderer.shadowMap.enabled = true;
	renderer.shadowMap.type = THREE.PCFShadowMap;
	renderer.shadowMap.autoUpdate = false;
	renderer.outputColorSpace = THREE.SRGBColorSpace;
	renderer.toneMapping = THREE.ACESFilmicToneMapping;
	renderer.toneMappingExposure = 1.14;
	const scene = new THREE.Scene();
	const haze = new THREE.Color().setRGB(HAZE_DISPLAY[0], HAZE_DISPLAY[1], HAZE_DISPLAY[2], THREE.SRGBColorSpace);
	scene.background = haze.clone();
	scene.fog = new THREE.Fog(haze.clone(), 4000, 14000);
	const camera = new THREE.PerspectiveCamera(FOV_DEG, (canvas.clientWidth || window.innerWidth) / Math.max(1, canvas.clientHeight || window.innerHeight), 1, 50000);
	const hemi = new THREE.HemisphereLight(0xdcecff, 0xc7ad84, 1.14);
	const sun = new THREE.DirectionalLight(0xffe4b4, 3.0);
	sun.castShadow = true;
	const mapSize = state.profile === "phone" ? 512 : 1024;
	sun.shadow.mapSize.set(mapSize, mapSize);
	sun.shadow.bias = -0.0005;
	sun.shadow.normalBias = 0.12;
	scene.add(hemi, sun, sun.target);
	// sky
	const sky = new THREE.Mesh(new THREE.SphereGeometry(36000, 32, 20), buildSkyMaterial());
	sky.frustumCulled = false; sky.renderOrder = -20; scene.add(sky);
	// far horizon field plane (stage2-derived, real vector CoastField; no geographic image backdrop)
	const horizonMat = buildHorizonMaterial(fieldTex, fieldMeta);
	const horizon = new THREE.Mesh(new THREE.PlaneGeometry(120000, 120000), horizonMat);
	horizon.rotation.x = -Math.PI / 2; horizon.position.set(3500, -6.0, 2500); horizon.renderOrder = -15; horizon.frustumCulled = false;
	scene.add(horizon);
	// real vector-ocean sea mesh (triangulated archive ocean)
	const oceanMat = buildOceanMaterial(fieldTex, fieldMeta);
	const seaPos = new Float32Array(seaJson.positions.length * 3);
	for (let i = 0; i < seaJson.positions.length; i++) {
		seaPos[i * 3] = seaJson.positions[i][0]; seaPos[i * 3 + 1] = 0.45; seaPos[i * 3 + 2] = seaJson.positions[i][1];
	}
	const seaGeo = new THREE.BufferGeometry();
	seaGeo.setAttribute("position", new THREE.BufferAttribute(seaPos, 3));
	seaGeo.setIndex(seaJson.indices);
	seaGeo.computeBoundingSphere();
	const ocean = new THREE.Mesh(seaGeo, oceanMat);
	ocean.name = "sea-vector-ocean"; ocean.frustumCulled = false; ocean.renderOrder = -2;
	scene.add(ocean);
	await smoothBootYield("view-sky-sea"); /* ATLAS-SMOOTH-LOAD */
	// materials
	const treeMat = new THREE.MeshStandardMaterial({ name: "trees:v2-far-leaves", vertexColors: true, map: leavesTex, side: THREE.DoubleSide, roughness: 0.82, metalness: 0.0 });
	treeMat.alphaTest = 0.30; treeMat.alphaToCoverage = false;
	patchTreeMaterial(treeMat);
	const forestMat = new THREE.MeshStandardMaterial({ name: "forest:canopy-volume", vertexColors: true, side: THREE.FrontSide, roughness: 0.88, metalness: 0.0 });
	forestMat.alphaTest = 0.0;
	patchForestMaterial(forestMat);
	const buildingMat = new THREE.MeshStandardMaterial({ name: "buildings:archive-ramps", vertexColors: true, roughness: 0.88, metalness: 0.0 });
	patchBuildingMaterial(buildingMat);
	const roadMat = new THREE.MeshLambertMaterial({ name: "roads:warm-gravel", vertexColors: true });
	patchPlainCloudMaterial(roadMat, "city-road");
	const sectorRoot = new THREE.Group(); sectorRoot.name = "sectors"; scene.add(sectorRoot);
	const fallbackRoot = new THREE.Group(); fallbackRoot.name = "fallback-coverage"; scene.add(fallbackRoot);
	state.materials = { treeMat, forestMat, buildingMat, roadMat };
	state.fallbackRoot = fallbackRoot;
	state.view = { renderer, scene, camera, hemi, sun, sky, horizon, ocean, oceanMat, horizonMat, sectorRoot, fallbackRoot, canvas };
	/* ATLAS-GRADE:attach */
	try {
		state.grade = attachAtlasGrade({ THREE, renderer, scene, camera, canvas, state, urlParams: URL_PARAMS });
	} catch (err) {
		console.error("ATLAS-GRADE: attach failed", err);
		state.grade = { active: false, grade: 0, error: String((err && err.message) || err) };
	}
	state.requestRender = requestRender; /* COAST-CITY:request */
	await smoothBootYield("view-core"); /* ATLAS-SMOOTH-LOAD */
	await createAmbientLife(scene);
	await smoothBootYield("view-coast");
	/* COAST-CITY:attach */
	try {
		if (state.layers.coast && typeof state.layers.coast.dispose === "function") { try { state.layers.coast.dispose(); } catch (_) {} }
		state.layers.coast = createCityCoastLayer({ isReducedMotion: function () { return !!(REDUCED_MOTION || state.power.lowPower || state.power.saveData); } });
		if (state.layers.coast) ev("layer-ready", { layer: "coast", ...state.layers.coast.stats() });
	} catch (err) { ev("layer-error", { layer: "coast", error: String((err && err.message) || err) }); }
	await smoothBootYield("view-people");
	/* PEOPLE-CITY:attach */
	try {
		if (state.layers.people && typeof state.layers.people.dispose === "function") { try { state.layers.people.dispose(); } catch (_) {} }
		const _peopleOff = /^(0|off|false)$/i.test(String(URL_PARAMS.get("people") || ""));
		setCityPeopleEnabled(!_peopleOff);
		state.layers.people = _peopleOff ? null : createCityPeopleLayer();
		if (state.layers.people) ev("layer-ready", { layer: "people", ...state.layers.people.stats() });
	} catch (err) { ev("layer-error", { layer: "people", error: String((err && err.message) || err) }); }
	await smoothBootYield("view-vehicles");
	/* VEHICLES-CITY:attach */
	try {
		if (state.layers.vehicles && typeof state.layers.vehicles.dispose === "function") { try { state.layers.vehicles.dispose(); } catch (_) {} }
		const _vehParkedOff = /^(0|off|false)$/i.test(String(URL_PARAMS.get("parked") || ""));
		setCityVehiclesEnabled(!_vehParkedOff);
		state.layers.vehicles = _vehParkedOff ? null : createCityVehiclesLayer();
		if (state.layers.vehicles) ev("layer-ready", { layer: "vehicles", ...state.layers.vehicles.stats() });
	} catch (err) { ev("layer-error", { layer: "vehicles", error: String((err && err.message) || err) }); }
	await smoothBootYield("view-refresh");
	refreshWorld(true);
	applyWorldTimeUniforms();
	ensureSkyCloudTexture();
	await smoothBootYield("view-forest");
	state.forestProtos = { broad: buildCanopyGeometry(0), palm: buildCanopyGeometry(3) };
	state.forestCheapProtos = { broad: buildCanopyCheapGeometry(0), palm: buildCanopyCheapGeometry(1) };
	state.forestChunks = [];
	state.nearUniforms = { uNearCam: { value: new THREE.Vector3() } };
	state.bakedTrees = new Map();
	state.forestStats = { masses: 0, variants: [0, 0, 0, 0], trianglesDetail: 0, trianglesActive: 0, chunks: 0, detailedChunks: 0, lodSwaps: 0 };
	await smoothBootYield("view-near");
	state.near = initNearDetail(scene, leavesTex);
	state.crownVersion = 1;
	await smoothBootYield("view-canopy");
	/* CANOPY-CITY-LAYER: sector-registered canopy controller (meshes attach per sector). */
	if (state.canopyLayer && typeof state.canopyLayer.dispose === "function") { try { state.canopyLayer.dispose(); } catch (_) {} }
	state.canopyLayer = installCanopyCityLayer(THREE, scene, { base: ASSET_BASE, camera, state, onReady: () => { state.shadowDirty = true; requestRender(); }, onError: (err) => ev("canopy-city-error", { error: String((err && err.message) || err) }) });
	state.viewBuilding = false;
	syncSectorLayerRevealPolicy("view-created");
	ev("view-created", { profile: state.profile });
	return state.view;
}

// ------------------------------------------------------------------ kit + textures
function parseKit(raw) {
	const u8 = new Uint8Array(raw);
	const magic = new TextDecoder("ascii").decode(new Uint8Array(raw, 0, 8));
	if (magic !== "ATLAS4K1") throw new Error("bad kit magic " + magic);
	const dv = new DataView(raw);
	const headerLen = dv.getUint32(8, true);
	const header = JSON.parse(new TextDecoder("utf8").decode(new Uint8Array(raw, 16, headerLen)));
	const pad = (4 - (headerLen % 4)) % 4;
	const bodyStart = 16 + headerLen + pad;
	const T = { Float32Array, Uint32Array };
	const take = (d) => new T[d.kind](raw.slice(bodyStart + d.offset, bodyStart + d.offset + d.length * (T[d.kind].BYTES_PER_ELEMENT || 1)));
	const protos = {};
	for (const [name, p] of Object.entries(header.prototypes)) {
		const g = new THREE.BufferGeometry();
		g.setAttribute("position", new THREE.BufferAttribute(take(p.position), 3));
		g.setAttribute("uv", new THREE.BufferAttribute(take(p.uv), 2));
		g.setAttribute("color", new THREE.BufferAttribute(take(p.color), 3));
		g.setAttribute("sway", new THREE.BufferAttribute(take(p.sway), 1));
		g.setIndex(new THREE.BufferAttribute(take(p.index), 1));
		g.computeVertexNormals(); g.computeBoundingBox(); g.computeBoundingSphere();
		protos[name] = g;
	}
	return { header, protos };
}
async function fetchBuffer(url) {
	const res = await fetch(url, { cache: "default" });
	if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
	return res.arrayBuffer();
}

// ------------------------------------------------------------------ sectors: worker + artifacts + assembly
function rectDistToPoint(bounds, x, z) {
	const dx = Math.max(bounds[0] - x, 0, x - bounds[2]);
	const dz = Math.max(bounds[1] - z, 0, z - bounds[3]);
	return Math.hypot(dx, dz);
}
function visibleSectorsAtCityRest(maxGroundM = 5000) {
	// Initial-view foreground set: ray-cast a coarse screen grid onto the ground plane so
	// only sectors that actually contribute pixels to the opening frame are priority.
	const pose = poseForView("city", state.profile);
	const aspect = (window.innerWidth || 1280) / Math.max(1, window.innerHeight || 800);
	const hv = Math.tan(FOV_DEG * Math.PI / 360), hh = hv * aspect;
	const h = pose.headingDeg * Math.PI / 180, p = pose.pitchDeg * Math.PI / 180;
	const ch = Math.cos(h), sh = Math.sin(h), cp = Math.cos(p), sp = Math.sin(p);
	const fx = sh * cp, fy = sp, fz = -ch * cp;
	const rx = ch, ry = 0, rz = sh;
	const ux = -sh * sp, uy = cp, uz = ch * sp;
	const sectors = Object.values(state.manifest.sectors);
	const keys = new Set();
	for (let iy = 0; iy <= 12; iy++) {
		const ny = (iy / 6 - 1) * hv;
		for (let ix = 0; ix <= 16; ix++) {
			const nx = (ix / 8 - 1) * hh;
			let dx = fx + rx * nx + ux * ny, dy = fy + uy * ny, dz = fz + rz * nx + uz * ny;
			if (dy >= -1e-4) continue;
			const t = -pose.y / dy;
			const px = pose.x + dx * t, pz = pose.z + dz * t;
			if (Math.hypot(px - pose.x, pz - pose.z) > maxGroundM) continue;
			for (const s of sectors) {
				const b = s.bounds;
				if (px >= b[0] && px <= b[2] && pz >= b[1] && pz <= b[3]) { keys.add(s.key); break; }
			}
		}
	}
	return keys;
}
function computeWaveOrder() {
	const m = state.manifest;
	const ct = groundTargetFromPose(poseForView("city", state.profile));
	const nt = groundTargetFromPose(poseForView("neighbourhood", state.profile));
	const lt = groundTargetFromPose(poseForView("listing", state.profile));
	const visibleInitial = visibleSectorsAtCityRest(5000);
	const items = Object.values(m.sectors).map((s) => {
		const cx = s.centroid[0], cz = s.centroid[1];
		const dc = rectDistToPoint(s.bounds, ct.x, ct.z);
		const dn = rectDistToPoint(s.bounds, nt.x, nt.z);
		const dl = rectDistToPoint(s.bounds, lt.x, lt.z);
		// visible foreground first: only sectors covering the opening city frame (behind-camera
		// sectors that cannot appear in the first view stream immediately after ready)
		const core = (dc <= 1400 || dn <= 700 || dl <= 400) && visibleInitial.has(s.key);
		const tier = core ? 0 : dc <= 2700 ? 1 : dc <= 4400 ? 2 : 3;
		const coastScore = (-0.83 * cx - 0.55 * cz);
		const dRest = Math.hypot(cx - ct.x, cz - ct.z) * 0.16;
		const jitter = (fnv1a(s.key + "|city-wave") / 4294967296) * 80;
		const score = tier * 1e6 + (core ? Math.min(dc, dn * 1.25, dl) : dRest - coastScore * 0.05 + jitter);
		return { key: s.key, score, core, tier };
	}).sort((a, b) => a.score - b.score || (a.key < b.key ? -1 : 1));
	const out = new Map();
	const coreCount = items.filter((it) => it.core).length;
	items.forEach((it, i) => {
		const delayMs = it.core ? i * 22 : Math.min(950, 140 + (i - coreCount) * 18);
		out.set(it.key, { rank: i, score: it.score, delayMs, core: it.core, tier: it.tier });
	});
	state.priorityKeys = new Set(items.filter((it) => it.core).map((it) => it.key));
	return out;
}
function fnv1a(str) { let h = 2166136261 >>> 0; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h >>> 0; }
function hash32(str) {
	let h = fnv1a(str);
	h ^= h >>> 16; h = Math.imul(h, 0x7feb352d) >>> 0;
	h ^= h >>> 15; h = Math.imul(h, 0x846ca68b) >>> 0;
	h ^= h >>> 16;
	return h >>> 0;
}
function unit(str) { return hash32(str) / 4294967296; }
const RICH_PALMS = [["coconut", 0.20], ["royal", 0.14], ["fan", 0.15]];
const RICH_LEAVES = [["mango", 0.20], ["umbrella", 0.18], ["banana", 0.13]];
const MID_PALMS = [["pinnate", 0.25], ["fan", 0.11]];
const MID_LEAVES = [["dome", 0.35], ["umbrella", 0.29]];
function weightedPick(list, r) {
	const total = list.reduce((s, [, w]) => s + w, 0);
	let acc = 0;
	for (const [name, w] of list) { acc += w; if (r * total <= acc) return name; }
	return list[list.length - 1][0];
}
function treeIdentity(t) {
	const rTier = unit(t.id + "|tree-tier");
	const tier = rTier < 0.12 ? "rich" : rTier < 0.40 ? "mid" : "far";
	const rPalm = unit(t.id + "|tree-palm");
	const rSpecies = unit(t.id + "|tree-species");
	let species, palm;
	if (tier === "rich") {
		palm = rPalm < 0.49;
		species = palm ? weightedPick(RICH_PALMS, rSpecies) : weightedPick(RICH_LEAVES, rSpecies);
	} else if (tier === "mid") {
		palm = rPalm < 0.36;
		species = palm ? weightedPick(MID_PALMS, rSpecies) : weightedPick(MID_LEAVES, rSpecies);
	} else {
		palm = rPalm < 0.42;
		species = palm ? "palm" : "broadleaf";
	}
	const protoFine = `${species}:${tier}`;
	const tb = 0.90 + unit(t.id + "|tint-b") * 0.16;
	const warm = unit(t.id + "|tint-warm") * 2 - 1;
	const green = unit(t.id + "|tint-green") * 2 - 1;
	const cl = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
	const tint = [
		cl(tb * (1 + 0.045 * warm + 0.015 * green), 0.78, 1.16),
		cl(tb * (1 + 0.02 * green), 0.8, 1.14),
		cl(tb * (1 - 0.06 * warm - 0.02 * green), 0.76, 1.14),
	];
	const yaw = unit(t.id + "|yaw") * Math.PI * 2;
	return { palm, species, tier, protoFine, tint, yaw };
}

function setupSections() {
	const m = state.manifest;
	m.tiles = m.sectors;
	state.sectionStates = new Map();
	state.wave = computeWaveOrder();
	for (const [key, meta] of Object.entries(m.sectors)) {
		const w = state.wave.get(key);
		state.sectionStates.set(key, {
			key, meta, status: "idle", attempts: 0, artifact: null, group: null, loadedAt: null, requestMs: 0,
			bytes: 0, retryAt: 0, waveDelayMs: w.delayMs, rank: w.rank, core: !!w.core, revealAt: null, settleStart: null, settleFrom: -14,
			settledAt: null, failedReason: null, firstRequestAt: null, lastAttemptAt: null, retryTimer: 0,
			retryDueAt: 0, buildQueuedAt: null, buildStartedAt: null, warmJobs: 0, buildSlices: 0,
		});
	}
	state.loadOrder = [...state.sectionStates.values()].sort((a, b) => a.rank - b.rank).map((s) => s.key);
	state.loadCursor = 0;
	state.retryQueue = [];
	state.inflightCount = 0;
	state.buildQueue = [];
	state.buildBusy = false;
	state.warmQueue = [];
	state.warmBusy = false;
	if (state.drainRetryTimer) clearTimeout(state.drainRetryTimer);
	state.drainRetryTimer = 0;
	state.revealProgress = null;
	emitRevealProgress("setup", true);
}
function initWorker() {
	state.worker = new Worker(new URL("./worker.mjs", import.meta.url), { type: "module" });
	state.worker.onmessage = (evt) => {
		const msg = evt.data || {};
		if (msg.type !== "sector-result") return;
		const p = state.pending.get(msg.requestId);
		if (!p || (p.revision || 0) !== (state.revision || 0)) return;
		state.pending.delete(msg.requestId);
		if (msg.ok) p.resolve(msg); else p.reject(Object.assign(new Error(msg.error || "worker error"), { code: msg.code, status: msg.status, phase: msg.failedPhase || null, wireBytes: msg.wireBytes ?? null, bodyBytes: msg.bodyBytes || 0, rawBytes: msg.rawBytes || 0 }));
	};
	state.worker.onerror = (e) => {
		for (const p of state.pending.values()) p.reject(new Error("worker error: " + (e.message || "unknown")));
		state.pending.clear();
		state.inflightCount = 0;
	};
}
function workerLoadSector(key, meta) {
	return new Promise((resolve, reject) => {
		const requestId = state.nextReqId++;
		state.pending.set(requestId, { resolve, reject, revision: state.revision || 0 });
		state.worker.postMessage({ type: "load-sector", requestId, key, url: ASSET_BASE + meta.url, version: state.manifest.buildVersion, timeoutMs: IDLE_TIMEOUT_MS, firstByteTimeoutMs: FIRST_BYTE_TIMEOUT_MS, idleTimeoutMs: IDLE_TIMEOUT_MS });
	});
}
function loadStartableIdle() {
	if (!state.sectionStates) return false;
	for (const s of state.sectionStates.values()) {
		if (s && s.status === "idle" && (s.core || state.ready)) return true;
	}
	return false;
}
function pumpLoad() {
	if (!state.sectionStates) return;
	if (typeof openingFallbackGate === "function" && openingFallbackGate()) return; /* ATLAS-OPENING-R3: fallback tiles load before any sector bundle */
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
				// ATLAS-OPENING-R3: opening plan sectors are the foreground and load in hold order before ready
				if (!state.ready && !s.core && !(state.openingPlan && state.openingPlan.keySet && state.openingPlan.keySet.has(key))) break;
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
function startSectorLoad(sec) {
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
function buildSectorArtifactPinned(sec, msg) {
	const prof = { ground: 0, static: 0, trees: 0, forest: 0, dense: 0 };
	const pMark0 = now();
	const header = msg.header;
	const meta = sec.meta;
	const [x0, z0] = meta.bounds;
	const group = new THREE.Group();
	group.name = `sector:${sec.key}`;
	group.position.set(x0, -14, z0);
	group.visible = false;
	const ownTextures = [], ownGeometries = [], ownMaterials = [], instanced = [];
	let tris = 0, gpuBytes = 0, draws = 0;
	// ground
	const gr = msg.ground;
	const tex = new THREE.DataTexture(gr.pixels, gr.width, gr.height, THREE.RGBAFormat, THREE.UnsignedByteType);
	tex.colorSpace = THREE.SRGBColorSpace; tex.flipY = false;
	tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearMipmapLinearFilter;
	tex.generateMipmaps = true; tex.anisotropy = state.profile === "phone" ? 2 : 4; tex.needsUpdate = true;
	ownTextures.push(tex);
	const gMat = new THREE.MeshStandardMaterial({ name: `ground:${sec.key}`, map: tex, color: 0xffffff, roughness: 0.97, metalness: 0.0 });
	patchGroundMaterial(gMat);
	ownMaterials.push(gMat);
	const groundMesh = new THREE.Mesh(SECTOR_GROUND_GEOM, gMat);
	groundMesh.name = `ground:${sec.key}`; groundMesh.receiveShadow = true; groundMesh.castShadow = false;
	group.add(groundMesh); draws++;
	gpuBytes += gr.pixels.byteLength + gr.width * gr.height * 4;
	const pMark1 = now(); prof.ground = pMark1 - pMark0;
	openingAttachSectorSkirt(sec, tex, group, ownGeometries, ownMaterials);
	// buildings
	const bArr = msg.meshes.buildings;
	const bGeo = new THREE.BufferGeometry();
	bGeo.setAttribute("position", new THREE.BufferAttribute(bArr.position, 3));
	bGeo.setAttribute("normal", new THREE.BufferAttribute(bArr.normal, 3));
	bGeo.setAttribute("color", new THREE.BufferAttribute(bArr.color, 3));
	bGeo.setIndex(new THREE.BufferAttribute(bArr.index, 1));
	bGeo.computeBoundingBox(); bGeo.computeBoundingSphere();
	ownGeometries.push(bGeo);
	const bMesh = new THREE.Mesh(bGeo, state.materials.buildingMat);
	bMesh.name = `buildings:${sec.key}`; bMesh.castShadow = true; bMesh.receiveShadow = true;
	group.add(bMesh); tris += bArr.index.length / 3; draws++;
	gpuBytes += bArr.position.byteLength + bArr.normal.byteLength + bArr.color.byteLength + bArr.index.byteLength;
	// roads
	const rArr = msg.meshes.roads;
	const rGeo = new THREE.BufferGeometry();
	rGeo.setAttribute("position", new THREE.BufferAttribute(rArr.position, 3));
	rGeo.setAttribute("normal", new THREE.BufferAttribute(rArr.normal, 3));
	rGeo.setAttribute("color", new THREE.BufferAttribute(rArr.color, 3));
	rGeo.setIndex(new THREE.BufferAttribute(rArr.index, 1));
	rGeo.computeBoundingBox(); rGeo.computeBoundingSphere();
	ownGeometries.push(rGeo);
	const rMesh = new THREE.Mesh(rGeo, state.materials.roadMat);
	rMesh.name = `roads:${sec.key}`; rMesh.castShadow = false; rMesh.receiveShadow = true;
	group.add(rMesh); tris += rArr.index.length / 3; draws++;
	gpuBytes += rArr.position.byteLength + rArr.normal.byteLength + rArr.color.byteLength + rArr.index.byteLength;
	const pMark2 = now(); prof.static = pMark2 - pMark1;
	// instanced distinct V2 trees (selected real trees, baked far prototypes)
	const treesList = [];
	const addInstanced = (hdrGroups, arrGroups, tag) => {
		for (let i = 0; i < hdrGroups.length; i++) {
			const h = hdrGroups[i], a = arrGroups[i];
			const proto = state.prototypes[h.prototype];
			if (!proto) throw new Error("missing prototype " + h.prototype);
			const im = new THREE.InstancedMesh(proto, state.materials.treeMat, h.count);
			im.name = `${tag}:${h.prototype}:${sec.key}`;
			im.instanceMatrix = new THREE.InstancedBufferAttribute(a.matrices, 16);
			im.instanceMatrix.setUsage(THREE.StaticDrawUsage); im.instanceMatrix.needsUpdate = true;
			im.instanceColor = new THREE.InstancedBufferAttribute(a.colors, 3);
			im.instanceColor.setUsage(THREE.StaticDrawUsage); im.instanceColor.needsUpdate = true;
			im.castShadow = true; im.receiveShadow = true; im.frustumCulled = true;
			const mat4 = a.matrices, col = a.colors;
			const isPalm = h.prototype.indexOf("palm") === 0;
			for (let ti = 0; ti < h.count; ti++) {
				const o = ti * 16;
				const d = Math.hypot(mat4[o], mat4[o + 2]) || 4.5;
				const th = mat4[o + 5] || 6.0;
				const wx = x0 + mat4[o + 12], wz = z0 + mat4[o + 14];
				treesList.push({
					x: wx, z: wz, d: Math.max(2.8, d), h: Math.max(3.6, th),
					palm: isPalm, rot: Math.atan2(-mat4[o + 2], mat4[o]),
					tint: [col[ti * 3] || 1, col[ti * 3 + 1] || 1, col[ti * 3 + 2] || 1],
				});
				const key = `${Math.round(wx * 10)}|${Math.round(wz * 10)}`;
				state.bakedTrees.set(key, { im, idx: ti, orig: null });
			}
			im.computeBoundingSphere();
			group.add(im); instanced.push(im);
			tris += h.count * h.trianglesPerTree; draws++;
			gpuBytes += a.matrices.byteLength + a.colors.byteLength;
		}
	};
	addInstanced(header.treeGroups || [], msg.treeGroups || [], "trees");
	const pMark3 = now(); prof.trees = pMark3 - pMark2;
	// dense 3D forest canopy volume masses: 800 m spatial chunks with distance LOD
	// (detailed 3-lobe crowns near, cheap single-mass crowns far) and tight frustum culling;
	// broadleaf variants share one prototype shape with per-instance lobe deformation
	const fBytes = msg.forest, fDesc = header.forest;
	let forestMeshes = 0, forestDetailMeshes = 0;
	if (fBytes && fDesc && fDesc.count > 0) {
		const cntTotal = fDesc.count;
		const dv = new DataView(fBytes.buffer, fBytes.byteOffset, fBytes.byteLength);
		const chunkMap = new Map();
		for (let i = 0; i < cntTotal; i++) {
			const o = i * 16;
			const x = dv.getUint16(o, true) * 0.05, z = dv.getUint16(o + 2, true) * 0.05;
			const r = dv.getUint16(o + 4, true) * 0.02;
			const bot = dv.getUint16(o + 6, true) * 0.02, top = dv.getUint16(o + 8, true) * 0.02;
			const seed = dv.getUint16(o + 10, true);
			const variant = dv.getUint8(o + 12) & 3;
			const tr = dv.getUint8(o + 13) / 128, tg = dv.getUint8(o + 14) / 128, tb = dv.getUint8(o + 15) / 128;
			state.forestStats.variants[variant]++;
			const kind = variant === 3 ? "palm" : "broad";
			const cx = x < 800 ? 0 : 1, cz = z < 800 ? 0 : 1;
			const ck = kind + ":" + cx + ":" + cz;
			let arr = chunkMap.get(ck);
			if (!arr) { arr = []; chunkMap.set(ck, arr); }
			arr.push(x, z, r, bot, top, seed, tr, tg, tb);
		}
		const thrNow = Math.max(FOREST_LOD.MIN_M, Math.min(FOREST_LOD.MAX_M, state.pose.y * FOREST_LOD.ALT_K));
		for (const [ck, arr] of chunkMap) {
			const [kind, cxs, czs] = ck.split(":");
			const cnt = arr.length / 9;
			if (!cnt) continue;
			const geoD = state.forestProtos[kind].clone();
			const geoC = state.forestCheapProtos[kind].clone();
			const mat4 = new Float32Array(cnt * 16), col = new Float32Array(cnt * 3), aCanopy = new Float32Array(cnt * 4);
			let minx = 1e9, maxx = -1e9, minz = 1e9, maxz = -1e9, maxy = 0;
			for (let i = 0; i < cnt; i++) {
				const b = i * 9;
				const x = arr[b], z = arr[b + 1], r = arr[b + 2], bot = arr[b + 3], top = arr[b + 4], seed = arr[b + 5];
				const ang = (seed / 65536) * Math.PI * 2;
				const ca = Math.cos(ang), sa = Math.sin(ang);
				const hgt = Math.max(0.5, top - bot);
				const o = i * 16;
				mat4[o] = ca * r; mat4[o + 1] = 0; mat4[o + 2] = -sa * r; mat4[o + 3] = 0;
				mat4[o + 4] = 0; mat4[o + 5] = hgt; mat4[o + 6] = 0; mat4[o + 7] = 0;
				mat4[o + 8] = sa * r; mat4[o + 9] = 0; mat4[o + 10] = ca * r; mat4[o + 11] = 0;
				mat4[o + 12] = x; mat4[o + 13] = bot; mat4[o + 14] = z; mat4[o + 15] = 1;
				col[i * 3] = arr[b + 6]; col[i * 3 + 1] = arr[b + 7]; col[i * 3 + 2] = arr[b + 8];
				const hsh = (seed * 2654435761) >>> 0;
				aCanopy[i * 4] = seed / 65536;
				aCanopy[i * 4 + 1] = (hsh & 1023) / 1023;
				aCanopy[i * 4 + 2] = ((hsh >>> 10) & 1023) / 1023;
				aCanopy[i * 4 + 3] = ((hsh >>> 20) & 1023) / 1023;
				minx = Math.min(minx, x - r); maxx = Math.max(maxx, x + r);
				minz = Math.min(minz, z - r); maxz = Math.max(maxz, z + r);
				maxy = Math.max(maxy, top);
			}
			const aAttr = new THREE.InstancedBufferAttribute(aCanopy, 4);
			geoD.setAttribute("aCanopy", aAttr);
			geoC.setAttribute("aCanopy", aAttr);
			const box = [x0 + minx, x0 + maxx, z0 + minz, z0 + maxz, maxy];
			const dx = state.pose.x < box[0] ? box[0] - state.pose.x : state.pose.x > box[1] ? state.pose.x - box[1] : 0;
			const dz = state.pose.z < box[2] ? box[2] - state.pose.z : state.pose.z > box[3] ? state.pose.z - box[3] : 0;
			const dy = state.pose.y > maxy ? state.pose.y - maxy : 0;
			const detail = Math.hypot(dx, dz, dy) < thrNow * (1 - FOREST_LOD.HYST);
			const im = new THREE.InstancedMesh(detail ? geoD : geoC, state.materials.forestMat, cnt);
			im.name = `forest:${kind}:${sec.key}:${cxs}${czs}`;
			im.instanceMatrix = new THREE.InstancedBufferAttribute(mat4, 16);
			im.instanceMatrix.setUsage(THREE.StaticDrawUsage);
			im.instanceColor = new THREE.InstancedBufferAttribute(col, 3);
			const bcx = (minx + maxx) / 2, bcz = (minz + maxz) / 2;
			const rad = Math.max(Math.hypot(maxx - bcx, maxy, maxz - bcz), Math.hypot(maxx - bcx, 0, maxz - bcz), 8);
			im.boundingSphere = new THREE.Sphere(new THREE.Vector3(bcx, maxy * 0.5, bcz), rad);
			im.castShadow = true; im.receiveShadow = false; im.frustumCulled = true; im.renderOrder = 1;
			ownGeometries.push(geoD, geoC);
			group.add(im); instanced.push(im);
			const cntTris = cnt * (detail ? FOREST_TRIS[kind] : FOREST_CHEAP_TRIS[kind]);
			tris += cntTris; draws++; forestMeshes++; if (detail) forestDetailMeshes++;
			gpuBytes += cnt * 23 * 4 + cnt * 20 * 3;
			state.forestStats.masses += cnt;
			state.forestStats.trianglesDetail += cnt * FOREST_TRIS[kind];
			state.forestStats.trianglesActive += cntTris;
			state.forestStats.chunks++;
			if (detail) state.forestStats.detailedChunks++;
			state.forestChunks.push({ mesh: im, geoD, geoC, kind, cnt, trisD: FOREST_TRIS[kind], trisC: FOREST_CHEAP_TRIS[kind], box, detail, sector: sec.key, meshTris: cntTris });
		}
	}
	const pMark4 = now(); prof.forest = pMark4 - pMark3;
	// dense retained real tree records for runtime near V2 detail + flower accents
	const denseMsg = msg.denseTrees;
	const dense = denseMsg && denseMsg.count ? { x: denseMsg.x, z: denseMsg.z, h: denseMsg.h, d: denseMsg.d, seed: denseMsg.seed, flags: denseMsg.flags, count: denseMsg.count } : null;
	const pMark5 = now(); prof.dense = pMark5 - pMark4;
	// rooftop diversity kit: batch embedded in this sector bundle, attached synchronously as a child
	// group so it inherits sector drop-in, visibility, shadows and reveal with no extra request
	let roof = null;
	if (state.roofKit && header.roofBatch) {
		const pMark6 = now();
		try {
			const roofGroup = state.roofKit.attachBatch(sec.key, header.roofBatch, group, meta);
			if (roofGroup && roofGroup.userData.roofKit) {
				const rk = roofGroup.userData.roofKit;
				roof = { instances: rk.count, solidTris: rk.solidTris, waterTris: rk.waterTris, draws: roofGroup.children.length };
				draws += roof.draws; tris += rk.solidTris + rk.waterTris;
				gpuBytes += rk.count * 40;
			}
		} catch (err) {
			ev("roof-attach-error", { key: sec.key, error: String((err && err.message) || err) });
		}
		prof.roof = now() - pMark6;
	}
	// ATLAS-SECTOR-HOOK:attach (next to roofKit.attachBatch)
	try {
		const _slStats = _atlasAttachSectorLayers(sec.key, group, { THREE, meta, header, state, sec, sectorKey: sec.key, assetBase: ASSET_BASE, getApi: function () { /* CENOTES:api */ try { return (typeof exposedApi !== "undefined" && exposedApi) || (typeof window !== "undefined" && window && window.atlasCity) || null; } catch (_) { return null; } } });
		if (_slStats) { draws += _slStats.draws || 0; tris += _slStats.triangles || 0; gpuBytes += _slStats.gpuBytes || 0; }
	} catch (err) { ev("sector-layer-error", { key: sec.key, phase: "attach", error: String((err && err.message) || err) }); }
	group.userData = { key: sec.key, stats: header.stats };
	return { group, tex, ownTextures, ownGeometries, ownMaterials, instanced, triangles: Math.round(tris), draws, gpuBytes, header, treesList, dense, roof, prof };
}
async function buildSectorArtifact(sec, msg, slice) {
	slice = slice || null;
	sec.buildStartedAt = now();
	const __by = async (phase) => { if (slice) await buildYield(slice, phase, sec); };
	const prof = { ground: 0, static: 0, trees: 0, forest: 0, dense: 0 };
	const pMark0 = now();
	const header = msg.header;
	const meta = sec.meta;
	const [x0, z0] = meta.bounds;
	const group = new THREE.Group();
	group.name = `sector:${sec.key}`;
	group.position.set(x0, -14, z0);
	group.visible = false;
	const ownTextures = [], ownGeometries = [], ownMaterials = [], instanced = [];
	let tris = 0, gpuBytes = 0, draws = 0;
	// ground
	const gr = msg.ground;
	const tex = new THREE.DataTexture(gr.pixels, gr.width, gr.height, THREE.RGBAFormat, THREE.UnsignedByteType);
	tex.colorSpace = THREE.SRGBColorSpace; tex.flipY = false;
	tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearMipmapLinearFilter;
	tex.generateMipmaps = true; tex.anisotropy = state.profile === "phone" ? 2 : 4; tex.needsUpdate = true;
	ownTextures.push(tex);
	const gMat = new THREE.MeshStandardMaterial({ name: `ground:${sec.key}`, map: tex, color: 0xffffff, roughness: 0.97, metalness: 0.0 });
	patchGroundMaterial(gMat);
	ownMaterials.push(gMat);
	const groundMesh = new THREE.Mesh(SECTOR_GROUND_GEOM, gMat);
	groundMesh.name = `ground:${sec.key}`; groundMesh.receiveShadow = true; groundMesh.castShadow = false;
	group.add(groundMesh); draws++;
	gpuBytes += gr.pixels.byteLength + gr.width * gr.height * 4;
	const pMark1 = now(); prof.ground = pMark1 - pMark0;
	openingAttachSectorSkirt(sec, tex, group, ownGeometries, ownMaterials);
	await __by("ground");
	// buildings
	const bArr = msg.meshes.buildings;
	const bGeo = new THREE.BufferGeometry();
	bGeo.setAttribute("position", new THREE.BufferAttribute(bArr.position, 3));
	bGeo.setAttribute("normal", new THREE.BufferAttribute(bArr.normal, 3));
	bGeo.setAttribute("color", new THREE.BufferAttribute(bArr.color, 3));
	bGeo.setIndex(new THREE.BufferAttribute(bArr.index, 1));
	bGeo.computeBoundingBox(); bGeo.computeBoundingSphere();
	ownGeometries.push(bGeo);
	const bMesh = new THREE.Mesh(bGeo, state.materials.buildingMat);
	bMesh.name = `buildings:${sec.key}`; bMesh.castShadow = true; bMesh.receiveShadow = true;
	group.add(bMesh); tris += bArr.index.length / 3; draws++;
	gpuBytes += bArr.position.byteLength + bArr.normal.byteLength + bArr.color.byteLength + bArr.index.byteLength;
	// roads
	const rArr = msg.meshes.roads;
	const rGeo = new THREE.BufferGeometry();
	rGeo.setAttribute("position", new THREE.BufferAttribute(rArr.position, 3));
	rGeo.setAttribute("normal", new THREE.BufferAttribute(rArr.normal, 3));
	rGeo.setAttribute("color", new THREE.BufferAttribute(rArr.color, 3));
	rGeo.setIndex(new THREE.BufferAttribute(rArr.index, 1));
	rGeo.computeBoundingBox(); rGeo.computeBoundingSphere();
	ownGeometries.push(rGeo);
	const rMesh = new THREE.Mesh(rGeo, state.materials.roadMat);
	rMesh.name = `roads:${sec.key}`; rMesh.castShadow = false; rMesh.receiveShadow = true;
	group.add(rMesh); tris += rArr.index.length / 3; draws++;
	gpuBytes += rArr.position.byteLength + rArr.normal.byteLength + rArr.color.byteLength + rArr.index.byteLength;
	const pMark2 = now(); prof.static = pMark2 - pMark1;
	await __by("static");
	// instanced distinct V2 trees (selected real trees, baked far prototypes)
	const treesList = [];
	const addInstanced = async (hdrGroups, arrGroups, tag) => {
		for (let i = 0; i < hdrGroups.length; i++) {
			const h = hdrGroups[i], a = arrGroups[i];
			await __by("trees-group");
			const proto = state.prototypes[h.prototype];
			if (!proto) throw new Error("missing prototype " + h.prototype);
			const im = new THREE.InstancedMesh(proto, state.materials.treeMat, h.count);
			im.name = `${tag}:${h.prototype}:${sec.key}`;
			im.instanceMatrix = new THREE.InstancedBufferAttribute(a.matrices, 16);
			im.instanceMatrix.setUsage(THREE.StaticDrawUsage); im.instanceMatrix.needsUpdate = true;
			im.instanceColor = new THREE.InstancedBufferAttribute(a.colors, 3);
			im.instanceColor.setUsage(THREE.StaticDrawUsage); im.instanceColor.needsUpdate = true;
			im.castShadow = true; im.receiveShadow = true; im.frustumCulled = true;
			const mat4 = a.matrices, col = a.colors;
			const isPalm = h.prototype.indexOf("palm") === 0;
			for (let ti = 0; ti < h.count; ti++) {
				if ((ti & 127) === 127) await __by("trees");
				const o = ti * 16;
				const d = Math.hypot(mat4[o], mat4[o + 2]) || 4.5;
				const th = mat4[o + 5] || 6.0;
				const wx = x0 + mat4[o + 12], wz = z0 + mat4[o + 14];
				treesList.push({
					x: wx, z: wz, d: Math.max(2.8, d), h: Math.max(3.6, th),
					palm: isPalm, rot: Math.atan2(-mat4[o + 2], mat4[o]),
					tint: [col[ti * 3] || 1, col[ti * 3 + 1] || 1, col[ti * 3 + 2] || 1],
				});
				const key = `${Math.round(wx * 10)}|${Math.round(wz * 10)}`;
				state.bakedTrees.set(key, { im, idx: ti, orig: null });
			}
			im.computeBoundingSphere();
			group.add(im); instanced.push(im);
			tris += h.count * h.trianglesPerTree; draws++;
			gpuBytes += a.matrices.byteLength + a.colors.byteLength;
		}
	};
	await addInstanced(header.treeGroups || [], msg.treeGroups || [], "trees");
	const pMark3 = now(); prof.trees = pMark3 - pMark2;
	await __by("trees-done");
	// dense 3D forest canopy volume masses: 800 m spatial chunks with distance LOD
	// (detailed 3-lobe crowns near, cheap single-mass crowns far) and tight frustum culling;
	// broadleaf variants share one prototype shape with per-instance lobe deformation
	const fBytes = msg.forest, fDesc = header.forest;
	let forestMeshes = 0, forestDetailMeshes = 0;
	if (fBytes && fDesc && fDesc.count > 0) {
		const cntTotal = fDesc.count;
		const dv = new DataView(fBytes.buffer, fBytes.byteOffset, fBytes.byteLength);
		const chunkMap = new Map();
		for (let i = 0; i < cntTotal; i++) {
			if ((i & 1023) === 0) await __by("forest-parse");
			const o = i * 16;
			const x = dv.getUint16(o, true) * 0.05, z = dv.getUint16(o + 2, true) * 0.05;
			const r = dv.getUint16(o + 4, true) * 0.02;
			const bot = dv.getUint16(o + 6, true) * 0.02, top = dv.getUint16(o + 8, true) * 0.02;
			const seed = dv.getUint16(o + 10, true);
			const variant = dv.getUint8(o + 12) & 3;
			const tr = dv.getUint8(o + 13) / 128, tg = dv.getUint8(o + 14) / 128, tb = dv.getUint8(o + 15) / 128;
			state.forestStats.variants[variant]++;
			const kind = variant === 3 ? "palm" : "broad";
			const cx = x < 800 ? 0 : 1, cz = z < 800 ? 0 : 1;
			const ck = kind + ":" + cx + ":" + cz;
			let arr = chunkMap.get(ck);
			if (!arr) { arr = []; chunkMap.set(ck, arr); }
			arr.push(x, z, r, bot, top, seed, tr, tg, tb);
		}
		const thrNow = Math.max(FOREST_LOD.MIN_M, Math.min(FOREST_LOD.MAX_M, state.pose.y * FOREST_LOD.ALT_K));
		for (const [ck, arr] of chunkMap) {
			await __by("forest-chunk");
			const [kind, cxs, czs] = ck.split(":");
			const cnt = arr.length / 9;
			if (!cnt) continue;
			const geoD = state.forestProtos[kind].clone();
			const geoC = state.forestCheapProtos[kind].clone();
			const mat4 = new Float32Array(cnt * 16), col = new Float32Array(cnt * 3), aCanopy = new Float32Array(cnt * 4);
			let minx = 1e9, maxx = -1e9, minz = 1e9, maxz = -1e9, maxy = 0;
			for (let i = 0; i < cnt; i++) {
				if ((i & 1023) === 1023) await __by("forest");
				const b = i * 9;
				const x = arr[b], z = arr[b + 1], r = arr[b + 2], bot = arr[b + 3], top = arr[b + 4], seed = arr[b + 5];
				const ang = (seed / 65536) * Math.PI * 2;
				const ca = Math.cos(ang), sa = Math.sin(ang);
				const hgt = Math.max(0.5, top - bot);
				const o = i * 16;
				mat4[o] = ca * r; mat4[o + 1] = 0; mat4[o + 2] = -sa * r; mat4[o + 3] = 0;
				mat4[o + 4] = 0; mat4[o + 5] = hgt; mat4[o + 6] = 0; mat4[o + 7] = 0;
				mat4[o + 8] = sa * r; mat4[o + 9] = 0; mat4[o + 10] = ca * r; mat4[o + 11] = 0;
				mat4[o + 12] = x; mat4[o + 13] = bot; mat4[o + 14] = z; mat4[o + 15] = 1;
				col[i * 3] = arr[b + 6]; col[i * 3 + 1] = arr[b + 7]; col[i * 3 + 2] = arr[b + 8];
				const hsh = (seed * 2654435761) >>> 0;
				aCanopy[i * 4] = seed / 65536;
				aCanopy[i * 4 + 1] = (hsh & 1023) / 1023;
				aCanopy[i * 4 + 2] = ((hsh >>> 10) & 1023) / 1023;
				aCanopy[i * 4 + 3] = ((hsh >>> 20) & 1023) / 1023;
				minx = Math.min(minx, x - r); maxx = Math.max(maxx, x + r);
				minz = Math.min(minz, z - r); maxz = Math.max(maxz, z + r);
				maxy = Math.max(maxy, top);
			}
			const aAttr = new THREE.InstancedBufferAttribute(aCanopy, 4);
			geoD.setAttribute("aCanopy", aAttr);
			geoC.setAttribute("aCanopy", aAttr);
			const box = [x0 + minx, x0 + maxx, z0 + minz, z0 + maxz, maxy];
			const dx = state.pose.x < box[0] ? box[0] - state.pose.x : state.pose.x > box[1] ? state.pose.x - box[1] : 0;
			const dz = state.pose.z < box[2] ? box[2] - state.pose.z : state.pose.z > box[3] ? state.pose.z - box[3] : 0;
			const dy = state.pose.y > maxy ? state.pose.y - maxy : 0;
			const detail = Math.hypot(dx, dz, dy) < thrNow * (1 - FOREST_LOD.HYST);
			const im = new THREE.InstancedMesh(detail ? geoD : geoC, state.materials.forestMat, cnt);
			im.name = `forest:${kind}:${sec.key}:${cxs}${czs}`;
			im.instanceMatrix = new THREE.InstancedBufferAttribute(mat4, 16);
			im.instanceMatrix.setUsage(THREE.StaticDrawUsage);
			im.instanceColor = new THREE.InstancedBufferAttribute(col, 3);
			const bcx = (minx + maxx) / 2, bcz = (minz + maxz) / 2;
			const rad = Math.max(Math.hypot(maxx - bcx, maxy, maxz - bcz), Math.hypot(maxx - bcx, 0, maxz - bcz), 8);
			im.boundingSphere = new THREE.Sphere(new THREE.Vector3(bcx, maxy * 0.5, bcz), rad);
			im.castShadow = true; im.receiveShadow = false; im.frustumCulled = true; im.renderOrder = 1;
			ownGeometries.push(geoD, geoC);
			group.add(im); instanced.push(im);
			const cntTris = cnt * (detail ? FOREST_TRIS[kind] : FOREST_CHEAP_TRIS[kind]);
			tris += cntTris; draws++; forestMeshes++; if (detail) forestDetailMeshes++;
			gpuBytes += cnt * 23 * 4 + cnt * 20 * 3;
			state.forestStats.masses += cnt;
			state.forestStats.trianglesDetail += cnt * FOREST_TRIS[kind];
			state.forestStats.trianglesActive += cntTris;
			state.forestStats.chunks++;
			if (detail) state.forestStats.detailedChunks++;
			state.forestChunks.push({ mesh: im, geoD, geoC, kind, cnt, trisD: FOREST_TRIS[kind], trisC: FOREST_CHEAP_TRIS[kind], box, detail, sector: sec.key, meshTris: cntTris });
		}
	}
	const pMark4 = now(); prof.forest = pMark4 - pMark3;
	await __by("forest-done");
	// dense retained real tree records for runtime near V2 detail + flower accents
	const denseMsg = msg.denseTrees;
	const dense = denseMsg && denseMsg.count ? { x: denseMsg.x, z: denseMsg.z, h: denseMsg.h, d: denseMsg.d, seed: denseMsg.seed, flags: denseMsg.flags, count: denseMsg.count } : null;
	const pMark5 = now(); prof.dense = pMark5 - pMark4;
	await __by("roof");
	if (typeof openingDeferHeavyWork === "function") { try { await openingDeferHeavyWork(); } catch (_) {} }
	// rooftop diversity kit: batch embedded in this sector bundle, attached synchronously as a child
	// group so it inherits sector drop-in, visibility, shadows and reveal with no extra request
	let roof = null;
	if (state.roofKit && header.roofBatch) {
		const pMark6 = now();
		try {
			const roofGroup = state.roofKit.attachBatch(sec.key, header.roofBatch, group, meta);
			if (roofGroup && roofGroup.userData.roofKit) {
				const rk = roofGroup.userData.roofKit;
				roof = { instances: rk.count, solidTris: rk.solidTris, waterTris: rk.waterTris, draws: roofGroup.children.length };
				draws += roof.draws; tris += rk.solidTris + rk.waterTris;
				gpuBytes += rk.count * 40;
			}
		} catch (err) {
			ev("roof-attach-error", { key: sec.key, error: String((err && err.message) || err) });
		}
		prof.roof = now() - pMark6;
	}
	await __by("layers-attach");
	// ATLAS-SECTOR-HOOK:attach (next to roofKit.attachBatch)
	try {
		const _slStats = _atlasAttachSectorLayers(sec.key, group, { THREE, meta, header, state, sec, sectorKey: sec.key, assetBase: ASSET_BASE, getApi: function () { /* CENOTES:api */ try { return (typeof exposedApi !== "undefined" && exposedApi) || (typeof window !== "undefined" && window && window.atlasCity) || null; } catch (_) { return null; } } });
		if (_slStats) { draws += _slStats.draws || 0; tris += _slStats.triangles || 0; gpuBytes += _slStats.gpuBytes || 0; }
	} catch (err) { ev("sector-layer-error", { key: sec.key, phase: "attach", error: String((err && err.message) || err) }); }
	group.userData = { key: sec.key, stats: header.stats };
	return { group, tex, ownTextures, ownGeometries, ownMaterials, instanced, triangles: Math.round(tris), draws, gpuBytes, header, treesList, dense, roof, prof };
}
function scheduleReveal(sec, tReady) {
	if (state.assembly.startAt == null) state.assembly.startAt = tReady;
	const budget = baseLoadBudgetEnabled();
	const __heldRise = typeof openingHeldRise === "function" && openingHeldRise();
	// baseload=budget keeps the tile hidden until its reveal slot so geometry/texture upload
	// is frame-budgeted; with the flag off the pinned runtime shows it immediately. During the
	// held opening the default path keeps pinned builds (measured far faster than budget slices
	// on a slow renderer) and keeps the tile hidden for the frame-budgeted rise slot.
	sec.group.visible = !budget;
	if (__heldRise) sec.group.visible = false;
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
	const __openingRise = !!(state.openingHold && state.openingHold.active); /* ATLAS-OPENING-R3: during the held opening and its descent, arriving tiles wait for the frame-budgeted rise slot instead of snapping in */
	const lateArrival = !__openingRise && (state.ready || sec.attempts > 1 || (sec.firstRequestAt != null && tReady - sec.firstRequestAt > LATE_REVEAL_MS));
	if (lateArrival) {
		state.metrics.lateSettles = (state.metrics.lateSettles || 0) + 1;
		ev("sector-late-settled", { key: sec.key, attempt: sec.attempts, waitedMs: Math.round(tReady - (sec.firstRequestAt || tReady)) });
		settleNow(sec, now(), "late");
		return;
	}
	if (state.slowFrameDetected && !__openingRise) {
		ev("assembly-skipped-slow-frame", { key: sec.key, lastRenderMs: lastRender });
		settleNow(sec, now(), "slow-frame");
		return;
	}
	sec.revealAt = state.assembly.startAt + sec.waveDelayMs;
	sec.status = "waiting";
	emitRevealProgress("schedule", false);
	if (!__openingRise && tReady >= sec.revealAt) startSettle(sec, tReady);
}
function startSettle(sec, t) {
	if (!sec.group) { settleNow(sec, t, "no-group"); return; }
	state.shadowDirty = true;
	sec.status = "settling";
	sec.settleStart = t;
	sec.settleFrom = -14;
	const __settleHeld = typeof openingHeldRise === "function" && openingHeldRise();
	if (baseLoadBudgetEnabled() || __settleHeld) sec.group.position.y = -14;
	sec.group.visible = true;
	beginFallbackCrossfade(sec, t, { settle: true, duration: OPENING_FALLBACK_SETTLE_MS, fromU: OPENING_FALLBACK_SETTLE_FROM_U });
	state.assembly.active = true;
	// ATLAS-SMOOTH-LOAD: with baseload=budget release this sector's ready layer roots exactly
	// as its base group starts rising from -14; their world drop becomes zero, so tile and
	// layers ride the same 680 ms rise. Flag off keeps pinned independent layer reveal.
	if (baseLoadBudgetEnabled()) {
		try { if (typeof _atlasReleaseSectorLayerReveals === "function") _atlasReleaseSectorLayerReveals(sec.key, "base-reveal"); } catch (_) {}
	}
	if (!baseLoadBudgetEnabled() && __settleHeld) {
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
	if (sec.fallbackFade) updateFallbackFadeProgress(sec, t); else beginFallbackCrossfade(sec, t, { duration: OPENING_FALLBACK_FADE_MS, fromU: 0 });
	if (baseLoadBudgetEnabled()) {
		try { if (typeof _atlasReleaseSectorLayerReveals === "function") _atlasReleaseSectorLayerReveals(sec.key, "base-settled"); } catch (_) {}
	}
	if (!baseLoadBudgetEnabled() && typeof openingHeldRise === "function" && openingHeldRise()) {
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
			if (sec.fallbackFade) updateFallbackFadeProgress(sec, t); else beginFallbackCrossfade(sec, t, { duration: OPENING_FALLBACK_FADE_MS, fromU: 0 });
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
	const __heldPace = (typeof openingHeldRise === "function" && openingHeldRise());
	if (__heldPace && !baseLoadBudgetEnabled()) {
		// ATLAS-OPENING-R3: during the held opening, due tiles start outward from the held
		// camera, at most one per frame; the tile/geometry upload of a new tile never stacks.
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
			const __holdRank = new Map();
			if (state.openingPlan && Array.isArray(state.openingPlan.holdOrder)) state.openingPlan.holdOrder.forEach((k, i) => __holdRank.set(k, i));
			due.sort((a, b) => {
				const ra = __holdRank.has(a.key) ? __holdRank.get(a.key) : Infinity, rb = __holdRank.has(b.key) ? __holdRank.get(b.key) : Infinity;
				if (ra !== rb) return ra - rb;
				const ad = rectDistToPoint(a.meta.bounds, px, pz), bd = rectDistToPoint(b.meta.bounds, px, pz);
				return ad !== bd ? ad - bd : a.rank - b.rank;
			});
		}
		if (due.length) {
			startSettle(due[0], t); if (due.length > 1) animating = true; /* ATLAS-OPENING-R3: one budgeted tile start per frame, never an instant slow-held pop */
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
	} else if (baseLoadBudgetEnabled()) {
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
// ------------------------------------------------------------------ provisional coverage for missing sectors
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
function checkReady(t) {
	if (!state.sectionStates) return;
	const all = [...state.sectionStates.values()];
	if (!all.length) return;
	// Interactive as soon as the visible foreground sectors are resolved (loaded and
	// revealed, or permanently failed after bounded retries); the remaining sectors keep
	// streaming behind the live controls without blocking the first interaction.
	if (!state.ready) {
		const pri = state.priorityKeys && state.priorityKeys.size ? all.filter((s) => state.priorityKeys.has(s.key)) : all;
		const permFailed = (s) => s.status === "failed" && s.attempts >= MAX_ATTEMPTS;
		const done = pri.length > 0 && pri.every((s) => (s.group && (s.status === "active" || s.status === "settling" || s.status === "waiting")) || permFailed(s));
		if (done) {
			state.ready = true;
			const failedPri = pri.filter(permFailed).map((s) => s.key);
			state.failedPriority = failedPri.length > 0;
			state.stalled = state.failedPriority;
			if (state.failedPriority) ev("ready-degraded", { failedPriority: failedPri });
			state.metrics.readyAt = now();
			state.metrics.readySnapshot = {
				sectorsSettled: pri.filter((s) => s.status === "active").length, sectorsRevealed: pri.filter((s) => s.group).length, sectorsLoaded: state.loadedSectors, totalSectors: all.length,
				bytesTiles: state.metrics.bytesFetchedTiles, requestsCompleted: state.metrics.requestsCompleted,
				priorityKeys: [...(state.priorityKeys || [])], failedPriority: failedPri, msSinceModuleStart: Math.round(state.metrics.readyAt),
			};
			ev("ready", { loaded: state.loadedSectors, readySectors: pri.length, total: all.length, bytesFetchedTiles: state.metrics.bytesFetchedTiles, bytesFetchedTileBodies: state.metrics.bytesFetchedTileBodies || 0, bytesDecodedTiles: state.metrics.bytesDecodedTiles || 0, requestsStarted: state.metrics.requestsStarted, requestsCompleted: state.metrics.requestsCompleted, retries: state.metrics.retries, failedPriority: failedPri.length, ms: Math.round(state.metrics.readyAt) });
			$("#boot").classList.add("hidden");
			if (state.restoring) {
				state.restoring = false;
				state.metrics.contextRestoredCount++;
				state.metrics.restoreMs = Math.round(now() - (state.restoreStartedAt || now()));
				ev("restore-ready", { ms: state.metrics.restoreMs, sectors: state.loadedSectors, failedPriority: failedPri.length });
				try { $("#toast").classList.remove("show"); } catch (_) {}
			}
			requestRender();
			pumpLoad();
			clearTimeout(state.fallbackTimer);
			state.fallbackTimer = setTimeout(() => { state.fallbackTimer = 0; requestRender(); }, FALLBACK_PENDING_MS + 30);
		}
	}
	if (!state.metrics.completeAt) {
		const permFailed = (s) => s.status === "failed" && s.attempts >= MAX_ATTEMPTS;
		const allResolved = all.every((s) => s.status === "active" || permFailed(s));
		if (allResolved) {
			state.metrics.completeAt = now();
			state.allSettled = true;
			ev("all-settled", { sectors: all.length, loaded: state.loadedSectors, failed: all.filter(permFailed).length, bytesFetchedTiles: state.metrics.bytesFetchedTiles, bytesFetchedTileBodies: state.metrics.bytesFetchedTileBodies || 0, bytesDecodedTiles: state.metrics.bytesDecodedTiles || 0, requestsStarted: state.metrics.requestsStarted, requestsCompleted: state.metrics.requestsCompleted, requestsFailed: state.metrics.requestsFailed, retries: state.metrics.retries, ms: Math.round(state.metrics.completeAt) });
			requestRender();
		}
	}
}
function failedSectorList() {
	return [...(state.sectionStates ? state.sectionStates.values() : [])].filter((s) => s.status === "failed" && s.attempts >= MAX_ATTEMPTS);
}
function updateRetryNotice() {
	const el = $("#loadStatus"), msg = $("#loadStatusMsg"), btn = $("#btn-retry");
	if (!el || !msg || !btn) return;
	const failed = failedSectorList();
	const active = failed.length > 0 || state.retrying;
	if (!active) {
		el.hidden = true;
		el.classList.remove("show");
		el.dataset.state = "hidden";
		return;
	}
	const C = COPY[state.language] || COPY.en;
	const coreFail = failed.some((s) => state.priorityKeys && state.priorityKeys.has(s.key));
	el.hidden = false;
	el.classList.add("show");
	btn.textContent = C.retry;
	if (failed.length) {
		msg.textContent = C.loadFailed(failed.length, coreFail);
		btn.disabled = false;
		btn.removeAttribute("aria-disabled");
		btn.setAttribute("aria-label", C.retry + (state.language === "es" ? " — cargar de nuevo los sectores fallidos" : " — reload failed sectors"));
		el.dataset.state = "failed";
	} else {
		msg.textContent = C.retrying;
		btn.disabled = true;
		btn.setAttribute("aria-disabled", "true");
		btn.setAttribute("aria-label", C.retrying);
		el.dataset.state = "retrying";
	}
}
function renderLoadError() {
	updateRetryNotice();
}
function retryFailed() {
	const failed = failedSectorList();
	if (!failed.length) { updateRetryNotice(); return; }
	ev("retry-all", { failed: failed.map((s) => s.key) });
	state.retrying = true;
	state.retryPendingKeys = new Set(failed.map((s) => s.key));
	for (const sec of failed) {
		clearTimeout(sec.retryTimer); sec.retryTimer = 0;
		sec.status = "idle"; sec.attempts = 0; sec.failedReason = null; sec.failedAt = null;
		state.retryQueue.push(sec.key);
	}
	state.failedSectors = [];
	state.stalled = false;
	state.failedPriority = false;
	updateRetryNotice();
	pumpLoad();
	requestRender();
}

// ------------------------------------------------------------------ pose, apply, UI projection
function applyPose() {
	const v = state.view;
	if (!v) return;
	const p = state.pose;
	const h = p.headingDeg * Math.PI / 180, pt = p.pitchDeg * Math.PI / 180;
	const cp = Math.cos(pt);
	const dir = new THREE.Vector3(Math.sin(h) * cp, Math.sin(pt), -Math.cos(h) * cp);
	const cam = v.camera;
	cam.position.set(p.x, p.y, p.z);
	cam.lookAt(p.x + dir.x, p.y + dir.y, p.z + dir.z);
	cam.near = Math.max(1.2, Math.min(14, p.y * 0.006));
	cam.far = 70000;
	cam.updateProjectionMatrix();
	cam.updateMatrixWorld(true);
	cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
	// P2 shared clock time + altitude-adaptive aerial haze (clear readable city, hazy horizon)
	if (!state.world.light) refreshWorld(true);
	applyWorldTimeUniforms();
	const fogNear = 1400 + 3.2 * p.y;
	const fogFar = 6500 + 12.0 * p.y;
	v.scene.fog.near = fogNear; v.scene.fog.far = fogFar;
	if (state.world.palette) setThreeColor(v.scene.fog.color, state.world.palette.haze);
	v.sky.position.copy(cam.position);
	// ocean / horizon uniforms
	const oc = v.oceanMat.uniforms;
	oc.uFogNear.value = fogNear; oc.uFogFar.value = fogFar; oc.uCamPos.value.copy(cam.position);
	const hc = v.horizonMat.uniforms;
	hc.uFogNear.value = fogNear; hc.uFogFar.value = fogFar; hc.uCamPos.value.copy(cam.position);
	// key light (sun by day/sunset, moon after dark) + shadow frustum around readable foreground
	const focus = new THREE.Vector3(p.x + dir.x * 80, 0, p.z + dir.z * 80);
	const dist = Math.max(900, Math.min(2600, p.y * 1.5));
	const keyDir = state.world.light ? state.world.light.keyDir : SUN_DIR;
	v.sun.target.position.copy(focus);
	v.sun.position.copy(focus).addScaledVector(keyDir, dist);
	v.sun.target.updateMatrixWorld();
	const half = Math.max(120, Math.min(600, p.y * 0.85));
	const sc = v.sun.shadow.camera;
	sc.left = -half; sc.right = half; sc.top = half; sc.bottom = -half;
	sc.near = Math.max(10, dist - 1500); sc.far = dist + 2600;
	sc.updateProjectionMatrix();
	// Conditional shadow-map refresh: exact at rest, throttled during motion while the
	// previous frustum still covers the camera focus and resolution stays representative.
	const moving = !!(state.flight || state.transition || state.inertia || (state.assembly && state.assembly.active));
	const lastSh = state.shadowState;
	let shadowNeed = !lastSh;
	if (lastSh) {
		const dx = focus.x - lastSh.x, dz = focus.z - lastSh.z;
		const minHalf = Math.min(lastSh.half, half);
		if (moving) {
			if (Math.hypot(dx, dz) > minHalf * 0.30) shadowNeed = true;
			if (half > lastSh.half * 1.12 || half < lastSh.half * 0.72) shadowNeed = true;
		} else if (Math.hypot(dx, dz) > 0.05 || Math.abs(half - lastSh.half) > 0.05 || Math.abs(dist - lastSh.dist) > 0.5) {
			shadowNeed = true;
		}
	}
	state.pendingShadow = { x: focus.x, z: focus.z, half, dist };
	if (shadowNeed) state.shadowDirty = true;
	if (state.assembly && state.assembly.active) state.shadowDirty = true;
	if (state.nearUniforms) state.nearUniforms.uNearCam.value.set(p.x, p.y, p.z);
	updateNearDetail(false);
	updateForestLod();
	updateAmbientLife();
	updateAreaPin();
	updateCompass();
	// ATLAS-SECTOR-HOOK:update-camera
	try { _atlasUpdateSectorLayers(v.camera, state); } catch (err) { ev("sector-layer-error", { phase: "update", error: String((err && err.message) || err) }); }
	/* FRONTAGES:update */
	try { updateFrontagesCells(v.camera, state); } catch (_) {}
	/* ARCHITECTURE:update */
	try { updateArchitectureCells(v.camera, state); } catch (_) {}
	/* CANOPY-LAYER:update */
	if (state.canopyLayer && typeof state.canopyLayer.update === "function") state.canopyLayer.update(cam, p);
	/* ROOF-CLUTTER:update */
	try { updateRoofClutter(cam, state); } catch (_) {}
	if (frameHook) frameHook();
}
const _projVec = new THREE.Vector3();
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

function markActiveView(id) {
	const def = VIEW_DEFS[id] || VIEW_DEFS.city;
	state.activeView = id;
	state.level = def.level;
	state.activeArea = def.area;
	updateNavUI();
	updateAreaPin();
}

// ------------------------------------------------------------------ render loop
function requestRender() {
	state.dirty = true;
	if (state.hidden || state.contextLost) return;
	// ATLAS-OPENING-R3: on a very slow display cadence during the held pre-roll, coalesce render
	// requests to one every 3500 ms so worker decode, build and layer attach work run between
	// multi-second software frames; real 60 fps and motion/input render immediately.
	if (state.openingSlowFrame && state.openingHold && state.openingHold.active && !state.openingHold.motion && !state.openingHold.quiescing && !state.openingSlowRenderNow && typeof setTimeout === "function") {
		if (!state.openingSlowRenderTimer) state.openingSlowRenderTimer = setTimeout(function () { state.openingSlowRenderTimer = 0; state.openingSlowRenderNow = true; try { requestRender(); } finally { state.openingSlowRenderNow = false; } }, 3500);
		return;
	}
	// an immediate render (input/flight/tile) owns the next frame; ambient resumes after it
	if (state.ambient.timer) { clearTimeout(state.ambient.timer); state.ambient.timer = 0; }
	if (state.ambient.rafId) { cancelAnimationFrame(state.ambient.rafId); state.ambient.rafId = 0; }
	if (state.loop.running) return;
	state.loop.running = true;
	state.loop.rafId = requestAnimationFrame(tick);
}
function requestRenderCoalesced(minMs = 160) {
	// Background tile arrivals coalesce into a bounded refresh cadence so streaming
	// never blocks worker decode or input with a render per tile.
	if (state.hidden || state.contextLost) return;
	const since = now() - (state.lastRenderAt || 0);
	if (since >= minMs) { requestRender(); return; }
	if (state.loadRenderTimer) return;
	state.loadRenderTimer = setTimeout(() => {
		state.loadRenderTimer = 0;
		requestRender();
	}, Math.max(16, Math.ceil(minMs - since)));
}
function needsMore(nowMs) {
	if (state.openingCtl && state.openingCtl.isActive() && !state.openingCtl.isWaiting()) {
		if (typeof openingStrictMotionGate === "function" && openingStrictMotionGate()) return true;
		if (typeof state.openingCtl.isPreRoll === "function" && state.openingCtl.isPreRoll()) {
			if (state.assembly && state.assembly.active) return true;
			try { const sl = _atlasSectorLayerState(); if (sl && ((sl.revealing || 0) > 0 || (sl.revealQueued || 0) > 0)) return true; } catch (_) {}
			return false;
		}
		return true;
	}
	if (state.flight || state.transition || state.inertia) return true;
	if (state.assembly.active) return true;
	for (const s of state.sectionStates ? state.sectionStates.values() : []) if (s.status === "waiting" || s.status === "settling") return true;
	return false;
}
function tick(rafNow) {
	state.loop.running = false; state.loop.rafId = 0;
	if (state.hidden || state.contextLost) return;
	if (state.viewBuilding) { state.dirty = true; return; } /* ATLAS-SMOOTH-LOAD */
	const __openingTickStart = now();
	const t = __openingTickStart;
	advanceWorldSim(t);
	updateAnimations(t);
	renderFrame(t);
	if (typeof openingRecordFrameWork === "function") { try { openingRecordFrameWork(__openingTickStart, now(), rafNow); } catch (_) {} }
	// ATLAS-SECTOR-HOOK:yield
	if (needsMore(t)) {
		/* ATLAS-OPENING-R3: on a very slow display cadence during the held pre-roll, render requests
		coalesce inside requestRender (one every 3500 ms) so worker decode, build and layer attach
		work can run between multi-second software frames; real 60 fps keeps the immediate loop. */
		if (typeof _atlasSectorHookNeedsYield === "function" && _atlasSectorHookNeedsYield()) setTimeout(function () { requestRender(); }, 0);
		else requestRender();
	}
	else {
		state.dirty = false;
		if (state.ambient.running) { state.ambient.lastScheduleAt = now(); scheduleAmbient(); }
		else syncAmbient();
	}
	if (state.openingHold && state.openingHold.active && state.openingCtl && state.openingCtl.isActive() && typeof state.openingCtl.isPreRoll === "function" && state.openingCtl.isPreRoll() && !state.openingHoldWarmTimer) {
		state.openingHoldWarmTimer = setTimeout(function () { state.openingHoldWarmTimer = 0; if (state.openingCtl && state.openingCtl.isActive()) requestRender(); }, state.openingSlowFrame ? 3500 : 250);
	}
	updateReviewPanel();
}
function updateAnimations(t) {
	updateOpening(t);
	// flight or view transition
	const tr = state.flight || state.transition;
	if (tr) {
		const u = (t - tr.startAt) / 1000 / tr.path.durationS;
		if (u >= 1) {
			state.pose = clampPose(tr.path.at(1));
			if (state.flight) {
				const wasTour = state.flight.kind === "tour";
				ev("flight-end", { kind: state.flight.kind, durationS: tr.path.durationS });
				state.flight = null;
				if (wasTour) { state.metrics.tourCompleted++; markActiveView("city"); }
				populateDashboard();
				announceMap();
			} else {
				const trReason = state.transition.reason || null;
				state.transition = null;
				if (tr.targetView) markActiveView(tr.targetView);
				ev("transition-end", { view: tr.targetView || null, reason: trReason });
				announceMap();
			}
		} else {
			state.pose = clampPose(tr.path.at(u));
			if (state.transition) state.activeView = null;
		}
	}
	// pan inertia
	if (state.inertia && !tr) {
		const dt = Math.min(0.05, Math.max(0.001, (t - state.inertia.lastAt) / 1000));
		state.inertia.lastAt = t;
		const nx = state.pose.x + state.inertia.vx * dt, nz = state.pose.z + state.inertia.vz * dt;
		const cand = clampPose({ ...state.pose, x: nx, z: nz });
		const clampedShift = Math.hypot(cand.x - nx, cand.z - nz);
		state.pose = cand;
		if (clampedShift > 0.5) state.inertia = null;
		const decay = Math.exp(-dt * 3.4);
		if (state.inertia) { state.inertia.vx *= decay; state.inertia.vz *= decay; if (Math.hypot(state.inertia.vx, state.inertia.vz) < 25) state.inertia = null; }
	}
	updateAssembly(t);
}
function renderFrame(t) {
	const v = state.view;
	if (!v || state.contextLost || state.hidden) return;
	applyPose();
	updateFallbackCoverage();
	updateFallbackCrossfades(t);
	const shadowUpdated = !!state.shadowDirty;
	if (shadowUpdated) { v.renderer.shadowMap.needsUpdate = true; state.shadowDirty = false; }
	const r0 = now();
	if (state.grade && state.grade.active && state.grade.render) state.grade.render(v, t); else v.renderer.render(v.scene, v.camera); /* ATLAS-GRADE:render */
	const r1 = now();
	if (shadowUpdated) {
		if (state.pendingShadow) state.shadowState = { ...state.pendingShadow };
		state.metrics.shadowUpdates = (state.metrics.shadowUpdates || 0) + 1;
	}
	state.metrics.renderCalls++;
	state.metrics.frames++;
	if (state.hidden) state.metrics.rendersDuringHidden++;
	const dtRender = r1 - r0;
	if (dtRender > 80 && state.metrics.slowRenders.length < 40) state.metrics.slowRenders.push({ t: Math.round(r0), ms: Math.round(dtRender * 10) / 10, tris: v.renderer.info.render.triangles, calls: v.renderer.info.render.calls });
	state.metrics.renderTimesMs.push(Math.round(dtRender * 100) / 100);
	state.lastRenderDurationMs = dtRender;
	if (state.metrics.renderTimesMs.length > 240) state.metrics.renderTimesMs.shift();
	if (state.lastRenderAt) {
		state.metrics.frameIntervals.push(Math.round((t - state.lastRenderAt) * 10) / 10);
		if (state.metrics.frameIntervals.length > 240) state.metrics.frameIntervals.shift();
	}
	state.lastRenderAt = t;
	const info = v.renderer.info.render;
	state.metrics.lastTriangles = info.triangles; state.metrics.lastDrawCalls = info.calls;
	state.metrics.peakTriangles = Math.max(state.metrics.peakTriangles, info.triangles);
	state.metrics.peakDrawCalls = Math.max(state.metrics.peakDrawCalls, info.calls);
	if (state.metrics.firstPaintAt == null) {
		state.metrics.firstPaintAt = now();
		ev("first-paint", { ms: Math.round(now()), triangles: info.triangles, calls: info.calls });
		if (typeof openingFallbackPending === "function" && openingFallbackPending()) state.bootHideDeferred = true;
		else $("#boot").classList.add("hidden");
	}
	if (state.bootHideDeferred && !(typeof openingFallbackPending === "function" && openingFallbackPending())) {
		state.bootHideDeferred = false;
		$("#boot").classList.add("hidden");
	}
	if (state.metrics.firstGeographyAt == null) {
		for (const sec of state.sectionStates ? state.sectionStates.values() : []) {
			if (sec.group && sec.group.visible && sec.group.position.y > -10) {
				state.metrics.firstGeographyAt = now();
				ev("first-geography", { key: sec.key, ms: Math.round(now()) });
				break;
			}
		}
	}
	if (state.metrics.firstGeometryFrameAt == null) {
		for (const sec of state.sectionStates ? state.sectionStates.values() : []) {
			if (sec.group && sec.group.visible && sec.group.position.y > -10 && sec.group.children.length) {
				state.metrics.firstGeometryFrameAt = now();
				ev("first-geography-frame", { key: sec.key, ms: Math.round(now()), triangles: info.triangles, calls: info.calls });
				break;
			}
		}
	}
}

// ------------------------------------------------------------------ camera math for interaction
const ORBIT_YAW_DEG_PER_PX = 0.4;
const ORBIT_TILT_DEG_PER_PX = 0.26;
const TWO_TILT_DEG_PER_PX = 0.18;
function canvasMetrics() {
	const canvas = state.view ? state.view.canvas : null;
	if (canvas) {
		const r = canvas.getBoundingClientRect();
		if (r.width > 0 && r.height > 0) return { left: r.left, top: r.top, width: r.width, height: r.height };
	}
	return { left: 0, top: 0, width: window.innerWidth || 1, height: window.innerHeight || 1 };
}
function canvasNDC(clientX, clientY) {
	const r = canvasMetrics();
	return [((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1];
}
function rayFromNDC(ndcX, ndcY) {
	if (!state.view) return null;
	const cam = state.view.camera;
	cam.updateMatrixWorld(true);
	const origin = cam.position.clone();
	const p = new THREE.Vector3(ndcX, ndcY, 0.5).unproject(cam);
	const dir = p.sub(origin).normalize();
	return { origin, dir };
}
function groundHitNDC(ndcX, ndcY) {
	const ray = rayFromNDC(ndcX, ndcY);
	if (!ray) return null;
	const { origin, dir } = ray;
	if (dir.y > -1e-4) return null;
	const t = -origin.y / dir.y;
	return { x: origin.x + dir.x * t, z: origin.z + dir.z * t };
}
function groundOffsetPerMetre(ndcX, ndcY) {
	// offset from camera ground point to the ground point seen at NDC, per metre of altitude
	const ray = rayFromNDC(ndcX, ndcY);
	if (!ray) return null;
	const { dir } = ray;
	if (dir.y > -1e-4) return null;
	const k = 1 / (-dir.y);
	return { x: dir.x * k, z: dir.z * k };
}
// Pose-based ray helpers: depend only on pose + viewport aspect, never on a stale rendered camera.
// They make every input event anchor against the current pose even before the next rAF render.
function poseRayDir(p, nx, ny) {
	const r = canvasMetrics();
	const aspect = r.width / Math.max(1, r.height);
	const h = p.headingDeg * Math.PI / 180, pt = p.pitchDeg * Math.PI / 180;
	const cp = Math.cos(pt), sp = Math.sin(pt);
	const fx = Math.sin(h) * cp, fy = sp, fz = -Math.cos(h) * cp;
	const rx = Math.cos(h), ry = 0, rz = Math.sin(h);
	const ux = ry * fz - rz * fy, uy = rz * fx - rx * fz, uz = rx * fy - ry * fx;
	const halfH = Math.tan(FOV_DEG * Math.PI / 360);
	const halfW = halfH * aspect;
	const dx = fx + rx * nx * halfW + ux * ny * halfH;
	const dy = fy + ry * nx * halfW + uy * ny * halfH;
	const dz = fz + rz * nx * halfW + uz * ny * halfH;
	const len = Math.hypot(dx, dy, dz) || 1;
	return { x: dx / len, y: dy / len, z: dz / len };
}
function groundOffsetPose(p, nx, ny) {
	const d = poseRayDir(p, nx, ny);
	if (!(d.y < -1e-5)) return null;
	const k = 1 / (-d.y);
	return { x: d.x * k, z: d.z * k };
}
function groundHitPose(p, nx, ny) {
	const k = groundOffsetPose(p, nx, ny);
	if (!k) return null;
	return { x: p.x + p.y * k.x, z: p.z + p.y * k.z };
}
function panByScreenPixels(dx, dy) {
	if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return false;
	const p = state.pose;
	const r = canvasMetrics();
	const k0 = groundOffsetPose(p, 0, 0);
	const k1 = groundOffsetPose(p, (2 * dx) / r.width, -(2 * dy) / r.height);
	if (!k0 || !k1) return false;
	state.pose = clampPose({ ...p, x: p.x - p.y * (k1.x - k0.x), z: p.z - p.y * (k1.z - k0.z) });
	return true;
}
function zoomAnchored(ndcX, ndcY, factor, reason) {
	const p = state.pose;
	let anchor = groundHitPose(p, ndcX, ndcY);
	let k = groundOffsetPose(p, ndcX, ndcY);
	if (!anchor || !k) { anchor = groundHitPose(p, 0, 0); k = groundOffsetPose(p, 0, 0); }
	const newAlt = Math.max(CLAMP.minAltM, Math.min(CLAMP.maxAltM, p.y * factor));
	if (!anchor || !k) return false;
	const next = clampPose({ ...p, x: anchor.x - newAlt * k.x, y: newAlt, z: anchor.z - newAlt * k.z });
	state.pose = next;
	return true;
}
function beginInteraction(kind) {
	state.metrics.inputEvents++;
	state.lastInputAt = now();
	if (state.openingCtl && state.openingCtl.isActive()) stopOpening(kind);
	if (state.flight) { ev("flight-interrupted", { kind: state.flight.kind, atMs: Math.round(now()) }); state.flight = null; state.metrics.flightInterrupted = (state.metrics.flightInterrupted || 0) + 1; populateDashboard(); }
	if (state.transition) { ev("transition-interrupted", { view: state.transition.targetView || null, reason: state.transition.reason || null }); state.transition = null; }
	state.inertia = null;
	suppressAssembly(kind);
	ev("input", { kind });
}

// ------------------------------------------------------------------ pointer / wheel / keyboard
function pointerPixels() { return [...state.pointers.values()]; }
function twoPointerInfo() {
	const pts = pointerPixels();
	if (pts.length < 2) return null;
	const a = pts[0], b = pts[1];
	const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
	return { midClient: [mx, my], dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), angle: Math.atan2(b.y - a.y, b.x - a.x) };
}
function makeDragState(e, mode) {
	const ndc = canvasNDC(e.clientX, e.clientY);
	const anchor = mode === "orbit" ? null : groundHitPose(state.pose, ndc[0], ndc[1]);
	return {
		mode, anchor, pivot: mode === "orbit" ? groundTargetFromPose(state.pose) : null,
		lastX: e.clientX, lastY: e.clientY, lastT: now(), px: e.clientX, py: e.clientY,
		vx: 0, vz: 0, pointerId: e.pointerId, moved: false,
	};
}
function makePinchState() {
	const info = twoPointerInfo();
	if (!info) return null;
	const basePose = { ...state.pose };
	const ndc = canvasNDC(info.midClient[0], info.midClient[1]);
	return {
		basePose, baseDist: info.dist, baseAngle: info.angle, baseMid: [info.midClient[0], info.midClient[1]],
		// The ground point grabbed at gesture start stays under the current finger midpoint for the
		// whole gesture (twist + pinch + parallel slide/tilt) and is recomputed from the baseline
		// pose each event, so sequential per-finger pointermove events never accumulate drift.
		baseAnchor: groundHitPose(basePose, ndc[0], ndc[1]),
		lastAngle: info.angle, angleAccum: 0,
		tiltBasePitch: basePose.pitchDeg, tiltBaseY: info.midClient[1],
		zoomBaseAlt: basePose.y, zoomBaseDist: info.dist,
		moved: false,
	};
}
function applyTwoFinger(pose0, info, pg) {
	const base = pg.basePose;
	// Unwrap and accumulate the finger-pair rotation so one continuous gesture can spin past
	// +-180 deg in either direction; the transform below is evaluated from the gesture baseline.
	let dStep = info.angle - (pg.lastAngle != null ? pg.lastAngle : pg.baseAngle);
	while (dStep > Math.PI) dStep -= 2 * Math.PI;
	while (dStep < -Math.PI) dStep += 2 * Math.PI;
	pg.lastAngle = info.angle;
	pg.angleAccum = (pg.angleAccum || 0) + dStep;
	const dxMid = info.midClient[0] - pg.baseMid[0];
	const dyMid = info.midClient[1] - pg.baseMid[1];
	const dAng = pg.angleAccum;
	// Tilt/zoom clamp: when the fingers pull past a limit, rebase that axis to the limit at
	// the current finger position so reversing direction responds immediately (no dead zone).
	const pitchTarget = pg.tiltBasePitch - (info.midClient[1] - pg.tiltBaseY) * TWO_TILT_DEG_PER_PX;
	const pitch = Math.max(CLAMP.minPitchDeg, Math.min(CLAMP.maxPitchDeg, pitchTarget));
	if (pitch !== pitchTarget) { pg.tiltBasePitch = pitch; pg.tiltBaseY = info.midClient[1]; }
	const altTarget = pg.zoomBaseAlt * (pg.zoomBaseDist / Math.max(1, info.dist));
	const alt = Math.max(CLAMP.minAltM, Math.min(CLAMP.maxAltM, altTarget));
	if (alt !== altTarget) { pg.zoomBaseAlt = alt; pg.zoomBaseDist = info.dist; }
	const heading = base.headingDeg - dAng * 180 / Math.PI;
	const distFactor = pg.baseDist / Math.max(1, info.dist);
	const wantTilt = Math.abs(pitch - base.pitchDeg) > 1e-5 || Math.abs(info.midClient[1] - pg.baseMid[1]) > 0.01;
	const wantRot = Math.abs(dAng) > 1e-5;
	const wantZoom = Math.abs(distFactor - 1) > 1e-5;
	const wantPan = Math.abs(dxMid) > 0.01;
	const moved = !!(wantTilt || wantRot || wantZoom || wantPan);
	if (!moved) return { pose: pose0, moved: false, dxMid, dyMid, dAngDeg: 0, distFactor: 1 };
	const ndc = canvasNDC(info.midClient[0], info.midClient[1]);
	let placed = null;
	if (pg.baseAnchor) {
		const k = groundOffsetPose({ ...base, headingDeg: heading, pitchDeg: pitch, y: alt }, ndc[0], ndc[1]);
		if (k) placed = clampPose({ ...base, headingDeg: heading, pitchDeg: pitch, y: alt, x: pg.baseAnchor.x - alt * k.x, z: pg.baseAnchor.z - alt * k.z });
	}
	if (!placed) {
		// Midpoint above the horizon (or sky start): keep the grabbed ground target fixed if
		// possible and still apply heading/pitch/altitude plus the camera-relative slide.
		const t = groundTargetFromPose(pose0);
		let tx = t.x, tz = t.z;
		if (Math.abs(dxMid) > 0.01) {
			const r = canvasMetrics();
			const k0 = groundOffsetPose(base, 0, 0);
			const k1 = groundOffsetPose(base, (2 * dxMid) / Math.max(1, r.width), 0);
			if (k0 && k1) { tx -= base.y * (k1.x - k0.x); tz -= base.y * (k1.z - k0.z); }
		}
		placed = clampPose(poseFromTarget([tx, tz], alt, heading, pitch));
	}
	return { pose: placed, moved, dxMid, dyMid, dAngDeg: dAng * 180 / Math.PI, distFactor };
}
function bindCanvasEvents(canvas) {
	canvas.addEventListener("contextmenu", (e) => e.preventDefault());
	canvas.addEventListener("pointerdown", (e) => {
		if (state.openingCtl && state.openingCtl.isActive()) stopOpening("pointer");
		let mode = "pan";
		if (e.pointerType === "mouse") {
			const mod = !!(e.ctrlKey || e.metaKey || e.shiftKey || e.altKey);
			if (e.button === 2 || (e.button === 0 && mod)) mode = "orbit";
			else if (e.button === 0) mode = "pan";
			else return;
			if (state.pointers.size > 0) return;
		}
		e.preventDefault();
		const pad = $("#navPad");
		if (pad && !pad.hidden) setNavPadOpen(false);
		try { canvas.focus({ preventScroll: true }); } catch (_) { canvas.focus(); }
		beginInteraction("pointer");
		try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
		state.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, pointerType: e.pointerType || "mouse" });
		state.metrics.pointerEvents++;
		if (state.pointers.size >= 2) {
			state.pinch = makePinchState();
			state.drag = null;
			state.inertia = null;
		} else {
			state.drag = makeDragState(e, mode);
			state.pinch = null;
		}
	}, { passive: false });

	canvas.addEventListener("pointermove", (e) => {
		if (!state.pointers.has(e.pointerId)) return;
		state.metrics.pointerEvents++;
		state.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, pointerType: state.pointers.get(e.pointerId)?.pointerType || e.pointerType || "mouse" });
		state.lastInputAt = now();
		if (state.pointers.size >= 2) {
			const info = twoPointerInfo();
			if (!info) return;
			if (!state.pinch) state.pinch = makePinchState();
			const pg = state.pinch;
			if (!pg) return;
			state.metrics.inputEvents++;
			const res = applyTwoFinger(state.pose, info, pg);
			if (res.moved) {
				state.pose = res.pose;
				if (!pg.moved && (Math.abs(res.dxMid) > 2 || Math.abs(res.dyMid) > 2 || Math.abs(res.dAngDeg) > 1.5 || Math.abs(res.distFactor - 1) > 0.03)) {
					pg.moved = true; ev("gesture-two-start", { pointerType: e.pointerType || "touch" });
				}
				if (Math.abs(res.dAngDeg) > 1e-4) ev("gesture-twist", { headingDeg: Math.round(state.pose.headingDeg * 100) / 100, deltaDeg: Math.round(res.dAngDeg * 100) / 100 });
				if (Math.abs(res.dyMid) > 1e-3) ev("gesture-tilt", { pitchDeg: Math.round(state.pose.pitchDeg * 100) / 100 });
				if (Math.abs(res.distFactor - 1) > 1e-5) ev("gesture-pinch", { altM: state.pose.y, factor: Math.round(res.distFactor * 1000) / 1000 });
				if (Math.abs(res.dxMid) > 1e-3) ev("gesture-two-pan", { dx: Math.round(res.dxMid * 10) / 10 });
				setFreeView();
				requestRender();
				scheduleAnnounce();
			}
			return;
		}
		const d = state.drag;
		if (!d || d.pointerId !== e.pointerId) return;
		const t = now();
		if (d.mode === "orbit") {
			const dx = e.clientX - d.lastX, dy = e.clientY - d.lastY;
			if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return;
			state.metrics.inputEvents++;
			const pivot = d.pivot || groundTargetFromPose(state.pose);
			d.pivot = pivot;
			const nextHeading = state.pose.headingDeg - dx * ORBIT_YAW_DEG_PER_PX;
			const nextPitch = Math.max(CLAMP.minPitchDeg, Math.min(CLAMP.maxPitchDeg, state.pose.pitchDeg - dy * ORBIT_TILT_DEG_PER_PX));
			state.pose = clampPose(poseFromTarget([pivot.x, pivot.z], state.pose.y, nextHeading, nextPitch));
			d.lastX = e.clientX; d.lastY = e.clientY; d.lastT = t;
			if (!d.moved && Math.hypot(e.clientX - d.px, e.clientY - d.py) > 2) {
				d.moved = true; ev("gesture-orbit-start", { pointerType: e.pointerType || "mouse" });
			}
			setFreeView(); requestRender(); scheduleAnnounce();
			return;
		}
		// pan: anchored ground grab when the pointer ray meets ground, camera-relative fallback otherwise
		const prev = state.pose;
		let handled = false;
		if (d.anchor) {
			const ndc = canvasNDC(e.clientX, e.clientY);
			const k = groundOffsetPose(state.pose, ndc[0], ndc[1]);
			if (k) {
				const desiredX = d.anchor.x - state.pose.y * k.x;
				const desiredZ = d.anchor.z - state.pose.y * k.z;
				const cand = clampPose({ ...state.pose, x: desiredX, z: desiredZ });
				const clamped = Math.abs(cand.x - desiredX) > 1e-4 || Math.abs(cand.z - desiredZ) > 1e-4;
				state.pose = cand;
				handled = true;
				if (clamped) d.anchor = groundHitPose(cand, ndc[0], ndc[1]);
			}
		}
		if (!handled) {
			d.anchor = null;
			panByScreenPixels(e.clientX - d.lastX, e.clientY - d.lastY);
		}
		const adx = state.pose.x - prev.x, adz = state.pose.z - prev.z;
		const dt = Math.max(1, t - d.lastT);
		d.vx = d.vx * 0.6 + (adx / dt * 1000) * 0.4;
		d.vz = d.vz * 0.6 + (adz / dt * 1000) * 0.4;
		d.lastT = t; d.lastX = e.clientX; d.lastY = e.clientY;
		if (!d.moved && Math.hypot(e.clientX - d.px, e.clientY - d.py) > 2) {
			d.moved = true; ev("gesture-pan-start", { pointerType: e.pointerType || "mouse" });
		}
		state.metrics.inputEvents++;
		setFreeView();
		requestRender();
		scheduleAnnounce();
	});

	const endPointer = (e) => {
		if (!state.pointers.has(e.pointerId)) return;
		const hadDrag = state.drag && state.drag.pointerId === e.pointerId ? state.drag : null;
		const hadPinch = !!state.pinch;
		const wasCancel = e.type === "pointercancel";
		state.pointers.delete(e.pointerId);
		try { state.view.canvas.releasePointerCapture(e.pointerId); } catch (_) {}
		if (state.pointers.size < 2) state.pinch = null;
		if (state.pointers.size === 1) {
			// continue as a single-pointer pan from the remaining pointer without changing the pose
			const [id, pt] = [...state.pointers.entries()][0];
			const ndc = canvasNDC(pt.x, pt.y);
			state.drag = { mode: "pan", anchor: groundHitPose(state.pose, ndc[0], ndc[1]), pivot: null, lastX: pt.x, lastY: pt.y, lastT: now(), px: pt.x, py: pt.y, vx: 0, vz: 0, pointerId: id, moved: false };
			state.inertia = null;
			scheduleAnnounce();
			return;
		}
		if (state.pointers.size === 0) {
			state.drag = null;
			if (hadDrag && hadDrag.mode === "pan" && hadDrag.moved && !wasCancel) {
				const speed = Math.hypot(hadDrag.vx, hadDrag.vz);
				const recent = now() - hadDrag.lastT < 80;
				if (recent && speed > 60 && !REDUCED_MOTION) {
					state.inertia = { vx: Math.max(-1800, Math.min(1800, hadDrag.vx)), vz: Math.max(-1800, Math.min(1800, hadDrag.vz)), lastAt: now() };
					ev("gesture-pan-end", { inertia: true, speed: Math.round(speed) });
					requestRender();
				} else ev("gesture-pan-end", { inertia: false });
			} else if (hadDrag && hadDrag.mode === "orbit" && hadDrag.moved) {
				ev("gesture-orbit-end", { headingDeg: Math.round(state.pose.headingDeg * 10) / 10, pitchDeg: Math.round(state.pose.pitchDeg * 10) / 10 });
			}
			if (hadPinch) ev("gesture-two-end", { altM: state.pose.y, headingDeg: state.pose.headingDeg, pitchDeg: state.pose.pitchDeg });
			scheduleAnnounce();
		}
	};
	canvas.addEventListener("pointerup", endPointer);
	canvas.addEventListener("pointercancel", endPointer);

	canvas.addEventListener("wheel", (e) => {
		e.preventDefault();
		beginInteraction("wheel");
		state.metrics.wheelEvents++;
		const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 120 : 1;
		const dy = Math.max(-260, Math.min(260, e.deltaY * unit));
		const factor = Math.exp(dy * 0.00135);
		const ndc = canvasNDC(e.clientX, e.clientY);
		const beforeAlt = state.pose.y;
		zoomAnchored(ndc[0], ndc[1], factor, "wheel");
		ev("gesture-zoom", { input: "wheel", factor: Math.round(factor * 10000) / 10000, altFrom: beforeAlt, altTo: state.pose.y });
		setFreeView();
		requestRender();
		scheduleAnnounce();
	}, { passive: false });
}
function panKey(direction) {
	const h = state.pose.headingDeg * Math.PI / 180;
	const fx = Math.sin(h), fz = -Math.cos(h); // horizontal view direction (ground forward)
	const rx = Math.cos(h), rz = Math.sin(h); // ground right
	const step = Math.max(24, state.pose.y * 0.07);
	let dx = 0, dz = 0;
	if (direction === "left") { dx = -rx * step; dz = -rz * step; }
	else if (direction === "right") { dx = rx * step; dz = rz * step; }
	else if (direction === "up") { dx = fx * step; dz = fz * step; }
	else if (direction === "down") { dx = -fx * step; dz = -fz * step; }
	state.pose = clampPose({ ...state.pose, x: state.pose.x + dx, z: state.pose.z + dz });
}
function rotateKey(deltaDeg) {
	const t = groundTargetFromPose(state.pose);
	state.pose = clampPose(poseFromTarget([t.x, t.z], state.pose.y, state.pose.headingDeg + deltaDeg, state.pose.pitchDeg));
}
function tiltKey(deltaDeg) {
	const t = groundTargetFromPose(state.pose);
	const pitch = Math.max(CLAMP.minPitchDeg, Math.min(CLAMP.maxPitchDeg, state.pose.pitchDeg + deltaDeg));
	state.pose = clampPose(poseFromTarget([t.x, t.z], state.pose.y, state.pose.headingDeg, pitch));
}
function navPadAction(action) {
	beginInteraction("nav-pad");
	state.metrics.keyEvents++;
	if (action === "pan-left") panKey("left");
	else if (action === "pan-right") panKey("right");
	else if (action === "pan-up") panKey("up");
	else if (action === "pan-down") panKey("down");
	else if (action === "rot-left") rotateKey(-8);
	else if (action === "rot-right") rotateKey(8);
	else if (action === "tilt-up") tiltKey(4);
	else if (action === "tilt-down") tiltKey(-4);
	else if (action === "zoom-in") zoomAnchored(0, 0, 0.84, "nav-pad");
	else if (action === "zoom-out") zoomAnchored(0, 0, 1 / 0.84, "nav-pad");
	else if (action === "north") { alignNorth(); return; }
	ev("nav-pad", { action, altM: state.pose.y, headingDeg: state.pose.headingDeg, pitchDeg: state.pose.pitchDeg });
	setFreeView();
	state.lastInputAt = now();
	applyPose();
	requestRender();
	announceMap();
}
function bindKeyboard() {
	window.addEventListener("keydown", (e) => {
		if (e.defaultPrevented) return;
		const activeEl = realDoc ? realDoc.activeElement : null;
		const tgtNode = e.target && typeof e.target === "object" && typeof e.target.nodeType === "number" ? e.target : null;
		if (!(tgtNode && root.contains(tgtNode)) && !(activeEl && (activeEl === root || root.contains(activeEl)))) return;
		const tgt = e.target;
		if (tgt && (tgt.tagName === "INPUT" || tgt.tagName === "TEXTAREA" || tgt.tagName === "SELECT" || tgt.isContentEditable)) return;
		if (e.ctrlKey || e.metaKey || e.altKey) return;
		const k = e.key;
		const handled = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "+", "=", "-", "_", "q", "Q", "e", "E", "z", "Z", "x", "X", "n", "N", "r", "R", "f", "F", "1", "2", "3", "Escape", "Backspace"].includes(k);
		if (!handled) return;
		e.preventDefault();
		if (k === "1" || k === "2" || k === "3") {
			state.metrics.keyEvents++; suppressAssembly("key-level");
			goToView(["city", "neighbourhood", "listing"][Number(k) - 1]);
			return;
		}
		if (k === "Escape" || k === "Backspace") {
			const pad = $("#navPad");
			if (pad && !pad.hidden) { setNavPadOpen(false); return; }
			state.metrics.keyEvents++; suppressAssembly("key-back");
			goBack();
			return;
		}
		if (k === "n" || k === "N") { state.metrics.keyEvents++; alignNorth(); return; }
		if (k === "r" || k === "R") { state.metrics.keyEvents++; resetView(); return; }
		if (k === "f" || k === "F") { state.metrics.keyEvents++; toggleTour(); return; }
		beginInteraction("key");
		state.metrics.keyEvents++;
		if (k === "ArrowLeft") { if (e.shiftKey) rotateKey(-6); else panKey("left"); }
		else if (k === "ArrowRight") { if (e.shiftKey) rotateKey(6); else panKey("right"); }
		else if (k === "ArrowUp") { if (e.shiftKey) tiltKey(3); else panKey("up"); }
		else if (k === "ArrowDown") { if (e.shiftKey) tiltKey(-3); else panKey("down"); }
		else if (k === "+" || k === "=") zoomAnchored(0, 0, 0.88, "key");
		else if (k === "-" || k === "_") zoomAnchored(0, 0, 1 / 0.88, "key");
		else if (k === "q" || k === "Q") rotateKey(-6);
		else if (k === "e" || k === "E") rotateKey(6);
		else if (k === "z" || k === "Z") tiltKey(3);
		else if (k === "x" || k === "X") tiltKey(-3);
		ev("key", { key: k, altM: state.pose.y, pitch: state.pose.pitchDeg });
		setFreeView();
		applyPose();
		requestRender();
		announceMap();
	}, { passive: false });
}

// ------------------------------------------------------------------ transitions / flight / reset
let toastTimer = 0;
function showToast(msg, actionLabel, action) {
	const el = $("#toast");
	el.textContent = msg;
	if (actionLabel && action) {
		const b = document.createElement("button");
		b.type = "button"; b.textContent = actionLabel;
		b.addEventListener("click", () => { el.classList.remove("show"); action(); });
		el.appendChild(b);
	}
	el.classList.add("show");
	clearTimeout(toastTimer);
	// actionable failure/retry notices remain available until resolved or replaced
	if (!actionLabel) toastTimer = setTimeout(() => el.classList.remove("show"), 3200);
}
function stopOngoingForTransition() {
	if (state.flight) { ev("flight-interrupted", { kind: state.flight.kind, reason: "view-request" }); state.flight = null; populateDashboard(); }
	state.transition = null; state.inertia = null;
}
function prioritySceneryReady() {
	if (!state.sectionStates || !state.priorityKeys || !state.priorityKeys.size) return true;
	for (const key of state.priorityKeys) {
		const sec = state.sectionStates.get(key);
		if (!sec || !sec.group || sec.status === "failed" || sec.status === "loading" || sec.status === "retry-wait" || sec.status === "idle" || sec.status === "building" || sec.status === "warming") return false;
	}
	return true;
}
function holdBroaderView(id, reason) {
	// Keep the last coherent loaded view; still update dashboard/selection content so the
	// property journey stays usable while scenery is stalled or failed.
	stopOngoingForTransition();
	state.heldView = id;
	state.metrics.heldViews = (state.metrics.heldViews || 0) + 1;
	markActiveView(id);
	state.pose = clampPose(state.pose);
	applyPose();
	ev("view-held", { view: id, reason: reason || "scenery-not-ready", failedSectors: state.failedSectors.slice() });
	if (state.stalled || state.failedPriority || state.failedSectors.length) {
		renderLoadError();
	} else {
		showToast("Scenery loading — holding the broader view");
	}
	requestRender();
	return { view: id, mode: "held", pose: { ...state.pose } };
}
function goToView(id, opts = {}) {
	id = resolveViewId(id) || "city";
	state.metrics.viewRequests++;
	state.activeArea = VIEW_DEFS[id].area;
	updateAreaPinText();
	if (state.openingCtl && state.openingCtl.isActive() && state.view) {
		const opTarget = openingTargetPose(id);
		if (opts.immediate || REDUCED_MOTION || ASSEMBLY_DISABLED) {
			stopOpening("view-immediate", { free: false, applyPose: false });
		} else {
			suppressAssembly("view-redirect");
			state.heldView = null;
			const opDist = poseDistance(state.pose, opTarget);
			const opDur = Math.max(2.2, Math.min(4.0, 1.5 + opDist / 3200));
			redirectOpening(id, opTarget, opDur);
			ev("view-change", { view: id, mode: "opening-redirect", plannedDurationS: Math.round(opDur * 100) / 100 });
			announceMap();
			return { view: id, mode: "opening-redirect", durationS: opDur };
		}
	}
	if (state.view && !opts.force && !prioritySceneryReady()) {
		return holdBroaderView(id, "scenery-not-ready");
	}
	state.heldView = null;
	stopOngoingForTransition();
	const target = framePresetOnSelection(poseForView(id, state.profile), id);
	if (!state.view) {
		state.pose = target; markActiveView(id);
		ev("view-change", { view: id, mode: "fallback-no-webgl" });
		requestRender();
		return { view: id, mode: "fallback-no-webgl", pose: { ...target } };
	}
	if (REDUCED_MOTION || opts.immediate || ASSEMBLY_DISABLED || state.contextLost || state.restoring) {
		state.pose = target; markActiveView(id);
		ev("view-change", { view: id, mode: state.contextLost || state.restoring ? "immediate-no-webgl" : "immediate" });
		applyPose(); requestRender();
		return { view: id, mode: "immediate", pose: { ...target } };
	}
	const dist = poseDistance(state.pose, target);
	const dur = Math.max(1.8, Math.min(3.6, 1.4 + dist / 3200));
	const trans = { path: makePath([state.pose, target], dur), startAt: now(), targetView: id };
	// small lift for overland view hops (clamped by path)
	state.transition = trans;
	setFreeView();
	ev("view-change", { view: id, mode: "flight", level: VIEW_DEFS[id].level, plannedDurationS: Math.round(dur * 100) / 100 });
	requestRender();
	return { view: id, mode: "flight", durationS: dur };
}
function resetView() {
	if (state.openingCtl && state.openingCtl.isActive()) stopOpening("reset", { free: false, applyPose: false });
	if (state.view && !prioritySceneryReady()) return holdBroaderView(state.restView, "reset-held");
	stopOngoingForTransition();
	state.transition = null; state.flight = null; state.inertia = null;
	suppressAssembly("reset");
	const id = state.restView;
	const target = poseForView(id, state.profile);
	state.pose = target; markActiveView(id);
	populateDashboard();
	ev("reset", { view: id });
	applyPose(); requestRender(); announceMap();
}
function goBack() {
	const cur = state.activeView;
	if (cur === "listing") return goToView("neighbourhood");
	if (cur === "neighbourhood") return goToView("city");
	if (!cur) { const lvl = state.level || 1; if (lvl >= 3) return goToView("neighbourhood"); if (lvl === 2) return goToView("city"); }
	return goToView("city");
}
function toggleTour() {
	if (state.flight && state.flight.kind === "tour") {
		ev("tour-stopped-by-button", {});
		state.pose = clampPose(state.pose);
		state.flight = null; populateDashboard(); requestRender();
		return;
	}
	if (!state.view) { showToast("Map unavailable — aerial tour disabled"); return; }
	if (state.view && !prioritySceneryReady()) {
		ev("tour-held", { reason: "scenery-not-ready" });
		if (state.stalled || state.failedPriority || state.failedSectors.length) renderLoadError();
		else showToast("Scenery loading — tour held until the foreground is ready");
		return;
	}
	if (state.openingCtl && state.openingCtl.isActive()) stopOpening("tour", { free: false, applyPose: false });
	beginInteraction("tour-request");
	const restPose = poseForView("city", state.profile);
	let path;
	if (poseNear(state.pose, restPose, 6, 1.5)) path = makeTour(state.profile);
	else {
		const ids = ["city", "neighbourhood", "listing", "neighbourhood", "city"];
		path = makePath([state.pose, restPose, ...ids.map((id) => poseForView(id, state.profile))], 29);
	}
	state.transition = null;
	state.flight = { kind: "tour", path, startAt: now() };
	setFreeView();
	state.metrics.tourStarted++;
	ev("flight-start", { kind: "tour", durationS: path.durationS });
	populateDashboard();
	showToast(COPY[state.language].flyOn.replace("■ ", "") + (state.language === "es" ? " — toca o arrastra para tomar el control" : " — touch or drag to take control"));
	requestRender();
}

// ------------------------------------------------------------------ resize
function handleResize(source) {
	const v = state.view;
	if (!v) return;
	const oldProfile = state.profile;
	const newProfile = profileForWidth(window.innerWidth);
	const canvas = v.canvas;
	const w = canvas.clientWidth || window.innerWidth, h = canvas.clientHeight || Math.max(1, window.innerHeight);
	const newDpr = Math.min(window.devicePixelRatio || 1, newProfile === "phone" ? 1.5 : 1.25);
	const lc = state.lastCanvas;
	if (lc && lc.w === w && lc.h === h && lc.dpr === newDpr && lc.profile === newProfile) return;
	state.profile = newProfile;
	v.renderer.setPixelRatio(newDpr);
	v.renderer.setSize(w, h, false);
	state.lastCanvas = { w, h, dpr: newDpr, profile: newProfile };
	v.camera.aspect = w / Math.max(1, h);
	v.camera.updateProjectionMatrix();
	if (newProfile !== oldProfile) {
		const active = state.activeView || state.restView;
		const oldNear = state.activeView && poseNear(state.pose, poseForView(state.activeView, oldProfile), 8, 2.0);
		if (oldNear || (state.activeView == null && state.flight == null && state.transition == null && poseNear(state.pose, poseForView(state.restView, oldProfile), 8, 2.0))) {
			state.pose = poseForView(active, newProfile);
		} else state.pose = clampPose(state.pose);
	}
	state.metrics.resizeCount++;
	ev("resize", { w, h, profile: newProfile, source: source || "resize" });
	applyPose(); requestRender();
}

// ------------------------------------------------------------------ API for review / proofs
function buildApi() {
	const api = {
		getState() {
			const m = state.metrics;
			return {
				ready: state.ready, allLoaded: state.allLoaded, allSettled: !!state.allSettled, viewSettled: _atlasSectorLayerState().viewSettled, reveal: getRevealProgress(), loadedSectors: state.loadedSectors, totalSectors: state.sectionStates ? state.sectionStates.size : 0,
				priorityKeys: state.priorityKeys ? [...state.priorityKeys] : [],
				failedWebgl: !!state.failedWebgl, contextLost: !!state.contextLost, restoring: !!state.restoring, stalled: !!state.stalled,
				failedPriority: !!state.failedPriority, heldView: state.heldView || null, loadingComplete: !!(state.metrics && state.metrics.completeAt),
				readySnapshot: state.metrics.readySnapshot || null,
				completeAt: state.metrics.completeAt ? Math.round(state.metrics.completeAt) : null,
				failedSectors: [...state.failedSectors], profile: state.profile, language: state.language,
				pose: { ...state.pose }, clampReport: clampReport(state.pose), clamp: { ...CLAMP },
				restView: state.restView, restLevel: VIEW_DEFS[state.restView] ? VIEW_DEFS[state.restView].level : 1,
				activeView: state.activeView, activeLevel: state.activeView ? VIEW_DEFS[state.activeView].level : null,
				level: state.activeView ? VIEW_DEFS[state.activeView].level : state.level,
				activeArea: state.activeArea ? state.activeArea.name[state.language] : null,
				areaPrecision: "approximate-area-only", areaAnchor: state.activeArea ? state.activeArea.anchor.slice() : null,
				clampChecks: state.clampChecks || 0,
				dashboardLevel: dashboardLevel(),
				dashboardTitle: $("#subjTitle") ? $("#subjTitle").textContent : null,
				dashboardPrice: $("#subjPrice") ? $("#subjPrice").textContent : null,
				dashboardRows: [...document.querySelectorAll("#cmpRows .cmp-row")].map((r) => ({ key: r.dataset.key, name: r.querySelector(".name")?.childNodes[0]?.textContent || "", value: r.querySelector(".val")?.textContent || "" })),
				pinVisible: !!($("#areaPin") && $("#areaPin").style.opacity === "1" && state.pinsVisible && state.activeView === "listing"),
				roofs: state.roofKit ? state.roofKit.getStats() : null,
				nearCrowns: state.near ? { broadleaf: state.near.counts.mid, palm: state.near.counts.rich } : null,
				nearDetail: state.near ? {
					rich: state.near.counts.rich, mid: state.near.counts.mid, cards: state.near.counts.cards, flowers: state.near.counts.flowers,
					hiddenBaked: state.near.hidden.size, updates: state.near.updates, lastMs: state.near.lastMs, maxMs: state.near.maxMs,
					fadeBases: { rich: state.near.richMat.userData.fadeBase.value, mid: state.near.midMat.userData.fadeBase.value, card: state.near.cardMat.userData.fadeBase.value, flower: state.near.flowerMats[0].userData.fadeBase.value },
					pools: Object.fromEntries(Object.entries(state.near.pools).map(([k, im]) => [k, im.count])),
					cards: Object.fromEntries(Object.entries(state.near.cards).map(([k, im]) => [k, im.count])),
				} : null,
				forest: state.forestStats ? { masses: state.forestStats.masses, variants: state.forestStats.variants.slice(), triangles: state.forestStats.trianglesActive, trianglesDetail: state.forestStats.trianglesDetail, trianglesActive: state.forestStats.trianglesActive, chunks: state.forestStats.chunks, detailedChunks: state.forestStats.detailedChunks, lodSwaps: state.forestStats.lodSwaps } : null,
				sectorTreesLoaded: state.sectionStates ? [...state.sectionStates.values()].reduce((a, x) => a + (x.trees ? x.trees.length : 0), 0) : 0,
				denseTreesLoaded: state.sectionStates ? [...state.sectionStates.values()].reduce((a, x) => a + (x.dense ? x.dense.count : 0), 0) : 0,
				flight: state.flight ? { kind: state.flight.kind, elapsedS: Math.round((now() - state.flight.startAt) / 10) / 100, durationS: state.flight.path.durationS } : null,
				opening: openingStateNow(now()),
				transition: state.transition ? { targetView: state.transition.targetView, elapsedS: Math.round((now() - state.transition.startAt) / 10) / 100, durationS: state.transition.path.durationS } : null,
				assembly: { enabled: state.assembly.enabled, suppressed: state.assembly.suppressed, startAt: state.assembly.startAt ? Math.round(state.assembly.startAt) : null, active: state.assembly.active, settledCount: state.assembly.settledCount, settledPercent: state.sectionStates ? Math.round(100 * state.assembly.settledCount / state.sectionStates.size) : 0 },
				world: (() => {
					const w = state.world, L = w.light;
					const life = {};
					for (const [k, l] of Object.entries(w.life || {})) if (l) life[k] = { ...l.status, routeId: l.route.id, routeSource: l.route.source };
					const layers = {};
					for (const [k, l] of Object.entries(state.layers || {})) if (l && typeof l.stats === "function") { try { layers[k] = { ...l.stats() }; } catch (_) {} }
					return {
						effects: { ...w.effects }, clock: { ...w.clock }, phaseLabel: w.phaseLabel || null, simTime: Math.round(w.simTime * 1000) / 1000,
						ambientTime: Math.round(effectiveAmbientTime() * 1000) / 1000,
						motion: {
							time: Math.round(WORLD_U.uTime.value * 1000) / 1000, skyTime: Math.round(WORLD_U.uSkyTime.value * 1000) / 1000,
							cloudShade: Math.round(WORLD_U.uCloudShadeOn.value * WORLD_U.uCloudShadeAmt.value * 1000) / 1000,
							wind: Math.round(WORLD_U.uWindOn.value * WORLD_U.uWindStrength.value * 1000) / 1000,
							surf: Math.round(WORLD_U.uSurfOn.value * WORLD_U.uSurfStrength.value * 1000) / 1000,
							water: Math.round(WORLD_U.uWaterOn.value * 1000) / 1000,
						}, skyLoaded: !!w.skyLoaded, skyFailed: !!w.skyFailed,
						sun: L ? { azimuth: Math.round(L.cel.sun.azimuth * 10) / 10, elevation: Math.round(L.cel.sun.elevation * 10) / 10 } : null,
						moon: L ? { azimuth: Math.round(L.cel.moon.azimuth * 10) / 10, elevation: Math.round(L.cel.moon.elevation * 10) / 10, fraction: Math.round(L.cel.moon.fraction * 100) / 100 } : null,
						lightSource: L ? L.source : null, sunUp: L ? L.sunUp : null, moonUp: L ? L.moonUp : null,
						phase: L ? { day: Math.round(L.phase.day * 1000) / 1000, sunset: Math.round(L.phase.sunset * 1000) / 1000, night: Math.round(L.phase.night * 1000) / 1000 } : null,
						hour: Math.round(localHourAt(w.clock) * 1000) / 1000,
						life, layers,
					};
				})(),
				ambient: {
					running: state.ambient.running, pausedReason: state.ambient.pausedReason, fpsCap: AMBIENT_FPS_CAP,
					frames: m.ambientFrames || 0, renderCalls: m.ambientRenderCalls || 0, simSteps: m.ambientSimSteps || 0,
					startCount: m.ambientStartCount || 0, stopCount: m.ambientStopCount || 0,
					intervalsMs: (m.ambientFrameIntervals || []).slice(),
				},
				power: { ...state.power },
				reducedMotion: REDUCED_MOTION,
				metrics: {
					frames: m.frames, renderCalls: m.renderCalls, firstPaintAt: m.firstPaintAt ? Math.round(m.firstPaintAt) : null,
					firstGeographyAt: m.firstGeographyAt ? Math.round(m.firstGeographyAt) : null, firstGeometryFrameAt: m.firstGeometryFrameAt ? Math.round(m.firstGeometryFrameAt) : null,
					usableAt: m.usableAt ? Math.round(m.usableAt) : null,
					readyAt: m.readyAt ? Math.round(m.readyAt) : null, completeAt: m.completeAt ? Math.round(m.completeAt) : null,
					contextLostCount: m.contextLostCount || 0, contextRestoredCount: m.contextRestoredCount || 0, restoreMs: m.restoreMs || 0,
					shadowUpdates: m.shadowUpdates || 0, lateSettles: m.lateSettles || 0, heldViews: m.heldViews || 0, timeouts: m.timeouts || 0,
					failedWebgl: !!state.failedWebgl, stalled: !!state.stalled,
					lastTriangles: m.lastTriangles, lastDrawCalls: m.lastDrawCalls,
					peakTriangles: m.peakTriangles, peakDrawCalls: m.peakDrawCalls, bytesFetchedTiles: m.bytesFetchedTiles,
					bytesFetchedTileBodies: m.bytesFetchedTileBodies || 0, bytesDecodedTiles: m.bytesDecodedTiles || 0,
					requestsStarted: m.requestsStarted, requestsCompleted: m.requestsCompleted, requestsFailed: m.requestsFailed, retries: m.retries,
					workerGunzipMs: Math.round(m.workerGunzipMs), workerDecodeMs: Math.round(m.workerDecodeMs),
					buildMsTotal: Math.round(m.buildMsTotal || 0), buildMsMax: Math.round(m.buildMsMax || 0),
					clusterReveals: m.clusterReveals, hidden: state.hidden, rendersDuringHidden: m.rendersDuringHidden,
					tourStarted: m.tourStarted, tourCompleted: m.tourCompleted, tourInterrupted: m.flightInterrupted || 0,
					viewRequests: m.viewRequests, inputEvents: m.inputEvents, wheelEvents: m.wheelEvents, pointerEvents: m.pointerEvents, keyEvents: m.keyEvents,
					canvas: state.view ? { width: state.view.canvas.clientWidth, height: state.view.canvas.clientHeight, bufferW: state.view.renderer.domElement.width, bufferH: state.view.renderer.domElement.height, pixelRatio: state.view.renderer.getPixelRatio() } : null,
					ambientFrames: m.ambientFrames || 0, ambientRenderCalls: m.ambientRenderCalls || 0, ambientSimSteps: m.ambientSimSteps || 0,
					ambientStartCount: m.ambientStartCount || 0, ambientStopCount: m.ambientStopCount || 0,
					skyCloudRequests: m.skyCloudRequests || 0, skyCloudLoaded: m.skyCloudLoaded || 0, bytesWorldSky: m.bytesWorldSky || 0,
					clockChanges: m.clockChanges || 0, effectChanges: m.effectChanges || 0,
					openingHoldMs: m.openingHoldMs ?? null, openingHoldBreakdown: m.openingHoldBreakdown || null, openingHoldWireMs: m.openingHoldWireMs ?? null, openingHoldBuildMs: m.openingHoldBuildMs ?? null, openingHoldPacingMs: m.openingHoldPacingMs ?? null, openingDescentAt: m.openingDescentAt ?? null, openingTimeout: !!m.openingTimeout, openingTimeoutAt: m.openingTimeoutAt ?? null,
					openingMotionFrames: m.openingMotionFrames || 0, openingMotionMaxOutsideMs: m.openingMotionMaxOutsideMs || 0, openingMotionMaxRafGapMs: m.openingMotionMaxRafGapMs || 0, openingMotionStarts: m.openingMotionStarts || null, openingMotionMinScale: m.openingMotionMinScale ?? 1, openingMotionStretchFrames: m.openingMotionStretchFrames || 0,
					openingHold: state.openingHold ? { active: !!state.openingHold.active, quiescing: !!state.openingHold.quiescing, motion: !!state.openingHold.motion, reason: state.openingHold.reason || null, timeout: !!state.openingHold.timeout, capS: state.openingHold.capS || 0, phase: state.openingHold.phase || null, holdStretchActive: !!state.openingHold.holdStretchActive, stretchScale: state.openingHold.stretchScale != null ? state.openingHold.stretchScale : 1, stretchTarget: state.openingHold.stretchTarget != null ? state.openingHold.stretchTarget : 1, breakdown: state.openingHold.breakdown || null } : null,
					openingPlan: state.openingPlan ? { sectors: state.openingPlan.keys.length, layerPairs: state.openingPlan.required.reduce(function (n, r) { return n + (r.layers ? r.layers.length : 0); }, 0), poses: state.openingPlan.posesCount, aspect: Math.round(state.openingPlan.aspect * 1000) / 1000, segments: state.openingPlan.segments ? state.openingPlan.segments.length : 1, segmentEndsS: state.openingPlan.segments ? state.openingPlan.segments.map(function (sg) { return Math.round(sg.endS * 1000) / 1000; }) : [], firstSectors: state.openingPlan.first ? state.openingPlan.first.keys.length : state.openingPlan.keys.length, firstLayerPairs: state.openingPlan.first ? state.openingPlan.first.layerPairs : 0, firstBaseBytes: state.openingPlan.firstBaseBytes || 0, baseBytesTotal: state.openingPlan.baseBytesTotal || 0, holdOrder: state.openingPlan.holdOrder || [] } : null,
				},
				memory: {
					geometries: state.view ? state.view.renderer.info.memory.geometries : 0,
					textures: state.view ? state.view.renderer.info.memory.textures : 0,
					gpuBytesLoaded: Math.round(m.gpuBytesLoaded || 0),
					forestChunks: state.forestChunks ? state.forestChunks.length : 0,
					roofGroups: state.sectionStates ? [...state.sectionStates.values()].filter((s) => s.artifact && s.artifact.roof).length : 0,
					denseTrees: state.sectionStates ? [...state.sectionStates.values()].reduce((a, x) => a + (x.dense ? x.dense.count : 0), 0) : 0,
					jsHeapUsed: (typeof performance !== "undefined" && performance.memory) ? performance.memory.usedJSHeapSize : null,
					jsHeapTotal: (typeof performance !== "undefined" && performance.memory) ? performance.memory.totalJSHeapSize : null,
				},
				fallbacks: {
					requested: m.fallbackRequests || 0, loaded: m.fallbackLoaded || 0, failed: m.fallbackFailed || 0,
					retired: m.fallbackRetired || 0, reveals: m.fallbackReveals || 0,
					activeKeys: (state.fallbackActiveKeys || []).slice(),
					visibleMeshes: state.fallbacks ? [...state.fallbacks.values()].filter((r) => r.mesh && r.mesh.visible).map((r) => r.key) : [],
					entries: state.fallbacks ? state.fallbacks.size : 0,
				},
				events: state.events.slice(-40),
			};
		},
		getEvents() { return state.events.slice(); },
		getRevealProgress() { return getRevealProgress(); }, /* ATLAS-SMOOTH-LOAD */
		getManifestInfo() {
			const m = state.manifest; if (!m) return null;
			return {
				schema: m.schema, buildVersion: m.buildVersion, format: m.format, region: m.region, sectorCount: m.sectorCount,
				level: m.levels, treeSelection: m.treeSelection, noStreetDetail: m.noStreetDetail,
				sharedSizes: Object.fromEntries(Object.entries(m.shared).filter(([, v]) => v && v.bytes).map(([k, v]) => [k, { bytes: v.bytes, sha256: v.sha256 }])),
				sectorSizes: Object.fromEntries(Object.entries(m.sectors).map(([k, s]) => [k, { bytes: s.bytes, sha256: s.sha256, stats: s.stats }])),
				totalBytes: { sectors: Object.values(m.sectors).reduce((a, s) => a + s.bytes, 0), shared: Object.values(m.shared).reduce((a, v) => a + (v && v.bytes ? v.bytes : 0), 0) },
				snapshot: m.snapshot,
			};
		},
		setView(id, opts) { suppressAssembly("set-view"); return goToView(id, opts || {}); },
		getRoofs() { return state.roofKit ? state.roofKit.getStats() : null; },
		setRoofs(on) { if (state.roofKit) state.roofKit.setEnabled(!!on); requestRender(); return api.getRoofs(); },
		getEffects() { return { ...state.world.effects }; },
		getTraffic() { return state.layers.land && state.layers.land.getVehicles ? state.layers.land.getVehicles() : []; },
		getMarine() { return state.layers.marine && state.layers.marine.stats ? state.layers.marine.stats() : null; },
		getRooflife() { return state.layers.roofLife && state.layers.roofLife.stats ? state.layers.roofLife.stats() : null; },
		getCityLights() { return state.layers.cityLights && state.layers.cityLights.stats ? state.layers.cityLights.stats() : null; },
		getTrafficMeta() { return state.layers.land && state.layers.land.meta ? state.layers.land.meta : null; },
		getLayers() {
			const out = {};
			for (const [k, l] of Object.entries(state.layers || {})) if (l && typeof l.stats === "function") out[k] = { ...l.stats() };
			return out;
		},
		attachLayer(key, layer) {
			if (!layer || typeof layer.update !== "function") return false;
			if (state.layers[key] && state.layers[key].dispose) { try { state.layers[key].dispose(); } catch (_) {} }
			state.layers[key] = layer;
			ev("layer-attached", { layer: key });
			refreshWorld(true); requestRender();
			return true;
		},
		setEffect(key, on) { return setEffect(key, on); },
		setEffects(next) { return setEffects(next || {}); },
		getWorld() { return api.getState().world; },
		conditions() { return state.world.conditions || { applied: false, observedAt: null, attribution: null, values: null }; },
		traffic() { const l = state.layers && state.layers.land; const s = l && typeof l.stats === "function" ? l.stats() : null; const info = l && typeof l.trafficInfo === "function" ? l.trafficInfo() : { mode: "simulated", state: "simulated", fetchedAt: null, matchedRoutes: 0, corridors: [] }; return { ...info, active: s ? s.active : 0, visible: s ? s.visible : 0 }; },
		setTraffic(signals) { state.liveTraffic = signals || null; const l = state.layers && state.layers.land; if (l && typeof l.setTraffic === "function") { const r = l.setTraffic(state.liveTraffic); requestRender(); return r; } return { mode: "simulated", state: "simulated", fetchedAt: null, matchedRoutes: 0, corridors: [], reason: "land-not-ready" }; },
		setClockPreset(name) { setClockPreset(name); return { ...state.world.clock }; },
		setClockTime(time, date, opts) { return setClockTime(time, date, opts || {}); },
		selectLevel(levelOrId) {
			const id = typeof levelOrId === "number" ? ["city", "neighbourhood", "listing"][Math.max(1, Math.min(3, levelOrId)) - 1] : resolveViewId(levelOrId);
			if (!id) return null;
			suppressAssembly("select-level");
			return goToView(id);
		},
		goBack() { return goBack(); },
		getArea() { if (nativeSelection) { const anchor = selectionAnchor(nativeSelection); return { id: nativeSelection.id, slug: nativeSelection.slug, name: nativeSelection.name, areaLabel: nativeSelection.areaLabel, anchor: anchor ? anchor.slice() : null, precision: "approximate-area-only", label: $("#areaS") ? $("#areaS").textContent : "" }; } return state.activeArea ? { name: state.activeArea.name[state.language], anchor: state.activeArea.anchor.slice(), precision: "approximate-area-only", label: $("#areaS") ? $("#areaS").textContent : "" } : null; },
		reset() { resetView(); },
		alignNorth() { return alignNorth(); },
		toggleSheet(force) { return toggleSheet(force); },
		getUi() {
			const rectOf = (sel) => {
				const el = document.querySelector(sel);
				if (!el) return null;
				const r = el.getBoundingClientRect();
				const cs = getComputedStyle(el);
				let hiddenByAncestor = false;
				let p = el.parentElement;
				while (p) { const ps = getComputedStyle(p); if (ps.display === "none" || ps.visibility === "hidden") { hiddenByAncestor = true; break; } p = p.parentElement; }
				const vis = r.width > 0 && r.height > 0 && cs.display !== "none" && cs.visibility !== "hidden" && !hiddenByAncestor;
				return { x: Math.round(r.x * 10) / 10, y: Math.round(r.y * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10, right: Math.round(r.right * 10) / 10, bottom: Math.round(r.bottom * 10) / 10, visible: vis, position: cs.position };
			};
			return {
				viewport: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio, profile: state.profile },
				lang: state.language, collapsed: sheetCollapsed(), activeView: state.activeView,
				subject: rectOf("#subject"), compare: rectOf("#compare"), sheetToggle: rectOf("#sheet-toggle"), sheetBody: rectOf("#sheetBody"),
				geo: rectOf("#geo"), controls: rectOf("#controls"), mapTools: rectOf("#mapTools"), compass: rectOf("#compass"), btnNav: rectOf("#btn-nav"), navPad: rectOf("#navPad"), reviewPanel: rectOf("#reviewPanel"), canvas: rectOf("#c"), areaPin: rectOf("#areaPin"),
				compassDeg: $("#compassDeg") ? $("#compassDeg").textContent : null,
				compassTransform: $("#compassRose") ? $("#compassRose").getAttribute("transform") : null,
				compassAria: $("#compass") ? $("#compass").getAttribute("aria-label") : null,
				compassTitle: $("#compass") ? $("#compass").title : null,
				compassTag: $("#compass") ? $("#compass").tagName : null,
				btnNavText: $("#btn-nav") ? $("#btn-nav").textContent : null,
				btnNavExpanded: $("#btn-nav") ? $("#btn-nav").getAttribute("aria-expanded") : null,
				sheetExpanded: $("#sheet-toggle") ? $("#sheet-toggle").getAttribute("aria-expanded") : null,
				sheetLabel: $("#sheet-toggle") ? $("#sheet-toggle").getAttribute("aria-label") : null,
				sheetChevronFlip: $("#sheet-toggle .chev") ? getComputedStyle($("#sheet-toggle .chev")).transform : null,
				navPadOpen: !!($("#navPad") && !$("#navPad").hidden),
				navTitle: $("#navPadTitle") ? $("#navPadTitle").textContent : null,
				navHint: $("#navPadHint") ? $("#navPadHint").textContent : null,
				navButtons: [...document.querySelectorAll("#navPad [data-nav]")].map((b) => ({ key: b.dataset.nav, long: b.querySelector(".np-long")?.textContent || "", short: b.querySelector(".np-short")?.textContent || "", aria: b.getAttribute("aria-label"), title: b.title, rect: rectOf(`#navPad [data-nav="${b.dataset.nav}"]`) })),
				mapHelp: $("#mapHelp") ? $("#mapHelp").textContent : null,
				mapStatus: $("#mapStatus") ? $("#mapStatus").textContent : null,
				canvasAria: $("#c") ? $("#c").getAttribute("aria-label") : null,
				title: $("#subjTitle") ? $("#subjTitle").textContent : null,
				price: $("#subjPrice") ? $("#subjPrice").textContent : null,
				kicker: $("#subjKicker") ? $("#subjKicker").textContent : null,
				cmpTitle: $("#cmpTitle") ? $("#cmpTitle").textContent : null,
				cmpSub: $("#cmpSub") ? $("#cmpSub").textContent : null,
				rows: [...document.querySelectorAll("#cmpRows .cmp-row")].map((r) => r.textContent.replace(/\s+/g, " ").trim()),
				note: $("#cmpNote") ? $("#cmpNote").textContent : null,
				foot: $("#cmpFoot") ? $("#cmpFoot").textContent : null,
				subline: $("#subjSub") ? $("#subjSub").innerText.replace(/\s+/g, " ").trim() : null,
				facts: $("#subjFacts") ? $("#subjFacts").innerText.replace(/\s+/g, " ").trim() : null,
				areaNote: $("#subjAreaNote") ? $("#subjAreaNote").textContent : null,
				sheetFacts: $("#sheetFacts") ? $("#sheetFacts").innerText.replace(/\s+/g, " ").trim() : null,
				sheetFoot: $("#sheetFoot") ? $("#sheetFoot").textContent : null,
				deltaNum: $("#deltaNum") ? $("#deltaNum").textContent : null,
				deltaVisible: $("#delta") ? !$("#delta").hidden : null,
				levelStatus: $("#levelStatus") ? $("#levelStatus").textContent : null,
			};
		},
		startTour() { toggleTour(); return !!state.flight; },
		stopTour() { if (state.flight) { state.pose = clampPose(state.pose); state.flight = null; populateDashboard(); requestRender(); } },
		cancelTransition() { if (state.transition) { state.pose = clampPose(state.pose); state.transition = null; requestRender(); } },
		interrupt() { beginInteraction("api"); requestRender(); },
		setLanguage(lang) {
			state.language = lang === "es" ? "es" : "en";
			populateDashboard();
			ev("language-change", { language: state.language });
			if (typeof updateOpeningProgressLineText === "function") { try { updateOpeningProgressLineText(); } catch (_) {} }
			return state.language;
		},
		setPose(p) { // tests only; same clamp gate as every camera writer
			state.flight = null; state.transition = null; state.inertia = null;
			state.pose = clampPose({ ...state.pose, ...p });
			setFreeView(); applyPose(); requestRender();
			return { ...state.pose };
		},
		projectWorld(x, z, y = 0) {
			const cam = state.view.camera; _projVec.set(x, y, z).project(cam);
			const r = state.view.canvas.getBoundingClientRect();
			return { x: (_projVec.x * 0.5 + 0.5) * r.width, y: (-_projVec.y * 0.5 + 0.5) * r.height, ndcX: _projVec.x, ndcY: _projVec.y, behind: _projVec.z > 1 };
		},
		groundAt(clientX, clientY) {
			const ndc = canvasNDC(clientX, clientY);
			const P = groundHitNDC(ndc[0], ndc[1]);
			return { ndc, world: P };
		},
		renderNow() {
			updateAnimations(now());
			renderFrame(now());
			return api.getState();
		},
		flush() { // deterministic single rAF flush + render
			updateAnimations(now());
			renderFrame(now());
			return api.getState();
		},
		requestRender() { requestRender(); },
		getToast() { return $("#toast").textContent; },
		projectGround(x, z, y) { if (!state.view) return null; const c = state.view.canvas; return projectGroundPoint(Number(x), Number.isFinite(Number(y)) ? Number(y) : 0.5, Number(z), c.clientWidth, c.clientHeight); },
		coordinateFrame() { const f = state.manifest && state.manifest.coordinateFrame; return f ? JSON.parse(JSON.stringify(f)) : null; },
		pinScreen(slug) { return pinScreenFor(slug); },
		projection() { return projectionFor(); },
		setPickedPins(entries) { return setPickedPinOrders(entries); },
		setNativeSelection(sel, opts) { return applyNativeSelection(sel, opts || {}); },
		focusNativeSelection(sel, opts) { return focusNativeSelection(sel, opts || {}); },
		nativeSelection() { return selectionSummary(); },
		restoreCamera(cam) { return applyNativeCamera(cam); },
		getCamera() { return captureNativeCamera(); },
		resizeView() { handleResize("api"); return { width: state.view ? state.view.canvas.clientWidth : null, height: state.view ? state.view.canvas.clientHeight : null }; },
		skipOpening() { const c = state.openingCtl; if (c && c.isActive()) { suppressAssembly("skip-opening"); const r = c.snapToRest({ now: now(), reason: "skip" }); if (r.pose) state.pose = clampPose(r.pose); const rv = resolveViewId(r.opening && r.opening.restView) || state.restView; state.restView = rv; openingEventsEmit(r.events); if (typeof finishOpeningHold === "function") finishOpeningHold("skip"); markActiveView(rv); applyPose(); updateAreaPin(); requestRender(); } return api.getState(); },
		replayOpening(opts) { startOpeningFlight(Object.assign({ force: true, immediate: !!(opts && opts.immediate) }, opts || {})); return api.getState(); },
		getOpening() { return openingStateNow(now()); },
		debug: { state, clampPose, poseForView, makeTour, makePath, groundHitNDC, zoomAnchored, panKey, rotateKey, tiltKey, WORLD_U, refreshWorld, setEffect, setClockPreset, setClockTime, syncAmbient, ambientReason, layers: () => state.layers, updateWorldLayers, effectiveLayerEffects, localHourAt },
	};
	return api;
}

// ------------------------------------------------------------------ failure + context recovery
function bindContextRecovery(canvas) {
	if (!canvas || canvas.dataset.atlasContextBound === "1") return;
	canvas.dataset.atlasContextBound = "1";
	canvas.addEventListener("webglcontextlost", (e) => {
		e.preventDefault();
		if (state.contextLost) return;
		state.contextLost = true;
		state.contextLostAt = now();
		state.metrics.contextLostCount++;
		if (state.openingCtl && state.openingCtl.isActive()) { try { const r = state.openingCtl.interrupt({ now: now(), reason: "context-lost" }); openingEventsEmit(r.events); } catch (_) {} if (typeof finishOpeningHold === "function") { try { finishOpeningHold("context-lost"); } catch (_) {} } state.openingCtl = null; }
		if (state.loop.running) cancelAnimationFrame(state.loop.rafId);
		state.loop.running = false; state.loop.rafId = 0;
		state.transition = null; state.flight = null; state.inertia = null; state.drag = null; state.pinch = null;
		stopAmbient("context-lost");
		ev("context-lost", { ms: Math.round(now()) });
		const el = $("#toast");
		if (el) { el.textContent = "Map context lost — resting the property view; restore will reload from manifest"; el.classList.add("show"); }
	});
	canvas.addEventListener("webglcontextrestored", () => {
		ev("context-restored", { ms: Math.round(now()) });
		state.contextLost = false;
		const onRestoreError = (err) => {
			state.restoring = false;
			state.viewBuilding = false;
			state.failedWebgl = true;
			document.documentElement.classList.add("webgl-failed");
			ev("restore-failed", { error: String((err && err.message) || err) });
			const el = $("#toast");
			if (el) { el.textContent = "Map restore failed — property details remain usable"; el.classList.add("show"); }
		};
		try {
			void restoreFromManifest().catch(onRestoreError);
		} catch (err) { onRestoreError(err); }
	});
}

function disposeOldView() {
	const old = state.view;
	/* COAST-CITY:dispose */
	try { if (state.layers && state.layers.coast && typeof state.layers.coast.dispose === "function") state.layers.coast.dispose(); if (state.layers) state.layers.coast = null; } catch (_) {}
	/* PEOPLE-CITY:dispose */
	try { if (state.layers && state.layers.people && typeof state.layers.people.dispose === "function") state.layers.people.dispose(); if (state.layers) state.layers.people = null; } catch (_) {}
	/* VEHICLES-CITY:dispose */
	try { if (state.layers && state.layers.vehicles && typeof state.layers.vehicles.dispose === "function") state.layers.vehicles.dispose(); if (state.layers) state.layers.vehicles = null; } catch (_) {}
	// P2B/C layers first: rooflife must unwrap kit hooks/tags before roof geometry/material disposal
	for (const key of ["roofLife", "land", "marine", "cityLights"]) {
		const layer = state.layers && state.layers[key];
		if (layer && typeof layer.dispose === "function") { try { layer.dispose(); } catch (_) {} }
		if (state.layers) state.layers[key] = null;
	}
	// ATLAS-SECTOR-HOOK:detach
	try { _atlasDetachAllSectorLayers(); } catch (err) { ev("sector-layer-error", { phase: "detach-all", error: String((err && err.message) || err) }); }
	/* CANOPY-LAYER:dispose */
	if (state.canopyLayer && typeof state.canopyLayer.dispose === "function") { try { state.canopyLayer.dispose(); } catch (_) {} }
	state.canopyLayer = null;
	if (!old) return;
	try {
		const geos = new Set(), mats = new Set(), texs = new Set();
		old.scene.traverse((o) => {
			if (o.geometry && o.geometry !== SECTOR_GROUND_GEOM) geos.add(o.geometry);
			const ms = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
			for (const m of ms) {
				mats.add(m);
				for (const k of ["map", "alphaMap", "normalMap", "emissiveMap"]) if (m[k] && m[k] !== state.textures.leaves && m[k] !== state.textures.coastField && m[k] !== state.textures.skyCloud) texs.add(m[k]);
			}
		});
		for (const sec of state.sectionStates ? state.sectionStates.values() : []) {
			if (sec.artifact) {
				for (const t of sec.artifact.ownTextures || []) texs.add(t);
			}
		}
		for (const g of geos) { try { g.dispose(); } catch (_) {} }
		for (const m of mats) { try { m.dispose(); } catch (_) {} }
		for (const t of texs) { try { t.dispose(); } catch (_) {} }
	} catch (_) {}
	try { old.renderer.dispose(); } catch (_) {}
}

async function restoreFromManifest() { /* ATLAS-SMOOTH-LOAD: async sliced view */
	const t0 = now();
	const manifest = state.manifest;
	if (!manifest || !state.textures.coastField || !state.textures.leaves || !state.seaJson) throw new Error("cannot restore without manifest and shared assets");
	state.restoring = true;
	state.restoreStartedAt = t0;
	state.contextLost = false;
	state.revision = (state.revision || 0) + 1;
	state.openingCtl = null;
	if (typeof finishOpeningHold === "function") { try { finishOpeningHold("restore"); } catch (_) {} }
	state.heldView = null;
	if (state.worker) { try { state.worker.terminate(); } catch (_) {} state.worker = null; }
	state.pending.clear();
	if (state.loadRenderTimer) { clearTimeout(state.loadRenderTimer); state.loadRenderTimer = 0; }
	state.retryQueue = [];
	state.inflightCount = 0;
	for (const sec of state.sectionStates ? state.sectionStates.values() : []) { if (sec.retryTimer) clearTimeout(sec.retryTimer); }
	clearFallbacks("restore");
	const oldView = state.view;
	disposeOldView();
	state.view = null;
	state.fallbackRoot = null;
	if (oldView && oldView.canvas) { try { oldView.canvas.width = 1; oldView.canvas.height = 1; } catch (_) {} }
	// fresh rooftop kit materials for the restored WebGL context
	try {
		state.roofKit = createRoofKit(THREE, {
			mode: "merged", enabled: true,
			patchMaterial: (mat, kind) => patchPlainCloudMaterial(mat, "city-roof-" + kind),
			onError: (err, key) => ev("roof-batch-error", { key, error: String((err && err.message) || err) }),
		});
		state.roofKit.setManifest(manifest, ASSET_BASE);
	} catch (err) {
		state.roofKit = null;
		ev("roof-kit-disabled", { error: String((err && err.message) || err) });
	}
	// reset residency indexes and stream state; old geometry/ground textures released above
	state.forestChunks = [];
	state.bakedTrees = new Map();
	state.forestStats = { masses: 0, variants: [0, 0, 0, 0], trianglesDetail: 0, trianglesActive: 0, chunks: 0, detailedChunks: 0, lodSwaps: 0 };
	state.crownVersion = (state.crownVersion || 0) + 1;
	state.shadowState = null;
	state.shadowDirty = true;
	state.ready = false;
	state.allLoaded = false;
	state.allSettled = false;
	state.loadedSectors = 0;
	state.failedSectors = [];
	state.failedPriority = false;
	state.stalled = false;
	state.retrying = false;
	state.retryPendingKeys = new Set();
	state.fallbackActiveKeys = [];
	state.fallbackTimer = 0;
	state.firstLoadRenderRequested = false;
	state.metrics.readyAt = null;
	state.metrics.completeAt = null;
	state.metrics.readySnapshot = null;
	state.metrics.firstGeometryFrameAt = null;
	state.metrics.bytesFetchedTiles = 0;
	state.metrics.bytesFetchedTileBodies = 0;
	state.metrics.bytesDecodedTiles = 0;
	state.metrics.requestsStarted = 0;
	state.metrics.requestsCompleted = 0;
	state.metrics.requestsFailed = 0;
	state.metrics.retries = 0;
	state.metrics.timeouts = 0;
	state.metrics.shadowUpdates = 0;
	state.metrics.buildMsTotal = 0;
	state.metrics.buildMsMax = 0;
	state.metrics.gpuBytesLoaded = 0;
	state.assembly.startAt = null;
	state.assembly.active = false;
	state.assembly.settledCount = 0;
	state.assembly.suppressed = true;
	state.buildQueue = [];
	state.buildBusy = false;
	state.warmQueue = [];
	state.warmBusy = false;
	state.drainRetryTimer = 0;
	await createView(state.textures.coastField, manifest.shared.coastField, state.textures.leaves, state.seaJson);
	if (!state.view) throw new Error("restore view missing");
	renderFrame(now());
	setupSections();
	initWorker();
	pumpLoad();
	requestRender();
	ev("restore-start", { ms: Math.round(t0), sectors: Object.keys(manifest.sectors).length });
}

// ------------------------------------------------------------------ boot
async function boot() {
	const tModule = now();
	ev("module-start", { ms: Math.round(tModule) });
	window.addEventListener("error", (e) => ev("window-error", { message: String(e.message || e.error || e) }));
	window.addEventListener("unhandledrejection", (e) => ev("unhandled-rejection", { reason: String((e.reason && e.reason.message) || e.reason || e) }));
	// initial view + params
	const rp = restPoseFor(state.profile, location.search);
	const seedCam = env && env.initialCamera && typeof env.initialCamera === "object" ? env.initialCamera : null;
	const seedRest = seedCam ? resolveViewId(seedCam.restView) : null;
	const seedActive = seedCam ? (seedCam.free ? null : resolveViewId(seedCam.activeView)) : null;
	state.restView = seedRest || rp.view;
	state.pose = seedCam && seedCam.pose ? clampPose(seedCam.pose) : rp.pose;
	state.activeView = seedCam ? seedActive : rp.view;
	state.level = state.activeView && VIEW_DEFS[state.activeView] ? VIEW_DEFS[state.activeView].level : VIEW_DEFS[state.restView].level;
	state.activeArea = (state.activeView && VIEW_DEFS[state.activeView] && VIEW_DEFS[state.activeView].area) || VIEW_DEFS[state.restView].area;
	if (HUD_OFF) document.documentElement.classList.add("hud-off");
	if (!state.pinsVisible) $("#areaPin").style.display = "none";
	// build view buttons
	const vr = $("#viewRow");
	for (const id of VIEW_ORDER) {
		const b = document.createElement("button");
		b.type = "button"; b.dataset.view = id; b.id = `view-${id}`;
		b.textContent = VIEW_DEFS[id].label[state.language];
		b.setAttribute("aria-pressed", id === state.activeView ? "true" : "false");
		b.addEventListener("click", () => { suppressAssembly("view-button"); goToView(id); });
		vr.appendChild(b);
	}
	$("#btn-fly").addEventListener("click", () => toggleTour());
	$("#btn-reset").addEventListener("click", () => resetView());
	const sheetToggleBtn = $("#sheet-toggle");
	if (sheetToggleBtn) sheetToggleBtn.addEventListener("click", () => toggleSheet());
	const compassBtn = $("#compass");
	if (compassBtn) compassBtn.addEventListener("click", () => { alignNorth(); });
	const navBtn = $("#btn-nav");
	if (navBtn) navBtn.addEventListener("click", () => { const pad = $("#navPad"); setNavPadOpen(!!(pad && pad.hidden)); });
	const navPadEl = $("#navPad");
	if (navPadEl) navPadEl.addEventListener("click", (e) => {
		if (e.target.closest("#navPadClose")) { setNavPadOpen(false); return; }
		const b = e.target.closest("[data-nav]");
		if (!b) return;
		navPadAction(b.dataset.nav);
	});
	updateSheetCopy();
	updateMapToolsCopy();
	updateCompass(true);
	const retryBtn = $("#btn-retry");
	if (retryBtn) retryBtn.addEventListener("click", () => retryFailed());
	const backBtn = $("#btn-back");
	if (backBtn) backBtn.addEventListener("click", () => goBack());
	const crumbMap = { coast: "city", tulum: "city", aldea: "neighbourhood", muwan: "listing" };
	const crumbsEl = $("#crumbs");
	if (crumbsEl) {
		crumbsEl.addEventListener("click", (e) => { const li = e.target.closest("[data-crumb]"); if (!li) return; suppressAssembly("crumb"); goToView(crumbMap[li.dataset.crumb] || "city"); });
		crumbsEl.addEventListener("keydown", (e) => { if (e.key !== "Enter" && e.key !== " ") return; const li = e.target.closest("[data-crumb]"); if (!li) return; e.preventDefault(); suppressAssembly("crumb"); goToView(crumbMap[li.dataset.crumb] || "city"); });
	}
	window.atlasCity = buildApi();
	buildReviewPanel();
	initPowerWatch();
	if (REDUCED_MOTION_QUERY) {
		const onRM = (e) => {
			REDUCED_MOTION = !!e.matches;
			state.assembly.enabled = !ASSEMBLY_DISABLED && !REDUCED_MOTION;
			if (REDUCED_MOTION) suppressAssembly("reduced-motion");
			if (state.openingCtl) {
				state.openingCtl.setReducedMotion(REDUCED_MOTION);
				if (REDUCED_MOTION && state.openingCtl.isActive()) {
					const rr = state.openingCtl.snapToRest({ now: now(), reason: "reduced-motion" });
					if (rr.pose) state.pose = clampPose(rr.pose);
					const rv = resolveViewId(rr.opening && rr.opening.restView) || state.restView;
					markActiveView(rv);
					populateDashboard();
					openingEventsEmit(rr.events);
					updateAreaPin();
					applyPose();
				}
			}
			ev("reduced-motion-change", { reduced: REDUCED_MOTION });
			syncAmbient();
			requestRender();
			updateReviewPanel();
		};
		if (REDUCED_MOTION_QUERY.addEventListener) {
			REDUCED_MOTION_QUERY.addEventListener("change", onRM);
			nativeCleanups.push(() => { try { REDUCED_MOTION_QUERY.removeEventListener("change", onRM); } catch (_) {} });
		} else if (REDUCED_MOTION_QUERY.addListener) {
			REDUCED_MOTION_QUERY.addListener(onRM);
			nativeCleanups.push(() => { try { REDUCED_MOTION_QUERY.removeListener(onRM); } catch (_) {} });
		}
	}
	// input/context listeners can be attached before WebGL init so a failed start still
	// leaves the dashboard journey interactive
	bindCanvasEvents($("#c"));
	bindKeyboard();
	bindContextRecovery($("#c"));
	bindRevealInputGuards(); /* ATLAS-SMOOTH-LOAD: any input snaps the reveal */
	document.addEventListener("visibilitychange", () => {
		state.hidden = !!document.hidden;
		ev("visibility", { hidden: state.hidden });
		const visNow = now();
		if (state.hidden) {
			state.hiddenAt = visNow;
			if (state.openingCtl) state.openingCtl.setHidden(true, visNow);
			if (state.loop.running) cancelAnimationFrame(state.loop.rafId);
			state.loop.running = false; state.loop.rafId = 0;
			stopAmbient("hidden");
			state.world.lastSimUpdateAt = null;
		} else {
			const hiddenDelta = state.hiddenAt != null ? Math.max(0, visNow - state.hiddenAt) : 0;
			state.hiddenAt = null;
			if (state.openingCtl) state.openingCtl.setHidden(false, visNow);
			if (state.flight && hiddenDelta) state.flight.startAt += hiddenDelta;
			if (state.transition && hiddenDelta) state.transition.startAt += hiddenDelta;
			requestRender();
		}
	});

	// manifest + shared assets in parallel; snapshot populates the dashboard as soon as it
	// arrives and never blocks the first 3D frame (static HTML already carries Tulum copy)
	const manifestP = fetch(ASSET_BASE + "sectors.json", { cache: "default" }).then((r) => { if (!r.ok) throw new Error("manifest HTTP " + r.status); return r.json(); });
	const seaP = fetch(ASSET_BASE + "sea.json", { cache: "default" }).then((r) => { if (!r.ok) throw new Error("sea HTTP " + r.status); return r.json(); });
	const kitP = fetchBuffer(ASSET_BASE + "shared/kit.bin").then((ab) => { state.kit = parseKit(ab); state.prototypes = state.kit.protos; state.metrics.bytesShared += ab.byteLength; ev("kit-ready", { bytes: ab.byteLength, ms: Math.round(now()) }); return state.kit; });
	const texLoader = new THREE.TextureLoader();
	const leavesP = texLoader.loadAsync(ASSET_BASE + "shared/textures/leaves.webp").then((t) => { t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; state.textures.leaves = t; state.metrics.bytesShared += 331950; state.textures.leavesBytes = 331950; return t; });
	const fieldP = texLoader.loadAsync(ASSET_BASE + "shared/coast-field.webp").then((t) => { t.colorSpace = THREE.NoColorSpace; t.flipY = false; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = state.profile === "phone" ? 2 : 4; t.wrapS = THREE.ClampToEdgeWrapping; t.wrapT = THREE.ClampToEdgeWrapping; t.needsUpdate = true; state.textures.coastField = t; state.textures.coastFieldBytes = 2254310; state.metrics.bytesShared += 2254310; return t; });
	const [manifest, seaJson, , leaves, field] = await Promise.all([manifestP, seaP, kitP, leavesP, fieldP]);
	if (destroyed) { try { leaves.dispose(); field.dispose(); } catch (_) {} return; }
	state.manifest = manifest;
	state.seaJson = seaJson;
	if (env && env.initialSelection) applyNativeSelection(env.initialSelection, { silent: true });
	else if (nativeSelection) applyNativeSelection(nativeSelection, { silent: true });
	await smoothBootYield("boot-shared"); /* ATLAS-SMOOTH-LOAD: leave texture onload task */
	if (destroyed) return;
	state.metrics.bytesShared = manifest.shared.kit.bytes + manifest.shared.leaves.bytes + manifest.shared.coastField.bytes + manifest.shared.sea.bytes;
	try {
		state.roofKit = createRoofKit(THREE, {
			mode: "merged",
			enabled: true,
			patchMaterial: (mat, kind) => patchPlainCloudMaterial(mat, "city-roof-" + kind),
			onError: (err, key) => ev("roof-batch-error", { key, error: String((err && err.message) || err) }),
		});
		state.roofKit.setManifest(manifest, ASSET_BASE);
	} catch (err) {
		state.roofKit = null;
		ev("roof-kit-disabled", { error: String((err && err.message) || err) });
	}
	await smoothBootYield("boot-roof-kit");
	ev("manifest-ready", { version: manifest.buildVersion, sectors: manifest.tileCount || Object.keys(manifest.sectors).length, ms: Math.round(now()) });
	// create scene with first-paint sky/sea/horizon
	if (destroyed) return;
	await createView(field, manifest.shared.coastField, leaves, seaJson);
	if (destroyed || !state.view) return;
	state.metrics.usableAt = state.metrics.usableAt || now();
	if (window.ResizeObserver) new ResizeObserver(() => handleResize("observer")).observe(state.view.canvas);
	window.addEventListener("resize", () => handleResize("window-resize"));
	// start sector fetches before the first shader-compiling frame so worker decode
	// overlaps first paint (callbacks run after boot yields, once the view exists)
	setupSections();
	initWorker();
	if (typeof openingStartFallbackPreload === "function") { try { openingStartFallbackPreload(); } catch (_) {} }
	await warmSceneBeforeFirstFrame(); /* ATLAS-SMOOTH-LOAD: budgeted program warm */
	if (destroyed) return;
	initOpeningPins();
	initOpeningInputGuards();
	startOpeningFlight({ hasSeedCamera: !!seedCam });
	state.bootLoadGateOpen = true;
	pumpLoad(); /* ATLAS-OPENING-R3: first fetches follow the screen-importance hold order */
	// first paint (sky + sea + horizon)
	if (!state.hidden) renderFrame(now());
	if (typeof openingMarkFirstFrame === "function") { try { openingMarkFirstFrame(now()); } catch (_) {} }
	ev("first-frame-done", { ms: Math.round(now()), firstPaintAt: Math.round(state.metrics.firstPaintAt || now()) });
}
function handleBootFailure(err) {
	if (destroyed) return;
	state.viewBuilding = false;
	state.failedWebgl = true;
	state.metrics.usableAt = state.metrics.usableAt || now();
	try { document.documentElement.classList.add("webgl-failed"); } catch (_) {}
	ev("boot-error", { error: String((err && err.stack) || err) });
	try { $("#boot").classList.add("hidden"); } catch (_) {}
	try { const t = $("#toast"); if (t) t.classList.remove("show"); } catch (_) {}
}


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
		if (typeof finishOpeningHold === "function") { try { finishOpeningHold("dispose"); } catch (_) {} }
		if (state.openingHoldWarmTimer) { try { clearTimeout(state.openingHoldWarmTimer); } catch (_) {} state.openingHoldWarmTimer = 0; }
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
		if (!ctl || !ctl.isActive()) { if (typeof finishOpeningHold === "function") finishOpeningHold(reason || "stop"); return { interrupted: false }; }
		const res = ctl.interrupt({ now: now(), reason: reason || "input" });
		if (res.pose && opts.applyPose !== false) state.pose = clampPose(res.pose);
		openingEventsEmit(res.events);
		if (typeof finishOpeningHold === "function") finishOpeningHold("stop:" + (reason || "input"));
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
		if (state.openingFallback) { if (state.openingFallback.coverFadeBase == null) state.openingFallback.coverFadeBase = WORLD_U.uCoverFade.value; WORLD_U.uCoverFade.value = 0.0; }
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
	function updateOpening(t) {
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
	function redirectOpening(viewId, targetPose, durationS) {
		const ctl = state.openingCtl;
		if (!ctl || !ctl.isActive()) return false;
		const res = ctl.redirect({ now: now(), targetPose, targetView: viewId, durationS: durationS || 3.6 });
		if (!res.redirected) return false;
		if (state.openingHold && state.openingHold.active && !state.openingHold.motion) {
			startOpeningMotion(now(), "redirect", state.openingHold);
		}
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
