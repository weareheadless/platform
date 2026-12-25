/**
 * Atlas V4 native same-site world component (W1/W2).
 *
 * A progressive enhancement shell around the generated combined V4 runtime
 * (`/_front/atlas-world-v4/<hash>/runtime.mjs`). It owns no page data, history or
 * dashboard: the page feeds selection/view/locale/clock through this handle and
 * listens for user-driven control changes. The native path never requests the
 * frozen P02 `snapshot.json` and never renders the standalone dashboard.
 *
 * See INTERFACE.md in this folder for the contract, selection/precision rules,
 * restore snapshot, events and asset package details.
 */
import { WORLD_V4_MANIFEST as PACKAGE_MANIFEST } from "./manifest.generated.ts";
import type { WorldTrafficSignal } from "../../lib/live-types";

export interface WorldV4Pose {
	x: number;
	y: number;
	z: number;
	headingDeg: number;
	pitchDeg: number;
}

export interface WorldV4Camera {
	pose: WorldV4Pose;
	restView: "city" | "neighbourhood" | "listing";
	activeView: "city" | "neighbourhood" | "listing" | null;
	free: boolean;
}

export interface WorldV4NearbyPoi {
	lng: number;
	lat: number;
	name: string | null;
	category: string;
	meters: number;
	distance: string;
	label: string;
}

export interface WorldV4OpeningHome {
	slug: string;
	title: string;
	photo: string;
	photoAlt?: string | null;
	priceLabel: string;
	updatedLabel: string;
	lng: number;
	lat: number;
}

export interface WorldV4Selection {
	id?: string | null;
	slug?: string | null;
	name?: string;
	areaLabel?: string;
	lng?: number | null;
	lat?: number | null;
	anchor?: [number, number] | null;
	precisionNote?: string;
	href?: string;
	/** Starting price as the page shows it; the popup prints it only when present. */
	priceLabel?: string;
	/** Real nearby POIs for the listed home (within 1.5 km, max 12); empty/absent = none. */
	nearbyPois?: WorldV4NearbyPoi[];
}

export interface WorldV4Pin {
	id?: string | null;
	slug?: string | null;
	name?: string;
	lng?: number | null;
	lat?: number | null;
	anchor?: [number, number] | null;
	/** Shown in neighbourhood/listing labels ("Name · price"); absent = name only. */
	priceLabel?: string;
	/** True when the listing has no published ask (labels keep the name only in neighbourhood). */
	priceOnRequest?: boolean;
	/** Observed/updated ISO date, used only to rank label collisions. */
	updatedAt?: string | null;
}

export interface WorldV4OpeningState {
	active: boolean;
	phase: string;
	elapsedS: number;
	durationS: number;
	progress: number;
	waitingForScenery: boolean;
	held: boolean;
	heldReason: string | null;
	interruptedBy: string | null;
	pinProgress: number;
	pinsVisible: boolean;
	restView: WorldV4View;
	redirects: number;
	paused: boolean;
	reducedMotion: boolean;
	holdIndex?: number | null;
	holdSlug?: string | null;
	holdProgress?: number;
	stopCount?: number;
	preRoll?: boolean;
	preRollReason?: string | null;
	preRollElapsedS?: number;
	holdCapS?: number;
}

export type WorldV4View = "city" | "neighbourhood" | "listing";
export type WorldV4Locale = "en" | "es";
export type WorldV4Clock =
	| "day"
	| "sunset"
	| "night"
	| "live"
	| { preset?: "day" | "sunset" | "night" | "live"; time?: string; date?: string; advance?: boolean; live?: boolean };
export type WorldV4Effects = false | "none" | Record<string, boolean>;

export interface WorldV4Options {
	assetBase?: string;
	locale?: WorldV4Locale;
	units?: "usd" | "mxn";
	view?: WorldV4View;
	selection?: WorldV4Selection | null;
	restore?: WorldV4Camera | WorldV4Snapshot | null;
	camera?: WorldV4Camera | null;
	clock?: WorldV4Clock;
	effects?: WorldV4Effects;
	reducedMotion?: boolean;
	fallbackImage?: string;
	fallbackLabel?: string;
	autoStart?: boolean;
	opening?: "auto" | "off";
	pins?: WorldV4Pin[];
	/** Up to 3 latest real homes the opening glides past with a floating world card. */
	openingHomes?: WorldV4OpeningHome[];
	/** Live corridor traffic signals (mapped to moving vehicle density/speed; absent = simulated). */
	traffic?: WorldTrafficSignal | null;
	onEvent?: (event: WorldV4Event) => void;
}

export interface WorldV4Patch {
	locale?: WorldV4Locale;
	units?: "usd" | "mxn";
	view?: WorldV4View;
	selection?: WorldV4Selection | null;
	camera?: WorldV4Camera | null;
	clock?: WorldV4Clock;
	effects?: WorldV4Effects;
	fallbackImage?: string;
	fallbackLabel?: string;
	frameSelection?: boolean;
	immediate?: boolean;
}

export interface WorldV4RevealProgress {
	fraction: number;
	settledFraction: number;
	revealed: number;
	settled: number;
	total: number;
	sectorsPending: number;
	pending: number;
	waiting: number;
	settling: number;
	building: number;
	warming: number;
	loading: number;
	failed: number;
	layersPending: number;
	layersRevealing: number;
	layersHidden: number;
	animation: boolean;
	suppressed: boolean;
	complete: boolean;
	startedAt: number | null;
}

export interface WorldV4Capabilities {
	loadedSectors: number;
	totalSectors: number;
	failedSectors: string[];
	degraded: boolean;
	webgl: boolean;
	contextLost: boolean;
	allLoaded: boolean;
	completeAt: number | null;
	readyAt: number | null;
	revealFraction: number;
	sectorsPending: number;
	revealSettled: number;
	revealTotal: number;
	revealLayersPending: number;
	revealComplete: boolean;
	// bytesFetchedTiles is actual wire transfer of tile attempts (Content-Length when the
	// response is transport-decoded); bodies/decoded separate response body and post-gunzip
	// payload bytes, and the request counters distinguish retries/load/decode from transfer.
	bytesFetchedTiles: number;
	bytesFetchedTileBodies: number;
	bytesDecodedTiles: number;
	tileRequestsStarted: number;
	tileRequestsCompleted: number;
	tileRequestsFailed: number;
	tileRetries: number;
}

export interface WorldV4State {
	status: "idle" | "loading" | "ready" | "complete" | "fallback" | "contextlost" | "destroyed";
	mounted: boolean;
	ready: boolean;
	fallback: boolean;
	fallbackReason: string | null;
	view: WorldV4View;
	activeView: WorldV4View | null;
	restView: WorldV4View;
	freeView: boolean;
	camera: WorldV4Camera | null;
	pose: WorldV4Pose | null;
	selection: WorldV4Selection | null;
	selectionAnchor: [number, number] | null;
	locale: WorldV4Locale;
	units: "usd" | "mxn";
	clock: unknown;
	effects: Record<string, boolean> | null;
	opening: WorldV4OpeningState | null;
	reveal: WorldV4RevealProgress | null;
	assetBase: string;
	packageHash: string;
	baseVersion: string;
	capabilities: WorldV4Capabilities;
}

export interface WorldV4Event {
	type: string;
	at: number;
	[key: string]: unknown;
}

export interface WorldV4Snapshot {
	camera: WorldV4Camera | null;
	selection: WorldV4Selection | null;
	locale: WorldV4Locale;
	units: "usd" | "mxn";
	view: WorldV4View;
	clock: unknown;
	effects: Record<string, boolean> | null;
	wasReady: boolean;
}

