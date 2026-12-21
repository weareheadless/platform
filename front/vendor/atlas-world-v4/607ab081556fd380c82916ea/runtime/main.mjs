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
import { createRoofKit } from "./roof/roof-runtime.mjs";
import {
	CLAMP, FOV_DEG, VIEW_DEFS, VIEW_ORDER, clampPose, clampReport, makePath, makeTour,
	poseDistance, poseForView, poseNear, profileForWidth, restPoseFor, groundTargetFromPose, poseFromTarget, resolveViewId,
	TULUM, WORLD_TIME_PRESETS, resolveWorldClock, celestialLight, AMBIENT_ROUTES, sampleAmbientRoute,
} from "./locations.mjs";
import { createLayer as createLandTrafficLayer } from "./land-traffic.mjs";
import { createLayer as createMarineLifeLayer } from "./marine-life.mjs";
import { createLayer as createCityLightsLayer } from "./city-lights.mjs";
import { createLayer as createRoofLifeLayer } from "./roof-life.mjs";

const $ = (s) => document.querySelector(s);
const URL_PARAMS = new URLSearchParams(location.search);
const LANG0 = (URL_PARAMS.get("lang") || "").toLowerCase() === "es" ? "es" : "en";
const HUD_OFF = URL_PARAMS.get("hud") === "0";
const PINS_VISIBLE = URL_PARAMS.get("pins") !== "0";
const ASSEMBLY_DISABLED = URL_PARAMS.get("assembly") === "0";
const CONCURRENCY = 8;
const MAX_ATTEMPTS = 3;
const REQUEST_TIMEOUT_MS = 5000; // abort a tile request with no response/body progress
const RETRY_BACKOFF_MS = [250, 750];
const LATE_REVEAL_MS = 2500; // arrivals later than this never replay the opening drop-in
const FALLBACK_PENDING_MS = 500; // show provisional low-res ground if a visible sector is still missing
const FALLBACK_PREFETCH_MS = 1200; // prefetch provisional ground for a started sector that is unusually slow
const FALLBACK_COVERAGE_NOTE = "low-res ground coverage only while full sector is delayed/failed";
const SUN_DIR = new THREE.Vector3(0.36, 0.56, 0.60).normalize();
const HAZE_DISPLAY = [0.84, 0.902, 0.875];
const PROFILE0 = profileForWidth(window.innerWidth);
const AMBIENT_FPS_CAP = 30;
const AMBIENT_FRAME_MS = Math.ceil(1000 / AMBIENT_FPS_CAP) + 1; // 35 ms slot => guaranteed <= 30 fps
const EFFECT_KEYS = ["water", "glints", "atmosphere", "daynight", "windows", "boat", "colectivo", "traffic", "boats", "wakes", "birds", "streetlights", "rooflife", "ambient", "cloudshade", "wind", "surf"];
// P2B layer switches (new layers); legacy `boat`/`colectivo` remain as AND-gates for those subsets.
const LAYER_KEYS = ["traffic", "boats", "wakes", "birds", "streetlights", "rooflife"];
function hasAnimatedEffect(fx) {
	if (!fx) return false;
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
	retrying: false,
	retryPendingKeys: new Set(),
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
	layers: { land: null, marine: null, cityLights: null, roofLife: null },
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
	},
};
const profile = () => state.profile;
const now = () => performance.now();