export interface WorldV4Handle {
	ready: Promise<WorldV4State>;
	start(): Promise<WorldV4State>;
	update(patch: WorldV4Patch): WorldV4State;
	getState(): WorldV4State;
	getCamera(): WorldV4Camera | null;
	/** Screen position (canvas CSS px) of a ground point in V4 metres, through the live camera. */
	projectGround(x: number, z: number, y?: number): { x: number; y: number; behind: boolean } | null;
	/** Screen position of one real listing pin, through the live camera at its displayed anchor height. */
	pinScreen(slug: string): { x: number; y: number; behind: boolean; onScreen: boolean; height: number } | null;
	/** Live camera projection metrics (fov/aspect/canvas CSS size), for page camera fitting. */
	projection(): { fovDeg: number; aspect: number; width: number; height: number } | null;
	/** Mark the numbered compare picks on the runtime's own scene pins. */
	setPickedPins(entries: Array<{ slug: string; order?: number }>): number;
	/** Run a callback after every runtime pose/camera application (same frame as the pins). */
	setFrameHook(fn: (() => void) | null): boolean;
	/** The manifest's coordinate frame (origin lng/lat and metres per degree), once loaded. */
	coordinateFrame(): { originLonLat: [number, number]; mPerDeg: { m_lon: number; m_lat: number } } | null;
	restoreCamera(camera: WorldV4Camera): WorldV4State;
	select(selection: WorldV4Selection | null, opts?: { frame?: boolean; immediate?: boolean }): WorldV4State;
	setView(view: WorldV4View, opts?: { frameSelection?: boolean; immediate?: boolean }): WorldV4State;
	setLocale(locale: WorldV4Locale): WorldV4State;
	setClock(clock: WorldV4Clock): WorldV4State;
	setEffects(effects: WorldV4Effects): WorldV4State;
	setTraffic(traffic: WorldTrafficSignal | null): WorldV4State;
	/** Current land-traffic mapping state from the runtime (live corridor matches + vehicle activity). */
	traffic(): unknown;
	resize(): WorldV4State;
	skipOpening(): WorldV4State;
	replayOpening(opts?: { immediate?: boolean }): WorldV4State;
	getOpening(): WorldV4OpeningState | null;
	getRevealProgress(): WorldV4RevealProgress | null;
	retry(): Promise<WorldV4State>;
	destroy(): WorldV4Snapshot;
	on(type: string, listener: (event: WorldV4Event) => void): () => void;
}

const EFFECT_KEYS = [
	"water", "glints", "atmosphere", "daynight", "windows", "boat", "colectivo", "traffic", "boats", "wakes", "birds",
	"streetlights", "rooflife", "ambient", "cloudshade", "wind", "surf",
];
const VIEW_IDS: WorldV4View[] = ["city", "neighbourhood", "listing"];
const DEFAULT_PACKAGE_BASE = String(PACKAGE_MANIFEST.base);
const PACKAGE_HASH = String(PACKAGE_MANIFEST.hash);
const BASE_VERSION = String(PACKAGE_MANIFEST.baseVersion);

const LABELS = {
	en: {
		loading: "Loading the aerial world…",
		idle: "Aerial world ready to load",
		fallback: "The aerial world is unavailable right now — listings and details remain usable.",
		retry: "Retry",
		root: "Tulum aerial world",
	},
	es: {
		loading: "Cargando el mundo aéreo…",
		idle: "Mundo aéreo listo para cargar",
		fallback: "El mundo aéreo no está disponible ahora — los listados y detalles siguen disponibles.",
		retry: "Reintentar",
		root: "Mundo aéreo de Tulum",
	},
} as const;

const ROOT_TEMPLATE = `
<canvas id="c" tabindex="0" aria-label="Tulum whole-city aerial miniature" aria-describedby="mapHelp"></canvas>
<p id="mapHelp" class="sr-only">Drag to pan, right-drag or Shift-drag to rotate and tilt, scroll to zoom. Arrow keys pan, Q and E rotate, Z and X tilt, plus and minus zoom, N faces north, R resets, F starts the aerial tour. Controls act when focus is inside the aerial world.</p>
<div id="mapStatus" class="sr-only" role="status" aria-live="polite"></div>
<div id="pins" aria-hidden="true">
	<div class="area-pin" id="areaPin" role="note" aria-label="Approximate area" style="opacity:0">
		<div class="ring" aria-hidden="true"></div>
		<div class="area-card"><div class="k" id="areaK">Approximate area</div><div class="apx" id="areaApx">Approximate area</div><div class="p" id="areaP" hidden></div><div class="s" id="areaS">Location precision unknown — not a rooftop point</div><button type="button" class="go" id="areaGo" hidden></button></div>
	</div>
</div>
<div id="openingPins" aria-hidden="true"></div>
<div id="openingProgress" class="aw4-opening-progress" role="status" aria-live="polite" aria-hidden="true"></div>
<div id="nearbyPois" aria-hidden="true"></div>
<div id="openingCard" hidden></div>
<div class="aw4-fallback" data-aw4-fallback hidden>
	<div class="aw4-fallback__msg" data-aw4-fallback-msg></div>
	<button type="button" class="aw4-fallback__btn" data-aw4-retry>Retry</button>
</div>
<div id="controls" role="group" aria-label="Selection levels and map controls">
	<div class="level-status" id="levelStatus" role="status">Level 1 of 3 · City</div>
	<div class="row" id="viewRow"><span class="views-label" id="viewsLabel">Views</span></div>
	<div class="row" id="actionRow">
		<button type="button" id="btn-back" hidden>← City</button>
		<button type="button" id="btn-fly" class="primary" aria-pressed="false">▶ Aerial tour</button>
		<button type="button" id="btn-reset" class="primary">↺ Reset</button>
	</div>
</div>
<div id="mapTools" role="group" aria-label="Map compass and movement controls">
	<button type="button" id="compass" aria-label="Compass. Activate to align with north." title="Align to north">
		<svg viewBox="0 0 48 48" aria-hidden="true">
			<circle cx="24" cy="24" r="21.5" fill="none" stroke="rgba(239,233,220,0.26)" stroke-width="1"/>
			<line x1="24" y1="1" x2="24" y2="4.5" stroke="rgba(239,233,220,0.7)" stroke-width="1.2"/>
			<g id="compassRose">
				<text x="24" y="13.5" text-anchor="middle" font-size="7" font-weight="700" fill="#fff6e2" font-family="Space Grotesk, sans-serif">N</text>
				<polygon points="24,17.5 27.2,27 24,29.5 20.8,27" fill="#f08a5c"/>
				<polygon points="24,40 20.8,27 24,24.5 27.2,27" fill="rgba(239,233,220,0.42)"/>
				<circle cx="24" cy="27" r="1.6" fill="#fff6e2"/>
			</g>
		</svg>
		<span class="compass-deg" id="compassDeg" aria-hidden="true">104°</span>
	</button>
	<button type="button" id="btn-nav" aria-expanded="false" aria-controls="navPad" aria-label="Open accessible map movement controls">Move</button>
</div>
<div id="navPad" hidden role="group" aria-label="Accessible map movement controls">
	<div class="np-head"><div class="np-title" id="navPadTitle">Move the map</div><button type="button" id="navPadClose" aria-label="Close map movement controls" title="Close">×</button></div>
	<div class="np-grid">
		<button type="button" data-nav="pan-left" aria-label="Pan left"><span class="np-long">◀ Pan</span><span class="np-short">◀</span></button>
		<button type="button" data-nav="pan-up" aria-label="Pan up"><span class="np-long">▲ Pan</span><span class="np-short">▲</span></button>
		<button type="button" data-nav="pan-right" aria-label="Pan right"><span class="np-long">Pan ▶</span><span class="np-short">▶</span></button>
		<button type="button" data-nav="pan-down" aria-label="Pan down"><span class="np-long">Pan ▼</span><span class="np-short">▼</span></button>
		<button type="button" data-nav="rot-left" aria-label="Rotate left"><span class="np-long">↺ Rotate</span><span class="np-short">↺</span></button>
		<button type="button" data-nav="rot-right" aria-label="Rotate right"><span class="np-long">Rotate ↻</span><span class="np-short">↻</span></button>
		<button type="button" data-nav="tilt-up" aria-label="Tilt toward horizon"><span class="np-long">Tilt ▲</span><span class="np-short">T▲</span></button>
		<button type="button" data-nav="tilt-down" aria-label="Tilt toward top-down"><span class="np-long">Tilt ▼</span><span class="np-short">T▼</span></button>
		<button type="button" data-nav="zoom-in" aria-label="Zoom in"><span class="np-long">Zoom +</span><span class="np-short">+</span></button>
		<button type="button" data-nav="zoom-out" aria-label="Zoom out"><span class="np-long">Zoom −</span><span class="np-short">−</span></button>
		<button type="button" data-nav="north" aria-label="Face north"><span class="np-long">N North</span><span class="np-short">N</span></button>
	</div>
	<div class="np-hint" id="navPadHint">Drag to pan · Right-drag or Shift-drag to rotate / tilt · Scroll to zoom · Two fingers twist, pinch and tilt · Keys: arrows, Q/E, Z/X, N, R</div>
</div>
<div id="toast" role="status" aria-live="polite"></div>
<div id="loadStatus" role="alert" aria-live="assertive" aria-atomic="true" hidden><span id="loadStatusMsg"></span><button type="button" id="btn-retry">Retry</button></div>
<div id="boot"><div class="bt"><b>Costa Atlas</b><span id="bootText">Tulum · whole-city aerial overview</span></div></div>
`;

const cssRefs = new Map<string, { link: HTMLLinkElement; count: number }>();
const moduleCache = new Map<string, Promise<any>>();
// base runtime.mjs URL -> highest used retry generation. A failed dynamic import is cached by the
// browser module map for its exact URL, so a later explicit retry (or remount) must use a fresh
// query URL; a successful retry keeps its URL cached and reusable.
const moduleGenerations = new Map<string, number>();

function resolveBase(assetBase?: string): string {
	const raw = String(assetBase || DEFAULT_PACKAGE_BASE);
	return raw.endsWith("/") ? raw : raw + "/";
}

function absoluteUrl(rel: string, base?: string): string {
	const resolved = resolveBase(base) + rel.replace(/^\.?\//, "");
	try {
		return new URL(resolved, typeof document !== "undefined" ? document.baseURI : "http://localhost/").href;
	} catch (_) {
		return resolved;
	}
}

function retainCss(base: string): () => void {
	if (typeof document === "undefined") return () => {};
	const href = absoluteUrl("world-v4.css", base);
	let entry = cssRefs.get(href);
	if (!entry) {
		const link = document.createElement("link");
		link.rel = "stylesheet";
		link.href = href;
		link.dataset.atlasWorldV4 = PACKAGE_HASH;
		document.head.appendChild(link);
		entry = { link, count: 0 };
		cssRefs.set(href, entry);
	}
	entry.count++;
	let released = false;
	return () => {
		if (released) return;
		released = true;
		const current = cssRefs.get(href);
		if (!current) return;
		current.count--;
		if (current.count <= 0) {
			try { current.link.remove(); } catch (_) {}
			cssRefs.delete(href);
		}
	};
}

function loadRuntimeModule(base: string, opts: { fresh?: boolean } = {}): Promise<any> {
	const baseHref = absoluteUrl("runtime.mjs", base);
	let generation = moduleGenerations.get(baseHref) ?? 0;
	if (opts.fresh) generation = Math.max(generation + 1, 1);
	const href = generation > 0
		? `${baseHref}${baseHref.includes("?") ? "&" : "?"}retry=${generation}`
		: baseHref;
	let promise = moduleCache.get(href);
	if (!promise) {
		const attemptGeneration = generation;
		promise = import(/* @vite-ignore */ href).then((mod) => {
			if (attemptGeneration > 0) moduleGenerations.set(baseHref, attemptGeneration);
			return mod;
		}).catch((error) => {
			moduleCache.delete(href);
			const current = moduleGenerations.get(baseHref) ?? 0;
			moduleGenerations.set(baseHref, Math.max(current, attemptGeneration + 1));
			throw error;
		});
		moduleCache.set(href, promise);
	}
	return promise;
}

/** Preload the runtime module and stylesheet for a package base without mounting a world. */
export function preloadWorldV4(options: { assetBase?: string } = {}): Promise<any> {
	return loadRuntimeModule(resolveBase(options.assetBase));
}

export const WORLD_V4_MANIFEST = {
	schema: PACKAGE_MANIFEST.schema,
	hash: PACKAGE_HASH,
	base: DEFAULT_PACKAGE_BASE,
	runtime: PACKAGE_MANIFEST.runtime,
	css: PACKAGE_MANIFEST.css,
	baseVersion: BASE_VERSION,
	totals: PACKAGE_MANIFEST.totals,
} as const;

function defaultLocale(): WorldV4Locale {
	if (typeof document !== "undefined" && /^es\b/i.test(document.documentElement.lang || "")) return "es";
	return "en";
}

function normalizeView(value: unknown): WorldV4View {
	const v = String(value || "").toLowerCase();
	if (v === "overview" || v === "ciudad") return "city";
	if (v === "aldea" || v === "barrio") return "neighbourhood";
	if (v === "muwan" || v === "anuncio" || v === "home") return "listing";
	return v === "neighbourhood" || v === "listing" ? v : "city";
}

function extractCamera(value: WorldV4Camera | WorldV4Snapshot | null | undefined): WorldV4Camera | null {
	if (!value || typeof value !== "object") return null;
	const maybeSnapshot = value as WorldV4Snapshot;
	const raw: any = maybeSnapshot.camera && maybeSnapshot.camera.pose ? maybeSnapshot.camera : value;
	if (!raw || !raw.pose || typeof raw.pose !== "object") return null;
	const pose = raw.pose;
	const nums = [pose.x, pose.y, pose.z, pose.headingDeg, pose.pitchDeg];
	if (!nums.every((n) => typeof n === "number" && Number.isFinite(n))) return null;
	return {
		pose: { x: pose.x, y: pose.y, z: pose.z, headingDeg: pose.headingDeg, pitchDeg: pose.pitchDeg },
		restView: normalizeView(raw.restView),
		activeView: raw.free ? null : raw.activeView ? normalizeView(raw.activeView) : null,
		free: raw.free != null ? !!raw.free : !raw.activeView,
	};
}

function clockToQuery(params: URLSearchParams, clock: WorldV4Clock | undefined): void {
	if (typeof clock === "string") {
		if (["day", "sunset", "night", "live"].includes(clock)) params.set("clock", clock);
		return;
	}
	if (!clock || typeof clock !== "object") return;
	if (clock.live || clock.preset === "live") params.set("clock", "live");
	else if (clock.preset && ["day", "sunset", "night"].includes(clock.preset)) params.set("clock", clock.preset);
	if (clock.time) params.set("t", clock.time);
	if (clock.date) params.set("date", clock.date);
	if (clock.advance) params.set("advance", "1");
}

function effectsToQuery(params: URLSearchParams, effects: WorldV4Effects | undefined): void {
	if (effects === false || effects === "none") {
		for (const key of EFFECT_KEYS) params.set(key, "0");
		return;
	}
	if (effects && typeof effects === "object") {
		for (const key of EFFECT_KEYS) if (key in effects) params.set(key, effects[key] ? "1" : "0");
	}
}

function normalizeSelection(selection: WorldV4Selection | null | undefined): WorldV4Selection | null {
	if (!selection || typeof selection !== "object") return null;
	const brief: WorldV4Selection = {};
	if (selection.id != null) brief.id = String(selection.id);
	if (selection.slug != null) brief.slug = String(selection.slug);
	if (selection.name != null) brief.name = String(selection.name);
	if (selection.areaLabel != null) brief.areaLabel = String(selection.areaLabel);
	if (typeof selection.lng === "number" && Number.isFinite(selection.lng)) brief.lng = selection.lng;
	if (typeof selection.lat === "number" && Number.isFinite(selection.lat)) brief.lat = selection.lat;
	if (Array.isArray(selection.anchor) && selection.anchor.length >= 2 && Number.isFinite(selection.anchor[0]) && Number.isFinite(selection.anchor[1])) {
		brief.anchor = [Number(selection.anchor[0]), Number(selection.anchor[1])];
	}
	if (typeof selection.precisionNote === "string" && selection.precisionNote) brief.precisionNote = selection.precisionNote;
	if (typeof selection.href === "string" && selection.href) brief.href = selection.href;
	if (typeof selection.priceLabel === "string" && selection.priceLabel) brief.priceLabel = selection.priceLabel;
	if (Array.isArray(selection.nearbyPois)) {
		const pois: WorldV4NearbyPoi[] = [];
		for (const poi of selection.nearbyPois) {
			if (!poi || typeof poi !== "object") continue;
			if (typeof poi.lng !== "number" || !Number.isFinite(poi.lng) || typeof poi.lat !== "number" || !Number.isFinite(poi.lat)) continue;
			if (pois.length >= 12) break;
			pois.push({
				lng: poi.lng,
				lat: poi.lat,
				name: typeof poi.name === "string" && poi.name ? poi.name : null,
				category: typeof poi.category === "string" ? poi.category : "other",
				meters: typeof poi.meters === "number" && Number.isFinite(poi.meters) ? poi.meters : 0,
				distance: typeof poi.distance === "string" ? poi.distance : "",
				label: typeof poi.label === "string" ? poi.label : String(poi.name ?? ""),
			});
		}
		brief.nearbyPois = pois;
	}
	return brief;
}

function selectionKey(selection: WorldV4Selection | null | undefined): string {
	return JSON.stringify(normalizeSelection(selection));
}

function normalizePins(pins: WorldV4Pin[] | undefined): WorldV4Pin[] {
	if (!Array.isArray(pins)) return [];
	const out: WorldV4Pin[] = [];
	for (const pin of pins) {
		if (!pin || typeof pin !== "object") continue;
		const brief: WorldV4Pin = {};
		if (pin.id != null) brief.id = String(pin.id);
		if (pin.slug != null) brief.slug = String(pin.slug);
		if (pin.name != null) brief.name = String(pin.name);
		if (typeof pin.lng === "number" && Number.isFinite(pin.lng)) brief.lng = pin.lng;
		if (typeof pin.lat === "number" && Number.isFinite(pin.lat)) brief.lat = pin.lat;
		if (Array.isArray(pin.anchor) && pin.anchor.length >= 2 && Number.isFinite(Number(pin.anchor[0])) && Number.isFinite(Number(pin.anchor[1]))) {
			brief.anchor = [Number(pin.anchor[0]), Number(pin.anchor[1])];
		}
		if (typeof pin.priceLabel === "string" && pin.priceLabel) brief.priceLabel = pin.priceLabel;
		if (typeof pin.priceOnRequest === "boolean") brief.priceOnRequest = pin.priceOnRequest;
		if (typeof pin.updatedAt === "string" && pin.updatedAt) brief.updatedAt = pin.updatedAt;
		if (brief.anchor || (brief.lng != null && brief.lat != null)) out.push(brief);
	}
	return out;
}

function normalizeOpeningHomes(homes: WorldV4OpeningHome[] | undefined): WorldV4OpeningHome[] {
	if (!Array.isArray(homes)) return [];
	const out: WorldV4OpeningHome[] = [];
	for (const home of homes) {
		if (!home || typeof home !== "object" || out.length >= 3) continue;
		if (typeof home.slug !== "string" || !home.slug) continue;
		if (typeof home.lng !== "number" || !Number.isFinite(home.lng) || typeof home.lat !== "number" || !Number.isFinite(home.lat)) continue;
		if (typeof home.photo !== "string" || !home.photo) continue;
		out.push({
			slug: home.slug,
			title: String(home.title || home.slug),
			photo: home.photo,
			photoAlt: typeof home.photoAlt === "string" && home.photoAlt ? home.photoAlt : null,
			priceLabel: String(home.priceLabel || ""),
			updatedLabel: String(home.updatedLabel || ""),
			lng: home.lng,
			lat: home.lat,
		});
	}
	return out;
}

function normalizeWorldTraffic(traffic: WorldTrafficSignal | null | undefined): WorldTrafficSignal | null {
	if (!traffic || typeof traffic !== "object") return null;
	const corridors: WorldTrafficSignal["corridors"] = [];
	if (Array.isArray(traffic.corridors)) {
		for (const c of traffic.corridors) {
			if (!c || typeof c !== "object" || typeof c.id !== "string") continue;
			const path = Array.isArray(c.worldPath) ? c.worldPath.filter((n) => typeof n === "number" && Number.isFinite(n)) : [];
			if (path.length < 4 || path.length % 2 !== 0) continue;
			corridors.push({
				id: c.id,
				label: typeof c.label === "string" ? c.label : c.id,
				state: c.state === "live" || c.state === "stale" || c.state === "estimated" ? c.state : "estimated",
				worldPath: path.slice(),
				matchRadiusM: typeof c.matchRadiusM === "number" && Number.isFinite(c.matchRadiusM) ? c.matchRadiusM : 35,
				densityFactor: typeof c.densityFactor === "number" && Number.isFinite(c.densityFactor) ? c.densityFactor : 1,
				speedFactor: typeof c.speedFactor === "number" && Number.isFinite(c.speedFactor) ? c.speedFactor : 1,
				confidence: typeof c.confidence === "number" && Number.isFinite(c.confidence) ? c.confidence : null,
			});
		}
	}
	const state = traffic.state === "live" || traffic.state === "stale" || traffic.state === "estimated" ? traffic.state : "estimated";
	return { state, fetchedAt: typeof traffic.fetchedAt === "string" ? traffic.fetchedAt : null, corridors };
}

export function mountWorldV4(container: HTMLElement, options: WorldV4Options = {}): WorldV4Handle {
	if (typeof document === "undefined" || typeof window === "undefined") {
		throw new Error("mountWorldV4 is a client-only component; render the page fallback on the server");
	}
	if (!container || typeof container.appendChild !== "function") {
		throw new TypeError("mountWorldV4(container, options): container element is required");
	}
	const assetBase = resolveBase(options.assetBase);
	const packageHash = assetBase.includes(DEFAULT_PACKAGE_BASE.replace(/^\//, "")) ? PACKAGE_HASH : (/([0-9a-f]{12})\/?$/.exec(assetBase) || [])[1] || PACKAGE_HASH;

	let destroyed = false;
	let status: WorldV4State["status"] = "idle";
	let fallbackReason: string | null = null;
	let degraded = false;
	let runtime: any = null;
	let runtimeApi: any = null;
	let startPromise: Promise<WorldV4State> | null = null;
	let started = false;
	let attempt = 0;
	let moduleLoadFailed = false;

	let desiredLocale: WorldV4Locale = options.locale === "es" ? "es" : options.locale === "en" ? "en" : defaultLocale();
	let desiredUnits: "usd" | "mxn" = options.units === "mxn" ? "mxn" : "usd";
	let desiredView: WorldV4View = normalizeView(options.view || "city");
	let desiredSelection: WorldV4Selection | null = normalizeSelection(options.selection);
	let desiredClock: WorldV4Clock | undefined = options.clock ?? "day";
	let desiredEffects: WorldV4Effects | undefined = options.effects;
	let desiredFallbackImage = options.fallbackImage || "";
	let desiredFallbackLabel = options.fallbackLabel || "";
	let desiredTraffic: WorldTrafficSignal | null = normalizeWorldTraffic(options.traffic);
	const desiredOpening = options.opening === "off" ? "off" : "auto";
	let desiredPins = normalizePins(options.pins);
	const desiredOpeningHomes = normalizeOpeningHomes(options.openingHomes);
	let restoredCamera = extractCamera(options.restore || options.camera || null);
	let lastSnapshot: WorldV4Snapshot | null = null;
	const initialLocale = desiredLocale;
	const initialClock = desiredClock;
	const initialEffects = desiredEffects;

	const listeners = new Map<string, Set<(event: WorldV4Event) => void>>();
	const pendingOps: Array<(api: any) => void> = [];
	let frameHookFn: (() => void) | null = null;
	let desiredPickedPins: Array<{ slug: string; order: number }> = [];
	let lastEmittedView: string | null = null;
	let lastEmittedSelection: string | null = selectionKey(desiredSelection);
	let lastSelectedByApi = false;
	let progressAt = 0;
	let lastProgressLoaded = -1;

	let readyResolved = false;
	let resolveReady!: (state: WorldV4State) => void;
	const ready = new Promise<WorldV4State>((resolve) => { resolveReady = resolve; });

	// Preserve page container positioning without overwriting inline styles we did not set.
	const previousPosition = container.style.position;
	const changedPosition = !previousPosition && getComputedStyle(container).position === "static";
	if (changedPosition) container.style.position = "relative";

	const root = document.createElement("div");
	root.className = "aw4-root";
	root.dataset.atlasWorldV4 = packageHash;
	root.dataset.state = "idle";
	root.setAttribute("role", "group");
	root.innerHTML = ROOT_TEMPLATE;
	container.appendChild(root);
	const releaseCss = retainCss(assetBase);

	let fallbackEl = root.querySelector<HTMLElement>("[data-aw4-fallback]")!;
	let fallbackMsg = root.querySelector<HTMLElement>("[data-aw4-fallback-msg]")!;
	let fallbackBtn = root.querySelector<HTMLButtonElement>("[data-aw4-retry]")!;
	let bootEl = root.querySelector<HTMLElement>('[id="boot"]')!;
	function bindUiRefs(): void {
		fallbackEl = root.querySelector<HTMLElement>("[data-aw4-fallback]")!;
		fallbackMsg = root.querySelector<HTMLElement>("[data-aw4-fallback-msg]")!;
		fallbackBtn = root.querySelector<HTMLButtonElement>("[data-aw4-retry]")!;
		bootEl = root.querySelector<HTMLElement>('[id="boot"]')!;
	}

	const nowMs = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

	function emit(type: string, detail: Record<string, unknown> = {}): void {
		const event: WorldV4Event = { type, at: Date.now(), ...detail };
		if (typeof options.onEvent === "function") { try { options.onEvent(event); } catch (_) {} }
		const direct = listeners.get(type);
		if (direct) for (const fn of [...direct]) { try { fn(event); } catch (_) {} }
		const any = listeners.get("*");
		if (any) for (const fn of [...any]) { try { fn(event); } catch (_) {} }
	}

	function settleReady(): void {
		if (readyResolved) return;
		if (status === "ready" || status === "complete" || status === "fallback" || status === "destroyed") {
			readyResolved = true;
			resolveReady(getState());
		}
	}

	function labelText(kind: "loading" | "idle" | "fallback" | "retry"): string {
		if (kind === "fallback" && desiredFallbackLabel) return desiredFallbackLabel;
		return LABELS[desiredLocale][kind];
	}

	function applyFallbackSurface(): void {
		root.querySelector('[id="c"]')?.setAttribute("aria-label", desiredLocale === "es" ? "Miniatura aérea de Tulum y su costa" : "Tulum whole-city aerial miniature with sea and coast");
		const helpEl = root.querySelector('[id="mapHelp"]');
		if (helpEl) helpEl.textContent = desiredLocale === "es"
			? "Arrastra para desplazar, botón derecho o Mayús para girar e inclinar, rueda para acercar. Flechas desplazan, Q y E giran, Z y X inclinan, más y menos acercan, N orienta al norte, R reinicia, F inicia el recorrido aéreo. Los controles actúan cuando el foco está dentro del mundo aéreo."
			: "Drag to pan, right-drag or Shift-drag to rotate and tilt, scroll to zoom. Arrow keys pan, Q and E rotate, Z and X tilt, plus and minus zoom, N faces north, R resets, F starts the aerial tour. Controls act when focus is inside the aerial world.";
		if (desiredFallbackImage) {
			fallbackEl.style.backgroundImage = `url("${String(desiredFallbackImage).replace(/["\\\n\r]/g, "")}")`;
		} else {
			fallbackEl.style.backgroundImage = "";
		}
		fallbackBtn.textContent = labelText("retry");
		if (status === "idle") {
			fallbackMsg.textContent = labelText("idle");
			fallbackBtn.hidden = true;
		} else if (status === "fallback") {
			fallbackMsg.textContent = labelText("fallback");
			fallbackBtn.hidden = false;
		} else if (status === "loading") {
			fallbackMsg.textContent = labelText("loading");
			fallbackBtn.hidden = true;
		}
	}

	function setStatus(next: WorldV4State["status"], opts: { fallbackReason?: string | null; keepBoot?: boolean } = {}): void {
		status = next;
		if ("fallbackReason" in opts) fallbackReason = opts.fallbackReason ?? null;
		const stateAttr = next === "idle" ? "idle" : next === "fallback" ? "fallback" : next === "ready" || next === "complete" || next === "contextlost" ? "running" : next;
		root.dataset.state = stateAttr;
		root.setAttribute("aria-busy", next === "idle" || next === "loading" ? "true" : "false");
		if (next === "idle") {
			fallbackEl.hidden = false;
			bootEl.classList.toggle("hidden", true);
		} else if (next === "loading") {
			fallbackEl.hidden = true;
			if (!opts.keepBoot) bootEl.classList.remove("hidden");
		} else if (next === "fallback") {
			fallbackEl.hidden = false;
			bootEl.classList.add("hidden");
		} else if (next === "destroyed") {
			fallbackEl.hidden = true;
		} else {
			fallbackEl.hidden = true;
		}
		applyFallbackSurface();
		settleReady();
	}

	function normalizeCameraFromRuntime(): WorldV4Camera | null {
		if (!runtimeApi) return null;
		try {
			const cam = runtimeApi.getCamera ? runtimeApi.getCamera() : null;
			if (cam && cam.pose) return cam;
			const st = runtimeApi.getState();
			if (st && st.pose) {
				return {
					pose: st.pose,
					restView: normalizeView(st.restView),
					activeView: st.activeView ? normalizeView(st.activeView) : null,
					free: !st.activeView,
				};
			}
		} catch (_) {}
		return null;
	}

	function getState(): WorldV4State {
		let runtimeState: any = null;
		if (runtimeApi) { try { runtimeState = runtimeApi.getState(); } catch (_) {} }
		const cam = normalizeCameraFromRuntime();
		let normalizedSelection: WorldV4Selection | null = desiredSelection;
		let anchor: [number, number] | null = null;
		if (runtimeApi && typeof runtimeApi.nativeSelection === "function") {
			try {
				const sel = runtimeApi.nativeSelection();
				if (sel) {
					normalizedSelection = {
						id: sel.id, slug: sel.slug, name: sel.name, areaLabel: sel.areaLabel,
						precisionNote: sel.precisionNote, href: sel.href, priceLabel: sel.priceLabel || undefined, lng: sel.lng, lat: sel.lat,
						anchor: sel.anchor,
						nearbyPois: Array.isArray(sel.nearbyPois) ? sel.nearbyPois.slice(0, 12) : [],
					};
					anchor = Array.isArray(sel.anchor) ? [sel.anchor[0], sel.anchor[1]] : null;
				}
			} catch (_) {}
		} else if (desiredSelection) {
			normalizedSelection = desiredSelection;
			anchor = Array.isArray(desiredSelection.anchor) && desiredSelection.anchor.length >= 2
				? [Number(desiredSelection.anchor[0]), Number(desiredSelection.anchor[1])] : null;
		}
		const revealState: WorldV4RevealProgress | null = runtimeState?.reveal ?? null;
		const capabilities: WorldV4Capabilities = {
			loadedSectors: runtimeState?.loadedSectors ?? 0,
			totalSectors: runtimeState?.totalSectors ?? 56,
			failedSectors: Array.isArray(runtimeState?.failedSectors) ? [...runtimeState.failedSectors] : [],
			degraded: degraded || !!runtimeState?.failedPriority || (Array.isArray(runtimeState?.failedSectors) && runtimeState.failedSectors.length > 0),
			webgl: runtimeState ? !runtimeState.failedWebgl : status !== "fallback",
			contextLost: !!runtimeState?.contextLost || status === "contextlost",
			allLoaded: !!runtimeState?.allLoaded,
			completeAt: runtimeState?.completeAt ?? null,
			readyAt: runtimeState?.metrics?.readyAt ?? runtimeState?.readyAt ?? null,
			revealFraction: Number(revealState?.fraction) || 0,
			sectorsPending: Number(revealState?.sectorsPending) || 0,
			revealSettled: Number(revealState?.settled) || 0,
			revealTotal: Number(revealState?.total) || Number(runtimeState?.totalSectors) || 0,
			revealLayersPending: Number(revealState?.layersPending) || 0,
			revealComplete: !!revealState?.complete,
			bytesFetchedTiles: runtimeState?.metrics?.bytesFetchedTiles ?? 0,
			bytesFetchedTileBodies: runtimeState?.metrics?.bytesFetchedTileBodies ?? 0,
			bytesDecodedTiles: runtimeState?.metrics?.bytesDecodedTiles ?? 0,
			tileRequestsStarted: runtimeState?.metrics?.requestsStarted ?? 0,
			tileRequestsCompleted: runtimeState?.metrics?.requestsCompleted ?? 0,
			tileRequestsFailed: runtimeState?.metrics?.requestsFailed ?? 0,
			tileRetries: runtimeState?.metrics?.retries ?? 0,
		};
		return {
			status,
			mounted: !destroyed && status !== "destroyed",
			ready: status === "ready" || status === "complete",
			fallback: status === "fallback",
			fallbackReason,
			view: runtimeState?.activeView ? normalizeView(runtimeState.activeView) : cam && !cam.free && cam.activeView ? cam.activeView : runtimeState ? normalizeView(runtimeState.restView || desiredView) : desiredView,
			activeView: cam ? cam.activeView : runtimeState?.activeView ? normalizeView(runtimeState.activeView) : null,
			restView: cam ? cam.restView : runtimeState?.restView ? normalizeView(runtimeState.restView) : desiredView,
			freeView: cam ? cam.free : !runtimeState?.activeView,
			camera: cam,
			pose: runtimeState?.pose ?? cam?.pose ?? null,
			selection: normalizedSelection,
			selectionAnchor: anchor,
			locale: runtimeState?.language === "es" ? "es" : runtimeState?.language === "en" ? "en" : desiredLocale,
			units: desiredUnits,
			clock: runtimeState?.world?.clock ?? desiredClock,
			effects: runtimeState?.world?.effects ?? (desiredEffects && typeof desiredEffects === "object" ? { ...desiredEffects } : null),
			opening: runtimeState?.opening ?? null,
			reveal: revealState,
			assetBase,
			packageHash,
			baseVersion: BASE_VERSION,
			capabilities,
		};
	}

	function emitViewIfChanged(source: string): void {
		const st = getState();
		const key = `${st.activeView ?? "free"}|${st.freeView}`;
		if (key === lastEmittedView) return;
		lastEmittedView = key;
		emit("viewchange", { view: st.view, activeView: st.activeView, freeView: st.freeView, source });
	}

	function emitSelectionIfChanged(source: string): void {
		const st = getState();
		const key = selectionKey(st.selection);
		if (key === lastEmittedSelection) return;
		lastEmittedSelection = key;
		emit("selectionchange", { selection: st.selection, anchor: st.selectionAnchor, source });
	}

	function emitProgress(force = false): void {
		if (!runtimeApi) return;
		const st = getState();
		const loaded = st.capabilities.loadedSectors;
		const total = st.capabilities.totalSectors;
		const t = nowMs();
		if (!force && loaded === lastProgressLoaded) return;
		if (!force && progressAt && t - progressAt < 120) return;
		lastProgressLoaded = loaded;
		progressAt = t;
		emit("progress", { loadedSectors: loaded, totalSectors: total, failedSectors: st.capabilities.failedSectors, degraded: st.capabilities.degraded });
	}

	function handleRuntimeEvent(event: any): void {
		if (destroyed || !event) return;
		const type = String(event.type || "");
		if (type === "first-paint") {
			emit("first-paint", { triangles: event.triangles, calls: event.calls, ms: event.ms });
		} else if (type === "ready") {
			setStatus(degraded ? "ready" : "ready");
			emitProgress(true);
			const st = getState();
			emit("ready", {
				degraded: !!event.failedPriority || degraded,
				failedPriority: Array.isArray(st.capabilities.failedSectors) ? st.capabilities.failedSectors : [],
				view: st.view, camera: st.camera, selection: st.selection,
			});
			emitViewIfChanged("ready");
			settleReady();
		} else if (type === "pin-screen") {
			// Screen position of the selected listing's anchored pin (also when off-screen), for the
			// page's leader line and edge indicator.
			emit("pinscreen", { visible: !!event.visible, x: event.x, y: event.y, w: event.w, h: event.h, behind: !!event.behind, inside: !!event.inside });
		} else if (type === "pin-select") {
			// A resting pin was clicked: the page selects that listing (panel + camera).
			emit("pinselect", { slug: event.slug, name: event.name });
		} else if (type === "pin-open") {
			// The popup's "View data" link: the page opens the listing's detail in its panel.
			emit("pinopen", { slug: event.slug, name: event.name });
		} else if (type === "ready-degraded") {
			degraded = true;
			lastEmittedView = null;
			emit("ready-degraded", { failedPriority: event.failedPriority || [] });
		} else if (type === "all-settled") {
			if (status !== "fallback") setStatus("complete");
			emitProgress(true);
			emit("complete", { loadedSectors: getState().capabilities.loadedSectors, failedSectors: getState().capabilities.failedSectors, degraded });
		} else if (type === "boot-error") {
			degraded = true;
			setStatus("fallback", { fallbackReason: "boot-error" });
			const message = String(event.error || "World WebGL boot failed");
			emit("error", { kind: "boot-error", message });
			emit("fallback", { reason: "boot-error", message });
		} else if (type === "restore-failed") {
			setStatus("fallback", { fallbackReason: "restore-failed" });
			const message = String(event.error || "World context restore failed");
			emit("error", { kind: "restore-failed", message });
			emit("fallback", { reason: "restore-failed", message });
		} else if (type === "context-lost") {
			setStatus("contextlost");
			emit("contextlost", { ms: event.ms });
		} else if (type === "context-restored") {
			emit("contextrestored", { phase: "restoring", ms: event.ms });
		} else if (type === "restore-ready") {
			degraded = false;
			setStatus("ready");
			emit("contextrestored", { phase: "restored", ms: event.ms });
			emitViewIfChanged("restore");
			settleReady();
		} else if (type === "opening-start" || type === "opening-phase" || type === "opening-stop" || type === "opening-redirect" || type === "opening-interrupted" || type === "opening-held" || type === "opening-end" || type === "opening-card-open" || type === "opening-descent-start" || type === "opening-hold-timeout" || type === "opening-motion-summary" || type === "opening-plan" || type === "opening-quiesce") {
			emit(type, event);
		} else if (type === "view-change" || type === "transition-end" || type === "flight-end" || type === "flight-interrupted" || type === "reset") {
			emitViewIfChanged(type);
		} else if (type === "native-camera") {
			emitViewIfChanged("restore");
			emit("camera", { camera: getState().camera, source: "restore" });
		} else if (type === "native-selection") {
			emit("selectionchange", { selection: getState().selection, anchor: getState().selectionAnchor, source: "native-selection" });
			lastEmittedSelection = selectionKey(getState().selection);
		} else if (type === "language-change") {
			emit("languagechange", { locale: event.language === "es" ? "es" : "en" });
			applyFallbackSurface();
		} else if (type === "clock-change") {
			emit("clockchange", { clock: event });
		} else if (type === "effect-change") {
			emit("effectchange", { key: event.key, on: !!event.on });
		} else if (type === "reveal-progress") {
			emit("reveal-progress", {
				reason: event.reason || null,
				fraction: Number(event.fraction) || 0, settledFraction: Number(event.settledFraction) || 0,
				revealed: Number(event.revealed) || 0, settled: Number(event.settled) || 0, total: Number(event.total) || 0,
				sectorsPending: Number(event.sectorsPending) || 0, layersPending: Number(event.layersPending) || 0,
				layersRevealing: Number(event.layersRevealing) || 0, animation: !!event.animation,
				suppressed: !!event.suppressed, complete: !!event.complete, startedAt: event.startedAt ?? null,
			});
		} else if (type === "sector-loaded" || type === "sector-settled" || type === "sector-failed-final") {
			emitProgress(false);
		} else if (type === "retry-all") {
			emit("retry", { failed: event.failed || [] });
		} else if (type === "retry-recovered") {
			emit("progress", { recovered: true, ...getState().capabilities });
		} else if (type === "unhandled-rejection") {
			emit("runtime-warning", { kind: type, reason: String(event.reason || "") });
		}
	}

	function buildQuery(view: WorldV4View): string {
		const params = new URLSearchParams();
		params.set("view", view);
		params.set("lang", desiredLocale);
		clockToQuery(params, desiredClock);
		effectsToQuery(params, desiredEffects);
		// Forward the runtime base-load experiment flag (?baseload=budget); default off.
		try {
			const baseload = new URLSearchParams(window.location.search).get("baseload");
			if (baseload) params.set("baseload", baseload);
		} catch (_) {}
		return params.toString();
	}

	function flushPending(api: any): void {
		const ops = pendingOps.splice(0);
		for (const op of ops) { try { op(api); } catch (_) {} }
	}

	function bindFallbackUi(): void {
		const btn = root.querySelector<HTMLButtonElement>("[data-aw4-retry]");
		if (btn) btn.addEventListener("click", () => { void handle.retry(); });
	}

	function bootRuntime(seedCamera: WorldV4Camera | null, opts: { keepStaleUi?: boolean; freshModule?: boolean } = {}): Promise<WorldV4State> {
		const thisAttempt = ++attempt;
		const freshModule = !!opts.freshModule;
		moduleLoadFailed = false;
		const run = async (): Promise<WorldV4State> => {
			if (destroyed || thisAttempt !== attempt) return getState();
			setStatus("loading", { fallbackReason: null });
			emit("loading", { assetBase, packageHash, view: desiredView, attempt: thisAttempt, freshModule });
			let mod: any;
			try {
				mod = await loadRuntimeModule(assetBase, { fresh: freshModule });
			} catch (error: any) {
				if (destroyed || thisAttempt !== attempt) return getState();
				moduleLoadFailed = true;
				degraded = true;
				const message = String(error?.message || error || "World runtime module failed");
				setStatus("fallback", { fallbackReason: "runtime-load-failed" });
				emit("error", { kind: "runtime-load-failed", message });
				emit("fallback", { reason: "runtime-load-failed", message });
				settleReady();
				return getState();
			}
			if (destroyed || thisAttempt !== attempt) return getState();
			moduleLoadFailed = false;
			const env = {
				root,
				assetBase,
				query: buildQuery(desiredView),
				initialCamera: seedCamera,
				initialSelection: desiredSelection,
				opening: desiredOpening,
				pins: desiredPins,
				openingHomes: desiredOpeningHomes,
				traffic: desiredTraffic,
				onEvent: handleRuntimeEvent,
				onFrame: () => { if (frameHookFn) frameHookFn(); },
			};
			let rt: any;
			try {
				rt = mod.createWorldRuntime(env);
			} catch (error: any) {
				degraded = true;
				setStatus("fallback", { fallbackReason: "runtime-create-failed" });
				const message = String(error?.message || error || "World runtime create failed");
				emit("error", { kind: "runtime-create-failed", message });
				emit("fallback", { reason: "runtime-create-failed", message });
				settleReady();
				return getState();
			}
			runtime = rt;
			runtimeApi = null;
			try {
				const p = rt.start();
				runtimeApi = rt.api;
				if (runtimeApi) {
					// Synchronous part of boot has already exposed the API; apply queued page changes.
					flushPending(runtimeApi);
					try { runtimeApi.setPickedPins(desiredPickedPins); } catch (_) {}
				}
				await p;
			} catch (error: any) {
				if (destroyed || thisAttempt !== attempt) return getState();
				if (!runtimeApi) runtimeApi = rt.api;
				degraded = true;
				setStatus("fallback", { fallbackReason: "boot-error" });
				const message = String(error?.message || error || "World boot failed");
				emit("error", { kind: "boot-error", message });
				emit("fallback", { reason: "boot-error", message });
			}
			if (destroyed || thisAttempt !== attempt) return getState();
			if (!runtimeApi) runtimeApi = rt.api;
			if (runtimeApi && status === "loading") {
				// Some environments resolve start before the ready event is delivered.
				try {
					const st = runtimeApi.getState();
					if (st && st.ready) setStatus("ready");
				} catch (_) {}
			}
			settleReady();
			return getState();
		};
		return run();
	}

	function teardownRuntime(): WorldV4Snapshot {
		const snapshot = captureSnapshot();
		const rt = runtime;
		runtime = null;
		runtimeApi = null;
		pendingOps.length = 0;
		if (rt) { try { rt.destroy(); } catch (_) {} }
		return snapshot;
	}

	function captureSnapshot(): WorldV4Snapshot {
		const st = getState();
		return {
			camera: st.camera,
			selection: st.selection ?? desiredSelection,
			locale: st.locale,
			units: st.units,
			view: st.view,
			clock: st.clock,
			effects: st.effects,
			wasReady: status === "ready" || status === "complete",
		};
	}

	function applySelectionToApi(api: any, selection: WorldV4Selection | null, opts: { frame?: boolean; immediate?: boolean } = {}): void {
		try {
			api.setNativeSelection(selection, { silent: true });
			if (opts.frame) api.focusNativeSelection(selection, { immediate: !!opts.immediate });
		} catch (_) {}
	}

	function applicationOp(patch: WorldV4Patch): (api: any) => void {
		return (api: any) => {
			if (patch.locale) { try { api.setLanguage(patch.locale); } catch (_) {} }
			if (patch.effects !== undefined) {
				try {
					if (patch.effects === false || patch.effects === "none") api.setEffects(Object.fromEntries(EFFECT_KEYS.map((k) => [k, false])));
					else if (patch.effects && typeof patch.effects === "object") api.setEffects(patch.effects);
				} catch (_) {}
			}
			if (patch.clock !== undefined) {
				try {
					if (typeof patch.clock === "string") api.setClockPreset(patch.clock);
					else if (patch.clock && typeof patch.clock === "object") {
						if (patch.clock.live) api.setClockPreset("live");
						else if (patch.clock.preset) api.setClockPreset(patch.clock.preset);
						if (patch.clock.time || patch.clock.date) {
							api.setClockTime(patch.clock.time || null, patch.clock.date || null, { advance: !!patch.clock.advance });
						}
					}
				} catch (_) {}
			}
			const hasCamera = !!(("camera" in patch) && patch.camera);
			if (hasCamera) {
				try { api.restoreCamera(extractCamera(patch.camera)); } catch (_) {}
			}
			if ("selection" in patch) {
				const selection = normalizeSelection(patch.selection);
				// Camera restore is authoritative (page Back/Forward restore passes camera+selection+view together).
				applySelectionToApi(api, selection, { frame: false, immediate: !!patch.immediate });
			}
			const allowFrame = patch.frameSelection !== false && !hasCamera;
			if (patch.view && !hasCamera) {
				const view = normalizeView(patch.view);
				const st = getState();
				const hasAnchor = !!(st.selectionAnchor && st.selection);
				if (view === "listing" && allowFrame && hasAnchor) {
					try { api.focusNativeSelection(st.selection, { immediate: !!patch.immediate }); } catch (_) {}
				} else {
					try { api.setView(view, { immediate: !!patch.immediate }); } catch (_) {}
				}
			} else if (!patch.view && !hasCamera && "selection" in patch && patch.frameSelection === true) {
				const st = getState();
				if (st.selectionAnchor && st.selection) {
					try { api.focusNativeSelection(st.selection, { immediate: !!patch.immediate }); } catch (_) {}
				}
			}
			if (patch.units) desiredUnits = patch.units === "mxn" ? "mxn" : "usd";
		};
	}

	function patchState(patch: WorldV4Patch = {}): WorldV4State {
		if (patch.locale === "en" || patch.locale === "es") desiredLocale = patch.locale;
		if (patch.units === "usd" || patch.units === "mxn") desiredUnits = patch.units;
		if (patch.selection !== undefined) desiredSelection = normalizeSelection(patch.selection);
		if (patch.view) desiredView = normalizeView(patch.view);
		if (patch.clock !== undefined) desiredClock = patch.clock;
		if (patch.effects !== undefined) desiredEffects = patch.effects;
		if (patch.camera) restoredCamera = extractCamera(patch.camera);
		if (patch.fallbackImage !== undefined) desiredFallbackImage = patch.fallbackImage || "";
		if (patch.fallbackLabel !== undefined) desiredFallbackLabel = patch.fallbackLabel || "";
		applyFallbackSurface();
		if (runtimeApi) {
			applicationOp(patch)(runtimeApi);
			const st = getState();
			if (patch.locale) emit("languagechange", { locale: st.locale, source: "api" });
			if (patch.clock !== undefined) emit("clockchange", { source: "api", clock: st.clock });
			if (patch.effects !== undefined) emit("effectchange", { source: "api" });
			if (patch.selection !== undefined) emitSelectionIfChanged("api");
			emitViewIfChanged("api");
			if (patch.camera) emit("camera", { camera: st.camera, source: "api" });
		} else if (patch.selection !== undefined) {
			emitSelectionIfChanged("api");
		}
		if (patch.selection !== undefined || patch.view || patch.camera || patch.locale || patch.clock !== undefined || patch.effects !== undefined) {
			if (!runtimeApi) pendingOps.push(applicationOp(patch));
		}
		return getState();
	}

	const handle: WorldV4Handle = {
		ready,
		start() {
			if (destroyed) return Promise.resolve(getState());
			if (!started) {
				started = true;
				startPromise = bootRuntime(restoredCamera);
			}
			return startPromise || ready;
		},
		update(patch: WorldV4Patch) {
			return patchState(patch || {});
		},
		getState,
		getCamera() {
			return normalizeCameraFromRuntime() || restoredCamera;
		},
		projectGround(x: number, z: number, y?: number) {
			try { return runtimeApi && runtimeApi.projectGround ? runtimeApi.projectGround(x, z, y) : null; } catch (_) { return null; }
		},
		pinScreen(slug: string) {
			try { return runtimeApi && runtimeApi.pinScreen ? runtimeApi.pinScreen(String(slug)) : null; } catch (_) { return null; }
		},
		projection() {
			try { return runtimeApi && runtimeApi.projection ? runtimeApi.projection() : null; } catch (_) { return null; }
		},
		setPickedPins(entries: Array<{ slug: string; order?: number }>) {
			desiredPickedPins = Array.isArray(entries)
				? entries.map((entry, index) => ({ slug: String(entry?.slug ?? ""), order: Number.isFinite(Number(entry?.order)) ? Number(entry?.order) : index + 1 })).filter((entry) => entry.slug)
				: [];
			if (runtimeApi) { try { runtimeApi.setPickedPins(desiredPickedPins); } catch (_) {} }
			else pendingOps.push((api) => { try { api.setPickedPins(desiredPickedPins); } catch (_) {} });
			return desiredPickedPins.length;
		},
		setFrameHook(fn: (() => void) | null) {
			frameHookFn = typeof fn === "function" ? fn : null;
			return !!frameHookFn;
		},
		coordinateFrame() {
			try { return runtimeApi && runtimeApi.coordinateFrame ? runtimeApi.coordinateFrame() : null; } catch (_) { return null; }
		},
		restoreCamera(camera: WorldV4Camera) {
			const cam = extractCamera(camera);
			restoredCamera = cam;
			if (!cam) return getState();
			if (runtimeApi) {
				try { runtimeApi.restoreCamera(cam); } catch (_) {}
				emit("camera", { camera: getState().camera, source: "api" });
				emitViewIfChanged("restore");
			} else {
				pendingOps.push((api) => { try { api.restoreCamera(cam); } catch (_) {} });
			}
			return getState();
		},
		select(selection, opts = {}) {
			desiredSelection = normalizeSelection(selection);
			if (runtimeApi) {
				applySelectionToApi(runtimeApi, desiredSelection, { frame: !!opts.frame, immediate: !!opts.immediate });
				emitSelectionIfChanged("api");
				emitViewIfChanged("api");
				if (opts.frame) emit("camera", { camera: getState().camera, source: "selection" });
			} else {
				emitSelectionIfChanged("api");
				pendingOps.push(applicationOp({ selection: desiredSelection, frameSelection: !!opts.frame, immediate: !!opts.immediate }));
			}
			return getState();
		},
		setView(view, opts = {}) {
			desiredView = normalizeView(view);
			if (runtimeApi) {
				const st = getState();
				const hasAnchor = !!(st.selectionAnchor && st.selection);
				if (desiredView === "listing" && opts.frameSelection !== false && hasAnchor) {
					try { runtimeApi.focusNativeSelection(st.selection, { immediate: !!opts.immediate }); } catch (_) {}
				} else {
					try { runtimeApi.setView(desiredView, { immediate: !!opts.immediate }); } catch (_) {}
				}
				emitViewIfChanged("api");
			} else {
				pendingOps.push(applicationOp({ view: desiredView, frameSelection: opts.frameSelection, immediate: opts.immediate }));
			}
			return getState();
		},
		setLocale(locale) {
			return patchState({ locale });
		},
		setClock(clock) {
			return patchState({ clock });
		},
		setEffects(effects) {
			return patchState({ effects });
		},
		setTraffic(traffic) {
			desiredTraffic = normalizeWorldTraffic(traffic);
			if (runtimeApi && typeof runtimeApi.setTraffic === "function") {
				try { runtimeApi.setTraffic(desiredTraffic); } catch (_) {}
			} else {
				pendingOps.push((api) => { try { if (typeof api.setTraffic === "function") api.setTraffic(desiredTraffic); } catch (_) {} });
			}
			return getState();
		},
		traffic() {
			if (runtimeApi && typeof runtimeApi.traffic === "function") {
				try { return runtimeApi.traffic(); } catch (_) { return null; }
			}
			return null;
		},
		resize() {
			if (runtimeApi) { try { runtimeApi.resizeView(); } catch (_) {} }
			return getState();
		},
		skipOpening() {
			if (runtimeApi) { try { runtimeApi.skipOpening(); } catch (_) {} }
			else pendingOps.push((api) => { try { api.skipOpening(); } catch (_) {} });
			return getState();
		},
		replayOpening(opts = {}) {
			if (runtimeApi) { try { runtimeApi.replayOpening(opts); } catch (_) {} }
			else pendingOps.push((api) => { try { api.replayOpening(opts); } catch (_) {} });
			return getState();
		},
		getOpening() {
			if (runtimeApi && typeof runtimeApi.getOpening === "function") { try { return runtimeApi.getOpening(); } catch (_) {} }
			return getState().opening;
		},
		getRevealProgress() {
			if (runtimeApi && typeof runtimeApi.getRevealProgress === "function") { try { return runtimeApi.getRevealProgress(); } catch (_) {} }
			return getState().reveal;
		},
		async retry() {
			if (destroyed) return getState();
			// An explicit retry while the current attempt is still loading joins it rather than
			// stacking attempts/workers/module requests; retries are never automatic.
			if (status === "loading" && startPromise) return startPromise;
			const freshModule = moduleLoadFailed;
			const snapshot = teardownRuntime();
			restoredCamera = snapshot.camera || restoredCamera;
			if (snapshot.selection !== undefined) desiredSelection = normalizeSelection(snapshot.selection);
			emit("retry", { source: "handle", freshModule });
			// Rebuild markup so runtime listeners/observers bind to fresh elements.
			root.innerHTML = ROOT_TEMPLATE;
			bindUiRefs();
			root.dataset.state = "loading";
			root.setAttribute("aria-busy", "true");
			bindFallbackUi();
			started = true;
			startPromise = bootRuntime(restoredCamera, { freshModule });
			return startPromise;
		},
		destroy() {
			if (destroyed) return lastSnapshot || captureSnapshot();
			const snapshot = teardownRuntime();
			lastSnapshot = snapshot;
			destroyed = true;
			started = false;
			attempt++;
			status = "destroyed";
			root.dataset.state = "destroyed";
			emit("destroy", { snapshot });
			listeners.clear();
			settleReady();
			releaseCss();
			try { root.remove(); } catch (_) {}
			if (changedPosition) container.style.position = previousPosition;
			return snapshot;
		},
		on(type, listener) {
			if (typeof listener !== "function") return () => {};
			let set = listeners.get(type);
			if (!set) { set = new Set(); listeners.set(type, set); }
			set.add(listener);
			return () => {
				const current = listeners.get(type);
				if (!current) return;
				current.delete(listener);
				if (current.size === 0) listeners.delete(type);
			};
		},
	};

	bindFallbackUi();
	applyFallbackSurface();
	lastEmittedView = null;
	setStatus(options.autoStart === false ? "idle" : "loading", { keepBoot: options.autoStart !== false });
	emit("mount", { assetBase, packageHash, baseVersion: BASE_VERSION, autoStart: options.autoStart !== false, view: desiredView, locale: desiredLocale });
	if (options.autoStart !== false) {
		started = true;
		queueMicrotask(() => {
			if (destroyed || !started || startPromise) return;
			startPromise = bootRuntime(restoredCamera);
		});
	}
	return handle;
}

export default mountWorldV4;