function ev(type, info = {}) {
	const e = { t: Math.round(now() * 10) / 10, type, ...info };
	state.events.push(e);
	if (state.events.length > 600) state.events.splice(0, state.events.length - 600);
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
	const snap = state.snapshot;
	if (!snap) return;
	const lang = state.language;
	const C = COPY[lang];
	const en = lang === "en";
	const domMax = domainMaxFrom(snap);
	const region = snap.scopes.region, city = snap.scopes.cityTulum, hood = snap.scopes.hoodAldeaZama;
	const mapped = (snap.scopes.hoodAldeaZamaExistingSummaries && snap.scopes.hoodAldeaZamaExistingSummaries.mapped) || 17;
	const subj = snap.subject, delta = subj.delta;
	const fxRate = (() => { const m = /1 USD = ([\d.]+) MXN/.exec(snap.fxDisplay.usdPerMxnNote || ""); return m ? m[1] : "19.8474"; })();
	const fxDate = dateParts(snap.focus.fxAsOf || snap.generatedUtc, lang);
	const fxLine = `${fxDate.day} ${fxDate.month} ${fxDate.year} ${fxDate.hh}:${fxDate.mm} UTC`;
	const regionDate = fmtDateShort(region.asOf, lang), cityDate = fmtDateShort(city.asOf, lang), hoodDate = fmtDateShort(hood.asOf, lang);
	const snapDate = fmtDateShort(snap.generatedUtc, lang);
	const lvl = dashboardLevel();
	const isListing = lvl === "listing";
	const exRegion = `${en ? "Excl." : "Excl."} ${region.missingReasons.expired} ${en ? "withdrawn" : "retirados"} · ${region.missingReasons.no_price} ${en ? "no price" : "sin precio"} · ${en ? "Price lists through" : "Listas de precios hasta"} ${regionDate}`;
	const exCity = `${en ? "Excl." : "Excl."} ${city.missingReasons.expired} ${en ? "withdrawn" : "retirados"} · ${city.missingReasons.no_price} ${en ? "no price" : "sin precio"} · ${en ? "Price lists through" : "Listas de precios hasta"} ${cityDate}`;
	const exHood = `${en ? "Excl." : "Excl."} ${hood.missingReasons.expired} ${en ? "withdrawn" : "retirados"} · ${en ? "Price lists through" : "Listas de precios hasta"} ${hoodDate}`;

	// topbar crumbs (approved P02: crumbs accumulate up to the active level)
	const fullCrumbKeys = ["coast", "tulum", "aldea", "muwan"];
	const maxIdx = lvl === "city" ? 1 : lvl === "neighbourhood" ? 2 : 3;
	const visibleCount = state.activeView ? maxIdx + 1 : 4;
	$("#crumbs").innerHTML = C.crumbs.slice(0, visibleCount).map((c, i) => {
		const key = fullCrumbKeys[i];
		const active = !!(state.activeView && ((state.activeView === "city" && key === "tulum") || (state.activeView === "neighbourhood" && key === "aldea") || (state.activeView === "listing" && key === "muwan")));
		const title = key === "muwan" ? (en ? "Listing context (approximate area)" : "Contexto del anuncio (área aproximada)") : (en ? "Select " + c : "Ver " + c);
		return `<li data-crumb="${key}" class="linkable${active ? " active" : ""}" role="button" tabindex="0" title="${title}">${c}</li>`;
	}).join("");
	$("#lang-en").setAttribute("aria-pressed", lang === "en" ? "true" : "false");
	$("#lang-es").setAttribute("aria-pressed", lang === "es" ? "true" : "false");
	document.documentElement.lang = lang;
	$("#bootText").textContent = C.boot;

	// ---- subject / scope header: Tulum at City, Aldea Zama at Neighbourhood, Muwan at Listing
	const subjectEl = $("#subject");
	if (subjectEl) {
		subjectEl.dataset.level = lvl;
		subjectEl.setAttribute("aria-label", lvl === "city" ? (en ? "Tulum city scope" : "Ámbito ciudad Tulum") : lvl === "neighbourhood" ? (en ? "Aldea Zama neighbourhood scope" : "Ámbito barrio Aldea Zama") : (en ? "Muwan listing" : "Anuncio Muwan"));
	}
	$("#subjKicker").textContent = C.kicker[lvl];
	$("#sheetRead").textContent = C.read;
	let title, priceDisplay, subHTML, showMedia;
	if (lvl === "city") {
		title = city.label || C.scopes.cityTulum;
		priceDisplay = city.medianDisplay;
		subHTML = `${en ? "Published starting asks" : "Precios solicitados publicados"}<br>${city.priced} ${en ? "of" : "de"} ${city.total} ${en ? "listings priced" : "listados con precio"}<br>${en ? "Excludes" : "Excluye"} ${city.missingReasons.expired} ${en ? "withdrawn (expired)" : "retirados (vencidos)"} · ${city.missingReasons.no_price} ${en ? "no price published" : "sin precio publicado"}<br>${en ? "Price lists through" : "Listas de precios hasta"} ${cityDate}`;
		showMedia = false;
	} else if (lvl === "neighbourhood") {
		title = hood.label || C.scopes.hoodAldeaZama;
		priceDisplay = hood.medianDisplay;
		subHTML = `${en ? "Published starting asks" : "Precios solicitados publicados"}<br>${hood.priced} ${en ? "of" : "de"} ${hood.total} ${en ? "listings priced" : "listados con precio"} · ${mapped} ${en ? "mapped" : "mapeados"}<br>${en ? "Excludes" : "Excluye"} ${hood.missingReasons.expired} ${en ? "withdrawn (expired)" : "retirados (vencidos)"} · ${en ? "Price lists through" : "Listas de precios hasta"} ${hoodDate}`;
		showMedia = false;
	} else {
		title = subj.title || C.subject;
		priceDisplay = en ? subj.askDisplayEn : subj.askDisplayEs;
		subHTML = `${en ? "Published starting ask" : "Precio solicitado publicado"}<br>${hood.label} · ${hood.priced} ${en ? "of" : "de"} ${hood.total} ${en ? "listings priced" : "listados con precio"}`;
		showMedia = true;
	}
	$("#subjTitle").textContent = title;
	$("#subjPrice").innerHTML = `${priceDisplay} <small>${C.priceSmall[lvl]}</small>`;
	$("#subjSub").innerHTML = subHTML;
	$("#subjFactsLine").innerHTML = C.facts;
	$("#subjView").textContent = C.viewProp;
	$("#subjAreaNote").textContent = isListing ? C.areaNoteListing : C.areaNoteHood;
	const photo = $("#subjPhoto");
	if (photo) photo.alt = en ? "Muwan published listing photo (P02 snapshot, real listing image)" : "Foto publicada del anuncio Muwan (snapshot P02, imagen real del anuncio)";

	// ---- comparison rows (city: coast+Tulum, neighbourhood: +Aldea Zama, listing: +Muwan)
	const allRows = [
		{ key: "region", name: C.scopes.region, small: en ? `${region.priced}/${region.total} priced listings` : `${region.priced}/${region.total} listados con precio`, value: region.medianUsd, display: region.medianDisplay },
		{ key: "cityTulum", name: C.scopes.cityTulum, small: en ? `${city.priced}/${city.total} priced listings` : `${city.priced}/${city.total} listados con precio`, value: city.medianUsd, display: city.medianDisplay },
		{ key: "hoodAldeaZama", name: C.scopes.hoodAldeaZama, small: en ? `${hood.priced}/${hood.total} priced listings` : `${hood.priced}/${hood.total} listados con precio`, value: hood.medianUsd, display: hood.medianDisplay },
		{ key: "muwan", name: subj.title || "Muwan", small: C.subjectSub, value: subj.askUsd, display: en ? subj.askDisplayEn : subj.askDisplayEs, active: true },
	];
	const rows = lvl === "city" ? allRows.slice(0, 2) : lvl === "neighbourhood" ? allRows.slice(0, 3) : allRows;
	$("#cmpTitle").textContent = C.cmpTitle;
	$("#cmpSub").textContent = C.cmpSub;
	$("#cmpRows").innerHTML = rows.map((r) => {
		const pct = Math.max(0, Math.min(100, (r.value / domMax) * 100));
		return `<div class="cmp-row${r.active ? " active" : ""}" data-key="${r.key}">
			<div class="name">${r.name}<small>${r.small}</small></div>
			<div class="track" data-val="${r.display}" style="--p:${pct.toFixed(2)}%"><span class="dot" style="left:${pct.toFixed(2)}%"></span></div>
			<div class="val">${r.display}</div>
		</div>`;
	}).join("");
	const deltaEl = $("#delta");
	if (deltaEl) deltaEl.hidden = !isListing;
	$("#deltaNum").textContent = isListing ? delta.formatted : "";
	$("#deltaTxt").innerHTML = isListing ? C.deltaText : "";
	const cmpNoteEnCity = `Median of ${city.priced} priced listings among ${city.total} published listings in Tulum; unassigned rows count at the coast only.`;
	const cmpNoteEsCity = `Mediana de ${city.priced} listados con precio entre ${city.total} listados publicados en Tulum; las filas sin asignar cuentan solo en la costa.`;
	const cmpNoteEnHood = `Median of ${hood.priced} priced listings among ${hood.total} published listings in Aldea Zama (${mapped} mapped); small sample — not a market index.`;
	const cmpNoteEsHood = `Mediana de ${hood.priced} listados con precio entre ${hood.total} listados publicados en Aldea Zama (${mapped} mapeados); muestra pequeña — no es un índice de mercado.`;
	$("#cmpNote").textContent = lvl === "city" ? (en ? cmpNoteEnCity : cmpNoteEsCity) : lvl === "neighbourhood" ? (en ? cmpNoteEnHood : cmpNoteEsHood) : "";
	const footCityEn = `Asking price · USD · FX snapshot ${fxLine} · 1 USD = ${fxRate} MXN · not a market index; no trends. Excludes ${city.missingReasons.expired} withdrawn (expired) · ${city.missingReasons.no_price} no price published · Price lists through ${cityDate}.`;
	const footCityEs = `Precio solicitado · USD · FX ${fxLine} · 1 USD = ${fxRate} MXN · no es un índice de mercado; sin tendencias. Excluye ${city.missingReasons.expired} retirados (vencidos) · ${city.missingReasons.no_price} sin precio publicado · Listas de precios hasta ${cityDate}.`;
	const footHoodEn = `Asking price · USD · FX snapshot ${fxLine} · 1 USD = ${fxRate} MXN · not a market index; no trends. ${mapped} of ${hood.total} mapped · Excludes ${hood.missingReasons.expired} withdrawn (expired) · Price lists through ${hoodDate}.`;
	const footHoodEs = `Precio solicitado · USD · FX ${fxLine} · 1 USD = ${fxRate} MXN · no es un índice de mercado; sin tendencias. ${mapped} de ${hood.total} mapeados · Excluye ${hood.missingReasons.expired} retirados (vencidos) · Listas de precios hasta ${hoodDate}.`;
	const footListingEn = `Asking price · USD · FX snapshot ${fxLine} · 1 USD = ${fxRate} MXN · not a market index; no trends. Excludes ${hood.missingReasons.expired} withdrawn (expired) from ${hood.total} Aldea Zama listings · price lists through ${hoodDate} (coast ${regionDate} · Tulum ${cityDate}).`;
	const footListingEs = `Precio solicitado · USD · FX ${fxLine} · 1 USD = ${fxRate} MXN · no es un índice de mercado; sin tendencias. Excluye ${hood.missingReasons.expired} retirados (vencidos) de ${hood.total} listados en Aldea Zama · listas de precios hasta ${hoodDate} (costa ${regionDate} · Tulum ${cityDate}).`;
	$("#cmpFoot").textContent = lvl === "city" ? (en ? footCityEn : footCityEs) : lvl === "neighbourhood" ? (en ? footHoodEn : footHoodEs) : (en ? footListingEn : footListingEs);

	// ---- bottom geo strip (same approved three-scope snapshot at every level)
	const scopeDefs = [
		{ key: "region", label: C.scopes.region, sc: region, cap: en ? `${region.priced} / ${region.total} listings priced` : `${region.priced} / ${region.total} listados con precio`, ex: exRegion },
		{ key: "cityTulum", label: C.scopes.cityTulum, sc: city, cap: en ? `${city.priced} / ${city.total} listings priced` : `${city.priced} / ${city.total} listados con precio`, ex: exCity },
		{ key: "hoodAldeaZama", label: C.scopes.hoodAldeaZama, sc: hood, cap: en ? `${hood.priced} / ${hood.total} listings priced` : `${hood.priced} / ${hood.total} listados con precio`, ex: exHood },
	];
	document.querySelectorAll("#geo .geo-col").forEach((col, idx) => {
		const d = scopeDefs[idx];
		const med = Math.max(0, Math.min(100, (d.sc.medianUsd / domMax) * 100));
		let ticks = "";
		for (let i = 0; i <= 10; i++) ticks += `<span class="tick${i % 5 === 0 ? " major" : ""}" style="left:${i * 10}%"></span>`;
		col.innerHTML = `<div class="gk">${d.label}</div>
			<div class="gp">${d.sc.medianDisplay}</div>
			<div class="gc">${d.cap}<br>${d.ex}</div>
			<div class="scale">${ticks}<span class="med" style="left:${med.toFixed(2)}%"></span></div>
			<div class="scale-labels"><span>$0</span><span>$500K</span></div>
			<div class="axis-note">${en ? "Median on common scale 0–$500K" : "Mediana en escala común 0–$500K"}</div>`;
	});

	// ---- phone sheet facts + footnote (listing only has photo/teaser; scopes show scope footnote)
	if (showMedia) {
		$("#sheetFacts").innerHTML = `<b>${title} · ${priceDisplay} USD</b><br>${C.facts.replace(/<br>/g, "<br>")}<span class="area">${C.areaNoteListing}</span>`;
	} else {
		$("#sheetFacts").textContent = "";
	}
	const sheetCityEn = `Asking price · USD · ${fxLine} · 1 USD = ${fxRate} MXN · no trends. Excludes ${city.missingReasons.expired} withdrawn (expired) · ${city.missingReasons.no_price} no price published · Price lists through ${cityDate}. n = ${city.priced} priced listings (${city.total} total) · not a market index. Source: P02 snapshot ${snapDate}.`;
	const sheetCityEs = `Precio solicitado · USD · ${fxLine} · 1 USD = ${fxRate} MXN · sin tendencias. Excluye ${city.missingReasons.expired} retirados (vencidos) · ${city.missingReasons.no_price} sin precio publicado · Listas de precios hasta ${cityDate}. n = ${city.priced} listados con precio (${city.total} en total) · no es un índice de mercado. Fuente: snapshot P02 ${snapDate}.`;
	const sheetHoodEn = `Asking price · USD · ${fxLine} · 1 USD = ${fxRate} MXN · no trends. ${mapped} of ${hood.total} mapped · Excludes ${hood.missingReasons.expired} withdrawn (expired) · Price lists through ${hoodDate}. n = ${hood.priced} priced listings (${hood.total} total) · not a market index. Source: P02 snapshot ${snapDate}.`;
	const sheetHoodEs = `Precio solicitado · USD · ${fxLine} · 1 USD = ${fxRate} MXN · sin tendencias. ${mapped} de ${hood.total} mapeados · Excluye ${hood.missingReasons.expired} retirados (vencidos) · Listas de precios hasta ${hoodDate}. n = ${hood.priced} listados con precio (${hood.total} en total) · no es un índice de mercado. Fuente: snapshot P02 ${snapDate}.`;
	const sheetListingEn = `Asking price · USD · ${fxLine} · 1 USD = ${fxRate} MXN · no trends. Excludes ${hood.missingReasons.expired} withdrawn (expired) · Price lists through ${hoodDate}. n = ${hood.priced} priced listings (${hood.total} total) · not a market index. Source: P02 snapshot ${snapDate}.`;
	const sheetListingEs = `Precio solicitado · USD · ${fxLine} · 1 USD = ${fxRate} MXN · sin tendencias. Excluye ${hood.missingReasons.expired} retirados (vencidos) · Listas de precios hasta ${hoodDate}. n = ${hood.priced} listados con precio (${hood.total} en total) · no es un índice de mercado. Fuente: snapshot P02 ${snapDate}.`;
	$("#sheetFoot").textContent = lvl === "city" ? (en ? sheetCityEn : sheetCityEs) : lvl === "neighbourhood" ? (en ? sheetHoodEn : sheetHoodEs) : (en ? sheetListingEn : sheetListingEs);

	// controls
	$("#viewsLabel").textContent = C.viewLabel;
	$("#btn-fly").textContent = state.flight && state.flight.kind === "tour" ? C.flyOn : C.fly;
	$("#btn-reset").textContent = C.reset;
	const hintEl = $("#hint"); if (hintEl) hintEl.textContent = "";
	document.querySelectorAll("#viewRow [data-view]").forEach((b) => {
		const def = VIEW_DEFS[b.dataset.view];
		b.textContent = def.label[lang];
		b.setAttribute("aria-pressed", b.dataset.view === state.activeView ? "true" : "false");
	});
	$("#btn-fly").setAttribute("aria-pressed", state.flight ? "true" : "false");
	updateNavUI();
	updateSheetCopy();
	updateMapToolsCopy();
	updateRetryNotice();
}
function updateNavUI() {
	const C = COPY[state.language];
	const av = state.activeView;
	document.querySelectorAll("#viewRow [data-view]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.view === av ? "true" : "false"));
	const status = $("#levelStatus");
	if (status) status.textContent = av && C.levelStatus[av] ? C.levelStatus[av] : C.levelStatus.free;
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
	if (!state.activeArea) return;
	const C = COPY[state.language];
	const nm = state.activeArea.name[state.language] || state.activeArea.name.en;
	$("#areaK").textContent = C.areaK(nm);
	$("#areaS").textContent = C.areaS;
	const go = $("#areaGo");
	if (go) go.textContent = "";
	const pin = $("#areaPin");
	if (pin) {
		pin.classList.remove("is-action");
		pin.removeAttribute("tabindex");
		pin.setAttribute("role", "note");
		pin.setAttribute("aria-label", `${C.areaK(nm)} · ${C.areaS}`);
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
	const rose = $("#compassRose");
	if (rose) rose.setAttribute("transform", `rotate(${(-h).toFixed(2)} 24 24)`);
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
		canvas.setAttribute("aria-label", state.language === "es" ? "Miniatura aérea de Tulum con mar y panel de Costa Atlas" : "Tulum whole-city aerial miniature with sea and Costa Atlas dashboard");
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
	uCoverBBox: { value: new THREE.Vector4(-4800, -6400, 11200, 12800) }, uCoverFade: { value: 0.085 },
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
uniform float uTime, uCloudShadeOn, uCloudShadeAmt;
float csHash(vec2 p) { p = fract(p * vec2(123.34, 345.45)); p += dot(p, p + 34.345); return fract(p.x * p.y); }
float csNoise(vec2 p) {
	vec2 i = floor(p), f = fract(p);
	f = f * f * (3.0 - 2.0 * f);
	return mix(mix(csHash(i), csHash(i + vec2(1.0, 0.0)), f.x), mix(csHash(i + vec2(0.0, 1.0)), csHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float cloudShadeAt(vec2 P, float t) {
	vec2 dir = vec2(0.82, 0.57);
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
}`;
}
const WIND_COMMON = `
uniform float uTime, uWindOn, uWindStrength;
vec2 windDirXZ() { return vec2(0.82, 0.57); }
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
			uniform float uSurfOn, uSurfStrength, uWaterOn;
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
				vec3 N = normalize(vec3((w1 * 0.13 + w2 * 0.085 + w3 * 0.07 + w4 * 0.045) * (1.0 + 0.20 * warp), 1.0, (e1 * 0.11 + e2 * 0.085 + e3 * 0.05) * (1.0 + 0.20 * warp)));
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
				float swell = 0.5 + 0.5 * sin(P.x * 0.028 + P.y * 0.021 - tw * 0.17 + sin(P.y * 0.017) * 1.2);
				col *= 0.992 + 0.016 * swell * (1.0 - 0.6 * farFade);
				// near-shore whitewater + P2A travelling breakers rolling toward the real shoreline
				float foam = exp(-pow(d / 2.8, 2.0)) * (0.68 + 0.32 * (0.5 + 0.5 * sin(P.x * 0.105 + P.y * 0.061 + tw * 0.42)));
				float surf2 = exp(-pow((d - 5.6) / 2.0, 2.0)) * 0.28 * smoothstep(0.35, 0.8, 0.5 + 0.5 * sin(P.x * 0.085 + P.y * 0.071 + tw * 0.34));
				float foamAmt = clamp(foam * 0.9 + surf2, 0.0, 0.9) * uFoamStrength * uWaterOn;
				if (uSurfOn > 0.001) {
					float surfZone = (1.0 - smoothstep(95.0, 178.0, d)) * smoothstep(1.0, 4.0, d);
					float dw = d + sin(P.x * 0.013 + P.y * 0.017 + t * 0.18) * 4.5 + sin(P.x * 0.033 - P.y * 0.029 - t * 0.31) * 2.0;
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
function patchBuildingMaterial(mat) {
	mat.onBeforeCompile = (shader) => {
		shader.uniforms.uGlassLow = WORLD_U.uGlassLow;
		shader.uniforms.uGlassHigh = WORLD_U.uGlassHigh;
		shader.uniforms.uWarmWindow = WORLD_U.uWarmWindow;
		shader.uniforms.uWindowLevel = WORLD_U.uWindowLevel;
		shader.uniforms.uWindowsOn = WORLD_U.uWindowsOn;
		shader.uniforms.uTime = WORLD_U.uTime;
		shader.uniforms.uCloudShadeOn = WORLD_U.uCloudShadeOn;
		shader.uniforms.uCloudShadeAmt = WORLD_U.uCloudShadeAmt;
		shader.vertexShader = shader.vertexShader
			.replace("#include <common>", "#include <common>\nvarying vec3 vCityWPos;\nvarying vec3 vCityWNrm;")
			.replace("#include <begin_vertex>", "#include <begin_vertex>\nvCityWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvCityWNrm = normalize(mat3(modelMatrix) * objectNormal);");
		shader.fragmentShader = shader.fragmentShader
			.replace("#include <common>", "#include <common>\nvarying vec3 vCityWPos;\nvarying vec3 vCityWNrm;\nuniform vec3 uGlassLow; uniform vec3 uGlassHigh; uniform vec3 uWarmWindow; uniform float uWindowLevel; uniform float uWindowsOn;\nfloat gCityGlass; vec3 gCityGlassOrig;\n" + CLOUD_SHADE_COMMON)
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
		if (cityNear > 0.001) {
			float grain = sin(vCityWPos.x * 3.9 + vCityWPos.y * 3.1) * sin(vCityWPos.z * 3.7 + vCityWPos.y * 2.3);
			float fy = fract(vCityWPos.y / 3.0);
			float storeyLine = 1.0 - smoothstep(0.0, 0.05, min(fy, 1.0 - fy));
			float plinth = 1.0 - smoothstep(0.05, 1.25, vCityWPos.y);
			diffuseColor.rgb *= 1.0 + cityNear * (0.035 * grain - 0.07 * storeyLine - 0.075 * plinth + 0.045);
		} else {
			diffuseColor.rgb *= 1.04;
		}
	} else {
		diffuseColor.rgb *= 1.05 + 0.035 * sin(vCityWPos.x * 0.6 + vCityWPos.z * 0.8);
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
	mat.customProgramCacheKey = () => "city-building-v4-p2a";
}
function patchGroundMaterial(mat) {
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
		shader.uniforms.uCoverFade = WORLD_U.uCoverFade;
		shader.uniforms.uGroundCoastField = WORLD_U.uGroundCoastField;
		shader.uniforms.uGroundFieldBBox = WORLD_U.uGroundFieldBBox;
		shader.uniforms.uTime = WORLD_U.uTime;
		shader.uniforms.uCloudShadeOn = WORLD_U.uCloudShadeOn;
		shader.uniforms.uCloudShadeAmt = WORLD_U.uCloudShadeAmt;
		shader.vertexShader = shader.vertexShader
			.replace("#include <common>", "#include <common>\nvarying vec3 vCityGPos;")
			.replace("#include <begin_vertex>", "#include <begin_vertex>\nvCityGPos = (modelMatrix * vec4(transformed, 1.0)).xyz;");
		shader.fragmentShader = shader.fragmentShader
			.replace("#include <common>", "#include <common>\nvarying vec3 vCityGPos;\nuniform vec4 uCoverBBox;\nuniform float uCoverFade;\nuniform sampler2D uGroundCoastField;\nuniform vec4 uGroundFieldBBox;\n" + CLOUD_SHADE_COMMON)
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
	diffuseColor.a *= smoothstep(0.0, uCoverFade, cedge);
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
	new THREE.TextureLoader().load(`./assets/sky/${file}`, (tex) => {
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
function createAmbientLife(scene) {
	const w = state.world;
	// P2B/P2C: delivered layers own land traffic (cars/colectivos/scooters), marine (boats/wakes/birds),
	// streetlights and rooftop life. Legacy single boat/colectivo remain only as a bay fallback.
	w.life = { boat: null, colectivo: null };
	try {
		// land traffic: cars, colectivos, scooters, moving head/tail lights
		if (!state.layers.land) {
			try {
				const land = createLandTrafficLayer({ THREE, scene });
				if (land) { state.layers.land = land; ev("layer-ready", { layer: "land-traffic", ...land.stats() }); }
			} catch (err) { ev("layer-error", { layer: "land-traffic", error: String((err && err.message) || err) }); }
		}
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
		// streetlight network: warm pools, halos, junction emphasis
		if (!state.layers.cityLights) {
			try {
				const lights = createCityLightsLayer({ THREE, scene });
				if (lights) { state.layers.cityLights = lights; ev("layer-ready", { layer: "city-lights", ...lights.stats() }); }
			} catch (err) { ev("layer-error", { layer: "city-lights", error: String((err && err.message) || err) }); }
		}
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
	return _layerFx;
}
// P2B integration: update every registered world layer from the one shared clock.
function updateWorldLayers(t, night) {
	const w = state.world, v = state.view;
	const layers = state.layers;
	if (!layers) return;
	const fx = effectiveLayerEffects(w.effects);
	const hour = localHourAt(w.clock);
	const args = { time: t, hour, night, camera: v ? v.camera : null, effects: fx };
	for (const key of ["land", "marine", "cityLights", "roofLife"]) {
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
function initPowerWatch() {
	const p = state.power;
	try { p.saveData = !!(navigator.connection && navigator.connection.saveData); } catch (_) {}
	const apply = (reason) => {
		const prev = p.lowPower;
		const batteryLow = p.level != null && p.charging === false && p.level <= 0.2;
		p.lowPower = batteryLow || !!p.saveData;
		if (prev !== p.lowPower) {
			ev("power-state", { lowPower: p.lowPower, batteryLow, level: p.level, charging: p.charging, saveData: p.saveData, reason });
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
			if (b.addEventListener) { b.addEventListener("levelchange", () => read("levelchange")); b.addEventListener("chargingchange", () => read("chargingchange")); }
			else if (b.onlevelchange !== undefined) { b.onlevelchange = () => read("levelchange"); b.onchargingchange = () => read("chargingchange"); }
			ev("power-supported", { level: p.level, charging: p.charging });
		} catch (err) { p.error = String((err && err.message) || err); }
	};
	watch();
	apply("init");
}

function createView(fieldTex, fieldMeta, leavesTex, seaJson) {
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
	createAmbientLife(scene);
	refreshWorld(true);
	applyWorldTimeUniforms();
	ensureSkyCloudTexture();
	state.forestProtos = { broad: buildCanopyGeometry(0), palm: buildCanopyGeometry(3) };
	state.forestCheapProtos = { broad: buildCanopyCheapGeometry(0), palm: buildCanopyCheapGeometry(1) };
	state.forestChunks = [];
	state.nearUniforms = { uNearCam: { value: new THREE.Vector3() } };
	state.bakedTrees = new Map();
	state.forestStats = { masses: 0, variants: [0, 0, 0, 0], trianglesDetail: 0, trianglesActive: 0, chunks: 0, detailedChunks: 0, lodSwaps: 0 };
	state.near = initNearDetail(scene, leavesTex);
	state.crownVersion = 1;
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
		});
	}
	state.loadOrder = [...state.sectionStates.values()].sort((a, b) => a.rank - b.rank).map((s) => s.key);
	state.loadCursor = 0;
	state.retryQueue = [];
	state.inflightCount = 0;
}
function initWorker() {
	state.worker = new Worker(new URL("./worker.mjs", import.meta.url), { type: "module" });
	state.worker.onmessage = (evt) => {
		const msg = evt.data || {};
		if (msg.type !== "sector-result") return;
		const p = state.pending.get(msg.requestId);
		if (!p) return;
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
		state.pending.set(requestId, { resolve, reject });
		state.worker.postMessage({ type: "load-sector", requestId, key, url: "./" + meta.url, version: state.manifest.buildVersion, timeoutMs: REQUEST_TIMEOUT_MS });
	});
}
function pumpLoad() {
	while (state.inflightCount < CONCURRENCY) {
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
		try {
			const tb = now();
			const art = buildSectorArtifact(sec, msg);
			const buildMs = now() - tb;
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
			sec.status = "ready";
			state.loadedSectors++;
			scheduleReveal(sec, t1);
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
			checkReady(t1);
			// startup burst: allow one early foreground frame for first geography, then let
			// queued worker results build before presenting the complete priority view
			if (state.ready) requestRenderCoalesced(state.slowFrameDetected ? 1200 : 160);
			else if (!state.firstLoadRenderRequested) { state.firstLoadRenderRequested = true; requestRender(); }
		} catch (err) {
			sec.status = "failed"; sec.failedReason = String(err.message || err);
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
		pumpLoad();
	}).catch((err) => {
		state.inflightCount = Math.max(0, state.inflightCount - 1);
		const status = err.status;
		const code = err.code || null;
		if (code === "timeout") state.metrics.timeouts = (state.metrics.timeouts || 0) + 1;
		// A response that was transferred and then failed in gunzip/parse/decode still spent wire
		// and body bytes; count them as attempts without conflating them with decoded payload.
		if (err && err.wireBytes != null && Number.isFinite(Number(err.wireBytes))) state.metrics.bytesFetchedTiles += Number(err.wireBytes);
		if (err && Number(err.bodyBytes) > 0) state.metrics.bytesFetchedTileBodies += Number(err.bodyBytes);
		if (err && Number(err.rawBytes) > 0) state.metrics.bytesDecodedTiles += Number(err.rawBytes);
		ev("sector-request-failed", { key: sec.key, attempt: sec.attempts, error: String(err.message || err), status: status || null, code, phase: (err && err.phase) || null, wireBytes: (err && err.wireBytes) ?? null, bodyBytes: (err && err.bodyBytes) || 0, rawBytes: (err && err.rawBytes) || 0 });
		if (sec.attempts < MAX_ATTEMPTS) {
			// bounded per-bundle retry with a short backoff so a stalled/failed request never
			// blocks the rest of the queue or hammers the network
			sec.status = "retry-wait";
			const delay = RETRY_BACKOFF_MS[Math.min(sec.attempts - 1, RETRY_BACKOFF_MS.length - 1)];
			ev("sector-retry-scheduled", { key: sec.key, attempt: sec.attempts, delayMs: delay, code });
			clearTimeout(sec.retryTimer);
			sec.retryTimer = setTimeout(() => {
				sec.retryTimer = 0;
				if (sec.status !== "retry-wait") return;
				sec.status = "idle";
				state.retryQueue.push(sec.key);
				pumpLoad();
			}, delay);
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
function buildSectorArtifact(sec, msg) {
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
	group.userData = { key: sec.key, stats: header.stats };
	return { group, tex, ownTextures, ownGeometries, ownMaterials, instanced, triangles: Math.round(tris), draws, gpuBytes, header, treesList, dense, roof, prof };
}
function scheduleReveal(sec, tReady) {
	if (state.assembly.startAt == null) state.assembly.startAt = tReady;
	sec.group.visible = true;
	retireFallback(sec.key, "sector-visible");
	// Opening drop-in is reserved for the first foreground wave on a device that can
	// present frames quickly. Late arrivals (after ready/retry/stall) and slow-frame
	// renderers snap straight to the settled composition: never hide geography behind a
	// slow animation or replay the reveal on late tiles.
	const times = state.metrics.renderTimesMs;
	const lastRender = times.length ? times[times.length - 1] : 0;
	if (lastRender > 80) state.slowFrameDetected = true;
	const lateArrival = state.ready || sec.attempts > 1 || (sec.firstRequestAt != null && tReady - sec.firstRequestAt > LATE_REVEAL_MS);
	if (REDUCED_MOTION || state.assembly.suppressed || !state.assembly.enabled) {
		settleNow(sec, tReady, state.assembly.suppressed ? "suppressed" : "immediate");
		return;
	}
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
	if (tReady >= sec.revealAt) startSettle(sec, tReady);
}
function startSettle(sec, t) {
	if (!sec.group) { settleNow(sec, t, "no-group"); return; }
	state.shadowDirty = true;
	sec.status = "settling";
	sec.settleStart = t;
	sec.settleFrom = -14;
	sec.group.visible = true;
	retireFallback(sec.key, "sector-visible");
	state.assembly.active = true;
	ev("cluster-reveal", { key: sec.key, rank: sec.rank, tMs: Math.round(t - (state.assembly.startAt || t)) });
}
function settleNow(sec, t, reason) {
	if (!sec.group) return;
	state.shadowDirty = true;
	sec.group.position.y = 0;
	sec.group.visible = true;
	retireFallback(sec.key, "sector-visible");
	sec.status = "active";
	if (sec.settledAt == null) {
		sec.settledAt = t;
		state.assembly.settledCount++;
		state.metrics.clusterReveals++;
		if (reason !== "immediate-no-log") ev("sector-settled", { key: sec.key, rank: sec.rank, reason });
	}
	checkReady(t);
}
function suppressAssembly(reason) {
	if (state.assembly.suppressed || !state.sectionStates) return;
	state.assembly.suppressed = true;
	let snapped = 0;
	const t = now();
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
}
function updateAssembly(t) {
	if (!state.sectionStates) return;
	let animating = false;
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
	state.assembly.active = animating;
}
// ------------------------------------------------------------------ provisional coverage for missing sectors
function sectorFullVisible(sec) { return !!(sec && sec.group && sec.group.visible); }
function retireFallback(key, reason) {
	const rec = state.fallbacks && state.fallbacks.get(key);
	if (!rec) return;
	if (rec.mesh) { try { rec.mesh.visible = false; if (rec.mesh.parent) rec.mesh.parent.remove(rec.mesh); } catch (_) {} }
	if (rec.material) { try { rec.material.dispose(); } catch (_) {} }
	if (rec.texture) { try { rec.texture.dispose(); } catch (_) {} }
	state.fallbacks.delete(key);
	state.metrics.fallbackRetired = (state.metrics.fallbackRetired || 0) + 1;
	ev("fallback-retired", { key, reason: reason || "covered" });
}
function clearFallbacks(reason) {
	if (!state.fallbacks) return;
	for (const key of [...state.fallbacks.keys()]) retireFallback(key, reason || "clear");
	state.fallbackActiveKeys = [];
}
function ensureFallback(sec) {
	if (!state.fallbacks || state.fallbacks.has(sec.key) || !state.view || !state.fallbackRoot) return;
	const rec = { key: sec.key, status: "loading", mesh: null, texture: null, material: null, startedAt: now(), url: `./fallback/sector_${sec.key}.webp` };
	state.fallbacks.set(sec.key, rec);
	state.metrics.fallbackRequests = (state.metrics.fallbackRequests || 0) + 1;
	if (!state.fallbackLoader) state.fallbackLoader = new THREE.TextureLoader();
	state.fallbackLoader.load(rec.url, (tex) => {
		if (!state.fallbacks || state.fallbacks.get(sec.key) !== rec) { try { tex.dispose(); } catch (_) {} return; }
		if (sectorFullVisible(sec) || !state.view || !state.fallbackRoot) {
			try { tex.dispose(); } catch (_) {}
			state.fallbacks.delete(sec.key);
			return;
		}
		tex.colorSpace = THREE.SRGBColorSpace;
		tex.flipY = false;
		tex.wrapS = THREE.ClampToEdgeWrapping; tex.wrapT = THREE.ClampToEdgeWrapping;
		tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearMipmapLinearFilter;
		tex.generateMipmaps = true; tex.anisotropy = state.profile === "phone" ? 2 : 4;
		tex.needsUpdate = true;
		const mat = new THREE.MeshStandardMaterial({ name: `fallback-ground:${sec.key}`, map: tex, color: 0xffffff, roughness: 0.97, metalness: 0.0 });
		patchGroundMaterial(mat);
		const b = sec.meta.bounds;
		const mesh = new THREE.Mesh(SECTOR_GROUND_GEOM, mat);
		mesh.name = `fallback:${sec.key}`;
		mesh.position.set(b[0], 0, b[1]);
		mesh.receiveShadow = false; mesh.castShadow = false; mesh.frustumCulled = true; mesh.renderOrder = -1;
		mesh.visible = false;
		state.fallbackRoot.add(mesh);
		rec.texture = tex; rec.material = mat; rec.mesh = mesh; rec.status = "ready"; rec.loadedAt = now();
		state.metrics.fallbackLoaded = (state.metrics.fallbackLoaded || 0) + 1;
		ev("fallback-loaded", { key: sec.key, ms: Math.round(rec.loadedAt - rec.startedAt) });
		requestRender();
	}, undefined, (err) => {
		if (!state.fallbacks || state.fallbacks.get(sec.key) !== rec) return;
		rec.status = "error"; rec.error = String((err && err.message) || err || "load failed");
		state.metrics.fallbackFailed = (state.metrics.fallbackFailed || 0) + 1;
		ev("fallback-failed", { key: sec.key, error: rec.error });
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
function updateFallbackCoverage() {
	if (!state.view || !state.fallbackRoot || !state.sectionStates || !state.ready) return;
	const cam = state.view.camera;
	_fallbackProjScreen.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
	_fallbackFrustum.setFromProjectionMatrix(_fallbackProjScreen);
	const userActive = state.metrics.inputEvents > 0 || !!state.flight || !!state.transition || !!state.inertia || state.activeView === null;
	const readyAt = state.metrics.readyAt || now();
	const activeKeys = [];
	for (const sec of state.sectionStates.values()) {
		let rec = state.fallbacks.get(sec.key);
		if (sectorFullVisible(sec)) {
			if (rec && rec.mesh && rec.mesh.visible) rec.mesh.visible = false;
			if (rec) retireFallback(sec.key, "sector-visible");
			continue;
		}
		const failed = sec.status === "failed" && sec.attempts >= MAX_ATTEMPTS;
		const age = now() - (sec.firstRequestAt || readyAt);
		const visible = sectorInFrustum(sec, _fallbackFrustum);
		const showWanted = failed || userActive || age >= FALLBACK_PENDING_MS;
		// Prefetch for permanently failed tiles and for started-but-slow tiles even before
		// they enter the frustum, so panning/touring into a delayed sector already has coverage.
		if (!rec && (failed || (visible && showWanted) || (sec.firstRequestAt && age >= FALLBACK_PREFETCH_MS))) {
			ensureFallback(sec);
			rec = state.fallbacks.get(sec.key);
		}
		if (!rec) continue;
		if (rec.status === "ready" && rec.mesh) {
			const wantVisible = visible && showWanted;
			if (wantVisible && !rec.mesh.visible) {
				rec.mesh.visible = true;
				state.metrics.fallbackReveals = (state.metrics.fallbackReveals || 0) + 1;
				ev("fallback-shown", { key: sec.key });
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
}
const _projVec = new THREE.Vector3();
function updateAreaPin() {
	const pin = $("#areaPin");
	if (!pin) return;
	// Approximate-area ring is shown only once the Listing level is selected.
	if (!state.pinsVisible || !state.activeArea || !state.view || state.activeView !== "listing") { pin.style.opacity = "0"; return; }
	const canvas = state.view.canvas;
	const rect = canvas.getBoundingClientRect();
	const a = state.activeArea.anchor;
	_projVec.set(a[0], 0.5, a[1]).project(state.view.camera);
	if (_projVec.z > 1 || _projVec.z < -1) { pin.style.opacity = "0"; return; }
	const sx = (_projVec.x * 0.5 + 0.5) * rect.width;
	const sy = (-_projVec.y * 0.5 + 0.5) * rect.height;
	const wa = canvas.clientWidth || rect.width, ha = canvas.clientHeight || rect.height;
	if (sx < 10 || sx > wa - 10 || sy < 10 || sy > ha - 10) { pin.style.opacity = "0"; return; }
	pin.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0)`;
	pin.style.opacity = "1";
	pin.classList.toggle("flip", sx > wa - (state.profile === "phone" ? 180 : 260));
}
function markActiveView(id) {
	const def = VIEW_DEFS[id] || VIEW_DEFS.city;
	state.activeView = id;
	state.level = def.level;
	state.activeArea = def.area;
	if (state.snapshot) populateDashboard(); else updateNavUI();
	updateAreaPin();
}

// ------------------------------------------------------------------ render loop
function requestRender() {
	state.dirty = true;
	if (state.hidden || state.contextLost) return;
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
	if (state.flight || state.transition || state.inertia) return true;
	if (state.assembly.active) return true;
	for (const s of state.sectionStates ? state.sectionStates.values() : []) if (s.status === "waiting" || s.status === "settling") return true;
	return false;
}
function tick(rafNow) {
	state.loop.running = false; state.loop.rafId = 0;
	if (state.hidden || state.contextLost) return;
	const t = now();
	advanceWorldSim(t);
	updateAnimations(t);
	renderFrame(t);
	if (needsMore(t)) requestRender();
	else {
		state.dirty = false;
		if (state.ambient.running) { state.ambient.lastScheduleAt = now(); scheduleAmbient(); }
		else syncAmbient();
	}
	updateReviewPanel();
}
function updateAnimations(t) {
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
	if (!v || state.contextLost) return;
	applyPose();
	updateFallbackCoverage();
	const shadowUpdated = !!state.shadowDirty;
	if (shadowUpdated) { v.renderer.shadowMap.needsUpdate = true; state.shadowDirty = false; }
	const r0 = now();
	v.renderer.render(v.scene, v.camera);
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
		if (!sec || !sec.group || sec.status === "failed" || sec.status === "loading" || sec.status === "retry-wait" || sec.status === "idle") return false;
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
	if (state.view && !opts.force && !prioritySceneryReady()) {
		return holdBroaderView(id, "scenery-not-ready");
	}
	state.heldView = null;
	stopOngoingForTransition();
	const target = poseForView(id, state.profile);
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
				ready: state.ready, allLoaded: state.allLoaded, allSettled: !!state.allSettled, loadedSectors: state.loadedSectors, totalSectors: state.sectionStates ? state.sectionStates.size : 0,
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
		setClockPreset(name) { setClockPreset(name); return { ...state.world.clock }; },
		setClockTime(time, date, opts) { return setClockTime(time, date, opts || {}); },
		selectLevel(levelOrId) {
			const id = typeof levelOrId === "number" ? ["city", "neighbourhood", "listing"][Math.max(1, Math.min(3, levelOrId)) - 1] : resolveViewId(levelOrId);
			if (!id) return null;
			suppressAssembly("select-level");
			return goToView(id);
		},
		goBack() { return goBack(); },
		getArea() { return state.activeArea ? { name: state.activeArea.name[state.language], anchor: state.activeArea.anchor.slice(), precision: "approximate-area-only", label: $("#areaS") ? $("#areaS").textContent : "" } : null; },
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
		try {
			restoreFromManifest();
		} catch (err) {
			state.restoring = false;
			state.failedWebgl = true;
			document.documentElement.classList.add("webgl-failed");
			ev("restore-failed", { error: String((err && err.message) || err) });
			const el = $("#toast");
			if (el) { el.textContent = "Map restore failed — property details remain usable"; el.classList.add("show"); }
		}
	});
}

function disposeOldView() {
	const old = state.view;
	// P2B/C layers first: rooflife must unwrap kit hooks/tags before roof geometry/material disposal
	for (const key of ["roofLife", "land", "marine", "cityLights"]) {
		const layer = state.layers && state.layers[key];
		if (layer && typeof layer.dispose === "function") { try { layer.dispose(); } catch (_) {} }
		if (state.layers) state.layers[key] = null;
	}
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

function restoreFromManifest() {
	const t0 = now();
	const manifest = state.manifest;
	if (!manifest || !state.textures.coastField || !state.textures.leaves || !state.seaJson) throw new Error("cannot restore without manifest and shared assets");
	state.restoring = true;
	state.restoreStartedAt = t0;
	state.contextLost = false;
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
		state.roofKit.setManifest(manifest, "./");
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
	createView(state.textures.coastField, manifest.shared.coastField, state.textures.leaves, state.seaJson);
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
	const rp = restPoseFor(state.profile);
	state.restView = rp.view; state.pose = rp.pose; state.activeView = rp.view; state.level = VIEW_DEFS[rp.view].level; state.activeArea = VIEW_DEFS[rp.view].area;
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
	$("#lang-en").addEventListener("click", () => { state.language = "en"; populateDashboard(); ev("language-change", { language: "en" }); });
	$("#lang-es").addEventListener("click", () => { state.language = "es"; populateDashboard(); ev("language-change", { language: "es" }); });
	$("#subjView").addEventListener("click", (e) => { e.preventDefault(); showToast(state.language === "es" ? "Vista previa: la página de la propiedad no está conectada en esta prueba." : "Preview only — the property page is not connected in this proof."); });
	window.atlasCity = buildApi();
	buildReviewPanel();
	initPowerWatch();
	if (REDUCED_MOTION_QUERY) {
		const onRM = (e) => {
			REDUCED_MOTION = !!e.matches;
			state.assembly.enabled = !ASSEMBLY_DISABLED && !REDUCED_MOTION;
			if (REDUCED_MOTION) suppressAssembly("reduced-motion");
			ev("reduced-motion-change", { reduced: REDUCED_MOTION });
			syncAmbient();
			requestRender();
			updateReviewPanel();
		};
		if (REDUCED_MOTION_QUERY.addEventListener) REDUCED_MOTION_QUERY.addEventListener("change", onRM);
		else if (REDUCED_MOTION_QUERY.addListener) REDUCED_MOTION_QUERY.addListener(onRM);
	}
	// input/context listeners can be attached before WebGL init so a failed start still
	// leaves the dashboard journey interactive
	bindCanvasEvents($("#c"));
	bindKeyboard();
	bindContextRecovery($("#c"));
	document.addEventListener("visibilitychange", () => {
		state.hidden = !!document.hidden;
		ev("visibility", { hidden: state.hidden });
		if (state.hidden) {
			if (state.loop.running) cancelAnimationFrame(state.loop.rafId);
			state.loop.running = false; state.loop.rafId = 0;
			stopAmbient("hidden");
			state.world.lastSimUpdateAt = null;
		} else { requestRender(); }
	});

	// manifest + shared assets in parallel; snapshot populates the dashboard as soon as it
	// arrives and never blocks the first 3D frame (static HTML already carries Tulum copy)
	const manifestP = fetch("./sectors.json", { cache: "default" }).then((r) => { if (!r.ok) throw new Error("manifest HTTP " + r.status); return r.json(); });
	const snapP = fetch("./snapshot.json", { cache: "default" }).then((r) => { if (!r.ok) throw new Error("snapshot HTTP " + r.status); return r.json(); }).then((s) => { state.snapshot = s; state.metrics.usableAt = now(); populateDashboard(); ev("snapshot-ready", { generatedUtc: s.generatedUtc, ms: Math.round(now()) }); return s; }).catch((err) => { ev("snapshot-error", { error: String((err && err.message) || err) }); return null; });
	const seaP = fetch("./sea.json", { cache: "default" }).then((r) => { if (!r.ok) throw new Error("sea HTTP " + r.status); return r.json(); });
	const kitP = fetchBuffer("./shared/kit.bin").then((ab) => { state.kit = parseKit(ab); state.prototypes = state.kit.protos; state.metrics.bytesShared += ab.byteLength; ev("kit-ready", { bytes: ab.byteLength, ms: Math.round(now()) }); return state.kit; });
	const texLoader = new THREE.TextureLoader();
	const leavesP = texLoader.loadAsync("./shared/textures/leaves.webp").then((t) => { t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; state.textures.leaves = t; state.metrics.bytesShared += 331950; state.textures.leavesBytes = 331950; return t; });
	const fieldP = texLoader.loadAsync("./shared/coast-field.webp").then((t) => { t.colorSpace = THREE.NoColorSpace; t.flipY = false; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = state.profile === "phone" ? 2 : 4; t.wrapS = THREE.ClampToEdgeWrapping; t.wrapT = THREE.ClampToEdgeWrapping; t.needsUpdate = true; state.textures.coastField = t; state.textures.coastFieldBytes = 2254310; state.metrics.bytesShared += 2254310; return t; });
	const [manifest, seaJson, , leaves, field] = await Promise.all([manifestP, seaP, kitP, leavesP, fieldP]);
	state.manifest = manifest;
	state.seaJson = seaJson;
	state.metrics.bytesShared = manifest.shared.kit.bytes + manifest.shared.leaves.bytes + manifest.shared.coastField.bytes + manifest.shared.sea.bytes;
	try {
		state.roofKit = createRoofKit(THREE, {
			mode: "merged",
			enabled: true,
			patchMaterial: (mat, kind) => patchPlainCloudMaterial(mat, "city-roof-" + kind),
			onError: (err, key) => ev("roof-batch-error", { key, error: String((err && err.message) || err) }),
		});
		state.roofKit.setManifest(manifest, "./");
	} catch (err) {
		state.roofKit = null;
		ev("roof-kit-disabled", { error: String((err && err.message) || err) });
	}
	ev("manifest-ready", { version: manifest.buildVersion, sectors: manifest.tileCount || Object.keys(manifest.sectors).length, ms: Math.round(now()) });
	// create scene with first-paint sky/sea/horizon
	createView(field, manifest.shared.coastField, leaves, seaJson);
	state.metrics.usableAt = state.metrics.usableAt || now();
	if (window.ResizeObserver) new ResizeObserver(() => handleResize("observer")).observe(state.view.canvas);
	window.addEventListener("resize", () => handleResize("window-resize"));
	// start sector fetches before the first shader-compiling frame so worker decode
	// overlaps first paint (callbacks run after boot yields, once the view exists)
	setupSections();
	initWorker();
	pumpLoad();
	// first paint (sky + sea + horizon)
	renderFrame(now());
	ev("first-frame-done", { ms: Math.round(now()), firstPaintAt: Math.round(state.metrics.firstPaintAt || now()) });
}
boot().catch((err) => {
	state.failedWebgl = true;
	state.metrics.usableAt = state.metrics.usableAt || now();
	try { document.documentElement.classList.add("webgl-failed"); } catch (_) {}
	ev("boot-error", { error: String((err && err.stack) || err) });
	try { $("#boot").classList.add("hidden"); } catch (_) {}
	try {
		const t = $("#toast");
		if (t) { t.textContent = "Map unavailable — property details and selection remain usable."; t.classList.add("show"); }
	} catch (_) {}
	try { if (!window.atlasCity) window.atlasCity = buildApi(); } catch (_) {}
	if (state.snapshot) { try { populateDashboard(); } catch (_) {} }
});
